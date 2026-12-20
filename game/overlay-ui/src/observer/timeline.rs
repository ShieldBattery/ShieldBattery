//! The timeline feed: the handful of things that happened that are worth putting a clock on.
//!
//! The lower of the two left-hand wings, at the kit's ambient tier. Newest at the top, because a
//! watcher glancing at it is asking what just happened rather than reading the game's history from
//! the beginning, and the feed is a fixed six rows tall whether or not it is full: a panel that grew
//! a row every time something happened would push everything under it around all game.
//!
//! A row names the thing it is about with the game's own icon and, where the host has one, the
//! game's own name for it. A host with no icon atlas draws the icon's number instead, which is
//! enough to judge the layout.
//!
//! In a replay a row is also a way back to its moment: clicking one moves playback to just before
//! it, so the watcher sees it happen rather than arriving after it has.
//!
//! The title row carries a button for each [`EventGroup`], which takes that sort of event out of the
//! feed and puts it back. The rows are dealt from what is left, so a feed of battles alone reaches
//! six battles back rather than showing the gaps between them.

use egui::{Align, Color32, Context, Id, Painter, Rect, Sense, Shape, Stroke, Ui, Vec2, vec2};
use serde::{Deserialize, Serialize};

use crate::kit::text::{self, BodyWeight};
use crate::kit::theme;
use crate::kit::{tiers, widgets};
use crate::observer::dock::{RowState, paint_chip_face};
use crate::observer::{
    EdgeCursor, ProductionIcon, STAT_ROW_GAP, Wing, centred, game_clock, paint_player_dot,
    paint_text, paint_tile_chrome, wing_panel,
};
use crate::shell::Panel;
use crate::{tr, tr_plural};

/// How wide the panel is, in overlay points.
pub const PANEL_WIDTH: f32 = 474.0;

/// The room inside the panel's chrome.
const CONTENT_WIDTH: f32 = 450.0;

/// How many rows the feed is, full or not.
const ROWS: usize = 6;

/// The fewest rows the feed is drawn with. A feed of fewer is a scrap of it rather than the feed,
/// and has no room on this screen: the room goes to the panels around it instead.
const MIN_ROWS: usize = 3;

/// Height of one row.
const ROW_HEIGHT: f32 = 24.0;

/// Width the clock at the head of a row is laid out in.
const TIME_WIDTH: f32 = 46.0;

/// Gap between the clock and the bar of the player's own color.
const TIME_GAP: f32 = 8.0;

/// Gap between that bar and the icon.
const BAR_GAP: f32 = 8.0;

/// Side of the icon tile.
const ICON: f32 = 18.0;

/// Gap between the icon and the text.
const ICON_GAP: f32 = 8.0;

/// What is left of the row for the text, which is where a translated line runs out of room first.
const TEXT_WIDTH: f32 =
    CONTENT_WIDTH - TIME_WIDTH - TIME_GAP - DOT_COLUMN - BAR_GAP - ICON - ICON_GAP;

// A row whose cells took more than the panel holds would leave its text nowhere to go.
const _: () = assert!(TEXT_WIDTH > 0.0);

/// Text size of the clock at the head of a row, and of the line beside it.
const TIME_SIZE: f32 = 13.0;
const TEXT_SIZE: f32 = 13.5;

/// Diameter of the dot saying whose event a row is. A dot rather than a bar: the rows are a feed
/// rather than a table, and a column of bars would read as a table's first column.
const DOT: f32 = 8.0;

/// Width of the column the dot stands in, which the dot overhangs on both sides.
const DOT_COLUMN: f32 = 4.0;

/// Text size of the icon's number, for a host with no atlas to draw it from.
const ICON_TEXT_SIZE: f32 = 10.0;

/// Side of the title row's filter buttons, which is the keycap's beside them, and the gaps between
/// two of them and between the last of them and the keycap.
const FILTER_BUTTON: f32 = 20.0;
const FILTER_GAP: f32 = 3.0;
const FILTER_KEY_GAP: f32 = 10.0;

/// Side of the square a filter button's glyph is drawn in.
const FILTER_GLYPH: f32 = 13.0;

/// What happened.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum TimelineEventKind {
    /// A building finished.
    BuildingCompleted,
    /// A resource depot finished away from the player's own start location, which is the one
    /// building completion that changes the shape of the game rather than the shape of a base.
    ExpansionTaken,
    UpgradeCompleted,
    TechStarted,
    TechCompleted,
    /// A fight the player's side came out of ahead: it lost a smaller share of what it brought than
    /// the other side did of its own. `lost` is what the side lost, and `killed` what the sides it
    /// fought lost.
    FightWon {
        degree: FightDegree,
        lost: u32,
        killed: u32,
    },
    /// A fight both sides lost about as much of their own in, told from the player's side.
    FightEven {
        lost: u32,
        killed: u32,
    },
    /// A run on another player's workers, by the player who made it.
    WorkersKilled {
        count: u16,
    },
    /// Workers the player lost all at once, where who killed them can't be told.
    WorkersLost {
        count: u16,
    },
    /// Another player's resource depot, destroyed by the player.
    BaseDestroyed,
    /// The player's own resource depot, destroyed where who did it can't be told.
    BaseLost,
}

/// How far ahead a fight's winner came out of it.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum FightDegree {
    Close,
    Clear,
    Decisive,
}

impl TimelineEventKind {
    /// What the row says happened, in a game where nobody shares a side. The thing it happened to
    /// is named by the icon beside it.
    pub(crate) fn label(self) -> String {
        match self {
            TimelineEventKind::BuildingCompleted => tr!("observer.eventBuilt", "Built"),
            TimelineEventKind::ExpansionTaken => tr!("observer.eventExpansion", "Expansion"),
            TimelineEventKind::UpgradeCompleted => {
                tr!("observer.eventUpgradeDone", "Upgrade complete")
            }
            TimelineEventKind::TechStarted => tr!("observer.eventTechStarted", "Research started"),
            TimelineEventKind::TechCompleted => tr!("observer.eventTechDone", "Research complete"),
            TimelineEventKind::FightWon { degree, .. } => match degree {
                FightDegree::Close => tr!("observer.eventFightWonClose", "Narrowly won a fight"),
                FightDegree::Clear => tr!("observer.eventFightWonClear", "Won a fight"),
                FightDegree::Decisive => {
                    tr!("observer.eventFightWonDecisive", "Won a fight decisively")
                }
            },
            TimelineEventKind::FightEven { .. } => tr!("observer.eventFightEven", "Even fight"),
            TimelineEventKind::WorkersKilled { count } => tr_plural!(
                "observer.eventWorkersKilled",
                u64::from(count),
                one = "Killed {{count}} worker",
                other = "Killed {{count}} workers"
            ),
            TimelineEventKind::WorkersLost { count } => tr_plural!(
                "observer.eventWorkersLost",
                u64::from(count),
                one = "Lost {{count}} worker",
                other = "Lost {{count}} workers"
            ),
            TimelineEventKind::BaseDestroyed => {
                tr!("observer.eventBaseDestroyed", "Destroyed a base")
            }
            TimelineEventKind::BaseLost => tr!("observer.eventBaseLost", "Lost a base"),
        }
    }

    /// What the row says happened, where the player shares a side with others as `team`: a fight is
    /// won by a side, whichever of its players did the most killing in it.
    fn team_label(self, team: u8) -> String {
        let team = super::team_name(team);
        match self {
            TimelineEventKind::FightWon { degree, .. } => match degree {
                FightDegree::Close => tr!(
                    "observer.eventTeamFightWonClose",
                    "{{team}} narrowly won a fight",
                    team = team
                ),
                FightDegree::Clear => {
                    tr!(
                        "observer.eventTeamFightWonClear",
                        "{{team}} won a fight",
                        team = team
                    )
                }
                FightDegree::Decisive => tr!(
                    "observer.eventTeamFightWonDecisive",
                    "{{team}} won a fight decisively",
                    team = team
                ),
            },
            other => other.label(),
        }
    }

    /// What a fight came to, quieter beside the line saying how it went, so the judgment can be
    /// checked against it. Nothing for the kinds that are not fights.
    pub(crate) fn detail(self) -> Option<String> {
        match self {
            TimelineEventKind::FightWon { lost, killed, .. }
            | TimelineEventKind::FightEven { lost, killed } => Some(tr!(
                "observer.eventFightTrade",
                "lost {{lost}}, killed {{killed}}",
                lost = lost,
                killed = killed
            )),
            _ => None,
        }
    }

    /// The sort of event this is.
    pub fn group(self) -> EventGroup {
        match self {
            TimelineEventKind::FightWon { .. }
            | TimelineEventKind::FightEven { .. }
            | TimelineEventKind::WorkersKilled { .. }
            | TimelineEventKind::WorkersLost { .. }
            | TimelineEventKind::BaseDestroyed
            | TimelineEventKind::BaseLost => EventGroup::Battles,
            TimelineEventKind::UpgradeCompleted
            | TimelineEventKind::TechStarted
            | TimelineEventKind::TechCompleted => EventGroup::Upgrades,
            TimelineEventKind::BuildingCompleted | TimelineEventKind::ExpansionTaken => {
                EventGroup::Buildings
            }
        }
    }

    /// Whether this is a fight, won or even.
    pub fn is_fight(self) -> bool {
        matches!(
            self,
            TimelineEventKind::FightWon { .. } | TimelineEventKind::FightEven { .. }
        )
    }

    /// Whether a row of this kind names the thing it is about, as a building or a research does.
    /// The others say everything in their own line, and the thing beside them is only an icon:
    /// what a fight was fought with, whose workers were lost.
    pub fn names_its_subject(self) -> bool {
        matches!(
            self,
            TimelineEventKind::BuildingCompleted
                | TimelineEventKind::ExpansionTaken
                | TimelineEventKind::UpgradeCompleted
                | TimelineEventKind::TechStarted
                | TimelineEventKind::TechCompleted
        )
    }
}

/// A sort of event, which the feed can be told to leave out.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum EventGroup {
    /// Fights, and what was destroyed in an attack: workers, and bases.
    Battles,
    /// Upgrades and research.
    Upgrades,
    /// What was built, expansions included.
    Buildings,
}

impl EventGroup {
    /// Every group, in the order the title row has their buttons in.
    pub const ALL: [EventGroup; 3] = [
        EventGroup::Battles,
        EventGroup::Upgrades,
        EventGroup::Buildings,
    ];

    /// What the group is called, and what is in it.
    fn describe(self) -> (String, String) {
        match self {
            EventGroup::Battles => (
                tr!("observer.timelineBattles", "Battles"),
                tr!(
                    "observer.timelineBattlesHint",
                    "Fights, killed workers and destroyed bases"
                ),
            ),
            EventGroup::Upgrades => (
                tr!("observer.timelineUpgrades", "Upgrades"),
                tr!("observer.timelineUpgradesHint", "Upgrades and research"),
            ),
            EventGroup::Buildings => (
                tr!("observer.timelineBuildings", "Buildings"),
                tr!(
                    "observer.timelineBuildingsHint",
                    "New buildings and expansions"
                ),
            ),
        }
    }
}

/// Which sorts of event the feed lists: all of them, until the watcher turns one off.
///
/// Named in full where it is saved, since it is saved as part of
/// [`PanelPrefs`](crate::shell::PanelPrefs) rather than as an object of its own.
#[derive(Copy, Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct TimelineFilter {
    #[serde(rename = "timeline_battles")]
    pub battles: bool,
    #[serde(rename = "timeline_upgrades")]
    pub upgrades: bool,
    #[serde(rename = "timeline_buildings")]
    pub buildings: bool,
}

impl Default for TimelineFilter {
    fn default() -> TimelineFilter {
        TimelineFilter {
            battles: true,
            upgrades: true,
            buildings: true,
        }
    }
}

impl TimelineFilter {
    /// Whether the feed lists events of `group`.
    pub fn shows(self, group: EventGroup) -> bool {
        match group {
            EventGroup::Battles => self.battles,
            EventGroup::Upgrades => self.upgrades,
            EventGroup::Buildings => self.buildings,
        }
    }

    /// This filter with `group` turned off if it was on, and on if it was off.
    fn toggled(mut self, group: EventGroup) -> TimelineFilter {
        let shown = match group {
            EventGroup::Battles => &mut self.battles,
            EventGroup::Upgrades => &mut self.upgrades,
            EventGroup::Buildings => &mut self.buildings,
        };
        *shown = !*shown;
        self
    }
}

/// How much an event matters to someone following the game.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum Significance {
    /// Something that changes the course of the game: a base taken or lost, a tier or a research
    /// reached, a fight. Marked on the replay's seek bar as well as listed.
    Key,
    /// Part of how a player's game is going, worth listing but not marking: the buildings of an
    /// opening, an upgrade.
    Notable,
}

/// One thing that happened.
pub struct TimelineEventView {
    /// How far into the game it happened, in seconds.
    pub secs: u64,
    /// The color of the player it happened to.
    pub color: Color32,
    pub kind: TimelineEventKind,
    pub significance: Significance,
    /// The game's own icon for whatever the event is about, or `None` for an event that names no
    /// particular thing.
    pub icon: Option<ProductionIcon>,
    /// What the game calls whatever the event is about, in the game's language, or `None` where the
    /// host has no name for it.
    pub name: Option<String>,
    /// The side the player is on, where they share it with others: a fight is told as that side's.
    pub team: Option<u8>,
    /// Where on the map it happened, or `None` where the host cannot say.
    pub position: Option<MapPoint>,
}

impl TimelineEventView {
    /// What the row says happened.
    pub(crate) fn label(&self) -> String {
        match self.team {
            Some(team) => self.kind.team_label(team),
            None => self.kind.label(),
        }
    }
}

/// A place on the game's map, in map pixels.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub struct MapPoint {
    pub x: i16,
    pub y: i16,
}

/// An event a watcher clicked, as the panels report it.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub struct ClickedEvent {
    /// How far into the game it happened, in seconds.
    pub secs: u64,
    /// Where on the map it happened, if the host said.
    pub position: Option<MapPoint>,
}

/// Everything the timeline draws from.
pub struct TimelineView {
    /// What happened, newest first. At most [`ROWS`] of them are in view at once, and the rest are
    /// scrolled back through.
    pub events: Vec<TimelineEventView>,
}

impl TimelineView {
    /// Whether anything has happened yet.
    pub fn is_empty(&self) -> bool {
        self.events.is_empty()
    }
}

/// What the panel's chrome takes from top to bottom around its rows.
const CHROME_HEIGHT: f32 = tiers::PANEL_MARGIN_HEIGHT + widgets::PANEL_HEADER_HEIGHT;

/// How many rows fit in a panel whose top is at `top` and which must end above `floor`, at most
/// [`ROWS`]. Zero when fewer than [`MIN_ROWS`] do, which is a panel not worth drawing.
fn rows_that_fit(top: f32, floor: f32) -> usize {
    let room = floor - top - CHROME_HEIGHT;
    if room < ROW_HEIGHT {
        return 0;
    }
    let further = ((room - ROW_HEIGHT) / (ROW_HEIGHT + STAT_ROW_GAP)).floor() as usize;
    let rows = (1 + further).min(ROWS);
    if rows < MIN_ROWS { 0 } else { rows }
}

/// Whether at least [`MIN_ROWS`] of the feed fit between `top` and `floor`.
pub(crate) fn fits(top: f32, floor: f32) -> bool {
    rows_that_fit(top, floor) > 0
}

/// What the watcher did with the timeline this frame.
pub struct TimelineOutcome {
    /// Where the panel is on screen, for the host's hit testing.
    pub rect: Rect,
    /// Whether the keycap on its title row was clicked, which puts the panel away as its key does.
    pub closed: bool,
    /// The event whose row was clicked.
    pub clicked: Option<ClickedEvent>,
    /// What the feed is to list from now on, where one of the title row's buttons was clicked.
    pub filter: Option<TimelineFilter>,
}

/// Draws the timeline against the left edge of the screen at `top`, fading and sliding it in and
/// out. Returns nothing at all once it is gone.
///
/// Before anything has happened it is still drawn, with a line saying so: a watcher turning the
/// feed on early in a game would otherwise see nothing come of the key and take it for broken.
/// `filter` is which sorts of event it lists, and a feed left with nothing to list says so too.
///
/// The panel ends above `floor`, showing fewer rows at once to do so, down to [`MIN_ROWS`]: it is the
/// lowest thing hung on the left edge, and under it is the corner the game's minimap owns. A feed
/// short a few rows is still the feed; a feed drawn over the minimap is neither.
///
/// `seekable` is whether the game being watched can be moved to a time, which only a replay can: a
/// row then answers the pointer, says what a click on it does, and reports the click.
pub fn render_timeline_view(
    view: &TimelineView,
    filter: TimelineFilter,
    ctx: &Context,
    shown: bool,
    top: f32,
    floor: f32,
    seekable: bool,
) -> Option<TimelineOutcome> {
    let rows = rows_that_fit(top, floor);
    let wing = wing_panel(
        ctx,
        Panel::Timeline,
        Wing::Left,
        top,
        PANEL_WIDTH,
        shown && rows > 0,
        |ui| {
            let toggled = draw_filter(ui, filter);
            // The rows are drawn by the filter as just changed, so they answer the click at once.
            let filter = toggled.unwrap_or(filter);
            (
                draw_rows(ui, view, filter, toggled.is_some(), rows, seekable),
                toggled,
            )
        },
    )?;
    let (clicked, filter) = wing.inner;
    Some(TimelineOutcome {
        rect: wing.rect,
        closed: wing.closed,
        clicked,
        filter,
    })
}

/// Draws the buttons saying which sorts of event the feed lists at the right end of the title row
/// already drawn at the top of `ui`, short of its keycap, the ones it lists lit. Returns the filter a
/// click on one of them makes of `filter`.
fn draw_filter(ui: &Ui, filter: TimelineFilter) -> Option<TimelineFilter> {
    let title_row = Rect::from_min_size(
        ui.min_rect().min,
        vec2(CONTENT_WIDTH, widgets::PANEL_TITLE_HEIGHT),
    );
    let keycap = Panel::Timeline
        .key_label()
        .map_or(0.0, |key| widgets::kbd_size(ui, &key).x + FILTER_KEY_GAP);
    let mut cursor = EdgeCursor::from_right(title_row.with_max_x(title_row.right() - keycap));
    let mut changed = None;
    // From the keycap leftward, so the buttons are laid out last to first.
    for group in EventGroup::ALL.into_iter().rev() {
        let button = centred(cursor.take(FILTER_BUTTON), FILTER_BUTTON);
        cursor.skip(FILTER_GAP);
        let id = ui.id().with(("sb_timeline_filter", group as usize));
        let response = ui.interact(button, id, Sense::click());
        let state = match filter.shows(group) {
            true => RowState::On,
            false => RowState::Off,
        };
        let color = paint_chip_face(ui, button, state);
        let glyph = Rect::from_center_size(button.center(), Vec2::splat(FILTER_GLYPH));
        paint_group_glyph(ui.painter(), glyph, group, color);
        widgets::state_overlay(ui, &response, button, theme::radius(theme::RADIUS_CHIP));
        if response.clicked() {
            changed = Some(filter.toggled(group));
        }
        if let Some(pointer) = response.hover_pos() {
            // Over the pointer rather than under it, where the card would cover the rows the button
            // is about.
            let (name, contents) = group.describe();
            let card = Id::new("sb_timeline_filter_hint");
            widgets::tooltip_above(ui.ctx(), card, pointer, |ui| {
                widgets::hint_card(ui, &name, Some(&contents), &[]);
            });
        }
    }
    changed
}

/// Paints the glyph standing for `group` in the square at `rect`: a pair of crossed swords, a flask,
/// or a castle's tower.
///
/// Every shape is built from a unit square and scaled, so each glyph is one size-independent
/// description.
fn paint_group_glyph(painter: &Painter, rect: Rect, group: EventGroup, color: Color32) {
    let side = rect.width();
    let at = |x: f32, y: f32| rect.min + vec2(x, y) * side;
    let line = |from: (f32, f32), to: (f32, f32)| {
        painter.line_segment(
            [at(from.0, from.1), at(to.0, to.1)],
            Stroke::new(0.11 * side, color),
        );
    };
    let solid = |points: &[(f32, f32)]| {
        let points = points.iter().map(|&(x, y)| at(x, y)).collect();
        painter.add(Shape::convex_polygon(points, color, Stroke::NONE));
    };
    let block = |left: f32, top: f32, right: f32, bottom: f32| {
        solid(&[(left, top), (right, top), (right, bottom), (left, bottom)]);
    };
    match group {
        // Points up, each sword with its guard across it near the hand.
        EventGroup::Battles => {
            line((0.04, 0.04), (0.96, 0.96));
            line((0.96, 0.04), (0.04, 0.96));
            line((0.66, 0.94), (0.94, 0.66));
            line((0.34, 0.94), (0.06, 0.66));
        }
        // A lip and a neck over a body that widens to the foot, its corners there cut off.
        EventGroup::Upgrades => {
            block(0.28, 0.02, 0.72, 0.14);
            block(0.37, 0.10, 0.63, 0.44);
            solid(&[
                (0.37, 0.40),
                (0.63, 0.40),
                (0.96, 0.88),
                (0.88, 0.98),
                (0.12, 0.98),
                (0.04, 0.88),
            ]);
        }
        // Three battlements on a parapet, over a narrower wall with the gateway left open in it.
        EventGroup::Buildings => {
            block(0.06, 0.04, 0.26, 0.28);
            block(0.40, 0.04, 0.60, 0.28);
            block(0.74, 0.04, 0.94, 0.28);
            block(0.06, 0.24, 0.94, 0.42);
            block(0.16, 0.38, 0.84, 0.60);
            block(0.16, 0.58, 0.38, 0.96);
            block(0.62, 0.58, 0.84, 0.96);
        }
    }
}

/// Draws the feed's rows under the title row, returning the event whose row was clicked. `refiltered`
/// is whether `filter` has just changed, which takes the feed back to its newest event.
fn draw_rows(
    ui: &mut Ui,
    view: &TimelineView,
    filter: TimelineFilter,
    refiltered: bool,
    rows: usize,
    seekable: bool,
) -> Option<ClickedEvent> {
    let note = |ui: &Ui, row: Rect, words: &str| {
        let spec = text::body(TIME_SIZE, BodyWeight::Regular).with_color(theme::TEXT_DIM);
        paint_text(ui, row, &spec, words, Align::LEFT);
    };
    if view.is_empty() {
        let (row, _) = ui.allocate_exact_size(vec2(CONTENT_WIDTH, ROW_HEIGHT), Sense::hover());
        let words = tr!("observer.timelineEmpty", "Nothing has happened yet");
        note(ui, row, &words);
        return None;
    }
    let events: Vec<&TimelineEventView> = view
        .events
        .iter()
        .filter(|event| filter.shows(event.kind.group()))
        .collect();
    // `rows` of the feed are in view, newest first, and the wheel scrolls back through the rest.
    let height = rows as f32 * ROW_HEIGHT + rows.saturating_sub(1) as f32 * STAT_ROW_GAP;
    if events.is_empty() {
        // As tall as the rows it stands in for, so turning a button off and on again does not fold
        // the panel up and out.
        let (feed, _) = ui.allocate_exact_size(vec2(CONTENT_WIDTH, height), Sense::hover());
        let words = tr!("observer.timelineFiltered", "No events match the filter");
        note(ui, feed.with_max_y(feed.top() + ROW_HEIGHT), &words);
        return None;
    }
    let mut clicked = None;
    ui.spacing_mut().item_spacing.y = STAT_ROW_GAP;
    let mut area = egui::ScrollArea::vertical()
        .id_salt("sb_timeline_rows")
        .max_height(height)
        .min_scrolled_height(height)
        .auto_shrink([false, false]);
    if refiltered {
        area = area.vertical_scroll_offset(0.0);
    }
    area.show_rows(ui, ROW_HEIGHT, events.len(), |ui, range| {
        let width = ui.available_width();
        // The rows' wash reaches past their sides (see below), which the area would clip.
        ui.set_clip_rect(ui.clip_rect().expand2(vec2(theme::SPACE_XS, 0.0)));
        for event in &events[range] {
            let sense = match seekable {
                true => Sense::click(),
                false => Sense::hover(),
            };
            let (row, response) = ui.allocate_exact_size(vec2(width, ROW_HEIGHT), sense);
            if seekable {
                // The kit's wash runs a little past the row's own cells, so the row reads as
                // one target rather than as its clock or its text.
                let wash = row.expand2(vec2(theme::SPACE_XS, STAT_ROW_GAP * 0.5));
                widgets::state_overlay(ui, &response, wash, theme::radius(theme::RADIUS_TIGHT));
                if response.clicked() {
                    clicked = Some(ClickedEvent {
                        secs: event.secs,
                        position: event.position,
                    });
                }
            }
            draw_row(ui, row, event);
        }
    });
    clicked
}

/// Draws one row: when it happened, whose it was, what it was about, and what happened to it.
fn draw_row(ui: &Ui, row: Rect, event: &TimelineEventView) {
    let mut cursor = EdgeCursor::from_left(row);
    paint_text(
        ui,
        cursor.take(TIME_WIDTH),
        &text::body(TIME_SIZE, BodyWeight::Medium).with_color(theme::TEXT_SECONDARY),
        &game_clock(event.secs),
        Align::RIGHT,
    );
    cursor.skip(TIME_GAP);
    paint_player_dot(ui, cursor.take(DOT_COLUMN), event.color, DOT);
    cursor.skip(BAR_GAP);
    draw_icon(ui, centred(cursor.take(ICON), ICON), event.icon);
    cursor.skip(ICON_GAP);
    let text_rect = cursor.take(TEXT_WIDTH);
    let label = text::body(TEXT_SIZE, BodyWeight::Regular).with_color(crate::colors::GREY_BLUE95);
    // The thing first and what happened to it after, quieter: a watcher scanning the feed is
    // looking for a building or an upgrade, and "Built" six times over names none of them. A fight
    // says how it went first and what it came to after.
    let (lead, lead_spec, rest) = match (&event.name, event.kind.detail()) {
        (Some(name), _) => (
            name.clone(),
            text::body(TEXT_SIZE, BodyWeight::Medium).with_color(theme::TEXT_PRIMARY),
            Some(event.label()),
        ),
        (None, detail) => (event.label(), label.clone(), detail),
    };
    match rest {
        Some(rest) => {
            let lead_width = lead_spec
                .galley(ui, &lead)
                .size()
                .x
                .min(text_rect.width() * NAME_SHARE);
            let (lead_rect, after) = text_rect.split_left_right_at_x(text_rect.left() + lead_width);
            paint_text(ui, lead_rect, &lead_spec, &lead, Align::LEFT);
            paint_text(
                ui,
                after.with_min_x(after.left() + theme::SPACE_SM),
                &label.with_color(theme::TEXT_DIM),
                &rest,
                Align::LEFT,
            );
        }
        None => paint_text(ui, text_rect, &lead_spec, &lead, Align::LEFT),
    }
}

/// The most of a row's text a name may take, leaving what happened to it room to be read.
const NAME_SHARE: f32 = 0.62;

/// Draws the tile naming what an event was about, or nothing at all for an event about nothing.
fn draw_icon(ui: &Ui, rect: Rect, icon: Option<ProductionIcon>) {
    let Some(icon) = icon else {
        return;
    };
    paint_tile_chrome(ui, rect, false);
    match icon.texture {
        Some(texture) => {
            icon.paint(
                ui.painter(),
                texture,
                rect.shrink(theme::HAIRLINE),
                Color32::WHITE,
            );
        }
        None => paint_text(
            ui,
            rect,
            &text::numeral(ICON_TEXT_SIZE).with_color(theme::TEXT_DIM),
            &icon.index.to_string(),
            Align::Center,
        ),
    }
}

#[cfg(test)]
mod tests {
    use egui::pos2;

    use super::*;

    fn events(count: usize) -> TimelineView {
        TimelineView {
            events: (0..count)
                .map(|index| TimelineEventView {
                    secs: 600 - index as u64 * 30,
                    color: Color32::WHITE,
                    kind: TimelineEventKind::BuildingCompleted,
                    significance: Significance::Notable,
                    icon: None,
                    name: None,
                    team: None,
                    position: None,
                })
                .collect(),
        }
    }

    /// Renders `view` a few times at `top` and returns the height the panel settled on.
    fn settled_height(
        view: &TimelineView,
        filter: TimelineFilter,
        top: f32,
        floor: f32,
    ) -> Option<f32> {
        let ctx = egui::Context::default();
        crate::install_fonts_and_style(&ctx, &crate::DynamicFonts::default());
        let mut height = None;
        for _ in 0..4 {
            let raw = egui::RawInput {
                screen_rect: Some(Rect::from_min_size(egui::Pos2::ZERO, vec2(1920.0, 1080.0))),
                ..Default::default()
            };
            ctx.begin_pass(raw);
            height = render_timeline_view(view, filter, &ctx, true, top, floor, false)
                .map(|outcome| outcome.rect.height());
            let mut out = ctx.end_pass();
            let _ = ctx.tessellate(out.shapes, ctx.pixels_per_point());
            out.textures_delta.clear();
        }
        height
    }

    /// The chrome the row count is measured against must be what the panel actually draws, or a
    /// panel told it fits would still be drawn over the minimap.
    #[test]
    fn the_panel_is_its_chrome_plus_its_rows() {
        let view = events(ROWS);
        let all = TimelineFilter::default();
        let full = settled_height(&view, all, 100.0, 1080.0).expect("the panel draws");
        assert_eq!(
            full,
            CHROME_HEIGHT + ROW_HEIGHT * ROWS as f32 + STAT_ROW_GAP * (ROWS as f32 - 1.0)
        );
        // A floor that leaves room for three rows and a bit gets three.
        let floor = 100.0 + CHROME_HEIGHT + ROW_HEIGHT * 3.0 + STAT_ROW_GAP * 2.0 + 5.0;
        assert_eq!(rows_that_fit(100.0, floor), 3);
        let three = settled_height(&view, all, 100.0, floor).expect("the panel draws");
        assert_eq!(three, CHROME_HEIGHT + ROW_HEIGHT * 3.0 + STAT_ROW_GAP * 2.0);
        // A floor with room for fewer than the fewest rows it is drawn with is a panel not drawn at
        // all.
        let short = 100.0 + CHROME_HEIGHT + ROW_HEIGHT * 2.0 + STAT_ROW_GAP + 5.0;
        assert_eq!(rows_that_fit(100.0, short), 0);
        assert_eq!(settled_height(&view, all, 100.0, short), None);
    }

    /// A panel that folded up whenever a button left it nothing to list would jump about under a
    /// watcher trying the buttons out.
    #[test]
    fn a_feed_with_everything_filtered_out_keeps_its_size() {
        let view = events(ROWS);
        let without_buildings = TimelineFilter::default().toggled(EventGroup::Buildings);
        assert_eq!(
            settled_height(&view, without_buildings, 100.0, 1080.0),
            settled_height(&view, TimelineFilter::default(), 100.0, 1080.0)
        );
    }

    /// Clicks its way along the title row, a button's gap at a time.
    #[test]
    fn the_title_row_has_a_button_for_every_group_and_still_its_keycap() {
        let ctx = egui::Context::default();
        crate::install_fonts_and_style(&ctx, &crate::DynamicFonts::default());
        let view = events(ROWS);
        let all = TimelineFilter::default();
        let mut time = 0.0;
        let mut frame = |events: Vec<egui::Event>| {
            time += 0.25;
            ctx.begin_pass(egui::RawInput {
                screen_rect: Some(Rect::from_min_size(egui::Pos2::ZERO, vec2(1920.0, 1080.0))),
                time: Some(time),
                events,
                ..Default::default()
            });
            let outcome = render_timeline_view(&view, all, &ctx, true, 100.0, 1080.0, false);
            ctx.end_pass().textures_delta.clear();
            outcome.expect("the panel draws")
        };
        for _ in 0..4 {
            frame(Vec::new());
        }
        let panel = frame(Vec::new()).rect;
        let title_row = panel.top() + tiers::PANEL_MARGIN_HEIGHT * 0.5 + FILTER_BUTTON * 0.5;
        let mut filters = Vec::new();
        let mut closed = 0;
        for step in 0..(PANEL_WIDTH / FILTER_GAP) as usize {
            let pos = pos2(panel.left() + step as f32 * FILTER_GAP, title_row);
            let button = |pressed| egui::Event::PointerButton {
                pos,
                button: egui::PointerButton::Primary,
                pressed,
                modifiers: egui::Modifiers::NONE,
            };
            frame(vec![egui::Event::PointerMoved(pos)]);
            frame(vec![button(true)]);
            let outcome = frame(vec![button(false)]);
            closed += usize::from(outcome.closed);
            if let Some(filter) = outcome.filter
                && filters.last() != Some(&filter)
            {
                filters.push(filter);
            }
        }
        assert_eq!(filters, EventGroup::ALL.map(|group| all.toggled(group)));
        assert!(closed > 0, "the keycap still puts the panel away");
    }

    #[test]
    fn turning_a_group_off_hides_that_group_alone() {
        for off in EventGroup::ALL {
            let filter = TimelineFilter::default().toggled(off);
            for group in EventGroup::ALL {
                assert_eq!(
                    filter.shows(group),
                    group != off,
                    "{group:?} without {off:?}"
                );
            }
            assert_eq!(filter.toggled(off), TimelineFilter::default());
        }
    }

    #[test]
    fn the_rows_fill_the_panels_own_width() {
        assert_eq!(
            crate::kit::tiers::panel_content_width(PANEL_WIDTH),
            CONTENT_WIDTH
        );
    }
}
