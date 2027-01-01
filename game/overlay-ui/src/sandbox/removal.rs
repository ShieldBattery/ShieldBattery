//! The remover: with it in hand a click takes the unit under the pointer off the map, and a box
//! drawn over the map everything it touches. What will go is marked before it does.

use egui::{
    Color32, Context, Event, PointerButton, Pos2, Rect, Shape, Stroke, StrokeKind, Ui, pos2,
};

use super::controls::map_label;
use super::map::{ArmedOutcome, map_layer};
use super::{MapUnitView, SandboxCommand, SandboxView};
use crate::kit::theme;
use crate::{tr, tr_plural};

/// How far a press has to move for it to draw a box, in points.
const BOX_MIN: f32 = 5.0;

/// The marks of what will be removed.
const MARK_EDGE: Color32 = Color32::from_rgb(255, 107, 107);
const MARK_FILL: Color32 = Color32::from_rgb(242, 60, 60);

/// The remover's own state: where the box being drawn was started, on the map, so that it stays
/// there while the screen scrolls under the pointer.
#[derive(Default)]
pub(super) struct RemovalUi {
    from: Option<(i32, i32)>,
}

impl RemovalUi {
    /// Gives up the box being drawn.
    pub(super) fn cancel(&mut self) {
        self.from = None;
    }
}

/// Takes presses on the map while the remover is in hand, and marks what they will remove.
pub(super) fn removing_layer(
    ctx: &Context,
    view: &SandboxView,
    state: &mut RemovalUi,
) -> ArmedOutcome {
    let screen = ctx.viewport_rect();
    let mut commands = Vec::new();
    let mut disarm = false;
    let hit_rect = map_layer(ctx, |ui, response| {
        let events = ctx.input(|input| input.events.clone());
        for event in events {
            let Event::PointerButton {
                pos,
                button,
                pressed,
                ..
            } = event
            else {
                continue;
            };
            let on_map = ctx.layer_id_at(pos) == Some(response.layer_id);
            match (button, pressed) {
                (PointerButton::Primary, true) if on_map => {
                    state.from = Some(view.map_window.to_map(screen, pos));
                }
                (PointerButton::Primary, false) => {
                    if let Some(from) = state.from.take() {
                        let units = hit(view, screen, from, pos).into_iter();
                        commands.extend(units.map(|unit| SandboxCommand::Remove(unit.id)));
                    }
                }
                (PointerButton::Secondary, true) if on_map => {
                    disarm = true;
                    return;
                }
                _ => (),
            }
        }
        if (response.hovered() || state.from.is_some())
            && let Some(pointer) = ctx.pointer_latest_pos()
        {
            paint(ui, view, screen, state.from, pointer);
        }
    });
    if disarm {
        state.cancel();
    }
    ArmedOutcome {
        commands,
        hit_rect,
        disarm,
    }
}

/// The box drawn on `screen` from the map pixel `from` to the point `to`, or `None` for one too
/// small to be more than a click.
fn drawn_box(view: &SandboxView, screen: Rect, from: (i32, i32), to: Pos2) -> Option<Rect> {
    let from = view.map_window.to_screen(screen, from);
    (from.distance(to) >= BOX_MIN).then(|| Rect::from_two_pos(from, to))
}

/// Where `unit` is on `screen`.
fn on_screen(view: &SandboxView, screen: Rect, unit: &MapUnitView) -> Rect {
    let [left, top, right, bottom] = unit.area;
    Rect::from_min_max(
        view.map_window.to_screen(screen, (left, top)),
        view.map_window.to_screen(screen, (right, bottom)),
    )
}

/// What a press at the map pixel `from`, let go of at the point `to`, removes: the smallest unit
/// under a click, and everything a box touches. A box takes minerals and geysers only when it
/// touches nothing else, since they are what stands around in the way of clearing a base.
fn hit(view: &SandboxView, screen: Rect, from: (i32, i32), to: Pos2) -> Vec<&MapUnitView> {
    let Some(area) = drawn_box(view, screen, from, to) else {
        return under(view, screen, to).into_iter().collect();
    };
    let touched = |unit: &&MapUnitView| on_screen(view, screen, unit).intersects(area);
    let units: Vec<&MapUnitView> = view.units_on_map.iter().filter(touched).collect();
    let others: Vec<&MapUnitView> = units.iter().copied().filter(|x| !x.is_resource).collect();
    if others.is_empty() { units } else { others }
}

/// The smallest unit under the point `at`: the one that would be hidden by picking another.
fn under(view: &SandboxView, screen: Rect, at: Pos2) -> Option<&MapUnitView> {
    let size = |unit: &MapUnitView| {
        let [left, top, right, bottom] = unit.area;
        i64::from(right - left) * i64::from(bottom - top)
    };
    view.units_on_map
        .iter()
        .filter(|unit| on_screen(view, screen, unit).contains(at))
        .min_by_key(|unit| size(unit))
}

fn paint(ui: &Ui, view: &SandboxView, screen: Rect, from: Option<(i32, i32)>, pointer: Pos2) {
    let painter = ui.painter();
    let from = from.unwrap_or_else(|| view.map_window.to_map(screen, pointer));
    let units = hit(view, screen, from, pointer);
    for unit in &units {
        let rect = on_screen(view, screen, unit);
        painter.rect_filled(rect, theme::radius(2), theme::alpha(MARK_FILL, 0.28));
        painter.add(Shape::rect_stroke(
            rect,
            theme::radius(2),
            Stroke::new(2.0, MARK_EDGE),
            StrokeKind::Outside,
        ));
    }
    let mut below = pointer + egui::vec2(0.0, 26.0);
    if let Some(area) = drawn_box(view, screen, from, pointer) {
        for (width, color) in [(4.0, Color32::from_black_alpha(153)), (2.0, Color32::WHITE)] {
            painter.add(Shape::rect_stroke(
                area,
                0.0,
                Stroke::new(width, color),
                StrokeKind::Middle,
            ));
        }
        below = pos2(area.center().x, area.bottom() + 11.0);
    }
    let title = match units.len() {
        0 => tr!("sandbox.remove", "Remove"),
        count => tr_plural!(
            "sandbox.removeCount",
            count as u64,
            one = "Remove {{count}}",
            other = "Remove {{count}}"
        ),
    };
    let note = tr!("sandbox.removeStop", "right click to stop");
    map_label(ui, below, None, &title, Some(&note));
}
