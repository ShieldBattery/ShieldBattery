//! What workers bring in, written over the map: on each mineral field and geyser what it gives a
//! minute, over each town hall what the base gets in all, and on the ground where to send the
//! selected worker to its mineral field from and when to press Return Cargo for it, or where a
//! building has the selected geyser give more.
//!
//! What would be brought in is grey, until workers bring something in. A mineral field that gives
//! less than it could then says so in red beside its best, and one that gives that is green.

use std::collections::HashSet;
use std::sync::Arc;

use egui::{
    Color32, Context, Galley, Id, LayerId, Mesh, Order, Painter, Pos2, Rect, Shape, Stroke,
    StrokeKind, Vec2, pos2, vec2,
};

use super::map::map_field;
use super::{
    Ahead, BaseMinerals, BaseView, BestSpotsView, FieldRate, FieldView, GasSpotView, MiningView,
    SPOT_SIZE, SandboxView, SpawnUnitView, TimedReturnView,
};
use crate::colors::BLUE10;
use crate::kit::text::{self, BodyWeight, TextSpec};
use crate::kit::theme;
use crate::kit::widgets::{self, ResourceGlyph};
use crate::{tr, tr_plural};

/// The room between a town hall and what its base gets.
const ABOVE_BASE: f32 = 6.0;

/// The room between the parts of a label.
const GAP: f32 = 5.0;

/// How tall a key is drawn in a label, and the room on either side of its letter.
const KEY_HEIGHT: f32 = 15.0;
const KEY_PAD: f32 = 3.0;

/// The room between two amounts in one label.
const AMOUNT_GAP: f32 = 12.0;

/// The room between the best spots and what a worker sent from them brings in.
const BESIDE_SPOTS: f32 = 6.0;

/// The room between the place for a building and what the geyser gives with one there.
const BESIDE_GAS_SPOT: f32 = 5.0;

/// How wide the walks back to the town hall are drawn.
const WALK: f32 = 3.0;

/// How wide the part of one is where a key is to be pressed.
const PRESS: f32 = 13.0;

/// The room between that part and what is written of it.
const BESIDE_PRESS: f32 = 6.0;

/// The color of what is only expected.
const AHEAD: Color32 = theme::TEXT_DIM;

/// How far below its best a mineral field still counts as giving that.
const AS_GOOD_AS_BEST: u32 = 1;

/// How a label is set: how big its numbers are, its icons and the room around both.
struct Look {
    number: TextSpec,
    icon: f32,
    pad: Vec2,
}

impl Look {
    fn of_field() -> Look {
        Look {
            number: text::numeral_strong(16.0),
            icon: 14.0,
            pad: vec2(6.0, 1.0),
        }
    }

    fn of_base() -> Look {
        Look {
            number: text::numeral_strong(20.0),
            icon: 18.0,
            pad: vec2(9.0, 3.0),
        }
    }
}

/// A part of a label, from left to right.
enum Part {
    Icon(ResourceGlyph),
    Number(String, Color32),
    Note(String, Color32),
    Key(String, Color32),
    Space(f32),
    Divider,
}

impl Part {
    fn number(number: u32, color: Color32) -> Part {
        Part::Number(number.to_string(), color)
    }

    /// What is expected: one number, or the range it depends on the starting spots in.
    fn ahead(rate: Ahead) -> Part {
        let words = match rate.best {
            Some(best) => format!("{}\u{2013}{best}", rate.straight),
            None => rate.straight.to_string(),
        };
        Part::Number(words, AHEAD)
    }

    /// Room between two amounts, on top of the gap before and after it.
    fn between_amounts() -> Part {
        Part::Space(AMOUNT_GAP - 2.0 * GAP)
    }
}

/// A part of a label, ready to paint.
enum Laid {
    Icon(ResourceGlyph),
    Text(Arc<Galley>),
    Key(Arc<Galley>, Color32),
    Space,
    Divider,
}

/// Writes `mining` over the map. It takes no input, and stays off the console.
pub(super) fn draw(ctx: &Context, view: &SandboxView, mining: &MiningView) {
    let screen = ctx.viewport_rect();
    let field = map_field(ctx);
    let layer = LayerId::new(Order::Background, Id::new("sb_sandbox_mining"));
    let painter = ctx.layer_painter(layer).with_clip_rect(field);
    let on_screen = |[left, top, right, bottom]: [i32; 4]| {
        Rect::from_min_max(
            view.map_window.to_screen(screen, (left, top)),
            view.map_window.to_screen(screen, (right, bottom)),
        )
    };
    let look = Look::of_field();
    if let Some(best) = &mining.best_spots {
        draw_spots(&painter, &look, best, on_screen);
    }
    if let Some(timed) = &mining.timed_return {
        let at = |x| view.map_window.to_screen(screen, x);
        draw_timed_return(&painter, &look, timed, &mining.return_key, at);
    }
    if let Some(spot) = &mining.gas_spot
        && let Some(building) = view.unit(spot.unit_id)
    {
        draw_gas_spot(&painter, &look, building, spot, on_screen);
    }
    for of_field in &mining.fields {
        let area = on_screen(of_field.area);
        if field.intersects(area) {
            let parts = field_parts(of_field, &mining.return_key);
            label(&painter, &look, &parts, |size| area.center() - size * 0.5);
        }
    }
    let look = Look::of_base();
    for base in &mining.bases {
        let area = on_screen(base.area);
        // Its label stands above it, and is wider.
        if field.intersects(area.expand(area.width())) {
            label(&painter, &look, &base_parts(base), |size| {
                let top = area.center_top();
                pos2(top.x - size.x * 0.5, top.y - size.y - ABOVE_BASE)
            });
        }
    }
}

/// What is written on a mineral field or a geyser. Return Cargo is on `return_key`.
fn field_parts(field: &FieldView, return_key: &str) -> Vec<Part> {
    let mut parts = rate_parts(field.rate);
    if let Some(per_minute) = field.with_return {
        let color = match field.rate {
            FieldRate::MineralsMined { .. } => theme::TEXT_POSITIVE,
            _ => AHEAD,
        };
        parts.extend([
            Part::Divider,
            Part::Key(return_key.into(), color),
            Part::number(per_minute, color),
        ]);
    }
    parts
}

fn rate_parts(rate: FieldRate) -> Vec<Part> {
    match rate {
        FieldRate::Pending => vec![Part::Number("\u{2026}".into(), AHEAD)],
        FieldRate::Minerals(ahead) => vec![Part::ahead(ahead)],
        FieldRate::MineralsMined { per_minute, best } => match best {
            None => vec![Part::number(per_minute, theme::TEXT_PRIMARY)],
            Some(best) if per_minute + AS_GOOD_AS_BEST >= best => {
                vec![Part::number(per_minute, theme::TEXT_POSITIVE)]
            }
            Some(best) => vec![
                Part::number(per_minute, theme::TEXT_NEGATIVE),
                Part::Number(format!("/ {best}"), AHEAD),
            ],
        },
        FieldRate::Gas { three, four } => {
            let mut parts = vec![Part::Icon(ResourceGlyph::Gas)];
            for (workers, per_minute) in [(3, Some(three)), (4, four)] {
                let Some(per_minute) = per_minute else {
                    continue;
                };
                if parts.len() > 1 {
                    parts.push(Part::between_amounts());
                }
                parts.extend([
                    Part::Note(workers_note(workers), AHEAD),
                    Part::number(per_minute, AHEAD),
                ]);
            }
            parts
        }
        FieldRate::GasMined(per_minute) => vec![
            Part::Icon(ResourceGlyph::Gas),
            Part::number(per_minute, theme::TEXT_PRIMARY),
        ],
    }
}

/// What is written over a town hall.
fn base_parts(base: &BaseView) -> Vec<Part> {
    let mut parts = Vec::new();
    match base.minerals {
        Some(BaseMinerals::Ahead { workers, rate }) => parts.extend([
            Part::Note(workers_note(workers), AHEAD),
            Part::Icon(ResourceGlyph::Minerals),
            Part::ahead(rate),
        ]),
        Some(BaseMinerals::Mined(per_minute)) => parts.extend([
            Part::Icon(ResourceGlyph::Minerals),
            Part::number(per_minute, theme::TEXT_PRIMARY),
        ]),
        None => (),
    }
    if let Some(gas) = base.gas {
        if !parts.is_empty() {
            parts.push(Part::between_amounts());
        }
        parts.extend([
            Part::Icon(ResourceGlyph::Gas),
            Part::number(gas, theme::TEXT_PRIMARY),
        ]);
    }
    let is_ahead = base.gas.is_none() && matches!(base.minerals, Some(BaseMinerals::Ahead { .. }));
    let color = if is_ahead {
        AHEAD
    } else {
        theme::TEXT_SECONDARY
    };
    parts.push(Part::Note(tr!("sandbox.perMinute", "per min"), color));
    parts
}

fn workers_note(workers: u32) -> String {
    tr_plural!(
        "sandbox.workers",
        workers,
        one = "{{count}} worker",
        other = "{{count}} workers",
    )
}

/// Paints the ground of the best spots, and beside the biggest patch of it what they give.
fn draw_spots(
    painter: &Painter,
    look: &Look,
    best: &BestSpotsView,
    on_screen: impl Fn([i32; 4]) -> Rect,
) {
    let spots: HashSet<_> = best.spots.iter().copied().collect();
    let square = |(x, y): (i32, i32)| {
        let (left, top) = (x - SPOT_SIZE / 2, y - SPOT_SIZE / 2);
        on_screen([left, top, left + SPOT_SIZE, top + SPOT_SIZE])
    };
    // One mesh of plain squares: anything with softened edges shows a line where two meet.
    let mut ground = Mesh::default();
    let mut edges = Vec::new();
    for &(x, y) in &best.spots {
        let rect = square((x, y));
        ground.add_colored_rect(rect, theme::alpha(theme::TEXT_POSITIVE, 0.32));
        for (beside, edge) in [
            ((x, y - SPOT_SIZE), [rect.left_top(), rect.right_top()]),
            (
                (x, y + SPOT_SIZE),
                [rect.left_bottom(), rect.right_bottom()],
            ),
            ((x - SPOT_SIZE, y), [rect.left_top(), rect.left_bottom()]),
            ((x + SPOT_SIZE, y), [rect.right_top(), rect.right_bottom()]),
        ] {
            if !spots.contains(&beside) {
                edges.push(edge);
            }
        }
    }
    painter.add(Shape::mesh(ground));
    let outline = Stroke::new(theme::HAIRLINE, theme::alpha(theme::TEXT_POSITIVE, 0.85));
    painter.extend(edges.into_iter().map(|x| Shape::line_segment(x, outline)));

    let Some(biggest) = patches(&spots).into_iter().max_by_key(|x| x.len()) else {
        return;
    };
    let around = biggest
        .into_iter()
        .map(square)
        .fold(Rect::NOTHING, |around, x| around.union(x));
    let rate = [Part::number(best.per_minute, theme::TEXT_POSITIVE)];
    label(painter, look, &rate, |size| {
        pos2(
            around.left() - BESIDE_SPOTS - size.x,
            around.center().y - size.y * 0.5,
        )
    });
}

/// Draws the walk back of a worker left alone and with Return Cargo pressed in time, marks where it
/// is to be pressed, and writes beside that which key it is and when.
fn draw_timed_return(
    painter: &Painter,
    look: &Look,
    timed: &TimedReturnView,
    return_key: &str,
    on_screen: impl Fn((i32, i32)) -> Pos2,
) {
    let line = |points: &[(i32, i32)]| -> Vec<Pos2> {
        let mut line: Vec<_> = points.iter().map(|&x| on_screen(x)).collect();
        line.dedup();
        line
    };
    let (walk, alone, press_at) = (
        line(&timed.walk),
        line(&timed.walk_alone),
        line(&timed.press_at),
    );
    let (Some(&start), Some(&end), false) = (walk.first(), walk.last(), press_at.is_empty()) else {
        return;
    };
    let edge = theme::alpha(BLUE10, 0.55);
    for (points, color, is_dashed) in [
        (alone.clone(), theme::TEXT_NEGATIVE, true),
        (walk, theme::TEXT_POSITIVE, false),
    ] {
        painter.add(Shape::line(points.clone(), Stroke::new(WALK + 3.0, edge)));
        let stroke = Stroke::new(WALK, color);
        match is_dashed {
            true => {
                painter.extend(Shape::dashed_line(&points, stroke, WALK * 2.5, WALK * 2.0));
            }
            false => {
                painter.add(Shape::line(points, stroke));
            }
        }
    }
    // In one piece, a line this wide would have a spike at every sharp turn of the way.
    for (width, color) in [(PRESS + 3.0, BLUE10), (PRESS, theme::TEXT_POSITIVE)] {
        for step in press_at.windows(2) {
            painter.line_segment([step[0], step[1]], Stroke::new(width, color));
        }
        for &at in &press_at {
            painter.circle_filled(at, width * 0.5, color);
        }
    }

    let (from, to) = timed.press_after;
    let parts = [
        Part::Key(return_key.into(), theme::TEXT_POSITIVE),
        Part::Number(
            tr!(
                "sandbox.seconds",
                "{{seconds}} s",
                seconds = format!("{}\u{2013}{}", tenths(from), tenths(to)),
            ),
            theme::TEXT_POSITIVE,
        ),
    ];
    // Beside the way to the town hall, on the side the other walk isn't on.
    let area = press_at
        .iter()
        .fold(Rect::NOTHING, |area, &at| area.union(Rect::from_pos(at)))
        .expand(PRESS * 0.5 + BESIDE_PRESS);
    let way = end - start;
    let other = alone.last().map_or(Vec2::ZERO, |&x| x - end);
    label(painter, look, &parts, |size| {
        if way.x.abs() >= way.y.abs() {
            let x = match way.x < 0.0 {
                true => area.right() - size.x,
                false => area.left(),
            };
            let y = match other.y >= 0.0 {
                true => area.top() - size.y,
                false => area.bottom(),
            };
            pos2(x, y)
        } else {
            let x = match other.x >= 0.0 {
                true => area.left() - size.x,
                false => area.right(),
            };
            pos2(x, area.center().y - size.y * 0.5)
        }
    });
}

/// A number of seconds to a tenth, without one where there are none.
fn tenths(seconds: f32) -> String {
    let tenths = (seconds * 10.0).round() / 10.0;
    tenths.to_string()
}

/// Outlines where a building has a geyser give more, and writes which one and how much above or
/// under it, on the side that is away from what is written on the geyser.
fn draw_gas_spot(
    painter: &Painter,
    look: &Look,
    building: &SpawnUnitView,
    spot: &GasSpotView,
    on_screen: impl Fn([i32; 4]) -> Rect,
) {
    let (x, y) = spot.position;
    let (width, height) = building.footprint;
    let (width, height) = (i32::from(width), i32::from(height));
    let (left, top) = (x - width / 2, y - height / 2);
    let area = on_screen([left, top, left + width, top + height]);
    let fill = theme::alpha(theme::TEXT_POSITIVE, 0.18);
    painter.rect_filled(area, theme::radius(2), fill);
    painter.add(Shape::rect_stroke(
        area,
        theme::radius(2),
        Stroke::new(1.5, theme::TEXT_POSITIVE),
        StrokeKind::Outside,
    ));
    let parts = [
        Part::Note(building.name.clone(), theme::TEXT_SECONDARY),
        Part::Icon(ResourceGlyph::Gas),
        Part::number(spot.per_minute, theme::TEXT_POSITIVE),
    ];
    label(painter, look, &parts, |size| {
        let y = match spot.geyser.1 > spot.position.1 {
            true => area.top() - BESIDE_GAS_SPOT - size.y,
            false => area.bottom() + BESIDE_GAS_SPOT,
        };
        pos2(area.center().x - size.x * 0.5, y)
    });
}

/// The patches of ground `spots` make up, each of spots that touch along a side.
fn patches(spots: &HashSet<(i32, i32)>) -> Vec<Vec<(i32, i32)>> {
    let mut left = spots.clone();
    // In an order of their own, so that which of two as big ones comes last is always the same.
    let mut starts: Vec<_> = spots.iter().copied().collect();
    starts.sort_unstable();
    let mut patches = Vec::new();
    for start in starts {
        if !left.remove(&start) {
            continue;
        }
        let mut patch = vec![start];
        let mut looked_at = 0;
        while let Some(&(x, y)) = patch.get(looked_at) {
            looked_at += 1;
            for beside in [
                (x - SPOT_SIZE, y),
                (x + SPOT_SIZE, y),
                (x, y - SPOT_SIZE),
                (x, y + SPOT_SIZE),
            ] {
                if left.remove(&beside) {
                    patch.push(beside);
                }
            }
        }
        patches.push(patch);
    }
    patches
}

/// Paints a label of `parts` where `place` says one of its size goes.
fn label(painter: &Painter, look: &Look, parts: &[Part], place: impl FnOnce(Vec2) -> Pos2) {
    let ctx = painter.ctx();
    let note = text::body(12.5, BodyWeight::Medium);
    let key = text::body(11.0, BodyWeight::Medium);
    let set = |spec: &TextSpec, words: &str| spec.layout(ctx, spec.job(words));
    let written = |spec: &TextSpec, words: &str, color: Color32| {
        let galley = set(&spec.clone().with_color(color), words);
        let width = galley.size().x;
        (Laid::Text(galley), width)
    };
    let laid: Vec<_> = parts
        .iter()
        .map(|part| match part {
            Part::Icon(glyph) => (Laid::Icon(*glyph), look.icon),
            Part::Space(width) => (Laid::Space, *width),
            Part::Number(number, color) => written(&look.number, number, *color),
            Part::Note(words, color) => written(&note, words, *color),
            Part::Key(words, color) => {
                let galley = set(&key.clone().with_color(*color), words);
                let width = (galley.size().x + KEY_PAD * 2.0).max(KEY_HEIGHT);
                (Laid::Key(galley, *color), width)
            }
            Part::Divider => (Laid::Divider, theme::HAIRLINE),
        })
        .collect();
    let gaps = GAP * laid.len().saturating_sub(1) as f32;
    let width = laid.iter().map(|&(_, width)| width).sum::<f32>() + gaps;
    // As tall whatever it holds, so that every label of a kind is.
    let height = set(&look.number, "0").size().y.max(look.icon);
    let size = vec2(width, height) + look.pad * 2.0;
    let plate = Rect::from_min_size(place(size), size);
    painter.rect_filled(
        plate,
        theme::radius(theme::RADIUS_CHIP),
        theme::alpha(BLUE10, 0.86),
    );
    let mut x = plate.left() + look.pad.x;
    let y = plate.center().y;
    for (part, width) in laid {
        match part {
            Laid::Text(galley) => {
                let at = pos2(x, y - galley.size().y * 0.5);
                text::paint(painter, at, galley);
            }
            Laid::Key(galley, color) => {
                let center = pos2(x + width * 0.5, y);
                let cap = Rect::from_center_size(center, vec2(width, KEY_HEIGHT));
                painter.add(Shape::rect_stroke(
                    cap,
                    theme::radius(theme::RADIUS_CHIP),
                    Stroke::new(theme::HAIRLINE, color),
                    StrokeKind::Inside,
                ));
                text::paint(painter, center - galley.size() * 0.5, galley);
            }
            Laid::Space => (),
            Laid::Divider => {
                let at = x + width * 0.5;
                let line = [pos2(at, plate.top()), pos2(at, plate.bottom())];
                let stroke = Stroke::new(theme::HAIRLINE, theme::CHIP_STROKE);
                painter.line_segment(line, stroke);
            }
            Laid::Icon(glyph) => {
                let rect = Rect::from_center_size(pos2(x + width * 0.5, y), Vec2::splat(width));
                widgets::paint_resource_glyph(painter, rect, glyph, 1.0);
            }
        }
        x += width + GAP;
    }
}
