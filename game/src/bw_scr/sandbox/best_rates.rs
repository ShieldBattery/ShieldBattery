//! What the bases of a sandbox game's map can give at best, as the app measured it, for the
//! controls to show beside what the workers bring in ([`super::mining`]).
//!
//! The app measures and keeps the rates. The game only asks it for them as the controls first show
//! the mining: for those it already has, and for the rest once the person says so, as measuring them
//! takes the PC a while. The app tells the game each base's rates as it has them. Putting the
//! controls' mining away stops the measuring.

use overlay_ui::sandbox::{MeasureView, SpawnRace};
use parking_lot::Mutex;

use crate::app_messages::{
    MapPoint, MeasureFirst, MiningBase, MiningMeasureState, RaceMining, SandboxMiningRequest,
    SandboxMiningUpdate,
};
use crate::bw::players::AssignedRace;
use crate::bw::unit::Unit;
use crate::game_thread::{self, GameThreadMessage, send_game_msg_to_async};

/// How many races a base is measured for.
const RACES: usize = 3;

/// What the app has told of the bases of the map.
#[derive(Debug)]
pub(in crate::bw_scr) struct BestRates {
    /// `None` until the app has told anything.
    state: Option<MiningMeasureState>,
    finished_bases: u32,
    total_bases: u32,
    current: Option<MiningBase>,
    bases: Vec<MiningBase>,
}

static BEST_RATES: Mutex<BestRates> = Mutex::new(BestRates::NONE);

impl BestRates {
    pub const NONE: BestRates = BestRates {
        state: None,
        finished_bases: 0,
        total_bases: 0,
        current: None,
        bases: Vec::new(),
    };

    pub fn take_in(&mut self, update: SandboxMiningUpdate) {
        self.state = Some(update.state);
        // One that failed knows nothing of how many there are.
        if update.state != MiningMeasureState::Failed {
            self.finished_bases = update.finished_bases;
            self.total_bases = update.total_bases;
        }
        self.current = update.current;
        for base in update.bases {
            match self
                .bases
                .iter_mut()
                .find(|x| x.town_hall == base.town_hall)
            {
                Some(known) => *known = base,
                None => self.bases.push(base),
            }
        }
    }

    pub fn bases(&self) -> &[MiningBase] {
        &self.bases
    }

    /// The base with a mineral field whose center is at `position`.
    pub fn base_with_minerals(&self, position: MapPoint) -> Option<&MiningBase> {
        self.bases.iter().find(|x| x.minerals.contains(&position))
    }

    /// Whether the mineral field whose center is at `position` is of the base being measured.
    pub fn is_being_measured(&self, position: MapPoint) -> bool {
        self.state == Some(MiningMeasureState::Measuring)
            && self
                .current
                .as_ref()
                .is_some_and(|x| x.minerals.contains(&position))
    }

    /// What the controls say of the measuring, if there is something to measure.
    pub fn measure_view(&self) -> Option<MeasureView> {
        match self.state? {
            MiningMeasureState::Incomplete => Some(MeasureView::Offered),
            MiningMeasureState::Measuring if self.total_bases > 0 => Some(MeasureView::Running {
                finished_bases: self.finished_bases,
                total_bases: self.total_bases,
            }),
            MiningMeasureState::Measuring
            | MiningMeasureState::Complete
            | MiningMeasureState::Failed => None,
        }
    }

    /// The base nearest `near` that isn't measured for every race.
    fn nearest_unmeasured(&self, near: MapPoint) -> Option<&MiningBase> {
        let distance = |[x, y]: MapPoint| {
            let (x, y) = (i64::from(x - near[0]), i64::from(y - near[1]));
            x * x + y * y
        };
        self.bases
            .iter()
            .filter(|x| x.races.len() < RACES)
            .min_by_key(|x| distance(x.town_hall))
    }

    /// Notes that everything is to be measured, starting with the base nearest `near`, for `race`.
    /// Returns what to ask the app for.
    fn measure(
        &mut self,
        near: Option<MapPoint>,
        race: Option<AssignedRace>,
    ) -> SandboxMiningRequest {
        self.state = Some(MiningMeasureState::Measuring);
        self.current = None;
        let first = near.and_then(|near| self.nearest_unmeasured(near));
        SandboxMiningRequest::Measured {
            first: first.zip(race).map(|(base, race)| MeasureFirst {
                town_hall: base.town_hall,
                race,
            }),
        }
    }

    /// Notes that nothing more is to be measured. Returns what to ask the app for, if it was
    /// measuring.
    fn stop(&mut self) -> Option<SandboxMiningRequest> {
        if self.state != Some(MiningMeasureState::Measuring) {
            return None;
        }
        self.state = Some(MiningMeasureState::Incomplete);
        self.current = None;
        Some(SandboxMiningRequest::Nothing)
    }

    /// Notes that the controls show the mining, or have put it away. Returns what to ask the app
    /// for, if anything.
    fn shown(&mut self, on: bool) -> Option<SandboxMiningRequest> {
        match on {
            true => self.state.is_none().then_some(SandboxMiningRequest::Saved),
            false => self.stop(),
        }
    }

    /// Whether every base is measured, or being measured.
    fn are_wanted(&self) -> bool {
        matches!(
            self.state,
            Some(MiningMeasureState::Measuring | MiningMeasureState::Complete)
        )
    }
}

impl MiningBase {
    /// How the base mines for `race`, if that was measured.
    pub fn race(&self, race: Option<AssignedRace>) -> Option<&RaceMining> {
        self.races.get(&race?)
    }
}

/// Forgets the game before, as a game starts.
pub(super) fn reset_for_game_init() {
    *BEST_RATES.lock() = BestRates::NONE;
}

/// Takes in what the app told of the map's bases.
pub fn updated(update: SandboxMiningUpdate) {
    if !game_thread::is_sandbox() {
        warn!("A game that is no sandbox game was told how its map mines");
        return;
    }
    debug!(
        "Sandbox: mining rates {:?}, {} of {} bases, {} of them new",
        update.state,
        update.finished_bases,
        update.total_bases,
        update.bases.len(),
    );
    BEST_RATES.lock().take_in(update);
}

/// Runs `look` on what is known of the map's bases.
pub(in crate::bw_scr) fn with<R>(look: impl FnOnce(&BestRates) -> R) -> R {
    look(&BEST_RATES.lock())
}

/// Notes that the controls show the mining, or have put it away.
pub(super) fn shown(on: bool) {
    let request = BEST_RATES.lock().shown(on);
    request.into_iter().for_each(ask);
}

/// Has the app measure what isn't yet, starting with the base nearest `near`, for `race`.
pub(super) fn measure(near: Option<MapPoint>, race: Option<AssignedRace>) {
    let request = BEST_RATES.lock().measure(near, race);
    ask(request);
}

pub(super) fn stop() {
    let request = BEST_RATES.lock().stop();
    request.into_iter().for_each(ask);
}

/// Whether every base is measured, or being measured.
pub(super) fn are_wanted() -> bool {
    BEST_RATES.lock().are_wanted()
}

fn ask(request: SandboxMiningRequest) {
    debug!("Sandbox: asking for mining rates: {request:?}");
    send_game_msg_to_async(GameThreadMessage::SandboxMining(request));
}

/// The race the controls show rates for: that of the worker `selection` starts with, or else the
/// `person`'s.
pub(in crate::bw_scr) fn shown_race(
    selection: impl IntoIterator<Item = Unit>,
    person: Option<SpawnRace>,
) -> Option<AssignedRace> {
    let first = selection.into_iter().next();
    first
        .and_then(worker_race)
        .or(person.map(|race| match race {
            SpawnRace::Terran => AssignedRace::Terran,
            SpawnRace::Zerg => AssignedRace::Zerg,
            SpawnRace::Protoss => AssignedRace::Protoss,
        }))
}

/// The race of a worker, or `None` for any other unit.
pub(in crate::bw_scr) fn worker_race(unit: Unit) -> Option<AssignedRace> {
    if !unit.id().is_worker() {
        return None;
    }
    Some(match unit.id().primary_race()? {
        bw_dat::Race::Terran => AssignedRace::Terran,
        bw_dat::Race::Zerg => AssignedRace::Zerg,
        bw_dat::Race::Protoss => AssignedRace::Protoss,
    })
}

#[cfg(test)]
mod test {
    use super::*;

    fn base(x: i32, races: &[AssignedRace]) -> MiningBase {
        let mining = RaceMining {
            patches: Vec::new(),
            geysers: Vec::new(),
        };
        MiningBase {
            town_hall: [x, 0],
            minerals: vec![[x + 200, 0]],
            races: races.iter().map(|&x| (x, mining.clone())).collect(),
        }
    }

    const ALL: [AssignedRace; 3] = [
        AssignedRace::Zerg,
        AssignedRace::Terran,
        AssignedRace::Protoss,
    ];

    fn told(state: MiningMeasureState, finished_bases: u32) -> SandboxMiningUpdate {
        SandboxMiningUpdate {
            state,
            finished_bases,
            total_bases: 3,
            current: None,
            bases: Vec::new(),
        }
    }

    /// What is known once the app told of three bases, the first of them measured.
    fn one_of_three() -> BestRates {
        let mut best = BestRates::NONE;
        best.take_in(SandboxMiningUpdate {
            bases: vec![base(0, &ALL), base(1000, &[]), base(2000, &ALL[..1])],
            ..told(MiningMeasureState::Incomplete, 1)
        });
        best
    }

    #[test]
    fn saved_rates_are_asked_for_as_the_mining_is_first_shown() {
        let mut best = BestRates::NONE;
        assert_eq!(best.measure_view(), None);
        assert_eq!(best.shown(true), Some(SandboxMiningRequest::Saved));
        best.take_in(told(MiningMeasureState::Incomplete, 1));
        assert_eq!(best.shown(false), None);
        assert_eq!(best.shown(true), None);
        assert_eq!(best.measure_view(), Some(MeasureView::Offered));
    }

    #[test]
    fn the_nearest_base_with_something_to_measure_goes_first() {
        let first = |near| {
            let request = one_of_three().measure(Some(near), Some(AssignedRace::Terran));
            let SandboxMiningRequest::Measured { first: Some(first) } = request else {
                panic!("{request:?}");
            };
            assert_eq!(first.race, AssignedRace::Terran);
            first.town_hall
        };
        assert_eq!(first([100, 50]), [1000, 0]);
        assert_eq!(first([1900, 50]), [2000, 0]);
        // Nothing is known of the bases yet.
        let mut best = BestRates::NONE;
        let request = best.measure(Some([0, 0]), Some(AssignedRace::Terran));
        assert_eq!(request, SandboxMiningRequest::Measured { first: None });
        assert_eq!(best.measure_view(), None);
    }

    #[test]
    fn measuring_shows_how_far_it_is_until_it_is_done_or_stopped() {
        let running = |finished_bases| {
            Some(MeasureView::Running {
                finished_bases,
                total_bases: 3,
            })
        };
        let mut best = one_of_three();
        best.measure(None, None);
        assert_eq!(best.measure_view(), running(1));
        best.take_in(SandboxMiningUpdate {
            current: Some(base(2000, &[])),
            bases: vec![base(1000, &ALL)],
            ..told(MiningMeasureState::Measuring, 2)
        });
        assert_eq!(best.measure_view(), running(2));
        assert_eq!(best.bases().len(), 3);
        assert_eq!(best.bases()[1].races.len(), 3);
        assert!(best.is_being_measured([2200, 0]));
        assert!(!best.is_being_measured([1200, 0]));

        assert_eq!(best.shown(false), Some(SandboxMiningRequest::Nothing));
        assert!(!best.is_being_measured([2200, 0]));
        assert!(!best.are_wanted());
        assert_eq!(best.measure_view(), Some(MeasureView::Offered));
        assert_eq!(best.stop(), None);

        best.measure(None, None);
        assert!(best.are_wanted());
        best.take_in(told(MiningMeasureState::Complete, 3));
        assert_eq!(best.measure_view(), None);
        assert!(best.are_wanted());
        assert_eq!(best.shown(false), None);
    }

    #[test]
    fn what_cant_be_measured_isnt_offered_and_keeps_what_was() {
        let mut best = one_of_three();
        best.measure(None, None);
        best.take_in(SandboxMiningUpdate {
            total_bases: 0,
            ..told(MiningMeasureState::Failed, 0)
        });
        assert_eq!(best.measure_view(), None);
        assert!(!best.are_wanted());
        let terran = Some(AssignedRace::Terran);
        assert!(best.bases()[0].race(terran).is_some());
        assert!(best.bases()[1].race(terran).is_none());
        assert_eq!(
            best.base_with_minerals([1200, 0]).map(|x| x.town_hall),
            Some([1000, 0])
        );
    }
}
