//! Keeps track of what StarCraft reads from its archives until its first game is loaded, for the
//! app to read ahead of the next launch, and of how long the loads wait for those reads.
//!
//! StarCraft goes through every image it has as it starts, one file at a time, and the files lie
//! all over its archives: thousands of small reads with a jump between most of them. A hard disk
//! spends that load moving rather than reading. Which parts of the archives a launch reads is
//! nearly the same every time, so each launch leaves a list of them, sorted by position and with
//! close ranges joined. The app reads those ranges in that order while the player waits for a game
//! (see `app/game/read-ahead.ts`), and StarCraft's own reads then find the data in Windows' file
//! cache.
//!
//! StarCraft never sees the list, so an outdated one can't do worse than have the app read
//! something for nothing. Every launch replaces it, which keeps it current as the game is updated.

use std::cell::Cell;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use hashbrown::HashMap;
use libc::c_void;
use parking_lot::Mutex;
use serde::Serialize;
use winapi::um::errhandlingapi::{GetLastError, SetLastError};
use winapi::um::fileapi::{GetFileType, GetFinalPathNameByHandleW};
use winapi::um::minwinbase::OVERLAPPED;
use winapi::um::winbase::FILE_TYPE_DISK;

/// Reading over a gap of this many bytes takes a hard disk no longer than skipping it.
const MAX_GAP: u64 = 256 * 1024;
const LIST_NAME: &str = "starcraft-read-ahead.json";

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
struct Read {
    file: Arc<str>,
    start: u64,
    end: u64,
}

#[derive(Default)]
struct Recording {
    /// The archives read from by their handle, until it is closed.
    archives: HashMap<usize, Arc<str>>,
    reads: Vec<Read>,
}

/// The `ReadFile` calls a thread made during [`measure`].
#[derive(Clone, Copy, Debug, Default)]
pub struct ReadTotals {
    /// How long the thread spent inside of them. Doesn't include waiting for a read that was left
    /// to finish in the background, or for another thread's.
    pub took: Duration,
    pub calls: u32,
    /// How much they asked for.
    pub bytes: u64,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
struct List {
    files: Vec<ListedFile>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
struct ListedFile {
    /// In StarCraft's archive directory.
    name: String,
    /// The start and end of each range to read.
    ranges: Vec<(u64, u64)>,
}

static RECORDING: Mutex<Option<Recording>> = Mutex::new(None);
/// Whether [`RECORDING`] holds a recording, for reads outside of one to skip the lock.
static IS_RECORDING: AtomicBool = AtomicBool::new(false);

thread_local! {
    static MEASURED: Cell<Option<ReadTotals>> = const { Cell::new(None) };
}

pub fn start() {
    *RECORDING.lock() = Some(Recording::default());
    IS_RECORDING.store(true, Ordering::Release);
}

/// Runs `load`, adding up the `ReadFile` calls the calling thread makes in it.
pub fn measure<R>(load: impl FnOnce() -> R) -> (R, ReadTotals) {
    MEASURED.set(Some(ReadTotals::default()));
    let result = load();
    (result, MEASURED.take().unwrap_or_default())
}

/// Forgets what `handle` was open on. Has to be called before it is closed, as its value can be
/// given to another file, or to something that isn't one, right after.
pub fn handle_closing(handle: *mut c_void) {
    if IS_RECORDING.load(Ordering::Acquire)
        && let Some(recording) = RECORDING.lock().as_mut()
    {
        recording.archives.remove(&(handle as usize));
    }
}

/// Saves what has been read as the list for the next launch, the first time this is called. To be
/// called once the game has loaded everything it starts with, and not if that failed.
pub fn game_loaded() {
    if !IS_RECORDING.swap(false, Ordering::AcqRel) {
        return;
    }
    let Some(recording) = RECORDING.lock().take() else {
        return;
    };
    // On a thread of its own since the disk may still be busy, and the game is about to start.
    let spawned = std::thread::Builder::new()
        .name("read-ahead-list".into())
        .spawn(move || match save(recording.reads) {
            Ok(ranges) => debug!("Saved a list of {ranges} archive ranges to read ahead"),
            Err(e) => warn!("Couldn't save the list of archive ranges to read ahead: {e}"),
        });
    if let Err(e) = spawned {
        warn!("Couldn't start saving the list of archive ranges to read ahead: {e}");
    }
}

type ReadFile = unsafe extern "C" fn(*mut c_void, *mut c_void, u32, *mut u32, *mut c_void) -> u32;

pub unsafe fn read_file_hook(
    handle: *mut c_void,
    buffer: *mut c_void,
    bytes: u32,
    bytes_read: *mut u32,
    overlapped: *mut c_void,
    orig: ReadFile,
) -> u32 {
    unsafe {
        let recording = IS_RECORDING.load(Ordering::Acquire);
        if !recording && MEASURED.get().is_none() {
            return orig(handle, buffer, bytes, bytes_read, overlapped);
        }
        let error_before = GetLastError();
        // Where the read starts has to be asked for first, as the read moves the position.
        let archive = recording
            .then(|| Some((archive_of_handle(handle)?, read_offset(handle, overlapped)?)))
            .flatten();
        let start = Instant::now();
        SetLastError(error_before);
        let result = orig(handle, buffer, bytes, bytes_read, overlapped);
        let error = GetLastError();
        let took = start.elapsed();

        if let Some(mut measured) = MEASURED.get() {
            measured.took += took;
            measured.calls += 1;
            measured.bytes += u64::from(bytes);
            MEASURED.set(Some(measured));
        }
        if let Some((file, start)) = archive
            && let Some(recording) = RECORDING.lock().as_mut()
        {
            recording.reads.push(Read {
                file,
                start,
                end: start.saturating_add(u64::from(bytes)),
            });
        }
        SetLastError(error);
        result
    }
}

/// The path of the archive `handle` is open on, or `None` if it is something else.
unsafe fn archive_of_handle(handle: *mut c_void) -> Option<Arc<str>> {
    if let Some(archive) = RECORDING.lock().as_ref()?.archives.get(&(handle as usize)) {
        return Some(archive.clone());
    }
    let path = unsafe { file_path(handle) }?;
    if !path.rsplit('\\').next().is_some_and(is_archive_name) {
        return None;
    }
    let path: Arc<str> = path.into();
    if let Some(recording) = RECORDING.lock().as_mut() {
        recording.archives.insert(handle as usize, path.clone());
    }
    Some(path)
}

unsafe fn file_path(handle: *mut c_void) -> Option<String> {
    unsafe {
        // Asking a pipe for its path can wait for whatever else is using the pipe.
        if GetFileType(handle.cast()) != FILE_TYPE_DISK {
            return None;
        }
        let mut path = [0u16; 512];
        let length =
            GetFinalPathNameByHandleW(handle.cast(), path.as_mut_ptr(), path.len() as u32, 0);
        // 0 for a failure, and more than the buffer's length for a path that doesn't fit in it.
        path.get(..length as usize)
            .filter(|x| !x.is_empty())
            .map(String::from_utf16_lossy)
    }
}

unsafe fn read_offset(handle: *mut c_void, overlapped: *mut c_void) -> Option<u64> {
    unsafe {
        if overlapped.is_null() {
            file_position(handle)
        } else {
            let position = (*overlapped.cast::<OVERLAPPED>()).u.s();
            Some(u64::from(position.Offset) | (u64::from(position.OffsetHigh) << 32))
        }
    }
}

/// The position `handle` reads from next.
///
/// `SetFilePointerEx` can't be used to ask for it: even when told to move by nothing, it gets the
/// position and then sets it again, which undoes a read another thread makes in between.
unsafe fn file_position(handle: *mut c_void) -> Option<u64> {
    #[link(name = "ntdll")]
    unsafe extern "system" {
        fn NtQueryInformationFile(
            handle: *mut c_void,
            io_status: *mut [usize; 2],
            information: *mut c_void,
            length: u32,
            class: u32,
        ) -> i32;
    }
    const FILE_POSITION_INFORMATION: u32 = 14;

    let mut io_status = [0; 2];
    let mut position = 0i64;
    let status = unsafe {
        NtQueryInformationFile(
            handle,
            &mut io_status,
            (&raw mut position).cast(),
            size_of::<i64>() as u32,
            FILE_POSITION_INFORMATION,
        )
    };
    if status < 0 {
        return None;
    }
    u64::try_from(position).ok()
}

/// Whether a file with this name in the archive directory is an archive (`data.NNN`) and not one
/// of the indexes.
fn is_archive_name(name: &str) -> bool {
    name.strip_prefix("data.")
        .is_some_and(|number| number.len() == 3 && number.bytes().all(|x| x.is_ascii_digit()))
}

fn save(reads: Vec<Read>) -> io::Result<usize> {
    let exe = std::env::current_exe()?;
    // StarCraft.exe is in a subdirectory for its architecture. The archives' paths come from
    // Windows with any links in them resolved, as this one has to be to compare to them.
    let archives = exe
        .parent()
        .and_then(Path::parent)
        .ok_or(io::ErrorKind::NotFound)?
        .join("Data/data")
        .canonicalize()?;
    let list = list(reads, &archives);
    let ranges = list.files.iter().map(|x| x.ranges.len()).sum();
    if ranges == 0 {
        return Err(io::Error::other("no reads were seen"));
    }

    let path = crate::parse_args().user_data_path.join(LIST_NAME);
    // More than one game can be starting, and the app can be reading the list.
    let partial = PathBuf::from(format!("{}.{}", path.display(), std::process::id()));
    fs::write(&partial, serde_json::to_vec(&list)?)
        .and_then(|()| fs::rename(&partial, &path))
        .inspect_err(|_| _ = fs::remove_file(&partial))?;
    Ok(ranges)
}

/// Sorts the reads of files in the directory `archives` by position, joining those with at most
/// [`MAX_GAP`] between them.
fn list(mut reads: Vec<Read>, archives: &Path) -> List {
    reads.sort_unstable();
    let mut files: Vec<ListedFile> = Vec::new();
    let mut last_file: Option<Arc<str>> = None;
    for read in reads {
        if last_file.as_ref() != Some(&read.file) {
            let path = Path::new(&*read.file);
            if path.parent() != Some(archives) {
                continue;
            }
            let Some(name) = path.file_name() else {
                continue;
            };
            files.push(ListedFile {
                name: name.to_string_lossy().into_owned(),
                ranges: Vec::new(),
            });
            last_file = Some(read.file.clone());
        }
        let Some(file) = files.last_mut() else {
            continue;
        };
        match file.ranges.last_mut() {
            Some((_, end)) if read.start <= *end + MAX_GAP => *end = (*end).max(read.end),
            _ => file.ranges.push((read.start, read.end)),
        }
    }
    List { files }
}

#[cfg(test)]
mod tests {
    use std::io::Seek;
    use std::os::windows::io::AsRawHandle;

    use super::*;

    fn read(file: &str, start: u64, end: u64) -> Read {
        Read {
            file: file.into(),
            start,
            end,
        }
    }

    #[test]
    fn reads_are_listed_by_position_with_close_ones_joined() {
        let far = MAX_GAP + 1;
        let one = r"\\?\C:\StarCraft\Data\data\data.001";
        let zero = r"\\?\C:\StarCraft\Data\data\data.000";
        let reads = vec![
            read(one, 0, 10),
            read(zero, 50 + far, 60 + far),
            read(zero, 20, 50),
            read(r"\\?\C:\StarCraft\Data\ecache\data.000", 0, 10),
            read(zero, 0, 40),
            read(zero, 5, 10),
            read(one, 10 + MAX_GAP, 20 + MAX_GAP),
        ];
        assert_eq!(
            list(reads, Path::new(r"\\?\C:\StarCraft\Data\data")),
            List {
                files: vec![
                    ListedFile {
                        name: "data.000".into(),
                        ranges: vec![(0, 50), (50 + far, 60 + far)],
                    },
                    ListedFile {
                        name: "data.001".into(),
                        ranges: vec![(0, 20 + MAX_GAP)],
                    },
                ],
            }
        );
    }

    #[test]
    fn archive_names() {
        assert!(is_archive_name("data.010"));
        assert!(!is_archive_name("data."));
        assert!(!is_archive_name("data.000.scx"));
        assert!(!is_archive_name("000000001c.idx"));
    }

    unsafe extern "C" fn read_file(
        handle: *mut c_void,
        buffer: *mut c_void,
        bytes: u32,
        bytes_read: *mut u32,
        overlapped: *mut c_void,
    ) -> u32 {
        let result = unsafe {
            winapi::um::fileapi::ReadFile(
                handle.cast(),
                buffer.cast(),
                bytes,
                bytes_read,
                overlapped.cast(),
            )
        };
        result as u32
    }

    /// The only test to use the global recording, as tests run at the same time.
    #[test]
    fn recorded_reads_are_left_as_they_were() {
        const READS_PER_THREAD: u32 = 10_000;
        const THREADS: u32 = 2;

        let directory =
            std::env::temp_dir().join(format!("sb-archive-reads-{}", std::process::id()));
        fs::create_dir_all(&directory).unwrap();
        let path = directory.join("data.000");
        fs::write(&path, vec![0; 100_000]).unwrap();
        let mut file = fs::File::open(&path).unwrap();
        let handle = file.as_raw_handle() as usize;

        start();
        // Threads that share a handle also share its position.
        std::thread::scope(|scope| {
            for _ in 0..THREADS {
                scope.spawn(|| {
                    let ((), totals) = measure(|| {
                        for _ in 0..READS_PER_THREAD {
                            let mut buffer = 0u8;
                            let mut bytes_read = 0;
                            let ok = unsafe {
                                read_file_hook(
                                    handle as *mut c_void,
                                    (&raw mut buffer).cast(),
                                    1,
                                    &mut bytes_read,
                                    std::ptr::null_mut(),
                                    read_file,
                                )
                            };
                            assert_eq!((ok, bytes_read), (1, 1));
                        }
                    });
                    assert_eq!(totals.calls, READS_PER_THREAD);
                    assert_eq!(totals.bytes, u64::from(READS_PER_THREAD));
                });
            }
        });
        let total = u64::from(READS_PER_THREAD * THREADS);
        assert_eq!(file.stream_position().unwrap(), total);

        {
            let recording = RECORDING.lock();
            let recording = recording.as_ref().unwrap();
            assert_eq!(recording.reads.len() as u64, total);
            assert!(recording.archives.contains_key(&handle));
        }
        handle_closing(handle as *mut c_void);
        assert!(RECORDING.lock().as_ref().unwrap().archives.is_empty());

        IS_RECORDING.store(false, Ordering::Release);
        *RECORDING.lock() = None;
        drop(file);
        fs::remove_dir_all(&directory).unwrap();
    }
}
