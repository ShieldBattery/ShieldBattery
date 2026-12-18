//! What verification tooling reads of a sandbox game and asks of it, through
//! [`crate::debug_control`]: debug builds only, like everything there.
//!
//! The simulation's state can only be read on the game thread, and the tooling asks from another,
//! so the sandbox notes here, as they happen, what a check compares: how the scenario's units were
//! brought to their saved states, the state each position was kept and put back with, the state
//! each drill rep started from, and how each save went. What the tooling asks for is queued the
//! way the overlay's controls queue it.

use std::sync::atomic::{AtomicU32, Ordering};

use parking_lot::Mutex;

use super::{Mode, SandboxAction};
use crate::bw::Bw;
use crate::bw_scr::BwScr;
use crate::debug_control::{
    DebugSandboxAction, SandboxGoalNote, SandboxPositionKind, SandboxPositionNote,
    SandboxRepEndNote, SandboxRepNote, SandboxSaveNote, SandboxSettleReport, SandboxSnapshot,
    SandboxSnapshotMode,
};
use crate::game_thread;

/// How many entries each list keeps.
const KEPT_NOTES: usize = 16;

/// [`FRAME`]'s value before the first logic step.
const NO_FRAME: u32 = u32::MAX;

static FRAME: AtomicU32 = AtomicU32::new(NO_FRAME);

static NOTES: Mutex<Notes> = Mutex::new(Notes {
    next_seq: 1,
    settle: None,
    positions: Vec::new(),
    reps: Vec::new(),
    rep_ends: Vec::new(),
    saves: Vec::new(),
});

struct Notes {
    next_seq: u32,
    settle: Option<SandboxSettleReport>,
    positions: Vec<SandboxPositionNote>,
    reps: Vec<SandboxRepNote>,
    rep_ends: Vec<SandboxRepEndNote>,
    saves: Vec<SandboxSaveNote>,
}

impl Notes {
    fn seq(&mut self) -> u32 {
        let seq = self.next_seq;
        self.next_seq += 1;
        seq
    }
}

fn push<T>(list: &mut Vec<T>, entry: T) {
    if list.len() >= KEPT_NOTES {
        list.remove(0);
    }
    list.push(entry);
}

/// Forgets what was noted in the game before, as a game starts.
pub(super) fn reset_for_game_init() {
    FRAME.store(NO_FRAME, Ordering::Relaxed);
    let mut notes = NOTES.lock();
    notes.settle = None;
    notes.positions.clear();
    notes.reps.clear();
    notes.rep_ends.clear();
    notes.saves.clear();
}

/// Notes the frame a logic step has left the simulation at.
pub(super) unsafe fn note_frame(bw: &BwScr) {
    if let Some(frame) = unsafe { bw.rollback_frame_count() } {
        FRAME.store(frame, Ordering::Relaxed);
    }
}

pub(super) fn note_settled(steps: u32, reached: u32, total: u32, given_up: Vec<String>) {
    NOTES.lock().settle = Some(SandboxSettleReport {
        steps,
        reached,
        total,
        given_up,
    });
}

pub(super) fn note_position(kind: SandboxPositionKind, frame: u32, state: &str) {
    let mut notes = NOTES.lock();
    let seq = notes.seq();
    push(
        &mut notes.positions,
        SandboxPositionNote {
            seq,
            kind,
            frame,
            state: state.into(),
        },
    );
}

pub(super) fn note_rep(rep: u32, frame: u32, state: &str) {
    let mut notes = NOTES.lock();
    let seq = notes.seq();
    push(
        &mut notes.reps,
        SandboxRepNote {
            seq,
            rep,
            frame,
            state: state.into(),
        },
    );
}

/// Notes a drill rep that ended on `frame`, with its goals as they stood and the state it ended in.
pub(super) fn note_rep_end(
    rep: u32,
    frame: u32,
    passed: bool,
    goals: &[super::GoalPanel],
    state: &str,
) {
    use super::{GoalKind, GoalState};
    let mut notes = NOTES.lock();
    let seq = notes.seq();
    let goals = goals
        .iter()
        .map(|goal| SandboxGoalNote {
            kind: match goal.kind {
                GoalKind::Kill => "kill",
                GoalKind::Lost => "lost",
                GoalKind::Time => "time",
            }
            .into(),
            value: goal.value,
            target: goal.target,
            state: match goal.state {
                GoalState::Pending => "pending",
                GoalState::Met => "met",
                GoalState::Failed => "failed",
            }
            .into(),
        })
        .collect();
    push(
        &mut notes.rep_ends,
        SandboxRepEndNote {
            seq,
            rep,
            frame,
            passed,
            goals,
            state: state.into(),
        },
    );
}

/// Notes how a save went: the scenario it saved, or why it didn't.
pub(super) fn note_saved(result: Result<&str, &str>) {
    let mut notes = NOTES.lock();
    let seq = notes.seq();
    let (id, error) = match result {
        Ok(id) => (Some(id.into()), None),
        Err(error) => (None, Some(error.into())),
    };
    push(&mut notes.saves, SandboxSaveNote { seq, id, error });
}

/// Queues `action` the way the overlay control that asks the same queues it.
pub fn act(action: DebugSandboxAction) {
    if !game_thread::is_sandbox() {
        warn!("debugControl: sandbox {action:?} dropped, this is no sandbox game");
        return;
    }
    super::queue(match action {
        DebugSandboxAction::Save => SandboxAction::SaveScenario { as_new: false },
        DebugSandboxAction::Test => SandboxAction::EnterTest,
        DebugSandboxAction::Edit => SandboxAction::LeaveTest,
        DebugSandboxAction::StartDrill => SandboxAction::StartDrill,
        DebugSandboxAction::RetryDrill => SandboxAction::RetryDrill,
        DebugSandboxAction::RemoveDrillGoal { goal } => {
            SandboxAction::Drill(super::DrillChange::RemoveGoal(goal))
        }
        DebugSandboxAction::Command { unit_type, command } => SandboxAction::DebugCommand {
            unit_type: bw_dat::UnitId(unit_type),
            command,
        },
    });
}

/// What has been noted of this sandbox game, or `None` outside one.
pub fn snapshot() -> Option<SandboxSnapshot> {
    if !game_thread::is_sandbox() {
        return None;
    }
    let notes = NOTES.lock();
    Some(SandboxSnapshot {
        mode: match super::mode::mode() {
            Mode::Edit => SandboxSnapshotMode::Edit,
            Mode::Test => SandboxSnapshotMode::Test,
            Mode::Play => SandboxSnapshotMode::Play,
        },
        frame: Some(FRAME.load(Ordering::Relaxed)).filter(|&x| x != NO_FRAME),
        settled: super::scenario::is_rebuilt_and_settled(),
        settle: notes.settle.clone(),
        positions: notes.positions.clone(),
        reps: notes.reps.clone(),
        rep_ends: notes.rep_ends.clone(),
        saves: notes.saves.clone(),
    })
}

/// Sends, through the game's command sender as the local player's input does, a selection of the
/// person's units of `unit_type` and then `command`. A burrowed unit isn't selected, as most
/// commands are refused to one, and a command the game refuses to more than one unit selected (a
/// Build, a Train, a Lift off, a Research, an Upgrade or a building's morph) gets one. A command of
/// another length than the game reads is dropped, as the game would misread the turn holding it.
pub(super) unsafe fn send_command(bw: &BwScr, unit_type: bw_dat::UnitId, command: &[u8]) {
    unsafe {
        let Some(person) = super::control::person(bw) else {
            return;
        };
        let length = crate::bw::commands::command_length(command, bw.game_command_lengths());
        if length != Some(command.len()) {
            warn!("debugControl: sandbox command {command:x?} isn't one the game reads; dropped");
            return;
        }
        const ONE_UNIT_COMMANDS: [u8; 6] = [0x0c, 0x1f, 0x2f, 0x30, 0x32, 0x35];
        let most = match ONE_UNIT_COMMANDS.contains(&command[0]) {
            true => 1,
            false => super::orders::SELECTION_SLOTS,
        };
        let units: Vec<crate::bw::unit::Unit> = bw
            .active_units()
            .filter(|x| {
                x.player() == person
                    && x.id() == unit_type
                    && !x.is_burrowed()
                    && !super::is_dying_or_erased(*x)
            })
            .take(most)
            .collect();
        let Some(select) = super::orders::select_command(bw, &units) else {
            return;
        };
        debug!(
            "debugControl: sending a selection of {} units of type {:#x}, then {command:x?}",
            units.len(),
            unit_type.0
        );
        (bw.send_command)(select.as_ptr(), select.len());
        (bw.send_command)(command.as_ptr(), command.len());
    }
}
