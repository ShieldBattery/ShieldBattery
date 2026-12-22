//! The check of a wall: a line across each gap beside a building, green where it is sealed and red
//! where units get through, with a pill saying which. The pointer over a gap lists them all.
//!
//! It takes no input, so what stands under it can be selected and ordered as ever.

use egui::{
    Align2, Color32, Context, Id, LayerId, Order, Painter, Pos2, Rect, Shape, Stroke, StrokeKind,
    Vec2, pos2, vec2,
};

use super::SandboxView;
use super::icons::{Icon, paint_icon};
use super::map::console_top;
use crate::colors::BLUE10;
use crate::kit::text::{self, BodyWeight};
use crate::kit::theme;
use crate::tr;

/// A gap of a wall, as the host found it.
#[derive(Clone, Debug, PartialEq)]
pub struct WallView {
    /// The line across it, from one side to the other, in the overlay's points.
    pub from: Pos2,
    pub to: Pos2,
    /// The kinds of unit that get through, the smallest first.
    pub fits: Vec<u16>,
    /// Whether every kind of ground unit does.
    pub open: bool,
}

/// The units players build walls against, the smallest first. Each fits wherever a larger one does,
/// so the largest that fits says the most.
const LANDMARKS: [u16; 3] = [ZERGLING, ZEALOT, DRAGOON];
const ZERGLING: u16 = 37;
const ZEALOT: u16 = 65;
const DRAGOON: u16 = 66;

/// The shortest a line is drawn: one across no gap at all has to be seen too.
const MIN_LINE: f32 = 22.0;
const LINE_WIDTH: f32 = 5.0;

const PILL_HEIGHT: f32 = 28.0;
/// The room between a pill and its line.
const PILL_GAP: f32 = 6.0;
const GLYPH: f32 = 24.0;

impl WallView {
    fn color(&self) -> Color32 {
        match self.fits.is_empty() {
            true => theme::TEXT_POSITIVE,
            false => theme::TEXT_DANGER,
        }
    }

    /// The unit that stands for the ones that get through, where not every unit does.
    fn landmark(&self) -> Option<u16> {
        if self.open {
            return None;
        }
        LANDMARKS
            .into_iter()
            .rev()
            .find(|x| self.fits.contains(x))
            .or(self.fits.last().copied())
    }

    fn label(&self, view: &SandboxView) -> String {
        if self.open {
            return tr!("sandbox.wallOpen", "Every unit fits");
        }
        match self.landmark() {
            None => tr!("sandbox.wallSealed", "Sealed"),
            Some(ZERGLING) => tr!("sandbox.wallZerglings", "Zerglings fit"),
            Some(ZEALOT) => tr!("sandbox.wallZealots", "Zealots fit"),
            Some(DRAGOON) => tr!("sandbox.wallDragoons", "Dragoons fit"),
            Some(other) => tr!(
                "sandbox.wallUnit",
                "{{unit}} fits",
                unit = view.unit(other).map_or("", |x| x.name.as_str())
            ),
        }
    }

    /// The line drawn: the one across the gap, longer at both ends where that is too short to see.
    fn line(&self) -> [Pos2; 2] {
        let along = self.to - self.from;
        let missing = MIN_LINE - along.length();
        if missing <= 0.0 {
            return [self.from, self.to];
        }
        let direction = match along.length() > 0.5 {
            true => along.normalized(),
            false => vec2(1.0, 0.0),
        };
        let more = direction * (missing * 0.5);
        [self.from - more, self.to + more]
    }
}

/// Draws the gaps found, their pills off `panels`.
pub(super) fn paint(ctx: &Context, view: &SandboxView, panels: &[Rect]) {
    let Some(walls) = &view.walls else {
        return;
    };
    let screen = ctx.viewport_rect();
    let field = Rect::from_min_max(screen.min, pos2(screen.right(), console_top(ctx, screen)));
    let painter = ctx
        .layer_painter(LayerId::new(Order::Background, Id::new("sb_sandbox_walls")))
        .with_clip_rect(field);
    let mut shown: Vec<(&WallView, [Pos2; 2])> = walls
        .iter()
        .map(|wall| (wall, wall.line()))
        .filter(|(_, line)| field.intersects(Rect::from_two_pos(line[0], line[1])))
        .collect();
    // The leaks first: where pills run out of room, theirs are the ones to keep.
    shown.sort_by_key(|(wall, _)| wall.fits.is_empty());
    for (wall, line) in &shown {
        paint_line(&painter, *line, wall.color());
    }
    let mut taken: Vec<Rect> = panels.to_vec();
    taken.extend(shown.iter().map(|(_, line)| line_rect(*line)));
    let pointer = ctx
        .pointer_hover_pos()
        .filter(|&at| field.contains(at) && !panels.iter().any(|x| x.contains(at)));
    let mut pointed = None;
    for (wall, line) in shown {
        let whole = Pill::new(ctx, view, wall, true);
        let glyph = Pill::new(ctx, view, wall, false);
        let placed = [whole, glyph].into_iter().find_map(|pill| {
            let at = pill_place(pill.size, line_rect(line), field, &taken)?;
            Some((pill, at))
        });
        let mut over = vec![line_rect(line)];
        if let Some((pill, at)) = placed {
            pill.paint(&painter, view, at);
            taken.push(at);
            over.push(at);
        }
        if pointer.is_some_and(|at| over.iter().any(|x| x.contains(at))) {
            pointed = Some(wall);
        }
    }
    if let (Some(wall), Some(pointer)) = (pointed, pointer) {
        paint_list(ctx, view, wall, pointer, field);
    }
}

fn paint_line(painter: &Painter, [from, to]: [Pos2; 2], color: Color32) {
    let edge = theme::alpha(BLUE10, 0.85);
    for (width, color) in [(LINE_WIDTH + 3.0, edge), (LINE_WIDTH, color)] {
        painter.line_segment([from, to], Stroke::new(width, color));
        for end in [from, to] {
            painter.circle_filled(end, width * 0.5, color);
        }
    }
}

fn line_rect([from, to]: [Pos2; 2]) -> Rect {
    Rect::from_two_pos(from, to).expand(LINE_WIDTH)
}

/// What a gap's pill holds: a glyph, and the words where there is room for them.
struct Pill<'a> {
    wall: &'a WallView,
    words: Option<std::sync::Arc<egui::Galley>>,
    size: Vec2,
}

impl<'a> Pill<'a> {
    fn new(ctx: &Context, view: &SandboxView, wall: &'a WallView, words: bool) -> Self {
        let spec = text::body(13.0, BodyWeight::Semibold).with_color(theme::TEXT_PRIMARY);
        let words = words.then(|| spec.layout(ctx, spec.job(&wall.label(view))));
        let glyph = match wall.open {
            true => 0.0,
            false => GLYPH + 5.0,
        };
        let wide = words.as_ref().map_or(0.0, |x| x.size().x + 3.0);
        // An open gap has no glyph to be told by.
        let width = 10.0 + glyph + wide;
        Pill {
            wall,
            words,
            size: vec2(width, PILL_HEIGHT),
        }
    }

    fn paint(&self, painter: &Painter, view: &SandboxView, at: Rect) {
        let color = self.wall.color();
        let corner_radius = theme::radius(theme::RADIUS_CHIP);
        painter.rect_filled(at, corner_radius, theme::alpha(BLUE10, 0.92));
        painter.add(Shape::rect_stroke(
            at,
            corner_radius,
            Stroke::new(theme::HAIRLINE, color),
            StrokeKind::Inside,
        ));
        let mut left = at.left() + 5.0;
        let glyph =
            Rect::from_min_size(pos2(left, at.center().y - GLYPH * 0.5), Vec2::splat(GLYPH));
        match self.wall.landmark() {
            Some(unit) => {
                paint_unit(painter, view, unit, glyph);
                left = glyph.right() + 5.0;
            }
            None if self.wall.open => left += 1.5,
            None => {
                paint_icon(painter, glyph.center(), 15.0, Icon::Lock, color);
                left = glyph.right() + 5.0;
            }
        }
        if let Some(words) = &self.words {
            let y = at.center().y - words.size().y * 0.5;
            text::paint(painter, pos2(left, y), words.clone());
        }
    }
}

/// Where a pill of `size` stands beside its line: the first of its sides with nothing in the way,
/// or `None` where every one is taken.
fn pill_place(size: Vec2, line: Rect, field: Rect, taken: &[Rect]) -> Option<Rect> {
    let center = line.center();
    let (right, left) = (line.right() + PILL_GAP, line.left() - PILL_GAP - size.x);
    let (below, above) = (line.bottom() + PILL_GAP, line.top() - PILL_GAP - size.y);
    let (middle_x, middle_y) = (center.x - size.x * 0.5, center.y - size.y * 0.5);
    [
        pos2(right, middle_y),
        pos2(left, middle_y),
        pos2(middle_x, below),
        pos2(middle_x, above),
        pos2(right, below),
        pos2(right, above),
        pos2(left, below),
        pos2(left, above),
    ]
    .into_iter()
    .map(|at| Rect::from_min_size(at, size))
    .find(|at| field.contains_rect(*at) && !taken.iter().any(|x| x.intersects(*at)))
}

fn paint_unit(painter: &Painter, view: &SandboxView, unit: u16, rect: Rect) {
    let Some(unit) = view.unit(unit) else {
        return;
    };
    if let Some(icon) = &unit.icon
        && let Some(texture) = icon.texture
    {
        icon.paint(painter, texture, rect, theme::TEXT_PRIMARY);
        return;
    }
    // Told by its first letters where the host has no icons.
    let letters: String = unit.name.chars().take(2).collect();
    let spec = text::body(12.0, BodyWeight::Semibold).with_color(theme::TEXT_SECONDARY);
    let galley = spec.layout(painter.ctx(), spec.job(&letters));
    text::paint(painter, rect.center() - galley.size() * 0.5, galley);
}

/// How many icons a row of the list has.
const LIST_COLUMNS: usize = 8;
const LIST_TILE: Vec2 = vec2(30.0, 26.0);

/// Every kind of unit that gets through the gap at the pointer, as their icons.
fn paint_list(ctx: &Context, view: &SandboxView, wall: &WallView, pointer: Pos2, field: Rect) {
    if wall.fits.len() < 2 || wall.open {
        return;
    }
    let columns = wall.fits.len().min(LIST_COLUMNS);
    let rows = wall.fits.len().div_ceil(LIST_COLUMNS);
    let size = vec2(
        columns as f32 * LIST_TILE.x + 12.0,
        rows as f32 * LIST_TILE.y + 12.0,
    );
    let mut rect = Align2::LEFT_TOP.anchor_size(pointer + vec2(16.0, 20.0), size);
    if rect.right() > field.right() - 4.0 {
        rect = rect.translate(vec2(-size.x - 32.0, 0.0));
    }
    if rect.bottom() > field.bottom() - 4.0 {
        rect = rect.translate(vec2(0.0, -size.y - 40.0));
    }
    let painter = ctx.layer_painter(LayerId::new(
        Order::Foreground,
        Id::new("sb_sandbox_walls_list"),
    ));
    let corner_radius = theme::radius(theme::RADIUS_CHIP);
    painter.rect_filled(rect, corner_radius, theme::alpha(BLUE10, 0.95));
    painter.add(Shape::rect_stroke(
        rect,
        corner_radius,
        Stroke::new(theme::HAIRLINE, wall.color()),
        StrokeKind::Inside,
    ));
    for (index, &unit) in wall.fits.iter().enumerate() {
        let at = vec2(
            (index % LIST_COLUMNS) as f32 * LIST_TILE.x,
            (index / LIST_COLUMNS) as f32 * LIST_TILE.y,
        );
        let tile = Rect::from_min_size(rect.min + vec2(6.0, 6.0) + at, LIST_TILE);
        paint_unit(&painter, view, unit, tile.shrink(2.0));
    }
}

#[cfg(test)]
mod test {
    use super::*;

    fn wall(fits: &[u16], open: bool) -> WallView {
        WallView {
            from: pos2(100.0, 100.0),
            to: pos2(104.0, 100.0),
            fits: fits.to_vec(),
            open,
        }
    }

    #[test]
    fn a_gap_is_told_by_the_largest_unit_players_know_that_fits() {
        const GHOST: u16 = 1;
        const MARINE: u16 = 0;
        assert_eq!(wall(&[], false).landmark(), None);
        assert_eq!(wall(&[GHOST], false).landmark(), Some(GHOST));
        assert_eq!(wall(&[ZERGLING, MARINE], false).landmark(), Some(ZERGLING));
        assert_eq!(
            wall(&[ZERGLING, MARINE, ZEALOT], false).landmark(),
            Some(ZEALOT)
        );
        assert_eq!(wall(&[ZERGLING, ZEALOT, DRAGOON], true).landmark(), None);
    }

    #[test]
    fn a_line_across_a_small_gap_is_long_enough_to_see() {
        let [from, to] = wall(&[], false).line();
        assert!((from.distance(to) - MIN_LINE).abs() < 0.01);
        assert_eq!(from.y, 100.0);
        let touching = WallView {
            to: pos2(100.0, 100.0),
            ..wall(&[], false)
        };
        let [from, to] = touching.line();
        assert!((from.distance(to) - MIN_LINE).abs() < 0.01);
    }

    #[test]
    fn a_pill_stands_on_the_first_side_with_room() {
        let field = Rect::from_min_size(Pos2::ZERO, vec2(400.0, 300.0));
        let line = Rect::from_center_size(pos2(200.0, 150.0), vec2(20.0, 10.0));
        let size = vec2(80.0, 26.0);
        let right = pill_place(size, line, field, &[]).unwrap();
        assert!(right.left() > line.right());
        let left = pill_place(size, line, field, &[right]).unwrap();
        assert!(left.right() < line.left());
        assert_eq!(pill_place(size, line, field, &[field]), None);
        let edge = Rect::from_center_size(pos2(390.0, 150.0), vec2(20.0, 10.0));
        assert!(pill_place(size, edge, field, &[]).unwrap().right() < edge.left());
    }
}
