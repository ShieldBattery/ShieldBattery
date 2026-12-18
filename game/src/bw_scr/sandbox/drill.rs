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
//! too many units lost, the time up, or none of the player's units left. A drill with no Kill goal
//! has nothing to meet before its time limit, so its rep passes once the time limit is reached with
//! no other goal failed; a drill with neither a Kill goal nor a time limit has no rep that can end,
//! and can't be played. Two reps passed in a row at one speed move the next rep to the drill's next
//! speed, and at full speed nothing is drawn.
//!
//! The goals count the units there were as the rep started, each followed by the game's unique id
//! for it (see [`UnitTag`]): one is killed or lost once it is gone, or another player's. A unit
//! that changes type (a Siege Tank sieging, a Larva or a Drone morphing, an Egg hatching) is still
//! the unit it was, a goal naming a unit type counting the units of that type as the rep started; a
//! worker inside a gas building and a unit loaded in a transport or a Bunker are still there. A
//! unit made during the rep is counted by no goal. A Drone that becomes an Extractor, and a Templar
//! merged into an Archon or a Dark Archon, aren't lost: they are part of what they made.
//!
//! Everything here reads the game between logic steps, where the sandbox carries out what the
//! player asks for: after each step to follow the rep, and after the commands run while it holds.

use bw_dat::{OrderId, Unit, UnitId, order, unit as unit_id};
use parking_lot::Mutex;

use super::authoring::{self, Goal, LiveDrill, Mark, Step, Target};
use super::pace::{self, Speed};
use super::scenario::UnitTag;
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
    /// Whether that is because a rep of it can't end: it has neither a Kill goal nor a time limit.
    pub no_end: bool,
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
    fn counts(&self, unit: &Tracked) -> bool {
        unit.player == self.player && self.unit_type.is_none_or(|x| unit.unit_type == x)
    }
}

/// A unit the goals count, as the rep started: followed by its id, with the owner and the type it
/// had then, until it is gone.
struct Tracked {
    tag: UnitTag,
    player: u8,
    unit_type: UnitId,
    /// What it was doing when last seen, to tell a unit that became part of another from one lost.
    last: LastSeen,
    fate: Fate,
}

#[derive(Copy, Clone, Debug)]
struct LastSeen {
    unit_type: UnitId,
    order: OrderId,
    position: (i32, i32),
    target: (i32, i32),
}

impl LastSeen {
    fn of(unit: Unit) -> LastSeen {
        LastSeen {
            unit_type: unit.id(),
            order: unit.order(),
            position: point(unit.position()),
            target: point(unit.target_pos()),
        }
    }
}

#[derive(Copy, Clone, Debug, Eq, PartialEq)]
enum Fate {
    Here,
    /// Killed, removed, or taken by another player.
    Lost,
    /// Became part of a unit it made: an Extractor, an Archon or a Dark Archon.
    Merged,
}

fn point(point: crate::bw::Point) -> (i32, i32) {
    (i32::from(point.x), i32::from(point.y))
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
    no_end: bool,
    // The rep being played.
    step: usize,
    /// The frame the current step came up on.
    step_frame: u32,
    /// The unit the current attack step marks, with its hit points as they were when it came up.
    step_target_hp: Option<(Target, i32)>,
    start_frame: u32,
    /// The units the goals count, as the rep started.
    tracked: Vec<Tracked>,
    /// The units the attack steps mark that are gone this rep, never to be looked up again.
    lost_targets: Vec<Target>,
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

/// Whether the world is held still between reps: the start card or a rep's result is up.
pub(super) fn between_reps() -> bool {
    PLAY.lock()
        .as_ref()
        .is_some_and(|x| matches!(x.phase, Phase::Card | Phase::Ended))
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
        let no_end = !drill.can_end();
        let unavailable = match no_end {
            true => {
                info!(
                    "Sandbox drill: can't be played, a rep can't end: no Kill goal or time limit"
                );
                Some("a rep of it can't end: it has no Kill goal or time limit".into())
            }
            false => state::panel().unavailable.map(|reason| {
                info!("Sandbox drill: can't be played, the start can't be kept: {reason}");
                reason
            }),
        };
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
            no_end,
            step: 0,
            step_frame: 0,
            step_target_hp: None,
            start_frame: 0,
            tracked: Vec::new(),
            lost_targets: Vec::new(),
            goals: Vec::new(),
        };
        play.tracked = tracked_units(bw, &play);
        play.goals = evaluate_goals(&play, 0);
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
        // What the player's turns still hold from before the start would run in the first rep
        // alone: every later one starts from the position put back, without them.
        let neutralized =
            crate::netcode_v2::with_turn_state(|s| s.neutralize_queued_local_turns()).unwrap_or(0);
        if neutralized != 0 {
            debug!(
                "Sandbox drill: start: {neutralized} queued turns of the player's made keep-alives"
            );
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
        play.tracked = tracked_units(bw, play);
        play.lost_targets.clear();
        play.goals = evaluate_goals(play, frame);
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
            "Sandbox drill: rep {} started at frame {frame}, {speed}x, coached {coached}; {} units \
             counted; state {probed}",
            play.rep,
            play.tracked.len(),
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
            Some(Mark::Attack { targets }) => attack_target(bw, targets, &play.lost_targets)
                .map(|(target, unit)| (target, unit.hitpoints())),
            _ => None,
        };
    }
}

/// The first of `targets` still alive that isn't one of `lost`, and its unit. A unit loaded in a
/// transport or a Bunker is still alive (see [`stand_in`]).
unsafe fn attack_target(bw: &BwScr, targets: &[Target], lost: &[Target]) -> Option<(Target, Unit)> {
    unsafe {
        targets
            .iter()
            .filter(|target| !lost.contains(target))
            .find_map(|&target| Some((target, target.unit(bw).filter(|&x| is_alive(x))?)))
    }
}

/// What stands for `unit` on the map: the transport or Bunker it is loaded in, or itself.
fn stand_in(unit: Unit) -> Unit {
    match unit.in_transport() {
        true => unit.related().unwrap_or(unit),
        false => unit,
    }
}

/// Notes the units the attack steps mark that are gone, never to look them up again this rep: the
/// slot of one gone is soon taken again, and would in time give a new unit its id (see
/// [`UnitTag`]).
unsafe fn follow_targets(bw: &BwScr, play: &mut Play) {
    unsafe {
        for step in &play.drill.steps {
            if let Mark::Attack { targets } = &step.mark {
                for &target in targets {
                    if !play.lost_targets.contains(&target) && target.unit(bw).is_none() {
                        play.lost_targets.push(target);
                    }
                }
            }
        }
    }
}

fn is_alive(unit: Unit) -> bool {
    unit.order() != order::DIE && unit.hitpoints() > 0
}

/// Whether the goals count `unit`: a player's unit, alive, and none of what comes and goes as a
/// weapon or a spell does, or can't be harmed: a turret, an Interceptor, a Scarab, a Spider Mine, a
/// Nuclear Missile, a hallucination, a Dark Swarm, a Disruption Web, a beacon or a power-up.
fn is_counted(unit: Unit) -> bool {
    /// The units.dat flag of the unit types that can't be harmed.
    const INVINCIBLE: u32 = 0x0020_0000;
    let id = unit.id();
    unit.player() < 8
        && is_alive(unit)
        && !id.is_subunit()
        && !unit.is_hallucination()
        && id.flags() & INVINCIBLE == 0
        && ![
            unit_id::INTERCEPTOR,
            unit_id::SCARAB,
            unit_id::SPIDER_MINE,
            unit_id::NUCLEAR_MISSILE,
        ]
        .contains(&id)
}

/// Every unit in the game: those on the map, those loaded in a transport or a Bunker, and those
/// hidden for a while, such as a worker inside a gas building.
unsafe fn units_in_game(bw: &BwScr) -> Vec<Unit> {
    unsafe {
        let Some(array) = bw.unit_array() else {
            return Vec::new();
        };
        (0..array.len() as u32)
            .filter_map(|index| array.get_by_index(index))
            .filter(|unit| unit.sprite().is_some() && !unit.is_dying())
            .collect()
    }
}

/// The units the goals count, as they are now: those of every player a kill or loss goal counts.
unsafe fn tracked_units(bw: &BwScr, play: &Play) -> Vec<Tracked> {
    unsafe {
        let players: Vec<u8> = play
            .drill
            .goals
            .iter()
            .filter_map(|goal| Some(counted_by(goal, play.person)?.player))
            .collect();
        units_in_game(bw)
            .into_iter()
            .filter(|&unit| players.contains(&unit.player()) && is_counted(unit))
            .filter_map(|unit| {
                Some(Tracked {
                    tag: UnitTag::of(bw, unit)?,
                    player: unit.player(),
                    unit_type: unit.id(),
                    last: LastSeen::of(unit),
                    fate: Fate::Here,
                })
            })
            .collect()
    }
}

/// Follows the units the goals count to the state the logic step just run left them in.
unsafe fn follow_tracked(bw: &BwScr, tracked: &mut [Tracked]) {
    unsafe {
        for unit in tracked.iter_mut().filter(|x| x.fate == Fate::Here) {
            match unit.tag.unit(bw) {
                Some(now) if now.player() == unit.player => {
                    if now.id() != unit.last.unit_type {
                        debug!(
                            "Sandbox drill: unit {:#x} of player {} is a {:#x} now, was a {:#x}",
                            unit.tag.0,
                            unit.player,
                            now.id().0,
                            unit.last.unit_type.0
                        );
                    }
                    unit.last = LastSeen::of(now);
                }
                Some(_) => unit.fate = Fate::Lost,
                None => {
                    unit.fate = match merged(bw, unit) {
                        true => Fate::Merged,
                        false => Fate::Lost,
                    };
                    debug!(
                        "Sandbox drill: unit {:#x} of player {}, a {:#x}, is gone: {:?}",
                        unit.tag.0, unit.player, unit.last.unit_type.0, unit.fate
                    );
                }
            }
        }
    }
}

/// Whether `unit`, gone, became part of a unit it made rather than being lost: a Drone that was
/// building on a geyser where its owner now has an Extractor, or a Templar that was merging where
/// its owner now has an Archon or a Dark Archon. The game takes such a unit off the map without a
/// death.
unsafe fn merged(bw: &BwScr, unit: &Tracked) -> bool {
    let near = |(x, y): (i32, i32), at: Unit, reach: i64| {
        let (ax, ay) = point(at.position());
        let (dx, dy) = (i64::from(ax - x), i64::from(ay - y));
        dx * dx + dy * dy <= reach * reach
    };
    let (made, around) = match unit.last.order {
        order::DRONE_BUILD | order::DRONE_BUILD2 => (&[unit_id::EXTRACTOR][..], unit.last.target),
        order::ARCHON_WARP | order::DARK_ARCHON_MELD => (
            &[unit_id::ARCHON, unit_id::DARK_ARCHON][..],
            unit.last.position,
        ),
        _ => return false,
    };
    unsafe {
        bw.active_units().any(|x| {
            x.player() == unit.player
                && made.contains(&x.id())
                && is_alive(x)
                && near(around, x, 96)
        })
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

/// Game seconds between frames `from` and `to`.
fn seconds_between(from: u32, to: u32) -> f32 {
    to.saturating_sub(from) as f32 * FRAME_MS as f32 / 1000.0
}

/// How each goal stands at frame `frame`, the units it counts followed up to it. Without a Kill
/// goal, the time limit is met once it is reached: the rep has nothing else to do.
fn evaluate_goals(play: &Play, frame: u32) -> Vec<GoalPanel> {
    let seconds = seconds_between(play.start_frame, frame);
    let has_kill = play
        .drill
        .goals
        .iter()
        .any(|x| matches!(x, Goal::Kill { .. }));
    play.drill
        .goals
        .iter()
        .map(|goal| {
            let gone = counted_by(goal, play.person).map_or(0, |counted| {
                play.tracked
                    .iter()
                    .filter(|x| x.fate == Fate::Lost && counted.counts(x))
                    .count() as u32
            });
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
                    state: match (has_kill, seconds) {
                        (true, seconds) if seconds > *limit as f32 => GoalState::Failed,
                        (false, seconds) if seconds >= *limit as f32 => GoalState::Met,
                        _ => GoalState::Pending,
                    },
                },
            }
        })
        .collect()
}

/// How a rep stands: `Some(true)` passed, `Some(false)` failed, `None` still going. With no Kill
/// goal it passes once its time limit is met, the other goals not failed.
fn rep_outcome(goals: &[GoalPanel], units_left: bool) -> Option<bool> {
    if !units_left || goals.iter().any(|x| x.state == GoalState::Failed) {
        return Some(false);
    }
    let kills: Vec<&GoalPanel> = goals.iter().filter(|x| x.kind == GoalKind::Kill).collect();
    match kills.is_empty() {
        true => goals
            .iter()
            .any(|x| x.kind == GoalKind::Time && x.state == GoalState::Met)
            .then_some(true),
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

/// Whether the person has any unit the goals would count left: one on the map, a building, or one
/// loaded in a transport or a Bunker or inside a gas building.
unsafe fn units_left(bw: &BwScr, person: u8) -> bool {
    unsafe {
        units_in_game(bw)
            .into_iter()
            .any(|unit| unit.player() == person && is_counted(unit))
    }
}

/// The person's units on the map that aren't buildings, alive: those that can be ordered to attack.
unsafe fn own_units(bw: &BwScr, person: u8) -> Vec<Unit> {
    unsafe {
        bw.active_units()
            .filter(|&unit| unit.player() == person && is_alive(unit) && !unit.id().is_building())
            .collect()
    }
}

/// One of the person's units that the player moves: where it stands and the point its order heads
/// for. A unit loaded in a transport or a Bunker stands and heads where that does.
#[derive(Copy, Clone, Debug)]
struct Mover {
    position: (i32, i32),
    heading: (i32, i32),
}

/// The person's units that the player moves, alive: none that is a building, a turret or a
/// hallucination, or that moves on its own or not at all: a Larva, an Egg, a Cocoon, a Lurker Egg,
/// a Spider Mine, an Interceptor, a Scarab or a Nuclear Missile.
unsafe fn own_movers(bw: &BwScr, person: u8) -> Vec<Mover> {
    const NOT_MOVED: [UnitId; 8] = [
        unit_id::LARVA,
        unit_id::EGG,
        unit_id::COCOON,
        unit_id::LURKER_EGG,
        unit_id::SPIDER_MINE,
        unit_id::INTERCEPTOR,
        unit_id::SCARAB,
        unit_id::NUCLEAR_MISSILE,
    ];
    unsafe {
        super::units_with_loaded(bw)
            .into_iter()
            .filter(|&unit| {
                let id = unit.id();
                unit.player() == person
                    && is_alive(unit)
                    && !id.is_building()
                    && !id.is_subunit()
                    && !unit.is_hallucination()
                    && !NOT_MOVED.contains(&id)
            })
            .map(|unit| {
                let standing = stand_in(unit);
                Mover {
                    position: point(standing.position()),
                    heading: point(standing.target_pos()),
                }
            })
            .collect()
    }
}

/// Whether most of `points` (three in four) are within `radius` of `(x, y)`.
fn most_within(points: &[(i32, i32)], (x, y): (i32, i32), radius: i64) -> bool {
    let total = points.len();
    if total == 0 {
        return false;
    }
    let inside = points
        .iter()
        .filter(|&&(px, py)| {
            let dx = i64::from(px) - i64::from(x);
            let dy = i64::from(py) - i64::from(y);
            dx * dx + dy * dy <= radius * radius
        })
        .count();
    inside * 4 >= total * 3
}

/// Whether most of `units` (three in four) stand within `radius` of `center`.
fn most_inside(units: &[Mover], center: (i32, i32), radius: i32) -> bool {
    let points: Vec<(i32, i32)> = units.iter().map(|x| x.position).collect();
    most_within(&points, center, i64::from(radius))
}

/// Whether any of `units` has been ordered to attack `target`, or what it is loaded in.
fn ordered_to_attack(units: &[Unit], target: Unit) -> bool {
    let standing = stand_in(target);
    units.iter().any(|unit| {
        unit.target()
            .is_some_and(|x| *x == *target || *x == *standing)
            && unit.order() != order::MOVE
            && unit.order() != order::DIE
    })
}

/// Whether most of `units` are headed into the circle: their order's target point is in it.
fn headed_inside(units: &[Mover], center: (i32, i32), radius: i32) -> bool {
    let points: Vec<(i32, i32)> = units.iter().map(|x| x.heading).collect();
    most_within(&points, center, i64::from(radius) * 3 / 2)
}

/// Whether the current step has been done, at frame `frame`.
unsafe fn step_done(bw: &BwScr, play: &Play, frame: u32) -> bool {
    unsafe {
        let Some(step) = play.current_step() else {
            return false;
        };
        match &step.mark {
            Mark::None => frame.saturating_sub(play.step_frame) >= UNMARKED_STEP_FRAMES,
            Mark::MoveTo { x, y, radius } => {
                most_inside(&own_movers(bw, play.person), (*x, *y), *radius)
            }
            Mark::Attack { targets } => {
                let Some((target, unit)) = attack_target(bw, targets, &play.lost_targets) else {
                    // Every unit it marks is gone: nothing is left to attack.
                    return true;
                };
                let damaged = play
                    .step_target_hp
                    .is_some_and(|(marked, hp)| marked == target && unit.hitpoints() < hp);
                // A marked unit killed since the step came up makes the next one the target.
                let replaced = play
                    .step_target_hp
                    .is_some_and(|(marked, _)| marked != target);
                damaged || replaced || ordered_to_attack(&own_units(bw, play.person), unit)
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
        follow_tracked(bw, &mut play.tracked);
        follow_targets(bw, play);
        play.goals = evaluate_goals(play, frame);
        let units_left = units_left(bw, play.person);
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
        let released = match &step.mark {
            Mark::None => true,
            Mark::MoveTo { x, y, radius } => {
                headed_inside(&own_movers(bw, play.person), (*x, *y), *radius)
            }
            Mark::Attack { targets } => match attack_target(bw, targets, &play.lost_targets) {
                Some((_, unit)) => ordered_to_attack(&own_units(bw, play.person), unit),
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
        #[cfg(debug_assertions)]
        {
            let probed = bw
                .rollback_sync_probe(None)
                .map_or_else(|| "unknown".into(), |probe| probe.to_string());
            super::debug::note_rep_end(record.rep, frame, passed, &record.goals, &probed);
        }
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
            no_end: play.no_end,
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
                let units = own_movers(bw, play.person);
                let from = (!units.is_empty()).then(|| {
                    let count = units.len() as i64;
                    let (sx, sy) = units.iter().fold((0i64, 0i64), |(sx, sy), unit| {
                        (
                            sx + i64::from(unit.position.0),
                            sy + i64::from(unit.position.1),
                        )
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
                let (_, target) = attack_target(bw, targets, &play.lost_targets)?;
                let target = stand_in(target);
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
    fn a_rep_with_no_kill_goal_passes_at_its_time_limit() {
        let running = [
            goal(GoalKind::Lost, 0, 0, GoalState::Pending),
            goal(GoalKind::Time, 9, 10, GoalState::Pending),
        ];
        assert_eq!(rep_outcome(&running, true), None);
        let reached = [
            goal(GoalKind::Lost, 0, 0, GoalState::Pending),
            goal(GoalKind::Time, 10, 10, GoalState::Met),
        ];
        assert_eq!(rep_outcome(&reached, true), Some(true));
        let lost = [
            goal(GoalKind::Lost, 1, 0, GoalState::Failed),
            goal(GoalKind::Time, 10, 10, GoalState::Met),
        ];
        assert_eq!(rep_outcome(&lost, true), Some(false));
        let no_end = [goal(GoalKind::Lost, 0, 0, GoalState::Pending)];
        assert_eq!(rep_outcome(&no_end, true), None);
    }

    #[test]
    fn most_counts_three_in_four() {
        let points = [(0, 0), (10, 0), (0, 10), (500, 500)];
        assert!(most_within(&points, (0, 0), 16));
        assert!(!most_within(&[(0, 0), (10, 0), (500, 0)], (0, 0), 16));
        assert!(!most_within(&[], (0, 0), 16));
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
