//! What a sandbox game is doing: standing on its setup, running on from it, or playing a scenario.
//!
//! A sandbox game has one clock. At 0:00 stands the setup, the world held still: everything the
//! person does to it there (placing and removing units, setting each player's resources and the
//! cheats, ordering units of any player, see [`super::control`]) changes the position the game runs
//! from. Every sandbox game opens there, on its first frame, whether it starts from a map or from a
//! saved scenario. One started to try its map out runs from it at once.
//!
//! Running takes the clock off 0:00. The person can do the same things to the world while it runs
//! and while it is paused partway, but what they do then belongs to that moment: Restart puts the
//! setup back as it was when the game ran from it ([`super::state`]), going on running from it if
//! the game was running, or standing on it if it was paused. Starting from here makes the moment
//! the game has reached the setup, at 0:00 from then on. A game that can't keep its state (a map
//! with EUD triggers) has no way back to 0:00: it runs and pauses, and the position it is in is the
//! only one it has. Recording the scenario's reference run is running from the setup with the
//! person's commands kept (see [`super::session`]).
//!
//! The other modes play the scenario (see [`super::session`]): Opening holds the world still on its
//! start, Watch plays the reference run back, Try runs an attempt, and Review plays an attempt or
//! the reference run back again. A game started to play its scenario opens on it from its first
//! frame and has no setup to change; in the others a scenario is played from the setup, and leaving
//! it stands the game on the setup again.

use parking_lot::Mutex;

use super::{authoring, control, keep_wanted_cheat_flags, pace, reveal, session, state};
use crate::bw_scr::BwScr;
use crate::game_thread;

#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Mode {
    /// The world stands on the setup, at 0:00.
    Setup,
    /// The game has run on from the setup, and runs or is paused partway.
    Run,
    /// The world is held still on the scenario's start.
    Opening,
    /// The reference run is played back.
    Watch,
    /// An attempt is tried.
    Try,
    /// An attempt or the reference run is played back after an attempt.
    Review,
}

/// How far a game has got to being held still on its setup, or opened on its scenario.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
enum Started {
    No,
    /// Held still, while the logic step it was held in simulates its frame.
    Held,
    /// On the setup, or the start of the scenario played.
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

pub(super) fn set(mode: Mode) {
    let old = std::mem::replace(&mut MODE.lock().mode, mode);
    if old != mode {
        debug!("Sandbox: mode {old:?} -> {mode:?}");
    }
}

/// Whether what the person does to the world changes the position a scenario is saved from: on the
/// setup, and in a game that keeps none to go back to.
pub(super) fn changes_setup() -> bool {
    match mode() {
        Mode::Setup => true,
        Mode::Run => !state::is_kept(),
        _ => false,
    }
}

/// How many frames the game has run on from the setup, at frame count `frame`.
pub(super) fn clock_at(frame: u32) -> u32 {
    let state = MODE.lock();
    match state.mode {
        Mode::Run => frame.saturating_sub(state.run_from),
        _ => 0,
    }
}

/// Notes that the person changed the world in a way going back to the setup drops.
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

/// Holds the world still on the setup, the first time it is called in a game, and prepares the
/// snapshots the setup is kept with, so that running from it doesn't wait on them. A game started
/// to play its scenario is held on its start instead.
///
/// The logic step the world is held in still simulates its frame, so the setup, or the start the
/// scenario is played from, is the position the next call finds: that call notes it as the one the
/// scenario opened on, and opens a game started to play on it, or runs one started to try its map
/// out.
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
                if game_thread::setup_info().is_some_and(|x| x.is_demo()) {
                    run_from_setup(bw);
                }
            }
            Started::Yes => (),
        }
    }
}

/// Takes the game off 0:00, keeping the setup to come back to, still paused if it is: from here on
/// it is to run, or to step. Returns whether it was on the setup.
pub(super) unsafe fn leave_setup(bw: &BwScr) -> bool {
    if mode() != Mode::Setup {
        return false;
    }
    unsafe {
        let kept = state::save(bw);
        authoring::note_setup_left(bw);
        {
            let mut state = MODE.lock();
            state.run_from = bw.rollback_frame_count().unwrap_or(0);
            state.edited = false;
        }
        set(Mode::Run);
        session::start_play(bw);
        debug!("Sandbox: running from the setup, which was kept: {kept}");
        true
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
/// it where it is. A reference run being recorded becomes the scenario's.
pub(super) unsafe fn back_to_setup(bw: &BwScr) {
    if mode() != Mode::Run {
        return;
    }
    unsafe {
        let recorded = session::finish_recording(bw);
        pace::set_paused(bw, true);
        if !state::is_kept() {
            debug!("Sandbox: back to the setup: none is kept; paused where the game is");
            return;
        }
        session::stop_play(bw);
        let restored = state::restore(bw);
        if restored {
            keep_wanted_cheat_flags(bw);
            reveal::after_restore(bw);
        } else {
            // The moment reached is all there is to stand on.
            authoring::drop_lost_while_running();
        }
        set(Mode::Setup);
        MODE.lock().edited = false;
        // A take has the person act as the sides whose units they select; once it ends they
        // command their own side again, as they did when it started.
        if recorded {
            control::release(bw);
        }
        debug!("Sandbox: back to the setup, put back: {restored}");
    }
}

/// Goes back to the setup, and runs on from it at the speed the game ran at if it was running. Not
/// while recording the reference run, which is of one run, nor where there is no setup to go back
/// to.
pub(super) unsafe fn restart(bw: &BwScr) {
    if mode() != Mode::Run || session::is_recording() || !state::is_kept() {
        debug!("Sandbox: restart: on the setup already, recording, or no setup is kept");
        return;
    }
    unsafe {
        let (_, paused) = pace::panel();
        back_to_setup(bw);
        if !paused && leave_setup(bw) {
            pace::set_paused(bw, false);
        }
    }
}

/// Makes the moment the game has reached the setup, and stands the game on it, paused. Returns
/// whether it does. Not while recording the reference run, which starts from the setup it was
/// recorded from.
///
/// A moment that can't be kept leaves the game as it was rather than losing it to the setup it ran
/// from.
pub(super) unsafe fn start_from_here(bw: &BwScr) -> bool {
    if mode() != Mode::Run || session::is_recording() || !state::is_kept() {
        debug!("Sandbox: start from here: on the setup already, recording, or no setup is kept");
        return false;
    }
    unsafe {
        if !state::save(bw) {
            warn!("Sandbox: start from here: the moment reached couldn't be kept");
            return false;
        }
        authoring::drop_lost_while_running();
        back_to_setup(bw);
        true
    }
}

/// Puts a new game on its setup.
pub(super) fn reset_for_game_init() {
    *MODE.lock() = ModeState::new();
}
