//! How many pixels a point is, and keeping the chrome's lines crisp at any scale.
//!
//! The overlay is laid out in points, and a screen is [`REFERENCE_HEIGHT`] of them tall: ten ninths
//! of a pixel to the point at 1080p, and a third more than that at 1440p. The player's size setting
//! is a factor over that, which is never allowed to leave the screen with fewer points than
//! [`SMALLEST_SCREEN`], the smallest screen the layout is made for.
//!
//! A line one point wide is nearly one and a half pixels wide at 1440p, which no screen can draw: it
//! covers one pixel row whole and half of the next, and every border reads soft. So a hairline is
//! drawn one physical pixel wide at every scale, the way a browser draws a one-pixel border on a
//! high-density screen. egui already puts rect edges and line positions on whole pixels; a
//! whole-pixel width is what lets the line land on exactly one row of them.

use egui::epaint::{ClippedShape, Shape, Stroke};
use egui::{Context, Vec2, vec2};

use crate::kit::theme;

/// The screen height, in pixels, at which a point is one pixel, and so how many points tall every
/// taller screen is at the default size.
///
/// It is nine tenths of 1080, which a 1080p screen is best served by on three counts:
/// - The stats panels' 19-point numbers come out at just over 21 pixels, where hinting sets them 15
///   pixels tall. Under 21 they are set 13 tall, as they are at a pixel to the point.
/// - A 16:9 replay still has room for production, control groups and the selection panel in one row
///   along the bottom edge ([`crate::observer`]'s `ROW_WIDTH`). With a point half a percent larger
///   it has not.
/// - At the 90% size a point is exactly a pixel.
pub const REFERENCE_HEIGHT: f32 = 972.0;

/// The fewest points across a screen narrower than 16:10 is given. The surfaces along the edges are
/// laid out for a wide screen, and at a point to the pixel a 4:3 one leaves them crowding each
/// other out of it.
pub const NARROW_MIN_WIDTH: f32 = 1600.0;

/// The narrowest aspect ratio the overlay is laid out at without being scaled down for its width.
const WIDE_ENOUGH_ASPECT: f32 = 16.0 / 10.0;

/// The smallest screen, in points, the overlay is made to fit: a 720p one at a point to the pixel.
/// A larger point leaves fewer of them on the screen, so scaling the overlay up stops at whichever
/// of the screen's sides reaches this first. Past it, the surfaces that never give way (the
/// matchup, the selection panel, the playback controls and the dialogs) no longer fit beside one
/// another.
pub const SMALLEST_SCREEN: Vec2 = vec2(1280.0, 720.0);

/// The sizes a player can pick for the overlay, in percent of the default size. Larger than the
/// largest of them, the panels a watcher reads crowd the game they are about out of a 1080p screen.
pub const SIZE_PERCENTS: [u32; 4] = [80, 90, 100, 110];

/// The size a player who has picked nothing gets.
pub const DEFAULT_SIZE_PERCENT: u32 = 100;

/// How many pixels a point covers on a screen `width` x `height` pixels, with the overlay drawn at
/// `size_percent` of the default size.
///
/// A point is a pixel at [`REFERENCE_HEIGHT`] lines and proportionally more on a taller screen, so
/// the overlay keeps its size relative to the screen. A shorter screen keeps a point to a pixel
/// rather than shrinking text past reading, unless it is narrower than 16:10: that one is scaled
/// down until it has [`NARROW_MIN_WIDTH`] points across.
///
/// The size then multiplies that, kept within the smallest and largest of [`SIZE_PERCENTS`]. It
/// never takes the screen below [`SMALLEST_SCREEN`] in points, unless the screen alone already
/// does: a screen that small keeps the size it has at 100%.
pub fn pixels_per_point(width: f32, height: f32, size_percent: u32) -> f32 {
    if width <= 0.0 || height <= 0.0 {
        return 1.0;
    }
    let by_height = (height / REFERENCE_HEIGHT).max(1.0);
    let fit = if width >= height * WIDE_ENOUGH_ASPECT {
        by_height
    } else {
        by_height.min(width / NARROW_MIN_WIDTH)
    };
    let size = size_percent.clamp(SIZE_PERCENTS[0], SIZE_PERCENTS[SIZE_PERCENTS.len() - 1]);
    // A factor rather than a multiply and a divide, so 100% is exactly the screen's own size.
    let wanted = fit * (size as f32 / 100.0);
    let room = (width / SMALLEST_SCREEN.x).min(height / SMALLEST_SCREEN.y);
    wanted.min(room.max(fit))
}

/// The largest of [`SIZE_PERCENTS`] that draws the overlay any larger than the one before it on a
/// screen `width` x `height` pixels. Every size past it is held to the same size by
/// [`SMALLEST_SCREEN`], so picking one of those changes nothing on this screen.
pub fn largest_size_percent(width: f32, height: f32) -> u32 {
    let at = |percent: u32| pixels_per_point(width, height, percent);
    let mut largest = SIZE_PERCENTS[0];
    for pair in SIZE_PERCENTS.windows(2) {
        // A hair over the one before rather than any amount over it, as the screen's size in
        // pixels is read back from its size in points, which leaves the ceiling a rounding error
        // either side of where it really is.
        if at(pair[1]) > at(pair[0]) * 1.001 {
            largest = pair[1];
        }
    }
    largest
}

/// [`largest_size_percent`] for the screen `ctx` is drawn on.
pub fn largest_size_percent_on(ctx: &Context) -> u32 {
    let pixels = ctx.viewport_rect().size() * ctx.pixels_per_point();
    largest_size_percent(pixels.x, pixels.y)
}

/// Narrows every stroke in `shapes` that is one [`theme::HAIRLINE`] wide to one physical pixel at
/// `pixels_per_point`. A host calls this on a pass's shapes just before tessellating them.
pub fn crisp_hairlines(shapes: &mut [ClippedShape], pixels_per_point: f32) {
    if pixels_per_point <= 1.0 {
        return;
    }
    let pixel = 1.0 / pixels_per_point;
    for clipped in shapes {
        crisp_shape(&mut clipped.shape, pixel);
    }
}

fn crisp_shape(shape: &mut Shape, pixel: f32) {
    let crisp = |width: &mut f32| {
        if *width == theme::HAIRLINE {
            *width = pixel;
        }
    };
    let crisp_stroke = |stroke: &mut Stroke| crisp(&mut stroke.width);
    match shape {
        Shape::Vec(shapes) => {
            for shape in shapes {
                crisp_shape(shape, pixel);
            }
        }
        Shape::Circle(circle) => crisp_stroke(&mut circle.stroke),
        Shape::Ellipse(ellipse) => crisp_stroke(&mut ellipse.stroke),
        Shape::LineSegment { stroke, .. } => crisp_stroke(stroke),
        Shape::Path(path) => crisp(&mut path.stroke.width),
        Shape::Rect(rect) => crisp_stroke(&mut rect.stroke),
        Shape::Noop
        | Shape::Text(_)
        | Shape::Mesh(_)
        | Shape::QuadraticBezier(_)
        | Shape::CubicBezier(_)
        | Shape::Callback(_) => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unscaled(width: f32, height: f32) -> f32 {
        pixels_per_point(width, height, DEFAULT_SIZE_PERCENT)
    }

    #[test]
    fn a_point_is_a_pixel_up_to_the_reference_height_and_narrow_screens_are_scaled_for_width() {
        assert_eq!(unscaled(1920.0, 1080.0), 1080.0 / 972.0);
        assert_eq!(unscaled(2560.0, 1440.0), 1440.0 / 972.0);
        assert_eq!(unscaled(3840.0, 2160.0), 2160.0 / 972.0);
        assert_eq!(unscaled(1728.0, 1080.0), 1080.0 / 972.0);
        assert_eq!(unscaled(1728.0, 972.0), 1.0);
        assert_eq!(unscaled(1600.0, 900.0), 1.0);
        assert_eq!(unscaled(1280.0, 720.0), 1.0);
        assert_eq!(unscaled(1440.0, 1080.0), 0.9);
        assert_eq!(unscaled(1280.0, 960.0), 0.8);
        assert_eq!(unscaled(1600.0, 1200.0), 1.0);
        assert_eq!(unscaled(0.0, 0.0), 1.0);
    }

    #[test]
    fn the_size_scales_the_screens_own_size() {
        assert_eq!(pixels_per_point(1920.0, 1080.0, 90), 1.0);
        assert_eq!(pixels_per_point(1600.0, 900.0, 110), 1.1);
        assert_eq!(pixels_per_point(2560.0, 1440.0, 80), 1440.0 / 972.0 * 0.8);
        assert_eq!(pixels_per_point(1280.0, 720.0, 80), 0.8);
        // Past the ends of the range are the ends of the range.
        assert_eq!(pixels_per_point(1600.0, 900.0, 300), 1.1);
        assert_eq!(pixels_per_point(1600.0, 900.0, 10), 0.8);
    }

    #[test]
    fn scaling_up_stops_at_the_smallest_screen() {
        assert_eq!(
            pixels_per_point(1366.0, 768.0, 110),
            768.0 / SMALLEST_SCREEN.y
        );
        // A screen with no more points than that has no room to give, and keeps its size.
        assert_eq!(pixels_per_point(1280.0, 720.0, 110), 1.0);
    }

    #[test]
    fn the_largest_size_is_the_last_one_with_room_to_grow() {
        assert_eq!(largest_size_percent(1920.0, 1080.0), 110);
        assert_eq!(largest_size_percent(3840.0, 2160.0), 110);
        assert_eq!(largest_size_percent(1600.0, 900.0), 110);
        assert_eq!(largest_size_percent(1280.0, 960.0), 110);
        // Held short of the size it was asked for, it is still larger than the one before.
        assert_eq!(largest_size_percent(1366.0, 768.0), 110);
        // A screen already at its fewest points has nothing past the default size.
        assert_eq!(largest_size_percent(1280.0, 720.0), 100);
    }

    use egui::{Color32, Rect, pos2};

    fn line(width: f32) -> ClippedShape {
        ClippedShape {
            clip_rect: Rect::EVERYTHING,
            shape: Shape::line_segment(
                [pos2(0.0, 0.0), pos2(10.0, 0.0)],
                Stroke::new(width, Color32::WHITE),
            ),
        }
    }

    fn width(shape: &ClippedShape) -> f32 {
        match &shape.shape {
            Shape::LineSegment { stroke, .. } => stroke.width,
            _ => unreachable!(),
        }
    }

    #[test]
    fn a_hairline_is_one_pixel_at_any_scale() {
        let mut shapes = [line(theme::HAIRLINE), line(2.0)];
        crisp_hairlines(&mut shapes, 1440.0 / 1080.0);
        assert_eq!(width(&shapes[0]) * 1440.0 / 1080.0, 1.0);
        // A deliberately heavier line keeps the weight it was drawn with.
        assert_eq!(width(&shapes[1]), 2.0);
    }

    #[test]
    fn nothing_moves_where_a_point_is_a_pixel() {
        let mut shapes = [line(theme::HAIRLINE)];
        crisp_hairlines(&mut shapes, 1.0);
        assert_eq!(width(&shapes[0]), theme::HAIRLINE);
    }
}
