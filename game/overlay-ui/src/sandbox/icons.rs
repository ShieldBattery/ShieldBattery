//! The Material Symbols glyphs the sandbox's controls are marked with.
//!
//! The overlay carries no icon font, so each glyph is its outline as the web client's own copy of
//! Material Symbols Outlined (weight 400) draws it, on the font's 960-unit grid, rasterized the way
//! the race icons are (see [`crate::observer::race_icon`]): at exactly the physical pixels it is
//! drawn at, on whole pixels, white with its coverage in alpha so a tint is its whole color.

use std::collections::HashMap;

use egui::{
    Color32, ColorImage, Context, Id, Painter, Pos2, Rect, TextureHandle, TextureOptions, pos2,
};
use resvg::{tiny_skia, usvg};

use crate::observer::race_icon::icon_rect;

/// One of the glyphs, named for the control it marks.
#[derive(Copy, Clone, PartialEq, Eq, Hash, Debug)]
pub(crate) enum Icon {
    /// `bolt`.
    Cheats,
    /// `skip_next`.
    Step,
    /// `add`.
    Add,
    /// `visibility_off`.
    Hide,
    /// `logout`.
    Leave,
    /// `play_arrow`.
    Play,
    /// `replay`.
    Restart,
    /// `refresh`.
    Reload,
    /// `delete`.
    Delete,
    /// `close`.
    Close,
    /// `keep`.
    StartFromHere,
    /// `content_copy`.
    Copy,
    /// `swap_horiz`.
    Give,
    /// `pause`.
    Pause,
    /// `upgrade`.
    Upgrades,
    /// `diamond`.
    Mining,
}

impl Icon {
    /// The glyph's outline on the font's 960-unit grid, y down.
    fn path(self) -> &'static str {
        match self {
            Icon::Cheats => {
                "M422 232 629 480H469L498 707L313 440H452ZM320 80 360 360H160L520 880H600L560 560H800L400 80Z"
            }
            Icon::Step => {
                "M660 720V240H740V720ZM220 720V240L580 480ZM300 480ZM300 570 436 480 300 390Z"
            }
            Icon::Add => "M440 520H200V440H440V200H520V440H760V520H520V760H440Z",
            Icon::Hide => {
                "M644 532 586 474Q595 427 559 386Q523 345 466 354L408 296Q425 288 442.5 284Q460 280 480 280Q555 280 607.5 332.5Q660 385 660 460Q660 480 656 497.5Q652 515 644 532ZM772 658 714 602Q752 573 781.5 538.5Q811 504 832 460Q782 359 688.5 299.5Q595 240 480 240Q451 240 423 244Q395 248 368 256L306 194Q347 177 390 168.5Q433 160 480 160Q631 160 749 243.5Q867 327 920 460Q897 519 859.5 569.5Q822 620 772 658ZM792 904 624 738Q589 749 553.5 754.5Q518 760 480 760Q329 760 211 676.5Q93 593 40 460Q61 407 93 361.5Q125 316 166 280L56 168L112 112L848 848ZM222 336Q193 362 169 393Q145 424 128 460Q178 561 271.5 620.5Q365 680 480 680Q500 680 519 677.5Q538 675 558 672L522 634Q511 637 501 638.5Q491 640 480 640Q405 640 352.5 587.5Q300 535 300 460Q300 449 301.5 439Q303 429 306 418ZM541 429Q541 429 541 429Q541 429 541 429Q541 429 541 429Q541 429 541 429Q541 429 541 429Q541 429 541 429ZM390 504Q390 504 390 504Q390 504 390 504Q390 504 390 504Q390 504 390 504Q390 504 390 504Q390 504 390 504Z"
            }
            Icon::Leave => {
                "M200 840Q167 840 143.5 816.5Q120 793 120 760V200Q120 167 143.5 143.5Q167 120 200 120H480V200H200Q200 200 200 200Q200 200 200 200V760Q200 760 200 760Q200 760 200 760H480V840ZM640 680 585 622 687 520H360V440H687L585 338L640 280L840 480Z"
            }
            Icon::Play => "M320 760V200L760 480ZM400 480ZM400 614 610 480 400 346Z",
            Icon::Restart => {
                "M480 880q-75 0-140.5-28.5t-114-77q-48.5-48.5-77-114T120 520h80q0 117 81.5 198.5T480 800q117 0 198.5-81.5T760 520q0-117-81.5-198.5T480 240h-6l62 62-56 58-160-160 160-160 56 58-62 62h6q75 0 140.5 28.5t114 77q48.5 48.5 77 114T840 520q0 75-28.5 140.5t-77 114q-48.5 48.5-114 77T480 880Z"
            }
            Icon::Reload => {
                "M480 800q-134 0-227-93t-93-227q0-134 93-227t227-93q69 0 132 28.5T720 270v-110h80v280H520v-80h168q-32-56-87.5-88T480 240q-100 0-170 70t-70 170q0 100 70 170t170 70q77 0 139-44t87-116h84q-28 106-114 173t-196 67Z"
            }
            Icon::Delete => {
                "M280 840Q247 840 223.5 816.5Q200 793 200 760V240H160V160H360V120H600V160H800V240H760V760Q760 793 736.5 816.5Q713 840 680 840ZM680 240H280V760H680ZM360 680H440V320H360ZM520 680H600V320H520Z"
            }
            Icon::Close => {
                "M256 760 200 704 424 480 200 256 256 200 480 424 704 200 760 256 536 480 760 704 704 760 480 536Z"
            }
            Icon::StartFromHere => {
                "M640 480 720 560V640H520V880L480 920L440 880V640H240V560L320 480V200H280V120H680V200H640ZM354 560H606L560 514V200H400V514ZM480 560Z"
            }
            Icon::Copy => {
                "M360 720Q327 720 303.5 696.5Q280 673 280 640V160Q280 127 303.5 103.5Q327 80 360 80H720Q753 80 776.5 103.5Q800 127 800 160V640Q800 673 776.5 696.5Q753 720 720 720ZM360 640H720V160H360ZM200 880Q167 880 143.5 856.5Q120 833 120 800V240H200V800H640V880Z"
            }
            Icon::Give => {
                "M280 800 80 600 280 400 336 457 233 560H520V640H233L336 743ZM680 560 624 503 727 400H440V320H727L624 217L680 160L880 360Z"
            }
            Icon::Pause => {
                "M520 760V200H760V760ZM200 760V200H440V760ZM600 680H680V280H600ZM280 680H360V280H280ZM280 280V680ZM600 280V680Z"
            }
            Icon::Upgrades => {
                "M280 800V720H680V800ZM440 640V313L336 416L280 360L480 160L680 360L624 416L520 313V640Z"
            }
            Icon::Mining => {
                "M480 840 80 360 200 120H760L880 360ZM385 320H575L515 200H445ZM440 667V400H218ZM520 667 742 400H520ZM664 320H770L710 200H604ZM190 320H296L356 200H250Z"
            }
        }
    }
}

/// How much of each pixel of a `pixels`-square raster `icon` covers, row by row. Empty if the
/// outline fails to parse, which would be a broken build rather than anything a game can cause.
fn coverage(icon: Icon, pixels: u32) -> Vec<u8> {
    let svg = format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 960" width="960" height="960"><path d="{}"/></svg>"#,
        icon.path()
    );
    let Ok(tree) = usvg::Tree::from_str(&svg, &usvg::Options::default()) else {
        return Vec::new();
    };
    let Some(mut pixmap) = tiny_skia::Pixmap::new(pixels, pixels) else {
        return Vec::new();
    };
    let scale = pixels as f32 / 960.0;
    resvg::render(
        &tree,
        tiny_skia::Transform::from_scale(scale, scale),
        &mut pixmap.as_mut(),
    );
    pixmap.pixels().iter().map(|pixel| pixel.alpha()).collect()
}

/// The rasterized glyphs uploaded so far, by glyph and physical size. A size is drawn at one scale
/// for as long as the screen keeps its resolution, so the cache is simply emptied should it ever
/// outgrow every glyph at the few sizes the controls use.
#[derive(Clone, Default)]
struct IconCache {
    textures: HashMap<(Icon, u32), TextureHandle>,
}

const CACHE_LIMIT: usize = 40;

fn texture(ctx: &Context, icon: Icon, pixels: u32) -> TextureHandle {
    let id = Id::new("sandbox::icons");
    if let Some(texture) = ctx.data(|data| {
        data.get_temp::<IconCache>(id)
            .and_then(|cache| cache.textures.get(&(icon, pixels)).cloned())
    }) {
        return texture;
    }
    let texels = coverage(icon, pixels)
        .into_iter()
        .map(Color32::from_white_alpha)
        .collect::<Vec<_>>();
    let image = if texels.len() == (pixels * pixels) as usize {
        ColorImage::new([pixels as usize, pixels as usize], texels)
    } else {
        ColorImage::filled([1, 1], Color32::TRANSPARENT)
    };
    let texture = ctx.load_texture(
        format!("sandbox-icon-{icon:?}-{pixels}"),
        image,
        TextureOptions::LINEAR,
    );
    ctx.data_mut(|data| {
        let cache = data.get_temp_mut_or_default::<IconCache>(id);
        if cache.textures.len() >= CACHE_LIMIT {
            cache.textures.clear();
        }
        cache.textures.insert((icon, pixels), texture.clone());
    });
    texture
}

/// Paints `icon` `size` points across, centered on `center`, in `color`.
pub(crate) fn paint_icon(painter: &Painter, center: Pos2, size: f32, icon: Icon, color: Color32) {
    let rect = icon_rect(center, size, painter.ctx().pixels_per_point());
    let pixels = (rect.width() * painter.ctx().pixels_per_point()).round() as u32;
    let texture = texture(painter.ctx(), icon, pixels.max(1));
    painter.image(
        texture.id(),
        rect,
        Rect::from_min_max(pos2(0.0, 0.0), pos2(1.0, 1.0)),
        color,
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALL: [Icon; 16] = [
        Icon::Cheats,
        Icon::Step,
        Icon::Add,
        Icon::Hide,
        Icon::Leave,
        Icon::Play,
        Icon::Restart,
        Icon::Reload,
        Icon::Delete,
        Icon::Close,
        Icon::StartFromHere,
        Icon::Copy,
        Icon::Give,
        Icon::Pause,
        Icon::Upgrades,
        Icon::Mining,
    ];

    #[test]
    fn every_glyph_rasterizes_to_something_inside_its_square() {
        for icon in ALL {
            let pixels = 18;
            let coverage = coverage(icon, pixels);
            assert_eq!(coverage.len(), (pixels * pixels) as usize, "{icon:?}");
            let inked = coverage.iter().filter(|&&alpha| alpha > 128).count();
            assert!(inked > 10, "{icon:?} drew only {inked} pixels");
            // Material Symbols keep a two-unit margin on their 24-unit grid; nothing touches the
            // square's outermost pixels.
            for i in 0..pixels as usize {
                for edge in [i, (pixels as usize - 1) * pixels as usize + i] {
                    assert!(coverage[edge] < 64, "{icon:?} reaches the edge at {edge}");
                }
            }
        }
    }
}
