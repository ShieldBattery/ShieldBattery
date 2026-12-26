//! Letting the map's neutral units see what they are ordered to attack or to cast a spell on.
//!
//! Before a unit fires or casts, the game asks whether its player sees the target, with that
//! player's bit of the target's vision mask. The mask has a bit for each of the eight players and
//! none for the neutral one, so a neutral unit never sees anything: it fires the one shot an attack
//! can open with, which isn't asked about, and otherwise stands at its target.
//!
//! So the orders that ask it ([`TARGET_ORDERS`]) run for a neutral unit as if it were
//! [`STAND_IN`]'s and that player saw the target. A cloaked target stays hidden from it unless
//! something of the neutral player's detects it. Only those orders do, and only for their own
//! length: everything else a unit does goes by its real player. Within them its upgrades are still
//! its real player's (see [`as_itself`]), and so is what it fires (see [`take_back_shots`]).

use std::ptr;
use std::sync::atomic::{AtomicPtr, Ordering};

use bw_dat::{OrderId, order};
use overlay_ui::sandbox::NEUTRAL_PLAYER;
use scr_analysis::{Analysis, VirtualAddress};

use crate::bw;
use crate::bw_scr::{BwScr, hooks, scr};
use crate::game_thread;

/// The player a neutral unit passes for. Any of the eight does: it is told what to attack, so
/// whose enemy the target is makes no difference.
const STAND_IN: u8 = 0;

/// The neutral unit that passes for the stand-in's, or null.
static PASSING: AtomicPtr<bw::Unit> = AtomicPtr::new(ptr::null_mut());

/// The orders a unit has to see its target for, one of each step function: `ATTACK_UNIT`, whose step
/// is hooked for every game, comes on top of these. `YAMATO_GUN` has the step of every spell that is
/// fired at a unit.
///
/// `HALLUCINATION` and `MIND_CONTROL` are left out: their steps make or take units for the player of
/// the caster, which would be the stand-in.
const TARGET_ORDERS: [OrderId; 11] = [
    order::ATTACK_FIXED_RANGE,
    order::TOWER_ATTACK,
    order::STAY_IN_RANGE,
    order::SUBUNIT_ATTACK,
    order::WATCH_TARGET,
    order::CARRIER_ATTACK_UNIT,
    order::INTERCEPTOR_ATTACK,
    order::REAVER_ATTACK_UNIT,
    order::YAMATO_GUN,
    order::DEFENSIVE_MATRIX,
    order::FEEDBACK,
];

/// Where the steps of the [`TARGET_ORDERS`] are.
pub(super) struct TargetOrders(Vec<VirtualAddress>);

impl TargetOrders {
    pub(super) fn analyze(analysis: &mut Analysis<'_>) -> TargetOrders {
        let mut steps = Vec::with_capacity(TARGET_ORDERS.len());
        for order in TARGET_ORDERS {
            match analysis.order_step(order.0) {
                // A function can only be hooked once.
                Some(step) if steps.contains(&step) => (),
                Some(step) => steps.push(step),
                None => warn!(
                    "Could not find the step of {order:?}; a sandbox's neutral units don't carry \
                     it out"
                ),
            }
        }
        TargetOrders(steps)
    }
}

/// Hooks the orders a unit has to see its target for to let a neutral unit see it.
pub(in crate::bw_scr) unsafe fn hook(
    bw: &'static BwScr,
    exe: &mut whack::ModulePatcher<'_>,
    base: usize,
) {
    for step in &bw.sandbox.target_orders.0 {
        unsafe {
            exe.hook_closure_address(
                hooks::OrderFn,
                move |unit, orig| with_target_seen(bw, unit, || orig(unit)),
                step.0 as usize - base,
            );
        }
    }
}

/// Runs `order`, a step of one of the orders `unit` has to see its target for, with the target in
/// its sight if it is a neutral unit of a sandbox game.
pub(in crate::bw_scr) unsafe fn with_target_seen(
    bw: &BwScr,
    unit: *mut bw::Unit,
    order: impl FnOnce(),
) {
    unsafe {
        if (*unit).player == NEUTRAL_PLAYER && game_thread::is_sandbox() {
            as_stand_in(unit, order);
            let bullets = bw.rollback_list_head("first_active_bullet") as *mut bw::Bullet;
            take_back_shots(unit, bullets);
        } else {
            order();
        }
    }
}

/// Runs `order` with the neutral `unit` the stand-in's, which sees the unit's target.
unsafe fn as_stand_in(unit: *mut bw::Unit, order: impl FnOnce()) {
    unsafe {
        let target = (*unit).order_target.unit;
        if target.is_null() || (*target).flingy.sprite.is_null() {
            return order();
        }
        let sprite = (*target).flingy.sprite;
        let bit = 1 << STAND_IN;
        let seen = (*sprite.cast::<scr::Sprite>()).visibility_mask & bit;
        let detected = (*target).detection_status & u32::from(bit);
        (*sprite.cast::<scr::Sprite>()).visibility_mask |= bit;
        (*target).detection_status &= !u32::from(bit);
        if (*target).detection_status & (1 << NEUTRAL_PLAYER) != 0 {
            (*target).detection_status |= u32::from(bit);
        }
        (*unit).player = STAND_IN;
        PASSING.store(unit, Ordering::Relaxed);

        order();

        PASSING.store(ptr::null_mut(), Ordering::Relaxed);
        (*unit).player = NEUTRAL_PLAYER;
        (*target).detection_status = (*target).detection_status & !u32::from(bit) | detected;
        // The order can be what the target dies of, which takes its sprite away.
        if (*target).flingy.sprite == sprite {
            let mask = &mut (*sprite.cast::<scr::Sprite>()).visibility_mask;
            *mask = *mask & !bit | seen;
        }
    }
}

/// Makes what the neutral `unit` fired while it was the stand-in's the neutral player's, of all the
/// bullets in flight from the `first` on.
///
/// A unit fires as its attack's animation gets to the shot. Most take a frame to, by when they are
/// the neutral player's again, but an animation can start with it (a Goliath's guns), and then the
/// step that starts the animation makes the bullet. A turret's shots are the unit's it is on.
unsafe fn take_back_shots(unit: *mut bw::Unit, first: *mut bw::Bullet) {
    unsafe {
        let mut bullet = first;
        while !bullet.is_null() {
            let shooter = (*bullet).parent;
            if (*bullet).player == STAND_IN
                && !shooter.is_null()
                && (shooter == unit || shooter == (*unit).subunit)
            {
                (*bullet).player = NEUTRAL_PLAYER;
                let sprite = (*bullet).flingy.sprite.cast::<scr::Sprite>();
                if !sprite.is_null() {
                    (*sprite).player = NEUTRAL_PLAYER;
                }
            }
            bullet = (*bullet).flingy.next.cast();
        }
    }
}

/// Runs `f`, which works something out for `unit` from its player, with the unit its real player's
/// even while it passes for the stand-in's.
pub(super) unsafe fn as_itself<R>(unit: *mut bw::Unit, f: impl FnOnce() -> R) -> R {
    if unit.is_null() || PASSING.load(Ordering::Relaxed) != unit {
        return f();
    }
    unsafe {
        (*unit).player = NEUTRAL_PLAYER;
        let result = f();
        (*unit).player = STAND_IN;
        result
    }
}

#[cfg(test)]
mod test {
    use std::mem;

    use super::*;

    /// What an order sees of its unit and its target while it runs: the unit's player, whether that
    /// player sees the target and whether it detects it.
    unsafe fn during(unit: *mut bw::Unit, target: *mut bw::Unit) -> (u8, bool, bool) {
        unsafe {
            let sprite = (*target).flingy.sprite.cast::<scr::Sprite>();
            let bit = 1u32 << (*unit).player;
            (
                (*unit).player,
                u32::from((*sprite).visibility_mask) & bit != 0,
                (*target).detection_status & bit != 0,
            )
        }
    }

    #[test]
    fn a_neutral_unit_sees_its_target_while_its_order_runs() {
        unsafe {
            let mut sprite: scr::Sprite = mem::zeroed();
            let mut target: bw::Unit = mem::zeroed();
            let mut unit: bw::Unit = mem::zeroed();
            target.flingy.sprite = (&raw mut sprite).cast();
            unit.order_target.unit = &raw mut target;
            unit.player = NEUTRAL_PLAYER;
            for (mask, detection, detected) in [
                (0x08, 0xff, false),
                (0x08, 0x800, true),
                (0xff, 0x801, true),
            ] {
                sprite.visibility_mask = mask;
                target.detection_status = detection;
                let mut ran = None;
                let mut own_player = None;
                let (unit, target) = (&raw mut unit, &raw mut target);
                as_stand_in(unit, || {
                    ran = Some(during(unit, target));
                    own_player = Some(as_itself(unit, || (*unit).player));
                });
                assert_eq!(ran, Some((STAND_IN, true, detected)));
                assert_eq!(own_player, Some(NEUTRAL_PLAYER));
                assert_eq!((*unit).player, NEUTRAL_PLAYER);
                assert_eq!((*target).detection_status, detection);
                assert_eq!(sprite.visibility_mask, mask);
            }
        }
    }

    #[test]
    fn what_a_unit_or_its_turret_fired_as_the_stand_in_becomes_neutral() {
        unsafe {
            let mut units: [bw::Unit; 3] = mem::zeroed();
            let [body, turret, other] = units.each_mut().map(|unit| &raw mut *unit);
            (*body).subunit = turret;
            (*turret).subunit = body;
            // Who fired each bullet, as whose, and whose it is once the body and the turret had
            // their steps.
            let fired = [
                (body, STAND_IN, NEUTRAL_PLAYER),
                (other, STAND_IN, STAND_IN),
                (ptr::null_mut(), STAND_IN, STAND_IN),
                (body, 3, 3),
                (body, NEUTRAL_PLAYER, NEUTRAL_PLAYER),
            ];
            for unit in [body, turret] {
                let mut sprites: [scr::Sprite; 5] = mem::zeroed();
                let mut bullets: [bw::Bullet; 5] = mem::zeroed();
                let first = bullets.as_mut_ptr();
                for (index, &(shooter, player, _)) in fired.iter().enumerate() {
                    let bullet = first.add(index);
                    (*bullet).parent = shooter;
                    (*bullet).player = player;
                    sprites[index].player = player;
                    (*bullet).flingy.sprite = (&raw mut sprites[index]).cast();
                    if index + 1 < fired.len() {
                        (*bullet).flingy.next = first.add(index + 1).cast();
                    }
                }
                take_back_shots(unit, first);
                for (index, &(.., player)) in fired.iter().enumerate() {
                    assert_eq!(bullets[index].player, player, "bullet {index}");
                    assert_eq!(sprites[index].player, player, "bullet {index}'s sprite");
                }
            }
        }
    }

    #[test]
    fn the_sprite_of_a_target_that_died_is_left_alone() {
        unsafe {
            let mut sprite: scr::Sprite = mem::zeroed();
            let mut target: bw::Unit = mem::zeroed();
            let mut unit: bw::Unit = mem::zeroed();
            target.flingy.sprite = (&raw mut sprite).cast();
            unit.order_target.unit = &raw mut target;
            unit.player = NEUTRAL_PLAYER;
            let (dying, freed) = (&raw mut target, &raw mut sprite);
            as_stand_in(&raw mut unit, || {
                (*dying).flingy.sprite = ptr::null_mut();
                (*freed).visibility_mask = 0xff;
            });
            assert_eq!(sprite.visibility_mask, 0xff);
            assert_eq!(unit.player, NEUTRAL_PLAYER);
        }
    }
}
