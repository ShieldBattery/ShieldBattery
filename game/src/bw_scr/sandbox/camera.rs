//! Where the person looks over a scenario's runs.
//!
//! Recording the reference run and trying an attempt keep a track of the view's centre: a key at
//! each frame of the run the view moved on (see [`Track`]). Watching the reference run and reviewing
//! an attempt follow the run's own track, moving the view to where the person who made the run
//! looked. The person moving the view themselves stops following, until they ask for it again
//! (see [`follow`]). A moment watching holds on is brought into view if its marks are off screen
//! (see [`bring_into_view`]).
//!
//! The view is the game's, which nothing of the simulation reads: moving it never changes a run.

use parking_lot::Mutex;

use crate::bw;
use crate::bw_scr::BwScr;
use crate::sandbox_scenario::CameraKey;

/// The most keys a track keeps: past it, every other one is dropped.
pub const MAX_KEYS: usize = 4000;

/// How far apart two keys can be, in frames, for the view to move smoothly between them while it
/// follows: further apart, it moved at once, as a click on the minimap moves it.
const SMOOTH_FRAMES: u32 = 8;

/// How far the view may be from where following last put it, in map pixels, before the person is
/// taken to have moved it: the game puts it on whole pixels, inside the map.
const MOVED_BY_PERSON: i32 = 3;

/// The keys of a run's camera, by frame.
#[derive(Clone, Debug, Default)]
pub struct Track(pub Vec<CameraKey>);

impl Track {
    /// Notes the view centred on `at` on `frame` of the run, if it moved since the last key.
    pub fn note(&mut self, frame: u32, (x, y): (i32, i32)) {
        let keys = &mut self.0;
        match keys.last_mut() {
            Some(last) if (last.x, last.y) == (x, y) => return,
            Some(last) if last.frame >= frame => {
                // A run put back to an earlier frame keeps on from there.
                keys.retain(|key| key.frame < frame);
            }
            _ => (),
        }
        keys.push(CameraKey { frame, x, y });
        if keys.len() > MAX_KEYS {
            let last = keys.len() - 1;
            let mut index = 0;
            keys.retain(|_| {
                let keep = index % 2 == 0 || index == last;
                index += 1;
                keep
            });
        }
    }

    /// Forgets the keys after `frame`, for a run put back to it.
    pub fn cut_after(&mut self, frame: u32) {
        self.0.retain(|key| key.frame <= frame);
    }

    /// Where the view was centred on `frame`, moving smoothly between keys a few frames apart.
    pub fn at(&self, frame: u32) -> Option<(i32, i32)> {
        let keys = &self.0;
        let next = keys.partition_point(|key| key.frame <= frame);
        let key = keys.get(next.checked_sub(1)?)?;
        let Some(after) = keys
            .get(next)
            .filter(|after| after.frame - key.frame <= SMOOTH_FRAMES)
        else {
            return Some((key.x, key.y));
        };
        let t = (frame - key.frame) as f32 / (after.frame - key.frame) as f32;
        let between = |a: i32, b: i32| a + ((b - a) as f32 * t).round() as i32;
        Some((between(key.x, after.x), between(key.y, after.y)))
    }
}

struct Follow {
    /// Whether the view follows the run shown.
    on: bool,
    /// Where following last left the view's centre, which the person moving the view leaves.
    set: Option<(i32, i32)>,
}

static FOLLOW: Mutex<Follow> = Mutex::new(Follow {
    on: false,
    set: None,
});

/// Forgets the following of the game before.
pub(super) fn reset_for_game_init() {
    set_following(false);
}

/// Has the view follow the run shown (`true`), or stay where the person puts it.
pub(super) fn set_following(on: bool) {
    let mut follow = FOLLOW.lock();
    follow.on = on;
    follow.set = None;
}

pub(super) fn is_following() -> bool {
    FOLLOW.lock().on
}

/// The centre of the person's view, in map pixels, kept on the map.
pub(super) unsafe fn view_centre(bw: &BwScr) -> (i32, i32) {
    unsafe {
        let width = bw.game_screen_width_bwpx.resolve() as i32;
        let height = bw.game_screen_height_bwpx.resolve() as i32;
        let (map_width, map_height) = super::authoring::map_pixels(bw);
        (
            (bw.screen_x.resolve() as i32 + width / 2).clamp(0, (map_width - 1).max(0)),
            (bw.screen_y.resolve() as i32 + height / 2).clamp(0, (map_height - 1).max(0)),
        )
    }
}

/// The part of the map the person's view shows, as left, top, right and bottom map pixels.
unsafe fn view_rect(bw: &BwScr) -> (i32, i32, i32, i32) {
    unsafe {
        let left = bw.screen_x.resolve() as i32;
        let top = bw.screen_y.resolve() as i32;
        (
            left,
            top,
            left + bw.game_screen_width_bwpx.resolve() as i32,
            top + bw.game_screen_height_bwpx.resolve() as i32,
        )
    }
}

/// Centres the view on `at` as far as the map lets it, returning where its centre ends up.
unsafe fn move_view(bw: &BwScr, (x, y): (i32, i32)) -> (i32, i32) {
    let clamp = |v: i32| v.clamp(0, i32::from(i16::MAX)) as i16;
    unsafe {
        bw.center_screen(&bw::Point {
            x: clamp(x),
            y: clamp(y),
        });
        view_centre(bw)
    }
}

/// Moves the view to where `track` has it on `frame`, while following. A view the person moved
/// since following last put it stops following; while `held`, the view stays where it is, as the
/// moment held on put it.
pub(super) unsafe fn follow(bw: &BwScr, track: &Track, frame: u32, held: bool) {
    let mut follow = FOLLOW.lock();
    if !follow.on {
        return;
    }
    unsafe {
        let now = view_centre(bw);
        if let Some(set) = follow.set
            && ((now.0 - set.0).abs() > MOVED_BY_PERSON || (now.1 - set.1).abs() > MOVED_BY_PERSON)
        {
            debug!("Sandbox camera: the person moved the view; no longer following");
            follow.on = false;
            follow.set = None;
            return;
        }
        if held {
            follow.set = Some(now);
            return;
        }
        let Some(want) = track.at(frame) else {
            return;
        };
        follow.set = Some(match want == now {
            true => now,
            false => move_view(bw, want),
        });
    }
}

/// Centres the view on `points` (map pixels) if any of them is off screen, where following, if on,
/// carries on from.
pub(super) unsafe fn bring_into_view(bw: &BwScr, points: &[(i32, i32)]) {
    if points.is_empty() {
        return;
    }
    unsafe {
        let (left, top, right, bottom) = view_rect(bw);
        // A point at the view's very edge is as good as off it.
        let margin = 48;
        let shown = points.iter().all(|&(x, y)| {
            x >= left + margin && x <= right - margin && y >= top + margin && y <= bottom - margin
        });
        if shown {
            return;
        }
        let min_x = points.iter().map(|x| x.0).min().unwrap_or(0);
        let max_x = points.iter().map(|x| x.0).max().unwrap_or(0);
        let min_y = points.iter().map(|x| x.1).min().unwrap_or(0);
        let max_y = points.iter().map(|x| x.1).max().unwrap_or(0);
        let centre = move_view(bw, ((min_x + max_x) / 2, (min_y + max_y) / 2));
        let mut follow = FOLLOW.lock();
        if follow.on {
            follow.set = Some(centre);
        }
    }
}

#[cfg(test)]
mod test {
    use super::*;

    fn key(frame: u32, x: i32, y: i32) -> CameraKey {
        CameraKey { frame, x, y }
    }

    #[test]
    fn a_track_keeps_a_key_only_where_the_view_moved() {
        let mut track = Track::default();
        track.note(0, (100, 100));
        track.note(1, (100, 100));
        track.note(5, (110, 100));
        assert_eq!(track.0, [key(0, 100, 100), key(5, 110, 100)]);
        // Put back to frame 3, the run keeps on from there.
        track.note(3, (90, 100));
        assert_eq!(track.0, [key(0, 100, 100), key(3, 90, 100)]);
        track.cut_after(2);
        assert_eq!(track.0, [key(0, 100, 100)]);
    }

    #[test]
    fn a_track_moves_smoothly_between_close_keys_and_jumps_between_far_ones() {
        let track = Track(vec![key(0, 0, 0), key(4, 40, 80), key(100, 1000, 80)]);
        assert_eq!(track.at(2), Some((20, 40)));
        assert_eq!(track.at(4), Some((40, 80)));
        assert_eq!(track.at(50), Some((40, 80)));
        assert_eq!(track.at(200), Some((1000, 80)));
        assert_eq!(Track::default().at(10), None);
    }

    #[test]
    fn a_long_track_is_thinned_to_its_most() {
        let mut track = Track::default();
        for frame in 0..(MAX_KEYS as u32 * 3) {
            track.note(frame, (frame as i32, 0));
        }
        assert!(track.0.len() <= MAX_KEYS);
        assert_eq!(
            track.0.last().map(|x| x.frame),
            Some(MAX_KEYS as u32 * 3 - 1)
        );
        assert!(track.0.windows(2).all(|x| x[0].frame < x[1].frame));
    }
}
