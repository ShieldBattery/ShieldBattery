//! A sandbox game's controls ([`overlay_ui::sandbox`]): the bar, and while the game is edited the
//! tool rail and the inspector, for each tool and for a selection of another player's units, and
//! the HUD of a scenario being played.

use egui::{Color32, Rect, pos2};
use overlay_ui::sandbox::{
    AttemptResultView, Cheat, CoachMark, CoachView, DraftGoalView, GoalKind, GoalState, Mode,
    OrderView, PlayGoalView, PlayPhase, PlayerView, RosterEntry, SandboxView, ScenarioDraftView,
    ScenarioPlayView, ScenarioView, SelectionView, SpawnRace, StateUnavailable, Tool, spawn_units,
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
    /// The scenario being made: none yet, or one with three goals.
    pub draft: bool,
}

/// The state of a scenario being played, as the preview persists it.
#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum PlayKnob {
    None,
    /// The start card.
    Card,
    /// An attempt with the coaching marking where to move.
    Move,
    /// An attempt with the coaching marking a unit to attack.
    Attack,
    /// An attempt with nothing drawn.
    Plain,
    /// The result of an attempt that failed.
    Failed,
    /// The result of an attempt that passed.
    Passed,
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
    Goals,
}

impl ToolKnob {
    pub fn tool(self) -> (Tool, Option<(u16, u8)>) {
        match self {
            ToolKnob::Select => (Tool::Select, None),
            ToolKnob::Units => (Tool::Units, Some((ZERGLING, 12))),
            ToolKnob::Erase => (Tool::Erase, None),
            ToolKnob::Goals => (Tool::Goals, None),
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
    ScenarioCard,
    ScenarioMove,
    ScenarioAttack,
    ScenarioPlain,
    ScenarioFailed,
    ScenarioPassed,
    /// Edited, nothing selected, with a scenario being made: its goal summary.
    ScenarioSummary,
    /// The Goals tool with three goals.
    Goals,
    /// The Goals tool with nothing made yet, a computer's Zerglings selected.
    GoalsEmpty,
    /// The scenario being made, tried from the builder with the coaching marking a move.
    ScenarioFromBuilder,
}

impl Preset {
    pub const ALL: [Preset; 16] = [
        Preset::Edit,
        Preset::Units,
        Preset::Selection,
        Preset::Erase,
        Preset::Play,
        Preset::PlayNoReturn,
        Preset::ScenarioCard,
        Preset::ScenarioMove,
        Preset::ScenarioAttack,
        Preset::ScenarioPlain,
        Preset::ScenarioFailed,
        Preset::ScenarioPassed,
        Preset::ScenarioSummary,
        Preset::Goals,
        Preset::GoalsEmpty,
        Preset::ScenarioFromBuilder,
    ];

    pub fn label(self) -> &'static str {
        match self {
            Preset::Edit => "edit",
            Preset::Units => "units",
            Preset::Selection => "selection",
            Preset::Erase => "erase",
            Preset::Play => "play",
            Preset::PlayNoReturn => "play-no-return",
            Preset::ScenarioCard => "scenario-card",
            Preset::ScenarioMove => "scenario-move",
            Preset::ScenarioAttack => "scenario-attack",
            Preset::ScenarioPlain => "scenario-plain",
            Preset::ScenarioFailed => "scenario-failed",
            Preset::ScenarioPassed => "scenario-passed",
            Preset::ScenarioSummary => "scenario-summary",
            Preset::Goals => "goals",
            Preset::GoalsEmpty => "goals-empty",
            Preset::ScenarioFromBuilder => "scenario-from-builder",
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
            Preset::ScenarioCard => sandbox.scenario = PlayKnob::Card,
            Preset::ScenarioMove => sandbox.scenario = PlayKnob::Move,
            Preset::ScenarioAttack => sandbox.scenario = PlayKnob::Attack,
            Preset::ScenarioPlain => sandbox.scenario = PlayKnob::Plain,
            Preset::ScenarioFailed => sandbox.scenario = PlayKnob::Failed,
            Preset::ScenarioPassed => sandbox.scenario = PlayKnob::Passed,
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
                sandbox.scenario = PlayKnob::Move;
                sandbox.from_builder = true;
            }
        }
    }
}

/// The scenario the knob describes, its marks placed for `screen`, as the game would build it for
/// the muta scenario on The Gardens.
fn play_view(knob: PlayKnob, screen: Rect) -> Option<ScenarioPlayView> {
    // Marks are placed in shares of a 1080p screen, so they land on the same part of the backdrop
    // at any size.
    let at = |x: f32, y: f32| {
        pos2(
            screen.left() + screen.width() * x / 1920.0,
            screen.top() + screen.height() * y / 1080.0,
        )
    };
    let scale = screen.width() / 1920.0;
    let goal = |kind, label: &str, value, target, state| PlayGoalView {
        kind,
        label: Some(label.into()),
        value,
        target,
        state,
    };
    let goals = |killed, lost, killed_state, lost_state| {
        vec![
            goal(GoalKind::Kill, "Marines", killed, 8, killed_state),
            goal(GoalKind::LoseMoreThan, "Mutalisks", lost, 2, lost_state),
        ]
    };
    let attempt = |attempt, passed, seconds, killed, lost| AttemptResultView {
        attempt,
        passed,
        seconds,
        goals: match passed {
            true => goals(killed, lost, GoalState::Met, GoalState::Met),
            false => goals(killed, lost, GoalState::Failed, GoalState::Failed),
        },
    };
    let mut view = ScenarioPlayView {
        name: "Muta micro vs marines".into(),
        phase: PlayPhase::Card,
        attempt: 0,
        goals: goals(0, 0, GoalState::Pending, GoalState::Pending),
        coach: None,
        result: None,
        history: Vec::new(),
        unavailable: None,
        from_builder: false,
    };
    match knob {
        PlayKnob::None => return None,
        PlayKnob::Card => {}
        PlayKnob::Move => {
            view.phase = PlayPhase::Running;
            view.attempt = 2;
            view.goals = goals(2, 0, GoalState::Pending, GoalState::Pending);
            view.coach = Some(CoachView {
                mark: CoachMark::Move {
                    from: Some(at(1480.0, 420.0)),
                    to: at(1260.0, 330.0),
                    radius: 64.0 * scale,
                },
                caption: Some("Move just outside the marines' range".into()),
                moment: 0,
            });
        }
        PlayKnob::Attack => {
            view.phase = PlayPhase::Running;
            view.attempt = 2;
            view.goals = goals(2, 0, GoalState::Pending, GoalState::Pending);
            view.coach = Some(CoachView {
                mark: CoachMark::Attack {
                    at: at(1185.0, 385.0),
                    radius: 30.0 * scale,
                },
                caption: Some("Attack the marine at the edge".into()),
                moment: 1,
            });
        }
        PlayKnob::Plain => {
            view.phase = PlayPhase::Running;
            view.attempt = 5;
            view.goals = goals(4, 1, GoalState::Pending, GoalState::Pending);
        }
        PlayKnob::Failed => {
            view.phase = PlayPhase::Ended;
            view.attempt = 3;
            view.history = vec![
                attempt(1, false, 21.4, 3, 3),
                attempt(2, true, 34.0, 8, 1),
                attempt(3, false, 26.8, 5, 3),
            ];
            view.result = view.history.last().cloned();
            view.goals = view.result.as_ref().unwrap().goals.clone();
        }
        PlayKnob::Passed => {
            view.phase = PlayPhase::Ended;
            view.attempt = 6;
            view.history = vec![
                attempt(2, true, 34.0, 8, 1),
                attempt(3, false, 26.8, 5, 3),
                attempt(4, true, 31.2, 8, 0),
                attempt(5, true, 29.5, 8, 2),
                attempt(6, true, 17.9, 8, 1),
            ];
            view.result = view.history.last().cloned();
            view.goals = view.result.as_ref().unwrap().goals.clone();
        }
    }
    Some(view)
}

/// The scenario being made: three goals, the first of which has lost some of the units it counts.
fn draft_view() -> ScenarioDraftView {
    let goal = |kind, pass, owner, label: Option<&str>, amount| DraftGoalView {
        kind,
        pass,
        owner,
        label: label.map(String::from),
        amount,
        // Three of the zerglings to kill were erased since the goal was set.
        available: (kind == GoalKind::Kill).then(|| amount.saturating_sub(3)),
    };
    ScenarioDraftView {
        goals: vec![
            goal(GoalKind::Kill, true, Some(1), Some("Zergling"), 12),
            goal(GoalKind::LoseMoreThan, false, None, Some("Marine"), 2),
            goal(GoalKind::TimeRunsOut, false, None, None, 90),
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
    let mut play = play_view(knobs.scenario, screen);
    if let Some(play) = play.as_mut().filter(|_| knobs.from_builder) {
        play.from_builder = true;
        play.name = "The Gardens ramp hold".into();
    }
    SandboxView {
        mode: match (knobs.playing, &play) {
            (_, Some(play)) if play.from_builder => Mode::Scenario,
            (true, _) | (_, Some(_)) => Mode::Play,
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
            name: match knobs.scenario {
                PlayKnob::None => knobs.named.then(|| "The Gardens lings rush".into()),
                _ => Some("Muta micro vs marines".into()),
            },
            ..ScenarioView::default()
        },
        play,
        scenario_draft: Some(match knobs.draft {
            true => draft_view(),
            false => ScenarioDraftView::default(),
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
        .checkbox(&mut sandbox.from_builder, "scenario from the builder")
        .changed();
    ui.horizontal_wrapped(|ui| {
        ui.label("Scenario:");
        for (scenario, label) in [
            (PlayKnob::None, "none"),
            (PlayKnob::Card, "card"),
            (PlayKnob::Move, "move"),
            (PlayKnob::Attack, "attack"),
            (PlayKnob::Plain, "plain"),
            (PlayKnob::Failed, "failed"),
            (PlayKnob::Passed, "passed"),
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
            (ToolKnob::Goals, "Goals"),
        ] {
            changed |= ui
                .selectable_value(&mut sandbox.tool, tool, label)
                .changed();
        }
    });
    changed
}
