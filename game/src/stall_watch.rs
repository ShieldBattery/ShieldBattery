//! Notices the game's main thread making no progress, and logs where every thread in the process
//! was at the time, so that a load or game that hangs leaves a trace of what it hung in.
//!
//! The main thread counts its progress with [`beat`] from places it passes through many times a
//! second while it runs normally: the message pump, the window procedure, file opens and simulation
//! steps. Where it waits on purpose (for the next request from the async thread, for window
//! messages, in a modal loop Windows runs on it) it holds an [`idle`] guard, and such a wait is
//! never a stall. A watch thread looks once a second. When [`STALL_REPORT_TICKS`] looks in a row
//! find neither progress nor an intentional wait, it logs the stack of every thread, and at
//! [`STALL_FOLLOW_UP_TICKS`] the main thread's again.
//!
//! The watch counts its looks rather than measuring time, so a system suspend or a debugger
//! pausing the process never looks like a stall.
//!
//! A crash being handled ends the watch: the crashed thread then waits on the crash handler until
//! the process ends, which says nothing about a stall.

use std::fmt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Mutex, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use winapi::um::handleapi::{CloseHandle, INVALID_HANDLE_VALUE};
use winapi::um::processthreadsapi::{GetCurrentProcessId, GetCurrentThreadId, OpenThread};
use winapi::um::tlhelp32::{
    CreateToolhelp32Snapshot, TH32CS_SNAPTHREAD, THREADENTRY32, Thread32First, Thread32Next,
};
use winapi::um::winnt::{
    HANDLE, THREAD_GET_CONTEXT, THREAD_QUERY_INFORMATION, THREAD_SUSPEND_RESUME,
};

use crate::crash_dump::{CodeAddress, MappedCodeAddress};
use crate::thread_stack::{CodeRanges, StackBounds, StackCopy};

/// How often the watch thread looks at the main thread.
const TICK: Duration = Duration::from_secs(1);
/// Looks in a row without progress after which every thread's stack is logged.
const STALL_REPORT_TICKS: u32 = 10;
/// Looks in a row without progress after which the main thread's stack is logged again.
const STALL_FOLLOW_UP_TICKS: u32 = 30;
/// Most stalls per process whose stacks are logged.
const MAX_STALL_REPORTS: u32 = 3;
/// Bytes of each thread's stack copied, from its stack pointer up.
const STACK_COPY_BYTES: usize = 64 * 1024;
/// Most frames logged per thread.
const MAX_FRAMES: usize = 32;
/// Most threads whose stacks are logged at once.
const MAX_THREADS: usize = 128;
/// How often each watched part of the async side counts a beat.
const ASYNC_BEAT_INTERVAL: Duration = Duration::from_millis(250);
/// Looks in a row without a beat from a part of the async side after which every thread's stack
/// is logged. Shorter than for the main thread: nothing on the async side is meant to keep its
/// thread for seconds, where the main thread legitimately loads files that long.
const ASYNC_STALL_REPORT_TICKS: u32 = 5;
/// How much longer than [`TICK`] the watch thread can take to look again before that is logged:
/// if even this thread, which only sleeps, didn't run, nothing in the process did.
const WATCH_GAP_REPORT: Duration = Duration::from_secs(3);

/// Thread id of the game's main thread, 0 until the watch starts.
static MAIN_THREAD_ID: AtomicU32 = AtomicU32::new(0);
/// Counts the main thread's progress; only changes matter.
static BEATS: AtomicU32 = AtomicU32::new(0);
/// Intentional waits the main thread is in.
static IDLE_WAITS: AtomicU32 = AtomicU32::new(0);
static LOAD_END_LOGGED: AtomicBool = AtomicBool::new(false);
static WATCH: OnceLock<Watch> = OnceLock::new();
/// Beats of each [`AsyncPart`], indexed by it.
static ASYNC_BEATS: [AtomicU32; AsyncPart::ALL.len()] =
    [const { AtomicU32::new(0) }; AsyncPart::ALL.len()];
/// Whether the async side is running and so expected to beat.
static ASYNC_RUNNING: AtomicBool = AtomicBool::new(false);

/// The parts of the async side that are watched separately, as each can stop on its own.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AsyncPart {
    /// The task the async thread itself runs, which handles the app's commands and the game's
    /// state. It stops when one of its handlers doesn't return.
    MainTask,
    /// The tasks the runtime's worker threads run. A beat here needs the runtime's timers, so it
    /// stops when the runtime as a whole does.
    WorkerTasks,
}

impl AsyncPart {
    const ALL: [AsyncPart; 2] = [AsyncPart::MainTask, AsyncPart::WorkerTasks];

    fn description(self) -> &'static str {
        match self {
            AsyncPart::MainTask => "The async thread's main task",
            AsyncPart::WorkerTasks => "The async runtime's worker tasks",
        }
    }
}

/// Counts the progress of one part of the async side for as long as it is polled; never
/// completes. `part` says where the caller runs it: inside the async thread's main task, or as a
/// task of its own on the runtime's workers.
pub async fn beat_async(part: AsyncPart) {
    let mut interval = tokio::time::interval(ASYNC_BEAT_INTERVAL);
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        interval.tick().await;
        ASYNC_BEATS[part as usize].fetch_add(1, Ordering::Relaxed);
    }
}

/// Says whether the async side is running, and so whether its beats stopping means anything.
/// To be set once [`beat_async`] runs for every part, and cleared when the main task has ended.
pub fn set_async_running(running: bool) {
    ASYNC_RUNNING.store(running, Ordering::Relaxed);
}

/// Counts progress of the main thread. Does nothing on other threads.
#[inline]
pub fn beat() {
    if is_main_thread() {
        BEATS.fetch_add(1, Ordering::Relaxed);
    }
}

fn is_main_thread() -> bool {
    MAIN_THREAD_ID.load(Ordering::Relaxed) == unsafe { GetCurrentThreadId() }
}

/// Marks the main thread as waiting on purpose until the guard is dropped, so the wait doesn't
/// count as a stall. Does nothing on other threads.
pub fn idle() -> Idle {
    let counted = is_main_thread();
    if counted {
        IDLE_WAITS.fetch_add(1, Ordering::Relaxed);
    }
    Idle { counted }
}

pub struct Idle {
    counted: bool,
}

impl Drop for Idle {
    fn drop(&mut self) {
        if self.counted {
            IDLE_WAITS.fetch_sub(1, Ordering::Relaxed);
            BEATS.fetch_add(1, Ordering::Relaxed);
        }
    }
}

/// Whether the main thread is in a wait it means to be in: one marked with [`idle`], or a modal
/// size, move or menu loop, which Windows runs on it until the user lets go.
fn main_thread_idle() -> bool {
    IDLE_WAITS.load(Ordering::Relaxed) != 0 || crate::forge::in_size_move_menu_loop()
}

type GetThreadDescriptionFn = unsafe extern "system" fn(HANDLE, *mut *mut u16) -> i32;

struct Watch {
    /// A handle to the main thread with the access [`StackCopy::capture`] and [`StackBounds`]
    /// need.
    main_thread: OwnedHandle,
    main_thread_id: u32,
    stack_bounds: StackBounds,
    /// Missing on systems older than Windows 10 1607, and in older Wine.
    get_thread_description: Option<GetThreadDescriptionFn>,
    /// The beat count the watch last saw change, and when.
    progress_seen: Mutex<(u32, Instant)>,
    /// Held while stacks are captured, so that two captures never suspend threads at once.
    capturing: Mutex<()>,
}

/// Starts watching the calling thread, which must be the game's main thread, for stalls.
pub fn start() {
    let main_thread_id = unsafe { GetCurrentThreadId() };
    let Some(main_thread) = open_thread(main_thread_id) else {
        error!(
            "Couldn't open the main thread to watch it for stalls: {}",
            std::io::Error::last_os_error()
        );
        return;
    };
    let Some(stack_bounds) = StackBounds::resolve() else {
        error!("Couldn't find what watching for stalls needs from ntdll");
        return;
    };
    crate::thread_stack::prepare();
    // GetThreadDescription is in kernelbase, and kernel32 forwards to it on newer systems.
    let get_thread_description = ["kernelbase", "kernel32"].iter().find_map(|name| {
        let library = crate::windows::load_library(name).ok()?;
        let function = library.proc_address("GetThreadDescription").ok()?;
        // Both stay loaded for the whole process.
        drop(library);
        Some(unsafe {
            std::mem::transmute::<winapi::shared::minwindef::FARPROC, GetThreadDescriptionFn>(
                function,
            )
        })
    });
    let watch = Watch {
        main_thread,
        main_thread_id,
        stack_bounds,
        get_thread_description,
        progress_seen: Mutex::new((BEATS.load(Ordering::Relaxed), Instant::now())),
        capturing: Mutex::new(()),
    };
    if WATCH.set(watch).is_err() {
        error!("Stall watch started twice");
        return;
    }
    MAIN_THREAD_ID.store(main_thread_id, Ordering::Relaxed);
    let spawned = std::thread::Builder::new()
        .name("sb-stall-watch".into())
        .spawn(watch_loop);
    match spawned {
        Ok(_) => info!("Watching main thread {main_thread_id:#x} for stalls"),
        Err(e) => error!("Couldn't start the stall watch thread: {e}"),
    }
}

fn open_thread(id: u32) -> Option<OwnedHandle> {
    let handle = unsafe {
        OpenThread(
            THREAD_SUSPEND_RESUME | THREAD_GET_CONTEXT | THREAD_QUERY_INFORMATION,
            0,
            id,
        )
    };
    (!handle.is_null()).then(|| unsafe { OwnedHandle::from_raw_handle(handle as _) })
}

fn watch_loop() {
    let Some(watch) = WATCH.get() else {
        return;
    };
    let mut counter = StallCounter::new(BEATS.load(Ordering::Relaxed));
    let mut async_counters = AsyncPart::ALL.map(|part| {
        let beats = ASYNC_BEATS[part as usize].load(Ordering::Relaxed);
        StallCounter::with_report_ticks(beats, ASYNC_STALL_REPORT_TICKS)
    });
    let mut stall_start_stack = None;
    let mut hang_dump_attempted = false;
    let mut last_look = Instant::now();
    loop {
        std::thread::sleep(TICK);
        if crate::crash_dump::crash_in_progress() {
            return;
        }
        let now = Instant::now();
        let since_last_look = now.duration_since(last_look);
        last_look = now;
        if let Some(held_up) = watch_gap(since_last_look) {
            info!(
                "The stall watch itself last ran {:.1} s ago: the whole process was held up for \
                 about {:.1} s (it was suspended, or the machine was)",
                since_last_look.as_secs_f32(),
                held_up.as_secs_f32(),
            );
        }
        watch_async_side(watch, &mut async_counters);
        let beats = BEATS.load(Ordering::Relaxed);
        {
            let mut seen = watch
                .progress_seen
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            if seen.0 != beats {
                *seen = (beats, Instant::now());
            }
        }
        match counter.tick(beats, main_thread_idle()) {
            None => (),
            Some(StallEvent::Stalled { log_stacks: false }) => {
                info!(
                    "Main thread made no progress for {STALL_REPORT_TICKS} s (stacks not logged \
                     again after {MAX_STALL_REPORTS} stalls)"
                );
            }
            Some(StallEvent::Stalled { log_stacks: true }) => {
                let stacks = watch.capture_stacks(true);
                log_stacks(
                    &format!("Main thread made no progress for {STALL_REPORT_TICKS} s."),
                    &stacks,
                );
                stall_start_stack = stacks.into_iter().next().and_then(|x| x.frames);
            }
            Some(StallEvent::StillStalled) => {
                let stacks = watch.capture_stacks(false);
                let (described, _) = describe_stacks(&stacks);
                if let (Some(main), Some(description)) = (stacks.first(), described.first()) {
                    let change = match main.frames == stall_start_stack {
                        true => "is unchanged",
                        false => "changed",
                    };
                    info!(
                        "Main thread still made no progress after {STALL_FOLLOW_UP_TICKS} s; its \
                         stack {change}: {:#x}: {description}",
                        main.id,
                    );
                }
                if !hang_dump_attempted {
                    hang_dump_attempted = true;
                    watch.write_hang_dump();
                }
            }
            Some(StallEvent::Resumed { ticks }) => {
                info!("Main thread made progress again after about {ticks} s without any");
            }
        }
    }
}

/// How long the process was held up, going by the watch thread taking `since_last_look` to look
/// again, or `None` for a look that came about on time.
fn watch_gap(since_last_look: Duration) -> Option<Duration> {
    let held_up = since_last_look.checked_sub(TICK)?;
    (held_up >= WATCH_GAP_REPORT).then_some(held_up)
}

/// One look at the async side's beats, logging every thread's stack when a part of it has
/// stopped and a line when it carries on.
fn watch_async_side(watch: &Watch, counters: &mut [StallCounter; AsyncPart::ALL.len()]) {
    // Beats stopping outside of the async side's lifetime mean nothing, and count as waiting.
    let expected = ASYNC_RUNNING.load(Ordering::Relaxed);
    let mut stalled: Vec<&'static str> = Vec::new();
    let mut log_stacks_for_stall = false;
    for (part, counter) in AsyncPart::ALL.into_iter().zip(counters) {
        let beats = ASYNC_BEATS[part as usize].load(Ordering::Relaxed);
        match counter.tick(beats, !expected) {
            Some(StallEvent::Stalled { log_stacks }) => {
                stalled.push(part.description());
                log_stacks_for_stall |= log_stacks;
            }
            Some(StallEvent::Resumed { ticks }) => {
                info!(
                    "{} made progress again after about {ticks} s without any",
                    part.description()
                );
            }
            Some(StallEvent::StillStalled) | None => (),
        }
    }
    if stalled.is_empty() {
        return;
    }
    let headline = format!(
        "{} made no progress for {ASYNC_STALL_REPORT_TICKS} s.",
        stalled.join(" and ")
    );
    match log_stacks_for_stall {
        true => log_stacks(&headline, &watch.capture_stacks(true)),
        false => {
            info!("{headline} (stacks not logged again after {MAX_STALL_REPORTS} such stalls)")
        }
    }
}

impl Watch {
    /// Writes a dump of the process, after making sure the stacks logged before it are in the log
    /// file: writing the dump can wait on a lock the stalled thread holds, with every other
    /// thread, the log writer's included, suspended.
    ///
    /// Writing a dump suspends threads too, so no capture may run meanwhile: one that has a
    /// thread suspended when the dump suspends it could leave the dump waiting on a lock that
    /// thread holds, and both stuck.
    fn write_hang_dump(&self) {
        use crate::crash_dump::HANG_DUMP_NAME;
        crate::log_writer::flush(Duration::from_secs(1));
        let _capturing = self
            .capturing
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        match crate::crash_dump::write_hang_dump() {
            Ok(size) => info!("Wrote {HANG_DUMP_NAME}, {size} bytes"),
            Err(e) => warn!("Couldn't write {HANG_DUMP_NAME}: {e}"),
        }
    }
}

/// Logs every thread's stack once, if the game is quitting before it started, along with when the
/// main thread last made progress. Call from the thread handling the quit, not the main thread.
pub fn log_load_ended_before_start() {
    let Some(watch) = WATCH.get() else {
        return;
    };
    if LOAD_END_LOGGED.swap(true, Ordering::Relaxed) {
        return;
    }
    let (seen_beats, seen_at) = *watch
        .progress_seen
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    let last_progress = match BEATS.load(Ordering::Relaxed) == seen_beats {
        true => format!("about {} s ago", seen_at.elapsed().as_secs()),
        false => "within the last second".to_owned(),
    };
    let waiting = match main_thread_idle() {
        true => "is",
        false => "is not",
    };
    let stacks = watch.capture_stacks(true);
    log_stacks(
        &format!(
            "Game load ended before the game started. The main thread last made progress \
             {last_progress} and {waiting} in an intentional wait."
        ),
        &stacks,
    );
}

/// Logs `headline` and a stack per line, the first stack on the headline's line.
fn log_stacks(headline: &str, stacks: &[ThreadStack]) {
    let main_thread_id = MAIN_THREAD_ID.load(Ordering::Relaxed);
    let (described, loader_names) = describe_stacks(stacks);
    let mut headline = Some(match loader_names {
        true => headline.to_owned(),
        false => format!(
            "{headline} Modules are named from the memory map, as another thread holds the \
             loader's lock."
        ),
    });
    // Threads with the same stack share a line: the idle workers of a thread pool would otherwise
    // fill the log with copies of one stack. The main thread always gets a line of its own.
    let mut shares_earlier_line = vec![false; stacks.len()];
    for (i, (stack, description)) in stacks.iter().zip(&described).enumerate() {
        if shares_earlier_line[i] {
            continue;
        }
        let is_main = stack.id == main_thread_id;
        let mut sharing = vec![stack];
        if !is_main {
            for (j, other) in stacks.iter().enumerate().skip(i + 1) {
                if other.id != main_thread_id && other.frames == stack.frames {
                    shares_earlier_line[j] = true;
                    sharing.push(other);
                }
            }
        }
        let threads = ThreadsLabel(&sharing);
        let kind = match (is_main, sharing.len()) {
            (true, _) => "main thread".to_owned(),
            (false, 1) => "thread".to_owned(),
            (false, count) => format!("{count} threads"),
        };
        match headline.take() {
            Some(headline) => info!("{headline} Stack of {kind} {threads}: {description}"),
            None => info!("Stack of {kind} {threads}: {description}"),
        }
    }
    if let Some(headline) = headline {
        info!("{headline}");
    }
}

/// The ids of threads sharing a line of the log, followed by their name when they all have the
/// same one: `0x1a2c, 0x1b40 (<name>)`.
struct ThreadsLabel<'a>(&'a [&'a ThreadStack]);

impl fmt::Display for ThreadsLabel<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        for (i, thread) in self.0.iter().enumerate() {
            if i != 0 {
                f.write_str(", ")?;
            }
            write!(f, "{:#x}", thread.id)?;
        }
        let shared_name = self.0.first().and_then(|first| first.name.as_deref());
        match shared_name {
            Some(name) if self.0.iter().all(|x| x.name.as_deref() == Some(name)) => {
                write!(f, " ({name})")
            }
            _ => Ok(()),
        }
    }
}

/// Each stack as text (see [`ThreadStack::describe`]), with the modules named by the loader, and
/// whether they are: when another thread keeps the loader's lock, they're named from the memory map
/// instead.
fn describe_stacks(stacks: &[ThreadStack]) -> (Vec<String>, bool) {
    let describe = |names| {
        stacks
            .iter()
            .map(|x| x.describe(names).to_string())
            .collect()
    };
    match crate::crash_dump::with_loader_lock(|| describe(ModuleNames::Loader)) {
        Some(described) => (described, true),
        None => (describe(ModuleNames::MemoryMap), false),
    }
}

/// A thread's call stack as captured, for logging.
struct ThreadStack {
    id: u32,
    name: Option<String>,
    /// Innermost first; `None` when the thread couldn't be captured.
    frames: Option<Vec<usize>>,
}

/// Where the modules in a stack's description get their names from.
#[derive(Clone, Copy)]
enum ModuleNames {
    /// The loader, see [`CodeAddress`].
    Loader,
    /// The memory map, see [`MappedCodeAddress`].
    MemoryMap,
}

impl ThreadStack {
    /// The stack's frames, innermost first, separated by ` < `.
    fn describe(&self, names: ModuleNames) -> impl fmt::Display + '_ {
        StackDescription(self, names)
    }
}

struct StackDescription<'a>(&'a ThreadStack, ModuleNames);

impl fmt::Display for StackDescription<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let stack = self.0;
        match &stack.frames {
            None => f.write_str("not captured"),
            Some(frames) => {
                for (i, &frame) in frames.iter().enumerate() {
                    if i != 0 {
                        f.write_str(" < ")?;
                    }
                    match self.1 {
                        ModuleNames::Loader => write!(f, "{}", CodeAddress(frame))?,
                        ModuleNames::MemoryMap => write!(f, "{}", MappedCodeAddress(frame))?,
                    }
                }
                Ok(())
            }
        }
    }
}

/// A thread about to be captured: everything a capture needs, prepared before anything is
/// suspended.
struct CaptureTarget {
    id: u32,
    /// `None` for the main thread, whose handle the watch keeps.
    owned: Option<OwnedHandle>,
    handle: HANDLE,
    stack: Option<(usize, usize)>,
    copy: StackCopy,
    captured: bool,
}

impl Watch {
    /// Captures the main thread's stack and, with `all_threads`, those of every other thread but
    /// the calling one. The main thread comes first.
    fn capture_stacks(&self, all_threads: bool) -> Vec<ThreadStack> {
        let _capturing = self
            .capturing
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let current = unsafe { GetCurrentThreadId() };
        let mut targets = Vec::new();
        if self.main_thread_id != current {
            targets.push(CaptureTarget {
                id: self.main_thread_id,
                owned: None,
                handle: self.main_thread.as_raw_handle() as HANDLE,
                stack: self
                    .stack_bounds
                    .of(self.main_thread.as_raw_handle() as HANDLE),
                copy: StackCopy::new(STACK_COPY_BYTES),
                captured: false,
            });
        }
        if all_threads {
            let others = process_thread_ids()
                .into_iter()
                .filter(|&id| id != current && id != self.main_thread_id)
                .take(MAX_THREADS.saturating_sub(targets.len()));
            for id in others {
                // A thread that has exited since the snapshot can't be opened.
                let Some(owned) = open_thread(id) else {
                    continue;
                };
                let handle = owned.as_raw_handle() as HANDLE;
                targets.push(CaptureTarget {
                    id,
                    stack: self.stack_bounds.of(handle),
                    owned: Some(owned),
                    handle,
                    copy: StackCopy::new(STACK_COPY_BYTES),
                    captured: false,
                });
            }
        }
        // Every thread is suspended, copied and resumed in turn before any is walked, named or
        // logged: while a thread is suspended, nothing may allocate, log or take a lock (see
        // `thread_stack`). The log writer and the async runtime's threads get suspended like any
        // other, which is harmless as nothing is logged until all of them run again.
        for target in &mut targets {
            target.captured = unsafe {
                target
                    .copy
                    .capture(target.handle, target.stack.unwrap_or((0, 0)))
            };
        }
        let code = CodeRanges::executable_memory();
        targets
            .into_iter()
            .map(|mut target| {
                let frames = target.captured.then(|| {
                    let mut frames = Vec::with_capacity(MAX_FRAMES);
                    target
                        .copy
                        .walk(&code, MAX_FRAMES, |address, _| frames.push(address));
                    frames
                });
                let name = self.thread_name(target.handle);
                drop(target.owned);
                ThreadStack {
                    id: target.id,
                    name,
                    frames,
                }
            })
            .collect()
    }

    /// The name `thread` was given, if any. `thread` needs `THREAD_QUERY_LIMITED_INFORMATION`
    /// access.
    fn thread_name(&self, thread: HANDLE) -> Option<String> {
        let get_thread_description = self.get_thread_description?;
        unsafe {
            let mut name = std::ptr::null_mut();
            if get_thread_description(thread, &mut name) < 0 || name.is_null() {
                return None;
            }
            let len = (0..).take_while(|&i| *name.add(i) != 0).count();
            let result = String::from_utf16_lossy(std::slice::from_raw_parts(name, len));
            winapi::um::winbase::LocalFree(name as *mut _);
            (!result.is_empty()).then_some(result)
        }
    }
}

/// Ids of every thread in this process.
fn process_thread_ids() -> Vec<u32> {
    let mut ids = Vec::new();
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return ids;
        }
        let process = GetCurrentProcessId();
        let mut entry: THREADENTRY32 = std::mem::zeroed();
        entry.dwSize = size_of::<THREADENTRY32>() as u32;
        let mut ok = Thread32First(snapshot, &mut entry) != 0;
        while ok {
            if entry.th32OwnerProcessID == process {
                ids.push(entry.th32ThreadID);
            }
            ok = Thread32Next(snapshot, &mut entry) != 0;
        }
        CloseHandle(snapshot);
    }
    ids
}

/// Counts the watch's looks at one beat counter and decides what each one reports.
struct StallCounter {
    /// Looks in a row without progress after which a stall is reported.
    report_ticks: u32,
    last_beats: u32,
    /// Looks in a row that found neither progress nor an intentional wait.
    stalled_ticks: u32,
    /// Stalls whose stacks were logged.
    reports: u32,
    /// Whether the current stall was reported.
    stall_reported: bool,
    /// Whether the current stall's stacks were logged.
    stacks_logged: bool,
}

#[derive(Debug, PartialEq, Eq)]
enum StallEvent {
    /// There has been no progress for as many looks as the counter reports a stall after; stacks
    /// are logged unless [`MAX_STALL_REPORTS`] stalls already had theirs logged.
    Stalled { log_stacks: bool },
    /// A stall whose stacks were logged has lasted [`STALL_FOLLOW_UP_TICKS`] looks.
    StillStalled,
    /// A reported stall ended after `ticks` looks without progress.
    Resumed { ticks: u32 },
}

impl StallCounter {
    /// A counter for the main thread's beats.
    fn new(beats: u32) -> StallCounter {
        StallCounter::with_report_ticks(beats, STALL_REPORT_TICKS)
    }

    /// A counter that reports a stall after `report_ticks` looks without progress.
    fn with_report_ticks(beats: u32, report_ticks: u32) -> StallCounter {
        StallCounter {
            report_ticks,
            last_beats: beats,
            stalled_ticks: 0,
            reports: 0,
            stall_reported: false,
            stacks_logged: false,
        }
    }

    /// One look, finding the beat count at `beats` and what is watched in an intentional wait or
    /// not.
    fn tick(&mut self, beats: u32, idle: bool) -> Option<StallEvent> {
        let progressed = beats != self.last_beats;
        self.last_beats = beats;
        if progressed || idle {
            let ticks = std::mem::take(&mut self.stalled_ticks);
            self.stacks_logged = false;
            let reported = std::mem::take(&mut self.stall_reported);
            return reported.then_some(StallEvent::Resumed { ticks });
        }
        self.stalled_ticks = self.stalled_ticks.saturating_add(1);
        if self.stalled_ticks == self.report_ticks {
            let log_stacks = self.reports < MAX_STALL_REPORTS;
            if log_stacks {
                self.reports += 1;
            }
            self.stall_reported = true;
            self.stacks_logged = log_stacks;
            return Some(StallEvent::Stalled { log_stacks });
        }
        if self.stalled_ticks == STALL_FOLLOW_UP_TICKS && self.stacks_logged {
            return Some(StallEvent::StillStalled);
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Looks `ticks` times without progress, returning what they reported.
    fn stall(counter: &mut StallCounter, ticks: u32) -> Vec<StallEvent> {
        let beats = counter.last_beats;
        (0..ticks)
            .filter_map(|_| counter.tick(beats, false))
            .collect()
    }

    fn thread(id: u32, name: Option<&str>) -> ThreadStack {
        ThreadStack {
            id,
            name: name.map(str::to_owned),
            frames: None,
        }
    }

    #[test]
    fn threads_sharing_a_line_are_named_once_when_they_share_a_name() {
        let workers = [thread(0x10, Some("worker")), thread(0x2a, Some("worker"))];
        let sharing: Vec<&ThreadStack> = workers.iter().collect();
        assert_eq!(ThreadsLabel(&sharing).to_string(), "0x10, 0x2a (worker)");

        let mixed = [thread(0x10, Some("worker")), thread(0x2a, None)];
        let sharing: Vec<&ThreadStack> = mixed.iter().collect();
        assert_eq!(ThreadsLabel(&sharing).to_string(), "0x10, 0x2a");

        let unnamed = [thread(0x10, None)];
        let sharing: Vec<&ThreadStack> = unnamed.iter().collect();
        assert_eq!(ThreadsLabel(&sharing).to_string(), "0x10");
    }

    #[test]
    fn stall_is_reported_at_the_threshold() {
        let mut counter = StallCounter::new(0);
        assert_eq!(stall(&mut counter, STALL_REPORT_TICKS - 1), vec![]);
        assert_eq!(
            counter.tick(0, false),
            Some(StallEvent::Stalled { log_stacks: true })
        );
        assert_eq!(
            stall(&mut counter, STALL_FOLLOW_UP_TICKS - STALL_REPORT_TICKS),
            vec![StallEvent::StillStalled],
        );
        assert_eq!(stall(&mut counter, 100), vec![]);
    }

    #[test]
    fn beat_resets_the_count() {
        let mut counter = StallCounter::new(0);
        assert_eq!(stall(&mut counter, STALL_REPORT_TICKS - 1), vec![]);
        assert_eq!(counter.tick(1, false), None);
        assert_eq!(stall(&mut counter, STALL_REPORT_TICKS - 1), vec![]);
        assert_eq!(
            counter.tick(1, false),
            Some(StallEvent::Stalled { log_stacks: true })
        );
    }

    #[test]
    fn a_counter_reports_after_its_own_number_of_looks() {
        let mut counter = StallCounter::with_report_ticks(0, ASYNC_STALL_REPORT_TICKS);
        assert_eq!(stall(&mut counter, ASYNC_STALL_REPORT_TICKS - 1), vec![]);
        assert_eq!(
            counter.tick(0, false),
            Some(StallEvent::Stalled { log_stacks: true })
        );
        // Nothing more until it ends, however long it lasts past the main thread's threshold.
        assert_eq!(stall(&mut counter, STALL_REPORT_TICKS), vec![]);
        assert_eq!(
            counter.tick(1, false),
            Some(StallEvent::Resumed {
                ticks: ASYNC_STALL_REPORT_TICKS + STALL_REPORT_TICKS
            })
        );
    }

    #[test]
    fn beats_that_are_not_expected_never_count_as_a_stall() {
        let mut counter = StallCounter::with_report_ticks(0, ASYNC_STALL_REPORT_TICKS);
        for _ in 0..100 {
            assert_eq!(counter.tick(0, true), None);
        }
    }

    #[test]
    fn only_a_late_look_means_the_process_was_held_up() {
        assert_eq!(watch_gap(TICK), None);
        assert_eq!(watch_gap(Duration::from_millis(900)), None);
        assert_eq!(
            watch_gap(TICK + WATCH_GAP_REPORT - Duration::from_millis(1)),
            None
        );
        assert_eq!(watch_gap(TICK + WATCH_GAP_REPORT), Some(WATCH_GAP_REPORT));
        assert_eq!(
            watch_gap(Duration::from_secs(40)),
            Some(Duration::from_secs(39))
        );
    }

    #[test]
    fn idle_never_counts() {
        let mut counter = StallCounter::new(0);
        for _ in 0..1000 {
            assert_eq!(counter.tick(0, true), None);
        }
        // Idle in the middle of a would-be stall starts the count over.
        assert_eq!(stall(&mut counter, STALL_REPORT_TICKS - 1), vec![]);
        assert_eq!(counter.tick(0, true), None);
        assert_eq!(stall(&mut counter, STALL_REPORT_TICKS - 1), vec![]);
    }

    #[test]
    fn resuming_after_a_reported_stall_says_how_long_it_lasted() {
        let mut counter = StallCounter::new(0);
        stall(&mut counter, 17);
        assert_eq!(
            counter.tick(1, false),
            Some(StallEvent::Resumed { ticks: 17 })
        );
        assert_eq!(counter.tick(2, false), None);
        // An intentional wait ends a stall too.
        stall(&mut counter, 12);
        assert_eq!(
            counter.tick(2, true),
            Some(StallEvent::Resumed { ticks: 12 })
        );
        // A stall too short to be reported ends without a word.
        stall(&mut counter, STALL_REPORT_TICKS - 1);
        assert_eq!(counter.tick(3, false), None);
    }

    #[test]
    fn stacks_are_logged_for_a_limited_number_of_stalls() {
        let mut counter = StallCounter::new(0);
        let mut beats = 0;
        for report in 0..MAX_STALL_REPORTS + 2 {
            let log_stacks = report < MAX_STALL_REPORTS;
            let events = stall(&mut counter, STALL_FOLLOW_UP_TICKS);
            let mut expected = vec![StallEvent::Stalled { log_stacks }];
            if log_stacks {
                expected.push(StallEvent::StillStalled);
            }
            assert_eq!(events, expected);
            beats += 1;
            assert_eq!(
                counter.tick(beats, false),
                Some(StallEvent::Resumed {
                    ticks: STALL_FOLLOW_UP_TICKS
                })
            );
        }
    }

    #[test]
    fn stack_description_lists_frames_innermost_first() {
        let stack = ThreadStack {
            id: 0x1a2c,
            name: Some("worker".into()),
            frames: Some(vec![0x10, 0x20]),
        };
        for names in [ModuleNames::Loader, ModuleNames::MemoryMap] {
            assert_eq!(stack.describe(names).to_string(), "10 < 20");
        }
        let stack = ThreadStack {
            id: 0x30,
            name: None,
            frames: None,
        };
        assert_eq!(
            stack.describe(ModuleNames::Loader).to_string(),
            "not captured"
        );
    }

    #[test]
    fn process_threads_include_this_one() {
        assert!(process_thread_ids().contains(&unsafe { GetCurrentThreadId() }));
    }

    /// Captures the watched thread alone: capturing every thread would suspend the other tests'
    /// threads too, some of which write minidumps, which suspend threads themselves.
    #[test]
    fn watched_thread_is_captured() {
        let stop = std::sync::Arc::new(AtomicBool::new(false));
        let looping = std::sync::Arc::new(AtomicBool::new(false));
        let thread = {
            let stop = stop.clone();
            let looping = looping.clone();
            std::thread::spawn(move || {
                while !stop.load(Ordering::Relaxed) {
                    looping.store(true, Ordering::Relaxed);
                    std::thread::sleep(Duration::from_millis(1));
                }
            })
        };
        // A thread captured at its very first instructions has no callers on its stack yet.
        while !looping.load(Ordering::Relaxed) {
            std::thread::yield_now();
        }
        let id =
            unsafe { winapi::um::processthreadsapi::GetThreadId(thread.as_raw_handle() as HANDLE) };
        let watch = Watch {
            main_thread: open_thread(id).unwrap(),
            main_thread_id: id,
            stack_bounds: StackBounds::resolve().unwrap(),
            get_thread_description: None,
            progress_seen: Mutex::new((0, Instant::now())),
            capturing: Mutex::new(()),
        };
        let stacks = watch.capture_stacks(false);
        stop.store(true, Ordering::Relaxed);
        thread.join().unwrap();
        assert_eq!(stacks.len(), 1);
        assert_eq!(stacks[0].id, id);
        let frames = stacks[0].frames.as_ref().expect("thread not captured");
        assert!(frames.len() > 1, "{frames:x?}");
    }
}
