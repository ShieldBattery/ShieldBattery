//! What stands on the map of a sandbox game and could make its bases mine other than the map file's:
//! the mineral fields and geysers the file doesn't have or that are gone, the town halls and the
//! buildings workers have to walk around.
//!
//! It is found by looking at the units on the map every so often, and not by what is done to them, so
//! that it doesn't matter what made the difference, and nothing is left of one that was undone.
//!
//! A mineral field that was mined out counts as standing: it leaves the base as it was for the other
//! fields. Nothing but the person and the map file takes a field off the map otherwise, both through
//! [`super::erase`], so a field that is gone without that was mined out. That a field was is part of
//! the state of the game, and is kept and put back with it (see [`super::state`]).

use std::collections::HashMap;
use std::hash::Hash;
use std::time::{Duration, Instant};

use bw_dat::unit;
use parking_lot::Mutex;

use super::{is_dying_or_erased, map_units};
use crate::app_messages::{PlacedAt, StandingOnMap};
use crate::bw::Bw;
use crate::bw::unit::Unit;
use crate::bw_scr::BwScr;

/// How often the units are looked at while the person does nothing.
const LOOK_EVERY: Duration = Duration::from_millis(100);

/// How far from every mineral field and geyser a building can be, along either axis, for it to be
/// near a base, in map pixels. What tells two bases apart is what is within 8 tiles of the box around
/// the town hall and the resources, which are at most 8 tiles from the town hall.
const NEAR: i32 = 736;

/// What is kept of the mineral fields and geysers from one look to the next.
#[derive(Clone, Debug, Default)]
pub(super) struct Watched {
    /// Those the map file has.
    filed: Vec<PlacedAt>,
    /// Those that were on the map.
    there: Vec<PlacedAt>,
    mined_out: Vec<PlacedAt>,
}

/// What a look finds on the map.
#[derive(Debug, Default)]
struct Found {
    resources: Vec<PlacedAt>,
    town_halls: Vec<PlacedAt>,
    buildings: Vec<PlacedAt>,
}

struct Current {
    watched: Watched,
    /// The mineral fields and geysers taken off the map since the last look.
    erased: Vec<PlacedAt>,
    last_look: Option<Instant>,
}

static CURRENT: Mutex<Current> = Mutex::new(Current {
    watched: Watched {
        filed: Vec::new(),
        there: Vec::new(),
        mined_out: Vec::new(),
    },
    erased: Vec::new(),
    last_look: None,
});

/// What of `all` is left without `others`, in its order. One that is there twice and once in the
/// others is left once.
pub(super) fn without<T: Copy + Eq + Hash>(all: &[T], others: &[T]) -> Vec<T> {
    let mut counts: HashMap<&T, usize> = HashMap::new();
    for other in others {
        *counts.entry(other).or_default() += 1;
    }
    all.iter()
        .filter(|x| match counts.get_mut(x) {
            Some(count) if *count > 0 => {
                *count -= 1;
                false
            }
            _ => true,
        })
        .copied()
        .collect()
}

impl Watched {
    /// Takes in which mineral fields and geysers are `there` now and which the map file has, those
    /// in `erased` having been taken off the map since the last look.
    fn look(&mut self, there: &[PlacedAt], filed: Vec<PlacedAt>, erased: &[PlacedAt]) {
        let vanished = without(&self.there, there);
        self.mined_out.extend(without(&vanished, erased));
        let put_there = without(there, &self.there);
        self.mined_out = without(&self.mined_out, &put_there);
        let left_file = without(&self.filed, &filed);
        self.mined_out = without(&self.mined_out, &left_file);
        self.there = there.to_vec();
        self.filed = filed;
    }

    /// Takes those that aren't there and are in `mined_out`, the ones that were in the game this one
    /// went on from, for mined out here too.
    fn go_on_from(&mut self, mined_out: &[PlacedAt]) {
        let missing = without(&self.filed, &self.there);
        self.mined_out = missing
            .into_iter()
            .filter(|x| mined_out.contains(x))
            .collect();
    }

    fn standing(&self, found: Found) -> StandingOnMap {
        let Found {
            mut resources,
            mut town_halls,
            mut buildings,
        } = found;
        resources.extend(&self.mined_out);
        buildings.retain(|&building| resources.iter().any(|&x| is_near(building, x)));
        let mut gone = without(&self.filed, &resources);
        let mut added = without(&resources, &self.filed);
        added.append(&mut buildings);
        for list in [&mut gone, &mut added, &mut town_halls] {
            list.sort_unstable();
        }
        StandingOnMap {
            gone,
            added,
            town_halls,
        }
    }

    pub(super) fn heap_bytes(&self) -> usize {
        let lists = [&self.filed, &self.there, &self.mined_out];
        lists.iter().map(|x| x.capacity()).sum::<usize>() * size_of::<PlacedAt>()
    }
}

fn is_near((_, x, y): PlacedAt, (_, to_x, to_y): PlacedAt) -> bool {
    let distance = |a: u16, b: u16| i32::from(a.abs_diff(b));
    distance(x, to_x).max(distance(y, to_y)) <= NEAR
}

/// What `unit` is among the mineral fields and geysers, if it is one. A gas building is the geyser it
/// stands on.
fn as_resource(unit: Unit) -> Option<PlacedAt> {
    let id = unit.id();
    match id.is_gas_building() {
        true => Some(placed_at(unit::VESPENE_GEYSER.0, unit)),
        false => id.is_resource_container().then(|| placed_at(id.0, unit)),
    }
}

fn placed_at(unit_type: u16, unit: Unit) -> PlacedAt {
    let position = unit.position();
    (
        unit_type,
        position.x.max(0) as u16,
        position.y.max(0) as u16,
    )
}

unsafe fn find(bw: &BwScr) -> Found {
    let mut found = Found::default();
    let units = unsafe { bw.active_units() };
    for unit in units.filter(|&x| !is_dying_or_erased(x)) {
        let id = unit.id();
        if let Some(resource) = as_resource(unit) {
            found.resources.push(resource);
        } else if id.is_building()
            && unit.is_landed_building()
            && unit.is_completed_or_morphing_to_higher_tier()
        {
            match id.is_town_hall() {
                true => found.town_halls.push(placed_at(id.0, unit)),
                false => found.buildings.push(placed_at(id.0, unit)),
            }
        }
    }
    found
}

impl Current {
    unsafe fn look(&mut self, bw: &BwScr) -> Found {
        let found = unsafe { find(bw) };
        let erased = std::mem::take(&mut self.erased);
        self.watched
            .look(&found.resources, map_units::filed_resources(), &erased);
        self.last_look = Some(Instant::now());
        found
    }
}

/// Looks at the map, if it is time to or the person `acted`. Returns what stands on it then.
pub(super) unsafe fn look_if_due(bw: &BwScr, acted: bool) -> Option<StandingOnMap> {
    let mut current = CURRENT.lock();
    let is_due = current.last_look.is_none_or(|x| x.elapsed() >= LOOK_EVERY);
    if (!acted && !is_due) || bw.game().is_null() {
        return None;
    }
    let found = unsafe { current.look(bw) };
    Some(current.watched.standing(found))
}

/// Notes that `unit` is taken off the map.
pub(super) fn note_erased(unit: Unit) {
    CURRENT.lock().erased.extend(as_resource(unit));
}

/// The mineral fields of the map file that were mined out.
pub(super) fn mined_out() -> Vec<PlacedAt> {
    let current = CURRENT.lock();
    let Watched {
        filed, mined_out, ..
    } = &current.watched;
    mined_out
        .iter()
        .filter(|x| filed.contains(x))
        .copied()
        .collect()
}

/// Goes on from what [`mined_out`] gave in the game before, once its position is made here, which
/// takes the fields it no longer had off the map.
pub(super) unsafe fn go_on_from(bw: &BwScr, mined_out: &[PlacedAt]) {
    let mut current = CURRENT.lock();
    unsafe { current.look(bw) };
    current.watched.go_on_from(mined_out);
}

/// What is known of the resources now, to be put back with the units themselves.
pub(super) unsafe fn all(bw: &BwScr) -> Watched {
    let mut current = CURRENT.lock();
    unsafe { current.look(bw) };
    current.watched.clone()
}

/// Puts back what [`all`] returned.
pub(super) fn put_back(kept: Watched) {
    let mut current = CURRENT.lock();
    current.watched = kept;
    current.erased.clear();
}

/// Forgets the game before, as a game starts.
pub(super) fn reset_for_game_init() {
    let mut current = CURRENT.lock();
    current.watched = Watched::default();
    current.erased.clear();
    current.last_look = None;
}

#[cfg(test)]
mod test {
    use super::*;

    const LEFT: PlacedAt = (176, 64, 80);
    const RIGHT: PlacedAt = (177, 128, 80);
    const GEYSER: PlacedAt = (188, 288, 80);
    const HALL: PlacedAt = (106, 288, 208);
    const DEPOT: PlacedAt = (109, 176, 144);

    /// A game that has just started on a map with two mineral fields and a geyser.
    fn started() -> Watched {
        let mut watched = Watched::default();
        let filed = vec![LEFT, RIGHT, GEYSER];
        watched.look(&filed, filed.clone(), &[]);
        watched
    }

    /// Looks at the map with `there` on it, `erased` having been taken off it.
    fn look(watched: &mut Watched, there: &[PlacedAt], erased: &[PlacedAt]) -> StandingOnMap {
        let filed = watched.filed.clone();
        watched.look(there, filed, erased);
        watched.standing(Found {
            resources: there.to_vec(),
            ..Found::default()
        })
    }

    fn standing(gone: &[PlacedAt], added: &[PlacedAt]) -> StandingOnMap {
        StandingOnMap {
            gone: gone.to_vec(),
            added: added.to_vec(),
            town_halls: Vec::new(),
        }
    }

    #[test]
    fn a_field_taken_off_the_map_is_gone_and_one_mined_out_is_not() {
        let mut watched = started();
        let unchanged = standing(&[], &[]);
        assert_eq!(look(&mut watched, &[LEFT, RIGHT, GEYSER], &[]), unchanged);
        assert_eq!(look(&mut watched, &[RIGHT, GEYSER], &[]), unchanged);
        let gone = standing(&[RIGHT], &[]);
        assert_eq!(look(&mut watched, &[GEYSER], &[RIGHT]), gone);
        assert_eq!(look(&mut watched, &[GEYSER], &[]), gone);
        assert_eq!(watched.mined_out, [LEFT]);

        // The person puts both back, and takes the one that was mined out away again.
        assert_eq!(look(&mut watched, &[LEFT, RIGHT, GEYSER], &[]), unchanged);
        assert_eq!(
            look(&mut watched, &[RIGHT, GEYSER], &[LEFT]),
            standing(&[LEFT], &[])
        );
    }

    #[test]
    fn a_field_moved_is_gone_and_added() {
        let moved = (176, 32, 80);
        assert_eq!(
            look(&mut started(), &[moved, RIGHT, GEYSER], &[LEFT]),
            standing(&[LEFT], &[moved])
        );
    }

    #[test]
    fn a_field_the_person_added_counts_until_they_remove_it() {
        let mut watched = started();
        let added = (178, 64, 112);
        let with_it = [LEFT, RIGHT, GEYSER, added];
        assert_eq!(look(&mut watched, &with_it, &[]), standing(&[], &[added]));
        assert_eq!(
            look(&mut watched, &with_it[..3], &[]),
            standing(&[], &[added])
        );
        look(&mut watched, &with_it, &[]);
        assert_eq!(
            look(&mut watched, &with_it[..3], &[added]),
            standing(&[], &[])
        );
    }

    #[test]
    fn a_mined_out_field_the_file_loses_is_gone_from_both() {
        let mut watched = started();
        look(&mut watched, &[RIGHT, GEYSER], &[]);
        watched.look(&[RIGHT, GEYSER], vec![RIGHT, GEYSER], &[]);
        assert_eq!(watched.mined_out, []);
        assert_eq!(
            look(&mut watched, &[RIGHT, GEYSER], &[]),
            standing(&[], &[])
        );
    }

    #[test]
    fn what_was_mined_out_before_the_game_went_on_in_this_one_still_is() {
        // The map starts with all of them, and making the position takes off what it didn't have.
        let mut watched = started();
        look(&mut watched, &[GEYSER], &[LEFT, RIGHT]);
        watched.go_on_from(&[LEFT, GEYSER, (176, 999, 999)]);
        assert_eq!(watched.mined_out, [LEFT]);
        assert_eq!(look(&mut watched, &[GEYSER], &[]), standing(&[RIGHT], &[]));
    }

    #[test]
    fn only_buildings_near_a_resource_count() {
        let found = Found {
            resources: vec![LEFT, RIGHT, GEYSER],
            town_halls: vec![HALL, (106, 4000, 4000)],
            buildings: vec![DEPOT, (109, 176, 1000)],
        };
        assert_eq!(
            started().standing(found),
            StandingOnMap {
                gone: Vec::new(),
                added: vec![DEPOT],
                town_halls: vec![HALL, (106, 4000, 4000)],
            }
        );
    }
}
