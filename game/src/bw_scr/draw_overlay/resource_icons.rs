//! The game's own resource icons for the overlay's panels: read out of the game's storage, lifted
//! off the tile its web UI draws them on, and scaled down ahead of time.
//!
//! The web UI's icons are drawn on an opaque navy tile with a lighter rim, which on a panel reads
//! as a box around every number. The art runs out over the rim, so the tile is taken from behind it
//! rather than cropped away: every file's tile is the same flat colors to the bit, and what a pixel
//! differs from them by is the art. Supply's art is a dark figure on a pale face, so its darkness is
//! taken as the coverage of a figure drawn in supply's own color instead.
//!
//! The regular set is used with carbot graphics too. Carbot's tiles are a pale blue its own art
//! shares, and its supply icons are colored creatures rather than cut-out figures, so neither way
//! of lifting the art works on them.

use std::ffi::CString;

use egui::{ColorImage, Context, TextureHandle, TextureOptions};
use image::imageops::FilterType;
use image::{ImageFormat, RgbaImage};
use overlay_ui::kit::widgets::{IconSizes, ResourceIcons};

/// An opaque color, as a point a pixel's distance from another can be measured to.
type Rgb = [f32; 3];

/// The tile's rim, the face inside it, and the paler face supply's figures stand on.
const TILE_RIM: Rgb = [4.0, 32.0, 100.0];
const TILE_FACE: Rgb = [2.0, 13.0, 41.0];
const SUPPLY_FACE: Rgb = [168.0, 163.0, 229.0];

/// The color supply's figures are drawn in.
const FIGURE: Rgb = [0.0, 4.0, 20.0];

/// The share of an icon's width from each side within which its tile is the rim, or on its way from
/// the rim to the face. Past it the tile is the face alone.
const TILE_EDGE: f32 = 7.0 / 56.0;

/// How much of a pixel something drawn over the tile has to cover for it to be the art rather than
/// the glow the art is painted with, which goes with the tile: at the size a panel draws an icon, all
/// it does is blur the edge. Much more than this and the dark foot of the mineral crystals goes too.
const GLOW: f32 = 0.2;

/// The pixel sizes an icon is scaled to, past its own. A panel draws the smallest that is at least as
/// big as it needs: one exactly that big at the sizes a panel's rows come to up to a 1440p screen,
/// where an icon is too small to be scaled again without going soft.
const SCALED_SIZES: [u32; 15] = [32, 28, 24, 23, 22, 21, 20, 19, 18, 17, 16, 15, 14, 13, 12];

/// The races in the order [`ResourceIcons`] holds their art in, by the names the web UI files
/// them under.
const RACES: [&str; 3] = ["zerg", "terran", "protoss"];

/// The loaded icons: what the panels draw from, and the textures that must stay alive while they
/// do.
pub struct LoadedResourceIcons {
    pub icons: ResourceIcons,
    _textures: Vec<TextureHandle>,
}

/// Loads every resource icon through `read`, which reads a file out of the game's storage. An icon
/// the game has no file for, or one that does not decode, is left with no sizes, and its panels
/// draw their own glyph for it.
pub fn load(
    ctx: &Context,
    mut read: impl FnMut(&CString) -> Option<Vec<u8>>,
) -> LoadedResourceIcons {
    let mut textures = Vec::new();
    let mut load_one = |name: &str, kind: Art| -> IconSizes {
        let Ok(path) = CString::new(format!("webui/dist/lib/images/icon_{name}.png")) else {
            return IconSizes::default();
        };
        let Some(art) = read(&path).and_then(|bytes| lift_art(&bytes, kind)) else {
            return IconSizes::default();
        };
        let mut sizes = Vec::new();
        for image in scaled(&art) {
            let size = image.width() as f32;
            let texture = ctx.load_texture(
                format!("sb_resource_{name}_{}", image.width()),
                ColorImage::from_rgba_premultiplied(
                    [image.width() as usize, image.height() as usize],
                    image.as_raw(),
                ),
                TextureOptions::LINEAR,
            );
            sizes.push((size, texture.id()));
            textures.push(texture);
        }
        sizes.sort_by(|a, b| a.0.total_cmp(&b.0));
        IconSizes(sizes)
    };
    let minerals = load_one("minerals", Art::OnTile);
    let gas = RACES.map(|race| load_one(&format!("gas_{race}"), Art::OnTile));
    let supply = RACES.map(|race| load_one(&format!("supply_{race}"), Art::CutOut));
    LoadedResourceIcons {
        icons: ResourceIcons {
            minerals,
            gas,
            supply,
        },
        _textures: textures,
    }
}

/// How an icon's art sits on its tile.
#[derive(Copy, Clone)]
enum Art {
    /// Drawn in color over the navy tile.
    OnTile,
    /// A dark figure cut out of a pale tile.
    CutOut,
}

/// Decodes an icon and returns its art alone, with its colors premultiplied by its coverage.
fn lift_art(png: &[u8], kind: Art) -> Option<RgbaImage> {
    let image = image::load_from_memory_with_format(png, ImageFormat::Png)
        .ok()?
        .to_rgba8();
    Some(match kind {
        Art::OnTile => without_tile(&image),
        Art::CutOut => figure_coverage(&image),
    })
}

/// The tile's color behind the pixel at `x`, `y`, which is of `color`, on a tile with `face` inside
/// its rim.
///
/// The rim blends into the face over a few pixels, differently in each file, so near the edge it is
/// whichever color on the way from one to the other is nearest the pixel's own.
fn tile_behind(image: &RgbaImage, x: u32, y: u32, color: Rgb, face: Rgb) -> Rgb {
    let (width, height) = image.dimensions();
    let from_edge = x.min(y).min(width - 1 - x).min(height - 1 - y);
    if from_edge as f32 >= width as f32 * TILE_EDGE {
        return face;
    }
    let along = share_along(color, TILE_RIM, face).clamp(0.0, 1.0);
    std::array::from_fn(|i| TILE_RIM[i] + (face[i] - TILE_RIM[i]) * along)
}

/// How far along the line from `from` to `to` the point nearest `color` is, as a share of it.
fn share_along(color: Rgb, from: Rgb, to: Rgb) -> f32 {
    let dot = |a: Rgb, b: Rgb| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    let minus = |a: Rgb, b: Rgb| std::array::from_fn(|i| a[i] - b[i]);
    let line = minus(to, from);
    dot(minus(color, from), line) / dot(line, line)
}

/// The least coverage something drawn over `tile` can have had to come out as `color`: none where
/// the two are the same, and more the further apart they are.
fn least_coverage(color: Rgb, tile: Rgb) -> f32 {
    // A channel the tile has next to nothing of can't be darkened by enough to measure.
    const MEASURABLE: f32 = 12.0;
    (0..3)
        .map(|i| match color[i] >= tile[i] {
            true => (color[i] - tile[i]) / (255.0 - tile[i]),
            false => (tile[i] - color[i]) / tile[i].max(MEASURABLE),
        })
        .fold(0.0, f32::max)
}

/// An icon with its tile taken from behind its art, premultiplied.
///
/// Everything reachable from the image's edge without crossing the art is the tile and the glow over
/// it. What the art closes off is left solid, however near the tile's color it is.
fn without_tile(image: &RgbaImage) -> RgbaImage {
    let (width, height) = image.dimensions();
    let mut outside = vec![false; (width * height) as usize];
    let mut pending: Vec<(u32, u32)> = (0..width)
        .flat_map(|x| [(x, 0), (x, height - 1)])
        .chain((0..height).flat_map(|y| [(0, y), (width - 1, y)]))
        .collect();
    while let Some((x, y)) = pending.pop() {
        let index = (y * width + x) as usize;
        if outside[index] {
            continue;
        }
        let [r, g, b, _] = image.get_pixel(x, y).0;
        let color = [f32::from(r), f32::from(g), f32::from(b)];
        if least_coverage(color, tile_behind(image, x, y, color, TILE_FACE)) >= GLOW {
            continue;
        }
        outside[index] = true;
        pending.extend(
            [
                (x.checked_sub(1), Some(y)),
                (Some(x + 1).filter(|&x| x < width), Some(y)),
                (Some(x), y.checked_sub(1)),
                (Some(x), Some(y + 1).filter(|&y| y < height)),
            ]
            .into_iter()
            .filter_map(|(x, y)| x.zip(y)),
        );
    }
    RgbaImage::from_fn(width, height, |x, y| {
        if outside[(y * width + x) as usize] {
            return image::Rgba([0; 4]);
        }
        let [r, g, b, a] = image.get_pixel(x, y).0;
        let scale = |channel: u8| ((u32::from(channel) * u32::from(a) + 127) / 255) as u8;
        image::Rgba([scale(r), scale(g), scale(b), a])
    })
}

/// A cut-out figure as coverage of a white one, premultiplied: the further a pixel is from the tile
/// toward the figure's dark, the more of the figure it is.
fn figure_coverage(image: &RgbaImage) -> RgbaImage {
    // Nearer the tile than this is all tile, and nearer the figure than the other end is all figure,
    // whose own shading would otherwise show through as holes.
    const TILE: f32 = 0.08;
    const RAMP: f32 = 0.72;
    RgbaImage::from_fn(image.width(), image.height(), |x, y| {
        let [r, g, b, a] = image.get_pixel(x, y).0;
        let color = [f32::from(r), f32::from(g), f32::from(b)];
        let tile = tile_behind(image, x, y, color, SUPPLY_FACE);
        let darkness = share_along(color, tile, FIGURE);
        let coverage = ((darkness - TILE) / RAMP).clamp(0.0, 1.0) * f32::from(a);
        image::Rgba([coverage.round() as u8; 4])
    })
}

/// The art at its own size and at each of [`SCALED_SIZES`] below it. Scaled premultiplied, so the
/// cleared tile's color never bleeds into the art's edge.
fn scaled(art: &RgbaImage) -> Vec<RgbaImage> {
    let mut sizes = vec![art.clone()];
    for size in SCALED_SIZES {
        if size < art.width() {
            let mut image = image::imageops::resize(art, size, size, FilterType::Lanczos3);
            // Lanczos rings past the coverage it was given; a premultiplied color is never more
            // than its alpha.
            for pixel in image.pixels_mut() {
                let a = pixel.0[3];
                for channel in &mut pixel.0[..3] {
                    *channel = (*channel).min(a);
                }
            }
            sizes.push(image);
        }
    }
    sizes
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A tile as the game's are, its rim `rim` pixels wide, with `art` drawn over it.
    fn tile_with(face: Rgb, art: impl Fn(u32, u32) -> Option<[u8; 3]>) -> RgbaImage {
        let opaque = |[r, g, b]: [u8; 3]| image::Rgba([r, g, b, 255]);
        RgbaImage::from_fn(56, 56, |x, y| {
            let rim = x.min(y).min(55 - x).min(55 - y) < 4;
            let tile = if rim { TILE_RIM } else { face }.map(|channel| channel as u8);
            opaque(art(x, y).unwrap_or(tile))
        })
    }

    const GREEN: [u8; 3] = [60, 220, 60];

    #[test]
    fn the_tile_goes_and_art_over_its_rim_stays() {
        // A band from one side of the image to the other, over the rim at both ends.
        let icon = tile_with(TILE_FACE, |_, y| (20..36).contains(&y).then_some(GREEN));
        let art = without_tile(&icon);
        for x in [0, 3, 10, 28, 55] {
            assert_eq!(art.get_pixel(x, 5).0, [0; 4], "the tile at {x}");
            assert_eq!(art.get_pixel(x, 28).0, [60, 220, 60, 255], "the art at {x}");
        }
    }

    #[test]
    fn a_tile_colored_part_the_art_closes_off_stays_solid() {
        let icon = tile_with(TILE_FACE, |x, y| {
            let ring = (15..41).contains(&x) && (15..41).contains(&y);
            let hole = (20..36).contains(&x) && (20..36).contains(&y);
            (ring && !hole).then_some(GREEN)
        });
        let art = without_tile(&icon);
        assert_eq!(art.get_pixel(10, 28).0[3], 0);
        assert_eq!(art.get_pixel(28, 28).0, [2, 13, 41, 255]);
    }

    #[test]
    fn the_glow_around_the_art_goes_with_the_tile() {
        // A tenth of the art's green over the tile's face, on both sides of it.
        let glow =
            std::array::from_fn(|i| (TILE_FACE[i] * 0.9 + f32::from(GREEN[i]) * 0.1).round() as u8);
        let icon = tile_with(TILE_FACE, |x, _| match x {
            24..32 => Some(GREEN),
            20..36 => Some(glow),
            _ => None,
        });
        let art = without_tile(&icon);
        assert_eq!(art.get_pixel(22, 28).0, [0; 4]);
        assert_eq!(art.get_pixel(24, 28).0, [60, 220, 60, 255]);
    }

    #[test]
    fn a_dark_figure_becomes_coverage_out_to_the_rim() {
        let figure = FIGURE.map(|channel| channel as u8);
        let icon = tile_with(SUPPLY_FACE, |x, _| (24..32).contains(&x).then_some(figure));
        let art = figure_coverage(&icon);
        for y in [0, 3, 28, 55] {
            assert_eq!(art.get_pixel(28, y).0, [255; 4], "the figure at {y}");
            assert_eq!(art.get_pixel(10, y).0, [0; 4], "the tile at {y}");
        }
    }

    #[test]
    fn scaled_colors_stay_within_their_coverage() {
        let icon = tile_with(TILE_FACE, |x, y| {
            ((6..50).contains(&x) && (6..50).contains(&y)).then_some(GREEN)
        });
        for size in scaled(&without_tile(&icon)) {
            for pixel in size.pixels() {
                let [r, g, b, a] = pixel.0;
                assert!(r <= a && g <= a && b <= a);
            }
        }
    }
}
