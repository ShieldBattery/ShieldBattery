//! Practising from a moment of a replay: the replay's position at that moment taken as a scenario,
//! and its players' commands from there on played back in the game rebuilt from it.
//!
//! In the replay, the position is captured at the frame the viewer asks at (see
//! [`scenario::capture_replay`]), with the tag each unit had and what each player had selected
//! and in their control groups. The replay is then followed on for a while (see [`follow`]), and
//! every command its players give that acts on units is kept, with what each unit it names was as
//! the command ran: its owner, type and place. All of it is the scenario's [`ReplaySource`], which
//! goes to the app to open a sandbox game of, straight in Try.
//!
//! In the game rebuilt from the position, the replay's commands are played back as a script of
//! their own (see [`super::playback`]), each tag a command names swapped for the unit standing in
//! for it there: the unit rebuilt from the one there was at the moment, or the nearest one of the
//! same owner and type to where the replay's was.

use std::sync::Arc;

use base64::prelude::{BASE64_STANDARD, Engine as _};

use super::playback::{Script, ScriptCommand};
use super::scenario::{self, UnitTag};
use crate::bw_scr::BwScr;
use crate::sandbox_scenario::{ReplaySource, ReplayUnit};

pub(super) use super::playback::NO_OWNER;

mod follow;
#[cfg(debug_assertions)]
mod notes;

#[cfg(debug_assertions)]
pub use follow::ask_replay_capture;
pub use follow::{
    Failure, Shown, after_frame, begin, cancel, failed, replay_command, replay_frame, shown,
};
#[cfg(debug_assertions)]
pub(super) use notes::note_run_frame;
#[cfg(debug_assertions)]
pub use notes::{DebugFollow, note_runs_to};

// ---- In the game rebuilt from the replay's position ----

/// The replay the launched scenario was taken from, if it was.
pub(super) fn source() -> Option<&'static ReplaySource> {
    scenario::launched_scenario()?.from_replay.as_ref()
}

/// Every player of the launched scenario, by their game player id, if it was taken from a replay.
pub(super) fn all_players() -> Option<Vec<u8>> {
    source()?;
    Some(scenario::slot_players().into_iter().flatten().collect())
}

/// How many frames of the replay after the moment the launched scenario holds, if it was taken
/// from one.
pub(super) fn replay_frames() -> Option<u32> {
    source().map(|x| x.frames)
}

/// The replay's commands of the game players `players` from the moment the launched scenario was
/// taken at, to be played back in a run from its start, if it was taken from a replay.
// TODO(practise-from-here): a replay's commands are played back as they are, with no handover
// once the game has drifted from the replay's.
pub(super) unsafe fn replay_script(bw: &BwScr, players: &[u8]) -> Option<Arc<Script>> {
    let source = source()?;
    let slot_players = scenario::slot_players();
    let player_id = |index: u8| slot_players.get(usize::from(index)).copied().flatten();
    let start = source
        .unit_tags
        .iter()
        .enumerate()
        .filter(|x| *x.1 != 0)
        .filter_map(|(index, &tag)| unsafe {
            let unit = scenario::rebuilt_unit(bw, index as u32)?;
            Some((tag, UnitTag::of(bw, unit)?.0))
        })
        .collect();
    let states = source
        .players
        .iter()
        .enumerate()
        .filter_map(|(index, state)| {
            let player = player_id(index as u8).filter(|x| players.contains(x))?;
            Some((player, state.clone()))
        })
        .collect();
    let commands = source
        .commands
        .iter()
        .filter_map(|command| {
            let player = player_id(command.player).filter(|x| players.contains(x))?;
            Some(ScriptCommand {
                frame: command.frame,
                player,
                bytes: BASE64_STANDARD.decode(&command.bytes).ok()?,
                units: command
                    .units
                    .iter()
                    .map(|&ReplayUnit(tag, owner, unit_type, x, y)| {
                        let owner = match owner {
                            NO_OWNER => NO_OWNER,
                            index => player_id(index).unwrap_or(NO_OWNER),
                        };
                        ReplayUnit(tag, owner, unit_type, x, y)
                    })
                    .collect(),
            })
        })
        .collect();
    Some(Arc::new(Script {
        start,
        states,
        commands,
        side: None,
    }))
}
