//! The Sandbox panel: controls for a sandbox game's powers. Every control only queues an action
//! (see [`crate::bw_scr::sandbox`]); what the game makes of it shows on a later frame.

use egui::{Align2, Button, Checkbox, Rect, RichText, vec2};

use super::BwVars;
use crate::bw_scr::sandbox::{
    self, CHEAT_FLAGS, PanelState, RESOURCE_GRANT, SPAWN_COUNTS, SPAWNABLE_UNITS, SandboxAction,
};

/// Where the panel's top-left corner is, in overlay points: under the top-left corner the game draws
/// its fps, turn rate and latency readout in.
const PANEL_OFFSET: (f32, f32) = (8.0, 72.0);

/// What the panel keeps between frames: the spawn choices, and the layout last logged.
pub struct SandboxPanel {
    /// Index into [`SPAWNABLE_UNITS`].
    unit: usize,
    /// The player spawned units are given to, or `None` for the local player.
    owner: Option<u8>,
    count: u32,
    logged_layout: String,
}

impl SandboxPanel {
    pub fn new() -> SandboxPanel {
        SandboxPanel {
            unit: 0,
            owner: None,
            count: SPAWN_COUNTS[0],
            logged_layout: String::new(),
        }
    }

    /// Draws the panel, returning what it covers so that it takes the clicks made on it.
    ///
    /// Logs where each control is whenever that changes, in overlay points, with the window and
    /// overlay sizes the points are converted with, so that clicks can be posted to it.
    pub fn show(
        &mut self,
        ctx: &egui::Context,
        bw: &BwVars,
        state: &PanelState,
        window_size: (u32, u32),
        screen_size: (u32, u32),
    ) -> Option<egui::InnerResponse<Option<()>>> {
        let mut layout: Vec<(String, Rect)> = Vec::new();
        let response = egui::Window::new("Sandbox")
            .anchor(Align2::LEFT_TOP, vec2(PANEL_OFFSET.0, PANEL_OFFSET.1))
            .default_open(true)
            .resizable(false)
            .show(ctx, |ui| {
                self.contents(ui, bw, state, &mut layout);
            });
        if let Some(response) = &response {
            layout.insert(0, ("window".into(), response.response.rect));
        }
        let text: String = layout
            .iter()
            .map(|(name, rect)| {
                format!(
                    " {name}=({:.0},{:.0})-({:.0},{:.0})",
                    rect.min.x, rect.min.y, rect.max.x, rect.max.y,
                )
            })
            .collect();
        if text != self.logged_layout {
            debug!(
                "Sandbox panel layout, in overlay points for a {}x{} overlay on a {}x{} \
                 window:{text}",
                screen_size.0, screen_size.1, window_size.0, window_size.1,
            );
            self.logged_layout = text;
        }
        response
    }

    fn contents(
        &mut self,
        ui: &mut egui::Ui,
        bw: &BwVars,
        state: &PanelState,
        layout: &mut Vec<(String, Rect)>,
    ) {
        ui.label(RichText::new("Cheat flags").strong());
        match state.cheat_flags {
            Some(raw) => {
                ui.label(format!(
                    "Wanted {:#010x}, raw {raw:#010x}",
                    state.wanted_cheat_flags
                ));
                ui.label(format!(
                    "Reset by the game {} times ({} in a step, {} between)",
                    state.resets_during_steps + state.resets_between_steps,
                    state.resets_during_steps,
                    state.resets_between_steps,
                ));
            }
            None => {
                ui.label("Unavailable: cheat flags not found");
            }
        }
        for (name, bit) in CHEAT_FLAGS {
            let mut on = state.wanted_cheat_flags & bit != 0;
            let response = ui.add_enabled(
                state.cheat_flags.is_some(),
                Checkbox::new(&mut on, format!("{name} {bit:#x}")),
            );
            if response.changed() {
                sandbox::queue(SandboxAction::SetCheatFlag { bit, on });
            }
            layout.push((format!("cheat_{bit:#x}"), response.rect));
        }

        ui.separator();
        ui.horizontal(|ui| {
            let minerals = ui.button("+10k minerals");
            if minerals.clicked() {
                sandbox::queue(SandboxAction::AddResources {
                    minerals: RESOURCE_GRANT,
                    gas: 0,
                });
            }
            layout.push(("minerals".into(), minerals.rect));
            let gas = ui.button("+10k gas");
            if gas.clicked() {
                sandbox::queue(SandboxAction::AddResources {
                    minerals: 0,
                    gas: RESOURCE_GRANT,
                });
            }
            layout.push(("gas".into(), gas.rect));
        });

        ui.separator();
        ui.label(RichText::new("Spawn at the view's center").strong());
        if !state.can_spawn {
            ui.label("Unavailable: create_unit or finish_unit not found");
        }
        ui.add_enabled_ui(state.can_spawn, |ui| {
            egui::Grid::new("sandbox_units")
                .num_columns(3)
                .show(ui, |ui| {
                    for (i, (name, _)) in SPAWNABLE_UNITS.iter().enumerate() {
                        let response = ui.selectable_label(self.unit == i, *name);
                        if response.clicked() {
                            self.unit = i;
                        }
                        layout.push((format!("unit_{i}"), response.rect));
                        if i % 3 == 2 {
                            ui.end_row();
                        }
                    }
                });
            let owner = self.owner.unwrap_or(bw.local_player_id);
            ui.horizontal(|ui| {
                ui.label("Player");
                for player in 0..8u8 {
                    let response = ui.selectable_label(owner == player, player.to_string());
                    if response.clicked() {
                        self.owner = Some(player);
                    }
                    layout.push((format!("player_{player}"), response.rect));
                }
            });
            ui.horizontal(|ui| {
                ui.label("Count");
                for count in SPAWN_COUNTS {
                    let response = ui.selectable_label(self.count == count, count.to_string());
                    if response.clicked() {
                        self.count = count;
                    }
                    layout.push((format!("count_{count}"), response.rect));
                }
            });
            let (name, unit_id) = SPAWNABLE_UNITS[self.unit];
            let spawn = ui.button(format!("Spawn {} {name}", self.count));
            if spawn.clicked() {
                let view = bw.map_view;
                sandbox::queue(SandboxAction::SpawnUnits {
                    unit_id,
                    player: owner,
                    count: self.count,
                    x: (view.left + view.width / 2) as i32,
                    y: (view.top + view.height / 2) as i32,
                });
            }
            layout.push(("spawn".into(), spawn.rect));
        });

        ui.separator();
        let selected = bw.client_selection.iter().flatten().count();
        if !state.can_kill {
            ui.label("Unavailable: kill_unit not found");
        }
        let kill = ui.add_enabled(
            state.can_kill && selected > 0,
            Button::new(format!("Kill selected ({selected})")),
        );
        if kill.clicked() {
            sandbox::queue(SandboxAction::KillSelection);
        }
        layout.push(("kill".into(), kill.rect));

        // Always shown, so that the panel keeps its size while actions wait for a frame.
        ui.label(format!(
            "Waiting for the next frame: {}",
            sandbox::pending_count()
        ));
    }
}
