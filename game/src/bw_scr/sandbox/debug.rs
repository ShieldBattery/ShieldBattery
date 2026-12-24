//! What verification tooling reads of a sandbox game and asks of it, through
//! [`crate::debug_control`]: debug builds only, like everything there.
//!
//! The simulation's state can only be read on the game thread, and the tooling asks from another,
//! so the sandbox notes here, as they happen, what a check compares: the frame reached, and the
//! state the setup was kept and put back with. What the tooling asks for is queued the way the
//! overlay's controls queue it.

use std::sync::atomic::{AtomicU32, Ordering};

use bw_dat::UnitId;
use parking_lot::Mutex;

use super::{Mode, SandboxAction};
use crate::bw_scr::BwScr;
use crate::debug_control::{
    DebugSandboxAction, SandboxPositionKind, SandboxPositionNote, SandboxSnapshot,
    SandboxSnapshotMode,
};
use crate::game_thread;

/// How many positions are kept.
const KEPT_POSITIONS: usize = 32;

/// [`FRAME`]'s value before the first logic step.
const NO_FRAME: u32 = u32::MAX;

static FRAME: AtomicU32 = AtomicU32::new(NO_FRAME);

static POSITIONS: Mutex<Vec<SandboxPositionNote>> = Mutex::new(Vec::new());

/// The number of the next position noted, counted on over every game of the process.
static NEXT_SEQ: AtomicU32 = AtomicU32::new(1);

/// Forgets what was noted in the game before, as a game starts.
pub(super) fn reset_for_game_init() {
    FRAME.store(NO_FRAME, Ordering::Relaxed);
    POSITIONS.lock().clear();
}

/// Notes the frame a logic step has left the simulation at.
pub(super) unsafe fn note_frame(bw: &BwScr) {
    if let Some(frame) = unsafe { bw.rollback_frame_count() } {
        FRAME.store(frame, Ordering::Relaxed);
    }
}

/// Notes that the setup was kept or put back at `frame`, `state` being the simulation's state as
/// the sync probe reads it.
pub(super) fn note_position(kind: SandboxPositionKind, frame: u32, state: &str) {
    let mut positions = POSITIONS.lock();
    if positions.len() >= KEPT_POSITIONS {
        positions.remove(0);
    }
    positions.push(SandboxPositionNote {
        seq: NEXT_SEQ.fetch_add(1, Ordering::Relaxed),
        kind,
        frame,
        state: state.into(),
    });
}

/// Queues `action` the way the overlay control that asks the same queues it.
pub fn act(action: DebugSandboxAction) {
    if !game_thread::is_sandbox() {
        warn!("debugControl: sandbox {action:?} dropped, this is no sandbox game");
        return;
    }
    super::queue(match action {
        DebugSandboxAction::Restart => SandboxAction::Restart,
        DebugSandboxAction::StartFromHere => SandboxAction::StartFromHere,
        DebugSandboxAction::SetPaused { paused } => SandboxAction::SetPaused(paused),
        DebugSandboxAction::StepFrame => SandboxAction::StepFrame,
        DebugSandboxAction::Spawn {
            unit_type,
            player,
            count,
            x,
            y,
            anywhere,
        } => SandboxAction::SpawnUnits {
            unit_id: UnitId(unit_type),
            owner: player,
            count,
            x,
            y,
            anywhere,
        },
    });
}

/// What the sandbox game has done, or `None` outside one.
pub fn snapshot() -> Option<SandboxSnapshot> {
    if !game_thread::is_sandbox() {
        return None;
    }
    let frame = Some(FRAME.load(Ordering::Relaxed)).filter(|&x| x != NO_FRAME);
    Some(SandboxSnapshot {
        mode: match super::mode::mode() {
            Mode::Setup => SandboxSnapshotMode::Setup,
            Mode::Run => SandboxSnapshotMode::Run,
        },
        clock: super::mode::clock_at(frame.unwrap_or(0)),
        paused: super::pace::panel().1,
        frame,
        acting_as: super::control::acting_as_other(),
        positions: POSITIONS.lock().clone(),
    })
}
