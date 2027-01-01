//! What a player can have researched: each race's upgrades and technologies, how far a player has
//! got with them, and the grid of icons that gives them more.

use egui::{Color32, Id, Rect, Response, Sense, Shape, Stroke, StrokeKind, Ui, vec2};

use super::palette::{SpawnRace, TILE_CODE_SIZE, Tiles};
use super::{PlayerView, SandboxCommand, SandboxView, hint};
use crate::colors::{BLUE10, BLUE60, BLUE80};
use crate::kit::text;
use crate::kit::theme;
use crate::observer::{ProductionIcon, paint_unit_tile};
use crate::tr;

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

/// An upgrade units can have of their own, as the host names and draws it, and how far those
/// selected have got with it.
#[derive(Clone, PartialEq, Debug)]
pub struct SelectedUpgradeView {
    /// The game's id of it.
    pub upgrade: u8,
    pub name: String,
    pub icon: ProductionIcon,
    /// The lowest level any of the units it does something for has it at.
    pub level: u8,
    /// The most levels it has.
    pub most: u8,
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

/// Everything any race can research.
pub fn all_research() -> impl Iterator<Item = Research> {
    SpawnRace::ALL.into_iter().flat_map(research_of).copied()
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

/// A race's upgrades and technologies as their icons, lit where the player has them. A press gives
/// one more level, and at the most takes them all away again.
pub(super) fn research_grid(
    ui: &mut Ui,
    view: &SandboxView,
    player: &PlayerView,
    tiles: Tiles,
    asked: &mut Vec<SandboxCommand>,
) {
    let (places, height) = tiles.places(view.research.len());
    let (rect, _) = ui.allocate_exact_size(vec2(ui.available_width(), height), Sense::hover());
    for (item, place) in view.research.iter().zip(places) {
        let tile = place.translate(rect.min.to_vec2());
        let id = Id::new(("sb_sandbox_research", item.research));
        let level = player.research.level(item.research);
        if let Some(level) = research_tile(ui, id, tile, &item.name, &item.icon, level) {
            asked.push(SandboxCommand::SetResearch {
                player: player.id,
                research: item.research,
                level,
            });
        }
    }
}

/// The id the tile of `upgrade` answers to among the upgrades of the units selected.
pub(super) fn unit_upgrade_id(upgrade: u8) -> Id {
    Id::new(("sb_sandbox_unit_upgrade", upgrade))
}

/// The upgrades of the units selected as their icons, which work as a player's do (see
/// [`research_grid`]).
pub(super) fn unit_upgrade_grid(
    ui: &mut Ui,
    upgrades: &[SelectedUpgradeView],
    tiles: Tiles,
    asked: &mut Vec<SandboxCommand>,
) {
    let (places, height) = tiles.places(upgrades.len());
    let (rect, _) = ui.allocate_exact_size(vec2(ui.available_width(), height), Sense::hover());
    for (item, place) in upgrades.iter().zip(places) {
        let tile = place.translate(rect.min.to_vec2());
        let id = unit_upgrade_id(item.upgrade);
        let level = (item.level, item.most);
        if let Some(level) = research_tile(ui, id, tile, &item.name, &item.icon, level) {
            asked.push(SandboxCommand::SetSelectionUpgrade {
                upgrade: item.upgrade,
                level,
            });
        }
    }
}

/// Draws `icon` on `tile`, lit at any `level` out of `most` but none. Returns the level a press asks
/// for: one more, and none from the most.
fn research_tile(
    ui: &Ui,
    id: Id,
    tile: Rect,
    name: &str,
    icon: &ProductionIcon,
    (level, most): (u8, u8),
) -> Option<u8> {
    let response = ui.interact(tile, id, Sense::click());
    paint_research(ui, tile, &response, icon, level, most);
    let note = match most {
        0 | 1 => None,
        _ => Some(tr!(
            "sandbox.upgradeLevel",
            "Level {{level}} of {{most}}",
            level = level,
            most = most
        )),
    };
    hint(ui, &response, name, note.as_deref(), &[]);
    response.clicked().then_some(match level >= most {
        true => 0,
        false => level + 1,
    })
}

fn paint_research(
    ui: &Ui,
    tile: Rect,
    response: &Response,
    icon: &ProductionIcon,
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
        icon,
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

#[cfg(test)]
mod test {
    use super::*;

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
        let mut seen = std::collections::HashSet::new();
        assert!(all_research().all(|x| seen.insert(x)));
    }
}
