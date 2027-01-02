use std::fmt::Display;
use std::path::PathBuf;

use atomic_enum::atomic_enum;
use hashbrown::HashMap;
use serde::{Deserialize, Serialize};
use serde_repr::{Deserialize_repr, Serialize_repr};

use crate::bw;
use crate::bw::players::{AllianceState, AssignedRace, PlayerLoseType, VictoryState};
use crate::bw::{BwGameType, LobbyOptions};
use crate::sandbox_position::Position;
use crate::team_colors::{Color, TeamColorConfig, TeamColorUsage, parse_hex_color};

// Structures of messages that are used to communicate with the electron app.

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub local: serde_json::Map<String, serde_json::Value>,
    pub scr: serde_json::Map<String, serde_json::Value>,
    pub settings_file_path: String,
    /// If set, the bounds of the monitor that the user wants to launch on (in fullscreen modes).
    pub monitor_bounds: Option<(i32, i32, u32, u32)>,
    /// The user's resolved custom team-color scheme, or `None` from a client that doesn't send it.
    /// The app maps presets to concrete `#RRGGBB` values before sending, so the DLL only ever sees
    /// resolved colors.
    #[serde(default)]
    pub team_colors: Option<TeamColorsSettings>,
    /// The filename template for this game's auto-saved replay (see [`crate::replay_name`]), or
    /// `None` to use the default.
    #[serde(default)]
    pub replay_name_template: Option<String>,
    /// The language the in-game UI speaks, as an i18next tag (`en`, `ko`, `zh-Hans`). `None` from a
    /// client that doesn't send it, or a language the overlay has no catalog for, leaves the
    /// overlay in English.
    #[serde(default)]
    pub language: Option<String>,
    /// Whether the game's window opens behind the one in front, without taking focus, the keyboard
    /// or the mouse from it.
    #[serde(default)]
    pub open_behind: bool,
    /// The key the player has Return Cargo on, or `None` from a client that doesn't send it.
    #[serde(default)]
    pub return_cargo_key: Option<char>,
}

/// Fully-resolved custom team-color scheme, as sent by the app. Colors are `#RRGGBB` strings; the
/// DLL parses them into the engine's [`TeamColorConfig`] via [`TeamColorsSettings::to_config`].
#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TeamColorsSettings {
    pub usage: TeamColorUsage,
    pub shuffle: bool,
    pub team: TeamSchemeColors,
    /// Optional fixed local-player color in team contexts, resolved by the app. When set it
    /// overrides the preset's `team.self` for any preset; absent / `null` leaves the local player on
    /// the preset self color.
    pub team_self: Option<String>,
    /// Identity color pool for FFA / non-team contexts.
    pub ffa: Vec<String>,
    /// Optional fixed local-player color in FFA contexts.
    pub ffa_self: Option<String>,
    /// The color for units no player owns in FFA contexts. Absent or invalid falls back to
    /// [`DEFAULT_NEUTRAL_COLOR`].
    #[serde(default)]
    pub ffa_neutral: Option<String>,
}

/// The neutral-unit color used where the app sends none (or an unparseable one): `#F0EAD6`, the
/// app's own default for most schemes.
const DEFAULT_NEUTRAL_COLOR: Color = [240.0 / 255.0, 234.0 / 255.0, 214.0 / 255.0, 1.0];

/// The team-scheme half of [`TeamColorsSettings`]: the local player's color plus the ally/enemy
/// pools used when team semantics apply.
#[derive(Deserialize, Debug, Clone)]
pub struct TeamSchemeColors {
    /// The local player's color. `self` is a Rust keyword, so the wire key is remapped.
    #[serde(rename = "self")]
    pub self_color: String,
    pub allies: Vec<String>,
    pub enemies: Vec<String>,
    /// The color for units no player owns in team contexts. Absent or invalid falls back to
    /// [`DEFAULT_NEUTRAL_COLOR`].
    #[serde(default)]
    pub neutral: Option<String>,
}

impl TeamColorsSettings {
    /// Converts the wire settings into the engine's [`TeamColorConfig`], hex-parsing every pool.
    /// Individually invalid entries are logged and dropped; if the local color is unparseable or
    /// any required pool resolves empty, the feature is disabled (`None`) rather than running with
    /// a degenerate pool.
    pub fn to_config(&self) -> Option<TeamColorConfig> {
        let self_color = match parse_hex_color(&self.team.self_color) {
            Some(c) => c,
            None => {
                warn!(
                    "Custom team colors disabled: invalid self color '{}'",
                    self.team.self_color
                );
                return None;
            }
        };
        let allies = parse_color_pool(&self.team.allies, "team allies");
        let enemies = parse_color_pool(&self.team.enemies, "team enemies");
        let ffa = parse_color_pool(&self.ffa, "ffa");
        let team_self_override = self.team_self.as_deref().and_then(|s| {
            let parsed = parse_hex_color(s);
            if parsed.is_none() {
                warn!("Ignoring invalid team self color '{s}'");
            }
            parsed
        });
        let ffa_self = self.ffa_self.as_deref().and_then(|s| {
            let parsed = parse_hex_color(s);
            if parsed.is_none() {
                warn!("Ignoring invalid ffa self color '{s}'");
            }
            parsed
        });
        let team_neutral = parse_neutral_color(self.team.neutral.as_deref(), "team");
        let ffa_neutral = parse_neutral_color(self.ffa_neutral.as_deref(), "ffa");
        if allies.is_empty() || enemies.is_empty() || ffa.is_empty() {
            warn!(
                "Custom team colors disabled: a color pool resolved empty \
                 (allies={}, enemies={}, ffa={})",
                allies.len(),
                enemies.len(),
                ffa.len()
            );
            return None;
        }
        Some(TeamColorConfig {
            usage: self.usage,
            shuffle: self.shuffle,
            self_color,
            team_self_override,
            allies,
            enemies,
            ffa,
            ffa_self,
            team_neutral,
            ffa_neutral,
        })
    }
}

/// Hex-parses a scheme's neutral-unit color, falling back to [`DEFAULT_NEUTRAL_COLOR`] when it is
/// absent or unparseable: a bad neutral costs only that one color, never the whole feature.
fn parse_neutral_color(hex: Option<&str>, label: &str) -> Color {
    let Some(hex) = hex else {
        return DEFAULT_NEUTRAL_COLOR;
    };
    parse_hex_color(hex).unwrap_or_else(|| {
        warn!("Ignoring invalid {label} neutral color '{hex}'");
        DEFAULT_NEUTRAL_COLOR
    })
}

/// Hex-parses a pool of `#RRGGBB` strings, logging and dropping any entry that doesn't parse.
fn parse_color_pool(hexes: &[String], label: &str) -> Vec<Color> {
    let mut out = Vec::with_capacity(hexes.len());
    for hex in hexes {
        match parse_hex_color(hex) {
            Some(color) => out.push(color),
            None => warn!("Dropping invalid {label} color '{hex}'"),
        }
    }
    out
}

#[atomic_enum]
#[derive(Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum StartingFog {
    #[default]
    Transparent,
    ShowResources,
    Legacy,
}

/// The minimap player-color mode, cycled in-game with Shift+Tab. The discriminants match the game's
/// internal `minimap_color_mode` global so the enum can be read/written against it directly, and
/// `serde_repr` (de)serializes it as that number across the wire and in local settings.
#[derive(Copy, Clone, Debug, Eq, PartialEq, Default, Serialize_repr, Deserialize_repr)]
#[repr(u8)]
pub enum MinimapColorMode {
    /// Default SC:R player colors everywhere.
    #[default]
    Standard = 0,
    /// Apply the user's color preset on the minimap only.
    PresetOnMinimapOnly = 1,
    /// Apply the user's color preset on both the minimap and the game view.
    Preset = 2,
}

impl TryFrom<u8> for MinimapColorMode {
    type Error = ();

    /// Maps a raw `minimap_color_mode` global value to the enum, failing if it's unrecognized.
    fn try_from(value: u8) -> Result<MinimapColorMode, Self::Error> {
        match value {
            0 => Ok(MinimapColorMode::Standard),
            1 => Ok(MinimapColorMode::PresetOnMinimapOnly),
            2 => Ok(MinimapColorMode::Preset),
            _ => Err(()),
        }
    }
}

// app/common/game_status.js
pub const GAME_STATUS_ERROR: u32 = 666;
#[derive(Serialize)]
pub struct SetupProgress {
    pub status: SetupProgressInfo,
}

#[derive(Serialize)]
pub struct SetupProgressInfo {
    pub state: u32,
    pub extra: Option<String>,
}

#[derive(Copy, Clone, Debug, Eq, PartialEq, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct SbUserId(pub u32);

impl From<u32> for SbUserId {
    fn from(value: u32) -> Self {
        SbUserId(value)
    }
}

impl From<&u32> for SbUserId {
    fn from(value: &u32) -> Self {
        SbUserId(*value)
    }
}

impl From<SbUserId> for u32 {
    fn from(value: SbUserId) -> Self {
        value.0
    }
}

impl From<&SbUserId> for u32 {
    fn from(value: &SbUserId) -> Self {
        value.0
    }
}

impl Display for SbUserId {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.0)
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
pub struct SbUser {
    pub id: SbUserId,
    pub name: String,
    /// A fully-qualified URL to the user's uploaded profile avatar, or `None` if they haven't
    /// uploaded one. This is a resolved URL, not the underlying storage path.
    #[serde(rename = "avatarUrl", default)]
    pub avatar_url: Option<String>,
}

#[derive(Serialize)]
pub struct WindowMove {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

/// Sent when a game exits to persist the minimap color/terrain toggles (Shift+Tab / Tab) that the
/// user may have changed during play. Fields are omitted when the corresponding game global could
/// not be located, so the previously-saved value is left untouched.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MinimapSettings {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color_mode: Option<MinimapColorMode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub terrain_hidden: Option<bool>,
}

/// Settings the player changed on the in-game options screen, keyed and encoded as the app's two
/// settings objects keep them, for the app to save. The app checks every key and value itself.
#[derive(Serialize, Debug, Default)]
pub struct SettingsChanged {
    pub local: serde_json::Map<String, serde_json::Value>,
    pub scr: serde_json::Map<String, serde_json::Value>,
    /// The display the player chose, when they chose one: `Some(None)` for the system's primary
    /// display, otherwise its desktop rectangle as `(x, y, width, height)`, in the same terms as
    /// the bounds the app sent at launch. The app names displays by ids of its own, which it looks
    /// up by that rectangle.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub monitor: Option<Option<(i32, i32, u32, u32)>>,
}

#[derive(Copy, Clone, Debug, Eq, PartialEq, Deserialize)]
pub enum UmsLobbyRace {
    #[serde(rename = "z")]
    Zerg,
    #[serde(rename = "t")]
    Terran,
    #[serde(rename = "p")]
    Protoss,
    #[serde(rename = "r")]
    Random,
    #[serde(rename = "any")]
    Any,
}

#[derive(Serialize, Debug, Copy, Clone, Eq, PartialEq)]
pub struct GamePlayerResult {
    pub result: VictoryState,
    pub race: AssignedRace,
    pub apm: u32,
}

#[derive(Debug, Copy, Clone, Serialize)]
pub struct NetworkStallInfo {
    pub count: u32,
    pub min: u32,
    pub max: u32,
    pub median: u32,
}

/// Which turn transport a game session runs on, reported to the app via `/game/networkStatus`.
#[derive(Copy, Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum NetworkTransport {
    /// The rally-point2 QUIC turn transport (netcode v2).
    NetcodeV2,
    /// No relay: a local-only game (a solo game versus AI, or a replay).
    Native,
}

/// Payload of `/game/networkStatus` (game DLL -> app): sent once during game init when the
/// transport choice settles, so external tooling can assert on it instead of grepping logs.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkStatus {
    pub transport: NetworkTransport,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone)]
pub struct GameResults {
    pub time_ms: u64,
    pub results: HashMap<SbUserId, GamePlayerResult>,
    pub network_stalls: NetworkStallInfo,
    /// Raw per-player evidence rows sent to the server, one per non-observer human and per computer.
    pub raw_players: Vec<RawPlayerResult>,
    /// Raw network status for all 8 storm ids sent to the server.
    pub raw_net_players: Vec<RawNetPlayer>,
    /// The type of loss the local player received (if any).
    pub local_player_lose_type: Option<PlayerLoseType>,
    /// Path to the temporary replay file saved for upload.
    /// This file should be cleaned up after upload completes.
    pub replay_path: Option<PathBuf>,
}

/// Version of GameResults that gets sent to the Electron app via websocket.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameResultsMessage<'a> {
    #[serde(rename = "time")]
    pub time: u64,
    pub results: &'a HashMap<SbUserId, GamePlayerResult>,
    pub network_stalls: &'a NetworkStallInfo,
    /// Path to the temporary replay file saved for upload.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub temp_replay_path: Option<&'a str>,
}

/// A single player's raw end-of-game evidence, as read directly from the game.
#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RawPlayerResult {
    /// SbUserId of the human occupying this slot, or `None` for a computer.
    pub user_id: Option<SbUserId>,
    pub bw_player_id: u8,
    /// Storm id of the human occupying this slot, or `None` for a computer.
    pub storm_id: Option<u8>,
    pub race: AssignedRace,
    pub victory_state: VictoryState,
    pub alliances: [AllianceState; 8],
}

/// A single storm player's raw network status at the end of the game.
#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RawNetPlayer {
    pub storm_id: u8,
    pub was_dropped: bool,
    pub has_quit: bool,
}

/// Raw end-of-game evidence report sent to the server over the relay's reliable control stream.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RawGameResultsReport<'a> {
    pub version: u8,
    pub user_id: SbUserId,
    pub result_code: &'a str,
    pub time: u64,
    pub players: &'a [RawPlayerResult],
    pub net_players: &'a [RawNetPlayer],
    pub local_player_lose_type: Option<PlayerLoseType>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end_cause: Option<GameEndCause>,
}

/// Tells the app the game is ending because it lost its graphics device, and what the player may
/// be able to do about it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphicsDeviceLost {
    /// Whether the system had almost no memory left to give out, a likely reason for the loss.
    pub low_memory: bool,
    /// The names of the GPUs that render the game and that the monitor showing it is plugged into.
    pub gpus: Vec<String>,
}

/// What made this client leave a game, when it wasn't the player or the game's own end.
#[derive(Debug, Copy, Clone, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum GameEndCause {
    GraphicsDeviceLost,
}

#[derive(Serialize)]
pub struct ReplaySaved {
    pub path: String,
}

/// Tells the app the server refused the replay upload for good, so it sends a diagnostic report
/// (with the replay file, left in place for it) instead of retrying the upload once the game exits.
#[derive(Serialize)]
pub struct ReplayRejected {
    /// The error code the server refused the upload with.
    pub code: String,
}

/// Asks the app to save a block (or unblock) the local user made with an in-game chat command.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetUserBlocked {
    pub user_id: SbUserId,
    pub blocked: bool,
}

/// Asks the app to file a report the local user made in game about another player.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportPlayer {
    pub user_id: SbUserId,
    pub reason: ReportReason,
    /// How far into the game the report was made, in seconds of game time.
    pub game_seconds: u32,
}

/// Why a player is being reported, as the app names the reasons a report can be filed for in game.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ReportReason {
    Cheating,
    Abandoning,
    Griefing,
    AbusiveChat,
}

/// Sent by the app once it has filed (or failed to file) a [`ReportPlayer`] request.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportResult {
    pub user_id: SbUserId,
    pub result: ReportOutcome,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ReportOutcome {
    /// The report was filed, or one was already on file for this player and game.
    Reported,
    /// The user has filed too many reports recently.
    RateLimited,
    /// The user is restricted from reporting.
    Restricted,
    #[serde(other)]
    Error,
}

/// Sent by the app when it couldn't save a [`SetUserBlocked`] request.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlockRequestFailed {
    pub user_id: SbUserId,
    /// The `blocked` value of the request that failed.
    pub blocked: bool,
    pub reason: BlockFailureReason,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BlockFailureReason {
    /// The user already has as many blocks as the server allows.
    LimitReached,
    #[serde(other)]
    Error,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Hash, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GameType {
    Melee,
    Ffa,
    OneVOne,
    Ums,
    TeamMelee,
    TeamFfa,
    TopVBottom,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameSetupInfo {
    pub name: String,
    pub map: MapInfo,
    pub map_path: String,
    pub game_type: GameType,
    pub game_sub_type: Option<u8>,
    pub slots: Vec<PlayerInfo>,
    /// The player whose game creates the network session. Always a playing human in a netcode v2
    /// game that has one, even when the lobby's host is observing.
    pub host: PlayerInfo,
    /// The user named as the game's creator (in the replay header) when that isn't `host`, e.g.
    /// a lobby host who is observing.
    #[serde(default)]
    pub creator_user_id: Option<SbUserId>,
    pub users: Vec<SbUser>,
    /// For matchmaking, each player's standing in the match's mode going into the game.
    #[serde(default)]
    pub ranks: Vec<GamePlayerRank>,
    pub disable_alliance_changes: Option<bool>,
    pub use_legacy_limits: Option<bool>,
    /// Plays without the logic fixes that make replays play back differently in StarCraft:
    /// Remastered without ShieldBattery ([`LogicFix::starcraft_compatible_mask`]).
    ///
    /// [`LogicFix::starcraft_compatible_mask`]: crate::replay::LogicFix::starcraft_compatible_mask
    pub starcraft_compatible_replays: Option<bool>,
    pub turn_rate: Option<u32>,
    pub user_latency: Option<u32>,
    pub seed: u32,
    pub game_id: String,
    pub result_code: Option<String>,
    pub is_chat_restricted: Option<bool>,
    /// A game the local user plays alone to try a map out, which the server has no record of.
    pub is_sandbox: Option<bool>,
    /// How a sandbox game starts. Only read when `is_sandbox` is set.
    #[serde(default)]
    pub sandbox_options: SandboxOptions,
}

/// How a sandbox game starts: where its players start, and what the local player starts with.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxOptions {
    /// The start locations picked for some of the setup's players, in a game that isn't played
    /// under the map's own settings. A player with none starts where the game's own shuffle puts
    /// them.
    #[serde(default)]
    pub start_locations: Vec<SandboxStartLocation>,
    /// The minerals and gas the local player starts with. `None` leaves the game's usual amounts.
    pub resources: Option<u32>,
    /// The names of the cheats that are on from the first frame. A name this build doesn't know is
    /// left as it is here, so that it can be skipped with a warning instead of failing the setup.
    #[serde(default)]
    pub cheats: Vec<String>,
    /// The computers whose AI is turned off, as indexes into [`GameSetupInfo::slots`], in a game
    /// that isn't played under the map's own settings. Their units do only what they are told and
    /// otherwise behave like an idle player's.
    #[serde(default)]
    pub computers_without_ai: Vec<u32>,
    /// What the game goes on from, when it takes the place of one that asked to be started again
    /// (see [`SandboxRestart`]).
    pub carried_over: Option<CarriedOver>,
}

/// Payload of `/game/sandboxRestart`: a sandbox game asks to be started again on its map file, which
/// changed in ways a running game can't take on, played as it is being played now.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxRestart {
    pub slots: Vec<PlayedSlot>,
    /// The names of the cheats that are on (see [`SandboxOptions::cheats`]).
    pub cheats: Vec<&'static str>,
    /// Whether the game's window is in front, as the new game's is then to be.
    pub in_front: bool,
    /// What the app hands to the new game as it is (see [`SandboxOptions::carried_over`]).
    pub carried_over: CarriedOver,
}

/// How a player in one of the setup's slots is played, whatever of it was left to chance.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayedSlot {
    /// The index into [`GameSetupInfo::slots`].
    pub slot: u32,
    pub race: AssignedRace,
    /// The player slot (0-7) the map placed the start location they started at for.
    pub start_location: Option<u32>,
}

/// What one sandbox game hands to the one started in its place.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CarriedOver {
    /// The speed the game runs at, in quarters of the normal one.
    pub speed: u32,
    pub paused: bool,
    /// The map pixel at the top left of the view.
    pub view: [u32; 2],
    /// The players' colors, as the index into [`GameSetupInfo::slots`] and StarCraft's number for
    /// the color. Empty under the map's own settings, which pick them.
    pub colors: Vec<(u32, u8)>,
    /// Whether the controls show what each mineral field and gas building gives.
    pub mining: bool,
    /// Whether what the map's bases can give at best is to be measured where it isn't known.
    #[serde(default)]
    pub measure_mining: bool,
    /// The mineral fields of the map file that were mined out.
    #[serde(default)]
    pub mined_out: Vec<PlacedAt>,
    /// What is on the map and what the players have, for the new game to go on from. Left out where
    /// it is to start from how the map does.
    pub position: Option<Box<Position>>,
}

/// Tells a sandbox game that the map file it runs on was saved, or was before the game had started.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxMapSaved {
    /// The path of the copy made of the file as it is now. A version of the file always has the same
    /// one, so for the version the game was started on it is [`GameSetupInfo::map_path`].
    pub map_path: String,
}

/// Payload of `/game/sandboxMining`: what a sandbox game wants to know of how its map mines, in place
/// of what it wanted before.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxMiningRequest {
    /// What the updates about this have as their [`SandboxMiningUpdate::request`].
    pub id: u32,
    /// The path of the copy of the map file the game has on: [`GameSetupInfo::map_path`], or one it
    /// was told of since ([`SandboxMapSaved`]).
    pub map_path: String,
    pub want: WantedMining,
    /// The base to measure before the others, by its [`MiningBase::town_hall`].
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first: Option<MapPoint>,
    /// The race the rates are shown for. It is measured before the others, and is the only one a
    /// base that was changed in the game is measured for.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub race: Option<AssignedRace>,
    pub standing: StandingOnMap,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum WantedMining {
    /// The rates that were measured before, and again those of bases that had some before they
    /// changed.
    Saved,
    /// Every rate, measuring those that are missing.
    Measured,
    /// No more than was measured so far.
    Nothing,
}

/// A place on the map, in pixels from its left and top edge.
pub type MapPoint = [i32; 2];

/// A unit on the map: its type, and the map pixel its center is at.
pub type PlacedAt = (u16, u16, u16);

/// What the game has on its map besides units that move, each list sorted. A geyser with a gas
/// building on it is a geyser.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StandingOnMap {
    /// The mineral fields and geysers of the map file that aren't there.
    pub gone: Vec<PlacedAt>,
    /// The mineral fields, geysers and buildings that are and that the file doesn't have, besides
    /// town halls.
    pub added: Vec<PlacedAt>,
    pub town_halls: Vec<PlacedAt>,
}

/// Payload of `/game/sandboxGasSpots`: a sandbox game asks where a building has one of its map's
/// geysers give more, in place of any it asked about before.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxGasSpotsRequest {
    /// What the answer has as its [`SandboxGasSpotsUpdate::request`].
    pub id: u32,
    /// See [`SandboxMiningRequest::map_path`].
    pub map_path: String,
    /// The center of the geyser.
    pub geyser: MapPoint,
    /// The race of the workers and the building.
    pub race: AssignedRace,
    pub standing: StandingOnMap,
}

/// Tells a sandbox game where a building has a geyser give more.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxGasSpotsUpdate {
    /// The [`SandboxGasSpotsRequest::id`] this answers.
    pub request: u32,
    /// The building's unit type.
    pub building: u16,
    /// Every place for it that makes a difference, the best one first. Neither creep nor units were
    /// taken into account.
    pub spots: Vec<GasSpot>,
}

#[derive(Copy, Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GasSpot {
    /// Where the building's center goes.
    pub position: MapPoint,
    /// What the geyser gives with it there and three workers, in gas a minute at Fastest.
    pub per_minute: f32,
}

/// Tells a sandbox game how its map mines.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxMiningUpdate {
    /// The [`SandboxMiningRequest::id`] this is about.
    pub request: u32,
    pub state: MiningMeasureState,
    /// How many bases are measured, or are only being measured again.
    pub finished_bases: u32,
    pub total_bases: u32,
    /// The [`MiningBase::town_hall`]s of the bases being measured: the next one of those that never
    /// were, and, in any state but [`MiningMeasureState::Failed`], all that changed since they were.
    pub measuring: Vec<MapPoint>,
    /// The bases with something the game wasn't told before.
    pub bases: Vec<MiningBase>,
    /// Whether `bases` are all there are, in place of those the game was told of before.
    pub are_all_bases: bool,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MiningMeasureState {
    /// Some bases never were measured, and nothing is measuring them.
    Incomplete,
    /// The bases that aren't measured yet are being measured.
    Measuring,
    /// There is nothing left to measure.
    Complete,
    /// What isn't measured yet can't be.
    Failed,
}

/// A base of the map, and how it mines for each race that was measured.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MiningBase {
    /// The center of where its town hall goes.
    pub town_hall: MapPoint,
    /// The centers of its mineral fields.
    pub minerals: Vec<MapPoint>,
    #[serde(default)]
    pub races: HashMap<AssignedRace, RaceMining>,
    /// Whether it was made or changed in the game, so that the map file has no such base.
    #[serde(default)]
    pub is_changed: bool,
}

/// How a base mines for one race.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RaceMining {
    pub patches: Vec<PatchMining>,
    pub geysers: Vec<GeyserMining>,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchMining {
    pub position: MapPoint,
    /// `None` if a worker can't mine the field from the base's town hall.
    pub rate: Option<PatchRate>,
}

/// What one worker alone on a mineral field brings in, in minerals a minute.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchRate {
    /// Sent to the field straight from below the town hall.
    pub straight: f32,
    /// Sent there from the best spot.
    pub best: f32,
    /// Every spot that gives the best rate. Empty if no spot makes a difference.
    pub spots: Vec<MapPoint>,
    /// What pressing Return Cargo does, if it gains enough over `best`. Never known of a base that
    /// was changed in the game.
    #[serde(default)]
    pub timed_return: Option<TimedReturn>,
}

/// What one worker alone on a mineral field brings in with Return Cargo pressed on every trip, and
/// when to press it.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimedReturn {
    /// In minerals a minute, with each press a little early or late, as a person's are.
    pub per_minute: f32,
    /// When the command best acts, in frames after the worker has its cargo.
    pub acts: u32,
    /// The first and the last such moment that keeps at least half of what is gained.
    pub window: (u32, u32),
    /// Where the worker is on each frame from when it has its cargo until it hands it in.
    pub walk: Vec<MapPoint>,
    /// The same of a worker that is left alone.
    pub walk_alone: Vec<MapPoint>,
}

/// What a geyser gives, in gas a minute.
#[derive(Copy, Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GeyserMining {
    pub position: MapPoint,
    pub three_workers: f32,
    pub four_workers: f32,
}

/// The start location picked for one player of a sandbox game.
#[derive(Copy, Clone, Debug, Eq, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxStartLocation {
    /// The player's index into [`GameSetupInfo::slots`].
    pub slot: u32,
    /// The player slot (0-7) the map placed the start location for.
    pub location: u32,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GamePlayerRank {
    pub user_id: SbUserId,
    pub division: MatchmakingDivision,
    /// `None` while the player is still in placement matches.
    pub rating: Option<f32>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum MatchmakingDivision {
    Unrated,
    Bronze1,
    Bronze2,
    Bronze3,
    Silver1,
    Silver2,
    Silver3,
    Gold1,
    Gold2,
    Gold3,
    Platinum1,
    Platinum2,
    Platinum3,
    Diamond1,
    Diamond2,
    Diamond3,
    Champion,
    /// A division added on the server after this build, which still has to deserialize so the
    /// game can load.
    #[serde(other)]
    Unknown,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerConfig {
    pub server_url: String,
}

/// What this client's requests to the server about its own game are made with: where the server
/// is, which game, and the user id and result code that show a request comes from that game's
/// player.
pub struct GameServerAuth {
    pub server_url: String,
    pub game_id: String,
    pub user_id: SbUserId,
    pub result_code: String,
}

impl GameServerAuth {
    /// `None` for a game the server assigned no result code to, which has nothing to make such
    /// requests with.
    pub fn new(
        info: &GameSetupInfo,
        local_user: &SbUser,
        server_config: &ServerConfig,
    ) -> Option<Self> {
        Some(Self {
            server_url: server_config.server_url.clone(),
            game_id: info.game_id.clone(),
            user_id: local_user.id,
            result_code: info.result_code.clone()?,
        })
    }

    /// The URL of one of this game's endpoints on the server, e.g. `replay`.
    pub fn endpoint_url(&self, endpoint: &str) -> String {
        format!(
            "{}/api/1/games/{}/{}",
            self.server_url, self.game_id, endpoint
        )
    }
}

impl GameSetupInfo {
    pub fn is_sandbox(&self) -> bool {
        self.is_sandbox.unwrap_or(false)
    }

    pub fn is_replay(&self) -> bool {
        match self.map {
            MapInfo::Replay(_) => true,
            MapInfo::Game(_) => false,
        }
    }

    /// Whether the game runs a map's EUD triggers: a Use Map Settings game on a map that has
    /// them. Every other game type runs its own triggers in place of the map's.
    pub fn runs_eud_triggers(&self) -> bool {
        matches!(self.game_type, GameType::Ums)
            && matches!(&self.map, MapInfo::Game(map) if map.map_data.is_eud)
    }

    pub fn bw_game_type(&self) -> Option<BwGameType> {
        match self.game_type {
            GameType::Melee => Some(BwGameType::melee()),
            GameType::Ffa => Some(BwGameType::ffa()),
            GameType::OneVOne => Some(BwGameType::one_v_one()),
            GameType::Ums => Some(BwGameType::ums()),
            GameType::TeamMelee => Some(BwGameType::team_melee(self.game_sub_type?)),
            GameType::TeamFfa => Some(BwGameType::team_ffa(self.game_sub_type?)),
            GameType::TopVBottom => Some(BwGameType::top_v_bottom(self.game_sub_type?)),
        }
    }
}

impl From<&GameSetupInfo> for LobbyOptions {
    fn from(value: &GameSetupInfo) -> Self {
        LobbyOptions {
            game_type: value.bw_game_type().unwrap_or(BwGameType {
                primary: 0x2,
                subtype: 0x1,
            }),
            turn_rate: value.turn_rate.unwrap_or(0),
            use_legacy_limits: value.use_legacy_limits.unwrap_or(false),
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(untagged)]
#[allow(dead_code)]
pub enum MapInfo {
    Replay(ReplayMapInfo),
    // Boxed since `GameMapInfo` is much larger than `ReplayMapInfo`; `Box<T>` deserializes
    // transparently, so this doesn't change the wire format.
    Game(Box<GameMapInfo>),
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)]
pub struct ReplayMapInfo {
    pub is_replay: bool,
    pub path: String,
    /// The frame to seek the replay to as soon as it starts, if not its beginning.
    pub start_frame: Option<u32>,
    /// Whether the replay starts with spoiler-free on, whatever the viewer last left it at.
    #[serde(default)]
    pub spoiler_free: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)]
pub struct GameMapInfo {
    pub id: String,
    pub hash: String,
    pub name: String,
    pub description: String,
    pub map_data: MapData,
    pub map_url: Option<String>,
    pub image256_url: Option<String>,
    pub image512_url: Option<String>,
    pub image1024_url: Option<String>,
    pub image2048_url: Option<String>,
    /// A 1024px JPEG of the map. The other images may be in a format the game can't decode.
    pub jpeg_image_url: Option<String>,
    pub image_version: u32,
    /// Whether the map's images have its start locations drawn in. Absent is treated as drawn in,
    /// so markers are never drawn over an image that may already show them.
    #[serde(default)]
    pub image_spawns_baked: Option<bool>,
}

impl GameMapInfo {
    /// The URL of the map's image to show while the game loads, in a format the game can decode.
    pub fn loading_screen_image_url(&self) -> Option<&str> {
        self.jpeg_image_url
            .as_deref()
            .or(self.image1024_url.as_deref())
    }

    /// Whether the map's images are known to lack start locations, so they need to be drawn on top.
    pub fn needs_spawn_markers(&self) -> bool {
        self.image_spawns_baked == Some(false)
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)]
pub struct MapData {
    pub height: u16,
    pub width: u16,
    pub ums_slots: u8,
    pub slots: u8,
    pub tileset: u16,
    pub ums_forces: Vec<MapForce>,
    pub is_eud: bool,
    /// Where the map's start locations are, in map pixels.
    #[serde(default)]
    pub start_locations: Vec<MapStartLocation>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MapStartLocation {
    pub x: u16,
    pub y: u16,
    /// The player slot (0-7) the start location was placed for.
    pub slot: u8,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MapForce {
    pub players: Vec<MapForcePlayer>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MapForcePlayer {
    pub id: u8,
    pub race: UmsLobbyRace,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Hash)]
#[serde(transparent)]
pub struct LobbyPlayerId(String);

#[derive(Copy, Clone, Debug, Eq, PartialEq, Hash, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SbSlotType {
    Human,
    Observer,
    Computer,
    ControlledOpen,
    ControlledClosed,
    UmsComputer,
    Open,
    Closed,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerInfo {
    // The lobby player id from the server's slot list. Part of the wire format but not consulted by
    // the game DLL (it maps players by user id / slot index instead).
    #[allow(dead_code)]
    pub id: LobbyPlayerId,
    pub race: Option<String>,
    pub user_id: Option<SbUserId>,
    /// BW player slot index. Only set in UMS; for other game types the index is equal to
    /// GameSetupInfo.slots index.
    /// And either way this value becomes useless after BW randomizes the slots during
    /// game initialization.
    pub player_id: Option<u8>,
    pub team_id: u8,
    /// This is the slot type used by ShieldBattery code.
    #[serde(rename = "type")]
    pub player_type: SbSlotType,
    /// This is the slot type ID used in BW structures.
    #[serde(rename = "typeId")]
    pub player_type_id: u8,
}

impl PlayerInfo {
    /// Returns true for non-observing human players
    pub fn is_human(&self) -> bool {
        self.player_type == SbSlotType::Human
    }

    pub fn is_observer(&self) -> bool {
        self.player_type == SbSlotType::Observer
    }

    /// Returns true for AI (computer-controlled) players — both regular and UMS computers.
    pub fn is_computer(&self) -> bool {
        matches!(
            self.player_type,
            SbSlotType::Computer | SbSlotType::UmsComputer
        )
    }

    pub fn bw_player_type(&self) -> u8 {
        match self.player_type {
            SbSlotType::Human => bw::PLAYER_TYPE_HUMAN,
            SbSlotType::Observer => bw::PLAYER_TYPE_OBSERVER,
            SbSlotType::Computer => bw::PLAYER_TYPE_LOBBY_COMPUTER,
            SbSlotType::ControlledOpen
            | SbSlotType::ControlledClosed
            | SbSlotType::Open
            | SbSlotType::Closed => bw::PLAYER_TYPE_OPEN,
            _ => bw::PLAYER_TYPE_NONE,
        }
    }

    pub fn bw_race(&self) -> u8 {
        match self.race.as_deref() {
            Some("z") => bw::RACE_ZERG,
            Some("t") => bw::RACE_TERRAN,
            Some("p") => bw::RACE_PROTOSS,
            _ => bw::RACE_RANDOM,
        }
    }
}

/// A string whose contents must never appear in logs or error output. Wraps a value (e.g. a
/// base64-encoded private key) so an accidental `{:?}` — via `debug!`, an error `context`, or a
/// panic message — prints a redaction marker instead of the secret.
///
/// This is defense-in-depth for the netcode v2 credential handoff: the client's per-session Ed25519
/// private key is handed to the DLL at launch and must stay inside trusted local process memory.
/// `Deserialize` is derived so it drops straight in as a JSON string field.
///
/// NOTE(security): this redacts the *log/format* leak vector only. The plaintext still lives in the
/// `String` until dropped; true zeroization-on-drop is a follow-up (would need the `zeroize` crate).
#[derive(Clone, Deserialize)]
#[serde(transparent)]
pub struct Secret(String);

impl Secret {
    /// Borrows the secret. Callers must not log or format the returned value.
    pub fn expose(&self) -> &str {
        &self.0
    }

    /// Test-only constructor (the real path is `Deserialize` from the app's JSON).
    #[cfg(test)]
    pub fn from_base64_for_test(value: &str) -> Self {
        Secret(value.to_owned())
    }
}

impl std::fmt::Debug for Secret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Secret(<redacted>)")
    }
}

/// One relay's reachable endpoint plus the TLS material to trust it. Direct dual-stack IPs (D3)
/// rule out a public CA, so the relay's leaf cert is pinned: the coordinator hands it to the app in
/// the session descriptor, the app forwards it here, and it seeds the client's trust roots
/// (architecture.md, "Client → relay trust").
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetcodeV2Relay {
    /// The coordinator's numeric id for this relay. Named in a re-home request when this client
    /// believes the relay is dead. Defaults to 0 if an older server omits it; 0 never names a live
    /// relay, so a re-home ask against it harmlessly answers `unavailable`.
    #[serde(default)]
    pub relay_id: u64,
    /// Every address the relay can be dialed at, as `ip:port` (IPv6 bracketed), in the relay's
    /// preference order: both families on its preferred port, then on any extra port (e.g. UDP/443
    /// for networks that filter the primary one).
    pub addrs: Vec<String>,
    /// TLS server name checked against the certificate the relay presents.
    pub server_name: String,
    /// base64 (standard, padded) of the relay's leaf certificate in DER form, pinned into the
    /// client's `RootCertStore`.
    pub cert: String,
}

/// One entry of the session's slot roster: which ShieldBattery user occupies a rally-point2 slot.
/// The coordinator's session response is the authoritative source (its `tokens[]` carry one slot
/// per player); the server resolves each slot back to the user it requested it for and the app
/// forwards the full pairing here, so the turn state can map every peer's rp2 slot — not just our own —
/// to the BW network id that player is assigned during join.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetcodeV2RosterEntry {
    /// The player's rally-point2 slot within the session.
    pub slot: u8,
    /// The ShieldBattery user occupying that slot.
    pub user_id: SbUserId,
    /// The coordinator-assigned home relay for this slot at session create, surfaced in the
    /// `/netstat` per-player home column. `None` from an older server that omits it; peers' later
    /// re-homes are not client-observable, so this stays the create-time assignment.
    #[serde(default)]
    pub home_relay_id: Option<u64>,
    /// The home relay's region label at session create (e.g. `local-a`), or `None` when the setup
    /// carried none. Rendered beside the relay id in the `/netstat` home column. The server sends
    /// this only for the local player's own slot — a region places a player geographically and the
    /// handoff arrives before the game starts, so peers' entries carry only the opaque relay id.
    #[serde(default)]
    pub home_region: Option<String>,
}

/// The netcode v2 launch handoff (app → game DLL): everything one client needs to authorize a
/// single game session against its home relay. The app generates the per-session Ed25519 keypair,
/// requests a coordinator-signed token embedding the public half, and forwards both here with the
/// relay endpoints.
///
/// The token already carries session / slot / tenant / expiry, so those are not duplicated here;
/// the DLL decodes the token (`SignedToken::decode`) rather than trusting separately-sent copies.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetcodeV2Setup {
    /// base64 (standard, padded) of the coordinator-signed `SignedToken` (`SignedToken::encode()`).
    pub token: String,
    /// base64 (standard, padded) of the PKCS#8 v2 Ed25519 private key the app generated for this
    /// session. Redacted from all logging via [`Secret`].
    pub client_private_key: Secret,
    /// The home relay this client dials.
    pub home_relay: NetcodeV2Relay,
    /// The session's full slot roster (every player, including ourselves). Our own slot still comes
    /// from the signed token — this list exists to map the *other* players' slots.
    pub roster: Vec<NetcodeV2RosterEntry>,
    /// The turn pipe depth to start the session at, seeded from the session's buffer-bounds
    /// minimum. The relay's decision-maker starts there too and only sends a resize directive once
    /// its computed depth moves off that starting point, so a client that seeded some other
    /// default would disagree with the relay until the first such directive arrived.
    pub initial_buffer_turns: u32,
    /// Whether the session rolls back instead of running lockstep. The server sets it for every
    /// client in the session alike, and each must run in that mode: a rollback client strips
    /// native sync commands and reports state hashes instead, which a lockstep session's relays
    /// would treat as a desync. Absent (false) from a server that predates it.
    #[serde(default)]
    pub rollback: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn game_endpoint_urls_sit_under_the_game_on_the_server() {
        let auth = GameServerAuth {
            server_url: "https://example.org".into(),
            game_id: "game-1".into(),
            user_id: SbUserId(7),
            result_code: "code".into(),
        };
        assert_eq!(
            auth.endpoint_url("replay"),
            "https://example.org/api/1/games/game-1/replay"
        );
    }

    #[test]
    fn replay_map_info_starts_spoiler_free_only_when_asked() {
        let asked: MapInfo = serde_json::from_value(serde_json::json!({
            "isReplay": true, "path": "a.rep", "startFrame": 24, "spoilerFree": true,
        }))
        .expect("valid replay map info");
        let MapInfo::Replay(asked) = asked else {
            panic!("expected a replay");
        };
        assert!(asked.spoiler_free);
        assert_eq!(asked.start_frame, Some(24));

        for json in [
            serde_json::json!({ "isReplay": true, "path": "a.rep" }),
            serde_json::json!({ "isReplay": true, "path": "a.rep", "spoilerFree": false }),
        ] {
            let MapInfo::Replay(info) = serde_json::from_value(json).expect("valid") else {
                panic!("expected a replay");
            };
            assert!(!info.spoiler_free);
        }
    }

    #[test]
    fn sandbox_options_read_every_field() {
        let options: SandboxOptions = serde_json::from_value(serde_json::json!({
            "startLocations": [{ "slot": 0, "location": 3 }, { "slot": 2, "location": 1 }],
            "resources": 5000,
            "cheats": ["revealMap", "fastBuild", "summonDragons"],
            "computersWithoutAi": [2],
            "carriedOver": {
                "speed": 8,
                "paused": true,
                "view": [640, 32],
                "colors": [[0, 3], [1, 12]],
                "mining": true,
                "measureMining": true,
                "minedOut": [[176, 3984, 100]],
            },
        }))
        .expect("valid sandbox options");
        assert_eq!(
            options.start_locations,
            [
                SandboxStartLocation {
                    slot: 0,
                    location: 3
                },
                SandboxStartLocation {
                    slot: 2,
                    location: 1
                },
            ]
        );
        assert_eq!(options.resources, Some(5000));
        // A cheat this build doesn't know is kept by name, for the game to skip.
        assert_eq!(options.cheats, ["revealMap", "fastBuild", "summonDragons"]);
        assert_eq!(options.computers_without_ai, [2]);
        assert_eq!(
            options.carried_over,
            Some(CarriedOver {
                speed: 8,
                paused: true,
                view: [640, 32],
                colors: vec![(0, 3), (1, 12)],
                mining: true,
                measure_mining: true,
                mined_out: vec![(176, 3984, 100)],
                position: None,
            })
        );
    }

    #[test]
    fn sandbox_mining_requests_say_what_is_wanted() {
        let json = |request| serde_json::to_value(request).expect("serializable");
        let request = SandboxMiningRequest {
            id: 2,
            map_path: "map.scx".into(),
            want: WantedMining::Saved,
            first: None,
            race: None,
            standing: StandingOnMap::default(),
        };
        assert_eq!(
            json(request.clone()),
            serde_json::json!({
                "id": 2,
                "mapPath": "map.scx",
                "want": "saved",
                "standing": { "gone": [], "added": [], "townHalls": [] },
            })
        );
        assert_eq!(
            json(SandboxMiningRequest {
                want: WantedMining::Measured,
                first: Some([3808, 208]),
                race: Some(AssignedRace::Terran),
                standing: StandingOnMap {
                    gone: vec![(176, 3984, 100)],
                    added: vec![(176, 3952, 100), (109, 3888, 176)],
                    town_halls: vec![(106, 3808, 208)],
                },
                ..request
            }),
            serde_json::json!({
                "id": 2,
                "mapPath": "map.scx",
                "want": "measured",
                "first": [3808, 208],
                "race": "t",
                "standing": {
                    "gone": [[176, 3984, 100]],
                    "added": [[176, 3952, 100], [109, 3888, 176]],
                    "townHalls": [[106, 3808, 208]],
                },
            })
        );
    }

    #[test]
    fn sandbox_mining_updates_read_every_field() {
        let update: SandboxMiningUpdate = serde_json::from_value(serde_json::json!({
            "request": 4,
            "state": "measuring",
            "finishedBases": 1,
            "totalBases": 13,
            "measuring": [[288, 208]],
            "areAllBases": false,
            "bases": [{
                "key": "a",
                "townHall": [3808, 208],
                "minerals": [[3984, 100], [3984, 132]],
                "geysers": [[3808, 80]],
                "isChanged": true,
                "races": {
                    "t": {
                        "patches": [
                            {
                                "position": [3984, 100],
                                "rate": {
                                    "straight": 62.6,
                                    "best": 65,
                                    "spots": [[3888, 176]],
                                    "timedReturn": {
                                        "perMinute": 72.5,
                                        "from": [3888, 176],
                                        "acts": 9,
                                        "window": [6, 16],
                                        "walk": [[3956, 203], [3878, 219]],
                                        "walkAlone": [[3956, 197], [3878, 261]],
                                    },
                                },
                            },
                            {
                                "position": [3984, 132],
                                "rate": { "straight": 70, "best": 70, "spots": [] },
                            },
                            { "position": [3984, 164] },
                        ],
                        "geysers": [
                            { "position": [3808, 80], "threeWorkers": 305.5, "fourWorkers": 307 },
                        ],
                    },
                },
            }],
        }))
        .expect("valid update");
        assert_eq!(update.state, MiningMeasureState::Measuring);
        assert_eq!((update.finished_bases, update.total_bases), (1, 13));
        assert_eq!(update.request, 4);
        assert_eq!(update.measuring, [[288, 208]]);
        assert!(!update.are_all_bases);
        let base = &update.bases[0];
        assert!(base.is_changed);
        assert_eq!(base.minerals, [[3984, 100], [3984, 132]]);
        let terran = &base.races[&AssignedRace::Terran];
        let rate = terran.patches[0].rate.as_ref().expect("a rate");
        assert_eq!((rate.straight, rate.best), (62.6, 65.0));
        assert_eq!(rate.spots, [[3888, 176]]);
        let timed = TimedReturn {
            per_minute: 72.5,
            acts: 9,
            window: (6, 16),
            walk: vec![[3956, 203], [3878, 219]],
            walk_alone: vec![[3956, 197], [3878, 261]],
        };
        assert_eq!(rate.timed_return, Some(timed));
        let other = terran.patches[1].rate.as_ref().expect("a rate");
        assert_eq!(other.timed_return, None);
        assert_eq!(terran.patches[2].rate, None);
        assert_eq!(terran.geysers[0].four_workers, 307.0);
    }

    #[test]
    fn a_sandbox_game_asks_and_is_told_of_a_geyser() {
        let request = SandboxGasSpotsRequest {
            id: 2,
            map_path: "map.scx".into(),
            geyser: [3904, 1888],
            race: AssignedRace::Protoss,
            standing: StandingOnMap::default(),
        };
        assert_eq!(
            serde_json::to_value(request).expect("serializable"),
            serde_json::json!({
                "id": 2,
                "mapPath": "map.scx",
                "geyser": [3904, 1888],
                "race": "p",
                "standing": { "gone": [], "added": [], "townHalls": [] },
            })
        );
        let update: SandboxGasSpotsUpdate = serde_json::from_value(serde_json::json!({
            "request": 2,
            "building": 156,
            "spots": [{ "position": [3808, 1824], "perMinute": 305.5 }],
        }))
        .expect("valid update");
        assert_eq!((update.request, update.building), (2, 156));
        let spot = update.spots[0];
        assert_eq!((spot.position, spot.per_minute), ([3808, 1824], 305.5));
    }

    #[test]
    fn sandbox_options_leave_out_what_is_not_sent() {
        let options: SandboxOptions =
            serde_json::from_value(serde_json::json!({})).expect("valid sandbox options");
        assert!(options.start_locations.is_empty());
        assert_eq!(options.resources, None);
        assert!(options.cheats.is_empty());
        assert!(options.computers_without_ai.is_empty());
        assert_eq!(options.carried_over, None);
    }

    #[test]
    fn game_player_ranks_deserialize_with_unknown_divisions_and_missing_ratings() {
        let ranks: Vec<GamePlayerRank> = serde_json::from_value(serde_json::json!([
            { "userId": 10, "division": "platinum2", "rating": 1834.6 },
            { "userId": 20, "division": "unrated" },
            { "userId": 30, "division": "grandmaster", "rating": 2400.0 },
        ]))
        .expect("valid ranks");

        assert_eq!(ranks[0].user_id, SbUserId(10));
        assert_eq!(ranks[0].division, MatchmakingDivision::Platinum2);
        assert_eq!(ranks[0].rating, Some(1834.6));
        assert_eq!(ranks[1].division, MatchmakingDivision::Unrated);
        assert_eq!(ranks[1].rating, None);
        assert_eq!(ranks[2].division, MatchmakingDivision::Unknown);
    }

    #[test]
    fn network_status_serializes_camel_case_with_error() {
        let status = NetworkStatus {
            transport: NetworkTransport::Native,
            error: Some("dial timed out".to_owned()),
        };
        let json = serde_json::to_value(&status).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "transport": "native",
                "error": "dial timed out",
            })
        );
    }

    #[test]
    fn network_status_omits_none_fields() {
        let status = NetworkStatus {
            transport: NetworkTransport::NetcodeV2,
            error: None,
        };
        let json = serde_json::to_value(&status).unwrap();
        assert_eq!(json, serde_json::json!({ "transport": "netcodeV2" }));
    }

    #[test]
    fn team_colors_settings_deserialize_and_convert() {
        let settings: TeamColorsSettings = serde_json::from_value(serde_json::json!({
            "usage": "exceptIn1v1",
            "shuffle": true,
            "team": {
                "self": "#2CB494",
                "allies": ["#FCFC38"],
                "enemies": ["#F40404"],
                "neutral": "#FCFC38",
            },
            "teamSelf": "#123456",
            "ffa": ["#F40404", "#0C48CC"],
            "ffaSelf": "#00E4FC",
            "ffaNeutral": "#ABCDEF",
        }))
        .unwrap();
        // The wire `self` key maps onto `self_color`.
        assert_eq!(settings.team.self_color, "#2CB494");
        assert_eq!(settings.usage, TeamColorUsage::ExceptIn1v1);
        assert!(settings.shuffle);

        let config = settings.to_config().expect("valid pools resolve");
        assert_eq!(config.usage, TeamColorUsage::ExceptIn1v1);
        assert!(config.shuffle);
        assert_eq!(config.self_color, parse_hex_color("#2CB494").unwrap());
        // `teamSelf` resolves to the override; `team.self` still carries the preset self color.
        assert_eq!(
            config.team_self_override,
            Some(parse_hex_color("#123456").unwrap())
        );
        assert_eq!(config.allies, vec![parse_hex_color("#FCFC38").unwrap()]);
        assert_eq!(config.enemies, vec![parse_hex_color("#F40404").unwrap()]);
        assert_eq!(config.ffa.len(), 2);
        assert_eq!(config.ffa_self, Some(parse_hex_color("#00E4FC").unwrap()));
        assert_eq!(config.team_neutral, parse_hex_color("#FCFC38").unwrap());
        assert_eq!(config.ffa_neutral, parse_hex_color("#ABCDEF").unwrap());
    }

    #[test]
    fn team_colors_optional_self_colors_default_to_none() {
        let settings: TeamColorsSettings = serde_json::from_value(serde_json::json!({
            "usage": "always",
            "shuffle": false,
            "team": { "self": "#2CB494", "allies": ["#FCFC38"], "enemies": ["#F40404"] },
            "ffa": ["#F40404"],
        }))
        .unwrap();
        // Absent `teamSelf` / `ffaSelf` leave both overrides unset without disabling the feature.
        let config = settings.to_config().unwrap();
        assert_eq!(config.team_self_override, None);
        assert_eq!(config.ffa_self, None);
        // Absent neutrals fall back to the default rather than disabling the feature.
        assert_eq!(config.team_neutral, DEFAULT_NEUTRAL_COLOR);
        assert_eq!(config.ffa_neutral, DEFAULT_NEUTRAL_COLOR);
    }

    #[test]
    fn team_colors_invalid_team_self_is_ignored() {
        let settings: TeamColorsSettings = serde_json::from_value(serde_json::json!({
            "usage": "always",
            "shuffle": false,
            "team": { "self": "#2CB494", "allies": ["#FCFC38"], "enemies": ["#F40404"] },
            "teamSelf": "not-a-color",
            "ffa": ["#F40404"],
        }))
        .unwrap();
        // An unparseable team self override is logged and dropped, not fatal: unlike the required
        // pools, the feature stays enabled with no override.
        assert_eq!(settings.to_config().unwrap().team_self_override, None);
    }

    #[test]
    fn team_colors_empty_pool_disables_feature() {
        // All-invalid entries drop to an empty pool, which disables the feature rather than
        // building a degenerate config.
        let settings: TeamColorsSettings = serde_json::from_value(serde_json::json!({
            "usage": "always",
            "shuffle": false,
            "team": { "self": "#2CB494", "allies": ["not-a-color"], "enemies": ["#F40404"] },
            "ffa": ["#F40404"],
            "ffaSelf": null,
        }))
        .unwrap();
        assert!(settings.to_config().is_none());
    }

    #[test]
    fn team_colors_invalid_self_disables_feature() {
        let settings: TeamColorsSettings = serde_json::from_value(serde_json::json!({
            "usage": "always",
            "shuffle": false,
            "team": { "self": "bad", "allies": ["#FCFC38"], "enemies": ["#F40404"] },
            "ffa": ["#F40404"],
        }))
        .unwrap();
        assert!(settings.to_config().is_none());
    }

    #[test]
    fn settings_without_team_colors_defaults_to_none() {
        let settings: Settings = serde_json::from_value(serde_json::json!({
            "local": {},
            "scr": {},
            "settingsFilePath": "path",
            "monitorBounds": null,
        }))
        .unwrap();
        assert!(settings.team_colors.is_none());
    }
}
