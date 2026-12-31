//! Where a unit of a game made again on a changed map can stand: whether the ground is still there
//! under it, and the nearest place it can go if not.
//!
//! A building goes where the game's own rules allow it. A unit on the ground goes to the nearest
//! ground clear of units and buildings that its whole body can stand on.

use bw_dat::UnitId;

use crate::bw::{self, Bw};
use crate::bw_scr::BwScr;
use crate::bw_scr::sandbox::footprint_tiles;
use crate::game_thread::pathing::is_at_unwalkable_region;
use crate::sandbox_position::TileRun;

/// The tile flags of ground no building goes on: unbuildable, and only walkable in part.
const UNBUILDABLE_TILE: u32 = 0x0080_0000 | 0x2000_0000;
/// The tile flags of what is on the ground that a building doesn't go on: another building, and
/// creep under one that isn't Zerg.
const OCCUPIED_TILE: u32 = 0x0800_0000;
const CREEP_TILE: u32 = 0x0040_0000;

const TILE: i32 = 32;
/// How far apart the places looked at for a unit on the ground are.
const GROUND_STEP: i32 = 8;
/// How far around a unit places [`GROUND_STEP`] apart are looked at, before looking a tile apart
/// over the whole map.
const CLOSE: i32 = 384;

/// How many clear places the game's rules are asked about before one they don't allow is taken.
const RULES_TRIES: usize = 2000;

/// A rectangle in map pixels, `right` and `bottom` past its last pixels.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub(super) struct Area {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl Area {
    pub(super) fn overlaps(&self, other: &Area) -> bool {
        self.left < other.right
            && self.right > other.left
            && self.top < other.bottom
            && self.bottom > other.top
    }

    /// The tiles under a building of `unit_type` at `(x, y)`.
    pub(super) fn footprint(unit_type: UnitId, position: (i32, i32)) -> Area {
        let (left, top, width, height) = footprint_tiles(unit_type, position);
        Area {
            left: left * TILE,
            top: top * TILE,
            right: (left + width) * TILE,
            bottom: (top + height) * TILE,
        }
    }

    /// What a unit of `unit_type` at `(x, y)` takes up.
    pub(super) fn body(unit_type: UnitId, (x, y): (i32, i32)) -> Area {
        let size = unit_type.dimensions();
        Area {
            left: x - i32::from(size.left),
            top: y - i32::from(size.top),
            right: x + i32::from(size.right) + 1,
            bottom: y + i32::from(size.bottom) + 1,
        }
    }

    /// The tiles any of it is in.
    pub(super) fn tiles(&self) -> Vec<TileRun> {
        let (left, right) = (self.left / TILE, (self.right + TILE - 1) / TILE);
        (self.top / TILE..(self.bottom + TILE - 1) / TILE)
            .filter(|&y| y >= 0 && left >= 0)
            .map(|y| TileRun(y as u16, left as u16, (right - left) as u16))
            .collect()
    }

    /// The space a unit of `unit_type` keeps on the ground at `(x, y)`.
    pub(super) fn of(unit_type: UnitId, position: (i32, i32)) -> Area {
        match unit_type.is_building() {
            true => Area::footprint(unit_type, position),
            false => Area::body(unit_type, position),
        }
    }
}

/// The map's ground.
pub(super) struct Ground<'a> {
    bw: &'a BwScr,
    /// The map's size in tiles.
    width: i32,
    height: i32,
}

impl<'a> Ground<'a> {
    pub(super) unsafe fn new(bw: &'a BwScr) -> Ground<'a> {
        let game = unsafe { bw_dat::Game::from_ptr(bw.game()) };
        Ground {
            bw,
            width: i32::from(game.map_width_tiles()),
            height: i32::from(game.map_height_tiles()),
        }
    }

    /// `(x, y)`, or the closest to it on the map.
    pub(super) fn on_map(&self, (x, y): (i32, i32)) -> (i32, i32) {
        (
            x.clamp(0, self.width * TILE - 1),
            y.clamp(0, self.height * TILE - 1),
        )
    }

    /// Whether a unit on the ground can walk from `from` to `to`.
    pub(super) unsafe fn connects(&self, from: (i32, i32), to: (i32, i32)) -> bool {
        unsafe {
            let pathing = self.bw.pathing();
            if pathing.is_null() {
                return false;
            }
            let pathing = bw_dat::Pathing::from_ptr(pathing);
            let group = |place: (i32, i32)| {
                let point = point(place);
                let is_walkable =
                    self.on_map(place) == place && !is_at_unwalkable_region(*pathing, &point);
                is_walkable
                    .then(|| pathing.region_for_point(&point))
                    .flatten()
                    .map(|region| (**region).group)
            };
            group(from).is_some_and(|from| group(to) == Some(from))
        }
    }

    fn is_on_map(&self, area: &Area) -> bool {
        area.left >= 0
            && area.top >= 0
            && area.right <= self.width * TILE
            && area.bottom <= self.height * TILE
    }

    /// Whether every tile under `area` is on the map and has none of `flags`.
    unsafe fn is_clear_of(&self, area: &Area, flags: u32) -> bool {
        unsafe {
            let game = bw_dat::Game::from_ptr(self.bw.game());
            let Some(tiles) = self.bw.map_tile_flags_slice(game) else {
                return false;
            };
            self.is_on_map(area)
                && (area.top / TILE..(area.bottom + TILE - 1) / TILE).all(|y| {
                    (area.left / TILE..(area.right + TILE - 1) / TILE)
                        .all(|x| tiles[(y * self.width + x) as usize] & flags == 0)
                })
        }
    }

    /// Whether the ground at `position` holds a unit of `unit_type`, whatever stands on it: land it
    /// can be built on for a building, ground to walk on for another unit on the ground, and the
    /// map for one that flies.
    pub(super) unsafe fn holds(
        &self,
        unit_type: UnitId,
        flies: bool,
        position: (i32, i32),
    ) -> bool {
        if flies {
            return self.on_map(position) == position;
        }
        let area = Area::of(unit_type, position);
        if unit_type.is_building() {
            return unsafe { self.is_clear_of(&area, UNBUILDABLE_TILE) };
        }
        self.is_on_map(&area)
            && corners_and_center(&area)
                .into_iter()
                .all(|place| !is_at_unwalkable_region(self.bw.pathing(), &point(place)))
    }

    /// The nearest place to `position` where the game's rules let `owner` have a building of
    /// `unit_type`, clear of every area in `taken`, with room for an addon of its if `addon` is one.
    /// Where they allow none, the nearest that is clear.
    pub(super) unsafe fn nearest_for_building(
        &self,
        unit_type: UnitId,
        owner: u8,
        addon: Option<UnitId>,
        position: (i32, i32),
        taken: &[Area],
    ) -> Option<(i32, i32)> {
        let placement = unit_type.placement();
        let (width, height) = (i32::from(placement.width), i32::from(placement.height));
        let (columns, rows) = (self.width - width / TILE, self.height - height / TILE);
        let needs_creep = unit_type.require_creep();
        let refused = match needs_creep || unit_type.primary_race() == Some(bw_dat::Race::Zerg) {
            true => UNBUILDABLE_TILE | OCCUPIED_TILE,
            false => UNBUILDABLE_TILE | OCCUPIED_TILE | CREEP_TILE,
        };
        let mut places: Vec<(i32, i32)> = (0..=rows)
            .flat_map(|y| (0..=columns).map(move |x| (x, y)))
            .map(|(x, y)| (x * TILE + width / 2, y * TILE + height / 2))
            .collect();
        sort_by_distance(&mut places, position);
        let is_clear = |&place: &(i32, i32)| unsafe {
            let area = Area::footprint(unit_type, place);
            let room = addon.map(|addon| addon_area(unit_type, addon, place));
            [Some(area), room].into_iter().flatten().all(|area| {
                self.is_clear_of(&area, refused) && !taken.iter().any(|x| x.overlaps(&area))
            })
        };
        let rules = self.bw.sandbox.building_rules.as_ref();
        places
            .iter()
            .copied()
            .filter(is_clear)
            .take(RULES_TRIES)
            .find(|&place| {
                rules.is_none_or(|rules| unsafe {
                    !rules.blocked_tiles(self.bw, unit_type, owner, place).any()
                })
            })
            .or_else(|| places.iter().copied().find(is_clear))
    }

    /// The nearest place to `position` with ground for a unit of `unit_type` that is clear of every
    /// area in `taken`.
    pub(super) unsafe fn nearest_for_unit(
        &self,
        unit_type: UnitId,
        position: (i32, i32),
        taken: &[Area],
    ) -> Option<(i32, i32)> {
        let is_free = |&place: &(i32, i32)| {
            let area = Area::body(unit_type, place);
            !taken.iter().any(|x| x.overlaps(&area))
                && unsafe { self.holds(unit_type, false, place) }
        };
        let (x, y) = position;
        let steps = CLOSE / GROUND_STEP;
        let mut close: Vec<(i32, i32)> = (-steps..=steps)
            .flat_map(|dy| (-steps..=steps).map(move |dx| (dx, dy)))
            .map(|(dx, dy)| (x + dx * GROUND_STEP, y + dy * GROUND_STEP))
            .collect();
        sort_by_distance(&mut close, position);
        // Past what the square around it holds in every direction, a place in a corner of it isn't
        // the nearest.
        let near = close
            .iter()
            .copied()
            .take_while(|&place| distance(place, position) <= CLOSE * CLOSE)
            .find(is_free);
        near.or_else(|| {
            let mut tiles: Vec<(i32, i32)> = (0..self.height)
                .flat_map(|y| (0..self.width).map(move |x| (x, y)))
                .map(|(x, y)| (x * TILE + TILE / 2, y * TILE + TILE / 2))
                .collect();
            sort_by_distance(&mut tiles, position);
            tiles.into_iter().find(is_free)
        })
    }
}

/// Where the addon `addon` of a building of `unit_type` at `position` goes: right of the building,
/// a tile below its top.
pub(super) fn addon_area(unit_type: UnitId, addon: UnitId, position: (i32, i32)) -> Area {
    let building = Area::footprint(unit_type, position);
    let placement = addon.placement();
    let (left, top) = (building.left + 4 * TILE, building.top + TILE);
    Area {
        left,
        top,
        right: left + i32::from(placement.width),
        bottom: top + i32::from(placement.height),
    }
}

fn point((x, y): (i32, i32)) -> bw::Point {
    bw::Point {
        x: x as i16,
        y: y as i16,
    }
}

fn corners_and_center(area: &Area) -> [(i32, i32); 5] {
    let (right, bottom) = (area.right - 1, area.bottom - 1);
    [
        ((area.left + right) / 2, (area.top + bottom) / 2),
        (area.left, area.top),
        (right, area.top),
        (area.left, bottom),
        (right, bottom),
    ]
}

/// The square of how far `a` is from `b`.
fn distance(a: (i32, i32), b: (i32, i32)) -> i32 {
    let (dx, dy) = (a.0 - b.0, a.1 - b.1);
    dx * dx + dy * dy
}

/// Sorts `places` by how far they are from `from`, those as far as each other in rows.
fn sort_by_distance(places: &mut [(i32, i32)], from: (i32, i32)) {
    places.sort_by_key(|&place| (distance(place, from), place.1, place.0));
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn areas_side_by_side_do_not_overlap() {
        let area = |left, top| Area {
            left,
            top,
            right: left + 64,
            bottom: top + 32,
        };
        assert!(area(0, 0).overlaps(&area(63, 31)));
        assert!(!area(0, 0).overlaps(&area(64, 0)));
        assert!(!area(0, 0).overlaps(&area(0, 32)));
    }

    #[test]
    fn the_nearest_place_comes_first() {
        let mut places = [(100, 100), (40, 32), (32, 40), (32, 32)];
        sort_by_distance(&mut places, (32, 32));
        assert_eq!(places, [(32, 32), (40, 32), (32, 40), (100, 100)]);
    }

    #[test]
    fn the_corners_of_an_area_are_its_last_pixels() {
        let area = Area {
            left: 10,
            top: 20,
            right: 21,
            bottom: 31,
        };
        assert_eq!(
            corners_and_center(&area),
            [(15, 25), (10, 20), (20, 20), (10, 30), (20, 30)]
        );
    }
}
