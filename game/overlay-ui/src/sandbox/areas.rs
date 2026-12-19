//! The Areas tool: rectangles of the map, drawn by dragging over it and named in the inspector,
//! which goals refer to (a unit reaching one, an enemy entering one). The areas are drawn outlined
//! and labelled over the map while the tool is in use, and while the goals that use them are made.

use egui::{
    Area, Context, Id, LayerId, Order, Pos2, Rect, Sense, Shape, Stroke, StrokeKind, Ui, pos2, vec2,
};

use super::authoring::{icon_button, unavailable};
use super::icons::Icon;
use super::inspector::{CHIP_ROW, note, section, text_field};
use super::map::console_top;
use super::{SandboxCommand, SandboxView, ScenarioEdit, hint, row};
use crate::colors::{BLUE10, BLUE80};
use crate::kit::text::{self, BodyWeight};
use crate::kit::theme;
use crate::tr;

/// The most areas a scenario can have.
pub const MAX_AREAS: usize = 16;
/// The longest an area's name can be, in characters typed.
const MAX_NAME: usize = 32;
/// The smallest a rectangle dragged out has to be across to make an area.
const MIN_SIZE: f32 = 8.0;

/// What the Areas tool keeps of its own.
#[derive(Default)]
pub(super) struct AreasUi {
    /// Where the rectangle being dragged out started.
    drag_origin: Option<Pos2>,
    /// The area whose name is being typed, and what has been typed.
    renaming: Option<(usize, String)>,
}

impl AreasUi {
    pub(super) fn reset(&mut self) {
        self.drag_origin = None;
        self.renaming = None;
    }
}

/// Takes drags over the map above the console, each one dragged far enough making an area. Returns
/// the part of the screen it takes presses on.
pub(super) fn map_layer(
    ctx: &Context,
    state: &mut AreasUi,
    view: &SandboxView,
    asked: &mut Vec<SandboxCommand>,
) -> Option<Rect> {
    let draft = view.scenario_draft.as_ref()?;
    if draft.areas.len() >= MAX_AREAS {
        return None;
    }
    let screen = ctx.viewport_rect();
    let field = Rect::from_min_max(screen.min, pos2(screen.right(), console_top(ctx, screen)));
    Area::new(Id::new("sb_sandbox_areas_field"))
        .order(Order::Background)
        .constrain(false)
        .fixed_pos(field.min)
        .show(ctx, |ui| {
            let response = ui.allocate_rect(field, Sense::drag());
            if response.drag_started() {
                state.drag_origin = ctx.input(|input| input.pointer.press_origin());
            }
            let current = response.interact_pointer_pos();
            if let (Some(origin), Some(current)) = (state.drag_origin, current) {
                let rect = Rect::from_two_pos(origin, current).intersect(field);
                if response.drag_stopped() {
                    state.drag_origin = None;
                    if rect.width().min(rect.height()) >= MIN_SIZE {
                        asked.push(SandboxCommand::EditScenario(ScenarioEdit::AddArea {
                            rect,
                            name: String::new(),
                        }));
                    }
                } else if response.dragged() {
                    paint_area(ui, rect, None, true);
                }
            }
        });
    Some(field)
}

/// Draws the scenario's areas over the map, outlined and labelled, `lit` brighter than the rest.
pub(super) fn paint(ctx: &Context, view: &SandboxView, lit: Option<usize>) {
    let Some(draft) = &view.scenario_draft else {
        return;
    };
    if draft.areas.is_empty() {
        return;
    }
    let screen = ctx.viewport_rect();
    let world = Rect::from_min_max(screen.min, pos2(screen.right(), console_top(ctx, screen)));
    let painter = ctx
        .layer_painter(LayerId::new(Order::Background, Id::new("sb_sandbox_areas")))
        .with_clip_rect(world);
    for (index, area) in draft.areas.iter().enumerate() {
        paint_area_on(
            &painter,
            ctx,
            area.rect,
            Some(&area.name),
            lit == Some(index),
        );
    }
}

fn paint_area(ui: &Ui, rect: Rect, name: Option<&str>, lit: bool) {
    paint_area_on(ui.painter(), ui.ctx(), rect, name, lit);
}

/// One area: a tinted rectangle in the blue the sandbox marks what it authors with, its name on a
/// tab at its top left corner.
fn paint_area_on(
    painter: &egui::Painter,
    ctx: &Context,
    rect: Rect,
    name: Option<&str>,
    lit: bool,
) {
    let (fill, edge) = match lit {
        true => (0.16, 1.0),
        false => (0.08, 0.7),
    };
    painter.rect_filled(rect, 0.0, theme::alpha(BLUE80, fill));
    painter.add(Shape::rect_stroke(
        rect,
        0.0,
        Stroke::new(1.5, theme::alpha(BLUE80, edge)),
        StrokeKind::Inside,
    ));
    let Some(name) = name else {
        return;
    };
    let spec = text::body(12.0, BodyWeight::Semibold).with_color(theme::alpha(BLUE80, edge));
    let galley = spec.layout(ctx, spec.job(name));
    let tab = Rect::from_min_size(rect.min, galley.size() + vec2(10.0, 4.0));
    painter.rect_filled(tab, 0.0, theme::alpha(BLUE10, 0.85));
    painter.galley(tab.min + vec2(5.0, 2.0), galley, spec.color);
}

/// The Areas tool's inspector: every area with its name to type over and a way to remove it.
pub(super) fn inspector(
    ui: &mut Ui,
    state: &mut AreasUi,
    view: &SandboxView,
    asked: &mut Vec<SandboxCommand>,
) {
    let Some(draft) = &view.scenario_draft else {
        unavailable(ui);
        return;
    };
    section(ui, &tr!("sandbox.toolAreas", "Areas"));
    if draft.areas.is_empty() {
        note(
            ui,
            &tr!("sandbox.areasNone", "Drag on the map to draw an area."),
        );
    }
    let mut edit = |edit: ScenarioEdit| asked.push(SandboxCommand::EditScenario(edit));
    for (index, area) in draft.areas.iter().enumerate() {
        row(ui, CHIP_ROW + 4.0, |ui| {
            ui.spacing_mut().item_spacing.x = 6.0;
            let field_width = ui.available_width() - CHIP_ROW - 6.0;
            let mut typed = match &state.renaming {
                Some((at, typed)) if *at == index => typed.clone(),
                _ => area.name.clone(),
            };
            let field = ui
                .allocate_ui(vec2(field_width, CHIP_ROW + 4.0), |ui| {
                    text_field(
                        ui,
                        Id::new(("sb_sandbox_area_name", index)),
                        &mut typed,
                        &tr!("sandbox.areaName", "Area name"),
                        MAX_NAME,
                    )
                })
                .inner;
            if field.changed() || field.has_focus() {
                state.renaming = Some((index, typed.clone()));
            }
            // Committed from the buffer, once: a pass run again in the same frame sees the focus
            // lost too, with the buffer already taken.
            if field.lost_focus()
                && let Some((at, typed)) = state.renaming.take()
                && at == index
                && typed.trim() != area.name
                && !typed.trim().is_empty()
            {
                edit(ScenarioEdit::RenameArea {
                    area: index,
                    name: typed,
                });
            }
            let remove = ui
                .push_id(("sb_sandbox_area_remove", index), |ui| {
                    icon_button(ui, Icon::Delete, CHIP_ROW, true)
                })
                .inner;
            let used = draft.goals.iter().any(|goal| goal.area == Some(index));
            let note = used.then(|| {
                tr!(
                    "sandbox.areaRemoveNote",
                    "Goals that use this area go with it."
                )
            });
            hint(
                ui,
                &remove,
                &tr!("sandbox.areaRemove", "Remove area"),
                note.as_deref(),
                &[],
            );
            if remove.clicked() {
                state.renaming = None;
                edit(ScenarioEdit::RemoveArea(index));
            }
        });
    }
    if draft.areas.len() >= MAX_AREAS {
        note(
            ui,
            &tr!("sandbox.areasFull", "A scenario has at most 16 areas."),
        );
    } else if !draft.areas.is_empty() {
        note(
            ui,
            &tr!(
                "sandbox.areasNote",
                "Drag on the map to draw another. Reach and Enemy enters goals refer to areas."
            ),
        );
    }
}
