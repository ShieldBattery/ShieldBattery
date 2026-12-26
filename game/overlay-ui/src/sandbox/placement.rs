//! Where a group of units placed at once goes, which the game makes them at and the placement's
//! ghost draws before the click, and the tiles that keep a building from going there.

/// The tiles of a building's footprint that keep it from being placed, of the first
/// [`BlockedTiles::SIDE`] either way.
#[derive(Copy, Clone, Debug, Default, PartialEq, Eq)]
pub struct BlockedTiles([u8; BlockedTiles::SIDE]);

impl BlockedTiles {
    pub const SIDE: usize = 8;

    /// Every tile of a footprint `width` tiles by `height`.
    pub fn all(width: usize, height: usize) -> BlockedTiles {
        let mut blocked = BlockedTiles::default();
        for row in 0..height {
            for column in 0..width {
                blocked.block(column, row);
            }
        }
        blocked
    }

    pub fn block(&mut self, column: usize, row: usize) {
        if column < BlockedTiles::SIDE
            && let Some(tiles) = self.0.get_mut(row)
        {
            *tiles |= 1 << column;
        }
    }

    pub fn is_blocked(&self, column: usize, row: usize) -> bool {
        column < BlockedTiles::SIDE && self.0.get(row).is_some_and(|x| x & (1 << column) != 0)
    }

    /// Whether any tile is, which is when the building can't go there.
    pub fn any(&self) -> bool {
        self.0.iter().any(|&x| x != 0)
    }
}

/// The game's rules for where a building can go: the tiles that keep building `unit_id` from being
/// placed for player `owner` with its middle at a map pixel. Only to be asked while the controls
/// are drawn.
pub type BuildingRules = fn(unit_id: u16, owner: u8, at: (i32, i32)) -> BlockedTiles;

/// Map pixels across and down a map tile.
pub(super) const TILE: i32 = 32;

/// How a unit is placed: its placement box in map pixels, and whether it is a building.
#[derive(Copy, Clone, Debug)]
pub(super) struct Footprint {
    pub(super) size: (u16, u16),
    pub(super) is_building: bool,
}

/// Where `count` units with a placement box of `footprint` go around the map pixel `center`: on a
/// grid as near to square as it can be, its cells one footprint apart plus a gap so that no unit is
/// made on top of another, each kept on the map. A building is put on the tile grid the way the
/// game places one, its box's top-left corner on a tile corner.
pub fn spawn_positions(
    center: (i32, i32),
    count: u32,
    footprint: (u16, u16),
    is_building: bool,
    map_size: (u32, u32),
) -> Vec<(i32, i32)> {
    let unit = Footprint {
        size: footprint,
        is_building,
    };
    group_positions(center, &vec![unit; count as usize], map_size)
}

/// [`spawn_positions`] for units of several kinds, whose grid has cells as big as the biggest of
/// them needs.
pub(super) fn group_positions(
    center: (i32, i32),
    units: &[Footprint],
    map_size: (u32, u32),
) -> Vec<(i32, i32)> {
    const GAP: i32 = 8;
    let count = units.len() as i32;
    let on_tiles = units.iter().any(|unit| unit.is_building);
    let step = |sizes: &mut dyn Iterator<Item = u16>| {
        let most = i32::from(sizes.max().unwrap_or(1)).max(1);
        match on_tiles {
            true => round_up(most, TILE),
            false => most + GAP,
        }
    };
    let step_x = step(&mut units.iter().map(|unit| unit.size.0));
    let step_y = step(&mut units.iter().map(|unit| unit.size.1));
    let columns = (1..=count).find(|c| c * c >= count).unwrap_or(1);
    let rows = (count + columns - 1) / columns;
    let map_width = i32::try_from(map_size.0).unwrap_or(i32::MAX);
    let map_height = i32::try_from(map_size.1).unwrap_or(i32::MAX);
    units
        .iter()
        .zip(0..count)
        .map(|(unit, i)| {
            let width = i32::from(unit.size.0).max(1);
            let height = i32::from(unit.size.1).max(1);
            let x = center.0 - (columns - 1) * step_x / 2 + (i % columns) * step_x;
            let y = center.1 - (rows - 1) * step_y / 2 + (i / columns) * step_y;
            let (x, y) = if unit.is_building {
                (
                    snap_to_tiles(x - width / 2, TILE) + width / 2,
                    snap_to_tiles(y - height / 2, TILE) + height / 2,
                )
            } else {
                (x, y)
            };
            (
                x.clamp(width / 2, (map_width - (width + 1) / 2).max(width / 2)),
                y.clamp(height / 2, (map_height - (height + 1) / 2).max(height / 2)),
            )
        })
        .collect()
}

fn round_up(value: i32, multiple: i32) -> i32 {
    (value + multiple - 1) / multiple * multiple
}

fn snap_to_tiles(value: i32, tile: i32) -> i32 {
    (value + tile / 2).div_euclid(tile) * tile
}

#[cfg(test)]
mod test {
    use super::{BlockedTiles, Footprint, group_positions, spawn_positions};

    const MAP: (u32, u32) = (4096, 4096);

    #[test]
    fn one_unit_is_made_at_the_center() {
        assert_eq!(
            spawn_positions((1000, 900), 1, (17, 20), false, MAP),
            vec![(1000, 900)]
        );
    }

    #[test]
    fn several_units_are_made_apart_from_each_other() {
        let positions = spawn_positions((1000, 900), 12, (17, 20), false, MAP);
        assert_eq!(positions.len(), 12);
        for (i, a) in positions.iter().enumerate() {
            for b in &positions[i + 1..] {
                assert!(
                    (a.0 - b.0).abs() >= 17 || (a.1 - b.1).abs() >= 20,
                    "{a:?} {b:?}"
                );
            }
        }
    }

    #[test]
    fn a_building_has_its_box_on_the_tile_grid() {
        for (x, y) in spawn_positions((1013, 901), 5, (64, 64), true, MAP) {
            assert_eq!((x - 32) % 32, 0, "{x}");
            assert_eq!((y - 32) % 32, 0, "{y}");
        }
    }

    #[test]
    fn units_of_several_kinds_stand_clear_of_each_other() {
        let unit = |size, is_building| Footprint { size, is_building };
        let units = [
            unit((17, 20), false),
            unit((128, 96), true),
            unit((23, 23), false),
        ];
        let positions = group_positions((1000, 900), &units, MAP);
        assert_eq!(positions.len(), units.len());
        for (i, (a, x)) in positions.iter().zip(&units).enumerate() {
            for (b, y) in positions.iter().zip(&units).skip(i + 1) {
                let apart = |a: i32, b: i32, x: u16, y: u16| (a - b).abs() >= i32::from(x + y) / 2;
                assert!(
                    apart(a.0, b.0, x.size.0, y.size.0) || apart(a.1, b.1, x.size.1, y.size.1),
                    "{a:?} {b:?}"
                );
            }
        }
        assert_eq!(group_positions((1000, 900), &[], MAP), []);
    }

    #[test]
    fn a_blocked_tile_is_the_one_blocked() {
        let mut blocked = BlockedTiles::default();
        assert!(!blocked.any());
        blocked.block(3, 2);
        assert!(blocked.any());
        assert!(blocked.is_blocked(3, 2));
        assert!(!blocked.is_blocked(2, 3));
        // Past the tiles kept, where nothing is.
        blocked.block(8, 0);
        blocked.block(0, 8);
        assert!(!blocked.is_blocked(8, 0) && !blocked.is_blocked(0, 8));
    }

    #[test]
    fn units_are_kept_on_the_map() {
        for (x, y) in spawn_positions((2, 4090), 12, (17, 20), false, MAP) {
            assert!((8..=4096 - 9).contains(&x), "{x}");
            assert!((10..=4096 - 10).contains(&y), "{y}");
        }
    }
}
