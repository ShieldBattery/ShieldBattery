//! What a unit is doing, as a player would have ordered it, read from the order it is carrying out
//! and those queued after it.
//!
//! A unit's orders are the steps the game breaks an order into, not the order given: an attack-move
//! that meets an enemy becomes an attack on it with the attack-move queued after, a patrol is one
//! leg with the way back queued, and a worker gathering walks through a cycle of moving to the
//! resource, waiting for it, mining it and returning its cargo. Given back as they are, those steps
//! would end where the order was meant to go on, so a scenario saves the order the steps belong to,
//! and the rebuilt unit is given that order.

use bw_dat::OrderId;

use crate::sandbox_scenario::ScenarioOrder;

/// One of a unit's orders, with what it targets.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct OrderStep {
    pub order: OrderId,
    /// The map pixel it is aimed at.
    pub position: (i16, i16),
    /// The scenario index of the unit it targets, when that unit is saved too.
    pub target: Option<u32>,
}

/// A unit's orders, as far as telling what it was ordered to do goes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UnitOrders {
    pub current: OrderStep,
    /// The orders queued after the current one, first to run first.
    pub queued: Vec<OrderStep>,
    /// Where the unit stands.
    pub position: (i16, i16),
    /// For a worker, where the resource it gathers from stands, if it has one.
    pub harvest_target: Option<(i16, i16)>,
}

/// Orders that move on toward a point, attacking what they meet: a unit's attack-move, a Carrier's
/// and a Reaver's (their "fight" orders), a Medic's heal-move, and the AI's.
const ATTACK_MOVE_ORDERS: [OrderId; 5] = [
    OrderId(0x0e),
    OrderId(0x38),
    OrderId(0x3d),
    OrderId(0xb1),
    OrderId(0x9d),
];

/// Orders that hold a unit where it is: the general one, and those of Queens, Carriers, Reavers,
/// Medics and Infested Terrans.
const HOLD_ORDERS: [OrderId; 6] = [
    OrderId(0x6b),
    OrderId(0x6c),
    OrderId(0x39),
    OrderId(0x3e),
    OrderId(0xb2),
    OrderId(0x88),
];

/// Orders that move a unit to a point: the general one, a Carrier's and a Reaver's, and following
/// a unit, which is saved as a move to where the unit followed was.
const MOVE_ORDERS: [OrderId; 3] = [OrderId(0x06), OrderId(0x33), OrderId(0x31)];

/// Orders that attack one unit: the general ones (and while it is out of sight), the attack-unit
/// order, and a Carrier's and a Reaver's attack and move to attack.
const ATTACK_ORDERS: [OrderId; 7] = [
    OrderId(0x08),
    OrderId(0x09),
    OrderId(0x0a),
    OrderId(0x35),
    OrderId(0x36),
    OrderId(0x3b),
    OrderId(0x3c),
];

const PATROL: OrderId = OrderId(0x98);

/// The orders of a worker's gathering cycle, from Harvest to returning minerals, and the one that
/// interrupts it for shields to recharge.
fn is_harvest_order(order: OrderId) -> bool {
    (0x4f..=0x5b).contains(&order.0)
}

fn point((x, y): (i16, i16)) -> (i32, i32) {
    (i32::from(x), i32::from(y))
}

/// The order `orders` were given as (see the module's docs).
///
/// A patrol queued anywhere is the patrol, between its first leg's end and the next leg's, or the
/// unit's own position when only one leg is left. Otherwise an attack-move queued anywhere is the
/// attack-move. Otherwise the current order says it all: a step of gathering is gathering from the
/// worker's resource, a hold or a move is one, and an attack is one on the unit it targets when
/// that unit is saved too. Anything else, idle orders included, is no order.
pub fn intent(orders: &UnitOrders) -> ScenarioOrder {
    let all = || std::iter::once(&orders.current).chain(&orders.queued);
    let mut patrols = all().filter(|step| step.order == PATROL);
    if let Some(leg) = patrols.next() {
        let (x, y) = point(leg.position);
        let (return_x, return_y) = point(patrols.next().map_or(orders.position, |x| x.position));
        return ScenarioOrder::Patrol {
            x,
            y,
            return_x,
            return_y,
        };
    }
    if let Some(step) = all().find(|step| ATTACK_MOVE_ORDERS.contains(&step.order)) {
        let (x, y) = point(step.position);
        return ScenarioOrder::AttackMove { x, y };
    }
    let current = &orders.current;
    if is_harvest_order(current.order) {
        let (x, y) = point(orders.harvest_target.unwrap_or(current.position));
        return ScenarioOrder::Gather { x, y };
    }
    if HOLD_ORDERS.contains(&current.order) {
        return ScenarioOrder::Hold;
    }
    if MOVE_ORDERS.contains(&current.order) {
        let (x, y) = point(current.position);
        return ScenarioOrder::Move { x, y };
    }
    if ATTACK_ORDERS.contains(&current.order)
        && let Some(target) = current.target
    {
        return ScenarioOrder::AttackUnit { target };
    }
    ScenarioOrder::None
}

#[cfg(test)]
mod test {
    use super::*;
    use bw_dat::order;

    fn step(order: OrderId, position: (i16, i16)) -> OrderStep {
        OrderStep {
            order,
            position,
            target: None,
        }
    }

    fn unit(current: OrderStep, queued: Vec<OrderStep>) -> UnitOrders {
        UnitOrders {
            current,
            queued,
            position: (500, 600),
            harvest_target: None,
        }
    }

    #[test]
    fn an_attack_move_is_an_attack_move() {
        let orders = unit(step(order::ATTACK_MOVE, (100, 200)), vec![]);
        assert_eq!(
            intent(&orders),
            ScenarioOrder::AttackMove { x: 100, y: 200 }
        );
    }

    #[test]
    fn a_unit_fighting_on_an_attack_move_is_still_attack_moving() {
        let fighting = OrderStep {
            order: order::ATTACK_UNIT,
            position: (480, 590),
            target: Some(7),
        };
        let orders = unit(fighting, vec![step(order::ATTACK_MOVE, (100, 200))]);
        assert_eq!(
            intent(&orders),
            ScenarioOrder::AttackMove { x: 100, y: 200 }
        );
    }

    #[test]
    fn a_carrier_reaver_and_medic_attack_move_are_attack_moves() {
        for id in [0x38, 0x3d, 0xb1] {
            let orders = unit(step(OrderId(id), (10, 20)), vec![]);
            assert_eq!(
                intent(&orders),
                ScenarioOrder::AttackMove { x: 10, y: 20 },
                "{id:#x}"
            );
        }
    }

    #[test]
    fn a_patrol_is_one_leg_with_the_way_back_queued() {
        let orders = unit(
            step(order::PATROL, (100, 200)),
            vec![step(order::PATROL, (300, 400))],
        );
        assert_eq!(
            intent(&orders),
            ScenarioOrder::Patrol {
                x: 100,
                y: 200,
                return_x: 300,
                return_y: 400
            }
        );
    }

    #[test]
    fn a_patrol_with_one_leg_left_returns_to_the_unit() {
        let orders = unit(step(order::PATROL, (100, 200)), vec![]);
        assert_eq!(
            intent(&orders),
            ScenarioOrder::Patrol {
                x: 100,
                y: 200,
                return_x: 500,
                return_y: 600
            }
        );
    }

    #[test]
    fn a_unit_fighting_on_patrol_is_still_patrolling() {
        let fighting = OrderStep {
            order: order::ATTACK_UNIT,
            position: (480, 590),
            target: Some(3),
        };
        let orders = unit(
            fighting,
            vec![
                step(order::PATROL, (100, 200)),
                step(order::PATROL, (300, 400)),
            ],
        );
        assert_eq!(
            intent(&orders),
            ScenarioOrder::Patrol {
                x: 100,
                y: 200,
                return_x: 300,
                return_y: 400
            }
        );
    }

    #[test]
    fn every_step_of_gathering_is_gathering_from_the_workers_resource() {
        for id in [0x4f, 0x51, 0x53, 0x54, 0x55, 0x56, 0x57, 0x5a] {
            let mut orders = unit(step(OrderId(id), (900, 900)), vec![]);
            orders.harvest_target = Some((1008, 528));
            assert_eq!(
                intent(&orders),
                ScenarioOrder::Gather { x: 1008, y: 528 },
                "{id:#x}"
            );
        }
    }

    #[test]
    fn a_worker_without_its_resource_gathers_where_its_order_points() {
        let orders = unit(step(order::HARVEST, (1040, 520)), vec![]);
        assert_eq!(intent(&orders), ScenarioOrder::Gather { x: 1040, y: 520 });
    }

    #[test]
    fn holds_and_moves() {
        for id in [0x6b, 0x6c, 0x39, 0x3e, 0xb2, 0x88] {
            let orders = unit(step(OrderId(id), (0, 0)), vec![]);
            assert_eq!(intent(&orders), ScenarioOrder::Hold, "{id:#x}");
        }
        let orders = unit(step(order::MOVE, (70, 80)), vec![]);
        assert_eq!(intent(&orders), ScenarioOrder::Move { x: 70, y: 80 });
    }

    #[test]
    fn an_attack_on_a_saved_unit_is_an_attack_on_it() {
        let attack = OrderStep {
            order: order::ATTACK_UNIT,
            position: (1, 2),
            target: Some(12),
        };
        assert_eq!(
            intent(&unit(attack, vec![])),
            ScenarioOrder::AttackUnit { target: 12 }
        );
        let unsaved = OrderStep {
            target: None,
            ..attack
        };
        assert_eq!(intent(&unit(unsaved, vec![])), ScenarioOrder::None);
    }

    #[test]
    fn idle_and_unknown_orders_are_no_order() {
        for id in [
            order::GUARD,
            order::PLAYER_GUARD,
            order::STOP,
            order::NOTHING,
        ] {
            assert_eq!(
                intent(&unit(step(id, (5, 5)), vec![])),
                ScenarioOrder::None,
                "{id:?}"
            );
        }
    }
}
