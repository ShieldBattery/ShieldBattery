//! A scenario being played: the HUD that stands where the builder's bar does, the start card under
//! it, the coaching drawn in the world, and the result docked where the builder's inspector is.
//!
//! Amber is the coach's ink: the marks drawn in the world and the callouts tied to them. Nothing
//! else here uses it.

use egui::{
    Area, Color32, Context, Frame, Id, Margin, Order, Pos2, Rect, Response, Sense, Shape, Stroke,
    StrokeKind, Ui, pos2, vec2,
};

use super::icons::{Icon, paint_icon};
use super::{
    BarLayout, CONSOLE_TOP, ChipSpec, EDGE_GAP, ITEM_GAP, PANEL_SHADOW, SandboxCommand, chip,
    divider, hint, inspector, row,
};
use super::{GoalKind, GoalState};
use crate::colors::{AMBER60, BLUE10, BLUE50, BLUE60, BLUE70, BLUE80, BLUE99};
use crate::kit::text::{self, BodyWeight};
use crate::kit::{theme, widgets};
use crate::tr;

/// The key that starts the next attempt, whatever the scenario is at.
pub const RESTART_KEY: &str = "F5";

/// Where a scenario being played is.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum PlayPhase {
    /// The start card is up, the world held still.
    Card,
    Running,
    /// The attempt is over and its result up.
    Ended,
}

/// One goal of the scenario and how it stands.
#[derive(Clone, PartialEq, Debug)]
pub struct PlayGoalView {
    pub kind: GoalKind,
    /// What the scenario calls the units it counts, if it names them.
    pub label: Option<String>,
    pub value: u32,
    pub target: u32,
    pub state: GoalState,
}

/// What the coaching marks, in the overlay's points.
#[derive(Clone, PartialEq, Debug)]
pub enum CoachMark {
    None,
    /// Move to the circle of `radius` around `to`, from the middle of the player's units.
    Move {
        from: Option<Pos2>,
        to: Pos2,
        radius: f32,
    },
    /// Attack the unit at `at`.
    Attack {
        at: Pos2,
        radius: f32,
    },
}

/// The moment the coaching shows.
#[derive(Clone, PartialEq, Debug)]
pub struct CoachView {
    pub mark: CoachMark,
    pub caption: Option<String>,
    /// The index of the moment among the scenario's.
    pub moment: usize,
}

/// How one attempt went.
#[derive(Clone, PartialEq, Debug)]
pub struct AttemptResultView {
    /// Which attempt it was, from 1.
    pub attempt: u32,
    pub passed: bool,
    pub seconds: f32,
    pub goals: Vec<PlayGoalView>,
}

/// Why a scenario can't be played in this game.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum PlayUnavailable {
    /// The game can't put the start position back after an attempt.
    NoReturn,
    /// It has no pass goal, so no attempt at it can pass.
    NoPassGoal,
}

/// What the host knows of the scenario being played.
#[derive(Clone, PartialEq, Debug)]
pub struct ScenarioPlayView {
    pub name: String,
    pub phase: PlayPhase,
    /// The attempt being made or last made, 0 before the first.
    pub attempt: u32,
    pub goals: Vec<PlayGoalView>,
    pub coach: Option<CoachView>,
    /// The attempt just ended, while its result is up.
    pub result: Option<AttemptResultView>,
    /// The last attempts, oldest first.
    pub history: Vec<AttemptResultView>,
    /// Why the scenario can't be played here, if it can't.
    pub unavailable: Option<PlayUnavailable>,
    /// Whether it is played from the builder, which `Esc` goes back to.
    pub from_builder: bool,
}

/// How many attempts the result's bars have room for.
const HISTORY_SLOTS: usize = 5;

/// The coach's ink.
const INK: Color32 = AMBER60;

/// The plate of the one button that moves the scenario on, filled so it reads as the action to take
/// over a busy game screen.
fn filled_plate() -> widgets::ButtonPlate {
    widgets::ButtonPlate {
        outer: BLUE70,
        inner: None,
        fill: BLUE50,
        label: theme::TEXT_PRIMARY,
        glow: Some(theme::alpha(BLUE60, 0.35)),
    }
}

/// `seconds` as minutes and seconds.
pub(super) fn clock(seconds: f32) -> String {
    let whole = seconds.max(0.0) as u32;
    format!("{}:{:02}", whole / 60, whole % 60)
}

/// What a goal counts, as its label over its counter in the HUD.
fn goal_label(goal: &PlayGoalView) -> String {
    let named = |plain: String, with: fn(String) -> String| match &goal.label {
        Some(label) => with(label.clone()),
        None => plain,
    };
    match goal.kind {
        GoalKind::Kill | GoalKind::Have | GoalKind::Reach | GoalKind::Spot | GoalKind::Gather => {
            match &goal.label {
                Some(label) => label.clone(),
                None => match goal.kind {
                    GoalKind::Kill => tr!("sandbox.goalKills", "Kills"),
                    GoalKind::Have => tr!("sandbox.goalHave", "Units"),
                    GoalKind::Reach => tr!("sandbox.goalReach", "In the area"),
                    GoalKind::Spot => tr!("sandbox.goalSpot", "Spotted"),
                    _ => tr!("sandbox.goalGather", "Gathered"),
                },
            }
        }
        GoalKind::Survive | GoalKind::TimeRunsOut => match &goal.label {
            Some(label) => label.clone(),
            None => tr!("sandbox.goalTime", "Time"),
        },
        GoalKind::LoseMoreThan => named(tr!("sandbox.goalLost", "Units lost"), |units| {
            tr!("sandbox.goalLostLabel", "{{units}} lost", units = units)
        }),
        GoalKind::EnemyEnters => match &goal.label {
            Some(label) => label.clone(),
            None => tr!("sandbox.goalIntruders", "Intruders"),
        },
    }
}

/// A goal as its rule, for the start card and the builder: what it counts, then what it asks of
/// it. The count stands after the label rather than in front of it, since the label is the
/// author's own text, in the one form whatever the count. `target` is a count, or seconds for the
/// goals of time.
pub(super) fn goal_rule(kind: GoalKind, label: Option<&str>, target: u32) -> String {
    let units = |plain: String| label.map_or(plain, String::from);
    match kind {
        GoalKind::Kill => tr!(
            "sandbox.goalRuleKill",
            "{{units}} to kill: {{count}}",
            count = target,
            units = units(tr!("sandbox.goalUnits", "Units"))
        ),
        GoalKind::Have => tr!(
            "sandbox.goalRuleHave",
            "{{units}} to have: {{count}}",
            count = target,
            units = units(tr!("sandbox.goalUnits", "Units"))
        ),
        GoalKind::Reach => tr!(
            "sandbox.goalRuleReach",
            "{{units}} in the area: {{count}}",
            count = target,
            units = units(tr!("sandbox.goalUnits", "Units"))
        ),
        GoalKind::Spot => tr!(
            "sandbox.goalRuleSpot",
            "Spot {{units}}",
            units = units(tr!("sandbox.goalAUnit", "a unit"))
        ),
        GoalKind::Gather => tr!(
            "sandbox.goalRuleGather",
            "{{resource}} to gather: {{count}}",
            count = target,
            resource = units(tr!("sandbox.goalResources", "Resources"))
        ),
        GoalKind::Survive => tr!(
            "sandbox.goalRuleSurvive",
            "Last until {{time}}",
            time = clock(target as f32)
        ),
        GoalKind::LoseMoreThan if target == 0 => tr!(
            "sandbox.goalRuleLoseNone",
            "{{units}} lost: none",
            units = units(tr!("sandbox.goalUnits", "Units"))
        ),
        GoalKind::LoseMoreThan => tr!(
            "sandbox.goalRuleLose",
            "{{units}} lost: at most {{count}}",
            count = target,
            units = units(tr!("sandbox.goalUnits", "Units"))
        ),
        GoalKind::EnemyEnters => tr!(
            "sandbox.goalRuleEnemyEnters",
            "Keep enemies out of {{area}}",
            area = units(tr!("sandbox.goalTheArea", "the area"))
        ),
        GoalKind::TimeRunsOut => tr!(
            "sandbox.goalRuleTime",
            "Time limit: {{time}}",
            time = clock(target as f32)
        ),
    }
}

/// What a goal counted, for a row of the result beside its counter.
fn goal_counted(goal: &PlayGoalView) -> String {
    let units = || {
        goal.label
            .clone()
            .unwrap_or_else(|| tr!("sandbox.goalUnits", "Units"))
    };
    match goal.kind {
        GoalKind::Kill => tr!("sandbox.goalKilled", "{{units}} killed", units = units()),
        GoalKind::Have => tr!("sandbox.goalHad", "{{units}} had", units = units()),
        GoalKind::Reach => tr!(
            "sandbox.goalReached",
            "{{units}} in the area",
            units = units()
        ),
        GoalKind::Spot => tr!("sandbox.goalSpotted", "{{units}} spotted", units = units()),
        GoalKind::Gather => tr!(
            "sandbox.goalGathered",
            "{{units}} gathered",
            units = units()
        ),
        GoalKind::LoseMoreThan => tr!("sandbox.goalLostLabel", "{{units}} lost", units = units()),
        GoalKind::EnemyEnters => tr!("sandbox.goalEntered", "Enemies in the area"),
        GoalKind::Survive | GoalKind::TimeRunsOut => tr!("sandbox.goalTime", "Time"),
    }
}

/// The counter of a goal: what has been counted, and what it is counted against.
fn goal_counter(goal: &PlayGoalView) -> (String, String) {
    match goal.kind.is_time() {
        false => (goal.value.to_string(), format!("/{}", goal.target)),
        true => (
            clock(goal.value as f32),
            format!("/{}", clock(goal.target as f32)),
        ),
    }
}

fn goal_color(state: GoalState) -> Color32 {
    match state {
        GoalState::Pending => theme::TEXT_PRIMARY,
        GoalState::Met => theme::TEXT_POSITIVE,
        GoalState::Failed => theme::TEXT_NEGATIVE,
    }
}

/// What the player asked of the scenario this frame, and the screen rects its surfaces own.
#[derive(Default)]
pub(super) struct PlayOutcome {
    pub commands: Vec<SandboxCommand>,
    pub hit_rects: Vec<Rect>,
}

/// Draws a frame of the scenario: the coaching under everything, then the HUD, and the start card
/// or the result.
pub(super) fn frame(ctx: &Context, play: &ScenarioPlayView, layout: &BarLayout) -> PlayOutcome {
    let mut out = PlayOutcome::default();
    let screen = ctx.viewport_rect();
    if let Some(coach) = &play.coach {
        coach_layer(ctx, coach, screen);
    }
    let hud = hud(ctx, play, layout, &mut out.commands);
    out.hit_rects.push(hud);
    if play.from_builder {
        let tag = builder_tag(ctx, hud, &mut out.commands);
        out.hit_rects.push(tag);
    }
    match play.phase {
        PlayPhase::Card => {
            out.hit_rects
                .push(start_card(ctx, play, screen, &mut out.commands));
        }
        PlayPhase::Running => {}
        PlayPhase::Ended => {
            if let Some(result) = &play.result {
                out.hit_rects
                    .push(result_panel(ctx, play, result, screen, &mut out.commands));
            }
        }
    }
    out
}

/// The HUD along the top: the scenario's name, the attempt, each goal's counter, Restart and
/// Leave. Returns where it is.
fn hud(
    ctx: &Context,
    play: &ScenarioPlayView,
    layout: &BarLayout,
    asked: &mut Vec<SandboxCommand>,
) -> Rect {
    let corner_radius = theme::radius(theme::RADIUS_PANEL);
    Area::new(Id::new("sb_scenario_hud"))
        .order(Order::Middle)
        .constrain(false)
        .fixed_pos(layout.origin)
        .show(ctx, |ui| {
            let frame = Frame::NONE
                .fill(theme::TIER0_FILL)
                .corner_radius(corner_radius)
                .shadow(PANEL_SHADOW)
                .inner_margin(Margin::symmetric(12, 6))
                .show(ui, |ui| {
                    row(ui, HUD_HEIGHT, |ui| {
                        ui.spacing_mut().item_spacing = vec2(ITEM_GAP + 4.0, 0.0);
                        hud_contents(ui, play, layout.compact, asked);
                    });
                });
            ui.painter().add(Shape::rect_stroke(
                frame.response.rect,
                corner_radius,
                Stroke::new(theme::HAIRLINE, theme::TIER0_STROKE),
                StrokeKind::Inside,
            ));
            frame.response.rect
        })
        .inner
}

/// The height of the HUD's row.
const HUD_HEIGHT: f32 = 40.0;

/// How wide the scenario's name may run in the HUD.
const NAME_WIDTH: f32 = 240.0;
const NAME_WIDTH_COMPACT: f32 = 190.0;

fn hud_contents(
    ui: &mut Ui,
    play: &ScenarioPlayView,
    compact: bool,
    asked: &mut Vec<SandboxCommand>,
) {
    let name_width = match compact {
        true => NAME_WIDTH_COMPACT,
        false => NAME_WIDTH,
    };
    stacked(
        ui,
        &tr!("sandbox.scenarioOverline", "Scenario"),
        |ui| {
            let spec = text::player_name(17.0);
            let galley = spec.layout(ui.ctx(), spec.job_truncated(&play.name, name_width));
            (galley, spec.color)
        },
        name_width.min(140.0),
    );
    divider(ui);
    let attempt = match play.attempt {
        0 => "–".to_string(),
        attempt => attempt.to_string(),
    };
    stacked(
        ui,
        &tr!("sandbox.attemptLabel", "Attempt"),
        |ui| {
            let spec = text::numeral_strong(22.0);
            (spec.galley(ui, &attempt), spec.color)
        },
        24.0,
    );
    divider(ui);
    for goal in &play.goals {
        let (value, of) = goal_counter(goal);
        let color = goal_color(goal.state);
        stacked(
            ui,
            &goal_label(goal),
            |ui| {
                let mut job = egui::text::LayoutJob::default();
                let big = text::numeral_strong(22.0).with_color(color);
                let small = text::numeral(15.0).with_color(theme::TEXT_DIM);
                job.append(&value, 0.0, big.format());
                job.append(&of, 1.0, small.format());
                (ui.ctx().fonts_mut(|fonts| fonts.layout_job(job)), color)
            },
            30.0,
        );
    }
    divider(ui);
    let restart = restart_button(ui, compact);
    hint(
        ui,
        &restart,
        &tr!("sandbox.attemptRestartTitle", "Restart the attempt"),
        Some(&tr!(
            "sandbox.attemptRestartNote",
            "Puts every unit back where the scenario starts and begins a new attempt."
        )),
        &[RESTART_KEY],
    );
    if restart.clicked() {
        asked.push(SandboxCommand::RetryAttempt);
    }
    // A scenario played from the builder goes back to it from its tag under the HUD instead.
    if play.from_builder {
        return;
    }
    let leave = chip(
        ui,
        ChipSpec::new(Icon::Leave, &tr!("sandbox.leave", "Leave"), true).danger(),
    );
    hint(
        ui,
        &leave,
        &tr!("sandbox.scenarioLeaveTitle", "Leave the scenario"),
        Some(&tr!("sandbox.leaveNote", "Closes the game.")),
        &[],
    );
    if leave.clicked() {
        asked.push(SandboxCommand::Leave);
    }
}

/// A small label in capitals over what `value` lays out, the two as one column at least
/// `min_width` wide.
fn stacked(
    ui: &mut Ui,
    label: &str,
    value: impl FnOnce(&Ui) -> (std::sync::Arc<egui::Galley>, Color32),
    min_width: f32,
) {
    let label_spec = text::column_label().with_size(10.5);
    let label = label_spec.galley(ui, label);
    let (value, color) = value(ui);
    let width = label.size().x.max(value.size().x).max(min_width);
    let (rect, _) = ui.allocate_exact_size(vec2(width, HUD_HEIGHT), Sense::hover());
    let painter = ui.painter();
    painter.galley(pos2(rect.left(), rect.top() + 1.0), label, label_spec.color);
    painter.galley(
        pos2(rect.left(), rect.bottom() - value.size().y + 2.0),
        value,
        color,
    );
}

/// Restart: a chip with its key.
fn restart_button(ui: &mut Ui, compact: bool) -> Response {
    let label = tr!("sandbox.attemptRestart", "Restart");
    let spec = super::chip_label_spec();
    let galley = (!compact).then(|| spec.galley(ui, &label));
    let key = widgets::kbd_size(ui, RESTART_KEY);
    let gap = 6.0;
    let icon = 18.0;
    let width = 10.0 + icon + gap + galley.as_ref().map_or(0.0, |x| x.size().x + gap) + key.x + 8.0;
    let (rect, response) = ui.allocate_exact_size(vec2(width, theme::HIT_PANEL), Sense::click());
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
    let mut x = rect.left() + 10.0;
    paint_icon(
        ui.painter(),
        pos2(x + icon * 0.5, rect.center().y),
        icon,
        Icon::Restart,
        color,
    );
    x += icon + gap;
    if let Some(galley) = galley {
        let width = galley.size().x;
        ui.painter().galley_with_override_text_color(
            pos2(x, rect.center().y - galley.size().y * 0.5),
            galley,
            color,
        );
        x += width + gap;
    }
    widgets::paint_kbd(
        ui,
        Rect::from_min_size(pos2(x, rect.center().y - key.y * 0.5), key),
        RESTART_KEY,
    );
    response
}

/// The start card, where the result of an attempt stands later (the inspector's place in the
/// builder, on the right under the resource readout), the world held still behind it. Returns
/// where it is.
fn start_card(
    ctx: &Context,
    play: &ScenarioPlayView,
    screen: Rect,
    asked: &mut Vec<SandboxCommand>,
) -> Rect {
    let (origin, _) = inspector::place(screen);
    let width = inspector::WIDTH;
    Area::new(Id::new("sb_scenario_card"))
        .order(Order::Middle)
        .constrain(false)
        .fixed_pos(origin)
        .show(ctx, |ui| {
            let corner_radius = theme::radius(theme::RADIUS_PANEL);
            let frame = Frame::NONE
                .fill(theme::alpha(BLUE10, 0.94))
                .corner_radius(corner_radius)
                .shadow(PANEL_SHADOW)
                .inner_margin(Margin::same(16))
                .show(ui, |ui| {
                    let content = width - 32.0;
                    ui.set_width(content);
                    ui.spacing_mut().item_spacing = vec2(0.0, 6.0);
                    ui.label(text::panel_title().job(&tr!("sandbox.scenarioOverline", "Scenario")));
                    ui.label(text::player_name(24.0).job_wrapped(&play.name, content));
                    ui.add_space(4.0);
                    widgets::divider(ui);
                    ui.add_space(2.0);
                    ui.label(text::column_label().job(&tr!("sandbox.scenarioGoals", "Goals")));
                    for goal in &play.goals {
                        let rule = goal_rule(goal.kind, goal.label.as_deref(), goal.target);
                        ui.label(text::body(15.0, BodyWeight::Medium).job_wrapped(&rule, content));
                    }
                    ui.add_space(10.0);
                    match &play.unavailable {
                        None => {
                            let spec = text::button_label(14.0).with_letter_spacing(1.6);
                            let start = widgets::plate_button(
                                ui,
                                &spec,
                                &tr!("sandbox.scenarioStart", "Start"),
                                vec2(content, 40.0),
                                filled_plate(),
                            );
                            if start.clicked() {
                                asked.push(SandboxCommand::StartAttempt);
                            }
                        }
                        Some(why) => {
                            let why = match why {
                                PlayUnavailable::NoReturn => tr!(
                                    "sandbox.scenarioUnavailable",
                                    "This game can't put the scenario's start position back after \
                                     an attempt, so the scenario can't be played here."
                                ),
                                PlayUnavailable::NoPassGoal => tr!(
                                    "sandbox.scenarioNoPassGoal",
                                    "This scenario has no goal to pass, so no attempt at it can \
                                     pass."
                                ),
                            };
                            ui.label(
                                text::body(14.0, BodyWeight::Medium)
                                    .with_color(theme::TEXT_NEGATIVE)
                                    .job_wrapped(&why, content),
                            );
                        }
                    }
                });
            ui.painter().add(Shape::rect_stroke(
                frame.response.rect,
                corner_radius,
                Stroke::new(theme::HAIRLINE, theme::TIER1_STROKE),
                StrokeKind::Inside,
            ));
            frame.response.rect
        })
        .inner
}

/// The tag under the HUD of a scenario played from the builder, saying so and how to go back to Edit,
/// which a click on it does too. Returns where it is.
fn builder_tag(ctx: &Context, hud: Rect, asked: &mut Vec<SandboxCommand>) -> Rect {
    Area::new(Id::new("sb_scenario_builder_tag"))
        .order(Order::Middle)
        .constrain(false)
        .fixed_pos(pos2(hud.left(), hud.bottom() + 8.0))
        .show(ctx, |ui| {
            let label = tr!("sandbox.scenarioFromBuilder", "Trying");
            let back = tr!("sandbox.scenarioBackToEdit", "back to Edit");
            let label_spec = text::body(13.0, BodyWeight::Semibold).with_color(BLUE99);
            let back_spec = text::body(13.0, BodyWeight::Medium).with_color(theme::TEXT_SECONDARY);
            let label = label_spec.galley(ui, &label);
            let dot = back_spec.galley(ui, "·");
            let back = back_spec.galley(ui, &back);
            let key = widgets::kbd_size(ui, "Esc");
            let gap = 6.0;
            let pad = vec2(12.0, 6.0);
            let content = vec2(
                label.size().x + gap + dot.size().x + gap + key.x + gap + back.size().x,
                key.y.max(label.size().y),
            );
            let (rect, response) =
                ui.allocate_exact_size(content + pad * 2.0, egui::Sense::click());
            let corner_radius = theme::radius(theme::RADIUS_PANEL);
            ui.painter()
                .rect_filled(rect, corner_radius, theme::alpha(BLUE10, 0.9));
            ui.painter().add(Shape::rect_stroke(
                rect,
                corner_radius,
                Stroke::new(theme::HAIRLINE, theme::alpha(BLUE80, 0.6)),
                StrokeKind::Inside,
            ));
            widgets::state_overlay(ui, &response, rect, corner_radius);
            widgets::focus_ring(ui, &response, rect, corner_radius);
            let y = rect.center().y;
            let mut x = rect.left() + pad.x;
            for (galley, color) in [(label, label_spec.color), (dot, back_spec.color)] {
                let width = galley.size().x;
                ui.painter()
                    .galley(pos2(x, y - galley.size().y * 0.5), galley, color);
                x += width + gap;
            }
            widgets::paint_kbd(
                ui,
                Rect::from_min_size(pos2(x, y - key.y * 0.5), key),
                "Esc",
            );
            x += key.x + gap;
            ui.painter()
                .galley(pos2(x, y - back.size().y * 0.5), back, back_spec.color);
            hint(
                ui,
                &response,
                &tr!("sandbox.scenarioBackTitle", "Back to Edit"),
                Some(&tr!(
                    "sandbox.scenarioBackNote",
                    "Stops the attempt and puts the edited position back, the scenario as you left it."
                )),
                &["Esc"],
            );
            if response.clicked() {
                asked.push(SandboxCommand::SetMode(super::Mode::Edit));
            }
            rect
        })
        .inner
}

/// The coaching for the moment shown, drawn in the world above the console: a dashed path ending
/// in a circle to move to, or a ring around the unit to attack, and the moment's caption in a
/// callout tied to its mark.
fn coach_layer(ctx: &Context, coach: &CoachView, screen: Rect) {
    let console_top = screen.top() + screen.height() * CONSOLE_TOP;
    let world = Rect::from_min_max(screen.min, pos2(screen.right(), console_top));
    let painter = ctx
        .layer_painter(egui::LayerId::new(
            Order::Background,
            Id::new("sb_scenario_coach"),
        ))
        .with_clip_rect(world);
    let ink = Stroke::new(2.5, INK);
    let anchor = match &coach.mark {
        CoachMark::None => None,
        CoachMark::Move { from, to, radius } => {
            if let Some(from) = from {
                let direction = *to - *from;
                let length = direction.length();
                if length > radius + 12.0 {
                    let unit = direction / length;
                    let start = *from + unit * 18.0;
                    let end = *to - unit * *radius;
                    painter.extend(Shape::dashed_line(&[start, end], ink, 10.0, 7.0));
                    // Chevrons along the way say which way it goes.
                    let normal = vec2(-unit.y, unit.x);
                    let span = (end - start).length();
                    let mut along = 46.0;
                    while along < span - 20.0 {
                        let tip = start + unit * along;
                        painter.add(Shape::line(
                            vec![
                                tip - unit * 7.0 + normal * 6.0,
                                tip,
                                tip - unit * 7.0 - normal * 6.0,
                            ],
                            Stroke::new(2.0, INK),
                        ));
                        along += 90.0;
                    }
                }
            }
            painter.circle_filled(*to, *radius, theme::alpha(INK, 0.12));
            painter.circle_stroke(*to, *radius, ink);
            painter.circle_filled(*to, 4.0, INK);
            Some((*to, *radius))
        }
        CoachMark::Attack { at, radius } => {
            painter.circle_stroke(*at, *radius, Stroke::new(3.0, INK));
            painter.circle_stroke(*at, radius + 5.0, Stroke::new(1.0, theme::alpha(INK, 0.6)));
            Some((*at, *radius + 5.0))
        }
    };
    let Some(caption) = coach.caption.as_deref().filter(|x| !x.trim().is_empty()) else {
        return;
    };
    callout(ctx, caption, anchor, world);
}

/// The caption of a moment in a small callout, to the right of its mark and tied to it by a leader
/// line, kept on the world's part of the screen. Without a mark it stands under the HUD's row.
fn callout(ctx: &Context, caption: &str, anchor: Option<(Pos2, f32)>, world: Rect) {
    let spec = text::body(15.0, BodyWeight::Medium);
    let galley = spec.layout(ctx, spec.job_wrapped(caption, 320.0));
    let pad = vec2(12.0, 8.0);
    let size = galley.size() + pad * 2.0;
    let margin = EDGE_GAP;
    let (rect, tie) = match anchor {
        Some((point, radius)) => {
            let mut left = point.x + radius + 28.0;
            if left + size.x > world.right() - margin {
                left = point.x - radius - 28.0 - size.x;
            }
            let top = (point.y - radius - 18.0 - size.y)
                .clamp(world.top() + 72.0, world.bottom() - size.y - margin);
            let rect = Rect::from_min_size(pos2(left.max(world.left() + margin), top), size);
            (rect, Some((point, radius)))
        }
        None => (
            Rect::from_min_size(
                pos2(world.center().x - size.x * 0.5, world.top() + 72.0),
                size,
            ),
            None,
        ),
    };
    let painter = ctx
        .layer_painter(egui::LayerId::new(
            Order::Background,
            Id::new("sb_scenario_callout"),
        ))
        .with_clip_rect(world);
    if let Some((point, radius)) = tie {
        let near = pos2(
            point.x.clamp(rect.left(), rect.right()),
            point.y.clamp(rect.top(), rect.bottom()),
        );
        let direction = (near - point).normalized();
        painter.line_segment(
            [point + direction * (radius + 2.0), near],
            Stroke::new(1.5, INK),
        );
    }
    let corner_radius = theme::radius(theme::RADIUS_PANEL);
    painter.rect_filled(rect, corner_radius, theme::alpha(BLUE10, 0.92));
    painter.add(Shape::rect_stroke(
        rect,
        corner_radius,
        Stroke::new(theme::HAIRLINE, INK),
        StrokeKind::Inside,
    ));
    let text_top = rect.top() + pad.y;
    painter.galley(pos2(rect.left() + pad.x, text_top), galley, spec.color);
}

/// The result of the attempt just ended, docked where the builder's inspector is. Returns where it
/// is.
fn result_panel(
    ctx: &Context,
    play: &ScenarioPlayView,
    result: &AttemptResultView,
    screen: Rect,
    asked: &mut Vec<SandboxCommand>,
) -> Rect {
    let (origin, _) = inspector::place(screen);
    let width = inspector::WIDTH;
    Area::new(Id::new("sb_scenario_result"))
        .order(Order::Middle)
        .constrain(false)
        .fixed_pos(origin)
        .show(ctx, |ui| {
            let corner_radius = theme::radius(theme::RADIUS_PANEL);
            let frame = Frame::NONE
                .fill(theme::alpha(BLUE10, 0.94))
                .corner_radius(corner_radius)
                .shadow(PANEL_SHADOW)
                .inner_margin(Margin::same(16))
                .show(ui, |ui| {
                    let content = width - 32.0;
                    ui.set_width(content);
                    ui.spacing_mut().item_spacing = vec2(0.0, 6.0);
                    result_contents(ui, play, result, content, asked);
                });
            ui.painter().add(Shape::rect_stroke(
                frame.response.rect,
                corner_radius,
                Stroke::new(theme::HAIRLINE, theme::TIER1_STROKE),
                StrokeKind::Inside,
            ));
            frame.response.rect
        })
        .inner
}

fn result_contents(
    ui: &mut Ui,
    play: &ScenarioPlayView,
    result: &AttemptResultView,
    content: f32,
    asked: &mut Vec<SandboxCommand>,
) {
    row(ui, 30.0, |ui| {
        ui.spacing_mut().item_spacing.x = 10.0;
        let title = tr!(
            "sandbox.attemptTitle",
            "Attempt {{attempt}}",
            attempt = result.attempt
        );
        ui.label(text::player_name(24.0).job(&title));
        let (label, color) = match result.passed {
            true => (tr!("sandbox.attemptPassed", "Passed"), theme::TEXT_POSITIVE),
            false => (
                tr!("sandbox.attemptFailed", "Not passed"),
                theme::TEXT_NEGATIVE,
            ),
        };
        status_chip(ui, &label, color);
    });
    ui.label(
        text::body(13.0, BodyWeight::Regular)
            .with_color(theme::TEXT_SECONDARY)
            .job(&clock(result.seconds)),
    );
    ui.add_space(4.0);
    widgets::divider(ui);
    ui.label(text::column_label().job(&tr!("sandbox.scenarioGoals", "Goals")));
    for goal in &result.goals {
        result_goal_row(ui, goal, content);
    }
    ui.add_space(4.0);
    if play.history.len() > 1 {
        ui.label(text::column_label().job(&tr!("sandbox.attemptsLast", "Last attempts")));
        history_bars(ui, &play.history, content);
        ui.add_space(4.0);
    }
    let spec = text::button_label(14.0).with_letter_spacing(1.6);
    let retry = widgets::plate_button(
        ui,
        &spec,
        &tr!("sandbox.attemptRetry", "Try again"),
        vec2(content, 40.0),
        filled_plate(),
    );
    widgets::paint_button_kbd(ui, retry.rect, RESTART_KEY);
    if retry.clicked() {
        asked.push(SandboxCommand::RetryAttempt);
    }
}

fn status_chip(ui: &mut Ui, label: &str, color: Color32) {
    let spec = text::body(12.0, BodyWeight::Semibold).with_letter_spacing(0.6);
    let galley = spec.galley(ui, label);
    let (rect, _) = ui.allocate_exact_size(galley.size() + vec2(16.0, 8.0), Sense::hover());
    let corner_radius = theme::radius(theme::RADIUS_CHIP);
    ui.painter()
        .rect_filled(rect, corner_radius, theme::alpha(color, 0.14));
    ui.painter().add(Shape::rect_stroke(
        rect,
        corner_radius,
        Stroke::new(theme::HAIRLINE, theme::alpha(color, 0.6)),
        StrokeKind::Inside,
    ));
    ui.painter().galley_with_override_text_color(
        rect.center() - galley.size() * 0.5,
        galley,
        color,
    );
}

fn result_goal_row(ui: &mut Ui, goal: &PlayGoalView, content: f32) {
    let (rect, _) = ui.allocate_exact_size(vec2(content, 26.0), Sense::hover());
    let label_spec = text::body(14.0, BodyWeight::Medium);
    let label = label_spec.galley(ui, &goal_counted(goal));
    let (value, of) = goal_counter(goal);
    let value_spec = text::numeral_strong(18.0).with_color(goal_color(goal.state));
    let value = value_spec.galley(ui, &format!("{value}{of}"));
    let mark = match goal.state {
        GoalState::Met => tr!("sandbox.goalMet", "Met"),
        GoalState::Failed => tr!("sandbox.goalNotMet", "Not met"),
        GoalState::Pending => String::new(),
    };
    let mark_spec = text::body(12.0, BodyWeight::Semibold).with_color(goal_color(goal.state));
    let mark = mark_spec.galley(ui, &mark);
    let painter = ui.painter();
    painter.galley(
        pos2(rect.left(), rect.center().y - label.size().y * 0.5),
        label,
        label_spec.color,
    );
    let mark_width = 58.0;
    painter.galley(
        pos2(
            rect.right() - mark_width - value.size().x - 6.0,
            rect.center().y - value.size().y * 0.5,
        ),
        value,
        value_spec.color,
    );
    painter.galley(
        pos2(
            rect.right() - mark.size().x,
            rect.center().y - mark.size().y * 0.5,
        ),
        mark,
        mark_spec.color,
    );
}

/// The last attempts as small bars, a passed one lit, each under its number and how long it took.
fn history_bars(ui: &mut Ui, history: &[AttemptResultView], content: f32) {
    let height = 44.0;
    let (rect, _) = ui.allocate_exact_size(vec2(content, height + 16.0), Sense::hover());
    let slots = HISTORY_SLOTS;
    let gap = 8.0;
    let bar_width = (content - gap * (slots as f32 - 1.0)) / slots as f32;
    let painter = ui.painter();
    let label_spec = text::numeral(12.0).with_color(theme::TEXT_DIM);
    for (i, attempt) in history.iter().enumerate() {
        let left = rect.left() + i as f32 * (bar_width + gap);
        let full = Rect::from_min_size(pos2(left, rect.top()), vec2(bar_width, height));
        painter.rect_filled(full, theme::radius(2), theme::alpha(BLUE80, 0.08));
        let (color, filled) = match attempt.passed {
            true => (theme::alpha(theme::TEXT_POSITIVE, 0.75), height),
            false => (theme::alpha(theme::TEXT_NEGATIVE, 0.55), height * 0.35),
        };
        let bar = Rect::from_min_max(pos2(full.left(), full.bottom() - filled), full.max);
        painter.rect_filled(bar, theme::radius(2), color);
        let galley = label_spec.galley(
            ui,
            &format!("{} · {}", attempt.attempt, clock(attempt.seconds)),
        );
        painter.galley(
            pos2(full.center().x - galley.size().x * 0.5, full.bottom() + 2.0),
            galley,
            label_spec.color,
        );
    }
}
