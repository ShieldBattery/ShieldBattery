//! The position of a sandbox game: what is on its map, what its players have, and what each unit is
//! doing. One game hands it to another that takes its place on a changed version of the same map
//! file, which makes it all again (see `bw_scr::sandbox::carry_over`).
//!
//! Values are kept as the game holds them: hit points, shields and energy in 256ths of a point,
//! places in map pixels. Both games are of the same build, so nothing here is kept compatible.
//!
//! A unit is named by its index in [`Position::units`]. A player is named by the index of their
//! slot in the setup, as the two games can shuffle the players over their player ids differently,
//! and the map's neutral units by [`NEUTRAL`].

use serde::{Deserialize, Serialize};

/// The owner of the map's neutral units, whose player id the game never shuffles.
pub const NEUTRAL: u8 = 11;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Position {
    /// How far into the game it is, in frames.
    pub clock: u32,
    /// What the game's own clock says, in its seconds.
    pub elapsed_seconds: u32,
    /// Whether it stands on its setup, rather than having run on from it.
    pub on_setup: bool,
    /// Whether the setup it goes back to is one the person made, rather than how the map starts.
    pub own_setup: bool,
    /// Whether the person changed anything since the game last ran from its setup.
    pub edited: bool,
    pub players: Vec<PlayerPosition>,
    /// The units the map file placed.
    pub placed: Vec<Placed>,
    /// Every unit but those of `placed` that are as the file has them.
    pub units: Vec<KeptUnit>,
    /// The tiles creep covers.
    pub creep: Vec<TileRun>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerPosition {
    pub slot: u8,
    pub minerals: u32,
    pub gas: u32,
    /// Every upgrade they have at least one level of, as its id and level.
    pub upgrades: Vec<(u8, u8)>,
    /// The ids of every tech they have.
    pub tech: Vec<u8>,
    /// The tiles they have explored.
    pub explored: Vec<TileRun>,
}

/// Tiles next to each other along a row of the map, written as `[y, x, length]`.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TileRun(pub u16, pub u16, pub u16);

/// What a map file can say of a unit it places, besides what it is, whose and where.
#[derive(Copy, Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Values {
    pub hit_points: i32,
    pub shields: i32,
    pub energy: u16,
    /// The minerals or gas it holds.
    pub amount: u16,
    pub invincible: bool,
}

/// A unit the map file placed, as the file had it and as it is now.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Placed {
    pub unit_type: u16,
    pub x: i32,
    pub y: i32,
    pub start: Values,
    /// `None` once it is gone: mined out, dead, or removed by the person.
    pub now: Option<PlacedNow>,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlacedNow {
    pub x: i32,
    pub y: i32,
    pub values: Values,
}

/// A unit to be made again, with its order and the state it is in.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeptUnit {
    /// Its units.dat id.
    pub unit_type: u16,
    pub owner: u8,
    pub x: i32,
    pub y: i32,
    pub hit_points: i32,
    #[serde(default, skip_serializing_if = "is_default")]
    pub shields: i32,
    #[serde(default, skip_serializing_if = "is_default")]
    pub energy: u16,
    #[serde(default, skip_serializing_if = "is_default")]
    pub order: KeptOrder,
    /// Whether the ground under it is ground it can stand on.
    #[serde(default, skip_serializing_if = "is_default")]
    pub fits: bool,
    /// The index in [`Position::placed`] of the unit of the map's this one is or stands on: the
    /// geyser of a gas building.
    #[serde(default, skip_serializing_if = "is_default")]
    pub placed: Option<u32>,
    /// The minerals or gas it holds, where it isn't one the map file placed.
    #[serde(default, skip_serializing_if = "is_default")]
    pub amount: Option<u16>,
    /// The upgrades it has at a level of its own, as the id and level of each.
    #[serde(default, skip_serializing_if = "is_default")]
    pub own_upgrades: Vec<(u8, u8)>,
    /// What it is to the AI of the computer it is, if the AI has it.
    #[serde(default, skip_serializing_if = "is_default")]
    pub ai: Option<AiRole>,
    #[serde(flatten)]
    pub state: UnitState,
}

/// What a unit is to a computer's AI.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AiRole {
    /// One of a town's: a worker, a building, or what comes out of a Hatchery.
    Town,
    /// It guards where it stands.
    Guard,
    /// It defends the part of the map it is in, until the AI takes it for an attack.
    Soldier,
}

/// What a unit is in the middle of that no order brings back by itself.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnitState {
    #[serde(default, skip_serializing_if = "is_default")]
    pub burrowed: bool,
    /// The transport or Bunker it is loaded in.
    #[serde(default, skip_serializing_if = "is_default")]
    pub loaded_in: Option<u32>,
    /// The gas building a worker is inside of.
    #[serde(default, skip_serializing_if = "is_default")]
    pub inside: Option<u32>,
    /// The building an addon is attached to.
    #[serde(default, skip_serializing_if = "is_default")]
    pub attached_to: Option<u32>,
    /// The Nydus Canal at the other end of this one.
    #[serde(default, skip_serializing_if = "is_default")]
    pub nydus_end: Option<u32>,
    /// The Interceptors a Carrier has or the Scarabs a Reaver holds.
    #[serde(default, skip_serializing_if = "is_default")]
    pub hangar: Option<u8>,
    /// The Spider Mines a Vulture has left to lay.
    #[serde(default, skip_serializing_if = "is_default")]
    pub spider_mines: Option<u8>,
    /// A Nuclear Silo holding a Nuclear Missile ready to launch.
    #[serde(default, skip_serializing_if = "is_default")]
    pub has_nuke: bool,
    /// What a worker is carrying back.
    #[serde(default, skip_serializing_if = "is_default")]
    pub carrying: Option<Carried>,
    /// A Terran building lifted off.
    #[serde(default, skip_serializing_if = "is_default")]
    pub lifted: bool,
    /// The Larvae a Hatchery, Lair or Hive has.
    #[serde(default, skip_serializing_if = "is_default")]
    pub larvae: Option<u8>,
    /// Not finished yet: the frames left until it is.
    #[serde(default, skip_serializing_if = "is_default")]
    pub frames_left: Option<u16>,
    /// The unit type an egg or a cocoon hatches into, or a Zerg building morphs to.
    #[serde(default, skip_serializing_if = "is_default")]
    pub into: Option<u16>,
    /// The SCV building a Terran building. One under construction without it stands halted.
    #[serde(default, skip_serializing_if = "is_default")]
    pub builder: Option<u32>,
    #[serde(default, skip_serializing_if = "is_default")]
    pub training: Option<Training>,
    #[serde(default, skip_serializing_if = "is_default")]
    pub research: Option<Research>,
    /// The timer a stim runs out with.
    #[serde(default, skip_serializing_if = "is_default")]
    pub stim: Option<u8>,
    /// Cloaked by its own energy.
    #[serde(default, skip_serializing_if = "is_default")]
    pub cloaked: bool,
    /// The players who parasited it.
    #[serde(default, skip_serializing_if = "is_default")]
    pub parasited_by: Vec<u8>,
    /// The players who blinded it with Optical Flare.
    #[serde(default, skip_serializing_if = "is_default")]
    pub blinded_by: Vec<u8>,
    #[serde(default, skip_serializing_if = "is_default")]
    pub kills: u8,
    /// The timer a Broodling dies with.
    #[serde(default, skip_serializing_if = "is_default")]
    pub dies_in: u16,
    /// Where a building sends the units it makes.
    #[serde(default, skip_serializing_if = "is_default")]
    pub rally: Option<Rally>,
}

/// A building's rally point: a place, or the unit `unit` standing at it.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rally {
    pub x: i32,
    pub y: i32,
    pub unit: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Training {
    /// The unit types queued, from 1 to 5, the first being trained.
    pub queue: Vec<u16>,
    /// The frames left until the first is trained.
    pub frames_left: u16,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Research {
    /// Whether it is an upgrade rather than a tech.
    pub upgrade: bool,
    pub id: u8,
    pub frames_left: u16,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Carried {
    Minerals,
    Gas,
}

/// What a unit was doing, as a player would have ordered it, rather than the steps of the order it
/// was carrying out (see `bw_scr::sandbox::carry_over::intent`).
#[derive(Copy, Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum KeptOrder {
    #[default]
    None,
    Move {
        x: i32,
        y: i32,
    },
    AttackMove {
        x: i32,
        y: i32,
    },
    /// Patrolling between `(x, y)`, where it is headed, and `(return_x, return_y)`.
    Patrol {
        x: i32,
        y: i32,
        return_x: i32,
        return_y: i32,
    },
    Hold,
    AttackUnit {
        target: u32,
    },
    /// A worker gathering from the mineral field or gas building standing at `(x, y)`.
    Gather {
        x: i32,
        y: i32,
    },
}

fn is_default<T: Default + PartialEq>(value: &T) -> bool {
    *value == T::default()
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn a_position_is_read_back_as_it_was_written() {
        let position = Position {
            clock: 2400,
            elapsed_seconds: 160,
            on_setup: false,
            own_setup: true,
            edited: false,
            players: vec![PlayerPosition {
                slot: 1,
                minerals: 50,
                gas: 0,
                upgrades: vec![(7, 2)],
                tech: vec![0, 3],
                explored: vec![TileRun(3, 0, 64)],
            }],
            placed: vec![Placed {
                unit_type: 176,
                x: 320,
                y: 80,
                start: Values {
                    amount: 1500,
                    ..Values::default()
                },
                now: None,
            }],
            units: vec![
                KeptUnit {
                    unit_type: 37,
                    owner: NEUTRAL,
                    x: 100,
                    y: 200,
                    hit_points: 35 * 256,
                    order: KeptOrder::Patrol {
                        x: 1,
                        y: 2,
                        return_x: 3,
                        return_y: 4,
                    },
                    fits: true,
                    own_upgrades: vec![(27, 1)],
                    ai: Some(AiRole::Soldier),
                    state: UnitState {
                        burrowed: true,
                        nydus_end: Some(1),
                        kills: 3,
                        ..UnitState::default()
                    },
                    ..KeptUnit::default()
                },
                KeptUnit::default(),
            ],
            creep: vec![TileRun(0, 1, 2)],
        };
        let written = serde_json::to_string(&position).unwrap();
        assert_eq!(
            serde_json::from_str::<Position>(&written).unwrap(),
            position
        );
    }

    #[test]
    fn a_unit_in_no_state_is_written_without_one() {
        let unit = KeptUnit {
            unit_type: 7,
            x: 5,
            y: 6,
            hit_points: 256,
            ..KeptUnit::default()
        };
        assert_eq!(
            serde_json::to_string(&unit).unwrap(),
            r#"{"unitType":7,"owner":0,"x":5,"y":6,"hitPoints":256}"#
        );
    }
}
