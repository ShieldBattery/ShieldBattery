//! Where a sandbox game is: standing on its setup, or run on from it.
//!
//! A sandbox game has one clock. At 0:00 stands the setup, the position the game goes back to: how
//! the map started, or the moment the person made the setup since. The game runs from it as it
//! starts, and the person changes the world while it runs or while it is paused.
//!
//! What they do then belongs to that moment: Restart puts the setup back as it was when the game
//! ran from it ([`super::state`]), going on running from it if the game was running, or standing on
//! it if it was paused. On the setup the world is held still, and everything done to it there
//! (placing and removing units, setting each player's resources, ordering units of any player, see
//! [`super::control`]) changes the position the game runs from next. Starting from here makes the
//! moment the game has reached the setup, at 0:00 from then on.
//!
//! A game that can't keep its state (a map with EUD triggers) has no way back to 0:00: it runs and
//! pauses, and the position it is in is the only one it has.

use parking_lot::Mutex;

use super::{keep_wanted_cheat_flags, pace, reveal, state};
use crate::bw_scr::BwScr;

#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Mode {
    /// The world stands on the setup, at 0:00.
    Setup,
    /// The game has run on from the setup, and runs or is paused partway.
    Run,
}

/// How far a game has got to running from its setup for the first time.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
enum Started {
    No,
    /// In the first logic step, which simulates the frame the setup is.
    FirstStep,
    /// Run from the setup.
    Yes,
}

struct ModeState {
    mode: Mode,
    started: Started,
    /// The frame count the game ran from the setup at.
    run_from: u32,
    /// Whether the person changed the world since it ran from the setup, which Restart would drop.
    edited: bool,
}

impl ModeState {
    const fn new() -> ModeState {
        ModeState {
            mode: Mode::Setup,
            started: Started::No,
            run_from: 0,
            edited: false,
        }
    }
}

static MODE: Mutex<ModeState> = Mutex::new(ModeState::new());

pub(super) fn mode() -> Mode {
    MODE.lock().mode
}

fn set(mode: Mode) {
    let old = std::mem::replace(&mut MODE.lock().mode, mode);
    if old != mode {
        debug!("Sandbox: mode {old:?} -> {mode:?}");
    }
}

/// How many frames the game has run on from the setup, at frame count `frame`.
pub(super) fn clock_at(frame: u32) -> u32 {
    let state = MODE.lock();
    match state.mode {
        Mode::Run => frame.saturating_sub(state.run_from),
        Mode::Setup => 0,
    }
}

/// Notes that the person changed the world: once the game has run on from the setup, going back to
/// it drops the change.
pub(super) fn note_edited() {
    let mut state = MODE.lock();
    if state.mode == Mode::Run {
        state.edited = true;
    }
}

/// Whether the person changed the world since the game ran from the setup, where that can go back.
pub(super) fn has_edits_to_lose() -> bool {
    MODE.lock().edited && state::is_kept()
}

/// Runs a game that has just started from its setup, the position its first logic step leaves: the
/// first call, in that step, prepares the snapshots the setup is kept with, so that keeping it
/// doesn't wait on them, and the second runs from what the step made.
pub(super) unsafe fn start_if_due(bw: &BwScr) {
    let started = {
        let mut mode = MODE.lock();
        let started = mode.started;
        mode.started = match started {
            Started::No => Started::FirstStep,
            Started::FirstStep | Started::Yes => Started::Yes,
        };
        started
    };
    unsafe {
        match started {
            Started::No => state::prepare(bw),
            Started::FirstStep => run_from_setup(bw),
            Started::Yes => (),
        }
    }
}

/// Takes the game off 0:00, keeping the setup to come back to, still paused if it is: from here on
/// it is to run, or to step. Does nothing where the game has run on from it already.
pub(super) unsafe fn leave_setup(bw: &BwScr) {
    if mode() != Mode::Setup {
        return;
    }
    unsafe {
        let kept = state::save(bw);
        {
            let mut state = MODE.lock();
            state.run_from = bw.rollback_frame_count().unwrap_or(0);
            state.edited = false;
        }
        set(Mode::Run);
        debug!("Sandbox: running from the setup, which was kept: {kept}");
    }
}

/// Runs the game from the setup it stands on.
pub(super) unsafe fn run_from_setup(bw: &BwScr) {
    unsafe {
        leave_setup(bw);
        pace::set_paused(bw, false);
    }
}

/// Stands the game on the setup again, paused, where there is one to go back to; otherwise pauses
/// it where it is.
pub(super) unsafe fn back_to_setup(bw: &BwScr) {
    if mode() != Mode::Run {
        return;
    }
    unsafe {
        pace::set_paused(bw, true);
        if !state::is_kept() {
            debug!("Sandbox: back to the setup: none is kept; paused where the game is");
            return;
        }
        let restored = state::restore(bw);
        if restored {
            keep_wanted_cheat_flags(bw);
            reveal::after_restore(bw);
        }
        // Where it couldn't be put back, the moment reached is all there is to stand on.
        set(Mode::Setup);
        MODE.lock().edited = false;
        debug!("Sandbox: back to the setup, put back: {restored}");
    }
}

/// Goes back to the setup, and runs on from it at the speed the game ran at if it was running. Not
/// where there is no setup to go back to.
pub(super) unsafe fn restart(bw: &BwScr) {
    if mode() != Mode::Run || !state::is_kept() {
        debug!("Sandbox: restart: on the setup already, or no setup is kept");
        return;
    }
    unsafe {
        let (_, paused) = pace::panel();
        back_to_setup(bw);
        if !paused {
            run_from_setup(bw);
        }
    }
}

/// Makes the moment the game has reached the setup, and stands the game on it, paused.
///
/// A moment that can't be kept leaves the game as it was rather than losing it to the setup it ran
/// from.
pub(super) unsafe fn start_from_here(bw: &BwScr) {
    if mode() != Mode::Run || !state::is_kept() {
        debug!("Sandbox: start from here: on the setup already, or no setup is kept");
        return;
    }
    unsafe {
        if !state::save(bw) {
            warn!("Sandbox: start from here: the moment reached couldn't be kept");
            return;
        }
        back_to_setup(bw);
    }
}

/// Puts a new game on its setup.
pub(super) fn reset_for_game_init() {
    *MODE.lock() = ModeState::new();
}
