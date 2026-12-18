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
//!
//! Play plays the drill being made (see [`super::authoring`]) from the edited position as a player
//! would play it, and leaving it goes back to Edit at that position. A game started to play its
//! scenario's drill is in Play from its first frame and never edits it.

use parking_lot::Mutex;

use super::{authoring, control, drill, keep_wanted_cheat_flags, pace, reveal, state};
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
        } else {
            // The position Test reached stays the edited one.
            authoring::drop_lost_while_running();
        }
        MODE.lock().mode = Mode::Edit;
        pace::set_paused(bw, true);
        debug!("Sandbox: back to Edit; the edited position was put back: {restored}");
    }
}

/// Plays the drill being made from the edited position, keeping that position to come back to.
/// From Test, the edited position is put back first.
pub(super) unsafe fn enter_play(bw: &BwScr) {
    unsafe {
        if mode() == Mode::Test {
            leave_test(bw);
        }
        if mode() != Mode::Edit {
            return;
        }
        let Some(drill) = authoring::playable() else {
            debug!("Sandbox: play the drill: it has no goal");
            return;
        };
        if let Some(reason) = state::panel().unavailable {
            debug!("Sandbox: play the drill: the edited position can't be kept: {reason}");
            return;
        }
        control::release(bw);
        if !state::save(bw) {
            warn!("Sandbox: play the drill: the edited position couldn't be kept");
            return;
        }
        let (speed, _) = pace::panel();
        MODE.lock().mode = Mode::Play;
        drill::open_from_builder(bw, drill, speed);
    }
}

/// Stops playing the drill being made, back in Edit at the edited position. Does nothing in a game
/// started to play its scenario's drill.
pub(super) unsafe fn leave_play(bw: &BwScr) {
    if mode() != Mode::Play || !drill::is_from_builder() {
        return;
    }
    unsafe {
        let speed = drill::close();
        let restored = state::restore(bw);
        if restored {
            keep_wanted_cheat_flags(bw);
            reveal::after_restore(bw);
        } else {
            authoring::drop_lost_while_running();
        }
        if let Some(speed) = speed {
            pace::set_speed(bw, speed);
        }
        MODE.lock().mode = Mode::Edit;
        pace::set_paused(bw, true);
        info!("Sandbox: back to Edit from the drill; the edited position was put back: {restored}");
    }
}

/// Makes the position Test has reached the edited one.
pub(super) unsafe fn keep_position(bw: &BwScr) {
    if mode() != Mode::Test {
        debug!("Sandbox: keep this position: not testing");
        return;
    }
    let kept = unsafe { state::save(bw) };
    if kept {
        authoring::drop_lost_while_running();
    }
    debug!("Sandbox: kept the position Test reached as the edited one: {kept}");
}

/// Puts a new game in Edit.
pub(super) fn reset_for_game_init() {
    *MODE.lock() = ModeState {
        mode: Mode::Edit,
        started: false,
    };
}
