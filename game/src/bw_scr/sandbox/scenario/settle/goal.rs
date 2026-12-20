//! What the settle brings each unit to, the tasks that do it and what they wait on.

use super::super::UnitTag;
use crate::sandbox_scenario::Carried;
use bw_dat::{Unit, UnitId};

/// What a unit is brought to.
#[derive(Copy, Clone, Debug)]
pub(super) enum Goal {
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
    /// A Drone, an SCV or a Probe building a building of `unit_type` standing at `(x, y)`,
    /// `frames_left` frames from done, for the scenario's unit `index`. A `stand_in` builder was
    /// made for the building alone: an SCV for a Terran building no SCV builds, a Probe for a
    /// Protoss one warping in. It is erased once the building is started, or given up on.
    Construct {
        unit_type: UnitId,
        x: i16,
        y: i16,
        frames_left: u16,
        index: u32,
        stand_in: bool,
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
    pub(super) fn rank(&self) -> u8 {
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
pub(in crate::bw_scr::sandbox::scenario) enum Nuke {
    None,
    Ready,
    /// A Nuclear Missile being built, this many frames from done.
    Building(u16),
}

#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub(super) enum Outcome {
    Reached,
    GivenUp(&'static str),
}

#[derive(Debug)]
pub(super) struct Task {
    pub(super) unit: UnitTag,
    /// The type the unit last had, which a morph changes.
    pub(super) unit_type: UnitId,
    /// The scenario's index of the unit.
    pub(super) index: u32,
    pub(super) goal: Goal,
    /// How far along the goal the unit is, which each goal counts its own way.
    pub(super) phase: u8,
    /// The step the unit last made progress at.
    pub(super) progressed_at: u32,
    /// How many times the command for the goal was given, for goals that give it again.
    pub(super) tries: u8,
    pub(super) outcome: Option<Outcome>,
    /// Where the unit is put back if its goal is given up, for a goal that moves it.
    pub(super) home: Option<(i16, i16)>,
}

/// The units the scenario's units with a state are brought to it from: the unit itself, or for an
/// attached addon the building that builds it.
pub(in crate::bw_scr::sandbox::scenario) struct Wanted {
    pub index: u32,
    pub unit: Unit,
    pub goal: WantedGoal,
}

#[derive(Copy, Clone, Debug)]
pub(in crate::bw_scr::sandbox::scenario) enum WantedGoal {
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
        stand_in: bool,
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

/// The goals of other units that tasks wait on. The goals of one unit wait on each other by their
/// rank (see `Goal::rank`).
pub(super) struct Waits {
    /// The transports of the passengers not loaded yet.
    pub(super) loads: Vec<UnitTag>,
    /// Whether a building that flies is still to lift off from where it was made.
    pub(super) lifting: bool,
}

impl Waits {
    /// Whether `task` waits on another unit's before its next command: a transport goes back to
    /// where it was once every passenger is in, and an addon is built once every building that
    /// flies has lifted off, as each is made landed near where it flies and may stand where the
    /// addon goes.
    pub(super) fn holds(&self, task: &Task) -> bool {
        match task.goal {
            Goal::Return { .. } => self.loads.contains(&task.unit),
            Goal::Addon { .. } => task.phase == 0 && self.lifting,
            _ => false,
        }
    }
}
