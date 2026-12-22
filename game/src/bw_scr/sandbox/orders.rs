//! Ordering a unit of any player, running a player's commands as theirs, and reading the order a
//! unit is carrying out.
//!
//! An order is given by running the command a player's client would send for it through the
//! game's command processor, as the unit's owner: a selection of just that unit, then the order.
//! The processor is what turns a player's command into a unit's order: it refuses a unit its
//! command player doesn't own or one that can't take the order (incomplete, disabled, busy
//! constructing), picks the order a unit of that type takes for it (an attack becomes the type's
//! attack-unit or attack-move order, a Medic's a heal move, a turret's subunit gets its own), moves
//! a point onto ground the unit can walk to, and starts the order the way a command does. A unit of
//! a computer, its AI on or off, takes it like a player's unit would; a computer with its AI on may
//! later give the unit an order of its own.
//!
//! The commands run outside the game's turns, so the game records them nowhere (no replay, no
//! turn), and ShieldBattery's own bookkeeping of a player's turns (actions per minute, sync, the
//! checks of commands sent over the network) is skipped for them. Selecting the unit replaces the
//! owner's selection in the simulation, which every later command of that player acts on, so the
//! selection is put back as it was once the order has run. A selection of one unit makes no entry
//! in the owner's history of recent selections.
//!
//! The commands draw from the synced RNG as a player's would (a stim, a move's path), so they run
//! with it on, between the logic steps.

use std::sync::atomic::{AtomicBool, Ordering};

use bw_dat::{OrderId, Unit, order};

use super::SyncedRngEnabled;
use crate::bw::commands::id as command;
use crate::bw::{self, Bw};
use crate::bw_scr::BwScr;

/// Set while the sandbox runs commands as a player, for the command processor hook to leave them
/// to the game.
static RUNNING_COMMANDS: AtomicBool = AtomicBool::new(false);

/// Whether the commands being processed are ones the sandbox runs as a player (see the module's
/// docs).
pub(in crate::bw_scr) fn running_commands() -> bool {
    RUNNING_COMMANDS.load(Ordering::Relaxed)
}

/// An order a unit can be given, as a player gives it.
#[derive(Copy, Clone, Debug)]
pub enum UnitOrder {
    /// Move to a map pixel.
    Move { x: i16, y: i16 },
    /// Move to a map pixel, attacking enemies met on the way.
    AttackMove { x: i16, y: i16 },
    /// Attack one unit.
    Attack(Unit),
    /// Patrol between where the unit is and a map pixel.
    Patrol { x: i16, y: i16 },
    /// Stay put, attacking only enemies in range.
    HoldPosition,
    /// A worker: gather from one mineral field or gas building.
    Gather(Unit),
}

/// Why an order wasn't given.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum OrderRefused {
    /// The unit belongs to a player with no selection in the simulation (11, the map's neutral
    /// units, or another past the eighth).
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

/// Gives `unit` the order `order` as its owner's command would. The game may still refuse the order
/// as it refuses a player's (see the module's docs), which this can't tell: read the unit's order
/// afterwards to know.
///
/// Must run between logic steps, where the sandbox's queued actions run.
pub(super) unsafe fn order_unit(
    bw: &BwScr,
    unit: Unit,
    order: UnitOrder,
) -> Result<(), OrderRefused> {
    unsafe {
        let Some(units) = bw.unit_array() else {
            return Err(OrderRefused::NoGame);
        };
        let tag = |unit: Unit| units.to_unique_id(unit);
        let order_command = match order {
            UnitOrder::Move { x, y } => targeted_order(order::MOVE, (x, y), 0),
            // Attack-move is its own order: Attack (0x08) without a target becomes Guard, which
            // stays where it is. A Medic's is made its heal move, a turret's its own.
            UnitOrder::AttackMove { x, y } => targeted_order(order::ATTACK_MOVE, (x, y), 0),
            // The command processor makes Attack the unit type's attack-unit order.
            UnitOrder::Attack(target) => {
                let position = target.position();
                targeted_order(order::ATTACK, (position.x, position.y), tag(target))
            }
            UnitOrder::Patrol { x, y } => targeted_order(order::PATROL, (x, y), 0),
            UnitOrder::Gather(target) => {
                let position = target.position();
                targeted_order(order::HARVEST, (position.x, position.y), tag(target))
            }
            UnitOrder::HoldPosition => vec![HOLD_POSITION, NOT_QUEUED],
        };
        command_unit(bw, unit, &order_command)
    }
}

/// Queues a patrol to `(x, y)` after the order `unit` is carrying out, as its owner's command
/// queued with Shift would. The game replaces some orders rather than queue after them (a patrol,
/// a guard, being idle), which it tells by the unit's current order.
///
/// Must run between logic steps, where the sandbox's queued actions run.
pub(super) unsafe fn queue_patrol(
    bw: &BwScr,
    unit: Unit,
    (x, y): (i16, i16),
) -> Result<(), OrderRefused> {
    unsafe {
        let mut command = targeted_order(order::PATROL, (x, y), 0);
        if let Some(queued) = command.last_mut() {
            *queued = QUEUED;
        }
        command_unit(bw, unit, &command)
    }
}

/// Runs the game command `command` for `unit` alone, as its owner would after selecting just it,
/// putting the owner's selection back after. The game may refuse it as it refuses a player's.
///
/// Must run between logic steps, where the sandbox's queued actions run.
pub(super) unsafe fn command_unit(
    bw: &BwScr,
    unit: Unit,
    command: &[u8],
) -> Result<(), OrderRefused> {
    unsafe {
        let player = unit.player();
        if player >= 8 {
            return Err(OrderRefused::NotAPlayersUnit);
        }
        let (Some(units), Some(selections)) =
            (bw.unit_array(), bw.selection.simulated_selections.as_ref())
        else {
            return Err(OrderRefused::NoGame);
        };
        let id = *command.first().ok_or(OrderRefused::NoGame)?;
        let lengths = bw.game_command_lengths();
        let game = lengths.get(usize::from(id)).copied();
        if game != Some(command.len() as u32) {
            return Err(OrderRefused::UnknownCommandLength {
                id,
                game,
                built: command.len(),
            });
        }
        let mut commands = vec![command::SELECT_EXTENDED, 1];
        commands.extend_from_slice(&units.to_unique_id(unit).to_le_bytes());
        commands.extend_from_slice(command);

        let row = selections
            .resolve()
            .add(usize::from(player) * SELECTION_SLOTS);
        let mut selection = [std::ptr::null_mut(); SELECTION_SLOTS];
        for (i, slot) in selection.iter_mut().enumerate() {
            *slot = *row.add(i);
        }
        process_as(bw, player, &commands);
        for (i, &slot) in selection.iter().enumerate() {
            *row.add(i) = slot;
        }
        Ok(())
    }
}

/// Runs `commands`, as the local player's input sent them, as `player`'s: the way their own client
/// would have, for the units they own. Unlike an order given with [`order_unit`], a selection among
/// them stays the player's selection in the simulation, which the orders after it act on.
///
/// Must run between logic steps, where the sandbox's queued actions run.
pub(super) unsafe fn run_commands(
    bw: &BwScr,
    player: u8,
    commands: &[u8],
) -> Result<(), OrderRefused> {
    unsafe {
        if player >= 8 {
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
pub(super) unsafe fn select_command(bw: &BwScr, units: &[Unit]) -> Option<Vec<u8>> {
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

/// Runs `commands` through the game's command processor as `player`, with the synced RNG on.
unsafe fn process_as(bw: &BwScr, player: u8, commands: &[u8]) {
    unsafe {
        let rng = SyncedRngEnabled::new(&bw.enable_rng);
        bw.command_user.write(u32::from(player));
        bw.unique_command_user.write(u32::from(player));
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

const HOLD_POSITION: u8 = 0x2b;
/// The last byte of an order command: the order replaces the unit's orders rather than being
/// queued after them.
const NOT_QUEUED: u8 = 0;
/// The last byte of an order command: the order is queued after the unit's orders.
const QUEUED: u8 = 1;
/// The fog unit id of a command that names no unit type to find under the fog.
const NO_FOW_UNIT: u16 = 0xe4;

/// The extended targeted order command: `{ u8 id, u16 x, u16 y, u32 target tag, u16 fog unit id,
/// u8 order, u8 queued }`, `target` 0 for none.
fn targeted_order(order: OrderId, (x, y): (i16, i16), target: u32) -> Vec<u8> {
    let mut command = vec![command::TARGETED_ORDER_EXTENDED];
    command.extend_from_slice(&x.to_le_bytes());
    command.extend_from_slice(&y.to_le_bytes());
    command.extend_from_slice(&target.to_le_bytes());
    command.extend_from_slice(&NO_FOW_UNIT.to_le_bytes());
    command.push(order.0);
    command.push(NOT_QUEUED);
    command
}

/// The order a unit is carrying out, and those queued after it.
#[derive(Clone, Debug)]
pub struct UnitOrderState {
    pub current: OrderTarget,
    /// The orders queued after the current one, first to run first.
    pub queued: Vec<OrderTarget>,
}

/// An order and what it targets.
#[derive(Copy, Clone, Debug)]
pub struct OrderTarget {
    pub order: OrderId,
    pub position: (i16, i16),
    pub unit: Option<Unit>,
}

/// Reads the orders of `unit`.
pub(super) unsafe fn order_state(unit: Unit) -> UnitOrderState {
    unsafe {
        let raw = *unit;
        let target = &(*raw).order_target;
        let current = OrderTarget {
            order: unit.order(),
            position: (target.pos.x, target.pos.y),
            unit: Unit::from_ptr(target.unit),
        };
        let mut queued = Vec::new();
        let mut next = (*raw).order_queue_begin;
        while !next.is_null() && queued.len() < MAX_QUEUE {
            let entry: &bw::Order = &*next;
            queued.push(OrderTarget {
                order: OrderId(entry.order_id),
                position: (entry.target.pos.x, entry.target.pos.y),
                unit: Unit::from_ptr(entry.target.unit),
            });
            next = entry.next;
        }
        UnitOrderState { current, queued }
    }
}

/// More orders than a unit's queue can hold, which a walk of one stops at.
const MAX_QUEUE: usize = 64;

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

    #[test]
    fn a_targeted_order_is_laid_out_as_the_game_reads_it() {
        assert_eq!(
            targeted_order(order::ATTACK, (0x10, 0x20), 0x2cc0),
            [
                0x61, 0x10, 0x00, 0x20, 0x00, 0xc0, 0x2c, 0x00, 0x00, 0xe4, 0x00, 0x08, 0x00
            ],
        );
        assert_eq!(
            targeted_order(order::PATROL, (-1, 3), 0),
            [
                0x61, 0xff, 0xff, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0xe4, 0x00, 0x98, 0x00
            ],
        );
    }
}
