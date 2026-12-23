//! Powers over a sandbox game, which the local player plays alone: running it from the setup it
//! stands on at 0:00 and going back there ([`mode`], [`state`]), setting the cheat flags and each
//! player's resources, upgrades and tech, creating units for any player, removing the selected
//! ones, setting their health, acting as another player to command their units ([`control`]),
//! showing the whole map ([`reveal`]), and pausing the simulation or changing its speed
//! ([`pace`]). The game can start with some of the cheats on and with other resources than
//! usual ([`conditions`]), and its players at start locations its setup picked ([`start`]). It can
//! be saved as a scenario with goals, coaching and a reference run ([`authoring`]), started from
//! one, and the scenario played: watched, tried and reviewed ([`session`]). Nobody in it is ever
//! defeated ([`defeat`]).
//!
//! The overlay's sandbox controls only queue what the player asks for. Everything queued is carried
//! out at one fixed point, the start of a logic step before it simulates its frame, so every power
//! changes the simulation between frames and in the order it was asked for. While the simulation
//! is paused, that point is each time the game loop calls for a logic step that doesn't run. The
//! starting conditions are applied at that point too, at the first logic step.
//!
//! The cheats the player has on outlast going back to the setup.
//!
//! The game can clear the cheat flags after they are written, so the flags the player turned on are
//! kept as a wanted mask and written into the game again on both sides of every logic step. Each
//! time the game is found to have changed them since they were last written, that is counted and
//! logged, apart for changes made during a step and between steps.

use std::mem;
use std::ptr::null;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::{Duration, Instant};

use bw_dat::{TechId, UnitId, UpgradeId};
use overlay_ui::sandbox::{Cheat, OrderView, SpawnRace, spawn_positions};
use parking_lot::Mutex;
use scr_analysis::{Analysis, scarf};

use super::thiscall::Thiscall;
use super::{BwScr, Value};
use crate::bw::unit::Unit;
use crate::bw::{self, Bw};
use crate::game_thread;
use crate::sandbox_scenario::CreepRun;

mod authoring;
mod camera;
mod coach;
mod computer_ai;
pub(super) mod conditions;
mod control;
#[cfg(debug_assertions)]
pub(crate) mod debug;
mod defeat;
mod judge;
mod mode;
mod orders;
mod pace;
mod playback;
pub(crate) mod practice;
mod reveal;
mod rules;
mod scenario;
mod session;
mod start;
mod state;
mod walls;

use conditions::CheatSetting;
pub(super) use control::intercept as intercept_command;
pub(super) use control::{SelectGesture, note_gesture};
pub use mode::Mode;
pub(super) use orders::running_commands;
#[cfg(debug_assertions)]
use playback::Counts;
pub(super) use start::create_starting_units;
use start::log_starting_players;
pub use walls::Gap as WallGap;

pub use authoring::{
    Change as AuthoringChange, DraftPanel, Editing as RulesEditing, GroupPanel, LevelChange,
    OrderKind, OrderPanel, RunSource, TimedOrderKind, Units as AuthoringUnits,
};
pub use coach::Hints;
pub use judge::{GoalKind, GoalPanel, GoalState};
pub use pace::{SPEEDS, Speed};
pub use scenario::saved as scenario_saved;
pub use session::set_saved_hints;
pub use session::{
    Ask as SessionAsk, AttemptSummary, EndedPanel, LevelsPanel, MarkPanel, MomentPanel, RunKind,
    SessionPanel,
};
pub use state::StatePanel;

/// The bit a cheat sets in the cheat flags global, or `None` for one the sandbox carries out
/// itself. The bits are the ones BWAPI gives for Brood War 1.16.1.
pub fn cheat_flag(cheat: Cheat) -> Option<u32> {
    match cheat {
        Cheat::RevealMap => None,
        // Operation CWAL.
        Cheat::FastBuild => Some(0x2),
        // Power Overwhelming.
        Cheat::Invincible => Some(0x4),
        // The Gathering.
        Cheat::UnlimitedEnergy => Some(0x800),
        // Modify the Phase Variance.
        Cheat::NoTechRequirements => Some(0x2000),
        // Food for Thought.
        Cheat::NoSupplyLimit => Some(0x20000),
    }
}

/// Something the player asked of a sandbox game.
#[derive(Clone, Debug)]
pub enum SandboxAction {
    /// Adds (`on`) one bit to the wanted cheat flags or takes it out of them, clearing it in the
    /// cheat flags global as well.
    SetCheatFlag { bit: u32, on: bool },
    /// Sets one player's minerals and gas.
    SetResources { player: u8, minerals: u32, gas: u32 },
    /// Sets one player's level of an upgrade.
    SetUpgrade {
        player: u8,
        upgrade: UpgradeId,
        level: u8,
    },
    /// Gives one player a technology (`true`), or takes it from them.
    SetTech {
        player: u8,
        tech: TechId,
        researched: bool,
    },
    /// Creates `count` finished units of `unit_id` for player `owner`, spread out around the map
    /// pixel `(x, y)`.
    SpawnUnits {
        unit_id: UnitId,
        owner: u8,
        count: u32,
        x: i32,
        y: i32,
    },
    /// Shows which units get through the gaps beside buildings, or stops.
    CheckWalls(bool),
    /// Kills every unit the local player has selected.
    KillSelection,
    /// Kills every unit, whoever owns it, standing inside the map pixels from `(left, top)` to
    /// `(right, bottom)`, but the map's mineral fields and geysers.
    #[cfg(debug_assertions)]
    KillInArea {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    },
    /// Sets the hit points of every unit the local player has selected to `percent` of their most.
    SetSelectionHealth { percent: u8 },
    /// Stands the game on the setup again, paused (see [`mode`]): from running, a take of the
    /// reference run being recorded or a scenario played from the setup.
    BackToSetup,
    /// Goes back to the setup, running on from it if the game was running.
    Restart,
    /// Makes the moment the game has reached the setup, and stands the game on it.
    StartFromHere,
    /// Records the scenario's reference run from the setup (see [`session`]).
    Record,
    /// Acts as `player`, or as the person themselves for `None`, as selecting one of their units
    /// does (see [`control`]).
    #[cfg(debug_assertions)]
    ActAs(Option<u8>),
    /// Runs a command the local player's input sent as `player`'s (see [`control`]).
    RunCommands { player: u8, commands: Vec<u8> },
    /// Shows the local player the whole map (`true`) or only what they see again.
    SetRevealMap(bool),
    /// Sets the speed the simulation runs at.
    SetSpeed(Speed),
    /// Pauses the simulation (`true`) or resumes it, running it from the setup.
    SetPaused(bool),
    /// Simulates one frame while paused.
    StepFrame,
    /// Saves the game as a scenario, over the one it was started from or last saved as unless
    /// `as_new` is set (see [`scenario`]).
    SaveScenario { as_new: bool, from: SaveFrom },
    /// Asks something of the scenario played (see [`session`]); while making one, watching or
    /// trying opens it on the setup.
    Session(SessionAsk),
    /// Changes what the builder makes of the scenario (see [`authoring`]).
    Authoring(AuthoringChange),
    /// Sends a selection of the person's units of `unit_type` and then `command` through the
    /// game's command sender, as their input would (see [`debug`]).
    #[cfg(debug_assertions)]
    DebugCommand { unit_type: UnitId, command: Vec<u8> },
}

/// The position a scenario is saved from, once the game has run on from the setup.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum SaveFrom {
    /// The setup, the game left as it is.
    Start,
    /// The moment the game has reached, which is the setup from then on.
    Moment,
}

static PENDING: Mutex<Vec<SandboxAction>> = Mutex::new(Vec::new());

/// The cheat flags the player has turned on, which every logic step writes into the game again.
static WANTED_CHEAT_FLAGS: AtomicU32 = AtomicU32::new(0);

/// Whether this game's Defeat actions have been disabled (see [`defeat`]).
static DEFEAT_DISABLED: AtomicBool = AtomicBool::new(false);

static CHEAT_FLAG_WATCH: Mutex<CheatFlagWatch> = Mutex::new(CheatFlagWatch {
    written: None,
    resets_during_steps: 0,
    resets_between_steps: 0,
    last_logged: None,
});

/// How often a reset of the cheat flags is logged at most.
const RESET_LOG_INTERVAL: Duration = Duration::from_secs(1);

/// What became of the cheat flags last written into the game.
struct CheatFlagWatch {
    /// The value last written, or `None` while no flag is wanted.
    written: Option<u32>,
    /// How many times a logic step left them other than they were written before it.
    resets_during_steps: u32,
    /// How many times they were found changed between one logic step and the next.
    resets_between_steps: u32,
    last_logged: Option<Instant>,
}

/// Queues `action` to be carried out before the next frame is simulated.
pub fn queue(action: SandboxAction) {
    PENDING.lock().push(action);
}

/// Carries out every queued action, in the order they were queued, then writes the wanted cheat
/// flags into the game. Does nothing outside a sandbox game.
///
/// Called only at the start of a logic step, before it simulates its frame: the simulation is
/// between frames there, so the engine functions the actions call run where no step is partway
/// through anything.
pub(super) unsafe fn apply_pending(bw: &BwScr) {
    if !game_thread::is_sandbox() {
        return;
    }
    unsafe {
        watch_cheat_flags(bw, ResetSeen::BetweenSteps);
        apply_starting_conditions(bw);
        disable_defeat_if_due(bw);
        scenario::rebuild_if_due(bw);
        if scenario::is_settled() {
            authoring::start_if_due(bw);
            log_starting_players(bw);
            mode::start_if_due(bw);
        }
        // The steps of a seek or of the reference run's follow-through are in a run the person
        // doesn't see, the position shown put back after them, and those of a changed setup's
        // rebuild and of a settle make the position the person is to see: what they ask for
        // meanwhile, which may come in from another thread while the steps run, waits for them.
        // An action that asks for a rebuild holds the ones queued after it back for the rebuilt
        // position too.
        if !session::is_seeking() && !scenario::is_rebuild_due() && scenario::is_settled() {
            let mut actions = mem::take(&mut *PENDING.lock()).into_iter();
            while let Some(action) = actions.next() {
                apply(bw, action);
                if scenario::is_rebuild_due() {
                    PENDING.lock().splice(0..0, actions);
                    break;
                }
            }
        }
        session::before_step(bw);
        session::follow_camera(bw);
        authoring::follow_targets(bw);
        #[cfg(debug_assertions)]
        debug::note_session(bw);
        assert_cheat_flags(bw);
        reveal::keep(bw);
    }
}

/// Writes the wanted cheat flags into the game again once a logic step has run, counting the step
/// as having reset them if it changed what was written before it, and the revealed visions too.
/// Does nothing outside a sandbox game.
pub(super) unsafe fn after_step(bw: &BwScr) {
    if !game_thread::is_sandbox() {
        return;
    }
    unsafe {
        watch_cheat_flags(bw, ResetSeen::DuringStep);
        assert_cheat_flags(bw);
        reveal::keep(bw);
        state::after_step(bw);
        authoring::follow_targets(bw);
        session::after_step(bw);
        #[cfg(debug_assertions)]
        debug::note_frame(bw);
    }
}

/// Runs what a call of the game loop for a logic step comes to, `step` running one logic step
/// followed by [`after_step`]: just that one outside a sandbox game and for its first step, then
/// in a game rebuilt from a scenario the steps that bring its units to their saved states (see
/// [`scenario`]), then those a seek of the scenario played calls for (see [`session`]), and
/// otherwise as many as the sandbox's pause and speed call for (see [`pace`]) followed, while the
/// world is held still, by a stretch of the reference run's follow-through, as the person
/// themselves even while they act as another player (see [`control`]).
pub(super) unsafe fn run_logic_steps(bw: &BwScr, mut step: impl FnMut() -> usize) -> usize {
    if !game_thread::is_sandbox() {
        return step();
    }
    if !bw.first_game_logic_frame_done.load(Ordering::Relaxed) {
        let ret = step();
        return unsafe { scenario::settle(bw, &mut step) }.unwrap_or(ret);
    }
    unsafe {
        if let Some(ret) = scenario::settle(bw, &mut step) {
            return ret;
        }
        if scenario::is_rebuild_due() {
            // Everything asked for meanwhile waits for the rebuilt position.
            let asked = mem::take(&mut *PENDING.lock());
            let ret = scenario::run_rebuild(bw, &mut step);
            PENDING.lock().splice(0..0, asked);
            if let Some(ret) = ret {
                session::after_rebuild(bw);
                return ret;
            }
        }
        control::as_person(bw, || {
            if let Some(ret) = session::run_seek(bw, &mut step) {
                return ret;
            }
            let ret = pace::run(bw, &mut step);
            session::follow_on(bw, &mut step).unwrap_or(ret)
        })
    }
}

/// Makes the person themselves again as they leave the game, so nothing that ends it sees another
/// player as the local one.
pub(super) unsafe fn before_leaving(bw: &BwScr) {
    if game_thread::is_sandbox() {
        unsafe { control::as_person(bw, || control::release(bw)) };
    }
}

/// Whether the sounds the game plays go unheard: those of the logic steps a sandbox game runs
/// without showing their frames, to seek a run or follow it through.
pub(super) fn mutes_sounds() -> bool {
    game_thread::is_sandbox() && session::is_seeking()
}

/// Whether the fog mask is to draw no fog: the map of a sandbox game is revealed.
pub(super) fn map_revealed() -> bool {
    game_thread::is_sandbox() && reveal::is_revealed()
}

/// Forgets the position kept in the previous game, and puts the cheats, the map's reveal, the
/// pause, the speed, the mode and who the person acts as back as a game starts, which applies its
/// starting conditions again.
pub(super) fn reset_for_game_init() {
    state::reset_for_game_init();
    reveal::reset_for_game_init();
    pace::reset_for_game_init();
    conditions::reset_for_game_init();
    computer_ai::reset_for_game_init();
    scenario::reset_for_game_init();
    mode::reset_for_game_init();
    session::reset_for_game_init();
    camera::reset_for_game_init();
    authoring::reset_for_game_init();
    control::reset_for_game_init();
    walls::reset_for_game_init();
    #[cfg(debug_assertions)]
    debug::reset_for_game_init();
    WANTED_CHEAT_FLAGS.store(0, Ordering::Relaxed);
    DEFEAT_DISABLED.store(false, Ordering::Relaxed);
}

/// Disables the game's Defeat actions (see [`defeat`]) the first time it is called in a game not
/// played under the map's own settings.
unsafe fn disable_defeat_if_due(bw: &BwScr) {
    if game_thread::is_ums() || game_thread::is_replay() || bw.game().is_null() {
        return;
    }
    if DEFEAT_DISABLED.swap(true, Ordering::Relaxed) {
        return;
    }
    match unsafe { defeat::disable_defeat_actions(bw) } {
        Some(count) => debug!("Sandbox: disabled {count} Defeat actions of the players' triggers"),
        None => warn!("Sandbox: the trigger lists weren't found; a player can still be defeated"),
    }
}

/// Applies the game's starting conditions (see [`conditions`]), the first time it is called with a
/// local player to apply them to. It writes the local player's resources and turns the cheats on
/// the way the controls' own switches do; none of the simulation's functions, which draw from the
/// synced RNG, are called.
unsafe fn apply_starting_conditions(bw: &BwScr) {
    unsafe {
        let local = game_and_local_player(bw);
        let Some(conditions) = conditions::take_due(local.is_some()) else {
            return;
        };
        if let (Some(amount), Some((game, player))) = (conditions.resources, local) {
            game.set_minerals(player, amount);
            game.set_gas(player, amount);
        }
        if conditions.cheats != CheatSetting::default() {
            set_cheats(bw, conditions.cheats);
        }
        debug!(
            "Sandbox: starting conditions applied: {conditions:?}; local player {:?} has {:?} \
             minerals and gas, cheat flags wanted {:#010x}, map revealed {}",
            local.map(|x| x.1),
            local.map(|(game, player)| (game.minerals(player), game.gas(player))),
            WANTED_CHEAT_FLAGS.load(Ordering::Relaxed),
            reveal::is_revealed(),
        );
    }
}

/// The cheats on now.
fn cheat_setting() -> CheatSetting {
    CheatSetting {
        flags: WANTED_CHEAT_FLAGS.load(Ordering::Relaxed),
        reveal_map: reveal::is_revealed(),
    }
}

/// Turns on exactly the cheats of `cheats`, turning the others off.
unsafe fn set_cheats(bw: &BwScr, cheats: CheatSetting) {
    unsafe {
        WANTED_CHEAT_FLAGS.store(cheats.flags, Ordering::Relaxed);
        keep_wanted_cheat_flags(bw);
        if reveal::is_revealed() != cheats.reveal_map {
            reveal::set(bw, cheats.reveal_map);
        }
    }
}

#[derive(Copy, Clone)]
enum ResetSeen {
    DuringStep,
    BetweenSteps,
}

/// Counts a change the game made to the cheat flags since they were last written, logging it at
/// most once every [`RESET_LOG_INTERVAL`].
unsafe fn watch_cheat_flags(bw: &BwScr, seen: ResetSeen) {
    let Some(flags) = bw.sandbox.cheat_flags else {
        return;
    };
    let raw = unsafe { flags.resolve() };
    let mut watch = CHEAT_FLAG_WATCH.lock();
    if watch.written.is_none_or(|written| written == raw) {
        return;
    }
    match seen {
        ResetSeen::DuringStep => watch.resets_during_steps += 1,
        ResetSeen::BetweenSteps => watch.resets_between_steps += 1,
    }
    // Counted once: what was found is what the next write starts from.
    watch.written = Some(raw);
    let now = Instant::now();
    if watch
        .last_logged
        .is_none_or(|logged| now.duration_since(logged) >= RESET_LOG_INTERVAL)
    {
        watch.last_logged = Some(now);
        debug!(
            "Sandbox: cheat flags were reset by the engine (raw {raw:#010x}, wanted {:#010x}), {} \
             resets so far ({} during a step, {} between steps)",
            WANTED_CHEAT_FLAGS.load(Ordering::Relaxed),
            watch.resets_during_steps + watch.resets_between_steps,
            watch.resets_during_steps,
            watch.resets_between_steps,
        );
    }
}

/// Takes out of the cheat flags any the sandbox sets that the player doesn't want, then adds the
/// wanted ones. The flags a restored state holds are those of when it was saved; the wanted flags
/// are what is kept once the simulation goes back to a state from before they were chosen.
unsafe fn keep_wanted_cheat_flags(bw: &BwScr) {
    let Some(flags) = bw.sandbox.cheat_flags else {
        return;
    };
    unsafe {
        let unwanted = panel_cheat_flags() & !WANTED_CHEAT_FLAGS.load(Ordering::Relaxed);
        flags.write(flags.resolve() & !unwanted);
        assert_cheat_flags(bw);
    }
}

/// Every cheat flag the sandbox can set.
fn panel_cheat_flags() -> u32 {
    Cheat::ALL
        .into_iter()
        .filter_map(cheat_flag)
        .fold(0, |flags, bit| flags | bit)
}

/// Adds the wanted cheat flags to the game's, if any are wanted.
unsafe fn assert_cheat_flags(bw: &BwScr) {
    let Some(flags) = bw.sandbox.cheat_flags else {
        return;
    };
    let wanted = WANTED_CHEAT_FLAGS.load(Ordering::Relaxed);
    let mut watch = CHEAT_FLAG_WATCH.lock();
    if wanted == 0 {
        watch.written = None;
        return;
    }
    unsafe {
        let value = flags.resolve() | wanted;
        flags.write(value);
        watch.written = Some(value);
    }
}

unsafe fn apply(bw: &BwScr, action: SandboxAction) {
    unsafe {
        // An order given to a side following simple rules while one of its groups is open is kept
        // as that group's timed order rather than run.
        if let SandboxAction::RunCommands { player, commands } = &action
            && mode::mode() == Mode::Setup
            && authoring::keep_as_timed_order(bw, *player, commands)
        {
            return;
        }
        match changes_world(&action, pace::panel().1) {
            true if mode::changes_setup() => authoring::note_position_changed(),
            true => mode::note_edited(),
            // The cheats outlast going back to the setup, and so are the setup's wherever they are
            // changed.
            false if matches!(action, SandboxAction::SetCheatFlag { .. }) => {
                authoring::note_position_changed()
            }
            false => (),
        }
        match action {
            SandboxAction::SetCheatFlag { bit, on } => {
                let Some(flags) = bw.sandbox.cheat_flags else {
                    debug!("Sandbox: set cheat flag {bit:#x} to {on}: cheat flags unavailable");
                    return;
                };
                let old_wanted = if on {
                    WANTED_CHEAT_FLAGS.fetch_or(bit, Ordering::Relaxed)
                } else {
                    WANTED_CHEAT_FLAGS.fetch_and(!bit, Ordering::Relaxed)
                };
                let old = flags.resolve();
                if !on {
                    flags.write(old & !bit);
                }
                assert_cheat_flags(bw);
                debug!(
                    "Sandbox: set cheat flag {bit:#x} to {on}: wanted {old_wanted:#010x} -> \
                     {:#010x}, raw {old:#010x} -> {:#010x}",
                    WANTED_CHEAT_FLAGS.load(Ordering::Relaxed),
                    flags.resolve(),
                );
            }
            SandboxAction::SetResources {
                player,
                minerals,
                gas,
            } => {
                let game = bw.game();
                if game.is_null() || player >= 8 {
                    debug!("Sandbox: set player {player}'s resources: no game or player");
                    return;
                }
                let game = bw_dat::Game::from_ptr(game);
                game.set_minerals(player, minerals);
                game.set_gas(player, gas);
                debug!(
                    "Sandbox: set player {player}'s resources to {minerals} minerals, {gas} gas"
                );
            }
            SandboxAction::SpawnUnits {
                unit_id,
                owner,
                count,
                x,
                y,
            } => {
                let player = owner;
                let asked = format!(
                    "spawn {count} of unit {:#x} for player {player} around ({x}, {y})",
                    unit_id.0,
                );
                let Some(creation) = &bw.sandbox.unit_creation else {
                    debug!("Sandbox: {asked}: unit creation unavailable");
                    return;
                };
                let map_size = (
                    bw.map_width_pixels.resolve(),
                    bw.map_height_pixels.resolve(),
                );
                let placement = unit_id.placement();
                let positions = spawn_positions(
                    (x, y),
                    count,
                    (placement.width, placement.height),
                    unit_id.is_building(),
                    map_size,
                );
                let mut created = 0;
                let mut first: Option<*const bw::Unit> = None;
                let rng = SyncedRngEnabled::new(&bw.enable_rng);
                for &(x, y) in &positions {
                    let unit = creation.create(bw, unit_id, x, y, player);
                    first.get_or_insert(unit.map_or(null(), |unit| *unit));
                    if let Some(unit) = unit {
                        created += 1;
                        show_to_who_sees_it(bw, unit);
                    }
                }
                let rng_enable = rng.previous;
                drop(rng);
                let (first_x, first_y) = positions.first().copied().unwrap_or((x, y));
                let first = first.unwrap_or(null());
                // The skin the game recorded for the first unit, to tell whether it took the
                // selector it was given.
                let first_skin = Unit::from_ptr(first as *mut bw::Unit)
                    .and_then(|unit| bw.remembered_unit_skin(unit));
                debug!(
                    "Sandbox: {asked}: created {created} of {count}, the first at ({first_x}, \
                     {first_y}) is {first:?} with skin {first_skin:?}; rng_enable {rng_enable} -> \
                     1 while creating",
                );
            }
            SandboxAction::KillSelection => {
                let selected: Vec<Unit> = bw.client_selection().into_iter().flatten().collect();
                let erased = erase(bw, &selected, "erase the selection");
                debug!(
                    "Sandbox: erase the selection: erased {erased:?} of {} selected units",
                    selected.len(),
                );
            }
            SandboxAction::SetUpgrade {
                player,
                upgrade,
                level,
            } => set_upgrade(bw, player, upgrade, level),
            SandboxAction::SetTech {
                player,
                tech,
                researched,
            } => {
                let game = bw.game();
                if game.is_null() || player >= 8 {
                    debug!("Sandbox: set player {player}'s tech: no game or player");
                    return;
                }
                bw_dat::Game::from_ptr(game).set_tech_level(player, tech, u8::from(researched));
                debug!(
                    "Sandbox: player {player} has tech {:#x}: {researched}",
                    tech.0
                );
            }
            #[cfg(debug_assertions)]
            SandboxAction::KillInArea {
                left,
                top,
                right,
                bottom,
            } => {
                // A turret (a Siege Tank's or a Goliath's) stands where its parent does and goes
                // with it: erased on its own, it would be killed and taken off apart from it.
                let area = MapArea {
                    left,
                    top,
                    right,
                    bottom,
                };
                let (resources, inside): (Vec<Unit>, Vec<Unit>) = bw
                    .active_units()
                    .filter(|&unit| !unit.id().is_subunit() && area.touches(unit))
                    .partition(|&unit| is_map_resource(unit));
                let erased = erase(bw, &inside, "erase in an area");
                debug!(
                    "Sandbox: erase in ({left}, {top})-({right}, {bottom}): erased {erased:?} of {} \
                     units, {} of the map's resources left alone",
                    inside.len(),
                    resources.len(),
                );
            }
            SandboxAction::SetSelectionHealth { percent } => {
                let selected: Vec<Unit> = bw.client_selection().into_iter().flatten().collect();
                let percent = i32::from(percent.clamp(1, 100));
                for &unit in &selected {
                    if is_dying_or_erased(unit) {
                        continue;
                    }
                    let most = unit.id().hitpoints().max(1);
                    // At least one whole hit point: the game kills a unit left with none.
                    let points = (i64::from(most) * i64::from(percent) / 100).max(256);
                    (**unit).flingy.hitpoints = points as i32;
                }
                debug!(
                    "Sandbox: set the health of {} selected units to {percent}%",
                    selected.len()
                );
            }
            SandboxAction::BackToSetup => match mode::mode() {
                Mode::Setup | Mode::Run => mode::back_to_setup(bw),
                _ => session::ask(bw, SessionAsk::Leave),
            },
            SandboxAction::Restart => mode::restart(bw),
            SandboxAction::StartFromHere => {
                if mode::start_from_here(bw) {
                    authoring::note_position_changed();
                }
            }
            SandboxAction::Record => session::record(bw),
            #[cfg(debug_assertions)]
            SandboxAction::ActAs(player) => {
                if control::follows_selection() {
                    control::act_as(bw, player);
                }
            }
            SandboxAction::RunCommands { player, commands } => {
                match orders::run_commands(bw, player, &commands) {
                    Ok(()) => session::note_command(bw, player, &commands),
                    Err(e) => warn!(
                        "Sandbox: couldn't run command {:#04x} as player {player}: {e:?}",
                        commands.first().copied().unwrap_or(0)
                    ),
                }
            }
            SandboxAction::SetRevealMap(on) => match session::can_reveal() {
                true => reveal::set(bw, on),
                false => debug!("Sandbox: reveal the map: not while trying"),
            },
            SandboxAction::SetSpeed(speed) => match session::can_set_speed() {
                true => pace::set_speed(bw, speed),
                false => debug!("Sandbox: set the speed: an attempt runs at full speed"),
            },
            // The setup is held still until the game runs from it, and an attempt never stops.
            SandboxAction::CheckWalls(on) => walls::set(on),
            SandboxAction::SetPaused(false) if mode::mode() == Mode::Setup => {
                mode::leave_setup(bw);
                pace::set_paused(bw, false);
            }
            SandboxAction::SetPaused(paused) => match session::can_pause() {
                true => {
                    if !paused && mode::mode() == Mode::Watch {
                        session::ask(bw, SessionAsk::Continue);
                    }
                    pace::set_paused(bw, paused)
                }
                false => debug!("Sandbox: set paused to {paused}: not in {:?}", mode::mode()),
            },
            SandboxAction::StepFrame => {
                mode::leave_setup(bw);
                match session::can_pause() {
                    true => pace::ask_for_step(bw),
                    false => debug!("Sandbox: step a frame: not in {:?}", mode::mode()),
                }
            }
            SandboxAction::SaveScenario { as_new, from } => save_scenario(bw, as_new, from),
            SandboxAction::Session(asked) => match (mode::mode(), asked) {
                (
                    Mode::Setup | Mode::Run,
                    SessionAsk::Watch | SessionAsk::Try | SessionAsk::Preview,
                ) => session::open_from_setup(bw, asked),
                (Mode::Setup | Mode::Run, _) => {
                    debug!("Sandbox: {asked:?}: no scenario is played")
                }
                _ => session::ask(bw, asked),
            },
            SandboxAction::Authoring(change) => authoring::apply(bw, change),
            #[cfg(debug_assertions)]
            SandboxAction::DebugCommand { unit_type, command } => {
                debug::send_command(bw, unit_type, &command)
            }
        }
    }
}

/// Whether `action` changes the world itself, rather than how it is shown or played: an order given
/// while the game runs is part of playing it, and one given while it is `paused` sets it up.
fn changes_world(action: &SandboxAction, paused: bool) -> bool {
    match action {
        SandboxAction::SpawnUnits { .. }
        | SandboxAction::KillSelection
        | SandboxAction::SetSelectionHealth { .. }
        | SandboxAction::SetResources { .. }
        | SandboxAction::SetUpgrade { .. }
        | SandboxAction::SetTech { .. } => true,
        #[cfg(debug_assertions)]
        SandboxAction::KillInArea { .. } => true,
        SandboxAction::RunCommands { commands, .. } => {
            paused
                && commands
                    .first()
                    .is_some_and(|&id| !orders::only_selects(id))
        }
        _ => false,
    }
}

/// Saves the game as a scenario from the position `from` says. On the setup, and in a game that
/// keeps none, there is one position to save.
unsafe fn save_scenario(bw: &BwScr, as_new: bool, from: SaveFrom) {
    unsafe {
        match mode::mode() {
            Mode::Setup => scenario::save(bw, as_new),
            Mode::Run if session::is_recording() => {
                debug!("Sandbox: save the scenario: not while recording its reference run")
            }
            Mode::Run if !state::is_kept() => scenario::save(bw, as_new),
            Mode::Run => match from {
                SaveFrom::Start => {
                    let saved = state::on_setup(bw, || {
                        keep_wanted_cheat_flags(bw);
                        scenario::save(bw, as_new)
                    });
                    keep_wanted_cheat_flags(bw);
                    reveal::after_restore(bw);
                    if saved.is_none() {
                        scenario::note_not_saved();
                    }
                }
                SaveFrom::Moment => match mode::start_from_here(bw) {
                    true => {
                        authoring::note_position_changed();
                        scenario::save(bw, as_new);
                    }
                    false => scenario::note_not_saved(),
                },
            },
            _ => debug!("Sandbox: save the scenario: not while it is played"),
        }
    }
}

/// Sets `player`'s level of `upgrade`, up to the most the game gives them, and brings their units'
/// speeds in line with it: the game reads the other bonuses off the level as it needs them, and a
/// unit's speed only when an upgrade of it finishes.
unsafe fn set_upgrade(bw: &BwScr, player: u8, upgrade: UpgradeId, level: u8) {
    unsafe {
        let game = bw.game();
        if game.is_null() || player >= 8 {
            debug!("Sandbox: set player {player}'s upgrade: no game or player");
            return;
        }
        let game = bw_dat::Game::from_ptr(game);
        let level = level.min(game.upgrade_max_level(player, upgrade));
        game.set_upgrade_level(player, upgrade, level);
        let mut updated = 0;
        if let Some(apply) = bw.sandbox.apply_speed_upgrades {
            for unit in units_with_loaded(bw) {
                if unit.player() == player && !unit.id().is_building() && !is_dying_or_erased(unit)
                {
                    apply.call1(*unit);
                    updated += 1;
                }
            }
        }
        debug!(
            "Sandbox: set player {player}'s upgrade {:#x} to level {level}; the speed of {updated} \
             units looked at again",
            upgrade.0
        );
    }
}

/// A rectangle of the map, in map pixels, its edges included.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub(in crate::bw_scr) struct MapArea {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl MapArea {
    /// Whether any of `unit`'s body is in the area, as the game's own selection box decides.
    pub(in crate::bw_scr) fn touches(&self, unit: Unit) -> bool {
        let position = unit.position();
        let (x, y) = (i32::from(position.x), i32::from(position.y));
        let body = unit.id().dimensions();
        x - i32::from(body.left) <= self.right
            && x + i32::from(body.right) >= self.left
            && y - i32::from(body.top) <= self.bottom
            && y + i32::from(body.bottom) >= self.top
    }

    /// Whether the map pixel `(x, y)` is in the area.
    pub(in crate::bw_scr) fn contains(&self, (x, y): (i32, i32)) -> bool {
        (self.left..=self.right).contains(&x) && (self.top..=self.bottom).contains(&y)
    }
}

/// Whether `unit` has been killed or erased: its death order is given, whether or not a logic step
/// has started running it. A held-still world keeps an erased unit on the map, with that order not
/// yet started, until its next step; `Unit::is_dying` waits for the order to start.
pub(in crate::bw_scr) fn is_dying_or_erased(unit: Unit) -> bool {
    unit.order() == bw_dat::order::DIE
}

/// The units on the map, followed by those loaded in a transport or a Bunker on it: a loaded unit
/// isn't among the game's active units, but is still there to be killed, dying with its transport
/// if that dies first.
pub(in crate::bw_scr) unsafe fn units_with_loaded(bw: &BwScr) -> Vec<Unit> {
    unsafe {
        let mut units: Vec<Unit> = bw.active_units().collect();
        if let Some(array) = bw.unit_array() {
            let loaded: Vec<Unit> = units
                .iter()
                .filter(|x| x.has_loaded_units())
                .flat_map(|x| x.loaded_units(&array))
                .collect();
            for unit in loaded {
                if !units.contains(&unit) {
                    units.push(unit);
                }
            }
        }
        units
    }
}

/// Makes a unit just created drawn for the players who can see where it stands. The game works its
/// sprite's vision mask out at its next step, which an edited game, held still, doesn't take; until
/// then a building another player owns would be drawn for nobody.
unsafe fn show_to_who_sees_it(bw: &BwScr, unit: Unit) {
    unsafe {
        let game = bw_dat::Game::from_ptr(bw.game());
        let Some(flags) = bw.map_tile_flags_slice(game) else {
            return;
        };
        let width = i32::from(game.map_width_tiles());
        let height = i32::from(game.map_height_tiles());
        let position = unit.position();
        let (x, y) = (i32::from(position.x), i32::from(position.y));
        let body = unit.id().dimensions();
        let tile = |pixel: i32, tiles: i32| (pixel / 32).clamp(0, tiles - 1);
        let (left, right) = (
            tile(x - i32::from(body.left), width),
            tile(x + i32::from(body.right), width),
        );
        let (top, bottom) = (
            tile(y - i32::from(body.top), height),
            tile(y + i32::from(body.bottom), height),
        );
        // Each tile's low byte has a bit set for every player who can't see it.
        let mut seen_by = 0u8;
        for y in top..=bottom {
            for x in left..=right {
                if let Some(&flags) = flags.get((y * width + x) as usize) {
                    seen_by |= !(flags as u8);
                }
            }
        }
        for part in [Some(unit), unit.subunit_linked()].into_iter().flatten() {
            if let Some(sprite) = part.sprite() {
                (**sprite).visibility_mask |= seen_by;
            }
        }
    }
}

/// Erases `units`: each living one is removed the way a map's Remove Unit trigger removes it, with
/// no death and nothing left behind. The Die order it is given is then run at once, as the game's
/// next step would run it, so that the unit is off the map, out of the supply counts and every
/// selection, and forgotten by other units' orders before anything else happens: a held-still
/// world takes no step. Units that die with an erased one (the passengers of a transport, a
/// Carrier's or Reaver's hangar, a silo's missile, a unit in training) are removed along with it.
/// The slots are freed by the game's next unit step. Returns how many were erased, or `None`
/// without the engine function that does it.
unsafe fn erase(bw: &BwScr, units: &[Unit], asked: &str) -> Option<usize> {
    unsafe {
        let Some(kill_unit) = bw.sandbox.kill_unit else {
            debug!("Sandbox: {asked}: kill_unit unavailable");
            return None;
        };
        let rng = SyncedRngEnabled::new(&bw.enable_rng);
        // Units that were already waiting to die are left to the game.
        let waiting = waiting_to_die(bw);
        let mut erased = Vec::new();
        for &unit in units {
            // A unit already dying or erased is left to finish.
            if is_dying_or_erased(unit) {
                continue;
            }
            (**unit).order_flags |= REMOVE_WITHOUT_DEATH;
            kill_unit.call1(*unit);
            // The game refuses Die to a unit when its order pool runs low. Such a unit lives on,
            // and is to die the usual way when it is killed later.
            if !is_dying_or_erased(unit) {
                (**unit).order_flags &= !REMOVE_WITHOUT_DEATH;
                continue;
            }
            erased.push(*unit);
        }
        let removed_at_once = match bw.sandbox.order_die {
            Some(order_die) => {
                let mut pending = erased.clone();
                // Each unit's Die order is run at most once: one the Die step leaves waiting to
                // die is found again by the search for those dying with it, and would be taken up
                // again for ever.
                let mut taken: Vec<*mut bw::Unit> = Vec::new();
                let mut removed = 0;
                while let Some(unit) = pending.pop() {
                    if taken.contains(&unit) {
                        continue;
                    }
                    taken.push(unit);
                    // Only a Die order that hasn't started running is run here.
                    let given_die = Unit::from_ptr(unit).is_some_and(|x| {
                        x.order() == bw_dat::order::DIE && (*unit).order_state == 0
                    });
                    if !given_die {
                        continue;
                    }
                    order_die.call1(unit);
                    removed += 1;
                    for killed in waiting_to_die(bw) {
                        if !waiting.contains(&killed)
                            && !pending.contains(&killed)
                            && !taken.contains(&killed)
                        {
                            (*killed).order_flags |= REMOVE_WITHOUT_DEATH;
                            pending.push(killed);
                        }
                    }
                }
                removed
            }
            None => {
                // Without the Die order's step the game removes them at its next step; until then
                // they are kept from being drawn. What is drawn follows the sprite's vision mask,
                // which the game works out again at that step. The sprite's hidden flag is left for
                // the removal to set: the step that removes a unit whose sprite already has it
                // crashes.
                for &unit in &erased {
                    let unit = Unit::from_ptr(unit).expect("erased units aren't null");
                    for part in [Some(unit), unit.subunit_linked()].into_iter().flatten() {
                        if let Some(sprite) = part.sprite() {
                            (**sprite).visibility_mask = 0;
                        }
                    }
                }
                0
            }
        };
        drop(rng);
        if !erased.is_empty() {
            let left: Vec<*mut bw::Unit> = bw
                .client_selection()
                .into_iter()
                .flatten()
                .map(|unit| *unit)
                .filter(|unit| !erased.contains(unit))
                .collect();
            bw.engine_select(&left);
        }
        debug!(
            "Sandbox: {asked}: {} erased, {removed_at_once} taken off the map at once",
            erased.len(),
        );
        Some(erased.len())
    }
}

/// Whether `unit` is one of the map's mineral fields or geysers: a neutral unit that holds
/// resources. A gas building holds them too, but is a player's.
fn is_map_resource(unit: Unit) -> bool {
    unit.player() == NEUTRAL_PLAYER && unit.id().is_resource_container()
}

/// The player the map's neutral units belong to.
const NEUTRAL_PLAYER: u8 = 11;

/// `Unit::order_flags`: the unit is removed rather than killed when its death order runs.
const REMOVE_WITHOUT_DEATH: u8 = 0x4;

/// Every unit that has been given the Die order and hasn't run it yet: one with a sprite, the Die
/// order and its first order state. A unit whose Die order ran has the next state, and a freed
/// slot has no sprite.
unsafe fn waiting_to_die(bw: &BwScr) -> Vec<*mut bw::Unit> {
    unsafe {
        let Some(array) = bw.unit_array() else {
            return Vec::new();
        };
        (0..array.len() as u32)
            .filter_map(|i| array.get_by_index(i))
            .filter(|&unit| {
                unit.sprite().is_some()
                    && unit.order() == bw_dat::order::DIE
                    && (**unit).order_state == 0
            })
            .map(|unit| *unit)
            .collect()
    }
}

/// Turns the synced RNG on for as long as it lives, then puts back the value it had.
///
/// The engine's simulation functions draw from the synced RNG, which the game turns on only while
/// a logic step simulates its frame and runs its commands. The sandbox's actions run before that,
/// with it off, and the game answers a draw made while it is off with a silent error report that
/// stalls the game for most of a second. Only the actions that run simulation functions turn it
/// on, so that the client-side work the others do is still reported if it ever draws from it.
struct SyncedRngEnabled<'a> {
    enable: &'a Value<u32>,
    /// The value it had before, which is put back.
    previous: u32,
}

impl<'a> SyncedRngEnabled<'a> {
    unsafe fn new(enable: &'a Value<u32>) -> SyncedRngEnabled<'a> {
        unsafe {
            let previous = enable.resolve();
            enable.write(1);
            SyncedRngEnabled { enable, previous }
        }
    }
}

impl Drop for SyncedRngEnabled<'_> {
    fn drop(&mut self) {
        unsafe { self.enable.write(self.previous) };
    }
}

/// The game, and the local player's id when it is one of the eight players that hold resources.
unsafe fn game_and_local_player(bw: &BwScr) -> Option<(bw_dat::Game, u8)> {
    unsafe {
        let game = bw.game();
        let player = u8::try_from(bw.local_player_id.resolve())
            .ok()
            .filter(|&player| player < 8)?;
        (!game.is_null()).then(|| (bw_dat::Game::from_ptr(game), player))
    }
}

/// What the overlay's sandbox controls show of a sandbox game's powers for one frame.
pub struct PanelState {
    /// Whether cheat flags can be set: the analysis found them.
    pub has_cheat_flags: bool,
    /// The cheat flags the player has turned on, which are written into the game every step.
    pub wanted_cheat_flags: u32,
    /// Whether units can be created: all three of the functions that do it were found.
    pub can_spawn: bool,
    /// Whether units can be killed: `kill_unit` was found.
    pub can_kill: bool,
    /// The setup.
    pub state: StatePanel,
    /// Whether the map is revealed.
    pub map_revealed: bool,
    /// The speed the simulation runs at.
    pub speed: Speed,
    /// Whether the speed can be changed: the game loop's step tick was found.
    pub can_change_speed: bool,
    /// Whether the simulation is paused.
    pub paused: bool,
    pub mode: Mode,
    /// How many frames the game has run on from the setup.
    pub clock: u32,
    /// Whether going back to the setup would drop something the person changed since.
    pub edited: bool,
    /// The players of the game: the person, then the computers.
    pub players: Vec<PlayerPanel>,
    /// The player the person acts as, themselves included.
    pub acting_as: Option<u8>,
    /// What the first selected unit is doing.
    pub selection_order: Option<OrderView>,
    /// The scenario controls.
    pub scenario: overlay_ui::sandbox::ScenarioView,
    /// Whether the gaps between buildings can be checked: the map's terrain could be read.
    pub can_check_walls: bool,
    /// The gaps beside the buildings and what gets through them, while they are checked.
    pub walls: Option<Arc<Vec<WallGap>>>,
    /// The scenario played, while one is.
    pub session: Option<SessionPanel>,
    /// What the builder makes of the scenario, where the game can save one.
    pub draft: Option<DraftPanel>,
    /// How many units of each kind each player has on the setup: by player, kind and count.
    pub roster: Vec<(u8, u16, u32)>,
}

/// One player of a sandbox game, as the controls show them.
pub struct PlayerPanel {
    pub id: u8,
    pub race: Option<SpawnRace>,
    /// Whether this is the person playing.
    pub you: bool,
    /// Whether this is a computer whose AI is off.
    pub ai_off: bool,
    pub minerals: u32,
    pub gas: u32,
}

/// The sandbox controls' view of the sandbox powers, or `None` outside a sandbox game.
pub(super) unsafe fn panel_state(bw: &BwScr) -> Option<PanelState> {
    if !game_thread::is_sandbox() {
        return None;
    }
    let (speed, paused) = pace::panel();
    // The starting cheats show as on from the first frame drawn, even one drawn before the first
    // logic step turns them on.
    let pending = match bw.first_game_logic_frame_done.load(Ordering::Relaxed) {
        true => CheatSetting::default(),
        false => conditions::cheats_pending(),
    };
    unsafe {
        let players = players(bw);
        let scenario = scenario::panel(bw);
        let draft = match scenario.unavailable {
            None => authoring::panel(bw),
            Some(_) => None,
        };
        let roster = match draft.is_some() {
            true => authoring::setup_roster(bw),
            false => Vec::new(),
        };
        Some(PanelState {
            map_revealed: reveal::is_revealed() || pending.reveal_map,
            speed,
            can_change_speed: bw.next_game_step_tick.is_some(),
            paused,
            has_cheat_flags: bw.sandbox.cheat_flags.is_some(),
            wanted_cheat_flags: WANTED_CHEAT_FLAGS.load(Ordering::Relaxed) | pending.flags,
            can_spawn: bw.sandbox.unit_creation.is_some(),
            can_kill: bw.sandbox.kill_unit.is_some(),
            state: state::panel(),
            mode: mode::mode(),
            clock: mode::clock_at(bw.rollback_frame_count().unwrap_or(0)),
            can_check_walls: walls::can_check(bw),
            walls: walls::found(bw),
            edited: mode::has_edits_to_lose(),
            players,
            acting_as: control::acting_as(bw),
            selection_order: bw
                .client_selection()
                .into_iter()
                .flatten()
                .next()
                .map(|unit| order_view(unit)),
            scenario,
            session: session::panel(bw),
            draft,
            roster,
        })
    }
}

/// The game's players as the controls list them: the person first, then each computer, its AI on
/// or off.
unsafe fn players(bw: &BwScr) -> Vec<PlayerPanel> {
    unsafe {
        let game = bw.game();
        if game.is_null() {
            return Vec::new();
        }
        let game = bw_dat::Game::from_ptr(game);
        let person = control::person(bw);
        let mut players: Vec<PlayerPanel> = (0..8u8)
            .filter(|&id| {
                let player_type = (*bw.players().add(usize::from(id))).player_type;
                Some(id) == person
                    || matches!(
                        player_type,
                        bw::PLAYER_TYPE_COMPUTER | bw::PLAYER_TYPE_LOBBY_COMPUTER
                    )
                    || computer_ai::is_ai_off(id)
            })
            .map(|id| PlayerPanel {
                id,
                race: match (*bw.players().add(usize::from(id))).race {
                    0 => Some(SpawnRace::Zerg),
                    1 => Some(SpawnRace::Terran),
                    2 => Some(SpawnRace::Protoss),
                    _ => None,
                },
                you: Some(id) == person,
                ai_off: computer_ai::is_ai_off(id),
                minerals: game.minerals(id),
                gas: game.gas(id),
            })
            .collect();
        players.sort_by_key(|x| !x.you);
        players
    }
}

/// What `unit` is doing, as the order a player would have given it.
unsafe fn order_view(unit: Unit) -> OrderView {
    use crate::sandbox_scenario::ScenarioOrder;
    unsafe {
        let orders = scenario::unit_orders(unit);
        let current = orders.current.order.0;
        match scenario::intent(&orders) {
            ScenarioOrder::Move { x, y } => OrderView::Move { x, y },
            ScenarioOrder::AttackMove { x, y } => OrderView::AttackMove { x, y },
            ScenarioOrder::Patrol { x, y, .. } => OrderView::Patrol { x, y },
            ScenarioOrder::Hold => OrderView::Hold,
            ScenarioOrder::AttackUnit { .. } => OrderView::Attack,
            ScenarioOrder::Gather { .. } if (0x51..=0x54).contains(&current) => {
                OrderView::GatherGas
            }
            ScenarioOrder::Gather { .. } => OrderView::GatherMinerals,
            ScenarioOrder::None if is_idle(unit) => OrderView::Idle,
            ScenarioOrder::None => OrderView::Busy,
        }
    }
}

/// The orders a unit waits on while it has been given none: stopping, the guard orders of units,
/// turrets and bunkers, and a building's. A unit's own first and idle orders count as well.
const IDLE_ORDERS: [u8; 6] = [0x01, 0x02, 0x03, 0x04, 0x05, 0x17];

/// Whether `unit` waits for an order, doing nothing it was told to.
fn is_idle(unit: Unit) -> bool {
    let current = unit.order().0;
    IDLE_ORDERS.contains(&current)
        || [
            unit.id().human_init_order().0,
            unit.id().return_to_idle_order().0,
        ]
        .contains(&current)
}

/// The engine function and global pointers the powers act through, each `None` where the analysis
/// could not find it. A power whose engine pieces are missing is left unavailable.
pub(super) struct SandboxEngine {
    cheat_flags: Option<Value<u32>>,
    unit_creation: Option<UnitCreation>,
    /// `kill_unit(this = unit)`.
    kill_unit: Option<Thiscall<unsafe extern "C" fn(*mut bw::Unit)>>,
    /// `unit_apply_speed_upgrades(this = unit)`, which brings a unit's speed and cooldown in line
    /// with its player's upgrades.
    apply_speed_upgrades: Option<Thiscall<unsafe extern "C" fn(*mut bw::Unit)>>,
    /// `order_die(this = unit)`, which takes a unit given Die off the map at once.
    order_die: Option<Thiscall<unsafe extern "C" fn(*mut bw::Unit)>>,
    /// `create_starting_units()`, which makes every player's starting units of a melee game at
    /// their start locations. Hooked to start the players at the start locations the setup picked.
    pub(super) create_starting_units: Option<scr_analysis::VirtualAddress>,
    /// The address of the eight players' trigger list headers.
    player_trigger_lists: Option<scarf::Operand<'static>>,
}

/// The three functions the game makes a unit with: `create_unit` makes it, and the finishing
/// functions complete it the way the game completes every unit it creates. Zerg buildings also get
/// their creep from the two creep functions, when both were found.
struct UnitCreation {
    create_unit: CreateUnit,
    /// `finish_unit_pre(this = unit)`.
    finish_unit_pre: Thiscall<unsafe extern "C" fn(*mut bw::Unit)>,
    /// `finish_unit_post(this = unit)`.
    finish_unit_post: Thiscall<unsafe extern "C" fn(*mut bw::Unit)>,
    creep: Option<CreepPlacement>,
}

/// The game's functions that lay a Zerg building's creep.
struct CreepPlacement {
    place_creep_rect: PlaceCreepRect,
    /// `stop_creep_disappearing_at_building(unit)`.
    stop_receding: unsafe extern "C" fn(*mut bw::Unit),
}

/// `place_creep_rect(x_tile, y_tile, width_tiles, height_tiles, skip_corners)`: creep on each
/// tile of the rectangle that is on the map, can take creep and no building occupies.
type PlaceCreepRect = unsafe extern "C" fn(i32, i32, i32, i32, u32);

/// The Zerg buildings that spread creep around them once complete: Hatchery, Lair, Hive, Creep
/// Colony, Spore Colony and Sunken Colony.
const CREEP_SPREADING: [UnitId; 6] = [
    bw_dat::unit::HATCHERY,
    bw_dat::unit::LAIR,
    bw_dat::unit::HIVE,
    bw_dat::unit::CREEP_COLONY,
    bw_dat::unit::SPORE_COLONY,
    bw_dat::unit::SUNKEN_COLONY,
];

/// The tile flag of a tile a landed building stands on.
const OCCUPIED_TILE: u32 = 0x0800_0000;

/// The tiles under a building of `unit_id` standing at `(x, y)`, as `(left, top, width, height)`.
fn footprint_tiles(unit_id: UnitId, (x, y): (i32, i32)) -> (i32, i32, i32, i32) {
    let placement = unit_id.placement();
    let (width, height) = (i32::from(placement.width), i32::from(placement.height));
    (
        (x - width / 2) / 32,
        (y - height / 2) / 32,
        width / 32,
        height / 32,
    )
}

/// The indexes of the on-map tiles of `(left, top, width, height)`.
unsafe fn tile_indexes(bw: &BwScr, (left, top, width, height): (i32, i32, i32, i32)) -> Vec<usize> {
    unsafe {
        let game = bw_dat::Game::from_ptr(bw.game());
        let map_width = i32::from(game.map_width_tiles());
        let map_height = i32::from(game.map_height_tiles());
        let mut tiles = Vec::new();
        for y in top.max(0)..(top + height).min(map_height) {
            for x in left.max(0)..(left + width).min(map_width) {
                tiles.push((y * map_width + x) as usize);
            }
        }
        tiles
    }
}

/// Clears the occupied flag of the tiles under `unit`, a building just made, that no other landed
/// building stands on, and returns the indexes of the tiles it changed.
unsafe fn free_own_footprint(bw: &BwScr, unit: Unit) -> Vec<usize> {
    unsafe {
        let footprint_of = |unit: Unit| {
            let position = unit.position();
            let position = (i32::from(position.x), i32::from(position.y));
            tile_indexes(bw, footprint_tiles(unit.id(), position))
        };
        let mut tiles = footprint_of(unit);
        for other in bw.active_units() {
            if other != unit && other.is_landed_building() {
                let shared = footprint_of(other);
                tiles.retain(|x| !shared.contains(x));
            }
        }
        let game = bw_dat::Game::from_ptr(bw.game());
        let Some(flags) = bw.map_tile_flags_mut(game) else {
            return Vec::new();
        };
        tiles.retain(|&i| flags[i] & OCCUPIED_TILE != 0);
        set_occupied_at_flags(flags, &tiles, false);
        tiles
    }
}

/// Sets or clears the occupied flag of the tiles at `indexes`.
unsafe fn set_occupied_at(bw: &BwScr, indexes: &[usize], on: bool) {
    unsafe {
        let game = bw_dat::Game::from_ptr(bw.game());
        if let Some(flags) = bw.map_tile_flags_mut(game) {
            set_occupied_at_flags(flags, indexes, on);
        }
    }
}

fn set_occupied_at_flags(flags: &mut [u32], indexes: &[usize], on: bool) {
    for &i in indexes {
        match on {
            true => flags[i] |= OCCUPIED_TILE,
            false => flags[i] &= !OCCUPIED_TILE,
        }
    }
}

/// The units.dat flag of the types whose creep at completion reaches past their footprint: the
/// Hatchery, Lair and Hive.
const WIDE_COMPLETION_CREEP: u32 = 0x8000_0000;

/// The tiles a completed building of `unit_id` standing at `(x, y)` lays creep on, as
/// `(left, top, width, height, skip_corners)`, or `None` for a type that lays none: what the game
/// gives a unit its Create Unit trigger makes. A building that spreads creep gets the creep it
/// lays when it completes: the Hatchery family its footprint widened by two tiles on each side and
/// one above and below, without the corners, the colonies their footprint. Any other building that
/// needs creep to stand gets its footprint.
fn creep_rect(unit_id: UnitId, (x, y): (i32, i32)) -> Option<(i32, i32, i32, i32, u32)> {
    let spreads = CREEP_SPREADING.contains(&unit_id);
    if !spreads && !unit_id.require_creep() {
        return None;
    }
    let (left, top, width, height) = footprint_tiles(unit_id, (x, y));
    Some(
        match spreads && unit_id.flags() & WIDE_COMPLETION_CREEP != 0 {
            true => (left - 2, top - 1, width + 4, height + 2, 1),
            false => (left, top, width, height, 0),
        },
    )
}

/// `create_unit(unit_id, x, y, player, skin)`, which returns null when it could make no unit. Its
/// arguments are all passed on the stack on i686, and the caller removes them, as with the game's
/// other free functions.
///
/// `skin` points to the unit's skin selector, a `u16` the game copies into its unit skin map under
/// the new unit's id. It is read unconditionally, so it must never be null.
type CreateUnit = unsafe extern "C" fn(u32, i32, i32, u32, *const u16) -> *mut bw::Unit;

/// The skin selector a unit of `player`'s own is made with: the player in both bytes, the way the
/// game's unit skin map holds it for neutral units (`0x0b0b`, player 11). The skin map readers in
/// this crate take the low byte as the player whose skins the unit is drawn with; what the high byte
/// selects apart from that is unknown, so it is given the same player the game gives it there.
fn skin_selector(player: u8) -> u16 {
    u16::from_le_bytes([player, player])
}

impl UnitCreation {
    /// Makes and completes one unit, or returns `None` when the game made none. A Zerg building
    /// gets the creep the game's Create Unit trigger gives one, laid before it is finished, and
    /// kept from receding once it is.
    unsafe fn create(
        &self,
        bw: &BwScr,
        unit_id: UnitId,
        x: i32,
        y: i32,
        player: u8,
    ) -> Option<Unit> {
        unsafe {
            let skin = skin_selector(player);
            let unit = (self.create_unit)(u32::from(unit_id.0), x, y, u32::from(player), &skin);
            let unit = Unit::from_ptr(unit)?;
            let position = (i32::from(unit.position().x), i32::from(unit.position().y));
            let creep = self.creep.as_ref().zip(creep_rect(unit_id, position));
            if let Some((creep, (left, top, width, height, skip_corners))) = creep {
                // The creep goes under the building too, but the game lays none on a tile a
                // building occupies, as the building just made already does. So the footprint is
                // taken as free while it is laid, the way the game's own completion of a Zerg
                // building lays it, apart from the tiles another building it overlaps stands on:
                // no creep is laid under that building.
                let freed = free_own_footprint(bw, unit);
                (creep.place_creep_rect)(left, top, width, height, skip_corners);
                set_occupied_at(bw, &freed, true);
            }
            self.finish_unit_pre.call1(*unit);
            self.finish_unit_post.call1(*unit);
            if let Some((creep, _)) = creep {
                (creep.stop_receding)(*unit);
            }
            if unit_id.is_gas_building() {
                take_geyser_under(bw, unit);
            }
            Some(unit)
        }
    }

    /// Lays creep on the tiles of each run, with the game's own function for a rectangle of creep:
    /// on each that can take creep and no building occupies. Returns `false`, laying none, when
    /// that function wasn't found. Each run is cut to the map first: the game writes the tiles it
    /// is given without looking at where the map ends, and a scenario's map can be one of another
    /// size under the same name.
    unsafe fn place_creep(&self, bw: &BwScr, runs: &[CreepRun]) -> bool {
        let Some(creep) = &self.creep else {
            return false;
        };
        let (width, height) = unsafe {
            let game = bw_dat::Game::from_ptr(bw.game());
            (game.map_width_tiles(), game.map_height_tiles())
        };
        let mut cut = 0;
        for run in runs {
            let Some((x, y, length)) = creep_run_on_map(run, (width, height)) else {
                cut += 1;
                continue;
            };
            unsafe {
                (creep.place_creep_rect)(i32::from(x), i32::from(y), i32::from(length), 1, 0);
            }
        }
        if cut != 0 {
            warn!("Sandbox scenario: {cut} creep runs off the {width}x{height} map left out");
        }
        true
    }
}

/// Takes the geyser `building`, a gas building just made, stands on off the map, the gas it held
/// left in the building. A gas building the game builds is the geyser it went on, made its
/// builder's, and leaves a geyser where it stood once destroyed; the one the game's Create Unit
/// makes is a new unit, which would leave the geyser on the map under it.
unsafe fn take_geyser_under(bw: &BwScr, building: Unit) {
    unsafe {
        let position = building.position();
        let geysers: Vec<Unit> = bw
            .active_units()
            .filter(|x| {
                x.id() == bw_dat::unit::VESPENE_GEYSER
                    && (x.position().x, x.position().y) == (position.x, position.y)
                    && !is_dying_or_erased(*x)
            })
            .collect();
        let Some(geyser) = geysers.first() else {
            return;
        };
        (**building).unit_specific2.resource.amount = geyser.resource_amount();
        erase(
            bw,
            &geysers,
            "take the geyser under a gas building off the map",
        );
    }
}

/// `run` as `(x, y, length)` in tiles, cut to a map `width` by `height` tiles: `None` when none of
/// it is on the map.
fn creep_run_on_map(run: &CreepRun, (width, height): (u16, u16)) -> Option<(u16, u16, u16)> {
    let (x, y) = (run.x(), run.y());
    if x >= width || y >= height {
        return None;
    }
    let length = run.length().min(width - x);
    (length > 0).then_some((x, y, length))
}

impl SandboxEngine {
    pub(super) fn analyze(
        analysis: &mut Analysis<'_>,
        ctx: &'static scarf::OperandContext<'static>,
    ) -> SandboxEngine {
        let cheat_flags = analysis.cheat_flags().map(|op| Value::new(ctx, op));
        let creep = (|| {
            let place_creep_rect = analysis.place_creep_rect()?;
            let stop_receding = analysis.stop_creep_disappearing_at_building()?;
            Some(CreepPlacement {
                place_creep_rect: unsafe {
                    mem::transmute::<usize, PlaceCreepRect>(place_creep_rect.0 as usize)
                },
                stop_receding: unsafe {
                    mem::transmute::<usize, unsafe extern "C" fn(*mut bw::Unit)>(
                        stop_receding.0 as usize,
                    )
                },
            })
        })();
        if creep.is_none() {
            warn!(
                "Could not find the creep functions; Zerg buildings the sandbox makes get no creep"
            );
        }
        let unit_creation = (|| {
            let create_unit = analysis.create_unit()?;
            let finish_unit_pre = analysis.finish_unit_pre()?;
            let finish_unit_post = analysis.finish_unit_post()?;
            Some(UnitCreation {
                create_unit: unsafe { mem::transmute::<usize, CreateUnit>(create_unit.0 as usize) },
                finish_unit_pre: Thiscall::foreign(finish_unit_pre.0 as usize),
                finish_unit_post: Thiscall::foreign(finish_unit_post.0 as usize),
                creep,
            })
        })();
        let kill_unit = analysis
            .kill_unit()
            .map(|kill_unit| Thiscall::foreign(kill_unit.0 as usize));
        let apply_speed_upgrades = analysis
            .unit_apply_speed_upgrades()
            .map(|apply| Thiscall::foreign(apply.0 as usize));
        if apply_speed_upgrades.is_none() {
            warn!(
                "Could not find unit_apply_speed_upgrades; a speed upgrade set in a sandbox reaches \
                 only units made after it"
            );
        }
        let order_die = analysis
            .order_die()
            .map(|order_die| Thiscall::foreign(order_die.0 as usize));
        if order_die.is_none() {
            warn!("Could not find order_die; an erased unit stays until the game's next step");
        }
        if cheat_flags.is_none() || unit_creation.is_none() || kill_unit.is_none() {
            warn!(
                "Could not find all of the sandbox powers' engine pieces: cheat_flags={}, \
                 unit_creation={}, kill_unit={}",
                cheat_flags.is_some(),
                unit_creation.is_some(),
                kill_unit.is_some(),
            );
        }
        let create_starting_units = analysis.create_starting_units();
        if create_starting_units.is_none() {
            warn!("Could not find create_starting_units; a sandbox game starts where it's put");
        }
        SandboxEngine {
            cheat_flags,
            unit_creation,
            kill_unit,
            apply_speed_upgrades,
            order_die,
            create_starting_units,
            player_trigger_lists: analysis
                .player_trigger_lists()
                .map(|op| ctx.copy_operand(op)),
        }
    }
}

#[cfg(test)]
mod test {
    use overlay_ui::sandbox::Cheat;

    use super::{cheat_flag, creep_run_on_map, panel_cheat_flags, skin_selector};
    use crate::sandbox_scenario::CreepRun;

    #[test]
    fn creep_runs_are_cut_to_the_map() {
        let map = (64, 32);
        assert_eq!(creep_run_on_map(&CreepRun(3, 10, 5), map), Some((10, 3, 5)));
        assert_eq!(
            creep_run_on_map(&CreepRun(3, 60, 10), map),
            Some((60, 3, 4))
        );
        assert_eq!(creep_run_on_map(&CreepRun(32, 0, 4), map), None);
        assert_eq!(creep_run_on_map(&CreepRun(0, 64, 4), map), None);
        assert_eq!(creep_run_on_map(&CreepRun(0, 0, 0), map), None);
    }

    #[test]
    fn a_skin_selector_names_its_player_in_both_bytes() {
        assert_eq!(skin_selector(11), 0x0b0b);
        assert_eq!(skin_selector(0), 0);
        assert_eq!(skin_selector(3), 0x0303);
    }

    #[test]
    fn every_flag_cheat_has_its_own_bit() {
        let bits: Vec<u32> = Cheat::ALL.into_iter().filter_map(cheat_flag).collect();
        assert_eq!(panel_cheat_flags().count_ones() as usize, bits.len());
    }
}
