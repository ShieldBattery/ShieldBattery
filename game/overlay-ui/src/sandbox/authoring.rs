//! Making the scenario's goals in the builder, under the Goals tool.
//!
//! The host keeps the scenario being made (see [`ScenarioDraftView`]); every change asked for here
//! goes out as a [`ScenarioEdit`] and comes back on a later frame's view. What is the controls' own
//! is kept in an [`Authoring`]: a goal being set up before it is added.
//!
//! Everything here keeps to what a scenario file can hold (`common/sandbox/scenario.ts`): how many
//! goals a scenario has and how long a label is.

use egui::{Id, Rect, Response, Sense, Shape, Stroke, StrokeKind, Ui, Vec2, pos2, vec2};

use super::icons::{Icon, paint_icon};
use super::inspector::{CHIP_ROW, chip_rows, choice_chip, note, section};
use super::scenario_play::goal_rule;
use super::{AreaView, GoalKind, SandboxCommand, SandboxView, Tool, VisionSetting, hint, row};
use crate::kit::text::{self, BodyWeight};
use crate::kit::{theme, widgets};
use crate::{tr, tr_plural};

/// The most goals a scenario can have.
pub const MAX_GOALS: usize = 8;
/// The longest a goal's label can be, in UTF-16 code units as the app counts.
pub const MAX_LABEL: usize = 24;
/// The most units a goal can count.
pub const MAX_COUNT: u32 = 3400;
/// The longest a scenario's time limit can be, in seconds.
pub const MAX_SECONDS: u32 = 3600;
/// The time limit a new one starts at, in seconds.
const DEFAULT_SECONDS: u32 = 60;

/// The scenario being made, as the host keeps it.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct ScenarioDraftView {
    /// The goals one after another, pass goals first.
    pub goals: Vec<DraftGoalView>,
    /// What the person sees of the map while playing it.
    pub vision: VisionSetting,
    /// The seed the synced random numbers start from.
    pub seed: u32,
    /// Whether each attempt starts from a seed of its own.
    pub vary_luck: bool,
    /// The named areas of the map the goals refer to.
    pub areas: Vec<AreaView>,
    /// How many moments of coaching it has.
    pub moments: usize,
    /// How many frames the reference run lasts, if there is one.
    pub reference_frames: Option<u32>,
}

impl ScenarioDraftView {
    /// Whether the scenario can be played: an attempt at it can pass, which takes a pass goal.
    pub fn playable(&self) -> bool {
        self.goals.iter().any(|x| x.pass)
    }

    fn has_time_limit(&self) -> bool {
        self.goals.iter().any(|x| x.kind.is_time())
    }
}

/// One goal of the scenario being made.
#[derive(Clone, Debug, PartialEq)]
pub struct DraftGoalView {
    pub kind: GoalKind,
    /// Whether it is a pass goal rather than a fail goal.
    pub pass: bool,
    /// The player whose units a goal counts.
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
        goal_rule(self.kind, self.label.as_deref(), self.amount)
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

/// A change to the scenario being made.
#[derive(Clone, PartialEq, Eq, Debug)]
pub enum ScenarioEdit {
    AddGoal(NewGoal),
    /// Sets a goal's count, or a time limit's seconds.
    SetGoalAmount {
        goal: usize,
        amount: u32,
    },
    RemoveGoal(usize),
    RemoveMoment(usize),
    SetVision(VisionSetting),
    /// Whether each attempt gets other luck (the synced RNG seeded anew) or all the scenario's.
    SetVaryLuck(bool),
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

/// A goal being set up before it is added.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct GoalForm {
    pub(super) kind: NewKind,
    pub(super) owner: Option<u8>,
    pub(super) unit_type: Option<u16>,
    pub(super) amount: u32,
}

/// What the goal being set up counts.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub(super) enum NewKind {
    Kill,
    LoseAtMost,
    Within,
}

impl NewKind {
    /// The kind of goal the controls word it as: a time limit passes or fails depending on the
    /// goals it joins, which the host decides, so it is worded as the limit it is.
    fn goal_kind(self) -> GoalKind {
        match self {
            NewKind::Kill => GoalKind::Kill,
            NewKind::LoseAtMost => GoalKind::LoseMoreThan,
            NewKind::Within => GoalKind::TimeRunsOut,
        }
    }
}

/// The authoring controls' own state.
#[derive(Default)]
pub(super) struct Authoring {
    pub(super) goal_form: Option<GoalForm>,
}

impl Authoring {
    /// Lets go of whatever `Esc` lets go of first: a goal being set up.
    pub(super) fn escape(&mut self) -> bool {
        self.goal_form.take().is_some()
    }

    /// Lets go of everything a tool or mode change ends.
    pub(super) fn reset(&mut self) {
        self.goal_form = None;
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

/// Whether the amount of a goal of `kind` is one the controls set.
fn steps_amount(kind: GoalKind) -> bool {
    !matches!(
        kind,
        GoalKind::Spot | GoalKind::Gather | GoalKind::EnemyEnters
    )
}

/// An amount of a goal of `kind` as its stepper words it.
fn amount_label(kind: GoalKind, amount: u32) -> String {
    match kind.is_time() {
        true => clock(amount),
        false => amount.to_string(),
    }
}

/// The amount of a goal of `kind` stepped once from `amount`.
fn step_amount(kind: GoalKind, amount: u32, delta: i32) -> u32 {
    match kind {
        _ if kind.is_time() => step_seconds(amount, delta),
        GoalKind::LoseMoreThan => step_count(amount, delta, 0),
        _ => step_count(amount, delta, 1),
    }
}

/// A count stepped once from `count`, kept between `min` and the most a goal can count.
fn step_count(count: u32, delta: i32, min: u32) -> u32 {
    match delta.signum() {
        1 => (count + 1).min(MAX_COUNT),
        -1 => count.saturating_sub(1).max(min),
        _ => count,
    }
}

/// A row that names a part of the scenario and how much it has, opening it when clicked.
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

/// The scenario's part of the inspector: how many goals it has, the row opening the tool that makes
/// them. Returns the tool asked for.
pub(super) fn summary(ui: &mut Ui, view: &SandboxView) -> Option<Tool> {
    let draft = view.scenario_draft.as_ref()?;
    section(ui, &tr!("sandbox.scenarioSection", "Scenario"));
    let goals = match draft.goals.len() {
        0 => tr!("sandbox.scenarioNoneYet", "None yet"),
        count => tr_plural!(
            "sandbox.scenarioGoalCount",
            count as u64,
            one = "{{count}} goal",
            other = "{{count}} goals"
        ),
    };
    let goals_row = summary_row(
        ui,
        Id::new("sb_scenario_summary_goals"),
        Icon::Goals,
        &tr!("sandbox.scenarioGoals", "Goals"),
        &goals,
    );
    goals_row.clicked().then_some(Tool::Goals)
}

/// Why the scenario can't be made in this game.
fn unavailable(ui: &mut Ui) {
    note(
        ui,
        &tr!(
            "sandbox.scenarioUnavailableHere",
            "This game can't be saved as a scenario, so it can't hold goals."
        ),
    );
}

/// The Goals tool's inspector: the scenario's goals.
pub(super) fn goals(
    ui: &mut Ui,
    authoring: &mut Authoring,
    view: &SandboxView,
    asked: &mut Vec<SandboxCommand>,
) {
    let Some(draft) = &view.scenario_draft else {
        unavailable(ui);
        return;
    };
    let mut edit = |edit: ScenarioEdit| asked.push(SandboxCommand::EditScenario(edit));

    section(ui, &tr!("sandbox.scenarioGoals", "Goals"));
    if draft.goals.is_empty() {
        note(
            ui,
            &tr!(
                "sandbox.scenarioNoGoals",
                "No goals yet. A scenario needs a goal to pass to be played."
            ),
        );
    }
    for (index, goal) in draft.goals.iter().enumerate() {
        goal_row(ui, view, index, goal, &mut edit);
    }
    if !draft.goals.is_empty() && !draft.playable() {
        let width = ui.available_width();
        ui.label(
            text::body(12.5, BodyWeight::Regular)
                .with_color(theme::TEXT_WARNING)
                .job_wrapped(
                    &tr!(
                        "sandbox.scenarioNoPassGoalHere",
                        "Nothing to pass yet. Add a Kill goal or a time limit to play the \
                         scenario."
                    ),
                    width,
                ),
        );
    }

    match authoring.goal_form.clone() {
        Some(form) => goal_form(ui, authoring, view, form, &mut edit),
        None => add_goal_chips(ui, authoring, view, draft),
    }
}

/// One goal of the scenario: worded as the start card words it, with its count and a way to take it
/// out.
fn goal_row(
    ui: &mut Ui,
    view: &SandboxView,
    index: usize,
    goal: &DraftGoalView,
    edit: &mut impl FnMut(ScenarioEdit),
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
                    "sandbox.goalOwner",
                    "Counts {{owner}}'s units",
                    owner = owner
                )
            });
            hint(ui, &response, &rule, note.as_deref(), &[]);
        }
        // Some goals have no amount to set: a stepper's room is left empty for them.
        if steps_amount(goal.kind) {
            let label = amount_label(goal.kind, goal.amount);
            let delta = ui
                .push_id(("sb_scenario_goal_amount", index), |ui| {
                    widgets::stepper(ui, &label, vec2(stepper_width, CHIP_ROW))
                })
                .inner;
            if delta != 0 {
                let amount = step_amount(goal.kind, goal.amount, delta);
                if amount != goal.amount {
                    edit(ScenarioEdit::SetGoalAmount {
                        goal: index,
                        amount,
                    });
                }
            }
        } else {
            ui.allocate_space(vec2(stepper_width, CHIP_ROW));
        }
        let remove = ui
            .push_id(("sb_scenario_goal_remove", index), |ui| {
                icon_button(ui, Icon::Delete, remove_width, true)
            })
            .inner;
        hint(
            ui,
            &remove,
            &tr!("sandbox.scenarioRemoveGoal", "Remove goal"),
            None,
            &[],
        );
        if remove.clicked() {
            edit(ScenarioEdit::RemoveGoal(index));
        }
    });
    if let Some(available) = goal.available.filter(|&x| x < goal.amount) {
        let width = ui.available_width();
        ui.label(
            text::body(12.5, BodyWeight::Regular)
                .with_color(theme::TEXT_WARNING)
                .job_wrapped(
                    &tr_plural!(
                        "sandbox.scenarioGoalShort",
                        u64::from(available),
                        one = "Only {{count}} on the map now: no attempt can pass",
                        other = "Only {{count}} on the map now: no attempt can pass"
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
    draft: &ScenarioDraftView,
) {
    section(ui, &tr!("sandbox.scenarioAddGoal", "Add goal"));
    let full = draft.goals.len() >= MAX_GOALS;
    let others = view.players.iter().filter(|x| !x.you).count();
    let kinds = [
        (
            NewKind::Kill,
            tr!("sandbox.scenarioAddKill", "Kill units"),
            !full && others > 0,
        ),
        (
            NewKind::LoseAtMost,
            tr!("sandbox.scenarioAddLose", "Lose at most"),
            !full,
        ),
        (
            NewKind::Within,
            tr!("sandbox.scenarioAddTime", "Time limit"),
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
                "sandbox.scenarioGoalsFull",
                "A scenario has at most 8 goals."
            ))
        } else {
            match kind {
                NewKind::Kill if !enabled => Some(tr!(
                    "sandbox.scenarioNoOtherPlayer",
                    "There's no other player whose units could be killed."
                )),
                NewKind::Within if !enabled => Some(tr!(
                    "sandbox.scenarioOneTimeLimit",
                    "A scenario has one time limit."
                )),
                NewKind::Kill => Some(tr!(
                    "sandbox.scenarioAddKillNote",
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
fn new_form(kind: NewKind, view: &SandboxView) -> GoalForm {
    match kind {
        NewKind::Kill => {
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
        NewKind::LoseAtMost => GoalForm {
            kind,
            owner: view.you().map(|x| x.id),
            unit_type: None,
            amount: 0,
        },
        NewKind::Within => GoalForm {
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
    edit: &mut impl FnMut(ScenarioEdit),
) {
    let title = match form.kind {
        NewKind::Kill => tr!("sandbox.scenarioNewKill", "New goal: kill units"),
        NewKind::LoseAtMost => tr!("sandbox.scenarioNewLose", "New goal: lose at most"),
        NewKind::Within => tr!("sandbox.scenarioNewTime", "New goal: time limit"),
    };
    section(ui, &title);
    if form.kind == NewKind::Kill {
        let others: Vec<_> = view.players.iter().filter(|x| !x.you).collect();
        chip_rows(
            ui,
            others.len(),
            others.len().clamp(1, 2),
            |ui, index, width| {
                let player = others[index];
                let response = choice_chip(
                    ui,
                    Id::new(("sb_scenario_form_owner", player.id)),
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
    if form.kind != NewKind::Within
        && let Some(owner) = form.owner
    {
        let kinds: Vec<&RosterEntry> = view.roster.iter().filter(|x| x.owner == owner).collect();
        let any = tr!("sandbox.scenarioAnyUnit", "Any unit");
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
                Id::new(("sb_scenario_form_kind", index)),
                &text,
                None,
                form.unit_type == unit_type,
                width,
            );
            hint(ui, &response, &label, None, &[]);
            if response.clicked() && form.unit_type != unit_type {
                form.unit_type = unit_type;
                if form.kind == NewKind::Kill {
                    form.amount = count.clamp(1, MAX_COUNT);
                }
            }
        });
    }
    let preview = DraftGoalView {
        kind: form.kind.goal_kind(),
        pass: form.kind != NewKind::LoseAtMost,
        owner: None,
        label: form.unit_type.and_then(|x| unit_label(view, x)),
        amount: form.amount,
        available: None,
    };
    let rule = preview.rule();
    let label = match form.kind {
        NewKind::Within => clock(form.amount),
        _ => form.amount.to_string(),
    };
    let delta = widgets::stepper(ui, &label, vec2(ui.available_width(), CHIP_ROW));
    form.amount = match form.kind {
        NewKind::Within => step_seconds(form.amount, delta),
        NewKind::Kill => step_count(form.amount, delta, 1),
        NewKind::LoseAtMost => step_count(form.amount, delta, 0),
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
            &tr!("sandbox.scenarioAddGoalButton", "Add goal"),
            vec2(half, 34.0),
            widgets::ButtonPlate::primary(),
        );
        if cancel.clicked() {
            close = true;
        }
        if add.clicked() {
            let goal = match form.kind {
                NewKind::Kill => form.owner.map(|owner| NewGoal::Kill {
                    owner,
                    unit_type: form.unit_type,
                    count: form.amount.max(1),
                    label: preview.label.clone(),
                }),
                NewKind::LoseAtMost => Some(NewGoal::LoseAtMost {
                    unit_type: form.unit_type,
                    count: form.amount,
                    label: preview.label.clone(),
                }),
                NewKind::Within => Some(NewGoal::Within {
                    seconds: form.amount.clamp(1, MAX_SECONDS),
                }),
            };
            if let Some(goal) = goal {
                edit(ScenarioEdit::AddGoal(goal));
            }
            close = true;
        }
    });
    authoring.goal_form = (!close).then_some(form);
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn labels_are_cut_as_the_app_counts_them() {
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
    fn counts_stay_within_what_a_goal_can_count() {
        assert_eq!(step_count(1, -1, 1), 1);
        assert_eq!(step_count(0, -1, 0), 0);
        assert_eq!(step_count(MAX_COUNT, 1, 0), MAX_COUNT);
    }
}
