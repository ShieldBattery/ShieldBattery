//! Starting the players of a sandbox game at the start locations its setup picked for them.
//!
//! The game decides who starts where by shuffling the players over the player ids as it starts:
//! player id `n` gets the start location the map placed for player slot `n`, kept in
//! `Game::start_position`. Once the map is loaded and the view is on the local player's start
//! location, every player id's starting units are made at its start location, before the first
//! frame. Just before they are, each player with a pick is swapped with whoever holds the location
//! picked for them, so their town halls and workers start there, and the view is moved after the
//! local player. Whichever player held a picked location starts where the player moved there
//! started instead, which is how a chain of picks (one player taking a second's location while the
//! second takes a third's) ends with each of them where they were sent. Nothing but the positions
//! changes: who is which player id, the races, the teams and every draw the shuffle made from the
//! synced RNG stay as the game decided them.
//!
//! Every game type but Use Map Settings, Top vs Bottom included, has its starting units made by
//! this one function from `Game::start_position`, after the shuffle has decided both the player
//! ids and the start positions, so the swap holds the same whatever the shuffle did with the
//! teams: each pick moves its own player and the one it swaps with, and nobody else. A team's
//! alliances go by player id, set up after the shuffle, so they stay with the players wherever
//! they start. A game under the map's own settings places its players by the map and isn't
//! touched.
//!
//! A pick names a player by its index into the setup's slots, which the shuffle makes no record
//! of: the setup writes slot `i` as player id `i`, and the shuffle moves the players' records to
//! the player ids it gives them, renumbering them as it goes. The local player is the local player
//! id. A computer's record carries nothing of its own: computers differ only by the race picked
//! for them and their team, and two computers alike in both are interchangeable, whichever slot
//! each came from. So each computer of the setup is matched with a game computer on its team
//! playing the race picked for it, those with a race picked first, then those left to chance with
//! the computers on their team that are left. The game keeps no record of a race left to chance,
//! and may have rolled it by then, so a computer left to chance can be matched with any computer
//! on its team that no computer with a race picked needs, which is always as good as the one the
//! shuffle really moved it to: both play a race the setup allowed, on its team. In a game without
//! team forces every player is on a side of their own, so the team the setup gives a computer
//! there is not compared. A computer no game computer on its team is left for, which takes the
//! game numbering its teams otherwise than the setup does, is matched by race alone, with a
//! warning.
//!
//! The swap is made only for a sandbox game's own simulation. A replay of the game is played
//! back without it, so its players start where the shuffle put them.

use std::fmt::Write;
use std::sync::atomic::{AtomicU32, Ordering};

use parking_lot::Mutex;

use super::conditions;
use crate::app_messages::{GameSetupInfo, PlayedSlot, PlayerInfo, SandboxStartLocation};
use crate::bw::players::AssignedRace;
use crate::bw::{self, Bw};
use crate::bw_scr::BwScr;
use crate::game_thread;

/// Who plays as each of the setup's slots, and the player slot the map placed the start location
/// they started at for. Empty in a game under the map's own settings.
static STARTED: Mutex<Vec<(Option<u8>, Option<u32>)>> = Mutex::new(Vec::new());

/// Forgets the players of the game before, as a game starts.
pub(super) fn reset_for_game_init() {
    STARTED.lock().clear();
}

/// Who plays as each of the setup's slots, in a game that isn't under the map's own settings.
pub(super) fn players_of_slots() -> Vec<Option<u8>> {
    STARTED.lock().iter().map(|x| x.0).collect()
}

/// The color of each player of a game that isn't under the map's own settings, with the setup's slot
/// they play as.
pub(super) unsafe fn colors(bw: &BwScr) -> Vec<(u32, u8)> {
    let colors = unsafe { (*bw.game()).scr_player_color_preference };
    (0..)
        .zip(players_of_slots())
        .filter_map(|(slot, player)| Some((slot, *colors.get(usize::from(player?))?)))
        .collect()
}

/// Has the players keep the colors they had in the game this one takes the place of. Must run
/// before the players without a color are given a random one.
pub(in crate::bw_scr) unsafe fn keep_colors(bw: &BwScr) {
    let Some(carried_over) = conditions::carried_over() else {
        return;
    };
    let players = players_of_slots();
    for &(slot, color) in &carried_over.colors {
        if let Some(&Some(player)) = players.get(slot as usize)
            && player < 8
        {
            unsafe { (*bw.game()).scr_player_color_preference[usize::from(player)] = color };
        }
    }
    debug!(
        "Sandbox start: colors {:?} for the slots' players {players:?}",
        carried_over.colors
    );
}

/// The race and start location each player of the setup's slots is played with, for those the game
/// has. Under the map's own settings, where its slots are player ids and their places the map's to
/// give, no start locations.
pub(super) unsafe fn played_slots(bw: &BwScr) -> Vec<PlayedSlot> {
    unsafe {
        let Some(setup) = game_thread::setup_info() else {
            return Vec::new();
        };
        let started = match game_thread::is_ums() {
            true => setup.slots.iter().map(|x| (x.player_id, None)).collect(),
            false => STARTED.lock().clone(),
        };
        let players = std::slice::from_raw_parts(bw.players(), 8);
        (0u32..)
            .zip(started)
            .filter_map(|(slot, (player, start_location))| {
                let race = match players.get(usize::from(player?))?.race {
                    bw::RACE_ZERG => AssignedRace::Zerg,
                    bw::RACE_TERRAN => AssignedRace::Terran,
                    bw::RACE_PROTOSS => AssignedRace::Protoss,
                    _ => return None,
                };
                Some(PlayedSlot {
                    slot,
                    race,
                    start_location,
                })
            })
            .collect()
    }
}

/// Which of the start locations `original` has, by the player slot the map placed them for, each
/// player of `slot_players` starts at with the players at `positions`.
fn started_at(
    positions: &[[u16; 2]; 8],
    original: &[[u16; 2]; 8],
    slot_players: &[Option<u8>],
) -> Vec<(Option<u8>, Option<u32>)> {
    slot_players
        .iter()
        .map(|&player| {
            let location = player
                .and_then(|player| positions.get(usize::from(player)))
                // Where a player slot without a start location is left.
                .filter(|&&position| position != [0, 0])
                .and_then(|position| original.iter().position(|x| x == position));
            (player, location.map(|x| x as u32))
        })
        .collect()
}

/// Makes the players' starting units through `create_starting_units`, having first moved the
/// players to the start locations the sandbox game's setup picked for them, then turns the AI off
/// for the computers the setup asks that of (see [`computer_ai`](super::computer_ai)).
///
/// The game has already decided where the view starts by then, from the local player's start
/// location, and keeps it in `Game::screen_pos_x_tiles` and `screen_pos_y_tiles` until the view is
/// first shown, so those are moved by as much as the start location was. The game keeps the view
/// it shows from them inside the map.
pub(in crate::bw_scr) unsafe fn create_starting_units(
    bw: &'static BwScr,
    create_starting_units: impl FnOnce(),
) {
    unsafe {
        let setup = sandbox_melee_setup();
        let slot_players = setup.and_then(|setup| slot_players(bw, setup));
        let original = (!bw.game().is_null()).then(|| (*bw.game()).start_position);
        let moved = match (setup, &slot_players) {
            (Some(setup), Some(slot_players)) => move_to_picked_starts(bw, setup, slot_players),
            _ => None,
        };
        if let (Some(slot_players), Some(original)) = (&slot_players, original) {
            *STARTED.lock() =
                started_at(&(*bw.game()).start_position, &original, &slot_players.ids);
        }
        create_starting_units();
        if let (Some(setup), Some(slot_players)) = (setup, &slot_players) {
            let players = ai_off_players(&setup.sandbox_options.computers_without_ai, slot_players);
            super::computer_ai::turn_off(bw, &players);
        } else if game_thread::setup_info()
            .is_some_and(|setup| !setup.sandbox_options.computers_without_ai.is_empty())
            && game_thread::is_sandbox()
        {
            warn!("Sandbox: the AI of computers is left on in a game under the map's settings");
        }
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

/// The setup of the sandbox game starting, if it is one not played under the map's own settings.
fn sandbox_melee_setup() -> Option<&'static GameSetupInfo> {
    if !game_thread::is_sandbox() || game_thread::is_replay() || game_thread::is_ums() {
        return None;
    }
    game_thread::setup_info()
}

/// The game player id each of the setup's slots plays as (see [`player_ids_of_slots`]), and the
/// local player's, as the game is about to make the starting units. `None` without a local player
/// to go by.
unsafe fn slot_players(bw: &BwScr, setup: &GameSetupInfo) -> Option<SlotPlayers> {
    unsafe {
        let players = std::slice::from_raw_parts(bw.players(), 8);
        let game_players: Vec<GamePlayer> = players.iter().map(GamePlayer::of).collect();
        let local = bw.local_player_id.resolve();
        let Some(local) = u8::try_from(local).ok().filter(|&x| x < 8) else {
            warn!("Sandbox start: the local player {local} is no player to start");
            return None;
        };
        let (ids, teams_ignored) = player_ids_of_slots(
            &setup_players(setup),
            &game_players,
            local,
            has_team_forces(setup),
        );
        if !teams_ignored.is_empty() {
            warn!(
                "Sandbox start: no computer on their team was left for the computers of slots \
                 {teams_ignored:?}; matched them by race alone"
            );
        }
        debug!(
            "Sandbox start: local player {local}, setup slots are player ids {ids:?}, players \
             {game_players:?}",
        );
        Some(SlotPlayers { local, ids })
    }
}

/// Who plays as which game player id.
struct SlotPlayers {
    local: u8,
    /// The player id of each of the setup's slots, `None` for a slot that is no player.
    ids: Vec<Option<u8>>,
}

/// The player ids of the computers in the setup's `slots` that `slot_players` has.
fn ai_off_players(slots: &[u32], slot_players: &SlotPlayers) -> Vec<u8> {
    slots
        .iter()
        .filter_map(|&slot| {
            let player = usize::try_from(slot)
                .ok()
                .and_then(|slot| slot_players.ids.get(slot).copied().flatten());
            if player.is_none() {
                warn!("Sandbox: no player of the game's was found for slot {slot}; AI left on");
            }
            player.filter(|&player| player != slot_players.local)
        })
        .collect()
}

/// Moves the players the sandbox game's setup picked start locations for to them, returning where
/// the local player's start location was and where it is now if it moved.
unsafe fn move_to_picked_starts(
    bw: &BwScr,
    setup: &GameSetupInfo,
    slot_players: &SlotPlayers,
) -> Option<([u16; 2], [u16; 2])> {
    let picks = &setup.sandbox_options.start_locations;
    if picks.is_empty() {
        return None;
    }
    unsafe {
        let game = bw.game();
        if game.is_null() {
            return None;
        }
        let local = slot_players.local;
        let positions = &mut (*game).start_position;
        debug!("Sandbox start: picks {picks:?}, start positions {positions:?}");
        let original = *positions;
        let from = positions[usize::from(local)];
        for problem in place_players(positions, &original, picks, &slot_players.ids, local) {
            warn!("Sandbox start: {problem}");
        }
        debug!("Sandbox start: start positions now {positions:?}");
        let to = positions[usize::from(local)];
        (to != from).then_some((from, to))
    }
}

/// Whether the setup's game type gives its players teams: its players' teams are compared when
/// matching them with the game's.
fn has_team_forces(setup: &GameSetupInfo) -> bool {
    setup.bw_game_type().is_some_and(|x| x.has_team_forces())
}

/// What the setup says of each of its slots, as far as telling its players apart in the game goes.
fn setup_players(setup: &GameSetupInfo) -> Vec<SetupPlayer> {
    let local_user = game_thread::local_user_id();
    setup
        .slots
        .iter()
        .map(|slot| {
            SetupPlayer::of(slot, |slot| {
                local_user.is_none_or(|x| slot.user_id == Some(x))
            })
        })
        .collect()
}

/// What the setup says of the player in one of its slots.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
enum SetupPlayer {
    /// The local user, playing.
    Local,
    /// A computer, with the race picked for it (a `bw::RACE_*`, random included) and its team.
    Computer { race: u8, team: u8 },
    /// No player of the game's: an observer, an open or closed slot, or someone else.
    Other,
}

impl SetupPlayer {
    fn of(slot: &PlayerInfo, is_local: impl Fn(&PlayerInfo) -> bool) -> SetupPlayer {
        if slot.is_human() && is_local(slot) {
            SetupPlayer::Local
        } else if slot.is_computer() {
            SetupPlayer::Computer {
                race: slot.bw_race(),
                team: slot.team_id,
            }
        } else {
            SetupPlayer::Other
        }
    }
}

/// What the game holds for one player id as its starting units are about to be made.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
struct GamePlayer {
    player_type: u8,
    race: u8,
    team: u8,
}

impl GamePlayer {
    fn of(player: &bw::Player) -> GamePlayer {
        GamePlayer {
            player_type: player.player_type,
            race: player.race,
            team: player.team,
        }
    }

    fn is_computer(&self) -> bool {
        matches!(
            self.player_type,
            bw::PLAYER_TYPE_COMPUTER | bw::PLAYER_TYPE_LOBBY_COMPUTER
        )
    }
}

/// The game player id each of the setup's slots plays as (see the module's docs), `None` for a slot
/// that is no player, or a computer no game computer is left to match. `teams` says whether a
/// computer is matched with the game's computers on its team.
///
/// A computer that no game computer on its team is left for is matched as if the game had no
/// teams, so that a game whose teams aren't numbered as its setup's still has its computers
/// placed; the slots matched so are returned as well.
fn player_ids_of_slots(
    setup: &[SetupPlayer],
    game: &[GamePlayer],
    local: u8,
    teams: bool,
) -> (Vec<Option<u8>>, Vec<usize>) {
    let mut ids = vec![None; setup.len()];
    let mut taken = vec![false; game.len()];
    if let Some(taken) = taken.get_mut(usize::from(local)) {
        *taken = true;
    }
    for (slot, player) in setup.iter().enumerate() {
        if *player == SetupPlayer::Local {
            ids[slot] = Some(local);
        }
    }
    let mut teams_ignored = Vec::new();
    for by_team in [true, false] {
        if by_team && !teams {
            continue;
        }
        // Every computer with a race picked is matched before any left to chance, which can then
        // only take what none of the others needs.
        for random in [false, true] {
            for (slot, player) in setup.iter().enumerate() {
                let SetupPlayer::Computer { race, team } = *player else {
                    continue;
                };
                if ids[slot].is_some() || (race == bw::RACE_RANDOM) != random {
                    continue;
                }
                let found = game.iter().enumerate().position(|(id, game)| {
                    !taken[id]
                        && game.is_computer()
                        && (random || game.race == race)
                        && (!by_team || game.team == team)
                });
                if let Some(id) = found {
                    taken[id] = true;
                    ids[slot] = Some(id as u8);
                    if teams && !by_team {
                        teams_ignored.push(slot);
                    }
                }
            }
        }
    }
    (ids, teams_ignored)
}

/// Moves each player with a pick to the start location picked for them, as `original` has the
/// start locations before any were moved, `slot_players` being the player id each of the setup's
/// slots plays as. The local player's pick is carried out first, the rest in the order given.
/// Returns why each pick that was not carried out was not.
fn place_players(
    positions: &mut [[u16; 2]; 8],
    original: &[[u16; 2]; 8],
    picks: &[SandboxStartLocation],
    slot_players: &[Option<u8>],
    local: u8,
) -> Vec<String> {
    let player_of = |slot: u32| {
        usize::try_from(slot)
            .ok()
            .and_then(|slot| slot_players.get(slot))
    };
    let mut ordered: Vec<&SandboxStartLocation> = picks.iter().collect();
    ordered.sort_by_key(|pick| player_of(pick.slot) != Some(&Some(local)));
    let mut problems = Vec::new();
    // The player, the slot and the location of every pick carried out.
    let mut placed: Vec<(u8, u32, u32)> = Vec::new();
    for pick in ordered {
        let SandboxStartLocation { slot, location } = *pick;
        let player = match player_of(slot) {
            None => {
                problems.push(format!(
                    "not moving slot {slot}: the setup has {} slots",
                    slot_players.len()
                ));
                continue;
            }
            Some(None) => {
                problems.push(format!(
                    "not moving slot {slot}: no player of the game's was found for it"
                ));
                continue;
            }
            Some(&Some(player)) => player,
        };
        if let Some(&(_, earlier, _)) = placed.iter().find(|x| x.0 == player) {
            problems.push(format!(
                "not moving slot {slot} to start location {location}: player {player} was moved \
                 for slot {earlier} already"
            ));
            continue;
        }
        if let Some(&(_, earlier, _)) = placed.iter().find(|x| x.2 == location) {
            problems.push(format!(
                "not moving slot {slot} to start location {location}: slot {earlier} has it"
            ));
            continue;
        }
        let moved = usize::try_from(location)
            .map_err(|_| format!("start location {location} is not a player slot"))
            .and_then(|location| move_player_to(positions, original, player.into(), location));
        match moved {
            Ok(()) => placed.push((player, slot, location)),
            Err(reason) => problems.push(format!(
                "not moving slot {slot} (player {player}) to start location {location}: {reason}"
            )),
        }
    }
    problems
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

/// Logs who every player is and where they started, once per game at its first logic step, so
/// the placements and the sides can be read from the log.
pub(in crate::bw_scr) unsafe fn log_starting_players(bw: &BwScr) {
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
        let local = bw.local_player_id.resolve();
        let players = std::slice::from_raw_parts(bw.players(), 8);
        let mut started: Vec<StartedPlayer> = players
            .iter()
            .enumerate()
            .map(|(id, player)| (id, GamePlayer::of(player)))
            .filter(|&(id, player)| {
                player.is_computer()
                    || player.player_type == bw::PLAYER_TYPE_HUMAN
                    || super::computer_ai::is_ai_off(id as u8)
            })
            .map(|(id, player)| {
                let alliances = &(*game).alliances;
                let allied = |from: usize, to: usize| {
                    alliances
                        .get(from)
                        .and_then(|x| x.get(to))
                        .is_some_and(|&x| x != 0)
                };
                let local = usize::try_from(local).unwrap_or(usize::MAX);
                StartedPlayer {
                    id: id as u8,
                    player_type: player.player_type,
                    race: player.race,
                    team: player.team,
                    toward_local: (id != local).then(|| (allied(local, id), allied(id, local))),
                    allies: (0..8u8)
                        .filter(|&other| usize::from(other) != id && allied(id, other.into()))
                        .collect(),
                    halls: Vec::new(),
                    units: 0,
                }
            })
            .collect();
        for unit in bw.active_units() {
            let Some(player) = started.iter_mut().find(|x| x.id == unit.player()) else {
                continue;
            };
            player.units += 1;
            if unit.id().is_town_hall() {
                let position = unit.position();
                player.halls.push((position.x, position.y));
            }
        }
        let resources = super::game_and_local_player(bw)
            .map(|(game, player)| (game.minerals(player), game.gas(player)));
        debug!(
            "{}",
            describe_start(
                local,
                (bw.screen_x.resolve(), bw.screen_y.resolve()),
                resources,
                &started,
            )
        );
    }
}

/// One player of the game as it starts, for the log.
struct StartedPlayer {
    id: u8,
    player_type: u8,
    race: u8,
    team: u8,
    /// Whether the local player is allied with them, and whether they are allied with the local
    /// player. `None` for the local player.
    toward_local: Option<(bool, bool)>,
    /// The other player ids they are allied with.
    allies: Vec<u8>,
    /// Where their town halls are, in map pixels.
    halls: Vec<(i16, i16)>,
    units: u32,
}

/// The line the start of a sandbox game is logged with.
fn describe_start(
    local: u32,
    view: (u32, u32),
    resources: Option<(u32, u32)>,
    players: &[StartedPlayer],
) -> String {
    let mut line = format!("Sandbox start: local player {local}, view at {view:?}");
    if let Some((minerals, gas)) = resources {
        let _ = write!(line, ", {minerals} minerals and {gas} gas");
    }
    for (i, player) in players.iter().enumerate() {
        let separator = if i == 0 { "; " } else { " | " };
        let kind = match player.player_type {
            bw::PLAYER_TYPE_HUMAN => "human".to_string(),
            bw::PLAYER_TYPE_COMPUTER | bw::PLAYER_TYPE_LOBBY_COMPUTER => "computer".to_string(),
            bw::PLAYER_TYPE_UNUSED => "computer with its AI off".to_string(),
            other => format!("type {other}"),
        };
        let race = match player.race {
            bw::RACE_ZERG => "zerg".to_string(),
            bw::RACE_TERRAN => "terran".to_string(),
            bw::RACE_PROTOSS => "protoss".to_string(),
            bw::RACE_RANDOM => "random".to_string(),
            other => format!("race {other}"),
        };
        let side = match player.toward_local {
            None => "local",
            Some((true, true)) => "ally",
            Some((false, false)) => "enemy",
            Some((true, false)) => "allied by you only",
            Some((false, true)) => "allied with you only",
        };
        let _ = write!(
            line,
            "{separator}player {}: {kind} {race} team {} {side}, allies {:?}, halls {:?}, {} units",
            player.id, player.team, player.allies, player.halls, player.units,
        );
    }
    line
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

    fn pick(slot: u32, location: u32) -> SandboxStartLocation {
        SandboxStartLocation { slot, location }
    }

    /// Every location the map has is still held by exactly one player id.
    fn assert_still_a_permutation(positions: [[u16; 2]; 8], original: [[u16; 2]; 8]) {
        let mut sorted = positions;
        sorted.sort();
        let mut expected = original;
        expected.sort();
        assert_eq!(sorted, expected);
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
    fn every_picked_player_reaches_their_pick() {
        let original = map();
        let mut positions = original;
        // Slots 0..4 play as player ids 3, 0, 1 and 2; the local player is 3.
        let slots = [Some(3), Some(0), Some(1), Some(2)];
        let problems = place_players(
            &mut positions,
            &original,
            &[pick(0, 1), pick(1, 3), pick(3, 0)],
            &slots,
            3,
        );
        assert!(problems.is_empty(), "{problems:?}");
        assert_eq!(positions[3], original[1]);
        assert_eq!(positions[0], original[3]);
        assert_eq!(positions[2], original[0]);
        assert_still_a_permutation(positions, original);
    }

    #[test]
    fn a_chain_of_picks_ends_with_each_where_they_were_sent() {
        let original = map();
        let mut positions = original;
        // A (player 0) takes B's (player 1) location while B takes C's (player 2), and C is left
        // the location A vacated. The local player, 3, picks nothing.
        let slots = [Some(0), Some(1), Some(2), Some(3)];
        let problems = place_players(
            &mut positions,
            &original,
            &[pick(0, 1), pick(1, 2)],
            &slots,
            3,
        );
        assert!(problems.is_empty(), "{problems:?}");
        assert_eq!(positions[0], original[1]);
        assert_eq!(positions[1], original[2]);
        assert_eq!(positions[2], original[0]);
        assert_still_a_permutation(positions, original);

        // The same chain given the other way round.
        let mut positions = original;
        let problems = place_players(
            &mut positions,
            &original,
            &[pick(1, 2), pick(0, 1)],
            &slots,
            3,
        );
        assert!(problems.is_empty(), "{problems:?}");
        assert_eq!(positions[0], original[1]);
        assert_eq!(positions[1], original[2]);
        assert_eq!(positions[2], original[0]);
        assert_eq!(positions[3], original[3]);
        assert_still_a_permutation(positions, original);
    }

    #[test]
    fn a_later_pick_never_moves_an_earlier_one() {
        let original = map();
        let mut positions = original;
        // The local player 0 picks 2; then the computer, player 1, picks where the shuffle put the
        // local player.
        let slots = [Some(0), Some(1)];
        let problems = place_players(
            &mut positions,
            &original,
            &[pick(0, 2), pick(1, 0)],
            &slots,
            0,
        );
        assert!(problems.is_empty(), "{problems:?}");
        assert_eq!(positions[0], original[2]);
        assert_eq!(positions[1], original[0]);
        assert_still_a_permutation(positions, original);
    }

    #[test]
    fn a_location_picked_twice_goes_to_the_local_player_or_the_first_pick() {
        let original = map();
        let slots = [Some(2), Some(0), Some(1)];

        // The computer's pick comes first, but the local player (slot 0, player 2) gets it.
        let mut positions = original;
        let problems = place_players(
            &mut positions,
            &original,
            &[pick(1, 3), pick(0, 3)],
            &slots,
            2,
        );
        assert_eq!(problems.len(), 1, "{problems:?}");
        assert_eq!(positions[2], original[3]);
        assert_eq!(positions[0], original[0]);

        // Between two computers, the first one given has it.
        let mut positions = original;
        let problems = place_players(
            &mut positions,
            &original,
            &[pick(2, 3), pick(1, 3)],
            &slots,
            2,
        );
        assert_eq!(problems.len(), 1, "{problems:?}");
        assert_eq!(positions[1], original[3]);
        assert_eq!(positions[0], original[0]);
        assert_still_a_permutation(positions, original);
    }

    #[test]
    fn a_player_picked_for_twice_keeps_the_first_pick() {
        let original = map();
        let mut positions = original;
        let slots = [Some(0), Some(1)];
        let problems = place_players(
            &mut positions,
            &original,
            &[pick(1, 2), pick(1, 3)],
            &slots,
            0,
        );
        assert_eq!(problems.len(), 1, "{problems:?}");
        assert_eq!(positions[1], original[2]);
        assert_eq!(positions[3], original[3]);
    }

    #[test]
    fn bad_picks_are_skipped_and_the_rest_carried_out() {
        let original = map();
        let mut positions = original;
        // Slot 1 is an observer; slot 3 doesn't exist.
        let slots = [Some(0), None, Some(1)];
        let problems = place_players(
            &mut positions,
            &original,
            &[
                pick(1, 2),
                pick(3, 2),
                pick(u32::MAX, 2),
                pick(0, 5),
                pick(0, 8),
                pick(0, u32::MAX),
                pick(2, 3),
            ],
            &slots,
            0,
        );
        assert_eq!(problems.len(), 6, "{problems:?}");
        assert_eq!(positions[0], original[0]);
        assert_eq!(positions[1], original[3]);
        assert_eq!(positions[3], original[1]);
    }

    #[test]
    fn picking_the_location_a_player_has_leaves_everyone_where_they_are() {
        let original = map();
        let mut positions = original;
        let problems = place_players(&mut positions, &original, &[pick(0, 1)], &[Some(1)], 1);
        assert!(problems.is_empty(), "{problems:?}");
        assert_eq!(positions, original);
    }

    const HUMAN: GamePlayer = GamePlayer {
        player_type: bw::PLAYER_TYPE_HUMAN,
        race: bw::RACE_TERRAN,
        team: 1,
    };
    const NOBODY: GamePlayer = GamePlayer {
        player_type: bw::PLAYER_TYPE_NONE,
        race: bw::RACE_RANDOM,
        team: 0,
    };

    fn computer(race: u8, team: u8) -> GamePlayer {
        GamePlayer {
            player_type: bw::PLAYER_TYPE_COMPUTER,
            race,
            team,
        }
    }

    fn setup_computer(race: u8, team: u8) -> SetupPlayer {
        SetupPlayer::Computer { race, team }
    }

    /// The player ids of the setup's slots, every computer having been matched on its team where
    /// `teams` says to.
    fn ids_of(
        setup: &[SetupPlayer],
        game: &[GamePlayer],
        local: u8,
        teams: bool,
    ) -> Vec<Option<u8>> {
        let (ids, teams_ignored) = player_ids_of_slots(setup, game, local, teams);
        assert!(teams_ignored.is_empty(), "{teams_ignored:?}");
        ids
    }

    #[test]
    fn the_local_player_is_the_local_player_id() {
        let setup = [setup_computer(bw::RACE_ZERG, 0), SetupPlayer::Local];
        let game = [computer(bw::RACE_ZERG, 0), NOBODY, NOBODY, HUMAN];
        assert_eq!(ids_of(&setup, &game, 3, false), [Some(0), Some(3)]);
    }

    #[test]
    fn computers_are_matched_by_their_picked_race() {
        let setup = [
            SetupPlayer::Local,
            setup_computer(bw::RACE_PROTOSS, 0),
            setup_computer(bw::RACE_ZERG, 0),
            setup_computer(bw::RACE_TERRAN, 0),
        ];
        let game = [
            computer(bw::RACE_TERRAN, 0),
            HUMAN,
            computer(bw::RACE_ZERG, 0),
            NOBODY,
            computer(bw::RACE_PROTOSS, 0),
        ];
        assert_eq!(
            ids_of(&setup, &game, 1, false),
            [Some(1), Some(4), Some(2), Some(0)]
        );
    }

    #[test]
    fn a_random_computer_takes_only_what_the_picked_races_leave() {
        // The random computer rolled zerg; the zerg computer listed after it still finds its own.
        let setup = [
            SetupPlayer::Local,
            setup_computer(bw::RACE_RANDOM, 0),
            setup_computer(bw::RACE_ZERG, 0),
            setup_computer(bw::RACE_TERRAN, 0),
        ];
        let game = [
            computer(bw::RACE_ZERG, 0),
            computer(bw::RACE_TERRAN, 0),
            HUMAN,
            computer(bw::RACE_ZERG, 0),
        ];
        let ids = ids_of(&setup, &game, 2, false);
        assert_eq!(ids[0], Some(2));
        assert_eq!(ids[3], Some(1));
        // The zerg computer and the random one have the two zerg players, either way round.
        let mut zerg = [ids[1].unwrap(), ids[2].unwrap()];
        zerg.sort();
        assert_eq!(zerg, [0, 3]);
    }

    #[test]
    fn a_random_computer_matches_a_race_not_rolled_yet() {
        let setup = [SetupPlayer::Local, setup_computer(bw::RACE_RANDOM, 0)];
        let game = [HUMAN, computer(bw::RACE_RANDOM, 0)];
        assert_eq!(ids_of(&setup, &game, 0, false), [Some(0), Some(1)]);
    }

    #[test]
    fn computers_are_matched_on_their_team_where_the_game_has_teams() {
        // Two zerg computers on teams of their own, which the shuffle put the other way round.
        let setup = [
            setup_computer(bw::RACE_ZERG, 2),
            SetupPlayer::Local,
            setup_computer(bw::RACE_ZERG, 3),
        ];
        let game = [
            computer(bw::RACE_ZERG, 3),
            HUMAN,
            computer(bw::RACE_ZERG, 2),
        ];
        assert_eq!(ids_of(&setup, &game, 1, true), [Some(2), Some(1), Some(0)]);
        // Without teams the first alike is taken.
        assert_eq!(ids_of(&setup, &game, 1, false), [Some(0), Some(1), Some(2)]);
    }

    #[test]
    fn computers_of_teams_the_game_numbers_otherwise_are_matched_by_race() {
        // You vs computers, with the game numbering the computers' team 1 where the setup has 2.
        let setup = [
            SetupPlayer::Local,
            setup_computer(bw::RACE_PROTOSS, 2),
            setup_computer(bw::RACE_TERRAN, 2),
        ];
        let game = [
            computer(bw::RACE_TERRAN, 1),
            computer(bw::RACE_PROTOSS, 1),
            HUMAN,
        ];
        let (ids, teams_ignored) = player_ids_of_slots(&setup, &game, 2, true);
        assert_eq!(ids, [Some(2), Some(1), Some(0)]);
        assert_eq!(teams_ignored, [1, 2]);
    }

    #[test]
    fn a_computer_with_no_match_left_is_no_player() {
        let setup = [
            SetupPlayer::Local,
            setup_computer(bw::RACE_ZERG, 0),
            setup_computer(bw::RACE_ZERG, 0),
            SetupPlayer::Other,
        ];
        let game = [
            HUMAN,
            computer(bw::RACE_ZERG, 0),
            computer(bw::RACE_TERRAN, 0),
        ];
        assert_eq!(
            ids_of(&setup, &game, 0, false),
            [Some(0), Some(1), None, None]
        );
    }

    #[test]
    fn the_start_line_names_every_player_and_their_side() {
        let players = [
            StartedPlayer {
                id: 0,
                player_type: bw::PLAYER_TYPE_COMPUTER,
                race: bw::RACE_ZERG,
                team: 2,
                toward_local: Some((false, false)),
                allies: vec![5],
                halls: vec![(1200, 560)],
                units: 9,
            },
            StartedPlayer {
                id: 3,
                player_type: bw::PLAYER_TYPE_HUMAN,
                race: bw::RACE_TERRAN,
                team: 1,
                toward_local: None,
                allies: vec![],
                halls: vec![(100, 200)],
                units: 5,
            },
            StartedPlayer {
                id: 5,
                player_type: bw::PLAYER_TYPE_COMPUTER,
                race: bw::RACE_PROTOSS,
                team: 2,
                toward_local: Some((true, false)),
                allies: vec![0],
                halls: vec![],
                units: 0,
            },
        ];
        assert_eq!(
            describe_start(3, (1664, 3584), Some((5000, 5000)), &players),
            "Sandbox start: local player 3, view at (1664, 3584), 5000 minerals and 5000 gas; \
             player 0: computer zerg team 2 enemy, allies [5], halls [(1200, 560)], 9 units | \
             player 3: human terran team 1 local, allies [], halls [(100, 200)], 5 units | \
             player 5: computer protoss team 2 allied by you only, allies [0], halls [], 0 units"
        );
    }

    #[test]
    fn computers_without_ai_are_their_slots_players() {
        let slot_players = SlotPlayers {
            local: 3,
            ids: vec![Some(3), Some(0), None, Some(5)],
        };
        // A slot that is no player, one past the setup's slots and the local player's own are
        // left out.
        assert_eq!(ai_off_players(&[1, 2, 3, 0, 9], &slot_players), [0, 5]);
        assert!(ai_off_players(&[], &slot_players).is_empty());
    }
}
