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
    /// The tiles creep covers, as runs along the map's rows. Left out where there is none.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub creep: Vec<CreepRun>,
    /// What makes the scenario a drill to be played, if it is one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drill: Option<ScenarioDrill>,
}

/// A drill: the scenario played again and again, each try (a rep) from its position, until its
/// goals are met at full speed (see `bw_scr::sandbox::drill`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenarioDrill {
    /// One line saying what the drill practises.
    pub aim: String,
    /// What a rep has to do to pass: every one of them.
    pub goals: Vec<DrillGoal>,
    /// The coaching, shown one step at a time, in order.
    pub steps: Vec<DrillStep>,
    /// The step the coaching goes back to once the last is done.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repeat_from: Option<u32>,
    /// The speeds the reps step up through, slowest first, as multiples of the Fastest speed.
    pub speeds: Vec<f64>,
}

/// A goal of a drill. `label` names what is counted for the player, in the drill's language.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum DrillGoal {
    /// Kill `count` units of the scenario's player `owner` (an index into [`Scenario::players`]),
    /// of type `unit_type` if given.
    Kill {
        count: u32,
        owner: u8,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        unit_type: Option<u16>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
    /// Lose at most `count` of the local player's own units, of type `unit_type` if given.
    LoseAtMost {
        count: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        unit_type: Option<u16>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
    /// Meet the other goals within `seconds` of game time.
    Within {
        seconds: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
}

/// One step of a drill's coaching.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DrillStep {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub caption: Option<String>,
    pub mark: DrillMark,
    /// Whether the game holds still once this step comes up, until the player does it.
    pub wait: bool,
}

/// What a step of the coaching marks in the world, and so what doing it means.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum DrillMark {
    /// No mark: done with the player's next order.
    None,
    /// Move into the circle of `radius` map pixels around `(x, y)`: done when most of the player's
    /// units are inside it.
    MoveTo { x: i32, y: i32, radius: i32 },
    /// Attack the first of the units `targets` names (by [`ScenarioUnit::index`]) still alive: done
    /// when the player orders an attack on it or it takes damage.
    Attack { targets: Vec<u32> },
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

/// `length` tiles of creep along the row of tiles `y`, the first at column `x`: written as
/// `[y, x, length]`.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CreepRun(pub u16, pub u16, pub u16);

impl CreepRun {
    pub fn y(self) -> u16 {
        self.0
    }

    pub fn x(self) -> u16 {
        self.1
    }

    pub fn length(self) -> u16 {
        self.2
    }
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
    /// The state it is in beyond what an order gives it. A unit with none is written without it.
    #[serde(flatten)]
    pub state: UnitState,
}

/// What a unit is in the middle of that no order of the player's brings back by itself, as a player
/// would say it. Each is left out of the file where the unit isn't in it.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnitState {
    /// Burrowed where it stands.
    #[serde(default, skip_serializing_if = "is_false")]
    pub burrowed: bool,
    /// Loaded in the transport or Bunker whose [`ScenarioUnit::index`] this is, where it is
    /// saved standing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub loaded_in: Option<u32>,
    /// A Terran addon attached to the building whose [`ScenarioUnit::index`] this is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attached_to: Option<u32>,
    /// The Interceptors a Carrier has or the Scarabs a Reaver holds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hangar: Option<u8>,
    /// The Spider Mines a Vulture has left to lay.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spider_mines: Option<u8>,
    /// A Nuclear Silo holding a Nuclear Missile ready to launch.
    #[serde(default, skip_serializing_if = "is_false")]
    pub has_nuke: bool,
    /// A worker carrying minerals or gas back.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub carrying: Option<Carried>,
    /// A Terran building lifted off, flying where it is saved standing.
    #[serde(default, skip_serializing_if = "is_false")]
    pub lifted: bool,
    /// The Larvae a Hatchery, Lair or Hive has, from 1 to 3.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub larvae: Option<u8>,
    /// Not finished yet: the game frames left until it is. A building under construction, an
    /// addon being built, an egg, a cocoon or a Lurker egg, or a building morphing to `into`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frames_left: Option<u16>,
    /// The unit type an egg, a cocoon or a Lurker egg hatches into, or a Zerg building morphs to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub into: Option<u16>,
    /// For a Terran building under construction, the scenario's index of the SCV building it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub builder: Option<u32>,
    /// The units a building is training, the first being trained.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub training: Option<Training>,
    /// The tech or upgrade a building is researching.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub research: Option<Research>,
    /// Stimmed: the game's stim timer, which runs out with the stim.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stim: Option<u8>,
    /// A Ghost or a Wraith cloaked by its own energy.
    #[serde(default, skip_serializing_if = "is_false")]
    pub cloaked: bool,
    /// The scenario's players who parasited it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub parasited_by: Vec<u8>,
    /// The scenario's players who blinded it with Optical Flare.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub blinded_by: Vec<u8>,
    /// The units it has killed, as its rank counts them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kills: Option<u8>,
    /// Where a building sends the units it makes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rally: Option<Rally>,
}

/// A building's rally point: a place, or the scenario's unit `unit` standing at it.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rally {
    pub x: i32,
    pub y: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Training {
    /// The unit types queued, from 1 to 5.
    pub queue: Vec<u16>,
    /// The frames left until the first is trained.
    pub frames_left: u16,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Research {
    pub kind: ResearchKind,
    /// The tech's or upgrade's id.
    pub id: u8,
    pub frames_left: u16,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ResearchKind {
    Tech,
    Upgrade,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Carried {
    Minerals,
    Gas,
}

fn is_false(value: &bool) -> bool {
    !*value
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

    const DRILL_SAMPLE: &str = include_str!("../../common/sandbox/scenario-drill-sample.json");

    /// The scenarios the sandbox round-trip check opens in the game, which between them hold every
    /// state a unit can be saved in.
    const ROUND_TRIP_FIXTURES: [(&str, &str); 3] = [
        (
            "terran",
            include_str!("../../common/sandbox/round-trip-fixtures/terran.json"),
        ),
        (
            "zerg",
            include_str!("../../common/sandbox/round-trip-fixtures/zerg.json"),
        ),
        (
            "protoss",
            include_str!("../../common/sandbox/round-trip-fixtures/protoss.json"),
        ),
    ];

    #[test]
    fn the_round_trip_fixtures_read_back_exactly_as_they_are_written() {
        for (name, text) in ROUND_TRIP_FIXTURES {
            let scenario: Scenario =
                serde_json::from_str(text).unwrap_or_else(|e| panic!("{name} reads: {e}"));
            let written = serde_json::to_value(&scenario).expect("The fixture writes");
            let fixture: serde_json::Value = serde_json::from_str(text).unwrap();
            assert_eq!(
                numbers_as_floats(written),
                numbers_as_floats(fixture),
                "{name}"
            );
        }
    }

    #[test]
    fn the_shared_drill_sample_reads_back_exactly_as_it_is_written() {
        let scenario: Scenario = serde_json::from_str(DRILL_SAMPLE).expect("The sample reads");
        let written = serde_json::to_value(&scenario).expect("The sample writes");
        let sample: serde_json::Value = serde_json::from_str(DRILL_SAMPLE).unwrap();
        assert_eq!(numbers_as_floats(written), numbers_as_floats(sample));
        let drill = scenario.drill.expect("The drill sample has a drill");
        assert!(
            drill
                .goals
                .iter()
                .any(|x| matches!(x, DrillGoal::Kill { .. }))
        );
        assert!(
            drill
                .goals
                .iter()
                .any(|x| matches!(x, DrillGoal::LoseAtMost { .. }))
        );
        let has = |f: fn(&DrillMark) -> bool| drill.steps.iter().any(|x| f(&x.mark));
        assert!(has(|x| matches!(x, DrillMark::MoveTo { .. })));
        assert!(has(|x| matches!(x, DrillMark::Attack { .. })));
        assert!(drill.steps.iter().any(|x| x.wait));
    }

    #[test]
    fn a_unit_writes_only_the_states_it_is_in() {
        let scenario: Scenario = serde_json::from_str(SAMPLE).unwrap();
        let mut unit = scenario.units[0].clone();
        let plain = serde_json::to_value(&unit).unwrap();
        assert_eq!(
            plain.as_object().unwrap().keys().collect::<Vec<_>>(),
            [
                "energy",
                "hitPoints",
                "index",
                "order",
                "owner",
                "shields",
                "unitType",
                "x",
                "y"
            ],
        );
        unit.state = UnitState {
            burrowed: true,
            loaded_in: Some(3),
            attached_to: Some(4),
            hangar: Some(8),
            spider_mines: Some(0),
            has_nuke: true,
            carrying: Some(Carried::Gas),
            lifted: true,
            larvae: Some(2),
            frames_left: Some(120),
            into: Some(132),
            builder: Some(5),
            training: Some(Training {
                queue: vec![0, 32],
                frames_left: 300,
            }),
            research: Some(Research {
                kind: ResearchKind::Upgrade,
                id: 9,
                frames_left: 4000,
            }),
            stim: Some(30),
            cloaked: true,
            parasited_by: vec![1],
            blinded_by: vec![0, 1],
            kills: Some(3),
            rally: Some(Rally {
                x: 100,
                y: 200,
                unit: Some(2),
            }),
        };
        let written = serde_json::to_value(&unit).unwrap();
        assert_eq!(written["loadedIn"], 3);
        assert_eq!(written["spiderMines"], 0);
        assert_eq!(written["carrying"], "gas");
        assert_eq!(written["hasNuke"], true);
        assert_eq!(written["larvae"], 2);
        assert_eq!(written["framesLeft"], 120);
        assert_eq!(written["training"]["framesLeft"], 300);
        assert_eq!(written["research"]["kind"], "upgrade");
        assert_eq!(written["parasitedBy"], serde_json::json!([1]));
        assert_eq!(written["rally"]["unit"], 2);
        let read: ScenarioUnit = serde_json::from_value(written).unwrap();
        assert_eq!(read, unit);
    }

    #[test]
    fn creep_is_written_as_rows_of_runs() {
        let scenario: Scenario = serde_json::from_str(SAMPLE).unwrap();
        assert!(!scenario.creep.is_empty());
        let run = CreepRun(12, 19, 8);
        assert_eq!(
            serde_json::to_value(run).unwrap(),
            serde_json::json!([12, 19, 8])
        );
        assert_eq!((run.y(), run.x(), run.length()), (12, 19, 8));
        let mut without = scenario.clone();
        without.creep.clear();
        assert!(
            serde_json::to_value(&without)
                .unwrap()
                .get("creep")
                .is_none()
        );
    }

    #[test]
    fn a_scenario_without_a_drill_writes_none() {
        let scenario: Scenario = serde_json::from_str(SAMPLE).unwrap();
        assert_eq!(scenario.drill, None);
        let written = serde_json::to_value(&scenario).unwrap();
        assert!(written.get("drill").is_none());
    }

    #[test]
    fn a_goal_and_a_mark_are_written_with_their_kind_beside_their_fields() {
        let goal = DrillGoal::Kill {
            count: 8,
            owner: 1,
            unit_type: Some(0),
            label: Some("Marines".into()),
        };
        assert_eq!(
            serde_json::to_value(goal).unwrap(),
            serde_json::json!({
                "kind": "kill", "count": 8, "owner": 1, "unitType": 0, "label": "Marines"
            }),
        );
        let mark = DrillMark::MoveTo {
            x: 1,
            y: 2,
            radius: 64,
        };
        assert_eq!(
            serde_json::to_value(mark).unwrap(),
            serde_json::json!({ "kind": "moveTo", "x": 1, "y": 2, "radius": 64 }),
        );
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
