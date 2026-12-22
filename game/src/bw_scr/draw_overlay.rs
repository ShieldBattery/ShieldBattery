use std::borrow::Cow;
use std::mem;
use std::path::Path;
use std::ptr::NonNull;
use std::sync::Arc;
use std::time::{Duration, Instant};

use bw_dat::Unit;
use bw_dat::dialog::{Control, Dialog};
use egui::{Color32, Event, Key, PointerButton, Pos2, Rect, Slider, pos2};
use overlay_ui::end_card::EndCardView;
use overlay_ui::net_quality::NetQualityView;
use overlay_ui::observer::{MatchupPlayerView, MatchupView};
use overlay_ui::options::{OptionsLists, OptionsView, SettingChange};
use overlay_ui::playback_controls::{
    self, PlaybackView, PractiseFailure, PractiseState, PractiseUnavailable, PractiseView,
};
use overlay_ui::sandbox::SandboxCommand;
use overlay_ui::shell::{
    DisconnectSurface, FrameOutput, HostFrame, InputCapture, Intent, ModalId, Mode, NativeDialog,
    PanelPrefs, PauseControl, PractiseAsk, Shell, Views, hotkeys,
};
use parking_lot::Mutex;
use rally_point_client::proto::ids::SlotId;
use winapi::shared::windef::{HWND, POINT};

use crate::app_messages::GameSetupInfo;
use crate::bw;
use crate::bw::apm_stats::ApmStats;
use crate::bw_scr::chat::ChatManager;
use crate::bw_scr::dialog_hook::ReplacedDialogState;
use crate::bw_scr::game_stats::{self, GameStats};
use crate::bw_scr::replay_playback::{PlaybackState, ReplayCommand};
use crate::bw_scr::scr;
use crate::bw_scr::stat_txt::StatTxt;
use crate::bw_scr::{
    BwCursorType, DialogList, console, dialog_hook, hotkey_presses, sandbox_practise,
};
use crate::first_person::track::MouseButton;
use crate::game_thread;
use crate::netcode_v2::{self, DisconnectStatus, LoadingConnectivity, NetStatsStatus};

pub use self::alliances::AllianceRules;
use self::alliances::AlliancesState;
use self::chat_history::ChatHistoryCache;
use self::production::ProductionState;
use self::stats::ObserverViewCache;

pub use self::first_person::{
    FirstPersonView, PerspectiveFrame, PerspectiveVision, PlayerViewOutline, RecordedPerspective,
    ViewEdges, ViewOverGame,
};

// The overlay's fonts, colours, and disconnect presentation live in the host-compilable `overlay-ui`
// crate; re-exported here so the DLL's other overlays keep referring to them by the same paths.
pub use overlay_ui::{colors, fonts};

mod alliances;
mod chat_history;
mod disconnect;
mod end_card;
mod first_person;
mod loading_screen;
mod netstat;
pub mod options;
mod production;
mod resource_icons;
mod sandbox_controls;
mod stats;
mod text_input;
mod wireframe;

pub use self::wireframe::WireframeRemap;

pub struct OverlayState {
    ctx: egui::Context,
    start_time: Instant,
    /// Enables / disables UI interaction during OverlayState::step.
    /// Based on what BW dialogs are visible.
    ui_active: bool,
    ui_rects: Vec<UiRect>,
    events: Vec<Event>,
    production: ProductionState,
    /// The host-agnostic policy layer: which surfaces are up, which of them is modal, and what the
    /// game is allowed to see of the player's input.
    shell: Shell,
    /// What the last [`step`](Self::step) decided the game may see of the input arriving now.
    /// [`window_proc`](Self::window_proc) runs between frames, so it reads this rather than deciding
    /// for itself.
    capture: InputCapture,
    /// Where the replaced native dialogs stood when the shell was last told, so it hears about a
    /// spawn or a delete exactly once.
    native_dialogs_seen: [ReplacedDialogState; NativeDialog::ALL.len()],
    /// The minimap dialog's rect, in BW's dialog coordinates, as last logged.
    logged_minimap_area: Option<(i16, i16, i16, i16)>,
    /// Where the minimap is on screen, as the last frame found it.
    minimap_place: Option<MinimapPlace>,
    /// The chat log the last frame handed the shell, kept only while its modal is on screen.
    chat_history: Option<ChatHistoryCache>,
    /// The observer panels the last frame handed the shell, kept while the client is watching.
    observer_view: Option<ObserverViewCache>,
    /// What the alliances screen keeps between frames.
    alliances: AlliancesState,
    /// The game's own resource icons, once read.
    resource_icons: Option<resource_icons::LoadedResourceIcons>,
    /// How much of the screen's height the band the minimap stands in takes, from the screen's
    /// bottom edge to the minimap's top, as last seen. Kept while the minimap is hidden: the other
    /// bottom panels still stand in that band.
    bottom_band_share: f32,
    /// What the end-of-game card reports, read once as the card comes up and kept while it is on
    /// the stack: it is about the game as it was decided, and the numbers behind it keep moving for
    /// as long as the player keeps playing.
    end_card: Option<EndCardView>,
    out_state: OutState,
    window_size: (u32, u32),
    /// If (and only if) a mouse button down event was captured,
    /// capture the up event as well.
    captured_mouse_down: [bool; 2],
    /// Whether the overlay took a click made with Alt and Shift held since Alt last went down. Such
    /// a click picks with the on-screen count, and Windows would otherwise take the Alt+Shift let go
    /// after it for a request to switch keyboard layouts.
    vetoes_layout_switch: bool,
    /// Per mouse button, whether the last press was delivered to BW (neither captured by the
    /// overlay nor swallowed by the disconnect block), so its release is delivered too. BW must
    /// see every release of a press it saw — otherwise it is left mid-drag-select with no way to
    /// finish — and must never see a release without its press, which can shift BW's dialog focus
    /// (off an open chat box, for one). Indexed like [`mouse_down`](Self::mouse_down).
    bw_mouse_down: [bool; 2],
    /// Per virtual key, whether its last press was delivered to BW, so its release is delivered too
    /// whatever has the keyboard by then. BW keeps its own record of which keys are down, which
    /// only a release (or the window losing focus) clears: a modifier whose release it never saw
    /// stays held for it, and an Alt it thinks is down turns every minimap click into a ping and
    /// takes every letter key, a Ctrl selects every unit of a kind with one click.
    bw_keys_down: [bool; 256],
    /// Keep track if mouse button is down even when it wasn't started on
    /// top of overlay rects.
    mouse_down: [bool; 2],
    /// Size told to egui. Currently render target size which seems to
    /// be always for 1080x1920 window (Width depends on SD/HD though)
    screen_size: (u32, u32),
    /// Winapi coords, egui coords
    last_mouse_pos: ((i16, i16), Pos2),
    /// The part of the map on screen as of the last frame, in a sandbox game.
    sandbox_map_view: Option<MapView>,
    /// Where and when the game took the last primary press, in a sandbox game.
    sandbox_last_press: Option<(Pos2, Instant)>,
    /// Whether SC:R's mouse scaling is on, which changes where a window position is in the game.
    mouse_scaling: bool,
    replay_ui_values: ReplayUiValues,
    player_vision_was_auto_disabled: [bool; 8],
    replay_start_handled: bool,
    /// Whether the replay's request to start spoiler-free has been looked at. Latches once the
    /// game's setup is known, so it is applied at most once and never over a later reveal.
    spoiler_free_launch_applied: bool,
    draw_layer: u16,
    dialog_debug_inspect_children: bool,
    was_loading: bool,
    /// When this client's own relay link was first reported down, so the self-notice can say how
    /// long it has been. The turn state reports only that the link is down, and a clock started
    /// from the first frame that says so is the same clock either way.
    self_link_lost_since: Option<Instant>,
    /// The observer panels as last saved, so a change is saved once rather than every frame.
    saved_observer_panels: Option<PanelPrefs>,
    /// The frame the overlay last asked a replay to seek to, which a look at a place belongs to.
    last_requested_seek: Option<u32>,
    /// A place to center the view on once the replay reaches the frame a seek asked for.
    pending_look_at: Option<PendingLookAt>,
    /// The last number-key group recalled, and when, so a second press can center on it.
    last_group_recall: Option<(u8, u8, Instant)>,
    /// Whether the "Debug" window is drawn: in debug builds, unless `SB_HIDE_DEBUG_UI=1` asks for
    /// screenshots without it.
    show_debug_ui: bool,
    /// The scan codes of the keys held down whose press the shell took. The rest of each keystroke
    /// (its character and its release) is kept from the game too: SC:R acts on some keys from their
    /// character, so a number key recalls the game's own group on top of the one the shell
    /// selected unless the character is swallowed with the press.
    shell_held_keys: Vec<u16>,
    /// The perspective, as an index of the replay's tracks, that the viewer changed the vision by
    /// hand under. Its player's vision stays out of the way for as long as it is the one shown.
    perspective_vision_kept: Option<usize>,
    /// The cursor sprites drawn for a replay player, loaded the first time one is drawn.
    first_person_cursors: Option<egui::TextureHandle>,
    /// The selection tile the followed player's cursor was last drawn on; see
    /// [`first_person::HeldSlotCursor`].
    first_person_held_slot: Option<first_person::HeldSlotCursor>,
    /// The text typed into the overlay's fields: characters and input method compositions.
    text_input: text_input::TextInput,
    /// Where the text cursor of the overlay field that has the keyboard is, in the window's client
    /// area, as the last frame left it: the input method lists its candidates there.
    ime_cursor: Option<(i32, i32)>,
    /// [`ime_cursor`](Self::ime_cursor) as the window was last told it.
    ime_cursor_applied: Option<(i32, i32)>,
}

/// Which physical key a key or character message is about, extended keys apart from the rest.
fn message_scan_code(lparam: isize) -> u16 {
    ((lparam >> 16) & 0x1ff) as u16
}

/// A look at a place that waits for a seek to land: centered before it, the view would be moved
/// for a game the seek is about to replace.
struct PendingLookAt {
    frame: u32,
    point: overlay_ui::observer::MapPoint,
    asked: Instant,
}

/// How far past a seek's frame the replay may already be when the look waiting on it is let out:
/// a seek lands on its frame and the game runs on, and the draw that sees it may come a few frames
/// later.
const LOOK_AT_WINDOW_FRAMES: u32 = 72;

/// How long a look waits for its seek to land before it is given up, for a seek the game refused or
/// one another seek replaced.
const LOOK_AT_TIMEOUT: Duration = Duration::from_secs(5);

struct UiRect {
    area: Rect,
    /// Whether the wheel turned over it is the overlay's rather than the game's.
    capture_mouse_scroll: bool,
}

/// The mouse button a window message is of, with its index in the overlay's records of the buttons
/// held, and whether it says the button went down; `None` for any other message.
///
/// The second press of a double click comes as a message of its own in place of the press, to a
/// window whose class asks for it, and is a press like any other to the overlay: two quick clicks on
/// one of its controls are two clicks.
fn button_change(msg: u32) -> Option<(PointerButton, usize, bool)> {
    use winapi::um::winuser::*;
    match msg {
        WM_LBUTTONDOWN | WM_LBUTTONDBLCLK => Some((PointerButton::Primary, 0, true)),
        WM_LBUTTONUP => Some((PointerButton::Primary, 0, false)),
        WM_RBUTTONDOWN | WM_RBUTTONDBLCLK => Some((PointerButton::Secondary, 1, true)),
        WM_RBUTTONUP => Some((PointerButton::Secondary, 1, false)),
        _ => None,
    }
}

/// Where the game's own replay controls plate is nudged to, which is the one piece of BW's
/// interface the overlay places rather than replaces. Tuned from the debug window.
struct ReplayUiValues {
    statbtn_dialog_offset: (i32, i32),
}

/// State that will be in StepOutput; mutated through &mut self
/// during child functions of step()
struct OutState {
    replay_visions: u8,
    show_entire_map: bool,
    /// Whether the viewer changed the vision by hand this frame, which the overlay's own
    /// changes to the fields above don't count as.
    viewer_changed_vision: bool,
    /// The players whose vision the overlay turned off this frame on its guess that they only
    /// watch, and the ones it turned back on as they got units, a bit per player.
    guessed_vision_off: u8,
    guessed_vision_on: u8,
    select_unit: Option<Unit>,
    // true => show, false => hide
    show_hide_control: Option<(Control, bool)>,
    show_hide_graphic_layer: Option<(u8, bool)>,
    leave_game: bool,
    look_at: Option<bw::Point>,
    select_group: Option<GroupSelection>,
    clear_selection: bool,
    follow_unit: Option<Unit>,
}

/// One of a player's number-key groups, selected for the watcher.
pub struct GroupSelection {
    /// The group's living units, in the group's order.
    pub units: Vec<Unit>,
    /// Whether the view is to be centered on them too: the key was pressed twice in a row, which is
    /// what centers a group in the game.
    pub center: bool,
}

/// How soon a second press of a number key must follow the first to center the view on its group.
const GROUP_DOUBLE_PRESS: Duration = Duration::from_millis(500);

pub struct StepOutput {
    pub textures_delta: egui::TexturesDelta,
    // (draw layer, primitive data)
    pub primitives: Vec<(u16, Vec<egui::ClippedPrimitive>)>,
    /// The black to draw behind the minimap, with the minimap's square, in the overlay's points:
    /// drawn just before the first thing the game draws there.
    pub behind_minimap: Option<(Rect, Vec<egui::ClippedPrimitive>)>,
    pub replay_visions: u8,
    pub show_entire_map: bool,
    /// What the shown perspective asks of a replay's vision, over the two fields above.
    pub perspective_vision: PerspectiveVision,
    /// The players whose vision the overlay turned off this frame on its guess that they only
    /// watch, and the ones it turned back on as they got units, a bit per player. Both are in
    /// `replay_visions` already, where a perspective's vision being shown can hide them.
    pub guessed_vision_off: u8,
    pub guessed_vision_on: u8,
    pub select_unit: Option<Unit>,
    // true => show, false => hide
    pub show_hide_control: Option<(Control, bool)>,
    pub show_hide_graphic_layer: Option<(u8, bool)>,
    pub statbtn_dialog_offset: (i32, i32),
    /// Whether BW's bottom console should be on screen, and whether its minimap should be. Two
    /// states rather than one: an observer routinely keeps the minimap while hiding the console.
    pub console_visible: bool,
    pub minimap_visible: bool,
    /// Whether BW's own replay controls should be on screen, which is exactly when the overlay's
    /// playback controls are not: the two stand in the same corner and do the same job.
    pub command_panel_visible: bool,
    /// What the overlay wants done to replay playback this frame, in the order it asked.
    pub replay_commands: Vec<ReplayCommand>,
    /// Game commands the player issued from the overlay this frame, in the order they issued them,
    /// for the game to send as though its own UI had.
    pub game_commands: Vec<Vec<u8>>,
    /// Settings the player moved on the options screen this frame, in the order they moved them,
    /// for the game to apply and the app to save.
    pub setting_changes: Vec<SettingChange>,
    /// The observer panels, when the watcher has changed which are on screen since they were last
    /// saved.
    pub observer_panels_changed: Option<PanelPrefs>,
    // true to run second draw to avoid ugly flickering due to screen size changing.
    pub run_second_draw: bool,
    /// Whether the player asked to leave the game, the way the in-game menu's End Game does.
    pub leave_game: bool,
    /// Whether one of the overlay's controls acted, which is answered with the game's button click.
    pub button_click: bool,
    /// A place on the map to center the game's view on.
    pub look_at: Option<bw::Point>,
    /// A number-key group to select.
    pub select_group: Option<GroupSelection>,
    /// Whether to select nothing at all.
    pub clear_selection: bool,
    /// A unit for the game's view to follow from now on.
    pub follow_unit: Option<Unit>,
    /// How much of the view's height it may scroll past the map's bottom edge: the band the
    /// overlay's bottom panels cover for a watcher, nothing for a player.
    pub bottom_overpan_share: f32,
    /// The units the game is to draw health bars under though they are not selected.
    pub health_bar_units: Vec<Unit>,
    /// The units to light up on the map: those of the group the watcher is pointing at.
    pub highlighted_units: Vec<Unit>,
}

/// Where a window position is on the overlay's screen of `screen` points while SC:R's mouse scaling
/// is on, for a window `window` client pixels in size.
///
/// With scaling on, the game keeps the OS cursor inside a box in the middle of the window, one
/// window pixel to one game pixel (the game's 480 rows and its width in game pixels across them),
/// and reads a position as how far into that box it is. The cursor it draws is that game pixel
/// stretched over the whole shown area, which is where the pointer has to be for the overlay too.
fn scaled_mouse_pos_to_egui(
    (x, y): (i32, i32),
    (window_w, window_h): (f32, f32),
    (screen_w, screen_h): (f32, f32),
) -> Pos2 {
    const GAME_HEIGHT: f32 = 480.0;
    let game_w = (GAME_HEIGHT * screen_w / screen_h.max(1.0))
        .round()
        .max(1.0);
    // Halved the way the game halves it, in whole pixels rounded towards zero.
    let origin_x = ((window_w - game_w) / 2.0).trunc();
    let origin_y = ((window_h - GAME_HEIGHT) / 2.0).trunc();
    let game_x = (x as f32 - origin_x).clamp(0.0, game_w - 1.0);
    let game_y = (y as f32 - origin_y).clamp(0.0, GAME_HEIGHT - 1.0);
    Pos2 {
        x: game_x / game_w * screen_w,
        y: game_y / GAME_HEIGHT * screen_h,
    }
}

/// Bw globals used by OverlayState::step
pub struct BwVars {
    pub is_replay_or_obs: bool,
    pub is_replay: bool,
    pub is_shared_control: bool,
    pub game: bw_dat::Game,
    pub players: *mut bw::Player,
    pub main_palette: *mut u8,
    pub rgb_colors: *mut bw::RgbColors,
    pub use_rgb_colors: u8,
    pub replay_visions: u8,
    pub show_entire_map: bool,
    pub active_units: bw::unit::UnitIterator,
    /// Every unit slot the game has, which is the only thing a unique id can be resolved against:
    /// the units inside a transport or a bunker are named by id rather than by pointer. `None`
    /// before the game has allocated the array.
    pub units: Option<bw_dat::UnitArray>,
    /// What the local client has selected, in the game's own order: the first entry is the unit the
    /// game treats as the selection's subject. Read fresh for every frame, since a selection changes
    /// between frames and the panel that draws it must never be a frame behind the console.
    pub client_selection: [Option<Unit>; 12],
    pub first_player_unit: *mut *mut bw::Unit,
    /// SC:R's dialogs, read afresh on every use: what the overlay asks of the game this frame can
    /// close dialogs and spawn others.
    pub dialogs: DialogList,
    pub graphic_layers: Option<NonNull<bw::GraphicLayer>>,
    pub is_hd: bool,
    /// Whether the carbot skin set is the one being drawn, which picks the command-icon frames
    /// the renderer shows along with `is_hd`.
    pub is_carbot: bool,
    /// The game's command-icon atlas, read for the pixel size of the frame an icon will be drawn
    /// with. Valid for as long as the game is running.
    pub cmdicons: *mut scr::DdsGrpSet,
    /// The game's unit wireframes, read for the pixel size of the frame a wireframe will be drawn
    /// with. Valid for as long as the game is running; null where the analysis could not find them,
    /// which leaves every unit on its command icon.
    pub wirefram: *mut scr::DdsGrpSet,
    /// The remap the wireframes' layers are colored through. `None` where the game had none to
    /// read, which leaves every unit on its command icon too.
    pub wireframe_remap: Option<WireframeRemap>,
    pub has_init_bw: bool,
    /// How far SC:R's image load has gotten, from 0.0 to 1.0, while the loading screen is redrawn
    /// in the middle of it. `None` outside of the load.
    pub image_load_progress: Option<f32>,
    pub countdown_start: Option<Instant>,
    pub game_started: bool,
    /// The `players[]` index the local client is playing from, which is what decides whose side a
    /// player is on and whose row the disconnect surface leaves out.
    pub local_player_id: u8,
    /// The replay's own header numbers, and how playback is running, for the playback controls.
    /// `None` outside a replay, which is every mode the plate is not drawn in.
    pub replay: Option<ReplayVars>,
    /// Where the game's names for units, upgrades and techs are read from. `None` when the analysis
    /// could not find it, which leaves the panels to go without names.
    pub stat_txt: Option<StatTxt>,
    /// What the game's rules allow of alliances and chat recipients.
    pub alliance_rules: AllianceRules,
    /// What the game offers the local player for pausing.
    pub pause_control: Option<PauseControl>,
    /// The part of the map the main view shows.
    pub map_view: MapView,
    /// The map's size, in map pixels.
    pub map_size: (u32, u32),
    /// The state of a sandbox game's powers, or `None` outside a sandbox game.
    pub sandbox: Option<crate::bw_scr::sandbox::PanelState>,
}

/// A part of the map, in map pixels: where its top-left corner is and how much of the map it spans.
#[derive(Copy, Clone, Debug)]
pub struct MapView {
    pub left: u32,
    pub top: u32,
    pub width: u32,
    pub height: u32,
}

impl MapView {
    /// Whether `point` is inside this part of the map.
    pub fn contains(&self, point: &bw::Point) -> bool {
        let (Ok(x), Ok(y)) = (u32::try_from(point.x), u32::try_from(point.y)) else {
            return false;
        };
        (self.left..self.left + self.width).contains(&x)
            && (self.top..self.top + self.height).contains(&y)
    }
}

/// Where the minimap is on screen: its rect, in the overlay's points, and whether that is the
/// control the game draws the map in, which the game makes the shape of the map, or only the
/// square the minimap's dialog leaves for it.
#[derive(Copy, Clone, Debug, PartialEq)]
struct MinimapPlace {
    rect: Rect,
    is_the_map: bool,
}

/// Where on the screen the minimap shows the map, and how big the map is.
#[derive(Copy, Clone, Debug)]
struct MinimapMap {
    /// The part of the minimap's square the map is shown in, in the overlay's points.
    area: Rect,
    /// The map's size in map pixels.
    map_width: u32,
    map_height: u32,
}

impl MinimapMap {
    /// The minimap of a map `map_width` by `map_height` pixels at `place`. `None` for a map or a
    /// place with no size.
    ///
    /// The control the game draws the map in is the map's own shape already, a map that is not
    /// square having had it made narrower or shorter, so the map is all of it. Only the square a
    /// dialog without that control leaves has the map fitted into it (see [`Self::fitted`]).
    ///
    /// Worked out from where the minimap is rather than read off what the game drew of the map
    /// there: the game draws the minimap differently with the terrain on it turned off and in SD
    /// graphics, and a place on the minimap is the same place on the map however it was drawn.
    fn shown_at(place: MinimapPlace, map_width: u32, map_height: u32) -> Option<MinimapMap> {
        if !place.is_the_map {
            return MinimapMap::fitted(place.rect, map_width, map_height);
        }
        let sized = map_width > 0
            && map_height > 0
            && place.rect.width() > 0.0
            && place.rect.height() > 0.0;
        sized.then_some(MinimapMap {
            area: place.rect,
            map_width,
            map_height,
        })
    }

    /// The minimap of a map `map_width` by `map_height` pixels fitted into `square`: the map fills
    /// the square along its longer side and stands in the middle of it along its shorter one,
    /// which is how the game lays a map that is not square out in the room it has for its minimap.
    /// `None` for a map or a square with no size.
    fn fitted(square: Rect, map_width: u32, map_height: u32) -> Option<MinimapMap> {
        let longer = map_width.max(map_height) as f32;
        if longer <= 0.0 || square.width() <= 0.0 || square.height() <= 0.0 {
            return None;
        }
        let size = egui::vec2(
            square.width() * map_width as f32 / longer,
            square.height() * map_height as f32 / longer,
        );
        if size.x <= 0.0 || size.y <= 0.0 {
            return None;
        }
        Some(MinimapMap {
            area: Rect::from_center_size(square.center(), size),
            map_width,
            map_height,
        })
    }

    /// Where on the screen the minimap shows the place `map` of the map, in map pixels. A place
    /// off the map is as far off the minimap.
    fn screen_point(&self, map: (f32, f32)) -> Pos2 {
        egui::pos2(
            self.area.left() + map.0 / self.map_width as f32 * self.area.width(),
            self.area.top() + map.1 / self.map_height as f32 * self.area.height(),
        )
    }

    /// The place on the map the minimap shows at `point` of the screen, kept to the map.
    fn map_point(&self, point: Pos2) -> bw::Point {
        let across = |at: f32, from: f32, to: f32, span: u32| {
            let along = ((at - from) / (to - from)).clamp(0.0, 1.0);
            let max = span.saturating_sub(1).min(i16::MAX as u32) as f32;
            (along * span as f32).min(max) as i16
        };
        bw::Point {
            x: across(point.x, self.area.left(), self.area.right(), self.map_width),
            y: across(
                point.y,
                self.area.top(),
                self.area.bottom(),
                self.map_height,
            ),
        }
    }
}

/// What the playback controls need of the game: the replay's length and recorded speed, from its
/// header, and the playback state the command-stream hook has tracked.
#[derive(Copy, Clone)]
pub struct ReplayVars {
    pub end_frame: u32,
    pub game_speed: u8,
    pub playback: PlaybackState,
}

#[derive(Copy, Clone)]
pub enum Texture {
    StatRes(u16),
    CmdIcon(u16),
    Wireframe(u16),
}

// No real reason to start with 0x2000_0000, but since egui gives u64 range,
// might as well not start from 0.
const TEXTURE_FIRST_STATRES: u64 = 0x2000_0000;
const TEXTURE_LAST_STATRES: u64 = TEXTURE_FIRST_STATRES + 0xffff;
const TEXTURE_FIRST_CMDICON: u64 = TEXTURE_LAST_STATRES + 1;
const TEXTURE_LAST_CMDICON: u64 = TEXTURE_FIRST_CMDICON + 0xffff;
const TEXTURE_FIRST_WIREFRAME: u64 = TEXTURE_LAST_CMDICON + 1;
const TEXTURE_LAST_WIREFRAME: u64 = TEXTURE_FIRST_WIREFRAME + 0xffff;

impl Texture {
    pub fn to_egui_id(self) -> u64 {
        match self {
            Texture::StatRes(frame) => TEXTURE_FIRST_STATRES + frame as u64,
            Texture::CmdIcon(frame) => TEXTURE_FIRST_CMDICON + frame as u64,
            Texture::Wireframe(frame) => TEXTURE_FIRST_WIREFRAME + frame as u64,
        }
    }

    pub fn from_egui_user_id(val: u64) -> Option<Texture> {
        Some(match val {
            TEXTURE_FIRST_STATRES..=TEXTURE_LAST_STATRES => {
                Texture::StatRes((val - TEXTURE_FIRST_STATRES) as u16)
            }
            TEXTURE_FIRST_CMDICON..=TEXTURE_LAST_CMDICON => {
                Texture::CmdIcon((val - TEXTURE_FIRST_CMDICON) as u16)
            }
            TEXTURE_FIRST_WIREFRAME..=TEXTURE_LAST_WIREFRAME => {
                Texture::Wireframe((val - TEXTURE_FIRST_WIREFRAME) as u16)
            }
            _ => return None,
        })
    }
}

/// Reads the font files that ship beside this DLL rather than inside it.
///
/// The Korean and Simplified Chinese faces are megabytes each, so they are installed next to the
/// DLL instead of embedded. Anything missing there is simply not loaded: the embedded faces still
/// cover Latin, Cyrillic and common Hangul, and an overlay with a few missing glyphs beats no
/// overlay at all.
fn load_dynamic_fonts() -> overlay_ui::DynamicFonts {
    let Some((module_path, _)) = crate::windows::module_from_address(load_dynamic_fonts as *mut _)
    else {
        return overlay_ui::DynamicFonts::default();
    };
    let Some(directory) = Path::new(&module_path).parent() else {
        return overlay_ui::DynamicFonts::default();
    };
    overlay_ui::load_dynamic_fonts(&directory.join(overlay_ui::fonts::DYNAMIC_FONT_DIR))
}

/// The screen the overlay is laid out on this frame.
#[derive(Copy, Clone, Debug)]
pub struct OverlayScreen {
    /// Its size in pixels.
    pub size: (u32, u32),
    /// How many of those pixels a point covers (see `overlay_ui::kit::pixels::pixels_per_point`).
    pub pixels_per_point: f32,
}

/// The draw layer the overlay is drawn at.
///
/// Above every layer SC:R draws, including the final pass that scales its UI render target onto the
/// backbuffer (layers 0x6001 and 0x6002), so the overlay goes straight to the backbuffer and egui
/// rasterizes its text at the window's own resolution rather than at the UI target's, which SD
/// graphics fix at 1280x960 whatever the window. Being on top of all of it also covers what the
/// game draws during loading (the FPS counter and the like).
pub const OVERLAY_DRAW_LAYER: u16 = 0x6100;

/// The draw layer SC:R's software cursor is moved up to, so it is drawn over the overlay.
///
/// The game draws the cursor into its UI render target, at a layer the final pass then scales
/// onto the backbuffer underneath the overlay. Drawn at a layer above the overlay instead, the
/// cursor goes straight to the backbuffer over it. Below 0x8000, which the game's sort reads as
/// negative.
pub const SOFTWARE_CURSOR_DRAW_LAYER: u16 = OVERLAY_DRAW_LAYER + 0x100;

impl OverlayState {
    pub fn new() -> OverlayState {
        let ctx = egui::Context::default();

        egui_extras::install_image_loaders(&ctx);

        // Fonts and base style come from the overlay-ui crate, so the host preview renders text
        // identically to the game.
        overlay_ui::install_fonts_and_style(&ctx, &load_dynamic_fonts());

        OverlayState {
            ctx,
            start_time: Instant::now(),
            ui_active: false,
            ui_rects: Vec::new(),
            events: Vec::new(),
            production: ProductionState::new(),
            shell: Shell::new(),
            capture: InputCapture::PASS_THROUGH,
            native_dialogs_seen: [ReplacedDialogState::default(); NativeDialog::ALL.len()],
            logged_minimap_area: None,
            minimap_place: None,
            end_card: None,
            out_state: OutState {
                replay_visions: 0,
                show_entire_map: false,
                viewer_changed_vision: false,
                guessed_vision_off: 0,
                guessed_vision_on: 0,
                select_unit: None,
                show_hide_control: None,
                show_hide_graphic_layer: None,
                leave_game: false,
                look_at: None,
                select_group: None,
                clear_selection: false,
                follow_unit: None,
            },
            captured_mouse_down: [false; 2],
            vetoes_layout_switch: false,
            bw_mouse_down: [false; 2],
            bw_keys_down: [false; 256],
            mouse_down: [false; 2],
            window_size: (100, 100),
            screen_size: (100, 100),
            last_mouse_pos: ((0, 0), Pos2 { x: 0.0, y: 0.0 }),
            sandbox_map_view: None,
            sandbox_last_press: None,
            mouse_scaling: false,
            replay_ui_values: ReplayUiValues {
                statbtn_dialog_offset: (0, 0),
            },
            player_vision_was_auto_disabled: [false; 8],
            replay_start_handled: false,
            spoiler_free_launch_applied: false,
            draw_layer: OVERLAY_DRAW_LAYER,
            dialog_debug_inspect_children: false,
            was_loading: false,
            self_link_lost_since: None,
            // What the shell starts on: a watcher who never changes a panel has nothing to save.
            saved_observer_panels: Some(PanelPrefs::default()),
            last_requested_seek: None,
            pending_look_at: None,
            last_group_recall: None,
            show_debug_ui: cfg!(debug_assertions)
                && !std::env::var("SB_HIDE_DEBUG_UI").is_ok_and(|x| x == "1"),
            shell_held_keys: Vec::new(),
            perspective_vision_kept: None,
            first_person_cursors: None,
            first_person_held_slot: None,
            text_input: text_input::TextInput::default(),
            ime_cursor: None,
            ime_cursor_applied: None,
            chat_history: None,
            observer_view: None,
            alliances: AlliancesState::default(),
            resource_icons: None,
            bottom_band_share: 0.0,
        }
    }

    /// Whether the game's resource icons have yet to be read. Read once, whether or not the game
    /// had them.
    /// Tells the player about a setting the game changed on one of its own keys.
    pub fn setting_changed_in_game(&mut self, change: SettingChange) {
        self.shell.setting_changed_in_game(change);
    }

    pub fn needs_resource_icons(&self) -> bool {
        self.resource_icons.is_none()
    }

    /// Reads the game's resource icons through `read` and hands them to the panels.
    pub fn load_resource_icons(&mut self, read: impl FnMut(&std::ffi::CString) -> Option<Vec<u8>>) {
        let loaded = resource_icons::load(&self.ctx, read);
        overlay_ui::kit::widgets::set_resource_icons(&self.ctx, Some(loaded.icons.clone()));
        self.resource_icons = Some(loaded);
    }

    pub fn step(
        &mut self,
        bw: &BwVars,
        apm: Option<&ApmStats>,
        game_stats: Option<&GameStats>,
        screen: OverlayScreen,
        setup_info: Option<&GameSetupInfo>,
        disconnect_status: &DisconnectStatus,
        net_stats: Option<&NetStatsStatus>,
        net_rollback: Option<&crate::rollback_live::NetStatus>,
        net_quality: Option<&NetQualityView>,
        loading_connectivity: Option<&LoadingConnectivity>,
        chat_history: &Mutex<crate::bw_scr::chat_history::ChatHistory>,
        chat_manager: &Mutex<ChatManager>,
        options: &Mutex<OptionsView>,
        option_lists: &Mutex<Arc<OptionsLists>>,
        observer_panels: &Mutex<Option<PanelPrefs>>,
        perspectives: Option<&PerspectiveFrame>,
    ) -> StepOutput {
        self.mouse_scaling = options.lock().mouse_scaling_on;
        if let Some(panels) = observer_panels.lock().take() {
            self.shell.set_panel_prefs(panels);
            self.saved_observer_panels = Some(panels);
        }
        if !self.spoiler_free_launch_applied && setup_info.is_some() {
            self.spoiler_free_launch_applied = true;
            if game_thread::replay_starts_spoiler_free() {
                self.shell.start_spoiler_free();
            }
        }
        // BW seems to use different render target sizes depending on SD/HD/4k
        // sprites; with 1280x960 for SD, 1920x1080 for lowres HD, and
        // 3840x2160 for 4k HD?
        // Or i'm not actually sure how it decides this; sometimes i'm seeing 1080p
        // render target and other times 1706x960 on HD with 1080p screen?
        // And 3412x1920 when forcing 4k assets..
        //
        // The overlay is laid out on the same number of points on every wide target past a certain
        // height, at a higher pixel density on a taller one, and scaled down on a target narrower
        // than 16:10, then scaled by the player's size setting (see `pixels_per_point`).
        let OverlayScreen {
            size: screen_size,
            pixels_per_point,
        } = screen;
        self.ctx.set_pixels_per_point(pixels_per_point);

        // This exists for the weird 3412x1920 render target, since
        // 3412.0 / (1920.0 / 1080.0) ~= 1919.25
        // The odd width didn't seem to any issues, but think
        // that valid resolutions should always have even widths anyway.
        fn round_to_even(input: f32) -> f32 {
            let rounded = input.round();
            // This obviously breaks things on floats that don't fit to u32,
            // but resolution floats are fine..
            if (rounded as u32) & 1 == 0 {
                rounded
            } else if input < rounded {
                rounded - 1.0
            } else {
                rounded + 1.0
            }
        }

        let screen_size = (
            round_to_even(screen_size.0 as f32 / pixels_per_point) as u32,
            (screen_size.1 as f32 / pixels_per_point).round() as u32,
        );
        let screen_size_changed = self.screen_size != screen_size;
        if screen_size_changed {
            debug!(
                "Overlay screen is {}x{} points at {pixels_per_point} pixels per point (size {}%)",
                screen_size.0,
                screen_size.1,
                options.lock().overlay_size,
            );
        }
        self.screen_size = screen_size;
        let screen_rect = Rect {
            min: Pos2 { x: 0.0, y: 0.0 },
            max: Pos2 {
                x: screen_size.0 as f32,
                y: screen_size.1 as f32,
            },
        };
        let time = self.start_time.elapsed().as_secs_f64();
        let mut events = mem::take(&mut self.events);
        events.push(Event::ModifiersChanged(current_egui_modifiers()));
        let focused = true;
        let input = egui::RawInput {
            screen_rect: Some(screen_rect),
            // BW doesn't guarantee texture larger than 2048 pixels working
            // (But it depends on user's system)
            max_texture_side: Some(2048),
            time: Some(time),
            predicted_dt: 1.0 / 60.0,
            events,
            hovered_files: Vec::new(),
            dropped_files: Vec::new(),
            focused,
            ..Default::default()
        };
        self.ui_rects.clear();
        self.ui_active = if let Some(dialog) = bw.dialogs.first() {
            // Checking if "Minimap" is the first dialog *should* be a good way
            // to figure out if there are any BW menus open, as they *should*
            // be placed as the first dialog, before minimap.
            // Scanning the dialog list for the following names would be more
            // fool-proof though (But how complete is this list? At least it is
            // missing surrender menu, victory / defeat popups, anything else?)
            // GameMenu
            // HelpMenu
            // Help
            // Tips_Dlg
            // ObjectDlg
            // AbrtMenu
            // QuitRepl
            // Quit
            // IDD_OPTIONS_POPUP
            dialog.as_control().string() == "Minimap"
        } else {
            true
        };
        let ctx = self.ctx.clone();
        self.out_state = OutState {
            replay_visions: bw.replay_visions,
            show_entire_map: bw.show_entire_map,
            viewer_changed_vision: false,
            guessed_vision_off: 0,
            guessed_vision_on: 0,
            select_unit: None,
            show_hide_control: None,
            show_hide_graphic_layer: None,
            leave_game: false,
            look_at: None,
            select_group: None,
            clear_selection: false,
            follow_unit: None,
        };
        let chat_textbox_open = bw::iter_dialogs(bw.dialogs.first())
            .find(|x| x.as_control().string() == "TextBox")
            .and_then(|chat_dlg| chat_dlg.children().find(|x| x.id() == 7))
            .map(|entry_textbox_ctrl| !entry_textbox_ctrl.is_hidden())
            .unwrap_or(false);
        let host_frame = HostFrame {
            mode: if bw.is_replay {
                Mode::Replay
            } else if bw.is_replay_or_obs {
                Mode::Observing
            } else {
                Mode::Playing
            },
            game_started: bw.game_started,
            native_textbox_open: chat_textbox_open,
            // `ui_active` is exactly "no BW menu is sitting on top of the game", which is when the
            // keyboard is BW's rather than ours.
            native_dialog_open: !self.ui_active,
            // Menus spawn ahead of the always-present "Minimap", so any of them the player can see
            // sits before it. A hidden one is not the player's to operate: the "TimeOut" BW spawns
            // during a stall, or a menu the overlay has replaced with a surface of its own.
            native_menu_open: bw::iter_dialogs(bw.dialogs.first())
                .take_while(|dialog| dialog.as_control().string() != "Minimap")
                .any(|dialog| !dialog.as_control().is_hidden()),
            game_seconds: playback_controls::frames_to_seconds(
                bw.game.frame_count(),
                bw.replay
                    .map_or(FASTEST_GAME_SPEED, |replay| replay.game_speed),
            ),
            // A sandbox game pauses with its own controls, which keep the game's pauses unspent,
            // and only while it runs from the edited position or a run is played back: an edited
            // game is always held still, and an attempt never stops.
            pause_control: match &bw.sandbox {
                Some(sandbox) => matches!(
                    sandbox.mode,
                    crate::bw_scr::sandbox::Mode::Play
                        | crate::bw_scr::sandbox::Mode::Watch
                        | crate::bw_scr::sandbox::Mode::Review
                )
                .then_some(match sandbox.paused {
                    true => PauseControl::Resume,
                    false => PauseControl::Pause { left: None },
                }),
                None => bw.pause_control,
            },
            minimap_rect: self.minimap_place(bw).map(|place| place.rect),
            sandbox: bw.sandbox.is_some(),
        };
        if let Some(minimap) = host_frame.minimap_rect {
            let screen = self.ctx.viewport_rect();
            if screen.height() > 0.0 {
                self.bottom_band_share = (screen.bottom() - minimap.top()) / screen.height();
            }
        }
        // Keypresses arrive between frames and are decided against this, so it is refreshed even on
        // the frames the shell draws nothing on.
        self.shell.set_host(&host_frame);
        dialog_hook::advance_quit(bw.dialogs.first());
        self.sync_native_dialogs(bw.dialogs.first());
        let users = setup_info.map(|info| info.users.as_slice()).unwrap_or(&[]);
        let now = Instant::now();
        let self_lost = disconnect_status.self_state(now) != netcode_v2::SelfState::Healthy;
        let self_since = match (self_lost, self.self_link_lost_since) {
            (true, Some(since)) => Some(since),
            (true, None) => Some(now),
            (false, _) => None,
        };
        self.self_link_lost_since = self_since;
        let disconnect_view = disconnect::build_disconnect_view(
            disconnect_status,
            users,
            &self.disconnect_roster(bw, disconnect_status, now),
            self_since.map_or(0, |since| now.saturating_duration_since(since).as_secs()),
            now,
        );
        let net_stats_view =
            net_stats.map(|status| netstat::build_netstat_view(status, net_rollback, users));
        // The log is built only while its modal is up, and lives beside the shell for the frame
        // rather than inside `self`: the render closure below takes `self` mutably, so a view it
        // reads cannot be borrowed out of a field.
        let chat_history_view = if self
            .shell
            .open_modals()
            .any(|modal| modal == ModalId::ChatHistory)
        {
            Some(ChatHistoryCache::build(
                self.chat_history.take(),
                chat_history,
                bw,
            ))
        } else {
            self.chat_history = None;
            None
        };
        // Built only while its modal is up, like the log: it reads the chat settings under their
        // lock, which nothing else in a frame needs.
        let alliances_view = self
            .shell
            .open_modals()
            .any(|modal| modal == ModalId::Alliances)
            .then(|| {
                self.alliances.build_view(
                    bw,
                    bw.alliance_rules,
                    setup_info,
                    chat_manager,
                    Instant::now(),
                )
            });
        let end_card_result = self
            .shell
            .open_modals()
            .find_map(|modal| modal.end_card_result(host_frame.mode));
        self.end_card = match (end_card_result, self.end_card) {
            (Some(result), Some(view)) if view.result == result => Some(view),
            (Some(result), _) => Some(end_card::build_end_card_view(
                bw,
                apm,
                result,
                host_frame.game_seconds,
            )),
            (None, _) => None,
        };
        // A copy for the frame: the render closure below takes `self` mutably, so a view it reads
        // cannot be borrowed out of a field.
        let end_card_view = self.end_card;
        // Read before the views are built rather than while they are drawn: the panels report on
        // the frame that is being drawn, and a production list sampled after it would be one frame
        // behind everything beside it.
        if bw.game_started && bw.is_replay_or_obs {
            self.update_replay_state(bw);
        }
        // Handed over for every frame the client is watching rather than playing, though the panels
        // that report the sampler's history are only built again once it has moved under them, and
        // only while shown (see `ObserverViewCache`). Lives beside the shell for the frame rather
        // than inside `self`, like the chat log.
        let observer_view = (bw.game_started && bw.is_replay_or_obs).then(|| {
            let matchup = self.build_matchup_view(bw, apm, setup_info);
            let production = self.build_production_view(bw);
            ObserverViewCache::build(
                self.observer_view.take(),
                bw,
                game_stats,
                self.shell.panel_prefs(),
                matchup,
                production,
                perspectives.map(PerspectiveFrame::controls_view),
            )
        });
        // Built for every frame of a replay whether or not the plate is on screen: the playback
        // keys keep working with it hidden, and only the shell knows whether the player hid it.
        let playback_view = bw.replay.map(|replay| PlaybackView {
            elapsed_frames: bw.game.frame_count(),
            end_frames: replay.end_frame,
            game_speed: replay.game_speed,
            paused: replay.playback.paused,
            speed_index: replay.playback.speed_index,
            multiplier: replay.playback.multiplier,
            spoiler_free: self.shell.panel_prefs().spoiler_free,
            seek_pending: replay.playback.seek_pending,
            practise: practise_view(bw, replay, self.out_state.replay_visions),
        });
        // A copy for the frame rather than a lock held across the draw: the intents the frame
        // reports back take the lock again to record what the player moved.
        let options_view = *options.lock();
        // Shared rather than copied: the names in it are read every frame and written only when
        // the app's settings arrive.
        let mut option_lists_view = option_lists.lock().clone();
        // Rollback balance only means anything in a game that rolls back, which the session decides
        // after the lists were built, so the lists learn it here.
        // What applies brightness depends on the renderer SC:R picked, which shows with its first
        // frame, so that is learned here as well.
        let rolls_back = crate::rollback_live::native_sync_off();
        let brightness_fullscreen_only = crate::forge::gamma::fullscreen_only();
        if option_lists_view.rollback_game != rolls_back
            || option_lists_view.brightness_fullscreen_only != brightness_fullscreen_only
        {
            let lists = Arc::make_mut(&mut option_lists_view);
            lists.rollback_game = rolls_back;
            lists.brightness_fullscreen_only = brightness_fullscreen_only;
            *option_lists.lock() = option_lists_view.clone();
        }
        self.sandbox_map_view = bw.sandbox.is_some().then_some(bw.map_view);
        let sandbox_view = bw.sandbox.as_ref().map(|state| {
            sandbox_controls::build_view(
                bw,
                state,
                setup_info,
                self.shell.sandbox_removing(),
                self.ctx.viewport_rect(),
            )
        });
        let mut views = Views {
            disconnect: (!disconnect_view.is_empty()).then(|| DisconnectSurface {
                view: &disconnect_view,
                blocks_input: disconnect_status.is_blocking(Instant::now()),
            }),
            net_quality,
            net_stats: net_stats_view.as_ref(),
            chat_history: chat_history_view.as_ref().map(ChatHistoryCache::view),
            alliances: alliances_view.as_ref(),
            end_card: end_card_view.as_ref(),
            playback: playback_view.as_ref(),
            observer: observer_view.as_ref().map(ObserverViewCache::view),
            options: Some(&options_view),
            option_lists: Some(&option_lists_view),
            sandbox: sandbox_view.as_ref(),
        };
        // Left at its default on a frame the shell doesn't draw, which is a frame that takes none
        // of the player's input and asks nothing of the game.
        let mut frame_output = FrameOutput::default();
        // Floating windows and areas attach to the context (`&ctx`); only the loading screen's
        // `CentralPanel` needs the root `Ui` that `run_ui` hands over.
        let mut output = ctx.run_ui(input, |ui| {
            if bw.game_started {
                if self.was_loading {
                    self.was_loading = false;
                    // Free up all the loading screen images since we'll never need them again
                    ctx.forget_all_images();
                }

                // Every surface of ours is the shell's: the observer panels, the playback
                // controls, the disconnect surface, the `/netstat` diagnostic panel and whatever
                // modal owns the screen. Its rects are registered unconditionally: a BW dialog
                // sitting on the stack (the hidden `TimeOut` among them) must never be able to
                // steal a click from a modal of ours.
                self.shell.update_held_keys(letter_key_is_down);
                frame_output = self.shell.frame(&ctx, &host_frame, &mut views);
                for hit in &frame_output.hit_rects {
                    self.ui_rects.push(UiRect {
                        area: hit.rect,
                        capture_mouse_scroll: hit.captures_scroll,
                    });
                }
                if let Some(perspectives) = perspectives {
                    self.add_player_view_outlines(
                        &perspectives.outlines,
                        perspectives.render_size,
                        bw.map_size,
                        &frame_output.panel_rects,
                        &ctx,
                    );
                    if let Some(view) = &perspectives.view {
                        self.add_first_person_view(
                            view,
                            perspectives.render_size,
                            bw.map_size,
                            &frame_output.selection_tiles,
                            &frame_output.panel_rects,
                            &ctx,
                        );
                    }
                }
                // Hiding a sandbox game's controls hides the "Debug" window along with them.
                if self.show_debug_ui && !self.shell.sandbox_hidden() {
                    self.add_debug_ui(bw, &ctx);
                }
            } else {
                self.was_loading = true;
                self.add_loading_screen_ui(bw, setup_info, loading_connectivity, ui);
            }
        });
        self.ime_cursor = output
            .platform_output
            .ime
            .map(|ime| self.egui_pos_to_window(ime.cursor_rect.left_bottom()));
        self.chat_history = chat_history_view;
        self.observer_view = observer_view;
        self.capture = frame_output.capture;
        let mut replay_commands = Vec::new();
        let mut setting_changes = Vec::new();
        let mut game_commands = Vec::new();
        let health_bars = std::mem::take(&mut frame_output.health_bars);
        let highlighted_units = std::mem::take(&mut frame_output.highlighted_units);
        for intent in frame_output.intents {
            match intent {
                // The overlay holds what the player moved, so the screen keeps showing it for the
                // rest of the game; making it real is the game's side, which owns the settings.
                Intent::ChangeSetting(change) => {
                    options.lock().apply(change);
                    setting_changes.push(change);
                }
                Intent::Alliances(action) => {
                    let command = self.alliances.apply(
                        action,
                        bw,
                        bw.alliance_rules,
                        chat_manager,
                        Instant::now(),
                    );
                    // An alliance or vision command carries the whole of the player's setting, so
                    // of several made in one frame only the last is worth sending.
                    if let Some(command) = command {
                        game_commands.retain(|sent: &Vec<u8>| sent.first() != command.first());
                        game_commands.push(command);
                    }
                }
                intent => self.execute_intent(bw, intent, &mut replay_commands),
            }
        }
        // After the intents, one of which may have just chosen the perspective or the vision.
        let perspective_vision = match perspectives {
            Some(perspectives) => self.perspective_vision(bw, &perspectives.recorded),
            None => PerspectiveVision::Off,
        };
        self.let_out_look_at(bw.game.frame_count());
        let prefs = self.shell.panel_prefs_to_save();
        let observer_panels_changed = (self.saved_observer_panels != Some(prefs)).then(|| {
            self.saved_observer_panels = Some(prefs);
            prefs
        });
        overlay_ui::kit::pixels::crisp_hairlines(&mut output.shapes, pixels_per_point);
        overlay_ui::kit::off_grid::leave_text_off_grid(&self.ctx, &mut output.shapes);
        let ui_primitives = self.ctx.tessellate(output.shapes, pixels_per_point);
        let primitives = vec![(self.draw_layer, ui_primitives)];
        // The game draws no ground of its own for the minimap. Where the minimap draws nothing,
        // with the terrain turned off on it or under fog a watcher has made see-through, whatever
        // is behind it shows: the map for a watcher, who has no console, and the console's art
        // for a player, which is only black under the minimap for some races (the Protoss SD
        // console has a smoky panel there).
        let behind_minimap = self.minimap_place.map(|place| {
            let square = place.rect;
            let black = egui::epaint::ClippedShape {
                clip_rect: square,
                shape: egui::Shape::rect_filled(square, 0.0, Color32::BLACK),
            };
            (square, self.ctx.tessellate(vec![black], pixels_per_point))
        });
        StepOutput {
            textures_delta: output.textures_delta,
            primitives,
            behind_minimap,
            replay_visions: self.out_state.replay_visions,
            show_entire_map: self.out_state.show_entire_map,
            perspective_vision,
            guessed_vision_off: self.out_state.guessed_vision_off,
            guessed_vision_on: self.out_state.guessed_vision_on,
            select_unit: self.out_state.select_unit,
            show_hide_control: self.out_state.show_hide_control,
            show_hide_graphic_layer: self.out_state.show_hide_graphic_layer,
            // A watcher keeps only the minimap of the console; a player always has all of it.
            console_visible: !bw.is_replay_or_obs,
            minimap_visible: !bw.is_replay_or_obs || prefs.minimap,
            command_panel_visible: !frame_output.playback_controls_shown,
            replay_commands,
            game_commands,
            setting_changes,
            observer_panels_changed,
            statbtn_dialog_offset: self.replay_ui_values.statbtn_dialog_offset,
            run_second_draw: screen_size_changed,
            leave_game: self.out_state.leave_game,
            button_click: frame_output.button_click,
            look_at: self.out_state.look_at,
            select_group: self.out_state.select_group.take(),
            clear_selection: std::mem::take(&mut self.out_state.clear_selection),
            follow_unit: self.out_state.follow_unit,
            bottom_overpan_share: if bw.is_replay_or_obs {
                self.bottom_band_share
            } else {
                0.0
            },
            health_bar_units: stats::on_screen_units(bw, &health_bars),
            highlighted_units: stats::on_screen_units(bw, &highlighted_units),
        }
    }

    /// Tells the shell about every replaced native dialog that has spawned or been deleted since
    /// it was last told, returning whether any had. The spawn hook records the dialogs as they come
    /// and go; the transitions are what the shell's modal stack is built from.
    fn sync_native_dialogs(&mut self, first_dialog: Option<Dialog>) -> bool {
        let states = dialog_hook::replaced_dialog_states();
        let mut changed = false;
        for dialog in NativeDialog::ALL {
            let index = dialog.index();
            let change = self.native_dialogs_seen[index].change_to(states[index]);
            self.native_dialogs_seen[index] = states[index];
            if change.closed {
                changed = true;
                self.shell.native_dialog_closed(dialog);
            }
            if change.spawned {
                changed = true;
                dialog_hook::log_replaced_dialog_controls(first_dialog, dialog);
                self.shell.native_dialog_spawned(dialog);
            }
        }
        changed
    }

    /// Where BW's minimap is on screen, in overlay points, while its dialog is up, kept for the
    /// rest of the frame to go by.
    ///
    /// It is the control the map is drawn in, which the game sizes to the map. Without that
    /// control, it is the square taken from the dialog's own rect, which carries the strip of
    /// buttons above the map as well as the map: as wide as the dialog, and as tall as it is wide,
    /// from its bottom.
    /// The rect is logged whenever it moves, children and all, which is what to check the place
    /// against when a layout of the game's puts the minimap somewhere new.
    fn minimap_place(&mut self, bw: &BwVars) -> Option<MinimapPlace> {
        self.minimap_place = self.find_minimap(bw);
        self.minimap_place
    }

    fn find_minimap(&mut self, bw: &BwVars) -> Option<MinimapPlace> {
        let dialog = bw::iter_dialogs(bw.dialogs.first())
            .find(|dialog| dialog.as_control().string() == console::MINIMAP_DIALOG)?;
        let control = dialog.as_control();
        if control.is_hidden() {
            return None;
        }
        let area = control.screen_coords();
        if self.logged_minimap_area != Some((area.left, area.top, area.right, area.bottom)) {
            self.logged_minimap_area = Some((area.left, area.top, area.right, area.bottom));
            let children = dialog
                .children()
                .map(|child| {
                    let rect = child.dialog_coords();
                    format!(
                        "{} ({:#x}) {},{}-{},{}{}",
                        child.id(),
                        child.control_type(),
                        rect.left,
                        rect.top,
                        rect.right,
                        rect.bottom,
                        if child.is_hidden() { " hidden" } else { "" },
                    )
                })
                .collect::<Vec<_>>();
            debug!(
                "Minimap dialog at {},{}-{},{}; controls {}",
                area.left,
                area.top,
                area.right,
                area.bottom,
                children.join(", ")
            );
        }
        // The map is drawn in a control of its own, inset from the dialog's edges: with the console
        // art hidden, the dialog's margin around it is see-through, so the square is the control's.
        if let Some(map) = dialog.child_by_id(console::MINIMAP_MAP_CONTROL) {
            let area = map.screen_coords();
            let min = self.bw_dialog_point_to_egui(area.left, area.top);
            let max = self.bw_dialog_point_to_egui(area.right, area.bottom);
            if max.x > min.x && max.y > min.y {
                return Some(MinimapPlace {
                    rect: Rect::from_min_max(min, max),
                    is_the_map: true,
                });
            }
        }
        let min = self.bw_dialog_point_to_egui(area.left, area.top);
        let max = self.bw_dialog_point_to_egui(area.right, area.bottom);
        let width = max.x - min.x;
        if width <= 0.0 || max.y <= min.y {
            return None;
        }
        let side = width.min(max.y - min.y);
        Some(MinimapPlace {
            rect: Rect::from_min_max(pos2(min.x, max.y - side), pos2(max.x, max.y)),
            is_the_map: false,
        })
    }

    fn bw_dialog_coords_max_x(&self) -> f32 {
        // BW dialog coordinates are in 640x480-range if aspect ratio is 4:3,
        // and for wider aspect ratios Y range stays 480 while X range grows.
        let aspect_ratio = self.screen_size.0 as f32 / self.screen_size.1 as f32;
        480.0 * aspect_ratio
    }

    fn bw_dialog_point_to_egui(&self, x: i16, y: i16) -> egui::Pos2 {
        let max_x = self.bw_dialog_coords_max_x();
        let x = ((x as f32) / max_x) * self.screen_size.0 as f32;
        let y = ((y as f32) / 480.0) * self.screen_size.1 as f32;
        pos2(x, y)
    }

    fn add_debug_ui(&mut self, bw: &BwVars, ctx: &egui::Context) {
        let res = egui::Window::new("Debug")
            // Kept clear of the top-left corner, where the game draws its own fps/turn-rate/latency
            // readout when those displays are enabled.
            .default_pos((260.0, 0.0))
            .default_open(false)
            .movable(true)
            .show(ctx, |ui| {
                egui::ScrollArea::vertical()
                    .max_height(self.screen_size.1 as f32 * 0.9)
                    .show(ui, |ui| {
                        self.add_debug_ui_contents(bw, ctx, ui);
                    });
            });
        self.force_add_ui_rect(&res);
    }

    fn add_debug_ui_contents(&mut self, bw: &BwVars, ctx: &egui::Context, ui: &mut egui::Ui) {
        ui.collapsing("Egui settings", |ui| {
            ctx.settings_ui(ui);
        });
        ui.collapsing("Replay UI", |ui| {
            let v = &mut self.replay_ui_values;
            for (var, text) in [
                (&mut v.statbtn_dialog_offset.0, "Statbtn dialog X"),
                (&mut v.statbtn_dialog_offset.1, "Statbtn dialog Y"),
            ] {
                ui.add(Slider::new(var, -100i32..=100).text(text));
            }
        });
        ui.collapsing("BW Dialogs", |ui| {
            self.dialog_debug_ui(bw, ui);
        });
        let tileset = unsafe { (**bw.game).tileset };
        ui.collapsing("Fog of war", |ui| fog_style_debug_ui(ui, tileset));
        if bw.is_replay_or_obs {
            ui.collapsing("On-screen count", |ui| {
                on_screen_count_debug_ui(ui, bw.map_view.width)
            });
        }
        ui.collapsing("Pre-SC:R graphic layers", |ui| {
            ui.label("Click to show / hide");
            if let Some(layers) = bw.graphic_layers {
                for i in 0..8 {
                    unsafe {
                        let layer = layers.as_ptr().add(i as usize);
                        let has_draw_func = (*layer).draw_func.is_some();
                        let was_hidden = (*layer).draw == 0;
                        let mut hidden = was_hidden;
                        let mut name = format!("Layer {i}");
                        if !has_draw_func {
                            name.push_str(" (No draw func set)");
                        }
                        ui.toggle_value(&mut hidden, name);
                        if hidden != was_hidden && has_draw_func {
                            self.out_state.show_hide_graphic_layer = Some((i, !hidden));
                        }
                    }
                }
            }
        });
        ui.add(Slider::new(&mut self.draw_layer, 0u16..=OVERLAY_DRAW_LAYER).text("Draw layer"));
        let msg = format!(
            "Windows mouse {}, {},\n    egui {}, {}",
            self.last_mouse_pos.0.0,
            self.last_mouse_pos.0.1,
            self.last_mouse_pos.1.x,
            self.last_mouse_pos.1.y,
        );
        ui.label(egui::RichText::new(msg).size(18.0));
        let msg = format!(
            "Windows size {}, {}, egui size {}, {}",
            self.window_size.0, self.window_size.1, self.screen_size.0, self.screen_size.1,
        );
        ui.label(egui::RichText::new(msg).size(18.0));
        let modifiers = current_egui_modifiers();
        let msg = format!(
            "Ctrl {}, Alt {}, shift {}",
            modifiers.ctrl, modifiers.alt, modifiers.shift,
        );
        ui.label(egui::RichText::new(msg).size(18.0));
    }

    fn dialog_debug_ui(&mut self, bw: &BwVars, ui: &mut egui::Ui) {
        if !self.dialog_debug_inspect_children {
            ui.label("Click to show / hide (Hidden dialogs stay interactable)");
        }
        ui.checkbox(&mut self.dialog_debug_inspect_children, "Inspect children");
        for dialog in bw::iter_dialogs(bw.dialogs.first()) {
            let ctrl = dialog.as_control();
            let name = ctrl.string();
            // (Coordinates are based on 4:3 => 640x480)
            let rect = ctrl.screen_coords();
            let name = format!(
                "{} {},{},{},{}",
                name, rect.left, rect.top, rect.right, rect.bottom
            );
            if !self.dialog_debug_inspect_children {
                let mut hidden = ctrl.is_hidden();
                ui.toggle_value(&mut hidden, name);
                if hidden != ctrl.is_hidden() {
                    self.out_state.show_hide_control = Some((ctrl, !hidden));
                }
            } else {
                // Pointer address as id_source is stable for lifetime
                // of the dialog. Maybe will have small issues with ones that
                // get deleted and readded sometimes using same address?
                egui::CollapsingHeader::new(name)
                    .id_salt(*dialog as usize)
                    .show(ui, |ui| {
                        for ctrl in dialog.children() {
                            let rect = ctrl.dialog_coords();
                            let name = format!(
                                "{} {}: '{}' {},{},{},{}",
                                control_type_name(ctrl.control_type()),
                                ctrl.id(),
                                bw::control_text(&ctrl),
                                rect.left,
                                rect.top,
                                rect.right,
                                rect.bottom,
                            );
                            let mut hidden = ctrl.is_hidden();
                            ui.toggle_value(&mut hidden, name);
                            if hidden != ctrl.is_hidden() {
                                self.out_state.show_hide_control = Some((ctrl, !hidden));
                            }
                        }
                    });
            }
        }
    }

    /// Keeps what the observer panels report in step with the game: whose vision the watcher has,
    /// and what every player is making. The panels themselves are drawn by the shell.
    fn update_replay_state(&mut self, bw: &BwVars) {
        let frame = bw.game.frame_count();
        // Once per replay: a replay SC:R starts over for a seek gets back the visions the viewer
        // chose, this guess included (`BwScr::restore_replay_visions`), and guessing again would
        // turn off a vision the viewer has since turned on.
        if frame >= 1 && !self.replay_start_handled {
            // Replay start;
            // Disable vision for any players that don't own units (Assuming they're observers)
            self.replay_start_handled = true;
            self.player_vision_was_auto_disabled = [false; 8];
            for i in 0..8 {
                if !player_has_units(bw, i) && !bw.is_shared_control {
                    let mask = 1 << i;
                    self.out_state.replay_visions &= !mask;
                    self.out_state.guessed_vision_off |= mask;
                    self.player_vision_was_auto_disabled[i as usize] = true;
                }
            }
        } else if self.replay_start_handled {
            // If we had disabled the vision but a player has suddenly gained units,
            // enable the vision.
            for i in 0..8 {
                if self.player_vision_was_auto_disabled[i as usize] && player_has_units(bw, i) {
                    let mask = 1 << i;
                    self.out_state.replay_visions |= mask;
                    self.out_state.guessed_vision_on |= mask;
                    self.player_vision_was_auto_disabled[i as usize] = false;
                }
            }
        }
        self.update_replay_production(bw);
    }

    /// Hands the waiting look at a place to the game once the replay is at the frame its seek asked
    /// for, and gives it up once it has waited too long for that.
    fn let_out_look_at(&mut self, frame: u32) {
        let Some(pending) = &self.pending_look_at else {
            return;
        };
        if (pending.frame..=pending.frame.saturating_add(LOOK_AT_WINDOW_FRAMES)).contains(&frame) {
            debug!(
                "Looking at {},{} after the seek to {} landed on {frame}",
                pending.point.x, pending.point.y, pending.frame
            );
            self.out_state.look_at = Some(bw::Point {
                x: pending.point.x,
                y: pending.point.y,
            });
            self.pending_look_at = None;
        } else if pending.asked.elapsed() > LOOK_AT_TIMEOUT {
            debug!(
                "Gave up looking at {},{}: the seek to {} never landed",
                pending.point.x, pending.point.y, pending.frame
            );
            self.pending_look_at = None;
        }
    }

    /// Carries out one thing the shell asked of the game, or hands on the ones only the caller can
    /// do.
    ///
    /// The playback commands go into `replay_commands` rather than being sent here: submitting a
    /// game command needs the `BwScr` this draw path was called from, which the overlay deliberately
    /// knows nothing about.
    fn execute_intent(
        &mut self,
        bw: &BwVars,
        intent: Intent,
        replay_commands: &mut Vec<ReplayCommand>,
    ) {
        match intent {
            // Safe to reach the turn state here: the draw path holds no turn-state lock across
            // `step`.
            Intent::DropPlayer { slot } => {
                netcode_v2::with_turn_state(|s| s.request_drop(SlotId(slot)));
            }
            Intent::CloseNativeDialog(dialog) => {
                dialog_hook::close_replaced_dialog(bw.dialogs.first(), dialog);
            }
            // Both leave a game this client cannot play on any more, its session over or its link
            // given up on, so no other player can be told through the game and the session's own
            // leave handling speaks for it.
            Intent::LeaveGame | Intent::AbandonGame => self.out_state.leave_game = true,
            // A sandbox game has nobody else in it to tell, so leaving one just ends its loop.
            Intent::Sandbox(SandboxCommand::Leave) => self.out_state.leave_game = true,
            Intent::Practise(PractiseAsk::Begin { side }) => {
                let Some(replay) = bw.replay else {
                    return;
                };
                let playback = replay.playback;
                let speed = (playback.speed_index, playback.multiplier);
                // The position is taken as the replay steps the frame it is paused on, so it has to
                // play for that.
                if sandbox_practise::begin(side, speed) {
                    replay_commands.push(ReplayCommand::Speed {
                        speed_index: playback.speed_index,
                        multiplier: playback.multiplier,
                        paused: false,
                    });
                }
            }
            Intent::Practise(PractiseAsk::Cancel) => {
                replay_commands.extend(sandbox_practise::cancel());
            }
            Intent::Sandbox(command) => {
                let screen = self.ctx.viewport_rect();
                if let Some(action) = sandbox_controls::action_for(command, bw, screen) {
                    crate::bw_scr::sandbox::queue(action);
                }
            }
            Intent::QuitGame => dialog_hook::begin_quit(bw.dialogs.first()),
            Intent::SetPaused(paused) => {
                dialog_hook::set_paused(bw.dialogs.first(), paused, bw.pause_control)
            }
            // The game's result is already reported by the time the card is up, so a result dialog
            // that has no End Mission to press is left by ending the game loop instead, rather than
            // keeping the player in a game they asked to leave.
            Intent::EndMission(dialog) => {
                if !dialog_hook::end_mission(bw.dialogs.first(), dialog) {
                    self.out_state.leave_game = true;
                }
            }
            Intent::OpenGameMenu => dialog_hook::open_game_menu(bw.dialogs.first()),
            Intent::OpenObjectives => dialog_hook::open_objectives(bw.dialogs.first()),
            Intent::Seek(frame) => {
                self.last_requested_seek = Some(frame);
                replay_commands.push(ReplayCommand::Seek { frame });
            }
            Intent::LookAt(point) => {
                self.pending_look_at = self.last_requested_seek.map(|frame| PendingLookAt {
                    frame,
                    point,
                    asked: Instant::now(),
                });
            }
            Intent::LookAtMinimapPoint(point) => {
                let (map_width, map_height) = bw.map_size;
                let minimap = self
                    .minimap_place
                    .and_then(|place| MinimapMap::shown_at(place, map_width, map_height));
                if let Some(minimap) = minimap {
                    self.out_state.look_at = Some(minimap.map_point(point));
                }
            }
            Intent::SetSpeed {
                speed_index,
                multiplier,
                paused,
            } => replay_commands.push(ReplayCommand::Speed {
                speed_index,
                multiplier,
                paused,
            }),
            Intent::ToggleVision { player_id } => self.toggle_player_vision(bw, player_id),
            Intent::SetShowEntireMap(show) => {
                if bw.is_replay_or_obs {
                    self.out_state.show_entire_map = show;
                    self.out_state.viewer_changed_vision = true;
                }
            }
            Intent::SelectProduction { player_id, item } => {
                self.select_production(player_id, item as usize)
            }
            Intent::PickSelectedUnit(index) => {
                let selected = bw.client_selection.iter().flatten();
                let alone = selected.clone().count() == 1;
                if let Some(&unit) = selected.clone().nth(index) {
                    if alone {
                        self.out_state.look_at = Some(unit.position());
                    } else {
                        self.out_state.select_group = Some(GroupSelection {
                            units: vec![unit],
                            center: false,
                        });
                    }
                }
            }
            Intent::DeselectSelectedUnit(index) => {
                self.narrow_selection(bw, |selected| without_unit(selected, index))
            }
            Intent::PickSelectedKind(index) => {
                self.narrow_selection(bw, |selected| of_same_kind(selected, index, unit_kind))
            }
            Intent::ClearSelection => self.out_state.clear_selection = true,
            Intent::ShowPerspective(track) => {
                crate::first_person::show_perspective(track.map(usize::from))
            }
            Intent::CyclePerspective { forward } => crate::first_person::next_perspective(forward),
            Intent::SetPerspectiveCamera(show) => crate::first_person::set_show_camera(show),
            Intent::SetPerspectiveActions(show) => crate::first_person::set_show_actions(show),
            Intent::FollowSelectedUnit(index) => {
                self.out_state.follow_unit =
                    bw.client_selection.iter().flatten().nth(index).copied();
            }
            Intent::SelectControlGroup { player_id, key } => {
                let now = Instant::now();
                let center = self.last_group_recall.is_some_and(|(player, group, at)| {
                    player == player_id
                        && group == key
                        && now.duration_since(at) < GROUP_DOUBLE_PRESS
                });
                self.last_group_recall = Some((player_id, key, now));
                let units = match &bw.units {
                    Some(units) => game_stats::control_group_units(bw.game, units, player_id, key),
                    None => Vec::new(),
                };
                if !units.is_empty() {
                    self.out_state.select_group = Some(GroupSelection { units, center });
                }
            }
            // Collected by `step` for the game to apply, since the game owns the settings.
            Intent::ChangeSetting(_) => {}
            // Carried out by `step`, which holds the chat settings they act on.
            Intent::Alliances(_) => {}
        }
    }

    /// The players of this game as the disconnect surface names them: everyone in a playing slot,
    /// with the color they are on the map and whether they are on the local player's side.
    ///
    /// Built only for the frames the surface is actually up, because it reads eight slots out of
    /// BW's own tables and clones a name for each of them.
    fn disconnect_roster(
        &self,
        bw: &BwVars,
        status: &DisconnectStatus,
        now: Instant,
    ) -> Vec<disconnect::RosterPlayer> {
        if status.rows(now).is_empty() && status.self_state(now) == netcode_v2::SelfState::Healthy {
            return Vec::new();
        }
        let teams = player_teams(bw);
        let local = bw.local_player_id;
        (0..8u8)
            .filter(|&player_id| is_human_player(bw, player_id as usize))
            .map(|player_id| disconnect::RosterPlayer {
                name: stats::player_name(bw, player_id),
                color: stats::player_color(bw, player_id),
                // A side rather than a declared alliance: `player_teams` is the game's own team
                // numbers where the game type has them and who has mutually allied whom where it
                // does not, which is the only record a melee two-versus-two keeps of itself.
                teammate: player_id != local
                    && usize::from(local) < teams.len()
                    && teams[usize::from(player_id)] == teams[usize::from(local)],
                is_local: player_id == local,
            })
            .collect()
    }

    fn narrow_selection(&mut self, bw: &BwVars, narrow: impl FnOnce(&[Unit]) -> Option<Vec<Unit>>) {
        let selected: Vec<Unit> = bw.client_selection.iter().flatten().copied().collect();
        if let Some(units) = narrow(&selected) {
            self.out_state.select_group = Some(GroupSelection {
                units,
                center: false,
            });
        }
    }

    /// Shows or stops showing the game through a player's eyes.
    ///
    /// The whole group that shares vision with them moves together: half of a shared pair would be a
    /// map neither player sees. Writing the replay visions is enough — BW keeps per-player vision
    /// and exploration of its own, but a replay ignores both.
    fn toggle_player_vision(&mut self, bw: &BwVars, player_id: u8) {
        if player_id >= 8 {
            return;
        }
        let bit = 1u8 << player_id;
        let mask = unsafe { team_vision_mask(bw, player_id) };
        if bw.replay_visions & bit != 0 {
            self.out_state.replay_visions &= !mask;
        } else {
            self.out_state.replay_visions |= mask;
        }
        self.out_state.viewer_changed_vision = true;
        // And it outranks a guess made this same frame about anyone it moved.
        self.out_state.guessed_vision_off &= !mask;
        self.out_state.guessed_vision_on &= !mask;
        // Asking for a player's vision by hand outranks the guess made at the replay's start that
        // they were an observer, so the guess is not made about them again.
        if let Some(auto_disabled) = self
            .player_vision_was_auto_disabled
            .get_mut(player_id as usize)
        {
            *auto_disabled = false;
        }
    }

    /// Builds the matchup bar's view: every player the replay is worth showing, in team order.
    fn build_matchup_view(
        &self,
        bw: &BwVars,
        apm: Option<&ApmStats>,
        setup: Option<&GameSetupInfo>,
    ) -> MatchupView {
        let random_picks = stats::random_picks(bw, setup);
        let players = replay_players_by_team(bw)
            .filter(|&(_team, player_id)| {
                // Players with no units are taken for observers on a UMS map, which have no numbers
                // worth a half of the bar. A team game's players are all shown, since one of them
                // owns the team's units. And a player whose vision the watcher has taken is shown
                // whatever they own, so it is clear where the vision on screen is coming from.
                player_has_units(bw, player_id)
                    || bw.is_shared_control
                    || has_player_vision(bw, player_id)
            })
            .map(|(team, player_id)| unsafe {
                let player = bw.players.add(player_id as usize);
                let random = stats::has_pick(random_picks, player_id);
                matchup_player_view(bw, player, player_id, team, random, apm)
            })
            .collect();
        MatchupView {
            players,
            elapsed_secs: playback_controls::frames_to_seconds(
                bw.game.frame_count(),
                bw.replay
                    .map_or(FASTEST_GAME_SPEED, |replay| replay.game_speed),
            ),
            is_replay: bw.is_replay,
        }
    }

    /// Makes an area the overlay drew interactable by the player, whether or not one of BW's own
    /// menus is on top. Only for the debug window; every other rect the frame owns comes from the
    /// shell.
    fn force_add_ui_rect<T>(&mut self, response: &Option<egui::InnerResponse<T>>) {
        if let Some(res) = response {
            self.ui_rects.push(UiRect {
                area: res.response.rect,
                capture_mouse_scroll: true,
            });
        }
    }

    /// Returns cursor type if cursor is on the overlays.
    /// Specifically prevents the cursor from changing due to units being behind the overlay.
    /// Only ever returns the plain arrow.
    pub fn decide_cursor_type(&self) -> Option<BwCursorType> {
        // While a modal of ours is taking the pointer the sim is usually frozen, and with it BW's
        // per-frame cursor selection, so the cursor would otherwise stay whatever shape it had when
        // the modal came up (a hover or drag cursor over nothing). Pin the plain pointer instead.
        // A BW menu the player is operating lifts the capture, so its own cursor handling runs.
        if self.capture.blocks_game_pointer() {
            return Some(BwCursorType::Arrow);
        }
        if self.mouse_down != [false, false] && self.captured_mouse_down == [false, false] {
            // Mouse is down but not captured by us, don't modify cursor even
            // if it would be on top of overlay.
            // (Not really sure how the conditional should be with the two separate mouse buttons)
            return None;
        }
        // Otherwise if the cursor is on the overlays, return regular arrow.
        let mouse_on_ui = self
            .ui_rects
            .iter()
            .any(|rect| rect.area.contains(self.last_mouse_pos.1));
        if mouse_on_ui {
            return Some(BwCursorType::Arrow);
        }
        None
    }

    /// Decides what of a window message the overlay takes, `first_dialog` being SC:R's dialogs as
    /// the message arrives. If this returns Some(), the message won't be passed to BW.
    pub unsafe fn window_proc(
        &mut self,
        window: HWND,
        msg: u32,
        wparam: usize,
        lparam: isize,
        first_dialog: Option<Dialog>,
    ) -> Option<isize> {
        unsafe {
            use winapi::um::winuser::*;
            // Any hotkey press SC:R was holding activated as this input arrived, and a menu one of
            // them opened is already up. The shell has to know before deciding where the input
            // goes, or a key pressed right after the menu's own goes to SC:R's hidden menu instead
            // of the overlay's.
            if hotkey_presses::activates_waiting_presses(msg)
                && self.sync_native_dialogs(first_dialog)
            {
                self.capture = self.shell.capture();
            }
            // A fresh Alt press, not a repeat of a held one, starts a new chord.
            let fresh_alt = matches!(msg, WM_KEYDOWN | WM_SYSKEYDOWN)
                && wparam as i32 == VK_MENU
                && lparam & (1 << 30) == 0;
            if fresh_alt {
                self.vetoes_layout_switch = false;
            }
            if self.ime_cursor != self.ime_cursor_applied {
                self.ime_cursor_applied = self.ime_cursor;
                self.text_input
                    .update(window, self.ime_cursor.map(|(x, y)| POINT { x, y }));
            }
            match msg {
                // Windows asks the focused window before switching layouts, and turning it down
                // leaves the layout as it was.
                WM_INPUTLANGCHANGEREQUEST if self.vetoes_layout_switch => {
                    debug!("Kept the keyboard layout through an Alt+Shift click the overlay took");
                    self.vetoes_layout_switch = false;
                    Some(0)
                }
                // The window's close button and Alt+F4 ask to close the window, which SC:R answers
                // with its own exit question. The shell asks with its own instead, once the game
                // runs. Either can arrive as the system command or as the close it turns into.
                WM_SYSCOMMAND
                    if wparam & 0xfff0 == SC_CLOSE && self.shell.window_close_requested() =>
                {
                    Some(0)
                }
                WM_CLOSE if self.shell.window_close_requested() => Some(0),
                WM_SIZE => {
                    let w = lparam as i16;
                    let h = (lparam >> 16) as i16;
                    if let (Ok(w), Ok(h)) = (w.try_into(), h.try_into()) {
                        // If something causes the window size be 0, it's probably better
                        // to ignore it that potentially divide by 0 later on..
                        if w != 0 && h != 0 {
                            self.window_size = (w, h);
                        }
                    }
                    None
                }
                WM_MBUTTONDOWN | WM_MBUTTONUP => {
                    let pressed = msg == WM_MBUTTONDOWN;
                    crate::first_person::viewer_used_mouse();
                    crate::first_person::set_viewer_middle_down(pressed);
                    crate::first_person::record_button(MouseButton::Middle, pressed);
                    None
                }
                WM_ACTIVATEAPP => {
                    crate::first_person::record_focus(wparam != 0);
                    None
                }
                WM_MOUSEMOVE => {
                    let x = lparam as i16;
                    let y = (lparam >> 16) as i16;
                    // Windows also sends this without the mouse moving, e.g. when the cursor is
                    // changed or confined, which mustn't count as the viewer using their mouse.
                    if (x, y) != self.last_mouse_pos.0 {
                        crate::first_person::viewer_used_mouse();
                    }
                    let pos = self.window_pos_to_egui(x as i32, y as i32);
                    self.last_mouse_pos = ((x, y), pos);
                    self.events.push(Event::PointerMoved(pos));
                    None
                }
                WM_LBUTTONDOWN | WM_LBUTTONUP | WM_LBUTTONDBLCLK | WM_RBUTTONDOWN
                | WM_RBUTTONUP | WM_RBUTTONDBLCLK => {
                    let (button, button_idx, pressed) = button_change(msg)?;
                    let x = lparam as i16;
                    let y = (lparam >> 16) as i16;
                    let pos = self.window_pos_to_egui(x as i32, y as i32);
                    let over_ui = self.ui_rects.iter().any(|x| x.area.contains(pos));
                    // A double click's second press off the overlay goes to the game untouched.
                    if matches!(msg, WM_LBUTTONDBLCLK | WM_RBUTTONDBLCLK) && !over_ui {
                        if button == PointerButton::Primary && !self.capture.blocks_game_pointer() {
                            self.sandbox_selection_press(true, pos);
                        }
                        return None;
                    }
                    crate::first_person::viewer_used_mouse();
                    let handle = if pressed {
                        over_ui
                    } else {
                        self.captured_mouse_down[button_idx]
                    };
                    self.mouse_down[button_idx] = pressed;
                    if !handle {
                        // BW gets a press only while the overlay isn't taking the pointer, and gets
                        // a release exactly when it got the press: a swallowed release would leave
                        // it mid-drag-select with no way to finish, and an orphan release (press
                        // swallowed, release delivered) is an input sequence BW never expects.
                        let deliver = if pressed {
                            !self.capture.blocks_game_pointer()
                        } else {
                            self.bw_mouse_down[button_idx]
                        };
                        self.bw_mouse_down[button_idx] = pressed && deliver;
                        if pressed && deliver && button == PointerButton::Primary {
                            self.shell.game_took_primary_press(pos);
                        }
                        if deliver {
                            let button = match button_idx {
                                0 => MouseButton::Left,
                                _ => MouseButton::Right,
                            };
                            crate::first_person::record_button(button, pressed);
                        }
                        if deliver && button == PointerButton::Primary {
                            self.sandbox_selection_press(pressed, pos);
                        }
                        return if deliver { None } else { Some(0) };
                    }
                    self.bw_mouse_down[button_idx] = false;
                    self.captured_mouse_down[button_idx] = pressed;
                    if pressed {
                        let held = |key| GetKeyState(key) as u16 & 0x8000 != 0;
                        self.vetoes_layout_switch |= held(VK_MENU) && held(VK_SHIFT);
                    }
                    self.events.push(Event::PointerButton {
                        pos,
                        button,
                        pressed,
                        modifiers: egui::Modifiers {
                            alt: GetKeyState(VK_MENU) & 1 != 0,
                            ctrl: wparam & MK_CONTROL != 0,
                            shift: wparam & MK_SHIFT != 0,
                            mac_cmd: false,
                            command: wparam & MK_CONTROL != 0,
                        },
                    });
                    Some(0)
                }
                WM_MOUSEWHEEL => {
                    crate::first_person::viewer_used_mouse();
                    let x = lparam as i16;
                    let y = (lparam >> 16) as i16;
                    let mut point = POINT {
                        x: x as i32,
                        y: y as i32,
                    };
                    ScreenToClient(window, &mut point);
                    let pos = self.window_pos_to_egui(point.x, point.y);
                    let handle = self
                        .ui_rects
                        .iter()
                        .any(|x| x.capture_mouse_scroll && x.area.contains(pos));
                    if !handle {
                        return if self.capture.blocks_game_pointer() {
                            Some(0)
                        } else {
                            None
                        };
                    }
                    // Scroll amount seems to be fine without any extra scaling
                    let amount = ((wparam >> 16) as i16) as f32;
                    let modifiers = current_egui_modifiers();
                    self.events.push(Event::MouseWheel {
                        unit: egui::MouseWheelUnit::Point,
                        delta: egui::vec2(0.0, amount),
                        // A mouse wheel has no scroll phase; `Move` is the value egui documents for
                        // that case.
                        phase: egui::TouchPhase::Move,
                        modifiers,
                    });
                    Some(0)
                }
                WM_KEYDOWN | WM_KEYUP | WM_SYSKEYDOWN | WM_SYSKEYUP => {
                    let mut modifiers = current_egui_modifiers();
                    let is_syskey = matches!(msg, WM_SYSKEYDOWN | WM_SYSKEYUP);
                    let pressed = matches!(msg, WM_KEYDOWN | WM_SYSKEYDOWN);
                    let vkey = wparam as i32;
                    // In a sandbox game Scroll Lock shows and hides its controls and Pause pauses it
                    // with them, and the game sees neither: its own pause would spend one of the
                    // player's pauses.
                    if matches!(vkey, VK_SCROLL | VK_PAUSE) && crate::game_thread::is_sandbox() {
                        if pressed && lparam & (1 << 30) == 0 {
                            match vkey {
                                VK_SCROLL => {
                                    self.shell.sandbox_hide_key();
                                }
                                _ => {
                                    self.shell.sandbox_pause_key();
                                }
                            }
                        }
                        return Some(0);
                    }
                    // Windows sends an Alt chord as a system key, and F10 too, Alt or not: it is the
                    // key that opens a window's menu bar.
                    modifiers.alt |= is_syskey && vkey != VK_F10;
                    // A key an input method takes for what it composes comes as VK_PROCESSKEY;
                    // what it makes of it arrives as the composition.
                    if vkey == VK_PROCESSKEY && self.ctx.egui_wants_keyboard_input() {
                        return Some(0);
                    }
                    let key = vkey_to_egui_key(vkey);
                    let scan_code = message_scan_code(lparam);
                    let bw_key_down = self.bw_keys_down.get_mut(wparam & 0xff);
                    if !pressed && bw_key_down.is_some_and(std::mem::take) {
                        // A press BW saw gets its release, even when a modal opened since takes
                        // every other key: BW would otherwise keep the key held.
                        if self.capture.blocks_game_key(key) {
                            debug!("Releasing key {vkey:#x} to the game, which saw it pressed");
                        }
                        return None;
                    }
                    if !pressed {
                        if let Some(index) = self
                            .shell_held_keys
                            .iter()
                            .position(|&held| held == scan_code)
                        {
                            self.shell_held_keys.swap_remove(index);
                            return Some(0);
                        }
                    } else if self.shell_held_keys.contains(&scan_code) {
                        // A held key repeating: the shell took the press, so the repeats are its
                        // too, whatever it does with them.
                        if let Some(key) = key {
                            self.shell.key_repeated(key, modifiers);
                        }
                        return Some(0);
                    }
                    // Windows marks a repeat by the key having been down already. The shell is only
                    // offered presses: a repeat of one it did not take belongs to whatever did,
                    // even once a modal has opened that the same key would answer.
                    let fresh_press = pressed && lparam & (1 << 30) == 0;
                    if let Some(key) = key {
                        // SC:R's menu keys are the shell's whatever has the keyboard, and so is
                        // every key while a modal whose buttons answer to keys is up: they type
                        // nothing, and a focused control would otherwise take the key that is meant
                        // for one of the buttons. The shell leaves what it has no use for, such as a
                        // focused slider's arrow keys, to go on to the control.
                        if fresh_press
                            && (hotkeys::is_game_menu_key(key, modifiers)
                                || self
                                    .shell
                                    .top_modal()
                                    .is_some_and(ModalId::buttons_answer_to_keys))
                            && self.shell.key_pressed(key, modifiers)
                        {
                            self.shell_held_keys.push(scan_code);
                            return Some(0);
                        }
                        if !is_syskey && self.ctx.egui_wants_keyboard_input() {
                            self.events.push(Event::Key {
                                key,
                                // Probably fine to leave None, could also be Some(key) even
                                // if it is not what it's supposed to mean. Properly figuring
                                // out the physical key would be too much work.
                                physical_key: None,
                                pressed,
                                // Could get repeat count from param, but egui docs say that
                                // it will be automatically done anyway by egui.
                                repeat: false,
                                modifiers,
                            });
                            return Some(0);
                        }
                        // Nothing focused wanted the key, so the shell gets its turn at it before
                        // the game does. It takes only what it can act on.
                        if fresh_press && self.shell.key_pressed(key, modifiers) {
                            self.shell_held_keys.push(scan_code);
                            return Some(0);
                        }
                    }
                    if self.capture.blocks_game_key(key) {
                        return Some(0);
                    }
                    if pressed && let Some(down) = self.bw_keys_down.get_mut(wparam & 0xff) {
                        *down = true;
                    }
                    None
                }
                // BW forgets every held key when its window loses focus, so a release that comes
                // after is one it no longer expects.
                WM_KILLFOCUS => {
                    self.bw_keys_down = [false; 256];
                    None
                }
                WM_CHAR | WM_SYSCHAR
                    if self.shell_held_keys.contains(&message_scan_code(lparam)) =>
                {
                    Some(0)
                }
                WM_CHAR => {
                    if !self.ctx.egui_wants_keyboard_input() {
                        // Kept from the game only under a modal the player may not chat from:
                        // SC:R opens its chat box from the Enter character.
                        return match self.capture.blocks_game_char() {
                            true => Some(0),
                            false => None,
                        };
                    }
                    self.text_input.char_unit(wparam as u16, &mut self.events);
                    Some(0)
                }
                // What an input method composes goes to the field that has the keyboard, drawn
                // there, rather than to SC:R or the window's own composition window.
                WM_IME_STARTCOMPOSITION if self.ctx.egui_wants_keyboard_input() => Some(0),
                WM_IME_COMPOSITION if self.ctx.egui_wants_keyboard_input() => {
                    self.text_input
                        .composition(window, lparam, &mut self.events);
                    Some(0)
                }
                WM_IME_ENDCOMPOSITION if self.ctx.egui_wants_keyboard_input() => {
                    self.text_input.end_composition(&mut self.events);
                    Some(0)
                }
                WM_IME_CHAR if self.ctx.egui_wants_keyboard_input() => {
                    self.text_input.char_unit(wparam as u16, &mut self.events);
                    Some(0)
                }
                _ => None,
            }
        }
    }

    /// Tells a sandbox game what a primary press or release the game takes on the map asks of
    /// its selection (see [`sandbox_controls::game_pressed`]).
    unsafe fn sandbox_selection_press(&mut self, pressed: bool, pos: Pos2) {
        unsafe {
            let Some(view) = self.sandbox_map_view else {
                return;
            };
            let screen = self.ctx.viewport_rect();
            let now = Instant::now();
            if pressed {
                let double_click =
                    Duration::from_millis(winapi::um::winuser::GetDoubleClickTime().into());
                let double = self.sandbox_last_press.is_some_and(|(at, when)| {
                    now.duration_since(when) < double_click && at.distance(pos) < 4.0
                });
                let ctrl = winapi::um::winuser::GetKeyState(winapi::um::winuser::VK_CONTROL) as u16
                    & 0x8000
                    != 0;
                sandbox_controls::game_pressed(view, screen, double || ctrl);
                self.sandbox_last_press = Some((pos, now));
            } else if let Some((from, _)) = self.sandbox_last_press {
                sandbox_controls::game_released(view, screen, from, pos);
            }
        }
    }

    /// The point of the window's client area that `pos`, in egui's points, is drawn at: the
    /// reverse of [`window_pos_to_egui`](Self::window_pos_to_egui).
    fn egui_pos_to_window(&self, pos: Pos2) -> (i32, i32) {
        let window_w = self.window_size.0 as f32;
        let window_h = self.window_size.1 as f32;
        let screen_w = (self.screen_size.0 as f32).max(1.0);
        let screen_h = (self.screen_size.1 as f32).max(1.0);
        let (x, y) = if self.mouse_scaling {
            const GAME_HEIGHT: f32 = 480.0;
            let game_w = (GAME_HEIGHT * screen_w / screen_h).round().max(1.0);
            let origin_x = ((window_w - game_w) / 2.0).trunc();
            let origin_y = ((window_h - GAME_HEIGHT) / 2.0).trunc();
            (
                origin_x + pos.x / screen_w * game_w,
                origin_y + pos.y / screen_h * GAME_HEIGHT,
            )
        } else {
            let ratio = (screen_w / screen_h) / (window_w / window_h.max(1.0)).max(f32::EPSILON);
            if (ratio - 1.0).abs() < 0.001 {
                (pos.x / screen_w * window_w, pos.y / screen_h * window_h)
            } else if ratio < 1.0 {
                let x_offset = window_w * (1.0 - ratio) * 0.5;
                (
                    x_offset + pos.x / screen_w * window_w * ratio,
                    pos.y / screen_h * window_h,
                )
            } else {
                let ratio = ratio.recip();
                let y_offset = window_h * (1.0 - ratio) * 0.5;
                (
                    pos.x / screen_w * window_w,
                    y_offset + pos.y / screen_h * window_h * ratio,
                )
            }
        };
        (x.round() as i32, y.round() as i32)
    }

    fn window_pos_to_egui(&self, x: i32, y: i32) -> Pos2 {
        if self.mouse_scaling {
            return scaled_mouse_pos_to_egui(
                (x, y),
                (self.window_size.0 as f32, self.window_size.1 as f32),
                (self.screen_size.0 as f32, self.screen_size.1 as f32),
            );
        }
        // If the draw surface is 4:3, but window is 16:9, assumes
        // that the draw surface be centered on the window.
        // (In that case screen_window_ratio will be 0.75)
        // BW shouldn't let the window be resized so that black bars are added to top/bottom
        // instead of left/right, but supporting that for completeness..
        //
        // Also idk if this should just ask BW where the draw surface is placed on
        // window instead of assuming centered.
        let window_w = self.window_size.0 as f32;
        let window_h = self.window_size.1 as f32;
        let screen_w = self.screen_size.0 as f32;
        let screen_h = self.screen_size.1 as f32;

        let screen_window_ratio = (screen_w / screen_h) / (window_w / window_h);
        if (screen_window_ratio - 1.0).abs() < 0.001 {
            Pos2 {
                x: x as f32 / window_w * screen_w,
                y: y as f32 / window_h * screen_h,
            }
        } else if screen_window_ratio < 1.0 {
            let x_offset = window_w * (1.0 - screen_window_ratio) * 0.5;
            let x_div = window_w * screen_window_ratio;
            Pos2 {
                x: (x as f32 - x_offset) / x_div * screen_w,
                y: y as f32 / window_h * screen_h,
            }
        } else {
            let ratio = screen_window_ratio.recip();
            let y_offset = window_h * (1.0 - ratio) * 0.5;
            let y_div = window_h * ratio;
            Pos2 {
                x: x as f32 / window_w * screen_w,
                y: (y as f32 - y_offset) / y_div * screen_h,
            }
        }
    }
}

/// Live controls for how the transparent starting fog draws never-explored terrain.
/// Grain sliders adjust the grain of `tileset`, the current map's.
fn fog_style_debug_ui(ui: &mut egui::Ui, tileset: u16) {
    use super::fog_style::{self, FogStyle, ViewFogStyle};

    fn view_ui(ui: &mut egui::Ui, view: &mut ViewFogStyle) {
        for (value, text) in [
            (&mut view.unexplored_alpha, "Unexplored darkness"),
            (&mut view.boundary_alpha, "Boundary line"),
        ] {
            ui.add(Slider::new(value, 0.0..=1.0).text(text));
        }
        ui.add(Slider::new(&mut view.boundary_width, 0.5..=6.0).text("Boundary width (px)"));
        ui.add(Slider::new(&mut view.boundary_brightness, 0.0..=1.5).text("Boundary brightness"));
        ui.add(
            Slider::new(&mut view.boundary_clearance_start, 0.0..=320.0)
                .text("Boundary shows from (map px from vision)"),
        );
        ui.add(
            Slider::new(&mut view.boundary_clearance_full, 0.0..=320.0)
                .text("Boundary full at (map px from vision, 0 = always)"),
        );
    }

    let mut style = fog_style::fog_style();
    ui.label("Game view");
    view_ui(ui, &mut style.game);
    let index = if (tileset as usize) < style.grain.len() {
        tileset as usize
    } else {
        0
    };
    ui.label(format!("Grain on {}", fog_style::TILESET_NAMES[index]));
    let grain = &mut style.grain[index];
    ui.add(Slider::new(&mut grain.strength, 0.0..=1.0).text("Grain strength"));
    ui.add(Slider::new(&mut grain.scale, 0.25..=4.0).text("Grain scale"));
    if ui.button("Use this grain on every tileset").clicked() {
        let grain = *grain;
        style.grain = [grain; 8];
    }
    ui.separator();
    ui.label("Minimap");
    view_ui(ui, &mut style.minimap);
    ui.separator();
    ui.add(
        Slider::new(&mut style.boundary_smoothing, 0.0..=32.0)
            .text("Boundary smoothing (map px, both)"),
    );
    ui.label("Explored fog is 0.67 darkness.");
    if ui.button("Reset").clicked() {
        style = FogStyle::DEFAULT;
    }
    if ui.button("Log values").clicked() {
        info!("Fog style: {style:?}");
    }
    fog_style::set_fog_style(style);
}

/// Live controls for the on-screen count: how its labels keep their places and move between them,
/// and how workers putting up buildings are grouped, with how far each reach is on the screen as
/// it is now, for a game view `map_view_width` of the map's pixels across.
fn on_screen_count_debug_ui(ui: &mut egui::Ui, map_view_width: u32) {
    use overlay_ui::observer::CountTuning;
    use stats::BuilderGrouping;

    use super::unit_highlights::{self, HighlightLook};

    let mut builders = stats::builder_grouping();
    ui.label("Workers putting up buildings are grouped");
    for (grouping, text) in [
        (BuilderGrouping::Apart, "On their own"),
        (BuilderGrouping::WithGatherers, "With their base's workers"),
        (BuilderGrouping::WithArmy, "As any other unit"),
    ] {
        ui.radio_value(&mut builders, grouping, text);
    }
    ui.separator();
    let mut motion = stats::count_tuning();
    ui.checkbox(&mut motion.keep_up, "Keep the count up without Alt");
    ui.separator();
    ui.label("Groups (32 map px is a tile)");
    ui.add(Slider::new(&mut motion.unit_reach, 16.0..=384.0).text("Reach (map px)"));
    ui.add(
        Slider::new(&mut motion.same_orders_reach, 16.0..=1024.0)
            .text("Reach on the same orders or at rest (map px)"),
    );
    ui.add(
        Slider::new(&mut motion.label_room, 0.0..=256.0)
            .text("Reach at least, zoomed out (screen pt)"),
    );
    ui.add(
        Slider::new(&mut motion.keep_together, 1.0..=2.0)
            .text("Reach kept by units already together (x)"),
    );
    ui.add(Slider::new(&mut motion.regroup_secs, 0.0..=5.0).text("Regroup after (s)"));
    // What the reaches come to on the screen as it is now, as the grouping works them out.
    if map_view_width > 0 {
        let points_per_pixel = ui.ctx().viewport_rect().width() / map_view_width as f32;
        let (reach, same_orders) = motion.reach_on_screen(points_per_pixel);
        // What the reach would be with nothing holding it up, to say which of the two decides.
        let on_the_map = motion.unit_reach * points_per_pixel;
        ui.label(format!(
            "Now: {:.1} tiles across, a tile is {:.0} pt",
            map_view_width as f32 / 32.0,
            32.0 * points_per_pixel,
        ));
        ui.label(if on_the_map >= reach {
            format!("Reach is {reach:.0} pt on screen (decides)")
        } else {
            format!("Reach is {on_the_map:.0} pt on screen, so \"at least\" decides: {reach:.0} pt")
        });
        ui.label(format!(
            "Same orders or at rest: {same_orders:.0} pt on screen"
        ));
    }
    ui.separator();
    ui.label("Labels");
    ui.add(
        Slider::new(&mut motion.slack_share, 0.0..=1.0)
            .text("Slack (share of half the group's size)"),
    );
    ui.add(Slider::new(&mut motion.slack_least, 0.0..=64.0).text("Slack at least (map px)"));
    ui.add(Slider::new(&mut motion.settle_secs, 0.0..=0.5).text("Move time (s)"));
    ui.add(Slider::new(&mut motion.least_speed, 0.0..=600.0).text("Slowest move (map px/s)"));
    ui.separator();
    ui.label("Units of the group pointed at");
    let mut look = unit_highlights::look();
    ui.add(Slider::new(&mut look.lit, 1.0..=3.0).text("Their brightness (no real-time lighting)"));
    if ui.button("Reset").clicked() {
        motion = CountTuning::DEFAULT;
        builders = BuilderGrouping::Apart;
        look = HighlightLook::DEFAULT;
    }
    if ui.button("Log values").clicked() {
        info!("On-screen count: builders {builders:?}, {motion:?}, {look:?}");
    }
    unit_highlights::set_look(look);
    stats::set_count_tuning(motion);
    stats::set_builder_grouping(builders);
}

/// Nothing where there is no unit at `index` or it is the only one: taking the last unit out of a
/// selection is what clearing it is for.
fn without_unit<T: Copy>(selected: &[T], index: usize) -> Option<Vec<T>> {
    if selected.len() < 2 || index >= selected.len() {
        return None;
    }
    let mut units = selected.to_vec();
    units.remove(index);
    Some(units)
}

/// Nothing where there is no unit at `index` or every unit is of its kind already.
fn of_same_kind<T: Copy, K: PartialEq>(
    selected: &[T],
    index: usize,
    kind: impl Fn(T) -> K,
) -> Option<Vec<T>> {
    let wanted = kind(*selected.get(index)?);
    let units: Vec<T> = selected
        .iter()
        .copied()
        .filter(|&unit| kind(unit) == wanted)
        .collect();
    (units.len() < selected.len()).then_some(units)
}

/// What the game's console tells units apart by when one is Ctrl-clicked: its unit type and its
/// owner, and nothing else. A sieged tank is a unit type of its own, so it parts from the unsieged
/// ones; a burrowed, cloaked or hallucinated unit, or one under any spell, keeps its unit type and
/// so stays with the rest of its kind.
fn unit_kind(unit: Unit) -> (bw_dat::UnitId, u8) {
    (unit.id(), unit.player())
}

/// Yields active players `(team, player_id)`, ordered by team and then by slot.
///
/// Every observer surface reads its players from here, which is what keeps a row in one panel
/// lined up with the row for the same player in the next and lets the ones that group by side do
/// it by walking a list rather than by grouping it again.
fn replay_players_by_team(bw: &BwVars) -> impl Iterator<Item = (u8, u8)> + use<> {
    let teams = player_teams(bw);
    let mut ordered: Vec<(u8, u8)> = (0u8..8)
        .filter(|&player_id| is_active_player(bw, player_id as usize))
        .map(|player_id| (teams[player_id as usize], player_id))
        .collect();
    ordered.sort_unstable();
    ordered.into_iter()
}

/// Where practising from the moment the replay `replay` shows stands, with the player the side
/// picker starts on: the viewer's own, if they played in the game, else the one player whose vision
/// alone is shown in `replay_visions`, a mask of game player ids.
fn practise_view(bw: &BwVars, replay: ReplayVars, replay_visions: u8) -> PractiseView {
    let frame = bw.game.frame_count();
    let state = match sandbox_practise::shown(frame) {
        Some(sandbox_practise::Shown::Preparing(done)) => PractiseState::Preparing {
            percent: (done * 100.0).floor().clamp(0.0, 99.0) as u8,
        },
        Some(sandbox_practise::Shown::Opening) => PractiseState::Opening,
        Some(sandbox_practise::Shown::Failed(failure)) => PractiseState::Failed(match failure {
            sandbox_practise::Failure::NotTaken => PractiseFailure::NotTaken,
            sandbox_practise::Failure::MapNotFound => PractiseFailure::MapNotFound,
            sandbox_practise::Failure::NotOpened => PractiseFailure::NotOpened,
        }),
        None if crate::game_thread::is_ums() => {
            PractiseState::Unavailable(PractiseUnavailable::MapSettings)
        }
        // The replay steps no frame past its last, where the position would be taken.
        None if frame.saturating_add(1) >= replay.end_frame => {
            PractiseState::Unavailable(PractiseUnavailable::AtEnd)
        }
        None => PractiseState::Ready,
    };
    let own = crate::game_thread::local_user_id().and_then(|me| {
        let data = crate::game_thread::sbat_replay_data()?;
        (0..8u8)
            .find(|&x| data.user_ids[usize::from(x)] == me && is_active_player(bw, usize::from(x)))
    });
    let watched = (replay_visions.count_ones() == 1)
        .then(|| replay_visions.trailing_zeros() as u8)
        .filter(|&x| is_active_player(bw, usize::from(x)));
    PractiseView {
        state,
        default_side: own.or(watched),
    }
}

/// Whether this slot is one the game is being played from, as opposed to an empty one or an
/// observer.
fn is_active_player(bw: &BwVars, player_id: usize) -> bool {
    unsafe { matches!((*bw.players.add(player_id)).player_type, 1 | 2) }
}

/// Whether this slot is a person rather than a computer or an empty one. The narrower of the two
/// tests: a computer never loses a connection, so it is never one of the players a game is waiting
/// on.
fn is_human_player(bw: &BwVars, player_id: usize) -> bool {
    unsafe { (*bw.players.add(player_id)).player_type == 2 }
}

/// Which side each of the game's eight slots is on.
///
/// The game's own team numbers when the game type has them. A melee map has none — every slot's
/// team stays zero however the players lined up — so those games are grouped by who has allied
/// whom instead, which is the only record of a two-versus-two played on a melee map that the
/// simulation actually keeps.
fn player_teams(bw: &BwVars) -> [u8; 8] {
    let mut teams = [0u8; 8];
    let mut any_team = false;
    for (player_id, team) in teams.iter_mut().enumerate() {
        if !is_active_player(bw, player_id) {
            continue;
        }
        *team = unsafe { (*bw.players.add(player_id)).team };
        any_team |= *team != 0;
    }
    if any_team {
        return numbered_from_one(teams, |player_id| is_active_player(bw, player_id));
    }
    alliance_teams(bw)
}

/// Renumbers the active slots' sides 1, 2, 3 in the order of the game's own numbers, which is what
/// every surface names them by: the game's numbers can start at zero or skip, and a watcher reads
/// "Team 0" or a missing "Team 2" as a mistake.
fn numbered_from_one(teams: [u8; 8], active: impl Fn(usize) -> bool) -> [u8; 8] {
    let mut seen: Vec<u8> = (0..8)
        .filter(|&player_id| active(player_id))
        .map(|player_id| teams[player_id])
        .collect();
    seen.sort_unstable();
    seen.dedup();
    let mut numbered = [0u8; 8];
    for (player_id, team) in numbered.iter_mut().enumerate() {
        if active(player_id) {
            let position = seen
                .iter()
                .position(|&raw| raw == teams[player_id])
                .unwrap_or(0);
            *team = position as u8 + 1;
        }
    }
    numbered
}

/// Groups the active slots by who they are mutually allied with, numbering the groups in slot
/// order so a side is called after where it sits rather than after an empty slot beside it.
///
/// A one-way alliance is not a side: a player who has allied someone who has not allied them back
/// is fighting alone, whatever they have declared.
fn alliance_teams(bw: &BwVars) -> [u8; 8] {
    let mut teams = [0u8; 8];
    let mut next = 1u8;
    for player_id in 0..8 {
        if teams[player_id] != 0 || !is_active_player(bw, player_id) {
            continue;
        }
        let group = next;
        next += 1;
        for (other, team) in teams.iter_mut().enumerate().skip(player_id) {
            if *team != 0 || !is_active_player(bw, other) {
                continue;
            }
            if other == player_id || mutually_allied(bw, player_id, other) {
                *team = group;
            }
        }
    }
    teams
}

/// Whether two slots have each declared the other an ally.
fn mutually_allied(bw: &BwVars, a: usize, b: usize) -> bool {
    unsafe {
        let alliances = &(**bw.game).alliances;
        alliances[a][b] != 0 && alliances[b][a] != 0
    }
}

fn player_has_units(bw: &BwVars, player_id: u8) -> bool {
    unsafe { !(*bw.first_player_unit.add(player_id as usize)).is_null() }
}

fn has_player_vision(bw: &BwVars, player_id: u8) -> bool {
    match 1u8.checked_shl(player_id as u32) {
        Some(bit) => bw.replay_visions & bit != 0,
        None => true,
    }
}

/// The game speed a live game is played at, which is what turns its frame count into the clock the
/// matchup bar shows. A replay carries its own recorded speed instead.
pub const FASTEST_GAME_SPEED: u8 = 6;

/// Reads one player's half of the matchup bar off the game.
unsafe fn matchup_player_view(
    bw: &BwVars,
    player: *mut bw::Player,
    player_id: u8,
    team: u8,
    random: bool,
    apm: Option<&ApmStats>,
) -> MatchupPlayerView {
    unsafe {
        let game = bw.game;
        let supply = game_stats::supply(game, player_id);
        let color = bw::player_color(
            game,
            bw.main_palette,
            bw.use_rgb_colors,
            bw.rgb_colors,
            player_id,
        );
        let mut name = bw::player_name(player);
        if name.is_empty() {
            name = format!("Player {}", player_id + 1).into();
        }
        MatchupPlayerView {
            player_id,
            team,
            name: name.into_owned(),
            color: Color32::from_rgb(color[0], color[1], color[2]),
            race: stats::player_race(bw, player_id),
            random,
            vision: has_player_vision(bw, player_id),
            minerals: game.minerals(player_id),
            gas: game.gas(player_id),
            supply_used: supply.used,
            supply_max: supply.max,
            // Every race's worker is counted, since a dark archon can take another race's.
            workers: [bw_dat::unit::SCV, bw_dat::unit::PROBE, bw_dat::unit::DRONE]
                .into_iter()
                .map(|worker| game.completed_count(player_id, worker))
                .sum(),
            apm: apm
                .map(|stats| stats.player_recent_apm(player_id))
                .unwrap_or(0),
        }
    }
}

/// Returns mask containing all player bits that this player has given/receives vision to,
/// as long as all players in the group share vision both ways.
/// If there is one-way vision somewhere, returns just `1 << player_id`
///
/// So that entire team's vision is toggled at once.
unsafe fn team_vision_mask(bw: &BwVars, player_id: u8) -> u8 {
    unsafe {
        if player_id >= 8 {
            return 0;
        }
        let default_value = 1u8 << player_id;
        let mask = (**bw.game).visions[player_id as usize] as u8;
        for i in 0..8 {
            if mask & (1 << i) != 0 && (**bw.game).visions[i] != mask as u32 {
                return default_value;
            }
        }
        mask
    }
}

fn control_type_name(ty: u16) -> Cow<'static, str> {
    match ty {
        0x0 => "Dialog",
        0x1 => "Default button",
        0x2 => "Button",
        0x3 => "Option",
        0x4 => "Checkbox",
        0x5 => "Image",
        0x6 => "Slider",
        0x7 => "Scroll bar",
        0x8 => "Textbox",
        0x9 => "Label (Left)",
        0xa => "Label (Center)",
        0xb => "Label (Right)",
        0xc => "Listbox",
        0xd => "Dropdown",
        0xe => "Video",
        0xf => "Webui",
        _ => return format!("Type_{ty:02x}").into(),
    }
    .into()
}

/// Whether a letter key is down on the keyboard right now, with the game's own window in front: a
/// key held after switching away is no longer held at the game. Read from the keyboard rather than
/// from key messages, which a switch away can leave without their key-up. Keys other than letters
/// are never reported down.
fn letter_key_is_down(key: egui::Key) -> bool {
    use winapi::um::processthreadsapi::GetCurrentProcessId;
    use winapi::um::winuser::{GetAsyncKeyState, GetForegroundWindow, GetWindowThreadProcessId};

    let name = key.name();
    let [letter] = name.as_bytes() else {
        return false;
    };
    if !letter.is_ascii_uppercase() {
        return false;
    }
    unsafe {
        let mut process = 0;
        GetWindowThreadProcessId(GetForegroundWindow(), &mut process);
        process == GetCurrentProcessId()
            && GetAsyncKeyState(i32::from(*letter)) as u16 & 0x8000 != 0
    }
}

fn current_egui_modifiers() -> egui::Modifiers {
    use winapi::um::winuser::*;

    unsafe {
        let alt_down = GetKeyState(VK_MENU) as u16 & 0x8000 != 0;
        let ctrl_down = GetKeyState(VK_CONTROL) as u16 & 0x8000 != 0;
        let shift_down = GetKeyState(VK_SHIFT) as u16 & 0x8000 != 0;
        egui::Modifiers {
            alt: alt_down,
            ctrl: ctrl_down,
            shift: shift_down,
            mac_cmd: false,
            command: ctrl_down,
        }
    }
}

fn vkey_to_egui_key(key: i32) -> Option<Key> {
    use egui::Key::*;
    use winapi::um::winuser::*;

    Some(match key {
        VK_DOWN => ArrowDown,
        VK_LEFT => ArrowLeft,
        VK_RIGHT => ArrowRight,
        VK_UP => ArrowUp,
        VK_ESCAPE => Escape,
        VK_TAB => Tab,
        VK_BACK => Backspace,
        VK_RETURN => Enter,
        VK_SPACE => Space,
        VK_INSERT => Insert,
        VK_DELETE => Delete,
        VK_HOME => Home,
        VK_END => End,
        VK_PRIOR => PageUp,
        VK_NEXT => PageDown,
        VK_SUBTRACT | VK_OEM_MINUS => Minus,
        VK_ADD => Plus,
        // The punctuation keys as a US layout places them, which is where SC:R's own bindings for
        // them sit.
        VK_OEM_PLUS => Equals,
        VK_OEM_COMMA => Comma,
        VK_OEM_PERIOD => Period,
        VK_OEM_1 => Semicolon,
        VK_OEM_2 => Slash,
        VK_OEM_3 => Backtick,
        VK_OEM_4 => OpenBracket,
        VK_OEM_5 => Backslash,
        VK_OEM_6 => CloseBracket,
        VK_OEM_7 => Quote,
        0x30 | VK_NUMPAD0 => Num0,
        0x31 | VK_NUMPAD1 => Num1,
        0x32 | VK_NUMPAD2 => Num2,
        0x33 | VK_NUMPAD3 => Num3,
        0x34 | VK_NUMPAD4 => Num4,
        0x35 | VK_NUMPAD5 => Num5,
        0x36 | VK_NUMPAD6 => Num6,
        0x37 | VK_NUMPAD7 => Num7,
        0x38 | VK_NUMPAD8 => Num8,
        0x39 | VK_NUMPAD9 => Num9,
        0x41 => A,
        0x42 => B,
        0x43 => C,
        0x44 => D,
        0x45 => E,
        0x46 => F,
        0x47 => G,
        0x48 => H,
        0x49 => I,
        0x4a => J,
        0x4b => K,
        0x4c => L,
        0x4d => M,
        0x4e => N,
        0x4f => O,
        0x50 => P,
        0x51 => Q,
        0x52 => R,
        0x53 => S,
        0x54 => T,
        0x55 => U,
        0x56 => V,
        0x57 => W,
        0x58 => X,
        0x59 => Y,
        0x5a => Z,
        VK_F1 => F1,
        VK_F2 => F2,
        VK_F3 => F3,
        VK_F4 => F4,
        VK_F5 => F5,
        VK_F6 => F6,
        VK_F7 => F7,
        VK_F8 => F8,
        VK_F9 => F9,
        VK_F10 => F10,
        VK_F11 => F11,
        VK_F12 => F12,
        VK_F13 => F13,
        VK_F14 => F14,
        VK_F15 => F15,
        VK_F16 => F16,
        VK_F17 => F17,
        VK_F18 => F18,
        VK_F19 => F19,
        VK_F20 => F20,
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::{
        MinimapMap, MinimapPlace, button_change, numbered_from_one, of_same_kind,
        scaled_mouse_pos_to_egui, without_unit,
    };

    use egui::pos2;

    #[test]
    fn the_second_press_of_a_double_click_is_a_press() {
        use winapi::um::winuser::*;
        for (down, double, up) in [
            (WM_LBUTTONDOWN, WM_LBUTTONDBLCLK, WM_LBUTTONUP),
            (WM_RBUTTONDOWN, WM_RBUTTONDBLCLK, WM_RBUTTONUP),
        ] {
            let (button, index, pressed) = button_change(down).unwrap();
            assert!(pressed);
            assert_eq!(button_change(double), Some((button, index, true)));
            assert_eq!(button_change(up), Some((button, index, false)));
        }
        assert_eq!(button_change(WM_MOUSEMOVE), None);
    }

    #[test]
    fn the_control_the_game_draws_the_map_in_is_all_map() {
        // A map twice as wide as it is tall, 128 tiles by 64: the game has made the control it
        // draws it in as much wider than it is tall.
        let control = MinimapPlace {
            rect: egui::Rect::from_min_size(pos2(10.0, 500.0), egui::vec2(256.0, 128.0)),
            is_the_map: true,
        };
        let minimap = MinimapMap::shown_at(control, 4096, 2048).unwrap();
        assert_eq!(minimap.area, control.rect);
        // A quarter of the way down the control is a quarter of the way down the map.
        let point = minimap.map_point(pos2(138.0, 532.0));
        assert_eq!((point.x, point.y), (2048, 512));
        // And back: a place on the map is where the control shows it, off the control for a
        // place off the map.
        assert_eq!(minimap.screen_point((2048.0, 512.0)), pos2(138.0, 532.0));
        assert_eq!(minimap.screen_point((4096.0, 2048.0)), pos2(266.0, 628.0));
        assert_eq!(minimap.screen_point((-64.0, 2112.0)), pos2(6.0, 632.0));
        // The square a dialog without that control leaves has the map fitted into it.
        let square = MinimapPlace {
            rect: egui::Rect::from_min_size(pos2(10.0, 500.0), egui::vec2(200.0, 200.0)),
            is_the_map: false,
        };
        let fitted = MinimapMap::shown_at(square, 4096, 2048).unwrap();
        assert_eq!(
            fitted.area,
            egui::Rect::from_min_max(pos2(10.0, 550.0), pos2(210.0, 650.0))
        );
        // No map, or nowhere it is shown, is no minimap to point at.
        assert!(MinimapMap::shown_at(control, 0, 2048).is_none());
        let nowhere = MinimapPlace {
            rect: egui::Rect::from_min_size(pos2(10.0, 500.0), egui::vec2(0.0, 0.0)),
            ..control
        };
        assert!(MinimapMap::shown_at(nowhere, 4096, 2048).is_none());
    }

    #[test]
    fn a_place_on_the_minimap_is_the_same_share_of_the_map_shown_there() {
        // A map twice as wide as it is tall, in a square 200 points across: it fills the square's
        // width and the middle half of its height.
        let square = egui::Rect::from_min_size(pos2(10.0, 500.0), egui::vec2(200.0, 200.0));
        let minimap = MinimapMap::fitted(square, 4096, 2048).unwrap();
        assert_eq!(
            minimap.area,
            egui::Rect::from_min_max(pos2(10.0, 550.0), pos2(210.0, 650.0))
        );
        let point = minimap.map_point(pos2(110.0, 575.0));
        assert_eq!((point.x, point.y), (2048, 512));
        // In the square but off the map's edge, it is kept to the map.
        let point = minimap.map_point(pos2(250.0, 510.0));
        assert_eq!((point.x, point.y), (4095, 0));
        // A tall map stands in the middle of the square's width, and a square one fills it.
        let tall = MinimapMap::fitted(square, 2048, 4096).unwrap();
        assert_eq!(
            tall.area,
            egui::Rect::from_min_max(pos2(60.0, 500.0), pos2(160.0, 700.0))
        );
        assert_eq!(MinimapMap::fitted(square, 4096, 4096).unwrap().area, square);
        // No map, or nowhere to show it, is no minimap to point at.
        assert!(MinimapMap::fitted(square, 0, 0).is_none());
        let nowhere = egui::Rect::from_min_size(pos2(10.0, 500.0), egui::vec2(0.0, 0.0));
        assert!(MinimapMap::fitted(nowhere, 4096, 4096).is_none());
    }

    #[test]
    fn scaled_mouse_positions_are_read_from_the_box_in_the_middle_of_the_window() {
        // A 16:9 window 1600x900, drawn 1600x900 points: the box is 853x480 game pixels.
        let window = (1600.0, 900.0);
        let screen = (1600.0, 900.0);
        let origin = ((1600 - 853) / 2, (900 - 480) / 2);
        assert_eq!(
            scaled_mouse_pos_to_egui(origin, window, screen),
            pos2(0.0, 0.0)
        );
        let middle = scaled_mouse_pos_to_egui((origin.0 + 426, origin.1 + 240), window, screen);
        assert!(
            (middle.x - 799.06).abs() < 0.01 && middle.y == 450.0,
            "{middle:?}"
        );
        // Outside the box is the box's edge, as the game clamps it.
        assert_eq!(
            scaled_mouse_pos_to_egui((0, 0), window, screen),
            pos2(0.0, 0.0)
        );
    }

    #[test]
    fn sides_are_numbered_from_one_in_the_games_own_order() {
        let active = |player_id: usize| player_id < 4;
        assert_eq!(
            numbered_from_one([0, 0, 1, 1, 0, 0, 0, 0], active),
            [1, 1, 2, 2, 0, 0, 0, 0]
        );
        // Numbers that skip are closed up, and empty slots keep no side.
        assert_eq!(
            numbered_from_one([3, 1, 3, 1, 7, 7, 7, 7], active),
            [2, 1, 2, 1, 0, 0, 0, 0]
        );
    }

    /// A selection read as (unit type, owner) pairs, the two things `unit_kind` reads.
    const MIXED: [(u16, u8); 5] = [(0x5, 0), (0x1e, 0), (0x5, 1), (0x5, 0), (0x0, 0)];

    #[test]
    fn deselecting_takes_out_only_that_unit_and_keeps_the_order() {
        assert_eq!(
            without_unit(&MIXED, 1),
            Some(vec![(0x5, 0), (0x5, 1), (0x5, 0), (0x0, 0)])
        );
        assert_eq!(
            without_unit(&MIXED, 4),
            Some(vec![(0x5, 0), (0x1e, 0), (0x5, 1), (0x5, 0)])
        );
    }

    #[test]
    fn deselecting_leaves_a_unit_selected_alone_as_it_is() {
        assert_eq!(without_unit(&[(0x5, 0)], 0), None);
    }

    #[test]
    fn a_click_past_the_end_of_the_selection_changes_nothing() {
        assert_eq!(without_unit(&MIXED, MIXED.len()), None);
        assert_eq!(of_same_kind(&MIXED, MIXED.len(), |unit| unit), None);
    }

    #[test]
    fn picking_a_kind_keeps_that_owners_units_of_that_type() {
        // An unsieged tank keeps the same player's unsieged tanks: not the sieged one, and not the
        // other player's.
        assert_eq!(
            of_same_kind(&MIXED, 0, |unit| unit),
            Some(vec![(0x5, 0), (0x5, 0)])
        );
        assert_eq!(of_same_kind(&MIXED, 1, |unit| unit), Some(vec![(0x1e, 0)]));
        assert_eq!(of_same_kind(&MIXED, 2, |unit| unit), Some(vec![(0x5, 1)]));
    }

    #[test]
    fn picking_a_kind_changes_nothing_where_the_selection_is_all_that_kind() {
        assert_eq!(of_same_kind(&[(0x5, 0), (0x5, 0)], 1, |unit| unit), None);
        assert_eq!(of_same_kind(&[(0x5, 0)], 0, |unit| unit), None);
    }
}
