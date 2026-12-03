//! Checks which units a control group recalled right after the group is changed selects, in a
//! debug build with `SB_GROUP_RECALL_PROBE=<trials>` set.
//!
//! A few seconds into a game the probe takes two of the local player's workers and posts a
//! number key once, to learn which control group that key recalls. Each trial then selects the
//! worker the group doesn't hold, with a selection command, and once the simulation has run that
//! posts the number key again; the assign command for the group is sent as the key press arrives,
//! right before the game handles it. The game therefore recalls the group with the assign still
//! on its way to the simulation, as a person pressing Ctrl+number and then the number quicker
//! than their commands run does.
//!
//! A trial ends in the local selection holding the worker just assigned, which is the one the
//! simulation selects once it has run both commands, or the worker the group held before. With
//! `SB_GROUP_RECALL_PROBE_FROM_TABLE=1` set, recalls read the game's group table alone, as the
//! game's own recall does, which shows how often the trials catch the assign before it has run.
//!
//! With `SB_GROUP_RECALL_PROBE_CENTER=1` set, each trial also calls the game's function that
//! moves the view to a group before recalling it, right after sending the assign, and reports
//! which of the two workers the view ended up centered on. A posted key press can't hold Alt
//! down, so the function is called rather than reached through its key. One of the workers is
//! sent to the middle of the map first: the game keeps the view inside the map, and two workers
//! standing at a start location by the map's edge get the same view.

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::Duration;

use parking_lot::Mutex;

use crate::bw_scr::BwScr;

const ENV_VAR: &str = "SB_GROUP_RECALL_PROBE";
const FROM_TABLE_ENV_VAR: &str = "SB_GROUP_RECALL_PROBE_FROM_TABLE";
const CENTER_ENV_VAR: &str = "SB_GROUP_RECALL_PROBE_CENTER";

/// The game frame the probe starts at, after the start's lockstep second.
const ARM_FRAME: u32 = 24 * 6;

/// The number key the probe presses.
const KEY: u32 = b'5' as u32;

/// Long enough for the simulation to have run a command sent before it.
const COMMAND_RUN_WAIT: Duration = Duration::from_millis(600);

/// Long enough for a worker to have walked well clear of its start location.
const WALK_WAIT: Duration = Duration::from_secs(12);

static ENABLED: AtomicBool = AtomicBool::new(false);
static FROM_TABLE: AtomicBool = AtomicBool::new(false);
static CENTER: AtomicBool = AtomicBool::new(false);
static ARMED: AtomicBool = AtomicBool::new(false);
static TRIALS_WANTED: AtomicU32 = AtomicU32::new(0);
static STATE: Mutex<State> = Mutex::new(State {
    request: None,
    workers: None,
    key_group: None,
    assign_on_key: false,
    recall: None,
    selections: None,
    view: None,
});

struct State {
    /// What the probe's thread wants done on the game thread at its next step.
    request: Option<Request>,
    /// The two workers the trials assign in turn.
    workers: Option<[usize; 2]>,
    /// The control group [`KEY`] recalls, once a recall has shown it.
    key_group: Option<u8>,
    /// Whether the next press of [`KEY`] sends the assign for its group as it arrives.
    assign_on_key: bool,
    /// The last recall the game made: its group, and whether it selected the units of a change
    /// the simulation had yet to run.
    recall: Option<(u8, bool)>,
    /// The local selection and the simulation's, as the last [`Request::ReadSelections`] found
    /// them.
    selections: Option<(Vec<usize>, Vec<usize>)>,
    /// Where the view was after the last trial's centering call, and where centering on each of
    /// the two workers would have put it.
    view: Option<ViewReading>,
}

pub struct ViewReading {
    pub view: (i32, i32),
    pub centered_on: [(i32, i32); 2],
}

impl ViewReading {
    /// Which of the two workers the view is nearer to being centered on, if either: the game
    /// keeps the view inside the map, which can leave it the same distance from both.
    fn nearer(&self) -> Option<usize> {
        let distance = |(x, y): (i32, i32)| (x - self.view.0).abs() + (y - self.view.1).abs();
        let (first, second) = (distance(self.centered_on[0]), distance(self.centered_on[1]));
        match first.cmp(&second) {
            std::cmp::Ordering::Less => Some(0),
            std::cmp::Ordering::Greater => Some(1),
            std::cmp::Ordering::Equal => None,
        }
    }
}

enum Request {
    /// Select the unit, locally and with a selection command.
    Select(usize),
    /// Select the unit and order it to the middle of the map.
    SendToMapCenter(usize),
    ReadSelections,
}

pub fn init_from_env() {
    let Ok(value) = std::env::var(ENV_VAR) else {
        return;
    };
    let trials = value.trim().parse::<u32>().unwrap_or(40).max(1);
    let from_table = std::env::var(FROM_TABLE_ENV_VAR).is_ok_and(|x| x == "1");
    let center = std::env::var(CENTER_ENV_VAR).is_ok_and(|x| x == "1");
    TRIALS_WANTED.store(trials, Ordering::Relaxed);
    FROM_TABLE.store(from_table, Ordering::Relaxed);
    CENTER.store(center, Ordering::Relaxed);
    ENABLED.store(true, Ordering::Relaxed);
    info!(
        "Group recall probe: on, {trials} trials, recalls read the group table alone: \
         {from_table}, the view is moved to the group first: {center}"
    );
}

/// Whether recalls read the game's group table alone, without the changes still on their way to
/// the simulation.
pub fn recalls_from_table() -> bool {
    FROM_TABLE.load(Ordering::Relaxed)
}

/// Called at each game loop logic step with the current frame: starts the trials once the game
/// is far enough in, and does what the probe's thread has asked of the game thread.
pub unsafe fn on_step(frame: u32, bw: &BwScr) {
    if !ENABLED.load(Ordering::Relaxed) || frame < ARM_FRAME {
        return;
    }
    if !ARMED.load(Ordering::Relaxed) {
        let Some(workers) = (unsafe { bw.group_recall_probe_workers() }) else {
            return;
        };
        ARMED.store(true, Ordering::Relaxed);
        STATE.lock().workers = Some(workers);
        info!("Group recall probe: two workers found at frame {frame}, starting");
        std::thread::spawn(move || run_trials(workers));
        return;
    }
    let request = STATE.lock().request.take();
    match request {
        Some(Request::Select(unit)) => unsafe { bw.input_probe_select(unit as *mut _) },
        Some(Request::SendToMapCenter(unit)) => unsafe {
            bw.group_recall_probe_send_to_map_center(unit as *mut _)
        },
        Some(Request::ReadSelections) => {
            let selections = unsafe { bw.group_recall_probe_selections() };
            STATE.lock().selections = Some(selections);
        }
        None => (),
    }
}

/// The window procedure received `msg`: a press of the probe's key that a trial is waiting on
/// sends the assign for its group, ahead of the game handling the key.
pub unsafe fn on_window_message(msg: u32, wparam: usize, bw: &BwScr) {
    use winapi::um::winuser::WM_KEYDOWN;
    if !ENABLED.load(Ordering::Relaxed) || msg != WM_KEYDOWN || wparam != KEY as usize {
        return;
    }
    let (group, workers) = {
        let mut state = STATE.lock();
        if !std::mem::take(&mut state.assign_on_key) {
            return;
        }
        (state.key_group, state.workers)
    };
    let (Some(group), Some(workers)) = (group, workers) else {
        return;
    };
    unsafe {
        bw.group_recall_probe_assign(group);
        if CENTER.load(Ordering::Relaxed) {
            let view = bw.group_recall_probe_center(group, workers);
            STATE.lock().view = view;
        }
    }
}

/// The game recalled the local player's control group `group`; `selected_awaited` says whether it
/// selected the units of a change the simulation had yet to run.
pub fn on_recall(group: u8, selected_awaited: bool) {
    if ENABLED.load(Ordering::Relaxed) {
        let mut state = STATE.lock();
        state.key_group = Some(group);
        state.recall = Some((group, selected_awaited));
    }
}

fn press_key() -> bool {
    use winapi::um::winuser::{MapVirtualKeyW, PostMessageW, WM_KEYDOWN, WM_KEYUP};
    let Some(window) = crate::forge::game_window_handle() else {
        return false;
    };
    let scan = unsafe { MapVirtualKeyW(KEY, 0) };
    let down = 1 | (scan << 16);
    let up = down | (1 << 30) | (1 << 31);
    unsafe {
        PostMessageW(window, WM_KEYDOWN, KEY as usize, down as isize);
        std::thread::sleep(Duration::from_millis(30));
        PostMessageW(window, WM_KEYUP, KEY as usize, up as isize);
    }
    true
}

/// Has the game thread do `request` at its next step, and waits for the simulation to have run
/// what that sent.
fn request(request: Request) {
    STATE.lock().request = Some(request);
    std::thread::sleep(COMMAND_RUN_WAIT);
}

fn run_trials(workers: [usize; 2]) {
    // The key's first press finds its group, whatever the group holds.
    if !press_key() {
        warn!("Group recall probe: no game window");
        return;
    }
    std::thread::sleep(COMMAND_RUN_WAIT);
    let Some(group) = STATE.lock().key_group else {
        warn!("Group recall probe: the key recalled no control group");
        return;
    };
    if CENTER.load(Ordering::Relaxed) {
        request(Request::SendToMapCenter(workers[1]));
        std::thread::sleep(WALK_WAIT);
    }
    let wanted = TRIALS_WANTED.load(Ordering::Relaxed) as usize;
    let (mut new_units, mut old_units, mut awaited, mut agreed) = (0, 0, 0, 0);
    let (mut view_on_new, mut view_on_old) = (0, 0);
    // One more round than there are trials: the first only gives the group a worker to hold.
    for round in 0..=wanted {
        let assigned = workers[round % 2];
        request(Request::Select(assigned));
        {
            let mut state = STATE.lock();
            state.assign_on_key = true;
            state.recall = None;
        }
        press_key();
        std::thread::sleep(COMMAND_RUN_WAIT);
        request(Request::ReadSelections);
        let (recall, selections, view) = {
            let mut state = STATE.lock();
            (
                state.recall.take(),
                state.selections.take(),
                state.view.take(),
            )
        };
        if round == 0 {
            continue;
        }
        if let Some(view) = &view {
            let nearer = view.nearer();
            view_on_new += (nearer == Some(round % 2)) as u32;
            view_on_old += (nearer == Some((round + 1) % 2)) as u32;
            info!(
                "Group recall probe trial {round}: view at {:?} after moving to the group; on \
                 the assigned unit it would be at {:?}, on the other at {:?}",
                view.view,
                view.centered_on[round % 2],
                view.centered_on[(round + 1) % 2],
            );
        }
        let (local, simulated) = selections.unwrap_or_default();
        let selected_new = local == [assigned];
        let selected_old = local == [workers[(round + 1) % 2]];
        let selected_awaited = recall.is_some_and(|(_, awaited)| awaited);
        new_units += selected_new as u32;
        old_units += selected_old as u32;
        awaited += selected_awaited as u32;
        agreed += (local == simulated) as u32;
        info!(
            "Group recall probe trial {round}: group {group}, assigned {assigned:x}, recall \
             {recall:?}, local selection {local:x?}, the simulation's {simulated:x?}",
        );
    }
    info!(
        "Group recall probe summary: of {wanted} recalls right after an assign, {new_units} \
         selected the assigned unit and {old_units} the unit the group held before; {awaited} \
         read a change the simulation had yet to run; {agreed} left the local selection the same \
         as the simulation's; recalls read the group table alone: {}",
        recalls_from_table(),
    );
    if CENTER.load(Ordering::Relaxed) {
        info!(
            "Group recall probe view summary: of {wanted} moves of the view to the group right \
             after an assign, {view_on_new} went to the assigned unit and {view_on_old} to the \
             unit the group held before",
        );
    }
}
