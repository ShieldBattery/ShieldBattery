//! A sandbox game is either being edited or tested.
//!
//! Edit is the world held still: the simulation is paused, and everything the person does to it
//! (placing and erasing units, setting each player's resources and the cheats, ordering units of
//! any player, see [`super::control`]) changes the position Test starts from. Every game starts in
//! Edit, from its first frame.
//!
//! Test runs the game from the edited position. Leaving Test puts the edited position back as it
//! was when Test began ([`super::state`]), unless Keep this position made the position Test had
//! reached the edited one. A game that can't keep its state (a map with EUD triggers) can't go
//! back: leaving Test there holds the world still where it is.

use parking_lot::Mutex;

use super::{control, drill, keep_wanted_cheat_flags, pace, reveal, state};
use crate::bw_scr::BwScr;

/// Whether the game is being edited or tested.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Mode {
    Edit,
    Test,
    /// The scenario's drill is played (see [`super::drill`]): nothing of it is edited.
    Play,
}

struct ModeState {
    mode: Mode,
    /// Whether the game has been held still for its first edit.
    started: bool,
}

static MODE: Mutex<ModeState> = Mutex::new(ModeState {
    mode: Mode::Edit,
    started: false,
});

pub(super) fn mode() -> Mode {
    MODE.lock().mode
}

/// Holds the world still for the first edit, the first time it is called in a game, and prepares
/// the snapshots Test is taken with, so that entering Test doesn't wait on them.
pub(super) unsafe fn start_if_due(bw: &BwScr) {
    {
        let mut mode = MODE.lock();
        if mode.started {
            return;
        }
        mode.started = true;
    }
    unsafe {
        pace::set_paused(bw, true);
        state::prepare(bw);
        if drill::is_play() {
            MODE.lock().mode = Mode::Play;
            drill::open(bw);
        }
    }
}

/// Runs the game from the edited position, keeping that position to come back to.
pub(super) unsafe fn enter_test(bw: &BwScr) {
    if mode() != Mode::Edit {
        return;
    }
    unsafe {
        control::release(bw);
        let kept = state::save(bw);
        MODE.lock().mode = Mode::Test;
        pace::set_paused(bw, false);
        debug!("Sandbox: Test started; the edited position was kept: {kept}");
    }
}

/// Holds the world still again, back at the edited position where it was kept.
pub(super) unsafe fn leave_test(bw: &BwScr) {
    if mode() != Mode::Test {
        return;
    }
    unsafe {
        let restored = state::restore(bw);
        if restored {
            keep_wanted_cheat_flags(bw);
            reveal::after_restore(bw);
        }
        MODE.lock().mode = Mode::Edit;
        pace::set_paused(bw, true);
        debug!("Sandbox: back to Edit; the edited position was put back: {restored}");
    }
}

/// Makes the position Test has reached the edited one.
pub(super) unsafe fn keep_position(bw: &BwScr) {
    if mode() != Mode::Test {
        debug!("Sandbox: keep this position: not testing");
        return;
    }
    let kept = unsafe { state::save(bw) };
    debug!("Sandbox: kept the position Test reached as the edited one: {kept}");
}

/// Puts a new game in Edit.
pub(super) fn reset_for_game_init() {
    *MODE.lock() = ModeState {
        mode: Mode::Edit,
        started: false,
    };
}
