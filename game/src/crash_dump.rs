//! Crash handling for the injected DLL.
//!
//! The process-wide unhandled exception filter runs on whichever thread faulted, and that thread
//! may have almost no stack left (stack overflow) or a corrupted heap. Anything that formats,
//! allocates, loads libraries or calls MiniDumpWriteDump on it risks a second fault inside the
//! filter, which Windows answers by terminating the process with no dump at all. So the faulting
//! thread does as little as possible: it records the exception pointers, writes a fixed-size
//! breadcrumb straight to the log file, wakes a dump thread that was started (with everything it
//! needs pre-resolved) during DLL init, and parks itself so the exception pointers on its stack
//! stay valid while the dump thread writes the minidump on its own healthy stack. A crash before
//! the dump thread is running gets its dump written on the faulting thread instead.
//!
//! A dump the dump thread writes also carries heap memory the crashing thread referenced and the
//! objects of registered pointer tables (see [`referenced_memory`] and
//! [`register_pointer_table`]). A dump written on the faulting thread leaves that out, as reading
//! it takes more stack than a faulting thread can be counted on to have.

mod referenced_memory;

use std::ffi::CStr;
use std::fmt::{self, Write};
use std::fs::File;
use std::io;
use std::mem;
use std::ops::Range;
use std::os::windows::io::IntoRawHandle;
use std::path::{Path, PathBuf};
use std::ptr::null_mut;
use std::sync::OnceLock;
use std::sync::atomic::{AtomicBool, AtomicPtr, AtomicU32, AtomicUsize, Ordering};
use std::time::Duration;

use libc::c_void;
use scopeguard::defer;
use winapi::shared::minwindef::FARPROC;
use winapi::shared::minwindef::HMODULE;
use winapi::um::errhandlingapi::{
    AddVectoredExceptionHandler, GetLastError, SetUnhandledExceptionFilter,
};
use winapi::um::fileapi::{CREATE_ALWAYS, CreateFileW, DeleteFileW, WriteFile};
use winapi::um::handleapi::{CloseHandle, INVALID_HANDLE_VALUE};
use winapi::um::libloaderapi::{
    GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS, GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
    GetModuleFileNameW, GetModuleHandleExW, GetModuleHandleW,
};
use winapi::um::memoryapi::VirtualQuery;
use winapi::um::minwinbase::EXCEPTION_ACCESS_VIOLATION;
use winapi::um::processthreadsapi::{
    GetCurrentProcess, GetCurrentProcessId, GetCurrentThreadId, GetProcessId,
    SetThreadStackGuarantee, TerminateProcess,
};
use winapi::um::synchapi::{CreateEventW, SetEvent, WaitForSingleObject};
use winapi::um::tlhelp32::MODULEENTRY32W;
use winapi::um::winbase::{INFINITE, MOVEFILE_REPLACE_EXISTING, MoveFileExW, WAIT_OBJECT_0};
use winapi::um::winnt::{
    CONTEXT, EXCEPTION_NONCONTINUABLE, EXCEPTION_POINTERS, EXCEPTION_RECORD, FILE_ATTRIBUTE_NORMAL,
    GENERIC_WRITE, HANDLE, IMAGE_DOS_HEADER, IMAGE_NT_HEADERS, MEM_COMMIT, MEM_IMAGE, MEM_MAPPED,
    MEM_PRIVATE, MEMORY_BASIC_INFORMATION, PAGE_EXECUTE, PAGE_EXECUTE_READ, PAGE_EXECUTE_READWRITE,
    PAGE_EXECUTE_WRITECOPY, PAGE_GUARD, PAGE_NOACCESS, PAGE_READONLY, PAGE_READWRITE,
    PAGE_WRITECOPY, RtlCaptureContext,
};
use winapi::vc::excpt::EXCEPTION_CONTINUE_SEARCH;

use crate::bw_scr::Thiscall;
use crate::startup_trace;
use crate::windows;

/// Stack reserved for exception handling on threads that call
/// `reserve_exception_handler_stack`. Only the exception dispatcher, the top-level filter and
/// the hand-off to the dump thread need to fit; the dump itself is written elsewhere.
const HANDLER_STACK_GUARANTEE: u32 = 64 * 1024;
/// How long the faulting thread waits for the dump thread before giving up and terminating.
const DUMP_WAIT_MS: u32 = 60_000;
/// How long a crash waits for the lines logged before it to reach the log file, so that its
/// breadcrumbs, which carry no time of their own, come after them.
const CRASH_LOG_FLUSH: Duration = Duration::from_millis(200);
/// How long the process ending waits for the last lines logged to reach the log file.
const EXIT_LOG_FLUSH: Duration = Duration::from_secs(1);
const MINIDUMP_WITH_DATA_SEGS: u32 = 1;
/// Puts the type and protection of every region of the address space in the dump.
const MINIDUMP_WITH_FULL_MEMORY_INFO: u32 = 0x800;
const PAGE_SIZE: usize = 0x1000;
const CPP_EXCEPTION_CODE: u32 = 0xe06d7363;
/// `ExceptionInformation[0]` of an access violation that executed its address.
const ACCESS_EXECUTE: usize = 8;
/// End of the lowest 64 KiB of the address space, which Windows never maps: a pointer below it is
/// a null pointer, possibly with an offset.
const NULL_PAGE_END: usize = 0x1_0000;

/// Exit code of a process whose crash [`is_unfinished_import_table_crash`] recognizes, asking the
/// app to launch the game again. `UNFINISHED_IMPORT_TABLE_EXIT_CODE` in
/// `app/game/crash-exit-code.ts` must have the same value.
///
/// Its top bits (severity 0, customer bit set) make it unlike any exception code Windows ends a
/// process with, and it differs from the panic hook's exit code.
pub const UNFINISHED_IMPORT_TABLE_EXIT_CODE: u32 = 0x2bad_1a7e;

/// Thread whose exception is currently being handled (0 = no crash yet). Only the first crashing
/// thread gets to write a dump; anything else that faults afterwards just waits to be killed.
static CRASHING_THREAD: AtomicU32 = AtomicU32::new(0);
static INITIAL_EXCEPTION: AtomicPtr<EXCEPTION_POINTERS> = AtomicPtr::new(null_mut());
/// Thread id of the pre-spawned dump thread, 0 if it isn't running (then the faulting thread has
/// to write the dump itself).
static DUMP_THREAD: AtomicU32 = AtomicU32::new(0);
/// Auto-reset events (as HANDLE): the faulting thread signals `DUMP_REQUEST` once the exception
/// is recorded, the dump thread signals `DUMP_DONE` once the dump file is on disk (or has failed).
static DUMP_REQUEST: AtomicUsize = AtomicUsize::new(0);
static DUMP_DONE: AtomicUsize = AtomicUsize::new(0);
/// Second handle to the log file, written with plain `WriteFile` from the crash path so that a
/// trace lands on disk even when the logger can't be used (no stack, held lock, broken heap).
static BREADCRUMB_FILE: AtomicUsize = AtomicUsize::new(0);
/// Address range of this DLL, so breadcrumbs can give crash addresses as offsets into it. Its
/// load address differs per process, which leaves a bare address only partially comparable
/// across reports.
static OWN_IMAGE_START: AtomicUsize = AtomicUsize::new(0);
static OWN_IMAGE_END: AtomicUsize = AtomicUsize::new(0);
/// A page the crash path found worth having in the dump beyond what `MINIDUMP_WITH_DATA_SEGS`
/// covers (0 = none). It goes in along with the pages on either side of it.
static DUMP_EXTRA_PAGE: AtomicUsize = AtomicUsize::new(0);
/// How the crash being handled ends the process, decided by the faulting thread before the dump
/// thread is woken: the exit code, and whether the crash dialog is shown first.
static CRASH_EXIT_CODE: AtomicU32 = AtomicU32::new(0);
static CRASH_SHOWS_DIALOG: AtomicBool = AtomicBool::new(true);

type MiniDumpWriteDumpFn = unsafe extern "system" fn(
    HANDLE,
    u32,
    HANDLE,
    u32,
    *mut MinidumpExceptionInfo,
    *mut c_void,
    *mut c_void,
) -> u32;

/// Everything the dump thread needs, resolved at init so the crash path does no library loading
/// or path building.
struct Prepared {
    minidump_write_dump: MiniDumpWriteDumpFn,
    dump_paths: DumpPaths,
    hang_dump_paths: DumpPaths,
    /// `LdrLockLoaderLock` and `LdrUnlockLoaderLock`, if ntdll has them.
    loader_lock: Option<(LdrLockLoaderLockFn, LdrUnlockLoaderLockFn)>,
}

type LdrLockLoaderLockFn = unsafe extern "system" fn(u32, *mut u32, *mut usize) -> i32;
type LdrUnlockLoaderLockFn = unsafe extern "system" fn(u32, usize) -> i32;

/// Where a dump goes, as nul-terminated UTF-16. It's written to `temp` and only renamed over
/// `dump` once complete, so a write that fails partway (a full disk, a paging file too small for
/// MiniDumpWriteDump) leaves the previous crash's dump intact instead of a truncated file.
struct DumpPaths {
    dump: Vec<u16>,
    temp: Vec<u16>,
    /// A stack dump older builds wrote next to the crash dump, removed once a new crash dump is in
    /// place.
    old_crash_stack: Option<Vec<u16>>,
}

impl DumpPaths {
    fn new() -> DumpPaths {
        DumpPaths::in_dir(&logs_dir())
    }

    fn in_dir(dir: &Path) -> DumpPaths {
        DumpPaths {
            dump: windows::winapi_str(dir.join("latest_crash.dmp")),
            temp: windows::winapi_str(dir.join("latest_crash.dmp.tmp")),
            old_crash_stack: Some(windows::winapi_str(dir.join("crash_stack.bin"))),
        }
    }

    fn hang_in_dir(dir: &Path) -> DumpPaths {
        DumpPaths {
            dump: windows::winapi_str(dir.join(HANG_DUMP_NAME)),
            temp: windows::winapi_str(dir.join(format!("{HANG_DUMP_NAME}.tmp"))),
            old_crash_stack: None,
        }
    }
}

/// File name, in the logs directory, of the dump written of a process whose main thread stalled.
pub const HANG_DUMP_NAME: &str = "latest_hang.dmp";

static PREPARED: OnceLock<Prepared> = OnceLock::new();

/// Initializes our own crash handler and patches over
/// SetUnhandledExceptionFilter so that nobody can override it.
///
/// Also catches the process being ended over an exception by something other than this handler
/// (see [`terminate_process`]).
pub unsafe fn init_crash_handler() {
    unsafe {
        use self::hooks::{ExitProcessDecl, SetUnhandledExceptionFilterDecl, TerminateProcessDecl};

        record_own_image_range();
        record_system_modules();
        SetUnhandledExceptionFilter(Some(exception_handler));
        let kernel32 = windows::load_library("kernel32").unwrap();
        let address = kernel32
            .proc_address("SetUnhandledExceptionFilter")
            .unwrap();
        let mut patcher = crate::PATCHER.lock();
        {
            let mut patcher = patcher.patch_library("kernel32", 0);
            patcher.hook_closure_address(
                SetUnhandledExceptionFilterDecl,
                |_new, _orig| null_mut(),
                address as usize - kernel32.handle() as usize,
            );
        }
        // kernel32's TerminateProcess only forwards to kernelbase's, which code linked against
        // the API sets calls directly.
        hook_winapi_exports!(&mut *patcher, "kernelbase",
            "TerminateProcess", TerminateProcessDecl, terminate_process;
        );
        hook_winapi_exports!(&mut *patcher, "kernel32",
            "ExitProcess", ExitProcessDecl, exit_process;
        );
    }
}

unsafe fn record_own_image_range() {
    unsafe extern "C" {
        /// Linker-provided start of this DLL's image.
        static __ImageBase: IMAGE_DOS_HEADER;
    }
    unsafe {
        let base = &raw const __ImageBase;
        let nt_headers =
            (base as *const u8).add((*base).e_lfanew as usize) as *const IMAGE_NT_HEADERS;
        let size = (*nt_headers).OptionalHeader.SizeOfImage as usize;
        OWN_IMAGE_START.store(base as usize, Ordering::Relaxed);
        OWN_IMAGE_END.store(base as usize + size, Ordering::Relaxed);
    }
}

mod hooks {
    use winapi::um::winnt::HANDLE;

    system_hooks!(
        !0 => SetUnhandledExceptionFilterDecl(*mut libc::c_void) -> *mut libc::c_void;
        !0 => TerminateProcessDecl(HANDLE, u32) -> i32;
        !0 => ExitProcessDecl(u32);
    );
}

/// Makes crash dumps carry the objects an array of `count` pointers at `base` points at:
/// `pointee_len` bytes from each non-null pointer into heap memory. For arrays whose address stays
/// the same for the life of the process, such as the game's globals; registering the same `base`
/// again updates its count and length. Returns false when the table is empty or all of the few
/// slots for tables are taken.
///
/// A crash reads the table and the objects as they are then, without trusting them to be valid.
pub fn register_pointer_table(base: usize, count: usize, pointee_len: usize) -> bool {
    referenced_memory::POINTER_TABLES.register(base, count, pointee_len)
}

/// Gives the crash path a handle to the log file. Must be a duplicate of the logger's own handle
/// (they share a file position, so breadcrumbs land after whatever the logger last flushed).
pub fn set_breadcrumb_file(file: File) {
    BREADCRUMB_FILE.store(file.into_raw_handle() as usize, Ordering::Release);
}

/// Whether a crash is being handled in this process. The process ends once it has been.
pub fn crash_in_progress() -> bool {
    CRASHING_THREAD.load(Ordering::Acquire) != 0
}

/// Resolves dbghelp, the dump path and the events the dump thread waits on, so that neither the
/// dump thread nor an in-thread dump has to load anything at crash time.
///
/// Until `start_dump_thread` has run (or if this fails), the crash handler writes the dump on the
/// faulting thread, which works for ordinary faults but not for stack overflows.
pub fn prepare_dump_thread() {
    let prepared = match prepare() {
        Ok(p) => p,
        Err(e) => {
            error!("Crash dump thread can't be prepared, dumps will be written in-thread: {e}");
            return;
        }
    };
    if PREPARED.set(prepared).is_err() {
        error!("Crash dump thread already prepared");
    }
}

/// Starts the thread that will write the minidump when another thread crashes. Does nothing if
/// `prepare_dump_thread` failed.
pub fn start_dump_thread() {
    if PREPARED.get().is_none() {
        return;
    }
    let spawned = std::thread::Builder::new()
        .name("sb-crash-dump".into())
        // MiniDumpWriteDump walks every thread's stack and module list; give it plenty of room.
        .stack_size(4 * 1024 * 1024)
        .spawn(|| unsafe { dump_thread_main() });
    if let Err(e) = spawned {
        error!("Couldn't spawn crash dump thread, dumps will be written in-thread: {e}");
    }
}

fn prepare() -> Result<Prepared, io::Error> {
    unsafe {
        let minidump_write_dump = load_minidump_write_dump()?;
        let dump_paths = DumpPaths::new();
        let hang_dump_paths = DumpPaths::hang_in_dir(&logs_dir());
        let loader_lock = windows::load_library("ntdll").ok().and_then(|ntdll| {
            let lock = ntdll.proc_address("LdrLockLoaderLock").ok()?;
            let unlock = ntdll.proc_address("LdrUnlockLoaderLock").ok()?;
            Some((
                mem::transmute::<FARPROC, LdrLockLoaderLockFn>(lock),
                mem::transmute::<FARPROC, LdrUnlockLoaderLockFn>(unlock),
            ))
        });
        let request = CreateEventW(null_mut(), 0, 0, null_mut());
        if request.is_null() {
            return Err(io::Error::last_os_error());
        }
        let done = CreateEventW(null_mut(), 0, 0, null_mut());
        if done.is_null() {
            let err = io::Error::last_os_error();
            CloseHandle(request);
            return Err(err);
        }
        DUMP_REQUEST.store(request as usize, Ordering::Release);
        DUMP_DONE.store(done as usize, Ordering::Release);
        Ok(Prepared {
            minidump_write_dump,
            dump_paths,
            hang_dump_paths,
            loader_lock,
        })
    }
}

/// Reserves stack on the calling thread for exception handling, so that a stack overflow on it
/// still leaves room to reach the crash handler. Has to be called on each thread separately.
pub fn reserve_exception_handler_stack() {
    let mut size = HANDLER_STACK_GUARANTEE;
    unsafe {
        if SetThreadStackGuarantee(&mut size) == 0 {
            let err = GetLastError();
            debug!("SetThreadStackGuarantee failed: {err:x}");
        }
    }
}

/// Fixed-capacity, truncating text buffer so the crash path can format without the heap.
struct StackBuf<const N: usize> {
    buf: [u8; N],
    len: usize,
}

impl<const N: usize> StackBuf<N> {
    fn new() -> Self {
        StackBuf {
            buf: [0; N],
            len: 0,
        }
    }

    fn as_bytes(&self) -> &[u8] {
        &self.buf[..self.len]
    }

    /// Ends the text with a newline, replacing the last byte when the buffer is full, so a line
    /// that was cut off still ends where the next one starts.
    fn end_line(&mut self) {
        if N == 0 {
            return;
        }
        if self.len == N {
            self.len -= 1;
        }
        self.buf[self.len] = b'\n';
        self.len += 1;
    }
}

impl<const N: usize> fmt::Write for StackBuf<N> {
    fn write_str(&mut self, s: &str) -> fmt::Result {
        let room = N - self.len;
        let take = s.len().min(room);
        self.buf[self.len..self.len + take].copy_from_slice(&s.as_bytes()[..take]);
        self.len += take;
        Ok(())
    }
}

/// Writes one `[CRASH] ...` line to the log file without touching the logger or the heap.
/// Integer/`&str` arguments only; anything whose `Display` allocates defeats the purpose.
fn breadcrumb(args: fmt::Arguments<'_>) {
    write_line_now("[CRASH] ", args);
}

/// Writes one `<tag><args>` line straight to the log file, on the calling thread and before
/// returning, without the logger, the heap, a lock or thread-locals. The line is in the file even
/// if the process is ended right after, which a line handed to the logger isn't. It carries no
/// timestamp and can land ahead of lines the logger has yet to write.
///
/// The same limits on `args` as for [`breadcrumb`] apply. The line is cut off at 512 bytes.
pub fn write_line_now(tag: &str, args: fmt::Arguments<'_>) {
    let handle = BREADCRUMB_FILE.load(Ordering::Acquire);
    if handle == 0 {
        return;
    }
    let mut buf = StackBuf::<512>::new();
    let _ = buf.write_str(tag);
    let _ = buf.write_fmt(args);
    buf.end_line();
    unsafe {
        let mut written = 0u32;
        WriteFile(
            handle as HANDLE,
            buf.as_bytes().as_ptr() as *const _,
            buf.len as u32,
            &mut written,
            null_mut(),
        );
    }
}

macro_rules! breadcrumb {
    ($($arg:tt)*) => {
        breadcrumb(format_args!($($arg)*))
    };
}

/// Whether a process exit code has the error severity of an `NTSTATUS`, as the code of an
/// exception a process is ended over does.
fn is_exception_exit_code(code: u32) -> bool {
    code & 0xc000_0000 == 0xc000_0000
}

/// Turns `TerminateProcess` ending this process with an exception's code into a crash this
/// handler reports. Something in the process that catches an exception itself (a handler of its
/// own around its code, or a vectored one) and then ends the process this way never reaches the
/// top-level filter, which would leave no trace of where or why. This handler's own termination
/// happens while a crash is being handled, and passes through.
///
/// Whatever ends this process, the lines its threads have logged get a moment to reach the log
/// file first.
fn terminate_process(
    process: HANDLE,
    code: u32,
    orig: unsafe extern "C" fn(HANDLE, u32) -> i32,
) -> i32 {
    unsafe {
        if GetProcessId(process) == GetCurrentProcessId() {
            if is_exception_exit_code(code) && !crash_in_progress() {
                crash_on_exception_exit("TerminateProcess", code);
            }
            crate::log_writer::flush(EXIT_LOG_FLUSH);
        }
        orig(process, code)
    }
}

/// [`terminate_process`] for `ExitProcess`, which always ends this process.
fn exit_process(code: u32, orig: unsafe extern "C" fn(u32)) {
    unsafe {
        if is_exception_exit_code(code) && !crash_in_progress() {
            crash_on_exception_exit("ExitProcess", code);
        }
        crate::log_writer::flush(EXIT_LOG_FLUSH);
        orig(code)
    }
}

/// Handles the process being ended by `api` with exception code `code` as a crash on this thread,
/// at this point: breadcrumbs, a dump whose stack for this thread runs through the caller, then the
/// usual crash dialog and termination with `code`.
#[inline(never)]
unsafe fn crash_on_exception_exit(api: &str, code: u32) -> ! {
    unsafe {
        crate::log_writer::flush(CRASH_LOG_FLUSH);
        breadcrumb!(
            "{api} ending the process with exception code {code:08x} on thread {:x}; code \
             addresses on its stack: {}",
            GetCurrentThreadId(),
            StackCodeAddresses,
        );
        let mut context: AlignedContext = mem::zeroed();
        RtlCaptureContext(&mut context.0);
        let mut record: EXCEPTION_RECORD = mem::zeroed();
        record.ExceptionCode = code;
        record.ExceptionFlags = EXCEPTION_NONCONTINUABLE;
        #[cfg(target_arch = "x86")]
        let place = context.0.Eip as usize;
        #[cfg(target_arch = "x86_64")]
        let place = context.0.Rip as usize;
        record.ExceptionAddress = place as *mut _;
        let mut pointers = EXCEPTION_POINTERS {
            ExceptionRecord: &mut record,
            ContextRecord: &mut context.0,
        };
        crash_dump_and_exit(&mut pointers)
    }
}

/// A `CONTEXT` aligned as Windows requires on x64, which winapi's definition leaves out.
/// `RtlCaptureContext` saves the vector registers with aligned stores.
#[repr(C, align(16))]
struct AlignedContext(CONTEXT);

/// How far up the stack [`StackCodeAddresses`] looks.
const STACK_SCAN_BYTES: usize = 0x4000;
/// How many code addresses [`StackCodeAddresses`] lists.
const STACK_SCAN_ADDRESSES: usize = 12;

/// Windows' own DLLs that every call into the system passes through, whose addresses
/// [`StackCodeAddresses`] leaves out: the stack is full of stale ones, and they never say whose
/// code made the call.
const SYSTEM_MODULE_NAMES: [&str; 3] = ["ntdll.dll", "kernelbase.dll", "kernel32.dll"];
static SYSTEM_MODULES: [AtomicUsize; 3] = [const { AtomicUsize::new(0) }; 3];

fn record_system_modules() {
    for (name, slot) in SYSTEM_MODULE_NAMES.iter().zip(&SYSTEM_MODULES) {
        let module = unsafe { GetModuleHandleW(windows::winapi_str(name).as_ptr()) };
        slot.store(module as usize, Ordering::Relaxed);
    }
}

fn is_system_module(module: HMODULE) -> bool {
    SYSTEM_MODULES
        .iter()
        .any(|slot| slot.load(Ordering::Relaxed) == module as usize)
}

/// Values on the current thread's stack that point into executable code of a module other than
/// this DLL and Windows' own (see [`SYSTEM_MODULE_NAMES`]), as `module+offset`, nearest first:
/// mostly return addresses of the frames below this one, with stale values from earlier calls
/// mixed in. A frame walk can't be relied on here, as the hooks' entry code has no unwind data.
/// Formats without allocating.
struct StackCodeAddresses;

impl fmt::Display for StackCodeAddresses {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let marker = 0usize;
        let start = (&raw const marker as usize) & !(mem::size_of::<usize>() - 1);
        let own = OWN_IMAGE_START.load(Ordering::Relaxed)..OWN_IMAGE_END.load(Ordering::Relaxed);
        let mut found = 0;
        unsafe {
            let mut region: MEMORY_BASIC_INFORMATION = mem::zeroed();
            if VirtualQuery(start as *const _, &mut region, mem::size_of_val(&region)) == 0 {
                return f.write_str("stack unreadable");
            }
            let end =
                (region.BaseAddress as usize + region.RegionSize).min(start + STACK_SCAN_BYTES);
            let mut pos = start;
            while pos + mem::size_of::<usize>() <= end && found < STACK_SCAN_ADDRESSES {
                let value = *(pos as *const usize);
                pos += mem::size_of::<usize>();
                if own.contains(&value) || !is_executable(value) {
                    continue;
                }
                let Some(module) = module_containing(value) else {
                    continue;
                };
                if is_system_module(module) {
                    continue;
                }
                if found != 0 {
                    f.write_str(", ")?;
                }
                write_module_name(f, module)?;
                write!(f, "+{:x}", value - module as usize)?;
                found += 1;
            }
        }
        if found == 0 {
            f.write_str("none")?;
        }
        Ok(())
    }
}

fn is_executable(address: usize) -> bool {
    unsafe {
        let mut region: MEMORY_BASIC_INFORMATION = mem::zeroed();
        VirtualQuery(address as *const _, &mut region, mem::size_of_val(&region)) != 0
            && region.State == MEM_COMMIT
            && region.Protect
                & (PAGE_EXECUTE
                    | PAGE_EXECUTE_READ
                    | PAGE_EXECUTE_READWRITE
                    | PAGE_EXECUTE_WRITECOPY)
                != 0
    }
}

/// The module `address` is in, without taking a reference to it.
fn module_containing(address: usize) -> Option<HMODULE> {
    unsafe {
        let mut module = null_mut();
        let ok = GetModuleHandleExW(
            GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
            address as *const u16,
            &mut module,
        );
        (ok != 0 && !module.is_null()).then_some(module)
    }
}

/// Writes the file name of `module` without allocating.
fn write_module_name(f: &mut fmt::Formatter<'_>, module: HMODULE) -> fmt::Result {
    let mut path = [0u16; 260];
    let len = unsafe { GetModuleFileNameW(module, path.as_mut_ptr(), path.len() as u32) } as usize;
    write_file_name(f, &path[..len.min(path.len())], module as usize)
}

/// Writes the last component of `path`, or `base` in hex for an empty one.
fn write_file_name(f: &mut fmt::Formatter<'_>, path: &[u16], base: usize) -> fmt::Result {
    let name = match path.iter().rposition(|&c| c == u16::from(b'\\')) {
        Some(slash) => &path[slash + 1..],
        None => path,
    };
    if name.is_empty() {
        return write!(f, "{base:x}");
    }
    for c in char::decode_utf16(name.iter().copied()) {
        f.write_char(c.unwrap_or(char::REPLACEMENT_CHARACTER))?;
    }
    Ok(())
}

/// A code address as `module+offset`, the file name of the module it's in and its offset from the
/// module's base, or outside any module as [`ExeAddress`] does. Formats without allocating.
///
/// Asks the loader, which on some systems takes the loader's lock to answer; outside the crash
/// path, format these inside [`with_loader_lock`], so that a thread stalled while holding that
/// lock can't stall the caller too.
pub struct CodeAddress(pub usize);

impl fmt::Display for CodeAddress {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let Some(module) = module_containing(self.0) else {
            return write!(f, "{}", ExeAddress(self.0));
        };
        write_module_name(f, module)?;
        write!(f, "+{:x}", self.0 - module as usize)
    }
}

unsafe extern "system" {
    fn K32GetMappedFileNameW(
        process: HANDLE,
        address: *mut c_void,
        name: *mut u16,
        size: u32,
    ) -> u32;
}

/// [`CodeAddress`] for when the loader's lock is out of reach: names the module from the memory
/// map alone, which takes no lock. Code whose image was remapped into memory of another kind (as
/// the game's own code is) is outside any module here, and shows as [`ExeAddress`] does.
pub struct MappedCodeAddress(pub usize);

impl fmt::Display for MappedCodeAddress {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let mut region: MEMORY_BASIC_INFORMATION = unsafe { mem::zeroed() };
        let found =
            unsafe { VirtualQuery(self.0 as *const _, &mut region, mem::size_of_val(&region)) }
                != 0;
        if !found || region.State != MEM_COMMIT || region.Type != MEM_IMAGE {
            return write!(f, "{}", ExeAddress(self.0));
        }
        let base = region.AllocationBase as usize;
        let mut path = [0u16; 260];
        let len = unsafe {
            K32GetMappedFileNameW(
                GetCurrentProcess(),
                base as *mut c_void,
                path.as_mut_ptr(),
                path.len() as u32,
            )
        } as usize;
        write_file_name(f, &path[..len.min(path.len())], base)?;
        write!(f, "+{:x}", self.0 - base)
    }
}

/// Runs `func` holding the loader's lock, so that nothing loads or unloads a module meanwhile and
/// asking the loader can't wait on another thread. Gives a thread that holds the lock briefly a
/// second to let go; `None` when the lock stays held (or can't be taken at all).
///
/// `func` must not wait on another thread, which may be waiting for the loader's lock.
pub fn with_loader_lock<R>(func: impl FnOnce() -> R) -> Option<R> {
    const TRY_ONLY: u32 = 2;
    const ACQUIRED: u32 = 1;
    let (lock, unlock) = PREPARED.get()?.loader_lock?;
    for _ in 0..10 {
        let mut disposition = 0;
        let mut cookie = 0;
        let status = unsafe { lock(TRY_ONLY, &mut disposition, &mut cookie) };
        if status >= 0 && disposition == ACQUIRED {
            let result = func();
            unsafe { unlock(0, cookie) };
            return Some(result);
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    None
}

unsafe extern "system" fn exception_handler(exception: *mut EXCEPTION_POINTERS) -> i32 {
    unsafe {
        crash_dump_and_exit(exception);
    }
}

pub unsafe extern "C" fn cdecl_crash_dump(exception: *mut EXCEPTION_POINTERS) -> ! {
    unsafe {
        crash_dump_and_exit(exception);
    }
}

#[repr(C)]
struct CppException {
    vtable: *const CppExceptionVtable,
}

#[repr(C)]
struct CppExceptionVtable {
    delete: Thiscall<unsafe extern "C" fn(*mut CppException)>,
    message: Thiscall<unsafe extern "C" fn(*mut CppException) -> *const i8>,
}

unsafe fn exception_place(exception: *mut EXCEPTION_POINTERS) -> usize {
    unsafe {
        #[cfg(target_arch = "x86")]
        let place = (*(*exception).ContextRecord).Eip;
        #[cfg(target_arch = "x86_64")]
        let place = (*(*exception).ContextRecord).Rip;
        place as usize
    }
}

unsafe fn exception_code(exception: *mut EXCEPTION_POINTERS) -> u32 {
    unsafe { (*(*exception).ExceptionRecord).ExceptionCode }
}

/// What a breadcrumb can say about an exception beyond its address and code. Formats without
/// allocating.
struct CrashDetail(*mut EXCEPTION_POINTERS);

impl fmt::Display for CrashDetail {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let (place, record) = unsafe { (exception_place(self.0), &*(*self.0).ExceptionRecord) };
        let start = OWN_IMAGE_START.load(Ordering::Relaxed);
        if (start..OWN_IMAGE_END.load(Ordering::Relaxed)).contains(&place) {
            write!(f, "shieldbattery+{:x}", place - start)?;
        } else {
            f.write_str("outside shieldbattery")?;
        }
        if record.ExceptionCode == EXCEPTION_ACCESS_VIOLATION && record.NumberParameters >= 2 {
            let kind = match record.ExceptionInformation[0] {
                0 => "reading",
                1 => "writing",
                ACCESS_EXECUTE => "executing",
                _ => "accessing",
            };
            write!(f, ", {kind} {:x}", record.ExceptionInformation[1])?;
        }
        if !windows::thread_has_tls() {
            f.write_str(", thread has no TLS")?;
        }
        Ok(())
    }
}

/// The thread that is (or will be) writing the dump: the dump thread when it is running,
/// otherwise the crashing thread itself.
fn dump_writer_thread() -> u32 {
    match DUMP_THREAD.load(Ordering::Acquire) {
        0 => CRASHING_THREAD.load(Ordering::Acquire),
        thread => thread,
    }
}

/// Vectored handler installed once a crash is being handled, to notice the dump writing itself
/// faulting and salvage what it can.
unsafe extern "system" fn crash_dump_exception_handler(exception: *mut EXCEPTION_POINTERS) -> i32 {
    unsafe {
        let place = exception_place(exception);
        let code = exception_code(exception);
        let thread_id = GetCurrentThreadId();

        breadcrumb!(
            "VEH exception handler on thread {thread_id:x} @ {place:08x}, exception {code:08x}"
        );
        if dump_writer_thread() != thread_id {
            // Other thread than crash dump thread, probably just better to let them continue
            // and hope that they handle whatever exception this is.
            // This could be some helper thread that minidump writing uses, so better to let it
            // keep going? I don't think minidump writing spawns any threads but just in case.
            //
            // But sleep a bit first to reduce amount of things happening.
            std::thread::sleep(Duration::new(1, 0));
            return EXCEPTION_CONTINUE_SEARCH;
        }
        // Thread writing crash dump crashed. ugh.
        // Try to get some information out if we can't get the crash dump
        breadcrumb!("Crashed on crash dump thread, trying to write stack pages...");
        let init_exception = INITIAL_EXCEPTION.load(Ordering::Relaxed);
        write_stack(init_exception, "crash_stack.bin");
        error!("Trying to enumerate modules..");
        for module in enumerate_modules() {
            error!(
                "{:x}:{:x} {} {}",
                module.modBaseAddr as usize,
                module.modBaseSize,
                windows::os_string_from_winapi_with_nul(&module.szModule).display(),
                windows::os_string_from_winapi_with_nul(&module.szExePath).display(),
            );
        }
        // Maybe should just die here?
        EXCEPTION_CONTINUE_SEARCH
    }
}

unsafe fn enumerate_modules() -> impl Iterator<Item = MODULEENTRY32W> {
    use winapi::um::tlhelp32::*;
    let process_id = GetCurrentProcessId();
    let handle = CreateToolhelp32Snapshot(TH32CS_SNAPMODULE, process_id);
    let mut next = None;
    if handle == INVALID_HANDLE_VALUE {
        let err = GetLastError();
        error!("CreateToolhelp32SnapShot failed: {err:x}");
    } else {
        let mut entry: MODULEENTRY32W = mem::zeroed();
        entry.dwSize = mem::size_of_val(&entry) as u32;
        let ok = Module32FirstW(handle, &mut entry);
        if ok != 0 {
            next = Some(entry);
        } else {
            let err = GetLastError();
            error!("Module32FirstW failed: {err:x}");
        }
    }

    std::iter::from_fn(move || {
        let val = next.take()?;
        let mut entry: MODULEENTRY32W = mem::zeroed();
        entry.dwSize = mem::size_of_val(&entry) as u32;
        let ok = Module32NextW(handle, &mut entry);
        if ok != 0 {
            next = Some(entry);
        }
        Some(val)
    })
}

fn is_read_ok_protect(protect: u32) -> bool {
    protect
        & (PAGE_READONLY
            | PAGE_READWRITE
            | PAGE_EXECUTE_READWRITE
            | PAGE_WRITECOPY
            | PAGE_EXECUTE_WRITECOPY
            | PAGE_EXECUTE_READ)
        != 0
}

/// Whether `len` bytes at `address` can be read without faulting. They have to lie in one region.
fn readable(address: usize, len: usize) -> bool {
    unsafe {
        let mut info: MEMORY_BASIC_INFORMATION = mem::zeroed();
        if VirtualQuery(address as *const _, &mut info, mem::size_of_val(&info)) == 0 {
            return false;
        }
        let region_end = info.BaseAddress as usize + info.RegionSize;
        info.State == MEM_COMMIT
            && info.Protect & (PAGE_GUARD | PAGE_NOACCESS) == 0
            && is_read_ok_protect(info.Protect)
            && address
                .checked_add(len)
                .is_some_and(|end| end <= region_end)
    }
}

/// The pointer slot an indirect `call [slot]` (`ff 15`) reads its target from, given the call's
/// 6 bytes and the address of the instruction after it. None if the bytes are some other
/// instruction.
fn indirect_call_slot(call: [u8; 6], return_address: usize) -> Option<usize> {
    if call[..2] != [0xff, 0x15] {
        return None;
    }
    let operand = i32::from_le_bytes([call[2], call[3], call[4], call[5]]);
    if cfg!(target_arch = "x86_64") {
        // rip-relative
        Some(return_address.wrapping_add_signed(operand as isize))
    } else {
        Some(operand as u32 as usize)
    }
}

/// The address range of the game's exe image, as its headers give its size. Empty if the exe's
/// module can't be found.
fn exe_image() -> Range<usize> {
    unsafe {
        let base = GetModuleHandleW(null_mut()) as usize;
        if base == 0 {
            return 0..0;
        }
        let dos = base as *const IMAGE_DOS_HEADER;
        let nt = (base + (*dos).e_lfanew as usize) as *const IMAGE_NT_HEADERS;
        base..base + (*nt).OptionalHeader.SizeOfImage as usize
    }
}

/// Formats an address relative to the game's exe image when it's in or just past it.
struct ExeAddress(usize);

impl fmt::Display for ExeAddress {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let image = exe_image();
        let (base, size) = (image.start, image.len());
        match self.0.checked_sub(base) {
            Some(offset) if base != 0 && offset < size => write!(f, "StarCraft+{offset:x}"),
            Some(offset) if base != 0 && offset - size < 0x100_0000 => {
                write!(f, "StarCraft end+{:x}", offset - size)
            }
            _ => write!(f, "{:x}", self.0),
        }
    }
}

fn memory_type_name(kind: u32) -> &'static str {
    match kind {
        MEM_IMAGE => "image",
        MEM_MAPPED => "mapped",
        MEM_PRIVATE => "private",
        _ => "?",
    }
}

/// For an access violation, the kind of access that faulted (`ExceptionInformation[0]`, such as
/// [`ACCESS_EXECUTE`]) and the address it faulted on.
unsafe fn access_violation(exception: *mut EXCEPTION_POINTERS) -> Option<(usize, usize)> {
    let record = unsafe { &*(*exception).ExceptionRecord };
    (record.ExceptionCode == EXCEPTION_ACCESS_VIOLATION && record.NumberParameters >= 2).then(
        || {
            (
                record.ExceptionInformation[0],
                record.ExceptionInformation[1],
            )
        },
    )
}

/// An indirect `call [slot]` that a crash jumped to a bad address through.
#[derive(Clone, Copy, Debug)]
struct FailedCall {
    /// Address of the call instruction.
    call: usize,
    /// Where the call read its target from.
    slot: usize,
    /// What the slot holds, `None` when it can't be read.
    target: Option<usize>,
}

/// The `call [slot]` a crash that executed a bad address jumped there through, as calling an
/// import that was never resolved does: the return address on top of the stack follows the call.
/// `None` for any other crash.
unsafe fn find_failed_call(exception: *mut EXCEPTION_POINTERS) -> Option<FailedCall> {
    unsafe {
        let (kind, _) = access_violation(exception)?;
        if kind != ACCESS_EXECUTE {
            return None;
        }
        #[cfg(target_arch = "x86")]
        let stack_pointer = (*(*exception).ContextRecord).Esp as usize;
        #[cfg(target_arch = "x86_64")]
        let stack_pointer = (*(*exception).ContextRecord).Rsp as usize;
        if !readable(stack_pointer, mem::size_of::<usize>()) {
            return None;
        }
        let return_address = (stack_pointer as *const usize).read_unaligned();
        let call_start = return_address.checked_sub(6)?;
        if !readable(call_start, 6) {
            return None;
        }
        let call = (call_start as *const [u8; 6]).read_unaligned();
        let slot = indirect_call_slot(call, return_address)?;
        let target = readable(slot, mem::size_of::<usize>())
            .then(|| (slot as *const usize).read_unaligned());
        Some(FailedCall {
            call: call_start,
            slot,
            target,
        })
    }
}

/// Says where a failed call came from, what its slot and the slot's page hold and what memory it's
/// in, and marks the page for the dump.
unsafe fn breadcrumb_failed_call(call: FailedCall) {
    unsafe {
        let FailedCall { call, slot, target } = call;
        let caller = ExeAddress(call);
        let Some(target) = target else {
            breadcrumb!(
                "Faulting call at {caller} read its target from unreadable {}",
                ExeAddress(slot)
            );
            return;
        };
        breadcrumb!(
            "Faulting call at {caller} read its target {target:x} from {}",
            ExeAddress(slot)
        );

        let page = slot & !(PAGE_SIZE - 1);
        let mut info: MEMORY_BASIC_INFORMATION = mem::zeroed();
        VirtualQuery(page as *const _, &mut info, mem::size_of_val(&info));
        let pointers = PAGE_SIZE / mem::size_of::<usize>();
        let null = (0..pointers)
            .filter(|&i| (page as *const usize).add(i).read_unaligned() == 0)
            .count();
        breadcrumb!(
            "Its region: {} memory allocated at {}, {:x} bytes from {}, protect {:x}; {null} of \
             the page's {pointers} pointers are null",
            memory_type_name(info.Type),
            ExeAddress(info.AllocationBase as usize),
            info.RegionSize,
            ExeAddress(info.BaseAddress as usize),
            info.Protect,
        );
        DUMP_EXTRA_PAGE.store(page, Ordering::Relaxed);
    }
}

/// What [`is_unfinished_import_table_crash`] decides on.
struct CrashFacts {
    game_init_reached: bool,
    exception_code: u32,
    /// As [`access_violation`] gives it.
    access: Option<(usize, usize)>,
    failed_call: Option<FailedCall>,
    exe_image: Range<usize>,
}

impl CrashFacts {
    unsafe fn of(exception: *mut EXCEPTION_POINTERS, failed_call: Option<FailedCall>) -> Self {
        unsafe {
            CrashFacts {
                game_init_reached: startup_trace::game_init_reached(),
                exception_code: exception_code(exception),
                access: access_violation(exception),
                failed_call,
                exe_image: exe_image(),
            }
        }
    }
}

/// Whether a crash is the kind SC:R's exe packer leaves behind when it stops resolving the exe's
/// imports partway: before game init, the exe's own startup code calls through one of the exe's
/// import slots that was never filled, executing a null pointer. The same machine starts the
/// game fine nearly every time, so launching again is the remedy.
fn is_unfinished_import_table_crash(crash: &CrashFacts) -> bool {
    let executed_null = matches!(
        crash.access,
        Some((ACCESS_EXECUTE, address)) if address < NULL_PAGE_END
    );
    let null_slot_in_exe = crash.failed_call.is_some_and(|call| {
        crash.exe_image.contains(&call.call)
            && crash.exe_image.contains(&call.slot)
            && call.target.is_some_and(|target| target < NULL_PAGE_END)
    });
    !crash.game_init_reached
        && crash.exception_code == EXCEPTION_ACCESS_VIOLATION
        && executed_null
        && null_slot_in_exe
}

/// Decides how the crash being handled ends the process ([`CRASH_EXIT_CODE`],
/// [`CRASH_SHOWS_DIALOG`]), saying so in a breadcrumb when it isn't the usual way.
///
/// A crash [`is_unfinished_import_table_crash`] recognizes exits with
/// [`UNFINISHED_IMPORT_TABLE_EXIT_CODE`] for the app to launch the game again. The first launch
/// does that without a dialog, so the player sees only the game starting a little later; a launch
/// that is already the app's second attempt shows the dialog, as no other attempt follows it.
///
/// A crash of a game that is leaving because it lost its graphics device shows no dialog either:
/// SC:R breaking without the device is expected, and the app explains the loss to the player.
unsafe fn decide_crash_exit(exception: *mut EXCEPTION_POINTERS, failed_call: Option<FailedCall>) {
    unsafe {
        let code = exception_code(exception);
        let crash = CrashFacts::of(exception, failed_call);
        if !is_unfinished_import_table_crash(&crash) {
            CRASH_EXIT_CODE.store(code, Ordering::Relaxed);
            let device_lost = crate::graphics_device::is_lost();
            CRASH_SHOWS_DIALOG.store(!device_lost, Ordering::Relaxed);
            if device_lost {
                breadcrumb!("Crashed after the graphics device was lost, not showing a dialog");
            }
            return;
        }
        let attempt = crate::launch_attempt();
        CRASH_EXIT_CODE.store(UNFINISHED_IMPORT_TABLE_EXIT_CODE, Ordering::Relaxed);
        CRASH_SHOWS_DIALOG.store(attempt > 1, Ordering::Relaxed);
        if attempt > 1 {
            breadcrumb!(
                "Crashed on an unfinished import table again, on launch attempt {attempt}: \
                 exiting with code {UNFINISHED_IMPORT_TABLE_EXIT_CODE:x} after the crash dialog"
            );
        } else {
            breadcrumb!(
                "Crashed on an unfinished import table: exiting with code \
                 {UNFINISHED_IMPORT_TABLE_EXIT_CODE:x} without a crash dialog, which asks the app \
                 to launch the game again"
            );
        }
    }
}

unsafe fn write_stack(exception: *mut EXCEPTION_POINTERS, filename: &str) {
    #[cfg(target_arch = "x86")]
    let stack_pointer = (*(*exception).ContextRecord).Esp as *const u8;
    #[cfg(target_arch = "x86_64")]
    let stack_pointer = (*(*exception).ContextRecord).Rsp as *const u8;

    error!("Stack pointer {stack_pointer:p}");
    let page_size = 0x1000usize;
    let mut start = stack_pointer.map_addr(|x| x & !(page_size.wrapping_sub(1)));
    let mut buf: MEMORY_BASIC_INFORMATION = mem::zeroed();
    let ok = VirtualQuery(start as *const _, &mut buf, mem::size_of_val(&buf));
    if ok == 0 {
        let err = GetLastError();
        error!("VirtualQuery for stack pointer failed {err:x}");
    } else {
        let can_read = is_read_ok_protect(buf.Protect);
        if !can_read {
            error!("Stack pointer is not readable?? Protect {:x}", buf.Protect);
            return;
        }
        let mut end = buf.BaseAddress as usize + buf.RegionSize;

        // Write some bytes to log first
        let small_dump_len = 0x100;
        let small_dump_end =
            (stack_pointer.add(small_dump_len) as usize).min(end - 0x10) as *const u8;
        let mut pos = stack_pointer;
        let msg = &mut String::new();
        while pos < small_dump_end {
            msg.clear();
            let _ = write!(msg, "{:x}   ", pos as usize);
            for _ in 0..0x10 {
                if (pos as usize) < end {
                    let _ = write!(msg, " {:02x}", *pos);
                }
                pos = pos.add(1);
            }
            error!("{msg}");
        }

        // Write entire stack to a file
        let path = logs_dir().join(filename);
        let file = CreateFileW(
            windows::winapi_str(path).as_ptr(),
            GENERIC_WRITE,
            0,
            null_mut(),
            CREATE_ALWAYS,
            FILE_ATTRIBUTE_NORMAL,
            null_mut(),
        );
        if file == INVALID_HANDLE_VALUE {
            let err = GetLastError();
            error!("Failed to create crash_stack.bin {err:x}");
            return;
        }
        error!("Writing stack to crash_stack.bin...");
        for _ in 0..0x10 {
            let mut written = 0u32;
            let ret = WriteFile(
                file,
                start as *const _,
                (end - start as usize) as u32,
                &mut written,
                null_mut(),
            );
            error!("WriteFile done; ret = {ret:x} written = {written:x}");

            start = end as *const _;
            let ok = VirtualQuery(start as *const _, &mut buf, mem::size_of_val(&buf));
            if ok == 0 || !is_read_ok_protect(buf.Protect) {
                break;
            }
            end = buf.BaseAddress as usize + buf.RegionSize;
        }
    }
}

/// Ends the process with `exit_code`. Never returns, even if termination is somehow delayed.
unsafe fn terminate(exit_code: u32) -> ! {
    unsafe {
        TerminateProcess(GetCurrentProcess(), exit_code);
    }
    loop {
        std::thread::sleep(Duration::from_secs(3600));
    }
}

unsafe fn wait_then_terminate(exception_code: u32) -> ! {
    std::thread::sleep(Duration::new(20, 0));
    let thread_id = unsafe { GetCurrentThreadId() };
    breadcrumb!("Thread {thread_id:x} will kill the process after waiting 20 seconds");
    unsafe { terminate(exception_code) }
}

unsafe fn crash_dump_and_exit(exception: *mut EXCEPTION_POINTERS) -> ! {
    unsafe {
        assert!(!exception.is_null());
        let place = exception_place(exception);
        let code = exception_code(exception);
        let thread_id = GetCurrentThreadId();

        if let Err(other) =
            CRASHING_THREAD.compare_exchange(0, thread_id, Ordering::AcqRel, Ordering::Acquire)
        {
            breadcrumb!(
                "Thread {thread_id:x} crashed @ {place:08x} (exception {code:08x}; {}) while the \
                 crash on thread {other:x} is being handled",
                CrashDetail(exception),
            );
            // Hoping that the other thread kills the process, but if it makes no progress in
            // 20 sec then just die
            wait_then_terminate(code);
        }
        INITIAL_EXCEPTION.store(exception, Ordering::Release);

        crate::log_writer::flush(CRASH_LOG_FLUSH);
        // The one line that must make it to disk, before anything that could fault again.
        breadcrumb!("Thread {thread_id:x} crashed @ {place:08x}, exception {code:08x}");
        breadcrumb!(
            "Thread {thread_id:x} crash detail: {}",
            CrashDetail(exception)
        );
        let failed_call = find_failed_call(exception);
        if let Some(call) = failed_call {
            breadcrumb_failed_call(call);
        }
        startup_trace::breadcrumb_crash_before_game_init(breadcrumb);
        decide_crash_exit(exception, failed_call);

        if !windows::thread_has_tls() {
            // A thread without TLS is one of the loader's workers (see `windows::thread_has_tls`),
            // so the DLL load it was part of can't finish, and every other thread that loads a
            // DLL waits on that load forever. Writing the dump loads DLLs, so it would only leave
            // the game hanging.
            breadcrumb!("Not writing a dump, as the crashed thread was loading a DLL");
            terminate(CRASH_EXIT_CODE.load(Ordering::Relaxed));
        }

        AddVectoredExceptionHandler(1, Some(crash_dump_exception_handler));

        if DUMP_THREAD.load(Ordering::Acquire) != 0 {
            SetEvent(DUMP_REQUEST.load(Ordering::Acquire) as HANDLE);
            let done = DUMP_DONE.load(Ordering::Acquire) as HANDLE;
            if WaitForSingleObject(done, DUMP_WAIT_MS) == WAIT_OBJECT_0 {
                // The dump thread owns the rest of the crash (message box, termination). Stay
                // parked so `exception` (which lives on this stack) remains valid meanwhile.
                loop {
                    std::thread::sleep(Duration::from_secs(3600));
                }
            }
            breadcrumb!("Dump thread made no progress in {DUMP_WAIT_MS} ms, terminating");
            terminate(CRASH_EXIT_CODE.load(Ordering::Relaxed));
        }

        // No dump thread to hand off to (crashed before it was started, or it failed to start):
        // do everything on this thread and hope it has the stack and heap for it.
        error!("Crash @ {place:08x} thread {thread_id:x}\nException {code:08x}");
        let mut message = format!("Crash @ {place:08x} thread {thread_id:x}\nException {code:08x}");
        if let Some(cpp_message) = cpp_exception_message(exception) {
            message = format!("{message}\nC++ exception message: '{cpp_message}'");
        }
        if let Err(e) = write_minidump_to_default_path(exception) {
            error!("Couldn't write dump: {e}");
            message = format!("{message}\nCouldn't write dump: {e}");
        }
        crate::machine_info::log_memory("at the crash");
        finish_crash(&message);
    }
}

/// Body of the pre-spawned dump thread: waits for a crash, writes the dump for the crashing
/// thread, then shows the crash dialog and ends the process.
unsafe fn dump_thread_main() {
    unsafe {
        reserve_exception_handler_stack();
        let request = DUMP_REQUEST.load(Ordering::Acquire) as HANDLE;
        let done = DUMP_DONE.load(Ordering::Acquire) as HANDLE;
        DUMP_THREAD.store(GetCurrentThreadId(), Ordering::Release);

        if WaitForSingleObject(request, INFINITE) != WAIT_OBJECT_0 {
            let err = GetLastError();
            // Nothing sensible to do but hand crash handling back to the faulting threads.
            DUMP_THREAD.store(0, Ordering::Release);
            error!("Crash dump thread failed to wait for a crash: {err:x}");
            return;
        }

        let exception = INITIAL_EXCEPTION.load(Ordering::Acquire);
        let crashing_thread = CRASHING_THREAD.load(Ordering::Acquire);
        let place = exception_place(exception);
        let code = exception_code(exception);
        let mut referenced = referenced_memory::ChunkList::new();
        referenced_memory::collect_for_crash(exception, &mut referenced);
        breadcrumb!(
            "Writing latest_crash.dmp for thread {crashing_thread:x}, with {} chunks ({:x} \
             bytes) of heap it referenced or registered tables point at",
            referenced.len(),
            referenced.bytes(),
        );
        let prepared = PREPARED
            .get()
            .expect("dump thread started without preparation");
        let result = write_minidump(
            prepared.minidump_write_dump,
            &prepared.dump_paths,
            exception,
            crashing_thread,
            referenced.as_slice(),
        );
        match &result {
            Ok(()) => breadcrumb!("latest_crash.dmp written"),
            Err(e) => breadcrumb!(
                "Couldn't write latest_crash.dmp, os error {:?}",
                e.raw_os_error()
            ),
        }
        SetEvent(done);

        // The dump is on disk (or has failed); everything below is best effort and may use the
        // heap and the normal logger.
        let mut message =
            format!("Crash @ {place:08x} thread {crashing_thread:x}\nException {code:08x}");
        error!("{message}");
        if let Some(cpp_message) = cpp_exception_message(exception) {
            message = format!("{message}\nC++ exception message: '{cpp_message}'");
        }
        if let Err(e) = result {
            error!("Couldn't write dump: {e}");
            message = format!("{message}\nCouldn't write dump: {e}");
        }
        crate::machine_info::log_memory("at the crash");
        finish_crash(&message);
    }
}

/// Runs the C++ exception object's message() for a MSVC C++ exception. This calls into game code
/// from a crashing process, so it's only done after the dump has been attempted.
unsafe fn cpp_exception_message(exception: *mut EXCEPTION_POINTERS) -> Option<String> {
    unsafe {
        if exception_code(exception) != CPP_EXCEPTION_CODE {
            return None;
        }
        let exception_record = (*exception).ExceptionRecord;
        let cpp_exception = (*exception_record).ExceptionInformation[1] as *mut CppException;
        if cpp_exception.is_null() {
            return None;
        }
        let vtable = (*cpp_exception).vtable;
        if vtable.is_null() {
            return None;
        }
        let cpp_message = (*vtable).message.call1(cpp_exception);
        if cpp_message.is_null() {
            return None;
        }
        let msg = CStr::from_ptr(cpp_message).to_string_lossy().into_owned();
        error!("C++ exception message: '{msg}'");
        Some(msg)
    }
}

/// Shows the crash dialog, unless [`decide_crash_exit`] decided against it, then ends the process
/// with the exit code it decided on.
unsafe fn finish_crash(message: &str) -> ! {
    if CRASH_SHOWS_DIALOG.load(Ordering::Relaxed) {
        windows::message_box(
            "Shieldbattery crash :(",
            &format!("{message}\nPlease submit a bug report in the launcher."),
        );
    }
    unsafe { terminate(CRASH_EXIT_CODE.load(Ordering::Relaxed)) }
}

/// The exception is allowed to be null, in which case it'll just write a minidump
/// without an exception.
/// Note that MiniDumpWriteDump does not (usually?) produce correct call stack for the
/// current thread; in most cases where you don't have an exception you'll likely want
/// to start a helper thread that calls this function, so that the actual thread's state gets
/// dumped correctly.
pub unsafe fn write_minidump_to_default_path(
    exception: *mut EXCEPTION_POINTERS,
) -> Result<(), io::Error> {
    unsafe {
        let thread_id = GetCurrentThreadId();
        match PREPARED.get() {
            Some(prepared) => write_minidump(
                prepared.minidump_write_dump,
                &prepared.dump_paths,
                exception,
                thread_id,
                &[],
            ),
            None => {
                let minidump_write_dump = load_minidump_write_dump()?;
                write_minidump(
                    minidump_write_dump,
                    &DumpPaths::new(),
                    exception,
                    thread_id,
                    &[],
                )
            }
        }
    }
}

/// Writes a dump of the whole process, as it is now, to [`HANG_DUMP_NAME`] by way of a temporary
/// file, and returns its size. For a process whose main thread stalled; call it from another
/// thread.
///
/// Writing a dump suspends every other thread and needs the loader's lock and the heap's, so a
/// dump that waits on a lock some other thread holds stalls the whole process for good. The dump
/// is written holding the loader's lock, and not at all when another thread keeps it; there is no
/// such check for the heap's lock.
pub fn write_hang_dump() -> Result<u64, io::Error> {
    let prepared = PREPARED
        .get()
        .ok_or_else(|| io::Error::other("dump writing isn't prepared"))?;
    with_loader_lock(|| unsafe {
        write_minidump(
            prepared.minidump_write_dump,
            &prepared.hang_dump_paths,
            null_mut(),
            GetCurrentThreadId(),
            &[],
        )
    })
    .ok_or_else(|| {
        io::Error::other("another thread holds the loader's lock, which writing a dump needs")
    })??;
    Ok(std::fs::metadata(logs_dir().join(HANG_DUMP_NAME))?.len())
}

fn logs_dir() -> PathBuf {
    let args = crate::parse_args();
    args.user_data_path.join("logs")
}

/// Writes a minidump to `paths.dump` by way of `paths.temp`. `exception` may be null; otherwise it
/// must belong to `thread_id`, which is the thread the dump's exception stream will point at.
/// `referenced` is memory to add as `(start, end)`, such as [`referenced_memory`] finds.
unsafe fn write_minidump(
    minidump_write_dump: MiniDumpWriteDumpFn,
    paths: &DumpPaths,
    exception: *mut EXCEPTION_POINTERS,
    thread_id: u32,
    referenced: &[(usize, usize)],
) -> Result<(), io::Error> {
    unsafe {
        let result = write_minidump_file(
            minidump_write_dump,
            &paths.temp,
            exception,
            thread_id,
            referenced,
        )
        .and_then(|()| {
            let moved = MoveFileExW(
                paths.temp.as_ptr(),
                paths.dump.as_ptr(),
                MOVEFILE_REPLACE_EXISTING,
            );
            match moved {
                0 => Err(io::Error::last_os_error()),
                _ => Ok(()),
            }
        });
        match result {
            Ok(()) => {
                if let Some(old_crash_stack) = &paths.old_crash_stack {
                    DeleteFileW(old_crash_stack.as_ptr());
                }
            }
            Err(_) => {
                DeleteFileW(paths.temp.as_ptr());
            }
        }
        result
    }
}

/// Writes a minidump to `path` (nul-terminated UTF-16), closing the file before returning.
unsafe fn write_minidump_file(
    minidump_write_dump: MiniDumpWriteDumpFn,
    path: &[u16],
    exception: *mut EXCEPTION_POINTERS,
    thread_id: u32,
    referenced: &[(usize, usize)],
) -> Result<(), io::Error> {
    unsafe {
        let file = CreateFileW(
            path.as_ptr(),
            GENERIC_WRITE,
            0,
            null_mut(),
            CREATE_ALWAYS,
            FILE_ATTRIBUTE_NORMAL,
            null_mut(),
        );
        if file == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        defer!({
            CloseHandle(file);
        });

        let mut exception_param = MinidumpExceptionInfo {
            thread_id,
            exception,
            client_pointers: 0,
        };
        let mut extra = ExtraDumpMemory::new(
            DUMP_EXTRA_PAGE.load(Ordering::Relaxed),
            !startup_trace::game_init_reached(),
            referenced,
        );
        let mut callback = MinidumpCallbackInformation {
            routine: add_extra_dump_memory,
            param: &mut extra as *mut ExtraDumpMemory as *mut c_void,
        };
        // Dumps with nothing extra to add are written without a callback, leaving all of
        // dbghelp's choices to it.
        let callback = match extra.count + extra.referenced.len() {
            0 => null_mut(),
            _ => &mut callback as *mut MinidumpCallbackInformation as *mut c_void,
        };
        let ok = minidump_write_dump(
            GetCurrentProcess(),
            GetCurrentProcessId(),
            file,
            MINIDUMP_WITH_DATA_SEGS | MINIDUMP_WITH_FULL_MEMORY_INFO,
            &mut exception_param,
            null_mut(),
            callback,
        );
        match ok {
            0 => Err(io::Error::last_os_error()),
            _ => Ok(()),
        }
    }
}

#[repr(C, packed(4))]
struct MinidumpExceptionInfo {
    thread_id: u32,
    exception: *mut EXCEPTION_POINTERS,
    client_pointers: u32,
}

#[repr(C, packed(4))]
struct MinidumpCallbackInformation {
    routine: MinidumpCallbackFn,
    param: *mut c_void,
}

/// Leading fields of MINIDUMP_CALLBACK_INPUT, all a callback here needs.
#[repr(C, packed(4))]
struct MinidumpCallbackInput {
    process_id: u32,
    process_handle: HANDLE,
    callback_type: u32,
}

/// MINIDUMP_CALLBACK_OUTPUT is a union; each callback type writes its own fields at its start.
type MinidumpCallbackFn =
    unsafe extern "system" fn(*mut c_void, *const MinidumpCallbackInput, *mut u8) -> i32;

const MINIDUMP_CALLBACK_INCLUDE_MODULE: u32 = 4;
const MINIDUMP_CALLBACK_MEMORY: u32 = 5;
const MINIDUMP_CALLBACK_READ_MEMORY_FAILURE: u32 = 14;

/// Most memory ranges a dump adds beyond what dbghelp writes on its own.
const MAX_EXTRA_RANGES: usize = 128;

/// Most bytes of executable private memory a dump adds (see
/// [`ExtraDumpMemory::add_executable_private_memory`]).
const MAX_EXECUTABLE_PRIVATE_BYTES: usize = 0x10_0000;

/// Memory ranges to add to a dump, handed to dbghelp one per memory callback: `ranges` as
/// `(base, size)`, then `referenced` as `(start, end)`.
struct ExtraDumpMemory<'a> {
    ranges: [(usize, usize); MAX_EXTRA_RANGES],
    count: usize,
    next: usize,
    referenced: &'a [(usize, usize)],
    next_referenced: usize,
}

impl<'a> ExtraDumpMemory<'a> {
    /// `page` and its neighbours, as far as they're readable (none if `page` is 0), with
    /// `executable_private`, the process's executable private memory as well, and `referenced`.
    fn new(
        page: usize,
        executable_private: bool,
        referenced: &'a [(usize, usize)],
    ) -> ExtraDumpMemory<'a> {
        let mut extra = ExtraDumpMemory {
            ranges: [(0, 0); MAX_EXTRA_RANGES],
            count: 0,
            next: 0,
            referenced,
            next_referenced: 0,
        };
        if page != 0 {
            let candidates = [
                page.wrapping_sub(PAGE_SIZE),
                page,
                page.wrapping_add(PAGE_SIZE),
            ];
            for candidate in candidates {
                if readable(candidate, PAGE_SIZE) {
                    extra.push(candidate, PAGE_SIZE);
                }
            }
        }
        if executable_private {
            extra.add_executable_private_memory();
        }
        extra
    }

    /// Adds a range, returning false once there's no room left.
    fn push(&mut self, base: usize, size: usize) -> bool {
        if self.count == MAX_EXTRA_RANGES {
            return false;
        }
        self.ranges[self.count] = (base, size);
        self.count += 1;
        true
    }

    /// Adds committed private memory that can run code, up to [`MAX_EXECUTABLE_PRIVATE_BYTES`].
    /// Before game init that is mostly SC:R's exe packer at work: the imports it resolves point
    /// at stubs it writes into pages like these, so a dump of a crash on an import the packer
    /// never filled in shows how far it got and which DLL each filled import belongs to.
    fn add_executable_private_memory(&mut self) {
        let mut address = 0usize;
        let mut remaining = MAX_EXECUTABLE_PRIVATE_BYTES;
        loop {
            let mut info: MEMORY_BASIC_INFORMATION = unsafe { mem::zeroed() };
            let queried =
                unsafe { VirtualQuery(address as *const _, &mut info, mem::size_of_val(&info)) };
            if queried == 0 {
                return;
            }
            let base = info.BaseAddress as usize;
            let executable =
                info.Protect & (PAGE_EXECUTE | PAGE_EXECUTE_READ | PAGE_EXECUTE_READWRITE) != 0
                    && info.Protect & PAGE_GUARD == 0;
            if info.State == MEM_COMMIT && info.Type == MEM_PRIVATE && executable {
                let size = info.RegionSize.min(remaining);
                if !self.push(base, size) {
                    return;
                }
                remaining -= size;
                if remaining == 0 {
                    return;
                }
            }
            match base.checked_add(info.RegionSize) {
                Some(next) if next > address => address = next,
                _ => return,
            }
        }
    }
}

/// Minidump callback that adds `ExtraDumpMemory` (its `param`) to the dump. The module and thread
/// callbacks (types 0 through 4) return TRUE to keep everything dbghelp would write anyway; FALSE
/// for the other types leaves them to dbghelp's defaults.
unsafe extern "system" fn add_extra_dump_memory(
    param: *mut c_void,
    input: *const MinidumpCallbackInput,
    output: *mut u8,
) -> i32 {
    unsafe {
        match (*input).callback_type {
            0..=MINIDUMP_CALLBACK_INCLUDE_MODULE => 1,
            MINIDUMP_CALLBACK_MEMORY => {
                let extra = &mut *(param as *mut ExtraDumpMemory);
                let (base, size) = if extra.next < extra.count {
                    extra.next += 1;
                    extra.ranges[extra.next - 1]
                } else if let Some(&(start, end)) = extra.referenced.get(extra.next_referenced) {
                    extra.next_referenced += 1;
                    (start, end - start)
                } else {
                    return 0;
                };
                // MemoryBase: u64, then MemorySize: u32
                (output as *mut u64).write_unaligned(base as u64);
                (output.add(8) as *mut u32).write_unaligned(size as u32);
                1
            }
            MINIDUMP_CALLBACK_READ_MEMORY_FAILURE => {
                // Status = S_OK: leave out the unreadable memory instead of failing the dump.
                (output as *mut i32).write_unaligned(0);
                1
            }
            _ => 0,
        }
    }
}

unsafe fn load_minidump_write_dump() -> Result<MiniDumpWriteDumpFn, io::Error> {
    unsafe {
        let dbghelp = windows::load_library("dbghelp")?;
        let func = dbghelp.proc_address("MiniDumpWriteDump")?;
        mem::forget(dbghelp);
        Ok(mem::transmute::<FARPROC, MiniDumpWriteDumpFn>(func))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_arch = "x86_64")]
    #[test]
    fn indirect_call_slot_is_rip_relative() {
        // call [rip-0x10], ending at 0x1000
        let call = [0xff, 0x15, 0xf0, 0xff, 0xff, 0xff];
        assert_eq!(indirect_call_slot(call, 0x1000), Some(0xff0));
        // mov rax, [rip+0x10]
        let not_call = [0x48, 0x8b, 0x05, 0x10, 0x00, 0x00];
        assert_eq!(indirect_call_slot(not_call, 0x1000), None);
    }

    const EXE: Range<usize> = 0x40_0000..0x140_0000;
    /// An address in a system DLL, outside the exe.
    const SYSTEM_DLL_ADDRESS: usize = 0x7712_3456;

    /// A crash on the main thread of a start whose import table was left unfinished: the exe's
    /// startup code called through a null import slot of the exe before game init.
    fn unfinished_import_crash() -> CrashFacts {
        CrashFacts {
            game_init_reached: false,
            exception_code: EXCEPTION_ACCESS_VIOLATION,
            access: Some((ACCESS_EXECUTE, 0)),
            failed_call: Some(FailedCall {
                call: EXE.start + 0xa1_1c73,
                slot: EXE.start + 0xaa_d870,
                target: Some(0),
            }),
            exe_image: EXE,
        }
    }

    #[test]
    fn recognizes_a_null_import_called_before_game_init() {
        assert!(is_unfinished_import_table_crash(&unfinished_import_crash()));
    }

    #[test]
    fn recognizes_a_call_into_the_null_page() {
        let crash = CrashFacts {
            access: Some((ACCESS_EXECUTE, 0x18)),
            failed_call: Some(FailedCall {
                target: Some(0x18),
                ..unfinished_import_crash().failed_call.unwrap()
            }),
            ..unfinished_import_crash()
        };
        assert!(is_unfinished_import_table_crash(&crash));
    }

    #[test]
    fn ignores_the_same_crash_after_game_init() {
        let crash = CrashFacts {
            game_init_reached: true,
            ..unfinished_import_crash()
        };
        assert!(!is_unfinished_import_table_crash(&crash));
    }

    #[test]
    fn ignores_a_call_through_a_slot_holding_an_address() {
        let call = unfinished_import_crash().failed_call.unwrap();
        for target in [Some(SYSTEM_DLL_ADDRESS), None] {
            let crash = CrashFacts {
                failed_call: Some(FailedCall { target, ..call }),
                ..unfinished_import_crash()
            };
            assert!(!is_unfinished_import_table_crash(&crash), "{target:?}");
        }
    }

    #[test]
    fn ignores_calls_and_slots_outside_the_exe() {
        let call = unfinished_import_crash().failed_call.unwrap();
        for failed_call in [
            FailedCall {
                call: SYSTEM_DLL_ADDRESS,
                ..call
            },
            FailedCall {
                slot: SYSTEM_DLL_ADDRESS,
                ..call
            },
            FailedCall {
                call: EXE.end,
                ..call
            },
        ] {
            let crash = CrashFacts {
                failed_call: Some(failed_call),
                ..unfinished_import_crash()
            };
            assert!(!is_unfinished_import_table_crash(&crash), "{failed_call:?}");
        }
        let crash = CrashFacts {
            failed_call: None,
            ..unfinished_import_crash()
        };
        assert!(!is_unfinished_import_table_crash(&crash));
    }

    #[test]
    fn ignores_other_exceptions_and_accesses() {
        let crash = CrashFacts {
            exception_code: 0xc000_001d,
            access: None,
            ..unfinished_import_crash()
        };
        assert!(!is_unfinished_import_table_crash(&crash));
        // Reading or writing a null pointer, or executing an address past the null page.
        for access in [(0, 0), (1, 0x10), (ACCESS_EXECUTE, SYSTEM_DLL_ADDRESS)] {
            let crash = CrashFacts {
                access: Some(access),
                ..unfinished_import_crash()
            };
            assert!(!is_unfinished_import_table_crash(&crash), "{access:?}");
        }
    }

    /// A uniquely named directory under the system temp directory, removed on drop.
    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> TempDir {
            static COUNTER: AtomicU32 = AtomicU32::new(0);
            let path = std::env::temp_dir().join(format!(
                "sb-crash-dump-{}-{}",
                std::process::id(),
                COUNTER.fetch_add(1, Ordering::Relaxed),
            ));
            std::fs::create_dir_all(&path).unwrap();
            TempDir(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// Runs `body`, which writes a minidump, as the test `name` in a process of its own.
    ///
    /// MiniDumpWriteDump suspends every other thread of the process while it runs. Among the
    /// threads of other tests, one is easily suspended while it holds a lock that writing the dump
    /// needs, such as the heap's, and then nothing in the process ever goes on.
    fn in_own_process(name: &str, body: impl FnOnce()) {
        const IS_OWN_PROCESS: &str = "SB_TEST_IN_OWN_PROCESS";
        if std::env::var_os(IS_OWN_PROCESS).is_some() {
            body();
            return;
        }
        let (_crate_name, module) = module_path!().split_once("::").unwrap();
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args([&format!("{module}::{name}"), "--exact", "--nocapture"])
            // The test still gets a thread of its own, but the main thread does nothing beside it
            // except wait for it to finish
            .arg("--test-threads=1")
            .env(IS_OWN_PROCESS, "1")
            .output()
            .unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(
            output.status.success() && stdout.contains("1 passed"),
            "{stdout}{}",
            String::from_utf8_lossy(&output.stderr),
        );
    }

    #[test]
    fn minidump_replaces_previous_dump_once_complete() {
        in_own_process("minidump_replaces_previous_dump_once_complete", || {
            let dir = TempDir::new();
            std::fs::write(dir.0.join("latest_crash.dmp"), b"previous").unwrap();
            std::fs::write(dir.0.join("crash_stack.bin"), b"stale").unwrap();
            unsafe {
                let write_dump = load_minidump_write_dump().unwrap();
                let paths = DumpPaths::in_dir(&dir.0);
                write_minidump(write_dump, &paths, null_mut(), GetCurrentThreadId(), &[]).unwrap();
            }
            let dump = std::fs::read(dir.0.join("latest_crash.dmp")).unwrap();
            assert_eq!(&dump[..4], b"MDMP");
            assert!(!dir.0.join("latest_crash.dmp.tmp").exists());
            assert!(!dir.0.join("crash_stack.bin").exists());
        });
    }

    /// Heap memory handed to the dump as referenced ends up in it, and isn't there otherwise.
    #[test]
    fn minidump_carries_referenced_memory() {
        in_own_process("minidump_carries_referenced_memory", || {
            // Computed into heap memory so that the pattern exists nowhere else a dump holds, such
            // as a literal in the image's data or a copy on the stack.
            let mut marker = vec![0u8; 0x40];
            for (i, byte) in marker.iter_mut().enumerate() {
                *byte = (i as u8).wrapping_mul(37) ^ 0xc3;
            }
            let start = marker.as_ptr() as usize;
            let dump_holds_marker = |referenced: &[(usize, usize)]| {
                let dir = TempDir::new();
                unsafe {
                    let write_dump = load_minidump_write_dump().unwrap();
                    let paths = DumpPaths::in_dir(&dir.0);
                    write_minidump(
                        write_dump,
                        &paths,
                        null_mut(),
                        GetCurrentThreadId(),
                        referenced,
                    )
                    .unwrap();
                }
                let dump = std::fs::read(dir.0.join("latest_crash.dmp")).unwrap();
                dump.windows(marker.len()).any(|window| window == marker)
            };
            assert!(!dump_holds_marker(&[]));
            assert!(dump_holds_marker(&[(start, start + marker.len())]));
        });
    }

    #[test]
    fn hang_dump_leaves_crash_dump_files_alone() {
        in_own_process("hang_dump_leaves_crash_dump_files_alone", || {
            let dir = TempDir::new();
            std::fs::write(dir.0.join("latest_crash.dmp"), b"previous").unwrap();
            std::fs::write(dir.0.join("crash_stack.bin"), b"stale").unwrap();
            unsafe {
                let write_dump = load_minidump_write_dump().unwrap();
                let paths = DumpPaths::hang_in_dir(&dir.0);
                write_minidump(write_dump, &paths, null_mut(), GetCurrentThreadId(), &[]).unwrap();
            }
            let dump = std::fs::read(dir.0.join(HANG_DUMP_NAME)).unwrap();
            assert_eq!(&dump[..4], b"MDMP");
            assert!(!dir.0.join(format!("{HANG_DUMP_NAME}.tmp")).exists());
            assert_eq!(
                std::fs::read(dir.0.join("latest_crash.dmp")).unwrap(),
                b"previous"
            );
            assert_eq!(
                std::fs::read(dir.0.join("crash_stack.bin")).unwrap(),
                b"stale"
            );
        });
    }

    #[test]
    fn failed_minidump_keeps_previous_dump() {
        in_own_process("failed_minidump_keeps_previous_dump", || {
            let dir = TempDir::new();
            std::fs::write(dir.0.join("latest_crash.dmp"), b"previous").unwrap();
            // A directory in the temp file's place makes creating it fail.
            std::fs::create_dir(dir.0.join("latest_crash.dmp.tmp")).unwrap();
            let result = unsafe {
                let write_dump = load_minidump_write_dump().unwrap();
                let paths = DumpPaths::in_dir(&dir.0);
                write_minidump(write_dump, &paths, null_mut(), GetCurrentThreadId(), &[])
            };
            assert!(result.is_err());
            let dump = std::fs::read(dir.0.join("latest_crash.dmp")).unwrap();
            assert_eq!(dump, b"previous");
        });
    }

    #[test]
    fn stack_buf_truncates_instead_of_overflowing() {
        let mut buf = StackBuf::<8>::new();
        let _ = write!(buf, "{:x}-way too long for this", 0xabcdu32);
        assert_eq!(buf.as_bytes(), b"abcd-way");
        let _ = buf.write_str("more");
        assert_eq!(buf.as_bytes(), b"abcd-way");
    }
}
