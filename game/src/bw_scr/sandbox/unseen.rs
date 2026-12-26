//! Showing what stands where no player sees, on a revealed map.
//!
//! The game draws and selects a unit by its sprite's vision mask, the players who see it. A
//! revealed map is drawn with every player's vision (see [`reveal`]), which leaves out the neutral
//! units and buildings none of them sees: a critter there isn't drawn at all, and of the map's own
//! buildings and resources the game draws the copies that stand for them in the fog.
//!
//! The logic steps read the masks too, to tell what a player can aim at. So a unit no one sees has
//! every player in its mask only from the end of one round of steps to the start of the next, as
//! have the copies in the fog no one, and [`with_the_games_own`] runs the steps, with the states
//! kept and put back among them, on the masks the game gave them.
//!
//! On those masks a step also takes a unit out of the selection as the last player who saw it loses
//! sight of it, though it is still there to be seen on a revealed map. [`with_selection_kept`] puts
//! it back.

use std::mem;

use bw_dat::Sprite;
use parking_lot::Mutex;

use crate::bw;
use crate::bw::Bw;
use crate::bw::unit::Unit;
use crate::bw_scr::{BwScr, SelectedUnit, can_stay_in_group, scr};
use crate::rollback::selection::fit_for_status_panel;

use super::orders::SELECTION_SLOTS;
use super::{control, is_dying_or_erased, reveal};

const EVERY_PLAYER: u8 = 0xff;

/// A sprite whose vision mask is written over, and the mask the game gave it.
struct Changed {
    sprite: *mut scr::Sprite,
    mask: u8,
}

// SAFETY: the sprites are SC:R's, which only the game thread touches, and only the game thread
// reads or writes the list.
unsafe impl Send for Changed {}

static CHANGED: Mutex<Vec<Changed>> = Mutex::new(Vec::new());

/// Forgets the sprites of the previous game.
pub(super) fn reset_for_game_init() {
    CHANGED.lock().clear();
}

/// Runs `steps` with the vision masks the game gave its sprites, and shows what no player sees
/// after it if the map is revealed.
pub(super) unsafe fn with_the_games_own<T>(bw: &BwScr, steps: impl FnOnce() -> T) -> T {
    unsafe {
        for Changed { sprite, mask } in mem::take(&mut *CHANGED.lock()) {
            (*sprite).visibility_mask = mask;
        }
        let result = steps();
        if reveal::is_revealed() {
            show(bw);
        }
        result
    }
}

/// Runs `step`, one logic step on the vision masks the game gave its sprites, and selects again the
/// units it took out of the selection because no player sees them any more, if the map is revealed.
pub(super) unsafe fn with_selection_kept<T>(bw: &BwScr, step: impl FnOnce() -> T) -> T {
    unsafe {
        let before = bw.rollback_local_selection();
        let result = step();
        if !reveal::is_revealed() {
            return result;
        }
        // Units that died, or went to another owner, aren't among the ones to select again.
        let unseen: Vec<*mut bw::Unit> = before
            .iter()
            .flatten()
            .filter(|unit| unit.is_current())
            .map(|unit| unit.unit())
            .filter(|&unit| Unit::from_ptr(unit).is_some_and(|unit| is_unseen(unit)))
            .collect();
        if unseen.is_empty() {
            return result;
        }
        let units = |selection: [Option<SelectedUnit>; SELECTION_SLOTS]| -> Vec<*mut bw::Unit> {
            selection.iter().flatten().map(|x| x.unit()).collect()
        };
        let after = units(bw.rollback_local_selection());
        let kept = kept_selection(&units(before), &after, &unseen);
        let kept = fit_for_status_panel(&kept, |&unit| can_stay_in_group(unit));
        if kept != after {
            bw.engine_select(&kept);
            control::rebuild_console();
        }
        result
    }
}

/// Whether `unit` is on the map where no player sees it.
unsafe fn is_unseen(unit: Unit) -> bool {
    !unit.is_hidden()
        && !is_dying_or_erased(unit)
        && unit.sprite().is_some_and(|sprite| unsafe {
            (*(*sprite).cast::<scr::Sprite>()).visibility_mask == 0
        })
}

/// The selection `after` a step with the units of the one `before` it that are `unseen` put back
/// where they were. What the step selected itself comes last.
fn kept_selection<U: Copy + PartialEq>(before: &[U], after: &[U], unseen: &[U]) -> Vec<U> {
    let kept = before
        .iter()
        .filter(|x| after.contains(x) || unseen.contains(x));
    let added = after.iter().filter(|x| !before.contains(x));
    kept.chain(added).copied().take(SELECTION_SLOTS).collect()
}

unsafe fn show(bw: &BwScr) {
    unsafe {
        let mut changed = CHANGED.lock();
        let mut write = |sprite: *mut scr::Sprite, mask: u8| {
            let own = mem::replace(&mut (*sprite).visibility_mask, mask);
            changed.push(Changed { sprite, mask: own });
        };
        for unit in bw.active_units() {
            if unit.is_hidden() || is_dying_or_erased(unit) {
                continue;
            }
            let parts = [Some(unit), unit.subunit_linked()];
            let sprites = parts.into_iter().flatten().filter_map(|x| x.sprite());
            for sprite in sprites.map(|sprite: Sprite| (*sprite).cast::<scr::Sprite>()) {
                if (*sprite).visibility_mask == 0 {
                    write(sprite, EVERY_PLAYER);
                }
            }
        }
        for fow in bw.fow_sprites() {
            let sprite = (*fow).sprite.cast::<scr::Sprite>();
            if !sprite.is_null() && (*sprite).visibility_mask != 0 {
                write(sprite, 0);
            }
        }
    }
}

#[cfg(test)]
mod test {
    use super::kept_selection;

    #[test]
    fn only_units_nobody_sees_go_back_into_the_selection() {
        // Nothing left the selection.
        assert_eq!(kept_selection(&[1, 2, 3], &[1, 2, 3], &[2]), [1, 2, 3]);
        // 2 went out of sight, 3 is gone.
        assert_eq!(kept_selection(&[1, 2, 3], &[1], &[2]), [1, 2]);
        assert_eq!(kept_selection(&[1, 2, 3], &[], &[1, 2, 3]), [1, 2, 3]);
        // The step selected 4 itself.
        assert_eq!(kept_selection(&[1, 2], &[2, 4], &[1]), [1, 2, 4]);
    }

    #[test]
    fn a_selection_never_holds_more_than_there_is_room_for() {
        let before: Vec<u32> = (0..12).collect();
        assert_eq!(kept_selection(&before, &[1, 20], &before), before);
    }
}
