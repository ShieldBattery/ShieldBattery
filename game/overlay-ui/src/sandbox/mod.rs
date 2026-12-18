//! The controls of a sandbox game, which the local player plays alone with powers over it: one bar
//! along the top of the screen, between the network chip's corner and the resource readout, with
//! the panels for spawning units and for cheats dropping down from it.
//!
//! The bar holds, left to right: the game's time (pause, speed, a single step), its state (save,
//! load, reset to the start, and saving it as a scenario to play again another day), the powers over
//! what is on the map (spawn, cheats, remove), and the way out (hide the controls, leave). Where the band it stands in is narrow, its chips show only
//! their glyph and the name moves to the card the pointer brings up.
//!
//! Everything the player asks for goes out as a [`SandboxCommand`]; what the game makes of it comes
//! back on a later frame's [`SandboxView`]. The shell owns a [`SandboxUi`], which keeps what is the
//! controls' own: which panel is open, what the spawn form says, whether placing or removing is
//! armed, the notice of the last state change, and whether the whole thing is hidden.

mod icons;
pub mod loading;
mod map;

use egui::epaint::Shadow;
use egui::{
    Align, Area, Color32, Context, Frame, Id, Layout, Margin, Order, Pos2, Rect, Response, Sense,
    Shape, Stroke, StrokeKind, Ui, Vec2, pos2, vec2,
};

use crate::colors::{BLUE60, BLUE70, BLUE80, BLUE99, GREY_BLUE80};
use crate::kit::text::{self, BodyWeight};
use crate::kit::widgets::{self, TagStyle};
use crate::kit::{motion, theme, tiers};
use crate::observer::ProductionIcon;
use crate::playback_controls::{ARROW_SIZE, SpeedArrow, paint_speed_arrow, play_pause_button};
use crate::{tr, tr_plural};
use icons::{Icon, paint_icon};

/// The speeds the game can run at, slowest first, as the bar's stepper names them.
pub const SPEED_LABELS: [&str; 5] = ["×0.5", "×1", "×2", "×4", "×8"];

/// How many units one placement makes, as the spawn form offers them.
pub const SPAWN_COUNTS: [u8; 3] = [1, 6, 12];

/// How much of each resource one press of a resource chip adds.
pub const RESOURCE_GRANTS: [u32; 2] = [1_000, 10_000];

/// The keycap of the key that hides and shows the controls.
pub const HIDE_KEY: &str = "Scroll Lock";

/// The keycap of the key that pauses and resumes the game.
pub const PAUSE_KEY: &str = "Pause";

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

/// Whose units a placement makes.
#[derive(Copy, Clone, PartialEq, Eq, Debug, Default)]
pub enum SpawnOwner {
    /// The local player.
    #[default]
    You,
    /// A player the local player is at war with: the game's computer player where it has one.
    Enemy,
    /// Nobody's: the map's neutral player.
    Neutral,
}

impl SpawnOwner {
    const ALL: [SpawnOwner; 3] = [SpawnOwner::You, SpawnOwner::Enemy, SpawnOwner::Neutral];

    /// The color a placement for this owner is drawn in.
    fn color(self) -> Color32 {
        match self {
            SpawnOwner::You => Color32::from_rgb(102, 187, 106),
            SpawnOwner::Enemy => theme::TEXT_NEGATIVE,
            SpawnOwner::Neutral => GREY_BLUE80,
        }
    }
}

/// A race whose units the spawn form lists.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum SpawnRace {
    Terran,
    Zerg,
    Protoss,
}

impl SpawnRace {
    const ALL: [SpawnRace; 3] = [SpawnRace::Terran, SpawnRace::Zerg, SpawnRace::Protoss];
}

/// The unit ids the spawn form lists for each race, units then buildings, in the order the game's
/// own build menus give them as near as one grid allows.
const TERRAN_UNITS: &[u16] = &[0, 1, 2, 3, 5, 7, 8, 9, 11, 12, 32, 34, 58];
const TERRAN_BUILDINGS: &[u16] = &[106, 109, 110, 111, 113, 114, 124, 125];
const ZERG_UNITS: &[u16] = &[37, 38, 39, 41, 42, 43, 44, 45, 46, 47, 62, 103];
const ZERG_BUILDINGS: &[u16] = &[131, 142, 144];
const PROTOSS_UNITS: &[u16] = &[60, 61, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 83, 84];
const PROTOSS_BUILDINGS: &[u16] = &[154, 156, 160, 162];

/// The unit ids the spawn form lists for `race`, its units or its buildings.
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

/// Every unit the spawn form can list, `describe` giving each one's name in the game's language
/// and its icon.
///
/// The game names a unit with its race first ("Terran Marine"), which the form, listing one race at
/// a time, has no need of: a leading word every unit of a race shares is left off their names.
pub fn spawn_units(
    mut describe: impl FnMut(u16) -> (String, Option<ProductionIcon>),
) -> Vec<SpawnUnitView> {
    let mut units = Vec::new();
    for race in SpawnRace::ALL {
        let start = units.len();
        for unit_id in [roster(race, false), roster(race, true)]
            .into_iter()
            .flatten()
        {
            let (name, icon) = describe(*unit_id);
            units.push(SpawnUnitView {
                unit_id: *unit_id,
                name,
                icon,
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

/// Why the game's state can't be saved, loaded or reset.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum StateUnavailable {
    /// The map runs EUD triggers, which change memory no saved state covers.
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
    /// Burrowed, saved unburrowed.
    Burrowed,
    /// Loaded in a transport or a Bunker, saved standing beside it.
    Loaded,
    /// An egg or a cocoon, saved as what hatches from it.
    Egg,
    /// A building under construction, left out or saved as the Drone it was.
    Constructing,
    /// A building morphing to its next tier, saved as it was before.
    Morphing,
    /// A lifted building, saved landed.
    Lifted,
    /// A worker carrying minerals or gas, saved empty-handed.
    Carrying,
    /// A Carrier or Reaver, saved without its Interceptors or Scarabs.
    Hangar,
    /// A Terran addon, saved standing where it was but attached to no building.
    Addon,
    /// A hallucination, left out.
    Hallucination,
}

impl SimplifiedState {
    /// How `count` units of this kind are named in the notice of a save.
    fn count_text(self, count: u32) -> String {
        match self {
            SimplifiedState::Burrowed => tr!(
                "sandbox.simplifiedBurrowed",
                "{{count}} burrowed",
                count = count
            ),
            SimplifiedState::Loaded => {
                tr!(
                    "sandbox.simplifiedLoaded",
                    "{{count}} loaded",
                    count = count
                )
            }
            SimplifiedState::Egg => tr_plural!(
                "sandbox.simplifiedEgg",
                count,
                one = "{{count}} egg",
                other = "{{count}} eggs",
            ),
            SimplifiedState::Constructing => tr!(
                "sandbox.simplifiedConstructing",
                "{{count}} under construction",
                count = count
            ),
            SimplifiedState::Morphing => tr!(
                "sandbox.simplifiedMorphing",
                "{{count}} morphing",
                count = count
            ),
            SimplifiedState::Lifted => {
                tr!(
                    "sandbox.simplifiedLifted",
                    "{{count}} lifted",
                    count = count
                )
            }
            SimplifiedState::Carrying => tr!(
                "sandbox.simplifiedCarrying",
                "{{count}} carrying resources",
                count = count
            ),
            SimplifiedState::Hangar => tr!(
                "sandbox.simplifiedHangar",
                "{{count}} with Interceptors or Scarabs",
                count = count
            ),
            SimplifiedState::Addon => tr_plural!(
                "sandbox.simplifiedAddon",
                count,
                one = "{{count}} addon, now unattached",
                other = "{{count}} addons, now unattached",
            ),
            SimplifiedState::Hallucination => tr_plural!(
                "sandbox.simplifiedHallucination",
                count,
                one = "{{count}} hallucination",
                other = "{{count}} hallucinations",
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

/// How the last save of the game as a scenario went.
#[derive(Clone, PartialEq, Debug)]
pub struct ScenarioSaveView {
    /// Tells this save from the one before; a new one puts up its notice.
    pub seq: u32,
    pub result: Result<ScenarioSaved, ()>,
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
        Err(()) => return tr!("sandbox.scenarioSaveFailed", "Couldn't save the scenario"),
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
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum SandboxCommand {
    SetPaused(bool),
    /// Simulate one frame of a paused game.
    StepFrame,
    /// Run at the speed [`SPEED_LABELS`] names at this index.
    SetSpeed(usize),
    Save,
    /// Put back the saved state, keeping the current one for [`SandboxCommand::Undo`].
    Load,
    /// Put back the state the game started from, keeping the current one for
    /// [`SandboxCommand::Undo`].
    Reset,
    /// Put back the state the last Load or Reset replaced.
    Undo,
    /// Save the game as a scenario, over the one it was started from or last saved as unless
    /// `as_new` is set.
    SaveScenario {
        as_new: bool,
    },
    SetCheat {
        cheat: Cheat,
        on: bool,
    },
    /// Add this much of both minerals and gas to the local player's.
    AddResources(u32),
    /// Make `count` units of `unit_id` for `owner` around the screen point `at`, in the overlay's
    /// points.
    Spawn {
        unit_id: u16,
        owner: SpawnOwner,
        count: u8,
        at: Pos2,
    },
    /// Remove every unit standing inside this screen rect, in the overlay's points, whoever owns it.
    RemoveIn(Rect),
    /// Remove the units the local player has selected.
    RemoveSelection,
    /// Close the game.
    Leave,
}

/// One unit the spawn form can make, as the host names and draws it.
#[derive(Clone)]
pub struct SpawnUnitView {
    pub unit_id: u16,
    /// What the game calls it, in the game's language.
    pub name: String,
    pub icon: Option<ProductionIcon>,
}

/// What the host knows of the sandbox game this frame.
#[derive(Clone, Default)]
pub struct SandboxView {
    pub paused: bool,
    /// Where on [`SPEED_LABELS`] the game runs.
    pub speed: usize,
    pub can_change_speed: bool,
    /// Why Save, Load and Reset can't be used, or `None` where they can.
    pub state_unavailable: Option<StateUnavailable>,
    /// The game time of the saved state, in seconds, if there is one.
    pub saved_seconds: Option<u64>,
    /// The game time of the state an Undo would put back, in seconds, if there is one.
    pub undo_seconds: Option<u64>,
    /// The cheats this game can turn on, and whether each is.
    pub cheats: Vec<(Cheat, bool)>,
    pub can_add_resources: bool,
    pub can_spawn: bool,
    pub can_remove: bool,
    /// The local player's race, which the spawn form lists first.
    pub local_race: Option<SpawnRace>,
    /// The names and icons of the units of [`spawnable_unit_ids`] the host could read.
    pub units: Vec<SpawnUnitView>,
    /// Whether the local player has nothing left on the map.
    pub nothing_left: bool,
    /// Where each unit on the map stands on screen, in the overlay's points: built only while a
    /// removal is armed (see [`SandboxUi::removing`]), for the count over the box being drawn.
    pub unit_points: Vec<Pos2>,
    pub scenario: ScenarioView,
}

impl SandboxView {
    fn unit(&self, unit_id: u16) -> Option<&SpawnUnitView> {
        self.units.iter().find(|unit| unit.unit_id == unit_id)
    }

    fn cheats_on(&self) -> usize {
        self.cheats.iter().filter(|(_, on)| *on).count()
    }

    fn state_available(&self) -> bool {
        self.state_unavailable.is_none()
    }
}

/// The game time `seconds` as the sandbox writes it, minutes and seconds always two digits each.
pub fn time_text(seconds: u64) -> String {
    let minutes = seconds / 60;
    let seconds = seconds % 60;
    if minutes >= 60 {
        format!("{}:{:02}:{seconds:02}", minutes / 60, minutes % 60)
    } else {
        format!("{minutes:02}:{seconds:02}")
    }
}

/// Which of the bar's panels is open.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
enum DropPanel {
    Spawn,
    Cheats,
    Scenario,
}

/// What a press on the map does.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
enum Armed {
    /// Makes the units the spawn form has picked.
    Place,
    /// Starts a box whose units are removed.
    Remove,
}

/// What the spawn form says.
#[derive(Copy, Clone, Debug, Default)]
struct SpawnForm {
    owner: usize,
    /// The race picked, or `None` for the local player's own.
    race: Option<usize>,
    /// 0 for units, 1 for buildings.
    kind: usize,
    count: usize,
    unit: Option<u16>,
}

impl SpawnForm {
    fn owner(&self) -> SpawnOwner {
        SpawnOwner::ALL[self.owner.min(SpawnOwner::ALL.len() - 1)]
    }

    fn race(&self, view: &SandboxView) -> SpawnRace {
        match self.race {
            Some(race) => SpawnRace::ALL[race.min(SpawnRace::ALL.len() - 1)],
            None => view.local_race.unwrap_or(SpawnRace::Terran),
        }
    }

    fn count(&self) -> u8 {
        SPAWN_COUNTS[self.count.min(SPAWN_COUNTS.len() - 1)]
    }
}

/// The notice of a state change, under the bar.
#[derive(Clone, Debug)]
struct Toast {
    text: String,
    /// Whether it offers to undo the change.
    undo: bool,
    /// Whether it says enough to need longer to read than a few words.
    long: bool,
    /// When it was first drawn, which is when its hold starts.
    since: Option<f64>,
}

/// How long a notice stays, in seconds: long enough to reach for its Undo where it has one, or to
/// read it where it says more than a few words.
const TOAST_SECS: f64 = 2.0;
const TOAST_UNDO_SECS: f64 = 6.0;
const TOAST_LONG_SECS: f64 = 6.0;

/// The controls' own state, which the shell keeps across frames.
#[derive(Default)]
pub struct SandboxUi {
    hidden: bool,
    open: Option<DropPanel>,
    form: SpawnForm,
    armed: Option<Armed>,
    toast: Option<Toast>,
    /// Where the box an armed removal is being dragged out as started.
    drag_origin: Option<Pos2>,
    /// Commands asked for since the last frame by keys and menus, which the next frame sends.
    pub(crate) pending: Vec<SandboxCommand>,
    /// What the last frame was told, which keys pressed between frames act on.
    paused: bool,
    can_remove: bool,
    saved_seconds: Option<u64>,
    undo_seconds: Option<u64>,
    game_seconds: u64,
    /// The scenario save whose notice has been put up.
    scenario_save_seen: Option<u32>,
}

/// What a frame of the controls produced.
#[derive(Default)]
pub struct SandboxFrame {
    pub commands: Vec<SandboxCommand>,
    /// The screen rects the controls own this frame.
    pub hit_rects: Vec<Rect>,
}

impl SandboxUi {
    /// Asks for `command`, which goes out with the next frame, putting up the notice it calls for.
    pub fn issue(&mut self, command: SandboxCommand) {
        let toast = match command {
            SandboxCommand::Save => Some((
                tr!(
                    "sandbox.savedAt",
                    "Saved at {{time}}",
                    time = time_text(self.game_seconds)
                ),
                false,
            )),
            SandboxCommand::Load => self.saved_seconds.map(|seconds| {
                (
                    tr!(
                        "sandbox.loaded",
                        "Loaded {{time}}",
                        time = time_text(seconds)
                    ),
                    true,
                )
            }),
            SandboxCommand::Reset => Some((tr!("sandbox.resetDone", "Back to the start"), true)),
            SandboxCommand::Undo => Some((
                tr!(
                    "sandbox.undone",
                    "Back to {{time}}",
                    time = time_text(self.undo_seconds.unwrap_or(self.game_seconds))
                ),
                false,
            )),
            _ => None,
        };
        if let Some((text, undo)) = toast {
            self.toast = Some(Toast {
                text,
                undo,
                long: false,
                since: None,
            });
        }
        self.pending.push(command);
    }

    /// Hides the controls, or shows them again.
    pub fn toggle_hidden(&mut self) {
        self.hidden = !self.hidden;
        if self.hidden {
            self.armed = None;
            self.open = None;
        }
    }

    pub fn is_hidden(&self) -> bool {
        self.hidden
    }

    /// Pauses the game, or resumes it, as the Pause key does.
    pub fn toggle_paused(&mut self) {
        self.issue(SandboxCommand::SetPaused(!self.paused));
    }

    /// Removes the local player's selected units, as Delete does, returning whether it could.
    pub fn remove_selection(&mut self) -> bool {
        if !self.can_remove {
            return false;
        }
        self.issue(SandboxCommand::RemoveSelection);
        true
    }

    /// Lets go of whatever `Esc` lets go of first: an armed placement or removal, then an open
    /// panel. Returns whether there was anything.
    pub fn escape(&mut self) -> bool {
        if self.armed.take().is_some() {
            return true;
        }
        self.open.take().is_some()
    }

    /// Whether a removal is armed, which is when the host has to say where the units are.
    pub fn removing(&self) -> bool {
        !self.hidden && self.armed == Some(Armed::Remove)
    }

    fn remember(&mut self, view: &SandboxView, game_seconds: u64) {
        self.paused = view.paused;
        self.can_remove = view.can_remove;
        self.saved_seconds = view.saved_seconds;
        self.undo_seconds = view.undo_seconds;
        self.game_seconds = game_seconds;
        if !view.can_spawn && self.armed == Some(Armed::Place) {
            self.armed = None;
        }
        if !view.can_remove && self.armed == Some(Armed::Remove) {
            self.armed = None;
        }
        if let Some(save) = &view.scenario.last_save
            && self.scenario_save_seen != Some(save.seq)
        {
            self.scenario_save_seen = Some(save.seq);
            let text = scenario_saved_text(save);
            self.toast = Some(Toast {
                long: text.contains('\n'),
                text,
                undo: false,
                since: None,
            });
        }
    }

    /// Draws the controls for one frame. `game_press` is whether the game took a press of the
    /// primary button since the last frame, which puts an open panel away.
    pub fn frame(
        &mut self,
        ctx: &Context,
        view: &SandboxView,
        game_seconds: u64,
        game_press: bool,
    ) -> SandboxFrame {
        self.remember(view, game_seconds);
        let mut out = SandboxFrame::default();
        if game_press && self.armed.is_none() {
            self.open = None;
        }
        let screen = ctx.viewport_rect();
        let layout = BarLayout::for_screen(screen);
        if self.hidden {
            if let Some(rect) = hidden_bar(ctx, layout.origin, &mut self.hidden) {
                out.hit_rects.push(rect);
            }
            self.toast = None;
        } else {
            let mut asked = Vec::new();
            let bar = self.draw_bar(ctx, view, &layout, &mut asked);
            out.hit_rects.push(bar.bar);
            if view.paused {
                paused_tag(ctx, pos2(bar.play.left(), bar.bar.bottom() + 6.0));
            }
            match self.open {
                Some(DropPanel::Cheats) => {
                    let rect = cheats_panel(ctx, view, &bar, &mut asked);
                    out.hit_rects.push(rect);
                }
                Some(DropPanel::Spawn) => {
                    let rect = self.spawn_panel(ctx, view, &bar);
                    out.hit_rects.push(rect);
                }
                Some(DropPanel::Scenario) => {
                    let rect = scenario_panel(ctx, view, &bar, &mut asked);
                    out.hit_rects.push(rect);
                    // Put away for the notice of the save, which stands where the panel does.
                    if asked
                        .iter()
                        .any(|x| matches!(x, SandboxCommand::SaveScenario { .. }))
                    {
                        self.open = None;
                    }
                }
                None => {}
            }
            if let Some(rect) = self.draw_toast(ctx, &bar, &mut asked) {
                out.hit_rects.push(rect);
            }
            if view.nothing_left
                && let Some(rect) = map::nothing_left(ctx, view, &mut asked)
            {
                out.hit_rects.push(rect);
            }
            if let Some(armed) = self.armed {
                let outcome = map::armed_layer(ctx, armed, view, &self.form, &mut self.drag_origin);
                out.hit_rects.extend(outcome.hit_rect);
                asked.extend(outcome.commands);
                if outcome.disarm {
                    self.armed = None;
                    if armed == Armed::Place {
                        self.open = None;
                    }
                }
            }
            for command in asked {
                self.issue(command);
            }
        }
        out.commands = std::mem::take(&mut self.pending);
        out
    }

    /// Draws the bar, returning where it and the controls panels hang from are.
    fn draw_bar(
        &mut self,
        ctx: &Context,
        view: &SandboxView,
        layout: &BarLayout,
        asked: &mut Vec<SandboxCommand>,
    ) -> BarPlaces {
        let compact = layout.compact;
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
                .inner_margin(Margin::symmetric(12, 6))
                .show(ui, |ui| {
                    row(ui, theme::HIT_PANEL, |ui| {
                        ui.spacing_mut().item_spacing = vec2(ITEM_GAP, 0.0);
                        self.bar_contents(ui, view, compact, asked, &mut places);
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
        widgets::tag(ui, &tr!("sandbox.tag", "Sandbox"), TagStyle::Amber);

        // Time.
        let play = play_pause_button(ui, view.paused, PLAY_SIZE);
        places.play = play.rect;
        let play_title = match view.paused {
            true => tr!("sandbox.resume", "Resume"),
            false => tr!("sandbox.pause", "Pause"),
        };
        hint(ui, &play, &play_title, None, &[PAUSE_KEY]);
        if play.clicked() {
            asked.push(SandboxCommand::SetPaused(!view.paused));
        }
        if let Some(speed) = speed_stepper(ui, view) {
            asked.push(SandboxCommand::SetSpeed(speed));
        }
        let step = chip(
            ui,
            ChipSpec::new(Icon::Step, &tr!("sandbox.step", "Step"), compact).enabled(view.paused),
        );
        let step_note = match view.paused {
            true => tr!("sandbox.stepNote", "Moves the game on by one frame."),
            false => tr!("sandbox.stepPausedOnly", "Pause the game first."),
        };
        hint(
            ui,
            &step,
            &tr!("sandbox.stepTitle", "Step one frame"),
            Some(&step_note),
            &[],
        );
        if step.clicked() {
            asked.push(SandboxCommand::StepFrame);
        }
        divider(ui);

        // State.
        let available = view.state_available();
        let unavailable_note = view.state_unavailable.map(|reason| match reason {
            StateUnavailable::EudTriggers => tr!(
                "sandbox.stateUnavailableEud",
                "Not available on maps with EUD triggers."
            ),
            StateUnavailable::NotSupported => {
                tr!("sandbox.stateUnavailable", "Not available in this game.")
            }
        });
        let save = chip(
            ui,
            ChipSpec::new(Icon::Save, &tr!("sandbox.save", "Save"), compact).enabled(available),
        );
        let save_note = unavailable_note
            .clone()
            .unwrap_or_else(|| tr!("sandbox.saveNote", "Keep this moment. Load returns to it."));
        hint(
            ui,
            &save,
            &tr!("sandbox.save", "Save"),
            Some(&save_note),
            &[],
        );
        if save.clicked() {
            asked.push(SandboxCommand::Save);
        }
        let load = chip(
            ui,
            ChipSpec::new(Icon::Load, &tr!("sandbox.load", "Load"), compact)
                .enabled(available && view.saved_seconds.is_some()),
        );
        let load_title = match view.saved_seconds {
            Some(seconds) => tr!(
                "sandbox.loadTime",
                "Load {{time}}",
                time = time_text(seconds)
            ),
            None => tr!("sandbox.load", "Load"),
        };
        let load_note = unavailable_note
            .clone()
            .unwrap_or_else(|| match view.saved_seconds {
                Some(_) => tr!(
                    "sandbox.loadNote",
                    "Back to the moment you saved. Undo returns here."
                ),
                None => tr!("sandbox.nothingSaved", "Nothing saved yet."),
            });
        hint(ui, &load, &load_title, Some(&load_note), &[]);
        if load.clicked() {
            asked.push(SandboxCommand::Load);
        }
        let reset = chip(
            ui,
            ChipSpec::new(Icon::Reset, &tr!("sandbox.reset", "Reset"), compact).enabled(available),
        );
        let reset_note = unavailable_note.unwrap_or_else(|| {
            tr!(
                "sandbox.resetNote",
                "Back to the first frame of the game, with the cheats it started with."
            )
        });
        hint(
            ui,
            &reset,
            &tr!("sandbox.resetToStart", "Reset to start"),
            Some(&reset_note),
            &[],
        );
        if reset.clicked() {
            asked.push(SandboxCommand::Reset);
        }
        let scenario_label = tr!("sandbox.scenario", "Scenario");
        let scenario_open = self.open == Some(DropPanel::Scenario);
        // Always a glyph alone, named by its card: the bar has no room left for another name at the
        // narrowest screens it names its chips on.
        let scenario = chip(
            ui,
            ChipSpec::new(Icon::Scenario, &scenario_label, true)
                .enabled(view.scenario.unavailable.is_none())
                .open(scenario_open),
        );
        places.scenario = scenario.rect;
        if !scenario_open {
            let note = match view.scenario.unavailable {
                Some(ScenarioUnavailable::MapSettings) => tr!(
                    "sandbox.scenarioUnavailableMapSettings",
                    "Not available in games played under the map's settings."
                ),
                Some(ScenarioUnavailable::NotSupported) => {
                    tr!("sandbox.stateUnavailable", "Not available in this game.")
                }
                None => tr!(
                    "sandbox.scenarioNote",
                    "Save this position as a scenario to play it again another day."
                ),
            };
            hint(ui, &scenario, &scenario_label, Some(&note), &[]);
        }
        if scenario.clicked() {
            self.armed = None;
            self.open = match scenario_open {
                true => None,
                false => Some(DropPanel::Scenario),
            };
        }
        divider(ui);

        // Powers.
        let placing = self.armed == Some(Armed::Place);
        let armed_unit = self
            .form
            .unit
            .filter(|_| placing)
            .and_then(|unit| view.unit(unit));
        let count_text = format!("×{}", self.form.count());
        let spawn_label = tr!("sandbox.spawn", "Spawn");
        let mut spawn_spec = ChipSpec::new(Icon::Spawn, &spawn_label, compact)
            .enabled(view.can_spawn)
            .open(self.open == Some(DropPanel::Spawn) || placing)
            .chevron();
        if let Some(unit) = armed_unit {
            spawn_spec.label = &unit.name;
            spawn_spec.number = Some((&count_text, false));
            spawn_spec.unit_icon = unit.icon;
        }
        let spawn = chip(ui, spawn_spec);
        places.spawn = spawn.rect;
        let spawn_title = match armed_unit {
            Some(unit) => format!("{} {count_text}", unit.name),
            None => tr!("sandbox.spawnTitle", "Spawn units"),
        };
        let spawn_note = match armed_unit {
            Some(_) => tr!("sandbox.spawnArmedNote", "Click the map to place them."),
            None => tr!(
                "sandbox.spawnNote",
                "Pick a unit, then click the map to place it."
            ),
        };
        // An open panel says all its tooltip would.
        if self.open != Some(DropPanel::Spawn) {
            hint(ui, &spawn, &spawn_title, Some(&spawn_note), &[]);
        }
        if spawn.clicked() {
            self.armed = None;
            self.open = match self.open {
                Some(DropPanel::Spawn) => None,
                _ => Some(DropPanel::Spawn),
            };
        }
        let cheats_on = view.cheats_on();
        let cheats_count = cheats_on.to_string();
        let cheats_label = tr!("sandbox.cheats", "Cheats");
        let mut cheats_spec = ChipSpec::new(Icon::Cheats, &cheats_label, compact)
            .enabled(!view.cheats.is_empty() || view.can_add_resources)
            .open(self.open == Some(DropPanel::Cheats))
            .chevron();
        if cheats_on > 0 {
            cheats_spec.number = Some((&cheats_count, true));
        }
        let cheats = chip(ui, cheats_spec);
        places.cheats = cheats.rect;
        if self.open != Some(DropPanel::Cheats) {
            hint(
                ui,
                &cheats,
                &cheats_label,
                Some(&tr!(
                    "sandbox.cheatsNote",
                    "Reveal the map, make your units invincible, add resources and more."
                )),
                &[],
            );
        }
        if cheats.clicked() {
            self.armed = None;
            self.open = match self.open {
                Some(DropPanel::Cheats) => None,
                _ => Some(DropPanel::Cheats),
            };
        }
        let removing = self.armed == Some(Armed::Remove);
        let remove = chip(
            ui,
            ChipSpec::new(Icon::Remove, &tr!("sandbox.remove", "Remove"), compact)
                .enabled(view.can_remove)
                .open(removing),
        );
        hint(
            ui,
            &remove,
            &tr!("sandbox.removeTitle", "Remove units"),
            Some(&tr!(
                "sandbox.removeNote",
                "Drag over units of any player to remove them. Delete removes the units you have \
                 selected."
            )),
            &["Delete"],
        );
        if remove.clicked() {
            self.open = None;
            self.armed = match removing {
                true => None,
                false => Some(Armed::Remove),
            };
        }
        divider(ui);

        // The way out.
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
            ChipSpec::new(Icon::Leave, &tr!("sandbox.leave", "Leave"), compact).danger(),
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

    /// Draws the spawn panel, returning where it is.
    fn spawn_panel(&mut self, ctx: &Context, view: &SandboxView, bar: &BarPlaces) -> Rect {
        let width = SPAWN_PANEL_WIDTH;
        let form = &mut self.form;
        let mut armed = self.armed;
        let mut picked_now = false;
        let rect = drop_panel(ctx, "sb_sandbox_spawn", bar, bar.spawn, width, |ui| {
            ui.spacing_mut().item_spacing = vec2(0.0, 6.0);
            let field = |ui: &mut Ui, label: &str, selected: &mut usize, choices: &[&str]| {
                let mut changed = false;
                ui.horizontal(|ui| {
                    ui.spacing_mut().item_spacing.x = 0.0;
                    let (rect, _) = ui.allocate_exact_size(
                        vec2(FORM_LABEL_WIDTH, theme::HIT_PANEL),
                        Sense::hover(),
                    );
                    let spec =
                        text::body(13.0, BodyWeight::Regular).with_color(theme::TEXT_SECONDARY);
                    let galley = spec.galley(ui, label);
                    ui.painter().galley(
                        pos2(rect.left(), rect.center().y - galley.size().y * 0.5),
                        galley,
                        spec.color,
                    );
                    let size = vec2(ui.available_width(), theme::HIT_PANEL);
                    changed = widgets::segmented_even(ui, selected, choices, size).changed();
                });
                changed
            };
            let owners = [
                tr!("sandbox.ownerYou", "You"),
                tr!("sandbox.ownerEnemy", "Enemy"),
                tr!("sandbox.ownerNeutral", "Neutral"),
            ];
            let races = [
                tr!("sandbox.raceTerran", "Terran"),
                tr!("sandbox.raceZerg", "Zerg"),
                tr!("sandbox.raceProtoss", "Protoss"),
            ];
            let kinds = [
                tr!("sandbox.kindUnits", "Units"),
                tr!("sandbox.kindBuildings", "Buildings"),
            ];
            let counts = SPAWN_COUNTS.map(|count| count.to_string());
            let mut race = match form.race {
                Some(race) => race,
                None => SpawnRace::ALL
                    .iter()
                    .position(|&race| Some(race) == view.local_race)
                    .unwrap_or(0),
            };
            field(
                ui,
                &tr!("sandbox.owner", "Owner"),
                &mut form.owner,
                &owners.each_ref().map(String::as_str),
            );
            if field(
                ui,
                &tr!("sandbox.race", "Race"),
                &mut race,
                &races.each_ref().map(String::as_str),
            ) {
                form.race = Some(race);
                form.unit = None;
                armed = None;
            }
            if field(
                ui,
                &tr!("sandbox.kind", "Kind"),
                &mut form.kind,
                &kinds.each_ref().map(String::as_str),
            ) {
                form.unit = None;
                armed = None;
            }
            field(
                ui,
                &tr!("sandbox.count", "Count"),
                &mut form.count,
                &counts.each_ref().map(String::as_str),
            );
            rule(ui);
            let units = roster(form.race(view), form.kind == 1);
            let picked = unit_grid(ui, view, units, form.unit);
            if let Some(unit) = picked {
                form.unit = Some(unit);
                armed = Some(Armed::Place);
            }
            picked_now = picked.is_some();
            rule(ui);
            let foot = text::body(12.0, BodyWeight::Regular).with_color(theme::TEXT_DIM);
            match form.unit.and_then(|unit| view.unit(unit)) {
                Some(unit) => {
                    ui.horizontal(|ui| {
                        ui.spacing_mut().item_spacing.x = 0.0;
                        ui.label(text::player_name(17.0).job(&unit.name));
                        ui.label(
                            foot.job(&tr!("sandbox.spawnFootPlace", " · click the map to place")),
                        );
                    });
                }
                None => {
                    ui.label(foot.job(&tr!(
                        "sandbox.spawnFootPick",
                        "Pick a unit, then click the map."
                    )));
                }
            }
        });
        self.armed = armed;
        // A pick goes straight to the map, which the panel would otherwise stand over.
        if picked_now {
            self.open = None;
        }
        rect
    }

    /// Draws the notice of the last state change, returning where it is if it takes the pointer.
    fn draw_toast(
        &mut self,
        ctx: &Context,
        bar: &BarPlaces,
        asked: &mut Vec<SandboxCommand>,
    ) -> Option<Rect> {
        let toast = self.toast.as_mut()?;
        let now = ctx.input(|input| input.time);
        let since = *toast.since.get_or_insert(now);
        let hold = match (toast.undo, toast.long) {
            (true, _) => TOAST_UNDO_SECS,
            (false, true) => TOAST_LONG_SECS,
            (false, false) => TOAST_SECS,
        };
        let remaining = hold - (now - since);
        if remaining > 0.0 {
            ctx.request_repaint_after_secs(remaining as f32);
        }
        let area = Area::new(Id::new("sb_sandbox_toast"))
            .order(Order::Middle)
            .constrain(false)
            .pivot(egui::Align2::CENTER_TOP)
            .fixed_pos(pos2(bar.bar.center().x, bar.bar.bottom() + TOAST_GAP));
        let text_spec = text::body(17.0, BodyWeight::Semibold);
        let text = toast.text.clone();
        let undo = toast.undo;
        let mut undo_clicked = false;
        let shown = motion::presence_area(
            ctx,
            Id::new("sb_sandbox_toast_presence"),
            remaining > 0.0,
            area,
            |ui| {
                ui.style_mut().wrap_mode = Some(egui::TextWrapMode::Extend);
                let corner_radius = theme::radius(theme::RADIUS_PANEL);
                let margin = match undo {
                    true => Margin {
                        left: 22,
                        right: 6,
                        top: 6,
                        bottom: 6,
                    },
                    false => Margin::symmetric(22, 6),
                };
                let frame = Frame::NONE
                    .fill(theme::alpha(crate::colors::BLUE10, 0.7))
                    .corner_radius(corner_radius)
                    .inner_margin(margin)
                    .show(ui, |ui| {
                        row(ui, TOAST_MIN_HEIGHT - 12.0, |ui| {
                            ui.spacing_mut().item_spacing.x = 16.0;
                            ui.label(text_spec.job(&text));
                            if undo {
                                let label = tr!("sandbox.undo", "Undo");
                                let response = chip(ui, ChipSpec::new(Icon::Undo, &label, false));
                                undo_clicked = response.clicked();
                            }
                        });
                    });
                ui.painter().add(Shape::rect_stroke(
                    frame.response.rect,
                    corner_radius,
                    Stroke::new(theme::HAIRLINE, theme::TIER0_STROKE),
                    StrokeKind::Inside,
                ));
                frame.response.rect
            },
        );
        if undo_clicked {
            asked.push(SandboxCommand::Undo);
            self.toast = None;
        }
        match shown {
            Some(shown) => (undo && remaining > 0.0).then_some(shown.inner),
            None => {
                self.toast = None;
                None
            }
        }
    }
}

/// Room between two controls on the bar.
const ITEM_GAP: f32 = 8.0;

/// The size of the bar's play control: the replay plate's, as tall as the bar's other controls.
const PLAY_SIZE: Vec2 = vec2(42.0, 34.0);

/// The width of the speed stepper's rung, which fits the widest of [`SPEED_LABELS`].
const RUNG_WIDTH: f32 = 30.0;

/// The size of a chip's glyph.
const ICON_SIZE: f32 = 18.0;

/// The width of the spawn and cheat panels.
const SPAWN_PANEL_WIDTH: f32 = 420.0;
const CHEATS_PANEL_WIDTH: f32 = 400.0;
const SCENARIO_PANEL_WIDTH: f32 = 360.0;

/// The width of the spawn form's label column.
const FORM_LABEL_WIDTH: f32 = 56.0;

/// A tile of the spawn grid, and the room between tiles.
const TILE_SIZE: Vec2 = vec2(56.0, 44.0);
const TILE_GAP: Vec2 = vec2(12.0, 8.0);
const TILE_COLUMNS: usize = 6;
/// The size a command icon is drawn at in its tile.
const TILE_ICON: Vec2 = vec2(36.0, 34.0);

/// How far below the bar the notice of a state change stands, and the least height it has.
const TOAST_GAP: f32 = 12.0;
/// The yellow the game's command card draws its icons in, which a unit to spawn is shown in so it
/// reads as an order to give.
pub(crate) const COMMAND_ICON_TINT: Color32 = Color32::from_rgb(252, 252, 56);

const TOAST_MIN_HEIGHT: f32 = 46.0;
/// The height of a row that holds a keycap.
const KEYCAP_ROW_HEIGHT: f32 = 22.0;

/// The ambient panels' shadow.
const PANEL_SHADOW: Shadow = Shadow {
    offset: [0, 2],
    blur: 10,
    spread: 0,
    color: Color32::from_black_alpha(89),
};

/// Where the bar stands on a screen, and whether its chips have room for their names.
struct BarLayout {
    origin: Pos2,
    compact: bool,
}

/// Where the band the bar stands in starts: past the network chip in the screen's top left corner.
const BAND_START: f32 = 136.0;

/// How wide the resource readout in the screen's top right corner is on a 1080-point-tall screen;
/// it scales with the screen's height.
const RESOURCES_WIDTH: f32 = 480.0;

/// The narrowest band the bar's chips are named in.
const NAMED_BAND: f32 = 1200.0;

impl BarLayout {
    fn for_screen(screen: Rect) -> BarLayout {
        let band_end = screen.right()
            - RESOURCES_WIDTH * screen.height() / crate::kit::pixels::REFERENCE_HEIGHT;
        BarLayout {
            origin: pos2(screen.left() + BAND_START + 8.0, screen.top() + 10.0),
            compact: band_end - (screen.left() + BAND_START) < NAMED_BAND,
        }
    }
}

/// Where the bar and the controls that things hang from are, this frame.
struct BarPlaces {
    bar: Rect,
    play: Rect,
    scenario: Rect,
    spawn: Rect,
    cheats: Rect,
}

impl Default for BarPlaces {
    fn default() -> BarPlaces {
        BarPlaces {
            bar: Rect::NOTHING,
            play: Rect::NOTHING,
            scenario: Rect::NOTHING,
            spawn: Rect::NOTHING,
            cheats: Rect::NOTHING,
        }
    }
}

/// One of the bar's chips.
struct ChipSpec<'a> {
    icon: Icon,
    label: &'a str,
    compact: bool,
    enabled: bool,
    open: bool,
    danger: bool,
    chevron: bool,
    /// A number after the label, and whether it is a count drawn in amber.
    number: Option<(&'a str, bool)>,
    /// A unit's icon drawn in place of the glyph where the label is left out.
    unit_icon: Option<ProductionIcon>,
}

impl<'a> ChipSpec<'a> {
    fn new(icon: Icon, label: &'a str, compact: bool) -> ChipSpec<'a> {
        ChipSpec {
            icon,
            label,
            compact,
            enabled: true,
            open: false,
            danger: false,
            chevron: false,
            number: None,
            unit_icon: None,
        }
    }

    fn enabled(mut self, enabled: bool) -> Self {
        self.enabled = enabled;
        self
    }

    fn open(mut self, open: bool) -> Self {
        self.open = open;
        self
    }

    fn danger(mut self) -> Self {
        self.danger = true;
        self
    }

    fn chevron(mut self) -> Self {
        self.chevron = true;
        self
    }
}

/// The style of a chip's label.
fn chip_label_spec() -> text::TextSpec {
    text::body(12.5, BodyWeight::Medium).with_letter_spacing(0.8)
}

/// The style of a number on a chip.
fn chip_number_spec() -> text::TextSpec {
    text::numeral(16.0)
}

const CHEVRON_SIZE: Vec2 = vec2(11.0, 7.0);
const UNIT_ICON_SIZE: Vec2 = vec2(24.0, 23.0);

/// A chip: an outline holding a glyph, a name where there is room for one, and a chevron on the ones
/// that open a panel. A disabled chip still senses the pointer, so its card can say why.
fn chip(ui: &mut Ui, spec: ChipSpec<'_>) -> Response {
    let gap = 6.0;
    let label_spec = chip_label_spec();
    let number_spec = chip_number_spec();
    let label = (!spec.compact).then(|| label_spec.galley(ui, spec.label));
    let number = spec.number.map(|(text, _)| number_spec.galley(ui, text));
    let leading = match (spec.compact && spec.unit_icon.is_some(), spec.compact) {
        (true, _) => UNIT_ICON_SIZE.x,
        _ => ICON_SIZE,
    };
    let mut content = leading;
    if let Some(label) = &label {
        content += gap + label.size().x;
    }
    if let Some(number) = &number {
        content += match label {
            Some(_) => gap - 1.0,
            None => gap,
        } + number.size().x;
    }
    if spec.chevron {
        content += gap + 2.0 + CHEVRON_SIZE.x;
    }
    let width = match (spec.compact, spec.chevron || number.is_some()) {
        (true, false) => theme::HIT_PANEL,
        (true, true) => 8.0 + content + 9.0,
        (false, _) => 12.0 + content + 12.0,
    };
    let sense = match spec.enabled {
        true => Sense::click(),
        false => Sense::hover(),
    };
    // The allocation is made inside the scope: a scope allocates its own rect in the bar, and one
    // left empty beside the chip would still take a gap of the bar's spacing.
    ui.scope(|ui| {
        let (rect, response) = ui.allocate_exact_size(vec2(width, theme::HIT_PANEL), sense);
        if !ui.is_rect_visible(rect) {
            return response;
        }
        if !spec.enabled {
            ui.multiply_opacity(theme::DISABLED_OPACITY);
        }
        let corner_radius = theme::radius(theme::RADIUS_CHIP);
        let painter = ui.painter();
        if spec.open {
            painter.rect_filled(rect, corner_radius, theme::alpha(BLUE60, 0.3));
            for (grow, alpha) in [(1.0, 0.22), (2.0, 0.12)] {
                painter.add(Shape::rect_stroke(
                    rect.expand(grow),
                    theme::radius(theme::RADIUS_CHIP + grow as u8),
                    Stroke::new(theme::HAIRLINE, theme::alpha(BLUE60, alpha)),
                    StrokeKind::Inside,
                ));
            }
        }
        let edge = if spec.open {
            theme::alpha(BLUE80, 0.8)
        } else if spec.danger {
            theme::alpha(theme::TEXT_NEGATIVE, 0.4)
        } else {
            theme::CHIP_STROKE
        };
        painter.add(Shape::rect_stroke(
            rect,
            corner_radius,
            Stroke::new(theme::HAIRLINE, edge),
            StrokeKind::Inside,
        ));
        if spec.enabled {
            widgets::state_overlay(ui, &response, rect, corner_radius);
            widgets::focus_ring(ui, &response, rect, corner_radius);
        }
        let color = if spec.open {
            BLUE99
        } else if spec.danger {
            theme::TEXT_DANGER
        } else if spec.enabled && response.hovered() {
            theme::TEXT_PRIMARY
        } else {
            theme::TEXT_SECONDARY
        };
        let painter = ui.painter();
        let mut x = match (spec.compact, spec.chevron || number.is_some()) {
            (true, false) => rect.center().x - ICON_SIZE * 0.5,
            (true, true) => rect.left() + 8.0,
            (false, _) => rect.left() + 12.0,
        };
        let y = rect.center().y;
        match spec.unit_icon.filter(|_| spec.compact) {
            Some(icon) => {
                let tile = Rect::from_min_size(pos2(x, y - UNIT_ICON_SIZE.y * 0.5), UNIT_ICON_SIZE);
                if let Some(texture) = icon.texture {
                    icon.paint(painter, texture, tile, COMMAND_ICON_TINT);
                }
                x += UNIT_ICON_SIZE.x;
            }
            None => {
                paint_icon(
                    painter,
                    pos2(x + ICON_SIZE * 0.5, y),
                    ICON_SIZE,
                    spec.icon,
                    color,
                );
                x += ICON_SIZE;
            }
        }
        if let Some(label) = label {
            x += gap;
            let width = label.size().x;
            painter.galley_with_override_text_color(
                pos2(x, y - label.size().y * 0.5),
                label,
                color,
            );
            x += width;
            if number.is_some() {
                x -= 1.0;
            }
        }
        if let Some(number) = number {
            x += gap;
            let number_color = match spec.number {
                Some((_, true)) if !spec.open => theme::TEXT_WARNING,
                _ if spec.open => BLUE99,
                _ => theme::TEXT_PRIMARY,
            };
            let width = number.size().x;
            painter.galley_with_override_text_color(
                pos2(x, y - number.size().y * 0.5),
                number,
                number_color,
            );
            x += width;
        }
        if spec.chevron {
            x += gap + 2.0;
            let chevron = Rect::from_min_size(pos2(x, y - CHEVRON_SIZE.y * 0.5), CHEVRON_SIZE);
            painter.add(Shape::line(
                vec![
                    chevron.left_top() + vec2(0.7, 0.7),
                    pos2(chevron.center().x, chevron.bottom() - 0.8),
                    chevron.right_top() + vec2(-0.7, 0.7),
                ],
                Stroke::new(1.4, color),
            ));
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
    let (rect, _) = ui.allocate_exact_size(vec2(7.0, 24.0), Sense::hover());
    ui.painter().add(Shape::line_segment(
        [
            pos2(rect.center().x, rect.top()),
            pos2(rect.center().x, rect.bottom()),
        ],
        Stroke::new(theme::HAIRLINE, theme::TIER0_STROKE),
    ));
}

/// A hairline across a panel, with the room the panel's groups keep either side of it.
fn rule(ui: &mut Ui) {
    ui.add_space(4.0);
    widgets::divider(ui);
    ui.add_space(4.0);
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
        ui.painter()
            .galley(rung.center() - galley.size() * 0.5, galley, spec.color);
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
    // is what the player looks at next, and its toast stands where the hint would.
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

/// The tag saying the game is paused, hanging under the play control on a piece of the bar's own
/// chrome.
fn paused_tag(ctx: &Context, at: Pos2) {
    Area::new(Id::new("sb_sandbox_paused"))
        .order(Order::Middle)
        .interactable(false)
        .constrain(false)
        .fixed_pos(at)
        .show(ctx, |ui| {
            let corner_radius = theme::radius(theme::RADIUS_PANEL);
            let frame = Frame::NONE
                .fill(theme::TIER0_FILL)
                .corner_radius(corner_radius)
                .shadow(PANEL_SHADOW)
                .inner_margin(Margin::same(4))
                .show(ui, |ui| {
                    widgets::tag(ui, &tr!("sandbox.paused", "Paused"), TagStyle::Amber);
                });
            ui.painter().add(Shape::rect_stroke(
                frame.response.rect,
                corner_radius,
                Stroke::new(theme::HAIRLINE, theme::TIER0_STROKE),
                StrokeKind::Inside,
            ));
        });
}

/// What stands in for the bar while the controls are hidden: a reminder of the key that brings them
/// back, which brings them back when clicked as well. Returns where it is.
fn hidden_bar(ctx: &Context, origin: Pos2, hidden: &mut bool) -> Option<Rect> {
    let response = Area::new(Id::new("sb_sandbox_hidden"))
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
        });
    Some(response.inner)
}

/// A panel dropping from the bar under the chip at `anchor`, `width` wide, holding whatever `add`
/// puts in it. Returns where it is.
fn drop_panel(
    ctx: &Context,
    id: &str,
    bar: &BarPlaces,
    anchor: Rect,
    width: f32,
    add: impl FnOnce(&mut Ui),
) -> Rect {
    let screen = ctx.viewport_rect();
    let margin = 12.0;
    let x = anchor
        .left()
        .min(screen.right() - margin - width)
        .max(screen.left() + margin);
    Area::new(Id::new(id))
        .order(Order::Middle)
        .constrain(false)
        .fixed_pos(pos2(x, bar.bar.bottom() + 8.0))
        .show(ctx, |ui| {
            tiers::tier0_panel(ui, |ui| {
                let content = tiers::panel_content_width(width);
                ui.set_width(content);
                add(ui);
            })
            .response
            .rect
        })
        .inner
}

/// Draws the cheats panel, returning where it is.
fn cheats_panel(
    ctx: &Context,
    view: &SandboxView,
    bar: &BarPlaces,
    asked: &mut Vec<SandboxCommand>,
) -> Rect {
    drop_panel(
        ctx,
        "sb_sandbox_cheats",
        bar,
        bar.cheats,
        CHEATS_PANEL_WIDTH,
        |ui| {
            ui.spacing_mut().item_spacing = vec2(0.0, 6.0);
            for &(cheat, on) in &view.cheats {
                let mut on = on;
                let changed = cheat_row(ui, &cheat.label(), cheat.description().as_deref(), |ui| {
                    widgets::switch(ui, &mut on).changed()
                });
                if changed {
                    asked.push(SandboxCommand::SetCheat { cheat, on });
                }
            }
            if view.can_add_resources {
                if !view.cheats.is_empty() {
                    rule(ui);
                }
                cheat_row(
                    ui,
                    &tr!("sandbox.resources", "Resources"),
                    Some(&tr!("sandbox.resourcesDescription", "minerals and gas")),
                    |ui| {
                        ui.spacing_mut().item_spacing.x = ITEM_GAP;
                        // Laid out from the right, so the smallest grant comes last.
                        for amount in RESOURCE_GRANTS.into_iter().rev() {
                            let label = format!("+{}", thousands(amount));
                            let spec = chip_label_spec().with_color(theme::TEXT_SECONDARY);
                            let width = spec.galley(ui, &label).size().x + 24.0;
                            let response = widgets::chip_button(
                                ui,
                                &spec,
                                &label,
                                vec2(width, theme::HIT_PANEL),
                            );
                            if response.clicked() {
                                asked.push(SandboxCommand::AddResources(amount));
                            }
                        }
                        false
                    },
                );
            }
            rule(ui);
            ui.label(
                text::body(12.0, BodyWeight::Regular)
                    .with_color(theme::TEXT_DIM)
                    .job(&tr!(
                        "sandbox.cheatsFoot",
                        "Cheats stay on after Load. Reset brings back the ones the game started \
                         with."
                    )),
            );
        },
    )
}

/// Draws the scenario panel, returning where it is.
fn scenario_panel(
    ctx: &Context,
    view: &SandboxView,
    bar: &BarPlaces,
    asked: &mut Vec<SandboxCommand>,
) -> Rect {
    drop_panel(
        ctx,
        "sb_sandbox_scenario",
        bar,
        bar.scenario,
        SCENARIO_PANEL_WIDTH,
        |ui| {
            ui.spacing_mut().item_spacing = vec2(0.0, 6.0);
            let scenario = &view.scenario;
            let (name, note) = match &scenario.name {
                Some(name) => (
                    name.clone(),
                    tr!(
                        "sandbox.scenarioSaveOverNote",
                        "Save writes over this scenario. Save as new keeps it as it is."
                    ),
                ),
                None => (
                    tr!("sandbox.scenarioUnsaved", "Not saved yet"),
                    tr!(
                        "sandbox.scenarioSaveNewNote",
                        "Save makes a new scenario of this position."
                    ),
                ),
            };
            cheat_row(ui, &name, Some(&note), |_| ());
            rule(ui);
            row(ui, theme::HIT_PANEL, |ui| {
                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                    ui.spacing_mut().item_spacing.x = ITEM_GAP;
                    ui.add_enabled_ui(!scenario.saving, |ui| {
                        // Laid out from the right, so Save comes first.
                        for (label, as_new) in [
                            (tr!("sandbox.scenarioSaveAsNew", "Save as new"), true),
                            (tr!("sandbox.scenarioSave", "Save"), false),
                        ] {
                            let spec = chip_label_spec().with_color(theme::TEXT_SECONDARY);
                            let width = spec.galley(ui, &label).size().x + 24.0;
                            let response = widgets::chip_button(
                                ui,
                                &spec,
                                &label,
                                vec2(width, theme::HIT_PANEL),
                            );
                            if response.clicked() {
                                asked.push(SandboxCommand::SaveScenario { as_new });
                            }
                        }
                    });
                });
            });
            rule(ui);
            ui.label(
                text::body(12.0, BodyWeight::Regular)
                    .with_color(theme::TEXT_DIM)
                    .job(&tr!(
                        "sandbox.scenarioFoot",
                        "Saved scenarios open from the map's sandbox setup, where they can be \
                         renamed and deleted."
                    )),
            );
        },
    )
}

/// One row of the cheats panel: its name, a line on what it does where it needs one, and its
/// controls hard right. Returns what `controls` did.
fn cheat_row<R>(
    ui: &mut Ui,
    label: &str,
    description: Option<&str>,
    controls: impl FnOnce(&mut Ui) -> R,
) -> R {
    row(ui, theme::HIT_PANEL, |ui| {
        ui.vertical(|ui| {
            ui.spacing_mut().item_spacing.y = 1.0;
            ui.label(text::body(14.0, BodyWeight::Regular).job(label));
            if let Some(description) = description {
                ui.label(
                    text::body(12.0, BodyWeight::Regular)
                        .with_color(theme::TEXT_DIM)
                        .job(description),
                );
            }
        });
        ui.with_layout(Layout::right_to_left(Align::Center), controls)
            .inner
    })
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

/// `value` with its thousands grouped, as the cheats panel's resource chips name their amounts.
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

/// The spawn panel's grid of command icons, returning the unit picked from it this frame.
fn unit_grid(ui: &mut Ui, view: &SandboxView, units: &[u16], selected: Option<u16>) -> Option<u16> {
    let rows = units.len().div_ceil(TILE_COLUMNS);
    let height = rows as f32 * TILE_SIZE.y + rows.saturating_sub(1) as f32 * TILE_GAP.y;
    let (rect, _) = ui.allocate_exact_size(vec2(ui.available_width(), height), Sense::hover());
    let mut picked = None;
    for (index, &unit_id) in units.iter().enumerate() {
        let column = (index % TILE_COLUMNS) as f32;
        let row = (index / TILE_COLUMNS) as f32;
        let tile = Rect::from_min_size(
            rect.min
                + vec2(
                    column * (TILE_SIZE.x + TILE_GAP.x),
                    row * (TILE_SIZE.y + TILE_GAP.y),
                ),
            TILE_SIZE,
        );
        let response = ui.interact(tile, Id::new(("sb_sandbox_tile", unit_id)), Sense::click());
        let unit = view.unit(unit_id);
        let corner_radius = theme::radius(theme::RADIUS_CHIP);
        let painter = ui.painter();
        painter.rect_filled(
            tile,
            corner_radius,
            Color32::from_rgba_unmultiplied(24, 32, 49, 178),
        );
        let is_selected = selected == Some(unit_id);
        let edge = if is_selected {
            crate::colors::AMBER60
        } else if response.hovered() {
            theme::alpha(BLUE80, 0.45)
        } else {
            theme::alpha(BLUE80, 0.1)
        };
        if is_selected {
            painter.add(Shape::rect_stroke(
                tile.expand(1.0),
                theme::radius(theme::RADIUS_CHIP + 1),
                Stroke::new(theme::HAIRLINE, theme::alpha(crate::colors::AMBER60, 0.25)),
                StrokeKind::Inside,
            ));
        }
        painter.add(Shape::rect_stroke(
            tile,
            corner_radius,
            Stroke::new(theme::HAIRLINE, edge),
            StrokeKind::Inside,
        ));
        widgets::state_overlay(ui, &response, tile, corner_radius);
        match unit.and_then(|unit| unit.icon.map(|icon| (icon, icon.texture))) {
            Some((icon, Some(texture))) => icon.paint(
                ui.painter(),
                texture,
                Rect::from_center_size(tile.center(), TILE_ICON),
                COMMAND_ICON_TINT,
            ),
            _ => {
                let spec = text::numeral(14.0).with_color(theme::TEXT_DIM);
                let galley = spec.galley(ui, &unit_id.to_string());
                ui.painter()
                    .galley(tile.center() - galley.size() * 0.5, galley, spec.color);
            }
        }
        if let Some(unit) = unit {
            hint(ui, &response, &unit.name, None, &[]);
        }
        if response.clicked() {
            picked = Some(unit_id);
        }
    }
    picked
}

#[cfg(test)]
mod tests;
