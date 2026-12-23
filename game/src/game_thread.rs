//! Hooks and other code that is running on the game/main thread (As opposed to async threads).

mod lobby_init;
pub mod pathing;

use std::cell::RefCell;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::Receiver;
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use bw_dat::dialog::Dialog;
use bw_dat::{Unit, UnitId};
use byteorder::{ByteOrder, LittleEndian};
use fxhash::FxHashSet;
use hashbrown::HashMap;
use lazy_static::lazy_static;
use libc::c_void;
use tokio::sync::mpsc::UnboundedSender;

use crate::app_messages::{
    GameSetupInfo, MapInfo, MinimapColorMode, SbSlotType, SbUserId, StartingFog,
};
use crate::bw::players::{
    AllianceState, AssignedRace, BwPlayerId, FinalNetworkStatus, PlayerLoseType, PlayerResult,
    StormPlayerId, VictoryState,
};
use crate::bw::{Bw, BwGameType, get_bw};
use crate::bw_scr::BwScr;
use crate::forge::TRACK_WINDOW_POS;
use crate::game_thread::lobby_init::LobbyInitCompleter;
use crate::replay::{self, LogicFix};
use crate::{bw, forge};

lazy_static! {
    pub static ref SEND_FROM_GAME_THREAD: Mutex<Option<UnboundedSender<GameThreadMessage>>> =
        Mutex::new(None);
    pub static ref GAME_RECEIVE_REQUESTS: Mutex<Option<Receiver<GameThreadRequest>>> =
        Mutex::new(None);
    static ref LOBBY_INIT_COMPLETER: Mutex<LobbyInitCompleter> =
        Mutex::new(LobbyInitCompleter::new());
}

/// Global for accessing game type/slots/etc from hooks.
static SETUP_INFO: OnceLock<GameSetupInfo> = OnceLock::new();
/// Global for shieldbattery-specific replay data.
/// Will not be initialized outside replays. (Or if the replay doesn't have that data)
static SBAT_REPLAY_DATA: OnceLock<replay::SbatReplayData> = OnceLock::new();
/// Contains game id, shieldbattery user id pairs after the slots have been randomized,
/// human player slots / obeservers only.
/// Once this is set it is expected to be valid for the entire game.
/// Could also be easily extended to have storm ids if mapping between them is needed.
static PLAYER_ID_MAPPING: OnceLock<Vec<PlayerIdMapping>> = OnceLock::new();
/// The ShieldBattery user playing (or observing) on this client, set alongside the player id
/// mapping.
static LOCAL_USER_ID: OnceLock<SbUserId> = OnceLock::new();
/// The `(storm id, display name)` pairs whose `net_player_info` entries were written directly
/// during setup (every human and observer), staged so the game thread can re-apply the writes
/// after lobby init completes — native `init_game_network` (run on lobby-screen entry) zeroes the
/// whole table, and an observer's entry is never repopulated by the native lobby command flow.
/// See [`crate::bw_scr::BwScr::v2_reapply_net_players`].
static NET_PLAYER_REGISTRATIONS: OnceLock<Vec<(u8, String)>> = OnceLock::new();

pub struct PlayerIdMapping {
    /// None at least for observers
    pub game_id: Option<BwPlayerId>,
    pub sb_user_id: SbUserId,
}

pub fn set_sbat_replay_data(data: replay::SbatReplayData) {
    if SBAT_REPLAY_DATA.set(data).is_err() {
        warn!("Tried to set shieldbattery replay data twice");
    }
}

pub fn sbat_replay_data() -> Option<&'static replay::SbatReplayData> {
    SBAT_REPLAY_DATA.get()
}

/// The players who left their race to chance in the lobby the game was set up from, one bit per
/// game player id (`1 << player_id`), with `is_computer` saying which player ids are computers'.
///
/// A person's pick is read from their own slot, found by the account the game seated them under.
/// Computers have no account to find their slot by, and the game shuffles slots as it starts, so
/// computers count as random picks only when every computer in the lobby was one.
pub fn lobby_random_picks(setup: &GameSetupInfo, is_computer: impl Fn(u8) -> bool) -> u8 {
    let mut computers = setup
        .slots
        .iter()
        .filter(|slot| slot.player_type == SbSlotType::Computer)
        .peekable();
    let computers_random =
        computers.peek().is_some() && computers.all(|slot| slot.bw_race() == bw::RACE_RANDOM);
    let mapping = player_id_mapping();
    (0..8u8)
        .filter(|&player_id| {
            let user_id = mapping
                .iter()
                .find(|mapping| mapping.game_id == Some(BwPlayerId(player_id)))
                .map(|mapping| mapping.sb_user_id);
            match user_id {
                Some(user_id) => setup
                    .slots
                    .iter()
                    .find(|slot| slot.user_id == Some(user_id))
                    .is_some_and(|slot| slot.bw_race() == bw::RACE_RANDOM),
                None => computers_random && is_computer(player_id),
            }
        })
        .fold(0, |picks, player_id| picks | (1 << player_id))
}

/// The BW player id the local user played as in the replay being watched, where it is a replay of
/// one of their own games: what the views that pick a player to start from start from.
pub fn replay_seat_of_local_user() -> Option<u8> {
    let local = local_user_id()?;
    let seat = sbat_replay_data()?
        .user_ids
        .iter()
        .position(|&user_id| user_id.0 != 0 && user_id == local)?;
    Some(seat as u8)
}

// Async tasks request game thread to do some work
pub struct GameThreadRequest {
    request_type: GameThreadRequestType,
    // These requests probably won't have any reason to return values on success.
    // If a single one does, it can send a GameThreadMessage.
    done: tokio::sync::oneshot::Sender<()>,
}

impl GameThreadRequest {
    pub fn new(
        request_type: GameThreadRequestType,
    ) -> (GameThreadRequest, tokio::sync::oneshot::Receiver<()>) {
        let (done, wait_done) = tokio::sync::oneshot::channel();
        (GameThreadRequest { request_type, done }, wait_done)
    }
}

pub enum GameThreadRequestType {
    Initialize,
    RunWndProc,
    StartGame,
    ExitCleanup,
    SetupInfo(Arc<GameSetupInfo>),
}

// Game thread sends something to async tasks
pub enum GameThreadMessage {
    WindowMove(i32, i32, i32, i32),
    /// The game window was shown for the first time.
    WindowShown,
    /// Storm player id (which stays stable) -> game player id mapping.
    /// Once this message is sent, any game player ids used so far should be
    /// considered invalid and updated to match this mapping.
    PlayersRandomized([Option<BwPlayerId>; bw::MAX_STORM_PLAYERS]),
    GameStarting,
    Results(GameThreadResults),
    NetworkStall(Duration),
    ReplaySaved(PathBuf),
    /// The local user blocked or unblocked a player with an in-game chat command; the app saves it.
    SetUserBlocked {
        user_id: SbUserId,
        blocked: bool,
    },
    /// The local user reported a player from the in-game alliances screen; the app files it.
    ReportPlayer(crate::app_messages::ReportPlayer),
    /// The local user saved a sandbox game as a scenario; the app writes its file.
    SandboxScenarioSave(Box<crate::app_messages::SandboxScenarioSave>),
    /// The local user ended an attempt at the scenario they play; the app keeps it.
    SandboxAttempt(Box<crate::app_messages::SandboxAttemptRecord>),
    /// The local user asked to practice a scenario straight in Try: one cut from the replay they
    /// watch, or the one they play with its sides swapped; the app opens a sandbox game of it.
    SandboxPractice(Box<crate::app_messages::SandboxPractice>),
    /// Current minimap color/terrain toggle values, read once when the game loop ends so they can
    /// be persisted to settings. Either field is `None` if its game global wasn't located.
    MinimapSettings {
        color_mode: Option<MinimapColorMode>,
        terrain_hidden: Option<bool>,
    },
    /// Settings the player changed on the in-game options screen, for the app to save.
    SettingsChanged(crate::app_messages::SettingsChanged),
    /// The game lost its graphics device, so it can't go on.
    GraphicsDeviceLost(crate::app_messages::GraphicsDeviceLost),
}

/// Sends a message from game thread to the async system.
pub fn send_game_msg_to_async(message: GameThreadMessage) {
    let send_global = SEND_FROM_GAME_THREAD.lock().unwrap();
    if let Some(ref send) = *send_global {
        let _ = send.send(message);
    } else {
        debug!("Game thread messaging not active");
    }
}

pub fn run_event_loop() -> ! {
    debug!("Main thread reached event loop");
    let mut receive_requests = GAME_RECEIVE_REQUESTS.lock().unwrap();
    let receive_requests = receive_requests
        .take()
        .expect("Channel to receive requests not set?");
    loop {
        let received = {
            let _idle = crate::stall_watch::idle();
            receive_requests.recv()
        };
        let Ok(msg) = received else {
            break;
        };
        unsafe {
            handle_game_request(msg.request_type);
        }
        let _ = msg.done.send(());
    }
    // We can't return from here, as it would put us back in middle of BW's initialization code
    crate::wait_async_exit();
}

pub fn step_lobby_init() -> bool {
    if let Ok(mut completer) = LOBBY_INIT_COMPLETER.lock() {
        completer.step()
    } else {
        false
    }
}

/// Steps lobby init only if no other thread is currently stepping it, returning whether lobby init
/// is completed (false if the step was skipped).
///
/// This is for callers that may already hold the event processing lock (e.g. a `WM_TIMER`
/// dispatched from inside SC:R's `process_events`). Stepping takes `LOBBY_INIT_COMPLETER` and then
/// the event processing lock, so blocking on the completer while holding the event processing lock
/// would deadlock against the async thread stepping in that order.
///
/// This never starts lobby init. Stepping it runs Storm's network step, which must not run before
/// game setup has created or joined the lobby's Storm session: a step taken before then stalls
/// Storm's lobby turns for good, so the game init command never goes through and the load hangs.
/// Game setup starts lobby init (through [`step_lobby_init`]) once the session exists.
pub fn try_step_lobby_init() -> bool {
    match LOBBY_INIT_COMPLETER.try_lock() {
        Ok(mut completer) => completer.step_if_started(),
        Err(_) => false,
    }
}

pub fn until_next_lobby_init_step() -> u64 {
    if let Ok(completer) = LOBBY_INIT_COMPLETER.lock() {
        completer.until_next_step()
    } else {
        // If the lock is poisoned we're probably crashing anyway soooo
        1000
    }
}

unsafe fn handle_game_request(request: GameThreadRequestType) {
    unsafe {
        use self::GameThreadRequestType::*;
        match request {
            Initialize => init_bw(),
            RunWndProc => forge::run_wnd_proc(),
            SetupInfo(info) => {
                if SETUP_INFO.set(Arc::unwrap_or_clone(info)).is_err() {
                    warn!("Received second SetupInfo");
                }
            }
            StartGame => {
                debug!("Game thread received StartGame");
                forge::bring_window_forward();

                let start_time = Instant::now();

                debug!("Finishing lobby init");
                // Do the last little bit of initialization (we do it here so that we're not
                // jockeying between threads right as the game is starting)

                let bw = get_bw();
                let turn_seq = bw.snet_next_turn_sequence_number();
                debug!("Doing lobby game init, turn seq = {turn_seq}");
                bw.do_lobby_game_init(SETUP_INFO.get().unwrap().seed);

                loop {
                    let sleep_time = until_next_lobby_init_step();
                    if sleep_time > 0 {
                        thread::sleep(Duration::from_millis(sleep_time));
                    }

                    // Wait until the lobby init is done or we've waiting a minimum amount of time.
                    // Note that because of our handling of move/resize events, the window will
                    // not be movable/resizable if lobby init has completeted but we're still under
                    // the minimum time. Since the time is so short, this seems like an okay
                    // trade-off for not making people wait extra time in higher latency lobbies.
                    if step_lobby_init() && start_time.elapsed() >= Duration::from_millis(500) {
                        break;
                    }

                    // If the user is resizing the window, this may not return until that completes
                    bw.process_events();
                }

                debug!("LobbyInitCompleter finished, proceeding to game loop");

                // Lobby init is fully done, so nothing can run native init_game_network's
                // whole-table net_player_info wipe anymore — re-apply the setup-time direct
                // registrations so every human's and observer's entry is populated for game time
                // (the leave/drop text message resolves the departing player's name from it).
                bw.v2_reapply_net_players(
                    NET_PLAYER_REGISTRATIONS.get().map(|x| &**x).unwrap_or(&[]),
                );

                send_game_msg_to_async(GameThreadMessage::GameStarting);

                debug!("Game seed: {:#x}", bw.rng_seed());

                forge::fix_clip_cursor();
                forge::game_started();
                bw.fix_zoom_ignoring_effect_sounds();
                bw.play_sound("GLUSND_SWISH_OUT");
                bw.set_game_started();
                bw.register_crash_dump_selection_tables();
                // The loading screen has handed off to the game, so this is where the game-start
                // cursor centering belongs. SC:R's own centering happens later, inside game-loop
                // init, and is dropped (see `BwScr::run_game_loop`).
                forge::center_cursor_in_game_window();
                // The mouse speed was applied when the window came to the front, well before the
                // player first uses the mouse in the game. Another program may have changed it
                // since, which nothing would notice before the next focus change.
                forge::mouse_speed::recheck();
                // Now that the turn hooks are live (game started), prime the netcode v2 pipe so the
                // first in-game receive has turns to dispatch. No-op without a rally-point2 session.
                bw.seed_netcode_v2_pipe();
                bw.run_game_loop();
                crate::graphics_device::game_loop_ended();

                // Report the game result before announcing the leave. `send_game_results` sets the
                // result-expected latch synchronously (see its body), and the driver holds any
                // leave intent until the result frame has been sent — so the result reaches the
                // relay ahead of the leave announcement.
                send_game_results();

                // The game loop returning means this client will never produce another turn —
                // whether it quit via F10 (the quit handshake completes inside the loop, so this
                // fires within a few turns of the click) or the game ended naturally. Either way
                // it's the one place that covers both: signal the driver so it can announce a
                // clean leave to the relay instead of the peers waiting out an idle-timeout
                // "dropped". A crash or hard kill never reaches this line, which is correct —
                // those must still go through the relay's link-death detection.
                crate::netcode_v2::with_turn_state(|s| s.send_leave_intent());

                debug!("Game loop ended");
                crate::rollback::desync_evidence::on_game_end();
                TRACK_WINDOW_POS.store(false, Ordering::Release);
                save_minimap_settings();
                forge::log_cursor_moves();
                forge::hide_window();
            }
            // Saves registry settings etc.
            ExitCleanup => {
                get_bw().clean_up_for_exit();
            }
        }
    }
}

pub fn set_player_id_mapping(mapping: Vec<PlayerIdMapping>) {
    if PLAYER_ID_MAPPING.set(mapping).is_err() {
        warn!("Player id mapping set twice");
    }
}

/// Records this client's own ShieldBattery user, once, as game setup begins.
pub fn set_local_user_id(local_user_id: SbUserId) {
    if LOCAL_USER_ID.set(local_user_id).is_err() {
        warn!("Local user id set twice");
    }
}

pub fn local_user_id() -> Option<SbUserId> {
    LOCAL_USER_ID.get().copied()
}

/// Stages the `(storm id, name)` pairs registered into `net_player_info` during setup, for the
/// game thread's post-lobby-init re-apply (see [`NET_PLAYER_REGISTRATIONS`]).
pub fn set_net_player_registrations(registrations: Vec<(u8, String)>) {
    if NET_PLAYER_REGISTRATIONS.set(registrations).is_err() {
        warn!("Net player registrations set twice");
    }
}

pub fn player_id_mapping() -> &'static [PlayerIdMapping] {
    PLAYER_ID_MAPPING.get().map(|x| &**x).unwrap_or_else(|| {
        warn!("Tried to access player id mapping before it was set");
        &[]
    })
}

/// Reads the current minimap color/terrain toggle values and forwards them to the async thread so
/// they can be persisted to settings. Should only be called from the game thread, after the game
/// loop has ended (while the globals are still valid).
fn save_minimap_settings() {
    let bw = get_bw();
    // With custom team colors active the real global is pinned per mode, so persist the virtual
    // mode the user actually sees; otherwise read BW's real global exactly as before.
    let color_mode = bw
        .team_color_virtual_mode()
        .or_else(|| bw.read_minimap_color_mode());
    let terrain_hidden = bw.read_minimap_terrain_hidden();
    if color_mode.is_some() || terrain_hidden.is_some() {
        send_game_msg_to_async(GameThreadMessage::MinimapSettings {
            color_mode,
            terrain_hidden,
        });
    }
}

/// Collects and forwards game results to the async thread if they haven't already been sent. Should
/// only be called from the game thread.
pub fn send_game_results() {
    let bw = get_bw();
    if bw.trigger_game_results_sent() {
        // Latch the result-expected flag on the live v2 session synchronously, before any leave
        // intent can be signalled — this runs ahead of both the loop-end intent and the one
        // `begin_local_only` fires. The driver then holds a pending leave intent until the result
        // report has been sent, so the result frame precedes the leave intent on the wire. For a
        // client the server issued no result code (an observer), the turn state skips the latch
        // entirely (see `expect_result_report`), since no report will ever follow and the hold
        // would only delay the leave announcement into the process-exit window. No-op without a
        // live v2 session.
        crate::netcode_v2::with_turn_state(|s| s.expect_result_report());
        let results = unsafe { game_results() };
        send_game_msg_to_async(GameThreadMessage::Results(results));
    }
}

#[derive(Debug)]
pub struct GameThreadResults {
    pub game_type: BwGameType,
    pub player_results: HashMap<BwPlayerId, PlayerResult>,
    pub network_results: HashMap<StormPlayerId, FinalNetworkStatus>,
    /// The type of loss the local player received (if any)
    pub local_player_lose_type: Option<PlayerLoseType>,
    /// The length of the game
    pub time: Duration,
    /// Path to a temporary replay file that was saved for upload purposes.
    /// This file should be cleaned up after upload completes.
    pub replay_path: Option<PathBuf>,
}

/// Who won and lost, the alliances and who was dropped, as a result report reads them: the
/// game's current ones, except in a game that rolls back, which has simulated past its newest
/// confirmed frame on predictions and reports that frame's instead.
unsafe fn reported_outcome(game: *mut bw::Game) -> ([u8; 8], [[u8; 12]; 12], [u8; 8]) {
    if let Some(x) = crate::rollback::game_end::confirmed_outcome() {
        return (x.victory_state, x.alliances, x.player_was_dropped);
    }
    unsafe {
        (
            (*game).victory_state,
            (*game).alliances,
            (*game).player_was_dropped,
        )
    }
}

unsafe fn game_results() -> GameThreadResults {
    unsafe {
        let bw = get_bw();
        let game = bw.game();
        let players = bw.players();
        let (victory_states, all_alliances, player_was_dropped) = reported_outcome(game);

        let read_player_result = |id: BwPlayerId| {
            let victory_state = VictoryState::from_game(victory_states[id.0 as usize])
                .unwrap_or_else(|e| {
                    warn!("Failed to convert victory state for player {id:?}: {e:?}");
                    VictoryState::Playing
                });
            let race = (*players.add(id.0 as usize))
                .race
                .try_into()
                .unwrap_or_else(|e| {
                    warn!("Failed to convert race for player {id:?}: {e:?}");
                    AssignedRace::Zerg
                });
            let alliances = all_alliances[id.0 as usize][0..8]
                .iter()
                .map(|&x| {
                    x.try_into().unwrap_or_else(|e| {
                        warn!("Failed to convert alliance state for player {id:?}: {e:?}",);
                        AllianceState::Unallied
                    })
                })
                .collect::<Vec<_>>()
                .try_into()
                .unwrap();
            PlayerResult {
                victory_state,
                race,
                alliances,
                apm: bw.average_apm(id.0).unwrap_or(0),
            }
        };

        let mut player_results = HashMap::new();
        for id in player_id_mapping().iter().filter_map(|m| m.game_id) {
            if id.is_observer() {
                // Observers should already be filtered out of the player ID mapping but just to be safe
                continue;
            }
            player_results.insert(id, read_player_result(id));
        }

        // Computers have no player ID mapping, so read their rows directly from the player slots.
        for i in 0..8 {
            let id = BwPlayerId(i as u8);
            // In-game participant player types: 1 = computer, 2 = human.
            if (*players.add(i)).player_type == 1 {
                player_results
                    .entry(id)
                    .or_insert_with(|| read_player_result(id));
            }
        }

        let storm_player_flags = bw.storm_player_flags();
        let network_results = (0..bw::MAX_STORM_PLAYERS)
            .map(|i| {
                (
                    StormPlayerId(i as u8),
                    FinalNetworkStatus {
                        // Players and observers share the full storm id space (a session holds up
                        // to 8 players at 0..7 + 4 observers after them), so every id needs an
                        // entry here — a missing one reads as "has quit" downstream. BW's drop
                        // flags only exist for the first 8 ids, though; observer ids just report
                        // not-dropped, and the relay's own leave reporting stays the authoritative
                        // drop signal for those.
                        was_dropped: player_was_dropped
                            .get(i)
                            .is_some_and(|&dropped| dropped != 0),
                        has_quit: storm_player_flags[i] == 0,
                    },
                )
            })
            .collect::<HashMap<_, _>>();

        // The replay is only ever uploaded (by us, or by the app's retry) for a game the server
        // issued a result code for. Replay playback and untracked games have nothing to upload, so
        // don't ask BW to write a file nobody will read.
        let replay_path = if will_upload_replay() {
            save_replay_for_upload(bw)
        } else {
            None
        };

        GameThreadResults {
            game_type: (*bw.game_data()).game_type(),
            player_results,
            network_results,
            local_player_lose_type: (*game).player_lose_type.try_into().ok(),
            // Assuming fastest speed
            time: Duration::from_millis(((*game).frame_count as u64).saturating_mul(42)),
            replay_path,
        }
    }
}

/// Whether the replay of this game gets uploaded once it ends: only games the server tracks
/// (ones it issued a result code for) do, and replay playback never does. Neither does a game
/// that runs a map's EUD triggers. SC:R saves no replay of one, and replay playback is launched
/// without the EUD setup such a game runs with, so its replay can't be trusted to play back as
/// the game went.
fn will_upload_replay() -> bool {
    SETUP_INFO.get().is_some_and(|info| {
        !info.is_replay() && info.result_code.is_some() && !info.runs_eud_triggers()
    })
}

/// Saves a replay to a temporary location for upload purposes.
/// Returns the path if successful, None otherwise.
fn save_replay_for_upload(bw: &BwScr) -> Option<PathBuf> {
    let args = crate::parse_args();
    let replay_path = args
        .user_data_path
        .join(format!("replays/temp/{}.rep", args.game_id));

    // Ensure the replays/temp directory exists
    if let Some(parent) = replay_path.parent()
        && let Err(e) = std::fs::create_dir_all(parent)
    {
        error!("Failed to create replay directory: {}", e);
        return None;
    }

    let path_str = replay_path.to_str()?;
    log_unseeded_replay_recording(bw);
    if bw.save_replay(path_str) {
        debug!("Replay saved to {} for upload", path_str);
        Some(replay_path)
    } else {
        error!("Failed to save replay to {}", path_str);
        None
    }
}

/// Logs the recorder's state when the replay about to be saved doesn't carry this game's seed. The
/// server refuses such a replay, so this is the evidence of how the recording got that way.
fn log_unseeded_replay_recording(bw: &BwScr) {
    let Some(expected_seed) = SETUP_INFO.get().map(|info| info.seed) else {
        return;
    };
    unsafe {
        let header = bw.replay_header();
        if header.is_null() {
            return;
        }
        let save_data_command = (*header).save_data_command;
        let header_seed = LittleEndian::read_u32(&save_data_command[1..5]);
        if header_seed == expected_seed {
            return;
        }
        let end_frame = (*header).replay_end_frame;
        let replay = bw.replay_data();
        let (recording, data_length) = match replay.is_null() {
            true => (None, None),
            false => (Some((*replay).recording), Some((*replay).data_length)),
        };
        warn!(
            "Replay header doesn't hold this game's seed {expected_seed:#x}: init command \
             {save_data_command:02x?}, end frame {end_frame}, game frame {}, rng seed {:#x}, \
             recording {recording:?}, {data_length:?} recorded bytes",
            (*bw.game()).frame_count,
            bw.rng_seed(),
        );
    }
}

pub static HAS_INIT_BW: AtomicBool = AtomicBool::new(false);

/// The storm ids `setup_slots` seated into the observer slots (`players[12 + n]`), `u32::MAX`
/// where the slot is empty. Observers hold ordinary storm ids (their rp2 slots), but BW's
/// game-start path renumbers an occupied observer slot's storm id to its own out-of-band
/// `0x80 + n` convention — this records what the slot's storm id is *supposed* to be, so it can
/// be re-asserted after game init (see `restore_observer_id_mappings`).
pub static OBSERVER_STORM_IDS: [AtomicU32; 4] = [const { AtomicU32::new(u32::MAX) }; 4];

// Does the rest of initialization that is being done in main thread before running forge's
// window proc.
unsafe fn init_bw() {
    unsafe {
        let bw = get_bw();
        // Trigger a redraw here just to ensure things are as up-to-date as possible before a
        // somewhat long blocking operation
        bw.force_redraw_during_init();
        bw.init_sprites();
        (*bw.game()).is_bw = 1;
        HAS_INIT_BW.store(true, Ordering::Release);
        debug!("Process initialized");
    }
}

/// Bw impl is expected to hook the point after init_game_data and call this.
pub unsafe fn after_init_game_data() {
    unsafe {
        // Let async thread know about player randomization.
        // The function that bw_1161/bw_scr refer to as init_game_data mainly initializes global
        // data structures used in a game. Player randomization seems to have been done before that,
        // so if it ever in future ends up being the case that the async thread has a point where it
        // uses wrong game player ids, a more exact point for this hook should be decided.
        //
        // But for now it should be fine, and this should also be late enough in initialization that
        // any possible alternate branches for save/replay/ums randomization should have been executed
        // as well.
        let bw = get_bw();
        let mut mapping = [None; bw::MAX_STORM_PLAYERS];
        let players = bw.players();
        debug!(
            "Slots after randomization: {}",
            bw::describe_player_slots(std::slice::from_raw_parts(players, 16)),
        );
        for i in 0..16 {
            let player = *players.add(i);
            let storm_id = player.storm_id;
            if let Some(out) = mapping.get_mut(storm_id as usize) {
                *out = Some(BwPlayerId(i as u8));
            }
        }

        let game_data = bw.game_data();
        let had_allies_enabled = (*game_data).game_template.allies_enabled != 0;
        bw::set_had_allies_enabled(had_allies_enabled);
        if setup_info()
            .and_then(|s| s.disable_alliance_changes)
            .unwrap_or(false)
        {
            (*game_data).game_template.allies_enabled = 0;
        }

        send_game_msg_to_async(GameThreadMessage::PlayersRandomized(mapping));

        // Netcode v2 games never run the native lobby force-settings command that team-force
        // alliances are derived from, and pre-init writes of its inputs don't survive game init
        // (init re-derives them from map data), so the derived state itself is written here, after
        // init has finished.
        if !is_replay()
            && (*game_data).game_type().has_team_forces()
            && crate::netcode_v2::with_turn_state(|_| ()).is_some()
        {
            setup_team_alliances(bw);
        }

        // Randomize base player colors for melee/non-UMS live games: BW's own game-start path skips
        // its randomize call for SB sessions, so slots stay deterministic slot-order colors. Run the
        // randomizer now (game init has set the synced RNG seed) so it fills rgb_colors from the
        // slots' color preferences, drawing the random ones (randomize_base_player_colors says
        // which), and switch use_rgb_colors on so those colors render. UMS keeps its map-defined
        // colors and replays play back recorded colors, so both are left untouched. Runs before
        // init_team_colors so the custom-color engine snapshots this randomized baseline, not
        // slot-order colors.
        if !is_ums() && !is_replay() {
            bw.randomize_base_player_colors();
        }
        // A shared-control team plays as one player, so all of its members' slots show one color.
        // Also before init_team_colors, whose snapshot is the baseline its non-preset modes restore.
        bw.share_team_colors();
        // Before init_team_colors too, so its snapshot carries visible neutral-unit colors.
        bw.fill_neutral_player_colors();

        // Now that alliances are finalized, build the custom team-color assignment (a no-op unless
        // the feature is active). Must run before the minimap dialog inits so colors are correct
        // from the first frame.
        bw.init_team_colors();

        // Create fog-of-war sprites for any neutral buildings
        if !is_ums()
            && matches!(
                bw.starting_fog(),
                StartingFog::Transparent | StartingFog::ShowResources
            )
        {
            for unit in bw.active_units() {
                if unit.player() == 11 && unit.is_landed_building() {
                    bw.create_fow_sprite(unit);
                }
            }
        }
    }
}

/// Fills the alliance matrix and shared-vision masks for teammates in team-force game types
/// (Team Melee/FFA, Top vs Bottom): allied-victory both ways plus mutual vision for every
/// same-team player pair. These are the cells the in-game ally dialog and result scoring read,
/// with the same encoding the in-game alliance/vision net commands write. Teams come from the
/// server-ordered slot layout, so every client writes identical values and the write is
/// sync-safe.
unsafe fn setup_team_alliances(bw: &BwScr) {
    unsafe {
        let game = bw.game();
        let players = bw.players();
        for i in 0..8 {
            let player = *players.add(i);
            // In-game participant player types: 1 = computer, 2 = human.
            if !matches!(player.player_type, 1 | 2) || player.team == 0 {
                continue;
            }
            for j in 0..8 {
                if i == j {
                    continue;
                }
                let other = *players.add(j);
                if matches!(other.player_type, 1 | 2) && other.team == player.team {
                    (*game).alliances[i][j] = bw::players::AllianceState::AlliedVictory as u8;
                    (*game).visions[i] |= 1 << j;
                }
            }
        }
        debug!(
            "Set up team alliances: {:?} visions {:?}",
            &(&(*game).alliances)[..8],
            &(&(*game).visions)[..8],
        );
    }
}

/// Returns whether the current game is a Use Map Settings game.
pub fn is_ums() -> bool {
    unsafe { (*get_bw().game_data()).game_type().is_ums() }
}

/// Returns whether the current game's teams share control of one player's units (Team Melee/FFA/CTF).
pub fn is_shared_control() -> bool {
    unsafe { (*get_bw().game_data()).game_type().is_shared_control() }
}

pub fn is_replay() -> bool {
    SETUP_INFO.get().map(|x| x.is_replay()).unwrap_or(false)
}

/// Returns whether the current game is a sandbox game, which the local user plays alone and which
/// never has a result until the user leaves it.
pub fn is_sandbox() -> bool {
    SETUP_INFO.get().is_some_and(|x| x.is_sandbox())
}

pub fn setup_info() -> Option<&'static GameSetupInfo> {
    SETUP_INFO.get()
}

/// The frame a replay's setup asks it to seek to as soon as it starts, if any.
pub fn replay_start_frame() -> Option<u32> {
    match &SETUP_INFO.get()?.map {
        MapInfo::Replay(info) => info.start_frame,
        MapInfo::Game(_) => None,
    }
}

/// Whether a replay's setup asks it to start with spoiler-free on, whatever the viewer last left it
/// at.
pub fn replay_starts_spoiler_free() -> bool {
    match SETUP_INFO.get().map(|info| &info.map) {
        Some(MapInfo::Replay(info)) => info.spoiler_free,
        Some(MapInfo::Game(_)) | None => false,
    }
}

/// Returns map name (Title, or something else the uploader has renamed it to in SB),
/// without any color chars (Even if the app also filters them out),
/// or characters illegal in filenames on Windows.
pub fn map_name_for_filename() -> String {
    let mut name: String = SETUP_INFO
        .get()
        .and_then(|x| match &x.map {
            MapInfo::Game(map) => Some(map.name.as_str()),
            MapInfo::Replay(_) => None,
        })
        .unwrap_or("(Unknown map name)")
        .into();
    name.retain(|c| match c {
        '/' | '\\' | '"' | '*' | '?' | '<' | '>' | ':' | '|' => false,
        x if x < (0x20 as char) => false,
        _ => true,
    });
    name
}

/// Bw impl is expected to call this after step_game,
/// the function that progresses game objects by a tick/frame/step.
/// In other words, if the game isn't paused/lagging, this gets ran 24 times in second
/// on fastest game speed.
/// This function can be used for hooks that change gameplay state after BW has done (most of)
/// its once-per-gameplay-frame processing but before anything gets rendered. It probably
/// isn't too useful to us unless we end up having a need to change game rules.
pub unsafe fn after_step_game() {
    crate::stall_watch::beat();
    unsafe {
        let bw = get_bw();
        add_fow_sprites_for_replay_vision_change(bw);
    }
}

thread_local! {
    /// Scratch set for [`add_fow_sprites_for_replay_vision_change`], reused across calls to
    /// avoid reallocating on every simulation step. Only ever touched from the game thread,
    /// same as the function itself.
    static FOW_SPRITE_POSITIONS: RefCell<FxHashSet<(i16, i16, UnitId)>> =
        RefCell::new(FxHashSet::with_capacity_and_hasher(256, Default::default()));
}

pub unsafe fn add_fow_sprites_for_replay_vision_change(bw: &BwScr) {
    unsafe {
        // The rollback bench plays a replay to stand in for a live game, which has no replay
        // vision to fix up.
        #[cfg(debug_assertions)]
        if crate::rollback_bench::armed() {
            return;
        }
        if is_replay() && !is_ums() && bw.starting_fog() != StartingFog::Legacy {
            // One thing BW's step_game does is that it removes any fog sprites that were
            // no longer in fog. Unfortunately now that we show fog sprites for unexplored
            // resources as well, removing those fog sprites ends up being problematic if
            // the user switches vision off from a player who had those resources explored.
            // In such case the unexplored fog sprites would not appear and some of the
            // expansions would show up as empty while other unexplored bases keep their
            // fog sprites as usual.
            // To get around this issue, check which neutral buildings don't have fog
            // sprites and add them back.

            FOW_SPRITE_POSITIONS.with_borrow_mut(|fow_sprites| {
                fow_sprites.clear();
                for fow in bw.fow_sprites() {
                    let sprite = (*fow).sprite;
                    let pos = bw.sprite_position(sprite);
                    fow_sprites.insert((pos.x, pos.y, UnitId((*fow).unit_id)));
                }
                let replay_visions = bw.replay_visions();
                for unit in bw.active_units() {
                    if unit.player() == 11 && unit.is_landed_building() {
                        // Only the map's own neutral buildings, whose sprites are drawn as
                        // neutral too. A building that turned neutral (a player's after they
                        // left, or an addon its building lifted off) keeps its player's sprite,
                        // and is remembered from what the shown players saw of it (see
                        // `remembered_buildings`), not shown whether they saw it or not.
                        if let Some(sprite) = unit.sprite()
                            && sprite.player() == 11
                        {
                            let is_visible = replay_visions.show_entire_map
                                || sprite.visibility_mask() & replay_visions.players != 0;
                            if !is_visible {
                                let pos = bw.sprite_position(*sprite as *mut c_void);
                                if fow_sprites.insert((pos.x, pos.y, unit.id())) {
                                    bw.create_fow_sprite(unit);
                                }
                            }
                        }
                    }
                }
            });
        }
    }
}

/// Reimplementation of replay command reading & processing since the default implementation
/// has buffer overflows for replays where there are too many commands in a frame.
///
/// A function pointer for the original function is still needed to handle replay ending
/// case which we don't need to touch.
pub unsafe fn step_replay_commands(orig: unsafe extern "C" fn()) {
    unsafe {
        // A step stalled waiting for turns dispatches no commands; this frame's commands wait for
        // the step that runs.
        if replay_harness_stalls_step() {
            return;
        }
        let bw = get_bw();
        let game = bw.game();
        let replay = bw.replay_data();
        let command_lengths = bw.game_command_lengths();
        let frame = (*game).frame_count;
        crate::bw_scr::sandbox_practice::replay_frame(bw, frame);
        let data_end = (*replay).data_start.add((*replay).data_length as usize);
        let remaining_length = (data_end as usize).saturating_sub((*replay).data_pos as usize);
        // Data is in format
        // u32 frame, u8 length, { u8 storm_player, u8 cmd[] }[length]
        // Repeated for each frame in replay, if the commands don't fit in a single frame
        // then there can be repeated blocks with equal frame number.
        let mut data = std::slice::from_raw_parts((*replay).data_pos, remaining_length);
        if data.is_empty() {
            // Let the original function handle replay ending
            orig();
            return;
        }

        loop {
            let (mut frame_data, rest) = match replay_next_frame(data) {
                Some(s) => s,
                None => {
                    warn!("Broken replay? Unable to read next frame");
                    (*replay).data_pos = data_end;
                    return;
                }
            };
            if frame_data.frame > frame {
                break;
            }
            data = rest;
            while let Some((storm_player, command)) = frame_data.next_command(command_lengths) {
                let followed = crate::bw_scr::sandbox_practice::replay_command(
                    bw,
                    storm_player.0,
                    frame_data.frame,
                    command,
                );
                if followed
                    && replay_command_is_known(storm_player, command, frame_data.frame, frame)
                {
                    bw.process_replay_commands(command, storm_player);
                    // A player's departure changes game state the rollback snapshot does not
                    // hold, and applying it a second time corrupts it.
                    if command.first() == Some(&crate::bw::commands::id::LEAVE_GAME) {
                        crate::rollback::mark_irreversible_step();
                    }
                }
            }
        }
        let new_pos = (data_end as usize - data.len()) as *mut u8;
        (*replay).data_pos = new_pos;
    }
}

/// Whether a command block the replay records for `command_frame`, read while the simulation
/// steps `step_frame`, is handed to the simulation now.
///
/// Always true outside the debug rollback harness. The harness can hold back the commands of
/// players it has been given a network delay for, and leaving the block itself consumed keeps the
/// replay cursor on the same path it takes without a delay.
#[cfg(debug_assertions)]
fn replay_command_is_known(
    storm_player: StormPlayerId,
    command: &[u8],
    command_frame: u32,
    step_frame: u32,
) -> bool {
    let is_leave = command.first() == Some(&crate::bw::commands::id::LEAVE_GAME);
    crate::rollback_harness::replay_command_is_known(
        storm_player,
        is_leave,
        command_frame,
        step_frame,
    )
}

/// Whether the debug rollback harness is running the step in progress as one stalled at the
/// prediction limit, which enters BW's step only for its turn receive to find nothing.
#[cfg(debug_assertions)]
pub fn replay_harness_stalls_step() -> bool {
    crate::rollback_harness::stalls_step()
}

#[cfg(not(debug_assertions))]
pub fn replay_harness_stalls_step() -> bool {
    false
}

#[cfg(not(debug_assertions))]
fn replay_command_is_known(
    _storm_player: StormPlayerId,
    _command: &[u8],
    _command_frame: u32,
    _step_frame: u32,
) -> bool {
    true
}

/// Every command in a replay's command data `data` (as `bw::ReplayData` holds it), with the frame
/// it is recorded for and the storm player that issued it, in the order playback runs them.
/// Stops at the first record it can't read.
#[cfg(debug_assertions)]
pub fn replay_commands<'a>(
    mut data: &'a [u8],
    command_lengths: &[u32],
) -> Vec<(u32, StormPlayerId, &'a [u8])> {
    let mut commands = Vec::new();
    while let Some((mut frame_data, rest)) = replay_next_frame(data) {
        data = rest;
        while let Some((storm_player, command)) = frame_data.next_command(command_lengths) {
            commands.push((frame_data.frame, storm_player, command));
        }
    }
    commands
}

struct ReplayFrame<'a> {
    frame: u32,
    // (u8 storm_player, u8 command[...]) pairs repeated.
    // (Command length must be known from the data)
    commands: &'a [u8],
}

fn replay_next_frame(input: &[u8]) -> Option<(ReplayFrame<'_>, &[u8])> {
    let &commands_len = input.get(4)?;
    let frame = LittleEndian::read_u32(input.get(..4)?);
    let rest = input.get(5..)?;
    let commands = rest.get(..commands_len as usize)?;
    let rest = rest.get(commands_len as usize..)?;
    Some((ReplayFrame { frame, commands }, rest))
}

impl<'a> ReplayFrame<'a> {
    pub fn next_command(&mut self, command_lengths: &[u32]) -> Option<(StormPlayerId, &'a [u8])> {
        let player = StormPlayerId(*self.commands.first()?);
        let data = self.commands.get(1..)?;
        let length = bw::commands::command_length(data, command_lengths)?;
        let command = data.get(..length)?;
        let rest = data.get(length..)?;
        self.commands = rest;
        Some((player, command))
    }
}

/// Bw impl is expected to hook the point before init_unit_data and call this.
/// (It happens to be easy function for SC:R analysis to find and in a nice
/// spot to inject game init hooks for things that require initialization to
/// have progressed a bit but not too much)
pub unsafe fn before_init_unit_data(bw: &BwScr) {
    unsafe {
        let game = bw.game();
        if let Some(ext) = sbat_replay_data() {
            // This makes team game replays work.
            // This hook is unfortunately after the game has calculated
            // max supply for team games (It can be over 200), so we'll have to fix
            // those as well.
            //
            // (I don't think we have a better way to check for team game replay right now
            // other than just assuming that non-team games have main players as [0, 0, 0, 0])
            if ext.team_game_main_players != [0, 0, 0, 0] {
                (*game).team_game_main_player = ext.team_game_main_players;
                (*game).starting_races = ext.starting_races;
                let num_teams = (*bw.game_data()).game_template.num_teams;
                let max_supplies = team_game_max_supplies(
                    num_teams,
                    ext.team_game_main_players,
                    ext.starting_races,
                );
                for (race_supplies, max) in (*game).supplies.iter_mut().zip(max_supplies) {
                    race_supplies.max = max;
                }
            }
        }
    }
}

/// Team game max supplies (twice the displayed value), indexed `[race][player]` like
/// `Game::supplies[race].max`, as BW's own team game init sets them: each team's main player gets
/// 400 per team slot holding that race, and at least 400. Every other player gets 0.
///
/// `num_teams` is the game template's team count (2-4), which fixes the slots per team. It can't be
/// inferred from `main_players`, which holds 0xff for every team that had no players, wherever it
/// is. BW counts a race by comparing each slot's `starting_races` entry against Zerg, Terran and
/// Protoss in turn, so a slot holding anything else counts toward none of them.
fn team_game_max_supplies(
    num_teams: u8,
    main_players: [u8; 4],
    starting_races: [u8; 0xc],
) -> [[u32; 0xc]; 3] {
    let players_per_team = match num_teams {
        2 => 4,
        3 => 3,
        4 => 2,
        _ => 0,
    };
    let mut supplies = [[0; 0xc]; 3];
    for (team, &main_player) in main_players.iter().enumerate() {
        if main_player == 0xff || players_per_team == 0 {
            continue;
        }
        let first_pos = team * players_per_team;
        // The third team of a 3-team game has only two slots; BW counts its first slot again in
        // place of the missing third.
        let team_races = (first_pos..first_pos + players_per_team)
            .filter_map(|pos| starting_races.get(if pos < 8 { pos } else { first_pos }));
        for (race, race_supplies) in supplies.iter_mut().enumerate() {
            let count = team_races
                .clone()
                .filter(|&&r| usize::from(r) == race)
                .count() as u32;
            if let Some(max) = race_supplies.get_mut(usize::from(main_player)) {
                *max = count.max(1) * 400;
            }
        }
    }
    supplies
}

/// How many buildings of `unit`'s kind stand on its spot, itself among them, out of
/// `active_units`. `None` for anything that is not a landed building, and for one standing alone.
///
/// A building counts toward the stack if it covers this one's center, so a stack need not be
/// perfectly aligned. Every mineral field counts as the same kind, which matters on fastest maps.
pub fn stacked_building_count(unit: Unit, active_units: impl Iterator<Item = Unit>) -> Option<u32> {
    fn normalize_id(id: UnitId) -> UnitId {
        use bw_dat::unit;
        match id {
            unit::MINERAL_FIELD_2 | unit::MINERAL_FIELD_3 => unit::MINERAL_FIELD_1,
            x => x,
        }
    }

    if !unit.is_landed_building() {
        return None;
    }
    let pos = unit.position();
    let id = normalize_id(unit.id());
    // Doing a loop like this through every active unit is definitely worse
    // than using some position searching structure, but building that structure
    // would still require looping through the units once.
    // If we have such structure in future for some other code it should be used
    // here too though.
    let count = active_units
        .filter(|other| {
            normalize_id(other.id()) == id && other.collision_rect().contains_point(&pos)
        })
        .count() as u32;
    (count > 1).then_some(count)
}

/// The text last written in place of a status screen's rank, so the next update can tell its own
/// text from the game's.
static STACKED_STATUS_TEXT: Mutex<String> = Mutex::new(String::new());

pub unsafe fn after_status_screen_update(bw: &BwScr, status_screen: Dialog, unit: Unit) {
    unsafe {
        let Some(count) = stacked_building_count(unit, bw.active_units()) else {
            return;
        };
        // Show the text at where unit rank/status is usually, as long as it hasn't
        // been used.
        let Some(rank_status) = status_screen.child_by_id(-20) else {
            return;
        };
        let mut last_written = STACKED_STATUS_TEXT.lock().unwrap();
        let existing_text = rank_status.string();
        if rank_status.is_hidden()
            || existing_text.is_empty()
            || (!last_written.is_empty() && existing_text == *last_written)
        {
            let text = overlay_ui::tr!("console.stacked", "Stacked ({{count}})", count = count);
            rank_status.set_string(text.as_bytes());
            rank_status.show();
            *last_written = text;
        }
    }
}

/// Environment variable that overrides the game logic version every game and replay runs with, so
/// a logic fix can be tried on replays recorded before it existed (or a game run without one).
/// Debug builds only: a release build must always agree with the other players and the replay.
#[cfg(debug_assertions)]
const GAME_LOGIC_VERSION_ENV_VAR: &str = "SB_GAME_LOGIC_VERSION";

#[cfg(debug_assertions)]
fn forced_game_logic_version() -> Option<u16> {
    static FORCED: OnceLock<Option<u16>> = OnceLock::new();
    *FORCED.get_or_init(|| {
        let value = std::env::var(GAME_LOGIC_VERSION_ENV_VAR).ok()?;
        match value.parse() {
            Ok(version) => {
                warn!("{GAME_LOGIC_VERSION_ENV_VAR}: forcing game logic version {version}");
                Some(version)
            }
            Err(_) => {
                error!("{GAME_LOGIC_VERSION_ENV_VAR}={value:?} is not a version; ignoring it");
                None
            }
        }
    })
}

fn sb_game_logic_version() -> u16 {
    #[cfg(debug_assertions)]
    if let Some(version) = forced_game_logic_version() {
        return version;
    }
    if is_replay() {
        sbat_replay_data()
            .map(|x| x.game_logic_version)
            .unwrap_or(0)
    } else {
        replay::GAME_LOGIC_VERSION
    }
}

/// The [`LogicFix::disable_bit`]s of the fixes this game or replay plays without.
pub fn disabled_logic_fixes() -> u32 {
    if is_replay() {
        sbat_replay_data()
            .map(|x| x.disabled_logic_fixes)
            .unwrap_or(0)
    } else if setup_info().is_some_and(|x| x.starcraft_compatible_replays == Some(true)) {
        LogicFix::starcraft_compatible_mask()
    } else {
        0
    }
}

/// Whether this game or replay applies `fix`: its game logic version has the fix, and the game
/// wasn't played without it.
pub fn logic_fix_active(fix: LogicFix) -> bool {
    sb_game_logic_version() >= fix.introduced_in()
        && fix
            .disable_bit()
            .is_none_or(|bit| disabled_logic_fixes() & bit == 0)
}

pub unsafe fn order_harvest_gas(
    bw: &BwScr,
    unit: *mut bw::Unit,
    orig: unsafe extern "C" fn(*mut bw::Unit),
) {
    // Fix a rare issue where the worker won't not be able to exit a gas building
    // if it managed to enter it while on unwalkable terrain.
    //
    // This should be very rare as BW doesn't usually let ground units to move on unwalkable
    // terrain.
    if logic_fix_active(LogicFix::GasWorkerUnwalkableExit)
        && let Some(unit) = Unit::from_ptr(unit)
    {
        // Check if unit is about to try exiting gas building on this step.
        if unit.order_state() == 5 && (**unit).order_timer == 0 {
            let game = bw_dat::Game::from_ptr(bw.game());
            let pathing = bw.pathing();
            let pos = unit.position();
            if pathing::is_at_unwalkable_region(pathing, &pos) {
                debug!(
                    "Fixing gas worker position at {}, {}, during step {}",
                    pos.x,
                    pos.y,
                    game.frame_count(),
                );
                if let Some(new_pos) = find_walkable_position_for_gas_worker(game, pathing, unit) {
                    debug!("Moved gas worker to {}, {}", new_pos.x, new_pos.y);
                    bw.move_unit(unit, &new_pos);
                }
            }
        }
    }
    orig(unit)
}

/// Hook for the check of whether `player` can afford a unit, which also records what the unit
/// costs for whatever spends or reserves those resources next.
///
/// The AI's committed-cost walk asks this about every worker in a building order, by the unit
/// the worker has queued. A worker that has placed its building but not yet left the order has
/// the "None" id queued, and costs for that id are read one past the end of units.dat's cost
/// arrays. The 64-bit build has zero padding there; the 32-bit build has the next array's first
/// entries, so it charges the Marine's build time as gas, and the AI then spends differently
/// than it would on 64-bit. The "None" id is answered here the way the 64-bit build answers it:
/// free, needing no supply.
pub unsafe fn check_unit_resources_and_supply(
    bw: &BwScr,
    player: u32,
    unit_id: u32,
    check_supply: u32,
    show_error: u32,
    orig: unsafe extern "C" fn(u32, u32, u32, u32) -> u32,
) -> u32 {
    unsafe {
        let free = (unit_id as u16 == bw_dat::unit::NONE.0
            && logic_fix_active(LogicFix::NoneUnitCostMatches64Bit))
        .then(|| bw.check_free_unit_resources(player as u8, check_supply != 0, show_error))
        .flatten();
        free.unwrap_or_else(|| orig(player, unit_id, check_supply, show_error))
    }
}

/// Hook for the two checks a player's command passes for each unit before the unit is given an
/// order or made to use a tech (`check_order_requirements`, `check_tech_use_requirements`):
/// `(order or tech id, player, unit) -> 1 if allowed`.
///
/// A larva, Hydralisk or Mutalisk told to morph is charged for the morph as the command is
/// handled, but only becomes an egg or cocoon, which both checks refuse everything, once its morph
/// order first runs. Until then BW lets another order take the morph order's place, and the
/// minerals and gas are gone with nothing made and nothing left to cancel. That takes an order
/// handled in the same turn as the morph command (or in any turn before the game is unpaused), or
/// for a Hydralisk whose morph order waits behind an attack animation or unburrowing, an order
/// given in the frames it waits; a second morph command there is charged again. Such a unit is
/// refused here the way its egg would be, so the morph it paid for goes ahead.
pub unsafe fn check_command_requirements(
    id: u32,
    player: u32,
    unit: *mut bw::Unit,
    orig: unsafe extern "C" fn(u32, u32, *mut bw::Unit) -> u32,
) -> u32 {
    unsafe {
        let allowed = orig(id, player, unit);
        if allowed == 1
            && logic_fix_active(LogicFix::UnstartedMorphRefusesOrders)
            && has_paid_unstarted_morph(unit)
        {
            0
        } else {
            allowed
        }
    }
}

/// Whether `unit` is a larva, Hydralisk or Mutalisk that has been charged for a morph which
/// hasn't started: the morph order is its current order and has yet to run, or still waits in its
/// order queue. The morph order is what tells this apart from a unit that merely kept the build
/// queue entry of a morph it has already lost.
unsafe fn has_paid_unstarted_morph(unit: *mut bw::Unit) -> bool {
    use bw_dat::unit::{HYDRALISK, LARVA, MUTALISK, NONE};

    const COMPLETED: u32 = 0x1;
    let morph = bw_dat::order::UNIT_MORPH.0;
    unsafe {
        let unit = &*unit;
        let id = UnitId(unit.unit_id);
        if !(id == LARVA || id == HYDRALISK || id == MUTALISK) || unit.flags & COMPLETED == 0 {
            return false;
        }
        let paid_for = unit
            .build_queue
            .get(unit.current_build_slot as usize)
            .is_some_and(|&queued| queued != NONE.0);
        if !paid_for {
            return false;
        }
        if unit.order == morph {
            return unit.order_state == 0;
        }
        let mut queued = unit.order_queue_begin;
        while let Some(order) = queued.as_ref() {
            if order.order_id == morph {
                return true;
            }
            queued = order.next;
        }
        false
    }
}

/// Hook for the function that hands a command's handler the units of the commanding player's
/// selection one at a time: `() -> the next unit, or null after the last`.
///
/// The first slot of a selection can hold a unit of any player. Such a unit is passed over here,
/// so a handler is only ever given units of the player whose command it is handling.
pub unsafe fn next_command_selected_unit(
    command_user: u32,
    orig: unsafe extern "C" fn() -> *mut bw::Unit,
) -> *mut bw::Unit {
    unsafe {
        loop {
            let unit = orig();
            let passed_over = !unit.is_null()
                && u32::from((*unit).player) != command_user
                && logic_fix_active(LogicFix::CommandsReachOnlyOwnedUnits);
            if !passed_over {
                return unit;
            }
        }
    }
}

/// Hook for the order that gives a harvesting worker its unit collision back
/// (`RESET_COLLISION_HARVESTER`).
///
/// Harvest orders let a worker pass through other units, and the first one to do so puts this
/// order at the front of the worker's queue. When this order runs and finds another harvest order
/// queued next, BW keeps the worker uncollided for it and queues this order again, but at the end
/// of the queue. Any other orders queued behind that harvest order then run before it, with the
/// worker still passing through units: a group of workers stacked by harvesting, then given a
/// queued click on a vespene geyser (which ends at once without a refinery) and a queued
/// attack-move, moves and fights as a single stack that walks through anything blocking it. So
/// once a non-harvest order is queued, the requeued order is moved to the front of the queue,
/// where harvest orders put it, and runs as soon as the harvest order it waited for ends.
pub unsafe fn order_reset_collision_harvester(
    unit: *mut bw::Unit,
    orig: unsafe extern "C" fn(*mut bw::Unit),
) {
    unsafe {
        let queue = bw::list::LinkedList {
            start: &raw mut (*unit).order_queue_begin,
            end: &raw mut (*unit).order_queue_end,
        };
        let requeues = logic_fix_active(LogicFix::HarvestCollisionRestore)
            && (*queue.start)
                .as_ref()
                .is_some_and(|next| is_uncollided_harvest_order(next.order_id));
        orig(unit);
        if !requeues {
            return;
        }
        let Some(requeued) = queue
            .last()
            .filter(|&order| (*order).order_id == bw_dat::order::RESET_COLLISION_HARVESTER.0)
        else {
            return;
        };
        let mut first_other = *queue.start;
        while is_uncollided_harvest_order((*first_other).order_id) {
            first_other = (*first_other).next;
        }
        if first_other != requeued {
            queue.remove(requeued);
            queue.add(requeued);
        }
    }
}

/// Hook for starting a unit's next queued order; see [`restart_stalled_walk`].
pub unsafe fn do_next_queued_order(unit: *mut bw::Unit, orig: unsafe extern "C" fn(*mut bw::Unit)) {
    unsafe {
        orig(unit);
        restart_stalled_walk(unit);
    }
}

/// Hook for the order a unit attacks another unit with; see [`restart_stalled_walk`].
pub unsafe fn order_attack_unit(unit: *mut bw::Unit, orig: unsafe extern "C" fn(*mut bw::Unit)) {
    unsafe {
        orig(unit);
        restart_stalled_walk(unit);
    }
}

/// Lets a unit that was told to move while stalled by an attack start walking.
///
/// Most ground units only move while their Walking animation runs, since its iscript is what gives
/// them speed, and that animation is only started when a flingy goes from not moving to moving.
/// An attack order whose target is already in range when it starts attacks without stopping the
/// unit first, leaving it flagged as moving while the attack animation holds it in place; the
/// order only stops it on its next step, several frames later. If the unit is given somewhere to
/// go before that stop, either by a new order or by the attack order chasing a target that left
/// its range, the flag is still set, so the movement never counts as a start, the Walking
/// animation never runs, and the unit stands still until something clears the flag (a Stop, or a
/// path that has it turn around first).
///
/// Called after the two places that hand such a unit a destination: if it is flagged as moving
/// towards somewhere it isn't while showing one of its attack animations, yet no longer attacking,
/// the flag is cleared so its next movement starts like any other. Units that are walking, still
/// attacking, stopped in place, or held still by anything other than an attack are untouched; one
/// whose chase begins mid-attack is caught on the attack order's next step after the attack ends.
unsafe fn restart_stalled_walk(unit: *mut bw::Unit) {
    unsafe {
        const MOVING: u8 = 0x2;
        const ATTACK_ANIMATION: u8 = 0x8;
        const ISCRIPT_CONTROLLED_MOVEMENT: u8 = 2;
        if !logic_fix_active(LogicFix::RestartStalledWalk) || (*unit).order == bw_dat::order::DIE.0
        {
            return;
        }
        let flingy = &raw mut (*unit).flingy;
        if (*flingy).movement_type != ISCRIPT_CONTROLLED_MOVEMENT
            || (*flingy).flingy_flags & (MOVING | ATTACK_ANIMATION) != MOVING
            || (*flingy).move_target.pos == (*flingy).position
        {
            return;
        }
        // Ground and air attack animations: their start, repeat, and the return to idle that cutting
        // one short plays.
        let stalled_by_attack = Unit::from_ptr(unit)
            .and_then(|unit| unit.sprite())
            .and_then(|sprite| sprite.main_image())
            .is_some_and(|image| matches!((**image).iscript.animation, 2 | 3 | 5 | 6 | 8 | 9));
        if stalled_by_attack {
            (*flingy).flingy_flags &= !MOVING;
        }
    }
}

/// Whether `RESET_COLLISION_HARVESTER` keeps a worker uncollided for `order` when it is queued
/// next: the orders that move to, wait at, or work a resource. Returning cargo isn't one of them.
fn is_uncollided_harvest_order(order: u8) -> bool {
    matches!(order, 0x4f | 0x51..=0x53 | 0x55..=0x59)
}

fn find_walkable_position_for_gas_worker(
    game: bw_dat::Game,
    pathing: *mut bw::Pathing,
    unit: Unit,
) -> Option<bw::Point> {
    // Note: Using gas position as a starting point.
    // Moving the worker on top of gas building is fine, BW's unit placement algorithm
    // will find an empty spot from there as long as the starting position is walkable.
    let pos = unit.target()?.position();

    // BW tile walkability is in 8x8 pixel tile precision. Gas buildings are 128x64 pixels large,
    // and their position should be in middle at (64, 32), so searching [-72, +72] x range,
    // [-40, 40] y range should cover every possible tile at gas, and one tile around
    // them, in case the gas is entirely at unwalkable terrain.
    //
    // (This offset list was sorted to place x = 72 and y = 40 offsets last, and after than that
    // sorted by distance from (0, 0).
    #[rustfmt::skip]
    static SEARCH_OFFSETS: &[(i16, i16)] = &[
        (0, 0), (-8, 0), (0, -8), (0, 8), (8, 0), (-8, -8), (-8, 8), (8, -8), (8, 8), (-16, 0),
        (0, -16), (0, 16), (16, 0), (-16, -8), (-16, 8), (-8, -16), (-8, 16), (8, -16), (8, 16),
        (16, -8), (16, 8), (-16, -16), (-16, 16), (16, -16), (16, 16), (-24, 0), (0, -24), (0, 24),
        (24, 0), (-24, -8), (-24, 8), (-8, -24), (-8, 24), (8, -24), (8, 24), (24, -8), (24, 8),
        (-24, -16), (-24, 16), (-16, -24), (-16, 24), (16, -24), (16, 24), (24, -16), (24, 16),
        (-32, 0), (0, -32), (0, 32), (32, 0), (-32, -8), (-32, 8), (-8, -32), (-8, 32), (8, -32),
        (8, 32), (32, -8), (32, 8), (-24, -24), (-24, 24), (24, -24), (24, 24), (-32, -16),
        (-32, 16), (-16, -32), (-16, 32), (16, -32), (16, 32), (32, -16), (32, 16), (-40, 0),
        (-32, -24), (-32, 24), (-24, -32), (-24, 32), (24, -32), (24, 32), (32, -24), (32, 24),
        (40, 0), (-40, -8), (-40, 8), (40, -8), (40, 8), (-40, -16), (-40, 16), (40, -16),
        (40, 16), (-32, -32), (-32, 32), (32, -32), (32, 32), (-40, -24), (-40, 24), (40, -24),
        (40, 24), (-48, 0), (48, 0), (-48, -8), (-48, 8), (48, -8), (48, 8), (-48, -16), (-48, 16),
        (48, -16), (48, 16), (-40, -32), (-40, 32), (40, -32), (40, 32), (-48, -24), (-48, 24),
        (48, -24), (48, 24), (-56, 0), (56, 0), (-56, -8), (-56, 8), (56, -8), (56, 8), (-48, -32),
        (-48, 32), (48, -32), (48, 32), (-56, -16), (-56, 16), (56, -16), (56, 16), (-56, -24),
        (-56, 24), (56, -24), (56, 24), (-64, 0), (64, 0), (-64, -8), (-64, 8), (-56, -32),
        (-56, 32), (56, -32), (56, 32), (64, -8), (64, 8), (-64, -16), (-64, 16), (64, -16),
        (64, 16), (-64, -24), (-64, 24), (64, -24), (64, 24), (-64, -32), (-64, 32), (64, -32),
        (64, 32),

        (0, -40), (0, 40), (-8, -40), (-8, 40), (8, -40), (8, 40), (-16, -40), (-16, 40),
        (16, -40), (16, 40), (-24, -40), (-24, 40), (24, -40), (24, 40), (-32, -40), (-32, 40),
        (32, -40), (32, 40), (-40, -40), (-40, 40), (40, -40), (40, 40), (-48, -40), (-48, 40),
        (48, -40), (48, 40), (-56, -40), (-56, 40), (56, -40), (56, 40), (-72, 0), (72, 0),
        (-72, -8), (-72, 8), (72, -8), (72, 8), (-72, -16), (-72, 16), (72, -16), (72, 16),
        (-64, -40), (-64, 40), (64, -40), (64, 40), (-72, -24), (-72, 24), (72, -24), (72, 24),
        (-72, -32), (-72, 32), (72, -32), (72, 32), (-72, -40), (-72, 40), (72, -40), (72, 40)
    ];
    SEARCH_OFFSETS.iter().find_map(|offset| {
        let pos = bw::Point {
            x: pos.x.checked_add(offset.0)?,
            y: pos.y.checked_add(offset.1)?,
        };
        if pathing::is_outside_map_coords(game, &pos) {
            return None;
        }
        if pathing::is_at_unwalkable_region(pathing, &pos) {
            return None;
        }
        Some(pos)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const ZERG: u8 = 0;
    const TERRAN: u8 = 1;
    const PROTOSS: u8 = 2;

    #[test]
    fn team_game_max_supplies_go_to_main_players() {
        // Two teams of up to 4: players 0 and 1 (Zerg, Zerg) under main player 0, players 4
        // and 5 (Terran, Protoss) under main player 4. Each team's other two slots are empty.
        let mut races = [7u8; 0xc];
        races[..2].copy_from_slice(&[ZERG, ZERG]);
        races[4..6].copy_from_slice(&[TERRAN, PROTOSS]);
        let supplies = team_game_max_supplies(2, [0, 4, 0xff, 0xff], races);
        assert_eq!(supplies[ZERG as usize][0], 800);
        assert_eq!(supplies[TERRAN as usize][0], 400);
        assert_eq!(supplies[PROTOSS as usize][0], 400);
        assert_eq!(supplies[ZERG as usize][4], 400);
        assert_eq!(supplies[TERRAN as usize][4], 400);
        assert_eq!(supplies[PROTOSS as usize][4], 400);
        for (race, race_supplies) in supplies.iter().enumerate() {
            for player in [1, 2, 3, 5, 6, 7] {
                assert_eq!(race_supplies[player], 0, "race {race} player {player}");
            }
        }
    }

    #[test]
    fn team_game_max_supplies_count_only_playable_races() {
        // Slot races outside Zerg/Terran/Protoss count toward no race, the way BW counts them.
        let mut races = [193u8; 0xc];
        races[0] = TERRAN;
        let supplies = team_game_max_supplies(2, [0, 4, 0xff, 0xff], races);
        assert_eq!(supplies[TERRAN as usize][0], 400);
        assert_eq!(supplies[ZERG as usize][4], 400);
    }

    #[test]
    fn team_game_max_supplies_count_third_team_first_slot_twice() {
        // 3 teams of 3: the third team only has slots 6 and 7, and BW counts slot 6 again.
        let mut races = [7u8; 0xc];
        races[6..8].copy_from_slice(&[PROTOSS, ZERG]);
        let supplies = team_game_max_supplies(3, [0, 3, 6, 0xff], races);
        assert_eq!(supplies[PROTOSS as usize][6], 800);
        assert_eq!(supplies[ZERG as usize][6], 400);
    }

    #[test]
    fn team_game_max_supplies_use_template_team_count_with_empty_teams() {
        // 4 teams of 2 where only the first two teams had players (recorded from a real game):
        // main players [3, 0, ff, ff], slots P,T | Z,Z | T,P | T,P.
        let races = [
            PROTOSS, TERRAN, ZERG, ZERG, TERRAN, PROTOSS, TERRAN, PROTOSS, 0, 0, 0, 0,
        ];
        let supplies = team_game_max_supplies(4, [3, 0, 0xff, 0xff], races);
        assert_eq!(supplies.map(|race| race[3]), [400, 400, 400]);
        assert_eq!(supplies.map(|race| race[0]), [800, 400, 400]);
        // An empty team in the middle is skipped without shifting the teams after it.
        let supplies = team_game_max_supplies(4, [3, 0xff, 5, 0xff], races);
        assert_eq!(supplies.map(|race| race[5]), [400, 400, 400]);
        assert_eq!(supplies.map(|race| race[0]), [0, 0, 0]);
    }

    #[test]
    fn team_game_max_supplies_skip_out_of_range_main_players() {
        let supplies = team_game_max_supplies(2, [0, 200, 0xff, 0xff], [ZERG; 0xc]);
        assert_eq!(supplies[ZERG as usize][0], 1600);
        assert!(supplies.iter().flatten().filter(|&&max| max != 0).count() == 3);
    }

    const IDLE_ORDER: u8 = 0x4d;
    const ATTACK_ORDER: u8 = 0xa;
    const DRONE: u16 = 0x29;
    const LURKER: u16 = 0x67;

    /// A completed unit of `id` with an empty build queue and no orders queued.
    fn completed_unit(id: UnitId, order: u8) -> bw::Unit {
        let mut unit: bw::Unit = unsafe { std::mem::zeroed() };
        unit.unit_id = id.0;
        unit.flags = 0x1;
        unit.order = order;
        unit.build_queue = [bw_dat::unit::NONE.0; 5];
        unit
    }

    fn queued_order(order_id: u8) -> bw::Order {
        let mut order: bw::Order = unsafe { std::mem::zeroed() };
        order.order_id = order_id;
        order
    }

    #[test]
    fn a_paid_morph_that_has_not_run_is_unstarted() {
        let morph = bw_dat::order::UNIT_MORPH.0;
        let mut larva = completed_unit(bw_dat::unit::LARVA, morph);
        larva.build_queue[0] = DRONE;
        assert!(unsafe { has_paid_unstarted_morph(&mut larva) });

        // The morph order's first step leaves this state behind and clears the completed flag.
        larva.order_state = 1;
        assert!(!unsafe { has_paid_unstarted_morph(&mut larva) });
        larva.order_state = 0;
        larva.flags = 0;
        assert!(!unsafe { has_paid_unstarted_morph(&mut larva) });
    }

    #[test]
    fn a_paid_morph_waiting_in_the_order_queue_is_unstarted() {
        let morph = bw_dat::order::UNIT_MORPH.0;
        let mut after_morph = queued_order(IDLE_ORDER);
        let mut morph_order = queued_order(morph);
        morph_order.next = &mut after_morph;
        let mut before_morph = queued_order(IDLE_ORDER);
        before_morph.next = &mut morph_order;

        let mut hydralisk = completed_unit(bw_dat::unit::HYDRALISK, ATTACK_ORDER);
        hydralisk.build_queue[0] = LURKER;
        hydralisk.order_queue_begin = &mut before_morph;
        assert!(unsafe { has_paid_unstarted_morph(&mut hydralisk) });

        hydralisk.order_queue_begin = &mut after_morph;
        assert!(!unsafe { has_paid_unstarted_morph(&mut hydralisk) });
    }

    #[test]
    fn a_unit_without_a_pending_morph_order_takes_orders() {
        let morph = bw_dat::order::UNIT_MORPH.0;
        // The build queue entry of a morph that was lost, with no morph order left to wait for.
        let mut larva = completed_unit(bw_dat::unit::LARVA, IDLE_ORDER);
        larva.build_queue[0] = DRONE;
        assert!(!unsafe { has_paid_unstarted_morph(&mut larva) });

        // The entry the morph order reads is the current slot's.
        let mut mutalisk = completed_unit(bw_dat::unit::MUTALISK, morph);
        mutalisk.build_queue[0] = DRONE;
        mutalisk.current_build_slot = 1;
        assert!(!unsafe { has_paid_unstarted_morph(&mut mutalisk) });

        let mut drone = completed_unit(UnitId(DRONE), morph);
        drone.build_queue[0] = DRONE;
        assert!(!unsafe { has_paid_unstarted_morph(&mut drone) });
    }
}
