//! The game's side of the alliances screen: what the screen shows, read out of the game and the chat
//! settings, and what the player does on it turned into game commands, chat settings and requests
//! to the app.

use std::time::{Duration, Instant};

use byteorder::{ByteOrder, LittleEndian};
use overlay_ui::alliances::{
    AlliancePlayerView, AllianceState, AlliancesAction, AlliancesView, ChatTargetChoice,
    ChatTargetOption, PlayerStanding, RecipientName, ReportReason, ReportState,
};
use overlay_ui::observer::RaceView;
use parking_lot::Mutex;

use crate::app_messages::{self, GameSetupInfo, SbUserId};
use crate::bw;
use crate::bw::commands;
use crate::bw_scr::chat::{ChatManager, OtherPlayer, ReportStatus};
use crate::game_thread::{GameThreadMessage, send_game_msg_to_async};

use super::{BwVars, stats};

/// How long the screen keeps showing an alliance or vision the player set before the game has
/// carried it out. A command takes a few turns to come back around, and a switch that sprang back
/// in the meantime would read as the change having failed; one the game never carries out (a game
/// that ignores it) springs back once this has passed.
const SENT_HOLD: Duration = Duration::from_secs(3);

/// How many players the game keeps alliances between, neutral slots included.
const ALLIANCE_SLOTS: usize = 12;

/// The players who take part in a game and can have alliances: the first eight. The rest are
/// neutral slots and observers.
const PLAYER_SLOTS: usize = 8;

/// `game.chat_dialog_recipient`'s value for everyone, and for the player's allies.
const RECIPIENT_EVERYONE: u8 = 8;
const RECIPIENT_ALLIES: u8 = 9;

/// The alliance levels the game keeps in `game.alliances`.
const ENEMY: u8 = 0;
const ALLIED: u8 = 1;
const ALLIED_VICTORY: u8 = 2;

/// How long one game frame lasts at Fastest, in milliseconds, which is the speed every
/// ShieldBattery game is played at. Turns the frame count into the game time a report is stamped
/// with.
const FASTEST_FRAME_MS: u64 = 42;

/// What the game's rules allow of alliances and chat recipients this game.
#[derive(Copy, Clone, Default, Debug)]
pub struct AllianceRules {
    /// Whether players may change their alliances and shared vision: the game type allows allies,
    /// and ShieldBattery has not fixed them for this game. The game ignores either command
    /// otherwise.
    pub alliances_open: bool,
    /// Whether chat can go to allies, which the game type decides even where ShieldBattery has fixed
    /// the alliances themselves.
    pub allies_chat: bool,
    /// Whether a team's players share control of one set of units: the team game types. Chat there
    /// goes to a team rather than to one player.
    pub shared_control: bool,
}

/// The screen's state that lives between frames.
#[derive(Default)]
pub(super) struct AlliancesState {
    /// The alliances the player last set, and when, until the game holds them.
    sent_alliances: Option<([u8; ALLIANCE_SLOTS], Instant)>,
    /// The shared vision the player last set, and when, until the game holds it.
    sent_vision: Option<(u16, Instant)>,
}

impl AlliancesState {
    /// Builds the screen from the game, the lobby it was set up from, and the chat settings.
    pub(super) fn build_view(
        &mut self,
        bw: &BwVars,
        rules: AllianceRules,
        setup: Option<&GameSetupInfo>,
        chat: &Mutex<ChatManager>,
        now: Instant,
    ) -> AlliancesView {
        let (others, reports) = {
            let chat = chat.lock();
            let others = chat.others();
            let reports = others
                .iter()
                .map(|other| chat.report_status(other.user_id, now))
                .collect::<Vec<_>>();
            (others, reports)
        };
        let local = bw.local_player_id;
        let alliances = self.shown_alliances(bw, now);
        let vision = self.shown_vision(bw, now);
        let row = |player_id: u8, person: Option<(&OtherPlayer, Option<ReportStatus>)>| {
            player_view(bw, rules, setup, player_id, person, &alliances, vision)
        };
        // SAFETY: the player table is the game's, with a slot for every player id.
        let rows = unsafe { listed_players(bw.players, local, &others) }
            .into_iter()
            .map(|listed| {
                let person = listed.person.map(|index| (&others[index], reports[index]));
                (listed.player_id, row(listed.player_id, person))
            })
            .collect::<Vec<_>>();

        let mut chat_targets = vec![ChatTargetOption {
            choice: ChatTargetChoice::All,
            recipient: None,
            color: None,
            muted: false,
        }];
        if rules.allies_chat {
            chat_targets.push(ChatTargetOption {
                choice: ChatTargetChoice::Allies,
                recipient: None,
                color: None,
                muted: false,
            });
        }
        if rules.shared_control {
            chat_targets.extend(team_targets(bw, &others));
        } else {
            // Chat reaches people, and only those still in the game.
            chat_targets.extend(
                rows.iter()
                    .filter(|(_, player)| {
                        player.user_id.is_some() && player.standing != PlayerStanding::Left
                    })
                    .map(|(player_id, player)| ChatTargetOption {
                        choice: ChatTargetChoice::Recipient(*player_id),
                        recipient: Some(RecipientName::Player(player.name.clone())),
                        color: Some(player.color),
                        muted: player.muted,
                    }),
            );
        }
        // SAFETY: the game struct is the game's own, and read on the thread that runs it.
        let recipient = unsafe { (**bw.game).chat_dialog_recipient };
        let chat_target = match recipient {
            RECIPIENT_EVERYONE => ChatTargetChoice::All,
            RECIPIENT_ALLIES if rules.allies_chat => ChatTargetChoice::Allies,
            value => ChatTargetChoice::Recipient(value),
        };
        let chat_target = match chat_targets
            .iter()
            .any(|option| option.choice == chat_target)
        {
            true => chat_target,
            false => ChatTargetChoice::All,
        };
        AlliancesView {
            players: rows.into_iter().map(|(_, player)| player).collect(),
            alliances_open: rules.alliances_open,
            allied_victory: usize::from(local) < ALLIANCE_SLOTS
                && alliances[usize::from(local)] == ALLIED_VICTORY,
            chat_target,
            chat_targets,
        }
    }

    /// Carries out what the player did on the screen, returning the game command it takes, if it
    /// takes one.
    pub(super) fn apply(
        &mut self,
        action: AlliancesAction,
        bw: &BwVars,
        rules: AllianceRules,
        chat: &Mutex<ChatManager>,
        now: Instant,
    ) -> Option<Vec<u8>> {
        let local = usize::from(bw.local_player_id);
        // Only a player in the game has alliances to set: the game would write an observer's
        // command past the end of its alliance table.
        let can_set_alliances =
            rules.alliances_open && !bw.is_replay_or_obs && local < PLAYER_SLOTS;
        match action {
            AlliancesAction::SetAllied { player_id, allied } => {
                if !can_set_alliances || usize::from(player_id) >= PLAYER_SLOTS {
                    return None;
                }
                let mut alliances = self.shown_alliances(bw, now);
                set_allied(&mut alliances, local, usize::from(player_id), allied);
                Some(self.send_alliances(alliances, now))
            }
            AlliancesAction::SetAlliedVictory(shared) => {
                if !can_set_alliances {
                    return None;
                }
                let mut alliances = self.shown_alliances(bw, now);
                set_allied_victory(&mut alliances, shared);
                Some(self.send_alliances(alliances, now))
            }
            AlliancesAction::SetSharedVision { player_id, shared } => {
                if !can_set_alliances || usize::from(player_id) >= PLAYER_SLOTS {
                    return None;
                }
                let mut vision = self.shown_vision(bw, now) | 1 << local;
                match shared {
                    true => vision |= 1 << player_id,
                    false => vision &= !(1 << player_id),
                }
                self.sent_vision = Some((vision, now));
                Some(vision_command(vision).to_vec())
            }
            AlliancesAction::SetChatTarget(choice) => {
                let recipient = match choice {
                    ChatTargetChoice::All => RECIPIENT_EVERYONE,
                    ChatTargetChoice::Allies => RECIPIENT_ALLIES,
                    ChatTargetChoice::Recipient(value) => value,
                };
                // SAFETY: the game struct is the game's own, and written on the thread that runs
                // it, the way the game's own recipient dialog writes it.
                unsafe {
                    (**bw.game).chat_dialog_recipient = recipient;
                }
                None
            }
            AlliancesAction::SetMuted { user_id, muted } => {
                let mut chat = chat.lock();
                match muted {
                    true => chat.add_muted_player(SbUserId(user_id)),
                    false => chat.remove_muted_player(SbUserId(user_id)),
                }
                None
            }
            AlliancesAction::SetAllMuted(muted) => {
                let mut chat = chat.lock();
                match muted {
                    true => chat.mute_all(),
                    false => chat.unmute_all(),
                }
                None
            }
            AlliancesAction::SetBlocked { user_id, blocked } => {
                chat.lock().set_blocked(SbUserId(user_id), blocked);
                None
            }
            AlliancesAction::Report { user_id, reason } => {
                let user_id = SbUserId(user_id);
                if chat.lock().start_report(user_id, now) {
                    let game_seconds = u64::from(bw.game.frame_count()) * FASTEST_FRAME_MS / 1000;
                    send_game_msg_to_async(GameThreadMessage::ReportPlayer(
                        app_messages::ReportPlayer {
                            user_id,
                            reason: report_reason(reason),
                            game_seconds: u32::try_from(game_seconds).unwrap_or(u32::MAX),
                        },
                    ));
                }
                None
            }
        }
    }

    fn send_alliances(&mut self, alliances: [u8; ALLIANCE_SLOTS], now: Instant) -> Vec<u8> {
        self.sent_alliances = Some((alliances, now));
        alliance_command(&alliances).to_vec()
    }

    /// The local player's alliances as the screen shows them: what they last set, until the game
    /// holds it or the hold runs out, and the game's own otherwise.
    fn shown_alliances(&mut self, bw: &BwVars, now: Instant) -> [u8; ALLIANCE_SLOTS] {
        let local = usize::from(bw.local_player_id);
        let held = match local < ALLIANCE_SLOTS {
            // SAFETY: the game struct is read on the thread that runs it.
            true => unsafe { (**bw.game).alliances[local] },
            false => [ENEMY; ALLIANCE_SLOTS],
        };
        match self.sent_alliances {
            Some((sent, at)) if sent != held && now.duration_since(at) < SENT_HOLD => sent,
            _ => {
                self.sent_alliances = None;
                held
            }
        }
    }

    /// The local player's shared vision as the screen shows it, the same way.
    fn shown_vision(&mut self, bw: &BwVars, now: Instant) -> u16 {
        let local = usize::from(bw.local_player_id);
        let held = match local < ALLIANCE_SLOTS {
            // SAFETY: the game struct is read on the thread that runs it. Only the players' bits
            // are a player's to set, which a vision command carries in its low byte.
            true => unsafe { (**bw.game).visions[local] as u16 & 0xff },
            false => 0,
        };
        match self.sent_vision {
            Some((sent, at)) if sent & 0xff != held && now.duration_since(at) < SENT_HOLD => {
                sent & 0xff
            }
            _ => {
                self.sent_vision = None;
                held
            }
        }
    }
}

/// A player the alliances screen has a row for.
pub struct ListedPlayer {
    pub player_id: u8,
    /// Where in the people the list was made from this one is. `None` for a computer.
    pub person: Option<usize>,
}

/// The players the alliances screen lists, in the order it lists them: those of `others` who are
/// playing, and the computers. Chat commands count these rows to find the player `#1` names, so
/// the order must come from here for both.
///
/// # Safety
///
/// `players` must be the game's player table, with a slot for every player id.
pub unsafe fn listed_players(
    players: *mut bw::Player,
    local: u8,
    others: &[OtherPlayer],
) -> Vec<ListedPlayer> {
    let people = others.iter().enumerate().filter_map(|(index, other)| {
        let player_id = other.player_id?.0;
        (usize::from(player_id) < PLAYER_SLOTS).then_some(ListedPlayer {
            player_id,
            person: Some(index),
        })
    });
    let computers = (0..PLAYER_SLOTS as u8)
        .filter(|&player_id| {
            player_id != local && unsafe { stats::is_computer_slot(players, player_id) }
        })
        .map(|player_id| ListedPlayer {
            player_id,
            person: None,
        });
    let mut listed = people.chain(computers).collect::<Vec<_>>();
    // Changing alliances must not move rows under the pointer. Use the game's fixed teams, then
    // names: in melee a player's id is their start location's index in the map, so ordering by id
    // would tell the player where each opponent spawned.
    listed.sort_by_cached_key(|player| {
        let name = match player.person {
            Some(index) => others[index].name.to_lowercase(),
            None => unsafe { stats::slot_name(players, player.player_id) }.to_lowercase(),
        };
        let team = unsafe { (*players.add(usize::from(player.player_id))).team };
        (team, name, player.player_id)
    });
    listed
}

/// One player's row: a person when `person` is given, with their chat settings and how a report
/// about them stands, and a computer otherwise.
fn player_view(
    bw: &BwVars,
    rules: AllianceRules,
    setup: Option<&GameSetupInfo>,
    player_id: u8,
    person: Option<(&OtherPlayer, Option<ReportStatus>)>,
    alliances: &[u8; ALLIANCE_SLOTS],
    vision: u16,
) -> AlliancePlayerView {
    let local = bw.local_player_id;
    // SAFETY: the player table is the game's, with a slot for every player id, and the game struct
    // is read on the thread that runs it.
    let (player, local_team, victory_state) = unsafe {
        (
            *bw.players.add(usize::from(player_id)),
            (usize::from(local) < PLAYER_SLOTS).then(|| (*bw.players.add(usize::from(local))).team),
            (**bw.game).victory_state[usize::from(player_id)],
        )
    };
    // The game marks a player who has left by their slot's type, and one it has beaten by their
    // victory state.
    let left = matches!(player.player_type, 10 | 11);
    let defeated = matches!(victory_state, 1 | 2);
    // A teammate sharing the player's units is the player as far as the game is concerned, and a
    // computer's alliances are its own.
    let shares_units = rules.shared_control && player.team != 0 && Some(player.team) == local_team;
    let allyable = person.is_some()
        && player_id != local
        && !shares_units
        && usize::from(local) < PLAYER_SLOTS;
    let standing = match () {
        _ if left => PlayerStanding::Left,
        _ if defeated => PlayerStanding::Defeated,
        _ if allyable => PlayerStanding::Allyable(AllianceState {
            player_id,
            allied: alliances[usize::from(player_id)] != ENEMY,
            vision: vision & (1 << player_id) != 0,
        }),
        _ => PlayerStanding::Fixed,
    };
    AlliancePlayerView {
        team: player.team,
        user_id: person.map(|(other, _)| other.user_id.0),
        name: match person {
            Some((other, _)) => other.name.clone(),
            None => stats::player_name(bw, player_id),
        },
        color: stats::player_color(bw, player_id),
        race: chosen_race(bw, setup, player_id),
        standing,
        muted: person.is_some_and(|(other, _)| other.muted),
        blocked: person.is_some_and(|(other, _)| other.blocked),
        report: match person.and_then(|(_, report)| report) {
            None => ReportState::None,
            Some(ReportStatus::Sending) => ReportState::Sending,
            Some(ReportStatus::Sent) => ReportState::Sent,
            Some(ReportStatus::Failed) => ReportState::Failed,
        },
    }
}

/// The race a player chose in the lobby, which is Random for one who left it to the game: the
/// screen is where players check what they are up against, and the race a Random pick resolved to
/// is not theirs to know from here.
pub(super) fn chosen_race(bw: &BwVars, setup: Option<&GameSetupInfo>, player_id: u8) -> RaceView {
    match stats::picked_random(bw, setup, player_id) {
        true => RaceView::Random,
        false => stats::player_race(bw, player_id).1,
    }
}

/// The reason a report is filed for, as the app names it.
fn report_reason(reason: ReportReason) -> app_messages::ReportReason {
    match reason {
        ReportReason::Cheating => app_messages::ReportReason::Cheating,
        ReportReason::Abandoning => app_messages::ReportReason::Abandoning,
        ReportReason::Griefing => app_messages::ReportReason::Griefing,
        ReportReason::AbusiveChat => app_messages::ReportReason::AbusiveChat,
    }
}

/// The teams chat can go to in a game whose teams share control: every team with a person on it,
/// the player's own included, as the game's own recipient dialog lists them.
fn team_targets(bw: &BwVars, others: &[OtherPlayer]) -> Vec<ChatTargetOption> {
    let mut teams = others
        .iter()
        .filter_map(|other| other.player_id)
        .map(|id| id.0)
        .chain(std::iter::once(bw.local_player_id))
        .filter(|&id| usize::from(id) < PLAYER_SLOTS)
        // SAFETY: the player table is the game's, with a slot for every player id.
        .map(|id| unsafe { (*bw.players.add(usize::from(id))).team })
        .filter(|&team| team != 0)
        .collect::<Vec<_>>();
    teams.sort_unstable();
    teams.dedup();
    teams
        .into_iter()
        .map(|team| ChatTargetOption {
            choice: ChatTargetChoice::Recipient(team),
            recipient: Some(RecipientName::Team(team)),
            color: None,
            muted: false,
        })
        .collect()
}

/// Allies `local` with `player`, or makes them enemies. An ally gets the level the player gives every
/// ally, which the game keeps in the player's own entry: allied, or allied with a shared victory.
fn set_allied(alliances: &mut [u8; ALLIANCE_SLOTS], local: usize, player: usize, allied: bool) {
    alliances[player] = match allied {
        true => alliances[local].max(ALLIED),
        false => ENEMY,
    };
}

/// Shares a victory with every ally, or stops sharing it, the way the game's own alliance dialog
/// does: every entry that is not an enemy moves together, the player's own among them, which is
/// where the game keeps the level a new ally gets.
fn set_allied_victory(alliances: &mut [u8; ALLIANCE_SLOTS], shared: bool) {
    for entry in alliances.iter_mut().filter(|entry| **entry != ENEMY) {
        *entry = match shared {
            true => ALLIED_VICTORY,
            false => ALLIED,
        };
    }
}

/// The game command setting the sender's alliances: two bits for each of the twelve slots.
fn alliance_command(alliances: &[u8; ALLIANCE_SLOTS]) -> [u8; 5] {
    let packed = alliances
        .iter()
        .enumerate()
        .fold(0u32, |packed, (slot, &level)| {
            packed | u32::from(level & 3) << (slot * 2)
        });
    let mut command = [commands::id::ALLIANCE, 0, 0, 0, 0];
    LittleEndian::write_u32(&mut command[1..], packed);
    command
}

/// The game command setting who the sender shares vision with: a bit for each player.
fn vision_command(vision: u16) -> [u8; 3] {
    let mut command = [commands::id::VISION, 0, 0];
    LittleEndian::write_u16(&mut command[1..], vision);
    command
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bw::players::BwPlayerId;

    /// A melee game's alliances as the game starts them for player 0: allied with itself and with
    /// the neutral slot, enemies with everyone else.
    fn melee_start() -> [u8; ALLIANCE_SLOTS] {
        let mut alliances = [ENEMY; ALLIANCE_SLOTS];
        alliances[0] = ALLIED;
        alliances[11] = ALLIED;
        alliances
    }

    #[test]
    fn the_alliance_command_packs_two_bits_per_slot() {
        let mut alliances = melee_start();
        alliances[3] = ALLIED_VICTORY;
        let command = alliance_command(&alliances);
        assert_eq!(command[0], commands::id::ALLIANCE);
        let packed = LittleEndian::read_u32(&command[1..]);
        assert_eq!(packed, 1 | 2 << 6 | 1 << 22);
    }

    /// Rows go by team and then name, with a computer among the people, and leave out observers and
    /// whoever is not in the game.
    #[test]
    fn players_are_listed_by_team_then_name() {
        let other = |name: &str, player_id: Option<u8>| OtherPlayer {
            name: name.into(),
            user_id: SbUserId(1),
            player_id: player_id.map(BwPlayerId),
            muted: false,
            blocked: false,
        };
        // SAFETY: the player struct is plain data, for which zeroes are valid.
        let mut players: [bw::Player; 16] = unsafe { std::mem::zeroed() };
        for (player_id, team) in [(0, 1), (1, 2), (2, 2), (3, 1), (4, 2)] {
            players[player_id].team = team;
        }
        players[4].player_type = bw::PLAYER_TYPE_COMPUTER;
        players[4].name[..3].copy_from_slice(b"Bot");
        let others = [
            other("zeta", Some(1)),
            other("Alpha", Some(2)),
            other("watcher", Some(12)),
            other("ally", Some(3)),
            other("absent", None),
        ];
        // SAFETY: the table has a slot for every player id.
        let listed = unsafe { listed_players(players.as_mut_ptr(), 0, &others) };
        assert_eq!(
            listed
                .iter()
                .map(|player| (player.player_id, player.person))
                .collect::<Vec<_>>(),
            [(3, Some(3)), (2, Some(1)), (4, None), (1, Some(0))],
        );
    }

    #[test]
    fn the_vision_command_carries_the_mask() {
        assert_eq!(vision_command(0b1001), [commands::id::VISION, 0b1001, 0]);
    }

    /// Allying gives the new ally whatever level the player gives every ally, so a player who has
    /// turned allied victory on shares it with the ally they just made.
    #[test]
    fn a_new_ally_gets_the_players_own_level() {
        let mut alliances = melee_start();
        set_allied(&mut alliances, 0, 2, true);
        assert_eq!(alliances[2], ALLIED);
        set_allied_victory(&mut alliances, true);
        set_allied(&mut alliances, 0, 4, true);
        assert_eq!(alliances[4], ALLIED_VICTORY);
        set_allied(&mut alliances, 0, 2, false);
        assert_eq!(alliances[2], ENEMY);
    }

    /// Allied victory moves every ally together and leaves enemies as they are.
    #[test]
    fn allied_victory_moves_every_ally_and_no_enemy() {
        let mut alliances = melee_start();
        alliances[5] = ALLIED;
        set_allied_victory(&mut alliances, true);
        assert_eq!(alliances[0], ALLIED_VICTORY);
        assert_eq!(alliances[5], ALLIED_VICTORY);
        assert_eq!(alliances[11], ALLIED_VICTORY);
        assert_eq!(alliances[3], ENEMY);
        set_allied_victory(&mut alliances, false);
        assert_eq!(alliances[0], ALLIED);
        assert_eq!(alliances[5], ALLIED);
    }
}
