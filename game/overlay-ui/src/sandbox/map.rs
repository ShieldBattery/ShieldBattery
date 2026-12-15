//! What the sandbox draws over the map itself: where an armed placement will put its units, the box
//! an armed removal is drawn with, the card naming the keys either takes, and the notice that the
//! player has nothing left.

use egui::{
    Align2, Area, Color32, Context, Frame, Id, Margin, Order, Pos2, Rect, Sense, Shape, Stroke,
    StrokeKind, Ui, Vec2, pos2, vec2,
};

use super::{Armed, SandboxCommand, SandboxView, SpawnForm, time_text};
use crate::kit::text::{self, BodyWeight};
use crate::kit::widgets::{self, ButtonPlate};
use crate::kit::{theme, tiers};
use crate::tr;

/// What the layer over the map did this frame.
#[derive(Default)]
pub(super) struct ArmedOutcome {
    pub(super) commands: Vec<SandboxCommand>,
    /// The part of the screen the layer takes presses on.
    pub(super) hit_rect: Option<Rect>,
    /// Whether the player let go of what was armed.
    pub(super) disarm: bool,
}

/// How far a placement's circle reaches from its middle on a 1080-point-tall screen.
const GHOST_RADIUS: f32 = 70.0;

/// The size a placement's unit icon is drawn at over the map.
const GHOST_ICON: Vec2 = vec2(45.0, 42.5);

/// How far above the console the card naming the keys stands.
const KEYS_GAP: f32 = 14.0;

/// A press that moves less than this far is a click rather than a box.
const BOX_MIN: f32 = 4.0;

/// The box a click with an armed removal stands for, around the point clicked.
const CLICK_BOX: f32 = 16.0;

/// Where the console's top is, as the host has said or as it usually is.
fn console_top(ctx: &Context, screen: Rect) -> f32 {
    tiers::console_top(ctx).unwrap_or(screen.bottom() - screen.height() * 0.26)
}

/// Takes presses on the map above the console while a placement or removal is armed, and draws what
/// it will do.
pub(super) fn armed_layer(
    ctx: &Context,
    armed: Armed,
    view: &SandboxView,
    form: &SpawnForm,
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
            if response.secondary_clicked() {
                outcome.disarm = true;
                return;
            }
            match armed {
                Armed::Place => {
                    let Some(unit_id) = form.unit else {
                        outcome.disarm = true;
                        return;
                    };
                    if response.clicked()
                        && let Some(at) = response.interact_pointer_pos()
                    {
                        outcome.commands.push(SandboxCommand::Spawn {
                            unit_id,
                            owner: form.owner(),
                            count: form.count(),
                            at,
                        });
                        outcome.disarm = !ui.input(|input| input.modifiers.shift);
                    }
                    if let Some(pointer) = ctx.pointer_hover_pos().filter(|at| field.contains(*at))
                    {
                        paint_ghost(ui, view, form, unit_id, pointer, screen);
                    }
                }
                Armed::Remove => {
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
                                outcome.commands.push(SandboxCommand::RemoveIn(rect));
                            }
                        } else {
                            paint_removal_box(ui, view, rect);
                        }
                    } else if response.clicked()
                        && let Some(at) = response.interact_pointer_pos()
                    {
                        outcome
                            .commands
                            .push(SandboxCommand::RemoveIn(Rect::from_center_size(
                                at,
                                Vec2::splat(CLICK_BOX),
                            )));
                    }
                }
            }
        });
    if !outcome.disarm {
        keys_card(ctx, armed, screen);
    }
    outcome
}

/// Draws where a placement at `at` puts its units: a dashed circle in the owner's color, the unit's
/// icon in it and how many it makes.
fn paint_ghost(
    ui: &Ui,
    view: &SandboxView,
    form: &SpawnForm,
    unit_id: u16,
    at: Pos2,
    screen: Rect,
) {
    let color = form.owner().color();
    let radius = GHOST_RADIUS * screen.height() / crate::kit::pixels::REFERENCE_HEIGHT;
    let painter = ui.painter();
    painter.circle(
        at,
        radius,
        theme::alpha(color, 0.14),
        Stroke::new(4.0, Color32::from_black_alpha(115)),
    );
    let points: Vec<Pos2> = (0..=96)
        .map(|step| {
            let angle = step as f32 / 96.0 * std::f32::consts::TAU;
            at + vec2(angle.cos(), angle.sin()) * radius
        })
        .collect();
    painter.extend(Shape::dashed_line(
        &points,
        Stroke::new(2.0, color),
        8.0,
        6.0,
    ));
    if let Some(icon) = view.unit(unit_id).and_then(|unit| unit.icon)
        && let Some(texture) = icon.texture
    {
        icon.paint(
            painter,
            texture,
            Rect::from_center_size(at, GHOST_ICON),
            super::COMMAND_ICON_TINT,
        );
    }
    let count = text::numeral_strong(24.0);
    let label = format!("×{}", form.count());
    let origin = at + vec2(GHOST_ICON.x * 0.5 + 5.0, -30.0);
    let shadow = count.galley(ui, &label);
    painter.galley_with_override_text_color(
        origin + vec2(0.0, 1.0),
        shadow,
        Color32::from_black_alpha(230),
    );
    let galley = count.galley(ui, &label);
    painter.galley_with_override_text_color(origin, galley, color);
}

/// Draws the box an armed removal is being dragged out as, with how many units it holds over it.
fn paint_removal_box(ui: &Ui, view: &SandboxView, rect: Rect) {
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
    let label = crate::tr_plural!(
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

/// The card over the console naming the keys an armed placement or removal takes.
fn keys_card(ctx: &Context, armed: Armed, screen: Rect) {
    let bottom = console_top(ctx, screen) - KEYS_GAP;
    Area::new(Id::new("sb_sandbox_keys"))
        .order(Order::Middle)
        .interactable(false)
        .constrain(false)
        .pivot(Align2::CENTER_BOTTOM)
        .fixed_pos(pos2(screen.center().x, bottom))
        .show(ctx, |ui| {
            ui.style_mut().wrap_mode = Some(egui::TextWrapMode::Extend);
            let corner_radius = theme::radius(theme::RADIUS_PANEL);
            let background = ui.painter().add(Shape::Noop);
            let inner = Frame::NONE
                .inner_margin(Margin::symmetric(10, 8))
                .show(ui, |ui| {
                    super::row(ui, 22.0, |ui| {
                        ui.spacing_mut().item_spacing.x = 6.0;
                        let words = |ui: &mut Ui, text: &str| {
                            ui.label(
                                text::body(12.5, BodyWeight::Regular)
                                    .with_color(theme::TEXT_SECONDARY)
                                    .job(text),
                            );
                        };
                        let dot = |ui: &mut Ui| {
                            ui.label(
                                text::body(12.5, BodyWeight::Regular)
                                    .with_color(theme::TEXT_DIM)
                                    .job("·"),
                            );
                        };
                        let click = tr!("sandbox.keyClick", "Click");
                        match armed {
                            Armed::Place => {
                                widgets::kbd(ui, &click);
                                words(ui, &tr!("sandbox.keysPlace", "place"));
                                dot(ui);
                                widgets::kbd(ui, &tr!("sandbox.keyShift", "Shift"));
                                words(ui, "+");
                                widgets::kbd(ui, &click);
                                words(ui, &tr!("sandbox.keysKeepPlacing", "keep placing"));
                            }
                            Armed::Remove => {
                                widgets::kbd(ui, &tr!("sandbox.keyDrag", "Drag"));
                                words(ui, &tr!("sandbox.keysRemove", "over units to remove them"));
                            }
                        }
                        dot(ui);
                        widgets::kbd(ui, "Esc");
                        words(ui, &tr!("sandbox.keysCancel", "cancel"));
                    });
                });
            let rect = inner.response.rect;
            ui.painter().set(
                background,
                Shape::Vec(vec![
                    tiers::gradient_round_rect(
                        rect,
                        corner_radius,
                        [theme::TIER1_FILL_TOP, theme::TIER1_FILL_BOTTOM],
                    ),
                    Shape::rect_stroke(
                        rect,
                        corner_radius,
                        Stroke::new(theme::HAIRLINE, theme::TIER1_STROKE),
                        StrokeKind::Inside,
                    ),
                ]),
            );
        });
}

/// How wide the notice that the player has nothing left is.
const NOTICE_WIDTH: f32 = 420.0;

/// Where the notice's middle is on a 1080-point-tall screen: above the middle, clear of where the
/// player's base usually is on screen.
const NOTICE_CENTER_Y: f32 = 380.0;

/// The notice that the local player has nothing left on the map, which ends nothing: it offers the
/// ways back. Returns where it is.
pub(super) fn nothing_left(
    ctx: &Context,
    view: &SandboxView,
    asked: &mut Vec<SandboxCommand>,
) -> Option<Rect> {
    let screen = ctx.viewport_rect();
    let center = pos2(
        screen.center().x,
        screen.top() + NOTICE_CENTER_Y * screen.height() / crate::kit::pixels::REFERENCE_HEIGHT,
    );
    let response = Area::new(Id::new("sb_sandbox_nothing_left"))
        .order(Order::Middle)
        .constrain(false)
        .pivot(Align2::CENTER_CENTER)
        .fixed_pos(center)
        .show(ctx, |ui| {
            let corner_radius = theme::radius(theme::RADIUS_PANEL);
            let background = ui.painter().add(Shape::Noop);
            let inner = Frame::NONE
                .inner_margin(Margin {
                    left: 20,
                    right: 20,
                    top: 18,
                    bottom: 20,
                })
                .show(ui, |ui| {
                    ui.set_width(NOTICE_WIDTH - 40.0);
                    ui.spacing_mut().item_spacing.y = 0.0;
                    tiers::glowing_text(
                        ui,
                        &text::headline(22.0),
                        &tr!("sandbox.nothingLeftTitle", "Nothing left"),
                        theme::alpha(theme::ACCENT, 0.35),
                    );
                    ui.add_space(8.0);
                    ui.label(
                        text::body(14.0, BodyWeight::Regular)
                            .with_color(theme::TEXT_SECONDARY)
                            .job_wrapped(
                                &tr!(
                                    "sandbox.nothingLeftBody",
                                    "All your units and buildings are gone.\nThe game keeps \
                                     running."
                                ),
                                NOTICE_WIDTH - 40.0,
                            ),
                    );
                    if view.state_unavailable.is_none() {
                        ui.add_space(18.0);
                        notice_buttons(ui, view, asked);
                    }
                });
            let rect = inner.response.rect;
            ui.painter()
                .set(background, tiers::tier1_chrome(rect, corner_radius));
            rect
        });
    Some(response.inner)
}

/// The notice's ways back: to the saved state where there is one, and to the start.
fn notice_buttons(ui: &mut Ui, view: &SandboxView, asked: &mut Vec<SandboxCommand>) {
    let spec = text::button_label(13.0).with_letter_spacing(1.8);
    let gap = 12.0;
    let buttons = 1 + usize::from(view.saved_seconds.is_some());
    let width = (ui.available_width() - gap * (buttons - 1) as f32) / buttons as f32;
    let size = vec2(width, 42.0);
    ui.horizontal(|ui| {
        ui.spacing_mut().item_spacing.x = gap;
        if let Some(seconds) = view.saved_seconds {
            let label = tr!(
                "sandbox.loadTime",
                "Load {{time}}",
                time = time_text(seconds)
            );
            if widgets::plate_button(ui, &spec, &label, size, ButtonPlate::standard()).clicked() {
                asked.push(SandboxCommand::Load);
            }
        }
        let label = tr!("sandbox.resetToStart", "Reset to start");
        if widgets::plate_button(ui, &spec, &label, size, ButtonPlate::primary()).clicked() {
            asked.push(SandboxCommand::Reset);
        }
    });
}
