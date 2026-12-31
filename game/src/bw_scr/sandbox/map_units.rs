//! The units the map file of a sandbox game places, kept up with the file while the game runs.
//!
//! A person editing a map can have a sandbox game open on it. When a save of the file changes only
//! the units it places, the app sends the entries the file lost and gained, and the units they
//! stand for change between two frames, the game running on.
//!
//! An entry's unit can't be looked for by the place the entry gives: a critter wanders off, a unit
//! dies. So at the game's first logic step, before anything has moved, each unit on the map is
//! noted with where it stands, and an entry stands for the unit of its kind and owner noted closest
//! to its place ([`take_noted`]). An entry the file changed is one lost and one gained at the same
//! place, whose unit is given what the file changed about it ([`pair_up`]). Everything else about
//! the units is the person's: one they removed stays away until the file changes its entry.
//!
//! The setup a game goes back to is from before the changes made since it was kept. The state kept
//! says how many of them it has ([`MapUnits::changes_made`]), and those after them are made again
//! each time it is put back ([`catch_up`]).
//!
//! What each unit started with is noted too, for a game started on a changed file in place of this
//! one tells what the file changed from it (see [`super::carry_over`]). So is whether the person
//! added or removed units, which is lost where the game can't go on in another one. Going back to the
//! setup takes back what was done since, and the notes with it.

use parking_lot::Mutex;

use bw_dat::{UnitId, unit};

use super::carry_over::Filed;
use super::control::{is_critter, is_resource};
use super::unit_upgrades::UnitKey;
use super::{energy, erase, is_dying_or_erased, percent_of, show_to_who_sees_it};
use crate::app_messages::{MapUnitChanges, PlacedUnit};
use crate::bw::unit::Unit;
use crate::bw::{self, Bw};
use crate::bw_scr::BwScr;
use crate::game_thread;
use crate::sandbox_position::{Placed, PlacedNow, Values};

/// The player the map's neutral units belong to, which an entry that names no owner is for.
const NEUTRAL_PLAYER: u8 = 11;

/// How far from an entry's place its unit can have been put, along either axis, in map pixels: the
/// game moves a unit it has no room for at its place.
const MAX_DISTANCE: i32 = 128;

/// What tells that the unit of a changed entry can take no damage.
pub(super) const INVINCIBLE: u32 = 0x0400_0000;

/// The units the map file placed, and what was done to the units of the game since it started.
#[derive(Clone, Default)]
pub(super) struct MapUnits {
    /// Each unit noted, whether it still lives or not.
    noted: Vec<NotedUnit>,
    /// How many of the file's changes the units have been through.
    changes_made: usize,
    /// Whether the person added a unit to the game or removed one.
    person_changed: bool,
}

/// A unit the map file placed, as the entry that placed it describes it.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
struct NotedUnit {
    unit_id: u16,
    owner: u8,
    x: i32,
    y: i32,
    /// What it has as the game starts with it.
    start: Values,
    unit: UnitKey,
}

struct Current {
    units: MapUnits,
    /// Whether the units the game started with have been noted.
    noted: bool,
    /// Every change of the file since the game started, in order.
    changes: Vec<MapUnitChanges>,
}

static CURRENT: Mutex<Current> = Mutex::new(Current {
    units: MapUnits {
        noted: Vec::new(),
        changes_made: 0,
        person_changed: false,
    },
    noted: false,
    changes: Vec::new(),
});

impl MapUnits {
    pub(super) fn heap_bytes(&self) -> usize {
        self.noted.capacity() * size_of::<NotedUnit>()
    }
}

/// Forgets the game before, as a game starts.
pub(super) fn reset_for_game_init() {
    let mut current = CURRENT.lock();
    current.units = MapUnits::default();
    current.noted = false;
    current.changes.clear();
}

/// What is known of the map's units now, to be put back with the units themselves.
pub(super) fn all() -> MapUnits {
    CURRENT.lock().units.clone()
}

/// Puts back what [`all`] returned.
pub(super) fn put_back(kept: MapUnits) {
    CURRENT.lock().units = kept;
}

/// Notes that the person added a unit or removed one.
pub(super) fn note_person_changed() {
    CURRENT.lock().units.person_changed = true;
}

/// Whether the game has something the person did to it by adding or removing units.
pub(super) fn person_changed() -> bool {
    CURRENT.lock().units.person_changed
}

/// The neutral units the map file placed, each as it started and as it is now, with the unit that
/// stands for it if there is one.
pub(super) unsafe fn placed(bw: &BwScr) -> Vec<(Placed, Option<Unit>)> {
    let noted = CURRENT.lock().units.noted.clone();
    let neutral = noted.iter().filter(|x| x.owner == NEUTRAL_PLAYER);
    neutral
        .map(|entry| {
            let others: Vec<NotedUnit> = noted
                .iter()
                .filter(|x| x.unit != entry.unit)
                .copied()
                .collect();
            let unit = unsafe { unit_of(bw, *entry, &others) };
            let placed = Placed {
                unit_type: entry.unit_id,
                x: entry.x,
                y: entry.y,
                start: entry.start,
                now: unit.map(|unit| PlacedNow {
                    x: i32::from(unit.position().x),
                    y: i32::from(unit.position().y),
                    values: values_of(bw, unit),
                }),
            };
            (placed, unit)
        })
        .collect()
}

/// The neutral units the map file placed in a game that has just started, each as it started.
pub(super) unsafe fn filed(bw: &BwScr) -> Vec<(Filed, Unit)> {
    let as_placed = unsafe { placed(bw) }.into_iter();
    as_placed
        .filter_map(|(placed, unit)| {
            let filed = Filed {
                unit_type: placed.unit_type,
                x: placed.x,
                y: placed.y,
                start: placed.start,
            };
            Some((filed, unit?))
        })
        .collect()
}

/// Notes that `unit` stands for what `before` did.
pub(super) fn now_stands_for(before: Unit, unit: Unit) {
    let before = UnitKey::of(before);
    for noted in &mut CURRENT.lock().units.noted {
        if noted.unit == before {
            noted.unit = UnitKey::of(unit);
        }
    }
}

/// What a map file can say of `unit`: of a mineral field or a geyser, only what it holds.
fn values_of(bw: &BwScr, unit: Unit) -> Values {
    let kind = unit.id();
    if kind.is_resource_container() {
        return Values {
            amount: unit.resource_amount(),
            ..Values::default()
        };
    }
    let energy = energy(unsafe { bw_dat::Game::from_ptr(bw.game()) }, unit);
    Values {
        hit_points: unit.hitpoints(),
        shields: match kind.has_shields() {
            true => unit.shields(),
            false => 0,
        },
        energy: energy.map_or(0, |x| x.0 as u16),
        amount: 0,
        invincible: unit.is_invincible(),
    }
}

/// Notes the units the game starts with, the first time it is called in a game: at its first logic
/// step, before that simulates anything.
pub(super) unsafe fn note_if_due(bw: &BwScr) {
    unsafe {
        if CURRENT.lock().noted || bw.game().is_null() {
            return;
        }
        let noted: Vec<NotedUnit> = bw
            .active_units()
            .map(|unit| NotedUnit::of(bw, unit))
            .collect();
        debug!("Sandbox: noted {} units the game starts with", noted.len());
        let mut current = CURRENT.lock();
        current.noted = true;
        current.units.noted = noted;
    }
}

/// Makes `changes` of the map file to the units in the game.
pub(super) unsafe fn change(bw: &BwScr, changes: MapUnitChanges) {
    CURRENT.lock().changes.push(changes);
    unsafe { catch_up(bw) };
}

/// Makes the changes of the map file the units haven't been through yet.
pub(super) unsafe fn catch_up(bw: &BwScr) {
    loop {
        let (changes, mut noted) = {
            let mut current = CURRENT.lock();
            let next = current.units.changes_made;
            let Some(changes) = current.changes.get(next).cloned() else {
                return;
            };
            current.units.changes_made += 1;
            (changes, std::mem::take(&mut current.units.noted))
        };
        unsafe { make(bw, &changes, &mut noted) };
        CURRENT.lock().units.noted = noted;
    }
}

unsafe fn make(bw: &BwScr, changes: &MapUnitChanges, noted: &mut Vec<NotedUnit>) {
    unsafe {
        let Paired {
            mut changed,
            mut removed,
            added,
        } = pair_up(changes);
        // An entry the game made nothing for can still be close to a unit of the same player and kind:
        // a town hall the file places at a start location, where a melee game starts them with one.
        changed.retain(|(before, _)| is_made_at_start(bw, before));
        removed.retain(|entry| is_made_at_start(bw, entry));
        let mut erased = 0;
        for entry in &removed {
            let units = match take_noted(noted, entry) {
                Some(unit) => unit_of(bw, unit, noted).into_iter().collect(),
                None => Vec::new(),
            };
            erased += erase(bw, &units, "remove a unit the map file no longer has").unwrap_or(0);
            if entry.unit_id == unit::VESPENE_GEYSER.0 {
                // Without its geyser a gas building has nothing to stand on, and one the game built
                // leaves a geyser in its place as it goes.
                for _ in 0..2 {
                    let left = on_geyser_at(bw, entry.place());
                    erase(
                        bw,
                        &left,
                        "remove what stands on a geyser the map file no longer has",
                    );
                }
            }
        }
        let mut set = 0;
        let mut created = 0;
        for (before, after) in &changed {
            let old = take_noted(noted, before);
            let unit = old.and_then(|x| Some((x, unit_of(bw, x, noted)?)));
            let made = match unit {
                Some((old, unit)) => {
                    let mut start = old.start;
                    set_values(bw, unit, after, Some(before), &mut start);
                    set += 1;
                    Some((unit, start))
                }
                None => {
                    let made = create(bw, after);
                    created += usize::from(made.is_some());
                    made
                }
            };
            noted.extend(made.map(|(unit, start)| NotedUnit::for_entry(after, start, unit)));
        }
        for entry in &added {
            let made = create(bw, entry);
            created += usize::from(made.is_some());
            noted.extend(made.map(|(unit, start)| NotedUnit::for_entry(entry, start, unit)));
        }
        debug!(
            "Sandbox: the map file changed: {} entries lost, {erased} units removed for them; {} \
             gained and {} changed, {set} units set and {created} created for them",
            removed.len(),
            added.len(),
            changed.len(),
        );
    }
}

/// The changes of a map file, those to one entry put together.
#[derive(Debug, Default, PartialEq)]
struct Paired {
    /// The entries that changed other than in what they are, whose or where, as they were and as
    /// they are.
    changed: Vec<(PlacedUnit, PlacedUnit)>,
    removed: Vec<PlacedUnit>,
    added: Vec<PlacedUnit>,
}

/// Puts together each entry lost with one gained for the same unit in the same place.
fn pair_up(changes: &MapUnitChanges) -> Paired {
    let mut added = changes.added_units.clone();
    let mut paired = Paired::default();
    for &before in &changes.removed_units {
        let same = |after: &PlacedUnit| {
            (after.unit_id, after.owner(), after.place())
                == (before.unit_id, before.owner(), before.place())
        };
        match added.iter().position(same) {
            Some(index) => paired.changed.push((before, added.remove(index))),
            None => paired.removed.push(before),
        }
    }
    paired.added = added;
    paired
}

/// Takes the unit `entry` stands for out of `noted`: the one of its kind and owner closest to its
/// place, if one is close to it.
fn take_noted(noted: &mut Vec<NotedUnit>, entry: &PlacedUnit) -> Option<NotedUnit> {
    let (x, y) = entry.place();
    let (index, _) = noted
        .iter()
        .enumerate()
        .filter(|(_, unit)| (unit.unit_id, unit.owner) == (entry.unit_id, entry.owner()))
        .map(|(index, unit)| (index, (unit.x - x).abs().max((unit.y - y).abs())))
        .filter(|&(_, distance)| distance <= MAX_DISTANCE)
        .min_by_key(|&(_, distance)| distance)?;
    Some(noted.swap_remove(index))
}

impl PlacedUnit {
    fn owner(&self) -> u8 {
        self.owner.unwrap_or(NEUTRAL_PLAYER)
    }

    fn place(&self) -> (i32, i32) {
        (i32::from(self.x), i32::from(self.y))
    }
}

impl NotedUnit {
    /// `unit` as it stands now.
    fn of(bw: &BwScr, unit: Unit) -> NotedUnit {
        let position = unit.position();
        NotedUnit {
            unit_id: unit.id().0,
            owner: unit.player(),
            x: i32::from(position.x),
            y: i32::from(position.y),
            start: values_of(bw, unit),
            unit: UnitKey::of(unit),
        }
    }

    /// `unit`, which `entry` stands for, a game on the file starting with it as `start`.
    fn for_entry(entry: &PlacedUnit, start: Values, unit: Unit) -> NotedUnit {
        let (x, y) = entry.place();
        NotedUnit {
            unit_id: entry.unit_id,
            owner: entry.owner(),
            x,
            y,
            start,
            unit: UnitKey::of(unit),
        }
    }
}

/// The unit noted as `noted`, if it lives, or what the person has in its place: a mineral field or a
/// geyser put back after it was removed, or the gas building put on it, none of which is one of the
/// `others` noted.
unsafe fn unit_of(bw: &BwScr, noted: NotedUnit, others: &[NotedUnit]) -> Option<Unit> {
    unsafe {
        if let Some(unit) = noted.unit.unit().filter(|&x| !is_dying_or_erased(x)) {
            return Some(unit);
        }
        let kind = UnitId(noted.unit_id);
        if !kind.is_resource_container() {
            return None;
        }
        let is_geyser = kind == unit::VESPENE_GEYSER;
        bw.active_units().find(|&unit| {
            let position = unit.position();
            (i32::from(position.x), i32::from(position.y)) == (noted.x, noted.y)
                && !is_dying_or_erased(unit)
                && unit.id().is_resource_container()
                && is_on_geyser(unit) == is_geyser
                && !others.iter().any(|x| x.unit == UnitKey::of(unit))
        })
    }
}

/// Whether `unit` is a geyser or a gas building.
fn is_on_geyser(unit: Unit) -> bool {
    unit.id() == unit::VESPENE_GEYSER || unit.id().is_gas_building()
}

/// The geysers and gas buildings at `place`.
unsafe fn on_geyser_at(bw: &BwScr, place: (i32, i32)) -> Vec<Unit> {
    unsafe {
        bw.active_units()
            .filter(|&unit| {
                let position = unit.position();
                (i32::from(position.x), i32::from(position.y)) == place
                    && is_on_geyser(unit)
                    && !is_dying_or_erased(unit)
            })
            .collect()
    }
}

/// Whether the game makes the unit a map file places with `entry` as it starts. Where the map's own
/// settings are used, it makes those of the players in the game and of the map. Anywhere else, the
/// players start with the units of a melee game, and all it makes of the file are the minerals, the
/// geysers and the critters.
unsafe fn is_made_at_start(bw: &BwScr, entry: &PlacedUnit) -> bool {
    let kind = UnitId(entry.unit_id);
    match entry.owner() {
        NEUTRAL_PLAYER if game_thread::is_ums() => true,
        NEUTRAL_PLAYER => is_resource(kind) || is_critter(kind),
        _ if !game_thread::is_ums() => false,
        owner @ 0..8 => unsafe {
            (*bw.players().add(owner.into())).player_type != bw::PLAYER_TYPE_NONE
        },
        _ => true,
    }
}

/// Makes the unit `entry` stands for. Returns it with what a game on the file starts it with, or
/// `None` if one starts without it, or if the game made none.
unsafe fn create(bw: &BwScr, entry: &PlacedUnit) -> Option<(Unit, Values)> {
    unsafe {
        if !is_made_at_start(bw, entry) {
            return None;
        }
        let owner = entry.owner();
        let creation = bw.sandbox.unit_creation.as_ref()?;
        let (x, y) = entry.place();
        let rng = super::SyncedRngEnabled::new(&bw.enable_rng);
        let unit = creation.create(bw, UnitId(entry.unit_id), x, y, owner);
        drop(rng);
        let Some(unit) = unit else {
            warn!("Sandbox: the game made no unit for {entry:?} of the map file");
            return None;
        };
        show_to_who_sees_it(bw, unit);
        let mut start = values_of(bw, unit);
        set_values(bw, unit, entry, None, &mut start);
        Some((unit, start))
    }
}

/// Gives `unit` what `entry` says it has: with `before`, the entry as it was, only what is not the
/// same there. What is set is set in `start` too, what a game on the file starts it with.
unsafe fn set_values(
    bw: &BwScr,
    unit: Unit,
    entry: &PlacedUnit,
    before: Option<&PlacedUnit>,
    start: &mut Values,
) {
    /// The value to set, which is `default` where the entry leaves it to the game.
    fn changed<T: Copy + PartialEq>(
        entry: &PlacedUnit,
        before: Option<&PlacedUnit>,
        value: impl Fn(&PlacedUnit) -> Option<T>,
        default: T,
    ) -> Option<T> {
        match before {
            Some(before) if value(before) == value(entry) => None,
            Some(_) => Some(value(entry).unwrap_or(default)),
            None => value(entry),
        }
    }
    unsafe {
        let kind = unit.id();
        let holds_resources = kind.is_resource_container();
        if let Some(percent) = changed(entry, before, |x| x.hp_percent, 100) {
            let most = kind.hitpoints().max(1);
            // At least one whole hit point: the game kills a unit left with none.
            let hit_points = percent_of(most, percent).max(256);
            (**unit).flingy.hitpoints = hit_points;
            if !holds_resources {
                start.hit_points = hit_points;
            }
        }
        if let Some(percent) = changed(entry, before, |x| x.shield_percent, 100)
            && kind.has_shields()
        {
            start.shields = percent_of(kind.shields(), percent);
            (**unit).shields = start.shields;
        }
        if let Some(percent) = changed(entry, before, |x| x.energy_percent, 100)
            && let Some((_, most)) = energy(bw_dat::Game::from_ptr(bw.game()), unit)
        {
            start.energy = percent_of(most as i32, percent) as u16;
            (**unit).energy = start.energy;
        }
        if let Some(amount) = changed(entry, before, |x| x.resource_amount, 0)
            && holds_resources
        {
            start.amount = u16::try_from(amount).unwrap_or(u16::MAX);
            (**unit).unit_specific2.resource.amount = start.amount;
        }
        if let Some(invincible) = changed(entry, before, |x| Some(x.invincible), false) {
            match invincible {
                true => (**unit).flags |= INVINCIBLE,
                // What can never be hurt is made so by the game, whatever the file says.
                false if before.is_some() => (**unit).flags &= !INVINCIBLE,
                false => (),
            }
            if !holds_resources {
                start.invincible = unit.is_invincible();
            }
        }
    }
}

#[cfg(test)]
mod test {
    use super::*;

    const MINERALS: u16 = 176;
    const CRITTER: u16 = 89;

    fn entry(unit_id: u16, x: u16, y: u16) -> PlacedUnit {
        PlacedUnit {
            unit_id,
            x,
            y,
            owner: None,
            hp_percent: Some(100),
            shield_percent: None,
            energy_percent: None,
            resource_amount: Some(1500),
            invincible: false,
        }
    }

    fn noted(unit_id: u16, owner: u8, x: i32, y: i32, slot: usize) -> NotedUnit {
        NotedUnit {
            unit_id,
            owner,
            x,
            y,
            start: Values::default(),
            unit: UnitKey::for_test(slot),
        }
    }

    #[test]
    fn a_moved_unit_is_lost_and_gained() {
        let (before, after) = (entry(MINERALS, 100, 100), entry(MINERALS, 164, 100));
        let paired = pair_up(&MapUnitChanges {
            removed_units: vec![before],
            added_units: vec![after],
        });
        assert_eq!(
            paired,
            Paired {
                changed: vec![],
                removed: vec![before],
                added: vec![after],
            }
        );
    }

    #[test]
    fn a_unit_changed_in_place_is_one_change() {
        let before = entry(MINERALS, 100, 100);
        let after = PlacedUnit {
            resource_amount: Some(8),
            ..before
        };
        let other = entry(MINERALS, 300, 100);
        let paired = pair_up(&MapUnitChanges {
            removed_units: vec![before, other],
            added_units: vec![after],
        });
        assert_eq!(paired.changed, [(before, after)]);
        assert_eq!(paired.removed, [other]);
        assert!(paired.added.is_empty());
    }

    #[test]
    fn naming_the_neutral_player_changes_no_unit() {
        let before = entry(MINERALS, 100, 100);
        let after = PlacedUnit {
            owner: Some(NEUTRAL_PLAYER),
            ..before
        };
        let paired = pair_up(&MapUnitChanges {
            removed_units: vec![before],
            added_units: vec![after],
        });
        assert_eq!(paired.changed, [(before, after)]);
    }

    #[test]
    fn units_stacked_in_one_place_change_one_by_one() {
        let patch = entry(MINERALS, 100, 100);
        let emptier = PlacedUnit {
            resource_amount: Some(8),
            ..patch
        };
        let paired = pair_up(&MapUnitChanges {
            removed_units: vec![patch, patch],
            added_units: vec![emptier],
        });
        assert_eq!(paired.changed, [(patch, emptier)]);
        assert_eq!(paired.removed, [patch]);
    }

    #[test]
    fn an_entry_stands_for_the_closest_unit_of_its_kind_and_owner() {
        let mut units = vec![
            noted(MINERALS, NEUTRAL_PLAYER, 100, 100, 1),
            noted(CRITTER, 0, 105, 100, 2),
            noted(CRITTER, NEUTRAL_PLAYER, 160, 100, 3),
            noted(CRITTER, NEUTRAL_PLAYER, 120, 100, 4),
        ];
        let critter = entry(CRITTER, 105, 100);
        let taken = |units: &mut _| take_noted(units, &critter).map(|x| x.unit);
        assert_eq!(taken(&mut units), Some(UnitKey::for_test(4)));
        assert_eq!(taken(&mut units), Some(UnitKey::for_test(3)));
        assert_eq!(taken(&mut units), None);
        assert_eq!(units.len(), 2);
    }

    #[test]
    fn a_unit_far_from_an_entry_is_another_ones() {
        let mut units = vec![noted(CRITTER, NEUTRAL_PLAYER, 500, 100, 1)];
        assert_eq!(take_noted(&mut units, &entry(CRITTER, 100, 100)), None);
        assert_eq!(units.len(), 1);
    }
}
