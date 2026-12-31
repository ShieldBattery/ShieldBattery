//! Making a position again: the units the map file places brought to what they are to be, then the
//! players' resources, upgrades and tech, so that the units made next have their upgrades from the
//! start; the ground they explored and the creep; the units, with their hit points, shields and
//! energy; and once every unit is in the state it was in, their orders, which can name each other.
//!
//! A unit in a state (see [`crate::sandbox_position::UnitState`]) is made plain, and brought to it
//! by the settle (see [`super::settle`]). A lifted building is made last, landed on the free ground
//! nearest where it flies, and lifts off and flies there; an attached addon isn't made, its building
//! builds it; a Terran building no SCV builds, or a Protoss one warping in, isn't made either: an
//! SCV or a Probe made for it alone builds it, and is erased once it has; a loaded unit is made
//! beside its transport, and one that was inside a gas building beside that. A unit the settle
//! doesn't walk elsewhere is made at rest where it was, not moved off ground its box doesn't fit or
//! other units it overlaps. A unit's kills, who parasited or blinded it, the upgrades of its own and
//! a building's rally point are set as it is made.
//!
//! What stood on ground the changed map still has for it is made first, and then what has to go
//! elsewhere: buildings, Pylons before the others so that those find their power, and then units.
//!
//! The units are made and ordered with the synced RNG on, the way the sandbox's other powers make
//! and order units between the logic steps.

use std::collections::BTreeMap;

use bw_dat::{Game, Race, TechId, Unit, UnitId, UpgradeId, unit as unit_id};

use super::super::orders::{self, UnitOrder};
use super::super::{SyncedRngEnabled, erase, map_units, start, unit_upgrades};
use super::ai::Computers;
use super::capture::{FLYING_BUILDING, RALLYING, UNEXPLORED_TILE, is_vulture};
use super::fit::{Area, Ground, addon_area};
use super::placed::{self, Compared, Fate};
use super::settle::{self, Nuke, Wanted, WantedGoal};
use super::{clamp_i16, is_hatchery, is_mineral_field};
use crate::bw::{self, Bw};
use crate::bw_scr::BwScr;
use crate::sandbox_position::{
    AiRole, KeptOrder, KeptUnit, NEUTRAL, PlayerPosition, Position, TileRun, Values,
};

/// The unit flag that has the unit's movement check that it stands where it fits at its next step.
const UNIT_COLLISION_CHECK: u32 = 0x0004_0000;
/// How far from where the resource a worker gathered from was another is looked for once it is
/// gone, in map pixels.
const RESOURCE_RANGE: i32 = 320;

/// The players of the position in this game.
pub(super) struct Players {
    /// The player id of each of the setup's slots.
    slots: Vec<Option<u8>>,
}

impl Players {
    /// The player id of `owner`, the index of their slot or [`NEUTRAL`].
    fn id(&self, owner: u8) -> Option<u8> {
        match owner {
            NEUTRAL => Some(NEUTRAL),
            slot => self.slots.get(usize::from(slot)).copied().flatten(),
        }
    }

    /// Everyone who has units.
    pub(super) fn ids(&self) -> impl Iterator<Item = u8> {
        self.slots.iter().copied().flatten().chain([NEUTRAL])
    }
}

/// Makes `position` again, running logic steps with `step` for it. Returns the units made that the
/// computers' AI had, with what they were to it, and the last step's return value.
///
/// Must run between logic steps, in a game that has run one.
pub(super) unsafe fn rebuild(
    bw: &BwScr,
    position: &Position,
    computers: &Computers,
    step: &mut impl FnMut() -> usize,
) -> (Vec<(Unit, AiRole)>, usize) {
    unsafe {
        let players = Players {
            slots: start::players_of_slots(),
        };
        clear_players(bw, computers);
        for player in &position.players {
            match players.id(player.slot) {
                Some(id) => set_player(bw, id, player),
                None => warn!("Sandbox: slot {} has no player in this game", player.slot),
            }
        }
        let filed = map_units::filed(bw);
        let compared = placed::compare(
            &position.placed,
            &filed.iter().map(|x| x.0).collect::<Vec<_>>(),
        );
        meet_fates(bw, &filed, &compared);
        lay_creep(bw, &position.creep);

        let mut maker = Maker {
            bw,
            ground: Ground::new(bw),
            players: &players,
            units: position.units.clone(),
            dropped: vec![false; position.units.len()],
            taken: Vec::new(),
            made: BTreeMap::new(),
            built: Vec::new(),
        };
        maker.place_on_filed(&filed, &compared);
        maker.make_all(&filed, &compared);
        computers.hand_over_first(&ai_units(&maker.units, &maker.made));
        let holders: Vec<Unit> = computers.holders().collect();
        erase(
            bw,
            &holders,
            "take the workers that held the computers' towns",
        );
        maker.set_rallies();
        maker.leave_at_rest();
        let wanted = maker.wanted();
        let Maker {
            units,
            dropped,
            made,
            built,
            ..
        } = maker;
        let left_out: Vec<(usize, UnitId)> = (0..)
            .zip(&units)
            .filter(|(i, _)| dropped[*i])
            .map(|(i, x)| (i, UnitId(x.unit_type)))
            .collect();
        debug!(
            "Sandbox: made {} of {} units, {} more to be built; {} of the map file's compared with \
             {} it placed before",
            made.len(),
            units.len(),
            built.len(),
            filed.len(),
            position.placed.len(),
        );
        if !left_out.is_empty() {
            warn!("Sandbox: units not made again: {left_out:?}");
        }

        let settling = settle::begin(bw, &units, &players, &made, wanted);
        let (mut made, ret) = settle::run(bw, settling, step);
        make_unbuilt(bw, &units, &built, &mut made);
        for (&index, &unit) in &made {
            let kept = &units[index as usize];
            set_points(unit, kept);
        }
        link_nydus_canals(&units, &made);
        let (ordered, not_ordered) = give_orders(bw, &units, &made);
        debug!(
            "Sandbox: {} units there after settling, {ordered} ordered",
            made.len()
        );
        if !not_ordered.is_empty() {
            warn!("Sandbox: units not given the order they had: {not_ordered:?}");
        }
        (ai_units(&units, &made), ret)
    }
}

/// The units `made` of `units` that the computers' AI had, with what they were to it.
fn ai_units(units: &[KeptUnit], made: &BTreeMap<u32, Unit>) -> Vec<(Unit, AiRole)> {
    made.iter()
        .filter_map(|(&index, &unit)| Some((unit, units[index as usize].ai?)))
        .collect()
}

/// Takes everything the players of a game that has just started have off the map, but for what holds
/// the computers' towns.
unsafe fn clear_players(bw: &BwScr, computers: &Computers) {
    unsafe {
        let theirs: Vec<Unit> = bw
            .active_units()
            .filter(|x| x.player() < 8 && !x.id().is_subunit())
            .filter(|x| computers.holders().all(|holder| holder != *x))
            .collect();
        erase(bw, &theirs, "take the units the players start with");
    }
}

unsafe fn set_player(bw: &BwScr, id: u8, player: &PlayerPosition) {
    unsafe {
        let game = Game::from_ptr(bw.game());
        game.set_minerals(id, player.minerals);
        game.set_gas(id, player.gas);
        for upgrade in 0..super::capture::UPGRADE_COUNT {
            let level = player.upgrades.iter().find(|x| x.0 == upgrade);
            game.set_upgrade_level(id, UpgradeId(upgrade.into()), level.map_or(0, |x| x.1));
        }
        for tech in 0..super::capture::TECH_COUNT {
            let has = player.tech.contains(&tech);
            game.set_tech_level(id, TechId(tech.into()), u8::from(has));
        }
        mark_explored(bw, id, &player.explored);
    }
}

/// Marks the tiles of `runs` as explored by `player`.
unsafe fn mark_explored(bw: &BwScr, player: u8, runs: &[TileRun]) {
    if player >= 8 {
        return;
    }
    unsafe {
        let game = Game::from_ptr(bw.game());
        let size = (game.map_width_tiles(), game.map_height_tiles());
        let Some(flags) = bw.map_tile_flags_mut(game) else {
            return;
        };
        for (x, y, length) in runs.iter().filter_map(|run| run_on_map(run, size)) {
            let start = usize::from(y) * usize::from(size.0) + usize::from(x);
            for tile in &mut flags[start..start + usize::from(length)] {
                *tile &= !(UNEXPLORED_TILE << player);
            }
        }
    }
}

/// Lays creep on the tiles of `runs` that can take it. The game writes the tiles it is given
/// without looking at where the map ends.
unsafe fn lay_creep(bw: &BwScr, runs: &[TileRun]) {
    let creep = bw
        .sandbox
        .unit_creation
        .as_ref()
        .and_then(|x| x.creep.as_ref());
    let Some(creep) = creep else {
        return;
    };
    unsafe {
        let game = Game::from_ptr(bw.game());
        let size = (game.map_width_tiles(), game.map_height_tiles());
        let rng = SyncedRngEnabled::new(&bw.enable_rng);
        for (x, y, length) in runs.iter().filter_map(|run| run_on_map(run, size)) {
            (creep.place_creep_rect)(x.into(), y.into(), length.into(), 1, 0);
        }
        drop(rng);
    }
}

/// `run` as `(x, y, length)` in tiles, cut to a map `width` by `height` tiles: `None` when none of
/// it is on the map.
fn run_on_map(
    &TileRun(y, x, length): &TileRun,
    (width, height): (u16, u16),
) -> Option<(u16, u16, u16)> {
    if x >= width || y >= height {
        return None;
    }
    let length = length.min(width - x);
    (length > 0).then_some((x, y, length))
}

/// Brings the units the map file places to what they are to be.
unsafe fn meet_fates(bw: &BwScr, filed: &[(placed::Filed, Unit)], compared: &Compared) {
    unsafe {
        let mut gone = Vec::new();
        for (&(place, unit), fate) in filed.iter().zip(&compared.fates) {
            match fate {
                Fate::AsFiled => (),
                Fate::Gone => gone.push(unit),
                Fate::AsKept(kept) => {
                    if !unit.id().is_resource_container() && (kept.x, kept.y) != (place.x, place.y)
                    {
                        let to = bw::Point {
                            x: clamp_i16(kept.x),
                            y: clamp_i16(kept.y),
                        };
                        bw.move_unit(unit, &to);
                    }
                    set_values(unit, kept.values);
                }
            }
        }
        erase(bw, &gone, "take what the person removed of the map file's");
        debug!(
            "Sandbox: of the units the map file places, {} are as the game before had them, {} it \
             had none of any more and {} are as the file has them",
            compared
                .fates
                .iter()
                .filter(|x| matches!(x, Fate::AsKept(_)))
                .count(),
            gone.len(),
            compared
                .fates
                .iter()
                .filter(|x| **x == Fate::AsFiled)
                .count(),
        );
    }
}

unsafe fn set_values(unit: Unit, values: Values) {
    unsafe {
        let raw = *unit;
        if unit.id().is_resource_container() {
            (*raw).unit_specific2.resource.amount = values.amount;
            return;
        }
        (*raw).flingy.hitpoints = values.hit_points.max(1);
        if unit.id().has_shields() {
            (*raw).shields = values.shields;
        }
        (*raw).energy = values.energy;
        match values.invincible {
            true => (*raw).flags |= map_units::INVINCIBLE,
            false => (*raw).flags &= !map_units::INVINCIBLE,
        }
    }
}

/// Who builds a unit that isn't made but built.
#[derive(Copy, Clone)]
struct Built {
    index: usize,
    builder: Unit,
    /// Who the unit is made for.
    player: u8,
    by: Builder,
}

#[derive(Copy, Clone, PartialEq, Eq)]
enum Builder {
    /// The building an addon belongs to.
    Building,
    Scv,
    /// A worker made for it alone.
    StandIn,
}

/// The units being made.
struct Maker<'a> {
    bw: &'a BwScr,
    ground: Ground<'a>,
    players: &'a Players,
    /// The position's units, each moved to the place it is to have in this game.
    units: Vec<KeptUnit>,
    /// Which of them aren't to be there, or couldn't be made.
    dropped: Vec<bool>,
    /// What the ground is taken up by, what is still to be built included.
    taken: Vec<Area>,
    made: BTreeMap<u32, Unit>,
    built: Vec<Built>,
}

impl Maker<'_> {
    /// Settles what becomes of the units that stand on, or are, one the map file placed before: a gas
    /// building goes where its geyser does, and is lost with it, and so is what the person made of
    /// a unit the file no longer has.
    unsafe fn place_on_filed(&mut self, filed: &[(placed::Filed, Unit)], compared: &Compared) {
        for (kept, dropped) in self.units.iter_mut().zip(&mut self.dropped) {
            let Some(before) = kept.placed else {
                continue;
            };
            match compared.still.get(before as usize).copied().flatten() {
                None => *dropped = true,
                Some(now) if UnitId(kept.unit_type).is_gas_building() => {
                    (kept.x, kept.y) = (filed[now].0.x, filed[now].0.y);
                }
                Some(_) => (),
            }
        }
    }

    /// Makes every unit, those the changed ground still holds first.
    unsafe fn make_all(&mut self, filed: &[(placed::Filed, Unit)], compared: &Compared) {
        unsafe {
            // What of the file's resources wasn't there before, which can be in the way of
            // something that was.
            let new: Vec<Area> = (0..)
                .zip(filed)
                .filter(|(i, (place, _))| {
                    UnitId(place.unit_type).is_resource_container() && compared.is_new(*i)
                })
                .map(|(_, (place, _))| Area::of(UnitId(place.unit_type), (place.x, place.y)))
                .collect();
            for unit in self.bw.active_units() {
                if unit.id().is_resource_container() && !super::is_dying_or_erased(unit) {
                    let position = unit.position();
                    let position = (position.x.into(), position.y.into());
                    self.taken.push(Area::of(unit.id(), position));
                }
            }

            let mut displaced = Vec::new();
            let mut stays = vec![false; self.units.len()];
            for (i, stays) in stays.iter_mut().enumerate() {
                if self.dropped[i] || !self.has_own_place(i) {
                    continue;
                }
                let kept = &self.units[i];
                let id = UnitId(kept.unit_type);
                let place = (kept.x, kept.y);
                let is_taken = !self.flies(i)
                    && !id.is_gas_building()
                    && new.iter().any(|area| area.overlaps(&Area::of(id, place)));
                // A resource goes nowhere else: one the person added is lost to one of the file's.
                if is_taken && id.is_resource_container() {
                    self.dropped[i] = true;
                    continue;
                }
                let is_held = !kept.fits
                    || id.is_gas_building()
                    || self.ground.holds(id, self.flies(i), place);
                *stays = is_held && !is_taken;
                match *stays {
                    true if !self.flies(i) => self.taken.push(Area::of(id, place)),
                    true => (),
                    false => displaced.push(i),
                }
            }
            // An addon's place is its building's to keep free, wherever that goes.
            for i in 0..self.units.len() {
                if let Some(building) = self.addon_holder(i)
                    && stays[building]
                {
                    let area = self.addon_area(building, i);
                    self.taken.push(area);
                }
            }

            // A building's SCV can be made after it otherwise, and is only told to build it if it is
            // there by then.
            let has_builder = |units: &[KeptUnit], i: usize| units[i].state.builder.is_some();
            for i in (0..self.units.len()).filter(|&i| stays[i]) {
                if !has_builder(&self.units, i) {
                    self.make(i, filed, compared);
                }
            }
            let is_building = |i: usize| UnitId(self.units[i].unit_type).is_building();
            let (mut buildings, others): (Vec<usize>, Vec<usize>) =
                displaced.into_iter().partition(|&i| is_building(i));
            buildings.sort_by_key(|&i| self.units[i].unit_type != unit_id::PYLON.0);
            for i in buildings.into_iter().chain(others) {
                if !self.move_to_free_place(i) {
                    self.dropped[i] = true;
                } else if !has_builder(&self.units, i) {
                    self.make(i, filed, compared);
                }
            }
            // Those inside others, those others build, and those that need ground to lift off
            // from, which is to be left to the rest.
            let lifted = |i: usize| self.units[i].state.lifted;
            let (rest, lifted): (Vec<usize>, Vec<usize>) = (0..self.units.len())
                .filter(|&i| !self.dropped[i] && !self.is_done(i))
                .partition(|&i| !lifted(i));
            for i in rest.into_iter().chain(lifted) {
                self.make(i, filed, compared);
            }
        }
    }

    fn is_done(&self, i: usize) -> bool {
        self.made.contains_key(&(i as u32)) || self.built.iter().any(|x| x.index == i)
    }

    /// Whether the unit `i` flies as it is made, or once it is in its state.
    fn flies(&self, i: usize) -> bool {
        let kept = &self.units[i];
        kept.state.lifted || UnitId(kept.unit_type).is_air()
    }

    /// The building the unit `i` is to be an addon of.
    fn addon_holder(&self, i: usize) -> Option<usize> {
        let building = self.units[i].state.attached_to? as usize;
        (!self.dropped[i] && !*self.dropped.get(building)?).then_some(building)
    }

    fn addon_area(&self, building: usize, addon: usize) -> Area {
        let (building, addon) = (&self.units[building], &self.units[addon]);
        addon_area(
            UnitId(building.unit_type),
            UnitId(addon.unit_type),
            (building.x, building.y),
        )
    }

    /// Whether the unit `i` stands on its own, rather than in or by another it goes where goes, or
    /// in the air above ground it is to be made on.
    fn has_own_place(&self, i: usize) -> bool {
        let state = &self.units[i].state;
        state.loaded_in.is_none()
            && state.inside.is_none()
            && self.addon_holder(i).is_none()
            && !state.lifted
    }

    /// Moves the unit `i` to the nearest place it can be in. Returns whether there is any.
    unsafe fn move_to_free_place(&mut self, i: usize) -> bool {
        unsafe {
            let kept = &self.units[i];
            let id = UnitId(kept.unit_type);
            let from = (kept.x, kept.y);
            let to = if self.flies(i) {
                Some(self.ground.on_map(from))
            } else if id.is_building() {
                let addon = (0..self.units.len())
                    .find(|&x| self.addon_holder(x) == Some(i))
                    .map(|x| UnitId(self.units[x].unit_type));
                let owner = self.players.id(kept.owner).unwrap_or(NEUTRAL);
                self.ground
                    .nearest_for_building(id, owner, addon, from, &self.taken)
            } else {
                self.ground.nearest_for_unit(id, from, &self.taken)
            };
            let Some(to) = to else {
                return false;
            };
            debug!("Sandbox: a {id:?} no longer fits at {from:?}; put at {to:?}");
            (self.units[i].x, self.units[i].y) = to;
            if !self.flies(i) {
                self.taken.push(Area::of(id, to));
                for addon in 0..self.units.len() {
                    if self.addon_holder(addon) == Some(i) {
                        let area = self.addon_area(i, addon);
                        self.taken.push(area);
                    }
                }
            }
            true
        }
    }

    /// Makes the unit `i`, or what builds it.
    unsafe fn make(&mut self, i: usize, filed: &[(placed::Filed, Unit)], compared: &Compared) {
        unsafe {
            let Some(creation) = &self.bw.sandbox.unit_creation else {
                return;
            };
            let Some(player) = self.players.id(self.units[i].owner) else {
                self.dropped[i] = true;
                return;
            };
            let made_of = |index: Option<u32>| self.made.get(&index?).copied();
            let state = &self.units[i].state;
            if let Some(building) = made_of(state.attached_to) {
                return self.built.push(Built {
                    index: i,
                    builder: building,
                    player,
                    by: Builder::Building,
                });
            }
            if state.frames_left.is_some()
                && state.into.is_none()
                && let Some(builder) = made_of(state.builder)
            {
                return self.built.push(Built {
                    index: i,
                    builder,
                    player,
                    by: Builder::Scv,
                });
            }
            if let Some(holder) = state.loaded_in.or(state.inside) {
                let Some(holder) = self.units.get(holder as usize) else {
                    self.dropped[i] = true;
                    return;
                };
                let (x, y) = (holder.x, holder.y);
                (self.units[i].x, self.units[i].y) = (x, y);
                if self.units[i].state.inside.is_some() {
                    // Out in front of the gas building, clear of what else is there.
                    let id = UnitId(self.units[i].unit_type);
                    let size = UnitId(holder_type(&self.units, i)).placement();
                    let front = (x, y + i32::from(size.height) / 2 + 16);
                    if let Some(free) = self.ground.nearest_for_unit(id, front, &self.taken) {
                        (self.units[i].x, self.units[i].y) = free;
                        self.taken.push(Area::body(id, free));
                    }
                }
            }
            let kept = &self.units[i];
            let rng = SyncedRngEnabled::new(&self.bw.enable_rng);
            if let Some(worker) = stand_in_builder(kept) {
                // Beside the building's place, below it, out of its way, where the builder can walk
                // from there to the place; on the place otherwise, which a builder may stand on:
                // ground beside it can be over a cliff from it.
                let below = i32::from(UnitId(kept.unit_type).placement().height) / 2 + 16;
                let beside = (kept.x, kept.y + below);
                let y = match self.ground.connects(beside, (kept.x, kept.y)) {
                    true => beside.1,
                    false => kept.y,
                };
                match creation.create(self.bw, worker, kept.x, y, player) {
                    Some(builder) => self.built.push(Built {
                        index: i,
                        builder,
                        player,
                        by: Builder::StandIn,
                    }),
                    None => self.dropped[i] = true,
                }
                return;
            }
            // One of the map file's that is another player's now is made for them, and stands for
            // the file's from here on.
            let id = UnitId(kept.unit_type);
            let now = kept.placed.filter(|_| !id.is_gas_building());
            let now = now.and_then(|x| compared.still.get(x as usize).copied().flatten());
            if let Some(now) = now {
                erase(self.bw, &[filed[now].1], "take a unit another player has");
            }
            let (x, y) = match kept.state.lifted {
                true => self
                    .ground
                    .nearest_for_building(id, player, None, (kept.x, kept.y), &self.taken)
                    .unwrap_or((kept.x, kept.y)),
                false => (kept.x, kept.y),
            };
            let Some(created) = creation.create(self.bw, made_as(kept), x, y, player) else {
                self.dropped[i] = true;
                return;
            };
            drop(rng);
            if let Some(amount) = kept.amount
                && created.id().is_resource_container()
                && kept.placed.is_none()
            {
                (**created).unit_specific2.resource.amount = amount;
            }
            set_marks(self.bw, created, kept, self.players);
            set_points(created, kept);
            if let Some(now) = now {
                if let Fate::AsKept(kept) = compared.fates[now] {
                    set_values(created, kept.values);
                }
                map_units::now_stands_for(filed[now].1, created);
            }
            if kept.state.lifted {
                self.taken.push(Area::footprint(id, (x, y)));
            }
            self.made.insert(i as u32, created);
        }
    }

    unsafe fn set_rallies(&self) {
        for (i, kept) in (0..).zip(&self.units) {
            if let (Some(rally), Some(&unit)) = (kept.state.rally, self.made.get(&i))
                && RALLYING.contains(&unit.id().0)
            {
                let target = rally.unit.and_then(|x| self.made.get(&x));
                let (x, y) = self.ground.on_map((rally.x, rally.y));
                unsafe {
                    (**unit).rally_pylon.rally = bw::UnitRally {
                        pos: bw::Point {
                            x: clamp_i16(x),
                            y: clamp_i16(y),
                        },
                        unit: target.map_or(std::ptr::null_mut(), |x| **x),
                    };
                }
            }
        }
    }

    /// Has the units made stay where they were made.
    ///
    /// The game marks a ground unit it shows, and each ground unit it overlaps, to have its place
    /// checked at its next movement step; one whose box doesn't fit the ground there, or that
    /// overlaps another, then walks off to a free place. A unit the settle walks elsewhere is left
    /// marked, as a path from a place the unit doesn't fit can fail to be found, leaving it unable
    /// to move: a passenger, made beside its transport only to board it, a worker that gathers what
    /// it carries, and an SCV that builds. So is one that was inside a gas building.
    unsafe fn leave_at_rest(&self) {
        for (i, kept) in (0..).zip(&self.units) {
            let state = &kept.state;
            let walks = state.loaded_in.is_some()
                || state.inside.is_some()
                || state.carrying.is_some()
                || self.units.iter().any(|x| x.state.builder == Some(i));
            if let Some(&unit) = self.made.get(&i)
                && !walks
            {
                unsafe { (**unit).flags &= !UNIT_COLLISION_CHECK };
            }
        }
    }

    /// What the settle is to bring the units to.
    unsafe fn wanted(&self) -> Vec<Wanted> {
        let mut wanted = Vec::new();
        for (index, kept) in (0..).zip(&self.units) {
            let Some(&unit) = self.made.get(&index) else {
                continue;
            };
            let state = &kept.state;
            let (x, y) = (clamp_i16(kept.x), clamp_i16(kept.y));
            let mut want = |goal| wanted.push(Wanted { index, unit, goal });
            if state.burrowed {
                want(WantedGoal::Burrow);
            }
            if let Some(&transport) = state.loaded_in.and_then(|x| self.made.get(&x)) {
                want(WantedGoal::Load { transport });
            }
            if state.lifted && unit.id().flags() & FLYING_BUILDING != 0 {
                want(WantedGoal::Lift { x, y });
            }
            if let Some(count) = state.hangar.filter(|&x| x > 0) {
                want(WantedGoal::Hangar { count });
            }
            if let Some(kind) = state.carrying
                && unit.id().is_worker()
            {
                want(WantedGoal::Carry { kind, x, y });
            }
            if is_hatchery(unit.id()) {
                want(WantedGoal::Larvae {
                    count: state.larvae.unwrap_or(0),
                });
            }
            let unit_type = UnitId(kept.unit_type);
            match (state.frames_left, state.into) {
                (Some(frames_left), Some(into)) => want(WantedGoal::Morph {
                    into: UnitId(into),
                    frames_left,
                }),
                (Some(frames_left), None)
                    if unit.id() == unit_id::DRONE && unit_type != unit_id::DRONE =>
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
                && unit.id() != unit_id::NUCLEAR_SILO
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
                    upgrade: research.upgrade,
                    id: research.id,
                    frames_left: research.frames_left,
                });
            }
        }
        for built in &self.built {
            let kept = &self.units[built.index];
            let unit_type = UnitId(kept.unit_type);
            let state = &kept.state;
            let goal = match built.by {
                Builder::Building => WantedGoal::Addon {
                    addon: unit_type,
                    frames_left: state.frames_left,
                    nuke: match &state.training {
                        Some(training)
                            if training.queue.first() == Some(&unit_id::NUCLEAR_MISSILE.0) =>
                        {
                            Nuke::Building(training.frames_left)
                        }
                        _ if state.has_nuke => Nuke::Ready,
                        _ => Nuke::None,
                    },
                },
                Builder::Scv | Builder::StandIn => WantedGoal::Construct {
                    unit_type,
                    x: clamp_i16(kept.x),
                    y: clamp_i16(kept.y),
                    frames_left: state.frames_left.unwrap_or(1),
                    stand_in: built.by == Builder::StandIn,
                },
            };
            // The game refuses to build where the player hasn't explored.
            let area = match built.by {
                Builder::Building => {
                    let position = built.builder.position();
                    addon_area(
                        built.builder.id(),
                        unit_type,
                        (position.x.into(), position.y.into()),
                    )
                }
                Builder::Scv | Builder::StandIn => Area::footprint(unit_type, (kept.x, kept.y)),
            };
            unsafe { mark_explored(self.bw, built.builder.player(), &area.tiles()) };
            wanted.push(Wanted {
                index: built.index as u32,
                unit: built.builder,
                goal,
            });
        }
        wanted
    }
}

/// Makes each building an SCV or a Probe was to build and the game refused, finished: one that was
/// warping in out of any Pylon's power, say, as its Pylon was lost since it was placed.
unsafe fn make_unbuilt(
    bw: &BwScr,
    units: &[KeptUnit],
    built: &[Built],
    made: &mut BTreeMap<u32, Unit>,
) {
    let Some(creation) = &bw.sandbox.unit_creation else {
        return;
    };
    for one in built.iter().filter(|x| x.by != Builder::Building) {
        let index = one.index as u32;
        if made.contains_key(&index) {
            continue;
        }
        let kept = &units[one.index];
        let rng = SyncedRngEnabled::new(&bw.enable_rng);
        let unit =
            unsafe { creation.create(bw, UnitId(kept.unit_type), kept.x, kept.y, one.player) };
        drop(rng);
        debug!(
            "Sandbox: unit {index} couldn't be built again; made it finished: {}",
            unit.is_some()
        );
        made.extend(unit.map(|unit| (index, unit)));
    }
}

/// Links the two ends of each Nydus Canal that had one. The game does that only as a canal places
/// its other end.
unsafe fn link_nydus_canals(units: &[KeptUnit], made: &BTreeMap<u32, Unit>) {
    for (&index, &unit) in made {
        let end = units[index as usize].state.nydus_end;
        if let Some(end) = end.and_then(|x| made.get(&x))
            && [unit, *end].iter().all(|x| x.id() == unit_id::NYDUS_CANAL)
        {
            unsafe { (**unit).unit_specific2.nydus.linked = **end };
        }
    }
}

/// The type of the unit the unit `i` is inside of.
fn holder_type(units: &[KeptUnit], i: usize) -> u16 {
    let state = &units[i].state;
    let holder = state.loaded_in.or(state.inside);
    holder.map_or(units[i].unit_type, |x| units[x as usize].unit_type)
}

/// Marks `unit`, made for `kept`, with who Parasited and Optical Flared it, as what those spells
/// leave is the mask of their casters, and gives it the upgrades it had of its own.
pub(super) unsafe fn set_marks(bw: &BwScr, unit: Unit, kept: &KeptUnit, players: &Players) {
    let mask = |owners: &[u8]| {
        owners
            .iter()
            .filter_map(|&x| players.id(x).filter(|&x| x < 8))
            .fold(0u8, |mask, x| mask | (1 << x))
    };
    unsafe {
        (**unit).parasited_by_players = mask(&kept.state.parasited_by);
        (**unit).is_blind = mask(&kept.state.blinded_by);
        for &(upgrade, level) in &kept.own_upgrades {
            unit_upgrades::give(bw, unit, UpgradeId(upgrade.into()), level);
        }
    }
}

/// Sets what the game counts of `unit`, made for `kept`.
unsafe fn set_points(unit: Unit, kept: &KeptUnit) {
    unsafe {
        let id = unit.id();
        let raw = *unit;
        (*raw).flingy.hitpoints = kept.hit_points.clamp(1, id.hitpoints().max(1));
        if id.has_shields() {
            (*raw).shields = kept.shields.min(id.shields());
        }
        (*raw).energy = kept.energy;
        (*raw).kills = kept.state.kills;
        if let Some(mines) = kept.state.spider_mines
            && is_vulture(id)
        {
            (*raw).unit_specific.vulture.mines = mines.min(3);
        }
        if kept.state.dies_in > 0 {
            (*raw).death_timer = kept.state.dies_in;
        }
    }
}

/// Gives each unit `made` the order it had. Returns how many were ordered, and the indexes of those
/// that had one but weren't.
unsafe fn give_orders(
    bw: &BwScr,
    units: &[KeptUnit],
    made: &BTreeMap<u32, Unit>,
) -> (u32, Vec<u32>) {
    unsafe {
        let ground = Ground::new(bw);
        let rng = SyncedRngEnabled::new(&bw.enable_rng);
        let mut ordered = 0;
        let mut not_ordered = Vec::new();
        for (&index, &unit) in made {
            let kept = &units[index as usize];
            if kept.order == KeptOrder::None {
                continue;
            }
            let given = unit_order(bw, &ground, unit, kept.order, made)
                .is_some_and(|order| orders::order_unit(bw, unit, order).is_ok());
            if !given {
                not_ordered.push(index);
                continue;
            }
            ordered += 1;
            if let KeptOrder::Patrol {
                return_x, return_y, ..
            } = kept.order
                && (return_x, return_y) != (kept.x, kept.y)
            {
                queue_patrol_return(bw, unit, index, ground.on_map((return_x, return_y)));
            }
        }
        drop(rng);
        (ordered, not_ordered)
    }
}

/// The order `unit` is given for `order`, its targets found among the units `made` and the map's
/// resources.
unsafe fn unit_order(
    bw: &BwScr,
    ground: &Ground<'_>,
    unit: Unit,
    order: KeptOrder,
    made: &BTreeMap<u32, Unit>,
) -> Option<UnitOrder> {
    let point = |x: i32, y: i32| {
        let (x, y) = ground.on_map((x, y));
        (clamp_i16(x), clamp_i16(y))
    };
    Some(match order {
        KeptOrder::None => return None,
        KeptOrder::Move { x, y } => {
            let (x, y) = point(x, y);
            UnitOrder::Move { x, y }
        }
        KeptOrder::AttackMove { x, y } => {
            let (x, y) = point(x, y);
            UnitOrder::AttackMove { x, y }
        }
        KeptOrder::Patrol { x, y, .. } => {
            let (x, y) = point(x, y);
            UnitOrder::Patrol { x, y }
        }
        KeptOrder::Hold => UnitOrder::HoldPosition,
        KeptOrder::AttackUnit { target } => UnitOrder::Attack(*made.get(&target)?),
        KeptOrder::Gather { x, y } => {
            UnitOrder::Gather(unsafe { resource_near(bw, unit.player(), (x, y))? })
        }
    })
}

/// The mineral field or gas building of `player`'s closest to `(x, y)`, where a worker gathered,
/// in reach of there.
unsafe fn resource_near(bw: &BwScr, player: u8, (x, y): (i32, i32)) -> Option<Unit> {
    unsafe {
        bw.active_units()
            .filter(|&unit| {
                let id = unit.id();
                !super::is_dying_or_erased(unit)
                    && (is_mineral_field(id)
                        || (id.is_gas_building() && unit.player() == player && unit.is_completed()))
            })
            .map(|unit| {
                let position = unit.position();
                let apart = (i32::from(position.x) - x)
                    .abs()
                    .max((i32::from(position.y) - y).abs());
                (apart, unit)
            })
            .filter(|x| x.0 <= RESOURCE_RANGE)
            .min_by_key(|x| x.0)
            .map(|x| x.1)
    }
}

/// Queues the way back of a patrol just ordered to `(x, y)`, for the unit `index`. The game's patrol
/// order queues its way back as it first runs, when nothing queued after it is a patrol: a patrol
/// back to where the unit stands then. For a unit made partway along its patrol that is partway, so
/// the way back is queued here first, the way that first run queues it, and the order goes on along
/// its leg with it queued. A patrol whose way back is where the unit stands is left for the order to
/// queue.
///
/// The game queues a patrol only after an order it can be queued after, which it tells by the
/// unit's current order: a patrol isn't one, so the unit is taken for moving while it queues it.
unsafe fn queue_patrol_return(bw: &BwScr, unit: Unit, index: u32, (x, y): (i32, i32)) {
    use bw_dat::order::{MOVE, PATROL};
    unsafe {
        if unit.order() != PATROL {
            return;
        }
        let point = (clamp_i16(x), clamp_i16(y));
        (**unit).order = MOVE.0;
        let queued = orders::queue_patrol(bw, unit, point);
        (**unit).order = PATROL.0;
        // The command moves a point onto ground the unit can walk to; the way back is where it was.
        if queued.is_err() || !set_patrol_return(unit, point) {
            warn!("Sandbox: unit {index}'s way back to {point:?} wasn't queued: {queued:?}");
        }
    }
}

/// Points the first patrol queued after `unit`'s current order at `(x, y)`. Returns whether it
/// has one.
unsafe fn set_patrol_return(unit: Unit, (x, y): (i16, i16)) -> bool {
    unsafe {
        let mut next = (**unit).order_queue_begin;
        while !next.is_null() {
            if (*next).order_id == bw_dat::order::PATROL.0 {
                (*next).target.pos = bw::Point { x, y };
                return true;
            }
            next = (*next).next;
        }
        false
    }
}

/// The type of the unit made for `kept`: what an egg, a cocoon or a Lurker egg was before it, and a
/// Drone for a Zerg building under construction, which the settle brings to what it is to be.
fn made_as(kept: &KeptUnit) -> UnitId {
    let unit_type = UnitId(kept.unit_type);
    match unit_type {
        unit_id::EGG => unit_id::LARVA,
        unit_id::COCOON => unit_id::MUTALISK,
        unit_id::LURKER_EGG => unit_id::HYDRALISK,
        _ if kept.state.frames_left.is_some()
            && kept.state.into.is_none()
            && unit_type.is_building()
            && unit_type.primary_race() == Some(Race::Zerg) =>
        {
            unit_id::DRONE
        }
        _ => unit_type,
    }
}

/// The worker made to build `kept` where nothing builds it, the settle erasing it once the building
/// is started: an SCV for a Terran building under construction, a Probe for a Protoss building
/// warping in.
fn stand_in_builder(kept: &KeptUnit) -> Option<UnitId> {
    let unit_type = UnitId(kept.unit_type);
    if kept.state.frames_left.is_none()
        || kept.state.into.is_some()
        || !unit_type.is_building()
        || unit_type.is_addon()
    {
        return None;
    }
    match unit_type.primary_race() {
        Some(Race::Terran) => Some(unit_id::SCV),
        Some(Race::Protoss) => Some(unit_id::PROBE),
        _ => None,
    }
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn a_run_is_cut_where_the_map_ends() {
        let size = (64, 96);
        assert_eq!(run_on_map(&TileRun(3, 10, 20), size), Some((10, 3, 20)));
        assert_eq!(run_on_map(&TileRun(3, 60, 20), size), Some((60, 3, 4)));
        assert_eq!(run_on_map(&TileRun(96, 0, 20), size), None);
        assert_eq!(run_on_map(&TileRun(0, 64, 20), size), None);
        assert_eq!(run_on_map(&TileRun(0, 0, 0), size), None);
    }
}
