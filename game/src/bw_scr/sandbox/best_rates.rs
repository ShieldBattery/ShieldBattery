//! What the bases of a sandbox game's map can give at best, as the app measured it, for the
//! controls to show beside what the workers bring in ([`super::mining`]).
//!
//! The app measures and keeps the rates. The game only asks it for them while the controls show the
//! mining: for those it already has, and for the rest once the person says so, as measuring them
//! takes the PC a while. The app tells the game each base's rates as it has them. Putting the
//! controls' mining away stops the measuring.
//!
//! The rates are of the map as it stands ([`super::standing`]). Once something there has changed, and
//! nothing did for a moment after, the game asks again: the app knows which bases that changed, and
//! measures those that had rates without being told to. What it told of the map as it stood before is
//! kept, so that going back to that, by starting again or by undoing what was done, shows the rates
//! there were at once.

use std::collections::VecDeque;
use std::mem;
use std::time::{Duration, Instant};

use overlay_ui::sandbox::{MeasureView, SpawnRace};
use parking_lot::Mutex;

use super::gas_spots::{self, Wanted};
use super::{map_file, mining, players, selected, standing};
use crate::app_messages::{
    MapPoint, MiningBase, MiningMeasureState, RaceMining, SandboxMiningRequest,
    SandboxMiningUpdate, StandingOnMap, WantedMining,
};
use crate::bw::players::AssignedRace;
use crate::bw::unit::Unit;
use crate::bw_scr::BwScr;
use crate::game_thread::{self, GameThreadMessage, send_game_msg_to_async};

/// How many races a base is measured for.
const RACES: usize = 3;

/// How long nothing on the map has to change for the app to be asked about what did.
const SETTLED_AFTER: Duration = Duration::from_millis(500);

/// Of how many other ways the map stood what the app told is kept.
const KEPT: usize = 32;

/// A version of the map file, with what stands on it in the game.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct MapNow {
    pub path: String,
    pub standing: StandingOnMap,
}

/// What the app was asked for last.
#[derive(Clone, Debug, PartialEq)]
struct Asked {
    id: u32,
    map: MapNow,
    race: Option<AssignedRace>,
}

/// What the app told of the bases of a map.
#[derive(Clone, Debug)]
struct Told {
    map: MapNow,
    state: MiningMeasureState,
    finished_bases: u32,
    total_bases: u32,
    bases: Vec<MiningBase>,
}

/// What the app has told of the bases of the map.
#[derive(Debug)]
pub(in crate::bw_scr) struct BestRates {
    /// `None` until the app has told anything.
    state: Option<MiningMeasureState>,
    finished_bases: u32,
    total_bases: u32,
    /// The town halls' places of the bases being measured.
    measuring: Vec<MapPoint>,
    bases: Vec<MiningBase>,
    /// The map that `bases` are those of, once the app has told of any.
    map: Option<MapNow>,
    /// What it told of the map as it stood at other times, the last one last.
    others: VecDeque<Told>,

    /// Whether the person asked for everything to be measured.
    wants_all: bool,
    /// The town hall's place of the base to measure before the others then.
    first: Option<MapPoint>,
    /// `None` while the app is to do nothing, and while it is to be asked at the next look.
    asked: Option<Asked>,
    last_id: u32,
    /// How the map stands now, and since when, if the app wasn't asked about that yet.
    changing: Option<(MapNow, Instant)>,
}

static BEST_RATES: Mutex<BestRates> = Mutex::new(BestRates::NONE);

impl BestRates {
    pub const NONE: BestRates = BestRates {
        state: None,
        finished_bases: 0,
        total_bases: 0,
        measuring: Vec::new(),
        bases: Vec::new(),
        map: None,
        others: VecDeque::new(),
        wants_all: false,
        first: None,
        asked: None,
        last_id: 0,
        changing: None,
    };

    fn take_in(&mut self, update: SandboxMiningUpdate) {
        // Anything else is about what the game wanted before.
        let Some(asked) = self.asked.as_ref().filter(|x| x.id == update.request) else {
            return;
        };
        if update.are_all_bases {
            let map = asked.map.clone();
            if self.map.as_ref() != Some(&map) {
                self.put_aside();
            }
            self.map = Some(map);
            self.bases.clear();
        }
        self.state = Some(update.state);
        // One that failed knows nothing of how many there are.
        if update.state != MiningMeasureState::Failed {
            self.finished_bases = update.finished_bases;
            self.total_bases = update.total_bases;
        }
        self.measuring = update.measuring;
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

    /// Whether the mineral field whose center is at `position` is of a base being measured.
    pub fn is_being_measured(&self, position: MapPoint) -> bool {
        self.base_with_minerals(position)
            .is_some_and(|x| self.measuring.contains(&x.town_hall))
    }

    /// Whether it is known what the geyser at `geyser` gives `race` on `map`.
    fn knows_gas(&self, map: &MapNow, geyser: MapPoint, race: AssignedRace) -> bool {
        let measured = self.bases.iter().filter_map(|x| x.race(Some(race)));
        let mut geysers = measured.flat_map(|x| &x.geysers);
        self.map.as_ref() == Some(map) && geysers.any(|x| x.position == geyser)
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

    /// Notes that everything is to be measured, starting with the base nearest `near`.
    fn measure(&mut self, near: Option<MapPoint>) {
        let first = near.and_then(|near| self.nearest_unmeasured(near));
        self.first = first.map(|x| x.town_hall);
        self.wants_all = true;
        self.state = Some(MiningMeasureState::Measuring);
        self.measuring.clear();
        self.asked = None;
    }

    /// Notes that nothing is to be measured besides what changes.
    fn stop(&mut self) {
        if self.state == Some(MiningMeasureState::Measuring) {
            self.wants_all = false;
            self.state = Some(MiningMeasureState::Incomplete);
            self.measuring.clear();
            self.asked = None;
        }
    }

    /// Notes that the controls have put the mining away. Returns what to ask the app for, if it was
    /// to do anything.
    fn hidden(&mut self) -> Option<SandboxMiningRequest> {
        let asked = self.asked.take();
        self.stop();
        self.measuring.clear();
        self.changing = None;
        let Asked { map, .. } = asked?;
        self.last_id += 1;
        Some(SandboxMiningRequest {
            id: self.last_id,
            map_path: map.path,
            want: WantedMining::Nothing,
            first: None,
            race: None,
            standing: StandingOnMap::default(),
        })
    }

    /// Whether every base is measured, or being measured.
    fn are_wanted(&self) -> bool {
        matches!(
            self.state,
            Some(MiningMeasureState::Measuring | MiningMeasureState::Complete)
        )
    }

    /// Takes in how the map stands at `now`, while the controls show the mining, for `race`. Returns
    /// what to ask the app for, if anything.
    fn look(
        &mut self,
        map: MapNow,
        race: Option<AssignedRace>,
        now: Instant,
    ) -> Option<SandboxMiningRequest> {
        let Some(asked) = &self.asked else {
            self.go_back_to(&map);
            return Some(self.ask_for(map, race));
        };
        if asked.map == map {
            self.changing = None;
            let lacks_race = race != asked.race
                && race.is_some()
                && (self.bases.iter()).any(|x| x.is_changed && x.race(race).is_none());
            return lacks_race.then(|| self.ask_for(map, race));
        }
        // Nothing done in the game makes a map that can't be measured one that can.
        let cant_be_measured =
            self.state == Some(MiningMeasureState::Failed) && self.bases.is_empty();
        if cant_be_measured && asked.map.path == map.path {
            return None;
        }
        if !self.go_back_to(&map) {
            match &self.changing {
                Some((to, since)) if *to == map => {
                    if now.duration_since(*since) < SETTLED_AFTER {
                        return None;
                    }
                }
                _ => {
                    self.changing = Some((map, now));
                    return None;
                }
            }
        }
        Some(self.ask_for(map, race))
    }

    /// Notes that the app is asked about `map`. Returns what to ask it for.
    fn ask_for(&mut self, map: MapNow, race: Option<AssignedRace>) -> SandboxMiningRequest {
        self.last_id += 1;
        self.changing = None;
        let wants_all = self.wants_all || self.state == Some(MiningMeasureState::Complete);
        let request = SandboxMiningRequest {
            id: self.last_id,
            map_path: map.path.clone(),
            want: match wants_all {
                true => WantedMining::Measured,
                false => WantedMining::Saved,
            },
            first: self.first.filter(|_| wants_all),
            race,
            standing: map.standing.clone(),
        };
        self.asked = Some(Asked {
            id: self.last_id,
            map,
            race,
        });
        request
    }

    /// Has what the app told of `map`, if it did. Returns whether it did.
    fn go_back_to(&mut self, map: &MapNow) -> bool {
        if self.map.as_ref() == Some(map) {
            return true;
        }
        let Some(index) = self.others.iter().position(|x| x.map == *map) else {
            return false;
        };
        let told = self.others.remove(index);
        self.put_aside();
        if let Some(told) = told {
            self.state = Some(match told.state {
                MiningMeasureState::Incomplete | MiningMeasureState::Measuring => {
                    match self.wants_all {
                        true => MiningMeasureState::Measuring,
                        false => MiningMeasureState::Incomplete,
                    }
                }
                state => state,
            });
            self.finished_bases = told.finished_bases;
            self.total_bases = told.total_bases;
            self.measuring.clear();
            self.bases = told.bases;
            self.map = Some(told.map);
        }
        true
    }

    /// Keeps what the app told for when the map stands like that again.
    fn put_aside(&mut self) {
        let (Some(map), Some(state)) = (self.map.take(), self.state) else {
            return;
        };
        self.others.push_back(Told {
            map,
            state,
            finished_bases: self.finished_bases,
            total_bases: self.total_bases,
            bases: mem::take(&mut self.bases),
        });
        if self.others.len() > KEPT {
            self.others.pop_front();
        }
    }

    /// What is known once the app has told `update` of the map it was asked about.
    #[cfg(test)]
    pub fn told(update: SandboxMiningUpdate) -> BestRates {
        let mut best = BestRates::NONE;
        let map = MapNow {
            path: "map.scx".into(),
            standing: StandingOnMap::default(),
        };
        let id = best.ask_for(map, None).id;
        best.take_in(SandboxMiningUpdate {
            request: id,
            ..update
        });
        best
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
        "Sandbox: mining rates for request {}: {:?}, {} of {} bases, measuring {:?}, told of {}",
        update.request,
        update.state,
        update.finished_bases,
        update.total_bases,
        update.measuring,
        update.bases.len(),
    );
    BEST_RATES.lock().take_in(update);
}

/// Runs `look` on what is known of the map's bases.
pub(in crate::bw_scr) fn with<R>(look: impl FnOnce(&BestRates) -> R) -> R {
    look(&BEST_RATES.lock())
}

/// Looks at what stands on the map, if it is time to or the person `acted`, and asks the app for the
/// rates there are then while the controls show the mining.
pub(super) unsafe fn keep_up(bw: &BwScr, acted: bool) {
    // Also while the mining isn't shown: what was mined out can't be told later.
    let Some(standing) = (unsafe { standing::look_if_due(bw, acted) }) else {
        return;
    };
    if !mining::is_shown() {
        return;
    }
    let Some(path) = map_file::path() else {
        return;
    };
    let (geyser, race) = unsafe {
        let person = players(bw).into_iter().find(|x| x.you);
        let selection = selected(bw);
        (
            gas_spots::selected_geyser(&selection),
            shown_race(selection, person.and_then(|x| x.race)),
        )
    };
    let map = MapNow { path, standing };
    let mut best = BEST_RATES.lock();
    let request = best.look(map.clone(), race, Instant::now());
    let known = geyser
        .zip(race)
        .filter(|&(geyser, race)| best.knows_gas(&map, geyser, race));
    drop(best);
    request.into_iter().for_each(ask);
    gas_spots::want(known.map(|(geyser, race)| Wanted { map, geyser, race }));
}

/// Notes that the controls have put the mining away.
pub(super) fn hidden() {
    let request = BEST_RATES.lock().hidden();
    request.into_iter().for_each(ask);
}

/// Has the app measure what isn't yet, starting with the base nearest `near`.
pub(super) fn measure(near: Option<MapPoint>) {
    BEST_RATES.lock().measure(near);
}

pub(super) fn stop() {
    BEST_RATES.lock().stop();
}

/// Whether every base is measured, or being measured.
pub(super) fn are_wanted() -> bool {
    BEST_RATES.lock().are_wanted()
}

fn ask(request: SandboxMiningRequest) {
    debug!("Sandbox: asking for mining rates: {request:?}");
    send_game_msg_to_async(GameThreadMessage::SandboxMining(request));
}

/// The race the controls show rates for: that of the worker or the gas building `selection` starts
/// with, or else the `person`'s.
pub(in crate::bw_scr) fn shown_race(
    selection: impl IntoIterator<Item = Unit>,
    person: Option<SpawnRace>,
) -> Option<AssignedRace> {
    let first = selection.into_iter().next();
    first
        .filter(|x| x.id().is_worker() || x.id().is_gas_building())
        .and_then(race_of)
        .or(person.map(|race| match race {
            SpawnRace::Terran => AssignedRace::Terran,
            SpawnRace::Zerg => AssignedRace::Zerg,
            SpawnRace::Protoss => AssignedRace::Protoss,
        }))
}

/// The race of a worker, or `None` for any other unit.
pub(in crate::bw_scr) fn worker_race(unit: Unit) -> Option<AssignedRace> {
    unit.id().is_worker().then(|| race_of(unit)).flatten()
}

fn race_of(unit: Unit) -> Option<AssignedRace> {
    Some(match unit.id().primary_race()? {
        bw_dat::Race::Terran => AssignedRace::Terran,
        bw_dat::Race::Zerg => AssignedRace::Zerg,
        bw_dat::Race::Protoss => AssignedRace::Protoss,
    })
}

#[cfg(test)]
mod test {
    use super::*;
    use crate::app_messages::GeyserMining;

    const TERRAN: Option<AssignedRace> = Some(AssignedRace::Terran);
    const ZERG: Option<AssignedRace> = Some(AssignedRace::Zerg);
    const ALL: [AssignedRace; 3] = [
        AssignedRace::Zerg,
        AssignedRace::Terran,
        AssignedRace::Protoss,
    ];

    fn base(x: i32, races: &[AssignedRace]) -> MiningBase {
        let mining = RaceMining {
            patches: Vec::new(),
            geysers: Vec::new(),
        };
        MiningBase {
            town_hall: [x, 0],
            minerals: vec![[x + 200, 0]],
            races: races.iter().map(|&x| (x, mining.clone())).collect(),
            is_changed: false,
        }
    }

    fn changed(x: i32, races: &[AssignedRace]) -> MiningBase {
        MiningBase {
            is_changed: true,
            ..base(x, races)
        }
    }

    /// The map with `buildings` buildings on it.
    fn map(buildings: u16) -> MapNow {
        MapNow {
            path: "map.scx".into(),
            standing: StandingOnMap {
                added: (0..buildings).map(|x| (109, x, 0)).collect(),
                ..StandingOnMap::default()
            },
        }
    }

    /// The last of the requests, answered with all of `bases`.
    fn all_of(
        best: &BestRates,
        state: MiningMeasureState,
        bases: Vec<MiningBase>,
    ) -> SandboxMiningUpdate {
        SandboxMiningUpdate {
            request: best.last_id,
            state,
            finished_bases: bases.iter().filter(|x| x.races.len() == RACES).count() as u32,
            total_bases: bases.len() as u32,
            measuring: Vec::new(),
            bases,
            are_all_bases: true,
        }
    }

    /// What is known once the app told of three bases, the first of them measured, and the time then.
    fn one_of_three() -> (BestRates, Instant) {
        let mut best = BestRates::NONE;
        let now = Instant::now();
        let request = best.look(map(0), TERRAN, now).expect("a request");
        assert_eq!(request.want, WantedMining::Saved);
        let bases = vec![base(0, &ALL), base(1000, &[]), base(2000, &ALL[..1])];
        best.take_in(all_of(&best, MiningMeasureState::Incomplete, bases));
        (best, now)
    }

    fn rates_of(best: &BestRates) -> Vec<(i32, usize)> {
        let bases = best.bases().iter();
        bases.map(|x| (x.town_hall[0], x.races.len())).collect()
    }

    #[test]
    fn saved_rates_are_asked_for_while_the_mining_is_shown() {
        let (mut best, now) = one_of_three();
        assert_eq!(best.measure_view(), Some(MeasureView::Offered));
        assert_eq!(best.look(map(0), TERRAN, now), None);
        let request = best.hidden().expect("a request");
        assert_eq!((request.id, request.want), (2, WantedMining::Nothing));
        assert_eq!(best.hidden(), None);

        // It may have changed meanwhile. What was known shows until the app has answered.
        let request = best.look(map(0), TERRAN, now).expect("a request");
        assert_eq!((request.id, request.want), (3, WantedMining::Saved));
        assert_eq!(best.bases().len(), 3);
    }

    #[test]
    fn the_nearest_base_with_something_to_measure_goes_first() {
        let first = |near| {
            let (mut best, now) = one_of_three();
            best.measure(Some(near));
            let request = best.look(map(0), TERRAN, now).expect("a request");
            assert_eq!(
                (request.want, request.race),
                (WantedMining::Measured, TERRAN)
            );
            request.first
        };
        assert_eq!(first([100, 50]), Some([1000, 0]));
        assert_eq!(first([1900, 50]), Some([2000, 0]));
        // Nothing is known of the bases yet.
        let mut best = BestRates::NONE;
        best.measure(Some([0, 0]));
        let request = best.look(map(0), TERRAN, Instant::now());
        assert_eq!(request.expect("a request").first, None);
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
        let (mut best, now) = one_of_three();
        best.measure(None);
        assert_eq!(best.measure_view(), running(1));
        best.look(map(0), TERRAN, now);
        let measured = SandboxMiningUpdate {
            finished_bases: 2,
            total_bases: 3,
            measuring: vec![[2000, 0]],
            are_all_bases: false,
            ..all_of(&best, MiningMeasureState::Measuring, vec![base(1000, &ALL)])
        };
        best.take_in(measured.clone());
        assert_eq!(best.measure_view(), running(2));
        assert_eq!(rates_of(&best), [(0, 3), (1000, 3), (2000, 1)]);
        assert!(best.is_being_measured([2200, 0]));
        assert!(!best.is_being_measured([1200, 0]));

        best.stop();
        assert!(!best.is_being_measured([2200, 0]));
        assert!(!best.are_wanted());
        assert_eq!(best.measure_view(), Some(MeasureView::Offered));
        // What the app tells before it knows of that is ignored.
        best.take_in(measured);
        assert_eq!(best.measure_view(), Some(MeasureView::Offered));
        let request = best.look(map(0), TERRAN, now).expect("a request");
        assert_eq!(request.want, WantedMining::Saved);

        best.measure(None);
        assert!(best.are_wanted());
        best.look(map(0), TERRAN, now);
        let bases = [0, 1000, 2000].map(|x| base(x, &ALL)).to_vec();
        best.take_in(all_of(&best, MiningMeasureState::Complete, bases));
        assert_eq!(best.measure_view(), None);
        assert!(best.are_wanted());
        // Measured once, all of it is measured again as it changes.
        let other_file = MapNow {
            path: "saved.scx".into(),
            ..map(0)
        };
        best.look(other_file.clone(), TERRAN, now);
        let request = best.look(other_file, TERRAN, now + SETTLED_AFTER);
        assert_eq!(request.expect("a request").want, WantedMining::Measured);
    }

    #[test]
    fn what_cant_be_measured_isnt_offered_and_keeps_what_was() {
        let (mut best, now) = one_of_three();
        best.measure(None);
        best.look(map(0), TERRAN, now);
        best.take_in(SandboxMiningUpdate {
            are_all_bases: false,
            ..all_of(&best, MiningMeasureState::Failed, Vec::new())
        });
        assert_eq!(best.measure_view(), None);
        assert!(!best.are_wanted());
        assert!(best.bases()[0].race(TERRAN).is_some());
        assert!(best.bases()[1].race(TERRAN).is_none());
        assert_eq!(
            best.base_with_minerals([1200, 0]).map(|x| x.town_hall),
            Some([1000, 0])
        );
    }

    #[test]
    fn a_map_that_cant_be_measured_isnt_asked_about_again() {
        let mut best = BestRates::NONE;
        let now = Instant::now();
        best.look(map(0), TERRAN, now);
        best.take_in(all_of(&best, MiningMeasureState::Failed, Vec::new()));
        for i in 1..4 {
            assert_eq!(best.look(map(1), TERRAN, now + SETTLED_AFTER * i), None);
        }
    }

    #[test]
    fn many_changes_are_asked_about_once_they_are_over() {
        let (mut best, start) = one_of_three();
        let mut now = start;
        for buildings in 1..10 {
            now += SETTLED_AFTER / 2;
            assert_eq!(best.look(map(buildings), TERRAN, now), None);
        }
        assert_eq!(best.look(map(9), TERRAN, now + SETTLED_AFTER / 2), None);
        let request = best.look(map(9), TERRAN, now + SETTLED_AFTER);
        assert_eq!(request.expect("a request").standing, map(9).standing);
        assert_eq!(best.look(map(9), TERRAN, now + SETTLED_AFTER * 2), None);
    }

    /// [`one_of_three`] once the base it has rates of was changed, and is being measured again.
    fn measuring_again() -> (BestRates, Instant) {
        let (mut best, now) = one_of_three();
        best.look(map(1), TERRAN, now);
        best.look(map(1), TERRAN, now + SETTLED_AFTER)
            .expect("a request");
        // Until the app has told of it, the base is as it was.
        assert_eq!(rates_of(&best)[0], (0, 3));
        let bases = vec![changed(0, &[]), base(1000, &[]), base(2000, &ALL[..1])];
        best.take_in(SandboxMiningUpdate {
            measuring: vec![[0, 0]],
            ..all_of(&best, MiningMeasureState::Incomplete, bases)
        });
        (best, now + SETTLED_AFTER)
    }

    #[test]
    fn a_changed_base_is_measured_again_without_the_others() {
        let (mut best, _) = measuring_again();
        assert!(best.is_being_measured([200, 0]));
        assert_eq!(best.measure_view(), Some(MeasureView::Offered));
        best.take_in(SandboxMiningUpdate {
            are_all_bases: false,
            ..all_of(
                &best,
                MiningMeasureState::Incomplete,
                vec![changed(0, &[AssignedRace::Terran])],
            )
        });
        assert!(!best.is_being_measured([200, 0]));
        assert_eq!(rates_of(&best), [(0, 1), (1000, 0), (2000, 1)]);
    }

    #[test]
    fn the_gas_of_a_base_is_known_while_the_map_stands_as_it_was_measured() {
        const GEYSER: MapPoint = [0, 128];
        let (mut best, _) = one_of_three();
        let mining = best.bases[0].races.get_mut(&AssignedRace::Terran);
        mining.expect("rates").geysers.push(GeyserMining {
            position: GEYSER,
            three_workers: 267.0,
            four_workers: 306.0,
        });
        let knows = |standing, geyser, race| best.knows_gas(&map(standing), geyser, race);
        assert!(knows(0, GEYSER, AssignedRace::Terran));
        assert!(!knows(0, GEYSER, AssignedRace::Zerg));
        assert!(!knows(0, [64, 32], AssignedRace::Terran));
        assert!(!knows(1, GEYSER, AssignedRace::Terran));
    }

    #[test]
    fn undoing_a_change_has_the_rates_back_at_once() {
        let (mut best, now) = measuring_again();
        let request = best.look(map(0), TERRAN, now).expect("a request");
        assert_eq!(request.standing, map(0).standing);
        assert_eq!(rates_of(&best), [(0, 3), (1000, 0), (2000, 1)]);
        assert!(!best.is_being_measured([200, 0]));

        // And doing it again has those measured then.
        best.look(map(1), TERRAN, now).expect("a request");
        assert!(best.bases()[0].is_changed);
    }

    #[test]
    fn a_change_undone_before_the_app_answered_leaves_the_rates() {
        let (mut best, now) = one_of_three();
        best.look(map(1), TERRAN, now);
        let late = {
            best.look(map(1), TERRAN, now + SETTLED_AFTER)
                .expect("a request");
            all_of(&best, MiningMeasureState::Incomplete, vec![changed(0, &[])])
        };
        best.look(map(0), TERRAN, now + SETTLED_AFTER)
            .expect("a request");
        best.take_in(late);
        assert_eq!(rates_of(&best), [(0, 3), (1000, 0), (2000, 1)]);
    }

    #[test]
    fn another_race_is_asked_for_where_a_changed_base_lacks_it() {
        let (mut best, now) = one_of_three();
        assert_eq!(best.look(map(0), ZERG, now), None);
        let (mut best, now) = {
            drop(best);
            measuring_again()
        };
        assert_eq!(best.look(map(1), TERRAN, now), None);
        let request = best.look(map(1), ZERG, now).expect("a request");
        assert_eq!(request.race, ZERG);
        assert_eq!(best.look(map(1), ZERG, now), None);
        // A worker of no race shows nothing new.
        assert_eq!(best.look(map(1), None, now), None);
    }
}
