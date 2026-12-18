//! Playing a scenario's drill: the scenario's position tried again and again, each try a rep, with
//! goals that decide whether a rep passed and coaching drawn in the world while the drill runs
//! slower than full speed.
//!
//! A drill opens on its start card with the world held still. Start keeps the position as it is
//! (the same kept state Test starts from, see [`super::state`]) and runs the first rep; every rep
//! after starts from that state put back. A game whose state can't be kept can't play a drill.
//!
//! The coaching is the drill's steps, one at a time and in order: a step is done when the player
//! has done what it marks, and the next comes up. A step that waits holds the world still once it
//! comes up, with no logic step running, until the player gives the order it asks for. The
//! commands given while it holds are taken out of the game's turn and run at once as the player,
//! the way an edited game runs them (see [`super::control`]), so a wrong order takes effect too but
//! doesn't let the world go on.
//!
//! A rep ends once every goal is met, which passes it, or as soon as one can't be met any more:
//! too many units lost, the time up, or none of the player's units left. Two reps passed in a row at
//! one speed move the next rep to the drill's next speed, and at full speed nothing is drawn.
//!
//! Everything here reads the game between logic steps, where the sandbox carries out what the
//! player asks for: after each step to follow the rep, and after the commands run while it holds.

use bw_dat::{Unit, UnitId, order, unit as unit_id};
use parking_lot::Mutex;

use super::authoring::{self, Goal, LiveDrill, Mark, Step, Target};
use super::pace::{self, Speed};
use super::{keep_wanted_cheat_flags, reveal, scenario, state};
use crate::bw::Bw;
use crate::bw_scr::BwScr;
use crate::game_thread;

/// How many reps passed in a row at one speed move the next rep to the next speed.
const PASSES_TO_STEP_UP: u32 = 2;

/// How many reps the result panel shows.
const HISTORY_LEN: usize = 5;

/// How long a step that marks nothing stays up before the next one, in frames of game time.
const UNMARKED_STEP_FRAMES: u32 = 72;

/// How long a frame lasts at the Fastest speed every sandbox game plays at, in milliseconds.
const FRAME_MS: u32 = 42;

/// Where a drill is.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Phase {
    /// The start card is up, the world held still at the scenario's position.
    Card,
    Running,
    /// A step that waits for the player holds the world still.
    Held,
    /// The rep is over and its result up, the world held still where it ended.
    Ended,
}

/// How one goal stands in a rep.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum GoalState {
    Pending,
    Met,
    Failed,
}

/// What a goal counts.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum GoalKind {
    Kill,
    Lost,
    /// Game seconds since the rep started.
    Time,
}

/// One goal as the drill's HUD and result show it.
#[derive(Clone, Debug)]
pub struct GoalPanel {
    pub kind: GoalKind,
    pub label: Option<String>,
    /// What has been counted: units killed or lost, or seconds gone.
    pub value: u32,
    /// What it has to reach (killed) or stay within (lost, seconds).
    pub target: u32,
    pub state: GoalState,
}

/// What the coaching marks in the world now, in map pixels.
#[derive(Clone, Debug)]
pub enum CoachMarkPanel {
    None,
    /// Move to the circle of `radius` around `to`, from where the player's units are (`from`, the
    /// middle of them, when they have any).
    Move {
        from: Option<(i32, i32)>,
        to: (i32, i32),
        radius: i32,
    },
    /// Attack the unit standing at `at`, whose body reaches `radius` from it.
    Attack {
        at: (i32, i32),
        radius: i32,
    },
}

/// The step the coaching shows.
#[derive(Clone, Debug)]
pub struct CoachPanel {
    pub mark: CoachMarkPanel,
    pub caption: Option<String>,
    /// Which step it is, to tell one from the next.
    pub step: usize,
}

/// How a rep went.
#[derive(Clone, Debug)]
pub struct RepRecord {
    pub rep: u32,
    pub passed: bool,
    /// Game seconds it took.
    pub seconds: f32,
    /// The speed it ran at, as a multiple of full speed.
    pub speed: f64,
    /// How far it got towards its kills, 0 to 1 (1 for one with no kill goal that passed).
    pub progress: f32,
    pub goals: Vec<GoalPanel>,
}

/// What the overlay shows of the drill this frame.
#[derive(Clone, Debug)]
pub struct DrillPanel {
    pub aim: String,
    pub phase: Phase,
    /// The rep being played, or last played; 0 before the first.
    pub rep: u32,
    /// The speed of the rep being played, or of the next one on the start card and after a rep.
    pub speed: f64,
    /// The drill's speeds, slowest first.
    pub speeds: Vec<f64>,
    pub goals: Vec<GoalPanel>,
    pub coach: Option<CoachPanel>,
    /// The rep just ended, while its result is up.
    pub result: Option<RepRecord>,
    /// The last reps, oldest first.
    pub history: Vec<RepRecord>,
    /// Whether a rep has passed at the drill's last speed.
    pub drill_passed: bool,
    /// How many passes in a row the speed of the next rep has.
    pub passes_in_row: u32,
    /// Counts up each time the speed steps up, the speed it stepped up to beside it.
    pub stepped_up: Option<(u32, f64)>,
    /// Why the drill can't be played in this game, if it can't.
    pub unavailable: Option<String>,
    /// Whether it is played from the builder, to go back to editing it.
    pub testing: bool,
}

/// The units a goal counts, by owner and type.
#[derive(Copy, Clone, Debug)]
struct Counted {
    player: u8,
    unit_type: Option<UnitId>,
}

impl Counted {
    fn counts(&self, unit: Unit) -> bool {
        unit.player() == self.player && self.unit_type.is_none_or(|x| unit.id() == x)
    }
}

/// The live state of a drill being played.
struct Play {
    drill: LiveDrill,
    /// The speed the builder ran at, to put back once a drill played from it ends; `None` for a
    /// game started to play the drill.
    builder_speed: Option<Speed>,
    /// The local player's id.
    person: u8,
    phase: Phase,
    rep: u32,
    speed_index: usize,
    passes_in_row: u32,
    drill_passed: bool,
    stepped_up: Option<(u32, f64)>,
    history: Vec<RepRecord>,
    result: Option<RepRecord>,
    unavailable: Option<String>,
    // The rep being played.
    step: usize,
    /// The frame the current step came up on.
    step_frame: u32,
    /// The hit points of the unit the current attack step marks, as they were when it came up.
    step_target_hp: Option<(usize, i32)>,
    start_frame: u32,
    /// How many units each goal counts were alive as the rep started, by goal.
    baseline: Vec<u32>,
    goals: Vec<GoalPanel>,
}

static PLAY: Mutex<Option<Play>> = Mutex::new(None);

/// Whether the game was started to play its scenario's drill.
pub(super) fn is_play() -> bool {
    game_thread::setup_info().is_some_and(|x| x.sandbox_options.play_drill)
        && scenario::launched_scenario().is_some_and(|x| x.drill.is_some())
}

/// Forgets the drill of the game before.
pub(super) fn reset_for_game_init() {
    *PLAY.lock() = None;
}

/// Whether a waiting step holds the world still, when the commands the player gives are run at
/// once.
pub(super) fn holding() -> bool {
    PLAY.lock().as_ref().is_some_and(|x| x.phase == Phase::Held)
}

/// Opens the drill the game was started to play on its start card, the world held still. Runs
/// once, at the game's first logic step, after the scenario is rebuilt.
pub(super) unsafe fn open(bw: &BwScr) {
    if !is_play() {
        return;
    }
    unsafe {
        let Some(drill) = authoring::launched_drill(bw) else {
            return;
        };
        open_drill(bw, drill, None);
    }
}

/// Opens `drill`, made in the builder, on its start card, the world held still at the edited
/// position. `speed` is the speed the builder ran at, put back by [`close`].
pub(super) unsafe fn open_from_builder(bw: &BwScr, drill: LiveDrill, speed: Speed) {
    unsafe { open_drill(bw, drill, Some(speed)) };
}

/// Stops playing a drill played from the builder, returning the speed the builder ran at.
pub(super) fn close() -> Option<Speed> {
    let mut play = PLAY.lock();
    let speed = play.as_ref()?.builder_speed?;
    *play = None;
    Some(speed)
}

/// Whether a drill is played from the builder.
pub(super) fn is_from_builder() -> bool {
    PLAY.lock()
        .as_ref()
        .is_some_and(|x| x.builder_speed.is_some())
}

unsafe fn open_drill(bw: &BwScr, drill: LiveDrill, builder_speed: Option<Speed>) {
    unsafe {
        let Some(person) = super::control::person(bw) else {
            warn!("Sandbox drill: no local player; the drill can't be played");
            return;
        };
        let unavailable = state::panel().unavailable.map(|reason| {
            info!("Sandbox drill: can't be played, the start can't be kept: {reason}");
            reason
        });
        info!(
            "Sandbox drill: opened \"{}\"{}: {} goals, {} steps, speeds {:?}",
            drill.aim,
            match builder_speed {
                Some(_) => " from the builder",
                None => "",
            },
            drill.goals.len(),
            drill.steps.len(),
            drill.speeds
        );
        let mut play = Play {
            drill,
            builder_speed,
            person,
            phase: Phase::Card,
            rep: 0,
            speed_index: 0,
            passes_in_row: 0,
            drill_passed: false,
            stepped_up: None,
            history: Vec::new(),
            result: None,
            unavailable,
            step: 0,
            step_frame: 0,
            step_target_hp: None,
            start_frame: 0,
            baseline: Vec::new(),
            goals: Vec::new(),
        };
        play.baseline = baseline(bw, &play);
        play.goals = evaluate_goals(bw, &play, 0);
        *PLAY.lock() = Some(play);
    }
}

/// Starts the first rep from the start card, keeping the position to start every rep from.
pub(super) unsafe fn start(bw: &BwScr) {
    unsafe {
        let mut guard = PLAY.lock();
        let Some(play) = guard.as_mut() else {
            return;
        };
        if play.phase != Phase::Card || play.unavailable.is_some() {
            debug!("Sandbox drill: start: the card isn't up or the drill can't be played");
            return;
        }
        if !state::save(bw) {
            let reason = state::panel()
                .unavailable
                .unwrap_or_else(|| "the start position couldn't be kept".into());
            warn!("Sandbox drill: can't start: {reason}");
            play.unavailable = Some(reason);
            return;
        }
        begin_rep(bw, play);
    }
}

/// Puts the start position back and plays a new rep from it. A rep still running is given up and
/// counts for nothing.
pub(super) unsafe fn retry(bw: &BwScr) {
    unsafe {
        let mut guard = PLAY.lock();
        let Some(play) = guard.as_mut() else {
            return;
        };
        if play.phase == Phase::Card {
            drop(guard);
            start(bw);
            return;
        }
        if !state::restore(bw) {
            warn!("Sandbox drill: retry: the start position couldn't be put back");
            return;
        }
        keep_wanted_cheat_flags(bw);
        reveal::after_restore(bw);
        begin_rep(bw, play);
    }
}

/// Starts a rep from the position the world is at, the start position.
unsafe fn begin_rep(bw: &BwScr, play: &mut Play) {
    unsafe {
        let frame = bw.rollback_frame_count().unwrap_or(0);
        play.rep += 1;
        play.phase = Phase::Running;
        play.result = None;
        play.start_frame = frame;
        play.baseline = baseline(bw, play);
        play.goals = evaluate_goals(bw, play, frame);
        let speed = play.speed();
        let coached = Speed::of_multiple(speed).is_some_and(Speed::is_slow);
        set_step(bw, play, 0, frame);
        match Speed::of_multiple(speed) {
            Some(speed) => pace::set_speed(bw, speed),
            None => warn!("Sandbox drill: no speed is {speed}x; the speed stays as it was"),
        }
        let holds = play.current_step().is_some_and(|x| x.wait);
        if holds {
            play.phase = Phase::Held;
        }
        pace::set_paused(bw, holds);
        let probed = bw
            .rollback_sync_probe(None)
            .map_or_else(|| "unknown".into(), |probe| probe.to_string());
        info!(
            "Sandbox drill: rep {} started at frame {frame}, {speed}x, coached {coached}; baseline \
             {:?}; state {probed}",
            play.rep, play.baseline,
        );
        #[cfg(debug_assertions)]
        super::debug::note_rep(play.rep, frame, &probed);
    }
}

impl Play {
    fn speed(&self) -> f64 {
        self.drill
            .speeds
            .get(self.speed_index)
            .copied()
            .unwrap_or(1.0)
    }

    /// Whether this rep is coached: it runs slower than full speed.
    fn coached(&self) -> bool {
        Speed::of_multiple(self.speed()).is_some_and(Speed::is_slow)
    }

    fn current_step(&self) -> Option<&Step> {
        match self.coached() {
            true => self.drill.steps.get(self.step),
            false => None,
        }
    }
}

/// Makes step `index` the current one, from frame `frame`. Past the last, the coaching goes on from
/// the drill's repeat step, or ends.
unsafe fn set_step(bw: &BwScr, play: &mut Play, mut index: usize, frame: u32) {
    unsafe {
        let count = play.drill.steps.len();
        if index >= count {
            index = match play.drill.repeat_from {
                Some(from) if from < count => from,
                _ => count,
            };
        }
        play.step = index;
        play.step_frame = frame;
        play.step_target_hp = match play.current_step().map(|x| &x.mark) {
            Some(Mark::Attack { targets }) => {
                attack_target(bw, targets).map(|target| (*target as usize, target.hitpoints()))
            }
            _ => None,
        };
    }
}

/// The first of `targets` still alive on the map.
unsafe fn attack_target(bw: &BwScr, targets: &[Target]) -> Option<Unit> {
    unsafe {
        let alive: Vec<Unit> = bw
            .active_units()
            .filter(|&unit| is_alive(unit) && targets.iter().any(|x| x.is(unit)))
            .collect();
        targets
            .iter()
            .find_map(|target| alive.iter().copied().find(|&x| target.is(x)))
    }
}

fn is_alive(unit: Unit) -> bool {
    unit.order() != order::DIE && unit.hitpoints() > 0
}

/// The units each goal counts, alive now: those a kill or loss goal counts, and for a time goal
/// none. A unit loaded in a transport or a Bunker counts as one on the map, so one that dies with
/// its transport counts as killed or lost. A turret, an Interceptor, a Scarab, a Nuclear Missile
/// and a hallucination are no unit of the player's to count.
unsafe fn alive_counts(bw: &BwScr, play: &Play) -> Vec<u32> {
    unsafe {
        let counted: Vec<Option<Counted>> = play
            .drill
            .goals
            .iter()
            .map(|goal| counted_by(goal, play.person))
            .collect();
        let mut counts = vec![0; counted.len()];
        for unit in super::units_with_loaded(bw) {
            let id = unit.id();
            if !is_alive(unit)
                || id.is_subunit()
                || unit.is_hallucination()
                || [
                    unit_id::INTERCEPTOR,
                    unit_id::SCARAB,
                    unit_id::NUCLEAR_MISSILE,
                ]
                .contains(&id)
            {
                continue;
            }
            for (count, counted) in counts.iter_mut().zip(&counted) {
                if counted.is_some_and(|x| x.counts(unit)) {
                    *count += 1;
                }
            }
        }
        counts
    }
}

/// The units `goal` counts.
fn counted_by(goal: &Goal, person: u8) -> Option<Counted> {
    match *goal {
        Goal::Kill {
            player, unit_type, ..
        } => Some(Counted {
            player: player?,
            unit_type: unit_type.map(UnitId),
        }),
        Goal::LoseAtMost { unit_type, .. } => Some(Counted {
            player: person,
            unit_type: unit_type.map(UnitId),
        }),
        Goal::Within { .. } => None,
    }
}

unsafe fn baseline(bw: &BwScr, play: &Play) -> Vec<u32> {
    unsafe { alive_counts(bw, play) }
}

/// Game seconds between frames `from` and `to`.
fn seconds_between(from: u32, to: u32) -> f32 {
    to.saturating_sub(from) as f32 * FRAME_MS as f32 / 1000.0
}

/// How each goal stands at frame `frame`.
unsafe fn evaluate_goals(bw: &BwScr, play: &Play, frame: u32) -> Vec<GoalPanel> {
    unsafe {
        let alive = alive_counts(bw, play);
        let seconds = seconds_between(play.start_frame, frame);
        play.drill
            .goals
            .iter()
            .enumerate()
            .map(|(i, goal)| {
                let gone = play
                    .baseline
                    .get(i)
                    .copied()
                    .unwrap_or(0)
                    .saturating_sub(alive.get(i).copied().unwrap_or(0));
                match goal {
                    Goal::Kill { count, label, .. } => GoalPanel {
                        kind: GoalKind::Kill,
                        label: label.clone(),
                        value: gone,
                        target: *count,
                        state: match gone >= *count {
                            true => GoalState::Met,
                            false => GoalState::Pending,
                        },
                    },
                    Goal::LoseAtMost { count, label, .. } => GoalPanel {
                        kind: GoalKind::Lost,
                        label: label.clone(),
                        value: gone,
                        target: *count,
                        state: match gone > *count {
                            true => GoalState::Failed,
                            false => GoalState::Pending,
                        },
                    },
                    Goal::Within {
                        seconds: limit,
                        label,
                    } => GoalPanel {
                        kind: GoalKind::Time,
                        label: label.clone(),
                        value: seconds as u32,
                        target: *limit,
                        state: match seconds > *limit as f32 {
                            true => GoalState::Failed,
                            false => GoalState::Pending,
                        },
                    },
                }
            })
            .collect()
    }
}

/// How a rep stands: `Some(true)` passed, `Some(false)` failed, `None` still going.
fn rep_outcome(goals: &[GoalPanel], units_left: bool) -> Option<bool> {
    if !units_left || goals.iter().any(|x| x.state == GoalState::Failed) {
        return Some(false);
    }
    let kills: Vec<&GoalPanel> = goals.iter().filter(|x| x.kind == GoalKind::Kill).collect();
    match kills.is_empty() {
        true => None,
        false => kills
            .iter()
            .all(|x| x.state == GoalState::Met)
            .then_some(true),
    }
}

/// The goals of a rep that ended, as they stand at its end: those still pending are met if it
/// passed, but a kill goal short of its count is failed.
fn settle_goals(goals: &mut [GoalPanel]) {
    for goal in goals {
        if goal.state == GoalState::Pending {
            goal.state = match goal.kind {
                GoalKind::Kill => GoalState::Failed,
                GoalKind::Lost | GoalKind::Time => GoalState::Met,
            };
        }
    }
}

/// The person's units that can move, alive.
unsafe fn own_mobile_units(bw: &BwScr, person: u8) -> Vec<Unit> {
    unsafe {
        bw.active_units()
            .filter(|&unit| unit.player() == person && is_alive(unit) && !unit.id().is_building())
            .collect()
    }
}

/// Whether most of `units` (three in four) are within `radius` of `(x, y)`.
fn most_inside(units: &[Unit], (x, y): (i32, i32), radius: i32) -> bool {
    if units.is_empty() {
        return false;
    }
    let inside = units
        .iter()
        .filter(|unit| {
            let position = unit.position();
            let dx = i64::from(position.x) - i64::from(x);
            let dy = i64::from(position.y) - i64::from(y);
            dx * dx + dy * dy <= i64::from(radius) * i64::from(radius)
        })
        .count();
    inside * 4 >= units.len() * 3
}

/// Whether any of `units` has been ordered to attack `target`.
fn ordered_to_attack(units: &[Unit], target: Unit) -> bool {
    units.iter().any(|unit| {
        unit.target().is_some_and(|x| *x == *target)
            && unit.order() != order::MOVE
            && unit.order() != order::DIE
    })
}

/// Whether most of `units` are headed into the circle: their order's target point is in it.
fn headed_inside(units: &[Unit], (x, y): (i32, i32), radius: i32) -> bool {
    if units.is_empty() {
        return false;
    }
    let reach = i64::from(radius) * 3 / 2;
    let headed = units
        .iter()
        .filter(|unit| {
            let point = unit.target_pos();
            let dx = i64::from(point.x) - i64::from(x);
            let dy = i64::from(point.y) - i64::from(y);
            dx * dx + dy * dy <= reach * reach
        })
        .count();
    headed * 4 >= units.len() * 3
}

/// Whether the current step has been done, at frame `frame`.
unsafe fn step_done(bw: &BwScr, play: &Play, frame: u32) -> bool {
    unsafe {
        let Some(step) = play.current_step() else {
            return false;
        };
        let units = own_mobile_units(bw, play.person);
        match &step.mark {
            Mark::None => frame.saturating_sub(play.step_frame) >= UNMARKED_STEP_FRAMES,
            Mark::MoveTo { x, y, radius } => most_inside(&units, (*x, *y), *radius),
            Mark::Attack { targets } => {
                let Some(target) = attack_target(bw, targets) else {
                    // Every unit it marks is gone: nothing is left to attack.
                    return true;
                };
                let damaged = play.step_target_hp.is_some_and(|(address, hp)| {
                    address == *target as usize && target.hitpoints() < hp
                });
                // A marked unit killed since the step came up makes the next one the target.
                let replaced = play
                    .step_target_hp
                    .is_some_and(|(address, _)| address != *target as usize);
                damaged || replaced || ordered_to_attack(&units, target)
            }
        }
    }
}

/// Follows the rep once a logic step has run: counts the goals, moves the coaching on, holds the
/// world still for a step that waits, and ends the rep once it has passed or failed.
pub(super) unsafe fn after_step(bw: &BwScr) {
    unsafe {
        let mut guard = PLAY.lock();
        let Some(play) = guard.as_mut() else {
            return;
        };
        if play.phase != Phase::Running {
            return;
        }
        let Some(frame) = bw.rollback_frame_count() else {
            return;
        };
        play.goals = evaluate_goals(bw, play, frame);
        let units_left = !own_mobile_units(bw, play.person).is_empty();
        if let Some(passed) = rep_outcome(&play.goals, units_left) {
            end_rep(bw, play, passed, frame);
            return;
        }
        let mut advanced = 0;
        // A step done as it comes up gives way to the next at once; a few at most per frame.
        while advanced < 4 && step_done(bw, play, frame) {
            let next = play.step + 1;
            set_step(bw, play, next, frame);
            advanced += 1;
        }
        if advanced > 0 {
            debug!("Sandbox drill: step {} is up at frame {frame}", play.step);
        }
        if play.current_step().is_some_and(|x| x.wait) && advanced > 0 {
            play.phase = Phase::Held;
            pace::set_paused(bw, true);
            info!(
                "Sandbox drill: holding at frame {frame} for step {}, waiting for the player",
                play.step
            );
        }
    }
}

/// Lets the world go on once the commands run while it held have done what the waiting step asks.
pub(super) unsafe fn after_commands(bw: &BwScr) {
    unsafe {
        let mut guard = PLAY.lock();
        let Some(play) = guard.as_mut() else {
            return;
        };
        if play.phase != Phase::Held {
            return;
        }
        let Some(step) = play.current_step().cloned() else {
            play.phase = Phase::Running;
            pace::set_paused(bw, false);
            return;
        };
        let frame = bw.rollback_frame_count().unwrap_or(0);
        let units = own_mobile_units(bw, play.person);
        let released = match &step.mark {
            Mark::None => true,
            Mark::MoveTo { x, y, radius } => headed_inside(&units, (*x, *y), *radius),
            Mark::Attack { targets } => match attack_target(bw, targets) {
                Some(target) => ordered_to_attack(&units, target),
                None => true,
            },
        };
        if !released {
            debug!(
                "Sandbox drill: the order given while holding for step {} isn't the one it asks \
                 for",
                play.step
            );
            return;
        }
        // A move asked for is done once the units arrive; the others are done by the order.
        if !matches!(step.mark, Mark::MoveTo { .. }) {
            let next = play.step + 1;
            set_step(bw, play, next, frame);
        }
        play.phase = Phase::Running;
        pace::set_paused(bw, false);
        info!(
            "Sandbox drill: the right order was given at frame {frame}; going on, step {} is up",
            play.step
        );
    }
}

/// Ends the rep, holding the world still where it ended and putting up its result.
unsafe fn end_rep(bw: &BwScr, play: &mut Play, passed: bool, frame: u32) {
    unsafe {
        pace::set_paused(bw, true);
        play.phase = Phase::Ended;
        let mut goals = play.goals.clone();
        settle_goals(&mut goals);
        let progress = {
            let kills: Vec<&GoalPanel> =
                goals.iter().filter(|x| x.kind == GoalKind::Kill).collect();
            match kills.is_empty() {
                true => f32::from(u8::from(passed)),
                false => {
                    kills
                        .iter()
                        .map(|x| (x.value as f32 / x.target.max(1) as f32).min(1.0))
                        .sum::<f32>()
                        / kills.len() as f32
                }
            }
        };
        let record = RepRecord {
            rep: play.rep,
            passed,
            seconds: seconds_between(play.start_frame, frame),
            speed: play.speed(),
            progress,
            goals,
        };
        let last = play.drill.speeds.len().saturating_sub(1);
        if passed {
            play.passes_in_row += 1;
            if play.speed_index >= last {
                play.drill_passed = true;
            } else if play.passes_in_row >= PASSES_TO_STEP_UP {
                play.speed_index += 1;
                play.passes_in_row = 0;
                let count = play.stepped_up.map_or(1, |x| x.0 + 1);
                play.stepped_up = Some((count, play.speed()));
            }
        } else {
            play.passes_in_row = 0;
        }
        info!(
            "Sandbox drill: rep {} {} at frame {frame} after {:.1} s at {}x: {:?}; next rep at {}x \
             ({} passes in a row), drill passed {}",
            record.rep,
            if passed { "passed" } else { "failed" },
            record.seconds,
            record.speed,
            record
                .goals
                .iter()
                .map(|x| (x.kind, x.value, x.target, x.state))
                .collect::<Vec<_>>(),
            play.speed(),
            play.passes_in_row,
            play.drill_passed,
        );
        play.history.push(record.clone());
        if play.history.len() > HISTORY_LEN {
            play.history.remove(0);
        }
        play.result = Some(record);
    }
}

/// What the overlay shows of the drill, or `None` when no drill is played.
pub(super) unsafe fn panel(bw: &BwScr) -> Option<DrillPanel> {
    unsafe {
        let guard = PLAY.lock();
        let play = guard.as_ref()?;
        let coach = match play.phase {
            Phase::Running | Phase::Held => coach_panel(bw, play),
            Phase::Card | Phase::Ended => None,
        };
        Some(DrillPanel {
            aim: play.drill.aim.clone(),
            phase: play.phase,
            rep: play.rep,
            speed: play.speed(),
            speeds: play.drill.speeds.clone(),
            goals: play.goals.clone(),
            coach,
            result: play.result.clone(),
            history: play.history.clone(),
            drill_passed: play.drill_passed,
            passes_in_row: play.passes_in_row,
            stepped_up: play.stepped_up,
            unavailable: play.unavailable.clone(),
            testing: play.builder_speed.is_some(),
        })
    }
}

/// What the coaching marks for the current step, where the units it marks stand now.
unsafe fn coach_panel(bw: &BwScr, play: &Play) -> Option<CoachPanel> {
    unsafe {
        let step = play.current_step()?;
        let mark = match &step.mark {
            Mark::None => CoachMarkPanel::None,
            Mark::MoveTo { x, y, radius } => {
                let units = own_mobile_units(bw, play.person);
                let from = (!units.is_empty()).then(|| {
                    let count = units.len() as i64;
                    let (sx, sy) = units.iter().fold((0i64, 0i64), |(sx, sy), unit| {
                        let position = unit.position();
                        (sx + i64::from(position.x), sy + i64::from(position.y))
                    });
                    ((sx / count) as i32, (sy / count) as i32)
                });
                CoachMarkPanel::Move {
                    from,
                    to: (*x, *y),
                    radius: *radius,
                }
            }
            Mark::Attack { targets } => {
                let target = attack_target(bw, targets)?;
                let position = target.position();
                let radius = authoring::body_reach(target.id());
                CoachMarkPanel::Attack {
                    at: (i32::from(position.x), i32::from(position.y)),
                    radius: radius.max(8) + 6,
                }
            }
        };
        Some(CoachPanel {
            mark,
            caption: step.caption.clone(),
            step: play.step,
        })
    }
}

#[cfg(test)]
mod test {
    use super::*;

    fn goal(kind: GoalKind, value: u32, target: u32, state: GoalState) -> GoalPanel {
        GoalPanel {
            kind,
            label: None,
            value,
            target,
            state,
        }
    }

    #[test]
    fn a_rep_passes_once_every_kill_goal_is_met() {
        let goals = [
            goal(GoalKind::Kill, 8, 8, GoalState::Met),
            goal(GoalKind::Lost, 1, 2, GoalState::Pending),
        ];
        assert_eq!(rep_outcome(&goals, true), Some(true));
        let short = [
            goal(GoalKind::Kill, 7, 8, GoalState::Pending),
            goal(GoalKind::Lost, 1, 2, GoalState::Pending),
        ];
        assert_eq!(rep_outcome(&short, true), None);
    }

    #[test]
    fn a_rep_fails_on_too_many_losses_or_no_units_left() {
        let goals = [
            goal(GoalKind::Kill, 8, 8, GoalState::Met),
            goal(GoalKind::Lost, 3, 2, GoalState::Failed),
        ];
        assert_eq!(rep_outcome(&goals, true), Some(false));
        let fine = [goal(GoalKind::Kill, 2, 8, GoalState::Pending)];
        assert_eq!(rep_outcome(&fine, false), Some(false));
    }

    #[test]
    fn an_ended_rep_settles_its_pending_goals() {
        let mut goals = [
            goal(GoalKind::Kill, 5, 8, GoalState::Pending),
            goal(GoalKind::Lost, 1, 2, GoalState::Pending),
            goal(GoalKind::Time, 30, 60, GoalState::Pending),
        ];
        settle_goals(&mut goals);
        let states: Vec<GoalState> = goals.iter().map(|x| x.state).collect();
        assert_eq!(states, [GoalState::Failed, GoalState::Met, GoalState::Met]);
    }

    #[test]
    fn seconds_are_counted_at_the_fastest_speed() {
        assert!((seconds_between(100, 100 + 24) - 1.008).abs() < 1e-4);
        assert_eq!(seconds_between(10, 5), 0.0);
    }
}
