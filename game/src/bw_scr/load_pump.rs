//! Keeps the game window responsive while SC:R loads its images and, at the game's start, its game
//! data.
//!
//! SC:R loads every image's graphics (`init_sprites`) on the main thread, after the window is up
//! and before ShieldBattery's own message loop starts. That takes a few seconds from a warm disk
//! cache and can take most of a minute from a cold one. Once the countdown ends, the main thread
//! loads the game's data (`init_game_data`: the map, its tileset, the unit and sprite data), which
//! from a cold cache takes seconds too, again with nothing checking the queue. Windows treats a
//! window whose thread hasn't checked its message queue for five seconds as not responding: it
//! ghosts the window and offers to close the program, and players take it up on that.
//!
//! Both loads open file after file, so the `open_file` hook gives them a place to check the queue
//! every [`QUEUE_CHECK_INTERVAL`]. An image load that runs past [`REDRAW_AFTER`] also redraws the
//! loading screen every [`REDRAW_INTERVAL`], showing how far it has gotten. A shorter load pays for
//! no redraws. Each image's texture records its upload into the renderer's current frame, and a
//! redraw submits the uploads recorded since the last one, so a redraw moves that work earlier
//! rather than adding it. The game data load is never drawn during, since it is building the
//! state a frame of the game would draw.

use std::cell::Cell;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, Instant};

use winapi::um::winuser::{MSG, PM_NOREMOVE, PM_QS_INPUT, PM_QS_SENDMESSAGE, PeekMessageW};

use super::BwScr;
use crate::archive_reads;

const QUEUE_CHECK_INTERVAL: Duration = Duration::from_millis(100);
const REDRAW_AFTER: Duration = Duration::from_secs(1);
const REDRAW_INTERVAL: Duration = Duration::from_millis(250);
/// How many redraws of a load are logged one by one.
const LOGGED_REDRAWS: u32 = 8;
/// The image load opens one file per image, `anim/main_000.anim` through `anim/main_998.anim`, in
/// order.
const IMAGE_COUNT: u32 = 999;
const IMAGE_PATH_PREFIX: &[u8] = b"anim/main_";
/// [`IMAGES_REACHED`] outside of an image load.
const NOT_LOADING: u32 = u32::MAX;

/// A load of SC:R's that runs on the main thread with nothing checking the message queue.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Load {
    /// `init_sprites`, every image's graphics. Redraws the loading screen as it goes.
    Images,
    /// `init_game_data`, the game's own data, as the game starts.
    GameData,
}

impl Load {
    fn name(self) -> &'static str {
        match self {
            Load::Images => "Image load",
            Load::GameData => "Game data load",
        }
    }
}

thread_local! {
    /// The load running on this thread. Taken out while a queue check or redraw runs, so the file
    /// opens those cause don't start another.
    static PUMP: Cell<Option<LoadPump>> = const { Cell::new(None) };
}

/// The image file the running image load opened last, for the loading screen to show progress
/// with.
static IMAGES_REACHED: AtomicU32 = AtomicU32::new(NOT_LOADING);

#[derive(Clone, Copy)]
struct LoadPump {
    load: Load,
    start: Instant,
    next_queue_check: Instant,
    next_redraw: Instant,
    last_open: Instant,
    opens: u32,
    queue_checks: u32,
    first_image_at: Option<Duration>,
    longest_gap: Duration,
    /// How many files had been opened when [`Self::longest_gap`] began.
    longest_gap_after: u32,
    redraws: u32,
    redraw_time: Duration,
    longest_redraw: Duration,
    #[cfg(debug_assertions)]
    debug: DebugKnobs,
}

/// Runs `run_load`, the SC:R load `load` names, checking the message queue (and for an image load,
/// redrawing the loading screen) from the file opens it makes on this thread.
pub fn run<R>(load: Load, run_load: impl FnOnce() -> R) -> R {
    let start = Instant::now();
    PUMP.set(Some(LoadPump {
        load,
        start,
        next_queue_check: start + QUEUE_CHECK_INTERVAL,
        next_redraw: start + REDRAW_AFTER,
        last_open: start,
        opens: 0,
        queue_checks: 0,
        first_image_at: None,
        longest_gap: Duration::ZERO,
        longest_gap_after: 0,
        redraws: 0,
        redraw_time: Duration::ZERO,
        longest_redraw: Duration::ZERO,
        #[cfg(debug_assertions)]
        debug: DebugKnobs::from_env(),
    }));
    if load == Load::Images {
        IMAGES_REACHED.store(0, Ordering::Relaxed);
    }
    let (result, reads) = archive_reads::measure(run_load);
    let took = start.elapsed();
    if load == Load::Images {
        IMAGES_REACHED.store(NOT_LOADING, Ordering::Relaxed);
    }
    if let Some(mut pump) = PUMP.take() {
        pump.track_gap(Instant::now());
        debug!(
            "{}: {} file opens (first image at {:?}), {} queue checks, {} redraws taking {:?} \
             (longest {:?}), longest gap between file opens {:?} after {} opens",
            load.name(),
            pump.opens,
            pump.first_image_at,
            pump.queue_checks,
            pump.redraws,
            pump.redraw_time,
            pump.longest_redraw,
            pump.longest_gap,
            pump.longest_gap_after,
        );
        debug!(
            "{} took {took:?}: {:?} in {} ReadFile calls for {} MB, {:?} outside of them",
            load.name(),
            reads.took,
            reads.calls,
            reads.bytes >> 20,
            took.saturating_sub(reads.took),
        );
    }
    result
}

/// How far the running image load has gotten, from 0.0 to 1.0, or `None` outside of one.
pub fn progress() -> Option<f32> {
    match IMAGES_REACHED.load(Ordering::Relaxed) {
        NOT_LOADING => None,
        reached => Some(reached as f32 / IMAGE_COUNT as f32),
    }
}

/// Called from SC:R's `open_file` with the normalized path (if it could be normalized), before the
/// file is opened. Does nothing outside of a load on this thread.
pub fn on_file_open(bw: &BwScr, path: Option<&[u8]>) {
    crate::stall_watch::beat();
    let Some(mut pump) = PUMP.take() else {
        return;
    };
    let now = Instant::now();
    pump.track_gap(now);
    pump.opens += 1;
    if pump.load == Load::Images
        && let Some(image) = path.and_then(image_number)
    {
        IMAGES_REACHED.store(image, Ordering::Relaxed);
        if pump.first_image_at.is_none() {
            pump.first_image_at = Some(now - pump.start);
        }
    }

    #[cfg(debug_assertions)]
    let pumping = !pump.debug.pump_off;
    #[cfg(not(debug_assertions))]
    let pumping = true;
    if pumping && now >= pump.next_queue_check {
        pump.queue_checks += 1;
        check_message_queue();
        pump.next_queue_check = Instant::now() + QUEUE_CHECK_INTERVAL;
    }
    if pumping && pump.load == Load::Images && now >= pump.next_redraw {
        let redraw_start = Instant::now();
        // egui lays out a widget it hasn't measured yet on the frame after it first appears, which
        // at the display's rate goes unseen. Redraws here are an interval apart, so each draws a
        // second frame to keep a half-laid-out loading screen from staying up for that interval.
        for _ in 0..2 {
            unsafe { bw.force_redraw_during_init() };
        }
        let redraw_end = Instant::now();
        let took = redraw_end - redraw_start;
        pump.redraws += 1;
        pump.redraw_time += took;
        pump.longest_redraw = pump.longest_redraw.max(took);
        if pump.redraws <= LOGGED_REDRAWS {
            debug!(
                "Image load redraw {} at {:?} took {took:?}",
                pump.redraws,
                redraw_start - pump.start,
            );
        }
        pump.next_redraw = redraw_end + REDRAW_INTERVAL;
    }

    #[cfg(debug_assertions)]
    if let Some(delay) = pump.debug.file_open_delay {
        std::thread::sleep(delay);
    }
    pump.last_open = Instant::now();
    PUMP.set(Some(pump));
}

impl LoadPump {
    fn track_gap(&mut self, now: Instant) {
        let gap = now - self.last_open;
        if gap > self.longest_gap {
            self.longest_gap = gap;
            self.longest_gap_after = self.opens;
        }
    }
}

/// Lets Windows see the window's thread checking its message queue, without removing anything from
/// it: input and posted messages wait for the load to finish.
///
/// Windows only counts a check that looks at input, and every check dispatches the messages other
/// threads have sent the window, so SC:R's window procedure can run here, between two of the load's
/// file opens. Of those messages, a close request would re-enter SC:R's state machine, but `forge`
/// drops close requests until the game starts. Activation and DPI changes can change the display
/// mode and resize render targets, which leaves the textures being loaded alone.
///
/// `PeekMessageW` is hooked (see `forge`), but the hook passes calls that don't remove a message
/// through unchanged.
fn check_message_queue() {
    unsafe {
        let mut msg: MSG = std::mem::zeroed();
        PeekMessageW(
            &mut msg,
            std::ptr::null_mut(),
            0,
            0,
            PM_NOREMOVE | PM_QS_INPUT | PM_QS_SENDMESSAGE,
        );
    }
}

/// The image number in a path the image load opens, `anim/main_NNN.anim`.
fn image_number(path: &[u8]) -> Option<u32> {
    let digits = path
        .strip_prefix(IMAGE_PATH_PREFIX)?
        .strip_suffix(b".anim")?;
    if digits.len() != 3 {
        return None;
    }
    std::str::from_utf8(digits).ok()?.parse().ok()
}

/// Debug build knobs for testing the pump against a slow load.
#[cfg(debug_assertions)]
#[derive(Clone, Copy)]
struct DebugKnobs {
    /// `SB_LOAD_FILE_DELAY_MS`: sleeps this long in every file open of a load, to stretch it out
    /// the way a cold disk cache does.
    file_open_delay: Option<Duration>,
    /// `SB_NO_LOAD_PUMP=1`: neither checks the message queue nor redraws during a load.
    pump_off: bool,
}

#[cfg(debug_assertions)]
impl DebugKnobs {
    fn from_env() -> DebugKnobs {
        let file_open_delay = std::env::var("SB_LOAD_FILE_DELAY_MS")
            .ok()
            .and_then(|ms| ms.parse().ok())
            .map(Duration::from_millis);
        let pump_off = std::env::var("SB_NO_LOAD_PUMP").is_ok_and(|x| x == "1");
        if file_open_delay.is_some() || pump_off {
            debug!(
                "Load pump debug knobs: file open delay {file_open_delay:?}, pump off {pump_off}"
            );
        }
        DebugKnobs {
            file_open_delay,
            pump_off,
        }
    }
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn image_numbers() {
        assert_eq!(image_number(b"anim/main_000.anim"), Some(0));
        assert_eq!(image_number(b"anim/main_998.anim"), Some(998));
        assert_eq!(image_number(b"anim/main_12.anim"), None);
        assert_eq!(image_number(b"anim/main_0123.anim"), None);
        assert_eq!(image_number(b"anim/main_abc.anim"), None);
        assert_eq!(image_number(b"anim/main_001.lo"), None);
        assert_eq!(image_number(b"sd/mainsd.anim"), None);
    }
}
