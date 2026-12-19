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

use bw_dat::{Unit, UnitId};
use overlay_ui::sandbox::NewGoal;
use parking_lot::Mutex;

use super::coach::{self, Moment};
use super::judge::{self, GoalKind, Goals};
use super::scenario::UnitTag;
use super::{MapArea, control, is_dying_or_erased, mode, scenario};
use crate::bw::Bw;
use crate::bw_scr::BwScr;
use crate::sandbox_scenario::{
    FailGoal, MomentMark, PassGoal, Point, Scenario, ScenarioArea, ScenarioGoals, ScenarioMoment,
    ScenarioRun, Vision,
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
        Authored {
            seed: scenario.seed,
            vary_luck: scenario.vary_luck,
            vision: scenario.vision,
            areas: scenario.areas.clone(),
            goals: ScenarioGoals { pass, fail },
            moments,
            reference,
        }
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
        let point = |p: &Point| (p.x, p.y);
        let moments = self
            .moments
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
            .collect();
        Content {
            seed: self.seed,
            vary_luck: self.vary_luck,
            vision: self.vision,
            goals: Goals { pass, fail },
            moments,
            reference: self.reference.clone(),
        }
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
    /// debug controls only, as are the other additions in this game's terms.
    #[cfg(debug_assertions)]
    AddPassGoal(PassGoal),
    /// Adds a fail goal as it is given, in this game's terms.
    #[cfg(debug_assertions)]
    AddFailGoal(FailGoal),
    #[cfg(debug_assertions)]
    AddArea(ScenarioArea),
    /// Adds a moment as it is given, in this game's terms, in the order of the moments' frames.
    #[cfg(debug_assertions)]
    AddMoment(ScenarioMoment),
    RemoveMoment(usize),
    SetVision(Vision),
    SetVaryLuck(bool),
}

static AUTHORED: Mutex<Option<Authored>> = Mutex::new(None);

/// Forgets what the builder made in the game before.
pub(super) fn reset_for_game_init() {
    *AUTHORED.lock() = None;
    LOST_WHILE_RUNNING.lock().clear();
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
}

/// What the builder has made, `None` before it has started.
pub(super) fn current() -> Option<Authored> {
    AUTHORED.lock().clone()
}

/// Makes `run` the reference run.
pub(super) fn set_reference(run: ScenarioRun) {
    if let Some(authored) = AUTHORED.lock().as_mut() {
        authored.reference = Some(run);
    }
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

/// Carries out `change`. Only an edited game changes what is made.
pub(super) unsafe fn apply(bw: &BwScr, change: Change) {
    if mode::mode() != mode::Mode::Edit {
        debug!("Sandbox authoring: {change:?}: the game isn't edited");
        return;
    }
    let mut authored = AUTHORED.lock();
    let Some(authored) = authored.as_mut() else {
        return;
    };
    let person = unsafe { control::person(bw) };
    debug!("Sandbox authoring: {change:?}");
    edit(authored, change, person);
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
            NewGoal::Within { seconds } => {
                // A time limit fails an attempt that has something left to do when it runs out,
                // and passes one that has only to last until it.
                let frames = frames_of_seconds(seconds.clamp(1, MAX_SECONDS));
                let has_time = goals
                    .pass
                    .iter()
                    .any(|x| matches!(x, PassGoal::Survive { .. }))
                    || goals
                        .fail
                        .iter()
                        .any(|x| matches!(x, FailGoal::TimeRunsOut { .. }));
                if has_time {
                    return;
                }
                match goals.pass.is_empty() {
                    true if goals.pass.len() < MAX_GOALS => goals.pass.push(PassGoal::Survive {
                        until_frame: frames,
                        label: None,
                    }),
                    false if goals.fail.len() < MAX_GOALS => {
                        goals.fail.push(FailGoal::TimeRunsOut {
                            frame: frames,
                            label: None,
                        })
                    }
                    _ => (),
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
        #[cfg(debug_assertions)]
        Change::AddArea(area) => {
            if authored.areas.len() < MAX_AREAS {
                authored.areas.push(area);
            }
        }
        #[cfg(debug_assertions)]
        Change::AddMoment(moment) => {
            if authored.moments.len() < MAX_MOMENTS {
                let at = authored
                    .moments
                    .partition_point(|x| x.frame <= moment.frame);
                authored.moments.insert(at, moment);
            }
        }
        Change::RemoveMoment(index) => {
            if index < authored.moments.len() {
                authored.moments.remove(index);
            }
        }
        Change::SetVision(vision) => authored.vision = vision,
        Change::SetVaryLuck(on) => authored.vary_luck = on,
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
    pub moments: usize,
    /// How many frames the reference run lasts, if there is one.
    pub reference_frames: Option<u32>,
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
            }
        });
        let goals: Vec<GoalDraft> = pass.chain(fail).collect();
        debug_assert_eq!(goals.len(), authored.goal_count());
        Some(DraftPanel {
            goals,
            vision: authored.vision,
            seed: authored.seed,
            vary_luck: authored.vary_luck,
            areas: authored.areas.clone(),
            moments: authored.moments.len(),
            reference_frames: authored.reference.as_ref().map(|x| x.frames),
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
    fn a_time_limit_passes_alone_and_fails_beside_a_goal_to_meet() {
        let mut alone = Authored::new(1);
        edit(
            &mut alone,
            Change::AddGoal(NewGoal::Within { seconds: 14 }),
            Some(0),
        );
        assert_eq!(
            alone.goals.pass,
            [PassGoal::Survive {
                until_frame: 333,
                label: None
            }]
        );
        let mut beside = Authored::new(1);
        edit(
            &mut beside,
            Change::AddGoal(NewGoal::Kill {
                owner: 1,
                unit_type: Some(0),
                count: 2,
                label: Some(" Marines\n".into()),
            }),
            Some(0),
        );
        edit(
            &mut beside,
            Change::AddGoal(NewGoal::Within { seconds: 60 }),
            Some(0),
        );
        assert!(matches!(
            beside.goals.fail[..],
            [FailGoal::TimeRunsOut { frame: 1429, .. }]
        ));
        edit(
            &mut beside,
            Change::SetGoalAmount {
                goal: 1,
                amount: 30,
            },
            Some(0),
        );
        assert!(matches!(
            beside.goals.fail[..],
            [FailGoal::TimeRunsOut { frame: 714, .. }]
        ));
        edit(&mut beside, Change::RemoveGoal(0), Some(0));
        assert!(beside.goals.pass.is_empty());
        assert_eq!(beside.goals.fail.len(), 1);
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
}
