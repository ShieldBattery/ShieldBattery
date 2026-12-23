//! Debug/verification control surface for the game DLL.
//!
//! This entire module — and its dispatch arms in `app_socket` / `game_state` — is compiled out of
//! release DLLs via `#[cfg(debug_assertions)]`. Anything that lets the app (or, transitively, any
//! external tooling talking to the app) query or drive a running game session MUST live here and
//! nowhere else: keeping the whole risky surface in one module makes it trivially auditable, and
//! more importantly means a release build simply does not contain the code. A runtime `if
//! cfg!(debug_assertions)` guard would NOT be sufficient — the code would still ship in the
//! release binary and remain a viable patch target for anyone willing to flip the check in-memory.

use std::mem;
use std::ptr::null_mut;
use std::slice;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use base64::prelude::{BASE64_STANDARD, Engine as _};
use image::ImageEncoder;
use serde::{Deserialize, Serialize};
use winapi::shared::windef::{HGDIOBJ, HWND, RECT};
use winapi::um::wingdi::{
    BI_RGB, BITMAPINFO, BITMAPINFOHEADER, BitBlt, CreateCompatibleDC, CreateDIBSection,
    DIB_RGB_COLORS, DeleteDC, DeleteObject, GdiFlush, RGBQUAD, SRCCOPY, SelectObject,
};
use winapi::um::winuser::{
    GetDC, GetWindowRect, MAPVK_VK_TO_VSC, MK_LBUTTON, MK_RBUTTON, MapVirtualKeyW,
    PW_RENDERFULLCONTENT, PostMessageW, PrintWindow, ReleaseDC, VK_F10, VK_MENU, WM_CHAR,
    WM_KEYDOWN, WM_KEYUP, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSEMOVE, WM_RBUTTONDOWN, WM_RBUTTONUP,
    WM_SYSKEYDOWN, WM_SYSKEYUP,
};

use crate::app_messages::SbUserId;

/// Commands the app can send down the `debugControl` websocket command (debug builds only).
#[derive(Debug, Deserialize, Eq, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum DebugControlCommand {
    /// Round-trip liveness probe; the DLL replies on `/game/debug/pong`.
    Ping,
    /// Snapshot the current netcode-v2 turn state; the DLL replies on `/game/debug/state` with a
    /// [`DebugStateResponse`].
    QueryState,
    /// Force a synced leave of a mapped slot on THIS client. Writes the slot's
    /// `pending_leave_reason` on the game thread so the native synced-leave pass applies it like a
    /// real drop, and drops the slot from the readiness set so a stalled step can proceed.
    ForceUnsyncedLeave { slot: u8 },
    /// Deliberately diverge THIS client's simulation from its peers by adding a large amount to the
    /// local player's minerals on the game thread. A resource-state change that only one client
    /// makes desyncs BW's lockstep once the diverged value is spent or otherwise checked, so this is
    /// a trigger for observing how a desync propagates through the transport. No reply.
    ForceDesync,
    /// Capture this client's own game window via GDI/PrintWindow and reply on
    /// `/game/debug/screenshot` with a base64-encoded PNG.
    Screenshot,
    /// Send a chat message over the active netcode-v2 session as this client, through the same
    /// send path the in-game chat box uses: submit it to the relay's chat channel, then locally
    /// echo it so it renders immediately on this client too (see `bw_scr::send_chat_message`).
    /// `target` selects the receiver scope; omitted, it defaults to [`DebugChatTarget::All`]. No
    /// reply — verify via a peer's rendered chat, or this client's own via `queryState`'s
    /// `chatLog`.
    SendChat {
        text: String,
        #[serde(default)]
        target: DebugChatTarget,
    },
    /// Submit a manual drop request for a disconnected slot over the active netcode-v2 session, as a
    /// survivor would with the overlay's Drop button — the identical [`crate::netcode_v2::TurnState::request_drop`]
    /// call. Fire-and-forget: the relay honors it only once the slot has been down past its floor,
    /// and the sole confirmation is the slot's synced leave. No reply — verify via `queryState`
    /// (`turnState.disconnect.rows[..].dropRequested`, then the slot's `required` going `false` once
    /// the leave applies).
    RequestDrop { slot: u8 },
    /// Toggle the in-game `/netstat` network-stats overlay on this client — the identical
    /// [`crate::netcode_v2::TurnState::toggle_net_stats`] call the `/netstat` chat command makes.
    /// Fire-and-forget: no reply — verify via `queryState` (`turnState.netStats.visible`, and the
    /// per-slot stats under `turnState.netStats.rows`).
    ToggleNetStats,
    /// Deliberately crash THIS client's game process on the async thread with the given fault, to
    /// exercise the crash handler end to end. No reply, the process dies: verify via the
    /// `[CRASH]` lines in the game log, a fresh non-empty `latest_crash.dmp`, and the crash exit
    /// code the app records.
    Crash { kind: DebugCrashKind },
    /// Drive the rollback probe (see [`crate::rollback_probe`]). Every action replies on
    /// `/game/debug/rollbackProbe` with a [`RollbackProbeResponse`].
    RollbackProbe { action: RollbackProbeAction },
    /// Change the rollback harness's depth and per-player command delays mid-replay (see
    /// [`crate::rollback_harness`]), from the next logic step on. `depth` 0 stops rolling back; a
    /// depth below the largest delay is raised to it. `delays` replaces every player's delay, with
    /// players it does not list getting none. Only works in a replay launched with the harness
    /// armed. No reply — verify via the game log and the harness CSV's `rollback_frames` column.
    SetRollback {
        depth: u32,
        #[serde(default)]
        delays: Vec<DebugRollbackDelay>,
    },
    /// Post a sequence of synthetic input messages to the game window from a worker thread (see
    /// [`post_input`]), so tooling can press keys and click on the in-game overlay. Fire-and-forget:
    /// no reply. Verify via a screenshot or `queryState`.
    ///
    /// The messages are posted, not injected into the OS input queue, so the game's
    /// `GetKeyState`/`GetAsyncKeyState` reads never see them: posting `VK_SHIFT` (or any other
    /// modifier) does not change key state, so shifted or ctrl/alt combinations can't be driven this
    /// way. Mouse coordinates are client-area pixels of the game window, as in a screenshot, and
    /// the game follows them only while its window is not the foreground window: in the foreground
    /// it reads the real cursor.
    Input { events: Vec<DebugInputEvent> },
    /// Ask a sandbox game for what one of its overlay controls asks: the request is queued exactly
    /// as the control queues it, and carried out at the start of the next logic step. No reply —
    /// verify via `queryState`'s `sandbox`. Does nothing outside a sandbox game.
    Sandbox { action: DebugSandboxAction },
}

/// What a [`DebugControlCommand::Sandbox`] asks of the sandbox game.
#[derive(Debug, Deserialize, Clone, Eq, PartialEq)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum DebugSandboxAction {
    /// In a replay: take its position at frame `at_frame` as a scenario played as the game player
    /// `side`, follow the replay `frames` frames on, and write the scenario, with the commands its
    /// players gave over those frames, and the units every second to `path` (see
    /// `bw_scr::sandbox::practice`). With `drop_side`, `side`'s commands from that frame on are left
    /// out of the replay. Asked before the replay reaches the frame.
    PracticeCapture {
        side: u8,
        at_frame: u32,
        frames: u32,
        path: String,
        #[serde(default)]
        drop_side: bool,
    },
    /// In a replay: practice from the frame it steps to next as the game player `side`, as the
    /// replay viewer's Practice from here does: the position taken, the replay followed on, and a
    /// sandbox game of it opened by the app. The replay has to be playing.
    Practice {
        side: u8,
    },
    /// In a game of a scenario taken from a replay: note the units of every run every second, as
    /// lines of JSON appended to `path`.
    PracticeNoteRuns {
        path: String,
    },
    /// Save the game over the scenario it was started from or last saved as (a game started without
    /// one saves a new one): once it has run on from the setup, the moment it has reached, made the
    /// setup, or with `start` the setup, the game left as it is.
    Save {
        #[serde(default)]
        start: bool,
    },
    /// Stand the game on the setup again, paused: from running, from a take of the reference run,
    /// which this ends and makes the reference run, or from a scenario played from the setup.
    BackToSetup,
    /// Go back to the setup, running on from it if the game was running.
    Restart,
    /// Make the moment the game has reached the setup, and stand the game on it, paused.
    StartFromHere,
    /// Record the scenario's reference run from the setup, the person's commands kept.
    Record,
    /// Watch the reference run from the start, opening the scenario on the setup when asked while
    /// making it.
    Watch,
    /// Try the scenario from the start, a new attempt, opening it on the setup when asked while
    /// making it.
    Try,
    /// Go on from the moment watching stopped at.
    Continue,
    /// Rewind the attempt being tried by at least five seconds of game time.
    Rewind,
    /// End the attempt being tried and review it.
    Stop,
    /// Review the run shown from frame `frame` of it.
    Seek {
        frame: u32,
    },
    /// Turn from the attempt reviewed to the reference run, or back, at the same frame.
    Flip,
    /// Try on from the frame of the run shown, as a new attempt.
    TryFromHere,
    /// Pause the world or resume it, where the person can: resumed on the setup, the game runs from
    /// it.
    /// Show which units get through the gaps beside buildings, or stop.
    CheckWalls {
        on: bool,
    },
    SetPaused {
        paused: bool,
    },
    /// Simulate one frame while paused.
    StepFrame,
    /// Run at `quarters` quarters of full speed (1 to 32), where the person can set the speed.
    SetSpeed {
        quarters: u32,
    },
    /// Reveal the map, or hide it again.
    SetReveal {
        on: bool,
    },
    /// Show the moments' hints this way from the next attempt on: `always`, `fading` or `off`.
    SetHints {
        hints: String,
    },
    /// Send what the local player's input sends to give the game command `command` to the units of
    /// `unit_type` of the player the person acts as (see `ActAs`): a selection of them (as many as a selection holds, first in
    /// the unit array first), then the command. Both go through the game's command sender, as a
    /// click on the command card's do. A command of another length than the game reads is dropped.
    Command {
        unit_type: u16,
        command: Vec<u8>,
    },
    /// Makes `count` units of `unit_type` for game player `player` around map pixel (`x`, `y`), as
    /// a press on the map with them in hand does.
    Spawn {
        unit_type: u16,
        player: u8,
        count: u32,
        x: i32,
        y: i32,
    },
    /// Sets the level of the upgrade `upgrade` of game player `player`, as Settings does.
    SetUpgrade {
        player: u8,
        upgrade: u8,
        level: u8,
    },
    /// Gives game player `player` the tech `tech`, or takes it from them, as Settings does.
    SetTech {
        player: u8,
        tech: u8,
        on: bool,
    },
    /// Removes the goal at index `goal` of the scenario's goals, pass goals first, as its
    /// remove button does.
    RemoveGoal {
        goal: usize,
    },
    /// Adds a pass goal, its players game player ids and its units the game's unique ids.
    AddPassGoal {
        goal: crate::sandbox_scenario::PassGoal,
    },
    /// Adds a fail goal, in the same terms.
    AddFailGoal {
        goal: crate::sandbox_scenario::FailGoal,
    },
    AddArea {
        area: crate::sandbox_scenario::ScenarioArea,
    },
    /// Adds a moment, the units it rings the game's unique ids.
    AddMoment {
        moment: crate::sandbox_scenario::ScenarioMoment,
    },
    /// Removes the moment at index `moment`.
    RemoveMoment {
        moment: usize,
    },
    /// Sets the caption of the moment at index `moment`, as its caption field does.
    SetMomentCaption {
        moment: usize,
        caption: String,
    },
    /// Adds a mark to the moment at index `moment`, in map pixels.
    AddMark {
        moment: usize,
        mark: crate::sandbox_scenario::MomentMark,
    },
    /// Looks over the reference run while making the scenario, as opening the example run does: a
    /// session opened on the setup, held paused at the run's start, its moments editable.
    Preview,
    /// In a scenario taken from a replay: has the other sides play the replay from the next
    /// attempt on (`from_replay`) or hold still, as the Opponent control does.
    SetOpponent {
        from_replay: bool,
    },
    /// In a scenario taken from a replay: opens it as played by its next player, as the Play as
    /// control does.
    SwapSides,
    /// In a scenario taken from a replay and never saved: saves it as launched, as a scenario of
    /// its own, as the Save as a scenario control does.
    SaveLaunched,
    SetVaryLuck {
        on: bool,
    },
    SetVision {
        vision: crate::sandbox_scenario::Vision,
    },
    /// Removes every unit standing inside the map pixels from (`left`, `top`) to (`right`,
    /// `bottom`), the map's resources left alone.
    KillInArea {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    },
    /// Acts as the game player `player`, or as the person themselves for none, as a click on one
    /// of their units does: on the setup, and as the game runs from it.
    ActAs {
        player: Option<u8>,
    },
    /// Sets who gives the game player `player`'s units their orders, as the inspector's Controlled
    /// by does.
    SetControlledBy {
        player: u8,
        controlled_by: crate::sandbox_scenario::ControlledBy,
    },
    /// Sets what the game player `player`'s units do once their recording has played to its end.
    SetRecordingEnd {
        player: u8,
        then: crate::sandbox_scenario::RecordingEnd,
    },
    /// Makes a group of the game player `player`'s units tagged `units`, or of those of them the
    /// person has selected, and opens it, as the inspector's New group from selection does.
    NewRulesGroup {
        player: u8,
        units: Option<Vec<u32>>,
    },
    /// Opens the group at `group` of the game player `player`'s side, or closes the group open for
    /// none, as selecting one in the inspector does.
    OpenRulesGroup {
        player: u8,
        group: Option<usize>,
    },
    /// Sets the frame of a run an order given to the open group is kept at, as the orders strip's
    /// time cursor does.
    SetOrderCursor {
        frame: u32,
    },
    /// Sets the reactions and repeat of the group at `group` of the game player `player`'s side, as
    /// the group's inspector does.
    SetRulesGroup {
        player: u8,
        group: usize,
        fight_back: bool,
        retreat: Option<crate::sandbox_scenario::Retreat>,
        chase: Option<u8>,
        repeat_every: Option<u32>,
    },
    /// Measures a passing attempt by the headline number `headline`, or by none, as the Goals
    /// tool's Headline number does.
    SetHeadline {
        headline: Option<crate::sandbox_scenario::HeadlineMetric>,
    },
    /// Says the author's run is at the level `tier`, as the Goals tool's level picker does.
    SetRunTier {
        tier: crate::sandbox_scenario::LevelTier,
    },
    /// Spaces the bars from the author's run again, as the Goals tool's Set from my run does.
    SetBarsFromRun,
    /// Steps the bar at `index` (0 for Silver) by `delta` of its units, as its stepper does.
    StepBar {
        index: usize,
        delta: i32,
    },
}

/// One step of a [`DebugControlCommand::Input`] sequence.
#[derive(Debug, Deserialize, Clone, Copy, Eq, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum DebugInputEvent {
    /// A key press or release, posted as `WM_KEYDOWN`/`WM_KEYUP` (`WM_SYSKEYDOWN`/`WM_SYSKEYUP` for
    /// F10 and Alt, which Windows delivers as system keys).
    Key { vkey: u16, down: bool },
    /// A character, posted as `WM_CHAR`.
    Char { code: u32 },
    /// Move the cursor to client-area pixel (`x`, `y`).
    MouseMove { x: i32, y: i32 },
    /// Move to (`x`, `y`), then press or release a mouse button there.
    MouseButton {
        x: i32,
        y: i32,
        button: DebugMouseButton,
        down: bool,
    },
    /// Sleep before the next event, so a click can span frames (the game handles posted messages on
    /// its own thread).
    Wait { ms: u32 },
}

#[derive(Debug, Deserialize, Clone, Copy, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum DebugMouseButton {
    Left,
    Right,
}

/// Posts `events` to the game window in order, sleeping for `wait` events. Blocking: meant to run on
/// a worker thread (`tokio::task::spawn_blocking`), never on the game thread. Stops early if the
/// game window doesn't exist or a post fails.
pub fn post_input(events: &[DebugInputEvent]) {
    let Some(hwnd) = crate::forge::debug_window_handle() else {
        warn!("debugControl: input dropped, game window not created yet");
        return;
    };
    for event in events {
        debug!("debugControl: input {event:?}");
        if !post_input_event(hwnd, *event) {
            warn!(
                "debugControl: PostMessageW failed for {event:?}: {}",
                last_error()
            );
            return;
        }
    }
}

fn post_input_event(hwnd: HWND, event: DebugInputEvent) -> bool {
    match event {
        DebugInputEvent::Key { vkey, down } => {
            let sys = matches!(vkey as i32, VK_F10 | VK_MENU);
            let message = match (sys, down) {
                (false, true) => WM_KEYDOWN,
                (false, false) => WM_KEYUP,
                (true, true) => WM_SYSKEYDOWN,
                (true, false) => WM_SYSKEYUP,
            };
            post(hwnd, message, vkey as usize, key_lparam(vkey, down))
        }
        DebugInputEvent::Char { code } => post(hwnd, WM_CHAR, code as usize, 1),
        DebugInputEvent::MouseMove { x, y } => post_mouse_move(hwnd, x, y),
        DebugInputEvent::MouseButton { x, y, button, down } => {
            if !post_mouse_move(hwnd, x, y) {
                return false;
            }
            let (message, flag) = match (button, down) {
                (DebugMouseButton::Left, true) => (WM_LBUTTONDOWN, MK_LBUTTON),
                (DebugMouseButton::Left, false) => (WM_LBUTTONUP, MK_LBUTTON),
                (DebugMouseButton::Right, true) => (WM_RBUTTONDOWN, MK_RBUTTON),
                (DebugMouseButton::Right, false) => (WM_RBUTTONUP, MK_RBUTTON),
            };
            let held = match down {
                true => HELD_MOUSE_BUTTONS.fetch_or(flag, Ordering::Relaxed) | flag,
                false => HELD_MOUSE_BUTTONS.fetch_and(!flag, Ordering::Relaxed) & !flag,
            };
            post(hwnd, message, held, mouse_lparam(x, y))
        }
        DebugInputEvent::Wait { ms } => {
            std::thread::sleep(Duration::from_millis(ms as u64));
            true
        }
    }
}

/// The mouse buttons posted input holds down, as the `MK_*` flags a mouse message's `wparam`
/// carries. The game ends a drag on a mouse move that doesn't say the button is still held.
static HELD_MOUSE_BUTTONS: AtomicUsize = AtomicUsize::new(0);

/// Moves the cursor the game reads to client-area pixel (`x`, `y`) and posts the mouse move for
/// it. The game takes a mouse message's position from the cursor rather than from the message, so
/// the cursor has to be put there first.
fn post_mouse_move(hwnd: HWND, x: i32, y: i32) -> bool {
    let point = mouse_lparam(x, y);
    let held = HELD_MOUSE_BUTTONS.load(Ordering::Relaxed);
    post(hwnd, crate::forge::DEBUG_CURSOR_MESSAGE, 0, point)
        && post(hwnd, WM_MOUSEMOVE, held, point)
}

fn post(hwnd: HWND, message: u32, wparam: usize, lparam: isize) -> bool {
    unsafe { PostMessageW(hwnd, message, wparam, lparam) != 0 }
}

/// The `lParam` of a key message: repeat count 1, the scan code, and for a release the
/// previous-state (bit 30) and transition (bit 31) flags.
fn key_lparam(vkey: u16, down: bool) -> isize {
    let scan = unsafe { MapVirtualKeyW(vkey as u32, MAPVK_VK_TO_VSC) } & 0xFF;
    let mut lparam = 1u32 | (scan << 16);
    if !down {
        lparam |= (1 << 30) | (1 << 31);
    }
    lparam as i32 as isize
}

/// `MAKELPARAM(x, y)`: the low 16 bits of each coordinate, x in the low word.
fn mouse_lparam(x: i32, y: i32) -> isize {
    ((x as u32 & 0xFFFF) | ((y as u32 & 0xFFFF) << 16)) as i32 as isize
}

/// One player's command delay for [`DebugControlCommand::SetRollback`].
#[derive(Debug, Deserialize, Clone, Copy, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DebugRollbackDelay {
    /// Storm player id.
    pub player: u8,
    pub frames: u32,
}

/// The fault [`DebugControlCommand::Crash`] raises.
#[derive(Debug, Deserialize, Clone, Copy, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum DebugCrashKind {
    /// Write through an invalid pointer: the ordinary crash the handler has always been able to
    /// dump.
    AccessViolation,
    /// Recurse until the thread's stack is exhausted: the crash whose dump has to be written from
    /// another thread, since the faulting one has no stack left to write it with.
    StackOverflow,
    /// End the process with an access violation's code without faulting, as code that handles
    /// its own exceptions and then terminates does: the crash the top-level filter never sees.
    ExceptionExit,
}

/// Raises the requested fault on the calling thread. Never returns normally.
pub fn crash(kind: DebugCrashKind) {
    warn!("debugControl: crashing with {kind:?}");
    match kind {
        DebugCrashKind::AccessViolation => unsafe {
            let target = std::hint::black_box(0x10usize) as *mut u32;
            std::ptr::write_volatile(target, 0xdead_beef);
        },
        DebugCrashKind::StackOverflow => {
            let depth = exhaust_stack(0);
            warn!("debugControl: stack overflow recursion returned at depth {depth}");
        }
        DebugCrashKind::ExceptionExit => unsafe {
            use winapi::um::processthreadsapi::{GetCurrentProcess, TerminateProcess};
            TerminateProcess(GetCurrentProcess(), 0xc000_0005);
        },
    }
}

fn exhaust_stack(depth: usize) -> usize {
    // A page-sized frame the optimizer can't drop, and a recursion it can't prove unconditional.
    let mut frame = [0u8; 4096];
    frame[depth % frame.len()] = depth as u8;
    std::hint::black_box(&frame);
    if std::hint::black_box(true) {
        1 + exhaust_stack(depth + 1)
    } else {
        depth
    }
}

/// What a [`DebugControlCommand::RollbackProbe`] asks the probe to do.
#[derive(Debug, Deserialize, Eq, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RollbackProbeAction {
    /// Arm the probe: open a fresh csv and start counting. Instrumentation attaches to BW on the
    /// game thread's next logic step, so the first frame or two after this may be unmeasured.
    Start,
    /// Disarm the probe and flush the csv.
    Stop,
    /// Ask a single logic step to simulate `frames` frames, and report how many it actually
    /// simulated and how long that took. Replies only once the step has run.
    Batch { frames: u32 },
    /// Write the allocation tables seen so far (busiest call sites, per-tag counts, and the
    /// blocks allocated inside a logic step that are still live) to the game log and the csv.
    DumpAllocations,
}

/// Reply payload for [`DebugControlCommand::RollbackProbe`], sent on `/game/debug/rollbackProbe`.
#[derive(Debug, Clone, Eq, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RollbackProbeResponse {
    Status(RollbackProbeStatus),
    Batch(RollbackProbeBatchResult),
}

/// Where the probe stands right now.
#[derive(Debug, Clone, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RollbackProbeStatus {
    /// Whether the probe is armed. Arming takes effect on the game thread's next logic step.
    pub active: bool,
    /// How many logic steps have been written to the csv this run.
    pub frames_logged: u32,
    /// The csv being written, or `None` if one could not be opened.
    pub path: Option<String>,
}

/// What one batched logic step did.
#[derive(Debug, Clone, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RollbackProbeBatchResult {
    /// Frames the request asked a single logic step to simulate.
    pub requested: u32,
    /// Frames the game frame counter actually advanced over that call.
    pub simulated: u32,
    /// Wall time the call took.
    pub elapsed_micros: u64,
    /// `None` when the batch ran; otherwise why it did not (no logic step reached it in time).
    pub error: Option<String>,
}

/// The chat scope for [`DebugControlCommand::SendChat`], a serde-friendly mirror of
/// [`crate::netcode_v2::ChatTarget`] (which isn't itself `Deserialize` — production code only
/// ever builds one from the in-game `MsgFltr` dialog's live state, never from JSON).
#[derive(Debug, Deserialize, Default, Eq, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DebugChatTarget {
    #[default]
    All,
    Allies,
    Observers,
    Player {
        slot: u8,
    },
}

/// Reply payload for [`DebugControlCommand::QueryState`], sent on `/game/debug/state`.
#[derive(Debug, Clone, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DebugStateResponse {
    /// `None` when no netcode v2 session is live (native/legacy transport, or the turn state is gone).
    pub turn_state: Option<TurnStateSnapshot>,
    /// `None` outside a sandbox game.
    pub sandbox: Option<SandboxSnapshot>,
}

/// What a sandbox game has done that a check compares, for `queryState` verification. The
/// simulation's state is given as the sync probe reads it, the same text the game log shows, or as
/// the state hash alone: equal states read the same. The lists keep only the most recent entries,
/// numbered by `seq` across all of them, so a check can wait for an entry newer than the last it
/// saw.
#[derive(Debug, Clone, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxSnapshot {
    pub mode: SandboxSnapshotMode,
    /// How many frames the game has run on from the setup.
    pub clock: u32,
    pub paused: bool,
    /// Whether going back to the setup would drop something the person changed since.
    pub edited: bool,
    /// The frame the last logic step left the simulation at, or `None` before the first.
    pub frame: Option<u32>,
    /// Whether the units of the scenario the game was started from have been made and brought to
    /// their saved states. Always `true` in a game started without a scenario.
    pub settled: bool,
    /// The other player the person acts as, or `None` while they are themselves.
    pub acting_as: Option<u8>,
    /// How bringing the scenario's units to their saved states went, or `None` where none had a
    /// state to be brought to.
    pub settle: Option<SandboxSettleReport>,
    /// Each time the setup was kept to come back to, as the game ran from it, or put back.
    pub positions: Vec<SandboxPositionNote>,
    /// What happened to the runs of the scenario played: each started, ended, sought, rewound or
    /// recorded, with the state hash it left the world in.
    pub runs: Vec<SandboxRunNote>,
    /// Each attempt ended, as it is kept.
    pub attempts: Vec<SandboxAttemptNote>,
    /// The scenario played as it stands, while one is.
    pub session: Option<SandboxSessionNote>,
    /// The levels the builder makes of the scenario, while it is edited.
    pub draft_levels: Option<SandboxDraftLevelsNote>,
    /// The state hash at each frame of the reference run as it was last played, by its frame: the
    /// first entry is frame 1.
    pub reference_hashes: Vec<String>,
    /// Each save the app answered, or that failed before it could be sent.
    pub saves: Vec<SandboxSaveNote>,
    /// What the check of walls shows, while it is on.
    pub walls: Option<SandboxWallsNote>,
}

#[derive(Debug, Clone, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxWallsNote {
    pub gaps: Vec<SandboxWallGap>,
    /// Every unit that isn't a building.
    pub units: Vec<SandboxWallUnit>,
}

/// A gap beside a building: the line across it in map pixels, and the ids of the kinds of unit that
/// get through, all of them where it is `open`.
#[derive(Debug, Clone, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxWallGap {
    pub from: (i32, i32),
    pub to: (i32, i32),
    pub fits: Vec<u16>,
    pub open: bool,
}

#[derive(Debug, Clone, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxWallUnit {
    pub unit_type: u16,
    pub player: u8,
    pub x: i16,
    pub y: i16,
}

#[derive(Debug, Clone, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxDraftLevelsNote {
    /// The levels, kept while there is no pass goal too.
    pub levels: Option<crate::sandbox_scenario::ScenarioLevels>,
    /// The author's run the bars are spaced from: its headline value in the levels' headline
    /// number and where it came from (`reference`, `try` or `saved`).
    pub run: Option<u32>,
    pub run_source: Option<String>,
    /// The level the author says their run is at.
    pub run_tier: crate::sandbox_scenario::LevelTier,
}

#[derive(Debug, Clone, Copy, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SandboxSnapshotMode {
    /// On the setup.
    Setup,
    /// Run on from it, paused or not.
    Run,
    Opening,
    Watch,
    Try,
    Review,
}

#[derive(Debug, Clone, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxSettleReport {
    /// The logic steps it took.
    pub steps: u32,
    /// The states reached, of `total`.
    pub reached: u32,
    pub total: u32,
    /// Each state given up on: the scenario unit's index, the state and why.
    pub given_up: Vec<String>,
}

#[derive(Debug, Clone, Copy, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SandboxPositionKind {
    Kept,
    PutBack,
}

#[derive(Debug, Clone, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxPositionNote {
    pub seq: u32,
    pub kind: SandboxPositionKind,
    /// The frame of the position kept or put back.
    pub frame: u32,
    pub state: String,
}

#[derive(Debug, Clone, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxRunNote {
    pub seq: u32,
    /// `reference` or `attempt`.
    pub run: String,
    /// `start`, `end`, `seek`, `rewind`, `tryFromHere`, `record`, `recorded`, `recordedSides`
    /// (a take that gave orders only to computer players' sides, the reference run kept),
    /// `playback` (what the playback of its computer players' commands did, as an attempt or a run
    /// from the setup ends), or `rules` (what the simple rules of its computer players' sides did,
    /// as an attempt, the reference run or a run from the setup ends).
    pub event: String,
    /// The frame of the run, counted from its start.
    pub frame: u32,
    /// The state hash, 16 hex digits.
    pub state: String,
    /// For a rewind, the hash of the keyframe it went back to as the keyframe was taken.
    pub keyframe: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub playback: Option<SandboxPlaybackNote>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rules: Option<SandboxRulesNote>,
}

/// What the simple rules of a run's computer players' sides did.
#[derive(Debug, Clone, Copy, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxRulesNote {
    /// Group orders given at their frames, and of those the ones of a round after the first.
    pub orders: u32,
    pub repeats: u32,
    pub fought_back: u32,
    pub retreated: u32,
    pub chased: u32,
    pub gave_up: u32,
    /// Units sent back to their group's order, or their retreat, after a reaction.
    pub returned: u32,
}

/// What the playback of a run's computer players' commands did.
#[derive(Debug, Clone, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxPlaybackNote {
    pub played: u32,
    pub dropped: u32,
    pub found_by_place: u32,
    /// Orders at an enemy unit gone, given as attack-moves to where it was.
    pub converted: u32,
    /// Units sent again to where an order sent them, as they sat idle short of it.
    pub retried: u32,
    /// Units sent on by what their side does once its recording has ended.
    pub sent_on: u32,
    /// The sides that handed over to what they do once their commands end before those ran out,
    /// the run having drifted too far from the replay's: each one's game player and frame.
    pub handed_over: Vec<(u8, u32)>,
}

#[derive(Debug, Clone, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxAttemptNote {
    pub seq: u32,
    pub attempt: crate::sandbox_scenario::ScenarioAttempt,
}

#[derive(Debug, Clone, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxSessionNote {
    /// The run the world is in: `reference`, `attempt`, or `None` at the start.
    pub shown: Option<String>,
    pub run_frame: u32,
    pub run_frames: Option<u32>,
    /// The moment watching stopped at.
    pub held_at: Option<usize>,
    pub reference_matches: bool,
    pub attempts: u32,
    pub can_rewind: bool,
    /// Whether it is the builder looking over the reference run.
    pub preview: bool,
    /// The goals in the run shown, pass goals first.
    pub goals: Vec<SandboxGoalNote>,
    /// The goals in the reference run at the same frame, while an attempt is shown.
    pub reference_goals: Option<Vec<SandboxGoalNote>>,
    /// Each moment: `upcoming`, `up`, `done`, `missed` or `shown`, and whether its hint shows.
    pub moments: Vec<SandboxMomentNote>,
    /// How far the reference run has been followed through as the session opened, until it has.
    pub following: Option<SandboxFollowingNote>,
    /// The scenario's levels, while it has them.
    pub levels: Option<crate::sandbox_scenario::ScenarioLevels>,
    /// The best level reached at the scenario.
    pub best: Option<crate::sandbox_scenario::ScenarioBest>,
    /// The headline value of the run shown, and of the other run at the same frame while an
    /// attempt is reviewed.
    pub headline: Option<u32>,
    pub compared_headline: Option<u32>,
    /// The level the last attempt reached, and whether it was the best so far.
    pub attempt_level: Option<crate::sandbox_scenario::AttemptLevel>,
    pub new_best: bool,
    /// The level the reference run reached, once followed to its end.
    pub reference_level: Option<crate::sandbox_scenario::AttemptLevel>,
    /// What a scenario taken from a replay is switched to, while one is played.
    pub cut: Option<SandboxCutNote>,
}

#[derive(Debug, Clone, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxCutNote {
    /// The race the person plays.
    pub you: crate::sandbox_scenario::Race,
    /// Whether the other sides play the replay's commands, rather than hold still.
    pub from_replay: bool,
    /// Whether playing as another side was asked for.
    pub swapping: bool,
    /// Whether it was never saved.
    pub unsaved: bool,
    /// The name it was saved under in this game, once it has been.
    pub saved_as: Option<String>,
}

#[derive(Debug, Clone, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxFollowingNote {
    /// The frame of the run it has got to.
    pub frame: u32,
    /// The frames the run lasts.
    pub frames: u32,
    /// Whether something asked for waits for it.
    pub waiting: bool,
}

#[derive(Debug, Clone, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxGoalNote {
    pub pass: bool,
    /// The goal's kind as the scenario format names it.
    pub kind: String,
    pub value: u32,
    pub target: u32,
    /// `pending`, `met` or `failed`.
    pub state: String,
}

#[derive(Debug, Clone, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxMomentNote {
    pub state: String,
    pub hinted: bool,
}

#[derive(Debug, Clone, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxSaveNote {
    pub seq: u32,
    /// The scenario saved, or `None` if it wasn't.
    pub id: Option<String>,
    /// Why it wasn't saved.
    pub error: Option<String>,
}

/// A point-in-time read of [`crate::netcode_v2::TurnState`], for verification tooling.
#[derive(Debug, Clone, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnStateSnapshot {
    /// This client's own rp2 slot.
    pub local_slot: u8,
    /// The latency buffer (in turns) currently in force.
    pub latency_turns: u32,
    /// Local turns handed to the driver but not yet executed by the sim.
    pub outstanding_turns: u32,
    /// One entry per session-roster slot.
    pub slots: Vec<TurnSlotSnapshot>,
    /// The last `CHAT_LOG_CAPACITY` chat lines this client has rendered (its own, and any peer's),
    /// oldest first. See [`crate::netcode_v2::TurnState::record_chat`].
    pub chat_log: Vec<DebugChatLogEntry>,
    /// What the survivor disconnect overlay is showing right now, so verification can assert the
    /// two-tier timing and the manual-drop unlock without reading pixels.
    pub disconnect: DisconnectViewSnapshot,
    /// The `/netstat` overlay's visibility and a compact read of its instrumentation, so a headless
    /// agent can toggle it and assert on the stats without reading pixels.
    pub net_stats: NetStatsSnapshot,
}

/// A read of the survivor disconnect overlay's current state, for `queryState` verification. Mirrors
/// exactly what the overlay derives from the same turn state, so an assertion here proves what the
/// overlay would draw.
#[derive(Debug, Clone, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DisconnectViewSnapshot {
    /// This client's own connection state, deciding the prominent self notice. Driven only by the
    /// real self-link signal, never by a guess from the remote roster's behavior — see
    /// [`DisconnectSelfState`]'s doc comment.
    pub self_state: DisconnectSelfState,
    /// One entry per blocking or relay-confirmed remote player. Empty unless `selfState` is `ok`.
    pub rows: Vec<DisconnectRowSnapshot>,
}

/// This client's own connection state within a [`DisconnectViewSnapshot`]. Never a guess: an
/// unconfirmed stall — even one covering every remaining remote participant, as
/// in a 1v1 the instant the lone opponent drops — is exactly as likely to be their link as ours, so
/// it is never asserted as a self-connection problem; it shows as a per-peer stall row instead (see
/// `DisconnectTier::Stall`).
#[derive(Debug, Clone, Copy, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum DisconnectSelfState {
    /// Our link is fine; any rows are about peers.
    Ok,
    /// The relay confirmed our own link is down; the driver auto-reconnects.
    Reconnecting,
    /// Our link is down for good; the notice offers to leave the game.
    Disconnected,
    /// The relay evicted us for a desync; the notice says so and offers to leave the game.
    Desynced,
}

/// Which disconnect tier a [`DisconnectRowSnapshot`] is in.
#[derive(Debug, Clone, Copy, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum DisconnectTier {
    /// The sim is blocked on this player, but the relay has not confirmed a link death — no drop
    /// offered.
    Stall,
    /// The relay confirmed this player's link is down; the drop unlocks once `elapsedSeconds`
    /// crosses the threshold.
    Confirmed,
}

/// One disconnect-overlay row within a [`DisconnectViewSnapshot`].
#[derive(Debug, Clone, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DisconnectRowSnapshot {
    /// The rally-point2 slot this row is about; the target of a manual drop.
    pub slot: u8,
    /// The session user occupying that slot.
    pub user_id: SbUserId,
    /// Which tier the row is in.
    pub tier: DisconnectTier,
    /// How long the condition has run, in whole seconds (confirmed-disconnect wait, or sustained
    /// stall).
    pub elapsed_seconds: u64,
    /// Whether the manual drop is available (a confirmed row past the unlock threshold).
    pub drop_unlocked: bool,
    /// Whether a drop was requested for this slot within the recent acknowledgement window.
    pub drop_requested: bool,
}

/// A compact read of the `/netstat` overlay's instrumentation, for `queryState` verification: the
/// overlay's visibility plus the same per-slot arrival/stall figures and buffer/link history counts
/// the overlay derives from the turn state. Present whether or not the overlay is drawn, so a
/// headless agent can read the stats and assert on them without a screenshot.
#[derive(Debug, Clone, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetStatsSnapshot {
    /// Whether the overlay is currently toggled on.
    pub visible: bool,
    /// The latency buffer depth (in turns) currently in force.
    pub buffer_turns: u32,
    /// How many times the buffer depth has changed since the game started.
    pub buffer_change_count: u32,
    /// Whether this client's own relay link is currently up.
    pub link_up: bool,
    /// How many times the own link has gone down since the game started.
    pub link_down_count: u32,
    /// One entry per remote roster slot with a storm mapping.
    pub rows: Vec<NetStatRowSnapshot>,
}

/// How a departed player left, within a [`NetStatRowSnapshot`].
#[derive(Debug, Clone, Copy, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum DepartureSnapshot {
    /// A deliberate exit (quit, surrender).
    Left,
    /// An unclean drop (the peer stopped responding).
    Dropped,
}

/// One remote slot's row within a [`NetStatsSnapshot`].
#[derive(Debug, Clone, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetStatRowSnapshot {
    /// The rally-point2 slot this row is about.
    pub slot: u8,
    /// The session user occupying that slot.
    pub user_id: SbUserId,
    /// Milliseconds since this slot's most recent turn arrived, or `null` if none has yet.
    pub last_turn_age_ms: Option<u64>,
    /// The slot's EWMA inter-arrival interval in milliseconds, or `null` before two turns arrived.
    pub ewma_interval_ms: Option<u64>,
    /// The largest inter-arrival gap in the recent (~60 s) window, in milliseconds.
    pub max_gap_ms: u64,
    /// Milliseconds the sim spent blocked on this slot in the recent (~60 s) window.
    pub recent_stall_ms: u64,
    /// Milliseconds the sim spent blocked on this slot over the whole game so far.
    pub lifetime_stall_ms: u64,
    /// How many distinct stall episodes this slot has caused.
    pub episode_count: u32,
    /// How this player departed the session, or `null` while they are still in the game.
    pub departed: Option<DepartureSnapshot>,
}

/// One rendered chat line, recorded at injection time for [`DebugControlCommand::QueryState`]
/// verification. Captures what the classic chat record actually carried, not the raw wire
/// message, so it reflects the sender id and text exactly as the overlay/replay saw them —
/// truncation included.
#[derive(Debug, Clone, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DebugChatLogEntry {
    /// The game player id the message was attributed to: 0-7 for players, 0x80-0x83 for
    /// observers (see `bw_scr::chat::ChatManager::handle_message`'s player-id ranges).
    pub sender_game_id: u8,
    /// The message text as injected (already truncated to the classic chat record's capacity).
    pub text: String,
    /// Whether this client authored the message (`true`) or received it from a peer (`false`).
    pub own: bool,
}

/// Per-slot detail within a [`TurnStateSnapshot`].
#[derive(Debug, Clone, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnSlotSnapshot {
    /// The rally-point2 slot this entry describes.
    pub slot: u8,
    /// The SB user occupying this slot, per the session roster.
    pub user_id: SbUserId,
    /// The BW storm id this slot maps to. `None` until the slot↔storm mapping solidifies during
    /// join (serialized as `null`, never omitted, so the app can distinguish "not yet mapped"
    /// from "field absent").
    pub storm_id: Option<u8>,
    /// Whether this slot currently gates step readiness; cleared by a synced leave.
    pub required: bool,
    /// Inbound FIFO depth for this slot's storm id.
    pub queued_turns: usize,
    /// Whether a turn for this slot is currently sitting in the dispatch buffers.
    pub has_dispatch: bool,
}

/// Reply payload for [`DebugControlCommand::Screenshot`], sent on `/game/debug/screenshot`.
#[derive(Debug, Clone, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DebugScreenshotResponse {
    /// `None` when capture failed; `error` then says why.
    pub screenshot: Option<DebugScreenshot>,
    pub error: Option<String>,
}

/// A single captured frame of the game window.
#[derive(Debug, Clone, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DebugScreenshot {
    pub width: u32,
    pub height: u32,
    /// The captured frame, encoded as a base64 PNG.
    pub png_base64: String,
}

/// Captures this client's own game window and returns it as a PNG, or an error message
/// describing why the capture failed.
///
/// This is a blocking call meant to run on a worker thread (`tokio::task::spawn_blocking`), never
/// on the game thread: it only reads pixels back from the window through GDI/DWM and never
/// touches BW memory, unlike [`DebugControlCommand::ForceUnsyncedLeave`], which has to run on the game
/// thread to touch native state safely.
pub fn capture_screenshot() -> DebugScreenshotResponse {
    match try_capture_screenshot() {
        Ok(screenshot) => DebugScreenshotResponse {
            screenshot: Some(screenshot),
            error: None,
        },
        Err(message) => DebugScreenshotResponse {
            screenshot: None,
            error: Some(message),
        },
    }
}

fn try_capture_screenshot() -> Result<DebugScreenshot, String> {
    let hwnd = crate::forge::debug_window_handle()
        .ok_or_else(|| "game window not created yet".to_string())?;

    let mut rect = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    if unsafe { GetWindowRect(hwnd, &mut rect) } == 0 {
        return Err(format!("GetWindowRect failed: {}", last_error()));
    }
    let width = rect.right - rect.left;
    let height = rect.bottom - rect.top;
    if width <= 0 || height <= 0 {
        return Err(format!(
            "game window has no visible area ({width}x{height})"
        ));
    }

    let bitmap_info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width,
            // Negative height requests a top-down DIB, so the pixel rows we read back are
            // already in top-to-bottom order.
            biHeight: -height,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB,
            biSizeImage: 0,
            biXPelsPerMeter: 0,
            biYPelsPerMeter: 0,
            biClrUsed: 0,
            biClrImportant: 0,
        },
        bmiColors: [RGBQUAD {
            rgbBlue: 0,
            rgbGreen: 0,
            rgbRed: 0,
            rgbReserved: 0,
        }],
    };

    let mem_dc = unsafe { CreateCompatibleDC(null_mut()) };
    if mem_dc.is_null() {
        return Err(format!("CreateCompatibleDC failed: {}", last_error()));
    }
    scopeguard::defer! {
        unsafe { DeleteDC(mem_dc); }
    }

    let mut bits: *mut winapi::ctypes::c_void = null_mut();
    let bitmap = unsafe {
        CreateDIBSection(
            mem_dc,
            &bitmap_info,
            DIB_RGB_COLORS,
            &mut bits,
            null_mut(),
            0,
        )
    };
    if bitmap.is_null() || bits.is_null() {
        return Err(format!("CreateDIBSection failed: {}", last_error()));
    }
    scopeguard::defer! {
        unsafe { DeleteObject(bitmap as HGDIOBJ); }
    }

    let previous_object = unsafe { SelectObject(mem_dc, bitmap as HGDIOBJ) };
    scopeguard::defer! {
        unsafe { SelectObject(mem_dc, previous_object); }
    }

    let printed = unsafe { PrintWindow(hwnd, mem_dc, PW_RENDERFULLCONTENT) };
    if printed == 0 {
        // Fall back to a plain BitBlt from the window's own DC. This won't capture
        // DWM-composited content correctly on all configurations, but it's better than nothing
        // if PrintWindow's newer flag isn't supported.
        let window_dc = unsafe { GetDC(hwnd) };
        if window_dc.is_null() {
            return Err("PrintWindow failed and GetDC fallback returned null".to_string());
        }
        scopeguard::defer! {
            unsafe { ReleaseDC(hwnd, window_dc); }
        }

        let blitted = unsafe { BitBlt(mem_dc, 0, 0, width, height, window_dc, 0, 0, SRCCOPY) };
        if blitted == 0 {
            return Err(format!(
                "PrintWindow and BitBlt fallback both failed: {}",
                last_error()
            ));
        }
    }

    unsafe { GdiFlush() };

    let width = width as u32;
    let height = height as u32;
    let pixel_count = (width as usize) * (height as usize);
    // Safety: `bits` was populated by `CreateDIBSection` for a top-down 32bpp DIB of exactly
    // `width * height` pixels, and `GdiFlush` above ensures the GDI writes into it are visible to
    // this thread before we read it back.
    let bgra = unsafe { slice::from_raw_parts(bits as *const u8, pixel_count * 4) };

    let mut rgba = Vec::with_capacity(bgra.len());
    for pixel in bgra.as_chunks::<4>().0 {
        // 32bpp BI_RGB stores each pixel as B, G, R, then a fourth byte GDI leaves undefined, so
        // reorder to RGB and force full opacity rather than trusting that byte as alpha.
        rgba.extend_from_slice(&[pixel[2], pixel[1], pixel[0], 0xFF]);
    }

    let mut png_bytes = Vec::new();
    image::codecs::png::PngEncoder::new(&mut png_bytes)
        .write_image(&rgba, width, height, image::ExtendedColorType::Rgba8)
        .map_err(|e| format!("PNG encode failed: {e}"))?;

    Ok(DebugScreenshot {
        width,
        height,
        png_base64: BASE64_STANDARD.encode(&png_bytes),
    })
}

fn last_error() -> std::io::Error {
    std::io::Error::last_os_error()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn query_state_command_parses_camel_case() {
        let cmd: DebugControlCommand = serde_json::from_str(r#"{"type":"queryState"}"#).unwrap();
        assert_eq!(cmd, DebugControlCommand::QueryState);
    }

    #[test]
    fn force_unsynced_leave_command_parses_camel_case_with_slot() {
        let cmd: DebugControlCommand =
            serde_json::from_str(r#"{"type":"forceUnsyncedLeave","slot":2}"#).unwrap();
        assert_eq!(cmd, DebugControlCommand::ForceUnsyncedLeave { slot: 2 });
    }

    #[test]
    fn sandbox_command_parses_camel_case_actions() {
        let cmd: DebugControlCommand =
            serde_json::from_str(r#"{"type":"sandbox","action":{"kind":"tryFromHere"}}"#).unwrap();
        assert_eq!(
            cmd,
            DebugControlCommand::Sandbox {
                action: DebugSandboxAction::TryFromHere
            }
        );
        let cmd: DebugControlCommand =
            serde_json::from_str(r#"{"type":"sandbox","action":{"kind":"seek","frame":100}}"#)
                .unwrap();
        assert_eq!(
            cmd,
            DebugControlCommand::Sandbox {
                action: DebugSandboxAction::Seek { frame: 100 }
            }
        );
        let cmd: DebugControlCommand =
            serde_json::from_str(r#"{"type":"sandbox","action":{"kind":"save"}}"#).unwrap();
        assert_eq!(
            cmd,
            DebugControlCommand::Sandbox {
                action: DebugSandboxAction::Save { start: false }
            }
        );
        let cmd: DebugControlCommand =
            serde_json::from_str(r#"{"type":"sandbox","action":{"kind":"save","start":true}}"#)
                .unwrap();
        assert_eq!(
            cmd,
            DebugControlCommand::Sandbox {
                action: DebugSandboxAction::Save { start: true }
            }
        );
        let cmd: DebugControlCommand = serde_json::from_str(
            r#"{"type":"sandbox","action":{"kind":"command","unitType":30,"command":[37,0]}}"#,
        )
        .unwrap();
        assert_eq!(
            cmd,
            DebugControlCommand::Sandbox {
                action: DebugSandboxAction::Command {
                    unit_type: 30,
                    command: vec![37, 0],
                }
            }
        );
    }

    #[test]
    fn force_desync_command_parses_camel_case() {
        let cmd: DebugControlCommand = serde_json::from_str(r#"{"type":"forceDesync"}"#).unwrap();
        assert_eq!(cmd, DebugControlCommand::ForceDesync);
    }

    #[test]
    fn screenshot_command_parses_camel_case() {
        let cmd: DebugControlCommand = serde_json::from_str(r#"{"type":"screenshot"}"#).unwrap();
        assert_eq!(cmd, DebugControlCommand::Screenshot);
    }

    #[test]
    fn input_command_parses_camel_case_events() {
        let cmd: DebugControlCommand = serde_json::from_str(
            r#"{"type":"input","events":[
                {"type":"key","vkey":121,"down":true},
                {"type":"char","code":97},
                {"type":"mouseMove","x":10,"y":-2},
                {"type":"mouseButton","x":640,"y":360,"button":"right","down":false},
                {"type":"wait","ms":50}
            ]}"#,
        )
        .unwrap();
        assert_eq!(
            cmd,
            DebugControlCommand::Input {
                events: vec![
                    DebugInputEvent::Key {
                        vkey: 121,
                        down: true
                    },
                    DebugInputEvent::Char { code: 97 },
                    DebugInputEvent::MouseMove { x: 10, y: -2 },
                    DebugInputEvent::MouseButton {
                        x: 640,
                        y: 360,
                        button: DebugMouseButton::Right,
                        down: false,
                    },
                    DebugInputEvent::Wait { ms: 50 },
                ],
            }
        );
    }

    #[test]
    fn input_command_rejects_unknown_button() {
        let result = serde_json::from_str::<DebugControlCommand>(
            r#"{"type":"input","events":[{"type":"mouseButton","x":0,"y":0,"button":"middle","down":true}]}"#,
        );
        assert!(result.is_err());
    }

    #[test]
    fn mouse_lparam_packs_x_low_and_y_high() {
        assert_eq!(mouse_lparam(640, 360), (360 << 16) | 640);
        assert_eq!(mouse_lparam(-1, 0) as u32, 0xFFFF);
    }

    #[test]
    fn key_lparam_sets_transition_bits_on_release() {
        let down = key_lparam(0x41, true) as u32;
        let up = key_lparam(0x41, false) as u32;
        assert_eq!(down & 0xFFFF, 1);
        assert_eq!(down >> 30, 0);
        assert_eq!(up >> 30, 0b11);
        assert_eq!(up & 0x3FFF_FFFF, down);
    }

    #[test]
    fn state_response_serializes_camel_case_with_null_storm_id() {
        let response = DebugStateResponse {
            turn_state: Some(TurnStateSnapshot {
                local_slot: 0,
                latency_turns: 2,
                outstanding_turns: 1,
                slots: vec![TurnSlotSnapshot {
                    slot: 1,
                    user_id: SbUserId(22),
                    storm_id: None,
                    required: false,
                    queued_turns: 0,
                    has_dispatch: false,
                }],
                chat_log: vec![DebugChatLogEntry {
                    sender_game_id: 0,
                    text: "gg".to_string(),
                    own: true,
                }],
                disconnect: DisconnectViewSnapshot {
                    self_state: DisconnectSelfState::Ok,
                    rows: vec![DisconnectRowSnapshot {
                        slot: 1,
                        user_id: SbUserId(22),
                        tier: DisconnectTier::Confirmed,
                        elapsed_seconds: 47,
                        drop_unlocked: true,
                        drop_requested: false,
                    }],
                },
                net_stats: NetStatsSnapshot {
                    visible: true,
                    buffer_turns: 4,
                    buffer_change_count: 2,
                    link_up: true,
                    link_down_count: 1,
                    rows: vec![NetStatRowSnapshot {
                        slot: 1,
                        user_id: SbUserId(22),
                        last_turn_age_ms: Some(42),
                        ewma_interval_ms: None,
                        max_gap_ms: 120,
                        recent_stall_ms: 0,
                        lifetime_stall_ms: 0,
                        episode_count: 0,
                        departed: Some(DepartureSnapshot::Dropped),
                    }],
                },
            }),
            sandbox: Some(SandboxSnapshot {
                mode: SandboxSnapshotMode::Setup,
                clock: 0,
                paused: true,
                edited: false,
                frame: Some(1),
                settled: true,
                acting_as: None,
                settle: Some(SandboxSettleReport {
                    steps: 32,
                    reached: 3,
                    total: 3,
                    given_up: vec![],
                }),
                positions: vec![SandboxPositionNote {
                    seq: 1,
                    kind: SandboxPositionKind::PutBack,
                    frame: 1,
                    state: "hash 0123456789abcdef".to_string(),
                }],
                runs: vec![SandboxRunNote {
                    seq: 3,
                    run: "attempt".into(),
                    event: "rewind".into(),
                    frame: 48,
                    state: "0123456789abcdef".into(),
                    keyframe: Some("0123456789abcdef".into()),
                    playback: None,
                    rules: None,
                }],
                attempts: vec![],
                session: None,
                draft_levels: None,
                reference_hashes: vec!["0123456789abcdef".into()],
                saves: vec![SandboxSaveNote {
                    seq: 2,
                    id: None,
                    error: Some("no".to_string()),
                }],
                walls: Some(SandboxWallsNote {
                    gaps: vec![SandboxWallGap {
                        from: (10, 20),
                        to: (29, 20),
                        fits: vec![37],
                        open: false,
                    }],
                    units: vec![SandboxWallUnit {
                        unit_type: 37,
                        player: 0,
                        x: 5,
                        y: 6,
                    }],
                }),
            }),
        };

        let json = serde_json::to_value(&response).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "turnState": {
                    "localSlot": 0,
                    "latencyTurns": 2,
                    "outstandingTurns": 1,
                    "slots": [{
                        "slot": 1,
                        "userId": 22,
                        "stormId": null,
                        "required": false,
                        "queuedTurns": 0,
                        "hasDispatch": false,
                    }],
                    "chatLog": [{
                        "senderGameId": 0,
                        "text": "gg",
                        "own": true,
                    }],
                    "disconnect": {
                        "selfState": "ok",
                        "rows": [{
                            "slot": 1,
                            "userId": 22,
                            "tier": "confirmed",
                            "elapsedSeconds": 47,
                            "dropUnlocked": true,
                            "dropRequested": false,
                        }],
                    },
                    "netStats": {
                        "visible": true,
                        "bufferTurns": 4,
                        "bufferChangeCount": 2,
                        "linkUp": true,
                        "linkDownCount": 1,
                        "rows": [{
                            "slot": 1,
                            "userId": 22,
                            "lastTurnAgeMs": 42,
                            "ewmaIntervalMs": null,
                            "maxGapMs": 120,
                            "recentStallMs": 0,
                            "lifetimeStallMs": 0,
                            "episodeCount": 0,
                            "departed": "dropped",
                        }],
                    },
                },
                "sandbox": {
                    "mode": "setup",
                    "clock": 0,
                    "paused": true,
                    "edited": false,
                    "frame": 1,
                    "settled": true,
                    "actingAs": null,
                    "settle": { "steps": 32, "reached": 3, "total": 3, "givenUp": [] },
                    "positions": [{
                        "seq": 1,
                        "kind": "putBack",
                        "frame": 1,
                        "state": "hash 0123456789abcdef",
                    }],
                    "runs": [{
                        "seq": 3,
                        "run": "attempt",
                        "event": "rewind",
                        "frame": 48,
                        "state": "0123456789abcdef",
                        "keyframe": "0123456789abcdef",
                    }],
                    "attempts": [],
                    "session": null,
                    "draftLevels": null,
                    "referenceHashes": ["0123456789abcdef"],
                    "saves": [{ "seq": 2, "id": null, "error": "no" }],
                    "walls": {
                        "gaps": [{ "from": [10, 20], "to": [29, 20], "fits": [37], "open": false }],
                        "units": [{ "unitType": 37, "player": 0, "x": 5, "y": 6 }],
                    },
                },
            })
        );
    }

    #[test]
    fn rollback_probe_command_parses_camel_case() {
        let cmd: DebugControlCommand =
            serde_json::from_str(r#"{"type":"rollbackProbe","action":{"kind":"start"}}"#).unwrap();
        assert_eq!(
            cmd,
            DebugControlCommand::RollbackProbe {
                action: RollbackProbeAction::Start,
            }
        );

        let cmd: DebugControlCommand = serde_json::from_str(
            r#"{"type":"rollbackProbe","action":{"kind":"batch","frames":120}}"#,
        )
        .unwrap();
        assert_eq!(
            cmd,
            DebugControlCommand::RollbackProbe {
                action: RollbackProbeAction::Batch { frames: 120 },
            }
        );

        let cmd: DebugControlCommand =
            serde_json::from_str(r#"{"type":"rollbackProbe","action":{"kind":"dumpAllocations"}}"#)
                .unwrap();
        assert_eq!(
            cmd,
            DebugControlCommand::RollbackProbe {
                action: RollbackProbeAction::DumpAllocations,
            }
        );
    }

    #[test]
    fn rollback_probe_response_serializes_camel_case() {
        let response = RollbackProbeResponse::Status(RollbackProbeStatus {
            active: true,
            frames_logged: 480,
            path: Some("C:/logs/rollback-probe-1.csv".to_string()),
        });
        assert_eq!(
            serde_json::to_value(&response).unwrap(),
            serde_json::json!({
                "kind": "status",
                "active": true,
                "framesLogged": 480,
                "path": "C:/logs/rollback-probe-1.csv",
            })
        );

        let cmd: DebugControlCommand = serde_json::from_str(
            r#"{"type":"setRollback","depth":6,"delays":[{"player":1,"frames":6},{"player":3,"frames":2}]}"#,
        )
        .unwrap();
        assert_eq!(
            cmd,
            DebugControlCommand::SetRollback {
                depth: 6,
                delays: vec![
                    DebugRollbackDelay {
                        player: 1,
                        frames: 6
                    },
                    DebugRollbackDelay {
                        player: 3,
                        frames: 2
                    },
                ],
            }
        );
        let cmd: DebugControlCommand =
            serde_json::from_str(r#"{"type":"setRollback","depth":0}"#).unwrap();
        assert_eq!(
            cmd,
            DebugControlCommand::SetRollback {
                depth: 0,
                delays: Vec::new(),
            }
        );

        let response = RollbackProbeResponse::Batch(RollbackProbeBatchResult {
            requested: 120,
            simulated: 120,
            elapsed_micros: 34567,
            error: None,
        });
        assert_eq!(
            serde_json::to_value(&response).unwrap(),
            serde_json::json!({
                "kind": "batch",
                "requested": 120,
                "simulated": 120,
                "elapsedMicros": 34567,
                "error": null,
            })
        );
    }

    #[test]
    fn toggle_net_stats_command_parses_camel_case() {
        let cmd: DebugControlCommand =
            serde_json::from_str(r#"{"type":"toggleNetStats"}"#).unwrap();
        assert_eq!(cmd, DebugControlCommand::ToggleNetStats);
    }

    #[test]
    fn request_drop_command_parses_camel_case_with_slot() {
        let cmd: DebugControlCommand =
            serde_json::from_str(r#"{"type":"requestDrop","slot":1}"#).unwrap();
        assert_eq!(cmd, DebugControlCommand::RequestDrop { slot: 1 });
    }

    #[test]
    fn send_chat_command_parses_camel_case_with_default_target() {
        let cmd: DebugControlCommand =
            serde_json::from_str(r#"{"type":"sendChat","text":"gl hf"}"#).unwrap();
        assert_eq!(
            cmd,
            DebugControlCommand::SendChat {
                text: "gl hf".to_string(),
                target: DebugChatTarget::All,
            }
        );
    }

    #[test]
    fn send_chat_command_parses_camel_case_with_explicit_target() {
        let cmd: DebugControlCommand =
            serde_json::from_str(r#"{"type":"sendChat","text":"gg","target":{"kind":"allies"}}"#)
                .unwrap();
        assert_eq!(
            cmd,
            DebugControlCommand::SendChat {
                text: "gg".to_string(),
                target: DebugChatTarget::Allies,
            }
        );

        let cmd: DebugControlCommand = serde_json::from_str(
            r#"{"type":"sendChat","text":"hi","target":{"kind":"player","slot":3}}"#,
        )
        .unwrap();
        assert_eq!(
            cmd,
            DebugControlCommand::SendChat {
                text: "hi".to_string(),
                target: DebugChatTarget::Player { slot: 3 },
            }
        );
    }

    #[test]
    fn screenshot_response_serializes_camel_case_on_success() {
        let response = DebugScreenshotResponse {
            screenshot: Some(DebugScreenshot {
                width: 1280,
                height: 720,
                png_base64: "abc123".to_string(),
            }),
            error: None,
        };

        let json = serde_json::to_value(&response).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "screenshot": {
                    "width": 1280,
                    "height": 720,
                    "pngBase64": "abc123",
                },
                "error": null,
            })
        );
    }

    #[test]
    fn screenshot_response_serializes_camel_case_on_failure() {
        let response = DebugScreenshotResponse {
            screenshot: None,
            error: Some("game window not created yet".to_string()),
        };

        let json = serde_json::to_value(&response).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "screenshot": null,
                "error": "game window not created yet",
            })
        );
    }
}
