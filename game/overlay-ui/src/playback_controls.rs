//! The replay playback controls' presentation layer: a plain-data view-model and the egui render fn that
//! draws it. Like [`crate::netstat`] and [`crate::chat_history`], everything here is a pure fn of
//! [`PlaybackView`] plus an [`egui::Context`], so the same code renders in the injected game DLL
//! and in the host preview.
//!
//! The plate stands in for SC:R's own replay controls, so it sits where those sit — the right end
//! of the console band — in the kit's ambient chrome, with the play control the one filled thing
//! on it: it is the surface a viewer reaches for on purpose, and the control they reach for most
//! has to be findable without hunting.
//!
//! It has two forms of the same footprint. The **standard** one shows where the replay is and how
//! long it runs, with a track to scrub along. The **spoiler-free** one withholds both, because the
//! length of a replay and the position of the playhead in it are the two things that give a game
//! away before it is watched: five minutes left on the track says the fight about to start is the
//! last one. Nothing but an explicit click puts them back, never a hover.
//!
//! Playback state is not read off the game but tracked from the commands that change it, so the
//! numbers here are whatever the last speed command said — ours or SC:R's own plate's.
//!
//! The standard form's track is ticked with the timeline's events, each one a way back to its
//! moment.
//!
//! Every control on the plate that a key also reaches says which key on hover, so the plate is
//! where a viewer learns to stop reaching for it.
//!
//! The info row also holds **Practise from here**, which takes the moment shown into the sandbox
//! to be played on from (see [`crate::practise`]): in the slack between the clock and the speed
//! stepper, with its label where the row has room for it and as its glyph alone where it hasn't.

use std::collections::HashMap;
use std::collections::hash_map::Entry;

use egui::emath::GuiRounding;
use egui::{
    Align, Align2, Area, Color32, Context, Id, Layout, Modifiers, Order, Pos2, Rect, Response,
    Sense, Shape, Stroke, StrokeKind, Ui, Vec2, pos2, vec2,
};

use crate::colors::{BLUE60, BLUE80};
use crate::kit::text::{self, BodyWeight};
use crate::kit::widgets::{self, TagStyle, TrackMarker};
use crate::kit::{motion, theme, tiers};
use crate::observer::layout;
use crate::observer::{MapPoint, Significance, TimelineEventView};
use crate::shell::hotkeys::{Action, Chord, Held, Hotkeys};
use crate::{tr, tr_plural};

/// How wide the plate is, in overlay points.
pub const PANEL_WIDTH: f32 = 324.0;

/// How tall the plate is. Fixed rather than grown from its contents: both forms take the same
/// footprint, so switching between them moves nothing on screen.
pub const PANEL_HEIGHT: f32 = 134.0;

/// The room inside the plate's chrome. Every column below is measured against this rather than
/// against the space left over, so no value or translation can move a control.
const CONTENT_WIDTH: f32 = PANEL_WIDTH - 24.0;

/// Height of the row carrying the elapsed clock and the speed stepper.
const INFO_ROW: f32 = 24.0;
/// Height of the row carrying the scrub track, or what stands in for it.
const TRACK_ROW: f32 = 24.0;
/// Height of the row carrying the jumps and the play control, which is the tallest thing on it.
const CHIP_ROW: f32 = 30.0;
/// Gap between two rows.
const ROW_GAP: f32 = 18.0;

/// The room inside the plate's chrome, vertically.
const CONTENT_HEIGHT: f32 = INFO_ROW + ROW_GAP + TRACK_ROW + ROW_GAP + CHIP_ROW;

/// The rows and the panel margin together are the plate's height, so a row that grew would push it
/// off the footprint both forms share. Checked where the heights are written.
const _: () = assert!(CONTENT_HEIGHT + 20.0 == PANEL_HEIGHT);

/// Size of the play/pause control.
const PLAY_SIZE: Vec2 = Vec2::new(42.0, 30.0);
/// Width of the elapsed clock's column. Wide enough for `1:05:30`, so an hour-long replay does not
/// widen the row.
const CLOCK_WIDTH: f32 = 76.0;
/// Text size of the elapsed clock, which is read all the way through a replay.
const CLOCK_SIZE: f32 = 24.0;
/// Width of the column holding the replay's length, and the size that number is set at: it is read
/// once, where the elapsed clock is read continuously.
const LENGTH_WIDTH: f32 = 54.0;
const LENGTH_SIZE: f32 = 15.0;
/// Side of one square control: an end of the speed stepper, or the eye.
const BOX_SIZE: f32 = 24.0;
/// Width of the column holding the rung playback is on, and the size it is set at.
const SPEED_WIDTH: f32 = 28.0;
const SPEED_SIZE: f32 = 17.0;
/// Width of the tag that says playback is stopped.
const PAUSED_TAG_WIDTH: f32 = 56.0;
/// Width of the button that puts the length back on screen.
const REVEAL_WIDTH: f32 = 62.0;
/// Height of a status tag or of an inline button on the track row, which sit centered in their row
/// rather than filling it: at the full height of the controls beside them, either would read as
/// another control.
const TAG_HEIGHT: f32 = 20.0;
/// Gap between two things sharing a row.
const ITEM_GAP: f32 = 8.0;

/// Width of the whole speed stepper: one step down, the rung it is on, one step up.
const STEPPER_WIDTH: f32 = BOX_SIZE * 2.0 + SPEED_WIDTH + ITEM_GAP * 2.0;

/// What the standard form's info row spends on the two ends it pins its contents to, the rest being
/// the slack between them. Checked where the widths are written, because a row that overran would
/// widen the plate and take the two forms apart.
const _: () = assert!(CLOCK_WIDTH + STEPPER_WIDTH < CONTENT_WIDTH);

/// What the spoiler-free form adds to that row: the tag saying playback is stopped.
const _: () = assert!(CLOCK_WIDTH + ITEM_GAP + PAUSED_TAG_WIDTH + STEPPER_WIDTH < CONTENT_WIDTH);

/// How wide the scrub track is, being the track row less the length and the eye beside it.
const TRACK_WIDTH: f32 = CONTENT_WIDTH - LENGTH_WIDTH - BOX_SIZE - ITEM_GAP * 2.0;

/// How wide the spoiler-free form's own label runs before the button that undoes it.
const HIDDEN_LABEL_WIDTH: f32 = CONTENT_WIDTH - REVEAL_WIDTH - ITEM_GAP;

/// Gap between two jump chips, and between the innermost of them and the play control.
const CHIP_GAP: f32 = 5.0;
/// Height of a jump chip, which sits centered in the taller row the play control sets.
const CHIP_HEIGHT: f32 = 28.0;

/// How far the seek keys move the playhead, in seconds.
pub const SEEK_STEP_SECS: i32 = 10;

/// How far they move it with `Shift` held.
pub const SEEK_STEP_LONG_SECS: i32 = 60;

/// How far their `Ctrl` chords move it.
pub const SEEK_STEP_LONGEST_SECS: i32 = 300;

/// How far a seek key moves the playhead with `modifiers` held, in seconds. `Ctrl` takes it
/// furthest whether or not `Shift` is held too.
pub fn seek_step_secs(modifiers: Modifiers) -> i32 {
    if modifiers.ctrl {
        SEEK_STEP_LONGEST_SECS
    } else if modifiers.shift {
        SEEK_STEP_LONG_SECS
    } else {
        SEEK_STEP_SECS
    }
}

/// How far each jump chip moves the playhead, in seconds, left to right: each of the seek keys'
/// steps, back and forward, so every chip has a key that makes the same jump.
pub const JUMP_STEPS: [i32; 6] = [
    -SEEK_STEP_LONGEST_SECS,
    -SEEK_STEP_LONG_SECS,
    -SEEK_STEP_SECS,
    SEEK_STEP_SECS,
    SEEK_STEP_LONG_SECS,
    SEEK_STEP_LONGEST_SECS,
];

/// Width of one jump chip, the row being exactly as wide as the plate's contents: six of them and
/// the play control they sit around, with a gap between each.
const CHIP_WIDTH: f32 = (CONTENT_WIDTH - PLAY_SIZE.x - CHIP_GAP * 6.0) / 6.0;

/// Text size of a jump chip's label.
const CHIP_SIZE: f32 = 10.5;

/// The jump row is six chips around one play control, and the chips are sized from that. Checked
/// where either changes.
const _: () = assert!(JUMP_STEPS.len() == 6);

/// How far ahead of an event a jump to it lands, in seconds. An event is stamped with the moment it
/// finished, so landing on that moment would show its result rather than it happening; a few
/// seconds earlier is enough to see it come about without having to wait for it.
pub const SEEK_LEAD_IN_SECS: u64 = 5;

/// Diameter of the dot naming whose event a track marker is, on the card it hangs off the pointer.
const MARKER_CARD_DOT: f32 = 8.0;

/// Milliseconds one frame takes at each of the classic game speeds, which is what turns a frame
/// count into game time. Constant: this is the recorded speed the replay's frames were simulated
/// at, not the rate it is being played back at.
///
/// These are the game's own values, and a replay's trigger waits count down by them, so they are
/// part of how a replay simulates and not only how its clock reads.
pub const FRAME_DELAY_MS: [u32; 7] = [167, 111, 83, 67, 56, 48, 42];

/// The ladder position at which the frame delay is divided by the playback multiplier.
const FASTEST_SPEED_INDEX: u32 = 6;

/// The ladder position at which it is multiplied by it instead, which is how a replay is played
/// back slower than it was recorded.
const SLOWEST_SPEED_INDEX: u32 = 0;

/// One rung of the playback speed ladder: how it reads on the plate, and the pair the speed command
/// carries to select it.
///
/// The pair is not a rate. The game rebuilds its frame-delay table from the two: at every index
/// but the slowest the classic delay for that index is divided by the multiplier, and at the
/// slowest it is multiplied instead. So a rung slower than the recorded speed is expressed by
/// stepping down the classic ladder with a multiplier of 1: the slowest classic speed runs one
/// frame in 167 ms against the fastest's 42 ms, which is a quarter of the pace, and the third
/// rung's 83 ms is half of it.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub struct SpeedStep {
    /// The classic game-speed ladder position, 0 (slowest) to 6 (fastest).
    pub speed_index: u32,
    /// What the frame delay at that position is scaled by.
    pub multiplier: u32,
    /// How the step reads on the plate, without its multiplication sign.
    pub label: &'static str,
}

impl SpeedStep {
    /// How fast playback runs at this rung, as a multiple of the fastest classic speed, which is
    /// the speed every ShieldBattery replay was recorded at.
    pub fn rate(self) -> f32 {
        let multiplier = self.multiplier.max(1) as f32;
        let classic = FRAME_DELAY_MS[(self.speed_index as usize).min(FRAME_DELAY_MS.len() - 1)];
        let delay = if self.speed_index == SLOWEST_SPEED_INDEX {
            classic as f32 * multiplier
        } else {
            classic as f32 / multiplier
        };
        FRAME_DELAY_MS[FASTEST_SPEED_INDEX as usize] as f32 / delay
    }
}

/// The speed steps the plate offers, slowest first.
pub const SPEED_LADDER: [SpeedStep; 7] = [
    SpeedStep {
        speed_index: SLOWEST_SPEED_INDEX,
        multiplier: 1,
        label: ".25",
    },
    SpeedStep {
        // The classic "fast" speed, whose 83 ms frame is half the pace of the fastest one.
        speed_index: 2,
        multiplier: 1,
        label: ".5",
    },
    SpeedStep {
        speed_index: FASTEST_SPEED_INDEX,
        multiplier: 1,
        label: "1",
    },
    SpeedStep {
        speed_index: FASTEST_SPEED_INDEX,
        multiplier: 2,
        label: "2",
    },
    SpeedStep {
        speed_index: FASTEST_SPEED_INDEX,
        multiplier: 4,
        label: "4",
    },
    SpeedStep {
        speed_index: FASTEST_SPEED_INDEX,
        multiplier: 8,
        label: "8",
    },
    SpeedStep {
        speed_index: FASTEST_SPEED_INDEX,
        multiplier: 16,
        label: "16",
    },
];

/// The rung a replay plays back at before anything has been asked of it: the speed it was recorded
/// at, unscaled.
pub const NORMAL_SPEED: SpeedStep = SPEED_LADDER[2];

/// The unscaled rung is what the ladder is read from and what a replay starts on, so its place in
/// the table is not free to move. Checked where the table is written.
const _: () =
    assert!(NORMAL_SPEED.speed_index == FASTEST_SPEED_INDEX && NORMAL_SPEED.multiplier == 1);

/// Which rung of the ladder a speed pair is standing on.
///
/// An exact match first, then the rung whose rate is closest: the game's own plate can set a pair
/// that is not on this ladder, and the answer to that is the nearest rung rather than no rung at
/// all, so the stepper keeps working from wherever playback actually is.
pub fn current_step(speed_index: u32, multiplier: u32) -> usize {
    let exact = SPEED_LADDER
        .iter()
        .position(|step| step.speed_index == speed_index && step.multiplier == multiplier);
    if let Some(index) = exact {
        return index;
    }
    let rate = pair_rate(speed_index, multiplier);
    let mut nearest = 0;
    let mut best = f32::INFINITY;
    for (index, step) in SPEED_LADDER.iter().enumerate() {
        // Compared as a ratio rather than a difference: the ladder doubles at every rung, so the
        // gap between 8 and 16 would otherwise swamp every gap below it.
        let distance = (step.rate() / rate).ln().abs();
        if distance < best {
            best = distance;
            nearest = index;
        }
    }
    nearest
}

/// How fast playback runs at a speed pair, rung or not (see [`SpeedStep::rate`]).
fn pair_rate(speed_index: u32, multiplier: u32) -> f32 {
    SpeedStep {
        speed_index,
        multiplier,
        label: "",
    }
    .rate()
}

/// Milliseconds one frame of a replay recorded at `game_speed` took.
pub fn frame_delay_ms(game_speed: u8) -> u32 {
    FRAME_DELAY_MS
        .get(game_speed as usize)
        .copied()
        .unwrap_or(FRAME_DELAY_MS[FASTEST_SPEED_INDEX as usize])
}

/// How far into the game a frame count is, in whole seconds.
pub fn frames_to_seconds(frames: u32, game_speed: u8) -> u64 {
    u64::from(frames) * u64::from(frame_delay_ms(game_speed)) / 1000
}

/// How many frames a span of seconds covers.
pub fn seconds_to_frames(seconds: i64, game_speed: u8) -> i64 {
    seconds * 1000 / i64::from(frame_delay_ms(game_speed))
}

/// Everything the playback controls need to draw themselves. The host builds it from the replay header,
/// the game's frame counter and the playback state it tracks off the command stream.
#[derive(Copy, Clone, PartialEq, Eq, Debug, Default)]
pub struct PlaybackView {
    /// How far playback has got, in frames.
    pub elapsed_frames: u32,
    /// The replay's last frame, from its header.
    pub end_frames: u32,
    /// The classic game speed the replay was recorded at, which is what its frames are timed by.
    pub game_speed: u8,
    /// Whether playback is stopped.
    pub paused: bool,
    /// The ladder position playback is running at.
    pub speed_index: u32,
    /// What the frame delay at that position is scaled by.
    pub multiplier: u32,
    /// Whether everything that gives the game's length away is withheld.
    pub spoiler_free: bool,
    /// Whether a seek has been asked for and has not taken effect yet. The game refuses a second
    /// one while the first is in flight, so a sender waits rather than losing it.
    pub seek_pending: bool,
    /// Where practising from the moment shown stands.
    pub practise: PractiseView,
}

/// What the playback controls know of practising from the moment a replay shows.
#[derive(Copy, Clone, PartialEq, Eq, Debug, Default)]
pub struct PractiseView {
    pub state: PractiseState,
    /// The game player id the side picker starts on: the viewer's own, if they played in the
    /// game; else the one whose vision alone is shown; else none, for the first player.
    pub default_side: Option<u8>,
}

/// Where practising from the moment a replay shows stands.
#[derive(Copy, Clone, PartialEq, Eq, Debug, Default)]
pub enum PractiseState {
    /// It can be asked for.
    #[default]
    Ready,
    /// This replay can't be practised from.
    Unavailable(PractiseUnavailable),
    /// The replay is followed on from the moment, this far along out of 100.
    Preparing { percent: u8 },
    /// The moment is taken, and the app opens the sandbox game.
    Opening,
    /// It didn't come about.
    Failed(PractiseFailure),
}

impl PractiseState {
    /// Whether the replay is taken up by practising from it, so nothing else may move it.
    pub fn busy(self) -> bool {
        matches!(
            self,
            PractiseState::Preparing { .. } | PractiseState::Opening
        )
    }
}

/// Why a replay can't be practised from.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum PractiseUnavailable {
    /// It was played under its map's own settings, whose triggers the sandbox doesn't run.
    MapSettings,
    /// It wasn't played on ShieldBattery, so the map file its position is rebuilt on can't be
    /// found.
    NotShieldBattery,
    /// It is at its end, past the last moment it has to play on from.
    AtEnd,
}

/// Why practising from a moment didn't come about.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum PractiseFailure {
    /// The replay's position couldn't be taken.
    NotTaken,
    /// No map file was found for the replay.
    MapNotFound,
    /// The sandbox game couldn't be opened.
    NotOpened,
}

impl PlaybackView {
    /// How far along the replay is, from 0 to 1. A replay whose header carries no end frame reads
    /// as not started, which leaves the playhead at the left rather than at either end of a track
    /// that means nothing.
    pub fn progress(&self) -> f32 {
        if self.end_frames == 0 {
            return 0.0;
        }
        (self.elapsed_frames as f32 / self.end_frames as f32).clamp(0.0, 1.0)
    }

    /// The frame `delta_secs` from where playback is, clamped to the replay.
    pub fn seek_target(&self, delta_secs: i32) -> u32 {
        let delta = seconds_to_frames(i64::from(delta_secs), self.game_speed);
        self.frame_at(i64::from(self.elapsed_frames) + delta)
    }

    /// The frame a fraction of the way through the replay.
    pub fn seek_fraction(&self, fraction: f32) -> u32 {
        self.frame_at((fraction.clamp(0.0, 1.0) * self.end_frames as f32) as i64)
    }

    /// `frame` clamped to the replay, which is where the game would clamp it to anyway.
    pub fn frame_at(&self, frame: i64) -> u32 {
        frame.clamp(0, i64::from(self.end_frames)) as u32
    }

    /// The frame `secs` of game time in, clamped to the replay.
    pub fn frame_at_secs(&self, secs: u64) -> u32 {
        let secs = i64::try_from(secs)
            .unwrap_or(i64::MAX)
            .min(i64::from(u32::MAX));
        self.frame_at(seconds_to_frames(secs, self.game_speed))
    }

    /// Where a jump to an event `secs` of game time in lands: [`SEEK_LEAD_IN_SECS`] ahead of it,
    /// or the start of the replay for an event closer to the start than that.
    pub fn event_seek_target(&self, secs: u64) -> u32 {
        self.frame_at_secs(secs.saturating_sub(SEEK_LEAD_IN_SECS))
    }

    /// Whether playback has run out of replay. The game carries on simulating past the last frame
    /// with nobody giving orders, which is nothing to watch. A replay whose header carries no end
    /// frame never runs out.
    pub fn finished(&self) -> bool {
        self.end_frames != 0 && self.elapsed_frames >= self.end_frames
    }

    /// Whether there is playback running to watch: neither stopped nor run out.
    pub fn playing(&self) -> bool {
        !self.paused && !self.finished()
    }

    /// The rung playback is standing on.
    pub fn step(&self) -> SpeedStep {
        SPEED_LADDER[current_step(self.speed_index, self.multiplier)]
    }

    /// The rung a step along the ladder moves playback to: the nearest one that runs `faster` (or
    /// slower) than playback does, or `None` where the ladder has none, so there is nothing to ask
    /// the game for and nothing to be heard. That is at either end of the ladder, and at a pair off
    /// it that runs slower than every rung.
    ///
    /// Counted from the rate playback runs at rather than from the rung it reads as (see
    /// [`Self::step`]), so from a pair between rungs a step can land on the rung the plate already
    /// shows. That is still a change of speed, in the direction asked for.
    pub fn next_step(&self, faster: bool) -> Option<SpeedStep> {
        let rate = pair_rate(self.speed_index, self.multiplier);
        if faster {
            SPEED_LADDER.into_iter().find(|step| step.rate() > rate)
        } else {
            SPEED_LADDER
                .into_iter()
                .rev()
                .find(|step| step.rate() < rate)
        }
    }
}

/// What the player asked the playback controls for this frame. Every field is what they asked for rather
/// than what happened: the shell decides what reaches the game and when.
pub struct PlaybackControlsOutcome {
    /// Where the plate is on screen, for the host's hit testing.
    pub rect: Rect,
    /// A frame to jump to.
    pub seek_to: Option<u32>,
    /// Where on the map to look once the jump lands: the place of the event whose mark was clicked.
    pub look_at: Option<MapPoint>,
    /// A speed step to move to.
    pub speed: Option<SpeedStep>,
    /// Whether playback should be stopped.
    pub paused: Option<bool>,
    /// Whether the length and the track should be withheld.
    pub spoiler_free: Option<bool>,
    /// Whether Practise from here was pressed.
    pub practise: bool,
}

impl PlaybackControlsOutcome {
    fn new() -> PlaybackControlsOutcome {
        PlaybackControlsOutcome {
            rect: Rect::NOTHING,
            seek_to: None,
            look_at: None,
            speed: None,
            paused: None,
            spoiler_free: None,
            practise: false,
        }
    }
}

/// How the plate stands in the bottom-right corner, where the game's own replay controls sit, the
/// margin it keeps from the screen's edges away: the observer panels keep the corner clear for it.
#[derive(Copy, Clone, Default, PartialEq, Debug)]
pub struct PlaybackControlsPlacement {
    /// Whether the observer dock stands on the plate's top edge, the two drawn as one panel with
    /// the plate's edge dividing them.
    pub dock_on_top: bool,
}

impl PlaybackControlsPlacement {
    /// Where the plate is on `screen` from here, which the surfaces around it are placed against
    /// before it is drawn.
    pub fn rect(self, screen: Rect) -> Rect {
        let margin = layout::screen_margin(screen);
        let right = screen.right() - margin;
        let bottom = screen.bottom() - margin;
        Rect::from_min_max(
            pos2(right - PANEL_WIDTH, bottom - PANEL_HEIGHT),
            pos2(right, bottom),
        )
    }
}

/// Draws the playback controls at `placement`, fading and sliding it in and out. Returns nothing at
/// all once it is gone, which is when the game's own plate may come back.
///
/// `events` are the timeline's, which the standard form's track is ticked with, and `hotkeys` are
/// what the plate's hover cards name.
pub fn render_playback_controls(
    view: &PlaybackView,
    ctx: &Context,
    shown: bool,
    placement: PlaybackControlsPlacement,
    events: &[TimelineEventView],
    hotkeys: &Hotkeys,
) -> Option<PlaybackControlsOutcome> {
    let id = Id::new("sb_playback_controls");
    let margin = layout::screen_margin(ctx.viewport_rect());
    let area = Area::new(id)
        .anchor(Align2::RIGHT_BOTTOM, vec2(-margin, -margin))
        .order(Order::Foreground);
    let inner = motion::presence_area(ctx, id.with("presence"), shown, area, |ui| {
        let joined = placement.dock_on_top.then_some(tiers::Joined {
            edge: tiers::Edge::Top,
            divides: true,
        });
        tiers::tier0_panel_joined(ui, joined, |ui| {
            ui.set_width(CONTENT_WIDTH);
            draw_plate(ui, view, events, hotkeys)
        })
        .inner
    })?;
    let mut outcome = inner.inner;
    outcome.rect = inner.response.rect;
    Some(outcome)
}

fn draw_plate(
    ui: &mut Ui,
    view: &PlaybackView,
    events: &[TimelineEventView],
    hotkeys: &Hotkeys,
) -> PlaybackControlsOutcome {
    // The rows are stacked by the gaps written here and by nothing else: the plate's height is the
    // footprint its two forms share, and egui's own spacing between items would add to it.
    ui.spacing_mut().item_spacing = Vec2::ZERO;
    let mut outcome = PlaybackControlsOutcome::new();
    let mut hint = Hint::new(hotkeys);
    // Nothing moves the replay while it is followed from a moment to practise it.
    if view.practise.state.busy() {
        ui.disable();
    }
    row(ui, INFO_ROW, |ui| {
        draw_info_row(ui, view, &mut outcome, &mut hint)
    });
    ui.add_space(ROW_GAP);
    row(ui, TRACK_ROW, |ui| {
        if view.spoiler_free {
            draw_hidden_length(ui, &mut outcome, &mut hint);
        } else {
            draw_track_row(ui, view, events, &mut outcome, &mut hint);
        }
    });
    ui.add_space(ROW_GAP);
    row(ui, CHIP_ROW, |ui| {
        draw_jump_row(ui, view, &mut outcome, &mut hint)
    });
    hint.draw(ui);
    outcome
}

/// The hover card for whichever of the plate's controls the pointer is resting on: what it does,
/// and the key that does the same without the pointer.
struct Hint<'a> {
    hotkeys: &'a Hotkeys,
    /// Where the pointer is, what the control does, a line more about it, and the keycaps of its
    /// key, once a control is found under it.
    shown: Option<(Pos2, String, Option<String>, Vec<&'static str>)>,
}

impl<'a> Hint<'a> {
    fn new(hotkeys: &'a Hotkeys) -> Hint<'a> {
        Hint {
            hotkeys,
            shown: None,
        }
    }

    /// Names `action`'s key on the card for `response`, should the pointer be resting on it.
    fn action(&mut self, response: &Response, title: impl FnOnce() -> String, action: Action) {
        let hotkeys = self.hotkeys;
        self.hovered(response, title, || {
            hotkeys.chord_for(action).map(|chord| (chord, false))
        });
    }

    /// Puts `title` and `key` on the card for `response`, should the pointer be resting on it: the
    /// chord, and whether it is pressed with `Shift`. The card's contents are only worked out for
    /// the one control under the pointer.
    fn hovered(
        &mut self,
        response: &Response,
        title: impl FnOnce() -> String,
        key: impl FnOnce() -> Option<(Chord, bool)>,
    ) {
        if self.shown.is_some() {
            return;
        }
        let Some(pointer) = response.hover_pos() else {
            return;
        };
        let keycaps = key().map_or_else(Vec::new, |(chord, shift)| chord.keycaps(shift));
        self.shown = Some((pointer, title(), None, keycaps));
    }

    /// Puts `title` and the line `note` on the card for `response`, should the pointer be resting on
    /// it, for a control no key reaches.
    fn noted(&mut self, response: &Response, title: impl FnOnce() -> String, note: String) {
        if self.shown.is_some() {
            return;
        }
        let Some(pointer) = response.hover_pos() else {
            return;
        };
        self.shown = Some((pointer, title(), Some(note), Vec::new()));
    }

    fn draw(self, ui: &Ui) {
        let Some((pointer, title, note, keycaps)) = self.shown else {
            return;
        };
        // Over the control rather than under it: the plate sits on the screen's bottom edge, and a
        // card hung below would only be flipped back up over it.
        widgets::tooltip_above(
            ui.ctx(),
            Id::new("sb_playback_controls").with("hint"),
            pointer,
            |ui| widgets::hint_card(ui, &title, note.as_deref(), &keycaps),
        );
    }
}

/// One row of the plate, laid out left to right with only the gaps its cells ask for.
fn row(ui: &mut Ui, height: f32, add: impl FnOnce(&mut Ui)) {
    ui.allocate_ui_with_layout(
        vec2(CONTENT_WIDTH, height),
        Layout::left_to_right(Align::Center),
        |ui| {
            ui.spacing_mut().item_spacing = Vec2::ZERO;
            ui.set_min_height(height);
            add(ui);
        },
    );
}

/// The row that says where playback is and how fast it is running: the elapsed clock at one end and
/// the speed stepper at the other, with the spoiler-free form's stopped tag beside the clock.
fn draw_info_row(
    ui: &mut Ui,
    view: &PlaybackView,
    outcome: &mut PlaybackControlsOutcome,
    hint: &mut Hint,
) {
    clock(
        ui,
        view.elapsed_frames,
        view.game_speed,
        CLOCK_SIZE,
        CLOCK_WIDTH,
        theme::TEXT_PRIMARY,
    );
    let mut slack = CONTENT_WIDTH - CLOCK_WIDTH - STEPPER_WIDTH;
    if view.spoiler_free {
        ui.add_space(ITEM_GAP);
        // The slot is spent whether or not playback is stopped, so starting and stopping it does
        // not slide the stepper along the row.
        if view.paused {
            widgets::tag_exact(
                ui,
                &small_label(),
                &tr!("playbackControls.paused", "Paused"),
                TagStyle::Amber,
                vec2(PAUSED_TAG_WIDTH, TAG_HEIGHT),
            );
        } else {
            ui.allocate_exact_size(vec2(PAUSED_TAG_WIDTH, TAG_HEIGHT), Sense::hover());
        }
        slack -= ITEM_GAP + PAUSED_TAG_WIDTH;
    }
    let practise_width = practise_button_width(ui, slack - ITEM_GAP * 2.0);
    ui.add_space(ITEM_GAP);
    draw_practise_button(ui, view, practise_width, outcome, hint);
    ui.add_space(slack - ITEM_GAP - practise_width);
    draw_speed_stepper(ui, view, outcome, hint);
}

/// The size of the glyph on Practise from here.
const PRACTISE_ICON: f32 = 15.0;
/// The room on either side of what Practise from here holds, and between its glyph and label.
const PRACTISE_PAD: f32 = 7.0;

/// The label Practise from here carries where it has room for one.
fn practise_label() -> String {
    tr!("playbackControls.practise", "Practise")
}

/// How wide Practise from here is in `room`: its glyph and label, or its glyph alone where the
/// label doesn't fit.
fn practise_button_width(ui: &Ui, room: f32) -> f32 {
    let label = small_label().galley(ui, &practise_label());
    let labeled = PRACTISE_PAD * 3.0 + PRACTISE_ICON + label.size().x;
    match labeled <= room {
        true => labeled.ceil(),
        false => BOX_SIZE,
    }
}

/// Practise from here: an outlined control with the Try glyph, its label beside it where `width`
/// has room for it. Its hover card says what it does, or why this replay can't be practised from.
fn draw_practise_button(
    ui: &mut Ui,
    view: &PlaybackView,
    width: f32,
    outcome: &mut PlaybackControlsOutcome,
    hint: &mut Hint,
) {
    let available = matches!(
        view.practise.state,
        PractiseState::Ready | PractiseState::Failed(_)
    );
    let sense = match available {
        true => Sense::click(),
        false => Sense::hover(),
    };
    let (rect, response) = ui.allocate_exact_size(vec2(width, BOX_SIZE), sense);
    let note = match view.practise.state {
        PractiseState::Unavailable(PractiseUnavailable::MapSettings) => tr!(
            "playbackControls.practiseMapSettings",
            "A game played under its map's own settings can't be practised from: the sandbox \
             doesn't run the map's triggers."
        ),
        PractiseState::Unavailable(PractiseUnavailable::NotShieldBattery) => tr!(
            "playbackControls.practiseNotShieldBattery",
            "Only a game played on ShieldBattery can be practised from: its map is found from \
             the game's record."
        ),
        PractiseState::Unavailable(PractiseUnavailable::AtEnd) => tr!(
            "playbackControls.practiseAtEnd",
            "Go back from the end of the replay to practise from a moment of it."
        ),
        _ => tr!(
            "playbackControls.practiseNote",
            "Plays on from this moment in the sandbox, as one of the players, the others doing \
             what they did in the game."
        ),
    };
    hint.noted(
        &response,
        || tr!("playbackControls.practiseTitle", "Practise from here"),
        note,
    );
    if !ui.is_rect_visible(rect) {
        return;
    }
    ui.scope(|ui| {
        if !available {
            ui.multiply_opacity(theme::DISABLED_OPACITY);
        }
        let corner_radius = theme::radius(theme::RADIUS_CHIP);
        ui.painter().add(Shape::rect_stroke(
            rect,
            corner_radius,
            Stroke::new(theme::HAIRLINE, theme::CHIP_STROKE),
            StrokeKind::Inside,
        ));
        if available {
            widgets::state_overlay(ui, &response, rect, corner_radius);
            widgets::focus_ring(ui, &response, rect, corner_radius);
        }
        let color = match available && response.hovered() {
            true => theme::TEXT_PRIMARY,
            false => theme::TEXT_SECONDARY,
        };
        let icon_x = match width > BOX_SIZE {
            true => rect.left() + PRACTISE_PAD + PRACTISE_ICON * 0.5,
            false => rect.center().x,
        };
        crate::sandbox::icons::paint_icon(
            ui.painter(),
            pos2(icon_x, rect.center().y),
            PRACTISE_ICON,
            crate::sandbox::icons::Icon::Try,
            color,
        );
        if width > BOX_SIZE {
            let galley = small_label()
                .with_color(color)
                .galley(ui, &practise_label());
            let at = pos2(
                rect.left() + PRACTISE_PAD * 2.0 + PRACTISE_ICON,
                rect.center().y - galley.size().y * 0.5,
            );
            ui.painter().galley(at, galley, color);
        }
    });
    if available && response.clicked() {
        outcome.practise = true;
    }
}

/// The speed stepper: one step down, the rung playback is on, one step up.
fn draw_speed_stepper(
    ui: &mut Ui,
    view: &PlaybackView,
    outcome: &mut PlaybackControlsOutcome,
    hint: &mut Hint,
) {
    let step = view.step();
    // Arrows rather than words: they read the same in every language, and a stepper whose ends
    // carried a translated verb would be a paragraph wide in some of them. The verb is on the hover
    // card, which has the room.
    let slower_step = view.next_step(false);
    let slower = stepper_button(ui, SpeedArrow::Slower, slower_step.is_some());
    hint.action(
        &slower,
        || tr!("playbackControls.slower", "Slower"),
        Action::SpeedDown,
    );
    if slower.clicked() {
        outcome.speed = slower_step;
    }
    ui.add_space(ITEM_GAP);
    widgets::text_cell(
        ui,
        &text::numeral(SPEED_SIZE),
        &tr!(
            "playbackControls.speed",
            "\u{d7}{{rate}}",
            rate = step.label
        ),
        vec2(SPEED_WIDTH, INFO_ROW),
        Align::Center,
    );
    ui.add_space(ITEM_GAP);
    let faster_step = view.next_step(true);
    let faster = stepper_button(ui, SpeedArrow::Faster, faster_step.is_some());
    hint.action(
        &faster,
        || tr!("playbackControls.faster", "Faster"),
        Action::SpeedUp,
    );
    if faster.clicked() {
        outcome.speed = faster_step;
    }
}

/// The track row of the standard form: where the replay is, how long it runs, and the one click
/// that stops saying so.
fn draw_track_row(
    ui: &mut Ui,
    view: &PlaybackView,
    events: &[TimelineEventView],
    outcome: &mut PlaybackControlsOutcome,
    hint: &mut Hint,
) {
    let marked = marked_events(view, events);
    let markers: Vec<TrackMarker> = marked.iter().map(|(_, marker)| *marker).collect();
    // Flush, so the bar's start lines up with the clock over it and the jumps under it: the head's
    // room at that end comes out of the plate's padding.
    let track = widgets::scrub_track_marked_flush(
        ui,
        view.progress(),
        vec2(TRACK_WIDTH, TRACK_ROW),
        &markers,
    );
    if let Some(target) = track.target {
        outcome.seek_to = Some(view.seek_fraction(target));
    }
    if let Some((events, _)) = track.clicked_marker.and_then(|index| marked.get(index)) {
        let event = events[0];
        outcome.seek_to = Some(view.event_seek_target(event.secs));
        outcome.look_at = event.position;
    }
    if let Some((events, _)) = track.hovered_marker.and_then(|index| marked.get(index))
        && let Some(pointer) = track.response.hover_pos()
    {
        draw_marker_card(ui, pointer, events);
    }
    ui.add_space(ITEM_GAP);
    clock(
        ui,
        view.end_frames,
        view.game_speed,
        LENGTH_SIZE,
        LENGTH_WIDTH,
        theme::TEXT_SECONDARY,
    );
    ui.add_space(ITEM_GAP);
    let eye = eye_button(ui);
    hint.action(
        &eye,
        || tr!("playbackControls.hideLength", "Hide length"),
        Action::ToggleSpoilerFree,
    );
    if eye.clicked() {
        outcome.spoiler_free = Some(true);
    }
}

/// The events the track is ticked with, each beside the marker standing for it.
///
/// None at all in the spoiler-free form, and none for a replay whose header carries no length: a
/// marker stands at its fraction of the replay, so a marker ahead of the playhead says the game runs
/// at least that long and every marker together says how far through it playback is. An event past
/// the replay's end has no place on the track and is left off it.
///
/// Only the events that change the course of the game are marked ([`Significance::Key`]), and every
/// fight the timeline lists: the rest are listed on the timeline, and marked as well they would bury
/// the ones that matter. A fight is the game's story wherever it is told, and there are few enough
/// of them to mark them all.
///
/// Events of one color that land on the same point of the track share a marker, which stands for
/// all of them, the first in `events`' order leading: they could not be picked one from another on
/// the track, and a long game's whole timeline would otherwise draw thousands of markers a frame.
fn marked_events<'a>(
    view: &PlaybackView,
    events: &'a [TimelineEventView],
) -> Vec<(Vec<&'a TimelineEventView>, TrackMarker)> {
    if view.spoiler_free || view.end_frames == 0 {
        return Vec::new();
    }
    let mut marked: Vec<(Vec<&TimelineEventView>, TrackMarker)> = Vec::new();
    let mut points: HashMap<(i32, Color32), usize> = HashMap::new();
    for event in events {
        if event.significance != Significance::Key && !event.kind.is_fight() {
            continue;
        }
        let Ok(secs) = i64::try_from(event.secs) else {
            continue;
        };
        let frame = seconds_to_frames(secs, view.game_speed);
        if frame > i64::from(view.end_frames) {
            continue;
        }
        let fraction = frame as f32 / view.end_frames as f32;
        let point = (fraction * TRACK_WIDTH).round() as i32;
        match points.entry((point, event.color)) {
            Entry::Occupied(index) => marked[*index.get()].0.push(event),
            Entry::Vacant(slot) => {
                slot.insert(marked.len());
                let marker = TrackMarker {
                    fraction,
                    color: event.color,
                };
                marked.push((vec![event], marker));
            }
        }
    }
    marked
}

/// The most events one marker's card lists: the marker stands for more where a long stretch of the
/// game lands on one point of the track, and the card is a glance rather than the timeline.
const MARKER_CARD_EVENTS: usize = 4;

/// Names the events under the pointer and when they happened.
fn draw_marker_card(ui: &Ui, pointer: Pos2, events: &[&TimelineEventView]) {
    // Over the track rather than under it, where the plate's own buttons are.
    widgets::tooltip_above(
        ui.ctx(),
        Id::new("sb_playback_controls").with("marker"),
        pointer,
        |ui| {
            ui.spacing_mut().item_spacing = vec2(theme::SPACE_SM, theme::SPACE_XS);
            for event in events.iter().take(MARKER_CARD_EVENTS) {
                draw_marker_card_row(ui, event);
            }
        },
    );
}

/// One event's row on a marker's card: whose it was, what happened, and when.
///
/// Set on one baseline rather than centered in a row, since the name and the clock are in faces of
/// different heights, and the dot at the middle of the letters rather than of the line.
fn draw_marker_card_row(ui: &mut Ui, event: &TimelineEventView) {
    let body = |weight, color| text::body(MARKER_CARD_TEXT, weight).with_color(color);
    let mut parts = Vec::new();
    if let Some(name) = &event.name {
        parts.push(body(BodyWeight::Medium, theme::TEXT_PRIMARY).galley(ui, name));
    }
    let label_color = match event.name {
        Some(_) => theme::TEXT_SECONDARY,
        None => theme::TEXT_PRIMARY,
    };
    parts.push(body(BodyWeight::Medium, label_color).galley(ui, &event.label()));
    if let Some(detail) = event.kind.detail() {
        parts.push(body(BodyWeight::Regular, theme::TEXT_SECONDARY).galley(ui, &detail));
    }
    parts.push(
        text::numeral(MARKER_CARD_TEXT)
            .with_color(theme::TEXT_DIM)
            .galley(ui, &clock_text(event.secs)),
    );
    let gap = ui.spacing().item_spacing.x;
    let ascent = parts
        .iter()
        .map(|galley| text::baseline(galley))
        .fold(0.0, f32::max);
    let descent = parts
        .iter()
        .map(|galley| galley.size().y - text::baseline(galley))
        .fold(0.0, f32::max);
    let width = MARKER_CARD_DOT
        + parts
            .iter()
            .map(|galley| gap + galley.size().x)
            .sum::<f32>();
    let (rect, _) = ui.allocate_exact_size(vec2(width, ascent + descent), Sense::hover());
    let baseline = rect.top() + ascent;
    ui.painter().circle_filled(
        pos2(
            rect.left() + MARKER_CARD_DOT * 0.5,
            baseline - MARKER_CARD_TEXT * LETTER_MIDDLE,
        ),
        MARKER_CARD_DOT * 0.5,
        event.color,
    );
    let mut x = rect.left() + MARKER_CARD_DOT;
    for galley in parts {
        x += gap;
        let top = baseline - text::baseline(&galley);
        let advance = galley.size().x;
        text::paint(ui.painter(), pos2(x, top), galley);
        x += advance;
    }
}

/// Text size of a marker card's rows.
const MARKER_CARD_TEXT: f32 = 13.0;

/// How far above the baseline the middle of a line of mixed-case letters sits, as a share of the
/// text size: between the tops of the lowercase letters and of the capitals.
const LETTER_MIDDLE: f32 = 0.33;

/// What stands in for the track in the spoiler-free form: the reason it is not there, and the one
/// click that brings it back. A click and never a hover, because a pointer crossing the plate on
/// its way somewhere else must not spoil the game the viewer asked not to be told about.
fn draw_hidden_length(ui: &mut Ui, outcome: &mut PlaybackControlsOutcome, hint: &mut Hint) {
    widgets::text_cell(
        ui,
        &small_label().with_color(theme::TEXT_DIM),
        &tr!("playbackControls.lengthHidden", "Length hidden"),
        vec2(HIDDEN_LABEL_WIDTH, TRACK_ROW),
        Align::LEFT,
    );
    ui.add_space(ITEM_GAP);
    let reveal = widgets::chip_button(
        ui,
        &small_label(),
        &tr!("playbackControls.reveal", "Reveal"),
        vec2(REVEAL_WIDTH, TAG_HEIGHT + 4.0),
    );
    hint.action(
        &reveal,
        || tr!("playbackControls.showLength", "Show length"),
        Action::ToggleSpoilerFree,
    );
    if reveal.clicked() {
        outcome.spoiler_free = Some(false);
    }
}

/// The row of fixed jumps around the play control, which is how a viewer moves through a replay
/// without aiming at a track.
fn draw_jump_row(
    ui: &mut Ui,
    view: &PlaybackView,
    outcome: &mut PlaybackControlsOutcome,
    hint: &mut Hint,
) {
    // Set in the body face rather than the numeral one, which every other number here uses: a jump
    // step is a signed label, and the condensed face draws its plus small and high above its minus,
    // which would leave the six chips reading as two different rows.
    let spec = text::body(CHIP_SIZE, BodyWeight::Semibold).with_color(theme::TEXT_SECONDARY);
    let half = JUMP_STEPS.len() / 2;
    for (index, delta) in JUMP_STEPS.into_iter().enumerate() {
        if index > 0 {
            ui.add_space(CHIP_GAP);
        }
        if index == half {
            let show_play = !view.playing();
            let play = play_pause_button(ui, show_play, PLAY_SIZE);
            let title = || match show_play {
                true => tr!("playbackControls.play", "Play"),
                false => tr!("playbackControls.pause", "Pause"),
            };
            hint.action(&play, title, Action::PauseResume);
            if play.clicked() {
                outcome.paused = Some(view.playing());
            }
            ui.add_space(CHIP_GAP);
        }
        let chip =
            widgets::chip_button(ui, &spec, &jump_label(delta), vec2(CHIP_WIDTH, CHIP_HEIGHT));
        let hotkeys = hint.hotkeys;
        hint.hovered(&chip, || jump_title(delta), || jump_chord(hotkeys, delta));
        if chip.clicked() {
            outcome.seek_to = Some(view.seek_target(delta));
        }
    }
}

/// What a jump chip does, in words: its own label is the step alone.
fn jump_title(delta_secs: i32) -> String {
    let magnitude = delta_secs.unsigned_abs();
    let minutes = magnitude.is_multiple_of(60);
    match (delta_secs < 0, minutes) {
        (true, true) => tr_plural!(
            "playbackControls.backMinutes",
            magnitude / 60,
            one = "Back {{count}} minute",
            other = "Back {{count}} minutes"
        ),
        (true, false) => tr_plural!(
            "playbackControls.backSeconds",
            magnitude,
            one = "Back {{count}} second",
            other = "Back {{count}} seconds"
        ),
        (false, true) => tr_plural!(
            "playbackControls.forwardMinutes",
            magnitude / 60,
            one = "Forward {{count}} minute",
            other = "Forward {{count}} minutes"
        ),
        (false, false) => tr_plural!(
            "playbackControls.forwardSeconds",
            magnitude,
            one = "Forward {{count}} second",
            other = "Forward {{count}} seconds"
        ),
    }
}

/// The seek key that makes the same jump as the chip for `delta_secs`, and whether it is pressed
/// with `Shift`. `None` for a step no seek key takes.
fn jump_chord(hotkeys: &Hotkeys, delta_secs: i32) -> Option<(Chord, bool)> {
    let action = match delta_secs < 0 {
        true => Action::SeekBackward,
        false => Action::SeekForward,
    };
    let (held, shift) = match delta_secs.abs() {
        SEEK_STEP_SECS => (Held::Bare, false),
        SEEK_STEP_LONG_SECS => (Held::Bare, true),
        SEEK_STEP_LONGEST_SECS => (Held::Ctrl, false),
        _ => return None,
    };
    Some((hotkeys.chord_held(action, held)?, shift))
}

/// How a jump chip reads: the direction, how far, and the unit it is measured in.
fn jump_label(delta_secs: i32) -> String {
    let sign = if delta_secs < 0 { "\u{2212}" } else { "+" };
    let magnitude = delta_secs.unsigned_abs();
    if magnitude.is_multiple_of(60) {
        tr!(
            "playbackControls.jumpMinutes",
            "{{step}}m",
            step = format!("{sign}{}", magnitude / 60)
        )
    } else {
        tr!(
            "playbackControls.jumpSeconds",
            "{{step}}s",
            step = format!("{sign}{magnitude}")
        )
    }
}

/// One clock, in its own fixed column so a replay crossing an hour moves nothing beside it.
fn clock(ui: &mut Ui, frames: u32, game_speed: u8, size: f32, width: f32, color: Color32) {
    widgets::text_cell(
        ui,
        &text::numeral(size).with_color(color),
        &clock_text(frames_to_seconds(frames, game_speed)),
        vec2(width, TRACK_ROW),
        Align::LEFT,
    );
}

/// The small capitals the plate's own words are set in, which is every word on it: it is a plate of
/// numbers, and a label here is telling the viewer what a number means.
fn small_label() -> text::TextSpec {
    text::column_label().with_color(theme::TEXT_SECONDARY)
}

/// Seconds as a game clock reads them, growing an hours field only once there is one.
fn clock_text(seconds: u64) -> String {
    let minutes = seconds / 60;
    let seconds = seconds % 60;
    if minutes >= 60 {
        format!("{}:{:02}:{seconds:02}", minutes / 60, minutes % 60)
    } else {
        format!("{minutes}:{seconds:02}")
    }
}

/// Which way an end of the speed stepper moves playback along the ladder.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub(crate) enum SpeedArrow {
    Slower,
    Faster,
}

/// Side of the square a stepper's arrow is drawn in, which its 24-unit grid is scaled to.
pub(crate) const ARROW_SIZE: f32 = 20.0;

/// One end of the speed stepper, drawn as Material Symbols' double arrow pointing the way it moves
/// playback: up the ladder for faster, down it for slower. Stroked rather than typed, so no font has
/// to carry the glyph, and the strokes are tessellated at whatever scale the screen is drawn at.
///
/// An end with no rung to step to (see [`PlaybackView::next_step`]) is drawn at the disabled opacity
/// and takes no click, so pressing it neither asks for a change nor makes the click sound. It still
/// senses the pointer resting on it, which its hover card needs.
fn stepper_button(ui: &mut Ui, arrow: SpeedArrow, steps: bool) -> Response {
    ui.scope(|ui| {
        let sense = if steps {
            Sense::click()
        } else {
            Sense::hover()
        };
        let (rect, response) = ui.allocate_exact_size(vec2(BOX_SIZE, BOX_SIZE), sense);
        if !ui.is_rect_visible(rect) {
            return response;
        }
        if !steps {
            // Multiplied into the opacity the plate is drawn at rather than set over it, so the
            // end fades in and out with the rest of the plate.
            ui.multiply_opacity(theme::DISABLED_OPACITY);
        }
        let corner_radius = theme::radius(theme::RADIUS_CHIP);
        ui.painter().add(Shape::rect_stroke(
            rect,
            corner_radius,
            Stroke::new(theme::HAIRLINE, theme::CHIP_STROKE),
            StrokeKind::Inside,
        ));
        if steps {
            widgets::state_overlay(ui, &response, rect, corner_radius);
            widgets::focus_ring(ui, &response, rect, corner_radius);
        }
        let color = if steps && response.hovered() {
            theme::TEXT_PRIMARY
        } else {
            theme::TEXT_SECONDARY
        };
        let square = Rect::from_center_size(rect.center(), Vec2::splat(ARROW_SIZE));
        paint_speed_arrow(ui, square, arrow, color);
        response
    })
    .inner
}

/// Paints the double arrow for `arrow` into `square`.
///
/// The geometry is Material Symbols' `keyboard_double_arrow_up` at its 24px optical size, read off
/// the center lines of its outline: two chevrons six units apart, each eleven units wide and stroked
/// two units thick. The slower end is the same arrow turned over.
///
/// Anti-aliasing a stroke depends on where it falls between pixels, so two chevrons placed
/// independently at a fractional scale can come out with different weights. The square is put on
/// whole pixels and the gap between the chevrons is a whole number of them, so the second is the
/// first moved over and the two always match, as the pause control's bars do.
pub(crate) fn paint_speed_arrow(ui: &Ui, square: Rect, arrow: SpeedArrow, color: Color32) {
    let pixels_per_point = ui.ctx().pixels_per_point();
    let snap = |points: f32| (points * pixels_per_point).round().max(1.0) / pixels_per_point;
    let square = square.round_to_pixels(pixels_per_point);
    let scale = square.width() / 24.0;
    let flip = |y: f32| match arrow {
        SpeedArrow::Faster => y,
        SpeedArrow::Slower => 24.0 - y,
    };
    let at = |x: f32, y: f32| square.min + vec2(x, flip(y)) * scale;
    let (apex, ends) = (12.41, 17.71);
    let near = vec![at(6.7, ends), at(12.0, apex), at(17.3, ends)];
    // The chevron farther along the arrow, six units on from the nearer one.
    let pitch = match arrow {
        SpeedArrow::Faster => -snap(6.0 * scale),
        SpeedArrow::Slower => snap(6.0 * scale),
    };
    let far = near.iter().map(|point| *point + vec2(0.0, pitch)).collect();
    let stroke = Stroke::new(1.98 * scale, color);
    ui.painter().add(Shape::line(near, stroke));
    ui.painter().add(Shape::line(far, stroke));
}

/// The control that stops and starts playback, drawn rather than typed so no font has to carry the
/// glyphs. It shows what a click would do: a triangle while there is nothing playing, stopped or
/// run out, and two bars while it is running. Filled rather than outlined, because it is the one
/// control on the plate a viewer reaches for without looking. `size` is the plate's own, or the
/// taller one a bar of full-height controls gives it.
pub(crate) fn play_pause_button(ui: &mut Ui, show_play: bool, size: Vec2) -> Response {
    let (rect, response) = ui.allocate_exact_size(size, Sense::click());
    if !ui.is_rect_visible(rect) {
        return response;
    }
    let corner_radius = theme::radius(theme::RADIUS_CHIP);
    ui.painter().rect_filled(rect, corner_radius, BLUE60);
    // A light line just inside the top edge, which is what keeps a filled control from reading as a
    // flat patch of color.
    ui.painter().add(Shape::line_segment(
        [
            pos2(rect.left() + 2.0, rect.top() + theme::HAIRLINE * 0.5),
            pos2(rect.right() - 2.0, rect.top() + theme::HAIRLINE * 0.5),
        ],
        Stroke::new(theme::HAIRLINE, theme::alpha(BLUE80, 0.35)),
    ));
    widgets::state_overlay(ui, &response, rect, corner_radius);
    widgets::focus_ring(ui, &response, rect, corner_radius);
    let centre = rect.center();
    let glyph = theme::TEXT_PRIMARY;
    if show_play {
        // Optically centered rather than geometrically: a triangle's mass sits behind its point, so
        // a centered bounding box reads as pushed to the right.
        let half = 6.0;
        let left = centre.x - half * 0.7;
        ui.painter().add(Shape::convex_polygon(
            vec![
                pos2(left, centre.y - half),
                pos2(left + half * 1.8, centre.y),
                pos2(left, centre.y + half),
            ],
            glyph,
            Stroke::NONE,
        ));
    } else {
        // egui puts each edge of a filled rect on the nearest pixel, so between whole scales two
        // bars placed independently can round to different widths. Sized and spaced in whole
        // pixels and placed once, the second is the first moved over and the two always match.
        let pixels_per_point = ui.ctx().pixels_per_point();
        let snap = |points: f32| (points * pixels_per_point).round().max(1.0) / pixels_per_point;
        let bar = vec2(snap(3.0), snap(12.0));
        let pitch = snap(7.0);
        let first = Rect::from_min_size(
            pos2(centre.x - (pitch + bar.x) / 2.0, centre.y - bar.y / 2.0)
                .round_to_pixels(pixels_per_point),
            bar,
        );
        for bar in [first, first.translate(vec2(pitch, 0.0))] {
            ui.painter().rect_filled(bar, theme::radius(1), glyph);
        }
    }
    response
}

/// The control that hides the length, drawn as the eye it switches off.
fn eye_button(ui: &mut Ui) -> Response {
    let (rect, response) = ui.allocate_exact_size(vec2(BOX_SIZE, BOX_SIZE), Sense::click());
    if !ui.is_rect_visible(rect) {
        return response;
    }
    let corner_radius = theme::radius(theme::RADIUS_CHIP);
    ui.painter().add(Shape::rect_stroke(
        rect,
        corner_radius,
        Stroke::new(theme::HAIRLINE, theme::alpha(BLUE80, 0.25)),
        StrokeKind::Inside,
    ));
    widgets::state_overlay(ui, &response, rect, corner_radius);
    widgets::focus_ring(ui, &response, rect, corner_radius);
    let color = if response.hovered() {
        theme::TEXT_PRIMARY
    } else {
        theme::TEXT_SECONDARY
    };
    let centre = rect.center();
    let (half_width, half_height) = (9.0f32, 5.0f32);
    let stroke = Stroke::new(theme::HAIRLINE + 0.3, color);
    // Two parabolic arcs meeting at the corners, which is an almond close enough to an eye at this
    // size and needs no glyph to draw.
    let mut upper = Vec::with_capacity(9);
    let mut lower = Vec::with_capacity(9);
    for step in 0..=8u8 {
        let t = -1.0 + f32::from(step) / 4.0;
        let x = centre.x + t * half_width;
        let lid = half_height * (1.0 - t * t);
        upper.push(pos2(x, centre.y - lid));
        lower.push(pos2(x, centre.y + lid));
    }
    ui.painter().add(Shape::line(upper, stroke));
    ui.painter().add(Shape::line(lower, stroke));
    ui.painter().circle_filled(centre, 2.4, color);
    response
}

#[cfg(test)]
mod tests {
    use super::*;

    fn view() -> PlaybackView {
        PlaybackView {
            elapsed_frames: 15_000,
            end_frames: 60_000,
            game_speed: 6,
            paused: false,
            speed_index: 6,
            multiplier: 1,
            spoiler_free: false,
            seek_pending: false,
            practise: Default::default(),
        }
    }

    #[test]
    fn the_plate_is_exactly_the_footprint_the_design_gives_it() {
        assert_eq!(tiers::panel_content_width(PANEL_WIDTH), CONTENT_WIDTH);
    }

    #[test]
    fn the_ladder_runs_from_a_quarter_speed_to_sixteen() {
        // The two rungs below normal come from the classic ladder's own delays (167 ms and 83 ms
        // against the fastest 42 ms), so they land within a hundredth of the labeled rate rather
        // than exactly on it.
        let expected = [0.25, 0.5, 1.0, 2.0, 4.0, 8.0, 16.0];
        for (step, expected) in SPEED_LADDER.iter().zip(expected) {
            let rate = step.rate();
            assert!(
                (rate - expected).abs() < 0.01,
                "{step:?} runs at {rate}, expected {expected}"
            );
        }
    }

    #[test]
    fn no_two_rungs_are_the_same_command() {
        for (index, step) in SPEED_LADDER.iter().enumerate() {
            for other in &SPEED_LADDER[index + 1..] {
                assert!(
                    step.speed_index != other.speed_index || step.multiplier != other.multiplier,
                    "{step:?} and {other:?} are the same command"
                );
            }
        }
    }

    fn playing_at(speed_index: u32, multiplier: u32) -> PlaybackView {
        PlaybackView {
            speed_index,
            multiplier,
            ..view()
        }
    }

    #[test]
    fn a_step_past_either_end_of_the_ladder_is_no_step_at_all() {
        let (slowest, fastest) = (SPEED_LADDER[0], SPEED_LADDER[SPEED_LADDER.len() - 1]);
        let at_slowest = playing_at(slowest.speed_index, slowest.multiplier);
        assert_eq!(at_slowest.next_step(false), None);
        assert_eq!(at_slowest.next_step(true), Some(SPEED_LADDER[1]));
        let at_fastest = playing_at(fastest.speed_index, fastest.multiplier);
        assert_eq!(at_fastest.next_step(true), None);
        assert_eq!(
            at_fastest.next_step(false),
            Some(SPEED_LADDER[SPEED_LADDER.len() - 2])
        );
        // The slowest classic speed with its delay doubled runs at half the bottom rung's pace: a
        // step down from there is no step either, and a step up lands on the bottom rung.
        let below_the_bottom = playing_at(0, 2);
        assert_eq!(below_the_bottom.next_step(false), None);
        assert_eq!(below_the_bottom.next_step(true), Some(slowest));
    }

    #[test]
    fn a_step_from_a_pair_between_rungs_lands_on_the_next_rung_in_its_direction() {
        // The classic normal speed is not a rung the plate offers. It runs between x.5 and x1 and
        // reads as the nearer x.5, so x1 is the step up from it and x.5 itself the step down.
        let classic_normal = playing_at(3, 1);
        assert_eq!(classic_normal.step().label, ".5");
        let label = |step: Option<SpeedStep>| step.map(|step| step.label);
        assert_eq!(label(classic_normal.next_step(true)), Some("1"));
        assert_eq!(label(classic_normal.next_step(false)), Some(".5"));
    }

    #[test]
    fn a_stepper_end_with_no_rung_to_step_to_fades_with_the_plate() {
        // The alpha the end's outline is painted with on a plate drawn at `plate_opacity`.
        let outline_alpha = |plate_opacity: f32| {
            let raw = egui::RawInput {
                screen_rect: Some(Rect::from_min_size(pos2(0.0, 0.0), SCREEN)),
                ..Default::default()
            };
            let mut output = Context::default().run_ui(raw, |ui| {
                ui.set_opacity(plate_opacity);
                stepper_button(ui, SpeedArrow::Faster, false);
            });
            output.textures_delta.clear();
            output
                .shapes
                .iter()
                .find_map(|clipped| match &clipped.shape {
                    Shape::Rect(rect) => Some(rect.stroke.color.a()),
                    _ => None,
                })
                .expect("the end paints an outline")
        };
        assert!(outline_alpha(0.1) < outline_alpha(1.0));
    }

    /// Clicks the middle of a stepper end drawn at the top left corner, one that `steps` or not,
    /// and reports whether it took the click, whether it asked the host for the click sound, and
    /// whether it sensed the pointer resting on it, which is what its hover card is shown from.
    fn click_stepper(steps: bool) -> (bool, bool, bool) {
        let ctx = Context::default();
        let pos = pos2(BOX_SIZE / 2.0, BOX_SIZE / 2.0);
        let button = |pressed| egui::Event::PointerButton {
            pos,
            button: egui::PointerButton::Primary,
            pressed,
            modifiers: egui::Modifiers::NONE,
        };
        let events = [
            vec![egui::Event::PointerMoved(pos)],
            vec![button(true)],
            vec![button(false)],
        ];
        let (mut clicked, mut hovered) = (false, false);
        for (frame, events) in events.into_iter().enumerate() {
            let raw = egui::RawInput {
                screen_rect: Some(Rect::from_min_size(pos2(0.0, 0.0), SCREEN)),
                time: Some(frame as f64 * 0.1),
                events,
                ..Default::default()
            };
            let mut output = ctx.run_ui(raw, |ui| {
                ui.spacing_mut().item_spacing = Vec2::ZERO;
                let response = stepper_button(ui, SpeedArrow::Faster, steps);
                clicked |= response.clicked();
                hovered |= response.hover_pos().is_some();
            });
            output.textures_delta.clear();
        }
        (clicked, widgets::take_activation(&ctx), hovered)
    }

    #[test]
    fn a_stepper_end_with_no_rung_to_step_to_takes_no_click_and_makes_no_sound_but_keeps_its_card()
    {
        // The same click on an end that steps is taken and heard, so the one below is not a miss.
        assert_eq!(click_stepper(true), (true, true, true));
        assert_eq!(click_stepper(false), (false, false, true));
    }

    #[test]
    fn every_jump_chip_names_the_key_that_makes_its_jump() {
        let hotkeys = Hotkeys::defaults();
        for delta in JUMP_STEPS {
            let (chord, shift) = jump_chord(&hotkeys, delta)
                .unwrap_or_else(|| panic!("the {delta}s chip names no key"));
            let ctrl = chord.held == Held::Ctrl;
            let modifiers = Modifiers {
                ctrl,
                command: ctrl,
                alt: chord.held == Held::Alt,
                shift,
                ..Modifiers::NONE
            };
            let expected = match delta < 0 {
                true => Action::SeekBackward,
                false => Action::SeekForward,
            };
            assert_eq!(
                hotkeys.action_for(chord.key, modifiers),
                Some(expected),
                "the {delta}s chip names {:?}",
                chord.keycaps(shift)
            );
            assert_eq!(seek_step_secs(modifiers), delta.abs(), "{delta}s");
        }
        assert_eq!(
            jump_chord(&hotkeys, -SEEK_STEP_LONG_SECS).map(|(chord, shift)| chord.keycaps(shift)),
            Some(vec!["Shift", ","])
        );
        assert_eq!(
            jump_chord(&hotkeys, SEEK_STEP_LONGEST_SECS).map(|(chord, shift)| chord.keycaps(shift)),
            Some(vec!["Ctrl", "."])
        );
    }

    #[test]
    fn game_time_comes_from_the_recorded_speed_and_not_the_playback_rate() {
        assert_eq!(frames_to_seconds(1000, 6), 42);
        assert_eq!(frames_to_seconds(1000, 0), 167);
        assert_eq!(seconds_to_frames(60, 6), 1428);
    }

    #[test]
    fn clocks_grow_an_hours_field_only_when_there_is_one() {
        assert_eq!(clock_text(0), "0:00");
        assert_eq!(clock_text(1068), "17:48");
        assert_eq!(clock_text(2492), "41:32");
        assert_eq!(clock_text(3930), "1:05:30");
    }

    #[test]
    fn an_hour_long_clock_fits_its_column() {
        let ctx = Context::default();
        crate::install_fonts_and_style(&ctx, &crate::DynamicFonts::default());
        let mut widths = None;
        ctx.run_ui(egui::RawInput::default(), |ui| {
            let width = |size| text::numeral(size).galley(ui, "1:05:30").size().x;
            widths = Some((width(CLOCK_SIZE), width(LENGTH_SIZE)));
        })
        .textures_delta
        .clear();
        let (clock, length) = widths.unwrap();
        assert!(clock <= CLOCK_WIDTH, "{clock}");
        assert!(length <= LENGTH_WIDTH, "{length}");
    }

    #[test]
    fn a_seek_never_leaves_the_replay() {
        let view = view();
        assert_eq!(view.seek_target(-100_000), 0);
        assert_eq!(view.seek_target(100_000), view.end_frames);
        assert_eq!(view.seek_fraction(0.5), 30_000);
        assert_eq!(view.seek_fraction(2.0), view.end_frames);
    }

    #[test]
    fn a_replay_with_no_recorded_length_leaves_the_playhead_at_the_start() {
        let view = PlaybackView {
            end_frames: 0,
            ..view()
        };
        assert_eq!(view.progress(), 0.0);
        assert_eq!(view.seek_fraction(0.8), 0);
        assert!(!view.finished());
    }

    #[test]
    fn playback_run_past_the_last_frame_is_not_playing_whether_or_not_it_is_stopped() {
        let view = view();
        assert!(view.playing());
        let ended = PlaybackView {
            elapsed_frames: view.end_frames + 50,
            ..view
        };
        assert!(ended.finished());
        assert!(!ended.playing());
        assert!(
            PlaybackView {
                elapsed_frames: view.end_frames - 1,
                ..view
            }
            .playing()
        );
    }

    #[test]
    fn a_jump_to_an_event_lands_the_lead_in_ahead_of_it() {
        let view = view();
        let at = |secs: i64| seconds_to_frames(secs, view.game_speed) as u32;
        assert_eq!(view.frame_at_secs(600), at(600));
        assert_eq!(
            view.event_seek_target(600),
            at(600 - SEEK_LEAD_IN_SECS as i64)
        );
        // Game time is the recorded speed's, not the fastest one's.
        let slow = PlaybackView {
            game_speed: 0,
            end_frames: 100_000,
            ..view
        };
        assert_eq!(slow.event_seek_target(600), 3562);
    }

    #[test]
    fn a_jump_to_an_event_never_leaves_the_replay() {
        let view = view();
        assert_eq!(view.event_seek_target(2), 0);
        assert_eq!(view.event_seek_target(0), 0);
        assert_eq!(view.frame_at_secs(1_000_000), view.end_frames);
        assert_eq!(view.event_seek_target(u64::MAX), view.end_frames);
    }

    fn event(secs: u64) -> TimelineEventView {
        TimelineEventView {
            secs,
            color: Color32::WHITE,
            kind: crate::observer::TimelineEventKind::ExpansionTaken,
            significance: crate::observer::Significance::Key,
            icon: None,
            name: None,
            team: None,
            position: None,
        }
    }

    #[test]
    fn markers_stand_at_their_fraction_of_the_replay() {
        // The fixture's replay runs 60,000 frames, which at the fastest speed is 2,520 seconds.
        let events = [event(1260), event(630), event(0)];
        let marked = marked_events(&view(), &events);
        let fractions: Vec<f32> = marked.iter().map(|(_, marker)| marker.fraction).collect();
        assert_eq!(fractions.len(), 3);
        assert!((fractions[0] - 0.5).abs() < 0.001, "{fractions:?}");
        assert!((fractions[1] - 0.25).abs() < 0.001, "{fractions:?}");
        assert_eq!(fractions[2], 0.0);
        assert_eq!(marked[1].0[0].secs, 630);
    }

    #[test]
    fn markers_ahead_of_the_playhead_show_only_once_the_length_does() {
        // Playback is at 15,000 frames, a quarter of the way through.
        let events = [event(2000), event(300)];
        assert_eq!(marked_events(&view(), &events).len(), 2);
        let spoiler_free = PlaybackView {
            spoiler_free: true,
            ..view()
        };
        assert!(marked_events(&spoiler_free, &events).is_empty());
        // Not even the ones behind the playhead: where they stand along the track would say how far
        // through the replay playback is.
        assert!(marked_events(&spoiler_free, &[event(300)]).is_empty());
    }

    #[test]
    fn key_events_and_every_fight_are_marked() {
        let mut listed_only = event(630);
        listed_only.significance = Significance::Notable;
        let mut small_fight = event(300);
        small_fight.significance = Significance::Notable;
        small_fight.kind = crate::observer::TimelineEventKind::FightEven {
            lost: 400,
            killed: 450,
        };
        let events = [event(1260), listed_only, small_fight];
        let marked = marked_events(&view(), &events);
        assert_eq!(marked.len(), 2);
        assert_eq!(marked[0].0[0].secs, 1260);
        assert_eq!(marked[1].0[0].secs, 300);
    }

    #[test]
    fn a_shared_marker_names_every_event_under_it() {
        let mut fight = event(630);
        fight.kind = crate::observer::TimelineEventKind::FightEven {
            lost: 900,
            killed: 1000,
        };
        let events = [event(630), fight];
        let marked = marked_events(&view(), &events);
        assert_eq!(marked.len(), 1);
        assert_eq!(marked[0].0.len(), 2);
    }

    #[test]
    fn events_on_one_point_of_the_track_share_a_marker_per_color() {
        let mut other_player = event(630);
        other_player.color = Color32::RED;
        let events = [event(630), event(630), other_player, event(1260)];
        let marked = marked_events(&view(), &events);
        assert_eq!(marked.len(), 3);
        assert!(std::ptr::eq(marked[0].0[0], &events[0]));
        assert!(std::ptr::eq(marked[1].0[0], &events[2]));
    }

    #[test]
    fn an_event_with_no_place_on_the_track_gets_no_marker() {
        let past_the_end = [event(9999)];
        assert!(marked_events(&view(), &past_the_end).is_empty());
        let no_length = PlaybackView {
            end_frames: 0,
            ..view()
        };
        assert!(marked_events(&no_length, &[event(0)]).is_empty());
    }

    fn fresh_ctx() -> Context {
        let ctx = Context::default();
        crate::install_fonts_and_style(&ctx, &crate::DynamicFonts::default());
        ctx
    }

    /// Renders `view` a few times and returns the size the plate settled on: an area takes egui a
    /// couple of passes to resolve, and its entrance only finishes once the clock has moved.
    fn settled_size(ctx: &Context, view: &PlaybackView) -> Vec2 {
        settle(ctx, view, None).0
    }

    /// Renders `view` until it settles, with the pointer resting at `pointer` if there is one, and
    /// returns the plate's size and every piece of text the last frame drew.
    fn settle(ctx: &Context, view: &PlaybackView, pointer: Option<Pos2>) -> (Vec2, Vec<String>) {
        let mut size = Vec2::ZERO;
        let mut texts = Vec::new();
        for pass in 0..6 {
            let raw = egui::RawInput {
                screen_rect: Some(Rect::from_min_size(pos2(0.0, 0.0), SCREEN)),
                time: Some(f64::from(pass) * 0.25),
                events: pointer.map(egui::Event::PointerMoved).into_iter().collect(),
                ..Default::default()
            };
            ctx.begin_pass(raw);
            size = render_playback_controls(
                view,
                ctx,
                true,
                PlaybackControlsPlacement::default(),
                &[],
                &Hotkeys::defaults(),
            )
            .map(|outcome| outcome.rect.size())
            .unwrap_or(Vec2::ZERO);
            let mut out = ctx.end_pass();
            texts.clear();
            for clipped in &out.shapes {
                collect_texts(&clipped.shape, &mut texts);
            }
            let _ = ctx.tessellate(out.shapes, ctx.pixels_per_point());
            // Layout checks have no GPU texture store to update.
            out.textures_delta.clear();
        }
        (size, texts)
    }

    const SCREEN: Vec2 = vec2(1280.0, 720.0);

    fn collect_texts(shape: &Shape, texts: &mut Vec<String>) {
        match shape {
            Shape::Text(text) => texts.push(text.galley.text().to_string()),
            Shape::Vec(shapes) => shapes.iter().for_each(|shape| collect_texts(shape, texts)),
            _ => {}
        }
    }

    /// The middle of the jump row's slot `index` on a settled plate in the default placement:
    /// a chip, counted left to right, with the play control taking the slot after the third.
    fn jump_row_point(index: usize, play: bool) -> Pos2 {
        let inset = (PANEL_WIDTH - CONTENT_WIDTH) / 2.0;
        let margin = layout::screen_margin(Rect::from_min_size(Pos2::ZERO, SCREEN));
        let left = SCREEN.x - margin - PANEL_WIDTH + inset;
        let mut x = left + index as f32 * (CHIP_WIDTH + CHIP_GAP);
        let width = if play {
            PLAY_SIZE.x
        } else {
            if index >= JUMP_STEPS.len() / 2 {
                x += PLAY_SIZE.x + CHIP_GAP;
            }
            CHIP_WIDTH
        };
        let bottom = SCREEN.y - margin - (PANEL_HEIGHT - CONTENT_HEIGHT) / 2.0;
        pos2(x + width / 2.0, bottom - CHIP_ROW / 2.0)
    }

    #[test]
    fn a_hovered_control_names_its_key() {
        // A context per pointer: each render starts the clock over, which one context would not
        // let run backwards.
        // The card is drawn over everything else, so its title is followed only by its keycaps.
        let keycaps = |pointer, title: &str| {
            let (_, texts) = settle(&fresh_ctx(), &view(), Some(pointer));
            match texts.iter().rposition(|text| text == title) {
                Some(index) => texts[index + 1..].to_vec(),
                None => panic!("no card titled {title:?} among {texts:?}"),
            }
        };
        assert_eq!(keycaps(jump_row_point(3, true), "Pause"), ["P"]);
        assert_eq!(
            keycaps(jump_row_point(0, false), "Back 5 minutes"),
            ["Ctrl", ","]
        );
        assert_eq!(
            keycaps(jump_row_point(4, false), "Forward 1 minute"),
            ["Shift", "."]
        );
        assert_eq!(
            keycaps(jump_row_point(3, false), "Forward 10 seconds"),
            ["."]
        );
    }

    /// Both forms share one footprint, so switching between them moves nothing on screen and the
    /// plate never covers more of the game than the design gave it.
    #[test]
    fn both_forms_take_the_designed_footprint() {
        let ctx = fresh_ctx();
        let standard = settled_size(&ctx, &view());
        assert_eq!(standard, vec2(PANEL_WIDTH, PANEL_HEIGHT));
        let spoiler_free = PlaybackView {
            spoiler_free: true,
            paused: true,
            speed_index: 0,
            multiplier: 4,
            elapsed_frames: 123_456,
            end_frames: 200_000,
            ..view()
        };
        assert_eq!(settled_size(&ctx, &spoiler_free), standard);
    }
}
