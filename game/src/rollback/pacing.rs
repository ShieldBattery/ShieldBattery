//! When a game that rolls back steps each frame, paced against the relays' session clock.
//!
//! The relays keep a clock for the session: the turn with seq `n` is due at the relay
//! [`STEP_DURATION_US`] after turn `n - 1`, and the clock stops while the whole session waits.
//! This client's home relay measures how late each of its turns arrives against it and reports the
//! figures every half second ([`LeadReport`]). The client can't see the relay's clock, and doesn't
//! need to: a report says how late turns *sent at the times this client sent them* arrived, so it
//! moves its own send times by that much. It keeps `send_zero`, the time it means turn 0 to have
//! left by, so turn `n` leaves by `send_zero + n` steps, and it steps frame `k` when it sends turn
//! `k + pipe`, its own turn `pipe` steps ahead. How many turns it keeps in the pipe (its input
//! delay) is decided elsewhere, from the rollback it measures; moving the pipe doesn't move when
//! turns leave, only which frame is on screen when they do.
//!
//! A report moves `send_zero` earlier by the 90th percentile of the lateness plus a margin, so
//! about one turn in ten arrives late and the other players roll back over it. Whole steps of a
//! correction apply at once (the game steps extra frames or puts one off); the rest is slewed at
//! [`SLEW_PER_TICK_US`] a tick, which the driver applies to the game loop's own timing as well
//! ([`Pacing::tick`] returns it), so the game runs that much faster or slower for a while: a change
//! in game speed too small to see, where moving only the schedule would just make the game skip
//! or repeat a frame once the slew crossed one. One report moves the
//! schedule by at most [`MAX_CORRECTION_US`], and a report is only trusted once every turn it
//! covers was sent after the last correction took effect, so a correction is never applied twice.
//!
//! The start is the exception. The relays' clock starts where the lockstep start became
//! confirmable on the relay that started the session, and from there expects a turn every step;
//! but each client's turns past the latency buffer it ended the start with can only follow a full
//! round of turns between the players, so the player at the far end of the slowest round starts
//! behind the clock by about that round less its buffer. The clock stops for everyone while that
//! player is further behind than the clock's slack, and every stop moves that player's schedule later along
//! with its deadlines, so it stays just as far behind until a report corrects it. So until a report
//! covering a full window has corrected the schedule, a report moves it by all it measures, up to
//! [`MAX_START_CORRECTION_US`]. Before
//! then, one that finds this client less than a step off is ignored rather than taken as the start
//! of a correction: the first few turns measured were in flight as the start ended, on time however
//! late the turns after them are, and acting on them would leave no trusted report for a whole
//! window afterwards.
//!
//! The game loop runs its ticks on its own timer, a step apart, at some point within each step of
//! the schedule. A tick near a step's edge would flip between two frames with a millisecond of
//! jitter, stepping an extra frame one tick and putting the next one off the tick after, so the
//! pacing also keeps the ticks centered in their steps: [`Pacing::phase_nudge_us`] moves the next
//! tick by up to [`SLEW_PER_TICK_US`] toward the middle, which a stall, a stop of the clock, or the
//! game loop's own drift can have moved them off.
//!
//! A rise in the lead (fewer of its own turns in the pipe) moves the frames stepped against the
//! sends sooner by a step a frame. Taken at once, the game would step a frame twice in one tick, a
//! frame the player sees skipped; instead the frame schedule lags the pipe by what is still to be
//! taken up ([`Pacing::lag_frame`]), which slews away at [`LEAD_SLEW_PER_TICK_US`] a tick, bringing
//! each tick of the game loop that much sooner. When a report moves the schedule later by whole
//! steps while such a rise is still being taken up, the two cancel on screen, so the driver takes
//! the rise up at once against them instead ([`Pacing::fold_frame_lag`]).
//!
//! When the session clock stops (everyone waited on a player who dropped, or on one running later
//! than the clock allows), the report carrying the stop moves `send_zero` later by exactly the
//! stopped time, so nobody races to make up time the session never ran. Its figures still count:
//! the relay measures every turn against a deadline that no later stop moves, and a stop moves this
//! client's sends along with its deadlines, so a report reads the same on either side of one. That
//! is what lets a player whose turns keep the clock stopping see how late they are and correct. A
//! client stalled at its own prediction limit holds its schedule still too, provisionally: if the
//! relay's clock stopped as well, the stopped time it reports replaces the provisional hold. If it
//! didn't, the first report about turns sent after the stall settles it by what it measures: had
//! the session kept running, those turns, sent on the held schedule, arrive late by however much of
//! the stall was this client's alone, and that much of the hold is undone at once so the client
//! catches up; if they arrive on time, the session waited too (the clock may not even have existed
//! yet to record it), and the hold stands.
//!
//! A stop from before this client's pacing started is the other exception. A report carries the
//! clock's stopped time since the session began, and the pacing only starts once this client steps
//! past the lockstep start: if the session waited there (a player lost its relay for a while, or
//! its turns were slow to arrive), the tick the schedule starts from came that much later, so the
//! schedule already has the stop in it. Moving it later by the stop again would leave this client
//! that far ahead of its own schedule, holding every other frame back while it waited to be caught
//! up; its turns would then leave at half the clock's rate, the clock would stop for each one, and
//! every one of those stops would move the schedule later still. The relay can't measure a client
//! more than its slack behind the clock as later than that, so only the capped corrections would
//! ever bring it back, with the whole session at half speed for minutes meanwhile. So the first
//! report's stopped time counts only if the clock could have stopped for that long since the
//! pacing started ([`Pacing::take_report`]).

use std::time::{Duration, Instant};

use rally_point_client::proto::messages::LeadReport;
use rally_point_client::proto::rollback::STEP_DURATION_US;

/// One step of the session clock.
pub const STEP: Duration = Duration::from_micros(STEP_DURATION_US);

const STEP_US: i64 = STEP_DURATION_US as i64;

/// What a report's 90th percentile is padded by: turns should arrive this far ahead of their
/// deadline.
const MARGIN_US: i64 = 3_000;

/// The most one report moves the schedule by once a full window has corrected it: two steps.
pub const MAX_CORRECTION_US: i64 = 2 * STEP_US;

/// The most one report moves the schedule by before a full window has corrected it: about a
/// second. That is more than the slowest round of the lockstep start leaves a player off the clock
/// on any link a game can be played over, and it keeps a report that misreads this client by far
/// more than that from moving the schedule by all of it.
const MAX_START_CORRECTION_US: i64 = REPORT_WINDOW_TURNS as i64 * STEP_US;

/// How fast the part of a correction smaller than a step is applied: 1 ms a tick, about 2.4% of
/// game speed.
pub const SLEW_PER_TICK_US: i64 = 1_000;

/// How fast the frame schedule takes up a rise in the lead: 4 ms a tick, about a tenth of game
/// speed, so a frame of lead takes 11 ticks to take effect and no tick steps an extra frame for it.
pub const LEAD_SLEW_PER_TICK_US: i64 = 4_000;

/// How far off the middle of its step a tick may start before the pacing nudges the game loop
/// back toward it.
const PHASE_DEAD_BAND_US: i64 = 2_000;

/// How many of this client's turns a report's window covers once the relay has measured that
/// many. A report is only trusted once every turn in its window was sent after the last change to
/// the schedule took effect.
const REPORT_WINDOW_TURNS: u64 = 24;

/// What the pacing did, for the driver's summary.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct PacingCounts {
    /// Reports that moved the schedule.
    pub corrections: u32,
    /// Their net effect, in microseconds (negative is earlier).
    pub corrected_us: i64,
    /// Provisional holds through a stall of this client's own that were undone.
    pub holds_undone: u32,
}

/// What one report did to the schedule.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct ReportOutcome {
    /// How much the session clock stopped since the report before, which moved the schedule
    /// later by that much less any time this client held still for, in microseconds.
    pub stopped_us: i64,
    /// How long the session clock had stopped for before the pacing started, in microseconds:
    /// time the schedule started with, which didn't move it.
    pub stopped_before_us: i64,
    /// How far a provisional hold through a stall of this client's own was undone, in
    /// microseconds.
    pub hold_undone_us: i64,
    /// The correction the report's lateness made, in microseconds (negative is earlier), of which
    /// `whole_steps` applied at once and the rest is slewed.
    pub correction_us: i64,
    pub whole_steps: i64,
    /// Whether this report was the first to cover a full window, from which corrections are
    /// capped.
    pub settled: bool,
}

/// When this client steps each frame. See the module docs.
#[derive(Debug)]
pub struct Pacing {
    /// When this client means turn 0 to have left by, as applied so far.
    send_zero: Instant,
    /// The part of the commanded correction not yet applied, in microseconds (negative is
    /// earlier).
    slewing_us: i64,
    /// How much later than the pipe has them the frames are stepped against the sends, in
    /// microseconds: a rise in the lead not taken up yet, or below 0 one taken up against a later
    /// schedule ahead of its slew.
    frame_lag_us: i64,
    /// The tick the schedule was started from.
    started: Instant,
    /// Whether a report has been taken in yet.
    reported: bool,
    /// The session clock's stopped time as of the newest report.
    pause_us: u64,
    /// Time this client held its schedule still while stalled at its prediction limit, not yet
    /// matched by the session clock's stopped time.
    hold: Duration,
    /// When the last tick started.
    last_tick: Instant,
    /// Whether the last tick was stalled at the prediction limit. A stalled tick waits for turns
    /// inside the game's own step, so the time it stalled for is the time until the next tick.
    last_stalled: bool,
    /// The newest turn this client had sent when the stall it is holding through ended, if one
    /// has.
    hold_ended_at: Option<u64>,
    /// Reports about turns before this one describe sends made before the newest correction or
    /// stall ended, and are ignored.
    trust_from: u64,
    /// Whether a report covering a full window has corrected the schedule yet (by nothing, if it
    /// was on time). Until one has, a correction isn't capped.
    settled: bool,
    counts: PacingCounts,
}

/// `at` moved by `us` microseconds (negative is earlier).
fn shifted(at: Instant, us: i64) -> Instant {
    let by = Duration::from_micros(us.unsigned_abs());
    if us >= 0 {
        at + by
    } else {
        at.checked_sub(by).unwrap_or(at)
    }
}

fn micros(duration: Duration) -> i64 {
    i64::try_from(duration.as_micros()).unwrap_or(i64::MAX)
}

impl Pacing {
    /// Starts pacing at the end of the lockstep start, where the tick that started at `tick_start`
    /// stepped from frame `frame` with `buffer` turns of latency buffer: until the first report
    /// moves it, the schedule is the one the lockstep start was keeping, every client stepping on
    /// the game loop's own timing from where waiting for every turn lined them up.
    pub fn new(frame: u32, buffer: u32, tick_start: Instant) -> Self {
        // Measured from half a step before the tick: the game loop starts its ticks at slightly
        // varying times after each frame's due time, and the half step keeps any variation under
        // it from moving a tick onto another frame.
        let start = tick_start.checked_sub(STEP / 2).unwrap_or(tick_start);
        let send_zero = start
            .checked_sub(STEP * frame.saturating_add(buffer))
            .unwrap_or(start);
        Self {
            send_zero,
            slewing_us: 0,
            frame_lag_us: 0,
            started: tick_start,
            reported: false,
            pause_us: 0,
            hold: Duration::ZERO,
            last_tick: tick_start,
            last_stalled: false,
            hold_ended_at: None,
            trust_from: 0,
            settled: false,
            counts: PacingCounts::default(),
        }
    }

    /// The position a tick that starts at `tick_start` should end on, with `pipe` of this client's
    /// own turns in flight.
    pub fn target(&self, tick_start: Instant, pipe: u32) -> u32 {
        let elapsed = tick_start.saturating_duration_since(self.frame_zero());
        let steps = elapsed.as_micros() / STEP.as_micros();
        let target = i64::try_from(steps).unwrap_or(i64::MAX) + 1 - i64::from(pipe);
        target.clamp(0, u32::MAX.into()) as u32
    }

    /// When frame 0 would have been stepped on the frame schedule, which lags the send schedule
    /// by any rise in the lead not taken up yet.
    fn frame_zero(&self) -> Instant {
        shifted(self.send_zero, self.frame_lag_us)
    }

    /// Notes that the lead in effect rose a frame: the pipe holds a turn less, and the frames
    /// stepped come a step sooner against the sends, taken up a slew at a time
    /// ([`slew_frame_lag`](Self::slew_frame_lag)).
    pub fn lag_frame(&mut self) {
        self.frame_lag_us += STEP_US;
    }

    /// Notes that the lead in effect dropped while a rise was still being taken up: the frame the
    /// rise was for won't be stepped sooner after all.
    pub fn drop_frame_lag(&mut self) {
        self.frame_lag_us = self.frame_lag_us.min(0);
    }

    /// Takes up a rise in the lead being slewed against a correction that moved the schedule a
    /// whole step later: the two cancel, leaving the frames stepped where they were. What was
    /// left of the slew becomes a slew the other way, which the game takes up running as much
    /// slower as it would have run faster.
    pub fn fold_frame_lag(&mut self) {
        self.frame_lag_us -= STEP_US;
    }

    /// The part of a rise in the lead not taken up yet, in microseconds.
    pub fn frame_lag_us(&self) -> i64 {
        self.frame_lag_us
    }

    /// Takes up a tick's worth of the frame schedule's lag, after a tick that stepped, and returns
    /// it in microseconds (negative is sooner) for the caller to move the game loop's next step by.
    #[must_use]
    pub fn slew_frame_lag(&mut self) -> i64 {
        let step = self
            .frame_lag_us
            .clamp(-LEAD_SLEW_PER_TICK_US, LEAD_SLEW_PER_TICK_US);
        self.frame_lag_us -= step;
        -step
    }

    /// The newest turn this client's schedule has due by the end of a tick that starts at `now`:
    /// a tick on schedule ends on [`target`](Self::target) with `pipe` of its turns in flight past
    /// that, whatever the pipe.
    pub fn due_turn(&self, now: Instant) -> u64 {
        let elapsed = now.saturating_duration_since(self.send_zero);
        u64::try_from(elapsed.as_micros() / STEP.as_micros())
            .unwrap_or(u64::MAX)
            .saturating_add(1)
    }

    /// How far to move the game loop's next tick to keep ticks centered in their steps: a tick that
    /// started at `tick_start` more than [`PHASE_DEAD_BAND_US`] off the middle of its step moves
    /// the next one by [`SLEW_PER_TICK_US`] toward it (negative is sooner). Moves only when the
    /// ticks happen, not the schedule.
    pub fn phase_nudge_us(&self, tick_start: Instant) -> i64 {
        let into = i64::try_from(
            tick_start
                .saturating_duration_since(self.frame_zero())
                .as_micros()
                % STEP.as_micros(),
        )
        .unwrap_or(0);
        let off = into - STEP_US / 2;
        if off > PHASE_DEAD_BAND_US {
            -SLEW_PER_TICK_US
        } else if off < -PHASE_DEAD_BAND_US {
            SLEW_PER_TICK_US
        } else {
            0
        }
    }

    /// Notes a tick starting at `tick_start`, before it steps. `stalled` is whether it can't step
    /// because the simulation is at its prediction limit, and `newest_sent` the newest turn this
    /// client has sent. Applies a tick's worth of any slewing correction, and returns it in
    /// microseconds (negative is earlier) for the caller to move the game loop's next step by.
    #[must_use]
    pub fn tick(&mut self, tick_start: Instant, stalled: bool, newest_sent: u64) -> i64 {
        if self.last_stalled {
            // Hold the schedule still through the stall: the time spent waiting isn't time to
            // make up afterwards, unless the relay's clock shows the session kept going without
            // this client.
            let waited = tick_start.saturating_duration_since(self.last_tick);
            self.send_zero += waited;
            self.hold += waited;
            self.hold_ended_at = None;
        } else if !self.hold.is_zero() && self.hold_ended_at.is_none() {
            self.hold_ended_at = Some(newest_sent);
            // Until reports cover turns sent well after the stall, they can still describe the
            // stall itself: a relay adopts a stop of the session clock a mesh hop after it.
            self.trust_from = self.trust_from.max(newest_sent + REPORT_WINDOW_TURNS);
        }
        self.last_tick = tick_start;
        self.last_stalled = stalled;
        let step = self.slewing_us.clamp(-SLEW_PER_TICK_US, SLEW_PER_TICK_US);
        if step != 0 {
            self.send_zero = shifted(self.send_zero, step);
            self.slewing_us -= step;
        }
        step
    }

    /// Takes in a report from this client's home relay, and returns what it did to the schedule.
    /// `newest_sent` is the newest turn this client has sent.
    pub fn on_report(&mut self, report: &LeadReport, newest_sent: u64) -> ReportOutcome {
        let mut outcome = ReportOutcome::default();
        self.take_report(report, newest_sent, &mut outcome);
        outcome
    }

    fn take_report(&mut self, report: &LeadReport, newest_sent: u64, outcome: &mut ReportOutcome) {
        if !self.reported {
            self.reported = true;
            let since_start = self.last_tick.saturating_duration_since(self.started);
            if Duration::from_micros(report.pause_us) > since_start {
                // The clock has been stopped for longer than this schedule has existed, so it
                // stopped while the session was still in its lockstep start, and the schedule
                // started from a tick that had waited through it. Whatever part of the stop came
                // after that tick isn't known: leaving it out leaves this client's turns early by
                // at most the time since, which the reports that follow measure and correct like
                // any other error, where counting a stop the schedule already has leaves them late
                // by more than the relay can measure.
                outcome.stopped_before_us = i64::try_from(report.pause_us).unwrap_or(i64::MAX);
                self.pause_us = report.pause_us;
                // Turns due before the clock stopped were measured against deadlines the stop
                // never moved, as late as the stop was long, and say nothing about this schedule.
                // Those are the turns up to where the clock stood, some steps past the newest turn
                // every player had sent by then; how many is the relay's choice, so a whole window
                // is allowed for it on top of the one a report covers.
                self.trust_from = self.trust_from.max(newest_sent + 2 * REPORT_WINDOW_TURNS);
            }
        }
        if report.pause_us > self.pause_us {
            // The session clock stopped: every later deadline moved by exactly that much, part
            // of which this client may already have held still for. The report's figures are
            // taken in below like any other's.
            let stopped = i64::try_from(report.pause_us - self.pause_us).unwrap_or(i64::MAX);
            outcome.stopped_us = stopped;
            self.pause_us = report.pause_us;
            self.send_zero = shifted(self.send_zero, stopped - micros(self.hold));
            self.hold = Duration::ZERO;
            self.hold_ended_at = None;
        }
        if report.samples == 0 || report.through_step < self.trust_from {
            return;
        }
        let late_us = i64::from(report.p90_us) + MARGIN_US;
        if self.hold_ended_at.take().is_some() {
            // The report covers only turns sent after the stall, on the schedule held through it,
            // with the clock unmoved. As late as they arrived, the stall was this client's alone
            // and it is that far behind: make it up at once, up to the hold, rather than a couple
            // of steps a report. On time, the session waited as well, and the hold stands.
            let behind_us = late_us.clamp(0, micros(self.hold));
            self.hold = Duration::ZERO;
            if behind_us > 0 {
                self.send_zero = shifted(self.send_zero, -behind_us);
                self.counts.holds_undone += 1;
                outcome.hold_undone_us = behind_us;
                self.trust_from = newest_sent + REPORT_WINDOW_TURNS;
                return;
            }
        }
        let limit_us = if self.settled {
            MAX_CORRECTION_US
        } else {
            MAX_START_CORRECTION_US
        };
        // In whole slew steps, which the game loop's millisecond timing can follow exactly.
        let correction = ((-late_us).clamp(-limit_us, limit_us) as f64 / SLEW_PER_TICK_US as f64)
            .round() as i64
            * SLEW_PER_TICK_US;
        if !self.settled {
            let full = u64::from(report.samples) >= REPORT_WINDOW_TURNS;
            if !full && correction.abs() < STEP_US {
                return;
            }
            self.settled = full;
            outcome.settled = full;
        }
        if correction == 0 {
            return;
        }
        // Whole steps now, the rest slewed. A trusted report measured only turns sent after the
        // previous correction finished slewing, so there is never any of it left to merge.
        let whole = correction / STEP_US * STEP_US;
        self.send_zero = shifted(self.send_zero, whole);
        self.slewing_us = correction - whole;
        outcome.correction_us = correction;
        outcome.whole_steps = whole / STEP_US;
        self.counts.corrections += 1;
        self.counts.corrected_us += correction;
        let slew_ticks = self
            .slewing_us
            .unsigned_abs()
            .div_ceil(SLEW_PER_TICK_US as u64);
        self.trust_from = newest_sent + REPORT_WINDOW_TURNS + slew_ticks;
    }

    /// The session clock's stopped time as of the newest report, in microseconds.
    pub fn pause_us(&self) -> u64 {
        self.pause_us
    }

    /// What the pacing did since the last call.
    pub fn take_counts(&mut self) -> PacingCounts {
        std::mem::take(&mut self.counts)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MS: Duration = Duration::from_millis(1);

    fn report(through_step: u64, p90_us: i32, pause_us: u64) -> LeadReport {
        LeadReport {
            through_step,
            median_us: p90_us,
            p90_us,
            samples: 24,
            pause_us,
        }
    }

    /// Pacing started at `start` whose first full window found it on time, so later reports are
    /// capped.
    fn settled(start: Instant) -> Pacing {
        let mut pacing = Pacing::new(24, 6, start);
        pacing.on_report(&report(30, -(MARGIN_US as i32), 0), 30);
        assert!(pacing.settled);
        assert_eq!(pacing.take_counts(), PacingCounts::default());
        pacing
    }

    /// Ticks once a step from `from` for `ticks` steps, stepping normally, and returns the time
    /// of the next tick.
    fn run(pacing: &mut Pacing, from: Instant, ticks: u32, newest_sent: u64) -> Instant {
        for i in 0..ticks {
            let _ = pacing.tick(from + STEP * i, false, newest_sent + u64::from(i));
        }
        from + STEP * ticks
    }

    #[test]
    fn it_starts_on_the_schedule_the_lockstep_start_kept() {
        let start = Instant::now();
        let pacing = Pacing::new(24, 6, start);
        // Lead 3 over a pipe of 3 (a buffer of 6): the tick that anchored it ends on frame 24 + 1
        // + 3, as the lockstep start's schedule would have it.
        assert_eq!(pacing.target(start, 3), 28);
        assert_eq!(pacing.target(start + STEP * 10, 3), 38);
        // The turn a tick on schedule has sent by its end, whatever its pipe.
        for pipe in [1, 3, 5] {
            assert_eq!(
                pacing.due_turn(start + STEP * 10),
                u64::from(pacing.target(start + STEP * 10, pipe) + pipe),
            );
        }
        // A deeper pipe steps later against the same send times.
        assert_eq!(pacing.target(start, 5), 26);
        // Jitter under half a step doesn't move a tick onto another frame.
        assert_eq!(pacing.target(start + STEP / 2 - MS, 3), 28);
        assert_eq!(pacing.target(start - STEP / 2 + MS, 3), 28);
    }

    #[test]
    fn late_turns_move_the_schedule_earlier_whole_steps_at_once_and_the_rest_slewed() {
        let start = Instant::now();
        let mut pacing = Pacing::new(24, 6, start);
        let before = pacing.target(start, 3);
        // The 90th percentile arrived 50 ms late: with the margin, turns must leave 53 ms
        // earlier, one whole step now and 11 ms slewed.
        pacing.on_report(&report(30, 50_000, 0), 30);
        assert_eq!(
            pacing.target(start, 3),
            before + 1,
            "the whole step applies at once"
        );
        assert_eq!(pacing.slewing_us, -11_000);
        assert_eq!(
            pacing.tick(start, false, 31),
            -1_000,
            "each tick hands the game loop a millisecond of the slew",
        );
        let next = run(&mut pacing, start + STEP, 10, 32);
        assert_eq!(pacing.slewing_us, 0, "slewed at a millisecond a tick");
        // The schedule it started on, 53 ms earlier.
        let earlier = Pacing::new(24, 6, start - 53 * MS);
        assert_eq!(pacing.target(next, 3), earlier.target(next, 3));
        assert_eq!(pacing.take_counts().corrections, 1);
    }

    #[test]
    fn once_settled_one_report_moves_the_schedule_two_steps_at_most() {
        let start = Instant::now();
        let mut pacing = settled(start);
        let before = pacing.target(start, 3);
        pacing.on_report(&report(40, 900_000, 0), 40);
        assert_eq!(pacing.target(start, 3), before + 2);
        assert_eq!(pacing.slewing_us, 0);
        // Early turns move it later, just as far at most.
        let mut early = settled(start);
        early.on_report(&report(40, -900_000, 0), 40);
        assert_eq!(early.target(start, 3), before - 2);
    }

    #[test]
    fn until_a_full_window_has_corrected_it_reports_move_the_schedule_by_all_they_measure() {
        let start = Instant::now();
        let mut pacing = Pacing::new(24, 6, start);
        let before = pacing.target(start, 3);
        // This client came out of the lockstep start 321 ms behind the clock. The relay's first
        // reports cover only turns that were in flight as the start ended, and find it on time.
        for samples in [1, 2] {
            pacing.on_report(
                &LeadReport {
                    samples,
                    ..report(23 + u64::from(samples), 20_000, 0)
                },
                26,
            );
        }
        assert_eq!(pacing.target(start, 3), before);
        assert_eq!(
            pacing.trust_from, 0,
            "they don't hold off the reports after them"
        );
        // The first to cover a turn past those moves the schedule the whole 324 ms with the margin:
        // seven steps at once and the rest slewed.
        pacing.on_report(
            &LeadReport {
                samples: 3,
                ..report(26, 321_000, 0)
            },
            26,
        );
        assert_eq!(pacing.target(start, 3), before + 7);
        assert_eq!(pacing.slewing_us, -30_000);
        let counts = pacing.take_counts();
        assert_eq!(counts.corrections, 1);
        assert_eq!(counts.corrected_us, -324_000);
        // Not trusted again until the slew is done and a window of turns sent after it.
        assert_eq!(pacing.trust_from, 26 + REPORT_WINDOW_TURNS + 30);
        // The first full window still moves it by all it measures.
        pacing.on_report(&report(80, 147_000, 0), 80);
        assert_eq!(pacing.take_counts().corrected_us, -150_000);
        // After that, corrections are capped.
        pacing.on_report(&report(200, 321_000, 0), 200);
        assert_eq!(pacing.take_counts().corrected_us, -MAX_CORRECTION_US);
        // A client that came out of it early moves later by all of it, too.
        let mut early = Pacing::new(24, 6, start);
        early.on_report(&report(48, -300_000, 0), 54);
        assert_eq!(early.target(start, 3), before - 7);
    }

    #[test]
    fn before_a_full_window_one_report_moves_the_schedule_a_second_at_most() {
        let start = Instant::now();
        let before = Pacing::new(24, 6, start).target(start, 3);
        // A report finding this client 24.7 s early (as one measuring turns sent before a long
        // stop of the clock, against deadlines the stop moved, would).
        let mut early = Pacing::new(24, 6, start);
        early.on_report(&report(30, -24_700_000, 0), 30);
        assert_eq!(early.take_counts().corrected_us, MAX_START_CORRECTION_US);
        assert_eq!(early.target(start, 3), before - 24);
        let mut late = Pacing::new(24, 6, start);
        late.on_report(&report(30, 24_700_000, 0), 30);
        assert_eq!(late.take_counts().corrected_us, -MAX_START_CORRECTION_US);
        assert_eq!(late.target(start, 3), before + 24);
    }

    #[test]
    fn a_hold_undone_from_the_first_full_window_leaves_the_next_one_uncapped() {
        let start = Instant::now();
        let mut pacing = Pacing::new(24, 6, start);
        let mut at = run(&mut pacing, start, 10, 40);
        let _ = pacing.tick(at, true, 50);
        at += Duration::from_secs(2);
        let _ = pacing.tick(at, false, 50);
        let _ = pacing.tick(at + STEP, false, 51);
        pacing.on_report(&report(80, 2_000_000, 0), 80);
        assert_eq!(pacing.take_counts().holds_undone, 1);
        let undone = pacing.send_zero;
        // The schedule is back where it started, still as far off the clock as that was, and the
        // next full window moves it by all of that: seven steps at once and the rest slewed.
        pacing.on_report(&report(110, 300_000, 0), 110);
        assert_eq!(pacing.send_zero, undone - STEP * 7);
        assert_eq!(pacing.slewing_us, -9_000);
    }

    #[test]
    fn reports_about_turns_sent_before_a_correction_took_effect_are_ignored() {
        let start = Instant::now();
        let mut pacing = Pacing::new(24, 6, start);
        pacing.on_report(&report(30, 39_000, 0), 30);
        let corrected = pacing.target(start, 3);
        // The next reports still cover turns sent before the correction: the relay's window is
        // 24 turns.
        pacing.on_report(&report(42, 39_000, 0), 42);
        pacing.on_report(&report(53, 39_000, 0), 53);
        assert_eq!(pacing.target(start, 3), corrected);
        // One whose window was all sent after it counts.
        pacing.on_report(&report(54, 39_000, 0), 60);
        assert_eq!(pacing.target(start, 3), corrected + 1);
        assert_eq!(pacing.take_counts().corrections, 2);
    }

    #[test]
    fn a_report_without_samples_corrects_nothing() {
        let start = Instant::now();
        let mut pacing = Pacing::new(24, 6, start);
        let before = pacing.target(start, 3);
        pacing.on_report(
            &LeadReport {
                samples: 0,
                ..report(30, 900_000, 0)
            },
            30,
        );
        assert_eq!(pacing.target(start, 3), before);
    }

    #[test]
    fn ticks_are_nudged_back_to_the_middle_of_their_steps() {
        let start = Instant::now();
        let pacing = Pacing::new(24, 6, start);
        // The tick that started the pacing is the middle of its step, and so is every tick a whole
        // number of steps on.
        assert_eq!(pacing.phase_nudge_us(start), 0);
        assert_eq!(pacing.phase_nudge_us(start + STEP * 7), 0);
        assert_eq!(
            pacing.phase_nudge_us(start + STEP * 7 + 2 * MS),
            0,
            "inside the dead band"
        );
        // Later in the step: the next tick comes sooner. Earlier: later.
        assert_eq!(pacing.phase_nudge_us(start + STEP * 7 + 15 * MS), -1_000);
        assert_eq!(pacing.phase_nudge_us(start + STEP * 7 - 15 * MS), 1_000);
    }

    #[test]
    fn a_report_carrying_a_stop_still_corrects_the_schedule() {
        let start = Instant::now();
        let mut pacing = settled(start);
        let base = pacing.send_zero;
        // The clock stopped 5 ms waiting on this client, whose turns run 210 ms late: the stop
        // moves the schedule 5 ms later, and the lateness two steps earlier.
        pacing.on_report(&report(30, 210_000, 5_000), 30);
        assert_eq!(pacing.pause_us(), 5_000);
        assert_eq!(pacing.send_zero, base - STEP * 2 + 5 * MS);
        // Such a player keeps stopping the clock until it catches up, so every report carries a
        // stop. Each moves the schedule by its stop, and each trusted one corrects it again.
        pacing.on_report(&report(42, 210_000, 9_000), 42);
        assert_eq!(
            pacing.send_zero,
            base - STEP * 2 + 9 * MS,
            "not trusted yet"
        );
        pacing.on_report(&report(54, 150_000, 12_000), 54);
        assert_eq!(pacing.send_zero, base - STEP * 4 + 12 * MS);
        let counts = pacing.take_counts();
        assert_eq!(counts.corrections, 2);
        assert_eq!(counts.corrected_us, -2 * MAX_CORRECTION_US);
    }

    #[test]
    fn a_stop_from_before_the_pacing_started_does_not_move_the_schedule() {
        // The session waited 25 s in its lockstep start for a player who had lost their relay, and
        // the tick this schedule starts from is the one that got past it.
        let start = Instant::now();
        let mut pacing = Pacing::new(24, 8, start);
        let base = pacing.send_zero;
        let at = run(&mut pacing, start, 3, 32);
        let _ = pacing.tick(at, false, 35);
        // The first report carries the whole stop, and turns due before it that arrived after it.
        let outcome = pacing.on_report(
            &LeadReport {
                samples: 6,
                ..report(34, 25_970_000, 25_861_000)
            },
            35,
        );
        assert_eq!(pacing.send_zero, base, "the schedule started with the stop");
        assert_eq!(pacing.pause_us(), 25_861_000);
        assert_eq!(
            outcome,
            ReportOutcome {
                stopped_before_us: 25_861_000,
                ..ReportOutcome::default()
            },
        );
        assert_eq!(pacing.take_counts(), PacingCounts::default());
        // Reports still covering turns from around the stop don't count either.
        pacing.on_report(&report(60, 25_970_000, 25_861_000), 62);
        pacing.on_report(&report(82, 25_970_000, 25_861_000), 84);
        assert_eq!(pacing.send_zero, base);
        assert!(!pacing.settled);
        // The first one past them finds what the schedule is really off by, and moves it by all
        // of that: five steps at once and the rest slewed.
        pacing.on_report(&report(83, 221_000, 25_861_000), 85);
        assert_eq!(pacing.send_zero, base - STEP * 5);
        assert_eq!(pacing.slewing_us, -14_000);
        assert!(pacing.settled);
    }

    #[test]
    fn a_stop_after_one_from_before_the_pacing_started_moves_the_schedule() {
        let start = Instant::now();
        let mut pacing = Pacing::new(24, 8, start);
        let base = pacing.send_zero;
        let at = run(&mut pacing, start, 3, 32);
        let _ = pacing.tick(at, false, 35);
        pacing.on_report(
            &LeadReport {
                samples: 0,
                ..report(0, 0, 25_861_000)
            },
            35,
        );
        // The clock stops for another 40 ms: only that moves the schedule.
        let outcome = pacing.on_report(
            &LeadReport {
                samples: 0,
                ..report(0, 0, 25_901_000)
            },
            36,
        );
        assert_eq!(outcome.stopped_us, 40_000);
        assert_eq!(outcome.stopped_before_us, 0);
        assert_eq!(pacing.send_zero, base + 40 * MS);
    }

    #[test]
    fn a_first_report_whose_stop_fits_in_the_time_since_the_pacing_started_moves_the_schedule() {
        // The clock stopped for 150 ms waiting on the player furthest behind as the start ended,
        // and the first report comes half a second into the pacing.
        let start = Instant::now();
        let mut pacing = Pacing::new(24, 6, start);
        let base = pacing.send_zero;
        let at = run(&mut pacing, start, 12, 30);
        let _ = pacing.tick(at, false, 42);
        let outcome = pacing.on_report(
            &LeadReport {
                samples: 12,
                ..report(35, 10_000, 150_000)
            },
            42,
        );
        assert_eq!(outcome.stopped_us, 150_000);
        assert_eq!(outcome.stopped_before_us, 0);
        assert_eq!(pacing.send_zero, base + 150 * MS);
        assert_eq!(
            pacing.trust_from, 0,
            "its figures count as any first report's do"
        );
    }

    #[test]
    fn a_session_wide_stop_holds_still_and_never_sprints() {
        let start = Instant::now();
        let mut pacing = Pacing::new(24, 6, start);
        let mut at = run(&mut pacing, start, 10, 40);
        let before_stall = pacing.target(at, 3);
        // A tick stalls at the limit for ten seconds inside the game's wait for turns.
        let _ = pacing.tick(at, true, 50);
        at += Duration::from_secs(10);
        let _ = pacing.tick(at, false, 50);
        assert_eq!(
            pacing.target(at, 3),
            before_stall,
            "the schedule held still through the stall",
        );
        // The relay's clock stopped for slightly less (it runs its slack past the newest
        // confirmable turn before stopping): the report's stop replaces the hold, and the
        // schedule moves by the difference only.
        pacing.on_report(&report(50, 0, 9_500_000), 51);
        assert_eq!(pacing.target(at, 3), before_stall + 12);
        assert_eq!(pacing.pause_us(), 9_500_000);
        assert!(pacing.hold.is_zero());
        // A later ordinary report doesn't undo anything.
        pacing.on_report(&report(80, -10_000, 9_500_000), 80);
        assert_eq!(pacing.take_counts().holds_undone, 0);
    }

    #[test]
    fn a_stall_of_this_clients_own_is_made_up_once_reports_show_the_clock_ran_on() {
        let start = Instant::now();
        let mut pacing = Pacing::new(24, 6, start);
        let mut at = run(&mut pacing, start, 10, 40);
        let before_stall = pacing.target(at, 3);
        let _ = pacing.tick(at, true, 50);
        at += Duration::from_secs(2);
        let _ = pacing.tick(at, false, 50);
        at += STEP;
        let _ = pacing.tick(at, false, 51);
        assert_eq!(
            pacing.target(at, 3),
            before_stall + 1,
            "held through the stall"
        );
        // Reports about turns sent around the stall are not trusted yet.
        pacing.on_report(&report(60, 2_000_000, 0), 60);
        assert_eq!(pacing.target(at, 3), before_stall + 1);
        // One covering turns sent well after it, with the clock unmoved and those turns as late as
        // the stall was long: the stall was this client's alone, and it catches up by the whole
        // hold.
        pacing.on_report(&report(80, 2_000_000, 0), 80);
        assert_eq!(
            pacing.target(at, 3),
            Pacing::new(24, 6, start).target(at, 3),
            "back on the schedule it would have kept without the stall",
        );
        assert_eq!(pacing.take_counts().holds_undone, 1);
    }

    #[test]
    fn a_hold_stands_when_turns_sent_after_the_stall_arrive_on_time() {
        let start = Instant::now();
        let mut pacing = settled(start);
        let mut at = run(&mut pacing, start, 10, 40);
        let _ = pacing.tick(at, true, 50);
        at += Duration::from_secs(10);
        let _ = pacing.tick(at, false, 50);
        let _ = pacing.tick(at + STEP, false, 51);
        let held = pacing.send_zero;
        // No stop was reported (the session's clock didn't exist yet to record the wait), but the
        // turns sent after the stall arrive early: the whole session waited, so there is nothing
        // to make up, and the report corrects the schedule like any other.
        pacing.on_report(&report(80, -630_000, 0), 80);
        assert_eq!(pacing.take_counts().holds_undone, 0);
        assert!(pacing.hold.is_zero());
        assert_eq!(pacing.send_zero, held + STEP * 2, "two steps later at most");
    }

    #[test]
    fn a_stall_only_partly_this_clients_own_is_made_up_only_as_far_as_it_was() {
        let start = Instant::now();
        let mut pacing = Pacing::new(24, 6, start);
        let mut at = run(&mut pacing, start, 10, 40);
        let _ = pacing.tick(at, true, 50);
        at += Duration::from_secs(2);
        let _ = pacing.tick(at, false, 50);
        let _ = pacing.tick(at + STEP, false, 51);
        let held = pacing.send_zero;
        // Turns sent after the stall arrive half a second late: that much of the two seconds was
        // this client's alone.
        pacing.on_report(&report(80, 500_000, 0), 80);
        assert_eq!(pacing.send_zero, held - 503 * MS);
        assert_eq!(pacing.take_counts().holds_undone, 1);
    }
}
