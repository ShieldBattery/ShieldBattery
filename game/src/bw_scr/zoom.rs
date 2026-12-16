//! What a zoom keeps where it is on the screen.
//!
//! The game takes every step of a zoom through `update_game_screen_size`, keeping the map point
//! under the pointer where it is. The hook on it (in `patching`) moves the view again where a spot
//! picked for it is to stay put instead: the place picked on the minimap, or the unit followed.

use crate::bw;

use super::BwScr;

/// What a zoom keeps from one of its steps to the next.
#[derive(Default)]
pub(super) struct ZoomHold {
    /// The place last picked on the minimap, and the spot of the view it showed at.
    picked: Option<(bw::Point, (f32, f32))>,
    /// The top left corner, unrounded, the last zoom step aimed the view at, and where that left
    /// the view.
    aimed: Option<((f32, f32), (u32, u32))>,
}

impl ZoomHold {
    /// The spot of the view, as shares of its width and height, where the place `pick` picked on
    /// the minimap showed once the view moved to it, worked out the first time it is asked for: the
    /// view `size` map pixels across and down, its top left corner going no further right and down
    /// than `max`.
    ///
    /// It is kept as that spot rather than as the place, as the game's own zoom keeps a spot of the
    /// screen: a view scrolled away since zooms about the same spot.
    fn picked_spot(&mut self, pick: bw::Point, size: (u32, u32), max: (u32, u32)) -> (f32, f32) {
        match self.picked {
            Some((picked, spot)) if picked == pick => spot,
            _ => {
                let spot = spot_shown_at((f32::from(pick.x), f32::from(pick.y)), size, max);
                self.picked = Some((pick, spot));
                spot
            }
        }
    }

    /// Where a zoom step moves the view's top left corner from, `corner` being where it is: where
    /// the last step aimed it, unrounded, while the view is still where that step left it.
    ///
    /// Every step puts the corner on whole pixels, and steps taken from there would each lose what
    /// the rounding moved it by, more of the way with every step.
    fn start(&self, corner: (u32, u32)) -> (f32, f32) {
        match self.aimed {
            Some((aim, left_at)) if left_at == corner => aim,
            _ => (corner.0 as f32, corner.1 as f32),
        }
    }
}

impl BwScr {
    /// The spot of the view, as shares of its width and height, that a zoom step keeps showing the
    /// same place at, where that is not the one under the pointer as the game keeps: the view
    /// showing `size` map pixels across and down from its top left corner at `corner`, which goes
    /// no further right and down than `max`.
    ///
    /// After a press on the minimap, and as a drag begun there moves the view, that is where the
    /// place picked showed once the view moved to it, until the pointer is back over the map: the
    /// game keeps the spot the pointer was last at over the map instead. And while a unit follow
    /// has the view, it is where the unit followed shows, so the zoom is about the unit.
    pub(super) unsafe fn zoom_spot(
        &self,
        corner: (u32, u32),
        size: (u32, u32),
        max: (u32, u32),
    ) -> Option<(f32, f32)> {
        unsafe {
            let pick = *self.minimap_pick.lock();
            let mut hold = self.zoom_hold.lock();
            if let Some(pick) = pick {
                return Some(hold.picked_spot(pick, size, max));
            }
            hold.picked = None;
            drop(hold);
            let followed = self
                .followed_unit
                .lock()
                .as_ref()
                .filter(|follow| follow.has_view(corner))
                .map(|follow| follow.unique_id)?;
            let unit = self
                .unit_array()?
                .get_by_unique_id(followed)
                .filter(|unit| !unit.is_hidden())?;
            let position = unit.position();
            Some(spot_of(
                (f32::from(position.x), f32::from(position.y)),
                corner,
                size,
            ))
        }
    }

    /// Takes a zoom step from `old` to `new` map pixels across and down for `spot` to keep showing
    /// the same place: moves the view's top left corner from `corner`, kept within `max`, and notes
    /// where the step aimed it for the zoom's next step.
    pub(super) unsafe fn zoom_view(
        &self,
        spot: (f32, f32),
        corner: (u32, u32),
        old: (u32, u32),
        new: (u32, u32),
        max: (u32, u32),
    ) {
        unsafe {
            let start = self.zoom_hold.lock().start(corner);
            let aim = zoomed_corner(spot, start, old, new, max);
            (self.move_screen)(aim.0.round() as u32, aim.1.round() as u32);
            self.zoom_hold.lock().aimed = Some((aim, self.screen_position()));
        }
    }
}

/// Whether `update_game_screen_size(zoom)`, with the zoom at `old_zoom` before it, changed the
/// view's width from `old_width` to `new_width` without zooming: a switch between SD and HD or 4:3
/// and 16:9.
///
/// A zoom step changes the width too, but there the game keeps the map point under the pointer in
/// place, which moving the view to keep its center would undo.
pub(super) fn is_aspect_switch(old_zoom: f32, zoom: f32, old_width: u32, new_width: u32) -> bool {
    old_width != new_width && zoom == old_zoom
}

/// The spot of a view `size` map pixels across and down, as shares of its width and height, where
/// `place` shows once the view has moved to it: the middle, unless that would take the view's top
/// left corner past 0 or `max`.
fn spot_shown_at(place: (f32, f32), size: (u32, u32), max: (u32, u32)) -> (f32, f32) {
    let axis = |place: f32, size: u32, max: u32| {
        if size == 0 {
            return 0.5;
        }
        let corner = (place - size as f32 / 2.0).clamp(0.0, max as f32);
        ((place - corner) / size as f32).clamp(0.0, 1.0)
    };
    (axis(place.0, size.0, max.0), axis(place.1, size.1, max.1))
}

/// The spot of a view showing `size` map pixels across and down from its top left corner at
/// `corner` where `place` shows, as shares of its width and height, kept to the view.
fn spot_of(place: (f32, f32), corner: (u32, u32), size: (u32, u32)) -> (f32, f32) {
    let axis = |place: f32, corner: u32, size: u32| {
        if size == 0 {
            return 0.5;
        }
        ((place - corner as f32) / size as f32).clamp(0.0, 1.0)
    };
    (
        axis(place.0, corner.0, size.0),
        axis(place.1, corner.1, size.1),
    )
}

/// Where the view's top left corner goes from `corner` for the spot `spot` of the view, as shares
/// of its width and height, to keep showing the same place through a zoom from `old` to `new` map
/// pixels across and down.
///
/// Moved first and only then kept within `max`, the furthest right and down the corner may go:
/// clamped first, a view at the map's edge would land beside the place.
fn zoomed_corner(
    spot: (f32, f32),
    corner: (f32, f32),
    old: (u32, u32),
    new: (u32, u32),
    max: (u32, u32),
) -> (f32, f32) {
    let axis = |spot: f32, corner: f32, old: u32, new: u32, max: u32| {
        (corner + spot * (old as f32 - new as f32)).clamp(0.0, max as f32)
    };
    (
        axis(spot.0, corner.0, old.0, new.0, max.0),
        axis(spot.1, corner.1, old.1, new.1, max.1),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIDDLE: (f32, f32) = (0.5, 0.5);
    const ROOM: (u32, u32) = (8000, 8000);

    fn point(x: i16, y: i16) -> bw::Point {
        bw::Point { x, y }
    }

    #[test]
    fn a_resize_that_keeps_the_zoom_is_an_aspect_switch() {
        // 4:3 to 16:9 at the default zoom, and back while zoomed out.
        assert!(is_aspect_switch(1.0, 1.0, 640, 853));
        assert!(is_aspect_switch(0.8, 0.8, 1066, 800));
        // The console being shown or hidden keeps the width.
        assert!(!is_aspect_switch(1.0, 1.0, 853, 853));
    }

    #[test]
    fn a_zoom_step_is_not_an_aspect_switch() {
        // Each step of a wheel zoom changes the width with the zoom, and the game moves the view
        // to keep the map point under the pointer in place, which a centering fix would undo.
        assert!(!is_aspect_switch(1.0, 0.95, 853, 898));
        assert!(!is_aspect_switch(0.8, 0.85, 1066, 1004));
    }

    #[test]
    fn a_place_picked_shows_in_the_middle_unless_the_maps_edge_is_in_the_way() {
        assert_eq!(
            spot_shown_at((2000.0, 2000.0), (800, 480), (3296, 3616)),
            MIDDLE
        );
        // Near the map's top left corner the view goes no further than the corner, so the place
        // shows a quarter of the way in.
        assert_eq!(
            spot_shown_at((200.0, 120.0), (800, 480), (3296, 3616)),
            (0.25, 0.25)
        );
        // And at its bottom right corner, at the view's bottom right.
        let spot = spot_shown_at((4095.0, 4095.0), (800, 480), (3296, 3616));
        assert!(spot.0 > 0.99 && spot.1 > 0.99, "{spot:?}");
    }

    #[test]
    fn a_unit_followed_is_zoomed_about_where_it_shows() {
        // Followed in the open, the unit is in the middle of the view.
        assert_eq!(spot_of((1426.5, 1040.0), (1000, 800), (853, 480)), MIDDLE);
        // At the map's bottom right corner the view stops short of centering it.
        assert_eq!(
            spot_of((4000.0, 3880.0), (3296, 3616), (800, 480)),
            (0.88, 0.55)
        );
    }

    #[test]
    fn a_zoom_keeps_the_spot_showing_the_same_place() {
        // Zooming out by 100 map pixels across and 60 down about the middle, and back in.
        let aim = zoomed_corner(MIDDLE, (1000.0, 800.0), (853, 480), (953, 540), ROOM);
        assert_eq!(aim, (950.0, 770.0));
        let aim = zoomed_corner(MIDDLE, aim, (953, 540), (853, 480), ROOM);
        assert_eq!(aim, (1000.0, 800.0));
        // A spot a quarter of the way across and three quarters down: zooming in by 100 across and
        // 60 down takes a quarter of the 100 off the left and three quarters of the 60 off the top.
        let aim = zoomed_corner((0.25, 0.75), (1000.0, 800.0), (800, 480), (700, 420), ROOM);
        assert_eq!(aim, (1025.0, 845.0));
    }

    #[test]
    fn a_zoom_at_the_maps_edges_keeps_the_view_on_the_map() {
        // Zooming out at the top left corner of the map.
        let aim = zoomed_corner(MIDDLE, (10.0, 20.0), (853, 480), (953, 540), (3000, 3000));
        assert_eq!(aim, (0.0, 0.0));
        // And at its bottom right, on a map 4096 by 4096 with no room past its bottom edge: the
        // corner moves out by half the growth, then back within the new bounds.
        let aim = zoomed_corner(
            MIDDLE,
            (3243.0, 3616.0),
            (853, 480),
            (953, 540),
            (3143, 3556),
        );
        assert_eq!(aim, (3143.0, 3556.0));
    }

    #[test]
    fn a_place_picked_is_zoomed_about_at_the_spot_it_showed_at_wherever_the_view_went_since() {
        let mut hold = ZoomHold::default();
        let max = (3296, 3616);
        // Picked near the top left corner, where it shows a quarter of the way into the view.
        let spot = hold.picked_spot(point(200, 120), (800, 480), max);
        assert_eq!(spot, (0.25, 0.25));
        // The view is scrolled away, and zoomed: the same spot of the view keeps its place.
        assert_eq!(hold.picked_spot(point(200, 120), (700, 420), max), spot);
        // A new pick is worked out afresh.
        assert_eq!(hold.picked_spot(point(2000, 2000), (700, 420), max), MIDDLE);
    }

    /// Takes the view's top left corner from `corner` through a zoom about `spot` over `sizes`,
    /// rounding it to whole pixels after every step as the game keeps it, as the hook does.
    /// Returns the corner the view ends at.
    fn zoom_through(
        hold: &mut ZoomHold,
        spot: (f32, f32),
        mut corner: (u32, u32),
        sizes: &[(u32, u32)],
    ) -> (u32, u32) {
        for pair in sizes.windows(2) {
            let aim = zoomed_corner(spot, hold.start(corner), pair[0], pair[1], ROOM);
            corner = (aim.0.round() as u32, aim.1.round() as u32);
            hold.aimed = Some((aim, corner));
        }
        corner
    }

    #[test]
    fn a_zoom_over_many_small_steps_does_not_drift() {
        // A tenth more of the map shown over 125 frames: each step moves the corner by less than a
        // fifth of a pixel, which a corner rounded to whole pixels at every step would never move.
        let sizes: Vec<(u32, u32)> = (0..=125)
            .map(|step| (853 + 85 * step / 125, 480 + 48 * step / 125))
            .collect();
        let mut hold = ZoomHold::default();
        let corner = zoom_through(&mut hold, (0.25, 0.25), (1000, 800), &sizes);
        // A quarter of the 85 and the 48 the view grew by.
        assert!((corner.0 as f32 - 978.75).abs() <= 0.5, "{corner:?}");
        assert!((corner.1 as f32 - 788.0).abs() <= 0.5, "{corner:?}");
    }

    #[test]
    fn a_view_moved_between_steps_is_zoomed_from_where_it_is() {
        let mut hold = ZoomHold::default();
        let corner = zoom_through(&mut hold, MIDDLE, (1000, 800), &[(853, 480), (873, 492)]);
        // The watcher scrolls right by 50 pixels before the next step.
        let moved = (corner.0 + 50, corner.1);
        assert_eq!(hold.start(moved), (moved.0 as f32, moved.1 as f32));
    }
}
