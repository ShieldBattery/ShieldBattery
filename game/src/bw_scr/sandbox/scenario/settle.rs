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
//! where a Zerg building stands builds it, an SCV builds the building it was building, a building
//! builds its addon, trains its queue or starts its research; then the game's own timer of each is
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
//! Station or a Nuclear Silo whose Academy or Covert Ops is gone is still built.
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

use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicBool, Ordering};

use bw_dat::{Unit, UnitId, order, unit as unit_id};
use parking_lot::Mutex;

use super::super::orders::{self, UnitOrder};
use super::UnitTag;
use crate::bw::Bw;
use crate::bw_scr::BwScr;
use crate::remembered_buildings::TileArea;
use crate::sandbox_scenario::{Carried, ResearchKind, Scenario};

/// The most logic steps a settle runs before it gives up on the states not reached by then.
const MAX_STEPS: u32 = 1500;
/// The most steps one state is given to make progress before it is given up.
const STALL_STEPS: u32 = 240;
/// How long a building told to build its addon is given to start it before it is told again.
const ADDON_RETRY_STEPS: u32 = 16;
/// How many times a building is told to build its addon before it is given up: each refusal shows
/// the person the game's error.
const ADDON_TRIES: u8 = 3;

/// The game commands the states are reached with, as the game reads them.
mod command {
    pub const BUILD: u8 = 0x0c;
    pub const TRAIN: u8 = 0x1f;
    pub const TRAIN_FIGHTER: u8 = 0x27;
    pub const BURROW: u8 = 0x2c;
    pub const LIFT: u8 = 0x2f;
    pub const RIGHT_CLICK_EXTENDED: u8 = 0x60;
    pub const STOP: u8 = 0x1a;
    pub const UNIT_MORPH: u8 = 0x23;
    pub const RESEARCH: u8 = 0x30;
    pub const UPGRADE: u8 = 0x32;
    pub const BUILDING_MORPH: u8 = 0x35;
    pub const CLOAK: u8 = 0x21;
    pub const STIM: u8 = 0x36;
    /// The orders a Build command builds a building with: a Drone's and an SCV's.
    pub const DRONE_BUILD: u8 = 0x19;
    pub const SCV_BUILD: u8 = 0x1e;
    /// The order a Build command builds an addon with.
    pub const PLACE_ADDON: u8 = 0x24;
    /// The fog unit id of a command that names no unit type to find under the fog.
    pub const NO_FOW_UNIT: u16 = 0xe4;
}

/// What a unit is brought to.
#[derive(Copy, Clone, Debug)]
enum Goal {
    Burrow,
    /// Loaded in this unit.
    Load {
        transport: UnitTag,
    },
    /// Back at where it was saved once its passengers are in, having moved to pick them up.
    Return {
        x: i16,
        y: i16,
    },
    /// Lifted off and flying at `(x, y)`.
    Lift {
        x: i16,
        y: i16,
    },
    /// A building with its addon of `addon` attached, for the scenario's unit `index`, the addon
    /// built to the frames left `frames_left` has if any, else completed and with its `nuke`.
    Addon {
        addon: UnitId,
        index: u32,
        frames_left: Option<u16>,
        nuke: Nuke,
    },
    /// Holding `count` Interceptors or Scarabs.
    Hangar {
        count: u8,
    },
    /// A worker carrying `kind`, back at `(x, y)` if `walk_back`. A worker that goes on to load or
    /// to build doesn't walk back first: its later goal takes it where it is saved.
    Carry {
        kind: Carried,
        x: i16,
        y: i16,
        walk_back: bool,
    },
    /// A Hatchery, Lair or Hive with `count` Larvae.
    Larvae {
        count: u8,
    },
    /// Morphing into `into`, `frames_left` frames from done: a Larva, Hydralisk or Mutalisk in its
    /// egg, or a building to its next tier.
    Morph {
        into: UnitId,
        frames_left: u16,
    },
    /// A Drone or an SCV building a building of `unit_type` standing at `(x, y)`, `frames_left`
    /// frames from done, for the scenario's unit `index`.
    Construct {
        unit_type: UnitId,
        x: i16,
        y: i16,
        frames_left: u16,
        index: u32,
    },
    /// A building training `queue`, its first `frames_left` frames from done.
    Train {
        queue: [UnitId; 5],
        count: u8,
        frames_left: u16,
    },
    /// A building researching a tech or an upgrade, `frames_left` frames from done.
    Research {
        upgrade: bool,
        id: u8,
        frames_left: u16,
    },
    /// Stimmed, with the game's stim timer at `timer`.
    Stim {
        timer: u8,
    },
    /// Cloaked by its own energy.
    Cloak,
}

impl Goal {
    /// Where the goal comes among those of one unit, each of which is reached before the next is
    /// started: the command for a goal replaces the order the unit was given for the one before. A
    /// worker gathers what it carries before anything else; a Reaver fills its hangar before it
    /// loads, as it can't train inside a Shuttle; a Hatchery gets its Larvae before it morphs, as
    /// it spawns none while morphing; a building builds its addon, then researches, then trains, as
    /// it starts no research while it builds an addon or trains, and no addon while it trains or
    /// researches; and a unit is loaded, burrowed, lifted off or set to build or morph last, as it
    /// takes no other command after.
    fn rank(&self) -> u8 {
        match self {
            Goal::Carry { .. } => 0,
            Goal::Hangar { .. } => 1,
            Goal::Larvae { .. } => 2,
            Goal::Addon { .. } => 3,
            Goal::Research { .. } => 4,
            Goal::Train { .. } => 5,
            Goal::Stim { .. } => 6,
            Goal::Cloak => 7,
            Goal::Load { .. }
            | Goal::Burrow
            | Goal::Lift { .. }
            | Goal::Construct { .. }
            | Goal::Morph { .. }
            | Goal::Return { .. } => 8,
        }
    }
}

/// What a Nuclear Silo built in the settle holds.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub(super) enum Nuke {
    None,
    Ready,
    /// A Nuclear Missile being built, this many frames from done.
    Building(u16),
}

#[derive(Copy, Clone, Debug, Eq, PartialEq)]
enum Outcome {
    Reached,
    GivenUp(&'static str),
}

#[derive(Debug)]
struct Task {
    unit: UnitTag,
    /// The type the unit last had, which a morph changes.
    unit_type: UnitId,
    /// The scenario's index of the unit.
    index: u32,
    goal: Goal,
    /// How far along the goal the unit is, which each goal counts its own way.
    phase: u8,
    /// The step the unit last made progress at.
    progressed_at: u32,
    /// How many times the command for the goal was given, for goals that give it again.
    tries: u8,
    outcome: Option<Outcome>,
    /// Where the unit is put back if its goal is given up, for a goal that moves it.
    home: Option<(i16, i16)>,
}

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

/// The units the scenario's units with a state are brought to it from: the unit itself, or for an
/// attached addon the building that builds it.
pub(super) struct Wanted {
    pub index: u32,
    pub unit: Unit,
    pub goal: WantedGoal,
}

#[derive(Copy, Clone, Debug)]
pub(super) enum WantedGoal {
    Burrow,
    Load {
        transport: Unit,
    },
    Lift {
        x: i16,
        y: i16,
    },
    Addon {
        addon: UnitId,
        frames_left: Option<u16>,
        nuke: Nuke,
    },
    Hangar {
        count: u8,
    },
    Carry {
        kind: Carried,
        x: i16,
        y: i16,
    },
    Larvae {
        count: u8,
    },
    Morph {
        into: UnitId,
        frames_left: u16,
    },
    Construct {
        unit_type: UnitId,
        x: i16,
        y: i16,
        frames_left: u16,
    },
    Train {
        queue: [UnitId; 5],
        count: u8,
        frames_left: u16,
    },
    Research {
        upgrade: bool,
        id: u8,
        frames_left: u16,
    },
    Stim {
        timer: u8,
    },
    Cloak,
}

/// Starts bringing the units `wanted` names to their states, issuing the first command of each.
/// Returns whether a settle is due: `false` when none is wanted, or none of them could be started.
///
/// Must run between logic steps.
pub(super) unsafe fn begin(
    bw: &BwScr,
    scenario: &'static Scenario,
    players: &[Option<u8>],
    made: &HashMap<u32, Unit>,
    wanted: Vec<Wanted>,
) -> bool {
    if wanted.is_empty() {
        return false;
    }
    unsafe {
        let game = bw_dat::Game::from_ptr(bw.game());
        let alliances = (0..8u8)
            .flat_map(|a| (0..8u8).map(move |b| (a, b)))
            .map(|(a, b)| (**game).alliances[usize::from(a)][usize::from(b)])
            .collect();
        for a in 0..8u8 {
            for b in 0..8u8 {
                game.set_alliance(a, b, true);
            }
        }
        let mut supply = Vec::new();
        for &player in players.iter().flatten() {
            game.set_minerals(player, game.minerals(player).max(RESOURCES_WHILE_SETTLING));
            game.set_gas(player, game.gas(player).max(RESOURCES_WHILE_SETTLING));
            for race in [
                bw_dat::Race::Zerg,
                bw_dat::Race::Terran,
                bw_dat::Race::Protoss,
            ] {
                let (provided, max) = (
                    game.supply_provided(player, race),
                    game.supply_max(player, race),
                );
                supply.push((player, race, provided, max));
                game.set_supply_provided(player, race, provided.max(SUPPLY_WHILE_SETTLING));
                game.set_supply_max(player, race, max.max(SUPPLY_WHILE_SETTLING));
            }
        }
        let lifted_requirements = match bw.sandbox.cheat_flags {
            Some(flags) if flags.resolve() & NO_TECH_REQUIREMENTS == 0 => {
                flags.write(flags.resolve() | NO_TECH_REQUIREMENTS);
                true
            }
            _ => false,
        };
        let made: BTreeMap<u32, UnitTag> = made
            .iter()
            .filter_map(|(&index, &unit)| Some((index, UnitTag::of(bw, unit)?)))
            .collect();
        let index_of = |unit: Unit| {
            let tag = UnitTag::of(bw, unit);
            made.iter()
                .find(|x| Some(*x.1) == tag)
                .map_or(u32::MAX, |x| *x.0)
        };
        let mut tasks = Vec::new();
        // By the scenario index of each, so that their tasks, and the commands those give, which
        // draw from the synced RNG, come in the same order in every game.
        let mut transports: BTreeMap<u32, Unit> = BTreeMap::new();
        for wanted in wanted {
            let unit = wanted.unit;
            let Some(tag) = UnitTag::of(bw, unit) else {
                continue;
            };
            let goal = match wanted.goal {
                WantedGoal::Burrow => Goal::Burrow,
                WantedGoal::Load { transport } => {
                    let Some(transport_tag) = UnitTag::of(bw, transport) else {
                        continue;
                    };
                    transports.insert(index_of(transport), transport);
                    Goal::Load {
                        transport: transport_tag,
                    }
                }
                WantedGoal::Lift { x, y } => Goal::Lift { x, y },
                WantedGoal::Addon {
                    addon,
                    frames_left,
                    nuke,
                } => Goal::Addon {
                    addon,
                    index: wanted.index,
                    frames_left,
                    nuke,
                },
                WantedGoal::Hangar { count } => Goal::Hangar { count },
                WantedGoal::Carry { kind, x, y } => Goal::Carry {
                    kind,
                    x,
                    y,
                    walk_back: true,
                },
                WantedGoal::Larvae { count } => Goal::Larvae { count },
                WantedGoal::Morph { into, frames_left } => Goal::Morph { into, frames_left },
                WantedGoal::Construct {
                    unit_type,
                    x,
                    y,
                    frames_left,
                } => Goal::Construct {
                    unit_type,
                    x,
                    y,
                    frames_left,
                    index: wanted.index,
                },
                WantedGoal::Train {
                    queue,
                    count,
                    frames_left,
                } => Goal::Train {
                    queue,
                    count,
                    frames_left,
                },
                WantedGoal::Research {
                    upgrade,
                    id,
                    frames_left,
                } => Goal::Research {
                    upgrade,
                    id,
                    frames_left,
                },
                WantedGoal::Stim { timer } => Goal::Stim { timer },
                WantedGoal::Cloak => Goal::Cloak,
            };
            let index = match goal {
                // The index of what is built is in the goal; the unit acting is its builder.
                Goal::Addon { .. } | Goal::Construct { .. } => index_of(unit),
                _ => wanted.index,
            };
            let home = match goal {
                // A passenger is saved standing where its transport is; it was made beside it.
                Goal::Load { .. } => {
                    let position = unit.position();
                    Some((position.x, position.y))
                }
                Goal::Lift { x, y } | Goal::Carry { x, y, .. } => Some((x, y)),
                Goal::Burrow
                | Goal::Addon { .. }
                | Goal::Hangar { .. }
                | Goal::Return { .. }
                | Goal::Larvae { .. }
                | Goal::Morph { .. }
                | Goal::Train { .. }
                | Goal::Research { .. }
                | Goal::Stim { .. }
                | Goal::Cloak => None,
                // An SCV is saved standing where it was building; a Drone becomes the building.
                Goal::Construct { .. } => {
                    let position = unit.position();
                    Some((position.x, position.y))
                }
            };
            tasks.push(Task {
                unit: tag,
                unit_type: unit.id(),
                index,
                goal,
                phase: 0,
                progressed_at: 0,
                tries: 0,
                outcome: None,
                home,
            });
        }
        for (index, transport) in transports {
            let position = transport.position();
            if let Some(tag) = UnitTag::of(bw, transport)
                && !transport.id().is_building()
            {
                tasks.push(Task {
                    unit: tag,
                    unit_type: transport.id(),
                    index,
                    goal: Goal::Return {
                        x: position.x,
                        y: position.y,
                    },
                    phase: 0,
                    progressed_at: 0,
                    tries: 0,
                    outcome: None,
                    home: Some((position.x, position.y)),
                });
            }
        }
        // Each unit's goals are reached one after another (see `Goal::rank`); the tasks run in
        // the scenario's order, so their commands, which draw from the synced RNG, come in the same
        // order in every game.
        tasks.sort_by_key(|x| (x.index, x.goal.rank()));
        let moving_on: Vec<UnitTag> = tasks
            .iter()
            .filter(|x| matches!(x.goal, Goal::Load { .. } | Goal::Construct { .. }))
            .map(|x| x.unit)
            .collect();
        for task in &mut tasks {
            if let Goal::Carry { walk_back, .. } = &mut task.goal {
                *walk_back = !moving_on.contains(&task.unit);
            }
        }
        let mut settle = Settle {
            scenario,
            players: players.to_vec(),
            tasks,
            made,
            steps: 0,
            alliances,
            timers: Vec::new(),
            supply,
            lifted_requirements,
        };
        advance(bw, &mut settle);
        info!(
            "Sandbox scenario: settling {} units into their saved states: {:?}",
            settle.tasks.len(),
            settle
                .tasks
                .iter()
                .map(|x| (x.index, x.goal))
                .collect::<Vec<_>>(),
        );
        *SETTLE.lock() = Some(settle);
        true
    }
}

/// What the players are given to train with while settling, unless they have more.
const RESOURCES_WHILE_SETTLING: u32 = 100_000;
/// The supply, in the game's halves, the players have provided and may have of each race while
/// settling, unless they have more: room for what is trained, morphed or built on top of 200.
const SUPPLY_WHILE_SETTLING: u32 = 2 * 216;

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

/// Stops each unit whose goal was given up and puts it back where it is saved standing, and puts
/// an SCV that builds back where it is saved building (see the module's docs).
unsafe fn put_back(bw: &BwScr, settle: &Settle) {
    unsafe {
        for task in &settle.tasks {
            let Some((x, y)) = task.home else {
                continue;
            };
            let Some(unit) = task.unit.unit(bw) else {
                continue;
            };
            // An SCV that went on building as it walked around the building is put back where it
            // was, building still.
            if task.outcome == Some(Outcome::Reached)
                && matches!(task.goal, Goal::Construct { .. })
                && unit.id().is_worker()
            {
                bw.move_unit(unit, &crate::bw::Point { x, y });
                continue;
            }
            if !matches!(task.outcome, Some(Outcome::GivenUp(_))) {
                continue;
            }
            // A later goal the unit reached, such as being loaded or burrowed, left it where it is
            // to be.
            let later_reached = settle.tasks.iter().any(|x| {
                x.unit == task.unit
                    && x.goal.rank() > task.goal.rank()
                    && x.outcome == Some(Outcome::Reached)
            });
            if later_reached {
                continue;
            }
            // A building is moved only flying: a landed one stands where it was made.
            if unit.is_landed_building() {
                continue;
            }
            if let Err(e) = orders::command_unit(bw, unit, &[command::STOP, 0]) {
                debug!("Sandbox scenario: unit {} not stopped: {e:?}", task.index);
            }
            let from = unit.position();
            if (from.x, from.y) != (x, y) {
                bw.move_unit(unit, &crate::bw::Point { x, y });
            }
            let to = unit.position();
            info!(
                "Sandbox scenario: unit {} given up as {:?}: put back from {:?} to {:?}",
                task.index,
                task.goal,
                (from.x, from.y),
                (to.x, to.y),
            );
        }
    }
}

/// The Extractor under construction standing at `(x, y)`, if there is one.
unsafe fn extractor_at(bw: &BwScr, (x, y): (i16, i16)) -> Option<Unit> {
    unsafe {
        bw.active_units().find(|unit| {
            let position = unit.position();
            unit.id() == unit_id::EXTRACTOR
                && !unit.is_completed()
                && (position.x, position.y) == (x, y)
        })
    }
}

/// The unit of `task` if it lives, noting the type it has: a unit that morphs, or a Drone that
/// becomes its building, is the same unit.
unsafe fn resolve_task(bw: &BwScr, task: &mut Task) -> Option<Unit> {
    let unit = unsafe { task.unit.unit(bw)? };
    task.unit_type = unit.id();
    Some(unit)
}

/// Moves every task on by what the last step did, giving the next command where one is due.
unsafe fn advance(bw: &BwScr, settle: &mut Settle) {
    unsafe {
        let pending = |of: fn(&Task) -> Option<UnitTag>| -> Vec<UnitTag> {
            settle
                .tasks
                .iter()
                .filter(|x| x.outcome.is_none())
                .filter_map(of)
                .collect()
        };
        let waits = Waits {
            loads: pending(|x| match x.goal {
                Goal::Load { transport } => Some(transport),
                _ => None,
            }),
            lifting: settle
                .tasks
                .iter()
                .any(|x| matches!(x.goal, Goal::Lift { .. }) && x.outcome.is_none() && x.phase < 2),
        };
        let steps = settle.steps;
        let larvae = match settle
            .tasks
            .iter()
            .any(|x| matches!(x.goal, Goal::Larvae { .. }))
        {
            true => super::capture::larvae_by_hatchery(bw),
            false => HashMap::new(),
        };
        hold_no_tech_requirements(bw, settle);
        hold_larva_timers(bw, settle, &larvae);
        set_timers_again(bw, settle);
        hold_creep_spread(bw);
        let mut done = Done::default();
        // The units with a goal not done yet: their later goals wait on it (see `Goal::rank`).
        let mut busy: Vec<UnitTag> = Vec::new();
        for task in settle.tasks.iter_mut().filter(|x| x.outcome.is_none()) {
            if busy.contains(&task.unit) {
                task.progressed_at = steps;
                continue;
            }
            let Some(unit) = resolve_task(bw, task) else {
                // A Drone building an Extractor is gone into it: the geyser became the building.
                if let Goal::Construct {
                    unit_type: unit_id::EXTRACTOR,
                    x,
                    y,
                    frames_left,
                    index,
                } = task.goal
                    && task.phase > 0
                    && let Some(extractor) = extractor_at(bw, (x, y))
                {
                    done.set_build_time(extractor, frames_left);
                    done.built.push((index, extractor));
                    task.outcome = Some(Outcome::Reached);
                    continue;
                }
                task.outcome = Some(Outcome::GivenUp("the unit is gone"));
                continue;
            };
            let before = task.phase;
            let outcome = step_task(bw, task, unit, steps, &waits, &larvae, &mut done);
            if task.phase != before || waits.holds(task) {
                task.progressed_at = steps;
            }
            task.outcome = outcome.or_else(|| {
                (steps.saturating_sub(task.progressed_at) > STALL_STEPS)
                    .then_some(Outcome::GivenUp("it made no progress"))
            });
            if task.outcome.is_none() {
                busy.push(task.unit);
            }
        }
        // Kept by tag: a unit's address names whatever its slot holds after a step.
        for (unit, timer) in done.timers {
            if let Some(tag) = UnitTag::of(bw, unit) {
                settle.timers.push((tag, timer));
            }
        }
        let slot_players = super::slot_players();
        for (index, built) in done.built {
            let Some(tag) = UnitTag::of(bw, built) else {
                continue;
            };
            settle.made.insert(index, tag);
            let saved = settle.scenario.units.iter().find(|x| x.index == index);
            // A unit the settle builds wasn't made by the rebuild, which marks who cast what on
            // the units it makes.
            if let Some(saved) = saved {
                super::rebuild::set_cast_on(built, saved, &slot_players);
            }
            // A unit the settle builds, an addon, starts what it researches once it is complete.
            let research = saved.and_then(|x| x.state.research);
            let started = settle
                .tasks
                .iter()
                .any(|x| x.unit == tag && matches!(x.goal, Goal::Research { .. }));
            if let Some(research) = research
                && built.is_completed()
                && !started
            {
                settle.tasks.push(Task {
                    unit: tag,
                    unit_type: built.id(),
                    index,
                    goal: Goal::Research {
                        upgrade: research.kind == ResearchKind::Upgrade,
                        id: research.id,
                        frames_left: research.frames_left,
                    },
                    phase: 0,
                    progressed_at: steps,
                    tries: 0,
                    outcome: None,
                    home: None,
                });
            }
        }
    }
}

/// Turns the cheat that lifts tech requirements on again if the settle turned it on and a step has
/// cleared it since: the game can clear the cheat flags as it runs a step.
unsafe fn hold_no_tech_requirements(bw: &BwScr, settle: &Settle) {
    if !settle.lifted_requirements {
        return;
    }
    let Some(flags) = bw.sandbox.cheat_flags else {
        return;
    };
    unsafe {
        let value = flags.resolve();
        if value & NO_TECH_REQUIREMENTS == 0 {
            debug!(
                "Sandbox scenario: the cheat flags were cleared ({value:#010x}) by step {}; no \
                 tech requirements turned on again",
                settle.steps,
            );
            flags.write(value | NO_TECH_REQUIREMENTS);
        }
    }
}

/// The timer the game counts down to a Hatchery's next Larva, from where it starts once one spawns.
const LARVA_TIMER_FULL: u8 = 37;

/// Cuts short the timer to the next Larva of each Hatchery, Lair or Hive still short of the Larvae
/// it was saved with, and holds it full for the others (see the module's docs).
unsafe fn hold_larva_timers(bw: &BwScr, settle: &Settle, larvae: &HashMap<usize, u8>) {
    for task in &settle.tasks {
        let Goal::Larvae { count } = task.goal else {
            continue;
        };
        let Some(unit) = (unsafe { task.unit.unit(bw) }) else {
            continue;
        };
        let has = larvae.get(&(*unit as usize)).copied().unwrap_or(0);
        let short = task.outcome.is_none() && has < count;
        unsafe {
            (**unit).unit_specific.building.larva_timer = match short {
                true => 0,
                false => LARVA_TIMER_FULL,
            };
        }
    }
}

/// Keeps every building that spreads creep from spreading it on the next step: the game counts its
/// timer down and spreads the creep once it is 0. A building just made counts it down twice on its
/// first step, as the order that starts its spreading runs the spreading in the same step.
unsafe fn hold_creep_spread(bw: &BwScr) {
    unsafe {
        for unit in bw.active_units() {
            // A Hatchery morphing to a Lair spreads creep as it morphs.
            if !super::super::CREEP_SPREADING.contains(&unit.id())
                || !unit.is_completed_or_morphing_to_higher_tier()
            {
                continue;
            }
            let building = &mut (**unit).unit_specific.building;
            building.creep_spread_cooldown = building.creep_spread_cooldown.max(2);
        }
    }
}

/// The goals of other units that tasks wait on. The goals of one unit wait on each other by their
/// rank (see `Goal::rank`).
struct Waits {
    /// The transports of the passengers not loaded yet.
    loads: Vec<UnitTag>,
    /// Whether a building that flies is still to lift off from where it was made.
    lifting: bool,
}

impl Waits {
    /// Whether `task` waits on another unit's before its next command: a transport goes back to
    /// where it was once every passenger is in, and an addon is built once every building that
    /// flies has lifted off, as each is made landed near where it flies and may stand where the
    /// addon goes.
    fn holds(&self, task: &Task) -> bool {
        match task.goal {
            Goal::Return { .. } => self.loads.contains(&task.unit),
            Goal::Addon { .. } => task.phase == 0 && self.lifting,
            _ => false,
        }
    }
}

/// Gives `task` the command it is due, if any, and says whether its goal is reached or can't be.
unsafe fn step_task(
    bw: &BwScr,
    task: &mut Task,
    unit: Unit,
    steps: u32,
    waits: &Waits,
    larvae: &HashMap<usize, u8>,
    done: &mut Done,
) -> Option<Outcome> {
    if waits.holds(task) {
        return None;
    }
    unsafe {
        let refused = |result: Result<(), orders::OrderRefused>| match result {
            Ok(()) => None,
            Err(e) => {
                debug!("Sandbox scenario: settling unit {}: {e:?}", task.index);
                Some(Outcome::GivenUp("the command was refused"))
            }
        };
        match task.goal {
            Goal::Burrow => match task.phase {
                0 => {
                    task.phase = 1;
                    refused(orders::command_unit(bw, unit, &[command::BURROW, 0]))
                }
                _ if unit.is_burrowed() && unit.order() == order::BURROWED => {
                    Some(Outcome::Reached)
                }
                _ if unit.order() != order::BURROW && unit.order() != order::BURROWED => {
                    Some(Outcome::GivenUp("the unit didn't take the burrow command"))
                }
                _ => None,
            },
            Goal::Load { transport } => {
                let Some(transport_unit) = transport.unit(bw) else {
                    return Some(Outcome::GivenUp("the transport is gone"));
                };
                match task.phase {
                    0 => {
                        task.phase = 1;
                        refused(right_click(bw, unit, transport_unit))
                    }
                    _ if unit.in_transport() || unit.in_bunker() || is_loaded(bw, unit) => {
                        Some(Outcome::Reached)
                    }
                    _ if unit.order() != order::ENTER_TRANSPORT => {
                        Some(Outcome::GivenUp("the unit didn't take the load"))
                    }
                    _ => None,
                }
            }
            Goal::Return { x, y } => {
                let position = unit.position();
                let here = (position.x - x).abs() <= 1 && (position.y - y).abs() <= 1;
                match task.phase {
                    _ if here && is_idle(unit) => Some(Outcome::Reached),
                    0 => {
                        task.phase = 1;
                        refused(orders::order_unit(bw, unit, UnitOrder::Move { x, y }))
                    }
                    _ => None,
                }
            }
            Goal::Lift { x, y } => match task.phase {
                0 => {
                    task.phase = 1;
                    let position = unit.position();
                    let mut lift = vec![command::LIFT];
                    lift.extend_from_slice(&position.x.to_le_bytes());
                    lift.extend_from_slice(&position.y.to_le_bytes());
                    refused(orders::command_unit(bw, unit, &lift))
                }
                1 if !unit.is_landed_building() && unit.order() != order::LIFTOFF => {
                    task.phase = 2;
                    refused(orders::order_unit(bw, unit, UnitOrder::Move { x, y }))
                }
                1 if unit.is_landed_building() && unit.order() != order::LIFTOFF => {
                    Some(Outcome::GivenUp("the building didn't lift off"))
                }
                2 => {
                    let position = unit.position();
                    let here = (position.x - x).abs() <= 1 && (position.y - y).abs() <= 1;
                    // A building made away from where it flies is on its way while it moves.
                    if !is_idle(unit) {
                        task.progressed_at = steps;
                    }
                    (here && is_idle(unit)).then_some(Outcome::Reached)
                }
                _ => None,
            },
            Goal::Addon {
                addon,
                index,
                frames_left,
                nuke,
            } => match task.phase {
                // A unit standing where the addon goes, or on the building, may yet move off; the
                // command isn't given while one does, as the game would refuse it and tell the
                // player so.
                0 if let Some(blocker) = addon_place_taken(bw, unit, addon) => {
                    if steps.is_multiple_of(ADDON_RETRY_STEPS) {
                        debug!(
                            "Sandbox scenario: settling unit {}: its addon's place is taken by a \
                             {:?} at {:?}",
                            task.index,
                            blocker.id(),
                            blocker.position(),
                        );
                    }
                    None
                }
                // The game refuses a building where its owner hasn't explored, and the units just
                // made may not have explored around them yet.
                0 if !addon_place_explored(bw, unit, addon) => None,
                // Creep can't be built on by Terran, and the creep of a Zerg building may yet
                // recede from where the addon goes.
                0 if addon_place_tiles_refused(bw, unit, addon) => {
                    if steps.is_multiple_of(ADDON_RETRY_STEPS) {
                        debug!(
                            "Sandbox scenario: settling unit {}: its addon's tiles are refused",
                            task.index,
                        );
                    }
                    None
                }
                0 => {
                    task.phase = 1;
                    task.tries += 1;
                    refused(build_addon(bw, unit, addon))
                }
                1 => {
                    let building = unit
                        .addon()
                        .or_else(|| {
                            unit.is_building_addon()
                                .then(|| unit.currently_building())?
                        })
                        .filter(|x| x.id() == addon);
                    let Some(built) = building else {
                        let placing = unit.order() == order::PLACE_ADDON;
                        if !placing && steps.is_multiple_of(ADDON_RETRY_STEPS) {
                            if task.tries >= ADDON_TRIES {
                                return Some(Outcome::GivenUp("the game refused the addon"));
                            }
                            task.phase = 0;
                        }
                        return None;
                    };
                    if let Some(frames_left) = frames_left {
                        done.set_build_time(built, frames_left);
                        done.built.push((index, built));
                        return Some(Outcome::Reached);
                    }
                    if built.is_completed() && unit.addon() == Some(built) {
                        debug!(
                            "Sandbox scenario: settling unit {}: addon built at step {steps} \
                             after {} tries",
                            task.index, task.tries,
                        );
                        done.built.push((index, built));
                        task.phase = 2;
                        return None;
                    }
                    // At full hit points, so that it isn't shown burning as it completes: the game
                    // adds the flames of a damaged building then, from what it has built up so far.
                    (**built).flingy.hitpoints = built.id().hitpoints();
                    cut_short(built);
                    None
                }
                2 if nuke == Nuke::None => Some(Outcome::Reached),
                2 => {
                    let silo = unit.addon()?;
                    task.phase = 3;
                    let mut train = vec![command::TRAIN];
                    train.extend_from_slice(&unit_id::NUCLEAR_MISSILE.0.to_le_bytes());
                    refused(orders::command_unit(bw, silo, &train))
                }
                _ => {
                    let silo = unit.addon()?;
                    if silo.has_nuke() {
                        return Some(Outcome::Reached);
                    }
                    cut_short(silo);
                    let missile = Unit::from_ptr((**silo).unit_specific2.nuke_silo.nuke);
                    if let (Some(missile), Nuke::Building(frames_left)) = (missile, nuke) {
                        done.set_build_time(missile, frames_left);
                        return Some(Outcome::Reached);
                    }
                    if let Some(missile) = missile {
                        cut_short(missile);
                    }
                    None
                }
            },
            Goal::Hangar { count } => {
                let held = unit.fighter_amount();
                if held >= u32::from(count) {
                    return Some(Outcome::Reached);
                }
                if held as u8 != task.phase {
                    task.phase = held as u8;
                }
                let queued = (0..5)
                    .filter(|&i| unit.nth_queued_unit(i).is_some())
                    .count() as u32;
                if held + queued < u32::from(count)
                    && queued < 5
                    && let Some(outcome) =
                        refused(orders::command_unit(bw, unit, &[command::TRAIN_FIGHTER]))
                {
                    return Some(outcome);
                }
                // The Interceptor or Scarab in training is a unit of its own, the target of the
                // hangar's training order, which counts its own build time down.
                if unit.secondary_order() == order::TRAIN_FIGHTER
                    && let Some(child) = unit.currently_building()
                {
                    cut_short(child);
                }
                None
            }
            Goal::Carry {
                kind,
                x,
                y,
                walk_back,
            } => {
                let carrying = match kind {
                    Carried::Minerals => unit.is_carrying_minerals(),
                    Carried::Gas => unit.is_carrying_gas(),
                };
                match task.phase {
                    0 => {
                        task.phase = 1;
                        let Some(resource) = nearest_resource(bw, unit, kind) else {
                            return Some(Outcome::GivenUp("there is nothing to gather from"));
                        };
                        refused(orders::order_unit(bw, unit, UnitOrder::Gather(resource)))
                    }
                    // Stopped, as it would take what it carries home before its next goal starts.
                    1 if carrying && !walk_back => {
                        refused(orders::command_unit(bw, unit, &[command::STOP, 0]))
                            .or(Some(Outcome::Reached))
                    }
                    1 if carrying => {
                        task.phase = 2;
                        refused(orders::order_unit(bw, unit, UnitOrder::Move { x, y }))
                    }
                    2 => {
                        let position = unit.position();
                        let here = (position.x - x).abs() <= 2 && (position.y - y).abs() <= 2;
                        (here && is_idle(unit)).then_some(Outcome::Reached)
                    }
                    _ => None,
                }
            }
            Goal::Larvae { count } => {
                // Each Larva spawned is progress; the timer is cut short in `hold_larva_timers`.
                let has = larvae.get(&(*unit as usize)).copied().unwrap_or(0);
                task.phase = has;
                (has >= count).then_some(Outcome::Reached)
            }
            Goal::Morph { into, frames_left } => match task.phase {
                0 => {
                    task.phase = 1;
                    let building = unit.id().is_building();
                    let mut morph = vec![match building {
                        true => command::BUILDING_MORPH,
                        false => command::UNIT_MORPH,
                    }];
                    morph.extend_from_slice(&into.0.to_le_bytes());
                    refused(orders::command_unit(bw, unit, &morph))
                }
                // The game spends, and sets the time a morph takes, as the morph order first runs.
                _ if !unit.is_completed() && unit.first_queued_unit() == Some(into) => {
                    done.set_build_time(unit, frames_left);
                    Some(Outcome::Reached)
                }
                _ => None,
            },
            Goal::Construct {
                unit_type,
                x,
                y,
                frames_left,
                index,
            } => match task.phase {
                0 if !place_ready(bw, unit, unit_type, (x, y), steps) => None,
                0 => {
                    task.phase = 1;
                    let place = building_place(unit_type, (x, y));
                    let mut build = vec![
                        command::BUILD,
                        match unit.id() == unit_id::DRONE {
                            true => command::DRONE_BUILD,
                            false => command::SCV_BUILD,
                        },
                    ];
                    build.extend_from_slice(&(place.left as u16).to_le_bytes());
                    build.extend_from_slice(&(place.top as u16).to_le_bytes());
                    build.extend_from_slice(&unit_type.0.to_le_bytes());
                    refused(orders::command_unit(bw, unit, &build))
                }
                // A Drone becomes the building; an SCV builds it beside it.
                _ if unit.id() == unit_type => {
                    done.set_build_time(unit, frames_left);
                    Some(Outcome::Reached)
                }
                _ => {
                    let building = unit
                        .target()
                        .filter(|_| unit.is_constructing_building())
                        .filter(|x| x.id() == unit_type && !x.is_completed())?;
                    done.set_build_time(building, frames_left);
                    done.built.push((index, building));
                    Some(Outcome::Reached)
                }
            },
            Goal::Train {
                queue,
                count,
                frames_left,
            } => match task.phase {
                0 => {
                    task.phase = 1;
                    for &unit_type in &queue[..usize::from(count)] {
                        let mut train = vec![command::TRAIN];
                        train.extend_from_slice(&unit_type.0.to_le_bytes());
                        if let Some(outcome) = refused(orders::command_unit(bw, unit, &train)) {
                            return Some(outcome);
                        }
                    }
                    None
                }
                // The first queued is made on the step after it is queued.
                _ => {
                    let child = unit
                        .currently_building()
                        .filter(|x| x.id() == queue[0] && !x.is_completed())?;
                    done.set_build_time(child, frames_left);
                    set_trained_hit_points(child, frames_left);
                    done.timers
                        .push((child, Timer::TrainedHitPoints(frames_left)));
                    Some(Outcome::Reached)
                }
            },
            Goal::Research {
                upgrade,
                id,
                frames_left,
            } => {
                let command = match upgrade {
                    true => command::UPGRADE,
                    false => command::RESEARCH,
                };
                if let Some(outcome) = refused(orders::command_unit(bw, unit, &[command, id])) {
                    return Some(outcome);
                }
                // Starting it sets its time at once.
                let started = match upgrade {
                    true => unit.upgrade_in_progress().map(|x| x.0),
                    false => unit.tech_in_progress().map(|x| x.0),
                };
                if started != Some(u16::from(id)) {
                    return Some(Outcome::GivenUp("the research didn't start"));
                }
                (**unit).unit_specific.building.research_time_remaining = frames_left;
                done.timers.push((unit, Timer::Research(frames_left)));
                Some(Outcome::Reached)
            }
            Goal::Stim { timer } => {
                if !may_use_tech(bw, unit, STIM_PACKS) {
                    return Some(Outcome::GivenUp("its owner hasn't Stim Packs"));
                }
                // Stimming costs 10 hit points, which the game refuses below 11; the saved ones are
                // set again once settled.
                (**unit).flingy.hitpoints = unit.id().hitpoints();
                // The game draws the stim's sound from the synced RNG.
                let rng = super::super::SyncedRngEnabled::new(&bw.enable_rng);
                let result = orders::command_unit(bw, unit, &[command::STIM]);
                drop(rng);
                if let Some(outcome) = refused(result) {
                    return Some(outcome);
                }
                if (**unit).stim_timer == 0 {
                    return Some(Outcome::GivenUp("the unit didn't stim"));
                }
                (**unit).stim_timer = timer;
                done.timers.push((unit, Timer::Stim(timer)));
                Some(Outcome::Reached)
            }
            Goal::Cloak => match task.phase {
                0 => {
                    let tech = match unit.id() {
                        unit_id::WRAITH | unit_id::TOM_KAZANSKY => CLOAKING_FIELD,
                        _ => PERSONNEL_CLOAKING,
                    };
                    if !may_use_tech(bw, unit, tech) {
                        return Some(Outcome::GivenUp("its owner hasn't its cloaking"));
                    }
                    task.phase = 1;
                    // Cloaking costs energy the unit may not have; the saved energy is set again
                    // once settled.
                    (**unit).energy = (**unit).energy.max(CLOAK_ENERGY);
                    refused(orders::command_unit(bw, unit, &[command::CLOAK, 0]))
                }
                // Cloaked once its fade out ends.
                _ if (**unit).flags & CLOAKED_FADED == CLOAKED_FADED => Some(Outcome::Reached),
                _ if unit.secondary_order().0 != super::capture::CLOAK_ORDER => {
                    Some(Outcome::GivenUp("the unit didn't cloak"))
                }
                _ => None,
            },
        }
    }
}

/// What a step's tasks built that the settle keeps, and the timers they set, until the settle keeps
/// them by tag before the next step.
#[derive(Default)]
struct Done {
    /// The units built for the scenario's units, by their index.
    built: Vec<(u32, Unit)>,
    timers: Vec<(Unit, Timer)>,
}

impl Done {
    /// Sets the frames left until `unit`, unfinished, is done, and keeps it to be set again after
    /// each later step.
    unsafe fn set_build_time(&mut self, unit: Unit, frames_left: u16) {
        unsafe {
            (**unit).remaining_build_time = frames_left;
        }
        self.timers.push((unit, Timer::Build(frames_left)));
    }
}

/// A timer of the game's a task set, which the settle's later steps count down, so it is set again
/// after each.
#[derive(Copy, Clone, Debug)]
enum Timer {
    /// The frames left until the unit is done.
    Build(u16),
    /// The hit points of a unit being trained with this many frames left, which grow with them.
    TrainedHitPoints(u16),
    /// The frames left until the building's research is done.
    Research(u16),
    /// The unit's stim timer.
    Stim(u8),
}

/// Sets each timer the tasks set again, on the units still alive (see [`Timer`]).
unsafe fn set_timers_again(bw: &BwScr, settle: &Settle) {
    for &(tag, timer) in &settle.timers {
        unsafe {
            let Some(unit) = tag.unit(bw) else {
                continue;
            };
            match timer {
                Timer::Build(frames_left) => (**unit).remaining_build_time = frames_left,
                Timer::TrainedHitPoints(frames_left) => set_trained_hit_points(unit, frames_left),
                Timer::Research(frames_left) => {
                    (**unit).unit_specific.building.research_time_remaining = frames_left
                }
                Timer::Stim(timer) => (**unit).stim_timer = timer,
            }
        }
    }
}

const STIM_PACKS: bw_dat::TechId = bw_dat::TechId(0x00);
const CLOAKING_FIELD: bw_dat::TechId = bw_dat::TechId(0x09);
const PERSONNEL_CLOAKING: bw_dat::TechId = bw_dat::TechId(0x0a);
/// Enough energy for any cloak, in the game's 256ths.
const CLOAK_ENERGY: u16 = 100 << 8;
/// The unit flags of a cloaked unit once its fade out ends.
const CLOAKED_FADED: u32 = 0x300;

/// Whether the owner of `unit` may use `tech` with it: researched, or a hero's, which needs none.
unsafe fn may_use_tech(bw: &BwScr, unit: Unit, tech: bw_dat::TechId) -> bool {
    let game = unsafe { bw_dat::Game::from_ptr(bw.game()) };
    unit.id().is_hero() || game.tech_researched(unit.player(), tech)
}

/// Sets the hit points of `unit`, being trained, to what the game has built up for it with
/// `frames_left` frames to go: a tenth of its most at the start, and the gain the game gives it
/// each frame since.
unsafe fn set_trained_hit_points(unit: Unit, frames_left: u16) {
    let unit_type = unit.id();
    let max = unit_type.hitpoints().max(1);
    let build_time = unit_type.build_time().max(1) as i32;
    let start = max / 10;
    let gain = ((build_time - 1 + max - start) / build_time).max(1);
    let built = (build_time - i32::from(frames_left)).max(0);
    unsafe {
        (**unit).flingy.hitpoints = (start + gain * built).min(max);
    }
}

/// The tiles a building of `unit_type` standing at `(x, y)` covers.
fn building_place(unit_type: UnitId, (x, y): (i16, i16)) -> TileArea {
    let placement = unit_type.placement();
    TileArea {
        left: (i32::from(x) - i32::from(placement.width) / 2) / 32,
        top: (i32::from(y) - i32::from(placement.height) / 2) / 32,
        width: (i32::from(placement.width) + 31) / 32,
        height: (i32::from(placement.height) + 31) / 32,
    }
}

/// Whether `builder` can be told to build a building of `unit_type` at `(x, y)` without the game
/// refusing it: the owner has explored the place, and no unit but the builder is in the way.
unsafe fn place_ready(
    bw: &BwScr,
    builder: Unit,
    unit_type: UnitId,
    position: (i16, i16),
    steps: u32,
) -> bool {
    let place = building_place(unit_type, position);
    unsafe {
        let explored = bw.players_exploring_tiles(place) & (1 << builder.player()) != 0;
        // A gas building goes on its geyser, which stands in its place until then.
        let blocker = units_on(bw, place, builder, unit_type.is_gas_building());
        if let Some(blocker) = blocker
            && steps.is_multiple_of(ADDON_RETRY_STEPS)
        {
            debug!(
                "Sandbox scenario: the place of a {unit_type:?} at {position:?} is taken by a \
                 {:?} at {:?}",
                blocker.id(),
                blocker.position(),
            );
        }
        explored && blocker.is_none()
    }
}

/// A unit on the ground other than `except` whose collision box reaches into `place`. A geyser
/// isn't one when `on_geyser`, for a building that goes on it.
unsafe fn units_on(bw: &BwScr, place: TileArea, except: Unit, on_geyser: bool) -> Option<Unit> {
    let (left, top) = (place.left * 32, place.top * 32);
    let (right, bottom) = (left + place.width * 32, top + place.height * 32);
    unsafe {
        bw.active_units()
            .filter(|&x| {
                let flying_building = x.id().is_building() && !x.is_landed_building();
                let geyser = x.id() == unit_id::VESPENE_GEYSER;
                x != except && !x.is_air() && !flying_building && !(geyser && on_geyser)
            })
            .find(|&x| {
                let rect = x.collision_rect();
                i32::from(rect.left) < right
                    && i32::from(rect.right) > left
                    && i32::from(rect.top) < bottom
                    && i32::from(rect.bottom) > top
            })
    }
}

/// Whether `unit` has stopped where its last order took it.
fn is_idle(unit: Unit) -> bool {
    let current = unit.order();
    current != order::MOVE && current != order::LIFTOFF && current != order::ENTER_TRANSPORT
}

/// Whether `unit` is in a transport's cargo.
unsafe fn is_loaded(bw: &BwScr, unit: Unit) -> bool {
    unsafe {
        let Some(array) = bw.unit_array() else {
            return false;
        };
        bw.active_units()
            .filter(|x| x.has_loaded_units())
            .any(|x| x.loaded_units(&array).any(|loaded| loaded == unit))
    }
}

/// Cuts the time left building or training at `unit` short, so its next step finishes it.
unsafe fn cut_short(unit: Unit) {
    unsafe {
        let raw = *unit;
        if (*raw).remaining_build_time > 1 {
            (*raw).remaining_build_time = 1;
        }
    }
}

/// Tells `building` to build an addon of type `addon` where its addons go.
unsafe fn build_addon(
    bw: &BwScr,
    building: Unit,
    addon: UnitId,
) -> Result<(), orders::OrderRefused> {
    let (tile_x, tile_y) = top_left_tile(building);
    let mut build = vec![command::BUILD, command::PLACE_ADDON];
    build.extend_from_slice(&(tile_x + 4).to_le_bytes());
    build.extend_from_slice(&(tile_y + 1).to_le_bytes());
    build.extend_from_slice(&addon.0.to_le_bytes());
    unsafe { orders::command_unit(bw, building, &build) }
}

/// The tiles where the addon of type `addon` of `building` goes.
fn addon_place(building: Unit, addon: UnitId) -> TileArea {
    let (tile_x, tile_y) = top_left_tile(building);
    let placement = addon.placement();
    TileArea {
        left: i32::from(tile_x) + 4,
        top: i32::from(tile_y) + 1,
        width: (i32::from(placement.width) + 31) / 32,
        height: (i32::from(placement.height) + 31) / 32,
    }
}

/// Whether the owner of `building` has explored where its addon of type `addon` goes.
unsafe fn addon_place_explored(bw: &BwScr, building: Unit, addon: UnitId) -> bool {
    let explored = unsafe { bw.players_exploring_tiles(addon_place(building, addon)) };
    explored & (1 << building.player()) != 0
}

/// Whether the game's placement refuses the tiles where the addon of type `addon` of `building`
/// goes: a tile its owner sees that is unbuildable, partially walkable or creep, or one another
/// building stands on.
unsafe fn addon_place_tiles_refused(bw: &BwScr, building: Unit, addon: UnitId) -> bool {
    /// Partially walkable, unbuildable and creep: the tile flags a Terran building can't be placed
    /// on.
    const TERRAN_REFUSED: u32 = 0x20c0_0000;
    const OCCUPIED: u32 = 0x0800_0000;
    unsafe {
        let game = bw_dat::Game::from_ptr(bw.game());
        let Some(flags) = bw.map_tile_flags_slice(game) else {
            return false;
        };
        let place = addon_place(building, addon);
        let map_width = i32::from(game.map_width_tiles());
        let map_height = i32::from(game.map_height_tiles());
        let not_visible = 1u32 << building.player();
        for y in place.top..place.top + place.height {
            for x in place.left..place.left + place.width {
                if x < 0 || y < 0 || x >= map_width || y >= map_height {
                    return true;
                }
                let tile = flags[(y * map_width + x) as usize];
                if tile & OCCUPIED != 0 || (tile & not_visible == 0 && tile & TERRAN_REFUSED != 0) {
                    return true;
                }
            }
        }
        false
    }
}

/// A unit on the ground other than `building` that is in the way of its addon of type `addon`:
/// one that stands where the addon goes, or on the building itself, as a unit made there with it
/// may. The game refuses the addon for either.
unsafe fn addon_place_taken(bw: &BwScr, building: Unit, addon: UnitId) -> Option<Unit> {
    let place = addon_place(building, addon);
    let left = place.left * 32;
    let top = place.top * 32;
    let right = (place.left + place.width) * 32;
    let bottom = (place.top + place.height) * 32;
    let (tile_x, tile_y) = top_left_tile(building);
    let placement = building.id().placement();
    let on_building = |x: Unit| {
        let position = x.position();
        let (x, y) = (i32::from(position.x), i32::from(position.y));
        let (left, top) = (i32::from(tile_x) * 32, i32::from(tile_y) * 32);
        x >= left
            && x < left + i32::from(placement.width)
            && y >= top
            && y < top + i32::from(placement.height)
    };
    unsafe {
        bw.active_units()
            .filter(|&x| {
                let flying_building = x.id().is_building() && !x.is_landed_building();
                x != building && !x.is_air() && !flying_building
            })
            .find(|&x| {
                let rect = x.collision_rect();
                let on_place = i32::from(rect.left) < right
                    && i32::from(rect.right) > left
                    && i32::from(rect.top) < bottom
                    && i32::from(rect.bottom) > top;
                on_place || on_building(x)
            })
    }
}

/// The tile the top-left corner of a landed building stands on.
fn top_left_tile(unit: Unit) -> (u16, u16) {
    let placement = unit.id().placement();
    let position = unit.position();
    let corner =
        |center: i16, size: u16| ((i32::from(center) - i32::from(size) / 2).max(0) / 32) as u16;
    (
        corner(position.x, placement.width),
        corner(position.y, placement.height),
    )
}

/// Right-clicks `target` with `unit` as its owner would.
unsafe fn right_click(bw: &BwScr, unit: Unit, target: Unit) -> Result<(), orders::OrderRefused> {
    unsafe {
        let array = bw.unit_array().ok_or(orders::OrderRefused::NoGame)?;
        let position = target.position();
        let mut click = vec![command::RIGHT_CLICK_EXTENDED];
        click.extend_from_slice(&position.x.to_le_bytes());
        click.extend_from_slice(&position.y.to_le_bytes());
        click.extend_from_slice(&array.to_unique_id(target).to_le_bytes());
        click.extend_from_slice(&command::NO_FOW_UNIT.to_le_bytes());
        click.push(0);
        orders::command_unit(bw, unit, &click)
    }
}

/// The nearest a worker can gather `kind` from: a mineral field, or a completed gas building of
/// its owner's. A mineral field the rebuild took off as mined out is on the map until the next
/// step, dying, and isn't one.
unsafe fn nearest_resource(bw: &BwScr, worker: Unit, kind: Carried) -> Option<Unit> {
    unsafe {
        let from = worker.position();
        bw.active_units()
            .filter(|&x| !super::super::is_dying_or_erased(x))
            .filter(|x| match kind {
                Carried::Minerals => super::rebuild::is_mineral_field(x.id()),
                Carried::Gas => {
                    x.id().is_resource_container()
                        && x.player() == worker.player()
                        && x.is_completed()
                        && x.id() != unit_id::VESPENE_GEYSER
                }
            })
            .min_by_key(|x| {
                let position = x.position();
                let dx = i32::from(position.x) - i32::from(from.x);
                let dy = i32::from(position.y) - i32::from(from.y);
                dx * dx + dy * dy
            })
    }
}

/// Puts back what the settle changed beyond the states, and gives every unit its saved order.
unsafe fn finish(bw: &BwScr, settle: Settle) {
    unsafe {
        let game = bw_dat::Game::from_ptr(bw.game());
        for a in 0..8u8 {
            for b in 0..8u8 {
                let allied = settle.alliances[usize::from(a) * 8 + usize::from(b)];
                (**game).alliances[usize::from(a)][usize::from(b)] = allied;
            }
        }
        for &(player, race, provided, max) in &settle.supply {
            game.set_supply_provided(player, race, provided);
            game.set_supply_max(player, race, max);
        }
        // Left on if the sandbox's own No tech requirements wants it.
        if settle.lifted_requirements
            && let Some(flags) = bw.sandbox.cheat_flags
            && super::super::cheat_setting().flags & NO_TECH_REQUIREMENTS == 0
        {
            flags.write(flags.resolve() & !NO_TECH_REQUIREMENTS);
        }
        let made: HashMap<u32, Unit> = settle
            .made
            .iter()
            .filter_map(|(&index, &tag)| Some((index, tag.unit(bw)?)))
            .collect();
        super::rebuild::after_settle(bw, settle.scenario, &settle.players, &made);
    }
}
