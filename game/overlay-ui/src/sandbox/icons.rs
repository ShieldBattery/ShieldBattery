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
    /// `skip_next`.
    Step,
    /// `save`.
    Save,
    /// `history`.
    Load,
    /// `restart_alt`.
    Reset,
    /// `add_circle`.
    Spawn,
    /// `tune`.
    Cheats,
    /// `delete`.
    Remove,
    /// `visibility_off`.
    Hide,
    /// `logout`.
    Leave,
    /// `undo`.
    Undo,
    /// `bookmark`.
    Scenario,
}

impl Icon {
    /// The glyph's outline on the font's 960-unit grid, y down.
    fn path(self) -> &'static str {
        match self {
            Icon::Step => {
                "M660 720V240H740V720ZM220 720V240L580 480ZM300 480ZM300 570 436 480 300 390Z"
            }
            Icon::Save => {
                "M840 280V760Q840 793 816.5 816.5Q793 840 760 840H200Q167 840 143.5 816.5Q120 793 120 760V200Q120 167 143.5 143.5Q167 120 200 120H680ZM760 314 646 200H200Q200 200 200 200Q200 200 200 200V760Q200 760 200 760Q200 760 200 760H760Q760 760 760 760Q760 760 760 760ZM480 720Q530 720 565 685Q600 650 600 600Q600 550 565 515Q530 480 480 480Q430 480 395 515Q360 550 360 600Q360 650 395 685Q430 720 480 720ZM240 400H600V240H240ZM200 314V760Q200 760 200 760Q200 760 200 760Q200 760 200 760Q200 760 200 760V200Q200 200 200 200Q200 200 200 200Z"
            }
            Icon::Load => {
                "M480 840Q342 840 239.5 748.5Q137 657 122 520H204Q218 624 296.5 692Q375 760 480 760Q597 760 678.5 678.5Q760 597 760 480Q760 363 678.5 281.5Q597 200 480 200Q411 200 351 232Q291 264 250 320H360V400H120V160H200V254Q251 190 324.5 155Q398 120 480 120Q555 120 620.5 148.5Q686 177 734.5 225.5Q783 274 811.5 339.5Q840 405 840 480Q840 555 811.5 620.5Q783 686 734.5 734.5Q686 783 620.5 811.5Q555 840 480 840ZM592 648 440 496V280H520V464L648 592Z"
            }
            Icon::Reset => {
                "M440 838Q319 823 239.5 732.5Q160 642 160 520Q160 454 186 393.5Q212 333 260 288L317 345Q279 379 259.5 424Q240 469 240 520Q240 608 296 675.5Q352 743 440 758ZM520 838V758Q607 742 663.5 675Q720 608 720 520Q720 420 650 350Q580 280 480 280H477L521 324L465 380L325 240L465 100L521 156L477 200H480Q614 200 707 293Q800 386 800 520Q800 641 720.5 731.5Q641 822 520 838Z"
            }
            Icon::Spawn => {
                "M440 680H520V520H680V440H520V280H440V440H280V520H440ZM480 880Q397 880 324 848.5Q251 817 197 763Q143 709 111.5 636Q80 563 80 480Q80 397 111.5 324Q143 251 197 197Q251 143 324 111.5Q397 80 480 80Q563 80 636 111.5Q709 143 763 197Q817 251 848.5 324Q880 397 880 480Q880 563 848.5 636Q817 709 763 763Q709 817 636 848.5Q563 880 480 880ZM480 800Q614 800 707 707Q800 614 800 480Q800 346 707 253Q614 160 480 160Q346 160 253 253Q160 346 160 480Q160 614 253 707Q346 800 480 800ZM480 480Q480 480 480 480Q480 480 480 480Q480 480 480 480Q480 480 480 480Q480 480 480 480Q480 480 480 480Q480 480 480 480Q480 480 480 480Z"
            }
            Icon::Cheats => {
                "M440 840V600H520V680H840V760H520V840ZM120 760V680H360V760ZM280 600V520H120V440H280V360H360V600ZM440 520V440H840V520ZM600 360V120H680V200H840V280H680V360ZM120 280V200H520V280Z"
            }
            Icon::Remove => {
                "M280 840Q247 840 223.5 816.5Q200 793 200 760V240H160V160H360V120H600V160H800V240H760V760Q760 793 736.5 816.5Q713 840 680 840ZM680 240H280V760Q280 760 280 760Q280 760 280 760H680Q680 760 680 760Q680 760 680 760ZM360 680H440V320H360ZM520 680H600V320H520ZM280 240V760Q280 760 280 760Q280 760 280 760Q280 760 280 760Q280 760 280 760Z"
            }
            Icon::Hide => {
                "M644 532 586 474Q595 427 559 386Q523 345 466 354L408 296Q425 288 442.5 284Q460 280 480 280Q555 280 607.5 332.5Q660 385 660 460Q660 480 656 497.5Q652 515 644 532ZM772 658 714 602Q752 573 781.5 538.5Q811 504 832 460Q782 359 688.5 299.5Q595 240 480 240Q451 240 423 244Q395 248 368 256L306 194Q347 177 390 168.5Q433 160 480 160Q631 160 749 243.5Q867 327 920 460Q897 519 859.5 569.5Q822 620 772 658ZM792 904 624 738Q589 749 553.5 754.5Q518 760 480 760Q329 760 211 676.5Q93 593 40 460Q61 407 93 361.5Q125 316 166 280L56 168L112 112L848 848ZM222 336Q193 362 169 393Q145 424 128 460Q178 561 271.5 620.5Q365 680 480 680Q500 680 519 677.5Q538 675 558 672L522 634Q511 637 501 638.5Q491 640 480 640Q405 640 352.5 587.5Q300 535 300 460Q300 449 301.5 439Q303 429 306 418ZM541 429Q541 429 541 429Q541 429 541 429Q541 429 541 429Q541 429 541 429Q541 429 541 429Q541 429 541 429ZM390 504Q390 504 390 504Q390 504 390 504Q390 504 390 504Q390 504 390 504Q390 504 390 504Q390 504 390 504Z"
            }
            Icon::Leave => {
                "M200 840Q167 840 143.5 816.5Q120 793 120 760V200Q120 167 143.5 143.5Q167 120 200 120H480V200H200Q200 200 200 200Q200 200 200 200V760Q200 760 200 760Q200 760 200 760H480V840ZM640 680 585 622 687 520H360V440H687L585 338L640 280L840 480Z"
            }
            Icon::Scenario => {
                "M200 840V200Q200 167 223.5 143.5Q247 120 280 120H680Q713 120 736.5 143.5Q760 167 760 200V840L480 720ZM280 718 480 632 680 718V200H280Z"
            }
            Icon::Undo => {
                "M280 760V680H564Q627 680 673.5 640Q720 600 720 540Q720 480 673.5 440Q627 400 564 400H312L416 504L360 560L160 360L360 160L416 216L312 320H564Q661 320 730.5 383Q800 446 800 540Q800 634 730.5 697Q661 760 564 760Z"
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

    const ALL: [Icon; 11] = [
        Icon::Step,
        Icon::Save,
        Icon::Load,
        Icon::Reset,
        Icon::Spawn,
        Icon::Cheats,
        Icon::Remove,
        Icon::Hide,
        Icon::Leave,
        Icon::Undo,
        Icon::Scenario,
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
