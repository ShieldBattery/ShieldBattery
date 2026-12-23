//! A sandbox game's loading screen ([`overlay_ui::sandbox::loading`]), over the same backdrop the
//! game DLL draws it with.
//!
//! The loading screen is not a shell surface: like the kitchen sink, it is drawn straight onto the
//! context, under whatever the shell puts on top of it.

use egui::load::SizedTexture;
use egui::{Area, ColorImage, Context, Id, Order, TextureHandle, TextureOptions};
use serde::{Deserialize, Serialize};

/// The game DLL's loading screen backdrop. The DLL decodes it through egui's image loaders, which
/// the preview's context doesn't have, so it is decoded here instead.
const BACKDROP: &[u8] =
    include_bytes!("../../../../../src/bw_scr/draw_overlay/images/loading-screen.webp");

const SHORT_NAME: &str = "Fighting Spirit";
const LONG_NAME: &str = "(8)Jungle Story of the Endless Twilight Expanse Remastered v2.1";

/// The sandbox loading screen's knobs.
#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Knobs {
    pub map_name: String,
    /// Whether the game is started to try its map out.
    pub demo: bool,
}

impl Default for Knobs {
    fn default() -> Knobs {
        Knobs {
            map_name: SHORT_NAME.to_string(),
            demo: true,
        }
    }
}

/// A one-click state of the sandbox loading screen.
#[derive(Clone, Copy)]
pub enum Preset {
    ShortName,
    /// A game a scenario is made or played in.
    Scenario,
    /// A map name long enough to need wrapping, and cutting short in the pseudolocale.
    LongName,
}

impl Preset {
    pub const ALL: [Preset; 3] = [Preset::ShortName, Preset::Scenario, Preset::LongName];

    pub fn label(self) -> &'static str {
        match self {
            Preset::ShortName => "short-name",
            Preset::Scenario => "scenario",
            Preset::LongName => "long-name",
        }
    }

    pub fn apply(self, knobs: &mut Knobs) {
        knobs.demo = !matches!(self, Preset::Scenario);
        knobs.map_name = match self {
            Preset::ShortName | Preset::Scenario => SHORT_NAME,
            Preset::LongName => LONG_NAME,
        }
        .to_string();
    }
}

/// The backdrop's texture on `ctx`, uploaded the first time it is asked for.
fn backdrop(ctx: &Context) -> Option<SizedTexture> {
    let id = Id::new("sandbox_loading_backdrop");
    if let Some(handle) = ctx.data(|data| data.get_temp::<TextureHandle>(id)) {
        return Some(SizedTexture::from_handle(&handle));
    }
    let decoded = match image::load_from_memory_with_format(BACKDROP, image::ImageFormat::WebP) {
        Ok(decoded) => decoded.to_rgba8(),
        Err(err) => {
            eprintln!("overlay-preview: could not decode the loading screen backdrop ({err})");
            return None;
        }
    };
    let size = [decoded.width() as usize, decoded.height() as usize];
    let handle = ctx.load_texture(
        "sandbox-loading-backdrop",
        ColorImage::from_rgba_unmultiplied(size, decoded.as_raw()),
        TextureOptions::LINEAR,
    );
    let texture = SizedTexture::from_handle(&handle);
    ctx.data_mut(|data| data.insert_temp(id, handle));
    Some(texture)
}

/// Draws the scenario on the game context.
pub fn render(knobs: &Knobs, ctx: &Context) {
    let screen = ctx.content_rect();
    let backdrop = backdrop(ctx);
    Area::new(Id::new("sandbox_loading"))
        .order(Order::Background)
        .interactable(false)
        .constrain(false)
        .fixed_pos(screen.min)
        .show(ctx, |ui| {
            ui.set_min_size(screen.size());
            overlay_ui::sandbox::loading::loading_screen(ui, backdrop, &knobs.map_name, knobs.demo);
        });
}

pub fn knobs_ui(knobs: &mut Knobs, ui: &mut egui::Ui) -> bool {
    let mut changed = false;
    ui.horizontal_wrapped(|ui| {
        ui.label("Preset:");
        for preset in Preset::ALL {
            if ui.button(preset.label()).clicked() {
                preset.apply(knobs);
                changed = true;
            }
        }
    });
    changed |= ui.checkbox(&mut knobs.demo, "map tried out").changed();
    ui.add_space(4.0);
    ui.horizontal(|ui| {
        ui.label("Map name:");
        changed |= ui.text_edit_singleline(&mut knobs.map_name).changed();
    });
    changed
}
