//! A drill being played: the HUD that stands where the builder's bar does, the start card under
//! it, the coaching drawn in the world, and the result docked where the builder's inspector is.
//!
//! Amber is the coach's ink: the marks drawn in the world, the callouts tied to them and the speed
//! while it is below full speed. Nothing else here uses it.

use egui::{
    Area, Color32, Context, Frame, Id, Margin, Order, Pos2, Rect, Response, Sense, Shape, Stroke,
    StrokeKind, Ui, Vec2, pos2, vec2,
};

use super::icons::{Icon, paint_icon};
use super::{
    BarLayout, CONSOLE_TOP, ChipSpec, EDGE_GAP, ITEM_GAP, PANEL_SHADOW, SandboxCommand, chip,
    divider, hint, inspector, row,
};
use crate::colors::{
    AMBER10, AMBER50, AMBER60, AMBER80, BLUE10, BLUE50, BLUE60, BLUE70, BLUE80, BLUE99,
};
use crate::kit::text::{self, BodyWeight};
use crate::kit::{motion, theme, widgets};
use crate::{tr, tr_plural};

/// The key that starts the next rep, whatever the drill is at.
pub const RESTART_KEY: &str = "F5";

/// Where a drill is.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum DrillPhase {
    /// The start card is up, the world held still.
    Card,
    Running,
    /// A step holds the world still until the player gives the order it asks for.
    Waiting,
    /// The rep is over and its result up.
    Ended,
}

/// What a goal counts.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum GoalKind {
    /// Units of another player killed.
    Kill,
    /// The player's own units lost.
    Lost,
    /// Seconds of game time.
    Time,
}

/// How a goal stands.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum GoalState {
    Pending,
    Met,
    Failed,
}

/// One goal of the drill and how it stands.
#[derive(Clone, PartialEq, Debug)]
pub struct DrillGoalView {
    pub kind: GoalKind,
    /// What the drill calls the units it counts, if it names them.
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

/// The step the coaching shows.
#[derive(Clone, PartialEq, Debug)]
pub struct CoachView {
    pub mark: CoachMark,
    pub caption: Option<String>,
    pub step: usize,
}

/// How one rep went.
#[derive(Clone, PartialEq, Debug)]
pub struct RepView {
    pub rep: u32,
    pub passed: bool,
    pub seconds: f32,
    /// The speed it ran at, as a multiple of full speed.
    pub speed: f32,
    /// How far it got towards its kills, 0 to 1.
    pub progress: f32,
    pub goals: Vec<DrillGoalView>,
}

/// Why a drill can't be played in this game.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum DrillUnavailable {
    /// The game can't put the start position back after a rep.
    NoReturn,
    /// It has neither a Kill goal nor a time limit, so no rep of it can end.
    NoEnd,
}

/// What the host knows of the drill being played.
#[derive(Clone, PartialEq, Debug)]
pub struct DrillView {
    pub name: String,
    pub aim: String,
    pub phase: DrillPhase,
    /// The rep being played or last played, 0 before the first.
    pub rep: u32,
    /// The speed of the rep being played, or of the next one.
    pub speed: f32,
    /// The drill's speeds, slowest first.
    pub speeds: Vec<f32>,
    pub goals: Vec<DrillGoalView>,
    pub coach: Option<CoachView>,
    /// The rep just ended, while its result is up.
    pub result: Option<RepView>,
    /// The last reps, oldest first.
    pub history: Vec<RepView>,
    pub drill_passed: bool,
    /// How many reps in a row have passed at the next rep's speed.
    pub passes_in_row: u32,
    /// Counts up each time the speed steps up, beside the speed it stepped up to.
    pub stepped_up: Option<(u32, f32)>,
    /// Why the drill can't be played here, if it can't.
    pub unavailable: Option<DrillUnavailable>,
    /// Whether it is played from the builder, which `Esc` goes back to.
    pub testing: bool,
}

/// How many reps the result's bars have room for.
const HISTORY_SLOTS: usize = 5;

/// How many reps passed in a row step the speed up.
const PASSES_TO_STEP_UP: u32 = 2;

/// The coach's ink.
const INK: Color32 = AMBER60;

/// The plate of the one button that moves the drill on, filled so it reads as the action to take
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

/// `speed` as the drill names it: "0.5×".
pub fn speed_text(speed: f32) -> String {
    format!("{speed}×")
}

fn is_slow(speed: f32) -> bool {
    speed < 0.99
}

/// `seconds` as minutes and seconds.
fn clock(seconds: f32) -> String {
    let whole = seconds.max(0.0) as u32;
    format!("{}:{:02}", whole / 60, whole % 60)
}

/// What a goal counts, as its label over its counter in the HUD.
fn goal_label(goal: &DrillGoalView) -> String {
    match (goal.kind, &goal.label) {
        (GoalKind::Kill, Some(label)) => label.clone(),
        (GoalKind::Kill, None) => tr!("sandbox.drillKills", "Kills"),
        (GoalKind::Lost, Some(label)) => {
            tr!("sandbox.drillLostLabel", "{{units}} lost", units = label)
        }
        (GoalKind::Lost, None) => tr!("sandbox.drillLost", "Units lost"),
        (GoalKind::Time, Some(label)) => label.clone(),
        (GoalKind::Time, None) => tr!("sandbox.drillTime", "Time"),
    }
}

/// A goal as its rule, for the start card: what it counts, then what it asks of it. The count
/// stands after the label rather than in front of it, since the label is the author's own text,
/// in the one form whatever the count.
pub(super) fn goal_rule(goal: &DrillGoalView) -> String {
    let units = || {
        goal.label
            .clone()
            .unwrap_or_else(|| tr!("sandbox.drillUnits", "Units"))
    };
    match goal.kind {
        GoalKind::Kill => tr!(
            "sandbox.drillGoalKill",
            "{{units}} to kill: {{count}}",
            count = goal.target,
            units = units()
        ),
        GoalKind::Lost if goal.target == 0 => tr!(
            "sandbox.drillGoalLoseNone",
            "{{units}} lost: none",
            units = units()
        ),
        GoalKind::Lost => tr!(
            "sandbox.drillGoalLose",
            "{{units}} lost: at most {{count}}",
            count = goal.target,
            units = units()
        ),
        GoalKind::Time => tr!(
            "sandbox.drillGoalTime",
            "Time limit: {{time}}",
            time = clock(goal.target as f32)
        ),
    }
}

/// What a goal counted, for a row of the result beside its counter.
fn goal_counted(goal: &DrillGoalView) -> String {
    let units = || {
        goal.label
            .clone()
            .unwrap_or_else(|| tr!("sandbox.drillUnits", "Units"))
    };
    match goal.kind {
        GoalKind::Kill => tr!("sandbox.drillKilled", "{{units}} killed", units = units()),
        GoalKind::Lost => tr!("sandbox.drillLostLabel", "{{units}} lost", units = units()),
        GoalKind::Time => tr!("sandbox.drillTime", "Time"),
    }
}

/// The counter of a goal: what has been counted, and what it is counted against.
fn goal_counter(goal: &DrillGoalView) -> (String, String) {
    match goal.kind {
        GoalKind::Kill | GoalKind::Lost => (goal.value.to_string(), format!("/{}", goal.target)),
        GoalKind::Time => (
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

/// What the player asked of the drill this frame, and the screen rects its surfaces own.
#[derive(Default)]
pub(super) struct DrillOutcome {
    pub commands: Vec<SandboxCommand>,
    pub hit_rects: Vec<Rect>,
}

/// Draws a frame of the drill: the coaching under everything, then the HUD, and the start card,
/// the waiting tag or the result.
pub(super) fn frame(ctx: &Context, drill: &DrillView, layout: &BarLayout) -> DrillOutcome {
    let mut out = DrillOutcome::default();
    let screen = ctx.viewport_rect();
    if let Some(coach) = drill.coach.as_ref().filter(|_| is_slow(drill.speed)) {
        coach_layer(ctx, coach, drill.phase == DrillPhase::Waiting, screen);
    }
    let hud = hud(ctx, drill, layout, &mut out.commands);
    out.hit_rects.push(hud);
    // The notices under the HUD stand under the tag of a drill played from the builder.
    let above_notices = match drill.testing {
        true => {
            let tag = testing_tag(ctx, hud, &mut out.commands);
            out.hit_rects.push(tag);
            hud.union(tag)
        }
        false => hud,
    };
    match drill.phase {
        DrillPhase::Card => {
            out.hit_rects
                .push(start_card(ctx, drill, screen, &mut out.commands));
        }
        DrillPhase::Waiting => waiting_tag(ctx, above_notices),
        DrillPhase::Running => step_up_notice(ctx, drill, above_notices),
        DrillPhase::Ended => {
            if let Some(result) = &drill.result {
                out.hit_rects
                    .push(result_panel(ctx, drill, result, screen, &mut out.commands));
            }
        }
    }
    out
}

/// The HUD along the top: the drill's name, the rep, the speed, each goal's counter, Restart and
/// Leave. Returns where it is.
fn hud(
    ctx: &Context,
    drill: &DrillView,
    layout: &BarLayout,
    asked: &mut Vec<SandboxCommand>,
) -> Rect {
    let corner_radius = theme::radius(theme::RADIUS_PANEL);
    Area::new(Id::new("sb_drill_hud"))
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
                        hud_contents(ui, drill, layout.compact, asked);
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

/// How wide the drill's name may run in the HUD.
const NAME_WIDTH: f32 = 240.0;
const NAME_WIDTH_COMPACT: f32 = 190.0;

fn hud_contents(ui: &mut Ui, drill: &DrillView, compact: bool, asked: &mut Vec<SandboxCommand>) {
    let name_width = match compact {
        true => NAME_WIDTH_COMPACT,
        false => NAME_WIDTH,
    };
    stacked(
        ui,
        &tr!("sandbox.drillOverline", "Drill"),
        |ui| {
            let spec = text::player_name(17.0);
            let galley = spec.layout(ui.ctx(), spec.job_truncated(&drill.name, name_width));
            (galley, spec.color)
        },
        name_width.min(140.0),
    );
    divider(ui);
    let rep = match drill.rep {
        0 => "–".to_string(),
        rep => rep.to_string(),
    };
    stacked(
        ui,
        &tr!("sandbox.drillRep", "Rep"),
        |ui| {
            let spec = text::numeral_strong(22.0);
            (spec.galley(ui, &rep), spec.color)
        },
        24.0,
    );
    speed_pill(ui, drill.speed, compact);
    divider(ui);
    for goal in &drill.goals {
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
        &tr!("sandbox.drillRestartTitle", "Restart the rep"),
        Some(&tr!(
            "sandbox.drillRestartNote",
            "Puts every unit back where the drill starts and plays a new rep."
        )),
        &[RESTART_KEY],
    );
    if restart.clicked() {
        asked.push(SandboxCommand::RetryDrill);
    }
    // A drill played from the builder goes back to it from its tag under the HUD instead.
    if drill.testing {
        return;
    }
    let leave = chip(
        ui,
        ChipSpec::new(Icon::Leave, &tr!("sandbox.leave", "Leave"), true).danger(),
    );
    hint(
        ui,
        &leave,
        &tr!("sandbox.drillLeaveTitle", "Leave the drill"),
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

/// The speed the rep runs at: amber while it is below full speed, when the coach is drawing.
fn speed_pill(ui: &mut Ui, speed: f32, compact: bool) -> Response {
    let spec = text::numeral_strong(17.0);
    let label = speed_text(speed);
    let galley = spec.galley(ui, &label);
    let width = galley.size().x + if compact { 16.0 } else { 22.0 };
    let (rect, response) = ui.allocate_exact_size(vec2(width, 26.0), Sense::hover());
    let pill = theme::radius(13);
    let painter = ui.painter();
    let color = match is_slow(speed) {
        true => {
            painter.rect_filled(rect, pill, INK);
            AMBER10
        }
        false => {
            painter.add(Shape::rect_stroke(
                rect,
                pill,
                Stroke::new(theme::HAIRLINE, theme::CHIP_STROKE),
                StrokeKind::Inside,
            ));
            theme::TEXT_PRIMARY
        }
    };
    painter.galley_with_override_text_color(rect.center() - galley.size() * 0.5, galley, color);
    let note = match is_slow(speed) {
        true => tr!(
            "sandbox.drillSpeedSlowNote",
            "The game runs slower while the coach shows you what to do."
        ),
        false => tr!(
            "sandbox.drillSpeedFullNote",
            "Full speed: no guidance, just the goals."
        ),
    };
    hint(
        ui,
        &response,
        &tr!("sandbox.drillSpeedTitle", "Speed"),
        Some(&note),
        &[],
    );
    response
}

/// Restart: a chip with its key.
fn restart_button(ui: &mut Ui, compact: bool) -> Response {
    let label = tr!("sandbox.drillRestart", "Restart");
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

/// The start card, where the result of a rep stands later (the inspector's place in the builder,
/// on the right under the resource readout), the world held still behind it. Returns where it is.
fn start_card(
    ctx: &Context,
    drill: &DrillView,
    screen: Rect,
    asked: &mut Vec<SandboxCommand>,
) -> Rect {
    let (origin, _) = inspector::place(screen);
    let width = inspector::WIDTH;
    Area::new(Id::new("sb_drill_card"))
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
                    ui.label(text::panel_title().job(&tr!("sandbox.drillOverline", "Drill")));
                    ui.label(text::player_name(24.0).job_wrapped(&drill.name, content));
                    ui.label(
                        text::body(14.5, BodyWeight::Regular)
                            .with_color(theme::TEXT_SECONDARY)
                            .job_wrapped(&drill.aim, content),
                    );
                    ui.add_space(4.0);
                    widgets::divider(ui);
                    ui.add_space(2.0);
                    ui.label(text::column_label().job(&tr!("sandbox.drillGoals", "Goals")));
                    for goal in &drill.goals {
                        ui.label(
                            text::body(15.0, BodyWeight::Medium)
                                .job_wrapped(&goal_rule(goal), content),
                        );
                    }
                    ui.add_space(4.0);
                    speeds_line(ui, drill, content);
                    ui.add_space(6.0);
                    match &drill.unavailable {
                        None => {
                            let spec = text::button_label(14.0).with_letter_spacing(1.6);
                            let start = widgets::plate_button(
                                ui,
                                &spec,
                                &tr!("sandbox.drillStart", "Start"),
                                vec2(content, 40.0),
                                filled_plate(),
                            );
                            if start.clicked() {
                                asked.push(SandboxCommand::StartDrill);
                            }
                        }
                        Some(why) => {
                            let why = match why {
                                DrillUnavailable::NoReturn => tr!(
                                    "sandbox.drillUnavailable",
                                    "This game can't put the drill's start position back after a \
                                     rep, so the drill can't be played here."
                                ),
                                DrillUnavailable::NoEnd => tr!(
                                    "sandbox.drillCantEnd",
                                    "This drill has no Kill goal and no time limit, so a rep of it \
                                     can't end."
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

/// The speeds the drill steps through, the first lit, and how it steps up.
fn speeds_line(ui: &mut Ui, drill: &DrillView, content: f32) {
    row(ui, 26.0, |ui| {
        ui.spacing_mut().item_spacing.x = 6.0;
        for (i, &speed) in drill.speeds.iter().enumerate() {
            if i > 0 {
                ui.label(
                    text::body(13.0, BodyWeight::Regular)
                        .with_color(theme::TEXT_DIM)
                        .job("›"),
                );
            }
            speed_pill(ui, speed, true);
        }
    });
    let first = drill.speeds.first().copied().unwrap_or(1.0);
    let line = match is_slow(first) {
        true => tr!(
            "sandbox.drillStartsSlow",
            "Starts at {{speed}} with guidance. Pass twice in a row to speed up; pass at 1× \
             without guidance to finish.",
            speed = speed_text(first)
        ),
        false => tr!(
            "sandbox.drillStartsFull",
            "Played at full speed without guidance."
        ),
    };
    ui.label(
        text::body(13.0, BodyWeight::Regular)
            .with_color(theme::TEXT_SECONDARY)
            .job_wrapped(&line, content),
    );
}

/// The tag under the HUD of a drill played from the builder, saying so and how to go back to Edit,
/// which a click on it does too. Returns where it is.
fn testing_tag(ctx: &Context, hud: Rect, asked: &mut Vec<SandboxCommand>) -> Rect {
    Area::new(Id::new("sb_drill_testing"))
        .order(Order::Middle)
        .constrain(false)
        .fixed_pos(pos2(hud.left(), hud.bottom() + 8.0))
        .show(ctx, |ui| {
            let label = tr!("sandbox.drillTesting", "Testing");
            let back = tr!("sandbox.drillBackToEdit", "back to Edit");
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
                &tr!("sandbox.drillBackTitle", "Back to Edit"),
                Some(&tr!(
                    "sandbox.drillBackNote",
                    "Stops the drill and puts the edited position back, the drill as you left it."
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

/// The quiet tag under the HUD while a step holds the world still.
fn waiting_tag(ctx: &Context, hud: Rect) {
    let area = Area::new(Id::new("sb_drill_waiting"))
        .order(Order::Middle)
        .interactable(false)
        .constrain(false)
        .fixed_pos(pos2(hud.left(), hud.bottom() + 8.0));
    area.show(ctx, |ui| {
        let corner_radius = theme::radius(theme::RADIUS_PANEL);
        let frame = Frame::NONE
            .fill(theme::alpha(BLUE10, 0.88))
            .corner_radius(corner_radius)
            .inner_margin(Margin::symmetric(12, 6))
            .show(ui, |ui| {
                row(ui, 20.0, |ui| {
                    ui.spacing_mut().item_spacing.x = 8.0;
                    let (dot, _) = ui.allocate_exact_size(Vec2::splat(10.0), Sense::hover());
                    ui.painter().circle_filled(dot.center(), 4.0, INK);
                    ui.label(
                        text::body(14.0, BodyWeight::Medium)
                            .job(&tr!("sandbox.drillWaiting", "Waiting for you")),
                    );
                });
            });
        ui.painter().add(Shape::rect_stroke(
            frame.response.rect,
            corner_radius,
            Stroke::new(theme::HAIRLINE, theme::alpha(AMBER50, 0.6)),
            StrokeKind::Inside,
        ));
    });
}

/// How long the notice of a speed step-up stays, in seconds.
const STEP_UP_SECS: f64 = 4.0;

/// The notice under the HUD as a rep starts at a faster speed than the reps before.
fn step_up_notice(ctx: &Context, drill: &DrillView, hud: Rect) {
    let Some((count, speed)) = drill.stepped_up else {
        return;
    };
    let id = Id::new("sb_drill_step_up");
    let now = ctx.input(|input| input.time);
    let shown_since = ctx.data_mut(|data| {
        let entry = data.get_temp_mut_or_insert_with(id, || (count, now));
        if entry.0 != count {
            *entry = (count, now);
        }
        entry.1
    });
    let remaining = STEP_UP_SECS - (now - shown_since);
    if remaining > 0.0 {
        ctx.request_repaint_after_secs(remaining as f32);
    }
    let text = match is_slow(speed) {
        true => tr!(
            "sandbox.drillSteppedUp",
            "Two passes in a row: now at {{speed}}.",
            speed = speed_text(speed)
        ),
        false => tr!(
            "sandbox.drillSteppedUpFull",
            "Two passes in a row: now at full speed, without guidance."
        ),
    };
    let area = Area::new(Id::new("sb_drill_step_up_area"))
        .order(Order::Middle)
        .interactable(false)
        .constrain(false)
        .fixed_pos(pos2(hud.left(), hud.bottom() + 8.0));
    motion::presence_area(
        ctx,
        Id::new("sb_drill_step_up_presence"),
        remaining > 0.0,
        area,
        |ui| {
            ui.style_mut().wrap_mode = Some(egui::TextWrapMode::Extend);
            let corner_radius = theme::radius(theme::RADIUS_PANEL);
            let frame = Frame::NONE
                .fill(theme::alpha(BLUE10, 0.9))
                .corner_radius(corner_radius)
                .inner_margin(Margin::symmetric(14, 8))
                .show(ui, |ui| {
                    ui.label(text::body(15.0, BodyWeight::Semibold).job(&text));
                });
            ui.painter().add(Shape::rect_stroke(
                frame.response.rect,
                corner_radius,
                Stroke::new(theme::HAIRLINE, theme::alpha(BLUE80, 0.5)),
                StrokeKind::Inside,
            ));
            frame.response.rect
        },
    );
}

/// The coaching for the current step, drawn in the world above the console: a dashed path ending
/// in a circle to move to, or a ring around the unit to attack, and the step's caption in a callout
/// tied to its mark.
fn coach_layer(ctx: &Context, coach: &CoachView, waiting: bool, screen: Rect) {
    let console_top = screen.top() + screen.height() * CONSOLE_TOP;
    let world = Rect::from_min_max(screen.min, pos2(screen.right(), console_top));
    let painter = ctx
        .layer_painter(egui::LayerId::new(
            Order::Background,
            Id::new("sb_drill_coach"),
        ))
        .with_clip_rect(world);
    let time = ctx.input(|input| input.time);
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
            let pulse = match waiting {
                true => ((time * std::f64::consts::TAU / 1.2).sin() * 0.5 + 0.5) as f32,
                false => 0.0,
            };
            if waiting {
                ctx.request_repaint_after_secs(1.0 / 12.0);
                painter.circle_stroke(
                    *at,
                    radius + 8.0 + pulse * 6.0,
                    Stroke::new(2.0, theme::alpha(INK, 0.35 * (1.0 - pulse) + 0.15)),
                );
            }
            painter.circle_stroke(*at, *radius, Stroke::new(3.0, INK));
            painter.circle_stroke(*at, radius + 5.0, Stroke::new(1.0, theme::alpha(INK, 0.6)));
            Some((*at, *radius + 5.0))
        }
    };
    let Some(caption) = coach.caption.as_deref().filter(|x| !x.trim().is_empty()) else {
        return;
    };
    callout(ctx, caption, waiting, anchor, world);
}

/// The caption of a step in a small callout, to the right of its mark and tied to it by a leader
/// line, kept on the world's part of the screen. Without a mark it stands under the HUD's row.
fn callout(ctx: &Context, caption: &str, waiting: bool, anchor: Option<(Pos2, f32)>, world: Rect) {
    let spec = text::body(15.0, BodyWeight::Medium);
    let note_spec = text::body(12.5, BodyWeight::Medium).with_color(AMBER80);
    let galley = spec.layout(ctx, spec.job_wrapped(caption, 320.0));
    let note = waiting.then(|| {
        note_spec.layout(
            ctx,
            note_spec.job(&tr!("sandbox.drillWaitingNote", "The game waits for you")),
        )
    });
    let pad = vec2(12.0, 8.0);
    let size = vec2(
        galley
            .size()
            .x
            .max(note.as_ref().map_or(0.0, |x| x.size().x)),
        galley.size().y + note.as_ref().map_or(0.0, |x| x.size().y + 2.0),
    ) + pad * 2.0;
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
            Id::new("sb_drill_callout"),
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
    let caption_height = galley.size().y;
    painter.galley(pos2(rect.left() + pad.x, text_top), galley, spec.color);
    if let Some(note) = note {
        painter.galley(
            pos2(rect.left() + pad.x, text_top + caption_height + 2.0),
            note,
            note_spec.color,
        );
    }
}

/// The result of the rep just ended, docked where the builder's inspector is. Returns where it is.
fn result_panel(
    ctx: &Context,
    drill: &DrillView,
    result: &RepView,
    screen: Rect,
    asked: &mut Vec<SandboxCommand>,
) -> Rect {
    let (origin, _) = inspector::place(screen);
    let width = inspector::WIDTH;
    Area::new(Id::new("sb_drill_result"))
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
                    result_contents(ui, drill, result, content, asked);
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
    drill: &DrillView,
    result: &RepView,
    content: f32,
    asked: &mut Vec<SandboxCommand>,
) {
    let finished = drill.drill_passed && result.passed && !is_slow(result.speed);
    row(ui, 30.0, |ui| {
        ui.spacing_mut().item_spacing.x = 10.0;
        let title = match finished {
            true => tr!("sandbox.drillPassed", "Drill passed"),
            false => tr!("sandbox.drillRepTitle", "Rep {{rep}}", rep = result.rep),
        };
        ui.label(text::player_name(24.0).job(&title));
        let (label, color) = match result.passed {
            true => (
                tr!("sandbox.drillRepPassed", "Passed"),
                theme::TEXT_POSITIVE,
            ),
            false => (
                tr!("sandbox.drillRepFailed", "Not passed"),
                theme::TEXT_NEGATIVE,
            ),
        };
        status_chip(ui, &label, color);
    });
    let guidance = match is_slow(result.speed) {
        true => tr!(
            "sandbox.drillRepCoached",
            "{{speed}} with guidance",
            speed = speed_text(result.speed)
        ),
        false => tr!("sandbox.drillRepUncoached", "1× without guidance"),
    };
    ui.label(
        text::body(13.0, BodyWeight::Regular)
            .with_color(theme::TEXT_SECONDARY)
            .job(&format!("{guidance} · {}", clock(result.seconds))),
    );
    ui.add_space(4.0);
    widgets::divider(ui);
    ui.label(text::column_label().job(&tr!("sandbox.drillGoals", "Goals")));
    for goal in &result.goals {
        result_goal_row(ui, goal, content);
    }
    ui.add_space(4.0);
    if drill.history.len() > 1 {
        ui.label(text::column_label().job(&tr!("sandbox.drillLastReps", "Last reps")));
        history_bars(ui, &drill.history, content);
        ui.add_space(4.0);
    }
    let next = next_line(drill, result);
    ui.label(
        text::body(13.5, BodyWeight::Medium)
            .with_color(theme::TEXT_SECONDARY)
            .job_wrapped(&next, content),
    );
    ui.add_space(4.0);
    let spec = text::button_label(14.0).with_letter_spacing(1.6);
    let retry_label = match finished {
        true => tr!("sandbox.drillPracticeAgain", "Practise again"),
        false => tr!("sandbox.drillRetry", "Retry"),
    };
    let retry = widgets::plate_button(ui, &spec, &retry_label, vec2(content, 40.0), filled_plate());
    widgets::paint_button_kbd(ui, retry.rect, RESTART_KEY);
    if retry.clicked() {
        asked.push(SandboxCommand::RetryDrill);
    }
}

/// What the next rep will be.
fn next_line(drill: &DrillView, result: &RepView) -> String {
    let stepped = drill.speed > result.speed + 0.01;
    if drill.drill_passed && !is_slow(result.speed) && result.passed {
        return tr!(
            "sandbox.drillNextDone",
            "You met every goal at full speed without guidance."
        );
    }
    if stepped {
        return match is_slow(drill.speed) {
            true => tr!(
                "sandbox.drillNextFaster",
                "Two passes in a row. The next rep runs at {{speed}}.",
                speed = speed_text(drill.speed)
            ),
            false => tr!(
                "sandbox.drillNextFull",
                "Two passes in a row. The next rep runs at full speed, without guidance."
            ),
        };
    }
    if is_slow(drill.speed) {
        let left = PASSES_TO_STEP_UP.saturating_sub(drill.passes_in_row);
        return tr_plural!(
            "sandbox.drillNextPassesLeft",
            left,
            one = "Pass {{count}} more rep in a row to speed up.",
            other = "Pass {{count}} more reps in a row to speed up.",
        );
    }
    tr!(
        "sandbox.drillNextFullAgain",
        "Pass at full speed to finish the drill."
    )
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

fn result_goal_row(ui: &mut Ui, goal: &DrillGoalView, content: f32) {
    let (rect, _) = ui.allocate_exact_size(vec2(content, 26.0), Sense::hover());
    let label_spec = text::body(14.0, BodyWeight::Medium);
    let label = label_spec.galley(ui, &goal_counted(goal));
    let (value, of) = goal_counter(goal);
    let value_spec = text::numeral_strong(18.0).with_color(goal_color(goal.state));
    let value = value_spec.galley(ui, &format!("{value}{of}"));
    let mark = match goal.state {
        GoalState::Met => tr!("sandbox.drillGoalMet", "Met"),
        GoalState::Failed => tr!("sandbox.drillGoalNotMet", "Not met"),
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

/// The last reps as small bars: how far each got towards its kills, a passed one full and lit.
fn history_bars(ui: &mut Ui, history: &[RepView], content: f32) {
    let height = 44.0;
    let (rect, _) = ui.allocate_exact_size(vec2(content, height + 16.0), Sense::hover());
    let slots = HISTORY_SLOTS;
    let gap = 8.0;
    let bar_width = (content - gap * (slots as f32 - 1.0)) / slots as f32;
    let painter = ui.painter();
    let label_spec = text::numeral(12.0).with_color(theme::TEXT_DIM);
    for (i, rep) in history.iter().enumerate() {
        let left = rect.left() + i as f32 * (bar_width + gap);
        let full = Rect::from_min_size(pos2(left, rect.top()), vec2(bar_width, height));
        painter.rect_filled(full, theme::radius(2), theme::alpha(BLUE80, 0.08));
        let filled = height * rep.progress.clamp(0.05, 1.0);
        let bar = Rect::from_min_max(pos2(full.left(), full.bottom() - filled), full.max);
        let color = match rep.passed {
            true => theme::alpha(theme::TEXT_POSITIVE, 0.75),
            false => theme::alpha(theme::TEXT_NEGATIVE, 0.55),
        };
        painter.rect_filled(bar, theme::radius(2), color);
        let galley = label_spec.galley(ui, &format!("{} · {}", rep.rep, speed_text(rep.speed)));
        painter.galley(
            pos2(full.center().x - galley.size().x * 0.5, full.bottom() + 2.0),
            galley,
            label_spec.color,
        );
    }
}
