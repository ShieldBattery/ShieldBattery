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
    /// `add_circle`.
    Units,
    /// `ink_eraser`.
    Erase,
    /// `arrow_selector_tool`.
    Select,
    /// `visibility_off`.
    Hide,
    /// `logout`.
    Leave,
    /// `edit`.
    Edit,
    /// `play_arrow`.
    Test,
    /// `push_pin`.
    Keep,
    /// `bookmark`.
    Scenario,
    /// `replay`.
    Restart,
    /// `school`.
    Coach,
    /// `flag`.
    Goals,
    /// `sports_score`.
    Play,
    /// `arrow_upward`.
    Up,
    /// `arrow_downward`.
    Down,
    /// `delete`.
    Delete,
}

impl Icon {
    /// The glyph's outline on the font's 960-unit grid, y down.
    fn path(self) -> &'static str {
        match self {
            Icon::Step => {
                "M660 720V240H740V720ZM220 720V240L580 480ZM300 480ZM300 570 436 480 300 390Z"
            }
            Icon::Units => {
                "M440 680H520V520H680V440H520V280H440V440H280V520H440ZM480 880Q397 880 324 848.5Q251 817 197 763Q143 709 111.5 636Q80 563 80 480Q80 397 111.5 324Q143 251 197 197Q251 143 324 111.5Q397 80 480 80Q563 80 636 111.5Q709 143 763 197Q817 251 848.5 324Q880 397 880 480Q880 563 848.5 636Q817 709 763 763Q709 817 636 848.5Q563 880 480 880ZM480 800Q614 800 707 707Q800 614 800 480Q800 346 707 253Q614 160 480 160Q346 160 253 253Q160 346 160 480Q160 614 253 707Q346 800 480 800ZM480 480Q480 480 480 480Q480 480 480 480Q480 480 480 480Q480 480 480 480Q480 480 480 480Q480 480 480 480Q480 480 480 480Q480 480 480 480Z"
            }
            Icon::Erase => {
                "M690 720H880V800H610ZM190 800 105 715Q82 692 81.5 658Q81 624 104 600L544 144Q567 120 600.5 120Q634 120 657 143L856 342Q879 365 879 399Q879 433 856 456L520 800ZM486 720 800 398Q800 398 800 398Q800 398 800 398L602 200Q602 200 602 200Q602 200 602 200L160 656Q160 656 160 656Q160 656 160 656L224 720ZM480 480Q480 480 480 480Q480 480 480 480Q480 480 480 480Q480 480 480 480Q480 480 480 480Q480 480 480 480Z"
            }
            Icon::Select => {
                "M320 550 399 440H569L320 244ZM551 880 406 568 240 800V80L800 520H516L660 829ZM399 440Z"
            }
            Icon::Hide => {
                "M644 532 586 474Q595 427 559 386Q523 345 466 354L408 296Q425 288 442.5 284Q460 280 480 280Q555 280 607.5 332.5Q660 385 660 460Q660 480 656 497.5Q652 515 644 532ZM772 658 714 602Q752 573 781.5 538.5Q811 504 832 460Q782 359 688.5 299.5Q595 240 480 240Q451 240 423 244Q395 248 368 256L306 194Q347 177 390 168.5Q433 160 480 160Q631 160 749 243.5Q867 327 920 460Q897 519 859.5 569.5Q822 620 772 658ZM792 904 624 738Q589 749 553.5 754.5Q518 760 480 760Q329 760 211 676.5Q93 593 40 460Q61 407 93 361.5Q125 316 166 280L56 168L112 112L848 848ZM222 336Q193 362 169 393Q145 424 128 460Q178 561 271.5 620.5Q365 680 480 680Q500 680 519 677.5Q538 675 558 672L522 634Q511 637 501 638.5Q491 640 480 640Q405 640 352.5 587.5Q300 535 300 460Q300 449 301.5 439Q303 429 306 418ZM541 429Q541 429 541 429Q541 429 541 429Q541 429 541 429Q541 429 541 429Q541 429 541 429Q541 429 541 429ZM390 504Q390 504 390 504Q390 504 390 504Q390 504 390 504Q390 504 390 504Q390 504 390 504Q390 504 390 504Z"
            }
            Icon::Leave => {
                "M200 840Q167 840 143.5 816.5Q120 793 120 760V200Q120 167 143.5 143.5Q167 120 200 120H480V200H200Q200 200 200 200Q200 200 200 200V760Q200 760 200 760Q200 760 200 760H480V840ZM640 680 585 622 687 520H360V440H687L585 338L640 280L840 480Z"
            }
            Icon::Edit => {
                "M200 760H257L648 369L591 312L200 703ZM120 840V670L648 143Q660 132 674.5 126Q689 120 705 120Q721 120 736 126Q751 132 762 144L817 200Q829 211 834.5 226Q840 241 840 256Q840 272 834.5 286.5Q829 301 817 313L290 840ZM760 256 704 200ZM619 341 591 312 648 369Z"
            }
            Icon::Test => "M320 760V200L760 480ZM400 480ZM400 614 610 480 400 346Z",
            Icon::Keep => {
                "M640 480 720 560V640H520V880L480 920L440 880V640H240V560L320 480V200H280V120H680V200H640ZM354 560H606L560 514V200H400V514ZM480 560Z"
            }
            Icon::Restart => {
                "M480 880q-75 0-140.5-28.5t-114-77q-48.5-48.5-77-114T120 520h80q0 117 81.5 198.5T480 800q117 0 198.5-81.5T760 520q0-117-81.5-198.5T480 240h-6l62 62-56 58-160-160 160-160 56 58-62 62h6q75 0 140.5 28.5t114 77q48.5 48.5 77 114T840 520q0 75-28.5 140.5t-77 114q-48.5 48.5-114 77T480 880Z"
            }
            Icon::Scenario => {
                "M200 840V200Q200 167 223.5 143.5Q247 120 280 120H680Q713 120 736.5 143.5Q760 167 760 200V840L480 720ZM280 718 480 632 680 718V200H280Z"
            }
            Icon::Coach => {
                "M480 840 200 688V448L40 360L480 120L920 360V680H840V404L760 448V688ZM480 508 754 360 480 212 206 360ZM480 749 680 641V490L480 600L280 490V641ZM480 508ZM480 598ZM480 598Z"
            }
            Icon::Goals => {
                "M200 840V160H560L576 240H800V640H520L504 560H280V840ZM500 400ZM586 560H720V320H510L494 240H280V480H570Z"
            }
            Icon::Play => {
                "M360 240H440V160H360ZM520 240V160H600V240ZM360 560V480H440V560ZM680 400V320H760V400ZM680 560V480H760V560ZM520 560V480H600V560ZM680 240V160H760V240ZM440 320V240H520V320ZM200 800V160H280V240H360V320H280V400H360V480H280V800ZM600 480V400H680V480ZM440 480V400H520V480ZM360 400V320H440V400ZM520 400V320H600V400ZM600 320V240H680V320Z"
            }
            Icon::Up => "M440 800V313L216 537L160 480L480 160L800 480L744 537L520 313V800Z",
            Icon::Down => "M440 160V647L216 423L160 480L480 800L800 480L744 423L520 647V160Z",
            Icon::Delete => {
                "M280 840Q247 840 223.5 816.5Q200 793 200 760V240H160V160H360V120H600V160H800V240H760V760Q760 793 736.5 816.5Q713 840 680 840ZM680 240H280V760H680ZM360 680H440V320H360ZM520 680H600V320H520Z"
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

    const ALL: [Icon; 17] = [
        Icon::Step,
        Icon::Units,
        Icon::Erase,
        Icon::Select,
        Icon::Hide,
        Icon::Leave,
        Icon::Edit,
        Icon::Test,
        Icon::Keep,
        Icon::Scenario,
        Icon::Restart,
        Icon::Coach,
        Icon::Goals,
        Icon::Play,
        Icon::Up,
        Icon::Down,
        Icon::Delete,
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
