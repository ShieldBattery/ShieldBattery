//! SC:R's replay autosave, with the failure path that pops up a modal error dialog removed.
//!
//! SC:R autosaves `LastReplay.rep` from inside the multiplayer game teardown. Its own
//! replace-the-existing-file step deletes the file without clearing a read-only attribute first,
//! and when that delete fails while the file is still there it builds an OK dialog. Dialog colors
//! are picked through the nearest-palette-color lookup, which reads a table that terrain shutdown
//! has already freed earlier in the same teardown, so the dialog faults. This module reproduces the
//! parts of the autosave that are safe there and reports the failure through the log instead.
//!
//! When `LastReplay.rep` itself can't be replaced (a file another program locked down, say), the
//! autosave is written to a file of its own next to it, which SC:R's copy into its autosave folder
//! is then made from.
//!
//! A sandbox game saves no replay at all: its autosave is skipped before `LastReplay.rep` is
//! touched, so that file keeps the replay of the last game that saved one.

use std::ffi::{CStr, CString};
use std::fs;
use std::io;
use std::os::windows::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use parking_lot::Mutex;

use winapi::um::fileapi::SetFileAttributesW;
use winapi::um::winnt::FILE_ATTRIBUTE_READONLY;

use scr_analysis::VirtualAddress;

use crate::bw::ReplayData;
use crate::bw::commands::command_length;
use crate::windows::winapi_str;

/// Size of the path buffer SC:R passes to `build_replay_file_path`.
const REPLAY_PATH_BUFFER_SIZE: usize = 0x104;

/// The value SC:R's own "couldn't replace the existing replay" branch returns, after which it saves
/// nothing. Returned for every autosave the hook skips.
const REPLACE_FAILED: i32 = -1;

/// Set while the replay file on disk is not the one from the most recent `save_replay_by_name`
/// call, because the hook skipped that save.
static LAST_SAVE_SKIPPED: AtomicBool = AtomicBool::new(false);

/// Where the most recent replay autosave was written instead of `LastReplay.rep`, when that file
/// couldn't be replaced but a file of its own next to it could be written.
static FALLBACK_SAVE: Mutex<Option<PathBuf>> = Mutex::new(None);

/// Appended to the autosave's name for the file it's written to when `LastReplay.rep` can't be
/// replaced.
const FALLBACK_NAME_SUFFIX: &str = " (ShieldBattery)";

/// The file the most recent replay autosave went to in place of `LastReplay.rep`, if it went to
/// one. SC:R copies `LastReplay.rep` into its autosave folder after saving, so that copy has to be
/// made from this file instead.
pub fn fallback_save() -> Option<PathBuf> {
    FALLBACK_SAVE.lock().clone()
}

/// Whether the most recent replay autosave was skipped, leaving `LastReplay.rep` holding an
/// earlier game. SC:R copies `LastReplay.rep` into its autosave folder after saving whatever the
/// save returned, so that copy must not be made while this is set: it would file the previous
/// game's replay under the current game's name.
pub fn last_save_skipped() -> bool {
    LAST_SAVE_SKIPPED.load(Ordering::Relaxed)
}

/// SC:R's replay autosave entry point and the path builder it uses, resolved together
/// (all-or-nothing): replacing the file safely needs the path the save is going to write to.
pub struct ReplayAutosave {
    /// `int save_replay_by_name(const char *name, bool replace_existing)`, the hook target.
    pub save_replay_by_name: VirtualAddress,
    /// `bool build_replay_file_path(const char *name, char *out, u32 out_size)`. Writes a
    /// NUL-terminated UTF-8 path into `out` and creates the containing directory if needed.
    pub build_replay_file_path: unsafe extern "C" fn(*const i8, *mut u8, u32) -> u8,
}

/// What [`remove_replay_file`] had to do to clear the path.
#[derive(Debug, Eq, PartialEq)]
pub enum RemovedReplayFile {
    /// Nothing was at the path to begin with.
    NotPresent,
    /// The file was deleted as it was.
    Deleted,
    /// The file was marked read-only, so that attribute had to be cleared before the delete.
    DeletedAfterClearingReadOnly,
}

/// Deletes the file at `path` if it exists, clearing a read-only attribute that would otherwise
/// block the delete.
///
/// The attribute is not put back when the delete fails afterwards: the path is one the game
/// rewrites after every match, and a file that can't be replaced is reported to the caller anyway.
pub fn remove_replay_file(path: &Path) -> io::Result<RemovedReplayFile> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Ok(RemovedReplayFile::NotPresent);
        }
        Err(error) => return Err(error),
    };
    let attributes = metadata.file_attributes();
    let mut cleared_read_only = false;
    if attributes & FILE_ATTRIBUTE_READONLY != 0 {
        // Only the read-only bit is dropped; every other attribute the file carries is written back
        // as it was.
        let cleared = attributes & !FILE_ATTRIBUTE_READONLY;
        // Failing to clear the attribute isn't reported on its own; the delete below is the step
        // that has to succeed and its error describes the actual obstacle.
        cleared_read_only = unsafe { SetFileAttributesW(winapi_str(path).as_ptr(), cleared) } != 0;
    }
    fs::remove_file(path)?;
    // A delete can be accepted while another open handle keeps the name in the directory, which
    // leaves the path just as unwritable as an outright failure.
    if fs::symlink_metadata(path).is_ok() {
        return Err(io::Error::other("File still exists after being deleted"));
    }
    Ok(if cleared_read_only {
        RemovedReplayFile::DeletedAfterClearingReadOnly
    } else {
        RemovedReplayFile::Deleted
    })
}

/// Hook body for `save_replay_by_name`: clears an existing replay file out of the way itself, and
/// when that can't be done, reports the failure to the log and returns without calling the
/// original, which would raise a modal error dialog.
///
/// For a sandbox game (`is_sandbox`) it returns without calling the original or touching the
/// existing file, which then still holds the last game that saved a replay.
pub unsafe fn save_replay_by_name_hook(
    autosave: &ReplayAutosave,
    name: *const i8,
    replace_existing: u8,
    is_sandbox: bool,
    orig: unsafe extern "C" fn(*const i8, u8) -> i32,
) -> i32 {
    unsafe {
        LAST_SAVE_SKIPPED.store(false, Ordering::Relaxed);
        *FALLBACK_SAVE.lock() = None;
        if is_sandbox {
            debug!("Not saving a replay of a sandbox game");
            LAST_SAVE_SKIPPED.store(true, Ordering::Relaxed);
            return REPLACE_FAILED;
        }
        if replace_existing == 0 {
            return orig(name, replace_existing);
        }
        let mut buffer = [0u8; REPLAY_PATH_BUFFER_SIZE];
        let built = (autosave.build_replay_file_path)(
            name,
            buffer.as_mut_ptr(),
            REPLAY_PATH_BUFFER_SIZE as u32,
        );
        if built == 0 {
            // No path to clear. The original builds the path again and takes its own no-path exit,
            // which is not the dialog branch.
            return orig(name, replace_existing);
        }
        let Some(path) = CStr::from_bytes_until_nul(&buffer)
            .ok()
            .and_then(|path| path.to_str().ok())
        else {
            warn!("Replay path was not valid UTF-8; leaving the replay autosave to SC:R");
            return orig(name, replace_existing);
        };
        match remove_replay_file(Path::new(path)) {
            Ok(RemovedReplayFile::DeletedAfterClearingReadOnly) => {
                info!("Cleared the read-only attribute on replay file {path} to replace it");
            }
            Ok(RemovedReplayFile::Deleted | RemovedReplayFile::NotPresent) => (),
            Err(error) => {
                if let Some((fallback_name, fallback_path)) = writable_fallback(autosave, name) {
                    warn!(
                        "Could not replace replay file {path}: {error}; saving the replay to {} \
                         instead",
                        fallback_path.display(),
                    );
                    *FALLBACK_SAVE.lock() = Some(fallback_path);
                    return orig(fallback_name.as_ptr(), replace_existing);
                }
                warn!(
                    "Could not replace replay file {path}: {error}; skipping SC:R's replay autosave"
                );
                LAST_SAVE_SKIPPED.store(true, Ordering::Relaxed);
                return REPLACE_FAILED;
            }
        }
        orig(name, replace_existing)
    }
}

/// A name to save the autosave under in place of `name`, and the path SC:R will write it to, if
/// that path can be cleared and written. Only the file itself can be in the way: when the whole
/// folder refuses writes (Windows' controlled folder access, say), so does this file, and the
/// save is skipped instead. SC:R's writer is only handed a path known to take a new file, as what
/// it does when it can't create one isn't known to be safe during teardown.
unsafe fn writable_fallback(
    autosave: &ReplayAutosave,
    name: *const i8,
) -> Option<(CString, PathBuf)> {
    unsafe {
        let name = CStr::from_ptr(name).to_str().ok()?;
        let fallback_name = CString::new(format!("{name}{FALLBACK_NAME_SUFFIX}")).ok()?;
        let mut buffer = [0u8; REPLAY_PATH_BUFFER_SIZE];
        if (autosave.build_replay_file_path)(
            fallback_name.as_ptr(),
            buffer.as_mut_ptr(),
            REPLAY_PATH_BUFFER_SIZE as u32,
        ) == 0
        {
            return None;
        }
        let path = PathBuf::from(CStr::from_bytes_until_nul(&buffer).ok()?.to_str().ok()?);
        if let Err(error) = remove_replay_file(&path).and_then(|_| probe_writable(&path)) {
            warn!(
                "Can't save the replay to {} either: {error}",
                path.display()
            );
            return None;
        }
        Some((fallback_name, path))
    }
}

/// Creates a new file at `path` and removes it again, to tell whether SC:R could create one there.
fn probe_writable(path: &Path) -> io::Result<()> {
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)?;
    fs::remove_file(path)
}

/// The byte length of the longest prefix of a replay recording buffer that SC:R's replay writer
/// can walk to the end.
///
/// `data` is the recorded bytes (`data_start..data_length`): closed records of
/// `{u32 frame, u8 count, {u8 player, command...}*}` where the commands' lengths (from
/// `command_lengths`, the game's per-id table) sum to exactly `count`, followed by at most one
/// open record whose command bytes start at `open_record_start` and whose count byte has not been
/// written yet. The writer walks closed records by their count byte and each command by its
/// length, with no bounds check inside a record, and a command id its table has no length for
/// (length -1) leaves the walk stuck forever: a buffer that fails this walk hangs the game at the
/// first replay save. So this stops at the first record that does not parse — a count that
/// overruns the buffer, an unknown or zero-length command, or commands that do not sum to the
/// count — and returns the offset that record starts at, or `data.len()` when everything parses.
/// An open record whose commands do not parse is dropped whole (its header included).
pub fn consistent_recording_length(
    data: &[u8],
    open_record_start: Option<usize>,
    command_lengths: &[u32],
) -> usize {
    let closed_end = match open_record_start {
        // The open record's header is the 5 bytes before its command bytes; a pointer that
        // cannot be that (inside the header, or past the data) means no walkable open record.
        Some(start) if start >= 5 && start <= data.len() => start - 5,
        Some(_) => return 0,
        None => data.len(),
    };
    let mut offset = 0;
    while offset < closed_end {
        let Some(&count) = data.get(offset + 4) else {
            return offset;
        };
        let body_start = offset + 5;
        let body_end = body_start + count as usize;
        if body_end > closed_end {
            return offset;
        }
        if !commands_fill(&data[body_start..body_end], command_lengths) {
            return offset;
        }
        offset = body_end;
    }
    match open_record_start {
        Some(start) if commands_fill(&data[start..], command_lengths) => data.len(),
        Some(_) => closed_end,
        None => data.len(),
    }
}

/// Whether `body` is exactly a sequence of `{u8 player, command}` pairs with known lengths.
fn commands_fill(mut body: &[u8], command_lengths: &[u32]) -> bool {
    while !body.is_empty() {
        let Some(command) = body.get(1..) else {
            return false;
        };
        match command_length(command, command_lengths) {
            Some(length) if length > 0 && length <= command.len() => body = &command[length..],
            _ => return false,
        }
    }
    true
}

/// Cuts the recorder's buffer back to the longest prefix SC:R's replay writer can walk (see
/// [`consistent_recording_length`]), logging what was dropped. Called before every replay save:
/// the writer's walk has no bounds check and never returns from a malformed record, so a buffer
/// that fails the walk would hang the game instead of producing a replay. A record dropped here
/// loses its commands from the saved replay, which is the lesser harm. If the cut removes the
/// open record, the recorder is left as if no record were open, positioned so its next append
/// opens a fresh one.
///
/// # Safety
/// `replay` must be the game's live recorder, called on the game thread.
pub unsafe fn sanitize_recording(
    replay: *mut ReplayData,
    frame_count: u32,
    command_lengths: &[u32],
) {
    unsafe {
        if replay.is_null() || (*replay).recording == 0 || (*replay).data_start.is_null() {
            return;
        }
        let length = (*replay).data_length as usize;
        let data = std::slice::from_raw_parts((*replay).data_start, length);
        let open_record_start = if (*replay).current_frame_data_start.is_null() {
            None
        } else {
            Some((*replay).current_frame_data_start as usize - (*replay).data_start as usize)
        };
        let consistent = consistent_recording_length(data, open_record_start, command_lengths);
        if consistent >= length {
            return;
        }
        warn!(
            "Replay recording has {} unwalkable trailing bytes at offset {consistent} (open \
             record at {open_record_start:?}); dropping them so the replay save cannot hang",
            length - consistent,
        );
        (*replay).data_length = consistent as u32;
        if open_record_start.is_some_and(|start| start > consistent) {
            (*replay).current_frame_data_start = std::ptr::null_mut();
            (*replay).current_frame = frame_count.wrapping_sub(1);
        }
    }
}

/// Puts the recorder back into a state where its next append opens a record, after SC:R's replay
/// writer ran mid-game.
///
/// Before walking the buffer, the writer closes the open frame record (writing its count byte and
/// clearing `current_frame_data_start`) but leaves `current_frame` at the frame that record was
/// for. The recorder opens a record only when the game frame differs from `current_frame`; while
/// they still match, an append assumes the record it just closed is still open and writes bare
/// command bytes after it. Every save during a game leaves this trap armed until the frame
/// counter moves, and the stalled-quit path springs it: the upload replay is saved while a
/// network stall holds the frame counter still, and the leaves fabricated for the remote slots
/// are recorded right after, in that same frame, outside any record. The teardown's LastReplay
/// autosave then walks into them and hangs the game (see [`sanitize_recording`]). Moving
/// `current_frame` off the live frame makes the next append open a fresh record.
///
/// # Safety
/// `replay` must be the game's live recorder, called on the game thread.
pub unsafe fn rearm_recorder_after_save(replay: *mut ReplayData, frame_count: u32) {
    unsafe {
        if replay.is_null() || (*replay).recording == 0 {
            return;
        }
        if (*replay).current_frame_data_start.is_null() && (*replay).current_frame == frame_count {
            (*replay).current_frame = frame_count.wrapping_sub(1);
        }
    }
}

#[cfg(test)]
mod tests {
    use std::fs::OpenOptions;
    use std::os::windows::fs::OpenOptionsExt;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU32, Ordering};

    use super::*;

    /// A uniquely named directory under the system temp directory, removed on drop.
    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> TempDir {
            static COUNTER: AtomicU32 = AtomicU32::new(0);
            let path = std::env::temp_dir().join(format!(
                "sb-replay-save-{}-{}",
                std::process::id(),
                COUNTER.fetch_add(1, Ordering::Relaxed),
            ));
            fs::create_dir_all(&path).unwrap();
            TempDir(path)
        }

        fn join(&self, name: &str) -> PathBuf {
            self.0.join(name)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            // Best effort: a test leaving an undeletable file behind shouldn't also panic in drop.
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn set_read_only(path: &Path) {
        let mut permissions = fs::metadata(path).unwrap().permissions();
        permissions.set_readonly(true);
        fs::set_permissions(path, permissions).unwrap();
    }

    #[test]
    fn probe_leaves_no_file_behind() {
        let dir = TempDir::new();
        let path = dir.join("LastReplay (ShieldBattery).rep");

        probe_writable(&path).unwrap();

        assert!(!path.exists());
    }

    #[test]
    fn probe_fails_where_no_file_can_be_created() {
        let dir = TempDir::new();
        let path = dir
            .join("missing folder")
            .join("LastReplay (ShieldBattery).rep");

        assert!(probe_writable(&path).is_err());
    }

    #[test]
    fn deletes_read_only_file() {
        let dir = TempDir::new();
        let path = dir.join("LastReplay.rep");
        fs::write(&path, b"replay").unwrap();
        set_read_only(&path);

        let result = remove_replay_file(&path).unwrap();

        assert_eq!(result, RemovedReplayFile::DeletedAfterClearingReadOnly);
        assert!(!path.exists());
    }

    #[test]
    fn deletes_writable_file() {
        let dir = TempDir::new();
        let path = dir.join("LastReplay.rep");
        fs::write(&path, b"replay").unwrap();

        let result = remove_replay_file(&path).unwrap();

        assert_eq!(result, RemovedReplayFile::Deleted);
        assert!(!path.exists());
    }

    #[test]
    fn missing_file_is_ok() {
        let dir = TempDir::new();
        let path = dir.join("LastReplay.rep");

        let result = remove_replay_file(&path).unwrap();

        assert_eq!(result, RemovedReplayFile::NotPresent);
    }

    #[test]
    fn undeletable_file_is_left_alone() {
        let dir = TempDir::new();
        let path = dir.join("LastReplay.rep");
        fs::write(&path, b"replay").unwrap();
        // Denying every sharing mode makes any further open, including the one a delete needs,
        // fail while this handle is alive.
        let handle = OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&path)
            .unwrap();

        let error = remove_replay_file(&path).unwrap_err();

        assert!(path.exists(), "{error}");
        drop(handle);
    }

    /// Where [`build_test_replay_path`] says a replay named anything goes.
    static TEST_REPLAY_PATH: Mutex<Option<PathBuf>> = Mutex::new(None);
    /// How many times [`counting_save`] has been called.
    static SAVES: AtomicU32 = AtomicU32::new(0);

    unsafe extern "C" fn build_test_replay_path(_name: *const i8, out: *mut u8, size: u32) -> u8 {
        let path = TEST_REPLAY_PATH.lock().clone().unwrap();
        let path = path.to_str().unwrap().as_bytes();
        if path.len() >= size as usize {
            return 0;
        }
        unsafe {
            std::ptr::copy_nonoverlapping(path.as_ptr(), out, path.len());
            *out.add(path.len()) = 0;
        }
        1
    }

    unsafe extern "C" fn counting_save(_name: *const i8, _replace_existing: u8) -> i32 {
        SAVES.fetch_add(1, Ordering::Relaxed);
        1
    }

    #[test]
    fn a_sandbox_autosave_leaves_the_last_replay_alone() {
        let dir = TempDir::new();
        let path = dir.join("LastReplay.rep");
        fs::write(&path, b"previous game").unwrap();
        *TEST_REPLAY_PATH.lock() = Some(path.clone());
        let autosave = ReplayAutosave {
            save_replay_by_name: VirtualAddress(0),
            build_replay_file_path: build_test_replay_path,
        };
        let name = c"LastReplay";

        let result =
            unsafe { save_replay_by_name_hook(&autosave, name.as_ptr(), 1, true, counting_save) };

        assert_eq!(result, REPLACE_FAILED);
        assert_eq!(SAVES.load(Ordering::Relaxed), 0);
        assert_eq!(fs::read(&path).unwrap(), b"previous game");
        // SC:R's copy into its autosave folder is refused while this is set.
        assert!(last_save_skipped());
        assert_eq!(fallback_save(), None);

        // The next game that isn't a sandbox one saves as usual.
        let result =
            unsafe { save_replay_by_name_hook(&autosave, name.as_ptr(), 1, false, counting_save) };

        assert_eq!(result, 1);
        assert_eq!(SAVES.load(Ordering::Relaxed), 1);
        assert!(!last_save_skipped());
    }

    /// A command-length table with only the ids these tests use: hotkey (0x13, 3 bytes), leave
    /// (0x57, 2 bytes), chat (0x5c, 82 bytes); everything else unknown, as SC:R's own table
    /// reports unknown ids.
    fn lengths() -> Vec<u32> {
        let mut table = vec![u32::MAX; 0x76];
        table[0x13] = 3;
        table[0x57] = 2;
        table[0x5c] = 82;
        table
    }

    fn record(frame: u32, commands: &[&[u8]]) -> Vec<u8> {
        let mut out = frame.to_le_bytes().to_vec();
        let body: Vec<u8> = commands.iter().flat_map(|c| c.iter().copied()).collect();
        out.push(body.len() as u8);
        out.extend(body);
        out
    }

    const HOTKEY: &[u8] = &[0x00, 0x13, 0x00, 0x00];
    const LEAVE: &[u8] = &[0x01, 0x57, 0x03];

    #[test]
    fn consistent_recording_length_accepts_closed_and_open_records() {
        let mut data = record(424, &[HOTKEY]);
        data.extend(record(425, &[HOTKEY, HOTKEY]));
        assert_eq!(
            consistent_recording_length(&data, None, &lengths()),
            data.len()
        );

        // An open record: header written, count byte still stale, commands appended after it.
        let open_start = data.len() + 5;
        data.extend(record(426, &[]));
        data.extend(LEAVE);
        assert_eq!(
            consistent_recording_length(&data, Some(open_start), &lengths()),
            data.len()
        );
    }

    #[test]
    fn consistent_recording_length_stops_at_bare_command_bytes_after_the_last_record() {
        // The stalled-quit shape: a closed record, then a leave appended without a header.
        let closed = record(425, &[HOTKEY]);
        let mut data = closed.clone();
        data.extend(LEAVE);
        assert_eq!(
            consistent_recording_length(&data, None, &lengths()),
            closed.len()
        );
    }

    #[test]
    fn consistent_recording_length_stops_at_a_record_that_does_not_parse() {
        let first = record(10, &[HOTKEY]);
        let mut data = first.clone();
        // Count says 4 bytes, but the command id is unknown to the table.
        data.extend(record(11, &[&[0x00, 0x42, 0x00, 0x00]]));
        data.extend(record(12, &[HOTKEY]));
        assert_eq!(
            consistent_recording_length(&data, None, &lengths()),
            first.len()
        );

        // A count that overruns the buffer.
        let mut data = first.clone();
        data.extend([13, 0, 0, 0, 40, 0x00, 0x13]);
        assert_eq!(
            consistent_recording_length(&data, None, &lengths()),
            first.len()
        );

        // Commands that end short of the count.
        let mut data = first.clone();
        data.extend([14, 0, 0, 0, 5, 0x00, 0x13, 0x00, 0x00, 0x00]);
        assert_eq!(
            consistent_recording_length(&data, None, &lengths()),
            first.len()
        );
    }

    #[test]
    fn consistent_recording_length_drops_an_open_record_that_does_not_parse() {
        let closed = record(30, &[HOTKEY]);
        let mut data = closed.clone();
        let open_start = data.len() + 5;
        data.extend(record(31, &[]));
        data.extend([0x00, 0x13, 0x00]); // truncated hotkey
        assert_eq!(
            consistent_recording_length(&data, Some(open_start), &lengths()),
            closed.len()
        );
        // A pointer that cannot be an open record's command start walks nothing.
        assert_eq!(consistent_recording_length(&data, Some(2), &lengths()), 0);
    }

    #[test]
    fn sanitize_recording_cuts_the_buffer_and_closes_a_removed_open_record() {
        let closed = record(425, &[HOTKEY]);
        let mut buffer = closed.clone();
        let open_start = buffer.len() + 5;
        buffer.extend(record(426, &[]));
        buffer.extend([0x00, 0x13]);
        let mut replay = ReplayData {
            recording: 1,
            playing_back: 0,
            data_start: buffer.as_mut_ptr(),
            data_length: buffer.len() as u32,
            data_capacity: buffer.len() as u32,
            current_frame_data_start: unsafe { buffer.as_mut_ptr().add(open_start) },
            current_frame: 426,
            data_pos: std::ptr::null_mut(),
        };
        unsafe { sanitize_recording(&mut replay, 426, &lengths()) };
        assert_eq!(replay.data_length as usize, closed.len());
        assert!(replay.current_frame_data_start.is_null());
        assert_eq!(replay.current_frame, 425);

        // A clean buffer is left alone.
        let mut clean = closed.clone();
        let mut replay = ReplayData {
            recording: 1,
            playing_back: 0,
            data_start: clean.as_mut_ptr(),
            data_length: clean.len() as u32,
            data_capacity: clean.len() as u32,
            current_frame_data_start: std::ptr::null_mut(),
            current_frame: 425,
            data_pos: std::ptr::null_mut(),
        };
        unsafe { sanitize_recording(&mut replay, 500, &lengths()) };
        assert_eq!(replay.data_length as usize, closed.len());
        assert_eq!(replay.current_frame, 425);
    }

    #[test]
    fn rearm_recorder_after_save_moves_current_frame_off_the_live_frame() {
        let mut buffer = record(425, &[HOTKEY]);
        let mut replay = ReplayData {
            recording: 1,
            playing_back: 0,
            data_start: buffer.as_mut_ptr(),
            data_length: buffer.len() as u32,
            data_capacity: buffer.len() as u32,
            current_frame_data_start: std::ptr::null_mut(),
            current_frame: 425,
            data_pos: std::ptr::null_mut(),
        };
        // The writer closed the record for frame 425 while the game still sits at frame 425.
        unsafe { rearm_recorder_after_save(&mut replay, 425) };
        assert_eq!(replay.current_frame, 424);

        // A recorder whose frame already moved on, or with a record still open, is untouched.
        replay.current_frame = 425;
        unsafe { rearm_recorder_after_save(&mut replay, 426) };
        assert_eq!(replay.current_frame, 425);
        replay.current_frame_data_start = buffer.as_mut_ptr();
        unsafe { rearm_recorder_after_save(&mut replay, 425) };
        assert_eq!(replay.current_frame, 425);
        // Not recording (a replay being played back): nothing to re-arm.
        replay.current_frame_data_start = std::ptr::null_mut();
        replay.recording = 0;
        unsafe { rearm_recorder_after_save(&mut replay, 425) };
        assert_eq!(replay.current_frame, 425);
    }
}
