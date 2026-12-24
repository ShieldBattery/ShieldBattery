//! Logs cursor movement the player's mouse doesn't account for, to tell apart what can be behind a
//! cursor that moves "on its own": SC:R moving it, a mouse reporting motion that didn't happen,
//! another device, input with no device behind it, or something outside the game moving it.
//!
//! SC:R's own cursor moves are seen as it makes them ([`game_moved_cursor`]). A few are expected
//! (a display mode change, say); a run of them is SC:R pushing the cursor around.
//!
//! The rest is only known while raw mouse input is taken (see [`super::raw_mouse`]). Each mouse
//! report removed from the queue carries the cursor position from just before its motion was
//! applied, so how far the cursor went between two consecutive reports is what the earlier one's
//! motion did to it, plus anything else that moved it in between. Windows moves the cursor by a
//! relative report's counts times a factor set by the pointer speed (1 at the default speed of 10,
//! less below it, up to 3.5 at the highest), and by some more with pointer acceleration on, so a
//! cursor that went much further than that wasn't moved by the report. Cursor moves made inside
//! this process are counted as they happen, and a pair of reports one may have happened between is
//! left out.
//!
//! What the log then shows for each case: a jump between reports with little motion in them was
//! made by something that isn't a mouse (another program moving the cursor, a touch screen); a
//! long move with counts to match came from the device named, however implausible the motion; a
//! second device handle is a second pointing device; and a device of 0 is input Windows names no
//! device for, which is what another program injects but also what a precision touchpad can send.
//!
//! A jump the way both reports around it moved, from the same device, is the mouse's own motion
//! that the game got no reports for in between. Those are only counted, apart from the jumps.

use std::cell::RefCell;
use std::fmt::Write as _;
use std::mem;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, Instant};

use winapi::shared::windef::POINT;
use winapi::um::winuser::{GetCursorPos, GetRawInputDeviceInfoW, RIDI_DEVICENAME};

use super::with_scr_hooks_disabled;

/// The shortest distance on one axis, in pixels, that counts as a jump.
const JUMP_PIXELS: u32 = 64;
/// How many times further than the pointer speed alone would take it the cursor may go before the
/// report's motion no longer explains it. Covers pointer acceleration with room to spare.
const ACCELERATION_ALLOWANCE: f32 = 8.0;
/// The smallest cosine of the angle between a jump and the motion of the two reports around it at
/// which the jump goes the way they moved: about 20 degrees.
const ALONG_MOTION_COSINE: f32 = 0.94;
/// How many jumps are logged one by one; the rest are only counted.
const LOGGED_JUMPS: u32 = 8;
/// How many devices are counted separately.
const TRACKED_DEVICES: usize = 4;
/// How many of the longest moves made by a single report are kept for the summary.
const LONGEST_MOVES: usize = 3;
/// The shortest move by SC:R, in pixels on one axis, that is logged on its own.
const GAME_MOVE_PIXELS: u32 = 16;
/// How many of SC:R's moves are logged one by one in each run of them.
const LOGGED_GAME_MOVES_PER_RUN: u32 = 3;
/// How many of SC:R's moves are logged one by one in all.
const LOGGED_GAME_MOVES: u32 = 48;
/// SC:R's moves closer together than this belong to one run.
const GAME_MOVE_RUN_GAP: Duration = Duration::from_secs(1);

static JUMPS_LOGGED: AtomicU32 = AtomicU32::new(0);
/// SC:R's cursor moves. They can come from any thread.
static GAME_MOVES: Mutex<GameMoves> = Mutex::new(GameMoves::new());

thread_local! {
    static REPORTS: RefCell<Reports> = const { RefCell::new(Reports::new()) };
}

/// A mouse report as it was removed from the queue.
#[derive(Clone, Copy)]
pub struct Report {
    /// Where the cursor was before the report's motion.
    pub point: (i32, i32),
    /// When the report was made, in the milliseconds of `MSG::time`.
    pub time: u32,
    /// The handle of the device it came from, or 0 if Windows names none (see the module docs).
    pub device: usize,
    /// The motion it reported: counts for a relative report, a position for an absolute one.
    pub counts: (i32, i32),
    pub absolute: bool,
    /// How many times the cursor had been moved from inside this process when it was removed.
    pub warps: u32,
    /// Whether it was queued after all of those moves.
    pub queued_after_warps: bool,
}

/// The cursor going further between two consecutive reports than the earlier one's motion explains.
#[derive(Clone, Copy)]
struct Jump {
    earlier: Report,
    to: (i32, i32),
    later_counts: (i32, i32),
    apart_ms: u32,
}

/// How far the cursor went on one report's motion.
#[derive(Clone, Copy)]
struct Move {
    pixels: (i32, i32),
    counts: (i32, i32),
    device: usize,
    absolute: bool,
    /// How long after the report before it the report was made, if there was one.
    after_ms: Option<u32>,
}

#[derive(Clone, Copy)]
struct Device {
    handle: usize,
    reports: u32,
    absolute_reports: u32,
}

/// What the mouse reports removed since raw input was last taken add up to.
struct Reports {
    started: Option<Instant>,
    /// The newest report, and how long after the one before it it was made.
    newest: Option<(Report, Option<u32>)>,
    count: u32,
    devices: [Option<Device>; TRACKED_DEVICES],
    from_other_devices: u32,
    jumps: u32,
    /// Jumps the way both reports around them moved: motion the game got no reports for.
    motion_without_reports: u32,
    longest: [Option<Move>; LONGEST_MOVES],
}

impl Reports {
    const fn new() -> Reports {
        Reports {
            started: None,
            newest: None,
            count: 0,
            devices: [None; TRACKED_DEVICES],
            from_other_devices: 0,
            jumps: 0,
            motion_without_reports: 0,
            longest: [None; LONGEST_MOVES],
        }
    }

    /// Takes in the next report removed. Gives the jump the cursor made since the one before it,
    /// if it went further than `pixels_per_count` times that report's counts, and not the way
    /// both reports moved.
    fn add(&mut self, report: Report, pixels_per_count: f32) -> Option<Jump> {
        self.count += 1;
        self.count_device(&report);
        let after_ms = self
            .newest
            .map(|(earlier, _)| report.time.wrapping_sub(earlier.time));
        let (earlier, earlier_after_ms) = self.newest.replace((report, after_ms))?;
        if !earlier.queued_after_warps || earlier.warps != report.warps {
            return None;
        }
        let pixels = (
            report.point.0 - earlier.point.0,
            report.point.1 - earlier.point.1,
        );
        self.keep_if_longest(Move {
            pixels,
            counts: earlier.counts,
            device: earlier.device,
            absolute: earlier.absolute,
            after_ms: earlier_after_ms,
        });
        let jumped = !earlier.absolute
            && (beyond_motion(pixels.0, earlier.counts.0, pixels_per_count)
                || beyond_motion(pixels.1, earlier.counts.1, pixels_per_count));
        if !jumped {
            return None;
        }
        if !report.absolute
            && report.device == earlier.device
            && along_motion(pixels, earlier.counts, report.counts)
        {
            self.motion_without_reports += 1;
            return None;
        }
        self.jumps += 1;
        Some(Jump {
            earlier,
            to: report.point,
            later_counts: report.counts,
            apart_ms: after_ms.unwrap_or(0),
        })
    }

    fn count_device(&mut self, report: &Report) {
        let known = self
            .devices
            .iter()
            .position(|device| device.is_some_and(|device| device.handle == report.device));
        let slot = known.or_else(|| self.devices.iter().position(|device| device.is_none()));
        let Some(slot) = slot else {
            self.from_other_devices += 1;
            return;
        };
        let device = self.devices[slot].get_or_insert(Device {
            handle: report.device,
            reports: 0,
            absolute_reports: 0,
        });
        device.reports += 1;
        if report.absolute {
            device.absolute_reports += 1;
        }
    }

    fn keep_if_longest(&mut self, mut made: Move) {
        if longer_axis(made.pixels) == 0 {
            return;
        }
        for kept in &mut self.longest {
            match kept {
                Some(kept) if longer_axis(kept.pixels) >= longer_axis(made.pixels) => (),
                Some(kept) => mem::swap(kept, &mut made),
                None => {
                    *kept = Some(made);
                    return;
                }
            }
        }
    }

    /// One line on the reports taken in, with each device described by `describe`, or `None` if
    /// there were none.
    fn summary(&self, describe: impl Fn(usize) -> String) -> Option<String> {
        if self.count == 0 {
            return None;
        }
        let seconds = self
            .started
            .map_or(0.0, |started| started.elapsed().as_secs_f32());
        let mut line = format!("Raw mouse input: {} reports in {seconds:.0} s", self.count);
        for device in self.devices.iter().flatten() {
            let _ = write!(
                line,
                "; {}: {} reports",
                describe(device.handle),
                device.reports
            );
            if device.absolute_reports != 0 {
                let _ = write!(line, " ({} absolute)", device.absolute_reports);
            }
        }
        if self.from_other_devices != 0 {
            let _ = write!(line, "; other devices: {} reports", self.from_other_devices);
        }
        let _ = write!(line, "; {} cursor jumps the mouse didn't make", self.jumps);
        if self.motion_without_reports != 0 {
            let _ = write!(
                line,
                "; {} stretches of motion the game got no reports for",
                self.motion_without_reports
            );
        }
        for (index, made) in self.longest.iter().flatten().enumerate() {
            let lead = match index {
                0 => "; longest moves on one report: ",
                _ => ", ",
            };
            let _ = write!(
                line,
                "{lead}({}, {}) px on ({}, {}) {}",
                made.pixels.0,
                made.pixels.1,
                made.counts.0,
                made.counts.1,
                match made.absolute {
                    true => "absolute",
                    false => "counts",
                },
            );
            if let Some(after_ms) = made.after_ms {
                let _ = write!(line, " {after_ms} ms after the report before");
            }
            if self.devices.iter().flatten().count() > 1 {
                let _ = write!(line, " from {}", describe(made.device));
            }
        }
        Some(line)
    }
}

fn longer_axis(pixels: (i32, i32)) -> u32 {
    pixels.0.unsigned_abs().max(pixels.1.unsigned_abs())
}

/// Whether the cursor going `pixels` on one axis is a jump that a report of `counts` on that axis
/// doesn't explain.
fn beyond_motion(pixels: i32, counts: i32, pixels_per_count: f32) -> bool {
    let pixels = pixels.unsigned_abs();
    pixels >= JUMP_PIXELS && pixels as f32 > counts.unsigned_abs() as f32 * pixels_per_count
}

/// Whether the cursor going `pixels` is within [`ALONG_MOTION_COSINE`] of the direction of
/// `earlier` and `later` counts added together. Never for counts that add up to nothing.
fn along_motion(pixels: (i32, i32), earlier: (i32, i32), later: (i32, i32)) -> bool {
    let pixels = (pixels.0 as f32, pixels.1 as f32);
    let motion = (
        earlier.0 as f32 + later.0 as f32,
        earlier.1 as f32 + later.1 as f32,
    );
    let dot = pixels.0 * motion.0 + pixels.1 * motion.1;
    let pixels_squared = pixels.0 * pixels.0 + pixels.1 * pixels.1;
    let motion_squared = motion.0 * motion.0 + motion.1 * motion.1;
    dot > 0.0
        && dot * dot >= ALONG_MOTION_COSINE * ALONG_MOTION_COSINE * pixels_squared * motion_squared
}

/// The most pixels the cursor goes per count of a relative report at a Windows pointer speed
/// (1..=20), before pointer acceleration; the highest speed's if the speed isn't known.
fn speed_scale(speed: u32) -> f32 {
    match speed {
        1..=10 => speed as f32 / 10.0,
        11..=20 => 1.0 + (speed - 10) as f32 / 4.0,
        _ => 3.5,
    }
}

/// The part of a raw input device's name that says what it is: the device class and hardware id
/// (`\\?\HID#VID_046D&PID_C08B&MI_00`), without the instance id and interface class that follow.
fn hardware_id(name: &str) -> &str {
    match name.match_indices('#').nth(1) {
        Some((end, _)) => &name[..end],
        None => name,
    }
}

fn describe_device(handle: usize) -> String {
    if handle == 0 {
        return "no device (another program or a touchpad)".into();
    }
    let mut name = [0u16; 256];
    let mut len = name.len() as u32;
    let copied = unsafe {
        GetRawInputDeviceInfoW(
            handle as *mut _,
            RIDI_DEVICENAME,
            name.as_mut_ptr().cast(),
            &mut len,
        )
    };
    if copied == u32::MAX || copied == 0 || copied as usize > name.len() {
        return format!("device {handle:#x}");
    }
    let name = String::from_utf16_lossy(&name[..copied as usize]);
    format!(
        "device {handle:#x} ({})",
        hardware_id(name.trim_end_matches('\0'))
    )
}

/// Starts over as raw input is taken: reports from before it was last given back say nothing about
/// where the cursor has been since.
pub fn raw_input_taken() {
    REPORTS.with_borrow_mut(|reports| {
        *reports = Reports::new();
        reports.started = Some(Instant::now());
    });
}

/// Takes in a mouse report removed from the queue, logging the jump the cursor made since the one
/// before it, if any.
pub fn report_removed(report: Report) {
    let pixels_per_count =
        speed_scale(super::mouse_speed::applied_speed()) * ACCELERATION_ALLOWANCE;
    let Some(jump) = REPORTS.with_borrow_mut(|reports| reports.add(report, pixels_per_count))
    else {
        return;
    };
    if JUMPS_LOGGED.fetch_add(1, Ordering::Relaxed) >= LOGGED_JUMPS {
        return;
    }
    info!(
        "Cursor jumped from ({}, {}) to ({}, {}) between two mouse reports {} ms apart that moved \
         ({}, {}) and then ({}, {}) counts, the first from {}",
        jump.earlier.point.0,
        jump.earlier.point.1,
        jump.to.0,
        jump.to.1,
        jump.apart_ms,
        jump.earlier.counts.0,
        jump.earlier.counts.1,
        jump.later_counts.0,
        jump.later_counts.1,
        describe_device(jump.earlier.device),
    );
}

/// Logs what the mouse reports since raw input was taken add up to, and starts over.
pub fn log_reports() {
    let line = REPORTS.with_borrow_mut(|reports| {
        let line = reports.summary(describe_device);
        *reports = Reports::new();
        line
    });
    if let Some(line) = line {
        info!("{line}");
    }
}

/// SC:R's cursor moves so far, and the run of them going on.
struct GameMoves {
    count: u32,
    logged: u32,
    run: Option<GameMoveRun>,
}

struct GameMoveRun {
    started: Instant,
    newest: Instant,
    moves: u32,
}

impl GameMoves {
    const fn new() -> GameMoves {
        GameMoves {
            count: 0,
            logged: 0,
            run: None,
        }
    }

    /// Counts a move made at `now`. Gives the run before it if that one just ended with moves that
    /// weren't logged, and whether to log this move.
    fn add(&mut self, now: Instant, far: bool) -> (Option<GameMoveRun>, bool) {
        self.count += 1;
        let ended = match &mut self.run {
            Some(run) if now.duration_since(run.newest) < GAME_MOVE_RUN_GAP => {
                run.newest = now;
                run.moves += 1;
                None
            }
            run => run.replace(GameMoveRun {
                started: now,
                newest: now,
                moves: 1,
            }),
        };
        let in_run = self.run.as_ref().map_or(0, |run| run.moves);
        let log = far && in_run <= LOGGED_GAME_MOVES_PER_RUN && self.logged < LOGGED_GAME_MOVES;
        if log {
            self.logged += 1;
        }
        (ended.filter(GameMoveRun::has_unlogged_moves), log)
    }
}

impl GameMoveRun {
    fn has_unlogged_moves(&self) -> bool {
        self.moves > LOGGED_GAME_MOVES_PER_RUN
    }

    fn log(&self) {
        info!(
            "SC:R moved the cursor {} times in the {} ms from its move {:.1} s ago",
            self.moves,
            self.newest.duration_since(self.started).as_millis(),
            self.started.elapsed().as_secs_f32(),
        );
    }
}

/// Notes that SC:R is about to move the cursor to `(x, y)` while a game is played.
pub fn game_moved_cursor(x: i32, y: i32) {
    let from = with_scr_hooks_disabled(|| unsafe {
        let mut cursor: POINT = mem::zeroed();
        (GetCursorPos(&mut cursor) != 0).then_some(cursor)
    });
    let far = from.is_none_or(|from| longer_axis((x - from.x, y - from.y)) >= GAME_MOVE_PIXELS);
    let (ended, log) = GAME_MOVES
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .add(Instant::now(), far);
    if let Some(ended) = ended {
        ended.log();
    }
    if log {
        match from {
            Some(from) => info!(
                "SC:R moved the cursor from ({}, {}) to ({x}, {y})",
                from.x, from.y
            ),
            None => info!("SC:R moved the cursor to ({x}, {y})"),
        }
    }
}

/// Logs how many times SC:R moved the cursor over the game, and the run of moves it ended on.
pub fn log_game_moves() {
    let (count, run) = {
        let mut moves = GAME_MOVES
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        (moves.count, moves.run.take())
    };
    if let Some(run) = run.filter(GameMoveRun::has_unlogged_moves) {
        run.log();
    }
    if count != 0 {
        info!("SC:R moved the cursor {count} times over the game");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn report(point: (i32, i32), counts: (i32, i32)) -> Report {
        Report {
            point,
            time: 0,
            device: 1,
            counts,
            absolute: false,
            warps: 0,
            queued_after_warps: true,
        }
    }

    /// The limit at the default pointer speed.
    const DEFAULT_SPEED: f32 = ACCELERATION_ALLOWANCE;

    #[test]
    fn motion_the_reports_account_for_is_no_jump() {
        let mut reports = Reports::new();
        assert!(
            reports
                .add(report((100, 100), (300, -200)), DEFAULT_SPEED)
                .is_none()
        );
        assert!(
            reports
                .add(report((400, -100), (5, 5)), DEFAULT_SPEED)
                .is_none()
        );
        assert_eq!(reports.jumps, 0);
    }

    #[test]
    fn a_cursor_that_went_far_on_little_motion_jumped() {
        let mut reports = Reports::new();
        reports.add(report((100, 100), (2, 1)), DEFAULT_SPEED);
        let jump = reports
            .add(report((900, 700), (0, 3)), DEFAULT_SPEED)
            .expect("a jump");
        assert_eq!(jump.earlier.point, (100, 100));
        assert_eq!(jump.to, (900, 700));
        assert_eq!(jump.later_counts, (0, 3));
        assert_eq!(reports.jumps, 1);
    }

    /// A report that moved far on one axis doesn't explain the cursor going far on the other.
    #[test]
    fn each_axis_needs_its_own_motion() {
        let mut reports = Reports::new();
        reports.add(report((100, 100), (400, 0)), DEFAULT_SPEED);
        assert!(
            reports
                .add(report((500, 600), (0, 0)), DEFAULT_SPEED)
                .is_some()
        );
    }

    /// A slow pointer speed makes the same counts explain less: 200 counts go 12 pixels at speed
    /// 2, so the cursor going 500 isn't their doing, while at the default speed it could be. The
    /// later report turns back, so the cursor didn't go the way the mouse moved either.
    #[test]
    fn the_pointer_speed_sets_how_far_counts_reach() {
        let slow = speed_scale(2) * ACCELERATION_ALLOWANCE;
        let mut reports = Reports::new();
        reports.add(report((100, 100), (200, 0)), slow);
        assert!(reports.add(report((600, 100), (-300, 0)), slow).is_some());

        let mut reports = Reports::new();
        reports.add(report((100, 100), (200, 0)), DEFAULT_SPEED);
        assert!(
            reports
                .add(report((600, 100), (-300, 0)), DEFAULT_SPEED)
                .is_none()
        );
    }

    /// Two reports `earlier` and `later` with the cursor `pixels` apart between them, and what
    /// that adds up to.
    fn pair(pixels: (i32, i32), earlier: (i32, i32), later: (i32, i32)) -> (Reports, Option<Jump>) {
        let mut reports = Reports::new();
        reports.add(report((1000, 1000), earlier), DEFAULT_SPEED);
        let later = report((1000 + pixels.0, 1000 + pixels.1), later);
        let jump = reports.add(later, DEFAULT_SPEED);
        (reports, jump)
    }

    /// In fast motion, a jump the way both reports around it moved is motion between them that the
    /// game got no reports for.
    #[test]
    fn a_jump_along_the_motion_is_counted_apart() {
        let cases = [
            ((-178, -138), (-11, -9), (-15, -11)),
            ((105, 65), (8, 4), (9, 3)),
            ((85, 33), (9, 3), (8, 3)),
            ((-68, -13), (-3, 0), (-6, -1)),
        ];
        for (pixels, earlier, later) in cases {
            let (reports, jump) = pair(pixels, earlier, later);
            assert!(jump.is_none(), "{pixels:?} on {earlier:?} then {later:?}");
            assert_eq!(reports.jumps, 0);
            assert_eq!(reports.motion_without_reports, 1);
        }
    }

    #[test]
    fn a_jump_across_or_against_the_motion_is_still_a_jump() {
        for pixels in [(0, 300), (-300, 0), (300, 300)] {
            let (reports, jump) = pair(pixels, (10, 0), (10, 0));
            assert!(jump.is_some(), "{pixels:?}");
            assert_eq!(reports.jumps, 1);
            assert_eq!(reports.motion_without_reports, 0);
        }
    }

    #[test]
    fn a_jump_between_reports_without_motion_is_still_a_jump() {
        let (reports, jump) = pair((800, 600), (0, 0), (0, 0));
        assert!(jump.is_some());
        assert_eq!(reports.motion_without_reports, 0);
    }

    /// Only two relative reports from one device say which way that device moved.
    #[test]
    fn a_jump_along_the_motion_of_another_device_or_an_absolute_report_is_still_a_jump() {
        let mut reports = Reports::new();
        reports.add(report((1000, 1000), (8, 4)), DEFAULT_SPEED);
        let later = Report {
            device: 2,
            ..report((1105, 1065), (9, 3))
        };
        assert!(reports.add(later, DEFAULT_SPEED).is_some());

        let mut reports = Reports::new();
        reports.add(report((1000, 1000), (8, 4)), DEFAULT_SPEED);
        let later = Report {
            absolute: true,
            ..report((1105, 1065), (40000, 30000))
        };
        assert!(reports.add(later, DEFAULT_SPEED).is_some());
    }

    #[test]
    fn speed_scales_span_the_default_and_the_fastest() {
        assert_eq!(speed_scale(10), 1.0);
        assert_eq!(speed_scale(20), 3.5);
        assert_eq!(speed_scale(0), 3.5);
        assert!(speed_scale(2) < speed_scale(10));
    }

    /// A move made inside this process after the earlier report was removed may have happened
    /// between the two reports being queued.
    #[test]
    fn a_warp_since_the_earlier_report_hides_the_pair() {
        let mut reports = Reports::new();
        reports.add(report((100, 100), (0, 0)), DEFAULT_SPEED);
        let later = Report {
            warps: 1,
            ..report((900, 700), (0, 0))
        };
        assert!(reports.add(later, DEFAULT_SPEED).is_none());
    }

    #[test]
    fn a_report_that_may_have_been_queued_before_a_warp_hides_the_pair() {
        let mut reports = Reports::new();
        let earlier = Report {
            queued_after_warps: false,
            ..report((100, 100), (0, 0))
        };
        reports.add(earlier, DEFAULT_SPEED);
        assert!(
            reports
                .add(report((900, 700), (0, 0)), DEFAULT_SPEED)
                .is_none()
        );
    }

    /// An absolute report says where the cursor goes, not how far, so any distance is its doing.
    #[test]
    fn an_absolute_report_explains_any_distance() {
        let mut reports = Reports::new();
        let earlier = Report {
            absolute: true,
            ..report((100, 100), (40000, 30000))
        };
        reports.add(earlier, DEFAULT_SPEED);
        assert!(
            reports
                .add(report((1500, 900), (0, 0)), DEFAULT_SPEED)
                .is_none()
        );
        assert_eq!(
            reports.devices[0].map(|device| device.absolute_reports),
            Some(1)
        );
        assert!(reports.longest[0].is_some_and(|made| made.absolute));
    }

    #[test]
    fn the_longest_moves_are_kept_longest_first() {
        let mut reports = Reports::new();
        let mut x = 0;
        for step in [10, 300, 0, 50, 700, 20] {
            reports.add(report((x, 0), (step, 0)), DEFAULT_SPEED);
            x += step;
        }
        reports.add(report((x, 0), (0, 0)), DEFAULT_SPEED);
        let kept: Vec<i32> = reports
            .longest
            .iter()
            .flatten()
            .map(|made| made.pixels.0)
            .collect();
        assert_eq!(kept, [700, 300, 50]);
    }

    #[test]
    fn devices_are_counted_apart_and_the_rest_together() {
        let mut reports = Reports::new();
        for device in [1, 2, 1, 0, 3, 4, 5, 1] {
            let report = Report {
                device,
                ..report((0, 0), (0, 0))
            };
            reports.add(report, DEFAULT_SPEED);
        }
        let counted: Vec<(usize, u32)> = reports
            .devices
            .iter()
            .flatten()
            .map(|device| (device.handle, device.reports))
            .collect();
        assert_eq!(counted, [(1, 3), (2, 1), (0, 1), (3, 1)]);
        assert_eq!(reports.from_other_devices, 2);
    }

    #[test]
    fn a_summary_names_each_device_and_the_longest_move() {
        let mut reports = Reports::new();
        assert!(reports.summary(|_| String::new()).is_none());
        reports.add(report((0, 0), (640, 0)), DEFAULT_SPEED);
        reports.add(report((40, 0), (0, 0)), DEFAULT_SPEED);
        let line = reports
            .summary(|handle| format!("device {handle}"))
            .expect("a summary");
        assert!(line.contains("2 reports in"), "{line}");
        assert!(line.contains("device 1: 2 reports"), "{line}");
        assert!(line.contains("0 cursor jumps"), "{line}");
        assert!(!line.contains("stretches of motion"), "{line}");
        assert!(line.contains("(40, 0) px on (640, 0) counts"), "{line}");

        reports.add(report((140, 30), (9, 3)), DEFAULT_SPEED);
        let line = reports
            .summary(|handle| format!("device {handle}"))
            .expect("a summary");
        assert!(
            line.contains("; 1 stretches of motion the game got no reports for"),
            "{line}"
        );
    }

    #[test]
    fn a_device_name_is_cut_to_its_hardware_id() {
        assert_eq!(
            hardware_id(r"\\?\HID#VID_046D&PID_C08B&MI_00#7&2a1b3c4d&0&0000#{378de44c}"),
            r"\\?\HID#VID_046D&PID_C08B&MI_00"
        );
        assert_eq!(hardware_id("no separators"), "no separators");
    }

    /// The first few moves of a run are logged, and a run that had more is reported once the next
    /// one starts.
    #[test]
    fn game_moves_are_logged_by_the_run() {
        let mut moves = GameMoves::new();
        let start = Instant::now();
        let mut logged = 0;
        for index in 0..10 {
            let (ended, log) = moves.add(start + Duration::from_millis(index * 4), true);
            assert!(ended.is_none());
            logged += u32::from(log);
        }
        assert_eq!(logged, LOGGED_GAME_MOVES_PER_RUN);
        let (ended, log) = moves.add(start + Duration::from_secs(30), true);
        assert_eq!(ended.map(|run| run.moves), Some(10));
        assert!(log);
        assert_eq!(moves.count, 11);
    }

    #[test]
    fn a_short_game_move_is_counted_but_not_logged() {
        let mut moves = GameMoves::new();
        let (ended, log) = moves.add(Instant::now(), false);
        assert!(ended.is_none());
        assert!(!log);
        assert_eq!(moves.count, 1);
    }
}
