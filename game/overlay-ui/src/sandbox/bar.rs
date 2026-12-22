//! The bar along the top of the screen, between the network chip's corner and the resource
//! readout, and what hangs off it: what runs the game (Restart, Play, the clock, the speed, a
//! single step, starting from here), then what is made of it (checking walls, the scenario, the
//! settings, saving), then hiding the controls and leaving.
//!
//! Every control is named where the bar has the room. Where it hasn't, the names go one by one, the
//! least needed first, then the gaps between them close, and the single step goes last. Which do
//! differs only between the setup and the rest of the game, where starting from here needs its room
//! and its name, and never left of Play, which so stays under the pointer that pressed it.

use egui::{
    Align, Area, Color32, Context, Frame, Id, Layout, Margin, Order, Pos2, Rect, Response, Sense,
    Shape, Stroke, StrokeKind, Ui, UiBuilder, Vec2, pos2, vec2,
};

use super::icons::{Icon, paint_icon};
use super::scenario_play::{TRY_KEY, clock_of_frames};
use super::{
    HIDE_KEY, ITEM_GAP, Mode, PANEL_SHADOW, PAUSE_KEY, Page, Panel, SPEED_LABELS, SandboxCommand,
    SandboxUi, SandboxView, SaveFrom, ScenarioUnavailable, hint, row,
};
use crate::colors::{BLUE60, BLUE80, BLUE99, GREY_BLUE80};
use crate::kit::text::{self, BodyWeight};
use crate::kit::theme;
use crate::kit::widgets::{self, ButtonPlate, MenuSide};
use crate::net_quality::DESIGN_HEIGHT;
use crate::playback_controls::{ARROW_SIZE, SpeedArrow, paint_speed_arrow};
use crate::tr;

/// The keycap of the key that goes back to the setup: the one that tries a played scenario again.
pub const RESTART_KEY: &str = TRY_KEY;

/// How tall the bar's row is.
const HEIGHT: f32 = 38.0;

/// The bar's padding.
const PAD: Vec2 = vec2(8.0, 6.0);

/// The room between two controls where even the names of none fit.
const TIGHT_GAP: f32 = 5.0;

/// The width of the speed stepper's rung, which fits the widest of [`SPEED_LABELS`].
const RUNG_WIDTH: f32 = 42.0;

/// How wide the bar's speed is, and the menu under it.
const SPEED_WIDTH: f32 = 56.0;
const SPEED_MENU_WIDTH: f32 = 96.0;

/// The size of a chip's glyph.
pub(super) const ICON_SIZE: f32 = 18.0;

/// How much of a chip its name takes: the room before the glyph, between the two, and after.
const CHIP_PAD: f32 = 12.0;
const CHIP_GAP: f32 = 6.0;

const SAVE_MENU_WIDTH: f32 = 180.0;
const CHEVRON_WIDTH: f32 = 24.0;

/// The room between Save and its chevron.
const SAVE_GAP: f32 = 2.0;

/// How wide each of the two positions a save can be of is.
const SAVE_CHOICE: Vec2 = vec2(150.0, 84.0);

/// The height of a row that holds a keycap.
const KEYCAP_ROW_HEIGHT: f32 = 22.0;

/// Where the bar stands on a screen.
#[derive(Copy, Clone)]
pub(super) struct BarLayout {
    pub(super) origin: Pos2,
    /// Whether a scenario being played names its controls by their glyphs alone.
    pub(super) compact: bool,
    /// Where the band the bar stands in ends, at the resource readout.
    pub(super) band_end: f32,
}

/// Where the band the bar stands in starts, past the network chip in the screen's top left corner,
/// on a 1080-point-tall screen; it scales with the screen's height, as the chip does.
pub(super) const BAND_START: f32 = 136.0;

/// How wide the resource readout in the screen's top right corner is on a 1080-point-tall screen;
/// it scales with the screen's height.
pub(super) const RESOURCES_WIDTH: f32 = 480.0;

/// The narrowest band the controls of a scenario being played are named in.
const NAMED_BAND: f32 = 1173.0;

impl BarLayout {
    pub(super) fn for_screen(screen: Rect) -> BarLayout {
        let scale = screen.height() / DESIGN_HEIGHT;
        let band_start = screen.left() + BAND_START * scale;
        let band_end = screen.right() - RESOURCES_WIDTH * scale;
        BarLayout {
            origin: pos2(band_start + 8.0, screen.top() + 8.0),
            compact: band_end - band_start < NAMED_BAND,
            band_end,
        }
    }
}

/// Where the bar and the controls that things hang from are, this frame.
pub(super) struct BarPlaces {
    pub(super) bar: Rect,
    save: Rect,
    speed: Rect,
}

impl Default for BarPlaces {
    fn default() -> BarPlaces {
        BarPlaces {
            bar: Rect::NOTHING,
            save: Rect::NOTHING,
            speed: Rect::NOTHING,
        }
    }
}

/// What of the bar's hangs open under it.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub(super) enum BarMenu {
    /// The speeds to run at.
    Speed,
    /// Save's other way to save.
    Save,
    /// Which position to save, asked once the game has run on from the setup.
    SaveFrom { as_new: bool },
}

/// Which of its names the scenario's control has.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
enum ScenarioName {
    Full,
    /// The one of a game that is a scenario already, where making one has no room for its own.
    Short,
}

/// Which of the bar's controls are named, and what else gives way where they don't all fit.
#[derive(Copy, Clone, PartialEq, Debug)]
struct Fit {
    settings: bool,
    restart: bool,
    walls: bool,
    start_from_here: bool,
    scenario: Option<ScenarioName>,
    step: bool,
    gap: f32,
}

/// The names of the bar's controls that give way where there is no room for them.
struct Names {
    restart: String,
    walls: String,
    start_from_here: String,
    scenario: String,
    scenario_short: String,
    settings: String,
}

impl Names {
    fn new(view: &SandboxView) -> Names {
        let scenario_short = tr!("sandbox.scenario", "Scenario");
        Names {
            restart: tr!("sandbox.restart", "Restart"),
            walls: tr!("sandbox.checkWalls", "Check walls"),
            start_from_here: tr!("sandbox.startFromHere", "Start from here"),
            scenario: match is_authored(view) {
                true => scenario_short.clone(),
                false => tr!("sandbox.makeScenario", "Make a scenario"),
            },
            scenario_short,
            settings: tr!("sandbox.settings", "Settings"),
        }
    }
}

/// Which of the names, `named` being how much each adds to controls `unnamed` wide and the least
/// needed first, there is room for, and how wide the controls are with them.
fn fit_names<const N: usize>(room: f32, unnamed: f32, named: [f32; N]) -> ([bool; N], f32) {
    let mut keeps = [true; N];
    let mut width = unnamed + named.iter().sum::<f32>();
    for (keep, name) in keeps.iter_mut().zip(named) {
        if width <= room {
            break;
        }
        *keep = false;
        width -= name;
    }
    (keeps, width)
}

/// How wide the bar's controls are in all, with none of the ones that can go unnamed named, and
/// what each of the things that can go adds.
#[derive(Copy, Clone)]
struct Widths {
    unnamed: f32,
    settings: f32,
    restart: f32,
    walls: f32,
    scenario: f32,
    /// The scenario's shorter name.
    scenario_short: f32,
    start_from_here: f32,
    step: f32,
    /// How much narrower the controls are with the gaps between them tight.
    tight: f32,
}

impl Widths {
    /// How the controls of a game that has run on from the setup fit in `room`: the names go
    /// first, then the gaps between the controls close, and the single step goes last.
    fn fit_ran_on(&self, room: f32) -> Fit {
        let named = [
            self.settings,
            self.restart,
            self.walls,
            self.scenario,
            self.start_from_here,
        ];
        let (keeps, width) = fit_names(room, self.unnamed, named);
        let [settings, restart, walls, scenario, start_from_here] = keeps;
        let is_tight = width > room;
        Fit {
            settings,
            restart,
            walls,
            start_from_here,
            scenario: scenario.then_some(ScenarioName::Full),
            step: !is_tight || width - self.tight <= room,
            gap: match is_tight {
                true => TIGHT_GAP,
                false => ITEM_GAP,
            },
        }
    }

    /// How the controls fit on the setup, without starting from here, which takes
    /// `start_from_here`. What stands up to Play is as in `ran_on`.
    fn fit_setup(&self, room: f32, start_from_here: f32, ran_on: Fit) -> Fit {
        let mut fixed = self.unnamed - start_from_here;
        if ran_on.restart {
            fixed += self.restart;
        }
        if !ran_on.step {
            fixed -= self.step;
        }
        if ran_on.gap == TIGHT_GAP {
            fixed -= self.tight;
        }
        let names = |scenario| fit_names(room, fixed, [self.settings, self.walls, scenario]).0;
        let (keeps, name) = match names(self.scenario) {
            keeps @ [_, _, true] => (keeps, ScenarioName::Full),
            _ => (names(self.scenario_short), ScenarioName::Short),
        };
        let [settings, walls, scenario] = keeps;
        Fit {
            settings,
            walls,
            scenario: scenario.then_some(name),
            ..ran_on
        }
    }
}

/// What the bar's controls take, measured before any is drawn.
struct Sizes {
    names: Names,
    fit: Fit,
    play: f32,
    clock: f32,
    save: f32,
}

impl Sizes {
    fn new(ui: &Ui, view: &SandboxView, room: f32) -> Sizes {
        let names = Names::new(view);
        let play = play_width(ui);
        let clock = clock_width(ui, &clock_text(view));
        let save = save_width(ui);
        let name = |name: &str| name_width(ui, name);
        // Restart, the single step, starting from here, checking walls, the scenario, the settings,
        // hiding and leaving, between Play, the clock, the speed, Save and the two dividers.
        const CHIPS: f32 = 8.0;
        const CONTROLS: f32 = CHIPS + 6.0;
        // Room for ten minutes from the start, so no name goes as the clock reaches them.
        let clock_room = clock.max(clock_width(ui, "00:00"));
        let unnamed = CHIPS * theme::HIT_PANEL
            + play
            + clock_room
            + SPEED_WIDTH
            + save
            + SAVE_GAP
            + CHEVRON_WIDTH
            + 2.0 * DIVIDER_WIDTH
            + (CONTROLS - 1.0) * ITEM_GAP;
        let chip = theme::HIT_PANEL + ITEM_GAP;
        let widths = Widths {
            unnamed,
            settings: name(&names.settings),
            restart: name(&names.restart),
            walls: name(&names.walls),
            scenario: name(&names.scenario),
            scenario_short: name(&names.scenario_short),
            start_from_here: name(&names.start_from_here),
            step: chip,
            tight: (CONTROLS - 1.0) * (ITEM_GAP - TIGHT_GAP),
        };
        let ran_on = widths.fit_ran_on(room);
        let fit = match can_start_from_here(view) {
            true => ran_on,
            false => widths.fit_setup(room, chip + clock_room - clock, ran_on),
        };
        Sizes {
            fit,
            names,
            play,
            clock,
            save,
        }
    }
}

/// Whether the game is a scenario already: saved, started from one, or with goals, areas, an
/// example run, moments or a side controlled otherwise than holding still.
pub(super) fn is_authored(view: &SandboxView) -> bool {
    if view.scenario.name.is_some() || view.scenario.last_save.is_some() {
        return true;
    }
    view.scenario_draft.as_ref().is_some_and(|draft| {
        !draft.goals.is_empty()
            || !draft.areas.is_empty()
            || !draft.moments.is_empty()
            || draft.reference_frames.is_some()
            || !draft.sides.is_empty()
    })
}

/// Whether a take is being recorded.
pub(super) fn is_recording(view: &SandboxView) -> bool {
    view.scenario_draft.as_ref().is_some_and(|x| x.recording)
}

/// Whether there is a setup to go back to: not where the game can't go back to it, nor while
/// recording, whose take is of one run.
pub(super) fn can_restart(view: &SandboxView) -> bool {
    view.mode == Mode::Run && view.state_unavailable.is_none() && !is_recording(view)
}

/// Whether the moment the game has reached can be made the setup.
fn can_start_from_here(view: &SandboxView) -> bool {
    view.mode == Mode::Run && view.state_unavailable.is_none() && !is_recording(view)
}

/// Why no scenario can be made of the game, if none can.
fn no_scenario_note(view: &SandboxView) -> Option<String> {
    Some(match view.scenario.unavailable? {
        ScenarioUnavailable::MapSettings => tr!(
            "sandbox.scenarioUnavailableMapSettings",
            "Not available in games played under the map's settings."
        ),
        ScenarioUnavailable::NotSupported => {
            tr!("sandbox.stateUnavailable", "Not available in this game.")
        }
    })
}

/// How long the game has run on from the setup.
fn clock_text(view: &SandboxView) -> String {
    clock_of_frames(view.clock)
}

impl SandboxUi {
    /// Draws the bar, returning where it and the controls things hang from are.
    pub(super) fn draw_bar(
        &mut self,
        ctx: &Context,
        view: &SandboxView,
        layout: &BarLayout,
        asked: &mut Vec<SandboxCommand>,
    ) -> BarPlaces {
        let area = Area::new(Id::new("sb_sandbox_bar"))
            .order(Order::Middle)
            .constrain(false)
            .fixed_pos(layout.origin);
        let mut places = BarPlaces::default();
        let corner_radius = theme::radius(theme::RADIUS_PANEL);
        let room = layout.band_end - layout.origin.x - PAD.x * 2.0;
        let response = area.show(ctx, |ui| {
            let frame = Frame::NONE
                .fill(theme::TIER0_FILL)
                .corner_radius(corner_radius)
                .shadow(PANEL_SHADOW)
                .inner_margin(Margin::symmetric(PAD.x as i8, PAD.y as i8))
                .show(ui, |ui| {
                    row(ui, HEIGHT, |ui| {
                        self.bar_contents(ui, view, room, asked, &mut places);
                    });
                });
            ui.painter().add(Shape::rect_stroke(
                frame.response.rect,
                corner_radius,
                Stroke::new(theme::HAIRLINE, theme::TIER0_STROKE),
                StrokeKind::Inside,
            ));
        });
        places.bar = response.response.rect;
        places
    }

    fn bar_contents(
        &mut self,
        ui: &mut Ui,
        view: &SandboxView,
        room: f32,
        asked: &mut Vec<SandboxCommand>,
        places: &mut BarPlaces,
    ) {
        let sizes = Sizes::new(ui, view, room);
        ui.spacing_mut().item_spacing = vec2(sizes.fit.gap, 0.0);

        let recording = is_recording(view);
        // Looking over the example run, the strip under the bar runs it.
        let previewing = view.session.as_ref().is_some_and(|x| x.preview);
        if !previewing {
            self.run_controls(ui, view, &sizes, asked, places);
            divider(ui);
        }
        if !recording {
            self.make_controls(ui, view, &sizes, asked, places);
            divider(ui);
        }
        let hide = chip(
            ui,
            ChipSpec::new(Icon::Hide, &tr!("sandbox.hide", "Hide"), true),
        );
        hint(
            ui,
            &hide,
            &tr!("sandbox.hideTitle", "Hide sandbox controls"),
            None,
            &[HIDE_KEY],
        );
        if hide.clicked() {
            self.toggle_hidden();
        }
        let leave = chip(
            ui,
            ChipSpec::new(Icon::Leave, &tr!("sandbox.leave", "Leave"), true).danger(),
        );
        hint(
            ui,
            &leave,
            &tr!("sandbox.leaveTitle", "Leave sandbox"),
            Some(&tr!("sandbox.leaveNote", "Closes the game.")),
            &[],
        );
        if leave.clicked() {
            asked.push(SandboxCommand::Leave);
        }
    }

    /// What runs the game: Restart, Play or Pause, the clock, the speed, the single step while it
    /// is paused, and starting from the moment it has reached. A take being recorded has only what
    /// one run needs.
    fn run_controls(
        &mut self,
        ui: &mut Ui,
        view: &SandboxView,
        sizes: &Sizes,
        asked: &mut Vec<SandboxCommand>,
        places: &mut BarPlaces,
    ) {
        let Sizes { names, fit, .. } = sizes;
        let recording = is_recording(view);
        if !recording {
            let restart = chip(
                ui,
                ChipSpec::new(Icon::Restart, &names.restart, !fit.restart)
                    .enabled(can_restart(view)),
            );
            let note = match (view.state_unavailable, view.edited) {
                (Some(_), _) => Some(tr!(
                    "sandbox.restartNoReturn",
                    "This map can't go back to 0:00."
                )),
                (None, true) => Some(tr!(
                    "sandbox.restartDropsNote",
                    "Back to 0:00, without what you changed since."
                )),
                (None, false) => Some(tr!("sandbox.restartNote", "Back to 0:00.")),
            };
            hint(
                ui,
                &restart,
                &names.restart,
                note.as_deref(),
                &[RESTART_KEY],
            );
            if restart.clicked() {
                asked.push(SandboxCommand::Restart);
            }
        }
        let (icon, label, plate) = match view.paused {
            true => (
                Icon::Play,
                tr!("sandbox.play", "Play"),
                ButtonPlate::primary(),
            ),
            false => (
                Icon::Pause,
                tr!("sandbox.pause", "Pause"),
                ButtonPlate::standard(),
            ),
        };
        let play = plate_chip(ui, icon, &label, vec2(sizes.play, HEIGHT), plate, true);
        hint(ui, &play, &label, None, &[PAUSE_KEY]);
        if play.clicked() {
            asked.push(SandboxCommand::SetPaused(!view.paused));
        }
        clock(ui, view, sizes.clock);
        places.speed = self.speed(ui, view);
        if view.paused && fit.step {
            let label = tr!("sandbox.stepTitle", "Step one frame");
            let step = chip(ui, ChipSpec::new(Icon::Step, &label, true));
            hint(ui, &step, &label, None, &[]);
            if step.clicked() {
                asked.push(SandboxCommand::StepFrame);
            }
        }
        if can_start_from_here(view) {
            let start = chip(
                ui,
                ChipSpec::new(
                    Icon::StartFromHere,
                    &names.start_from_here,
                    !fit.start_from_here,
                )
                .lit(view.edited),
            );
            let note = tr!("sandbox.startFromHereNote", "Makes this moment 0:00.");
            hint(ui, &start, &names.start_from_here, Some(&note), &[]);
            if start.clicked() {
                asked.push(SandboxCommand::StartFromHere);
            }
        }
    }

    /// What is made of the game: checking its walls, the scenario, the settings, and saving.
    fn make_controls(
        &mut self,
        ui: &mut Ui,
        view: &SandboxView,
        sizes: &Sizes,
        asked: &mut Vec<SandboxCommand>,
        places: &mut BarPlaces,
    ) {
        let Sizes { names, fit, .. } = sizes;
        let checking = view.walls.is_some();
        let walls = chip(
            ui,
            ChipSpec::new(Icon::Walls, &names.walls, !fit.walls)
                .enabled(view.can_check_walls)
                .lit(checking),
        );
        let note = match view.can_check_walls {
            true => tr!(
                "sandbox.checkWallsNote",
                "Shows which units fit through the gaps between buildings."
            ),
            false => tr!("sandbox.stateUnavailable", "Not available in this game."),
        };
        hint(ui, &walls, &names.walls, Some(&note), &[]);
        if walls.clicked() {
            asked.push(SandboxCommand::CheckWalls(!checking));
        }

        let no_scenario = no_scenario_note(view);
        let making = matches!(self.panel, Some(Panel::Scenario(_)));
        let name = match fit.scenario {
            Some(ScenarioName::Short) => &names.scenario_short,
            Some(ScenarioName::Full) | None => &names.scenario,
        };
        let scenario = chip(
            ui,
            ChipSpec::new(Icon::Scenario, name, fit.scenario.is_none())
                .enabled(no_scenario.is_none())
                .lit(making),
        );
        hint(ui, &scenario, &names.scenario, no_scenario.as_deref(), &[]);
        if scenario.clicked() {
            self.show_panel(match making {
                true => None,
                false => Some(Panel::Scenario(Page::Front)),
            });
        }

        let setting = self.panel == Some(Panel::Settings);
        let settings = chip(
            ui,
            ChipSpec::new(Icon::Settings, &names.settings, !fit.settings).lit(setting),
        );
        hint(ui, &settings, &names.settings, None, &[]);
        if settings.clicked() {
            self.show_panel(match setting {
                true => None,
                false => Some(Panel::Settings),
            });
        }
        let size = vec2(sizes.save + SAVE_GAP + CHEVRON_WIDTH, HEIGHT);
        let (rect, _) = ui.allocate_exact_size(size, Sense::hover());
        // Its own id, so that it is the same button as others before it come and go.
        let builder = UiBuilder::new()
            .id_salt("sb_sandbox_save")
            .max_rect(rect)
            .layout(Layout::left_to_right(Align::Center));
        ui.scope_builder(builder, |ui| {
            self.save_button(ui, view, no_scenario.as_deref(), sizes.save, asked);
        });
        places.save = rect;
    }

    /// The speed the game runs at, with the others in a menu under it. Returns where it is.
    fn speed(&mut self, ui: &mut Ui, view: &SandboxView) -> Rect {
        let open = self.menu == Some(BarMenu::Speed);
        let sense = match view.can_change_speed {
            true => Sense::click(),
            false => Sense::hover(),
        };
        // Allocated inside the scope for the reason a chip is.
        let scope = ui.scope(|ui| {
            let (rect, _) =
                ui.allocate_exact_size(vec2(SPEED_WIDTH, theme::HIT_PANEL), Sense::hover());
            let response = ui.interact(rect, Id::new("sb_sandbox_speed"), sense);
            if !view.can_change_speed {
                ui.multiply_opacity(theme::DISABLED_OPACITY);
            }
            outline(ui, rect, open);
            if view.can_change_speed {
                let corner_radius = theme::radius(theme::RADIUS_CHIP);
                widgets::state_overlay(ui, &response, rect, corner_radius);
                widgets::focus_ring(ui, &response, rect, corner_radius);
            }
            let spec = text::numeral(15.0);
            let galley = spec.galley(ui, speed_label(view));
            let left = rect.center().x - 6.0;
            text::paint(
                ui.painter(),
                pos2(left, rect.center().y) - galley.size() * 0.5,
                galley,
            );
            paint_chevron(
                ui,
                pos2(rect.right() - 11.0, rect.center().y),
                theme::TEXT_SECONDARY,
            );
            response
        });
        let response = scope.inner;
        if !open {
            hint(
                ui,
                &response,
                &tr!("sandbox.speed", "Game speed"),
                None,
                &[],
            );
        }
        if response.clicked() {
            self.menu = match open {
                true => None,
                false => Some(BarMenu::Speed),
            };
        }
        response.rect
    }

    /// Asks for the game to be saved: of the setup outright, and once the game has run on from it,
    /// which of the two positions to save first.
    pub(super) fn ask_save(
        &mut self,
        view: &SandboxView,
        as_new: bool,
        asked: &mut Vec<SandboxCommand>,
    ) {
        if view.mode == Mode::Run && view.state_unavailable.is_none() {
            self.menu = Some(BarMenu::SaveFrom { as_new });
            return;
        }
        self.menu = None;
        asked.push(SandboxCommand::SaveScenario {
            as_new,
            from: SaveFrom::Moment,
        });
    }

    /// The bar's Save, with the way to Save as new on its chevron.
    fn save_button(
        &mut self,
        ui: &mut Ui,
        view: &SandboxView,
        no_scenario: Option<&str>,
        width: f32,
        asked: &mut Vec<SandboxCommand>,
    ) {
        let scenario = &view.scenario;
        let enabled = no_scenario.is_none() && !scenario.saving;
        let label = match scenario.saving {
            true => tr!("sandbox.saving", "Saving"),
            false => tr!("sandbox.scenarioSave", "Save"),
        };
        let plate = match enabled {
            true => ButtonPlate::standard(),
            false => ButtonPlate::locked(),
        };
        let open = matches!(self.menu, Some(BarMenu::Save | BarMenu::SaveFrom { .. }));
        ui.spacing_mut().item_spacing.x = SAVE_GAP;
        let main = ui
            .add_enabled_ui(enabled, |ui| {
                widgets::plate_button(ui, &save_spec(), &label, vec2(width, HEIGHT), plate)
            })
            .inner;
        let more = ui
            .add_enabled_ui(enabled, |ui| chevron_button(ui, open))
            .inner;
        let note = match (no_scenario, &scenario.name) {
            (Some(why), _) => why.to_string(),
            (None, Some(name)) => {
                tr!(
                    "sandbox.saveOverNote",
                    "Saves over “{{name}}”.",
                    name = name
                )
            }
            (None, None) => tr!("sandbox.saveNewNote", "Saves this as a new scenario."),
        };
        if !open {
            hint(
                ui,
                &main,
                &tr!("sandbox.saveTitle", "Save scenario"),
                Some(&note),
                &[],
            );
        }
        if main.clicked() {
            self.ask_save(view, false, asked);
        }
        if more.clicked() {
            self.menu = match self.menu {
                Some(BarMenu::Save) => None,
                _ => Some(BarMenu::Save),
            };
        }
        if !enabled && open {
            self.menu = None;
        }
    }

    /// What hangs open under the bar, if anything does. Returns where it is.
    pub(super) fn bar_menu(
        &mut self,
        ctx: &Context,
        view: &SandboxView,
        bar: &BarPlaces,
        asked: &mut Vec<SandboxCommand>,
    ) -> Option<Rect> {
        let menu = self.menu?;
        let anchor = match menu {
            BarMenu::Speed => bar.speed,
            BarMenu::Save | BarMenu::SaveFrom { .. } => bar.save,
        };
        // What it hangs from isn't on the bar now.
        if anchor == Rect::NOTHING {
            self.menu = None;
            return None;
        }
        let (rect, outside) = match menu {
            BarMenu::Speed => {
                let menu = widgets::popup_menu(
                    ctx,
                    Id::new("sb_sandbox_speed_menu"),
                    anchor,
                    MenuSide::Below,
                    Align::Min,
                    SPEED_MENU_WIDTH,
                    |ui| {
                        SPEED_LABELS.iter().enumerate().find_map(|(index, label)| {
                            widgets::MenuRow::new(label)
                                .selected(index == view.speed)
                                .dense()
                                .show(ui)
                                .clicked()
                                .then_some(index)
                        })
                    },
                );
                if let Some(speed) = menu.inner {
                    asked.push(SandboxCommand::SetSpeed(speed));
                    self.menu = None;
                }
                (menu.rect, menu.clicked_outside)
            }
            BarMenu::Save => {
                let menu = widgets::popup_menu(
                    ctx,
                    Id::new("sb_sandbox_save_menu"),
                    anchor,
                    MenuSide::Below,
                    Align::Max,
                    SAVE_MENU_WIDTH,
                    |ui| {
                        widgets::MenuRow::new(&tr!("sandbox.scenarioSaveAsNew", "Save as new"))
                            .show(ui)
                            .clicked()
                    },
                );
                if menu.inner {
                    self.ask_save(view, true, asked);
                }
                (menu.rect, menu.clicked_outside)
            }
            BarMenu::SaveFrom { as_new } => {
                let menu = widgets::popup_menu(
                    ctx,
                    Id::new("sb_sandbox_save_from"),
                    anchor,
                    MenuSide::Below,
                    Align::Max,
                    SAVE_CHOICE.x * 2.0 + SAVE_CHOICE_GAP + 24.0,
                    |ui| save_choices(ui, view),
                );
                if let Some(from) = menu.inner {
                    asked.push(SandboxCommand::SaveScenario { as_new, from });
                    self.menu = None;
                }
                (menu.rect, menu.clicked_outside)
            }
        };
        if outside && self.menu == Some(menu) {
            self.menu = None;
        }
        Some(rect)
    }
}

const SAVE_CHOICE_GAP: f32 = 8.0;

/// The two positions a save can be of once the game has run on from the setup: the setup, and the
/// moment it has reached. Returns the one picked.
fn save_choices(ui: &mut Ui, view: &SandboxView) -> Option<SaveFrom> {
    let mut picked = None;
    Frame::NONE.inner_margin(Margin::same(6)).show(ui, |ui| {
        ui.spacing_mut().item_spacing = vec2(SAVE_CHOICE_GAP, 8.0);
        ui.label(
            text::body(14.0, BodyWeight::Semibold)
                .job(&tr!("sandbox.saveFromTitle", "What should it start from?")),
        );
        ui.horizontal(|ui| {
            for (from, label, time, note) in [
                (
                    SaveFrom::Start,
                    tr!("sandbox.saveFromStart", "The start"),
                    clock_of_frames(0),
                    None,
                ),
                (
                    SaveFrom::Moment,
                    tr!("sandbox.saveFromMoment", "This moment"),
                    clock_text(view),
                    Some(tr!("sandbox.startFromHereNote", "Makes this moment 0:00.")),
                ),
            ] {
                let (rect, _) = ui.allocate_exact_size(SAVE_CHOICE, Sense::hover());
                let id = Id::new(("sb_sandbox_save_from", from == SaveFrom::Start));
                let response = ui.interact(rect, id, Sense::click());
                outline(ui, rect, false);
                let corner_radius = theme::radius(theme::RADIUS_CHIP);
                widgets::state_overlay(ui, &response, rect, corner_radius);
                widgets::focus_ring(ui, &response, rect, corner_radius);
                let clock = text::numeral(26.0).galley(ui, &time);
                let name = text::body(14.0, BodyWeight::Medium)
                    .with_color(match response.hovered() {
                        true => theme::TEXT_PRIMARY,
                        false => theme::TEXT_SECONDARY,
                    })
                    .galley(ui, &label);
                let height = clock.size().y + name.size().y;
                let top = rect.center().y - height * 0.5;
                let clock_height = clock.size().y;
                let x = |width: f32| rect.center().x - width * 0.5;
                let at = pos2(x(clock.size().x), top);
                text::paint(ui.painter(), at, clock);
                let at = pos2(x(name.size().x), top + clock_height);
                text::paint(ui.painter(), at, name);
                if let Some(note) = note {
                    hint(ui, &response, &label, Some(&note), &[]);
                }
                if response.clicked() {
                    picked = Some(from);
                }
            }
        });
    });
    picked
}

fn save_spec() -> text::TextSpec {
    text::button_label(13.0).with_letter_spacing(1.4)
}

/// How wide Save is: as wide as the longer of its two names, so it doesn't move as it saves.
fn save_width(ui: &Ui) -> f32 {
    [
        tr!("sandbox.saving", "Saving"),
        tr!("sandbox.scenarioSave", "Save"),
    ]
    .iter()
    .map(|label| save_spec().galley(ui, label).size().x)
    .fold(0.0, f32::max)
        + 20.0
}

fn play_spec() -> text::TextSpec {
    text::button_label(15.0).with_letter_spacing(1.4)
}

/// How wide Play is: as wide as the longer of its two names, so it doesn't move as it is pressed.
fn play_width(ui: &Ui) -> f32 {
    [tr!("sandbox.play", "Play"), tr!("sandbox.pause", "Pause")]
        .iter()
        .map(|label| play_spec().galley(ui, label).size().x)
        .fold(0.0, f32::max)
        + 44.0
}

fn clock_spec() -> text::TextSpec {
    text::numeral(24.0)
}

/// How wide the clock is: room for the longest time of its minutes, so it doesn't jitter.
fn clock_width(ui: &Ui, time: &str) -> f32 {
    let widest: String = time
        .chars()
        .map(|x| if x.is_ascii_digit() { '0' } else { x })
        .collect();
    clock_spec().galley(ui, &widest).size().x + 6.0
}

/// How long the game has run on from the setup, lit while it runs.
fn clock(ui: &mut Ui, view: &SandboxView, width: f32) {
    let (rect, response) = ui.allocate_exact_size(vec2(width, HEIGHT), Sense::hover());
    let color = match view.paused {
        true => theme::TEXT_PRIMARY,
        false => theme::TEXT_POSITIVE,
    };
    let galley = clock_spec().with_color(color).galley(ui, &clock_text(view));
    text::paint(ui.painter(), rect.center() - galley.size() * 0.5, galley);
    hint(ui, &response, &tr!("sandbox.clock", "Game time"), None, &[]);
}

/// What naming a chip adds to its width.
fn name_width(ui: &Ui, name: &str) -> f32 {
    let label = chip_label_spec().galley(ui, name).size().x;
    CHIP_PAD + ICON_SIZE + CHIP_GAP + label + CHIP_PAD - theme::HIT_PANEL
}

/// The outline of one of the bar's controls, lit in the kit's blue while it is on.
fn outline(ui: &Ui, rect: Rect, lit: bool) {
    let corner_radius = theme::radius(theme::RADIUS_CHIP);
    if lit {
        ui.painter()
            .rect_filled(rect, corner_radius, theme::alpha(BLUE60, 0.45));
    }
    let edge = match lit {
        true => BLUE80,
        false => theme::CHIP_STROKE,
    };
    ui.painter().add(Shape::rect_stroke(
        rect,
        corner_radius,
        Stroke::new(theme::HAIRLINE, edge),
        StrokeKind::Inside,
    ));
}

/// A plate button with a glyph before its name.
pub(super) fn plate_chip(
    ui: &mut Ui,
    icon: Icon,
    label: &str,
    size: Vec2,
    plate: ButtonPlate,
    enabled: bool,
) -> Response {
    let spec = match size.y >= HEIGHT {
        true => play_spec(),
        false => text::button_label(13.0).with_letter_spacing(1.2),
    };
    let response = ui
        .add_enabled_ui(enabled, |ui| {
            widgets::plate_button(ui, &spec, "", size, plate)
        })
        .inner;
    let color = match enabled {
        true => plate.label,
        false => theme::alpha(plate.label, theme::DISABLED_OPACITY),
    };
    let rect = response.rect;
    let glyph = 18.0;
    let galley = spec.galley(ui, label);
    let left = rect.center().x - (glyph + CHIP_GAP + galley.size().x) * 0.5;
    paint_icon(
        ui.painter(),
        pos2(left + glyph * 0.5, rect.center().y),
        glyph,
        icon,
        color,
    );
    text::paint_tinted(
        ui.painter(),
        pos2(
            left + glyph + CHIP_GAP,
            rect.center().y - galley.size().y * 0.5,
        ),
        galley,
        color,
    );
    response
}

/// The chevron beside Save that opens its menu.
fn chevron_button(ui: &mut Ui, open: bool) -> Response {
    let (rect, response) = ui.allocate_exact_size(vec2(CHEVRON_WIDTH, HEIGHT), Sense::click());
    if !ui.is_rect_visible(rect) {
        return response;
    }
    let corner_radius = theme::radius(theme::RADIUS_TIGHT);
    let enabled = ui.is_enabled();
    let edge = match (enabled, open) {
        (true, true) => BLUE80,
        (true, false) => theme::alpha(BLUE80, 0.7),
        (false, _) => theme::alpha(GREY_BLUE80, 0.3),
    };
    ui.painter().add(Shape::rect_stroke(
        rect,
        corner_radius,
        Stroke::new(theme::HAIRLINE, edge),
        StrokeKind::Inside,
    ));
    if enabled {
        widgets::state_overlay(ui, &response, rect, corner_radius);
        widgets::focus_ring(ui, &response, rect, corner_radius);
    }
    let color = match enabled {
        true => BLUE99,
        false => theme::TEXT_LABEL,
    };
    paint_chevron(ui, rect.center(), color);
    response
}

const CHEVRON_SIZE: Vec2 = vec2(10.0, 6.0);

fn paint_chevron(ui: &Ui, center: Pos2, color: Color32) {
    let chevron = Rect::from_center_size(center, CHEVRON_SIZE);
    ui.painter().add(Shape::line(
        vec![
            chevron.left_top() + vec2(0.7, 0.7),
            pos2(chevron.center().x, chevron.bottom() - 0.8),
            chevron.right_top() + vec2(-0.7, 0.7),
        ],
        Stroke::new(1.4, color),
    ));
}

/// One of the bar's chips.
pub(super) struct ChipSpec<'a> {
    icon: Icon,
    label: &'a str,
    compact: bool,
    enabled: bool,
    danger: bool,
    lit: bool,
}

impl<'a> ChipSpec<'a> {
    pub(super) fn new(icon: Icon, label: &'a str, compact: bool) -> ChipSpec<'a> {
        ChipSpec {
            icon,
            label,
            compact,
            enabled: true,
            danger: false,
            lit: false,
        }
    }

    pub(super) fn enabled(mut self, enabled: bool) -> Self {
        self.enabled = enabled;
        self
    }

    pub(super) fn danger(mut self) -> Self {
        self.danger = true;
        self
    }

    /// Lights the chip in the kit's blue: what it turns on is on, or it is the way on.
    pub(super) fn lit(mut self, lit: bool) -> Self {
        self.lit = lit;
        self
    }
}

/// The style of a chip's label.
fn chip_label_spec() -> text::TextSpec {
    text::body(12.5, BodyWeight::Medium).with_letter_spacing(0.8)
}

/// A chip: an outline holding a glyph, and a name where there is room for one. A disabled chip
/// still senses the pointer, so its card can say why.
pub(super) fn chip(ui: &mut Ui, spec: ChipSpec<'_>) -> Response {
    let gap = 6.0;
    let label = (!spec.compact).then(|| chip_label_spec().galley(ui, spec.label));
    let width = match &label {
        Some(label) => 12.0 + ICON_SIZE + gap + label.size().x + 12.0,
        None => theme::HIT_PANEL,
    };
    let sense = match spec.enabled {
        true => Sense::click(),
        false => Sense::hover(),
    };
    // The allocation is made inside the scope: a scope allocates its own rect in the bar, and one
    // left empty beside the chip would still take a gap of the bar's spacing.
    ui.scope(|ui| {
        let (rect, _) = ui.allocate_exact_size(vec2(width, theme::HIT_PANEL), Sense::hover());
        // Named for its glyph, which one chip of a bar has, so a press and its release are of one
        // chip whatever came or went beside it between them.
        let response = ui.interact(rect, Id::new(("sb_sandbox_chip", spec.icon)), sense);
        if !ui.is_rect_visible(rect) {
            return response;
        }
        if !spec.enabled {
            ui.multiply_opacity(theme::DISABLED_OPACITY);
        }
        let corner_radius = theme::radius(theme::RADIUS_CHIP);
        match spec.danger {
            true => {
                let edge = theme::alpha(theme::TEXT_NEGATIVE, 0.4);
                ui.painter().add(Shape::rect_stroke(
                    rect,
                    corner_radius,
                    Stroke::new(theme::HAIRLINE, edge),
                    StrokeKind::Inside,
                ));
            }
            false => outline(ui, rect, spec.lit),
        }
        if spec.enabled {
            widgets::state_overlay(ui, &response, rect, corner_radius);
            widgets::focus_ring(ui, &response, rect, corner_radius);
        }
        let color = if spec.danger {
            theme::TEXT_DANGER
        } else if spec.enabled && (spec.lit || response.hovered()) {
            theme::TEXT_PRIMARY
        } else {
            theme::TEXT_SECONDARY
        };
        let y = rect.center().y;
        match label {
            Some(label) => {
                let x = rect.left() + 12.0;
                paint_icon(
                    ui.painter(),
                    pos2(x + ICON_SIZE * 0.5, y),
                    ICON_SIZE,
                    spec.icon,
                    color,
                );
                text::paint_tinted(
                    ui.painter(),
                    pos2(x + ICON_SIZE + gap, y - label.size().y * 0.5),
                    label,
                    color,
                );
            }
            None => paint_icon(ui.painter(), rect.center(), ICON_SIZE, spec.icon, color),
        }
        response
    })
    .inner
}

/// A hairline standing between two groups of the bar's controls.
const DIVIDER_WIDTH: f32 = 3.0;

pub(super) fn divider(ui: &mut Ui) {
    let (rect, _) = ui.allocate_exact_size(vec2(DIVIDER_WIDTH, 24.0), Sense::hover());
    ui.painter().add(Shape::line_segment(
        [
            pos2(rect.center().x, rect.top()),
            pos2(rect.center().x, rect.bottom()),
        ],
        Stroke::new(theme::HAIRLINE, theme::TIER0_STROKE),
    ));
}

/// The name of the speed the game runs at.
fn speed_label(view: &SandboxView) -> &'static str {
    SPEED_LABELS[view.speed.min(SPEED_LABELS.len() - 1)]
}

/// The speed stepper of a run played back: the replay plate's double arrows either side of the
/// speed. Returns the speed the player stepped to.
pub(super) fn speed_stepper(ui: &mut Ui, view: &SandboxView) -> Option<usize> {
    let last = SPEED_LABELS.len() - 1;
    let speed = view.speed.min(last);
    let mut asked = None;
    ui.scope(|ui| {
        ui.spacing_mut().item_spacing.x = 4.0;
        let slower = speed_end(ui, SpeedArrow::Slower, view.can_change_speed && speed > 0);
        let (rung, _) = ui.allocate_exact_size(vec2(RUNG_WIDTH, theme::HIT_PANEL), Sense::hover());
        let spec = text::numeral(17.0);
        let galley = spec.galley(ui, speed_label(view));
        text::paint(ui.painter(), rung.center() - galley.size() * 0.5, galley);
        let faster = speed_end(
            ui,
            SpeedArrow::Faster,
            view.can_change_speed && speed < last,
        );
        let title = tr!("sandbox.speed", "Game speed");
        hint(
            ui,
            &slower,
            &title,
            Some(&tr!("sandbox.slower", "Slower")),
            &[],
        );
        hint(
            ui,
            &faster,
            &title,
            Some(&tr!("sandbox.faster", "Faster")),
            &[],
        );
        if slower.clicked() {
            asked = Some(speed - 1);
        }
        if faster.clicked() {
            asked = Some(speed + 1);
        }
    });
    asked
}

/// One end of the speed stepper.
fn speed_end(ui: &mut Ui, arrow: SpeedArrow, steps: bool) -> Response {
    ui.scope(|ui| {
        let sense = match steps {
            true => Sense::click(),
            false => Sense::hover(),
        };
        let (rect, response) = ui.allocate_exact_size(Vec2::splat(theme::HIT_PANEL), sense);
        if !ui.is_rect_visible(rect) {
            return response;
        }
        if !steps {
            ui.multiply_opacity(theme::DISABLED_OPACITY);
        }
        let corner_radius = theme::radius(theme::RADIUS_CHIP);
        ui.painter().add(Shape::rect_stroke(
            rect,
            corner_radius,
            Stroke::new(theme::HAIRLINE, theme::CHIP_STROKE),
            StrokeKind::Inside,
        ));
        if steps {
            widgets::state_overlay(ui, &response, rect, corner_radius);
            widgets::focus_ring(ui, &response, rect, corner_radius);
        }
        let color = match steps && response.hovered() {
            true => theme::TEXT_PRIMARY,
            false => theme::TEXT_SECONDARY,
        };
        let square = Rect::from_center_size(rect.center(), Vec2::splat(ARROW_SIZE));
        paint_speed_arrow(ui, square, arrow, color);
        response
    })
    .inner
}

/// What stands in for the bar while the controls are hidden: a reminder of the key that brings them
/// back, which brings them back when clicked as well. Returns where it is.
pub(super) fn hidden_bar(ctx: &Context, origin: Pos2, hidden: &mut bool) -> Rect {
    Area::new(Id::new("sb_sandbox_hidden"))
        .order(Order::Middle)
        .constrain(false)
        .fixed_pos(origin)
        .show(ctx, |ui| {
            let corner_radius = theme::radius(theme::RADIUS_PANEL);
            let frame = Frame::NONE
                .fill(theme::TIER0_FILL)
                .corner_radius(corner_radius)
                .shadow(PANEL_SHADOW)
                .inner_margin(Margin::symmetric(12, 8))
                .show(ui, |ui| {
                    row(ui, KEYCAP_ROW_HEIGHT, |ui| {
                        ui.spacing_mut().item_spacing.x = ITEM_GAP;
                        let (icon, _) =
                            ui.allocate_exact_size(Vec2::splat(ICON_SIZE), Sense::hover());
                        paint_icon(
                            ui.painter(),
                            icon.center(),
                            ICON_SIZE,
                            Icon::Hide,
                            theme::TEXT_DIM,
                        );
                        ui.label(
                            text::body(13.0, BodyWeight::Regular)
                                .with_color(theme::TEXT_SECONDARY)
                                .job(&tr!("sandbox.hidden", "Sandbox controls hidden")),
                        );
                        widgets::kbd(ui, HIDE_KEY);
                    });
                });
            let rect = frame.response.rect;
            ui.painter().add(Shape::rect_stroke(
                rect,
                corner_radius,
                Stroke::new(theme::HAIRLINE, theme::TIER0_STROKE),
                StrokeKind::Inside,
            ));
            let response = ui.interact(rect, Id::new("sb_sandbox_hidden_show"), Sense::click());
            widgets::state_overlay(ui, &response, rect, corner_radius);
            if response.clicked() {
                *hidden = false;
            }
            rect
        })
        .inner
}

#[cfg(test)]
mod test {
    use super::*;

    const WIDTHS: Widths = Widths {
        unnamed: 700.0,
        settings: 70.0,
        restart: 65.0,
        walls: 90.0,
        scenario: 120.0,
        scenario_short: 73.0,
        start_from_here: 110.0,
        step: 42.0,
        tight: 39.0,
    };

    #[test]
    fn names_go_the_least_needed_first_as_the_room_shrinks() {
        let all = WIDTHS.fit_ran_on(1200.0);
        assert!(all.settings && all.restart && all.walls && all.start_from_here);
        assert_eq!(all.scenario, Some(ScenarioName::Full));
        assert!(all.step);
        let some = WIDTHS.fit_ran_on(1090.0);
        assert!(!some.settings && some.restart && some.walls && some.scenario.is_some());
        let fewer = WIDTHS.fit_ran_on(1000.0);
        assert!(!fewer.restart && !fewer.walls && fewer.scenario.is_some());
        let one = WIDTHS.fit_ran_on(830.0);
        assert!(one.scenario.is_none() && one.start_from_here && one.step);
        assert_eq!(one.gap, ITEM_GAP);
    }

    #[test]
    fn the_gaps_close_after_every_name_and_the_step_goes_last() {
        let tight = WIDTHS.fit_ran_on(670.0);
        assert!(!tight.start_from_here && tight.step);
        assert_eq!(tight.gap, TIGHT_GAP);
        assert!(!WIDTHS.fit_ran_on(650.0).step);
    }

    #[test]
    fn the_setup_has_names_for_the_room_starting_from_here_would_take() {
        let on_setup = |room| WIDTHS.fit_setup(room, 42.0, WIDTHS.fit_ran_on(room));
        assert_eq!(on_setup(1000.0).scenario, Some(ScenarioName::Full));
        let narrow = on_setup(695.0);
        assert_eq!(narrow.scenario, Some(ScenarioName::Short));
        assert!(narrow.step && !narrow.walls);
        assert_eq!(on_setup(640.0).scenario, None);
    }
}
