//! The game's own rules for where a building can go, asked for the buildings the sandbox makes: the
//! terrain, what stands in the way, creep, power, the geyser under a gas building and the room a
//! town hall leaves around resources.
//!
//! What the owner has explored is left out of them: the person places buildings for every player and
//! anywhere on the map, which may be revealed to them without anyone having explored it.

use std::mem;

use bw_dat::UnitId;
use overlay_ui::sandbox::BlockedTiles;
use scr_analysis::{Analysis, scarf};

use super::{OCCUPIED_TILE, footprint_tiles, tile_indexes};
use crate::bw::{self, Bw, get_bw};
use crate::bw_scr::{BwScr, Value};

/// How many tile states the game keeps for one building, in rows of [`STATES_ACROSS`].
const LAYER_TILES: usize = 0x30;
const STATES_ACROSS: usize = 6;

/// The layer of the game's tile states the check writes to, the one the computer players' own
/// checks use.
const LAYER: u32 = 0;

/// `update_building_placement_state(builder, player, x_tile, y_tile, unit_id, layer, check_vision,
/// also_invisible, without_vision)`, which returns 0 for a building that can go there. The builder
/// is the one unit not in the building's way, and may be null for none.
type UpdatePlacementState =
    unsafe extern "C" fn(*mut bw::Unit, u32, u32, u32, u32, u32, u32, u32, u32) -> u32;

/// The tile flags of a tile player 0 doesn't see now and hasn't explored. The next players' are the
/// bits above each.
const UNSEEN_BY_FIRST_PLAYER: u32 = 0x0101;

/// The tile flags of ground no building goes on: unbuildable, and only walkable in part.
pub(super) const UNBUILDABLE_TILE: u32 = 0x0080_0000 | 0x2000_0000;
const CREEP_TILE: u32 = 0x0040_0000;

pub(super) struct BuildingRules {
    update_placement_state: UpdatePlacementState,
    /// The tile states of two layers of [`LAYER_TILES`], each 0 where the building can go.
    tile_states: Value<*mut u8>,
}

impl BuildingRules {
    pub(super) fn analyze(
        analysis: &mut Analysis<'_>,
        ctx: &'static scarf::OperandContext<'static>,
    ) -> Option<BuildingRules> {
        let update_placement_state = analysis.update_building_placement_state()?;
        let tile_states = analysis.building_placement_tile_states()?;
        Some(BuildingRules {
            update_placement_state: unsafe {
                mem::transmute::<usize, UpdatePlacementState>(update_placement_state.0 as usize)
            },
            tile_states: Value::new(ctx, tile_states),
        })
    }

    /// The tiles that keep a building of `unit_id` from being made for `owner` at map pixel
    /// `position`: none for a unit that isn't a building.
    ///
    /// The tile states are the game's, for the building the person has their own worker place as
    /// well, so they are put back as they were.
    pub(super) unsafe fn blocked_tiles(
        &self,
        bw: &BwScr,
        unit_id: UnitId,
        owner: u8,
        position: (i32, i32),
    ) -> BlockedTiles {
        unsafe {
            // An addon goes by the building it is attached to, which one made on its own has none
            // of.
            if !unit_id.is_building() || unit_id.is_addon() {
                return BlockedTiles::default();
            }
            let unit_id = built_as(unit_id);
            let footprint = footprint_tiles(unit_id, position);
            let (left, top, width, height) = footprint;
            // A map can give a building any size, and the game writes a state for each of its
            // tiles whether or not they fit.
            let size = (width.max(0) as usize, height.max(0) as usize);
            if size.0 > STATES_ACROSS || size.1 > LAYER_TILES / STATES_ACROSS {
                return BlockedTiles::default();
            }
            let (Ok(x), Ok(y)) = (u32::try_from(left), u32::try_from(top)) else {
                return BlockedTiles::all(size.0, size.1);
            };
            let states = self.tile_states.resolve() as *mut [u8; LAYER_TILES];
            let states = states.add(LAYER as usize);
            let kept = states.read();
            let seen = SeenTiles::new(bw, owner, &tile_indexes(bw, footprint));
            let error = (self.update_placement_state)(
                std::ptr::null_mut(),
                u32::from(owner),
                x,
                y,
                u32::from(unit_id.0),
                LAYER,
                0,
                1,
                0,
            );
            drop(seen);
            let found = states.read();
            states.write(kept);
            from_tile_states(error, &found, size)
        }
    }
}

/// Tiles of the map that count as seen by a player until this is dropped, when they are as they were
/// again. The game lets a person's building go on no tile they haven't explored, whatever its
/// placement check is asked to leave out.
struct SeenTiles<'a> {
    bw: &'a BwScr,
    /// Each tile changed, and its flags from before.
    before: Vec<(usize, u32)>,
}

impl<'a> SeenTiles<'a> {
    unsafe fn new(bw: &'a BwScr, player: u8, tiles: &[usize]) -> SeenTiles<'a> {
        unsafe {
            let mut before = Vec::new();
            let game = bw_dat::Game::from_ptr(bw.game());
            if player < 8
                && let Some(flags) = bw.map_tile_flags_mut(game)
            {
                for &tile in tiles {
                    before.push((tile, flags[tile]));
                    flags[tile] &= !(UNSEEN_BY_FIRST_PLAYER << player);
                }
            }
            SeenTiles { bw, before }
        }
    }
}

impl Drop for SeenTiles<'_> {
    fn drop(&mut self) {
        unsafe {
            let game = bw_dat::Game::from_ptr(self.bw.game());
            if let Some(flags) = self.bw.map_tile_flags_mut(game) {
                for &(tile, before) in &self.before {
                    flags[tile] = before;
                }
            }
        }
    }
}

/// The tile flags of what keeps a building of `unit_id` off a tile: the ground, another building, and
/// creep under one that isn't Zerg.
pub(super) fn closed_by(unit_id: UnitId) -> u32 {
    let is_zerg = unit_id.require_creep() || unit_id.primary_race() == Some(bw_dat::Race::Zerg);
    match is_zerg {
        true => UNBUILDABLE_TILE | OCCUPIED_TILE,
        false => UNBUILDABLE_TILE | OCCUPIED_TILE | CREEP_TILE,
    }
}

/// Whether the ground, the creep and the buildings there let a building of `unit_id`, one that needs
/// no power, go at map pixel `position`. Units that can move out of its way are left out, other than
/// in [`BuildingRules::blocked_tiles`].
pub(super) unsafe fn is_open_to(bw: &BwScr, unit_id: UnitId, position: (i32, i32)) -> bool {
    let footprint = footprint_tiles(unit_id, position);
    let (_, _, width, height) = footprint;
    unsafe {
        let game = bw_dat::Game::from_ptr(bw.game());
        let Some(flags) = bw.map_tile_flags_slice(game) else {
            return false;
        };
        let tiles = tile_indexes(bw, footprint);
        tiles.len() as i32 == width * height
            && (tiles.iter()).all(|&tile| {
                flags[tile] & closed_by(unit_id) == 0
                    && (!unit_id.require_creep() || flags[tile] & CREEP_TILE != 0)
            })
    }
}

/// The building a worker places to get one of `unit_id`: a Spore or Sunken Colony is grown from a
/// Creep Colony.
fn built_as(unit_id: UnitId) -> UnitId {
    match unit_id {
        bw_dat::unit::SPORE_COLONY | bw_dat::unit::SUNKEN_COLONY => bw_dat::unit::CREEP_COLONY,
        _ => unit_id,
    }
}

/// The tiles of a footprint `width` by `height` that `states` has blocked. A building the game
/// refuses (`error` other than 0) without blaming a tile is blocked on all of them.
fn from_tile_states(
    error: u32,
    states: &[u8; LAYER_TILES],
    (width, height): (usize, usize),
) -> BlockedTiles {
    if error == 0 {
        return BlockedTiles::default();
    }
    let mut blocked = BlockedTiles::default();
    for row in 0..height {
        for column in 0..width {
            if states
                .get(row * STATES_ACROSS + column)
                .is_some_and(|&x| x != 0)
            {
                blocked.block(column, row);
            }
        }
    }
    match blocked.any() {
        true => blocked,
        false => BlockedTiles::all(width, height),
    }
}

/// [`BuildingRules::blocked_tiles`] for the overlay, whose controls ask while they are drawn: on
/// the game's main thread, between logic steps.
pub(in crate::bw_scr) fn blocked_tiles(
    unit_id: u16,
    owner: u8,
    position: (i32, i32),
) -> BlockedTiles {
    let bw = get_bw();
    match &bw.sandbox.building_rules {
        Some(rules) => unsafe { rules.blocked_tiles(bw, UnitId(unit_id), owner, position) },
        None => BlockedTiles::default(),
    }
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn the_games_rows_of_six_are_read_at_the_buildings_width() {
        let mut states = [0; LAYER_TILES];
        states[STATES_ACROSS + 2] = 4;
        // Past the footprint, where the game leaves what was there.
        states[5] = 4;
        let blocked = from_tile_states(4, &states, (4, 3));
        let mut expected = BlockedTiles::default();
        expected.block(2, 1);
        assert_eq!(blocked, expected);
    }

    #[test]
    fn a_building_that_can_go_there_has_no_tile_blocked() {
        let blocked = from_tile_states(0, &[4; LAYER_TILES], (4, 3));
        assert!(!blocked.any());
    }

    #[test]
    fn a_refusal_that_blames_no_tile_blocks_them_all() {
        let blocked = from_tile_states(2, &[0; LAYER_TILES], (2, 2));
        assert_eq!(blocked, BlockedTiles::all(2, 2));
    }
}
