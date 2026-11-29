//! A timeline of the process's startup up to the game's own init (`scr_init`): when this DLL was
//! injected, which modules loaded and unloaded in between, and when the game reached init.
//!
//! A crash before `scr_init` prints the timeline, and every launch logs it at init, so a crashing
//! launch can be compared with healthy launches on the same machine.
//!
//! A module loading from outside the directories modules are expected in also gets a log line of
//! its own as it loads, since a process that such a module ends without a crash this DLL can
//! handle leaves neither of the above.

use std::cell::UnsafeCell;
use std::fmt::{self, Write};
use std::mem;
use std::ptr::null_mut;
use std::sync::OnceLock;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};

use libc::c_void;
use winapi::shared::minwindef::FILETIME;
use winapi::shared::ntdef::{NTSTATUS, UNICODE_STRING};
use winapi::um::processthreadsapi::{GetCurrentProcess, GetProcessTimes};

use crate::{crash_dump, machine_info, windows};

const MAX_MODULE_EVENTS: usize = 128;
/// UTF-16 units of each module's name that are kept. Longer names are cut off.
const NAME_UNITS: usize = 24;
const LDR_DLL_NOTIFICATION_REASON_UNLOADED: u32 = 2;
/// How many module events go in one crash breadcrumb line, which is limited to 512 bytes.
const EVENTS_PER_BREADCRUMB: usize = 12;
/// How many expected directories are kept, and the UTF-16 units of each. A longer directory isn't
/// kept, which makes its modules count as unexpected.
const MAX_EXPECTED_DIRS: usize = 8;
const DIR_UNITS: usize = 260;
const BACKSLASH: u16 = b'\\' as u16;

#[derive(Clone, Copy)]
struct ModuleEvent {
    /// 100 ns units since the process was created.
    at: u64,
    unloaded: bool,
    name: [u16; NAME_UNITS],
    name_len: usize,
}

impl ModuleEvent {
    const EMPTY: ModuleEvent = ModuleEvent {
        at: 0,
        unloaded: false,
        name: [0; NAME_UNITS],
        name_len: 0,
    };
}

/// Fixed storage for module events, as they're recorded under the loader lock (where allocating
/// risks deadlocking) and read from the crash handler (where the heap may be broken).
struct ModuleEvents {
    /// Slots handed out so far; can exceed `MAX_MODULE_EVENTS`, the excess being events that
    /// didn't fit.
    claimed: AtomicUsize,
    /// Set once the slot's event has been written.
    ready: [AtomicBool; MAX_MODULE_EVENTS],
    events: [UnsafeCell<ModuleEvent>; MAX_MODULE_EVENTS],
}

// Each slot is written only by the thread that claimed it, and only read once `ready` says the
// write is complete.
unsafe impl Sync for ModuleEvents {}

static MODULE_EVENTS: ModuleEvents = ModuleEvents {
    claimed: AtomicUsize::new(0),
    ready: [const { AtomicBool::new(false) }; MAX_MODULE_EVENTS],
    events: [const { UnsafeCell::new(ModuleEvent::EMPTY) }; MAX_MODULE_EVENTS],
};

/// The directories modules are expected to load from, in fixed storage so that the module
/// notification can compare against them without allocating.
struct ExpectedDirs {
    /// Folded with [`fold_path_unit`], each ending in a backslash so that a match can't stop
    /// partway through a directory name.
    dirs: [[u16; DIR_UNITS]; MAX_EXPECTED_DIRS],
    lens: [usize; MAX_EXPECTED_DIRS],
    count: usize,
}

impl ExpectedDirs {
    fn new<'a>(dirs: impl IntoIterator<Item = &'a str>) -> ExpectedDirs {
        let mut expected = ExpectedDirs {
            dirs: [[0; DIR_UNITS]; MAX_EXPECTED_DIRS],
            lens: [0; MAX_EXPECTED_DIRS],
            count: 0,
        };
        for dir in dirs {
            if expected.count == MAX_EXPECTED_DIRS {
                break;
            }
            let dir = dir.strip_prefix(r"\\?\").unwrap_or(dir);
            let ends_in_separator = dir.ends_with(['\\', '/']);
            let units = dir
                .encode_utf16()
                .chain((!ends_in_separator).then_some(BACKSLASH));
            let slot = &mut expected.dirs[expected.count];
            let mut len = 0;
            let mut fits = true;
            for unit in units {
                if len == DIR_UNITS {
                    fits = false;
                    break;
                }
                slot[len] = fold_path_unit(unit);
                len += 1;
            }
            // A lone separator would match every path.
            if fits && len > 1 {
                expected.lens[expected.count] = len;
                expected.count += 1;
            }
        }
        expected
    }

    /// Whether the module at `path` is in none of the directories, nor below them. Nothing is
    /// unexpected when no directory is known, as there is nothing to tell by.
    fn is_unexpected(&self, path: &[u16]) -> bool {
        const EXTENDED_PREFIX: [u16; 4] = [BACKSLASH, BACKSLASH, b'?' as u16, BACKSLASH];
        let path = path.strip_prefix(&EXTENDED_PREFIX).unwrap_or(path);
        self.count != 0
            && !(0..self.count).any(|i| {
                let dir = &self.dirs[i][..self.lens[i]];
                path.len() > dir.len()
                    && path
                        .iter()
                        .zip(dir)
                        .all(|(&unit, &expected)| fold_path_unit(unit) == expected)
            })
    }
}

/// Makes paths that differ only in ASCII letter case or in which slash they use compare equal.
/// Other letters keep their case: the loader reports every module of a directory with the same
/// spelling of that directory.
fn fold_path_unit(unit: u16) -> u16 {
    const SLASH: u16 = b'/' as u16;
    const UPPER_A: u16 = b'A' as u16;
    const UPPER_Z: u16 = b'Z' as u16;
    match unit {
        SLASH => BACKSLASH,
        UPPER_A..=UPPER_Z => unit + 0x20,
        unit => unit,
    }
}

static EXPECTED_DIRS: OnceLock<ExpectedDirs> = OnceLock::new();

/// FILETIME of the process's creation, the origin of every time recorded here.
static PROCESS_CREATED: AtomicU64 = AtomicU64::new(0);
/// Times since process creation (100 ns units) at which `OnInject` and `scr_init` were reached;
/// 0 until then.
static INJECTED_AT: AtomicU64 = AtomicU64::new(0);
static GAME_INIT_AT: AtomicU64 = AtomicU64::new(0);
/// Cookie of the module load notification registration, 0 if not registered.
static NOTIFICATION_COOKIE: AtomicUsize = AtomicUsize::new(0);

#[repr(C)]
struct DllNotificationData {
    flags: u32,
    full_dll_name: *const UNICODE_STRING,
    base_dll_name: *const UNICODE_STRING,
    dll_base: *mut c_void,
    size_of_image: u32,
}

type DllNotificationFn = unsafe extern "system" fn(u32, *const DllNotificationData, *mut c_void);
type LdrRegisterDllNotificationFn =
    unsafe extern "system" fn(u32, DllNotificationFn, *mut c_void, *mut *mut c_void) -> NTSTATUS;
type LdrUnregisterDllNotificationFn = unsafe extern "system" fn(*mut c_void) -> NTSTATUS;

/// Starts recording. Called from `OnInject` once logging works.
pub fn init() {
    let created = unsafe {
        let mut created: FILETIME = mem::zeroed();
        let mut exited: FILETIME = mem::zeroed();
        let mut kernel: FILETIME = mem::zeroed();
        let mut user: FILETIME = mem::zeroed();
        match GetProcessTimes(
            GetCurrentProcess(),
            &mut created,
            &mut exited,
            &mut kernel,
            &mut user,
        ) {
            0 => None,
            _ => Some((created.dwHighDateTime as u64) << 32 | created.dwLowDateTime as u64),
        }
    };
    match created {
        Some(created) => PROCESS_CREATED.store(created, Ordering::Relaxed),
        None => {
            warn!(
                "Couldn't get the process creation time, startup times count from injection: {}",
                std::io::Error::last_os_error(),
            );
            PROCESS_CREATED.store(windows::precise_system_time(), Ordering::Relaxed);
        }
    }
    INJECTED_AT.store(since_process_start().max(1), Ordering::Relaxed);
    let expected_dirs = machine_info::expected_module_directories();
    let _ = EXPECTED_DIRS.set(ExpectedDirs::new(
        expected_dirs.iter().map(|dir| dir.as_str()),
    ));

    let registered = windows::load_library("ntdll").and_then(|ntdll| {
        let register = ntdll.proc_address("LdrRegisterDllNotification")?;
        unsafe {
            let register: LdrRegisterDllNotificationFn = mem::transmute(register);
            let mut cookie = null_mut();
            match register(0, on_module_event, null_mut(), &mut cookie) {
                0 => {
                    NOTIFICATION_COOKIE.store(cookie as usize, Ordering::Relaxed);
                    Ok(())
                }
                status => Err(std::io::Error::other(format!(
                    "LdrRegisterDllNotification failed: {status:08x}"
                ))),
            }
        }
    });
    if let Err(e) = registered {
        warn!("Module loads before game init won't be recorded: {e}");
    }
}

/// Stops recording and logs the timeline. Called at the start of `scr_init`.
pub fn finish() {
    GAME_INIT_AT.store(since_process_start().max(1), Ordering::Relaxed);
    let cookie = NOTIFICATION_COOKIE.swap(0, Ordering::Relaxed);
    if cookie != 0 {
        let unregistered = windows::load_library("ntdll").and_then(|ntdll| {
            let unregister = ntdll.proc_address("LdrUnregisterDllNotification")?;
            unsafe {
                let unregister: LdrUnregisterDllNotificationFn = mem::transmute(unregister);
                unregister(cookie as *mut c_void);
            }
            Ok(())
        });
        if let Err(e) = unregistered {
            warn!("Couldn't stop recording module loads: {e}");
        }
    }

    let recorded = recorded_events();
    let mut message = String::new();
    let _ = write!(
        message,
        "Startup (ms since process creation): injected {}, ",
        Ms(INJECTED_AT.load(Ordering::Relaxed)),
    );
    if recorded != 0 {
        let _ = write!(message, "{}, ", ModuleTimeline(0..recorded));
    }
    let _ = write!(
        message,
        "game init {}{}",
        Ms(GAME_INIT_AT.load(Ordering::Relaxed)),
        Overflow,
    );
    debug!("{message}");
}

/// Whether `scr_init` has been reached.
pub fn game_init_reached() -> bool {
    GAME_INIT_AT.load(Ordering::Relaxed) != 0
}

/// Writes crash breadcrumbs for a crash before game init: when it happened and the module
/// timeline up to it. Writes nothing once game init has been reached. Formats without allocating.
pub fn breadcrumb_crash_before_game_init(breadcrumb: impl Fn(fmt::Arguments<'_>)) {
    if game_init_reached() {
        return;
    }
    breadcrumb(format_args!(
        "Crashed before game init, {} ms after process creation (injected at {} ms)",
        Ms(since_process_start()),
        Ms(INJECTED_AT.load(Ordering::Relaxed)),
    ));
    let recorded = recorded_events();
    for start in (0..recorded).step_by(EVENTS_PER_BREADCRUMB) {
        let end = (start + EVENTS_PER_BREADCRUMB).min(recorded);
        breadcrumb(format_args!(
            "Modules since injection (ms): {}",
            ModuleTimeline(start..end)
        ));
    }
    let overflow = Overflow;
    if overflow.dropped() != 0 {
        breadcrumb(format_args!("{overflow}"));
    }
}

/// 100 ns units since the process was created.
fn since_process_start() -> u64 {
    windows::precise_system_time().saturating_sub(PROCESS_CREATED.load(Ordering::Relaxed))
}

/// Runs under the loader lock on whichever thread loads or unloads a module, so it only copies
/// into fixed storage, and writes its one log line without the logger.
///
/// Windows calls this for a load once the module is mapped and before any of the module's code
/// runs, so the line for an unexpected module is in the log even if that module's own startup
/// ends the process.
unsafe extern "system" fn on_module_event(
    reason: u32,
    data: *const DllNotificationData,
    _context: *mut c_void,
) {
    let at = since_process_start();
    if reason != LDR_DLL_NOTIFICATION_REASON_UNLOADED {
        unsafe { log_unexpected_module(at, data) };
    }
    let index = MODULE_EVENTS.claimed.fetch_add(1, Ordering::Relaxed);
    if index >= MAX_MODULE_EVENTS {
        return;
    }
    let mut event = ModuleEvent {
        at,
        unloaded: reason == LDR_DLL_NOTIFICATION_REASON_UNLOADED,
        ..ModuleEvent::EMPTY
    };
    unsafe {
        let name = if data.is_null() {
            std::ptr::null()
        } else {
            (*data).base_dll_name
        };
        if !name.is_null() && !(*name).Buffer.is_null() {
            let len = ((*name).Length as usize / 2).min(NAME_UNITS);
            event.name[..len].copy_from_slice(std::slice::from_raw_parts((*name).Buffer, len));
            event.name_len = len;
        }
        *MODULE_EVENTS.events[index].get() = event;
    }
    MODULE_EVENTS.ready[index].store(true, Ordering::Release);
}

/// Writes the log line for a module that loaded from outside the expected directories. Doesn't
/// allocate and takes no lock, as it runs under the loader lock.
unsafe fn log_unexpected_module(at: u64, data: *const DllNotificationData) {
    unsafe {
        if data.is_null() {
            return;
        }
        let path = (*data).full_dll_name;
        if path.is_null() || (*path).Buffer.is_null() {
            return;
        }
        let path = std::slice::from_raw_parts((*path).Buffer, (*path).Length as usize / 2);
        if EXPECTED_DIRS
            .get()
            .is_some_and(|dirs| dirs.is_unexpected(path))
        {
            crash_dump::write_line_now(
                "[STARTUP] ",
                format_args!(
                    "{} ms after process creation, before game init, a module from outside \
                     Windows, StarCraft and ShieldBattery loaded: {}",
                    Ms(at),
                    Utf16(path),
                ),
            );
        }
    }
}

/// Formats UTF-16 text without allocating, with the replacement character for what isn't valid.
struct Utf16<'a>(&'a [u16]);

impl fmt::Display for Utf16<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        for c in char::decode_utf16(self.0.iter().copied()) {
            f.write_char(c.unwrap_or(char::REPLACEMENT_CHARACTER))?;
        }
        Ok(())
    }
}

/// How many leading slots hold a complete event. A slot claimed but not yet written (a load still
/// in progress on another thread) ends the count.
fn recorded_events() -> usize {
    let claimed = MODULE_EVENTS
        .claimed
        .load(Ordering::Relaxed)
        .min(MAX_MODULE_EVENTS);
    (0..claimed)
        .find(|&i| !MODULE_EVENTS.ready[i].load(Ordering::Acquire))
        .unwrap_or(claimed)
}

/// Formats 100 ns units as milliseconds with one decimal.
struct Ms(u64);

impl fmt::Display for Ms {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}.{}", self.0 / 10_000, self.0 / 1_000 % 10)
    }
}

/// Formats recorded module events as `name@ms`, unloads as `-name@ms`. Only covers slots below
/// `recorded_events()`.
struct ModuleTimeline(std::ops::Range<usize>);

impl fmt::Display for ModuleTimeline {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        for (i, index) in self.0.clone().enumerate() {
            let event = unsafe { &*MODULE_EVENTS.events[index].get() };
            if i != 0 {
                f.write_str(", ")?;
            }
            if event.unloaded {
                f.write_char('-')?;
            }
            write!(
                f,
                "{}@{}",
                Utf16(&event.name[..event.name_len]),
                Ms(event.at)
            )?;
        }
        Ok(())
    }
}

/// Notes module events that didn't fit in the storage, if there were any.
struct Overflow;

impl Overflow {
    fn dropped(&self) -> usize {
        MODULE_EVENTS
            .claimed
            .load(Ordering::Relaxed)
            .saturating_sub(MAX_MODULE_EVENTS)
    }
}

impl fmt::Display for Overflow {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self.dropped() {
            0 => Ok(()),
            dropped => write!(f, " ({dropped} later module events not recorded)"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn utf16(text: &str) -> Vec<u16> {
        text.encode_utf16().collect()
    }

    #[test]
    fn modules_in_or_below_an_expected_directory_are_expected() {
        let dirs = ExpectedDirs::new([r"C:\WINDOWS\System32", r"\\?\D:\Games\StarCraft\x86_64\"]);
        for path in [
            r"C:\Windows\system32\dbghelp.dll",
            r"c:/windows/SYSTEM32/drivers/thing.dll",
            r"\\?\C:\WINDOWS\System32\uxtheme.dll",
            r"D:\games\starcraft\x86_64\ClientSdk.dll",
        ] {
            assert!(!dirs.is_unexpected(&utf16(path)), "{path}");
        }
    }

    #[test]
    fn modules_elsewhere_are_unexpected() {
        let dirs = ExpectedDirs::new([r"C:\Windows\System32", r"D:\Games\StarCraft\x86_64"]);
        for path in [
            r"C:\Program Files\Vendor\hook64.dll",
            // A directory that only starts with an expected one's name.
            r"C:\Windows\System32x\hook64.dll",
            r"D:\Games\StarCraft\hook64.dll",
            // The directory itself isn't a module in it.
            r"C:\Windows\System32\",
            "hook64.dll",
        ] {
            assert!(dirs.is_unexpected(&utf16(path)), "{path}");
        }
    }

    #[test]
    fn nothing_is_unexpected_without_known_directories() {
        let long = format!(r"C:\{}", "a".repeat(DIR_UNITS));
        for dirs in [
            ExpectedDirs::new([]),
            ExpectedDirs::new(["", r"\"]),
            ExpectedDirs::new([long.as_str()]),
        ] {
            assert!(!dirs.is_unexpected(&utf16(r"C:\Program Files\Vendor\hook64.dll")));
        }
    }

    #[test]
    fn directories_past_the_limit_are_not_kept() {
        let names: Vec<String> = (0..MAX_EXPECTED_DIRS + 2)
            .map(|i| format!(r"C:\dir{i}"))
            .collect();
        let dirs = ExpectedDirs::new(names.iter().map(|name| name.as_str()));
        assert!(!dirs.is_unexpected(&utf16(r"C:\dir0\a.dll")));
        let past_limit = format!(r"C:\dir{MAX_EXPECTED_DIRS}\a.dll");
        assert!(dirs.is_unexpected(&utf16(&past_limit)));
    }

    #[test]
    fn utf16_text_formats_with_replacements_for_lone_surrogates() {
        let mut units = utf16("a\u{e9}\u{1f600}");
        units.push(0xd800);
        assert_eq!(Utf16(&units).to_string(), "a\u{e9}\u{1f600}\u{fffd}");
    }

    #[test]
    fn ms_keeps_one_decimal() {
        assert_eq!(Ms(2_684_321).to_string(), "268.4");
        assert_eq!(Ms(9_999).to_string(), "0.9");
        assert_eq!(Ms(0).to_string(), "0.0");
    }
}
