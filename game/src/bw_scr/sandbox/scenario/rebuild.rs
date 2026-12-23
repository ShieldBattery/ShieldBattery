//! Rebuilding a scenario in a game started from it, at its first logic step: the players'
//! resources, upgrades and tech first, so that the units made next have their upgrades from the
//! start; the resources the map's mineral fields and geysers hold, taking off those mined out; the
//! creep; the units, with their hit points, shields and energy; and once every unit exists, their
//! orders, which can name each other. The view is moved where it was, or in a game to play the
//! scenario, onto the person's units and the first coaching moment's marks where it leaves them out.
//!
//! A unit saved in a state (see [`crate::sandbox_scenario::UnitState`]) is made plain, and brought
//! to its state by the settle (see [`super::settle`]), which gives every unit its order once it is
//! done. A lifted building is made last, landed on the free ground nearest where it flies, and
//! lifts off and flies there; an attached addon isn't made, its building builds it, and it starts
//! its research once complete; a Terran building no SCV builds, or a Protoss one warping in, isn't
//! made either: an SCV or a Probe made for it alone builds it, and is erased once it has; a loaded
//! unit is made beside its transport. A Hatchery, Lair or Hive
//! spawns its Larvae in the settle. A unit the settle doesn't walk elsewhere is made at rest where
//! it was saved, not moved off ground its box doesn't fit or other units it overlaps. A unit's
//! kills, who parasited or blinded it and a building's rally point are set as it is made, as fields
//! of the unit's that the game reads as they are.
//!
//! The units are made and ordered with the synced RNG on, the way the sandbox's other powers make
//! and order units between the logic steps.

use std::collections::HashMap;

use bw_dat::{Unit, UnitId, unit as unit_id};

use super::super::SyncedRngEnabled;
use super::super::camera;
use super::super::orders::{self, UnitOrder};
use super::capture::FLYING_BUILDING;
use super::settle::{self, Nuke, Wanted, WantedGoal};
use crate::bw::{self, Bw};
use crate::bw_scr::BwScr;
use crate::sandbox_scenario::{
    MomentMark, PlayerKind, ResearchKind, Scenario, ScenarioOrder, ScenarioUnit, raw_points,
};

const PATROL: u8 = 0x98;
/// The unit flag that has the unit's movement check that it stands where it fits at its next step.
const UNIT_COLLISION_CHECK: u32 = 0x0004_0000;

/// Rebuilds `scenario`, its players being the game player ids `slot_players` has for the setup's
/// slots in the same order. Returns the unit made for each of the scenario's units, by its index,
/// and whether a settle is due, which gives the units their orders once it is done.
pub unsafe fn rebuild(
    bw: &BwScr,
    scenario: &'static Scenario,
    slot_players: &[Option<u8>],
) -> (HashMap<u32, Unit>, bool) {
    unsafe {
        let game = bw_dat::Game::from_ptr(bw.game());
        let player_of = |owner: u8| slot_players.get(usize::from(owner)).copied().flatten();
        for (i, player) in scenario.players.iter().enumerate() {
            let Some(id) = player_of(i as u8) else {
                warn!("Sandbox scenario: player {i} of the scenario has no player in the game");
                continue;
            };
            game.set_minerals(id, player.minerals);
            game.set_gas(id, player.gas);
            for upgrade in &player.upgrades {
                game.set_upgrade_level(id, bw_dat::UpgradeId(upgrade.id.into()), upgrade.level);
            }
            for &tech in &player.tech {
                game.set_tech_level(id, bw_dat::TechId(tech.into()), 1);
            }
        }

        let Some(creation) = &bw.sandbox.unit_creation else {
            warn!("Sandbox scenario: unit creation unavailable; nothing rebuilt");
            return (HashMap::new(), false);
        };
        let rng = SyncedRngEnabled::new(&bw.enable_rng);
        let mined_out = remove_mined_out(bw, scenario);
        let creep_laid = creation.place_creep(bw, &scenario.creep);
        mark_explored(bw, scenario, &player_of);
        if !creep_laid && !scenario.creep.is_empty() {
            warn!("Sandbox scenario: the creep function is unavailable; no creep laid");
        }
        let mut made: HashMap<u32, Unit> = HashMap::new();
        let mut not_made = Vec::new();
        // An addon attached to a building made is built by it, and a Terran building under
        // construction by its SCV, so the units that build are made first. A lifted building is
        // made last, on ground the others leave free.
        let (first, then): (Vec<&ScenarioUnit>, Vec<&ScenarioUnit>) = scenario
            .units
            .iter()
            .partition(|x| x.state.attached_to.is_none() && x.state.builder.is_none());
        let (lifted, first): (Vec<&ScenarioUnit>, Vec<&ScenarioUnit>) =
            first.into_iter().partition(|x| x.state.lifted);
        let mut built_by_building = Vec::new();
        let mut built_by_scv = Vec::new();
        let mut built_by_stand_in = Vec::new();
        for unit in first.into_iter().chain(then).chain(lifted) {
            let Some(player) = player_of(unit.owner) else {
                not_made.push(unit.index);
                continue;
            };
            if let Some(building) = unit.state.attached_to.and_then(|x| made.get(&x)) {
                built_by_building.push((unit, *building));
                continue;
            }
            if let Some(scv) = unit.state.builder.and_then(|x| made.get(&x))
                && unit.state.frames_left.is_some()
            {
                built_by_scv.push((unit, *scv));
                continue;
            }
            if let Some(worker) = stand_in_builder(unit) {
                // Beside the building's place, below it, out of its way, where the builder can walk
                // from there to the place; on the place otherwise, which a builder may stand on:
                // ground beside it can be over a cliff from it, and the game would tell the
                // player the builder couldn't reach it.
                let below = i32::from(UnitId(unit.unit_type).placement().height) / 2 + 16;
                let y = match walkable_between(bw, (unit.x, unit.y + below), (unit.x, unit.y)) {
                    true => unit.y + below,
                    false => unit.y,
                };
                match creation.create(bw, worker, unit.x, y, player) {
                    Some(created) => built_by_stand_in.push((unit, created)),
                    None => not_made.push(unit.index),
                }
                continue;
            }
            let unit_type = made_as(unit);
            let (x, y) = match unit.state.lifted {
                true => landing_place(bw, unit_type, (unit.x, unit.y)),
                false => (unit.x, unit.y),
            };
            let Some(created) = creation.create(bw, unit_type, x, y, player) else {
                not_made.push(unit.index);
                continue;
            };
            set_points(created, unit);
            set_cast_on(created, unit, slot_players);
            made.insert(unit.index, created);
        }
        for unit in &scenario.units {
            if let (Some(rally), Some(&created)) = (unit.state.rally, made.get(&unit.index))
                && super::capture::RALLYING.contains(&created.id().0)
            {
                let target = rally.unit.and_then(|x| made.get(&x));
                (**created).rally_pylon.rally = bw::UnitRally {
                    pos: bw::Point {
                        x: clamp_i16(rally.x),
                        y: clamp_i16(rally.y),
                    },
                    unit: target.map_or(std::ptr::null_mut(), |x| **x),
                };
            }
        }
        // The game marks a ground unit it shows, and each ground unit it overlaps, to have its
        // place checked at its next movement step; one whose box doesn't fit the ground there, or
        // that overlaps another, then walks off to a free place, as a unit the game itself places
        // never needs to. A unit is saved where it stood at rest, so every unit made is left
        // unmarked once all are made, to stay there. A unit the settle walks elsewhere is left
        // marked, as a path from a place the unit doesn't fit can fail to be found, leaving it
        // unable to move: a passenger, made beside its transport only to board it, a worker that
        // gathers what it carries, and an SCV that builds.
        let builders: Vec<u32> = scenario
            .units
            .iter()
            .filter_map(|x| x.state.builder)
            .collect();
        for unit in &scenario.units {
            let walks = unit.state.loaded_in.is_some()
                || unit.state.carrying.is_some()
                || builders.contains(&unit.index);
            if let Some(&created) = made.get(&unit.index)
                && !walks
            {
                (**created).flags &= !UNIT_COLLISION_CHECK;
            }
        }
        let amounts_set = set_resource_amounts(bw, scenario);
        drop(rng);

        let mut wanted = Vec::new();
        for unit in &scenario.units {
            let Some(&created) = made.get(&unit.index) else {
                continue;
            };
            let state = &unit.state;
            let (x, y) = (clamp_i16(unit.x), clamp_i16(unit.y));
            let mut want = |goal| {
                wanted.push(Wanted {
                    index: unit.index,
                    unit: created,
                    goal,
                })
            };
            if state.burrowed {
                want(WantedGoal::Burrow);
            }
            if let Some(transport) = state.loaded_in.and_then(|x| made.get(&x)) {
                want(WantedGoal::Load {
                    transport: *transport,
                });
            }
            if state.lifted && created.id().flags() & FLYING_BUILDING != 0 {
                want(WantedGoal::Lift { x, y });
            }
            if let Some(count) = state.hangar.filter(|&x| x > 0) {
                want(WantedGoal::Hangar { count });
            }
            if let Some(kind) = state.carrying
                && created.id().is_worker()
            {
                want(WantedGoal::Carry { kind, x, y });
            }
            if is_hatchery(created.id()) {
                want(WantedGoal::Larvae {
                    count: state.larvae.unwrap_or(0),
                });
            }
            let unit_type = UnitId(unit.unit_type);
            match (state.frames_left, state.into) {
                (Some(frames_left), Some(into)) => want(WantedGoal::Morph {
                    into: UnitId(into),
                    frames_left,
                }),
                (Some(frames_left), None)
                    if created.id() == unit_id::DRONE && unit_type != unit_id::DRONE =>
                {
                    want(WantedGoal::Construct {
                        unit_type,
                        x,
                        y,
                        frames_left,
                        stand_in: false,
                    })
                }
                _ => (),
            }
            if let Some(training) = &state.training
                && created.id() != unit_id::NUCLEAR_SILO
            {
                let mut queue = [UnitId(0xe4); 5];
                for (slot, &unit_type) in queue.iter_mut().zip(&training.queue) {
                    *slot = UnitId(unit_type);
                }
                want(WantedGoal::Train {
                    queue,
                    count: training.queue.len().min(5) as u8,
                    frames_left: training.frames_left,
                });
            }
            if let Some(timer) = state.stim {
                want(WantedGoal::Stim { timer });
            }
            if state.cloaked {
                want(WantedGoal::Cloak);
            }
            if let Some(research) = state.research {
                want(WantedGoal::Research {
                    upgrade: research.kind == ResearchKind::Upgrade,
                    id: research.id,
                    frames_left: research.frames_left,
                });
            }
        }
        for (addon, building) in built_by_building {
            let state = &addon.state;
            let nuke = match &state.training {
                Some(training) if training.queue.first() == Some(&unit_id::NUCLEAR_MISSILE.0) => {
                    Nuke::Building(training.frames_left)
                }
                _ if state.has_nuke => Nuke::Ready,
                _ => Nuke::None,
            };
            wanted.push(Wanted {
                index: addon.index,
                unit: building,
                goal: WantedGoal::Addon {
                    addon: UnitId(addon.unit_type),
                    frames_left: state.frames_left,
                    nuke,
                },
            });
        }
        let by_scv = built_by_scv.into_iter().map(|x| (x, false));
        let by_stand_in = built_by_stand_in.into_iter().map(|x| (x, true));
        for ((building, builder), stand_in) in by_scv.chain(by_stand_in) {
            wanted.push(Wanted {
                index: building.index,
                unit: builder,
                goal: WantedGoal::Construct {
                    unit_type: UnitId(building.unit_type),
                    x: clamp_i16(building.x),
                    y: clamp_i16(building.y),
                    frames_left: building.state.frames_left.unwrap_or(1),
                    stand_in,
                },
            });
        }
        let settling = settle::begin(bw, scenario, slot_players, &made, wanted);
        let (ordered, not_ordered) = match settling {
            true => (0, Vec::new()),
            false => give_orders(bw, scenario, &made),
        };

        let width = bw.game_screen_width_bwpx.resolve() as i32;
        let height = bw.game_screen_height_bwpx.resolve() as i32;
        let (x, y) = opening_view(scenario, (width, height));
        bw.center_screen(&bw::Point {
            x: x.clamp(0, i32::from(i16::MAX)) as i16,
            y: y.clamp(0, i32::from(i16::MAX)) as i16,
        });

        info!(
            "Sandbox scenario: rebuilt {} \"{}\": players {slot_players:?}, {} of {} units made \
             (not made: {not_made:?}), {ordered} ordered (not ordered: {not_ordered:?}), {} \
             resource amounts set, {mined_out} mined-out resources taken off, {} creep runs laid, \
             view at {:?}, settling {settling}",
            scenario.id,
            scenario.name,
            made.len(),
            scenario.units.len(),
            amounts_set,
            if creep_laid { scenario.creep.len() } else { 0 },
            (bw.screen_x.resolve(), bw.screen_y.resolve()),
        );
        (made, settling)
    }
}

/// Puts back what a settle changed beyond the states it brought the units to: the players'
/// resources, the amounts the map's resources hold and every unit's hit points, shields and
/// energy. Then gives every unit its saved order, and keeps `made` as the units the scenario's are.
pub(super) unsafe fn after_settle(
    bw: &BwScr,
    scenario: &Scenario,
    slot_players: &[Option<u8>],
    made: &HashMap<u32, Unit>,
) {
    unsafe {
        let game = bw_dat::Game::from_ptr(bw.game());
        for (i, player) in scenario.players.iter().enumerate() {
            if let Some(Some(id)) = slot_players.get(i) {
                game.set_minerals(*id, player.minerals);
                game.set_gas(*id, player.gas);
            }
        }
        set_resource_amounts(bw, scenario);
        for unit in &scenario.units {
            if let Some(&created) = made.get(&unit.index) {
                set_points(created, unit);
            }
        }
        let (ordered, not_ordered) = give_orders(bw, scenario, made);
        super::set_rebuilt_units(bw, made);
        info!(
            "Sandbox scenario: after settling, {} units, {ordered} ordered (not ordered: \
             {not_ordered:?})",
            made.len(),
        );
    }
}

/// Sets the hit points, shields and energy of `created`, made for `unit`, and a Vulture's Spider
/// Mines.
/// Marks `made`, the unit made for the scenario's `unit`, with who Parasited and Optical Flared
/// it: what those spells leave is the mask of their casters, which vision reads from the unit at
/// each refresh. `slot_players` gives the game player each scenario player is.
pub(super) unsafe fn set_cast_on(made: Unit, unit: &ScenarioUnit, slot_players: &[Option<u8>]) {
    let mask = |players: &[u8]| {
        players
            .iter()
            .filter_map(|&x| slot_players.get(usize::from(x)).copied().flatten())
            .fold(0u8, |mask, x| mask | (1 << x))
    };
    unsafe {
        (**made).parasited_by_players = mask(&unit.state.parasited_by);
        (**made).is_blind = mask(&unit.state.blinded_by);
    }
}

unsafe fn set_points(created: Unit, unit: &ScenarioUnit) {
    unsafe {
        let unit_type = created.id();
        let raw = *created;
        let max_hit_points = unit_type.hitpoints().max(1);
        (*raw).flingy.hitpoints = raw_points(unit.hit_points).clamp(1, max_hit_points);
        if unit_type.has_shields() {
            (*raw).shields = raw_points(unit.shields).min(unit_type.shields());
        }
        (*raw).energy = raw_points(unit.energy).min(i32::from(u16::MAX)) as u16;
        (*raw).kills = unit.state.kills.unwrap_or(0);
        if let Some(mines) = unit.state.spider_mines
            && (unit_type == bw_dat::unit::VULTURE || unit_type == bw_dat::unit::JIM_RAYNOR_VULTURE)
        {
            (*raw).unit_specific.vulture.mines = mines.min(3);
        }
    }
}

/// Gives each unit `made` its saved order. Returns how many were ordered, and the indexes of those
/// that had one but weren't.
unsafe fn give_orders(
    bw: &BwScr,
    scenario: &Scenario,
    made: &HashMap<u32, Unit>,
) -> (u32, Vec<u32>) {
    unsafe {
        let mut ordered = 0;
        let mut not_ordered = Vec::new();
        for unit in &scenario.units {
            let Some(&created) = made.get(&unit.index) else {
                continue;
            };
            let Some(order) = unit_order(bw, unit.order, made) else {
                if unit.order != ScenarioOrder::None {
                    not_ordered.push(unit.index);
                }
                continue;
            };
            match orders::order_unit(bw, created, order) {
                Ok(()) => {
                    ordered += 1;
                    if let ScenarioOrder::Patrol {
                        return_x, return_y, ..
                    } = unit.order
                        && (return_x, return_y) != (unit.x, unit.y)
                    {
                        queue_patrol_return(bw, created, unit.index, (return_x, return_y));
                    }
                }
                Err(e) => {
                    debug!("Sandbox scenario: unit {} not ordered: {e:?}", unit.index);
                    not_ordered.push(unit.index);
                }
            }
        }
        (ordered, not_ordered)
    }
}

/// The order a unit saved with `order` is given, its targets found among the units `made`.
unsafe fn unit_order(
    bw: &BwScr,
    order: ScenarioOrder,
    made: &HashMap<u32, Unit>,
) -> Option<UnitOrder> {
    let point = |x: i32, y: i32| (clamp_i16(x), clamp_i16(y));
    Some(match order {
        ScenarioOrder::None => return None,
        ScenarioOrder::Move { x, y } => {
            let (x, y) = point(x, y);
            UnitOrder::Move { x, y }
        }
        ScenarioOrder::AttackMove { x, y } => {
            let (x, y) = point(x, y);
            UnitOrder::AttackMove { x, y }
        }
        ScenarioOrder::Patrol { x, y, .. } => {
            let (x, y) = point(x, y);
            UnitOrder::Patrol { x, y }
        }
        ScenarioOrder::Hold => UnitOrder::HoldPosition,
        ScenarioOrder::AttackUnit { target } => UnitOrder::Attack(*made.get(&target)?),
        ScenarioOrder::Gather { x, y } => UnitOrder::Gather(unsafe { resource_at(bw, x, y)? }),
    })
}

pub(super) fn clamp_i16(value: i32) -> i16 {
    value.clamp(0, i32::from(i16::MAX)) as i16
}

/// The mineral field or gas building standing at `(x, y)`, a player's gas building before the
/// geyser it stands on.
unsafe fn resource_at(bw: &BwScr, x: i32, y: i32) -> Option<Unit> {
    unsafe {
        let mut found: Option<Unit> = None;
        for unit in bw.active_units() {
            let position = unit.position();
            if !unit.id().is_resource_container()
                || i32::from(position.x) != x
                || i32::from(position.y) != y
            {
                continue;
            }
            if found.is_none_or(|x| x.player() >= 8) {
                found = Some(unit);
            }
        }
        found
    }
}

/// Queues the way back of a patrol just ordered to `(x, y)`, for the scenario's unit `index`. The
/// game's patrol order queues its way back as it first runs, when nothing queued after it is a
/// patrol: a patrol back to where the unit stands then. For a unit rebuilt partway along its patrol
/// that is partway, so the way back is queued here first, the way that first run queues it, and the
/// order goes on along its leg with it queued. A patrol whose way back is where the unit stands is
/// left for the order to queue.
///
/// The game queues a patrol only after an order it can be queued after, which it tells by the
/// unit's current order: a patrol isn't one, so the unit is taken for moving while it queues it.
unsafe fn queue_patrol_return(bw: &BwScr, unit: Unit, index: u32, (x, y): (i32, i32)) {
    unsafe {
        if unit.order().0 != PATROL {
            return;
        }
        let point = (clamp_i16(x), clamp_i16(y));
        (**unit).order = bw_dat::order::MOVE.0;
        let queued = orders::queue_patrol(bw, unit, point);
        (**unit).order = PATROL;
        // The command moves a point onto ground the unit can walk to; the way back is where it was.
        if queued.is_err() || !set_patrol_return(unit, point) {
            warn!(
                "Sandbox scenario: unit {index}'s way back to {point:?} wasn't queued: {queued:?}"
            );
        }
    }
}

/// Points the first patrol queued after `unit`'s current order at `(x, y)`. Returns whether it
/// has one.
unsafe fn set_patrol_return(unit: Unit, (x, y): (i16, i16)) -> bool {
    unsafe {
        let mut next = (**unit).order_queue_begin;
        while !next.is_null() {
            if (*next).order_id == PATROL {
                (*next).target.pos = bw::Point { x, y };
                return true;
            }
            next = (*next).next;
        }
        false
    }
}

/// Sets how much each mineral field, geyser and gas building the scenario lists holds, returning
/// how many it set.
unsafe fn set_resource_amounts(bw: &BwScr, scenario: &Scenario) -> u32 {
    unsafe {
        let amounts: HashMap<(i32, i32), u16> = scenario
            .resources
            .iter()
            .map(|x| ((x.x, x.y), x.amount))
            .collect();
        let mut set = 0;
        for unit in bw.active_units() {
            if !unit.id().is_resource_container() {
                continue;
            }
            let position = unit.position();
            if let Some(&amount) = amounts.get(&(position.x.into(), position.y.into())) {
                (**unit).unit_specific2.resource.amount = amount;
                set += 1;
            }
        }
        set
    }
}

/// Takes off the map's mineral fields the scenario has none of: they were mined out. Geysers are
/// never mined out, and a scenario with no resources listed at all is taken as not saying.
/// Returns how many it took off.
unsafe fn remove_mined_out(bw: &BwScr, scenario: &Scenario) -> u32 {
    if scenario.resources.is_empty() {
        return 0;
    }
    let Some(kill_unit) = bw.sandbox.kill_unit else {
        return 0;
    };
    unsafe {
        let mined_out: Vec<Unit> = bw
            .active_units()
            .filter(|unit| {
                let position = unit.position();
                is_mineral_field(unit.id())
                    && !scenario
                        .resources
                        .iter()
                        .any(|x| x.x == i32::from(position.x) && x.y == i32::from(position.y))
            })
            .collect();
        for &unit in &mined_out {
            kill_unit.call1(*unit);
        }
        mined_out.len() as u32
    }
}

/// The type of the unit made for `unit`: what an egg, a cocoon or a Lurker egg was before it, and a
/// Drone for a Zerg building under construction, which the settle brings to what it is saved as.
fn made_as(unit: &ScenarioUnit) -> UnitId {
    let unit_type = UnitId(unit.unit_type);
    match unit_type {
        unit_id::EGG => unit_id::LARVA,
        unit_id::COCOON => unit_id::MUTALISK,
        unit_id::LURKER_EGG => unit_id::HYDRALISK,
        _ if unit.state.frames_left.is_some()
            && unit.state.into.is_none()
            && unit_type.is_building()
            && unit_type.primary_race() == Some(bw_dat::Race::Zerg) =>
        {
            unit_id::DRONE
        }
        _ => unit_type,
    }
}

/// The worker made to build `unit` where the scenario has none building it, the settle erasing it
/// once the building is started: an SCV for a Terran building under construction that no SCV of
/// the scenario's builds, a Probe for a Protoss building warping in.
fn stand_in_builder(unit: &ScenarioUnit) -> Option<UnitId> {
    let unit_type = UnitId(unit.unit_type);
    let state = &unit.state;
    if state.frames_left.is_none()
        || state.into.is_some()
        || state.attached_to.is_some()
        || state.builder.is_some()
        || !unit_type.is_building()
        || unit_type.is_addon()
    {
        return None;
    }
    match unit_type.primary_race() {
        Some(bw_dat::Race::Terran) => Some(unit_id::SCV),
        Some(bw_dat::Race::Protoss) => Some(unit_id::PROBE),
        _ => None,
    }
}

/// Whether a unit on the ground at `from` can walk to `to`: both are on the map, on walkable ground
/// that connects them.
unsafe fn walkable_between(bw: &BwScr, from: (i32, i32), to: (i32, i32)) -> bool {
    unsafe {
        let pathing = bw.pathing();
        if pathing.is_null() {
            return false;
        }
        let pathing = bw_dat::Pathing::from_ptr(pathing);
        let game = bw_dat::Game::from_ptr(bw.game());
        let width = i32::from(game.map_width_tiles()) * 32;
        let height = i32::from(game.map_height_tiles()) * 32;
        let group = |(x, y): (i32, i32)| {
            if x < 0 || y < 0 || x >= width || y >= height {
                return None;
            }
            let point = bw::Point {
                x: x as i16,
                y: y as i16,
            };
            let region = pathing.region_for_point(&point)?;
            // The walkability of the regions no unit walks.
            const UNWALKABLE: u16 = 0x1ffd;
            ((**region).walkability != UNWALKABLE).then(|| (**region).group)
        };
        matches!((group(from), group(to)), (Some(a), Some(b)) if a == b)
    }
}

/// Whether a unit of `id` spawns Larvae: a Hatchery, Lair or Hive.
pub(super) fn is_hatchery(id: UnitId) -> bool {
    matches!(id, unit_id::HATCHERY | unit_id::LAIR | unit_id::HIVE)
}

pub(super) fn is_mineral_field(id: UnitId) -> bool {
    use bw_dat::unit::{MINERAL_FIELD_1, MINERAL_FIELD_2, MINERAL_FIELD_3};
    id == MINERAL_FIELD_1 || id == MINERAL_FIELD_2 || id == MINERAL_FIELD_3
}

/// The tile flag bit of a tile the player of id 0 hasn't explored; the bit of player `n` is this
/// one shifted left by `n`.
const UNEXPLORED_TILE: u32 = 0x100;

/// Marks the tiles each of the scenario's players had explored as explored by them.
unsafe fn mark_explored(bw: &BwScr, scenario: &Scenario, player_of: &impl Fn(u8) -> Option<u8>) {
    unsafe {
        let game = bw_dat::Game::from_ptr(bw.game());
        let (width, height) = (game.map_width_tiles(), game.map_height_tiles());
        let Some(flags) = bw.map_tile_flags_mut(game) else {
            return;
        };
        for (i, player) in scenario.players.iter().enumerate() {
            let Some(id) = player_of(i as u8).filter(|_| !player.explored.is_empty()) else {
                continue;
            };
            for run in &player.explored {
                let Some((x, y, length)) = super::super::creep_run_on_map(run, (width, height))
                else {
                    continue;
                };
                let start = usize::from(y) * usize::from(width) + usize::from(x);
                for tile in flags.iter_mut().skip(start).take(usize::from(length)) {
                    *tile &= !(UNEXPLORED_TILE << id);
                }
            }
        }
    }
}

/// The tile flags of ground a building can't land on: another building's, unbuildable, and creep.
const NO_LANDING_TILE: u32 = 0x0800_0000 | 0x0080_0000 | 0x0040_0000;
/// How far, in tiles, from where a lifted building flies the ground it is made on is looked for.
const LANDING_SEARCH_TILES: i32 = 12;

/// Where a lifted building of `unit_type` flying at `position` is made, landed, to lift off and
/// fly there: the place on the tile grid nearest it whose tiles are on the map and can be landed
/// on, and that no unit on the ground stands on, as the game lets a building land only there. Made
/// anywhere else, it would stand on another building or on units. Where it flies if no such place
/// is near.
unsafe fn landing_place(bw: &BwScr, unit_type: UnitId, position: (i32, i32)) -> (i32, i32) {
    unsafe {
        let (x, y) = on_tile_grid(unit_type, position);
        let game = bw_dat::Game::from_ptr(bw.game());
        let Some(flags) = bw.map_tile_flags_slice(game) else {
            return (x, y);
        };
        let map_width = i32::from(game.map_width_tiles());
        let map_height = i32::from(game.map_height_tiles());
        let placement = unit_type.placement();
        let (width, height) = (i32::from(placement.width), i32::from(placement.height));
        let ground_units: Vec<bw::Rect> = bw
            .active_units()
            .filter(|x| !x.is_air() && !(x.id().is_building() && !x.is_landed_building()))
            .map(|x| x.collision_rect())
            .collect();
        let free = |(x, y): (i32, i32)| {
            let (left, top) = (x - width / 2, y - height / 2);
            let (right, bottom) = (left + width, top + height);
            if left < 0 || top < 0 || right > map_width * 32 || bottom > map_height * 32 {
                return false;
            }
            let tiles_free = (top / 32..bottom / 32).all(|tile_y| {
                (left / 32..right / 32).all(|tile_x| {
                    flags[(tile_y * map_width + tile_x) as usize] & NO_LANDING_TILE == 0
                })
            });
            tiles_free
                && !ground_units.iter().any(|rect| {
                    i32::from(rect.left) < right
                        && i32::from(rect.right) > left
                        && i32::from(rect.top) < bottom
                        && i32::from(rect.bottom) > top
                })
        };
        let reach = -LANDING_SEARCH_TILES..=LANDING_SEARCH_TILES;
        let mut offsets: Vec<(i32, i32)> = reach
            .clone()
            .flat_map(|dy| reach.clone().map(move |dx| (dx, dy)))
            .collect();
        offsets.sort_by_key(|&(dx, dy)| (dx * dx + dy * dy, dy, dx));
        offsets
            .into_iter()
            .map(|(dx, dy)| (x + dx * 32, y + dy * 32))
            .find(|&place| free(place))
            .unwrap_or((x, y))
    }
}

/// Where a building of `unit_type` standing at `position` lands: its box's top-left corner on a
/// tile corner, the way the game places one.
fn on_tile_grid(unit_type: UnitId, (x, y): (i32, i32)) -> (i32, i32) {
    let placement = unit_type.placement();
    let snap = |center: i32, size: u16| {
        let half = i32::from(size) / 2;
        let left = (center - half + 16).div_euclid(32) * 32;
        left + half
    };
    (snap(x, placement.width), snap(y, placement.height))
}

/// Where the view opens centered on a scenario's game, for a view `screen` map pixels big: where it
/// was saved, unless the game plays the scenario and that view leaves out what the person needs
/// first (see [`play_center`]). The author's view is kept as it was in a game to edit, which
/// saves it again.
fn opening_view(scenario: &Scenario, screen: (i32, i32)) -> (i32, i32) {
    let camera = scenario.camera;
    let saved = (camera.x + screen.0 / 2, camera.y + screen.1 / 2);
    if !super::super::session::is_play() {
        return saved;
    }
    let Some(you) = scenario
        .players
        .iter()
        .position(|x| x.kind == PlayerKind::You)
        .and_then(|x| u8::try_from(x).ok())
    else {
        return saved;
    };
    play_center(scenario, you, screen).unwrap_or(saved)
}

/// Where a view `screen` map pixels big opens centered for the scenario's player `player` to play
/// it, where the saved view doesn't show what they need first: their units together with the marks
/// of the first coaching moment, if they all fit in the part of the view nothing covers; else
/// their units, if the saved view shows none of them. `None` keeps the saved view.
fn play_center(scenario: &Scenario, player: u8, screen: (i32, i32)) -> Option<(i32, i32)> {
    let units: Vec<(i32, i32)> = scenario
        .units
        .iter()
        .filter(|x| x.owner == player)
        .map(|x| (x.x, x.y))
        .collect();
    if units.is_empty() {
        return None;
    }
    let mut marks = Vec::new();
    for mark in scenario
        .moments
        .first()
        .map(|x| &x.marks[..])
        .unwrap_or_default()
    {
        match mark {
            MomentMark::Move { from, to } => {
                marks.extend(from.iter().chain([to]).map(|x| (x.x, x.y)));
            }
            MomentMark::Ring { units } => marks.extend(
                units
                    .iter()
                    .filter_map(|&x| scenario.units.get(x as usize))
                    .map(|x| (x.x, x.y)),
            ),
            MomentMark::Path { points } => marks.extend(points.iter().map(|x| (x.x, x.y))),
            MomentMark::Key { .. } => (),
        }
    }
    let corner = (scenario.camera.x, scenario.camera.y);
    let shown = |&point: &(i32, i32)| camera::uncovered_shows(corner, screen, point);
    let all: Vec<_> = units.iter().chain(&marks).copied().collect();
    if all.iter().all(shown) {
        return None;
    }
    if let Some(center) = camera::center_on(&all, screen) {
        return Some(center);
    }
    if units.iter().any(shown) {
        return None;
    }
    camera::center_on(&units, screen)
        .or_else(|| super::super::practice::center_over(scenario, player))
}

#[cfg(test)]
mod tests {
    use super::*;

    const MUTA_SAMPLE: &str =
        include_str!("../../../../../common/sandbox/scenario-muta-sample.json");
    const SCREEN: (i32, i32) = (853, 480);

    fn muta() -> Scenario {
        serde_json::from_str(MUTA_SAMPLE).expect("the sample reads")
    }

    /// Whether a view centered at `center` shows `point` clear of the bars and the console.
    fn clear_at(center: (i32, i32), point: (i32, i32)) -> bool {
        let corner = (center.0 - SCREEN.0 / 2, center.1 - SCREEN.1 / 2);
        camera::uncovered_shows(corner, SCREEN, point)
    }

    #[test]
    fn a_play_view_shows_the_units_and_the_first_moments_marks() {
        let scenario = muta();
        let center = play_center(&scenario, 0, SCREEN).expect("the saved view cuts the mark off");
        for unit in scenario.units.iter().filter(|x| x.owner == 0) {
            assert!(clear_at(center, (unit.x, unit.y)), "{unit:?} at {center:?}");
        }
        assert!(
            clear_at(center, (3440, 3600)),
            "the arrow's end at {center:?}"
        );
    }

    #[test]
    fn a_saved_view_that_shows_it_all_is_kept() {
        let mut scenario = muta();
        let center = play_center(&scenario, 0, SCREEN).expect("moved");
        scenario.camera.x = center.0 - SCREEN.0 / 2;
        scenario.camera.y = center.1 - SCREEN.1 / 2;
        assert_eq!(play_center(&scenario, 0, SCREEN), None);
    }

    #[test]
    fn a_saved_view_showing_none_of_the_units_moves_onto_them() {
        let mut scenario = muta();
        scenario.moments.clear();
        scenario.camera.x = 0;
        scenario.camera.y = 0;
        let center = play_center(&scenario, 0, SCREEN).expect("moved");
        for unit in scenario.units.iter().filter(|x| x.owner == 0) {
            assert!(clear_at(center, (unit.x, unit.y)), "{unit:?} at {center:?}");
        }
    }

    #[test]
    fn a_saved_view_showing_some_units_stays_when_the_rest_cannot_fit() {
        let mut scenario = muta();
        scenario.moments.clear();
        let far = scenario
            .units
            .iter()
            .position(|x| x.owner == 0)
            .expect("a unit");
        scenario.units[far].x = 100;
        scenario.units[far].y = 100;
        assert_eq!(play_center(&scenario, 0, SCREEN), None);
    }
}
