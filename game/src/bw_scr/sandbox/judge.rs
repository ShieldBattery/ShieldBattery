//! Judging a run of a scenario against its goals (see [`crate::sandbox_scenario::ScenarioGoals`]):
//! an attempt passes once every pass goal is met, and fails as soon as one fail goal trips, a pass
//! goal can't be met any more (its frame passed), or the person has no unit left. A scenario with
//! no goals is judged by none and never ends by itself.
//!
//! The goals count the units there were as the run started, each followed by the game's unique id
//! for it (see [`UnitTag`]): one is killed or lost once it is gone, or another player's. A unit that
//! changes type (a Siege Tank sieging, a Larva or a Drone morphing, an Egg hatching) is still the
//! unit it was, a goal naming a unit type counting the units of that type as the run started; a
//! worker inside a gas building and a unit loaded in a transport or a Bunker are still there. A
//! unit made during the run is counted by no kill or loss. A Drone that becomes an Extractor, and a
//! Templar merged into an Archon or a Dark Archon, aren't lost: they are part of what they made.
//!
//! A judge is plain data, cloned into each keyframe of a run so that a run sought or rewound to a
//! keyframe is judged on from where it was there. Everything here reads the game between logic
//! steps.

use bw_dat::{OrderId, TechId, Unit, UnitId, UpgradeId, order, unit as unit_id};

use super::MapArea;
use super::scenario::UnitTag;
use crate::bw::Bw;
use crate::bw_scr::BwScr;
use crate::sandbox_scenario::{AttemptEvent, AttemptOutcome, GatheredResource};

/// A pass goal in this game's terms: players by game player id, units by their tags.
#[derive(Clone, Debug)]
pub enum PassGoal {
    Kill {
        player: u8,
        unit_type: Option<UnitId>,
        /// The units counted, when the goal names them.
        units: Option<Vec<UnitTag>>,
        count: u32,
    },
    Have {
        what: Have,
        count: u32,
        by_frame: Option<u32>,
    },
    Reach {
        area: MapArea,
        unit_type: Option<UnitId>,
        count: u32,
    },
    Spot {
        unit_type: UnitId,
        player: u8,
    },
    Gather {
        resource: GatheredResource,
        amount: u32,
        by_frame: Option<u32>,
    },
    Survive {
        until_frame: u32,
    },
}

/// What a Have goal counts.
#[derive(Copy, Clone, Debug)]
pub enum Have {
    Units(UnitId),
    Tech(TechId),
    Upgrade(UpgradeId),
}

/// A fail goal in this game's terms.
#[derive(Clone, Debug)]
pub enum FailGoal {
    LoseMoreThan {
        unit_type: Option<UnitId>,
        units: Option<Vec<UnitTag>>,
        count: u32,
    },
    EnemyEnters {
        area: MapArea,
        by_frame: Option<u32>,
    },
    TimeRunsOut {
        frame: u32,
    },
}

/// A scenario's goals in this game's terms, with the label each is shown by.
#[derive(Clone, Debug, Default)]
pub struct Goals {
    pub pass: Vec<(PassGoal, Option<String>)>,
    pub fail: Vec<(FailGoal, Option<String>)>,
}

impl Goals {
    pub fn is_empty(&self) -> bool {
        self.pass.is_empty() && self.fail.is_empty()
    }
}

/// How one goal stands.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum GoalState {
    Pending,
    /// A pass goal met.
    Met,
    /// A pass goal that can't be met any more, or a fail goal that tripped.
    Failed,
}

/// What a goal counts, for the overlay to name it.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum GoalKind {
    Kill,
    Have,
    Reach,
    Spot,
    Gather,
    Survive,
    LoseMoreThan,
    EnemyEnters,
    TimeRunsOut,
}

/// How far one goal has got: `value` towards `target` (units, levels, resources, or frames for the
/// goals of time).
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub struct Progress {
    pub value: u32,
    pub target: u32,
    pub state: GoalState,
}

/// One goal as the overlay shows it.
#[derive(Clone, Debug)]
pub struct GoalPanel {
    /// Whether it is a pass goal rather than a fail goal.
    pub pass: bool,
    pub kind: GoalKind,
    pub label: Option<String>,
    pub progress: Progress,
}

impl PassGoal {
    pub fn kind(&self) -> GoalKind {
        match self {
            PassGoal::Kill { .. } => GoalKind::Kill,
            PassGoal::Have { .. } => GoalKind::Have,
            PassGoal::Reach { .. } => GoalKind::Reach,
            PassGoal::Spot { .. } => GoalKind::Spot,
            PassGoal::Gather { .. } => GoalKind::Gather,
            PassGoal::Survive { .. } => GoalKind::Survive,
        }
    }
}

impl FailGoal {
    pub fn kind(&self) -> GoalKind {
        match self {
            FailGoal::LoseMoreThan { .. } => GoalKind::LoseMoreThan,
            FailGoal::EnemyEnters { .. } => GoalKind::EnemyEnters,
            FailGoal::TimeRunsOut { .. } => GoalKind::TimeRunsOut,
        }
    }
}

/// A unit the goals count, as the run started: followed by its id, with the owner and the type it
/// had then, until it is gone.
#[derive(Clone, Debug)]
struct Tracked {
    tag: UnitTag,
    player: u8,
    unit_type: UnitId,
    /// What it was doing when last seen, to tell a unit that became part of another from one lost.
    last: LastSeen,
    fate: Fate,
}

#[derive(Copy, Clone, Debug)]
struct LastSeen {
    order: OrderId,
    position: (i32, i32),
    target: (i32, i32),
}

impl LastSeen {
    fn of(unit: Unit) -> LastSeen {
        LastSeen {
            order: unit.order(),
            position: point(unit.position()),
            target: point(unit.target_pos()),
        }
    }
}

#[derive(Copy, Clone, Debug, Eq, PartialEq)]
enum Fate {
    Here,
    /// Killed, removed, or taken by another player.
    Lost,
    /// Became part of a unit it made: an Extractor, an Archon or a Dark Archon.
    Merged,
}

fn point(point: crate::bw::Point) -> (i32, i32) {
    (i32::from(point.x), i32::from(point.y))
}

/// The judge of one run: what it follows and how each goal stands.
#[derive(Clone, Debug)]
pub struct Judge {
    person: u8,
    tracked: Vec<Tracked>,
    /// The person's minerals and gas gathered over the game as the run started.
    gathered_at_start: (u32, u32),
    pass: Vec<Progress>,
    fail: Vec<Progress>,
    events: Vec<AttemptEvent>,
    /// How the run ended, and on which frame of it.
    outcome: Option<(AttemptOutcome, u32)>,
}

impl Judge {
    /// Starts judging a run from the world as it is now, its frame 0, for the person `person`.
    pub unsafe fn start(bw: &BwScr, goals: &Goals, person: u8) -> Judge {
        unsafe {
            let tracked = units_in_game(bw)
                .into_iter()
                .filter(|&unit| is_counted(unit))
                .filter_map(|unit| {
                    Some(Tracked {
                        tag: UnitTag::of(bw, unit)?,
                        player: unit.player(),
                        unit_type: unit.id(),
                        last: LastSeen::of(unit),
                        fate: Fate::Here,
                    })
                })
                .collect();
            let gathered_at_start = gathered(bw, person);
            let mut judge = Judge {
                person,
                tracked,
                gathered_at_start,
                pass: Vec::new(),
                fail: Vec::new(),
                events: Vec::new(),
                outcome: None,
            };
            judge.pass = goals
                .pass
                .iter()
                .map(|(goal, _)| judge.pass_progress(bw, goal, 0, None))
                .collect();
            judge.fail = goals
                .fail
                .iter()
                .map(|(goal, _)| judge.fail_progress(bw, goal, 0, None, false))
                .collect();
            judge
        }
    }

    pub fn outcome(&self) -> Option<(AttemptOutcome, u32)> {
        self.outcome
    }

    pub fn events(&self) -> &[AttemptEvent] {
        &self.events
    }

    /// How each pass goal and then each fail goal stands.
    pub fn progress(&self) -> Vec<Progress> {
        self.pass.iter().chain(&self.fail).copied().collect()
    }

    /// The goals as the overlay shows them.
    pub fn panel(&self, goals: &Goals) -> Vec<GoalPanel> {
        let pass = goals
            .pass
            .iter()
            .zip(&self.pass)
            .map(|((goal, label), &p)| GoalPanel {
                pass: true,
                kind: goal.kind(),
                label: label.clone(),
                progress: p,
            });
        let fail = goals
            .fail
            .iter()
            .zip(&self.fail)
            .map(|((goal, label), &p)| GoalPanel {
                pass: false,
                kind: goal.kind(),
                label: label.clone(),
                progress: p,
            });
        pass.chain(fail).collect()
    }

    /// Ends the run as stopped on `frame`, unless it has already ended.
    pub fn stop(&mut self, frame: u32) {
        self.outcome.get_or_insert((AttemptOutcome::Stopped, frame));
    }

    /// Follows the run once a logic step has left it on its frame `frame`, and ends it once it has
    /// passed or failed. Returns whether anything a goal counts changed.
    pub unsafe fn follow(&mut self, bw: &BwScr, goals: &Goals, frame: u32) -> bool {
        unsafe {
            if self.outcome.is_some() {
                return false;
            }
            for (player, unit_type) in follow_tracked(bw, &mut self.tracked) {
                let unit_type = unit_type.0;
                self.events.push(match player == self.person {
                    true => AttemptEvent::Loss { frame, unit_type },
                    false => AttemptEvent::Kill { frame, unit_type },
                });
            }
            let before = self.progress();
            let pass: Vec<Progress> = goals
                .pass
                .iter()
                .zip(&self.pass)
                .map(|((goal, _), &old)| self.pass_progress(bw, goal, frame, Some(old)))
                .collect();
            let passed_now = !pass.is_empty() && pass.iter().all(|x| x.state == GoalState::Met);
            let fail: Vec<Progress> = goals
                .fail
                .iter()
                .zip(&self.fail)
                .map(|((goal, _), &old)| self.fail_progress(bw, goal, frame, Some(old), passed_now))
                .collect();
            for (index, (new, old)) in pass.iter().zip(&self.pass).enumerate() {
                let goal = index as u32;
                match (old.state, new.state) {
                    (GoalState::Pending, GoalState::Met) => {
                        self.events.push(AttemptEvent::Met { frame, goal })
                    }
                    (GoalState::Pending, GoalState::Failed) => {
                        self.events.push(AttemptEvent::Missed { frame, goal })
                    }
                    _ => (),
                }
            }
            for (index, (new, old)) in fail.iter().zip(&self.fail).enumerate() {
                if old.state == GoalState::Pending && new.state == GoalState::Failed {
                    self.events.push(AttemptEvent::Tripped {
                        frame,
                        goal: index as u32,
                    });
                }
            }
            self.pass = pass;
            self.fail = fail;
            if !goals.is_empty() {
                let failed = self.progress().iter().any(|x| x.state == GoalState::Failed);
                if failed || !units_left(bw, self.person) {
                    self.outcome = Some((AttemptOutcome::Failed, frame));
                } else if passed_now {
                    self.outcome = Some((AttemptOutcome::Passed, frame));
                }
            }
            before != self.progress()
        }
    }

    fn counted_lost(
        &self,
        player: u8,
        unit_type: Option<UnitId>,
        units: &Option<Vec<UnitTag>>,
    ) -> u32 {
        self.tracked
            .iter()
            .filter(|x| {
                x.fate == Fate::Lost
                    && x.player == player
                    && unit_type.is_none_or(|t| x.unit_type == t)
                    && units.as_ref().is_none_or(|units| units.contains(&x.tag))
            })
            .count() as u32
    }

    /// How `goal` stands on frame `frame`, having stood at `old` on the frame before. A goal met
    /// stays met, and one that can't be met stays so.
    unsafe fn pass_progress(
        &self,
        bw: &BwScr,
        goal: &PassGoal,
        frame: u32,
        old: Option<Progress>,
    ) -> Progress {
        unsafe {
            let settled = old.filter(|x| x.state != GoalState::Pending);
            let (value, target, deadline) = match goal {
                PassGoal::Kill {
                    player,
                    unit_type,
                    units,
                    count,
                } => (self.counted_lost(*player, *unit_type, units), *count, None),
                PassGoal::Have {
                    what,
                    count,
                    by_frame,
                } => (have(bw, self.person, *what), *count, *by_frame),
                PassGoal::Reach {
                    area,
                    unit_type,
                    count,
                } => (inside(bw, self.person, area, *unit_type), *count, None),
                PassGoal::Spot { unit_type, player } => (
                    u32::from(spotted(bw, self.person, *player, *unit_type)),
                    1,
                    None,
                ),
                PassGoal::Gather {
                    resource,
                    amount,
                    by_frame,
                } => {
                    let (minerals, gas) = gathered(bw, self.person);
                    let (start_minerals, start_gas) = self.gathered_at_start;
                    let value = match resource {
                        GatheredResource::Minerals => minerals.saturating_sub(start_minerals),
                        GatheredResource::Gas => gas.saturating_sub(start_gas),
                    };
                    (value, *amount, *by_frame)
                }
                PassGoal::Survive { until_frame } => (frame, *until_frame, None),
            };
            if let Some(settled) = settled {
                return Progress {
                    value: match settled.state {
                        GoalState::Met => settled.value,
                        _ => value,
                    },
                    ..settled
                };
            }
            let state = if value >= target {
                GoalState::Met
            } else if deadline.is_some_and(|x| frame >= x) {
                GoalState::Failed
            } else {
                GoalState::Pending
            };
            Progress {
                value: value.min(target),
                target,
                state,
            }
        }
    }

    /// How fail goal `goal` stands on frame `frame`, with `passed` whether every pass goal is met
    /// on it. A goal tripped stays so.
    unsafe fn fail_progress(
        &self,
        bw: &BwScr,
        goal: &FailGoal,
        frame: u32,
        old: Option<Progress>,
        passed: bool,
    ) -> Progress {
        unsafe {
            if let Some(old) = old.filter(|x| x.state == GoalState::Failed) {
                return old;
            }
            let (value, target, tripped) = match goal {
                FailGoal::LoseMoreThan {
                    unit_type,
                    units,
                    count,
                } => {
                    let lost = self.counted_lost(self.person, *unit_type, units);
                    (lost, *count, lost > *count)
                }
                FailGoal::EnemyEnters { area, by_frame } => {
                    let open = by_frame.is_none_or(|x| frame < x);
                    let entered = open && enemy_inside(bw, self.person, area);
                    (u32::from(entered), 0, entered)
                }
                FailGoal::TimeRunsOut { frame: limit } => {
                    (frame.min(*limit), *limit, frame >= *limit && !passed)
                }
            };
            Progress {
                value,
                target,
                state: match tripped {
                    true => GoalState::Failed,
                    false => GoalState::Pending,
                },
            }
        }
    }
}

fn is_alive(unit: Unit) -> bool {
    unit.order() != order::DIE && unit.hitpoints() > 0
}

/// Whether the goals count `unit`: a player's unit, alive, and none of what comes and goes as a
/// weapon or a spell does, or can't be harmed: a turret, an Interceptor, a Scarab, a Spider Mine, a
/// Nuclear Missile, a hallucination, a Dark Swarm, a Disruption Web, a beacon or a power-up.
pub(super) fn is_counted(unit: Unit) -> bool {
    /// The units.dat flag of the unit types that can't be harmed.
    const INVINCIBLE: u32 = 0x0020_0000;
    let id = unit.id();
    unit.player() < 8
        && is_alive(unit)
        && !id.is_subunit()
        && !unit.is_hallucination()
        && id.flags() & INVINCIBLE == 0
        && ![
            unit_id::INTERCEPTOR,
            unit_id::SCARAB,
            unit_id::SPIDER_MINE,
            unit_id::NUCLEAR_MISSILE,
        ]
        .contains(&id)
}

/// Every unit in the game: those on the map, those loaded in a transport or a Bunker, and those
/// hidden for a while, such as a worker inside a gas building.
pub(super) unsafe fn units_in_game(bw: &BwScr) -> Vec<Unit> {
    unsafe {
        let Some(array) = bw.unit_array() else {
            return Vec::new();
        };
        (0..array.len() as u32)
            .filter_map(|index| array.get_by_index(index))
            .filter(|unit| unit.sprite().is_some() && !unit.is_dying())
            .collect()
    }
}

/// Follows the units the goals count to the state the logic step just run left them in, returning
/// the owner and type of each one lost by it.
unsafe fn follow_tracked(bw: &BwScr, tracked: &mut [Tracked]) -> Vec<(u8, UnitId)> {
    unsafe {
        let mut lost = Vec::new();
        for unit in tracked.iter_mut().filter(|x| x.fate == Fate::Here) {
            match unit.tag.unit(bw) {
                Some(now) if now.player() == unit.player => unit.last = LastSeen::of(now),
                Some(_) => unit.fate = Fate::Lost,
                None => {
                    unit.fate = match merged(bw, unit) {
                        true => Fate::Merged,
                        false => Fate::Lost,
                    };
                }
            }
            if unit.fate == Fate::Lost {
                lost.push((unit.player, unit.unit_type));
            }
        }
        lost
    }
}

/// Whether `unit`, gone, became part of a unit it made rather than being lost: a Drone that was
/// building on a geyser where its owner now has an Extractor, or a Templar that was merging where
/// its owner now has an Archon or a Dark Archon. The game takes such a unit off the map without a
/// death.
unsafe fn merged(bw: &BwScr, unit: &Tracked) -> bool {
    let near = |(x, y): (i32, i32), at: Unit, reach: i64| {
        let (ax, ay) = point(at.position());
        let (dx, dy) = (i64::from(ax - x), i64::from(ay - y));
        dx * dx + dy * dy <= reach * reach
    };
    let (made, around) = match unit.last.order {
        order::DRONE_BUILD | order::DRONE_BUILD2 => (&[unit_id::EXTRACTOR][..], unit.last.target),
        order::ARCHON_WARP | order::DARK_ARCHON_MELD => (
            &[unit_id::ARCHON, unit_id::DARK_ARCHON][..],
            unit.last.position,
        ),
        _ => return false,
    };
    unsafe {
        bw.active_units().any(|x| {
            x.player() == unit.player
                && made.contains(&x.id())
                && is_alive(x)
                && near(around, x, 96)
        })
    }
}

/// Whether the person has any unit the goals would count left: one on the map, a building, or one
/// loaded in a transport or a Bunker or inside a gas building.
unsafe fn units_left(bw: &BwScr, person: u8) -> bool {
    unsafe {
        units_in_game(bw)
            .into_iter()
            .any(|unit| unit.player() == person && is_counted(unit))
    }
}

/// The minerals and gas `player` has gathered over the game.
unsafe fn gathered(bw: &BwScr, player: u8) -> (u32, u32) {
    unsafe {
        let game = bw.game();
        if game.is_null() {
            return (0, 0);
        }
        let game = bw_dat::Game::from_ptr(game);
        (
            crate::bw::gathered_minerals(game, player),
            crate::bw::gathered_gas(game, player),
        )
    }
}

/// How much of `what` `player` has: finished units of a type, a tech (1 once researched), or an
/// upgrade's level.
unsafe fn have(bw: &BwScr, player: u8, what: Have) -> u32 {
    unsafe {
        let game = bw.game();
        if game.is_null() {
            return 0;
        }
        let game = bw_dat::Game::from_ptr(game);
        match what {
            Have::Units(unit_type) => units_in_game(bw)
                .into_iter()
                .filter(|&x| {
                    x.player() == player && x.id() == unit_type && x.is_completed() && is_alive(x)
                })
                .count() as u32,
            Have::Tech(tech) => u32::from(game.tech_researched(player, tech)),
            Have::Upgrade(upgrade) => u32::from(game.upgrade_level(player, upgrade)),
        }
    }
}

/// How many of `player`'s units on the map (of `unit_type` if given) stand inside `area`.
unsafe fn inside(bw: &BwScr, player: u8, area: &MapArea, unit_type: Option<UnitId>) -> u32 {
    unsafe {
        bw.active_units()
            .filter(|&x| {
                x.player() == player
                    && is_counted(x)
                    && unit_type.is_none_or(|t| x.id() == t)
                    && area.contains(point(x.position()))
            })
            .count() as u32
    }
}

/// Whether a unit of `owner` of type `unit_type` is in sight of `person`.
unsafe fn spotted(bw: &BwScr, person: u8, owner: u8, unit_type: UnitId) -> bool {
    unsafe {
        bw.active_units().any(|x| {
            x.player() == owner
                && x.id() == unit_type
                && is_alive(x)
                && x.sprite()
                    .is_some_and(|sprite| (**sprite).visibility_mask & (1 << person) != 0)
        })
    }
}

/// Whether a unit of a player other than `person` and not allied with them stands inside `area`.
unsafe fn enemy_inside(bw: &BwScr, person: u8, area: &MapArea) -> bool {
    unsafe {
        let game = bw.game();
        if game.is_null() {
            return false;
        }
        let game = bw_dat::Game::from_ptr(game);
        bw.active_units().any(|x| {
            let owner = x.player();
            owner < 8
                && owner != person
                && !game.allied(person, owner)
                && is_counted(x)
                && area.contains(point(x.position()))
        })
    }
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn a_goal_kind_is_its_variants() {
        let goal = PassGoal::Survive { until_frame: 10 };
        assert_eq!(goal.kind(), GoalKind::Survive);
        let goal = FailGoal::TimeRunsOut { frame: 10 };
        assert_eq!(goal.kind(), GoalKind::TimeRunsOut);
    }
}
