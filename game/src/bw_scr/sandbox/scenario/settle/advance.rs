//! Moving the settle on by one step: each task is given the command it is due, and what the step
//! built is kept.

use super::super::UnitTag;
use super::goal::{Goal, Outcome, Task, Waits};
use super::hold::{
    Done, hold_creep_spread, hold_larva_timers, hold_no_tech_requirements, set_timers_again,
};
use super::step::step_task;
use super::unit_state::unfinished_at;
use super::{STALL_STEPS, Settle};
use crate::bw_scr::BwScr;
use crate::sandbox_scenario::ResearchKind;
use bw_dat::{Unit, unit as unit_id};
use std::collections::HashMap;

/// The unit of `task` if it lives, noting the type it has: a unit that morphs, or a Drone that
/// becomes its building, is the same unit.
unsafe fn resolve_task(bw: &BwScr, task: &mut Task) -> Option<Unit> {
    let unit = unsafe { task.unit.unit(bw)? };
    task.unit_type = unit.id();
    Some(unit)
}

/// Moves every task on by what the last step did, giving the next command where one is due.
pub(super) unsafe fn advance(bw: &BwScr, settle: &mut Settle) {
    unsafe {
        let pending = |of: fn(&Task) -> Option<UnitTag>| -> Vec<UnitTag> {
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
        hold_larva_timers(bw, settle, &larvae);
        set_timers_again(bw, settle);
        hold_creep_spread(bw);
        let mut done = Done::default();
        // The units with a goal not done yet: their later goals wait on it (see `Goal::rank`).
        let mut busy: Vec<UnitTag> = Vec::new();
        for task in settle.tasks.iter_mut().filter(|x| x.outcome.is_none()) {
            if busy.contains(&task.unit) {
                task.progressed_at = steps;
                continue;
            }
            let Some(unit) = resolve_task(bw, task) else {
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
                    "Sandbox scenario: settling unit {}: stalled in phase {} as a {:?} at {:?} \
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
        // Kept by tag: a unit's address names whatever its slot holds after a step.
        for unit in done.cleared {
            if let Some(tag) = UnitTag::of(bw, unit)
                && !settle.cleared.contains(&tag)
            {
                settle.cleared.push(tag);
            }
        }
        for (unit, timer) in done.timers {
            if let Some(tag) = UnitTag::of(bw, unit) {
                settle.timers.push((tag, timer));
            }
        }
        let slot_players = super::super::slot_players();
        for (index, built) in done.built {
            let Some(tag) = UnitTag::of(bw, built) else {
                continue;
            };
            settle.made.insert(index, tag);
            let saved = settle.scenario.units.iter().find(|x| x.index == index);
            // A unit the settle builds wasn't made by the rebuild, which marks who cast what on
            // the units it makes.
            if let Some(saved) = saved {
                super::super::rebuild::set_cast_on(built, saved, &slot_players);
            }
            // A unit the settle builds, an addon, starts what it researches once it is complete.
            let research = saved.and_then(|x| x.state.research);
            let started = settle
                .tasks
                .iter()
                .any(|x| x.unit == tag && matches!(x.goal, Goal::Research { .. }));
            if let Some(research) = research
                && built.is_completed()
                && !started
            {
                settle.tasks.push(Task {
                    unit: tag,
                    unit_type: built.id(),
                    index,
                    goal: Goal::Research {
                        upgrade: research.kind == ResearchKind::Upgrade,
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
