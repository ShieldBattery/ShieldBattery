//! What the sandbox's controls are told of the game, and what the game makes of what the player
//! asks of them: the overlay speaks in screen points and its own names for things, the sandbox's
//! powers in map pixels and the engine's.

use bw_dat::UnitId;
use egui::{Pos2, Rect, pos2};
use overlay_ui::playback_controls;
use overlay_ui::sandbox::{
    Cheat, SandboxCommand, SandboxView, SpawnRace, StateUnavailable, spawn_units,
};

use super::{BwVars, FASTEST_GAME_SPEED, MapView, production};
use crate::app_messages::GameSetupInfo;
use crate::bw_scr::sandbox::{PanelState, SPEEDS, SandboxAction, cheat_flag};

/// The view of a sandbox game the controls draw, `removing` saying whether they need to know where
/// every unit stands on `screen`.
pub(super) fn build_view(
    bw: &BwVars,
    state: &PanelState,
    setup: Option<&GameSetupInfo>,
    removing: bool,
    screen: Rect,
) -> SandboxView {
    let seconds = |frame: u32| playback_controls::frames_to_seconds(frame, FASTEST_GAME_SPEED);
    let state_unavailable = if setup.is_some_and(GameSetupInfo::runs_eud_triggers) {
        Some(StateUnavailable::EudTriggers)
    } else {
        state
            .state
            .unavailable
            .as_ref()
            .map(|_| StateUnavailable::NotSupported)
    };
    let cheats = cheat_switches(state);
    let units = spawn_units(|unit_id| {
        let id = UnitId(unit_id);
        // SAFETY: The overlay is built in the game's draw, on its main thread.
        let name = bw
            .stat_txt
            .and_then(|stat_txt| unsafe { stat_txt.unit_name(id) })
            .unwrap_or_default();
        (name, Some(production::unit_icon(id, bw)))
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
    SandboxView {
        paused: state.paused,
        speed: SPEEDS
            .iter()
            .position(|&speed| speed == state.speed)
            .unwrap_or(1),
        can_change_speed: state.can_change_speed,
        state_unavailable,
        saved_seconds: state.state.saved.map(|saved| seconds(saved.frame)),
        undo_seconds: state.state.undo.map(|undo| seconds(undo.frame)),
        cheats,
        can_add_resources: true,
        can_spawn: state.can_spawn,
        can_remove: state.can_kill,
        local_race: state.local_race.and_then(|race| match race {
            0 => Some(SpawnRace::Zerg),
            1 => Some(SpawnRace::Terran),
            2 => Some(SpawnRace::Protoss),
            _ => None,
        }),
        units,
        nothing_left: state.nothing_left,
        unit_points,
        scenario: state.scenario.clone(),
    }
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

/// What the sandbox's powers are asked to do for `command`, with the screen the overlay is drawn
/// on being `screen`. `None` for a command that isn't one of theirs.
pub(super) fn action_for(
    command: SandboxCommand,
    bw: &BwVars,
    screen: Rect,
) -> Option<SandboxAction> {
    Some(match command {
        SandboxCommand::SetPaused(paused) => SandboxAction::SetPaused(paused),
        SandboxCommand::StepFrame => SandboxAction::StepFrame,
        SandboxCommand::SetSpeed(index) => SandboxAction::SetSpeed(*SPEEDS.get(index)?),
        SandboxCommand::Save => SandboxAction::SaveState,
        SandboxCommand::Load => SandboxAction::RestoreState,
        SandboxCommand::Reset => SandboxAction::ResetToStart,
        SandboxCommand::Undo => SandboxAction::Undo,
        SandboxCommand::SaveScenario { as_new } => SandboxAction::SaveScenario { as_new },
        SandboxCommand::SetCheat { cheat, on } => match cheat_flag(cheat) {
            Some(bit) => SandboxAction::SetCheatFlag { bit, on },
            None => SandboxAction::SetRevealMap(on),
        },
        SandboxCommand::AddResources(amount) => SandboxAction::AddResources {
            minerals: amount,
            gas: amount,
        },
        SandboxCommand::Spawn {
            unit_id,
            owner,
            count,
            at,
        } => {
            let (x, y) = to_map(bw.map_view, screen, at);
            debug!(
                "Sandbox: a spawn at screen point ({:.0}, {:.0}) of {:.0}x{:.0} is map pixel \
                 ({x}, {y}) of the view {:?}",
                at.x,
                at.y,
                screen.width(),
                screen.height(),
                bw.map_view,
            );
            SandboxAction::SpawnUnits {
                unit_id: UnitId(unit_id),
                owner,
                count: u32::from(count),
                x,
                y,
            }
        }
        SandboxCommand::RemoveIn(rect) => {
            let (left, top) = to_map(bw.map_view, screen, rect.min);
            let (right, bottom) = to_map(bw.map_view, screen, rect.max);
            SandboxAction::KillInArea {
                left,
                top,
                right,
                bottom,
            }
        }
        SandboxCommand::RemoveSelection => SandboxAction::KillSelection,
        SandboxCommand::Leave => return None,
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
            speed: SPEEDS[1],
            can_change_speed: true,
            paused: false,
            nothing_left: false,
            local_race: None,
            scenario: Default::default(),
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
