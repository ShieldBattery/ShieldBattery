//! Running the commands the person gives as another player's of a sandbox game.
//!
//! A command is run through the game's command processor as the player it is given for, the way
//! their own client's would be. The processor is what turns a player's command into a unit's order:
//! it refuses a unit its command player doesn't own or one that can't take the order (incomplete,
//! disabled, busy constructing), picks the order a unit of that type takes for it, moves a point
//! onto ground the unit can walk to, and starts the order the way a command does. A unit of a
//! computer, its AI on or off, takes it like a player's unit would; a computer with its AI on may
//! later give the unit an order of its own.
//!
//! The commands run outside the game's turns, so the game records them nowhere (no replay, no
//! turn), and ShieldBattery's own bookkeeping of a player's turns (actions per minute, sync, the
//! checks of commands sent over the network) is skipped for them.
//!
//! The commands draw from the synced RNG as a player's would (a stim, a move's path), so they run
//! with it on, between the logic steps.

use std::sync::atomic::{AtomicBool, Ordering};

use bw_dat::Unit;

use super::SyncedRngEnabled;
use crate::bw::Bw;
use crate::bw::commands::id as command;
use crate::bw_scr::BwScr;

/// Set while the sandbox runs commands as a player, for the command processor hook to leave them
/// to the game.
static RUNNING_COMMANDS: AtomicBool = AtomicBool::new(false);

/// Whether the commands being processed are ones the sandbox runs as a player (see the module's
/// docs).
pub(in crate::bw_scr) fn running_commands() -> bool {
    RUNNING_COMMANDS.load(Ordering::Relaxed)
}

/// Why commands weren't run.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum OrderRefused {
    /// The commands are for a player nobody can act as (see [`super::control::can_act_as`]).
    NotAPlayersUnit,
    /// The game's unit array or selections weren't found.
    NoGame,
    /// The game reads the command at another length than this build writes it, so the game
    /// version isn't one this build knows.
    UnknownCommandLength {
        id: u8,
        game: Option<u32>,
        built: usize,
    },
}

/// Runs `commands`, as the local player's input sent them, as `player`'s: the way their own client
/// would have, for the units they own. A selection among them stays the player's selection in the
/// simulation, which the orders after it act on.
///
/// Must run between logic steps, where the sandbox's queued actions run.
pub(super) unsafe fn run_commands(
    bw: &BwScr,
    player: u8,
    commands: &[u8],
) -> Result<(), OrderRefused> {
    unsafe {
        if !super::control::can_act_as(player) {
            return Err(OrderRefused::NotAPlayersUnit);
        }
        let id = *commands.first().ok_or(OrderRefused::NoGame)?;
        let length = crate::bw::commands::command_length(commands, bw.game_command_lengths());
        if length != Some(commands.len()) {
            return Err(OrderRefused::UnknownCommandLength {
                id,
                game: length.map(|x| x as u32),
                built: commands.len(),
            });
        }
        process_as(bw, player, commands);
        Ok(())
    }
}

/// Makes `units` `player`'s selection in the simulation, which the commands they are given next
/// act on.
///
/// Must run between logic steps, where the sandbox's queued actions run.
pub(super) unsafe fn select_as(bw: &BwScr, player: u8, units: &[Unit]) -> Result<(), OrderRefused> {
    unsafe {
        let commands = select_command(bw, units).ok_or(OrderRefused::NoGame)?;
        run_commands(bw, player, &commands)
    }
}

/// The game's command that selects `units`, or `None` outside a game.
unsafe fn select_command(bw: &BwScr, units: &[Unit]) -> Option<Vec<u8>> {
    unsafe {
        let array = bw.unit_array()?;
        let units = &units[..units.len().min(SELECTION_SLOTS)];
        let mut commands = vec![command::SELECT_EXTENDED, units.len() as u8];
        for &unit in units {
            commands.extend_from_slice(&array.to_unique_id(unit).to_le_bytes());
        }
        Some(commands)
    }
}

/// The player whose selection and control groups in the simulation `player`'s commands use: their
/// own for one of the eight players, and the person's for the map's neutral units, for whom the
/// game keeps none. The game itself has players share the units of one that way, each with a
/// selection of their own, and still lets a command order only the units of `player`.
pub(super) unsafe fn selection_owner(bw: &BwScr, player: u8) -> u32 {
    match player < 8 {
        true => u32::from(player),
        false => unsafe { bw.local_unique_player_id.resolve() },
    }
}

/// Runs `commands` through the game's command processor as `player`, with the synced RNG on.
unsafe fn process_as(bw: &BwScr, player: u8, commands: &[u8]) {
    unsafe {
        let rng = SyncedRngEnabled::new(&bw.enable_rng);
        bw.command_user.write(u32::from(player));
        bw.unique_command_user.write(selection_owner(bw, player));
        RUNNING_COMMANDS.store(true, Ordering::Relaxed);
        // Already recorded: a replay of the game is never kept, and must not hold them.
        (bw.process_game_commands)(commands.as_ptr(), commands.len(), 1);
        RUNNING_COMMANDS.store(false, Ordering::Relaxed);
        bw.command_user.write(bw.local_player_id.resolve());
        bw.unique_command_user
            .write(bw.local_unique_player_id.resolve());
        drop(rng);
    }
}

/// Units a player's selection holds at most.
pub(super) const SELECTION_SLOTS: usize = 12;

/// Whether the game's command `id` only changes what a player has selected or their control groups,
/// leaving the units as they were.
pub(super) fn only_selects(id: u8) -> bool {
    use crate::bw::commands::id as ids;
    matches!(
        id,
        ids::SELECT
            | ids::SELECT_ADD
            | ids::SELECT_REMOVE
            | ids::HOTKEY
            | ids::SELECT_EXTENDED
            | ids::SELECT_ADD_EXTENDED
            | ids::SELECT_REMOVE_EXTENDED
    )
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn a_selection_leaves_the_units_as_they_were_and_an_order_does_not() {
        for id in [0x09, 0x0a, 0x0b, 0x13, 0x63, 0x64, 0x65] {
            assert!(only_selects(id), "{id:#x}");
        }
        for id in [0x14, 0x15, 0x1a, 0x1f, 0x2b, 0x60, 0x61] {
            assert!(!only_selects(id), "{id:#x}");
        }
    }
}
