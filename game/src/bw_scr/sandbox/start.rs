//! Starting a melee sandbox game at the start location the player picked.
//!
//! The game decides who starts where by shuffling the players over the player ids as it starts:
//! player id `n` gets the start location the map placed for player slot `n`, kept in
//! `Game::start_position`. Once the map is loaded and the view is on the local player's start
//! location, every player id's starting units are made at its start location, before the first
//! frame. Just before they are, the local player's start location is swapped with the one picked,
//! so their town hall and workers start there, and the view is moved after them. Whichever player
//! the shuffle had put at the picked location starts at the local player's instead. Nothing but the
//! positions changes: who is which player id, the races, and every draw the shuffle made from the
//! synced RNG stay as the game decided them.
//!
//! The swap is made only for a sandbox game's own simulation. A replay of the game is played
//! back without it, so its players start where the shuffle put them.

use std::sync::atomic::{AtomicU32, Ordering};

use crate::bw::Bw;
use crate::bw_scr::BwScr;
use crate::game_thread;

/// Makes the players' starting units through `create_starting_units`, having first moved the local
/// player to the start location the sandbox game's setup picked, if it picked one.
///
/// The game has already decided where the view starts by then, from the local player's start
/// location, and keeps it in `Game::screen_pos_x_tiles` and `screen_pos_y_tiles` until the view is
/// first shown, so those are moved by as much as the start location was. The game keeps the view
/// it shows from them inside the map.
pub(in crate::bw_scr) unsafe fn create_starting_units(
    bw: &BwScr,
    create_starting_units: impl FnOnce(),
) {
    unsafe {
        let moved = move_to_picked_start(bw);
        create_starting_units();
        let game = bw.game();
        if let Some((from, to)) = moved.filter(|_| !game.is_null()) {
            let shift = |tiles: u16, from: u16, to: u16, max: u16| {
                let moved = i32::from(tiles) + (i32::from(to) - i32::from(from)) / 32;
                moved.clamp(0, i32::from(max)) as u16
            };
            let before = ((*game).screen_pos_x_tiles, (*game).screen_pos_y_tiles);
            (*game).screen_pos_x_tiles = shift(before.0, from[0], to[0], (*game).map_width_tiles);
            (*game).screen_pos_y_tiles = shift(before.1, from[1], to[1], (*game).map_height_tiles);
            debug!(
                "Sandbox start: view moved from tile {before:?} to {:?} (view now at {:?})",
                ((*game).screen_pos_x_tiles, (*game).screen_pos_y_tiles),
                (bw.screen_x.resolve(), bw.screen_y.resolve()),
            );
        }
    }
}

/// Swaps the local player's start location with the one the sandbox game's setup picked, returning
/// where the local player's start location was and where it is now if it moved.
unsafe fn move_to_picked_start(bw: &BwScr) -> Option<([u16; 2], [u16; 2])> {
    if !game_thread::is_sandbox() || game_thread::is_replay() || game_thread::is_ums() {
        return None;
    }
    let picked = game_thread::setup_info().and_then(|x| x.start_location)?;
    unsafe {
        let game = bw.game();
        if game.is_null() {
            return None;
        }
        let players = std::slice::from_raw_parts(bw.players(), 8);
        let local = bw.local_player_id.resolve();
        debug!(
            "Sandbox start: local player {local}, picked start location {picked}, start positions \
             {:?}, player types {:?}",
            (*game).start_position,
            players.iter().map(|x| x.player_type).collect::<Vec<_>>(),
        );
        let positions = &mut (*game).start_position;
        let Some(local) = usize::try_from(local).ok().filter(|&x| x < positions.len()) else {
            warn!("Sandbox start: the local player {local} has no start location to move");
            return None;
        };
        let from = positions[local];
        let picked = usize::from(picked);
        match swapped_start(positions, local, picked) {
            Ok(()) => {
                debug!(
                    "Sandbox start: player {local} starts at {:?}; player {picked} (type {}) at \
                     {:?}",
                    positions[local], players[picked].player_type, positions[picked],
                );
                Some((from, positions[local]))
            }
            Err(reason) => {
                warn!("Sandbox start: not moving player {local}: {reason}");
                None
            }
        }
    }
}

/// Logs where every player's town halls are, how many units each player has and where the view
/// is, once per game at its first logic step, so where each player really started can be read from
/// the log.
pub(in crate::bw_scr) unsafe fn log_starting_town_halls(bw: &BwScr) {
    static LOGGED_GAME: AtomicU32 = AtomicU32::new(u32::MAX);
    unsafe {
        let game = bw.game();
        if game.is_null() || (*game).frame_count != 0 {
            return;
        }
        let seed = bw.rng_seed();
        if LOGGED_GAME.swap(seed, Ordering::Relaxed) == seed {
            return;
        }
        let halls = bw
            .active_units()
            .filter(|unit| unit.id().is_town_hall())
            .map(|unit| (unit.player(), unit.id().0, unit.position()))
            .collect::<Vec<_>>();
        let mut units_per_player = [0u32; 12];
        for unit in bw.active_units() {
            if let Some(count) = units_per_player.get_mut(usize::from(unit.player())) {
                *count += 1;
            }
        }
        debug!(
            "Sandbox start: local player {}, town halls (player, unit, position) {halls:?}, units \
             per player {units_per_player:?}, view at {:?}",
            bw.local_player_id.resolve(),
            (bw.screen_x.resolve(), bw.screen_y.resolve()),
        );
    }
}

/// Swaps the start locations of player ids `local` and `picked`, refusing a picked location the map
/// doesn't have. A player slot the map placed no start location for is left at the map's origin.
fn swapped_start(positions: &mut [[u16; 2]; 8], local: usize, picked: usize) -> Result<(), String> {
    match positions.get(picked) {
        None => Err(format!("start location {picked} is not a player slot")),
        Some(&[0, 0]) => Err(format!("the map has no start location {picked}")),
        Some(_) => {
            positions.swap(local, picked);
            Ok(())
        }
    }
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn swaps_with_the_picked_location() {
        let mut positions = [[0u16; 2]; 8];
        positions[0] = [100, 200];
        positions[1] = [300, 400];
        positions[2] = [500, 600];
        swapped_start(&mut positions, 1, 2).unwrap();
        assert_eq!(positions[1], [500, 600]);
        assert_eq!(positions[2], [300, 400]);
        assert_eq!(positions[0], [100, 200]);
    }

    #[test]
    fn refuses_a_location_the_map_has_not() {
        let mut positions = [[0u16; 2]; 8];
        positions[0] = [100, 200];
        assert!(swapped_start(&mut positions, 0, 3).is_err());
        assert!(swapped_start(&mut positions, 0, 8).is_err());
        assert_eq!(positions[0], [100, 200]);
    }
}
