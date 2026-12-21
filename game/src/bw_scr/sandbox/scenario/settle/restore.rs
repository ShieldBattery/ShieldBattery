//! Putting back what the settle changed: the units it gave up on, the players' alliances, supply
//! and the cheat flags, and every unit's saved state.

use super::super::rebuild::clamp_i16;
use super::goal::{Goal, Outcome};
use super::{NO_TECH_REQUIREMENTS, Settle, command};
use crate::bw::Bw;
use crate::bw_scr::BwScr;
use crate::bw_scr::sandbox::orders;
use bw_dat::Unit;
use std::collections::HashMap;

/// Stops each unit whose goal was given up, or that was told off the place of something built, and
/// puts it back where it is saved standing, puts an SCV that builds back where it is saved building
/// (see the docs of the settle module), and erases each builder made to stand in for one the
/// scenario has none of, whether or not its building was started.
pub(super) unsafe fn put_back(bw: &BwScr, settle: &Settle) {
    unsafe {
        let stand_ins: Vec<Unit> = settle
            .tasks
            .iter()
            .filter(|x| matches!(x.goal, Goal::Construct { stand_in: true, .. }))
            .filter_map(|x| x.unit.unit(bw))
            .collect();
        if !stand_ins.is_empty()
            && crate::bw_scr::sandbox::erase(bw, &stand_ins, "settle").is_none()
        {
            warn!("Sandbox scenario: the builders made to stand in couldn't be erased");
        }
        put_back_cleared(bw, settle);
        for task in &settle.tasks {
            if matches!(task.goal, Goal::Construct { stand_in: true, .. }) {
                continue;
            }
            let Some((x, y)) = task.home else {
                continue;
            };
            let Some(unit) = task.unit.unit(bw) else {
                continue;
            };
            // An SCV that went on building as it walked around the building is put back where it
            // was, building still.
            if task.outcome == Some(Outcome::Reached)
                && matches!(task.goal, Goal::Construct { .. })
                && unit.id().is_worker()
            {
                bw.move_unit(unit, &crate::bw::Point { x, y });
                continue;
            }
            if !matches!(task.outcome, Some(Outcome::GivenUp(_))) {
                continue;
            }
            // A later goal the unit reached, such as being loaded or burrowed, left it where it is
            // to be.
            let later_reached = settle.tasks.iter().any(|x| {
                x.unit == task.unit
                    && x.goal.rank() > task.goal.rank()
                    && x.outcome == Some(Outcome::Reached)
            });
            if later_reached {
                continue;
            }
            // A building is moved only flying: a landed one stands where it was made.
            if unit.is_landed_building() {
                continue;
            }
            if let Err(e) = orders::command_unit(bw, unit, &[command::STOP, 0]) {
                debug!("Sandbox scenario: unit {} not stopped: {e:?}", task.index);
            }
            let from = unit.position();
            if (from.x, from.y) != (x, y) {
                bw.move_unit(unit, &crate::bw::Point { x, y });
            }
            let to = unit.position();
            info!(
                "Sandbox scenario: unit {} given up as {:?}: put back from {:?} to {:?}",
                task.index,
                task.goal,
                (from.x, from.y),
                (to.x, to.y),
            );
        }
    }
}

/// Stops each unit told to move off the place of something built and puts it back where it is
/// saved standing, unless a goal of its own moved it, which leaves it to that goal's own putting
/// back.
unsafe fn put_back_cleared(bw: &BwScr, settle: &Settle) {
    unsafe {
        for &tag in &settle.cleared {
            if settle.tasks.iter().any(|x| x.unit == tag) {
                continue;
            }
            let Some(unit) = tag.unit(bw) else {
                continue;
            };
            let index = settle.made.iter().find(|x| *x.1 == tag).map(|x| *x.0);
            let Some(saved) =
                index.and_then(|i| settle.scenario.units.iter().find(|x| x.index == i))
            else {
                continue;
            };
            if let Err(e) = orders::command_unit(bw, unit, &[command::STOP, 0]) {
                debug!("Sandbox scenario: unit {} not stopped: {e:?}", saved.index);
            }
            bw.move_unit(
                unit,
                &crate::bw::Point {
                    x: clamp_i16(saved.x),
                    y: clamp_i16(saved.y),
                },
            );
        }
    }
}

/// Puts back what the settle changed beyond the states, and gives every unit its saved order.
pub(super) unsafe fn finish(bw: &BwScr, settle: Settle) {
    unsafe {
        let game = bw_dat::Game::from_ptr(bw.game());
        for a in 0..8u8 {
            for b in 0..8u8 {
                let allied = settle.alliances[usize::from(a) * 8 + usize::from(b)];
                (**game).alliances[usize::from(a)][usize::from(b)] = allied;
            }
        }
        for &(player, race, provided, max) in &settle.supply {
            game.set_supply_provided(player, race, provided);
            game.set_supply_max(player, race, max);
        }
        // Left on if the sandbox's own No tech requirements wants it.
        if settle.lifted_requirements
            && let Some(flags) = bw.sandbox.cheat_flags
            && crate::bw_scr::sandbox::cheat_setting().flags & NO_TECH_REQUIREMENTS == 0
        {
            flags.write(flags.resolve() & !NO_TECH_REQUIREMENTS);
        }
        let made: HashMap<u32, Unit> = settle
            .made
            .iter()
            .filter_map(|(&index, &tag)| Some((index, tag.unit(bw)?)))
            .collect();
        super::super::rebuild::after_settle(bw, settle.scenario, &settle.players, &made);
    }
}
