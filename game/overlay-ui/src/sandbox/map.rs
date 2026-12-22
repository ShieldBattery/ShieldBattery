//! What the sandbox draws over the map itself while the game is edited: where a placement will put
//! its units, the box an erase is drawn with, and the label beside the pointer naming a gesture
//! the tool in use takes that nothing on screen shows.

use egui::{
    Area, Color32, Context, Event, Id, LayerId, Order, PointerButton, Pos2, Rect, Sense, Shape,
    Stroke, StrokeKind, Ui, Vec2, pos2, vec2,
};

use super::{Palette, SandboxCommand, SandboxView, Tool, spawn_positions};
use crate::colors::BLUE80;
use crate::kit::text::{self, BodyWeight};
use crate::kit::{theme, tiers};
use crate::observer::{owner_tint, paint_icon_glow};
use crate::{tr, tr_plural};

/// What the layer over the map did this frame.
#[derive(Default)]
pub(super) struct ArmedOutcome {
    pub(super) commands: Vec<SandboxCommand>,
    /// The part of the screen the layer takes presses on.
    pub(super) hit_rect: Option<Rect>,
    /// Whether the player let go of the unit being placed.
    pub(super) disarm: bool,
}

/// A press that moves less than this far is a click rather than a box.
const BOX_MIN: f32 = 4.0;

/// The box a click with Erase stands for, around the point clicked.
const CLICK_BOX: f32 = 16.0;

/// The size a placement's unit icon is drawn at over the map.
const GHOST_ICON: Vec2 = vec2(30.0, 28.0);

/// Where the console's top is, as the host has said or as it usually is.
pub(super) fn console_top(ctx: &Context, screen: Rect) -> f32 {
    tiers::console_top(ctx).unwrap_or(screen.bottom() - screen.height() * 0.26)
}

/// Takes presses on the map above the console while units are being placed or erased, and draws
/// what a press will do. A placement stays picked after a press, so one unit can be placed again
/// and again; a right press or `Esc` lets go of it, and the wheel steps how many a press places.
pub(super) fn armed_layer(
    ctx: &Context,
    tool: Tool,
    view: &SandboxView,
    palette: &mut Palette,
    drag_origin: &mut Option<Pos2>,
) -> ArmedOutcome {
    let screen = ctx.viewport_rect();
    let field = Rect::from_min_max(screen.min, pos2(screen.right(), console_top(ctx, screen)));
    let mut outcome = ArmedOutcome {
        hit_rect: Some(field),
        ..ArmedOutcome::default()
    };
    Area::new(Id::new("sb_sandbox_field"))
        .order(Order::Background)
        .constrain(false)
        .fixed_pos(field.min)
        .show(ctx, |ui| {
            let response = ui.allocate_rect(field, Sense::click_and_drag());
            match tool {
                Tool::Units => {
                    let Some(unit_id) = palette.unit else {
                        return;
                    };
                    if response.hovered() {
                        palette.step_count_with_wheel(ctx);
                    }
                    for (button, at) in presses_on(ctx, response.layer_id) {
                        match button {
                            PointerButton::Primary => {
                                outcome.commands.push(SandboxCommand::Spawn {
                                    unit_id,
                                    owner: palette.owner(view),
                                    count: palette.count(),
                                    at,
                                });
                            }
                            PointerButton::Secondary => {
                                outcome.disarm = true;
                                return;
                            }
                            _ => (),
                        }
                    }
                    // Not drawn while the pointer is over a panel standing on the map.
                    if response.hovered()
                        && let Some(pointer) = ctx.pointer_hover_pos()
                    {
                        paint_ghost(ui, view, palette, unit_id, pointer);
                    }
                }
                Tool::Erase => {
                    // Kept from the press itself: the input forgets where a press started as soon
                    // as the button comes up, which is the frame the box is wanted.
                    if response.drag_started() {
                        *drag_origin = ctx.input(|input| input.pointer.press_origin());
                    }
                    let current = response.interact_pointer_pos();
                    if let (Some(origin), Some(current)) = (*drag_origin, current)
                        && (response.dragged() || response.drag_stopped())
                    {
                        let rect = Rect::from_two_pos(origin, current).intersect(field);
                        if response.drag_stopped() {
                            *drag_origin = None;
                            if rect.width().max(rect.height()) >= BOX_MIN {
                                outcome
                                    .commands
                                    .push(SandboxCommand::RemoveIn { rect, boxed: true });
                            }
                        } else {
                            paint_erase_box(ui, view, rect);
                        }
                    } else if response.clicked()
                        && let Some(at) = response.interact_pointer_pos()
                    {
                        outcome.commands.push(SandboxCommand::RemoveIn {
                            rect: Rect::from_center_size(at, Vec2::splat(CLICK_BOX)),
                            boxed: false,
                        });
                    }
                }
                Tool::Select | Tool::Goals | Tool::Areas | Tool::Reference => {}
            }
        });
    outcome
}

/// The buttons pressed over `layer` this frame, and where, in the order they were.
///
/// A placement acts on the press rather than on a click, which is a press and a release close
/// together: placing one unit after another quickly, the pointer is on its way to the next spot
/// before the button is up.
fn presses_on(ctx: &Context, layer: LayerId) -> Vec<(PointerButton, Pos2)> {
    let pressed: Vec<(PointerButton, Pos2)> = ctx.input(|input| {
        input
            .events
            .iter()
            .filter_map(|event| match event {
                Event::PointerButton {
                    pos,
                    button,
                    pressed: true,
                    ..
                } => Some((*button, *pos)),
                _ => None,
            })
            .collect()
    });
    pressed
        .into_iter()
        .filter(|&(_, at)| ctx.layer_id_at(at) == Some(layer))
        .collect()
}

/// Draws where a placement at `at` puts its units: each one's box where the game will make it,
/// filled in the owner's color and outlined in the blue the sandbox marks what it authors with, and
/// a label naming what is placed.
fn paint_ghost(ui: &Ui, view: &SandboxView, palette: &Palette, unit_id: u16, at: Pos2) {
    let Some(unit) = view.unit(unit_id) else {
        return;
    };
    let owner = palette.owner(view);
    let color = view.player_color(owner);
    let count = palette.count();
    // Placed around the middle of a map far larger than any, so that no box is moved to stay on
    // the map and the offsets are the grid's own.
    const MIDDLE: i32 = 1 << 20;
    let positions = spawn_positions(
        (MIDDLE, MIDDLE),
        u32::from(count),
        unit.footprint,
        unit.is_building,
        (1 << 21, 1 << 21),
    );
    let scale = view.points_per_pixel;
    let size = vec2(
        f32::from(unit.footprint.0.max(8)),
        f32::from(unit.footprint.1.max(8)),
    ) * scale;
    let painter = ui.painter();
    let mut bounds = Rect::NOTHING;
    for (x, y) in positions {
        let center = at + vec2((x - MIDDLE) as f32, (y - MIDDLE) as f32) * scale;
        let rect = Rect::from_center_size(center, size);
        bounds = bounds.union(rect);
        painter.rect_filled(rect, theme::radius(2), theme::alpha(color, 0.28));
        painter.add(Shape::rect_stroke(
            rect,
            theme::radius(2),
            Stroke::new(1.5, BLUE80),
            StrokeKind::Outside,
        ));
    }
    if let Some(icon) = unit.icon
        && let Some(texture) = icon.texture
        && count == 1
    {
        let rect = Rect::from_center_size(at, GHOST_ICON);
        paint_icon_glow(painter, rect, 1.0);
        icon.paint(painter, texture, rect, owner_tint(color));
    }
    let label = tr!(
        "sandbox.ghostLabel",
        "×{{count}} {{name}} · {{owner}}",
        count = count,
        name = unit.name,
        owner = view.player_name(owner)
    );
    let spec = text::body(13.0, BodyWeight::Semibold);
    let galley = spec.galley(ui, &label);
    let pill = Rect::from_min_size(
        pos2(
            bounds.center().x - galley.size().x * 0.5 - 8.0,
            bounds.bottom() + 8.0,
        ),
        galley.size() + vec2(16.0, 6.0),
    );
    let corner_radius = theme::radius(theme::RADIUS_CHIP);
    painter.rect_filled(pill, corner_radius, theme::alpha(theme::TIER0_FILL, 0.92));
    painter.add(Shape::rect_stroke(
        pill,
        corner_radius,
        Stroke::new(theme::HAIRLINE, theme::alpha(BLUE80, 0.6)),
        StrokeKind::Inside,
    ));
    text::paint(painter, pill.min + vec2(8.0, 3.0), galley);
}

/// Draws the box an erase is being dragged out as, with how many units it holds over it.
fn paint_erase_box(ui: &Ui, view: &SandboxView, rect: Rect) {
    let painter = ui.painter();
    painter.rect_filled(rect, 0.0, theme::alpha(theme::TEXT_NEGATIVE, 0.12));
    painter.add(Shape::rect_stroke(
        rect,
        0.0,
        Stroke::new(theme::HAIRLINE, theme::TEXT_NEGATIVE),
        StrokeKind::Inside,
    ));
    let count = view
        .unit_points
        .iter()
        .filter(|point| rect.contains(**point))
        .count();
    let label = tr_plural!(
        "sandbox.removeCount",
        count as u64,
        one = "{{count}} unit",
        other = "{{count}} units"
    );
    let spec = text::column_label().with_color(theme::TEXT_NEGATIVE);
    let galley = spec.galley(ui, &label);
    let tag = Rect::from_min_size(
        pos2(rect.left(), rect.top() - 6.0 - 20.0),
        vec2(galley.size().x + 12.0, 20.0),
    );
    let corner_radius = theme::radius(theme::RADIUS_CHIP);
    painter.rect_filled(tag, corner_radius, theme::TIER0_FILL);
    painter.add(Shape::rect_stroke(
        tag,
        corner_radius,
        Stroke::new(theme::HAIRLINE, theme::alpha(theme::TEXT_NEGATIVE, 0.6)),
        StrokeKind::Inside,
    ));
    text::paint(painter, tag.center() - galley.size() * 0.5, galley);
}

/// What the pointer's label says over the map while `tool` is in use in Edit, where the tool
/// takes a gesture nothing on screen shows: a box an erase drags, an area drawn, the units of a
/// side whose group is open, and the marks of a moment placed by clicking.
pub(super) fn cursor_hint(
    tool: Tool,
    view: &SandboxView,
    reference: &super::reference::ReferenceUi,
    groups: &super::groups::GroupsUi,
) -> Option<String> {
    match tool {
        Tool::Select => super::groups::cursor_hint(groups, view),
        Tool::Erase => Some(tr!("sandbox.cursorErase", "Drag a box to erase many")),
        Tool::Areas => Some(tr!("sandbox.cursorAreas", "Drag to draw an area")),
        Tool::Reference => reference.cursor_hint(),
        Tool::Units | Tool::Goals => None,
    }
}

/// How far from the pointer its label stands.
const CURSOR_LABEL_OFFSET: Vec2 = vec2(18.0, 20.0);

/// A short label beside the pointer while it is over the map, saying what a gesture there does.
/// Not drawn while the pointer is over one of `panels`, or over the console. It takes no input.
pub(super) fn cursor_label(ctx: &Context, label: &str, panels: &[Rect]) {
    let screen = ctx.viewport_rect();
    let field = Rect::from_min_max(screen.min, pos2(screen.right(), console_top(ctx, screen)));
    let Some(pointer) = ctx.pointer_hover_pos() else {
        return;
    };
    if !field.contains(pointer) || panels.iter().any(|x| x.contains(pointer)) {
        return;
    }
    let spec = text::body(12.5, BodyWeight::Medium).with_color(theme::TEXT_PRIMARY);
    let galley = spec.layout(ctx, spec.job(label));
    let size = galley.size() + vec2(16.0, 8.0);
    // Kept on the screen: one near the right or bottom edge stands on the pointer's other side.
    let mut at = pointer + CURSOR_LABEL_OFFSET;
    if at.x + size.x > screen.right() - 4.0 {
        at.x = pointer.x - CURSOR_LABEL_OFFSET.x - size.x;
    }
    if at.y + size.y > field.bottom() - 4.0 {
        at.y = pointer.y - CURSOR_LABEL_OFFSET.y - size.y;
    }
    let rect = Rect::from_min_size(at, size);
    let painter = ctx.layer_painter(LayerId::new(
        Order::Foreground,
        Id::new("sb_sandbox_cursor_label"),
    ));
    let corner_radius = theme::radius(theme::RADIUS_CHIP);
    painter.rect_filled(rect, corner_radius, Color32::from_black_alpha(190));
    painter.add(Shape::rect_stroke(
        rect,
        corner_radius,
        Stroke::new(theme::HAIRLINE, theme::alpha(BLUE80, 0.45)),
        StrokeKind::Inside,
    ));
    text::paint(&painter, rect.min + vec2(8.0, 4.0), galley);
}
