//! The controls of a sandbox game: one the local player starts from a map to try it out, alone or
//! against computers, with everything about the game theirs to change.
//!
//! The game runs at once with nothing but the bar up. Everything here works whether it is paused or
//! running.
//!
//! The bar along the top of the screen, between the network chip's corner and the resource readout,
//! runs the game and restarts it, puts the unit palette out and away, picks up the remover, and
//! opens the cheats at the right edge. The palette is docked at the left edge: with a unit in hand
//! a press on the map places it, with the remover in hand it removes what is there, and with
//! nothing in hand the map is the game's own. While the palette is out, a strip over the console
//! changes the units selected. What workers bring in can be written over the map, beside anything
//! else.
//!
//! Restarting goes back to the setup: the game as it stood at 0:00, or the moment the player made
//! the restart point since, at the time the clock said then. What was changed after it is dropped.
//!
//! While the map file has changed in a way the running game can't take on, a second bar under the
//! first says so and starts the game again on it. What any other save did is a notice under the bar,
//! which waits for the player to come back from the map editor.
//!
//! What a map's bases can give at best has to be measured, which takes the PC a while. A bar under
//! the first one asks before that is done, and shows how far it is.
//!
//! Everything the player asks for goes out as a [`SandboxCommand`]; what the game makes of it comes
//! back on a later frame's [`SandboxView`]. The shell owns a [`SandboxUi`], which keeps what is the
//! controls' own: what is in hand, which panels are open and what they are on, the menu that hangs
//! open, the notice up, and whether the whole thing is hidden.

mod bar;
mod cheats;
mod controls;
pub(crate) mod icons;
pub mod loading;
mod map;
mod map_changed;
mod measure;
mod mining;
mod palette;
mod placement;
mod removal;
mod research;
mod sides;
mod strip;

use egui::epaint::Shadow;
use egui::{
    Align, Align2, Area, Color32, Context, Frame, Id, Key, Layout, Margin, Order, Pos2, Rect,
    Response, Shape, Stroke, StrokeKind, Ui, pos2, vec2,
};

use crate::colors::{BLUE80, GREY_BLUE80};
use crate::kit::text::{self, BodyWeight};
use crate::kit::{motion, theme, widgets};
use crate::observer::ProductionIcon;
use crate::tr;
use bar::{BarLayout, Menu};
use cheats::CheatsUi;
use palette::Palette;
pub use palette::{SpawnRace, resources_when_new, spawn_units};
pub use placement::{BlockedTiles, BuildingRules, spawn_positions};
use removal::RemovalUi;
pub use research::{
    Research, ResearchState, ResearchView, SelectedUpgradeView, all_research, research_views,
};
use sides::Side;

/// The speeds the game can run at, slowest first, as the bar's stepper names them.
pub const SPEED_LABELS: [&str; 6] = ["×0.25", "×0.5", "×1", "×2", "×4", "×8"];

/// How many units one placement can make, as the palette's count steps through them.
pub const PLACE_COUNTS: [u8; 11] = [1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 24];

/// The amounts that can be added to a player's minerals and gas.
pub const RESOURCE_AMOUNTS: [u32; 3] = [1_000, 10_000, 100_000];

/// The controls' keys: a row of them the game has no use for, in the order of what they do on the
/// bar (see [`SandboxUi::key_pressed`]).
const PAUSE_KEY: &str = "F6";
const RESTART_KEY: &str = "F7";
const ADD_KEY: &str = "F8";
const CHEATS_KEY: &str = "F9";

/// The room between controls in a row.
const ITEM_GAP: f32 = 8.0;

/// The room between the screen's edges and the panels docked at them.
const EDGE_GAP: f32 = 12.0;

/// The room between the bar and what stands under it.
const UNDER_BAR_GAP: f32 = 10.0;

/// Where the buttons over the console's minimap start, as a share of the screen's height.
const CONSOLE_TOP: f32 = 722.0 / 1080.0;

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
            Cheat::Invincible => tr!("sandbox.cheatInvincible", "You're invincible"),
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

    /// Whether the game gives every player what it gives, rather than only the person.
    fn helps_everyone(self) -> bool {
        match self {
            Cheat::RevealMap | Cheat::Invincible => false,
            Cheat::FastBuild
            | Cheat::NoSupplyLimit
            | Cheat::NoTechRequirements
            | Cheat::UnlimitedEnergy => true,
        }
    }
}

/// The time the clock says `frames` into the game.
fn clock_text(frames: u32) -> String {
    // A frame of game time is 42 ms.
    let seconds = u64::from(frames) * 42 / 1000;
    format!("{}:{:02}", seconds / 60, seconds % 60)
}

/// Where the game is.
#[derive(Copy, Clone, PartialEq, Eq, Debug, Default)]
pub enum Mode {
    /// On the setup, held still.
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
    /// Add this much to one player's minerals and to their gas.
    AddResources {
        player: u8,
        amount: u32,
    },
    /// Put one player's minerals and gas back to what they started the game with.
    ResetResources {
        player: u8,
    },
    /// Give one player this much of an upgrade or a technology.
    SetResearch {
        player: u8,
        research: Research,
        level: u8,
    },
    /// Give one player every upgrade and technology of all three races at its highest level.
    MaxOutResearch {
        player: u8,
    },
    /// Put one player's upgrades and technologies back to what they started the game with.
    ResetResearch {
        player: u8,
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
    /// Remove the unit with this id (see [`MapUnitView::id`]).
    Remove(u32),
    /// Remove the units the local player has selected.
    RemoveSelection,
    /// Set the selected units' health to this percent of their most.
    SetSelectionHealth(u8),
    /// Set the shields of the selected units that have any to this percent of their most.
    SetSelectionShields(u8),
    /// Set the selected casters' energy to this percent of their most.
    SetSelectionEnergy(u8),
    /// Set the level of an upgrade of the selected units' own, those it does something for.
    SetSelectionUpgrade {
        upgrade: u8,
        level: u8,
    },
    /// Set what the selected mineral fields and geysers hold.
    SetSelectionResources(u16),
    /// Give the selected units to player `to`.
    GiveSelection {
        to: u8,
    },
    /// Write what workers bring in over the map, or take it off (see [`SandboxView::mining`]).
    ShowMining(bool),
    /// Measure what the map's bases can give at best, starting with the one nearest the map pixel
    /// `near` (see [`MiningView::measure`]).
    MeasureMining {
        near: (i32, i32),
    },
    /// Stop that, keeping what was measured.
    StopMeasuring,
    /// Start the game again on its map file, which changed (see [`SandboxView::map_changed`]).
    ReloadMap,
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
    pub minerals: u32,
    pub gas: u32,
    pub research: ResearchState,
}

/// The units the local player has selected.
#[derive(Clone, Debug, PartialEq)]
pub struct SelectionView {
    pub count: usize,
    /// The kinds they are of, by unit id, and how many there are of each.
    pub kinds: Vec<(u16, u8)>,
    pub owner: u8,
    /// Their hit points together, and the most they can have together, in whole points: none for the
    /// map's minerals and gas.
    pub hit_points: u32,
    pub max_hit_points: u32,
    /// The shields those among them that have any hold together and the most they can hold, in whole
    /// points, or `None` with none that do.
    pub shields: Option<(u32, u32)>,
    /// The energy the casters among them have together and the most they can have, in whole points,
    /// or `None` with no caster among them.
    pub energy: Option<(u32, u32)>,
    /// The upgrades that do something for any of them, each of which a unit can have at another
    /// level than its owner.
    pub upgrades: Vec<SelectedUpgradeView>,
    /// What is left in the first of them, for mineral fields and geysers.
    pub resources: Option<u32>,
}

/// A unit on the map the remover can take off it.
#[derive(Copy, Clone, Debug, PartialEq)]
pub struct MapUnitView {
    /// What the host tells it by.
    pub id: u32,
    /// The left, top, right and bottom map pixels of its box.
    pub area: [i32; 4],
    /// Whether it is a mineral field or a geyser nobody has built on.
    pub is_resource: bool,
}

/// What workers bring in, a minute, and what they could.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct MiningView {
    /// The mineral fields, geysers and gas buildings there is something to say of.
    pub fields: Vec<FieldView>,
    /// The bases there is something to say of.
    pub bases: Vec<BaseView>,
    /// Where to send the selected worker to its mineral field from, where that makes a difference.
    pub best_spots: Option<BestSpotsView>,
    /// Where a building has the selected geyser give more, where there is such a place.
    pub gas_spot: Option<GasSpotView>,
    /// When to press Return Cargo for the selected worker, where that gains enough.
    pub timed_return: Option<TimedReturnView>,
    /// The key Return Cargo is on, as it is written.
    pub return_key: String,
    /// Whether the bases are being measured, unless there is nothing to measure.
    pub measure: Option<MeasureView>,
}

/// A mineral field, a geyser or a gas building, and what it gives.
#[derive(Copy, Clone, Debug, PartialEq)]
pub struct FieldView {
    /// The left, top, right and bottom map pixels of its box.
    pub area: [i32; 4],
    pub rate: FieldRate,
    /// What one worker gets from it with Return Cargo pressed on every trip, where that gains enough.
    pub with_return: Option<u32>,
}

/// What a mineral field or a geyser gives a minute.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum FieldRate {
    /// It is being measured.
    Pending,
    /// What one worker would get from a mineral field nobody mines yet.
    Minerals(Ahead),
    /// What workers get from a mineral field, and the most the one mining it could, if that is
    /// known.
    MineralsMined { per_minute: u32, best: Option<u32> },
    /// What three workers would get from a geyser nobody mines yet, and four, if that is more.
    Gas { three: u32, four: Option<u32> },
    /// What workers get from a gas building.
    GasMined(u32),
}

/// What workers would bring in, before any does.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct Ahead {
    /// Each sent to its mineral field straight from the town hall.
    pub straight: u32,
    /// Each sent there from the best spot, where that makes a difference.
    pub best: Option<u32>,
}

/// A base, and what is brought to its town hall of each resource, or would be.
#[derive(Copy, Clone, Debug, PartialEq)]
pub struct BaseView {
    /// The left, top, right and bottom map pixels of the town hall, or of where it would go.
    pub area: [i32; 4],
    pub minerals: Option<BaseMinerals>,
    pub gas: Option<u32>,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum BaseMinerals {
    /// What this many workers, one on each mineral field, would bring in.
    Ahead {
        workers: u32,
        rate: Ahead,
    },
    Mined(u32),
}

/// The spots a worker mines its field the fastest from.
#[derive(Clone, Debug, PartialEq)]
pub struct BestSpotsView {
    /// The map pixels to send it from, [`SPOT_SIZE`] apart.
    pub spots: Vec<(i32, i32)>,
    pub per_minute: u32,
}

/// When to press Return Cargo for a worker on its way back from its mineral field, and what that
/// does.
#[derive(Clone, Debug, PartialEq)]
pub struct TimedReturnView {
    /// The map pixels it walks over then, from the mineral field to the town hall.
    pub walk: Vec<(i32, i32)>,
    /// Those it walks over when it is left alone.
    pub walk_alone: Vec<(i32, i32)>,
    /// Those it is at while the key is to be pressed.
    pub press_at: Vec<(i32, i32)>,
    /// From when to when that is, in seconds after the worker has its cargo.
    pub press_after: (f32, f32),
}

/// A place for a building beside a geyser.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct GasSpotView {
    /// The building, one of [`SandboxView::units`].
    pub unit_id: u16,
    /// The map pixel its center goes at.
    pub position: (i32, i32),
    /// The map pixel the center of the geyser is at.
    pub geyser: (i32, i32),
    /// What the geyser gives with it there and three workers.
    pub per_minute: u32,
}

/// How far apart, in map pixels, the spots a worker can be sent from are tried.
pub const SPOT_SIZE: i32 = 8;

/// What becomes of the bases of the map that aren't measured.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum MeasureView {
    /// Nothing measures them until the person asks for it.
    Offered,
    Running {
        finished_bases: u32,
        total_bases: u32,
    },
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

/// What a save of the map file did to the game.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct MapSave {
    /// Tells this save from the ones before it.
    pub number: u32,
    /// Whether the game changed with the file, rather than having no use for what is new in it.
    pub updated: bool,
}

/// What the host knows of the sandbox game this frame.
#[derive(Clone)]
pub struct SandboxView {
    pub mode: Mode,
    /// How many frames into the game it is.
    pub clock: u32,
    /// How many frames into the game its setup is, which is where it goes back to.
    pub setup_clock: u32,
    /// Whether going back to the setup would drop something changed since.
    pub edited: bool,
    /// Whether the map file changed in a way the running game can't take on, and it is on the
    /// person to start the game again on it.
    pub map_changed: bool,
    /// The last save of the map file, unless the game has yet to start again on it.
    pub map_save: Option<MapSave>,
    /// Whether the game's window is the one in front.
    pub in_front: bool,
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
    pub can_give: bool,
    /// The game's players, the person first.
    pub players: Vec<PlayerView>,
    /// The names and icons of the units the palette lists that the host could read.
    pub units: Vec<SpawnUnitView>,
    pub selection: Option<SelectionView>,
    /// The units the remover can take off the map, which are only asked for while it is in hand
    /// (see [`SandboxUi::is_removing`]).
    pub units_on_map: Vec<MapUnitView>,
    /// What workers bring in, while the player has it shown.
    pub mining: Option<MiningView>,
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
            setup_clock: 0,
            edited: false,
            map_changed: false,
            map_save: None,
            in_front: true,
            paused: true,
            speed: 2,
            can_change_speed: true,
            state_unavailable: None,
            cheats: Vec::new(),
            can_spawn: true,
            can_remove: true,
            can_give: true,
            players: Vec::new(),
            units: Vec::new(),
            selection: None,
            units_on_map: Vec::new(),
            mining: None,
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

    /// The time the clock says on the setup.
    pub(crate) fn setup_time(&self) -> String {
        clock_text(self.setup_clock)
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

    /// Everyone in the game but the person.
    fn enemies(&self) -> impl Iterator<Item = &PlayerView> {
        self.players.iter().filter(|player| !player.you)
    }

    /// What the controls call player `id` as the owner of something.
    fn owner_label(&self, id: u8) -> String {
        match self.player(id) {
            Some(player) if player.you => tr!("sandbox.you", "You"),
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

/// What a notice under the bar says.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
enum Notice {
    RestartPointSet,
    /// The game changed with its map file.
    MapUpdated,
    /// The map file was saved with nothing new for the game.
    NothingToUpdate,
}

impl Notice {
    fn text(self) -> String {
        match self {
            Notice::RestartPointSet => {
                tr!("sandbox.restartPointSet", "Restart now comes back here.")
            }
            Notice::MapUpdated => tr!("sandbox.mapUpdated", "Map updated"),
            Notice::NothingToUpdate => {
                tr!("sandbox.mapNothingToUpdate", "Map saved, nothing to update")
            }
        }
    }

    fn is_of_map(self) -> bool {
        matches!(self, Notice::MapUpdated | Notice::NothingToUpdate)
    }
}

/// A notice under the bar.
#[derive(Clone, Debug)]
struct Toast {
    notice: Notice,
    /// Since when it has been drawn with the game's window in front, which is what its hold counts.
    since: Option<f64>,
}

impl Toast {
    fn new(notice: Notice) -> Toast {
        Toast {
            notice,
            since: None,
        }
    }
}

/// How long a notice stays, in seconds.
const TOAST_SECS: f64 = 3.0;

/// What a press on the map uses.
#[derive(Clone, PartialEq, Eq, Debug)]
enum Hand {
    /// A unit to place, as many at once as the palette counts.
    Unit(u16),
    /// Units of several kinds to place together, and how many there are of each.
    Copies(Vec<(u16, u8)>),
    /// The remover, which takes units off the map.
    Remover,
}

/// The controls' own state, which the shell keeps across frames.
#[derive(Default)]
pub struct SandboxUi {
    hidden: bool,
    palette: Palette,
    /// What is in hand, which is what the map is for while something is.
    hand: Option<Hand>,
    removal: RemovalUi,
    cheats_open: bool,
    cheats: CheatsUi,
    /// The menu that hangs open.
    menu: Option<Menu>,
    toast: Option<Toast>,
    /// The save of the map file last told of.
    map_save: Option<MapSave>,
    /// Commands asked for since the last frame by keys and menus, which the next frame sends.
    pub(crate) pending: Vec<SandboxCommand>,
    /// What the last frame was told, which keys pressed between frames act on.
    paused: bool,
    can_spawn: bool,
    can_remove: bool,
    can_go_back: bool,
    /// Whether the moment reached was asked to be made the setup, whose notice goes up once the
    /// game stands on it.
    restart_point_asked: bool,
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

    /// Hides the controls, letting go of whatever is in hand.
    pub fn hide(&mut self) {
        self.hidden = true;
        self.menu = None;
        self.let_go();
    }

    /// Brings the controls back.
    pub fn show(&mut self) {
        self.hidden = false;
    }

    pub fn is_hidden(&self) -> bool {
        self.hidden
    }

    /// Does what `key` does, returning whether it is one of the controls' own. With the controls
    /// hidden the game still pauses and restarts, and what opens a panel brings them back.
    pub fn key_pressed(&mut self, key: Key) -> bool {
        match key {
            Key::F6 => self.toggle_paused(),
            Key::F7 => {
                if self.can_go_back {
                    self.issue(SandboxCommand::Restart);
                }
            }
            Key::F8 => {
                let out = self.hidden || !self.palette.is_out();
                self.show();
                self.set_palette_out(out && self.can_spawn);
            }
            Key::F9 => {
                let open = self.hidden || !self.cheats_open;
                self.show();
                self.show_cheats(open);
            }
            Key::Delete => return self.remove_selection(),
            _ => return false,
        }
        true
    }

    /// Pauses the game, or resumes it.
    pub fn toggle_paused(&mut self) {
        self.issue(SandboxCommand::SetPaused(!self.paused));
    }

    /// Removes the local player's selected units, returning whether it could.
    fn remove_selection(&mut self) -> bool {
        if !self.can_remove || self.hidden {
            return false;
        }
        self.issue(SandboxCommand::RemoveSelection);
        true
    }

    /// Lets go of whatever `Esc` lets go of first: the menu that hangs open, then what is in hand,
    /// then the cheats, then the palette. Returns whether there was anything.
    pub fn escape(&mut self) -> bool {
        if self.menu.take().is_some() {
            return true;
        }
        if self.hidden {
            return false;
        }
        if self.hand.is_some() {
            self.let_go();
            return true;
        }
        if std::mem::take(&mut self.cheats_open) {
            return true;
        }
        let out = self.palette.is_out();
        self.palette.set_out(false);
        out
    }

    /// Takes `hand` in hand, instead of whatever was.
    fn hold(&mut self, hand: Hand) {
        self.let_go();
        self.menu = None;
        self.hand = Some(hand);
    }

    /// Lets go of whatever is in hand.
    fn let_go(&mut self) {
        self.hand = None;
        self.removal.cancel();
    }

    /// Opens the cheats, or closes them.
    pub fn show_cheats(&mut self, open: bool) {
        self.cheats_open = open;
        self.menu = None;
    }

    /// Takes `count` of a unit in hand to place, as a click on its tile would, the palette listing
    /// it, or with `None` lets go of what is in hand.
    pub fn take_in_hand(&mut self, unit: Option<(u16, u8)>) {
        let Some((unit_id, count)) = unit else {
            self.let_go();
            return;
        };
        self.palette.list(unit_id);
        self.palette.set_count(count);
        self.hold(Hand::Unit(unit_id));
    }

    /// Takes the remover in hand, as a click on it would.
    pub fn take_remover(&mut self) {
        self.hold(Hand::Remover);
    }

    /// Whether the remover is in hand, which is when the host has to say what is on the map (see
    /// [`SandboxView::units_on_map`]).
    pub fn is_removing(&self) -> bool {
        !self.hidden && self.hand == Some(Hand::Remover)
    }

    /// Opens the bar's menu of what is needed now and then, as a click on it would.
    pub fn open_more(&mut self) {
        self.menu = Some(Menu::More);
    }

    /// Opens the upgrades of the units selected, as a click on it would.
    pub fn open_unit_upgrades(&mut self) {
        self.menu = Some(Menu::Upgrades);
    }

    /// Opens the menu of whom to give the units selected to, as a click on it would.
    pub fn open_give(&mut self) {
        self.menu = Some(Menu::GiveTo);
    }

    /// Puts the unit palette out, or away with whatever was in hand to place.
    pub fn set_palette_out(&mut self, out: bool) {
        self.palette.set_out(out);
        self.menu = None;
        if !out && self.hand != Some(Hand::Remover) {
            self.let_go();
        }
    }

    /// Has the palette make units for player `owner`, whose race it lists.
    pub fn place_for(&mut self, owner: u8, view: &SandboxView) {
        match view.player(owner) {
            Some(player) if player.you => self.palette.pick_side(Side::You),
            Some(_) => self.palette.pick_enemy(owner),
            None => self.palette.pick_side(Side::Neutral),
        }
    }

    /// Lists a player's upgrades of `race` in the cheats, as opening them there would.
    pub fn show_research(&mut self, player: u8, you: bool, race: SpawnRace) {
        self.show_cheats(true);
        self.cheats.show_research(player, you, race);
    }

    /// Has the cheats be on all the enemies at once.
    pub fn show_all_enemies(&mut self) {
        self.show_cheats(true);
        self.cheats.show_all_enemies();
    }

    /// The race whose upgrades are listed, which is when the host has to say what they are.
    pub fn research_race(&self) -> Option<SpawnRace> {
        self.cheats
            .listed
            .filter(|_| self.cheats_open && !self.hidden)
    }

    fn remember(&mut self, view: &SandboxView) {
        self.paused = view.paused;
        self.can_spawn = view.can_spawn;
        self.can_remove = view.can_remove;
        self.can_go_back = view.can_go_back();
        self.cheats.note_listed(view);
        let can = match self.hand {
            Some(Hand::Remover) => view.can_remove,
            _ => view.can_spawn,
        };
        if !can {
            self.let_go();
        }
        if self.restart_point_asked && view.mode == Mode::Setup {
            self.restart_point_asked = false;
            self.toast = Some(Toast::new(Notice::RestartPointSet));
        }
        if self.map_save != view.map_save {
            self.map_save = view.map_save;
            self.tell_of_map_save();
        }
    }

    /// Puts up what the last save of the map file did, in place of what the one before it did.
    fn tell_of_map_save(&mut self) {
        let up = self.toast.as_ref().map(|x| x.notice);
        match self.map_save {
            Some(save) if save.updated => self.toast = Some(Toast::new(Notice::MapUpdated)),
            // The game did change since the player last looked at it.
            Some(_) if up == Some(Notice::MapUpdated) => (),
            Some(_) => self.toast = Some(Toast::new(Notice::NothingToUpdate)),
            None if up.is_some_and(Notice::is_of_map) => self.toast = None,
            None => (),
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
            let (rect, clicked) = bar::hidden_bar(ctx, layout.origin);
            out.hit_rects.push(rect);
            self.hidden = !clicked;
            self.toast = None;
            out.commands = std::mem::take(&mut self.pending);
            return out;
        }
        if let Some(mining) = &view.mining {
            mining::draw(ctx, view, mining);
        }
        let mut asked = Vec::new();
        let bar = self.draw_bar(ctx, view, &layout, &mut asked);
        out.hit_rects.push(bar.bar);
        out.hit_rects
            .extend(self.bar_menu(ctx, view, &bar, &mut asked));
        let top = bar.bar.bottom() + UNDER_BAR_GAP;
        let palette = (view.can_spawn && self.palette.is_out())
            .then(|| self.draw_palette(ctx, view, screen, top, minimap));
        let cheats = self
            .cheats_open
            .then(|| cheats::draw(ctx, self, view, screen, top, &mut asked));
        for panel in palette.into_iter().chain(cheats) {
            out.hit_rects.push(panel);
            out.wheel_rects.push(panel);
        }
        // What changes the units selected goes with what places them, so that selecting units puts
        // nothing up while the game is only played.
        if let (Some(palette), Some(selection)) = (palette, &view.selection) {
            let room = strip::strip_room(screen, palette.right(), cheats.map(|x| x.left()));
            let strip = self.draw_strip(ctx, view, selection, room, &mut asked);
            out.hit_rects.extend(strip);
        } else if self.menu.is_some_and(Menu::is_of_strip) {
            self.menu = None;
        }
        if let Some(hand) = self.hand.clone() {
            let outcome = match &hand {
                Hand::Remover => removal::removing_layer(ctx, view, &mut self.removal),
                _ => map::placing_layer(ctx, view, &mut self.palette, &hand),
            };
            out.hit_rects.push(outcome.hit_rect);
            out.wheel_rects.push(outcome.hit_rect);
            asked.extend(outcome.commands);
            if outcome.disarm {
                self.let_go();
            }
        }
        let under_bar_left = palette.map_or(bar.bar.left(), |x| x.right() + UNDER_BAR_GAP);
        let mut toast_top = top;
        if view.map_changed {
            let changed = map_changed::draw(ctx, pos2(under_bar_left, top), &mut asked);
            out.hit_rects.push(changed);
            toast_top = changed.bottom() + UNDER_BAR_GAP;
        }
        if let Some(measure) = view.mining.as_ref().and_then(|x| x.measure) {
            let right = cheats.map_or(f32::INFINITY, |x| x.left() - UNDER_BAR_GAP);
            let room = bar.bar.right().min(right) - under_bar_left;
            let corner = pos2(under_bar_left + room, toast_top);
            let measure = measure::draw(ctx, view, measure, corner, room, &mut asked);
            out.hit_rects.push(measure);
            toast_top = measure.bottom() + UNDER_BAR_GAP;
        }
        self.draw_toast(ctx, pos2(under_bar_left, toast_top), view.in_front);
        self.pending.append(&mut asked);
        out.commands = std::mem::take(&mut self.pending);
        out
    }

    /// Draws the notice up, if one is, with its corner at `at`. It takes no input, and stays while
    /// the game's window isn't `in_front`.
    fn draw_toast(&mut self, ctx: &Context, at: Pos2, in_front: bool) {
        let Some(toast) = self.toast.as_mut() else {
            return;
        };
        let now = ctx.input(|input| input.time);
        if !in_front {
            toast.since = None;
        }
        let since = match in_front {
            true => *toast.since.get_or_insert(now),
            false => now,
        };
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
        let text = toast.notice.text();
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
