//! Showing the local player the whole map of a sandbox game.
//!
//! The reveal is made of what SC:R draws the game through, none of it the simulation's own vision:
//!
//! - The vision globals an observer's "show entire map" sets: `local_visions`, `replay_visions`
//!   and the minimap's tile vision mask get every player's vision, and `replay_show_entire_map` is
//!   set. Every player sees their own units, so every unit and building of every player is drawn,
//!   on the main view and the minimap, from the game's next vision update on. These globals are
//!   SC:R's client state, outside the simulation's saved states; the steps read `local_visions`
//!   only to decide what is drawn (which sprites are hidden, which buildings out of sight leave a
//!   fog copy, how cloaked units are drawn). SC:R also folds the local visions into the sync hash
//!   players compare with each other, which a sandbox game, with no one to compare it with, never
//!   checks.
//! - The fog mask shader is told to draw no fog, so terrain no player sees and terrain never
//!   explored show as seen, on the main view and the minimap alike, from the next frame drawn.
//!
//! What the globals held before the reveal is kept and written back as it is turned off. SC:R can
//! write the globals itself, so while the map is revealed they are written again on both sides of
//! every logic step, and each change the game made to them is taken as the value to write back.
//! A state put back keeps the reveal: the globals aren't part of it.

use std::fmt;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use parking_lot::Mutex;

use crate::bw_scr::BwScr;

/// How often the game writing over the revealed globals is logged at most.
const CHANGE_LOG_INTERVAL: Duration = Duration::from_secs(1);

/// The vision globals the reveal writes.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
struct Visions {
    local: u8,
    replay: u8,
    /// The minimap's tile vision mask, or `None` where the analysis could not find it.
    minimap: Option<u32>,
    entire_map: u8,
}

impl Visions {
    /// The globals that show the whole map, `minimap` saying whether the minimap's tile vision mask
    /// was found.
    fn revealed(minimap: bool) -> Visions {
        Visions {
            local: 0xff,
            replay: 0xff,
            minimap: minimap.then_some(0xff << 8),
            entire_map: 1,
        }
    }

    /// `self` with every global that the game changed from `written` to `found` taken from
    /// `found`.
    fn with_changes(self, written: Visions, found: Visions) -> Visions {
        fn pick<T: PartialEq>(kept: T, written: T, found: T) -> T {
            match found != written {
                true => found,
                false => kept,
            }
        }
        Visions {
            local: pick(self.local, written.local, found.local),
            replay: pick(self.replay, written.replay, found.replay),
            minimap: pick(self.minimap, written.minimap, found.minimap),
            entire_map: pick(self.entire_map, written.entire_map, found.entire_map),
        }
    }
}

impl fmt::Display for Visions {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "local {:#04x}, replay {:#04x}, minimap ",
            self.local, self.replay
        )?;
        match self.minimap {
            Some(mask) => write!(f, "{mask:#010x}")?,
            None => f.write_str("not found")?,
        }
        write!(f, ", entire map {}", self.entire_map)
    }
}

struct Reveal {
    /// The globals as the game had them before the reveal, with the changes it made to them
    /// since: what turning the reveal off writes back. `None` while the map isn't revealed.
    underlying: Option<Visions>,
    /// How many times the game was found to have changed the revealed globals.
    changes: u32,
    last_logged: Option<Instant>,
}

static REVEAL: Mutex<Reveal> = Mutex::new(Reveal {
    underlying: None,
    changes: 0,
    last_logged: None,
});

/// Whether the map is revealed, for the fog mask shader.
static REVEALED: AtomicBool = AtomicBool::new(false);

/// Whether the map is revealed.
pub(super) fn is_revealed() -> bool {
    REVEALED.load(Ordering::Relaxed)
}

/// Hides the map again, for a new game. The globals are the new game's own.
pub(super) fn reset_for_game_init() {
    *REVEAL.lock() = Reveal {
        underlying: None,
        changes: 0,
        last_logged: None,
    };
    REVEALED.store(false, Ordering::Relaxed);
}

unsafe fn read(bw: &BwScr) -> Visions {
    unsafe {
        Visions {
            local: bw.local_visions.resolve(),
            replay: bw.replay_visions.resolve(),
            minimap: bw.minimap_tile_vision_mask.as_ref().map(|x| x.resolve()),
            entire_map: bw.replay_show_entire_map.resolve(),
        }
    }
}

unsafe fn write(bw: &BwScr, visions: Visions) {
    unsafe {
        bw.replay_show_entire_map.write(visions.entire_map);
        bw.replay_visions.write(visions.replay);
        bw.local_visions.write(visions.local);
        if let (Some(mask), Some(value)) = (&bw.minimap_tile_vision_mask, visions.minimap) {
            mask.write(value);
        }
        // Cloaked units are drawn by the local visions as of when their detection last changed.
        bw.redraw_units_needing_detection();
    }
}

/// Reveals the map (`on`) or hides it again.
pub(super) unsafe fn set(bw: &BwScr, on: bool) {
    unsafe {
        let mut reveal = REVEAL.lock();
        let before = read(bw);
        match (on, reveal.underlying) {
            (true, None) => {
                let revealed = Visions::revealed(bw.minimap_tile_vision_mask.is_some());
                reveal.underlying = Some(before);
                write(bw, revealed);
                REVEALED.store(true, Ordering::Relaxed);
                drop(reveal);
                debug!(
                    "Sandbox: reveal map on: visions {before} -> {}; the fog mask draws no fog",
                    read(bw)
                );
            }
            (false, Some(underlying)) => {
                reveal.underlying = None;
                write(bw, underlying);
                REVEALED.store(false, Ordering::Relaxed);
                drop(reveal);
                debug!(
                    "Sandbox: reveal map off: visions {before} -> {}; the fog mask draws the \
                     game's fog again",
                    read(bw)
                );
            }
            (true, Some(_)) => {
                drop(reveal);
                debug!("Sandbox: reveal map on: already on, visions {before}");
            }
            (false, None) => {
                drop(reveal);
                debug!("Sandbox: reveal map off: already off, visions {before}");
            }
        }
    }
}

/// Writes the revealed globals again if the game changed them, taking its changes as the values to
/// write back once the reveal is turned off. Does nothing while the map isn't revealed.
pub(super) unsafe fn keep(bw: &BwScr) {
    unsafe {
        let mut reveal = REVEAL.lock();
        let Some(underlying) = reveal.underlying else {
            return;
        };
        let written = Visions::revealed(bw.minimap_tile_vision_mask.is_some());
        let found = read(bw);
        if found == written {
            return;
        }
        let underlying = underlying.with_changes(written, found);
        reveal.underlying = Some(underlying);
        reveal.changes += 1;
        write(bw, written);
        let now = Instant::now();
        if reveal
            .last_logged
            .is_none_or(|logged| now.duration_since(logged) >= CHANGE_LOG_INTERVAL)
        {
            reveal.last_logged = Some(now);
            debug!(
                "Sandbox: the game changed the revealed visions to {found}, written again ({} \
                 changes so far); hiding the map again writes {underlying}",
                reveal.changes,
            );
        }
    }
}

/// Draws a state just put back the way the revealed globals show it, if the map is revealed.
pub(super) unsafe fn after_restore(bw: &BwScr) {
    unsafe {
        if REVEAL.lock().underlying.is_some() {
            bw.redraw_units_needing_detection();
        }
        keep(bw);
    }
}

#[cfg(test)]
mod test {
    use super::Visions;

    const PLAYER_0: Visions = Visions {
        local: 0x01,
        replay: 0x01,
        minimap: Some(0x100),
        entire_map: 0,
    };

    #[test]
    fn the_revealed_visions_are_every_players() {
        let revealed = Visions::revealed(true);
        assert_eq!(revealed.local, 0xff);
        assert_eq!(revealed.replay, 0xff);
        assert_eq!(revealed.minimap, Some(0xff00));
        assert_eq!(revealed.entire_map, 1);
        assert_eq!(Visions::revealed(false).minimap, None);
    }

    #[test]
    fn a_change_the_game_made_is_what_is_written_back() {
        let written = Visions::revealed(true);
        // The game gave the local player an ally's vision as well.
        let found = Visions {
            local: 0x03,
            minimap: Some(0x300),
            ..written
        };
        assert_eq!(
            PLAYER_0.with_changes(written, found),
            Visions {
                local: 0x03,
                replay: 0x01,
                minimap: Some(0x300),
                entire_map: 0,
            }
        );
        assert_eq!(PLAYER_0.with_changes(written, written), PLAYER_0);
    }

    #[test]
    fn visions_read_as_their_values() {
        assert_eq!(
            PLAYER_0.to_string(),
            "local 0x01, replay 0x01, minimap 0x00000100, entire map 0"
        );
        let unfound = Visions {
            minimap: None,
            ..PLAYER_0
        };
        assert_eq!(
            unfound.to_string(),
            "local 0x01, replay 0x01, minimap not found, entire map 0"
        );
    }
}
