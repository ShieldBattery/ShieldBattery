//! The Sandbox panel: controls for a sandbox game's powers. Every control only queues an action
//! (see [`crate::bw_scr::sandbox`]); what the game makes of it shows on a later frame.

use egui::{Align2, Button, Checkbox, Rect, RichText, vec2};

use overlay_ui::playback_controls;

use super::BwVars;
use crate::bw_scr::sandbox::{
    self, CHEAT_FLAGS, PanelState, RESOURCE_GRANT, SPAWN_COUNTS, SPAWNABLE_UNITS, SandboxAction,
    SavedSummary,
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

        ui.separator();
        ui.label(RichText::new("State").strong());
        let saves = &state.state;
        let unavailable = saves.unavailable.as_deref();
        let restore_refusal = unavailable.or(saves.saved.is_none().then_some("Nothing saved yet"));
        let reset_refusal = unavailable.or(saves
            .start
            .is_none()
            .then_some("The start was not captured"));
        ui.horizontal(|ui| {
            let buttons = [
                ("save", "Save state", unavailable, SandboxAction::SaveState),
                (
                    "restore",
                    "Restore state",
                    restore_refusal,
                    SandboxAction::RestoreState,
                ),
                (
                    "reset",
                    "Reset to start",
                    reset_refusal,
                    SandboxAction::ResetToStart,
                ),
            ];
            for (name, text, refusal, action) in buttons {
                let response = ui.add_enabled(refusal.is_none(), Button::new(text));
                let response = match refusal {
                    Some(refusal) => response.on_disabled_hover_text(refusal),
                    None => response,
                };
                if response.clicked() {
                    sandbox::queue(action);
                }
                layout.push((name.into(), response.rect));
            }
        });
        let game_speed = super::stats::game_speed(bw);
        // One line each whatever is saved, so that the panel keeps its size as states are saved.
        ui.label(saved_line(saves.saved.as_ref(), game_speed));
        ui.label(match unavailable {
            Some(reason) => format!("Unavailable: {reason}"),
            None => match &saves.start {
                Some(start) => format!(
                    "Start: frame {}, {} kept",
                    start.frame,
                    megabytes(start.kept_bytes)
                ),
                None => "Start not captured".into(),
            },
        });

        // Always shown, so that the panel keeps its size while actions wait for a frame.
        ui.label(format!(
            "Waiting for the next frame: {}",
            sandbox::pending_count()
        ));
    }
}

/// The line saying what the save slot holds: its game time counted at `game_speed`, its frame and
/// the memory it keeps.
fn saved_line(saved: Option<&SavedSummary>, game_speed: u8) -> String {
    let Some(saved) = saved else {
        return "Nothing saved".into();
    };
    let seconds = playback_controls::frames_to_seconds(saved.frame, game_speed);
    format!(
        "Saved at {:02}:{:02}, frame {}, {}",
        seconds / 60,
        seconds % 60,
        saved.frame,
        megabytes(saved.kept_bytes),
    )
}

/// `bytes` in megabytes, to a tenth.
fn megabytes(bytes: usize) -> String {
    format!("{:.1} MB", bytes as f64 / (1024.0 * 1024.0))
}

#[cfg(test)]
mod test {
    use super::{SavedSummary, megabytes, saved_line};

    /// The game speed every sandbox game is played at.
    const FASTEST: u8 = 6;

    #[test]
    fn an_empty_save_slot_says_so() {
        assert_eq!(saved_line(None, FASTEST), "Nothing saved");
    }

    #[test]
    fn a_saved_state_shows_its_game_time_frame_and_size() {
        let saved = SavedSummary {
            frame: 1992,
            kept_bytes: 4_300_000,
        };
        assert_eq!(
            saved_line(Some(&saved), FASTEST),
            "Saved at 01:23, frame 1992, 4.1 MB"
        );
    }

    #[test]
    fn sizes_are_megabytes_to_a_tenth() {
        assert_eq!(megabytes(0), "0.0 MB");
        assert_eq!(megabytes(1024 * 1024), "1.0 MB");
        assert_eq!(megabytes(1536 * 1024), "1.5 MB");
    }
}
