//! Putting back what the settle changed: the units it gave up on, and the players' alliances,
//! resources, supply and cheat flags.

use std::collections::BTreeMap;

use bw_dat::Unit;

use super::super::{alive, clamp_i16};
use super::goal::{Goal, Outcome};
use super::{NO_TECH_REQUIREMENTS, Settle, command};
use crate::bw::{self, Bw};
use crate::bw_scr::BwScr;
use crate::bw_scr::sandbox::{WANTED_CHEAT_FLAGS, erase, orders};

/// Stops each unit whose goal was given up, or that was told off the place of something built, and
/// puts it back in its place, puts an SCV that builds back where it stood building (see the docs of
/// the settle module), and erases each builder made to stand in for one there is none of, whether
/// or not its building was started.
pub(super) unsafe fn put_back(bw: &BwScr, settle: &Settle<'_>) {
    unsafe {
        let stand_ins: Vec<Unit> = settle
            .tasks
            .iter()
            .filter(|x| matches!(x.goal, Goal::Construct { stand_in: true, .. }))
            .filter_map(|x| alive(x.unit))
            .collect();
        if !stand_ins.is_empty()
            && erase(bw, &stand_ins, "take the builders that stood in").is_none()
        {
            warn!("Sandbox: the builders made to stand in couldn't be erased");
        }
        put_back_cleared(bw, settle);
        for task in &settle.tasks {
            if matches!(task.goal, Goal::Construct { stand_in: true, .. }) {
                continue;
            }
            let (Some((x, y)), Some(unit)) = (task.home, alive(task.unit)) else {
                continue;
            };
            // An SCV that went on building as it walked around the building is put back where it
            // was, building still.
            if task.outcome == Some(Outcome::Reached)
                && matches!(task.goal, Goal::Construct { .. })
                && unit.id().is_worker()
            {
                bw.move_unit(unit, &bw::Point { x, y });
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
            // A building is moved only flying: a landed one stands where it was made.
            if later_reached || unit.is_landed_building() {
                continue;
            }
            stop_at(bw, unit, task.index, (x, y));
        }
    }
}

/// Stops `unit`, the unit `index`, and puts it at `(x, y)`.
unsafe fn stop_at(bw: &BwScr, unit: Unit, index: u32, (x, y): (i16, i16)) {
    unsafe {
        if let Err(e) = orders::command_unit(bw, unit, &[command::STOP, 0]) {
            debug!("Sandbox: unit {index} not stopped: {e:?}");
        }
        let from = unit.position();
        if (from.x, from.y) != (x, y) {
            bw.move_unit(unit, &bw::Point { x, y });
        }
    }
}

/// Puts each unit told to move off the place of something built back in its own, unless a goal of
/// its own moved it, which leaves it to that goal's own putting back.
unsafe fn put_back_cleared(bw: &BwScr, settle: &Settle<'_>) {
    unsafe {
        for &key in &settle.cleared {
            if settle.tasks.iter().any(|x| x.unit == key) {
                continue;
            }
            let index = settle.made.iter().find(|x| *x.1 == key).map(|x| *x.0);
            if let Some(unit) = alive(key)
                && let Some(index) = index
                && let Some(kept) = settle.units.get(index as usize)
            {
                stop_at(bw, unit, index, (clamp_i16(kept.x), clamp_i16(kept.y)));
            }
        }
    }
}

/// Puts back what the settle changed beyond the states. Returns the units made, by their index.
pub(super) unsafe fn finish(bw: &BwScr, settle: Settle<'_>) -> BTreeMap<u32, Unit> {
    unsafe {
        let game = bw_dat::Game::from_ptr(bw.game());
        for a in 0..8u8 {
            for b in 0..8u8 {
                let allied = settle.alliances[usize::from(a) * 8 + usize::from(b)];
                (**game).alliances[usize::from(a)][usize::from(b)] = allied;
            }
        }
        for &(player, minerals, gas) in &settle.resources {
            game.set_minerals(player, minerals);
            game.set_gas(player, gas);
        }
        for &(player, race, provided, max) in &settle.supply {
            game.set_supply_provided(player, race, provided);
            game.set_supply_max(player, race, max);
        }
        for &(key, amount) in &settle.amounts {
            if let Some(unit) = alive(key) {
                (**unit).unit_specific2.resource.amount = amount;
            }
        }
        // Left on if the person has No tech requirements on.
        if settle.lifted_requirements
            && let Some(flags) = bw.sandbox.cheat_flags
            && WANTED_CHEAT_FLAGS.load(std::sync::atomic::Ordering::Relaxed) & NO_TECH_REQUIREMENTS
                == 0
        {
            flags.write(flags.resolve() & !NO_TECH_REQUIREMENTS);
        }
        settle
            .made
            .iter()
            .filter_map(|(&index, &key)| Some((index, alive(key)?)))
            .collect()
    }
}
