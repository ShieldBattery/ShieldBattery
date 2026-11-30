//! Makes the selections the replay records for the harness's stand-in player as the person's own
//! local selections, at the moment a person whose turns are `pipe` steps in flight would have made
//! them: while the frame `pipe` before the one the replay runs the command on is shown.
//!
//! A live game's local selection is what the person made, and the selection commands those make
//! are what the simulation's selection for them holds once they run. The rollback engine leans on
//! that after a rollback (see [`crate::rollback::selection::reconcile`]), estimating from the frame
//! a selection was made on when its command has run, and on the selection the person keeps to
//! decide what a restore puts back. Random selections exercise neither, since no command follows
//! them; mirroring the replay's own ones does both, with the timing the person had.
//!
//! Mirrored: plain selections, adding units to the selection and taking them out, and recalling a
//! hotkey group. A recall selects what the simulation holds in that group at the moment the
//! person recalls it, or, when they had assigned or added to the group and the replay hasn't run
//! that yet, what the change leaves the group holding, as a live recall does (see
//! [`crate::bw_scr::sent_group_changes`]). A command whose units the local selection already
//! holds, exactly, is left alone: that is the game catching the simulation's selection up with
//! one of its own changes to the local one (such as taking a drone that started a building out of
//! a group), which isn't the person selecting. Units the selection UI couldn't select together
//! are left out of a group, as the UI never makes one with them.
//!
//! The mirror works out what each assign and add leaves its group holding from the local
//! selection at the moment the person makes it, the way a live game does for a recall that
//! follows it closely. Once the replay has run the change, the group the simulation holds says
//! whether that was right, and the mirror logs each one that wasn't with a running tally (see
//! [`check_changes`]).

use std::sync::atomic::{AtomicU32, Ordering};

use byteorder::{ByteOrder, LittleEndian};
use parking_lot::Mutex;

use crate::bw::players::StormPlayerId;
use crate::bw::{Bw, commands};
use crate::bw_scr::BwScr;
use crate::bw_scr::sent_group_changes::{GroupChange, GroupOwner, GroupUnits, SentGroupChanges};

pub(super) const ENV_VAR: &str = "SB_ROLLBACK_HARNESS_OWN_SELECTIONS";

/// The turns the person has in flight, as [`ENV_VAR`] gives them, or 0 when nothing is mirrored.
static PIPE: AtomicU32 = AtomicU32::new(0);

/// How many frames after the replay runs a group change the mirror reads the group it left. The
/// frames shown run ahead of the confirmed ones by at most the prediction limit, and the stand-in
/// can be one of the players whose commands are held back, so a group read sooner could be from
/// before the change.
const CHECK_CHANGE_AFTER: u32 = 16;

/// How many checked group changes go by between two lines of the running tally.
const TALLY_EVERY: u32 = 10;

/// A selection command the replay records for the stand-in player.
#[derive(Clone, Debug, Eq, PartialEq)]
enum Command {
    Select(Vec<u32>),
    Add(Vec<u32>),
    Remove(Vec<u32>),
    Recall(u8),
    /// Assigns the selection to a hotkey group or adds it to one, leaving the selection alone.
    ChangeGroup(GroupChange, u8),
}

impl Command {
    /// Whether the simulation writes hotkey group `group` when it runs the command. A recall
    /// writes the group it recalls too: it takes out the units that are gone.
    fn writes_group(&self, group: u8) -> bool {
        match self {
            Command::Recall(x) | Command::ChangeGroup(_, x) => *x == group,
            _ => false,
        }
    }
}

/// A group change the mirror made as the person's, until the group the replay's run of it leaves
/// has been read.
struct MadeChange {
    change: GroupChange,
    group: u8,
    /// The frame the replay runs the change on.
    run_on: u32,
    /// The units the mirror worked out the change leaves the group holding.
    units: GroupUnits,
}

/// How the group changes checked so far came out, and how many recalls read one the replay hadn't
/// run yet.
struct Tally {
    held: u32,
    reordered: u32,
    without_units: u32,
    differed: u32,
    /// Changes whose group no longer held the units worked out and that the replay had written
    /// again before it could be read.
    overwritten: u32,
    recalls_of_awaited: u32,
}

/// How the group the replay's run of a change left compares with the units worked out for it.
#[derive(Debug, Eq, PartialEq)]
enum Outcome {
    Held,
    /// The same units in another order. The simulation's selection and the local one order their
    /// units differently once a recall has taken a dead unit out of its group: the simulation
    /// moves the group's last unit into the gap.
    Reordered,
    /// The units worked out, in their order, less these: units the person had selected when they
    /// made the change and the simulation's selection no longer held when it ran, such as one
    /// that died in between.
    Without(Vec<u32>),
    Differed,
}

impl Outcome {
    fn of(worked_out: &GroupUnits, in_table: &GroupUnits) -> Outcome {
        let stored = |group: &GroupUnits| {
            group
                .iter()
                .copied()
                .take_while(|&x| x != 0)
                .collect::<Vec<_>>()
        };
        let (worked_out, in_table) = (stored(worked_out), stored(in_table));
        let missing = worked_out
            .iter()
            .copied()
            .filter(|x| !in_table.contains(x))
            .collect::<Vec<_>>();
        let kept = worked_out
            .iter()
            .copied()
            .filter(|x| in_table.contains(x))
            .collect::<Vec<_>>();
        let mut sorted = (worked_out.clone(), in_table.clone());
        sorted.0.sort_unstable();
        sorted.1.sort_unstable();
        if worked_out == in_table {
            Outcome::Held
        } else if sorted.0 == sorted.1 {
            Outcome::Reordered
        } else if !missing.is_empty() && kept == in_table {
            Outcome::Without(missing)
        } else {
            Outcome::Differed
        }
    }
}

struct Mirror {
    /// The stand-in player's selection commands, with the frame the replay runs each on, once read
    /// out of the replay.
    commands: Option<Vec<(u32, Command)>>,
    /// The newest frame shown that the mirror has made the selections due by, or `None` before the
    /// first since the game (or a replay seek) started.
    mirrored_through: Option<u32>,
    /// The group changes made as the person's that the replay has yet to run.
    sent: SentGroupChanges,
    unchecked: Vec<MadeChange>,
    tally: Tally,
}

static MIRROR: Mutex<Mirror> = Mutex::new(Mirror {
    commands: None,
    mirrored_through: None,
    sent: SentGroupChanges::new(),
    unchecked: Vec::new(),
    tally: Tally {
        held: 0,
        reordered: 0,
        without_units: 0,
        differed: 0,
        overwritten: 0,
        recalls_of_awaited: 0,
    },
});

/// Reads [`ENV_VAR`]. `has_player` says whether the vision knob names a player to stand in for.
pub(super) fn init_from_env(has_player: bool) {
    let Ok(spec) = std::env::var(ENV_VAR) else {
        return;
    };
    match spec.parse::<u32>() {
        Ok(pipe) if pipe >= 1 && has_player => {
            info!("{ENV_VAR}: mirroring the stand-in's selections with {pipe} turns in flight");
            PIPE.store(pipe, Ordering::Release);
        }
        Ok(pipe) if pipe >= 1 => {
            error!(
                "{ENV_VAR} needs {} to name a player; ignoring it",
                super::VISION_ENV_VAR
            )
        }
        _ => error!("{ENV_VAR}={spec:?} is not a turn count of at least 1; ignoring it"),
    }
}

/// The turns the person has in flight, when the stand-in's selections are mirrored.
pub(crate) fn pipe() -> Option<u32> {
    match PIPE.load(Ordering::Relaxed) {
        0 => None,
        pipe => Some(pipe),
    }
}

/// Forgets how far the mirror got, for a game (or a replay seek) starting over.
pub(super) fn reset() {
    let mut mirror = MIRROR.lock();
    mirror.mirrored_through = None;
    mirror.sent.clear();
    mirror.unchecked.clear();
}

/// Makes the selections the person `player` would have made by the time `frame` is shown. The
/// first call starts the local selection off as the simulation's selection for them.
pub(super) unsafe fn mirror_due(bw: &BwScr, player: u8, frame: u32) {
    unsafe {
        let Some(pipe) = pipe() else {
            return;
        };
        let mut mirror = MIRROR.lock();
        let Mirror {
            commands,
            mirrored_through,
            sent,
            unchecked,
            tally,
        } = &mut *mirror;
        let commands = &*commands.get_or_insert_with(|| read_commands(bw, player));
        let through = match *mirrored_through {
            Some(through) if through <= frame => through,
            _ => {
                let selected = bw.rollback_select_simulated_for_harness();
                debug!("{ENV_VAR}: frame {frame} starts the local selection as {selected}");
                *mirrored_through = Some(frame);
                return;
            }
        };
        *mirrored_through = Some(frame);
        // In a replay a player's groups are at their own index in the game's table.
        let owner = GroupOwner {
            unique_id: usize::from(player),
            player,
        };
        for (run_on, command) in commands {
            if let Command::ChangeGroup(_, group) = command
                && (through + 1..=frame).contains(run_on)
            {
                sent.ran(*group, *run_on);
            }
        }
        let due = commands
            .iter()
            .filter(|(run_on, _)| (through + 1..=frame).contains(&run_on.saturating_sub(pipe)));
        for (run_on, command) in due {
            let units = match command {
                Command::ChangeGroup(change, group) => {
                    let units = bw.note_group_change_sent(sent, &owner, *change, *group);
                    debug!(
                        "{ENV_VAR}: frame {frame} made {command:?}, run on frame {run_on}, as \
                         the person's; it leaves the group holding {units:x?}"
                    );
                    if let Some(units) = units {
                        unchecked.push(MadeChange {
                            change: *change,
                            group: *group,
                            run_on: *run_on,
                            units,
                        });
                    }
                    continue;
                }
                Command::Select(tags) => bw.rollback_units_by_tag(tags),
                Command::Add(tags) => {
                    let mut units = bw.rollback_local_selection_units();
                    for unit in bw.rollback_units_by_tag(tags) {
                        if !units.contains(&unit) {
                            units.push(unit);
                        }
                    }
                    units
                }
                Command::Remove(tags) => {
                    let removed = bw.rollback_units_by_tag(tags);
                    let mut units = bw.rollback_local_selection_units();
                    units.retain(|x| !removed.contains(x));
                    units
                }
                Command::Recall(group) => match sent.awaited(*group, frame).and_then(|x| x.units) {
                    Some(awaited) => {
                        tally.recalls_of_awaited += 1;
                        bw.rollback_group_units(player, &awaited)
                    }
                    None => bw.rollback_hotkey_group_units(player, *group),
                },
            };
            match bw.rollback_select_as_person_for_harness(player, &units) {
                Some(selected) => debug!(
                    "{ENV_VAR}: frame {frame} selected {selected} as the person, for {command:?} \
                     run on frame {run_on}"
                ),
                None => debug!(
                    "{ENV_VAR}: frame {frame} left the local selection as it was for \
                     {command:?} run on frame {run_on}"
                ),
            }
        }
        check_changes(bw, &owner, commands, unchecked, tally, frame);
    }
}

/// Reads the group each change in `unchecked` left, once the replay ran it long enough before
/// `frame` (see [`CHECK_CHANGE_AFTER`]), and tallies how it compares with the units the mirror
/// worked out for the change (see [`Outcome`]). A group that doesn't hold them and that the
/// replay wrote again in the meantime says nothing of the change, which is only counted.
unsafe fn check_changes(
    bw: &BwScr,
    owner: &GroupOwner,
    commands: &[(u32, Command)],
    unchecked: &mut Vec<MadeChange>,
    tally: &mut Tally,
    frame: u32,
) {
    unsafe {
        unchecked.retain(|made| {
            if frame < made.run_on + CHECK_CHANGE_AFTER {
                return true;
            }
            let writes = commands
                .iter()
                .filter(|(run_on, command)| {
                    (made.run_on..=frame).contains(run_on) && command.writes_group(made.group)
                })
                .count();
            let in_table = (*bw.game())
                .selection_hotkeys
                .get(owner.unique_id)
                .and_then(|groups| groups.get(usize::from(made.group)));
            let what = format!(
                "the {:?} to group {} that the replay ran on frame {}",
                made.change, made.group, made.run_on,
            );
            match in_table.map(|in_table| (in_table, Outcome::of(&made.units, in_table))) {
                Some((_, Outcome::Held)) => tally.held += 1,
                Some(_) | None if writes != 1 => tally.overwritten += 1,
                Some((in_table, Outcome::Reordered)) => {
                    tally.reordered += 1;
                    debug!(
                        "{ENV_VAR}: {what} left it holding {in_table:x?}, the units the \
                         person's selection had it at in another order ({:x?})",
                        made.units,
                    );
                }
                Some((in_table, Outcome::Without(missing))) => {
                    tally.without_units += 1;
                    let alive = bw.rollback_units_by_tag(&missing).len();
                    info!(
                        "{ENV_VAR}: {what} left it holding {in_table:x?}, the units the \
                         person's selection had it at less {missing:x?}, of which {alive} are \
                         alive now",
                    );
                }
                Some((in_table, Outcome::Differed)) => {
                    tally.differed += 1;
                    warn!(
                        "{ENV_VAR}: {what} left it holding {in_table:x?}, where the person's \
                         selection had it at {:x?}",
                        made.units,
                    );
                }
                None => tally.overwritten += 1,
            }
            let checked = tally.held
                + tally.reordered
                + tally.without_units
                + tally.differed
                + tally.overwritten;
            if checked.is_multiple_of(TALLY_EVERY) {
                info!(
                    "{ENV_VAR}: of {checked} group changes so far, {} left the group as worked \
                     out, {} with the same units in another order, {} without units the person \
                     still had selected, {} differently, and {} had the group written again \
                     first; {} recalls read a change the replay had yet to run",
                    tally.held,
                    tally.reordered,
                    tally.without_units,
                    tally.differed,
                    tally.overwritten,
                    tally.recalls_of_awaited,
                );
            }
            false
        });
    }
}

/// The selection commands of the storm player that `player` is, from the whole replay.
unsafe fn read_commands(bw: &BwScr, player: u8) -> Vec<(u32, Command)> {
    unsafe {
        let storm = StormPlayerId((*bw.players().add(usize::from(player))).storm_id as u8);
        let replay = bw.replay_data();
        if replay.is_null() || (*replay).data_start.is_null() {
            error!("{ENV_VAR}: the replay's commands aren't loaded");
            return Vec::new();
        }
        let data = std::slice::from_raw_parts((*replay).data_start, (*replay).data_length as usize);
        let commands = crate::game_thread::replay_commands(data, bw.game_command_lengths())
            .into_iter()
            .filter(|&(_, from, _)| from == storm)
            .filter_map(|(frame, _, command)| Some((frame, parse(command)?)))
            .collect::<Vec<_>>();
        info!(
            "{ENV_VAR}: player {player} (storm id {}) has {} selection commands",
            storm.0,
            commands.len(),
        );
        commands
    }
}

/// The selection a command makes, if it is one the mirror makes.
fn parse(command: &[u8]) -> Option<Command> {
    use commands::id;
    let short_tags = |tags: &[u8]| {
        tags.as_chunks::<2>()
            .0
            .iter()
            .map(|x| u32::from(LittleEndian::read_u16(x)))
            .collect::<Vec<_>>()
    };
    let long_tags = |tags: &[u8]| {
        tags.as_chunks::<4>()
            .0
            .iter()
            .map(|x| LittleEndian::read_u32(x))
            .collect::<Vec<_>>()
    };
    match command {
        [id::SELECT, _, tags @ ..] => Some(Command::Select(short_tags(tags))),
        [id::SELECT_ADD, _, tags @ ..] => Some(Command::Add(short_tags(tags))),
        [id::SELECT_REMOVE, _, tags @ ..] => Some(Command::Remove(short_tags(tags))),
        [id::SELECT_EXTENDED, _, tags @ ..] => Some(Command::Select(long_tags(tags))),
        [id::SELECT_ADD_EXTENDED, _, tags @ ..] => Some(Command::Add(long_tags(tags))),
        [id::SELECT_REMOVE_EXTENDED, _, tags @ ..] => Some(Command::Remove(long_tags(tags))),
        // { u8 id, u8 kind, u8 group }, where kind 1 selects the group; 0 and 2 assign and add to
        // it, leaving the selection alone.
        [id::HOTKEY, 1, group] => Some(Command::Recall(*group)),
        _ => GroupChange::from_command(command)
            .map(|(change, group)| Command::ChangeGroup(change, group)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn group_outcomes() {
        let group = |ids: &[u32]| {
            let mut group = [0; 12];
            group[..ids.len()].copy_from_slice(ids);
            group
        };
        let worked_out = group(&[1, 2, 3, 4]);
        assert_eq!(
            Outcome::of(&worked_out, &group(&[1, 2, 3, 4])),
            Outcome::Held
        );
        assert_eq!(
            Outcome::of(&worked_out, &group(&[1, 4, 3, 2])),
            Outcome::Reordered
        );
        assert_eq!(
            Outcome::of(&worked_out, &group(&[1, 3])),
            Outcome::Without(vec![2, 4])
        );
        // Fewer units in another order, another unit, or more units: none of them is the units
        // worked out with some gone.
        assert_eq!(Outcome::of(&worked_out, &group(&[3, 1])), Outcome::Differed);
        assert_eq!(
            Outcome::of(&worked_out, &group(&[1, 2, 3, 9])),
            Outcome::Differed
        );
        assert_eq!(
            Outcome::of(&worked_out, &group(&[1, 2, 3, 4, 5])),
            Outcome::Differed
        );
    }

    #[test]
    fn selection_commands_parse() {
        assert_eq!(
            parse(&[0x09, 2, 0x7e, 0x2c, 0x85, 0x2c]),
            Some(Command::Select(vec![11390, 11397]))
        );
        assert_eq!(
            parse(&[0x0a, 1, 0x85, 0x2c]),
            Some(Command::Add(vec![11397]))
        );
        assert_eq!(
            parse(&[0x65, 1, 0x7e, 0x2c, 0, 0]),
            Some(Command::Remove(vec![11390]))
        );
        assert_eq!(parse(&[0x13, 1, 5]), Some(Command::Recall(5)));
        assert_eq!(
            parse(&[0x13, 0, 5]),
            Some(Command::ChangeGroup(GroupChange::Assign, 5))
        );
        assert_eq!(
            parse(&[0x13, 2, 5]),
            Some(Command::ChangeGroup(GroupChange::Add, 5))
        );
        assert_eq!(parse(&[0x14, 0, 0, 0, 0, 0, 0, 0, 0, 0]), None);
    }
}
