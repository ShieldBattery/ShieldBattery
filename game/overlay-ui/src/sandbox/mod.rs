//! The controls of a sandbox game: one the local player starts from a map to try it out, alone or
//! against computers, with everything about the game theirs to change.
//!
//! The game runs at once with nothing but the bar up. Everything here works whether it is paused or
//! running.
//!
//! The bar along the top of the screen, between the network chip's corner and the resource readout,
//! runs the game and restarts it, puts the unit palette out and away, and opens the panel at the
//! right edge for the cheats. The palette is docked at the left edge: with a unit in hand a press on
//! the map places it, and with none the map is the game's own. While the palette is out, the panel
//! otherwise shows the units selected, to change or remove.
//!
//! Restarting goes back to the setup: the game as it stood at 0:00, or the moment the player made
//! the restart point since. What was changed after it is dropped.
//!
//! Everything the player asks for goes out as a [`SandboxCommand`]; what the game makes of it comes
//! back on a later frame's [`SandboxView`]. The shell owns a [`SandboxUi`], which keeps what is the
//! controls' own: the unit in hand, what the panel shows, what hangs open under the bar, the notice
//! up, and whether the whole thing is hidden.

mod bar;
pub(crate) mod icons;
mod inspector;
pub mod loading;
mod map;
mod palette;
mod placement;
mod settings;

use egui::epaint::Shadow;
use egui::{
    Align, Align2, Area, Color32, Context, Frame, Id, Layout, Margin, Order, Pos2, Rect, Response,
    Shape, Stroke, StrokeKind, Ui, pos2, vec2,
};

use crate::colors::{BLUE80, GREY_BLUE80};
use crate::kit::text::{self, BodyWeight};
use crate::kit::{motion, theme, widgets};
use crate::observer::ProductionIcon;
use crate::tr;
pub use bar::RESTART_KEY;
use bar::{BarLayout, BarMenu};
use palette::Palette;
pub use palette::{SpawnRace, spawn_units};
pub use placement::{BlockedTiles, BuildingRules, spawn_positions};
pub use settings::{Research, ResearchState, ResearchView, research_views};

/// The speeds the game can run at, slowest first, as the bar's stepper names them.
pub const SPEED_LABELS: [&str; 6] = ["×0.25", "×0.5", "×1", "×2", "×4", "×8"];

/// How many units one placement can make, as the palette's count steps through them.
pub const PLACE_COUNTS: [u8; 11] = [1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 24];

/// The amounts a player's minerals or gas step through.
pub const RESOURCE_STEPS: [u32; 12] = [
    0, 50, 100, 200, 300, 500, 1_000, 2_000, 5_000, 10_000, 20_000, 50_000,
];

/// The health a selection can be set to, in percent of its most.
pub const HEALTH_STEPS: [u8; 4] = [10, 25, 50, 100];

/// The keycap of the key that hides and shows the controls.
pub const HIDE_KEY: &str = "Scroll Lock";

/// The keycap of the key that pauses and resumes the game.
pub const PAUSE_KEY: &str = "Pause";

/// The room between controls in a row.
const ITEM_GAP: f32 = 8.0;

/// The room between the screen's edges and the panels docked at them.
const EDGE_GAP: f32 = 12.0;

/// The room between the bar and what stands under it.
const UNDER_BAR_GAP: f32 = 10.0;

/// Where the console's art starts, as a share of the screen's height.
const CONSOLE_TOP: f32 = 696.0 / 1080.0;

/// The player id the map's neutral units belong to.
pub const NEUTRAL_PLAYER: u8 = 11;

/// A cheat the player can turn on and off.
#[derive(Copy, Clone, PartialEq, Eq, Hash, Debug)]
pub enum Cheat {
    RevealMap,
    Invincible,
    FastBuild,
    NoSupplyLimit,
    NoTechRequirements,
    UnlimitedEnergy,
}

impl Cheat {
    pub const ALL: [Cheat; 6] = [
        Cheat::RevealMap,
        Cheat::Invincible,
        Cheat::FastBuild,
        Cheat::NoSupplyLimit,
        Cheat::NoTechRequirements,
        Cheat::UnlimitedEnergy,
    ];

    fn label(self) -> String {
        match self {
            Cheat::RevealMap => tr!("sandbox.cheatRevealMap", "Reveal map"),
            Cheat::Invincible => tr!("sandbox.cheatInvincible", "Invincible units"),
            Cheat::FastBuild => tr!("sandbox.cheatFastBuild", "Fast build"),
            Cheat::NoSupplyLimit => tr!("sandbox.cheatNoSupplyLimit", "No supply limit"),
            Cheat::NoTechRequirements => {
                tr!("sandbox.cheatNoTechRequirements", "No tech requirements")
            }
            Cheat::UnlimitedEnergy => tr!("sandbox.cheatUnlimitedEnergy", "Unlimited energy"),
        }
    }

    fn description(self) -> Option<String> {
        match self {
            Cheat::RevealMap => Some(tr!(
                "sandbox.cheatRevealMapDescription",
                "You see everything; other players' vision is unchanged"
            )),
            Cheat::Invincible => Some(tr!(
                "sandbox.cheatInvincibleDescription",
                "Your units take no damage"
            )),
            _ => None,
        }
    }
}

/// Where the game is.
#[derive(Copy, Clone, PartialEq, Eq, Debug, Default)]
pub enum Mode {
    /// On the setup, held still at 0:00.
    #[default]
    Setup,
    /// Run on from the setup, paused or not.
    Run,
}

/// Why the game can't go back to its setup.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum StateUnavailable {
    /// The map runs EUD triggers, which change memory no kept state covers.
    EudTriggers,
    /// The game can't for some other reason, such as a build of the game the DLL doesn't fully know.
    NotSupported,
}

/// Something the player asked of the sandbox game.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum SandboxCommand {
    /// Pause the game, or resume it: on the setup, run it from there.
    SetPaused(bool),
    /// Simulate one frame of a paused game.
    StepFrame,
    /// Run at the speed [`SPEED_LABELS`] names at this index.
    SetSpeed(usize),
    /// Go back to the setup, running on from it if the game was running.
    Restart,
    /// Stand the game on the setup again, paused.
    BackToSetup,
    /// Make the moment the game has reached the setup, and stand the game on it.
    StartFromHere,
    SetCheat {
        cheat: Cheat,
        on: bool,
    },
    /// Set one player's minerals and gas.
    SetResources {
        player: u8,
        minerals: u32,
        gas: u32,
    },
    /// Give one player this much of an upgrade or a technology.
    SetResearch {
        player: u8,
        research: Research,
        level: u8,
    },
    /// Make `count` units of `unit_id` for player `owner` around the map pixel `at`. Buildings are
    /// left out where the game's own rules allow none, unless they go `anywhere`.
    Spawn {
        unit_id: u16,
        owner: u8,
        count: u8,
        at: (i32, i32),
        anywhere: bool,
    },
    /// Remove the units the local player has selected.
    RemoveSelection,
    /// Set the selected units' health to this percent of their most.
    SetSelectionHealth(u8),
    /// Close the game.
    Leave,
}

/// One unit the palette can make, as the host names and draws it.
#[derive(Clone)]
pub struct SpawnUnitView {
    pub unit_id: u16,
    /// What the game calls it, in the game's language.
    pub name: String,
    pub icon: Option<ProductionIcon>,
    /// The box the game places it with, in map pixels.
    pub footprint: (u16, u16),
    pub is_building: bool,
}

/// One player of the game.
#[derive(Clone, Debug, PartialEq)]
pub struct PlayerView {
    pub id: u8,
    pub name: String,
    pub color: Color32,
    pub race: Option<SpawnRace>,
    /// Whether this is the person playing.
    pub you: bool,
    /// Whether this is a computer whose AI is off.
    pub ai_off: bool,
    pub minerals: u32,
    pub gas: u32,
    pub research: ResearchState,
}

/// What a unit is doing, as the order a player would have given it.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum OrderView {
    Idle,
    /// An order that is none of the others: training, building, casting.
    Busy,
    Move {
        x: i32,
        y: i32,
    },
    AttackMove {
        x: i32,
        y: i32,
    },
    Patrol {
        x: i32,
        y: i32,
    },
    Hold,
    Attack,
    GatherMinerals,
    GatherGas,
}

impl OrderView {
    fn text(self) -> String {
        match self {
            OrderView::Idle => tr!("sandbox.orderIdle", "Idle"),
            OrderView::Busy => tr!("sandbox.orderBusy", "Busy"),
            OrderView::Move { x, y } => {
                tr!("sandbox.orderMove", "Move to ({{x}}, {{y}})", x = x, y = y)
            }
            OrderView::AttackMove { x, y } => tr!(
                "sandbox.orderAttackMove",
                "Attack-move to ({{x}}, {{y}})",
                x = x,
                y = y
            ),
            OrderView::Patrol { x, y } => tr!(
                "sandbox.orderPatrol",
                "Patrol to ({{x}}, {{y}})",
                x = x,
                y = y
            ),
            OrderView::Hold => tr!("sandbox.orderHold", "Hold position"),
            OrderView::Attack => tr!("sandbox.orderAttack", "Attacking a unit"),
            OrderView::GatherMinerals => tr!("sandbox.orderGatherMinerals", "Gathering minerals"),
            OrderView::GatherGas => tr!("sandbox.orderGatherGas", "Gathering gas"),
        }
    }
}

/// The units the local player has selected.
#[derive(Clone)]
pub struct SelectionView {
    pub count: usize,
    /// The name of their kind, when they are all of one.
    pub name: Option<String>,
    pub icon: Option<ProductionIcon>,
    pub owner: u8,
    /// Their hit points together, and the most they can have together, in whole points: none for the
    /// map's minerals and gas.
    pub hit_points: u32,
    pub max_hit_points: u32,
    /// What the first of them is doing.
    pub order: Option<OrderView>,
}

/// The part of the map the overlay is drawn over.
#[derive(Copy, Clone, Debug, PartialEq)]
pub struct MapWindow {
    /// The map pixel at the screen's top-left corner.
    pub origin: (i32, i32),
    /// How many of the overlay's points one map pixel takes.
    pub points_per_pixel: f32,
}

impl MapWindow {
    /// The map pixel drawn at the point `at` of `screen`.
    pub fn to_map(self, screen: Rect, at: Pos2) -> (i32, i32) {
        let along = |origin: i32, points: f32| {
            (origin as f32 + points / self.points_per_pixel).round() as i32
        };
        (
            along(self.origin.0, at.x - screen.left()),
            along(self.origin.1, at.y - screen.top()),
        )
    }

    /// The point of `screen` the map pixel `at` is drawn at.
    pub fn to_screen(self, screen: Rect, at: (i32, i32)) -> Pos2 {
        screen.min
            + vec2((at.0 - self.origin.0) as f32, (at.1 - self.origin.1) as f32)
                * self.points_per_pixel
    }
}

/// What the host knows of the sandbox game this frame.
#[derive(Clone)]
pub struct SandboxView {
    pub mode: Mode,
    /// How many frames the game has run on from the setup.
    pub clock: u32,
    /// Whether going back to the setup would drop something changed since.
    pub edited: bool,
    pub paused: bool,
    /// Where on [`SPEED_LABELS`] the game runs.
    pub speed: usize,
    pub can_change_speed: bool,
    /// Why the game can't go back to its setup, or `None` where it can.
    pub state_unavailable: Option<StateUnavailable>,
    /// The cheats this game can turn on, and whether each is.
    pub cheats: Vec<(Cheat, bool)>,
    pub can_spawn: bool,
    pub can_remove: bool,
    /// The game's players, the person first.
    pub players: Vec<PlayerView>,
    /// The names and icons of the units the palette lists that the host could read.
    pub units: Vec<SpawnUnitView>,
    pub selection: Option<SelectionView>,
    pub map_name: String,
    pub map_window: MapWindow,
    /// The map's size, in map pixels.
    pub map_size: (u32, u32),
    /// The game's rules for where a building can go, or `None` where the host has none to ask and
    /// they go anywhere.
    pub building_rules: Option<BuildingRules>,
    /// What the race whose upgrades are listed can research (see [`SandboxUi::research_race`]).
    pub research: Vec<ResearchView>,
}

impl Default for SandboxView {
    fn default() -> SandboxView {
        SandboxView {
            mode: Mode::Setup,
            clock: 0,
            edited: false,
            paused: true,
            speed: 2,
            can_change_speed: true,
            state_unavailable: None,
            cheats: Vec::new(),
            can_spawn: true,
            can_remove: true,
            players: Vec::new(),
            units: Vec::new(),
            selection: None,
            map_name: String::new(),
            map_window: MapWindow {
                origin: (0, 0),
                points_per_pixel: 2.25,
            },
            map_size: (4096, 4096),
            building_rules: None,
            research: Vec::new(),
        }
    }
}

impl SandboxView {
    /// Whether the game has run on from its setup and can go back to it.
    pub(crate) fn can_go_back(&self) -> bool {
        self.mode == Mode::Run && self.state_unavailable.is_none()
    }

    fn unit(&self, unit_id: u16) -> Option<&SpawnUnitView> {
        self.units.iter().find(|unit| unit.unit_id == unit_id)
    }

    fn player(&self, id: u8) -> Option<&PlayerView> {
        self.players.iter().find(|player| player.id == id)
    }

    fn you(&self) -> Option<&PlayerView> {
        self.players.iter().find(|player| player.you)
    }

    /// The name the controls give player `id`.
    fn player_name(&self, id: u8) -> String {
        match self.player(id) {
            Some(player) => player.name.clone(),
            None if id == NEUTRAL_PLAYER => tr!("sandbox.ownerNeutral", "Neutral"),
            None => tr!("sandbox.ownerPlayer", "Player {{id}}", id = id + 1),
        }
    }

    /// The color the controls mark player `id` with.
    fn player_color(&self, id: u8) -> Color32 {
        self.player(id).map_or(GREY_BLUE80, |player| player.color)
    }
}

/// A notice under the bar.
#[derive(Clone, Debug)]
struct Toast {
    text: String,
    /// When it was first drawn, which is when its hold starts.
    since: Option<f64>,
}

/// How long a notice stays, in seconds.
const TOAST_SECS: f64 = 2.5;

/// The controls' own state, which the shell keeps across frames.
#[derive(Default)]
pub struct SandboxUi {
    hidden: bool,
    palette: Palette,
    /// Whether the panel is open on the cheats.
    cheats_open: bool,
    /// What hangs open under the bar.
    menu: Option<BarMenu>,
    toast: Option<Toast>,
    /// Commands asked for since the last frame by keys and menus, which the next frame sends.
    pub(crate) pending: Vec<SandboxCommand>,
    /// What the last frame was told, which keys pressed between frames act on.
    paused: bool,
    can_remove: bool,
    can_go_back: bool,
    /// Whether the moment reached was asked to be made the setup, whose notice goes up once the
    /// game stands on it.
    restart_point_asked: bool,
    /// What the settings keep of their own.
    settings: settings::SettingsUi,
}

/// What a frame of the controls produced.
#[derive(Default)]
pub struct SandboxFrame {
    pub commands: Vec<SandboxCommand>,
    /// The screen rects the controls own this frame.
    pub hit_rects: Vec<Rect>,
    /// Those of them that take the mouse wheel as well as the pointer.
    pub wheel_rects: Vec<Rect>,
}

impl SandboxUi {
    /// Asks for `command`, which goes out with the next frame.
    pub fn issue(&mut self, command: SandboxCommand) {
        self.pending.push(command);
    }

    /// Hides the controls, or shows them again.
    pub fn toggle_hidden(&mut self) {
        self.hidden = !self.hidden;
        if self.hidden {
            self.palette.unit = None;
            self.menu = None;
        }
    }

    pub fn is_hidden(&self) -> bool {
        self.hidden
    }

    /// Pauses the game, or resumes it, as the Pause key does.
    pub fn toggle_paused(&mut self) {
        self.issue(SandboxCommand::SetPaused(!self.paused));
    }

    /// Goes back to the setup, where there is one to go back to, as [`RESTART_KEY`] does: with the
    /// controls hidden as well.
    pub fn restart_key(&mut self) {
        if self.can_go_back {
            self.issue(SandboxCommand::Restart);
        }
    }

    /// Removes the local player's selected units, as Delete does, returning whether it could.
    pub fn remove_selection(&mut self) -> bool {
        if !self.can_remove || self.hidden {
            return false;
        }
        self.issue(SandboxCommand::RemoveSelection);
        true
    }

    /// Lets go of whatever `Esc` lets go of first: what hangs open under the bar, then the unit in
    /// hand, then the cheats. Returns whether there was anything.
    pub fn escape(&mut self) -> bool {
        if self.menu.take().is_some() {
            return true;
        }
        if self.hidden {
            return false;
        }
        if self.palette.unit.take().is_some() {
            return true;
        }
        std::mem::take(&mut self.cheats_open)
    }

    /// Opens the panel on the cheats, or closes it.
    pub fn show_cheats(&mut self, open: bool) {
        self.cheats_open = open;
        self.menu = None;
    }

    /// Takes `count` of a unit in hand to place, as a click on its tile would, the palette listing
    /// its race, or with `None` lets go of the one in hand.
    pub fn take_in_hand(&mut self, unit: Option<(u16, u8)>) {
        self.palette.unit = unit.map(|x| x.0);
        let Some((unit_id, count)) = unit else {
            return;
        };
        self.palette.race = SpawnRace::ALL.into_iter().find(|&race| {
            [false, true]
                .into_iter()
                .any(|buildings| palette::roster(race, buildings).contains(&unit_id))
        });
        self.palette.count = PLACE_COUNTS
            .iter()
            .position(|&x| x >= count)
            .unwrap_or(PLACE_COUNTS.len() - 1);
    }

    /// Opens the bar's menu of what is needed now and then, as a click on it would.
    pub fn open_more(&mut self) {
        self.menu = Some(BarMenu::More);
    }

    /// Puts the unit palette out, or away.
    pub fn set_palette_out(&mut self, out: bool) {
        self.palette.set_out(out);
    }

    /// Lists a player's upgrades of `race` in the settings, as opening them there would.
    pub fn show_research(&mut self, player: u8, race: SpawnRace) {
        self.show_cheats(true);
        self.settings.research = Some((player, race));
    }

    /// The race whose upgrades are listed, which is when the host has to say what they are.
    pub fn research_race(&self) -> Option<SpawnRace> {
        let research = self.settings.research?;
        (self.cheats_open && !self.hidden).then_some(research.1)
    }

    fn remember(&mut self, view: &SandboxView) {
        self.paused = view.paused;
        self.can_remove = view.can_remove;
        self.can_go_back = view.can_go_back();
        if !view.can_spawn {
            self.palette.unit = None;
        }
        if self.restart_point_asked && view.mode == Mode::Setup {
            self.restart_point_asked = false;
            self.toast = Some(Toast {
                text: tr!("sandbox.restartPointSet", "Restart now comes back here."),
                since: None,
            });
        }
    }

    /// Draws the controls for one frame. `minimap` is where the game's minimap is on screen, if the
    /// host knows, which the unit palette stands above.
    pub fn frame(
        &mut self,
        ctx: &Context,
        view: &SandboxView,
        minimap: Option<Rect>,
    ) -> SandboxFrame {
        self.remember(view);
        let mut out = SandboxFrame::default();
        let screen = ctx.viewport_rect();
        let layout = BarLayout::for_screen(screen);
        if self.hidden {
            out.hit_rects
                .push(bar::hidden_bar(ctx, layout.origin, &mut self.hidden));
            self.toast = None;
            out.commands = std::mem::take(&mut self.pending);
            return out;
        }
        let mut asked = Vec::new();
        let bar = self.draw_bar(ctx, view, &layout, &mut asked);
        out.hit_rects.push(bar.bar);
        out.hit_rects
            .extend(self.bar_menu(ctx, view, &bar, &mut asked));
        let top = bar.bar.bottom() + UNDER_BAR_GAP;
        let mut toast_left = bar.bar.left();
        if view.can_spawn && self.palette.is_out() {
            let palette = self.draw_palette(ctx, view, screen, top, minimap);
            toast_left = palette.right() + UNDER_BAR_GAP;
            out.hit_rects.push(palette);
            out.wheel_rects.push(palette);
        }
        if let Some(panel) = inspector::draw(ctx, self, view, screen, &mut asked) {
            out.hit_rects.push(panel);
            out.wheel_rects.push(panel);
        }
        if let Some(unit_id) = self.palette.unit {
            let outcome = map::armed_layer(ctx, view, &mut self.palette, unit_id);
            out.hit_rects.push(outcome.hit_rect);
            out.wheel_rects.push(outcome.hit_rect);
            if !outcome.commands.is_empty() {
                self.palette.note_placed(unit_id);
            }
            asked.extend(outcome.commands);
            if outcome.disarm {
                self.palette.unit = None;
            }
        }
        self.draw_toast(ctx, pos2(toast_left, top));
        self.pending.append(&mut asked);
        out.commands = std::mem::take(&mut self.pending);
        out
    }

    /// Draws the notice up, if one is, with its corner at `at`. It takes no input.
    fn draw_toast(&mut self, ctx: &Context, at: Pos2) {
        let Some(toast) = self.toast.as_mut() else {
            return;
        };
        let now = ctx.input(|input| input.time);
        let since = *toast.since.get_or_insert(now);
        let remaining = TOAST_SECS - (now - since);
        if remaining > 0.0 {
            ctx.request_repaint_after_secs(remaining as f32);
        }
        let area = Area::new(Id::new("sb_sandbox_toast"))
            .order(Order::Middle)
            .interactable(false)
            .constrain(false)
            .pivot(Align2::LEFT_TOP)
            .fixed_pos(at);
        let text_spec = text::body(15.0, BodyWeight::Semibold);
        let text = toast.text.clone();
        let shown = motion::presence_area(
            ctx,
            Id::new("sb_sandbox_toast_presence"),
            remaining > 0.0,
            area,
            |ui| {
                ui.style_mut().wrap_mode = Some(egui::TextWrapMode::Extend);
                let corner_radius = theme::radius(theme::RADIUS_PANEL);
                let frame = Frame::NONE
                    .fill(theme::alpha(crate::colors::BLUE10, 0.86))
                    .corner_radius(corner_radius)
                    .inner_margin(Margin::symmetric(16, 8))
                    .show(ui, |ui| {
                        ui.label(text_spec.job(&text));
                    });
                ui.painter().add(Shape::rect_stroke(
                    frame.response.rect,
                    corner_radius,
                    Stroke::new(theme::HAIRLINE, theme::alpha(BLUE80, 0.5)),
                    StrokeKind::Inside,
                ));
                frame.response.rect
            },
        );
        if shown.is_none() {
            self.toast = None;
        }
    }
}

/// The ambient panels' shadow.
const PANEL_SHADOW: Shadow = Shadow {
    offset: [0, 2],
    blur: 10,
    spread: 0,
    color: Color32::from_black_alpha(89),
};

/// The card naming a control, while the pointer rests on it.
fn hint(ui: &Ui, response: &Response, title: &str, note: Option<&str>, keycaps: &[&str]) {
    if let Some(pointer) = ui.ctx().pointer_hover_pos() {
        hint_at(ui, response, pointer, title, note, keycaps);
    }
}

/// [`hint`], with its card below and right of `at` instead of the pointer.
fn hint_at(
    ui: &Ui,
    response: &Response,
    at: Pos2,
    title: &str,
    note: Option<&str>,
    keycaps: &[&str],
) {
    // A control's hint stays away from a click on it until the pointer leaves: what the click did
    // is what the player looks at next.
    let quiet = response.id.with("sb_sandbox_hint_quiet");
    if !response.hovered() {
        ui.ctx().data_mut(|data| data.remove::<bool>(quiet));
        return;
    }
    if response.clicked() {
        ui.ctx().data_mut(|data| data.insert_temp(quiet, true));
    }
    if ui
        .ctx()
        .data(|data| data.get_temp::<bool>(quiet))
        .unwrap_or(false)
    {
        return;
    }
    widgets::tooltip(ui.ctx(), Id::new("sb_sandbox_hint"), at, |ui| {
        widgets::hint_card(ui, title, note, keycaps)
    });
}

/// Lays out `add` left to right, centered on a row `height` tall that is as wide as what it adds,
/// or as the space left when it ends right to left. A row laid out in an [`Area`] has to be given
/// its height: the area's space runs to the bottom of the screen, and a row centered in all of it
/// would stand in the middle of the screen.
pub(crate) fn row<R>(ui: &mut Ui, height: f32, add: impl FnOnce(&mut Ui) -> R) -> R {
    ui.allocate_ui_with_layout(
        vec2(ui.available_width(), height),
        Layout::left_to_right(Align::Center),
        add,
    )
    .inner
}

/// `value` with its thousands grouped, as the starting conditions name amounts.
fn thousands(value: u32) -> String {
    let digits = value.to_string();
    let mut out = String::new();
    for (index, digit) in digits.chars().enumerate() {
        if index > 0 && (digits.len() - index).is_multiple_of(3) {
            out.push(',');
        }
        out.push(digit);
    }
    out
}

#[cfg(test)]
mod tests;
