//! The controls of a sandbox game, which the local player sets up, runs and makes scenarios of
//! alone.
//!
//! There is no mode to be in: whatever stands at 0:00 is the setup the game runs from, and
//! everything here works whether it is paused or running, before 0:00 is left or after. Only how a
//! game opens differs, with what it was started for. One started to make a scenario stands paused on
//! its setup, with the unit palette out and the scenario on the bar. One started to try its map out
//! runs at once with nothing but the bar up, which has the scenario in its menu until there is one.
//!
//! The bar along the top of the screen, between the network chip's corner and the resource readout,
//! runs the game and goes back to the setup, puts the unit palette out and away, and opens the
//! panel at the right edge for the cheats or the scenario. The palette is docked at the left edge:
//! with a unit in hand a press on the map places it, and with none the map is the game's own. While
//! the palette is out, the panel otherwise shows the units selected, to change or remove.
//!
//! What is changed after 0:00 belongs to that moment, and going back drops it. Starting from here
//! makes the moment the setup, and is lit once there is something to lose.
//!
//! A scenario being tried, watched or reviewed has controls of its own (see [`scenario_play`]).
//!
//! Everything the player asks for goes out as a [`SandboxCommand`]; what the game makes of it comes
//! back on a later frame's [`SandboxView`]. The shell owns a [`SandboxUi`], which keeps what is the
//! controls' own: the unit in hand, what the panel shows, what hangs open under the bar, the notice
//! of the last save, and whether the whole thing is hidden.

mod areas;
mod authoring;
mod bar;
mod groups;
pub(crate) mod icons;
mod inspector;
mod levels;
pub mod loading;
mod map;
mod palette;
mod placement;
mod reference;
mod scenario_play;
mod session;
mod settings;
mod walls;

use egui::epaint::Shadow;
use egui::{
    Align, Align2, Area, Color32, Context, Frame, Id, Layout, Margin, Order, Pos2, Rect, Response,
    Shape, Stroke, StrokeKind, Ui, pos2, vec2,
};

use crate::colors::{BLUE80, GREY_BLUE80};
use crate::kit::text::{self, BodyWeight};
use crate::kit::{motion, theme, widgets};
use crate::observer::ProductionIcon;
use crate::playback_controls::play_pause_button;
use crate::{tr, tr_plural};
pub use authoring::{
    DraftGoalView, DraftMomentView, DraftSideView, NewGoal, NewMark, RecordingSideView,
    ReferenceStale, RosterEntry, ScenarioDraftView, ScenarioEdit, SideControl, SideEnd,
};
pub use bar::RESTART_KEY;
use bar::{BarLayout, BarMenu, BarPlaces, ChipSpec, chip, divider, speed_stepper};
pub use groups::{
    DraftGroupView, DraftOrderView, GroupAt, GroupEditingView, GroupOrderKind, OrderChoice,
};
pub use levels::{
    Bars, BestView, DraftLevelsView, HeadlineKind, LevelTier, LevelView, LevelsEdit, LevelsView,
    ReachedView, RunSourceView,
};
use palette::Palette;
pub use palette::{SpawnRace, mobile_units, spawn_units};
pub use placement::spawn_positions;
pub use scenario_play::{
    CONTINUE_KEY, FLIP_KEY, FOLLOW_KEY, REWIND_KEY, TRY_KEY, WATCH_KEY, handed_over_notice,
};
pub use session::{
    AreaView, AttemptOutcome, AttemptView, CutView, EndedView, EventView, GoalKind, GoalState,
    GoalView, HintsSetting, MarkView, MomentOutcome, MomentView, PreparingView, RunShown,
    ScenarioMode, SessionCommand, SessionView, VisionSetting,
};
pub use settings::{Research, ResearchState, ResearchView, research_views};
pub use walls::WallView;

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
    /// In the scenario being made, played from the setup as a player plays it.
    Scenario,
}

/// Why the game can't go back to its setup.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum StateUnavailable {
    /// The map runs EUD triggers, which change memory no kept state covers.
    EudTriggers,
    /// The game can't for some other reason, such as a build of the game the DLL doesn't fully know.
    NotSupported,
}

/// Why the game can't be saved as a scenario.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum ScenarioUnavailable {
    /// The game is played under the map's own settings, whose triggers a scenario can't hold.
    MapSettings,
    /// The game can't for some other reason, such as a build of the game the DLL doesn't fully know.
    NotSupported,
}

/// What a unit saved in a scenario had that the scenario couldn't keep (see the host's capture).
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum SimplifiedState {
    /// An addon no building is building, left out, or a unit not finished that the format holds
    /// no unfinished state of, saved finished.
    Constructing,
    /// A hallucination, left out.
    Hallucination,
    /// A unit under a spell whose effect isn't kept, saved without it.
    SpellEffect,
}

impl SimplifiedState {
    /// How `count` units of this kind are named in the notice of a save.
    fn count_text(self, count: u32) -> String {
        match self {
            SimplifiedState::Constructing => tr!(
                "sandbox.simplifiedConstructing",
                "{{count}} under construction",
                count = count
            ),
            SimplifiedState::Hallucination => tr_plural!(
                "sandbox.simplifiedHallucination",
                count,
                one = "{{count}} hallucination",
                other = "{{count}} hallucinations",
            ),
            SimplifiedState::SpellEffect => tr!(
                "sandbox.simplifiedSpellEffect",
                "{{count}} under a spell",
                count = count
            ),
        }
    }
}

/// A scenario as it was saved.
#[derive(Clone, PartialEq, Debug)]
pub struct ScenarioSaved {
    pub name: String,
    /// How many units of each kind were saved without their state, kinds left out having none.
    pub simplified: Vec<(SimplifiedState, u32)>,
}

/// Why a save of the game as a scenario failed.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum ScenarioSaveFailure {
    /// It couldn't be written, or the app never answered.
    Failed,
    /// The scenario is another player's, which only they can save over; Save as new still keeps
    /// a copy of it as one of the player's own.
    NotYours,
}

/// How the last save of the game as a scenario went.
#[derive(Clone, PartialEq, Debug)]
pub struct ScenarioSaveView {
    /// Tells this save from the one before; a new one puts up its notice.
    pub seq: u32,
    pub result: Result<ScenarioSaved, ScenarioSaveFailure>,
}

/// What the host knows of saving the game as a scenario.
#[derive(Clone, Default)]
pub struct ScenarioView {
    /// The scenario Save writes over: the one the game was started from or last saved as.
    pub name: Option<String>,
    /// Why the game can't be saved as one, or `None` where it can.
    pub unavailable: Option<ScenarioUnavailable>,
    /// Whether a save is being written.
    pub saving: bool,
    pub last_save: Option<ScenarioSaveView>,
}

/// The notice of a scenario save.
fn scenario_saved_text(save: &ScenarioSaveView) -> String {
    let saved = match &save.result {
        Ok(saved) => saved,
        Err(ScenarioSaveFailure::Failed) => {
            return tr!("sandbox.scenarioSaveFailed", "Couldn't save the scenario");
        }
        Err(ScenarioSaveFailure::NotYours) => {
            let refused = tr!(
                "sandbox.scenarioSaveNotYours",
                "This scenario is someone else's, so it can't be saved over."
            );
            let copy = tr!(
                "sandbox.scenarioSaveAsNewCopy",
                "Save as new to keep a copy of your own."
            );
            return format!("{refused}\n{copy}");
        }
    };
    let text = tr!(
        "sandbox.scenarioSaved",
        "Saved “{{name}}”",
        name = saved.name
    );
    let total: u32 = saved.simplified.iter().map(|x| x.1).sum();
    if total == 0 {
        return text;
    }
    let parts = saved
        .simplified
        .iter()
        .map(|&(state, count)| state.count_text(count))
        .collect::<Vec<_>>()
        .join(", ");
    let simplified = tr_plural!(
        "sandbox.scenarioSimplified",
        total,
        one = "{{count}} unit was saved without its state: {{parts}}.",
        other = "{{count}} units were saved without their state: {{parts}}.",
        parts = parts,
    );
    format!("{text}\n{simplified}")
}

/// The position a scenario is saved from, once the game has run on from the setup.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum SaveFrom {
    /// The setup, the game left as it is.
    Start,
    /// The moment the game has reached, which is the setup from then on.
    Moment,
}

/// Something the player asked of the sandbox game.
#[derive(Clone, PartialEq, Eq, Debug)]
pub enum SandboxCommand {
    /// Pause the game, or resume it: on the setup, run it from there.
    SetPaused(bool),
    /// Simulate one frame of a paused game.
    StepFrame,
    /// Run at the speed [`SPEED_LABELS`] names at this index.
    SetSpeed(usize),
    /// Go back to the setup, running on from it if the game was running.
    Restart,
    /// Stand the game on the setup again, paused: from running, from recording the example run, or
    /// from the scenario being tried.
    BackToSetup,
    /// Make the moment the game has reached the setup, and stand the game on it.
    StartFromHere,
    /// Save the game as a scenario, over the one it was started from or last saved as unless
    /// `as_new` is set.
    SaveScenario {
        as_new: bool,
        from: SaveFrom,
    },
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
    /// Make `count` units of `unit_id` for player `owner` around the screen point `at`, in the
    /// overlay's points.
    Spawn {
        unit_id: u16,
        owner: u8,
        count: u8,
        at: Pos2,
    },
    /// Show which units get through the gaps beside buildings, or stop.
    CheckWalls(bool),
    /// Remove the units the local player has selected.
    RemoveSelection,
    /// Set the selected units' health to this percent of their most.
    SetSelectionHealth(u8),
    /// Change the scenario being made.
    EditScenario(ScenarioEdit),
    /// Run the game from the setup, keeping the person's commands as the scenario's example run
    /// until it goes back there.
    Record,
    /// Ask the scenario being played for something.
    Session(SessionCommand),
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
    /// Their kind, when they are all of one.
    pub unit_type: Option<u16>,
    /// Their hit points together, and the most they can have together, in whole points: none for the
    /// map's minerals and gas.
    pub hit_points: u32,
    pub max_hit_points: u32,
    /// What the first of them is doing.
    pub order: Option<OrderView>,
}

/// What the host knows of the sandbox game this frame.
#[derive(Clone)]
pub struct SandboxView {
    pub mode: Mode,
    /// Whether the game was started to try its map out, rather than to make a scenario.
    pub demo: bool,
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
    /// The player the person acts as.
    pub acting_as: Option<u8>,
    /// The names and icons of the units the palette lists that the host could read.
    pub units: Vec<SpawnUnitView>,
    pub selection: Option<SelectionView>,
    pub map_name: String,
    /// How many of the overlay's points one map pixel takes.
    pub points_per_pixel: f32,
    /// What the race whose upgrades are listed can research (see [`SandboxUi::research_race`]).
    pub research: Vec<ResearchView>,
    pub scenario: ScenarioView,
    /// The scenario being played, while one is: its controls stand in for the builder's.
    pub session: Option<SessionView>,
    /// The scenario being made, where the game can save one.
    pub scenario_draft: Option<ScenarioDraftView>,
    /// How many units of each kind each player has on the setup, for a goal to count.
    pub roster: Vec<RosterEntry>,
    /// Whether the gaps beside buildings can be checked.
    pub can_check_walls: bool,
    /// The gaps beside the buildings, while they are checked.
    pub walls: Option<Vec<WallView>>,
}

impl Default for SandboxView {
    fn default() -> SandboxView {
        SandboxView {
            mode: Mode::Setup,
            demo: false,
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
            acting_as: None,
            units: Vec::new(),
            selection: None,
            map_name: String::new(),
            points_per_pixel: 2.25,
            research: Vec::new(),
            scenario: ScenarioView::default(),
            session: None,
            scenario_draft: None,
            roster: Vec::new(),
            can_check_walls: true,
            walls: None,
        }
    }
}

impl SandboxView {
    /// Whether the game has run on from its setup and can go back to it: a scenario the game was
    /// started to play has none.
    pub(crate) fn can_go_back(&self) -> bool {
        self.mode != Mode::Setup
            && self.state_unavailable.is_none()
            && self.session.as_ref().is_none_or(|x| x.from_builder)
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

    fn scenario_name(&self) -> String {
        self.scenario
            .name
            .clone()
            .unwrap_or_else(|| tr!("sandbox.newScenario", "New scenario"))
    }
}

/// What the panel at the right edge of the screen can be opened on.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum Panel {
    /// The cheats: the players' resources and upgrades, the switches, and what a scenario sets for
    /// its player.
    Settings,
    /// The scenario being made.
    Scenario(Page),
}

/// A page of the scenario being made.
#[derive(Copy, Clone, PartialEq, Eq, Hash, Debug)]
pub enum Page {
    /// What an attempt has to do to pass, and the way to each of the other pages.
    Front,
    /// What fails an attempt.
    Fails,
    /// The areas drawn on the map.
    Areas,
    /// What gets an attempt from one level to the next.
    Levels,
    /// How the computers act.
    Computers,
    /// The run that shows how the scenario is played.
    ExampleRun,
}

impl Page {
    fn title(self) -> String {
        match self {
            Page::Front => tr!("sandbox.scenario", "Scenario"),
            Page::Fails => tr!("sandbox.pageFails", "What fails it"),
            Page::Areas => tr!("sandbox.pageAreas", "Areas"),
            Page::Levels => tr!("sandbox.pageLevels", "Levels"),
            Page::Computers => tr!("sandbox.pageComputers", "How computers act"),
            Page::ExampleRun => tr!("sandbox.pageExampleRun", "Example run"),
        }
    }

    /// The id its body scrolls under.
    fn body_id(self) -> &'static str {
        match self {
            Page::Front => "sb_scenario_front_body",
            Page::Fails => "sb_scenario_fails_body",
            Page::Areas => "sb_scenario_areas_body",
            Page::Levels => "sb_scenario_levels_body",
            Page::Computers => "sb_scenario_computers_body",
            Page::ExampleRun => "sb_scenario_example_body",
        }
    }
}

/// A notice under the bar: of a scenario save, or of a game run that can't go back to its setup.
#[derive(Clone, Debug)]
struct Toast {
    text: String,
    /// Whether it says enough to need longer to read than a few words.
    long: bool,
    /// When it was first drawn, which is when its hold starts.
    since: Option<f64>,
}

/// How long a notice stays, in seconds.
const TOAST_SECS: f64 = 2.5;
const TOAST_LONG_SECS: f64 = 6.0;

/// The controls' own state, which the shell keeps across frames.
#[derive(Default)]
pub struct SandboxUi {
    hidden: bool,
    palette: Palette,
    /// What the panel was opened on, kept while a scenario is played or recorded, which it is away
    /// for.
    panel: Option<Panel>,
    /// What hangs open under the bar.
    menu: Option<BarMenu>,
    toast: Option<Toast>,
    /// Commands asked for since the last frame by keys and menus, which the next frame sends.
    pub(crate) pending: Vec<SandboxCommand>,
    /// What the last frame was told, which keys pressed between frames act on.
    mode: Mode,
    paused: bool,
    can_remove: bool,
    /// Whether the game can't go back to its setup.
    no_return: bool,
    /// Whether the moment reached was asked to be made the setup, whose notice goes up once the
    /// game stands on it.
    restart_point_asked: bool,
    /// The scenario save whose notice has been put up.
    scenario_save_seen: Option<u32>,
    /// What the controls of a scenario being played keep of their own.
    play: scenario_play::PlayUi,
    /// What the settings keep of their own.
    settings: settings::SettingsUi,
    /// What the scenario's goals keep of their own.
    authoring: authoring::Authoring,
    /// What the areas' page keeps of its own.
    areas: areas::AreasUi,
    /// What the example run's page keeps of its own.
    reference: reference::ReferenceUi,
    /// What simple rules keep of their own.
    groups: groups::GroupsUi,
    /// Whether the last frame was looking over the example run, a session open on the setup that
    /// the controls stay up for.
    previewing: bool,
    /// Whether the last frame's scenario was being recorded.
    recording: bool,
    /// What the last frame was told, which keys pressed between frames act on.
    last_view: Option<SandboxView>,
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
        // The run looked over is left first for anything that needs the setup itself.
        if self.previewing
            && matches!(
                command,
                SandboxCommand::BackToSetup
                    | SandboxCommand::SaveScenario { .. }
                    | SandboxCommand::Session(SessionCommand::Try)
            )
        {
            self.previewing = false;
            self.pending
                .push(SandboxCommand::Session(SessionCommand::Leave));
            if command == SandboxCommand::BackToSetup {
                return;
            }
        }
        let runs = matches!(
            command,
            SandboxCommand::SetPaused(false) | SandboxCommand::StepFrame
        );
        if runs && self.mode == Mode::Setup && self.no_return {
            self.toast = Some(Toast {
                text: tr!(
                    "sandbox.runNoReturn",
                    "This map can't go back to 0:00 once it runs."
                ),
                long: true,
                since: None,
            });
        }
        // What takes the controls away lets go of what is in hand and open.
        if matches!(
            command,
            SandboxCommand::Record | SandboxCommand::Session(SessionCommand::Try)
        ) {
            self.menu = None;
            self.palette.unit = None;
            self.authoring.reset();
            self.areas.reset();
            self.reference.reset();
            self.groups.reset();
        }
        // Saving, or changing who plays the other sides, is done from the result and leaves it up to
        // show what came of it.
        if !matches!(
            command,
            SandboxCommand::Session(SessionCommand::Save | SessionCommand::SetOpponent(_))
        ) {
            self.play.note_asked();
        }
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

    /// Pauses the game, or resumes it, as the Pause key does. A scenario only pauses while it is
    /// watched or reviewed, so the key does nothing while it is tried.
    pub fn toggle_paused(&mut self) {
        if self.previewing || !self.play.is_on() || self.play.can_pause() {
            self.issue(SandboxCommand::SetPaused(!self.paused));
        }
    }

    /// Carries out what `key` asks of the game or the scenario being played, returning whether it
    /// asked for anything. With the controls hidden only starting again does, as the Pause key
    /// still pauses then.
    pub fn scenario_key(&mut self, key: egui::Key, modifiers: egui::Modifiers) -> bool {
        if self.hidden && key != egui::Key::F5 {
            return false;
        }
        let commands = match self.play.is_on() && !self.previewing {
            true => self.play.key(key, modifiers),
            false => self.builder_key(key, modifiers),
        };
        let Some(commands) = commands else {
            return false;
        };
        for command in commands {
            self.issue(command);
        }
        true
    }

    /// What `key` asks of the game being set up and run: going back to its setup, and what the
    /// example run's page takes.
    fn builder_key(
        &mut self,
        key: egui::Key,
        modifiers: egui::Modifiers,
    ) -> Option<Vec<SandboxCommand>> {
        let view = self.last_view.as_ref()?;
        if key == egui::Key::F5 && modifiers.is_none() && bar::can_restart(view) {
            return Some(vec![SandboxCommand::Restart]);
        }
        if self.page() == Some(Page::ExampleRun) || self.recording {
            let view = view.clone();
            let preview = view.session.as_ref().filter(|x| x.preview).cloned();
            return self.reference.key(key, modifiers, &view, preview.as_ref());
        }
        None
    }

    /// Carries out what a repeat of `key`, held after a press [`Self::scenario_key`] took, asks
    /// of the scenario being played.
    pub fn scenario_key_repeated(&mut self, key: egui::Key) {
        for command in self.play.key_repeated(key) {
            self.issue(command);
        }
    }

    /// Removes the local player's selected units, as Delete does, returning whether it could: not
    /// while a scenario is played or recorded.
    pub fn remove_selection(&mut self) -> bool {
        if !self.can_remove || self.mode == Mode::Scenario || self.recording || self.hidden {
            return false;
        }
        self.issue(SandboxCommand::RemoveSelection);
        true
    }

    /// Lets go of whatever `Esc` lets go of first: what hangs open under the bar, then a scenario
    /// tried from its setup, back there, then the unit in hand, then what a page has set up, then
    /// the page itself, then the group open, then the panel. Returns whether there was anything.
    pub fn escape(&mut self) -> bool {
        if self.menu.take().is_some() {
            return true;
        }
        if !self.previewing
            && let Some(commands) = self.play.escape()
        {
            for command in commands {
                self.issue(command);
            }
            return true;
        }
        if self.hidden || self.recording || (self.mode == Mode::Scenario && !self.previewing) {
            return false;
        }
        if self.palette.unit.take().is_some()
            || self.groups.escape()
            || self.authoring.escape()
            || self.reference.escape()
        {
            return true;
        }
        if self.page().is_some_and(|x| x != Page::Front) && !self.group_open() {
            self.show_panel(Some(Panel::Scenario(Page::Front)));
            return true;
        }
        if self.group_open() {
            self.issue(groups::close_group());
            return true;
        }
        if self.panel.is_some() {
            self.show_panel(None);
            return true;
        }
        false
    }

    /// The page of the scenario the panel is open on.
    fn page(&self) -> Option<Page> {
        match self.panel {
            Some(Panel::Scenario(page)) => Some(page),
            _ => None,
        }
    }

    fn group_open(&self) -> bool {
        self.last_view
            .as_ref()
            .is_some_and(|view| groups::open_group(view).is_some())
    }

    /// Opens the panel on `panel`, or closes it, letting go of what the page it was on had set up.
    pub fn show_panel(&mut self, panel: Option<Panel>) {
        if panel == self.panel {
            return;
        }
        let example_run = Some(Panel::Scenario(Page::ExampleRun));
        // Putting the example run's page away leaves the run it was looking over.
        if self.previewing && panel != example_run {
            self.previewing = false;
            self.pending
                .push(SandboxCommand::Session(SessionCommand::Leave));
        }
        // These pages take presses on the map themselves.
        if panel == example_run || panel == Some(Panel::Scenario(Page::Areas)) {
            self.palette.unit = None;
        }
        // A group open takes the place of the pages a group is reached from, and of no other.
        let beside_group = matches!(
            panel,
            None | Some(Panel::Scenario(Page::Front | Page::Computers))
        );
        if !beside_group && self.group_open() {
            self.issue(groups::close_group());
        }
        self.panel = panel;
        self.menu = None;
        self.authoring.reset();
        self.areas.reset();
        self.reference.reset();
        self.groups.reset();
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
        self.show_panel(Some(Panel::Settings));
        self.settings.research = Some((player, race));
    }

    /// The race whose upgrades are listed, which is when the host has to say what they are.
    pub fn research_race(&self) -> Option<SpawnRace> {
        let research = self.settings.research?;
        (self.panel == Some(Panel::Settings) && !self.hidden).then_some(research.1)
    }

    fn remember(&mut self, view: &SandboxView) {
        self.play.remember(view);
        self.reference.remember(view);
        self.groups.remember(view);
        self.previewing = view.session.as_ref().is_some_and(|x| x.preview);
        self.recording = bar::is_recording(view);
        self.last_view = Some(view.clone());
        self.mode = view.mode;
        self.paused = view.paused;
        self.can_remove = view.can_remove;
        self.no_return = view.state_unavailable.is_some();
        if !view.can_spawn {
            self.palette.unit = None;
        }
        if self.restart_point_asked && view.mode == Mode::Setup {
            self.restart_point_asked = false;
            self.toast = Some(Toast {
                text: tr!("sandbox.restartPointSet", "Restart now comes back here."),
                long: false,
                since: None,
            });
        }
        if let Some(save) = &view.scenario.last_save
            && self.scenario_save_seen != Some(save.seq)
        {
            self.scenario_save_seen = Some(save.seq);
            let text = scenario_saved_text(save);
            self.toast = Some(Toast {
                long: text.contains('\n'),
                text,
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
        let preview = view.session.as_ref().filter(|x| x.preview);
        if let Some(session) = &view.session
            && !session.preview
        {
            let outcome = scenario_play::frame(ctx, &mut self.play, view, session, &layout);
            out.hit_rects.extend(outcome.hit_rects);
            for command in outcome.commands {
                self.issue(command);
            }
            out.commands = std::mem::take(&mut self.pending);
            return out;
        }
        let mut asked = Vec::new();
        // The example run is looked over with the controls as they are on the setup.
        let builder_view;
        let view = match preview {
            Some(_) => {
                builder_view = SandboxView {
                    mode: Mode::Setup,
                    ..view.clone()
                };
                &builder_view
            }
            None => view,
        };
        let bar = self.draw_bar(ctx, view, &layout, &mut asked);
        // The panels standing over the map, which the pointer's label keeps off.
        let mut panels = vec![bar.bar];
        panels.extend(self.bar_menu(ctx, view, &bar, &mut asked));
        let recording = self.recording;
        let strip = match recording || self.page() == Some(Page::ExampleRun) {
            true => reference::strip(ctx, &mut self.reference, view, preview, &bar, &mut asked),
            false => groups::strip(ctx, view, &bar, &mut asked),
        };
        panels.extend(strip);
        let top = strip.unwrap_or(bar.bar).bottom() + UNDER_BAR_GAP;
        let mut toast_left = bar.bar.left();
        if !recording {
            if preview.is_none() && view.can_spawn && self.palette.is_out(view) {
                let palette = self.draw_palette(ctx, view, screen, top, minimap);
                toast_left = palette.right() + UNDER_BAR_GAP;
                panels.push(palette);
                out.wheel_rects.push(palette);
            }
            if let Some(panel) = inspector::draw(ctx, self, view, preview, screen, &mut asked) {
                panels.push(panel);
                out.wheel_rects.push(panel);
            }
            walls::paint(ctx, view, &panels);
            self.map_layers(ctx, view, preview.is_some(), &mut out, &mut asked);
        }
        let cursor_hint = match (recording, self.palette.unit) {
            (true, _) => reference::recording_cursor_hint(view),
            (false, None) => map::cursor_hint(self.page(), view, &self.reference, &self.groups),
            (false, Some(_)) => None,
        };
        if let Some(label) = cursor_hint {
            map::cursor_label(ctx, &label, &panels);
        }
        out.hit_rects.extend(panels);
        self.draw_toast(ctx, pos2(toast_left, top));
        for command in asked {
            self.issue(command);
        }
        out.commands = std::mem::take(&mut self.pending);
        out
    }

    /// Draws what stands on the map itself and takes the presses on it that aren't the game's: the
    /// unit in hand, or else what the page open does there.
    fn map_layers(
        &mut self,
        ctx: &Context,
        view: &SandboxView,
        previewing: bool,
        out: &mut SandboxFrame,
        asked: &mut Vec<SandboxCommand>,
    ) {
        let page = self.page();
        if page.is_some_and(|x| x != Page::ExampleRun) {
            let lit = self.authoring.goal_form.as_ref().and_then(|x| x.area);
            areas::paint(ctx, view, lit);
        }
        if let Some(unit_id) = self.palette.unit.filter(|_| !previewing) {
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
            return;
        }
        let taken = match page {
            Some(Page::Areas) => areas::map_layer(ctx, &mut self.areas, view, asked),
            Some(Page::ExampleRun) => {
                asked.extend(self.reference.wanted(view));
                match previewing {
                    true => reference::map_layer(ctx, &mut self.reference, view, asked),
                    false => None,
                }
            }
            _ => groups::map_layer(ctx, &mut self.groups, view, asked),
        };
        out.hit_rects.extend(taken);
    }

    /// Draws the notice up, if one is, with its corner at `at`. It takes no input.
    fn draw_toast(&mut self, ctx: &Context, at: Pos2) {
        let Some(toast) = self.toast.as_mut() else {
            return;
        };
        let now = ctx.input(|input| input.time);
        let since = *toast.since.get_or_insert(now);
        let hold = match toast.long {
            true => TOAST_LONG_SECS,
            false => TOAST_SECS,
        };
        let remaining = hold - (now - since);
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

/// A small warning mark centered on `center`: an exclamation mark on a disc in the warning color.
pub(super) fn paint_warning_badge(painter: &egui::Painter, center: Pos2) {
    let radius = 7.0;
    painter.circle_filled(center, radius + 1.5, theme::TIER0_FILL);
    painter.circle_filled(center, radius, theme::TEXT_WARNING);
    let ink = Color32::from_rgb(24, 20, 8);
    painter.line_segment(
        [center + vec2(0.0, -3.8), center + vec2(0.0, 1.0)],
        Stroke::new(2.0, ink),
    );
    painter.circle_filled(center + vec2(0.0, 3.6), 1.15, ink);
}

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
