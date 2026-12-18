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
use crate::bw_scr::BwScr;
use crate::debug_control::{
    DebugSandboxAction, SandboxPositionKind, SandboxPositionNote, SandboxRepNote, SandboxSaveNote,
    SandboxSettleReport, SandboxSnapshot, SandboxSnapshotMode,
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
    saves: Vec::new(),
});

struct Notes {
    next_seq: u32,
    settle: Option<SandboxSettleReport>,
    positions: Vec<SandboxPositionNote>,
    reps: Vec<SandboxRepNote>,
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
        saves: notes.saves.clone(),
    })
}
