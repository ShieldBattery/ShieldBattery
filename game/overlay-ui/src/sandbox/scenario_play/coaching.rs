//! The coaching drawn in the world: each moment's marks on the map and its caption in a callout
//! tied to them. Watching holds on a moment and the callout carries the way on (see
//! [`super::cards::held_moment`]); trying shows the moments as hints that come and go with their
//! windows and never stop the world.
//!
//! Amber is the coach's ink: the marks drawn in the world and the callouts tied to them. Nothing
//! else of a played scenario uses it, but the moments on the timeline.

use egui::{
    Context, Id, LayerId, Order, Painter, Pos2, Rect, Shape, Stroke, StrokeKind, pos2, vec2,
};

use super::super::{MarkView, MomentOutcome, MomentView, SessionView};
use super::{INK, ScenarioMode};
use crate::colors::BLUE10;
use crate::kit::text::{self, BodyWeight};
use crate::kit::theme;

/// How long a hint takes to come up and to fade, in seconds.
const FADE_SECS: f32 = 0.35;

/// How far a callout stands from what it points at.
const CALLOUT_GAP: f32 = 28.0;

/// How wide a caption runs before it wraps.
pub(super) const CAPTION_WIDTH: f32 = 320.0;

/// Whether `moment` shows in the world in `mode`: while watching or reviewing whenever it is up,
/// and while trying as a hint while it is up and its hint shows, until what it asks is done.
fn shows(session: &SessionView, moment: &MomentView) -> bool {
    match session.mode {
        ScenarioMode::Watch | ScenarioMode::Review => moment.up,
        ScenarioMode::Try => {
            moment.up && moment.hinted && moment.result != Some(MomentOutcome::Done)
        }
        ScenarioMode::Opening => false,
    }
}

/// Where a moment's marks point, as its callout ties to them: the end of its move, its first ring
/// or the end of its path, and how far around that point the mark is drawn.
pub(super) fn anchor(moment: &MomentView) -> Option<(Pos2, f32)> {
    moment.marks.iter().find_map(|mark| match mark {
        MarkView::Move { to, radius, .. } => Some((*to, *radius)),
        MarkView::Ring { units } => units.first().map(|&(at, reach)| (at, reach + 5.0)),
        MarkView::Path { points } => points.last().map(|&at| (at, 8.0)),
        MarkView::Key { .. } => None,
    })
}

/// The part of the screen the world shows above the console, which the coaching is kept in.
pub(super) fn world(screen: Rect) -> Rect {
    let console_top = screen.top() + screen.height() * super::super::CONSOLE_TOP;
    Rect::from_min_max(screen.min, pos2(screen.right(), console_top))
}

/// The part of the world callouts stand in: all of it above the strip of keys at its foot, which one
/// tied to something below the screen would otherwise cover.
pub(super) fn callout_room(screen: Rect) -> Rect {
    let mut room = world(screen);
    room.max.y -= super::KEY_STRIP_GAP + super::KEY_STRIP_HEIGHT;
    room
}

/// Draws the moments that show at the frame the world is on: their marks under everything, and
/// the caption of each one but `held` in a callout. `top` is where the room below the bar and the
/// timeline starts, which a callout with nothing to tie to stands under; callouts keep off `avoid`,
/// the goals panel.
pub(super) fn draw(
    ctx: &Context,
    session: &SessionView,
    screen: Rect,
    top: f32,
    avoid: Option<Rect>,
) {
    let world = world(screen);
    let painter = ctx
        .layer_painter(LayerId::new(
            Order::Background,
            Id::new("sb_scenario_coach"),
        ))
        .with_clip_rect(world);
    let room = callout_room(screen);
    let mut stacked = 0.0;
    for (index, moment) in session.moments.iter().enumerate() {
        let shown = ctx.animate_bool_with_time(
            Id::new(("sb_scenario_moment", index)),
            shows(session, moment),
            FADE_SECS,
        );
        if shown <= 0.0 {
            continue;
        }
        let ink = theme::alpha(INK, shown);
        paint_marks(ctx, &painter, moment, ink, shown);
        if session.held_at == Some(index) {
            continue;
        }
        let Some(caption) = moment.caption.as_deref().filter(|x| !x.trim().is_empty()) else {
            continue;
        };
        let size = callout_size(ctx, caption);
        let rect = place_callout(size, anchor(moment), room, top + stacked, avoid);
        if anchor(moment).is_none() {
            stacked += size.y + 8.0;
        }
        paint_callout(ctx, &painter, caption, rect, anchor(moment), shown);
    }
}

/// Paints `moment`'s marks in `ink`, the key it asks for by the pointer.
pub(in crate::sandbox) fn paint_marks(
    ctx: &Context,
    painter: &Painter,
    moment: &MomentView,
    ink: egui::Color32,
    shown: f32,
) {
    let line = Stroke::new(2.5, ink);
    for mark in &moment.marks {
        match mark {
            MarkView::Move { from, to, radius } => {
                if let Some(from) = from {
                    arrow(painter, &[*from, *to], *radius, ink);
                }
                painter.circle_filled(*to, *radius, theme::alpha(INK, 0.12 * shown));
                painter.circle_stroke(*to, *radius, line);
                painter.circle_filled(*to, 4.0, ink);
            }
            MarkView::Ring { units } => {
                for &(at, reach) in units {
                    painter.circle_stroke(at, reach, Stroke::new(3.0, ink));
                    painter.circle_stroke(
                        at,
                        reach + 5.0,
                        Stroke::new(1.0, theme::alpha(INK, 0.6 * shown)),
                    );
                }
            }
            MarkView::Path { points } => {
                arrow(painter, points, 0.0, ink);
                for &point in points.iter().take(points.len().saturating_sub(1)) {
                    painter.circle_filled(point, 3.5, ink);
                }
            }
            MarkView::Key { text } => key_prompt(ctx, text, ink, shown),
        }
    }
}

/// A dashed line through `points`, chevrons along it saying which way it goes, stopping `short`
/// of its last point.
fn arrow(painter: &Painter, points: &[Pos2], short: f32, ink: egui::Color32) {
    let ink_stroke = Stroke::new(2.5, ink);
    for (index, pair) in points.windows(2).enumerate() {
        let (start, end) = (pair[0], pair[1]);
        let direction = end - start;
        let length = direction.length();
        let last = index + 2 == points.len();
        let cut = match last {
            true => short,
            false => 0.0,
        };
        if length <= cut + 12.0 {
            continue;
        }
        let unit = direction / length;
        let start = start + unit * if index == 0 { 18.0 } else { 0.0 };
        let end = end - unit * cut;
        painter.extend(Shape::dashed_line(&[start, end], ink_stroke, 10.0, 7.0));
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
                Stroke::new(2.0, ink),
            ));
            along += 90.0;
        }
        if last && short == 0.0 {
            painter.add(Shape::convex_polygon(
                vec![
                    end,
                    end - unit * 12.0 + normal * 7.0,
                    end - unit * 12.0 - normal * 7.0,
                ],
                ink,
                Stroke::NONE,
            ));
        }
    }
}

/// The key a moment asks for, as a keycap in the coach's ink beside the pointer, where the person's
/// eyes and hand are. Without a pointer on the screen it stands in the middle of the world.
fn key_prompt(ctx: &Context, key: &str, ink: egui::Color32, shown: f32) {
    let screen = ctx.viewport_rect();
    let at = ctx
        .input(|input| input.pointer.latest_pos())
        .filter(|x| screen.contains(*x))
        .unwrap_or_else(|| world(screen).center());
    let spec = text::body(16.0, BodyWeight::Semibold).with_color(theme::alpha(INK, shown));
    let galley = spec.layout(ctx, spec.job(key));
    let size = vec2((galley.size().x + 16.0).max(30.0), galley.size().y + 10.0);
    let rect = Rect::from_min_size(at + vec2(20.0, 18.0), size);
    // Above the panels, since the pointer can be anywhere.
    let painter = ctx.layer_painter(LayerId::new(Order::Foreground, Id::new("sb_scenario_key")));
    let corner_radius = theme::radius(theme::RADIUS_CHIP);
    painter.rect_filled(rect, corner_radius, theme::alpha(BLUE10, 0.92 * shown));
    painter.add(Shape::rect_stroke(
        rect,
        corner_radius,
        Stroke::new(1.5, ink),
        StrokeKind::Inside,
    ));
    // The bottom edge of a key, thicker, so it reads as a key rather than a tag.
    painter.line_segment(
        [
            pos2(rect.left() + 3.0, rect.bottom() - 1.0),
            pos2(rect.right() - 3.0, rect.bottom() - 1.0),
        ],
        Stroke::new(2.0, ink),
    );
    text::paint(
        &painter,
        rect.center() - galley.size() * 0.5 - vec2(0.0, 1.0),
        galley,
    );
}

/// The padding inside a callout.
const CALLOUT_PAD: egui::Vec2 = vec2(12.0, 8.0);

fn caption_spec() -> text::TextSpec {
    text::body(15.0, BodyWeight::Medium)
}

/// How big the callout of `caption` is.
fn callout_size(ctx: &Context, caption: &str) -> egui::Vec2 {
    let spec = caption_spec();
    spec.layout(ctx, spec.job_wrapped(caption, CAPTION_WIDTH))
        .size()
        + CALLOUT_PAD * 2.0
}

/// Where a callout of `size` stands: to the right of what it ties to, or to its left where the
/// right has no room, above it and kept in `room` under `top`; with nothing to tie to, centered
/// under `top`. One that would stand on `avoid` moves left of it, or under it where that would
/// cover what it ties to.
pub(super) fn place_callout(
    size: egui::Vec2,
    anchor: Option<(Pos2, f32)>,
    room: Rect,
    top: f32,
    avoid: Option<Rect>,
) -> Rect {
    let margin = super::super::EDGE_GAP;
    let rect = callout_spot(size, anchor, room, top, margin);
    let Some(avoid) = avoid.filter(|x| x.expand(margin * 0.5).intersects(rect)) else {
        return rect;
    };
    let left = (avoid.left() - margin - size.x).max(room.left() + margin);
    let beside = rect.translate(vec2(left - rect.left(), 0.0));
    let covers = |rect: Rect| {
        anchor.is_some_and(|(point, radius)| {
            rect.intersects(Rect::from_center_size(
                point,
                egui::Vec2::splat(radius * 2.0),
            ))
        })
    };
    let below = avoid.bottom() + margin;
    let under = rect.translate(vec2(0.0, below - rect.top()));
    if covers(beside) && under.bottom() <= room.bottom() - margin && !covers(under) {
        under
    } else {
        beside
    }
}

fn callout_spot(
    size: egui::Vec2,
    anchor: Option<(Pos2, f32)>,
    room: Rect,
    top: f32,
    margin: f32,
) -> Rect {
    match anchor {
        Some((point, radius)) => {
            let mut left = point.x + radius + CALLOUT_GAP;
            if left + size.x > room.right() - margin {
                left = point.x - radius - CALLOUT_GAP - size.x;
            }
            let left = left.clamp(
                room.left() + margin,
                (room.right() - margin - size.x).max(0.0),
            );
            let top = (point.y - radius - 18.0 - size.y)
                .max(top)
                .min(room.bottom() - size.y - margin);
            Rect::from_min_size(pos2(left, top), size)
        }
        None => Rect::from_min_size(pos2(room.center().x - size.x * 0.5, top), size),
    }
}

/// The line from what a callout at `rect` ties to, to the nearest point of its edge.
pub(super) fn paint_leader(painter: &Painter, rect: Rect, anchor: Option<(Pos2, f32)>, shown: f32) {
    let Some((point, radius)) = anchor else {
        return;
    };
    let near = pos2(
        point.x.clamp(rect.left(), rect.right()),
        point.y.clamp(rect.top(), rect.bottom()),
    );
    let direction = (near - point).normalized();
    if (near - point).length() > radius + 4.0 {
        painter.line_segment(
            [point + direction * (radius + 2.0), near],
            Stroke::new(1.5, theme::alpha(INK, shown)),
        );
    }
}

/// A caption in a small callout at `rect`, tied to its mark by a leader line.
fn paint_callout(
    ctx: &Context,
    painter: &Painter,
    caption: &str,
    rect: Rect,
    anchor: Option<(Pos2, f32)>,
    shown: f32,
) {
    paint_leader(painter, rect, anchor, shown);
    let corner_radius = theme::radius(theme::RADIUS_PANEL);
    painter.rect_filled(rect, corner_radius, theme::alpha(BLUE10, 0.92 * shown));
    painter.add(Shape::rect_stroke(
        rect,
        corner_radius,
        Stroke::new(theme::HAIRLINE, theme::alpha(INK, shown)),
        StrokeKind::Inside,
    ));
    let spec = caption_spec();
    let galley = spec.layout(ctx, spec.job_wrapped(caption, CAPTION_WIDTH));
    text::paint_tinted(
        painter,
        rect.min + CALLOUT_PAD,
        galley,
        theme::alpha(spec.color, shown),
    );
}
