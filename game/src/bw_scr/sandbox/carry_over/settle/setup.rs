//! Starting a settle: what is raised for it, and the tasks made from the units that are to reach
//! their states.

use std::collections::BTreeMap;

use bw_dat::Unit;

use super::super::rebuild::Players;
use super::advance::advance;
use super::goal::{Goal, Task, Wanted, WantedGoal};
use super::{NO_TECH_REQUIREMENTS, Settle};
use crate::bw::Bw;
use crate::bw_scr::BwScr;
use crate::bw_scr::sandbox::is_dying_or_erased;
use crate::bw_scr::sandbox::unit_upgrades::UnitKey;
use crate::sandbox_position::KeptUnit;

/// Starts bringing the units `wanted` names to their states, issuing the first command of each.
///
/// Must run between logic steps.
pub(in crate::bw_scr::sandbox::carry_over) unsafe fn begin<'a>(
    bw: &BwScr,
    units: &'a [KeptUnit],
    players: &'a Players,
    made: &BTreeMap<u32, Unit>,
    wanted: Vec<Wanted>,
) -> Settle<'a> {
    unsafe {
        let game = bw_dat::Game::from_ptr(bw.game());
        let alliances = (0..8u8)
            .flat_map(|a| (0..8u8).map(move |b| (a, b)))
            .map(|(a, b)| (**game).alliances[usize::from(a)][usize::from(b)])
            .collect();
        for a in 0..8u8 {
            for b in 0..8u8 {
                game.set_alliance(a, b, true);
            }
        }
        let mut resources = Vec::new();
        let mut supply = Vec::new();
        for player in players.ids() {
            let (minerals, gas) = (game.minerals(player), game.gas(player));
            resources.push((player, minerals, gas));
            game.set_minerals(player, minerals.max(RESOURCES_WHILE_SETTLING));
            game.set_gas(player, gas.max(RESOURCES_WHILE_SETTLING));
            for race in [
                bw_dat::Race::Zerg,
                bw_dat::Race::Terran,
                bw_dat::Race::Protoss,
            ] {
                let (provided, max) = (
                    game.supply_provided(player, race),
                    game.supply_max(player, race),
                );
                supply.push((player, race, provided, max));
                game.set_supply_provided(player, race, provided.max(SUPPLY_WHILE_SETTLING));
                game.set_supply_max(player, race, max.max(SUPPLY_WHILE_SETTLING));
            }
        }
        let mut amounts = Vec::new();
        for unit in bw.active_units() {
            if unit.id().is_resource_container() && !is_dying_or_erased(unit) {
                let amount = unit.resource_amount();
                amounts.push((UnitKey::of(unit), amount));
                (**unit).unit_specific2.resource.amount = amount.max(AMOUNT_WHILE_SETTLING);
            }
        }
        let lifted_requirements = match bw.sandbox.cheat_flags {
            Some(flags) if flags.resolve() & NO_TECH_REQUIREMENTS == 0 => {
                flags.write(flags.resolve() | NO_TECH_REQUIREMENTS);
                true
            }
            _ => false,
        };
        let made: BTreeMap<u32, UnitKey> = made
            .iter()
            .map(|(&index, &unit)| (index, UnitKey::of(unit)))
            .collect();
        let index_of = |unit: Unit| {
            let key = UnitKey::of(unit);
            made.iter().find(|x| *x.1 == key).map_or(u32::MAX, |x| *x.0)
        };
        let mut tasks = Vec::new();
        let mut transports: BTreeMap<u32, Unit> = BTreeMap::new();
        for wanted in wanted {
            let unit = wanted.unit;
            let goal = match wanted.goal {
                WantedGoal::Burrow => Goal::Burrow,
                WantedGoal::Load { transport } => {
                    transports.insert(index_of(transport), transport);
                    Goal::Load {
                        transport: UnitKey::of(transport),
                    }
                }
                WantedGoal::Lift { x, y } => Goal::Lift { x, y },
                WantedGoal::Addon {
                    addon,
                    frames_left,
                    nuke,
                } => Goal::Addon {
                    addon,
                    index: wanted.index,
                    frames_left,
                    nuke,
                },
                WantedGoal::Hangar { count } => Goal::Hangar { count },
                WantedGoal::Carry { kind, x, y } => Goal::Carry {
                    kind,
                    x,
                    y,
                    walk_back: true,
                },
                WantedGoal::Larvae { count } => Goal::Larvae { count },
                WantedGoal::Morph { into, frames_left } => Goal::Morph { into, frames_left },
                WantedGoal::Construct {
                    unit_type,
                    x,
                    y,
                    frames_left,
                    stand_in,
                } => Goal::Construct {
                    unit_type,
                    x,
                    y,
                    frames_left,
                    index: wanted.index,
                    stand_in,
                },
                WantedGoal::Train {
                    queue,
                    count,
                    frames_left,
                } => Goal::Train {
                    queue,
                    count,
                    frames_left,
                },
                WantedGoal::Research {
                    upgrade,
                    id,
                    frames_left,
                } => Goal::Research {
                    upgrade,
                    id,
                    frames_left,
                },
                WantedGoal::Stim { timer } => Goal::Stim { timer },
                WantedGoal::Cloak => Goal::Cloak,
            };
            let index = match goal {
                // The index of what is built is in the goal; the unit acting is its builder, or
                // stands in for one, and is none of the units.
                Goal::Construct {
                    stand_in: true,
                    index,
                    ..
                } => index,
                Goal::Addon { .. } | Goal::Construct { .. } => index_of(unit),
                _ => wanted.index,
            };
            let home = match goal {
                // A passenger was made beside its transport.
                Goal::Load { .. } => {
                    let position = unit.position();
                    Some((position.x, position.y))
                }
                Goal::Lift { x, y } | Goal::Carry { x, y, .. } => Some((x, y)),
                Goal::Burrow
                | Goal::Addon { .. }
                | Goal::Hangar { .. }
                | Goal::Return { .. }
                | Goal::Larvae { .. }
                | Goal::Morph { .. }
                | Goal::Train { .. }
                | Goal::Research { .. }
                | Goal::Stim { .. }
                | Goal::Cloak => None,
                // An SCV stands where it was building; a Drone becomes the building.
                Goal::Construct { .. } => {
                    let position = unit.position();
                    Some((position.x, position.y))
                }
            };
            tasks.push(Task {
                unit: UnitKey::of(unit),
                unit_type: unit.id(),
                index,
                goal,
                phase: 0,
                progressed_at: 0,
                tries: 0,
                outcome: None,
                home,
            });
        }
        for (index, transport) in transports {
            let position = transport.position();
            if !transport.id().is_building() {
                tasks.push(Task {
                    unit: UnitKey::of(transport),
                    unit_type: transport.id(),
                    index,
                    goal: Goal::Return {
                        x: position.x,
                        y: position.y,
                    },
                    phase: 0,
                    progressed_at: 0,
                    tries: 0,
                    outcome: None,
                    home: Some((position.x, position.y)),
                });
            }
        }
        // Each unit's goals are reached one after another (see `Goal::rank`).
        tasks.sort_by_key(|x| (x.index, x.goal.rank()));
        let moving_on: Vec<UnitKey> = tasks
            .iter()
            .filter(|x| matches!(x.goal, Goal::Load { .. } | Goal::Construct { .. }))
            .map(|x| x.unit)
            .collect();
        for task in &mut tasks {
            if let Goal::Carry { walk_back, .. } = &mut task.goal {
                *walk_back = !moving_on.contains(&task.unit);
            }
        }
        let mut settle = Settle {
            units,
            players,
            tasks,
            made,
            steps: 0,
            alliances,
            timers: Vec::new(),
            resources,
            supply,
            amounts,
            lifted_requirements,
            cleared: Vec::new(),
        };
        advance(bw, &mut settle);
        debug!(
            "Sandbox: bringing {} units to the states they were in",
            settle.tasks.len()
        );
        settle
    }
}

/// What the players are given to train with while settling, unless they have more.
const RESOURCES_WHILE_SETTLING: u32 = 100_000;
/// The supply, in the game's halves, the players have provided and may have of each race while
/// settling, unless they have more: room for what is trained, morphed or built on top of 200.
const SUPPLY_WHILE_SETTLING: u32 = 2 * 216;
/// What each of the map's resources holds while settling, unless it holds more: enough that no
/// worker mines one out.
const AMOUNT_WHILE_SETTLING: u16 = 1000;
