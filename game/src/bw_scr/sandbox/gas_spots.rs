//! Where a building would have the selected geyser of a sandbox game give more, as the app finds it
//! out, for the controls to outline.
//!
//! The app is asked once a geyser is selected, or the gas building on it, at a base whose rates are
//! known ([`super::best_rates`]). It tells of every place that makes a difference, by the ground and
//! what stands on it. Which of them the game has open changes with the creep and with what is being
//! built, so that is looked at as the outline is drawn.

use std::collections::VecDeque;

use bw_dat::UnitId;
use parking_lot::Mutex;

use super::best_rates::MapNow;
use super::building_rules;
use crate::app_messages::{GasSpot, MapPoint, SandboxGasSpotsRequest, SandboxGasSpotsUpdate};
use crate::bw::players::AssignedRace;
use crate::bw::unit::Unit;
use crate::bw_scr::BwScr;
use crate::game_thread::{self, GameThreadMessage, send_game_msg_to_async};

/// Of how many geysers what the app found is kept, each race and way the map stood apart.
const KEPT: usize = 64;

/// What to find the places for.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Wanted {
    pub map: MapNow,
    pub geyser: MapPoint,
    /// The race of the workers and the building.
    pub race: AssignedRace,
}

#[derive(Debug)]
struct GasSpots {
    /// What the person looks at now, if its places can be told.
    wanted: Option<Wanted>,
    /// What the app was asked about last, until it has answered.
    asked: Option<(u32, Wanted)>,
    last_id: u32,
    /// What it answered, the last one last.
    found: VecDeque<(Wanted, SandboxGasSpotsUpdate)>,
}

static GAS_SPOTS: Mutex<GasSpots> = Mutex::new(GasSpots::NONE);

impl GasSpots {
    const NONE: GasSpots = GasSpots {
        wanted: None,
        asked: None,
        last_id: 0,
        found: VecDeque::new(),
    };

    /// Takes in what the person looks at now. Returns what to ask the app for, if anything.
    fn want(&mut self, wanted: Option<Wanted>) -> Option<SandboxGasSpotsRequest> {
        self.wanted = wanted;
        let wanted = self.wanted.as_ref()?;
        let is_asked = self.asked.as_ref().is_some_and(|(_, x)| x == wanted);
        if is_asked || self.found.iter().any(|(x, _)| x == wanted) {
            return None;
        }
        self.last_id += 1;
        self.asked = Some((self.last_id, wanted.clone()));
        Some(SandboxGasSpotsRequest {
            id: self.last_id,
            map_path: wanted.map.path.clone(),
            geyser: wanted.geyser,
            race: wanted.race,
            standing: wanted.map.standing.clone(),
        })
    }

    fn take_in(&mut self, update: SandboxGasSpotsUpdate) {
        // Anything else is about one the person went on from.
        if let Some((_, about)) = self.asked.take_if(|(id, _)| *id == update.request) {
            self.found.push_back((about, update));
            if self.found.len() > KEPT {
                self.found.pop_front();
            }
        }
    }

    /// What was found of the geyser at `geyser`, if that is what the person looks at.
    fn of(&self, geyser: MapPoint) -> Option<&SandboxGasSpotsUpdate> {
        let wanted = self.wanted.as_ref().filter(|x| x.geyser == geyser)?;
        let found = self.found.iter().find(|(x, _)| x == wanted);
        found.map(|(_, x)| x)
    }
}

/// Forgets the game before, as a game starts.
pub(super) fn reset_for_game_init() {
    *GAS_SPOTS.lock() = GasSpots::NONE;
}

/// Takes in what the app found of a geyser.
pub fn updated(update: SandboxGasSpotsUpdate) {
    if !game_thread::is_sandbox() {
        warn!("A game that is no sandbox game was told of a geyser");
        return;
    }
    debug!("Sandbox: told where a building speeds up gas: {update:?}");
    GAS_SPOTS.lock().take_in(update);
}

/// Has the app find the places for `wanted`, unless it did.
pub(super) fn want(wanted: Option<Wanted>) {
    let request = GAS_SPOTS.lock().want(wanted);
    if let Some(request) = request {
        debug!("Sandbox: asking where a building speeds up gas: {request:?}");
        send_game_msg_to_async(GameThreadMessage::SandboxGasSpots(request));
    }
}

/// Notes that the controls have put the mining away, which has the app stop looking.
pub(super) fn hidden() {
    let mut spots = GAS_SPOTS.lock();
    spots.wanted = None;
    spots.asked = None;
}

/// The place of the geyser that is all of `selection`, also with a gas building on it.
pub(in crate::bw_scr) fn selected_geyser(selection: &[Unit]) -> Option<MapPoint> {
    let &[unit] = selection else {
        return None;
    };
    let is_geyser = unit.id() == bw_dat::unit::VESPENE_GEYSER || unit.id().is_gas_building();
    is_geyser.then(|| [unit.position().x.into(), unit.position().y.into()])
}

/// The best place the game has open now for a building that has the geyser at `geyser` give more, and
/// that building, if it was found out.
pub(in crate::bw_scr) unsafe fn best_open(
    bw: &BwScr,
    geyser: MapPoint,
) -> Option<(UnitId, GasSpot)> {
    let spots = GAS_SPOTS.lock();
    let found = spots.of(geyser)?;
    let building = UnitId(found.building);
    let is_open = |x: &&GasSpot| unsafe {
        building_rules::is_open_to(bw, building, (x.position[0], x.position[1]))
    };
    found.spots.iter().find(is_open).map(|&x| (building, x))
}

#[cfg(test)]
mod test {
    use super::*;
    use crate::app_messages::StandingOnMap;

    const GEYSER: MapPoint = [3904, 1888];

    fn wanted(geyser: MapPoint, buildings: u16) -> Option<Wanted> {
        Some(Wanted {
            map: MapNow {
                path: "map.scx".into(),
                standing: StandingOnMap {
                    added: (0..buildings).map(|x| (109, x, 0)).collect(),
                    ..StandingOnMap::default()
                },
            },
            geyser,
            race: AssignedRace::Protoss,
        })
    }

    fn found(request: u32, per_minute: f32) -> SandboxGasSpotsUpdate {
        SandboxGasSpotsUpdate {
            request,
            building: 156,
            spots: vec![GasSpot {
                position: [3808, 1824],
                per_minute,
            }],
        }
    }

    #[test]
    fn a_geyser_is_asked_about_once() {
        let mut spots = GasSpots::NONE;
        assert_eq!(spots.want(None), None);
        let request = spots.want(wanted(GEYSER, 0)).expect("a request");
        assert_eq!((request.id, request.geyser), (1, GEYSER));
        assert_eq!(spots.want(wanted(GEYSER, 0)), None);
        assert_eq!(spots.of(GEYSER), None);
        spots.take_in(found(1, 306.0));
        assert_eq!(spots.of(GEYSER), Some(&found(1, 306.0)));
        assert_eq!(spots.of([64, 32]), None);

        // Deselected, nothing shows, and it is there again at once.
        assert_eq!(spots.want(None), None);
        assert_eq!(spots.of(GEYSER), None);
        assert_eq!(spots.want(wanted(GEYSER, 0)), None);
        assert_eq!(spots.of(GEYSER), Some(&found(1, 306.0)));
    }

    #[test]
    fn what_was_found_goes_with_what_stands_on_the_map() {
        let mut spots = GasSpots::NONE;
        spots.want(wanted(GEYSER, 0));
        spots.take_in(found(1, 306.0));
        assert!(spots.want(wanted(GEYSER, 1)).is_some());
        assert_eq!(spots.of(GEYSER), None);
        spots.take_in(found(2, 290.0));
        assert_eq!(spots.of(GEYSER), Some(&found(2, 290.0)));
        assert_eq!(spots.want(wanted(GEYSER, 0)), None);
        assert_eq!(spots.of(GEYSER), Some(&found(1, 306.0)));
    }

    #[test]
    fn an_answer_about_another_geyser_is_ignored() {
        let mut spots = GasSpots::NONE;
        spots.want(wanted(GEYSER, 0));
        spots.want(wanted([64, 32], 0));
        spots.take_in(found(1, 306.0));
        assert_eq!(spots.of([64, 32]), None);
        // The app gave up on the first one for the second.
        assert!(spots.want(wanted(GEYSER, 0)).is_some());
    }
}
