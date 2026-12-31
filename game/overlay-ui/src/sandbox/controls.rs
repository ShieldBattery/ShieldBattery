//! What the sandbox's bar and panels are built of: chips, checkboxes, sliders, and the panels'
//! frame and scrolled body.

use egui::{
    Color32, Context, Frame, Id, Margin, Pos2, Rect, Response, ScrollArea, Sense, Shape, Stroke,
    StrokeKind, Ui, UiBuilder, Vec2, pos2, vec2,
};

use super::icons::{Icon, paint_icon};
use super::{PANEL_SHADOW, hint};
use crate::colors::{BLUE10, BLUE60, BLUE80, BLUE99, GREY_BLUE60, GREY_BLUE80};
use crate::kit::text::{self, BodyWeight};
use crate::kit::{theme, widgets};

/// The height of a row of a panel's controls.
pub(super) const ROW: f32 = 30.0;

/// The size of a chip's glyph.
const ICON_SIZE: f32 = 18.0;

/// The room before a chip's glyph and after its name, and between the things in it.
const CHIP_PAD: f32 = 11.0;
pub(super) const CHIP_GAP: f32 = 6.0;

/// How big the chevron of a control that opens a menu is, and the room it takes.
const CHEVRON_SIZE: Vec2 = vec2(10.0, 6.0);
const CHEVRON_ROOM: f32 = 16.0;

/// How a chip that takes things away is colored.
#[derive(Copy, Clone, PartialEq, Eq)]
enum Tone {
    Plain,
    /// Red whether or not it is lit.
    Danger,
    /// Plain until it is lit, which is in red.
    DangerLit,
}

/// A chip: an outline holding a glyph, a name where there is room for one, and the key that does
/// the same.
pub(super) struct ChipSpec<'a> {
    id: Id,
    icon: Option<Icon>,
    label: Option<&'a str>,
    key: Option<&'a str>,
    chevron: bool,
    enabled: bool,
    lit: bool,
    tone: Tone,
}

impl<'a> ChipSpec<'a> {
    pub(super) fn new(id: Id, icon: Icon) -> ChipSpec<'a> {
        ChipSpec {
            icon: Some(icon),
            ..ChipSpec::named(id, None)
        }
    }

    /// A chip with only a name.
    pub(super) fn text(id: Id, label: &'a str) -> ChipSpec<'a> {
        ChipSpec::named(id, Some(label))
    }

    fn named(id: Id, label: Option<&'a str>) -> ChipSpec<'a> {
        ChipSpec {
            id,
            icon: None,
            label,
            key: None,
            chevron: false,
            enabled: true,
            lit: false,
            tone: Tone::Plain,
        }
    }

    pub(super) fn label(mut self, label: Option<&'a str>) -> Self {
        self.label = label;
        self
    }

    pub(super) fn key(mut self, key: Option<&'a str>) -> Self {
        self.key = key;
        self
    }

    /// Marks the chip as one that opens a menu.
    pub(super) fn chevron(mut self) -> Self {
        self.chevron = true;
        self
    }

    pub(super) fn enabled(mut self, enabled: bool) -> Self {
        self.enabled = enabled;
        self
    }

    /// Lights the chip while what it opens is open, or what it picks up is held.
    pub(super) fn lit(mut self, lit: bool) -> Self {
        self.lit = lit;
        self
    }

    pub(super) fn danger(mut self) -> Self {
        self.tone = Tone::Danger;
        self
    }

    pub(super) fn danger_lit(mut self) -> Self {
        self.tone = Tone::DangerLit;
        self
    }

    /// How wide the chip is.
    pub(super) fn width(&self, ctx: &Context) -> f32 {
        let content = self.icon.map_or(-CHIP_GAP, |_| ICON_SIZE)
            + self.label.map_or(0.0, |label| label_width(ctx, label))
            + self.key.map_or(0.0, |key| key_width(ctx, key));
        match self.chevron {
            true => content + 2.0 * CHIP_PAD + CHEVRON_ROOM,
            false if self.label.is_none() && self.key.is_none() => theme::HIT_PANEL,
            false => content + 2.0 * CHIP_PAD,
        }
    }

    /// Draws it. A disabled chip still senses the pointer, so its card can say why.
    pub(super) fn show(self, ui: &mut Ui) -> Response {
        let width = self.width(ui.ctx());
        let sense = match self.enabled {
            true => Sense::click(),
            false => Sense::hover(),
        };
        // The allocation is made inside the scope: a scope allocates its own rect in the row, and
        // one left empty beside the chip would still take a gap of the row's spacing.
        ui.scope(|ui| {
            let (rect, _) = ui.allocate_exact_size(vec2(width, theme::HIT_PANEL), Sense::hover());
            let response = ui.interact(rect, self.id, sense);
            if ui.is_rect_visible(rect) {
                self.paint(ui, rect, &response);
            }
            response
        })
        .inner
    }

    fn paint(&self, ui: &mut Ui, rect: Rect, response: &Response) {
        if !self.enabled {
            ui.multiply_opacity(theme::DISABLED_OPACITY);
        }
        let danger = self.tone == Tone::Danger || (self.tone == Tone::DangerLit && self.lit);
        outline(ui, rect, self.lit, danger);
        if self.enabled {
            let corner_radius = theme::radius(theme::RADIUS_CHIP);
            widgets::state_overlay(ui, response, rect, corner_radius);
            widgets::focus_ring(ui, response, rect, corner_radius);
        }
        let color = if self.lit || (self.enabled && response.hovered() && !danger) {
            theme::TEXT_PRIMARY
        } else if danger {
            theme::TEXT_DANGER
        } else {
            theme::TEXT_SECONDARY
        };
        let y = rect.center().y;
        let is_glyph_alone = self.label.is_none() && self.key.is_none() && !self.chevron;
        // What follows leaves a gap before itself.
        let mut x = rect.left() + CHIP_PAD - CHIP_GAP;
        if let Some(icon) = self.icon {
            x += CHIP_GAP;
            let glyph = match is_glyph_alone {
                true => rect.center(),
                false => pos2(x + ICON_SIZE * 0.5, y),
            };
            paint_icon(ui.painter(), glyph, ICON_SIZE, icon, color);
            x += ICON_SIZE;
        }
        if let Some(label) = self.label {
            let galley = chip_label_spec().galley(ui, label);
            let at = pos2(x + CHIP_GAP, y - galley.size().y * 0.5);
            x += CHIP_GAP + galley.size().x;
            text::paint_tinted(ui.painter(), at, galley, color);
        }
        if let Some(key) = self.key {
            let size = widgets::kbd_size(ui.ctx(), key);
            let at = pos2(x + CHIP_GAP, y - size.y * 0.5);
            widgets::paint_kbd(ui, Rect::from_min_size(at, size), key);
        }
        if self.chevron {
            let center = pos2(rect.right() - CHIP_PAD - 3.0, y);
            paint_chevron(ui, center, color);
        }
    }
}

/// What naming a chip adds to its width.
fn label_width(ctx: &Context, label: &str) -> f32 {
    let spec = chip_label_spec();
    CHIP_GAP + spec.layout(ctx, spec.job(label)).size().x
}

/// What marking a chip with a key adds to its width.
pub(super) fn key_width(ctx: &Context, key: &str) -> f32 {
    CHIP_GAP + widgets::kbd_size(ctx, key).x
}

/// The style of a chip's label.
pub(super) fn chip_label_spec() -> text::TextSpec {
    text::body(12.5, BodyWeight::Medium).with_letter_spacing(0.8)
}

/// The outline of a control, filled while it is `lit`: in the kit's blue, or in red for one that
/// takes things away.
pub(super) fn outline(ui: &Ui, rect: Rect, lit: bool, danger: bool) {
    let corner_radius = theme::radius(theme::RADIUS_CHIP);
    let (fill, lit_edge, edge) = match danger {
        true => (
            Color32::from_rgb(200, 60, 60),
            theme::TEXT_DANGER,
            theme::alpha(theme::TEXT_DANGER, 0.4),
        ),
        false => (BLUE60, BLUE80, theme::CHIP_STROKE),
    };
    if lit {
        ui.painter()
            .rect_filled(rect, corner_radius, theme::alpha(fill, 0.45));
    }
    ui.painter().add(Shape::rect_stroke(
        rect,
        corner_radius,
        Stroke::new(theme::HAIRLINE, if lit { lit_edge } else { edge }),
        StrokeKind::Inside,
    ));
}

pub(super) fn paint_chevron(ui: &Ui, center: Pos2, color: Color32) {
    let chevron = Rect::from_center_size(center, CHEVRON_SIZE);
    ui.painter().add(Shape::line(
        vec![
            chevron.left_top() + vec2(0.7, 0.7),
            pos2(chevron.center().x, chevron.bottom() - 0.8),
            chevron.right_top() + vec2(-0.7, 0.7),
        ],
        Stroke::new(1.4, color),
    ));
}

/// How wide the hairline standing between two groups of controls is.
pub(super) const DIVIDER_WIDTH: f32 = 3.0;

/// A hairline standing between two groups of a row's controls.
pub(super) fn upright_divider(ui: &mut Ui) {
    let (rect, _) = ui.allocate_exact_size(vec2(DIVIDER_WIDTH, 24.0), Sense::hover());
    ui.painter().add(Shape::line_segment(
        [
            pos2(rect.center().x, rect.top()),
            pos2(rect.center().x, rect.bottom()),
        ],
        Stroke::new(theme::HAIRLINE, theme::TIER0_STROKE),
    ));
}

/// The way to close a panel, `size` across.
pub(super) fn close_button(ui: &mut Ui, id: Id, size: f32) -> Response {
    let (rect, _) = ui.allocate_exact_size(Vec2::splat(size), Sense::hover());
    let response = ui.interact(rect, id, Sense::click());
    let corner_radius = theme::radius(theme::RADIUS_CHIP);
    widgets::state_overlay(ui, &response, rect, corner_radius);
    widgets::focus_ring(ui, &response, rect, corner_radius);
    let color = match response.hovered() {
        true => theme::TEXT_PRIMARY,
        false => theme::TEXT_SECONDARY,
    };
    paint_icon(ui.painter(), rect.center(), ICON_SIZE, Icon::Close, color);
    response
}

/// A checkbox chip's room before its box, the box, the room after it and the room after the name.
const CHECK_PAD: f32 = 9.0;
const CHECK_BOX: f32 = 13.0;
const CHECK_GAP: f32 = 7.0;
const CHECK_END: f32 = 6.0;

/// The type a checkbox chip's name is set in.
fn check_spec() -> text::TextSpec {
    text::body(12.5, BodyWeight::Medium)
}

/// How wide [`check_chip`] has to be to show the whole of `label`.
pub(super) fn check_width(ctx: &Context, label: &str) -> f32 {
    let name = check_spec()
        .layout(ctx, check_spec().job(label))
        .size()
        .x
        .ceil();
    CHECK_PAD + CHECK_BOX + CHECK_GAP + name + CHECK_END
}

/// A checkbox and its name in one outline `width` wide, lit in the kit's blue while it is on. A
/// name cut short shows whole under the pointer, along with `note`.
pub(super) fn check_chip(
    ui: &mut Ui,
    id: Id,
    label: &str,
    on: bool,
    width: f32,
    note: Option<&str>,
) -> Response {
    let (rect, _) = ui.allocate_exact_size(vec2(width, ROW), Sense::hover());
    let response = ui.interact(rect, id, Sense::click());
    let corner_radius = theme::radius(theme::RADIUS_CHIP);
    if on {
        ui.painter()
            .rect_filled(rect, corner_radius, theme::alpha(BLUE60, 0.3));
    }
    ui.painter().add(Shape::rect_stroke(
        rect,
        corner_radius,
        Stroke::new(
            theme::HAIRLINE,
            if on { BLUE80 } else { theme::CHIP_STROKE },
        ),
        StrokeKind::Inside,
    ));
    widgets::state_overlay(ui, &response, rect, corner_radius);
    widgets::focus_ring(ui, &response, rect, corner_radius);
    let square = Rect::from_center_size(
        pos2(rect.left() + CHECK_PAD + CHECK_BOX * 0.5, rect.center().y),
        Vec2::splat(CHECK_BOX),
    );
    match on {
        true => {
            ui.painter().rect_filled(square, theme::radius(2), BLUE80);
            let at = |x: f32, y: f32| square.min + vec2(x, y) * CHECK_BOX;
            ui.painter().add(Shape::line(
                vec![at(0.22, 0.52), at(0.42, 0.72), at(0.78, 0.28)],
                Stroke::new(1.8, BLUE10),
            ));
        }
        false => {
            ui.painter().add(Shape::rect_stroke(
                square,
                theme::radius(2),
                Stroke::new(1.5, GREY_BLUE60),
                StrokeKind::Inside,
            ));
        }
    }
    let left = square.right() + CHECK_GAP;
    let spec = check_spec().with_color(match on {
        true => BLUE99,
        false => theme::TEXT_SECONDARY,
    });
    let galley = spec.layout(
        ui.ctx(),
        spec.job_truncated(label, rect.right() - CHECK_END - left),
    );
    if galley.elided || note.is_some() {
        hint(ui, &response, label, note, &[]);
    }
    let at = pos2(left, rect.center().y - galley.size().y * 0.5);
    text::paint(ui.painter(), at, galley);
    response
}

/// How long a slider let go of still shows where it was left, in seconds, while the game catches
/// up with it.
const SLIDER_SETTLE: f64 = 0.25;

/// Where a slider was last put, and when.
#[derive(Copy, Clone)]
struct SliderLeft {
    share: f32,
    at: f64,
}

/// A slider under its name and what it stands for, in the unit the player reads it in.
pub(super) struct SliderSpec<'a, F: Fn(f32) -> String> {
    pub(super) id: Id,
    pub(super) label: &'a str,
    /// How far along the slider is, from 0 to 1.
    pub(super) share: f32,
    /// What the slider stands for at a share.
    pub(super) value: F,
    pub(super) color: Color32,
    pub(super) width: f32,
}

impl<F: Fn(f32) -> String> SliderSpec<'_, F> {
    /// Draws it. Returns where it was put, on each frame it was moved.
    pub(super) fn show(self, ui: &mut Ui) -> Option<f32> {
        const TRACK: f32 = 6.0;
        const KNOB: Vec2 = vec2(8.0, 14.0);
        let size = vec2(self.width, theme::HIT_PANEL);
        let (rect, _) = ui.allocate_exact_size(size, Sense::hover());
        let response = ui.interact(rect, self.id, Sense::click_and_drag());
        let track = Rect::from_min_max(
            pos2(rect.left(), rect.bottom() - 9.0 - TRACK * 0.5),
            pos2(rect.right(), rect.bottom() - 9.0 + TRACK * 0.5),
        );
        let now = ui.input(|input| input.time);
        let left: Option<SliderLeft> = ui.ctx().data(|data| data.get_temp(self.id));
        let left = left.filter(|x| now - x.at < SLIDER_SETTLE);
        let mut moved = None;
        let mut share = left.map_or(self.share, |x| x.share);
        if let Some(pointer) = response.interact_pointer_pos() {
            let to = ((pointer.x - track.left()) / track.width()).clamp(0.0, 1.0);
            moved = (left.map(|x| x.share) != Some(to)).then_some(to);
            share = to;
            let left = SliderLeft { share, at: now };
            ui.ctx().data_mut(|data| data.insert_temp(self.id, left));
        }
        let corner_radius = theme::radius(3);
        let painter = ui.painter();
        painter.rect_filled(track, corner_radius, theme::alpha(GREY_BLUE80, 0.22));
        let knob_x = track.left() + KNOB.x * 0.5 + (track.width() - KNOB.x) * share;
        let filled = Rect::from_min_max(track.min, pos2(knob_x, track.bottom()));
        painter.rect_filled(filled, corner_radius, self.color);
        let knob = Rect::from_center_size(pos2(knob_x, track.center().y), KNOB);
        painter.rect_filled(knob, theme::radius(2), theme::TEXT_PRIMARY);
        widgets::focus_ring(ui, &response, rect, theme::radius(theme::RADIUS_CHIP));
        let value = text::numeral(14.0).galley(ui, &(self.value)(share));
        let y = |height: f32| rect.top() + 8.0 - height * 0.5;
        let value_left = rect.right() - value.size().x;
        let spec = text::body(12.0, BodyWeight::Medium).with_color(theme::TEXT_SECONDARY);
        let label = spec.layout(
            ui.ctx(),
            spec.job_truncated(self.label, value_left - 6.0 - rect.left()),
        );
        let at = pos2(rect.left(), y(label.size().y));
        text::paint(ui.painter(), at, label);
        let at = pos2(value_left, y(value.size().y));
        text::paint(ui.painter(), at, value);
        moved
    }
}

/// The fill, `edge` and shadow of a panel, `add` laying out what it holds. Returns where it is.
pub(super) fn docked_frame(
    ui: &mut Ui,
    pad: Vec2,
    edge: Color32,
    add: impl FnOnce(&mut Ui),
) -> Rect {
    let corner_radius = theme::radius(theme::RADIUS_PANEL);
    let frame = Frame::NONE
        .fill(theme::TIER0_FILL)
        .corner_radius(corner_radius)
        .shadow(PANEL_SHADOW)
        .inner_margin(Margin::symmetric(pad.x as i8, pad.y as i8))
        .show(ui, add);
    ui.painter().add(Shape::rect_stroke(
        frame.response.rect,
        corner_radius,
        Stroke::new(theme::HAIRLINE, edge),
        StrokeKind::Inside,
    ));
    frame.response.rect
}

/// How much of a docked panel's padding the scroll bar of its body stands in.
const BAR_ROOM: f32 = 8.0;

/// The body of a docked panel, `width` across and as tall as what `add` lays out in it up to
/// `height`, past which it scrolls, with a fade along its bottom while more of it lies below.
pub(super) fn scrolled_body(
    ui: &mut Ui,
    id: impl std::hash::Hash + std::fmt::Debug,
    width: f32,
    height: f32,
    add: impl FnOnce(&mut Ui),
) {
    // Given its place outright: an area's own space is only as tall as it was the frame before,
    // which would hold the panel at its first height, and the scroll bar stands past the body,
    // which would widen the panel as it came and went.
    let place = Rect::from_min_size(ui.cursor().min, vec2(width + BAR_ROOM, height.max(40.0)));
    let mut child = ui.new_child(UiBuilder::new().max_rect(place));
    let scroll = &mut child.spacing_mut().scroll;
    scroll.bar_width = BAR_ROOM - 3.0;
    scroll.bar_inner_margin = 3.0;
    scroll.bar_outer_margin = 0.0;
    let scrolled = ScrollArea::vertical()
        .id_salt(id)
        .max_height(place.height())
        .auto_shrink([false, true])
        .show(&mut child, |ui| {
            ui.set_width(width);
            add(ui);
        });
    let shown = child.min_rect().height();
    let below = scrolled.content_size.y - scrolled.state.offset.y - shown;
    if below > 1.0 {
        let body = Rect::from_min_size(place.min, vec2(width, shown));
        ui.painter()
            .add(more_below_fade(body, below.min(MORE_BELOW)));
    }
    ui.allocate_space(vec2(width, shown));
}

/// How tall the fade over the bottom of a panel's body is while more of it lies below.
const MORE_BELOW: f32 = 32.0;

/// A fade into the panel's fill along the bottom of `body`, `height` tall, saying more of the
/// body lies below where it scrolls to.
fn more_below_fade(body: Rect, height: f32) -> Shape {
    const ROWS: usize = 6;
    let top = body.bottom() - height;
    let mut mesh = egui::Mesh::default();
    for row in 0..=ROWS {
        let along = row as f32 / ROWS as f32;
        let y = top + height * along;
        let color = theme::TIER0_FILL.gamma_multiply(along * along * (3.0 - 2.0 * along));
        mesh.colored_vertex(pos2(body.left(), y), color);
        mesh.colored_vertex(pos2(body.right(), y), color);
    }
    for row in 0..ROWS as u32 {
        let top = row * 2;
        mesh.add_triangle(top, top + 1, top + 2);
        mesh.add_triangle(top + 1, top + 3, top + 2);
    }
    Shape::mesh(mesh)
}

/// A label standing over the map next to the pointer: what a press will do, and a quieter `note`.
/// Its top middle is at `at`.
pub(super) fn map_label(
    ui: &Ui,
    at: Pos2,
    swatch: Option<(Color32, &str)>,
    title: &str,
    note: Option<&str>,
) {
    const GAP: f32 = 10.0;
    const SWATCH: f32 = 9.0;
    const PAD: Vec2 = vec2(9.0, 4.0);
    let title_spec = text::body(13.0, BodyWeight::Semibold);
    let quiet = text::body(12.0, BodyWeight::Medium).with_color(theme::TEXT_SECONDARY);
    let title = title_spec.galley(ui, title);
    let owner = swatch.map(|(color, name)| (color, title_spec.galley(ui, name)));
    let note = note.map(|note| quiet.galley(ui, note));
    let owner_width = owner
        .as_ref()
        .map_or(0.0, |(_, name)| GAP + SWATCH + 6.0 + name.size().x);
    let note_width = note.as_ref().map_or(0.0, |note| GAP + note.size().x);
    let size = vec2(
        PAD.x * 2.0 + title.size().x + owner_width + note_width,
        PAD.y * 2.0 + title.size().y,
    );
    let screen = ui.ctx().viewport_rect();
    let left = (at.x - size.x * 0.5).clamp(screen.left(), (screen.right() - size.x).max(0.0));
    let pill = Rect::from_min_size(pos2(left, at.y), size);
    let corner_radius = theme::radius(theme::RADIUS_CHIP);
    let painter = ui.painter();
    painter.rect_filled(pill, corner_radius, theme::alpha(BLUE10, 0.92));
    painter.add(Shape::rect_stroke(
        pill,
        corner_radius,
        Stroke::new(theme::HAIRLINE, theme::alpha(BLUE80, 0.6)),
        StrokeKind::Inside,
    ));
    let y = pill.center().y;
    let mut x = pill.left() + PAD.x;
    let title_width = title.size().x;
    text::paint(painter, pos2(x, y - title.size().y * 0.5), title);
    x += title_width;
    if let Some((color, name)) = owner {
        x += GAP;
        let square = Rect::from_min_size(pos2(x, y - SWATCH * 0.5), Vec2::splat(SWATCH));
        painter.rect_filled(square, theme::radius(2), color);
        x += SWATCH + 6.0;
        let name_width = name.size().x;
        text::paint(painter, pos2(x, y - name.size().y * 0.5), name);
        x += name_width;
    }
    if let Some(note) = note {
        text::paint(painter, pos2(x + GAP, y - note.size().y * 0.5), note);
    }
}

/// A button named `label`, `width` wide and as tall as a row of controls. A name cut short shows
/// whole under the pointer, along with `note`.
pub(super) fn text_button(
    ui: &mut Ui,
    id: Id,
    spec: &text::TextSpec,
    label: &str,
    width: f32,
    note: Option<&str>,
) -> Response {
    let (rect, _) = ui.allocate_exact_size(vec2(width, ROW), Sense::hover());
    let response = ui.interact(rect, id, Sense::click());
    outline(ui, rect, false, false);
    let corner_radius = theme::radius(theme::RADIUS_CHIP);
    widgets::state_overlay(ui, &response, rect, corner_radius);
    widgets::focus_ring(ui, &response, rect, corner_radius);
    let galley = spec.layout(ui.ctx(), spec.job_truncated(label, width - theme::SPACE_SM));
    if galley.elided || note.is_some() {
        hint(ui, &response, label, note, &[]);
    }
    let color = match response.hovered() {
        true => theme::TEXT_PRIMARY,
        false => theme::TEXT_SECONDARY,
    };
    let at = rect.center() - galley.size() * 0.5;
    text::paint_tinted(ui.painter(), at, galley, color);
    response
}
