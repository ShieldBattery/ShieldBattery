//! What each player of a sandbox game has besides their units: minerals and gas, and upgrades and
//! technologies. What they had as the game started is kept, for the controls to put back.

use bw_dat::{TechId, UpgradeId};
use overlay_ui::sandbox::{Research, all_research};
use parking_lot::Mutex;

use super::{control, is_dying_or_erased, unit_upgrades, units_with_loaded};
use crate::bw::Bw;
use crate::bw_scr::BwScr;

/// The players that can have any of it.
const PLAYERS: u8 = 8;

/// The most of a resource a player is given: the game's own sums of it are signed.
const MOST_RESOURCES: u32 = i32::MAX as u32;

/// What one player had as the game started.
#[derive(Clone, Debug, Default)]
struct Starting {
    minerals: u32,
    gas: u32,
    research: Vec<(Research, u8)>,
}

/// What each player had as this game started, by their id. Empty until it is noted.
static STARTING: Mutex<Vec<Starting>> = Mutex::new(Vec::new());

/// Forgets the game before, as a game starts.
pub(super) fn reset_for_game_init() {
    STARTING.lock().clear();
}

/// Notes what every player has as what they started with.
pub(super) unsafe fn note_starting(bw: &BwScr) {
    let Some(game) = (unsafe { game(bw) }) else {
        return;
    };
    *STARTING.lock() = (0..PLAYERS)
        .map(|player| Starting {
            minerals: game.minerals(player),
            gas: game.gas(player),
            research: all_research()
                .map(|research| (research, level(game, player, research)))
                .collect(),
        })
        .collect();
}

fn starting(player: u8) -> Option<Starting> {
    STARTING.lock().get(usize::from(player)).cloned()
}

unsafe fn game(bw: &BwScr) -> Option<bw_dat::Game> {
    unsafe {
        let game = bw.game();
        (!game.is_null()).then(|| bw_dat::Game::from_ptr(game))
    }
}

/// Adds `amount` to `player`'s minerals and to their gas.
pub(super) unsafe fn add_resources(bw: &BwScr, player: u8, amount: u32) {
    let Some(game) = (unsafe { game(bw) }).filter(|_| player < PLAYERS) else {
        return;
    };
    let more = |held: u32| held.saturating_add(amount).min(MOST_RESOURCES);
    game.set_minerals(player, more(game.minerals(player)));
    game.set_gas(player, more(game.gas(player)));
    debug!("Sandbox: gave player {player} {amount} minerals and gas");
}

/// Puts `player`'s minerals and gas back to what they started with.
pub(super) unsafe fn reset_resources(bw: &BwScr, player: u8) {
    let Some((game, starting)) = (unsafe { game(bw) }).zip(starting(player)) else {
        return;
    };
    let Starting { minerals, gas, .. } = starting;
    game.set_minerals(player, minerals);
    game.set_gas(player, gas);
    debug!("Sandbox: player {player} is back to {minerals} minerals and {gas} gas");
}

/// Gives `player` every upgrade and technology of all three races at the most the game gives them.
pub(super) unsafe fn max_out_research(bw: &BwScr, player: u8) {
    let most: Vec<(Research, u8)> = all_research().map(|x| (x, u8::MAX)).collect();
    unsafe { set_research(bw, player, &most) };
}

/// Puts `player`'s upgrades and technologies back to what they started with.
pub(super) unsafe fn reset_research(bw: &BwScr, player: u8) {
    if let Some(starting) = starting(player) {
        unsafe { set_research(bw, player, &starting.research) };
    }
}

/// The level `player` has `research` at, which for a technology is whether they have it.
fn level(game: bw_dat::Game, player: u8, research: Research) -> u8 {
    match research {
        Research::Upgrade(id) => game.upgrade_level(player, UpgradeId(u16::from(id))),
        Research::Tech(id) => u8::from(game.tech_researched(player, TechId(u16::from(id)))),
    }
}

/// Sets each of `levels` of `player`'s, up to the most the game gives them, and brings their units'
/// speeds in line with it: the game reads the other bonuses off the level as it needs them, and a
/// unit's speed only when an upgrade of it finishes.
pub(super) unsafe fn set_research(bw: &BwScr, player: u8, levels: &[(Research, u8)]) {
    unsafe {
        let Some(game) = game(bw).filter(|_| player < PLAYERS) else {
            return;
        };
        for &(research, level) in levels {
            match research {
                Research::Upgrade(id) => {
                    let upgrade = UpgradeId(u16::from(id));
                    let level = level.min(game.upgrade_max_level(player, upgrade));
                    game.set_upgrade_level(player, upgrade, level);
                    // The latest word on it goes for every unit of theirs.
                    unit_upgrades::follow_player(player, upgrade);
                }
                Research::Tech(id) => {
                    game.set_tech_level(player, TechId(u16::from(id)), level.min(1));
                }
            }
        }
        control::rebuild_console();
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
            "Sandbox: set {} of player {player}'s upgrades and technologies; the speed of \
             {updated} units looked at again",
            levels.len()
        );
    }
}
