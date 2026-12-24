//! A sandbox game's controls ([`overlay_ui::sandbox`]): the bar, the unit palette and the panel, on
//! the setup and after it, for everything the panel shows.

use egui::{Color32, Rect};
use overlay_ui::observer::ProductionIcon;
use overlay_ui::sandbox::{
    BlockedTiles, Cheat, MapWindow, Mode, OrderView, PlayerView, Research, ResearchState,
    SandboxUi, SandboxView, SelectionView, SpawnRace, StateUnavailable, research_views,
    spawn_units,
};
use serde::{Deserialize, Serialize};

/// The sandbox controls' knobs.
#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Knobs {
    /// Whether the game has run on from its setup.
    pub run: bool,
    /// Whether something was changed since.
    pub edited: bool,
    pub paused: bool,
    pub open: OpenKnob,
    /// Whether another player's units are selected.
    pub selection: bool,
    /// Whether the map runs EUD triggers, so it can't go back to its setup.
    pub eud: bool,
}

impl Default for Knobs {
    fn default() -> Knobs {
        Knobs {
            run: true,
            edited: false,
            paused: false,
            open: OpenKnob::Nothing,
            selection: false,
            eud: false,
        }
    }
}

/// What the controls have open or in hand, as the preview persists it.
#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum OpenKnob {
    Nothing,
    /// The bar's menu.
    More,
    /// The unit palette.
    Palette,
    /// Twelve Zerglings in hand to place.
    Unit,
    /// Two Barracks in hand to place.
    Building,
    Cheats,
    /// The cheats with the person's upgrades listed.
    Upgrades,
}

impl OpenKnob {
    /// Whether the unit palette is out with it.
    fn has_palette(self) -> bool {
        matches!(
            self,
            OpenKnob::Palette | OpenKnob::Unit | OpenKnob::Building
        )
    }

    /// Opens it in a sandbox game's controls, closing whatever else was open.
    pub fn apply(self, sandbox: &mut SandboxUi) {
        sandbox.show_cheats(self == OpenKnob::Cheats);
        sandbox.set_palette_out(self.has_palette());
        sandbox.take_in_hand(match self {
            OpenKnob::Unit => Some((ZERGLING, 12)),
            OpenKnob::Building => Some((BARRACKS, 2)),
            _ => None,
        });
        match self {
            OpenKnob::More => sandbox.open_more(),
            OpenKnob::Upgrades => sandbox.show_research(0, SpawnRace::Terran),
            _ => (),
        }
    }
}

const ZERGLING: u16 = 37;
const BARRACKS: u16 = 111;

/// Rules that keep buildings off the tiles right of the 13th.
fn uneven_ground(_: u16, _: u8, at: (i32, i32)) -> BlockedTiles {
    let mut blocked = BlockedTiles::default();
    let (left, columns) = (at.0 / 32 - 2, 4);
    for column in (0..columns).filter(|&x| left + x > 12) {
        for row in 0..3 {
            blocked.block(column as usize, row);
        }
    }
    blocked
}

/// A one-click state of the sandbox controls.
#[derive(Clone, Copy)]
pub enum Preset {
    /// Running, nothing but the bar up.
    Running,
    /// The bar's menu open.
    More,
    /// Placing Zerglings, the pointer over the map.
    Units,
    /// Placing Barracks where one of them can't go.
    Buildings,
    /// The unit palette out, a computer's Zerglings selected.
    Selection,
    Cheats,
    /// The cheats with the person's upgrades listed.
    Upgrades,
    /// Standing on the setup, as after it is made the restart point.
    Setup,
    /// Paused after the setup with something changed since.
    PausedEdited,
    /// Paused on a map that can't go back to its setup.
    NoReturn,
}

impl Preset {
    pub const ALL: [Preset; 10] = [
        Preset::Running,
        Preset::More,
        Preset::Units,
        Preset::Buildings,
        Preset::Selection,
        Preset::Cheats,
        Preset::Upgrades,
        Preset::Setup,
        Preset::PausedEdited,
        Preset::NoReturn,
    ];

    pub fn label(self) -> &'static str {
        match self {
            Preset::Running => "running",
            Preset::More => "more",
            Preset::Units => "units",
            Preset::Buildings => "buildings",
            Preset::Selection => "selection",
            Preset::Cheats => "cheats",
            Preset::Upgrades => "upgrades",
            Preset::Setup => "setup",
            Preset::PausedEdited => "paused-edited",
            Preset::NoReturn => "no-return",
        }
    }

    pub fn apply(self, knobs: &mut crate::knobs::Knobs) {
        let sandbox = &mut knobs.sandbox;
        *sandbox = Knobs::default();
        knobs.host.pointer = None;
        knobs.host.pointer_on = None;
        match self {
            Preset::Running => (),
            Preset::More => sandbox.open = OpenKnob::More,
            Preset::Units => {
                sandbox.open = OpenKnob::Unit;
                knobs.host.pointer = Some((760.0, 330.0));
            }
            Preset::Buildings => {
                sandbox.open = OpenKnob::Building;
                knobs.host.pointer = Some((760.0, 330.0));
            }
            Preset::Selection => {
                sandbox.open = OpenKnob::Palette;
                sandbox.selection = true;
            }
            Preset::Cheats => sandbox.open = OpenKnob::Cheats,
            Preset::Upgrades => sandbox.open = OpenKnob::Upgrades,
            Preset::Setup => {
                sandbox.run = false;
                sandbox.paused = true;
            }
            Preset::PausedEdited => {
                sandbox.paused = true;
                sandbox.edited = true;
            }
            Preset::NoReturn => {
                sandbox.paused = true;
                sandbox.eud = true;
            }
        }
    }
}

/// The view the knobs describe, as the game would build it for a game on The Gardens.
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
        research: {
            let mut research = ResearchState::default();
            if you {
                research.levels[7] = 2;
                research.levels[16] = 1;
                research.techs = 1;
            }
            for id in [0, 1, 2, 7, 8, 9] {
                research.most[id] = 3;
            }
            research
        },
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
    SandboxView {
        mode: match knobs.run {
            true => Mode::Run,
            false => Mode::Setup,
        },
        clock: if knobs.run { 3254 } else { 0 },
        edited: knobs.edited,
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
        units,
        research: match knobs.open {
            OpenKnob::Upgrades => research_views(SpawnRace::Terran, |research| {
                let (name, index) = match research {
                    Research::Upgrade(id) => (format!("Upgrade {id}"), id),
                    Research::Tech(id) => (format!("Technology {id}"), id),
                };
                let icon = ProductionIcon {
                    texture: None,
                    index: u16::from(index),
                    size: None,
                    margin: 0.0,
                    wireframe: None,
                };
                (name, icon)
            }),
            _ => Vec::new(),
        },
        selection: knobs.selection.then(|| SelectionView {
            count: 12,
            name: Some("Zergling".into()),
            icon: None,
            owner: 1,
            hit_points: 12 * 35 - 20,
            max_hit_points: 12 * 35,
            order: Some(OrderView::AttackMove { x: 3200, y: 3600 }),
        }),
        map_name: "The Gardens".into(),
        map_window: MapWindow {
            origin: (0, 0),
            points_per_pixel: screen.width() / 853.0,
        },
        building_rules: Some(uneven_ground),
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
    changed |= ui.checkbox(&mut sandbox.run, "run on").changed();
    changed |= ui.checkbox(&mut sandbox.edited, "changed since").changed();
    changed |= ui.checkbox(&mut sandbox.paused, "paused").changed();
    changed |= ui.checkbox(&mut sandbox.selection, "selection").changed();
    changed |= ui.checkbox(&mut sandbox.eud, "EUD map").changed();
    ui.horizontal_wrapped(|ui| {
        ui.label("Open:");
        for (open, label) in [
            (OpenKnob::Nothing, "nothing"),
            (OpenKnob::More, "more"),
            (OpenKnob::Palette, "palette"),
            (OpenKnob::Unit, "unit in hand"),
            (OpenKnob::Building, "building in hand"),
            (OpenKnob::Cheats, "cheats"),
            (OpenKnob::Upgrades, "upgrades"),
        ] {
            changed |= ui
                .selectable_value(&mut sandbox.open, open, label)
                .changed();
        }
    });
    changed
}
