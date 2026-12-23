//! What a sandbox game shows while it loads.
//!
//! A sandbox game is played alone and reaches play a few seconds after it launches, so its loading
//! screen has no players, ranks, map image or countdown to show: only the loading screen's backdrop,
//! with the map's name centered over it under a small tag saying what the game is for.

use egui::load::SizedTexture;
use egui::{Align, Color32, Image, Layout, Rect, Ui, UiBuilder, pos2};

use crate::colors::BLUE10;
use crate::kit::text;
use crate::kit::theme;
use crate::kit::widgets::{self, TagStyle};
use crate::tr;

/// How strongly the backdrop shows over the fill under it, the same as on every other game's
/// loading screen.
const BACKDROP_TINT: Color32 = Color32::from_rgba_premultiplied(170, 170, 170, 170);

const NAME_SIZE: f32 = 44.0;

/// The widest the map's name runs before it wraps, so a long one stays a title in the middle of the
/// screen rather than a line across all of it.
const NAME_MAX_WIDTH: f32 = 960.0;

/// How many lines the map's name may take. A name longer than that is cut short with an ellipsis.
const NAME_MAX_ROWS: usize = 2;

/// The least room kept between the map's name and the screen's sides.
const SIDE_MARGIN: f32 = 48.0;

/// Draws a sandbox game's loading screen over the whole of `ui`'s screen: the `backdrop` (the
/// loading screen's background, cropped to cover the screen) when there is one, and `map_name`
/// centered on it, under a "Demo" tag for a game started to try the map out (`demo`) and a
/// "Scenario" tag for one a scenario is made or played in.
pub fn loading_screen(ui: &mut Ui, backdrop: Option<SizedTexture>, map_name: &str, demo: bool) {
    let screen = ui.ctx().content_rect();
    ui.painter().rect_filled(screen, 0, BLUE10);
    if let Some(backdrop) = backdrop {
        let scale = (screen.width() / backdrop.size.x).max(screen.height() / backdrop.size.y);
        Image::from_texture(backdrop).tint(BACKDROP_TINT).paint_at(
            ui,
            Rect::from_center_size(screen.center(), backdrop.size * scale),
        );
    }

    let name_spec = text::headline(NAME_SIZE).with_color(theme::TEXT_PRIMARY);
    let wrap_width = (screen.width() - 2.0 * SIDE_MARGIN).clamp(0.0, NAME_MAX_WIDTH);
    let mut job = name_spec.job_centered(map_name, wrap_width);
    job.wrap.max_rows = NAME_MAX_ROWS;
    job.wrap.overflow_character = Some('\u{2026}');
    let name = name_spec.layout(ui.ctx(), job);

    let tag = if demo {
        tr!("sandbox.demoTag", "Demo")
    } else {
        tr!("sandbox.scenarioTag", "Scenario")
    };
    let tag_height = widgets::tag_height(ui);
    let gap = theme::SPACE_MD;
    let top = screen.center().y - (tag_height + gap + name.size().y) / 2.0;
    let tag_rect = Rect::from_x_y_ranges(screen.x_range(), top..=top + tag_height);
    ui.scope_builder(
        UiBuilder::new()
            .max_rect(tag_rect)
            .layout(Layout::top_down(Align::Center)),
        |ui| widgets::tag(ui, &tag, TagStyle::Amber),
    );
    // A centered job lays out around its origin, so the name is placed by the screen's middle.
    text::paint(
        ui.painter(),
        pos2(screen.center().x, tag_rect.bottom() + gap),
        name,
    );
}
