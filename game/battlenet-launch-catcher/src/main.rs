//! Has the Battle.net app launch StarCraft: Remastered, and stops that copy of the game before it
//! signs in, so that ShieldBattery's copy can sign in with the launch token Battle.net wrote for it.
//!
//! When Battle.net launches StarCraft, it writes a short-lived, single-use web token to
//! `HKCU\Software\Blizzard Entertainment\Battle.net\Launch Options\S1` and starts the game with
//! `-uid s1`. The game redeems that token to sign in online, which is the only way licenses granted
//! to an online session (such as a PC bang's HD license) reach the game. Only Battle.net can mint
//! the token, so this program has Battle.net launch the game while keeping that copy from using it:
//!
//! 1. Close every running StarCraft.exe, whoever started it, and if any were running, wait for
//!    Battle.net to notice they're gone.
//! 2. Create the named event StarCraft uses to detect other running copies of itself, and a hidden
//!    window of StarCraft's window class. A StarCraft that starts while the event exists brings a
//!    window of its class to the front and exits without signing in.
//! 3. Ask Battle.net to launch StarCraft (`--exec="launch S1"`).
//! 4. When the hidden window gets focus, Battle.net's copy of the game has found it and is exiting
//!    with the token unused, so the program exits successfully. Whoever launches StarCraft with
//!    `-uid s1` next redeems the token.
//!
//! Battle.net silently refuses to launch StarCraft while it sees a copy of it running, and it
//! counts any StarCraft.exe whose loader has run (even one whose main thread hasn't started), so
//! this must finish before the copy that is meant to sign in is created. It only notices that a
//! copy exited on a poll, so after closing one this waits for the given time before asking.
//!
//! Usage: `battlenet-launch-catcher <path to Battle.net.exe> <timeout in milliseconds>
//! <milliseconds to wait after closing StarCraft>`
//!
//! The timeout bounds only the wait for Battle.net's launch, not the closing of running copies or
//! the wait after it.
//!
//! The exit code is an [`Outcome`], and one line describing it is written to stdout. If any
//! running copies were closed, a line listing them comes before it.

// No console window: this runs hidden, and its parent reads stdout through a pipe.
#![windows_subsystem = "windows"]

use std::cell::Cell;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle};
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::{Command, ExitCode, Stdio};
use std::ptr::{null, null_mut};
use std::time::{Duration, Instant};

use windows_sys::Win32::Foundation::{
    ERROR_ACCESS_DENIED, ERROR_ALREADY_EXISTS, ERROR_INVALID_PARAMETER, GetLastError,
    HANDLE_FLAG_INHERIT, HWND, INVALID_HANDLE_VALUE, LPARAM, LRESULT, SetHandleInformation,
    WAIT_OBJECT_0, WAIT_TIMEOUT, WPARAM,
};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS,
};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::Threading::{
    CREATE_BREAKAWAY_FROM_JOB, CreateEventW, OpenProcess, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE,
    TerminateProcess, WaitForSingleObject,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetMessageW, MSG,
    PostQuitMessage, RegisterClassW, SWP_HIDEWINDOW, SWP_SHOWWINDOW, SetTimer, TranslateMessage,
    WINDOWPOS, WM_DESTROY, WM_SETFOCUS, WM_TIMER, WM_WINDOWPOSCHANGING, WNDCLASSW, WS_OVERLAPPED,
};
use windows_sys::core::w;

/// How a run ended, which is also the process exit code.
#[derive(Clone, Copy)]
enum Outcome {
    /// Battle.net launched StarCraft and its copy exited without signing in. A fresh launch token
    /// is waiting in the registry.
    Caught = 0,
    /// The command line wasn't `<path to Battle.net.exe> <timeout in milliseconds> <milliseconds
    /// to wait after closing StarCraft>`.
    Usage = 1,
    /// A running copy of StarCraft couldn't be closed, so Battle.net would refuse to launch
    /// another.
    StarCraftRunning = 2,
    /// No StarCraft launch reached the decoy before the timeout: Battle.net refused or failed to
    /// launch it (signed out, an update pending, a copy of the game it can see), or took too long.
    TimedOut = 3,
    /// Battle.net.exe couldn't be started.
    BattleNetFailed = 4,
    /// The decoy couldn't be set up.
    SetupFailed = 5,
}

/// The named event StarCraft creates at startup to find out whether another copy is running.
const INSTANCE_EVENT_NAME: *const u16 = w!("Starcraft Check For Other Instances");
/// The window class of StarCraft's main window, which a second copy brings to the front.
const STARCRAFT_WINDOW_CLASS: *const u16 = w!("OsWindow");
const DEADLINE_TIMER_ID: usize = 1;
/// How long a terminated StarCraft gets to exit before it counts as one that couldn't be closed.
const STARCRAFT_EXIT_WAIT_MS: u32 = 5000;

thread_local! {
    /// Set once the decoy window receives focus from a launching StarCraft.
    static CAUGHT: Cell<bool> = const { Cell::new(false) };
}

fn main() -> ExitCode {
    let outcome = run();
    ExitCode::from(outcome as u8)
}

fn run() -> Outcome {
    keep_std_handles_out_of_child_processes();

    let args: Vec<String> = std::env::args().skip(1).collect();
    let (battle_net, timeout_ms, close_wait_ms) = match args.as_slice() {
        [path, timeout, close_wait] => match (timeout.parse::<u32>(), close_wait.parse::<u32>()) {
            (Ok(timeout), Ok(close_wait)) if timeout > 0 => (Path::new(path), timeout, close_wait),
            _ => return usage(),
        },
        _ => return usage(),
    };

    let mut closed = Vec::new();
    let mut not_closed = Vec::new();
    for pid in running_starcraft_pids() {
        match close_process(pid) {
            Ok(()) => closed.push(pid),
            Err(reason) => not_closed.push(format!("StarCraft.exe process {pid} {reason}")),
        }
    }
    if !closed.is_empty() {
        let pids = closed
            .iter()
            .map(u32::to_string)
            .collect::<Vec<_>>()
            .join(", ");
        println!(
            "closed: {} running StarCraft.exe (pids {pids})",
            closed.len()
        );
    }
    if !not_closed.is_empty() {
        println!("starcraft-running: {}", not_closed.join("; "));
        return Outcome::StarCraftRunning;
    }
    if !closed.is_empty() {
        // Battle.net notices that StarCraft exited on a poll, and silently refuses to launch it
        // until it has noticed.
        std::thread::sleep(Duration::from_millis(close_wait_ms.into()));
    }

    // SAFETY: the name is a valid NUL-terminated string, and the handle is owned from here on.
    let instance_event = unsafe { CreateEventW(null(), 0, 0, INSTANCE_EVENT_NAME) };
    if instance_event.is_null() {
        return setup_failed("creating StarCraft's instance event");
    }
    let already_exists = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
    // Kept open until this returns: the event is what makes the launching StarCraft back off.
    let _instance_event = unsafe { OwnedHandle::from_raw_handle(instance_event) };
    if already_exists {
        println!("starcraft-running: StarCraft's instance event already exists");
        return Outcome::StarCraftRunning;
    }

    let window = match create_decoy_window() {
        Ok(window) => window,
        Err(outcome) => return outcome,
    };
    // SAFETY: `window` belongs to this thread, and the timer is delivered to its window procedure.
    if unsafe { SetTimer(window, DEADLINE_TIMER_ID, timeout_ms, None) } == 0 {
        return setup_failed("starting the timeout timer");
    }

    let started = Instant::now();
    if let Err(e) = start_battle_net(battle_net) {
        println!("battle-net-failed: starting {}: {e}", battle_net.display());
        return Outcome::BattleNetFailed;
    }

    // Runs until the window procedure destroys the decoy, on focus or on the deadline.
    let mut message: MSG = unsafe { std::mem::zeroed() };
    // SAFETY: `message` is a valid MSG to fill. GetMessageW returns -1 on error and 0 on WM_QUIT.
    while unsafe { GetMessageW(&mut message, null_mut(), 0, 0) } > 0 {
        unsafe {
            TranslateMessage(&message);
            DispatchMessageW(&message);
        }
    }

    let elapsed = started.elapsed().as_millis();
    if CAUGHT.get() {
        println!("caught: Battle.net's StarCraft reached the decoy {elapsed} ms after the launch");
        Outcome::Caught
    } else {
        println!("timed-out: no StarCraft launch reached the decoy within {elapsed} ms");
        Outcome::TimedOut
    }
}

fn usage() -> Outcome {
    println!(
        "usage: battlenet-launch-catcher <path to Battle.net.exe> <timeout in milliseconds> \
         <milliseconds to wait after closing StarCraft>"
    );
    Outcome::Usage
}

fn setup_failed(what: &str) -> Outcome {
    let error = unsafe { GetLastError() };
    println!("setup-failed: {what} failed with error {error}");
    Outcome::SetupFailed
}

/// Stops processes this program starts from inheriting its standard handles.
///
/// A process is started with every inheritable handle of its parent, whatever it is given as its
/// own standard handles. This program's stdout is a pipe its parent reads to the end, and the
/// Battle.net it starts can keep running as the user's launcher for hours: a copy of the pipe in
/// that process would keep the parent from ever seeing the pipe close.
fn keep_std_handles_out_of_child_processes() {
    let handles: [RawHandle; 3] = [
        std::io::stdin().as_raw_handle(),
        std::io::stdout().as_raw_handle(),
        std::io::stderr().as_raw_handle(),
    ];
    for handle in handles {
        if handle.is_null() || handle == INVALID_HANDLE_VALUE {
            continue;
        }
        // SAFETY: `handle` is one of this process's standard handles, which stay open for its
        // whole life. A failure leaves the handle inheritable, which costs the parent time but
        // not correctness, so it isn't reported.
        unsafe { SetHandleInformation(handle, HANDLE_FLAG_INHERIT, 0) };
    }
}

/// Returns the process IDs of every running StarCraft.exe. A failure to list processes counts as
/// none running; the instance event still catches a retail copy.
fn running_starcraft_pids() -> Vec<u32> {
    let mut pids = Vec::new();
    // SAFETY: the snapshot handle is checked and owned before use, and `entry` is a correctly
    // sized PROCESSENTRY32W.
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return pids;
        }
        let _snapshot = OwnedHandle::from_raw_handle(snapshot);
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
        let mut more = Process32FirstW(snapshot, &mut entry);
        while more != 0 {
            let len = entry
                .szExeFile
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(entry.szExeFile.len());
            if String::from_utf16_lossy(&entry.szExeFile[..len])
                .eq_ignore_ascii_case("StarCraft.exe")
            {
                pids.push(entry.th32ProcessID);
            }
            more = Process32NextW(snapshot, &mut entry);
        }
    }
    pids
}

/// Terminates a process and waits for it to exit. A process that has already exited counts as
/// closed. Otherwise returns why it couldn't be closed, worded to follow the process's name.
fn close_process(pid: u32) -> Result<(), String> {
    // SAFETY: OpenProcess takes no pointers, and the handle is checked before it's owned.
    let process = unsafe { OpenProcess(PROCESS_TERMINATE | PROCESS_SYNCHRONIZE, 0, pid) };
    if process.is_null() {
        let error = std::io::Error::last_os_error();
        // An ID that no longer belongs to any process is rejected as an invalid parameter. A
        // process that has exited but still has handles open elsewhere opens normally.
        if error.raw_os_error() == Some(ERROR_INVALID_PARAMETER as i32) {
            return Ok(());
        }
        return Err(format!("couldn't be opened: {error}"));
    }
    // SAFETY: `process` is a valid handle that nothing else owns.
    let process = unsafe { OwnedHandle::from_raw_handle(process) };
    let handle = process.as_raw_handle();
    // SAFETY: `handle` stays a valid process handle with terminate and synchronize access for as
    // long as `process` lives.
    unsafe {
        if TerminateProcess(handle, 1) == 0 {
            let error = std::io::Error::last_os_error();
            // Terminating a process that has already exited fails with access denied, the same as
            // one this program isn't allowed to terminate; only the process's state tells them
            // apart.
            if WaitForSingleObject(handle, 0) == WAIT_OBJECT_0 {
                return Ok(());
            }
            return Err(format!("couldn't be terminated: {error}"));
        }
        match WaitForSingleObject(handle, STARCRAFT_EXIT_WAIT_MS) {
            WAIT_OBJECT_0 => Ok(()),
            WAIT_TIMEOUT => Err(format!(
                "didn't exit within {STARCRAFT_EXIT_WAIT_MS} ms of being terminated"
            )),
            _ => Err(format!(
                "couldn't be waited on: {}",
                std::io::Error::last_os_error()
            )),
        }
    }
}

/// Creates the hidden window a launching StarCraft finds and brings to the front.
fn create_decoy_window() -> Result<HWND, Outcome> {
    // SAFETY: every pointer passed is either null where allowed or a valid NUL-terminated string,
    // and `decoy_window_proc` matches the window procedure signature.
    unsafe {
        let instance = GetModuleHandleW(null());
        let class = WNDCLASSW {
            lpfnWndProc: Some(decoy_window_proc),
            hInstance: instance,
            lpszClassName: STARCRAFT_WINDOW_CLASS,
            ..std::mem::zeroed()
        };
        if RegisterClassW(&class) == 0 {
            return Err(setup_failed("registering the decoy window class"));
        }
        // Created without WS_VISIBLE and with no size, so it stays hidden until something shows
        // it, which the window procedure prevents.
        let window = CreateWindowExW(
            0,
            STARCRAFT_WINDOW_CLASS,
            w!("ShieldBattery Battle.net launch catcher"),
            WS_OVERLAPPED,
            0,
            0,
            0,
            0,
            null_mut(),
            null_mut(),
            instance,
            null(),
        );
        if window.is_null() {
            return Err(setup_failed("creating the decoy window"));
        }
        Ok(window)
    }
}

unsafe extern "system" fn decoy_window_proc(
    window: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match message {
        WM_WINDOWPOSCHANGING => {
            // A launching StarCraft shows the window it finds before focusing it; keep the decoy
            // hidden through that.
            // SAFETY: WM_WINDOWPOSCHANGING's lparam points to a WINDOWPOS the system owns.
            let position = unsafe { &mut *(lparam as *mut WINDOWPOS) };
            position.flags = (position.flags | SWP_HIDEWINDOW) & !SWP_SHOWWINDOW;
            0
        }
        WM_SETFOCUS => {
            CAUGHT.set(true);
            // SAFETY: destroying this thread's own window; WM_DESTROY ends the message loop.
            unsafe { DestroyWindow(window) };
            0
        }
        WM_TIMER if wparam == DEADLINE_TIMER_ID => {
            // SAFETY: as above.
            unsafe { DestroyWindow(window) };
            0
        }
        WM_DESTROY => {
            // SAFETY: posting to this thread's own queue.
            unsafe { PostQuitMessage(0) };
            0
        }
        // SAFETY: forwarding the arguments this procedure was called with.
        _ => unsafe { DefWindowProcW(window, message, wparam, lparam) },
    }
}

/// Asks Battle.net to launch StarCraft. If Battle.net is running, the process started here hands
/// the request to it and exits; otherwise it becomes the Battle.net app.
fn start_battle_net(path: &Path) -> std::io::Result<()> {
    let mut command = Command::new(path);
    command
        .raw_arg(r#"--exec="launch S1""#)
        // Battle.net gets no standard handles of its own. This program's are kept from it by
        // `keep_std_handles_out_of_child_processes`.
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if let Some(dir) = path.parent() {
        command.current_dir(dir);
    }
    // A Battle.net that starts here keeps running as the user's launcher, so it must leave any job
    // object this program was started in, or closing the job would take Battle.net down with it.
    // Jobs that don't allow breaking away refuse the flag, and then it's started without.
    match command.creation_flags(CREATE_BREAKAWAY_FROM_JOB).spawn() {
        Ok(_) => Ok(()),
        Err(e) if e.raw_os_error() == Some(ERROR_ACCESS_DENIED as i32) => {
            command.creation_flags(0).spawn().map(|_| ())
        }
        Err(e) => Err(e),
    }
}
