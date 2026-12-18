//! Powers over a sandbox game, which the local player plays alone: setting the cheat flags, adding
//! resources, creating units, killing the selected ones or those in an area, saving the whole
//! simulation to put it back later ([`state`]), showing the whole map ([`reveal`]), and pausing the
//! simulation or changing its speed ([`pace`]). The game can start with some of the cheats on and
//! with other resources than usual ([`conditions`]), and its players at start locations its setup
//! picked ([`start`]). It can be saved as a scenario, and started from one ([`scenario`]). Nobody
//! in it is ever defeated ([`defeat`]).
//!
//! The overlay's sandbox controls only queue what the player asks for. Everything queued is carried
//! out at one fixed point, the start of a logic step before it simulates its frame, so every power
//! changes the simulation between frames and in the order it was asked for. While the simulation
//! is paused, that point is each time the game loop calls for a logic step that doesn't run. The
//! starting conditions are applied at that point too, at the first logic step.
//!
//! The cheats the player has on outlast putting back a saved state, but a reset to the start puts
//! back the cheats the game started with, and an Undo of that reset the cheats it replaced.
//!
//! The game can clear the cheat flags after they are written, so the flags the player turned on are
//! kept as a wanted mask and written into the game again on both sides of every logic step. Each
//! time the game is found to have changed them since they were last written, that is counted and
//! logged, apart for changes made during a step and between steps.

use std::mem;
use std::ptr::null;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::{Duration, Instant};

use bw_dat::UnitId;
use overlay_ui::sandbox::{Cheat, SpawnOwner};
use parking_lot::Mutex;
use scr_analysis::{Analysis, scarf};

use super::thiscall::Thiscall;
use super::{BwScr, Value};
use crate::bw::unit::Unit;
use crate::bw::{self, Bw};
use crate::game_thread;

mod computer_ai;
pub(super) mod conditions;
mod defeat;
#[cfg(debug_assertions)]
mod order_probe;
mod orders;
mod pace;
mod reveal;
mod scenario;
mod start;
mod state;

use conditions::CheatSetting;
pub(super) use orders::running_commands;
pub(super) use start::create_starting_units;
use start::log_starting_players;

pub use pace::{SPEEDS, Speed};
pub use scenario::saved as scenario_saved;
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
    /// Adds to the local player's minerals and gas.
    AddResources { minerals: u32, gas: u32 },
    /// Creates `count` finished units of `unit_id` for `owner`, spread out around the map pixel
    /// `(x, y)`.
    SpawnUnits {
        unit_id: UnitId,
        owner: SpawnOwner,
        count: u32,
        x: i32,
        y: i32,
    },
    /// Kills every unit the local player has selected.
    KillSelection,
    /// Kills every unit, whoever owns it, standing inside the map pixels from `(left, top)` to
    /// `(right, bottom)`.
    KillInArea {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    },
    /// Saves the simulation's state, in place of the one saved before.
    SaveState,
    /// Puts back the state saved last.
    RestoreState,
    /// Puts back the state the game started from, and the cheats it started with.
    ResetToStart,
    /// Puts back the state the last restore replaced, and the cheats a reset replaced.
    Undo,
    /// Shows the local player the whole map (`true`) or only what they see again.
    SetRevealMap(bool),
    /// Sets the speed the simulation runs at.
    SetSpeed(Speed),
    /// Pauses the simulation (`true`) or resumes it.
    SetPaused(bool),
    /// Simulates one frame while paused.
    StepFrame,
    /// Saves the game as a scenario, over the one it was started from or last saved as unless
    /// `as_new` is set (see [`scenario`]).
    SaveScenario { as_new: bool },
    /// TEMPORARY, debug builds only: runs `order_probe`.
    #[cfg(debug_assertions)]
    OrderProbe,
}

static PENDING: Mutex<Vec<SandboxAction>> = Mutex::new(Vec::new());

/// The cheat flags the player has turned on, which every logic step writes into the game again.
static WANTED_CHEAT_FLAGS: AtomicU32 = AtomicU32::new(0);

/// The cheats a reset to the start replaced, while the state it replaced is the one an Undo puts
/// back.
static UNDO_CHEATS: Mutex<Option<CheatSetting>> = Mutex::new(None);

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
        log_starting_players(bw);
        state::capture_start_if_due(bw);
        let actions = mem::take(&mut *PENDING.lock());
        for action in actions {
            apply(bw, action);
        }
        #[cfg(debug_assertions)]
        order_probe::on_step(bw);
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
    }
}

/// Runs what a call of the game loop for a logic step comes to, `step` running one logic step
/// followed by [`after_step`]: just that one outside a sandbox game and for its first step, and
/// otherwise as many as the sandbox's pause and speed call for (see [`pace`]).
pub(super) unsafe fn run_logic_steps(bw: &BwScr, mut step: impl FnMut() -> usize) -> usize {
    if !game_thread::is_sandbox() || !bw.first_game_logic_frame_done.load(Ordering::Relaxed) {
        return step();
    }
    unsafe { pace::run(bw, step) }
}

/// Whether the fog mask is to draw no fog: the map of a sandbox game is revealed.
pub(super) fn map_revealed() -> bool {
    game_thread::is_sandbox() && reveal::is_revealed()
}

/// Forgets the states saved in the previous game, and puts the cheats, the map's reveal, the pause
/// and the speed back as a game starts, which applies its starting conditions again.
pub(super) fn reset_for_game_init() {
    state::reset_for_game_init();
    reveal::reset_for_game_init();
    pace::reset_for_game_init();
    conditions::reset_for_game_init();
    computer_ai::reset_for_game_init();
    scenario::reset_for_game_init();
    #[cfg(debug_assertions)]
    order_probe::reset_for_game_init();
    WANTED_CHEAT_FLAGS.store(0, Ordering::Relaxed);
    *UNDO_CHEATS.lock() = None;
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
            SandboxAction::AddResources { minerals, gas } => {
                let Some((game, player)) = game_and_local_player(bw) else {
                    debug!("Sandbox: add {minerals} minerals and {gas} gas: no game or player");
                    return;
                };
                game.set_minerals(player, game.minerals(player).saturating_add(minerals));
                game.set_gas(player, game.gas(player).saturating_add(gas));
                debug!(
                    "Sandbox: add {minerals} minerals and {gas} gas to player {player}: now {} \
                     minerals, {} gas",
                    game.minerals(player),
                    game.gas(player),
                );
            }
            SandboxAction::SpawnUnits {
                unit_id,
                owner,
                count,
                x,
                y,
            } => {
                let Some(player) = spawn_player(bw, owner) else {
                    debug!("Sandbox: spawn for {owner:?}: no local player");
                    return;
                };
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
                    let unit = creation.create(unit_id, x, y, player);
                    first.get_or_insert(unit.map_or(null(), |unit| *unit));
                    if unit.is_some() {
                        created += 1;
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
                let Some(kill_unit) = bw.sandbox.kill_unit else {
                    debug!("Sandbox: kill selection: kill_unit unavailable");
                    return;
                };
                let selected: Vec<Unit> = bw.client_selection().into_iter().flatten().collect();
                let mut killed = 0;
                let rng = SyncedRngEnabled::new(&bw.enable_rng);
                for &unit in &selected {
                    // Only a living unit is killed; one already dying is left to finish.
                    if unit.is_dying() {
                        continue;
                    }
                    kill_unit.call1(*unit);
                    killed += 1;
                }
                let rng_enable = rng.previous;
                drop(rng);
                debug!(
                    "Sandbox: kill selection: killed {killed} of {} selected units; rng_enable \
                     {rng_enable} -> 1 while killing",
                    selected.len(),
                );
            }
            SandboxAction::KillInArea {
                left,
                top,
                right,
                bottom,
            } => {
                let Some(kill_unit) = bw.sandbox.kill_unit else {
                    debug!("Sandbox: kill in area: kill_unit unavailable");
                    return;
                };
                let inside: Vec<Unit> = bw
                    .active_units()
                    .filter(|unit| {
                        let position = unit.position();
                        (left..=right).contains(&i32::from(position.x))
                            && (top..=bottom).contains(&i32::from(position.y))
                            && !unit.is_dying()
                    })
                    .collect();
                let rng = SyncedRngEnabled::new(&bw.enable_rng);
                for &unit in &inside {
                    kill_unit.call1(*unit);
                }
                drop(rng);
                debug!(
                    "Sandbox: kill in ({left}, {top})-({right}, {bottom}): killed {} units",
                    inside.len(),
                );
            }
            SandboxAction::SaveState => state::save(bw),
            SandboxAction::RestoreState => {
                let restored = state::restore(bw, state::Slot::Saved);
                // A load leaves the cheats as they are, so an Undo of it has none to put back.
                if restored.is_some_and(|x| x.undo_replaced) {
                    *UNDO_CHEATS.lock() = None;
                }
                keep_wanted_cheat_flags(bw);
                reveal::after_restore(bw);
            }
            SandboxAction::ResetToStart => {
                let before = cheat_setting();
                if let Some(restored) = state::restore(bw, state::Slot::Start) {
                    if restored.undo_replaced {
                        *UNDO_CHEATS.lock() = Some(before);
                    }
                    let start = conditions::starting_cheats();
                    set_cheats(bw, start);
                    debug!("Sandbox: reset the cheats from {before:?} to the start's {start:?}");
                }
                keep_wanted_cheat_flags(bw);
                reveal::after_restore(bw);
            }
            SandboxAction::Undo => {
                let restored = state::restore(bw, state::Slot::Undo);
                let replaced = restored.and_then(|_| UNDO_CHEATS.lock().take());
                if let Some(cheats) = replaced {
                    let before = cheat_setting();
                    set_cheats(bw, cheats);
                    debug!(
                        "Sandbox: put back the cheats {cheats:?} a reset replaced, in place of \
                         {before:?}"
                    );
                }
                keep_wanted_cheat_flags(bw);
                reveal::after_restore(bw);
            }
            SandboxAction::SetRevealMap(on) => reveal::set(bw, on),
            SandboxAction::SetSpeed(speed) => pace::set_speed(bw, speed),
            SandboxAction::SetPaused(paused) => pace::set_paused(bw, paused),
            SandboxAction::StepFrame => pace::ask_for_step(bw),
            SandboxAction::SaveScenario { as_new } => scenario::save(bw, as_new),
            #[cfg(debug_assertions)]
            SandboxAction::OrderProbe => order_probe::start(bw),
        }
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

/// The player whose units a spawn for `owner` makes, or `None` without a local player to go by.
unsafe fn spawn_player(bw: &BwScr, owner: SpawnOwner) -> Option<u8> {
    unsafe {
        let local = u8::try_from(bw.local_player_id.resolve())
            .ok()
            .filter(|&player| player < 8)?;
        Some(match owner {
            SpawnOwner::You => local,
            SpawnOwner::Neutral => NEUTRAL_PLAYER,
            SpawnOwner::Enemy => enemy_player(bw.players(), local),
        })
    }
}

/// The player id the map's neutral units belong to.
const NEUTRAL_PLAYER: u8 = 11;

/// The player type of a slot the game's AI plays.
const COMPUTER_PLAYER_TYPE: u8 = 1;

/// The player an enemy unit is made for: the game's first computer player, its AI on or off, which
/// is at war with the local player from the start, or in a game without one the first slot the
/// local player isn't in. An empty slot's player is at war with everyone, and owns no units the
/// game would act for.
unsafe fn enemy_player(players: *mut bw::Player, local: u8) -> u8 {
    let others = || (0..8u8).filter(move |&player| player != local);
    others()
        .find(|&player| unsafe {
            (*players.add(usize::from(player))).player_type == COMPUTER_PLAYER_TYPE
                || computer_ai::is_ai_off(player)
        })
        .or_else(|| others().next())
        .unwrap_or(local)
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

/// Where `count` units with a placement box of `footprint` go around the map pixel `center`: on a
/// grid as near to square as it can be, its cells one footprint apart plus a gap so that no unit is
/// made on top of another, each kept on the map. A building is put on the tile grid the way the
/// game places one, its box's top-left corner on a tile corner.
fn spawn_positions(
    center: (i32, i32),
    count: u32,
    footprint: (u16, u16),
    is_building: bool,
    map_size: (u32, u32),
) -> Vec<(i32, i32)> {
    const TILE: i32 = 32;
    const GAP: i32 = 8;
    let (width, height) = (i32::from(footprint.0).max(1), i32::from(footprint.1).max(1));
    let (step_x, step_y) = if is_building {
        (round_up(width, TILE), round_up(height, TILE))
    } else {
        (width + GAP, height + GAP)
    };
    let columns = (1..=count).find(|c| c * c >= count).unwrap_or(1) as i32;
    let rows = (count as i32 + columns - 1) / columns.max(1);
    let map_width = i32::try_from(map_size.0).unwrap_or(i32::MAX);
    let map_height = i32::try_from(map_size.1).unwrap_or(i32::MAX);
    (0..count as i32)
        .map(|i| {
            let x = center.0 - (columns - 1) * step_x / 2 + (i % columns) * step_x;
            let y = center.1 - (rows - 1) * step_y / 2 + (i / columns) * step_y;
            let (x, y) = if is_building {
                (
                    snap_to_tiles(x - width / 2, TILE) + width / 2,
                    snap_to_tiles(y - height / 2, TILE) + height / 2,
                )
            } else {
                (x, y)
            };
            (
                x.clamp(width / 2, (map_width - (width + 1) / 2).max(width / 2)),
                y.clamp(height / 2, (map_height - (height + 1) / 2).max(height / 2)),
            )
        })
        .collect()
}

fn round_up(value: i32, multiple: i32) -> i32 {
    (value + multiple - 1) / multiple * multiple
}

fn snap_to_tiles(value: i32, tile: i32) -> i32 {
    (value + tile / 2).div_euclid(tile) * tile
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
    /// The saved states.
    pub state: StatePanel,
    /// Whether the map is revealed.
    pub map_revealed: bool,
    /// The speed the simulation runs at.
    pub speed: Speed,
    /// Whether the speed can be changed: the game loop's step tick was found.
    pub can_change_speed: bool,
    /// Whether the simulation is paused.
    pub paused: bool,
    /// Whether the local player has no unit left on the map.
    pub nothing_left: bool,
    /// The local player's race, as the game numbers races.
    pub local_race: Option<u8>,
    /// The scenario controls.
    pub scenario: overlay_ui::sandbox::ScenarioView,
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
        nothing_left: nothing_left(bw),
        local_race: unsafe {
            u8::try_from(bw.local_player_id.resolve())
                .ok()
                .filter(|&player| player < 8)
                .map(|player| (*bw.players().add(usize::from(player))).race)
        },
        scenario: scenario::panel(bw),
    })
}

/// Whether the local player has nothing left on the map, once the game has made their starting
/// units.
unsafe fn nothing_left(bw: &BwScr) -> bool {
    unsafe {
        let Some((_, local)) = game_and_local_player(bw) else {
            return false;
        };
        bw.first_game_logic_frame_done.load(Ordering::Relaxed)
            && !bw.active_units().any(|unit| unit.player() == local)
    }
}

/// The engine function and global pointers the powers act through, each `None` where the analysis
/// could not find it. A power whose engine pieces are missing is left unavailable.
pub(super) struct SandboxEngine {
    cheat_flags: Option<Value<u32>>,
    unit_creation: Option<UnitCreation>,
    /// `kill_unit(this = unit)`.
    kill_unit: Option<Thiscall<unsafe extern "C" fn(*mut bw::Unit)>>,
    /// `create_starting_units()`, which makes every player's starting units of a melee game at
    /// their start locations. Hooked to start the players at the start locations the setup picked.
    pub(super) create_starting_units: Option<scr_analysis::VirtualAddress>,
    /// The address of the eight players' trigger list headers.
    player_trigger_lists: Option<scarf::Operand<'static>>,
    /// TEMPORARY, read by `order_probe` only: the head of the running AI scripts' list.
    #[cfg(debug_assertions)]
    first_ai_script: Option<Value<*mut u8>>,
    /// TEMPORARY, read by `order_probe` only: the address of the eight players' AI town lists.
    #[cfg(debug_assertions)]
    player_ai_towns: Option<Value<*mut u8>>,
}

/// The three functions the game makes a unit with: `create_unit` makes it, and the finishing
/// functions complete it the way the game completes every unit it creates.
struct UnitCreation {
    create_unit: CreateUnit,
    /// `finish_unit_pre(this = unit)`.
    finish_unit_pre: Thiscall<unsafe extern "C" fn(*mut bw::Unit)>,
    /// `finish_unit_post(this = unit)`.
    finish_unit_post: Thiscall<unsafe extern "C" fn(*mut bw::Unit)>,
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
    /// Makes and completes one unit, or returns `None` when the game made none.
    unsafe fn create(&self, unit_id: UnitId, x: i32, y: i32, player: u8) -> Option<Unit> {
        unsafe {
            let skin = skin_selector(player);
            let unit = (self.create_unit)(u32::from(unit_id.0), x, y, u32::from(player), &skin);
            let unit = Unit::from_ptr(unit)?;
            self.finish_unit_pre.call1(*unit);
            self.finish_unit_post.call1(*unit);
            Some(unit)
        }
    }
}

impl SandboxEngine {
    pub(super) fn analyze(
        analysis: &mut Analysis<'_>,
        ctx: &'static scarf::OperandContext<'static>,
    ) -> SandboxEngine {
        let cheat_flags = analysis.cheat_flags().map(|op| Value::new(ctx, op));
        let unit_creation = (|| {
            let create_unit = analysis.create_unit()?;
            let finish_unit_pre = analysis.finish_unit_pre()?;
            let finish_unit_post = analysis.finish_unit_post()?;
            Some(UnitCreation {
                create_unit: unsafe { mem::transmute::<usize, CreateUnit>(create_unit.0 as usize) },
                finish_unit_pre: Thiscall::foreign(finish_unit_pre.0 as usize),
                finish_unit_post: Thiscall::foreign(finish_unit_post.0 as usize),
            })
        })();
        let kill_unit = analysis
            .kill_unit()
            .map(|kill_unit| Thiscall::foreign(kill_unit.0 as usize));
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
            create_starting_units,
            player_trigger_lists: analysis
                .player_trigger_lists()
                .map(|op| ctx.copy_operand(op)),
            #[cfg(debug_assertions)]
            first_ai_script: analysis.first_ai_script().map(|op| Value::new(ctx, op)),
            #[cfg(debug_assertions)]
            player_ai_towns: analysis.player_ai_towns().map(|op| Value::new(ctx, op)),
        }
    }
}

#[cfg(test)]
mod test {
    use overlay_ui::sandbox::Cheat;

    use super::{cheat_flag, panel_cheat_flags, skin_selector, spawn_positions};

    const MAP: (u32, u32) = (4096, 4096);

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

    #[test]
    fn one_unit_is_made_at_the_center() {
        assert_eq!(
            spawn_positions((1000, 900), 1, (17, 20), false, MAP),
            vec![(1000, 900)]
        );
    }

    #[test]
    fn several_units_are_made_apart_from_each_other() {
        let positions = spawn_positions((1000, 900), 12, (17, 20), false, MAP);
        assert_eq!(positions.len(), 12);
        for (i, a) in positions.iter().enumerate() {
            for b in &positions[i + 1..] {
                assert!(
                    (a.0 - b.0).abs() >= 17 || (a.1 - b.1).abs() >= 20,
                    "{a:?} {b:?}"
                );
            }
        }
    }

    #[test]
    fn a_building_has_its_box_on_the_tile_grid() {
        for (x, y) in spawn_positions((1013, 901), 5, (64, 64), true, MAP) {
            assert_eq!((x - 32) % 32, 0, "{x}");
            assert_eq!((y - 32) % 32, 0, "{y}");
        }
    }

    #[test]
    fn units_are_kept_on_the_map() {
        for (x, y) in spawn_positions((2, 4090), 12, (17, 20), false, MAP) {
            assert!((8..=4096 - 9).contains(&x), "{x}");
            assert!((10..=4096 - 10).contains(&y), "{y}");
        }
    }
}
