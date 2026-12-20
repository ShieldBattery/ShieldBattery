//! What the builder makes of a scenario beyond its position: its goals, the areas they refer to,
//! its coaching moments, its reference run, its seed and what the person sees of the map, kept for
//! the whole game and written into the scenario by Save (see [`super::scenario`]).
//!
//! It starts as the scenario's the game was started from, or with none and a new seed. While the
//! game runs it names live things: a goal's owner is a game player id, and a unit a goal or a ring
//! names is the game's unique id for it ([`UnitTag`]), and a command of the reference run is the
//! game player id it runs as. Save turns those into a scenario player's index and the indexes the
//! units are saved at. A unit keeps its id through every position put back (see [`super::state`]),
//! so a goal names the same units in Edit, in Play and in every attempt. A unit erased while the
//! game is edited is dropped from every goal and ring naming it; one lost while the world runs is
//! dropped once the position it was lost in is kept, or left as the edited one.
//!
//! A reference run plays back only on the position it was recorded from, which its start hash
//! names: one kept while the position changes is not dropped, but no longer matches it (see
//! [`super::session`]).
//!
//! Each computer player's side has who gives its units their orders ([`Side`]): nobody, the replay
//! the scenario was taken from, or the orders the author recorded for it. A recording names units
//! by the tags they had in the game it was recorded in, which a saved one keeps, so it holds the
//! tag each unit had as it started with the tag of the unit standing for it in this game, by which
//! Save writes it the tag of each unit saved (see [`super::playback`]).

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use base64::prelude::{BASE64_STANDARD, Engine as _};

use bw_dat::{Unit, UnitId};
use overlay_ui::sandbox::NewGoal;
use parking_lot::Mutex;

use super::coach::{self, Moment};
use super::judge::{self, GoalKind, Goals};
use super::playback::{NO_OWNER, Script, ScriptCommand, SideRules, Then};
use super::scenario::UnitTag;
use super::{MapArea, control, is_dying_or_erased, mode, scenario};
use crate::bw::Bw;
use crate::bw_scr::BwScr;
use crate::sandbox_scenario::{
    ControlledBy, FailGoal, GatheredResource, MomentMark, PassGoal, PlayerKind, Point,
    RecordedCommand, RecordingEnd, ReplayPlayerState, ReplayUnit, Scenario, ScenarioArea,
    ScenarioGoals, ScenarioMoment, ScenarioRun, SideRecording, Vision,
};

/// The most pass goals, and the most fail goals, a scenario can have.
const MAX_GOALS: usize = 16;
/// The most areas, and the most moments, a scenario can have.
const MAX_AREAS: usize = 16;
const MAX_MOMENTS: usize = 64;
/// The longest a goal's label can be, in UTF-16 code units.
const MAX_LABEL: usize = 24;
/// The most units a goal can count.
const MAX_COUNT: u32 = 3400;
/// The longest a time goal set in seconds can be: an hour.
const MAX_SECONDS: u32 = 3600;
/// The longest an area's name can be, in UTF-16 code units.
const MAX_AREA_NAME: usize = 32;
/// The longest a moment's caption can be, in UTF-16 code units, and its hint's longest window, in
/// frames.
const MAX_CAPTION: usize = 120;
const MAX_WINDOW: u32 = 24 * 60;
/// The most marks a moment can have, units a ring can name, points a path can go through and
/// UTF-16 code units a key prompt can hold.
const MAX_MARKS: usize = 8;
const MAX_RING_UNITS: usize = 64;
const MAX_PATH_POINTS: usize = 32;
const MAX_KEY_TEXT: usize = 24;
/// The most gathered a goal can ask for.
const MAX_GATHER: u32 = 1_000_000;

/// How many frames of game time `seconds` are, at the Fastest speed every sandbox game plays at:
/// 42 ms a frame.
pub fn frames_of_seconds(seconds: u32) -> u32 {
    ((u64::from(seconds) * 1000 + 21) / 42) as u32
}

/// How many whole seconds of game time `frames` are.
pub fn seconds_of_frames(frames: u32) -> u32 {
    (u64::from(frames) * 42 / 1000) as u32
}

/// What the builder makes of a scenario, in this game's terms (see the module's docs).
#[derive(Clone, Debug, PartialEq)]
pub struct Authored {
    pub seed: u32,
    pub vary_luck: bool,
    pub vision: Vision,
    pub areas: Vec<ScenarioArea>,
    pub goals: ScenarioGoals,
    pub moments: Vec<ScenarioMoment>,
    pub reference: Option<ScenarioRun>,
    /// The computer players' sides, those with no side of their own holding still.
    pub sides: Vec<Side>,
}

/// A computer player's side: who gives its units their orders, the orders recorded for it, and what
/// its units do once the recording has played to its end.
#[derive(Clone, Debug, PartialEq)]
pub struct Side {
    /// Its game player id, or its scenario index as Save writes it.
    pub player: u8,
    pub controlled_by: ControlledBy,
    /// Kept while the side is set to hold still, so that setting it back keeps it, until a save.
    pub recording: Option<Recording>,
    pub then: RecordingEnd,
}

/// A side's recorded orders, as this game plays them (see the module's docs).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Recording {
    /// How many frames it lasts.
    pub frames: u32,
    /// The tag each unit there was as it started had, with the tag of the unit standing for it in
    /// this game.
    pub start: Vec<(u32, u32)>,
    /// What the side had selected and grouped as it started, in the recording's tags.
    pub state: ReplayPlayerState,
    /// By frame, the units' owners game player ids or [`NO_OWNER`].
    pub commands: Vec<ScriptCommand>,
}

/// A 64-bit FNV-1a hash, the same on every machine.
struct Fnv(u64);

impl Default for Fnv {
    fn default() -> Fnv {
        Fnv(0xcbf2_9ce4_8422_2325)
    }
}

impl Fnv {
    fn add(&mut self, bytes: &[u8]) {
        for &byte in bytes {
            self.0 = (self.0 ^ u64::from(byte)).wrapping_mul(0x0000_0100_0000_01b3);
        }
    }
}

/// What a scenario played in this game holds beyond its position, ready to be played.
#[derive(Clone, Debug)]
pub struct Content {
    pub seed: u32,
    pub vary_luck: bool,
    pub vision: Vision,
    pub goals: Goals,
    pub moments: Vec<Moment>,
    /// The reference run, its commands' players game player ids.
    pub reference: Option<ScenarioRun>,
    /// The recorded orders of the sides controlled by them, as they are played back.
    pub recorded: Vec<Arc<Script>>,
    /// The game player ids of the sides controlled by the replay the scenario was taken from.
    pub replayed: Vec<u8>,
    /// What the recorded sides are recorded doing (see [`Authored::opponents_hash`]).
    pub opponents_hash: Option<String>,
}

impl Authored {
    /// Nothing made yet, with `seed`.
    fn new(seed: u32) -> Authored {
        Authored {
            seed,
            vary_luck: false,
            vision: Vision::Fog,
            areas: Vec::new(),
            goals: ScenarioGoals::default(),
            moments: Vec::new(),
            reference: None,
            sides: Vec::new(),
        }
    }

    /// What `scenario` holds as this game plays it: each scenario player found among
    /// `slot_players` (the game player each one is), and each unit by `unit`, which finds the tag
    /// of the unit made for a scenario unit's index. What names a player or a unit this game
    /// doesn't have is left out.
    pub fn from_scenario(
        scenario: &Scenario,
        slot_players: &[Option<u8>],
        unit: impl Fn(u32) -> Option<u32>,
    ) -> Authored {
        let player = |index: u8| slot_players.get(usize::from(index)).copied().flatten();
        let units = |indexes: &[u32]| indexes.iter().filter_map(|&x| unit(x)).collect::<Vec<_>>();
        let pass = scenario
            .goals
            .pass
            .iter()
            .filter_map(|goal| {
                Some(match goal.clone() {
                    PassGoal::Kill {
                        owner,
                        unit_type,
                        units: named,
                        count,
                        label,
                    } => PassGoal::Kill {
                        owner: player(owner)?,
                        unit_type,
                        units: units(&named),
                        count,
                        label,
                    },
                    PassGoal::Spot {
                        unit_type,
                        owner,
                        label,
                    } => PassGoal::Spot {
                        unit_type,
                        owner: player(owner)?,
                        label,
                    },
                    other => other,
                })
            })
            .collect();
        let fail = scenario
            .goals
            .fail
            .iter()
            .map(|goal| match goal.clone() {
                FailGoal::LoseMoreThan {
                    unit_type,
                    units: named,
                    count,
                    label,
                } => FailGoal::LoseMoreThan {
                    unit_type,
                    units: units(&named),
                    count,
                    label,
                },
                other => other,
            })
            .collect();
        let moments = scenario
            .moments
            .iter()
            .map(|moment| ScenarioMoment {
                marks: moment
                    .marks
                    .iter()
                    .map(|mark| match mark {
                        MomentMark::Ring { units: named } => MomentMark::Ring {
                            units: units(named),
                        },
                        other => other.clone(),
                    })
                    .collect(),
                ..moment.clone()
            })
            .collect();
        let reference = scenario.reference.clone().map(|mut run| {
            run.commands
                .retain_mut(|command| match player(command.player) {
                    Some(id) => {
                        command.player = id;
                        true
                    }
                    None => false,
                });
            run
        });
        let sides = scenario
            .players
            .iter()
            .enumerate()
            .filter(|x| x.1.kind == PlayerKind::Computer)
            .filter_map(|(index, saved)| {
                let id = player(index as u8)?;
                let recording = saved.recording.as_ref().map(|recording| Recording {
                    frames: recording.frames,
                    start: recording
                        .unit_tags
                        .iter()
                        .enumerate()
                        .filter(|x| *x.1 != 0)
                        .filter_map(|(index, &tag)| Some((tag, unit(index as u32)?)))
                        .collect(),
                    state: recording.state.clone(),
                    commands: recording
                        .commands
                        .iter()
                        .filter_map(|command| {
                            Some(ScriptCommand {
                                frame: command.frame,
                                player: id,
                                bytes: BASE64_STANDARD.decode(&command.bytes).ok()?,
                                units: command
                                    .units
                                    .iter()
                                    .map(|&ReplayUnit(tag, owner, unit_type, x, y)| {
                                        let owner = match owner {
                                            NO_OWNER => NO_OWNER,
                                            index => player(index).unwrap_or(NO_OWNER),
                                        };
                                        ReplayUnit(tag, owner, unit_type, x, y)
                                    })
                                    .collect(),
                            })
                        })
                        .collect(),
                });
                Some(Side {
                    player: id,
                    controlled_by: saved.controlled_by.unwrap_or_default(),
                    then: saved.recording.as_ref().map(|x| x.then).unwrap_or_default(),
                    recording,
                })
            })
            .collect();
        Authored {
            seed: scenario.seed,
            vary_luck: scenario.vary_luck,
            vision: scenario.vision,
            areas: scenario.areas.clone(),
            goals: ScenarioGoals { pass, fail },
            moments,
            reference,
            sides,
        }
    }

    /// How each side Save writes is controlled, with the recording it saves, by the scenario index
    /// of its player: `player_index` gives the scenario index of a game player and `unit_index` the
    /// index a unit (by its tag) is saved at, of `unit_count` units, and `area_count` areas are
    /// saved. A side set to hold still saves no recording, unless `keep_held` (for the position to
    /// be rebuilt in this game, where the builder keeps it); one set to be recorded but with none
    /// holds still. A recording's end naming an area that isn't saved is to stay.
    pub fn sides_for_save(
        &self,
        player_index: impl Fn(u8) -> Option<u8>,
        unit_index: impl Fn(u32) -> Option<u32>,
        (unit_count, area_count): (usize, usize),
        keep_held: bool,
    ) -> Vec<(u8, ControlledBy, Option<SideRecording>)> {
        self.sides
            .iter()
            .filter_map(|side| {
                let index = player_index(side.player)?;
                let recording = match side.controlled_by {
                    ControlledBy::Recorded => side.recording.as_ref(),
                    _ if keep_held => side.recording.as_ref(),
                    _ => None,
                };
                let Some(recording) = recording else {
                    let controlled_by = match side.controlled_by {
                        ControlledBy::Recorded => ControlledBy::HoldStill,
                        other => other,
                    };
                    return Some((index, controlled_by, None));
                };
                let mut unit_tags = vec![0; unit_count];
                for &(tag, stand_in) in &recording.start {
                    if let Some(slot) =
                        unit_index(stand_in).and_then(|x| unit_tags.get_mut(x as usize))
                    {
                        *slot = tag;
                    }
                }
                let then = match side.then {
                    RecordingEnd::AttackMoveTo { area } if area as usize >= area_count => {
                        RecordingEnd::Stay
                    }
                    then => then,
                };
                let saved = SideRecording {
                    frames: recording.frames.max(1),
                    unit_tags,
                    state: recording.state.clone(),
                    commands: recording
                        .commands
                        .iter()
                        .filter(|x| x.frame <= recording.frames.max(1))
                        .map(|command| RecordedCommand {
                            frame: command.frame,
                            bytes: BASE64_STANDARD.encode(&command.bytes),
                            units: command
                                .units
                                .iter()
                                .map(|&ReplayUnit(tag, owner, unit_type, x, y)| {
                                    let owner = match owner {
                                        NO_OWNER => NO_OWNER,
                                        id => player_index(id).unwrap_or(NO_OWNER),
                                    };
                                    ReplayUnit(tag, owner, unit_type, x, y)
                                })
                                .collect(),
                        })
                        .collect(),
                    then,
                };
                Some((index, side.controlled_by, Some(saved)))
            })
            .collect()
    }

    /// What the recorded sides are recorded doing, as 16 hex digits, `None` with none: the same for
    /// the same orders and ends, whatever game player ids or tags the units have in a game.
    pub fn opponents_hash(&self) -> Option<String> {
        let mut sides: Vec<u64> = self
            .sides
            .iter()
            .filter(|x| x.controlled_by == ControlledBy::Recorded)
            .filter_map(|side| {
                let recording = side.recording.as_ref()?;
                let mut hash = Fnv::default();
                match side.then {
                    RecordingEnd::Stay => hash.add(&[0]),
                    RecordingEnd::AttackMoveTo { area } => {
                        hash.add(&[1]);
                        hash.add(&area.to_le_bytes());
                    }
                    RecordingEnd::Hunt => hash.add(&[2]),
                }
                hash.add(&recording.frames.to_le_bytes());
                for command in &recording.commands {
                    hash.add(&command.frame.to_le_bytes());
                    hash.add(&(command.bytes.len() as u32).to_le_bytes());
                    hash.add(&command.bytes);
                }
                Some(hash.0)
            })
            .collect();
        if sides.is_empty() {
            return None;
        }
        sides.sort_unstable();
        let mut hash = Fnv::default();
        for side in sides {
            hash.add(&side.to_le_bytes());
        }
        Some(format!("{:016x}", hash.0))
    }

    /// The side of the game player `player`, made with it holding still if it has none yet.
    fn side_mut(&mut self, player: u8) -> &mut Side {
        let at = match self.sides.iter().position(|x| x.player == player) {
            Some(at) => at,
            None => {
                self.sides.push(Side {
                    player,
                    controlled_by: ControlledBy::HoldStill,
                    recording: None,
                    then: RecordingEnd::Stay,
                });
                self.sides.len() - 1
            }
        };
        &mut self.sides[at]
    }

    /// The recorded orders of the sides controlled by them, ready to be played back.
    pub fn recorded_scripts(&self) -> Vec<Arc<Script>> {
        self.sides
            .iter()
            .filter(|x| x.controlled_by == ControlledBy::Recorded)
            .filter_map(|side| {
                let recording = side.recording.as_ref()?;
                let then = match side.then {
                    RecordingEnd::Stay => Then::Stay,
                    RecordingEnd::Hunt => Then::Hunt,
                    RecordingEnd::AttackMoveTo { area } => match self.areas.get(area as usize) {
                        Some(area) => {
                            Then::AttackMoveTo(area.left, area.top, area.right, area.bottom)
                        }
                        None => Then::Stay,
                    },
                };
                Some(Arc::new(Script {
                    start: recording.start.clone(),
                    states: vec![(side.player, recording.state.clone())],
                    commands: recording.commands.clone(),
                    side: Some(SideRules {
                        player: side.player,
                        frames: recording.frames,
                        then,
                    }),
                }))
            })
            .collect()
    }

    /// What a scenario saves of it: `player_index` gives the scenario index of a game player and
    /// `unit_index` the index a unit (by its tag) is saved at. A goal whose player isn't saved, or
    /// whose units all aren't, is left out, as is a ring with no unit saved; a goal naming units
    /// counts no more of them than it names. Areas are kept on the map, `map` pixels wide and high,
    /// and a goal naming an area that isn't there is left out.
    pub fn to_scenario(
        &self,
        map: (i32, i32),
        player_index: impl Fn(u8) -> Option<u8>,
        unit_index: impl Fn(u32) -> Option<u32>,
    ) -> Authored {
        let label = |label: &Option<String>| {
            label
                .as_deref()
                .map(|x| truncate_utf16(&one_line(x), MAX_LABEL))
                .map(|x| x.trim().to_string())
                .filter(|x| !x.is_empty())
        };
        let units = |tags: &[u32]| {
            let mut indexes: Vec<u32> = Vec::new();
            for index in tags.iter().filter_map(|&x| unit_index(x)) {
                if !indexes.contains(&index) {
                    indexes.push(index);
                }
            }
            indexes
        };
        let areas: Vec<ScenarioArea> = self
            .areas
            .iter()
            .map(|area| {
                let (left, top) = on_map((area.left, area.top), map);
                let (right, bottom) = on_map((area.right, area.bottom), map);
                ScenarioArea {
                    name: area.name.clone(),
                    left: left.min(right),
                    top: top.min(bottom),
                    right: left.max(right),
                    bottom: top.max(bottom),
                }
            })
            .take(MAX_AREAS)
            .collect();
        let area_ok = |area: u32| (area as usize) < areas.len();
        let pass = self
            .goals
            .pass
            .iter()
            .filter_map(|goal| {
                Some(match goal {
                    PassGoal::Kill {
                        owner,
                        unit_type,
                        units: tags,
                        count,
                        label: name,
                    } => {
                        let owner = player_index(*owner).filter(|&x| x != 0)?;
                        let named = units(tags);
                        if !tags.is_empty() && named.is_empty() {
                            return None;
                        }
                        let most = match named.is_empty() {
                            true => MAX_COUNT,
                            false => named.len() as u32,
                        };
                        PassGoal::Kill {
                            owner,
                            unit_type: *unit_type,
                            units: named,
                            count: (*count).clamp(1, most),
                            label: label(name),
                        }
                    }
                    PassGoal::Spot {
                        unit_type,
                        owner,
                        label: name,
                    } => PassGoal::Spot {
                        unit_type: *unit_type,
                        owner: player_index(*owner).filter(|&x| x != 0)?,
                        label: label(name),
                    },
                    PassGoal::Reach { area, .. } if !area_ok(*area) => return None,
                    other => other.clone(),
                })
            })
            .take(MAX_GOALS)
            .collect();
        let fail = self
            .goals
            .fail
            .iter()
            .filter_map(|goal| {
                Some(match goal {
                    FailGoal::LoseMoreThan {
                        unit_type,
                        units: tags,
                        count,
                        label: name,
                    } => {
                        let named = units(tags);
                        if !tags.is_empty() && named.is_empty() {
                            return None;
                        }
                        FailGoal::LoseMoreThan {
                            unit_type: *unit_type,
                            units: named,
                            count: (*count).min(MAX_COUNT),
                            label: label(name),
                        }
                    }
                    FailGoal::EnemyEnters { area, .. } if !area_ok(*area) => return None,
                    other => other.clone(),
                })
            })
            .take(MAX_GOALS)
            .collect();
        let moments = self
            .moments
            .iter()
            .map(|moment| ScenarioMoment {
                marks: moment
                    .marks
                    .iter()
                    .filter_map(|mark| match mark {
                        MomentMark::Ring { units: tags } => {
                            let named = units(tags);
                            (!named.is_empty()).then_some(MomentMark::Ring { units: named })
                        }
                        other => Some(other.clone()),
                    })
                    .collect(),
                ..moment.clone()
            })
            .take(MAX_MOMENTS)
            .collect();
        let reference = self.reference.clone().map(|mut run| {
            run.commands
                .retain_mut(|command| match player_index(command.player) {
                    Some(index) => {
                        command.player = index;
                        true
                    }
                    None => false,
                });
            run
        });
        Authored {
            seed: self.seed,
            vary_luck: self.vary_luck,
            vision: self.vision,
            areas,
            goals: ScenarioGoals { pass, fail },
            moments,
            reference,
            sides: Vec::new(),
        }
    }

    /// What it holds, ready to be played on the map as it is now: areas made rectangles of the
    /// map, units tags.
    pub fn content(&self) -> Content {
        let area = |index: u32| {
            self.areas.get(index as usize).map(|x| MapArea {
                left: x.left,
                top: x.top,
                right: x.right,
                bottom: x.bottom,
            })
        };
        let tags = |units: &[u32]| {
            (!units.is_empty()).then(|| units.iter().map(|&x| UnitTag(x)).collect::<Vec<_>>())
        };
        let pass = self
            .goals
            .pass
            .iter()
            .filter_map(|goal| {
                let (resolved, label) = match goal {
                    PassGoal::Kill {
                        owner,
                        unit_type,
                        units,
                        count,
                        label,
                    } => (
                        judge::PassGoal::Kill {
                            player: *owner,
                            unit_type: unit_type.map(UnitId),
                            units: tags(units),
                            count: *count,
                        },
                        label,
                    ),
                    PassGoal::Have {
                        unit_type,
                        tech,
                        upgrade,
                        count,
                        by_frame,
                        label,
                    } => {
                        let what = match (unit_type, tech, upgrade) {
                            (Some(x), _, _) => judge::Have::Units(UnitId(*x)),
                            (None, Some(x), _) => judge::Have::Tech(bw_dat::TechId(u16::from(*x))),
                            (None, None, Some(x)) => {
                                judge::Have::Upgrade(bw_dat::UpgradeId(u16::from(*x)))
                            }
                            (None, None, None) => return None,
                        };
                        (
                            judge::PassGoal::Have {
                                what,
                                count: *count,
                                by_frame: *by_frame,
                            },
                            label,
                        )
                    }
                    PassGoal::Reach {
                        area: index,
                        unit_type,
                        count,
                        label,
                    } => (
                        judge::PassGoal::Reach {
                            area: area(*index)?,
                            unit_type: unit_type.map(UnitId),
                            count: *count,
                        },
                        label,
                    ),
                    PassGoal::Spot {
                        unit_type,
                        owner,
                        label,
                    } => (
                        judge::PassGoal::Spot {
                            unit_type: UnitId(*unit_type),
                            player: *owner,
                        },
                        label,
                    ),
                    PassGoal::Gather {
                        resource,
                        amount,
                        by_frame,
                        label,
                    } => (
                        judge::PassGoal::Gather {
                            resource: *resource,
                            amount: *amount,
                            by_frame: *by_frame,
                        },
                        label,
                    ),
                    PassGoal::Survive { until_frame, label } => (
                        judge::PassGoal::Survive {
                            until_frame: *until_frame,
                        },
                        label,
                    ),
                };
                Some((resolved, label.clone()))
            })
            .collect();
        let fail = self
            .goals
            .fail
            .iter()
            .filter_map(|goal| {
                let (resolved, label) = match goal {
                    FailGoal::LoseMoreThan {
                        unit_type,
                        units,
                        count,
                        label,
                    } => (
                        judge::FailGoal::LoseMoreThan {
                            unit_type: unit_type.map(UnitId),
                            units: tags(units),
                            count: *count,
                        },
                        label,
                    ),
                    FailGoal::EnemyEnters {
                        area: index,
                        by_frame,
                        label,
                    } => (
                        judge::FailGoal::EnemyEnters {
                            area: area(*index)?,
                            by_frame: *by_frame,
                        },
                        label,
                    ),
                    FailGoal::TimeRunsOut { frame, label } => {
                        (judge::FailGoal::TimeRunsOut { frame: *frame }, label)
                    }
                };
                Some((resolved, label.clone()))
            })
            .collect();
        Content {
            seed: self.seed,
            vary_luck: self.vary_luck,
            vision: self.vision,
            goals: Goals { pass, fail },
            moments: self.play_moments(),
            reference: self.reference.clone(),
            recorded: self.recorded_scripts(),
            replayed: self
                .sides
                .iter()
                .filter(|x| x.controlled_by == ControlledBy::Replay)
                .map(|x| x.player)
                .collect(),
            opponents_hash: self.opponents_hash(),
        }
    }

    /// The moments, ready to be played.
    fn play_moments(&self) -> Vec<Moment> {
        let point = |p: &Point| (p.x, p.y);
        self.moments
            .iter()
            .map(|moment| Moment {
                frame: moment.frame,
                window: moment.window.max(1),
                caption: moment.caption.clone(),
                marks: moment
                    .marks
                    .iter()
                    .map(|mark| match mark {
                        MomentMark::Move { from, to } => coach::Mark::Move {
                            from: from.as_ref().map(point),
                            to: point(to),
                        },
                        MomentMark::Ring { units } => coach::Mark::Ring {
                            units: units.iter().map(|&x| UnitTag(x)).collect(),
                        },
                        MomentMark::Path { points } => coach::Mark::Path {
                            points: points.iter().map(point).collect(),
                        },
                        MomentMark::Key { text } => coach::Mark::Key { text: text.clone() },
                    })
                    .collect(),
            })
            .collect()
    }

    /// The goals one after another, pass goals first.
    fn goal_count(&self) -> usize {
        self.goals.pass.len() + self.goals.fail.len()
    }

    /// Drops every unit `gone` says is gone from the goals and rings naming it, and a goal or a
    /// ring left naming none: a goal naming units counts only those, never any of their kind.
    fn drop_units(&mut self, gone: impl Fn(u32) -> bool) {
        let keep = |units: &mut Vec<u32>| {
            let named = !units.is_empty();
            units.retain(|&x| !gone(x));
            !named || !units.is_empty()
        };
        self.goals.pass.retain_mut(|goal| match goal {
            PassGoal::Kill { units, .. } => keep(units),
            _ => true,
        });
        self.goals.fail.retain_mut(|goal| match goal {
            FailGoal::LoseMoreThan { units, .. } => keep(units),
            _ => true,
        });
        for moment in &mut self.moments {
            moment.marks.retain_mut(|mark| match mark {
                MomentMark::Ring { units } => keep(units),
                _ => true,
            });
        }
    }

    /// Every unit a goal or a ring names.
    fn named_units(&self) -> Vec<u32> {
        let mut units = Vec::new();
        for goal in &self.goals.pass {
            if let PassGoal::Kill { units: named, .. } = goal {
                units.extend_from_slice(named);
            }
        }
        for goal in &self.goals.fail {
            if let FailGoal::LoseMoreThan { units: named, .. } = goal {
                units.extend_from_slice(named);
            }
        }
        for moment in &self.moments {
            for mark in &moment.marks {
                if let MomentMark::Ring { units: named } = mark {
                    units.extend_from_slice(named);
                }
            }
        }
        units
    }
}

/// `(x, y)` moved onto a map `map` pixels wide and high, if it is off it.
fn on_map((x, y): (i32, i32), (width, height): (i32, i32)) -> (i32, i32) {
    (
        x.clamp(0, (width - 1).max(0)),
        y.clamp(0, (height - 1).max(0)),
    )
}

/// The size of the map in pixels, wide and high.
pub(super) unsafe fn map_pixels(bw: &BwScr) -> (i32, i32) {
    unsafe {
        let game = bw_dat::Game::from_ptr(bw.game());
        (
            i32::from(game.map_width_tiles()) * 32,
            i32::from(game.map_height_tiles()) * 32,
        )
    }
}

/// `text` cut to `max` UTF-16 code units, which is how the app counts a line's length.
pub fn truncate_utf16(text: &str, max: usize) -> String {
    let mut units = 0;
    let mut out = String::new();
    for c in text.chars() {
        units += c.len_utf16();
        if units > max {
            break;
        }
        out.push(c);
    }
    out
}

/// `text` on one line: a line break or a tab, which a label can't hold, read as a space, and any
/// other control character left out.
fn one_line(text: &str) -> String {
    text.chars()
        .filter_map(|c| match c {
            '\r' | '\n' | '\t' => Some(' '),
            c if c.is_control() => None,
            c => Some(c),
        })
        .collect()
}

/// A change to what the builder makes, as its inspectors ask for it.
#[derive(Clone, Debug)]
pub enum Change {
    AddGoal(NewGoal),
    /// Sets the count of the goal at this index of the goals one after another (pass goals first),
    /// or a goal of time's seconds.
    SetGoalAmount {
        goal: usize,
        amount: u32,
    },
    RemoveGoal(usize),
    /// Adds a pass goal as it is given, in this game's terms (see the module's docs). Given by the
    /// debug controls only.
    #[cfg(debug_assertions)]
    AddPassGoal(PassGoal),
    /// Adds a fail goal as it is given, in this game's terms.
    #[cfg(debug_assertions)]
    AddFailGoal(FailGoal),
    /// Adds an area, its corners in either order, its name cut to the longest one a scenario holds.
    AddArea(ScenarioArea),
    RenameArea {
        area: usize,
        name: String,
    },
    /// Removes the area at this index, and every goal that refers to it.
    RemoveArea(usize),
    /// Adds a moment as it is given, in this game's terms, in the order of the moments' frames.
    AddMoment(ScenarioMoment),
    /// Sets a moment's caption: none for empty text.
    SetMomentCaption {
        moment: usize,
        caption: String,
    },
    /// Sets how many frames a moment's hint stays up.
    SetMomentWindow {
        moment: usize,
        frames: u32,
    },
    /// Adds a mark to a moment, in this game's terms.
    AddMark {
        moment: usize,
        mark: MomentMark,
    },
    RemoveMark {
        moment: usize,
        mark: usize,
    },
    /// Rings the unit standing at this map pixel in a moment, or takes its ring off if it has one:
    /// the moment's ring mark is added for the first and dropped with the last.
    ToggleRingAt {
        moment: usize,
        at: (i32, i32),
    },
    /// Rings the unit with this unique id in a moment, or takes its ring off, as
    /// [`Change::ToggleRingAt`] does for the unit it finds.
    ToggleRing {
        moment: usize,
        unit: u32,
    },
    RemoveMoment(usize),
    SetVision(Vision),
    SetVaryLuck(bool),
    /// Sets who gives the units of the game player `player` their orders.
    SetControlledBy {
        player: u8,
        controlled_by: ControlledBy,
    },
    /// Sets what the units of the game player `player` do once their recording has played to its
    /// end.
    SetRecordingEnd {
        player: u8,
        then: RecordingEnd,
    },
}

static AUTHORED: Mutex<Option<Authored>> = Mutex::new(None);

/// Whether the edited position, or the goals, changed since the reference run was recorded or read:
/// the run may then no longer play back, or no longer meet the goals.
static POSITION_CHANGED: AtomicBool = AtomicBool::new(false);
static GOALS_CHANGED: AtomicBool = AtomicBool::new(false);

/// Forgets what the builder made in the game before.
pub(super) fn reset_for_game_init() {
    *AUTHORED.lock() = None;
    LOST_WHILE_RUNNING.lock().clear();
    POSITION_CHANGED.store(false, Ordering::Relaxed);
    GOALS_CHANGED.store(false, Ordering::Relaxed);
}

/// Notes that the edited position changed, which a reference run recorded before may no longer play
/// back on.
pub(super) fn note_position_changed() {
    if AUTHORED
        .lock()
        .as_ref()
        .is_some_and(|x| x.reference.is_some())
    {
        POSITION_CHANGED.store(true, Ordering::Relaxed);
    }
}

/// Starts what the builder makes from the scenario the game was started from, or with nothing and
/// a new seed, the first time it is called once the scenario is rebuilt.
pub(super) unsafe fn start_if_due(bw: &BwScr) {
    if AUTHORED.lock().is_some() || bw.game().is_null() {
        return;
    }
    let authored = unsafe { launched(bw) }.unwrap_or_else(|| Authored::new(new_seed()));
    info!(
        "Sandbox scenario: authoring {} pass and {} fail goals, {} areas, {} moments, a reference \
         run of {:?} frames; seed {}",
        authored.goals.pass.len(),
        authored.goals.fail.len(),
        authored.areas.len(),
        authored.moments.len(),
        authored.reference.as_ref().map(|x| x.frames),
        authored.seed,
    );
    *AUTHORED.lock() = Some(authored);
}

/// A seed for a scenario that has none yet.
fn new_seed() -> u32 {
    let mut bytes = [0u8; 4];
    if getrandom::fill(&mut bytes).is_err() {
        bytes = (crate::windows::precise_system_time() as u32).to_le_bytes();
    }
    u32::from_le_bytes(bytes)
}

/// What the scenario the game was started from holds beyond its position, as this game plays it.
pub(super) unsafe fn launched(bw: &BwScr) -> Option<Authored> {
    let scenario = scenario::as_read()?;
    let slot_players = scenario::slot_players();
    unsafe {
        Some(Authored::from_scenario(scenario, &slot_players, |index| {
            let unit = scenario::rebuilt_unit(bw, index)?;
            Some(UnitTag::of(bw, unit)?.0)
        }))
    }
}

/// Reads what the builder made again from the scenario the position was last rebuilt from, as a
/// game opened on it would, its units named by what the rebuild made for them.
pub(super) unsafe fn read_again(bw: &BwScr) {
    let Some(authored) = (unsafe { launched(bw) }) else {
        return;
    };
    *AUTHORED.lock() = Some(authored);
    LOST_WHILE_RUNNING.lock().clear();
    POSITION_CHANGED.store(false, Ordering::Relaxed);
    GOALS_CHANGED.store(false, Ordering::Relaxed);
}

/// What the builder has made, `None` before it has started.
pub(super) fn current() -> Option<Authored> {
    AUTHORED.lock().clone()
}

/// Makes `run` the reference run, recorded against the recorded sides as they are now.
pub(super) fn set_reference(mut run: ScenarioRun) {
    if let Some(authored) = AUTHORED.lock().as_mut() {
        run.opponents_hash = authored.opponents_hash();
        authored.reference = Some(run);
    }
    POSITION_CHANGED.store(false, Ordering::Relaxed);
    GOALS_CHANGED.store(false, Ordering::Relaxed);
}

/// Makes `recording` the recorded orders of the game player `player`'s side, which its recording
/// controls from now on.
pub(super) fn set_recording(player: u8, recording: Recording) {
    let mut authored = AUTHORED.lock();
    let Some(authored) = authored.as_mut() else {
        return;
    };
    let side = authored.side_mut(player);
    side.controlled_by = ControlledBy::Recorded;
    side.recording = Some(recording);
}

/// The moments as they are played, for a session open on what is being made to follow changes to
/// them.
pub(super) fn moments() -> Vec<Moment> {
    AUTHORED
        .lock()
        .as_ref()
        .map(|x| x.play_moments())
        .unwrap_or_default()
}

/// What the builder has made as Save writes it, on a map `map` pixels wide and high, or `None`
/// when the builder hasn't started.
pub(super) fn for_save(
    map: (i32, i32),
    player_index: impl Fn(u8) -> Option<u8>,
    unit_index: impl Fn(u32) -> Option<u32>,
) -> Option<Authored> {
    let authored = AUTHORED.lock();
    Some(
        authored
            .as_ref()?
            .to_scenario(map, player_index, unit_index),
    )
}

/// How each side Save writes is controlled, with its recording (see [`Authored::sides_for_save`]).
pub(super) fn sides_for_save(
    player_index: impl Fn(u8) -> Option<u8>,
    unit_index: impl Fn(u32) -> Option<u32>,
    counts: (usize, usize),
    keep_held: bool,
) -> Vec<(u8, ControlledBy, Option<SideRecording>)> {
    AUTHORED.lock().as_ref().map_or_else(Vec::new, |x| {
        x.sides_for_save(player_index, unit_index, counts, keep_held)
    })
}

/// Carries out `change`. Only an edited game changes what is made, and the reference run being
/// looked over in the builder its moments.
pub(super) unsafe fn apply(bw: &BwScr, change: Change) {
    let moment_change = matches!(
        change,
        Change::AddMoment(_)
            | Change::SetMomentCaption { .. }
            | Change::SetMomentWindow { .. }
            | Change::AddMark { .. }
            | Change::RemoveMark { .. }
            | Change::ToggleRingAt { .. }
            | Change::ToggleRing { .. }
            | Change::RemoveMoment(_)
    );
    let previewing = super::session::is_preview();
    if mode::mode() != mode::Mode::Edit && !(moment_change && previewing) {
        debug!("Sandbox authoring: {change:?}: the game isn't edited");
        return;
    }
    let change = match change {
        Change::ToggleRingAt { moment, at } => match unsafe { unit_at(bw, at) } {
            Some(unit) => Change::ToggleRing { moment, unit },
            None => {
                debug!("Sandbox authoring: no unit to ring at {at:?}");
                return;
            }
        },
        change => change,
    };
    {
        let mut authored = AUTHORED.lock();
        let Some(authored) = authored.as_mut() else {
            return;
        };
        let person = unsafe { control::person(bw) };
        debug!("Sandbox authoring: {change:?}");
        let goals = authored.goals.clone();
        edit(authored, change, person);
        if authored.reference.is_some() && authored.goals != goals {
            GOALS_CHANGED.store(true, Ordering::Relaxed);
        }
    }
    if moment_change && previewing {
        super::session::set_moments(moments());
    }
}

/// The unique id of the unit standing at map pixel `at` that is nearest it, its body reaching it,
/// or of none.
unsafe fn unit_at(bw: &BwScr, (x, y): (i32, i32)) -> Option<u32> {
    unsafe {
        super::units_with_loaded(bw)
            .into_iter()
            .filter(|&unit| !is_dying_or_erased(unit) && !unit.in_transport())
            .filter_map(|unit| {
                let position = unit.position();
                let dx = i32::from(position.x) - x;
                let dy = i32::from(position.y) - y;
                let distance = dx * dx + dy * dy;
                let reach = body_reach(unit.id()) + 8;
                (distance <= reach * reach).then_some((distance, unit))
            })
            .min_by_key(|x| x.0)
            .and_then(|(_, unit)| Some(UnitTag::of(bw, unit)?.0))
    }
}

/// Carries out `change` on `authored`, `person` being the local player.
fn edit(authored: &mut Authored, change: Change, person: Option<u8>) {
    let label = |x: Option<String>| {
        x.map(|x| truncate_utf16(x.trim(), MAX_LABEL))
            .filter(|x| !x.is_empty())
    };
    let goals = &mut authored.goals;
    match change {
        Change::AddGoal(goal) => match goal {
            NewGoal::Kill {
                owner,
                unit_type,
                count,
                label: name,
            } => {
                if goals.pass.len() < MAX_GOALS && Some(owner) != person {
                    goals.pass.push(PassGoal::Kill {
                        owner,
                        unit_type,
                        units: Vec::new(),
                        count: count.clamp(1, MAX_COUNT),
                        label: label(name),
                    });
                }
            }
            NewGoal::LoseAtMost {
                unit_type,
                count,
                label: name,
            } => {
                if goals.fail.len() < MAX_GOALS {
                    goals.fail.push(FailGoal::LoseMoreThan {
                        unit_type,
                        units: Vec::new(),
                        count: count.min(MAX_COUNT),
                        label: label(name),
                    });
                }
            }
            NewGoal::Have {
                unit_type,
                count,
                label: name,
            } => {
                if goals.pass.len() < MAX_GOALS {
                    goals.pass.push(PassGoal::Have {
                        unit_type: Some(unit_type),
                        tech: None,
                        upgrade: None,
                        count: count.clamp(1, MAX_COUNT),
                        by_frame: None,
                        label: label(name),
                    });
                }
            }
            NewGoal::Reach {
                area,
                unit_type,
                count,
                label: name,
            } => {
                if goals.pass.len() < MAX_GOALS && area < authored.areas.len() {
                    goals.pass.push(PassGoal::Reach {
                        area: area as u32,
                        unit_type,
                        count: count.clamp(1, MAX_COUNT),
                        label: label(name),
                    });
                }
            }
            NewGoal::Spot {
                owner,
                unit_type,
                label: name,
            } => {
                if goals.pass.len() < MAX_GOALS && Some(owner) != person {
                    goals.pass.push(PassGoal::Spot {
                        unit_type,
                        owner,
                        label: label(name),
                    });
                }
            }
            NewGoal::Gather {
                gas,
                amount,
                label: name,
            } => {
                if goals.pass.len() < MAX_GOALS {
                    goals.pass.push(PassGoal::Gather {
                        resource: match gas {
                            true => GatheredResource::Gas,
                            false => GatheredResource::Minerals,
                        },
                        amount: amount.clamp(1, MAX_GATHER),
                        by_frame: None,
                        label: label(name),
                    });
                }
            }
            NewGoal::Survive { seconds } => {
                let has = goals
                    .pass
                    .iter()
                    .any(|x| matches!(x, PassGoal::Survive { .. }));
                if goals.pass.len() < MAX_GOALS && !has {
                    goals.pass.push(PassGoal::Survive {
                        until_frame: frames_of_seconds(seconds.clamp(1, MAX_SECONDS)),
                        label: None,
                    });
                }
            }
            NewGoal::EnemyEnters { area, label: name } => {
                if goals.fail.len() < MAX_GOALS && area < authored.areas.len() {
                    goals.fail.push(FailGoal::EnemyEnters {
                        area: area as u32,
                        by_frame: None,
                        label: label(name),
                    });
                }
            }
            NewGoal::TimeRunsOut { seconds } => {
                let has = goals
                    .fail
                    .iter()
                    .any(|x| matches!(x, FailGoal::TimeRunsOut { .. }));
                if goals.fail.len() < MAX_GOALS && !has {
                    goals.fail.push(FailGoal::TimeRunsOut {
                        frame: frames_of_seconds(seconds.clamp(1, MAX_SECONDS)),
                        label: None,
                    });
                }
            }
        },
        Change::SetGoalAmount { goal, amount } => {
            let passes = goals.pass.len();
            if let Some(goal) = goals.pass.get_mut(goal) {
                match goal {
                    PassGoal::Kill { count, units, .. } => {
                        let most = match units.is_empty() {
                            true => MAX_COUNT,
                            false => units.len() as u32,
                        };
                        *count = amount.clamp(1, most);
                    }
                    PassGoal::Have { count, .. } | PassGoal::Reach { count, .. } => {
                        *count = amount.clamp(1, MAX_COUNT)
                    }
                    PassGoal::Gather { amount: x, .. } => *x = amount.clamp(1, 1_000_000),
                    PassGoal::Survive { until_frame, .. } => {
                        *until_frame = frames_of_seconds(amount.clamp(1, MAX_SECONDS))
                    }
                    PassGoal::Spot { .. } => (),
                }
            } else if let Some(goal) = goals.fail.get_mut(goal.wrapping_sub(passes)) {
                match goal {
                    FailGoal::LoseMoreThan { count, .. } => *count = amount.min(MAX_COUNT),
                    FailGoal::TimeRunsOut { frame, .. } => {
                        *frame = frames_of_seconds(amount.clamp(1, MAX_SECONDS))
                    }
                    FailGoal::EnemyEnters { .. } => (),
                }
            }
        }
        Change::RemoveGoal(goal) => {
            let passes = goals.pass.len();
            if goal < passes {
                goals.pass.remove(goal);
            } else if goal - passes < goals.fail.len() {
                goals.fail.remove(goal - passes);
            }
        }
        #[cfg(debug_assertions)]
        Change::AddPassGoal(goal) => {
            if goals.pass.len() < MAX_GOALS {
                goals.pass.push(goal);
            }
        }
        #[cfg(debug_assertions)]
        Change::AddFailGoal(goal) => {
            if goals.fail.len() < MAX_GOALS {
                goals.fail.push(goal);
            }
        }
        Change::AddArea(area) => {
            if authored.areas.len() < MAX_AREAS {
                let name =
                    area_name(&area.name).unwrap_or_else(|| default_area_name(&authored.areas));
                authored.areas.push(ScenarioArea {
                    name,
                    left: area.left.min(area.right),
                    top: area.top.min(area.bottom),
                    right: area.left.max(area.right),
                    bottom: area.top.max(area.bottom),
                });
            }
        }
        Change::RenameArea { area, name } => {
            if let Some(name) = area_name(&name)
                && let Some(area) = authored.areas.get_mut(area)
            {
                area.name = name;
            }
        }
        Change::RemoveArea(index) => {
            if index < authored.areas.len() {
                authored.areas.remove(index);
                let index = index as u32;
                // The goals that refer to it go with it; those that refer to the areas after it
                // follow them down the list.
                let refers = |area: &u32| *area == index;
                goals
                    .pass
                    .retain(|x| !matches!(x, PassGoal::Reach { area, .. } if refers(area)));
                goals
                    .fail
                    .retain(|x| !matches!(x, FailGoal::EnemyEnters { area, .. } if refers(area)));
                for goal in &mut goals.pass {
                    if let PassGoal::Reach { area, .. } = goal
                        && *area > index
                    {
                        *area -= 1;
                    }
                }
                for goal in &mut goals.fail {
                    if let FailGoal::EnemyEnters { area, .. } = goal
                        && *area > index
                    {
                        *area -= 1;
                    }
                }
                for side in &mut authored.sides {
                    if let RecordingEnd::AttackMoveTo { area } = &mut side.then {
                        match (*area).cmp(&index) {
                            std::cmp::Ordering::Equal => side.then = RecordingEnd::Stay,
                            std::cmp::Ordering::Greater => *area -= 1,
                            std::cmp::Ordering::Less => (),
                        }
                    }
                }
            }
        }
        Change::AddMoment(moment) => {
            if authored.moments.len() < MAX_MOMENTS {
                let at = authored
                    .moments
                    .partition_point(|x| x.frame <= moment.frame);
                authored.moments.insert(at, moment);
            }
        }
        Change::SetMomentCaption { moment, caption } => {
            if let Some(moment) = authored.moments.get_mut(moment) {
                let caption = truncate_utf16(one_line(&caption).trim(), MAX_CAPTION);
                moment.caption = (!caption.is_empty()).then_some(caption);
            }
        }
        Change::SetMomentWindow { moment, frames } => {
            if let Some(moment) = authored.moments.get_mut(moment) {
                moment.window = frames.clamp(1, MAX_WINDOW);
            }
        }
        Change::AddMark { moment, mark } => {
            if let Some(moment) = authored.moments.get_mut(moment)
                && moment.marks.len() < MAX_MARKS
                && let Some(mark) = mark_as_held(mark)
            {
                moment.marks.push(mark);
            }
        }
        Change::RemoveMark { moment, mark } => {
            if let Some(moment) = authored.moments.get_mut(moment)
                && mark < moment.marks.len()
            {
                moment.marks.remove(mark);
            }
        }
        // Found the unit of in `apply`, which needs the game.
        Change::ToggleRingAt { .. } => (),
        Change::ToggleRing { moment, unit: tag } => {
            if let Some(moment) = authored.moments.get_mut(moment) {
                let ring = moment
                    .marks
                    .iter()
                    .position(|x| matches!(x, MomentMark::Ring { .. }));
                match ring {
                    Some(index) => {
                        if let MomentMark::Ring { units } = &mut moment.marks[index] {
                            match units.iter().position(|&x| x == tag) {
                                Some(at) => {
                                    units.remove(at);
                                }
                                None if units.len() < MAX_RING_UNITS => units.push(tag),
                                None => (),
                            }
                            if units.is_empty() {
                                moment.marks.remove(index);
                            }
                        }
                    }
                    None if moment.marks.len() < MAX_MARKS => {
                        moment.marks.push(MomentMark::Ring { units: vec![tag] })
                    }
                    None => (),
                }
            }
        }
        Change::RemoveMoment(index) => {
            if index < authored.moments.len() {
                authored.moments.remove(index);
            }
        }
        Change::SetVision(vision) => authored.vision = vision,
        Change::SetVaryLuck(on) => authored.vary_luck = on,
        Change::SetControlledBy {
            player,
            controlled_by,
        } => {
            if Some(player) != person && player < 8 {
                authored.side_mut(player).controlled_by = controlled_by;
            }
        }
        Change::SetRecordingEnd { player, then } => {
            let then = match then {
                RecordingEnd::AttackMoveTo { area } if area as usize >= authored.areas.len() => {
                    return;
                }
                then => then,
            };
            if Some(player) != person && player < 8 {
                authored.side_mut(player).then = then;
            }
        }
    }
}

/// An area's name as a scenario holds it, or `None` for one left empty.
fn area_name(name: &str) -> Option<String> {
    let name = truncate_utf16(one_line(name).trim(), MAX_AREA_NAME);
    (!name.is_empty()).then_some(name)
}

/// The name a new area is given: the first of "Area 1", "Area 2"... no area has.
fn default_area_name(areas: &[ScenarioArea]) -> String {
    (1..)
        .map(|n| format!("Area {n}"))
        .find(|name| areas.iter().all(|x| &x.name != name))
        .unwrap_or_default()
}

/// `mark` kept to what a scenario holds, or `None` if nothing of it would be left: a path of
/// fewer than two points, a key prompt with no text.
fn mark_as_held(mark: MomentMark) -> Option<MomentMark> {
    match mark {
        MomentMark::Path { mut points } => {
            points.truncate(MAX_PATH_POINTS);
            (points.len() >= 2).then_some(MomentMark::Path { points })
        }
        MomentMark::Key { text } => {
            let text = truncate_utf16(one_line(&text).trim(), MAX_KEY_TEXT);
            (!text.is_empty()).then_some(MomentMark::Key { text })
        }
        MomentMark::Ring { mut units } => {
            units.truncate(MAX_RING_UNITS);
            (!units.is_empty()).then_some(MomentMark::Ring { units })
        }
        mark => Some(mark),
    }
}

/// The units named by a goal or a ring that were lost while the world ran, since the position it
/// was last put back to or kept: dropped if the position they were lost in becomes the edited one,
/// forgotten if the edited position is put back.
static LOST_WHILE_RUNNING: Mutex<Vec<u32>> = Mutex::new(Vec::new());

/// Follows the units goals and rings name: in Edit, drops every one that isn't on the map any
/// more; while the world runs, notes every one lost, to drop if the position it was lost in is
/// kept (see [`drop_lost_while_running`]). Runs after every logic step, and after the edits made
/// between them, so that a slot taken again by later units never passes one of them off as a
/// named one (see [`UnitTag`]).
pub(super) unsafe fn follow_targets(bw: &BwScr) {
    // A rebuild of the position names its units anew once it is done.
    if scenario::is_rebuild_due() {
        return;
    }
    let mut authored = AUTHORED.lock();
    let Some(authored) = authored.as_mut() else {
        return;
    };
    let named = authored.named_units();
    if named.is_empty() {
        return;
    }
    // A unit loaded in a transport or a Bunker still has its id.
    let gone = |tag: u32| unsafe { UnitTag(tag).unit(bw).is_none() };
    match mode::mode() {
        mode::Mode::Edit => authored.drop_units(gone),
        mode::Mode::Play => {
            let mut lost = LOST_WHILE_RUNNING.lock();
            for tag in named {
                if !lost.contains(&tag) && gone(tag) {
                    lost.push(tag);
                }
            }
        }
        // A scenario played runs from a start every attempt goes back to.
        _ => (),
    }
}

/// Drops the units lost while the world ran from what names them, now that the position they were
/// lost in is kept as the edited one.
pub(super) fn drop_lost_while_running() {
    let lost = std::mem::take(&mut *LOST_WHILE_RUNNING.lock());
    if lost.is_empty() {
        return;
    }
    if let Some(authored) = AUTHORED.lock().as_mut() {
        authored.drop_units(|tag| lost.contains(&tag));
    }
}

/// Forgets the units lost while the world ran, the position they were lost in put back.
pub(super) fn forget_lost_while_running() {
    LOST_WHILE_RUNNING.lock().clear();
}

/// One goal being made, as the builder's inspector shows it.
#[derive(Clone, Debug)]
pub struct GoalDraft {
    pub kind: GoalKind,
    pub pass: bool,
    pub owner: Option<u8>,
    pub label: Option<String>,
    /// Its count, or the seconds of a goal of time.
    pub amount: u32,
    /// For a Kill goal, how many units it counts are on the map now.
    pub available: Option<u32>,
    /// The area it refers to, by index.
    pub area: Option<usize>,
}

/// What the builder's inspectors show of what is being made.
#[derive(Clone, Debug)]
pub struct DraftPanel {
    /// The goals one after another, pass goals first.
    pub goals: Vec<GoalDraft>,
    pub vision: Vision,
    pub seed: u32,
    pub vary_luck: bool,
    pub areas: Vec<ScenarioArea>,
    pub moments: Vec<MomentDraft>,
    /// How many frames the reference run lasts, if there is one.
    pub reference_frames: Option<u32>,
    /// Whether the edited position, and the goals, changed since the reference run was recorded.
    pub position_changed: bool,
    pub goals_changed: bool,
    /// Whether a reference run can be recorded in this game (see [`scenario::can_rebuild`]).
    pub can_record: bool,
    /// How many frames have been recorded so far, while a reference run is.
    pub recording: Option<u32>,
    /// The computer players' sides that have a side of their own: the rest hold still.
    pub sides: Vec<SidePanel>,
    /// Whether the recorded sides were recorded doing otherwise as the reference run was recorded.
    pub opponents_changed: bool,
    /// Whether a side can be controlled by the replay the scenario was taken from.
    pub can_replay: bool,
    /// While a take is recorded, the computer players the author has given orders to, by game
    /// player id, with whether each had a recording the take replaces.
    pub recording_sides: Vec<(u8, bool)>,
}

/// A computer player's side, as the inspector shows it.
#[derive(Clone, Debug)]
pub struct SidePanel {
    pub player: u8,
    pub controlled_by: ControlledBy,
    /// How many frames its recording lasts, if it has one, kept or played.
    pub recording_frames: Option<u32>,
    pub then: RecordingEnd,
}

/// One moment being made, as the Reference tool shows it.
#[derive(Clone, Debug)]
pub struct MomentDraft {
    pub frame: u32,
    pub window: u32,
    pub caption: Option<String>,
    pub marks: Vec<super::session::MarkPanel>,
}

/// How far the body of a unit of `id` reaches from where it stands, in map pixels.
pub(super) fn body_reach(id: UnitId) -> i32 {
    let body = id.dimensions();
    i32::from(body.left.max(body.right).max(body.top).max(body.bottom))
}

/// What the builder shows of what is being made.
pub(super) unsafe fn panel(bw: &BwScr) -> Option<DraftPanel> {
    let authored = AUTHORED.lock();
    let authored = authored.as_ref()?;
    unsafe {
        let kills = authored
            .goals
            .pass
            .iter()
            .any(|x| matches!(x, PassGoal::Kill { .. }));
        let on_map: Vec<Unit> = match kills {
            true => super::units_with_loaded(bw)
                .into_iter()
                .filter(|&x| !is_dying_or_erased(x))
                .collect(),
            false => Vec::new(),
        };
        let pass = authored.goals.pass.iter().map(|goal| {
            let (amount, owner, available) = match goal {
                PassGoal::Kill {
                    owner,
                    unit_type,
                    units,
                    count,
                    ..
                } => {
                    let available = match units.is_empty() {
                        false => units
                            .iter()
                            .filter(|&&x| UnitTag(x).unit(bw).is_some())
                            .count() as u32,
                        true => on_map
                            .iter()
                            .filter(|unit| {
                                unit.player() == *owner
                                    && unit_type.is_none_or(|x| unit.id().0 == x)
                                    && !unit.id().is_subunit()
                                    && !unit.is_hallucination()
                            })
                            .count() as u32,
                    };
                    (*count, Some(*owner), Some(available))
                }
                PassGoal::Have { count, .. } | PassGoal::Reach { count, .. } => {
                    (*count, None, None)
                }
                PassGoal::Spot { owner, .. } => (1, Some(*owner), None),
                PassGoal::Gather { amount, .. } => (*amount, None, None),
                PassGoal::Survive { until_frame, .. } => {
                    (seconds_of_frames(*until_frame), None, None)
                }
            };
            GoalDraft {
                kind: kind_of_pass(goal),
                pass: true,
                owner,
                label: pass_label(goal).clone(),
                amount,
                available,
                area: match goal {
                    PassGoal::Reach { area, .. } => Some(*area as usize),
                    _ => None,
                },
            }
        });
        let fail = authored.goals.fail.iter().map(|goal| {
            let (kind, amount, label) = match goal {
                FailGoal::LoseMoreThan { count, label, .. } => {
                    (GoalKind::LoseMoreThan, *count, label)
                }
                FailGoal::EnemyEnters { label, .. } => (GoalKind::EnemyEnters, 0, label),
                FailGoal::TimeRunsOut { frame, label } => {
                    (GoalKind::TimeRunsOut, seconds_of_frames(*frame), label)
                }
            };
            GoalDraft {
                kind,
                pass: false,
                owner: None,
                label: label.clone(),
                amount,
                available: None,
                area: match goal {
                    FailGoal::EnemyEnters { area, .. } => Some(*area as usize),
                    _ => None,
                },
            }
        });
        let goals: Vec<GoalDraft> = pass.chain(fail).collect();
        debug_assert_eq!(goals.len(), authored.goal_count());
        let moments = authored
            .play_moments()
            .iter()
            .map(|moment| MomentDraft {
                frame: moment.frame,
                window: moment.window,
                caption: moment.caption.clone(),
                marks: moment
                    .marks
                    .iter()
                    .map(|x| super::session::mark_panel(bw, x))
                    .collect(),
            })
            .collect();
        Some(DraftPanel {
            goals,
            vision: authored.vision,
            seed: authored.seed,
            vary_luck: authored.vary_luck,
            areas: authored.areas.clone(),
            moments,
            reference_frames: authored.reference.as_ref().map(|x| x.frames),
            position_changed: POSITION_CHANGED.load(Ordering::Relaxed),
            goals_changed: GOALS_CHANGED.load(Ordering::Relaxed),
            can_record: scenario::can_rebuild(),
            recording: super::session::recording_frames(bw),
            sides: authored
                .sides
                .iter()
                .map(|side| SidePanel {
                    player: side.player,
                    controlled_by: side.controlled_by,
                    recording_frames: side.recording.as_ref().map(|x| x.frames),
                    then: side.then,
                })
                .collect(),
            opponents_changed: authored
                .reference
                .as_ref()
                .is_some_and(|x| x.opponents_hash != authored.opponents_hash()),
            can_replay: super::practise::source().is_some(),
            recording_sides: super::session::recording_sides(),
        })
    }
}

fn kind_of_pass(goal: &PassGoal) -> GoalKind {
    match goal {
        PassGoal::Kill { .. } => GoalKind::Kill,
        PassGoal::Have { .. } => GoalKind::Have,
        PassGoal::Reach { .. } => GoalKind::Reach,
        PassGoal::Spot { .. } => GoalKind::Spot,
        PassGoal::Gather { .. } => GoalKind::Gather,
        PassGoal::Survive { .. } => GoalKind::Survive,
    }
}

fn pass_label(goal: &PassGoal) -> &Option<String> {
    match goal {
        PassGoal::Kill { label, .. }
        | PassGoal::Have { label, .. }
        | PassGoal::Reach { label, .. }
        | PassGoal::Spot { label, .. }
        | PassGoal::Gather { label, .. }
        | PassGoal::Survive { label, .. } => label,
    }
}

/// How many units of each kind each of `players` has on the map: by player, then kind, the kinds
/// with most first.
pub(super) unsafe fn roster(bw: &BwScr, players: &[u8]) -> Vec<(u8, u16, u32)> {
    let mut counts: Vec<(u8, u16, u32)> = Vec::new();
    unsafe {
        for unit in super::units_with_loaded(bw) {
            let player = unit.player();
            if !players.contains(&player)
                || is_dying_or_erased(unit)
                || unit.id().is_subunit()
                || unit.is_hallucination()
            {
                continue;
            }
            let id = unit.id().0;
            match counts.iter_mut().find(|x| x.0 == player && x.1 == id) {
                Some(entry) => entry.2 += 1,
                None => counts.push((player, id, 1)),
            }
        }
    }
    counts.sort_by_key(|&(player, id, count)| {
        (
            players.iter().position(|&x| x == player),
            std::cmp::Reverse(count),
            id,
        )
    });
    counts
}

#[cfg(test)]
mod test {
    use super::*;

    /// A map 128 tiles on a side.
    const MAP: (i32, i32) = (4096, 4096);

    fn sample() -> Scenario {
        let file = include_str!("../../../../common/sandbox/scenario-sample.json");
        serde_json::from_str(file).unwrap()
    }

    /// Slot 1 plays as game player 4, and the unit of index `i` has the tag 1000 + i.
    fn live(scenario: &Scenario) -> Authored {
        Authored::from_scenario(scenario, &[Some(0), Some(4)], |i| Some(1000 + i))
    }

    fn saved(authored: &Authored) -> Authored {
        authored.to_scenario(
            MAP,
            |player| [0, 4].iter().position(|&x| x == player).map(|x| x as u8),
            |tag| tag.checked_sub(1000),
        )
    }

    #[test]
    fn what_is_made_comes_back_as_it_was_saved() {
        let scenario = sample();
        let authored = live(&scenario);
        assert!(matches!(
            authored.goals.pass[0],
            PassGoal::Kill { owner: 4, .. }
        ));
        assert!(matches!(
            &authored.goals.pass[1],
            PassGoal::Kill { units, .. } if units == &[1003, 1004, 1005]
        ));
        let back = saved(&authored);
        assert_eq!(back.goals, scenario.goals);
        assert_eq!(back.moments, scenario.moments);
        assert_eq!(back.areas, scenario.areas);
        assert_eq!(back.reference, scenario.reference);
        assert_eq!(back.seed, scenario.seed);
    }

    #[test]
    fn a_goal_whose_units_are_all_gone_saves_as_none_and_a_ring_too() {
        let scenario = sample();
        let mut authored = live(&scenario);
        authored.drop_units(|tag| (1003..=1005).contains(&tag));
        let back = saved(&authored);
        assert_eq!(back.goals.pass.len(), scenario.goals.pass.len() - 1);
        let rings = back
            .moments
            .iter()
            .flat_map(|x| &x.marks)
            .filter(|x| matches!(x, MomentMark::Ring { .. }))
            .count();
        assert_eq!(rings, 0);
    }

    #[test]
    fn a_kill_goal_never_counts_the_local_player() {
        let mut authored = Authored::new(1);
        edit(
            &mut authored,
            Change::AddGoal(NewGoal::Kill {
                owner: 0,
                unit_type: None,
                count: 3,
                label: None,
            }),
            Some(0),
        );
        assert!(authored.goals.pass.is_empty());
    }

    #[test]
    fn time_goals_are_added_to_their_own_list_once() {
        let mut authored = Authored::new(1);
        for _ in 0..2 {
            edit(
                &mut authored,
                Change::AddGoal(NewGoal::Survive { seconds: 14 }),
                Some(0),
            );
            edit(
                &mut authored,
                Change::AddGoal(NewGoal::TimeRunsOut { seconds: 60 }),
                Some(0),
            );
        }
        assert_eq!(
            authored.goals.pass,
            [PassGoal::Survive {
                until_frame: 333,
                label: None
            }]
        );
        assert!(matches!(
            authored.goals.fail[..],
            [FailGoal::TimeRunsOut { frame: 1429, .. }]
        ));
        edit(
            &mut authored,
            Change::SetGoalAmount {
                goal: 1,
                amount: 30,
            },
            Some(0),
        );
        assert!(matches!(
            authored.goals.fail[..],
            [FailGoal::TimeRunsOut { frame: 714, .. }]
        ));
        edit(&mut authored, Change::RemoveGoal(0), Some(0));
        assert!(authored.goals.pass.is_empty());
        assert_eq!(authored.goals.fail.len(), 1);
    }

    #[test]
    fn every_kind_of_goal_can_be_added() {
        let mut authored = Authored::new(1);
        let area = ScenarioArea {
            name: "Ramp".into(),
            left: 0,
            top: 0,
            right: 64,
            bottom: 64,
        };
        edit(&mut authored, Change::AddArea(area), Some(0));
        for goal in [
            NewGoal::Have {
                unit_type: 7,
                count: 4,
                label: Some("SCV".into()),
            },
            NewGoal::Reach {
                area: 0,
                unit_type: None,
                count: 2,
                label: None,
            },
            NewGoal::Spot {
                owner: 1,
                unit_type: 0,
                label: None,
            },
            NewGoal::Gather {
                gas: true,
                amount: 200,
                label: Some("Gas".into()),
            },
            NewGoal::EnemyEnters {
                area: 0,
                label: Some("Ramp".into()),
            },
            // An area there is none of is no goal.
            NewGoal::Reach {
                area: 3,
                unit_type: None,
                count: 1,
                label: None,
            },
        ] {
            edit(&mut authored, Change::AddGoal(goal), Some(0));
        }
        assert!(matches!(
            authored.goals.pass[..],
            [
                PassGoal::Have {
                    unit_type: Some(7),
                    count: 4,
                    ..
                },
                PassGoal::Reach { area: 0, .. },
                PassGoal::Spot { owner: 1, .. },
                PassGoal::Gather {
                    resource: GatheredResource::Gas,
                    amount: 200,
                    ..
                },
            ]
        ));
        assert!(matches!(
            authored.goals.fail[..],
            [FailGoal::EnemyEnters { area: 0, .. }]
        ));
    }

    #[test]
    fn removing_an_area_takes_the_goals_that_use_it_and_renumbers_the_rest() {
        let mut authored = Authored::new(1);
        for name in ["", "Ramp", ""] {
            let area = ScenarioArea {
                name: name.into(),
                left: 100,
                top: 100,
                right: 0,
                bottom: 0,
            };
            edit(&mut authored, Change::AddArea(area), Some(0));
        }
        let names: Vec<_> = authored.areas.iter().map(|x| x.name.as_str()).collect();
        assert_eq!(names, ["Area 1", "Ramp", "Area 2"]);
        assert_eq!((authored.areas[0].left, authored.areas[0].right), (0, 100));
        for area in [0, 2] {
            edit(
                &mut authored,
                Change::AddGoal(NewGoal::EnemyEnters { area, label: None }),
                Some(0),
            );
        }
        edit(&mut authored, Change::RemoveArea(0), Some(0));
        assert_eq!(authored.areas.len(), 2);
        assert!(matches!(
            authored.goals.fail[..],
            [FailGoal::EnemyEnters { area: 1, .. }]
        ));
    }

    #[test]
    fn a_moment_keeps_to_what_a_scenario_holds() {
        let mut authored = Authored::new(1);
        for frame in [90, 30] {
            let moment = ScenarioMoment {
                frame,
                window: 48,
                caption: None,
                marks: Vec::new(),
            };
            edit(&mut authored, Change::AddMoment(moment), Some(0));
        }
        assert_eq!(authored.moments[0].frame, 30);
        let caption = format!("{}\n", "x".repeat(200));
        edit(
            &mut authored,
            Change::SetMomentCaption { moment: 0, caption },
            Some(0),
        );
        assert_eq!(authored.moments[0].caption.as_ref().unwrap().len(), 120);
        edit(
            &mut authored,
            Change::SetMomentWindow {
                moment: 0,
                frames: 0,
            },
            Some(0),
        );
        assert_eq!(authored.moments[0].window, 1);
        for mark in [
            MomentMark::Path {
                points: vec![Point { x: 1, y: 1 }],
            },
            MomentMark::Key { text: "  ".into() },
            MomentMark::Key { text: "A".into() },
        ] {
            edit(&mut authored, Change::AddMark { moment: 0, mark }, Some(0));
        }
        assert_eq!(
            authored.moments[0].marks,
            [MomentMark::Key { text: "A".into() }]
        );
        for _ in 0..2 {
            edit(
                &mut authored,
                Change::ToggleRing {
                    moment: 0,
                    unit: 1001,
                },
                Some(0),
            );
        }
        assert_eq!(authored.moments[0].marks.len(), 1);
        edit(
            &mut authored,
            Change::ToggleRing {
                moment: 0,
                unit: 1001,
            },
            Some(0),
        );
        assert_eq!(
            authored.moments[0].marks[1],
            MomentMark::Ring { units: vec![1001] }
        );
    }

    #[test]
    fn seconds_are_counted_at_the_fastest_speed() {
        assert_eq!(frames_of_seconds(1), 24);
        assert_eq!(frames_of_seconds(60), 1429);
        assert_eq!(seconds_of_frames(1429), 60);
    }

    #[test]
    fn content_finds_areas_and_leaves_out_what_names_none() {
        let mut authored = live(&sample());
        let content = authored.content();
        assert_eq!(content.goals.pass.len(), authored.goals.pass.len());
        authored.areas.clear();
        let content = authored.content();
        assert_eq!(content.goals.pass.len(), authored.goals.pass.len() - 1);
        assert_eq!(content.goals.fail.len(), authored.goals.fail.len() - 2);
    }

    #[test]
    fn a_label_keeps_to_one_short_line() {
        assert_eq!(one_line("a\tb\nc\u{7}"), "a b c");
        assert_eq!(truncate_utf16(&"x".repeat(40), MAX_LABEL).len(), MAX_LABEL);
    }

    /// The Zerg fixture, whose Terran side is recorded.
    fn recorded() -> Scenario {
        let file = include_str!("../../../../common/sandbox/round-trip-fixtures/zerg.json");
        serde_json::from_str(file).unwrap()
    }

    /// The sides as Save writes them, of 21 units and one area, slot 1 playing as game player 4
    /// and the unit of index `i` tagged 1000 + i.
    fn sides_saved(
        authored: &Authored,
        keep_held: bool,
    ) -> Vec<(u8, ControlledBy, Option<SideRecording>)> {
        authored.sides_for_save(
            |player| [0, 4].iter().position(|&x| x == player).map(|x| x as u8),
            |tag| tag.checked_sub(1000),
            (21, authored.areas.len()),
            keep_held,
        )
    }

    #[test]
    fn a_recording_comes_back_as_it_was_saved() {
        let scenario = recorded();
        let authored = live(&scenario);
        let side = &authored.sides[0];
        assert_eq!(side.player, 4);
        assert_eq!(side.controlled_by, ControlledBy::Recorded);
        assert_eq!(side.then, RecordingEnd::AttackMoveTo { area: 0 });
        let recording = side.recording.as_ref().unwrap();
        // The marine of index 16, tagged 801 where it was recorded.
        assert_eq!(recording.start, vec![(801, 1016)]);
        assert!(recording.commands.iter().all(|x| x.player == 4));
        // The Zergling the third command names is the person's, game player 0, and the marine
        // the first names is game player 4's.
        assert_eq!(recording.commands[2].units[0].1, 0);
        assert_eq!(recording.commands[0].units[0].1, 4);
        let saved = sides_saved(&authored, false);
        assert_eq!(
            saved,
            vec![(
                1,
                ControlledBy::Recorded,
                scenario.players[1].recording.clone()
            )]
        );
    }

    #[test]
    fn a_side_held_still_keeps_its_recording_until_saved() {
        let mut authored = live(&recorded());
        let kept = authored.sides[0].recording.clone();
        let hold = Change::SetControlledBy {
            player: 4,
            controlled_by: ControlledBy::HoldStill,
        };
        edit(&mut authored, hold, Some(0));
        assert_eq!(authored.sides[0].recording, kept);
        let saved = sides_saved(&authored, false);
        assert_eq!(saved, vec![(1, ControlledBy::HoldStill, None)]);
        // For the position to be rebuilt in the game, which keeps it for the builder.
        let rebuilt = sides_saved(&authored, true);
        assert_eq!(rebuilt[0].1, ControlledBy::HoldStill);
        assert!(rebuilt[0].2.is_some());
        let back = Change::SetControlledBy {
            player: 4,
            controlled_by: ControlledBy::Recorded,
        };
        edit(&mut authored, back, Some(0));
        assert_eq!(sides_saved(&authored, false)[0].1, ControlledBy::Recorded);
        assert!(authored.recorded_scripts().len() == 1);
    }

    #[test]
    fn a_side_recorded_with_nothing_holds_still_as_saved() {
        let mut authored = live(&sample());
        let record = Change::SetControlledBy {
            player: 4,
            controlled_by: ControlledBy::Recorded,
        };
        edit(&mut authored, record, Some(0));
        assert_eq!(authored.sides[0].controlled_by, ControlledBy::Recorded);
        assert!(authored.recorded_scripts().is_empty());
        let saved = sides_saved(&authored, false);
        assert_eq!(saved, vec![(1, ControlledBy::HoldStill, None)]);
        // The person's own side is never anybody else's.
        let person = Change::SetControlledBy {
            player: 0,
            controlled_by: ControlledBy::Recorded,
        };
        edit(&mut authored, person, Some(0));
        assert!(authored.sides.iter().all(|x| x.player != 0));
    }

    #[test]
    fn an_end_at_an_area_follows_the_areas() {
        let mut authored = live(&recorded());
        let at = |area| Change::SetRecordingEnd {
            player: 4,
            then: RecordingEnd::AttackMoveTo { area },
        };
        // No area 1 to attack-move to.
        edit(&mut authored, at(1), Some(0));
        assert_eq!(
            authored.sides[0].then,
            RecordingEnd::AttackMoveTo { area: 0 }
        );
        edit(
            &mut authored,
            Change::AddArea(ScenarioArea {
                name: "Second".into(),
                left: 0,
                top: 0,
                right: 64,
                bottom: 64,
            }),
            Some(0),
        );
        edit(&mut authored, at(1), Some(0));
        let script = &authored.recorded_scripts()[0];
        assert_eq!(
            script.side.map(|x| x.then),
            Some(Then::AttackMoveTo(0, 0, 64, 64))
        );
        // The area before it goes: it follows its area down the list.
        edit(&mut authored, Change::RemoveArea(0), Some(0));
        assert_eq!(
            authored.sides[0].then,
            RecordingEnd::AttackMoveTo { area: 0 }
        );
        // Its own area goes: the side stays.
        edit(&mut authored, Change::RemoveArea(0), Some(0));
        assert_eq!(authored.sides[0].then, RecordingEnd::Stay);
    }

    #[test]
    fn what_the_opponents_do_hashes_the_same_in_any_game() {
        let scenario = recorded();
        let here = live(&scenario);
        let elsewhere = Authored::from_scenario(&scenario, &[Some(2), Some(6)], |i| Some(50 + i));
        let hash = here.opponents_hash();
        assert!(hash.as_ref().is_some_and(|x| x.len() == 16));
        assert_eq!(hash, elsewhere.opponents_hash());
        let mut hunting = here.clone();
        hunting.sides[0].then = RecordingEnd::Hunt;
        assert_ne!(hunting.opponents_hash(), hash);
        let mut held = here.clone();
        held.sides[0].controlled_by = ControlledBy::HoldStill;
        assert_eq!(held.opponents_hash(), None);
        assert_eq!(live(&sample()).opponents_hash(), None);
    }
}
