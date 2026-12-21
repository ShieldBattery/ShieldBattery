//! Records the local player's cursor and camera during a live game, and shows a recorded player's
//! perspective (camera, cursor, clicks, selection) while watching a replay.
//!
//! Positions pass through three spaces:
//! - UI space: BW's dialog coordinates, which the mouse position is reported in. It is 480 units
//!   tall and `480 * aspect ratio` wide whatever the resolution, so a recording made at 2560x1440
//!   and one made at 1920x1080 agree.
//! - Map pixels: where on the map something is.
//! - Render target pixels: what the overlay draws in.
//!
//! The cursor over the game view is shown at the same map position for the viewer, which holds
//! across resolutions, aspect ratios and zoom levels. Over the minimap's map, or over the button of
//! one unit of a selection of several, it is shown at the same place of the viewer's minimap or of
//! that unit's tile in their selection panel, where they have one on screen. Over any other UI it
//! is placed relative to the edge of the screen the UI under it is anchored to.

use std::sync::atomic::Ordering;

use bw_dat::{Race, UnitId, unit};
use egui::Color32;
use libc::c_void;

use crate::bw::{self, Bw, players::StormPlayerId};
use crate::first_person::track::{
    CursorRegion, HoverKind, HoverTarget, Placement, TrackOwner, UNKNOWN_PLAYER, UiRect, View,
    Viewport,
};
use crate::first_person::{self, LiveView, PlaybackFrame, ViewerCamera};
use crate::game_thread;
use crate::rollback::selection::fit_for_status_panel;

use super::console::{MINIMAP_DIALOG, MINIMAP_MAP_CONTROL, SELECTION_SLOT_CONTROLS, STATUS_DIALOG};
use super::draw_overlay::{
    FirstPersonView, PerspectiveFrame, PlayerViewOutline, RecordedPerspective, ViewEdges,
    ViewOverGame,
};
use super::placement_preview::{FollowedPlacement, geyser_overlay};
use super::thiscall::Thiscall;
use super::{BwCursorType, BwScr, Value, can_stay_in_group};

/// The game's functions for hiding and showing its cursor, which the viewer's cursor uses to get out
/// of the way of a replay player's.
pub struct GameCursorVisibility {
    pub hide: unsafe extern "C" fn(),
    pub show: unsafe extern "C" fn(),
}

/// Engine pieces for recording the cursor. Missing pieces only make recordings less detailed, with
/// the mouse position functions being the one thing recording can't do without.
pub struct FirstPersonEngine {
    pub get_mouse_x: unsafe extern "C" fn() -> i32,
    pub get_mouse_y: unsafe extern "C" fn() -> i32,
    pub is_outside_game_screen: Option<unsafe extern "C" fn(i32, i32) -> u8>,
    pub is_selecting: Option<Value<u8>>,
    pub select_start: Option<(Value<u16>, Value<u16>)>,
}

/// The game's state of a zoom it is easing the view to, as the mouse wheel starts one.
pub struct ZoomAnimation {
    /// Nonzero while the view is being eased.
    pub active: Value<u32>,
    /// What the view is kept centered on while it is eased.
    pub mode: Value<u32>,
    /// The zoom the view is eased from and to. The wheel zooms by steps of the one it is eased to,
    /// so that one is also what the viewer last asked for.
    pub start: Value<f32>,
    pub target: Value<f32>,
    /// How far the easing has come, from 0.0 to 1.0.
    pub completion: Value<f32>,
}

/// The game's zoom with nobody having changed it.
const DEFAULT_ZOOM: f32 = 1.0;

/// Command ids of the right click and targeted order commands, the original ones with 16-bit unit
/// ids and the extended ones with 32-bit ids.
const RIGHT_CLICK: u8 = 0x14;
const TARGETED_ORDER: u8 = 0x15;
const RIGHT_CLICK_EXTENDED: u8 = 0x60;
const TARGETED_ORDER_EXTENDED: u8 = 0x61;

/// The blink a click gives its target, as the game's own click handling sets it.
const SELECTION_FLASH_TIMER: u32 = 0x1f;

/// Height of BW's UI coordinate space.
const UI_HEIGHT: f32 = 480.0;

/// An edge of a player's view is outlined over the game when it is this many render pixels or
/// more inside the viewer's own view. Two views that are meant to line up come out a few pixels
/// apart, and an edge that close to the viewer's own frames nothing.
const VIEW_OUTLINE_MIN_DIFFERENCE: f32 = 8.0;

/// The selection of a replay player that was last copied to the viewer's.
#[derive(PartialEq)]
pub struct MirroredSelection {
    /// Index of the player's track among the replay's.
    track_index: usize,
    /// How many keyframes the replay had restored. A restore can take units out of the viewer's
    /// selection and leave the player's reading as it did, which needs copying again.
    restores: u32,
    /// The player's units, by address, each with the generation of its slot in the unit pool,
    /// which tells a unit from a later occupant of the same slot.
    units: Vec<(usize, u8)>,
    /// The ones of `units` that were copied: what of them the status panel could draw, which
    /// changes without the player's selection changing when one of them becomes a building or
    /// stops being one.
    copied: Vec<usize>,
}

/// The perspective shown on a drawn frame of a replay and the replay time to show it at.
pub struct FollowedFrame {
    frame: PlaybackFrame,
    /// What the perspective's track shows at the frame's time. Looked up once for everything
    /// drawn of the frame, as finding what holds at a time walks back through the track's events.
    view: Option<View>,
}

/// Whether the view of the recorded player at track `index`, who is `player_id` in the game, may
/// be outlined for a viewer shown the perspective of the player at track `followed` and shown
/// `visions`.
///
/// Where a player is looking is something only they and those sharing their vision know. A viewer
/// shown a player's perspective is watching what that player saw, so nobody else's view is
/// outlined for them. A viewer shown nobody's is shown the views of the players whose vision they
/// have on, which leaves out a track of someone who isn't one of the game's players.
fn may_outline_view(
    followed: Option<usize>,
    index: usize,
    player_id: Option<u8>,
    visions: &bw::ReplayVisions,
) -> bool {
    match followed {
        Some(followed) => followed == index,
        None => player_id.is_some_and(|id| {
            id < 8 && (visions.show_entire_map || visions.players & (1 << id) != 0)
        }),
    }
}

impl FollowedFrame {
    /// Index into [`first_person::replay_tracks`].
    pub fn track_index(&self) -> usize {
        self.frame.track_index
    }
}

impl BwScr {
    unsafe fn game_speed(&self) -> u8 {
        unsafe {
            let data = self.game_data();
            if data.is_null() {
                6
            } else {
                (*data).game_speed
            }
        }
    }

    /// Render target pixels per map pixel for a render target `render_width` wide: the game view
    /// spans the whole render target, `game_screen_width_bwpx` map pixels across.
    unsafe fn first_person_zoom(&self, render_width: u32) -> Option<f32> {
        unsafe {
            let map_width = self.game_screen_width_bwpx.resolve();
            if map_width == 0 || render_width == 0 {
                None
            } else {
                Some(render_width as f32 / map_width as f32)
            }
        }
    }

    /// Records what the local player sees this drawn frame of a live game, starting the recording
    /// on the first frame of the game.
    pub(super) unsafe fn first_person_record(&self, render_size: (u32, u32)) {
        unsafe {
            let Some(engine) = &self.first_person else {
                return;
            };
            let game = self.game();
            if game.is_null() || render_size.1 == 0 {
                return;
            }
            let Some(zoom) = self.first_person_zoom(render_size.0) else {
                return;
            };
            if !first_person::is_recording() {
                let Some(user) = game_thread::local_user_id() else {
                    return;
                };
                let player = self.local_player_id.resolve();
                let owner = TrackOwner {
                    sb_user_id: user.0,
                    storm_id: self.local_storm_id.resolve() as u8,
                    bw_player_id: if player < 8 {
                        player as u8
                    } else {
                        first_person::track::UNKNOWN_PLAYER
                    },
                };
                first_person::start_recording(owner, self.game_speed());
            }
            let x = (engine.get_mouse_x)();
            let y = (engine.get_mouse_y)();
            let region = match engine.is_outside_game_screen {
                Some(is_outside) => {
                    if is_outside(x, y) != 0 {
                        CursorRegion::Ui
                    } else {
                        CursorRegion::Game
                    }
                }
                None => {
                    let ratio = self
                        .game_screen_height_ratio
                        .as_ref()
                        .map(|r| r.resolve())
                        .unwrap_or(0.8);
                    if y as f32 > UI_HEIGHT * ratio {
                        CursorRegion::Ui
                    } else {
                        CursorRegion::Game
                    }
                }
            };
            let drag_start = match (&engine.is_selecting, &engine.select_start) {
                (Some(selecting), Some((start_x, start_y))) if selecting.resolve() != 0 => {
                    Some((start_x.resolve() as i16, start_y.resolve() as i16))
                }
                _ => None,
            };
            let cursor = (clamp_i16(x), clamp_i16(y));
            let hover = match region {
                CursorRegion::Game => None,
                CursorRegion::Ui => hover_target(cursor, self.console_hover_candidates()),
            };
            let cursor_type = if drag_start.is_some() {
                BwCursorType::Drag as u8
            } else {
                self.last_cursor_type.load(Ordering::Relaxed)
            };
            first_person::record(LiveView {
                frame: (*game).frame_count,
                cursor,
                screen: (
                    self.screen_x.resolve().min(u16::MAX as u32) as u16,
                    self.screen_y.resolve().min(u16::MAX as u32) as u16,
                ),
                region,
                cursor_type,
                viewport: Viewport {
                    render_width: render_size.0.min(u16::MAX as u32) as u16,
                    render_height: render_size.1.min(u16::MAX as u32) as u16,
                    zoom,
                },
                drag_start,
                hover,
                placement: self.placement_preview.live(),
            });
        }
    }

    /// The pieces of the local player's console a track records the cursor being over, as shown
    /// right now: the minimap's map and the buttons of a selection of several units, leaving out
    /// the ones hidden by the game or by ShieldBattery. Walks the dialogs lazily, as far as it is
    /// read.
    fn console_hover_candidates(&self) -> impl Iterator<Item = HoverTarget> {
        let minimap_shown = !self.minimap_hidden();
        let status_shown = !self.console_hidden();
        bw::iter_dialogs(self.dialogs().first())
            .filter_map(move |dialog| {
                let control = dialog.as_control();
                let panel = match control.string() {
                    MINIMAP_DIALOG if minimap_shown => HoverPanel::Minimap,
                    STATUS_DIALOG if status_shown => HoverPanel::Status,
                    _ => return None,
                };
                (!control.is_hidden()).then_some((dialog, panel))
            })
            .flat_map(|(dialog, panel)| {
                dialog.children().filter_map(move |control| {
                    let kind = console_hover_kind(panel, control.id())?;
                    if control.is_hidden() {
                        return None;
                    }
                    let rect = control.screen_coords();
                    Some(HoverTarget {
                        kind,
                        rect: UiRect {
                            left: rect.left,
                            top: rect.top,
                            right: rect.right,
                            bottom: rect.bottom,
                        },
                    })
                })
            })
    }

    /// Whether the replay is on its way to a frame the viewer sought to, whether the seek is
    /// SC:R's own or one done by keyframe. Frames may be drawn on the way of a long one.
    unsafe fn first_person_seeking(&self) -> bool {
        unsafe {
            if crate::replay_seek::seeking() {
                return true;
            }
            let game = self.game();
            !game.is_null()
                && self
                    .replay_seek_frame
                    .as_ref()
                    .is_some_and(|seek| seek.resolve() > (*game).frame_count)
        }
    }

    /// The `players[]` index of the player a track was recorded by, if the replay has them. A
    /// track whose player wasn't known when it was written belongs to none: its storm id is
    /// [`UNKNOWN_PLAYER`], which is also what the low byte of an unused slot's storm id reads as.
    unsafe fn first_person_owner_slot(&self, owner: &TrackOwner) -> Option<u8> {
        unsafe {
            if owner.storm_id == UNKNOWN_PLAYER {
                return None;
            }
            self.unique_player_for_storm(StormPlayerId(owner.storm_id))
        }
    }

    /// Where the viewer's camera is, and the zoom they last asked of it: the one the game is
    /// easing the view to while it is, which the viewer has asked for from the moment they turn the
    /// wheel.
    unsafe fn first_person_viewer_camera(&self) -> ViewerCamera {
        unsafe {
            let zoom = match &self.zoom_animation {
                Some(animation) if animation.active.resolve() != 0 => animation.target.resolve(),
                _ => self.zoom.resolve(),
            };
            ViewerCamera {
                position: (self.screen_x.resolve(), self.screen_y.resolve()),
                zoom,
            }
        }
    }

    /// Puts the game's zoom back to its default at once, ending any easing of it.
    ///
    /// The view is left wherever the game puts it for the new zoom; the caller moves it.
    unsafe fn first_person_reset_zoom(&self) {
        unsafe {
            if let Some(animation) = &self.zoom_animation {
                animation.completion.write(1.0);
                animation.active.write(0);
                animation.mode.write(0);
            }
            (self.update_game_screen_size)(DEFAULT_ZOOM);
            if let Some(animation) = &self.zoom_animation {
                // The game may not allow the default on this map; the wheel steps from wherever
                // the zoom ended up.
                let zoom = self.zoom.resolve();
                animation.start.write(zoom);
                animation.target.write(zoom);
            }
        }
    }

    /// Moves the camera to the shown player's camera, unless the viewer has taken it over.
    /// Called before the replay frame is drawn so the frame shows the moved camera.
    ///
    /// A camera that starts following the player's is put back to the default zoom first, so the
    /// viewer sees about as much of the map around the player's cursor as the player did.
    pub(super) unsafe fn first_person_follow(&self) -> Option<FollowedFrame> {
        unsafe {
            let game = self.game();
            if game.is_null() || self.first_person_seeking() {
                return None;
            }
            let frame_ms = first_person::frame_ms(self.game_speed());
            let camera = self.first_person_viewer_camera();
            let frame = first_person::playback_frame((*game).frame_count, frame_ms, camera)?;
            // A player who has left the game has no view to show or to follow.
            let view = (!first_person::recording_over(frame.track, frame.time))
                .then(|| frame.track.view_at(frame.time))
                .flatten();
            let followed = FollowedFrame { frame, view };
            if !followed.frame.follow_camera {
                return Some(followed);
            }
            let Some(view) = followed.view else {
                return Some(followed);
            };
            let Some(viewport) = view.viewport.filter(|v| v.zoom > 0.0) else {
                return Some(followed);
            };
            // Match the centers of the two cameras' views; the viewer's view may be a different
            // size or shape than the player's.
            let target = (self.get_render_target)(1);
            if target.is_null() {
                return Some(followed);
            }
            if followed.frame.reset_zoom {
                self.first_person_reset_zoom();
            }
            let Some(zoom) = self.first_person_zoom((*target).width) else {
                return Some(followed);
            };
            let viewer_w = (*target).width as f32 / zoom;
            let viewer_h = (*target).height as f32 / zoom;
            let (player_w, player_h) = player_view_size(&viewport);
            let x = (view.screen.0 + (player_w - viewer_w) / 2.0).max(0.0);
            let y = (view.screen.1 + (player_h - viewer_h) / 2.0).max(0.0);
            (self.move_screen)(x as u32, y as u32);
            first_person::camera_moved_to(self.first_person_viewer_camera());
            Some(followed)
        }
    }

    /// What to show of the followed player's building placement on the frame about to be drawn.
    ///
    /// The game shows a player their pylons' power fields while they place a Protoss building
    /// (also while the preview itself is hidden, their cursor being over the console), and while
    /// they have one of their finished pylons selected. A gas building's overlays on the map's
    /// geysers stay up for as long as it is being placed as well.
    pub(super) unsafe fn first_person_placement(
        &self,
        followed: Option<&FollowedFrame>,
    ) -> Option<FollowedPlacement> {
        unsafe {
            let followed = followed?;
            let frame = &followed.frame;
            if !frame.show_actions {
                return None;
            }
            let player = self
                .first_person_owner_slot(&frame.track.owner)
                .filter(|&player| player < 8)?;
            let view = followed.view?;
            let placing_protoss = view
                .placement
                .and_then(|placement| UnitId::optional(placement.building.unit_id as u32))
                .is_some_and(|building| building.primary_race() == Some(Race::Protoss));
            let pylon_selected = self.client_selection().iter().flatten().any(|unit| {
                unit.id() == unit::PYLON && unit.player() == player && unit.is_completed()
            });
            Some(FollowedPlacement {
                player,
                preview: shown_placement(&view),
                power_fields: placing_protoss || pylon_selected,
                geyser_overlay: view.placement.as_ref().and_then(geyser_overlay),
            })
        }
    }

    /// The recorded perspectives of the replay being watched as of the frame just drawn, with
    /// `followed` and the outlines of the players' views as they should be drawn over it, in
    /// render target pixels of `render_size`. `None` for a replay that recorded none.
    pub(super) unsafe fn first_person_frame(
        &self,
        followed: Option<FollowedFrame>,
        render_size: (u32, u32),
    ) -> Option<PerspectiveFrame> {
        unsafe {
            let recorded = self.first_person_recorded();
            if recorded.is_empty() {
                return None;
            }
            let projection = self.first_person_projection(render_size);
            let view =
                followed
                    .as_ref()
                    .zip(projection.as_ref())
                    .and_then(|(followed, projection)| {
                        let color = recorded.get(followed.track_index())?.color;
                        self.first_person_view(followed, color, projection)
                    });
            let outlines = match &projection {
                Some(projection) => {
                    self.first_person_outlines(followed.as_ref(), &recorded, projection)
                }
                None => Vec::new(),
            };
            first_person::set_perspective_drawn(view.is_some());
            Some(PerspectiveFrame {
                recorded,
                render_size,
                view,
                outlines,
            })
        }
    }

    /// How map positions land on the viewer's render target of `render_size` on the frame just
    /// drawn.
    unsafe fn first_person_projection(&self, render_size: (u32, u32)) -> Option<Projection> {
        unsafe {
            Some(Projection {
                camera: (
                    self.screen_x.resolve() as f32,
                    self.screen_y.resolve() as f32,
                ),
                zoom: self.first_person_zoom(render_size.0)?,
                render_size: (render_size.0 as f32, render_size.1.max(1) as f32),
            })
        }
    }

    /// The outlines to draw of the recorded players' views, `recorded` being the players in track
    /// order.
    ///
    /// Every player the viewer may know the view of (see [`may_outline_view`]) is outlined on the
    /// minimap, and the player whose perspective is shown is outlined over the game as well, where
    /// an outline of anyone else's view is in the way of what is being watched. Nobody is outlined
    /// while the viewer's camera is following a player's: theirs is the only view the viewer may
    /// know then, and it is the viewer's own, which the game outlines on the minimap already.
    /// Nobody is on the way to a frame the viewer sought to either.
    unsafe fn first_person_outlines(
        &self,
        followed: Option<&FollowedFrame>,
        recorded: &[RecordedPerspective],
        projection: &Projection,
    ) -> Vec<PlayerViewOutline> {
        unsafe {
            let game = self.game();
            let following = followed.is_some_and(|x| x.frame.follow_camera);
            if game.is_null() || self.first_person_seeking() || following {
                return Vec::new();
            }
            let time = match followed {
                Some(followed) => followed.frame.time,
                None => first_person::replay_time(
                    (*game).frame_count,
                    first_person::frame_ms(self.game_speed()),
                ),
            };
            let visions = self.replay_visions();
            let followed_index = followed.map(|x| x.track_index());
            let left_by_viewer = followed.is_some_and(|x| x.frame.camera_overridden);
            first_person::recorded_cameras(time)
                .into_iter()
                .enumerate()
                .filter(|&(index, _)| {
                    let player_id = recorded.get(index).and_then(|x| x.player_id);
                    may_outline_view(followed_index, index, player_id, &visions)
                })
                .filter_map(|(index, camera)| {
                    let camera = camera?;
                    let (width, height) = player_view_size(&camera.viewport);
                    let end = (camera.screen.0 + width, camera.screen.1 + height);
                    let shown = followed_index == Some(index);
                    let over_game = shown
                        .then(|| {
                            let on_screen =
                                (projection.world(camera.screen), projection.world(end));
                            ViewOverGame {
                                on_screen,
                                edges: projection.edges_in_view(on_screen),
                            }
                        })
                        .filter(|over_game| over_game.edges.any());
                    Some(PlayerViewOutline {
                        color: recorded.get(index).map_or(Color32::WHITE, |x| x.color),
                        on_map: (camera.screen, end),
                        over_game,
                        left_by_viewer: shown && left_by_viewer,
                    })
                })
                .collect()
        }
    }

    /// The recorded perspectives of the replay being watched, named and colored like their
    /// players.
    unsafe fn first_person_recorded(&self) -> Vec<RecordedPerspective> {
        unsafe {
            let tracks = first_person::replay_tracks();
            if tracks.is_empty() {
                return Vec::new();
            }
            let game = bw_dat::Game::from_ptr(self.game());
            let players = self.players();
            tracks
                .iter()
                .map(|track| {
                    let unique = self.first_person_owner_slot(&track.owner);
                    let player_id = unique.filter(|&i| i < 8);
                    let (name, color) = match unique {
                        Some(i) => {
                            let player = players.add(i as usize);
                            let name = bw::player_name(player).into_owned();
                            let color = bw::player_color(
                                game,
                                self.main_palette.resolve(),
                                self.use_rgb_colors.resolve(),
                                self.rgb_colors.resolve(),
                                i,
                            );
                            (name, Color32::from_rgb(color[0], color[1], color[2]))
                        }
                        None => (format!("Player {}", track.owner.storm_id), Color32::WHITE),
                    };
                    RecordedPerspective {
                        name,
                        color,
                        player_id,
                    }
                })
                .collect()
        }
    }

    /// The shown player's perspective as it should be drawn over the frame just drawn, with
    /// coordinates in the render target pixels `projection` maps to.
    unsafe fn first_person_view(
        &self,
        followed: &FollowedFrame,
        color: Color32,
        projection: &Projection,
    ) -> Option<FirstPersonView> {
        unsafe {
            let frame = &followed.frame;
            let view = followed.view?;
            let viewport = view.viewport.filter(|v| v.zoom > 0.0)?;

            let mut cursor = None;
            let mut hover = None;
            let mut drag_rect = None;
            if frame.show_actions {
                let visible = view.focused && !view.grab_panning;
                cursor = visible.then(|| projection.cursor(&view, &viewport));
                // A tile of the viewer's selection panel is the same unit's as the player's button
                // only while the viewer's selection is all of the player's: all of it could be
                // copied, and the viewer hasn't selected anything else since.
                let selected = self.client_selection();
                let selected = || selected.iter().flatten().map(|unit| **unit as usize);
                let same_selection = self
                    .first_person_mirrored_selection
                    .lock()
                    .as_ref()
                    .is_some_and(|x| {
                        x.copied.len() == x.units.len()
                            && selected().count() == x.copied.len()
                            && selected().all(|unit| x.copied.contains(&unit))
                    });
                hover = visible
                    .then(|| console_hover(&view))
                    .flatten()
                    .filter(|(kind, _)| match kind {
                        HoverKind::Minimap => true,
                        HoverKind::SelectionSlot(_) => same_selection,
                    });
                drag_rect = view.drag_start.map(|start| {
                    let start = (start.0 as f32, start.1 as f32);
                    (
                        projection.world(ui_to_world(&view, &viewport, start)),
                        projection.world(ui_to_world(&view, &viewport, view.cursor)),
                    )
                });
            }

            Some(FirstPersonView {
                color,
                cursor_scale: self.cursor_scale_factor.resolve(),
                game_zoom: self.zoom.resolve(),
                legacy_cursor_sizing: self.use_legacy_cursor_sizing.load(Ordering::Relaxed),
                cursor,
                hover,
                cursor_type: view.cursor_type,
                drag_rect,
            })
        }
    }

    /// Hides the viewer's cursor while it idles over a replay player's perspective, and shows it
    /// again once they use their mouse. Called each drawn frame.
    pub(super) unsafe fn first_person_update_viewer_cursor(&self) {
        unsafe {
            let Some(visibility) = &self.game_cursor_visibility else {
                return;
            };
            let hide = first_person::hide_viewer_cursor();
            if self.viewer_cursor_hidden.swap(hide, Ordering::Relaxed) == hide {
                return;
            }
            debug!(
                "{} the viewer's cursor",
                if hide { "Hiding" } else { "Showing" }
            );
            if hide {
                (visibility.hide)();
            } else if !first_person::viewer_middle_down() {
                // A grab pan the viewer started hides the cursor too, and shows it again when it
                // ends.
                (visibility.show)();
            }
        }
    }

    /// Gives the feedback the player got for the input `command` came from, once the command has
    /// run: what they heard (see [`first_person_reaction_sound`]) and what a click of theirs
    /// showed them.
    ///
    /// Must be called with the synced random number generator off, as the game has it when it
    /// gives a player their own feedback: none of it is part of the simulation, and it mustn't
    /// draw numbers the simulation would otherwise get. Nothing is given for commands run on the
    /// way to a frame the viewer sought to, which are never drawn.
    ///
    /// [`first_person_reaction_sound`]: Self::first_person_reaction_sound
    pub(super) unsafe fn first_person_command_feedback(
        &self,
        command: &[u8],
        storm_player: StormPlayerId,
    ) {
        unsafe {
            if !first_person::shows_actions_of(storm_player.0) || self.first_person_seeking() {
                return;
            }
            self.first_person_reaction_sound(command, storm_player);
            self.first_person_click_feedback(command);
        }
    }

    /// Shows what the player saw for a right click or targeted order of theirs: the clicked
    /// unit's selection circle blinks, or the order marker shows on the ground. Commands carry the
    /// click's position and target, so this comes from the command as it executes.
    unsafe fn first_person_click_feedback(&self, command: &[u8]) {
        unsafe {
            let Some(feedback) = &self.click_feedback else {
                return;
            };
            let read_u16 = |pos: usize| {
                command
                    .get(pos..pos + 2)
                    .map(|x| u16::from_le_bytes([x[0], x[1]]) as u32)
            };
            let read_u32 = |pos: usize| {
                command
                    .get(pos..pos + 4)
                    .map(|x| u32::from_le_bytes([x[0], x[1], x[2], x[3]]))
            };
            // Right click and targeted order: x, y, then the target's unique id, 16 bits in the
            // original commands and 32 in the extended ones.
            let target = match command.first() {
                Some(&RIGHT_CLICK | &TARGETED_ORDER) => read_u16(5),
                Some(&RIGHT_CLICK_EXTENDED | &TARGETED_ORDER_EXTENDED) => read_u32(5),
                _ => return,
            };
            let (Some(x), Some(y), Some(target)) = (read_u16(1), read_u16(3), target) else {
                return;
            };
            let unit = self
                .unit_array()
                .filter(|_| target != 0)
                .and_then(|units| units.get_by_unique_id(target));
            match unit {
                Some(unit) => {
                    let flash = Thiscall::<unsafe extern "C" fn(*mut c_void, u32)>::foreign(
                        feedback.set_selection_flash_timer.0 as usize,
                    );
                    flash.call2(*unit as *mut c_void, SELECTION_FLASH_TIMER);
                }
                None => {
                    let show = std::mem::transmute::<usize, unsafe extern "C" fn(i32, i32)>(
                        feedback.show_cursor_marker_at.0 as usize,
                    );
                    show(x as i32, y as i32);
                }
            }
        }
    }

    /// Makes the viewer's selection the shown player's whenever the player's selection changes,
    /// so the game shows it the way it shows the viewer's own: selection circles, status panel
    /// and wireframes. Between changes the viewer can select something else.
    ///
    /// `followed` is the perspective shown this drawn frame, if one is. Whenever none is, or its
    /// selection isn't shown, what was last copied is forgotten, so the player's selection is
    /// copied again when it next is shown even if it is the same units as before.
    ///
    /// The simulation's selection for a player can be one SC:R's status panel can't draw and
    /// crashes on (a drone that became a building stays in a group there), so only the part of
    /// it the panel can draw is copied, and it is copied again when that part changes. Units
    /// without a sprite, which nothing can draw, stay out as well.
    pub(super) unsafe fn first_person_mirror_selection(&self, followed: Option<&FollowedFrame>) {
        unsafe {
            let Some(followed) = followed.filter(|x| x.frame.show_actions) else {
                *self.first_person_mirrored_selection.lock() = None;
                return;
            };
            if self.selection.simulated_selections.is_none() {
                return;
            }
            let owner = &followed.frame.track.owner;
            let Some(unique) = self.first_person_owner_slot(owner).filter(|&x| x < 8) else {
                return;
            };
            let units = self.simulated_selection(unique);
            let with_sprite: Vec<*mut bw::Unit> = units
                .iter()
                .copied()
                .filter(|&x| !(*x).flingy.sprite.is_null())
                .collect();
            let drawable = fit_for_status_panel(&with_sprite, |&x| can_stay_in_group(x));
            let selection = MirroredSelection {
                track_index: followed.track_index(),
                restores: crate::replay_seek::restore_count(),
                units: units
                    .iter()
                    .map(|&x| (x as usize, (*x).minor_unique_index))
                    .collect(),
                copied: drawable.iter().map(|&x| x as usize).collect(),
            };
            {
                let mut mirrored = self.first_person_mirrored_selection.lock();
                if mirrored.as_ref() == Some(&selection) {
                    return;
                }
                *mirrored = Some(selection);
            }
            // Selecting runs the game's own selection code, which nothing of this is held across.
            self.engine_select(&drawable);
        }
    }
}

/// Maps map positions and the recording player's UI points onto the viewer's render target.
struct Projection {
    /// Top-left of the viewer's camera, in map pixels.
    camera: (f32, f32),
    /// Viewer's render target pixels per map pixel.
    zoom: f32,
    render_size: (f32, f32),
}

impl Projection {
    fn world(&self, (x, y): (f32, f32)) -> (f32, f32) {
        (
            (x - self.camera.0) * self.zoom,
            (y - self.camera.1) * self.zoom,
        )
    }

    /// Where the player's cursor goes on the viewer's screen: over the game view it points at the
    /// same map position, over UI it sits over the same part of the UI.
    fn cursor(&self, view: &View, viewport: &Viewport) -> (f32, f32) {
        match view.region {
            CursorRegion::Game => self.world(ui_to_world(view, viewport, view.cursor)),
            CursorRegion::Ui => {
                let player_width =
                    UI_HEIGHT * viewport.render_width as f32 / viewport.render_height.max(1) as f32;
                let viewer_width = UI_HEIGHT * self.render_size.0 / self.render_size.1;
                let x = anchor_ui_x(view.cursor.0, player_width, viewer_width);
                let scale = self.render_size.1 / UI_HEIGHT;
                (x * scale, view.cursor.1 * scale)
            }
        }
    }

    /// Which edges of a view with the corners `start` and `end` on the viewer's render target
    /// are far enough inside the viewer's own view, which is all of the render target, to be
    /// worth outlining. An edge along the viewer's own or beyond it is none of them, so a view
    /// covering all of the viewer's has none. A view off to one side has the edges facing away
    /// from the viewer's, which are never on screen.
    fn edges_in_view(&self, (start, end): ((f32, f32), (f32, f32))) -> ViewEdges {
        ViewEdges {
            left: start.0 >= VIEW_OUTLINE_MIN_DIFFERENCE,
            top: start.1 >= VIEW_OUTLINE_MIN_DIFFERENCE,
            right: end.0 <= self.render_size.0 - VIEW_OUTLINE_MIN_DIFFERENCE,
            bottom: end.1 <= self.render_size.1 - VIEW_OUTLINE_MIN_DIFFERENCE,
        }
    }
}

/// Size of the player's view in map pixels.
fn player_view_size(viewport: &Viewport) -> (f32, f32) {
    (
        viewport.render_width as f32 / viewport.zoom,
        viewport.render_height as f32 / viewport.zoom,
    )
}

/// The map position under a point of the recording player's UI space.
fn ui_to_world(view: &View, viewport: &Viewport, point: (f32, f32)) -> (f32, f32) {
    let map_per_ui = viewport.render_height as f32 / UI_HEIGHT / viewport.zoom;
    (
        view.screen.0 + point.0 * map_per_ui,
        view.screen.1 + point.1 * map_per_ui,
    )
}

/// Moves a UI x coordinate from a screen `from_width` UI units wide to one `to_width` wide,
/// keeping its distance from the edge that UI is laid out against: the minimap on the left, the
/// command card on the right, and the console's middle at the center.
fn anchor_ui_x(x: f32, from_width: f32, to_width: f32) -> f32 {
    if x < from_width / 3.0 {
        x
    } else if x > from_width * 2.0 / 3.0 {
        to_width - (from_width - x)
    } else {
        x + (to_width - from_width) / 2.0
    }
}

/// The console dialogs holding the pieces a track records the cursor being over.
#[derive(Copy, Clone, Debug)]
enum HoverPanel {
    Minimap,
    Status,
}

/// Which piece of the console a control of `panel` with id `id` is, if it is one a track records
/// the cursor being over.
fn console_hover_kind(panel: HoverPanel, id: i16) -> Option<HoverKind> {
    match panel {
        HoverPanel::Minimap => (id == MINIMAP_MAP_CONTROL).then_some(HoverKind::Minimap),
        HoverPanel::Status => SELECTION_SLOT_CONTROLS
            .contains(&id)
            .then(|| HoverKind::SelectionSlot((id - SELECTION_SLOT_CONTROLS.start()) as u8)),
    }
}

/// The first of `candidates` whose rect holds `cursor`, its edges included.
fn hover_target(
    cursor: (i16, i16),
    candidates: impl IntoIterator<Item = HoverTarget>,
) -> Option<HoverTarget> {
    let (x, y) = cursor;
    candidates.into_iter().find(|target| {
        let rect = target.rect;
        (rect.left..=rect.right).contains(&x) && (rect.top..=rect.bottom).contains(&y)
    })
}

/// Where `cursor` is in `rect`, as fractions (0..=1) of its width and height from its top-left
/// corner. `None` outside the rect, its edges included, and for a rect without width or height,
/// in which no place can be told from another.
fn hover_fraction(cursor: (f32, f32), rect: UiRect) -> Option<(f32, f32)> {
    let (left, top) = (rect.left as f32, rect.top as f32);
    let width = rect.right as f32 - left;
    let height = rect.bottom as f32 - top;
    if width <= 0.0 || height <= 0.0 {
        return None;
    }
    let fraction = ((cursor.0 - left) / width, (cursor.1 - top) / height);
    let inside = (0.0..=1.0).contains(&fraction.0) && (0.0..=1.0).contains(&fraction.1);
    inside.then_some(fraction)
}

/// The piece of the player's console the cursor of `view` is over, with where in it the cursor is
/// (see [`hover_fraction`]): only while the cursor is over UI and inside the piece's rect, which
/// the cursor between two ticks can be outside of while the latest hover event still names it.
fn console_hover(view: &View) -> Option<(HoverKind, (f32, f32))> {
    if view.region != CursorRegion::Ui {
        return None;
    }
    let target = view.hover?;
    Some((target.kind, hover_fraction(view.cursor, target.rect)?))
}

/// The building placement preview the game shows the player of `view`, which it hides while their
/// cursor is: off their game window, hidden by grab panning, or over the console.
fn shown_placement(view: &View) -> Option<Placement> {
    let shown = view.focused && !view.grab_panning && view.region == CursorRegion::Game;
    view.placement.filter(|_| shown)
}

fn clamp_i16(value: i32) -> i16 {
    value.clamp(i16::MIN as i32, i16::MAX as i32) as i16
}

#[cfg(test)]
mod test {
    use super::*;
    use crate::first_person::track::Footprint;

    #[test]
    fn a_view_is_outlined_only_for_a_viewer_who_may_know_where_it_is() {
        let visions = |show_entire_map, players| bw::ReplayVisions {
            show_entire_map,
            players,
        };
        // Following nobody: the players whose vision is on, or everyone with the entire map.
        let only_second = visions(false, 0b10);
        assert!(!may_outline_view(None, 0, Some(0), &only_second));
        assert!(may_outline_view(None, 1, Some(1), &only_second));
        let entire_map = visions(true, 0);
        assert!(may_outline_view(None, 0, Some(0), &entire_map));
        // One who isn't a player of the game is never outlined.
        assert!(!may_outline_view(None, 2, None, &visions(false, 0xff)));
        assert!(!may_outline_view(None, 2, None, &entire_map));
        // Following a player: theirs alone, whatever is shown, a teammate's vision included.
        let both = visions(true, 0b11);
        assert!(may_outline_view(Some(1), 1, Some(1), &both));
        assert!(!may_outline_view(Some(1), 0, Some(0), &both));
        assert!(!may_outline_view(Some(1), 2, None, &both));
    }

    #[test]
    fn anchor_ui_x_keeps_edge_distances() {
        // 16:9 recording (853 wide) shown on 4:3 (640 wide).
        assert_eq!(anchor_ui_x(100.0, 853.0, 640.0), 100.0);
        assert_eq!(anchor_ui_x(800.0, 853.0, 640.0), 587.0);
        assert_eq!(anchor_ui_x(426.5, 853.0, 640.0), 320.0);
        // Same width leaves every point where it was.
        for x in [0.0, 200.0, 400.0, 639.0] {
            assert_eq!(anchor_ui_x(x, 640.0, 640.0), x);
        }
    }

    #[test]
    fn a_views_edges_are_outlined_where_they_are_inside_the_viewers() {
        let projection = Projection {
            camera: (0.0, 0.0),
            zoom: 2.0,
            render_size: (1280.0, 960.0),
        };
        let edges = |left, top, right, bottom| ViewEdges {
            left,
            top,
            right,
            bottom,
        };
        let none = edges(false, false, false, false);
        // The viewer's own view, one a few pixels off it, and a wider one around it.
        let full = ((0.0, 0.0), (1280.0, 960.0));
        assert_eq!(projection.edges_in_view(full), none);
        assert!(!none.any());
        let nudged = ((-7.0, 7.0), (1273.0, 967.0));
        assert_eq!(projection.edges_in_view(nudged), none);
        let wider = ((-213.0, 0.0), (1493.0, 960.0));
        assert_eq!(projection.edges_in_view(wider), none);
        // A narrower one has its sides inside, a shorter one its top and bottom.
        let narrower = ((160.0, 0.0), (1120.0, 960.0));
        assert_eq!(
            projection.edges_in_view(narrower),
            edges(true, false, true, false)
        );
        let shorter = ((0.0, 120.0), (1280.0, 840.0));
        assert_eq!(
            projection.edges_in_view(shorter),
            edges(false, true, false, true)
        );
        // One the viewer has moved down and right of.
        let moved = ((-300.0, -200.0), (980.0, 760.0));
        assert_eq!(
            projection.edges_in_view(moved),
            edges(false, false, true, true)
        );
        // One wholly off the viewer's is still a view to show on the minimap.
        let away = ((2000.0, 0.0), (3280.0, 960.0));
        assert!(projection.edges_in_view(away).any());
    }

    #[test]
    fn ui_to_world_is_resolution_independent() {
        let view = View {
            cursor: (0.0, 0.0),
            screen: (1000.0, 2000.0),
            region: CursorRegion::Game,
            cursor_type: 0,
            viewport: None,
            focused: true,
            drag_start: None,
            grab_panning: false,
            hover: None,
            placement: None,
        };
        // Both show 854 map pixels across a 16:9 render target.
        let hd = Viewport {
            render_width: 1920,
            render_height: 1080,
            zoom: 1920.0 / 854.0,
        };
        let qhd = Viewport {
            render_width: 2560,
            render_height: 1440,
            zoom: 2560.0 / 854.0,
        };
        let point = (426.0, 240.0);
        let a = ui_to_world(&view, &hd, point);
        let b = ui_to_world(&view, &qhd, point);
        assert!((a.0 - b.0).abs() < 0.01 && (a.1 - b.1).abs() < 0.01);
        // The middle of the UI space is the middle of the 854 x 480 map pixel view.
        assert!((a.0 - 1427.0).abs() < 1.0, "{a:?}");
        assert!((a.1 - 2240.0).abs() < 1.0, "{a:?}");
    }

    fn rect(left: i16, top: i16, right: i16, bottom: i16) -> UiRect {
        UiRect {
            left,
            top,
            right,
            bottom,
        }
    }

    #[test]
    fn console_controls_name_their_pieces() {
        assert_eq!(
            console_hover_kind(HoverPanel::Minimap, MINIMAP_MAP_CONTROL),
            Some(HoverKind::Minimap)
        );
        assert_eq!(console_hover_kind(HoverPanel::Minimap, 33), None);
        assert_eq!(
            console_hover_kind(HoverPanel::Status, 33),
            Some(HoverKind::SelectionSlot(0))
        );
        assert_eq!(
            console_hover_kind(HoverPanel::Status, 44),
            Some(HoverKind::SelectionSlot(11))
        );
        for id in [MINIMAP_MAP_CONTROL, 32, 45] {
            assert_eq!(console_hover_kind(HoverPanel::Status, id), None, "{id}");
        }
    }

    #[test]
    fn the_cursor_is_over_the_first_target_holding_it_edges_included() {
        let minimap = HoverTarget {
            kind: HoverKind::Minimap,
            rect: rect(6, 348, 134, 476),
        };
        let slot = HoverTarget {
            kind: HoverKind::SelectionSlot(1),
            rect: rect(168, 433, 200, 466),
        };
        let targets = [minimap, slot];
        for corner in [(6, 348), (134, 348), (6, 476), (134, 476), (70, 400)] {
            assert_eq!(hover_target(corner, targets), Some(minimap), "{corner:?}");
        }
        for outside in [(5, 400), (135, 400), (70, 347), (70, 477), (150, 450)] {
            assert_eq!(hover_target(outside, targets), None, "{outside:?}");
        }
        assert_eq!(hover_target((200, 466), targets), Some(slot));
        assert_eq!(hover_target((70, 400), []), None);
        // Of two holding the cursor, the first.
        let over_minimap = HoverTarget {
            kind: HoverKind::SelectionSlot(0),
            ..minimap
        };
        assert_eq!(
            hover_target((70, 400), [minimap, over_minimap]),
            Some(minimap)
        );
    }

    #[test]
    fn hover_fraction_spans_the_rect_edges_included() {
        let minimap = rect(6, 348, 134, 476);
        assert_eq!(hover_fraction((6.0, 348.0), minimap), Some((0.0, 0.0)));
        assert_eq!(hover_fraction((134.0, 476.0), minimap), Some((1.0, 1.0)));
        assert_eq!(hover_fraction((70.0, 380.0), minimap), Some((0.5, 0.25)));
        for outside in [(5.9, 400.0), (134.1, 400.0), (70.0, 347.5), (70.0, 476.5)] {
            assert_eq!(hover_fraction(outside, minimap), None, "{outside:?}");
        }
        // Nothing to tell places apart by, whether the cursor is on it or not.
        for degenerate in [
            rect(10, 10, 10, 20),
            rect(10, 10, 20, 10),
            rect(10, 10, 9, 20),
        ] {
            assert_eq!(hover_fraction((10.0, 10.0), degenerate), None);
        }
    }

    fn command_center(tile: (i16, i16)) -> Footprint {
        Footprint {
            unit_id: 106,
            tile,
            width: 4,
            height: 3,
            blocked: 0b1000_0000_0101,
        }
    }

    #[test]
    fn a_placement_shows_while_the_cursor_is_shown_over_the_game() {
        let placement = Placement {
            building: command_center((10, 20)),
            addon_parent: None,
        };
        let view = View {
            cursor: (300.0, 200.0),
            screen: (0.0, 0.0),
            region: CursorRegion::Game,
            cursor_type: 0,
            viewport: None,
            focused: true,
            drag_start: None,
            grab_panning: false,
            hover: None,
            placement: Some(placement),
        };
        assert_eq!(shown_placement(&view), Some(placement));
        for hidden in [
            View {
                region: CursorRegion::Ui,
                ..view
            },
            View {
                focused: false,
                ..view
            },
            View {
                grab_panning: true,
                ..view
            },
            View {
                placement: None,
                ..view
            },
        ] {
            assert_eq!(shown_placement(&hidden), None);
        }
    }

    #[test]
    fn a_hover_counts_while_the_cursor_is_over_ui_inside_it() {
        let target = HoverTarget {
            kind: HoverKind::SelectionSlot(5),
            rect: rect(240, 433, 272, 466),
        };
        let view = View {
            cursor: (256.0, 449.5),
            screen: (0.0, 0.0),
            region: CursorRegion::Ui,
            cursor_type: 0,
            viewport: None,
            focused: true,
            drag_start: None,
            grab_panning: false,
            hover: Some(target),
            placement: None,
        };
        assert_eq!(console_hover(&view), Some((target.kind, (0.5, 0.5))));
        let game = View {
            region: CursorRegion::Game,
            ..view
        };
        assert_eq!(console_hover(&game), None);
        // Interpolated out of the rect before the event saying it left.
        let left = View {
            cursor: (280.0, 449.5),
            ..view
        };
        assert_eq!(console_hover(&left), None);
        let none = View {
            hover: None,
            ..view
        };
        assert_eq!(console_hover(&none), None);
    }
}
