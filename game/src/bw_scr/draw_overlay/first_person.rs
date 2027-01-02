//! Draws a replay player's cursor and keeps the vision shown in step with the perspective being
//! followed. Their selection and click feedback are shown by the game itself, and the controls for
//! choosing a perspective are the shell's.

use egui::{Color32, Id, LayerId, Order, Painter, Pos2, Rect, Stroke, TextureHandle, pos2, vec2};
use overlay_ui::observer::{PerspectiveChoice, PerspectiveView};

use crate::first_person;
use crate::first_person::track::HoverKind;

use super::{BwVars, MinimapMap, OverlayState};

/// A followed player's perspective for one drawn frame, in render target pixels.
#[derive(Clone)]
pub struct FirstPersonView {
    pub color: Color32,
    /// The game's cursor scale: its cursor graphics, made for a 1920 pixel tall window, are drawn
    /// this many window pixels per graphic pixel. It is the viewer's own cursor size setting where
    /// they have set one.
    pub cursor_scale: f32,
    /// How far the viewer's game view is zoomed in, 1.0 being the game's default. A cursor over
    /// the game is drawn this many times its size, as the game it points at is; one on the
    /// viewer's panels keeps its size, as they do.
    pub game_zoom: f32,
    /// Whether the viewer's game shrinks any cursor that comes out more than
    /// [`LEGACY_CURSOR_LIMIT`] pixels across to that size, as the game's own cursor sizing does.
    pub legacy_cursor_sizing: bool,
    /// The player's cursor, or `None` while it isn't on their game window (alt-tabbed, or outside
    /// the time their recording covers).
    pub cursor: Option<(f32, f32)>,
    /// While the cursor is shown over a piece of the player's console that the viewer has one of
    /// as well, which piece, and where in it the cursor is as fractions (0..=1) of its width and
    /// height from its top-left corner.
    pub hover: Option<(HoverKind, (f32, f32))>,
    pub cursor_type: u8,
    /// Corners of the selection box the player is dragging.
    pub drag_rect: Option<((f32, f32), (f32, f32))>,
}

/// The part of the map a recorded player has on screen, to be outlined in their color on the
/// minimap.
#[derive(Clone)]
pub struct PlayerViewOutline {
    pub color: Color32,
    /// Its corners on the map, in map pixels.
    pub on_map: ((f32, f32), (f32, f32)),
    /// Where it is outlined over the game as well. Only the view of the player whose perspective
    /// is shown ever is.
    pub over_game: Option<ViewOverGame>,
    /// Whether the viewer has moved their camera off this player's, which it otherwise follows.
    /// The outline shows the way back then, and is drawn whether or not the viewer has the
    /// players' cameras outlined.
    pub left_by_viewer: bool,
}

/// A player's view as it is outlined over the game.
#[derive(Copy, Clone)]
pub struct ViewOverGame {
    /// Its corners on the viewer's screen, in render target pixels.
    pub on_screen: ((f32, f32), (f32, f32)),
    /// Which of its edges are drawn.
    pub edges: ViewEdges,
}

/// Edges of a player's view outlined over the game.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct ViewEdges {
    pub left: bool,
    pub top: bool,
    pub right: bool,
    pub bottom: bool,
}

impl ViewEdges {
    pub const ALL: ViewEdges = ViewEdges {
        left: true,
        top: true,
        right: true,
        bottom: true,
    };

    pub fn any(self) -> bool {
        self.left || self.top || self.right || self.bottom
    }
}

/// One perspective the replay recorded.
#[derive(Clone)]
pub struct RecordedPerspective {
    pub name: String,
    pub color: Color32,
    /// The player's id in the game, if they are one of its 8 players.
    pub player_id: Option<u8>,
}

/// The recorded perspectives of the replay being watched, as of one drawn frame.
pub struct PerspectiveFrame {
    /// Every perspective the replay recorded, in track order. Never empty.
    pub recorded: Vec<RecordedPerspective>,
    /// The render target size the coordinates of `view` and `outlines` are in.
    pub render_size: (u32, u32),
    /// The followed perspective as it is drawn this frame.
    pub view: Option<FirstPersonView>,
    /// The players' views to outline this frame.
    pub outlines: Vec<PlayerViewOutline>,
}

impl PerspectiveFrame {
    /// What the shell's perspective controls show.
    pub(super) fn controls_view(&self) -> PerspectiveView {
        let status = first_person::perspective_status();
        PerspectiveView {
            choices: self
                .recorded
                .iter()
                .map(|perspective| PerspectiveChoice {
                    name: perspective.name.clone(),
                    color: perspective.color,
                })
                .collect(),
            shown: status.track,
            camera: status.show_camera,
            actions: status.show_actions,
            camera_returns: status.override_remaining,
        }
    }
}

impl OverlayState {
    /// Outlines the recorded players' views on the minimap, for a map `map_size` map pixels
    /// across, and over the game where they are to be, `render_size` being the render target size
    /// the outlines' screen coordinates are in and `panels` the rects of the overlay's panels,
    /// which an outline over the game is left out of. Only a view the viewer moved their camera
    /// off is outlined while they have the players' cameras turned off.
    pub(super) fn add_player_view_outlines(
        &self,
        outlines: &[PlayerViewOutline],
        render_size: (u32, u32),
        map_size: (u32, u32),
        panels: &[Rect],
        ctx: &egui::Context,
    ) {
        if render_size.0 == 0 || outlines.is_empty() {
            return;
        }
        let scale = self.screen_size.0 as f32 / render_size.0 as f32;
        let to_egui = |(x, y): (f32, f32)| pos2(x * scale, y * scale);
        // Under every panel, as the game's own outline of the viewer's view on the minimap is.
        let painter = ctx.layer_painter(LayerId::new(
            Order::Background,
            Id::new("player_view_outlines"),
        ));
        let minimap = self
            .minimap_place
            .and_then(|place| MinimapMap::shown_at(place, map_size.0, map_size.1));
        let all = self.shell.panel_prefs().player_cameras;
        for outline in outlines.iter().filter(|x| all || x.left_by_viewer) {
            if let Some(over_game) = outline.over_game {
                let (start, end) = over_game.on_screen;
                let rect = Rect::from_two_pos(to_egui(start), to_egui(end));
                let color = outline.color.gamma_multiply(VIEW_OUTLINE_ALPHA);
                for edge in view_edge_rects(rect, over_game.edges) {
                    for piece in self.outside_panels(edge, panels) {
                        painter.rect_filled(piece, 0.0, color);
                    }
                }
            }
            if let Some(minimap) = &minimap {
                let (start, end) = outline.on_map;
                painter.with_clip_rect(minimap.area).rect_stroke(
                    Rect::from_two_pos(minimap.screen_point(start), minimap.screen_point(end)),
                    0.0,
                    Stroke::new(1.0, outline.color),
                    egui::StrokeKind::Inside,
                );
            }
        }
    }

    /// Draws the followed player's perspective, `render_size` being the render target size the
    /// view's coordinates are in.
    ///
    /// A cursor over the player's minimap or over a unit of their selection is drawn at the same
    /// place of the viewer's minimap, for a map `map_size` map pixels across, or of the unit's tile
    /// among `selection_tiles` (the selection panel's grid, by unit), wherever the viewer has that
    /// on screen. The player's selection box is left out of `panels`, the rects of the overlay's
    /// panels.
    pub(super) fn add_first_person_view(
        &mut self,
        view: &FirstPersonView,
        render_size: (u32, u32),
        map_size: (u32, u32),
        selection_tiles: &[Rect],
        panels: &[Rect],
        ctx: &egui::Context,
    ) {
        if render_size.0 == 0 {
            return;
        }
        let scale = self.screen_size.0 as f32 / render_size.0 as f32;
        let to_egui = |(x, y): (f32, f32)| pos2(x * scale, y * scale);
        // Under every panel: the cursor is part of the game being watched, not of the controls
        // over it.
        let painter = ctx.layer_painter(LayerId::new(
            Order::Background,
            Id::new("first_person_view"),
        ));
        if let Some((start, end)) = view.drag_rect {
            let rect = Rect::from_two_pos(to_egui(start), to_egui(end));
            for edge in view_edge_rects(rect, ViewEdges::ALL) {
                for piece in self.outside_panels(edge, panels) {
                    painter.rect_filled(piece, 0.0, view.color);
                }
            }
        }

        let Some(cursor) = view.cursor else {
            self.first_person_held_slot = None;
            return;
        };
        let minimap = self
            .minimap_place
            .and_then(|place| MinimapMap::shown_at(place, map_size.0, map_size.1));
        let on_console = console_point(view.hover, minimap.as_ref(), selection_tiles);
        let on_console = HeldSlotCursor::hold(
            &mut self.first_person_held_slot,
            view.hover.map(|(kind, _)| kind),
            cursor,
            on_console,
            selection_tiles,
            self.start_time.elapsed().as_secs_f64(),
        );
        match on_console {
            Some(point) => {
                // Above the viewer's panels, which are Foreground areas, as the cursor points
                // into one of them.
                let painter = ctx.layer_painter(LayerId::new(
                    Order::Tooltip,
                    Id::new("first_person_console_cursor"),
                ));
                self.paint_first_person_cursor(&painter, view, point, 1.0, ctx);
            }
            None => {
                let point = to_egui(cursor);
                self.paint_first_person_cursor(&painter, view, point, view.game_zoom, ctx);
            }
        }
    }

    /// What of `rect`, a piece of something drawn over the game, isn't under one of `panels`
    /// (the rects of the overlay's panels) or the minimap.
    ///
    /// The overlay is drawn over everything of the game's, the minimap included, and its panels
    /// let what is under them show through. Something drawn as part of the game would otherwise
    /// run across both.
    fn outside_panels(&self, rect: Rect, panels: &[Rect]) -> Vec<Rect> {
        let minimap = self.minimap_place.map(|place| place.rect);
        rect_outside_all(rect, panels.iter().chain(&minimap).copied())
    }

    /// Paints the followed player's cursor with its hotspot at `point`, in overlay points, at
    /// `zoom` times its size.
    fn paint_first_person_cursor(
        &mut self,
        painter: &Painter,
        view: &FirstPersonView,
        point: Pos2,
        zoom: f32,
        ctx: &egui::Context,
    ) {
        let texture = self
            .first_person_cursors
            .get_or_insert_with(|| load_cursor_atlas(ctx))
            .id();
        let elapsed = self.start_time.elapsed().as_secs_f64();
        let sprite = CursorSprite::for_cursor_type(view.cursor_type, elapsed);
        // Each sprite is drawn at the size of the game's own cursor of its kind, so the player's
        // cursor is as big as the viewer's and follows the window size and the viewer's cursor
        // size setting the same way.
        let art_scale = sprite.art_scale(view.cursor_scale, view.legacy_cursor_sizing);
        let points_per_pixel = points_per_window_pixel(self.window_size, self.screen_size);
        let sprite_scale = art_scale / CURSOR_ATLAS_ART_SCALE * points_per_pixel * zoom;
        let size = CURSOR_CELL * sprite_scale;
        let top_left = point - sprite.hotspot() * sprite_scale;
        let rect = Rect::from_min_size(top_left, vec2(size, size));
        for layer in CursorLayer::ALL {
            let tint = match layer {
                CursorLayer::Body => view.color,
                CursorLayer::Under | CursorLayer::Over => Color32::WHITE,
            };
            painter.image(texture, rect, sprite.uv(layer), tint);
        }
    }

    /// What the shown perspective asks of the replay's vision this frame.
    ///
    /// Whose vision a player shares changes during a game (allies can stop sharing theirs), so
    /// the players are read anew every frame. A viewer who changes the vision by hand under a
    /// perspective keeps what they made it until another perspective is shown.
    pub(super) fn perspective_vision(
        &mut self,
        bw: &BwVars,
        recorded: &[RecordedPerspective],
    ) -> PerspectiveVision {
        let track = first_person::perspective_status().track;
        // Perspectives of players without an id in the game (observers) leave vision alone.
        let shown = track
            .and_then(|track| Some((track, recorded.get(track)?.player_id?)))
            .filter(|&(_, player_id)| player_id < 8);
        let Some((track, player_id)) = shown else {
            self.perspective_vision_kept = None;
            return PerspectiveVision::Off;
        };
        if self.out_state.viewer_changed_vision {
            self.perspective_vision_kept = Some(track);
        }
        if self.perspective_vision_kept == Some(track) {
            return PerspectiveVision::ViewersOwn;
        }
        self.perspective_vision_kept = None;
        PerspectiveVision::Player {
            player_id,
            sharing: unsafe { super::team_vision_mask(bw, player_id) },
        }
    }
}

/// How many overlay points a window pixel is, for an overlay `screen` points in size shown in the
/// middle of a window `window` pixels in size.
///
/// The overlay reaches across the window on one axis and may have bars on the other. The window's
/// size on the axis with bars counts them too, which makes that axis's ratio the smaller one.
fn points_per_window_pixel(window: (u32, u32), screen: (u32, u32)) -> f32 {
    let across = screen.0 as f32 / window.0.max(1) as f32;
    let down = screen.1 as f32 / window.1.max(1) as f32;
    across.max(down)
}

/// The parts of `rect` outside every one of `covers`.
fn rect_outside_all(rect: Rect, covers: impl Iterator<Item = Rect>) -> Vec<Rect> {
    covers.fold(vec![rect], |pieces, cover| {
        pieces
            .into_iter()
            .flat_map(|piece| rect_outside(piece, cover))
            .collect()
    })
}

/// The parts of `rect` outside `cover`: the ones above and below it, as wide as `rect`, and the
/// ones to its left and right between those.
fn rect_outside(rect: Rect, cover: Rect) -> impl Iterator<Item = Rect> {
    let covered = rect.intersect(cover);
    let pieces = if covered.is_positive() {
        [
            Rect::from_min_max(rect.min, pos2(rect.max.x, covered.min.y)),
            Rect::from_min_max(pos2(rect.min.x, covered.max.y), rect.max),
            Rect::from_min_max(pos2(rect.min.x, covered.min.y), covered.left_bottom()),
            Rect::from_min_max(covered.right_top(), pos2(rect.max.x, covered.max.y)),
        ]
    } else {
        [rect, Rect::NOTHING, Rect::NOTHING, Rect::NOTHING]
    };
    pieces.into_iter().filter(|piece| piece.is_positive())
}

/// The edges `edges` of an outline just inside `rect`, each as a rectangle one point thick. The
/// vertical ones stop short of a corner that a horizontal one covers, so that an outline that
/// isn't opaque is as strong at its corners as along its edges.
fn view_edge_rects(rect: Rect, edges: ViewEdges) -> impl Iterator<Item = Rect> {
    let Rect { min, max } = rect;
    let thickness = |drawn: bool| if drawn { 1.0 } else { 0.0 };
    let sides = Rect::from_min_max(
        pos2(min.x, min.y + thickness(edges.top)),
        pos2(max.x, max.y - thickness(edges.bottom)),
    );
    [
        (edges.top, Rect::from_min_max(min, pos2(max.x, min.y + 1.0))),
        (
            edges.bottom,
            Rect::from_min_max(pos2(min.x, max.y - 1.0), max),
        ),
        (
            edges.left,
            Rect::from_min_max(sides.min, pos2(min.x + 1.0, sides.max.y)),
        ),
        (
            edges.right,
            Rect::from_min_max(pos2(max.x - 1.0, sides.min.y), sides.max),
        ),
    ]
    .into_iter()
    .filter_map(|(drawn, rect)| drawn.then_some(rect))
}

/// How strongly a player's view is outlined over the game, where it frames what the viewer is
/// watching. On the minimap, where it is a few pixels across, it is outlined at full strength.
const VIEW_OUTLINE_ALPHA: f32 = 0.6;

/// How long a cursor stays on a selection tile once the player's button under it is gone.
const SLOT_HOLD_SECONDS: f64 = 0.3;

/// The tile of the viewer's selection panel the followed player's cursor was last drawn on.
///
/// A player who clicks a unit's button to pick it out of their selection sees the buttons go at
/// once, while the viewer's selection follows with the command a few frames later. A cursor that
/// went by the player's buttons alone would jump off a panel that hasn't changed yet, so it stays
/// where it was on the tile until the panel catches up, the player moves it, or
/// [`SLOT_HOLD_SECONDS`] pass.
pub(super) struct HeldSlotCursor {
    slot: u8,
    /// The player's cursor, in render target pixels, when it was last drawn on the tile.
    cursor: (f32, f32),
    point: Pos2,
    /// When the player's cursor stopped being over the button, in seconds on the caller's clock.
    left_at: Option<f64>,
}

impl HeldSlotCursor {
    /// Where to draw a cursor on the viewer's panels this frame, given where its `hover` puts it
    /// (`on_console`, see [`console_point`]): that place, or the tile it is held on. Keeps `held`
    /// up to date.
    fn hold(
        held: &mut Option<HeldSlotCursor>,
        hover: Option<HoverKind>,
        cursor: (f32, f32),
        on_console: Option<Pos2>,
        selection_tiles: &[Rect],
        now: f64,
    ) -> Option<Pos2> {
        match (on_console, hover) {
            (Some(point), Some(HoverKind::SelectionSlot(slot))) => {
                *held = Some(HeldSlotCursor {
                    slot,
                    cursor,
                    point,
                    left_at: None,
                });
                return Some(point);
            }
            (Some(_), _) => {
                *held = None;
                return on_console;
            }
            (None, _) => {}
        }
        let hold = held.as_mut()?;
        let left_at = *hold.left_at.get_or_insert(now);
        let unmoved =
            (cursor.0 - hold.cursor.0).abs() <= 1.0 && (cursor.1 - hold.cursor.1).abs() <= 1.0;
        let tile_shown = selection_tiles
            .get(hold.slot as usize)
            .is_some_and(|tile| tile.contains(hold.point));
        if hover.is_none() && unmoved && tile_shown && now - left_at < SLOT_HOLD_SECONDS {
            Some(hold.point)
        } else {
            *held = None;
            None
        }
    }
}

/// Where on the viewer's screen, in overlay points, a cursor `hover`ing over a piece of the
/// player's console goes: the same place of the viewer's `minimap`, or of the unit's tile among
/// `selection_tiles`. `None` when the viewer has no such piece on screen.
fn console_point(
    hover: Option<(HoverKind, (f32, f32))>,
    minimap: Option<&MinimapMap>,
    selection_tiles: &[Rect],
) -> Option<Pos2> {
    let (kind, (x, y)) = hover?;
    let rect = match kind {
        HoverKind::Minimap => minimap?.area,
        HoverKind::SelectionSlot(index) => *selection_tiles.get(index as usize)?,
    };
    Some(rect.min + vec2(x * rect.width(), y * rect.height()))
}

/// What the shown perspective asks of a replay's vision.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum PerspectiveVision {
    /// No perspective with a vision of its own is shown, so the viewer's own choice is.
    Off,
    /// The game is shown the way a player saw it: through their vision and that of `sharing`,
    /// the players sharing vision with them, a bit per player.
    Player { player_id: u8, sharing: u8 },
    /// A perspective is shown, but the viewer has changed the vision by hand under it, and what
    /// they made it is theirs to keep.
    ViewersOwn,
}

/// The cursors drawn for the shown player, generated by `images/first-person-cursors.py`: a grid
/// of cells `CURSOR_CELL` pixels square, each sprite three consecutive cells (one per
/// [`CursorLayer`]).
static CURSOR_ATLAS: &[u8] = include_bytes!("images/first-person-cursors.png");
const CURSOR_ATLAS_COLUMNS: usize = 12;
const CURSOR_CELL: f32 = 128.0;
/// Atlas pixels per pixel of the game's cursor art, which the sprites are sized against: each
/// covers about what the game's own cursor of its kind does.
const CURSOR_ATLAS_ART_SCALE: f32 = 0.75;
/// Where an arrow sprite's tip is in its cell, in atlas pixels. Every other sprite points with
/// its cell's center.
const CURSOR_ARROW_TIP: f32 = 8.0;
/// The size the game's own sizing keeps cursors within, in window pixels: a cursor whose longer
/// side comes out longer is shrunk to it.
const LEGACY_CURSOR_LIMIT: f32 = 64.0;
/// Frames of the hover cursor's rotating arcs, and how long each shows.
const HOVER_FRAMES: usize = 12;
const HOVER_FRAME_SECS: f64 = 0.1;

fn load_cursor_atlas(ctx: &egui::Context) -> TextureHandle {
    let image = match image::load_from_memory(CURSOR_ATLAS) {
        Ok(image) => image.to_rgba8(),
        Err(e) => {
            error!("Couldn't decode the first-person cursor atlas: {e}");
            image::RgbaImage::new(1, 1)
        }
    };
    let size = [image.width() as usize, image.height() as usize];
    let image = egui::ColorImage::from_rgba_unmultiplied(size, image.as_raw());
    ctx.load_texture("first_person_cursors", image, egui::TextureOptions::LINEAR)
}

/// The layers each cursor sprite is drawn in, bottom to top.
#[derive(Copy, Clone)]
enum CursorLayer {
    /// The dark outline.
    Under,
    /// Shapes tinted to the player's color.
    Body,
    /// Highlights, and colors that mean something (green, yellow and red for the player's own,
    /// neutral and enemy units), which aren't tinted.
    Over,
}

impl CursorLayer {
    const ALL: [CursorLayer; 3] = [CursorLayer::Under, CursorLayer::Body, CursorLayer::Over];
}

/// A sprite of the cursor atlas, by its position in the generator's order.
#[derive(Copy, Clone)]
struct CursorSprite(usize);

impl CursorSprite {
    const ARROW: usize = 0;
    const ILLEGAL: usize = 1;
    const TARGET: usize = 2;
    const HOVER: usize = 5;
    const DRAG: usize = Self::HOVER + 3 * HOVER_FRAMES;
    const SCROLL: usize = Self::DRAG + 1;

    /// The sprite showing a game cursor type (see `BwCursorType`), `elapsed_secs` into the hover
    /// animation.
    fn for_cursor_type(cursor_type: u8, elapsed_secs: f64) -> CursorSprite {
        // Relations in the order the atlas has them: own, neutral, enemy.
        let hover_frame = (elapsed_secs / HOVER_FRAME_SECS) as usize % HOVER_FRAMES;
        let hover = |relation: usize| Self::HOVER + relation * HOVER_FRAMES + hover_frame;
        CursorSprite(match cursor_type {
            1 => Self::ILLEGAL,
            4 => Self::TARGET,
            2 | 5 => Self::TARGET + 1,
            3 => Self::TARGET + 2,
            6 => hover(0),
            8 => hover(1),
            7 => hover(2),
            9 => Self::DRAG,
            11..=18 => Self::SCROLL + (cursor_type - 11) as usize,
            _ => Self::ARROW,
        })
    }

    /// Where the cursor points, from the sprite's top-left, in atlas pixels.
    fn hotspot(self) -> egui::Vec2 {
        match self.0 {
            Self::ARROW | Self::ILLEGAL => vec2(CURSOR_ARROW_TIP, CURSOR_ARROW_TIP),
            _ => vec2(CURSOR_CELL / 2.0, CURSOR_CELL / 2.0),
        }
    }

    /// Window pixels per pixel of the game's cursor art that the game draws its own cursor of
    /// this sprite's kind at: `cursor_scale`, less whatever `legacy_sizing` takes to keep the
    /// cursor within [`LEGACY_CURSOR_LIMIT`].
    fn art_scale(self, cursor_scale: f32, legacy_sizing: bool) -> f32 {
        if legacy_sizing {
            cursor_scale.min(LEGACY_CURSOR_LIMIT / self.game_art_extent())
        } else {
            cursor_scale
        }
    }

    /// The longer side of the game's own cursor of this sprite's kind, in pixels of its art.
    fn game_art_extent(self) -> f32 {
        match self.0 {
            Self::ARROW => 80.0,
            Self::ILLEGAL => 114.0,
            Self::TARGET..Self::HOVER => 108.0,
            Self::HOVER..Self::DRAG => 164.0,
            Self::DRAG => 88.0,
            // Up, right, down and left are the even ones, and longer than the diagonals.
            scroll if (scroll - Self::SCROLL).is_multiple_of(2) => 142.0,
            _ => 104.0,
        }
    }

    fn uv(self, layer: CursorLayer) -> Rect {
        let cell = self.0 * 3 + layer as usize;
        let rows = (CURSOR_SPRITE_COUNT * 3).div_ceil(CURSOR_ATLAS_COLUMNS);
        let (w, h) = (1.0 / CURSOR_ATLAS_COLUMNS as f32, 1.0 / rows as f32);
        let x = (cell % CURSOR_ATLAS_COLUMNS) as f32 * w;
        let y = (cell / CURSOR_ATLAS_COLUMNS) as f32 * h;
        Rect::from_min_size(pos2(x, y), vec2(w, h))
    }
}

/// Sprites in the atlas: arrow, illegal, three targets, three hover animations, drag and eight
/// scroll directions.
const CURSOR_SPRITE_COUNT: usize = CursorSprite::SCROLL + 8;

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn what_is_drawn_over_the_game_is_left_out_of_the_panels() {
        let rect = |left: f32, top: f32, right: f32, bottom: f32| {
            Rect::from_min_max(pos2(left, top), pos2(right, bottom))
        };
        // The bottom edge of an outline, with a panel standing on its left end, one in its
        // middle and one that only touches it.
        let edge = rect(0.0, 99.0, 400.0, 100.0);
        let panels = [
            rect(0.0, 60.0, 100.0, 120.0),
            rect(200.0, 90.0, 250.0, 110.0),
            rect(300.0, 100.0, 350.0, 120.0),
        ];
        assert_eq!(
            rect_outside_all(edge, panels.into_iter()),
            vec![
                rect(100.0, 99.0, 200.0, 100.0),
                rect(250.0, 99.0, 400.0, 100.0)
            ],
        );
        // A side edge loses what a panel covers of it, and all of it under a panel it is inside.
        let side = rect(50.0, 0.0, 51.0, 100.0);
        assert_eq!(
            rect_outside_all(side, panels.into_iter()),
            vec![rect(50.0, 0.0, 51.0, 60.0)],
        );
        assert_eq!(
            rect_outside_all(side, [rect(0.0, 0.0, 60.0, 100.0)].into_iter()),
            vec![]
        );
        assert_eq!(rect_outside_all(side, [].into_iter()), vec![side]);
    }

    #[test]
    fn cursor_atlas_matches_sprite_layout() {
        let atlas = image::load_from_memory(CURSOR_ATLAS).unwrap();
        let cell = CURSOR_CELL as u32;
        let rows = (CURSOR_SPRITE_COUNT * 3).div_ceil(CURSOR_ATLAS_COLUMNS) as u32;
        assert_eq!(atlas.width(), CURSOR_ATLAS_COLUMNS as u32 * cell);
        assert_eq!(atlas.height(), rows * cell);
    }

    #[test]
    fn legacy_sizing_shrinks_only_the_cursors_past_its_limit() {
        let arrow = CursorSprite(CursorSprite::ARROW);
        let hover = CursorSprite(CursorSprite::HOVER + 3);
        let scroll_up = CursorSprite(CursorSprite::SCROLL);
        let scroll_up_right = CursorSprite(CursorSprite::SCROLL + 1);
        // At this scale the arrow comes out 37.5 pixels long, the hover cursor 77 across.
        let scale = 0.46875;
        assert_eq!(arrow.art_scale(scale, true), scale);
        assert_eq!(hover.art_scale(scale, true), 64.0 / 164.0);
        assert_eq!(hover.art_scale(scale, false), scale);
        // Every cursor is past the limit at full size, each by its own measure.
        assert_eq!(arrow.art_scale(1.0, true), 64.0 / 80.0);
        assert_eq!(scroll_up.art_scale(1.0, true), 64.0 / 142.0);
        assert_eq!(scroll_up_right.art_scale(1.0, true), 64.0 / 104.0);
        assert_eq!(arrow.art_scale(1.0, false), 1.0);
    }

    #[test]
    fn a_console_cursor_goes_to_the_same_place_of_the_viewers_piece() {
        let minimap = MinimapMap {
            area: Rect::from_min_max(pos2(10.0, 700.0), pos2(210.0, 800.0)),
            map_width: 4096,
            map_height: 2048,
        };
        let tiles: Vec<Rect> = (0..3)
            .map(|i| Rect::from_min_size(pos2(1000.0 + i as f32 * 55.0, 900.0), vec2(47.0, 47.0)))
            .collect();
        let over = |kind, fraction| Some((kind, fraction));

        assert_eq!(
            console_point(
                over(HoverKind::Minimap, (0.5, 0.25)),
                Some(&minimap),
                &tiles
            ),
            Some(pos2(110.0, 725.0))
        );
        assert_eq!(
            console_point(over(HoverKind::Minimap, (1.0, 1.0)), Some(&minimap), &[]),
            Some(pos2(210.0, 800.0))
        );
        assert_eq!(
            console_point(over(HoverKind::SelectionSlot(2), (0.0, 1.0)), None, &tiles),
            Some(pos2(1110.0, 947.0))
        );
        // Nothing of the viewer's to put it on.
        assert_eq!(
            console_point(over(HoverKind::Minimap, (0.5, 0.5)), None, &tiles),
            None
        );
        assert_eq!(
            console_point(
                over(HoverKind::SelectionSlot(3), (0.5, 0.5)),
                Some(&minimap),
                &tiles
            ),
            None
        );
        assert_eq!(console_point(None, Some(&minimap), &tiles), None);
    }

    #[test]
    fn a_cursor_stays_on_its_tile_until_the_viewers_panel_catches_up() {
        let tiles: Vec<Rect> = (0..3)
            .map(|i| Rect::from_min_size(pos2(1000.0 + i as f32 * 55.0, 900.0), vec2(47.0, 47.0)))
            .collect();
        let on_tile = pos2(1075.0, 920.0);
        let slot = Some(HoverKind::SelectionSlot(1));
        let cursor = (400.0, 850.0);
        let held_on_tile = || {
            let mut held = None;
            assert_eq!(
                HeldSlotCursor::hold(&mut held, slot, cursor, Some(on_tile), &tiles, 10.0),
                Some(on_tile)
            );
            held
        };

        // The player's buttons are gone, the viewer's tiles are not yet.
        let mut held = held_on_tile();
        for now in [10.05, 10.2] {
            assert_eq!(
                HeldSlotCursor::hold(&mut held, None, cursor, None, &tiles, now),
                Some(on_tile)
            );
        }
        // Not for long.
        assert_eq!(
            HeldSlotCursor::hold(&mut held, None, cursor, None, &tiles, 10.4),
            None
        );
        assert!(held.is_none());

        // The viewer's panel caught up.
        let mut held = held_on_tile();
        assert_eq!(
            HeldSlotCursor::hold(&mut held, None, cursor, None, &[], 10.05),
            None
        );
        // The player moved the cursor away.
        let mut held = held_on_tile();
        assert_eq!(
            HeldSlotCursor::hold(&mut held, None, (430.0, 850.0), None, &tiles, 10.05),
            None
        );
        // The cursor is over another piece that the viewer has none of.
        let mut held = held_on_tile();
        let minimap = Some(HoverKind::Minimap);
        assert_eq!(
            HeldSlotCursor::hold(&mut held, minimap, cursor, None, &tiles, 10.05),
            None
        );
        // On the minimap nothing is held.
        let mut held = held_on_tile();
        let on_minimap = pos2(50.0, 800.0);
        assert_eq!(
            HeldSlotCursor::hold(&mut held, minimap, cursor, Some(on_minimap), &tiles, 10.05),
            Some(on_minimap)
        );
        assert!(held.is_none());
    }

    #[test]
    fn a_window_pixel_is_as_many_points_with_bars_on_either_axis() {
        let close = |a: f32, b: f32| (a - b).abs() < 0.001;
        // No bars.
        assert!(close(
            points_per_window_pixel((1280, 960), (1600, 1200)),
            1.25
        ));
        // 4:3 in a 16:9 window: bars at the sides.
        assert!(close(
            points_per_window_pixel((1920, 1080), (1600, 1200)),
            1200.0 / 1080.0
        ));
        // 4:3 in a 5:4 window: bars above and below.
        assert!(close(
            points_per_window_pixel((1280, 1024), (1600, 1200)),
            1.25
        ));
    }
}
