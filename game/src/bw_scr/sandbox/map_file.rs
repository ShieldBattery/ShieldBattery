//! What a save of the map file a sandbox game runs on changes of the game.
//!
//! The app copies the file each time it is saved, and tells the game where the copy is. Under the
//! map's own settings any difference starts the game again: its triggers went by the map as it was,
//! and nothing tells what they have done by now. Any other game only takes the terrain and what is
//! on it from the file, so that is all the copy is compared by with the version the game has. If
//! only the minerals, geysers and critters differ, the running game takes the change on (see
//! [`super::map_units`]), and otherwise it has to start again (see [`super::reload`]).
//!
//! A game that has to start again still has the version it had, which the next save is compared with.
//!
//! The controls tell the person of each save the game followed, also of one with nothing new for it.
//! A game started again in place of another tells of the save that took it.

use std::collections::HashMap;
use std::error::Error;

use broodmap::chk::placed_units::{START_LOCATION_ID, UnitState};
use broodmap::chk::players::PlayerType;
use broodmap::chk::terrain::TileId;
use broodmap::chk::tileset::Tileset;
use broodmap::{Chk, extract_chk_from_map};
use bw_dat::UnitId;
use overlay_ui::sandbox::MapSave;
use parking_lot::Mutex;

use super::control::{is_critter, is_resource};
use super::{SandboxAction, conditions, map_units, queue, reload};
use crate::app_messages::GameType;
use crate::bw_scr::BwScr;
use crate::game_thread;
use crate::sandbox_position::NEUTRAL;

/// A mineral field, geyser or critter as the map file places it. What it leaves to the game is
/// `None`.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Hash)]
pub struct PlacedUnit {
    pub unit_id: u16,
    pub x: u16,
    pub y: u16,
    pub hp_percent: Option<u8>,
    pub resource_amount: Option<u32>,
    pub state: UnitState,
}

/// What a save of the map file changed about the units a game makes of it. One changed or moved is
/// in both lists, as it was and as it is.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct UnitChanges {
    pub removed: Vec<PlacedUnit>,
    pub added: Vec<PlacedUnit>,
}

/// What a save of the map file takes of the running game to match it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Change {
    Nothing,
    Units(UnitChanges),
    StartingAgain,
}

/// What a game not played under the map's own settings takes from a map file.
struct MapVersion {
    ground: Ground,
    units: Vec<PlacedUnit>,
}

/// What such a game can't change while it runs.
#[derive(Debug, PartialEq, Eq)]
struct Ground {
    size: (usize, usize),
    tileset: Tileset,
    /// `None` in a file without readable terrain.
    tiles: Option<Vec<TileId>>,
    /// The id, place, owner and flags of each doodad and other sprite, sorted.
    sprites: Vec<(u16, u16, u16, u8, u8)>,
    /// The owner and place of each start location, sorted.
    start_locations: Vec<(Option<u8>, u16, u16)>,
    /// Who can play in each player slot. `None` in a file that doesn't say.
    slots: Option<Vec<PlayerType>>,
}

/// The version of the map file the running game matches.
struct Current {
    /// The path of its copy. Each version has a path of its own.
    path: String,
    /// `None` until it is first compared with another one.
    version: Option<MapVersion>,
}

/// `None` until the file is first saved: the game has the version it was started on.
static CURRENT: Mutex<Option<Current>> = Mutex::new(None);

/// The path of the copy of the last save, until that is looked at.
static LAST_SAVE: Mutex<Option<String>> = Mutex::new(None);

/// The saves the game followed, for the controls to tell of the last one.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
struct Followed {
    /// How many there were.
    count: u32,
    /// Whether the last one changed the game. `None` if there was none, or if the game has to start
    /// again on what was saved since.
    updated: Option<bool>,
}

impl Followed {
    const NONE: Followed = Followed {
        count: 0,
        updated: None,
    };

    fn note(&mut self, change: &Change) {
        self.count += 1;
        self.updated = match change {
            Change::Nothing => Some(false),
            Change::Units(_) => Some(true),
            Change::StartingAgain => None,
        };
    }

    fn last(self) -> Option<MapSave> {
        self.updated.map(|updated| MapSave {
            number: self.count,
            updated,
        })
    }
}

static FOLLOWED: Mutex<Followed> = Mutex::new(Followed::NONE);

/// Forgets the game before, as a game starts.
pub(super) fn reset_for_game_init() {
    *CURRENT.lock() = None;
    *FOLLOWED.lock() = match conditions::carried_over() {
        Some(_) => Followed {
            count: 1,
            updated: Some(true),
        },
        None => Followed::NONE,
    };
}

/// The last save of the file, unless the game has yet to start again on it.
pub(super) fn last_save() -> Option<MapSave> {
    FOLLOWED.lock().last()
}

/// Has the game take on what a save changed, or start again where it can't.
pub(super) unsafe fn follow(bw: &BwScr, change: Change) {
    FOLLOWED.lock().note(&change);
    reload::note_file_changed(change == Change::StartingAgain);
    if let Change::Units(changes) = change {
        unsafe { map_units::change(bw, changes) };
    }
}

/// Finds out what the save copied to `path` changed, on a thread of its own, and has the game act
/// on it.
pub(super) fn note_saved(path: String) {
    *LAST_SAVE.lock() = Some(path);
    crate::async_handle().spawn_blocking(look_at_last_save);
}

fn look_at_last_save() {
    // Held until the game was told, so that each save is compared with what the one before it left
    // the game with. Of saves that come in meanwhile only the last one counts.
    let mut current = CURRENT.lock();
    let Some(path) = LAST_SAVE.lock().take() else {
        return;
    };
    let Some(setup) = game_thread::setup_info() else {
        return;
    };
    let current = current.get_or_insert_with(|| Current {
        path: setup.map_path.clone(),
        version: None,
    });
    let change = if path == current.path {
        Change::Nothing
    } else if matches!(setup.game_type, GameType::Ums) {
        Change::StartingAgain
    } else {
        match current.go_to(path) {
            Ok(change) => change,
            Err(err) => {
                warn!("Sandbox: couldn't compare the saved map file with the game's: {err:?}");
                return;
            }
        }
    };
    queue(SandboxAction::FollowMapFile(change));
}

impl Current {
    /// Compares the version with the one at `path`, which takes its place if a running game can go
    /// from the one to the other.
    fn go_to(&mut self, path: String) -> Result<Change, Box<dyn Error>> {
        let before = match self.version.take() {
            Some(version) => version,
            None => MapVersion::read(&self.path)?,
        };
        let before = self.version.insert(before);
        let after = MapVersion::read(&path)?;
        let change = before.change_to(&after);
        if change != Change::StartingAgain {
            *self = Current {
                path,
                version: Some(after),
            };
        }
        Ok(change)
    }
}

impl MapVersion {
    fn read(path: &str) -> Result<MapVersion, Box<dyn Error>> {
        let bytes = std::fs::read(path)?;
        let (chk, _) = extract_chk_from_map(&bytes, None, None)?;
        Ok(MapVersion::of(&chk))
    }

    fn of(chk: &Chk) -> MapVersion {
        let placed = chk.placed_units().map_or(&[][..], Vec::as_slice);
        let mut start_locations: Vec<_> = placed
            .iter()
            .filter(|x| x.unit_id == START_LOCATION_ID)
            .map(|x| (x.owner, x.x, x.y))
            .collect();
        start_locations.sort_unstable();
        let mut sprites: Vec<_> = chk
            .sprites()
            .map_or(&[][..], Vec::as_slice)
            .iter()
            .map(|x| (x.id, x.x, x.y, x.owner, x.flags.bits()))
            .collect();
        sprites.sort_unstable();
        MapVersion {
            ground: Ground {
                size: (chk.width(), chk.height()),
                tileset: chk.tileset(),
                tiles: chk.terrain().ok().map(|x| x.tiles.clone()),
                sprites,
                start_locations,
                slots: chk.player_types().ok().map(|x| x.to_vec()),
            },
            // The players start with the units of a melee game, and these are all the game makes of
            // the units the file places.
            units: placed
                .iter()
                .filter(|x| x.owner.is_none_or(|owner| owner == NEUTRAL))
                .filter(|x| is_resource(UnitId(x.unit_id)) || is_critter(UnitId(x.unit_id)))
                .map(|x| PlacedUnit {
                    unit_id: x.unit_id,
                    x: x.x,
                    y: x.y,
                    hp_percent: x.hp_percent,
                    resource_amount: x.resource_amount,
                    state: x.state,
                })
                .collect(),
        }
    }

    /// What it takes of a game that has this version to have `after`.
    fn change_to(&self, after: &MapVersion) -> Change {
        let changes = UnitChanges {
            removed: without(&self.units, &after.units),
            added: without(&after.units, &self.units),
        };
        let mut changed = changes.removed.iter().chain(&changes.added);
        if self.ground != after.ground || !changed.all(can_change_while_running) {
            Change::StartingAgain
        } else if changes == UnitChanges::default() {
            Change::Nothing
        } else {
            Change::Units(changes)
        }
    }
}

/// Whether a running game can make `unit` and take it away again: not if it is burrowed, say, which
/// takes the game a while to do.
fn can_change_while_running(unit: &PlacedUnit) -> bool {
    UnitState::INVINCIBLE.contains(unit.state)
}

/// The units of `units` that `others` doesn't have, in their order. One that is there twice and once
/// in the others is left once.
fn without(units: &[PlacedUnit], others: &[PlacedUnit]) -> Vec<PlacedUnit> {
    let mut counts: HashMap<&PlacedUnit, usize> = HashMap::new();
    for other in others {
        *counts.entry(other).or_default() += 1;
    }
    units
        .iter()
        .filter(|unit| match counts.get_mut(unit) {
            Some(count) if *count > 0 => {
                *count -= 1;
                false
            }
            _ => true,
        })
        .copied()
        .collect()
}

#[cfg(test)]
mod test {
    use super::*;

    const MINERALS: u16 = 176;
    const GEYSER: u16 = 188;
    const CRITTER: u16 = 89;
    const COMMAND_CENTER: u16 = 106;

    /// The bits of what an entry of the file says of its unit: who owns it, and what it holds.
    const OWNER: u8 = 0x01;
    const AMOUNT: u8 = 0x10;

    fn chunk(tag: &[u8; 4], data: &[u8]) -> Vec<u8> {
        let mut chunk = tag.to_vec();
        chunk.extend_from_slice(&(data.len() as u32).to_le_bytes());
        chunk.extend_from_slice(data);
        chunk
    }

    /// A map of 2 by 2 tiles that places `units` and has these chunks as well, which count instead
    /// of its own.
    fn map(units: &[[u8; 36]], chunks: &[Vec<u8>]) -> MapVersion {
        let mut data = [
            chunk(b"VER ", &[205, 0]),
            chunk(b"DIM ", &[2, 0, 2, 0]),
            chunk(b"ERA ", &[1, 0]),
            chunk(b"MTXM", &[0; 8]),
            chunk(b"OWNR", &[6; 12]),
            chunk(b"STR ", &[0, 0]),
            chunk(b"UNIT", units.as_flattened()),
        ]
        .concat();
        data.extend(chunks.concat());
        MapVersion::of(&Chk::from_bytes(data, None).unwrap())
    }

    /// An entry of the file for the neutral player's `unit_id`.
    fn unit(unit_id: u16, x: u16, amount: u8) -> [u8; 36] {
        let mut data = [0; 36];
        data[4..6].copy_from_slice(&x.to_le_bytes());
        data[8..10].copy_from_slice(&unit_id.to_le_bytes());
        data[14] = OWNER | AMOUNT;
        data[16] = NEUTRAL;
        data[20] = amount;
        data
    }

    fn owned(mut unit: [u8; 36], owner: u8) -> [u8; 36] {
        unit[16] = owner;
        unit
    }

    fn in_state(mut unit: [u8; 36], state: UnitState) -> [u8; 36] {
        unit[12..14].copy_from_slice(&state.bits().to_le_bytes());
        unit[26..28].copy_from_slice(&state.bits().to_le_bytes());
        unit
    }

    fn change(before: &[[u8; 36]], after: &[[u8; 36]]) -> Change {
        map(before, &[]).change_to(&map(after, &[]))
    }

    /// The kind, column and amount of each unit removed and of each added.
    type Listed = Vec<(u16, u16, Option<u32>)>;

    fn unit_changes(before: &[[u8; 36]], after: &[[u8; 36]]) -> (Listed, Listed) {
        let listed = |units: Vec<PlacedUnit>| {
            let units = units.into_iter();
            units.map(|x| (x.unit_id, x.x, x.resource_amount)).collect()
        };
        match change(before, after) {
            Change::Units(changes) => (listed(changes.removed), listed(changes.added)),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn resources_and_critters_change_in_the_running_game() {
        let (kept, moved) = (unit(MINERALS, 10, 100), unit(GEYSER, 50, 100));
        assert_eq!(
            unit_changes(
                &[kept, moved, unit(CRITTER, 5, 0)],
                &[unit(MINERALS, 30, 8), kept, unit(GEYSER, 60, 100)],
            ),
            (
                vec![(GEYSER, 50, Some(100)), (CRITTER, 5, Some(0))],
                vec![(MINERALS, 30, Some(8)), (GEYSER, 60, Some(100))],
            )
        );
    }

    #[test]
    fn units_stacked_in_one_place_are_counted() {
        let patch = unit(MINERALS, 10, 100);
        let (removed, added) = unit_changes(&[patch, patch], &[patch]);
        assert_eq!((removed.len(), added.len()), (1, 0));
    }

    #[test]
    fn what_the_game_makes_nothing_of_changes_nothing() {
        let minerals = unit(MINERALS, 10, 100);
        let mut unowned = minerals;
        unowned[14] = AMOUNT;
        assert_eq!(change(&[minerals], &[unowned]), Change::Nothing);
        for ignored in [
            unit(COMMAND_CENTER, 20, 0),
            owned(unit(COMMAND_CENTER, 20, 0), 1),
            owned(unit(CRITTER, 20, 0), 1),
        ] {
            assert_eq!(change(&[minerals], &[ignored, minerals]), Change::Nothing);
        }

        let units = [minerals];
        let triggers = chunk(b"TRIG", &[0; 2400]);
        let other = map(&units, &[triggers, chunk(b"MRGN", &[1; 20])]);
        assert_eq!(map(&units, &[]).change_to(&other), Change::Nothing);
    }

    #[test]
    fn anything_else_starts_the_game_again() {
        let units = [unit(MINERALS, 10, 100)];
        for changed in [
            chunk(b"MTXM", &[1, 0, 0, 0, 0, 0, 0, 0]),
            chunk(b"ERA ", &[2, 0]),
            chunk(b"THG2", &[7, 0, 5, 0, 5, 0, 0, 0, 0, 0x10]),
            chunk(b"OWNR", &[0; 12]),
        ] {
            let after = map(&units, &[changed]);
            assert_eq!(map(&units, &[]).change_to(&after), Change::StartingAgain);
        }

        let start = owned(unit(START_LOCATION_ID, 10, 0), 0);
        let moved = owned(unit(START_LOCATION_ID, 20, 0), 0);
        assert_eq!(change(&[start], &[moved]), Change::StartingAgain);
    }

    #[test]
    fn a_state_the_game_takes_a_while_to_reach_starts_it_again() {
        let critter = unit(CRITTER, 10, 0);
        let burrowed = in_state(critter, UnitState::BURROWED);
        assert_eq!(change(&[critter], &[burrowed]), Change::StartingAgain);
        assert_eq!(change(&[burrowed], &[critter]), Change::StartingAgain);
        let invincible = in_state(critter, UnitState::INVINCIBLE);
        assert_eq!(unit_changes(&[critter], &[invincible]).1.len(), 1);
    }

    #[test]
    fn each_save_followed_is_told_of_until_the_game_has_to_start_again() {
        let mut followed = Followed::NONE;
        assert_eq!(followed.last(), None);
        let mut after = |change| {
            followed.note(&change);
            followed.last().map(|x| (x.number, x.updated))
        };
        let units = || Change::Units(UnitChanges::default());
        assert_eq!(after(units()), Some((1, true)));
        assert_eq!(after(units()), Some((2, true)));
        assert_eq!(after(Change::StartingAgain), None);
        // Another save took back what the game would have had to start again for.
        assert_eq!(after(Change::Nothing), Some((4, false)));
    }

    #[test]
    fn the_order_a_file_lists_things_in_makes_no_difference() {
        let units = [unit(MINERALS, 10, 100), unit(CRITTER, 40, 0)];
        let starts = [
            owned(unit(START_LOCATION_ID, 10, 0), 0),
            owned(unit(START_LOCATION_ID, 20, 0), 1),
        ];
        assert_eq!(
            change(
                &[units[0], units[1], starts[0], starts[1]],
                &[starts[1], units[1], starts[0], units[0]],
            ),
            Change::Nothing
        );
    }
}
