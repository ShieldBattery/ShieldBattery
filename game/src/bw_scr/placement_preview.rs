//! The game's building placement preview: read from a live game for the local player's
//! first-person track, and shown for the replay player being followed.
//!
//! A replay viewer is never placing a building themselves, so the game draws no preview on its
//! own. The followed player's is drawn by the game's own preview drawing, handed the recorded
//! building, tile and tile states in place of the ones it works out from the mouse, which gives
//! the same ghost and footprint the player saw. The power fields the game shows a player for their
//! own pylons are shown for the followed player's pylons the same way: by marking the fields'
//! sprites as shown, which the game leaves hidden in a replay. And the overlays the game puts on
//! every vespene geyser for a player placing a gas building are put on them for each drawn frame.

use std::ptr::null;
use std::slice;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};

use bw_dat::{UnitId, unit};
use parking_lot::Mutex;
use scr_analysis::{VirtualAddress, scarf};

use super::{BwScr, Thiscall, Value, hooks, scr};
use crate::bw;
use crate::first_person::track::{Footprint, MAX_FOOTPRINT_WIDTH, Placement};

/// Map pixels across and down a map tile.
const TILE_SIZE: i32 = 32;
/// Tile states the game keeps for each building of a preview, see [`Footprint::from_tile_state`].
const LAYER_TILES: usize = 0x30;
/// The game's layer of a preview for the building being placed, which is also its index among
/// the preview's unit ids.
const BUILDING_LAYER: usize = 1;
/// The game's layer for the building an addon being placed would attach to.
const PARENT_LAYER: usize = 0;
/// A tile state other than "the building can go here". The game draws every such state alike.
const TILE_BLOCKED: u8 = 4;
/// How far outside the top-left of the game view, and how far past it right and down, a preview
/// is still handed to the game to draw, in map pixels. The game takes positions as 16-bit values
/// relative to the view; anything that could be on screen is well within these.
const DRAWN_FROM: i32 = -1024;
const DRAWN_TO: i32 = 8192;
/// The farthest an addon's parent building is from the addon, in tiles either way.
const MAX_PARENT_DISTANCE: i32 = 8;

/// Flag of a sprite that isn't drawn.
const SPRITE_HIDDEN: u8 = 0x20;
/// Flag of an image that has to be drawn anew.
const IMAGE_REDRAW: u16 = 0x1;
/// Visibility mask of a sprite every player sees.
const VISIBLE_TO_ALL: u8 = 0xff;
/// Stands for no player in [`PlacementPreview::power_fields_of`].
const NO_PLAYER: u8 = 0xff;
/// The player that owns a map's resources.
const NEUTRAL_PLAYER: usize = 11;

/// What the game's preview keeps of the building being placed.
struct PreviewState {
    /// Nonzero while the local player is choosing where a building goes.
    is_placing: Value<u32>,
    /// The top-left tile of the building's footprint. The game leaves it where it was while the
    /// cursor is off the game view.
    tile: (Value<u16>, Value<u16>),
    /// Two unit ids: at [`PARENT_LAYER`] the parent building's while `has_parent`, and at
    /// [`BUILDING_LAYER`] that of the building being placed.
    unit_ids: Value<*mut u16>,
    /// Nonzero while the building being placed is an addon, whose parent building the preview
    /// shows as well.
    has_parent: Value<u32>,
    /// Two grids of [`LAYER_TILES`] tile states, one per layer. The game's placement checks for
    /// its simulation write their results here as well, each before reading them.
    tile_states: Value<*mut u8>,
}

/// The game's functions that draw a preview. `layer` is [`BUILDING_LAYER`] or [`PARENT_LAYER`].
struct PreviewFunctions {
    /// `(layer, unit id, index of the unit placing it or 0)`: sets which building the layer shows.
    configure: unsafe extern "C" fn(u32, u32, u32),
    /// `(layer, position, parent offset)`: draws the layer's building at `position`, in map pixels
    /// from the top-left of the game view, over its footprint's tiles tinted by their states. The
    /// tiles go where the preview's tile is, moved by the parent offset if one is given.
    render: unsafe extern "C" fn(u32, *const bw::Point, *const bw::Point),
    /// `(layer)`: marks the layer as showing nothing.
    clear: unsafe extern "C" fn(u32),
}

/// The game's functions for the overlays it puts on the units a building being placed goes on:
/// a half-transparent image of the building and the outline of its footprint, as images of the
/// unit's sprite.
struct UnitOverlayFunctions {
    /// `(unit, unit id)`: puts the overlay of building `unit id` on the unit.
    create: Thiscall<unsafe extern "C" fn(*mut bw::Unit, u32) -> u8>,
    /// Takes every overlay off the unit it was put on.
    clear: unsafe extern "C" fn(),
}

/// What is shown of the followed replay player's building placement on a drawn frame.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub struct FollowedPlacement {
    pub player: u8,
    /// The preview the game showed the player, if it showed one.
    pub preview: Option<Placement>,
    /// Whether the game showed the player their pylons' power fields.
    pub power_fields: bool,
    /// The gas building the game showed the player over every vespene geyser, if they were
    /// placing one.
    pub geyser_overlay: Option<UnitId>,
}

pub(super) struct PlacementPreview {
    state: Option<PreviewState>,
    functions: Option<PreviewFunctions>,
    unit_overlays: Option<UnitOverlayFunctions>,
    /// Whether the followed player's overlays are on the map's geysers.
    unit_overlays_shown: AtomicBool,
    /// The game's per-frame update of its own preview, which draws it.
    update_preview: Option<VirtualAddress>,
    first_pylon: Option<Value<*mut bw::Unit>>,
    followed: Mutex<Option<FollowedPlacement>>,
    /// The player whose pylons' power fields are marked as shown, or [`NO_PLAYER`].
    power_fields_of: AtomicU8,
}

impl PlacementPreview {
    pub(super) fn analyze(
        analysis: &mut scr_analysis::Analysis<'_>,
        ctx: scarf::OperandCtx<'static>,
    ) -> PlacementPreview {
        let state = (|| {
            Some(PreviewState {
                is_placing: Value::new(ctx, analysis.is_placing_building()?),
                tile: (
                    Value::new(ctx, analysis.building_placement_x_tile()?),
                    Value::new(ctx, analysis.building_placement_y_tile()?),
                ),
                unit_ids: Value::new(ctx, analysis.building_placement_unit_ids()?),
                has_parent: Value::new(ctx, analysis.building_placement_has_parent()?),
                tile_states: Value::new(ctx, analysis.building_placement_tile_states()?),
            })
        })();
        if state.is_none() {
            warn!("Could not find building placement state, replays won't show placement");
        }
        let functions = (|| unsafe {
            Some(PreviewFunctions {
                configure: std::mem::transmute::<usize, unsafe extern "C" fn(u32, u32, u32)>(
                    analysis.configure_building_placement_preview_layer()?.0 as usize,
                ),
                render: std::mem::transmute::<
                    usize,
                    unsafe extern "C" fn(u32, *const bw::Point, *const bw::Point),
                >(
                    analysis.render_building_placement_preview_layer()?.0 as usize
                ),
                clear: std::mem::transmute::<usize, unsafe extern "C" fn(u32)>(
                    analysis.clear_building_placement_preview_layer()?.0 as usize,
                ),
            })
        })();
        let update_preview = analysis.update_building_placement_preview();
        if functions.is_none() || update_preview.is_none() {
            warn!("Could not find building placement drawing, replays won't show placement");
        }
        let unit_overlays = (|| unsafe {
            Some(UnitOverlayFunctions {
                create: Thiscall::foreign(analysis.create_unit_placement_overlay()?.0 as usize),
                clear: std::mem::transmute::<usize, unsafe extern "C" fn()>(
                    analysis.clear_building_placement_overlays()?.0 as usize,
                ),
            })
        })();
        if unit_overlays.is_none() {
            warn!("Could not find placement overlays, replays won't show them on geysers");
        }
        PlacementPreview {
            state,
            functions,
            unit_overlays,
            unit_overlays_shown: AtomicBool::new(false),
            update_preview,
            first_pylon: analysis.first_pylon().map(|op| Value::new(ctx, op)),
            followed: Mutex::new(None),
            power_fields_of: AtomicU8::new(NO_PLAYER),
        }
    }

    /// The preview the game has for the local player of a live game, if they are placing a
    /// building.
    pub(super) unsafe fn live(&self) -> Option<Placement> {
        unsafe {
            let state = self.state.as_ref()?;
            if state.is_placing.resolve() == 0 {
                return None;
            }
            let unit_ids = state.unit_ids.resolve();
            let tile_states = state.tile_states.resolve();
            if unit_ids.is_null() || tile_states.is_null() {
                return None;
            }
            let tile = (state.tile.0.resolve() as i32, state.tile.1.resolve() as i32);
            let layer = |layer: usize| {
                slice::from_raw_parts(tile_states.add(layer * LAYER_TILES), LAYER_TILES)
            };
            let unit_id =
                |layer: usize| UnitId::optional(unit_ids.add(layer).read_unaligned() as u32);
            let building_id = unit_id(BUILDING_LAYER)?;
            let building = footprint(building_id, tile, layer(BUILDING_LAYER))?;
            let addon_parent = (state.has_parent.resolve() != 0 && building_id.is_addon())
                .then(|| {
                    // An addon's position is where it sits from its parent's top-left corner.
                    let offset = building_id.addon_position();
                    let parent_tile = (
                        tile.0 - offset.width as i32 / TILE_SIZE,
                        tile.1 - offset.height as i32 / TILE_SIZE,
                    );
                    footprint(unit_id(PARENT_LAYER)?, parent_tile, layer(PARENT_LAYER))
                })
                .flatten();
            Some(Placement {
                building,
                addon_parent,
            })
        }
    }

    /// Sets what is shown of the followed player's building placement on the frames drawn from
    /// here on. `None` when no player is followed.
    pub(super) fn set_followed(&self, followed: Option<FollowedPlacement>) {
        *self.followed.lock() = followed;
    }
}

/// The footprint of `unit_id` placed with its top-left tile at `tile`, from the game's tile
/// states for it.
fn footprint(unit_id: UnitId, tile: (i32, i32), tile_state: &[u8]) -> Option<Footprint> {
    let size = unit_id.placement();
    let tiles = |pixels: u16| pixels as u32 / TILE_SIZE as u32;
    Footprint::from_tile_state(
        unit_id.0,
        tile,
        (tiles(size.width), tiles(size.height)),
        tile_state,
    )
}

/// The tile states the game's preview drawing reads for `footprint`: every tile of the layer the
/// building can go on, but for the ones the footprint has blocked.
fn tile_states(footprint: &Footprint) -> [u8; LAYER_TILES] {
    let mut states = [0u8; LAYER_TILES];
    for (index, state) in states.iter_mut().enumerate() {
        let col = (index % MAX_FOOTPRINT_WIDTH as usize) as u8;
        let row = (index / MAX_FOOTPRINT_WIDTH as usize) as u8;
        if footprint.is_blocked(col, row) {
            *state = TILE_BLOCKED;
        }
    }
    states
}

/// The gas building of `placement`, if that is what is being placed: the game shows a player
/// placing one where it can go by putting its overlay on every vespene geyser.
pub(super) fn geyser_overlay(placement: &Placement) -> Option<UnitId> {
    [unit::REFINERY, unit::EXTRACTOR, unit::ASSIMILATOR]
        .into_iter()
        .find(|id| id.0 == placement.building.unit_id)
}

/// Whether a footprint read from a replay names a building the game can draw a preview of.
fn is_drawable(footprint: &Footprint) -> bool {
    UnitId::optional(footprint.unit_id as u32).is_some_and(|id| id.is_building())
}

/// Where the game draws a preview with its top-left tile at `tile`, in map pixels from the
/// top-left of a game view that is at `screen` on the map. `None` for a tile off the map's top or
/// left, or too far from the view for any of the preview to be on screen.
fn preview_position(tile: (i16, i16), screen: (u32, u32)) -> Option<bw::Point> {
    let along = |tile: i16, screen: u32| {
        let position = tile as i32 * TILE_SIZE - i32::try_from(screen).ok()?;
        (tile >= 0 && (DRAWN_FROM..=DRAWN_TO).contains(&position)).then_some(position as i16)
    };
    Some(bw::Point {
        x: along(tile.0, screen.0)?,
        y: along(tile.1, screen.1)?,
    })
}

/// How far the parent building of an addon is drawn from the addon, in map pixels: the distance
/// between their footprints' top-left tiles. `None` for a parent farther away than any is.
fn parent_offset(addon: &Footprint, parent: &Footprint) -> Option<bw::Point> {
    let along = |addon: i16, parent: i16| {
        let tiles = parent as i32 - addon as i32;
        (tiles.abs() <= MAX_PARENT_DISTANCE).then_some((tiles * TILE_SIZE) as i16)
    };
    Some(bw::Point {
        x: along(addon.tile.0, parent.tile.0)?,
        y: along(addon.tile.1, parent.tile.1)?,
    })
}

impl BwScr {
    /// Hooks the game's per-frame update of its building placement preview, which is where the
    /// followed player's is drawn from.
    pub(super) unsafe fn install_placement_preview_hooks(
        &'static self,
        exe: &mut whack::ModulePatcher<'_>,
        base: usize,
    ) {
        unsafe {
            let Some(address) = self.placement_preview.update_preview else {
                return;
            };
            exe.hook_closure_address(
                hooks::UpdateBuildingPlacementPreview,
                move |orig| {
                    orig();
                    self.show_followed_placement();
                },
                address.0 as usize - base,
            );
        }
    }

    /// Shows the followed replay player's building placement on the frame being drawn. Does
    /// nothing in a live game, where the preview and the power fields are the local player's own.
    unsafe fn show_followed_placement(&self) {
        unsafe {
            if self.is_replay.resolve() == 0 {
                return;
            }
            let followed = *self.placement_preview.followed.lock();
            self.show_power_fields(followed.filter(|x| x.power_fields).map(|x| x.player));
            if let Some(FollowedPlacement {
                player,
                preview: Some(placement),
                ..
            }) = followed
            {
                self.draw_placement(player, &placement);
            }
        }
    }

    /// Has the game draw `placement` as its preview of a building `player` is placing.
    ///
    /// The game's preview state is given the placement for the drawing and put back after it, so
    /// neither the viewer's own state nor the tile states the simulation's placement checks share
    /// with it are left changed.
    unsafe fn draw_placement(&self, player: u8, placement: &Placement) {
        unsafe {
            let preview = &self.placement_preview;
            let (Some(state), Some(functions)) = (&preview.state, &preview.functions) else {
                return;
            };
            let building = &placement.building;
            let screen = (self.screen_x.resolve(), self.screen_y.resolve());
            let Some(position) = preview_position(building.tile, screen) else {
                return;
            };
            let parent = placement
                .addon_parent
                .as_ref()
                .and_then(|parent| Some((parent, parent_offset(building, parent)?)));
            let drawable =
                is_drawable(building) && parent.is_none_or(|(parent, _)| is_drawable(parent));
            let unit_ids = state.unit_ids.resolve();
            let all_tile_states = state.tile_states.resolve() as *mut [[u8; LAYER_TILES]; 2];
            if !drawable || unit_ids.is_null() || all_tile_states.is_null() {
                return;
            }

            let saved_tile = (state.tile.0.resolve(), state.tile.1.resolve());
            let saved_unit_ids = (unit_ids as *mut [u16; 2]).read_unaligned();
            let saved_tile_states = all_tile_states.read();
            let saved_local_player = self.local_player_id.resolve();

            state.tile.0.write(building.tile.0 as u16);
            state.tile.1.write(building.tile.1 as u16);
            // The building is drawn in the local player's color.
            self.local_player_id.write(player as u32);
            (*all_tile_states)[BUILDING_LAYER] = tile_states(building);
            (functions.configure)(BUILDING_LAYER as u32, building.unit_id as u32, 0);
            (functions.render)(BUILDING_LAYER as u32, &position, null());
            if let Some((parent, offset)) = parent {
                let parent_position = bw::Point {
                    x: position.x.saturating_add(offset.x),
                    y: position.y.saturating_add(offset.y),
                };
                (*all_tile_states)[PARENT_LAYER] = tile_states(parent);
                (functions.configure)(PARENT_LAYER as u32, parent.unit_id as u32, 0);
                (functions.render)(PARENT_LAYER as u32, &parent_position, &offset);
            }
            // What is drawn is queued by now; the layers themselves go back to showing nothing.
            (functions.clear)(BUILDING_LAYER as u32);
            (functions.clear)(PARENT_LAYER as u32);

            self.local_player_id.write(saved_local_player);
            all_tile_states.write(saved_tile_states);
            (unit_ids as *mut [u16; 2]).write_unaligned(saved_unit_ids);
            state.tile.0.write(saved_tile.0);
            state.tile.1.write(saved_tile.1);
        }
    }

    /// Puts the followed replay player's placement overlays on the map's vespene geysers for the
    /// frame about to be drawn. [`Self::hide_followed_unit_overlays`] has to follow the drawing.
    ///
    /// The overlays are images in the geysers' sprites, which belong to the simulation, so they
    /// are only there for the length of a draw: no simulation step, state snapshot or restore sees
    /// them, and they are made anew from the units as they are on each frame.
    pub(super) unsafe fn show_followed_unit_overlays(&self) {
        unsafe {
            let preview = &self.placement_preview;
            let Some(functions) = &preview.unit_overlays else {
                return;
            };
            if self.is_replay.resolve() == 0 {
                return;
            }
            self.hide_followed_unit_overlays();
            let building = (*preview.followed.lock()).and_then(|followed| followed.geyser_overlay);
            let Some(building) = building else {
                return;
            };
            let mut unit = *self.first_player_unit.resolve().add(NEUTRAL_PLAYER);
            while !unit.is_null() {
                let next = (*unit).next_player_unit;
                if (*unit).unit_id == unit::VESPENE_GEYSER.0 && !(*unit).flingy.sprite.is_null() {
                    functions.create.call2(unit, building.0 as u32);
                    preview.unit_overlays_shown.store(true, Ordering::Relaxed);
                }
                unit = next;
            }
        }
    }

    /// Takes the overlays [`Self::show_followed_unit_overlays`] put on the map's geysers off them.
    pub(super) unsafe fn hide_followed_unit_overlays(&self) {
        unsafe {
            let preview = &self.placement_preview;
            if let Some(functions) = &preview.unit_overlays
                && preview.unit_overlays_shown.swap(false, Ordering::Relaxed)
            {
                (functions.clear)();
            }
        }
    }

    /// Shows the power fields of `player`'s pylons, and hides the ones last shown for another
    /// player.
    ///
    /// Every finished pylon has a power field sprite, which in a replay the game makes hidden and
    /// never shows. Nothing of the simulation reads whether one is shown: in a live game each
    /// player's client shows only their own.
    unsafe fn show_power_fields(&self, player: Option<u8>) {
        unsafe {
            let preview = &self.placement_preview;
            let Some(first_pylon) = &preview.first_pylon else {
                return;
            };
            let shown = player.unwrap_or(NO_PLAYER);
            let previous = preview.power_fields_of.swap(shown, Ordering::Relaxed);
            if shown == NO_PLAYER && previous == NO_PLAYER {
                return;
            }
            let mut pylon = first_pylon.resolve();
            while !pylon.is_null() {
                let field = (*pylon).unit_specific2.pylon.aura as *mut scr::Sprite;
                let owner = (*pylon).player;
                pylon = (*pylon).rally_pylon.pylon.next;
                if field.is_null() {
                    continue;
                }
                if owner == shown {
                    show_sprite(field);
                } else if owner == previous {
                    hide_sprite(field);
                }
            }
        }
    }
}

/// Marks a sprite as shown to every player, the way the game marks a power field it shows.
unsafe fn show_sprite(sprite: *mut scr::Sprite) {
    unsafe {
        if (*sprite).visibility_mask == VISIBLE_TO_ALL && (*sprite).flags & SPRITE_HIDDEN == 0 {
            return;
        }
        (*sprite).visibility_mask = VISIBLE_TO_ALL;
        (*sprite).flags &= !SPRITE_HIDDEN;
        let mut image = (*sprite).first_image;
        while !image.is_null() {
            (*image).flags |= IMAGE_REDRAW;
            image = (*image).next;
        }
    }
}

/// Marks a sprite as hidden from every player, the way the game leaves a power field in a replay.
unsafe fn hide_sprite(sprite: *mut scr::Sprite) {
    unsafe {
        (*sprite).visibility_mask = 0;
        (*sprite).flags |= SPRITE_HIDDEN;
    }
}

#[cfg(test)]
mod test {
    use super::*;

    fn gateway(tile: (i16, i16)) -> Footprint {
        Footprint {
            unit_id: 160,
            tile,
            width: 4,
            height: 3,
            blocked: 0b1000_0000_0101,
        }
    }

    #[test]
    fn tile_states_block_the_footprints_blocked_tiles() {
        let states = tile_states(&gateway((10, 10)));
        // Tiles 0 and 2 of the first row, and the last of the third, in rows of 6.
        let blocked: Vec<usize> = (0..LAYER_TILES).filter(|&i| states[i] != 0).collect();
        assert_eq!(blocked, [0, 2, 2 * 6 + 3]);
        assert!(blocked.iter().all(|&i| states[i] == TILE_BLOCKED));
    }

    #[test]
    fn only_gas_buildings_have_overlays_on_geysers() {
        let placing = |unit_id| Placement {
            building: Footprint {
                unit_id,
                ..gateway((10, 10))
            },
            addon_parent: None,
        };
        for gas_building in [unit::REFINERY, unit::EXTRACTOR, unit::ASSIMILATOR] {
            assert_eq!(geyser_overlay(&placing(gas_building.0)), Some(gas_building));
        }
        assert_eq!(geyser_overlay(&placing(unit::GATEWAY.0)), None);
        assert_eq!(geyser_overlay(&placing(unit::VESPENE_GEYSER.0)), None);
    }

    #[test]
    fn a_preview_is_positioned_from_the_views_corner() {
        let at = |tile, screen| preview_position(tile, screen).map(|p| (p.x, p.y));
        assert_eq!(at((10, 20), (300, 600)), Some((20, 40)));
        // Partly off the view's top-left.
        assert_eq!(at((10, 20), (330, 650)), Some((-10, -10)));
        // Too far from the view to be on screen, either way.
        assert_eq!(at((10, 20), (3000, 600)), None);
        assert_eq!(at((300, 20), (0, 600)), None);
        assert_eq!(at((10, 300), (300, 0)), None);
        // Tiles the game never places at.
        assert_eq!(at((-1, 20), (0, 600)), None);
        assert_eq!(at((10, -1), (300, 0)), None);
        assert_eq!(at((10, 20), (u32::MAX, 600)), None);
    }

    #[test]
    fn an_addons_parent_is_offset_by_the_tiles_between_them() {
        let comsat = Footprint {
            unit_id: 107,
            tile: (14, 11),
            width: 2,
            height: 2,
            blocked: 0,
        };
        let offset = |parent| parent_offset(&comsat, &gateway(parent)).map(|p| (p.x, p.y));
        assert_eq!(offset((10, 10)), Some((-128, -32)));
        assert_eq!(offset((14, 11)), Some((0, 0)));
        assert_eq!(offset((22, 19)), Some((256, 256)));
        assert_eq!(offset((5, 10)), None);
        assert_eq!(offset((14, 20)), None);
    }
}
