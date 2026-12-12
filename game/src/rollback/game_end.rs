//! The victory and defeat dialogs. The simulation's trigger step opens one when the local player's
//! game has been decided, and with it the game reports its result and, on a victory, ends the
//! network session. A frame simulated on predicted inputs can decide a game that the real inputs
//! don't, so inside a tick an opening is only noted against the frame whose step asked for it.
//! Every simulation of that frame replaces what earlier ones noted, and once the frame is
//! confirmed the driver opens the dialog its final simulation asked for.
//!
//! The openers change nothing the simulation reads: they latch the dialog as open, play the end
//! of game sound and open the dialog, so opening one after the step instead of during it only
//! moves when the player sees it.
//!
//! The result report that opening the dialog sends reads who won and lost, the alliances, who was
//! dropped, every player's running totals and the game's length. By then the simulation has run on
//! past the frame, on predictions, so the report takes those from the newest confirmed frame
//! instead ([`reported_outcome`]).

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use parking_lot::Mutex;

use crate::bw;
use crate::bw::players::PlayerTotals;

/// Which of the dialogs a step asked for.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum MissionDialog {
    Defeat,
    Victory,
}

/// Openings asked for by steps inside a tick, with the frame each step produced.
static PENDING: Mutex<Vec<(u32, MissionDialog)>> = Mutex::new(Vec::new());

/// Whether a dialog has been opened this game. The trigger step asks again every time its check
/// comes round, and the game opens only the first dialog, so later ones are dropped here.
static OPENED: AtomicBool = AtomicBool::new(false);

/// The parts of the game state a result report reads.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct Outcome {
    pub(crate) victory_state: [u8; 8],
    pub(crate) alliances: [[u8; 12]; 12],
    pub(crate) player_was_dropped: [u8; 8],
    /// How many frames the game has run.
    pub(crate) frame_count: u32,
    pub(crate) totals: [PlayerTotals; 8],
}

impl Outcome {
    /// Reads the outcome the game state holds now.
    ///
    /// # Safety
    ///
    /// Must run on BW's thread, with `game` pointing at the running game.
    pub(crate) unsafe fn read(game: *mut bw::Game) -> Outcome {
        unsafe {
            Outcome {
                victory_state: (*game).victory_state,
                alliances: (*game).alliances,
                player_was_dropped: (*game).player_was_dropped,
                frame_count: (*game).frame_count,
                totals: crate::bw_scr::player_totals(bw_dat::Game::from_ptr(game)),
            }
        }
    }

    /// How long the game had run, assuming the fastest game speed.
    pub(crate) fn game_length(&self) -> Duration {
        Duration::from_millis(u64::from(self.frame_count).saturating_mul(42))
    }

    /// A player's totals, or zeroes for an id the game keeps no totals for.
    pub(crate) fn player_totals(&self, player: u8) -> PlayerTotals {
        self.totals
            .get(player as usize)
            .copied()
            .unwrap_or_default()
    }
}

/// The outcomes simulated frames left, kept until the frames are confirmed.
struct OutcomeLog {
    /// The outcome each frame's latest simulation left, from the newest confirmed frame on.
    recorded: BTreeMap<u32, Outcome>,
    /// The outcome of the newest frame that is confirmed, once one has been recorded.
    confirmed: Option<Outcome>,
}

impl OutcomeLog {
    const fn new() -> OutcomeLog {
        OutcomeLog {
            recorded: BTreeMap::new(),
            confirmed: None,
        }
    }

    fn record(&mut self, frame: u32, outcome: Outcome) {
        self.recorded.insert(frame, outcome);
    }

    /// The outcome a result report reads: the newest confirmed frame's once a rollback tick has
    /// confirmed one, otherwise the game's current one, read by `live`.
    fn reported(&self, live: impl FnOnce() -> Outcome) -> Outcome {
        self.confirmed.unwrap_or_else(live)
    }

    fn confirm_through(&mut self, confirmed: u32) {
        let Some((&frame, &outcome)) = self.recorded.range(..=confirmed).next_back() else {
            return;
        };
        self.confirmed = Some(outcome);
        self.recorded = self.recorded.split_off(&frame);
    }
}

static OUTCOMES: Mutex<OutcomeLog> = Mutex::new(OutcomeLog::new());

/// Called by the opener hooks. Notes the opening against the frame being stepped and returns
/// `true` when a tick is running, so the caller skips opening the dialog now; returns `false`
/// outside a tick, when nothing will simulate the frame again and the dialog opens as usual.
pub(crate) fn defer(dialog: MissionDialog) -> bool {
    if !super::tick_running() {
        return false;
    }
    PENDING.lock().push((super::step_frame(), dialog));
    true
}

/// Forgets the openings earlier simulations of `frame` asked for, before the step that produces
/// it runs again.
pub(crate) fn begin_step(frame: u32) {
    PENDING.lock().retain(|&(x, _)| x != frame);
}

/// Takes the first opening asked for by a frame up to `confirmed`, whose simulation is final,
/// unless a dialog has been opened already.
pub(crate) fn take_confirmed(confirmed: u32) -> Option<MissionDialog> {
    let mut pending = PENDING.lock();
    let dialog = pending
        .iter()
        .filter(|x| x.0 <= confirmed)
        .min_by_key(|x| x.0)
        .map(|x| x.1);
    pending.retain(|&(frame, _)| frame > confirmed);
    dialog.filter(|_| !OPENED.swap(true, Ordering::Relaxed))
}

/// Records the outcome the step that produced `frame` left, replacing what an earlier simulation
/// of the frame left.
pub(crate) fn record_outcome(frame: u32, outcome: Outcome) {
    OUTCOMES.lock().record(frame, outcome);
}

/// Makes the outcome of the newest recorded frame up to `confirmed` the one result reports read,
/// and forgets the outcomes of frames before it.
pub(crate) fn confirm_outcomes_through(confirmed: u32) {
    OUTCOMES.lock().confirm_through(confirmed);
}

/// Who won and lost, the alliances, who was dropped, every player's totals and the game's length,
/// as a result report reads them: the game's current ones, read by `live`, except in a game that
/// rolls back, which has simulated past its newest confirmed frame on predictions and reports that
/// frame's instead.
pub(crate) fn reported_outcome(live: impl FnOnce() -> Outcome) -> Outcome {
    OUTCOMES.lock().reported(live)
}

pub(super) fn reset() {
    PENDING.lock().clear();
    OPENED.store(false, Ordering::Relaxed);
    *OUTCOMES.lock() = OutcomeLog::new();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn outcome(frame_count: u32, units_produced: u32, victory: u8) -> Outcome {
        let mut totals = [PlayerTotals::default(); 8];
        totals[0].units_produced = units_produced;
        totals[0].minerals_gathered = units_produced * 50;
        let mut victory_state = [0; 8];
        victory_state[0] = victory;
        Outcome {
            victory_state,
            alliances: [[0; 12]; 12],
            player_was_dropped: [0; 8],
            frame_count,
            totals,
        }
    }

    #[test]
    fn reports_the_confirmed_frames_totals_after_a_predicted_frame_changed_them() {
        let mut log = OutcomeLog::new();
        let confirmed = outcome(100, 10, 0);
        log.record(100, confirmed);
        // Frames simulated on predictions, past the confirmed one, made more units and decided
        // the game.
        log.record(101, outcome(101, 12, 3));
        log.record(102, outcome(102, 15, 3));
        log.confirm_through(100);
        assert_eq!(log.confirmed, Some(confirmed));
        assert_eq!(log.confirmed.unwrap().totals[0].units_produced, 10);
        assert_eq!(log.confirmed.unwrap().frame_count, 100);
    }

    #[test]
    fn a_frame_simulated_again_replaces_its_predicted_totals() {
        let mut log = OutcomeLog::new();
        log.record(100, outcome(100, 10, 0));
        log.record(101, outcome(101, 12, 0));
        log.confirm_through(100);
        // The real inputs for frame 101 arrived and it was simulated again.
        let resimulated = outcome(101, 11, 0);
        log.record(101, resimulated);
        log.confirm_through(101);
        assert_eq!(log.confirmed, Some(resimulated));
        assert_eq!(log.recorded.keys().copied().collect::<Vec<_>>(), [101]);
    }

    #[test]
    fn the_report_reads_the_confirmed_frame_rather_than_the_predicted_present() {
        let mut log = OutcomeLog::new();
        let confirmed = outcome(100, 10, 0);
        // The game state as the report finds it, simulated on predictions past the confirmed frame.
        let predicted = outcome(102, 15, 3);
        log.record(100, confirmed);
        log.record(101, outcome(101, 12, 3));
        log.record(102, predicted);
        log.confirm_through(100);

        let reported = log.reported(|| predicted);
        assert_eq!(reported, confirmed);
        assert_eq!(reported.player_totals(0).units_produced, 10);
        assert_eq!(reported.player_totals(0).minerals_gathered, 500);
        assert_eq!(reported.game_length(), Duration::from_millis(4200));
        assert_eq!(reported.victory_state[0], 0);
    }

    #[test]
    fn a_game_that_never_rolled_back_reports_its_current_state() {
        let log = OutcomeLog::new();
        let live = outcome(1000, 25, 3);
        let reported = log.reported(|| live);
        assert_eq!(reported, live);
        assert_eq!(reported.game_length(), Duration::from_millis(42_000));
        assert_eq!(reported.player_totals(8), PlayerTotals::default());
    }

    #[test]
    fn nothing_is_confirmed_before_a_recorded_frame_is() {
        let mut log = OutcomeLog::new();
        log.record(100, outcome(100, 10, 0));
        log.confirm_through(99);
        assert_eq!(log.confirmed, None);
    }
}
