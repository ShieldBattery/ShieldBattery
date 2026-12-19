//! The timeline under the bar while a run is watched or reviewed: the run's time, the moments of
//! its coaching along it, and while reviewing what happened to the goals. A press anywhere along it
//! goes to that frame of the run, a press on a moment to the moment.

use egui::{Area, Color32, Context, Frame, Id, Margin, Order, Pos2, Rect, Sense, Shape, Stroke};
use egui::{StrokeKind, Ui, pos2, vec2};

use super::super::{
    EndedView, EventView, MomentOutcome, PANEL_SHADOW, RunShown, SandboxView, SessionView,
};
use super::{INK, ScenarioMode, clock, mode_tint, seconds};
use crate::kit::text;
use crate::kit::{theme, widgets};
use crate::tr;

/// The height of the strip's row.
const HEIGHT: f32 = 30.0;
/// The thickness of the track's bar.
const BAR: f32 = 4.0;
/// The size of a moment's diamond, corner to corner.
const DIAMOND: f32 = 10.0;
/// How far from a moment's diamond a press still lands on it.
const MOMENT_REACH: f32 = 7.0;
/// The radius of the playhead.
const HEAD: f32 = 6.0;

/// How the run shown ended, once it has, which says what happened along it.
fn ended(session: &SessionView) -> Option<&EndedView> {
    match session.shown? {
        RunShown::Attempt => session.attempt_ended.as_ref(),
        RunShown::Reference => session.reference_ended.as_ref(),
    }
}

/// How the run shown did at moment `index`: once its window closed, from the moment itself, else
/// from how the run ended.
fn moment_outcome(session: &SessionView, index: usize) -> Option<MomentOutcome> {
    if session.mode != ScenarioMode::Review {
        return None;
    }
    session.moments[index]
        .result
        .or_else(|| ended(session).and_then(|x| x.moments.get(index).copied()))
}

fn moment_color(outcome: Option<MomentOutcome>) -> Color32 {
    match outcome {
        Some(MomentOutcome::Done) => theme::TEXT_POSITIVE,
        Some(MomentOutcome::Missed) => theme::TEXT_NEGATIVE,
        Some(MomentOutcome::Shown) | None => INK,
    }
}

/// Draws the strip under `bar`, as wide as it, returning where it is and the frame of the run the
/// person asked to go to.
pub(super) fn draw(
    ctx: &Context,
    view: &SandboxView,
    session: &SessionView,
    bar: Rect,
) -> (Rect, Option<u32>) {
    let mut asked = None;
    let rect = Area::new(Id::new("sb_scenario_timeline"))
        .order(Order::Middle)
        .constrain(false)
        .fixed_pos(pos2(bar.left(), bar.bottom() + 4.0))
        .show(ctx, |ui| {
            let corner_radius = theme::radius(theme::RADIUS_PANEL);
            let frame = Frame::NONE
                .fill(theme::TIER0_FILL)
                .corner_radius(corner_radius)
                .shadow(PANEL_SHADOW)
                .inner_margin(Margin::symmetric(12, 4))
                .show(ui, |ui| {
                    ui.set_width(bar.width() - 24.0);
                    super::super::row(ui, HEIGHT, |ui| {
                        ui.spacing_mut().item_spacing = vec2(10.0, 0.0);
                        asked = strip(ui, view, session, bar.width() - 24.0);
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
        .inner;
    (rect, asked)
}

/// The strip's contents: the time, the track and how long the run is.
fn strip(ui: &mut Ui, view: &SandboxView, session: &SessionView, width: f32) -> Option<u32> {
    let frames = session.run_frames.unwrap_or(session.run_frame).max(1);
    let time_spec = text::numeral(15.0);
    let now = time_spec.galley(ui, &clock(seconds(session.run_frame)));
    let total = time_spec
        .clone()
        .with_color(theme::TEXT_DIM)
        .galley(ui, &clock(seconds(frames)));
    let label_width = 44.0;
    let (now_rect, _) = ui.allocate_exact_size(vec2(label_width, HEIGHT), Sense::hover());
    ui.painter().galley(
        pos2(
            now_rect.right() - now.size().x,
            now_rect.center().y - now.size().y * 0.5,
        ),
        now,
        time_spec.color,
    );
    let track_width = width - label_width * 2.0 - 20.0;
    let asked = track(ui, view, session, frames, track_width);
    let (total_rect, _) = ui.allocate_exact_size(vec2(label_width, HEIGHT), Sense::hover());
    ui.painter().galley(
        pos2(
            total_rect.left(),
            total_rect.center().y - total.size().y * 0.5,
        ),
        total,
        theme::TEXT_DIM,
    );
    asked
}

/// What a press on the track at `x` is aimed at: a moment's diamond within reach, or else the
/// frame under it.
#[derive(Copy, Clone, PartialEq, Debug)]
enum Aim {
    Moment(usize),
    Frame(u32),
}

/// The track: the run's frames from left to right, its moments as diamonds above the bar, and while
/// reviewing its goal events as ticks under it. Returns the frame a press asked for.
fn track(
    ui: &mut Ui,
    view: &SandboxView,
    session: &SessionView,
    frames: u32,
    width: f32,
) -> Option<u32> {
    let (rect, response) = ui.allocate_exact_size(vec2(width, HEIGHT), Sense::click_and_drag());
    let bar = Rect::from_center_size(
        pos2(rect.center().x, rect.center().y + 1.0),
        vec2(rect.width() - HEAD * 2.0, BAR),
    );
    let x_of =
        |frame: u32| bar.left() + bar.width() * (frame as f32 / frames as f32).clamp(0.0, 1.0);
    let frame_at = |x: f32| {
        (((x - bar.left()) / bar.width().max(1.0)).clamp(0.0, 1.0) * frames as f32).round() as u32
    };
    let moment_xs: Vec<f32> = session.moments.iter().map(|x| x_of(x.frame)).collect();
    let aim_at = |pos: Pos2| {
        let near = moment_xs
            .iter()
            .enumerate()
            .filter(|(_, x)| (**x - pos.x).abs() <= MOMENT_REACH && pos.y < bar.top() + 2.0)
            .min_by(|a, b| (a.1 - pos.x).abs().total_cmp(&(b.1 - pos.x).abs()));
        match near {
            Some((index, _)) => Aim::Moment(index),
            None => Aim::Frame(frame_at(pos.x)),
        }
    };
    let hovered = response.hover_pos().map(aim_at);
    // A press on a moment goes to it once; a press anywhere else scrubs while it is held, asking
    // for each new frame once.
    let pressed_at = ui.input(|input| input.pointer.press_origin());
    let pressed_aim = pressed_at.filter(|x| rect.contains(*x)).map(aim_at);
    let pointer = response.interact_pointer_pos();
    let mut target = None;
    match pressed_aim {
        Some(Aim::Moment(index)) if response.clicked() => {
            target = Some(session.moments[index].frame);
        }
        Some(Aim::Frame(_)) => {
            if let Some(pointer) = pointer {
                target = Some(frame_at(pointer.x));
            }
        }
        _ => (),
    }
    let asked_id = response.id.with("asked");
    let asked = ui.data_mut(|data| {
        let Some(frame) = target else {
            data.remove::<u32>(asked_id);
            return None;
        };
        let new_press = ui.input(|input| input.pointer.any_pressed());
        let before = data.get_temp::<u32>(asked_id).filter(|_| !new_press);
        data.insert_temp(asked_id, frame);
        (before != Some(frame)).then_some(frame)
    });

    let tint = mode_tint(session.mode).unwrap_or(theme::ACCENT);
    let drawn = match (pressed_aim, pointer) {
        (Some(Aim::Frame(_)), Some(pointer)) => frame_at(pointer.x),
        _ => session.run_frame,
    };
    let painter = ui.painter();
    let corner_radius = theme::radius(2);
    painter.rect_filled(bar, corner_radius, theme::alpha(theme::TEXT_DIM, 0.28));
    let played = bar.with_max_x(x_of(drawn));
    if played.width() > 0.0 {
        painter.rect_filled(played, corner_radius, tint);
    }
    if session.mode == ScenarioMode::Review
        && let Some(ended) = ended(session)
    {
        for event in &ended.events {
            paint_event(painter, event, &x_of, bar);
        }
    }
    for (index, &x) in moment_xs.iter().enumerate() {
        let lit = hovered == Some(Aim::Moment(index)) || session.held_at == Some(index);
        let color = moment_color(moment_outcome(session, index));
        let size = match lit {
            true => DIAMOND + 3.0,
            false => DIAMOND,
        };
        let center = pos2(x, bar.top() - 3.0 - size * 0.5);
        let half = size * 0.5;
        painter.add(Shape::convex_polygon(
            vec![
                center + vec2(0.0, -half),
                center + vec2(half, 0.0),
                center + vec2(0.0, half),
                center + vec2(-half, 0.0),
            ],
            match lit {
                true => color,
                false => theme::alpha(color, 0.85),
            },
            Stroke::new(1.0, theme::alpha(crate::colors::BLUE10, 0.9)),
        ));
    }
    let head = pos2(x_of(drawn), bar.center().y);
    if response.hovered() || response.is_pointer_button_down_on() {
        painter.circle_filled(head, HEAD + 3.0, theme::alpha(tint, 0.25));
    }
    painter.circle_filled(head, HEAD, tint);
    painter.circle_stroke(head, HEAD, Stroke::new(1.5, theme::TEXT_PRIMARY));
    widgets::focus_ring(ui, &response, rect, corner_radius);

    if let Some(aim) = hovered.filter(|_| !response.is_pointer_button_down_on()) {
        hover_card(ui, view, session, aim, &x_of);
    }
    asked
}

/// Ticks under the bar for what happened to the goals: kills and losses short, a goal met or
/// failed tall.
fn paint_event(painter: &egui::Painter, event: &EventView, x_of: &impl Fn(u32) -> f32, bar: Rect) {
    let (frame, color, height) = match *event {
        EventView::Kill { frame, .. } => (frame, theme::alpha(theme::TEXT_POSITIVE, 0.8), 5.0),
        EventView::Loss { frame, .. } => (frame, theme::alpha(theme::TEXT_NEGATIVE, 0.8), 5.0),
        EventView::Met { frame, .. } => (frame, theme::TEXT_POSITIVE, 9.0),
        EventView::Missed { frame, .. } | EventView::Tripped { frame, .. } => {
            (frame, theme::TEXT_NEGATIVE, 9.0)
        }
    };
    let x = x_of(frame);
    painter.rect_filled(
        Rect::from_min_max(
            pos2(x - 1.0, bar.bottom() + 2.0),
            pos2(x + 1.0, bar.bottom() + 2.0 + height),
        ),
        0,
        color,
    );
}

/// The card over the track for what the pointer rests on: a moment's caption and how the run did
/// at it, or the time under the pointer and what happened near it.
fn hover_card(
    ui: &Ui,
    view: &SandboxView,
    session: &SessionView,
    aim: Aim,
    x_of: &impl Fn(u32) -> f32,
) {
    let (title, note) = match aim {
        Aim::Moment(index) => {
            let moment = &session.moments[index];
            let title = tr!(
                "sandbox.timelineMoment",
                "Moment {{number}} · {{time}}",
                number = index + 1,
                time = clock(seconds(moment.frame))
            );
            let outcome = match moment_outcome(session, index) {
                Some(MomentOutcome::Done) => Some(tr!("sandbox.momentDone", "Done in time")),
                Some(MomentOutcome::Missed) => Some(tr!("sandbox.momentMissed", "Missed")),
                _ => None,
            };
            let note = match (moment.caption.clone(), outcome) {
                (Some(caption), Some(outcome)) => Some(format!("{caption}\n{outcome}")),
                (caption, outcome) => caption.or(outcome),
            };
            (title, note)
        }
        Aim::Frame(frame) => {
            let near: Vec<String> = ended(session)
                .filter(|_| session.mode == ScenarioMode::Review)
                .map(|ended| {
                    ended
                        .events
                        .iter()
                        .filter(|event| (x_of(event_frame(event)) - x_of(frame)).abs() <= 4.0)
                        .map(|event| event_text(view, session, event))
                        .collect()
                })
                .unwrap_or_default();
            let note = (!near.is_empty()).then(|| near.join("\n"));
            (clock(seconds(frame)), note)
        }
    };
    let Some(pointer) = ui.ctx().pointer_hover_pos() else {
        return;
    };
    widgets::tooltip(
        ui.ctx(),
        Id::new("sb_scenario_timeline_hint"),
        pointer,
        |ui| widgets::hint_card(ui, &title, note.as_deref(), &[]),
    );
}

fn event_frame(event: &EventView) -> u32 {
    match *event {
        EventView::Met { frame, .. }
        | EventView::Missed { frame, .. }
        | EventView::Tripped { frame, .. }
        | EventView::Kill { frame, .. }
        | EventView::Loss { frame, .. } => frame,
    }
}

/// What `event` says happened.
fn event_text(view: &SandboxView, session: &SessionView, event: &EventView) -> String {
    let unit = |unit_type: u16| {
        view.unit(unit_type)
            .map(|x| x.name.clone())
            .unwrap_or_else(|| tr!("sandbox.eventUnit", "A unit"))
    };
    let goal = |pass: bool, index: u32| {
        session
            .goals
            .iter()
            .filter(|x| x.pass == pass)
            .nth(index as usize)
            .map(super::goals::rule_of)
            .unwrap_or_default()
    };
    match *event {
        EventView::Kill { unit_type, .. } => {
            tr!(
                "sandbox.eventKill",
                "{{unit}} killed",
                unit = unit(unit_type)
            )
        }
        EventView::Loss { unit_type, .. } => {
            tr!("sandbox.eventLoss", "{{unit}} lost", unit = unit(unit_type))
        }
        EventView::Met { goal: index, .. } => {
            tr!(
                "sandbox.eventMet",
                "Met: {{goal}}",
                goal = goal(true, index)
            )
        }
        EventView::Missed { goal: index, .. } => tr!(
            "sandbox.eventMissed",
            "Can't be met any more: {{goal}}",
            goal = goal(true, index)
        ),
        EventView::Tripped { goal: index, .. } => {
            tr!(
                "sandbox.eventTripped",
                "Failed: {{goal}}",
                goal = goal(false, index)
            )
        }
    }
}
