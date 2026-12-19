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
    Play,
    /// `push_pin`.
    Keep,
    /// `bookmark`.
    Scenario,
    /// `replay`.
    Restart,
    /// `flag`.
    Goals,
    /// `sports_score`.
    Try,
    /// `delete`.
    Delete,
    /// `smart_display`.
    Watch,
    /// `history`.
    Review,
    /// `fast_rewind`.
    Rewind,
    /// `stop`.
    Stop,
    /// `visibility`.
    Reveal,
    /// `lightbulb`.
    Hints,
    /// `resume`.
    TryFromHere,
    /// `check_circle`.
    Passed,
    /// `cancel`.
    Failed,
    /// `center_focus_strong`.
    Follow,
    /// `movie`.
    Reference,
    /// `select`.
    Areas,
    /// `radio_button_checked`.
    Record,
    /// `add_comment`.
    AddMoment,
    /// `north_east`.
    MarkMove,
    /// `trip_origin`.
    MarkRing,
    /// `route`.
    MarkPath,
    /// `keyboard`.
    MarkKey,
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
            Icon::Play => "M320 760V200L760 480ZM400 480ZM400 614 610 480 400 346Z",
            Icon::Keep => {
                "M640 480 720 560V640H520V880L480 920L440 880V640H240V560L320 480V200H280V120H680V200H640ZM354 560H606L560 514V200H400V514ZM480 560Z"
            }
            Icon::Restart => {
                "M480 880q-75 0-140.5-28.5t-114-77q-48.5-48.5-77-114T120 520h80q0 117 81.5 198.5T480 800q117 0 198.5-81.5T760 520q0-117-81.5-198.5T480 240h-6l62 62-56 58-160-160 160-160 56 58-62 62h6q75 0 140.5 28.5t114 77q48.5 48.5 77 114T840 520q0 75-28.5 140.5t-77 114q-48.5 48.5-114 77T480 880Z"
            }
            Icon::Scenario => {
                "M200 840V200Q200 167 223.5 143.5Q247 120 280 120H680Q713 120 736.5 143.5Q760 167 760 200V840L480 720ZM280 718 480 632 680 718V200H280Z"
            }
            Icon::Goals => {
                "M200 840V160H560L576 240H800V640H520L504 560H280V840ZM500 400ZM586 560H720V320H510L494 240H280V480H570Z"
            }
            Icon::Try => {
                "M360 240H440V160H360ZM520 240V160H600V240ZM360 560V480H440V560ZM680 400V320H760V400ZM680 560V480H760V560ZM520 560V480H600V560ZM680 240V160H760V240ZM440 320V240H520V320ZM200 800V160H280V240H360V320H280V400H360V480H280V800ZM600 480V400H680V480ZM440 480V400H520V480ZM360 400V320H440V400ZM520 400V320H600V400ZM600 320V240H680V320Z"
            }
            Icon::Delete => {
                "M280 840Q247 840 223.5 816.5Q200 793 200 760V240H160V160H360V120H600V160H800V240H760V760Q760 793 736.5 816.5Q713 840 680 840ZM680 240H280V760H680ZM360 680H440V320H360ZM520 680H600V320H520Z"
            }
            Icon::Watch => {
                "M380 660 660 480 380 300ZM160 800Q127 800 103.5 776.5Q80 753 80 720V240Q80 207 103.5 183.5Q127 160 160 160H800Q833 160 856.5 183.5Q880 207 880 240V720Q880 753 856.5 776.5Q833 800 800 800ZM160 720H800Q800 720 800 720Q800 720 800 720V240Q800 240 800 240Q800 240 800 240H160Q160 240 160 240Q160 240 160 240V720Q160 720 160 720Q160 720 160 720ZM160 720Q160 720 160 720Q160 720 160 720V240Q160 240 160 240Q160 240 160 240Q160 240 160 240Q160 240 160 240V720Q160 720 160 720Q160 720 160 720Z"
            }
            Icon::Review => {
                "M480 840Q342 840 239.5 748.5Q137 657 122 520H204Q218 624 296.5 692Q375 760 480 760Q597 760 678.5 678.5Q760 597 760 480Q760 363 678.5 281.5Q597 200 480 200Q411 200 351 232Q291 264 250 320H360V400H120V160H200V254Q251 190 324.5 155Q398 120 480 120Q555 120 620.5 148.5Q686 177 734.5 225.5Q783 274 811.5 339.5Q840 405 840 480Q840 555 811.5 620.5Q783 686 734.5 734.5Q686 783 620.5 811.5Q555 840 480 840ZM592 648 440 496V280H520V464L648 592Z"
            }
            Icon::Rewind => {
                "M860 720 500 480 860 240ZM460 720 100 480 460 240ZM380 480ZM780 480ZM380 570V390L244 480ZM780 570V390L644 480Z"
            }
            Icon::Stop => "M320 320V640ZM240 720V240H720V720ZM320 640H640V320H320Z",
            Icon::Reveal => {
                "M480 640Q555 640 607.5 587.5Q660 535 660 460Q660 385 607.5 332.5Q555 280 480 280Q405 280 352.5 332.5Q300 385 300 460Q300 535 352.5 587.5Q405 640 480 640ZM480 568Q435 568 403.5 536.5Q372 505 372 460Q372 415 403.5 383.5Q435 352 480 352Q525 352 556.5 383.5Q588 415 588 460Q588 505 556.5 536.5Q525 568 480 568ZM480 760Q334 760 214 678.5Q94 597 40 460Q94 323 214 241.5Q334 160 480 160Q626 160 746 241.5Q866 323 920 460Q866 597 746 678.5Q626 760 480 760ZM480 460Q480 460 480 460Q480 460 480 460Q480 460 480 460Q480 460 480 460Q480 460 480 460Q480 460 480 460Q480 460 480 460Q480 460 480 460ZM480 680Q593 680 687.5 620.5Q782 561 832 460Q782 359 687.5 299.5Q593 240 480 240Q367 240 272.5 299.5Q178 359 128 460Q178 561 272.5 620.5Q367 680 480 680Z"
            }
            Icon::Hints => {
                "M480 880Q447 880 423.5 856.5Q400 833 400 800H560Q560 833 536.5 856.5Q513 880 480 880ZM320 760V680H640V760ZM330 640Q261 599 220.5 530Q180 461 180 380Q180 255 267.5 167.5Q355 80 480 80Q605 80 692.5 167.5Q780 255 780 380Q780 461 739.5 530Q699 599 630 640ZM354 560H606Q651 528 675.5 481Q700 434 700 380Q700 288 636 224Q572 160 480 160Q388 160 324 224Q260 288 260 380Q260 434 284.5 481Q309 528 354 560ZM480 560Q480 560 480 560Q480 560 480 560Q480 560 480 560Q480 560 480 560Q480 560 480 560Q480 560 480 560Q480 560 480 560Q480 560 480 560Z"
            }
            Icon::TryFromHere => {
                "M240 720V240H320V720ZM400 720 800 480 400 240ZM480 579V381L645 480ZM480 480Z"
            }
            Icon::Passed => {
                "M424 664 706 382 650 326 424 552 310 438 254 494ZM480 880Q397 880 324 848.5Q251 817 197 763Q143 709 111.5 636Q80 563 80 480Q80 397 111.5 324Q143 251 197 197Q251 143 324 111.5Q397 80 480 80Q563 80 636 111.5Q709 143 763 197Q817 251 848.5 324Q880 397 880 480Q880 563 848.5 636Q817 709 763 763Q709 817 636 848.5Q563 880 480 880ZM480 800Q614 800 707 707Q800 614 800 480Q800 346 707 253Q614 160 480 160Q346 160 253 253Q160 346 160 480Q160 614 253 707Q346 800 480 800ZM480 480Q480 480 480 480Q480 480 480 480Q480 480 480 480Q480 480 480 480Q480 480 480 480Q480 480 480 480Q480 480 480 480Q480 480 480 480Z"
            }
            Icon::Failed => {
                "M336 680 480 536 624 680 680 624 536 480 680 336 624 280 480 424 336 280 280 336 424 480 280 624ZM480 880Q397 880 324 848.5Q251 817 197 763Q143 709 111.5 636Q80 563 80 480Q80 397 111.5 324Q143 251 197 197Q251 143 324 111.5Q397 80 480 80Q563 80 636 111.5Q709 143 763 197Q817 251 848.5 324Q880 397 880 480Q880 563 848.5 636Q817 709 763 763Q709 817 636 848.5Q563 880 480 880ZM480 800Q614 800 707 707Q800 614 800 480Q800 346 707 253Q614 160 480 160Q346 160 253 253Q160 346 160 480Q160 614 253 707Q346 800 480 800ZM480 480Q480 480 480 480Q480 480 480 480Q480 480 480 480Q480 480 480 480Q480 480 480 480Q480 480 480 480Q480 480 480 480Q480 480 480 480Z"
            }
            Icon::Follow => "M200",
            Icon::Reference => "M160",
            Icon::Areas => "M200",
            Icon::Record => "M480",
            Icon::AddMoment => "M440",
            Icon::MarkMove => "M216",
            Icon::MarkRing => "M480",
            Icon::MarkPath => "M360",
            Icon::MarkKey => "M160",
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

    const ALL: [Icon; 23] = [
        Icon::Step,
        Icon::Units,
        Icon::Erase,
        Icon::Select,
        Icon::Hide,
        Icon::Leave,
        Icon::Edit,
        Icon::Play,
        Icon::Keep,
        Icon::Scenario,
        Icon::Restart,
        Icon::Goals,
        Icon::Try,
        Icon::Delete,
        Icon::Watch,
        Icon::Review,
        Icon::Rewind,
        Icon::Stop,
        Icon::Reveal,
        Icon::Hints,
        Icon::TryFromHere,
        Icon::Passed,
        Icon::Failed,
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
