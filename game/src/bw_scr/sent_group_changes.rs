//! Control group changes the local player has sent that the simulation hasn't run yet.
//!
//! Assigning the selection to a control group, or adding it to one, only sends a command: the
//! game's group table changes when the simulation runs that command, some turns later. Recalling
//! a group reads the table for the units to select locally, and sends a command that has the
//! simulation read it again when it runs. A recall pressed before an earlier change has run
//! therefore selects the group's old units locally, while the simulation, which runs the change
//! first, selects the new ones. Every command the person then gives from the command card of the
//! units they see goes to units they don't: Stop pressed on what looks like an army reaches the
//! building the group now holds, and takes it off its upgrade for good.
//!
//! So each change is kept here, with the units it leaves the group holding, from when it is sent
//! until the simulation has run it, and a recall inside that time reads those units instead (see
//! [`BwScr::recall_selection_hotkey`]). The recall command itself is unchanged, so the simulation
//! and the replay see exactly what they would have.
//!
//! A rollback doesn't unsettle any of this. A client's own turns are known rather than predicted,
//! and only its own commands write its groups, so a re-simulation runs the same changes on the
//! same frames.

use std::collections::VecDeque;

use parking_lot::Mutex;

use crate::bw::Bw;
use crate::bw::commands;
use crate::bw::unit::Unit;
use crate::game_thread;

use super::BwScr;
use super::selection::can_be_group_selected;

/// How many units a control group holds.
const GROUP_LEN: usize = 12;

/// The unique ids of a control group's units as the game stores them: in order, ended by a zero
/// when there are fewer than [`GROUP_LEN`].
pub(crate) type GroupUnits = [u32; GROUP_LEN];

/// How many frames a sent change is waited on. More than any of the player's turns stays in
/// flight, so a change still not run by then was lost on the way (the game ended, or the command
/// was dropped before the simulation), and holding on to it would have recalls select units the
/// simulation never put in the group.
const MAX_FRAMES_UNRUN: u32 = 96;

/// A change to a control group, as the selection hotkey command's second byte tells them apart
/// (1 is a recall).
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub(crate) enum GroupChange {
    /// The selection replaces the group.
    Assign,
    /// The selection is added to the group.
    Add,
}

impl GroupChange {
    /// The change `command` makes and the group it makes it to, if it is a selection hotkey
    /// command that changes a group.
    pub(crate) fn from_command(command: &[u8]) -> Option<(GroupChange, u8)> {
        match *command {
            [commands::id::HOTKEY, 0, group] => Some((GroupChange::Assign, group)),
            [commands::id::HOTKEY, 2, group] => Some((GroupChange::Add, group)),
            _ => None,
        }
    }
}

/// What a group change reads of one selected unit.
#[derive(Copy, Clone, Debug)]
struct SelectedForGroup {
    unique_id: u32,
    /// Whether the selection UI puts the unit in a selection of several units.
    can_be_group_selected: bool,
}

/// The units `change` leaves a group holding `before` with, given the `selection` it is made
/// from, as the game's own handler for the command works it out.
///
/// An assign stores the selection in its order. An add leaves alone a group whose first unit can
/// only be selected alone (`first_selects_alone`: a group that is one building), and otherwise
/// appends each selected unit the group doesn't hold yet; a unit that can only be selected alone
/// is appended only to an empty group.
fn group_after_change(
    change: GroupChange,
    before: &GroupUnits,
    first_selects_alone: bool,
    selection: &[SelectedForGroup],
) -> GroupUnits {
    let (mut group, mut count) = match change {
        GroupChange::Assign => ([0; GROUP_LEN], 0),
        GroupChange::Add if first_selects_alone => return *before,
        GroupChange::Add => {
            let count = before.iter().take_while(|&&id| id != 0).count();
            (*before, count)
        }
    };
    for unit in selection {
        if count >= GROUP_LEN {
            break;
        }
        if unit.unique_id == 0 {
            continue;
        }
        let stored = match change {
            GroupChange::Assign => true,
            GroupChange::Add => {
                !group[..count].contains(&unit.unique_id)
                    && (count == 0 || unit.can_be_group_selected)
            }
        };
        if stored {
            group[count] = unit.unique_id;
            count += 1;
        }
    }
    group
}

/// A group change a player sent.
#[derive(Copy, Clone, Debug)]
pub(crate) struct SentChange {
    group: u8,
    /// The units the change leaves the group holding, or `None` when that can't be told from the
    /// local selection (see [`BwScr::selection_for_group`]).
    pub(crate) units: Option<GroupUnits>,
    /// The frame the simulation was on when the change was sent.
    sent_frame: u32,
    /// The frame the simulation was on when it first ran the change.
    ran_frame: Option<u32>,
}

impl SentChange {
    /// Whether the simulation state of `frame` has the change in its group table.
    ///
    /// The frame the change ran on doesn't count: that frame's state can be from before its
    /// commands ran. Taking the change as still waited on then costs nothing, since the table
    /// holds the same units.
    fn in_effect(&self, frame: u32) -> bool {
        self.ran_frame.is_some_and(|ran| frame > ran)
    }

    fn lost(&self, frame: u32) -> bool {
        self.ran_frame.is_none() && frame > self.sent_frame.saturating_add(MAX_FRAMES_UNRUN)
    }
}

/// The group changes a player has sent, oldest first, until the simulation has them in its group
/// table.
pub(crate) struct SentGroupChanges {
    changes: VecDeque<SentChange>,
}

impl SentGroupChanges {
    pub(crate) const fn new() -> SentGroupChanges {
        SentGroupChanges {
            changes: VecDeque::new(),
        }
    }

    /// Notes a change sent while the simulation was on `frame`.
    fn sent(&mut self, group: u8, units: Option<GroupUnits>, frame: u32) {
        self.forget_settled(frame);
        self.changes.push_back(SentChange {
            group,
            units,
            sent_frame: frame,
            ran_frame: None,
        });
    }

    /// Notes that the simulation ran a change to `group` for the first time, on `frame`. The
    /// simulation runs a player's commands in the order they were sent, so it is the oldest one
    /// to that group still waiting.
    pub(crate) fn ran(&mut self, group: u8, frame: u32) {
        let waiting = self
            .changes
            .iter_mut()
            .find(|x| x.group == group && x.ran_frame.is_none());
        if let Some(change) = waiting {
            change.ran_frame = Some(frame);
        }
    }

    /// The newest change to `group` that the simulation state of `frame` doesn't have in its
    /// table yet.
    pub(crate) fn awaited(&mut self, group: u8, frame: u32) -> Option<SentChange> {
        self.forget_settled(frame);
        self.changes
            .iter()
            .rev()
            .find(|x| x.group == group)
            .copied()
    }

    /// Drops the changes the simulation state of `frame` has in its table, and the lost ones.
    fn forget_settled(&mut self, frame: u32) {
        self.changes
            .retain(|x| !x.in_effect(frame) && !x.lost(frame));
    }

    pub(crate) fn clear(&mut self) {
        self.changes.clear();
    }
}

static SENT_GROUP_CHANGES: Mutex<SentGroupChanges> = Mutex::new(SentGroupChanges::new());

/// Forgets every sent change, for a new game.
pub(super) fn reset() {
    SENT_GROUP_CHANGES.lock().clear();
}

/// A player whose commands change their control groups.
pub(crate) struct GroupOwner {
    /// The index of the player's groups in the game's table.
    pub(crate) unique_id: usize,
    /// The player the simulation requires a unit to belong to before it stores it in a group.
    pub(crate) player: u8,
}

impl BwScr {
    /// The local player as an owner of control groups, in a live game they play in. An observer
    /// and a replay's viewer have none.
    unsafe fn local_group_owner(&self) -> Option<GroupOwner> {
        unsafe {
            if self.game().is_null() || game_thread::is_replay() {
                return None;
            }
            let unique_id = self.local_unique_player_id.resolve() as usize;
            let player = u8::try_from(self.local_player_id.resolve()).ok()?;
            let groups = &(*self.game()).selection_hotkeys;
            (unique_id < groups.len()).then_some(GroupOwner { unique_id, player })
        }
    }

    /// The local selection as a group change made now would read it, or `None` when the
    /// simulation's selection for the player can't be told from it: selecting a unit that isn't
    /// theirs sends no command, so the simulation keeps whatever they had selected before.
    unsafe fn selection_for_group(&self, owner: &GroupOwner) -> Option<Vec<SelectedForGroup>> {
        unsafe {
            let units = self.unit_array()?;
            self.rollback_local_selection()
                .into_iter()
                .flatten()
                .map(|selected| {
                    let unit = Unit::from_ptr(selected.unit())?;
                    (unit.player() == owner.player).then(|| SelectedForGroup {
                        unique_id: units.to_unique_id(unit),
                        can_be_group_selected: can_be_group_selected(*unit),
                    })
                })
                .collect()
        }
    }

    /// Notes a command the local player's input sent, which the simulation runs some turns
    /// later: a control group change is kept until then, with the units it leaves the group
    /// holding.
    pub(super) unsafe fn note_command_sent(&self, command: &[u8]) {
        unsafe {
            let Some((change, group)) = GroupChange::from_command(command) else {
                return;
            };
            let Some(owner) = self.local_group_owner() else {
                return;
            };
            self.note_group_change_sent(&mut SENT_GROUP_CHANGES.lock(), &owner, change, group);
        }
    }

    /// Notes in `sent` that `owner` sent `change` to their control group `group` with the local
    /// selection as it is now, to be kept until the simulation has run it. Returns the units the
    /// change leaves the group holding, when the local selection tells.
    pub(crate) unsafe fn note_group_change_sent(
        &self,
        sent: &mut SentGroupChanges,
        owner: &GroupOwner,
        change: GroupChange,
        group: u8,
    ) -> Option<GroupUnits> {
        unsafe {
            let game = self.game();
            let &in_table = (*game)
                .selection_hotkeys
                .get(owner.unique_id)?
                .get(group as usize)?;
            let frame = (*game).frame_count;
            // A change on top of one still waited on starts from what that one leaves.
            let before = match sent.awaited(group, frame) {
                Some(awaited) => awaited.units,
                None => Some(in_table),
            };
            let units = before.and_then(|before| {
                let selection = self.selection_for_group(owner)?;
                let first_selects_alone = self
                    .unit_array()?
                    .get_by_unique_id(before[0])
                    .is_some_and(|unit| !can_be_group_selected(*unit));
                Some(group_after_change(
                    change,
                    &before,
                    first_selects_alone,
                    &selection,
                ))
            });
            sent.sent(group, units, frame);
            units
        }
    }

    /// Notes the commands of the local player's that the simulation is about to run for the
    /// first time: once it has, its group table holds what their control group changes made.
    pub(super) unsafe fn note_local_commands_running(&self, commands: &[u8]) {
        unsafe {
            if self.local_group_owner().is_none() {
                return;
            }
            let frame = (*self.game()).frame_count;
            for command in commands::iter_commands(commands, &self.game_command_lengths) {
                if let Some((_, group)) = GroupChange::from_command(command) {
                    SENT_GROUP_CHANGES.lock().ran(group, frame);
                }
            }
        }
    }

    /// Runs the game's recall of the local player's control group `group` (`recall`) so that it
    /// reads what a change the simulation has yet to run leaves the group holding. `recall` is
    /// the game function that selects the group's units locally and sends the recall command, or
    /// the one that moves the view to the group's units first and then calls that.
    ///
    /// Both read the group out of the simulation's table, so for the length of the call the
    /// table holds the awaited units, and afterwards what the simulation put there again. Nothing
    /// of the simulation runs in between. The second function calling the first nests one such
    /// call in another, which leaves the table as the outer call found it.
    pub(super) unsafe fn recall_selection_hotkey(&self, group: u8, recall: impl FnOnce()) {
        unsafe {
            let awaited = self.local_group_owner().and_then(|owner| {
                let frame = (*self.game()).frame_count;
                let change = SENT_GROUP_CHANGES.lock().awaited(group, frame)?;
                Some((owner, change.units?, change.sent_frame))
            });
            #[cfg(debug_assertions)]
            let awaited = {
                let awaited = awaited.filter(|_| !crate::group_recall_probe::recalls_from_table());
                crate::group_recall_probe::on_recall(group, awaited.is_some());
                awaited
            };
            let Some((owner, units, sent_frame)) = awaited else {
                recall();
                return;
            };
            let in_table: *mut GroupUnits =
                &raw mut (*self.game()).selection_hotkeys[owner.unique_id][group as usize];
            let simulated = in_table.read();
            if simulated != units {
                debug!(
                    "Recalling control group {group} as the change sent on frame {sent_frame} \
                     leaves it ({units:x?}); the simulation still has {simulated:x?}",
                );
            }
            in_table.write(units);
            recall();
            in_table.write(simulated);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn group(ids: &[u32]) -> GroupUnits {
        let mut group = [0; GROUP_LEN];
        group[..ids.len()].copy_from_slice(ids);
        group
    }

    fn selected(ids: &[u32]) -> Vec<SelectedForGroup> {
        ids.iter()
            .map(|&unique_id| SelectedForGroup {
                unique_id,
                can_be_group_selected: true,
            })
            .collect()
    }

    fn alone(unique_id: u32) -> SelectedForGroup {
        SelectedForGroup {
            unique_id,
            can_be_group_selected: false,
        }
    }

    #[test]
    fn assign_replaces_the_group_with_the_selection() {
        let before = group(&[1, 2, 3]);
        let after = group_after_change(GroupChange::Assign, &before, false, &selected(&[7, 8]));
        assert_eq!(after, group(&[7, 8]));
    }

    #[test]
    fn assign_of_nothing_empties_the_group() {
        let before = group(&[1, 2, 3]);
        let after = group_after_change(GroupChange::Assign, &before, false, &[]);
        assert_eq!(after, group(&[]));
    }

    #[test]
    fn assign_stores_a_unit_that_selects_alone() {
        let after = group_after_change(GroupChange::Assign, &group(&[1, 2]), false, &[alone(9)]);
        assert_eq!(after, group(&[9]));
    }

    #[test]
    fn add_appends_only_units_the_group_lacks() {
        let before = group(&[1, 2]);
        let after = group_after_change(GroupChange::Add, &before, false, &selected(&[2, 3, 1, 4]));
        assert_eq!(after, group(&[1, 2, 3, 4]));
    }

    #[test]
    fn add_stops_at_a_full_group() {
        let full: Vec<u32> = (1..=11).collect();
        let before = group(&full);
        let after = group_after_change(GroupChange::Add, &before, false, &selected(&[20, 21]));
        let mut expected = full.clone();
        expected.push(20);
        assert_eq!(after, group(&expected));
    }

    #[test]
    fn add_leaves_a_group_of_a_unit_that_selects_alone() {
        let before = group(&[5]);
        let after = group_after_change(GroupChange::Add, &before, true, &selected(&[6, 7]));
        assert_eq!(after, before);
    }

    #[test]
    fn add_takes_a_unit_that_selects_alone_only_into_an_empty_group() {
        let into_empty = group_after_change(GroupChange::Add, &group(&[]), false, &[alone(9)]);
        assert_eq!(into_empty, group(&[9]));
        let into_units = group_after_change(GroupChange::Add, &group(&[1]), false, &[alone(9)]);
        assert_eq!(into_units, group(&[1]));
    }

    #[test]
    fn only_group_changes_are_read_from_commands() {
        assert_eq!(
            GroupChange::from_command(&[commands::id::HOTKEY, 0, 4]),
            Some((GroupChange::Assign, 4)),
        );
        assert_eq!(
            GroupChange::from_command(&[commands::id::HOTKEY, 2, 9]),
            Some((GroupChange::Add, 9)),
        );
        assert_eq!(
            GroupChange::from_command(&[commands::id::HOTKEY, 1, 4]),
            None
        );
        assert_eq!(
            GroupChange::from_command(&[commands::id::SELECT, 0, 4]),
            None
        );
    }

    #[test]
    fn a_sent_change_is_awaited_until_the_frame_after_it_ran() {
        let mut sent = SentGroupChanges::new();
        sent.sent(4, Some(group(&[7])), 100);
        assert_eq!(
            sent.awaited(4, 101).and_then(|x| x.units),
            Some(group(&[7]))
        );
        assert!(sent.awaited(5, 101).is_none());
        sent.ran(4, 104);
        assert!(sent.awaited(4, 104).is_some());
        assert!(sent.awaited(4, 105).is_none());
    }

    #[test]
    fn the_newest_change_to_a_group_is_the_one_awaited() {
        let mut sent = SentGroupChanges::new();
        sent.sent(4, Some(group(&[7])), 100);
        sent.sent(4, Some(group(&[8])), 101);
        assert_eq!(
            sent.awaited(4, 102).and_then(|x| x.units),
            Some(group(&[8]))
        );
        // The older change runs first, and leaves the newer one awaited.
        sent.ran(4, 104);
        assert_eq!(
            sent.awaited(4, 105).and_then(|x| x.units),
            Some(group(&[8]))
        );
        sent.ran(4, 105);
        assert!(sent.awaited(4, 106).is_none());
    }

    #[test]
    fn a_change_of_unknown_units_is_awaited_without_any() {
        let mut sent = SentGroupChanges::new();
        sent.sent(4, Some(group(&[7])), 100);
        sent.sent(4, None, 101);
        let awaited = sent.awaited(4, 102).expect("the newest change");
        assert!(awaited.units.is_none());
    }

    #[test]
    fn a_change_that_never_runs_is_given_up_on() {
        let mut sent = SentGroupChanges::new();
        sent.sent(4, Some(group(&[7])), 100);
        assert!(sent.awaited(4, 100 + MAX_FRAMES_UNRUN).is_some());
        assert!(sent.awaited(4, 101 + MAX_FRAMES_UNRUN).is_none());
    }

    #[test]
    fn running_a_change_nobody_sent_changes_nothing() {
        let mut sent = SentGroupChanges::new();
        sent.ran(4, 100);
        sent.sent(4, Some(group(&[7])), 101);
        assert!(sent.awaited(4, 150).is_some());
    }
}
