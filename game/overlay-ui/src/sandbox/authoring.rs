//! Making a scenario: what it takes to pass it on the scenario panel's front page, and the parts it
//! can have besides on pages of their own (what fails it, its levels, how the computers act).
//!
//! The host keeps the scenario being made (see [`ScenarioDraftView`]); every change asked for here
//! goes out as a [`ScenarioEdit`] and comes back on a later frame's view. What is the controls' own
//! is kept in an [`Authoring`]: a goal being set up before it is added.
//!
//! Everything here keeps to what a scenario file can hold (`common/sandbox/scenario.ts`): how many
//! goals a scenario has and how long a label is.

use egui::{
    Align, Id, Layout, Pos2, Rect, Response, Sense, Shape, Stroke, StrokeKind, Ui, Vec2, pos2, vec2,
};

use super::groups::{DraftGroupView, GroupAt, GroupEditingView, OrderChoice};
use super::icons::{Icon, paint_icon};
use super::inspector::{CHIP_ROW, chip_rows, choice_chip, note, section};
use super::levels::{DraftLevelsView, HeadlineKind, LevelTier, LevelsEdit, RunSourceView};
use super::palette::{SpawnRace, Tiles, roster, unit_grid};
use super::scenario_play::{clock_of_frames, goal_rule};
use super::settings::step_resource;
use super::{
    AreaView, GoalKind, MarkView, NEUTRAL_PLAYER, Page, SandboxCommand, SandboxView,
    SessionCommand, VisionSetting, hint, paint_warning_badge, row,
};
use crate::kit::text::{self, BodyWeight};
use crate::kit::{theme, widgets};
use crate::{tr, tr_plural};

/// The most goals a scenario can have.
pub const MAX_GOALS: usize = 8;
/// The longest a goal's label can be, in UTF-16 code units as the app counts.
pub const MAX_LABEL: usize = 24;
/// The most units a goal can count.
pub const MAX_COUNT: u32 = 3400;
/// The longest a scenario's time limit can be, in seconds.
pub const MAX_SECONDS: u32 = 3600;
/// The time limit a new one starts at, in seconds.
const DEFAULT_SECONDS: u32 = 60;
/// What a new goal to gather starts asking for.
const DEFAULT_GATHER: u32 = 500;
/// The most a goal can ask to be gathered.
const MAX_GATHER: u32 = 1_000_000;

/// The scenario being made, as the host keeps it.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct ScenarioDraftView {
    /// The goals one after another, pass goals first.
    pub goals: Vec<DraftGoalView>,
    /// What the person sees of the map while playing it.
    pub vision: VisionSetting,
    /// The seed the synced random numbers start from.
    pub seed: u32,
    /// Whether each attempt starts from a seed of its own.
    pub vary_luck: bool,
    /// The named areas of the map the goals refer to.
    pub areas: Vec<AreaView>,
    /// The moments of coaching, by frame.
    pub moments: Vec<DraftMomentView>,
    /// How many frames the reference run lasts, if there is one.
    pub reference_frames: Option<u32>,
    /// What changed since the reference run was recorded.
    pub reference_stale: ReferenceStale,
    /// Whether a reference run can be recorded in this game: it was started from a saved scenario.
    pub can_record: bool,
    /// Whether one is being recorded.
    pub recording: bool,
    /// How many frames have been recorded so far, while one is.
    pub recording_frames: Option<u32>,
    /// The computer players' sides that have a side of their own: the rest hold still.
    pub sides: Vec<DraftSideView>,
    /// Whether a side can be controlled by the replay the scenario was taken from.
    pub can_replay: bool,
    /// While a take is recorded, the computer players given orders in it, in the order they were.
    pub recording_sides: Vec<RecordingSideView>,
    /// The group of a side's simple rules open in the builder, and what goes with it.
    pub editing: GroupEditingView,
    /// The scenario's levels, kept while it has no pass goal too.
    pub levels: Option<DraftLevelsView>,
}

/// What changed since the reference run was recorded, which it may no longer play back on, or meet.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Default)]
pub struct ReferenceStale {
    pub position: bool,
    pub goals: bool,
    /// What the recorded sides were recorded doing.
    pub opponents: bool,
}

/// Who gives a computer player's units their orders.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Default)]
pub enum SideControl {
    #[default]
    HoldStill,
    /// The orders the author recorded for it.
    Recorded,
    /// The replay the scenario was taken from.
    Replay,
    /// Groups of its units given timed orders, reacting as their rules say.
    Rules,
}

impl SideControl {
    fn label(self) -> String {
        match self {
            SideControl::HoldStill => tr!("sandbox.scenarioHoldsStill", "Holds still"),
            SideControl::Recorded => tr!("sandbox.scenarioRecordedByYou", "Recorded by you"),
            SideControl::Rules => tr!("sandbox.scenarioRules", "Simple rules"),
            SideControl::Replay => tr!("sandbox.scenarioFromTheReplay", "From the replay"),
        }
    }
}

/// What a recorded side's idle units do once its recording has played to its end.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Default)]
pub enum SideEnd {
    /// Keep their last orders and fight back.
    #[default]
    Stay,
    /// Attack-move to the area of this index.
    AttackMoveTo(usize),
    /// Attack-move to the nearest enemy.
    Hunt,
}

/// A computer player's side of the scenario being made.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct DraftSideView {
    pub player: u8,
    pub controlled_by: SideControl,
    /// How many frames its recording lasts, if it has one: one kept while it holds still too.
    pub recording_frames: Option<u32>,
    pub then: SideEnd,
    /// The groups of its simple rules, kept while it is controlled otherwise too.
    pub groups: Vec<DraftGroupView>,
}

/// A computer player given orders in the take being recorded.
#[derive(Clone, Debug, PartialEq)]
pub struct RecordingSideView {
    pub player: u8,
    /// Whether it had a recording the take replaces.
    pub replacing: bool,
}

impl ScenarioDraftView {
    /// Whether the scenario can be played: an attempt at it can pass, which takes a pass goal.
    pub fn playable(&self) -> bool {
        self.goals.iter().any(|x| x.pass)
    }

    /// What to warn of a reference run kept while what it was recorded on changed, if anything.
    pub(super) fn stale_reference(&self) -> Option<String> {
        self.reference_frames?;
        let stale = self.reference_stale;
        if stale.position {
            Some(tr!(
                "sandbox.referenceStalePosition",
                "The start changed since the example run was recorded. Record it again so it \
                 plays back."
            ))
        } else if stale.opponents {
            Some(tr!(
                "sandbox.referenceStaleOpponents",
                "The recorded sides changed since the example run was recorded. Record it again \
                 so it plays against them."
            ))
        } else if stale.goals {
            Some(tr!(
                "sandbox.referenceStaleGoals",
                "The goals changed since the example run was recorded. Watch it to check it \
                 still passes."
            ))
        } else {
            None
        }
    }

    /// The side of the player `player`: holding still if it has none of its own.
    pub(super) fn side(&self, player: u8) -> DraftSideView {
        self.sides
            .iter()
            .find(|x| x.player == player)
            .cloned()
            .unwrap_or(DraftSideView {
                player,
                ..Default::default()
            })
    }
}

/// One moment of coaching being made, its marks in screen points as the map is on screen now.
#[derive(Clone, Debug, PartialEq)]
pub struct DraftMomentView {
    pub frame: u32,
    /// How many frames its hint stays up.
    pub window: u32,
    pub caption: Option<String>,
    pub marks: Vec<MarkView>,
}

/// One goal of the scenario being made.
#[derive(Clone, Debug, PartialEq)]
pub struct DraftGoalView {
    pub kind: GoalKind,
    /// Whether it is a pass goal rather than a fail goal.
    pub pass: bool,
    /// The player whose units a goal counts.
    pub owner: Option<u8>,
    pub label: Option<String>,
    /// The units to kill or that may be lost, or a time limit's seconds.
    pub amount: u32,
    /// For a Kill goal, how many units it counts are on the map now, those loaded in a transport
    /// included.
    pub available: Option<u32>,
    /// The area it refers to, by index.
    pub area: Option<usize>,
}

impl DraftGoalView {
    /// The goal as the start card words it.
    fn rule(&self) -> String {
        goal_rule(self.kind, self.label.as_deref(), self.amount)
    }
}

/// How many units of a kind one player has on the map, for a goal to count.
#[derive(Clone, Debug, PartialEq)]
pub struct RosterEntry {
    pub owner: u8,
    pub unit_type: u16,
    /// What the game calls the kind, in the game's language.
    pub name: String,
    pub count: u32,
}

/// A change to the scenario being made.
#[derive(Clone, PartialEq, Eq, Debug)]
pub enum ScenarioEdit {
    Levels(LevelsEdit),
    AddGoal(NewGoal),
    /// Sets a goal's count, or a time limit's seconds.
    SetGoalAmount {
        goal: usize,
        amount: u32,
    },
    RemoveGoal(usize),
    /// Adds an area over this rect of the screen, named `name` (a name of its own if empty).
    AddArea {
        rect: Rect,
        name: String,
    },
    RenameArea {
        area: usize,
        name: String,
    },
    /// Removes an area, and every goal that refers to it.
    RemoveArea(usize),
    /// Adds a moment on this frame of the reference run.
    AddMoment {
        frame: u32,
    },
    /// Sets a moment's caption, none if empty.
    SetMomentCaption {
        moment: usize,
        caption: String,
    },
    /// Sets how many frames a moment's hint stays up.
    SetMomentWindow {
        moment: usize,
        frames: u32,
    },
    AddMark {
        moment: usize,
        mark: NewMark,
    },
    RemoveMark {
        moment: usize,
        mark: usize,
    },
    /// Rings the unit at this screen point in a moment, or takes its ring off.
    ToggleRingAt {
        moment: usize,
        at: Pos2,
    },
    RemoveMoment(usize),
    SetVision(VisionSetting),
    /// Whether each attempt gets other luck (the synced RNG seeded anew) or all the scenario's.
    SetVaryLuck(bool),
    /// Sets who gives the player `player`'s units their orders.
    SetControlledBy {
        player: u8,
        controlled_by: SideControl,
    },
    /// Sets what the player `player`'s units do once their recording has played to its end.
    SetRecordingEnd {
        player: u8,
        then: SideEnd,
    },
    /// Makes a group of the units selected, which are the player `player`'s, taking them out of
    /// the side's other groups, and opens it. The side follows simple rules from then on.
    NewGroup {
        player: u8,
    },
    /// Adds the units selected to a group, taking them out of the side's other groups.
    AddSelectedToGroup(GroupAt),
    RemoveSelectedFromGroup(GroupAt),
    /// Renames a group: empty text keeps its name.
    RenameGroup {
        group: GroupAt,
        name: String,
    },
    /// Removes a group: the indexes of the side's groups after it move down one.
    RemoveGroup(GroupAt),
    SetFightBack {
        group: GroupAt,
        on: bool,
    },
    /// Sets the share of health, in percent, below which a group's units retreat, `None` for them
    /// not to, and the screen point they retreat to: where they retreated to before, or where
    /// the group stands for a retreat turned on, if `at` is `None`.
    SetRetreat {
        group: GroupAt,
        below: Option<u8>,
        at: Option<Pos2>,
    },
    /// Sets the range of a group's chase, in tiles, `None` for it not to chase.
    SetChase {
        group: GroupAt,
        range: Option<u8>,
    },
    /// Sets every how many frames a group's orders start over, `None` for them not to.
    SetRepeat {
        group: GroupAt,
        every: Option<u32>,
    },
    /// Opens a group for its orders to be given and looked over, or closes the one open.
    OpenGroup(Option<GroupAt>),
    /// Sets the frame of a run an order given to the open group is kept at.
    SetOrderCursor(u32),
    /// Selects one of the open group's orders, by index.
    SelectOrder(Option<usize>),
    SetOrderFrame {
        group: GroupAt,
        order: usize,
        frame: u32,
    },
    SetOrderKind {
        group: GroupAt,
        order: usize,
        kind: OrderChoice,
    },
    RemoveOrder {
        group: GroupAt,
        order: usize,
    },
}

/// A mark to add to a moment, its points on the screen.
#[derive(Clone, PartialEq, Eq, Debug)]
pub enum NewMark {
    Move { from: Pos2, to: Pos2 },
    Path { points: Vec<Pos2> },
    Key { text: String },
}

/// A goal to add. Areas are indexes into the scenario's areas.
#[derive(Clone, PartialEq, Eq, Debug)]
pub enum NewGoal {
    /// Pass: kill `count` of `owner`'s units, of `unit_type` if given.
    Kill {
        owner: u8,
        unit_type: Option<u16>,
        count: u32,
        label: Option<String>,
    },
    /// Pass: have `count` finished units of `unit_type`.
    Have {
        unit_type: u16,
        count: u32,
        label: Option<String>,
    },
    /// Pass: have `count` units, of `unit_type` if given, inside an area at once.
    Reach {
        area: usize,
        unit_type: Option<u16>,
        count: u32,
        label: Option<String>,
    },
    /// Pass: see a unit of `unit_type` of `owner`'s.
    Spot {
        owner: u8,
        unit_type: u16,
        label: Option<String>,
    },
    /// Pass: gather `amount` gas, or minerals.
    Gather {
        gas: bool,
        amount: u32,
        label: Option<String>,
    },
    /// Pass: last until `seconds` of game time.
    Survive { seconds: u32 },
    /// Fail: lose more than `count` units, of `unit_type` if given.
    LoseAtMost {
        unit_type: Option<u16>,
        count: u32,
        label: Option<String>,
    },
    /// Fail: a unit of another player enters an area.
    EnemyEnters { area: usize, label: Option<String> },
    /// Fail: `seconds` of game time pass before the attempt has passed.
    TimeRunsOut { seconds: u32 },
}

/// A goal being set up before it is added.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct GoalForm {
    pub(super) kind: NewKind,
    /// The player whose units it counts.
    pub(super) owner: Option<u8>,
    pub(super) unit_type: Option<u16>,
    /// Its count, amount gathered, or seconds.
    pub(super) amount: u32,
    pub(super) area: Option<usize>,
    /// For a goal to gather, gas rather than minerals.
    pub(super) gas: bool,
}

/// What the goal being set up asks.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub(super) enum NewKind {
    Kill,
    Have,
    Reach,
    Spot,
    Gather,
    Survive,
    LoseAtMost,
    EnemyEnters,
    TimeRunsOut,
}

impl NewKind {
    pub(super) fn goal_kind(self) -> GoalKind {
        match self {
            NewKind::Kill => GoalKind::Kill,
            NewKind::Have => GoalKind::Have,
            NewKind::Reach => GoalKind::Reach,
            NewKind::Spot => GoalKind::Spot,
            NewKind::Gather => GoalKind::Gather,
            NewKind::Survive => GoalKind::Survive,
            NewKind::LoseAtMost => GoalKind::LoseMoreThan,
            NewKind::EnemyEnters => GoalKind::EnemyEnters,
            NewKind::TimeRunsOut => GoalKind::TimeRunsOut,
        }
    }

    fn is_pass(self) -> bool {
        !matches!(
            self,
            NewKind::LoseAtMost | NewKind::EnemyEnters | NewKind::TimeRunsOut
        )
    }

    /// The chip that sets one up.
    fn add_label(self) -> String {
        match self {
            NewKind::Kill => tr!("sandbox.goalAddKill", "Kill"),
            NewKind::Have => tr!("sandbox.goalAddHave", "Have"),
            NewKind::Reach => tr!("sandbox.goalAddReach", "Reach"),
            NewKind::Spot => tr!("sandbox.goalAddSpot", "Spot"),
            NewKind::Gather => tr!("sandbox.goalAddGather", "Gather"),
            NewKind::Survive => tr!("sandbox.goalAddSurvive", "Survive"),
            NewKind::LoseAtMost => tr!("sandbox.goalAddLose", "Losses"),
            NewKind::EnemyEnters => tr!("sandbox.goalAddEnemyEnters", "Enemy enters"),
            NewKind::TimeRunsOut => tr!("sandbox.goalAddTime", "Time limit"),
        }
    }

    /// The heading of the form setting one up.
    fn form_title(self) -> String {
        match self {
            NewKind::Kill => tr!("sandbox.goalNewKill", "Pass when: kill units"),
            NewKind::Have => tr!("sandbox.goalNewHave", "Pass when: have units"),
            NewKind::Reach => tr!("sandbox.goalNewReach", "Pass when: units reach an area"),
            NewKind::Spot => tr!("sandbox.goalNewSpot", "Pass when: spot a unit"),
            NewKind::Gather => tr!("sandbox.goalNewGather", "Pass when: gather resources"),
            NewKind::Survive => tr!("sandbox.goalNewSurvive", "Pass when: survive until"),
            NewKind::LoseAtMost => tr!("sandbox.goalNewLose", "Fail if: lose more than"),
            NewKind::EnemyEnters => {
                tr!(
                    "sandbox.goalNewEnemyEnters",
                    "Fail if: an enemy enters an area"
                )
            }
            NewKind::TimeRunsOut => tr!("sandbox.goalNewTime", "Fail if: time runs out"),
        }
    }
}

/// The authoring controls' own state.
#[derive(Default)]
pub(super) struct Authoring {
    pub(super) goal_form: Option<GoalForm>,
    /// The page a goal that needs what it makes asked for, taken by the panel to open it.
    pub(super) open_page: Option<Page>,
}

impl Authoring {
    /// Lets go of whatever `Esc` lets go of first: a goal being set up.
    pub(super) fn escape(&mut self) -> bool {
        self.goal_form.take().is_some()
    }

    /// Lets go of everything another page ends.
    pub(super) fn reset(&mut self) {
        self.goal_form = None;
        self.open_page = None;
    }
}

/// `text` cut to `max` UTF-16 code units, at a character boundary.
pub fn truncate_utf16(text: &str, max: usize) -> String {
    let mut units = 0;
    let mut out = String::new();
    for c in text.chars() {
        units += c.len_utf16();
        if units > max {
            break;
        }
        out.push(c);
    }
    out
}

/// The name a goal labels a kind of unit with: the game's name for it without the race it starts
/// with, cut to the longest label a scenario holds.
fn unit_label(view: &SandboxView, unit_type: u16) -> Option<String> {
    let name = match view.unit(unit_type) {
        Some(unit) => unit.name.clone(),
        None => {
            let full = view
                .roster
                .iter()
                .find(|x| x.unit_type == unit_type)?
                .name
                .clone();
            match full.split_once(' ') {
                Some((race, rest))
                    if ["Terran", "Zerg", "Protoss"].contains(&race) && !rest.trim().is_empty() =>
                {
                    rest.trim().to_string()
                }
                _ => full,
            }
        }
    };
    let name = truncate_utf16(name.trim(), MAX_LABEL);
    (!name.is_empty()).then_some(name)
}

/// The name of a kind of unit in the roster, for the chips that pick one.
fn roster_name(view: &SandboxView, entry: &RosterEntry) -> String {
    unit_label(view, entry.unit_type).unwrap_or_else(|| entry.name.clone())
}

/// How many units of `unit_type` (or of any kind) `owner` has on the map.
fn roster_count(view: &SandboxView, owner: u8, unit_type: Option<u16>) -> u32 {
    view.roster
        .iter()
        .filter(|x| x.owner == owner && unit_type.is_none_or(|t| t == x.unit_type))
        .map(|x| x.count)
        .sum()
}

/// A time limit stepped once from `seconds`: by 5 seconds up to two minutes, by 15 up to ten, and
/// by a minute after.
pub fn step_seconds(seconds: u32, delta: i32) -> u32 {
    let step = |s: u32| match s {
        0..120 => 5,
        120..600 => 15,
        _ => 60,
    };
    match delta.signum() {
        1 => (seconds + step(seconds)).min(MAX_SECONDS),
        -1 => seconds
            .saturating_sub(step(seconds.saturating_sub(1)))
            .max(5),
        _ => seconds,
    }
}

/// `seconds` as minutes and seconds.
fn clock(seconds: u32) -> String {
    format!("{}:{:02}", seconds / 60, seconds % 60)
}

/// Whether the amount of a goal of `kind` is one the controls set.
fn steps_amount(kind: GoalKind) -> bool {
    !matches!(kind, GoalKind::Spot | GoalKind::EnemyEnters)
}

/// An amount of a goal of `kind` as its stepper words it.
fn amount_label(kind: GoalKind, amount: u32) -> String {
    match kind.is_time() {
        true => clock(amount),
        false => amount.to_string(),
    }
}

/// The amount of a goal of `kind` stepped once from `amount`.
fn step_amount(kind: GoalKind, amount: u32, delta: i32) -> u32 {
    match kind {
        _ if kind.is_time() => step_seconds(amount, delta),
        GoalKind::Gather => step_resource(amount, delta).clamp(1, MAX_GATHER),
        GoalKind::LoseMoreThan => step_count(amount, delta, 0),
        _ => step_count(amount, delta, 1),
    }
}

/// A count stepped once from `count`, kept between `min` and the most a goal can count.
fn step_count(count: u32, delta: i32, min: u32) -> u32 {
    match delta.signum() {
        1 => (count + 1).min(MAX_COUNT),
        -1 => count.saturating_sub(1).max(min),
        _ => count,
    }
}

/// A row that names a part of the scenario and what it has of it, opening it when clicked, marked
/// where something about it wants looking at (`warned`).
fn summary_row(
    ui: &mut Ui,
    id: Id,
    icon: Icon,
    label: &str,
    value: &str,
    warned: bool,
) -> Response {
    let (rect, _) = ui.allocate_exact_size(vec2(ui.available_width(), 34.0), Sense::hover());
    let response = ui.interact(rect, id, Sense::click());
    let corner_radius = theme::radius(theme::RADIUS_CHIP);
    ui.painter().add(Shape::rect_stroke(
        rect,
        corner_radius,
        Stroke::new(theme::HAIRLINE, theme::CHIP_STROKE),
        StrokeKind::Inside,
    ));
    widgets::state_overlay(ui, &response, rect, corner_radius);
    widgets::focus_ring(ui, &response, rect, corner_radius);
    let color = match response.hovered() {
        true => theme::TEXT_PRIMARY,
        false => theme::TEXT_SECONDARY,
    };
    paint_icon(
        ui.painter(),
        pos2(rect.left() + 18.0, rect.center().y),
        18.0,
        icon,
        color,
    );
    let label_spec = text::body(14.0, BodyWeight::Medium).with_color(color);
    let label = label_spec.galley(ui, label);
    text::paint(
        ui.painter(),
        pos2(rect.left() + 34.0, rect.center().y - label.size().y * 0.5),
        label,
    );
    let value_spec = text::body(13.0, BodyWeight::Regular).with_color(theme::TEXT_DIM);
    let value = value_spec.galley(ui, value);
    let chevron = pos2(rect.right() - 14.0, rect.center().y);
    ui.painter().add(Shape::line(
        vec![
            chevron + vec2(-3.0, -5.0),
            chevron + vec2(2.0, 0.0),
            chevron + vec2(-3.0, 5.0),
        ],
        Stroke::new(1.4, color),
    ));
    text::paint(
        ui.painter(),
        pos2(
            rect.right() - 26.0 - value.size().x,
            rect.center().y - value.size().y * 0.5,
        ),
        value,
    );
    if warned {
        paint_warning_badge(ui.painter(), pos2(rect.left() + 26.0, rect.top() + 9.0));
    }
    response
}

/// The scenario's front page: what an attempt has to do to pass it, then a row for each part it can
/// have besides, saying what it has of it. Returns the page a row asks for.
pub(super) fn front(
    ui: &mut Ui,
    authoring: &mut Authoring,
    view: &SandboxView,
    asked: &mut Vec<SandboxCommand>,
) -> Option<Page> {
    let Some(draft) = &view.scenario_draft else {
        unavailable(ui);
        return None;
    };
    if goals(ui, authoring, view, draft, true, asked) {
        return None;
    }
    section(ui, &tr!("sandbox.scenarioOptional", "Optional"));
    let none = || tr!("sandbox.scenarioNone", "None");
    let mut rows = Vec::new();
    let fails = draft.goals.iter().filter(|x| !x.pass).count();
    rows.push((
        Page::Fails,
        Icon::Failed,
        match fails {
            0 => tr!("sandbox.scenarioNothing", "Nothing"),
            count => count.to_string(),
        },
    ));
    rows.push((
        Page::Areas,
        Icon::Areas,
        match draft.areas.len() {
            0 => none(),
            count => count.to_string(),
        },
    ));
    // Only a scenario with something to pass has levels.
    if draft.playable() {
        let levels = draft.levels.as_ref().map(|x| x.headline.name());
        let off = || tr!("sandbox.levelsOff", "Off");
        rows.push((Page::Levels, Icon::Levels, levels.unwrap_or_else(off)));
    }
    if view.players.iter().any(|x| !x.you) {
        rows.push((
            Page::Computers,
            Icon::Computers,
            computers_value(view, draft),
        ));
    }
    rows.push((
        Page::ExampleRun,
        Icon::Reference,
        match draft.reference_frames {
            None => none(),
            Some(frames) => clock(frames_to_seconds(frames)),
        },
    ));
    let mut opened = None;
    for (page, icon, value) in rows {
        let stale = draft.stale_reference().filter(|_| page == Page::ExampleRun);
        let row = summary_row(
            ui,
            Id::new(("sb_scenario_page", page)),
            icon,
            &page.title(),
            &value,
            stale.is_some(),
        );
        if let Some(stale) = stale {
            hint(ui, &row, &page.title(), Some(&stale), &[]);
        }
        if row.clicked() {
            opened = Some(page);
        }
    }
    opened
}

/// How the computers act, worded short: the way they all do, if they do.
fn computers_value(view: &SandboxView, draft: &ScenarioDraftView) -> String {
    let mut controls = view
        .players
        .iter()
        .filter(|x| !x.you)
        .map(|x| draft.side(x.id).controlled_by);
    let first = controls.next().unwrap_or_default();
    match controls.all(|x| x == first) {
        true => first.label(),
        false => tr!("sandbox.scenarioMixed", "Mixed"),
    }
}

/// The page of what fails an attempt.
pub(super) fn fails(
    ui: &mut Ui,
    authoring: &mut Authoring,
    view: &SandboxView,
    asked: &mut Vec<SandboxCommand>,
) {
    match &view.scenario_draft {
        Some(draft) => {
            goals(ui, authoring, view, draft, false, asked);
        }
        None => unavailable(ui),
    }
}

/// The page of the scenario's levels.
pub(super) fn levels_page(ui: &mut Ui, view: &SandboxView, asked: &mut Vec<SandboxCommand>) {
    match &view.scenario_draft {
        Some(draft) if draft.playable() => levels(ui, draft, asked),
        Some(_) => note(
            ui,
            &tr!("sandbox.levelsNeedGoal", "Add a goal to pass first."),
        ),
        None => unavailable(ui),
    }
}

/// The page of how the computers act. Returns the page asked for.
pub(super) fn computers(
    ui: &mut Ui,
    view: &SandboxView,
    asked: &mut Vec<SandboxCommand>,
) -> Option<Page> {
    let Some(draft) = &view.scenario_draft else {
        unavailable(ui);
        return None;
    };
    let mut opened = None;
    for player in view.players.iter().filter(|x| !x.you) {
        opened = controlled_by(ui, view, draft, player, asked).or(opened);
        ui.add_space(4.0);
    }
    opened
}

/// Who gives a computer player's units their orders: for one recorded, what its recording holds and
/// what its units do once it has played to its end, and for one following simple rules, its groups.
/// Returns the page asked for.
fn controlled_by(
    ui: &mut Ui,
    view: &SandboxView,
    draft: &ScenarioDraftView,
    player: &super::PlayerView,
    asked: &mut Vec<SandboxCommand>,
) -> Option<Page> {
    let side = draft.side(player.id);
    row(ui, 22.0, |ui| {
        ui.spacing_mut().item_spacing.x = 8.0;
        let (bar, _) = ui.allocate_exact_size(vec2(3.0, 14.0), Sense::hover());
        ui.painter().rect_filled(bar, 0.0, player.color);
        ui.label(text::body(13.0, BodyWeight::Medium).job(&player.name));
        if let Some(frames) = side
            .recording_frames
            .filter(|_| side.controlled_by == SideControl::Recorded)
        {
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                ui.label(
                    text::body(13.0, BodyWeight::Regular)
                        .with_color(theme::TEXT_DIM)
                        .job(&tr!(
                            "sandbox.scenarioRecordingLength",
                            "{{time}} of orders",
                            time = clock_of_frames(frames)
                        )),
                );
            });
        }
    });
    let mut controls = vec![
        SideControl::HoldStill,
        SideControl::Recorded,
        SideControl::Rules,
    ];
    if draft.can_replay || side.controlled_by == SideControl::Replay {
        controls.push(SideControl::Replay);
    }
    chip_rows(ui, controls.len(), 2, |ui, index, width| {
        let control = &controls[index];
        let label = &control.label();
        let response = choice_chip(
            ui,
            Id::new(("sb_scenario_controlled_by", player.id, index)),
            label,
            None,
            side.controlled_by == *control,
            width,
        );
        // A recording kept while the side holds still says so on the way back to it.
        if *control == SideControl::Recorded
            && side.controlled_by != SideControl::Recorded
            && side.recording_frames.is_some()
        {
            hint(
                ui,
                &response,
                label,
                Some(&tr!(
                    "sandbox.scenarioRecordingKept",
                    "Its recorded orders are kept until the scenario is saved."
                )),
                &[],
            );
        }
        if response.clicked() && side.controlled_by != *control {
            asked.push(SandboxCommand::EditScenario(
                ScenarioEdit::SetControlledBy {
                    player: player.id,
                    controlled_by: *control,
                },
            ));
        }
    });
    match (side.controlled_by, side.recording_frames) {
        (SideControl::Recorded, None) => return record_side(ui, draft, player, asked),
        (SideControl::Recorded, Some(_)) => return recording_end(ui, draft, &side, asked),
        (SideControl::Rules, _) => super::groups::side_groups(ui, view, &side, asked),
        _ => (),
    }
    None
}

/// The way to record a side that is to be recorded but has no recording yet: Record, whose take
/// gives the side the orders its units are clicked and commanded with. A take replaces the
/// example run, so with one there it opens the example run's page, whose Record asks first. Returns
/// the page asked for.
fn record_side(
    ui: &mut Ui,
    draft: &ScenarioDraftView,
    player: &super::PlayerView,
    asked: &mut Vec<SandboxCommand>,
) -> Option<Page> {
    let label = tr!(
        "sandbox.scenarioRecordSide",
        "Record {{side}}'s orders",
        side = player.name
    );
    let spec = text::body(13.0, BodyWeight::Medium).with_color(theme::TEXT_SECONDARY);
    let response = ui
        .add_enabled_ui(draft.can_record, |ui| {
            widgets::chip_button(ui, &spec, &label, vec2(ui.available_width(), CHIP_ROW))
        })
        .inner;
    let why = match draft.can_record {
        true => tr!(
            "sandbox.scenarioRecordSideNote",
            "Plays from 0:00. Click this side's units to command them, then Stop."
        ),
        false => tr!(
            "sandbox.referenceRecordUnavailable",
            "Save the scenario and open it again to record an example run."
        ),
    };
    hint(ui, &response, &label, Some(&why), &[]);
    if !response.clicked() {
        return None;
    }
    if draft.reference_frames.is_some() {
        return Some(Page::ExampleRun);
    }
    asked.push(SandboxCommand::Record);
    None
}

/// What a recorded side's idle units do once its recording has played to its end. Attack-moving
/// to an area with none drawn yet opens the areas' page, which it returns.
fn recording_end(
    ui: &mut Ui,
    draft: &ScenarioDraftView,
    side: &DraftSideView,
    asked: &mut Vec<SandboxCommand>,
) -> Option<Page> {
    row(ui, 20.0, |ui| {
        ui.label(
            text::body(12.5, BodyWeight::Medium)
                .with_color(theme::TEXT_SECONDARY)
                .job(&tr!(
                    "sandbox.scenarioWhenRecordingEnds",
                    "When the recording ends"
                )),
        );
    });
    let has_areas = !draft.areas.is_empty();
    let area_then = match side.then {
        SideEnd::AttackMoveTo(area) => SideEnd::AttackMoveTo(area),
        _ => SideEnd::AttackMoveTo(0),
    };
    let ends = [
        (
            SideEnd::Stay,
            tr!("sandbox.scenarioEndStay", "Stay and fight back"),
            true,
        ),
        (
            area_then,
            tr!("sandbox.scenarioEndAttackMove", "Attack-move to an area"),
            has_areas,
        ),
        (
            SideEnd::Hunt,
            tr!("sandbox.scenarioEndHunt", "Hunt the nearest enemy"),
            true,
        ),
    ];
    let taken = |end: SideEnd| match (end, side.then) {
        (SideEnd::AttackMoveTo(_), SideEnd::AttackMoveTo(_)) => true,
        (end, then) => end == then,
    };
    let mut page = None;
    for (index, (end, label, has_what_it_needs)) in ends.iter().enumerate() {
        let response = row(ui, CHIP_ROW, |ui| {
            choice_chip(
                ui,
                Id::new(("sb_scenario_recording_end", side.player, index)),
                label,
                None,
                taken(*end),
                ui.available_width(),
            )
        });
        if !has_what_it_needs {
            hint(
                ui,
                &response,
                label,
                Some(&tr!(
                    "sandbox.scenarioDrawAreaFirst",
                    "Draws an area first."
                )),
                &[],
            );
            if response.clicked() {
                page = Some(Page::Areas);
            }
            continue;
        }
        if response.clicked() && !taken(*end) {
            asked.push(SandboxCommand::EditScenario(
                ScenarioEdit::SetRecordingEnd {
                    player: side.player,
                    then: *end,
                },
            ));
        }
    }
    if let SideEnd::AttackMoveTo(taken_area) = side.then {
        chip_rows(ui, draft.areas.len(), 2, |ui, index, width| {
            let response = choice_chip(
                ui,
                Id::new(("sb_scenario_recording_end_area", side.player, index)),
                &draft.areas[index].name,
                None,
                taken_area == index,
                width,
            );
            if response.clicked() && taken_area != index {
                asked.push(SandboxCommand::EditScenario(
                    ScenarioEdit::SetRecordingEnd {
                        player: side.player,
                        then: SideEnd::AttackMoveTo(index),
                    },
                ));
            }
        });
    }
    page
}

/// How many whole seconds of game time `frames` are, at 42 ms a frame.
pub(super) fn frames_to_seconds(frames: u32) -> u32 {
    (u64::from(frames) * 42 / 1000) as u32
}

/// A line of warning text, wrapped to the inspector.
pub(super) fn warning(ui: &mut Ui, text: &str) {
    let width = ui.available_width();
    ui.label(
        text::body(12.5, BodyWeight::Regular)
            .with_color(theme::TEXT_WARNING)
            .job_wrapped(text, width),
    );
}

/// Why the scenario can't be made in this game.
pub(super) fn unavailable(ui: &mut Ui) {
    note(
        ui,
        &tr!(
            "sandbox.scenarioUnavailableHere",
            "No scenario can be made in this game."
        ),
    );
}

/// The goals of one kind, those to pass or those that fail an attempt, with the ways to add one, or
/// the goal being set up in place of it all. Returns whether one is.
fn goals(
    ui: &mut Ui,
    authoring: &mut Authoring,
    view: &SandboxView,
    draft: &ScenarioDraftView,
    pass: bool,
    asked: &mut Vec<SandboxCommand>,
) -> bool {
    let mut edit = |edit: ScenarioEdit| asked.push(SandboxCommand::EditScenario(edit));
    if let Some(form) = authoring.goal_form.clone() {
        goal_form(ui, authoring, view, draft, form, &mut edit);
        return true;
    }
    let title = match pass {
        true => tr!("sandbox.scenarioToPass", "To pass"),
        false => tr!("sandbox.scenarioFailIf", "Fail if (any)"),
    };
    section(ui, &title);
    let mut any = false;
    for (index, goal) in draft.goals.iter().enumerate() {
        if goal.pass == pass {
            any = true;
            goal_row(ui, view, index, goal, &mut edit);
        }
    }
    // With nothing to pass yet, the ways to add a goal to pass are lit: a scenario needs one to be
    // played.
    add_goal_chips(ui, authoring, view, draft, pass, pass && !any);
    ui.add_space(4.0);
    false
}

/// The scenario's levels: the headline number a passing attempt is measured by, the author's run
/// the bars are spaced from and the level it is at, and the bars, a row each with a stepper. Only a
/// scenario with a pass goal has them, so only one is shown them.
fn levels(ui: &mut Ui, draft: &ScenarioDraftView, asked: &mut Vec<SandboxCommand>) {
    let mut levels_edit =
        |change: LevelsEdit| asked.push(SandboxCommand::EditScenario(ScenarioEdit::Levels(change)));
    // No levels, then each headline number.
    let mut choices = vec![None];
    choices.extend(HeadlineKind::ALL.iter().copied().map(Some));
    let current = draft.levels.as_ref().map(|x| x.headline);
    let at = choices.iter().position(|&x| x == current).unwrap_or(0);
    let label = current.map_or_else(|| tr!("sandbox.levelsNone", "No levels"), |x| x.name());
    let delta = stepper_row(
        ui,
        "sb_scenario_headline",
        &tr!("sandbox.levelsHeadline", "Headline number"),
        None,
        &label,
    );
    if delta != 0 {
        let next = (at as i32 + delta).rem_euclid(choices.len() as i32) as usize;
        levels_edit(LevelsEdit::SetHeadline(choices[next]));
    }
    let Some(levels) = draft.levels.as_ref() else {
        return;
    };
    let headline = levels.headline;
    match levels.run {
        Some((value, source)) => {
            let line = match source {
                RunSourceView::Try => tr!(
                    "sandbox.levelsRunTry",
                    "Your run: {{value}}, your last passing Try",
                    value = headline.format(value)
                ),
                RunSourceView::Reference => tr!(
                    "sandbox.levelsRunReference",
                    "Your run: {{value}}, the example run",
                    value = headline.format(value)
                ),
                RunSourceView::Saved => tr!(
                    "sandbox.levelsRunSaved",
                    "Your run: {{value}}, as saved",
                    value = headline.format(value)
                ),
            };
            let width = ui.available_width();
            ui.label(
                text::body(13.5, BodyWeight::Medium)
                    .with_color(theme::TEXT_SECONDARY)
                    .job_wrapped(&line, width),
            );
        }
        None => {
            let line = tr!(
                "sandbox.levelsNoRunYet",
                "Your run: none yet, bars from {{value}}",
                value = headline.format(levels.nominal)
            );
            let width = ui.available_width();
            ui.label(
                text::body(13.5, BodyWeight::Medium)
                    .with_color(theme::TEXT_DIM)
                    .job_wrapped(&line, width),
            );
        }
    }
    let tier = levels.run_tier;
    let delta = stepper_row(
        ui,
        "sb_scenario_run_tier",
        &tr!("sandbox.levelsRunAt", "Your run is at"),
        Some(tier.color()),
        &tier.name(),
    );
    if delta != 0 {
        let index = (tier as i32 + delta).clamp(0, LevelTier::ALL.len() as i32 - 1) as usize;
        if LevelTier::ALL[index] != tier {
            levels_edit(LevelsEdit::SetRunTier(LevelTier::ALL[index]));
        }
    }
    // With no passing run of the author's to set the bars from, the button tries the scenario to
    // make one.
    let spec = text::body(13.0, BodyWeight::Medium).with_color(theme::TEXT_SECONDARY);
    let from_label = match levels.run {
        Some(_) => tr!("sandbox.levelsFromRun", "Set from my run"),
        None => tr!("sandbox.levelsTryForRun", "Try it to set from your run"),
    };
    let from_run =
        widgets::chip_button(ui, &spec, &from_label, vec2(ui.available_width(), CHIP_ROW));
    let try_for_run = from_run.clicked() && levels.run.is_none();
    if from_run.clicked() && levels.run.is_some() {
        levels_edit(LevelsEdit::SetFromRun);
    }
    // Best first, as a ladder reads, in rows closer together than the controls above them so the
    // five read as one ladder.
    ui.add_space(2.0);
    ui.label(
        text::body(11.5, BodyWeight::Semibold)
            .with_color(theme::TEXT_LABEL)
            .job(&tr!("sandbox.levelsBars", "Bar for each level")),
    );
    let bars: Vec<(LevelTier, u32)> = levels.bars.tiers().collect();
    ui.scope(|ui| {
        ui.spacing_mut().item_spacing.y = 3.0;
        for (index, &(tier, bar)) in bars.iter().enumerate().rev() {
            let delta = stepper_row_sized(
                ui,
                ("sb_scenario_bar", index),
                &tier.name(),
                Some(tier.color()),
                &headline.format(bar),
                BAR_ROW,
            );
            if delta != 0 {
                levels_edit(LevelsEdit::StepBar { index, delta });
            }
        }
    });
    if try_for_run {
        asked.push(SandboxCommand::Session(SessionCommand::Try));
    }
}

/// How wide the steppers of the levels' rows are.
const LEVELS_STEPPER: f32 = 172.0;

/// How tall a bar's row of the levels is.
const BAR_ROW: f32 = 26.0;

/// A row of the levels: its label, after a swatch of `color` if there is one, and a stepper showing
/// `value`. Returns which way the stepper was asked to step.
fn stepper_row(
    ui: &mut Ui,
    id: impl std::hash::Hash + std::fmt::Debug,
    label: &str,
    color: Option<egui::Color32>,
    value: &str,
) -> i32 {
    stepper_row_sized(ui, id, label, color, value, CHIP_ROW)
}

/// A row of the levels `height` tall, as [`stepper_row`] draws one.
fn stepper_row_sized(
    ui: &mut Ui,
    id: impl std::hash::Hash + std::fmt::Debug,
    label: &str,
    color: Option<egui::Color32>,
    value: &str,
    height: f32,
) -> i32 {
    row(ui, height, |ui| {
        ui.spacing_mut().item_spacing.x = 8.0;
        let width = ui.available_width() - LEVELS_STEPPER - 8.0;
        let (rect, response) = ui.allocate_exact_size(vec2(width, height), Sense::hover());
        let mut x = rect.left();
        if let Some(color) = color {
            let swatch = Rect::from_min_size(pos2(x, rect.center().y - 5.0), Vec2::splat(10.0));
            ui.painter().rect_filled(swatch, theme::radius(2), color);
            x += 16.0;
        }
        let spec = text::body(13.5, BodyWeight::Medium);
        let galley = spec.layout(ui.ctx(), spec.job_truncated(label, rect.right() - x));
        if galley.elided {
            hint(ui, &response, label, None, &[]);
        }
        text::paint(
            ui.painter(),
            pos2(x, rect.center().y - galley.size().y * 0.5),
            galley,
        );
        ui.push_id(id, |ui| {
            widgets::stepper(ui, value, vec2(LEVELS_STEPPER, height))
        })
        .inner
    })
}

/// One goal of the scenario: worded as the start card words it, with its amount and a way to take it
/// out.
fn goal_row(
    ui: &mut Ui,
    view: &SandboxView,
    index: usize,
    goal: &DraftGoalView,
    edit: &mut impl FnMut(ScenarioEdit),
) {
    let stepper_width = 118.0;
    let remove_width = CHIP_ROW;
    // A goal with no amount to set has its rule take the stepper's room as well.
    let stepped = steps_amount(goal.kind);
    let text_width = match stepped {
        true => ui.available_width() - stepper_width - remove_width - 12.0,
        false => ui.available_width() - remove_width - 6.0,
    };
    let swatch_width = match goal.owner {
        Some(_) => 16.0,
        None => 0.0,
    };
    // A rule too long for one line goes on to a second, and only past that is it cut.
    let rule = goal.rule();
    let spec = text::body(14.0, BodyWeight::Medium);
    let mut job = spec.job_wrapped(&rule, text_width - swatch_width);
    job.wrap.max_rows = 2;
    let galley = spec.layout(ui.ctx(), job);
    let cut = galley.elided;
    let height = CHIP_ROW.max(galley.size().y + 6.0);
    row(ui, height, |ui| {
        ui.spacing_mut().item_spacing.x = 6.0;
        let (rect, response) = ui.allocate_exact_size(vec2(text_width, height), Sense::hover());
        let x = rect.left() + swatch_width;
        if let Some(owner) = goal.owner {
            let swatch =
                Rect::from_min_size(pos2(rect.left(), rect.center().y - 5.0), Vec2::splat(10.0));
            ui.painter()
                .rect_filled(swatch, theme::radius(2), view.player_color(owner));
        }
        text::paint(
            ui.painter(),
            pos2(x, rect.center().y - galley.size().y * 0.5),
            galley,
        );
        if cut || goal.owner.is_some() {
            let owner = goal.owner.map(|x| view.player_name(x));
            let note = owner.map(|owner| {
                tr!(
                    "sandbox.goalOwner",
                    "Counts {{owner}}'s units",
                    owner = owner
                )
            });
            hint(ui, &response, &rule, note.as_deref(), &[]);
        }
        if stepped {
            let label = amount_label(goal.kind, goal.amount);
            let delta = ui
                .push_id(("sb_scenario_goal_amount", index), |ui| {
                    widgets::stepper(ui, &label, vec2(stepper_width, CHIP_ROW))
                })
                .inner;
            if delta != 0 {
                let amount = step_amount(goal.kind, goal.amount, delta);
                if amount != goal.amount {
                    edit(ScenarioEdit::SetGoalAmount {
                        goal: index,
                        amount,
                    });
                }
            }
        }
        let remove = ui
            .push_id(("sb_scenario_goal_remove", index), |ui| {
                icon_button(ui, Icon::Delete, remove_width, true)
            })
            .inner;
        hint(
            ui,
            &remove,
            &tr!("sandbox.scenarioRemoveGoal", "Remove goal"),
            None,
            &[],
        );
        if remove.clicked() {
            edit(ScenarioEdit::RemoveGoal(index));
        }
    });
    if let Some(available) = goal.available.filter(|&x| x < goal.amount) {
        warning(
            ui,
            &tr_plural!(
                "sandbox.scenarioGoalShort",
                u64::from(available),
                one = "Only {{count}} on the map at 0:00, so nobody can pass",
                other = "Only {{count}} on the map at 0:00, so nobody can pass"
            ),
        );
    }
}

/// A square chip holding a glyph, `size` across.
pub(super) fn icon_button(ui: &mut Ui, icon: Icon, size: f32, enabled: bool) -> Response {
    let sense = match enabled {
        true => Sense::click(),
        false => Sense::hover(),
    };
    ui.scope(|ui| {
        let (rect, response) = ui.allocate_exact_size(Vec2::splat(size), sense);
        if !enabled {
            ui.multiply_opacity(theme::DISABLED_OPACITY);
        }
        let corner_radius = theme::radius(theme::RADIUS_CHIP);
        ui.painter().add(Shape::rect_stroke(
            rect,
            corner_radius,
            Stroke::new(theme::HAIRLINE, theme::CHIP_STROKE),
            StrokeKind::Inside,
        ));
        if enabled {
            widgets::state_overlay(ui, &response, rect, corner_radius);
            widgets::focus_ring(ui, &response, rect, corner_radius);
        }
        let color = match enabled && response.hovered() {
            true => theme::TEXT_PRIMARY,
            false => theme::TEXT_SECONDARY,
        };
        paint_icon(ui.painter(), rect.center(), 18.0, icon, color);
        response
    })
    .inner
}

/// The goals that can be added to one list, `pass` or fail, each disabled with the reason where it
/// can't be. One that needs an area while there is none opens the areas' page instead. `lit` marks
/// them as the way on.
fn add_goal_chips(
    ui: &mut Ui,
    authoring: &mut Authoring,
    view: &SandboxView,
    draft: &ScenarioDraftView,
    pass: bool,
    lit: bool,
) {
    let full = draft.goals.len() >= MAX_GOALS;
    let others = view.players.iter().any(|x| !x.you);
    let has_areas = !draft.areas.is_empty();
    let has = |kind: GoalKind| draft.goals.iter().any(|x| x.kind == kind);
    let (kinds, columns): (&[NewKind], usize) = match pass {
        true => (
            &[
                NewKind::Kill,
                NewKind::Have,
                NewKind::Reach,
                NewKind::Spot,
                NewKind::Gather,
                NewKind::Survive,
            ],
            3,
        ),
        false => (
            &[
                NewKind::LoseAtMost,
                NewKind::EnemyEnters,
                NewKind::TimeRunsOut,
            ],
            2,
        ),
    };
    chip_rows(ui, kinds.len(), columns, |ui, index, width| {
        let kind = kinds[index];
        let why = if full {
            Some(tr!(
                "sandbox.scenarioGoalsFull",
                "A scenario has at most 8 goals."
            ))
        } else {
            match kind {
                NewKind::Kill | NewKind::Spot if !others => Some(tr!(
                    "sandbox.scenarioNoOtherPlayer",
                    "There's no other player whose units could count."
                )),
                NewKind::Survive | NewKind::TimeRunsOut if has(kind.goal_kind()) => Some(tr!(
                    "sandbox.scenarioOneTime",
                    "A scenario has one of these."
                )),
                _ => None,
            }
        };
        let label = kind.add_label();
        let needs_area = matches!(kind, NewKind::Reach | NewKind::EnemyEnters) && !has_areas;
        let color = match lit && why.is_none() {
            true => crate::colors::BLUE99,
            false => theme::TEXT_SECONDARY,
        };
        let response = ui
            .add_enabled_ui(why.is_none(), |ui| {
                let spec = text::body(13.0, BodyWeight::Medium).with_color(color);
                widgets::chip_button(ui, &spec, &format!("+ {label}"), vec2(width, CHIP_ROW))
            })
            .inner;
        if lit && why.is_none() {
            ui.painter().add(Shape::rect_stroke(
                response.rect,
                theme::radius(theme::RADIUS_CHIP),
                Stroke::new(theme::HAIRLINE, crate::colors::BLUE80),
                StrokeKind::Inside,
            ));
        }
        let note = match (&why, needs_area) {
            (Some(why), _) => Some(why.clone()),
            (None, true) => Some(tr!("sandbox.scenarioDrawAreaFirst", "Draws an area first.")),
            (None, false) => None,
        };
        hint(ui, &response, &label, note.as_deref(), &[]);
        if response.clicked() {
            match needs_area {
                true => authoring.open_page = Some(Page::Areas),
                false => authoring.goal_form = Some(new_form(kind, view, draft)),
            }
        }
    });
}

/// A goal of `kind` as it is first set up: one that counts another player's units counts those of
/// the units selected, if another player's are, and otherwise of the first other player.
fn new_form(kind: NewKind, view: &SandboxView, draft: &ScenarioDraftView) -> GoalForm {
    let other_selected = view
        .selection
        .as_ref()
        .filter(|x| view.player(x.owner).is_some_and(|player| !player.you));
    let first_other = view.players.iter().find(|x| !x.you).map(|x| x.id);
    let you = view.you().map(|x| x.id);
    let area = (!draft.areas.is_empty()).then_some(0);
    let mut form = GoalForm {
        kind,
        owner: None,
        unit_type: None,
        amount: 1,
        area: None,
        gas: false,
    };
    match kind {
        NewKind::Kill => match other_selected {
            Some(selection) => {
                form.owner = Some(selection.owner);
                form.unit_type = selection.unit_type;
                form.amount = (selection.count as u32).clamp(1, MAX_COUNT);
            }
            None => {
                form.owner = first_other;
                form.amount = first_other
                    .map_or(1, |owner| roster_count(view, owner, None))
                    .clamp(1, MAX_COUNT);
            }
        },
        NewKind::Spot => {
            form.owner = other_selected.map(|x| x.owner).or(first_other);
            form.unit_type = other_selected.and_then(|x| x.unit_type);
        }
        NewKind::Have => form.owner = you,
        NewKind::Reach => {
            form.owner = you;
            form.area = area;
        }
        NewKind::LoseAtMost => {
            form.owner = you;
            form.amount = 0;
        }
        NewKind::EnemyEnters => form.area = area,
        NewKind::Gather => form.amount = DEFAULT_GATHER,
        NewKind::Survive | NewKind::TimeRunsOut => form.amount = DEFAULT_SECONDS,
    }
    form
}

/// The goal the form sets up, once it has all it needs.
fn form_goal(form: &GoalForm, view: &SandboxView, draft: &ScenarioDraftView) -> Option<NewGoal> {
    let unit_label = |unit_type: Option<u16>| unit_type.and_then(|x| unit_label(view, x));
    let area_label = |area: usize| {
        draft
            .areas
            .get(area)
            .map(|x| truncate_utf16(&x.name, MAX_LABEL))
    };
    Some(match form.kind {
        NewKind::Kill => NewGoal::Kill {
            owner: form.owner?,
            unit_type: form.unit_type,
            count: form.amount.max(1),
            label: unit_label(form.unit_type),
        },
        NewKind::Have => NewGoal::Have {
            unit_type: form.unit_type?,
            count: form.amount.max(1),
            label: unit_label(form.unit_type),
        },
        NewKind::Reach => NewGoal::Reach {
            area: form.area?,
            unit_type: form.unit_type,
            count: form.amount.max(1),
            label: unit_label(form.unit_type),
        },
        NewKind::Spot => NewGoal::Spot {
            owner: form.owner?,
            unit_type: form.unit_type?,
            label: unit_label(form.unit_type),
        },
        NewKind::Gather => NewGoal::Gather {
            gas: form.gas,
            amount: form.amount.max(1),
            label: Some(resource_label(form.gas)),
        },
        NewKind::Survive => NewGoal::Survive {
            seconds: form.amount.clamp(1, MAX_SECONDS),
        },
        NewKind::LoseAtMost => NewGoal::LoseAtMost {
            unit_type: form.unit_type,
            count: form.amount,
            label: unit_label(form.unit_type),
        },
        NewKind::EnemyEnters => NewGoal::EnemyEnters {
            area: form.area?,
            label: area_label(form.area?),
        },
        NewKind::TimeRunsOut => NewGoal::TimeRunsOut {
            seconds: form.amount.clamp(1, MAX_SECONDS),
        },
    })
}

/// What a goal gathering gas, or minerals, labels what it gathers.
fn resource_label(gas: bool) -> String {
    match gas {
        true => tr!("sandbox.goalGas", "Gas"),
        false => tr!("sandbox.goalMinerals", "Minerals"),
    }
}

/// The goal being set up: whose units it counts and of what kind, where, how many, and the buttons
/// that add it or put it away.
fn goal_form(
    ui: &mut Ui,
    authoring: &mut Authoring,
    view: &SandboxView,
    draft: &ScenarioDraftView,
    mut form: GoalForm,
    edit: &mut impl FnMut(ScenarioEdit),
) {
    section(ui, &form.kind.form_title());
    let counts_others = matches!(form.kind, NewKind::Kill | NewKind::Spot);
    if counts_others {
        let others: Vec<_> = view.players.iter().filter(|x| !x.you).collect();
        chip_rows(
            ui,
            others.len(),
            others.len().clamp(1, 2),
            |ui, index, width| {
                let player = others[index];
                let response = choice_chip(
                    ui,
                    Id::new(("sb_scenario_form_owner", player.id)),
                    &player.name,
                    Some(player.color),
                    form.owner == Some(player.id),
                    width,
                );
                if response.clicked() && form.owner != Some(player.id) {
                    form.owner = Some(player.id);
                    form.unit_type = None;
                    if form.kind == NewKind::Kill {
                        form.amount = roster_count(view, player.id, None).clamp(1, MAX_COUNT);
                    }
                }
            },
        );
    }
    if matches!(form.kind, NewKind::Reach | NewKind::EnemyEnters) {
        section(ui, &tr!("sandbox.scenarioFormArea", "Area"));
        chip_rows(ui, draft.areas.len(), 2, |ui, index, width| {
            let response = choice_chip(
                ui,
                Id::new(("sb_scenario_form_area", index)),
                &draft.areas[index].name,
                None,
                form.area == Some(index),
                width,
            );
            if response.clicked() {
                form.area = Some(index);
            }
        });
    }
    match form.kind {
        // A goal that has to name a kind picks it from every kind the player's race has.
        NewKind::Have | NewKind::Spot => {
            section(ui, &tr!("sandbox.scenarioFormUnit", "Unit"));
            let race = form
                .owner
                .and_then(|x| view.player(x))
                .and_then(|x| x.race)
                .unwrap_or(SpawnRace::Terran);
            let color = view.player_color(form.owner.unwrap_or(NEUTRAL_PLAYER));
            let tiles = Tiles::across(ui.available_width());
            for (buildings, salt) in [(false, "goal_units"), (true, "goal_buildings")] {
                let units = roster(race, buildings);
                if let Some(unit) =
                    unit_grid(ui, view, units, color, (form.unit_type, 1), salt, tiles)
                {
                    form.unit_type = Some(unit);
                }
            }
        }
        NewKind::Kill | NewKind::Reach | NewKind::LoseAtMost => {
            if let Some(owner) = form.owner {
                let kinds: Vec<&RosterEntry> =
                    view.roster.iter().filter(|x| x.owner == owner).collect();
                let any = tr!("sandbox.scenarioAnyUnit", "Any unit");
                chip_rows(ui, kinds.len() + 1, 2, |ui, index, width| {
                    let (unit_type, label, count) = match index {
                        0 => (None, any.clone(), roster_count(view, owner, None)),
                        _ => {
                            let entry = kinds[index - 1];
                            (Some(entry.unit_type), roster_name(view, entry), entry.count)
                        }
                    };
                    let text = format!("{label} ×{count}");
                    let response = choice_chip(
                        ui,
                        Id::new(("sb_scenario_form_kind", index)),
                        &text,
                        None,
                        form.unit_type == unit_type,
                        width,
                    );
                    hint(ui, &response, &label, None, &[]);
                    if response.clicked() && form.unit_type != unit_type {
                        form.unit_type = unit_type;
                        if form.kind == NewKind::Kill {
                            form.amount = count.clamp(1, MAX_COUNT);
                        }
                    }
                });
            }
        }
        NewKind::Gather => {
            chip_rows(ui, 2, 2, |ui, index, width| {
                let gas = index == 1;
                let response = choice_chip(
                    ui,
                    Id::new(("sb_scenario_form_resource", index)),
                    &resource_label(gas),
                    None,
                    form.gas == gas,
                    width,
                );
                if response.clicked() {
                    form.gas = gas;
                }
            });
        }
        NewKind::Survive | NewKind::EnemyEnters | NewKind::TimeRunsOut => (),
    }
    let kind = form.kind.goal_kind();
    if steps_amount(kind) {
        let delta = widgets::stepper(
            ui,
            &amount_label(kind, form.amount),
            vec2(ui.available_width(), CHIP_ROW),
        );
        form.amount = step_amount(kind, form.amount, delta);
    }
    let goal = form_goal(&form, view, draft);
    let preview = DraftGoalView {
        kind,
        pass: form.kind.is_pass(),
        owner: None,
        label: match &goal {
            Some(
                NewGoal::Kill { label, .. }
                | NewGoal::Have { label, .. }
                | NewGoal::Reach { label, .. }
                | NewGoal::Spot { label, .. }
                | NewGoal::Gather { label, .. }
                | NewGoal::LoseAtMost { label, .. }
                | NewGoal::EnemyEnters { label, .. },
            ) => label.clone(),
            _ => None,
        },
        amount: form.amount,
        available: None,
        area: form.area,
    };
    ui.label(
        text::body(14.0, BodyWeight::Medium)
            .with_color(theme::TEXT_SECONDARY)
            .job_wrapped(&preview.rule(), ui.available_width()),
    );
    let mut close = false;
    row(ui, 34.0, |ui| {
        ui.spacing_mut().item_spacing.x = 6.0;
        let half = (ui.available_width() - 6.0) / 2.0;
        let spec = text::button_label(13.0).with_letter_spacing(1.2);
        let cancel = widgets::plate_button(
            ui,
            &spec,
            &tr!("sandbox.cancel", "Cancel"),
            vec2(half, 34.0),
            widgets::ButtonPlate::standard(),
        );
        let add = ui
            .add_enabled_ui(goal.is_some(), |ui| {
                widgets::plate_button(
                    ui,
                    &spec,
                    &tr!("sandbox.scenarioAddGoalButton", "Add goal"),
                    vec2(half, 34.0),
                    widgets::ButtonPlate::primary(),
                )
            })
            .inner;
        if cancel.clicked() {
            close = true;
        }
        if add.clicked()
            && let Some(goal) = goal.clone()
        {
            edit(ScenarioEdit::AddGoal(goal));
            close = true;
        }
    });
    authoring.goal_form = (!close).then_some(form);
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn labels_are_cut_as_the_app_counts_them() {
        assert_eq!(truncate_utf16("abc", 2), "ab");
        assert_eq!(truncate_utf16("a😀b", 2), "a");
        assert_eq!(truncate_utf16("a😀b", 3), "a😀");
        assert_eq!(truncate_utf16("", 5), "");
    }

    #[test]
    fn a_time_limit_steps_finer_where_it_is_short() {
        assert_eq!(step_seconds(60, 1), 65);
        assert_eq!(step_seconds(60, -1), 55);
        assert_eq!(step_seconds(5, -1), 5);
        assert_eq!(step_seconds(120, 1), 135);
        assert_eq!(step_seconds(120, -1), 115);
        assert_eq!(step_seconds(600, 1), 660);
        assert_eq!(step_seconds(600, -1), 585);
        assert_eq!(step_seconds(3600, 1), 3600);
    }

    #[test]
    fn counts_stay_within_what_a_goal_can_count() {
        assert_eq!(step_count(1, -1, 1), 1);
        assert_eq!(step_count(0, -1, 0), 0);
        assert_eq!(step_count(MAX_COUNT, 1, 0), MAX_COUNT);
    }
}
