//! What a sandbox game is doing: being edited, run from the edited position, or a scenario played.
//!
//! Edit is the world held still: the simulation is paused, and everything the person does to it
//! (placing and erasing units, setting each player's resources and the cheats, ordering units of
//! any player, see [`super::control`]) changes the position Play starts from. A game started to
//! edit a saved scenario starts in Edit, from its first frame; a game started from nothing but a
//! map and its setup starts in Play, its first frame kept as the edited position, so that it runs
//! as soon as it opens.
//!
//! Play runs the game from the edited position. Leaving Play puts the edited position back as it
//! was when Play began ([`super::state`]), unless it was left by Edit from here, which makes the
//! position Play has reached the edited one. Restarting Play puts it back too and runs from it
//! again. A game that can't keep its state (a map with EUD triggers) can't go
//! back: leaving Play there holds the world still where it is. Recording the scenario's reference
//! run is Play with the person's commands kept (see [`super::session`]).
//!
//! The other modes play the scenario (see [`super::session`]): Opening holds the world still on its
//! start, Watch plays the reference run back, Try runs an attempt, and Review plays an attempt or
//! the reference run back again. A game started to play its scenario opens on it from its first
//! frame and never edits it; the builder opens one on the edited position and goes back to Edit
//! after.

use parking_lot::Mutex;

use super::{authoring, control, keep_wanted_cheat_flags, pace, reveal, session, state};
use crate::bw_scr::BwScr;

#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Mode {
    Edit,
    /// The game runs from the edited position.
    Play,
    /// The world is held still on the scenario's start.
    Opening,
    /// The reference run is played back.
    Watch,
    /// An attempt is tried.
    Try,
    /// An attempt or the reference run is played back after an attempt.
    Review,
}

/// How far a game has got to being held still for its first edit, or opened on its scenario.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
enum Started {
    No,
    /// Held still, while the logic step it was held in simulates its frame.
    Held,
    /// On the position the first edit, or the scenario played, starts from.
    Yes,
}

struct ModeState {
    mode: Mode,
    started: Started,
}

static MODE: Mutex<ModeState> = Mutex::new(ModeState {
    mode: Mode::Edit,
    started: Started::No,
});

pub(super) fn mode() -> Mode {
    MODE.lock().mode
}

pub(super) fn set(mode: Mode) {
    let old = std::mem::replace(&mut MODE.lock().mode, mode);
    if old != mode {
        debug!("Sandbox: mode {old:?} -> {mode:?}");
    }
}

/// Holds the world still for the first edit, the first time it is called in a game, and prepares
/// the snapshots Play is taken with, so that entering Play doesn't wait on them. A game started to
/// play its scenario is held on its start instead.
///
/// The logic step the world is held in still simulates its frame, so the position edited, or the
/// scenario played from, is the one the next call finds: that call notes it as the position the
/// scenario opened on, opens a game started to play on it, and runs a game started from no
/// scenario from it in Play.
pub(super) unsafe fn start_if_due(bw: &BwScr) {
    let started = {
        let mut mode = MODE.lock();
        let started = mode.started;
        mode.started = match started {
            Started::No => Started::Held,
            Started::Held | Started::Yes => Started::Yes,
        };
        started
    };
    unsafe {
        match started {
            Started::No => {
                pace::set_paused(bw, true);
                state::prepare(bw);
                if session::is_play() {
                    set(Mode::Opening);
                }
            }
            Started::Held => {
                super::scenario::note_opened(bw);
                session::open_if_play(bw);
                if !session::is_play() && super::scenario::launched_scenario().is_none() {
                    enter_play(bw);
                }
            }
            Started::Yes => (),
        }
    }
}

/// Runs the game from the edited position, keeping that position to come back to. Returns whether
/// it does.
pub(super) unsafe fn enter_play(bw: &BwScr) -> bool {
    if mode() != Mode::Edit {
        return false;
    }
    unsafe {
        control::release(bw);
        let kept = state::save(bw);
        set(Mode::Play);
        session::start_play(bw);
        pace::set_paused(bw, false);
        debug!("Sandbox: Play started; the edited position was kept: {kept}");
        true
    }
}

/// Holds the world still again, back at the edited position where it was kept. A reference run
/// being recorded becomes the scenario's.
pub(super) unsafe fn leave_play(bw: &BwScr) {
    if mode() != Mode::Play {
        return;
    }
    unsafe {
        session::finish_recording(bw);
        session::stop_play(bw);
        let restored = state::restore(bw);
        if restored {
            keep_wanted_cheat_flags(bw);
            reveal::after_restore(bw);
        } else {
            // The position Play reached stays the edited one.
            authoring::drop_lost_while_running();
        }
        set(Mode::Edit);
        // A take has the person act as the sides whose units they select; once it ends they
        // command their own side again, as they did when Play started.
        control::release(bw);
        pace::set_paused(bw, true);
        debug!("Sandbox: back to Edit; the edited position was put back: {restored}");
    }
}

/// Runs Play from the edited position again, at the speed it ran at. Not while recording the
/// reference run, which is of one run, nor where there is no edited position to go back to.
pub(super) unsafe fn restart_play(bw: &BwScr) {
    if mode() != Mode::Play || session::is_recording() || !state::is_kept() {
        debug!("Sandbox: restart Play: not playing, recording, or no position is kept");
        return;
    }
    unsafe {
        leave_play(bw);
        enter_play(bw);
    }
}

/// Makes the position Play has reached the edited one, and holds the world still on it in Edit.
/// Not while recording the reference run, which starts from the position it was recorded from.
///
/// A position that can't be kept leaves Play running rather than losing it to the one Play
/// started from. A game that keeps no position at all has none to lose it to: Edit carries on from
/// where Play stops there.
pub(super) unsafe fn edit_from_here(bw: &BwScr) {
    if mode() != Mode::Play || session::is_recording() {
        debug!("Sandbox: edit from here: not playing, or recording");
        return;
    }
    unsafe {
        let kept = state::save(bw);
        if kept {
            authoring::drop_lost_while_running();
        } else if state::is_kept() {
            warn!("Sandbox: edit from here: the position Play reached couldn't be kept");
            return;
        }
        leave_play(bw);
    }
}

/// Puts a new game in Edit.
pub(super) fn reset_for_game_init() {
    *MODE.lock() = ModeState {
        mode: Mode::Edit,
        started: Started::No,
    };
}
