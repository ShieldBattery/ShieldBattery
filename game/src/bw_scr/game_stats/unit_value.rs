//! What a unit is worth: the units.dat facts the stats read, and what a player spent to have one.

use bw_dat::{UnitId, unit};

/// The units.dat facts the stats are worked out from, behind a trait so they can be worked out from
/// a table made up for a test rather than from the game's own.
pub trait UnitCatalog {
    /// units.dat's flags word for `id`.
    fn flags(&self, id: UnitId) -> u32;
    /// What units.dat says one order of `id` costs, which for a kind that hatches in pairs is the
    /// price of the pair.
    fn mineral_cost(&self, id: UnitId) -> u32;
    fn gas_cost(&self, id: UnitId) -> u32;

    fn is_building(&self, id: UnitId) -> bool {
        self.flags(id) & 0x1 != 0
    }

    fn is_worker(&self, id: UnitId) -> bool {
        self.flags(id) & 0x8 != 0
    }

    fn is_subunit(&self, id: UnitId) -> bool {
        self.flags(id) & 0x10 != 0
    }

    /// Whether one egg of this kind hatches two units, so units.dat's cost is for both of them.
    fn hatches_in_pairs(&self, id: UnitId) -> bool {
        self.flags(id) & 0x400 != 0
    }

    fn is_powerup(&self, id: UnitId) -> bool {
        self.flags(id) & 0x800 != 0
    }

    fn is_town_hall(&self, id: UnitId) -> bool {
        self.flags(id) & 0x1000 != 0
    }
}

/// The game's own units.dat.
pub struct DatUnits;

impl UnitCatalog for DatUnits {
    fn flags(&self, id: UnitId) -> u32 {
        id.flags()
    }

    fn mineral_cost(&self, id: UnitId) -> u32 {
        id.mineral_cost()
    }

    fn gas_cost(&self, id: UnitId) -> u32 {
        id.gas_cost()
    }
}

/// Minerals and gas, counted in halves so that one of a pair is exact.
#[derive(Copy, Clone, Default, PartialEq, Eq, Debug)]
pub struct HalfCost {
    pub minerals: u32,
    pub gas: u32,
}

impl HalfCost {
    pub fn add(self, other: HalfCost) -> HalfCost {
        HalfCost {
            minerals: self.minerals.saturating_add(other.minerals),
            gas: self.gas.saturating_add(other.gas),
        }
    }

    pub fn times(self, count: u32) -> HalfCost {
        HalfCost {
            minerals: self.minerals.saturating_mul(count),
            gas: self.gas.saturating_mul(count),
        }
    }

    /// Both resources together, still in halves.
    pub fn total(self) -> u32 {
        self.minerals.saturating_add(self.gas)
    }

    /// Whole minerals and gas, rounded down.
    pub fn whole(self) -> (u32, u32) {
        (self.minerals / 2, self.gas / 2)
    }
}

/// The units a kind is made out of, which units.dat cannot say: it prices a morph or a merge as the
/// step alone, so a lurker costs what turning a hydralisk into one costs and an archon costs
/// nothing.
fn consumed_units(id: UnitId) -> &'static [(UnitId, u32)] {
    match id {
        unit::LURKER => &[(unit::HYDRALISK, 1)],
        unit::GUARDIAN | unit::DEVOURER => &[(unit::MUTALISK, 1)],
        unit::ARCHON => &[(unit::HIGH_TEMPLAR, 2)],
        unit::DARK_ARCHON => &[(unit::DARK_TEMPLAR, 2)],
        _ => &[],
    }
}

/// What a player spent to have one unit of `id`, in halves: its own price, halved for a kind that
/// hatches in pairs, plus everything spent on the units it was made out of.
///
/// A lurker egg and a cocoon are valued as the hydralisk and the mutalisk inside them. Valued as
/// eggs, an army would drop by every unit that starts a morph and jump back when it finishes; the
/// price of the morph itself is only counted once the morph is.
///
/// An archon is valued as its two templar from the frame they merge, which is also the frame the
/// game counts it completed: the templar that becomes the archon is completed as one at once, and
/// its partner leaves the counts on its own next order step, without being counted a loss.
pub fn invested_cost(catalog: &impl UnitCatalog, id: UnitId) -> HalfCost {
    match id {
        unit::LURKER_EGG => return invested_cost(catalog, unit::HYDRALISK),
        unit::COCOON => return invested_cost(catalog, unit::MUTALISK),
        _ => {}
    }
    let share = match catalog.hatches_in_pairs(id) {
        true => 1,
        false => 2,
    };
    let own = HalfCost {
        minerals: catalog.mineral_cost(id).saturating_mul(share),
        gas: catalog.gas_cost(id).saturating_mul(share),
    };
    consumed_units(id)
        .iter()
        .fold(own, |total, &(source, count)| {
            total.add(invested_cost(catalog, source).times(count))
        })
}

/// The building a zerg building was before it morphed into what it is, or the drone it began as.
fn morphed_from(id: UnitId) -> Option<UnitId> {
    match id {
        unit::LAIR => Some(unit::HATCHERY),
        unit::HIVE => Some(unit::LAIR),
        unit::GREATER_SPIRE => Some(unit::SPIRE),
        unit::SUNKEN_COLONY | unit::SPORE_COLONY => Some(unit::CREEP_COLONY),
        unit::HATCHERY
        | unit::CREEP_COLONY
        | unit::EXTRACTOR
        | unit::SPAWNING_POOL
        | unit::EVOLUTION_CHAMBER
        | unit::HYDRALISK_DEN
        | unit::SPIRE
        | unit::QUEENS_NEST
        | unit::NYDUS_CANAL
        | unit::ULTRALISK_CAVERN
        | unit::DEFILER_MOUND => Some(unit::DRONE),
        _ => None,
    }
}

/// What a player is out of when one unit or building of `id` is destroyed, in halves: what it took
/// to have it (see [`invested_cost`]), and for a zerg building everything spent on what it morphed
/// from, down to the drone.
///
/// Nothing for what a player never paid for, or spent by using it: the turret half of a unit
/// already counted, larvae, broodlings, scans, and the scarabs, mines and missiles that are gone
/// once they go off.
pub fn destroyed_cost(catalog: &impl UnitCatalog, id: UnitId) -> HalfCost {
    let costs_nothing = catalog.is_subunit(id)
        || catalog.is_powerup(id)
        || matches!(
            id,
            unit::LARVA
                | unit::EGG
                | unit::BROODLING
                | unit::SCANNER_SWEEP
                | unit::SCARAB
                | unit::SPIDER_MINE
                | unit::NUCLEAR_MISSILE
                | unit::INFESTED_COMMAND_CENTER
        );
    if costs_nothing {
        return HalfCost::default();
    }
    let own = match id {
        // The morph is paid for as it begins, and dies with the egg.
        unit::LURKER_EGG => invested_cost(catalog, unit::LURKER),
        _ => invested_cost(catalog, id),
    };
    match morphed_from(id) {
        Some(before) => own.add(destroyed_cost(catalog, before)),
        None => own,
    }
}

/// Whether a unit of `id` attacks by destroying itself, which the game does not count as a unit
/// destroyed.
pub fn dies_attacking(id: UnitId) -> bool {
    matches!(id, unit::SCOURGE | unit::INFESTED_TERRAN)
}

/// Whether units of a kind are counted from the moment they exist rather than once the game
/// completes them.
///
/// The shapes an army unit passes through on the way to a morph's end: the game never completes a
/// lurker egg or a cocoon, and completes the lurker, guardian or devourer that comes out of one only
/// once it has stepped out of it, while the hydralisk or mutalisk it started as left the completed
/// counts as the morph began. Counted by completion alone, an army would drop by every unit morphing
/// for as long as the morph takes. Everything a unit of these kinds is made of is already paid for,
/// so there is nothing about one still to wait for.
pub fn counted_from_creation(id: UnitId) -> bool {
    matches!(
        id,
        unit::LURKER_EGG | unit::COCOON | unit::LURKER | unit::GUARDIAN | unit::DEVOURER
    )
}

/// Whether a unit is part of what a player would fight with.
///
/// Buildings are what an army is made in rather than part of it, workers have a panel of their own,
/// subunits are the turret half of a unit already counted, and larvae, eggs and scarabs do not
/// survive being counted: an egg is a unit on the way, which the production panel is already
/// showing. Lurker eggs and cocoons are the exception, as units already in the army changing shape
/// (see [`invested_cost`]). Overlords are a zerg's supply, as depots and pylons are the other
/// races', whatever else they can be put to.
pub fn counts_as_army(catalog: &impl UnitCatalog, id: UnitId) -> bool {
    if catalog.is_building(id)
        || catalog.is_worker(id)
        || catalog.is_subunit(id)
        || catalog.is_powerup(id)
    {
        return false;
    }
    !matches!(id, unit::LARVA | unit::EGG | unit::SCARAB | unit::OVERLORD)
}

#[cfg(test)]
pub mod tests {
    use std::collections::HashMap;

    use super::*;

    /// A units.dat made of only the entries a test names: `(flags, minerals, gas)` per kind, and
    /// nothing for everything else.
    #[derive(Default)]
    pub struct FakeUnits(pub HashMap<UnitId, (u32, u32, u32)>);

    impl FakeUnits {
        /// The game's own prices for the kinds the tests here use.
        pub fn standard() -> FakeUnits {
            let pair = 0x400;
            let building = 0x1;
            let worker = 0x8;
            let town_hall = 0x1000 | building;
            FakeUnits(HashMap::from([
                (unit::MARINE, (0, 50, 0)),
                (unit::SCV, (worker, 50, 0)),
                (unit::DRONE, (worker, 50, 0)),
                (unit::ZERGLING, (pair, 50, 0)),
                (unit::SCOURGE, (pair, 25, 75)),
                (unit::HYDRALISK, (0, 75, 25)),
                (unit::LURKER, (0, 50, 100)),
                (unit::MUTALISK, (0, 100, 100)),
                (unit::OVERLORD, (0, 100, 0)),
                (unit::GUARDIAN, (0, 50, 100)),
                (unit::DEVOURER, (0, 150, 50)),
                (unit::HIGH_TEMPLAR, (0, 50, 150)),
                (unit::DARK_TEMPLAR, (0, 125, 100)),
                (unit::ARCHON, (0, 0, 0)),
                (unit::DARK_ARCHON, (0, 0, 0)),
                (unit::COMMAND_CENTER, (town_hall, 400, 0)),
                (unit::HATCHERY, (town_hall, 300, 0)),
                (unit::LAIR, (town_hall, 150, 100)),
                (unit::HIVE, (town_hall, 200, 150)),
                (unit::CREEP_COLONY, (building, 75, 0)),
                (unit::SUNKEN_COLONY, (building, 50, 0)),
                (unit::INTERCEPTOR, (0, 25, 0)),
                (unit::SCARAB, (0, 15, 0)),
                (unit::SIEGE_TANK_SIEGE, (0, 150, 100)),
                (unit::SIEGE_TANK_SIEGE_TURRET, (0x10, 1, 1)),
                (unit::BARRACKS, (building, 150, 0)),
                (unit::SPIRE, (building, 200, 150)),
                (unit::GREATER_SPIRE, (building, 100, 150)),
            ]))
        }
    }

    impl UnitCatalog for FakeUnits {
        fn flags(&self, id: UnitId) -> u32 {
            self.0.get(&id).map_or(0, |entry| entry.0)
        }

        fn mineral_cost(&self, id: UnitId) -> u32 {
            self.0.get(&id).map_or(0, |entry| entry.1)
        }

        fn gas_cost(&self, id: UnitId) -> u32 {
            self.0.get(&id).map_or(0, |entry| entry.2)
        }
    }

    fn whole(id: UnitId) -> (u32, u32) {
        invested_cost(&FakeUnits::standard(), id).whole()
    }

    #[test]
    fn a_kind_that_hatches_in_pairs_costs_half_its_price_each() {
        let units = FakeUnits::standard();
        assert_eq!(
            invested_cost(&units, unit::ZERGLING).times(2).whole(),
            (50, 0)
        );
        assert_eq!(
            invested_cost(&units, unit::SCOURGE),
            HalfCost {
                minerals: 25,
                gas: 75,
            }
        );
        let mut flagged = FakeUnits::standard();
        flagged.0.insert(unit::MARINE, (0x400, 50, 0));
        assert_eq!(invested_cost(&flagged, unit::MARINE).whole(), (25, 0));
    }

    #[test]
    fn a_morph_costs_what_it_was_made_from_too() {
        assert_eq!(whole(unit::LURKER), (125, 125));
        assert_eq!(whole(unit::GUARDIAN), (150, 200));
        assert_eq!(whole(unit::DEVOURER), (250, 150));
        assert_eq!(whole(unit::ARCHON), (100, 300));
        assert_eq!(whole(unit::DARK_ARCHON), (250, 200));
    }

    fn destroyed(id: UnitId) -> (u32, u32) {
        destroyed_cost(&FakeUnits::standard(), id).whole()
    }

    #[test]
    fn a_destroyed_zerg_building_takes_its_drone_and_every_earlier_stage_with_it() {
        assert_eq!(destroyed(unit::HATCHERY), (350, 0));
        assert_eq!(destroyed(unit::LAIR), (500, 100));
        assert_eq!(destroyed(unit::HIVE), (700, 250));
        assert_eq!(destroyed(unit::GREATER_SPIRE), (350, 300));
        assert_eq!(destroyed(unit::SUNKEN_COLONY), (175, 0));
        // The other races' builders walk away from what they put up.
        assert_eq!(destroyed(unit::BARRACKS), (150, 0));
        assert_eq!(destroyed(unit::COMMAND_CENTER), (400, 0));
    }

    #[test]
    fn a_destroyed_unit_costs_what_it_took_to_have_it() {
        assert_eq!(destroyed(unit::SCV), (50, 0));
        assert_eq!(destroyed(unit::ARCHON), (100, 300));
        assert_eq!(destroyed(unit::SIEGE_TANK_SIEGE), (150, 100));
        assert_eq!(destroyed(unit::INTERCEPTOR), (25, 0));
        assert_eq!(destroyed(unit::LURKER_EGG), (125, 125));
    }

    #[test]
    fn what_was_used_up_or_never_paid_for_is_no_loss() {
        for id in [
            unit::SCARAB,
            unit::SIEGE_TANK_SIEGE_TURRET,
            unit::LARVA,
            unit::SCANNER_SWEEP,
        ] {
            assert_eq!(destroyed(id), (0, 0), "{id:?}");
        }
    }

    #[test]
    fn a_unit_made_once_costs_its_price() {
        assert_eq!(whole(unit::MARINE), (50, 0));
    }

    #[test]
    fn a_morph_in_progress_is_worth_what_went_into_it() {
        assert_eq!(whole(unit::LURKER_EGG), whole(unit::HYDRALISK));
        assert_eq!(whole(unit::COCOON), whole(unit::MUTALISK));
        let units = FakeUnits::standard();
        assert!(counts_as_army(&units, unit::LURKER_EGG));
        assert!(counts_as_army(&units, unit::COCOON));
        assert!(!counts_as_army(&units, unit::EGG));
    }
}
