//! A sandbox game's controls ([`overlay_ui::sandbox`]): the bar, and while the game is edited the
//! tool rail and the inspector, for each tool and for a selection of another player's units, and
//! the HUD of a scenario being played.

use egui::{Color32, Rect, pos2};
use overlay_ui::sandbox::{
    AreaView, AttemptOutcome, AttemptView, Cheat, DraftGoalView, DraftMomentView, EndedView,
    EventView, GoalKind, GoalState, GoalView, HintsSetting, MarkView, Mode, MomentOutcome,
    MomentView, OrderView, PlayerView, PreparingView, RosterEntry, RunShown, SandboxView,
    ScenarioDraftView, ScenarioMode, ScenarioView, SelectionView, SessionView, SpawnRace,
    StateUnavailable, Tool, spawn_units,
};
use serde::{Deserialize, Serialize};

/// The sandbox controls' knobs.
#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Knobs {
    /// Whether the game runs from the edited position (Play).
    pub playing: bool,
    pub paused: bool,
    pub tool: ToolKnob,
    /// Whether another player's units are selected.
    pub selection: bool,
    /// Whether the scenario has been saved under a name.
    pub named: bool,
    /// Whether the map runs EUD triggers, so leaving Play can't go back.
    pub eud: bool,
    /// The scenario being played, if one is.
    pub scenario: PlayKnob,
    /// Whether the scenario being played is played from the builder.
    pub from_builder: bool,
    /// The scenario being made: none yet, or one with a goal of every kind, an area, and a
    /// reference run with moments along it.
    pub draft: bool,
    /// The reference run being looked over in the builder, by the Reference tool.
    pub reference_preview: bool,
    /// The reference run being recorded.
    pub recording: bool,
}

/// The state of a scenario being played, as the preview persists it.
#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum PlayKnob {
    None,
    /// The opening card of a scenario with a reference run.
    Opening,
    /// The opening card of a scenario without one, or goals.
    OpeningBare,
    /// The opening card while the reference run is got ready, watching asked for and waiting.
    OpeningPreparing,
    /// The reference run playing.
    Watch,
    /// Watching held on a moment.
    WatchHeld,
    /// The reference run played to its end.
    WatchEnd,
    /// An attempt with a hint marking where to move and the key to press.
    Try,
    /// An attempt later on, a hint ringing the units within reach.
    TryRing,
    /// An attempt at a scenario without goals.
    TryNoGoals,
    /// The result of an attempt that failed.
    Failed,
    /// The result of an attempt that passed.
    Passed,
    /// The attempt reviewed, against the reference run.
    Review,
    /// The reference run shown in the attempt's place while reviewing.
    ReviewReference,
}

impl Default for Knobs {
    fn default() -> Knobs {
        Knobs {
            playing: false,
            paused: false,
            tool: ToolKnob::Select,
            selection: false,
            named: false,
            eud: false,
            scenario: PlayKnob::None,
            from_builder: false,
            draft: false,
            reference_preview: false,
            recording: false,
        }
    }
}

/// The tool the knobs pick, as the preview persists it.
#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ToolKnob {
    Select,
    /// The Units tool, with twelve Zerglings picked.
    Units,
    Erase,
    Areas,
    Goals,
    Reference,
}

impl ToolKnob {
    pub fn tool(self) -> (Tool, Option<(u16, u8)>) {
        match self {
            ToolKnob::Select => (Tool::Select, None),
            ToolKnob::Units => (Tool::Units, Some((ZERGLING, 12))),
            ToolKnob::Erase => (Tool::Erase, None),
            ToolKnob::Areas => (Tool::Areas, None),
            ToolKnob::Goals => (Tool::Goals, None),
            ToolKnob::Reference => (Tool::Reference, None),
        }
    }
}

const ZERGLING: u16 = 37;

/// A one-click state of the sandbox controls.
#[derive(Clone, Copy)]
pub enum Preset {
    /// Edited, nothing selected: the scenario's players, resources and cheats.
    Edit,
    /// Placing Zerglings, the pointer over the map.
    Units,
    /// A computer's Zerglings selected.
    Selection,
    Erase,
    Play,
    /// Played on a map whose position Play can't return from.
    PlayNoReturn,
    ScenarioOpening,
    ScenarioOpeningBare,
    ScenarioOpeningPreparing,
    ScenarioWatch,
    ScenarioWatchHeld,
    ScenarioWatchEnd,
    ScenarioTry,
    ScenarioTryRing,
    ScenarioTryNoGoals,
    ScenarioFailed,
    ScenarioPassed,
    ScenarioReview,
    ScenarioReviewReference,
    /// Edited, nothing selected, with a scenario being made: its goal summary.
    ScenarioSummary,
    /// The Goals tool with three goals.
    Goals,
    /// The Goals tool with nothing made yet, a computer's Zerglings selected.
    GoalsEmpty,
    /// The scenario being made, tried from the builder with a hint marking a move.
    ScenarioFromBuilder,
    /// The Areas tool with an area drawn.
    Areas,
    /// The Reference tool before a reference run is recorded.
    ReferenceEmpty,
    /// The Reference tool looking over the run, its moments along the strip.
    Reference,
    /// The reference run being recorded.
    Recording,
}

impl Preset {
    pub const ALL: [Preset; 27] = [
        Preset::Edit,
        Preset::Units,
        Preset::Selection,
        Preset::Erase,
        Preset::Play,
        Preset::PlayNoReturn,
        Preset::ScenarioOpening,
        Preset::ScenarioOpeningBare,
        Preset::ScenarioOpeningPreparing,
        Preset::ScenarioWatch,
        Preset::ScenarioWatchHeld,
        Preset::ScenarioWatchEnd,
        Preset::ScenarioTry,
        Preset::ScenarioTryRing,
        Preset::ScenarioTryNoGoals,
        Preset::ScenarioFailed,
        Preset::ScenarioPassed,
        Preset::ScenarioReview,
        Preset::ScenarioReviewReference,
        Preset::ScenarioSummary,
        Preset::Goals,
        Preset::GoalsEmpty,
        Preset::ScenarioFromBuilder,
        Preset::Areas,
        Preset::ReferenceEmpty,
        Preset::Reference,
        Preset::Recording,
    ];

    pub fn label(self) -> &'static str {
        match self {
            Preset::Edit => "edit",
            Preset::Units => "units",
            Preset::Selection => "selection",
            Preset::Erase => "erase",
            Preset::Play => "play",
            Preset::PlayNoReturn => "play-no-return",
            Preset::ScenarioOpening => "scenario-opening",
            Preset::ScenarioOpeningBare => "scenario-opening-bare",
            Preset::ScenarioOpeningPreparing => "scenario-opening-preparing",
            Preset::ScenarioWatch => "scenario-watch",
            Preset::ScenarioWatchHeld => "scenario-watch-held",
            Preset::ScenarioWatchEnd => "scenario-watch-end",
            Preset::ScenarioTry => "scenario-try",
            Preset::ScenarioTryRing => "scenario-try-ring",
            Preset::ScenarioTryNoGoals => "scenario-try-no-goals",
            Preset::ScenarioFailed => "scenario-failed",
            Preset::ScenarioPassed => "scenario-passed",
            Preset::ScenarioReview => "scenario-review",
            Preset::ScenarioReviewReference => "scenario-review-reference",
            Preset::ScenarioSummary => "scenario-summary",
            Preset::Goals => "goals",
            Preset::GoalsEmpty => "goals-empty",
            Preset::ScenarioFromBuilder => "scenario-from-builder",
            Preset::Areas => "areas",
            Preset::ReferenceEmpty => "reference-empty",
            Preset::Reference => "reference",
            Preset::Recording => "recording",
        }
    }

    pub fn apply(self, knobs: &mut crate::knobs::Knobs) {
        let sandbox = &mut knobs.sandbox;
        *sandbox = Knobs {
            named: true,
            ..Knobs::default()
        };
        knobs.host.pointer = None;
        knobs.host.pointer_on = None;
        match self {
            Preset::Edit => sandbox.named = false,
            Preset::Units => {
                sandbox.tool = ToolKnob::Units;
                knobs.host.pointer = Some((760.0, 330.0));
            }
            Preset::Selection => sandbox.selection = true,
            Preset::Erase => sandbox.tool = ToolKnob::Erase,
            Preset::Play => sandbox.playing = true,
            Preset::PlayNoReturn => {
                sandbox.playing = true;
                sandbox.paused = true;
                sandbox.eud = true;
            }
            Preset::ScenarioOpening => sandbox.scenario = PlayKnob::Opening,
            Preset::ScenarioOpeningBare => sandbox.scenario = PlayKnob::OpeningBare,
            Preset::ScenarioOpeningPreparing => sandbox.scenario = PlayKnob::OpeningPreparing,
            Preset::ScenarioWatch => sandbox.scenario = PlayKnob::Watch,
            Preset::ScenarioWatchHeld => sandbox.scenario = PlayKnob::WatchHeld,
            Preset::ScenarioWatchEnd => sandbox.scenario = PlayKnob::WatchEnd,
            Preset::ScenarioTry => sandbox.scenario = PlayKnob::Try,
            Preset::ScenarioTryRing => sandbox.scenario = PlayKnob::TryRing,
            Preset::ScenarioTryNoGoals => sandbox.scenario = PlayKnob::TryNoGoals,
            Preset::ScenarioFailed => sandbox.scenario = PlayKnob::Failed,
            Preset::ScenarioPassed => sandbox.scenario = PlayKnob::Passed,
            Preset::ScenarioReview => sandbox.scenario = PlayKnob::Review,
            Preset::ScenarioReviewReference => sandbox.scenario = PlayKnob::ReviewReference,
            Preset::ScenarioSummary => sandbox.draft = true,
            Preset::Goals => {
                sandbox.draft = true;
                sandbox.tool = ToolKnob::Goals;
            }
            Preset::GoalsEmpty => {
                sandbox.tool = ToolKnob::Goals;
                sandbox.selection = true;
            }
            Preset::ScenarioFromBuilder => {
                sandbox.draft = true;
                sandbox.scenario = PlayKnob::Try;
                sandbox.from_builder = true;
            }
            Preset::Areas => {
                sandbox.draft = true;
                sandbox.tool = ToolKnob::Areas;
            }
            Preset::ReferenceEmpty => sandbox.tool = ToolKnob::Reference,
            Preset::Reference => {
                sandbox.draft = true;
                sandbox.tool = ToolKnob::Reference;
                sandbox.reference_preview = true;
                sandbox.paused = true;
            }
            Preset::Recording => {
                sandbox.tool = ToolKnob::Reference;
                sandbox.playing = true;
                sandbox.recording = true;
            }
        }
    }
}

/// The scenario the knob describes, its marks placed for `screen`, as the game would build it for
/// the muta scenario on The Gardens. Returns it with whether the game is paused.
fn session_view(knob: PlayKnob, screen: Rect) -> Option<(SessionView, bool)> {
    // Marks are placed in shares of a 1080p screen, so they land on the same part of the backdrop
    // at any size.
    let at = |x: f32, y: f32| {
        pos2(
            screen.left() + screen.width() * x / 1920.0,
            screen.top() + screen.height() * y / 1080.0,
        )
    };
    let scale = screen.width() / 1920.0;
    let goal = |pass, kind, label: &str, value, target, state| GoalView {
        pass,
        kind,
        label: Some(label.into()),
        value,
        target,
        state,
    };
    let goals = |killed, lost, killed_state, lost_state| {
        vec![
            goal(true, GoalKind::Kill, "Marines", killed, 8, killed_state),
            goal(
                false,
                GoalKind::LoseMoreThan,
                "Mutalisks",
                lost,
                2,
                lost_state,
            ),
        ]
    };
    let pending = |killed, lost| goals(killed, lost, GoalState::Pending, GoalState::Pending);
    let moment = |frame, window, caption: &str, marks| MomentView {
        frame,
        window,
        caption: Some(caption.into()),
        marks,
        up: false,
        hinted: true,
        result: None,
    };
    let mut moments = vec![
        moment(
            18,
            36,
            "Attack-move past the north edge of the Marines",
            vec![
                MarkView::Move {
                    from: Some(at(1480.0, 470.0)),
                    to: at(1230.0, 360.0),
                    radius: 64.0 * scale,
                },
                MarkView::Key { text: "A".into() },
            ],
        ),
        moment(
            96,
            48,
            "Only the top row of Marines can reach you here",
            vec![MarkView::Ring {
                units: [
                    (1150.0, 395.0),
                    (1190.0, 392.0),
                    (1230.0, 398.0),
                    (1270.0, 394.0),
                ]
                .into_iter()
                .map(|(x, y)| (at(x, y), 14.0 * scale))
                .collect(),
            }],
        ),
        moment(
            207,
            36,
            "Now attack into what is left of the clump",
            vec![MarkView::Move {
                from: Some(at(1230.0, 360.0)),
                to: at(1250.0, 470.0),
                radius: 48.0 * scale,
            }],
        ),
        moment(
            420,
            72,
            "Every Marine down, with two Mutalisks lost at most",
            Vec::new(),
        ),
    ];
    let events = |killed: &[u32], lost: &[u32], end: Option<EventView>| {
        let mut events: Vec<EventView> = killed
            .iter()
            .map(|&frame| EventView::Kill {
                frame,
                unit_type: 0,
            })
            .chain(lost.iter().map(|&frame| EventView::Loss {
                frame,
                unit_type: 43,
            }))
            .chain(end)
            .collect();
        events.sort_by_key(|event| match *event {
            EventView::Met { frame, .. }
            | EventView::Missed { frame, .. }
            | EventView::Tripped { frame, .. }
            | EventView::Kill { frame, .. }
            | EventView::Loss { frame, .. } => frame,
        });
        events
    };
    let reference_ended = EndedView {
        outcome: AttemptOutcome::Passed,
        frame: 571,
        events: events(
            &[150, 188, 240, 262, 301, 355, 410, 471],
            &[330],
            Some(EventView::Met {
                frame: 471,
                goal: 0,
            }),
        ),
        moments: vec![MomentOutcome::Done; 4],
    };
    let failed = EndedView {
        outcome: AttemptOutcome::Failed,
        frame: 372,
        events: events(
            &[170, 230, 290, 350],
            &[200, 260, 372],
            Some(EventView::Tripped {
                frame: 372,
                goal: 0,
            }),
        ),
        moments: vec![
            MomentOutcome::Done,
            MomentOutcome::Missed,
            MomentOutcome::Missed,
            MomentOutcome::Shown,
        ],
    };
    let passed = EndedView {
        outcome: AttemptOutcome::Passed,
        frame: 452,
        events: events(
            &[140, 180, 236, 270, 310, 352, 400, 452],
            &[318],
            Some(EventView::Met {
                frame: 452,
                goal: 0,
            }),
        ),
        moments: vec![
            MomentOutcome::Done,
            MomentOutcome::Done,
            MomentOutcome::Missed,
            MomentOutcome::Done,
        ],
    };
    let history = |ended: &[(AttemptOutcome, u32)]| {
        ended
            .iter()
            .map(|&(outcome, frames)| AttemptView {
                outcome,
                frames,
                moments: Vec::new(),
            })
            .collect::<Vec<_>>()
    };
    let mut view = SessionView {
        mode: ScenarioMode::Opening,
        has_reference: true,
        reference_matches: true,
        goals: pending(0, 0),
        hints: HintsSetting::Fading,
        reference_ended: Some(reference_ended.clone()),
        ..SessionView::default()
    };
    let mut paused = true;
    let up = |moments: &mut Vec<MomentView>, frame: u32| {
        for moment in moments.iter_mut() {
            moment.up = frame >= moment.frame && frame < moment.frame + moment.window;
        }
    };
    match knob {
        PlayKnob::None => return None,
        PlayKnob::Opening => {}
        PlayKnob::OpeningBare => {
            view.has_reference = false;
            view.reference_ended = None;
            view.goals = Vec::new();
            moments.clear();
        }
        PlayKnob::OpeningPreparing => {
            view.reference_ended = None;
            view.preparing = Some(PreparingView {
                frame: 1200,
                frames: 2880,
                waiting: true,
            });
        }
        PlayKnob::Watch => {
            view.mode = ScenarioMode::Watch;
            view.shown = Some(RunShown::Reference);
            view.run_frame = 250;
            view.run_frames = Some(571);
            view.goals = pending(4, 0);
            paused = false;
        }
        PlayKnob::WatchHeld => {
            view.mode = ScenarioMode::Watch;
            view.shown = Some(RunShown::Reference);
            view.run_frame = 96;
            view.run_frames = Some(571);
            view.held_at = Some(1);
            view.goals = pending(0, 0);
        }
        PlayKnob::WatchEnd => {
            view.mode = ScenarioMode::Watch;
            view.shown = Some(RunShown::Reference);
            view.run_frame = 571;
            view.run_frames = Some(571);
            view.goals = goals(8, 1, GoalState::Met, GoalState::Pending);
        }
        PlayKnob::Try | PlayKnob::TryRing => {
            view.mode = ScenarioMode::Try;
            view.shown = Some(RunShown::Attempt);
            view.attempts = 2;
            view.run_frame = match knob {
                PlayKnob::Try => 30,
                _ => 110,
            };
            view.goals = match knob {
                PlayKnob::Try => pending(0, 0),
                _ => pending(1, 0),
            };
            view.can_rewind = knob == PlayKnob::TryRing;
            view.history = history(&[(AttemptOutcome::Failed, 372)]);
            paused = false;
        }
        PlayKnob::TryNoGoals => {
            view.mode = ScenarioMode::Try;
            view.shown = Some(RunShown::Attempt);
            view.attempts = 1;
            view.run_frame = 820;
            view.goals = Vec::new();
            view.can_rewind = true;
            view.has_reference = false;
            view.reference_ended = None;
            moments.clear();
            paused = false;
        }
        PlayKnob::Failed | PlayKnob::Review | PlayKnob::ReviewReference => {
            view.mode = ScenarioMode::Review;
            view.attempts = 3;
            view.attempt_ended = Some(failed.clone());
            view.history = history(&[
                (AttemptOutcome::Failed, 290),
                (AttemptOutcome::Passed, 470),
                (AttemptOutcome::Failed, 372),
            ]);
            view.run_frames = Some(failed.frame);
            match knob {
                PlayKnob::Failed => {
                    view.shown = Some(RunShown::Attempt);
                    view.run_frame = failed.frame;
                    view.goals = goals(4, 3, GoalState::Failed, GoalState::Failed);
                }
                PlayKnob::Review => {
                    view.shown = Some(RunShown::Attempt);
                    view.run_frame = 240;
                    view.goals = pending(2, 2);
                    view.reference_goals = Some(pending(3, 0));
                    paused = false;
                }
                _ => {
                    view.shown = Some(RunShown::Reference);
                    view.run_frame = 240;
                    view.run_frames = Some(571);
                    view.goals = pending(3, 0);
                    view.attempt_goals = Some(pending(2, 2));
                }
            }
            for (moment, result) in moments.iter_mut().zip(&failed.moments) {
                if moment.frame + moment.window <= view.run_frame
                    && view.shown == Some(RunShown::Attempt)
                {
                    moment.result = Some(*result);
                }
            }
        }
        PlayKnob::Passed => {
            view.mode = ScenarioMode::Review;
            view.attempts = 6;
            view.shown = Some(RunShown::Attempt);
            view.attempt_ended = Some(passed.clone());
            view.run_frame = passed.frame;
            view.run_frames = Some(passed.frame);
            view.goals = goals(8, 1, GoalState::Met, GoalState::Met);
            view.history = history(&[
                (AttemptOutcome::Passed, 470),
                (AttemptOutcome::Failed, 372),
                (AttemptOutcome::Passed, 501),
                (AttemptOutcome::Stopped, 210),
                (AttemptOutcome::Passed, 452),
            ]);
        }
    }
    up(&mut moments, view.run_frame);
    if view.mode == ScenarioMode::Try {
        // Fading hints after a failed attempt: those it missed.
        for (moment, missed) in moments.iter_mut().zip([false, true, true, false]) {
            moment.hinted = missed || knob == PlayKnob::Try;
        }
    }
    view.frame = view.run_frame;
    view.moments = moments;
    Some((view, paused))
}

/// The scenario being made: a goal of every kind, the first of which has lost some of the units it
/// counts, an area, and a reference run with moments along it, marked for `screen`.
fn draft_view(screen: Rect) -> ScenarioDraftView {
    let goal = |kind, pass, owner, label: Option<&str>, amount| DraftGoalView {
        kind,
        pass,
        owner,
        label: label.map(String::from),
        amount,
        // Three of the zerglings to kill were erased since the goal was set.
        available: (kind == GoalKind::Kill).then(|| amount.saturating_sub(3)),
        area: matches!(kind, GoalKind::Reach | GoalKind::EnemyEnters).then_some(0),
    };
    let at = |x: f32, y: f32| pos2(screen.width() * x, screen.height() * y);
    ScenarioDraftView {
        goals: vec![
            goal(GoalKind::Kill, true, Some(1), Some("Zergling"), 12),
            goal(GoalKind::Have, true, None, Some("Terran SCV"), 8),
            goal(GoalKind::Reach, true, None, Some("Terran Marine"), 4),
            goal(GoalKind::Gather, true, None, Some("Minerals"), 500),
            goal(GoalKind::LoseMoreThan, false, None, Some("Marine"), 2),
            goal(GoalKind::EnemyEnters, false, None, Some("Natural ramp"), 1),
            goal(GoalKind::TimeRunsOut, false, None, None, 90),
        ],
        areas: vec![AreaView {
            name: "Natural ramp".into(),
            rect: Rect::from_min_max(at(0.36, 0.30), at(0.52, 0.50)),
        }],
        reference_frames: Some(2140),
        can_record: true,
        moments: vec![
            DraftMomentView {
                frame: 380,
                window: 48,
                caption: Some("Wall the ramp before the lings arrive".into()),
                marks: vec![
                    MarkView::Move {
                        from: Some(at(0.30, 0.56)),
                        to: at(0.44, 0.40),
                        radius: 14.0 * screen.width() / 853.0,
                    },
                    MarkView::Key { text: "B".into() },
                ],
            },
            DraftMomentView {
                frame: 1020,
                window: 72,
                caption: Some("Pull the SCVs to repair".into()),
                marks: vec![MarkView::Path {
                    points: vec![at(0.24, 0.62), at(0.33, 0.50), at(0.42, 0.44)],
                }],
            },
            DraftMomentView {
                frame: 1700,
                window: 48,
                caption: None,
                marks: Vec::new(),
            },
        ],
        ..ScenarioDraftView::default()
    }
}

/// The view the game would build for the knobs.
pub fn build_view(knobs: &Knobs, screen: Rect) -> SandboxView {
    let player = |id: u8, name: &str, color: Color32, race, you| PlayerView {
        id,
        name: name.into(),
        color,
        race: Some(race),
        you,
        ai_off: !you,
        minerals: if you { 2_000 } else { 50 },
        gas: if you { 1_000 } else { 0 },
    };
    let units = spawn_units(|unit_id| {
        let name = match unit_id {
            0 => "Terran Marine",
            7 => "Terran SCV",
            37 => "Zerg Zergling",
            38 => "Zerg Hydralisk",
            41 => "Zerg Drone",
            43 => "Zerg Mutalisk",
            65 => "Protoss Zealot",
            66 => "Protoss Dragoon",
            _ => match unit_id {
                0..=34 | 58 | 106..=125 => "Terran Unit",
                37..=47 | 62 | 103 | 131..=144 => "Zerg Unit",
                _ => "Protoss Unit",
            },
        };
        let footprint = match unit_id {
            37 => (16, 16),
            106.. => (128, 96),
            _ => (20, 20),
        };
        (name.to_string(), None, footprint, unit_id >= 106)
    });
    let points_per_pixel = screen.width() / 853.0;
    let roster = |owner, unit_type, name: &str, count| RosterEntry {
        owner,
        unit_type,
        name: name.into(),
        count,
    };
    let session = session_view(knobs.scenario, screen);
    let paused = session.as_ref().map_or(knobs.paused, |x| x.1);
    let mut session = session.map(|x| x.0);
    if knobs.reference_preview && session.is_none() {
        session = Some(SessionView {
            mode: ScenarioMode::Watch,
            from_builder: true,
            preview: true,
            has_reference: true,
            shown: Some(RunShown::Reference),
            run_frame: 380,
            run_frames: Some(2140),
            ..SessionView::default()
        });
    }
    if let Some(session) = session.as_mut().filter(|_| knobs.from_builder) {
        session.from_builder = true;
    }
    SandboxView {
        mode: match (knobs.playing, &session) {
            (_, Some(session)) if session.from_builder => Mode::Scenario,
            (true, _) | (_, Some(_)) => Mode::Play,
            (false, None) => Mode::Edit,
        },
        paused,
        speed: 2,
        state_unavailable: knobs.eud.then_some(StateUnavailable::EudTriggers),
        cheats: Cheat::ALL
            .into_iter()
            .map(|cheat| (cheat, cheat == Cheat::RevealMap))
            .collect(),
        players: vec![
            player(
                0,
                "claude-2",
                Color32::from_rgb(244, 4, 4),
                SpawnRace::Terran,
                true,
            ),
            player(
                1,
                "Computer",
                Color32::from_rgb(12, 72, 204),
                SpawnRace::Zerg,
                false,
            ),
        ],
        acting_as: Some(if knobs.selection { 1 } else { 0 }),
        units,
        selection: knobs.selection.then(|| SelectionView {
            count: 12,
            name: Some("Zergling".into()),
            icon: None,
            owner: 1,
            unit_type: Some(ZERGLING),
            hit_points: 12 * 35 - 20,
            max_hit_points: 12 * 35,
            order: Some(OrderView::AttackMove { x: 3200, y: 3600 }),
        }),
        map_name: "The Gardens".into(),
        points_per_pixel,
        scenario: ScenarioView {
            name: match (knobs.scenario, knobs.from_builder) {
                (PlayKnob::None, _) => knobs.named.then(|| "The Gardens lings rush".into()),
                (_, true) => Some("The Gardens ramp hold".into()),
                (_, false) => Some("Muta micro vs marines".into()),
            },
            ..ScenarioView::default()
        },
        session,
        scenario_draft: Some(match (knobs.draft, knobs.recording) {
            (true, _) => draft_view(screen),
            (false, true) => ScenarioDraftView {
                can_record: true,
                recording: true,
                recording_frames: Some(310),
                ..ScenarioDraftView::default()
            },
            (false, false) => ScenarioDraftView {
                can_record: true,
                ..ScenarioDraftView::default()
            },
        }),
        roster: vec![
            roster(0, 0, "Terran Marine", 8),
            roster(0, 7, "Terran SCV", 4),
            roster(0, 106, "Terran Command Center", 1),
            roster(1, ZERGLING, "Zerg Zergling", 24),
            roster(1, 38, "Zerg Hydralisk", 4),
            roster(1, 41, "Zerg Drone", 9),
        ],
        ..SandboxView::default()
    }
}

pub fn knobs_ui(knobs: &mut crate::knobs::Knobs, ui: &mut egui::Ui) -> bool {
    let mut changed = false;
    ui.horizontal_wrapped(|ui| {
        ui.label("Preset:");
        for preset in Preset::ALL {
            if ui.button(preset.label()).clicked() {
                preset.apply(knobs);
                changed = true;
            }
        }
    });
    let sandbox = &mut knobs.sandbox;
    ui.add_space(4.0);
    changed |= ui.checkbox(&mut sandbox.playing, "playing").changed();
    changed |= ui.checkbox(&mut sandbox.paused, "paused").changed();
    changed |= ui.checkbox(&mut sandbox.selection, "selection").changed();
    changed |= ui.checkbox(&mut sandbox.named, "saved scenario").changed();
    changed |= ui.checkbox(&mut sandbox.eud, "EUD map").changed();
    changed |= ui.checkbox(&mut sandbox.draft, "scenario made").changed();
    changed |= ui
        .checkbox(&mut sandbox.reference_preview, "reference run looked over")
        .changed();
    changed |= ui
        .checkbox(&mut sandbox.recording, "reference run recorded")
        .changed();
    changed |= ui
        .checkbox(&mut sandbox.from_builder, "scenario from the builder")
        .changed();
    ui.horizontal_wrapped(|ui| {
        ui.label("Scenario:");
        for (scenario, label) in [
            (PlayKnob::None, "none"),
            (PlayKnob::Opening, "opening"),
            (PlayKnob::OpeningBare, "opening bare"),
            (PlayKnob::OpeningPreparing, "opening preparing"),
            (PlayKnob::Watch, "watch"),
            (PlayKnob::WatchHeld, "watch held"),
            (PlayKnob::WatchEnd, "watch end"),
            (PlayKnob::Try, "try"),
            (PlayKnob::TryRing, "try ring"),
            (PlayKnob::TryNoGoals, "try no goals"),
            (PlayKnob::Failed, "failed"),
            (PlayKnob::Passed, "passed"),
            (PlayKnob::Review, "review"),
            (PlayKnob::ReviewReference, "review reference"),
        ] {
            changed |= ui
                .selectable_value(&mut sandbox.scenario, scenario, label)
                .changed();
        }
    });
    ui.horizontal(|ui| {
        ui.label("Tool:");
        for (tool, label) in [
            (ToolKnob::Select, "Select"),
            (ToolKnob::Units, "Units"),
            (ToolKnob::Erase, "Erase"),
            (ToolKnob::Areas, "Areas"),
            (ToolKnob::Goals, "Goals"),
            (ToolKnob::Reference, "Reference"),
        ] {
            changed |= ui
                .selectable_value(&mut sandbox.tool, tool, label)
                .changed();
        }
    });
    changed
}
