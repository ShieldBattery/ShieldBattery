//! The saved scenario of a sandbox game: a position described by what is on the map and what each
//! unit was doing, which the game rebuilds when it starts from one, and which the sandbox's
//! Scenario controls capture to be saved.
//!
//! The format is the app's `SandboxScenario` (`common/sandbox/scenario.ts`), which the app checks
//! a file against before handing it to a game. The two are kept in step by tests on both sides
//! reading the shared sample, `common/sandbox/scenario-sample.json`.

use serde::{Deserialize, Serialize};

use crate::app_messages::GameType;

/// The version of the format this build reads and writes.
pub const FORMAT_VERSION: u32 = 1;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Scenario {
    pub format_version: u32,
    /// A UUID, which names the scenario's file.
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// When it was first saved, as an ISO 8601 date.
    pub created_at: String,
    /// When it was last saved, as an ISO 8601 date.
    pub updated_at: String,
    pub map: ScenarioMap,
    pub game_type: GameType,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub game_sub_type: Option<u8>,
    /// The players, the local player first; units name their owner by an index into this.
    pub players: Vec<ScenarioPlayer>,
    pub units: Vec<ScenarioUnit>,
    /// How much is left in each mineral field, geyser and gas building, by where it stands. One
    /// the map has that isn't listed was mined out.
    pub resources: Vec<ScenarioResource>,
    /// The names of the cheats that were on, as the setup names them.
    pub cheats: Vec<String>,
    /// The top-left corner of the local player's view, in map pixels.
    pub camera: Point,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenarioMap {
    /// The map file's hash, as the app knows it.
    pub hash: String,
    pub name: String,
    /// The map's size in tiles.
    pub width: u16,
    pub height: u16,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PlayerKind {
    You,
    Computer,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Race {
    #[serde(rename = "z")]
    Zerg,
    #[serde(rename = "t")]
    Terran,
    #[serde(rename = "p")]
    Protoss,
}

impl Race {
    /// The race as the game numbers it, `None` for a number that is none of the three.
    pub fn from_bw(race: u8) -> Option<Race> {
        match race {
            crate::bw::RACE_ZERG => Some(Race::Zerg),
            crate::bw::RACE_TERRAN => Some(Race::Terran),
            crate::bw::RACE_PROTOSS => Some(Race::Protoss),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenarioPlayer {
    pub kind: PlayerKind,
    pub race: Race,
    /// For a computer: whether its AI was off in the game saved. The app starts a scenario's game
    /// with every computer's AI off, since a computer's AI only starts from the starting units the
    /// game makes it, and a scenario's game makes none.
    pub ai_off: bool,
    /// The team the sandbox setup put them on, 0 in a game type without teams.
    pub team: u8,
    pub minerals: u32,
    pub gas: u32,
    /// Every upgrade they have at least one level of.
    pub upgrades: Vec<ScenarioUpgrade>,
    /// The ids of every tech they have.
    pub tech: Vec<u8>,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScenarioUpgrade {
    pub id: u8,
    pub level: u8,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Point {
    pub x: i32,
    pub y: i32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenarioUnit {
    /// The unit's own index in the scenario, which an attack order names it by.
    pub index: u32,
    /// Its units.dat id.
    pub unit_type: u16,
    /// Its owner, as an index into [`Scenario::players`].
    pub owner: u8,
    /// Where it stands, in map pixels.
    pub x: i32,
    pub y: i32,
    /// Its hit points, shields and energy in the points the game shows, which the game keeps in
    /// 256ths: every value it can hold is exact here.
    pub hit_points: f64,
    pub shields: f64,
    pub energy: f64,
    pub order: ScenarioOrder,
}

/// What a unit was doing, as a player would have ordered it, rather than the steps of the order it
/// was carrying out (see `bw_scr::sandbox::scenario::intent`).
#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ScenarioOrder {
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
    /// Attacking the unit whose [`ScenarioUnit::index`] is `target`.
    AttackUnit {
        target: u32,
    },
    /// A worker gathering from the mineral field or gas building standing at `(x, y)`.
    Gather {
        x: i32,
        y: i32,
    },
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScenarioResource {
    pub x: i32,
    pub y: i32,
    pub amount: u16,
}

/// The points the game shows for a value it keeps in 256ths.
pub fn points(raw: i32) -> f64 {
    f64::from(raw) / 256.0
}

/// The value the game keeps, in 256ths, for `points`.
pub fn raw_points(points: f64) -> i32 {
    let raw = (points * 256.0).round();
    if raw.is_finite() {
        raw.clamp(0.0, f64::from(i32::MAX)) as i32
    } else {
        0
    }
}

#[cfg(test)]
mod test {
    use super::*;

    const SAMPLE: &str = include_str!("../../common/sandbox/scenario-sample.json");

    /// `value` with every number made a float, which is how both sides read them: the sample
    /// writes a whole number of hit points as `40`, this side as `40.0`.
    fn numbers_as_floats(value: serde_json::Value) -> serde_json::Value {
        use serde_json::Value;
        match value {
            Value::Number(number) => {
                serde_json::json!(number.as_f64().expect("Every number fits a float"))
            }
            Value::Array(values) => {
                Value::Array(values.into_iter().map(numbers_as_floats).collect())
            }
            Value::Object(fields) => Value::Object(
                fields
                    .into_iter()
                    .map(|(key, value)| (key, numbers_as_floats(value)))
                    .collect(),
            ),
            other => other,
        }
    }

    #[test]
    fn the_shared_sample_reads_back_exactly_as_it_is_written() {
        let scenario: Scenario = serde_json::from_str(SAMPLE).expect("The sample reads");
        let written = serde_json::to_value(&scenario).expect("The sample writes");
        let sample: serde_json::Value = serde_json::from_str(SAMPLE).unwrap();
        assert_eq!(numbers_as_floats(written), numbers_as_floats(sample));
        assert_eq!(scenario.format_version, FORMAT_VERSION);
    }

    #[test]
    fn the_sample_holds_every_kind_of_order() {
        let scenario: Scenario = serde_json::from_str(SAMPLE).unwrap();
        let has = |f: fn(&ScenarioOrder) -> bool| scenario.units.iter().any(|x| f(&x.order));
        assert!(has(|x| matches!(x, ScenarioOrder::None)));
        assert!(has(|x| matches!(x, ScenarioOrder::Move { .. })));
        assert!(has(|x| matches!(x, ScenarioOrder::AttackMove { .. })));
        assert!(has(|x| matches!(x, ScenarioOrder::Patrol { .. })));
        assert!(has(|x| matches!(x, ScenarioOrder::Hold)));
        assert!(has(|x| matches!(x, ScenarioOrder::AttackUnit { .. })));
        assert!(has(|x| matches!(x, ScenarioOrder::Gather { .. })));
    }

    #[test]
    fn an_order_is_written_with_its_kind_beside_its_fields() {
        let order = ScenarioOrder::Patrol {
            x: 1,
            y: 2,
            return_x: 3,
            return_y: 4,
        };
        assert_eq!(
            serde_json::to_value(order).unwrap(),
            serde_json::json!({ "kind": "patrol", "x": 1, "y": 2, "returnX": 3, "returnY": 4 }),
        );
        assert_eq!(
            serde_json::to_value(ScenarioOrder::AttackUnit { target: 7 }).unwrap(),
            serde_json::json!({ "kind": "attackUnit", "target": 7 }),
        );
    }

    #[test]
    fn points_keep_every_256th() {
        for raw in [0, 1, 255, 256, 10240, 0x7fff_ff00] {
            assert_eq!(raw_points(points(raw)), raw);
        }
        assert_eq!(raw_points(-3.0), 0);
        assert_eq!(raw_points(f64::NAN), 0);
    }
}
