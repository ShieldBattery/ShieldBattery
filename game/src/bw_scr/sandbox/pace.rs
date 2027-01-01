//! A sandbox game's pause and speed.
//!
//! Both decide only how often logic steps run, never what a step does. BW's game loop runs a step
//! once the tick it scheduled the step for (`next_game_step_tick`) comes due, and the step moves
//! that tick a frame's delay further on for the frame it simulates. Every step taken is a whole
//! logic step, carrying out the queued sandbox actions and taking its network turn, so the local
//! player's commands go out and run in the order they were given at any speed.
//!
//! Paused, no step runs: each time the loop calls for one, the queued sandbox actions are carried
//! out and the next call is scheduled a frame's delay later. The game keeps drawing and taking
//! input in between, and the commands the player gives wait in the outgoing command buffer for the
//! first step after the pause, as they do while a step waits for turns. BW's own pause is left
//! alone: it is a synced command, limited to a few pauses a game, that a countdown ends. A step
//! asked for while paused runs on the next call, exactly one logic step each.
//!
//! At a speed other than 1x, frames are owed on a schedule of their own, one every frame delay
//! divided by the speed, and each call runs every step owed by then and schedules the next call
//! for the next frame owed. A loop that iterates less often than the speed needs (one drawing a
//! frame per display refresh) so runs several steps a call and keeps the rate, while one that
//! iterates often runs them one at a time. A game that can't keep up forgets the frames it owes
//! beyond [`MAX_STEPS_PER_CALL`] rather than catching up in ever larger bursts.
//!
//! The loop doesn't wait for a tick as far ahead as the frames at 0.25x are apart, but calls for
//! the step right away. So the next call is never scheduled further ahead than a frame's delay, and
//! one that comes before the next frame is owed runs no step.
//!
//! The input delay is counted in turns, a frame each, so the time a command takes to run scales
//! with the speed: twice as long at 0.5x, an eighth as long at 8x.

use std::mem;
use std::time::{Duration, Instant};

use overlay_ui::playback_controls::frame_delay_ms;
use parking_lot::Mutex;

use crate::bw_scr::BwScr;
use crate::bw_scr::draw_overlay::FASTEST_GAME_SPEED;
use crate::frame_pacing;

/// The most logic steps one call runs at a speed above 1x.
const MAX_STEPS_PER_CALL: u32 = 12;

/// How often the measured simulation rate is logged while the speed isn't 1x.
const RATE_LOG_INTERVAL: Duration = Duration::from_secs(5);

/// A speed the simulation can run at, relative to the Fastest game speed every sandbox game is
/// played at.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Speed {
    Quarter,
    Half,
    Normal,
    Double,
    Quadruple,
    Octuple,
}

/// Every speed, slowest first.
pub const SPEEDS: [Speed; 6] = [
    Speed::Quarter,
    Speed::Half,
    Speed::Normal,
    Speed::Double,
    Speed::Quadruple,
    Speed::Octuple,
];

impl Speed {
    /// The speed in quarters of 1x.
    pub fn quarters(self) -> u32 {
        match self {
            Speed::Quarter => 1,
            Speed::Half => 2,
            Speed::Normal => 4,
            Speed::Double => 8,
            Speed::Quadruple => 16,
            Speed::Octuple => 32,
        }
    }

    /// The speed that is this many quarters of 1x.
    pub fn of_quarters(quarters: u32) -> Option<Speed> {
        SPEEDS.into_iter().find(|x| x.quarters() == quarters)
    }

    /// The speed as the log shows it.
    pub fn label(self) -> &'static str {
        match self {
            Speed::Quarter => "0.25x",
            Speed::Half => "0.5x",
            Speed::Normal => "1x",
            Speed::Double => "2x",
            Speed::Quadruple => "4x",
            Speed::Octuple => "8x",
        }
    }

    /// How long a frame lasts at this speed, given how long it lasts at 1x.
    fn frame_interval(self, frame: Duration) -> Duration {
        frame * 4 / self.quarters()
    }

    /// How many frames a second this speed simulates, given how long a frame lasts at 1x.
    fn frames_per_second(self, frame: Duration) -> f64 {
        1.0 / self.frame_interval(frame).as_secs_f64()
    }
}

/// How long a frame lasts at 1x: the Fastest game speed's frame delay.
fn normal_frame() -> Duration {
    Duration::from_millis(frame_delay_ms(FASTEST_GAME_SPEED).into())
}

/// When the frames at a speed other than 1x are owed: one every `interval`, the first at
/// `anchor`, on the tick clock BW's game loop paces itself against.
#[derive(Debug)]
struct Schedule {
    interval: Duration,
    anchor: Duration,
    /// How many of the owed frames have had their step run.
    frames: u64,
}

impl Schedule {
    fn new(interval: Duration, now: Duration) -> Schedule {
        Schedule {
            interval,
            anchor: now,
            frames: 0,
        }
    }

    /// How many steps to run at `now`: every frame owed by then that hasn't had its step, at most
    /// [`MAX_STEPS_PER_CALL`], forgetting the frames owed beyond that.
    fn steps_due(&mut self, now: Duration) -> u32 {
        let elapsed = now.saturating_sub(self.anchor).as_nanos();
        let owed_by_now = u64::try_from(elapsed / self.interval.as_nanos().max(1))
            .unwrap_or(u64::MAX)
            .saturating_add(1);
        let owed = owed_by_now.saturating_sub(self.frames);
        if owed > u64::from(MAX_STEPS_PER_CALL) {
            self.frames = owed_by_now - u64::from(MAX_STEPS_PER_CALL);
            return MAX_STEPS_PER_CALL;
        }
        owed as u32
    }

    /// Notes that `steps` more frames had their step run.
    fn ran(&mut self, steps: u32) {
        self.frames += u64::from(steps);
    }

    /// When the next frame without a step is owed.
    fn next_due(&self) -> Duration {
        let offset = self.interval.as_nanos() * u128::from(self.frames);
        self.anchor + Duration::from_nanos(u64::try_from(offset).unwrap_or(u64::MAX))
    }

    /// When the game loop is to call next, `now` being the time of this call: once the next frame
    /// is owed, or `longest_wait` from now if that is sooner.
    fn next_call(&self, now: Duration, longest_wait: Duration) -> Duration {
        self.next_due().min(now + longest_wait)
    }
}

/// The frames simulated since a point on the tick clock, for logging the rate.
#[derive(Debug)]
struct RateWindow {
    started: Duration,
    frames: u64,
}

impl RateWindow {
    fn new(now: Duration) -> RateWindow {
        RateWindow {
            started: now,
            frames: 0,
        }
    }

    /// Counts `frames` simulated by `now`. Once [`RATE_LOG_INTERVAL`] has passed since the window
    /// started, returns the frames simulated in it and how long it lasted, and starts the next one.
    fn note(&mut self, frames: u64, now: Duration) -> Option<(u64, Duration)> {
        self.frames += frames;
        let elapsed = now.saturating_sub(self.started);
        if elapsed < RATE_LOG_INTERVAL {
            return None;
        }
        let frames = mem::take(&mut self.frames);
        self.started = now;
        Some((frames, elapsed))
    }
}

struct Control {
    speed: Speed,
    /// When the game was paused, and the frame it was paused on, while it is.
    paused: Option<(Instant, u32)>,
    /// How many steps were asked for while paused that haven't run yet.
    steps_asked: u32,
    /// The schedule of the speed in effect, from its first step on. `None` at 1x and while paused.
    schedule: Option<Schedule>,
    rate: Option<RateWindow>,
}

impl Control {
    const fn new() -> Control {
        Control {
            speed: Speed::Normal,
            paused: None,
            steps_asked: 0,
            schedule: None,
            rate: None,
        }
    }

    /// Starts the schedule and the rate over from the next step.
    fn restart_schedule(&mut self) {
        self.schedule = None;
        self.rate = None;
    }
}

static CONTROL: Mutex<Control> = Mutex::new(Control::new());

/// The speed the simulation runs at, and whether it is paused.
pub(super) fn panel() -> (Speed, bool) {
    let control = CONTROL.lock();
    (control.speed, control.paused.is_some())
}

/// Puts the speed back to 1x and the game out of pause, for a new game.
pub(super) fn reset_for_game_init() {
    *CONTROL.lock() = Control::new();
}

/// Sets the speed the simulation runs at.
pub(super) unsafe fn set_speed(bw: &BwScr, speed: Speed) {
    unsafe {
        let frame = bw.rollback_frame_count().unwrap_or(0);
        if speed != Speed::Normal && bw.next_game_step_tick().is_none() {
            debug!(
                "Sandbox: speed {}: analysis did not find the game loop's step tick, the speed \
                 stays as it was",
                speed.label()
            );
            return;
        }
        let mut control = CONTROL.lock();
        let old = mem::replace(&mut control.speed, speed);
        control.restart_schedule();
        drop(control);
        debug!(
            "Sandbox: speed {} -> {} at frame {frame}: {:.1} frames/s",
            old.label(),
            speed.label(),
            speed.frames_per_second(normal_frame()),
        );
    }
}

/// Pauses the simulation (`paused`) or resumes it.
pub(super) unsafe fn set_paused(bw: &BwScr, paused: bool) {
    unsafe {
        let frame = bw.rollback_frame_count().unwrap_or(0);
        let mut control = CONTROL.lock();
        match (paused, control.paused) {
            (true, None) => {
                control.paused = Some((Instant::now(), frame));
                control.restart_schedule();
                drop(control);
                debug!("Sandbox: paused at frame {frame}");
            }
            (false, Some((since, paused_at))) => {
                control.paused = None;
                control.steps_asked = 0;
                control.restart_schedule();
                drop(control);
                debug!(
                    "Sandbox: resumed at frame {frame} after {} ms paused, paused at frame \
                     {paused_at}",
                    since.elapsed().as_millis(),
                );
            }
            (true, Some((_, paused_at))) => {
                drop(control);
                debug!("Sandbox: pause: already paused, at frame {paused_at}");
            }
            (false, None) => {
                drop(control);
                debug!("Sandbox: resume: not paused, at frame {frame}");
            }
        }
    }
}

/// Asks for one logic step to run while paused.
pub(super) unsafe fn ask_for_step(bw: &BwScr) {
    unsafe {
        let mut control = CONTROL.lock();
        if control.paused.is_none() {
            drop(control);
            debug!(
                "Sandbox: step one frame: not paused, at frame {}",
                bw.rollback_frame_count().unwrap_or(0)
            );
            return;
        }
        // Logged once it has run.
        control.steps_asked += 1;
    }
}

/// Runs what a call of the game loop for a logic step comes to in a sandbox game, `step` running
/// one logic step: none while paused, unless one was asked for, and at a speed other than 1x as
/// many as are owed. Returns the last step's return value, or 0 when none ran, as replay seeking's
/// fast-forward does.
pub(super) unsafe fn run(bw: &BwScr, mut step: impl FnMut() -> usize) -> usize {
    unsafe {
        // Before deciding what to run, so that a pause or speed asked for takes effect on this
        // call; the step's own pass then finds nothing left to carry out.
        super::apply_pending(bw);
        let (speed, paused) = panel();
        if paused {
            let asked = mem::take(&mut CONTROL.lock().steps_asked);
            let mut ret = 0;
            for _ in 0..asked {
                let before = bw.rollback_frame_count().unwrap_or(0);
                ret = step();
                let after = bw.rollback_frame_count().unwrap_or(0);
                match after != before {
                    true => {
                        debug!("Sandbox: stepped one frame while paused: frame {before} -> {after}")
                    }
                    false => debug!(
                        "Sandbox: stepped one frame while paused: frame {before} -> {after}, the \
                         simulation did not advance"
                    ),
                }
            }
            schedule_call_in(bw, normal_frame());
            return ret;
        }
        if speed == Speed::Normal {
            return step();
        }
        run_at(bw, speed, step)
    }
}

/// Runs the steps owed at `speed`, which can be none, and schedules the game loop's next call.
unsafe fn run_at(bw: &BwScr, speed: Speed, mut step: impl FnMut() -> usize) -> usize {
    unsafe {
        let now = frame_pacing::tick_clock_elapsed();
        let steps = CONTROL
            .lock()
            .schedule
            .get_or_insert_with(|| Schedule::new(speed.frame_interval(normal_frame()), now))
            .steps_due(now);
        let mut ret = 0;
        let mut ran = 0;
        let mut simulated = 0;
        for _ in 0..steps {
            let before = bw.rollback_frame_count();
            ret = step();
            ran += 1;
            if bw.rollback_frame_count() == before {
                // Nothing simulated, as when the game is paused by its own pause command.
                break;
            }
            simulated += 1;
            if panel() != (speed, false) {
                break;
            }
        }
        let mut control = CONTROL.lock();
        if control.speed != speed || control.paused.is_some() {
            // Changed by an action one of the steps carried out: the loop calls again right away,
            // which goes by the new setting.
            drop(control);
            schedule_call_in(bw, Duration::ZERO);
            return ret;
        }
        let Some(schedule) = &mut control.schedule else {
            return ret;
        };
        schedule.ran(ran);
        let next_tick = frame_pacing::tick_at_or_after(schedule.next_call(now, normal_frame()));
        let report = control
            .rate
            .get_or_insert_with(|| RateWindow::new(now))
            .note(simulated, frame_pacing::tick_clock_elapsed());
        drop(control);
        bw.rollback_set_next_game_step_tick(next_tick);
        if let Some((frames, elapsed)) = report {
            debug!(
                "Sandbox: speed {}: simulated {frames} frames in {} ms ({:.1} frames/s, expected \
                 {:.1})",
                speed.label(),
                elapsed.as_millis(),
                frames as f64 / elapsed.as_secs_f64(),
                speed.frames_per_second(normal_frame()),
            );
        }
        ret
    }
}

/// Has the game loop call for its next logic step `delay` from now.
unsafe fn schedule_call_in(bw: &BwScr, delay: Duration) {
    unsafe {
        let delay = u32::try_from(delay.as_millis()).unwrap_or(u32::MAX);
        bw.rollback_set_next_game_step_tick(frame_pacing::tick_count().wrapping_add(delay));
    }
}

#[cfg(test)]
mod test {
    use std::time::Duration;

    use super::{MAX_STEPS_PER_CALL, RATE_LOG_INTERVAL, RateWindow, SPEEDS, Schedule, Speed};

    const FRAME: Duration = Duration::from_millis(42);

    fn ms(ms: u64) -> Duration {
        Duration::from_millis(ms)
    }

    fn us(us: u64) -> Duration {
        Duration::from_micros(us)
    }

    /// Runs the steps `schedule` has due at `now`, returning how many.
    fn run_due(schedule: &mut Schedule, now: Duration) -> u32 {
        let steps = schedule.steps_due(now);
        schedule.ran(steps);
        steps
    }

    #[test]
    fn each_speed_divides_the_frame_delay() {
        let intervals: Vec<Duration> = SPEEDS.iter().map(|x| x.frame_interval(FRAME)).collect();
        assert_eq!(
            intervals,
            [ms(168), ms(84), ms(42), ms(21), us(10_500), us(5_250)]
        );
        assert!((Speed::Octuple.frames_per_second(FRAME) - 190.476).abs() < 0.001);
    }

    #[test]
    fn a_new_schedule_runs_one_step_and_owes_the_next_an_interval_later() {
        let mut schedule = Schedule::new(us(5_250), ms(1000));
        assert_eq!(schedule.steps_due(ms(1000)), 1);
        schedule.ran(1);
        assert_eq!(schedule.next_due(), ms(1000) + us(5_250));
    }

    #[test]
    fn a_call_runs_every_frame_owed_since_the_last() {
        let mut schedule = Schedule::new(us(5_250), ms(1000));
        run_due(&mut schedule, ms(1000));
        // A loop drawing at 60 Hz calls about 16.7 ms later, by when three more frames are owed.
        let steps = schedule.steps_due(ms(1000) + us(16_700));
        assert_eq!(steps, 3);
        schedule.ran(steps);
        assert_eq!(schedule.next_due(), ms(1000) + us(21_000));
    }

    #[test]
    fn steps_over_time_keep_the_rate() {
        let mut schedule = Schedule::new(us(5_250), Duration::ZERO);
        let mut frames = 0;
        let mut now = Duration::ZERO;
        while now < Duration::from_secs(10) {
            frames += u64::from(run_due(&mut schedule, now));
            now += us(16_667);
        }
        // 190.5 frames a second for 10 s, to within a call's worth.
        assert!((1900..=1910).contains(&frames), "{frames}");
    }

    #[test]
    fn a_slow_speed_runs_one_step_a_call() {
        let mut schedule = Schedule::new(ms(84), ms(500));
        run_due(&mut schedule, ms(500));
        assert_eq!(schedule.next_due(), ms(584));
        assert_eq!(schedule.steps_due(ms(584)), 1);
    }

    #[test]
    fn a_call_before_the_next_frame_is_owed_runs_no_step() {
        let mut schedule = Schedule::new(ms(168), ms(500));
        assert_eq!(run_due(&mut schedule, ms(500)), 1);
        assert_eq!(schedule.next_call(ms(500), FRAME), ms(542));
        assert_eq!(run_due(&mut schedule, ms(542)), 0);
        assert_eq!(schedule.next_call(ms(630), FRAME), ms(668));
        assert_eq!(run_due(&mut schedule, ms(668)), 1);
    }

    #[test]
    fn frames_owed_beyond_the_most_a_call_runs_are_forgotten() {
        let mut schedule = Schedule::new(us(5_250), Duration::ZERO);
        run_due(&mut schedule, Duration::ZERO);
        // A second without a call owes 190 frames.
        let now = Duration::from_secs(1);
        assert_eq!(schedule.steps_due(now), MAX_STEPS_PER_CALL);
        schedule.ran(MAX_STEPS_PER_CALL);
        let next = schedule.next_due();
        assert!(next > now && next <= now + us(5_250), "{next:?}");
    }

    #[test]
    fn the_rate_is_reported_once_its_interval_has_passed() {
        let mut rate = RateWindow::new(ms(100));
        assert_eq!(rate.note(500, ms(4000)), None);
        assert_eq!(
            rate.note(452, ms(100) + RATE_LOG_INTERVAL),
            Some((952, RATE_LOG_INTERVAL))
        );
        assert_eq!(rate.note(3, ms(100) + RATE_LOG_INTERVAL + ms(10)), None);
    }

    #[test]
    fn speeds_are_labeled_by_their_multiple() {
        let labels: Vec<&str> = SPEEDS.iter().map(|x| x.label()).collect();
        assert_eq!(labels, ["0.25x", "0.5x", "1x", "2x", "4x", "8x"]);
    }
}
