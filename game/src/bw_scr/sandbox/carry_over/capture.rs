//! Reading the position of a sandbox game: every unit with what it was doing, what is left of what
//! the map file placed, what the players have, the creep and the ground they have explored.
//!
//! What is read is what can be made again: a unit of a type at a place, with its hit points,
//! shields and energy, given an order, and the state it is in that a player would name (see
//! [`UnitState`]). A Spider Mine burrows again by itself and is read as a plain unit. A Carrier's
//! Interceptors and a Reaver's Scarabs are read as the count it holds.
//!
//! What is unfinished is read with the frames it has left, which is all the game keeps of how far
//! along it is. A Nuclear Missile being built is its silo's training.
//!
//! Of the spells and abilities a unit is under, what is read is what the game keeps as the unit's
//! own state alone, or restarts by a command: a stim with its timer, a Ghost's or Wraith's own
//! cloak, who parasited it and who blinded it with Optical Flare. A unit under any other is read
//! without it: each of those also shows on the unit, and some slow or disable it, in ways the game
//! does only as the spell hits.
//!
//! Lost with the game are shots in flight, cooldowns, hallucinations, an addon no building builds,
//! the Interceptors and Scarabs in training, and the orders queued after the one a unit is on.
//!
//! The creep is read as the tiles it covers, and the Larvae as how many each Hatchery, Lair or Hive
//! has. How far each building's creep has got to spreading isn't kept, nor which creep was receding.

use std::collections::HashMap;

use bw_dat::{Unit, UnitId, unit as unit_id};

use super::super::{every_unit, is_dying_or_erased, map_units, mode, orders, start, unit_upgrades};
use super::fit::Ground;
use super::intent::{self, OrderStep, UnitOrders};
use super::{ai, is_egg, is_hatchery};
use crate::bw::{self, Bw};
use crate::bw_scr::BwScr;
use crate::sandbox_position::{
    Carried, KeptOrder, KeptUnit, NEUTRAL, PlayerPosition, Position, Rally, Research, TileRun,
    Training, UnitState,
};

/// The units.dat flag of a building that can lift off.
pub(super) const FLYING_BUILDING: u32 = 0x20;
/// How many upgrades and techs the game has.
pub(super) const UPGRADE_COUNT: u8 = 61;
pub(super) const TECH_COUNT: u8 = 44;

/// The unit flag of a unit cloaked, by itself or an Arbiter.
const CLOAKED: u32 = 0x100;
/// The secondary order of a unit keeping itself cloaked with its energy, which a burrowed unit
/// has too.
pub(super) const CLOAK_ORDER: u8 = 0x6d;

/// The buildings that rally the units they make.
pub(super) const RALLYING: [u16; 12] = [
    0x6a, 0x6f, 0x71, 0x72, 0x82, 0x83, 0x84, 0x85, 0x9a, 0x9b, 0xa0, 0xa7,
];

/// The tile flag of a tile creep covers.
const CREEP_TILE: u32 = 0x0040_0000;
/// The tile flag of a tile the player of id 0 hasn't explored; the flag of player `n` is this one
/// shifted left by `n`.
pub(super) const UNEXPLORED_TILE: u32 = 0x100;

/// Whether `unit` is one to be made again on its own. `built` is whether something builds it.
fn is_kept(unit: Unit, built: bool) -> bool {
    let id = unit.id();
    // What a spell leaves on the map is a unit of the game's as well.
    let is_effect = matches!(
        id,
        unit_id::SCANNER_SWEEP | unit_id::DISRUPTION_WEB | unit_id::DARK_SWARM
    );
    let has_its_own_maker = matches!(
        id,
        unit_id::LARVA | unit_id::INTERCEPTOR | unit_id::SCARAB | unit_id::NUCLEAR_MISSILE
    );
    if id.is_subunit()
        || is_dying_or_erased(unit)
        || is_effect
        || has_its_own_maker
        || unit.is_hallucination()
    {
        return false;
    }
    if is_egg(id) {
        return unit.first_queued_unit().is_some();
    }
    // A unit in training is its building's to train.
    unit.is_completed()
        || unit.is_morphing_building()
        || (id.is_building() && (built || !id.is_addon()))
}

/// Reads the game's position. `None` without a game to read, and for one that stands on how the map
/// starts, as another game starts there by itself.
pub(in crate::bw_scr::sandbox) unsafe fn capture(bw: &BwScr) -> Option<Position> {
    unsafe {
        let mode::Moment {
            clock,
            on_setup,
            own_setup,
            edited,
        } = mode::moment(bw);
        if bw.game().is_null() || (on_setup && !own_setup) {
            return None;
        }
        let game = bw_dat::Game::from_ptr(bw.game());
        let slots = start::players_of_slots();
        let owner_of = |player: u8| match player {
            NEUTRAL => Some(NEUTRAL),
            _ => slots
                .iter()
                .position(|&x| x == Some(player))
                .and_then(|x| u8::try_from(x).ok()),
        };
        let placed = map_units::placed(bw);
        // The unit of each the map file placed, by its address.
        let placed_units: HashMap<usize, u32> = (0..)
            .zip(&placed)
            .filter_map(|(i, (_, unit))| Some((**unit.as_ref()? as usize, i)))
            .collect();
        let ground = Ground::new(bw);

        let builders = builders(bw);
        let mut entries: Vec<Entry> = Vec::new();
        let mut left_out = 0;
        let unit_array = bw.unit_array()?;
        // The game lists its active units newest first.
        let active: Vec<Unit> = bw.active_units().collect();
        for unit in active.into_iter().rev() {
            let placed_as = placed_units.get(&(*unit as usize)).copied();
            let is_as_placed = placed_as.is_some_and(|i| {
                let (placed, _) = &placed[i as usize];
                placed.unit_type == unit.id().0 && unit.player() == NEUTRAL
            });
            if is_as_placed {
                continue;
            }
            let owner = owner_of(unit.player());
            let kept = is_kept(unit, builders.contains_key(&(*unit as usize)));
            let position = position_of(unit);
            match owner.filter(|_| kept) {
                Some(owner) => entries.push(Entry {
                    unit,
                    owner,
                    position,
                    holder: None,
                }),
                None if unit.id().is_subunit() => (),
                None => left_out += 1,
            }
            if !unit.has_loaded_units() {
                continue;
            }
            for loaded in unit.loaded_units(&unit_array) {
                match owner_of(loaded.player()).filter(|_| is_kept(loaded, false)) {
                    Some(owner) => entries.push(Entry {
                        unit: loaded,
                        owner,
                        position,
                        // Only its owner's units can be told to go into it again.
                        holder: (kept && loaded.player() == unit.player())
                            .then_some(Holder::Transport(unit)),
                    }),
                    None => left_out += 1,
                }
            }
        }
        // A worker inside a gas building is on no list of the units on the map.
        for unit in every_unit(bw) {
            let gas_building = unit
                .target()
                .filter(|x| x.id().is_gas_building() && unit.is_hidden() && unit.id().is_worker());
            if let Some(gas_building) = gas_building
                && !entries.iter().any(|x| x.unit == unit)
                && let Some(owner) = owner_of(unit.player()).filter(|_| is_kept(unit, false))
            {
                entries.push(Entry {
                    unit,
                    owner,
                    position: position_of(gas_building),
                    holder: Some(Holder::GasBuilding(gas_building)),
                });
            }
        }

        let indexes: HashMap<usize, u32> = (0..)
            .zip(&entries)
            .map(|(i, entry)| (*entry.unit as usize, i))
            .collect();
        let index_of = |unit: Option<Unit>| indexes.get(&(*unit? as usize)).copied();
        let states = States {
            larvae: larvae_by_hatchery(bw),
            attached: attached_addons(&entries),
            builders,
            index_of: &index_of,
            owner_of: &owner_of,
        };
        let units = entries
            .iter()
            .map(|entry| {
                let unit = entry.unit;
                let raw = *unit;
                let state = states.of(entry);
                let id = unit.id();
                let flies = unit.is_air() || state.lifted;
                KeptUnit {
                    unit_type: id.0,
                    owner: entry.owner,
                    x: entry.position.0,
                    y: entry.position.1,
                    hit_points: (*raw).flingy.hitpoints,
                    shields: match id.has_shields() {
                        true => (*raw).shields,
                        false => 0,
                    },
                    energy: (*raw).energy,
                    order: match entry.holder {
                        // What a loaded unit was ordered to do is done: it is in.
                        Some(Holder::Transport(_)) => KeptOrder::None,
                        _ => intent::intent(&unit_orders(unit, &index_of)),
                    },
                    fits: entry.holder.is_none() && ground.holds(id, flies, entry.position),
                    placed: placed_units.get(&(raw as usize)).copied(),
                    amount: id.is_resource_container().then(|| unit.resource_amount()),
                    own_upgrades: unit_upgrades::own_levels(unit),
                    ai: ai::role(unit),
                    state,
                }
            })
            .collect();
        debug!(
            "Sandbox: read {} units of the position, leaving out {left_out}",
            entries.len()
        );

        Some(Position {
            clock,
            elapsed_seconds: game.elapsed_seconds(),
            on_setup,
            own_setup,
            edited,
            players: (0..)
                .zip(&slots)
                .filter_map(|(slot, &id)| Some(player(bw, game, slot, id?)))
                .collect(),
            placed: placed.into_iter().map(|x| x.0).collect(),
            units,
            creep: tile_runs(bw, |flags| flags & CREEP_TILE != 0),
        })
    }
}

fn position_of(unit: Unit) -> (i32, i32) {
    let position = unit.position();
    (position.x.into(), position.y.into())
}

/// One unit to be made again.
struct Entry {
    unit: Unit,
    owner: u8,
    position: (i32, i32),
    holder: Option<Holder>,
}

/// What a unit is inside of.
#[derive(Copy, Clone)]
enum Holder {
    Transport(Unit),
    GasBuilding(Unit),
}

unsafe fn player(bw: &BwScr, game: bw_dat::Game, slot: u8, id: u8) -> PlayerPosition {
    PlayerPosition {
        slot,
        minerals: game.minerals(id),
        gas: game.gas(id),
        upgrades: (0..UPGRADE_COUNT)
            .map(|upgrade| {
                let level = game.upgrade_level(id, bw_dat::UpgradeId(upgrade.into()));
                (upgrade, level)
            })
            .filter(|x| x.1 > 0)
            .collect(),
        tech: (0..TECH_COUNT)
            .filter(|&tech| game.tech_researched(id, bw_dat::TechId(tech.into())))
            .collect(),
        explored: unsafe { tile_runs(bw, |flags| flags & (UNEXPLORED_TILE << id) == 0) },
    }
}

/// Who builds each unfinished building something builds, by the building's address: the SCV
/// constructing it, or for an addon its building.
unsafe fn builders(bw: &BwScr) -> HashMap<usize, Unit> {
    unsafe {
        bw.active_units()
            .filter_map(|unit| {
                let building = match () {
                    _ if unit.is_constructing_building() => unit.target(),
                    _ if unit.is_building_addon() => unit.currently_building(),
                    _ => None,
                };
                Some((*building.filter(|x| !x.is_completed())? as usize, unit))
            })
            .collect()
    }
}

/// The building each addon is attached to or being built by, by the addon's address.
fn attached_addons(entries: &[Entry]) -> HashMap<usize, Unit> {
    entries
        .iter()
        .filter_map(|entry| {
            let building = entry.unit;
            let addon = building.addon().or_else(|| {
                building
                    .is_building_addon()
                    .then(|| building.currently_building())?
            })?;
            // One of another player's than its building's stands on its own.
            (addon.player() == building.player()).then_some((*addon as usize, building))
        })
        .collect()
}

/// What the states of units are read from.
struct States<'a, I: Fn(Option<Unit>) -> Option<u32>, O: Fn(u8) -> Option<u8>> {
    larvae: HashMap<usize, u8>,
    attached: HashMap<usize, Unit>,
    builders: HashMap<usize, Unit>,
    index_of: &'a I,
    owner_of: &'a O,
}

impl<I: Fn(Option<Unit>) -> Option<u32>, O: Fn(u8) -> Option<u8>> States<'_, I, O> {
    unsafe fn of(&self, entry: &Entry) -> UnitState {
        let unit = entry.unit;
        let id = unit.id();
        let address = *unit as usize;
        unsafe {
            let raw = *unit;
            let players_in = |mask: u8| -> Vec<u8> {
                (0..8u8)
                    .filter(|&player| mask & (1 << player) != 0)
                    .filter_map(self.owner_of)
                    .collect()
            };
            let (loaded_in, inside) = match entry.holder {
                Some(Holder::Transport(transport)) => ((self.index_of)(Some(transport)), None),
                Some(Holder::GasBuilding(building)) => (None, (self.index_of)(Some(building))),
                None => (None, None),
            };
            let is_burrowed = unit.is_burrowed() && id != unit_id::SPIDER_MINE;
            let (frames_left, into) = unfinished(unit);
            UnitState {
                burrowed: is_burrowed,
                loaded_in,
                inside,
                attached_to: (self.index_of)(self.attached.get(&address).copied()),
                nydus_end: (self.index_of)(unit.nydus_linked()),
                hangar: holds_fighters(id)
                    .then(|| unit.fighter_amount().min(u32::from(u8::MAX)) as u8)
                    .filter(|&x| x > 0),
                spider_mines: is_vulture(id).then(|| (*raw).unit_specific.vulture.mines),
                has_nuke: id == unit_id::NUCLEAR_SILO && unit.has_nuke(),
                carrying: match () {
                    _ if !id.is_worker() => None,
                    _ if unit.is_carrying_minerals() => Some(Carried::Minerals),
                    _ if unit.is_carrying_gas() => Some(Carried::Gas),
                    _ => None,
                },
                lifted: id.flags() & FLYING_BUILDING != 0
                    && unit.is_completed()
                    && !unit.is_landed_building(),
                larvae: is_hatchery(id).then(|| self.larvae.get(&address).copied().unwrap_or(0)),
                frames_left,
                into,
                builder: self
                    .builders
                    .get(&address)
                    .filter(|x| x.id() == unit_id::SCV && x.player() == unit.player())
                    .and_then(|&x| (self.index_of)(Some(x))),
                training: training(unit),
                research: research(unit),
                stim: Some((*raw).stim_timer).filter(|&x| x > 0),
                // A Spider Mine does it on its own.
                cloaked: !is_burrowed
                    && id != unit_id::SPIDER_MINE
                    && unit.secondary_order().0 == CLOAK_ORDER
                    && (*raw).flags & CLOAKED != 0,
                parasited_by: players_in((*raw).parasited_by_players),
                blinded_by: players_in((*raw).is_blind),
                kills: (*raw).kills,
                dies_in: match id == unit_id::BROODLING {
                    true => (*raw).death_timer,
                    false => 0,
                },
                rally: rally(unit, self.index_of),
            }
        }
    }
}

/// The frames `unit` has left until it is done, and what it is becoming, if it isn't.
unsafe fn unfinished(unit: Unit) -> (Option<u16>, Option<u16>) {
    if unit.is_completed() {
        return (None, None);
    }
    let into = (is_egg(unit.id()) || unit.is_morphing_building())
        .then(|| unit.first_queued_unit())
        .flatten();
    let frames_left = unsafe { (**unit).remaining_build_time };
    (Some(frames_left.max(1)), into.map(|x| x.0))
}

unsafe fn training(unit: Unit) -> Option<Training> {
    unsafe {
        let id = unit.id();
        if !unit.is_completed() || !id.is_building() {
            return None;
        }
        if id == unit_id::NUCLEAR_SILO {
            let missile = unit.silo_nuke().filter(|_| !unit.has_nuke())?;
            return Some(Training {
                queue: vec![unit_id::NUCLEAR_MISSILE.0],
                frames_left: (**missile).remaining_build_time.max(1),
            });
        }
        let queue: Vec<u16> = (0..5)
            .map_while(|i| unit.nth_queued_unit(i))
            .map(|x| x.0)
            .collect();
        let first = *queue.first()?;
        let frames_left = match unit.currently_building() {
            Some(child) if child.id().0 == first && !child.is_completed() => {
                (**child).remaining_build_time
            }
            _ => UnitId(first).build_time().min(u32::from(u16::MAX)) as u16,
        };
        Some(Training {
            queue,
            frames_left: frames_left.max(1),
        })
    }
}

unsafe fn research(unit: Unit) -> Option<Research> {
    if !unit.is_completed() || !unit.id().is_building() {
        return None;
    }
    let (upgrade, id) = match (unit.tech_in_progress(), unit.upgrade_in_progress()) {
        (Some(tech), _) => (false, tech.0),
        (None, Some(upgrade)) => (true, upgrade.0),
        (None, None) => return None,
    };
    let frames_left = unsafe { (**unit).unit_specific.building.research_time_remaining };
    Some(Research {
        upgrade,
        id: id as u8,
        frames_left: frames_left.max(1),
    })
}

/// The rally point of `unit`, if it is a building that rallies and has one set.
unsafe fn rally(unit: Unit, index_of: impl Fn(Option<Unit>) -> Option<u32>) -> Option<Rally> {
    unsafe {
        if !RALLYING.contains(&unit.id().0) || !unit.is_completed() {
            return None;
        }
        let rally = (**unit).rally_pylon.rally;
        let target = Unit::from_ptr(rally.unit).filter(|&x| x != unit);
        if rally.pos.x == 0 && target.is_none() {
            return None;
        }
        Some(Rally {
            x: rally.pos.x.into(),
            y: rally.pos.y.into(),
            unit: index_of(target),
        })
    }
}

/// How many Larvae each Hatchery, Lair and Hive has, by its address: the living Larvae whose
/// related unit it is, which the game counts to know whether to spawn another.
pub(super) unsafe fn larvae_by_hatchery(bw: &BwScr) -> HashMap<usize, u8> {
    unsafe {
        let mut counts: HashMap<usize, u8> = HashMap::new();
        for larva in bw.active_units() {
            if larva.id() == unit_id::LARVA
                && !is_dying_or_erased(larva)
                && let Some(hatchery) = larva.related()
            {
                *counts.entry(*hatchery as usize).or_default() += 1;
            }
        }
        counts
    }
}

/// The tiles whose flags `is_in` takes.
unsafe fn tile_runs(bw: &BwScr, is_in: impl Fn(u32) -> bool) -> Vec<TileRun> {
    unsafe {
        let game = bw_dat::Game::from_ptr(bw.game());
        match bw.map_tile_flags_slice(game) {
            Some(flags) => runs(flags, usize::from(game.map_width_tiles()), is_in),
            None => Vec::new(),
        }
    }
}

/// The runs of tiles whose flags `is_in` takes, along the rows of a map `width` tiles wide.
fn runs(flags: &[u32], width: usize, is_in: impl Fn(u32) -> bool) -> Vec<TileRun> {
    let mut runs = Vec::new();
    for (y, row) in flags.chunks_exact(width).enumerate() {
        let mut x = 0;
        while x < width {
            let start = x;
            while x < width && is_in(row[x]) {
                x += 1;
            }
            if x > start {
                runs.push(TileRun(y as u16, start as u16, (x - start) as u16));
            } else {
                x += 1;
            }
        }
    }
    runs
}

unsafe fn unit_orders(unit: Unit, index_of: impl Fn(Option<Unit>) -> Option<u32>) -> UnitOrders {
    let (current, queued) = unsafe { orders::orders_of(unit) };
    let step = |target: &orders::OrderTarget| OrderStep {
        order: target.order,
        position: target.position,
        target: index_of(target.unit),
    };
    let position = unit.position();
    UnitOrders {
        current: step(&current),
        queued: queued.iter().map(step).collect(),
        position: (position.x, position.y),
        harvest_target: unsafe { harvest_target(unit) },
    }
}

/// Where the resource a worker gathers from stands.
unsafe fn harvest_target(unit: Unit) -> Option<(i16, i16)> {
    if !unit.id().is_worker() {
        return None;
    }
    unsafe {
        let raw = *unit;
        let worker = (*raw).unit_specific.worker;
        let target = Unit::from_ptr(worker.current_harvest_target)
            .or_else(|| Unit::from_ptr((*raw).unit_specific2.worker.harvest_target))
            .filter(|x| x.id().is_resource_container());
        let position: bw::Point = match target {
            Some(target) => target.position(),
            None => worker.harvest_target_pos,
        };
        (target.is_some() || position.x != 0 || position.y != 0).then_some((position.x, position.y))
    }
}

pub(super) fn is_vulture(id: UnitId) -> bool {
    id == unit_id::VULTURE || id == unit_id::JIM_RAYNOR_VULTURE
}

/// Whether a unit of `id` keeps fighters in a hangar.
fn holds_fighters(id: UnitId) -> bool {
    matches!(
        id,
        unit_id::CARRIER | unit_id::GANTRITHOR | unit_id::REAVER | unit_id::WARBRINGER
    )
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn runs_end_with_their_row() {
        let flags = [
            1, 1, 0, 1, //
            1, 0, 0, 0, //
            0, 0, 0, 0, //
        ];
        assert_eq!(
            runs(&flags, 4, |x| x == 1),
            [TileRun(0, 0, 2), TileRun(0, 3, 1), TileRun(1, 0, 1)]
        );
    }
}
