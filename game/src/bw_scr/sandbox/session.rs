//! Playing a scenario: watching its reference run, trying it, and reviewing an attempt.
//!
//! A session opens on the scenario's start, the position every run of it starts from: the game's
//! position as the session opens (a scenario's rebuilt units brought to their saved states, or the
//! setup made in the builder). It opens paused there (Opening), and from there the person
//! watches the reference run (Watch), tries the scenario (Try), and once an attempt has ended
//! reviews it (Review). Each run starts from the start put back (see [`super::state`]), with the
//! synced RNG seeded from the run's seed and its frame counted from the start's: the same start,
//! seed and commands give the same state at the same frame of a run, every time and in every game.
//! The game's own frame count is never written.
//!
//! A run is its seed and the commands given in it, each at the frame of the run it ran before that
//! frame was simulated. While trying, every command of the person's that acts on units is taken
//! out of the game's turn and run between steps (see [`super::control`]) and kept with the frame
//! it ran at; watching the reference and reviewing an attempt run the run's own commands at their
//! frames instead, and the person's input gives none. A run keeps a keyframe of its state every
//! [`KEYFRAME_INTERVAL`] frames, with how its goals and moments stood there, so that it can be
//! sought to any frame: the keyframe at or before it put back, then the frames after simulated in
//! one call of the game loop. Trying rewinds a keyframe at a time; reviewing seeks anywhere in the
//! attempt or the reference run, and turns from one to the other at the same frame.
//!
//! The reference run is followed through once as the session opens, for its goals and moments to be
//! known at every frame while an attempt is reviewed, and its keyframes for turning to it. That is
//! as long as the run itself to simulate, so it is done in the background (see [`follow_on`]): a
//! stretch of it in each call of the game loop while the world is held still, the position shown
//! put back in between, so the game keeps drawing and taking the person's input. An attempt can be
//! tried meanwhile, which needs none of it; the follow-through waits for the attempt to end and
//! goes on while it is reviewed. Watching the reference run, and turning to it, wait for it.
//!
//! Trying is at full speed and the world never stops; the coaching's moments come up as hints
//! while it runs (see [`super::coach`]). Watching and reviewing go at any speed and pause, and
//! watching stops at each moment until the person goes on.
//!
//! The computer players' sides controlled by the replay the scenario was taken from, or by orders
//! the author recorded, have them played back in an attempt (see [`super::playback`]), and kept
//! with it like the person's own; the reference run holds every command given in it, those played
//! back included, and so plays back as it was without them.
//!
//! The reference run is recorded running from the setup, in a take: the author's commands are kept
//! as they act as the person, and as any computer player whose units they click and command (see
//! [`super::control`]), while the sides with recorded orders they give none play them back. As the
//! take ends, each side the author gave orders to has the orders it was given in the take, the
//! ones played back before the author took it over included, as its recording from then on.

use std::ffi::CString;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use base64::prelude::{BASE64_STANDARD, Engine as _};
use parking_lot::Mutex;

use super::authoring::{self, Content};
use super::camera::{self, Track};
use super::coach::{self, Coach, Hints, Mark, Moment};
use super::judge::{GoalPanel, Goals, Judge, Progress, Tally};
use super::mode::{self, Mode};
use super::pace::{self, Speed};
use super::playback::{self, Driver, FrameCommands, Script};
use super::practise;
use super::rules::{self, Rules};
use super::scenario::{self, UnitTag};
use super::state::{self, Kept};
use super::{control, keep_wanted_cheat_flags, orders, reveal};
use crate::bw::Bw;
use crate::bw::unit::Unit;
use crate::bw_scr::BwScr;
use crate::game_thread;
use crate::sandbox_levels;
use crate::sandbox_scenario::{
    AttemptEvent, AttemptLevel, AttemptOutcome, ControlledBy, LevelTier, MomentResult, Race,
    ReplayPlayerState, ReplayUnit, ScenarioAttempt, ScenarioBest, ScenarioCommand, ScenarioLevels,
    ScenarioRun, Vision,
};

/// How many frames apart a run's keyframes are, at first: a second of game time.
const KEYFRAME_INTERVAL: u32 = 24;
/// The most keyframes a run keeps: past it, every other one is dropped and the interval doubled.
const MAX_KEYFRAMES: usize = 300;
/// How far back one rewind of an attempt goes at least, in frames: five seconds of game time.
pub const REWIND_FRAMES: u32 = 120;
/// The most logic steps one seek runs in a call of the game loop.
const MAX_SEEK_STEPS: u32 = 100_000;
/// How long the steps following the reference run through may take in one call of the game loop,
/// so that the game draws at a steady rate meanwhile: a few dozen frames of a busy run.
const FOLLOW_BUDGET: Duration = Duration::from_millis(8);
/// How many attempts the overlay's history shows.
const HISTORY_SHOWN: usize = 10;

/// Which of a session's runs.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum RunKind {
    Reference,
    Attempt,
}

/// A command of a run: given at `frame` of the run, as game player `player`.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Command {
    pub frame: u32,
    pub player: u8,
    pub bytes: Vec<u8>,
}

struct Keyframe {
    frame: u32,
    kept: Kept,
    judge: Judge,
    coach: Coach,
    hash: String,
    /// Where an attempt's playback of its opponents' commands had got.
    driver: Option<Driver>,
    /// Where the rules of the sides following them had got.
    rules: Rules,
}

/// How a run ended.
#[derive(Clone, Debug)]
struct Ended {
    outcome: AttemptOutcome,
    frame: u32,
    events: Vec<AttemptEvent>,
    moments: Vec<MomentResult>,
    /// The level it reached, if it passed at a scenario with levels.
    level: Option<AttemptLevel>,
    /// Whether that level is the best reached at the scenario so far.
    new_best: bool,
}

struct Run {
    kind: RunKind,
    seed: u32,
    /// By frame.
    commands: Vec<Command>,
    /// How many of `commands` the world has run on its way through the run.
    cursor: usize,
    /// Whether the run's commands are played back, rather than given by the person.
    playback: bool,
    /// By frame, the first the run's start.
    keyframes: Vec<Keyframe>,
    interval: u32,
    judge: Judge,
    coach: Coach,
    /// How the goals and the tally stood over the run: each time they changed, from the frame
    /// they changed on.
    progress: Vec<(u32, Vec<Progress>, Tally)>,
    /// The frames it lasts, once that is known.
    frames: Option<u32>,
    ended: Option<Ended>,
    start_hash: String,
    /// Where the person looked over it.
    camera: Track,
    /// The playback of commands given elsewhere: of its opponents' in an attempt being tried, and
    /// of every player's in the reference run made from the replay the scenario was taken from,
    /// until the reference run has been followed through once and keeps the commands it gave. An
    /// attempt played back keeps its playback following along with the commands it gave (see
    /// [`FrameCommands`]), so that trying on from any frame of it carries on from where the
    /// playback stood there; `None` once it no longer gives the commands kept.
    driver: Option<Driver>,
    /// The rules of the sides following them, where they have got in the run: giving their orders
    /// in an attempt being tried, and followed without giving them in a run played back, which
    /// holds the orders they gave (see [`super::rules`]).
    rules: Rules,
}

impl Run {
    /// How the goals stood at `frame`, as far as the run has been followed.
    fn progress_at(&self, frame: u32) -> Option<&[Progress]> {
        let at = self.progress.partition_point(|x| x.0 <= frame);
        self.progress
            .get(at.checked_sub(1)?)
            .map(|x| x.1.as_slice())
    }

    /// How the tally stood at `frame`, as far as the run has been followed.
    fn tally_at(&self, frame: u32) -> Option<Tally> {
        let at = self.progress.partition_point(|x| x.0 <= frame);
        self.progress.get(at.checked_sub(1)?).map(|x| x.2)
    }

    /// The last keyframe at or before `frame`.
    fn keyframe_at_or_before(&self, frame: u32) -> Option<usize> {
        self.keyframes
            .partition_point(|x| x.frame <= frame)
            .checked_sub(1)
    }

    /// Drops every other keyframe after the first and doubles the interval, once there are too
    /// many.
    fn thin_keyframes(&mut self) {
        if self.keyframes.len() <= MAX_KEYFRAMES {
            return;
        }
        let interval = self.interval * 2;
        self.keyframes.retain(|x| x.frame % interval == 0);
        self.interval = interval;
    }
}

/// What a seek is to do once the world is at the keyframe it starts from.
#[derive(Copy, Clone, Debug)]
struct Seek {
    kind: RunKind,
    to: u32,
}

/// The reference run being followed through once, a stretch at a time (see [`follow_on`]). Until
/// it is done, the reference run's judge, coaching, commands run and playback of a replay are where
/// the follow-through has got to, and nothing else runs the reference run.
struct Follow {
    /// The state at the frame it last stopped on, with its hash; `None` before it started.
    at: Option<(Kept, String)>,
    /// The frame of the run it has got to.
    frame: u32,
    /// What the person asked for that waits on it, carried out once it is done.
    then: Option<Ask>,
    calls: u32,
    steps: u32,
    /// The time its calls took.
    busy: Duration,
    began: Instant,
}

/// How one attempt of the session went, for the history.
#[derive(Clone, Debug)]
pub struct AttemptSummary {
    pub outcome: AttemptOutcome,
    pub frames: u32,
    pub moments: Vec<MomentResult>,
}

struct Session {
    content: Content,
    /// What an attempt plays back of its opponents.
    scripts: Vec<Arc<Script>>,
    /// The sides following simple rules.
    rule_sides: Vec<Arc<rules::Side>>,
    person: u8,
    /// Whether it was opened from the builder, to go back to editing as it ends; `None` for a
    /// game started to play its scenario. Holds the speed and reveal the builder had.
    builder: Option<(Speed, bool)>,
    start: Kept,
    start_frame: u32,
    reference: Option<Run>,
    /// Whether the reference run starts from a position hashing as the one it was recorded from.
    reference_matches: bool,
    attempt: Option<Run>,
    /// The run the world is in, `None` at the start.
    shown: Option<RunKind>,
    attempts: u32,
    history: Vec<AttemptSummary>,
    /// The best level reached at the scenario: kept by the app for a game started to play it, and
    /// over this session's attempts.
    best: Option<ScenarioBest>,
    hints: Hints,
    /// Which moments show their hint in the attempt being tried.
    hinted: Vec<bool>,
    /// The moment watching stopped at, until the person goes on.
    held_at: Option<usize>,
    seek: Option<Seek>,
    /// The reference run's follow-through, until it is done.
    follow: Option<Follow>,
    /// Whether it is the builder looking over the reference run: watched without stopping at its
    /// moments, which the builder changes meanwhile.
    preview: bool,
    /// For a scenario taken from a replay and played as it was launched: what it can be switched
    /// between.
    cut: Option<Cut>,
}

/// What a scenario taken from a moment of a replay can be switched between as it is played: who
/// gives its other sides' units their orders, and which side the person plays.
#[derive(Clone, Debug)]
struct Cut {
    /// The scripts that play the replay's commands for each of the other sides, made as the
    /// session opened, while every unit of the start stood.
    replay_scripts: Vec<Arc<Script>>,
    /// The game player ids and races of the scenario's players, the person's first.
    players: Vec<(u8, Race)>,
    /// Whether the other sides play the replay's commands, rather than hold still.
    from_replay: bool,
    /// Whether playing as another side was asked for, which the app opens as a game of its own.
    swapping: bool,
}

impl Session {
    fn run(&self, kind: RunKind) -> Option<&Run> {
        match kind {
            RunKind::Reference => self.reference.as_ref(),
            RunKind::Attempt => self.attempt.as_ref(),
        }
    }

    fn run_mut(&mut self, kind: RunKind) -> Option<&mut Run> {
        match kind {
            RunKind::Reference => self.reference.as_mut(),
            RunKind::Attempt => self.attempt.as_mut(),
        }
    }

    fn shown_run(&self) -> Option<&Run> {
        self.run(self.shown?)
    }

    fn shown_run_mut(&mut self) -> Option<&mut Run> {
        self.run_mut(self.shown?)
    }
}

static SESSION: Mutex<Option<Session>> = Mutex::new(None);

/// A reference run being recorded in the builder: its start and the commands given so far.
struct Recording {
    seed: u32,
    start_frame: u32,
    start_hash: String,
    commands: Vec<Command>,
    /// What each unit each of `commands` names was as it ran, its owner's game player id or
    /// [`playback::NO_OWNER`].
    units: Vec<Vec<ReplayUnit>>,
    camera: Track,
    /// The tags of the units there were at the start.
    start_units: Vec<u32>,
    /// What each player had selected and grouped at the start, by game player id.
    start_states: Vec<(u8, ReplayPlayerState)>,
    /// The computer players the author has given orders to, by game player id, in the order they
    /// first did.
    ordered: Vec<u8>,
    /// The game player ids of the sides that had recorded orders as the take started.
    recorded: Vec<u8>,
    /// The take judged against the scenario's goals, for the author's run to be measured by its
    /// headline number once it passes.
    judge: Option<(Judge, Goals)>,
}

static RECORDING: Mutex<Option<Recording>> = Mutex::new(None);

/// The playback of the recorded sides' orders while the game runs from the setup: the frame it ran
/// on, and the driver.
static PLAY_DRIVER: Mutex<Option<(u32, Driver)>> = Mutex::new(None);

/// The rules of the sides following them while the game runs from the setup: the frame it ran from,
/// and where they have got.
static PLAY_RULES: Mutex<Option<(u32, Rules)>> = Mutex::new(None);

/// Whether a seek's steps are running, which nothing else of the session acts on.
static SEEKING: AtomicBool = AtomicBool::new(false);

/// How the person last chose to see hints, which every scenario they play opens with: kept by the
/// app across launches.
static SAVED_HINTS: Mutex<Hints> = Mutex::new(Hints::Fading);

/// Takes how hints are shown as the app's settings keep it, as the settings arrive.
pub fn set_saved_hints(hints: Hints) {
    *SAVED_HINTS.lock() = hints;
}

/// Forgets the session of the game before.
pub(super) fn reset_for_game_init() {
    *SESSION.lock() = None;
    *RECORDING.lock() = None;
    *PLAY_DRIVER.lock() = None;
    SEEKING.store(false, Ordering::Relaxed);
    RECORD_AFTER_REBUILD.store(false, Ordering::Relaxed);
}

/// Whether the game was started to play its scenario, rather than to edit it.
pub(super) fn is_play() -> bool {
    game_thread::setup_info().is_some_and(|x| x.sandbox_options.play)
        && scenario::launched_scenario().is_some()
}

/// Whether a session opened from the builder is on.
pub(super) fn is_from_builder() -> bool {
    SESSION.lock().as_ref().is_some_and(|x| x.builder.is_some())
}

/// Whether the commands of the person's that act on units are taken out of the game's turn to be
/// run between steps and kept with the run: while trying, and while recording the reference run.
pub(super) fn takes_commands() -> bool {
    if RECORDING.lock().is_some() {
        return true;
    }
    mode::mode() == Mode::Try
        && SESSION
            .lock()
            .as_ref()
            .and_then(|x| x.attempt.as_ref())
            .is_some_and(|x| x.ended.is_none() && !x.playback)
}

/// The state hash of the simulation, as 16 hex digits.
pub(super) unsafe fn hash(bw: &BwScr) -> String {
    unsafe {
        bw.rollback_sync_probe(None).map_or_else(
            || "unknown".into(),
            |x| format!("{:016x}", x.hash.combined()),
        )
    }
}

/// Seeds the synced RNG: its advancing state is set to `seed` and its draw count to 0. The game's
/// own seed, which never changes, is left as it is.
unsafe fn seed_rng(bw: &BwScr, seed: u32) {
    unsafe {
        let words = bw.rng_seed.resolve_as_ptr();
        words.write_unaligned(seed);
        words.add(2).write_unaligned(0);
    }
}

/// A new seed for an attempt that varies its luck.
fn new_seed() -> u32 {
    let mut bytes = [0u8; 4];
    if getrandom::fill(&mut bytes).is_err() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |x| x.subsec_nanos());
        bytes = nanos.to_le_bytes();
    }
    u32::from_le_bytes(bytes)
}

/// The frame the world is on, counted from the start.
unsafe fn run_frame(bw: &BwScr, session: &Session) -> u32 {
    unsafe {
        bw.rollback_frame_count()
            .unwrap_or(0)
            .saturating_sub(session.start_frame)
    }
}

/// The reference run's commands, decoded: a command whose bytes aren't base64 is left out.
fn reference_commands(run: &ScenarioRun) -> Vec<Command> {
    let mut commands: Vec<Command> = run
        .commands
        .iter()
        .filter_map(|x| {
            Some(Command {
                frame: x.frame,
                player: x.player,
                bytes: BASE64_STANDARD.decode(&x.bytes).ok()?,
            })
        })
        .collect();
    commands.sort_by_key(|x| x.frame);
    commands
}

/// The commands of a run as the scenario format keeps them: `player_index` gives a game player's
/// scenario index.
fn scenario_commands(
    commands: &[Command],
    player_index: impl Fn(u8) -> Option<u8>,
) -> Vec<ScenarioCommand> {
    commands
        .iter()
        .filter_map(|x| {
            Some(ScenarioCommand {
                frame: x.frame,
                player: player_index(x.player)?,
                bytes: BASE64_STANDARD.encode(&x.bytes),
            })
        })
        .collect()
}

/// The scenario index of each game player, as the setup's slots play.
fn launched_player_index(player: u8) -> Option<u8> {
    scenario::slot_players()
        .iter()
        .position(|&x| x == Some(player))
        .and_then(|x| u8::try_from(x).ok())
}

/// Opens a session on the position the game is at, the scenario's or the builder's, paused on it.
/// `builder` is the speed and reveal of the builder to go back to, or `None` for a game started to
/// play its scenario, and `then` what to carry out once it has opened. Returns whether it opened.
unsafe fn open(bw: &BwScr, builder: Option<(Speed, bool)>, then: Option<Ask>) -> bool {
    unsafe {
        let Some(person) = control::person(bw) else {
            warn!("Sandbox session: no local player; the scenario can't be played");
            return false;
        };
        let Some(authored) = authoring::current() else {
            warn!("Sandbox session: nothing to play");
            return false;
        };
        let content = authored.content();
        let mut scripts = Vec::new();
        scripts.extend(practise::side_scripts(bw, &content.replayed));
        scripts.extend(content.recorded.iter().cloned());
        let rule_sides = authored.rule_sides(bw);
        let Some(start) = state::capture(bw) else {
            warn!(
                "Sandbox session: the start can't be kept: {:?}",
                state::panel().unavailable
            );
            return false;
        };
        let start_frame = start.frame();
        let history = match builder {
            Some(_) => Vec::new(),
            None => launched_attempts(&content),
        };
        let best = match builder {
            Some(_) => None,
            None => launched_best(),
        };
        let reference = content.reference.as_ref().map(|run| Run {
            kind: RunKind::Reference,
            seed: run.seed,
            commands: reference_commands(run),
            cursor: 0,
            playback: true,
            keyframes: Vec::new(),
            interval: KEYFRAME_INTERVAL,
            judge: Judge::start(bw, &content.goals, person),
            coach: Coach::new(&content.moments),
            progress: Vec::new(),
            frames: Some(run.frames),
            ended: None,
            start_hash: String::new(),
            camera: Track(run.camera.clone()),
            driver: None,
            rules: Rules::new(&rule_sides),
        });
        // A scenario taken from a replay with no reference run of its own has the replay's own
        // run from the moment as one.
        let reference = reference.or_else(|| {
            let players = practise::all_players()?;
            let script = practise::replay_script(bw, &players)?;
            Some(Run {
                kind: RunKind::Reference,
                seed: content.seed,
                commands: Vec::new(),
                cursor: 0,
                playback: true,
                keyframes: Vec::new(),
                interval: KEYFRAME_INTERVAL,
                judge: Judge::start(bw, &content.goals, person),
                coach: Coach::new(&content.moments),
                progress: Vec::new(),
                frames: practise::replay_frames(),
                ended: None,
                start_hash: String::new(),
                camera: Track::default(),
                driver: Some(Driver::new(vec![script])),
                rules: Rules::new(&rule_sides),
            })
        });
        let has_reference = reference.is_some();
        let cut = match builder {
            Some(_) => None,
            None => practise::source().map(|_| {
                let others: Vec<(u8, playback::Then)> = scenario::slot_players()
                    .into_iter()
                    .flatten()
                    .filter(|&x| x != person)
                    .map(|player| {
                        let then = content.replayed.iter().find(|x| x.0 == player);
                        (player, then.map_or(playback::Then::Hunt, |x| x.1))
                    })
                    .collect();
                Cut {
                    replay_scripts: practise::side_scripts(bw, &others),
                    players: scenario::launched_scenario()
                        .map(|launched| {
                            let ids = scenario::slot_players();
                            launched
                                .players
                                .iter()
                                .zip(ids)
                                .filter_map(|(player, id)| Some((id?, player.race)))
                                .collect()
                        })
                        .unwrap_or_default(),
                    from_replay: !content.replayed.is_empty(),
                    swapping: false,
                }
            }),
        };
        // What runs the reference run waits for it to be followed through; the rest is carried
        // out at once.
        let waits = then.filter(|x| has_reference && x.runs_reference());
        info!(
            "Sandbox session: opened at frame {start_frame}{}: {} pass and {} fail goals, {} \
             moments, reference run {:?}, {} attempts before",
            match builder {
                Some(_) => " from the builder",
                None => "",
            },
            content.goals.pass.len(),
            content.goals.fail.len(),
            content.moments.len(),
            content
                .reference
                .as_ref()
                .map(|x| (x.frames, x.commands.len())),
            history.len(),
        );
        *SESSION.lock() = Some(Session {
            content,
            scripts,
            rule_sides,
            person,
            builder,
            start,
            start_frame,
            reference,
            reference_matches: true,
            attempt: None,
            shown: None,
            attempts: 0,
            history,
            best,
            hints: *SAVED_HINTS.lock(),
            hinted: Vec::new(),
            held_at: None,
            seek: None,
            follow: has_reference.then(|| Follow {
                at: None,
                frame: 0,
                then: waits,
                calls: 0,
                steps: 0,
                busy: Duration::ZERO,
                began: Instant::now(),
            }),
            preview: then == Some(Ask::Preview),
            cut,
        });
        mode::set(Mode::Opening);
        pace::set_paused(bw, true);
        if waits.is_none()
            && let Some(then) = then
        {
            ask(bw, then);
        }
        true
    }
}

/// The attempts the app keeps of the scenario the game was started from, as far as they can be of
/// its moments.
fn launched_attempts(content: &Content) -> Vec<AttemptSummary> {
    let Some(options) = game_thread::setup_info().map(|x| &x.sandbox_options) else {
        return Vec::new();
    };
    options
        .attempts
        .iter()
        .map(|x| AttemptSummary {
            outcome: x.outcome,
            frames: x.frames,
            moments: match x.moments.len() == content.moments.len() {
                true => x.moments.clone(),
                false => vec![MomentResult::Shown; content.moments.len()],
            },
        })
        .collect()
}

/// The best level the app keeps of the scenario the game was started from, if it has one.
fn launched_best() -> Option<ScenarioBest> {
    game_thread::setup_info()?.sandbox_options.best
}

/// Opens the session of a game started to play its scenario, on the position it opened on.
pub(super) unsafe fn open_if_play(bw: &BwScr) {
    if !is_play() {
        return;
    }
    // A scenario practised from a moment of a game opens straight in an attempt.
    let then = game_thread::setup_info()
        .is_some_and(|x| x.sandbox_options.try_at_once)
        .then_some(Ask::Try);
    unsafe {
        if !open(bw, None, then) {
            mode::set(Mode::Opening);
            return;
        }
        let vision = SESSION.lock().as_ref().map(|x| x.content.vision);
        if let Some(vision) = vision {
            reveal::set(bw, vision == Vision::Revealed);
        }
    }
}

/// Opens a session on the setup, going back to it first and keeping it to come back to, and asks
/// for `then` in it.
pub(super) unsafe fn open_from_setup(bw: &BwScr, then: Ask) {
    unsafe {
        mode::back_to_setup(bw);
        if mode::mode() != Mode::Setup {
            return;
        }
        control::release(bw);
        if !state::save(bw) {
            warn!("Sandbox session: the setup couldn't be kept");
            return;
        }
        let (speed, _) = pace::panel();
        if !open(bw, Some((speed, reveal::is_revealed())), Some(then)) {
            leave_to_setup(bw);
        }
    }
}

/// Ends a session opened from the setup, back on it.
unsafe fn leave_to_setup(bw: &BwScr) {
    unsafe {
        let builder = SESSION.lock().take().and_then(|x| x.builder);
        let restored = state::restore(bw);
        if restored {
            keep_wanted_cheat_flags(bw);
            reveal::after_restore(bw);
        }
        if let Some((speed, revealed)) = builder {
            pace::set_speed(bw, speed);
            if reveal::is_revealed() != revealed {
                reveal::set(bw, revealed);
            }
        }
        mode::set(Mode::Setup);
        pace::set_paused(bw, true);
        info!("Sandbox session: back to the setup, put back: {restored}");
    }
}

/// What the person asks of a session.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Ask {
    /// Watch the reference run from the start.
    Watch,
    /// Try the scenario from the start, a new attempt.
    Try,
    /// Go on from the moment watching stopped at.
    Continue,
    /// Rewind the attempt being tried by [`REWIND_FRAMES`] at least.
    Rewind,
    /// End the attempt being tried and review it.
    Stop,
    /// Review the run shown from this frame of it.
    Seek(u32),
    /// Turn from the attempt reviewed to the reference run, or back, at the same frame.
    Flip,
    /// Try on from the frame of the run shown, as a new attempt.
    TryFromHere,
    /// Show the hints of the moments this way from the next attempt on.
    SetHints(Hints),
    /// Have the view follow the run watched or reviewed (`true`), or stay where the person puts it.
    Follow(bool),
    /// Leave a session opened from the setup.
    Leave,
    /// Look over the reference run while making the scenario: opens a session on the setup and
    /// holds it at the run's start, to be played, paused and sought without stopping at its
    /// moments.
    Preview,
    /// In a scenario taken from a replay: have its other sides play the replay's commands
    /// (`true`), or hold still, from the next attempt on.
    SetOpponent(bool),
    /// In a scenario taken from a replay: play it as its next player instead, in a game the app
    /// opens of it.
    SwapSides,
    /// Save a scenario never saved as it was launched, its other sides as they are set to play.
    SaveLaunched,
}

impl Ask {
    /// Whether it runs the reference run, which waits for the reference run to be followed through.
    fn runs_reference(self) -> bool {
        matches!(self, Ask::Watch | Ask::Flip | Ask::Preview)
    }

    /// Whether it changes the run shown, or where in it the world is, which the person then sees in
    /// place of what they asked for before that still waits.
    fn moves_the_world(self) -> bool {
        matches!(
            self,
            Ask::Try | Ask::TryFromHere | Ask::Seek(_) | Ask::Stop | Ask::Rewind
        )
    }
}

/// Carries out `asked`, if it can be in the mode the game is in.
pub(super) unsafe fn ask(bw: &BwScr, asked: Ask) {
    let current = mode::mode();
    {
        let mut guard = SESSION.lock();
        let Some(session) = guard.as_mut() else {
            debug!("Sandbox session: {asked:?}: no session is open");
            return;
        };
        if let Some(follow) = session.follow.as_mut() {
            if asked.runs_reference() {
                debug!(
                    "Sandbox session: {asked:?} waits for the reference run to be followed \
                     through, at frame {}",
                    follow.frame
                );
                follow.then = Some(asked);
                drop(guard);
                // The follow-through goes on only while the world is held still.
                if current == Mode::Try {
                    unsafe { hold_at_start(bw) };
                }
                return;
            }
            if asked.moves_the_world() {
                follow.then = None;
            }
        }
    }
    unsafe {
        match asked {
            Ask::Watch => watch(bw),
            Ask::Try => try_now(bw),
            Ask::Continue => {
                let held = SESSION.lock().as_mut().and_then(|x| x.held_at.take());
                if current == Mode::Watch && held.is_some() {
                    pace::set_paused(bw, false);
                }
            }
            Ask::Rewind if current == Mode::Try => rewind(bw),
            Ask::Stop if current == Mode::Try => {
                let frame = SESSION.lock().as_ref().map(|x| run_frame(bw, x));
                if let Some(frame) = frame {
                    end_attempt(bw, AttemptOutcome::Stopped, frame);
                }
            }
            Ask::Seek(frame) if matches!(current, Mode::Review | Mode::Watch) => {
                let shown = SESSION.lock().as_ref().and_then(|x| x.shown);
                if let Some(kind) = shown {
                    seek(bw, kind, frame);
                }
            }
            Ask::Flip if current == Mode::Review => flip(bw),
            Ask::TryFromHere if matches!(current, Mode::Review | Mode::Watch) => try_from_here(bw),
            Ask::SetHints(hints) => {
                if std::mem::replace(&mut *SAVED_HINTS.lock(), hints) != hints {
                    let mut saved = crate::app_messages::SettingsChanged::default();
                    saved
                        .local
                        .insert("sandboxScenarioHints".into(), hints.setting().into());
                    game_thread::send_game_msg_to_async(
                        game_thread::GameThreadMessage::SettingsChanged(saved),
                    );
                }
                if let Some(session) = SESSION.lock().as_mut() {
                    session.hints = hints;
                    // The attempt being tried shows its hints the new way at once.
                    if current == Mode::Try {
                        session.hinted = hinted_now(session);
                    }
                }
            }
            Ask::Follow(on) if matches!(current, Mode::Watch | Mode::Review) => {
                camera::set_following(on)
            }
            Ask::Preview if is_from_builder() => preview(bw),
            Ask::SetOpponent(from_replay) if matches!(current, Mode::Opening | Mode::Review) => {
                set_opponent(from_replay)
            }
            Ask::SwapSides if matches!(current, Mode::Opening | Mode::Review) => swap_sides(),
            Ask::SaveLaunched => {
                let from_replay = SESSION
                    .lock()
                    .as_ref()
                    .and_then(|x| x.cut.as_ref())
                    .map(|x| x.from_replay);
                if let Some(from_replay) = from_replay
                    && scenario::is_unsaved()
                {
                    scenario::save_launched(from_replay);
                }
            }
            Ask::Leave => {
                if is_from_builder() {
                    leave_to_setup(bw);
                }
            }
            _ => debug!("Sandbox session: {asked:?}: not in {current:?}"),
        }
    }
}

/// Puts the start back and starts `kind`'s run from it, its frame 0. An attempt is a new one,
/// with `seed`; the reference run keeps its seed, commands and keyframes.
unsafe fn begin_run(bw: &BwScr, kind: RunKind, seed: Option<u32>) -> bool {
    unsafe {
        // Who the person's selection is kept for, by unit, to select again over the start.
        let selected: Vec<UnitTag> = bw
            .client_selection()
            .into_iter()
            .flatten()
            .filter_map(|x| UnitTag::of(bw, x))
            .collect();
        let mut guard = SESSION.lock();
        let Some(session) = guard.as_mut() else {
            return false;
        };
        if !state::put_back(bw, &mut session.start) {
            warn!("Sandbox session: the start couldn't be put back");
            return false;
        }
        keep_wanted_cheat_flags(bw);
        reveal::after_restore(bw);
        let seed = match (kind, seed) {
            (RunKind::Attempt, Some(seed)) => seed,
            (RunKind::Attempt, None) => match session.content.vary_luck {
                true => new_seed(),
                false => session.content.seed,
            },
            (RunKind::Reference, _) => match &session.reference {
                Some(run) => run.seed,
                None => return false,
            },
        };
        seed_rng(bw, seed);
        let start_hash = hash(bw);
        let judge = Judge::start(bw, &session.content.goals, session.person);
        let coach = Coach::new(&session.content.moments);
        let driver = match kind {
            RunKind::Attempt if !session.scripts.is_empty() => {
                Some(Driver::new(session.scripts.clone()))
            }
            _ => None,
        };
        let rules = Rules::new(&session.rule_sides);
        let keyframe = state::capture(bw).map(|kept| Keyframe {
            frame: 0,
            kept,
            judge: judge.clone(),
            coach: coach.clone(),
            hash: start_hash.clone(),
            driver: driver.clone(),
            rules: rules.clone(),
        });
        let progress = vec![(0, judge.progress(), judge.tally())];
        match kind {
            RunKind::Reference => {
                let expected = session
                    .content
                    .reference
                    .as_ref()
                    .and_then(|x| x.start_hash.clone());
                session.reference_matches = expected.as_ref().is_none_or(|x| *x == start_hash);
                if !session.reference_matches {
                    warn!(
                        "Sandbox session: the reference run was recorded from a start hashing \
                         {expected:?}, this one hashes {start_hash}; it may not play back as \
                         recorded"
                    );
                }
                let recorded_against = session
                    .content
                    .reference
                    .as_ref()
                    .and_then(|x| x.opponents_hash.clone());
                if recorded_against != session.content.opponents_hash {
                    session.reference_matches = false;
                    warn!(
                        "Sandbox session: the reference run was recorded against opponents \
                         {recorded_against:?}, these are {:?}; an attempt's may play otherwise",
                        session.content.opponents_hash
                    );
                }
                let Some(run) = session.reference.as_mut() else {
                    return false;
                };
                run.cursor = 0;
                run.judge = judge;
                run.coach = coach;
                run.rules = rules;
                // The reference run plays its kept commands the same way each time, so the goals'
                // progress noted on an earlier pass through it holds for this one too.
                if run.progress.is_empty() {
                    run.progress = progress;
                }
                run.start_hash = start_hash.clone();
                if run.keyframes.is_empty() {
                    run.keyframes.extend(keyframe);
                }
            }
            RunKind::Attempt => {
                session.attempts += 1;
                session.attempt = Some(Run {
                    kind,
                    seed,
                    commands: Vec::new(),
                    cursor: 0,
                    playback: false,
                    keyframes: keyframe.into_iter().collect(),
                    interval: KEYFRAME_INTERVAL,
                    judge,
                    coach,
                    progress,
                    frames: None,
                    ended: None,
                    start_hash: start_hash.clone(),
                    camera: Track::default(),
                    driver,
                    rules,
                });
                if let Some(run) = session.attempt.as_mut() {
                    run.camera.note(0, camera::view_centre(bw));
                }
                session.hinted = hinted_now(session);
            }
        }
        session.shown = Some(kind);
        session.held_at = None;
        let person = session.person;
        let attempt = session.attempts;
        drop(guard);
        if kind == RunKind::Attempt {
            reselect(bw, person, &selected);
        }
        info!(
            "Sandbox session: {kind:?} run started{} with seed {seed:#010x}; state {start_hash}",
            match kind {
                RunKind::Attempt => format!(" (attempt {attempt})"),
                RunKind::Reference => String::new(),
            },
        );
        #[cfg(debug_assertions)]
        super::debug::note_run(kind, "start", 0, &start_hash, None);
        #[cfg(debug_assertions)]
        practise::note_run_frame(bw, run_kind_name(kind), 0);
        true
    }
}

/// Which moments show their hint in an attempt tried now, given the attempts ended before it.
fn hinted_now(session: &Session) -> Vec<bool> {
    coach::hinted(
        &session.content.moments,
        session.hints,
        &session
            .history
            .iter()
            .map(|x| x.moments.clone())
            .collect::<Vec<_>>(),
        learned(session),
    )
}

/// Whether the person has learned the scenario, which fading hints stop at: once they reached its
/// top level, Champion, at a scenario with levels, and once an attempt passed at one without.
fn learned(session: &Session) -> bool {
    match &session.content.levels {
        Some(levels) => session.best.is_some_and(|best| {
            !best.earlier && best.headline == levels.headline && best.tier == LevelTier::Champion
        }),
        None => session
            .history
            .iter()
            .any(|x| x.outcome == AttemptOutcome::Passed),
    }
}

/// The level a run that ended on `frame` reached with `tally`, if it passed at a scenario with
/// `levels`.
fn level_reached(
    levels: Option<&ScenarioLevels>,
    outcome: AttemptOutcome,
    tally: Tally,
    frame: u32,
) -> Option<AttemptLevel> {
    let levels = levels.filter(|_| outcome == AttemptOutcome::Passed)?;
    let value = tally.headline(levels.headline, frame);
    Some(sandbox_levels::level_of(
        levels.headline,
        &levels.bars,
        value,
    ))
}

/// Whether `level` is better than `best`, the best reached before at a scenario with `levels`: any
/// level is, over none or one reached at an earlier version of what the scenario asks.
fn beats(levels: &ScenarioLevels, best: Option<ScenarioBest>, level: AttemptLevel) -> bool {
    let Some(best) = best.filter(|x| !x.earlier && x.headline == levels.headline) else {
        return true;
    };
    match levels.headline.lower_is_better() {
        true => level.value < best.value,
        false => level.value > best.value,
    }
}

/// The moment of the scenario that comes up on `frame` of a run, which watching stops at.
fn moment_on(session: &Session, frame: u32) -> Option<usize> {
    session
        .content
        .moments
        .iter()
        .position(|x| x.frame == frame)
}

/// Selects the units of `selected` the person has at the start of an attempt, as its first
/// command: the game sends a selection command only for a selection that differs from the last it
/// sent, which was made over the position before the start was put back.
unsafe fn reselect(bw: &BwScr, person: u8, selected: &[UnitTag]) {
    unsafe {
        let units: Vec<Unit> = selected
            .iter()
            .filter_map(|x| x.unit(bw))
            .filter(|x| x.player() == person && !super::is_dying_or_erased(*x))
            .collect();
        if units.is_empty() {
            return;
        }
        let Some(command) = orders::select_command(bw, &units) else {
            return;
        };
        if orders::run_commands(bw, person, &command).is_err() {
            return;
        }
        let selection = bw.rollback_simulated_selection();
        bw.rollback_select_local(&selection);
        note_command(bw, person, &command);
    }
}

/// Watches the reference run from the start.
unsafe fn watch(bw: &BwScr) {
    unsafe {
        if SESSION
            .lock()
            .as_ref()
            .is_none_or(|x| x.reference.is_none())
        {
            debug!("Sandbox session: watch: there is no reference run");
            return;
        }
        if !begin_run(bw, RunKind::Reference, None) {
            return;
        }
        mode::set(Mode::Watch);
        camera::set_following(true);
        // A moment on the run's first frame stops it before anything runs, as one later on stops
        // it once its frame is reached.
        let held = SESSION.lock().as_mut().and_then(|session| {
            session.held_at = moment_on(session, 0);
            session.held_at
        });
        pace::set_paused(bw, held.is_some());
        if let Some(index) = held {
            show_moment(bw, index);
        }
    }
}

/// Starts looking over the reference run from the builder, held at its start.
unsafe fn preview(bw: &BwScr) {
    unsafe {
        if SESSION
            .lock()
            .as_ref()
            .is_none_or(|x| x.reference.is_none())
        {
            debug!("Sandbox session: preview: there is no reference run");
            return;
        }
        if !begin_run(bw, RunKind::Reference, None) {
            return;
        }
        if let Some(session) = SESSION.lock().as_mut() {
            session.preview = true;
            session.held_at = None;
        }
        mode::set(Mode::Watch);
        camera::set_following(true);
        pace::set_paused(bw, true);
    }
}

/// Whether the logic steps running are a seek's or the reference run's follow-through, whose frames
/// aren't shown.
pub(super) fn is_seeking() -> bool {
    SEEKING.load(Ordering::Relaxed)
}

/// Whether the builder is looking over the reference run.
pub(super) fn is_preview() -> bool {
    SESSION.lock().as_ref().is_some_and(|x| x.preview)
}

/// Takes `moments` as the moments of the run looked over in the builder, changed there.
pub(super) fn set_moments(moments: Vec<Moment>) {
    let mut guard = SESSION.lock();
    let Some(session) = guard.as_mut().filter(|x| x.preview) else {
        return;
    };
    session.content.moments = moments;
    // What the coaching noted of the moments before no longer lines up with them.
    let coach = Coach::new(&session.content.moments);
    for run in [session.reference.as_mut(), session.attempt.as_mut()]
        .into_iter()
        .flatten()
    {
        run.coach = coach.clone();
        for keyframe in &mut run.keyframes {
            keyframe.coach = coach.clone();
        }
    }
}

/// Tries the scenario from the start, a new attempt, at full speed.
unsafe fn try_now(bw: &BwScr) {
    unsafe {
        if !begin_run(bw, RunKind::Attempt, None) {
            return;
        }
        start_trying(bw);
    }
}

/// Runs the attempt begun at full speed, the world shown as the scenario has it.
unsafe fn start_trying(bw: &BwScr) {
    unsafe {
        mode::set(Mode::Try);
        pace::set_speed(bw, Speed::Normal);
        pace::set_paused(bw, false);
        let vision = SESSION.lock().as_ref().map(|x| x.content.vision);
        if let Some(vision) = vision {
            let revealed = vision == Vision::Revealed;
            if reveal::is_revealed() != revealed {
                reveal::set(bw, revealed);
            }
        }
    }
}

/// Has the other sides of a scenario taken from a replay play the replay's commands from the next
/// attempt on (`from_replay`), or hold still.
fn set_opponent(from_replay: bool) {
    let mut guard = SESSION.lock();
    let Some(session) = guard.as_mut() else {
        return;
    };
    let Some(cut) = session.cut.as_mut() else {
        return;
    };
    if cut.from_replay == from_replay {
        return;
    }
    cut.from_replay = from_replay;
    let mut scripts = match from_replay {
        true => cut.replay_scripts.clone(),
        false => Vec::new(),
    };
    scripts.extend(session.content.recorded.iter().cloned());
    session.content.replayed = match from_replay {
        true => cut
            .replay_scripts
            .iter()
            .filter_map(|x| x.side.map(|side| (side.player, side.then)))
            .collect(),
        false => Vec::new(),
    };
    session.scripts = scripts;
    info!(
        "Sandbox session: the other sides {} from the next attempt on",
        match from_replay {
            true => "play the replay",
            false => "hold still",
        }
    );
}

/// Asks the app to open the scenario taken from a replay as played by its next player, the
/// person's side played by the replay as the other sides are now. It opens as a scenario of its
/// own, never saved, even where this one was: the attempts kept of a saved scenario are all
/// played as its own player.
fn swap_sides() {
    let Some(launched) = scenario::launched_scenario() else {
        return;
    };
    let mut guard = SESSION.lock();
    let Some(cut) = guard.as_mut().and_then(|x| x.cut.as_mut()) else {
        return;
    };
    if cut.swapping {
        return;
    }
    let opponent = match cut.from_replay {
        true => ControlledBy::Replay,
        false => ControlledBy::HoldStill,
    };
    let Some(mut swapped) = practise::swapped(launched, 1, opponent) else {
        warn!("Sandbox session: the scenario can't be played as another side");
        return;
    };
    // The app gives it an id of its own as it opens it.
    swapped.id = String::new();
    cut.swapping = true;
    info!("Sandbox session: playing the scenario as its next player asked for");
    game_thread::send_game_msg_to_async(game_thread::GameThreadMessage::SandboxPractise(Box::new(
        crate::app_messages::SandboxPractise {
            scenario: Box::new(swapped),
        },
    )));
}

/// Puts the attempt being tried back to its last keyframe at least [`REWIND_FRAMES`] before the
/// frame it is on, dropping the commands given since, and tries on from there.
unsafe fn rewind(bw: &BwScr) {
    unsafe {
        let mut guard = SESSION.lock();
        let Some(session) = guard.as_mut() else {
            return;
        };
        let now = run_frame(bw, session);
        let Some(run) = session.attempt.as_mut().filter(|x| x.ended.is_none()) else {
            return;
        };
        let target = now.saturating_sub(REWIND_FRAMES);
        let Some(index) = run.keyframe_at_or_before(target) else {
            return;
        };
        let keyframe = &mut run.keyframes[index];
        if !state::put_back(bw, &mut keyframe.kept) {
            warn!("Sandbox session: rewind: the keyframe couldn't be put back");
            return;
        }
        let frame = keyframe.frame;
        let keyframe_hash = keyframe.hash.clone();
        run.judge = keyframe.judge.clone();
        run.coach = keyframe.coach.clone();
        run.driver = keyframe.driver.clone();
        run.rules = keyframe.rules.clone();
        run.keyframes.truncate(index + 1);
        run.commands.retain(|x| x.frame < frame);
        run.cursor = run.commands.len();
        run.progress.retain(|x| x.0 <= frame);
        run.camera.cut_after(frame);
        run.camera.note(frame, camera::view_centre(bw));
        drop(guard);
        keep_wanted_cheat_flags(bw);
        let state = hash(bw);
        info!(
            "Sandbox session: rewound the attempt from frame {now} to {frame}; state {state}, \
             the keyframe's {keyframe_hash}"
        );
        #[cfg(debug_assertions)]
        super::debug::note_run(
            RunKind::Attempt,
            "rewind",
            frame,
            &state,
            Some(keyframe_hash.as_str()),
        );
    }
}

/// Seeks the run of `kind` to its frame `to`, paused there: the keyframe at or before it put
/// back, and the frames after it simulated by [`run_seek`].
unsafe fn seek(bw: &BwScr, kind: RunKind, to: u32) {
    unsafe {
        let mut guard = SESSION.lock();
        let Some(session) = guard.as_mut() else {
            return;
        };
        let Some(run) = session.run_mut(kind) else {
            return;
        };
        let to = run.frames.map_or(to, |frames| to.min(frames));
        let Some(index) = run.keyframe_at_or_before(to) else {
            return;
        };
        let keyframe = &mut run.keyframes[index];
        if !state::put_back(bw, &mut keyframe.kept) {
            warn!("Sandbox session: seek: the keyframe couldn't be put back");
            return;
        }
        let from = keyframe.frame;
        run.judge = keyframe.judge.clone();
        run.coach = keyframe.coach.clone();
        run.rules = keyframe.rules.clone();
        // An attempt's playback of its opponents follows along as it is played back; the
        // reference run's, while it has one, runs on from where its follow-through got.
        if kind == RunKind::Attempt {
            run.driver = keyframe.driver.clone();
        }
        run.cursor = run.commands.partition_point(|x| x.frame < from);
        session.shown = Some(kind);
        session.held_at = None;
        session.seek = (to > from).then_some(Seek { kind, to });
        drop(guard);
        keep_wanted_cheat_flags(bw);
        reveal::after_restore(bw);
        pace::set_paused(bw, true);
        debug!("Sandbox session: seeking the {kind:?} run to frame {to} from keyframe {from}");
        if to == from {
            note_sought(bw, kind, to);
        }
    }
}

/// Notes where a seek got to. Watching sought to a moment's frame stops at the moment, as
/// reaching it does, except in the builder looking over the run, which never stops at one.
unsafe fn note_sought(bw: &BwScr, kind: RunKind, frame: u32) {
    unsafe {
        let held = match mode::mode() == Mode::Watch && !is_preview() {
            true => SESSION.lock().as_mut().and_then(|session| {
                session.held_at = moment_on(session, frame);
                session.held_at
            }),
            false => None,
        };
        if let Some(index) = held {
            show_moment(bw, index);
        }
        let state = hash(bw);
        info!("Sandbox session: sought the {kind:?} run to frame {frame}; state {state}");
        #[cfg(debug_assertions)]
        super::debug::note_run(kind, "seek", frame, &state, None);
        #[cfg(not(debug_assertions))]
        let _ = (kind, frame, state);
    }
}

/// Turns from the run reviewed to the other at the same frame, the camera kept where it is.
unsafe fn flip(bw: &BwScr) {
    unsafe {
        let (other, frame) = {
            let guard = SESSION.lock();
            let Some(session) = guard.as_ref() else {
                return;
            };
            let other = match session.shown {
                Some(RunKind::Attempt) if session.reference.is_some() => RunKind::Reference,
                Some(RunKind::Reference) if session.attempt.is_some() => RunKind::Attempt,
                _ => return,
            };
            (other, run_frame(bw, session))
        };
        // The person compares the two runs where they are looking.
        camera::set_following(false);
        seek(bw, other, frame);
    }
}

/// Tries on from the frame of the run shown: a new attempt holding the run's commands up to here,
/// its keyframes, and how its goals and moments stand.
unsafe fn try_from_here(bw: &BwScr) {
    unsafe {
        let mut guard = SESSION.lock();
        let Some(session) = guard.as_mut() else {
            return;
        };
        let now = run_frame(bw, session);
        let Some(run) = session.shown_run() else {
            return;
        };
        let scripts = &session.scripts;
        // The playback of the attempt's opponents from frame `frame` on: an attempt's own where it
        // was at a keyframe of it, otherwise one taking up the opponents' commands from there.
        let resumed = |frame: u32, of_attempt: Option<&Driver>| match run.kind {
            _ if scripts.is_empty() => None,
            RunKind::Attempt => of_attempt.cloned(),
            RunKind::Reference => Some(match frame {
                0 => Driver::new(scripts.clone()),
                frame => Driver::resumed_from(scripts.clone(), frame),
            }),
        };
        // Keyframes are kept states, cloned as they are.
        let keyframes: Vec<Keyframe> = run
            .keyframes
            .iter()
            .filter(|x| x.frame <= now)
            .map(|x| Keyframe {
                frame: x.frame,
                kept: x.kept.clone(),
                judge: x.judge.clone(),
                coach: x.coach.clone(),
                hash: x.hash.clone(),
                driver: resumed(x.frame, x.driver.as_ref()),
                rules: x.rules.clone(),
            })
            .collect();
        let attempt = Run {
            kind: RunKind::Attempt,
            seed: run.seed,
            commands: run.commands[..run.cursor].to_vec(),
            cursor: run.cursor,
            playback: false,
            keyframes,
            interval: run.interval,
            judge: run.judge.clone(),
            coach: run.coach.clone(),
            progress: run
                .progress
                .iter()
                .filter(|x| x.0 <= now)
                .cloned()
                .collect(),
            frames: None,
            ended: None,
            start_hash: run.start_hash.clone(),
            camera: {
                let mut track = run.camera.clone();
                track.cut_after(now);
                track
            },
            // An attempt's playback followed along as it played back carries on exactly from
            // where it had got; otherwise the opponents' commands are taken up from here.
            driver: match (run.kind, &run.driver) {
                _ if scripts.is_empty() => None,
                (RunKind::Attempt, Some(driver)) => Some(driver.clone()),
                _ => Some(Driver::resumed_from(scripts.clone(), now)),
            },
            // Followed as the run played, they carry on exactly from where they had got.
            rules: run.rules.clone(),
        };
        let from = run.kind;
        session.attempt = Some(attempt);
        session.attempts += 1;
        session.shown = Some(RunKind::Attempt);
        session.held_at = None;
        session.hinted = vec![false; session.content.moments.len()];
        drop(guard);
        info!("Sandbox session: trying on from frame {now} of the {from:?} run");
        #[cfg(debug_assertions)]
        super::debug::note_run(RunKind::Attempt, "tryFromHere", now, &hash(bw), None);
        start_trying(bw);
    }
}

/// Ends the attempt being tried on `frame` of it, and reviews it from where it ended.
unsafe fn end_attempt(bw: &BwScr, outcome: AttemptOutcome, frame: u32) {
    unsafe {
        let state = hash(bw);
        let mut guard = SESSION.lock();
        let Some(session) = guard.as_mut() else {
            return;
        };
        let builder = session.builder.is_some();
        let Some(run) = session.attempt.as_mut().filter(|x| x.ended.is_none()) else {
            return;
        };
        run.judge.stop(frame);
        let level = level_reached(
            session.content.levels.as_ref(),
            outcome,
            run.judge.tally(),
            frame,
        );
        let new_best = match (&session.content.levels, level) {
            (Some(levels), Some(level)) => beats(levels, session.best, level),
            _ => false,
        };
        let tally = run.judge.tally();
        let ended = Ended {
            outcome,
            frame,
            events: run.judge.events().to_vec(),
            moments: run.coach.results(),
            level,
            new_best,
        };
        run.frames = Some(frame);
        run.playback = true;
        // Kept, where its playback of the opponents had got: reviewed, the attempt plays back the
        // commands it gave, the playback following along to stand where it stood at each frame.
        if let Some(driver) = &run.driver {
            info!("Sandbox session: attempt ended: {}", driver.summary());
            #[cfg(debug_assertions)]
            super::debug::note_playback(
                RunKind::Attempt,
                frame,
                &state,
                driver.counts(),
                driver.handed_over(),
            );
        }
        if !run.rules.is_empty() {
            info!(
                "Sandbox session: attempt ended: rules: {}",
                run.rules.summary()
            );
            #[cfg(debug_assertions)]
            super::debug::note_rules(RunKind::Attempt, frame, &state, run.rules.counts());
        }
        run.cursor = run.commands.len();
        let attempt = ScenarioAttempt {
            seed: run.seed,
            frames: frame,
            outcome,
            commands: scenario_commands(&run.commands, launched_player_index),
            moments: ended.moments.clone(),
            events: ended.events.clone(),
            camera: run.camera.0.clone(),
            level,
        };
        run.ended = Some(ended);
        if let (Some(levels), Some(level), true) = (&session.content.levels, level, new_best) {
            session.best = Some(ScenarioBest {
                headline: levels.headline,
                value: level.value,
                tier: level.tier,
                mmr: level.mmr,
                earlier: false,
            });
        }
        session.history.push(AttemptSummary {
            outcome,
            frames: frame,
            moments: attempt.moments.clone(),
        });
        let number = session.attempts;
        drop(guard);
        // A pass of the author's is a run the scenario's bars can be spaced from.
        if builder && outcome == AttemptOutcome::Passed {
            authoring::note_author_run(authoring::AuthorRun {
                tally,
                source: authoring::RunSource::Try,
            });
        }
        mode::set(Mode::Review);
        pace::set_paused(bw, true);
        camera::set_following(true);
        info!(
            "Sandbox session: attempt {number} {outcome:?} at frame {frame}: {} commands, events \
             {:?}, moments {:?}, level {:?} (best: {new_best}); state {state}",
            attempt.commands.len(),
            attempt.events,
            attempt.moments,
            attempt.level,
        );
        #[cfg(debug_assertions)]
        super::debug::note_run(RunKind::Attempt, "end", frame, &state, None);
        #[cfg(debug_assertions)]
        super::debug::note_attempt(&attempt);
        // An attempt at a setup changed in the builder isn't one of the saved scenario's, and one
        // never saved keeps none.
        if !builder
            && !scenario::launched_unsaved()
            && let Some(scenario) = scenario::launched_scenario()
        {
            game_thread::send_game_msg_to_async(game_thread::GameThreadMessage::SandboxAttempt(
                Box::new(crate::app_messages::SandboxAttemptRecord {
                    scenario_id: scenario.id.clone(),
                    scenario_updated_at: scenario.updated_at.clone(),
                    attempt,
                }),
            ));
        }
    }
}

/// Runs the commands of the run shown that are due at the frame the world is on, when they are
/// played back. Runs between steps, once the person's own actions are carried out.
pub(super) unsafe fn before_step(bw: &BwScr) {
    unsafe {
        if mode::mode() == Mode::Run {
            drive_play(bw);
            drive_play_rules(bw);
        }
        // The commands of the players played back in a run: in an attempt run now and kept with
        // it, in the reference run made from a replay kept by it as its own as they run. An attempt
        // played back runs the commands it kept, its playback following along with them below.
        let taken = {
            let mut guard = SESSION.lock();
            let Some(session) = guard.as_mut() else {
                return;
            };
            let frame = run_frame(bw, session);
            let person = session.person;
            session
                .shown_run_mut()
                .filter(|run| !(run.kind == RunKind::Attempt && run.playback))
                .and_then(|run| Some((run.kind, run.driver.take()?, frame, person)))
        };
        if let Some((kind, mut driver, frame, person)) = taken {
            let mut driven = Vec::new();
            let handed_over = driver.drive(bw, frame, &mut |player, bytes| {
                if let Err(e) = orders::run_commands(bw, player, bytes) {
                    debug!(
                        "Sandbox session: couldn't play back the command {bytes:x?} as player \
                         {player}: {e:?}"
                    );
                }
                driven.push(Command {
                    frame,
                    player,
                    bytes: bytes.to_vec(),
                });
            });
            tell_handed_over(bw, &handed_over);
            let mut guard = SESSION.lock();
            if let Some(session) = guard.as_mut() {
                let moments = session.content.moments.clone();
                if let Some(run) = session.run_mut(kind) {
                    run.driver = Some(driver);
                    for command in &driven {
                        if run.playback && command.player == person {
                            run.coach
                                .note_command(&moments, command.frame, &command.bytes);
                        }
                    }
                    // They ran after the frame's commands of the person's, and go after them.
                    run.commands.extend(driven);
                    run.cursor = run.commands.len();
                }
            }
        }
        // The orders of the sides following rules in an attempt being tried, given now and kept
        // with it after the rest of the frame's.
        let taken = {
            let mut guard = SESSION.lock();
            let Some(session) = guard.as_mut() else {
                return;
            };
            let frame = run_frame(bw, session);
            session
                .shown_run_mut()
                .filter(|x| !x.playback && x.ended.is_none() && !x.rules.is_empty())
                .map(|run| (std::mem::take(&mut run.rules), frame))
        };
        if let Some((mut rules, frame)) = taken {
            let mut given = Vec::new();
            rules::drive(bw, &mut rules, frame, &mut |player, bytes| {
                if let Err(e) = orders::run_commands(bw, player, bytes) {
                    debug!(
                        "Sandbox session: couldn't give the rules' command {bytes:x?} as player                          {player}: {e:?}"
                    );
                }
                given.push(Command {
                    frame,
                    player,
                    bytes: bytes.to_vec(),
                });
            });
            let mut guard = SESSION.lock();
            if let Some(run) = guard.as_mut().and_then(|x| x.run_mut(RunKind::Attempt)) {
                run.rules = rules;
                run.commands.extend(given);
                run.cursor = run.commands.len();
            }
        }
        let (due, follower, frame) = {
            let mut guard = SESSION.lock();
            let Some(session) = guard.as_mut() else {
                return;
            };
            let frame = run_frame(bw, session);
            let Some(run) = session.shown_run_mut().filter(|x| x.playback) else {
                return;
            };
            // The rules decide what they did as the run was played, before the frame's commands
            // they gave run again.
            rules::follow(bw, &mut run.rules, frame);
            let first = run.cursor;
            while run
                .commands
                .get(run.cursor)
                .is_some_and(|x| x.frame <= frame)
            {
                run.cursor += 1;
            }
            let follower = match run.kind {
                RunKind::Attempt => run.driver.take(),
                RunKind::Reference => None,
            };
            (run.commands[first..run.cursor].to_vec(), follower, frame)
        };
        let Some(mut follower) = follower else {
            for command in &due {
                play_back(bw, command);
            }
            return;
        };
        // An attempt's playback of its opponents follows along as the commands it gave run again,
        // so that it stands where it stood as the attempt was made at every frame of it.
        let mut commands = FrameCommands::new(
            due.iter().map(|x| (x.player, x.bytes.clone())).collect(),
            follower.side_players(),
        );
        for at in commands.before_playback() {
            play_back(bw, &due[at]);
        }
        let handed_over = follower.drive(bw, frame, &mut |player, bytes| {
            if let Some(at) = commands.take(player, bytes) {
                play_back(bw, &due[at]);
            }
        });
        let rest = commands.rest();
        for at in rest.clone() {
            play_back(bw, &due[at]);
        }
        let lost = commands.lost(rest);
        if lost {
            warn!(
                "Sandbox session: the attempt's playback of its opponents no longer gives the \
                 commands it kept at frame {frame}; trying on from past here takes the commands up \
                 afresh"
            );
            #[cfg(debug_assertions)]
            super::debug::note_run(RunKind::Attempt, "playbackLost", frame, &hash(bw), None);
        } else if mode::mode() == Mode::Review {
            tell_handed_over(bw, &handed_over);
        }
        let mut guard = SESSION.lock();
        if let Some(run) = guard.as_mut().and_then(|x| x.run_mut(RunKind::Attempt))
            && run.playback
        {
            run.driver = (!lost).then_some(follower);
        }
    }
}

/// Runs `command`, kept with the run shown, again.
unsafe fn play_back(bw: &BwScr, command: &Command) {
    unsafe {
        if let Err(e) = orders::run_commands(bw, command.player, &command.bytes) {
            warn!(
                "Sandbox session: couldn't play back command {:x?} as player {}: {e:?}",
                command.bytes, command.player
            );
        }
        let mut guard = SESSION.lock();
        if let Some(session) = guard.as_mut()
            && command.player == session.person
        {
            let moments = session.content.moments.clone();
            if let Some(run) = session.shown_run_mut() {
                run.coach
                    .note_command(&moments, command.frame, &command.bytes);
            }
        }
    }
}

/// Tells the person that the sides of the game players `players`, played from the replay, stopped
/// following it, the run having drifted too far from the replay's for their commands to make
/// sense. Said in the game's own messages, and not in the steps of a seek, which the person doesn't
/// see.
unsafe fn tell_handed_over(bw: &BwScr, players: &[u8]) {
    if players.is_empty() || SEEKING.load(Ordering::Relaxed) {
        return;
    }
    let races: Vec<Race> = {
        let guard = SESSION.lock();
        let Some(cut) = guard.as_ref().and_then(|x| x.cut.as_ref()) else {
            return;
        };
        players
            .iter()
            .filter_map(|player| cut.players.iter().find(|x| x.0 == *player).map(|x| x.1))
            .collect()
    };
    for race in races {
        let text = overlay_ui::sandbox::handed_over_notice(match race {
            Race::Zerg => overlay_ui::observer::RaceView::Zerg,
            Race::Terran => overlay_ui::observer::RaceView::Terran,
            Race::Protoss => overlay_ui::observer::RaceView::Protoss,
        });
        info!("Sandbox session: told the person: {text}");
        if let Ok(text) = CString::new(text) {
            bw.print_text(&text);
        }
    }
}

/// Plays back the recorded sides' orders due as the game runs from the setup, keeping them with the
/// reference run being recorded, if one is.
unsafe fn drive_play(bw: &BwScr) {
    unsafe {
        let Some((start_frame, mut driver)) = PLAY_DRIVER.lock().take() else {
            return;
        };
        let frame = bw
            .rollback_frame_count()
            .unwrap_or(0)
            .saturating_sub(start_frame);
        driver.drive(bw, frame, &mut |player, bytes| {
            if let Err(e) = orders::run_commands(bw, player, bytes) {
                debug!(
                    "Sandbox session: couldn't play back the command {bytes:x?} as player \
                     {player}: {e:?}"
                );
            }
            if let Some(recording) = RECORDING.lock().as_mut() {
                recording.note(bw, player, bytes, frame);
            }
        });
        let mut guard = PLAY_DRIVER.lock();
        if guard.is_none() {
            *guard = Some((start_frame, driver));
        }
    }
}

/// Gives the orders of the sides following rules due as the game runs from the setup, keeping them
/// with the reference run being recorded, if one is.
unsafe fn drive_play_rules(bw: &BwScr) {
    unsafe {
        let Some((start_frame, mut rules)) = PLAY_RULES.lock().take() else {
            return;
        };
        let frame = bw
            .rollback_frame_count()
            .unwrap_or(0)
            .saturating_sub(start_frame);
        rules::drive(bw, &mut rules, frame, &mut |player, bytes| {
            if let Err(e) = orders::run_commands(bw, player, bytes) {
                debug!(
                    "Sandbox session: couldn't give the rules' command {bytes:x?} as player                      {player}: {e:?}"
                );
            }
            if let Some(recording) = RECORDING.lock().as_mut() {
                recording.note(bw, player, bytes, frame);
            }
        });
        let mut guard = PLAY_RULES.lock();
        if guard.is_none() {
            *guard = Some((start_frame, rules));
        }
    }
}

/// Starts playing back the recorded sides' orders, as the game leaves the setup.
pub(super) unsafe fn start_play(bw: &BwScr) {
    let authored = authoring::current();
    let scripts = authored
        .as_ref()
        .map(|x| x.recorded_scripts())
        .unwrap_or_default();
    let rule_sides = match &authored {
        Some(x) => unsafe { x.rule_sides(bw) },
        None => Vec::new(),
    };
    let frame = unsafe { bw.rollback_frame_count() }.unwrap_or(0);
    *PLAY_DRIVER.lock() = (!scripts.is_empty()).then(|| (frame, Driver::new(scripts)));
    *PLAY_RULES.lock() = (!rule_sides.is_empty()).then(|| (frame, Rules::new(&rule_sides)));
}

/// Stops playing back the recorded sides' orders, as the game goes back to the setup.
pub(super) unsafe fn stop_play(bw: &BwScr) {
    if let Some((start_frame, rules)) = PLAY_RULES.lock().take() {
        info!(
            "Sandbox session: the run from the setup ended: rules: {}",
            rules.summary()
        );
        #[cfg(debug_assertions)]
        unsafe {
            let frame = bw.rollback_frame_count().unwrap_or(0);
            super::debug::note_rules(
                RunKind::Reference,
                frame.saturating_sub(start_frame),
                &hash(bw),
                rules.counts(),
            );
        }
        #[cfg(not(debug_assertions))]
        let _ = start_frame;
    }
    let Some((start_frame, driver)) = PLAY_DRIVER.lock().take() else {
        return;
    };
    info!(
        "Sandbox session: the run from the setup ended: {}",
        driver.summary()
    );
    #[cfg(debug_assertions)]
    unsafe {
        let frame = bw.rollback_frame_count().unwrap_or(0);
        super::debug::note_playback(
            RunKind::Reference,
            frame.saturating_sub(start_frame),
            &hash(bw),
            driver.counts(),
            driver.handed_over(),
        );
    }
    #[cfg(not(debug_assertions))]
    let _ = (bw, start_frame);
}

impl Recording {
    /// The recording each side the author gave orders to has from the take, of `frames` frames:
    /// every command given as it, those played back before the author took it over included.
    fn side_recordings(&self, frames: u32) -> Vec<(u8, authoring::Recording)> {
        self.ordered
            .iter()
            .map(|&player| {
                let commands = self
                    .commands
                    .iter()
                    .zip(&self.units)
                    .filter(|x| x.0.player == player)
                    .map(|(command, units)| playback::ScriptCommand {
                        frame: command.frame,
                        player,
                        bytes: command.bytes.clone(),
                        units: units.clone(),
                    })
                    .collect();
                let recording = authoring::Recording {
                    frames: frames.max(1),
                    // The take's own units, which have their tags in this game.
                    start: self.start_units.iter().map(|&x| (x, x)).collect(),
                    state: self
                        .start_states
                        .iter()
                        .find(|x| x.0 == player)
                        .map(|x| x.1.clone())
                        .unwrap_or_default(),
                    commands,
                };
                (player, recording)
            })
            .collect()
    }

    /// Whether the take leaves the reference run as it was: it gave orders to other sides only,
    /// none to the person `person`, so it records their orders alone.
    fn keeps_reference(&self, person: Option<u8>) -> bool {
        let person_ordered = self
            .commands
            .iter()
            .any(|x| Some(x.player) == person && playback::is_order(&x.bytes));
        !self.ordered.is_empty() && !person_ordered
    }

    /// Keeps `command`, just run as `player` at frame `frame` of the take.
    unsafe fn note(&mut self, bw: &BwScr, player: u8, command: &[u8], frame: u32) {
        self.commands.push(Command {
            frame,
            player,
            bytes: command.to_vec(),
        });
        self.units.push(unsafe {
            playback::units_named(bw, command, |owner| (owner < 8).then_some(owner))
        });
    }
}

/// Keeps `command`, just run as `player`, with the attempt being tried or the reference run being
/// recorded, at the frame of the run it ran at.
pub(super) unsafe fn note_command(bw: &BwScr, player: u8, command: &[u8]) {
    unsafe {
        let frame = bw.rollback_frame_count().unwrap_or(0);
        if let Some(recording) = RECORDING.lock().as_mut() {
            let at = frame.saturating_sub(recording.start_frame);
            recording.note(bw, player, command, at);
            // The author takes a computer player's side over with the first order they give it:
            // whatever it had recorded stops playing back.
            let person = control::person(bw);
            if Some(player) != person
                && playback::is_order(command)
                && !recording.ordered.contains(&player)
            {
                recording.ordered.push(player);
                if let Some((_, driver)) = PLAY_DRIVER.lock().as_mut() {
                    driver.release(player);
                }
                if let Some((_, rules)) = PLAY_RULES.lock().as_mut() {
                    rules.release(player);
                }
                info!("Sandbox session: recording: the author took over player {player}");
            }
            return;
        }
        let mut guard = SESSION.lock();
        let Some(session) = guard.as_mut() else {
            return;
        };
        if session.shown != Some(RunKind::Attempt) {
            return;
        }
        let frame = frame.saturating_sub(session.start_frame);
        let person = session.person;
        let moments = session.content.moments.clone();
        let Some(run) = session
            .attempt
            .as_mut()
            .filter(|x| x.ended.is_none() && !x.playback)
        else {
            return;
        };
        run.commands.push(Command {
            frame,
            player,
            bytes: command.to_vec(),
        });
        run.cursor = run.commands.len();
        if player == person {
            run.coach.note_command(&moments, frame, command);
        }
    }
}

/// Follows the run shown once a logic step has run: its goals and moments, its keyframes, the end
/// of an attempt, and where watching and reviewing stop.
pub(super) unsafe fn after_step(bw: &BwScr) {
    unsafe {
        if let Some(recording) = RECORDING.lock().as_mut() {
            let frame = bw
                .rollback_frame_count()
                .unwrap_or(0)
                .saturating_sub(recording.start_frame);
            recording.camera.note(frame, camera::view_centre(bw));
            if let Some((judge, goals)) = recording.judge.as_mut() {
                judge.follow(bw, goals, frame);
            }
        }
        let mut run_end = None;
        let mut ended_attempt = None;
        let mut held_now = None;
        let mut reference_run = None;
        {
            let mut guard = SESSION.lock();
            let Some(session) = guard.as_mut() else {
                return;
            };
            let Some(kind) = session.shown else {
                return;
            };
            let frame = run_frame(bw, session);
            let goals = session.content.goals.clone();
            let moments = session.content.moments.clone();
            let levels = session.content.levels;
            let from_builder = session.builder.is_some();
            let current = mode::mode();
            let Some(run) = session.run_mut(kind) else {
                return;
            };
            if run.judge.follow(bw, &goals, frame) {
                let progress = run.judge.progress();
                let tally = run.judge.tally();
                if run.playback {
                    // A run played back from kept commands goes the same way every time: what was
                    // noted past this frame stays true, so the other run can be compared with it
                    // at any frame.
                    let at = run.progress.partition_point(|x| x.0 < frame);
                    match run.progress.get_mut(at) {
                        Some(noted) if noted.0 == frame => {
                            noted.1 = progress;
                            noted.2 = tally;
                        }
                        _ => run.progress.insert(at, (frame, progress, tally)),
                    }
                } else {
                    run.progress.retain(|x| x.0 < frame);
                    run.progress.push((frame, progress, tally));
                }
            }
            run.coach.after_step(&moments, frame);
            if !run.playback && run.ended.is_none() && current == Mode::Try {
                run.camera.note(frame, camera::view_centre(bw));
            }
            let last_keyframe = run.keyframes.last().map_or(0, |x| x.frame);
            if frame.is_multiple_of(run.interval) && frame > last_keyframe {
                let hash = hash(bw);
                if let Some(kept) = state::capture(bw) {
                    run.keyframes.push(Keyframe {
                        frame,
                        kept,
                        judge: run.judge.clone(),
                        coach: run.coach.clone(),
                        hash,
                        driver: match kind {
                            RunKind::Attempt => run.driver.clone(),
                            RunKind::Reference => None,
                        },
                        rules: run.rules.clone(),
                    });
                    run.thin_keyframes();
                }
            }
            #[cfg(debug_assertions)]
            if kind == RunKind::Reference {
                super::debug::note_reference_frame(frame, &hash(bw));
            }
            #[cfg(debug_assertions)]
            practise::note_run_frame(bw, run_kind_name(kind), frame);
            let at_end = run.frames.is_some_and(|x| frame >= x);
            match kind {
                RunKind::Reference if run.frames == Some(frame) => {
                    let state = hash(bw);
                    if run.ended.is_none() {
                        run.judge.stop(frame);
                        let (outcome, ended_on) = run
                            .judge
                            .outcome()
                            .unwrap_or((AttemptOutcome::Stopped, frame));
                        let tally = run.judge.tally();
                        run.ended = Some(Ended {
                            outcome,
                            frame,
                            events: run.judge.events().to_vec(),
                            moments: run.coach.results(),
                            level: level_reached(levels.as_ref(), outcome, tally, ended_on),
                            new_best: false,
                        });
                        if outcome == AttemptOutcome::Passed && from_builder {
                            reference_run = Some(tally);
                        }
                    }
                    // Followed through, it keeps the commands of the replay it was made from.
                    if let Some(driver) = run.driver.take() {
                        info!("Sandbox session: reference run ended: {}", driver.summary());
                    }
                    #[cfg(debug_assertions)]
                    if !run.rules.is_empty() {
                        super::debug::note_rules(kind, frame, &state, run.rules.counts());
                    }
                    info!(
                        "Sandbox session: the reference run reached its end, frame {frame}, in \
                         {current:?}: {:?}; state {state}",
                        run.ended.as_ref().map(|x| (x.outcome, &x.events)),
                    );
                    run_end = Some((kind, frame, state));
                }
                RunKind::Reference => (),
                RunKind::Attempt => {
                    if current == Mode::Try
                        && run.ended.is_none()
                        && let Some((outcome, at)) = run.judge.outcome()
                    {
                        ended_attempt = Some((outcome, at));
                    }
                    // An attempt reviewed is played back to where it ended.
                    if current == Mode::Review
                        && run.frames == Some(frame)
                        && !SEEKING.load(Ordering::Relaxed)
                    {
                        let state = hash(bw);
                        info!(
                            "Sandbox session: the attempt played back reached its end, frame \
                             {frame}; state {state}"
                        );
                        run_end = Some((kind, frame, state));
                    }
                }
            }
            if !SEEKING.load(Ordering::Relaxed) {
                match current {
                    Mode::Watch => {
                        if at_end {
                            pace::set_paused(bw, true);
                        } else if !session.preview
                            && let Some(index) = moment_on(session, frame)
                        {
                            session.held_at = Some(index);
                            held_now = Some(index);
                            pace::set_paused(bw, true);
                        }
                    }
                    Mode::Review if at_end => pace::set_paused(bw, true),
                    _ => (),
                }
            }
        }
        #[cfg(debug_assertions)]
        if let Some((kind, frame, state)) = &run_end {
            super::debug::note_run(*kind, "end", *frame, state, None);
        }
        #[cfg(not(debug_assertions))]
        let _ = run_end;
        if let Some(index) = held_now {
            show_moment(bw, index);
        }
        if let Some(tally) = reference_run {
            authoring::note_author_run(authoring::AuthorRun {
                tally,
                source: authoring::RunSource::Reference,
            });
        }
        if let Some((outcome, frame)) = ended_attempt {
            end_attempt(bw, outcome, frame);
        }
    }
}

/// Brings the marks of moment `index` into view, if they are off screen.
unsafe fn show_moment(bw: &BwScr, index: usize) {
    unsafe {
        let points: Vec<(i32, i32)> = {
            let guard = SESSION.lock();
            let Some(moment) = guard.as_ref().and_then(|x| x.content.moments.get(index)) else {
                return;
            };
            moment
                .marks
                .iter()
                .flat_map(|mark| match mark {
                    Mark::Move { from, to } => from.iter().copied().chain([*to]).collect(),
                    Mark::Path { points } => points.clone(),
                    Mark::Ring { units } => units
                        .iter()
                        .filter_map(|x| {
                            let unit = x.unit(bw)?;
                            let position = match unit.in_transport() {
                                true => unit.related()?.position(),
                                false => unit.position(),
                            };
                            Some((i32::from(position.x), i32::from(position.y)))
                        })
                        .collect(),
                    Mark::Key { .. } => Vec::new(),
                })
                .collect()
        };
        camera::bring_into_view(bw, &points);
    }
}

/// Moves the view after the run watched or reviewed, while the person has it follow the run.
/// Runs between steps, paused or not.
pub(super) unsafe fn follow_camera(bw: &BwScr) {
    if SEEKING.load(Ordering::Relaxed) || !matches!(mode::mode(), Mode::Watch | Mode::Review) {
        return;
    }
    unsafe {
        let guard = SESSION.lock();
        let Some(session) = guard.as_ref() else {
            return;
        };
        let Some(run) = session.shown_run() else {
            return;
        };
        camera::follow(
            bw,
            &run.camera,
            run_frame(bw, session),
            session.held_at.is_some(),
        );
    }
}

/// Runs a seek's logic steps with `step`, which runs one, until the run is at the frame sought.
/// Returns the last step's return value, or `None` with no seek due.
///
/// Must run between logic steps, from the game loop's call for one.
pub(super) unsafe fn run_seek(bw: &BwScr, step: &mut impl FnMut() -> usize) -> Option<usize> {
    unsafe {
        let seek = SESSION.lock().as_mut()?.seek.take()?;
        let kind = seek.kind;
        let started = std::time::Instant::now();
        SEEKING.store(true, Ordering::Relaxed);
        let mut ret = 0;
        let mut steps = 0;
        loop {
            let frame = SESSION
                .lock()
                .as_ref()
                .map_or(seek.to, |x| run_frame(bw, x));
            if frame >= seek.to || steps >= MAX_SEEK_STEPS {
                break;
            }
            ret = step();
            steps += 1;
            let after = SESSION
                .lock()
                .as_ref()
                .map_or(seek.to, |x| run_frame(bw, x));
            if after == frame {
                // Nothing simulated, as when the game is paused by its own pause command.
                break;
            }
        }
        SEEKING.store(false, Ordering::Relaxed);
        let frame = SESSION.lock().as_ref().map_or(0, |x| run_frame(bw, x));
        debug!(
            "Sandbox session: ran {steps} steps of the {kind:?} run to frame {frame} in {:.1} ms",
            started.elapsed().as_secs_f64() * 1000.0
        );
        note_sought(bw, kind, frame);
        Some(ret)
    }
}

/// Follows the reference run on through a stretch of it, as long as [`FOLLOW_BUDGET`] allows, while
/// the world is held still: on the scenario's start, or on an attempt reviewed. The world is taken
/// to where the follow-through had got to, the steps run with `step`, the state they reach kept,
/// and the position shown put back. Returns the last step's return value, or `None` when nothing
/// was due.
///
/// Must run between logic steps, from the game loop's call for one, once the person's requests
/// have been carried out; requests made meanwhile wait for the next call.
pub(super) unsafe fn follow_on(bw: &BwScr, step: &mut impl FnMut() -> usize) -> Option<usize> {
    unsafe {
        let mode = mode::mode();
        if !matches!(mode, Mode::Opening | Mode::Review) || !pace::panel().1 {
            return None;
        }
        let began = Instant::now();
        let (at, to, shown, held_at) = {
            let mut guard = SESSION.lock();
            let session = guard.as_mut()?;
            let follow = session.follow.as_mut()?;
            let to = session
                .reference
                .as_ref()
                .and_then(|x| x.frames)
                .unwrap_or(0);
            (follow.at.take(), to, session.shown, session.held_at)
        };
        // What the world shows, put back once the stretch has run: the start while it is held on
        // it, the attempt reviewed as it stands otherwise.
        let showing = match mode {
            Mode::Opening => None,
            _ => {
                let Some(kept) = state::capture(bw) else {
                    warn!("Sandbox session: the position reviewed can't be kept to follow on");
                    if let Some(follow) = SESSION.lock().as_mut().and_then(|x| x.follow.as_mut()) {
                        follow.at = at;
                    }
                    return None;
                };
                Some(kept)
            }
        };
        let resumed = match at {
            None => begin_run(bw, RunKind::Reference, None),
            Some((mut kept, kept_hash)) => {
                let put_back = state::put_back(bw, &mut kept);
                if put_back {
                    keep_wanted_cheat_flags(bw);
                    reveal::after_restore(bw);
                    if let Some(session) = SESSION.lock().as_mut() {
                        session.shown = Some(RunKind::Reference);
                        session.held_at = None;
                    }
                    let now = hash(bw);
                    if now != kept_hash {
                        warn!(
                            "Sandbox session: the reference run's follow-through came back at \
                             frame {} hashing {now}, not {kept_hash}",
                            kept.frame()
                        );
                    }
                }
                put_back
            }
        };
        let mut ret = None;
        let mut steps = 0;
        let mut done = !resumed;
        if resumed {
            SEEKING.store(true, Ordering::Relaxed);
            loop {
                let frame = SESSION.lock().as_ref().map_or(to, |x| run_frame(bw, x));
                if frame >= to {
                    done = true;
                    break;
                }
                if steps > 0 && began.elapsed() >= FOLLOW_BUDGET {
                    break;
                }
                ret = Some(step());
                steps += 1;
                let after = SESSION.lock().as_ref().map_or(to, |x| run_frame(bw, x));
                if after == frame {
                    // Nothing simulated, as when the game is paused by its own pause command: the
                    // next call tries again.
                    break;
                }
            }
            SEEKING.store(false, Ordering::Relaxed);
        }
        let frame = SESSION.lock().as_ref().map_or(0, |x| run_frame(bw, x));
        let reached = hash(bw);
        let at = match done {
            true => None,
            false => state::capture(bw).map(|kept| (kept, reached.clone())),
        };
        if !done && at.is_none() {
            warn!(
                "Sandbox session: the reference run's follow-through can't be kept at frame \
                 {frame}; it ends there"
            );
            done = true;
        }
        match showing {
            None => back_to_start(bw),
            Some(mut kept) => {
                if state::put_back(bw, &mut kept) {
                    keep_wanted_cheat_flags(bw);
                    reveal::after_restore(bw);
                }
                if let Some(session) = SESSION.lock().as_mut() {
                    session.shown = shown;
                    session.held_at = held_at;
                }
            }
        }
        let then = {
            let mut guard = SESSION.lock();
            let session = guard.as_mut()?;
            let follow = session.follow.as_mut()?;
            follow.calls += 1;
            follow.steps += steps;
            follow.busy += began.elapsed();
            follow.frame = frame;
            follow.at = at;
            match done {
                true => session.follow.take().map(|follow| {
                    info!(
                        "Sandbox session: followed the reference run through to frame {frame} in \
                         {} calls of the game loop, {} steps in {:.1} ms over {:.1} ms; state \
                         {reached}",
                        follow.calls,
                        follow.steps,
                        follow.busy.as_secs_f64() * 1000.0,
                        follow.began.elapsed().as_secs_f64() * 1000.0,
                    );
                    follow.then
                }),
                false => None,
            }
        };
        #[cfg(debug_assertions)]
        super::debug::note_frame(bw);
        // The loop calls again as soon as it has drawn, for the next stretch.
        pace::call_again_soon(bw);
        if let Some(then) = then.flatten() {
            ask(bw, then);
        }
        ret
    }
}

/// Holds the world still on the start, no run shown, until the person asks for something.
unsafe fn hold_at_start(bw: &BwScr) {
    unsafe {
        back_to_start(bw);
        mode::set(Mode::Opening);
        pace::set_paused(bw, true);
    }
}

/// Puts the start back, no run shown, as the session opened.
unsafe fn back_to_start(bw: &BwScr) {
    unsafe {
        let mut guard = SESSION.lock();
        let Some(session) = guard.as_mut() else {
            return;
        };
        if !state::put_back(bw, &mut session.start) {
            warn!("Sandbox session: the start couldn't be put back");
            return;
        }
        session.shown = None;
        let reference = session
            .reference
            .as_ref()
            .map(|x| (x.seed, x.start_hash.clone()));
        drop(guard);
        keep_wanted_cheat_flags(bw);
        reveal::after_restore(bw);
        // The start as every run of the reference starts from it.
        if let Some((seed, _)) = reference {
            seed_rng(bw, seed);
        }
    }
}

/// Whether the person may set the speed: not while trying.
pub(super) fn can_set_speed() -> bool {
    mode::mode() != Mode::Try
}

/// Whether the person may pause and resume: while running from the setup, and while watching or
/// reviewing.
pub(super) fn can_pause() -> bool {
    matches!(mode::mode(), Mode::Run | Mode::Watch | Mode::Review)
}

/// Whether the person may reveal the map or hide it again: not while trying.
pub(super) fn can_reveal() -> bool {
    !matches!(mode::mode(), Mode::Try | Mode::Opening)
}

/// Whether a recording waits on the setup being rebuilt.
static RECORD_AFTER_REBUILD: AtomicBool = AtomicBool::new(false);

/// Starts recording the reference run: goes back to the setup and runs from it, with the synced RNG
/// seeded from the scenario's seed and the person's commands kept.
///
/// A run plays back the same only from the position it was recorded from, and a game started from
/// the saved scenario opens on the position its rebuild and settle make of it, which an edited one
/// isn't. So an edited setup is first rebuilt in the game the way such a game rebuilds it (see
/// [`scenario::ask_rebuild`]), and the run recorded from there. A game not started from a scenario
/// has no state to rebuild one from, and records nothing.
pub(super) unsafe fn record(bw: &BwScr) {
    unsafe {
        if is_recording() {
            return;
        }
        if !scenario::can_rebuild() {
            debug!("Sandbox session: record: the game wasn't started from a scenario");
            return;
        }
        mode::back_to_setup(bw);
        if mode::mode() != Mode::Setup {
            debug!("Sandbox session: record: not on the setup");
            return;
        }
        if !scenario::is_as_opened(bw) {
            control::release(bw);
            if scenario::ask_rebuild(bw) {
                RECORD_AFTER_REBUILD.store(true, Ordering::Relaxed);
            } else {
                warn!("Sandbox session: record: the setup couldn't be rebuilt");
            }
            return;
        }
        start_recording(bw);
    }
}

/// Takes the position the setup was rebuilt to as the setup, with what the builder made
/// of it read again the way a game opened on it reads it, and starts the recording that waited on
/// it.
pub(super) unsafe fn after_rebuild(bw: &BwScr) {
    unsafe {
        authoring::read_again(bw);
        #[cfg(debug_assertions)]
        super::debug::note_run(RunKind::Reference, "rebuilt", 0, &hash(bw), None);
        if RECORD_AFTER_REBUILD.swap(false, Ordering::Relaxed) {
            start_recording(bw);
        }
    }
}

/// Starts recording on the position the game is on.
unsafe fn start_recording(bw: &BwScr) {
    unsafe {
        let Some(authored) = authoring::current() else {
            return;
        };
        // The take starts with the person commanding their own side.
        control::release(bw);
        if !mode::leave_setup(bw) {
            return;
        }
        pace::set_paused(bw, false);
        pace::set_speed(bw, Speed::Normal);
        seed_rng(bw, authored.seed);
        let start_hash = hash(bw);
        let start_frame = bw.rollback_frame_count().unwrap_or(0);
        let judge = control::person(bw).map(|person| {
            let goals = authored.content().goals;
            (Judge::start(bw, &goals, person), goals)
        });
        let start_units = match bw.unit_array() {
            Some(array) => super::units_with_loaded(bw)
                .into_iter()
                .filter(|&x| !super::is_dying_or_erased(x))
                .map(|x| array.to_unique_id(x))
                .collect(),
            None => Vec::new(),
        };
        *RECORDING.lock() = Some(Recording {
            seed: authored.seed,
            start_frame,
            start_hash: start_hash.clone(),
            commands: Vec::new(),
            units: Vec::new(),
            camera: {
                let mut track = Track::default();
                track.note(0, camera::view_centre(bw));
                track
            },
            start_units,
            start_states: (0..8).map(|x| (x, playback::player_state(bw, x))).collect(),
            ordered: Vec::new(),
            recorded: authored
                .sides
                .iter()
                .filter(|x| x.controlled_by == ControlledBy::Recorded && x.recording.is_some())
                .map(|x| x.player)
                .collect(),
            judge,
        });
        info!(
            "Sandbox session: recording the reference run from frame {start_frame}, seed {:#010x}; \
             state {start_hash}",
            authored.seed
        );
        #[cfg(debug_assertions)]
        super::debug::note_run(RunKind::Reference, "record", 0, &start_hash, None);
    }
}

/// While a take is recorded, the computer players the author has given orders to, with whether each
/// had a recording the take replaces.
pub(super) fn recording_sides() -> Vec<(u8, bool)> {
    RECORDING
        .lock()
        .as_ref()
        .map_or_else(Vec::new, |recording| {
            recording
                .ordered
                .iter()
                .map(|&x| (x, recording.recorded.contains(&x)))
                .collect()
        })
}

/// Whether a reference run is being recorded.
pub(super) fn is_recording() -> bool {
    RECORDING.lock().is_some()
}

/// Ends the recording, making what was recorded the reference run, as the game goes back to the
/// setup. Returns whether one was being recorded.
pub(super) unsafe fn finish_recording(bw: &BwScr) -> bool {
    unsafe {
        let Some(recording) = RECORDING.lock().take() else {
            return false;
        };
        let frame = bw.rollback_frame_count().unwrap_or(0);
        let frames = frame.saturating_sub(recording.start_frame);
        let state = hash(bw);
        let person = control::person(bw);
        for (player, side) in recording.side_recordings(frames) {
            info!(
                "Sandbox session: recorded {} commands of player {player} over {frames} frames",
                side.commands.len()
            );
            authoring::set_recording(player, side);
        }
        if recording.keeps_reference(person) {
            info!(
                "Sandbox session: recorded the orders of players {:?}; the reference run is kept",
                recording.ordered
            );
            #[cfg(debug_assertions)]
            super::debug::note_run(RunKind::Reference, "recordedSides", frames, &state, None);
            return true;
        }
        let run = ScenarioRun {
            seed: recording.seed,
            frames,
            // Game player ids until the scenario is saved.
            commands: scenario_commands(&recording.commands, Some),
            start_hash: Some(recording.start_hash),
            camera: recording.camera.0,
            // Set as it becomes the reference run.
            opponents_hash: None,
        };
        info!(
            "Sandbox session: recorded a reference run of {frames} frames and {} commands; state \
             {state}",
            run.commands.len()
        );
        #[cfg(debug_assertions)]
        super::debug::note_run(RunKind::Reference, "recorded", frames, &state, None);
        authoring::set_reference(run);
        // A take that passed is the author's run, which the scenario's bars can be spaced from.
        if let Some((judge, _)) = recording
            .judge
            .filter(|x| x.0.outcome().is_some_and(|x| x.0 == AttemptOutcome::Passed))
        {
            authoring::note_author_run(authoring::AuthorRun {
                tally: judge.tally(),
                source: authoring::RunSource::Reference,
            });
        }
        true
    }
}

/// One moment as the overlay shows it.
#[derive(Clone, Debug)]
pub struct MomentPanel {
    pub frame: u32,
    pub window: u32,
    pub caption: Option<String>,
    pub marks: Vec<MarkPanel>,
    /// Whether it is up at the frame the world is on.
    pub up: bool,
    /// Whether its hint shows in the attempt being tried.
    pub hinted: bool,
    /// How the run shown did at it, once its window has closed.
    pub result: Option<MomentResult>,
}

/// What a moment marks, in map pixels, the units it rings where they stand now with how far their
/// bodies reach.
#[derive(Clone, Debug)]
pub enum MarkPanel {
    Move {
        from: Option<(i32, i32)>,
        to: (i32, i32),
    },
    Ring {
        units: Vec<(i32, i32, i32)>,
    },
    Path {
        points: Vec<(i32, i32)>,
    },
    Key {
        text: String,
    },
}

/// How a run ended, as the overlay shows it.
#[derive(Clone, Debug)]
pub struct EndedPanel {
    pub outcome: AttemptOutcome,
    pub frame: u32,
    pub events: Vec<AttemptEvent>,
    pub moments: Vec<MomentResult>,
    /// The level it reached, if it passed at a scenario with levels.
    pub level: Option<AttemptLevel>,
    /// Whether that level is the best reached at the scenario so far.
    pub new_best: bool,
}

/// A scenario's levels as the overlay shows them while it is played.
#[derive(Clone, Debug)]
pub struct LevelsPanel {
    pub levels: ScenarioLevels,
    /// The level of the author's run the bars were spaced from, if they were.
    pub run: Option<AttemptLevel>,
    /// The best level reached at the scenario.
    pub best: Option<ScenarioBest>,
    /// The headline value of the run shown at the frame the world is on.
    pub value: Option<u32>,
    /// The other run's at the same frame, while an attempt is reviewed: the reference run's while
    /// the attempt is shown, the attempt's while the reference run is.
    pub compared: Option<u32>,
}

/// What the overlay shows of the session this frame.
#[derive(Clone, Debug)]
pub struct SessionPanel {
    pub mode: Mode,
    pub from_builder: bool,
    /// Whether it is the builder looking over the reference run.
    pub preview: bool,
    pub has_reference: bool,
    /// Whether the reference run starts from the position it was recorded from.
    pub reference_matches: bool,
    /// The run the world is in, `None` at the start.
    pub shown: Option<RunKind>,
    /// The game's frame.
    pub frame: u32,
    /// The frame of the run shown, counted from the start.
    pub run_frame: u32,
    /// How many frames the run shown lasts, once known.
    pub run_frames: Option<u32>,
    /// The moment watching stopped at, until the person goes on.
    pub held_at: Option<usize>,
    pub moments: Vec<MomentPanel>,
    /// The goals as they stand in the run shown.
    pub goals: Vec<GoalPanel>,
    /// The goals as they stood in the reference run at the same frame, while an attempt is shown.
    pub reference_goals: Option<Vec<GoalPanel>>,
    /// The goals as they stood in the attempt reviewed at the same frame, while the reference run
    /// is shown in its place.
    pub attempt_goals: Option<Vec<GoalPanel>>,
    /// How many attempts have been made in this game.
    pub attempts: u32,
    /// The commands of the person's the attempt has kept so far.
    pub attempt_commands: usize,
    /// How the last attempt ended, once it has.
    pub attempt_ended: Option<EndedPanel>,
    /// How the reference run ended, once it was followed to its end.
    pub reference_ended: Option<EndedPanel>,
    /// Whether the attempt being tried can be rewound.
    pub can_rewind: bool,
    pub hints: Hints,
    /// The attempts made before, oldest first, the app's kept ones included.
    pub history: Vec<AttemptSummary>,
    /// Whether the view follows the run shown, while it is watched or reviewed and has a camera to
    /// follow.
    pub follow: Option<bool>,
    /// How far the reference run has been followed through, until it is.
    pub following: Option<FollowingPanel>,
    /// The scenario's levels, if it has them.
    pub levels: Option<LevelsPanel>,
    /// For a scenario taken from a replay: what it can be switched between.
    pub cut: Option<CutPanel>,
}

/// What a scenario taken from a replay can be switched between as it is played.
#[derive(Clone, Debug)]
pub struct CutPanel {
    /// The race the person plays.
    pub you: Race,
    /// The race of the side swapping sides plays, where there is one to swap to.
    pub next: Option<Race>,
    /// Whether the other sides play the replay's commands, rather than hold still.
    pub from_replay: bool,
    /// Whether playing as another side was asked for.
    pub swapping: bool,
    /// Whether it was never saved, and can be.
    pub unsaved: bool,
    /// Whether a save is waiting on the app.
    pub saving: bool,
    /// The name it was saved under in this game, once it has been.
    pub saved_as: Option<String>,
}

/// How far the reference run has been followed through.
#[derive(Clone, Debug)]
pub struct FollowingPanel {
    /// The frame of the run it has got to.
    pub frame: u32,
    /// The frames the run lasts.
    pub frames: u32,
    /// Whether watching or turning to the run waits for it.
    pub waiting: bool,
}

/// What the controls show of `mark`, its ringed units where they stand now.
pub(super) unsafe fn mark_panel(bw: &BwScr, mark: &Mark) -> MarkPanel {
    match mark {
        Mark::Move { from, to } => MarkPanel::Move {
            from: *from,
            to: *to,
        },
        Mark::Ring { units } => MarkPanel::Ring {
            units: units
                .iter()
                .filter_map(|x| unsafe {
                    let unit = x.unit(bw)?;
                    let position = match unit.in_transport() {
                        true => unit.related()?.position(),
                        false => unit.position(),
                    };
                    Some((
                        i32::from(position.x),
                        i32::from(position.y),
                        authoring::body_reach(unit.id()),
                    ))
                })
                .collect(),
        },
        Mark::Path { points } => MarkPanel::Path {
            points: points.clone(),
        },
        Mark::Key { text } => MarkPanel::Key { text: text.clone() },
    }
}

/// How many frames of the reference run have been recorded so far, while one is.
pub(super) unsafe fn recording_frames(bw: &BwScr) -> Option<u32> {
    let start = RECORDING.lock().as_ref()?.start_frame;
    Some(
        unsafe { bw.rollback_frame_count() }
            .unwrap_or(start)
            .saturating_sub(start),
    )
}

fn ended_panel(ended: &Ended) -> EndedPanel {
    EndedPanel {
        outcome: ended.outcome,
        frame: ended.frame,
        events: ended.events.clone(),
        moments: ended.moments.clone(),
        level: ended.level,
        new_best: ended.new_best,
    }
}

/// What the overlay shows of the session, or `None` when none is open.
pub(super) unsafe fn panel(bw: &BwScr) -> Option<SessionPanel> {
    unsafe {
        let guard = SESSION.lock();
        let session = guard.as_ref()?;
        let frame = bw.rollback_frame_count().unwrap_or(0);
        let run_frame = run_frame(bw, session);
        let shown = session.shown_run();
        let goals = match shown {
            Some(run) => run.judge.panel(&session.content.goals),
            None => Judge::start(bw, &session.content.goals, session.person)
                .panel(&session.content.goals),
        };
        // How the goals stood in `run` at the frame the world is on.
        let goals_at = |run: &Run| {
            run.progress_at(run_frame).map(|progress| {
                let mut panel = run.judge.panel(&session.content.goals);
                for (goal, &p) in panel.iter_mut().zip(progress) {
                    goal.progress = p;
                }
                panel
            })
        };
        // Known as far as the reference run has been followed through.
        let reference_goals = match (session.shown, &session.reference) {
            (Some(RunKind::Attempt), Some(reference))
                if session.follow.as_ref().is_none_or(|x| run_frame <= x.frame) =>
            {
                goals_at(reference)
            }
            _ => None,
        };
        let attempt_goals = match (session.shown, &session.attempt) {
            (Some(RunKind::Reference), Some(attempt)) if mode::mode() == Mode::Review => {
                goals_at(attempt)
            }
            _ => None,
        };
        let levels = session.content.levels.map(|levels| {
            let metric = levels.headline;
            let compared = match mode::mode() {
                Mode::Review if reference_goals.is_some() => session
                    .reference
                    .as_ref()
                    .and_then(|x| x.tally_at(run_frame)),
                Mode::Review if attempt_goals.is_some() => {
                    session.attempt.as_ref().and_then(|x| x.tally_at(run_frame))
                }
                _ => None,
            };
            LevelsPanel {
                levels,
                run: levels
                    .run
                    .map(|run| sandbox_levels::level_of(metric, &levels.bars, run)),
                best: session.best,
                value: shown.map(|x| x.judge.tally().headline(metric, run_frame)),
                compared: compared.map(|x| x.headline(metric, run_frame)),
            }
        });
        let moments = session
            .content
            .moments
            .iter()
            .enumerate()
            .map(|(index, moment)| MomentPanel {
                frame: moment.frame,
                window: moment.window,
                caption: moment.caption.clone(),
                marks: moment.marks.iter().map(|x| mark_panel(bw, x)).collect(),
                up: shown.is_some() && moment.is_up(run_frame),
                hinted: session.hinted.get(index).copied().unwrap_or(false),
                result: shown.and_then(|x| x.coach.result(index)),
            })
            .collect();
        let attempt = session.attempt.as_ref();
        let history_from = session.history.len().saturating_sub(HISTORY_SHOWN);
        Some(SessionPanel {
            mode: mode::mode(),
            from_builder: session.builder.is_some(),
            preview: session.preview,
            has_reference: session.reference.is_some(),
            reference_matches: session.reference_matches,
            shown: session.shown,
            frame,
            run_frame,
            run_frames: shown.and_then(|x| x.frames),
            held_at: session.held_at,
            moments,
            goals,
            reference_goals,
            attempt_goals,
            attempts: session.attempts,
            attempt_commands: attempt.map_or(0, |x| x.commands.len()),
            attempt_ended: attempt.and_then(|x| x.ended.as_ref()).map(ended_panel),
            reference_ended: session
                .reference
                .as_ref()
                .and_then(|x| x.ended.as_ref())
                .map(ended_panel),
            can_rewind: mode::mode() == Mode::Try
                && attempt.is_some_and(|x| x.ended.is_none() && run_frame > 0),
            hints: session.hints,
            history: session.history[history_from..].to_vec(),
            follow: shown
                .filter(|x| {
                    !x.camera.0.is_empty() && matches!(mode::mode(), Mode::Watch | Mode::Review)
                })
                .map(|_| camera::is_following()),
            following: session.follow.as_ref().map(|x| FollowingPanel {
                frame: x.frame,
                frames: session
                    .reference
                    .as_ref()
                    .and_then(|x| x.frames)
                    .unwrap_or(0),
                waiting: x.then.is_some(),
            }),
            levels,
            cut: session.cut.as_ref().map(|cut| CutPanel {
                you: cut.players.first().map_or(Race::Zerg, |x| x.1),
                next: cut.players.get(1).map(|x| x.1),
                from_replay: cut.from_replay,
                swapping: cut.swapping,
                unsaved: scenario::is_unsaved(),
                saving: scenario::is_saving(),
                saved_as: scenario::saved_name(),
            }),
        })
    }
}

/// How the units noted for comparing a run with the replay it was taken from name the run.
#[cfg(debug_assertions)]
fn run_kind_name(kind: RunKind) -> &'static str {
    match kind {
        RunKind::Reference => "reference",
        RunKind::Attempt => "attempt",
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use crate::sandbox_scenario::{HeadlineMetric, LevelBars, LevelsSetBy};

    fn levels(headline: HeadlineMetric) -> ScenarioLevels {
        ScenarioLevels {
            headline,
            bars: match headline.lower_is_better() {
                true => LevelBars::from_values([1200, 1100, 1000, 900, 800]),
                false => LevelBars::from_values([800, 900, 1000, 1100, 1200]),
            },
            set_by: LevelsSetBy::Author,
            run: None,
        }
    }

    #[test]
    fn only_a_pass_reaches_a_level() {
        let time = levels(HeadlineMetric::TimeTaken);
        let tally = Tally::of(100, 0, 0, Some(950));
        let level = level_reached(Some(&time), AttemptOutcome::Passed, tally, 2000).unwrap();
        assert_eq!((level.value, level.tier), (950, LevelTier::Platinum));
        assert_eq!(
            level_reached(Some(&time), AttemptOutcome::Failed, tally, 950),
            None
        );
        assert_eq!(
            level_reached(None, AttemptOutcome::Passed, tally, 950),
            None
        );
        let lost = levels(HeadlineMetric::ValueLost);
        let level = level_reached(Some(&lost), AttemptOutcome::Passed, tally, 950).unwrap();
        assert_eq!((level.value, level.tier), (100, LevelTier::Champion));
    }

    #[test]
    fn a_best_is_beaten_only_by_a_better_value_at_the_same_version() {
        let best = |levels: &ScenarioLevels, value, earlier| {
            let x = sandbox_levels::level_of(levels.headline, &levels.bars, value);
            Some(ScenarioBest {
                headline: levels.headline,
                value,
                tier: x.tier,
                mmr: x.mmr,
                earlier,
            })
        };
        let time = levels(HeadlineMetric::TimeTaken);
        let level = |levels: &ScenarioLevels, value| {
            sandbox_levels::level_of(levels.headline, &levels.bars, value)
        };
        assert!(beats(&time, None, level(&time, 1100)));
        assert!(beats(&time, best(&time, 1000, false), level(&time, 990)));
        assert!(!beats(&time, best(&time, 1000, false), level(&time, 1000)));
        assert!(!beats(&time, best(&time, 1000, false), level(&time, 1010)));
        assert!(beats(&time, best(&time, 800, true), level(&time, 1100)));
        let killed = levels(HeadlineMetric::ValueKilled);
        assert!(beats(
            &killed,
            best(&killed, 1000, false),
            level(&killed, 1100)
        ));
        assert!(!beats(
            &killed,
            best(&killed, 1000, false),
            level(&killed, 900)
        ));
        // A best at another headline number is no best at this one.
        assert!(beats(&killed, best(&time, 800, false), level(&killed, 10)));
    }

    /// A take of 100 frames that played back player 2's recorded orders until the author gave it
    /// one at frame 40, with the person's commands among them.
    fn take(person_orders: bool) -> Recording {
        let select = |tag: u8| vec![0x63, 1, tag, 0, 0, 0];
        let stop = vec![0x1a, 0];
        let mut recording = Recording {
            seed: 1,
            start_frame: 500,
            start_hash: String::new(),
            commands: Vec::new(),
            units: Vec::new(),
            camera: Track::default(),
            start_units: vec![10, 20],
            start_states: vec![
                (0, ReplayPlayerState::default()),
                (
                    2,
                    ReplayPlayerState {
                        selection: vec![20],
                        groups: Vec::new(),
                    },
                ),
            ],
            ordered: vec![2],
            recorded: vec![2],
            judge: None,
        };
        let mut add = |frame, player, bytes: Vec<u8>| {
            recording.commands.push(Command {
                frame,
                player,
                bytes,
            });
            recording.units.push(vec![ReplayUnit(20, 2, 37, 64, 64)]);
        };
        add(0, 2, select(20));
        add(10, 0, select(10));
        if person_orders {
            add(12, 0, stop.clone());
        }
        add(30, 2, stop.clone());
        add(40, 2, stop);
        recording
    }

    #[test]
    fn a_side_given_orders_records_the_take_it_had_played_back_and_was_given() {
        let take = take(true);
        let sides = take.side_recordings(100);
        assert_eq!(sides.len(), 1);
        let (player, side) = &sides[0];
        assert_eq!(*player, 2);
        assert_eq!(side.frames, 100);
        assert_eq!(side.start, vec![(10, 10), (20, 20)]);
        assert_eq!(side.state.selection, vec![20]);
        let frames: Vec<u32> = side.commands.iter().map(|x| x.frame).collect();
        assert_eq!(frames, vec![0, 30, 40]);
        assert!(
            side.commands
                .iter()
                .all(|x| x.player == 2 && x.units.len() == 1)
        );
    }

    #[test]
    fn a_take_of_other_sides_orders_alone_keeps_the_reference_run() {
        assert!(!take(true).keeps_reference(Some(0)));
        // The person selected, but gave no order.
        assert!(take(false).keeps_reference(Some(0)));
        let mut none = take(false);
        none.ordered.clear();
        // Nobody given an order: the take is the reference run, as it always was.
        assert!(!none.keeps_reference(Some(0)));
    }

    #[test]
    fn commands_keep_their_bytes_through_the_scenario_format() {
        let commands = vec![
            Command {
                frame: 0,
                player: 4,
                bytes: vec![0x63, 1, 2, 0, 0, 0],
            },
            Command {
                frame: 30,
                player: 4,
                bytes: vec![0x60, 1, 2, 3, 4, 0, 0, 0, 0, 0xe4, 0, 0],
            },
        ];
        let saved = scenario_commands(&commands, |x| (x == 4).then_some(1));
        assert_eq!(saved[1].player, 1);
        let run = ScenarioRun {
            seed: 1,
            frames: 40,
            commands: saved,
            start_hash: None,
            camera: Vec::new(),
            opponents_hash: None,
        };
        let back: Vec<Command> = reference_commands(&run)
            .into_iter()
            .map(|x| Command { player: 4, ..x })
            .collect();
        assert_eq!(back, commands);
    }
}
