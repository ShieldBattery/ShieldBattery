//! Moving the settle on by one step: each task is given the command it is due, and what the step
//! built is kept.

use super::super::alive;
use super::goal::{Goal, Outcome, Task, Waits};
use super::hold::{
    Done, hold_creep_spread, hold_larva_timers, hold_no_tech_requirements, set_timers_again,
};
use super::step::step_task;
use super::unit_state::unfinished_at;
use super::{STALL_STEPS, Settle};
use crate::bw_scr::BwScr;
use crate::bw_scr::sandbox::unit_upgrades::UnitKey;
use bw_dat::{Unit, unit as unit_id};
use std::collections::HashMap;

/// The unit of `task` if it lives, noting the type it has: a unit that morphs, or a Drone that
/// becomes its building, is the same unit.
unsafe fn resolve_task(task: &mut Task) -> Option<Unit> {
    let unit = unsafe { alive(task.unit)? };
    task.unit_type = unit.id();
    Some(unit)
}

/// Moves every task on by what the last step did, giving the next command where one is due.
pub(super) unsafe fn advance(bw: &BwScr, settle: &mut Settle<'_>) {
    unsafe {
        let pending = |of: fn(&Task) -> Option<UnitKey>| -> Vec<UnitKey> {
            settle
                .tasks
                .iter()
                .filter(|x| x.outcome.is_none())
                .filter_map(of)
                .collect()
        };
        let waits = Waits {
            loads: pending(|x| match x.goal {
                Goal::Load { transport } => Some(transport),
                _ => None,
            }),
            lifting: settle
                .tasks
                .iter()
                .any(|x| matches!(x.goal, Goal::Lift { .. }) && x.outcome.is_none() && x.phase < 2),
        };
        let steps = settle.steps;
        let larvae = match settle
            .tasks
            .iter()
            .any(|x| matches!(x.goal, Goal::Larvae { .. }))
        {
            true => super::super::capture::larvae_by_hatchery(bw),
            false => HashMap::new(),
        };
        hold_no_tech_requirements(bw, settle);
        hold_larva_timers(settle, &larvae);
        set_timers_again(settle);
        hold_creep_spread(bw);
        let mut done = Done::default();
        // The units with a goal not done yet: their later goals wait on it (see `Goal::rank`).
        let mut busy: Vec<UnitKey> = Vec::new();
        for task in settle.tasks.iter_mut().filter(|x| x.outcome.is_none()) {
            if busy.contains(&task.unit) {
                task.progressed_at = steps;
                continue;
            }
            let Some(unit) = resolve_task(task) else {
                // A Drone building an Extractor is gone into it: the geyser became the building.
                if let Goal::Construct {
                    unit_type: unit_id::EXTRACTOR,
                    x,
                    y,
                    frames_left,
                    index,
                    ..
                } = task.goal
                    && task.phase > 0
                    && let Some(extractor) = unfinished_at(bw, unit_id::EXTRACTOR, (x, y), None)
                {
                    done.set_build_time(extractor, frames_left);
                    done.built.push((index, extractor));
                    task.outcome = Some(Outcome::Reached);
                    continue;
                }
                task.outcome = Some(Outcome::GivenUp("the unit is gone"));
                continue;
            };
            let before = task.phase;
            let outcome = step_task(bw, task, unit, steps, &waits, &larvae, &mut done);
            if task.phase != before || waits.holds(task) {
                task.progressed_at = steps;
            }
            task.outcome = outcome.or_else(|| {
                (steps.saturating_sub(task.progressed_at) > STALL_STEPS)
                    .then_some(Outcome::GivenUp("it made no progress"))
            });
            if task.outcome == Some(Outcome::GivenUp("it made no progress")) {
                debug!(
                    "Sandbox: settling unit {}: stalled in phase {} as a {:?} at {:?} \
                     with order {:?}",
                    task.index,
                    task.phase,
                    unit.id(),
                    unit.position(),
                    unit.order(),
                );
            }
            if task.outcome.is_none() {
                busy.push(task.unit);
            }
        }
        // Kept by key: a unit's address names whatever its slot holds after a step.
        for unit in done.cleared {
            let key = UnitKey::of(unit);
            if !settle.cleared.contains(&key) {
                settle.cleared.push(key);
            }
        }
        for (unit, timer) in done.timers {
            settle.timers.push((UnitKey::of(unit), timer));
        }
        for (index, built) in done.built {
            let key = UnitKey::of(built);
            settle.made.insert(index, key);
            let Some(kept) = settle.units.get(index as usize) else {
                continue;
            };
            // A unit the settle builds isn't made with what was cast on the units made, nor with
            // the upgrades of their own.
            super::super::rebuild::set_marks(bw, built, kept, settle.players);
            // One that is an addon starts what it researches once it is complete.
            let started = settle
                .tasks
                .iter()
                .any(|x| x.unit == key && matches!(x.goal, Goal::Research { .. }));
            if let Some(research) = kept.state.research
                && built.is_completed()
                && !started
            {
                settle.tasks.push(Task {
                    unit: key,
                    unit_type: built.id(),
                    index,
                    goal: Goal::Research {
                        upgrade: research.upgrade,
                        id: research.id,
                        frames_left: research.frames_left,
                    },
                    phase: 0,
                    progressed_at: steps,
                    tries: 0,
                    outcome: None,
                    home: None,
                });
            }
        }
    }
}
