//! Capturing a sandbox game as a scenario: its players, every unit of theirs with what it was doing,
//! the resources left on the map, the cheats and the view.
//!
//! A scenario holds what can be made again: a unit of a type at a place, with its hit points,
//! shields and energy, given an order, and the state it is in that a player would name (see
//! [`UnitState`]): burrowed, loaded in a transport or a Bunker, an addon attached to its building,
//! the Interceptors or Scarabs it holds, its Spider Mines, a Nuclear Silo's missile, a worker's
//! cargo, a building lifted off. A Spider Mine burrows again by itself and is saved as a plain
//! unit. A Carrier's Interceptors and a Reaver's Scarabs are saved as the count it holds, not as
//! units.
//!
//! What is unfinished is saved with the frames it has left, which is all the game keeps of how far
//! along it is: an egg, a cocoon or a Lurker egg with what hatches from it, a Zerg building
//! morphing to its next tier with that tier, a Zerg building under construction, a Terran one with
//! the SCV building it if one is, a Protoss one warping in, an addon being built, a building's
//! training queue, and the tech or upgrade it researches. A Nuclear Missile being built is its
//! silo's training.
//!
//! Of the spells and abilities a unit is under, what is saved is what the game keeps as the unit's
//! own state alone, or restarts by a command: a stim with its timer, a Ghost's or Wraith's own
//! cloak, who parasited it and who blinded it with Optical Flare. Its kills and a building's rally
//! point are saved too.
//!
//! What is left out is counted, for the player to be told: an addon no building builds, a
//! hallucination, and a unit under Defensive Matrix, Irradiate,
//! Plague, Ensnare, Lockdown, Stasis Field, Maelstrom or Acid Spores, which is saved without the
//! spell: each of those also shows on the unit, and some slow or disable it, in ways the game does
//! only as the spell hits.
//!
//! What no unit holds at all is lost without being counted: shots in flight, cooldowns, the
//! Interceptors or Scarabs a Carrier or a Reaver is training, and orders queued beyond the one a
//! unit is saved with.
//! A worker inside a gas building is left out, uncounted, since the game keeps it off the map until
//! it comes out.
//!
//! The creep on the map is saved as the tiles it covers, and a Hatchery, Lair or Hive as the number
//! of Larvae it has. The Larvae aren't saved as units: a Hatchery made again spawns that many of its
//! own, where the game puts them, and then waits the full time to its next. How far each building's
//! creep spread has got isn't kept, nor which creep was receding: creep saved while receding stays,
//! as does creep no building spreads: the game starts creep receding only where a Zerg building
//! dies, is canceled or lifts off.

use std::collections::HashMap;

use bw_dat::{Unit, UnitId, unit as unit_id};
use overlay_ui::sandbox::SimplifiedState;

use super::super::{is_dying_or_erased, orders};
use super::intent::{self, OrderStep, UnitOrders};
use crate::app_messages::{GameType, MapInfo};
use crate::bw::{self, Bw};
use crate::bw_scr::BwScr;
use crate::game_thread;
use crate::sandbox_scenario::{
    Carried, ControlledBy, CreepRun, FORMAT_VERSION, PlayerKind, Point, Race, Rally, Research,
    ResearchKind, Scenario, ScenarioMap, ScenarioOrder, ScenarioPlayer, ScenarioResource,
    ScenarioUnit, ScenarioUpgrade, Training, UnitState, points,
};

/// A game captured as a scenario, its identity left blank for the caller, and how many units of
/// each kind were saved without their state.
pub struct Captured {
    pub scenario: Scenario,
    pub simplified: Vec<(SimplifiedState, u32)>,
    /// The index each unit saved was given, by its address.
    pub indexes: HashMap<usize, u32>,
    /// The game player id of each of the scenario's players, in its order.
    pub player_ids: Vec<u8>,
}

/// The units.dat flag of a building that can lift off.
pub(super) const FLYING_BUILDING: u32 = 0x20;
/// How many upgrades and techs the game has.
const UPGRADE_COUNT: u16 = 61;
const TECH_COUNT: u16 = 44;

/// How a unit on the map is saved.
enum Saved {
    /// As a unit of this type, `simplified` saying what of its state was given up if any.
    As {
        unit_type: UnitId,
        simplified: Option<SimplifiedState>,
    },
    /// Not at all, counted under `simplified` if that is something the player loses.
    Left(Option<SimplifiedState>),
}

/// How `unit`, standing on the map, is saved (see the module's docs). `built` is whether it is a
/// Terran building someone builds: an SCV constructing it, or the building whose addon it is.
fn saved_as(unit: Unit, built: bool) -> Saved {
    let id = unit.id();
    if id.is_subunit() || is_dying_or_erased(unit) || id == unit_id::LARVA {
        return Saved::Left(None);
    }
    if id == unit_id::INTERCEPTOR || id == unit_id::SCARAB || id == unit_id::NUCLEAR_MISSILE {
        return Saved::Left(None);
    }
    if unit.is_hallucination() {
        return Saved::Left(Some(SimplifiedState::Hallucination));
    }
    // An egg is saved with what it hatches into, which has to be one the format takes.
    if is_egg(id)
        && unit
            .first_queued_unit()
            .is_none_or(|x| !morphs_into(id, x.0))
    {
        return Saved::Left(None);
    }
    if !unit.is_completed() && !is_egg(id) && !unit.is_morphing_building() {
        if id.is_building() {
            // An addon is only ever built by its building.
            let kept = match id.primary_race() {
                Some(bw_dat::Race::Zerg | bw_dat::Race::Protoss) => true,
                Some(bw_dat::Race::Terran) => built || !id.is_addon(),
                _ => false,
            };
            return match kept {
                true => Saved::As {
                    unit_type: id,
                    simplified: None,
                },
                false => Saved::Left(Some(SimplifiedState::Constructing)),
            };
        }
        return Saved::As {
            unit_type: id,
            simplified: Some(SimplifiedState::Constructing),
        };
    }
    Saved::As {
        unit_type: id,
        simplified: None,
    }
}

/// The unit flag of a unit cloaked, by itself or an Arbiter.
pub(super) const CLOAKED: u32 = 0x100;
/// The secondary order of a unit keeping itself cloaked with its energy, which a burrowed unit
/// has too.
pub(super) const CLOAK_ORDER: u8 = 0x6d;
/// The units.dat ids of the units that cloak by their own energy: the Ghost and Wraith families,
/// as the app's scenario format lists them.
const CLOAKERS: [u16; 8] = [1, 8, 16, 21, 51, 99, 100, 104];

/// The buildings that rally the units they make: units.dat ids.
pub(super) const RALLYING: [u16; 12] = [
    0x6a, 0x6f, 0x71, 0x72, 0x82, 0x83, 0x84, 0x85, 0x9a, 0x9b, 0xa0, 0xa7,
];

/// The rally point of `unit` if it is a building that rallies and has one set: the unit the
/// rally follows if that is one of the scenario's, else the place.
unsafe fn rally(unit: Unit, index_of_address: &impl Fn(usize) -> Option<u32>) -> Option<Rally> {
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
            unit: target.and_then(|x| index_of_address(*x as usize)),
        })
    }
}

/// Whether `unit` is under a spell whose effect isn't saved (see the module's docs).
pub(super) unsafe fn has_unsaved_effect(unit: Unit) -> bool {
    unsafe {
        let raw = *unit;
        (*raw).matrix_timer != 0
            || (*raw).irradiate_timer != 0
            || (*raw).plague_timer != 0
            || (*raw).ensnare_timer != 0
            || (*raw).lockdown_timer != 0
            || (*raw).stasis_timer != 0
            || (*raw).maelstrom_timer != 0
            || (*raw).acid_spore_count != 0
    }
}

fn is_egg(id: UnitId) -> bool {
    id == unit_id::EGG || id == unit_id::COCOON || id == unit_id::LURKER_EGG
}

// What the app's scenario format lets each unit type's state hold, by units.dat id, as its
// validator lists it. A state the format doesn't let a unit hold would make the whole scenario
// one the app refuses to save, so such a state is left out of what is captured.

/// The units that carry others: Dropship, Overlord, Shuttle and Bunker.
const TRANSPORTS: [u16; 4] = [11, 42, 69, 125];
const BUNKER: u16 = 125;
/// The units a Bunker takes: Terran infantry, heroes included.
const BUNKER_PASSENGERS: [u16; 10] = [0, 1, 7, 10, 16, 20, 32, 34, 99, 100];
/// The Terran addons.
const ADDONS: [u16; 6] = [107, 108, 115, 117, 118, 120];
/// Carriers and Reavers, heroes included, with the most their hangar holds.
const HANGARS: [(u16, u8); 4] = [(72, 8), (82, 8), (83, 10), (81, 10)];
/// The buildings that lift off.
const LIFTING: [u16; 7] = [106, 111, 113, 114, 116, 122, 130];
const WORKERS: [u16; 3] = [7, 41, 64];
/// The Hatchery, Lair and Hive.
const HATCHERIES: [u16; 3] = [131, 132, 133];
/// The units that stim: Marine, Firebat and their heroes.
const STIMMERS: [u16; 4] = [0, 10, 20, 32];
/// What each unit that morphs or hatches can become.
const MORPHS: [(u16, &[u16]); 7] = [
    // Egg: Zergling, Hydralisk, Ultralisk, Drone, Overlord, Mutalisk, Queen, Defiler, Scourge.
    (36, &[37, 38, 39, 41, 42, 43, 45, 46, 47]),
    // Cocoon: Guardian, Devourer. Lurker Egg: Lurker.
    (59, &[44, 62]),
    (97, &[103]),
    // Hatchery: Lair. Lair: Hive. Creep Colony: Sunken and Spore Colony. Spire: Greater Spire.
    (131, &[132]),
    (132, &[133]),
    (143, &[146, 144]),
    (141, &[137]),
];

/// Whether the format lets a unit of type `id` become `into`.
fn morphs_into(id: UnitId, into: u16) -> bool {
    MORPHS
        .iter()
        .any(|&(from, to)| from == id.0 && to.contains(&into))
}

/// Whether the format lets `transport` hold `loaded` as it does: a transport of the same owner,
/// a Bunker only holding infantry, and no transport or addon loaded.
fn can_hold(transport: Unit, loaded: Unit) -> bool {
    let (holder, held) = (transport.id().0, loaded.id().0);
    TRANSPORTS.contains(&holder)
        && transport.player() == loaded.player()
        && (holder != BUNKER || BUNKER_PASSENGERS.contains(&held))
        && !TRANSPORTS.contains(&held)
        && !ADDONS.contains(&held)
}

/// What `unit` is building, training or researching that isn't finished (see [`UnitState`]):
/// `(frames_left, into, training, research)`.
unsafe fn unfinished(unit: Unit) -> (Option<u16>, Option<u16>, Option<Training>, Option<Research>) {
    unsafe {
        let id = unit.id();
        let raw = *unit;
        if !unit.is_completed() {
            let into = (is_egg(id) || unit.is_morphing_building())
                .then(|| unit.first_queued_unit())
                .flatten()
                .map(|x| x.0);
            return (Some((*raw).remaining_build_time.max(1)), into, None, None);
        }
        if !id.is_building() {
            return (None, None, None, None);
        }
        let training = match id == unit_id::NUCLEAR_SILO {
            true => Unit::from_ptr((*raw).unit_specific2.nuke_silo.nuke)
                .filter(|_| !unit.has_nuke())
                .map(|missile| Training {
                    queue: vec![unit_id::NUCLEAR_MISSILE.0],
                    frames_left: (**missile).remaining_build_time.max(1),
                }),
            false => {
                let queue: Vec<u16> = (0..5)
                    .map_while(|i| unit.nth_queued_unit(i))
                    .map(|x| x.0)
                    .collect();
                queue.first().copied().map(|first| {
                    let frames_left = match unit.currently_building() {
                        Some(child) if child.id().0 == first && !child.is_completed() => {
                            (**child).remaining_build_time
                        }
                        _ => UnitId(first).build_time().min(u32::from(u16::MAX)) as u16,
                    };
                    Training {
                        queue,
                        frames_left: frames_left.max(1),
                    }
                })
            }
        };
        let frames_left = (*raw).unit_specific.building.research_time_remaining.max(1);
        let research = match (unit.tech_in_progress(), unit.upgrade_in_progress()) {
            (Some(tech), _) => Some(Research {
                kind: ResearchKind::Tech,
                id: tech.0 as u8,
                frames_left,
            }),
            (None, Some(upgrade)) => Some(Research {
                kind: ResearchKind::Upgrade,
                id: upgrade.0 as u8,
                frames_left,
            }),
            (None, None) => None,
        };
        (None, None, training, research)
    }
}

/// The state `unit`, saved as itself, is in (see [`UnitState`]), the units it names given by
/// `index_of_address`.
unsafe fn unit_state(
    unit: Unit,
    loaded_in: Option<Unit>,
    attached_to: Option<usize>,
    larvae: &HashMap<usize, u8>,
    builder: Option<usize>,
    owner_of: &impl Fn(u8) -> Option<u8>,
    index_of_address: &impl Fn(usize) -> Option<u32>,
) -> UnitState {
    let id = unit.id();
    unsafe {
        let (frames_left, into, training, research) = unfinished(unit);
        let into = into.filter(|&x| morphs_into(id, x));
        let raw = *unit;
        let players_in = |mask: u8| -> Vec<u8> {
            (0..8u8)
                .filter(|&player| mask & (1 << player) != 0)
                .filter_map(owner_of)
                .collect()
        };
        UnitState {
            burrowed: unit.is_burrowed() && id != unit_id::SPIDER_MINE,
            loaded_in: loaded_in.and_then(|x| index_of_address(*x as usize)),
            attached_to: attached_to.and_then(index_of_address),
            hangar: HANGARS
                .iter()
                .find(|x| x.0 == id.0)
                .and_then(|&(_, capacity)| {
                    Some(unit.fighter_amount())
                        .filter(|&x| x > 0)
                        .map(|x| x.min(u32::from(capacity)) as u8)
                }),
            spider_mines: (id == unit_id::VULTURE || id == unit_id::JIM_RAYNOR_VULTURE)
                .then(|| (**unit).unit_specific.vulture.mines.min(3)),
            has_nuke: id == unit_id::NUCLEAR_SILO && unit.has_nuke(),
            carrying: match () {
                _ if !WORKERS.contains(&id.0) => None,
                _ if unit.is_carrying_minerals() => Some(Carried::Minerals),
                _ if unit.is_carrying_gas() => Some(Carried::Gas),
                _ => None,
            },
            lifted: LIFTING.contains(&id.0)
                && id.flags() & FLYING_BUILDING != 0
                && !unit.is_landed_building(),
            // A Larva follows the unit that made it, which needn't be one of these: an Infested
            // Command Center's Larvae.
            larvae: larvae
                .get(&(*unit as usize))
                .copied()
                .filter(|_| HATCHERIES.contains(&id.0))
                .map(|x| x.min(3)),
            frames_left,
            into,
            builder: builder.and_then(index_of_address),
            training,
            research,
            stim: Some((*raw).stim_timer).filter(|&x| x > 0 && STIMMERS.contains(&id.0)),
            cloaked: CLOAKERS.contains(&id.0)
                && unit.secondary_order().0 == CLOAK_ORDER
                && (*raw).flags & CLOAKED != 0,
            parasited_by: players_in((*raw).parasited_by_players),
            blinded_by: players_in((*raw).is_blind),
            kills: Some((*raw).kills).filter(|&x| x > 0),
            rally: rally(unit, index_of_address),
        }
    }
}

/// One unit to be saved.
struct Entry {
    unit: Unit,
    unit_type: UnitId,
    owner: u8,
    position: (i16, i16),
    /// Whether its order and state are saved: not for a unit saved as something it isn't yet.
    keeps_order: bool,
    /// The transport or Bunker it is loaded in.
    loaded_in: Option<Unit>,
}

/// Captures the game as a scenario. `None` without a game to capture.
pub unsafe fn capture(bw: &BwScr) -> Option<Captured> {
    unsafe {
        let setup = game_thread::setup_info()?;
        let map = match &setup.map {
            MapInfo::Game(info) => ScenarioMap {
                hash: info.hash.clone(),
                name: info.name.clone(),
                width: info.map_data.width,
                height: info.map_data.height,
            },
            MapInfo::Replay(_) => return None,
        };
        capture_as(bw, scenario_players(bw), map)
    }
}

/// Captures a replay at the frame it is on as a scenario played as `side`, a game player id of
/// the replay's: every player of the replay who played, `side` first, as computers controlled by
/// the replay but for `side`, and what each of them has explored. The map is named as the replay
/// has it, its hash left empty for whoever knows which map file the replay was played on.
pub unsafe fn capture_replay(bw: &BwScr, side: u8) -> Option<Captured> {
    unsafe {
        let game = bw.game();
        if game.is_null() || !game_thread::is_replay() {
            return None;
        }
        let game = bw_dat::Game::from_ptr(game);
        let header = bw.replay_header();
        let name = match header.is_null() {
            true => String::new(),
            false => {
                let raw = (*header).game_info.map_name;
                let end = raw.iter().position(|&x| x == 0).unwrap_or(raw.len());
                // Map names can start with a color code, which isn't part of the name.
                String::from_utf8_lossy(&raw[..end])
                    .chars()
                    .filter(|x| !x.is_control())
                    .collect()
            }
        };
        let map = ScenarioMap {
            hash: String::new(),
            name,
            width: game.map_width_tiles(),
            height: game.map_height_tiles(),
        };
        let mut players: Vec<GamePlayer> = (0..8u8)
            .filter(|&id| {
                matches!(
                    (*bw.players().add(usize::from(id))).player_type,
                    bw::PLAYER_TYPE_HUMAN | bw::PLAYER_TYPE_COMPUTER
                )
            })
            .filter_map(|id| {
                let player = &*bw.players().add(usize::from(id));
                Some(GamePlayer {
                    id,
                    local: id == side,
                    race: Race::from_bw(player.race)?,
                    team: player.team,
                })
            })
            .collect();
        players.sort_by_key(|x| !x.local);
        if !players.first().is_some_and(|x| x.local) {
            warn!("Sandbox scenario: player {side} didn't play in the replay");
            return None;
        }
        let mut captured = capture_as(bw, players, map)?;
        for (player, &id) in captured
            .scenario
            .players
            .iter_mut()
            .zip(&captured.player_ids)
        {
            player.ai_off = player.kind == PlayerKind::Computer;
            if player.kind == PlayerKind::Computer {
                player.controlled_by = Some(ControlledBy::Replay);
            }
            player.explored = explored_runs(bw, id);
        }
        captured.scenario.cheats.clear();
        Some(captured)
    }
}

/// Captures the game as a scenario of `players`, on `map`.
unsafe fn capture_as(bw: &BwScr, players: Vec<GamePlayer>, map: ScenarioMap) -> Option<Captured> {
    unsafe {
        let game = bw.game();
        let setup = game_thread::setup_info()?;
        if game.is_null() {
            return None;
        }
        let game = bw_dat::Game::from_ptr(game);
        if players.is_empty() {
            warn!("Sandbox scenario: no players to capture");
            return None;
        }
        let owner_of = |player: u8| players.iter().position(|x| x.id == player).map(|x| x as u8);

        let mut simplified: Vec<(SimplifiedState, u32)> = Vec::new();
        let mut count = |state: Option<SimplifiedState>| {
            let Some(state) = state else {
                return;
            };
            match simplified.iter_mut().find(|x| x.0 == state) {
                Some(entry) => entry.1 += 1,
                None => simplified.push((state, 1)),
            }
        };
        let unit_array = bw.unit_array();
        // Who builds each Terran building under construction, by the building's address: the SCV
        // constructing it, or for an addon the building building it.
        let mut builders: HashMap<usize, usize> = HashMap::new();
        for unit in bw.active_units() {
            let building = match () {
                _ if unit.is_constructing_building() => unit.target(),
                _ if unit.is_building_addon() => unit.currently_building(),
                _ => None,
            };
            if let Some(building) = building.filter(|x| !x.is_completed()) {
                builders.insert(*building as usize, *unit as usize);
            }
        }
        let mut entries: Vec<Entry> = Vec::new();
        let mut resources = Vec::new();
        // The game lists its active units newest first. Saved oldest first, the units of a
        // scenario rebuilt and saved again keep their order, and so the places the game gives
        // them when the saved scenario is rebuilt: what a recorded run's commands name them by.
        let active: Vec<Unit> = bw.active_units().collect();
        for unit in active.into_iter().rev() {
            let id = unit.id();
            // A gas building under construction is its geyser, with what the geyser holds: the
            // geyser is saved even when the building isn't.
            if id.is_resource_container() {
                let position = unit.position();
                resources.push(ScenarioResource {
                    x: position.x.into(),
                    y: position.y.into(),
                    amount: unit.resource_amount(),
                });
            }
            let Some(owner) = owner_of(unit.player()) else {
                continue;
            };
            let position = unit.position();
            let mut entry =
                |unit: Unit, owner: u8, built: bool, loaded_in: Option<Unit>| match saved_as(
                    unit, built,
                ) {
                    Saved::Left(state) => {
                        count(state);
                        false
                    }
                    Saved::As {
                        unit_type,
                        simplified,
                    } => {
                        count(simplified);
                        if has_unsaved_effect(unit) {
                            count(Some(SimplifiedState::SpellEffect));
                        }
                        entries.push(Entry {
                            unit,
                            unit_type,
                            owner,
                            position: (position.x, position.y),
                            keeps_order: unit_type == unit.id(),
                            loaded_in,
                        });
                        true
                    }
                };
            let saved = entry(unit, owner, builders.contains_key(&(*unit as usize)), None);
            if let Some(array) = &unit_array
                && unit.has_loaded_units()
            {
                for loaded in unit.loaded_units(array) {
                    let Some(owner) = owner_of(loaded.player()) else {
                        continue;
                    };
                    // One the format doesn't let this transport hold (a hero Overlord's, or one of
                    // another player's) is saved where it is, out of the transport.
                    let held = saved && can_hold(unit, loaded);
                    if !held {
                        debug!(
                            "Sandbox scenario: unit {:#x} in transport {:#x} saved unloaded",
                            loaded.id().0,
                            id.0
                        );
                    }
                    entry(loaded, owner, false, held.then_some(unit));
                }
            }
        }

        let larvae = larvae_by_hatchery(bw);
        let indexes: HashMap<usize, u32> = entries
            .iter()
            .enumerate()
            .map(|(i, entry)| (*entry.unit as usize, i as u32))
            .collect();
        let index_of = |unit: Option<Unit>| unit.and_then(|x| indexes.get(&(*x as usize)).copied());
        let index_of_address = |address: usize| indexes.get(&address).copied();
        // The building each attached addon is attached to, by the addon's address.
        let attached: HashMap<usize, usize> = entries
            .iter()
            .filter_map(|entry| {
                let addon = entry.unit.addon().or_else(|| {
                    entry
                        .unit
                        .is_building_addon()
                        .then(|| entry.unit.currently_building())?
                })?;
                // The format has an addon of another player's than its building's on its own.
                (addon.player() == entry.unit.player())
                    .then_some((*addon as usize, *entry.unit as usize))
            })
            .collect();
        let units = entries
            .iter()
            .enumerate()
            .map(|(i, entry)| {
                let (order, state) = match entry.keeps_order {
                    true => (
                        match entry.loaded_in {
                            // What a loaded unit was ordered to do is done: it is in.
                            Some(_) => ScenarioOrder::None,
                            None => intent::intent(&unit_orders(entry.unit, &index_of)),
                        },
                        unit_state(
                            entry.unit,
                            entry.loaded_in,
                            attached.get(&(*entry.unit as usize)).copied(),
                            &larvae,
                            builders
                                .get(&(*entry.unit as usize))
                                .copied()
                                .filter(|_| !attached.contains_key(&(*entry.unit as usize)))
                                .filter(|_| entry.unit.id().is_building())
                                .filter(|&builder| {
                                    // An SCV of the building's owner, as the format has it.
                                    Unit::from_ptr(builder as *mut _).is_some_and(|x| {
                                        x.id() == unit_id::SCV && x.player() == entry.unit.player()
                                    })
                                }),
                            &owner_of,
                            &index_of_address,
                        ),
                    ),
                    false => (ScenarioOrder::None, UnitState::default()),
                };
                let unit = entry.unit;
                let raw = *unit;
                ScenarioUnit {
                    index: i as u32,
                    unit_type: entry.unit_type.0,
                    owner: entry.owner,
                    x: entry.position.0.into(),
                    y: entry.position.1.into(),
                    hit_points: points((*raw).flingy.hitpoints),
                    shields: match entry.unit_type.has_shields() {
                        true => points((*raw).shields),
                        false => 0.0,
                    },
                    energy: points(i32::from((*raw).energy)),
                    order,
                    state,
                }
            })
            .collect();

        let scenario_players = players
            .iter()
            .map(|player| ScenarioPlayer {
                kind: match player.local {
                    true => PlayerKind::You,
                    false => PlayerKind::Computer,
                },
                race: player.race,
                ai_off: super::super::computer_ai::is_ai_off(player.id),
                controlled_by: (!player.local).then_some(ControlledBy::HoldStill),
                recording: None,
                rules: None,
                replay_end: None,
                explored: Vec::new(),
                team: player.team,
                minerals: game.minerals(player.id),
                gas: game.gas(player.id),
                upgrades: (0..UPGRADE_COUNT)
                    .filter_map(|id| {
                        let level = game.upgrade_level(player.id, bw_dat::UpgradeId(id));
                        (level > 0).then_some(ScenarioUpgrade {
                            id: id as u8,
                            level,
                        })
                    })
                    .collect(),
                tech: (0..TECH_COUNT)
                    .filter(|&id| game.tech_researched(player.id, bw_dat::TechId(id)))
                    .map(|id| id as u8)
                    .collect(),
            })
            .collect();

        let cheats = super::super::cheat_setting();
        Some(Captured {
            scenario: Scenario {
                format_version: FORMAT_VERSION,
                id: String::new(),
                name: String::new(),
                description: None,
                created_at: String::new(),
                updated_at: String::new(),
                map,
                game_type: setup.game_type,
                game_sub_type: setup
                    .game_sub_type
                    .filter(|_| has_sub_type(setup.game_type)),
                players: scenario_players,
                units,
                resources,
                cheats: overlay_ui::sandbox::Cheat::ALL
                    .into_iter()
                    .filter(|&cheat| match super::super::cheat_flag(cheat) {
                        Some(bit) => cheats.flags & bit != 0,
                        None => cheats.reveal_map,
                    })
                    .map(|cheat| super::super::conditions::cheat_name(cheat).to_string())
                    .collect(),
                camera: camera(bw),
                creep: creep_runs(bw),
                seed: bw.rng_seed(),
                vary_luck: false,
                vision: Default::default(),
                areas: Vec::new(),
                goals: Default::default(),
                levels: None,
                reference: None,
                moments: Vec::new(),
                from_replay: None,
            },
            simplified,
            indexes,
            player_ids: players.iter().map(|x| x.id).collect(),
        })
    }
}

/// How many Larvae each Hatchery, Lair and Hive has, by its address: the living Larvae whose
/// related unit it is, which the game counts to know whether to spawn another.
pub(super) unsafe fn larvae_by_hatchery(bw: &BwScr) -> HashMap<usize, u8> {
    unsafe {
        let mut counts: HashMap<usize, u8> = HashMap::new();
        for larva in bw.active_units() {
            if larva.id() != unit_id::LARVA || is_dying_or_erased(larva) {
                continue;
            }
            let Some(hatchery) = Unit::from_ptr((**larva).related) else {
                continue;
            };
            let count = counts.entry(*hatchery as usize).or_default();
            *count = count.saturating_add(1);
        }
        counts
    }
}

/// The tile flag of a tile creep covers.
const CREEP_TILE: u32 = 0x0040_0000;

/// The tiles creep covers, as runs along the map's rows.
unsafe fn creep_runs(bw: &BwScr) -> Vec<CreepRun> {
    unsafe { tile_runs(bw, |flags| flags & CREEP_TILE != 0) }
}

/// The tiles whose flags `is_in` takes, as runs along the map's rows.
unsafe fn tile_runs(bw: &BwScr, is_in: impl Fn(u32) -> bool) -> Vec<CreepRun> {
    unsafe {
        let game = bw_dat::Game::from_ptr(bw.game());
        let Some(flags) = bw.map_tile_flags_slice(game) else {
            return Vec::new();
        };
        let width = usize::from(game.map_width_tiles());
        let mut runs = Vec::new();
        for (y, row) in flags.chunks_exact(width).enumerate() {
            let mut x = 0;
            while x < width {
                if !is_in(row[x]) {
                    x += 1;
                    continue;
                }
                let start = x;
                while x < width && is_in(row[x]) {
                    x += 1;
                }
                runs.push(CreepRun(y as u16, start as u16, (x - start) as u16));
            }
        }
        runs
    }
}

/// The tile flag bit of a tile the player of id 0 hasn't explored; the bit of player `n` is this
/// one shifted left by `n`.
const UNEXPLORED_TILE: u32 = 0x100;

/// The tiles player `player` has explored, as runs along the map's rows.
unsafe fn explored_runs(bw: &BwScr, player: u8) -> Vec<CreepRun> {
    unsafe { tile_runs(bw, |flags| flags & (UNEXPLORED_TILE << player) == 0) }
}

/// Whether a game type takes a sub type: the number of teams, or of players a team has.
fn has_sub_type(game_type: GameType) -> bool {
    matches!(
        game_type,
        GameType::TopVBottom | GameType::TeamMelee | GameType::TeamFfa
    )
}

/// The orders of `unit`, the units they target named by their scenario index.
pub(super) unsafe fn unit_orders(
    unit: Unit,
    index_of: &impl Fn(Option<Unit>) -> Option<u32>,
) -> UnitOrders {
    unsafe {
        let state = orders::order_state(unit);
        let step = |target: &orders::OrderTarget| OrderStep {
            order: target.order,
            position: target.position,
            target: index_of(target.unit),
        };
        let position = unit.position();
        UnitOrders {
            current: step(&state.current),
            queued: state.queued.iter().map(step).collect(),
            position: (position.x, position.y),
            harvest_target: harvest_target(unit),
        }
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
        match target {
            Some(target) => {
                let position = target.position();
                Some((position.x, position.y))
            }
            None => {
                let position = worker.harvest_target_pos;
                (position.x != 0 || position.y != 0).then_some((position.x, position.y))
            }
        }
    }
}

/// One player of the game, as a scenario saves them.
struct GamePlayer {
    id: u8,
    local: bool,
    race: Race,
    team: u8,
}

/// The game's players in the order a scenario saves them: those of the setup's slots in its order,
/// the local player moved first, each with the team the setup gave their slot. A game whose slots
/// were never matched with its players (its starting units were made without the sandbox) saves
/// the local player, then the computers by player id.
unsafe fn scenario_players(bw: &BwScr) -> Vec<GamePlayer> {
    unsafe {
        let Ok(local) = u8::try_from(bw.local_player_id.resolve()) else {
            return Vec::new();
        };
        let slots = game_thread::setup_info().map_or(&[][..], |x| &x.slots[..]);
        let player_ids = super::SLOT_PLAYERS.lock().clone();
        let race = |id: u8| Race::from_bw((*bw.players().add(usize::from(id))).race);
        let mut players: Vec<GamePlayer> = if !player_ids.is_empty() {
            player_ids
                .iter()
                .enumerate()
                .filter_map(|(slot, &id)| {
                    let id = id?;
                    Some(GamePlayer {
                        id,
                        local: id == local,
                        race: race(id)?,
                        team: slots.get(slot).map_or(0, |x| x.team_id),
                    })
                })
                .collect()
        } else {
            (0..8u8)
                .filter(|&id| {
                    let player_type = (*bw.players().add(usize::from(id))).player_type;
                    id == local
                        || matches!(
                            player_type,
                            bw::PLAYER_TYPE_COMPUTER | bw::PLAYER_TYPE_LOBBY_COMPUTER
                        )
                        || super::super::computer_ai::is_ai_off(id)
                })
                .filter_map(|id| {
                    Some(GamePlayer {
                        id,
                        local: id == local,
                        race: race(id)?,
                        team: 0,
                    })
                })
                .collect()
        };
        players.sort_by_key(|x| !x.local);
        if !players.first().is_some_and(|x| x.local) {
            warn!(
                "Sandbox scenario: the local player {local} is none of the players {player_ids:?}"
            );
            return Vec::new();
        }
        players
    }
}

/// The top-left corner of the local player's view, in map pixels. A map smaller than the view has
/// it left or above the map's edge, which is kept as the edge: a scenario's points are on the map.
unsafe fn camera(bw: &BwScr) -> Point {
    unsafe {
        let (width, height) = super::super::authoring::map_pixels(bw);
        Point {
            x: (bw.screen_x.resolve() as i32).clamp(0, width),
            y: (bw.screen_y.resolve() as i32).clamp(0, height),
        }
    }
}
