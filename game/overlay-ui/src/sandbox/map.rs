//! What the sandbox draws over the map itself while the game is edited: where a placement will put
//! its units, the box an erase is drawn with, and the line above the console saying what the tool
//! in use does with the map.

use egui::{
    Align2, Area, Color32, Context, Frame, Id, Margin, Order, Pos2, Rect, Sense, Shape, Stroke,
    StrokeKind, Ui, Vec2, pos2, vec2,
};

use super::{Palette, SandboxCommand, SandboxView, Tool, spawn_positions};
use crate::colors::BLUE80;
use crate::kit::text::{self, BodyWeight};
use crate::kit::{theme, tiers};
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

/// How far above the console the tool's line stands.
const HINT_GAP: f32 = 12.0;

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
/// what a press will do. A placement stays picked after a click, so one unit can be placed again
/// and again; a right click or `Esc` lets go of it.
pub(super) fn armed_layer(
    ctx: &Context,
    tool: Tool,
    view: &SandboxView,
    palette: &Palette,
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
                    if response.secondary_clicked() {
                        outcome.disarm = true;
                        return;
                    }
                    if response.clicked()
                        && let Some(at) = response.interact_pointer_pos()
                    {
                        outcome.commands.push(SandboxCommand::Spawn {
                            unit_id,
                            owner: palette.owner(view),
                            count: palette.count(),
                            at,
                        });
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
        icon.paint(
            painter,
            texture,
            Rect::from_center_size(at, GHOST_ICON),
            super::COMMAND_ICON_TINT,
        );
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
    painter.galley(pill.min + vec2(8.0, 3.0), galley, spec.color);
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
    painter.galley(
        tag.center() - galley.size() * 0.5,
        galley,
        theme::TEXT_NEGATIVE,
    );
}

/// The text of the line above the console for `tool`.
pub(super) fn tool_hint_text(tool: Tool, palette: &Palette, view: &SandboxView) -> String {
    match tool {
        Tool::Select => super::groups::tool_hint_text(view).unwrap_or_else(|| {
            tr!(
                "sandbox.hintSelect",
                "Select any player's units and right-click to order them · Delete erases them"
            )
        }),
        Tool::Units => match palette.unit.and_then(|unit| view.unit(unit)) {
            Some(unit) => tr!(
                "sandbox.hintPlace",
                "Click to place {{name}} · Right-click or Esc to stop",
                name = unit.name
            ),
            None => tr!(
                "sandbox.hintPickUnit",
                "Pick a unit in the palette to place it"
            ),
        },
        Tool::Erase => tr!(
            "sandbox.hintErase",
            "Click a unit or drag a box to erase · Esc for Select"
        ),
        Tool::Goals => tr!(
            "sandbox.hintGoals",
            "Select another player's units to count them in a Kill goal · Esc for Select"
        ),
        Tool::Areas => tr!("sandbox.hintAreas", "Drag to draw an area · Esc for Select"),
        Tool::Reference => match view.scenario_draft.as_ref() {
            Some(draft) if draft.recording => tr!(
                "sandbox.hintRecording",
                "Play your side as the scenario should be played"
            ),
            Some(draft) if draft.reference_frames.is_some() => tr!(
                "sandbox.hintReference",
                "Scrub the run, then add moments where coaching helps"
            ),
            _ => tr!(
                "sandbox.hintReferenceEmpty",
                "Record a reference run to add moments"
            ),
        },
    }
}

/// The quiet line above the console saying what the tool in use does with the map, and the keys
/// that act in it.
pub(super) fn tool_hint(
    ctx: &Context,
    tool: Tool,
    palette: &Palette,
    view: &SandboxView,
    keys: &[(Vec<&'static str>, String)],
) {
    let screen = ctx.viewport_rect();
    let bottom = console_top(ctx, screen) - HINT_GAP;
    let label = tool_hint_text(tool, palette, view);
    Area::new(Id::new("sb_sandbox_tool_hint"))
        .order(Order::Middle)
        .interactable(false)
        .constrain(false)
        .pivot(Align2::CENTER_BOTTOM)
        .fixed_pos(pos2(screen.center().x, bottom))
        .show(ctx, |ui| {
            ui.style_mut().wrap_mode = Some(egui::TextWrapMode::Extend);
            Frame::NONE
                .fill(Color32::from_black_alpha(150))
                .corner_radius(theme::radius(theme::RADIUS_CHIP))
                .inner_margin(Margin::symmetric(10, 4))
                .show(ui, |ui| {
                    super::row(ui, 20.0, |ui| {
                        ui.spacing_mut().item_spacing = vec2(6.0, 0.0);
                        let spec =
                            text::body(12.5, BodyWeight::Regular).with_color(theme::TEXT_SECONDARY);
                        ui.label(spec.job(&label));
                        for (caps, name) in keys {
                            ui.add_space(8.0);
                            for cap in caps {
                                crate::kit::widgets::kbd(ui, cap);
                            }
                            ui.label(spec.job(name));
                        }
                    });
                });
        });
}
