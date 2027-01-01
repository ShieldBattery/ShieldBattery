//! Going on from the position of the game before, in a game that takes its place on a changed
//! version of the same map file (see [`super::reload`]).
//!
//! The game before reads its position ([`capture`]) as it asks to be started again: all that is on
//! its map, what its players have, and what each unit is doing. This one makes it all again at its
//! first logic step, before anything is drawn, so that the person sees the changed map with
//! everything as they left it.
//!
//! What the file itself places goes by the file where the file changed, and is as the game before
//! had it where it didn't ([`placed`]). A unit the changed ground no longer holds goes to the
//! nearest place that does ([`fit`]). Everything else is made where it was ([`rebuild`]) and brought
//! to the state it was in ([`settle`]). A unit that can't be made again is left out, and the rest
//! are made without it.
//!
//! The setup the game goes back to is how the changed map starts, taken before anything is made on
//! it. If the person had made a setup of their own, it is the position itself.
//!
//! The computer players are held still for all of that, and so are the triggers that end a melee
//! game: until every unit is there, a computer would play on without the rest of its units, and a
//! player would be taken for beaten. The computers' AI then plays on from the start of its script,
//! with the units made ([`ai`]).
//!
//! Only a game that isn't under the map's own settings goes on like this. There the map's triggers
//! are the game, and what they have done so far can't be done again.

use std::sync::atomic::{AtomicBool, Ordering};

use bw_dat::{Unit, UnitId, unit};

use super::unit_upgrades::UnitKey;
use super::{conditions, is_dying_or_erased, mode, standing};
use crate::bw::Bw;
use crate::bw_scr::BwScr;
use crate::game_thread;
use crate::sandbox_position::Position;

mod ai;
mod capture;
mod fit;
mod intent;
mod placed;
mod rebuild;
mod settle;

pub(super) use ai::AiHandover;
pub(super) use capture::capture;
pub(super) use placed::Filed;

/// Whether this game has gone on from the position it was given, or has none.
static DONE: AtomicBool = AtomicBool::new(false);
/// Whether the position is being made.
static RUNNING: AtomicBool = AtomicBool::new(false);

/// Forgets the game before, as a game starts.
pub(super) fn reset_for_game_init() {
    DONE.store(false, Ordering::Relaxed);
    RUNNING.store(false, Ordering::Relaxed);
}

/// Whether a position is being made, during which nothing else is to happen to the game.
pub(super) fn is_running() -> bool {
    RUNNING.load(Ordering::Relaxed)
}

/// Whether a game started in place of this one can go on from its position.
pub(super) fn is_possible(bw: &BwScr) -> bool {
    !game_thread::is_ums()
        && bw.sandbox.unit_creation.is_some()
        && bw.sandbox.kill_unit.is_some()
        && bw.selection.simulated_selections.is_some()
}

/// Has a game that has just started go on from the position it was given, if it was given one, with
/// `step` running one logic step. Returns the last step's return value, or `None` where there is
/// nothing to go on from.
///
/// Must run from the game loop's first call for a logic step.
pub(super) unsafe fn go_on(bw: &'static BwScr, step: &mut impl FnMut() -> usize) -> Option<usize> {
    if DONE.swap(true, Ordering::Relaxed) || !is_possible(bw) || bw.game().is_null() {
        return None;
    }
    let carried_over = conditions::carried_over()?;
    let position = carried_over.position.as_ref()?;
    unsafe {
        let started = std::time::Instant::now();
        RUNNING.store(true, Ordering::Relaxed);
        let mut computers = ai::Computers::of(bw);
        // The map as it starts, which the setup is unless the person made one.
        step();
        mode::leave_setup(bw);

        computers.pick_holders();
        computers.hold();
        let (theirs, ret) = rebuild::rebuild(bw, position, &computers, step);
        (*bw.game()).elapsed_seconds = position.elapsed_seconds;
        computers.release();
        computers.hand_over(&theirs);
        RUNNING.store(false, Ordering::Relaxed);
        standing::go_on_from(bw, &carried_over.mined_out);
        mode::go_on_from(bw, position);
        debug!(
            "Sandbox: went on from the position of the game before in {} ms",
            started.elapsed().as_millis()
        );
        Some(ret)
    }
}

/// The unit `key` names, unless it is dead or dying.
unsafe fn alive(key: UnitKey) -> Option<Unit> {
    unsafe { key.unit() }.filter(|&x| !is_dying_or_erased(x))
}

/// Whether a unit of `id` hatches into what it has queued.
fn is_egg(id: UnitId) -> bool {
    matches!(id, unit::EGG | unit::COCOON | unit::LURKER_EGG)
}

/// Whether a unit of `id` spawns Larvae: a Hatchery, Lair or Hive.
fn is_hatchery(id: UnitId) -> bool {
    matches!(id, unit::HATCHERY | unit::LAIR | unit::HIVE)
}

fn is_mineral_field(id: UnitId) -> bool {
    matches!(
        id,
        unit::MINERAL_FIELD_1 | unit::MINERAL_FIELD_2 | unit::MINERAL_FIELD_3
    )
}

fn clamp_i16(value: i32) -> i16 {
    value.clamp(0, i32::from(i16::MAX)) as i16
}

/// A one line account of `position`, for the log.
pub(super) fn summary(position: &Position) -> String {
    format!(
        "{} units, {} placed by the map file, {} players, {} runs of creep, {} frames in, on the \
         setup {}, own setup {}, edited {}",
        position.units.len(),
        position.placed.len(),
        position.players.len(),
        position.creep.len(),
        position.clock,
        position.on_setup,
        position.own_setup,
        position.edited,
    )
}
