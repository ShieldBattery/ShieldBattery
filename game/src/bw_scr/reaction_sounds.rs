//! The sounds the game answers a player's own input with, for a replay player whose perspective is
//! being watched.
//!
//! A unit speaks when its owner selects it and again when they order it somewhere, and a placed
//! building lands with a thud. The game plays these to the player giving the input alone, from
//! the code that handles their mouse and keyboard, so none of it is in the simulation a replay
//! runs. A replay does have the commands that input became, and each of those sounds comes with
//! one: this module tells which sound a command came with and plays it.
//!
//! What a command can't tell stays silent: the annoyed lines of a unit clicked over and over
//! (repeated clicks on a selected unit send nothing), and the errors of input the game refused
//! before making a command of it.

use std::sync::atomic::{AtomicU32, Ordering};

use bw_dat::{Race, Unit, UnitId};

use super::BwScr;
use crate::bw;
use crate::bw::commands::id;
use crate::bw::players::StormPlayerId;

/// Commands without an id in [`id`]: building something at a place, landing a building, and
/// returning cargo.
const BUILD: u8 = 0x0c;
const RETURN_CARGO: u8 = 0x1e;
const LAND: u8 = 0x2f;

/// The hotkey command's action that selects the group.
const HOTKEY_RECALL: u8 = 1;

/// units.dat fields holding the first and last of a unit's lines on being selected and on being
/// ordered. Not every unit has an entry in the latter.
const WHAT_SOUND_FIRST: u32 = 30;
const WHAT_SOUND_LAST: u32 = 31;
const YES_SOUND_FIRST: u32 = 34;
const YES_SOUND_LAST: u32 = 35;

/// The player that owns the map's resources and critters, which answer anyone selecting them.
const NEUTRAL_PLAYER: u8 = 11;

/// The sound of a Zerg building being placed. The other races' follow it in the order of
/// [`Race`]'s ids.
const PLACEMENT_SOUND: &str = "SND_Z_THUNK";

/// How loud a unit's line is at the least, in percent, however far from the view the unit is.
const SPEECH_MIN_VOLUME: u32 = 100;

/// What the game answered a command's input with.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
enum Reaction {
    /// A line from one of the units the player selected.
    Selected,
    /// An acknowledgment from one of the units the player ordered.
    Ordered,
    /// The sound of a building of this unit id being placed.
    Placed(u16),
}

impl Reaction {
    fn to(command: &[u8]) -> Option<Reaction> {
        let unit_id = |pos: usize| {
            let bytes = command.get(pos..pos + 2)?;
            Some(u16::from_le_bytes([bytes[0], bytes[1]]))
        };
        match *command.first()? {
            id::SELECT | id::SELECT_ADD | id::SELECT_EXTENDED | id::SELECT_ADD_EXTENDED => {
                Some(Reaction::Selected)
            }
            id::HOTKEY if command.get(1) == Some(&HOTKEY_RECALL) => Some(Reaction::Selected),
            id::RIGHT_CLICK
            | id::TARGETED_ORDER
            | id::RIGHT_CLICK_EXTENDED
            | id::TARGETED_ORDER_EXTENDED
            | RETURN_CARGO => Some(Reaction::Ordered),
            // Order, x, y, then the building.
            BUILD => unit_id(6).map(Reaction::Placed),
            // x, y, then the building.
            LAND => unit_id(5).map(Reaction::Placed),
            _ => None,
        }
    }
}

/// Which of a selection speaks for it, given whether each unit is disabled and its rank: one
/// that isn't disabled before one that is, then the highest rank, the earlier of two alike.
fn speaker(units: impl IntoIterator<Item = (bool, u8)>) -> Option<usize> {
    let mut best: Option<(usize, bool, u8)> = None;
    for (index, (disabled, rank)) in units.into_iter().enumerate() {
        let better = match best {
            None => true,
            Some((_, best_disabled, best_rank)) => {
                (best_disabled && !disabled) || (best_disabled == disabled && rank > best_rank)
            }
        };
        if better {
            best = Some((index, disabled, rank));
        }
    }
    best.map(|(index, ..)| index)
}

/// One of the lines `first..=last` picked by `random`, other than `last_spoken` when there is
/// another to pick. `None` for a unit without lines, which has 0 for its first.
fn pick_line(first: u32, last: u32, last_spoken: u32, random: u32) -> Option<u32> {
    if first == 0 {
        return None;
    }
    let count = last.saturating_sub(first) + 1;
    let repeat = (first..first + count).contains(&last_spoken);
    if count == 1 || !repeat {
        return Some(first + random % count);
    }
    let line = first + random % (count - 1);
    Some(if line >= last_spoken { line + 1 } else { line })
}

/// The line the last unit to speak for a watched replay player spoke.
pub(super) struct ReactionSounds {
    last_line: AtomicU32,
}

impl ReactionSounds {
    pub(super) const fn new() -> ReactionSounds {
        ReactionSounds {
            last_line: AtomicU32::new(0),
        }
    }

    /// Picks one of the lines units.dat lists for `unit_id` between the fields `first` and `last`.
    fn line(&self, unit_id: UnitId, first: u32, last: u32) -> Option<u32> {
        let first = unit_id.get_opt(first)?;
        let last = unit_id.get_opt(last)?;
        // Which line is picked is no part of the game's state: the game picks its own with the C
        // runtime's generator, apart from the simulation's.
        let random = getrandom::u32().unwrap_or(0);
        let line = pick_line(first, last, self.last_line.load(Ordering::Relaxed), random)?;
        self.last_line.store(line, Ordering::Relaxed);
        Some(line)
    }
}

impl BwScr {
    /// Plays what the game answered `command`'s input with to the player who gave it, the one of
    /// `storm_player`, once the command has run.
    ///
    /// The lines of units and buildings are left out the way the game leaves them out for the
    /// viewer's own units, by the viewer's sound settings.
    pub(super) unsafe fn first_person_reaction_sound(
        &self,
        command: &[u8],
        storm_player: StormPlayerId,
    ) {
        unsafe {
            let Some(reaction) = Reaction::to(command) else {
                return;
            };
            if let Reaction::Placed(building) = reaction {
                let race = UnitId::optional(building as u32).and_then(|x| x.primary_race());
                if let Some(race) = race {
                    let zerg = self.sound.lookup_sound(PLACEMENT_SOUND);
                    let offset = match race {
                        Race::Zerg => 0,
                        Race::Terran => 1,
                        Race::Protoss => 2,
                    };
                    self.sound.play_at_unit(zerg + offset, None, true, 0);
                }
                return;
            }
            let Some(unique_player) = self.unique_player_for_storm(storm_player) else {
                return;
            };
            let selection = self.simulated_selection(unique_player);
            let units: Vec<Unit> = selection
                .iter()
                .filter_map(|&unit| Unit::from_ptr(unit))
                .collect();
            let Some(unit) = speaker(units.iter().map(|x| (x.is_disabled(), x.rank())))
                .and_then(|index| units.get(index).copied())
            else {
                return;
            };
            if unit.is_disabled() {
                return;
            }
            let owner = self.command_game_player(unique_player);
            let unit_id = unit.id();
            let options = *self.options.lock();
            let line = match reaction {
                // Anyone's selection of a mineral field or a critter is answered; another
                // player's unit says nothing to the one selecting it.
                Reaction::Selected if unit.player() == owner || unit.player() == NEUTRAL_PLAYER => {
                    self.reaction_sounds
                        .line(unit_id, WHAT_SOUND_FIRST, WHAT_SOUND_LAST)
                }
                Reaction::Ordered if unit.player() == owner => {
                    self.reaction_sounds
                        .line(unit_id, YES_SOUND_FIRST, YES_SOUND_LAST)
                }
                _ => None,
            };
            let Some(line) = line else {
                return;
            };
            let enabled = if unit_id.is_building() {
                options.building_sounds_on
            } else {
                options.unit_acknowledgements_on
            };
            self.sound
                .play_at_unit(line, Some(*unit), enabled, SPEECH_MIN_VOLUME);
        }
    }

    /// The units the simulation has `unique_player` selecting, which is what their commands act
    /// on. Empty where the analysis did not find the selections.
    pub(super) unsafe fn simulated_selection(&self, unique_player: u8) -> Vec<*mut bw::Unit> {
        unsafe {
            let Some(selections) = &self.selection.simulated_selections else {
                return Vec::new();
            };
            if unique_player >= 8 {
                return Vec::new();
            }
            let row = selections.resolve().add(unique_player as usize * 12);
            (0..12)
                .map(|i| *row.add(i))
                .take_while(|unit| !unit.is_null())
                .collect()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_command_is_answered_by_what_its_input_was() {
        // Selecting, adding to the selection, and recalling a group.
        assert_eq!(
            Reaction::to(&[0x09, 1, 0x62, 0x1e]),
            Some(Reaction::Selected)
        );
        assert_eq!(
            Reaction::to(&[0x0a, 1, 0x62, 0x1e]),
            Some(Reaction::Selected)
        );
        assert_eq!(
            Reaction::to(&[0x63, 1, 0x62, 0x1e, 0, 0]),
            Some(Reaction::Selected)
        );
        assert_eq!(Reaction::to(&[0x13, 1, 3]), Some(Reaction::Selected));
        // Taking units out of the selection and assigning or adding to a group say nothing.
        assert_eq!(Reaction::to(&[0x0b, 1, 0x62, 0x1e]), None);
        assert_eq!(Reaction::to(&[0x13, 0, 3]), None);
        assert_eq!(Reaction::to(&[0x13, 2, 3]), None);

        let right_click = [0x14, 0x10, 0, 0x20, 0, 0, 0, 0, 0, 0];
        assert_eq!(Reaction::to(&right_click), Some(Reaction::Ordered));
        assert_eq!(Reaction::to(&[0x1e, 0]), Some(Reaction::Ordered));
        // Stopping, and training a unit.
        assert_eq!(Reaction::to(&[0x1a, 0]), None);
        assert_eq!(Reaction::to(&[0x1f, 0x25, 0]), None);

        // A pylon built at a tile, and a barracks landed at one.
        let build = [0x0c, 0x1f, 0x10, 0, 0x20, 0, 0x9c, 0];
        assert_eq!(Reaction::to(&build), Some(Reaction::Placed(0x9c)));
        let land = [0x2f, 0x10, 0, 0x20, 0, 0x6f, 0];
        assert_eq!(Reaction::to(&land), Some(Reaction::Placed(0x6f)));
        // One cut short names no building.
        assert_eq!(Reaction::to(&build[..7]), None);
        assert_eq!(Reaction::to(&[]), None);
    }

    #[test]
    fn the_highest_ranked_unit_that_isnt_disabled_speaks() {
        assert_eq!(speaker([]), None);
        assert_eq!(
            speaker([(false, 1), (false, 5), (false, 5), (false, 2)]),
            Some(1)
        );
        // A disabled unit speaks only where every unit is.
        assert_eq!(speaker([(true, 9), (false, 1), (true, 12)]), Some(1));
        assert_eq!(speaker([(true, 3), (true, 7)]), Some(1));
    }

    #[test]
    fn a_line_is_one_of_the_units_and_not_the_last_spoken_where_it_has_others() {
        assert_eq!(pick_line(0, 0, 0, 7), None);
        // A building has the one.
        for random in 0..4 {
            assert_eq!(pick_line(40, 40, 40, random), Some(40));
        }
        for last_spoken in [0, 39, 40, 41, 43, 44] {
            let picked: Vec<u32> = (0..12)
                .filter_map(|random| pick_line(40, 43, last_spoken, random))
                .collect();
            assert_eq!(picked.len(), 12);
            for line in 40..=43 {
                assert_eq!(
                    picked.contains(&line),
                    line != last_spoken,
                    "{last_spoken} {line}"
                );
            }
        }
        // A last line before the first is taken as the first being the only one.
        assert_eq!(pick_line(40, 12, 0, 5), Some(40));
    }
}
