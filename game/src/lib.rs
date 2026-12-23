#![recursion_limit = "1024"] // Required for futures::select
#![allow(
    clippy::assign_op_pattern,
    clippy::bool_assert_comparison,
    clippy::manual_range_patterns,
    clippy::missing_safety_doc,
    // Mostly complains about int -> fnptr casts that rust requires transmute for,
    // if those could be ignored this lint may be worth having active.
    clippy::missing_transmute_annotations,
    clippy::needless_borrows_for_generic_args, // Will be fixed to be worth using in Rust 1.80?
    clippy::single_element_loop,
    clippy::too_many_arguments
)]
#![allow(unsafe_op_in_unsafe_fn)]

#[macro_use]
extern crate log;
#[macro_use]
extern crate whack;
extern crate core;

use std::fs::File;
use std::io;
use std::mem;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use crate::app_messages::ReplaySaved;
use crate::app_messages::SetUserBlocked;
use crate::app_messages::WindowMove;
use crate::forge::TRACK_WINDOW_POS;
use lazy_static::lazy_static;
use libc::c_void;
use parking_lot::Mutex;
use tokio_debouncer::DebounceMode;
use tokio_debouncer::Debouncer;
use winapi::um::processthreadsapi::{GetCurrentProcess, GetCurrentProcessId, TerminateProcess};
use winapi::um::winnt::EXCEPTION_POINTERS;

use crate::game_state::GameStateMessage;
use crate::game_thread::GameThreadMessage;

#[macro_use]
mod hook_macro;

mod app_messages;
mod app_socket;
mod bw;
mod bw_scr;
mod cancel_token;
mod companion;
mod crash_dump;
#[cfg(debug_assertions)]
mod debug_control;
mod dxgi;
mod first_person;
#[cfg(debug_assertions)]
mod forced_crash;
#[cfg(debug_assertions)]
mod forced_device_loss;
mod forge;
mod frame_pacing;
mod frame_timing;
mod game_state;
mod game_thread;
mod graphics_device;
#[cfg(debug_assertions)]
mod group_recall_probe;
#[cfg(debug_assertions)]
mod hotkey_order_probe;
mod http;
mod http_proxy;
#[cfg(debug_assertions)]
mod input_latency_probe;
mod log_writer;
mod machine_info;
mod netcode_v2;
mod offline_cookie;
mod recurse_checked_mutex;
mod remembered_buildings;
mod replay;
mod replay_name;
mod replay_seek;
mod rollback;
#[cfg(debug_assertions)]
mod rollback_bench;
#[cfg(debug_assertions)]
mod rollback_harness;
mod rollback_live;
#[cfg(debug_assertions)]
mod rollback_probe;
#[cfg(debug_assertions)]
mod rollback_soak;
mod sandbox_levels;
mod sandbox_scenario;
mod scr_stdout;
mod snp;
mod stall_watch;
mod startup_trace;
mod sync;
mod team_colors;
mod thread_stack;
mod windows;

#[cfg(debug_assertions)]
const WAIT_DEBUGGER: bool = false;

/// How many lines the log file may hold when a launch opens it before it's cut down.
///
/// A bug report carries this file alone, so its length is how many launches back a report can see:
/// a game logs several hundred lines, more the longer it runs.
const LOG_LINE_LIMIT: usize = 20_000;
/// How many of its newest lines a log file over [`LOG_LINE_LIMIT`] is cut down to.
const LOG_LINES_KEPT: usize = 10_000;
/// The most of a log file's end that is read to trim it. Anything before that is dropped
/// unread, so a file that grew absurdly large isn't read into memory whole.
const LOG_TRIM_READ_LIMIT: u64 = 64 * 1024 * 1024;

/// The part of `data` holding its newest `keep` lines, if it has more than `limit` of them.
///
/// Lines are counted by their newline bytes, so text that isn't valid UTF-8 (a write a crash cut
/// short, say) counts like any other.
fn newest_lines(data: &[u8], limit: usize, keep: usize) -> Option<&[u8]> {
    let line_count = data.iter().filter(|&&byte| byte == b'\n').count();
    if line_count <= limit {
        return None;
    }
    let dropped = line_count - keep;
    let (last_dropped_newline, _) = data
        .iter()
        .enumerate()
        .filter(|&(_, &byte)| byte == b'\n')
        .nth(dropped.checked_sub(1)?)?;
    Some(&data[last_dropped_newline + 1..])
}

/// Cuts a log file down to its newest `truncate_to` lines once it holds more than `limit`, and
/// leaves it positioned at its end.
///
/// The kept lines are written over the start of the file before it's shortened, so a process
/// killed partway through leaves a garbled log rather than an empty one.
fn remove_lines(file: &mut File, limit: usize, truncate_to: usize) -> io::Result<()> {
    use io::{Read, Seek, SeekFrom, Write};

    assert!(limit >= truncate_to);
    let len = file.seek(SeekFrom::End(0))?;
    let read_from = len.saturating_sub(LOG_TRIM_READ_LIMIT);
    file.seek(SeekFrom::Start(read_from))?;
    let mut data = Vec::new();
    file.read_to_end(&mut data)?;
    // A file too large to have been read whole keeps no more than what was read.
    let kept =
        newest_lines(&data, limit, truncate_to).or_else(|| (read_from != 0).then_some(&data[..]));
    if let Some(kept) = kept {
        file.seek(SeekFrom::Start(0))?;
        file.write_all(kept)?;
        file.set_len(kept.len() as u64)?;
    }
    file.seek(SeekFrom::End(0))?;
    Ok(())
}

fn log_file() -> File {
    use std::io::Write;
    use std::os::windows::fs::OpenOptionsExt;

    let args = parse_args();
    let dir = args.user_data_path.join("logs");
    let mut options = std::fs::OpenOptions::new();
    let options = options.read(true).write(true).create(true).share_mode(1); // FILE_SHARE_READ
    for i in 0..20 {
        let filename = dir.join(format!("{}.{i}.log", args.log_name));
        if let Ok(mut file) = options.open(filename) {
            let result = remove_lines(&mut file, LOG_LINE_LIMIT, LOG_LINES_KEPT);
            // Add blank lines to make start of the session a bit clearer.
            let _ = write!(
                &mut file,
                "\n--------------------------------------------\n"
            );
            if let Err(e) = result {
                let _ = writeln!(&mut file, "Couldn't truncate lines: {e}");
            }
            return file;
        }
    }
    // Maybe shouldn't panic?
    panic!("Unable to start logging");
}

// Show panic message/backtrace and terminate process before reaching the default panic handling.
// This somewhat just mimics the default Rust panic handler, but logs the error and shows a
// message box instead of trying to print to stderr, which is going to not work properly in a
// Windows GUI program like BW.
fn panic_hook(info: &std::panic::PanicHookInfo) {
    use std::fmt::Write;

    static ALREADY_PANICKING: AtomicBool = AtomicBool::new(false);

    fn backtrace() -> String {
        std::backtrace::Backtrace::force_capture().to_string()
    }

    let already_panicking = ALREADY_PANICKING.swap(true, Ordering::Relaxed);
    if already_panicking {
        // Another thread is already panicking. This may either mean that
        // a) Two threads happened to panic simultaneously
        // or
        // b) the minidump thread started below panicked.
        // Wait a bit in case this is case a), and if the process is still alive,
        // log this panic and abort (Without writing minidump so that we don't get
        // recursive case `b`s)
        std::thread::sleep(std::time::Duration::from_millis(5000));
        debug!("Another thread panicked after the first panic:");
        return;
    }

    let mut msg = String::new();
    let location = match info.location() {
        Some(s) => format!("{}:{}", s.file(), s.line()),
        None => "unknown location".to_string(),
    };
    writeln!(msg, "Panic at {location}").unwrap();
    let payload = info.payload();
    let panic_msg = match payload.downcast_ref::<&str>() {
        Some(s) => s,
        None => match payload.downcast_ref::<String>() {
            Some(s) => &s[..],
            None => "(???)",
        },
    };
    writeln!(msg, "{panic_msg}").unwrap();
    // Backtrace will crash in RtlVirtualUnwind if trying to get it too early in process
    // initialization? Or maybe something is just broken with 64-bit backtraces in general..
    if cfg!(debug_assertions) && PROCESS_INIT_HOOK_REACHED.load(Ordering::Relaxed) {
        write!(msg, "Backtrace:\n{}", backtrace()).unwrap();
    }
    error!("{msg}");
    if !already_panicking {
        // Write minidump in a separate thread so that this thread's stack will be accurate.
        let result = std::thread::spawn(move || unsafe {
            crash_dump::write_minidump_to_default_path(std::ptr::null_mut())
        })
        .join();
        match result {
            Ok(Ok(())) => (),
            Ok(Err(e)) => {
                error!("Unable to write minidump: {e}");
            }
            Err(_) => {
                // This should be unreachable, as this dll is being compiled to abort on panics
                error!("Minidump writing thread panicked");
            }
        }
    }
    windows::message_box(
        "Shieldbattery crash :(",
        &format!("{location}\n{panic_msg}\nPlease submit a bug report in the launcher."),
    );
    forge::mouse_speed::restore();
    unsafe {
        TerminateProcess(GetCurrentProcess(), 0x4230daef);
    }
}

/// Timestamp for a log line.
///
/// The formatter runs on whichever thread logs, including the loader's worker threads where
/// `thread_local!` access faults (see `windows::thread_has_tls`), so this can't use any. It also
/// mustn't go through the hooked `GetSystemTimePreciseAsFileTime`, which `chrono::Utc::now` would.
fn log_time() -> chrono::DateTime<chrono::Utc> {
    /// FILETIME of 1970-01-01 00:00:00 UTC.
    const UNIX_EPOCH_FILETIME: u64 = 116_444_736_000_000_000;
    let since_epoch = windows::precise_system_time().saturating_sub(UNIX_EPOCH_FILETIME);
    let secs = (since_epoch / 10_000_000) as i64;
    let nanos = (since_epoch % 10_000_000) as u32 * 100;
    chrono::DateTime::from_timestamp(secs, nanos).unwrap_or_default()
}

#[unsafe(no_mangle)]
#[allow(non_snake_case)]
pub extern "C" fn OnInject() {
    std::panic::set_hook(Box::new(panic_hook));
    unsafe {
        crash_dump::init_crash_handler();
    }
    windows::resolve_precise_system_time();
    let log_file = log_file();
    // The crash path writes to the log through its own duplicate of the handle, since the logger
    // itself can't be trusted from a crashing thread.
    let breadcrumb_file = log_file.try_clone();
    log_writer::init(log_file);
    let _ = fern::Dispatch::new()
        .format(|out, message, record| {
            out.finish(format_args!(
                "{}[{}:{}][{}] {}",
                log_time().format("[%Y-%m-%d][%H:%M:%S%.3f]"),
                record.file().unwrap_or(""),
                record.line().unwrap_or(0),
                record.level(),
                message
            ))
        })
        .level(log::LevelFilter::Debug)
        .level_for("tokio_reactor", log::LevelFilter::Warn) // Too spammy otherwise
        // QUIC transport internals (per-connection driver ticks etc.) flood the log at debug;
        // keep only warnings and above.
        .level_for("noq", log::LevelFilter::Warn)
        .level_for("noq_proto", log::LevelFilter::Warn)
        .level_for("noq_udp", log::LevelFilter::Warn)
        .chain(fern::Output::call(|record| log_writer::log(*record.args())))
        .apply();
    match breadcrumb_file {
        Ok(file) => crash_dump::set_breadcrumb_file(file),
        Err(e) => error!("Couldn't duplicate the log handle for crash breadcrumbs: {e}"),
    }
    startup_trace::init();
    // SC:R reports renderer failures only on stdout, so this has to happen before its CRT starts.
    scr_stdout::init();
    forge::mouse_speed::capture();

    let args = parse_args();
    let process_id = unsafe { GetCurrentProcessId() };
    // A single greppable marker at the top of each run. `<log_name>.0.log` is reused across a
    // session's successive launches (the file is line-trimmed, not truncated), so this is the
    // boundary that separates this run from the previous one's tail — grep to the last
    // `SESSION_START`. It also carries the build version, so a stale injected DLL is obvious here.
    info!(
        "[SESSION_START] version={} game_id={} pid={} (0x{:x}) log={}",
        env!("SHIELDBATTERY_VERSION"),
        args.game_id,
        process_id,
        process_id,
        args.log_name,
    );
    if args.launch_attempt > 1 {
        info!(
            "Launch attempt {} of game {}: the app launched it again after the previous process \
             exited with a crash code before connecting to the app",
            args.launch_attempt, args.game_id,
        );
    }
    // This runs on the game's main thread, which executes most of our hooks.
    crash_dump::reserve_exception_handler_stack();
    // Nothing here may start a thread; see `scr_init`.
    crash_dump::prepare_dump_thread();
    #[cfg(debug_assertions)]
    {
        spawn_oninject_threads_from_env();
        rollback_probe::init_from_env();
        rollback_harness::init_from_env();
        rollback_bench::init_from_env();
        rollback_soak::init_from_env();
        replay_seek::init_from_env();
        rollback_live::init_from_env();
    }

    frame_pacing::init_from_env();

    #[cfg(debug_assertions)]
    {
        frame_timing::init_from_env();
        input_latency_probe::init_from_env();
        hotkey_order_probe::init_from_env();
        group_recall_probe::init_from_env();
    }
    unsafe {
        let init_helper = load_init_helper().expect("Unable to load sb_init.dll");
        init_helper(scr_init, crash_dump::cdecl_crash_dump);
    }
    // Last, so that a crash it arms in place of the main thread's start sees that start as the
    // init helper left it.
    #[cfg(debug_assertions)]
    forced_crash::init_from_env();
}

/// `SB_ONINJECT_THREADS=<n>` starts n idle threads from `OnInject`, breaking the rule `scr_init`
/// states on purpose, to test how the game's startup copes with them.
#[cfg(debug_assertions)]
fn spawn_oninject_threads_from_env() {
    let Some(count) = std::env::var("SB_ONINJECT_THREADS")
        .ok()
        .and_then(|v| v.trim().parse::<u32>().ok())
    else {
        return;
    };
    info!("Starting {count} idle threads from OnInject (SB_ONINJECT_THREADS)");
    for _ in 0..count {
        let spawned = std::thread::Builder::new().spawn(|| {
            loop {
                std::thread::park();
            }
        });
        if let Err(e) = spawned {
            error!("Couldn't start an idle thread: {e}");
        }
    }
}

unsafe extern "C" fn scr_init(image: *mut u8) {
    startup_trace::finish();
    // The game's own startup doesn't tolerate other threads running alongside it, so this is the
    // earliest point at which the DLL can start any.
    crash_dump::start_dump_thread();
    log_writer::start_thread();
    scr_stdout::start_forwarding();
    companion::initialize(parse_args().server_port);
    #[cfg(debug_assertions)]
    if WAIT_DEBUGGER {
        debug!("Waiting for debugger");
        let start = std::time::Instant::now();
        unsafe {
            while winapi::um::debugapi::IsDebuggerPresent() == 0 {
                std::thread::sleep(std::time::Duration::from_millis(10));
                if start.elapsed().as_secs() > 100 {
                    std::process::exit(0);
                }
            }
        }
        debug!("Debugger ok");
    }

    debug!("SCR init");
    let bw = match bw_scr::BwScr::new() {
        Ok(o) => Box::leak(Box::new(o)),
        Err(bw_scr::BwInitError::AnalysisFail(e)) => {
            panic!("StarCraft version not supported: Couldn't find '{e}'");
        }
        Err(bw_scr::BwInitError::UnsupportedVersion(build)) => {
            panic!("StarCraft build {build} is not supported.");
        }
    };
    unsafe {
        bw.set_use_legacy_cursor_sizing(parse_args().use_legacy_cursor_sizing);
        bw.patch_game(image);
    }
    bw::set_bw_impl(bw);
    // After the analysis and patching above, which keep the main thread busy for a while without
    // anything counting its progress.
    stall_watch::start();
    initialize();
    machine_info::log_at_startup();
    unsafe {
        bw.post_async_init();
    }
    // SC:R sets up its renderer, swap chain included, once this returns. Watching for that swap
    // chain takes a DXGI factory, which another thread has been making since the settings arrived
    // and may not have finished.
    frame_pacing::wait_for_swap_chain_watch();
}

static SELF_HANDLE: AtomicUsize = AtomicUsize::new(0);
static PROCESS_INIT_HOOK_REACHED: AtomicBool = AtomicBool::new(false);

#[unsafe(no_mangle)]
#[allow(non_snake_case)]
pub unsafe extern "system" fn DllMain(
    instance: usize,
    ul_reason_for_call: u32,
    _reserved: *mut c_void,
) -> u32 {
    // DLL_PROCESS_ATTACH
    if ul_reason_for_call == 1 {
        SELF_HANDLE.store(instance, Ordering::Relaxed);
    }
    1
}

type InitHelperOnDone = unsafe extern "C" fn(*mut u8);
type InitHelperOnCrash = unsafe extern "C" fn(*mut EXCEPTION_POINTERS) -> !;
type InitHelperFn = unsafe extern "C" fn(InitHelperOnDone, InitHelperOnCrash);
unsafe fn load_init_helper() -> Result<InitHelperFn, io::Error> {
    let self_handle = SELF_HANDLE.load(Ordering::Relaxed);
    assert_ne!(self_handle, 0);
    let dll_filename = match cfg!(target_arch = "x86") {
        true => Path::new("sb_init.dll"),
        false => Path::new("sb_init_64.dll"),
    };
    let dll_path = windows::module_name(self_handle as *mut _)
        .and_then(|path| {
            Path::new(&path)
                .parent()
                .map(|path| path.join(dll_filename))
        })
        .ok_or_else(|| io::Error::other("Unable to get DLL path"))?;
    let dll = windows::load_library(dll_path)?;
    let address = dll.proc_address("sb_init")?;
    // Leak the DLL as it should be kept alive for entire process
    mem::forget(dll);
    Ok(unsafe { mem::transmute(address) })
}

lazy_static! {
    static ref PATCHER: Mutex<whack::Patcher> = Mutex::new(whack::Patcher::new());
    static ref ASYNC_RUNTIME: Mutex<Option<tokio::runtime::Handle>> = Mutex::new(None);
}

fn initialize() {
    // Spawn a thread to handle the connection to Shieldbattery client.
    // It'll send a message over the channel once shieldbattery setup is done and BW can be let
    // to initialize itself.
    let (sender, receiver) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        async_thread(sender);
    });
    let received = {
        let _idle = stall_watch::idle();
        receiver.recv()
    };
    if received.is_err() {
        // Async thread closed, wait for it to exit the process
        wait_async_exit();
    }
}

// Call from main thread when something (closed channel) implies that async thread is shutting
// down.
fn wait_async_exit() -> ! {
    let _idle = stall_watch::idle();
    std::thread::sleep(Duration::from_millis(5000));
    warn!("Async thread exit timed out");
    forge::mouse_speed::restore();
    std::process::exit(0);
}

// This essentially just serves as a stopping point for "general initialization stuff" BW does
// after its entry point. From here on we init the remaining parts ourselves and wait
// for commands from the client.
fn process_init_hook() -> ! {
    PROCESS_INIT_HOOK_REACHED.store(true, Ordering::Release);
    TRACK_WINDOW_POS.store(true, Ordering::Release);
    game_thread::run_event_loop()
}

/// Task that registers itself to receive messages from game thread and forwards them
/// to the arguments given to function.
async fn handle_messages_from_game_thread(
    ws_send: app_socket::SendMessages,
    game_send: game_state::SendMessages,
) {
    let (send, mut recv) = tokio::sync::mpsc::unbounded_channel();
    *crate::game_thread::SEND_FROM_GAME_THREAD.lock().unwrap() = Some(send);

    let debouncer = Debouncer::new(Duration::from_secs(1), DebounceMode::Trailing);
    let latest_window_move = Arc::new(Mutex::new(None::<WindowMove>));

    loop {
        tokio::select! {
            biased;
            pos = async {
                let _ = debouncer.ready().await;
                let mut lock = latest_window_move.lock();
                lock.take()
            } => {
                if let Some(pos) = pos {
                    let msg = app_socket::encode_message("/game/windowMove", pos);
                    if let Some(msg) = msg {
                        let _ = ws_send.send(msg).await;
                    }
                }
            }
            msg = recv.recv() => {
                let Some(msg) = msg else {
                    break;
                };

                match msg {
                    GameThreadMessage::WindowMove(x, y, w, h) => {
                        let mut lock = latest_window_move.lock();
                        *lock = Some(WindowMove { x, y, w, h });
                        debouncer.trigger();
                    }
                    GameThreadMessage::WindowShown => {
                        let msg = app_socket::encode_message("/game/windowShown", ());
                        if let Some(msg) = msg {
                            let _ = ws_send.send(msg).await;
                        }
                    }
                    GameThreadMessage::ReplaySaved(path) => {
                        let Ok(path) = path.into_os_string().into_string() else {
                            warn!("Replay path was not valid UTF-8");
                            continue;
                        };

                        let msg =
                            app_socket::encode_message("/game/replaySaved", ReplaySaved { path });
                        if let Some(msg) = msg {
                            let _ = ws_send.send(msg).await;
                        }
                    }
                    GameThreadMessage::SetUserBlocked { user_id, blocked } => {
                        let msg = app_socket::encode_message(
                            "/game/setUserBlocked",
                            SetUserBlocked { user_id, blocked },
                        );
                        if let Some(msg) = msg {
                            let _ = ws_send.send(msg).await;
                        }
                    }
                    GameThreadMessage::ReportPlayer(report) => {
                        let msg = app_socket::encode_message("/game/reportPlayer", report);
                        if let Some(msg) = msg {
                            let _ = ws_send.send(msg).await;
                        }
                    }
                    GameThreadMessage::SandboxScenarioSave(save) => {
                        let msg = app_socket::encode_message("/game/sandboxScenarioSave", save);
                        if let Some(msg) = msg {
                            let _ = ws_send.send(msg).await;
                        }
                    }
                    GameThreadMessage::SandboxAttempt(record) => {
                        let msg = app_socket::encode_message("/game/sandboxAttempt", record);
                        if let Some(msg) = msg {
                            let _ = ws_send.send(msg).await;
                        }
                    }
                    GameThreadMessage::SandboxPractice(practice) => {
                        let msg = app_socket::encode_message("/game/sandboxPractice", practice);
                        if let Some(msg) = msg {
                            let _ = ws_send.send(msg).await;
                        }
                    }
                    other => {
                        let _ = game_send.send(GameStateMessage::GameThread(other)).await;
                    }
                }
            }
        }
    }

    // This should never be reached, this task should get combined to a future
    // which eventually is cancelled (by game state task) to stop everything.
    debug!("Stopping `game thread -> async` task");
}

/// How long a game that hasn't started is left running when nothing tells it to quit. Longer than
/// any time the server gives a load before ending it, of which a game with a single human gets
/// the most.
const START_BACKUP_QUIT: Duration = Duration::from_secs(6 * 60);

fn async_thread(main_thread: std::sync::mpsc::Sender<()>) {
    use futures::prelude::*;
    crash_dump::reserve_exception_handler_stack();
    // Main async tasks are:
    //
    // 1) Client program websocket
    // 2) Async game state management
    // 3) Task to receive messages from bw
    //
    // Those tasks all send messages to each other, though the main important logic
    // is in 2), the other ones are pretty straightforward decode-message-and-send-to-other-tasks.
    // Async game state is also the only task that gets access to a way to send requests to
    // BW's main thread (request_loop is at `run_main_thread_event_loop`)

    // The overall way the important tasks communicate is:
    //
    //      recv_game_thread_messages
    //          |                |
    //          |                |
    //          v                v
    //      app_socket ---> game_state
    //                          |
    //                          |
    //                      send to game_thread (not async)
    //
    //  In-game turn traffic does not flow through here: it rides the rally-point2 turn transport,
    //  whose Tokio-side driver (see `netcode_v2`) is spawned on this same runtime and talks to the
    //  BW/sync thread directly over channels rather than through the game_state task.
    //
    //  The arrows represent that the task gets blocked if the receiving task's message buffer is
    //  full. This avoids having to spawn tasks and nicely throttles things if, say, the outside
    //  world sends data faster than we can handle. If there were a cycle with blocking, it could
    //  lead to all tasks in the cycle getting stuck, so that has to be avoided; in cases where two
    //  tasks want to send messages both ways, at least one of them spawns a child task every time
    //  it wants to send something.
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .on_thread_start(crash_dump::reserve_exception_handler_stack)
        .build()
        .unwrap();
    let handle = runtime.handle();
    *ASYNC_RUNTIME.lock() = Some(handle.clone());
    runtime.block_on(future::lazy(|_| ()).then(|()| {
        let (websocket_send, websocket_recv) = tokio::sync::mpsc::channel(32);
        let (game_state_send, game_state_recv) = tokio::sync::mpsc::channel(128);
        let (game_requests_send, game_requests_recv) = std::sync::mpsc::channel();
        let (cancel_token, canceler) = cancel_token::CancelToken::new();
        *crate::game_thread::GAME_RECEIVE_REQUESTS.lock().unwrap() = Some(game_requests_recv);
        let canceler = cancel_token::SharedCanceler::new(canceler);
        let websocket_connection = app_socket::websocket_connection_future(
            game_state_send.clone(),
            canceler.clone(),
            websocket_recv,
        );
        let game_state = game_state::create_future(
            websocket_send.clone(),
            canceler,
            game_state_recv,
            main_thread,
            game_requests_send,
        );
        if !cfg!(debug_assertions) {
            // Quit if the game still hasn't started by then. (Gets ignored if the game starts
            // correctly.) The server ends a load that takes too long and has the app send the
            // quit command, so this is a backup for the server never saying anything.
            // Not doing this in debug builds since it can interrupt debugging.
            let game_state_send = game_state_send.clone();
            let launch_timeout_quit = async move {
                tokio::time::sleep(START_BACKUP_QUIT).await;
                let _ = game_state_send
                    .send(GameStateMessage::QuitIfNotStarted)
                    .await;
            };
            tokio::spawn(launch_timeout_quit);
        }
        let messages_from_game = handle_messages_from_game_thread(websocket_send, game_state_send);
        let main_task =
            future::join3(game_state, websocket_connection, messages_from_game).map(|_| ());
        // The stall watch counts beats from inside this task and from one on the runtime's
        // workers, so that it shows when either stops being run.
        let main_task = future::select(
            main_task.boxed(),
            stall_watch::beat_async(stall_watch::AsyncPart::MainTask).boxed(),
        )
        .map(|_| ());
        tokio::spawn(stall_watch::beat_async(stall_watch::AsyncPart::WorkerTasks));
        stall_watch::set_async_running(true);
        cancel_token
            .bind(main_task.boxed())
            .inspect(|_| {
                debug!("Main async task ended");
            })
            .map(|_| ())
    }));
    stall_watch::set_async_running(false);
    if !bw::get_bw().has_game_started() {
        stall_watch::log_load_ended_before_start();
    }
    drop(runtime);
    info!("Async thread end");
    forge::mouse_speed::restore();
    std::process::exit(0);
}

/// Obtains a handle to async runtime, which can be used to spawn additional tasks
/// that would block on sync I/O.
/// Currently this is used to eagerly open some filesystem files to speed up SCR loading.
fn async_handle() -> tokio::runtime::Handle {
    ASYNC_RUNTIME
        .lock()
        .as_ref()
        .expect("Async runtime was not initialized")
        .clone()
}

struct Args {
    game_id: String,
    server_port: u16,
    user_data_path: PathBuf,
    use_legacy_cursor_sizing: bool,
    /// Base name for the rotating log file (`<log_name>.<slot>.log`). The launcher passes an
    /// `SB_SESSION`-namespaced value so concurrent dev instances don't share a log; defaults to
    /// `game` when the launcher doesn't specify one.
    log_name: String,
    /// Fixed local UDP port for the netcode v2 endpoint, when the launcher passes one. A dev aid:
    /// with several clients on one machine, a known per-client port lets traffic-shaping tools
    /// that filter by port (e.g. clumsy) target a single client. `None` binds ephemerally.
    rally_point_port: Option<u16>,
    /// Which launch of this game this process is, counting from 1. The app launches a game again
    /// when its process exits with `crash_dump::UNFINISHED_IMPORT_TABLE_EXIT_CODE`.
    launch_attempt: u32,
}

static ARGS: OnceLock<Args> = OnceLock::new();

fn parse_args() -> &'static Args {
    ARGS.get_or_init(|| {
        try_parse_args().unwrap_or_else(|| {
            let args = std::env::args_os().collect::<Vec<_>>();
            panic!("Couldn't parse the following args {args:?}");
        })
    })
}

fn try_parse_args() -> Option<Args> {
    let mut args = std::env::args_os();
    // Skip over exe path
    args.next()?;
    let game_id = args.next()?.into_string().ok()?;
    let server_port = args.next()?.into_string().ok()?.parse::<u16>().ok()?;
    let user_data_path = args.next()?.into();
    let mut use_legacy_cursor_sizing = false;
    let mut log_name = "game".to_owned();
    let mut rally_point_port = None;
    let mut launch_attempt = 1;

    for arg in args {
        let arg = arg.into_string().ok()?;
        if arg == "-legacy-cursor-sizing" {
            // NOTE(tec27): We pass this through args because we need to know if it's enabled before
            // we patch the game, and settings come over websocket (so too late)
            use_legacy_cursor_sizing = true;
        } else if let Some(name) = arg.strip_prefix("-log-name=") {
            // The launcher's SB_SESSION-namespaced log base (see app/log-paths.ts). Ignored if
            // empty so a malformed arg can't produce a `.<slot>.log` file with no stem.
            if !name.is_empty() {
                log_name = name.to_owned();
            }
        } else if let Some(value) = arg.strip_prefix("-rally-point-port=") {
            // The launcher validates the value before passing it; anything unparseable (or 0,
            // which would just be an ephemeral bind anyway) is ignored rather than failing the
            // whole parse — logging isn't up yet, and a dev knob must not block a launch.
            rally_point_port = value.parse::<u16>().ok().filter(|&port| port != 0);
        } else if let Some(value) = arg.strip_prefix("-launch-attempt=") {
            // As with the port, an unparseable value counts as the first attempt rather than
            // failing the parse.
            launch_attempt = value.parse::<u32>().ok().filter(|&n| n != 0).unwrap_or(1);
        }
    }

    Some(Args {
        game_id,
        server_port,
        user_data_path,
        use_legacy_cursor_sizing,
        log_name,
        rally_point_port,
        launch_attempt,
    })
}

/// Which launch of this game this process is, counting from 1 (see `Args::launch_attempt`). 1
/// until the launch args have been parsed. Doesn't allocate, so the crash path can call it.
pub fn launch_attempt() -> u32 {
    ARGS.get().map_or(1, |args| args.launch_attempt)
}

/// The fixed local UDP port for the netcode v2 endpoint, if the launcher passed one (a dev aid
/// for targeting one client's traffic with port-filtering tools like clumsy). Reads the launch
/// args without initializing them, so callers that also run outside the injected game (unit
/// tests) see `None` instead of a panicked arg parse.
pub fn rally_point_port_override() -> Option<u16> {
    ARGS.get().and_then(|args| args.rally_point_port)
}

#[cfg(test)]
mod tests {
    use super::newest_lines;

    #[test]
    fn a_log_within_its_limit_is_left_alone() {
        assert_eq!(newest_lines(b"a\nb\nc\n", 3, 2), None);
        assert_eq!(newest_lines(b"", 3, 2), None);
    }

    #[test]
    fn a_log_over_its_limit_keeps_its_newest_lines() {
        assert_eq!(newest_lines(b"a\nb\nc\nd\n", 3, 2), Some(&b"c\nd\n"[..]));
        assert_eq!(newest_lines(b"a\nb\nc\nd\n", 3, 0), Some(&b""[..]));
    }

    /// The text after the last newline is a line still being written, kept with the lines before
    /// it.
    #[test]
    fn an_unfinished_last_line_is_kept() {
        assert_eq!(newest_lines(b"a\nb\nc\nd\ne", 3, 2), Some(&b"c\nd\ne"[..]));
    }

    /// A file opened the way the log is, in a file of its own under the temp directory.
    fn log_file_holding(name: &str, contents: &[u8]) -> (std::path::PathBuf, std::fs::File) {
        let path =
            std::env::temp_dir().join(format!("sb-log-trim-{}-{name}.log", std::process::id()));
        std::fs::write(&path, contents).unwrap();
        let file = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(&path)
            .unwrap();
        (path, file)
    }

    #[test]
    fn a_log_file_over_its_limit_is_cut_and_left_ready_to_append() {
        use std::io::Write;

        let (path, mut file) = log_file_holding("over", b"a\nb\nc\nd\n");
        super::remove_lines(&mut file, 3, 2).unwrap();
        file.write_all(b"e\n").unwrap();
        drop(file);
        let contents = std::fs::read(&path).unwrap();
        let _ = std::fs::remove_file(&path);
        assert_eq!(contents, b"c\nd\ne\n");
    }

    #[test]
    fn a_log_file_within_its_limit_is_only_appended_to() {
        use std::io::Write;

        let (path, mut file) = log_file_holding("within", b"a\nb\n");
        super::remove_lines(&mut file, 3, 2).unwrap();
        file.write_all(b"c\n").unwrap();
        drop(file);
        let contents = std::fs::read(&path).unwrap();
        let _ = std::fs::remove_file(&path);
        assert_eq!(contents, b"a\nb\nc\n");
    }

    #[test]
    fn lines_that_are_not_utf8_count_like_any_other() {
        let data = b"a\n\xff\xfe\nc\n\xc3\nd\n";
        assert_eq!(newest_lines(data, 4, 2), Some(&b"\xc3\nd\n"[..]));
    }
}
