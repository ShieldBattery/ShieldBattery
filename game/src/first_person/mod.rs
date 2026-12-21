//! First-person replays: each player's cursor and camera, recorded during a live game and shown
//! from that player's perspective when watching the replay.
//!
//! Recording and playback state are process globals: one game runs per process, and both are only
//! touched from the game thread's draw and window procedure hooks.

pub mod track;

use std::sync::OnceLock;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use parking_lot::Mutex;

use self::track::{
    CursorRegion, Event, EventKind, HoverTarget, MouseButton, Placement, Sample, Track, TrackOwner,
    TrackRecorder, UNKNOWN_PLAYER, Viewport,
};

/// Milliseconds a game frame lasts at each game speed, slowest to fastest.
const FRAME_MS: [f64; 7] = [167.0, 111.0, 83.0, 67.0, 56.0, 48.0, 42.0];

/// Milliseconds a game frame lasts at `game_speed`, or at the fastest speed if it is out of range.
pub fn frame_ms(game_speed: u8) -> f64 {
    FRAME_MS.get(game_speed as usize).copied().unwrap_or(42.0)
}

/// Milliseconds between the ticks a recorded track is stored at, roughly. Cursor motion
/// interpolated between ticks this close follows the path the cursor took closely enough to read
/// the same by eye, and closer ticks mostly cost space.
const TICK_MS: f64 = 21.0;

/// Ticks per frame of a track recorded with frames `frame_ms` long, so its ticks are about
/// [`TICK_MS`] apart. [`TrackRecorder::new`] clamps it to what tracks support.
fn ticks_per_frame(frame_ms: f64) -> u8 {
    // Float to integer casts saturate, and give 0 for NaN.
    (frame_ms / TICK_MS).round() as u8
}

/// A frame that has been on screen for longer than this many frame lengths is stalled (waiting on
/// the network or paused). Cursor movement during a stall happens at no point of the replay's
/// timeline, so it isn't recorded.
const STALLED_FRAME_LENGTHS: f64 = 2.0;

/// Shortest time between recorded samples. Drawing faster than this adds samples that playback's
/// interpolation would produce anyway.
const MIN_SAMPLE_INTERVAL: Duration = Duration::from_millis(15);

static RECORDING: Mutex<Option<Recording>> = Mutex::new(None);

/// Whether the game window has input focus. Kept whether or not a recording is running, since the
/// window can lose focus before one starts.
static WINDOW_FOCUSED: AtomicBool = AtomicBool::new(true);

struct Recording {
    recorder: TrackRecorder,
    /// The last game frame drawn, and when it was first drawn.
    frame: u32,
    frame_shown_at: Instant,
    frame_ms: f64,
    viewport: Option<Viewport>,
    drag_start: Option<(i16, i16)>,
    hover: Option<HoverTarget>,
    placement: Option<Placement>,
    last_sample_at: Option<Instant>,
}

impl Recording {
    /// How far into the current frame `now` is, in eighths of a frame (0..=7), or `None` while the
    /// frame is stalled.
    fn sub_into_frame(&self, now: Instant) -> Option<u8> {
        let ms = now.duration_since(self.frame_shown_at).as_secs_f64() * 1000.0;
        if ms > self.frame_ms * STALLED_FRAME_LENGTHS {
            None
        } else {
            Some(((ms / self.frame_ms) * 8.0).floor().clamp(0.0, 7.0) as u8)
        }
    }
}

/// What the local player sees on one drawn frame of a live game.
pub struct LiveView {
    pub frame: u32,
    pub cursor: (i16, i16),
    pub screen: (u16, u16),
    pub region: CursorRegion,
    pub cursor_type: u8,
    pub viewport: Viewport,
    /// Where the selection box being dragged started, if one is.
    pub drag_start: Option<(i16, i16)>,
    /// The piece of the console the cursor is over, if it is over one a track records.
    pub hover: Option<HoverTarget>,
    /// The building placement preview the game shows, if the player is placing a building.
    pub placement: Option<Placement>,
}

/// Starts recording the local player's perspective, discarding any earlier recording.
pub fn start_recording(owner: TrackOwner, game_speed: u8) {
    let frame_ms = frame_ms(game_speed);
    let mut recorder = TrackRecorder::new(owner, ticks_per_frame(frame_ms));
    // A track reads as focused until it says otherwise.
    if !WINDOW_FOCUSED.load(Ordering::Relaxed) {
        recorder.push_event(Event {
            frame: 0,
            sub: 0,
            kind: EventKind::Focus(false),
        });
    }
    *RECORDING.lock() = Some(Recording {
        recorder,
        frame: 0,
        frame_shown_at: Instant::now(),
        frame_ms,
        viewport: None,
        drag_start: None,
        hover: None,
        placement: None,
        last_sample_at: None,
    });
}

pub fn is_recording() -> bool {
    RECORDING.lock().is_some()
}

/// Records what the local player sees this drawn frame.
pub fn record(view: LiveView) {
    let mut guard = RECORDING.lock();
    let Some(recording) = guard.as_mut() else {
        return;
    };
    let now = Instant::now();
    if view.frame != recording.frame {
        recording.frame = view.frame;
        recording.frame_shown_at = now;
    }
    let Some(sub) = recording.sub_into_frame(now) else {
        return;
    };
    let frame = view.frame;
    let too_soon = recording
        .last_sample_at
        .is_some_and(|last| now.duration_since(last) < MIN_SAMPLE_INTERVAL);
    if too_soon {
        return;
    }
    recording.last_sample_at = Some(now);
    if recording.viewport != Some(view.viewport) {
        recording.viewport = Some(view.viewport);
        recording.recorder.push_event(Event {
            frame,
            sub,
            kind: EventKind::Viewport(view.viewport),
        });
    }
    if recording.drag_start != view.drag_start {
        recording.drag_start = view.drag_start;
        recording.recorder.push_event(Event {
            frame,
            sub,
            kind: EventKind::Drag(view.drag_start),
        });
    }
    if recording.hover != view.hover {
        recording.hover = view.hover;
        recording.recorder.push_event(Event {
            frame,
            sub,
            kind: EventKind::Hover(view.hover),
        });
    }
    if recording.placement != view.placement {
        recording.placement = view.placement;
        recording.recorder.push_event(Event {
            frame,
            sub,
            kind: EventKind::placement(view.placement),
        });
    }
    recording.recorder.push_sample(Sample {
        frame,
        sub,
        cursor: view.cursor,
        screen: view.screen,
        region: view.region,
        cursor_type: view.cursor_type,
    });
}

/// Records a mouse button the local player pressed or released over the game window.
pub fn record_button(button: MouseButton, down: bool) {
    record_event(EventKind::Button { button, down });
}

/// Records the game window gaining or losing input focus.
pub fn record_focus(focused: bool) {
    WINDOW_FOCUSED.store(focused, Ordering::Relaxed);
    if !focused {
        // The release of a middle button held now goes to whatever takes focus.
        VIEWER_MIDDLE_DOWN.store(false, Ordering::Relaxed);
    }
    record_event(EventKind::Focus(focused));
}

/// Has the track read as focused from here on if it doesn't: debug tooling steers the mouse of a
/// game window that stays in the background, where a person's mouse would have focused it.
#[cfg(debug_assertions)]
pub fn record_debug_input() {
    if !WINDOW_FOCUSED.load(Ordering::Relaxed) {
        record_focus(true);
    }
}

fn record_event(kind: EventKind) {
    let mut guard = RECORDING.lock();
    let Some(recording) = guard.as_mut() else {
        return;
    };
    // Button and focus changes are kept even while stalled, stamped at the end of the stalled
    // frame, so a press is never recorded without its release.
    let sub = recording.sub_into_frame(Instant::now()).unwrap_or(7);
    let frame = recording.frame;
    recording.recorder.push_event(Event { frame, sub, kind });
}

/// The local player's perspective recorded so far, for a replay being saved.
pub fn recorded_track() -> Option<Track> {
    let guard = RECORDING.lock();
    let recording = guard.as_ref()?;
    let track = recording.recorder.snapshot(false);
    if track.is_empty() { None } else { Some(track) }
}

static REPLAY_TRACKS: OnceLock<ReplayTracks> = OnceLock::new();

/// The perspectives the replay being watched recorded.
struct ReplayTracks {
    tracks: Vec<Track>,
    /// Each track's viewports in order, with the time each holds from, in frames. A track has a
    /// handful of them among its thousands of events, and every drawn frame asks for the one in
    /// effect.
    viewports: Vec<Vec<(f64, Viewport)>>,
}

/// Sets the perspectives the replay being watched recorded. Only the first call has an effect.
/// Tracks that can't show a camera or a cursor aren't kept, as they would be offered as
/// perspectives that show nothing: ones with nothing in them (a payload that was malformed from
/// its start reads as one), and ones that never say what their player's view was.
pub fn set_replay_tracks(mut tracks: Vec<Track>) {
    tracks.retain(|track| !track.is_empty() && track.has_viewport());
    let viewports = tracks
        .iter()
        .map(|track| track.viewports().collect())
        .collect();
    if REPLAY_TRACKS
        .set(ReplayTracks { tracks, viewports })
        .is_err()
    {
        warn!("Tried to set first-person replay tracks twice");
    }
}

/// The perspectives the replay being watched recorded.
pub fn replay_tracks() -> &'static [Track] {
    REPLAY_TRACKS.get().map(|x| &x.tracks[..]).unwrap_or(&[])
}

/// What a recorded player has of the map on screen: the top-left of their camera, in map pixels,
/// and the viewport they see the game through.
#[derive(Copy, Clone, Debug, PartialEq)]
pub struct RecordedCamera {
    pub screen: (f32, f32),
    pub viewport: Viewport,
}

/// The camera of each of [`replay_tracks`] at `time`, in frames. `None` for a track that has none
/// then: its recording has yet to start or is over, or it has yet to say what its player's
/// viewport is.
pub fn recorded_cameras(time: f64) -> Vec<Option<RecordedCamera>> {
    let Some(replay) = REPLAY_TRACKS.get() else {
        return Vec::new();
    };
    replay
        .tracks
        .iter()
        .zip(&replay.viewports)
        .map(|(track, viewports)| camera_at(track, viewports, time))
        .collect()
}

/// Whether `track`'s recording is over at `time`, in frames: its player has left the game.
///
/// A track's last tick holds for any time after it, which would leave the camera and cursor of a
/// player who has left standing where they left them, so nothing of a track is shown once it is
/// over.
pub fn recording_over(track: &Track, time: f64) -> bool {
    track
        .last_frame()
        .is_none_or(|last| time >= last as f64 + 1.0)
}

/// The camera `track` shows at `time`, `viewports` being the track's own (see
/// [`ReplayTracks::viewports`]).
fn camera_at(track: &Track, viewports: &[(f64, Viewport)], time: f64) -> Option<RecordedCamera> {
    if recording_over(track, time) {
        return None;
    }
    let screen = track.camera_at(time)?;
    let held = viewports.partition_point(|&(from, _)| from <= time);
    let (_, viewport) = *viewports[..held].last()?;
    (viewport.zoom > 0.0).then_some(RecordedCamera { screen, viewport })
}

/// How long the viewer's mouse has to stay still before their own cursor hides while the camera
/// is set to follow a player's and that player's cursor is shown, leaving only theirs on screen.
const VIEWER_CURSOR_IDLE: Duration = Duration::from_secs(2);

/// When the viewer last moved their mouse or pressed a button over the game window.
static VIEWER_INPUT_AT: Mutex<Option<Instant>> = Mutex::new(None);

/// Whether the viewer is holding the middle mouse button, grab panning. The game hides their cursor
/// for that and shows it again on release, so the cursor mustn't be shown in between.
static VIEWER_MIDDLE_DOWN: AtomicBool = AtomicBool::new(false);

pub fn set_viewer_middle_down(down: bool) {
    VIEWER_MIDDLE_DOWN.store(down, Ordering::Relaxed);
}

pub fn viewer_middle_down() -> bool {
    VIEWER_MIDDLE_DOWN.load(Ordering::Relaxed)
}

/// Notes that the viewer moved their mouse, pressed a button or turned the wheel, showing their
/// cursor again.
pub fn viewer_used_mouse() {
    *VIEWER_INPUT_AT.lock() = Some(Instant::now());
}

/// Whether the last drawn frame of the replay showed a player's perspective. One can be chosen
/// without that: before its track starts, it has nothing to show.
static PERSPECTIVE_DRAWN: AtomicBool = AtomicBool::new(false);

/// Notes whether the frame just drawn showed a player's perspective.
pub fn set_perspective_drawn(drawn: bool) {
    PERSPECTIVE_DRAWN.store(drawn, Ordering::Relaxed);
}

/// Whether the viewer's own cursor should be hidden: a player's cursor is shown, the camera is set
/// to follow theirs and the viewer hasn't used their mouse for a while. With following turned
/// off, the viewer is the one moving the camera and keeps their cursor.
pub fn hide_viewer_cursor() -> bool {
    if !PERSPECTIVE_DRAWN.load(Ordering::Relaxed) {
        return false;
    }
    {
        let playback = PLAYBACK.lock();
        if playback.track.is_none() || !playback.show_camera || !playback.show_actions {
            return false;
        }
    }
    let now = Instant::now();
    let input_at = *VIEWER_INPUT_AT.lock().get_or_insert(now);
    now.duration_since(input_at) >= VIEWER_CURSOR_IDLE
}

/// How long the viewer's camera stays where they moved it before following the shown player's
/// camera again.
const CAMERA_OVERRIDE: Duration = Duration::from_secs(3);

static PLAYBACK: Mutex<Playback> = Mutex::new(Playback {
    track: None,
    show_camera: true,
    show_actions: true,
    attached: true,
    camera_set_to: None,
    viewer_camera: None,
    clock: None,
});

struct Playback {
    /// Index into [`replay_tracks`] of the perspective shown, if any.
    track: Option<usize>,
    /// Whether the viewer's camera follows the player's.
    show_camera: bool,
    /// Whether the player's cursor is shown, with what they do with it: their selection, clicks,
    /// selection box and building placement.
    show_actions: bool,
    /// Whether the viewer's camera follows the player's. The viewer moving the camera themselves
    /// detaches it, leaving everything else shown.
    attached: bool,
    /// The camera as the last follow move left it, read back after the move. Anything else
    /// changing it means the viewer took control. `None` until the first follow move after the
    /// camera started following.
    camera_set_to: Option<ViewerCamera>,
    /// While detached: where the viewer last had the camera, and when they last changed it.
    viewer_camera: Option<(ViewerCamera, Instant)>,
    clock: Option<FrameClock>,
}

impl Playback {
    fn attach(&mut self) {
        self.attached = true;
        self.camera_set_to = None;
        self.viewer_camera = None;
    }

    /// How much of the camera override is left (1.0 just after the viewer moved the camera, 0.0
    /// when the camera is about to follow again), or `None` when the camera isn't overridden.
    fn override_remaining(&self, now: Instant) -> Option<f32> {
        if !self.show_camera || self.attached {
            return None;
        }
        let (_, moved_at) = self.viewer_camera?;
        let left = CAMERA_OVERRIDE.saturating_sub(now.duration_since(moved_at));
        Some(left.as_secs_f32() / CAMERA_OVERRIDE.as_secs_f32())
    }
}

/// The longest a replay frame is taken to last, in seconds. One that stayed up longer was held by
/// a pause, which says nothing about how fast frames advance.
const MAX_FRAME_SECS: f64 = 1.0;

/// Turns the replay's frame count into a continuous time, so the player's cursor moves smoothly
/// between the frames it was recorded on.
struct FrameClock {
    frame: u32,
    frame_shown_at: Instant,
    /// Seconds per frame, measured from how fast frames have been advancing.
    frame_secs: f64,
}

/// The viewer's camera on a drawn frame.
#[derive(Copy, Clone, Debug, PartialEq)]
pub struct ViewerCamera {
    /// The top-left corner of the view, in map pixels.
    pub position: (u32, u32),
    /// How far in the viewer has the view zoomed, in the game's own measure of it.
    pub zoom: f32,
}

/// What of a recorded perspective is shown, as seen by the replay UI.
#[derive(Copy, Clone, Debug, PartialEq)]
pub struct PerspectiveStatus {
    /// Index into [`replay_tracks`] of the perspective shown, if any.
    pub track: Option<usize>,
    pub show_camera: bool,
    pub show_actions: bool,
    /// Whether the viewer's camera follows the player's camera.
    pub following: bool,
    /// While the viewer has moved the camera away, how much of the override is left before it
    /// follows the player again, from 1.0 down to 0.0.
    pub override_remaining: Option<f32>,
}

pub fn perspective_status() -> PerspectiveStatus {
    let playback = PLAYBACK.lock();
    PerspectiveStatus {
        track: playback.track,
        show_camera: playback.show_camera,
        show_actions: playback.show_actions,
        following: playback.show_camera && playback.attached,
        override_remaining: playback.override_remaining(Instant::now()),
    }
}

/// Shows `track`'s perspective, or none with `None`. A newly shown perspective's camera is
/// followed.
pub fn show_perspective(track: Option<usize>) {
    let mut playback = PLAYBACK.lock();
    playback.track = track.filter(|&t| t < replay_tracks().len());
    playback.attach();
}

pub fn set_show_camera(show: bool) {
    let mut playback = PLAYBACK.lock();
    playback.show_camera = show;
    playback.attach();
}

pub fn set_show_actions(show: bool) {
    PLAYBACK.lock().show_actions = show;
}

/// Follows the shown player's camera again if the viewer had moved away from it. Otherwise shows
/// the next recorded perspective (`forward`) or the previous one, going through no perspective
/// between the last and the first.
pub fn next_perspective(forward: bool) {
    let mut playback = PLAYBACK.lock();
    let count = replay_tracks().len();
    if count == 0 {
        return;
    }
    if playback.track.is_some() && playback.show_camera && !playback.attached {
        playback.attach();
        return;
    }
    // Positions 0..count are the tracks, `count` is no perspective.
    let position = playback.track.unwrap_or(count);
    let next = if forward {
        (position + 1) % (count + 1)
    } else {
        (position + count) % (count + 1)
    };
    playback.track = (next < count).then_some(next);
    playback.attach();
}

/// Whether the shown perspective's selection and clicks are shown and it belongs to `storm_id`.
pub fn shows_actions_of(storm_id: u8) -> bool {
    let playback = PLAYBACK.lock();
    // A track whose player wasn't known when it was written is nobody's.
    storm_id != UNKNOWN_PLAYER
        && playback.show_actions
        && playback
            .track
            .and_then(|t| replay_tracks().get(t))
            .is_some_and(|track| track.owner.storm_id == storm_id)
}

/// The perspective shown on one drawn frame of a replay.
pub struct PlaybackFrame {
    /// Index into [`replay_tracks`].
    pub track_index: usize,
    pub track: &'static Track,
    /// Replay time to show the track at, in frames.
    pub time: f64,
    /// Whether the camera should be moved to the player's camera this frame.
    pub follow_camera: bool,
    /// Whether the move is the first since the camera started following the player's, which also
    /// puts the zoom back to the game's default. The viewer zooming afterwards takes the camera
    /// over as moving it does.
    pub reset_zoom: bool,
    /// Whether the camera follows the player's but for the viewer having moved it away, which it
    /// goes back from once they have left it alone for a while.
    pub camera_overridden: bool,
    /// Whether the player's cursor is shown, with what they do with it.
    pub show_actions: bool,
}

/// The perspective shown on a drawn frame at `frame`, or `None` when none is. `camera` is the
/// viewer's camera as it currently is: when the viewer has moved or zoomed it away from how the
/// last follow move left it, the follow detaches.
pub fn playback_frame(frame: u32, frame_ms: f64, camera: ViewerCamera) -> Option<PlaybackFrame> {
    let mut playback = PLAYBACK.lock();
    let now = Instant::now();
    let time = advance_clock(&mut playback.clock, frame, frame_ms, now);
    let track_index = playback.track?;
    let track = replay_tracks().get(track_index)?;
    playback.note_viewer_camera(camera, now);
    Some(PlaybackFrame {
        track_index,
        track,
        time,
        follow_camera: playback.follows_camera(),
        reset_zoom: playback.starts_following(),
        camera_overridden: playback.show_camera && !playback.attached,
        show_actions: playback.show_actions,
    })
}

impl Playback {
    /// Takes in how the viewer's camera is on a drawn frame, at `now`: a camera that isn't as the
    /// last follow move left it is the viewer's from then on, and follows the player's again once
    /// they have left it alone for [`CAMERA_OVERRIDE`].
    fn note_viewer_camera(&mut self, camera: ViewerCamera, now: Instant) {
        if self.attached && self.camera_set_to.is_some_and(|set| set != camera) {
            self.attached = false;
            self.camera_set_to = None;
        }
        if !self.attached {
            match self.viewer_camera {
                Some((last, _)) if last == camera => {
                    if self.override_remaining(now) == Some(0.0) {
                        self.attach();
                    }
                }
                _ => self.viewer_camera = Some((camera, now)),
            }
        }
    }

    /// Whether the camera is to be moved to the player's.
    fn follows_camera(&self) -> bool {
        self.show_camera && self.attached
    }

    /// Whether the camera is to be moved to the player's for the first time since it started
    /// following it.
    fn starts_following(&self) -> bool {
        self.follows_camera() && self.camera_set_to.is_none()
    }
}

/// The replay time a frame drawn at `frame` shows, in frames, whether or not a perspective is
/// shown on it.
pub fn replay_time(frame: u32, frame_ms: f64) -> f64 {
    advance_clock(&mut PLAYBACK.lock().clock, frame, frame_ms, Instant::now())
}

/// Remembers how a follow move left the camera (as read back after the move, since moves are
/// clamped to the map).
pub fn camera_moved_to(camera: ViewerCamera) {
    let mut playback = PLAYBACK.lock();
    if playback.attached {
        playback.camera_set_to = Some(camera);
    }
}

fn advance_clock(clock: &mut Option<FrameClock>, frame: u32, frame_ms: f64, now: Instant) -> f64 {
    let clock = clock.get_or_insert_with(|| FrameClock {
        frame,
        frame_shown_at: now,
        frame_secs: frame_ms / 1000.0,
    });
    if frame != clock.frame {
        let elapsed = now.duration_since(clock.frame_shown_at).as_secs_f64();
        if frame > clock.frame && frame - clock.frame < 64 {
            // Smooth out render timing jitter; replay speed changes settle within a few frames.
            let measured = elapsed / (frame - clock.frame) as f64;
            if measured <= MAX_FRAME_SECS {
                clock.frame_secs = clock.frame_secs * 0.75 + measured * 0.25;
            }
        }
        clock.frame = frame;
        clock.frame_shown_at = now;
    }
    let elapsed = now.duration_since(clock.frame_shown_at).as_secs_f64();
    let fraction = if clock.frame_secs > 0.0 {
        (elapsed / clock.frame_secs).min(0.999)
    } else {
        0.0
    };
    frame as f64 + fraction
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn ticks_are_about_21_ms_apart() {
        let ticks: Vec<u8> = (0..7)
            .map(|speed| ticks_per_frame(frame_ms(speed)))
            .collect();
        assert_eq!(ticks, [8, 5, 4, 3, 3, 2, 2]);
        assert_eq!(ticks_per_frame(f64::NAN), 0);
    }

    /// A track whose camera scrolls right by 32 map pixels a frame from frame 10 to frame 20,
    /// through a viewport that zooms in at frame 15.
    fn scrolling_track() -> Track {
        let owner = TrackOwner {
            sb_user_id: 1,
            storm_id: 0,
            bw_player_id: 0,
        };
        let mut recorder = TrackRecorder::new(owner, 2);
        let viewport = |zoom| {
            EventKind::Viewport(Viewport {
                render_width: 1280,
                render_height: 960,
                zoom,
            })
        };
        for (frame, zoom) in [(10, 2.0), (15, 4.0)] {
            recorder.push_event(Event {
                frame,
                sub: 0,
                kind: viewport(zoom),
            });
        }
        for frame in 10..=20u32 {
            recorder.push_sample(Sample {
                frame,
                sub: 0,
                cursor: (0, 0),
                screen: ((frame as u16 - 10) * 32, 64),
                region: CursorRegion::Game,
                cursor_type: 0,
            });
        }
        recorder.snapshot(false)
    }

    #[test]
    fn a_viewer_who_zooms_takes_the_camera_over_as_one_who_moves_it_does() {
        let followed = ViewerCamera {
            position: (640, 480),
            zoom: 1.0,
        };
        let moved = ViewerCamera {
            position: (700, 480),
            ..followed
        };
        let zoomed = ViewerCamera {
            zoom: 0.8,
            ..followed
        };
        for taken_to in [moved, zoomed] {
            let mut playback = Playback {
                track: Some(0),
                show_camera: true,
                show_actions: true,
                attached: true,
                camera_set_to: None,
                viewer_camera: None,
                clock: None,
            };
            let start = Instant::now();
            // The first frame of following is the one that puts the zoom back.
            playback.note_viewer_camera(taken_to, start);
            assert!(playback.starts_following());
            playback.camera_set_to = Some(followed);
            playback.note_viewer_camera(followed, start);
            assert!(playback.follows_camera());
            assert!(!playback.starts_following());

            playback.note_viewer_camera(taken_to, start);
            assert!(!playback.follows_camera(), "{taken_to:?}");
            // Left alone, the camera stays the viewer's until the override runs out, and then
            // starts following again.
            let almost = start + CAMERA_OVERRIDE - Duration::from_millis(1);
            playback.note_viewer_camera(taken_to, almost);
            assert!(!playback.follows_camera(), "{taken_to:?}");
            playback.note_viewer_camera(taken_to, start + CAMERA_OVERRIDE);
            assert!(playback.starts_following(), "{taken_to:?}");
        }
    }

    #[test]
    fn a_recorded_camera_is_there_from_its_tracks_start_to_its_end() {
        let track = scrolling_track();
        let viewports: Vec<(f64, Viewport)> = track.viewports().collect();
        let camera = |time| camera_at(&track, &viewports, time);
        assert_eq!(camera(9.5), None);
        let at_start = camera(10.0).unwrap();
        assert_eq!(
            (at_start.screen, at_start.viewport.zoom),
            ((0.0, 64.0), 2.0)
        );
        let midway = camera(12.25).unwrap();
        assert_eq!((midway.screen, midway.viewport.zoom), ((72.0, 64.0), 2.0));
        assert_eq!(camera(15.0).unwrap().viewport.zoom, 4.0);
        assert_eq!(camera(20.5).unwrap().screen, (320.0, 64.0));
        // The track's last frame is over.
        assert_eq!(camera(21.0), None);
        assert_eq!(camera(5000.0), None);
        assert!(!recording_over(&track, 20.5));
        assert!(recording_over(&track, 21.0));
        // The track itself would go on holding its last tick.
        assert!(track.view_at(21.0).is_some());
        // Nothing says what the camera was seen through.
        assert_eq!(camera_at(&track, &[], 12.0), None);
        assert_eq!(camera_at(&track, &viewports[1..], 12.0), None);
    }

    #[test]
    fn a_pause_does_not_slow_the_clock() {
        let start = Instant::now();
        let at = |ms: u64| start + Duration::from_millis(ms);
        let mut clock = None;
        advance_clock(&mut clock, 100, 42.0, at(0));
        advance_clock(&mut clock, 101, 42.0, at(42));
        // Frame 101 stays up for a minute, and then playback goes on.
        advance_clock(&mut clock, 102, 42.0, at(60_042));
        let frame_secs = clock.as_ref().unwrap().frame_secs;
        assert!((frame_secs - 0.042).abs() < 1e-6, "{frame_secs}");
        // Half a frame's time on, the clock is half way through the frame.
        let time = advance_clock(&mut clock, 102, 42.0, at(60_063));
        assert!((time - 102.5).abs() < 0.01, "{time}");
    }
}
