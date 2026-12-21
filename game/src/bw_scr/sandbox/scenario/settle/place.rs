//! Where a building or an addon goes: the tiles it covers and whether the game would refuse them.

use super::ADDON_RETRY_STEPS;
use crate::bw::Bw;
use crate::bw_scr::BwScr;
use crate::bw_scr::sandbox::orders;
use crate::remembered_buildings::TileArea;
use bw_dat::{Unit, UnitId, unit as unit_id};

/// The tiles a building of `unit_type` standing at `(x, y)` covers.
pub(super) fn building_place(unit_type: UnitId, (x, y): (i16, i16)) -> TileArea {
    let placement = unit_type.placement();
    TileArea {
        left: (i32::from(x) - i32::from(placement.width) / 2) / 32,
        top: (i32::from(y) - i32::from(placement.height) / 2) / 32,
        width: (i32::from(placement.width) + 31) / 32,
        height: (i32::from(placement.height) + 31) / 32,
    }
}

/// Whether `builder` can be told to build a building of `unit_type` at `(x, y)` without the game
/// refusing it: the owner has explored the place, and no unit but the builder is in the way.
pub(super) unsafe fn place_ready(
    bw: &BwScr,
    builder: Unit,
    unit_type: UnitId,
    position: (i16, i16),
    steps: u32,
) -> bool {
    let place = building_place(unit_type, position);
    unsafe {
        let explored = bw.players_exploring_tiles(place) & (1 << builder.player()) != 0;
        // A gas building goes on its geyser, which stands in its place until then.
        let blocker = units_on(bw, place, builder, unit_type.is_gas_building());
        if let Some(blocker) = blocker
            && steps.is_multiple_of(ADDON_RETRY_STEPS)
        {
            debug!(
                "Sandbox scenario: the place of a {unit_type:?} at {position:?} is taken by a \
                 {:?} at {:?}",
                blocker.id(),
                blocker.position(),
            );
        }
        explored && blocker.is_none()
    }
}

/// Tells each idle unit standing in `place`, where a building or an addon is to go, to move off it,
/// past its nearest edge that leads to open ground, except `builder`, and returns the units
/// told. The game refuses a building with a unit in its place, though once built a unit may stand
/// there beside it, clear of its smaller collision box: a worker saved beside its Command Center's
/// addon is in the addon's place before the settle builds it. And the rebuild makes units at rest
/// where they were saved, and the game walks one that overlaps another to the nearest free ground:
/// where a building made later by the settle is to stand, as it isn't there yet. A unit sent
/// toward a building, a cliff or another unit beside the place would stop against it, still in the
/// place. A Larva, which takes no command and wanders by its Hatchery, is moved off at once.
pub(super) unsafe fn clear_place(bw: &BwScr, builder: Unit, place: TileArea) -> Vec<Unit> {
    let (left, top) = (place.left * 32, place.top * 32);
    let (right, bottom) = (left + place.width * 32, top + place.height * 32);
    unsafe {
        let in_place: Vec<Unit> = bw
            .active_units()
            .filter(|&x| x != builder && !x.is_air() && !x.id().is_building())
            .filter(|&x| {
                use bw_dat::order::{GUARD, NOTHING, PLAYER_GUARD};
                matches!(x.order(), GUARD | PLAYER_GUARD | NOTHING) || x.id() == unit_id::LARVA
            })
            .filter(|&x| {
                let rect = x.collision_rect();
                i32::from(rect.left) < right
                    && i32::from(rect.right) > left
                    && i32::from(rect.top) < bottom
                    && i32::from(rect.bottom) > top
            })
            .collect();
        for &unit in &in_place {
            let position = unit.position();
            let (ux, uy) = (i32::from(position.x), i32::from(position.y));
            // Past the nearest edge by the unit's own size and a little, or further where
            // something stands there.
            let mut edges = [
                (left, uy, ux - left, -1, 0),
                (right, uy, right - ux, 1, 0),
                (ux, top, uy - top, 0, -1),
                (ux, bottom, bottom - uy, 0, 1),
            ];
            edges.sort_by_key(|x| x.2);
            let past = |edge: &(i32, i32, i32, i32, i32), margin: i32| {
                (edge.0 + edge.3 * margin, edge.1 + edge.4 * margin)
            };
            let (to_x, to_y) = [24, 48, 80]
                .into_iter()
                .flat_map(|margin| edges.iter().map(move |edge| past(edge, margin)))
                .find(|&to| !blocked_at(bw, unit, to, ROOM))
                .unwrap_or_else(|| past(&edges[0], 24));
            let to = crate::bw::Point {
                x: to_x.clamp(0, i32::from(i16::MAX)) as i16,
                y: to_y.clamp(0, i32::from(i16::MAX)) as i16,
            };
            if unit.id() == unit_id::LARVA {
                bw.move_unit(unit, &to);
            } else if let Err(e) =
                orders::order_unit(bw, unit, orders::UnitOrder::Move { x: to.x, y: to.y })
            {
                debug!(
                    "Sandbox scenario: a {:?} in a building's place not moved: {e:?}",
                    unit.id()
                );
            }
            debug!(
                "Sandbox scenario: a {:?} at {:?} told off a building's place, to {:?}",
                unit.id(),
                (ux, uy),
                (to_x, to_y),
            );
        }
        in_place
    }
}

/// How far around where a unit is sent off a place no other may stand: about a worker's half width.
const ROOM: i32 = 12;

/// Whether `unit` can't stand at `(x, y)`: the point is off the map or on ground no unit walks, or
/// the collision box of a landed building or of another unit on the ground comes within `reach` of
/// it.
unsafe fn blocked_at(bw: &BwScr, unit: Unit, (x, y): (i32, i32), reach: i32) -> bool {
    unsafe {
        let game = bw_dat::Game::from_ptr(bw.game());
        let width = i32::from(game.map_width_tiles()) * 32;
        let height = i32::from(game.map_height_tiles()) * 32;
        if x < 0 || y < 0 || x >= width || y >= height {
            return true;
        }
        let point = crate::bw::Point {
            x: x as i16,
            y: y as i16,
        };
        if crate::game_thread::pathing::is_at_unwalkable_region(bw.pathing(), &point) {
            return true;
        }
        bw.active_units()
            .filter(|&other| other != unit && !other.is_air())
            .filter(|&other| !other.id().is_building() || other.is_landed_building())
            .any(|other| {
                let rect = other.collision_rect();
                x + reach > i32::from(rect.left)
                    && x - reach < i32::from(rect.right)
                    && y + reach > i32::from(rect.top)
                    && y - reach < i32::from(rect.bottom)
            })
    }
}

/// A unit on the ground other than `except` whose collision box reaches into `place`. A geyser
/// isn't one when `on_geyser`, for a building that goes on it.
unsafe fn units_on(bw: &BwScr, place: TileArea, except: Unit, on_geyser: bool) -> Option<Unit> {
    let (left, top) = (place.left * 32, place.top * 32);
    let (right, bottom) = (left + place.width * 32, top + place.height * 32);
    unsafe {
        bw.active_units()
            .filter(|&x| {
                let flying_building = x.id().is_building() && !x.is_landed_building();
                let geyser = x.id() == unit_id::VESPENE_GEYSER;
                x != except && !x.is_air() && !flying_building && !(geyser && on_geyser)
            })
            .find(|&x| {
                let rect = x.collision_rect();
                i32::from(rect.left) < right
                    && i32::from(rect.right) > left
                    && i32::from(rect.top) < bottom
                    && i32::from(rect.bottom) > top
            })
    }
}

/// The tiles where the addon of type `addon` of `building` goes.
pub(super) fn addon_place(building: Unit, addon: UnitId) -> TileArea {
    let (tile_x, tile_y) = top_left_tile(building);
    let placement = addon.placement();
    TileArea {
        left: i32::from(tile_x) + 4,
        top: i32::from(tile_y) + 1,
        width: (i32::from(placement.width) + 31) / 32,
        height: (i32::from(placement.height) + 31) / 32,
    }
}

/// Whether the owner of `building` has explored where its addon of type `addon` goes.
pub(super) unsafe fn addon_place_explored(bw: &BwScr, building: Unit, addon: UnitId) -> bool {
    let explored = unsafe { bw.players_exploring_tiles(addon_place(building, addon)) };
    explored & (1 << building.player()) != 0
}

/// Whether the game's placement refuses the tiles where the addon of type `addon` of `building`
/// goes: a tile its owner sees that is unbuildable, partially walkable or creep, or one another
/// building stands on.
pub(super) unsafe fn addon_place_tiles_refused(bw: &BwScr, building: Unit, addon: UnitId) -> bool {
    /// Partially walkable, unbuildable and creep: the tile flags a Terran building can't be placed
    /// on.
    const TERRAN_REFUSED: u32 = 0x20c0_0000;
    const OCCUPIED: u32 = 0x0800_0000;
    unsafe {
        let game = bw_dat::Game::from_ptr(bw.game());
        let Some(flags) = bw.map_tile_flags_slice(game) else {
            return false;
        };
        let place = addon_place(building, addon);
        let map_width = i32::from(game.map_width_tiles());
        let map_height = i32::from(game.map_height_tiles());
        let not_visible = 1u32 << building.player();
        for y in place.top..place.top + place.height {
            for x in place.left..place.left + place.width {
                if x < 0 || y < 0 || x >= map_width || y >= map_height {
                    return true;
                }
                let tile = flags[(y * map_width + x) as usize];
                if tile & OCCUPIED != 0 || (tile & not_visible == 0 && tile & TERRAN_REFUSED != 0) {
                    return true;
                }
            }
        }
        false
    }
}

/// A unit on the ground other than `building` that is in the way of its addon of type `addon`:
/// one that stands where the addon goes, or on the building itself, as a unit made there with it
/// may. The game refuses the addon for either.
pub(super) unsafe fn addon_place_taken(bw: &BwScr, building: Unit, addon: UnitId) -> Option<Unit> {
    let place = addon_place(building, addon);
    let left = place.left * 32;
    let top = place.top * 32;
    let right = (place.left + place.width) * 32;
    let bottom = (place.top + place.height) * 32;
    let (tile_x, tile_y) = top_left_tile(building);
    let placement = building.id().placement();
    let on_building = |x: Unit| {
        let position = x.position();
        let (x, y) = (i32::from(position.x), i32::from(position.y));
        let (left, top) = (i32::from(tile_x) * 32, i32::from(tile_y) * 32);
        x >= left
            && x < left + i32::from(placement.width)
            && y >= top
            && y < top + i32::from(placement.height)
    };
    unsafe {
        bw.active_units()
            .filter(|&x| {
                let flying_building = x.id().is_building() && !x.is_landed_building();
                x != building && !x.is_air() && !flying_building
            })
            .find(|&x| {
                let rect = x.collision_rect();
                let on_place = i32::from(rect.left) < right
                    && i32::from(rect.right) > left
                    && i32::from(rect.top) < bottom
                    && i32::from(rect.bottom) > top;
                on_place || on_building(x)
            })
    }
}

/// The tile the top-left corner of a landed building stands on.
pub(super) fn top_left_tile(unit: Unit) -> (u16, u16) {
    let placement = unit.id().placement();
    let position = unit.position();
    let corner =
        |center: i16, size: u16| ((i32::from(center) - i32::from(size) / 2).max(0) / 32) as u16;
    (
        corner(position.x, placement.width),
        corner(position.y, placement.height),
    )
}
