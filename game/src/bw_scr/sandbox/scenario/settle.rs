//! Bringing the units of a rebuilt scenario into the states they were saved in (see
//! [`UnitState`]) before the position is first shown.
//!
//! Most states are reached the way a player reaches them, with the commands the owner would give: a
//! unit burrows, a passenger is right-clicked onto its transport, a building lifts off and flies
//! where it was, a building builds its addon, a Carrier or a Reaver trains what its hangar held, a
//! Nuclear Silo trains its missile, a worker gathers until it carries what it carried and walks
//! back, unless it is to load or build next, a Hatchery spawns its Larvae, a Marine or Firebat
//! stims and a Ghost or Wraith cloaks, their energy and hit points set enough for it and their
//! saved ones set again once settled. What was unfinished is started the same way: a Larva, a
//! Hydralisk or a Mutalisk morphs into its egg, a building morphs to its next tier, a Drone made
//! where a Zerg building stands builds it, an SCV builds the building it was building, an SCV or a
//! Probe made to stand in builds a Terran building no SCV builds or a Protoss one warping in, and
//! is erased once the settle is done, a building builds its addon, trains its queue or starts its research; then the game's own timer of each is
//! set to the frames it had left, which is all the game keeps of how far along it is, and set again
//! after each of the settle's later steps, so that none counts it down. That takes game time, so
//! the game runs logic steps for it, all within the call of the game loop that ran the first one,
//! before anything is drawn: the settle. While it runs every player is allied with every other, so
//! no unit fights, every player has the resources the training costs, and no unit but the ones
//! reaching a state has an order. A unit with more than one state reaches them one after another,
//! as the command for each would replace the order given for the one before (see `Goal::rank`). An
//! addon whose building builds it only to be attached is finished on its next step, by its
//! construction timer being cut short, as is a unit being trained for a hangar or a silo. A
//! Hatchery, Lair or Hive with fewer Larvae than it was saved with has the timer to its next one
//! cut short, which the game counts down at each of its checks for a Larva, so that it spawns one
//! at its next check; one with as many has the timer held full for the rest of the settle, and is
//! left with it full, as if it had just spawned one. No building's creep spreads while settling:
//! the timer to its next spread is kept from running out, so the creep is as the scenario has it.
//! Creep no building spreads stays too: the game starts creep receding only where a Zerg building
//! dies, is canceled or lifts off.
//!
//! A command is given only once the game is known to take it, so that no refusal of the game's
//! reaches the player as its message and sound: an addon is built once its place passes the tests
//! the game's placement makes of it (explored, buildable, free of creep and of other buildings and
//! units), a building is built once its place is explored and free of units, every player has
//! supply to spare for what is trained or morphed while settling, and the game's own cheat that
//! lifts tech requirements (Modify the Phase Variance) is held on for the settle, so that a Comsat
//! Station or a Nuclear Silo whose Academy or Covert Ops is gone is still built. A unit at rest
//! where a building or an addon goes, as a worker saved beside a building may stand in the place of
//! an addon made after it, is told to walk off it, a Larva moved off it, and each is put back where
//! it was saved once settled.
//!
//! A unit whose state the settle gives up on is stopped and put back where it is saved standing, or
//! for a passenger beside its transport where it was made, so that a worker that set out for far
//! minerals or a transport on its way to its passengers doesn't stay where giving up found it,
//! unless it reached a later state of its own, which left it where it is to be. A building that
//! didn't lift off stays landed where it was made. An SCV that builds walks around
//! its building as it does, and is put back where it was saved, building still.
//!
//! Once every state is reached, or the settle gives up on one, the alliances, the resources, the
//! supply and the amounts the map's resources hold are put back as the scenario has them, every
//! unit's hit points, shields and energy are set again, and the units are given their saved orders.
//! A Vulture's Spider Mines are set as the unit is made: no command lays a mine without leaving it
//! on the map.

mod advance;
mod command;
mod goal;
mod hold;
mod place;
mod restore;
mod setup;
mod step;
mod unit_state;

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};

use parking_lot::Mutex;

use self::advance::advance;
pub(super) use self::goal::{Nuke, Wanted, WantedGoal};
use self::goal::{Outcome, Task};
use self::hold::Timer;
use self::restore::{finish, put_back};
pub(super) use self::setup::begin;
use super::UnitTag;
use crate::bw_scr::BwScr;
use crate::sandbox_scenario::Scenario;

/// The most logic steps a settle runs before it gives up on the states not reached by then.
const MAX_STEPS: u32 = 1500;
/// The most steps one state is given to make progress before it is given up.
const STALL_STEPS: u32 = 240;
/// How long a building told to build its addon is given to start it before it is told again.
const ADDON_RETRY_STEPS: u32 = 16;
/// How many steps a Protoss building that needs power waits before it is placed: the game works
/// out the Pylons' power within them.
const POWER_STEPS: u32 = 16;
/// How many times a building is told to build its addon before it is given up: each refusal shows
/// the person the game's error.
const ADDON_TRIES: u8 = 3;

struct Settle {
    scenario: &'static Scenario,
    /// The game player id each of the scenario's players is.
    players: Vec<Option<u8>>,
    tasks: Vec<Task>,
    /// The unit made for each of the scenario's units, by its index, addons once they are built.
    made: BTreeMap<u32, UnitTag>,
    steps: u32,
    alliances: Vec<u8>,
    /// The timers tasks set, to be set again after each step.
    timers: Vec<(UnitTag, Timer)>,
    /// Each player's supply provided and most of each race, by game player id, before the settle
    /// raised them.
    supply: Vec<(u8, bw_dat::Race, u32, u32)>,
    /// Whether the settle turned the cheat that lifts tech requirements on, to turn it off again.
    lifted_requirements: bool,
    /// The units told to move off the place of something built (see [`place::clear_place`]).
    cleared: Vec<UnitTag>,
}

/// The cheat flag of Modify the Phase Variance, which lifts every tech requirement.
const NO_TECH_REQUIREMENTS: u32 = 0x2000;

// Holds unit tags only, read on the game thread.
static SETTLE: Mutex<Option<Settle>> = Mutex::new(None);
/// Whether the settle's steps are running: [`SETTLE`] is taken out for them, and the steps ask
/// [`is_settling`].
static RUNNING: AtomicBool = AtomicBool::new(false);

/// Whether a settle is due or running.
pub(super) fn is_settling() -> bool {
    RUNNING.load(Ordering::Relaxed) || SETTLE.lock().is_some()
}

/// Forgets the settle of the game before.
pub(super) fn reset_for_game_init() {
    *SETTLE.lock() = None;
    RUNNING.store(false, Ordering::Relaxed);
}

/// Runs the settle's logic steps with `step`, which runs one, until every state is reached or
/// given up, then finishes it. Returns the last step's return value, or `None` with no settle due
/// or none of its states needing a step.
///
/// Must run between logic steps, from the game loop's call for one.
pub(in crate::bw_scr::sandbox) unsafe fn run(
    bw: &BwScr,
    step: &mut impl FnMut() -> usize,
) -> Option<usize> {
    let mut settle = SETTLE.lock().take()?;
    RUNNING.store(true, Ordering::Relaxed);
    unsafe {
        let started = std::time::Instant::now();
        let mut ret = None;
        while settle.tasks.iter().any(|x| x.outcome.is_none()) && settle.steps < MAX_STEPS {
            ret = Some(step());
            settle.steps += 1;
            advance(bw, &mut settle);
        }
        for task in settle.tasks.iter_mut().filter(|x| x.outcome.is_none()) {
            task.outcome = Some(Outcome::GivenUp("the settle ran out of steps"));
        }
        let given_up: Vec<_> = settle
            .tasks
            .iter()
            .filter_map(|x| match x.outcome {
                Some(Outcome::GivenUp(why)) => Some((x.index, x.goal, why)),
                _ => None,
            })
            .collect();
        info!(
            "Sandbox scenario: settled in {} steps, {:.1} ms; {} of {} states reached, given up: \
             {given_up:?}",
            settle.steps,
            started.elapsed().as_secs_f64() * 1000.0,
            settle.tasks.len() - given_up.len(),
            settle.tasks.len(),
        );
        if !given_up.is_empty() {
            warn!("Sandbox scenario: units not brought to their saved states: {given_up:?}");
        }
        #[cfg(debug_assertions)]
        crate::bw_scr::sandbox::debug::note_settled(
            settle.steps,
            (settle.tasks.len() - given_up.len()) as u32,
            settle.tasks.len() as u32,
            given_up
                .iter()
                .map(|(index, goal, why)| format!("unit {index} {goal:?}: {why}"))
                .collect(),
        );
        put_back(bw, &settle);
        finish(bw, settle);
        RUNNING.store(false, Ordering::Relaxed);
        ret
    }
}
