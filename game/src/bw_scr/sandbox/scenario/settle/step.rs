//! The command each goal is given, and how each is told to be reached or given up.

use super::command::{build_addon, right_click};
use super::goal::{Goal, Nuke, Outcome, Task, Waits};
use super::hold::{Done, Timer, cut_short, set_trained_hit_points};
use super::place::{
    addon_place, addon_place_explored, addon_place_taken, addon_place_tiles_refused,
    building_place, clear_place, place_ready,
};
use super::unit_state::{
    CLOAK_ENERGY, CLOAKED_FADED, CLOAKING_FIELD, PERSONNEL_CLOAKING, STIM_PACKS, is_idle,
    is_loaded, may_use_tech, nearest_resource, unfinished_at,
};
use super::{ADDON_RETRY_STEPS, ADDON_TRIES, POWER_STEPS, command};
use crate::bw_scr::BwScr;
use crate::bw_scr::sandbox::orders::{self, UnitOrder};
use crate::sandbox_scenario::Carried;
use bw_dat::{Unit, order, unit as unit_id};
use std::collections::HashMap;

/// Gives `task` the command it is due, if any, and says whether its goal is reached or can't be.
pub(super) unsafe fn step_task(
    bw: &BwScr,
    task: &mut Task,
    unit: Unit,
    steps: u32,
    waits: &Waits,
    larvae: &HashMap<usize, u8>,
    done: &mut Done,
) -> Option<Outcome> {
    if waits.holds(task) {
        return None;
    }
    unsafe {
        let refused = |result: Result<(), orders::OrderRefused>| match result {
            Ok(()) => None,
            Err(e) => {
                debug!("Sandbox scenario: settling unit {}: {e:?}", task.index);
                Some(Outcome::GivenUp("the command was refused"))
            }
        };
        match task.goal {
            Goal::Burrow => match task.phase {
                0 => {
                    task.phase = 1;
                    refused(orders::command_unit(bw, unit, &[command::BURROW, 0]))
                }
                _ if unit.is_burrowed() && unit.order() == order::BURROWED => {
                    Some(Outcome::Reached)
                }
                _ if unit.order() != order::BURROW && unit.order() != order::BURROWED => {
                    Some(Outcome::GivenUp("the unit didn't take the burrow command"))
                }
                _ => None,
            },
            Goal::Load { transport } => {
                let Some(transport_unit) = transport.unit(bw) else {
                    return Some(Outcome::GivenUp("the transport is gone"));
                };
                match task.phase {
                    0 => {
                        task.phase = 1;
                        refused(right_click(bw, unit, transport_unit))
                    }
                    _ if unit.in_transport() || unit.in_bunker() || is_loaded(bw, unit) => {
                        Some(Outcome::Reached)
                    }
                    _ if unit.order() != order::ENTER_TRANSPORT => {
                        Some(Outcome::GivenUp("the unit didn't take the load"))
                    }
                    _ => None,
                }
            }
            Goal::Return { x, y } => {
                let position = unit.position();
                let here = (position.x - x).abs() <= 1 && (position.y - y).abs() <= 1;
                match task.phase {
                    _ if here && is_idle(unit) => Some(Outcome::Reached),
                    0 => {
                        task.phase = 1;
                        refused(orders::order_unit(bw, unit, UnitOrder::Move { x, y }))
                    }
                    _ => None,
                }
            }
            Goal::Lift { x, y } => match task.phase {
                0 => {
                    task.phase = 1;
                    let position = unit.position();
                    let mut lift = vec![command::LIFT];
                    lift.extend_from_slice(&position.x.to_le_bytes());
                    lift.extend_from_slice(&position.y.to_le_bytes());
                    refused(orders::command_unit(bw, unit, &lift))
                }
                1 if !unit.is_landed_building() && unit.order() != order::LIFTOFF => {
                    task.phase = 2;
                    refused(orders::order_unit(bw, unit, UnitOrder::Move { x, y }))
                }
                1 if unit.is_landed_building() && unit.order() != order::LIFTOFF => {
                    Some(Outcome::GivenUp("the building didn't lift off"))
                }
                2 => {
                    let position = unit.position();
                    let here = (position.x - x).abs() <= 1 && (position.y - y).abs() <= 1;
                    // A building made away from where it flies is on its way while it moves.
                    if !is_idle(unit) {
                        task.progressed_at = steps;
                    }
                    (here && is_idle(unit)).then_some(Outcome::Reached)
                }
                _ => None,
            },
            Goal::Addon {
                addon,
                index,
                frames_left,
                nuke,
            } => match task.phase {
                // A unit standing where the addon goes, or on the building, may yet move off; the
                // command isn't given while one does, as the game would refuse it and tell the
                // player so.
                0 if let Some(blocker) = addon_place_taken(bw, unit, addon) => {
                    if steps.is_multiple_of(ADDON_RETRY_STEPS) {
                        let cleared = clear_place(bw, unit, addon_place(unit, addon));
                        done.cleared.extend(cleared);
                        debug!(
                            "Sandbox scenario: settling unit {}: its addon's place is taken by a \
                             {:?} at {:?}",
                            task.index,
                            blocker.id(),
                            blocker.position(),
                        );
                    }
                    None
                }
                // The game refuses a building where its owner hasn't explored, and the units just
                // made may not have explored around them yet.
                0 if !addon_place_explored(bw, unit, addon) => None,
                // Creep can't be built on by Terran, and the creep of a Zerg building may yet
                // recede from where the addon goes.
                0 if addon_place_tiles_refused(bw, unit, addon) => {
                    if steps.is_multiple_of(ADDON_RETRY_STEPS) {
                        debug!(
                            "Sandbox scenario: settling unit {}: its addon's tiles are refused",
                            task.index,
                        );
                    }
                    None
                }
                0 => {
                    task.phase = 1;
                    task.tries += 1;
                    refused(build_addon(bw, unit, addon))
                }
                1 => {
                    let building = unit
                        .addon()
                        .or_else(|| {
                            unit.is_building_addon()
                                .then(|| unit.currently_building())?
                        })
                        .filter(|x| x.id() == addon);
                    let Some(built) = building else {
                        let placing = unit.order() == order::PLACE_ADDON;
                        if !placing && steps.is_multiple_of(ADDON_RETRY_STEPS) {
                            if task.tries >= ADDON_TRIES {
                                return Some(Outcome::GivenUp("the game refused the addon"));
                            }
                            task.phase = 0;
                        }
                        return None;
                    };
                    if let Some(frames_left) = frames_left {
                        done.set_build_time(built, frames_left);
                        done.built.push((index, built));
                        return Some(Outcome::Reached);
                    }
                    if built.is_completed() && unit.addon() == Some(built) {
                        debug!(
                            "Sandbox scenario: settling unit {}: addon built at step {steps} \
                             after {} tries",
                            task.index, task.tries,
                        );
                        done.built.push((index, built));
                        task.phase = 2;
                        return None;
                    }
                    // At full hit points, so that it isn't shown burning as it completes: the game
                    // adds the flames of a damaged building then, from what it has built up so far.
                    (**built).flingy.hitpoints = built.id().hitpoints();
                    cut_short(built);
                    None
                }
                2 if nuke == Nuke::None => Some(Outcome::Reached),
                2 => {
                    let silo = unit.addon()?;
                    task.phase = 3;
                    let mut train = vec![command::TRAIN];
                    train.extend_from_slice(&unit_id::NUCLEAR_MISSILE.0.to_le_bytes());
                    refused(orders::command_unit(bw, silo, &train))
                }
                _ => {
                    let silo = unit.addon()?;
                    if silo.has_nuke() {
                        return Some(Outcome::Reached);
                    }
                    cut_short(silo);
                    let missile = Unit::from_ptr((**silo).unit_specific2.nuke_silo.nuke);
                    if let (Some(missile), Nuke::Building(frames_left)) = (missile, nuke) {
                        done.set_build_time(missile, frames_left);
                        return Some(Outcome::Reached);
                    }
                    if let Some(missile) = missile {
                        cut_short(missile);
                    }
                    None
                }
            },
            Goal::Hangar { count } => {
                let held = unit.fighter_amount();
                if held >= u32::from(count) {
                    return Some(Outcome::Reached);
                }
                if held as u8 != task.phase {
                    task.phase = held as u8;
                }
                let queued = (0..5)
                    .filter(|&i| unit.nth_queued_unit(i).is_some())
                    .count() as u32;
                if held + queued < u32::from(count)
                    && queued < 5
                    && let Some(outcome) =
                        refused(orders::command_unit(bw, unit, &[command::TRAIN_FIGHTER]))
                {
                    return Some(outcome);
                }
                // The Interceptor or Scarab in training is a unit of its own, the target of the
                // hangar's training order, which counts its own build time down.
                if unit.secondary_order() == order::TRAIN_FIGHTER
                    && let Some(child) = unit.currently_building()
                {
                    cut_short(child);
                }
                None
            }
            Goal::Carry {
                kind,
                x,
                y,
                walk_back,
            } => {
                let carrying = match kind {
                    Carried::Minerals => unit.is_carrying_minerals(),
                    Carried::Gas => unit.is_carrying_gas(),
                };
                match task.phase {
                    0 => {
                        task.phase = 1;
                        let Some(resource) = nearest_resource(bw, unit, kind) else {
                            return Some(Outcome::GivenUp("there is nothing to gather from"));
                        };
                        refused(orders::order_unit(bw, unit, UnitOrder::Gather(resource)))
                    }
                    // Stopped, as it would take what it carries home before its next goal starts.
                    1 if carrying && !walk_back => {
                        refused(orders::command_unit(bw, unit, &[command::STOP, 0]))
                            .or(Some(Outcome::Reached))
                    }
                    1 if carrying => {
                        task.phase = 2;
                        refused(orders::order_unit(bw, unit, UnitOrder::Move { x, y }))
                    }
                    // One that stops short of its place, the way there taken by the workers
                    // standing at the minerals, is put there.
                    2 if is_idle(unit) => {
                        let position = unit.position();
                        let here = (position.x - x).abs() <= 2 && (position.y - y).abs() <= 2;
                        if !here {
                            bw.move_unit(unit, &crate::bw::Point { x, y });
                        }
                        Some(Outcome::Reached)
                    }
                    _ => None,
                }
            }
            Goal::Larvae { count } => {
                // Each Larva spawned is progress; the timer is cut short in `hold_larva_timers`.
                let has = larvae.get(&(*unit as usize)).copied().unwrap_or(0);
                task.phase = has;
                (has >= count).then_some(Outcome::Reached)
            }
            Goal::Morph { into, frames_left } => match task.phase {
                0 => {
                    task.phase = 1;
                    let building = unit.id().is_building();
                    let mut morph = vec![match building {
                        true => command::BUILDING_MORPH,
                        false => command::UNIT_MORPH,
                    }];
                    morph.extend_from_slice(&into.0.to_le_bytes());
                    refused(orders::command_unit(bw, unit, &morph))
                }
                // The game spends, and sets the time a morph takes, as the morph order first runs.
                _ if !unit.is_completed() && unit.first_queued_unit() == Some(into) => {
                    done.set_build_time(unit, frames_left);
                    Some(Outcome::Reached)
                }
                _ => None,
            },
            Goal::Construct {
                unit_type,
                x,
                y,
                frames_left,
                index,
                stand_in,
            } => match task.phase {
                0 if !place_ready(bw, unit, unit_type, (x, y), steps) => {
                    if steps.is_multiple_of(ADDON_RETRY_STEPS) {
                        let cleared = clear_place(bw, unit, building_place(unit_type, (x, y)));
                        done.cleared.extend(cleared);
                    }
                    None
                }
                // The game works out where its Pylons power only after the step that made them;
                // a building placed sooner is refused, and the person told it must be near one.
                0 if unit_type.require_psi() && steps < POWER_STEPS => None,
                0 => {
                    task.phase = 1;
                    let place = building_place(unit_type, (x, y));
                    let mut build = vec![
                        command::BUILD,
                        match unit.id() {
                            unit_id::DRONE => command::DRONE_BUILD,
                            unit_id::PROBE => command::PROBE_BUILD,
                            _ => command::SCV_BUILD,
                        },
                    ];
                    build.extend_from_slice(&(place.left as u16).to_le_bytes());
                    build.extend_from_slice(&(place.top as u16).to_le_bytes());
                    build.extend_from_slice(&unit_type.0.to_le_bytes());
                    refused(orders::command_unit(bw, unit, &build))
                }
                _ => {
                    let built = match stand_in {
                        // A stand-in is done with once the building stands: a Probe leaves it
                        // warping in by itself, and an SCV is erased from building it.
                        true => unfinished_at(bw, unit_type, (x, y), Some(unit.player())),
                        // A Drone becomes the building.
                        false if unit.id() == unit_type => Some(unit),
                        // An SCV builds it beside it.
                        false => unit
                            .target()
                            .filter(|_| unit.is_constructing_building())
                            .filter(|x| x.id() == unit_type && !x.is_completed()),
                    };
                    if let Some(building) = built {
                        done.set_build_time(building, frames_left);
                        if building != unit {
                            done.built.push((index, building));
                        }
                        return Some(Outcome::Reached);
                    }
                    // The game can refuse the place as the order runs: a Protoss building's before
                    // the Pylons' power is first worked out, or any building's when a unit walked
                    // into it after the command, as a worker gathering beside it may. The builder
                    // then stands idle, and is told again. A Drone on its way into a geyser has
                    // orders of its own.
                    let refused = matches!(
                        unit.order(),
                        order::GUARD | order::PLAYER_GUARD | order::NOTHING
                    );
                    if refused && steps.is_multiple_of(ADDON_RETRY_STEPS) {
                        if task.tries >= ADDON_TRIES {
                            return Some(Outcome::GivenUp("the game refused the building"));
                        }
                        debug!(
                            "Sandbox scenario: settling unit {}: the game refused its building, \
                             told again",
                            task.index,
                        );
                        task.tries += 1;
                        task.phase = 0;
                    }
                    None
                }
            },
            Goal::Train {
                queue,
                count,
                frames_left,
            } => match task.phase {
                0 => {
                    task.phase = 1;
                    for &unit_type in &queue[..usize::from(count)] {
                        let mut train = vec![command::TRAIN];
                        train.extend_from_slice(&unit_type.0.to_le_bytes());
                        if let Some(outcome) = refused(orders::command_unit(bw, unit, &train)) {
                            return Some(outcome);
                        }
                    }
                    None
                }
                // The first queued is made on the step after it is queued.
                _ => {
                    let child = unit
                        .currently_building()
                        .filter(|x| x.id() == queue[0] && !x.is_completed())?;
                    done.set_build_time(child, frames_left);
                    set_trained_hit_points(child, frames_left);
                    done.timers
                        .push((child, Timer::TrainedHitPoints(frames_left)));
                    Some(Outcome::Reached)
                }
            },
            Goal::Research {
                upgrade,
                id,
                frames_left,
            } => {
                let command = match upgrade {
                    true => command::UPGRADE,
                    false => command::RESEARCH,
                };
                if let Some(outcome) = refused(orders::command_unit(bw, unit, &[command, id])) {
                    return Some(outcome);
                }
                // Starting it sets its time at once.
                let started = match upgrade {
                    true => unit.upgrade_in_progress().map(|x| x.0),
                    false => unit.tech_in_progress().map(|x| x.0),
                };
                if started != Some(u16::from(id)) {
                    return Some(Outcome::GivenUp("the research didn't start"));
                }
                (**unit).unit_specific.building.research_time_remaining = frames_left;
                done.timers.push((unit, Timer::Research(frames_left)));
                Some(Outcome::Reached)
            }
            Goal::Stim { timer } => {
                if !may_use_tech(bw, unit, STIM_PACKS) {
                    return Some(Outcome::GivenUp("its owner hasn't Stim Packs"));
                }
                // Stimming costs 10 hit points, which the game refuses below 11; the saved ones are
                // set again once settled.
                (**unit).flingy.hitpoints = unit.id().hitpoints();
                // The game draws the stim's sound from the synced RNG.
                let rng = crate::bw_scr::sandbox::SyncedRngEnabled::new(&bw.enable_rng);
                let result = orders::command_unit(bw, unit, &[command::STIM]);
                drop(rng);
                if let Some(outcome) = refused(result) {
                    return Some(outcome);
                }
                if (**unit).stim_timer == 0 {
                    return Some(Outcome::GivenUp("the unit didn't stim"));
                }
                (**unit).stim_timer = timer;
                done.timers.push((unit, Timer::Stim(timer)));
                Some(Outcome::Reached)
            }
            Goal::Cloak => match task.phase {
                0 => {
                    let tech = match unit.id() {
                        unit_id::WRAITH | unit_id::TOM_KAZANSKY => CLOAKING_FIELD,
                        _ => PERSONNEL_CLOAKING,
                    };
                    if !may_use_tech(bw, unit, tech) {
                        return Some(Outcome::GivenUp("its owner hasn't its cloaking"));
                    }
                    task.phase = 1;
                    // Cloaking costs energy the unit may not have; the saved energy is set again
                    // once settled.
                    (**unit).energy = (**unit).energy.max(CLOAK_ENERGY);
                    refused(orders::command_unit(bw, unit, &[command::CLOAK, 0]))
                }
                // Cloaked once its fade out ends.
                _ if (**unit).flags & CLOAKED_FADED == CLOAKED_FADED => Some(Outcome::Reached),
                _ if unit.secondary_order().0 != super::super::capture::CLOAK_ORDER => {
                    Some(Outcome::GivenUp("the unit didn't cloak"))
                }
                _ => None,
            },
        }
    }
}
