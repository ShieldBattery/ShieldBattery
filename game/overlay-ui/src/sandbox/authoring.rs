//! Making the scenario's drill in the builder: its aim, goals and speeds under the Goals tool, and
//! its coaching under the Coach tool, a step at a time.
//!
//! The host keeps the drill being made (see [`DrillDraftView`]); every change asked for here goes
//! out as a [`DrillEdit`] and comes back on a later frame's view. What is the controls' own is kept
//! in an [`Authoring`]: the step picked, a tool armed to place a circle or pick the units to attack,
//! a goal being set up before it is added, and the text of the field being typed in.
//!
//! Everything here keeps to what a scenario file can hold (`common/sandbox/scenario.ts`): how many
//! goals and steps a drill has, how long its lines are, and which speeds it steps through.

use egui::{
    Area, Color32, Context, Frame, Id, Key, Margin, Order, Pos2, Rect, Response, Sense, Shape,
    Stroke, StrokeKind, TextEdit, Ui, Vec2, pos2, vec2,
};

use super::drill::{goal_rule, speed_text};
use super::icons::{Icon, paint_icon};
use super::inspector::{CHIP_ROW, chip_rows, choice_chip, note, section};
use super::{
    ChipSpec, DrillGoalView, GoalKind, GoalState, SandboxCommand, SandboxView, Tool, chip, hint,
    row,
};
use crate::colors::{AMBER10, AMBER60, BLUE60, BLUE80, BLUE99};
use crate::kit::text::{self, BodyWeight};
use crate::kit::{theme, widgets};
use crate::{tr, tr_plural};

/// The most goals a drill can have.
pub const MAX_GOALS: usize = 8;
/// The most steps a drill's coaching can have.
pub const MAX_STEPS: usize = 32;
/// The longest a drill's aim or a step's caption can be, in UTF-16 code units as the app counts.
pub const MAX_LINE: usize = 120;
/// The longest a goal's label can be.
pub const MAX_LABEL: usize = 24;
/// The most units a goal can count.
pub const MAX_COUNT: u32 = 3400;
/// The longest a drill's time limit can be, in seconds.
pub const MAX_SECONDS: u32 = 3600;
/// The speeds a drill can step through, slowest first, as multiples of full speed. Full speed is
/// always one of a drill's.
pub const DRILL_SPEEDS: [f32; 3] = [0.25, 0.5, 1.0];
/// The radii a step's circle steps through, in map pixels.
pub const RADIUS_STEPS: [u32; 9] = [32, 48, 64, 80, 96, 112, 128, 144, 160];
/// The radius a step's circle is placed with.
pub const DEFAULT_RADIUS: u32 = 48;
/// The time limit a new one starts at, in seconds.
const DEFAULT_SECONDS: u32 = 60;

/// The drill being made, as the host keeps it.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct DrillDraftView {
    pub aim: String,
    pub goals: Vec<DraftGoalView>,
    pub steps: Vec<DraftStepView>,
    /// The step the coaching goes back to once the last is done, or `None` to stop.
    pub repeat_from: Option<usize>,
    /// The speeds the reps step through, slowest first.
    pub speeds: Vec<f32>,
}

impl DrillDraftView {
    /// Whether the drill can be played: a rep of it can end, on a Kill goal met or its time limit
    /// reached.
    pub fn playable(&self) -> bool {
        self.goals
            .iter()
            .any(|x| matches!(x.kind, GoalKind::Kill | GoalKind::Time))
    }

    fn has_time_limit(&self) -> bool {
        self.goals.iter().any(|x| x.kind == GoalKind::Time)
    }
}

/// One goal of the drill being made.
#[derive(Clone, Debug, PartialEq)]
pub struct DraftGoalView {
    pub kind: GoalKind,
    /// The player whose units a Kill goal counts.
    pub owner: Option<u8>,
    pub label: Option<String>,
    /// The units to kill or that may be lost, or a time limit's seconds.
    pub amount: u32,
    /// For a Kill goal, how many units it counts are on the map now, those loaded in a transport
    /// included.
    pub available: Option<u32>,
}

impl DraftGoalView {
    /// The goal as the start card words it.
    fn rule(&self) -> String {
        goal_rule(&DrillGoalView {
            kind: self.kind,
            label: self.label.clone(),
            value: 0,
            target: self.amount,
            state: GoalState::Pending,
        })
    }
}

/// One step of the coaching being made.
#[derive(Clone, Debug, PartialEq)]
pub struct DraftStepView {
    pub caption: String,
    /// Whether the game holds still once the step comes up, until the player does it.
    pub wait: bool,
    pub mark: DraftMark,
}

/// What a step marks, in the overlay's points.
#[derive(Clone, Debug, PartialEq)]
pub enum DraftMark {
    /// Nothing: the caption alone.
    None,
    /// A circle to move into: its center on screen, its radius in map pixels and in points.
    Move {
        at: Pos2,
        radius: u32,
        radius_points: f32,
    },
    /// Units to attack: where each one still on the map stands on screen, and how far its body
    /// reaches.
    Attack { targets: Vec<(Pos2, f32)> },
}

impl DraftMark {
    fn kind_label(&self) -> String {
        match self {
            DraftMark::None => tr!("sandbox.drillStepCaptionOnly", "Caption only"),
            DraftMark::Move { .. } => tr!("sandbox.drillStepMove", "Move here"),
            DraftMark::Attack { .. } => tr!("sandbox.drillStepAttack", "Attack"),
        }
    }

    /// Whether this attack step has lost every unit it marked.
    fn no_targets(&self) -> bool {
        matches!(self, DraftMark::Attack { targets } if targets.is_empty())
    }
}

/// How many units of a kind one player has on the map, for a goal to count.
#[derive(Clone, Debug, PartialEq)]
pub struct RosterEntry {
    pub owner: u8,
    pub unit_type: u16,
    /// What the game calls the kind, in the game's language.
    pub name: String,
    pub count: u32,
}

/// A change to the drill being made.
#[derive(Clone, PartialEq, Eq, Debug)]
pub enum DrillEdit {
    SetAim(String),
    AddGoal(NewGoal),
    /// Sets a goal's count, or a time limit's seconds.
    SetGoalAmount {
        goal: usize,
        amount: u32,
    },
    RemoveGoal(usize),
    /// Takes the speed at this index of [`DRILL_SPEEDS`] into the drill or out of it.
    SetSpeed {
        speed: usize,
        on: bool,
    },
    AddStep(NewStep),
    SetCaption {
        step: usize,
        caption: String,
    },
    SetWait {
        step: usize,
        wait: bool,
    },
    /// Sets a move step's radius, in map pixels.
    SetRadius {
        step: usize,
        radius: u32,
    },
    /// Moves a move step's circle to the screen point `to`, in the overlay's points.
    MoveMark {
        step: usize,
        to: Pos2,
    },
    /// Makes the units `pick` names the ones an attack step marks.
    SetTargets {
        step: usize,
        pick: TargetPick,
    },
    /// Moves a step one place earlier (`up`) or later.
    MoveStep {
        step: usize,
        up: bool,
    },
    RemoveStep(usize),
    SetRepeatFrom(Option<usize>),
}

/// A goal to add.
#[derive(Clone, PartialEq, Eq, Debug)]
pub enum NewGoal {
    Kill {
        owner: u8,
        unit_type: Option<u16>,
        count: u32,
        label: Option<String>,
    },
    LoseAtMost {
        unit_type: Option<u16>,
        count: u32,
        label: Option<String>,
    },
    Within {
        seconds: u32,
    },
}

/// A step to add.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum NewStep {
    /// Move into a circle of `radius` map pixels around the screen point `at`.
    MoveTo {
        at: Pos2,
        radius: u32,
    },
    Attack(TargetPick),
    /// Only a caption.
    Caption,
}

/// Which units an attack step marks: those of another player that are selected, or that stand
/// inside a screen rect, in the overlay's points.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum TargetPick {
    Selection,
    In(Rect),
}

/// What a press on the map does while the Coach tool waits for one.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub(super) enum Arm {
    /// Places a new move step's circle.
    PlaceMove,
    /// Picks the units to attack, for a new step (`None`) or for the step at this index.
    PickTargets { step: Option<usize> },
}

/// A goal being set up before it is added.
#[derive(Clone, Debug, PartialEq)]
struct GoalForm {
    kind: GoalKind,
    owner: Option<u8>,
    unit_type: Option<u16>,
    amount: u32,
}

/// The authoring controls' own state.
#[derive(Default)]
pub(super) struct Authoring {
    /// The step picked in the list or on the map.
    pub(super) step: Option<usize>,
    pub(super) arm: Option<Arm>,
    goal_form: Option<GoalForm>,
    /// The text field being typed in, and what it holds.
    editing: Option<(Id, String)>,
    /// A step's circle being dragged: the step, and where the pointer is from its center.
    pub(super) drag: Option<(usize, Vec2)>,
    /// Where a box picking units started.
    pub(super) box_origin: Option<Pos2>,
    /// Whether the inspector is to scroll the picked step's editor into view when it next draws
    /// it.
    pub(super) reveal_step: bool,
    /// How many steps the drill had as of the last view.
    steps_seen: usize,
}

impl Authoring {
    /// Lets go of whatever `Esc` lets go of first: an armed map, then a goal being set up.
    pub(super) fn escape(&mut self) -> bool {
        if self.arm.take().is_some() {
            self.box_origin = None;
            return true;
        }
        self.goal_form.take().is_some()
    }

    /// Lets go of everything a tool or mode change ends.
    pub(super) fn reset(&mut self) {
        self.arm = None;
        self.goal_form = None;
        self.drag = None;
        self.box_origin = None;
        self.editing = None;
    }

    /// Keeps the step picked to the drill's `steps`. A step picked as it is being added stays
    /// picked until the view has it; one past the last once steps went away is let go of.
    pub(super) fn steps_changed(&mut self, steps: usize) {
        if steps < self.steps_seen && self.step.is_some_and(|x| x >= steps) {
            self.step = steps.checked_sub(1);
        }
        self.steps_seen = steps;
    }

    /// Picks the step at `index` and lets go of what was armed for another.
    pub(super) fn pick_step(&mut self, index: usize) {
        if self.step != Some(index) {
            self.arm = None;
            self.step = Some(index);
            self.reveal_step = true;
        }
    }
}

/// `text` cut to `max` UTF-16 code units, at a character boundary.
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

/// The name a goal labels a kind of unit with: the game's name for it without the race it starts
/// with, cut to the longest label a scenario holds.
fn unit_label(view: &SandboxView, unit_type: u16) -> Option<String> {
    let name = match view.unit(unit_type) {
        Some(unit) => unit.name.clone(),
        None => {
            let full = view
                .roster
                .iter()
                .find(|x| x.unit_type == unit_type)?
                .name
                .clone();
            match full.split_once(' ') {
                Some((race, rest))
                    if ["Terran", "Zerg", "Protoss"].contains(&race) && !rest.trim().is_empty() =>
                {
                    rest.trim().to_string()
                }
                _ => full,
            }
        }
    };
    let name = truncate_utf16(name.trim(), MAX_LABEL);
    (!name.is_empty()).then_some(name)
}

/// The name of a kind of unit in the roster, for the chips that pick one.
fn roster_name(view: &SandboxView, entry: &RosterEntry) -> String {
    unit_label(view, entry.unit_type).unwrap_or_else(|| entry.name.clone())
}

/// How many units of `unit_type` (or of any kind) `owner` has on the map.
fn roster_count(view: &SandboxView, owner: u8, unit_type: Option<u16>) -> u32 {
    view.roster
        .iter()
        .filter(|x| x.owner == owner && unit_type.is_none_or(|t| t == x.unit_type))
        .map(|x| x.count)
        .sum()
}

/// A time limit stepped once from `seconds`: by 5 seconds up to two minutes, by 15 up to ten, and
/// by a minute after.
pub fn step_seconds(seconds: u32, delta: i32) -> u32 {
    let step = |s: u32| match s {
        0..120 => 5,
        120..600 => 15,
        _ => 60,
    };
    match delta.signum() {
        1 => (seconds + step(seconds)).min(MAX_SECONDS),
        -1 => seconds
            .saturating_sub(step(seconds.saturating_sub(1)))
            .max(5),
        _ => seconds,
    }
}

/// `seconds` as minutes and seconds.
fn clock(seconds: u32) -> String {
    format!("{}:{:02}", seconds / 60, seconds % 60)
}

/// A count stepped once from `count`, kept between `min` and the most a goal can count.
fn step_count(count: u32, delta: i32, min: u32) -> u32 {
    match delta.signum() {
        1 => (count + 1).min(MAX_COUNT),
        -1 => count.saturating_sub(1).max(min),
        _ => count,
    }
}

/// A radius stepped once along [`RADIUS_STEPS`] from `radius`.
pub fn step_radius(radius: u32, delta: i32) -> u32 {
    match delta.signum() {
        1 => RADIUS_STEPS
            .iter()
            .copied()
            .find(|&x| x > radius)
            .unwrap_or(radius.max(RADIUS_STEPS[RADIUS_STEPS.len() - 1])),
        -1 => RADIUS_STEPS
            .iter()
            .rev()
            .copied()
            .find(|&x| x < radius)
            .unwrap_or(radius.min(RADIUS_STEPS[0])),
        _ => radius,
    }
}

/// `text` on one line: a line break or a tab read as a space, and any other control character left
/// out.
fn one_line(text: &str) -> String {
    text.chars()
        .filter_map(|c| match c {
            '\r' | '\n' | '\t' => Some(' '),
            c if c.is_control() => None,
            c => Some(c),
        })
        .collect()
}

/// A one-line text field in the kit's chip outline, lit in the kit's blue while it has the
/// keyboard. Its text wraps rather than scrolling. `Enter` and `Esc` leave it.
///
/// While it has the keyboard it keeps its own copy of the text in `editing`, so a host that answers
/// a frame late never takes back what was typed. Returns the text on the frame it was changed.
fn text_field(
    ui: &mut Ui,
    id: Id,
    editing: &mut Option<(Id, String)>,
    value: &str,
    placeholder: &str,
    max: usize,
) -> Option<String> {
    let before = match editing {
        Some((editing_id, text)) if *editing_id == id => text.clone(),
        _ => value.to_string(),
    };
    let mut text = before.clone();
    let spec = text::body(14.0, BodyWeight::Regular);
    let placeholder = text::body(14.0, BodyWeight::Regular)
        .with_color(theme::TEXT_DIM)
        .job(placeholder);
    let corner_radius = theme::radius(theme::RADIUS_CHIP);
    let width = ui.available_width();
    let frame = Frame::NONE
        .fill(theme::alpha(crate::colors::BLUE10, 0.6))
        .corner_radius(corner_radius)
        .inner_margin(Margin::symmetric(8, 6))
        .show(ui, |ui| {
            ui.set_width(width - 16.0);
            ui.add(
                TextEdit::multiline(&mut text)
                    .id(id)
                    .frame(Frame::NONE)
                    .desired_rows(1)
                    .desired_width(f32::INFINITY)
                    .return_key(None)
                    .char_limit(max)
                    .font(spec.font.clone())
                    .text_color(spec.color)
                    .hint_text(placeholder),
            )
        });
    let field = frame.inner;
    let focused = field.has_focus();
    let edge = if focused {
        BLUE80
    } else if field.hovered() {
        theme::alpha(BLUE80, 0.5)
    } else {
        theme::CHIP_STROKE
    };
    ui.painter().add(Shape::rect_stroke(
        frame.response.rect,
        corner_radius,
        Stroke::new(theme::HAIRLINE, edge),
        StrokeKind::Inside,
    ));
    // A line of the drill can't hold a line break or a tab, and a paste could bring one.
    if text.contains(char::is_control) {
        text = one_line(&text);
    }
    // Counted as the app counts, which a character outside the basic plane counts twice in.
    if text.encode_utf16().count() > max {
        text = truncate_utf16(&text, max);
    }
    if focused && ui.input(|input| input.key_pressed(Key::Enter)) {
        ui.memory_mut(|memory| memory.surrender_focus(id));
    }
    let changed = text != before;
    match focused {
        true => *editing = Some((id, text.clone())),
        false => {
            if editing.as_ref().is_some_and(|x| x.0 == id) {
                *editing = None;
            }
        }
    }
    changed.then_some(text)
}

/// A row that names a part of the drill and how much it has, opening it when clicked.
fn summary_row(ui: &mut Ui, id: Id, icon: Icon, label: &str, value: &str) -> Response {
    let (rect, _) = ui.allocate_exact_size(vec2(ui.available_width(), 34.0), Sense::hover());
    let response = ui.interact(rect, id, Sense::click());
    let corner_radius = theme::radius(theme::RADIUS_CHIP);
    ui.painter().add(Shape::rect_stroke(
        rect,
        corner_radius,
        Stroke::new(theme::HAIRLINE, theme::CHIP_STROKE),
        StrokeKind::Inside,
    ));
    widgets::state_overlay(ui, &response, rect, corner_radius);
    widgets::focus_ring(ui, &response, rect, corner_radius);
    let color = match response.hovered() {
        true => theme::TEXT_PRIMARY,
        false => theme::TEXT_SECONDARY,
    };
    paint_icon(
        ui.painter(),
        pos2(rect.left() + 18.0, rect.center().y),
        18.0,
        icon,
        color,
    );
    let label_spec = text::body(14.0, BodyWeight::Medium).with_color(color);
    let label = label_spec.galley(ui, label);
    ui.painter().galley(
        pos2(rect.left() + 34.0, rect.center().y - label.size().y * 0.5),
        label,
        label_spec.color,
    );
    let value_spec = text::body(13.0, BodyWeight::Regular).with_color(theme::TEXT_DIM);
    let value = value_spec.galley(ui, value);
    let chevron = pos2(rect.right() - 14.0, rect.center().y);
    ui.painter().add(Shape::line(
        vec![
            chevron + vec2(-3.0, -5.0),
            chevron + vec2(2.0, 0.0),
            chevron + vec2(-3.0, 5.0),
        ],
        Stroke::new(1.4, color),
    ));
    ui.painter().galley(
        pos2(
            rect.right() - 26.0 - value.size().x,
            rect.center().y - value.size().y * 0.5,
        ),
        value,
        value_spec.color,
    );
    response
}

/// The drill's part of the scenario view: how many goals and steps it has, each row opening the
/// tool that makes them. Returns the tool asked for.
pub(super) fn summary(ui: &mut Ui, view: &SandboxView) -> Option<Tool> {
    let draft = view.drill_draft.as_ref()?;
    section(ui, &tr!("sandbox.drillSection", "Drill"));
    let none = tr!("sandbox.drillNoneYet", "None yet");
    let goals = match draft.goals.len() {
        0 => none.clone(),
        count => tr_plural!(
            "sandbox.drillGoalCount",
            count as u64,
            one = "{{count}} goal",
            other = "{{count}} goals"
        ),
    };
    let steps = match draft.steps.len() {
        0 => none,
        count => tr_plural!(
            "sandbox.drillStepCount",
            count as u64,
            one = "{{count}} step",
            other = "{{count}} steps"
        ),
    };
    let mut picked = None;
    let goals_row = summary_row(
        ui,
        Id::new("sb_drill_summary_goals"),
        Icon::Goals,
        &tr!("sandbox.drillGoals", "Goals"),
        &goals,
    );
    if goals_row.clicked() {
        picked = Some(Tool::Goals);
    }
    let steps_row = summary_row(
        ui,
        Id::new("sb_drill_summary_coaching"),
        Icon::Coach,
        &tr!("sandbox.drillCoaching", "Coaching"),
        &steps,
    );
    if steps_row.clicked() {
        picked = Some(Tool::Coach);
    }
    picked
}

/// Why the drill can't be made in this game.
fn unavailable(ui: &mut Ui) {
    note(
        ui,
        &tr!(
            "sandbox.drillUnavailableHere",
            "This game can't be saved as a scenario, so it can't hold a drill."
        ),
    );
}

/// The Goals tool's inspector: the drill's aim, its goals and the speeds it steps through.
pub(super) fn goals(
    ui: &mut Ui,
    authoring: &mut Authoring,
    view: &SandboxView,
    asked: &mut Vec<SandboxCommand>,
) {
    let Some(draft) = &view.drill_draft else {
        unavailable(ui);
        return;
    };
    let mut edit = |edit: DrillEdit| asked.push(SandboxCommand::Drill(edit));
    section(ui, &tr!("sandbox.drillAim", "Aim"));
    if let Some(aim) = text_field(
        ui,
        Id::new("sb_drill_aim"),
        &mut authoring.editing,
        &draft.aim,
        &tr!("sandbox.drillAimPlaceholder", "What the drill practises"),
        MAX_LINE,
    ) {
        edit(DrillEdit::SetAim(aim));
    }

    section(ui, &tr!("sandbox.drillGoals", "Goals"));
    if draft.goals.is_empty() {
        note(
            ui,
            &tr!(
                "sandbox.drillNoGoals",
                "No goals yet. A drill needs one to be played or saved."
            ),
        );
    }
    for (index, goal) in draft.goals.iter().enumerate() {
        goal_row(ui, view, index, goal, &mut edit);
    }
    if !draft.goals.is_empty() && !draft.goals.iter().any(|x| x.kind == GoalKind::Kill) {
        match draft.has_time_limit() {
            true => note(
                ui,
                &tr!(
                    "sandbox.drillPassesAtTimeLimit",
                    "With no Kill goal, a rep passes once its time limit is reached with no other \
                     goal failed."
                ),
            ),
            false => {
                let width = ui.available_width();
                ui.label(
                    text::body(12.5, BodyWeight::Regular)
                        .with_color(theme::TEXT_WARNING)
                        .job_wrapped(
                            &tr!(
                                "sandbox.drillNoEnd",
                                "A rep can't end without a Kill goal or a time limit. Add one to \
                                 play or save the drill."
                            ),
                            width,
                        ),
                );
            }
        }
    }

    match authoring.goal_form.clone() {
        Some(form) => goal_form(ui, authoring, view, form, &mut edit),
        None => add_goal_chips(ui, authoring, view, draft),
    }

    section(ui, &tr!("sandbox.drillSpeeds", "Speeds"));
    chip_rows(
        ui,
        DRILL_SPEEDS.len(),
        DRILL_SPEEDS.len(),
        |ui, index, width| {
            let speed = DRILL_SPEEDS[index];
            let full = index == DRILL_SPEEDS.len() - 1;
            let on = full || draft.speeds.iter().any(|&x| (x - speed).abs() < 0.01);
            let response = choice_chip(
                ui,
                Id::new(("sb_drill_speed", index)),
                &speed_text(speed),
                None,
                on,
                width,
            );
            if full {
                hint(
                    ui,
                    &response,
                    &tr!("sandbox.drillSpeedFullTitle", "Full speed"),
                    Some(&tr!(
                        "sandbox.drillSpeedFullAlways",
                        "Always on: a drill is passed at full speed, without guidance."
                    )),
                    &[],
                );
            } else if response.clicked() {
                edit(DrillEdit::SetSpeed {
                    speed: index,
                    on: !on,
                });
            }
        },
    );
    note(
        ui,
        &tr!(
            "sandbox.drillSpeedsNote",
            "Reps start at the slowest speed, with the coaching shown. Two passes in a row step up \
             to the next."
        ),
    );
}

/// One goal of the drill: worded as the start card words it, with its count and a way to take it
/// out.
fn goal_row(
    ui: &mut Ui,
    view: &SandboxView,
    index: usize,
    goal: &DraftGoalView,
    edit: &mut impl FnMut(DrillEdit),
) {
    let stepper_width = 118.0;
    let remove_width = CHIP_ROW;
    row(ui, CHIP_ROW, |ui| {
        ui.spacing_mut().item_spacing.x = 6.0;
        let text_width = ui.available_width() - stepper_width - remove_width - 12.0;
        let (rect, response) = ui.allocate_exact_size(vec2(text_width, CHIP_ROW), Sense::hover());
        let mut x = rect.left();
        if let Some(owner) = goal.owner {
            let swatch = Rect::from_min_size(pos2(x, rect.center().y - 5.0), Vec2::splat(10.0));
            ui.painter()
                .rect_filled(swatch, theme::radius(2), view.player_color(owner));
            x += 16.0;
        }
        let rule = goal.rule();
        let spec = text::body(14.0, BodyWeight::Medium);
        let galley = spec.layout(ui.ctx(), spec.job_truncated(&rule, rect.right() - x));
        let cut = galley.size().x >= rect.right() - x - 1.0;
        ui.painter().galley(
            pos2(x, rect.center().y - galley.size().y * 0.5),
            galley,
            spec.color,
        );
        if cut || goal.owner.is_some() {
            let owner = goal.owner.map(|x| view.player_name(x));
            let note = owner.map(|owner| {
                tr!(
                    "sandbox.drillGoalOwner",
                    "Counts {{owner}}'s units",
                    owner = owner
                )
            });
            hint(ui, &response, &rule, note.as_deref(), &[]);
        }
        let label = match goal.kind {
            GoalKind::Time => clock(goal.amount),
            GoalKind::Kill | GoalKind::Lost => goal.amount.to_string(),
        };
        let delta = ui
            .push_id(("sb_drill_goal_amount", index), |ui| {
                widgets::stepper(ui, &label, vec2(stepper_width, CHIP_ROW))
            })
            .inner;
        if delta != 0 {
            let amount = match goal.kind {
                GoalKind::Time => step_seconds(goal.amount, delta),
                GoalKind::Kill => step_count(goal.amount, delta, 1),
                GoalKind::Lost => step_count(goal.amount, delta, 0),
            };
            if amount != goal.amount {
                edit(DrillEdit::SetGoalAmount {
                    goal: index,
                    amount,
                });
            }
        }
        let remove = ui
            .push_id(("sb_drill_goal_remove", index), |ui| {
                icon_button(ui, Icon::Delete, remove_width, true)
            })
            .inner;
        hint(
            ui,
            &remove,
            &tr!("sandbox.drillRemoveGoal", "Remove goal"),
            None,
            &[],
        );
        if remove.clicked() {
            edit(DrillEdit::RemoveGoal(index));
        }
    });
    if let Some(available) = goal.available.filter(|&x| x < goal.amount) {
        let width = ui.available_width();
        ui.label(
            text::body(12.5, BodyWeight::Regular)
                .with_color(theme::TEXT_WARNING)
                .job_wrapped(
                    &tr_plural!(
                        "sandbox.drillGoalShort",
                        u64::from(available),
                        one = "Only {{count}} on the map now: no rep can pass",
                        other = "Only {{count}} on the map now: no rep can pass"
                    ),
                    width,
                ),
        );
    }
}

/// A square chip holding a glyph, `size` across.
fn icon_button(ui: &mut Ui, icon: Icon, size: f32, enabled: bool) -> Response {
    let sense = match enabled {
        true => Sense::click(),
        false => Sense::hover(),
    };
    ui.scope(|ui| {
        let (rect, response) = ui.allocate_exact_size(Vec2::splat(size), sense);
        if !enabled {
            ui.multiply_opacity(theme::DISABLED_OPACITY);
        }
        let corner_radius = theme::radius(theme::RADIUS_CHIP);
        ui.painter().add(Shape::rect_stroke(
            rect,
            corner_radius,
            Stroke::new(theme::HAIRLINE, theme::CHIP_STROKE),
            StrokeKind::Inside,
        ));
        if enabled {
            widgets::state_overlay(ui, &response, rect, corner_radius);
            widgets::focus_ring(ui, &response, rect, corner_radius);
        }
        let color = match enabled && response.hovered() {
            true => theme::TEXT_PRIMARY,
            false => theme::TEXT_SECONDARY,
        };
        paint_icon(ui.painter(), rect.center(), 18.0, icon, color);
        response
    })
    .inner
}

/// The three ways to add a goal, each disabled with the reason where it can't be.
fn add_goal_chips(
    ui: &mut Ui,
    authoring: &mut Authoring,
    view: &SandboxView,
    draft: &DrillDraftView,
) {
    section(ui, &tr!("sandbox.drillAddGoal", "Add goal"));
    let full = draft.goals.len() >= MAX_GOALS;
    let others = view.players.iter().filter(|x| !x.you).count();
    let kinds = [
        (
            GoalKind::Kill,
            tr!("sandbox.drillAddKill", "Kill units"),
            !full && others > 0,
        ),
        (
            GoalKind::Lost,
            tr!("sandbox.drillAddLose", "Lose at most"),
            !full,
        ),
        (
            GoalKind::Time,
            tr!("sandbox.drillAddTime", "Time limit"),
            !full && !draft.has_time_limit(),
        ),
    ];
    chip_rows(ui, kinds.len(), kinds.len(), |ui, index, width| {
        let (kind, label, enabled) = &kinds[index];
        let response = ui
            .add_enabled_ui(*enabled, |ui| {
                let spec = text::body(13.0, BodyWeight::Medium).with_color(theme::TEXT_SECONDARY);
                widgets::chip_button(ui, &spec, label, vec2(width, CHIP_ROW))
            })
            .inner;
        let why = if full {
            Some(tr!(
                "sandbox.drillGoalsFull",
                "A drill has at most 8 goals."
            ))
        } else {
            match kind {
                GoalKind::Kill if !enabled => Some(tr!(
                    "sandbox.drillNoOtherPlayer",
                    "There's no other player whose units could be killed."
                )),
                GoalKind::Time if !enabled => Some(tr!(
                    "sandbox.drillOneTimeLimit",
                    "A drill has one time limit."
                )),
                GoalKind::Kill => Some(tr!(
                    "sandbox.drillAddKillNote",
                    "Select another player's units first to count those."
                )),
                _ => None,
            }
        };
        hint(ui, &response, label, why.as_deref(), &[]);
        if response.clicked() {
            authoring.goal_form = Some(new_form(*kind, view));
        }
    });
}

/// A goal of `kind` as it is first set up: a Kill goal counts the units of another player that are
/// selected, if any are, and otherwise every unit of the first other player.
fn new_form(kind: GoalKind, view: &SandboxView) -> GoalForm {
    match kind {
        GoalKind::Kill => {
            let selected = view
                .selection
                .as_ref()
                .filter(|x| view.player(x.owner).is_some_and(|player| !player.you));
            match selected {
                Some(selection) => GoalForm {
                    kind,
                    owner: Some(selection.owner),
                    unit_type: selection.unit_type,
                    amount: (selection.count as u32).clamp(1, MAX_COUNT),
                },
                None => {
                    let owner = view.players.iter().find(|x| !x.you).map(|x| x.id);
                    let amount = owner.map_or(1, |owner| roster_count(view, owner, None));
                    GoalForm {
                        kind,
                        owner,
                        unit_type: None,
                        amount: amount.clamp(1, MAX_COUNT),
                    }
                }
            }
        }
        GoalKind::Lost => GoalForm {
            kind,
            owner: view.you().map(|x| x.id),
            unit_type: None,
            amount: 0,
        },
        GoalKind::Time => GoalForm {
            kind,
            owner: None,
            unit_type: None,
            amount: DEFAULT_SECONDS,
        },
    }
}

/// The goal being set up: whose units it counts and of what kind, how many, and the buttons that
/// add it or put it away.
fn goal_form(
    ui: &mut Ui,
    authoring: &mut Authoring,
    view: &SandboxView,
    mut form: GoalForm,
    edit: &mut impl FnMut(DrillEdit),
) {
    let title = match form.kind {
        GoalKind::Kill => tr!("sandbox.drillNewKill", "New goal: kill units"),
        GoalKind::Lost => tr!("sandbox.drillNewLose", "New goal: lose at most"),
        GoalKind::Time => tr!("sandbox.drillNewTime", "New goal: time limit"),
    };
    section(ui, &title);
    if form.kind == GoalKind::Kill {
        let others: Vec<_> = view.players.iter().filter(|x| !x.you).collect();
        chip_rows(
            ui,
            others.len(),
            others.len().clamp(1, 2),
            |ui, index, width| {
                let player = others[index];
                let response = choice_chip(
                    ui,
                    Id::new(("sb_drill_form_owner", player.id)),
                    &player.name,
                    Some(player.color),
                    form.owner == Some(player.id),
                    width,
                );
                if response.clicked() && form.owner != Some(player.id) {
                    form.owner = Some(player.id);
                    form.unit_type = None;
                    form.amount = roster_count(view, player.id, None).clamp(1, MAX_COUNT);
                }
            },
        );
    }
    if form.kind != GoalKind::Time
        && let Some(owner) = form.owner
    {
        let kinds: Vec<&RosterEntry> = view.roster.iter().filter(|x| x.owner == owner).collect();
        let any = tr!("sandbox.drillAnyUnit", "Any unit");
        chip_rows(ui, kinds.len() + 1, 2, |ui, index, width| {
            let (unit_type, label, count) = match index {
                0 => (None, any.clone(), roster_count(view, owner, None)),
                _ => {
                    let entry = kinds[index - 1];
                    (Some(entry.unit_type), roster_name(view, entry), entry.count)
                }
            };
            let text = format!("{label} ×{count}");
            let response = choice_chip(
                ui,
                Id::new(("sb_drill_form_kind", index)),
                &text,
                None,
                form.unit_type == unit_type,
                width,
            );
            hint(ui, &response, &label, None, &[]);
            if response.clicked() && form.unit_type != unit_type {
                form.unit_type = unit_type;
                if form.kind == GoalKind::Kill {
                    form.amount = count.clamp(1, MAX_COUNT);
                }
            }
        });
    }
    let preview = DraftGoalView {
        kind: form.kind,
        owner: None,
        label: form.unit_type.and_then(|x| unit_label(view, x)),
        amount: form.amount,
        available: None,
    };
    let rule = preview.rule();
    let label = match form.kind {
        GoalKind::Time => clock(form.amount),
        _ => form.amount.to_string(),
    };
    let delta = widgets::stepper(ui, &label, vec2(ui.available_width(), CHIP_ROW));
    form.amount = match form.kind {
        GoalKind::Time => step_seconds(form.amount, delta),
        GoalKind::Kill => step_count(form.amount, delta, 1),
        GoalKind::Lost => step_count(form.amount, delta, 0),
    };
    ui.label(
        text::body(14.0, BodyWeight::Medium)
            .with_color(theme::TEXT_SECONDARY)
            .job_wrapped(&rule, ui.available_width()),
    );
    let mut close = false;
    row(ui, 34.0, |ui| {
        ui.spacing_mut().item_spacing.x = 6.0;
        let half = (ui.available_width() - 6.0) / 2.0;
        let spec = text::button_label(13.0).with_letter_spacing(1.2);
        let cancel = widgets::plate_button(
            ui,
            &spec,
            &tr!("sandbox.cancel", "Cancel"),
            vec2(half, 34.0),
            widgets::ButtonPlate::standard(),
        );
        let add = widgets::plate_button(
            ui,
            &spec,
            &tr!("sandbox.drillAddGoalButton", "Add goal"),
            vec2(half, 34.0),
            widgets::ButtonPlate::primary(),
        );
        if cancel.clicked() {
            close = true;
        }
        if add.clicked() {
            let goal = match form.kind {
                GoalKind::Kill => form.owner.map(|owner| NewGoal::Kill {
                    owner,
                    unit_type: form.unit_type,
                    count: form.amount.max(1),
                    label: preview.label.clone(),
                }),
                GoalKind::Lost => Some(NewGoal::LoseAtMost {
                    unit_type: form.unit_type,
                    count: form.amount,
                    label: preview.label.clone(),
                }),
                GoalKind::Time => Some(NewGoal::Within {
                    seconds: form.amount.clamp(1, MAX_SECONDS),
                }),
            };
            if let Some(goal) = goal {
                edit(DrillEdit::AddGoal(goal));
            }
            close = true;
        }
    });
    authoring.goal_form = (!close).then_some(form);
}

/// The Coach tool's inspector: the steps in order and what follows the last, the ways to add one,
/// and the step picked.
pub(super) fn coach(
    ui: &mut Ui,
    authoring: &mut Authoring,
    view: &SandboxView,
    asked: &mut Vec<SandboxCommand>,
) {
    let Some(draft) = &view.drill_draft else {
        unavailable(ui);
        return;
    };
    let mut edit = |edit: DrillEdit| asked.push(SandboxCommand::Drill(edit));
    section(ui, &tr!("sandbox.drillSteps", "Steps"));
    if draft.steps.is_empty() {
        note(
            ui,
            &tr!(
                "sandbox.drillNoSteps",
                "No steps yet. Steps show the player what to do, one at a time, while a rep runs \
                 below full speed."
            ),
        );
    }
    for (index, step) in draft.steps.iter().enumerate() {
        if step_row(ui, index, step, authoring.step == Some(index)).clicked() {
            authoring.pick_step(index);
        }
    }
    if !draft.steps.is_empty() {
        then_stepper(ui, draft, &mut edit);
    }

    section(ui, &tr!("sandbox.drillAddStep", "Add step"));
    let full = draft.steps.len() >= MAX_STEPS;
    let other_selected = other_selection(view);
    let kinds = [
        (
            tr!("sandbox.drillStepMove", "Move here"),
            authoring.arm == Some(Arm::PlaceMove),
        ),
        (
            tr!("sandbox.drillStepAttackThese", "Attack these"),
            authoring.arm == Some(Arm::PickTargets { step: None }),
        ),
        (tr!("sandbox.drillStepCaptionOnly", "Caption only"), false),
    ];
    chip_rows(ui, kinds.len(), kinds.len(), |ui, index, width| {
        let (label, armed) = &kinds[index];
        let response = ui
            .add_enabled_ui(!full, |ui| {
                choice_chip(
                    ui,
                    Id::new(("sb_drill_add_step", index)),
                    label,
                    None,
                    *armed,
                    width,
                )
            })
            .inner;
        let note = if full {
            tr!("sandbox.drillStepsFull", "A drill has at most 32 steps.")
        } else {
            match index {
                0 => tr!(
                    "sandbox.drillStepMoveNote",
                    "Click the map where the player's units should go."
                ),
                1 if other_selected => tr!(
                    "sandbox.drillStepAttackSelectedNote",
                    "Marks the other player's units selected now."
                ),
                1 => tr!(
                    "sandbox.drillStepAttackPickNote",
                    "Click a unit or drag a box over the units to attack."
                ),
                _ => tr!(
                    "sandbox.drillStepCaptionNote",
                    "Shows only its caption, for about three seconds."
                ),
            }
        };
        hint(ui, &response, label, Some(&note), &[]);
        if !response.clicked() || full {
            return;
        }
        match index {
            0 => {
                authoring.arm = match armed {
                    true => None,
                    false => Some(Arm::PlaceMove),
                };
            }
            1 if other_selected => {
                authoring.pick_step(draft.steps.len());
                edit(DrillEdit::AddStep(NewStep::Attack(TargetPick::Selection)));
            }
            1 => {
                authoring.arm = match armed {
                    true => None,
                    false => Some(Arm::PickTargets { step: None }),
                };
            }
            _ => {
                authoring.pick_step(draft.steps.len());
                edit(DrillEdit::AddStep(NewStep::Caption));
            }
        }
    });
    if let Some(arm) = authoring.arm {
        let text = match arm {
            Arm::PlaceMove => tr!(
                "sandbox.drillStepArmedMove",
                "Click the map to place the circle. Esc to stop."
            ),
            Arm::PickTargets { .. } => tr!(
                "sandbox.drillStepArmedPick",
                "Click a unit or drag a box over the units to attack. Esc to stop."
            ),
        };
        armed_note(ui, &text);
    }

    if let Some(index) = authoring.step
        && let Some(step) = draft.steps.get(index)
    {
        ui.add_space(4.0);
        widgets::divider(ui);
        step_editor(ui, authoring, view, draft, index, step, &mut edit);
    }
}

/// Whether units of a player other than the person are selected.
fn other_selection(view: &SandboxView) -> bool {
    view.selection
        .as_ref()
        .is_some_and(|x| view.player(x.owner).is_some_and(|player| !player.you))
}

/// A line saying what the armed map waits for, in the kit's blue.
fn armed_note(ui: &mut Ui, text: &str) {
    let width = ui.available_width();
    Frame::NONE
        .fill(theme::alpha(BLUE60, 0.16))
        .corner_radius(theme::radius(theme::RADIUS_CHIP))
        .inner_margin(Margin::symmetric(8, 5))
        .show(ui, |ui| {
            ui.set_width(width - 16.0);
            ui.label(
                text::body(12.5, BodyWeight::Medium)
                    .with_color(BLUE99)
                    .job_wrapped(text, width - 16.0),
            );
        });
}

/// The number badge a step is marked with, in the list and on the map: amber, the coach's ink, or
/// the kit's blue while the step is picked.
pub(super) fn paint_badge(painter: &egui::Painter, center: Pos2, number: usize, picked: bool) {
    let radius = 10.0;
    let (fill, text_color) = match picked {
        true => (BLUE60, BLUE99),
        false => (AMBER60, AMBER10),
    };
    if picked {
        painter.circle_stroke(center, radius + 2.0, Stroke::new(1.5, BLUE80));
    }
    painter.circle_filled(center, radius, fill);
    let spec = text::numeral_strong(13.0).with_color(text_color);
    let galley = spec.layout(painter.ctx(), spec.job(&number.to_string()));
    painter.galley(center - galley.size() * 0.5, galley, text_color);
}

/// One step in the list: its number, what it marks and its caption, flagged when it has lost every
/// unit it marked. Lit in the kit's blue while picked.
fn step_row(ui: &mut Ui, index: usize, step: &DraftStepView, picked: bool) -> Response {
    let (rect, _) = ui.allocate_exact_size(vec2(ui.available_width(), 34.0), Sense::hover());
    let response = ui.interact(rect, Id::new(("sb_drill_step_row", index)), Sense::click());
    let corner_radius = theme::radius(theme::RADIUS_CHIP);
    let painter = ui.painter();
    if picked {
        painter.rect_filled(rect, corner_radius, theme::alpha(BLUE60, 0.3));
    }
    painter.add(Shape::rect_stroke(
        rect,
        corner_radius,
        Stroke::new(
            theme::HAIRLINE,
            match picked {
                true => BLUE80,
                false => theme::CHIP_STROKE,
            },
        ),
        StrokeKind::Inside,
    ));
    if !picked {
        widgets::state_overlay(ui, &response, rect, corner_radius);
    }
    widgets::focus_ring(ui, &response, rect, corner_radius);
    paint_badge(
        ui.painter(),
        pos2(rect.left() + 17.0, rect.center().y),
        index + 1,
        picked,
    );
    let mut x = rect.left() + 34.0;
    let kind_spec = text::body(13.5, BodyWeight::Semibold).with_color(match picked {
        true => BLUE99,
        false => theme::TEXT_PRIMARY,
    });
    let kind = kind_spec.galley(ui, &step.mark.kind_label());
    let kind_width = kind.size().x;
    ui.painter().galley(
        pos2(x, rect.center().y - kind.size().y * 0.5),
        kind,
        kind_spec.color,
    );
    x += kind_width + 8.0;
    let mut right = rect.right() - 8.0;
    if step.wait {
        let spec = text::body(11.5, BodyWeight::Semibold).with_color(AMBER60);
        let galley = spec.galley(ui, &tr!("sandbox.drillStepWaitsTag", "Waits"));
        let tag = Rect::from_min_size(
            pos2(
                right - galley.size().x - 10.0,
                rect.center().y - galley.size().y * 0.5 - 2.0,
            ),
            galley.size() + vec2(10.0, 4.0),
        );
        ui.painter().add(Shape::rect_stroke(
            tag,
            theme::radius(theme::RADIUS_TIGHT),
            Stroke::new(theme::HAIRLINE, theme::alpha(AMBER60, 0.6)),
            StrokeKind::Inside,
        ));
        ui.painter()
            .galley(tag.min + vec2(5.0, 2.0), galley, spec.color);
        right = tag.left() - 6.0;
    }
    let (detail, color) = if step.mark.no_targets() {
        (
            tr!("sandbox.drillStepNoTargets", "No targets left"),
            theme::TEXT_NEGATIVE,
        )
    } else {
        (step.caption.clone(), theme::TEXT_DIM)
    };
    let detail_spec = text::body(13.0, BodyWeight::Regular).with_color(color);
    let room = (right - x).max(0.0);
    let galley = detail_spec.layout(ui.ctx(), detail_spec.job_truncated(&detail, room));
    let cut = !detail.is_empty() && galley.size().x >= room - 1.0;
    ui.painter().galley(
        pos2(x, rect.center().y - galley.size().y * 0.5),
        galley,
        detail_spec.color,
    );
    if cut {
        hint(ui, &response, &step.mark.kind_label(), Some(&detail), &[]);
    }
    response
}

/// What comes after the last step: the coaching stops, or goes back to a step.
fn then_stepper(ui: &mut Ui, draft: &DrillDraftView, edit: &mut impl FnMut(DrillEdit)) {
    let count = draft.steps.len();
    let repeat = draft.repeat_from.filter(|&x| x < count);
    let label = match repeat {
        None => tr!("sandbox.drillStepThenStop", "Then stop"),
        Some(step) => tr!(
            "sandbox.drillStepThenRepeat",
            "Then repeat from step {{step}}",
            step = step + 1
        ),
    };
    let delta = ui
        .push_id("sb_drill_then", |ui| {
            widgets::stepper(ui, &label, vec2(ui.available_width(), CHIP_ROW))
        })
        .inner;
    // Stepping runs Stop, step 1, step 2, ... and stops at either end.
    let position = repeat.map_or(0, |x| x + 1);
    let next = match delta.signum() {
        1 => (position + 1).min(count),
        -1 => position.saturating_sub(1),
        _ => position,
    };
    if next != position {
        edit(DrillEdit::SetRepeatFrom(next.checked_sub(1)));
    }
}

/// The step picked: its caption, whether the game waits for it, its circle's radius or the units it
/// marks, and its place in the list.
fn step_editor(
    ui: &mut Ui,
    authoring: &mut Authoring,
    view: &SandboxView,
    draft: &DrillDraftView,
    index: usize,
    step: &DraftStepView,
    edit: &mut impl FnMut(DrillEdit),
) {
    section(
        ui,
        &tr!(
            "sandbox.drillStepTitle",
            "Step {{step}}: {{kind}}",
            step = index + 1,
            kind = step.mark.kind_label()
        ),
    );
    if std::mem::take(&mut authoring.reveal_step) {
        ui.scroll_to_cursor(Some(egui::Align::Min));
    }
    if let Some(caption) = text_field(
        ui,
        Id::new(("sb_drill_caption", index)),
        &mut authoring.editing,
        &step.caption,
        &tr!(
            "sandbox.drillStepCaptionPlaceholder",
            "What to do, shown beside the mark"
        ),
        MAX_LINE,
    ) {
        edit(DrillEdit::SetCaption {
            step: index,
            caption,
        });
    }
    row(ui, theme::HIT_PANEL, |ui| {
        ui.spacing_mut().item_spacing.x = 8.0;
        let width = ui.available_width() - widgets::SWITCH_SIZE.x - 8.0;
        let (rect, label_response) =
            ui.allocate_exact_size(vec2(width, theme::HIT_PANEL), Sense::hover());
        let spec = text::body(14.0, BodyWeight::Medium);
        let galley = spec.layout(
            ui.ctx(),
            spec.job_truncated(
                &tr!("sandbox.drillStepWait", "Game waits for this"),
                rect.width(),
            ),
        );
        ui.painter().galley(
            pos2(rect.left(), rect.center().y - galley.size().y * 0.5),
            galley,
            spec.color,
        );
        hint(
            ui,
            &label_response,
            &tr!("sandbox.drillStepWait", "Game waits for this"),
            Some(&tr!(
                "sandbox.drillStepWaitNote",
                "The game holds still once this step comes up, until the player gives the order \
                 it asks for."
            )),
            &[],
        );
        let mut wait = step.wait;
        let switch = ui
            .push_id(("sb_drill_wait", index), |ui| {
                widgets::switch(ui, &mut wait)
            })
            .inner;
        if switch.changed() {
            edit(DrillEdit::SetWait { step: index, wait });
        }
    });
    match &step.mark {
        DraftMark::Move { radius, .. } => {
            row(ui, CHIP_ROW, |ui| {
                ui.spacing_mut().item_spacing.x = 8.0;
                ui.label(
                    text::body(14.0, BodyWeight::Medium)
                        .job(&tr!("sandbox.drillStepRadius", "Radius")),
                );
                let width = ui.available_width();
                let delta = ui
                    .push_id(("sb_drill_radius", index), |ui| {
                        widgets::stepper(ui, &radius.to_string(), vec2(width, CHIP_ROW))
                    })
                    .inner;
                let next = step_radius(*radius, delta);
                if next != *radius {
                    edit(DrillEdit::SetRadius {
                        step: index,
                        radius: next,
                    });
                }
            });
            note(
                ui,
                &tr!(
                    "sandbox.drillStepMoveDrag",
                    "Drag the circle on the map to move it."
                ),
            );
        }
        DraftMark::Attack { .. } | DraftMark::None => {
            let targets = match &step.mark {
                DraftMark::Attack { targets } => Some(targets.len()),
                _ => None,
            };
            row(ui, CHIP_ROW, |ui| {
                ui.spacing_mut().item_spacing.x = 8.0;
                let (text, color) = match targets {
                    None => (
                        tr!("sandbox.drillStepNoMark", "Marks nothing"),
                        theme::TEXT_SECONDARY,
                    ),
                    Some(0) => (
                        tr!("sandbox.drillStepNoTargets", "No targets left"),
                        theme::TEXT_NEGATIVE,
                    ),
                    Some(count) => (
                        tr_plural!(
                            "sandbox.drillStepTargets",
                            count as u64,
                            one = "Marks {{count}} unit",
                            other = "Marks {{count}} units"
                        ),
                        theme::TEXT_PRIMARY,
                    ),
                };
                let width = ui.available_width() - 110.0;
                let (rect, _) = ui.allocate_exact_size(vec2(width, CHIP_ROW), Sense::hover());
                let spec = text::body(14.0, BodyWeight::Medium).with_color(color);
                let galley = spec.layout(ui.ctx(), spec.job_truncated(&text, width));
                ui.painter().galley(
                    pos2(rect.left(), rect.center().y - galley.size().y * 0.5),
                    galley,
                    spec.color,
                );
                let picking = authoring.arm == Some(Arm::PickTargets { step: Some(index) });
                let label = match targets {
                    None => tr!("sandbox.drillStepAttackThese", "Attack these"),
                    Some(_) => tr!("sandbox.drillStepRepick", "Re-pick"),
                };
                let repick = choice_chip(
                    ui,
                    Id::new(("sb_drill_repick", index)),
                    &label,
                    None,
                    picking,
                    ui.available_width(),
                );
                hint(
                    ui,
                    &repick,
                    &label,
                    Some(&tr!(
                        "sandbox.drillStepRepickNote",
                        "Marks the other player's units selected, or those you click or box next."
                    )),
                    &[],
                );
                if repick.clicked() {
                    if other_selection(view) {
                        authoring.arm = None;
                        edit(DrillEdit::SetTargets {
                            step: index,
                            pick: TargetPick::Selection,
                        });
                    } else {
                        authoring.arm = match picking {
                            true => None,
                            false => Some(Arm::PickTargets { step: Some(index) }),
                        };
                    }
                }
            });
            if targets == Some(0) {
                note(
                    ui,
                    &tr!(
                        "sandbox.drillStepNoTargetsNote",
                        "Every unit this step marked has been erased. It is skipped when played and \
                         saved as a caption, until it is given new targets."
                    ),
                );
            }
        }
    }
    row(ui, theme::HIT_PANEL, |ui| {
        ui.spacing_mut().item_spacing.x = 6.0;
        let count = draft.steps.len();
        let up = chip(
            ui,
            ChipSpec::new(Icon::Up, &tr!("sandbox.drillStepUp", "Move up"), true)
                .enabled(index > 0),
        );
        hint(
            ui,
            &up,
            &tr!("sandbox.drillStepUp", "Move up"),
            Some(&tr!(
                "sandbox.drillStepUpNote",
                "Shows this step one earlier."
            )),
            &[],
        );
        if up.clicked() && index > 0 {
            authoring.step = Some(index - 1);
            edit(DrillEdit::MoveStep {
                step: index,
                up: true,
            });
        }
        let down = chip(
            ui,
            ChipSpec::new(Icon::Down, &tr!("sandbox.drillStepDown", "Move down"), true)
                .enabled(index + 1 < count),
        );
        hint(
            ui,
            &down,
            &tr!("sandbox.drillStepDown", "Move down"),
            Some(&tr!(
                "sandbox.drillStepDownNote",
                "Shows this step one later."
            )),
            &[],
        );
        if down.clicked() && index + 1 < count {
            authoring.step = Some(index + 1);
            edit(DrillEdit::MoveStep {
                step: index,
                up: false,
            });
        }
        let delete = chip(
            ui,
            ChipSpec::new(
                Icon::Delete,
                &tr!("sandbox.drillStepDelete", "Delete step"),
                false,
            )
            .danger(),
        );
        if delete.clicked() {
            authoring.arm = None;
            authoring.editing = None;
            authoring.step = match count {
                0 | 1 => None,
                _ => Some(index.min(count - 2)),
            };
            edit(DrillEdit::RemoveStep(index));
        }
    });
}

/// What the Coach tool's layer over the map did this frame.
#[derive(Default)]
pub(super) struct MarksOutcome {
    pub(super) commands: Vec<SandboxCommand>,
    /// The parts of the screen the layer takes presses on.
    pub(super) hit_rects: Vec<Rect>,
}

/// A press that moves less than this far is a click rather than a box.
const BOX_MIN: f32 = 4.0;

/// The box a click picking units stands for, around the point clicked.
const CLICK_BOX: f32 = 16.0;

/// The size of the square a step's number badge takes presses in.
const BADGE_HIT: f32 = 24.0;

/// Where a step's number stands on the map: at the top left of its circle, or over the first unit
/// it marks. `None` for a step with nothing on the map.
fn badge_at(mark: &DraftMark, drag: Option<Pos2>) -> Option<Pos2> {
    match mark {
        DraftMark::None => None,
        DraftMark::Move {
            at, radius_points, ..
        } => {
            let at = drag.unwrap_or(*at);
            let reach = radius_points * std::f32::consts::FRAC_1_SQRT_2;
            Some(at - vec2(reach, reach))
        }
        DraftMark::Attack { targets } => targets
            .first()
            .map(|&(at, radius)| at - vec2(0.0, radius + 16.0)),
    }
}

/// Draws every step's mark on the map with its number while the Coach tool is in use, the step
/// picked brighter and ringed in the kit's blue, and takes the presses that pick a step, move a
/// step's circle, and place or pick what the tool is armed for.
pub(super) fn marks_layer(
    ctx: &Context,
    view: &SandboxView,
    authoring: &mut Authoring,
) -> MarksOutcome {
    let mut out = MarksOutcome::default();
    let Some(draft) = &view.drill_draft else {
        return out;
    };
    let screen = ctx.viewport_rect();
    let world = Rect::from_min_max(
        screen.min,
        pos2(screen.right(), super::map::console_top(ctx, screen)),
    );
    let pointer = ctx.pointer_hover_pos();
    Area::new(Id::new("sb_drill_marks"))
        .order(Order::Background)
        .constrain(false)
        .fixed_pos(world.min)
        .show(ctx, |ui| {
            ui.set_clip_rect(world);
            let dragged_to = authoring
                .drag
                .and_then(|(step, grab)| ctx.pointer_interact_pos().map(|x| (step, x - grab)));
            if let Some(arm) = authoring.arm {
                armed(ui, draft, authoring, arm, world, &mut out);
            } else {
                for (index, step) in draft.steps.iter().enumerate() {
                    let moved = dragged_to.filter(|x| x.0 == index).map(|x| x.1);
                    if let DraftMark::Move {
                        at, radius_points, ..
                    } = &step.mark
                    {
                        let center = moved.unwrap_or(*at);
                        let reach = (radius_points * 1.4).max(BADGE_HIT);
                        let rect = Rect::from_center_size(center, Vec2::splat(reach));
                        let response = ui.interact(
                            rect,
                            Id::new(("sb_drill_mark_circle", index)),
                            Sense::click_and_drag(),
                        );
                        out.hit_rects.push(rect.intersect(world));
                        if response.drag_started()
                            && let Some(press) = ctx.input(|x| x.pointer.press_origin())
                        {
                            authoring.pick_step(index);
                            authoring.drag = Some((index, press - *at));
                        }
                        if response.drag_stopped()
                            && let Some((step, to)) = dragged_to.filter(|x| x.0 == index)
                        {
                            authoring.drag = None;
                            out.commands
                                .push(SandboxCommand::Drill(DrillEdit::MoveMark { step, to }));
                        }
                        if response.clicked() {
                            authoring.pick_step(index);
                        }
                    }
                    if let Some(badge) = badge_at(&step.mark, moved) {
                        let rect = Rect::from_center_size(badge, Vec2::splat(BADGE_HIT));
                        let response = ui.interact(
                            rect,
                            Id::new(("sb_drill_mark_badge", index)),
                            Sense::click(),
                        );
                        out.hit_rects.push(rect.intersect(world));
                        if response.clicked() {
                            authoring.pick_step(index);
                        }
                    }
                }
                if !ctx.input(|x| x.pointer.any_down()) {
                    authoring.drag = None;
                }
            }
            paint_marks(ui, draft, authoring.step, dragged_to);
            if authoring.arm == Some(Arm::PlaceMove)
                && let Some(pointer) = pointer.filter(|x| world.contains(*x))
            {
                let radius = DEFAULT_RADIUS as f32 * view.points_per_pixel;
                let painter = ui.painter();
                painter.circle_filled(pointer, radius, theme::alpha(INK, 0.1));
                painter.extend(Shape::dashed_line(
                    &circle_points(pointer, radius),
                    Stroke::new(2.0, INK),
                    8.0,
                    6.0,
                ));
                painter.circle_filled(pointer, 3.0, INK);
            }
        });
    out
}

/// The points of a circle, closed, for a dashed line around it.
fn circle_points(center: Pos2, radius: f32) -> Vec<Pos2> {
    let segments = 48;
    (0..=segments)
        .map(|i| {
            let angle = i as f32 / segments as f32 * std::f32::consts::TAU;
            center + vec2(angle.cos(), angle.sin()) * radius
        })
        .collect()
}

/// Takes the press the armed tool waits for: a click placing a new step's circle, or a click or a
/// box picking the units to attack. A right click lets go of it.
fn armed(
    ui: &mut Ui,
    draft: &DrillDraftView,
    authoring: &mut Authoring,
    arm: Arm,
    world: Rect,
    out: &mut MarksOutcome,
) {
    out.hit_rects.push(world);
    let response = ui.interact(world, Id::new("sb_drill_field"), Sense::click_and_drag());
    if response.secondary_clicked() {
        authoring.arm = None;
        authoring.box_origin = None;
        return;
    }
    let mut picked = None;
    match arm {
        Arm::PlaceMove => {
            if response.clicked()
                && let Some(at) = response.interact_pointer_pos()
            {
                authoring.pick_step(draft.steps.len());
                out.commands
                    .push(SandboxCommand::Drill(DrillEdit::AddStep(NewStep::MoveTo {
                        at,
                        radius: DEFAULT_RADIUS,
                    })));
            }
        }
        Arm::PickTargets { .. } => {
            // Kept from the press itself: the input forgets where a press started as soon as the
            // button comes up, which is the frame the box is wanted.
            if response.drag_started() {
                authoring.box_origin = ui.input(|input| input.pointer.press_origin());
            }
            let current = response.interact_pointer_pos();
            if let (Some(origin), Some(current)) = (authoring.box_origin, current)
                && (response.dragged() || response.drag_stopped())
            {
                let rect = Rect::from_two_pos(origin, current).intersect(world);
                if response.drag_stopped() {
                    authoring.box_origin = None;
                    if rect.width().max(rect.height()) >= BOX_MIN {
                        picked = Some(rect);
                    }
                } else {
                    let painter = ui.painter();
                    painter.rect_filled(rect, 0.0, theme::alpha(BLUE60, 0.14));
                    painter.add(Shape::rect_stroke(
                        rect,
                        0.0,
                        Stroke::new(theme::HAIRLINE, BLUE80),
                        StrokeKind::Inside,
                    ));
                }
            } else if response.clicked()
                && let Some(at) = response.interact_pointer_pos()
            {
                picked = Some(Rect::from_center_size(at, Vec2::splat(CLICK_BOX)));
            }
        }
    }
    let Some(rect) = picked else {
        return;
    };
    let Arm::PickTargets { step } = arm else {
        return;
    };
    authoring.arm = None;
    let pick = TargetPick::In(rect);
    let edit = match step {
        Some(step) => DrillEdit::SetTargets { step, pick },
        None => {
            authoring.pick_step(draft.steps.len());
            DrillEdit::AddStep(NewStep::Attack(pick))
        }
    };
    out.commands.push(SandboxCommand::Drill(edit));
}

/// Paints each step's mark in the coach's amber with its number, the picked step's brighter and
/// ringed in the kit's blue, and a circle being dragged where the pointer has it.
fn paint_marks(
    ui: &Ui,
    draft: &DrillDraftView,
    picked: Option<usize>,
    dragged_to: Option<(usize, Pos2)>,
) {
    let painter = ui.painter();
    // The picked step is painted last, over the others.
    let order = (0..draft.steps.len())
        .filter(|&x| Some(x) != picked)
        .chain(picked.filter(|&x| x < draft.steps.len()));
    for index in order {
        let step = &draft.steps[index];
        let is_picked = picked == Some(index);
        let moved = dragged_to.filter(|x| x.0 == index).map(|x| x.1);
        let width = match is_picked {
            true => 3.0,
            false => 2.0,
        };
        let ink = match is_picked {
            true => INK,
            false => theme::alpha(INK, 0.75),
        };
        match &step.mark {
            DraftMark::None => {}
            DraftMark::Move {
                at, radius_points, ..
            } => {
                let center = moved.unwrap_or(*at);
                let fill = match is_picked {
                    true => 0.16,
                    false => 0.08,
                };
                painter.circle_filled(center, *radius_points, theme::alpha(INK, fill));
                painter.circle_stroke(center, *radius_points, Stroke::new(width, ink));
                painter.circle_filled(center, 3.5, ink);
                if is_picked {
                    painter.circle_stroke(
                        center,
                        radius_points + 5.0,
                        Stroke::new(1.5, theme::alpha(BLUE80, 0.9)),
                    );
                }
            }
            DraftMark::Attack { targets } => {
                for &(at, radius) in targets {
                    painter.circle_stroke(at, radius, Stroke::new(width, ink));
                    if is_picked {
                        painter.circle_stroke(
                            at,
                            radius + 5.0,
                            Stroke::new(1.5, theme::alpha(BLUE80, 0.9)),
                        );
                    }
                }
            }
        }
        if let Some(badge) = badge_at(&step.mark, moved) {
            paint_badge(painter, badge, index + 1, is_picked);
        }
    }
}

/// The coach's ink, which the marks of the coaching are drawn in.
const INK: Color32 = AMBER60;

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn a_line_keeps_no_control_characters() {
        assert_eq!(one_line("a\tb\r\nc\u{8}d"), "a b  cd");
    }

    #[test]
    fn lines_are_cut_as_the_app_counts_them() {
        assert_eq!(truncate_utf16("abc", 2), "ab");
        assert_eq!(truncate_utf16("a😀b", 2), "a");
        assert_eq!(truncate_utf16("a😀b", 3), "a😀");
        assert_eq!(truncate_utf16("", 5), "");
    }

    #[test]
    fn a_time_limit_steps_finer_where_it_is_short() {
        assert_eq!(step_seconds(60, 1), 65);
        assert_eq!(step_seconds(60, -1), 55);
        assert_eq!(step_seconds(5, -1), 5);
        assert_eq!(step_seconds(120, 1), 135);
        assert_eq!(step_seconds(120, -1), 115);
        assert_eq!(step_seconds(600, 1), 660);
        assert_eq!(step_seconds(600, -1), 585);
        assert_eq!(step_seconds(3600, 1), 3600);
    }

    #[test]
    fn a_radius_steps_along_its_ladder_from_any_radius() {
        assert_eq!(step_radius(48, 1), 64);
        assert_eq!(step_radius(48, -1), 32);
        assert_eq!(step_radius(32, -1), 32);
        assert_eq!(step_radius(160, 1), 160);
        assert_eq!(step_radius(50, 1), 64);
        assert_eq!(step_radius(50, -1), 48);
        assert_eq!(step_radius(200, -1), 160);
        assert_eq!(step_radius(20, 1), 32);
    }

    #[test]
    fn counts_stay_within_what_a_goal_can_count() {
        assert_eq!(step_count(1, -1, 1), 1);
        assert_eq!(step_count(0, -1, 0), 0);
        assert_eq!(step_count(MAX_COUNT, 1, 0), MAX_COUNT);
    }
}
