//! Upgrades single units of a sandbox game have at another level than their player does.
//!
//! The game keeps upgrades by player alone, and works out what each does for a unit as it needs it:
//! in what the unit deals and takes in damage, its ranges, its sight, its energy, its speed and what
//! it can hold. So each of the functions that work those out is hooked ([`hook`]), and runs with the
//! levels the unit it is asked about has of its own written over its player's, which are put back
//! once it is done.
//!
//! What a function goes on to do for other units must not see those levels: dealing damage to a unit
//! makes others answer it. So each is lent only the upgrades it reads itself.
//!
//! A unit has a level of its own from when it is given one until it is given its player's, or its
//! player's is set, and keeps it when it changes hands.

use std::sync::atomic::{AtomicBool, Ordering};

use bw_dat::structs::Bullet;
use bw_dat::{Game, UpgradeId, WeaponId, upgrade};
use parking_lot::Mutex;
use scr_analysis::{Analysis, VirtualAddress};
use smallvec::SmallVec;

use super::{control, neutral_sight};
use crate::bw::unit::Unit;
use crate::bw::{self, Bw};
use crate::bw_scr::{BwScr, draw_overlay, hooks};

/// How many players the game keeps upgrades for.
const PLAYERS: u8 = 12;

/// Every level a unit has of its own.
static LEVELS: Mutex<UnitUpgrades> = Mutex::new(UnitUpgrades(Vec::new()));

/// Whether any unit has one, which spares the hooks a look at them in every other game.
static ANY: AtomicBool = AtomicBool::new(false);

/// The levels units have of their own.
#[derive(Clone)]
pub(super) struct UnitUpgrades(Vec<OwnLevel>);

impl UnitUpgrades {
    pub(super) fn heap_bytes(&self) -> usize {
        self.0.capacity() * size_of::<OwnLevel>()
    }
}

#[derive(Copy, Clone)]
struct OwnLevel {
    unit: UnitKey,
    upgrade: UpgradeId,
    level: u8,
}

/// What tells a unit from any other, one made later in the same slot included.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Hash)]
pub(super) struct UnitKey {
    address: usize,
    generation: u8,
}

impl UnitKey {
    pub(super) fn of(unit: Unit) -> UnitKey {
        UnitKey {
            address: *unit as usize,
            generation: unsafe { (**unit).minor_unique_index },
        }
    }

    /// The unit, unless its slot has been freed or has another one in it.
    pub(super) unsafe fn unit(self) -> Option<Unit> {
        unsafe {
            Unit::from_ptr(self.address as *mut bw::Unit)
                .filter(|&unit| UnitKey::of(unit) == self && unit.sprite().is_some())
        }
    }

    /// A key that tells itself from those of other addresses, for units no test has.
    #[cfg(test)]
    pub(super) fn for_test(address: usize) -> UnitKey {
        UnitKey {
            address,
            generation: 0,
        }
    }
}

/// Changes the levels with `change`, noting whether any are left.
fn change_levels<R>(change: impl FnOnce(&mut Vec<OwnLevel>) -> R) -> R {
    let mut levels = LEVELS.lock();
    let result = change(&mut levels.0);
    ANY.store(!levels.0.is_empty(), Ordering::Relaxed);
    result
}

/// Forgets the game before, as a game starts.
pub(super) fn reset_for_game_init() {
    change_levels(Vec::clear);
}

/// Every level a unit has of its own, to be put back with the units.
pub(super) fn all() -> UnitUpgrades {
    LEVELS.lock().clone()
}

/// Puts back what [`all`] returned.
pub(super) fn put_back(kept: UnitUpgrades) {
    change_levels(|levels| *levels = kept.0);
}

/// Forgets the levels of units that are gone.
pub(super) unsafe fn forget_the_dead() {
    if ANY.load(Ordering::Relaxed) {
        change_levels(|levels| levels.retain(|x| unsafe { x.unit.unit() }.is_some()));
    }
}

/// Has every unit of `player`'s have `upgrade` at the level they do.
pub(super) unsafe fn follow_player(player: u8, upgrade: UpgradeId) {
    if ANY.load(Ordering::Relaxed) {
        change_levels(|levels| {
            levels.retain(|x| {
                x.upgrade != upgrade
                    || unsafe { x.unit.unit() }.is_some_and(|unit| unit.player() != player)
            });
        });
    }
}

/// The upgrades the game reads where nothing tells which unit it reads them for: Ventral Sacs, which
/// it asks for all over as units board an Overlord.
const PLAYERS_ONLY: [UpgradeId; 1] = [upgrade::VENTRAL_SACS];

/// Whether `unit` can have `upgrade` at a level of its own that does something for it. A
/// hallucination has no upgrades.
pub(in crate::bw_scr) fn can_have(unit: Unit, upgrade: UpgradeId) -> bool {
    unit.player() < PLAYERS
        && !unit.is_hallucination()
        && !PLAYERS_ONLY.contains(&upgrade)
        && draw_overlay::does_something_for(upgrade, unit.id())
}

/// How many levels `upgrade` has.
pub(in crate::bw_scr) fn most_levels(upgrade: UpgradeId) -> u8 {
    u8::try_from(upgrade.repeat_count()).unwrap_or(u8::MAX)
}

/// The level `unit` has `upgrade` at: its own, or else its player's.
pub(in crate::bw_scr) fn level(game: Game, unit: Unit, upgrade: UpgradeId) -> u8 {
    let key = UnitKey::of(unit);
    let own = LEVELS
        .lock()
        .0
        .iter()
        .find(|x| x.unit == key && x.upgrade == upgrade)
        .map(|x| x.level);
    own.unwrap_or_else(|| game.upgrade_level(unit.player(), upgrade))
}

/// The upgrades `unit` has at a level of its own, as the id and level of each.
pub(super) fn own_levels(unit: Unit) -> Vec<(u8, u8)> {
    let key = UnitKey::of(unit);
    let levels = LEVELS.lock();
    let own = levels.0.iter().filter(|x| x.unit == key);
    own.map(|x| (x.upgrade.0 as u8, x.level)).collect()
}

/// Gives each of `units` that `upgrade` does something for `level` of it.
pub(super) unsafe fn set(bw: &BwScr, units: &[Unit], upgrade: UpgradeId, level: u8) {
    unsafe {
        if bw.sandbox.upgrade_readers.is_none() || bw.game().is_null() {
            debug!("Sandbox: set an upgrade of the selection: what reads upgrades wasn't found");
            return;
        }
        let level = level.min(most_levels(upgrade));
        let units: Vec<Unit> = units
            .iter()
            .copied()
            .filter(|&unit| can_have(unit, upgrade))
            .collect();
        for &unit in &units {
            give(bw, unit, upgrade, level);
        }
        control::rebuild_console();
        debug!(
            "Sandbox: set upgrade {:#x} of {} selected units to level {level}; {} levels are units' \
             own",
            upgrade.0,
            units.len(),
            LEVELS.lock().0.len(),
        );
    }
}

/// Gives `unit` `level` of `upgrade`, and brings its speed in line, which the game works out only as
/// an upgrade finishes.
pub(super) unsafe fn give(bw: &BwScr, unit: Unit, upgrade: UpgradeId, level: u8) {
    unsafe {
        let key = UnitKey::of(unit);
        let game = Game::from_ptr(bw.game());
        let is_own = level != game.upgrade_level(unit.player(), upgrade);
        change_levels(|levels| {
            levels.retain(|x| x.unit != key || x.upgrade != upgrade);
            levels.extend(is_own.then_some(OwnLevel {
                unit: key,
                upgrade,
                level,
            }));
        });
        if let Some(apply) = bw.sandbox.apply_speed_upgrades
            && !unit.id().is_building()
        {
            apply.call1(*unit);
        }
    }
}

/// The unit whose upgrades are `unit`'s: the one a turret is on, or that an interceptor or a scarab
/// came from.
unsafe fn bearer(unit: Unit) -> Unit {
    let whole = match unit.id().is_subunit() {
        true => unit.subunit_linked().unwrap_or(unit),
        false => unit,
    };
    whole.fighter_parent().unwrap_or(whole)
}

/// Runs `run` with the levels `unit` has of its own in place of `player`'s, of the upgrades `reads`
/// picks.
pub(super) unsafe fn with<R>(
    game: Game,
    unit: Unit,
    player: u8,
    reads: impl Fn(UpgradeId) -> bool,
    run: impl FnOnce() -> R,
) -> R {
    if !ANY.load(Ordering::Relaxed) || player >= PLAYERS {
        return run();
    }
    let own: SmallVec<[(UpgradeId, u8); 8]> = {
        let key = UnitKey::of(unsafe { bearer(unit) });
        let levels = LEVELS.lock();
        let own = levels
            .0
            .iter()
            .filter(|x| x.unit == key && reads(x.upgrade));
        own.map(|x| (x.upgrade, x.level)).collect()
    };
    let swap_in = |levels: &[(UpgradeId, u8)]| -> SmallVec<[(UpgradeId, u8); 8]> {
        let swap = |&(upgrade, level): &(UpgradeId, u8)| {
            let before = game.upgrade_level(player, upgrade);
            game.set_upgrade_level(player, upgrade, level);
            (upgrade, before)
        };
        levels.iter().map(swap).collect()
    };
    let players = swap_in(&own);
    let result = run();
    swap_in(&players);
    result
}

/// Runs `run`, which does nothing but work something out about `unit`, with all the levels `unit`
/// has of its own.
pub(in crate::bw_scr) unsafe fn with_all<R>(bw: &BwScr, unit: Unit, run: impl FnOnce() -> R) -> R {
    unsafe { with_raw(bw, *unit, |_| true, run) }
}

/// [`with`] for a unit as the game passes it, and its own player.
unsafe fn with_raw<R>(
    bw: &BwScr,
    unit: *mut bw::Unit,
    reads: impl Fn(UpgradeId) -> bool,
    run: impl FnOnce() -> R,
) -> R {
    unsafe {
        neutral_sight::as_itself(unit, || {
            if !ANY.load(Ordering::Relaxed) {
                return run();
            }
            match Unit::from_ptr(unit) {
                Some(unit) => with(Game::from_ptr(bw.game()), unit, unit.player(), reads, run),
                None => run(),
            }
        })
    }
}

/// Where the functions are that work out what a unit's upgrades do for it.
pub(super) struct UpgradeReaders {
    hit_unit: VirtualAddress,
    do_weapon_damage: VirtualAddress,
    attack_range: VirtualAddress,
    acquisition_range: VirtualAddress,
    sight_range: VirtualAddress,
    max_energy: VirtualAddress,
    speed: VirtualAddress,
    unit_requirements: VirtualAddress,
}

impl UpgradeReaders {
    pub(super) fn analyze(analysis: &mut Analysis<'_>) -> Option<UpgradeReaders> {
        Some(UpgradeReaders {
            hit_unit: analysis.hit_unit()?,
            do_weapon_damage: analysis.do_weapon_damage()?,
            attack_range: analysis.get_attack_range()?,
            acquisition_range: analysis.get_target_acquisition_range()?,
            sight_range: analysis.get_sight_range()?,
            max_energy: analysis.unit_max_energy()?,
            speed: analysis.unit_apply_speed_upgrades()?,
            unit_requirements: analysis.check_unit_requirements()?,
        })
    }
}

/// Hooks what works out what a unit's upgrades do for it to go by the unit's own levels.
pub(in crate::bw_scr) unsafe fn hook(
    bw: &'static BwScr,
    exe: &mut whack::ModulePatcher<'_>,
    base: usize,
) {
    let Some(readers) = &bw.sandbox.upgrade_readers else {
        return;
    };
    let at = |address: VirtualAddress| address.0 as usize - base;
    unsafe {
        exe.hook_closure_address(
            hooks::HitUnit,
            move |target, bullet: *mut Bullet, divisor, orig| {
                let hit = || orig(target, bullet, divisor);
                if !ANY.load(Ordering::Relaxed) {
                    return hit();
                }
                // The bullet deals what its weapon does for the player it was fired by. One whose
                // attacker has died since has nobody's own levels to go by.
                let Some(attacker) = Unit::from_ptr((*bullet).parent) else {
                    return hit();
                };
                let weapon = WeaponId(u16::from((*bullet).weapon_id));
                let improves_weapon = |upgrade| weapon.upgrade() == Some(upgrade);
                let game = Game::from_ptr(bw.game());
                with(game, attacker, (*bullet).player, improves_weapon, hit);
            },
            at(readers.hit_unit),
        );
        exe.hook_closure_address(
            hooks::DoWeaponDamage,
            move |target, damage, weapon, divisor, direction, attacker, player, orig| {
                let takes_off_damage = |upgrade| {
                    upgrade == upgrade::PLASMA_SHIELDS
                        || upgrade == upgrade::CHITINOUS_PLATING
                        || Unit::from_ptr(target)
                            .is_some_and(|unit| unit.id().armor_upgrade() == Some(upgrade))
                };
                with_raw(bw, target, takes_off_damage, || {
                    orig(target, damage, weapon, divisor, direction, attacker, player);
                });
            },
            at(readers.do_weapon_damage),
        );
        exe.hook_closure_address(
            hooks::GetAttackRange,
            move |unit, weapon, orig| with_raw(bw, unit, |_| true, || orig(unit, weapon)),
            at(readers.attack_range),
        );
        exe.hook_closure_address(
            hooks::GetTargetAcquisitionRange,
            move |unit, orig| with_raw(bw, unit, |_| true, || orig(unit)),
            at(readers.acquisition_range),
        );
        exe.hook_closure_address(
            hooks::GetSightRange,
            move |unit, ignore_blind, orig| {
                with_raw(bw, unit, |_| true, || orig(unit, ignore_blind))
            },
            at(readers.sight_range),
        );
        exe.hook_closure_address(
            hooks::UnitMaxEnergy,
            move |unit, orig| with_raw(bw, unit, |_| true, || orig(unit)),
            at(readers.max_energy),
        );
        exe.hook_closure_address(
            hooks::UnitApplySpeedUpgrades,
            move |unit, orig| with_raw(bw, unit, |_| true, || orig(unit)),
            at(readers.speed),
        );
        exe.hook_closure_address(
            hooks::CheckUnitRequirements,
            move |unit_id, player, unit, orig| {
                let adds_room = |upgrade| {
                    upgrade == upgrade::CARRIER_CAPACITY || upgrade == upgrade::REAVER_CAPACITY
                };
                with_raw(bw, unit, adds_room, || orig(unit_id, player, unit))
            },
            at(readers.unit_requirements),
        );
    }
}
