//! The scenario's goals: their wording, and the compact panel at the right edge that follows them
//! while a run is shown, beside the reference run's while an attempt is reviewed.

use egui::{
    Area, Color32, Context, Frame, Id, Margin, Order, Rect, Sense, Shape, Stroke, StrokeKind,
};
use egui::{Ui, pos2, vec2};

use super::super::levels::{self, LevelsView};
use super::super::{EDGE_GAP, GoalKind, GoalState, GoalView, PANEL_SHADOW, RunShown, SessionView};
use super::{ScenarioMode, clock};
use crate::kit::text::{self, BodyWeight};
use crate::kit::theme;
use crate::tr;

/// What a goal counts, as its label beside its counter.
pub(super) fn goal_label(goal: &GoalView) -> String {
    if let Some(label) = &goal.label {
        return match goal.kind {
            GoalKind::LoseMoreThan => tr!("sandbox.goalLostLabel", "{{units}} lost", units = label),
            GoalKind::EnemyEnters => {
                tr!(
                    "sandbox.goalIntrudersIn",
                    "Enemies in {{area}}",
                    area = label
                )
            }
            _ => label.clone(),
        };
    }
    match goal.kind {
        GoalKind::Kill => tr!("sandbox.goalKills", "Kills"),
        GoalKind::Have => tr!("sandbox.goalHave", "Units"),
        GoalKind::Reach => tr!("sandbox.goalReach", "In the area"),
        GoalKind::Spot => tr!("sandbox.goalSpot", "Spotted"),
        GoalKind::Gather => tr!("sandbox.goalGather", "Gathered"),
        GoalKind::Survive | GoalKind::TimeRunsOut => tr!("sandbox.goalTime", "Time"),
        GoalKind::LoseMoreThan => tr!("sandbox.goalLost", "Units lost"),
        GoalKind::EnemyEnters => tr!("sandbox.goalIntruders", "Intruders"),
    }
}

/// A goal as its rule, for the opening card and the builder: what it counts, then what it asks of
/// it. The count stands after the label rather than in front of it, since the label is the
/// author's own text, in the one form whatever the count. `target` is a count, or seconds for the
/// goals of time.
pub(in crate::sandbox) fn goal_rule(kind: GoalKind, label: Option<&str>, target: u32) -> String {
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

/// A goal's rule as `goal` states it.
pub(super) fn rule_of(goal: &GoalView) -> String {
    goal_rule(goal.kind, goal.label.as_deref(), goal.target)
}

/// The counter of a goal: what has been counted, and what it is counted against.
pub(super) fn goal_counter(goal: &GoalView) -> (String, String) {
    match goal.kind.is_time() {
        false => (goal.value.to_string(), format!("/{}", goal.target)),
        true => (
            clock(goal.value as f32),
            format!("/{}", clock(goal.target as f32)),
        ),
    }
}

/// The color a goal's counter is set in, by how it stands.
pub(super) fn goal_color(state: GoalState) -> Color32 {
    match state {
        GoalState::Pending => theme::TEXT_PRIMARY,
        GoalState::Met => theme::TEXT_POSITIVE,
        GoalState::Failed => theme::TEXT_NEGATIVE,
    }
}

/// How wide the goals panel is.
pub(super) const WIDTH: f32 = 272.0;
/// How wide the panel is while it compares two runs side by side.
const WIDTH_COMPARED: f32 = 312.0;

/// How far down the screen the panel starts, clear of the resource readout.
const TOP: f32 = 64.0;

/// The room between the panel and the bar or timeline above it, where they share a column.
const ABOVE_GAP: f32 = 8.0;

/// The height of one goal's row.
const ROW: f32 = 24.0;

/// How wide one run's column of counters is while two are compared.
const COLUMN: f32 = 58.0;

/// The goals of the run shown and how far it got with them, at the right edge of the screen under
/// the resource readout, with the other run's beside them while an attempt is reviewed. On a screen
/// narrow enough that `above`, the bar and the timeline hung under it, reaches over the panel's
/// column, the panel starts under them. Drawn only for a scenario with goals, once a run is under
/// way. Returns where it is.
pub(super) fn panel(
    ctx: &Context,
    session: &SessionView,
    screen: Rect,
    above: Rect,
) -> Option<Rect> {
    if session.goals.is_empty() || session.mode == ScenarioMode::Opening {
        return None;
    }
    // While reviewing: the attempt's counters, then the reference run's, at the frame shown.
    let compared = match session.mode {
        ScenarioMode::Review => match session.shown {
            Some(RunShown::Attempt) => session
                .reference_goals
                .as_ref()
                .map(|reference| (session.goals.as_slice(), reference.as_slice())),
            Some(RunShown::Reference) => session
                .attempt_goals
                .as_ref()
                .map(|attempt| (attempt.as_slice(), session.goals.as_slice())),
            None => None,
        },
        _ => None,
    };
    let width = match compared {
        Some(_) => WIDTH_COMPARED,
        None => WIDTH,
    };
    let left = screen.right() - EDGE_GAP - width;
    let top = match above.right() + ABOVE_GAP > left {
        true => (screen.top() + TOP).max(above.bottom() + ABOVE_GAP),
        false => screen.top() + TOP,
    };
    let origin = pos2(left, top);
    let rect = Area::new(Id::new("sb_scenario_goals"))
        .order(Order::Middle)
        .constrain(false)
        .fixed_pos(origin)
        .show(ctx, |ui| {
            let corner_radius = theme::radius(theme::RADIUS_PANEL);
            let frame = Frame::NONE
                .fill(theme::TIER0_FILL)
                .corner_radius(corner_radius)
                .shadow(PANEL_SHADOW)
                .inner_margin(Margin::symmetric(12, 10))
                .show(ui, |ui| {
                    let content = width - 24.0;
                    ui.set_width(content);
                    ui.spacing_mut().item_spacing = vec2(0.0, 2.0);
                    header(ui, session, compared.is_some(), content);
                    let passes = session.goals.iter().filter(|x| x.pass).count();
                    for (pass, title) in [
                        (true, tr!("sandbox.goalsToPass", "To pass")),
                        (false, tr!("sandbox.goalsFailsIf", "Fails if")),
                    ] {
                        let indexes: Vec<usize> = (0..session.goals.len())
                            .filter(|&i| session.goals[i].pass == pass)
                            .collect();
                        if indexes.is_empty() {
                            continue;
                        }
                        if !pass && passes > 0 {
                            ui.add_space(4.0);
                        }
                        ui.label(
                            text::body(11.5, BodyWeight::Semibold)
                                .with_color(theme::TEXT_LABEL)
                                .job(&title),
                        );
                        for index in indexes {
                            match compared {
                                Some((you, reference)) => compared_row(
                                    ui,
                                    you.get(index).unwrap_or(&session.goals[index]),
                                    reference.get(index).unwrap_or(&session.goals[index]),
                                    content,
                                ),
                                None => goal_row(ui, &session.goals[index], content),
                            }
                        }
                    }
                    if let Some(levels) = &session.levels {
                        headline_rows(ui, session, levels, compared.is_some(), content);
                    }
                });
            ui.painter().add(Shape::rect_stroke(
                frame.response.rect,
                corner_radius,
                Stroke::new(theme::HAIRLINE, theme::TIER0_STROKE),
                StrokeKind::Inside,
            ));
            frame.response.rect
        })
        .inner;
    Some(rect)
}

/// The panel's title, which says whose run the counters are of, and over two runs' columns their
/// names.
fn header(ui: &mut Ui, session: &SessionView, compared: bool, content: f32) {
    let title = match (session.mode, session.shown) {
        (ScenarioMode::Watch, _) | (ScenarioMode::Review, Some(RunShown::Reference))
            if !compared =>
        {
            tr!("sandbox.goalsReference", "Goals · reference run")
        }
        _ => tr!("sandbox.goalsTitle", "Goals"),
    };
    let (rect, _) = ui.allocate_exact_size(vec2(content, 18.0), Sense::hover());
    let spec = text::panel_title();
    let galley = spec.galley(ui, &title);
    ui.painter().galley(
        pos2(rect.left(), rect.center().y - galley.size().y * 0.5),
        galley,
        spec.color,
    );
    if compared {
        let label = text::column_label();
        for (index, name) in [
            tr!("sandbox.goalsYou", "You"),
            tr!("sandbox.goalsReferenceShort", "Ref"),
        ]
        .iter()
        .enumerate()
        {
            let right = rect.right() - (1 - index) as f32 * COLUMN;
            let galley = label.galley(ui, name);
            ui.painter().galley(
                pos2(
                    right - galley.size().x,
                    rect.center().y - galley.size().y * 0.5,
                ),
                galley,
                label.color,
            );
        }
    }
    ui.add_space(2.0);
}

/// The headline number of the run shown, beside the other run's while an attempt is reviewed, with
/// the bars as a strip under it marking both.
fn headline_rows(
    ui: &mut Ui,
    session: &SessionView,
    levels: &LevelsView,
    compared: bool,
    content: f32,
) {
    let Some(value) = levels.value else {
        return;
    };
    ui.add_space(4.0);
    ui.label(
        text::body(11.5, BodyWeight::Semibold)
            .with_color(theme::TEXT_LABEL)
            .job(&tr!("sandbox.levelsHeadline", "Headline number")),
    );
    let headline = levels.headline;
    let (rect, _) = ui.allocate_exact_size(vec2(content, ROW), Sense::hover());
    let label_spec = text::body(13.5, BodyWeight::Medium);
    // The attempt's value, then the reference run's.
    let columns = match (compared, levels.compared) {
        (true, Some(other)) => match session.shown {
            Some(RunShown::Reference) => vec![other, value],
            _ => vec![value, other],
        },
        _ => vec![value],
    };
    let room = content - 4.0 - COLUMN * columns.len() as f32;
    let label = label_spec.layout(ui.ctx(), label_spec.job_truncated(&headline.name(), room));
    ui.painter().galley(
        pos2(rect.left(), rect.center().y - label.size().y * 0.5),
        label,
        label_spec.color,
    );
    let count = columns.len();
    for (index, value) in columns.iter().enumerate() {
        let right = rect.right() - (count - 1 - index) as f32 * COLUMN;
        let spec = text::numeral_strong(17.0);
        let galley = spec.galley(ui, &headline.format(*value));
        ui.painter().galley(
            pos2(
                right - galley.size().x,
                rect.center().y - galley.size().y * 0.5,
            ),
            galley,
            spec.color,
        );
    }
    if compared && count == 2 {
        ui.add_space(2.0);
        let marks = [
            (columns[1], theme::alpha(theme::TEXT_SECONDARY, 0.7)),
            (columns[0], theme::TEXT_PRIMARY),
        ];
        levels::strip(ui, levels, &marks, content);
    }
}

/// The small mark at the start of a goal's row: a dot while it is to be decided, a tick once met,
/// a cross once failed.
fn paint_state(ui: &Ui, center: egui::Pos2, state: GoalState) {
    let painter = ui.painter();
    let color = goal_color(state);
    match state {
        GoalState::Pending => {
            painter.circle_stroke(center, 4.0, Stroke::new(1.5, theme::TEXT_DIM));
        }
        GoalState::Met => {
            painter.circle_filled(center, 6.0, theme::alpha(color, 0.18));
            painter.add(Shape::line(
                vec![
                    center + vec2(-3.0, 0.2),
                    center + vec2(-0.8, 2.6),
                    center + vec2(3.4, -2.4),
                ],
                Stroke::new(1.8, color),
            ));
        }
        GoalState::Failed => {
            painter.circle_filled(center, 6.0, theme::alpha(color, 0.18));
            let arm = 2.6;
            for (a, b) in [
                (vec2(-arm, -arm), vec2(arm, arm)),
                (vec2(-arm, arm), vec2(arm, -arm)),
            ] {
                painter.line_segment([center + a, center + b], Stroke::new(1.8, color));
            }
        }
    }
}

/// One goal: its state, what it counts and its counter.
fn goal_row(ui: &mut Ui, goal: &GoalView, content: f32) {
    let (rect, _) = ui.allocate_exact_size(vec2(content, ROW), Sense::hover());
    paint_state(ui, pos2(rect.left() + 6.0, rect.center().y), goal.state);
    let (value, of) = goal_counter(goal);
    let counter = counter_galley(ui, &value, &of, goal.state, 17.0);
    let label_spec = text::body(13.5, BodyWeight::Medium);
    let room = content - 20.0 - counter.size().x - 8.0;
    let label = label_spec.layout(ui.ctx(), label_spec.job_truncated(&goal_label(goal), room));
    let painter = ui.painter();
    painter.galley(
        pos2(rect.left() + 20.0, rect.center().y - label.size().y * 0.5),
        label,
        label_spec.color,
    );
    painter.galley(
        pos2(
            rect.right() - counter.size().x,
            rect.center().y - counter.size().y * 0.5,
        ),
        counter,
        theme::TEXT_PRIMARY,
    );
}

/// One goal as the attempt and the reference run stand with it, each in its own column.
fn compared_row(ui: &mut Ui, you: &GoalView, reference: &GoalView, content: f32) {
    let (rect, _) = ui.allocate_exact_size(vec2(content, ROW), Sense::hover());
    paint_state(ui, pos2(rect.left() + 6.0, rect.center().y), you.state);
    let label_spec = text::body(13.5, BodyWeight::Medium);
    let room = content - 20.0 - COLUMN * 2.0 - 4.0;
    let label = label_spec.layout(ui.ctx(), label_spec.job_truncated(&goal_label(you), room));
    ui.painter().galley(
        pos2(rect.left() + 20.0, rect.center().y - label.size().y * 0.5),
        label,
        label_spec.color,
    );
    for (index, goal) in [you, reference].into_iter().enumerate() {
        let right = rect.right() - (1 - index) as f32 * COLUMN;
        let value = match goal.kind.is_time() {
            true => clock(goal.value as f32),
            false => goal.value.to_string(),
        };
        let spec = text::numeral_strong(17.0).with_color(goal_color(goal.state));
        let galley = spec.galley(ui, &value);
        ui.painter().galley(
            pos2(
                right - galley.size().x,
                rect.center().y - galley.size().y * 0.5,
            ),
            galley,
            spec.color,
        );
    }
}

/// A counter: what has been counted large, in the goal's state's color, and what it is counted
/// against small and dim after it.
fn counter_galley(
    ui: &Ui,
    value: &str,
    of: &str,
    state: GoalState,
    size: f32,
) -> std::sync::Arc<egui::Galley> {
    let mut job = egui::text::LayoutJob::default();
    let big = text::numeral_strong(size).with_color(goal_color(state));
    let small = text::numeral(size * 0.78).with_color(theme::TEXT_DIM);
    job.append(value, 0.0, big.format());
    job.append(of, 1.0, small.format());
    ui.ctx().fonts_mut(|fonts| fonts.layout_job(job))
}

/// A goal's row in the result: what it counted, its counter and whether it was met.
pub(super) fn result_row(ui: &mut Ui, goal: &GoalView, content: f32) {
    let (rect, _) = ui.allocate_exact_size(vec2(content, 26.0), Sense::hover());
    paint_state(ui, pos2(rect.left() + 6.0, rect.center().y), goal.state);
    let (value, of) = goal_counter(goal);
    let counter = counter_galley(ui, &value, &of, goal.state, 18.0);
    let label_spec = text::body(14.0, BodyWeight::Medium);
    let room = content - 20.0 - counter.size().x - 12.0;
    let label = label_spec.layout(ui.ctx(), label_spec.job_truncated(&goal_label(goal), room));
    let painter = ui.painter();
    painter.galley(
        pos2(rect.left() + 20.0, rect.center().y - label.size().y * 0.5),
        label,
        label_spec.color,
    );
    painter.galley(
        pos2(
            rect.right() - counter.size().x,
            rect.center().y - counter.size().y * 0.5,
        ),
        counter,
        theme::TEXT_PRIMARY,
    );
}

/// The goals as rules, under a title for the pass goals and one for the fail goals, for the
/// opening card.
pub(super) fn rules(ui: &mut Ui, goals: &[GoalView], content: f32) {
    for (pass, title) in [
        (true, tr!("sandbox.goalsToPass", "To pass")),
        (false, tr!("sandbox.goalsFailsIf", "Fails if")),
    ] {
        let goals: Vec<&GoalView> = goals.iter().filter(|x| x.pass == pass).collect();
        if goals.is_empty() {
            continue;
        }
        ui.add_space(4.0);
        ui.label(text::column_label().job(&title));
        for goal in goals {
            let (rect, _) = ui.allocate_exact_size(vec2(content, 22.0), Sense::hover());
            let painter = ui.painter();
            let color = match pass {
                true => theme::TEXT_POSITIVE,
                false => theme::TEXT_NEGATIVE,
            };
            painter.circle_filled(pos2(rect.left() + 4.0, rect.center().y), 3.0, color);
            let spec = text::body(15.0, BodyWeight::Medium);
            let galley = spec.layout(ui.ctx(), spec.job_truncated(&rule_of(goal), content - 16.0));
            painter.galley(
                pos2(rect.left() + 16.0, rect.center().y - galley.size().y * 0.5),
                galley,
                spec.color,
            );
        }
    }
}
