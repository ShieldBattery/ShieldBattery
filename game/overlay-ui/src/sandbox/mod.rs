//! The controls of a sandbox game, which the local player builds and plays alone: a scenario
//! builder with two modes.
//!
//! In Edit the world is held still. A bar along the top of the screen, between the network chip's
//! corner and the resource readout, switches between Edit, Play and Try, names the scenario and
//! saves it. A rail of tools stands at the left edge above the minimap (select, place units, erase), and
//! an inspector docked at the right edge says what the tool or the selection is and holds its
//! controls: the scenario's players and starting conditions, the unit palette, or the selected
//! units. A line above the console says what the tool does with the map.
//!
//! In Play the game runs from the edited position, and the bar adds what a running game needs: its
//! pause, a restart from the edited position, its speed and single step, and a way to edit the
//! moment it has reached. Going back to Edit returns the game to the edited position. Try, there
//! once the scenario being made has a goal to pass, plays it as a player would, its goals judged,
//! and has controls of its own.
//!
//! Everything the player asks for goes out as a [`SandboxCommand`]; what the game makes of it comes
//! back on a later frame's [`SandboxView`]. The shell owns a [`SandboxUi`], which keeps what is the
//! controls' own: the tool, what the unit palette has picked, whether the save menu is open, the
//! notice of the last save, and whether the whole thing is hidden.

mod areas;
mod authoring;
mod groups;
pub(crate) mod icons;
mod inspector;
mod levels;
pub mod loading;
mod map;
mod placement;
mod reference;
mod scenario_play;
mod session;

use egui::epaint::Shadow;
use egui::{
    Align, Align2, Area, Color32, Context, Event, Frame, Id, Layout, Margin, MouseWheelUnit, Order,
    Pos2, Rect, Response, Sense, Shape, Stroke, StrokeKind, Ui, Vec2, pos2, vec2,
};

use crate::colors::{BLUE60, BLUE70, BLUE80, BLUE99, GREY_BLUE80};
use crate::kit::text::{self, BodyWeight};
use crate::kit::widgets::{self, ButtonPlate, MenuSide};
use crate::kit::{motion, theme};
use crate::net_quality::DESIGN_HEIGHT;
use crate::observer::ProductionIcon;
use crate::playback_controls::{ARROW_SIZE, SpeedArrow, paint_speed_arrow, play_pause_button};
use crate::{tr, tr_plural};
pub use authoring::{
    DraftGoalView, DraftMomentView, DraftSideView, NewGoal, NewMark, RecordingSideView,
    ReferenceStale, RosterEntry, ScenarioDraftView, ScenarioEdit, SideControl, SideEnd,
};
pub use groups::{
    DraftGroupView, DraftOrderView, GroupAt, GroupEditingView, GroupOrderKind, OrderChoice,
};
use icons::{Icon, paint_icon};
pub use levels::{
    Bars, BestView, DraftLevelsView, HeadlineKind, LevelTier, LevelView, LevelsEdit, LevelsView,
    ReachedView, RunSourceView,
};
pub use placement::spawn_positions;
pub use scenario_play::{
    CONTINUE_KEY, FLIP_KEY, FOLLOW_KEY, REWIND_KEY, TRY_KEY, WATCH_KEY, handed_over_notice,
};
pub use session::{
    AreaView, AttemptOutcome, AttemptView, CutView, EndedView, EventView, GoalKind, GoalState,
    GoalView, HintsSetting, MarkView, MomentOutcome, MomentView, PreparingView, RunShown,
    ScenarioMode, SessionCommand, SessionView, VisionSetting,
};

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

/// The keycap of the key that runs Play from the edited position again: the one that tries a
/// played scenario again.
pub const RESTART_KEY: &str = TRY_KEY;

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

/// A race whose units the palette lists.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum SpawnRace {
    Terran,
    Zerg,
    Protoss,
}

impl SpawnRace {
    const ALL: [SpawnRace; 3] = [SpawnRace::Terran, SpawnRace::Zerg, SpawnRace::Protoss];

    fn label(self) -> String {
        match self {
            SpawnRace::Terran => tr!("sandbox.raceTerran", "Terran"),
            SpawnRace::Zerg => tr!("sandbox.raceZerg", "Zerg"),
            SpawnRace::Protoss => tr!("sandbox.raceProtoss", "Protoss"),
        }
    }
}

/// The unit ids the palette lists for each race, units then buildings, in the order the game's
/// own build menus give them as near as one grid allows.
const TERRAN_UNITS: &[u16] = &[0, 1, 2, 3, 5, 7, 8, 9, 11, 12, 32, 34, 58];
const TERRAN_BUILDINGS: &[u16] = &[106, 109, 110, 111, 113, 114, 124, 125];
const ZERG_UNITS: &[u16] = &[37, 38, 39, 41, 42, 43, 44, 45, 46, 47, 62, 103];
const ZERG_BUILDINGS: &[u16] = &[131, 142, 144];
const PROTOSS_UNITS: &[u16] = &[60, 61, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 83, 84];
const PROTOSS_BUILDINGS: &[u16] = &[154, 156, 160, 162];

/// The unit ids the palette lists for `race`, its units or its buildings.
fn roster(race: SpawnRace, buildings: bool) -> &'static [u16] {
    match (race, buildings) {
        (SpawnRace::Terran, false) => TERRAN_UNITS,
        (SpawnRace::Terran, true) => TERRAN_BUILDINGS,
        (SpawnRace::Zerg, false) => ZERG_UNITS,
        (SpawnRace::Zerg, true) => ZERG_BUILDINGS,
        (SpawnRace::Protoss, false) => PROTOSS_UNITS,
        (SpawnRace::Protoss, true) => PROTOSS_BUILDINGS,
    }
}

/// Every unit the palette can list, `describe` giving each one's name in the game's language, its
/// icon, the box it is placed with in map pixels and whether it is a building.
///
/// The game names a unit with its race first ("Terran Marine"), which the palette, listing one race
/// at a time, has no need of: a leading word every unit of a race shares is left off their names.
pub fn spawn_units(
    mut describe: impl FnMut(u16) -> (String, Option<ProductionIcon>, (u16, u16), bool),
) -> Vec<SpawnUnitView> {
    let mut units = Vec::new();
    for race in SpawnRace::ALL {
        let start = units.len();
        for unit_id in [roster(race, false), roster(race, true)]
            .into_iter()
            .flatten()
        {
            let (name, icon, footprint, is_building) = describe(*unit_id);
            units.push(SpawnUnitView {
                unit_id: *unit_id,
                name,
                icon,
                footprint,
                is_building,
            });
        }
        let race_units = &mut units[start..];
        let shared = shared_first_word(race_units.iter().map(|unit| unit.name.as_str()));
        if let Some(shared) = shared {
            for unit in race_units {
                unit.name = unit.name[shared..].trim_start().to_string();
            }
        }
    }
    units
}

/// How long the first word every one of `names` starts with is, when they all start with the same
/// one and every one has more after it.
fn shared_first_word<'a>(mut names: impl Iterator<Item = &'a str>) -> Option<usize> {
    let first = names.next()?;
    let word = first.split_once(' ')?.0;
    let shares = |name: &str| {
        name.split_once(' ')
            .is_some_and(|(start, rest)| start == word && !rest.trim().is_empty())
    };
    (shares(first) && names.all(shares)).then_some(word.len())
}

/// Whether the game is being edited, played from the edited position, or its scenario tried.
#[derive(Copy, Clone, PartialEq, Eq, Debug, Default)]
pub enum Mode {
    /// The world held still, for placing units, ordering them and setting the starting conditions.
    #[default]
    Edit,
    /// The game running from the edited position.
    Play,
    /// The scenario being made played from the edited position, as a player plays it.
    Scenario,
}

/// Why leaving Play can't put the edited position back.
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

/// Something the player asked of the sandbox game.
#[derive(Clone, PartialEq, Eq, Debug)]
pub enum SandboxCommand {
    /// Edit the game, back at the edited position, play it from there, or try its scenario.
    SetMode(Mode),
    /// Run Play from the edited position again.
    RestartPlay,
    /// Make the position Play has reached the edited one, and edit it.
    EditFromHere,
    SetPaused(bool),
    /// Simulate one frame of a paused game.
    StepFrame,
    /// Run at the speed [`SPEED_LABELS`] names at this index.
    SetSpeed(usize),
    /// Save the edited position as a scenario, over the one it was started from or last saved as
    /// unless `as_new` is set.
    SaveScenario {
        as_new: bool,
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
    /// Make `count` units of `unit_id` for player `owner` around the screen point `at`, in the
    /// overlay's points.
    Spawn {
        unit_id: u16,
        owner: u8,
        count: u8,
        at: Pos2,
    },
    /// Remove every unit standing inside this screen rect, in the overlay's points, whoever owns it.
    /// A box drawn (`boxed`) leaves the map's mineral fields and geysers alone; a click, whose
    /// rect is the small one around where it landed, takes whatever is there.
    RemoveIn {
        rect: Rect,
        boxed: bool,
    },
    /// Remove the units the local player has selected.
    RemoveSelection,
    /// Set the selected units' health to this percent of their most.
    SetSelectionHealth(u8),
    /// Act as this player: select and command their units.
    ActAs(u8),
    /// Change the scenario being made.
    EditScenario(ScenarioEdit),
    /// Play from the edited position, keeping the person's commands as the scenario's reference
    /// run until Edit.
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
            OrderView::Busy => tr!("sandbox.orderBusy", "Busy with an order of its own"),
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
    /// Their hit points together, and the most they can have together, in whole points.
    pub hit_points: u32,
    pub max_hit_points: u32,
    /// What the first of them is doing.
    pub order: Option<OrderView>,
}

/// What the host knows of the sandbox game this frame.
#[derive(Clone)]
pub struct SandboxView {
    pub mode: Mode,
    pub paused: bool,
    /// Where on [`SPEED_LABELS`] the game runs.
    pub speed: usize,
    pub can_change_speed: bool,
    /// Why leaving Play can't go back to the edited position, or `None` where it can.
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
    /// Where each unit on the map stands on screen, in the overlay's points: built only while
    /// erasing (see [`SandboxUi::removing`]), for the count over the box being drawn.
    pub unit_points: Vec<Pos2>,
    pub scenario: ScenarioView,
    /// The scenario being played, while one is: its controls stand in for the builder's.
    pub session: Option<SessionView>,
    /// The scenario being made, where the game can save one.
    pub scenario_draft: Option<ScenarioDraftView>,
    /// How many units of each kind each player has on the map, for a goal to count; told only
    /// while the game is edited.
    pub roster: Vec<RosterEntry>,
}

impl Default for SandboxView {
    fn default() -> SandboxView {
        SandboxView {
            mode: Mode::Edit,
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
            unit_points: Vec::new(),
            scenario: ScenarioView::default(),
            session: None,
            scenario_draft: None,
            roster: Vec::new(),
        }
    }
}

impl SandboxView {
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
            .unwrap_or_else(|| tr!("sandbox.untitled", "Untitled"))
    }
}

/// What a press on the map does while the game is edited.
#[derive(Copy, Clone, PartialEq, Eq, Debug, Default)]
pub enum Tool {
    /// The game's own selection and orders, for any player's units.
    #[default]
    Select,
    /// Places the units the palette picked.
    Units,
    /// Erases the units clicked or boxed.
    Erase,
    /// Makes the scenario's goals.
    Goals,
    /// Draws and names the areas of the map the goals refer to.
    Areas,
    /// Records the reference run and makes its moments of coaching.
    Reference,
}

/// What the unit palette has picked.
#[derive(Clone, Debug, Default)]
struct Palette {
    /// Whose units it makes, or `None` for the person's.
    owner: Option<u8>,
    /// The race listed, or `None` for the person's own until one is picked.
    race: Option<SpawnRace>,
    /// Where on [`PLACE_COUNTS`] the count is.
    count: usize,
    /// The unit placed by a click on the map, while one is picked.
    unit: Option<u16>,
    /// The units placed last, most recent first.
    recent: Vec<u16>,
    /// How far the wheel has turned towards the count's next step, for a wheel that turns by less
    /// than a notch at a time.
    wheel: f32,
}

/// How many units the palette's recent row holds.
const RECENT_LEN: usize = 6;

/// How far one notch of a mouse wheel turns it, as the host reports a turn.
const WHEEL_NOTCH: f32 = 120.0;

impl Palette {
    fn owner(&self, view: &SandboxView) -> u8 {
        self.owner
            .filter(|&id| id == NEUTRAL_PLAYER || view.player(id).is_some())
            .or_else(|| view.you().map(|you| you.id))
            .unwrap_or(0)
    }

    fn race(&self, view: &SandboxView) -> SpawnRace {
        self.race
            .or_else(|| view.player(self.owner(view)).and_then(|x| x.race))
            .or_else(|| view.you().and_then(|x| x.race))
            .unwrap_or(SpawnRace::Terran)
    }

    /// Makes `owner` the one the units are made for. The race listed stays as it is, so the grid
    /// under the pointer doesn't change.
    fn pick_owner(&mut self, owner: u8, view: &SandboxView) {
        self.race = Some(self.race(view));
        self.owner = Some(owner);
    }

    fn count(&self) -> u8 {
        PLACE_COUNTS[self.count.min(PLACE_COUNTS.len() - 1)]
    }

    /// Moves the count along [`PLACE_COUNTS`] by `steps`, stopping at either end.
    fn step_count(&mut self, steps: i32) {
        let last = PLACE_COUNTS.len() as i32 - 1;
        self.count = (self.count as i32 + steps).clamp(0, last) as usize;
    }

    /// Steps the count with what the wheel turned this frame, a notch to the step and up for more,
    /// whatever key is held with it: a game being played has no use for the wheel.
    fn step_count_with_wheel(&mut self, ctx: &Context) {
        let turned: f32 = ctx.input(|input| {
            input
                .events
                .iter()
                .map(|event| match event {
                    Event::MouseWheel { unit, delta, .. } => match unit {
                        MouseWheelUnit::Point => delta.y / WHEEL_NOTCH,
                        MouseWheelUnit::Line | MouseWheelUnit::Page => delta.y,
                    },
                    _ => 0.0,
                })
                .sum()
        });
        if turned == 0.0 {
            return;
        }
        // A turn back starts over rather than undoing the part of a step already turned.
        if turned * self.wheel < 0.0 {
            self.wheel = 0.0;
        }
        self.wheel += turned;
        let steps = self.wheel.trunc();
        self.wheel -= steps;
        self.step_count(steps as i32);
    }

    fn note_placed(&mut self, unit_id: u16) {
        self.recent.retain(|&x| x != unit_id);
        self.recent.insert(0, unit_id);
        self.recent.truncate(RECENT_LEN);
    }
}

/// A notice under the bar: of a scenario save, or a Play that can't go back.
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
    tool: Tool,
    palette: Palette,
    save_menu_open: bool,
    toast: Option<Toast>,
    /// Where the box an erase is being dragged out as started.
    drag_origin: Option<Pos2>,
    /// Commands asked for since the last frame by keys and menus, which the next frame sends.
    pub(crate) pending: Vec<SandboxCommand>,
    /// What the last frame was told, which keys pressed between frames act on.
    mode: Mode,
    paused: bool,
    can_remove: bool,
    /// Whether leaving Play can't go back to the edited position.
    no_return: bool,
    /// The scenario save whose notice has been put up.
    scenario_save_seen: Option<u32>,
    /// What the controls of a scenario being played keep of their own.
    play: scenario_play::PlayUi,
    /// What the goal tool keeps of its own.
    authoring: authoring::Authoring,
    /// What the Areas tool keeps of its own.
    areas: areas::AreasUi,
    /// What the Reference tool keeps of its own.
    reference: reference::ReferenceUi,
    /// What simple rules keep of their own.
    groups: groups::GroupsUi,
    /// Whether the last frame was the builder looking over the reference run, a session open on
    /// the edited position that the builder's controls stay up for.
    previewing: bool,
    /// Whether the last frame's scenario was being recorded.
    recording: bool,
    /// What the last frame was told, which keys pressed between frames act on.
    last_view: Option<SandboxView>,
    /// Whether the builder shows what makes the game a scenario (its goals, areas, reference run,
    /// vision, luck and who controls the other sides) besides the tinkering tools: once an author
    /// tool was picked, the game was saved, or the scenario already has any of it. Kept for the
    /// rest of the game once on.
    authoring_shown: bool,
}

/// The tools of the rail, each with the key that picks it with Alt held: the digits, in the rail's
/// order. The game takes the letters, which order units in Edit.
const TOOL_KEYS: [(Tool, egui::Key); 6] = [
    (Tool::Select, egui::Key::Num1),
    (Tool::Units, egui::Key::Num2),
    (Tool::Erase, egui::Key::Num3),
    (Tool::Areas, egui::Key::Num4),
    (Tool::Goals, egui::Key::Num5),
    (Tool::Reference, egui::Key::Num6),
];

/// The keycap of the digit that picks `tool` with Alt held.
fn tool_keycap(tool: Tool) -> &'static str {
    match tool {
        Tool::Select => "1",
        Tool::Units => "2",
        Tool::Erase => "3",
        Tool::Areas => "4",
        Tool::Goals => "5",
        Tool::Reference => "6",
    }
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
        // The run looked over is left first for anything that needs the edited position back.
        if self.previewing
            && matches!(
                command,
                SandboxCommand::SetMode(_) | SandboxCommand::SaveScenario { .. }
            )
        {
            self.previewing = false;
            self.pending
                .push(SandboxCommand::Session(SessionCommand::Leave));
            if command == SandboxCommand::SetMode(Mode::Edit) {
                return;
            }
        }
        let entered = match command {
            SandboxCommand::SetMode(mode) => Some(mode),
            SandboxCommand::EditFromHere => Some(Mode::Edit),
            _ => None,
        };
        if let Some(mode) = entered {
            if mode == Mode::Play && self.mode == Mode::Edit && self.no_return {
                self.toast = Some(Toast {
                    text: tr!(
                        "sandbox.playNoReturn",
                        "This map can't go back to the edited position: Edit will carry on from \
                         where Play stops."
                    ),
                    long: true,
                    since: None,
                });
            }
            self.mode = mode;
            self.save_menu_open = false;
            self.palette.unit = None;
            self.drag_origin = None;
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
            self.save_menu_open = false;
        }
    }

    pub fn is_hidden(&self) -> bool {
        self.hidden
    }

    /// Pauses the game, or resumes it, as the Pause key does. An edited game is always held still,
    /// and a scenario only pauses while it is watched or reviewed, so the key does nothing there.
    pub fn toggle_paused(&mut self) {
        let can_pause = match self.play.is_on() {
            true => self.play.can_pause(),
            false => self.mode != Mode::Edit,
        };
        let can_pause = can_pause || self.previewing;
        if can_pause {
            self.issue(SandboxCommand::SetPaused(!self.paused));
        }
    }

    /// Carries out what `key` asks of the scenario being played, returning whether it asked for
    /// anything: a key the mode it is in doesn't answer to is the game's.
    pub fn scenario_key(&mut self, key: egui::Key, modifiers: egui::Modifiers) -> bool {
        if self.hidden {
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

    /// What `key` asks of the builder: a tool picked by its key, Play started again, and what the
    /// tool in use takes.
    fn builder_key(
        &mut self,
        key: egui::Key,
        modifiers: egui::Modifiers,
    ) -> Option<Vec<SandboxCommand>> {
        let view = self.last_view.as_ref()?;
        let in_builder = self.mode == Mode::Edit || self.previewing;
        if in_builder
            && modifiers.alt
            && !modifiers.ctrl
            && !modifiers.shift
            && let Some(&(tool, _)) = TOOL_KEYS.iter().find(|x| x.1 == key)
        {
            let enabled = match tool {
                Tool::Units => view.can_spawn,
                Tool::Erase => view.can_remove,
                _ => true,
            };
            if enabled {
                self.set_tool(tool, None);
            }
            return Some(Vec::new());
        }
        if key == egui::Key::F5 && modifiers.is_none() && can_restart(view) {
            return Some(vec![SandboxCommand::RestartPlay]);
        }
        if self.tool == Tool::Reference && (in_builder || self.recording) {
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

    /// Removes the local player's selected units, as Delete does while the game is edited,
    /// returning whether it could.
    pub fn remove_selection(&mut self) -> bool {
        if !self.can_remove || self.mode != Mode::Edit || self.hidden {
            return false;
        }
        self.issue(SandboxCommand::RemoveSelection);
        true
    }

    /// Lets go of whatever `Esc` lets go of first: the save menu, then a retreat point being picked,
    /// then a scenario played from the builder, back to Edit, then what a tool has set up, then a
    /// tool other than Select, then the group open. Returns whether there was anything.
    pub fn escape(&mut self) -> bool {
        if std::mem::take(&mut self.save_menu_open) {
            return true;
        }
        if self.groups.escape() {
            return true;
        }
        if self.tool == Tool::Reference && self.reference.escape() {
            return true;
        }
        if self.previewing {
            self.set_tool(Tool::Select, None);
            return true;
        }
        if let Some(commands) = self.play.escape() {
            for command in commands {
                self.issue(command);
            }
            return true;
        }
        if self.hidden || self.mode != Mode::Edit {
            return false;
        }
        if self.palette.unit.take().is_some() {
            return true;
        }
        if self.tool == Tool::Goals && self.authoring.escape() {
            return true;
        }
        if self.tool != Tool::Select {
            self.set_tool(Tool::Select, None);
            return true;
        }
        if self
            .last_view
            .as_ref()
            .is_some_and(|view| groups::open_group(view).is_some())
        {
            self.issue(SandboxCommand::EditScenario(ScenarioEdit::OpenGroup(None)));
            return true;
        }
        false
    }

    /// Whether erasing is armed, which is when the host has to say where the units are.
    pub fn removing(&self) -> bool {
        !self.hidden && self.mode == Mode::Edit && self.tool == Tool::Erase
    }

    fn remember(&mut self, view: &SandboxView) {
        self.play.remember(view);
        self.reference.remember(view);
        self.groups.remember(view);
        self.previewing = view.session.as_ref().is_some_and(|x| x.preview);
        self.recording = is_recording(view);
        self.last_view = Some(view.clone());
        self.mode = view.mode;
        self.paused = view.paused;
        self.can_remove = view.can_remove;
        self.no_return = view.state_unavailable.is_some();
        if !self.authoring_shown && is_authored(view) {
            self.authoring_shown = true;
        }
        if !view.can_spawn && self.tool == Tool::Units {
            self.palette.unit = None;
        }
        if !view.can_remove && self.tool == Tool::Erase {
            self.tool = Tool::Select;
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
    /// host knows, which the tool rail stands above.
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
                .push(hidden_bar(ctx, layout.origin, &mut self.hidden));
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
        // The run looked over in the builder is the Reference tool's, which keeps the builder as
        // it is in Edit (see `set_tool` for its end).
        let builder_view;
        let view = match preview {
            Some(_) => {
                builder_view = SandboxView {
                    mode: Mode::Edit,
                    ..view.clone()
                };
                &builder_view
            }
            None => view,
        };
        let bar = self.draw_bar(ctx, view, &layout, &mut asked);
        // The panels standing over the map, which the pointer's label keeps off.
        let mut panels = vec![bar.bar];
        if let Some(rect) = self.save_menu(ctx, &bar, &mut asked) {
            panels.push(rect);
        }
        let recording = is_recording(view);
        if (view.mode == Mode::Edit && self.tool == Tool::Reference) || recording {
            panels.extend(reference::strip(
                ctx,
                &mut self.reference,
                view,
                preview,
                &bar,
                &mut asked,
            ));
        } else {
            panels.extend(groups::strip(ctx, view, &bar, &mut asked));
        }
        if view.mode == Mode::Edit {
            panels.push(self.draw_rail(ctx, view, screen, minimap, layout.compact));
            let inspector = inspector::draw(ctx, self, view, preview, screen, &mut asked);
            panels.push(inspector);
            out.wheel_rects.push(inspector);
            match self.tool {
                Tool::Units | Tool::Erase => {
                    let placing = self.tool == Tool::Units && self.palette.unit.is_some();
                    if placing || self.tool == Tool::Erase {
                        let outcome = map::armed_layer(
                            ctx,
                            self.tool,
                            view,
                            &mut self.palette,
                            &mut self.drag_origin,
                        );
                        out.hit_rects.extend(outcome.hit_rect);
                        if placing {
                            out.wheel_rects.extend(outcome.hit_rect);
                        }
                        for command in &outcome.commands {
                            if let SandboxCommand::Spawn { unit_id, .. } = command {
                                self.palette.note_placed(*unit_id);
                            }
                        }
                        asked.extend(outcome.commands);
                        if outcome.disarm {
                            self.palette.unit = None;
                        }
                    }
                }
                Tool::Areas => {
                    areas::paint(ctx, view, None);
                    out.hit_rects
                        .extend(areas::map_layer(ctx, &mut self.areas, view, &mut asked));
                }
                Tool::Goals => {
                    let lit = self.authoring.goal_form.as_ref().and_then(|x| x.area);
                    areas::paint(ctx, view, lit);
                }
                Tool::Reference => {
                    asked.extend(self.reference.wanted(view));
                    if preview.is_some() {
                        out.hit_rects.extend(reference::map_layer(
                            ctx,
                            &mut self.reference,
                            view,
                            &mut asked,
                        ));
                    }
                }
                Tool::Select => (),
            }
            if self.tool != Tool::Reference {
                out.hit_rects
                    .extend(groups::map_layer(ctx, &mut self.groups, view, &mut asked));
            }
        }
        let cursor_hint = match view.mode {
            Mode::Edit => map::cursor_hint(self.tool, view, &self.reference, &self.groups),
            _ if recording => reference::recording_cursor_hint(view),
            _ => None,
        };
        if let Some(label) = cursor_hint {
            map::cursor_label(ctx, &label, &panels);
        }
        out.hit_rects.extend(panels);
        self.draw_toast(ctx, &bar);
        for command in asked {
            self.issue(command);
        }
        out.commands = std::mem::take(&mut self.pending);
        out
    }

    /// Draws the bar, returning where it and the controls things hang from are.
    fn draw_bar(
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
        let response = area.show(ctx, |ui| {
            let frame = Frame::NONE
                .fill(theme::TIER0_FILL)
                .corner_radius(corner_radius)
                .shadow(PANEL_SHADOW)
                .inner_margin(Margin::symmetric(8, 6))
                .show(ui, |ui| {
                    row(ui, MODE_SIZE.y, |ui| {
                        ui.spacing_mut().item_spacing = vec2(ITEM_GAP, 0.0);
                        self.bar_contents(ui, view, layout.compact, asked, &mut places);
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
        compact: bool,
        asked: &mut Vec<SandboxCommand>,
        places: &mut BarPlaces,
    ) {
        if let Some(mode) = mode_switch(ui, view, compact) {
            asked.push(SandboxCommand::SetMode(mode));
        }
        scenario_title(ui, view, compact);

        if view.mode == Mode::Play {
            divider(ui);
            let play = play_pause_button(ui, view.paused, PLAY_SIZE);
            let play_title = match view.paused {
                true => tr!("sandbox.resume", "Resume"),
                false => tr!("sandbox.pause", "Pause"),
            };
            hint(ui, &play, &play_title, None, &[PAUSE_KEY]);
            if play.clicked() {
                asked.push(SandboxCommand::SetPaused(!view.paused));
            }
            // A take is of one run, so there is none to start over while recording.
            if !is_recording(view) {
                let label = tr!("sandbox.restart", "Restart");
                let restart = chip(
                    ui,
                    ChipSpec::new(Icon::Restart, &label, true).enabled(can_restart(view)),
                );
                let note = view.state_unavailable.map(|_| {
                    tr!(
                        "sandbox.restartNoReturn",
                        "This map can't go back to the edited position."
                    )
                });
                hint(ui, &restart, &label, note.as_deref(), &[RESTART_KEY]);
                if restart.clicked() {
                    asked.push(SandboxCommand::RestartPlay);
                }
            }
            if let Some(speed) = speed_stepper(ui, view) {
                asked.push(SandboxCommand::SetSpeed(speed));
            }
            let step = chip(
                ui,
                ChipSpec::new(Icon::Step, &tr!("sandbox.step", "Step"), true),
            );
            let step_note = match view.paused {
                true => tr!("sandbox.stepNote", "Moves the game on by one frame."),
                false => tr!(
                    "sandbox.stepWhileRunning",
                    "Pauses the game and moves it on by one frame."
                ),
            };
            hint(
                ui,
                &step,
                &tr!("sandbox.stepTitle", "Step one frame"),
                Some(&step_note),
                &[],
            );
            if step.clicked() {
                if !view.paused {
                    asked.push(SandboxCommand::SetPaused(true));
                }
                asked.push(SandboxCommand::StepFrame);
            }
            // Where Play can't go back to the edited position, Edit itself carries on from here.
            if can_restart(view) {
                divider(ui);
                let label = tr!("sandbox.editFromHere", "Edit from here");
                let edit = chip(ui, ChipSpec::new(Icon::Edit, &label, false));
                let note = tr!(
                    "sandbox.editFromHereNote",
                    "Stops on this moment and edits it, in place of the position Play started from."
                );
                hint(ui, &edit, &label, Some(&note), &[]);
                if edit.clicked() {
                    asked.push(SandboxCommand::EditFromHere);
                }
            }
        }

        // A narrow screen has no room for Save beside Play's named chip, and Play can't save.
        if !(compact && view.mode == Mode::Play) {
            divider(ui);
            places.save = self.save_button(ui, view, compact);
        }
        divider(ui);
        let hide = hide_button(ui);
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

    /// The bar's Save: the one filled button, with the way to Save as new on its chevron. Saves
    /// only the edited position, so it waits for Edit. Returns where it is.
    fn save_button(&mut self, ui: &mut Ui, view: &SandboxView, compact: bool) -> Rect {
        let scenario = &view.scenario;
        let enabled = view.mode == Mode::Edit && scenario.unavailable.is_none() && !scenario.saving;
        let label = match scenario.saving {
            true => tr!("sandbox.saving", "Saving"),
            false => tr!("sandbox.scenarioSave", "Save"),
        };
        let spec = text::button_label(13.0).with_letter_spacing(1.4);
        let width = match compact {
            true => SAVE_WIDTH_COMPACT,
            false => SAVE_WIDTH,
        };
        let plate = match enabled {
            true => ButtonPlate::primary(),
            false => ButtonPlate::locked(),
        };
        let mut rect = Rect::NOTHING;
        ui.scope(|ui| {
            ui.spacing_mut().item_spacing.x = 2.0;
            let main = ui
                .add_enabled_ui(enabled, |ui| {
                    widgets::plate_button(ui, &spec, &label, vec2(width, MODE_SIZE.y), plate)
                })
                .inner;
            let more = ui
                .add_enabled_ui(enabled, |ui| chevron_button(ui, self.save_menu_open))
                .inner;
            rect = main.rect.union(more.rect);
            let note = match (view.mode, scenario.unavailable) {
                (_, Some(ScenarioUnavailable::MapSettings)) => tr!(
                    "sandbox.scenarioUnavailableMapSettings",
                    "Not available in games played under the map's settings."
                ),
                (_, Some(ScenarioUnavailable::NotSupported)) => {
                    tr!("sandbox.stateUnavailable", "Not available in this game.")
                }
                (Mode::Play | Mode::Scenario, None) => tr!(
                    "sandbox.saveInEdit",
                    "Save writes the edited position. Go back to Edit to save it, or pick Edit \
                     from here to save this moment."
                ),
                (Mode::Edit, None) => match &scenario.name {
                    Some(name) => tr!(
                        "sandbox.saveOverNote",
                        "Saves the edited position over “{{name}}”.",
                        name = name
                    ),
                    None => tr!(
                        "sandbox.saveNewNote",
                        "Saves the edited position as a new scenario."
                    ),
                },
            };
            hint(
                ui,
                &main,
                &tr!("sandbox.saveTitle", "Save scenario"),
                Some(&note),
                &[],
            );
            if main.clicked() {
                self.save_menu_open = false;
                self.issue(SandboxCommand::SaveScenario { as_new: false });
            }
            if more.clicked() {
                self.save_menu_open = !self.save_menu_open;
            }
        });
        if !enabled {
            self.save_menu_open = false;
        }
        rect
    }

    /// The menu under Save's chevron, while it is open. Returns where it is.
    fn save_menu(
        &mut self,
        ctx: &Context,
        bar: &BarPlaces,
        asked: &mut Vec<SandboxCommand>,
    ) -> Option<Rect> {
        if !self.save_menu_open {
            return None;
        }
        let menu = widgets::popup_menu(
            ctx,
            Id::new("sb_sandbox_save_menu"),
            bar.save,
            MenuSide::Below,
            Align::Max,
            SAVE_MENU_WIDTH,
            |ui| {
                let label = tr!("sandbox.scenarioSaveAsNew", "Save as new");
                let spec = text::body(14.0, BodyWeight::Regular);
                let (rect, response) =
                    ui.allocate_exact_size(vec2(ui.available_width(), 34.0), Sense::click());
                widgets::state_overlay(ui, &response, rect, theme::radius(theme::RADIUS_CHIP));
                let galley = spec.galley(ui, &label);
                text::paint(
                    ui.painter(),
                    pos2(rect.left() + 10.0, rect.center().y - galley.size().y * 0.5),
                    galley,
                );
                response.clicked()
            },
        );
        if menu.inner {
            asked.push(SandboxCommand::SaveScenario { as_new: true });
            self.save_menu_open = false;
        } else if menu.clicked_outside {
            self.save_menu_open = false;
        }
        Some(menu.rect)
    }

    /// Draws the tool rail above the minimap, returning where it is.
    fn draw_rail(
        &mut self,
        ctx: &Context,
        view: &SandboxView,
        screen: Rect,
        minimap: Option<Rect>,
        compact: bool,
    ) -> Rect {
        // The console's art rises above the minimap's own rect, so the rail stands above whichever
        // is higher.
        let console_top = screen.top() + screen.height() * CONSOLE_TOP;
        let minimap_top = minimap.map_or(console_top, |x| x.top().min(console_top));
        let size = match compact {
            true => RAIL_BUTTON_COMPACT,
            false => RAIL_BUTTON,
        };
        let tools = [
            (
                Tool::Select,
                Icon::Select,
                tr!("sandbox.toolSelect", "Select"),
                true,
            ),
            (
                Tool::Units,
                Icon::Units,
                tr!("sandbox.toolUnits", "Units"),
                view.can_spawn,
            ),
            (
                Tool::Erase,
                Icon::Erase,
                tr!("sandbox.toolErase", "Erase"),
                view.can_remove,
            ),
            (
                Tool::Areas,
                Icon::Areas,
                tr!("sandbox.toolAreas", "Areas"),
                true,
            ),
            (
                Tool::Goals,
                Icon::Goals,
                tr!("sandbox.toolGoals", "Goals"),
                true,
            ),
            (
                Tool::Reference,
                Icon::Reference,
                tr!("sandbox.toolReference", "Reference"),
                true,
            ),
        ];
        let inner_height = size.y * tools.len() as f32 + RAIL_GAP * (tools.len() - 1) as f32;
        let height = inner_height + RAIL_PAD * 2.0;
        let origin = pos2(screen.left() + EDGE_GAP, minimap_top - EDGE_GAP - height);
        Area::new(Id::new("sb_sandbox_rail"))
            .order(Order::Middle)
            .constrain(false)
            .fixed_pos(origin)
            .show(ctx, |ui| {
                let corner_radius = theme::radius(theme::RADIUS_PANEL);
                let frame = Frame::NONE
                    .fill(theme::TIER0_FILL)
                    .corner_radius(corner_radius)
                    .shadow(PANEL_SHADOW)
                    .inner_margin(Margin::same(RAIL_PAD as i8))
                    .show(ui, |ui| {
                        ui.spacing_mut().item_spacing = vec2(0.0, RAIL_GAP);
                        // A reference run kept while what it was recorded on changed is marked on
                        // its tool, with what changed on the tool's card.
                        let stale = view
                            .scenario_draft
                            .as_ref()
                            .and_then(|x| x.stale_reference());
                        for (tool, icon, label, enabled) in tools {
                            let response =
                                rail_button(ui, icon, &label, size, self.tool == tool, enabled);
                            let stale = stale.as_ref().filter(|_| tool == Tool::Reference);
                            if stale.is_some() {
                                paint_warning_badge(
                                    ui.painter(),
                                    response.rect.right_top() + vec2(-9.0, 9.0),
                                );
                            }
                            let note = match tool {
                                Tool::Select => tr!(
                                    "sandbox.toolSelectNote",
                                    "Select and order any player's units."
                                ),
                                Tool::Units => {
                                    tr!("sandbox.toolUnitsNote", "Place units for any player.")
                                }
                                Tool::Erase => {
                                    tr!(
                                        "sandbox.toolEraseNote",
                                        "Click or box units to erase them."
                                    )
                                }
                                Tool::Goals => tr!(
                                    "sandbox.toolGoalsNote",
                                    "Set what an attempt has to do to pass, and what fails it."
                                ),
                                Tool::Areas => tr!(
                                    "sandbox.toolAreasNote",
                                    "Draw and name the areas of the map that goals refer to."
                                ),
                                Tool::Reference => match stale {
                                    Some(stale) => stale.clone(),
                                    None => tr!(
                                        "sandbox.toolReferenceNote",
                                        "Record how the scenario is played, and add moments of \
                                         coaching along it."
                                    ),
                                },
                            };
                            hint(
                                ui,
                                &response,
                                &label,
                                Some(&note),
                                &["Alt", tool_keycap(tool)],
                            );
                            if response.clicked() {
                                self.set_tool(tool, None);
                            }
                        }
                    });
                ui.painter().add(Shape::rect_stroke(
                    frame.response.rect,
                    corner_radius,
                    Stroke::new(theme::HAIRLINE, theme::TIER0_STROKE),
                    StrokeKind::Inside,
                ));
                frame.response.rect
            })
            .inner
    }

    /// Draws the notice of the last save, under the bar. It takes no input.
    fn draw_toast(&mut self, ctx: &Context, bar: &BarPlaces) {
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
            .fixed_pos(pos2(bar.bar.left(), bar.bar.bottom() + TOAST_GAP));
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

    pub(crate) fn tool(&self) -> Tool {
        self.tool
    }

    /// Whether the builder shows the scenario's own parts (see [`Self::authoring_shown`]).
    pub(crate) fn shows_authoring(&self) -> bool {
        self.authoring_shown
    }

    /// Picks `tool`, and the unit the Units tool places and how many, as the player's own clicks
    /// would: the palette lists the race of the unit picked.
    pub fn set_tool(&mut self, tool: Tool, unit: Option<(u16, u8)>) {
        // Putting the Reference tool away leaves the run it was looking over.
        if self.previewing && tool != Tool::Reference {
            self.previewing = false;
            self.pending
                .push(SandboxCommand::Session(SessionCommand::Leave));
        }
        if matches!(tool, Tool::Goals | Tool::Areas | Tool::Reference) {
            self.authoring_shown = true;
        }
        self.tool = tool;
        self.drag_origin = None;
        self.palette.unit = None;
        self.authoring.reset();
        self.areas.reset();
        self.reference.reset();
        self.groups.reset();
        if let Some((unit_id, count)) = unit.filter(|_| tool == Tool::Units) {
            self.palette.unit = Some(unit_id);
            self.palette.race = SpawnRace::ALL.into_iter().find(|&race| {
                roster(race, false).contains(&unit_id) || roster(race, true).contains(&unit_id)
            });
            self.palette.count = PLACE_COUNTS
                .iter()
                .position(|&x| x >= count)
                .unwrap_or(PLACE_COUNTS.len() - 1);
        }
    }
}

/// Room between two controls on the bar.
const ITEM_GAP: f32 = 8.0;

/// The size of each segment of the mode switch, which is as tall as the bar's controls. A compact
/// bar names only the mode the game is in, the others a glyph each.
const MODE_SIZE: Vec2 = vec2(88.0, 38.0);
const MODE_WIDTH_COMPACT: f32 = 70.0;
const MODE_GLYPH_WIDTH: f32 = 40.0;

/// The size of the bar's play control: the replay plate's, as tall as the bar's other controls.
const PLAY_SIZE: Vec2 = vec2(42.0, 34.0);

/// The width of the speed stepper's rung, which fits the widest of [`SPEED_LABELS`].
const RUNG_WIDTH: f32 = 42.0;

/// The size of a chip's glyph.
const ICON_SIZE: f32 = 18.0;

/// How wide the scenario's name may run on the bar.
const TITLE_WIDTH: f32 = 228.0;
const TITLE_WIDTH_COMPACT: f32 = 150.0;
/// Play's controls leave a narrow screen's bar less room for the title.
const TITLE_WIDTH_COMPACT_PLAY: f32 = 110.0;

/// How wide Save is, and the menu under its chevron.
const SAVE_WIDTH: f32 = 96.0;
const SAVE_WIDTH_COMPACT: f32 = 76.0;
const SAVE_MENU_WIDTH: f32 = 180.0;
const CHEVRON_WIDTH: f32 = 24.0;

/// A tool rail button, with its name under its glyph, or the glyph alone on a compact screen.
const RAIL_BUTTON: Vec2 = vec2(68.0, 58.0);
const RAIL_BUTTON_COMPACT: Vec2 = vec2(46.0, 44.0);
const RAIL_GAP: f32 = 6.0;
const RAIL_PAD: f32 = 6.0;

/// How far the rail and the inspector stand from the edges of the screen and what they stand by.
const EDGE_GAP: f32 = 12.0;

/// Where the console's art beside the minimap rises to, as a share of the screen's height.
const CONSOLE_TOP: f32 = 696.0 / 1080.0;

/// How far below the bar the notice of a save stands.
const TOAST_GAP: f32 = 10.0;

/// The height of a row that holds a keycap.
const KEYCAP_ROW_HEIGHT: f32 = 22.0;

/// The ambient panels' shadow.
const PANEL_SHADOW: Shadow = Shadow {
    offset: [0, 2],
    blur: 10,
    spread: 0,
    color: Color32::from_black_alpha(89),
};

/// Where the bar stands on a screen, and whether its controls have room for their names.
#[derive(Copy, Clone)]
struct BarLayout {
    origin: Pos2,
    compact: bool,
    /// Where the band the bar stands in ends, at the resource readout.
    band_end: f32,
}

/// Where the band the bar stands in starts, past the network chip in the screen's top left corner,
/// on a 1080-point-tall screen; it scales with the screen's height, as the chip does.
const BAND_START: f32 = 136.0;

/// How wide the resource readout in the screen's top right corner is on a 1080-point-tall screen;
/// it scales with the screen's height.
const RESOURCES_WIDTH: f32 = 480.0;

/// The narrowest band the bar's controls are named in.
const NAMED_BAND: f32 = 1173.0;

impl BarLayout {
    fn for_screen(screen: Rect) -> BarLayout {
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
    bar: Rect,
    save: Rect,
}

impl Default for BarPlaces {
    fn default() -> BarPlaces {
        BarPlaces {
            bar: Rect::NOTHING,
            save: Rect::NOTHING,
        }
    }
}

/// Whether the game is a scenario already: saved, started from one, or with goals, areas, a
/// reference run, moments or a side controlled otherwise than holding still.
fn is_authored(view: &SandboxView) -> bool {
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

/// Whether there is a scenario to try: one being made with something to pass, which an attempt
/// needs.
fn has_try(view: &SandboxView) -> bool {
    view.scenario_draft.as_ref().is_some_and(|x| x.playable())
}

/// Whether a take is being recorded.
fn is_recording(view: &SandboxView) -> bool {
    view.scenario_draft.as_ref().is_some_and(|x| x.recording)
}

/// Whether Play can be run from the edited position again: not where the game can't go back to it,
/// nor while recording, whose take is of one run.
fn can_restart(view: &SandboxView) -> bool {
    view.mode == Mode::Play && view.state_unavailable.is_none() && !is_recording(view)
}

/// The switch between Edit, Play and Try, the first thing on the bar and the boldest: a segment
/// for each, the mode the game is in lit. Try is there only once the scenario has something to
/// pass, and disabled, with the reason on its card, in a game that can't go back to the edited
/// position. Returns the mode the player switched to.
fn mode_switch(ui: &mut Ui, view: &SandboxView, compact: bool) -> Option<Mode> {
    let width = |mode: Mode| match (compact, view.mode == mode) {
        (false, _) => MODE_SIZE.x,
        (true, true) => MODE_WIDTH_COMPACT,
        (true, false) => MODE_GLYPH_WIDTH,
    };
    let mut modes = vec![
        (Mode::Edit, Icon::Edit, tr!("sandbox.modeEdit", "Edit")),
        (Mode::Play, Icon::Play, tr!("sandbox.modePlay", "Play")),
    ];
    if has_try(view) {
        modes.push((Mode::Scenario, Icon::Try, tr!("sandbox.modeTry", "Try")));
    }
    let can_try = view.state_unavailable.is_none();
    let (rect, _) = ui.allocate_exact_size(
        vec2(modes.iter().map(|x| width(x.0)).sum(), MODE_SIZE.y),
        Sense::hover(),
    );
    let corner_radius = theme::radius(theme::RADIUS_CHIP);
    ui.painter().add(Shape::rect_stroke(
        rect,
        corner_radius,
        Stroke::new(theme::HAIRLINE, theme::alpha(BLUE70, 0.45)),
        StrokeKind::Inside,
    ));
    let mut switched = None;
    let mode_at: Vec<Mode> = modes.iter().map(|x| x.0).collect();
    let mut left = rect.left();
    for (index, (mode, icon, label)) in modes.into_iter().enumerate() {
        let half = Rect::from_min_size(pos2(left, rect.top()), vec2(width(mode), rect.height()));
        left = half.right();
        let enabled = mode != Mode::Scenario || can_try;
        let sense = match enabled {
            true => Sense::click(),
            false => Sense::hover(),
        };
        let response = ui.interact(half, Id::new(("sb_sandbox_mode", index)), sense);
        let active = view.mode == mode;
        if index > 0 && !active && view.mode != mode_at[index - 1] {
            // A hairline between two segments neither of which is lit.
            ui.painter().add(Shape::line_segment(
                [
                    pos2(half.left(), half.top() + 9.0),
                    pos2(half.left(), half.bottom() - 9.0),
                ],
                Stroke::new(theme::HAIRLINE, theme::alpha(BLUE70, 0.3)),
            ));
        }
        let painter = ui.painter();
        if active {
            let lit = half.shrink(2.0);
            painter.rect_filled(lit, theme::radius(2), theme::alpha(BLUE60, 0.55));
            painter.add(Shape::rect_stroke(
                lit,
                theme::radius(2),
                Stroke::new(theme::HAIRLINE, BLUE80),
                StrokeKind::Inside,
            ));
        } else if enabled {
            widgets::state_overlay(ui, &response, half, corner_radius);
        }
        if enabled {
            widgets::focus_ring(ui, &response, half, corner_radius);
        }
        let color = match (active, enabled && response.hovered()) {
            (true, _) => BLUE99,
            (false, true) => theme::TEXT_PRIMARY,
            (false, false) => theme::TEXT_SECONDARY,
        };
        let color = match enabled {
            true => color,
            false => theme::alpha(color, theme::DISABLED_OPACITY),
        };
        let named = !compact || active;
        let spec = text::button_label(15.0).with_letter_spacing(1.6);
        let galley = named.then(|| spec.galley(ui, &label));
        let icon_size = 16.0;
        let gap = 6.0;
        let content = icon_size + galley.as_ref().map_or(0.0, |x| gap + x.size().x);
        let x = half.center().x - content * 0.5;
        let painter = ui.painter();
        paint_icon(
            painter,
            pos2(x + icon_size * 0.5, half.center().y),
            icon_size,
            icon,
            color,
        );
        if let Some(galley) = galley {
            text::paint_tinted(
                painter,
                pos2(x + icon_size + gap, half.center().y - galley.size().y * 0.5),
                galley,
                color,
            );
        }
        let note = match mode {
            Mode::Edit => match view.state_unavailable {
                None => tr!(
                    "sandbox.modeEditNote",
                    "Hold the world still to place, erase and order units."
                ),
                Some(_) => tr!(
                    "sandbox.modeEditNoReturn",
                    "Hold the world still. This map can't go back to where Play started: Edit \
                     carries on from where Play stops."
                ),
            },
            Mode::Play => tr!(
                "sandbox.modePlayNote",
                "Run the game from the edited position."
            ),
            Mode::Scenario => match can_try {
                true => tr!(
                    "sandbox.modeTryNote",
                    "Try the scenario from the edited position as a player would."
                ),
                false => tr!(
                    "sandbox.modeTryNoReturn",
                    "This map can't go back to the edited position, so its scenario can't be \
                     tried here."
                ),
            },
        };
        if !active {
            hint(ui, &response, &label, Some(&note), &[]);
        }
        if response.clicked() && !active && enabled {
            switched = Some(mode);
        }
    }
    switched
}

/// The scenario's name, which only the save names, and the map it is on under it.
fn scenario_title(ui: &mut Ui, view: &SandboxView, compact: bool) {
    let max = match (compact, view.mode) {
        (true, Mode::Play) => TITLE_WIDTH_COMPACT_PLAY,
        (true, Mode::Edit | Mode::Scenario) => TITLE_WIDTH_COMPACT,
        (false, _) => TITLE_WIDTH,
    };
    let name_spec = text::player_name(17.0);
    let map_spec = text::body(11.5, BodyWeight::Regular).with_color(theme::TEXT_DIM);
    let name = name_spec.layout(
        ui.ctx(),
        name_spec.job_truncated(&view.scenario_name(), max),
    );
    let map = map_spec.layout(ui.ctx(), map_spec.job_truncated(&view.map_name, max));
    let width = name.size().x.max(map.size().x).max(40.0);
    let (rect, response) = ui.allocate_exact_size(vec2(width, MODE_SIZE.y), Sense::hover());
    let total = name.size().y + map.size().y - 2.0;
    let top = rect.center().y - total * 0.5;
    let painter = ui.painter();
    let name_height = name.size().y;
    text::paint(painter, pos2(rect.left(), top), name);
    text::paint(painter, pos2(rect.left(), top + name_height - 2.0), map);
    if view.scenario.name.is_none() {
        hint(
            ui,
            &response,
            &tr!("sandbox.untitled", "Untitled"),
            Some(&tr!(
                "sandbox.untitledNote",
                "Not saved as a scenario yet. Save names it after the map."
            )),
            &[],
        );
    }
}

/// The chevron beside Save that opens its menu.
fn chevron_button(ui: &mut Ui, open: bool) -> Response {
    let (rect, response) = ui.allocate_exact_size(vec2(CHEVRON_WIDTH, MODE_SIZE.y), Sense::click());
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

/// One of the rail's tools: a square with its glyph and, where there is room, its name under it.
/// The tool in use is lit in the kit's blue.
fn rail_button(
    ui: &mut Ui,
    icon: Icon,
    label: &str,
    size: Vec2,
    active: bool,
    enabled: bool,
) -> Response {
    let sense = match enabled {
        true => Sense::click(),
        false => Sense::hover(),
    };
    ui.scope(|ui| {
        let (rect, response) = ui.allocate_exact_size(size, sense);
        if !ui.is_rect_visible(rect) {
            return response;
        }
        if !enabled {
            ui.multiply_opacity(theme::DISABLED_OPACITY);
        }
        let corner_radius = theme::radius(theme::RADIUS_CHIP);
        let painter = ui.painter();
        if active {
            painter.rect_filled(rect, corner_radius, theme::alpha(BLUE60, 0.45));
            for (grow, alpha) in [(1.0, 0.3), (2.0, 0.15)] {
                painter.add(Shape::rect_stroke(
                    rect.expand(grow),
                    theme::radius(theme::RADIUS_CHIP + grow as u8),
                    Stroke::new(theme::HAIRLINE, theme::alpha(BLUE60, alpha)),
                    StrokeKind::Inside,
                ));
            }
        }
        painter.add(Shape::rect_stroke(
            rect,
            corner_radius,
            Stroke::new(
                theme::HAIRLINE,
                match active {
                    true => BLUE80,
                    false => theme::CHIP_STROKE,
                },
            ),
            StrokeKind::Inside,
        ));
        if enabled && !active {
            widgets::state_overlay(ui, &response, rect, corner_radius);
        }
        widgets::focus_ring(ui, &response, rect, corner_radius);
        let color = if active {
            BLUE99
        } else if enabled && response.hovered() {
            theme::TEXT_PRIMARY
        } else {
            theme::TEXT_SECONDARY
        };
        let painter = ui.painter();
        let named = size.y >= RAIL_BUTTON.y;
        match named {
            true => {
                paint_icon(painter, rect.center() - vec2(0.0, 9.0), 22.0, icon, color);
                let spec = text::body(11.5, BodyWeight::Medium).with_letter_spacing(0.4);
                let galley = spec.galley(ui, label);
                text::paint_tinted(
                    ui.painter(),
                    pos2(
                        rect.center().x - galley.size().x * 0.5,
                        rect.bottom() - 7.0 - galley.size().y,
                    ),
                    galley,
                    color,
                );
            }
            false => paint_icon(painter, rect.center(), 22.0, icon, color),
        }
        response
    })
    .inner
}

/// A small warning mark centred on `center`: an exclamation mark on a disc in the warning colour.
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

/// One of the bar's chips.
struct ChipSpec<'a> {
    icon: Icon,
    label: &'a str,
    compact: bool,
    enabled: bool,
    danger: bool,
}

impl<'a> ChipSpec<'a> {
    fn new(icon: Icon, label: &'a str, compact: bool) -> ChipSpec<'a> {
        ChipSpec {
            icon,
            label,
            compact,
            enabled: true,
            danger: false,
        }
    }

    fn enabled(mut self, enabled: bool) -> Self {
        self.enabled = enabled;
        self
    }

    fn danger(mut self) -> Self {
        self.danger = true;
        self
    }
}

/// The style of a chip's label.
fn chip_label_spec() -> text::TextSpec {
    text::body(12.5, BodyWeight::Medium).with_letter_spacing(0.8)
}

/// A chip: an outline holding a glyph, and a name where there is room for one. A disabled chip
/// still senses the pointer, so its card can say why.
fn chip(ui: &mut Ui, spec: ChipSpec<'_>) -> Response {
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
        let edge = match spec.danger {
            true => theme::alpha(theme::TEXT_NEGATIVE, 0.4),
            false => theme::CHIP_STROKE,
        };
        ui.painter().add(Shape::rect_stroke(
            rect,
            corner_radius,
            Stroke::new(theme::HAIRLINE, edge),
            StrokeKind::Inside,
        ));
        if spec.enabled {
            widgets::state_overlay(ui, &response, rect, corner_radius);
            widgets::focus_ring(ui, &response, rect, corner_radius);
        }
        let color = if spec.danger {
            theme::TEXT_DANGER
        } else if spec.enabled && response.hovered() {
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

/// The control that hides the controls: a square of the kit's icon buttons.
fn hide_button(ui: &mut Ui) -> Response {
    let size = Vec2::splat(theme::HIT_PANEL);
    let (rect, response) = ui.allocate_exact_size(size, Sense::click());
    if ui.is_rect_visible(rect) {
        let corner_radius = theme::radius(theme::RADIUS_TIGHT);
        ui.painter().add(Shape::rect_stroke(
            rect,
            corner_radius,
            Stroke::new(theme::HAIRLINE, theme::alpha(BLUE70, 0.35)),
            StrokeKind::Inside,
        ));
        widgets::state_overlay(ui, &response, rect, corner_radius);
        widgets::focus_ring(ui, &response, rect, corner_radius);
        let color = match response.hovered() {
            true => theme::TEXT_PRIMARY,
            false => GREY_BLUE80,
        };
        paint_icon(ui.painter(), rect.center(), ICON_SIZE, Icon::Hide, color);
    }
    response
}

/// A hairline standing between two groups of the bar's controls.
fn divider(ui: &mut Ui) {
    let (rect, _) = ui.allocate_exact_size(vec2(3.0, 24.0), Sense::hover());
    ui.painter().add(Shape::line_segment(
        [
            pos2(rect.center().x, rect.top()),
            pos2(rect.center().x, rect.bottom()),
        ],
        Stroke::new(theme::HAIRLINE, theme::TIER0_STROKE),
    ));
}

/// The speed stepper: the replay plate's double arrows either side of the speed. Returns the speed
/// the player stepped to.
fn speed_stepper(ui: &mut Ui, view: &SandboxView) -> Option<usize> {
    let last = SPEED_LABELS.len() - 1;
    let speed = view.speed.min(last);
    let mut asked = None;
    ui.scope(|ui| {
        ui.spacing_mut().item_spacing.x = 4.0;
        let slower = speed_end(ui, SpeedArrow::Slower, view.can_change_speed && speed > 0);
        let (rung, _) = ui.allocate_exact_size(vec2(RUNG_WIDTH, theme::HIT_PANEL), Sense::hover());
        let spec = text::numeral(17.0);
        let galley = spec.galley(ui, SPEED_LABELS[speed]);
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

/// The card naming a control, while the pointer rests on it.
fn hint(ui: &Ui, response: &Response, title: &str, note: Option<&str>, keycaps: &[&str]) {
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
    let Some(pointer) = ui.ctx().pointer_hover_pos() else {
        return;
    };
    widgets::tooltip(ui.ctx(), Id::new("sb_sandbox_hint"), pointer, |ui| {
        widgets::hint_card(ui, title, note, keycaps)
    });
}

/// What stands in for the bar while the controls are hidden: a reminder of the key that brings them
/// back, which brings them back when clicked as well. Returns where it is.
fn hidden_bar(ctx: &Context, origin: Pos2, hidden: &mut bool) -> Rect {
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
