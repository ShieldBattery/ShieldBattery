//! The bar under the main one that says the map file changed in a way the running game can't take
//! on, and starts the game again on it.

use egui::{Area, Context, Id, Order, Pos2, Rect, vec2};

use super::controls::{ChipSpec, docked_frame};
use super::icons::Icon;
use super::{ITEM_GAP, SandboxCommand, hint, row};
use crate::kit::text::{self, BodyWeight};
use crate::kit::theme;
use crate::tr;

/// The id the button that starts the game again answers to.
pub(super) fn reload_id() -> Id {
    Id::new("sb_sandbox_reload_map")
}

/// Draws the bar with its corner at `at`, returning where it is.
pub(super) fn draw(ctx: &Context, at: Pos2, asked: &mut Vec<SandboxCommand>) -> Rect {
    let area = Area::new(Id::new("sb_sandbox_map_changed"))
        .order(Order::Middle)
        .constrain(false)
        .fixed_pos(at);
    let shown = area.show(ctx, |ui| {
        ui.style_mut().wrap_mode = Some(egui::TextWrapMode::Extend);
        docked_frame(ui, vec2(8.0, 6.0), theme::TIER0_STROKE, |ui| {
            row(ui, theme::HIT_PANEL, |ui| {
                ui.spacing_mut().item_spacing = vec2(ITEM_GAP, 0.0);
                ui.add_space(4.0);
                let label = tr!("sandbox.mapChanged", "The map file changed");
                ui.label(text::body(14.0, BodyWeight::Medium).job(&label));
                ui.add_space(4.0);
                let name = tr!("sandbox.reloadMap", "Reload");
                let reload = ChipSpec::new(reload_id(), Icon::Reload)
                    .label(Some(&name))
                    .lit(true)
                    .show(ui);
                let note = tr!(
                    "sandbox.reloadMapNote",
                    "Starts again on the new map, without the units you added or removed."
                );
                hint(ui, &reload, &name, Some(&note), &[]);
                if reload.clicked() {
                    asked.push(SandboxCommand::ReloadMap);
                }
            });
        })
    });
    shown.inner
}
