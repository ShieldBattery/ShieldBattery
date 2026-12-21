//! What the settle keeps from changing while its steps run: the cheat that lifts tech requirements,
//! the timers to the next Larva and the next creep spread, and the timers the tasks set.

use super::goal::Goal;
use super::{NO_TECH_REQUIREMENTS, Settle};
use crate::bw::Bw;
use crate::bw_scr::BwScr;
use bw_dat::Unit;
use std::collections::HashMap;

/// Turns the cheat that lifts tech requirements on again if the settle turned it on and a step has
/// cleared it since: the game can clear the cheat flags as it runs a step.
pub(super) unsafe fn hold_no_tech_requirements(bw: &BwScr, settle: &Settle) {
    if !settle.lifted_requirements {
        return;
    }
    let Some(flags) = bw.sandbox.cheat_flags else {
        return;
    };
    unsafe {
        let value = flags.resolve();
        if value & NO_TECH_REQUIREMENTS == 0 {
            debug!(
                "Sandbox scenario: the cheat flags were cleared ({value:#010x}) by step {}; no \
                 tech requirements turned on again",
                settle.steps,
            );
            flags.write(value | NO_TECH_REQUIREMENTS);
        }
    }
}

/// The timer the game counts down to a Hatchery's next Larva, from where it starts once one spawns.
const LARVA_TIMER_FULL: u8 = 37;

/// Cuts short the timer to the next Larva of each Hatchery, Lair or Hive still short of the Larvae
/// it was saved with, and holds it full for the others (see the docs of the settle module).
pub(super) unsafe fn hold_larva_timers(bw: &BwScr, settle: &Settle, larvae: &HashMap<usize, u8>) {
    for task in &settle.tasks {
        let Goal::Larvae { count } = task.goal else {
            continue;
        };
        let Some(unit) = (unsafe { task.unit.unit(bw) }) else {
            continue;
        };
        let has = larvae.get(&(*unit as usize)).copied().unwrap_or(0);
        let short = task.outcome.is_none() && has < count;
        unsafe {
            (**unit).unit_specific.building.larva_timer = match short {
                true => 0,
                false => LARVA_TIMER_FULL,
            };
        }
    }
}

/// Keeps every building that spreads creep from spreading it on the next step: the game counts its
/// timer down and spreads the creep once it is 0. A building just made counts it down twice on its
/// first step, as the order that starts its spreading runs the spreading in the same step.
pub(super) unsafe fn hold_creep_spread(bw: &BwScr) {
    unsafe {
        for unit in bw.active_units() {
            // A Hatchery morphing to a Lair spreads creep as it morphs.
            if !crate::bw_scr::sandbox::CREEP_SPREADING.contains(&unit.id())
                || !unit.is_completed_or_morphing_to_higher_tier()
            {
                continue;
            }
            let building = &mut (**unit).unit_specific.building;
            building.creep_spread_cooldown = building.creep_spread_cooldown.max(2);
        }
    }
}

/// What a step's tasks built that the settle keeps, and the timers they set, until the settle keeps
/// them by tag before the next step.
#[derive(Default)]
pub(super) struct Done {
    /// The units built for the scenario's units, by their index.
    pub(super) built: Vec<(u32, Unit)>,
    pub(super) timers: Vec<(Unit, Timer)>,
    /// The units told to move off the place of a building or an addon, to be put back where they
    /// were saved once settled.
    pub(super) cleared: Vec<Unit>,
}

impl Done {
    /// Sets the frames left until `unit`, unfinished, is done, and keeps it to be set again after
    /// each later step.
    pub(super) unsafe fn set_build_time(&mut self, unit: Unit, frames_left: u16) {
        unsafe {
            (**unit).remaining_build_time = frames_left;
        }
        self.timers.push((unit, Timer::Build(frames_left)));
    }
}

/// A timer of the game's a task set, which the settle's later steps count down, so it is set again
/// after each.
#[derive(Copy, Clone, Debug)]
pub(super) enum Timer {
    /// The frames left until the unit is done.
    Build(u16),
    /// The hit points of a unit being trained with this many frames left, which grow with them.
    TrainedHitPoints(u16),
    /// The frames left until the building's research is done.
    Research(u16),
    /// The unit's stim timer.
    Stim(u8),
}

/// Sets each timer the tasks set again, on the units still alive (see [`Timer`]).
pub(super) unsafe fn set_timers_again(bw: &BwScr, settle: &Settle) {
    for &(tag, timer) in &settle.timers {
        unsafe {
            let Some(unit) = tag.unit(bw) else {
                continue;
            };
            match timer {
                Timer::Build(frames_left) => (**unit).remaining_build_time = frames_left,
                Timer::TrainedHitPoints(frames_left) => set_trained_hit_points(unit, frames_left),
                Timer::Research(frames_left) => {
                    (**unit).unit_specific.building.research_time_remaining = frames_left
                }
                Timer::Stim(timer) => (**unit).stim_timer = timer,
            }
        }
    }
}

/// Sets the hit points of `unit`, being trained, to what the game has built up for it with
/// `frames_left` frames to go: a tenth of its most at the start, and the gain the game gives it
/// each frame since.
pub(super) unsafe fn set_trained_hit_points(unit: Unit, frames_left: u16) {
    let unit_type = unit.id();
    let max = unit_type.hitpoints().max(1);
    let build_time = unit_type.build_time().max(1) as i32;
    let start = max / 10;
    let gain = ((build_time - 1 + max - start) / build_time).max(1);
    let built = (build_time - i32::from(frames_left)).max(0);
    unsafe {
        (**unit).flingy.hitpoints = (start + gain * built).min(max);
    }
}

/// Cuts the time left building or training at `unit` short, so its next step finishes it.
pub(super) unsafe fn cut_short(unit: Unit) {
    unsafe {
        let raw = *unit;
        if (*raw).remaining_build_time > 1 {
            (*raw).remaining_build_time = 1;
        }
    }
}
