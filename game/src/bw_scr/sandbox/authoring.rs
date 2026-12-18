//! The drill being made in the builder: the scenario's drill as the person edits it, kept for the
//! whole game and written into the scenario by Save (see [`super::scenario`]).
//!
//! It starts as the drill of the scenario the game was started from, or with none. While it is
//! edited it names live things: a kill goal names the game player whose units it counts, and an
//! attack step the units it marks by where they are in the unit array. Save turns those into a
//! scenario player's index and the indexes the units are saved at. A unit keeps its place in the
//! array through every position put back (see [`super::state`]), so an attack step names the same
//! units in Edit, in Test and in every rep of a drill played. A unit erased or lost while the game
//! is edited is dropped from every step marking it, the step's other units left as they are.

use bw_dat::{Unit, UnitId};
use overlay_ui::sandbox::NewGoal;
use parking_lot::Mutex;

use super::{MapArea, control, is_dying_or_erased, mode, scenario};
use crate::bw::Bw;
use crate::bw_scr::BwScr;
use crate::sandbox_scenario::{DrillGoal, DrillMark, DrillStep, ScenarioDrill};

/// The most goals a drill can have.
const MAX_GOALS: usize = 8;
/// The most steps a drill's coaching can have.
const MAX_STEPS: usize = 32;
/// The longest a drill's aim or a step's caption can be, in UTF-16 code units.
const MAX_LINE: usize = 120;
/// The longest a goal's label can be.
const MAX_LABEL: usize = 24;
/// The most units an attack step can mark.
const MAX_TARGETS: usize = 64;
/// The most units a goal can count.
const MAX_COUNT: u32 = 3400;
/// The longest a time limit can be, in seconds.
const MAX_SECONDS: u32 = 3600;
/// The smallest and largest radius a step's circle can have, in map pixels.
const RADIUS_RANGE: (i32, i32) = (16, 1024);
/// The speeds a drill can step through, slowest first.
const ALL_SPEEDS: [f64; 3] = [0.25, 0.5, 1.0];
/// The speeds a drill made in the builder starts with.
const DEFAULT_SPEEDS: [f64; 2] = [0.5, 1.0];

/// A unit an attack step marks: where it is in the unit array, and what it was when it was picked,
/// to tell it from another unit made in its place.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub struct Target {
    pub address: usize,
    pub unit_type: u16,
    pub player: u8,
}

impl Target {
    fn of(unit: Unit) -> Target {
        Target {
            address: *unit as usize,
            unit_type: unit.id().0,
            player: unit.player(),
        }
    }

    /// Whether `unit` is the unit this names.
    pub fn is(&self, unit: Unit) -> bool {
        *unit as usize == self.address
            && unit.id().0 == self.unit_type
            && unit.player() == self.player
    }
}

/// A goal of the drill being made.
#[derive(Clone, Debug, PartialEq)]
pub enum Goal {
    /// Kill `count` units of the game player `player`, of type `unit_type` if given. `None` for a
    /// scenario's goal whose player isn't in this game, which counts no units.
    Kill {
        count: u32,
        player: Option<u8>,
        unit_type: Option<u16>,
        label: Option<String>,
    },
    LoseAtMost {
        count: u32,
        unit_type: Option<u16>,
        label: Option<String>,
    },
    Within {
        seconds: u32,
        label: Option<String>,
    },
}

/// What a step marks.
#[derive(Clone, Debug, PartialEq)]
pub enum Mark {
    None,
    MoveTo {
        x: i32,
        y: i32,
        radius: i32,
    },
    /// The units to attack, the first of them still alive the one marked. Empty once every one has
    /// been erased, which plays as a step already done and saves as a caption.
    Attack {
        targets: Vec<Target>,
    },
}

#[derive(Clone, Debug, PartialEq)]
pub struct Step {
    pub caption: Option<String>,
    pub mark: Mark,
    pub wait: bool,
}

/// A drill as it is made and played in this game.
#[derive(Clone, Debug, PartialEq)]
pub struct LiveDrill {
    pub aim: String,
    pub goals: Vec<Goal>,
    pub steps: Vec<Step>,
    pub repeat_from: Option<usize>,
    pub speeds: Vec<f64>,
}

impl LiveDrill {
    fn empty() -> LiveDrill {
        LiveDrill {
            aim: String::new(),
            goals: Vec::new(),
            steps: Vec::new(),
            repeat_from: None,
            speeds: DEFAULT_SPEEDS.to_vec(),
        }
    }

    /// `drill` as this game plays it: each kill goal's player found among `slot_players` (the game
    /// player each scenario player is), and each attack step's units by `unit`, which finds the
    /// unit made for a scenario unit's index. A unit that wasn't made is left out.
    pub fn from_scenario(
        drill: &ScenarioDrill,
        slot_players: &[Option<u8>],
        mut unit: impl FnMut(u32) -> Option<Target>,
    ) -> LiveDrill {
        LiveDrill {
            aim: drill.aim.clone(),
            goals: drill
                .goals
                .iter()
                .map(|goal| match goal {
                    DrillGoal::Kill {
                        count,
                        owner,
                        unit_type,
                        label,
                    } => Goal::Kill {
                        count: *count,
                        player: slot_players.get(usize::from(*owner)).copied().flatten(),
                        unit_type: *unit_type,
                        label: label.clone(),
                    },
                    DrillGoal::LoseAtMost {
                        count,
                        unit_type,
                        label,
                    } => Goal::LoseAtMost {
                        count: *count,
                        unit_type: *unit_type,
                        label: label.clone(),
                    },
                    DrillGoal::Within { seconds, label } => Goal::Within {
                        seconds: *seconds,
                        label: label.clone(),
                    },
                })
                .collect(),
            steps: drill
                .steps
                .iter()
                .map(|step| Step {
                    caption: step.caption.clone(),
                    wait: step.wait,
                    mark: match &step.mark {
                        DrillMark::None => Mark::None,
                        DrillMark::MoveTo { x, y, radius } => Mark::MoveTo {
                            x: *x,
                            y: *y,
                            radius: *radius,
                        },
                        DrillMark::Attack { targets } => Mark::Attack {
                            targets: targets.iter().filter_map(|&x| unit(x)).collect(),
                        },
                    },
                })
                .collect(),
            repeat_from: drill.repeat_from.map(|x| x as usize),
            speeds: drill.speeds.clone(),
        }
    }

    /// Whether there is anything to it: a drill with no goals, steps or aim is no drill.
    fn is_blank(&self) -> bool {
        self.goals.is_empty() && self.steps.is_empty() && self.aim.trim().is_empty()
    }

    /// The speeds the drill steps through, as a scenario keeps them: each one it can be played at
    /// once, slowest first, full speed always among them.
    pub fn saved_speeds(&self) -> Vec<f64> {
        ALL_SPEEDS
            .into_iter()
            .filter(|&speed| speed == 1.0 || self.speeds.iter().any(|&x| (x - speed).abs() < 1e-6))
            .collect()
    }

    /// The drill as a scenario saves it, or `None` for one with no goals, which a scenario can't
    /// hold. `player_index` gives the scenario index of a game player and `unit_index` the index a
    /// unit is saved at; a kill goal whose player isn't saved is left out, and so is a unit that
    /// isn't. A step left with no units to attack saves as its caption alone.
    pub fn to_scenario(
        &self,
        player_index: impl Fn(u8) -> Option<u8>,
        unit_index: impl Fn(&Target) -> Option<u32>,
    ) -> Option<ScenarioDrill> {
        let label = |label: &Option<String>| {
            label
                .as_deref()
                .map(|x| truncate_utf16(x.trim(), MAX_LABEL))
                .filter(|x| !x.is_empty())
        };
        let goals: Vec<DrillGoal> = self
            .goals
            .iter()
            .filter_map(|goal| match goal {
                Goal::Kill {
                    count,
                    player,
                    unit_type,
                    label: name,
                } => {
                    let owner = player.and_then(&player_index).filter(|&x| x != 0)?;
                    Some(DrillGoal::Kill {
                        count: (*count).clamp(1, MAX_COUNT),
                        owner,
                        unit_type: *unit_type,
                        label: label(name),
                    })
                }
                Goal::LoseAtMost {
                    count,
                    unit_type,
                    label: name,
                } => Some(DrillGoal::LoseAtMost {
                    count: (*count).min(MAX_COUNT),
                    unit_type: *unit_type,
                    label: label(name),
                }),
                Goal::Within {
                    seconds,
                    label: name,
                } => Some(DrillGoal::Within {
                    seconds: (*seconds).clamp(1, MAX_SECONDS),
                    label: label(name),
                }),
            })
            .take(MAX_GOALS)
            .collect();
        if goals.is_empty() {
            return None;
        }
        let steps: Vec<DrillStep> = self
            .steps
            .iter()
            .take(MAX_STEPS)
            .map(|step| {
                let mark = match &step.mark {
                    Mark::None => DrillMark::None,
                    Mark::MoveTo { x, y, radius } => DrillMark::MoveTo {
                        x: *x,
                        y: *y,
                        radius: (*radius).clamp(RADIUS_RANGE.0, RADIUS_RANGE.1),
                    },
                    Mark::Attack { targets } => {
                        let mut indexes: Vec<u32> = Vec::new();
                        for index in targets.iter().filter_map(&unit_index) {
                            if !indexes.contains(&index) && indexes.len() < MAX_TARGETS {
                                indexes.push(index);
                            }
                        }
                        match indexes.is_empty() {
                            true => DrillMark::None,
                            false => DrillMark::Attack { targets: indexes },
                        }
                    }
                };
                DrillStep {
                    caption: step
                        .caption
                        .as_deref()
                        .map(|x| truncate_utf16(x.trim(), MAX_LINE))
                        .filter(|x| !x.is_empty()),
                    mark,
                    wait: step.wait,
                }
            })
            .collect();
        let repeat_from = self
            .repeat_from
            .filter(|&x| x < steps.len())
            .map(|x| x as u32);
        Some(ScenarioDrill {
            aim: truncate_utf16(self.aim.trim(), MAX_LINE),
            goals,
            steps,
            repeat_from,
            speeds: self.saved_speeds(),
        })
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

/// The units an attack step is made to mark.
#[derive(Copy, Clone, Debug)]
pub enum Pick {
    /// Those the local player has selected.
    Selection,
    /// Those standing in this part of the map.
    In(MapArea),
}

/// A change to the drill being made, in map pixels.
#[derive(Clone, Debug)]
pub enum Change {
    SetAim(String),
    AddGoal(NewGoal),
    SetGoalAmount {
        goal: usize,
        amount: u32,
    },
    RemoveGoal(usize),
    /// Takes the speed at this index of the speeds a drill can have in or out.
    SetSpeed {
        speed: usize,
        on: bool,
    },
    AddMove {
        x: i32,
        y: i32,
        radius: i32,
    },
    AddAttack(Pick),
    AddCaption,
    SetCaption {
        step: usize,
        caption: String,
    },
    SetWait {
        step: usize,
        wait: bool,
    },
    SetRadius {
        step: usize,
        radius: i32,
    },
    MoveMark {
        step: usize,
        x: i32,
        y: i32,
    },
    SetTargets {
        step: usize,
        pick: Pick,
    },
    MoveStep {
        step: usize,
        up: bool,
    },
    RemoveStep(usize),
    SetRepeatFrom(Option<usize>),
}

static DRAFT: Mutex<Option<LiveDrill>> = Mutex::new(None);

/// Forgets the drill of the game before.
pub(super) fn reset_for_game_init() {
    *DRAFT.lock() = None;
}

/// Starts the drill being made from the scenario the game was started from, or with none, the
/// first time it is called once the scenario is rebuilt.
pub(super) unsafe fn start_if_due(bw: &BwScr) {
    if DRAFT.lock().is_some() || bw.game().is_null() {
        return;
    }
    let drill = unsafe { launched_drill(bw) };
    if let Some(drill) = &drill {
        info!(
            "Sandbox drill: editing \"{}\": {} goals, {} steps",
            drill.aim,
            drill.goals.len(),
            drill.steps.len()
        );
    }
    *DRAFT.lock() = Some(drill.unwrap_or_else(LiveDrill::empty));
}

/// The drill of the scenario the game was started from, as this game plays it.
pub(super) unsafe fn launched_drill(bw: &BwScr) -> Option<LiveDrill> {
    let drill = scenario::launched_scenario()?.drill.as_ref()?;
    let slot_players = scenario::slot_players();
    unsafe {
        let units: Vec<Unit> = bw.active_units().collect();
        Some(LiveDrill::from_scenario(drill, &slot_players, |index| {
            let address = scenario::rebuilt_unit(index)?;
            units
                .iter()
                .find(|&&unit| *unit as usize == address)
                .map(|&unit| Target::of(unit))
        }))
    }
}

/// The drill being made, to be played: `None` until it has a goal, which is what a rep is judged
/// against.
pub(super) fn playable() -> Option<LiveDrill> {
    let draft = DRAFT.lock();
    let drill = draft.as_ref().filter(|x| !x.goals.is_empty())?;
    Some(LiveDrill {
        speeds: drill.saved_speeds(),
        ..drill.clone()
    })
}

/// The drill being made as Save writes it. `None` for no drill, and with it whether something
/// written was left out for having no goal.
pub(super) fn for_save(
    player_index: impl Fn(u8) -> Option<u8>,
    unit_index: impl Fn(&Target) -> Option<u32>,
) -> (Option<ScenarioDrill>, bool) {
    let draft = DRAFT.lock();
    let Some(drill) = draft.as_ref() else {
        return (None, false);
    };
    match drill.to_scenario(player_index, unit_index) {
        Some(saved) => (Some(saved), false),
        None => (None, !drill.is_blank()),
    }
}

/// Whether `unit` can be marked as one to attack by a person playing as `person`: it is another
/// player's, and still on the map.
unsafe fn can_target(unit: Unit, person: u8) -> bool {
    unit.player() != person
        && unit.player() < 8
        && !is_dying_or_erased(unit)
        && !unit.id().is_subunit()
        && unit.hitpoints() > 0
}

/// The units `pick` names that an attack step can mark.
unsafe fn picked(bw: &BwScr, pick: Pick) -> Vec<Target> {
    unsafe {
        let Some(person) = control::person(bw) else {
            return Vec::new();
        };
        let units: Vec<Unit> = match pick {
            Pick::Selection => bw.client_selection().into_iter().flatten().collect(),
            Pick::In(area) => bw.active_units().filter(|&x| area.touches(x)).collect(),
        };
        units
            .into_iter()
            .filter(|&unit| can_target(unit, person))
            .map(Target::of)
            .take(MAX_TARGETS)
            .collect()
    }
}

/// Carries out `change` on the drill being made. Only an edited game changes it.
pub(super) unsafe fn apply(bw: &BwScr, change: Change) {
    if mode::mode() != mode::Mode::Edit {
        debug!("Sandbox drill: {change:?}: the game isn't edited");
        return;
    }
    let targets = unsafe {
        match change {
            Change::AddAttack(pick) | Change::SetTargets { pick, .. } => picked(bw, pick),
            _ => Vec::new(),
        }
    };
    let mut draft = DRAFT.lock();
    let Some(drill) = draft.as_mut() else {
        return;
    };
    debug!("Sandbox drill: {change:?} ({} units picked)", targets.len());
    edit(drill, change, targets);
}

/// Carries out `change` on `drill`, `targets` being the units it picked to attack, if it picks any.
fn edit(drill: &mut LiveDrill, change: Change, targets: Vec<Target>) {
    let steps = drill.steps.len();
    match change {
        Change::SetAim(aim) => drill.aim = truncate_utf16(&one_line(&aim), MAX_LINE),
        Change::AddGoal(goal) => {
            if drill.goals.len() >= MAX_GOALS {
                return;
            }
            let label = |x: Option<String>| {
                x.map(|x| truncate_utf16(x.trim(), MAX_LABEL))
                    .filter(|x| !x.is_empty())
            };
            let goal = match goal {
                NewGoal::Kill {
                    owner,
                    unit_type,
                    count,
                    label: name,
                } => Goal::Kill {
                    count: count.clamp(1, MAX_COUNT),
                    player: Some(owner),
                    unit_type,
                    label: label(name),
                },
                NewGoal::LoseAtMost {
                    unit_type,
                    count,
                    label: name,
                } => Goal::LoseAtMost {
                    count: count.min(MAX_COUNT),
                    unit_type,
                    label: label(name),
                },
                NewGoal::Within { seconds } => {
                    if drill.goals.iter().any(|x| matches!(x, Goal::Within { .. })) {
                        return;
                    }
                    Goal::Within {
                        seconds: seconds.clamp(1, MAX_SECONDS),
                        label: None,
                    }
                }
            };
            drill.goals.push(goal);
        }
        Change::SetGoalAmount { goal, amount } => match drill.goals.get_mut(goal) {
            Some(Goal::Kill { count, .. }) => *count = amount.clamp(1, MAX_COUNT),
            Some(Goal::LoseAtMost { count, .. }) => *count = amount.min(MAX_COUNT),
            Some(Goal::Within { seconds, .. }) => *seconds = amount.clamp(1, MAX_SECONDS),
            None => {}
        },
        Change::RemoveGoal(goal) => {
            if goal < drill.goals.len() {
                drill.goals.remove(goal);
            }
        }
        Change::SetSpeed { speed, on } => {
            let Some(&speed) = ALL_SPEEDS.get(speed) else {
                return;
            };
            let mut speeds = drill.saved_speeds();
            speeds.retain(|&x| x != speed);
            if on || speed == 1.0 {
                speeds.push(speed);
            }
            speeds.sort_by(f64::total_cmp);
            drill.speeds = speeds;
        }
        Change::AddMove { x, y, radius } => add_step(
            drill,
            Mark::MoveTo {
                x,
                y,
                radius: radius.clamp(RADIUS_RANGE.0, RADIUS_RANGE.1),
            },
        ),
        Change::AddAttack(_) => {
            if !targets.is_empty() {
                add_step(drill, Mark::Attack { targets });
            }
        }
        Change::AddCaption => add_step(drill, Mark::None),
        Change::SetCaption { step, caption } => {
            if let Some(step) = drill.steps.get_mut(step) {
                let caption = truncate_utf16(&one_line(&caption), MAX_LINE);
                step.caption = (!caption.is_empty()).then_some(caption);
            }
        }
        Change::SetWait { step, wait } => {
            if let Some(step) = drill.steps.get_mut(step) {
                step.wait = wait;
            }
        }
        Change::SetRadius { step, radius } => {
            if let Some(Step {
                mark: Mark::MoveTo { radius: r, .. },
                ..
            }) = drill.steps.get_mut(step)
            {
                *r = radius.clamp(RADIUS_RANGE.0, RADIUS_RANGE.1);
            }
        }
        Change::MoveMark { step, x, y } => {
            if let Some(Step {
                mark: Mark::MoveTo { x: mx, y: my, .. },
                ..
            }) = drill.steps.get_mut(step)
            {
                *mx = x;
                *my = y;
            }
        }
        Change::SetTargets { step, .. } => {
            // A caption-only step given targets becomes an attack step; a move step keeps its
            // circle.
            if let Some(step) = drill.steps.get_mut(step)
                && !targets.is_empty()
                && !matches!(step.mark, Mark::MoveTo { .. })
            {
                step.mark = Mark::Attack { targets };
            }
        }
        Change::MoveStep { step, up } => {
            let other = match up {
                true => step.checked_sub(1),
                false => Some(step + 1).filter(|&x| x < steps),
            };
            if let Some(other) = other
                && step < steps
            {
                drill.steps.swap(step, other);
                // What comes after the last step stays with the step it named.
                drill.repeat_from = drill.repeat_from.map(|x| match x {
                    x if x == step => other,
                    x if x == other => step,
                    x => x,
                });
            }
        }
        Change::RemoveStep(step) => {
            if step < steps {
                drill.steps.remove(step);
                drill.repeat_from = match drill.repeat_from {
                    Some(x) if x == step => None,
                    Some(x) if x > step => Some(x - 1),
                    other => other,
                };
            }
        }
        Change::SetRepeatFrom(from) => drill.repeat_from = from.filter(|&x| x < steps),
    }
}

fn add_step(drill: &mut LiveDrill, mark: Mark) {
    if drill.steps.len() < MAX_STEPS {
        drill.steps.push(Step {
            caption: None,
            mark,
            wait: false,
        });
    }
}

/// `text` on one line: a line break or a tab, which a line of a drill can't hold, read as a space,
/// and any other control character left out.
fn one_line(text: &str) -> String {
    text.chars()
        .filter_map(|c| match c {
            '\r' | '\n' | '\t' => Some(' '),
            c if c.is_control() => None,
            c => Some(c),
        })
        .collect()
}

/// Drops every unit an attack step marks that isn't on the map any more. Only while the game is
/// edited: what Test or a rep kills is put back when it ends.
pub(super) unsafe fn drop_gone_targets(bw: &BwScr) {
    if mode::mode() != mode::Mode::Edit {
        return;
    }
    let mut draft = DRAFT.lock();
    let Some(drill) = draft.as_mut() else {
        return;
    };
    let marks_any = drill
        .steps
        .iter()
        .any(|x| matches!(&x.mark, Mark::Attack { targets } if !targets.is_empty()));
    if !marks_any {
        return;
    }
    unsafe {
        // A unit loaded in a transport is kept: it is marked again once it is unloaded.
        let alive: Vec<Unit> = super::units_with_loaded(bw)
            .into_iter()
            .filter(|&unit| !is_dying_or_erased(unit))
            .collect();
        for (index, step) in drill.steps.iter_mut().enumerate() {
            if let Mark::Attack { targets } = &mut step.mark {
                let before = targets.len();
                targets.retain(|target| alive.iter().any(|&unit| target.is(unit)));
                if targets.len() != before {
                    info!(
                        "Sandbox drill: step {index} lost {} of its {before} units to attack",
                        before - targets.len()
                    );
                }
            }
        }
    }
}

/// One goal of the drill being made, as its inspector shows it.
#[derive(Clone, Debug)]
pub struct GoalDraft {
    pub kind: super::GoalKind,
    pub owner: Option<u8>,
    pub label: Option<String>,
    pub amount: u32,
    /// For a Kill goal, how many units it counts are on the map now.
    pub available: Option<u32>,
}

/// What a step marks, in map pixels: the units to attack where they stand now, each with how far
/// its body reaches.
#[derive(Clone, Debug)]
pub enum MarkDraft {
    None,
    MoveTo { x: i32, y: i32, radius: i32 },
    Attack { targets: Vec<(i32, i32, i32)> },
}

#[derive(Clone, Debug)]
pub struct StepDraft {
    pub caption: String,
    pub wait: bool,
    pub mark: MarkDraft,
}

/// The drill being made, as the builder's inspectors show it.
#[derive(Clone, Debug)]
pub struct DraftPanel {
    pub aim: String,
    pub goals: Vec<GoalDraft>,
    pub steps: Vec<StepDraft>,
    pub repeat_from: Option<usize>,
    pub speeds: Vec<f64>,
}

/// How far the body of a unit of `id` reaches from where it stands, in map pixels.
pub(super) fn body_reach(id: UnitId) -> i32 {
    let body = id.dimensions();
    i32::from(body.left.max(body.right).max(body.top).max(body.bottom))
}

/// What the builder shows of the drill being made.
pub(super) unsafe fn panel(bw: &BwScr) -> Option<DraftPanel> {
    let draft = DRAFT.lock();
    let drill = draft.as_ref()?;
    unsafe {
        let units: Vec<Unit> = match drill
            .steps
            .iter()
            .any(|x| matches!(x.mark, Mark::Attack { .. }))
        {
            true => bw.active_units().collect(),
            false => Vec::new(),
        };
        let on_map: Vec<Unit> = match drill.goals.iter().any(|x| matches!(x, Goal::Kill { .. })) {
            true => super::units_with_loaded(bw)
                .into_iter()
                .filter(|&x| !is_dying_or_erased(x))
                .collect(),
            false => Vec::new(),
        };
        Some(DraftPanel {
            aim: drill.aim.clone(),
            goals: drill
                .goals
                .iter()
                .map(|goal| match goal {
                    Goal::Kill {
                        count,
                        player,
                        unit_type,
                        label,
                    } => GoalDraft {
                        kind: super::GoalKind::Kill,
                        owner: *player,
                        label: label.clone(),
                        amount: *count,
                        available: player.map(|player| {
                            on_map
                                .iter()
                                .filter(|unit| {
                                    unit.player() == player
                                        && unit_type.is_none_or(|x| unit.id().0 == x)
                                        && !unit.id().is_subunit()
                                        && !unit.is_hallucination()
                                })
                                .count() as u32
                        }),
                    },
                    Goal::LoseAtMost { count, label, .. } => GoalDraft {
                        kind: super::GoalKind::Lost,
                        owner: None,
                        label: label.clone(),
                        amount: *count,
                        available: None,
                    },
                    Goal::Within { seconds, label } => GoalDraft {
                        kind: super::GoalKind::Time,
                        owner: None,
                        label: label.clone(),
                        amount: *seconds,
                        available: None,
                    },
                })
                .collect(),
            steps: drill
                .steps
                .iter()
                .map(|step| StepDraft {
                    caption: step.caption.clone().unwrap_or_default(),
                    wait: step.wait,
                    mark: match &step.mark {
                        Mark::None => MarkDraft::None,
                        Mark::MoveTo { x, y, radius } => MarkDraft::MoveTo {
                            x: *x,
                            y: *y,
                            radius: *radius,
                        },
                        Mark::Attack { targets } => MarkDraft::Attack {
                            targets: targets
                                .iter()
                                .filter_map(|target| {
                                    let unit = units.iter().find(|&&x| target.is(x))?;
                                    let position = unit.position();
                                    Some((
                                        i32::from(position.x),
                                        i32::from(position.y),
                                        body_reach(unit.id()),
                                    ))
                                })
                                .collect(),
                        },
                    },
                })
                .collect(),
            repeat_from: drill.repeat_from,
            speeds: drill.saved_speeds(),
        })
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

    fn target(address: usize) -> Target {
        Target {
            address,
            unit_type: 0,
            player: 1,
        }
    }

    fn sample() -> ScenarioDrill {
        let file = include_str!("../../../../common/sandbox/scenario-drill-sample.json");
        let scenario: crate::sandbox_scenario::Scenario = serde_json::from_str(file).unwrap();
        scenario.drill.unwrap()
    }

    #[test]
    fn a_drill_comes_back_as_it_was_saved() {
        let drill = sample();
        // Slot 1 plays as game player 4, and unit `i` is at address 1000 + i.
        let slots = [Some(0), Some(4)];
        let live = LiveDrill::from_scenario(&drill, &slots, |i| Some(target(1000 + i as usize)));
        assert!(matches!(
            live.goals[0],
            Goal::Kill {
                player: Some(4),
                ..
            }
        ));
        let saved = live
            .to_scenario(
                |player| [0, 4].iter().position(|&x| x == player).map(|x| x as u8),
                |target| Some((target.address - 1000) as u32),
            )
            .unwrap();
        assert_eq!(saved, drill);
    }

    #[test]
    fn a_drill_saves_its_units_by_their_new_indexes() {
        let drill = sample();
        let live = LiveDrill::from_scenario(&drill, &[Some(0), Some(1)], |i| {
            Some(target(1000 + i as usize))
        });
        // Every other unit is saved, at twice its old index plus one.
        let saved = live
            .to_scenario(Some, |target| {
                let old = (target.address - 1000) as u32;
                old.is_multiple_of(2).then_some(old * 2 + 1)
            })
            .unwrap();
        let DrillMark::Attack { targets } = &saved.steps[1].mark else {
            panic!("{:?}", saved.steps[1].mark);
        };
        assert_eq!(targets, &[1, 5, 9, 13]);
    }

    #[test]
    fn a_drill_without_goals_saves_as_none() {
        let mut live = LiveDrill::empty();
        live.aim = "Split".into();
        live.steps.push(Step {
            caption: Some("Go".into()),
            mark: Mark::None,
            wait: false,
        });
        assert_eq!(live.to_scenario(Some, |_| Some(0)), None);
        assert!(!live.is_blank());
        assert!(LiveDrill::empty().is_blank());
    }

    #[test]
    fn a_caption_step_given_targets_becomes_an_attack_and_a_move_keeps_its_circle() {
        let mut live = LiveDrill::empty();
        live.steps.push(Step {
            caption: Some("Focus".into()),
            mark: Mark::None,
            wait: true,
        });
        let circle = Mark::MoveTo {
            x: 10,
            y: 20,
            radius: 48,
        };
        live.steps.push(Step {
            caption: None,
            mark: circle.clone(),
            wait: false,
        });
        for step in 0..2 {
            edit(
                &mut live,
                Change::SetTargets {
                    step,
                    pick: Pick::Selection,
                },
                vec![target(7)],
            );
        }
        assert_eq!(
            live.steps[0].mark,
            Mark::Attack {
                targets: vec![target(7)]
            }
        );
        assert_eq!(live.steps[0].caption.as_deref(), Some("Focus"));
        assert!(live.steps[0].wait);
        assert_eq!(live.steps[1].mark, circle);
    }

    #[test]
    fn a_kill_goal_never_counts_the_local_player() {
        let mut live = LiveDrill::empty();
        live.goals.push(Goal::Kill {
            count: 3,
            player: Some(0),
            unit_type: None,
            label: None,
        });
        assert_eq!(live.to_scenario(Some, |_| Some(0)), None);
    }

    #[test]
    fn a_step_with_no_units_left_saves_as_its_caption() {
        let mut live = LiveDrill::empty();
        live.goals.push(Goal::Within {
            seconds: 0,
            label: None,
        });
        live.steps.push(Step {
            caption: Some("  Focus the tank  ".into()),
            mark: Mark::Attack {
                targets: vec![target(1)],
            },
            wait: true,
        });
        live.repeat_from = Some(3);
        let saved = live.to_scenario(Some, |_| None).unwrap();
        assert_eq!(saved.steps[0].mark, DrillMark::None);
        assert_eq!(saved.steps[0].caption.as_deref(), Some("Focus the tank"));
        assert_eq!(saved.repeat_from, None);
        assert_eq!(
            saved.goals[0],
            DrillGoal::Within {
                seconds: 1,
                label: None
            }
        );
        assert_eq!(saved.speeds, [0.5, 1.0]);
    }

    #[test]
    fn full_speed_is_always_one_of_a_drills_speeds() {
        let mut live = LiveDrill::empty();
        edit(
            &mut live,
            Change::SetSpeed {
                speed: 2,
                on: false,
            },
            Vec::new(),
        );
        assert_eq!(live.saved_speeds(), [0.5, 1.0]);
        edit(
            &mut live,
            Change::SetSpeed { speed: 0, on: true },
            Vec::new(),
        );
        edit(
            &mut live,
            Change::SetSpeed {
                speed: 1,
                on: false,
            },
            Vec::new(),
        );
        assert_eq!(live.saved_speeds(), [0.25, 1.0]);
        live.speeds = vec![0.5];
        assert_eq!(live.saved_speeds(), [0.5, 1.0]);
    }

    #[test]
    fn moving_and_removing_steps_keeps_the_repeat_on_its_step() {
        let mut live = LiveDrill::empty();
        for _ in 0..3 {
            edit(&mut live, Change::AddCaption, Vec::new());
        }
        edit(&mut live, Change::SetRepeatFrom(Some(1)), Vec::new());
        edit(
            &mut live,
            Change::MoveStep { step: 1, up: true },
            Vec::new(),
        );
        assert_eq!(live.repeat_from, Some(0));
        edit(
            &mut live,
            Change::MoveStep { step: 0, up: true },
            Vec::new(),
        );
        assert_eq!(live.repeat_from, Some(0));
        edit(&mut live, Change::RemoveStep(2), Vec::new());
        assert_eq!(live.repeat_from, Some(0));
        edit(&mut live, Change::RemoveStep(0), Vec::new());
        assert_eq!(live.repeat_from, None);
        edit(&mut live, Change::SetRepeatFrom(Some(5)), Vec::new());
        assert_eq!(live.repeat_from, None);
    }

    #[test]
    fn a_line_keeps_no_control_characters() {
        assert_eq!(one_line("a\tb\r\nc\u{8}d"), "a b  cd");
    }

    #[test]
    fn edits_keep_to_what_a_scenario_holds() {
        let mut live = LiveDrill::empty();
        edit(
            &mut live,
            Change::SetAim(format!("{}\nmore", "a".repeat(200))),
            Vec::new(),
        );
        assert_eq!(live.aim.len(), MAX_LINE);
        for _ in 0..10 {
            edit(
                &mut live,
                Change::AddGoal(NewGoal::LoseAtMost {
                    unit_type: None,
                    count: 99_999,
                    label: Some("x".repeat(40)),
                }),
                Vec::new(),
            );
        }
        assert_eq!(live.goals.len(), MAX_GOALS);
        assert!(matches!(
            &live.goals[0],
            Goal::LoseAtMost { count: MAX_COUNT, label: Some(label), .. } if label.len() == MAX_LABEL
        ));
        edit(&mut live, Change::RemoveGoal(0), Vec::new());
        edit(
            &mut live,
            Change::AddGoal(NewGoal::Within { seconds: 60 }),
            Vec::new(),
        );
        assert_eq!(live.goals.len(), MAX_GOALS);
        for _ in 0..40 {
            edit(&mut live, Change::AddCaption, Vec::new());
        }
        assert_eq!(live.steps.len(), MAX_STEPS);
        edit(&mut live, Change::AddAttack(Pick::Selection), Vec::new());
        assert_eq!(live.steps.len(), MAX_STEPS);
        edit(
            &mut live,
            Change::SetRadius {
                step: 0,
                radius: 9000,
            },
            Vec::new(),
        );
        assert_eq!(live.steps[0].mark, Mark::None);
    }
}
