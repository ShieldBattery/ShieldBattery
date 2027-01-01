//! Computers of a sandbox game whose AI is off: their units do only what they are told, and
//! otherwise behave like the units of a player nobody is playing.
//!
//! The game runs its computer AI only for players whose slot is a computer's: it starts a melee
//! game's AI scripts only for them, its per-frame AI steps act only for them, and their units are
//! given the units.dat computer idle orders. Those hand an idle unit to the AI instead of having it
//! guard its position: a computer's Guard becomes Computer AI, which for a unit the AI has no record
//! of only reissues the computer idle order, so the unit never acquires a target, and an
//! Overlord's AI Patrol drifts over the AI's regions.
//!
//! So a computer whose AI is off has its slot made an unused one ([`bw::PLAYER_TYPE_UNUSED`]) right
//! after the game makes the starting units, which it makes only for human and computer slots, and
//! before it starts the melee AI scripts. The AI never starts for that player, and every unit the
//! player gets from then on (trained, morphed, or made by the sandbox) is given the human idle
//! orders, which acquire targets, fight back, and let an attack-move finish. The starting units,
//! which were given the computer idle orders as they were made, are given the human ones then.
//!
//! An unused slot is no active player for the melee victory triggers: it is nobody's opponent,
//! never defeated, and its triggers never run. A player whose only opponents have their AI off has
//! none, and the game declares their victory at once, as it does for a player alone on the map.
//! Under the map's own settings the triggers are the game, and a slot's type decides whose run, so
//! there the AI is left on.

use std::sync::atomic::{AtomicU8, Ordering};

use bw_dat::{OrderId, Unit, UnitId};

use crate::bw::{self, Bw};
use crate::bw_scr::BwScr;
use crate::bw_scr::thiscall::Thiscall;

/// The player ids of the computers whose AI was turned off, one bit each.
static AI_OFF: AtomicU8 = AtomicU8::new(0);

/// Forgets the computers of the game before, as a game starts.
pub(super) fn reset_for_game_init() {
    AI_OFF.store(0, Ordering::Relaxed);
}

/// Whether `player` is a computer whose AI is off.
pub(super) fn is_ai_off(player: u8) -> bool {
    player < 8 && AI_OFF.load(Ordering::Relaxed) & (1 << player) != 0
}

/// Turns the AI off for the computers `players`, once their starting units have been made (see
/// the module's docs). A player that isn't a computer is left as it is.
pub(super) unsafe fn turn_off(bw: &'static BwScr, players: &[u8]) {
    unsafe {
        let slots = bw.players();
        for &player in players {
            if player >= 8 {
                continue;
            }
            let slot = slots.add(usize::from(player));
            let was = (*slot).player_type;
            if !matches!(
                was,
                bw::PLAYER_TYPE_COMPUTER | bw::PLAYER_TYPE_LOBBY_COMPUTER
            ) {
                warn!("Sandbox: player {player} is no computer (type {was}); its AI is left as is");
                continue;
            }
            (*slot).player_type = bw::PLAYER_TYPE_UNUSED;
            AI_OFF.fetch_or(1 << player, Ordering::Relaxed);
            let reissued = give_human_idle_orders(bw, player);
            debug!(
                "Sandbox: AI off for player {player}: slot type {was} -> {}, {reissued} starting \
                 units given their human idle order",
                bw::PLAYER_TYPE_UNUSED,
            );
        }
    }
}

/// Gives every unit of `player` that is idle on its units.dat computer idle order the human idle
/// order instead. Returns how many units it gave one.
unsafe fn give_human_idle_orders(bw: &'static BwScr, player: u8) -> u32 {
    unsafe { switch_idle_orders(bw, player, UnitId::ai_init_order, UnitId::human_init_order) }
}

/// Gives every unit of `player` that is idle on its units.dat human idle order the computer idle
/// order instead, on which the AI's buildings take up what it wants made. Returns how many units
/// it gave one.
pub(super) unsafe fn give_computer_idle_orders(bw: &'static BwScr, player: u8) -> u32 {
    unsafe { switch_idle_orders(bw, player, UnitId::human_init_order, UnitId::ai_init_order) }
}

/// Gives every unit of `player` that is idle on the order `from` gives for its kind the one `to`
/// gives, the way the game issues an idle order.
unsafe fn switch_idle_orders(
    bw: &'static BwScr,
    player: u8,
    from: fn(UnitId) -> OrderId,
    to: fn(UnitId) -> OrderId,
) -> u32 {
    unsafe {
        let units: Vec<Unit> = bw
            .active_units()
            .filter(|unit| unit.player() == player)
            .collect();
        let mut reissued = 0;
        for unit in units {
            let (from, to) = (from(unit.id()), to(unit.id()));
            if unit.order() != from || from == to || !(**unit).order_queue_begin.is_null() {
                continue;
            }
            issue_order_without_target(bw, unit, to);
            reissued += 1;
        }
        reissued
    }
}

/// Gives `unit` the order `order` with no target in place of its current one and its queue, as
/// the game's `issue_immediate_order_without_target` does.
unsafe fn issue_order_without_target(bw: &'static BwScr, unit: Unit, order: OrderId) {
    unsafe {
        (**unit).order_flags |= 1;
        super::super::game::prepare_issue_order(bw, unit, order, 0, 0, None, NO_FOW_UNIT, true);
        let do_next_queued_order = Thiscall::<unsafe extern "C" fn(*mut bw::Unit)>::foreign(
            bw.do_next_queued_order.0 as usize,
        );
        do_next_queued_order.call1(*unit);
    }
}

/// The fog unit id of an order that names no unit type to find under the fog.
const NO_FOW_UNIT: u16 = 0xe4;
