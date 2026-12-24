//! What a unit is doing, as a player would have ordered it, read from the order it is carrying out
//! and those queued after it.
//!
//! A unit's orders are the steps the game breaks an order into, not the order given: an attack-move
//! that meets an enemy becomes an attack on it with the attack-move queued after, a patrol is one
//! leg with the way back queued, and a worker gathering walks through a cycle of moving to the
//! resource, waiting for it, mining it and returning its cargo.

use bw_dat::{OrderId, Unit, order};
use overlay_ui::sandbox::OrderView;

use crate::bw;

/// One of a unit's orders, with what it targets.
#[derive(Copy, Clone, Debug)]
struct Step {
    order: OrderId,
    /// The map pixel it is aimed at.
    position: (i16, i16),
    /// Whether it is aimed at a unit.
    at_unit: bool,
}

/// Orders that move on toward a point, attacking what they meet: a unit's attack-move, a Carrier's
/// and a Reaver's (their "fight" orders), a Medic's heal-move, and the AI's.
const ATTACK_MOVE_ORDERS: [u8; 5] = [0x0e, 0x38, 0x3d, 0xb1, 0x9d];

/// Orders that hold a unit where it is: the general one, and those of Queens, Carriers, Reavers,
/// Medics and Infested Terrans.
const HOLD_ORDERS: [u8; 6] = [0x6b, 0x6c, 0x39, 0x3e, 0xb2, 0x88];

/// Orders that move a unit to a point: the general one, a Carrier's and a Reaver's, and following
/// a unit.
const MOVE_ORDERS: [u8; 3] = [0x06, 0x33, 0x31];

/// Orders that attack one unit: the general ones (and while it is out of sight), the attack-unit
/// order, and a Carrier's and a Reaver's attack and move to attack.
const ATTACK_ORDERS: [u8; 7] = [0x08, 0x09, 0x0a, 0x35, 0x36, 0x3b, 0x3c];

/// The orders a unit waits on while it has been given none: stopping, the guard orders of units,
/// turrets and bunkers, and a building's. A unit's own first and idle orders count as well.
const IDLE_ORDERS: [u8; 6] = [0x01, 0x02, 0x03, 0x04, 0x05, 0x17];

/// More orders than a unit's queue can hold, which a walk of one stops at.
const MAX_QUEUE: usize = 64;

/// What `unit` is doing.
pub(super) unsafe fn order_view(unit: Unit) -> OrderView {
    unsafe {
        let raw = *unit;
        let step = |order: OrderId, target: &bw::PointAndUnit| Step {
            order,
            position: (target.pos.x, target.pos.y),
            at_unit: !target.unit.is_null(),
        };
        let current = step(unit.order(), &(*raw).order_target);
        let mut queued = Vec::new();
        let mut next = (*raw).order_queue_begin;
        while !next.is_null() && queued.len() < MAX_QUEUE {
            let entry: &bw::Order = &*next;
            queued.push(step(OrderId(entry.order_id), &entry.target));
            next = entry.next;
        }
        let idle = [
            unit.id().human_init_order(),
            unit.id().return_to_idle_order(),
        ];
        view_of(current, &queued, idle)
    }
}

/// What a unit carrying out `current` with `queued` after it is doing, `idle` being the orders its
/// type waits on.
///
/// A patrol queued anywhere is the patrol, and otherwise an attack-move queued anywhere is the
/// attack-move. Otherwise the current order says it all: a step of gathering is gathering, a hold or
/// a move is one, and an attack is one on the unit it targets.
fn view_of(current: Step, queued: &[Step], idle: [OrderId; 2]) -> OrderView {
    let find = |is: &dyn Fn(OrderId) -> bool| {
        std::iter::once(&current)
            .chain(queued)
            .find(|step| is(step.order))
            .map(|step| (i32::from(step.position.0), i32::from(step.position.1)))
    };
    if let Some((x, y)) = find(&|x| x == order::PATROL) {
        return OrderView::Patrol { x, y };
    }
    if let Some((x, y)) = find(&|x| ATTACK_MOVE_ORDERS.contains(&x.0)) {
        return OrderView::AttackMove { x, y };
    }
    let id = current.order.0;
    match id {
        0x51..=0x54 => OrderView::GatherGas,
        0x4f..=0x5b => OrderView::GatherMinerals,
        _ if HOLD_ORDERS.contains(&id) => OrderView::Hold,
        _ if MOVE_ORDERS.contains(&id) => OrderView::Move {
            x: current.position.0.into(),
            y: current.position.1.into(),
        },
        _ if ATTACK_ORDERS.contains(&id) && current.at_unit => OrderView::Attack,
        _ if IDLE_ORDERS.contains(&id) || idle.contains(&current.order) => OrderView::Idle,
        _ => OrderView::Busy,
    }
}

#[cfg(test)]
mod test {
    use super::*;

    const IDLE: [OrderId; 2] = [order::PLAYER_GUARD, order::GUARD];

    fn step(order: OrderId, position: (i16, i16)) -> Step {
        Step {
            order,
            position,
            at_unit: false,
        }
    }

    fn doing(current: Step, queued: &[Step]) -> OrderView {
        view_of(current, queued, IDLE)
    }

    const FIGHTING: Step = Step {
        order: order::ATTACK_UNIT,
        position: (480, 590),
        at_unit: true,
    };

    #[test]
    fn a_unit_fighting_on_an_attack_move_is_still_attack_moving() {
        assert_eq!(
            doing(FIGHTING, &[step(order::ATTACK_MOVE, (100, 200))]),
            OrderView::AttackMove { x: 100, y: 200 }
        );
    }

    #[test]
    fn a_carrier_reaver_and_medic_attack_move_are_attack_moves() {
        for id in [0x38, 0x3d, 0xb1] {
            assert_eq!(
                doing(step(OrderId(id), (10, 20)), &[]),
                OrderView::AttackMove { x: 10, y: 20 },
                "{id:#x}"
            );
        }
    }

    #[test]
    fn a_unit_fighting_on_patrol_is_still_patrolling() {
        let legs = [
            step(order::PATROL, (100, 200)),
            step(order::PATROL, (300, 400)),
        ];
        assert_eq!(
            doing(legs[0], &legs[1..]),
            OrderView::Patrol { x: 100, y: 200 }
        );
        assert_eq!(doing(FIGHTING, &legs), OrderView::Patrol { x: 100, y: 200 });
    }

    #[test]
    fn every_step_of_gathering_is_gathering() {
        for id in [0x4f, 0x50, 0x55, 0x56, 0x57, 0x5a] {
            assert_eq!(
                doing(step(OrderId(id), (900, 900)), &[]),
                OrderView::GatherMinerals,
                "{id:#x}"
            );
        }
        for id in [0x51, 0x52, 0x53, 0x54] {
            assert_eq!(
                doing(step(OrderId(id), (900, 900)), &[]),
                OrderView::GatherGas,
                "{id:#x}"
            );
        }
    }

    #[test]
    fn holds_moves_and_attacks() {
        for id in HOLD_ORDERS {
            assert_eq!(
                doing(step(OrderId(id), (0, 0)), &[]),
                OrderView::Hold,
                "{id:#x}"
            );
        }
        assert_eq!(
            doing(step(order::MOVE, (70, 80)), &[]),
            OrderView::Move { x: 70, y: 80 }
        );
        assert_eq!(doing(FIGHTING, &[]), OrderView::Attack);
    }

    #[test]
    fn a_unit_waiting_for_an_order_is_idle_and_one_on_any_other_is_busy() {
        for id in [order::GUARD, order::PLAYER_GUARD, order::STOP] {
            assert_eq!(doing(step(id, (5, 5)), &[]), OrderView::Idle, "{id:?}");
        }
        assert_eq!(doing(step(order::TRAIN, (5, 5)), &[]), OrderView::Busy);
    }
}
