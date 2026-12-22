//! What the builder makes of a scenario beyond its position: its goals, the areas they refer to,
//! its coaching moments, its reference run, its seed and what the person sees of the map, kept for
//! the whole game and written into the scenario by Save (see [`super::scenario`]).
//!
//! It starts as the scenario's the game was started from, or with none and a new seed. While the
//! game runs it names live things: a goal's owner is a game player id, and a unit a goal or a ring
//! names is the game's unique id for it ([`UnitTag`]), and a command of the reference run is the
//! game player id it runs as. Save turns those into a scenario player's index and the indexes the
//! units are saved at. A unit keeps its id through every position put back (see [`super::state`]),
//! so a goal names the same units on the setup, as the game runs from it and in every attempt. A
//! unit removed on the setup is dropped from every goal and ring naming it; one lost while the
//! world runs is dropped once the position it was lost in is made the setup, or left as it.
//!
//! A reference run plays back only on the position it was recorded from, which its start hash
//! names: one kept while the position changes is not dropped, but no longer matches it (see
//! [`super::session`]).
//!
//! Each computer player's side has who gives its units their orders ([`Side`]): nobody, the replay
//! the scenario was taken from, or the orders the author recorded for it. A recording names units
//! by the tags they had in the game it was recorded in, which a saved one keeps, so it holds the
//! tag each unit had as it started with the tag of the unit standing for it in this game, by which
//! Save writes it the tag of each unit saved (see [`super::playback`]). A side following simple
//! rules names the units of its groups, and the unit an order of theirs attacks, by tag like a goal
//! does (see [`super::rules`]).
//!
//! While one of a rules side's groups is open in the builder, an order given to that side's units
//! on the setup is kept as the group's order at the builder's order time rather than run (see
//! [`keep_as_timed_order`]).
//!
//! A scenario with goals can have levels: a headline number and the bars that place a passing
//! attempt's on a level (see [`crate::sandbox_levels`]). The author's last passing run in this game
//! ([`AuthorRun`]: a Try, or a take of the reference run that passed) is what the bars are spaced
//! from, at the level the author says it is at.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use base64::prelude::{BASE64_STANDARD, Engine as _};

use bw_dat::{Unit, UnitId};
use overlay_ui::sandbox::NewGoal;
use parking_lot::Mutex;

use super::coach::{self, Moment};
use super::judge::{self, GoalKind, Goals, Tally};
use super::playback::{NO_OWNER, Script, ScriptCommand, SideRules, Then};
use super::rules::{self, GroupOrder};
use super::scenario::UnitTag;
use super::{MapArea, control, is_dying_or_erased, mode, scenario};
use crate::bw::Bw;
use crate::bw_scr::BwScr;
use crate::sandbox_levels;
use crate::sandbox_scenario::{
    Chase, ControlledBy, FailGoal, GatheredResource, HeadlineMetric, LevelTier, LevelsSetBy,
    MomentMark, PassGoal, PlayerKind, Point, RecordedCommand, RecordingEnd, ReplayPlayerState,
    ReplayUnit, Retreat, RuleGroup, Rules, Scenario, ScenarioArea, ScenarioGoals, ScenarioLevels,
    ScenarioMoment, ScenarioOrder, ScenarioRun, SideRecording, TimedOrder, Vision,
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
/// The most groups a side's rules have, orders a group has, and UTF-16 code units its name holds.
const MAX_RULE_GROUPS: usize = 16;
const MAX_GROUP_ORDERS: usize = 64;
const MAX_GROUP_NAME: usize = 32;
/// The range a group's chase can have, in tiles, and the share of health its retreat can be set
/// below, in percent.
const MAX_CHASE: u8 = 32;
const MAX_RETREAT_BELOW: u8 = 99;
/// The latest frame a timed order, and the longest a group's repeat, can be.
const MAX_ORDER_FRAME: u32 = 0xffff;
/// The shortest a group's repeat can be: a second of game time.
const MIN_REPEAT: u32 = 24;
/// The game commands a group's hold and stop orders are given with.
const HOLD_POSITION_COMMAND: u8 = 0x2b;
const STOP_COMMAND: u8 = 0x1a;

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
    /// Kept while the scenario has no pass goal, which Save then leaves them out for.
    pub levels: Option<ScenarioLevels>,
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
    /// Its simple rules, in this game's terms: units by tag, and an attack order's target too.
    /// Kept while the side is controlled otherwise, as its recording is.
    pub rules: Option<Rules>,
}

/// How a side Save writes is controlled, with what it saves of its recording and rules, by the
/// scenario index of its player.
#[derive(Clone, Debug, PartialEq)]
pub struct SavedSide {
    pub index: u8,
    pub controlled_by: ControlledBy,
    pub recording: Option<SideRecording>,
    pub rules: Option<Rules>,
    /// For a side controlled by the replay: what its units do once the replay's commands run out,
    /// `None` when they hunt, which a scenario leaves out (so that saving a scenario taken from a
    /// replay without changing it writes what it was taken as, and its challenge stays the same).
    pub replay_end: Option<RecordingEnd>,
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
    /// Those of a scenario with a pass goal.
    pub levels: Option<ScenarioLevels>,
    pub moments: Vec<Moment>,
    /// The reference run, its commands' players game player ids.
    pub reference: Option<ScenarioRun>,
    /// The recorded orders of the sides controlled by them, as they are played back.
    pub recorded: Vec<Arc<Script>>,
    /// The game player ids of the sides controlled by the replay the scenario was taken from, with
    /// what each one's idle units do once the replay's commands run out.
    pub replayed: Vec<(u8, Then)>,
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
            levels: None,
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
                let rules = saved.rules.as_ref().map(|rules| rules_named(rules, &unit));
                let controlled_by = saved.controlled_by.unwrap_or_default();
                let then = match controlled_by {
                    // A replay side that runs out of the replay's commands fights on, as the
                    // player would have.
                    ControlledBy::Replay => saved.replay_end.unwrap_or(RecordingEnd::Hunt),
                    _ => saved.recording.as_ref().map(|x| x.then).unwrap_or_default(),
                };
                Some(Side {
                    player: id,
                    controlled_by,
                    then,
                    recording,
                    rules,
                })
            })
            .collect();
        Authored {
            seed: scenario.seed,
            vary_luck: scenario.vary_luck,
            vision: scenario.vision,
            areas: scenario.areas.clone(),
            goals: ScenarioGoals { pass, fail },
            levels: scenario.levels,
            moments,
            reference,
            sides,
        }
    }

    /// How each side Save writes is controlled, with the recording and rules it saves, by the
    /// scenario index of its player: `player_index` gives the scenario index of a game player and
    /// `unit_index` the index a unit (by its tag) is saved at, of `unit_count` units, and
    /// `area_count` areas are saved. A side set to be controlled otherwise saves no recording or
    /// rules, unless `keep_held` (for the position to be rebuilt in this game, where the builder
    /// keeps them); one set to be recorded but with none holds still. A recording's end naming an
    /// area that isn't saved is to stay. A group's units not saved are left out of it, and an order
    /// attacking a unit not saved is left out of its orders.
    pub fn sides_for_save(
        &self,
        player_index: impl Fn(u8) -> Option<u8>,
        unit_index: impl Fn(u32) -> Option<u32>,
        (unit_count, area_count): (usize, usize),
        keep_held: bool,
    ) -> Vec<SavedSide> {
        self.sides
            .iter()
            .filter_map(|side| {
                let index = player_index(side.player)?;
                let rules = match side.controlled_by {
                    ControlledBy::Rules => Some(
                        side.rules
                            .as_ref()
                            .map_or_else(Rules::default, |rules| rules_named(rules, &unit_index)),
                    ),
                    _ if keep_held => side
                        .rules
                        .as_ref()
                        .map(|rules| rules_named(rules, &unit_index)),
                    _ => None,
                };
                let recording = match side.controlled_by {
                    ControlledBy::Recorded => side.recording.as_ref(),
                    _ if keep_held => side.recording.as_ref(),
                    _ => None,
                };
                let then = match side.then {
                    RecordingEnd::AttackMoveTo { area } if area as usize >= area_count => {
                        RecordingEnd::Stay
                    }
                    then => then,
                };
                let replay_end = (side.controlled_by == ControlledBy::Replay
                    && then != RecordingEnd::Hunt)
                    .then_some(then);
                let Some(recording) = recording else {
                    let controlled_by = match side.controlled_by {
                        ControlledBy::Recorded => ControlledBy::HoldStill,
                        other => other,
                    };
                    return Some(SavedSide {
                        index,
                        controlled_by,
                        recording: None,
                        rules,
                        replay_end,
                    });
                };
                let mut unit_tags = vec![0; unit_count];
                for &(tag, stand_in) in &recording.start {
                    if let Some(slot) =
                        unit_index(stand_in).and_then(|x| unit_tags.get_mut(x as usize))
                    {
                        *slot = tag;
                    }
                }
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
                Some(SavedSide {
                    index,
                    controlled_by: side.controlled_by,
                    recording: Some(saved),
                    rules,
                    replay_end,
                })
            })
            .collect()
    }

    /// What the recorded sides are recorded doing and the sides following rules are to do, as 16
    /// hex digits, `None` with none: the same for the same orders, ends and rules, whatever game
    /// player ids or tags the units have in a game. A group's units count by their number, and the
    /// unit an order attacks by none of its own.
    pub fn opponents_hash(&self) -> Option<String> {
        let mut sides: Vec<u64> = self
            .sides
            .iter()
            .filter_map(|side| {
                let mut hash = Fnv::default();
                match side.controlled_by {
                    ControlledBy::Recorded => {
                        let recording = side.recording.as_ref()?;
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
                    }
                    ControlledBy::Rules => {
                        hash.add(&[3]);
                        let groups = side.rules.as_ref().map_or(&[][..], |x| &x.groups);
                        for group in groups {
                            hash_group(&mut hash, group);
                        }
                    }
                    ControlledBy::HoldStill | ControlledBy::Replay => return None,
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
                    rules: None,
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
                let then = self.then_of(side.then);
                Some(Arc::new(Script {
                    start: recording.start.clone(),
                    states: vec![(side.player, recording.state.clone())],
                    commands: recording.commands.clone(),
                    side: Some(SideRules {
                        player: side.player,
                        frames: recording.frames,
                        then,
                        hands_over: false,
                    }),
                }))
            })
            .collect()
    }

    /// What `end` has a side's idle units do, on the map of this game.
    fn then_of(&self, end: RecordingEnd) -> Then {
        match end {
            RecordingEnd::Stay => Then::Stay,
            RecordingEnd::Hunt => Then::Hunt,
            RecordingEnd::AttackMoveTo { area } => match self.areas.get(area as usize) {
                Some(area) => Then::AttackMoveTo(area.left, area.top, area.right, area.bottom),
                None => Then::Stay,
            },
        }
    }

    /// The rules of the sides following them, ready to be played on the map as it is now: an order
    /// attacking a unit not on it is left out.
    pub unsafe fn rule_sides(&self, bw: &BwScr) -> Vec<Arc<rules::Side>> {
        let place = |tag: u32| unsafe {
            let unit = UnitTag(tag).unit(bw)?;
            let position = unit.position();
            Some((position.x, position.y))
        };
        self.sides
            .iter()
            .filter(|x| x.controlled_by == ControlledBy::Rules)
            .map(|side| {
                let groups = side.rules.as_ref().map_or(&[][..], |x| &x.groups);
                Arc::new(rules::Side {
                    player: side.player,
                    groups: groups
                        .iter()
                        .map(|group| rules::Group {
                            units: group.units.clone(),
                            orders: group
                                .orders
                                .iter()
                                .filter_map(|x| Some((x.frame, group_order(x.order, place)?)))
                                .collect(),
                            fight_back: group.fight_back,
                            retreat: group.retreat.map(|x| (x.below, pixel(x.x), pixel(x.y))),
                            chase: group.chase.map(|x| i32::from(x.range) * 32),
                            repeat_every: group.repeat_every,
                        })
                        .collect(),
                })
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
        let pass: Vec<PassGoal> = self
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
        // Levels only place a pass, and only bars in order.
        let levels = self.levels.filter(|levels| {
            !pass.is_empty() && sandbox_levels::bars_ordered(levels.headline, &levels.bars)
        });
        Authored {
            seed: self.seed,
            vary_luck: self.vary_luck,
            vision: self.vision,
            areas,
            goals: ScenarioGoals { pass, fail },
            levels,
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
        let pass: Vec<(judge::PassGoal, Option<String>)> = self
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
        let levels = self.levels.filter(|levels| {
            !pass.is_empty() && sandbox_levels::bars_ordered(levels.headline, &levels.bars)
        });
        Content {
            seed: self.seed,
            vary_luck: self.vary_luck,
            vision: self.vision,
            goals: Goals { pass, fail },
            levels,
            moments: self.play_moments(),
            reference: self.reference.clone(),
            recorded: self.recorded_scripts(),
            replayed: self
                .sides
                .iter()
                .filter(|x| x.controlled_by == ControlledBy::Replay)
                .map(|x| (x.player, self.then_of(x.then)))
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
        // A group keeps its orders and reactions with no units left; an order attacking a unit
        // gone goes.
        for rules in self.sides.iter_mut().filter_map(|x| x.rules.as_mut()) {
            for group in &mut rules.groups {
                group.units.retain(|&x| !gone(x));
                group.orders.retain(
                    |x| !matches!(x.order, ScenarioOrder::AttackUnit { target } if gone(target)),
                );
            }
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
        for rules in self.sides.iter().filter_map(|x| x.rules.as_ref()) {
            for group in &rules.groups {
                units.extend_from_slice(&group.units);
                units.extend(group.orders.iter().filter_map(|x| match x.order {
                    ScenarioOrder::AttackUnit { target } => Some(target),
                    _ => None,
                }));
            }
        }
        units
    }

    /// The group at `group` of the game player's side, if its side has rules and it is one of them.
    pub fn group(&self, (player, group): GroupAt) -> Option<&RuleGroup> {
        self.sides
            .iter()
            .find(|x| x.player == player)?
            .rules
            .as_ref()?
            .groups
            .get(group)
    }

    fn group_mut(&mut self, (player, group): (u8, usize)) -> Option<&mut RuleGroup> {
        self.sides
            .iter_mut()
            .find(|x| x.player == player)?
            .rules
            .as_mut()?
            .groups
            .get_mut(group)
    }

    /// Takes `units` out of every group of the game player `player`'s side.
    fn ungroup(&mut self, player: u8, units: &[u32]) {
        let side = self.side_mut(player);
        for group in side.rules.iter_mut().flat_map(|x| x.groups.iter_mut()) {
            group.units.retain(|x| !units.contains(x));
        }
    }
}

/// `rules` with each unit it names by `unit`'s answer for it: a group's units with none left out,
/// once each, and an order attacking a unit with none left out of the group's orders.
fn rules_named(rules: &Rules, unit: impl Fn(u32) -> Option<u32>) -> Rules {
    Rules {
        groups: rules
            .groups
            .iter()
            .map(|group| {
                let mut units: Vec<u32> = Vec::new();
                for named in group.units.iter().filter_map(|&x| unit(x)) {
                    if !units.contains(&named) {
                        units.push(named);
                    }
                }
                RuleGroup {
                    units,
                    orders: group
                        .orders
                        .iter()
                        .filter_map(|x| {
                            let order = match x.order {
                                ScenarioOrder::AttackUnit { target } => ScenarioOrder::AttackUnit {
                                    target: unit(target)?,
                                },
                                order => order,
                            };
                            Some(TimedOrder {
                                frame: x.frame,
                                order,
                            })
                        })
                        .collect(),
                    ..group.clone()
                }
            })
            .collect(),
    }
}

/// Adds what `group` is to do to `hash`, the same in any game: its units by their number, the
/// unit an order attacks by none of its own.
fn hash_group(hash: &mut Fnv, group: &RuleGroup) {
    hash.add(&(group.units.len() as u32).to_le_bytes());
    hash.add(&(group.orders.len() as u32).to_le_bytes());
    for order in &group.orders {
        hash.add(&order.frame.to_le_bytes());
        let (kind, points): (u8, &[i32]) = match &order.order {
            ScenarioOrder::None => (0, &[]),
            ScenarioOrder::Move { x, y } => (1, &[*x, *y]),
            ScenarioOrder::AttackMove { x, y } => (2, &[*x, *y]),
            ScenarioOrder::Patrol { x, y, .. } => (3, &[*x, *y]),
            ScenarioOrder::Hold => (4, &[]),
            ScenarioOrder::AttackUnit { .. } => (5, &[]),
            ScenarioOrder::Gather { x, y } => (6, &[*x, *y]),
        };
        hash.add(&[kind]);
        for point in points {
            hash.add(&point.to_le_bytes());
        }
    }
    hash.add(&[u8::from(group.fight_back)]);
    match group.retreat {
        Some(retreat) => {
            hash.add(&[1, retreat.below]);
            hash.add(&retreat.x.to_le_bytes());
            hash.add(&retreat.y.to_le_bytes());
        }
        None => hash.add(&[0]),
    }
    match group.chase {
        Some(chase) => hash.add(&[1, chase.range]),
        None => hash.add(&[0]),
    }
    match group.repeat_every {
        Some(every) => {
            hash.add(&[1]);
            hash.add(&every.to_le_bytes());
        }
        None => hash.add(&[0]),
    }
}

/// `order`, a group's, as the rules play it: `place` gives where the unit an attack names stands,
/// and an attack at a unit it finds none for is `None`.
fn group_order(
    order: ScenarioOrder,
    place: impl Fn(u32) -> Option<(i16, i16)>,
) -> Option<GroupOrder> {
    Some(match order {
        ScenarioOrder::None => GroupOrder::Stop,
        ScenarioOrder::Move { x, y } => GroupOrder::Move(pixel(x), pixel(y)),
        ScenarioOrder::AttackMove { x, y } => GroupOrder::AttackMove(pixel(x), pixel(y)),
        ScenarioOrder::Patrol { x, y, .. } => GroupOrder::Patrol(pixel(x), pixel(y)),
        ScenarioOrder::Hold => GroupOrder::Hold,
        ScenarioOrder::AttackUnit { target } => {
            let (x, y) = place(target)?;
            GroupOrder::Attack(target, x, y)
        }
        ScenarioOrder::Gather { x, y } => GroupOrder::Gather(pixel(x), pixel(y)),
    })
}

/// A map pixel as a command holds it.
fn pixel(value: i32) -> i16 {
    value.clamp(0, i32::from(i16::MAX)) as i16
}

/// The name a new group is given: the first of "Group 1", "Group 2"... the side's groups don't
/// have.
fn default_group_name(groups: &[RuleGroup]) -> String {
    (1..)
        .map(|n| format!("Group {n}"))
        .find(|name| groups.iter().all(|x| &x.name != name))
        .unwrap_or_default()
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
    /// Makes a group of the game player `player`'s side of `units` of its own, taken out of the
    /// side's other groups, and opens it. The side follows simple rules from then on.
    NewGroup {
        player: u8,
        units: Units,
    },
    /// Adds the side's `units` to a group, taking them out of its other groups.
    AddToGroup {
        group: GroupAt,
        units: Units,
    },
    RemoveFromGroup {
        group: GroupAt,
        units: Units,
    },
    /// Renames a group: empty text keeps its name.
    RenameGroup {
        group: GroupAt,
        name: String,
    },
    RemoveGroup(GroupAt),
    SetFightBack {
        group: GroupAt,
        on: bool,
    },
    /// Sets the share of health, in percent, below which a group's units retreat, `None` for them
    /// not to, and where to: where they retreated to before if `at` is `None`.
    SetRetreat {
        group: GroupAt,
        below: Option<u8>,
        at: Option<(i32, i32)>,
    },
    /// Sets the range of a group's chase, in tiles, `None` for it not to chase.
    SetChase {
        group: GroupAt,
        range: Option<u8>,
    },
    /// Sets every how many frames a group's orders start over, `None` for them not to: never as
    /// soon as one of its orders' frames.
    SetRepeat {
        group: GroupAt,
        every: Option<u32>,
    },
    /// Opens a group for its orders to be given and looked over, or closes the one open.
    OpenGroup(Option<GroupAt>),
    /// Sets the frame of a run an order given to the open group is kept at.
    SetOrderCursor(u32),
    /// Selects one of the open group's orders, by index.
    SelectOrder(Option<usize>),
    /// Gives a group `order` at its frame, in this game's terms, in place of one it has at that
    /// frame, and selects it.
    AddOrder {
        group: GroupAt,
        order: TimedOrder,
    },
    SetOrderFrame {
        group: GroupAt,
        order: usize,
        frame: u32,
    },
    /// Makes one of a group's orders another kind: a move, attack-move or patrol another of them,
    /// to the same point, and a hold a stop or a stop a hold.
    SetOrderKind {
        group: GroupAt,
        order: usize,
        kind: OrderKind,
    },
    RemoveOrder {
        group: GroupAt,
        order: usize,
    },
    Levels(LevelChange),
}

/// A change to the scenario's levels.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum LevelChange {
    /// Measures a passing attempt by this headline number, its bars spaced from the author's run
    /// in it (or from a nominal one while there is none), or by none for the scenario to have no
    /// levels.
    SetHeadline(Option<HeadlineMetric>),
    /// Says the author's run is at this level, spacing the bars from it there.
    SetRunTier(LevelTier),
    /// Spaces the bars from the author's run again, at the level they said it is at.
    SetFromRun,
    /// Steps the bar at this index (0 for Silver) by `delta` of its units, keeping the bars in
    /// order.
    StepBar { index: usize, delta: i32 },
}

/// Where the author's run the bars are spaced from came from.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum RunSource {
    /// The reference run, recorded or watched to its end, passing.
    Reference,
    /// A Try of the author's that passed.
    Try,
    /// The run the saved bars were spaced from, known only by its headline value.
    Saved,
}

/// A passing run of the author's in this game, which the bars can be spaced from in any headline
/// number.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct AuthorRun {
    pub tally: Tally,
    pub source: RunSource,
}

/// The author's run the bars are spaced from, and the level they say it is at.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct LevelsEditing {
    pub run: Option<AuthorRun>,
    pub tier: LevelTier,
}

impl Default for LevelsEditing {
    fn default() -> LevelsEditing {
        LevelsEditing {
            run: None,
            tier: LevelTier::Diamond,
        }
    }
}

static LEVELS: Mutex<LevelsEditing> = Mutex::new(LevelsEditing {
    run: None,
    tier: LevelTier::Diamond,
});

/// Notes a passing run of the author's: a Try's is the run the bars are spaced from from then on,
/// and the reference run's until there is a Try's.
pub(super) fn note_author_run(run: AuthorRun) {
    let mut levels = LEVELS.lock();
    let kept = kept_run(levels.run, run);
    if kept != levels.run {
        info!("Sandbox authoring: the author's run: {run:?}");
        levels.run = kept;
    }
}

/// The author's run to space bars from once `run` has passed, `current` the one before it.
fn kept_run(current: Option<AuthorRun>, run: AuthorRun) -> Option<AuthorRun> {
    match run.source == RunSource::Try || current.is_none_or(|x| x.source != RunSource::Try) {
        true => Some(run),
        false => current,
    }
}

/// The headline value in `metric` of the run the bars are spaced from: the author's run in this
/// game, or else the one saved bars in `metric` were spaced from.
fn run_value(
    metric: HeadlineMetric,
    run: Option<AuthorRun>,
    levels: Option<&ScenarioLevels>,
) -> Option<(u32, RunSource)> {
    match run {
        Some(run) => Some((run.tally.headline(metric, 0), run.source)),
        None => levels
            .filter(|x| x.headline == metric)
            .and_then(|x| x.run)
            .map(|value| (value, RunSource::Saved)),
    }
}

/// Carries out a change to `authored`'s levels, with `editing` the author's run and the level they
/// said it is at.
fn edit_levels(authored: &mut Authored, change: LevelChange, editing: &mut LevelsEditing) {
    let spaced = |metric: HeadlineMetric, levels: Option<&ScenarioLevels>, tier: LevelTier| {
        let run = run_value(metric, editing.run, levels).map(|x| x.0);
        let value = run.unwrap_or_else(|| sandbox_levels::nominal_value(metric));
        ScenarioLevels {
            headline: metric,
            bars: sandbox_levels::spaced_bars(metric, value, tier),
            set_by: LevelsSetBy::Author,
            run,
        }
    };
    match change {
        LevelChange::SetHeadline(None) => authored.levels = None,
        LevelChange::SetHeadline(Some(metric)) => {
            if authored.levels.is_none_or(|x| x.headline != metric) {
                authored.levels = Some(spaced(metric, None, editing.tier));
            }
        }
        LevelChange::SetRunTier(tier) => {
            editing.tier = tier;
            if let Some(levels) = authored.levels {
                let metric = levels.headline;
                if run_value(metric, editing.run, Some(&levels)).is_some() {
                    authored.levels = Some(spaced(metric, Some(&levels), tier));
                }
            }
        }
        LevelChange::SetFromRun => {
            if let Some(levels) = authored.levels {
                let metric = levels.headline;
                if run_value(metric, editing.run, Some(&levels)).is_some() {
                    authored.levels = Some(spaced(metric, Some(&levels), editing.tier));
                }
            }
        }
        LevelChange::StepBar { index, delta } => {
            if let Some(levels) = authored.levels.as_mut() {
                levels.bars = sandbox_levels::step_bar(levels.headline, &levels.bars, index, delta);
            }
        }
    }
}

/// The levels, the headline value of the author's run the bars are spaced from and where it came
/// from, and the level they say it is at.
#[cfg(debug_assertions)]
pub(super) type LevelsNote = (Option<ScenarioLevels>, Option<(u32, RunSource)>, LevelTier);

/// The levels made of the scenario, while a game makes one.
#[cfg(debug_assertions)]
pub(super) fn levels_note() -> Option<LevelsNote> {
    let authored = AUTHORED.lock();
    let authored = authored.as_ref()?;
    let editing = *LEVELS.lock();
    let run = authored
        .levels
        .and_then(|x| run_value(x.headline, editing.run, Some(&x)));
    Some((authored.levels, run, editing.tier))
}

/// The level the author said their run is at, as a game opened on `authored` reads it: where the
/// run its bars were spaced from places on them, Diamond if there is none.
fn saved_run_tier(authored: &Authored) -> LevelTier {
    authored
        .levels
        .and_then(|x| {
            let run = x.run?;
            Some(sandbox_levels::level_of(x.headline, &x.bars, run).tier)
        })
        .unwrap_or(LevelTier::Diamond)
}

/// A group of a side's rules: the side's game player id and the group's index.
pub type GroupAt = (u8, usize);

/// The units a change names.
#[derive(Clone, Debug, PartialEq)]
pub enum Units {
    /// The units selected, of the side's player.
    Selection,
    Tags(Vec<u32>),
}

/// A kind of order a group's order can be made.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum OrderKind {
    Move,
    AttackMove,
    Patrol,
    Hold,
    Stop,
}

/// The group being edited in the builder, the frame an order given to it is kept at, and the
/// order of it selected.
#[derive(Copy, Clone, Debug, Default, PartialEq, Eq)]
pub struct Editing {
    pub group: Option<GroupAt>,
    pub cursor: u32,
    pub order: Option<usize>,
}

static EDITING: Mutex<Editing> = Mutex::new(Editing {
    group: None,
    cursor: 0,
    order: None,
});

static AUTHORED: Mutex<Option<Authored>> = Mutex::new(None);

/// Whether the setup, or the goals, changed since the reference run was recorded or read:
/// the run may then no longer play back, or no longer meet the goals.
static POSITION_CHANGED: AtomicBool = AtomicBool::new(false);
static GOALS_CHANGED: AtomicBool = AtomicBool::new(false);

/// Forgets what the builder made in the game before.
pub(super) fn reset_for_game_init() {
    *AUTHORED.lock() = None;
    *EDITING.lock() = Editing::default();
    *LEVELS.lock() = LevelsEditing::default();
    LOST_WHILE_RUNNING.lock().clear();
    SETUP_ROSTER.lock().clear();
    POSITION_CHANGED.store(false, Ordering::Relaxed);
    GOALS_CHANGED.store(false, Ordering::Relaxed);
}

/// Notes that the setup changed, which a reference run recorded before may no longer play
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
    LEVELS.lock().tier = saved_run_tier(&authored);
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
    *EDITING.lock() = Editing::default();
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
) -> Vec<SavedSide> {
    AUTHORED.lock().as_ref().map_or_else(Vec::new, |x| {
        x.sides_for_save(player_index, unit_index, counts, keep_held)
    })
}

/// Whether `change` is to a side's simple rules, whose groups name units where they stand on the
/// setup.
fn changes_groups(change: &Change) -> bool {
    matches!(
        change,
        Change::NewGroup { .. }
            | Change::AddToGroup { .. }
            | Change::RemoveFromGroup { .. }
            | Change::RemoveGroup(_)
            | Change::RenameGroup { .. }
            | Change::OpenGroup(_)
            | Change::SetOrderCursor(_)
            | Change::SelectOrder(_)
            | Change::AddOrder { .. }
            | Change::SetOrderKind { .. }
            | Change::SetOrderFrame { .. }
            | Change::RemoveOrder { .. }
            | Change::SetFightBack { .. }
            | Change::SetRetreat { .. }
            | Change::SetChase { .. }
            | Change::SetRepeat { .. }
    )
}

/// Carries out `change`. What is made changes on the setup and as the game runs from it, but for
/// the groups of simple rules, which change only on the setup, and the moments of the reference run
/// while it is looked over.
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
    let allowed = match mode::mode() {
        mode::Mode::Setup => true,
        mode::Mode::Run => {
            !super::session::is_recording() && (mode::changes_setup() || !changes_groups(&change))
        }
        _ => moment_change && previewing,
    };
    if !allowed {
        debug!("Sandbox authoring: {change:?}: not in {:?}", mode::mode());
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
        Change::NewGroup { player, units } => Change::NewGroup {
            player,
            units: unsafe { units_of(bw, player, units) },
        },
        Change::AddToGroup { group, units } => Change::AddToGroup {
            group,
            units: unsafe { units_of(bw, group.0, units) },
        },
        Change::RemoveFromGroup { group, units } => Change::RemoveFromGroup {
            group,
            units: unsafe { units_of(bw, group.0, units) },
        },
        // A retreat turned on with nowhere to go yet goes to where the group's units stand.
        Change::SetRetreat {
            group,
            below: Some(below),
            at: None,
        } => {
            let point = {
                let authored = AUTHORED.lock();
                let group_units = authored
                    .as_ref()
                    .and_then(|x| x.group(group))
                    .filter(|x| x.retreat.is_none())
                    .map(|x| x.units.clone());
                group_units.and_then(|units| unsafe { centre(bw, &units) })
            };
            Change::SetRetreat {
                group,
                below: Some(below),
                at: point,
            }
        }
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
        edit_with(authored, change, person, &mut EDITING.lock());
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

/// The tags of `units`, those of the game player `player`'s units the person has selected for
/// [`Units::Selection`].
unsafe fn units_of(bw: &BwScr, player: u8, units: Units) -> Units {
    match units {
        Units::Selection => unsafe {
            Units::Tags(
                bw.client_selection()
                    .into_iter()
                    .flatten()
                    .filter(|unit| unit.player() == player && !is_dying_or_erased(*unit))
                    .filter_map(|unit| Some(UnitTag::of(bw, unit)?.0))
                    .collect(),
            )
        },
        tags => tags,
    }
}

/// Where the units tagged `units` that are on the map stand in the middle of, if any is.
unsafe fn centre(bw: &BwScr, units: &[u32]) -> Option<(i32, i32)> {
    let points: Vec<(i32, i32)> = units
        .iter()
        .filter_map(|&x| unsafe { UnitTag(x).unit(bw) })
        .map(|unit| {
            let position = unit.position();
            (i32::from(position.x), i32::from(position.y))
        })
        .collect();
    let count = points.len() as i32;
    (count > 0).then(|| {
        let sum = points
            .iter()
            .fold((0, 0), |acc, x| (acc.0 + x.0, acc.1 + x.1));
        (sum.0 / count, sum.1 / count)
    })
}

/// Keeps `command`, given on the setup as the game player `player`, as the order of the group open
/// in the builder at its order time, when `player` is that group's side and the command one a group
/// can be given: a right click, a move, attack, attack-move or patrol, a gather, a hold or a stop.
/// Returns whether it kept it; the command is then not run. Other commands, selections among
/// them, run as they always do.
pub(super) unsafe fn keep_as_timed_order(bw: &BwScr, player: u8, command: &[u8]) -> bool {
    let editing = *EDITING.lock();
    let Some(group) = editing.group.filter(|x| x.0 == player) else {
        return false;
    };
    let units = {
        let authored = AUTHORED.lock();
        let Some(authored) = authored.as_ref() else {
            return false;
        };
        let rules_side = authored
            .sides
            .iter()
            .any(|x| x.player == player && x.controlled_by == ControlledBy::Rules);
        match authored.group(group) {
            Some(x) if rules_side => x.units.clone(),
            _ => return false,
        }
    };
    let Some(order) = (unsafe { group_order_of(bw, player, &units, command) }) else {
        return false;
    };
    let order = TimedOrder {
        frame: editing.cursor,
        order,
    };
    debug!("Sandbox authoring: order {command:x?} kept for group {group:?} as {order:?}");
    unsafe { apply(bw, Change::AddOrder { group, order }) };
    true
}

/// The order a group of the game player `player`'s units tagged `units` is given by `command`, if
/// it is one a group can be given.
unsafe fn group_order_of(
    bw: &BwScr,
    player: u8,
    units: &[u32],
    command: &[u8],
) -> Option<ScenarioOrder> {
    use crate::bw::commands::id;
    unsafe {
        let first = *command.first()?;
        if first == HOLD_POSITION_COMMAND {
            return Some(ScenarioOrder::Hold);
        }
        if first == STOP_COMMAND {
            return Some(ScenarioOrder::None);
        }
        let (order_at, tag) = match first {
            id::RIGHT_CLICK | id::RIGHT_CLICK_EXTENDED => {
                (None, super::playback::target_of(command))
            }
            id::TARGETED_ORDER => (Some(9), super::playback::target_of(command)),
            id::TARGETED_ORDER_EXTENDED => (Some(11), super::playback::target_of(command)),
            _ => return None,
        };
        let x = i32::from(i16::from_le_bytes([*command.get(1)?, *command.get(2)?]));
        let y = i32::from(i16::from_le_bytes([*command.get(3)?, *command.get(4)?]));
        let target = tag
            .and_then(|tag| UnitTag(tag).unit(bw))
            .filter(|unit| !is_dying_or_erased(*unit));
        let resource = target.filter(|unit| {
            let id = unit.id();
            (id.is_resource_container() && id != bw_dat::unit::VESPENE_GEYSER)
                || [
                    bw_dat::unit::REFINERY,
                    bw_dat::unit::EXTRACTOR,
                    bw_dat::unit::ASSIMILATOR,
                ]
                .contains(&id)
        });
        let target_place = target.map(|unit| {
            let position = unit.position();
            (i32::from(position.x), i32::from(position.y))
        });
        let game = bw_dat::Game::from_ptr(bw.game());
        let enemy = target.filter(|unit| unit.player() < 8 && !game.allied(player, unit.player()));
        let tag_of = |unit: Unit| UnitTag::of(bw, unit).map(|x| x.0);
        let order = match order_at {
            None => match (resource, enemy, target_place) {
                (Some(resource), _, _) => {
                    let position = resource.position();
                    ScenarioOrder::Gather {
                        x: i32::from(position.x),
                        y: i32::from(position.y),
                    }
                }
                (None, Some(enemy), _) => ScenarioOrder::AttackUnit {
                    target: tag_of(enemy)?,
                },
                (None, None, Some((x, y))) => ScenarioOrder::Move { x, y },
                (None, None, None) => ScenarioOrder::Move { x, y },
            },
            Some(at) => {
                let order = bw_dat::OrderId(*command.get(at)?);
                let (x, y) = target_place.unwrap_or((x, y));
                match order {
                    bw_dat::order::MOVE => ScenarioOrder::Move { x, y },
                    bw_dat::order::PATROL => {
                        let (return_x, return_y) = centre(bw, units).unwrap_or((x, y));
                        ScenarioOrder::Patrol {
                            x,
                            y,
                            return_x,
                            return_y,
                        }
                    }
                    bw_dat::order::ATTACK
                    | bw_dat::order::ATTACK_UNIT
                    | bw_dat::order::ATTACK_MOVE => match target {
                        Some(unit) => ScenarioOrder::AttackUnit {
                            target: tag_of(unit)?,
                        },
                        None => ScenarioOrder::AttackMove { x, y },
                    },
                    order if is_harvest(order) => {
                        let resource = resource?.position();
                        ScenarioOrder::Gather {
                            x: i32::from(resource.x),
                            y: i32::from(resource.y),
                        }
                    }
                    _ => return None,
                }
            }
        };
        Some(order)
    }
}

/// Whether `order` sends a worker to gather.
fn is_harvest(order: bw_dat::OrderId) -> bool {
    use bw_dat::order;
    [
        order::HARVEST,
        order::HARVEST_OBSCURED,
        order::HARVEST_GAS_MOVE,
        order::HARVEST_MINERALS_MOVE,
    ]
    .contains(&order)
}

/// Carries out `change` on `authored`, `person` being the local player, with no group open.
#[cfg(test)]
fn edit(authored: &mut Authored, change: Change, person: Option<u8>) {
    edit_with(authored, change, person, &mut Editing::default());
}

/// Carries out `change` on `authored` and `editing`, the builder's group open and order cursor,
/// `person` being the local player.
fn edit_with(authored: &mut Authored, change: Change, person: Option<u8>, editing: &mut Editing) {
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
                let side = authored.side_mut(player);
                side.controlled_by = controlled_by;
                if controlled_by == ControlledBy::Rules {
                    side.rules.get_or_insert_with(Rules::default);
                }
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
        Change::NewGroup { player, units } => {
            if Some(player) == person || player >= 8 {
                return;
            }
            let units = match units {
                Units::Tags(x) => x,
                Units::Selection => Vec::new(),
            };
            authored.ungroup(player, &units);
            let side = authored.side_mut(player);
            side.controlled_by = ControlledBy::Rules;
            let rules = side.rules.get_or_insert_with(Rules::default);
            if rules.groups.len() >= MAX_RULE_GROUPS {
                return;
            }
            let name = default_group_name(&rules.groups);
            rules.groups.push(RuleGroup {
                name,
                units,
                orders: Vec::new(),
                fight_back: true,
                retreat: None,
                chase: None,
                repeat_every: None,
            });
            *editing = Editing {
                group: Some((player, rules.groups.len() - 1)),
                cursor: editing.cursor,
                order: None,
            };
        }
        Change::AddToGroup { group, units } => {
            let Units::Tags(units) = units else {
                return;
            };
            if authored.group(group).is_none() {
                return;
            }
            authored.ungroup(group.0, &units);
            if let Some(found) = authored.group_mut(group) {
                found.units.extend(units);
            }
        }
        Change::RemoveFromGroup { group, units } => {
            if let (Some(found), Units::Tags(units)) = (authored.group_mut(group), units) {
                found.units.retain(|x| !units.contains(x));
            }
        }
        Change::RenameGroup { group, name } => {
            let name = truncate_utf16(one_line(&name).trim(), MAX_GROUP_NAME);
            if let Some(found) = authored.group_mut(group)
                && !name.is_empty()
            {
                found.name = name;
            }
        }
        Change::RemoveGroup(group) => {
            let rules = authored
                .sides
                .iter_mut()
                .find(|x| x.player == group.0)
                .and_then(|x| x.rules.as_mut());
            if let Some(rules) = rules
                && group.1 < rules.groups.len()
            {
                rules.groups.remove(group.1);
                editing.group = match editing.group {
                    Some(open) if open == group => None,
                    Some((player, index)) if player == group.0 && index > group.1 => {
                        Some((player, index - 1))
                    }
                    open => open,
                };
                if editing.group.is_none() {
                    editing.order = None;
                }
            }
        }
        Change::SetFightBack { group, on } => {
            if let Some(found) = authored.group_mut(group) {
                found.fight_back = on;
            }
        }
        Change::SetRetreat { group, below, at } => {
            let Some(found) = authored.group_mut(group) else {
                return;
            };
            found.retreat = match below {
                None => None,
                Some(below) => {
                    let below = below.clamp(1, MAX_RETREAT_BELOW);
                    let point = at.or(found.retreat.map(|x| (x.x, x.y)));
                    match point {
                        Some((x, y)) => Some(Retreat {
                            below,
                            x: x.max(0),
                            y: y.max(0),
                        }),
                        None => return,
                    }
                }
            };
        }
        Change::SetChase { group, range } => {
            if let Some(found) = authored.group_mut(group) {
                found.chase = range.map(|x| Chase {
                    range: x.clamp(1, MAX_CHASE),
                });
            }
        }
        Change::SetRepeat { group, every } => {
            if let Some(found) = authored.group_mut(group) {
                let last = found.orders.iter().map(|x| x.frame).max();
                found.repeat_every = every.map(|every| {
                    every
                        .max(MIN_REPEAT)
                        .max(last.map_or(0, |x| x + 1))
                        .min(MAX_ORDER_FRAME)
                });
            }
        }
        Change::OpenGroup(group) => {
            let group = group.filter(|&x| authored.group(x).is_some());
            if editing.group != group {
                editing.order = None;
            }
            editing.group = group;
        }
        Change::SetOrderCursor(frame) => editing.cursor = frame.min(MAX_ORDER_FRAME),
        Change::SelectOrder(order) => {
            let count = editing
                .group
                .and_then(|x| authored.group(x))
                .map_or(0, |x| x.orders.len());
            editing.order = order.filter(|&x| x < count);
        }
        Change::AddOrder { group, order } => {
            let Some(found) = authored.group_mut(group) else {
                return;
            };
            if order.frame > MAX_ORDER_FRAME
                || found.repeat_every.is_some_and(|every| order.frame >= every)
            {
                return;
            }
            let index = match found.orders.iter().position(|x| x.frame == order.frame) {
                Some(index) => {
                    found.orders[index] = order;
                    index
                }
                None if found.orders.len() < MAX_GROUP_ORDERS => {
                    let index = found.orders.partition_point(|x| x.frame <= order.frame);
                    found.orders.insert(index, order);
                    index
                }
                None => return,
            };
            if editing.group == Some(group) {
                editing.order = Some(index);
            }
        }
        Change::SetOrderFrame {
            group,
            order,
            frame,
        } => {
            let Some(found) = authored.group_mut(group) else {
                return;
            };
            let limit = found
                .repeat_every
                .map_or(MAX_ORDER_FRAME, |every| every.saturating_sub(1));
            if order >= found.orders.len() {
                return;
            }
            let mut moved = found.orders.remove(order);
            moved.frame = frame.min(limit);
            // One at the frame it moves to gives way to it.
            found.orders.retain(|x| x.frame != moved.frame);
            let index = found.orders.partition_point(|x| x.frame <= moved.frame);
            found.orders.insert(index, moved);
            if editing.group == Some(group) {
                editing.order = Some(index);
            }
        }
        Change::SetOrderKind { group, order, kind } => {
            let Some(found) = authored
                .group_mut(group)
                .and_then(|x| x.orders.get_mut(order))
            else {
                return;
            };
            let point = match found.order {
                ScenarioOrder::Move { x, y }
                | ScenarioOrder::AttackMove { x, y }
                | ScenarioOrder::Patrol { x, y, .. } => Some((x, y)),
                _ => None,
            };
            let held = matches!(found.order, ScenarioOrder::Hold | ScenarioOrder::None);
            found.order = match (kind, point) {
                (OrderKind::Move, Some((x, y))) => ScenarioOrder::Move { x, y },
                (OrderKind::AttackMove, Some((x, y))) => ScenarioOrder::AttackMove { x, y },
                (OrderKind::Patrol, Some((x, y))) => match found.order {
                    ScenarioOrder::Patrol { .. } => found.order,
                    // Where a patrol turns back is where the units stand as it is given; the point
                    // a scenario keeps for it is the one it goes to.
                    _ => ScenarioOrder::Patrol {
                        x,
                        y,
                        return_x: x,
                        return_y: y,
                    },
                },
                (OrderKind::Hold, _) if held => ScenarioOrder::Hold,
                (OrderKind::Stop, _) if held => ScenarioOrder::None,
                _ => return,
            };
        }
        Change::RemoveOrder { group, order } => {
            if let Some(found) = authored.group_mut(group)
                && order < found.orders.len()
            {
                found.orders.remove(order);
                if editing.group == Some(group) {
                    editing.order = match editing.order {
                        Some(x) if x == order => None,
                        Some(x) if x > order => Some(x - 1),
                        x => x,
                    };
                }
            }
        }
        Change::Levels(change) => edit_levels(authored, change, &mut LEVELS.lock()),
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

/// The units named by a goal or a ring that were lost since the game ran from the setup: dropped if
/// the moment they were lost by becomes the setup, forgotten if the setup is put back.
static LOST_WHILE_RUNNING: Mutex<Vec<u32>> = Mutex::new(Vec::new());

/// Follows the units goals and rings name: on the setup, drops every one that isn't on the map any
/// more; once the game runs from it, notes every one lost, to drop if the moment it was lost by
/// becomes the setup (see [`drop_lost_while_running`]). Runs after every logic step, and after the
/// edits made between them, so that a slot taken again by later units never passes one of them off
/// as a named one (see [`UnitTag`]).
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
        _ if mode::changes_setup() => authored.drop_units(gone),
        mode::Mode::Run => {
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

/// Drops the units lost since the game ran from the setup from what names them, now that the moment
/// they were lost by is the setup.
pub(super) fn drop_lost_while_running() {
    let lost = std::mem::take(&mut *LOST_WHILE_RUNNING.lock());
    if lost.is_empty() {
        return;
    }
    if let Some(authored) = AUTHORED.lock().as_mut() {
        authored.drop_units(|tag| lost.contains(&tag));
    }
}

/// Forgets the units lost since the game ran from the setup, which has been put back.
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
    /// For a Kill goal, how many units it counts are on the setup.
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
    /// Whether the setup, and the goals, changed since the reference run was recorded.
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
    /// The group open in the builder, the frame an order given to it is kept at, and its order
    /// selected.
    pub editing: Editing,
    /// How many of the units selected are in the group open.
    pub selected_in_group: u32,
    /// The levels, kept while there is no pass goal too.
    pub levels: Option<ScenarioLevels>,
    /// The headline value of the author's run the bars are spaced from, in the levels' headline
    /// number, and where the run came from.
    pub run: Option<(u32, RunSource)>,
    /// The level the author says their run is at.
    pub run_tier: LevelTier,
}

/// A group of a side's simple rules, as the inspector shows it.
#[derive(Clone, Debug)]
pub struct GroupPanel {
    pub name: String,
    /// How many of its units are on the map, and where they stand in the middle of.
    pub units: u32,
    pub centre: Option<(i32, i32)>,
    pub orders: Vec<OrderPanel>,
    pub fight_back: bool,
    /// Below what share of health, in percent, its units retreat, and to where.
    pub retreat: Option<(u8, (i32, i32))>,
    /// In tiles.
    pub chase: Option<u8>,
    /// In frames.
    pub repeat_every: Option<u32>,
}

/// One of a group's timed orders, as the builder shows it.
#[derive(Copy, Clone, Debug)]
pub struct OrderPanel {
    pub frame: u32,
    pub kind: TimedOrderKind,
    /// Where it sends the group, or the unit it attacks stands, if anywhere.
    pub target: Option<(i32, i32)>,
}

/// A kind of a group's timed order.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum TimedOrderKind {
    Move,
    AttackMove,
    Patrol,
    Hold,
    Stop,
    AttackUnit,
    Gather,
}

/// A computer player's side, as the inspector shows it.
#[derive(Clone, Debug)]
pub struct SidePanel {
    pub player: u8,
    pub controlled_by: ControlledBy,
    /// How many frames its recording lasts, if it has one, kept or played.
    pub recording_frames: Option<u32>,
    pub then: RecordingEnd,
    /// Its simple rules' groups, kept while it is controlled otherwise too.
    pub groups: Vec<GroupPanel>,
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
        let on_setup = match kills {
            true => setup_roster(bw),
            false => Vec::new(),
        };
        let lost = LOST_WHILE_RUNNING.lock().clone();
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
                            .filter(|&&x| lost.contains(&x) || UnitTag(x).unit(bw).is_some())
                            .count() as u32,
                        true => on_setup
                            .iter()
                            .filter(|(player, kind, _)| {
                                player == owner && unit_type.is_none_or(|x| *kind == x)
                            })
                            .map(|x| x.2)
                            .sum(),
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
        let editing = *EDITING.lock();
        let levels_editing = *LEVELS.lock();
        let selected_in_group = match editing.group.and_then(|x| authored.group(x)) {
            Some(group) => bw
                .client_selection()
                .into_iter()
                .flatten()
                .filter_map(|unit| UnitTag::of(bw, unit))
                .filter(|tag| group.units.contains(&tag.0))
                .count() as u32,
            None => 0,
        };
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
                    groups: side
                        .rules
                        .iter()
                        .flat_map(|x| x.groups.iter())
                        .map(|group| group_panel(bw, group))
                        .collect(),
                })
                .collect(),
            opponents_changed: authored
                .reference
                .as_ref()
                .is_some_and(|x| x.opponents_hash != authored.opponents_hash()),
            can_replay: super::practise::source().is_some(),
            recording_sides: super::session::recording_sides(),
            editing,
            selected_in_group,
            levels: authored.levels,
            run: authored
                .levels
                .and_then(|levels| run_value(levels.headline, levels_editing.run, Some(&levels))),
            run_tier: levels_editing.tier,
        })
    }
}

/// What the builder shows of `group`.
unsafe fn group_panel(bw: &BwScr, group: &RuleGroup) -> GroupPanel {
    unsafe {
        let place = |tag: u32| {
            let unit = UnitTag(tag).unit(bw)?;
            let position = unit.position();
            Some((i32::from(position.x), i32::from(position.y)))
        };
        GroupPanel {
            name: group.name.clone(),
            units: group.units.iter().filter(|&&x| place(x).is_some()).count() as u32,
            centre: centre(bw, &group.units),
            orders: group
                .orders
                .iter()
                .map(|x| {
                    let (kind, target) = match x.order {
                        ScenarioOrder::None => (TimedOrderKind::Stop, None),
                        ScenarioOrder::Move { x, y } => (TimedOrderKind::Move, Some((x, y))),
                        ScenarioOrder::AttackMove { x, y } => {
                            (TimedOrderKind::AttackMove, Some((x, y)))
                        }
                        ScenarioOrder::Patrol { x, y, .. } => {
                            (TimedOrderKind::Patrol, Some((x, y)))
                        }
                        ScenarioOrder::Hold => (TimedOrderKind::Hold, None),
                        ScenarioOrder::AttackUnit { target } => {
                            (TimedOrderKind::AttackUnit, place(target))
                        }
                        ScenarioOrder::Gather { x, y } => (TimedOrderKind::Gather, Some((x, y))),
                    };
                    OrderPanel {
                        frame: x.frame,
                        kind,
                        target,
                    }
                })
                .collect(),
            fight_back: group.fight_back,
            retreat: group.retreat.map(|x| (x.below, (x.x, x.y))),
            chase: group.chase.map(|x| x.range),
            repeat_every: group.repeat_every,
        }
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

/// How many units of each kind each player had on the setup as the game last ran from it.
static SETUP_ROSTER: Mutex<Vec<(u8, u16, u32)>> = Mutex::new(Vec::new());

/// Keeps what of the setup the goals are made from, as the game runs from it.
pub(super) unsafe fn note_setup_left(bw: &BwScr) {
    let roster = unsafe { roster_now(bw) };
    *SETUP_ROSTER.lock() = roster;
}

/// How many units of each kind each player has on the setup: by player, then kind, the kinds with
/// most first. A goal counts the units its runs start with, whatever has become of them since.
pub(super) unsafe fn setup_roster(bw: &BwScr) -> Vec<(u8, u16, u32)> {
    match mode::mode() {
        _ if mode::changes_setup() => unsafe { roster_now(bw) },
        mode::Mode::Run => SETUP_ROSTER.lock().clone(),
        _ => Vec::new(),
    }
}

/// How many units of each kind each player has on the map, in the same order.
unsafe fn roster_now(bw: &BwScr) -> Vec<(u8, u16, u32)> {
    let players: Vec<u8> = unsafe { super::players(bw) }.iter().map(|x| x.id).collect();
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
    fn levels_are_kept_only_beside_a_pass_goal() {
        let scenario = sample();
        let mut authored = live(&scenario);
        assert!(scenario.levels.is_some());
        assert_eq!(authored.levels, scenario.levels);
        assert_eq!(saved(&authored).levels, scenario.levels);
        let content = authored.content();
        assert_eq!(content.levels, scenario.levels);
        authored.goals.pass.clear();
        assert_eq!(saved(&authored).levels, None);
        assert_eq!(authored.content().levels, None);
        // Kept while the pass goals are away, to come back with one.
        assert_eq!(authored.levels, scenario.levels);
    }

    #[test]
    fn bars_are_spaced_from_the_authors_run_at_the_level_they_name() {
        let mut authored = live(&sample());
        let mut editing = LevelsEditing::default();
        let metric = HeadlineMetric::ValueLost;
        edit_levels(
            &mut authored,
            LevelChange::SetHeadline(Some(metric)),
            &mut editing,
        );
        let levels = authored.levels.unwrap();
        assert_eq!(levels.headline, metric);
        assert_eq!(levels.run, None);
        assert_eq!(
            levels.bars,
            sandbox_levels::spaced_bars(metric, 500, LevelTier::Diamond)
        );
        // Without a run, saying where it is changes nothing yet.
        edit_levels(
            &mut authored,
            LevelChange::SetRunTier(LevelTier::Gold),
            &mut editing,
        );
        assert_eq!(authored.levels.unwrap().bars, levels.bars);
        assert_eq!(editing.tier, LevelTier::Gold);
        editing.run = Some(AuthorRun {
            tally: Tally::of(300, 1200, 0, Some(900)),
            source: RunSource::Try,
        });
        edit_levels(&mut authored, LevelChange::SetFromRun, &mut editing);
        let levels = authored.levels.unwrap();
        assert_eq!(levels.run, Some(300));
        assert_eq!(
            levels.bars,
            sandbox_levels::spaced_bars(metric, 300, LevelTier::Gold)
        );
        assert_eq!(
            sandbox_levels::level_of(metric, &levels.bars, 300).tier,
            LevelTier::Gold
        );
        edit_levels(
            &mut authored,
            LevelChange::SetRunTier(LevelTier::Champion),
            &mut editing,
        );
        let levels = authored.levels.unwrap();
        assert_eq!(
            sandbox_levels::level_of(metric, &levels.bars, 300).tier,
            LevelTier::Champion
        );
        edit_levels(
            &mut authored,
            LevelChange::StepBar { index: 0, delta: 1 },
            &mut editing,
        );
        assert_eq!(
            authored.levels.unwrap().bars.silver,
            levels.bars.silver + 25
        );
        // Another headline number reads the same run.
        edit_levels(
            &mut authored,
            LevelChange::SetHeadline(Some(HeadlineMetric::TimeTaken)),
            &mut editing,
        );
        assert_eq!(authored.levels.unwrap().run, Some(900));
        edit_levels(&mut authored, LevelChange::SetHeadline(None), &mut editing);
        assert_eq!(authored.levels, None);
    }

    #[test]
    fn a_try_that_passed_is_the_run_until_another_does() {
        let run = |source, ended| AuthorRun {
            tally: Tally::of(0, 0, 0, Some(ended)),
            source,
        };
        let reference = run(RunSource::Reference, 900);
        let tried = run(RunSource::Try, 800);
        assert_eq!(kept_run(None, reference), Some(reference));
        assert_eq!(kept_run(Some(reference), tried), Some(tried));
        let later = run(RunSource::Reference, 700);
        assert_eq!(kept_run(Some(tried), later), Some(tried));
        let again = run(RunSource::Try, 1000);
        assert_eq!(kept_run(Some(tried), again), Some(again));
        assert_eq!(kept_run(Some(reference), later), Some(later));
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
        authored
            .sides_for_save(
                |player| [0, 4].iter().position(|&x| x == player).map(|x| x as u8),
                |tag| tag.checked_sub(1000),
                (21, authored.areas.len()),
                keep_held,
            )
            .into_iter()
            .map(|x| (x.index, x.controlled_by, x.recording))
            .collect()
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

    fn ruled() -> Scenario {
        let file = include_str!("../../../../common/sandbox/round-trip-fixtures/protoss.json");
        serde_json::from_str(file).unwrap()
    }

    /// The rules of the side Save writes, slot 1 playing as game player 4 and the unit of index
    /// `i` tagged 1000 + i.
    fn rules_saved(authored: &Authored, keep_held: bool) -> Vec<(ControlledBy, Option<Rules>)> {
        authored
            .sides_for_save(
                |player| [0, 4].iter().position(|&x| x == player).map(|x| x as u8),
                |tag| tag.checked_sub(1000),
                (20, authored.areas.len()),
                keep_held,
            )
            .into_iter()
            .map(|x| (x.controlled_by, x.rules))
            .collect()
    }

    #[test]
    fn rules_come_back_as_they_were_saved() {
        let scenario = ruled();
        let authored = live(&scenario);
        let side = &authored.sides[0];
        assert_eq!(side.player, 4);
        assert_eq!(side.controlled_by, ControlledBy::Rules);
        let rules = side.rules.as_ref().unwrap();
        // Units, and the unit an order attacks, by tag.
        assert_eq!(rules.groups[0].units, vec![1014, 1018]);
        assert!(
            rules.groups[0]
                .orders
                .iter()
                .any(|x| x.order == ScenarioOrder::AttackUnit { target: 1013 })
        );
        assert_eq!(
            rules_saved(&authored, false),
            vec![(ControlledBy::Rules, scenario.players[1].rules.clone())]
        );
    }

    #[test]
    fn a_side_controlled_otherwise_keeps_its_rules_until_saved() {
        let mut authored = live(&ruled());
        let kept = authored.sides[0].rules.clone();
        let hold = Change::SetControlledBy {
            player: 4,
            controlled_by: ControlledBy::HoldStill,
        };
        edit(&mut authored, hold, Some(0));
        assert_eq!(authored.sides[0].rules, kept);
        assert_eq!(
            rules_saved(&authored, false),
            vec![(ControlledBy::HoldStill, None)]
        );
        assert!(rules_saved(&authored, true)[0].1.is_some());
        let back = Change::SetControlledBy {
            player: 4,
            controlled_by: ControlledBy::Rules,
        };
        edit(&mut authored, back, Some(0));
        assert_eq!(rules_saved(&authored, false)[0].1, ruled().players[1].rules);
    }

    #[test]
    fn a_replay_side_saves_its_end_only_when_it_doesnt_hunt() {
        let mut scenario = ruled();
        scenario.players[1].controlled_by = Some(ControlledBy::Replay);
        scenario.players[1].rules = None;
        let replay_ends = |scenario: &Scenario| {
            live(scenario)
                .sides_for_save(
                    |player| [0, 4].iter().position(|&x| x == player).map(|x| x as u8),
                    |tag| tag.checked_sub(1000),
                    (20, 0),
                    false,
                )
                .into_iter()
                .map(|x| (x.controlled_by, x.replay_end))
                .collect::<Vec<_>>()
        };
        assert_eq!(replay_ends(&scenario), vec![(ControlledBy::Replay, None)]);
        scenario.players[1].replay_end = Some(RecordingEnd::Hunt);
        assert_eq!(replay_ends(&scenario), vec![(ControlledBy::Replay, None)]);
        scenario.players[1].replay_end = Some(RecordingEnd::Stay);
        assert_eq!(
            replay_ends(&scenario),
            vec![(ControlledBy::Replay, Some(RecordingEnd::Stay))]
        );
    }

    #[test]
    fn units_and_targets_not_saved_drop_out_of_the_rules() {
        let authored = live(&ruled());
        let saved = authored.sides_for_save(
            |player| [0, 4].iter().position(|&x| x == player).map(|x| x as u8),
            // The Dragoon an order attacks, and a Marine, aren't saved.
            |tag| tag.checked_sub(1000).filter(|&x| x != 13 && x != 18),
            (20, 0),
            false,
        );
        let rules = saved[0].rules.as_ref().unwrap();
        assert_eq!(rules.groups[0].units, vec![14]);
        assert!(
            rules.groups[0]
                .orders
                .iter()
                .all(|x| !matches!(x.order, ScenarioOrder::AttackUnit { .. }))
        );
        assert_eq!(rules.groups[0].orders.len(), 5);
    }

    #[test]
    fn groups_are_made_and_changed_as_asked() {
        let mut authored = live(&sample());
        let mut editing = Editing::default();
        let mut change = |authored: &mut Authored, change| {
            edit_with(authored, change, Some(0), &mut editing);
        };
        change(
            &mut authored,
            Change::NewGroup {
                player: 4,
                units: Units::Tags(vec![1001, 1002]),
            },
        );
        change(
            &mut authored,
            Change::NewGroup {
                player: 4,
                units: Units::Tags(vec![1002, 1003]),
            },
        );
        let side = &authored.sides[0];
        assert_eq!(side.controlled_by, ControlledBy::Rules);
        let groups = &side.rules.as_ref().unwrap().groups;
        // A unit is in one group at a time.
        assert_eq!(groups[0].units, vec![1001]);
        assert_eq!(groups[1].units, vec![1002, 1003]);
        assert_eq!(groups[1].name, "Group 2");
        assert!(groups[1].fight_back);
        // The person's own units are never grouped.
        change(
            &mut authored,
            Change::NewGroup {
                player: 0,
                units: Units::Tags(vec![1000]),
            },
        );
        assert!(authored.sides.iter().all(|x| x.player != 0));
        let group = (4, 1);
        let order = |frame, order| Change::AddOrder {
            group,
            order: TimedOrder { frame, order },
        };
        change(&mut authored, order(240, ScenarioOrder::Hold));
        change(
            &mut authored,
            order(24, ScenarioOrder::Move { x: 64, y: 96 }),
        );
        // One at the frame of another takes its place.
        change(&mut authored, order(240, ScenarioOrder::None));
        let orders = &authored.group(group).unwrap().orders;
        assert_eq!(
            orders
                .iter()
                .map(|x| (x.frame, x.order))
                .collect::<Vec<_>>(),
            vec![
                (24, ScenarioOrder::Move { x: 64, y: 96 }),
                (240, ScenarioOrder::None)
            ]
        );
        change(
            &mut authored,
            Change::SetOrderKind {
                group,
                order: 0,
                kind: OrderKind::AttackMove,
            },
        );
        // A stop never becomes a move: it has nowhere to go.
        change(
            &mut authored,
            Change::SetOrderKind {
                group,
                order: 1,
                kind: OrderKind::Move,
            },
        );
        change(
            &mut authored,
            Change::SetOrderFrame {
                group,
                order: 0,
                frame: 300,
            },
        );
        let orders = &authored.group(group).unwrap().orders;
        assert_eq!(
            orders
                .iter()
                .map(|x| (x.frame, x.order))
                .collect::<Vec<_>>(),
            vec![
                (240, ScenarioOrder::None),
                (300, ScenarioOrder::AttackMove { x: 64, y: 96 })
            ]
        );
        // A repeat comes after every order.
        change(
            &mut authored,
            Change::SetRepeat {
                group,
                every: Some(48),
            },
        );
        assert_eq!(authored.group(group).unwrap().repeat_every, Some(301));
        change(
            &mut authored,
            Change::SetRetreat {
                group,
                below: Some(40),
                at: Some((320, 480)),
            },
        );
        change(
            &mut authored,
            Change::SetChase {
                group,
                range: Some(60),
            },
        );
        let found = authored.group(group).unwrap();
        assert_eq!(
            found.retreat,
            Some(Retreat {
                below: 40,
                x: 320,
                y: 480
            })
        );
        assert_eq!(found.chase, Some(Chase { range: MAX_CHASE }));
        change(&mut authored, Change::RemoveGroup((4, 0)));
        assert_eq!(authored.sides[0].rules.as_ref().unwrap().groups.len(), 1);
        assert_eq!(editing.group, Some((4, 0)));
    }

    #[test]
    fn units_gone_drop_out_of_the_groups() {
        let mut authored = live(&ruled());
        authored.drop_units(|tag| tag == 1013 || tag == 1018);
        let group = authored.group((4, 0)).unwrap();
        assert_eq!(group.units, vec![1014]);
        assert!(
            group
                .orders
                .iter()
                .all(|x| !matches!(x.order, ScenarioOrder::AttackUnit { .. }))
        );
    }

    #[test]
    fn what_the_rules_do_hashes_the_same_in_any_game() {
        let scenario = ruled();
        let here = live(&scenario);
        let elsewhere = Authored::from_scenario(&scenario, &[Some(2), Some(6)], |i| Some(50 + i));
        let hash = here.opponents_hash();
        assert!(hash.is_some());
        assert_eq!(hash, elsewhere.opponents_hash());
        // Its name is the author's own.
        let mut renamed = here.clone();
        renamed.sides[0].rules.as_mut().unwrap().groups[0].name = "Other".into();
        assert_eq!(renamed.opponents_hash(), hash);
        let mut retimed = here.clone();
        retimed.sides[0].rules.as_mut().unwrap().groups[0].orders[0].frame += 1;
        assert_ne!(retimed.opponents_hash(), hash);
        let mut calmer = here.clone();
        calmer.sides[0].rules.as_mut().unwrap().groups[0].fight_back = false;
        assert_ne!(calmer.opponents_hash(), hash);
        let mut held = here.clone();
        held.sides[0].controlled_by = ControlledBy::HoldStill;
        assert_eq!(held.opponents_hash(), None);
    }

    #[test]
    fn rules_are_played_as_they_are_written() {
        let groups = &live(&ruled()).sides[0].rules.clone().unwrap().groups;
        let group = &groups[0];
        let place = |tag: u32| (tag == 1013).then_some((10, 20));
        let orders: Vec<GroupOrder> = group
            .orders
            .iter()
            .filter_map(|x| group_order(x.order, place))
            .collect();
        assert_eq!(
            orders,
            vec![
                GroupOrder::Move(2600, 3100),
                GroupOrder::AttackMove(3290, 3790),
                GroupOrder::Patrol(3000, 3400),
                GroupOrder::Hold,
                GroupOrder::Attack(1013, 10, 20),
                GroupOrder::Stop,
            ]
        );
        // The unit to attack gone, the order is left out.
        assert!(group_order(ScenarioOrder::AttackUnit { target: 1013 }, |_| None).is_none());
    }
}
