//! What the host tells the controls of a scenario being played: the mode it is in, its goals, the
//! moments of its coaching, how the attempts went and how the run shown ended.
//!
//! These are plain data, as the host reads them off the game; the controls only draw them. Every
//! position is in the overlay's points on the screen the controls are drawn on, and every count of
//! time in whole seconds of game time (unless a name says frames).

use egui::{Pos2, Rect};

use super::levels::{LevelsView, ReachedView};
use crate::observer::RaceView;

/// What a goal counts.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum GoalKind {
    /// Units of another player killed.
    Kill,
    /// Finished units, a tech or the levels of an upgrade had.
    Have,
    /// The player's units inside an area at once.
    Reach,
    /// A unit of another player seen.
    Spot,
    /// Minerals or gas gathered.
    Gather,
    /// Lasting until a time.
    Survive,
    /// The player's own units lost: a fail goal that trips on losing more than a count.
    LoseMoreThan,
    /// A unit of another player entering an area: a fail goal.
    EnemyEnters,
    /// Reaching a time before passing: a fail goal.
    TimeRunsOut,
}

impl GoalKind {
    /// Whether a goal of this kind counts seconds of game time.
    pub fn is_time(self) -> bool {
        matches!(self, GoalKind::Survive | GoalKind::TimeRunsOut)
    }
}

/// How a goal stands.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum GoalState {
    Pending,
    /// A pass goal met.
    Met,
    /// A pass goal that can't be met any more, or a fail goal that tripped.
    Failed,
}

/// One goal of the scenario played and how far it has got.
#[derive(Clone, PartialEq, Debug)]
pub struct GoalView {
    /// Whether it is a pass goal rather than a fail goal.
    pub pass: bool,
    pub kind: GoalKind,
    /// What the scenario calls what it counts, if it names it.
    pub label: Option<String>,
    /// How much has been counted: units, levels or resources, or seconds for the goals of time.
    pub value: u32,
    /// What it is counted against, in the same terms.
    pub target: u32,
    pub state: GoalState,
}

/// What the person is doing with the scenario.
#[derive(Copy, Clone, PartialEq, Eq, Debug, Default)]
pub enum ScenarioMode {
    /// At the start of the scenario, the world held still before anything is played.
    #[default]
    Opening,
    /// The reference run is played back.
    Watch,
    /// An attempt is being made.
    Try,
    /// An attempt or the reference run is played back after it ended.
    Review,
}

/// Which run the world shows.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum RunShown {
    /// The run the scenario's author recorded.
    Reference,
    /// An attempt of the person's.
    Attempt,
}

/// What the person asks of the scenario being played.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum SessionCommand {
    /// Watch the reference run from the start.
    Watch,
    /// Try the scenario from the start, a new attempt.
    Try,
    /// Go on from the moment watching stopped at.
    Continue,
    /// Rewind the attempt being tried by five seconds at least.
    Rewind,
    /// End the attempt being tried and review it.
    Stop,
    /// Review the run shown from this frame of it.
    Seek(u32),
    /// Turn from the attempt reviewed to the reference run, or back, at the same frame.
    Flip,
    /// Try on from the frame of the run shown, as a new attempt.
    TryFromHere,
    /// Show the moments' hints this way, the attempt being made included.
    SetHints(HintsSetting),
    /// Have the view follow the run watched or reviewed (`true`), or stay where the person puts it.
    Follow(bool),
    /// Leave a scenario played from the builder, back to Edit.
    Leave,
    /// Look over the reference run in the builder, from the edited position: watched without
    /// stopping at its moments, which the builder edits meanwhile.
    Preview,
    /// In a scenario taken from a replay: have its other sides play what their players did in the
    /// game (`true`), or hold still, from the next attempt on.
    SetOpponent(bool),
    /// In a scenario taken from a replay: play it as the next of its players instead.
    SwapSides,
    /// Save a scenario never saved, as it was opened.
    Save,
}

/// How hints are shown while trying.
#[derive(Copy, Clone, PartialEq, Eq, Debug, Default)]
pub enum HintsSetting {
    /// Every moment's.
    Always,
    /// Every moment's on the first attempts, then fewer as the attempts go well, none once one has
    /// passed.
    #[default]
    Fading,
    Off,
}

/// How the run did at a moment of the coaching.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum MomentOutcome {
    /// What the moment asked was done within its window.
    Done,
    /// Its window closed without it.
    Missed,
    /// It asks nothing that can be told done, or the run ended before its window closed.
    Shown,
}

/// What a moment draws on the map.
#[derive(Clone, PartialEq, Debug)]
pub enum MarkView {
    /// A move to `to`, from `from` or else from the middle of the person's units; `radius` is the
    /// size of the circle drawn at its end.
    Move {
        from: Option<Pos2>,
        to: Pos2,
        radius: f32,
    },
    /// Rings around units: where each stands and how far its body reaches.
    Ring { units: Vec<(Pos2, f32)> },
    /// A path through points.
    Path { points: Vec<Pos2> },
    /// A key to press.
    Key { text: String },
}

/// One moment of the coaching.
#[derive(Clone, PartialEq, Debug)]
pub struct MomentView {
    /// The frame of the run it comes up on.
    pub frame: u32,
    /// How many frames its hint stays up.
    pub window: u32,
    pub caption: Option<String>,
    pub marks: Vec<MarkView>,
    /// Whether it is up at the frame the world is on.
    pub up: bool,
    /// Whether its hint shows in the attempt being made.
    pub hinted: bool,
    /// How the run shown did at it, once its window has closed.
    pub result: Option<MomentOutcome>,
}

/// How an attempt ended.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum AttemptOutcome {
    /// Every pass goal was met.
    Passed,
    /// A fail goal tripped, a pass goal couldn't be met any more, or no unit was left.
    Failed,
    /// Left before either.
    Stopped,
}

/// Something that happened to a run's goals, at a frame of the run.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum EventView {
    /// The pass goal at index `goal` was met.
    Met { frame: u32, goal: u32 },
    /// The pass goal at index `goal` can't be met any more.
    Missed { frame: u32, goal: u32 },
    /// The fail goal at index `goal` tripped.
    Tripped { frame: u32, goal: u32 },
    /// A unit of another player that a goal counts was killed.
    Kill { frame: u32, unit_type: u16 },
    /// A unit of the person's that a goal counts was lost.
    Loss { frame: u32, unit_type: u16 },
}

/// How a run ended.
#[derive(Clone, PartialEq, Debug)]
pub struct EndedView {
    pub outcome: AttemptOutcome,
    /// The frame it ended on, counted from the run's start.
    pub frame: u32,
    pub events: Vec<EventView>,
    /// How it did at each moment, by the moment's index.
    pub moments: Vec<MomentOutcome>,
    /// The headline value it passed with and the level that reached, at a scenario with levels.
    pub level: Option<ReachedView>,
    /// Whether that level is the best reached at the scenario so far.
    pub new_best: bool,
}

/// One attempt made, as the history lists it.
#[derive(Clone, PartialEq, Debug)]
pub struct AttemptView {
    pub outcome: AttemptOutcome,
    /// How many frames it lasted.
    pub frames: u32,
    /// How it did at each moment, by the moment's index.
    pub moments: Vec<MomentOutcome>,
}

/// Everything the host tells of the scenario being played.
#[derive(Clone, PartialEq, Debug, Default)]
pub struct SessionView {
    pub mode: ScenarioMode,
    /// Whether it is played from the builder, which `Esc` goes back to.
    pub from_builder: bool,
    /// Whether it is the builder looking over the reference run, which the builder's own controls
    /// stay up for (see [`SessionCommand::Preview`]).
    pub preview: bool,
    /// Whether the scenario has a reference run to watch.
    pub has_reference: bool,
    /// Whether the reference run starts from the position it was recorded from.
    pub reference_matches: bool,
    /// The run the world is in, `None` at the start.
    pub shown: Option<RunShown>,
    /// The game's frame.
    pub frame: u32,
    /// The frame of the run shown, counted from the start.
    pub run_frame: u32,
    /// How many frames the run shown lasts, once known.
    pub run_frames: Option<u32>,
    /// The index of the moment watching stopped at, until the person goes on.
    pub held_at: Option<usize>,
    pub moments: Vec<MomentView>,
    /// The goals as they stand in the run shown.
    pub goals: Vec<GoalView>,
    /// The goals as they stood in the reference run at the same frame, while an attempt is shown.
    pub reference_goals: Option<Vec<GoalView>>,
    /// The goals as they stood in the attempt reviewed at the same frame, while the reference run
    /// is shown in its place.
    pub attempt_goals: Option<Vec<GoalView>>,
    /// How many attempts have been made.
    pub attempts: u32,
    /// How many commands of the person's the attempt has kept so far.
    pub attempt_commands: usize,
    /// How the last attempt ended, once it has.
    pub attempt_ended: Option<EndedView>,
    /// How the reference run ended, once it was followed to its end.
    pub reference_ended: Option<EndedView>,
    /// Whether the attempt being made can be rewound.
    pub can_rewind: bool,
    pub hints: HintsSetting,
    /// The attempts made before, oldest first.
    pub history: Vec<AttemptView>,
    /// Whether the view follows the run shown, where it can: while the run is watched or reviewed,
    /// and has where its maker looked to follow.
    pub follow: Option<bool>,
    /// How far the reference run has been played through as the scenario opened, until it has.
    pub preparing: Option<PreparingView>,
    /// The scenario's levels, if it has them.
    pub levels: Option<LevelsView>,
    /// For a scenario taken from a replay: what it can be switched between.
    pub cut: Option<CutView>,
}

/// What a scenario taken from a moment of a replay can be switched between as it is played: which
/// side the person plays, and whether the other sides do what their players did in the game.
#[derive(Clone, PartialEq, Debug)]
pub struct CutView {
    /// The race the person plays.
    pub you: RaceView,
    /// The race of the side swapping sides plays, where there is one to swap to.
    pub next: Option<RaceView>,
    /// Whether the other sides play what their players did in the game, rather than hold still.
    pub from_replay: bool,
    /// Whether playing as another side was asked for, and its game is opening.
    pub swapping: bool,
    /// Whether it was never saved, and can be.
    pub unsaved: bool,
    /// Whether a save is waiting on the app.
    pub saving: bool,
    /// The name it was saved under in this game, once it has been.
    pub saved_as: Option<String>,
}

/// How far the reference run has been played through as the scenario opened, which watching it
/// waits for.
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct PreparingView {
    /// The frame of the run it has got to.
    pub frame: u32,
    /// The frames the run lasts.
    pub frames: u32,
    /// Whether watching the run was asked for, and waits for it.
    pub waiting: bool,
}

impl PreparingView {
    /// How much of the run has been played through, in whole percent.
    pub fn percent(&self) -> u32 {
        match self.frames {
            0 => 100,
            frames => (u64::from(self.frame.min(frames)) * 100 / u64::from(frames)) as u32,
        }
    }
}

/// An area of the map a goal or the builder names, as a rect on screen in the overlay's points.
#[derive(Clone, PartialEq, Debug)]
pub struct AreaView {
    pub name: String,
    pub rect: Rect,
}

/// What the person sees of the map while playing a scenario.
#[derive(Copy, Clone, PartialEq, Eq, Debug, Default)]
pub enum VisionSetting {
    /// Only what their units see, under the fog of war.
    #[default]
    Fog,
    /// The whole map.
    Revealed,
}
