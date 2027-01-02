//! Powers over a sandbox game, which the local player plays alone to try a map out: running it from
//! its setup, going back there and making another moment the setup ([`mode`], [`state`]), setting
//! the cheat flags, changing what each player has and putting back what they started with
//! ([`possessions`]), creating units for any player and for the map, removing units, changing the
//! selected ones, upgrades of their own among it ([`unit_upgrades`]), or giving them to another
//! player, acting as another player to command their units ([`control`]), showing the whole map
//! ([`reveal`]), and pausing the simulation or changing its speed ([`pace`]). The game can start
//! with some of the cheats on and with other resources than usual ([`conditions`]), with the AI of
//! some of its computers off ([`computer_ai`]), and its players at start locations its setup picked
//! ([`start`]). Nobody in it is ever defeated ([`defeat`]). What its workers bring in is counted,
//! for the controls to show ([`mining`]) beside what the app measured that they could at best
//! ([`best_rates`]), when to press Return Cargo for that ([`return_cargo`]) and where a building has
//! a geyser give more ([`gas_spots`]). A game on a map file that is being edited follows the file
//! ([`map_file`]): minerals, geysers and critters change as they do there ([`map_units`]), and
//! anything else starts the game again ([`reload`]), in the position it was in ([`carry_over`]).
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
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::{Duration, Instant};

use bw_dat::{UnitId, UpgradeId};
use overlay_ui::sandbox::{
    Cheat, MapSave, Research, SpawnRace, resources_when_new, spawn_positions,
};
use parking_lot::Mutex;
use scr_analysis::{Analysis, scarf};

use super::thiscall::Thiscall;
use super::{BwScr, Value};
use crate::app_messages::SandboxMapSaved;
use crate::bw::unit::Unit;
use crate::bw::{self, Bw, get_bw};
use crate::{forge, game_thread};

mod best_rates;
mod building_rules;
mod carry_over;
mod computer_ai;
pub(super) mod conditions;
mod control;
mod creep;
#[cfg(debug_assertions)]
pub(crate) mod debug;
mod defeat;
mod gas_spots;
mod map_file;
mod map_units;
mod mining;
mod mode;
mod neutral_sight;
mod orders;
mod pace;
mod possessions;
mod reload;
pub(super) mod return_cargo;
mod reveal;
mod standing;
mod start;
mod state;
mod unit_upgrades;
mod unseen;

pub use best_rates::updated as mining_updated;
pub(super) use best_rates::{BestRates, shown_race, with as with_best_rates, worker_race};
use building_rules::BuildingRules;
pub(super) use building_rules::blocked_tiles;
use carry_over::AiHandover;
use conditions::CheatSetting;
pub(super) use control::intercept as intercept_command;
pub(super) use control::{SelectGesture, draw_as_person, note_gesture, note_selected};
pub use gas_spots::updated as gas_spots_updated;
pub(super) use gas_spots::{best_open as best_gas_spot, selected_geyser};
pub(super) use mining::{MinedField, PerMinute, field_of as field_of_worker, mined};
pub use mode::Mode;
use neutral_sight::TargetOrders;
pub(super) use neutral_sight::{hook as hook_target_orders, with_target_seen};
pub(super) use orders::running_commands;
pub use pace::{SPEEDS, Speed};
pub use return_cargo::set_key as set_return_cargo_key;
use start::log_starting_players;
pub(super) use start::{create_starting_units, keep_colors};
pub use state::StatePanel;
use unit_upgrades::UpgradeReaders;
pub(super) use unit_upgrades::{
    can_have as can_have_upgrade, hook as hook_unit_upgrades, level as unit_upgrade_level,
    most_levels, with_all as with_unit_upgrades,
};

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
    /// Adds this much to one player's minerals and to their gas.
    AddResources { player: u8, amount: u32 },
    /// Puts one player's minerals and gas back to what they started with.
    ResetResources { player: u8 },
    /// Sets one player's level of an upgrade, or gives them a technology or takes it from them.
    SetResearch {
        player: u8,
        research: Research,
        level: u8,
    },
    /// Gives one player every upgrade and technology of all three races at its highest level.
    MaxOutResearch { player: u8 },
    /// Puts one player's upgrades and technologies back to what they started with.
    ResetResearch { player: u8 },
    /// Creates `count` finished units of `unit_id` for player `owner`, spread out around the map
    /// pixel `(x, y)`. Buildings are left out where the game's own rules allow none (see
    /// [`building_rules`]), unless they go `anywhere`.
    SpawnUnits {
        unit_id: UnitId,
        owner: u8,
        count: u32,
        x: i32,
        y: i32,
        anywhere: bool,
    },
    /// Takes every unit the local player has selected off the map.
    EraseSelection,
    /// Takes the unit with this unique id off the map, if it is still on it.
    Erase { unit: u32 },
    /// Sets the hit points of every unit the local player has selected to `percent` of their most.
    SetSelectionHealth { percent: u8 },
    /// Sets the shields of every unit the local player has selected that has any to `percent` of
    /// their most.
    SetSelectionShields { percent: u8 },
    /// Sets the energy of every caster the local player has selected to `percent` of its most.
    SetSelectionEnergy { percent: u8 },
    /// Sets the level of an upgrade every unit the local player has selected that it does something
    /// for has of its own.
    SetSelectionUpgrade { upgrade: UpgradeId, level: u8 },
    /// Sets what is left in every mineral field and geyser the local player has selected.
    SetSelectionResources { amount: u16 },
    /// Gives every unit the local player has selected to player `to`.
    GiveSelection { to: u8 },
    /// Stands the game on the setup again, paused (see [`mode`]).
    BackToSetup,
    /// Goes back to the setup, running on from it if the game was running.
    Restart,
    /// Makes the moment the game has reached the setup, and stands the game on it.
    StartFromHere,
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
    /// Takes on what a save of the map file changed, or notes that the running game can't (see
    /// [`map_file`]).
    FollowMapFile {
        path: String,
        change: map_file::Change,
    },
    /// Starts the game again on the changed map file.
    Reload,
    /// Shows what each mineral field and gas building gives (`true`), or puts it away.
    ShowMining(bool),
    /// Has the app measure what the map's bases can give at best, the one nearest the map pixel
    /// `(x, y)` first.
    MeasureMining { x: i32, y: i32 },
    /// Stops that.
    StopMeasuring,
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

/// Takes on what a save of the map file changed, or notes that the running game can't.
pub fn map_file_saved(saved: SandboxMapSaved) {
    if !game_thread::is_sandbox() {
        warn!("The map file of a game that is no sandbox game was said to be saved");
        return;
    }
    map_file::note_saved(saved.map_path);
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
        log_starting_players(bw);
        map_units::note_if_due(bw);
        // What the person asked for meanwhile is for the position that is being made.
        if carry_over::is_running() {
            assert_cheat_flags(bw);
            return;
        }
        mode::start_if_due(bw);
        let actions = mem::take(&mut *PENDING.lock());
        let acted = !actions.is_empty();
        for action in actions {
            apply(bw, action);
        }
        if acted {
            creep::show_all_if_revealed(bw);
            mining::after_orders();
        }
        assert_cheat_flags(bw);
        reveal::keep(bw);
        best_rates::keep_up(bw, acted);
        reload::ask_if_due(bw);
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
        creep::show_all_if_revealed(bw);
        // While a position is being made, units are put in the middle of their trips.
        if !carry_over::is_running() {
            mining::after_step(bw);
        }
        state::after_step(bw);
        unit_upgrades::forget_the_dead();
        #[cfg(debug_assertions)]
        debug::note_frame(bw);
    }
}

/// Runs what a call of the game loop for a logic step comes to, `step` running one logic step
/// followed by [`after_step`]: just that one outside a sandbox game and for its first step, and
/// otherwise as many as the sandbox's pause and speed call for (see [`pace`]), as the person
/// themselves even while they act as another player (see [`control`]). What no player sees is shown
/// again after them on a revealed map (see [`unseen`]), before the selection is looked at. A game
/// that goes on from the position of another one runs all it takes to get there as its first step
/// (see [`carry_over`]).
pub(super) unsafe fn run_logic_steps(bw: &'static BwScr, mut step: impl FnMut() -> usize) -> usize {
    if !game_thread::is_sandbox() {
        return step();
    }
    if !bw.first_game_logic_frame_done.load(Ordering::Relaxed) {
        return unsafe { carry_over::go_on(bw, &mut step) }.unwrap_or_else(step);
    }
    unsafe {
        control::as_person(bw, || {
            unseen::with_the_games_own(bw, || {
                pace::run(bw, || unseen::with_selection_kept(bw, &mut step))
            })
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

/// Whether the game's sounds, messages and triggers are held back: the position a game goes on from
/// is being made (see [`carry_over`]).
pub(super) fn is_going_on() -> bool {
    game_thread::is_sandbox() && carry_over::is_running()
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
    unseen::reset_for_game_init();
    pace::reset_for_game_init();
    conditions::reset_for_game_init();
    possessions::reset_for_game_init();
    unit_upgrades::reset_for_game_init();
    mining::reset_for_game_init();
    best_rates::reset_for_game_init();
    gas_spots::reset_for_game_init();
    computer_ai::reset_for_game_init();
    carry_over::reset_for_game_init();
    mode::reset_for_game_init();
    map_file::reset_for_game_init();
    map_units::reset_for_game_init();
    standing::reset_for_game_init();
    reload::reset_for_game_init();
    start::reset_for_game_init();
    control::reset_for_game_init();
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
        possessions::note_starting(bw);
        if conditions.cheats != CheatSetting::default() {
            set_cheats(bw, conditions.cheats);
        }
        if let Some(carried_over) = conditions::carried_over() {
            reload::go_on_from(bw, carried_over);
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
        if changes_world(&action, pace::panel().1) {
            mode::note_edited();
        }
        if adds_or_removes(&action) {
            map_units::note_person_changed();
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
                control::rebuild_console();
                debug!(
                    "Sandbox: set cheat flag {bit:#x} to {on}: wanted {old_wanted:#010x} -> \
                     {:#010x}, raw {old:#010x} -> {:#010x}",
                    WANTED_CHEAT_FLAGS.load(Ordering::Relaxed),
                    flags.resolve(),
                );
            }
            SandboxAction::AddResources { player, amount } => {
                possessions::add_resources(bw, player, amount);
            }
            SandboxAction::ResetResources { player } => possessions::reset_resources(bw, player),
            SandboxAction::SetResearch {
                player,
                research,
                level,
            } => possessions::set_research(bw, player, &[(research, level)]),
            SandboxAction::MaxOutResearch { player } => possessions::max_out_research(bw, player),
            SandboxAction::ResetResearch { player } => possessions::reset_research(bw, player),
            SandboxAction::SpawnUnits {
                unit_id,
                owner,
                count,
                x,
                y,
                anywhere,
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
                let rules = bw.sandbox.building_rules.as_ref().filter(|_| !anywhere);
                let mut created = 0;
                let mut refused = 0;
                let mut first: Option<*const bw::Unit> = None;
                let rng = SyncedRngEnabled::new(&bw.enable_rng);
                for &(x, y) in &positions {
                    // Asked as each one's turn comes, as the ones before it are in its way.
                    let blocked = rules.is_some_and(|rules| {
                        rules.blocked_tiles(bw, unit_id, player, (x, y)).any()
                    });
                    if blocked {
                        refused += 1;
                        continue;
                    }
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
                    "Sandbox: {asked}: created {created} of {count}, {refused} refused by the \
                     building rules, the first at ({first_x}, {first_y}) is {first:?} with skin \
                     {first_skin:?}; rng_enable {rng_enable} -> 1 while creating",
                );
            }
            SandboxAction::EraseSelection => {
                erase(bw, &selected(bw), "erase the selection");
            }
            SandboxAction::Erase { unit } => {
                let unit = bw.unit_array().and_then(|x| x.get_by_unique_id(unit));
                erase(bw, unit.as_slice(), "erase the unit picked");
            }
            SandboxAction::SetSelectionHealth { percent } => {
                let units = selected(bw);
                for &unit in &units {
                    let most = unit.id().hitpoints().max(1);
                    // At least one whole hit point: the game kills a unit left with none.
                    (**unit).flingy.hitpoints = percent_of(most, percent).max(256);
                }
                debug!(
                    "Sandbox: set the health of {} selected units to {percent}%",
                    units.len()
                );
            }
            SandboxAction::SetSelectionShields { percent } => {
                let units = selected(bw);
                for &unit in &units {
                    if unit.id().has_shields() {
                        (**unit).shields = percent_of(unit.id().shields(), percent);
                    }
                }
                debug!(
                    "Sandbox: set the shields of {} selected units to {percent}%",
                    units.len()
                );
            }
            SandboxAction::SetSelectionEnergy { percent } => {
                let units = selected(bw);
                for &unit in &units {
                    if let Some((_, most)) = energy(bw_dat::Game::from_ptr(bw.game()), unit) {
                        (**unit).energy = percent_of(most as i32, percent) as u16;
                    }
                }
                debug!(
                    "Sandbox: set the energy of the casters of {} selected units to {percent}%",
                    units.len()
                );
            }
            SandboxAction::SetSelectionUpgrade { upgrade, level } => {
                unit_upgrades::set(bw, &selected(bw), upgrade, level);
            }
            SandboxAction::SetSelectionResources { amount } => {
                for unit in selected(bw) {
                    if holds_resources(unit) {
                        (**unit).unit_specific2.resource.amount = amount;
                    }
                }
                debug!("Sandbox: set what the selected resources hold to {amount}");
            }
            SandboxAction::GiveSelection { to } => give_selection(bw, to),
            SandboxAction::BackToSetup => mode::back_to_setup(bw),
            SandboxAction::Restart => mode::restart(bw),
            SandboxAction::StartFromHere => mode::start_from_here(bw),
            SandboxAction::RunCommands { player, commands } => {
                if let Err(e) = orders::run_commands(bw, player, &commands) {
                    warn!(
                        "Sandbox: couldn't run command {:#04x} as player {player}: {e:?}",
                        commands.first().copied().unwrap_or(0)
                    );
                }
            }
            SandboxAction::SetRevealMap(on) => reveal::set(bw, on),
            SandboxAction::SetSpeed(speed) => pace::set_speed(bw, speed),
            // The setup is held still until the game runs from it.
            SandboxAction::SetPaused(false) if mode::mode() == Mode::Setup => {
                mode::run_from_setup(bw);
            }
            SandboxAction::SetPaused(paused) => pace::set_paused(bw, paused),
            SandboxAction::StepFrame => {
                mode::leave_setup(bw);
                pace::ask_for_step(bw);
            }
            SandboxAction::FollowMapFile { path, change } => map_file::follow(bw, path, change),
            SandboxAction::Reload => reload::press(),
            SandboxAction::ShowMining(on) => {
                mining::show(on);
                if !on {
                    best_rates::hidden();
                    gas_spots::hidden();
                }
            }
            SandboxAction::MeasureMining { x, y } => best_rates::measure(Some([x, y])),
            SandboxAction::StopMeasuring => best_rates::stop(),
        }
    }
}

/// Whether `action` has the person add units to the game or take some off the map.
fn adds_or_removes(action: &SandboxAction) -> bool {
    matches!(
        action,
        SandboxAction::SpawnUnits { .. }
            | SandboxAction::EraseSelection
            | SandboxAction::Erase { .. }
    )
}

/// Whether `action` changes the world itself, rather than how it is shown or played: an order given
/// while the game runs is part of playing it, and one given while it is `paused` sets it up.
fn changes_world(action: &SandboxAction, paused: bool) -> bool {
    match action {
        SandboxAction::SpawnUnits { .. }
        | SandboxAction::EraseSelection
        | SandboxAction::Erase { .. }
        | SandboxAction::SetSelectionHealth { .. }
        | SandboxAction::SetSelectionShields { .. }
        | SandboxAction::SetSelectionEnergy { .. }
        | SandboxAction::SetSelectionUpgrade { .. }
        | SandboxAction::SetSelectionResources { .. }
        | SandboxAction::GiveSelection { .. }
        | SandboxAction::AddResources { .. }
        | SandboxAction::ResetResources { .. }
        | SandboxAction::SetResearch { .. }
        | SandboxAction::MaxOutResearch { .. }
        | SandboxAction::ResetResearch { .. } => true,
        SandboxAction::RunCommands { commands, .. } => {
            paused
                && commands
                    .first()
                    .is_some_and(|&id| !orders::only_selects(id))
        }
        _ => false,
    }
}

/// The units the local player has selected that are still alive.
unsafe fn selected(bw: &BwScr) -> Vec<Unit> {
    unsafe {
        bw.client_selection()
            .into_iter()
            .flatten()
            .filter(|&unit| !is_dying_or_erased(unit))
            .collect()
    }
}

/// `percent` of `most`, a value the game keeps in 256ths.
fn percent_of(most: i32, percent: u8) -> i32 {
    (i64::from(most) * i64::from(percent.min(100)) / 100) as i32
}

/// The energy `unit` has and the most it can have, both in 256ths, or `None` for one that isn't a
/// caster.
pub(super) fn energy(game: bw_dat::Game, unit: Unit) -> Option<(u32, u32)> {
    // The game keeps the upgrades that raise the most by player, for its twelve players.
    (super::unit_health_bars::is_spellcaster(unit.id()) && unit.player() < 12).then(|| {
        (u32::from(unit.energy()), unsafe {
            unit_upgrades::with(
                game,
                unit,
                unit.player(),
                |_| true,
                || game.max_energy(unit.player(), unit.id()),
            )
        })
    })
}

/// Whether `unit` is a mineral field or a geyser, or a gas building standing on one.
fn holds_resources(unit: Unit) -> bool {
    unit.id().is_resource_container()
}

/// Gives every unit the local player has selected to player `to`, the way a map's Give Units
/// trigger gives them, and leaves those that changed hands selected.
unsafe fn give_selection(bw: &BwScr, to: u8) {
    unsafe {
        let Some(give_unit) = bw.sandbox.give_unit else {
            debug!("Sandbox: give the selection to player {to}: give_unit unavailable");
            return;
        };
        let units = selected(bw);
        let others = every_unit(bw)
            .into_iter()
            .filter(|unit| unit.player() != to)
            .collect::<Vec<_>>();
        let rng = SyncedRngEnabled::new(&bw.enable_rng);
        for &unit in &units {
            if unit.player() != to {
                give_unit(*unit, u32::from(to));
            }
        }
        drop(rng);
        // The game leaves a unit given to the neutral player in the color of who had it, along with
        // what goes with it: its turret, its addon, the units inside it.
        for unit in others {
            if unit.player() == to
                && let Some(sprite) = unit.sprite()
            {
                sprite.set_player(to);
            }
        }
        let given: Vec<*mut bw::Unit> = units
            .iter()
            .filter(|unit| unit.player() == to && !is_dying_or_erased(**unit))
            .map(|&unit| *unit)
            .collect();
        bw.engine_select(&given);
        // The game has dropped them from what is selected in the simulation, and from what it sent
        // as selected. Selecting them again for the console puts them back in both, also when the
        // person acts as `to` already.
        control::rebuild_console();
        debug!(
            "Sandbox: gave {} of {} selected units to player {to}",
            given.len(),
            units.len(),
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
}

/// Whether `unit` has been killed or erased: its death order is given, whether or not a logic step
/// has started running it. A held-still world keeps an erased unit on the map, with that order not
/// yet started, until its next step; `Unit::is_dying` waits for the order to start.
pub(super) fn is_dying_or_erased(unit: Unit) -> bool {
    unit.order() == bw_dat::order::DIE
}

/// The units on the map, followed by those loaded in a transport or a Bunker on it: a loaded unit
/// isn't among the game's active units, but is still there to be killed, dying with its transport
/// if that dies first.
unsafe fn units_with_loaded(bw: &BwScr) -> Vec<Unit> {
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

/// The players who have explored the ground at map pixel `(x, y)`, a bit each.
pub(super) unsafe fn explored_by(x: i32, y: i32) -> u8 {
    unsafe {
        let bw = get_bw();
        let game = bw_dat::Game::from_ptr(bw.game());
        let (Ok(x), Ok(y)) = (usize::try_from(x / 32), usize::try_from(y / 32)) else {
            return 0;
        };
        let width = usize::from(game.map_width_tiles());
        if x >= width {
            return 0;
        }
        // Each tile's second byte has a bit set for every player who has never seen it.
        bw.map_tile_flags_slice(game)
            .and_then(|flags| flags.get(y * width + x))
            .map_or(0, |&flags| !((flags >> 8) as u8))
    }
}

/// Makes a unit just created drawn for the players who can see where it stands. The game works its
/// sprite's vision mask out at its next step, which a game held still doesn't take; until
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
        let occupied = occupied_under(bw, units);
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
            standing::note_erased(unit);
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
        let kept = keep_occupied_under_others(bw, &occupied);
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
            "Sandbox: {asked}: {} erased, {removed_at_once} taken off the map at once, {kept} tiles \
             kept occupied by other buildings",
            erased.len(),
        );
        Some(erased.len())
    }
}

/// `Unit::order_flags`: the unit is removed rather than killed when its death order runs.
const REMOVE_WITHOUT_DEATH: u8 = 0x4;

/// Everything in the game's unit slots, on the map or not: units inside others and the parts of
/// others are among them. A freed slot has no sprite.
unsafe fn every_unit(bw: &BwScr) -> Vec<Unit> {
    let Some(array) = (unsafe { bw.unit_array() }) else {
        return Vec::new();
    };
    (0..array.len() as u32)
        .filter_map(|i| array.get_by_index(i))
        .filter(|unit| unit.sprite().is_some())
        .collect()
}

/// Every unit that has been given the Die order and hasn't run it yet: one with the Die order in its
/// first order state. A unit whose Die order ran has the next state.
unsafe fn waiting_to_die(bw: &BwScr) -> Vec<*mut bw::Unit> {
    unsafe {
        every_unit(bw)
            .into_iter()
            .filter(|&unit| unit.order() == bw_dat::order::DIE && (**unit).order_state == 0)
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
    /// Whether the game's rules for where a building goes can be asked: its check was found.
    pub has_building_rules: bool,
    /// Whether units can be killed: `kill_unit` was found.
    pub can_kill: bool,
    /// Whether units can be given to another player: `give_unit` was found.
    pub can_give: bool,
    /// Whether units can have upgrades of their own: all that works them out was found.
    pub can_upgrade_units: bool,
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
    /// How many frames into the game it is.
    pub clock: u32,
    /// How many frames into the game its setup is.
    pub setup_clock: u32,
    /// Whether going back to the setup would drop something the person changed since.
    pub edited: bool,
    /// Whether the map file changed in ways that take starting the game again, which would lose
    /// units the person added or bring back ones they removed.
    pub map_changed: bool,
    /// The last save of the map file, unless the game has yet to start again on it.
    pub map_save: Option<MapSave>,
    /// Whether the game's window is in front.
    pub in_front: bool,
    /// The players of the game: the person, then the computers.
    pub players: Vec<PlayerPanel>,
    /// The players the person sees as, a bit each.
    pub visions: u8,
}

/// One player of a sandbox game, as the controls show them.
pub struct PlayerPanel {
    pub id: u8,
    pub race: Option<SpawnRace>,
    /// Whether this is the person playing.
    pub you: bool,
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
        Some(PanelState {
            map_revealed: reveal::is_revealed() || pending.reveal_map,
            speed,
            can_change_speed: bw.next_game_step_tick.is_some(),
            paused,
            has_cheat_flags: bw.sandbox.cheat_flags.is_some(),
            wanted_cheat_flags: WANTED_CHEAT_FLAGS.load(Ordering::Relaxed) | pending.flags,
            can_spawn: bw.sandbox.unit_creation.is_some(),
            has_building_rules: bw.sandbox.building_rules.is_some(),
            can_kill: bw.sandbox.kill_unit.is_some(),
            can_give: bw.sandbox.give_unit.is_some(),
            can_upgrade_units: bw.sandbox.upgrade_readers.is_some(),
            state: state::panel(),
            mode: mode::mode(),
            clock: mode::clock_at(bw.rollback_frame_count().unwrap_or(0)),
            setup_clock: mode::setup_clock(),
            edited: mode::has_edits_to_lose(),
            map_changed: reload::waits_for_person(bw),
            map_save: map_file::last_save(),
            in_front: forge::game_window_in_front(),
            players,
            visions: bw.local_visions.resolve(),
        })
    }
}

/// The game's players as the controls list them: the person first, then each computer, with those
/// whose AI is off among them.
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
                minerals: game.minerals(id),
                gas: game.gas(id),
            })
            .collect();
        players.sort_by_key(|x| !x.you);
        players
    }
}

/// The engine function and global pointers the powers act through, each `None` where the analysis
/// could not find it. A power whose engine pieces are missing is left unavailable.
pub(super) struct SandboxEngine {
    cheat_flags: Option<Value<u32>>,
    unit_creation: Option<UnitCreation>,
    building_rules: Option<BuildingRules>,
    /// `kill_unit(this = unit)`.
    kill_unit: Option<Thiscall<unsafe extern "C" fn(*mut bw::Unit)>>,
    /// `give_unit(unit, player)`, which a map's Give Units trigger gives each of its units with.
    give_unit: Option<GiveUnit>,
    /// `unit_apply_speed_upgrades(this = unit)`, which brings a unit's speed and cooldown in line
    /// with its player's upgrades.
    apply_speed_upgrades: Option<Thiscall<unsafe extern "C" fn(*mut bw::Unit)>>,
    /// What the game works out about a unit from its player's upgrades.
    upgrade_readers: Option<UpgradeReaders>,
    /// The orders a neutral unit has to see its target for.
    target_orders: TargetOrders,
    /// `order_die(this = unit)`, which takes a unit given Die off the map at once.
    order_die: Option<Thiscall<unsafe extern "C" fn(*mut bw::Unit)>>,
    /// What a computer's units are handed to its AI with.
    ai_handover: Option<AiHandover>,
    /// `create_starting_units()`, which makes every player's starting units of a melee game at
    /// their start locations. Hooked to start the players at the start locations the setup picked.
    pub(super) create_starting_units: Option<scr_analysis::VirtualAddress>,
    /// The address of the eight players' trigger list headers.
    player_trigger_lists: Option<scarf::Operand<'static>>,
    /// What draws the creep of a revealed map where it is.
    creep_drawing: Option<creep::CreepDrawing>,
}

type GiveUnit = unsafe extern "C" fn(*mut bw::Unit, u32) -> u32;

/// The three functions the game makes a unit with: `create_unit` makes it, and the finishing
/// functions complete it the way the game completes every unit it creates. Zerg buildings also get
/// their creep from the two creep functions, when both were found.
struct UnitCreation {
    create_unit: CreateUnit,
    /// `finish_unit_pre(this = unit)`.
    finish_unit_pre: Thiscall<unsafe extern "C" fn(*mut bw::Unit)>,
    /// `finish_unit_post(this = unit)`.
    finish_unit_post: Thiscall<unsafe extern "C" fn(*mut bw::Unit)>,
    /// `order_init_pylon_power(this = pylon)`, the order that has a Pylon give power.
    init_pylon_power: Option<Thiscall<unsafe extern "C" fn(*mut bw::Unit)>>,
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

/// The indexes of the on-map tiles under `unit`, a building.
unsafe fn tiles_under(bw: &BwScr, unit: Unit) -> Vec<usize> {
    let position = unit.position();
    let position = (i32::from(position.x), i32::from(position.y));
    unsafe { tile_indexes(bw, footprint_tiles(unit.id(), position)) }
}

/// The indexes of the tiles under the landed buildings among `units` that have the occupied flag.
unsafe fn occupied_under(bw: &BwScr, units: &[Unit]) -> Vec<usize> {
    unsafe {
        let mut tiles: Vec<usize> = units
            .iter()
            .filter(|x| x.is_landed_building())
            .flat_map(|&x| tiles_under(bw, x))
            .collect();
        let game = bw_dat::Game::from_ptr(bw.game());
        let Some(flags) = bw.map_tile_flags_mut(game) else {
            return Vec::new();
        };
        tiles.retain(|&i| flags[i] & OCCUPIED_TILE != 0);
        tiles
    }
}

/// Sets the occupied flag again of those of the tiles at `indexes` that a landed building stands
/// on, and returns how many had lost it. The game frees all the tiles of a building it takes off
/// the map, also those another building stands on: a gas building made on a geyser, or one of two
/// placed over each other.
unsafe fn keep_occupied_under_others(bw: &BwScr, indexes: &[usize]) -> usize {
    if indexes.is_empty() {
        return 0;
    }
    unsafe {
        let mut tiles: Vec<usize> = bw
            .active_units()
            .filter(|x| x.is_landed_building() && !is_dying_or_erased(*x))
            .flat_map(|x| tiles_under(bw, x))
            .filter(|x| indexes.contains(x))
            .collect();
        tiles.sort_unstable();
        tiles.dedup();
        let game = bw_dat::Game::from_ptr(bw.game());
        let Some(flags) = bw.map_tile_flags_mut(game) else {
            return 0;
        };
        tiles.retain(|&i| flags[i] & OCCUPIED_TILE == 0);
        set_occupied_at_flags(flags, &tiles, true);
        tiles.len()
    }
}

/// Clears the occupied flag of the tiles under `unit`, a building just made, that no other landed
/// building stands on, and returns the indexes of the tiles it changed.
unsafe fn free_own_footprint(bw: &BwScr, unit: Unit) -> Vec<usize> {
    unsafe {
        let mut tiles = tiles_under(bw, unit);
        for other in bw.active_units() {
            if other != unit && other.is_landed_building() {
                let shared = tiles_under(bw, other);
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
    /// kept from receding once it is. A Pylon gives power at once, so that buildings can go in it
    /// while the game is paused.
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
            if let Some(amount) = resources_when_new(unit_id.0) {
                // The game makes one empty.
                (**unit).unit_specific2.resource.amount = amount;
            }
            if unit_id.is_gas_building() {
                take_geyser_under(bw, unit);
            }
            if let Some(init_pylon_power) = self.init_pylon_power
                && unit.order() == bw_dat::order::INIT_PYLON_POWER
                && unit.order_state() == 0
            {
                init_pylon_power.call1(*unit);
            }
            Some(unit)
        }
    }
}

/// Takes the geyser `building`, a gas building just made, stands on off the map, the gas it held
/// and the resource area it is part of left in the building. A gas building the game builds is the
/// geyser it went on, made its builder's, and leaves a geyser where it stood once destroyed; the
/// one the game's Create Unit makes is a new unit, which would leave the geyser on the map under
/// it.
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
        // By which a computer's town finds what its workers can gather.
        (**building).unit_specific2.resource.resource_area =
            (***geyser).unit_specific2.resource.resource_area;
        erase(
            bw,
            &geysers,
            "take the geyser under a gas building off the map",
        );
    }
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
        let init_pylon_power = analysis
            .order_init_pylon_power()
            .map(|init_power| Thiscall::foreign(init_power.0 as usize));
        if init_pylon_power.is_none() {
            warn!(
                "Could not find order_init_pylon_power; a Pylon gives no power until the game's \
                 next step"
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
                init_pylon_power,
                creep,
            })
        })();
        let building_rules = BuildingRules::analyze(analysis, ctx);
        if building_rules.is_none() {
            warn!(
                "Could not find the building placement check; a sandbox places buildings anywhere"
            );
        }
        let kill_unit = analysis
            .kill_unit()
            .map(|kill_unit| Thiscall::foreign(kill_unit.0 as usize));
        let give_unit = analysis
            .give_unit()
            .map(|give_unit| unsafe { mem::transmute::<usize, GiveUnit>(give_unit.0 as usize) });
        if give_unit.is_none() {
            warn!("Could not find give_unit; a sandbox can't give units to another player");
        }
        let apply_speed_upgrades = analysis
            .unit_apply_speed_upgrades()
            .map(|apply| Thiscall::foreign(apply.0 as usize));
        if apply_speed_upgrades.is_none() {
            warn!(
                "Could not find unit_apply_speed_upgrades; a speed upgrade set in a sandbox reaches \
                 only units made after it"
            );
        }
        let upgrade_readers = UpgradeReaders::analyze(analysis);
        if upgrade_readers.is_none() {
            warn!(
                "Could not find all that reads upgrades; a sandbox can't give single units upgrades"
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
        let ai_handover = AiHandover::analyze(analysis, ctx);
        if ai_handover.is_none() {
            warn!(
                "Could not find what hands units to the computers' AI; where a sandbox game goes on \
                 from another's position, the AI has no units"
            );
        }
        let create_starting_units = analysis.create_starting_units();
        if create_starting_units.is_none() {
            warn!("Could not find create_starting_units; a sandbox game starts where it's put");
        }
        let creep_drawing = creep::CreepDrawing::analyze(analysis, ctx);
        if creep_drawing.is_none() {
            warn!("Could not find what creep is drawn from; it shows late on a revealed map");
        }
        SandboxEngine {
            cheat_flags,
            unit_creation,
            building_rules,
            kill_unit,
            give_unit,
            apply_speed_upgrades,
            upgrade_readers,
            target_orders: TargetOrders::analyze(analysis),
            order_die,
            ai_handover,
            create_starting_units,
            player_trigger_lists: analysis
                .player_trigger_lists()
                .map(|op| ctx.copy_operand(op)),
            creep_drawing,
        }
    }
}

#[cfg(test)]
mod test {
    use overlay_ui::sandbox::Cheat;

    use super::{cheat_flag, panel_cheat_flags, percent_of, skin_selector};

    #[test]
    fn a_share_of_the_most_is_kept_in_256ths() {
        assert_eq!(percent_of(40 * 256, 100), 40 * 256);
        assert_eq!(percent_of(40 * 256, 50), 20 * 256);
        assert_eq!(percent_of(40 * 256, 0), 0);
        assert_eq!(percent_of(40 * 256, 200), 40 * 256);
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
