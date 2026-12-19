//! What the sandbox's controls are told of the game, and what the game makes of what the player
//! asks of them: the overlay speaks in screen points and its own names for things, the sandbox's
//! powers in map pixels and the engine's.

use bw_dat::UnitId;
use egui::{Pos2, Rect, pos2};
use overlay_ui::sandbox::{
    Cheat, CoachMark, CoachView, DraftGoalView, DrillDraftView, DrillEdit, DrillGoalView,
    DrillPhase, DrillView, GoalKind, GoalState, Mode, PlayerView, RepView, RosterEntry,
    SandboxCommand, SandboxView, SelectionView, StateUnavailable, spawn_units,
};

use super::{BwVars, MapView, production, stats};
use crate::app_messages::{GameSetupInfo, MapInfo};
use crate::bw_scr::sandbox::{
    self, AuthoringChange, MapArea, PanelState, SPEEDS, SandboxAction, SelectGesture, SessionAsk,
    cheat_flag, note_gesture,
};
use crate::sandbox_scenario::AttemptOutcome;

/// The view of a sandbox game the controls draw, `removing` saying whether they need to know where
/// every unit stands on `screen`.
pub(super) fn build_view(
    bw: &BwVars,
    state: &PanelState,
    setup: Option<&GameSetupInfo>,
    removing: bool,
    screen: Rect,
) -> SandboxView {
    let state_unavailable = if setup.is_some_and(GameSetupInfo::runs_eud_triggers) {
        Some(StateUnavailable::EudTriggers)
    } else {
        state
            .state
            .unavailable
            .as_ref()
            .map(|_| StateUnavailable::NotSupported)
    };
    let units = spawn_units(|unit_id| {
        let id = UnitId(unit_id);
        let placement = id.placement();
        (
            unit_name(bw, id),
            Some(production::unit_icon(id, bw)),
            (placement.width, placement.height),
            id.is_building(),
        )
    });
    let unit_points = match removing {
        true => bw
            .active_units
            .map(|unit| {
                let position = unit.position();
                to_screen(
                    bw.map_view,
                    screen,
                    f32::from(position.x),
                    f32::from(position.y),
                )
            })
            .collect(),
        false => Vec::new(),
    };
    let map_name = match setup.map(|setup| &setup.map) {
        Some(MapInfo::Game(map)) => map.name.clone(),
        _ => String::new(),
    };
    SandboxView {
        // A scenario played draws its own controls; to the builder's keys one the game was
        // started to play is a running game, and one played from the builder is played.
        mode: match state.mode {
            sandbox::Mode::Edit => Mode::Edit,
            sandbox::Mode::Play => Mode::Test,
            _ if state.session.as_ref().is_some_and(|x| x.from_builder) => Mode::Play,
            _ => Mode::Test,
        },
        paused: state.paused,
        speed: SPEEDS
            .iter()
            .position(|&speed| speed == state.speed)
            .unwrap_or(2),
        can_change_speed: state.can_change_speed,
        state_unavailable,
        cheats: cheat_switches(state),
        can_spawn: state.can_spawn,
        can_remove: state.can_kill,
        players: state
            .players
            .iter()
            .map(|player| PlayerView {
                id: player.id,
                name: stats::player_name(bw, player.id),
                color: stats::player_color(bw, player.id),
                race: player.race,
                you: player.you,
                ai_off: player.ai_off,
                minerals: player.minerals,
                gas: player.gas,
            })
            .collect(),
        acting_as: state.acting_as,
        units,
        selection: selection(bw, state),
        map_name,
        points_per_pixel: points_per_pixel(bw.map_view, screen),
        unit_points,
        scenario: state.scenario.clone(),
        drill: state
            .session
            .as_ref()
            .map(|session| session_view(bw, session, &state.scenario, screen)),
        drill_draft: state.draft.as_ref().map(draft_view),
        roster: state
            .roster
            .iter()
            .map(|&(owner, unit_type, count)| RosterEntry {
                owner,
                unit_type,
                name: unit_name(bw, UnitId(unit_type)),
                count,
            })
            .collect(),
    }
}

/// What the builder makes of the scenario, as its inspectors show it.
fn draft_view(draft: &sandbox::DraftPanel) -> DrillDraftView {
    DrillDraftView {
        aim: String::new(),
        goals: draft
            .goals
            .iter()
            .map(|goal| DraftGoalView {
                kind: goal_kind(goal.kind),
                owner: goal.owner,
                label: goal.label.clone(),
                amount: goal.amount,
                available: goal.available,
            })
            .collect(),
        steps: Vec::new(),
        repeat_from: None,
        speeds: vec![1.0],
    }
}

/// The overlay's kind for a goal: the goals of units counted read as kills or losses, the goals of
/// time as time.
fn goal_kind(kind: sandbox::GoalKind) -> GoalKind {
    use sandbox::GoalKind as Kind;
    match kind {
        Kind::Kill | Kind::Have | Kind::Reach | Kind::Spot | Kind::Gather => GoalKind::Kill,
        Kind::LoseMoreThan | Kind::EnemyEnters => GoalKind::Lost,
        Kind::Survive | Kind::TimeRunsOut => GoalKind::Time,
    }
}

/// How many seconds of game time `frames` are, at 42 ms a frame.
fn seconds(frames: u32) -> f32 {
    frames as f32 * 0.042
}

/// The scenario played, as the overlay's view of it, its marks moved from map pixels to the
/// overlay's points on `screen`.
fn session_view(
    bw: &BwVars,
    session: &sandbox::SessionPanel,
    scenario: &overlay_ui::sandbox::ScenarioView,
    screen: Rect,
) -> DrillView {
    let point = |(x, y): (i32, i32)| to_screen(bw.map_view, screen, x as f32, y as f32);
    let scale = points_per_pixel(bw.map_view, screen);
    let goal = |goal: &sandbox::GoalPanel| DrillGoalView {
        kind: goal_kind(goal.kind),
        label: goal.label.clone(),
        value: match goal.kind {
            sandbox::GoalKind::Survive | sandbox::GoalKind::TimeRunsOut => {
                seconds(goal.progress.value) as u32
            }
            _ => goal.progress.value,
        },
        target: match goal.kind {
            sandbox::GoalKind::Survive | sandbox::GoalKind::TimeRunsOut => {
                seconds(goal.progress.target) as u32
            }
            _ => goal.progress.target,
        },
        state: match goal.progress.state {
            sandbox::GoalState::Pending => GoalState::Pending,
            sandbox::GoalState::Met => GoalState::Met,
            sandbox::GoalState::Failed => GoalState::Failed,
        },
    };
    let rep = |number: u32, attempt: &sandbox::AttemptSummary| RepView {
        rep: number,
        passed: attempt.outcome == AttemptOutcome::Passed,
        seconds: seconds(attempt.frames),
        speed: 1.0,
        progress: f32::from(u8::from(attempt.outcome == AttemptOutcome::Passed)),
        goals: Vec::new(),
    };
    let first = session
        .attempts
        .saturating_sub(session.history.len() as u32)
        + 1;
    let history: Vec<RepView> = session
        .history
        .iter()
        .enumerate()
        .map(|(i, x)| rep(first + i as u32, x))
        .collect();
    let trying = session.mode == sandbox::Mode::Try;
    let watching = session.mode == sandbox::Mode::Watch;
    // The hint drawn: the first moment up whose hint shows, or while watching any moment up.
    let coach = session
        .moments
        .iter()
        .enumerate()
        .find(|(_, x)| x.up && ((trying && x.hinted) || watching))
        .map(|(index, moment)| CoachView {
            mark: moment
                .marks
                .iter()
                .find_map(|mark| match mark {
                    sandbox::MarkPanel::Move { from, to } => Some(CoachMark::Move {
                        from: from.map(point),
                        to: point(*to),
                        radius: 96.0 * scale,
                    }),
                    sandbox::MarkPanel::Ring { units } => {
                        units.first().map(|&(x, y, reach)| CoachMark::Attack {
                            at: point((x, y)),
                            radius: (reach.max(8) + 6) as f32 * scale,
                        })
                    }
                    _ => None,
                })
                .unwrap_or(CoachMark::None),
            caption: moment.caption.clone(),
            step: index,
        });
    DrillView {
        name: scenario.name.clone().unwrap_or_default(),
        aim: String::new(),
        phase: match session.mode {
            sandbox::Mode::Try | sandbox::Mode::Watch => DrillPhase::Running,
            sandbox::Mode::Review => DrillPhase::Ended,
            _ => DrillPhase::Card,
        },
        rep: session.attempts,
        speed: 1.0,
        speeds: vec![1.0],
        goals: session.goals.iter().map(goal).collect(),
        coach,
        result: match session.mode {
            sandbox::Mode::Review => history.last().cloned().map(|mut x| {
                x.goals = session.goals.iter().map(goal).collect();
                x
            }),
            _ => None,
        },
        history,
        drill_passed: session
            .history
            .iter()
            .any(|x| x.outcome == AttemptOutcome::Passed),
        passes_in_row: 0,
        stepped_up: None,
        unavailable: None,
        testing: session.from_builder,
    }
}

/// What the game calls a unit, in the game's language.
fn unit_name(bw: &BwVars, id: UnitId) -> String {
    // SAFETY: The overlay is built in the game's draw, on its main thread.
    bw.stat_txt
        .and_then(|stat_txt| unsafe { stat_txt.unit_name(id) })
        .unwrap_or_default()
}

/// The units the local player has selected, as the inspector shows them.
fn selection(bw: &BwVars, state: &PanelState) -> Option<SelectionView> {
    let units: Vec<_> = bw.client_selection.iter().flatten().copied().collect();
    let first = *units.first()?;
    let kind = first.id();
    let one_kind = units.iter().all(|unit| unit.id() == kind);
    // Hit points are kept in 256ths; the game shows a unit with any fraction left as one more.
    let hit_points = units
        .iter()
        .map(|unit| (unit.hitpoints().max(0) as u32).div_ceil(256))
        .sum();
    let max_hit_points = units
        .iter()
        .map(|unit| (unit.id().hitpoints().max(0) as u32) / 256)
        .sum();
    Some(SelectionView {
        count: units.len(),
        name: one_kind.then(|| unit_name(bw, kind)),
        icon: one_kind.then(|| production::unit_icon(kind, bw)),
        owner: first.player(),
        unit_type: one_kind.then_some(kind.0),
        hit_points,
        max_hit_points,
        order: state.selection_order,
    })
}

/// The cheats the controls offer, and whether each is on: every one the sandbox carries out itself,
/// and those it sets as cheat flags where the flags were found.
fn cheat_switches(state: &PanelState) -> Vec<(Cheat, bool)> {
    Cheat::ALL
        .into_iter()
        .filter_map(|cheat| match cheat_flag(cheat) {
            None => Some((cheat, state.map_revealed)),
            Some(bit) => state
                .has_cheat_flags
                .then_some((cheat, state.wanted_cheat_flags & bit != 0)),
        })
        .collect()
}

/// How many of the overlay's points one map pixel of `view` takes on `screen`. The game's view is
/// as wide as the screen and drawn at one scale both ways; it is only as tall as the part of the
/// screen above the console, so its height says nothing of the scale.
fn points_per_pixel(view: MapView, screen: Rect) -> f32 {
    screen.width() / view.width.max(1) as f32
}

/// Where the map pixel `(x, y)` is drawn on `screen`, in the overlay's points.
fn to_screen(view: MapView, screen: Rect, x: f32, y: f32) -> Pos2 {
    let scale = points_per_pixel(view, screen);
    pos2(
        screen.left() + (x - view.left as f32) * scale,
        screen.top() + (y - view.top as f32) * scale,
    )
}

/// The map pixel drawn at the screen point `point`.
fn to_map(view: MapView, screen: Rect, point: Pos2) -> (i32, i32) {
    let scale = points_per_pixel(view, screen);
    (
        (view.left as f32 + (point.x - screen.left()) / scale).round() as i32,
        (view.top as f32 + (point.y - screen.top()) / scale).round() as i32,
    )
}

/// How far a press has to move before its release to have drawn a box, in the overlay's points.
const BOX_MIN: f32 = 4.0;

/// The part of the map `rect` of `screen` shows.
fn map_area(view: MapView, screen: Rect, rect: Rect) -> MapArea {
    let (left, top) = to_map(view, screen, rect.min);
    let (right, bottom) = to_map(view, screen, rect.max);
    MapArea {
        left,
        top,
        right,
        bottom,
    }
}

/// Notes what a primary press the game takes on the map of a sandbox game asks of its selection:
/// every unit of the kind clicked on screen for a double click or a Ctrl+click (`same_kind`), or
/// just the unit clicked, unless the press turns into a box.
pub(super) fn game_pressed(view: MapView, screen: Rect, same_kind: bool) {
    note_gesture(same_kind.then(|| SelectGesture::SameKind(map_area(view, screen, screen))));
}

/// Notes the box the release of a primary press the game took at `from` drew, if it moved.
pub(super) fn game_released(view: MapView, screen: Rect, from: Pos2, to: Pos2) {
    if from.distance(to) >= BOX_MIN {
        let rect = Rect::from_two_pos(from, to);
        note_gesture(Some(SelectGesture::Box(map_area(view, screen, rect))));
    }
}

/// What the sandbox's powers are asked to do for `command`, with the screen the overlay is drawn
/// on being `screen`. `None` for a command that isn't one of theirs.
pub(super) fn action_for(
    command: SandboxCommand,
    bw: &BwVars,
    screen: Rect,
) -> Option<SandboxAction> {
    Some(match command {
        SandboxCommand::SetMode(Mode::Edit) => SandboxAction::BackToEdit,
        SandboxCommand::SetMode(Mode::Test) => SandboxAction::EnterPlay,
        SandboxCommand::SetMode(Mode::Play) => SandboxAction::Session(SessionAsk::Try),
        SandboxCommand::KeepPosition => SandboxAction::KeepPosition,
        SandboxCommand::SetPaused(paused) => SandboxAction::SetPaused(paused),
        SandboxCommand::StepFrame => SandboxAction::StepFrame,
        SandboxCommand::SetSpeed(index) => SandboxAction::SetSpeed(*SPEEDS.get(index)?),
        SandboxCommand::SaveScenario { as_new } => SandboxAction::SaveScenario { as_new },
        SandboxCommand::SetCheat { cheat, on } => match cheat_flag(cheat) {
            Some(bit) => SandboxAction::SetCheatFlag { bit, on },
            None => SandboxAction::SetRevealMap(on),
        },
        SandboxCommand::SetResources {
            player,
            minerals,
            gas,
        } => SandboxAction::SetResources {
            player,
            minerals,
            gas,
        },
        SandboxCommand::Spawn {
            unit_id,
            owner,
            count,
            at,
        } => {
            let (x, y) = to_map(bw.map_view, screen, at);
            SandboxAction::SpawnUnits {
                unit_id: UnitId(unit_id),
                owner,
                count: u32::from(count),
                x,
                y,
            }
        }
        SandboxCommand::RemoveIn { rect, boxed } => {
            let (left, top) = to_map(bw.map_view, screen, rect.min);
            let (right, bottom) = to_map(bw.map_view, screen, rect.max);
            SandboxAction::KillInArea {
                left,
                top,
                right,
                bottom,
                boxed,
            }
        }
        SandboxCommand::RemoveSelection => SandboxAction::KillSelection,
        SandboxCommand::SetSelectionHealth(percent) => {
            SandboxAction::SetSelectionHealth { percent }
        }
        SandboxCommand::ActAs(player) => SandboxAction::ActAs(Some(player)),
        SandboxCommand::StartDrill | SandboxCommand::RetryDrill => {
            SandboxAction::Session(SessionAsk::Try)
        }
        SandboxCommand::Drill(edit) => SandboxAction::Authoring(authoring_change(edit)?),
        SandboxCommand::Leave => return None,
    })
}

/// The change to what the builder makes that `edit` asks for, or `None` for one of what the
/// scenario format no longer holds.
fn authoring_change(edit: DrillEdit) -> Option<AuthoringChange> {
    Some(match edit {
        DrillEdit::AddGoal(goal) => AuthoringChange::AddGoal(goal),
        DrillEdit::SetGoalAmount { goal, amount } => {
            AuthoringChange::SetGoalAmount { goal, amount }
        }
        DrillEdit::RemoveGoal(goal) => AuthoringChange::RemoveGoal(goal),
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use egui::vec2;

    use super::*;
    use crate::app_messages::SandboxOptions;
    use crate::bw_scr::sandbox::StatePanel;
    use crate::bw_scr::sandbox::conditions::StartingConditions;

    /// The panel's state as a game starting with `options` has it once they are applied.
    fn starting_panel(options: SandboxOptions, has_cheat_flags: bool) -> PanelState {
        let (conditions, _) = StartingConditions::of(&options);
        PanelState {
            has_cheat_flags,
            wanted_cheat_flags: conditions.cheats.flags,
            can_spawn: true,
            can_kill: true,
            state: StatePanel::default(),
            map_revealed: conditions.cheats.reveal_map,
            speed: SPEEDS[2],
            can_change_speed: true,
            paused: false,
            mode: sandbox::Mode::Edit,
            players: Vec::new(),
            acting_as: None,
            selection_order: None,
            scenario: Default::default(),
            session: None,
            draft: None,
            roster: Vec::new(),
        }
    }

    #[test]
    fn the_starting_cheats_show_as_on() {
        let options = SandboxOptions {
            cheats: vec![
                "revealMap".into(),
                "invincible".into(),
                "noTechRequirements".into(),
            ],
            ..SandboxOptions::default()
        };
        let switches = cheat_switches(&starting_panel(options, true));
        assert_eq!(
            switches,
            [
                (Cheat::RevealMap, true),
                (Cheat::Invincible, true),
                (Cheat::FastBuild, false),
                (Cheat::NoSupplyLimit, false),
                (Cheat::NoTechRequirements, true),
                (Cheat::UnlimitedEnergy, false),
            ]
        );
    }

    #[test]
    fn with_no_starting_cheats_every_switch_is_off() {
        let switches = cheat_switches(&starting_panel(SandboxOptions::default(), true));
        assert_eq!(switches.len(), Cheat::ALL.len());
        assert!(switches.iter().all(|&(_, on)| !on), "{switches:?}");
    }

    #[test]
    fn without_the_cheat_flags_only_the_reveal_is_offered() {
        let options = SandboxOptions {
            cheats: vec!["revealMap".into(), "fastBuild".into()],
            ..SandboxOptions::default()
        };
        let switches = cheat_switches(&starting_panel(options, false));
        assert_eq!(switches, [(Cheat::RevealMap, true)]);
    }

    #[test]
    fn a_screen_point_and_its_map_pixel_go_back_and_forth() {
        // A 1080p screen shows 853 map pixels across, and 383 down to the console's top.
        let view = MapView {
            left: 3136,
            top: 96,
            width: 853,
            height: 383,
        };
        let screen = Rect::from_min_size(pos2(0.0, 0.0), vec2(1920.0, 1080.0));
        assert_eq!(to_map(view, screen, pos2(0.0, 0.0)), (3136, 96));
        assert_eq!(to_map(view, screen, pos2(650.0, 480.0)), (3425, 309));
        let back = to_screen(view, screen, 3425.0, 309.0);
        assert!(
            (back.x - 650.0).abs() < 1.5 && (back.y - 480.0).abs() < 1.5,
            "{back:?}"
        );
    }
}
