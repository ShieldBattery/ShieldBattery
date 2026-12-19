//! Practising from a moment of a replay: the replay's position at that moment taken as a scenario,
//! and its players' commands from there on played back in the game rebuilt from it.
//!
//! In the replay, the position is captured at the frame asked for (see
//! [`scenario::capture_replay`]), with the tag each unit had and what each player had selected
//! and in their control groups. The replay then plays on for the frames asked for, and every
//! command its players give that acts on units is kept, with what each unit it names was as the
//! command ran: its owner, type and place. All of it is the scenario's [`ReplaySource`].
//!
//! The rebuilt game's units have other tags than the replay's, and the units made after the
//! moment come out in another order, so a command is played back with each tag it names swapped
//! for the unit standing in for that one (see [`Driver`]): the unit rebuilt from it for one there
//! was at the moment, and otherwise the nearest unit of the same owner and type to where the
//! replay's was, that stands in for no other. A unit once found keeps standing in for the
//! replay's while it lives. A command naming only units nothing stands in for is dropped.
//!
//! Before a player's first command is played back, their control groups and selection are made
//! what they were at the moment, by commands of their own, since the commands after it recall
//! groups and act on the selection made before it.

use std::collections::{HashMap, HashSet};

use base64::prelude::{BASE64_STANDARD, Engine as _};

use super::scenario::{self, UnitTag};
use crate::bw::Bw;
use crate::bw_scr::BwScr;
use crate::sandbox_scenario::{ControlledBy, ReplaySource, ReplayUnit};

// TODO(practise-from-here): the replay viewer gets a control that takes its position; until then
// only the debug control asks for it.
#[cfg(debug_assertions)]
mod follow;
#[cfg(debug_assertions)]
pub(super) use follow::note_run_frame;
#[cfg(debug_assertions)]
pub use follow::{ask_replay_capture, note_runs_to, replay_command, replay_frame};

/// How far, in map pixels, the unit standing in for one of the replay's is looked for from where
/// the replay's stood.
const MATCH_DISTANCE: i32 = 32 * 24;
/// The owner a [`ReplayUnit`] has when it is none of the scenario's players'.
pub(super) const NO_OWNER: u8 = 255;
/// The game player id of the map's neutral units.
const NEUTRAL: u8 = 11;

/// The units a game command names by their tags, as the offset of each tag in the command and
/// whether it is 4 bytes long rather than 2.
fn tag_places(command: &[u8]) -> Vec<(usize, bool)> {
    use crate::bw::commands::id;
    let Some(&first) = command.first() else {
        return Vec::new();
    };
    let count = || usize::from(command.get(1).copied().unwrap_or(0));
    match first {
        id::SELECT | id::SELECT_ADD | id::SELECT_REMOVE => {
            (0..count()).map(|i| (2 + i * 2, false)).collect()
        }
        id::SELECT_EXTENDED | id::SELECT_ADD_EXTENDED | id::SELECT_REMOVE_EXTENDED => {
            (0..count()).map(|i| (2 + i * 4, true)).collect()
        }
        id::RIGHT_CLICK | id::TARGETED_ORDER => vec![(5, false)],
        id::RIGHT_CLICK_EXTENDED | id::TARGETED_ORDER_EXTENDED => vec![(5, true)],
        id::UNLOAD => vec![(1, false)],
        id::UNLOAD_EXTENDED => vec![(1, true)],
        _ => Vec::new(),
    }
    .into_iter()
    .filter(|&(at, long)| command.len() >= at + if long { 4 } else { 2 })
    .collect()
}

fn read_tag(command: &[u8], (at, long): (usize, bool)) -> u32 {
    match long {
        true => u32::from_le_bytes([
            command[at],
            command[at + 1],
            command[at + 2],
            command[at + 3],
        ]),
        false => u32::from(u16::from_le_bytes([command[at], command[at + 1]])),
    }
}

/// The tags `command` names, 0 (no unit) left out.
#[cfg(any(debug_assertions, test))]
pub fn command_tags(command: &[u8]) -> Vec<u32> {
    tag_places(command)
        .into_iter()
        .map(|place| read_tag(command, place))
        .filter(|&x| x != 0)
        .collect()
}

/// `command` with each tag it names swapped for what `swap` gives for it. A selection keeps only
/// the units `swap` gives one for, and is `None` when that leaves none; a target that gets none
/// becomes no unit, the order going to the target's place; an unload of a unit that gets none is
/// `None`.
pub fn swap_tags(command: &[u8], mut swap: impl FnMut(u32) -> Option<u32>) -> Option<Vec<u8>> {
    use crate::bw::commands::id;
    let places = tag_places(command);
    let first = *command.first()?;
    let is_selection = matches!(
        first,
        id::SELECT
            | id::SELECT_ADD
            | id::SELECT_REMOVE
            | id::SELECT_EXTENDED
            | id::SELECT_ADD_EXTENDED
            | id::SELECT_REMOVE_EXTENDED
    );
    if is_selection {
        let long = places.first().is_none_or(|x| x.1);
        let tags: Vec<u32> = places
            .iter()
            .map(|&place| read_tag(command, place))
            .filter_map(&mut swap)
            .filter(|&x| long || x <= 0xffff)
            .collect();
        if tags.is_empty() {
            return None;
        }
        let mut out = vec![first, tags.len() as u8];
        for tag in tags {
            match long {
                true => out.extend_from_slice(&tag.to_le_bytes()),
                false => out.extend_from_slice(&(tag as u16).to_le_bytes()),
            }
        }
        return Some(out);
    }
    let mut out = command.to_vec();
    for (at, long) in places {
        let tag = read_tag(command, (at, long));
        let swapped = match tag {
            0 => Some(0),
            tag => swap(tag).filter(|&x| long || x <= 0xffff),
        };
        let swapped = match swapped {
            Some(x) => x,
            None if matches!(first, id::UNLOAD | id::UNLOAD_EXTENDED) => return None,
            None => 0,
        };
        match long {
            true => out[at..at + 4].copy_from_slice(&swapped.to_le_bytes()),
            false => out[at..at + 2].copy_from_slice(&(swapped as u16).to_le_bytes()),
        }
    }
    Some(out)
}

/// The select command of `tags`, as the game's extended selection names units.
fn select_command(tags: &[u32]) -> Vec<u8> {
    let tags = &tags[..tags.len().min(super::orders::SELECTION_SLOTS)];
    let mut command = vec![crate::bw::commands::id::SELECT_EXTENDED, tags.len() as u8];
    for tag in tags {
        command.extend_from_slice(&tag.to_le_bytes());
    }
    command
}

// ---- In the game rebuilt from the replay's position ----

/// The replay the launched scenario was taken from, if it was.
pub(super) fn source() -> Option<&'static ReplaySource> {
    scenario::launched_scenario()?.from_replay.as_ref()
}

/// The players of the launched scenario who are controlled by the replay it was taken from, by
/// their index, if it was taken from one.
pub(super) fn replay_controlled() -> Option<Vec<u8>> {
    let scenario = scenario::launched_scenario()?;
    scenario.from_replay.as_ref()?;
    Some(
        scenario
            .players
            .iter()
            .enumerate()
            .filter(|x| x.1.controlled_by == Some(ControlledBy::Replay))
            .map(|x| x.0 as u8)
            .collect(),
    )
}

/// Every player of the launched scenario, by their index, if it was taken from a replay.
pub(super) fn all_players() -> Option<Vec<u8>> {
    let scenario = scenario::launched_scenario()?;
    scenario.from_replay.as_ref()?;
    Some((0..scenario.players.len() as u8).collect())
}

/// How many frames of the replay after the moment the launched scenario holds, if it was taken
/// from one.
pub(super) fn replay_frames() -> Option<u32> {
    source().map(|x| x.frames)
}

/// Plays back the replay's commands of some of the scenario's players in a run from the
/// scenario's start.
#[derive(Clone, Debug)]
pub(super) struct Driver {
    /// The scenario indexes of the players whose commands are played back.
    players: Vec<u8>,
    /// How many of the replay's commands the run has gone past.
    cursor: usize,
    /// Whether the players' groups and selection have been made what they were at the moment.
    primed: bool,
    /// The tag of the unit standing in for each of the replay's, by the replay's tag.
    stand_ins: HashMap<u32, u32>,
    /// How many commands were played back, and how many dropped for naming no unit that stands
    /// in for one of the replay's.
    played: u32,
    dropped: u32,
    /// How many units of the replay were given a stand-in by where they stood.
    found_by_place: u32,
}

impl Driver {
    /// Plays back `players`' commands from the start of a run.
    pub(super) fn new(players: Vec<u8>) -> Driver {
        Driver {
            players,
            cursor: 0,
            primed: false,
            stand_ins: HashMap::new(),
            played: 0,
            dropped: 0,
            found_by_place: 0,
        }
    }

    /// Plays back `players`' commands from frame `frame` of a run, after the commands of that
    /// frame have run.
    pub(super) fn resumed_after(players: Vec<u8>, frame: u32) -> Driver {
        let cursor = source().map_or(0, |x| x.commands.partition_point(|x| x.frame <= frame));
        Driver {
            players,
            cursor,
            primed: true,
            stand_ins: HashMap::new(),
            played: 0,
            dropped: 0,
            found_by_place: 0,
        }
    }

    /// The commands due at frame `frame` of the run, as the game player each is given as and its
    /// bytes, the tags it names swapped for those of the units standing in for them.
    pub(super) unsafe fn due(&mut self, bw: &BwScr, frame: u32) -> Vec<(u8, Vec<u8>)> {
        unsafe {
            let Some(source) = source() else {
                return Vec::new();
            };
            let slot_players = scenario::slot_players();
            let player_id = |index: u8| slot_players.get(usize::from(index)).copied().flatten();
            let mut due = Vec::new();
            if !self.primed {
                self.primed = true;
                for (index, unit_tag) in source.unit_tags.iter().enumerate() {
                    if let Some(unit) = scenario::rebuilt_unit(bw, index as u32)
                        && let Some(tag) = UnitTag::of(bw, unit)
                    {
                        self.stand_ins.insert(*unit_tag, tag.0);
                    }
                }
                for &index in &self.players {
                    let (Some(player), Some(state)) =
                        (player_id(index), source.players.get(usize::from(index)))
                    else {
                        continue;
                    };
                    let known = |tags: &[u32]| -> Vec<u32> {
                        tags.iter()
                            .filter_map(|x| self.stand_ins.get(x).copied())
                            .collect()
                    };
                    for (group, tags) in &state.groups {
                        let tags = known(tags);
                        if !tags.is_empty() {
                            due.push((player, select_command(&tags)));
                            due.push((player, vec![crate::bw::commands::id::HOTKEY, 0, *group]));
                        }
                    }
                    let selection = known(&state.selection);
                    if !selection.is_empty() {
                        due.push((player, select_command(&selection)));
                    }
                }
            }
            while let Some(command) = source.commands.get(self.cursor) {
                if command.frame > frame {
                    break;
                }
                self.cursor += 1;
                if !self.players.contains(&command.player) {
                    continue;
                }
                let Some(player) = player_id(command.player) else {
                    continue;
                };
                let Ok(bytes) = BASE64_STANDARD.decode(&command.bytes) else {
                    continue;
                };
                match self.swap(bw, &bytes, &command.units, &player_id) {
                    Some(bytes) => {
                        self.played += 1;
                        due.push((player, bytes));
                    }
                    None => self.dropped += 1,
                }
            }
            due
        }
    }

    /// What the playback did, for the log.
    pub(super) fn summary(&self) -> String {
        format!(
            "{} commands played back, {} dropped, {} units found by place",
            self.played, self.dropped, self.found_by_place,
        )
    }

    /// `command` with the tags it names swapped for those of the units standing in for them, `units`
    /// being what each named was in the replay.
    unsafe fn swap(
        &mut self,
        bw: &BwScr,
        command: &[u8],
        units: &[ReplayUnit],
        player_id: &impl Fn(u8) -> Option<u8>,
    ) -> Option<Vec<u8>> {
        unsafe {
            let array = bw.unit_array()?;
            let alive = |tag: u32| {
                array
                    .get_by_unique_id(tag)
                    .filter(|x| !super::is_dying_or_erased(*x))
            };
            swap_tags(command, |tag| {
                if let Some(&stand_in) = self.stand_ins.get(&tag)
                    && alive(stand_in).is_some()
                {
                    return Some(stand_in);
                }
                let &ReplayUnit(_, owner, unit_type, x, y) = units.iter().find(|x| x.0 == tag)?;
                let owner = match owner {
                    NO_OWNER => NEUTRAL,
                    index => player_id(index)?,
                };
                let taken: HashSet<u32> = self
                    .stand_ins
                    .values()
                    .copied()
                    .filter(|&x| alive(x).is_some())
                    .collect();
                let found = bw
                    .active_units()
                    .filter(|unit| {
                        unit.player() == owner
                            && unit.id().0 == unit_type
                            && !super::is_dying_or_erased(*unit)
                    })
                    .map(|unit| {
                        let position = unit.position();
                        let distance = (i32::from(position.x) - i32::from(x)).abs()
                            + (i32::from(position.y) - i32::from(y)).abs();
                        (distance, array.to_unique_id(unit))
                    })
                    .filter(|&(distance, tag)| distance <= MATCH_DISTANCE && !taken.contains(&tag))
                    .min_by_key(|x| x.0)?
                    .1;
                self.stand_ins.insert(tag, found);
                self.found_by_place += 1;
                Some(found)
            })
        }
    }
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn a_selection_keeps_the_units_swapped() {
        let command = [0x63, 3, 1, 0, 0, 0, 2, 0, 0, 0, 3, 0, 0, 0];
        assert_eq!(command_tags(&command), vec![1, 2, 3]);
        let swapped = swap_tags(&command, |x| (x != 2).then_some(x + 100)).unwrap();
        assert_eq!(swapped, vec![0x63, 2, 101, 0, 0, 0, 103, 0, 0, 0]);
        assert_eq!(swap_tags(&command, |_| None), None);
    }

    #[test]
    fn a_target_nothing_stands_in_for_becomes_no_unit() {
        // Extended targeted order: x, y, target, fog unit, order, queued.
        let command = [0x61, 10, 0, 20, 0, 7, 0, 0, 0, 0xe4, 0, 14, 0];
        assert_eq!(command_tags(&command), vec![7]);
        let swapped = swap_tags(&command, |_| None).unwrap();
        assert_eq!(swapped, [0x61, 10, 0, 20, 0, 0, 0, 0, 0, 0xe4, 0, 14, 0]);
        let swapped = swap_tags(&command, |_| Some(0x1234)).unwrap();
        assert_eq!(
            swapped,
            [0x61, 10, 0, 20, 0, 0x34, 0x12, 0, 0, 0xe4, 0, 14, 0]
        );
    }

    #[test]
    fn an_order_with_no_target_is_left_as_it_is() {
        let command = [0x61, 10, 0, 20, 0, 0, 0, 0, 0, 0xe4, 0, 14, 0];
        assert!(command_tags(&command).is_empty());
        assert_eq!(swap_tags(&command, |_| None).as_deref(), Some(&command[..]));
        // Train, which names no unit.
        assert_eq!(
            swap_tags(&[0x1f, 0x25, 0], |_| None),
            Some(vec![0x1f, 0x25, 0])
        );
    }

    #[test]
    fn an_unload_of_a_unit_nothing_stands_in_for_is_dropped() {
        assert_eq!(swap_tags(&[0x62, 5, 0, 0, 0], |_| None), None);
        assert_eq!(
            swap_tags(&[0x62, 5, 0, 0, 0], |_| Some(9)),
            Some(vec![0x62, 9, 0, 0, 0])
        );
    }

    #[test]
    fn a_short_selection_leaves_out_tags_too_long_for_it() {
        let command = [0x09, 2, 1, 0, 2, 0];
        assert_eq!(
            swap_tags(&command, |x| Some(if x == 1 { 0x1_0000 } else { 5 })),
            Some(vec![0x09, 1, 5, 0])
        );
    }
}
