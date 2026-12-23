//! The saved scenario of a sandbox game: a position described by what is on the map and what each
//! unit was doing, which the game rebuilds when it starts from one, and which the sandbox's
//! Scenario controls capture to be saved.
//!
//! The format is the app's `SandboxScenario` (`common/sandbox/scenario.ts`), which the app checks
//! a file against before handing it to a game. The two are kept in step by tests on both sides
//! reading the shared sample, `common/sandbox/scenario-sample.json`.

use serde::{Deserialize, Serialize};

use crate::app_messages::GameType;

/// The version of the format this build reads and writes.
pub const FORMAT_VERSION: u32 = 2;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Scenario {
    pub format_version: u32,
    /// A UUID, which names the scenario's file.
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// When it was first saved, as an ISO 8601 date.
    pub created_at: String,
    /// When it was last saved, as an ISO 8601 date.
    pub updated_at: String,
    pub map: ScenarioMap,
    pub game_type: GameType,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub game_sub_type: Option<u8>,
    /// The players, the local player first; units name their owner by an index into this.
    pub players: Vec<ScenarioPlayer>,
    pub units: Vec<ScenarioUnit>,
    /// How much is left in each mineral field, geyser and gas building, by where it stands. One
    /// the map has that isn't listed was mined out.
    pub resources: Vec<ScenarioResource>,
    /// The names of the cheats that were on, as the setup names them.
    pub cheats: Vec<String>,
    /// The top-left corner of the local player's view, in map pixels.
    pub camera: Point,
    /// The tiles creep covers, as runs along the map's rows. Left out where there is none.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub creep: Vec<CreepRun>,
    /// The seed the synced RNG starts every run of the scenario from: each attempt, the reference
    /// run and each attempt played back. With [`Scenario::vary_luck`] an attempt draws its own.
    pub seed: u32,
    /// Whether each attempt starts the synced RNG from a seed of its own rather than
    /// [`Scenario::seed`], so that its luck varies. Every attempt records the seed it had.
    pub vary_luck: bool,
    /// What the person sees of the map while playing the scenario.
    pub vision: Vision,
    /// Named parts of the map that goals refer to by their index.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub areas: Vec<ScenarioArea>,
    /// What an attempt has to do to pass, and what fails it. Left out when there is neither.
    #[serde(default, skip_serializing_if = "ScenarioGoals::is_empty")]
    pub goals: ScenarioGoals,
    /// The headline number a passing attempt is measured by, and the bars that place it on a
    /// level. Left out of a scenario without them, which only a scenario with a pass goal has.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub levels: Option<ScenarioLevels>,
    /// A recorded run of the scenario that shows how it is played.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reference: Option<ScenarioRun>,
    /// The coaching: what to do at points of the reference run, shown as hints while trying.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub moments: Vec<ScenarioMoment>,
    /// The replay the position was taken from, and what its players did there next. Left out for
    /// a scenario made in the sandbox.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from_replay: Option<ReplaySource>,
}

/// A replay a scenario's position was taken from: the frame it was taken at and the replay's
/// commands from there on, which a player [`ControlledBy::Replay`] plays back. A command names
/// units by the tags they had in the replay, so each tag it names comes with what the unit was in
/// the replay as the command ran, for the unit standing in for it to be found.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplaySource {
    /// The replay frame the position was taken at.
    pub frame: u32,
    /// How many frames of the replay after it the commands cover.
    pub frames: u32,
    /// The tag each of the scenario's units had in the replay, by its index.
    pub unit_tags: Vec<u32>,
    /// What each of the scenario's players had selected and in their control groups then, by
    /// their index.
    pub players: Vec<ReplayPlayerState>,
    /// The replay's commands from the frame it was taken at, by frame.
    pub commands: Vec<ReplayCommand>,
}

/// A player's selection and control groups, as the tags of the units in them.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplayPlayerState {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub selection: Vec<u32>,
    /// The groups that hold units, `[group, tags]`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub groups: Vec<(u8, Vec<u32>)>,
}

/// A command a player gave in the replay.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplayCommand {
    /// The frame it ran on, counted from the frame the position was taken at.
    pub frame: u32,
    /// The player it ran as, as an index into [`Scenario::players`].
    pub player: u8,
    /// The command's bytes, in base64.
    pub bytes: String,
    /// Each unit the command names that lived as it ran.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub units: Vec<ReplayUnit>,
}

/// A unit of the replay as a command named it: `[tag, owner, unit type, x, y]`, `owner` the
/// scenario's index of the player who had it, or 255 for none of them.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReplayUnit(pub u32, pub u8, pub u16, pub i16, pub i16);

/// What the person sees of the map while playing a scenario.
#[derive(Copy, Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Vision {
    /// Only what their units see, under the fog of war.
    #[default]
    Fog,
    /// The whole map.
    Revealed,
}

/// A named rectangle of the map, in map pixels, its edges included.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenarioArea {
    pub name: String,
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

/// The goals of a scenario: an attempt passes once every pass goal is met, and fails as soon as one
/// fail goal trips.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenarioGoals {
    pub pass: Vec<PassGoal>,
    pub fail: Vec<FailGoal>,
}

impl ScenarioGoals {
    pub fn is_empty(&self) -> bool {
        self.pass.is_empty() && self.fail.is_empty()
    }
}

/// A goal an attempt has to meet to pass. `label` names what is counted for the player, in the
/// scenario's language. Units named by `units` are [`ScenarioUnit::index`]es; the units a goal
/// counts are those there are as an attempt starts.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum PassGoal {
    /// Kill `count` units of the scenario's player `owner`: of type `unit_type` if given, of the
    /// units `units` names if any.
    Kill {
        owner: u8,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        unit_type: Option<u16>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        units: Vec<u32>,
        count: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
    /// Have `count` finished units of type `unit_type`, the tech `tech` (`count` 1), or `count`
    /// levels of the upgrade `upgrade`: exactly one of the three. By attempt frame `by_frame`, if
    /// given.
    Have {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        unit_type: Option<u16>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tech: Option<u8>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        upgrade: Option<u8>,
        count: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        by_frame: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
    /// Have `count` of the local player's units (of type `unit_type` if given) inside the area at
    /// index `area` at once.
    Reach {
        area: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        unit_type: Option<u16>,
        count: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
    /// See a unit of type `unit_type` of the scenario's player `owner`.
    Spot {
        unit_type: u16,
        owner: u8,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
    /// Gather `amount` minerals or gas during the attempt, by attempt frame `by_frame` if given.
    Gather {
        resource: GatheredResource,
        amount: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        by_frame: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
    /// Reach attempt frame `until_frame` without failing.
    Survive {
        until_frame: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GatheredResource {
    Minerals,
    Gas,
}

/// What a scenario's headline number measures of a passing attempt.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum HeadlineMetric {
    /// The frames it took to pass: lower is better.
    TimeTaken,
    /// The minerals and gas the person's units lost were worth: lower is better.
    ValueLost,
    /// The minerals and gas the enemies' units killed were worth: higher is better.
    ValueKilled,
    /// The minerals and gas the person gathered: higher is better.
    Mined,
    /// The frames the attempt lasted: higher is better.
    TimeSurvived,
}

impl HeadlineMetric {
    /// Whether a lower value is the better one.
    pub fn lower_is_better(self) -> bool {
        matches!(self, HeadlineMetric::TimeTaken | HeadlineMetric::ValueLost)
    }

    /// Whether it counts frames rather than minerals and gas.
    pub fn is_time(self) -> bool {
        matches!(
            self,
            HeadlineMetric::TimeTaken | HeadlineMetric::TimeSurvived
        )
    }
}

/// A level a headline number places an attempt on: the ladder's tiers, lowest first.
#[derive(Copy, Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LevelTier {
    Bronze,
    Silver,
    Gold,
    Platinum,
    Diamond,
    Champion,
}

impl LevelTier {
    pub const ALL: [LevelTier; 6] = [
        LevelTier::Bronze,
        LevelTier::Silver,
        LevelTier::Gold,
        LevelTier::Platinum,
        LevelTier::Diamond,
        LevelTier::Champion,
    ];

    /// Its place among the tiers, Bronze 0.
    pub fn index(self) -> usize {
        self as usize
    }
}

/// The headline value an attempt needs for each level above Bronze, which any pass reaches: in
/// frames for the metrics of time, in minerals and gas for the others.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LevelBars {
    pub silver: u32,
    pub gold: u32,
    pub platinum: u32,
    pub diamond: u32,
    pub champion: u32,
}

impl LevelBars {
    /// The bars from Silver up.
    pub fn values(&self) -> [u32; 5] {
        [
            self.silver,
            self.gold,
            self.platinum,
            self.diamond,
            self.champion,
        ]
    }

    /// The bars `values` gives, from Silver up.
    pub fn from_values([silver, gold, platinum, diamond, champion]: [u32; 5]) -> LevelBars {
        LevelBars {
            silver,
            gold,
            platinum,
            diamond,
            champion,
        }
    }
}

/// Who set a scenario's bars.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LevelsSetBy {
    Author,
}

/// A scenario's headline number and the bars that place a passing attempt's on a level.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenarioLevels {
    pub headline: HeadlineMetric,
    pub bars: LevelBars,
    pub set_by: LevelsSetBy,
    /// The headline value of the author's run the bars were spaced from, if they were.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run: Option<u32>,
}

/// The level a passed attempt reached, at a scenario with levels.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttemptLevel {
    /// Its headline value.
    pub value: u32,
    pub tier: LevelTier,
    /// The MMR its headline value places at.
    pub mmr: u32,
}

/// The best level reached at a scenario, as the app keeps it beside the attempts.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenarioBest {
    pub headline: HeadlineMetric,
    pub value: u32,
    pub tier: LevelTier,
    pub mmr: u32,
    /// Whether it was reached at an earlier version of what the scenario asks: its position,
    /// opponents, goals or levels changed since.
    pub earlier: bool,
}

/// A goal that fails an attempt as soon as it trips.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum FailGoal {
    /// Lose more than `count` of the local player's units (0: lose none): of type `unit_type` if
    /// given, of the units `units` names if any.
    LoseMoreThan {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        unit_type: Option<u16>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        units: Vec<u32>,
        count: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
    /// A unit of another player enters the area at index `area`, before attempt frame `by_frame`
    /// if given.
    EnemyEnters {
        area: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        by_frame: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
    /// The attempt reaches attempt frame `frame` before it has passed.
    TimeRunsOut {
        frame: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
}

/// A recorded run of a scenario: the commands of the local player's side, each at the frame it ran
/// on, counted from the run's start.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenarioRun {
    /// The seed the synced RNG started the run from.
    pub seed: u32,
    /// How many frames the run lasted.
    pub frames: u32,
    /// In the order they ran, so by frame.
    pub commands: Vec<ScenarioCommand>,
    /// The state hash of the position the run started from, as 16 hex digits: a start that hashes
    /// otherwise isn't the position the run was recorded from, which it may not play back on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_hash: Option<String>,
    /// Where the person's view was over the run (see [`CameraKey`]).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub camera: Vec<CameraKey>,
    /// What the players controlled by recorded orders were recorded doing as the run was recorded,
    /// as 16 hex digits: other orders, or another end to them, may not give the run's game. None
    /// when no player was.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opponents_hash: Option<String>,
}

/// Where the person's view was centered from `frame` of a run on, until the next key: a key at each
/// frame the view moved, by frame.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CameraKey {
    /// Counted from the run's start, as its commands' frames are.
    pub frame: u32,
    /// The center of the view, in map pixels.
    pub x: i32,
    pub y: i32,
}

/// A game command as a turn carries it, run as a player at a frame of a run.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenarioCommand {
    /// The frame it ran on, counted from the run's start; it ran before that frame was simulated.
    pub frame: u32,
    /// The player it ran as, as an index into [`Scenario::players`].
    pub player: u8,
    /// The command's bytes, in base64.
    pub bytes: String,
}

/// A point of the reference run the coaching marks: shown as a hint from `frame` for `window`
/// frames while trying, and stopping the reference run while it is watched.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenarioMoment {
    /// The frame of the run it comes up on.
    pub frame: u32,
    /// How many frames its hint stays up.
    pub window: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub caption: Option<String>,
    pub marks: Vec<MomentMark>,
}

/// What a moment draws on the map.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum MomentMark {
    /// An arrow to `to`, from `from` or else from the local player's units.
    Move {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from: Option<Point>,
        to: Point,
    },
    /// Rings around the units `units` names.
    Ring { units: Vec<u32> },
    /// A path through `points`.
    Path { points: Vec<Point> },
    /// A key to press, shown by the cursor.
    Key { text: String },
}

/// One attempt at a scenario as the app keeps it, the last few of each, to play the last back and
/// to fade the coaching over attempts.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenarioAttempt {
    /// The seed the synced RNG started the attempt from.
    pub seed: u32,
    /// How many frames the attempt lasted.
    pub frames: u32,
    pub outcome: AttemptOutcome,
    /// The commands of the local player's side, as in [`ScenarioRun::commands`].
    pub commands: Vec<ScenarioCommand>,
    /// How each of the scenario's moments went, by its index.
    pub moments: Vec<MomentResult>,
    /// What happened to the goals, in the order it happened.
    pub events: Vec<AttemptEvent>,
    /// Where the person's view was over the attempt (see [`CameraKey`]).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub camera: Vec<CameraKey>,
    /// The level it reached, if it passed at a scenario with levels.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub level: Option<AttemptLevel>,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AttemptOutcome {
    /// Every pass goal was met.
    Passed,
    /// A fail goal tripped, a pass goal couldn't be met any more, or no unit was left.
    Failed,
    /// Left before either.
    Stopped,
}

/// How an attempt did at a moment of the coaching.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MomentResult {
    /// The player did what its marks ask within its window.
    Done,
    /// Its window closed without the player doing what its marks ask.
    Missed,
    /// It asks nothing that can be told done (a caption, a path or a key), or the attempt ended
    /// before its window closed.
    Shown,
}

/// Something that happened to an attempt's goals, at a frame of the attempt.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum AttemptEvent {
    /// The pass goal at index `goal` was met.
    Met { frame: u32, goal: u32 },
    /// The pass goal at index `goal` can't be met any more.
    Missed { frame: u32, goal: u32 },
    /// The fail goal at index `goal` tripped.
    Tripped { frame: u32, goal: u32 },
    /// A unit of another player that a goal counts was killed: its type as the attempt started.
    Kill { frame: u32, unit_type: u16 },
    /// A unit of the local player's that a goal counts was lost.
    Loss { frame: u32, unit_type: u16 },
}

/// Who gives the orders of a computer player.
#[derive(Copy, Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ControlledBy {
    /// Nobody: its units keep the orders they were saved with and react as the game has them.
    #[default]
    HoldStill,
    /// The replay the scenario was taken from: its units are given the commands the player gave
    /// there next (see [`ReplaySource`]).
    Replay,
    /// The player's [`ScenarioPlayer::recording`]: its units are given the orders the author gave
    /// them in the builder, at the same frames of every attempt.
    Recorded,
    /// The player's [`ScenarioPlayer::rules`]: groups of its units given timed orders, reacting
    /// to what happens to them as the rules say.
    Rules,
}

/// The simple rules a computer player's units follow, by group. Its units in no group keep still,
/// as a player holding still does.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rules {
    pub groups: Vec<RuleGroup>,
}

/// A group of a computer player's units and the rules they follow.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleGroup {
    pub name: String,
    /// Its units, by [`ScenarioUnit::index`].
    pub units: Vec<u32>,
    /// The orders its units are given, each at a frame counted from the start of a run, by frame.
    pub orders: Vec<TimedOrder>,
    /// Whether a unit of the group hit by an enemy it can attack attacks back, the whole group
    /// with it, and then goes back to its order.
    pub fight_back: bool,
    /// Where a unit of the group goes, and stays, once it is low on health.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retreat: Option<Retreat>,
    /// How near enemies come before the group's units attack them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chase: Option<Chase>,
    /// Every how many frames the group's orders start over, their frames counted from the start of
    /// each time round.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repeat_every: Option<u32>,
}

/// An order a [`RuleGroup`] is given at `frame`. [`ScenarioOrder::None`] is a Stop.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimedOrder {
    pub frame: u32,
    pub order: ScenarioOrder,
}

/// A unit below `below` percent of its hit points and shields moves to (`x`, `y`) and stays there.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Retreat {
    pub below: u8,
    pub x: i32,
    pub y: i32,
}

/// Units attack the enemies that come within `range` tiles, and give up on them beyond twice that.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Chase {
    pub range: u8,
}

/// The orders the author gave a computer player's units in the builder, kept the way a replay's
/// are (see [`ReplaySource`]): a command names units by the tags they had as it was recorded, so
/// each tag it names comes with what the unit was then, for the unit standing in for it in an
/// attempt to be found.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SideRecording {
    /// How many frames it lasts, counted from the start of a run.
    pub frames: u32,
    /// The tag each of the scenario's units had as it started, by its index; 0 for none.
    pub unit_tags: Vec<u32>,
    /// What the player had selected and in their control groups as it started.
    #[serde(flatten)]
    pub state: ReplayPlayerState,
    /// By frame.
    pub commands: Vec<RecordedCommand>,
    /// What the player's units do once it has played to its end.
    pub then: RecordingEnd,
}

/// A command of a [`SideRecording`], given as its player.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordedCommand {
    /// The frame it ran on, counted from the start of a run.
    pub frame: u32,
    /// The command's bytes, in base64.
    pub bytes: String,
    /// Each unit the command names, as it was when the command ran.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub units: Vec<ReplayUnit>,
}

/// What a recorded player's idle units do once their recording has ended.
#[derive(Copy, Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum RecordingEnd {
    /// Keep their last orders and the game's own reactions.
    #[default]
    Stay,
    /// Attack-move to the area at index `area` of [`Scenario::areas`].
    AttackMoveTo { area: u32 },
    /// Attack-move to the nearest enemy unit they see, or to the nearest one anywhere.
    Hunt,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenarioMap {
    /// The map file's hash, as the app knows it.
    pub hash: String,
    pub name: String,
    /// The map's size in tiles.
    pub width: u16,
    pub height: u16,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PlayerKind {
    You,
    Computer,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Race {
    #[serde(rename = "z")]
    Zerg,
    #[serde(rename = "t")]
    Terran,
    #[serde(rename = "p")]
    Protoss,
}

impl Race {
    /// The race as the game numbers it, `None` for a number that is none of the three.
    pub fn from_bw(race: u8) -> Option<Race> {
        match race {
            crate::bw::RACE_ZERG => Some(Race::Zerg),
            crate::bw::RACE_TERRAN => Some(Race::Terran),
            crate::bw::RACE_PROTOSS => Some(Race::Protoss),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenarioPlayer {
    pub kind: PlayerKind,
    pub race: Race,
    /// For a computer: whether its AI was off in the game saved. The app starts a scenario's game
    /// with every computer's AI off, since a computer's AI only starts from the starting units the
    /// game makes it, and a scenario's game makes none.
    pub ai_off: bool,
    /// The team the sandbox setup put them on, 0 in a game type without teams.
    pub team: u8,
    pub minerals: u32,
    pub gas: u32,
    /// Every upgrade they have at least one level of.
    pub upgrades: Vec<ScenarioUpgrade>,
    /// The ids of every tech they have.
    pub tech: Vec<u8>,
    /// For a computer: who gives its units their orders.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub controlled_by: Option<ControlledBy>,
    /// For a computer [`ControlledBy::Recorded`]: the orders the author gave its units.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recording: Option<SideRecording>,
    /// For a computer [`ControlledBy::Rules`]: the rules its units follow.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rules: Option<Rules>,
    /// For a computer [`ControlledBy::Replay`]: what its idle units do once the replay's commands
    /// have run out, or once the game has drifted too far from the replay's for them to make
    /// sense. `None` has them hunt.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replay_end: Option<RecordingEnd>,
    /// The tiles the player has explored, as runs along the map's rows, for a scenario taken from
    /// a replay. Left out, the player starts with the map unexplored, as every game does.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub explored: Vec<CreepRun>,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScenarioUpgrade {
    pub id: u8,
    pub level: u8,
}

/// `length` tiles of creep along the row of tiles `y`, the first at column `x`: written as
/// `[y, x, length]`.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CreepRun(pub u16, pub u16, pub u16);

impl CreepRun {
    pub fn y(self) -> u16 {
        self.0
    }

    pub fn x(self) -> u16 {
        self.1
    }

    pub fn length(self) -> u16 {
        self.2
    }
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Point {
    pub x: i32,
    pub y: i32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenarioUnit {
    /// The unit's own index in the scenario, which an attack order names it by.
    pub index: u32,
    /// Its units.dat id.
    pub unit_type: u16,
    /// Its owner, as an index into [`Scenario::players`].
    pub owner: u8,
    /// Where it stands, in map pixels.
    pub x: i32,
    pub y: i32,
    /// Its hit points, shields and energy in the points the game shows, which the game keeps in
    /// 256ths: every value it can hold is exact here.
    pub hit_points: f64,
    pub shields: f64,
    pub energy: f64,
    pub order: ScenarioOrder,
    /// The state it is in beyond what an order gives it. A unit with none is written without it.
    #[serde(flatten)]
    pub state: UnitState,
}

/// What a unit is in the middle of that no order of the player's brings back by itself, as a player
/// would say it. Each is left out of the file where the unit isn't in it.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnitState {
    /// Burrowed where it stands.
    #[serde(default, skip_serializing_if = "is_false")]
    pub burrowed: bool,
    /// Loaded in the transport or Bunker whose [`ScenarioUnit::index`] this is, where it is
    /// saved standing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub loaded_in: Option<u32>,
    /// A Terran addon attached to the building whose [`ScenarioUnit::index`] this is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attached_to: Option<u32>,
    /// The Interceptors a Carrier has or the Scarabs a Reaver holds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hangar: Option<u8>,
    /// The Spider Mines a Vulture has left to lay.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spider_mines: Option<u8>,
    /// A Nuclear Silo holding a Nuclear Missile ready to launch.
    #[serde(default, skip_serializing_if = "is_false")]
    pub has_nuke: bool,
    /// A worker carrying minerals or gas back.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub carrying: Option<Carried>,
    /// A Terran building lifted off, flying where it is saved standing.
    #[serde(default, skip_serializing_if = "is_false")]
    pub lifted: bool,
    /// The Larvae a Hatchery, Lair or Hive has, from 1 to 3.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub larvae: Option<u8>,
    /// Not finished yet: the game frames left until it is. A building under construction, an
    /// addon being built, an egg, a cocoon or a Lurker egg, or a building morphing to `into`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frames_left: Option<u16>,
    /// The unit type an egg, a cocoon or a Lurker egg hatches into, or a Zerg building morphs to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub into: Option<u16>,
    /// For a Terran building under construction, the scenario's index of the SCV building it. A
    /// Terran building under construction without one stands with its construction halted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub builder: Option<u32>,
    /// The units a building is training, the first being trained.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub training: Option<Training>,
    /// The tech or upgrade a building is researching.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub research: Option<Research>,
    /// Stimmed: the game's stim timer, which runs out with the stim.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stim: Option<u8>,
    /// A Ghost or a Wraith cloaked by its own energy.
    #[serde(default, skip_serializing_if = "is_false")]
    pub cloaked: bool,
    /// The scenario's players who parasited it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub parasited_by: Vec<u8>,
    /// The scenario's players who blinded it with Optical Flare.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub blinded_by: Vec<u8>,
    /// The units it has killed, as its rank counts them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kills: Option<u8>,
    /// Where a building sends the units it makes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rally: Option<Rally>,
}

/// A building's rally point: a place, or the scenario's unit `unit` standing at it.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rally {
    pub x: i32,
    pub y: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Training {
    /// The unit types queued, from 1 to 5.
    pub queue: Vec<u16>,
    /// The frames left until the first is trained.
    pub frames_left: u16,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Research {
    pub kind: ResearchKind,
    /// The tech's or upgrade's id.
    pub id: u8,
    pub frames_left: u16,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ResearchKind {
    Tech,
    Upgrade,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Carried {
    Minerals,
    Gas,
}

fn is_false(value: &bool) -> bool {
    !*value
}

/// What a unit was doing, as a player would have ordered it, rather than the steps of the order it
/// was carrying out (see `bw_scr::sandbox::scenario::intent`).
#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ScenarioOrder {
    None,
    Move {
        x: i32,
        y: i32,
    },
    AttackMove {
        x: i32,
        y: i32,
    },
    /// Patrolling between `(x, y)`, where it is headed, and `(return_x, return_y)`.
    Patrol {
        x: i32,
        y: i32,
        return_x: i32,
        return_y: i32,
    },
    Hold,
    /// Attacking the unit whose [`ScenarioUnit::index`] is `target`.
    AttackUnit {
        target: u32,
    },
    /// A worker gathering from the mineral field or gas building standing at `(x, y)`.
    Gather {
        x: i32,
        y: i32,
    },
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScenarioResource {
    pub x: i32,
    pub y: i32,
    pub amount: u16,
}

/// The points the game shows for a value it keeps in 256ths.
pub fn points(raw: i32) -> f64 {
    f64::from(raw) / 256.0
}

/// The value the game keeps, in 256ths, for `points`.
pub fn raw_points(points: f64) -> i32 {
    let raw = (points * 256.0).round();
    if raw.is_finite() {
        raw.clamp(0.0, f64::from(i32::MAX)) as i32
    } else {
        0
    }
}

#[cfg(test)]
mod test {
    use super::*;

    const SAMPLE: &str = include_str!("../../common/sandbox/scenario-sample.json");

    /// `value` with every number made a float, which is how both sides read them: the sample
    /// writes a whole number of hit points as `40`, this side as `40.0`.
    fn numbers_as_floats(value: serde_json::Value) -> serde_json::Value {
        use serde_json::Value;
        match value {
            Value::Number(number) => {
                serde_json::json!(number.as_f64().expect("Every number fits a float"))
            }
            Value::Array(values) => {
                Value::Array(values.into_iter().map(numbers_as_floats).collect())
            }
            Value::Object(fields) => Value::Object(
                fields
                    .into_iter()
                    .map(|(key, value)| (key, numbers_as_floats(value)))
                    .collect(),
            ),
            other => other,
        }
    }

    #[test]
    fn the_shared_sample_reads_back_exactly_as_it_is_written() {
        let scenario: Scenario = serde_json::from_str(SAMPLE).expect("The sample reads");
        let written = serde_json::to_value(&scenario).expect("The sample writes");
        let sample: serde_json::Value = serde_json::from_str(SAMPLE).unwrap();
        assert_eq!(numbers_as_floats(written), numbers_as_floats(sample));
        assert_eq!(scenario.format_version, FORMAT_VERSION);
    }

    const REPLAY_SAMPLE: &str = include_str!("../../common/sandbox/scenario-replay-sample.json");

    #[test]
    fn the_replay_sample_reads_back_exactly_as_it_is_written() {
        let scenario: Scenario = serde_json::from_str(REPLAY_SAMPLE).expect("The sample reads");
        let written = serde_json::to_value(&scenario).expect("The sample writes");
        let sample: serde_json::Value = serde_json::from_str(REPLAY_SAMPLE).unwrap();
        assert_eq!(numbers_as_floats(written), numbers_as_floats(sample));
        assert!(scenario.from_replay.is_some());
        assert_eq!(
            scenario.players[1].controlled_by,
            Some(ControlledBy::Replay)
        );
        assert!(!scenario.players[0].explored.is_empty());
    }

    const MUTA_SAMPLE: &str = include_str!("../../common/sandbox/scenario-muta-sample.json");

    /// The scenarios the sandbox round-trip check opens in the game, which between them hold every
    /// state a unit can be saved in.
    const ROUND_TRIP_FIXTURES: [(&str, &str); 4] = [
        (
            "terran",
            include_str!("../../common/sandbox/round-trip-fixtures/terran.json"),
        ),
        (
            "zerg",
            include_str!("../../common/sandbox/round-trip-fixtures/zerg.json"),
        ),
        (
            "protoss",
            include_str!("../../common/sandbox/round-trip-fixtures/protoss.json"),
        ),
        (
            "drift",
            include_str!("../../common/sandbox/round-trip-fixtures/drift.json"),
        ),
    ];

    #[test]
    fn the_round_trip_fixtures_read_back_exactly_as_they_are_written() {
        for (name, text) in ROUND_TRIP_FIXTURES {
            let scenario: Scenario =
                serde_json::from_str(text).unwrap_or_else(|e| panic!("{name} reads: {e}"));
            let written = serde_json::to_value(&scenario).expect("The fixture writes");
            let fixture: serde_json::Value = serde_json::from_str(text).unwrap();
            assert_eq!(
                numbers_as_floats(written),
                numbers_as_floats(fixture),
                "{name}"
            );
        }
    }

    #[test]
    fn the_muta_sample_reads_back_exactly_as_it_is_written() {
        let scenario: Scenario = serde_json::from_str(MUTA_SAMPLE).expect("The sample reads");
        let written = serde_json::to_value(&scenario).expect("The sample writes");
        let sample: serde_json::Value = serde_json::from_str(MUTA_SAMPLE).unwrap();
        assert_eq!(numbers_as_floats(written), numbers_as_floats(sample));
        assert!(!scenario.goals.is_empty());
    }

    #[test]
    fn the_playable_samples_put_their_authors_run_at_diamond() {
        for sample in [MUTA_SAMPLE, RECORDED_SAMPLE, RULES_SAMPLE] {
            let scenario: Scenario = serde_json::from_str(sample).expect("The sample reads");
            let levels = scenario.levels.expect("The sample's levels");
            assert!(crate::sandbox_levels::bars_ordered(
                levels.headline,
                &levels.bars
            ));
            let run = levels.run.expect("The author's run");
            let level = crate::sandbox_levels::level_of(levels.headline, &levels.bars, run);
            assert_eq!(level.tier, LevelTier::Diamond, "{}", scenario.name);
        }
    }

    const RECORDED_SAMPLE: &str =
        include_str!("../../common/sandbox/scenario-recorded-sample.json");

    #[test]
    fn the_recorded_sample_reads_back_exactly_as_it_is_written() {
        let scenario: Scenario = serde_json::from_str(RECORDED_SAMPLE).expect("The sample reads");
        let written = serde_json::to_value(&scenario).expect("The sample writes");
        let sample: serde_json::Value = serde_json::from_str(RECORDED_SAMPLE).unwrap();
        assert_eq!(numbers_as_floats(written), numbers_as_floats(sample));
        let zerg = &scenario.players[1];
        assert_eq!(zerg.controlled_by, Some(ControlledBy::Recorded));
        let recording = zerg.recording.as_ref().expect("The Zerg side's recording");
        assert_eq!(recording.unit_tags.len(), scenario.units.len());
        assert_eq!(recording.then, RecordingEnd::Hunt);
        let reference = scenario.reference.as_ref().expect("The reference run");
        assert!(reference.opponents_hash.is_some());
        // The reference run holds the Zerg side's commands as they were played back in it.
        let zerg_commands: Vec<&String> = reference
            .commands
            .iter()
            .filter(|x| x.player == 1)
            .map(|x| &x.bytes)
            .collect();
        let recorded: Vec<&String> = recording.commands.iter().map(|x| &x.bytes).collect();
        assert_eq!(zerg_commands, recorded);
    }

    const RULES_SAMPLE: &str = include_str!("../../common/sandbox/scenario-rules-sample.json");

    #[test]
    fn the_rules_sample_reads_back_exactly_as_it_is_written() {
        let scenario: Scenario = serde_json::from_str(RULES_SAMPLE).expect("The sample reads");
        let written = serde_json::to_value(&scenario).expect("The sample writes");
        let sample: serde_json::Value = serde_json::from_str(RULES_SAMPLE).unwrap();
        assert_eq!(numbers_as_floats(written), numbers_as_floats(sample));
        let zerg = &scenario.players[1];
        assert_eq!(zerg.controlled_by, Some(ControlledBy::Rules));
        assert!(zerg.recording.is_none());
        let rules = zerg.rules.as_ref().expect("The Zerg side's rules");
        let raiders = &rules.groups[0];
        assert_eq!(raiders.retreat.as_ref().map(|x| x.below), Some(40));
        assert!(raiders.repeat_every.is_some());
        let hydras = &rules.groups[1];
        assert_eq!(hydras.chase.as_ref().map(|x| x.range), Some(6));
        for group in &rules.groups {
            for &unit in &group.units {
                assert_eq!(scenario.units[unit as usize].owner, 1);
            }
        }
        let reference = scenario.reference.as_ref().expect("The reference run");
        assert!(reference.opponents_hash.is_some());
        assert!(reference.commands.iter().any(|x| x.player == 1));
    }

    #[test]
    fn the_shared_sample_holds_every_kind_of_goal_and_mark() {
        let scenario: Scenario = serde_json::from_str(SAMPLE).unwrap();
        let pass = |f: fn(&PassGoal) -> bool| scenario.goals.pass.iter().any(f);
        assert!(pass(
            |x| matches!(x, PassGoal::Kill { units, .. } if units.is_empty())
        ));
        assert!(pass(
            |x| matches!(x, PassGoal::Kill { units, .. } if !units.is_empty())
        ));
        assert!(pass(|x| matches!(
            x,
            PassGoal::Have {
                unit_type: Some(_),
                ..
            }
        )));
        assert!(pass(|x| matches!(x, PassGoal::Have { tech: Some(_), .. })));
        assert!(pass(|x| matches!(
            x,
            PassGoal::Have {
                upgrade: Some(_),
                ..
            }
        )));
        assert!(pass(|x| matches!(x, PassGoal::Reach { .. })));
        assert!(pass(|x| matches!(x, PassGoal::Spot { .. })));
        assert!(pass(|x| matches!(x, PassGoal::Gather { .. })));
        assert!(pass(|x| matches!(x, PassGoal::Survive { .. })));
        let fail = |f: fn(&FailGoal) -> bool| scenario.goals.fail.iter().any(f);
        assert!(fail(|x| matches!(x, FailGoal::LoseMoreThan { .. })));
        assert!(fail(|x| matches!(x, FailGoal::EnemyEnters { .. })));
        assert!(fail(|x| matches!(x, FailGoal::TimeRunsOut { .. })));
        let mark = |f: fn(&MomentMark) -> bool| {
            scenario
                .moments
                .iter()
                .any(|moment| moment.marks.iter().any(f))
        };
        assert!(mark(|x| matches!(
            x,
            MomentMark::Move { from: Some(_), .. }
        )));
        assert!(mark(|x| matches!(x, MomentMark::Ring { .. })));
        assert!(mark(|x| matches!(x, MomentMark::Path { .. })));
        assert!(mark(|x| matches!(x, MomentMark::Key { .. })));
        let reference = scenario.reference.expect("The sample has a reference run");
        assert!(!reference.commands.is_empty());
        assert!(
            scenario
                .areas
                .iter()
                .all(|x| x.left <= x.right && x.top <= x.bottom)
        );
        assert_eq!(
            scenario.players[1].controlled_by,
            Some(ControlledBy::HoldStill)
        );
        assert_eq!(scenario.players[0].controlled_by, None);
    }

    #[test]
    fn a_scenario_without_goals_writes_none() {
        let scenario: Scenario = serde_json::from_str(SAMPLE).unwrap();
        let mut without = scenario.clone();
        without.goals = ScenarioGoals::default();
        without.areas.clear();
        without.moments.clear();
        without.reference = None;
        let written = serde_json::to_value(&without).unwrap();
        for key in ["goals", "areas", "moments", "reference"] {
            assert!(written.get(key).is_none(), "{key}");
        }
        assert_eq!(written["vision"], "fog");
        assert_eq!(written["varyLuck"], true);
        let mut one_side = scenario;
        one_side.goals.fail.clear();
        let written = serde_json::to_value(&one_side).unwrap();
        assert_eq!(written["goals"]["fail"], serde_json::json!([]));
    }

    #[test]
    fn an_attempt_is_written_with_its_events_tagged() {
        let attempt = ScenarioAttempt {
            seed: 7,
            frames: 300,
            outcome: AttemptOutcome::Passed,
            commands: vec![ScenarioCommand {
                frame: 0,
                player: 0,
                bytes: "GgA=".into(),
            }],
            moments: vec![MomentResult::Done, MomentResult::Shown],
            events: vec![
                AttemptEvent::Kill {
                    frame: 10,
                    unit_type: 0,
                },
                AttemptEvent::Met { frame: 12, goal: 0 },
            ],
            camera: vec![
                CameraKey {
                    frame: 0,
                    x: 320,
                    y: 240,
                },
                CameraKey {
                    frame: 9,
                    x: 352,
                    y: 240,
                },
            ],
            level: Some(AttemptLevel {
                value: 312,
                tier: LevelTier::Platinum,
                mmr: 1700,
            }),
        };
        let written = serde_json::to_value(&attempt).unwrap();
        assert_eq!(
            written["level"],
            serde_json::json!({ "value": 312, "tier": "platinum", "mmr": 1700 })
        );
        assert_eq!(
            written["camera"][1],
            serde_json::json!({ "frame": 9, "x": 352, "y": 240 })
        );
        assert_eq!(
            written["events"],
            serde_json::json!([
                { "kind": "kill", "frame": 10, "unitType": 0 },
                { "kind": "met", "frame": 12, "goal": 0 },
            ])
        );
        assert_eq!(written["outcome"], "passed");
        let read: ScenarioAttempt = serde_json::from_value(written).unwrap();
        assert_eq!(read, attempt);
    }

    #[test]
    fn a_unit_writes_only_the_states_it_is_in() {
        let scenario: Scenario = serde_json::from_str(SAMPLE).unwrap();
        let mut unit = scenario.units[0].clone();
        let plain = serde_json::to_value(&unit).unwrap();
        assert_eq!(
            plain.as_object().unwrap().keys().collect::<Vec<_>>(),
            [
                "energy",
                "hitPoints",
                "index",
                "order",
                "owner",
                "shields",
                "unitType",
                "x",
                "y"
            ],
        );
        unit.state = UnitState {
            burrowed: true,
            loaded_in: Some(3),
            attached_to: Some(4),
            hangar: Some(8),
            spider_mines: Some(0),
            has_nuke: true,
            carrying: Some(Carried::Gas),
            lifted: true,
            larvae: Some(2),
            frames_left: Some(120),
            into: Some(132),
            builder: Some(5),
            training: Some(Training {
                queue: vec![0, 32],
                frames_left: 300,
            }),
            research: Some(Research {
                kind: ResearchKind::Upgrade,
                id: 9,
                frames_left: 4000,
            }),
            stim: Some(30),
            cloaked: true,
            parasited_by: vec![1],
            blinded_by: vec![0, 1],
            kills: Some(3),
            rally: Some(Rally {
                x: 100,
                y: 200,
                unit: Some(2),
            }),
        };
        let written = serde_json::to_value(&unit).unwrap();
        assert_eq!(written["loadedIn"], 3);
        assert_eq!(written["spiderMines"], 0);
        assert_eq!(written["carrying"], "gas");
        assert_eq!(written["hasNuke"], true);
        assert_eq!(written["larvae"], 2);
        assert_eq!(written["framesLeft"], 120);
        assert_eq!(written["training"]["framesLeft"], 300);
        assert_eq!(written["research"]["kind"], "upgrade");
        assert_eq!(written["parasitedBy"], serde_json::json!([1]));
        assert_eq!(written["rally"]["unit"], 2);
        let read: ScenarioUnit = serde_json::from_value(written).unwrap();
        assert_eq!(read, unit);
    }

    #[test]
    fn creep_is_written_as_rows_of_runs() {
        let scenario: Scenario = serde_json::from_str(SAMPLE).unwrap();
        assert!(!scenario.creep.is_empty());
        let run = CreepRun(12, 19, 8);
        assert_eq!(
            serde_json::to_value(run).unwrap(),
            serde_json::json!([12, 19, 8])
        );
        assert_eq!((run.y(), run.x(), run.length()), (12, 19, 8));
        let mut without = scenario.clone();
        without.creep.clear();
        assert!(
            serde_json::to_value(&without)
                .unwrap()
                .get("creep")
                .is_none()
        );
    }

    #[test]
    fn the_sample_holds_every_kind_of_order() {
        let scenario: Scenario = serde_json::from_str(SAMPLE).unwrap();
        let has = |f: fn(&ScenarioOrder) -> bool| scenario.units.iter().any(|x| f(&x.order));
        assert!(has(|x| matches!(x, ScenarioOrder::None)));
        assert!(has(|x| matches!(x, ScenarioOrder::Move { .. })));
        assert!(has(|x| matches!(x, ScenarioOrder::AttackMove { .. })));
        assert!(has(|x| matches!(x, ScenarioOrder::Patrol { .. })));
        assert!(has(|x| matches!(x, ScenarioOrder::Hold)));
        assert!(has(|x| matches!(x, ScenarioOrder::AttackUnit { .. })));
        assert!(has(|x| matches!(x, ScenarioOrder::Gather { .. })));
    }

    #[test]
    fn an_order_is_written_with_its_kind_beside_its_fields() {
        let order = ScenarioOrder::Patrol {
            x: 1,
            y: 2,
            return_x: 3,
            return_y: 4,
        };
        assert_eq!(
            serde_json::to_value(order).unwrap(),
            serde_json::json!({ "kind": "patrol", "x": 1, "y": 2, "returnX": 3, "returnY": 4 }),
        );
        assert_eq!(
            serde_json::to_value(ScenarioOrder::AttackUnit { target: 7 }).unwrap(),
            serde_json::json!({ "kind": "attackUnit", "target": 7 }),
        );
    }

    #[test]
    fn points_keep_every_256th() {
        for raw in [0, 1, 255, 256, 10240, 0x7fff_ff00] {
            assert_eq!(raw_points(points(raw)), raw);
        }
        assert_eq!(raw_points(-3.0), 0);
        assert_eq!(raw_points(f64::NAN), 0);
    }
}
