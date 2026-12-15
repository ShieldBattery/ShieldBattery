//! Starting a melee sandbox game at the start locations the player picked, for themselves and for
//! their computer opponent.
//!
//! The game decides who starts where by shuffling the players over the player ids as it starts:
//! player id `n` gets the start location the map placed for player slot `n`, kept in
//! `Game::start_position`. Once the map is loaded and the view is on the local player's start
//! location, every player id's starting units are made at its start location, before the first
//! frame. Just before they are, the local player's start location is swapped with the one picked,
//! then the computer's with the one picked for it, so their town halls and workers start there, and
//! the view is moved after the local player. Whichever player the shuffle had put at a picked
//! location starts where the player moved there started instead. Where both picked the same
//! location, the local player gets it. Nothing but the positions changes: who is which player id,
//! the races, and every draw the shuffle made from the synced RNG stay as the game decided them.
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

/// Moves the local player and their computer opponent to the start locations the sandbox game's
/// setup picked for them, returning where the local player's start location was and where it is now
/// if it moved.
unsafe fn move_to_picked_start(bw: &BwScr) -> Option<([u16; 2], [u16; 2])> {
    if !game_thread::is_sandbox() || game_thread::is_replay() || game_thread::is_ums() {
        return None;
    }
    let setup = game_thread::setup_info()?;
    let (local_pick, computer_pick) = (setup.start_location, setup.computer_start_location);
    if local_pick.is_none() && computer_pick.is_none() {
        return None;
    }
    unsafe {
        let game = bw.game();
        if game.is_null() {
            return None;
        }
        let players = std::slice::from_raw_parts(bw.players(), 8);
        let local = bw.local_player_id.resolve();
        let positions = &mut (*game).start_position;
        debug!(
            "Sandbox start: local player {local}, picked start locations {local_pick:?} and \
             {computer_pick:?} for the computer, start positions {positions:?}, player types {:?}",
            players.iter().map(|x| x.player_type).collect::<Vec<_>>(),
        );
        let Some(local) = usize::try_from(local).ok().filter(|&x| x < positions.len()) else {
            warn!("Sandbox start: the local player {local} has no start location to move");
            return None;
        };
        let computer = players
            .iter()
            .position(|player| player.player_type == COMPUTER_PLAYER_TYPE);
        let original = *positions;
        let from = positions[local];
        if let Some(pick) = local_pick
            && let Err(reason) = move_player_to(positions, &original, local, usize::from(pick))
        {
            warn!("Sandbox start: not moving player {local}: {reason}");
        }
        match (computer, computer_pick) {
            (_, None) => (),
            (None, Some(_)) => warn!("Sandbox start: no computer player to move"),
            (Some(_), Some(pick)) if Some(pick) == local_pick => {
                warn!(
                    "Sandbox start: start location {pick} was picked for both; the local player has it"
                );
            }
            (Some(computer), Some(pick)) => {
                if let Err(reason) =
                    move_player_to(positions, &original, computer, usize::from(pick))
                {
                    warn!("Sandbox start: not moving computer player {computer}: {reason}");
                }
            }
        }
        debug!("Sandbox start: start positions now {positions:?}");
        (positions[local] != from).then_some((from, positions[local]))
    }
}

/// The player type of a slot the game's AI plays.
const COMPUTER_PLAYER_TYPE: u8 = 1;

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

/// Moves player id `player` to the start location the map placed for player slot `location`, as
/// `original` has the start locations before any were moved, swapping with whoever is there now.
/// Refuses a location the map doesn't have: a player slot the map placed no start location for is
/// left at the map's origin.
fn move_player_to(
    positions: &mut [[u16; 2]; 8],
    original: &[[u16; 2]; 8],
    player: usize,
    location: usize,
) -> Result<(), String> {
    let target = match original.get(location) {
        None => return Err(format!("start location {location} is not a player slot")),
        Some(&[0, 0]) => return Err(format!("the map has no start location {location}")),
        Some(&target) => target,
    };
    if player >= positions.len() {
        return Err(format!("player {player} has no start location"));
    }
    let holder = positions
        .iter()
        .position(|&position| position == target)
        .ok_or_else(|| format!("nobody starts at start location {location}"))?;
    positions.swap(player, holder);
    Ok(())
}

#[cfg(test)]
mod test {
    use super::*;

    fn map() -> [[u16; 2]; 8] {
        let mut positions = [[0u16; 2]; 8];
        positions[0] = [100, 200];
        positions[1] = [300, 400];
        positions[2] = [500, 600];
        positions[3] = [700, 800];
        positions
    }

    #[test]
    fn swaps_with_the_picked_location() {
        let original = map();
        let mut positions = original;
        move_player_to(&mut positions, &original, 1, 2).unwrap();
        assert_eq!(positions[1], [500, 600]);
        assert_eq!(positions[2], [300, 400]);
        assert_eq!(positions[0], [100, 200]);
    }

    #[test]
    fn refuses_a_location_the_map_has_not() {
        let original = map();
        let mut positions = original;
        assert!(move_player_to(&mut positions, &original, 0, 5).is_err());
        assert!(move_player_to(&mut positions, &original, 0, 8).is_err());
        assert_eq!(positions, original);
    }

    #[test]
    fn both_players_reach_their_picks() {
        let original = map();
        let mut positions = original;
        // The local player is player 0, the computer player 1; they pick 2 and 3.
        move_player_to(&mut positions, &original, 0, 2).unwrap();
        move_player_to(&mut positions, &original, 1, 3).unwrap();
        assert_eq!(positions[0], original[2]);
        assert_eq!(positions[1], original[3]);
        let mut sorted = positions;
        sorted.sort();
        let mut expected = original;
        expected.sort();
        assert_eq!(sorted, expected);
    }

    #[test]
    fn the_computer_can_take_the_local_players_shuffled_location() {
        let original = map();
        let mut positions = original;
        // The computer, player 1, picks where the shuffle put the local player 0, who picked 2.
        move_player_to(&mut positions, &original, 0, 2).unwrap();
        move_player_to(&mut positions, &original, 1, 0).unwrap();
        assert_eq!(positions[0], original[2]);
        assert_eq!(positions[1], original[0]);
    }
}
