//! What verification tooling reads of a sandbox game and asks of it, through
//! [`crate::debug_control`]: debug builds only, like everything there.
//!
//! The simulation's state can only be read on the game thread, and the tooling asks from another,
//! so the sandbox notes here, as they happen, what a check compares: how the scenario's units were
//! brought to their saved states, the state each position was kept and put back with, the state
//! each run of the scenario played started, ended and was sought or rewound to, the state at each
//! frame of the reference run, how the scenario played stands, and how each save went. What the
//! tooling asks for is queued the way the overlay's controls queue it.

use std::sync::atomic::{AtomicU32, Ordering};

use parking_lot::Mutex;

use super::{
    AuthoringChange, AuthoringUnits, LevelChange, Mode, RunKind, SandboxAction, SaveFrom,
    SessionAsk,
};
use crate::bw::Bw;
use crate::bw_scr::BwScr;
use crate::debug_control::{
    DebugSandboxAction, SandboxAttemptNote, SandboxCutNote, SandboxDraftLevelsNote,
    SandboxFollowingNote, SandboxGoalNote, SandboxMomentNote, SandboxPlaybackNote,
    SandboxPositionKind, SandboxPositionNote, SandboxRulesNote, SandboxRunNote, SandboxSaveNote,
    SandboxSessionNote, SandboxSettleReport, SandboxSnapshot, SandboxSnapshotMode, SandboxWallGap,
    SandboxWallUnit, SandboxWallsNote,
};
use crate::game_thread;
use crate::sandbox_scenario::{MomentResult, ScenarioAttempt};

/// How many entries each list keeps.
const KEPT_NOTES: usize = 32;

/// [`FRAME`]'s value before the first logic step.
const NO_FRAME: u32 = u32::MAX;

static FRAME: AtomicU32 = AtomicU32::new(NO_FRAME);

static NOTES: Mutex<Notes> = Mutex::new(Notes {
    next_seq: 1,
    settle: None,
    positions: Vec::new(),
    runs: Vec::new(),
    attempts: Vec::new(),
    session: None,
    reference_hashes: Vec::new(),
    saves: Vec::new(),
    walls: None,
});

struct Notes {
    next_seq: u32,
    settle: Option<SandboxSettleReport>,
    positions: Vec<SandboxPositionNote>,
    runs: Vec<SandboxRunNote>,
    attempts: Vec<SandboxAttemptNote>,
    session: Option<SandboxSessionNote>,
    reference_hashes: Vec<String>,
    saves: Vec<SandboxSaveNote>,
    walls: Option<SandboxWallsNote>,
}

impl Notes {
    fn seq(&mut self) -> u32 {
        let seq = self.next_seq;
        self.next_seq += 1;
        seq
    }
}

fn push<T>(list: &mut Vec<T>, entry: T) {
    if list.len() >= KEPT_NOTES {
        list.remove(0);
    }
    list.push(entry);
}

/// Forgets what was noted in the game before, as a game starts.
pub(super) fn reset_for_game_init() {
    FRAME.store(NO_FRAME, Ordering::Relaxed);
    let mut notes = NOTES.lock();
    notes.settle = None;
    notes.positions.clear();
    notes.runs.clear();
    notes.attempts.clear();
    notes.session = None;
    notes.walls = None;
    notes.reference_hashes.clear();
    notes.saves.clear();
}

/// Notes the frame a logic step has left the simulation at, and how the scenario played stands.
pub(super) unsafe fn note_frame(bw: &BwScr) {
    unsafe {
        if let Some(frame) = bw.rollback_frame_count() {
            FRAME.store(frame, Ordering::Relaxed);
        }
        note_session(bw);
    }
}

/// Notes how the scenario played stands, as the overlay would show it.
pub(super) unsafe fn note_session(bw: &BwScr) {
    let panel = unsafe { super::session::panel(bw) };
    let goal = |goal: &super::GoalPanel| SandboxGoalNote {
        pass: goal.pass,
        kind: goal_kind_name(goal.kind).into(),
        value: goal.progress.value,
        target: goal.progress.target,
        state: match goal.progress.state {
            super::GoalState::Pending => "pending",
            super::GoalState::Met => "met",
            super::GoalState::Failed => "failed",
        }
        .into(),
    };
    let note = panel.map(|panel| SandboxSessionNote {
        shown: panel.shown.map(|x| run_name(x).into()),
        run_frame: panel.run_frame,
        run_frames: panel.run_frames,
        held_at: panel.held_at,
        reference_matches: panel.reference_matches,
        attempts: panel.attempts,
        can_rewind: panel.can_rewind,
        preview: panel.preview,
        goals: panel.goals.iter().map(goal).collect(),
        reference_goals: panel
            .reference_goals
            .as_ref()
            .map(|x| x.iter().map(goal).collect()),
        moments: panel
            .moments
            .iter()
            .map(|x| SandboxMomentNote {
                state: match (x.result, x.up) {
                    (Some(MomentResult::Done), _) => "done",
                    (Some(MomentResult::Missed), _) => "missed",
                    (Some(MomentResult::Shown), _) => "shown",
                    (None, true) => "up",
                    (None, false) => "upcoming",
                }
                .into(),
                hinted: x.hinted,
            })
            .collect(),
        following: panel.following.as_ref().map(|x| SandboxFollowingNote {
            frame: x.frame,
            frames: x.frames,
            waiting: x.waiting,
        }),
        levels: panel.levels.as_ref().map(|x| x.levels),
        best: panel.levels.as_ref().and_then(|x| x.best),
        headline: panel.levels.as_ref().and_then(|x| x.value),
        compared_headline: panel.levels.as_ref().and_then(|x| x.compared),
        attempt_level: panel.attempt_ended.as_ref().and_then(|x| x.level),
        new_best: panel.attempt_ended.as_ref().is_some_and(|x| x.new_best),
        reference_level: panel.reference_ended.as_ref().and_then(|x| x.level),
        cut: panel.cut.as_ref().map(|x| SandboxCutNote {
            you: x.you,
            from_replay: x.from_replay,
            swapping: x.swapping,
            unsaved: x.unsaved,
            saved_as: x.saved_as.clone(),
        }),
    });
    NOTES.lock().session = note;
}

fn goal_kind_name(kind: super::GoalKind) -> &'static str {
    use super::GoalKind;
    match kind {
        GoalKind::Kill => "kill",
        GoalKind::Have => "have",
        GoalKind::Reach => "reach",
        GoalKind::Spot => "spot",
        GoalKind::Gather => "gather",
        GoalKind::Survive => "survive",
        GoalKind::LoseMoreThan => "loseMoreThan",
        GoalKind::EnemyEnters => "enemyEnters",
        GoalKind::TimeRunsOut => "timeRunsOut",
    }
}

fn run_name(kind: RunKind) -> &'static str {
    match kind {
        RunKind::Reference => "reference",
        RunKind::Attempt => "attempt",
    }
}

pub(super) fn note_settled(steps: u32, reached: u32, total: u32, given_up: Vec<String>) {
    NOTES.lock().settle = Some(SandboxSettleReport {
        steps,
        reached,
        total,
        given_up,
    });
}

pub(super) fn note_position(kind: SandboxPositionKind, frame: u32, state: &str) {
    let mut notes = NOTES.lock();
    let seq = notes.seq();
    push(
        &mut notes.positions,
        SandboxPositionNote {
            seq,
            kind,
            frame,
            state: state.into(),
        },
    );
}

/// Notes `event` of a run at its frame `frame`, the world's state hash `state` after it.
pub(super) fn note_run(
    kind: RunKind,
    event: &str,
    frame: u32,
    state: &str,
    keyframe: Option<&str>,
) {
    let mut notes = NOTES.lock();
    let seq = notes.seq();
    if kind == RunKind::Reference && event == "start" {
        notes.reference_hashes.clear();
    }
    push(
        &mut notes.runs,
        SandboxRunNote {
            seq,
            run: run_name(kind).into(),
            event: event.into(),
            frame,
            state: state.into(),
            keyframe: keyframe.map(Into::into),
            playback: None,
            rules: None,
        },
    );
}

/// Notes what the playback of the computer players' commands did in a run of `kind`, or in the
/// game's own run from the setup, as it ends at `frame`.
/// `handed_over` holds each side that handed over to its end before its commands ran out, by its
/// game player, with the frame it did.
pub(super) fn note_playback(
    kind: RunKind,
    frame: u32,
    state: &str,
    counts: super::Counts,
    handed_over: Vec<(u8, u32)>,
) {
    let mut notes = NOTES.lock();
    let seq = notes.seq();
    push(
        &mut notes.runs,
        SandboxRunNote {
            seq,
            run: run_name(kind).into(),
            event: "playback".into(),
            frame,
            state: state.into(),
            keyframe: None,
            playback: Some(SandboxPlaybackNote {
                played: counts.played,
                dropped: counts.dropped,
                found_by_place: counts.found_by_place,
                converted: counts.converted,
                retried: counts.retried,
                sent_on: counts.sent_on,
                handed_over,
            }),
            rules: None,
        },
    );
}

/// Notes what the simple rules of the computer players' sides did in a run of `kind`, or in the
/// game's own run from the setup, as it ends at `frame`.
pub(super) fn note_rules(kind: RunKind, frame: u32, state: &str, counts: super::rules::Counts) {
    let mut notes = NOTES.lock();
    let seq = notes.seq();
    push(
        &mut notes.runs,
        SandboxRunNote {
            seq,
            run: run_name(kind).into(),
            event: "rules".into(),
            frame,
            state: state.into(),
            keyframe: None,
            playback: None,
            rules: Some(SandboxRulesNote {
                orders: counts.orders,
                repeats: counts.repeats,
                fought_back: counts.fought_back,
                retreated: counts.retreated,
                chased: counts.chased,
                gave_up: counts.gave_up,
                returned: counts.returned,
            }),
        },
    );
}

/// Notes the state hash at frame `frame` of the reference run.
pub(super) fn note_reference_frame(frame: u32, state: &str) {
    let mut notes = NOTES.lock();
    let Some(index) = (frame as usize).checked_sub(1) else {
        return;
    };
    let hashes = &mut notes.reference_hashes;
    if index < hashes.len() {
        hashes.truncate(index);
    }
    if index == hashes.len() {
        hashes.push(state.into());
    }
}

/// Notes an attempt that ended, as it is kept.
pub(super) fn note_attempt(attempt: &ScenarioAttempt) {
    let mut notes = NOTES.lock();
    let seq = notes.seq();
    push(
        &mut notes.attempts,
        SandboxAttemptNote {
            seq,
            attempt: attempt.clone(),
        },
    );
}

/// Notes the gaps the check of walls shows, and where the units that may walk through them stand.
pub(super) unsafe fn note_walls(bw: &BwScr, gaps: &[super::WallGap]) {
    let units = unsafe {
        bw.active_units()
            .filter(|x| !x.id().is_building() && !super::is_map_resource(*x))
            .map(|unit| SandboxWallUnit {
                unit_type: unit.id().0,
                player: unit.player(),
                x: unit.position().x,
                y: unit.position().y,
            })
            .collect()
    };
    let gaps = gaps
        .iter()
        .map(|gap| SandboxWallGap {
            from: gap.from,
            to: gap.to,
            fits: gap.fits.iter().map(|x| x.0).collect(),
            open: gap.open,
        })
        .collect();
    NOTES.lock().walls = Some(SandboxWallsNote { gaps, units });
}

/// Forgets the gaps noted, the check being off.
pub(super) fn forget_walls() {
    NOTES.lock().walls = None;
}

/// Notes how a save went: the scenario it saved, or why it didn't.
pub(super) fn note_saved(result: Result<&str, &str>) {
    let mut notes = NOTES.lock();
    let seq = notes.seq();
    let (id, error) = match result {
        Ok(id) => (Some(id.into()), None),
        Err(error) => (None, Some(error.into())),
    };
    push(&mut notes.saves, SandboxSaveNote { seq, id, error });
}

/// Queues `action` the way the overlay control that asks the same queues it.
pub fn act(action: DebugSandboxAction) {
    // A replay is captured from outside any sandbox game.
    let in_any_game = matches!(
        action,
        DebugSandboxAction::PractiseCapture { .. } | DebugSandboxAction::Practise { .. }
    );
    if !in_any_game && !game_thread::is_sandbox() {
        warn!("debugControl: sandbox {action:?} dropped, this is no sandbox game");
        return;
    }
    let session = SandboxAction::Session;
    let authoring = SandboxAction::Authoring;
    super::queue(match action {
        DebugSandboxAction::Save { start } => SandboxAction::SaveScenario {
            as_new: false,
            from: match start {
                true => SaveFrom::Start,
                false => SaveFrom::Moment,
            },
        },
        DebugSandboxAction::BackToSetup => SandboxAction::BackToSetup,
        DebugSandboxAction::Restart => SandboxAction::Restart,
        DebugSandboxAction::StartFromHere => SandboxAction::StartFromHere,
        DebugSandboxAction::Record => SandboxAction::Record,
        DebugSandboxAction::Watch => session(SessionAsk::Watch),
        DebugSandboxAction::Try => session(SessionAsk::Try),
        DebugSandboxAction::Continue => session(SessionAsk::Continue),
        DebugSandboxAction::Rewind => session(SessionAsk::Rewind),
        DebugSandboxAction::Stop => session(SessionAsk::Stop),
        DebugSandboxAction::Seek { frame } => session(SessionAsk::Seek(frame)),
        DebugSandboxAction::Flip => session(SessionAsk::Flip),
        DebugSandboxAction::TryFromHere => session(SessionAsk::TryFromHere),
        DebugSandboxAction::SetPaused { paused } => SandboxAction::SetPaused(paused),
        DebugSandboxAction::CheckWalls { on } => SandboxAction::CheckWalls(on),
        DebugSandboxAction::StepFrame => SandboxAction::StepFrame,
        DebugSandboxAction::SetSpeed { quarters } => {
            match super::SPEEDS.into_iter().find(|x| x.quarters() == quarters) {
                Some(speed) => SandboxAction::SetSpeed(speed),
                None => {
                    warn!("debugControl: no speed is {quarters} quarters of full speed");
                    return;
                }
            }
        }
        DebugSandboxAction::SetReveal { on } => SandboxAction::SetRevealMap(on),
        DebugSandboxAction::SetHints { hints } => {
            session(SessionAsk::SetHints(match hints.as_str() {
                "always" => super::Hints::Always,
                "off" => super::Hints::Off,
                _ => super::Hints::Fading,
            }))
        }
        DebugSandboxAction::Command { unit_type, command } => SandboxAction::DebugCommand {
            unit_type: bw_dat::UnitId(unit_type),
            command,
        },
        DebugSandboxAction::Spawn {
            unit_type,
            player,
            count,
            x,
            y,
        } => SandboxAction::SpawnUnits {
            unit_id: bw_dat::UnitId(unit_type),
            owner: player,
            count,
            x,
            y,
        },
        DebugSandboxAction::SetUpgrade {
            player,
            upgrade,
            level,
        } => SandboxAction::SetUpgrade {
            player,
            upgrade: bw_dat::UpgradeId(upgrade.into()),
            level,
        },
        DebugSandboxAction::SetTech { player, tech, on } => SandboxAction::SetTech {
            player,
            tech: bw_dat::TechId(tech.into()),
            researched: on,
        },
        DebugSandboxAction::RemoveGoal { goal } => authoring(AuthoringChange::RemoveGoal(goal)),
        DebugSandboxAction::AddPassGoal { goal } => authoring(AuthoringChange::AddPassGoal(goal)),
        DebugSandboxAction::AddFailGoal { goal } => authoring(AuthoringChange::AddFailGoal(goal)),
        DebugSandboxAction::AddArea { area } => authoring(AuthoringChange::AddArea(area)),
        DebugSandboxAction::AddMoment { moment } => authoring(AuthoringChange::AddMoment(moment)),
        DebugSandboxAction::RemoveMoment { moment } => {
            authoring(AuthoringChange::RemoveMoment(moment))
        }
        DebugSandboxAction::SetMomentCaption { moment, caption } => {
            authoring(AuthoringChange::SetMomentCaption { moment, caption })
        }
        DebugSandboxAction::AddMark { moment, mark } => {
            authoring(AuthoringChange::AddMark { moment, mark })
        }
        DebugSandboxAction::Preview => session(SessionAsk::Preview),
        DebugSandboxAction::SetOpponent { from_replay } => {
            session(SessionAsk::SetOpponent(from_replay))
        }
        DebugSandboxAction::SwapSides => session(SessionAsk::SwapSides),
        DebugSandboxAction::SaveLaunched => session(SessionAsk::SaveLaunched),
        DebugSandboxAction::PractiseCapture {
            side,
            at_frame,
            frames,
            path,
            drop_side,
        } => {
            let debug = super::practise::DebugFollow::new(path, drop_side);
            super::practise::ask_replay_capture(side, at_frame, frames, debug);
            return;
        }
        DebugSandboxAction::Practise { side } => {
            super::practise::begin(side, (6, 1));
            return;
        }
        DebugSandboxAction::PractiseNoteRuns { path } => {
            super::practise::note_runs_to(path);
            return;
        }
        DebugSandboxAction::SetVaryLuck { on } => authoring(AuthoringChange::SetVaryLuck(on)),
        DebugSandboxAction::SetVision { vision } => authoring(AuthoringChange::SetVision(vision)),
        DebugSandboxAction::KillInArea {
            left,
            top,
            right,
            bottom,
        } => SandboxAction::KillInArea {
            left,
            top,
            right,
            bottom,
        },
        DebugSandboxAction::ActAs { player } => SandboxAction::ActAs(player),
        DebugSandboxAction::SetControlledBy {
            player,
            controlled_by,
        } => authoring(AuthoringChange::SetControlledBy {
            player,
            controlled_by,
        }),
        DebugSandboxAction::SetRecordingEnd { player, then } => {
            authoring(AuthoringChange::SetRecordingEnd { player, then })
        }
        DebugSandboxAction::SetHeadline { headline } => {
            authoring(AuthoringChange::Levels(LevelChange::SetHeadline(headline)))
        }
        DebugSandboxAction::SetRunTier { tier } => {
            authoring(AuthoringChange::Levels(LevelChange::SetRunTier(tier)))
        }
        DebugSandboxAction::SetBarsFromRun => {
            authoring(AuthoringChange::Levels(LevelChange::SetFromRun))
        }
        DebugSandboxAction::StepBar { index, delta } => {
            authoring(AuthoringChange::Levels(LevelChange::StepBar {
                index,
                delta,
            }))
        }
        DebugSandboxAction::NewRulesGroup { player, units } => {
            authoring(AuthoringChange::NewGroup {
                player,
                units: units.map_or(AuthoringUnits::Selection, AuthoringUnits::Tags),
            })
        }
        DebugSandboxAction::OpenRulesGroup { player, group } => {
            authoring(AuthoringChange::OpenGroup(group.map(|x| (player, x))))
        }
        DebugSandboxAction::SetOrderCursor { frame } => {
            authoring(AuthoringChange::SetOrderCursor(frame))
        }
        DebugSandboxAction::SetRulesGroup {
            player,
            group,
            fight_back,
            retreat,
            chase,
            repeat_every,
        } => {
            let group = (player, group);
            super::queue(authoring(AuthoringChange::SetFightBack {
                group,
                on: fight_back,
            }));
            super::queue(authoring(AuthoringChange::SetRetreat {
                group,
                below: retreat.map(|x| x.below),
                at: retreat.map(|x| (x.x, x.y)),
            }));
            super::queue(authoring(AuthoringChange::SetChase {
                group,
                range: chase,
            }));
            authoring(AuthoringChange::SetRepeat {
                group,
                every: repeat_every,
            })
        }
    });
}

/// What has been noted of this sandbox game, or `None` outside one.
pub fn snapshot() -> Option<SandboxSnapshot> {
    if !game_thread::is_sandbox() {
        return None;
    }
    let frame = Some(FRAME.load(Ordering::Relaxed)).filter(|&x| x != NO_FRAME);
    let notes = NOTES.lock();
    Some(SandboxSnapshot {
        mode: match super::mode::mode() {
            Mode::Setup => SandboxSnapshotMode::Setup,
            Mode::Run => SandboxSnapshotMode::Run,
            Mode::Opening => SandboxSnapshotMode::Opening,
            Mode::Watch => SandboxSnapshotMode::Watch,
            Mode::Try => SandboxSnapshotMode::Try,
            Mode::Review => SandboxSnapshotMode::Review,
        },
        clock: super::mode::clock_at(frame.unwrap_or(0)),
        paused: super::pace::panel().1,
        edited: super::mode::has_edits_to_lose(),
        frame,
        settled: super::scenario::is_rebuilt_and_settled(),
        acting_as: super::control::acting_as_other(),
        settle: notes.settle.clone(),
        positions: notes.positions.clone(),
        runs: notes.runs.clone(),
        attempts: notes.attempts.clone(),
        session: notes.session.clone(),
        draft_levels: super::authoring::levels_note().map(|(levels, run, run_tier)| {
            SandboxDraftLevelsNote {
                levels,
                run: run.map(|x| x.0),
                run_source: run.map(|x| {
                    match x.1 {
                        super::RunSource::Reference => "reference",
                        super::RunSource::Try => "try",
                        super::RunSource::Saved => "saved",
                    }
                    .into()
                }),
                run_tier,
            }
        }),
        reference_hashes: notes.reference_hashes.clone(),
        saves: notes.saves.clone(),
        walls: notes.walls.clone(),
    })
}

/// Sends, through the game's command sender as the local player's input does, a selection of the
/// person's units of `unit_type` and then `command`. A burrowed unit isn't selected, as most
/// commands are refused to one, and a command the game refuses to more than one unit selected (a
/// Build, a Train, a Lift off, a Research, an Upgrade or a building's morph) gets one. A command of
/// another length than the game reads is dropped, as the game would misread the turn holding it.
pub(super) unsafe fn send_command(bw: &BwScr, unit_type: bw_dat::UnitId, command: &[u8]) {
    unsafe {
        let Some(player) = super::control::acting_as(bw) else {
            return;
        };
        let length = crate::bw::commands::command_length(command, bw.game_command_lengths());
        if length != Some(command.len()) {
            warn!("debugControl: sandbox command {command:x?} isn't one the game reads; dropped");
            return;
        }
        const ONE_UNIT_COMMANDS: [u8; 6] = [0x0c, 0x1f, 0x2f, 0x30, 0x32, 0x35];
        let most = match ONE_UNIT_COMMANDS.contains(&command[0]) {
            true => 1,
            false => super::orders::SELECTION_SLOTS,
        };
        let units: Vec<crate::bw::unit::Unit> = bw
            .active_units()
            .filter(|x| {
                x.player() == player
                    && x.id() == unit_type
                    && !x.is_burrowed()
                    && !super::is_dying_or_erased(*x)
            })
            .take(most)
            .collect();
        let Some(select) = super::orders::select_command(bw, &units) else {
            return;
        };
        debug!(
            "debugControl: sending a selection of {} units of type {:#x}, then {command:x?}",
            units.len(),
            unit_type.0
        );
        (bw.send_command)(select.as_ptr(), select.len());
        (bw.send_command)(command.as_ptr(), command.len());
    }
}
