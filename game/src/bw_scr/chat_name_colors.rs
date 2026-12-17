//! Draws a player named in a line of text in the exact color that player is on the viewer's map.
//!
//! BW's text colors come from a fixed table: each inline color code selects a row of `tfontgam`,
//! and the row names a `main_palette` entry. A player's color is no entry of that palette once
//! custom team colors replace it, so no code can select it. Text that names a player as their
//! nearest player color code, then their name, then `\x01` (see
//! [`BwScr::player_name_in_their_color`](super::BwScr)) is recognized while the game draws it, and
//! for the span of that one draw the palette entry the code reads holds the player's color.
//!
//! The game reads the code's color into its text state as it reaches the code, so the swap only
//! has to last as long as the call that draws the text. Without the swap (another program reading
//! a replay's chat, say), the name keeps the code's own color, the nearest BW has.

use overlay_ui::kit::text::{BW_PLAYER_COLOR_CODES, player_named_after_code};

/// Bytes per `tfontgam` row: the row's palette indices, of which SC:R's text reads the second.
const TFONTGAM_ROW_SIZE: usize = 8;

/// The `tfontgam` row a player color code selects. BW's text keeps the player colors in rows 8
/// onwards, one per code in the order of [`BW_PLAYER_COLOR_CODES`].
fn tfontgam_row(code: u8) -> Option<usize> {
    BW_PLAYER_COLOR_CODES
        .iter()
        .position(|&c| c == code)
        .map(|i| 8 + i)
}

/// Where `text` names one of `names` the way [`BwScr::player_name_in_their_color`](super::BwScr)
/// writes it: a player color code, the name, then `\x01` (see [`player_named_after_code`]).
/// Returns the code and the index of the name in `names`.
pub fn find_named_player(text: &[u8], names: &[Vec<u8>]) -> Option<(u8, usize)> {
    text.iter().enumerate().find_map(|(pos, &code)| {
        tfontgam_row(code)?;
        let player =
            player_named_after_code(&text[pos + 1..], names.iter().map(|name| name.as_slice()))?;
        Some((code, player))
    })
}

/// A `main_palette` entry given a player's color for one draw. Puts the entry's own color back
/// when dropped.
pub struct PaletteEntrySwap {
    entry: *mut u8,
    saved: [u8; 3],
}

impl PaletteEntrySwap {
    /// Gives the palette entry that player color `code` reads through `tfontgam` the color `rgb`.
    /// `None` if `code` is no player color code.
    ///
    /// # Safety
    ///
    /// `tfontgam` and `main_palette` must point at the game's loaded tables, and the swap must be
    /// dropped on the thread that made it before anything else draws.
    pub unsafe fn new(
        tfontgam: *const u8,
        main_palette: *mut u8,
        code: u8,
        rgb: [u8; 3],
    ) -> Option<PaletteEntrySwap> {
        unsafe {
            let row = tfontgam_row(code)?;
            let index = usize::from(*tfontgam.add(row * TFONTGAM_ROW_SIZE + 1));
            let entry = main_palette.add(index * 4);
            let saved = [*entry, *entry.add(1), *entry.add(2)];
            for (i, value) in rgb.into_iter().enumerate() {
                *entry.add(i) = value;
            }
            Some(PaletteEntrySwap { entry, saved })
        }
    }
}

impl Drop for PaletteEntrySwap {
    fn drop(&mut self) {
        unsafe {
            for (i, value) in self.saved.into_iter().enumerate() {
                *self.entry.add(i) = value;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(list: &[&str]) -> Vec<Vec<u8>> {
        list.iter().map(|name| name.as_bytes().to_vec()).collect()
    }

    #[test]
    fn a_named_player_is_found_by_code_name_and_end() {
        let names = names(&["claude-1", "claude-2"]);
        let text = b"claude-1:\x07 Attack - \x0Eclaude-2\x01's Zerg Hatchery (60%)";
        assert_eq!(find_named_player(text, &names), Some((0x0E, 1)));
    }

    #[test]
    fn a_name_that_prefixes_another_needs_its_own_end() {
        let names = names(&["claude-1", "claude-10"]);
        let text = b"x \x08claude-10\x01's Drone";
        assert_eq!(find_named_player(text, &names), Some((0x08, 1)));
    }

    #[test]
    fn text_that_names_no_player_this_way_is_left_alone() {
        let names = names(&["claude-1"]);
        // A code other than a player color, a name with no end, and an unknown name.
        assert_eq!(find_named_player(b"\x07claude-1\x01", &names), None);
        assert_eq!(find_named_player(b"\x08claude-1 says hi", &names), None);
        assert_eq!(find_named_player(b"\x08someone\x01", &names), None);
        assert_eq!(find_named_player(b"\x08", &names), None);
    }

    #[test]
    fn the_swap_lasts_until_it_is_dropped() {
        let mut tfontgam = [0u8; 18 * TFONTGAM_ROW_SIZE];
        // Code 0x0E is the second player color code, so it reads row 9.
        tfontgam[9 * TFONTGAM_ROW_SIZE + 1] = 3;
        let mut palette = [0u8; 16];
        palette[12..16].copy_from_slice(&[1, 2, 3, 4]);
        let swap = unsafe {
            PaletteEntrySwap::new(tfontgam.as_ptr(), palette.as_mut_ptr(), 0x0E, [9, 8, 7])
        };
        assert!(swap.is_some());
        assert_eq!(palette[12..16], [9, 8, 7, 4]);
        drop(swap);
        assert_eq!(palette[12..16], [1, 2, 3, 4]);
    }
}
