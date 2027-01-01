//! Where a sandbox game is: standing on its setup, or run on from it.
//!
//! A sandbox game has one clock, which says how far into the game it is. The game goes back to its
//! setup: how the map started, at 0:00, or the moment the person made the setup since, at the time
//! the clock said then. The game runs from it as it starts, and the person changes the world while
//! it runs or while it is paused.
//!
//! What they do then belongs to that moment: Restart puts the setup back as it was when the game
//! ran from it ([`super::state`]), going on running from it if the game was running, or standing on
//! it if it was paused. On the setup the world is held still, and everything done to it there
//! (placing and removing units, setting each player's resources, ordering units of any player, see
//! [`super::control`]) changes the position the game runs from next. Starting from here makes the
//! moment the game has reached the setup.
//!
//! A game that can't keep its state (a map with EUD triggers) has no way back to its setup: it runs and
//! pauses, and the position it is in is the only one it has.

use parking_lot::Mutex;

use super::{conditions, keep_wanted_cheat_flags, map_units, pace, reveal, state};
use crate::bw_scr::BwScr;
use crate::sandbox_position::Position;

#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Mode {
    /// The world stands on the setup.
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
    /// What the clock says on the setup, in frames.
    setup_clock: u32,
    /// Whether the person made the setup, rather than it being how the map starts.
    own_setup: bool,
    /// How many frames past the setup the game was when it ran from it: none, unless it went on
    /// from the position of the game before.
    ran_before: u32,
    /// The frame count the game ran from the setup, or went on from that position, at.
    run_from: u32,
    /// Whether the person changed the world since it ran from the setup, which Restart would drop.
    edited: bool,
}

impl ModeState {
    const fn new() -> ModeState {
        ModeState {
            mode: Mode::Setup,
            started: Started::No,
            setup_clock: 0,
            own_setup: false,
            ran_before: 0,
            run_from: 0,
            edited: false,
        }
    }

    /// What the clock says at frame count `frame`, in frames.
    fn clock_at(&self, frame: u32) -> u32 {
        match self.mode {
            Mode::Run => self.setup_clock + self.ran_before + frame.saturating_sub(self.run_from),
            Mode::Setup => self.setup_clock,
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

/// How many frames into the game it is, at frame count `frame`.
pub(super) fn clock_at(frame: u32) -> u32 {
    MODE.lock().clock_at(frame)
}

/// How many frames into the game its setup is.
pub(super) fn setup_clock() -> u32 {
    MODE.lock().setup_clock
}

/// How many frames into the game it is now.
unsafe fn clock(bw: &BwScr) -> u32 {
    clock_at(unsafe { bw.rollback_frame_count() }.unwrap_or(0))
}

/// Notes that the person changed the world: once the game has run on from the setup, going back to
/// it drops the change, and on the setup it makes the setup theirs.
pub(super) fn note_edited() {
    let mut state = MODE.lock();
    match state.mode {
        Mode::Run => state.edited = true,
        Mode::Setup => state.own_setup = true,
    }
}

/// Where the game is, for one that takes its place to go on from.
pub(super) struct Moment {
    pub clock: u32,
    pub on_setup: bool,
    pub own_setup: bool,
    pub edited: bool,
}

pub(super) unsafe fn moment(bw: &BwScr) -> Moment {
    let clock = unsafe { clock(bw) };
    let state = MODE.lock();
    Moment {
        clock,
        on_setup: state.mode == Mode::Setup,
        own_setup: state.own_setup,
        edited: state.edited,
    }
}

/// Goes on from `position`, now that the game is in it. Its setup is how the map starts, which was
/// kept before, or if the person had made one of their own, the position itself.
pub(super) unsafe fn go_on_from(bw: &BwScr, position: &Position) {
    unsafe {
        {
            let mut state = MODE.lock();
            state.started = Started::Yes;
            if position.own_setup {
                state.mode = Mode::Setup;
                state.own_setup = true;
                state.setup_clock = position.clock;
            } else {
                state.ran_before = position.clock;
                state.run_from = bw.rollback_frame_count().unwrap_or(0);
                state.edited = position.edited;
            }
        }
        if !position.on_setup {
            leave_setup(bw);
        }
        if conditions::carried_over().is_some_and(|x| x.paused) {
            pace::set_paused(bw, true);
        }
    }
}

/// Whether the person changed the world since the game ran from the setup, where that can go back.
pub(super) fn has_edits_to_lose() -> bool {
    MODE.lock().edited && state::is_kept()
}

/// Runs a game that has just started from its setup, the position its first logic step leaves, or
/// stands it there where the game it took the place of was paused: the first call, in that step,
/// prepares the snapshots the setup is kept with, so that keeping it doesn't wait on them, and the
/// second runs from what the step made.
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
            Started::FirstStep if conditions::carried_over().is_some_and(|x| x.paused) => {
                pace::set_paused(bw, true);
            }
            Started::FirstStep => run_from_setup(bw),
            Started::Yes => (),
        }
    }
}

/// Takes the game off its setup, keeping the setup to come back to, still paused if it is: from here on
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
            state.ran_before = 0;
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
        let reached = clock(bw);
        let restored = state::restore(bw);
        if restored {
            keep_wanted_cheat_flags(bw);
            reveal::after_restore(bw);
            map_units::catch_up(bw);
        }
        set(Mode::Setup);
        let mut state = MODE.lock();
        state.edited = false;
        if !restored {
            // The moment reached is all there is to stand on.
            state.setup_clock = reached;
        }
        drop(state);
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
        let reached = clock(bw);
        {
            let mut state = MODE.lock();
            state.setup_clock = reached;
            state.own_setup = true;
        }
        back_to_setup(bw);
    }
}

/// Puts a new game on its setup.
pub(super) fn reset_for_game_init() {
    *MODE.lock() = ModeState::new();
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn the_clock_goes_on_from_what_it_said_on_the_setup() {
        let mut state = ModeState::new();
        assert_eq!(state.clock_at(40), 0);
        state.mode = Mode::Run;
        state.run_from = 40;
        assert_eq!(state.clock_at(140), 100);
        state.mode = Mode::Setup;
        state.setup_clock = 100;
        assert_eq!(state.clock_at(140), 100);
        state.mode = Mode::Run;
        state.run_from = 140;
        assert_eq!(state.clock_at(165), 125);
        state.ran_before = 1000;
        assert_eq!(state.clock_at(165), 1125);
    }
}
