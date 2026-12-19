//! Following a replay from a moment of it: taking its position there as a scenario, keeping the
//! commands its players give after it with what each unit they name was, and noting the units of
//! the replay, and of runs of a scenario taken from one, every second for comparing them.

use std::path::PathBuf;

use base64::prelude::{BASE64_STANDARD, Engine as _};
use parking_lot::Mutex;
use serde::Serialize;

use super::super::scenario;
use super::{NO_OWNER, command_tags, source};
use crate::bw::players::StormPlayerId;
use crate::bw::unit::Unit;
use crate::bw::{self, Bw};
use crate::bw_scr::BwScr;
use crate::bw_scr::replay_playback::ReplayCommand as PlaybackCommand;
use crate::sandbox_scenario::{
    ReplayCommand, ReplayPlayerState, ReplaySource, ReplayUnit, Scenario,
};

/// The control groups a command can assign.
const GROUPS: usize = 10;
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

/// A capture of the replay asked for.
struct Follow {
    side: u8,
    at: u32,
    frames: u32,
    drop_side: bool,
    path: PathBuf,
    taken: Option<Taken>,
}

/// The position taken, and what has been followed of the replay since.
struct Taken {
    scenario: Scenario,
    /// The scenario index of each game player id.
    index_of: [Option<u8>; 8],
    commands: Vec<ReplayCommand>,
    notes: Vec<FrameNote>,
    /// How many units of each kind were taken without some of their state, or not at all.
    simplified: Vec<(String, u32)>,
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

static FOLLOW: Mutex<Option<Follow>> = Mutex::new(None);

/// Asks for the replay's position at frame `at` to be taken as a scenario played as the game
/// player `side`, the replay followed `frames` frames on, and all of it written to `path` as
/// JSON: the scenario, with what the replay's players did over those frames as its
/// [`ReplaySource`], and the units every [`NOTE_INTERVAL`] frames. With `drop_side`, `side`'s
/// commands from `at` on are left out of the replay. The replay is played at its fastest while it
/// is followed, and paused once it has been.
pub fn ask_replay_capture(side: u8, at: u32, frames: u32, path: String, drop_side: bool) {
    info!(
        "Practise: capture of player {side} at frame {at} asked for, {frames} frames followed{}",
        if drop_side {
            ", their commands left out"
        } else {
            ""
        }
    );
    *FOLLOW.lock() = Some(Follow {
        side,
        at,
        frames,
        drop_side,
        path: path.into(),
        taken: None,
    });
}

/// Takes the position or notes the units when due, at the start of the replay's frame `frame`,
/// before its commands run.
pub unsafe fn replay_frame(bw: &BwScr, frame: u32) {
    unsafe {
        let mut guard = FOLLOW.lock();
        let Some(follow) = guard.as_mut() else {
            return;
        };
        if frame < follow.at {
            return;
        }
        if follow.taken.is_none() {
            if frame > follow.at {
                warn!(
                    "Practise: the replay was at frame {frame} past {}; nothing taken",
                    follow.at
                );
                *guard = None;
                return;
            }
            let Some(taken) = take(bw, follow.side) else {
                warn!("Practise: the replay's position couldn't be taken");
                *guard = None;
                return;
            };
            follow.taken = Some(taken);
            bw.send_replay_command(PlaybackCommand::Speed {
                speed_index: 6,
                multiplier: 16,
                paused: false,
            });
        }
        let relative = frame - follow.at;
        let Some(taken) = follow.taken.as_mut() else {
            return;
        };
        if relative.is_multiple_of(NOTE_INTERVAL) && relative <= follow.frames {
            let index_of = taken.index_of;
            taken.notes.push(FrameNote {
                frame: relative,
                units: note_units(bw, &|player| {
                    index_of.get(usize::from(player)).copied().flatten()
                }),
            });
        }
        if relative >= follow.frames
            && let Some(follow) = guard.take()
        {
            bw.send_replay_command(PlaybackCommand::Speed {
                speed_index: 6,
                multiplier: 1,
                paused: true,
            });
            write(follow);
        }
    }
}

/// Notes `command`, which the replay's storm player `storm` gave at the replay's frame
/// `command_frame`, as it is about to run. Returns whether it is to run.
pub unsafe fn replay_command(bw: &BwScr, storm: u8, command_frame: u32, command: &[u8]) -> bool {
    unsafe {
        let mut guard = FOLLOW.lock();
        let Some(follow) = guard.as_mut() else {
            return true;
        };
        let Some(taken) = follow.taken.as_mut() else {
            return true;
        };
        if command_frame < follow.at || command_frame >= follow.at + follow.frames {
            return true;
        }
        let Some(player) = bw.unique_player_for_storm(StormPlayerId(storm)) else {
            return true;
        };
        let Some(index) = taken.index_of.get(usize::from(player)).copied().flatten() else {
            return true;
        };
        if follow.drop_side && player == follow.side {
            return false;
        }
        if !command
            .first()
            .is_some_and(|&x| super::super::control::acts_on_units(x))
        {
            return true;
        }
        let index_of = taken.index_of;
        let units = match bw.unit_array() {
            Some(array) => command_tags(command)
                .into_iter()
                .filter_map(|tag| {
                    let unit = array.get_by_unique_id(tag)?;
                    let position = unit.position();
                    Some(ReplayUnit(
                        tag,
                        index_of
                            .get(usize::from(unit.player()))
                            .copied()
                            .flatten()
                            .unwrap_or(NO_OWNER),
                        unit.id().0,
                        position.x,
                        position.y,
                    ))
                })
                .collect(),
            None => Vec::new(),
        };
        taken.commands.push(ReplayCommand {
            frame: command_frame - follow.at,
            player: index,
            bytes: BASE64_STANDARD.encode(command),
            units,
        });
        true
    }
}

/// Takes the replay's position as a scenario played as `side`.
unsafe fn take(bw: &BwScr, side: u8) -> Option<Taken> {
    unsafe {
        let captured = scenario::capture_replay(bw, side)?;
        let array = bw.unit_array()?;
        let mut index_of = [None; 8];
        for (i, &id) in captured.player_ids.iter().enumerate() {
            if let Some(slot) = index_of.get_mut(usize::from(id)) {
                *slot = Some(i as u8);
            }
        }
        let mut unit_tags = vec![0; captured.scenario.units.len()];
        for (&address, &index) in &captured.indexes {
            if let (Some(unit), Some(tag)) = (
                Unit::from_ptr(address as *mut bw::Unit),
                unit_tags.get_mut(index as usize),
            ) {
                *tag = array.to_unique_id(unit);
            }
        }
        let game = bw.game();
        let players = captured
            .player_ids
            .iter()
            .map(|&id| {
                let selection = bw
                    .simulated_selection_of(usize::from(id))
                    .into_iter()
                    .filter_map(|x| Unit::from_ptr(x.unit()))
                    .map(|x| array.to_unique_id(x))
                    .collect();
                let groups = (*game)
                    .selection_hotkeys
                    .get(usize::from(id))
                    .map(|groups| {
                        groups
                            .iter()
                            .take(GROUPS)
                            .enumerate()
                            .filter_map(|(group, tags)| {
                                let tags: Vec<u32> =
                                    tags.iter().copied().filter(|&x| x != 0).collect();
                                (!tags.is_empty()).then_some((group as u8, tags))
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                ReplayPlayerState { selection, groups }
            })
            .collect();
        let simplified = captured
            .simplified
            .iter()
            .map(|(state, count)| (format!("{state:?}"), *count))
            .collect();
        let mut scenario = captured.scenario;
        scenario.from_replay = Some(ReplaySource {
            frame: (*game).frame_count,
            frames: 0,
            unit_tags,
            players,
            commands: Vec::new(),
        });
        info!(
            "Practise: took frame {} as player {side}: {} units, players {:?}",
            (*game).frame_count,
            scenario.units.len(),
            captured.player_ids,
        );
        Some(Taken {
            scenario,
            index_of,
            commands: Vec::new(),
            notes: Vec::new(),
            simplified,
        })
    }
}

/// Writes what was followed of the replay to the file asked for.
fn write(follow: Follow) {
    let Some(mut taken) = follow.taken else {
        return;
    };
    if let Some(source) = taken.scenario.from_replay.as_mut() {
        source.frames = follow.frames;
        source.commands = std::mem::take(&mut taken.commands);
    }
    let written = Written {
        scenario: &taken.scenario,
        side: follow.side,
        drop_side: follow.drop_side,
        simplified: &taken.simplified,
        notes: &taken.notes,
    };
    let result = serde_json::to_vec(&written)
        .map_err(std::io::Error::other)
        .and_then(|bytes| std::fs::write(&follow.path, bytes));
    match result {
        Ok(()) => info!(
            "Practise: wrote the capture to {}: {} commands, {} notes",
            follow.path.display(),
            taken
                .scenario
                .from_replay
                .as_ref()
                .map_or(0, |x| x.commands.len()),
            taken.notes.len(),
        ),
        Err(e) => error!(
            "Practise: couldn't write the capture to {}: {e}",
            follow.path.display()
        ),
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
            warn!("Practise: couldn't note the run in {}: {e}", path.display());
        }
    }
}
