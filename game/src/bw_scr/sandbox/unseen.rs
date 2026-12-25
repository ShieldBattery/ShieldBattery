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

use std::mem;

use bw_dat::Sprite;
use parking_lot::Mutex;

use crate::bw::Bw;
use crate::bw_scr::{BwScr, scr};

use super::{is_dying_or_erased, reveal};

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
