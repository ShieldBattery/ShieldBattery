//! The cards a played scenario stops on, centered in the world: the opening, the result of an
//! attempt, the end of the reference run, and the moment watching holds on, which stands by its
//! marks instead.

use egui::{Align, Area, Context, Frame, Id, Margin, Order, Rect, Response, Sense, Shape};
use egui::{Stroke, StrokeKind, Ui, Vec2, pos2, vec2};

use super::super::icons::{Icon, paint_icon};
use super::super::levels;
use super::super::{
    AttemptOutcome, AttemptView, EndedView, EventView, PANEL_SHADOW, SandboxCommand,
    SessionCommand, SessionView,
};
use super::coaching::{self, CAPTION_WIDTH};
use super::{CONTINUE_KEY, INK, TRY_KEY, WATCH_KEY, clock, goals, seconds};
use crate::colors::{BLUE10, BLUE80};
use crate::kit::text::{self, BodyWeight};
use crate::kit::{theme, widgets};
use crate::tr;

/// How a button on a card looks: the one the card leads to, or another way on.
#[derive(Copy, Clone, PartialEq, Eq)]
pub(super) enum Weight {
    Primary,
    Secondary,
}

/// The height of a card's buttons.
const BUTTON_HEIGHT: f32 = 40.0;

/// A card's button: a plate, its glyph and label, and the key that presses it at its right end. A
/// label cut short shows whole on hover.
pub(super) fn action_button(
    ui: &mut Ui,
    icon: Icon,
    label: &str,
    key: Option<&str>,
    width: f32,
    weight: Weight,
) -> Response {
    let plate = match weight {
        Weight::Primary => widgets::ButtonPlate::primary(),
        Weight::Secondary => widgets::ButtonPlate::standard(),
    };
    let spec = text::button_label(13.5).with_letter_spacing(1.2);
    let inset = 16.0 + 18.0 + 8.0;
    let response = widgets::plate_button_aligned(
        ui,
        &spec,
        label,
        vec2(width, BUTTON_HEIGHT),
        plate,
        Align::Min,
        inset,
    );
    paint_icon(
        ui.painter(),
        pos2(response.rect.left() + 16.0 + 9.0, response.rect.center().y),
        18.0,
        icon,
        plate.label,
    );
    if let Some(key) = key {
        widgets::paint_button_kbd(ui, response.rect, key);
    }
    let cut = spec
        .layout(
            ui.ctx(),
            spec.job_truncated(label, (width - inset * 2.0).max(0.0)),
        )
        .elided;
    if cut {
        super::super::hint(ui, &response, label, None, key.as_slice());
    }
    response
}

/// A card `width` wide centered in `room`, the part of the world clear of the bar and its timeline,
/// holding what `add` puts in it. Returns where it is.
fn card(ctx: &Context, id: &str, room: Rect, width: f32, add: impl FnOnce(&mut Ui, f32)) -> Rect {
    let id = Id::new(id);
    // Placed by its size as last drawn, which the first frame doesn't know yet.
    let height = ctx
        .memory(|memory| memory.area_rect(id))
        .map_or(240.0, |x| x.height());
    let origin = pos2(
        room.center().x - width * 0.5,
        (room.center().y - height * 0.5).max(room.top()),
    );
    Area::new(id)
        .order(Order::Middle)
        .constrain(false)
        .fixed_pos(origin)
        .show(ctx, |ui| {
            let corner_radius = theme::radius(theme::RADIUS_PANEL);
            let frame = Frame::NONE
                .fill(theme::alpha(BLUE10, 0.95))
                .corner_radius(corner_radius)
                .shadow(PANEL_SHADOW)
                .inner_margin(Margin::same(20))
                .show(ui, |ui| {
                    let content = width - 40.0;
                    ui.set_width(content);
                    ui.spacing_mut().item_spacing = vec2(0.0, 6.0);
                    add(ui, content);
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

/// The width of the opening card and of the result.
const CARD_WIDTH: f32 = 440.0;

/// The card a scenario opens on, the world held still behind it: its name, its goals, its levels,
/// and the ways into it: watching the reference run, which is the way in where there is one, and
/// trying. In a room too low for all of that, the levels take one line and the ways in stand in one
/// row.
pub(super) fn opening(
    ctx: &Context,
    view_name: &str,
    session: &SessionView,
    room: Rect,
    asked: &mut Vec<SandboxCommand>,
) -> Rect {
    let tight = room.height() < TIGHT_ROOM;
    let width = match tight {
        true => TIGHT_WIDTH,
        false => CARD_WIDTH,
    };
    card(ctx, "sb_scenario_opening", room, width, |ui, content| {
        ui.label(text::panel_title().job(&tr!("sandbox.scenarioOverline", "Scenario")));
        ui.label(text::player_name(26.0).job_wrapped(view_name, content));
        if session.goals.is_empty() {
            ui.add_space(2.0);
            ui.label(
                text::body(14.0, BodyWeight::Regular)
                    .with_color(theme::TEXT_SECONDARY)
                    .job_wrapped(
                        &tr!(
                            "sandbox.openingNoGoals",
                            "No goals: try things out, nothing is judged."
                        ),
                        content,
                    ),
            );
        } else {
            goals::rules(ui, &session.goals, content);
        }
        if let Some(levels) = &session.levels {
            levels::standing(ui, levels, content, tight);
        }
        if let Some(cut) = &session.cut {
            ui.add_space(4.0);
            super::cut::rows(ui, cut, content, asked);
        }
        ui.add_space(12.0);
        let buttons = match session.has_reference {
            true => 2.0,
            false => 1.0,
        };
        let button_width = match tight {
            true => (content - 8.0 * (buttons - 1.0)) / buttons,
            false => content,
        };
        let ways_in = |ui: &mut Ui, asked: &mut Vec<SandboxCommand>| {
            if session.has_reference {
                let label = match (session.preparing.filter(|x| x.waiting), tight) {
                    (Some(preparing), _) => tr!(
                        "sandbox.openingWatchWaits",
                        "Watch once it's ready: {{percent}}%",
                        percent = preparing.percent()
                    ),
                    // A scenario taken from a replay has the replay's run to watch, not one an
                    // author recorded.
                    (None, false) if session.cut.is_some() => {
                        tr!("sandbox.openingWatchTheReplay", "Watch the replay")
                    }
                    (None, _) => tr!("sandbox.resultWatch", "Watch"),
                };
                let watch = action_button(
                    ui,
                    Icon::Watch,
                    &label,
                    Some(WATCH_KEY),
                    button_width,
                    Weight::Primary,
                );
                preparing_bar(ui, &watch, session);
                // A run recorded on an earlier version is marked on its button, with what that
                // means on the button's card.
                if !session.reference_matches {
                    super::super::paint_warning_badge(
                        ui.painter(),
                        watch.rect.right_top() + vec2(-10.0, 10.0),
                    );
                    super::super::hint(
                        ui,
                        &watch,
                        &label,
                        Some(&tr!(
                            "sandbox.referenceMismatch",
                            "The scenario changed since this run was recorded, so it may not play \
                             out as it was."
                        )),
                        &[WATCH_KEY],
                    );
                }
                if watch.clicked() {
                    asked.push(SandboxCommand::Session(SessionCommand::Watch));
                }
            }
            let weight = match session.has_reference {
                true => Weight::Secondary,
                false => Weight::Primary,
            };
            let try_now = action_button(
                ui,
                Icon::Try,
                &tr!("sandbox.openingTry", "Try now"),
                Some(TRY_KEY),
                button_width,
                weight,
            );
            if try_now.clicked() {
                asked.push(SandboxCommand::Session(SessionCommand::Try));
            }
        };
        match tight {
            true => super::super::row(ui, BUTTON_HEIGHT, |ui| {
                ui.spacing_mut().item_spacing.x = 8.0;
                ways_in(ui, asked);
            }),
            false => ways_in(ui, asked),
        }
    })
}

/// How much of the reference run is ready to watch, along the bottom of `watch`, the button that
/// watches it, while the scenario plays it through once as it opens. Trying needs none of it.
fn preparing_bar(ui: &Ui, watch: &Response, session: &SessionView) {
    let Some(preparing) = session.preparing else {
        return;
    };
    let inner = watch.rect.shrink2(vec2(8.0, 0.0));
    let track = Rect::from_min_max(
        pos2(inner.left(), inner.bottom() - 6.0),
        pos2(inner.right(), inner.bottom() - 4.0),
    );
    let painter = ui.painter();
    painter.rect_filled(track, 1.0, theme::alpha(BLUE80, 0.2));
    let mut done = track;
    done.set_right(track.left() + track.width() * preparing.percent() as f32 / 100.0);
    if done.width() > 0.0 {
        painter.rect_filled(done, 1.0, BLUE80);
    }
}

/// Why an attempt failed: the goal that tripped or can't be met any more, or no units left.
fn failed_because(session: &SessionView, ended: &EndedView) -> String {
    let goal = |pass: bool, index: u32| {
        session
            .goals
            .iter()
            .filter(|x| x.pass == pass)
            .nth(index as usize)
    };
    let failed = ended.events.iter().find_map(|event| match *event {
        EventView::Tripped { goal: index, .. } => goal(false, index),
        EventView::Missed { goal: index, .. } => goal(true, index),
        _ => None,
    });
    match failed {
        Some(goal) => tr!(
            "sandbox.resultFailedOn",
            "Failed on “{{goal}}”",
            goal = goals::rule_of(goal)
        ),
        None => tr!("sandbox.resultNoUnits", "No units left"),
    }
}

/// The result of the attempt just ended, over the world held on its last frame: whether it passed,
/// why not, how each goal went and the attempts before, and the ways on from it. In a room too low
/// for all of that, the attempts before are left off and the ways on stand in one row.
pub(super) fn result(
    ctx: &Context,
    session: &SessionView,
    ended: &EndedView,
    room: Rect,
    asked: &mut Vec<SandboxCommand>,
    dismissed: &mut bool,
) -> Rect {
    let tight = room.height() < TIGHT_ROOM;
    let width = match tight {
        true => TIGHT_WIDTH,
        false => CARD_WIDTH,
    };
    card(ctx, "sb_scenario_result", room, width, |ui, content| {
        let passed = ended.outcome == AttemptOutcome::Passed;
        let stopped = ended.outcome == AttemptOutcome::Stopped;
        let (icon, title, color) = match ended.outcome {
            AttemptOutcome::Passed => (
                Icon::Passed,
                tr!("sandbox.resultPassed", "Passed"),
                theme::TEXT_POSITIVE,
            ),
            AttemptOutcome::Failed => (
                Icon::Failed,
                tr!("sandbox.resultFailed", "Failed"),
                theme::TEXT_NEGATIVE,
            ),
            AttemptOutcome::Stopped => (
                Icon::Stop,
                tr!("sandbox.resultStopped", "Stopped"),
                theme::TEXT_PRIMARY,
            ),
        };
        // The level a pass reached: beside the title in a low room, under it otherwise.
        let level = match passed {
            true => session.levels.as_ref().zip(ended.level),
            false => None,
        };
        super::super::row(ui, 34.0, |ui| {
            ui.spacing_mut().item_spacing.x = 10.0;
            let (rect, _) = ui.allocate_exact_size(Vec2::splat(30.0), Sense::hover());
            paint_icon(ui.painter(), rect.center(), 30.0, icon, color);
            ui.label(text::headline(30.0).with_color(color).job(&title));
            if let (Some((_, reached)), true) = (level, tight) {
                ui.add_space(8.0);
                levels::reached_title(ui, reached, ended.new_best, 22.0);
            }
        });
        let line = tr!(
            "sandbox.resultLine",
            "Attempt {{attempt}} · {{time}}",
            attempt = session.attempts,
            time = clock(seconds(ended.frame))
        );
        let line = match passed || stopped {
            true => line,
            false => format!("{line} · {}", failed_because(session, ended)),
        };
        ui.label(
            text::body(14.0, BodyWeight::Medium)
                .with_color(theme::TEXT_SECONDARY)
                .job_wrapped(&line, content),
        );
        if let Some((levels, reached)) = level {
            if !tight {
                ui.add_space(4.0);
                super::super::row(ui, 28.0, |ui| {
                    ui.spacing_mut().item_spacing.x = 10.0;
                    levels::reached_title(ui, reached, ended.new_best, 22.0);
                });
            }
            levels::reached_lines(ui, levels, reached, content, tight);
        }
        if !session.goals.is_empty() {
            ui.add_space(4.0);
            widgets::divider(ui);
            for goal in &session.goals {
                goals::result_row(ui, goal, content);
            }
        }
        if session.history.len() > 1 && !tight {
            ui.add_space(4.0);
            ui.label(text::column_label().job(&tr!("sandbox.attemptsLast", "Last attempts")));
            history_bars(ui, &session.history, session.attempts, content);
        }
        if let Some(cut) = &session.cut {
            ui.add_space(4.0);
            widgets::divider(ui);
            super::cut::rows(ui, cut, content, asked);
        }
        ui.add_space(10.0);
        let try_again = |ui: &mut Ui, width: f32, asked: &mut Vec<SandboxCommand>| {
            // Three to a row in a low room, where the longer label doesn't fit.
            let label = match tight {
                true => tr!("sandbox.attemptRetryShort", "Retry"),
                false => tr!("sandbox.attemptRetry", "Try again"),
            };
            let again = action_button(
                ui,
                Icon::Restart,
                &label,
                Some(TRY_KEY),
                width,
                Weight::Primary,
            );
            if again.clicked() {
                asked.push(SandboxCommand::Session(SessionCommand::Try));
            }
        };
        let buttons = match (tight, session.has_reference) {
            (true, true) => 3.0,
            (true, false) | (false, true) => 2.0,
            (false, false) => 1.0,
        };
        if !tight {
            try_again(ui, content, asked);
        }
        let half = (content - 8.0 * (buttons - 1.0)) / buttons;
        super::super::row(ui, BUTTON_HEIGHT, |ui| {
            ui.spacing_mut().item_spacing.x = 8.0;
            if tight {
                try_again(ui, half, asked);
            }
            let review = action_button(
                ui,
                Icon::Review,
                &tr!("sandbox.resultReview", "Review"),
                Some(CONTINUE_KEY),
                half,
                Weight::Secondary,
            );
            if review.clicked() {
                *dismissed = true;
                asked.extend(super::review_from_start());
            }
            if session.has_reference {
                let label = match session.preparing.filter(|x| x.waiting) {
                    Some(preparing) => tr!(
                        "sandbox.resultWatchWaits",
                        "Watch: {{percent}}%",
                        percent = preparing.percent()
                    ),
                    None => tr!("sandbox.resultWatch", "Watch"),
                };
                let watch = action_button(
                    ui,
                    Icon::Watch,
                    &label,
                    Some(WATCH_KEY),
                    half,
                    Weight::Secondary,
                );
                preparing_bar(ui, &watch, session);
                if watch.clicked() {
                    asked.push(SandboxCommand::Session(SessionCommand::Watch));
                }
            }
        });
    })
}

/// How tall the room for the result must be to hold the attempts before and the ways on in rows.
const TIGHT_ROOM: f32 = 420.0;
/// The width of the result in a low room, its three ways on in one row.
const TIGHT_WIDTH: f32 = 520.0;

/// The width of the widest card.
pub(super) const WIDEST: f32 = TIGHT_WIDTH;

/// How many attempts the result's bars have room for.
const HISTORY_SLOTS: usize = 10;

/// The last attempts as small bars, oldest first, a passed one full and lit, a failed one low, a
/// stopped one an outline; the last of them is the attempt numbered `last`.
fn history_bars(ui: &mut Ui, history: &[AttemptView], last: u32, content: f32) {
    let height = 30.0;
    let (rect, _) = ui.allocate_exact_size(vec2(content, height + 16.0), Sense::hover());
    let shown = &history[history.len().saturating_sub(HISTORY_SLOTS)..];
    let gap = 6.0;
    let bar_width = (content - gap * (HISTORY_SLOTS as f32 - 1.0)) / HISTORY_SLOTS as f32;
    let first = last.saturating_sub(shown.len() as u32 - 1);
    let label_spec = text::numeral(11.5).with_color(theme::TEXT_DIM);
    for (i, attempt) in shown.iter().enumerate() {
        let left = rect.left() + i as f32 * (bar_width + gap);
        let full = Rect::from_min_size(pos2(left, rect.top()), vec2(bar_width, height));
        let painter = ui.painter();
        painter.rect_filled(full, theme::radius(2), theme::alpha(BLUE80, 0.08));
        let (color, filled) = match attempt.outcome {
            AttemptOutcome::Passed => (theme::alpha(theme::TEXT_POSITIVE, 0.75), height),
            AttemptOutcome::Failed => (theme::alpha(theme::TEXT_NEGATIVE, 0.55), height * 0.35),
            AttemptOutcome::Stopped => (theme::alpha(theme::TEXT_DIM, 0.45), height * 0.2),
        };
        let bar = Rect::from_min_max(pos2(full.left(), full.bottom() - filled), full.max);
        painter.rect_filled(bar, theme::radius(2), color);
        let number = first + i as u32;
        if number > 0 {
            let galley = label_spec.galley(ui, &number.to_string());
            text::paint(
                ui.painter(),
                pos2(full.center().x - galley.size().x * 0.5, full.bottom() + 2.0),
                galley,
            );
        }
    }
}

/// The card watching stops on once the reference run has played to its end: on to trying, or
/// watching again.
pub(super) fn watch_end(ctx: &Context, room: Rect, asked: &mut Vec<SandboxCommand>) -> Rect {
    card(ctx, "sb_scenario_watch_end", room, 380.0, |ui, content| {
        ui.label(text::panel_title().job(&tr!("sandbox.watchEndOverline", "Example run")));
        ui.label(text::player_name(22.0).job_wrapped(
            &tr!("sandbox.watchEndTitle", "That's how it's done. Your turn."),
            content,
        ));
        ui.add_space(8.0);
        let try_now = action_button(
            ui,
            Icon::Try,
            &tr!("sandbox.openingTry", "Try now"),
            Some(TRY_KEY),
            content,
            Weight::Primary,
        );
        if try_now.clicked() {
            asked.push(SandboxCommand::Session(SessionCommand::Try));
        }
        let again = action_button(
            ui,
            Icon::Restart,
            &tr!("sandbox.watchAgain", "Watch again"),
            Some(WATCH_KEY),
            content,
            Weight::Secondary,
        );
        if again.clicked() {
            asked.push(SandboxCommand::Session(SessionCommand::Watch));
        }
    })
}

/// The moment watching holds on: which of the moments it is, its caption, and the way on, in a
/// callout tied to its marks. `top` is where the room under the bar and the timeline starts.
pub(super) fn held_moment(
    ctx: &Context,
    session: &SessionView,
    index: usize,
    screen: Rect,
    top: f32,
    avoid: Option<Rect>,
    asked: &mut Vec<SandboxCommand>,
) -> Option<Rect> {
    let moment = session.moments.get(index)?;
    let world = coaching::world(screen);
    let id = Id::new("sb_scenario_moment_card");
    let caption = moment.caption.as_deref().filter(|x| !x.trim().is_empty());
    let width = match caption {
        Some(caption) => {
            let spec = text::body(15.0, BodyWeight::Medium);
            (spec
                .layout(ctx, spec.job_wrapped(caption, CAPTION_WIDTH))
                .size()
                .x
                + 28.0)
                .max(260.0)
        }
        None => 260.0,
    };
    let height = ctx
        .memory(|memory| memory.area_rect(id))
        .map_or(120.0, |x| x.height());
    let anchor = coaching::anchor(moment);
    let rect = coaching::place_callout(
        vec2(width, height),
        anchor,
        coaching::callout_room(screen),
        top,
        avoid,
    );
    let painter = ctx
        .layer_painter(egui::LayerId::new(
            Order::Background,
            Id::new("sb_scenario_coach"),
        ))
        .with_clip_rect(world);
    coaching::paint_leader(&painter, rect, anchor, 1.0);
    let rect = Area::new(id)
        .order(Order::Middle)
        .constrain(false)
        .fixed_pos(rect.min)
        .show(ctx, |ui| {
            let corner_radius = theme::radius(theme::RADIUS_PANEL);
            let frame = Frame::NONE
                .fill(theme::alpha(BLUE10, 0.95))
                .corner_radius(corner_radius)
                .shadow(PANEL_SHADOW)
                .inner_margin(Margin::symmetric(14, 12))
                .show(ui, |ui| {
                    let content = width - 28.0;
                    ui.set_width(content);
                    ui.spacing_mut().item_spacing = vec2(0.0, 6.0);
                    ui.label(text::column_label().with_color(INK).job(&tr!(
                        "sandbox.momentOf",
                        "Moment {{number}} of {{count}}",
                        number = index + 1,
                        count = session.moments.len()
                    )));
                    if let Some(caption) = caption {
                        ui.label(
                            text::body(15.0, BodyWeight::Medium).job_wrapped(caption, content),
                        );
                    }
                    ui.add_space(4.0);
                    let on = action_button(
                        ui,
                        Icon::Play,
                        &tr!("sandbox.momentContinue", "Continue"),
                        Some(CONTINUE_KEY),
                        content.min(220.0),
                        Weight::Primary,
                    );
                    if on.clicked() {
                        asked.push(SandboxCommand::Session(SessionCommand::Continue));
                    }
                });
            ui.painter().add(Shape::rect_stroke(
                frame.response.rect,
                corner_radius,
                Stroke::new(1.5, INK),
                StrokeKind::Inside,
            ));
            frame.response.rect
        })
        .inner;
    Some(rect)
}
