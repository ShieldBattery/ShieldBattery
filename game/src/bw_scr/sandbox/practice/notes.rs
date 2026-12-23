//! Notes for comparing a replay with runs of a scenario taken from it: the units of the replay
//! every second while it is followed, and of every run of such a scenario, written to files the
//! tooling reads.

use std::path::PathBuf;

use parking_lot::Mutex;
use serde::Serialize;

use super::super::scenario;
use super::source;
use crate::bw::Bw;
use crate::bw_scr::BwScr;
use crate::sandbox_scenario::Scenario;

/// How many frames apart the units of a followed replay, or of a run played from it, are noted.
const NOTE_INTERVAL: u32 = 24;

/// A unit as noted for comparing a run with the replay: `[tag, owner, unit type, x, y, hit
/// points, shields, order]`, `owner` the scenario index of its player or -1.
#[derive(Clone, Debug, Serialize)]
pub struct UnitNote(u32, i16, u16, i16, i16, i32, i32, u8);

/// The units of the game, owned by one of the players `index_of` gives a scenario index, and the
/// resources.
unsafe fn note_units(bw: &BwScr, index_of: &impl Fn(u8) -> Option<u8>) -> Vec<UnitNote> {
    unsafe {
        let Some(array) = bw.unit_array() else {
            return Vec::new();
        };
        bw.active_units()
            .filter(|x| !x.id().is_subunit() && !super::super::is_dying_or_erased(*x))
            .filter_map(|unit| {
                let owner = match index_of(unit.player()) {
                    Some(x) => i16::from(x),
                    None if unit.id().is_resource_container() => -1,
                    None => return None,
                };
                let position = unit.position();
                let raw = *unit;
                Some(UnitNote(
                    array.to_unique_id(unit),
                    owner,
                    unit.id().0,
                    position.x,
                    position.y,
                    (*raw).flingy.hitpoints,
                    (*raw).shields,
                    unit.order().0,
                ))
            })
            .collect()
    }
}

/// A follow of the replay written to a file instead of sent to the app: the scenario, and the
/// units every [`NOTE_INTERVAL`] frames. With `drop_side`, the side's own commands from the
/// moment on are left out of the replay.
pub struct DebugFollow {
    pub path: PathBuf,
    pub drop_side: bool,
    notes: Vec<FrameNote>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FrameNote {
    frame: u32,
    units: Vec<UnitNote>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Written<'a> {
    scenario: &'a Scenario,
    side: u8,
    drop_side: bool,
    simplified: &'a [(String, u32)],
    notes: &'a [FrameNote],
}

impl DebugFollow {
    pub fn new(path: String, drop_side: bool) -> DebugFollow {
        DebugFollow {
            path: path.into(),
            drop_side,
            notes: Vec::new(),
        }
    }

    /// Notes the units `relative` frames after the moment, when due, up to `frames` after it.
    pub unsafe fn note(
        &mut self,
        bw: &BwScr,
        relative: u32,
        frames: u32,
        index_of: &[Option<u8>; 8],
    ) {
        if relative.is_multiple_of(NOTE_INTERVAL) && relative <= frames {
            let units = unsafe {
                note_units(bw, &|player| {
                    index_of.get(usize::from(player)).copied().flatten()
                })
            };
            self.notes.push(FrameNote {
                frame: relative,
                units,
            });
        }
    }

    /// Writes the follow to its file.
    pub fn write(self, side: u8, scenario: &Scenario, simplified: &[(String, u32)]) {
        let written = Written {
            scenario,
            side,
            drop_side: self.drop_side,
            simplified,
            notes: &self.notes,
        };
        let result = serde_json::to_vec(&written)
            .map_err(std::io::Error::other)
            .and_then(|bytes| std::fs::write(&self.path, bytes));
        match result {
            Ok(()) => info!(
                "Practice: wrote the capture to {}: {} notes",
                self.path.display(),
                self.notes.len(),
            ),
            Err(e) => error!(
                "Practice: couldn't write the capture to {}: {e}",
                self.path.display()
            ),
        }
    }
}

static RUN_NOTES: Mutex<Option<PathBuf>> = Mutex::new(None);

/// Has the units of every run of a scenario taken from a replay noted every [`NOTE_INTERVAL`]
/// frames, as lines of JSON appended to `path`.
pub fn note_runs_to(path: String) {
    *RUN_NOTES.lock() = Some(path.into());
}

/// Notes the units at frame `frame` of a run of `kind`, when due.
pub(in crate::bw_scr::sandbox) unsafe fn note_run_frame(bw: &BwScr, kind: &str, frame: u32) {
    use std::io::Write as _;
    unsafe {
        let Some(path) = RUN_NOTES.lock().clone() else {
            return;
        };
        if source().is_none() || !frame.is_multiple_of(NOTE_INTERVAL) {
            return;
        }
        let slot_players = scenario::slot_players();
        let index_of = |player: u8| {
            slot_players
                .iter()
                .position(|&x| x == Some(player))
                .map(|x| x as u8)
        };
        let mut line = serde_json::json!({
            "kind": kind,
            "frame": frame,
            "units": note_units(bw, &index_of),
        });
        if frame == 0 {
            line["start"] = serde_json::json!(
                scenario::rebuilt_tags()
                    .into_iter()
                    .map(|(index, tag)| [index, tag.0])
                    .collect::<Vec<_>>()
            );
        }
        let written = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)
            .and_then(|mut file| writeln!(file, "{line}"));
        if let Err(e) = written {
            warn!("Practice: couldn't note the run in {}: {e}", path.display());
        }
    }
}
