//! Drawing the creep of a revealed map where it is.
//!
//! What SC:R draws of a map tile is a copy: the tile's graphic, and a flag for creep. The game
//! brings the copy in line with the tile only where the local player sees it, so creep that changes
//! in the fog stays as last seen. Outside a replay it takes a tile as seen when every player in
//! `local_visions` sees it. With every player's vision in there, as a revealed map has it (see
//! [`reveal`]), that is hardly ever so, and creep shows only once the game brings all the tiles on
//! screen in line, which it does every hundredth step and never while the game is held still.
//!
//! So while the map is revealed, every tile whose creep is drawn differently from what it is gets
//! its copy written here, the way the game writes it. Nothing in the simulation reads the copies.

use scr_analysis::{Analysis, scarf};

use crate::bw::Bw;
use crate::bw_scr::{BwScr, Value};

use super::reveal;

/// The flag of a tile that is drawn with creep.
const DRAWN_CREEP: u32 = 0x4000_0000;
/// The tile group creep is made of, in every tileset that has creep.
const CREEP_GROUP: u16 = 1;
/// The size of a tile group in a tileset's cv5, in `u16`s, and where its sixteen graphics start.
const CV5_GROUP_LEN: usize = 26;
const CV5_GRAPHICS: usize = 10;
/// The part of a drawn tile that is its graphic. The bit left says that it has a creep border.
const GRAPHIC: u16 = 0x7fff;

/// `for_each_surrounding_tile(x_tile, y_tile, callback, callback_param)`. Its arguments are all
/// passed on the stack on i686, and the caller removes them, as with the game's other free
/// functions.
type ForEachSurroundingTile = unsafe extern "C" fn(i32, i32, usize, usize);

/// What the game draws creep from, and the functions it updates its borders with.
pub(super) struct CreepDrawing {
    /// The graphics drawn for the map's tiles, `width * height` of them.
    drawn_tiles: Value<*mut u16>,
    /// The tile groups of the map's tileset.
    cv5: Value<*mut u16>,
    for_each_surrounding_tile: ForEachSurroundingTile,
    /// The callback for the above that updates the creep border drawn on a tile, with no parameter.
    update_border: usize,
}

impl CreepDrawing {
    pub(super) fn analyze(
        analysis: &mut Analysis<'_>,
        ctx: &'static scarf::OperandContext<'static>,
    ) -> Option<CreepDrawing> {
        Some(CreepDrawing {
            drawn_tiles: Value::new(ctx, analysis.vx4_map_tiles()?),
            cv5: Value::new(ctx, analysis.tileset_cv5()?),
            for_each_surrounding_tile: unsafe {
                std::mem::transmute::<usize, ForEachSurroundingTile>(
                    analysis.for_each_surrounding_tile()?.0 as usize,
                )
            },
            update_border: analysis.creep_update_border_for_tile()?.0 as usize,
        })
    }
}

/// A map tile's group in its tileset, and which of the group's sixteen tiles it is. The highest bit
/// isn't part of either.
fn group_and_index(tile: u16) -> (u16, u16) {
    ((tile >> 4) & 0x7ff, tile & 0xf)
}

/// Whether the creep of `tile` is drawn differently from what it is, `flags` being the tile's.
fn is_stale(tile: u16, flags: u32) -> bool {
    (group_and_index(tile).0 == CREEP_GROUP) != (flags & DRAWN_CREEP != 0)
}

/// Draws the creep of every tile as it is, if the map is revealed. Must be called between logic
/// steps.
pub(super) unsafe fn show_all_if_revealed(bw: &BwScr) {
    if !reveal::is_revealed() {
        return;
    }
    let (Some(drawing), Some(tiles)) = (&bw.sandbox.creep_drawing, &bw.tileset_indexed_map_tiles)
    else {
        return;
    };
    unsafe {
        let game = bw_dat::Game::from_ptr(bw.game());
        let (tiles, drawn, cv5) = (
            tiles.resolve(),
            drawing.drawn_tiles.resolve(),
            drawing.cv5.resolve(),
        );
        if tiles.is_null() || drawn.is_null() || cv5.is_null() {
            return;
        }
        let mut changed = Vec::new();
        {
            let Some(flags) = bw.map_tile_flags_mut(game) else {
                return;
            };
            for (i, flags) in flags.iter_mut().enumerate() {
                let tile = *tiles.add(i);
                if !is_stale(tile, *flags) {
                    continue;
                }
                let (group, index) = group_and_index(tile);
                let graphic = *cv5
                    .add(usize::from(group) * CV5_GROUP_LEN + CV5_GRAPHICS + usize::from(index))
                    & GRAPHIC;
                // A tile the map has with that flag on its own is drawn as it is already.
                if *drawn.add(i) & GRAPHIC == graphic {
                    continue;
                }
                *drawn.add(i) = graphic;
                *flags ^= DRAWN_CREEP;
                changed.push(i);
            }
        }
        // A tile's border depends on whether the tiles around it are drawn with creep, so all of
        // them are written by now.
        let width = usize::from(game.map_width_tiles());
        for i in changed {
            (drawing.for_each_surrounding_tile)(
                (i % width) as i32,
                (i / width) as i32,
                drawing.update_border,
                0,
            );
        }
    }
}

#[cfg(test)]
mod test {
    use super::{DRAWN_CREEP, group_and_index, is_stale};

    #[test]
    fn a_tile_is_split_into_its_group_and_index() {
        assert_eq!(group_and_index(0x001b), (1, 11));
        assert_eq!(group_and_index(0x801b), (1, 11));
        assert_eq!(group_and_index(0x4d21), (0x4d2, 1));
    }

    #[test]
    fn creep_drawn_differently_from_what_it_is_is_stale() {
        let (creep, ground) = (0x0012, 0x0743);
        assert!(is_stale(creep, 0));
        assert!(!is_stale(creep, DRAWN_CREEP));
        assert!(is_stale(ground, DRAWN_CREEP));
        assert!(!is_stale(ground, 0x0041_fdfd));
    }
}
