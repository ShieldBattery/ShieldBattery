//! Keeping every player of a sandbox game in it, whatever they lose.
//!
//! A melee game defeats a player through the triggers the game gives every player of one: a player
//! who commands no buildings any more is defeated, and their units are taken off the map. In a
//! sandbox that is no end of anything: the player may have removed their buildings on purpose, to
//! try a position with units alone, or rebuilt one that has none. So the Defeat action of every
//! player's triggers is disabled before the first logic step runs them, as a map maker disables an
//! action, and the triggers that would have ended the game run without it. Nobody being defeated,
//! nobody wins either; the dialogs a decided game would open are kept closed anyway.
//!
//! This happens before the state the game started from is taken, so a reset to the start, which
//! puts the trigger lists back as they were then, keeps the actions disabled. Under the map's own
//! settings the triggers are the game, and are left alone.

use std::mem::size_of;

use crate::bw_scr::{BwScr, resolve_operand};

/// Players that have a trigger list.
const TRIGGER_LIST_PLAYERS: usize = 8;

/// Bytes of a trigger list node's two links, which come before its trigger.
const TRIGGER_LINKS_SIZE: usize = 2 * size_of::<usize>();

/// Offset in a trigger of its actions, of which it has [`TRIGGER_ACTION_COUNT`].
const TRIGGER_ACTIONS: usize = 0x140;
const TRIGGER_ACTION_COUNT: usize = 64;
const ACTION_SIZE: usize = 0x20;
/// Offset in an action of its type.
const ACTION_TYPE: usize = 0x1a;
/// Offset in an action of its flags.
const ACTION_FLAGS: usize = 0x1c;

/// The action type that defeats the trigger's player.
const DEFEAT_ACTION: u8 = 2;
/// The action flag of an action the trigger skips.
const ACTION_DISABLED: u8 = 0x2;

/// Disables the Defeat action of every trigger of every player, returning how many it disabled.
/// `None` when the trigger lists weren't found.
pub(super) unsafe fn disable_defeat_actions(bw: &BwScr) -> Option<u32> {
    unsafe {
        let op = bw.sandbox.player_trigger_lists?;
        let heads = resolve_operand(op, &[]);
        if heads == 0 {
            return None;
        }
        let mut disabled = 0;
        for player in 0..TRIGGER_LIST_PLAYERS {
            let head = (heads + player * 3 * size_of::<usize>()) as *const usize;
            for node in list_nodes(head) {
                disabled += disable_in_trigger((node + TRIGGER_LINKS_SIZE) as *mut u8);
            }
        }
        Some(disabled)
    }
}

/// Disables the Defeat actions of the trigger at `trigger`, returning how many there were.
unsafe fn disable_in_trigger(trigger: *mut u8) -> u32 {
    unsafe {
        let mut disabled = 0;
        for i in 0..TRIGGER_ACTION_COUNT {
            let action = trigger.add(TRIGGER_ACTIONS + i * ACTION_SIZE);
            if *action.add(ACTION_TYPE) == DEFEAT_ACTION {
                *action.add(ACTION_FLAGS) |= ACTION_DISABLED;
                disabled += 1;
            }
        }
        disabled
    }
}

/// Every node of the trigger list whose header (`last, first, count`) is at `head`, following the
/// second link from the header round to the header again, and no more than the header counts. A
/// list that was freed has its header pointing at itself.
unsafe fn list_nodes(head: *const usize) -> impl Iterator<Item = usize> {
    unsafe {
        let count = head.add(2).read();
        let head = head as usize;
        let mut node = (head as *const usize).add(1).read();
        std::iter::from_fn(move || {
            if node == head || node == 0 {
                return None;
            }
            let current = node;
            node = (node as *const usize).add(1).read();
            Some(current)
        })
        .take(count)
    }
}
