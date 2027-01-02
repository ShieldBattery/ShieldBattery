use std::ffi::CString;
use std::time::{Duration, Instant};

use hashbrown::{HashMap, HashSet};

use crate::{
    app_messages::{
        BlockFailureReason, BlockRequestFailed, ReportOutcome, ReportResult, SbUserId,
        UserStatsAnswer, UserStatsPurpose,
    },
    bw::{get_bw, players::BwPlayerId},
    bw_scr::get_exe_build,
    game_state::JoinedPlayer,
    game_thread::{GameThreadMessage, send_game_msg_to_async},
    netcode_v2::ChatTarget,
};

/// The tag an observer's screen puts ahead of a player's chat message, saying whether it was said to
/// everyone or only to the sender's team. Observers see both, as on Battle.net, and the line the
/// game prints carries nothing else that tells them apart.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum ObserverChatTag {
    None = 0,
    All = 1,
    Team = 2,
}

impl ObserverChatTag {
    /// The tag for a line a player sent to `target`, as the local client shows it. Only an
    /// observer's screen tags lines, and only lines from players: an observer's own lines already
    /// print as an observer's.
    pub fn for_line(local_is_observer: bool, sender_is_observer: bool, target: ChatTarget) -> Self {
        if !local_is_observer || sender_is_observer {
            return ObserverChatTag::None;
        }
        match target {
            ChatTarget::All => ObserverChatTag::All,
            ChatTarget::Allies => ObserverChatTag::Team,
            ChatTarget::Observers | ChatTarget::Players(_) => ObserverChatTag::None,
        }
    }

    pub fn from_u8(value: u8) -> Self {
        match value {
            1 => ObserverChatTag::All,
            2 => ObserverChatTag::Team,
            _ => ObserverChatTag::None,
        }
    }

    /// A player's printed message text with this tag ahead of it, or `None` when it carries no
    /// tag. The game draws the sender's name before the text it prints, so the line reads
    /// `Name: (TEAM) text`. The tag carries no color code of its own: a color code holds for the
    /// rest of the line, and would recolor the message after it.
    pub fn apply(self, line: &[u8]) -> Option<CString> {
        let label: &[u8] = match self {
            ObserverChatTag::None => return None,
            ObserverChatTag::All => b"(ALL) ",
            ObserverChatTag::Team => b"(TEAM) ",
        };
        let mut tagged = Vec::with_capacity(label.len() + line.len());
        tagged.extend_from_slice(label);
        tagged.extend_from_slice(line);
        CString::new(tagged).ok()
    }
}

pub struct ChatManager {
    players: Vec<JoinedPlayer>,
    /// Players that are blocked on ShieldBattery.
    blocked_players: HashSet<SbUserId>,
    /// Players that are temporarily muted for this game only.
    muted_players: HashSet<SbUserId>,
    local_user_id: Option<SbUserId>,
    is_chat_restricted: bool,
    /// Text to print in the game's chat area, queued by code running off the game thread (which
    /// can't print directly). Drained by [`Self::take_pending_notices`] on the game thread.
    pending_notices: Vec<CString>,
    /// Stats the app has answered with, which the overlay shows. Queued here by the thread that
    /// receives them and drained by [`Self::take_user_stats`] where the overlay is drawn.
    user_stats: Vec<UserStatsAnswer>,
    /// The reports the local user has made about players this game, by player.
    reports: HashMap<SbUserId, Report>,
}

/// How long a report may go unanswered before it counts as failed: the app files it, and an app
/// that never answers (closed, or cut off from the game) has not filed it.
const REPORT_ANSWER_TIMEOUT: Duration = Duration::from_secs(15);

/// A report the local user made about a player.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
enum Report {
    /// Handed to the app at this time, with no answer yet.
    Sending(Instant),
    Sent,
    Failed,
}

/// Where a report about a player stands, as the alliances screen shows it.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum ReportStatus {
    Sending,
    Sent,
    Failed,
}

/// Another person in the game, as the local user's chat settings see them.
pub struct OtherPlayer {
    pub name: String,
    pub user_id: SbUserId,
    pub player_id: Option<BwPlayerId>,
    pub muted: bool,
    pub blocked: bool,
}

/// The user on each row of the alliances screen, `None` where the row is a computer's.
type RowUsers = Vec<Option<SbUserId>>;

/// What a `/block` or `/unblock` command did to the block list.
#[derive(Debug, PartialEq, Eq)]
enum BlockCommandOutcome {
    /// The block list changed; the app needs to save the change to the server.
    Changed {
        user_id: SbUserId,
        name: String,
    },
    AlreadyInState {
        name: String,
    },
    IsLocalUser,
    PlayerNotFound,
}

/// What a `/muteenemy` command did.
#[derive(Debug, PartialEq, Eq)]
enum MuteEnemiesOutcome {
    Muted,
    NoEnemies,
    /// The local user isn't playing (observer or replay), so nobody is their enemy.
    NotPlaying,
}

impl ChatManager {
    pub fn new() -> Self {
        Self {
            players: Vec::new(),
            blocked_players: HashSet::new(),
            muted_players: HashSet::new(),
            local_user_id: None,
            is_chat_restricted: false,
            pending_notices: Vec::new(),
            user_stats: Vec::new(),
            reports: HashMap::new(),
        }
    }

    fn player_by_name(&self, name: &str) -> Option<&JoinedPlayer> {
        self.players
            .iter()
            .find(|p| p.name.eq_ignore_ascii_case(name))
    }

    /// The player a chat command's argument refers to: one of this game's players by name, or the
    /// Nth row of the alliances screen as `#N`, which no name can be mistaken for since names can't
    /// contain `#`. `list_rows` gives the user on each of that screen's rows, with `None` for a
    /// computer's.
    fn find_player(
        &self,
        arg: &str,
        list_rows: impl Fn(&[OtherPlayer]) -> RowUsers,
    ) -> Option<&JoinedPlayer> {
        let Some(number) = arg.strip_prefix('#') else {
            return self.player_by_name(arg);
        };
        let row = number.parse::<usize>().ok()?.checked_sub(1)?;
        let user_id = list_rows(&self.others()).get(row).copied()??;
        self.players.iter().find(|p| p.sb_user_id == user_id)
    }

    pub fn set_local_player_info(&mut self, id: SbUserId, is_chat_restricted: bool) {
        self.local_user_id = Some(id);
        self.is_chat_restricted = is_chat_restricted;
    }

    pub fn set_players(&mut self, players: &[JoinedPlayer]) {
        self.players.clear();
        self.players.extend_from_slice(players);
        debug!("ChatManager initialized with players: {:?}", self.players);
    }

    /// Replaces the set of players blocked on ShieldBattery. Should be called after
    /// [`Self::set_local_player_info`] so the local user is never blocked.
    pub fn set_blocked_players(&mut self, player_ids: &[SbUserId]) {
        self.blocked_players.clear();
        self.blocked_players.extend(
            player_ids
                .iter()
                .filter(|&&id| self.local_user_id != Some(id)),
        );
        debug!("ChatManager blocked players: {:?}", self.blocked_players);
    }

    pub fn add_blocked_player(&mut self, player_id: SbUserId) {
        if self.local_user_id == Some(player_id) {
            // Don't allow blocking yourself
            return;
        }
        self.blocked_players.insert(player_id);
    }

    pub fn remove_blocked_player(&mut self, player_id: SbUserId) {
        self.blocked_players.remove(&player_id);
    }

    /// Blocks or unblocks the player `arg` refers to (see [`Self::find_player`]) locally, leaving it
    /// to the caller to have the change saved.
    fn set_player_blocked(
        &mut self,
        arg: &str,
        blocked: bool,
        list_rows: impl Fn(&[OtherPlayer]) -> RowUsers,
    ) -> BlockCommandOutcome {
        let Some(player) = self.find_player(arg, list_rows) else {
            return BlockCommandOutcome::PlayerNotFound;
        };
        let user_id = player.sb_user_id;
        let name = player.name.clone();
        if self.local_user_id == Some(user_id) {
            return BlockCommandOutcome::IsLocalUser;
        }
        if self.blocked_players.contains(&user_id) == blocked {
            return BlockCommandOutcome::AlreadyInState { name };
        }

        if blocked {
            self.add_blocked_player(user_id);
        } else {
            self.remove_blocked_player(user_id);
        }
        BlockCommandOutcome::Changed { user_id, name }
    }

    /// Undoes a block or unblock made in game that the app couldn't save, and queues a notice
    /// telling the user it didn't stick.
    pub fn block_request_failed(&mut self, failure: &BlockRequestFailed) {
        if failure.blocked {
            self.remove_blocked_player(failure.user_id);
        } else {
            self.add_blocked_player(failure.user_id);
        }

        let name = self
            .players
            .iter()
            .find(|p| p.sb_user_id == failure.user_id)
            .map(|p| p.name.as_str())
            .unwrap_or("player");
        let action = if failure.blocked { "block" } else { "unblock" };
        let detail = match failure.reason {
            BlockFailureReason::LimitReached => ": you've reached the limit of blocked users",
            BlockFailureReason::Error => "",
        };
        let msg = CString::new(format!("\x06Couldn't {action} \x07{name}\x06{detail}"))
            .unwrap_or_default();
        self.pending_notices.push(msg);
    }

    /// Queues stats the app answered with, for the overlay to show.
    pub fn user_stats_received(&mut self, answer: UserStatsAnswer) {
        self.user_stats.push(answer);
    }

    pub fn take_user_stats(&mut self) -> Vec<UserStatsAnswer> {
        std::mem::take(&mut self.user_stats)
    }

    pub fn take_pending_notices(&mut self) -> Vec<CString> {
        std::mem::take(&mut self.pending_notices)
    }

    /// Everyone in the game but the local user, with what the local user has chosen about hearing
    /// them.
    pub fn others(&self) -> Vec<OtherPlayer> {
        self.players
            .iter()
            .filter(|player| Some(player.sb_user_id) != self.local_user_id)
            .map(|player| OtherPlayer {
                name: player.name.clone(),
                user_id: player.sb_user_id,
                player_id: player.player_id,
                muted: self.muted_players.contains(&player.sb_user_id),
                blocked: self.blocked_players.contains(&player.sb_user_id),
            })
            .collect()
    }

    /// Blocks or unblocks one of this game's players locally and has the app save it, returning
    /// whether anything changed.
    pub fn set_blocked(&mut self, user_id: SbUserId, blocked: bool) -> bool {
        if self.local_user_id == Some(user_id)
            || !self.players.iter().any(|p| p.sb_user_id == user_id)
            || self.blocked_players.contains(&user_id) == blocked
        {
            return false;
        }
        if blocked {
            self.add_blocked_player(user_id);
        } else {
            self.remove_blocked_player(user_id);
        }
        send_game_msg_to_async(GameThreadMessage::SetUserBlocked { user_id, blocked });
        true
    }

    /// Records a report about one of this game's players as handed to the app, returning whether
    /// it should be handed over: a report already on its way or already received isn't filed twice.
    pub fn start_report(&mut self, user_id: SbUserId, now: Instant) -> bool {
        if self.local_user_id == Some(user_id)
            || !self.players.iter().any(|p| p.sb_user_id == user_id)
        {
            return false;
        }
        match self.report_status(user_id, now) {
            Some(ReportStatus::Sending | ReportStatus::Sent) => false,
            None | Some(ReportStatus::Failed) => {
                self.reports.insert(user_id, Report::Sending(now));
                true
            }
        }
    }

    /// Where the local user's report about this player stands, if they made one.
    pub fn report_status(&self, user_id: SbUserId, now: Instant) -> Option<ReportStatus> {
        Some(match *self.reports.get(&user_id)? {
            Report::Sending(at) if now.saturating_duration_since(at) < REPORT_ANSWER_TIMEOUT => {
                ReportStatus::Sending
            }
            Report::Sending(_) | Report::Failed => ReportStatus::Failed,
            Report::Sent => ReportStatus::Sent,
        })
    }

    /// Records the app's answer to a report, and queues a notice saying why one wasn't filed.
    pub fn report_result(&mut self, result: &ReportResult) {
        let report = match result.result {
            ReportOutcome::Reported => Report::Sent,
            _ => Report::Failed,
        };
        self.reports.insert(result.user_id, report);
        let detail = match result.result {
            ReportOutcome::Reported => return,
            ReportOutcome::RateLimited => ": you've filed too many reports recently",
            ReportOutcome::Restricted => ": you're restricted from reporting",
            ReportOutcome::Error => "",
        };
        let name = self
            .players
            .iter()
            .find(|p| p.sb_user_id == result.user_id)
            .map(|p| p.name.as_str())
            .unwrap_or("player");
        let msg =
            CString::new(format!("\x06Couldn't report \x07{name}\x06{detail}")).unwrap_or_default();
        self.pending_notices.push(msg);
    }

    pub fn add_muted_player(&mut self, player_id: SbUserId) {
        self.muted_players.insert(player_id);
    }

    pub fn remove_muted_player(&mut self, player_id: SbUserId) {
        self.muted_players.remove(&player_id);
    }

    pub fn mute_all(&mut self) {
        self.muted_players
            .extend(self.players.iter().filter_map(|p| {
                if Some(p.sb_user_id) == self.local_user_id {
                    None
                } else {
                    Some(p.sb_user_id)
                }
            }));
    }

    /// Mutes the players `is_enemy` says the local player is currently not allied with. Observers
    /// are never enemies. This is a snapshot: later alliance changes don't update it, and the mutes
    /// are undone like any other (`/unmute`, `/unmuteall`).
    fn mute_enemies(&mut self, is_enemy: impl Fn(BwPlayerId) -> bool) -> MuteEnemiesOutcome {
        let local_player_id = self
            .players
            .iter()
            .find(|p| Some(p.sb_user_id) == self.local_user_id)
            .and_then(|p| p.player_id);
        if local_player_id.is_none_or(|id| id.is_observer()) {
            return MuteEnemiesOutcome::NotPlaying;
        }

        let enemies = self
            .players
            .iter()
            .filter(|p| {
                Some(p.sb_user_id) != self.local_user_id
                    && p.player_id
                        .is_some_and(|id| !id.is_observer() && is_enemy(id))
            })
            .map(|p| p.sb_user_id)
            .collect::<Vec<_>>();
        if enemies.is_empty() {
            return MuteEnemiesOutcome::NoEnemies;
        }
        self.muted_players.extend(enemies);
        MuteEnemiesOutcome::Muted
    }

    pub fn unmute_all(&mut self) {
        self.muted_players.clear();
    }

    /// Returns true if the message was handled (e.g. the original function should not be called).
    pub fn handle_message(&mut self, _message: &str, player_id: u32) -> bool {
        self.is_sender_filtered(player_id)
    }

    /// Whether a message from this game player id is one the local player has chosen not to see:
    /// its sender is blocked on ShieldBattery or muted for this game.
    ///
    /// Asked by the print hook, which suppresses the line, and again by anything that records what
    /// the screen showed, so the two can never disagree about which messages the player saw.
    pub fn is_sender_filtered(&self, player_id: u32) -> bool {
        // Chat senders arrive as game player ids: 0-11 for players, 0x80-0x83 for observers.
        // The roster below keys players by their `players[]` index (observers at 12-15), so
        // observer ids are mapped back to indexes before the lookup. Anything else (system
        // messages etc.) has no sender to filter on.
        let player_index = match player_id {
            0..=11 => player_id,
            128..=131 => player_id - 128 + 12,
            _ => return false,
        };

        let player = self
            .players
            .iter()
            .find(|p| p.player_id.is_some_and(|id| id.0 as u32 == player_index));
        player.is_some_and(|player| {
            self.blocked_players.contains(&player.sb_user_id)
                || self.muted_players.contains(&player.sb_user_id)
        })
    }

    /// Handles a chat message the local user is sending, returning whether it was a command (and so
    /// shouldn't be sent). `is_enemy` says whether the local player is currently not allied with a
    /// player, and `list_rows` gives the user on each row of the alliances screen. Both are only
    /// called for commands that need them.
    pub fn handle_send_chat(
        &mut self,
        text: &str,
        is_enemy: impl Fn(BwPlayerId) -> bool,
        list_rows: impl Fn(&[OtherPlayer]) -> RowUsers,
    ) -> bool {
        if !text.starts_with("/") {
            if self.is_chat_restricted {
                let msg = CString::new("\x06You are currently restricted from sending messages.")
                    .unwrap();
                get_bw().print_centered_text(&msg);
                return true;
            }
            return false;
        }

        let mut tokens = text.split(' ');
        let command = tokens.next().unwrap();
        match command {
            "/version" => {
                let msg = CString::new(format!(
                    "\x04ShieldBattery \x07{}, \x04SC:R \x07{}",
                    env!("SHIELDBATTERY_VERSION"),
                    get_exe_build()
                ))
                .unwrap();
                get_bw().print_text(&msg);
            }
            "/muteall" | "/mall" => {
                self.mute_all();
                let msg = CString::new("\x04All players muted").unwrap();
                get_bw().print_text(&msg);
            }
            "/muteenemy" | "/menemy" => match self.mute_enemies(is_enemy) {
                MuteEnemiesOutcome::Muted => {
                    get_bw().print_text(c"\x04Enemy players muted");
                }
                MuteEnemiesOutcome::NoEnemies => {
                    get_bw().print_centered_text(c"\x06You have no enemies to mute");
                }
                MuteEnemiesOutcome::NotPlaying => {
                    get_bw().print_centered_text(c"\x06Only players in the game have enemies");
                }
            },
            "/unmuteall" | "/umall" => {
                self.unmute_all();
                let msg = CString::new("\x04All players unmuted").unwrap();
                get_bw().print_text(&msg);
            }
            "/mute" | "/m" => {
                let mut to_mute = None;
                if let Some(player) = tokens.next() {
                    if let Some(player) = self.find_player(player, &list_rows) {
                        to_mute = Some(player.sb_user_id);
                        // TODO(tec27): Use team color for player name
                        let msg =
                            CString::new(format!("\x04Muted player: \x07{}", player.name)).unwrap();
                        get_bw().print_text(&msg);
                    } else {
                        let msg = CString::new("\x06Player not found").unwrap();
                        get_bw().print_centered_text(&msg);
                    }
                } else {
                    let msg = CString::new("\x03Usage: \x04/mute \x07<name or #number>").unwrap();
                    get_bw().print_centered_text(&msg);
                }

                if let Some(player_id) = to_mute {
                    self.add_muted_player(player_id);
                }
            }
            // Same names and aliases as the app's chat commands
            "/block" | "/ignore" | "/squelch" | "/unblock" | "/unignore" | "/unsquelch" => {
                let blocked = matches!(command, "/block" | "/ignore" | "/squelch");
                let Some(name) = tokens.next() else {
                    let msg =
                        CString::new(format!("\x03Usage: \x04{command} \x07<name or #number>"))
                            .unwrap();
                    get_bw().print_centered_text(&msg);
                    return true;
                };

                match self.set_player_blocked(name, blocked, &list_rows) {
                    BlockCommandOutcome::Changed { user_id, name } => {
                        let action = if blocked { "Blocked" } else { "Unblocked" };
                        let msg = CString::new(format!("\x04{action} player: \x07{name}")).unwrap();
                        get_bw().print_text(&msg);
                        send_game_msg_to_async(GameThreadMessage::SetUserBlocked {
                            user_id,
                            blocked,
                        });
                    }
                    BlockCommandOutcome::AlreadyInState { name } => {
                        let state = if blocked {
                            "already blocked"
                        } else {
                            "not blocked"
                        };
                        let msg = CString::new(format!("\x07{name} \x04is {state}")).unwrap();
                        get_bw().print_centered_text(&msg);
                    }
                    BlockCommandOutcome::IsLocalUser => {
                        let msg = CString::new("\x06You can't block yourself").unwrap();
                        get_bw().print_centered_text(&msg);
                    }
                    BlockCommandOutcome::PlayerNotFound => {
                        let msg = CString::new("\x06Player not found").unwrap();
                        get_bw().print_centered_text(&msg);
                    }
                }
            }
            // Same name and aliases as the app's chat command
            "/stats" | "/astat" | "/profile" | "/p" | "/rank" | "/mmr" => {
                let mut args = tokens.filter(|arg| !arg.is_empty());
                let name = args.next();
                if args.next().is_some() {
                    let msg =
                        CString::new(format!("\x03Usage: \x04{command} \x07[name or #number]"))
                            .unwrap();
                    get_bw().print_centered_text(&msg);
                    return true;
                }
                let name = match name {
                    // The app looks users up by name, which needn't be one of this game's players.
                    Some(arg) if arg.starts_with('#') => {
                        let Some(player) = self.find_player(arg, &list_rows) else {
                            get_bw().print_centered_text(c"\x06Player not found");
                            return true;
                        };
                        Some(player.name.clone())
                    }
                    name => name.map(String::from),
                };
                send_game_msg_to_async(GameThreadMessage::RequestUserStats {
                    name,
                    purpose: UserStatsPurpose::Command,
                });
            }
            "/unmute" | "/um" => {
                let mut to_unmute = None;
                if let Some(player) = tokens.next() {
                    if let Some(player) = self.find_player(player, &list_rows) {
                        to_unmute = Some(player.sb_user_id);
                        // TODO(tec27): Use team color for player name
                        let msg = CString::new(format!("\x04Unmuted player: \x07{}", player.name))
                            .unwrap();
                        get_bw().print_text(&msg);
                    } else {
                        let msg = CString::new("\x06Player not found").unwrap();
                        get_bw().print_centered_text(&msg);
                    }
                } else {
                    let msg = CString::new("\x03Usage: \x04/unmute \x07<name or #number>").unwrap();
                    get_bw().print_centered_text(&msg);
                }

                if let Some(player_id) = to_unmute {
                    self.remove_muted_player(player_id);
                }
            }
            _ => {
                let msg = CString::new(format!("\x06Unknown command: \x04{command}")).unwrap();
                get_bw().print_centered_text(&msg);
            }
        }

        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app_messages::{
        MatchmakingDivision, MatchmakingType, StatsRace, UserStanding, UserStats, UserStatsResult,
    };
    use crate::bw::players::{BwPlayerId, StormPlayerId};

    fn joined(name: &str, index: u8, user: u32) -> JoinedPlayer {
        JoinedPlayer {
            name: name.into(),
            storm_id: StormPlayerId(index),
            player_id: Some(BwPlayerId(index)),
            sb_user_id: SbUserId(user),
        }
    }

    fn manager_with_players() -> ChatManager {
        let mut manager = ChatManager::new();
        manager.set_local_player_info(SbUserId(1), false);
        manager.set_players(&[
            joined("player-a", 0, 1),
            joined("player-b", 3, 2),
            joined("watcher", 12, 3),
            joined("watcher-2", 15, 4),
        ]);
        manager
    }

    /// Stands in for the alliances screen's rows where a test only refers to players by name.
    fn no_rows(_: &[OtherPlayer]) -> RowUsers {
        Vec::new()
    }

    #[test]
    fn observers_tag_player_lines_by_scope() {
        assert_eq!(
            ObserverChatTag::for_line(true, false, ChatTarget::All),
            ObserverChatTag::All,
        );
        assert_eq!(
            ObserverChatTag::for_line(true, false, ChatTarget::Allies),
            ObserverChatTag::Team,
        );
        assert_eq!(
            ObserverChatTag::for_line(true, false, ChatTarget::Observers),
            ObserverChatTag::None,
        );
    }

    #[test]
    fn players_and_observer_senders_are_never_tagged() {
        for target in [ChatTarget::All, ChatTarget::Allies] {
            assert_eq!(
                ObserverChatTag::for_line(false, false, target),
                ObserverChatTag::None,
            );
            assert_eq!(
                ObserverChatTag::for_line(true, true, target),
                ObserverChatTag::None,
            );
        }
    }

    #[test]
    fn tags_go_ahead_of_the_message_text() {
        assert_eq!(
            ObserverChatTag::Team.apply(b"gg wp").unwrap().as_bytes(),
            b"(TEAM) gg wp",
        );
        // The message keeps any color code it starts with.
        assert_eq!(
            ObserverChatTag::All.apply(b"\x04hi").unwrap().as_bytes(),
            b"(ALL) \x04hi",
        );
        assert_eq!(ObserverChatTag::None.apply(b"hi"), None);
        for tag in [
            ObserverChatTag::None,
            ObserverChatTag::All,
            ObserverChatTag::Team,
        ] {
            assert_eq!(ObserverChatTag::from_u8(tag as u8), tag);
        }
    }

    #[test]
    fn messages_from_unmuted_senders_pass_through() {
        let mut manager = manager_with_players();
        assert!(!manager.handle_message("hi", 0));
        assert!(!manager.handle_message("hi", 3));
        assert!(!manager.handle_message("hi", 128));
        assert!(!manager.handle_message("hi", 131));
    }

    #[test]
    fn muted_player_messages_are_swallowed() {
        let mut manager = manager_with_players();
        manager.add_muted_player(SbUserId(2));
        assert!(manager.handle_message("hi", 3));
        assert!(!manager.handle_message("hi", 0));
    }

    #[test]
    fn observer_sender_ids_map_to_their_roster_indexes() {
        let mut manager = manager_with_players();
        manager.add_muted_player(SbUserId(3));
        manager.add_blocked_player(SbUserId(4));
        // Observers at players[] indexes 12 and 15 send as game player ids 0x80 and 0x83.
        assert!(manager.handle_message("hi", 128));
        assert!(manager.handle_message("hi", 131));
        assert!(!manager.handle_message("hi", 129));
    }

    #[test]
    fn non_chat_sender_ids_are_not_handled() {
        let mut manager = manager_with_players();
        manager.add_muted_player(SbUserId(3));
        // Neutral slots, raw observer indexes, and out-of-range ids are not chat senders this
        // manager deals with, even when the id could alias a muted roster entry.
        for id in [12, 15, 16, 125, 127, 132, 255] {
            assert!(!manager.handle_message("hi", id));
        }
    }

    #[test]
    fn mute_enemies_mutes_only_non_allied_players() {
        let mut manager = manager_with_players();
        manager.set_players(&[
            joined("player-a", 0, 1),
            joined("player-b", 3, 2),
            joined("ally", 1, 5),
            joined("watcher", 12, 3),
        ]);
        assert_eq!(
            manager.mute_enemies(|id| id.0 == 3),
            MuteEnemiesOutcome::Muted,
        );
        assert!(manager.handle_message("hi", 3));
        assert!(!manager.handle_message("hi", 1));
        assert!(!manager.handle_message("hi", 0));
        assert!(!manager.handle_message("hi", 128));

        manager.unmute_all();
        assert!(!manager.handle_message("hi", 3));
    }

    #[test]
    fn mute_enemies_never_mutes_the_local_player_or_observers() {
        let mut manager = manager_with_players();
        // Even a predicate claiming everyone is an enemy leaves the local player and observers.
        assert_eq!(manager.mute_enemies(|_| true), MuteEnemiesOutcome::Muted,);
        assert!(manager.handle_message("hi", 3));
        assert!(!manager.handle_message("hi", 0));
        assert!(!manager.handle_message("hi", 128));
        assert!(!manager.handle_message("hi", 131));
    }

    #[test]
    fn mute_enemies_with_only_allies_mutes_nobody() {
        let mut manager = manager_with_players();
        assert_eq!(
            manager.mute_enemies(|_| false),
            MuteEnemiesOutcome::NoEnemies,
        );
        assert!(!manager.handle_message("hi", 3));
    }

    #[test]
    fn mute_enemies_as_an_observer_mutes_nobody() {
        let mut manager = manager_with_players();
        manager.set_local_player_info(SbUserId(3), false);
        assert_eq!(
            manager.mute_enemies(|_| true),
            MuteEnemiesOutcome::NotPlaying,
        );
        assert!(!manager.handle_message("hi", 0));
        assert!(!manager.handle_message("hi", 3));
    }

    #[test]
    fn mute_enemies_without_a_local_roster_entry_mutes_nobody() {
        let mut manager = manager_with_players();
        manager.set_local_player_info(SbUserId(99), false);
        assert_eq!(
            manager.mute_enemies(|_| true),
            MuteEnemiesOutcome::NotPlaying,
        );
        assert!(!manager.handle_message("hi", 3));
    }

    #[test]
    fn block_command_blocks_and_unblocks_by_name() {
        let mut manager = manager_with_players();
        assert_eq!(
            manager.set_player_blocked("PLAYER-B", true, no_rows),
            BlockCommandOutcome::Changed {
                user_id: SbUserId(2),
                name: "player-b".into(),
            },
        );
        assert!(manager.handle_message("hi", 3));

        assert_eq!(
            manager.set_player_blocked("player-b", false, no_rows),
            BlockCommandOutcome::Changed {
                user_id: SbUserId(2),
                name: "player-b".into(),
            },
        );
        assert!(!manager.handle_message("hi", 3));
    }

    #[test]
    fn block_command_rejects_no_op_and_invalid_targets() {
        let mut manager = manager_with_players();
        manager.add_blocked_player(SbUserId(2));
        assert_eq!(
            manager.set_player_blocked("player-b", true, no_rows),
            BlockCommandOutcome::AlreadyInState {
                name: "player-b".into()
            },
        );
        assert_eq!(
            manager.set_player_blocked("watcher", false, no_rows),
            BlockCommandOutcome::AlreadyInState {
                name: "watcher".into()
            },
        );
        assert_eq!(
            manager.set_player_blocked("player-a", true, no_rows),
            BlockCommandOutcome::IsLocalUser,
        );
        assert_eq!(
            manager.set_player_blocked("nobody", true, no_rows),
            BlockCommandOutcome::PlayerNotFound,
        );
        assert!(!manager.handle_message("hi", 0));
    }

    #[test]
    fn a_number_refers_to_a_row_of_the_alliances_screen() {
        let manager = manager_with_players();
        // A computer on the first row, then the player whose name is hard to type.
        let rows = |others: &[OtherPlayer]| {
            assert!(others.iter().all(|other| other.user_id != SbUserId(1)));
            vec![None, Some(SbUserId(2))]
        };
        let find = |arg: &str| manager.find_player(arg, rows).map(|p| p.name.as_str());
        assert_eq!(find("#2"), Some("player-b"));
        assert_eq!(find("PLAYER-B"), Some("player-b"));
        for arg in ["#1", "#0", "#3", "#", "#-1", "#player-b", "2"] {
            assert_eq!(find(arg), None, "{arg}");
        }
    }

    #[test]
    fn block_command_takes_a_number() {
        let mut manager = manager_with_players();
        let rows = |_: &[OtherPlayer]| vec![Some(SbUserId(2))];
        assert_eq!(
            manager.set_player_blocked("#1", true, rows),
            BlockCommandOutcome::Changed {
                user_id: SbUserId(2),
                name: "player-b".into(),
            },
        );
        assert_eq!(
            manager.set_player_blocked("#2", true, rows),
            BlockCommandOutcome::PlayerNotFound,
        );
    }

    #[test]
    fn failed_block_requests_are_undone_with_a_notice() {
        let mut manager = manager_with_players();
        manager.set_player_blocked("player-b", true, no_rows);
        manager.block_request_failed(&BlockRequestFailed {
            user_id: SbUserId(2),
            blocked: true,
            reason: BlockFailureReason::LimitReached,
        });
        assert!(!manager.handle_message("hi", 3));

        manager.add_blocked_player(SbUserId(3));
        manager.set_player_blocked("watcher", false, no_rows);
        manager.block_request_failed(&BlockRequestFailed {
            user_id: SbUserId(3),
            blocked: false,
            reason: BlockFailureReason::Error,
        });
        assert!(manager.handle_message("hi", 128));

        let notices = manager.take_pending_notices();
        assert_eq!(notices.len(), 2);
        assert!(notices[0].to_str().unwrap().contains("block \x07player-b"));
        assert!(notices[1].to_str().unwrap().contains("unblock \x07watcher"));
        assert!(manager.take_pending_notices().is_empty());
    }

    #[test]
    fn user_stats_answers_are_queued_for_the_overlay() {
        let mut manager = manager_with_players();
        let answer = UserStatsAnswer {
            purpose: UserStatsPurpose::Command,
            result: UserStatsResult::NotFound {
                name: "nobody".into(),
            },
        };
        manager.user_stats_received(answer);
        assert_eq!(manager.take_user_stats().len(), 1);
        assert!(manager.take_user_stats().is_empty());
        assert!(manager.take_pending_notices().is_empty());
    }

    #[test]
    fn user_stats_answers_deserialize_from_the_app() {
        let found: UserStatsAnswer = serde_json::from_str(
            r#"{"purpose":"roster","result":{"kind":"found","name":"tec27","mainRace":"p",
                "wins":1,"losses":2,
                "best":{"matchmakingType":"1v1","division":"gold2","rating":1820},
                "current":{"matchmakingType":"2v2"}}}"#,
        )
        .unwrap();
        assert_eq!(
            found,
            UserStatsAnswer {
                purpose: UserStatsPurpose::Roster,
                result: UserStatsResult::Found(UserStats {
                    name: "tec27".into(),
                    main_race: Some(StatsRace::Protoss),
                    wins: 1,
                    losses: 2,
                    best: Some(UserStanding {
                        matchmaking_type: MatchmakingType::OneVOne,
                        division: Some(MatchmakingDivision::Gold2),
                        rating: Some(1820),
                    }),
                    current: Some(UserStanding {
                        matchmaking_type: MatchmakingType::TwoVTwo,
                        division: None,
                        rating: None,
                    }),
                }),
            },
        );
        let not_found: UserStatsAnswer = serde_json::from_str(
            r#"{"purpose":"command","result":{"kind":"notFound","name":"nobody"}}"#,
        )
        .unwrap();
        assert_eq!(
            not_found.result,
            UserStatsResult::NotFound {
                name: "nobody".into()
            },
        );
    }
}
