//! Which units get through the gaps a wall leaves: those between two buildings, and between a
//! building and the unwalkable terrain, minerals or gas beside it.
//!
//! The game walks a ground unit as the box of its collision size (its `dimensions` in units.dat),
//! which can't overlap a building's box or an unwalkable 8x8 pixel piece of terrain. So a unit gets
//! through a gap when it is no wider than the gap is across, or no taller than the gap is down: two
//! boxes that stand corner to corner leave room on either axis. Everything here is in whole map
//! pixels, as the game's boxes are.

use std::sync::Arc;

use bw_dat::UnitId;
use overlay_ui::sandbox::mobile_units;
use parking_lot::Mutex;

use crate::bw::Bw;
use crate::bw_scr::BwScr;

/// How far apart, in pixels, two things may stand for the gap between them to be looked at. Past
/// two tiles it is an opening nobody takes for part of a wall.
const REACH: i32 = 64;

/// The size of the pieces of terrain that are walkable or not.
const MINITILE: i32 = 8;

/// A gap, as the line across it from one side to the other and the units that get through it.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Gap {
    pub from: (i32, i32),
    pub to: (i32, i32),
    /// The kinds of unit that get through, the smallest first.
    pub fits: Vec<UnitId>,
    /// Whether every kind of ground unit does.
    pub open: bool,
}

/// The pixels something stands on, the last ones included.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
struct Block {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

impl Block {
    /// The free pixels between the two, across and down: none along an axis they overlap on.
    fn gap(self, other: Block) -> (i32, i32) {
        (
            (self.left.max(other.left) - self.right.min(other.right) - 1).max(0),
            (self.top.max(other.top) - self.bottom.min(other.bottom) - 1).max(0),
        )
    }

    /// Whether the gap between the two is one to look at.
    fn is_near(self, other: Block) -> bool {
        let (across, down) = self.gap(other);
        across.max(down) < REACH
    }

    /// How many pixels it is from an edge of one to one of the other, going across and down: one
    /// more than the gap for each way they don't face each other, so that of two gaps as wide the
    /// one between things that face each other is the shorter.
    fn distance(self, other: Block) -> i32 {
        (self.left.max(other.left) - self.right.min(other.right)).max(0)
            + (self.top.max(other.top) - self.bottom.min(other.bottom)).max(0)
    }

    /// The line across the gap from this one to `other`, through the middle of where they face each
    /// other.
    fn line_to(self, other: Block) -> ((i32, i32), (i32, i32)) {
        let ends = |low: i32, high: i32, other_low: i32, other_high: i32| {
            if other_low > high {
                (high, other_low)
            } else if other_high < low {
                (low, other_high)
            } else {
                let middle = (low.max(other_low) + high.min(other_high)) / 2;
                (middle, middle)
            }
        };
        let (from_x, to_x) = ends(self.left, self.right, other.left, other.right);
        let (from_y, to_y) = ends(self.top, self.bottom, other.top, other.bottom);
        ((from_x, from_y), (to_x, to_y))
    }
}

/// A kind of unit that walks, and the box it walks as.
#[derive(Copy, Clone, Debug)]
struct Walker {
    id: UnitId,
    width: i32,
    height: i32,
}

/// A set of kinds of unit, a bit for each by its place in [`Walkers::kinds`].
type Kinds = u64;

/// The kinds of unit that walk, and which of them a gap lets through.
struct Walkers {
    kinds: Vec<Walker>,
    /// The kinds no wider than each number of pixels short of [`REACH`].
    by_width: Vec<Kinds>,
    /// The kinds no taller.
    by_height: Vec<Kinds>,
}

impl Walkers {
    fn new(kinds: Vec<Walker>) -> Walkers {
        let within = |size: fn(&Walker) -> i32| {
            (0..REACH)
                .map(|room| {
                    kinds
                        .iter()
                        .enumerate()
                        .filter(|(_, x)| size(x) <= room)
                        .fold(0, |set, (index, _)| set | 1 << index)
                })
                .collect()
        };
        Walkers {
            by_width: within(|x| x.width),
            by_height: within(|x| x.height),
            kinds,
        }
    }

    /// The kinds that get between two things near each other.
    fn fitting(&self, one: Block, other: Block) -> Kinds {
        let (across, down) = one.gap(other);
        self.by_width[across as usize] | self.by_height[down as usize]
    }

    /// The gap from `one` to `other`, which `fits` get through.
    fn gap(&self, one: Block, other: Block, fits: Kinds) -> Gap {
        let (from, to) = one.line_to(other);
        Gap {
            from,
            to,
            open: fits.count_ones() as usize == self.kinds.len(),
            fits: self
                .kinds
                .iter()
                .enumerate()
                .filter(|(index, _)| fits & 1 << index != 0)
                .map(|(_, x)| x.id)
                .collect(),
        }
    }

    /// Whether whatever gets between `one` and `other` goes on to pass between `third` and one of
    /// the two, and it is those gaps that say what gets through: the three stand around a pocket,
    /// and the other ways out of it are shorter and let through no more.
    fn leads_past(&self, one: Block, other: Block, third: Block) -> bool {
        let fits = self.fitting(one, other);
        let distance = one.distance(other);
        [one, other].into_iter().all(|x| {
            x.is_near(third) && x.distance(third) < distance && self.fitting(x, third) & !fits == 0
        })
    }
}

/// Which 8x8 pixel pieces of the map can't be walked on.
#[derive(Default)]
struct Terrain {
    width: i32,
    height: i32,
    unwalkable: Vec<bool>,
}

impl Terrain {
    /// Whether the piece at `(x, y)` keeps units off it. Everything past the map's edges does.
    fn blocks(&self, x: i32, y: i32) -> bool {
        x < 0
            || y < 0
            || x >= self.width
            || y >= self.height
            || self
                .unwalkable
                .get((y * self.width + x) as usize)
                .copied()
                .unwrap_or(true)
    }
}

/// The piece of terrain at `(x, y)`.
fn piece(x: i32, y: i32) -> Block {
    Block {
        left: x * MINITILE,
        top: y * MINITILE,
        right: x * MINITILE + MINITILE - 1,
        bottom: y * MINITILE + MINITILE - 1,
    }
}

/// The gaps beside `buildings`: between each two, and between each and the `resources` and the
/// terrain near it, but those a third thing leaves nothing to say of (see [`Walkers::leads_past`]).
fn gaps(
    buildings: &[Block],
    resources: &[Block],
    terrain: &Terrain,
    walkers: &Walkers,
) -> Vec<Gap> {
    let blocks: Vec<Block> = buildings.iter().chain(resources).copied().collect();
    let mut found = Vec::new();
    for (index, &building) in buildings.iter().enumerate() {
        let near: Vec<(usize, Block)> = blocks
            .iter()
            .copied()
            .enumerate()
            .filter(|&(other, block)| other != index && building.is_near(block))
            .collect();
        let runs = ground_beside(building, terrain);
        for &(other, block) in &near {
            let seen_already = other < index;
            let is_pocket = || {
                let blocks = near.iter().filter(|x| x.0 != other).map(|x| x.1);
                blocks
                    .chain(runs.iter().flatten().copied())
                    .any(|third| walkers.leads_past(building, block, third))
            };
            if !seen_already && !is_pocket() {
                let fits = walkers.fitting(building, block);
                found.push(walkers.gap(building, block, fits));
            }
        }
        for run in runs {
            let faced: Vec<Block> = run
                .into_iter()
                .filter(|&piece| {
                    !near
                        .iter()
                        .any(|&(_, third)| walkers.leads_past(building, piece, third))
                })
                .collect();
            if let Some(gap) = tightest(building, &faced, walkers) {
                found.push(gap);
            }
        }
    }
    found
}

/// The unwalkable pieces of terrain near `building`, those that touch one another together: a unit
/// passes a run of them on one side.
fn ground_beside(building: Block, terrain: &Terrain) -> Vec<Vec<Block>> {
    let (left, top) = (
        (building.left - REACH).div_euclid(MINITILE),
        (building.top - REACH).div_euclid(MINITILE),
    );
    let width = (building.right + REACH).div_euclid(MINITILE) - left + 1;
    let height = (building.bottom + REACH).div_euclid(MINITILE) - top + 1;
    // Whether each piece around the building is unwalkable, near and in no run yet.
    let mut loose: Vec<bool> = (0..width * height)
        .map(|at| (left + at % width, top + at / width))
        .map(|(x, y)| terrain.blocks(x, y) && building.is_near(piece(x, y)))
        .collect();
    let mut runs = Vec::new();
    for start in 0..width * height {
        let mut run = Vec::new();
        let mut reached = vec![(start % width, start / width)];
        while let Some((x, y)) = reached.pop() {
            if !(0..width).contains(&x) || !(0..height).contains(&y) {
                continue;
            }
            let Some(loose) = loose.get_mut((y * width + x) as usize).filter(|x| **x) else {
                continue;
            };
            *loose = false;
            run.push(piece(left + x, top + y));
            for (dx, dy) in [(0, 1), (1, 1), (1, 0), (1, -1)] {
                reached.extend([(x + dx, y + dy), (x - dx, y - dy)]);
            }
        }
        if !run.is_empty() {
            runs.push(run);
        }
    }
    runs
}

/// The gap between `building` and a run of terrain, at the piece of it that lets the fewest units
/// by. A unit gets through when it gets by every piece.
fn tightest(building: Block, run: &[Block], walkers: &Walkers) -> Option<Gap> {
    let key = |piece: Block| {
        let (across, down) = building.gap(piece);
        let passing = walkers.fitting(building, piece).count_ones();
        (passing, across.max(down), across.min(down))
    };
    let least = run.iter().map(|&x| key(x)).min()?;
    let tight: Vec<Block> = run.iter().copied().filter(|&x| key(x) == least).collect();
    // Of a side as close all along, the middle of it.
    let count = tight.len() as i32;
    let middle = (
        tight.iter().map(|x| x.left).sum::<i32>() / count,
        tight.iter().map(|x| x.top).sum::<i32>() / count,
    );
    let at = tight
        .into_iter()
        .min_by_key(|x| (x.left - middle.0).abs() + (x.top - middle.1).abs())?;
    let fits = run
        .iter()
        .fold(!0, |fits, &x| fits & walkers.fitting(building, x));
    Some(walkers.gap(building, at, fits))
}

/// The check of a sandbox game's walls while it is on, and what it found the last time what it
/// looks at changed.
#[derive(Default)]
struct Check {
    on: bool,
    terrain: Option<Terrain>,
    walkers: Option<Walkers>,
    buildings: Vec<Block>,
    resources: Vec<Block>,
    found: Arc<Vec<Gap>>,
}

static CHECK: Mutex<Option<Check>> = Mutex::new(None);

/// Turns the check on or off.
pub(super) fn set(on: bool) {
    CHECK.lock().get_or_insert_default().on = on;
    #[cfg(debug_assertions)]
    if !on {
        super::debug::forget_walls();
    }
}

/// Forgets the last game's map, for a new one. The check starts off.
pub(super) fn reset_for_game_init() {
    *CHECK.lock() = None;
}

/// Whether the map's terrain could be placed, which the check needs.
pub(super) fn can_check(bw: &BwScr) -> bool {
    bw.map_tile_flags.is_some() && bw.vx4_map_tiles.is_some() && bw.minitile_data.is_some()
}

/// The gaps beside the buildings as they stand, or `None` while the check is off or the map's
/// terrain can't be read.
pub(super) unsafe fn found(bw: &BwScr) -> Option<Arc<Vec<Gap>>> {
    let mut check = CHECK.lock();
    let check = check.as_mut().filter(|x| x.on)?;
    unsafe {
        if check.terrain.is_none() {
            check.terrain = Some(read_terrain(bw)?);
            check.walkers = Some(Walkers::new(walkers()));
        }
        let (buildings, resources) = standing(bw);
        if buildings != check.buildings || resources != check.resources {
            let (terrain, walkers) = (check.terrain.as_ref()?, check.walkers.as_ref()?);
            check.found = Arc::new(gaps(&buildings, &resources, terrain, walkers));
            check.buildings = buildings;
            check.resources = resources;
        }
        #[cfg(debug_assertions)]
        super::debug::note_walls(bw, &check.found);
    }
    Some(check.found.clone())
}

/// The kinds of unit that walk, the smallest first.
fn walkers() -> Vec<Walker> {
    let mut walkers: Vec<Walker> = mobile_units()
        .map(UnitId)
        .filter(|id| !id.is_air())
        .map(|id| {
            let size = id.dimensions();
            Walker {
                id,
                width: i32::from(size.left) + i32::from(size.right) + 1,
                height: i32::from(size.top) + i32::from(size.bottom) + 1,
            }
        })
        .collect();
    walkers.sort_by_key(|x| (x.width.max(x.height), x.width.min(x.height), x.id.0));
    walkers
}

/// What stands on the map that units walk around: the buildings on the ground, and the map's
/// minerals and gas.
unsafe fn standing(bw: &BwScr) -> (Vec<Block>, Vec<Block>) {
    let mut buildings = Vec::new();
    let mut resources = Vec::new();
    unsafe {
        for unit in bw.active_units() {
            if super::is_dying_or_erased(unit) {
                continue;
            }
            let position = unit.position();
            let size = unit.id().dimensions();
            let (x, y) = (i32::from(position.x), i32::from(position.y));
            let block = Block {
                left: x - i32::from(size.left),
                top: y - i32::from(size.top),
                right: x + i32::from(size.right),
                bottom: y + i32::from(size.bottom),
            };
            if super::is_map_resource(unit) {
                resources.push(block);
            } else if unit.id().is_building() && unit.is_landed_building() {
                buildings.push(block);
            }
        }
    }
    (buildings, resources)
}

/// The tile flag of a tile only some of whose pieces can be walked on.
const PARTLY_WALKABLE_TILE: u32 = 0x2000_0000;
/// The tile flag of a tile that can be walked on.
const WALKABLE_TILE: u32 = 0x0001_0000;

/// Which pieces of the map can't be walked on: all or none of a tile's by its flags, or by the
/// tileset's own flags of the graphic the tile shows where only some can.
unsafe fn read_terrain(bw: &BwScr) -> Option<Terrain> {
    unsafe {
        let game = bw.game();
        if game.is_null() {
            return None;
        }
        let game = bw_dat::Game::from_ptr(game);
        let width = usize::from(game.map_width_tiles());
        let height = usize::from(game.map_height_tiles());
        let flags = bw.map_tile_flags_slice(game)?;
        let graphics = bw.vx4_map_tiles.as_ref()?.resolve();
        let pieces = bw.minitile_data.as_ref()?.resolve();
        if graphics.is_null() || pieces.is_null() {
            return None;
        }
        let unwalkable = (0..width * height * 16)
            .map(|at| {
                let (x, y) = (at % (width * 4), at / (width * 4));
                let tile = y / 4 * width + x / 4;
                let walkable = match flags[tile] {
                    flags if flags & PARTLY_WALKABLE_TILE != 0 => {
                        let graphic = usize::from(*graphics.add(tile));
                        *pieces.add(graphic * 16 + y % 4 * 4 + x % 4) & 1 != 0
                    }
                    flags => flags & WALKABLE_TILE != 0,
                };
                !walkable
            })
            .collect();
        Some(Terrain {
            width: width as i32 * 4,
            height: height as i32 * 4,
            unwalkable,
        })
    }
}

#[cfg(test)]
mod test {
    use super::*;

    const ZERGLING: UnitId = bw_dat::unit::ZERGLING;
    const ZEALOT: UnitId = bw_dat::unit::ZEALOT;
    const DRAGOON: UnitId = bw_dat::unit::DRAGOON;

    fn units() -> Walkers {
        Walkers::new(
            [(ZERGLING, 16, 16), (ZEALOT, 23, 19), (DRAGOON, 32, 32)]
                .map(|(id, width, height)| Walker { id, width, height })
                .into(),
        )
    }

    fn block(left: i32, top: i32, width: i32, height: i32) -> Block {
        Block {
            left,
            top,
            right: left + width - 1,
            bottom: top + height - 1,
        }
    }

    /// A map of `rows`, a character a piece, `#` being unwalkable.
    fn map(rows: &[&str]) -> Terrain {
        Terrain {
            width: rows.first().map_or(0, |x| x.len()) as i32,
            height: rows.len() as i32,
            unwalkable: rows
                .iter()
                .flat_map(|x| x.bytes())
                .map(|x| x == b'#')
                .collect(),
        }
    }

    /// A map with nothing in it for anything in these tests to stand near.
    fn open_ground() -> Terrain {
        Terrain {
            width: 400,
            height: 400,
            unwalkable: vec![false; 400 * 400],
        }
    }

    fn between(a: Block, b: Block) -> Vec<Gap> {
        gaps(&[a, b], &[], &open_ground(), &units())
    }

    #[test]
    fn a_unit_fits_a_gap_as_wide_as_it_is_and_none_a_pixel_narrower() {
        let left = block(1000, 1000, 100, 60);
        for (across, fits) in [
            (0, vec![]),
            (15, vec![]),
            (16, vec![ZERGLING]),
            (22, vec![ZERGLING]),
            (23, vec![ZERGLING, ZEALOT]),
            (31, vec![ZERGLING, ZEALOT]),
            (32, vec![ZERGLING, ZEALOT, DRAGOON]),
        ] {
            let found = between(left, block(1100 + across, 1000, 100, 60));
            assert_eq!(found.len(), 1);
            assert_eq!(found[0].fits, fits, "{across} pixels across");
            assert_eq!(found[0].open, fits.len() == 3);
        }
    }

    #[test]
    fn a_gap_down_is_measured_by_the_units_height() {
        let top = block(1000, 1000, 100, 60);
        let found = between(top, block(1020, 1060 + 19, 100, 60));
        assert_eq!(found[0].fits, [ZERGLING, ZEALOT]);
        assert_eq!((found[0].from, found[0].to), ((1059, 1059), (1059, 1079)));
        assert_eq!(
            between(top, block(1020, 1060 + 18, 100, 60))[0].fits,
            [ZERGLING]
        );
    }

    #[test]
    fn corner_to_corner_either_axis_lets_a_unit_by() {
        let a = block(1000, 1000, 50, 50);
        let found = between(a, block(1050 + 10, 1050 + 20, 50, 50));
        assert_eq!(found[0].fits, [ZERGLING, ZEALOT]);
        assert_eq!((found[0].from, found[0].to), ((1049, 1049), (1060, 1070)));
        assert_eq!(between(a, block(1050 + 10, 1050 + 12, 50, 50))[0].fits, []);
    }

    #[test]
    fn buildings_far_apart_have_no_gap_and_one_between_two_fills_theirs() {
        let a = block(1000, 1000, 50, 50);
        assert_eq!(between(a, block(1050 + REACH, 1000, 50, 50)), []);
        let c = block(1050 + 60, 1000, 50, 50);
        assert_eq!(between(a, c).len(), 1);
        let found = gaps(
            &[a, c, block(1070, 1010, 20, 20)],
            &[],
            &open_ground(),
            &units(),
        );
        assert_eq!(found.len(), 2);
        assert!(found.iter().all(|x| x.fits == [ZERGLING]), "{found:?}");
    }

    #[test]
    fn a_filled_corner_has_no_gap_across_it() {
        // Two walls of buildings 15 pixels apart that meet in a corner, and the same with nothing
        // in the corner.
        let grid = |x: i32, y: i32| block(1000 + x * 100, 1000 + y * 100, 85, 85);
        let (top, side) = (grid(1, 0), grid(0, 1));
        let filled = gaps(&[grid(0, 0), top, side], &[], &open_ground(), &units());
        assert_eq!(filled.len(), 2, "{filled:?}");
        assert!(filled.iter().all(|x| x.fits.is_empty()));
        let empty = between(top, side);
        assert_eq!(empty.len(), 1);
        assert_eq!((empty[0].from, empty[0].to), ((1100, 1084), (1084, 1100)));
    }

    #[test]
    fn a_filled_corner_has_no_gap_across_it_where_a_wall_has_none_at_all() {
        let grid = |x: i32, y: i32| block(1000 + x * 96, 1000 + y * 64, 96, 55);
        let found = gaps(
            &[grid(0, 0), grid(1, 0), grid(0, 1)],
            &[],
            &open_ground(),
            &units(),
        );
        assert_eq!(found.len(), 2, "{found:?}");
        assert_eq!((found[0].from, found[0].to), ((1095, 1027), (1096, 1027)));
        assert_eq!((found[1].from, found[1].to), ((1047, 1054), (1047, 1064)));
    }

    #[test]
    fn a_gap_tighter_than_the_ways_out_behind_it_keeps_its_place() {
        // Zerglings get past the third building on either side, but not between the first two.
        let (a, b) = (block(1000, 1000, 100, 60), block(1112, 1000, 100, 60));
        let third = block(1000, 1060 + 20, 212, 40);
        let found = gaps(&[a, b, third], &[], &open_ground(), &units());
        assert_eq!(found.len(), 3);
        assert_eq!(found[0].fits, []);
        assert_eq!(found[1].fits, [ZERGLING, ZEALOT]);
    }

    #[test]
    fn resources_have_gaps_with_buildings_but_not_with_each_other() {
        let resources = [block(1000, 1000, 64, 32), block(1000, 1040, 64, 32)];
        let found = gaps(
            &[block(1064 + 10, 1000, 50, 80)],
            &resources,
            &open_ground(),
            &units(),
        );
        assert_eq!(found.len(), 2);
        assert!(found.iter().all(|x| x.fits.is_empty()));
    }

    /// Two pieces of terrain on either side of a building, 20 pixels off its left side and against
    /// its right one.
    #[test]
    fn each_side_of_the_terrain_around_a_building_has_its_own_gap() {
        let row = format!("{}{}{}", "#".repeat(12), ".".repeat(16), "#".repeat(12));
        let terrain = map(&vec![row.as_str(); 60]);
        let mut found = gaps(&[block(96 + 20, 200, 108, 50)], &[], &terrain, &units());
        found.sort_by_key(|x| x.from);
        assert_eq!(found.len(), 2);
        assert_eq!(found[0].fits, [ZERGLING]);
        assert_eq!((found[0].from.0, found[0].to.0), (116, 95));
        assert!((200..250).contains(&found[0].from.1), "{:?}", found[0]);
        assert_eq!(found[1].fits, []);
        assert_eq!((found[1].from.0, found[1].to.0), (223, 224));
    }

    #[test]
    fn a_run_of_terrain_is_as_wide_as_where_it_comes_closest() {
        // A cliff that steps in by 16 pixels halfway down.
        let far = format!("{}{}", "#".repeat(10), ".".repeat(40));
        let near = format!("{}{}", "#".repeat(12), ".".repeat(38));
        let mut rows = vec![far.as_str(); 30];
        rows.extend(vec![near.as_str(); 30]);
        let found = gaps(&[block(96 + 18, 200, 80, 80)], &[], &map(&rows), &units());
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].fits, [ZERGLING]);
        assert!(found[0].from.1 >= 240, "{:?}", found[0]);
    }

    #[test]
    fn terrain_between_two_buildings_fills_their_gap_and_the_maps_edge_is_terrain() {
        let mut rows = vec!["........................................"; 30];
        rows[12] = "............#...........................";
        rows[13] = rows[12];
        let terrain = map(&rows);
        let (a, b) = (block(70, 90, 20, 30), block(110, 90, 20, 30));
        let found = gaps(&[a, b], &[], &terrain, &units());
        assert_eq!(found.len(), 2, "one each with the piece between them");
        assert!(found.iter().all(|x| x.fits.is_empty()));

        let found = gaps(&[block(10, 90, 20, 30)], &[], &terrain, &units());
        assert_eq!((found[0].from.0, found[0].to.0), (10, -1));
        assert_eq!(found[0].fits, []);
    }
}
