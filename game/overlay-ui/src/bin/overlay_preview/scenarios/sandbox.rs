//! A sandbox game's controls ([`overlay_ui::sandbox`]): the bar, and while the game is edited the
//! tool rail and the inspector, for each tool and for a selection of another player's units.

use egui::{Color32, Rect, pos2};
use overlay_ui::sandbox::{
    Cheat, CoachMark, CoachView, DraftGoalView, DraftMark, DraftStepView, DrillDraftView,
    DrillGoalView, DrillPhase, DrillView, GoalKind, GoalState, Mode, OrderView, PlayerView,
    RepView, RosterEntry, SandboxView, ScenarioView, SelectionView, SpawnRace, StateUnavailable,
    Tool, spawn_units,
};
use serde::{Deserialize, Serialize};

/// The sandbox controls' knobs.
#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Knobs {
    pub testing: bool,
    pub paused: bool,
    pub tool: ToolKnob,
    /// Whether another player's units are selected.
    pub selection: bool,
    /// Whether the scenario has been saved under a name.
    pub named: bool,
    /// Whether the map runs EUD triggers, so leaving Test can't go back.
    pub eud: bool,
    /// The drill being played, if one is.
    pub drill: DrillKnob,
    /// Whether the drill being played is played from the builder.
    pub drill_testing: bool,
    /// The drill being made: none yet, or one with three goals and four steps.
    pub draft: bool,
}

/// The state of a drill being played, as the preview persists it.
#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum DrillKnob {
    None,
    /// The start card.
    Card,
    /// A rep at 0.5x, the coaching marking where to move.
    Move,
    /// The game holding still on the attack step.
    Waiting,
    /// A rep at full speed, nothing drawn.
    Full,
    /// The result of a rep that failed.
    Failed,
    /// The result of the rep that passed the drill.
    Passed,
}

impl Default for Knobs {
    fn default() -> Knobs {
        Knobs {
            testing: false,
            paused: false,
            tool: ToolKnob::Select,
            selection: false,
            named: false,
            eud: false,
            drill: DrillKnob::None,
            drill_testing: false,
            draft: false,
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
    /// The Coach tool, the drill's second step picked.
    Coach,
    Goals,
}

impl ToolKnob {
    pub fn tool(self) -> (Tool, Option<(u16, u8)>) {
        match self {
            ToolKnob::Select => (Tool::Select, None),
            ToolKnob::Units => (Tool::Units, Some((ZERGLING, 12))),
            ToolKnob::Erase => (Tool::Erase, None),
            ToolKnob::Coach => (Tool::Coach, None),
            ToolKnob::Goals => (Tool::Goals, None),
        }
    }

    /// The step of the drill being made that the tool has picked.
    pub fn step(self) -> Option<usize> {
        match self {
            ToolKnob::Coach => Some(1),
            _ => None,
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
    Test,
    /// Tested on a map whose position Test can't return from.
    TestNoReturn,
    DrillCard,
    DrillMove,
    DrillWaiting,
    DrillFull,
    DrillFailed,
    DrillPassed,
    /// Edited, nothing selected, with a drill being made: the scenario's drill summary.
    DrillSummary,
    /// The Goals tool with three goals.
    Goals,
    /// The Goals tool with nothing made yet, a computer's Zerglings selected.
    GoalsEmpty,
    /// The Coach tool, its second step picked.
    Coach,
    /// The drill being made, played from the builder and waiting on its attack step.
    DrillTesting,
}

impl Preset {
    pub const ALL: [Preset; 17] = [
        Preset::Edit,
        Preset::Units,
        Preset::Selection,
        Preset::Erase,
        Preset::Test,
        Preset::TestNoReturn,
        Preset::DrillCard,
        Preset::DrillMove,
        Preset::DrillWaiting,
        Preset::DrillFull,
        Preset::DrillFailed,
        Preset::DrillPassed,
        Preset::DrillSummary,
        Preset::Goals,
        Preset::GoalsEmpty,
        Preset::Coach,
        Preset::DrillTesting,
    ];

    pub fn label(self) -> &'static str {
        match self {
            Preset::Edit => "edit",
            Preset::Units => "units",
            Preset::Selection => "selection",
            Preset::Erase => "erase",
            Preset::Test => "test",
            Preset::TestNoReturn => "test-no-return",
            Preset::DrillCard => "drill-card",
            Preset::DrillMove => "drill-move",
            Preset::DrillWaiting => "drill-waiting",
            Preset::DrillFull => "drill-full-speed",
            Preset::DrillFailed => "drill-failed",
            Preset::DrillPassed => "drill-passed",
            Preset::DrillSummary => "drill-summary",
            Preset::Goals => "goals",
            Preset::GoalsEmpty => "goals-empty",
            Preset::Coach => "coach",
            Preset::DrillTesting => "drill-testing",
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
            Preset::Test => sandbox.testing = true,
            Preset::TestNoReturn => {
                sandbox.testing = true;
                sandbox.paused = true;
                sandbox.eud = true;
            }
            Preset::DrillCard => sandbox.drill = DrillKnob::Card,
            Preset::DrillMove => sandbox.drill = DrillKnob::Move,
            Preset::DrillWaiting => sandbox.drill = DrillKnob::Waiting,
            Preset::DrillFull => sandbox.drill = DrillKnob::Full,
            Preset::DrillFailed => sandbox.drill = DrillKnob::Failed,
            Preset::DrillPassed => sandbox.drill = DrillKnob::Passed,
            Preset::DrillSummary => sandbox.draft = true,
            Preset::Goals => {
                sandbox.draft = true;
                sandbox.tool = ToolKnob::Goals;
            }
            Preset::GoalsEmpty => {
                sandbox.tool = ToolKnob::Goals;
                sandbox.selection = true;
            }
            Preset::Coach => {
                sandbox.draft = true;
                sandbox.tool = ToolKnob::Coach;
            }
            Preset::DrillTesting => {
                sandbox.draft = true;
                sandbox.drill = DrillKnob::Waiting;
                sandbox.drill_testing = true;
            }
        }
    }
}

/// The drill the knob describes, its marks placed for `screen`, as the game would build it for
/// the muta drill on The Gardens.
fn drill_view(knob: DrillKnob, screen: Rect) -> Option<DrillView> {
    // Marks are placed in shares of a 1080p screen, so they land on the same part of the backdrop
    // at any size.
    let at = |x: f32, y: f32| {
        pos2(
            screen.left() + screen.width() * x / 1920.0,
            screen.top() + screen.height() * y / 1080.0,
        )
    };
    let scale = screen.width() / 1920.0;
    let goal = |kind, label: &str, value, target, state| DrillGoalView {
        kind,
        label: Some(label.into()),
        value,
        target,
        state,
    };
    let goals = |killed, lost, killed_state, lost_state| {
        vec![
            goal(GoalKind::Kill, "Marines", killed, 8, killed_state),
            goal(GoalKind::Lost, "Mutalisks", lost, 2, lost_state),
        ]
    };
    let rep = |rep, passed, seconds, speed, killed, lost| RepView {
        rep,
        passed,
        seconds,
        speed,
        progress: killed as f32 / 8.0,
        goals: match passed {
            true => goals(killed, lost, GoalState::Met, GoalState::Met),
            false => goals(killed, lost, GoalState::Failed, GoalState::Failed),
        },
    };
    let mut view = DrillView {
        name: "Muta micro vs marines".into(),
        aim: "Pick off marines at the edge of the group, then pull back before they fire.".into(),
        phase: DrillPhase::Card,
        rep: 0,
        speed: 0.5,
        speeds: vec![0.5, 1.0],
        goals: goals(0, 0, GoalState::Pending, GoalState::Pending),
        coach: None,
        result: None,
        history: Vec::new(),
        drill_passed: false,
        passes_in_row: 0,
        stepped_up: None,
        unavailable: None,
        testing: false,
    };
    match knob {
        DrillKnob::None => return None,
        DrillKnob::Card => {}
        DrillKnob::Move => {
            view.phase = DrillPhase::Running;
            view.rep = 2;
            view.goals = goals(2, 0, GoalState::Pending, GoalState::Pending);
            view.coach = Some(CoachView {
                mark: CoachMark::Move {
                    from: Some(at(1480.0, 420.0)),
                    to: at(1260.0, 330.0),
                    radius: 64.0 * scale,
                },
                caption: Some("Move just outside the marines' range".into()),
                step: 0,
            });
        }
        DrillKnob::Waiting => {
            view.phase = DrillPhase::Waiting;
            view.rep = 2;
            view.goals = goals(2, 0, GoalState::Pending, GoalState::Pending);
            view.coach = Some(CoachView {
                mark: CoachMark::Attack {
                    at: at(1185.0, 385.0),
                    radius: 30.0 * scale,
                },
                caption: Some("Attack the marine at the edge".into()),
                step: 1,
            });
        }
        DrillKnob::Full => {
            view.phase = DrillPhase::Running;
            view.rep = 5;
            view.speed = 1.0;
            view.goals = goals(4, 1, GoalState::Pending, GoalState::Pending);
            view.stepped_up = Some((1, 1.0));
        }
        DrillKnob::Failed => {
            view.phase = DrillPhase::Ended;
            view.rep = 3;
            view.history = vec![
                rep(1, false, 21.4, 0.5, 3, 3),
                rep(2, true, 34.0, 0.5, 8, 1),
                rep(3, false, 26.8, 0.5, 5, 3),
            ];
            view.result = view.history.last().cloned();
            view.goals = view.result.as_ref().unwrap().goals.clone();
        }
        DrillKnob::Passed => {
            view.phase = DrillPhase::Ended;
            view.rep = 6;
            view.speed = 1.0;
            view.drill_passed = true;
            view.passes_in_row = 1;
            view.history = vec![
                rep(2, true, 34.0, 0.5, 8, 1),
                rep(3, false, 26.8, 0.5, 5, 3),
                rep(4, true, 31.2, 0.5, 8, 0),
                rep(5, true, 29.5, 0.5, 8, 2),
                rep(6, true, 17.9, 1.0, 8, 1),
            ];
            view.result = view.history.last().cloned();
            view.goals = view.result.as_ref().unwrap().goals.clone();
        }
    }
    Some(view)
}

/// The drill being made, its marks placed for `screen`: three goals, and four steps the last of
/// which has lost the units it marked.
fn draft_view(screen: Rect, points_per_pixel: f32) -> DrillDraftView {
    let at = |x: f32, y: f32| {
        pos2(
            screen.left() + screen.width() * x / 1920.0,
            screen.top() + screen.height() * y / 1080.0,
        )
    };
    let body = 9.0 * points_per_pixel;
    let goal = |kind, owner, label: Option<&str>, amount| DraftGoalView {
        kind,
        owner,
        label: label.map(String::from),
        amount,
        // Three of the zerglings to kill were erased since the goal was set.
        available: (kind == GoalKind::Kill).then(|| amount.saturating_sub(3)),
    };
    let step = |caption: &str, wait, mark| DraftStepView {
        caption: caption.into(),
        wait,
        mark,
    };
    DrillDraftView {
        aim: "Hold the ramp with marines against a zergling run-by.".into(),
        goals: vec![
            goal(GoalKind::Kill, Some(1), Some("Zergling"), 12),
            goal(GoalKind::Lost, None, Some("Marine"), 2),
            goal(GoalKind::Time, None, None, 90),
        ],
        steps: vec![
            step(
                "Pull the marines back to the top of the ramp",
                false,
                DraftMark::Move {
                    at: at(980.0, 300.0),
                    radius: 64,
                    radius_points: 64.0 * points_per_pixel,
                },
            ),
            step(
                "Focus the lings that reach the top first",
                true,
                DraftMark::Attack {
                    targets: vec![
                        (at(1185.0, 385.0), body),
                        (at(1225.0, 405.0), body),
                        (at(1160.0, 425.0), body),
                    ],
                },
            ),
            step(
                "Step back so the next wave has to climb",
                false,
                DraftMark::Move {
                    at: at(760.0, 250.0),
                    radius: 48,
                    radius_points: 48.0 * points_per_pixel,
                },
            ),
            step(
                "Snipe the hydralisk",
                false,
                DraftMark::Attack {
                    targets: Vec::new(),
                },
            ),
        ],
        repeat_from: Some(0),
        speeds: vec![0.5, 1.0],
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
    let mut drill = drill_view(knobs.drill, screen);
    if let Some(drill) = drill.as_mut().filter(|_| knobs.drill_testing) {
        drill.testing = true;
        drill.name = "The Gardens ramp hold".into();
    }
    SandboxView {
        mode: match (knobs.testing, &drill) {
            (_, Some(drill)) if drill.testing => Mode::Play,
            (true, _) | (_, Some(_)) => Mode::Test,
            (false, None) => Mode::Edit,
        },
        paused: knobs.paused,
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
            name: match knobs.drill {
                DrillKnob::None => knobs.named.then(|| "The Gardens lings rush".into()),
                _ => Some("Muta micro vs marines".into()),
            },
            ..ScenarioView::default()
        },
        drill,
        drill_draft: Some(match knobs.draft {
            true => draft_view(screen, points_per_pixel),
            false => DrillDraftView {
                speeds: vec![0.5, 1.0],
                ..DrillDraftView::default()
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
    changed |= ui.checkbox(&mut sandbox.testing, "testing").changed();
    changed |= ui.checkbox(&mut sandbox.paused, "paused").changed();
    changed |= ui.checkbox(&mut sandbox.selection, "selection").changed();
    changed |= ui.checkbox(&mut sandbox.named, "saved scenario").changed();
    changed |= ui.checkbox(&mut sandbox.eud, "EUD map").changed();
    changed |= ui.checkbox(&mut sandbox.draft, "drill made").changed();
    changed |= ui
        .checkbox(&mut sandbox.drill_testing, "drill from the builder")
        .changed();
    ui.horizontal_wrapped(|ui| {
        ui.label("Drill:");
        for (drill, label) in [
            (DrillKnob::None, "none"),
            (DrillKnob::Card, "card"),
            (DrillKnob::Move, "move"),
            (DrillKnob::Waiting, "waiting"),
            (DrillKnob::Full, "1x"),
            (DrillKnob::Failed, "failed"),
            (DrillKnob::Passed, "passed"),
        ] {
            changed |= ui
                .selectable_value(&mut sandbox.drill, drill, label)
                .changed();
        }
    });
    ui.horizontal(|ui| {
        ui.label("Tool:");
        for (tool, label) in [
            (ToolKnob::Select, "Select"),
            (ToolKnob::Units, "Units"),
            (ToolKnob::Erase, "Erase"),
            (ToolKnob::Coach, "Coach"),
            (ToolKnob::Goals, "Goals"),
        ] {
            changed |= ui
                .selectable_value(&mut sandbox.tool, tool, label)
                .changed();
        }
    });
    changed
}
