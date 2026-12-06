//! The Sandbox panel: controls for a sandbox game's powers. Every control only queues an action
//! (see [`crate::bw_scr::sandbox`]); what the game makes of it shows on a later frame.

use egui::{Align2, Button, Checkbox, Label, Rect, RichText, vec2};

use overlay_ui::playback_controls;

use super::BwVars;
use crate::bw_scr::sandbox::{
    self, CHEAT_FLAGS, PanelState, RESOURCE_GRANT, SPAWN_COUNTS, SPAWNABLE_UNITS, SPEEDS,
    SandboxAction, SavedSummary, Speed,
};

/// Where the panel's top-left corner is, in overlay points: under the top-left corner the game draws
/// its fps, turn rate and latency readout in.
const PANEL_OFFSET: (f32, f32) = (8.0, 72.0);

/// The width of each of the panel's two columns, in overlay points. Fixed, so that nothing in a
/// column can widen it and the window keeps its size from one click to the next; text that changes
/// as the game runs is cut off at the column's edge rather than wrapped onto another line.
const LEFT_COLUMN_WIDTH: f32 = 320.0;
const RIGHT_COLUMN_WIDTH: f32 = 330.0;

/// The widest the panel's window can be, in overlay points: room for both columns, the space
/// between them and the window's margins, and no more, so that nothing in the panel can push it
/// past the screen's edge.
const PANEL_MAX_WIDTH: f32 = LEFT_COLUMN_WIDTH + RIGHT_COLUMN_WIDTH + 60.0;

/// The narrowest the Pause button is, wide enough for both of its texts.
const PAUSE_BUTTON_WIDTH: f32 = 64.0;

/// What the panel shows of the game for one frame, read from it before the panel is drawn.
struct GameView {
    frame: u32,
    /// The game speed the game time is counted at.
    game_speed: u8,
    local_player_id: u8,
    /// The map pixel at the center of the view, where units are spawned.
    view_center: (i32, i32),
    /// How many units the local player has selected.
    selected: usize,
}

/// What the panel keeps between frames: the spawn choices, and the layout last logged.
pub struct SandboxPanel {
    /// Index into [`SPAWNABLE_UNITS`].
    unit: usize,
    /// The player spawned units are given to, or `None` for the local player.
    owner: Option<u8>,
    count: u32,
    logged_layout: String,
    /// Whether the debug UI is hidden: the panel draws nothing, takes no input and queues no
    /// actions, and keeps every selection for when it is shown again. The overlay also leaves the
    /// "Debug" window undrawn while this is set.
    hidden: bool,
}

impl SandboxPanel {
    pub fn new() -> SandboxPanel {
        SandboxPanel {
            unit: 0,
            owner: None,
            count: SPAWN_COUNTS[0],
            logged_layout: String::new(),
            hidden: false,
        }
    }

    /// Whether the debug UI (this panel and the "Debug" window) is currently hidden.
    pub fn is_hidden(&self) -> bool {
        self.hidden
    }

    /// Hides the debug UI (this panel and the "Debug" window) if it is shown, and shows it if it
    /// is hidden.
    pub fn toggle_hidden(&mut self) {
        self.hidden = !self.hidden;
        debug!(
            "Sandbox: panel {}",
            if self.hidden { "hidden" } else { "shown" }
        );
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
        let view = bw.map_view;
        let game = GameView {
            frame: bw.game.frame_count(),
            game_speed: super::stats::game_speed(bw),
            local_player_id: bw.local_player_id,
            view_center: (
                (view.left + view.width / 2) as i32,
                (view.top + view.height / 2) as i32,
            ),
            selected: bw.client_selection.iter().flatten().count(),
        };
        let mut layout: Vec<(String, Rect)> = Vec::new();
        let response = self.window(ctx, &game, state, &mut layout);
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

    /// Draws the panel's window, adding to `layout` where the window and each of its controls are,
    /// the window first.
    fn window(
        &mut self,
        ctx: &egui::Context,
        game: &GameView,
        state: &PanelState,
        layout: &mut Vec<(String, Rect)>,
    ) -> Option<egui::InnerResponse<Option<()>>> {
        if self.hidden {
            return None;
        }
        let response = egui::Window::new("Sandbox")
            .anchor(Align2::LEFT_TOP, vec2(PANEL_OFFSET.0, PANEL_OFFSET.1))
            .default_open(true)
            .resizable(false)
            .max_width(PANEL_MAX_WIDTH)
            .show(ctx, |ui| {
                self.contents(ui, game, state, layout);
            });
        if let Some(response) = &response {
            layout.insert(0, ("window".into(), response.response.rect));
        }
        response
    }

    fn contents(
        &mut self,
        ui: &mut egui::Ui,
        game: &GameView,
        state: &PanelState,
        layout: &mut Vec<(String, Rect)>,
    ) {
        ui.horizontal_top(|ui| {
            ui.vertical(|ui| {
                ui.set_width(LEFT_COLUMN_WIDTH);
                cheat_flags(ui, state, layout);
                ui.separator();
                resources(ui, layout);
                ui.separator();
                simulation(ui, game, state, layout);
            });
            ui.separator();
            ui.vertical(|ui| {
                ui.set_width(RIGHT_COLUMN_WIDTH);
                self.spawning(ui, game, state, layout);
                ui.separator();
                kill_selection(ui, game, state, layout);
                ui.separator();
                saved_states(ui, game, state, layout);
                // Always shown, so that the panel keeps its size while actions wait for a frame.
                ui.add(
                    Label::new(format!(
                        "Waiting for the next frame: {}",
                        sandbox::pending_count()
                    ))
                    .truncate(),
                );
            });
        });
    }

    fn spawning(
        &mut self,
        ui: &mut egui::Ui,
        game: &GameView,
        state: &PanelState,
        layout: &mut Vec<(String, Rect)>,
    ) {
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
            let owner = self.owner.unwrap_or(game.local_player_id);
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
                let (x, y) = game.view_center;
                sandbox::queue(SandboxAction::SpawnUnits {
                    unit_id,
                    player: owner,
                    count: self.count,
                    x,
                    y,
                });
            }
            layout.push(("spawn".into(), spawn.rect));
        });
    }
}

fn cheat_flags(ui: &mut egui::Ui, state: &PanelState, layout: &mut Vec<(String, Rect)>) {
    ui.label(RichText::new("Cheat flags").strong());
    match state.cheat_flags {
        Some(raw) => {
            ui.add(
                Label::new(format!(
                    "Wanted {:#010x}, raw {raw:#010x}",
                    state.wanted_cheat_flags
                ))
                .truncate(),
            );
            ui.add(
                Label::new(format!(
                    "Reset by the game {} times ({} in a step, {} between)",
                    state.resets_during_steps + state.resets_between_steps,
                    state.resets_during_steps,
                    state.resets_between_steps,
                ))
                .truncate(),
            );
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
}

fn resources(ui: &mut egui::Ui, layout: &mut Vec<(String, Rect)>) {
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
}

/// The simulation's frame and clock, and the controls over what is shown of it and how it runs:
/// the map's reveal, the speed, and pausing and stepping.
fn simulation(
    ui: &mut egui::Ui,
    game: &GameView,
    state: &PanelState,
    layout: &mut Vec<(String, Rect)>,
) {
    ui.label(RichText::new("Simulation").strong());
    ui.add(Label::new(clock_line(game.frame, game.game_speed)).truncate());

    let mut revealed = state.map_revealed;
    let reveal = ui.checkbox(&mut revealed, "Reveal map");
    if reveal.changed() {
        sandbox::queue(SandboxAction::SetRevealMap(revealed));
    }
    layout.push(("reveal".into(), reveal.rect));

    ui.horizontal(|ui| {
        ui.label("Speed");
        for speed in SPEEDS {
            let enabled = state.can_change_speed || speed == Speed::Normal;
            let response = ui.add_enabled(
                enabled,
                Button::selectable(state.speed == speed, speed.label()),
            );
            let response = match enabled {
                true => response,
                false => response.on_disabled_hover_text("The game loop's step tick not found"),
            };
            if response.clicked() {
                sandbox::queue(SandboxAction::SetSpeed(speed));
            }
            layout.push((speed_layout_name(speed), response.rect));
        }
    });

    ui.horizontal(|ui| {
        let pause_text = if state.paused { "Resume" } else { "Pause" };
        // As wide as either text, so that the window keeps its size as it changes.
        let pause = ui.add(Button::new(pause_text).min_size(vec2(PAUSE_BUTTON_WIDTH, 0.0)));
        if pause.clicked() {
            sandbox::queue(SandboxAction::SetPaused(!state.paused));
        }
        layout.push(("pause".into(), pause.rect));
        let step = ui
            .add_enabled(state.paused, Button::new("Step"))
            .on_disabled_hover_text("Pause to step one frame at a time");
        if step.clicked() {
            sandbox::queue(SandboxAction::StepFrame);
        }
        layout.push(("step".into(), step.rect));
    });
}

fn kill_selection(
    ui: &mut egui::Ui,
    game: &GameView,
    state: &PanelState,
    layout: &mut Vec<(String, Rect)>,
) {
    let selected = game.selected;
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
}

fn saved_states(
    ui: &mut egui::Ui,
    game: &GameView,
    state: &PanelState,
    layout: &mut Vec<(String, Rect)>,
) {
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
    // One line each whatever is saved, so that the panel keeps its size as states are saved.
    ui.add(Label::new(saved_line(saves.saved.as_ref(), game.game_speed)).truncate());
    let start = match unavailable {
        Some(reason) => format!("Unavailable: {reason}"),
        None => match &saves.start {
            Some(start) => format!(
                "Start: frame {}, {} kept",
                start.frame,
                megabytes(start.kept_bytes)
            ),
            None => "Start not captured".into(),
        },
    };
    ui.add(Label::new(start).truncate());
}

/// The name a speed's control has in the logged layout: `speed_` and its multiple.
fn speed_layout_name(speed: Speed) -> String {
    format!("speed_{}", speed.label().trim_end_matches('x'))
}

/// The line saying which frame the simulation is on and its game time, counted at `game_speed`.
fn clock_line(frame: u32, game_speed: u8) -> String {
    let seconds = playback_controls::frames_to_seconds(frame, game_speed);
    format!(
        "Frame {frame}, game time {:02}:{:02}",
        seconds / 60,
        seconds % 60
    )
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
    use egui::{Rect, pos2, vec2};

    use super::{
        GameView, PANEL_OFFSET, SPEEDS, SandboxPanel, SavedSummary, Speed, clock_line, megabytes,
        saved_line, speed_layout_name,
    };
    use crate::bw_scr::sandbox::{PanelState, StatePanel};

    /// The game speed every sandbox game is played at.
    const FASTEST: u8 = 6;

    #[test]
    fn the_clock_shows_the_frame_and_its_game_time() {
        assert_eq!(clock_line(0, FASTEST), "Frame 0, game time 00:00");
        assert_eq!(clock_line(1992, FASTEST), "Frame 1992, game time 01:23");
    }

    #[test]
    fn speed_controls_are_named_by_their_multiple() {
        let names: Vec<String> = SPEEDS.into_iter().map(speed_layout_name).collect();
        assert_eq!(
            names,
            ["speed_0.5", "speed_1", "speed_2", "speed_4", "speed_8"]
        );
    }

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

    /// The panel as a game first shows it: running at normal speed, with nothing saved.
    fn running() -> PanelState {
        PanelState {
            cheat_flags: Some(0),
            wanted_cheat_flags: 0,
            resets_during_steps: 0,
            resets_between_steps: 0,
            can_spawn: true,
            can_kill: true,
            state: StatePanel {
                unavailable: None,
                saved: None,
                start: Some(SavedSummary {
                    frame: 0,
                    kept_bytes: 4_300_000,
                }),
            },
            map_revealed: false,
            speed: Speed::Normal,
            can_change_speed: true,
            paused: false,
        }
    }

    /// The panel after every control has been clicked, with each changing text at its longest.
    fn clicked() -> PanelState {
        PanelState {
            cheat_flags: Some(0xffff_ffff),
            wanted_cheat_flags: 0xffff_ffff,
            resets_during_steps: 2_000_000_000,
            resets_between_steps: 2_000_000_000,
            state: StatePanel {
                saved: Some(SavedSummary {
                    frame: 999_999_999,
                    kept_bytes: 2_000_000_000,
                }),
                ..running().state
            },
            map_revealed: true,
            speed: Speed::Octuple,
            paused: true,
            ..running()
        }
    }

    fn game(frame: u32) -> GameView {
        GameView {
            frame,
            game_speed: FASTEST,
            local_player_id: 0,
            view_center: (320, 240),
            selected: 12,
        }
    }

    /// Draws the panel on a 1920x1080 overlay until its size settles, returning where the window
    /// and each control are, the window first.
    fn layout(
        ctx: &egui::Context,
        panel: &mut SandboxPanel,
        game: &GameView,
        state: &PanelState,
    ) -> Vec<(String, Rect)> {
        let mut layout = Vec::new();
        for _ in 0..3 {
            let input = egui::RawInput {
                screen_rect: Some(Rect::from_min_size(pos2(0.0, 0.0), vec2(1920.0, 1080.0))),
                ..Default::default()
            };
            ctx.run_ui(input, |ui| {
                layout.clear();
                panel.window(ui.ctx(), game, state, &mut layout);
            })
            .drop_without_applying_deltas();
        }
        layout
    }

    #[test]
    fn the_panel_fits_its_corner_and_keeps_its_size_from_click_to_click() {
        let ctx = egui::Context::default();
        overlay_ui::install_fonts_and_style(&ctx, &overlay_ui::DynamicFonts::default());
        let mut panel = SandboxPanel::new();
        let first = layout(&ctx, &mut panel, &game(0), &running());
        let (name, window) = first[0].clone();
        assert_eq!(name, "window");
        assert_eq!(window.min, pos2(PANEL_OFFSET.0, PANEL_OFFSET.1));
        assert!(
            (600.0..=720.0).contains(&window.width()),
            "window {window:?} should be about 660 points wide"
        );
        assert!(
            window.max.y < 690.0,
            "window {window:?} should end above y=690"
        );

        for (game, state) in [
            (game(u32::MAX), clicked()),
            (game(1992), running()),
            (
                game(0),
                PanelState {
                    paused: true,
                    ..running()
                },
            ),
        ] {
            let layout = layout(&ctx, &mut panel, &game, &state);
            assert_eq!(layout[0], ("window".into(), window));
            for (name, rect) in &layout[1..] {
                assert!(
                    window.contains_rect(*rect),
                    "{name} at {rect:?} is outside the window at {window:?}"
                );
            }
            for name in [
                "reveal",
                "speed_0.5",
                "speed_1",
                "speed_2",
                "speed_4",
                "speed_8",
                "pause",
                "step",
                "save",
                "unit_0",
                "kill",
            ] {
                assert!(
                    layout.iter().any(|(logged, _)| logged == name),
                    "{name} is missing from the layout"
                );
            }
        }
    }

    #[test]
    fn a_hidden_panel_has_no_rects_and_comes_back_where_it_was() {
        let ctx = egui::Context::default();
        overlay_ui::install_fonts_and_style(&ctx, &overlay_ui::DynamicFonts::default());
        let mut panel = SandboxPanel::new();
        let shown = layout(&ctx, &mut panel, &game(0), &running());
        assert!(!shown.is_empty());

        panel.toggle_hidden();
        assert!(layout(&ctx, &mut panel, &game(0), &running()).is_empty());

        panel.toggle_hidden();
        assert_eq!(layout(&ctx, &mut panel, &game(0), &running()), shown);
    }

    #[test]
    fn sizes_are_megabytes_to_a_tenth() {
        assert_eq!(megabytes(0), "0.0 MB");
        assert_eq!(megabytes(1024 * 1024), "1.0 MB");
        assert_eq!(megabytes(1536 * 1024), "1.5 MB");
    }
}
