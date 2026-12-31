//! What the sandbox's controls are told of the game, and what the game makes of what the player
//! asks of them: the overlay speaks in screen points and its own names for things, the sandbox's
//! powers in map pixels and the engine's.

use bw_dat::{TechId, Unit, UnitId, UpgradeId};
use egui::{Pos2, Rect};
use overlay_ui::sandbox::{
    BaseIncomeView, Cheat, MapUnitView, MapWindow, MinedFieldView, MiningView, Mode,
    NEUTRAL_PLAYER, PlayerView, Research, ResearchState, SandboxCommand, SandboxView,
    SelectedUpgradeView, SelectionView, SpawnRace, StateUnavailable, all_research, research_views,
    spawn_units,
};

use super::{BwVars, MapView, production, stats};
use crate::app_messages::GameSetupInfo;
use crate::bw_scr::game_stats::TimelineSubject;
use crate::bw_scr::sandbox::{
    self, MapArea, Mined, PanelState, PerMinute, SPEEDS, SandboxAction, SelectGesture, cheat_flag,
    note_gesture,
};

/// What the controls need only while they show it.
pub(super) struct Shown {
    /// The race whose upgrades they list, if they list any.
    pub research: Option<SpawnRace>,
    /// Whether the remover is in hand, which marks the units on the map.
    pub units_on_map: bool,
}

/// The view of a sandbox game the controls draw on `screen`.
pub(super) fn build_view(
    bw: &BwVars,
    state: &PanelState,
    setup: Option<&GameSetupInfo>,
    shown: Shown,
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
    let research = shown.research.map_or_else(Vec::new, |race| {
        research_views(race, |research| {
            let subject = match research {
                Research::Upgrade(id) => TimelineSubject::Upgrade(UpgradeId(u16::from(id))),
                Research::Tech(id) => TimelineSubject::Tech(TechId(u16::from(id))),
            };
            (
                production::timeline_name(subject, bw).unwrap_or_default(),
                production::timeline_icon(subject, bw),
            )
        })
    });
    SandboxView {
        mode: match state.mode {
            sandbox::Mode::Setup => Mode::Setup,
            sandbox::Mode::Run => Mode::Run,
        },
        clock: state.clock,
        setup_clock: state.setup_clock,
        edited: state.edited,
        map_changed: state.map_changed,
        map_save: state.map_save,
        in_front: state.in_front,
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
        can_give: state.can_give,
        players: state
            .players
            .iter()
            .map(|player| PlayerView {
                id: player.id,
                name: stats::player_name(bw, player.id),
                color: stats::player_color(bw, player.id),
                race: player.race,
                you: player.you,
                minerals: player.minerals,
                gas: player.gas,
                research: research_state(bw, player.id),
            })
            .collect(),
        units,
        selection: selection(bw, state.can_upgrade_units),
        units_on_map: match shown.units_on_map {
            true => units_on_map(bw, state.visions),
            false => Vec::new(),
        },
        // SAFETY: The overlay is built in the game's draw, on its main thread.
        mining: unsafe { sandbox::mined() }.map(|mined| mining_view(mined, state.visions)),
        map_window: map_window(bw.map_view, screen),
        map_size: bw.map_size,
        building_rules: state.has_building_rules.then_some(sandbox::blocked_tiles),
        research,
    }
}

/// What `player` has researched, and how far each upgrade can go.
fn research_state(bw: &BwVars, player: u8) -> ResearchState {
    let mut state = ResearchState::default();
    if player >= 8 {
        return state;
    }
    for (id, (level, most)) in state.levels.iter_mut().zip(&mut state.most).enumerate() {
        let upgrade = UpgradeId(id as u16);
        *level = bw.game.upgrade_level(player, upgrade);
        *most = bw.game.upgrade_max_level(player, upgrade);
    }
    for id in 0..TECHS {
        if bw.game.tech_researched(player, TechId(id)) {
            state.techs |= 1 << id;
        }
    }
    state
}

/// How many technologies the game has.
const TECHS: u16 = 44;

/// What the game calls a unit, in the game's language.
fn unit_name(bw: &BwVars, id: UnitId) -> String {
    // SAFETY: The overlay is built in the game's draw, on its main thread.
    bw.stat_txt
        .and_then(|stat_txt| unsafe { stat_txt.unit_name(id) })
        .unwrap_or_default()
}

/// The units the local player has selected, as the controls that change them show them, with their
/// upgrades where they can have some of their own.
fn selection(bw: &BwVars, can_upgrade: bool) -> Option<SelectionView> {
    let units: Vec<Unit> = bw.client_selection.iter().flatten().copied().collect();
    let first = *units.first()?;
    let is_resource = is_map_resource(first);
    // Hit points are kept in 256ths; the game shows a unit with any fraction left as one more.
    let hit_points = units
        .iter()
        .map(|unit| (unit.hitpoints().max(0) as u32).div_ceil(256))
        .sum();
    // A mineral field or geyser has hit points in name only.
    let max_hit_points = match is_resource {
        true => 0,
        false => units
            .iter()
            .map(|unit| (unit.id().hitpoints().max(0) as u32) / 256)
            .sum(),
    };
    let mut kinds: Vec<(u16, u8)> = Vec::new();
    for unit in &units {
        let kind = kind_to_make(unit.id());
        match kinds.iter_mut().find(|x| x.0 == kind.0) {
            Some((_, count)) => *count += 1,
            None => kinds.push((kind.0, 1)),
        }
    }
    let shields = units
        .iter()
        .filter(|unit| unit.id().has_shields())
        .map(|unit| {
            let shown = |shields: i32| shields.max(0) as u32 / 256;
            (shown(unit.shields()), shown(unit.id().shields()))
        })
        .reduce(|(shields, most), (x, y)| (shields + x, most + y));
    let energy = units
        .iter()
        .filter_map(|&unit| sandbox::energy(bw.game, unit))
        .reduce(|(energy, most), (x, y)| (energy + x, most + y))
        .map(|(energy, most)| (energy / 256, most / 256));
    Some(SelectionView {
        count: units.len(),
        kinds,
        owner: first.player(),
        hit_points,
        max_hit_points,
        shields,
        energy,
        upgrades: match can_upgrade && !is_resource {
            true => unit_upgrades(bw, &units),
            false => Vec::new(),
        },
        resources: is_resource.then(|| u32::from(first.resource_amount())),
    })
}

/// The upgrades that do something for any of `units` and that a unit can have of its own.
fn unit_upgrades(bw: &BwVars, units: &[Unit]) -> Vec<SelectedUpgradeView> {
    all_research()
        .filter_map(|research| match research {
            Research::Upgrade(id) => Some(id),
            Research::Tech(_) => None,
        })
        .filter_map(|id| {
            let upgrade = UpgradeId(u16::from(id));
            let level = units
                .iter()
                .filter(|&&unit| sandbox::can_have_upgrade(unit, upgrade))
                .map(|&unit| sandbox::unit_upgrade_level(bw.game, unit, upgrade))
                .min()?;
            let subject = TimelineSubject::Upgrade(upgrade);
            Some(SelectedUpgradeView {
                upgrade: id,
                name: production::timeline_name(subject, bw).unwrap_or_default(),
                icon: production::timeline_icon(subject, bw),
                level,
                most: sandbox::most_levels(upgrade),
            })
        })
        .collect()
}

/// Whether `unit` is a mineral field or a geyser nobody has built on.
fn is_map_resource(unit: Unit) -> bool {
    unit.id().is_resource_container() && unit.player() == NEUTRAL_PLAYER
}

/// The kind of unit to make for a copy of one of kind `id`: a Siege Tank is made in tank mode.
fn kind_to_make(id: UnitId) -> UnitId {
    match id {
        bw_dat::unit::SIEGE_TANK_SIEGE => bw_dat::unit::SIEGE_TANK_TANK,
        id => id,
    }
}

/// The units on the map the person can see and the remover can take off it, `visions` being the
/// players they see as.
fn units_on_map(bw: &BwVars, visions: u8) -> Vec<MapUnitView> {
    let Some(units) = &bw.units else {
        return Vec::new();
    };
    bw.active_units
        .filter(|&unit| is_removable(unit) && !sandbox::is_dying_or_erased(unit))
        .filter(|&unit| is_seen(unit, visions))
        .map(|unit| MapUnitView {
            id: units.to_unique_id(unit),
            area: unit_area(unit),
            is_resource: is_map_resource(unit),
        })
        .collect()
}

/// Whether one of the players of `visions` sees `unit`, which is on the map.
fn is_seen(unit: Unit, visions: u8) -> bool {
    // SAFETY: The overlay is built in the game's draw, on its main thread, where every unit's sprite
    // is the game's own.
    let seen = |sprite: bw_dat::Sprite| unsafe { (**sprite).visibility_mask & visions != 0 };
    !unit.is_hidden() && unit.sprite().is_some_and(seen)
}

/// What the workers bring in from and to what the person can see, `visions` being the players they
/// see as.
fn mining_view(mined: Mined, visions: u8) -> MiningView {
    let whole = |per_minute: f32| per_minute.round() as u32;
    let seen = |&(unit, _): &(Unit, PerMinute)| is_seen(unit, visions);
    MiningView {
        fields: mined
            .fields
            .into_iter()
            .filter(seen)
            .filter_map(|(unit, rate)| {
                Some(MinedFieldView {
                    area: unit_area(unit),
                    is_gas: rate.gas.is_some(),
                    per_minute: whole(rate.gas.or(rate.minerals)?),
                })
            })
            .collect(),
        bases: mined
            .bases
            .into_iter()
            .filter(seen)
            .map(|(unit, rate)| BaseIncomeView {
                area: unit_area(unit),
                minerals: rate.minerals.map(whole),
                gas: rate.gas.map(whole),
            })
            .collect(),
    }
}

/// Whether `unit` is something of its own to a player, rather than a part of another unit or a
/// mark the map or a spell leaves.
fn is_removable(unit: Unit) -> bool {
    const SCANNER_SWEEP: u16 = 33;
    const MAP_REVEALER: u16 = 101;
    const START_LOCATION: u16 = 214;
    !unit.id().is_subunit() && !matches!(unit.id().0, SCANNER_SWEEP | MAP_REVEALER | START_LOCATION)
}

/// The left, top, right and bottom map pixels of the box a unit stands in: the tiles a building
/// takes up, and the body of anything else.
fn unit_area(unit: Unit) -> [i32; 4] {
    let position = unit.position();
    let (x, y) = (i32::from(position.x), i32::from(position.y));
    if unit.id().is_building() {
        let placement = unit.id().placement();
        let (width, height) = (i32::from(placement.width), i32::from(placement.height));
        let (left, top) = (x - width / 2, y - height / 2);
        return [left, top, left + width, top + height];
    }
    let body = unit.id().dimensions();
    [
        x - i32::from(body.left),
        y - i32::from(body.top),
        x + i32::from(body.right) + 1,
        y + i32::from(body.bottom) + 1,
    ]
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

/// Where `view` of the map is on `screen`. The game's view is as wide as the screen and drawn at
/// one scale both ways; it is only as tall as the part of the screen above the console, so its
/// height says nothing of the scale.
fn map_window(view: MapView, screen: Rect) -> MapWindow {
    MapWindow {
        origin: (view.left as i32, view.top as i32),
        points_per_pixel: screen.width() / view.width.max(1) as f32,
    }
}

/// How far a press has to move before its release to have drawn a box, in the overlay's points.
const BOX_MIN: f32 = 4.0;

/// The part of the map `rect` of `screen` shows.
fn map_area(view: MapView, screen: Rect, rect: Rect) -> MapArea {
    let window = map_window(view, screen);
    let (left, top) = window.to_map(screen, rect.min);
    let (right, bottom) = window.to_map(screen, rect.max);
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

/// What the sandbox's powers are asked to do for `command`. `None` for a command that isn't one of
/// theirs.
pub(super) fn action_for(command: SandboxCommand) -> Option<SandboxAction> {
    Some(match command {
        SandboxCommand::BackToSetup => SandboxAction::BackToSetup,
        SandboxCommand::Restart => SandboxAction::Restart,
        SandboxCommand::StartFromHere => SandboxAction::StartFromHere,
        SandboxCommand::SetPaused(paused) => SandboxAction::SetPaused(paused),
        SandboxCommand::StepFrame => SandboxAction::StepFrame,
        SandboxCommand::ReloadMap => SandboxAction::Reload,
        SandboxCommand::ShowMining(on) => SandboxAction::ShowMining(on),
        SandboxCommand::SetSpeed(index) => SandboxAction::SetSpeed(*SPEEDS.get(index)?),
        SandboxCommand::SetCheat { cheat, on } => match cheat_flag(cheat) {
            Some(bit) => SandboxAction::SetCheatFlag { bit, on },
            None => SandboxAction::SetRevealMap(on),
        },
        SandboxCommand::AddResources { player, amount } => {
            SandboxAction::AddResources { player, amount }
        }
        SandboxCommand::ResetResources { player } => SandboxAction::ResetResources { player },
        SandboxCommand::SetResearch {
            player,
            research,
            level,
        } => SandboxAction::SetResearch {
            player,
            research,
            level,
        },
        SandboxCommand::MaxOutResearch { player } => SandboxAction::MaxOutResearch { player },
        SandboxCommand::ResetResearch { player } => SandboxAction::ResetResearch { player },
        SandboxCommand::Spawn {
            unit_id,
            owner,
            count,
            at: (x, y),
            anywhere,
        } => SandboxAction::SpawnUnits {
            unit_id: UnitId(unit_id),
            owner,
            count: u32::from(count),
            x,
            y,
            anywhere,
        },
        SandboxCommand::Remove(unit) => SandboxAction::Erase { unit },
        SandboxCommand::RemoveSelection => SandboxAction::EraseSelection,
        SandboxCommand::SetSelectionHealth(percent) => {
            SandboxAction::SetSelectionHealth { percent }
        }
        SandboxCommand::SetSelectionShields(percent) => {
            SandboxAction::SetSelectionShields { percent }
        }
        SandboxCommand::SetSelectionEnergy(percent) => {
            SandboxAction::SetSelectionEnergy { percent }
        }
        SandboxCommand::SetSelectionUpgrade { upgrade, level } => {
            SandboxAction::SetSelectionUpgrade {
                upgrade: UpgradeId(u16::from(upgrade)),
                level,
            }
        }
        SandboxCommand::SetSelectionResources(amount) => {
            SandboxAction::SetSelectionResources { amount }
        }
        SandboxCommand::GiveSelection { to } => SandboxAction::GiveSelection { to },
        SandboxCommand::Leave => return None,
    })
}

#[cfg(test)]
mod tests {
    use egui::{pos2, vec2};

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
            has_building_rules: true,
            can_kill: true,
            can_give: true,
            can_upgrade_units: true,
            state: StatePanel::default(),
            map_revealed: conditions.cheats.reveal_map,
            speed: SPEEDS[2],
            can_change_speed: true,
            paused: true,
            mode: sandbox::Mode::Setup,
            clock: 0,
            setup_clock: 0,
            edited: false,
            map_changed: false,
            map_save: None,
            in_front: true,
            players: Vec::new(),
            visions: 1,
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
    fn a_screen_point_is_the_map_pixel_drawn_there() {
        // A 1080p screen shows 853 map pixels across, and 383 down to the console's top.
        let view = MapView {
            left: 3136,
            top: 96,
            width: 853,
            height: 383,
        };
        let screen = Rect::from_min_size(pos2(0.0, 0.0), vec2(1920.0, 1080.0));
        let window = map_window(view, screen);
        assert_eq!(window.to_map(screen, pos2(0.0, 0.0)), (3136, 96));
        assert_eq!(window.to_map(screen, pos2(650.0, 480.0)), (3425, 309));
    }
}
