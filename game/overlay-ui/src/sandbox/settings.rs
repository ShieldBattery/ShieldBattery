//! The settings: each player's minerals, gas, upgrades and tech, the cheats, and what a scenario
//! made of the game sets for whoever plays it, their vision and their luck.

use egui::{
    Align, Color32, Id, Layout, Rect, Response, Sense, Shape, Stroke, StrokeKind, Ui, Vec2, pos2,
    vec2,
};

use super::inspector::{CHIP_ROW, chip_rows, choice_chip, section};
use super::palette::{SpawnRace, TILE_CODE_SIZE, Tiles, race_buttons};
use super::{
    PlayerView, RESOURCE_STEPS, SandboxCommand, SandboxView, ScenarioDraftView, ScenarioEdit,
    VisionSetting, hint, row, thousands,
};
use crate::colors::{BLUE10, BLUE60, BLUE80};
use crate::kit::text::{self, BodyWeight};
use crate::kit::widgets::ResourceGlyph;
use crate::kit::{theme, widgets};
use crate::observer::{ProductionIcon, paint_unit_tile};
use crate::{tr, tr_plural};

/// How many upgrades the game has.
pub const UPGRADES: usize = 61;

/// Something a player can have researched.
#[derive(Copy, Clone, PartialEq, Eq, Hash, Debug)]
pub enum Research {
    /// An upgrade, by the game's id of it, which can have more than one level.
    Upgrade(u8),
    /// A technology, by the game's id of it.
    Tech(u8),
}

/// What a player has researched.
#[derive(Clone, PartialEq, Debug)]
pub struct ResearchState {
    /// The level of each upgrade, by its id.
    pub levels: [u8; UPGRADES],
    /// The most levels of each the game gives the player.
    pub most: [u8; UPGRADES],
    /// The technologies researched, a bit each by its id.
    pub techs: u64,
}

impl Default for ResearchState {
    fn default() -> ResearchState {
        ResearchState {
            levels: [0; UPGRADES],
            most: [1; UPGRADES],
            techs: 0,
        }
    }
}

impl ResearchState {
    /// The level a player has `research` at, and the most it can be.
    fn level(&self, research: Research) -> (u8, u8) {
        match research {
            Research::Upgrade(id) => {
                let at = |levels: &[u8; UPGRADES]| levels.get(usize::from(id)).copied();
                (
                    at(&self.levels).unwrap_or(0),
                    at(&self.most).unwrap_or(1).max(1),
                )
            }
            Research::Tech(id) => (u8::from(self.techs >> u32::from(id).min(63) & 1 != 0), 1),
        }
    }
}

/// Something of a race's a player can be given, as the host names and draws it.
#[derive(Clone)]
pub struct ResearchView {
    pub research: Research,
    pub name: String,
    pub icon: ProductionIcon,
}

use Research::{Tech, Upgrade};

/// What each race can research: the upgrades of several levels, then what it researches once, in
/// about the order its buildings offer them. The technologies a player has from the start are left
/// out.
const TERRAN_RESEARCH: &[Research] = &[
    Upgrade(7),
    Upgrade(0),
    Upgrade(8),
    Upgrade(1),
    Upgrade(9),
    Upgrade(2),
    Tech(0),
    Upgrade(16),
    Tech(24),
    Tech(30),
    Upgrade(51),
    Tech(3),
    Tech(5),
    Upgrade(17),
    Upgrade(54),
    Tech(9),
    Upgrade(22),
    Tech(2),
    Tech(7),
    Upgrade(19),
    Tech(1),
    Tech(10),
    Upgrade(20),
    Upgrade(21),
    Tech(8),
    Upgrade(23),
];
const ZERG_RESEARCH: &[Research] = &[
    Upgrade(10),
    Upgrade(11),
    Upgrade(3),
    Upgrade(12),
    Upgrade(4),
    Tech(11),
    Upgrade(27),
    Upgrade(28),
    Upgrade(29),
    Upgrade(30),
    Tech(32),
    Upgrade(24),
    Upgrade(25),
    Upgrade(26),
    Tech(13),
    Tech(17),
    Upgrade(31),
    Tech(15),
    Tech(16),
    Upgrade(32),
    Upgrade(53),
    Upgrade(52),
];
const PROTOSS_RESEARCH: &[Research] = &[
    Upgrade(13),
    Upgrade(5),
    Upgrade(15),
    Upgrade(14),
    Upgrade(6),
    Upgrade(33),
    Upgrade(34),
    Tech(19),
    Tech(20),
    Upgrade(40),
    Tech(27),
    Tech(31),
    Upgrade(49),
    Upgrade(35),
    Upgrade(36),
    Upgrade(37),
    Upgrade(38),
    Upgrade(39),
    Upgrade(41),
    Upgrade(42),
    Upgrade(43),
    Tech(25),
    Upgrade(47),
    Tech(21),
    Tech(22),
    Upgrade(44),
];

fn research_of(race: SpawnRace) -> &'static [Research] {
    match race {
        SpawnRace::Terran => TERRAN_RESEARCH,
        SpawnRace::Zerg => ZERG_RESEARCH,
        SpawnRace::Protoss => PROTOSS_RESEARCH,
    }
}

/// Everything `race` can research, `describe` giving each one's name in the game's language and its
/// icon.
pub fn research_views(
    race: SpawnRace,
    mut describe: impl FnMut(Research) -> (String, ProductionIcon),
) -> Vec<ResearchView> {
    research_of(race)
        .iter()
        .map(|&research| {
            let (name, icon) = describe(research);
            ResearchView {
                research,
                name,
                icon,
            }
        })
        .collect()
}

/// What the settings keep of their own.
#[derive(Default)]
pub(super) struct SettingsUi {
    /// The player whose upgrades are listed, and the race they are of.
    pub(super) research: Option<(u8, SpawnRace)>,
}

/// The panel's body: the switches, then what each player has, then with `has_scenario` what the
/// scenario sets.
pub(super) fn settings(
    ui: &mut Ui,
    state: &mut SettingsUi,
    view: &SandboxView,
    has_scenario: bool,
    asked: &mut Vec<SandboxCommand>,
) {
    cheats(ui, view, asked);
    ui.add_space(4.0);
    for player in &view.players {
        player_settings(ui, state, view, player, asked);
        ui.add_space(2.0);
    }
    if let Some(draft) = view.scenario_draft.as_ref().filter(|_| has_scenario) {
        played(ui, draft, asked);
    }
}

fn player_settings(
    ui: &mut Ui,
    state: &mut SettingsUi,
    view: &SandboxView,
    player: &PlayerView,
    asked: &mut Vec<SandboxCommand>,
) {
    row(ui, 20.0, |ui| {
        ui.spacing_mut().item_spacing.x = 8.0;
        let (bar, _) = ui.allocate_exact_size(vec2(3.0, 14.0), Sense::hover());
        ui.painter().rect_filled(bar, 0.0, player.color);
        ui.label(text::body(14.0, BodyWeight::Semibold).job(&player.name));
        if let Some(race) = player.race {
            ui.label(
                text::body(12.5, BodyWeight::Regular)
                    .with_color(theme::TEXT_DIM)
                    .job(&race.label()),
            );
        }
        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
            if player.ai_off {
                let label = tr!("sandbox.aiOff", "AI off");
                widgets::tag(ui, &label, widgets::TagStyle::Neutral);
            } else if player.you {
                let label = tr!("sandbox.you", "You");
                widgets::tag(ui, &label, widgets::TagStyle::Muted);
            }
        });
    });
    let half = (ui.available_width() - 6.0) / 2.0;
    row(ui, CHIP_ROW, |ui| {
        ui.spacing_mut().item_spacing.x = 6.0;
        let size = vec2(half, CHIP_ROW);
        let minerals = tr!("sandbox.minerals", "Minerals");
        let minerals = resource_stepper(
            ui,
            size,
            &minerals,
            ResourceGlyph::Minerals,
            player.race,
            player.minerals,
        );
        let gas = tr!("sandbox.gas", "Gas");
        let gas = resource_stepper(ui, size, &gas, ResourceGlyph::Gas, player.race, player.gas);
        if minerals != 0 || gas != 0 {
            asked.push(SandboxCommand::SetResources {
                player: player.id,
                minerals: step_resource(player.minerals, minerals),
                gas: step_resource(player.gas, gas),
            });
        }
    });
    let race = player.race.unwrap_or(SpawnRace::Terran);
    let open = state.research.filter(|x| x.0 == player.id).map(|x| x.1);
    if upgrades_row(ui, player, open.is_some()).clicked() {
        state.research = match open {
            Some(_) => None,
            None => Some((player.id, race)),
        };
    }
    let Some(race) = open else {
        return;
    };
    if let Some(picked) = race_buttons(ui, "research", race) {
        state.research = Some((player.id, picked));
    }
    research_grid(ui, view, player, asked);
}

/// A stepper of how much of a resource a player has, marked with the resource's icon. Returns the
/// steps taken.
fn resource_stepper(
    ui: &mut Ui,
    size: Vec2,
    name: &str,
    glyph: ResourceGlyph,
    race: Option<SpawnRace>,
    amount: u32,
) -> i32 {
    const GLYPH: f32 = 18.0;
    const GAP: f32 = 5.0;
    let stepper = ui.scope(|ui| widgets::stepper(ui, "", size));
    let rect = stepper.response.rect;
    let galley = text::numeral(17.0).galley(ui, &thousands(amount));
    let left = rect.center().x - (GLYPH + GAP + galley.size().x) * 0.5;
    let y = rect.center().y;
    let icon = Rect::from_center_size(pos2(left + GLYPH * 0.5, y), Vec2::splat(GLYPH));
    let race = race.map(SpawnRace::resource_race);
    widgets::paint_resource_icon(ui.painter(), icon, glyph, race, 1.0);
    let at = pos2(icon.right() + GAP, y - galley.size().y * 0.5);
    text::paint(ui.painter(), at, galley);
    let value = rect.shrink2(vec2(36.0, 0.0));
    let hovered = ui.interact(value, stepper.response.id.with("value"), Sense::hover());
    hint(ui, &hovered, name, None, &[]);
    stepper.inner
}

/// The row that opens a player's upgrades, saying how many they have.
fn upgrades_row(ui: &mut Ui, player: &PlayerView, open: bool) -> Response {
    let (rect, _) = ui.allocate_exact_size(vec2(ui.available_width(), CHIP_ROW), Sense::hover());
    let id = Id::new(("sb_sandbox_upgrades", player.id));
    let response = ui.interact(rect, id, Sense::click());
    let corner_radius = theme::radius(theme::RADIUS_CHIP);
    ui.painter().add(Shape::rect_stroke(
        rect,
        corner_radius,
        Stroke::new(theme::HAIRLINE, theme::CHIP_STROKE),
        StrokeKind::Inside,
    ));
    widgets::state_overlay(ui, &response, rect, corner_radius);
    widgets::focus_ring(ui, &response, rect, corner_radius);
    let spec = text::body(13.0, BodyWeight::Medium).with_color(theme::TEXT_SECONDARY);
    let label = spec.galley(ui, &tr!("sandbox.upgrades", "Upgrades"));
    let y = |height: f32| rect.center().y - height * 0.5;
    let at = pos2(rect.left() + 10.0, y(label.size().y));
    text::paint(ui.painter(), at, label);
    let state = &player.research;
    let count = state.levels.iter().filter(|&&x| x > 0).count() as u64
        + [SpawnRace::Terran, SpawnRace::Zerg, SpawnRace::Protoss]
            .into_iter()
            .flat_map(research_of)
            .filter(|x| matches!(x, Tech(_)) && state.level(**x).0 > 0)
            .count() as u64;
    let value = match count {
        0 => tr!("sandbox.upgradesNone", "None"),
        _ => tr_plural!(
            "sandbox.upgradesCount",
            count,
            one = "{{count}} done",
            other = "{{count}} done"
        ),
    };
    let spec = text::body(13.0, BodyWeight::Regular).with_color(theme::TEXT_DIM);
    let value = spec.galley(ui, &value);
    let at = pos2(rect.right() - 26.0 - value.size().x, y(value.size().y));
    text::paint(ui.painter(), at, value);
    let center = pos2(rect.right() - 14.0, rect.center().y);
    let (dx, dy) = (5.0, 2.5);
    let points = match open {
        true => [vec2(-dx, dy), vec2(0.0, -dy), vec2(dx, dy)],
        false => [vec2(-dx, -dy), vec2(0.0, dy), vec2(dx, -dy)],
    };
    ui.painter().add(Shape::line(
        points.map(|x| center + x).to_vec(),
        Stroke::new(1.4, theme::TEXT_SECONDARY),
    ));
    response
}

/// A race's upgrades and technologies as their icons, lit where the player has them. A press gives
/// one more level, and at the most takes them all away again.
fn research_grid(
    ui: &mut Ui,
    view: &SandboxView,
    player: &PlayerView,
    asked: &mut Vec<SandboxCommand>,
) {
    let tiles = Tiles::across(ui.available_width());
    let (places, height) = tiles.places(view.research.len());
    let (rect, _) = ui.allocate_exact_size(vec2(ui.available_width(), height), Sense::hover());
    for (item, place) in view.research.iter().zip(places) {
        let tile = place.translate(rect.min.to_vec2());
        let (level, most) = player.research.level(item.research);
        let response = ui.interact(
            tile,
            Id::new(("sb_sandbox_research", item.research)),
            Sense::click(),
        );
        research_tile(ui, tile, &response, item, level, most);
        let note = match most {
            0 | 1 => None,
            _ => Some(tr!(
                "sandbox.upgradeLevel",
                "Level {{level}} of {{most}}",
                level = level,
                most = most
            )),
        };
        hint(ui, &response, &item.name, note.as_deref(), &[]);
        if response.clicked() {
            asked.push(SandboxCommand::SetResearch {
                player: player.id,
                research: item.research,
                level: match level >= most {
                    true => 0,
                    false => level + 1,
                },
            });
        }
    }
}

fn research_tile(
    ui: &Ui,
    tile: Rect,
    response: &Response,
    item: &ResearchView,
    level: u8,
    most: u8,
) {
    let corner_radius = theme::radius(theme::RADIUS_CHIP);
    if level > 0 {
        ui.painter()
            .rect_filled(tile, corner_radius, theme::alpha(BLUE60, 0.4));
    }
    let alpha = match level > 0 || response.hovered() {
        true => 1.0,
        false => 0.45,
    };
    paint_unit_tile(
        ui,
        tile,
        &item.icon,
        Color32::WHITE,
        response.hovered(),
        alpha,
        TILE_CODE_SIZE,
    );
    if level == 0 {
        return;
    }
    ui.painter().add(Shape::rect_stroke(
        tile,
        corner_radius,
        Stroke::new(1.5, BLUE80),
        StrokeKind::Inside,
    ));
    if most > 1 {
        let spec = text::numeral(13.0).with_color(BLUE10);
        let galley = spec.galley(ui, &level.to_string());
        let badge = Rect::from_min_size(tile.right_top() - vec2(15.0, 0.0), vec2(15.0, 15.0));
        ui.painter().rect_filled(badge, corner_radius, BLUE80);
        text::paint(ui.painter(), badge.center() - galley.size() * 0.5, galley);
    }
}

fn cheats(ui: &mut Ui, view: &SandboxView, asked: &mut Vec<SandboxCommand>) {
    let cheats = &view.cheats;
    chip_rows(ui, cheats.len(), 2, |ui, index, width| {
        let (cheat, on) = cheats[index];
        let id = Id::new(("sb_sandbox_cheat", cheat as u8));
        let response = choice_chip(ui, id, &cheat.label(), None, on, width);
        if let Some(description) = cheat.description() {
            hint(ui, &response, &cheat.label(), Some(&description), &[]);
        }
        if response.clicked() {
            asked.push(SandboxCommand::SetCheat { cheat, on: !on });
        }
    });
}

/// What the scenario sets for whoever plays it: what they see of the map, and whether chance falls
/// the same way each time.
fn played(ui: &mut Ui, draft: &ScenarioDraftView, asked: &mut Vec<SandboxCommand>) {
    section(ui, &tr!("sandbox.whenPlayed", "When someone tries it"));
    let visions = [
        (
            VisionSetting::Fog,
            tr!("sandbox.scenarioVisionFog", "Normal fog"),
        ),
        (
            VisionSetting::Revealed,
            tr!("sandbox.scenarioVisionRevealed", "Map revealed"),
        ),
    ];
    chip_rows(ui, visions.len(), 2, |ui, index, width| {
        let (vision, label) = &visions[index];
        let taken = draft.vision == *vision;
        let id = Id::new(("sb_scenario_vision", index));
        let response = choice_chip(ui, id, label, None, taken, width);
        if response.clicked() && !taken {
            let edit = ScenarioEdit::SetVision(*vision);
            asked.push(SandboxCommand::EditScenario(edit));
        }
    });
    let luck = [
        (false, tr!("sandbox.luckSame", "Same luck each try")),
        (true, tr!("sandbox.luckVaries", "New luck each try")),
    ];
    chip_rows(ui, luck.len(), 2, |ui, index, width| {
        let (varies, label) = &luck[index];
        let taken = draft.vary_luck == *varies;
        let id = Id::new(("sb_scenario_vary_luck", index));
        let response = choice_chip(ui, id, label, None, taken, width);
        hint(
            ui,
            &response,
            label,
            Some(&tr!(
                "sandbox.luckNote",
                "Luck decides things like shots that miss uphill."
            )),
            &[],
        );
        if response.clicked() && !taken {
            let edit = ScenarioEdit::SetVaryLuck(*varies);
            asked.push(SandboxCommand::EditScenario(edit));
        }
    });
}

/// The amount a step of `delta` from `amount` reaches on [`RESOURCE_STEPS`].
pub(super) fn step_resource(amount: u32, delta: i32) -> u32 {
    match delta.signum() {
        1 => RESOURCE_STEPS
            .iter()
            .copied()
            .find(|&x| x > amount)
            .unwrap_or(amount),
        -1 => RESOURCE_STEPS
            .iter()
            .rev()
            .copied()
            .find(|&x| x < amount)
            .unwrap_or(0),
        _ => amount,
    }
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn resources_step_along_the_ladder_from_any_amount() {
        assert_eq!(step_resource(50, 1), 100);
        assert_eq!(step_resource(50, -1), 0);
        assert_eq!(step_resource(0, -1), 0);
        assert_eq!(step_resource(737, 1), 1_000);
        assert_eq!(step_resource(737, -1), 500);
        assert_eq!(step_resource(50_000, 1), 50_000);
        assert_eq!(step_resource(80_000, -1), 50_000);
    }

    #[test]
    fn a_players_research_reads_as_levels() {
        let mut state = ResearchState::default();
        state.levels[7] = 2;
        state.most[7] = 3;
        state.techs = 1 << 5;
        assert_eq!(state.level(Upgrade(7)), (2, 3));
        assert_eq!(state.level(Upgrade(0)), (0, 1));
        assert_eq!(state.level(Tech(5)), (1, 1));
        assert_eq!(state.level(Tech(3)), (0, 1));
    }

    #[test]
    fn nothing_is_listed_under_two_races() {
        let all: Vec<Research> = SpawnRace::ALL
            .into_iter()
            .flat_map(research_of)
            .copied()
            .collect();
        let mut seen = std::collections::HashSet::new();
        assert!(all.iter().all(|x| seen.insert(*x)));
    }
}
