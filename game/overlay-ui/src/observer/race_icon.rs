//! The race icons ShieldBattery draws everywhere else a race is shown: the hydralisk, the marine,
//! the zealot and the question mark of a random pick.
//!
//! They are the web client's own SVGs, rasterized here rather than tessellated: egui fills convex
//! paths only, and every one of these is concave. Each is rendered at exactly the number of physical
//! pixels it is drawn at and drawn on whole pixels, so its edges are the rasterizer's anti-aliasing
//! and nothing else, and the same pixels come out of the preview and the game.
//!
//! The icons are drawn to sit centered in their own frames, so nothing here moves or sizes one race's
//! icon differently from another's.

use std::cmp::Ordering;
use std::collections::HashMap;

use egui::epaint::Vertex;
use egui::{
    Color32, ColorImage, Context, Id, Mesh, Painter, Pos2, Rect, Shape, TextureHandle,
    TextureOptions, Vec2, pos2,
};
use resvg::{tiny_skia, usvg};

use super::RaceView;

const ZERG_SVG: &str = include_str!("../../../../client/icons/starcraft/hydra_24px.svg");
const TERRAN_SVG: &str = include_str!("../../../../client/icons/starcraft/marine_24px.svg");
const PROTOSS_SVG: &str = include_str!("../../../../client/icons/starcraft/zealot_24px.svg");

const RANDOM_SVG: &str = include_str!("../../../../client/icons/starcraft/random_24px.svg");

fn svg(race: RaceView) -> &'static str {
    match race {
        RaceView::Zerg => ZERG_SVG,
        RaceView::Terran => TERRAN_SVG,
        RaceView::Protoss => PROTOSS_SVG,
        RaceView::Random => RANDOM_SVG,
    }
}

/// How much of each pixel of a `pixels`-square raster `race`'s icon covers, row by row, with the
/// icon's frame filling the square. Empty if the SVG fails to parse, which would be a broken build
/// rather than anything a game can cause.
fn coverage(race: RaceView, pixels: u32) -> Vec<u8> {
    let Ok(tree) = usvg::Tree::from_str(svg(race), &usvg::Options::default()) else {
        return Vec::new();
    };
    let Some(mut pixmap) = tiny_skia::Pixmap::new(pixels, pixels) else {
        return Vec::new();
    };
    let frame = tree.size();
    let scale = pixels as f32 / frame.width().max(frame.height());
    let transform = tiny_skia::Transform::from_scale(scale, scale);
    resvg::render(&tree, transform, &mut pixmap.as_mut());
    pixmap.pixels().iter().map(|pixel| pixel.alpha()).collect()
}

/// The rasterized icons uploaded so far, by race and by the physical size they were drawn at.
///
/// A size is only ever drawn at one scale for as long as the screen keeps its resolution, so the
/// cache holds a handful of entries and is simply emptied should it ever outgrow that, rather than
/// keeping every size a run of resolution changes has asked for.
#[derive(Clone, Default)]
struct IconCache {
    textures: HashMap<(RaceView, u32), TextureHandle>,
}

/// How many textures the cache keeps before it is emptied: every race at the three chip sizes the
/// panels use, with room to spare.
const CACHE_LIMIT: usize = 16;

fn texture(ctx: &Context, race: RaceView, pixels: u32) -> TextureHandle {
    let id = Id::new("observer::race_icons");
    if let Some(texture) = ctx.data(|data| {
        data.get_temp::<IconCache>(id)
            .and_then(|cache| cache.textures.get(&(race, pixels)).cloned())
    }) {
        return texture;
    }
    // White, with the coverage in alpha, so a tint is the icon's whole color. Straight alpha has
    // no other color to give a texel the icon only partly covers, and premultiplied white is just
    // the coverage again.
    let texels = coverage(race, pixels)
        .into_iter()
        .map(Color32::from_white_alpha)
        .collect::<Vec<_>>();
    let image = if texels.len() == (pixels * pixels) as usize {
        ColorImage::new([pixels as usize, pixels as usize], texels)
    } else {
        ColorImage::filled([1, 1], Color32::TRANSPARENT)
    };
    let texture = ctx.load_texture(
        format!("race-icon-{}-{pixels}", race.label()),
        image,
        TextureOptions::LINEAR,
    );
    ctx.data_mut(|data| {
        let cache = data.get_temp_mut_or_default::<IconCache>(id);
        if cache.textures.len() >= CACHE_LIMIT {
            cache.textures.clear();
        }
        cache.textures.insert((race, pixels), texture.clone());
    });
    texture
}

/// The square a race icon `size` points across is drawn into around `center`: as near that size
/// and that place as whole physical pixels allow at `pixels_per_point`.
///
/// Whole pixels, because the icon is rasterized for exactly the pixels it covers, and a square
/// straddling them would be resampled into a blur. Anything drawn around the icon centers itself
/// on this square rather than on `center`, so it lines up with the icon to the pixel.
pub(crate) fn icon_rect(center: Pos2, size: f32, pixels_per_point: f32) -> Rect {
    let pixels = (size * pixels_per_point).round().max(1.0);
    let corner = (center.to_vec2() * pixels_per_point - Vec2::splat(pixels * 0.5)).round();
    Rect::from_min_size(
        (corner / pixels_per_point).to_pos2(),
        Vec2::splat(pixels / pixels_per_point),
    )
}

/// Paints `race`'s icon in `color` into `rect`, a square from [`icon_rect`].
pub(crate) fn paint_race_icon(painter: &Painter, rect: Rect, race: RaceView, color: Color32) {
    let pixels = (rect.width() * painter.ctx().pixels_per_point()).round() as u32;
    let texture = texture(painter.ctx(), race, pixels.max(1));
    painter.image(
        texture.id(),
        rect,
        Rect::from_min_max(pos2(0.0, 0.0), pos2(1.0, 1.0)),
        color,
    );
}

/// The question mark on the badge of a random pick, one character per pixel, at the two sizes it is
/// drawn by hand.
///
/// Most badges span only a dozen pixels or fewer, where the random icon's own question mark falls
/// between pixels and blurs into the body. Strokes on whole pixels still read as one.
const SMALL_MARK: &[&str] = &["###", "..#", ".##", "...", ".#."];
const LARGE_MARK: &[&str] = &[
    ".###.", "##.##", "...##", "..##.", "..##.", ".....", "..##.",
];

/// The smallest badge the small question mark fits on, and the smallest the large one does, each
/// with a pixel clear all around the mark.
const MIN_BADGE: u32 = 7;
const MIN_LARGE_MARK_BADGE: u32 = 9;

/// The smallest badge that is the random icon itself: from here up its strokes are over two pixels
/// wide, and stay clear without being drawn by hand.
const MIN_ICON_BADGE: u32 = 14;

/// A square of coverage from 0 to 1, row by row: a badge without its keyline.
struct BadgeBody {
    side: u32,
    coverage: Vec<f32>,
}

impl BadgeBody {
    /// The body for a badge near `pixels` across.
    fn new(pixels: u32) -> BadgeBody {
        if pixels >= MIN_ICON_BADGE {
            BadgeBody::from_icon(pixels)
        } else {
            BadgeBody::drawn(pixels)
        }
    }

    /// The random icon, in a frame large enough for the badge in it to stand `pixels` high.
    fn from_icon(pixels: u32) -> BadgeBody {
        // The icon stands 22 units high in its 24 unit frame.
        let side = (pixels as f32 * 24.0 / 22.0).round() as u32;
        let coverage = coverage(RaceView::Random, side)
            .into_iter()
            .map(|alpha| alpha as f32 / 255.0)
            .collect();
        BadgeBody { side, coverage }
    }

    /// The random icon's cut-cornered shape with a question mark on whole pixels in it. The marks
    /// are an odd number of pixels both ways, so the side is too, which centers them exactly.
    fn drawn(pixels: u32) -> BadgeBody {
        let side = (pixels | 1).max(MIN_BADGE);
        let mark = if side >= MIN_LARGE_MARK_BADGE {
            LARGE_MARK
        } else {
            SMALL_MARK
        };
        let left = (side - mark[0].len() as u32) / 2;
        let top = (side - mark.len() as u32) / 2;
        let is_mark = |x: u32, y: u32| {
            let (Some(x), Some(y)) = (x.checked_sub(left), y.checked_sub(top)) else {
                return false;
            };
            mark.get(y as usize)
                .and_then(|row| row.as_bytes().get(x as usize))
                == Some(&b'#')
        };
        let cut = (side as f32 * 0.25).round() as u32;
        let coverage = (0..side * side)
            .map(|index| (index % side, index / side))
            .map(|(x, y)| {
                if is_mark(x, y) {
                    0.0
                } else {
                    octagon_coverage(x, y, side, cut)
                }
            })
            .collect();
        BadgeBody { side, coverage }
    }

    fn at(&self, x: i32, y: i32) -> f32 {
        let side = self.side as i32;
        if x < 0 || y < 0 || x >= side || y >= side {
            return 0.0;
        }
        self.coverage
            .get((y * side + x) as usize)
            .copied()
            .unwrap_or(0.0)
    }

    /// How much of the pixel at (`x`, `y`) the badge covers with its question mark filled in. Its
    /// outline is convex, so whatever has some of the body on both sides of it in its row is inside.
    fn filled_at(&self, x: i32, y: i32) -> f32 {
        let most = |columns: std::ops::RangeInclusive<i32>| {
            columns.map(|column| self.at(column, y)).fold(0.0, f32::max)
        };
        most(0..=x).min(most(x..=self.side as i32))
    }

    /// How much of the pixel at (`x`, `y`) the badge covers, filled in and grown by a pixel.
    fn keyline_at(&self, x: i32, y: i32) -> f32 {
        [(0, 0), (-1, 0), (1, 0), (0, -1), (0, 1)]
            .into_iter()
            .map(|(dx, dy)| self.filled_at(x + dx, y + dy))
            .fold(0.0, f32::max)
    }
}

/// How much of the pixel at (`x`, `y`) a `side`-pixel square with `cut` pixels taken diagonally off
/// each corner covers.
fn octagon_coverage(x: u32, y: u32, side: u32, cut: u32) -> f32 {
    // The cut runs corner to corner through the pixels of one diagonal, which it leaves half of.
    let from_corner = x.min(side - 1 - x) + y.min(side - 1 - y) + 1;
    match from_corner.cmp(&cut) {
        Ordering::Less => 0.0,
        Ordering::Equal => 0.5,
        Ordering::Greater => 1.0,
    }
}

/// How solid the keyline around the badge and the question mark in it are: close to the bar's own
/// dark, so the badge reads as set on the chip rather than as part of the race icon it overlaps.
const BADGE_KEYLINE_ALPHA: f32 = 0.85;

/// The image of a badge near `pixels` across: white, so a tint is its whole color, inside a pixel
/// of keyline in the bar's dark that shows through its question mark.
fn badge_image(pixels: u32) -> ColorImage {
    let body = BadgeBody::new(pixels);
    let side = body.side as i32 + 2;
    let [dark_r, dark_g, dark_b, _] = crate::colors::BLUE10.to_array();
    let mut texels = Vec::with_capacity((side * side) as usize);
    for y in -1..side - 1 {
        for x in -1..side - 1 {
            let keyline = body.keyline_at(x, y) * BADGE_KEYLINE_ALPHA;
            let body = body.at(x, y);
            // The body laid over the keyline, in straight alpha.
            let alpha = body + keyline * (1.0 - body);
            let channel = |dark: u8| {
                if alpha <= 0.0 {
                    return 0;
                }
                let value = (255.0 * body + dark as f32 * keyline * (1.0 - body)) / alpha;
                value.round() as u8
            };
            texels.push(Color32::from_rgba_unmultiplied(
                channel(dark_r),
                channel(dark_g),
                channel(dark_b),
                (alpha * 255.0).round() as u8,
            ));
        }
    }
    ColorImage::new([side as usize, side as usize], texels)
}

/// The badge textures uploaded so far, by the size in pixels they were asked for at.
#[derive(Clone, Default)]
struct BadgeCache {
    textures: HashMap<u32, TextureHandle>,
}

/// How many badge textures the cache keeps before it is emptied: the badge at the three chip sizes,
/// with room to spare.
const BADGE_CACHE_LIMIT: usize = 8;

fn badge_texture(ctx: &Context, pixels: u32) -> TextureHandle {
    let id = Id::new("observer::random_badge");
    if let Some(texture) = ctx.data(|data| {
        data.get_temp::<BadgeCache>(id)
            .and_then(|cache| cache.textures.get(&pixels).cloned())
    }) {
        return texture;
    }
    let texture = ctx.load_texture(
        format!("random-badge-{pixels}"),
        badge_image(pixels),
        TextureOptions::NEAREST,
    );
    ctx.data_mut(|data| {
        let cache = data.get_temp_mut_or_default::<BadgeCache>(id);
        if cache.textures.len() >= BADGE_CACHE_LIMIT {
            cache.textures.clear();
        }
        cache.textures.insert(pixels, texture.clone());
    });
    texture
}

/// Paints the badge of a random pick in `color` around `center`, with a body near `size` points
/// across. The keyline takes `color`'s alpha too, so the badge fades with the chip it is on.
pub(crate) fn paint_random_badge(painter: &Painter, center: Pos2, size: f32, color: Color32) {
    let pixels_per_point = painter.ctx().pixels_per_point();
    let pixels = (size * pixels_per_point).round().max(1.0) as u32;
    let texture = badge_texture(painter.ctx(), pixels);
    // Drawn at the texture's own size, which is not quite the size asked for, so its pixels are the
    // screen's.
    let side = texture.size()[0] as f32 / pixels_per_point;
    painter.image(
        texture.id(),
        icon_rect(center, side, pixels_per_point),
        Rect::from_min_max(pos2(0.0, 0.0), pos2(1.0, 1.0)),
        color,
    );
}

/// Paints `race`'s icon into `rect`, a square from [`icon_rect`], tinted by `color` at each point
/// of it: for an icon that fades out across its own extent rather than ending at its edges.
///
/// The tint is sampled on a grid over the square and blended between the samples, so it has to
/// change smoothly; a grid a sixteenth of the icon across follows any falloff that does.
pub(crate) fn paint_race_icon_shaded(
    painter: &Painter,
    rect: Rect,
    race: RaceView,
    color: impl Fn(Pos2) -> Color32,
) {
    const STEPS: u32 = 16;
    let pixels = (rect.width() * painter.ctx().pixels_per_point()).round() as u32;
    let texture = texture(painter.ctx(), race, pixels.max(1));
    let mut mesh = Mesh::with_texture(texture.id());
    for row in 0..=STEPS {
        for column in 0..=STEPS {
            let uv = pos2(column as f32, row as f32) / STEPS as f32;
            let position = rect.min + uv.to_vec2() * rect.size();
            mesh.vertices.push(Vertex {
                pos: position,
                uv,
                color: color(position),
            });
        }
    }
    let stride = STEPS + 1;
    for row in 0..STEPS {
        for column in 0..STEPS {
            let corner = row * stride + column;
            mesh.add_triangle(corner, corner + 1, corner + stride);
            mesh.add_triangle(corner + 1, corner + stride + 1, corner + stride);
        }
    }
    painter.add(Shape::mesh(mesh));
}

#[cfg(test)]
mod tests {
    use egui::vec2;

    use super::*;

    /// The middle of the box an icon's coverage fills and the middle of its weight, in fractions of
    /// the square.
    struct Measure {
        outline: Vec2,
        weight: Vec2,
    }

    fn measure(coverage: &[u8], pixels: u32) -> Measure {
        let mut min = Vec2::splat(f32::MAX);
        let mut max = Vec2::splat(f32::MIN);
        let mut sum = Vec2::ZERO;
        let mut total = 0.0;
        for (index, &alpha) in coverage.iter().enumerate() {
            if alpha == 0 {
                continue;
            }
            let x = (index as u32 % pixels) as f32;
            let y = (index as u32 / pixels) as f32;
            min = min.min(vec2(x, y));
            max = max.max(vec2(x + 1.0, y + 1.0));
            let weight = alpha as f32 / 255.0;
            sum += vec2(x + 0.5, y + 0.5) * weight;
            total += weight;
        }
        let side = pixels as f32;
        Measure {
            outline: (min + max) * 0.5 / side,
            weight: sum / total / side,
        }
    }

    #[test]
    fn every_icon_sits_whole_inside_its_frame() {
        // Large enough that the margin an icon keeps in its frame is whole pixels.
        let pixels = 240;
        for race in RaceView::ALL {
            let coverage = coverage(race, pixels);
            assert_eq!(coverage.len(), (pixels * pixels) as usize, "{race:?}");
            assert!(coverage.iter().any(|&alpha| alpha > 0), "{race:?}");
            let last = pixels - 1;
            let on_edge = coverage.iter().enumerate().any(|(index, &alpha)| {
                let (x, y) = (index as u32 % pixels, index as u32 / pixels);
                alpha > 0 && (x == 0 || y == 0 || x == last || y == last)
            });
            assert!(!on_edge, "{race:?} is clipped");
        }
    }

    #[test]
    fn every_icon_is_centered_in_its_frame() {
        // Halfway between the middle of an icon's outline and the middle of its weight is about
        // where an eye puts its middle: the outline alone ignores that a thin limb weighs less than
        // a body, and the weight alone pushes a lone limb out to the rim.
        let pixels = 480;
        for race in RaceView::ALL {
            let measure = measure(&coverage(race, pixels), pixels);
            let middle = (measure.outline + measure.weight) * 0.5;
            let off = (middle - Vec2::splat(0.5)).abs();
            assert!(off.x < 0.04 && off.y < 0.04, "{race:?} is {off:?} off");
        }
    }

    #[test]
    fn an_icon_square_lands_on_whole_pixels_around_its_center() {
        for pixels_per_point in [1.0, 900.0 / 1080.0, 1440.0 / 1080.0, 2.0] {
            for center in [pos2(289.0, 23.5), pos2(1631.3, 62.71), pos2(49.5, 115.25)] {
                for size in [15.12, 18.48, 21.84] {
                    let rect = icon_rect(center, size, pixels_per_point);
                    let corner = rect.min.to_vec2() * pixels_per_point;
                    let side = rect.width() * pixels_per_point;
                    for value in [corner.x, corner.y, side] {
                        assert!(
                            (value - value.round()).abs() < 1e-3,
                            "{value} at {center:?}"
                        );
                    }
                    assert!((side - size * pixels_per_point).abs() <= 0.5);
                    let drift = (rect.center() - center) * pixels_per_point;
                    assert!(drift.x.abs() <= 0.5 + 1e-3 && drift.y.abs() <= 0.5 + 1e-3);
                }
            }
        }
    }

    #[test]
    fn a_badge_is_near_the_size_asked_for() {
        for pixels in MIN_BADGE..=64 {
            let side = BadgeBody::new(pixels).side;
            let allowed = if pixels >= MIN_ICON_BADGE {
                (pixels as f32 * 0.1).ceil() as u32
            } else {
                1
            };
            assert!(side.abs_diff(pixels) <= allowed, "{pixels}: {side}");
        }
        assert_eq!(BadgeBody::new(1).side, MIN_BADGE);
    }

    #[test]
    fn a_drawn_badges_mark_is_centered_and_crisp() {
        for pixels in 1..MIN_ICON_BADGE {
            let body = BadgeBody::new(pixels);
            let last = body.side as i32 - 1;
            let mark = (0..=last)
                .flat_map(|y| (0..=last).map(move |x| (x, y)))
                .filter(|&(x, y)| body.filled_at(x, y) == 1.0 && body.at(x, y) < 1.0)
                .collect::<Vec<_>>();
            assert!(!mark.is_empty(), "{pixels}");
            assert!(
                mark.iter().all(|&(x, y)| body.at(x, y) == 0.0),
                "{pixels}: the body bleeds into the mark"
            );
            let columns = mark.iter().map(|&(x, _)| x);
            let rows = mark.iter().map(|&(_, y)| y);
            let (left, right) = (columns.clone().min().unwrap(), columns.max().unwrap());
            let (top, bottom) = (rows.clone().min().unwrap(), rows.max().unwrap());
            assert_eq!(left, last - right, "{pixels}");
            assert_eq!(top, last - bottom, "{pixels}");
            assert!(left >= 1 && top >= 1, "{pixels}");
        }
    }

    #[test]
    fn a_badges_keyline_backs_all_of_it() {
        // The race icon underneath must not show through the question mark, however wide it is.
        for pixels in 1..=64 {
            let body = BadgeBody::new(pixels);
            let middle = body.side as i32 / 2;
            for y in 0..body.side as i32 {
                for x in 0..body.side as i32 {
                    assert!(body.keyline_at(x, y) >= body.at(x, y), "{pixels}: {x}, {y}");
                }
            }
            for offset in -middle / 2..=middle / 2 {
                assert_eq!(body.keyline_at(middle, middle + offset), 1.0, "{pixels}");
                assert_eq!(body.keyline_at(middle + offset, middle), 1.0, "{pixels}");
            }
        }
    }
}
