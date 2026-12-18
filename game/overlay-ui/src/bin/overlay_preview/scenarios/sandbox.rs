//! A sandbox game's controls ([`overlay_ui::sandbox`]): the bar, and while the game is edited the
//! tool rail and the inspector, for each tool and for a selection of another player's units.

use egui::{Color32, Rect};
use overlay_ui::sandbox::{
    Cheat, Mode, OrderView, PlayerView, SandboxView, ScenarioView, SelectionView, SpawnRace,
    StateUnavailable, Tool, spawn_units,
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
}

impl ToolKnob {
    pub fn tool(self) -> (Tool, Option<(u16, u8)>) {
        match self {
            ToolKnob::Select => (Tool::Select, None),
            ToolKnob::Units => (Tool::Units, Some((ZERGLING, 12))),
            ToolKnob::Erase => (Tool::Erase, None),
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
}

impl Preset {
    pub const ALL: [Preset; 6] = [
        Preset::Edit,
        Preset::Units,
        Preset::Selection,
        Preset::Erase,
        Preset::Test,
        Preset::TestNoReturn,
    ];

    pub fn label(self) -> &'static str {
        match self {
            Preset::Edit => "edit",
            Preset::Units => "units",
            Preset::Selection => "selection",
            Preset::Erase => "erase",
            Preset::Test => "test",
            Preset::TestNoReturn => "test-no-return",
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
        }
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
    SandboxView {
        mode: match knobs.testing {
            true => Mode::Test,
            false => Mode::Edit,
        },
        paused: knobs.paused,
        speed: 1,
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
            hit_points: 12 * 35 - 20,
            max_hit_points: 12 * 35,
            order: Some(OrderView::AttackMove { x: 3200, y: 3600 }),
        }),
        map_name: "The Gardens".into(),
        points_per_pixel: screen.width() / 853.0,
        scenario: ScenarioView {
            name: knobs.named.then(|| "The Gardens lings rush".into()),
            ..ScenarioView::default()
        },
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
    ui.horizontal(|ui| {
        ui.label("Tool:");
        for (tool, label) in [
            (ToolKnob::Select, "Select"),
            (ToolKnob::Units, "Units"),
            (ToolKnob::Erase, "Erase"),
        ] {
            changed |= ui
                .selectable_value(&mut sandbox.tool, tool, label)
                .changed();
        }
    });
    changed
}
