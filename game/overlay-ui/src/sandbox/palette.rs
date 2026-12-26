//! The unit palette docked at the left edge of the screen: whose units to place (the person's, an
//! enemy's, or the map's own), the units and buildings listed, how many a press on the map places,
//! and whether buildings go anywhere. With something in hand a press on the map places it (see
//! [`super::map`]); with nothing in hand the map is the game's, to select and order units on.

use egui::{
    Area, Color32, Context, Event, Id, MouseWheelUnit, Order, Rect, Response, Sense, Shape, Stroke,
    StrokeKind, Ui, Vec2, pos2, vec2,
};

use super::controls::{ROW, check_chip, close_button, docked_frame, outline, scrolled_body};
use super::sides::{self, Picked, SWITCH_HEIGHT, Side};
use super::{
    CONSOLE_TOP, EDGE_GAP, Hand, NEUTRAL_PLAYER, PLACE_COUNTS, SandboxUi, SandboxView,
    SpawnUnitView, hint, row,
};
use crate::colors::BLUE99;
use crate::kit::text;
use crate::kit::widgets::ResourceRace;
use crate::kit::{theme, widgets};
use crate::observer::race_icon::{icon_rect, paint_race_icon};
use crate::observer::{ProductionIcon, RaceView, paint_unit_tile};
use crate::tr;

/// A race whose units the palette lists.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum SpawnRace {
    Terran,
    Zerg,
    Protoss,
}

impl SpawnRace {
    pub(super) const ALL: [SpawnRace; 3] = [SpawnRace::Terran, SpawnRace::Zerg, SpawnRace::Protoss];

    pub(super) fn label(self) -> String {
        match self {
            SpawnRace::Terran => tr!("sandbox.raceTerran", "Terran"),
            SpawnRace::Zerg => tr!("sandbox.raceZerg", "Zerg"),
            SpawnRace::Protoss => tr!("sandbox.raceProtoss", "Protoss"),
        }
    }

    pub(super) fn resource_race(self) -> ResourceRace {
        match self {
            SpawnRace::Terran => ResourceRace::Terran,
            SpawnRace::Zerg => ResourceRace::Zerg,
            SpawnRace::Protoss => ResourceRace::Protoss,
        }
    }

    pub(super) fn view(self) -> RaceView {
        match self {
            SpawnRace::Terran => RaceView::Terran,
            SpawnRace::Zerg => RaceView::Zerg,
            SpawnRace::Protoss => RaceView::Protoss,
        }
    }
}

/// The unit ids the palette lists for each race, units then buildings, in about the order the
/// game's own build menus give them.
const TERRAN_UNITS: &[u16] = &[7, 0, 32, 34, 1, 2, 5, 3, 8, 11, 9, 12, 58, 13];
const TERRAN_BUILDINGS: &[u16] = &[
    106, 109, 110, 111, 112, 122, 125, 124, 113, 114, 123, 116, 107, 108, 120, 115, 117, 118,
];
const ZERG_UNITS: &[u16] = &[41, 42, 37, 38, 103, 43, 47, 45, 44, 62, 39, 46, 50, 40];
const ZERG_BUILDINGS: &[u16] = &[
    131, 132, 133, 149, 142, 139, 143, 146, 144, 135, 141, 137, 138, 140, 136, 134, 130,
];
const PROTOSS_UNITS: &[u16] = &[64, 65, 66, 67, 61, 68, 63, 83, 84, 69, 60, 70, 72, 71];
const PROTOSS_BUILDINGS: &[u16] = &[
    154, 156, 157, 160, 166, 162, 164, 172, 155, 167, 163, 165, 159, 171, 169, 170,
];

/// The unit ids the palette lists for the map itself: its resources, its critters, and the
/// buildings no race builds.
const MAP_RESOURCES: &[u16] = &[176, 177, 178, 188];
const MAP_CRITTERS: &[u16] = &[89, 90, 93, 94, 95, 96];
const MAP_BUILDINGS: &[u16] = &[189, 190, 200, 173, 174, 175, 127, 126, 151, 150, 201];

/// The unit ids the palette lists for `race`, its units or its buildings.
pub(super) fn roster(race: SpawnRace, buildings: bool) -> &'static [u16] {
    match (race, buildings) {
        (SpawnRace::Terran, false) => TERRAN_UNITS,
        (SpawnRace::Terran, true) => TERRAN_BUILDINGS,
        (SpawnRace::Zerg, false) => ZERG_UNITS,
        (SpawnRace::Zerg, true) => ZERG_BUILDINGS,
        (SpawnRace::Protoss, false) => PROTOSS_UNITS,
        (SpawnRace::Protoss, true) => PROTOSS_BUILDINGS,
    }
}

/// What `unit_id` is made holding, if it is a mineral field or a geyser: as much as the map editor
/// puts in one.
pub fn resources_when_new(unit_id: u16) -> Option<u16> {
    match unit_id {
        176..=178 => Some(1500),
        188 => Some(5000),
        _ => None,
    }
}

/// One of the palette's lists.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub(super) enum Tab {
    /// What belongs to the map itself.
    Map,
    Race(SpawnRace),
}

impl Tab {
    /// Its groups of units.
    pub(super) fn groups(self) -> Vec<&'static [u16]> {
        match self {
            Tab::Map => vec![MAP_RESOURCES, MAP_CRITTERS, MAP_BUILDINGS],
            Tab::Race(race) => vec![roster(race, false), roster(race, true)],
        }
    }

    pub(super) fn lists(self, unit_id: u16) -> bool {
        self.groups().iter().any(|group| group.contains(&unit_id))
    }

    /// The tab that lists `unit_id`, if one does.
    pub(super) fn of(unit_id: u16) -> Option<Tab> {
        let races = SpawnRace::ALL.into_iter().map(Tab::Race);
        races.chain([Tab::Map]).find(|tab| tab.lists(unit_id))
    }
}

/// Every unit the palette can list, `describe` giving each one's name in the game's language, its
/// icon, the box it is placed with in map pixels and whether it is a building.
///
/// The game names most units with their race first ("Terran Marine"), which the palette, listing
/// one race at a time, has no need of: a leading word most units of a race share is left off.
pub fn spawn_units(
    mut describe: impl FnMut(u16) -> (String, Option<ProductionIcon>, (u16, u16), bool),
) -> Vec<SpawnUnitView> {
    let races = SpawnRace::ALL.into_iter().map(Tab::Race);
    let mut units = Vec::new();
    for tab in races.chain([Tab::Map]) {
        let start = units.len();
        for &unit_id in tab.groups().into_iter().flatten() {
            let (name, icon, footprint, is_building) = describe(unit_id);
            units.push(SpawnUnitView {
                unit_id,
                name,
                icon,
                footprint,
                is_building,
            });
        }
        if tab == Tab::Map {
            continue;
        }
        let listed: &mut [SpawnUnitView] = &mut units[start..];
        let names: Vec<&str> = listed.iter().map(|unit| unit.name.as_str()).collect();
        if let Some(word) = common_first_word(&names).map(str::to_string) {
            for unit in listed {
                if let Some(rest) = after_word(&unit.name, &word) {
                    unit.name = rest.to_string();
                }
            }
        }
    }
    units
}

/// What follows `word` in `name`, when `name` starts with it and has more after it.
fn after_word<'a>(name: &'a str, word: &str) -> Option<&'a str> {
    let (start, rest) = name.split_once(' ')?;
    let rest = rest.trim();
    (start == word && !rest.is_empty()).then_some(rest)
}

/// The first word that most of `names` start with and have more after, if there is one.
pub(super) fn common_first_word<'a>(names: &[&'a str]) -> Option<&'a str> {
    names
        .iter()
        .filter_map(|name| name.split_once(' ').map(|(word, _)| word))
        .find(|word| {
            let sharing = names.iter().filter(|x| after_word(x, word).is_some());
            sharing.count() * 2 > names.len()
        })
}

/// What the unit palette has picked.
#[derive(Clone, Debug)]
pub(super) struct Palette {
    /// Whether the player put it out.
    out: bool,
    /// Whose units it makes.
    side: Side,
    /// The enemy whose units it makes, or `None` for the first.
    enemy: Option<u8>,
    /// What it lists, or `None` for what goes with whose units it makes.
    tab: Option<Tab>,
    count: u8,
    /// Whether the players' buildings are placed where the game's own rules allow none too.
    pub(super) anywhere: bool,
    /// How far the wheel has turned towards the count's next step, for a wheel that turns by less
    /// than a notch at a time.
    wheel: f32,
}

impl Default for Palette {
    fn default() -> Palette {
        Palette {
            out: false,
            side: Side::You,
            enemy: None,
            tab: None,
            count: 1,
            anywhere: false,
            wheel: 0.0,
        }
    }
}

/// How far one notch of a mouse wheel turns it, as the host reports a turn.
pub(super) const WHEEL_NOTCH: f32 = 120.0;

impl Palette {
    /// Whether it is out at the edge of the screen.
    pub(super) fn is_out(&self) -> bool {
        self.out
    }

    pub(super) fn set_out(&mut self, out: bool) {
        self.out = out;
    }

    /// Whose units it makes: the person's where the game has no enemies to make any for.
    pub(super) fn side(&self, view: &SandboxView) -> Side {
        match self.side {
            Side::Enemies if view.enemies().next().is_none() => Side::You,
            side => side,
        }
    }

    /// The player whose units it makes.
    pub(super) fn owner(&self, view: &SandboxView) -> u8 {
        let enemy = || {
            let picked = view.enemies().find(|x| Some(x.id) == self.enemy);
            picked.or_else(|| view.enemies().next())
        };
        match self.side(view) {
            Side::You => view.you(),
            Side::Enemies => enemy(),
            Side::Neutral => return NEUTRAL_PLAYER,
        }
        .map_or(0, |player| player.id)
    }

    /// Whether what it makes goes where the game's own rules allow no building too. What is the
    /// map's always does: the rules are for what a player builds, and maps overlap theirs freely.
    pub(super) fn goes_anywhere(&self) -> bool {
        self.anywhere || self.side == Side::Neutral
    }

    pub(super) fn tab(&self, view: &SandboxView) -> Tab {
        if self.side(view) == Side::Neutral {
            return self.tab.unwrap_or(Tab::Map);
        }
        let own = view.player(self.owner(view)).and_then(|x| x.race);
        match self.tab {
            Some(Tab::Race(race)) => Tab::Race(race),
            _ => Tab::Race(own.unwrap_or(SpawnRace::Terran)),
        }
    }

    /// Makes units for `side`, listing what goes with it.
    pub(super) fn pick_side(&mut self, side: Side) {
        self.side = side;
        self.tab = None;
    }

    /// Makes units for the enemy `id`, listing their race.
    pub(super) fn pick_enemy(&mut self, id: u8) {
        self.pick_side(Side::Enemies);
        self.enemy = Some(id);
    }

    /// Makes units for player `id`, whoever they are, listing what `unit_id` is among.
    pub(super) fn pick_owner(&mut self, id: u8, unit_id: u16, view: &SandboxView) {
        match view.player(id) {
            Some(player) if player.you => self.pick_side(Side::You),
            Some(_) => self.pick_enemy(id),
            None => self.pick_side(Side::Neutral),
        }
        self.tab = Tab::of(unit_id);
    }

    /// Lists what `unit_id` is among.
    pub(super) fn list(&mut self, unit_id: u16) {
        self.tab = Tab::of(unit_id);
    }

    pub(super) fn count(&self) -> u8 {
        self.count
    }

    pub(super) fn set_count(&mut self, count: u8) {
        self.count = count.max(1);
    }

    /// Moves the count along [`PLACE_COUNTS`] by `steps`, stopping at either end.
    fn step_count(&mut self, steps: i32) {
        for _ in 0..steps.abs() {
            let next = match steps > 0 {
                true => PLACE_COUNTS.iter().find(|&&x| x > self.count),
                false => PLACE_COUNTS.iter().rev().find(|&&x| x < self.count),
            };
            let Some(&next) = next else {
                break;
            };
            self.count = next;
        }
    }

    /// Steps the count with what the wheel turned this frame, a notch to the step and up for more,
    /// whatever key is held with it: a game being played has no use for the wheel.
    pub(super) fn step_count_with_wheel(&mut self, ctx: &Context) {
        let turned: f32 = ctx.input(|input| {
            input
                .events
                .iter()
                .map(|event| match event {
                    Event::MouseWheel { unit, delta, .. } => match unit {
                        MouseWheelUnit::Point => delta.y / WHEEL_NOTCH,
                        MouseWheelUnit::Line | MouseWheelUnit::Page => delta.y,
                    },
                    _ => 0.0,
                })
                .sum()
        });
        if turned == 0.0 {
            return;
        }
        // A turn back starts over rather than undoing the part of a step already turned.
        if turned * self.wheel < 0.0 {
            self.wheel = 0.0;
        }
        self.wheel += turned;
        let steps = self.wheel.trunc();
        self.wheel -= steps;
        self.step_count(steps as i32);
    }
}

/// How the palette's tiles are laid out: smaller where the screen is short.
#[derive(Copy, Clone)]
pub(super) struct Tiles {
    size: Vec2,
    columns: usize,
}

const TILE_GAP: f32 = 4.0;

/// The size a unit's code is set at on a tile where the host has no icon to draw.
pub(super) const TILE_CODE_SIZE: f32 = 11.5;

/// The height of a screen from which the panels have the room to be roomy.
const ROOMY_SCREEN: f32 = 900.0;

impl Tiles {
    /// `columns` tiles to a row `width` wide.
    fn across(width: f32, columns: usize, height: f32) -> Tiles {
        let x = (width + TILE_GAP) / columns as f32 - TILE_GAP;
        Tiles {
            size: vec2(x, height),
            columns,
        }
    }

    /// The palette's own, on a screen `screen` tall.
    fn for_units(screen: f32) -> Tiles {
        let height = if screen >= ROOMY_SCREEN { 35.0 } else { 30.0 };
        Tiles::across(WIDTH - PAD * 2.0, 6, height)
    }

    /// The upgrades' `width` across, on a screen `screen` tall.
    pub(super) fn for_research(width: f32, screen: f32) -> Tiles {
        match screen >= ROOMY_SCREEN {
            true => Tiles::across(width, 7, 35.0),
            false => Tiles::across(width, 9, 27.0),
        }
    }

    /// `count` tiles in a menu, in rows of at most seven, and how wide that is.
    pub(super) fn in_menu(count: usize) -> (Tiles, f32) {
        let size = vec2(42.0, 35.0);
        let columns = count.clamp(1, 7);
        let width = columns as f32 * (size.x + TILE_GAP) - TILE_GAP;
        (Tiles { size, columns }, width)
    }

    /// Where each of `count` tiles stands from the corner of their grid, and how tall that is.
    pub(super) fn places(self, count: usize) -> (impl Iterator<Item = Rect>, f32) {
        let step = self.size + Vec2::splat(TILE_GAP);
        let rows = count.div_ceil(self.columns);
        let places = (0..count).map(move |index| {
            let at = pos2(
                (index % self.columns) as f32 * step.x,
                (index / self.columns) as f32 * step.y,
            );
            Rect::from_min_size(at, self.size)
        });
        (places, (rows as f32 * step.y - TILE_GAP).max(0.0))
    }
}

/// How wide the palette is, its padding, and the height of its tabs.
const WIDTH: f32 = 282.0;
const PAD: f32 = 10.0;
const TAB_HEIGHT: f32 = 28.0;

/// The room between two of the palette's tabs.
const TAB_GAP: f32 = 4.0;

/// How wide the palette's count is.
const COUNT_WIDTH: f32 = 104.0;

impl SandboxUi {
    /// Draws the unit palette docked at the left edge of the screen, from `top` down to the
    /// console. Returns where it is.
    pub(super) fn draw_palette(
        &mut self,
        ctx: &Context,
        view: &SandboxView,
        screen: Rect,
        top: f32,
        minimap: Option<Rect>,
    ) -> Rect {
        // The buttons over the minimap stand above its own rect, so the palette ends above whichever
        // is higher. It can stand on the console's edge above them.
        let console_top = screen.top() + screen.height() * CONSOLE_TOP;
        let bottom = minimap.map_or(console_top, |x| x.top().min(console_top)) - PALETTE_FOOT;
        let gap = if screen.height() >= ROOMY_SCREEN {
            7.0
        } else {
            6.0
        };
        let content = WIDTH - PAD * 2.0;
        // What stands above and below the lists stays in place while they scroll.
        let fixed = SWITCH_HEIGHT + ROW + PAD * 2.0 + gap * 2.0;
        let height = (bottom - top - fixed).max(80.0);
        let tiles = Tiles::for_units(screen.height());
        let edge = self.palette.side(view).panel_edge();
        Area::new(Id::new("sb_sandbox_palette"))
            .order(Order::Middle)
            .constrain(false)
            .fixed_pos(pos2(screen.left() + EDGE_GAP, top))
            .show(ctx, |ui| {
                docked_frame(ui, vec2(PAD, PAD), edge, |ui| {
                    ui.set_width(content);
                    ui.spacing_mut().item_spacing = vec2(0.0, gap);
                    self.palette_head(ui, view);
                    // Each list scrolls on its own.
                    let tab = self.palette.tab(view);
                    let salt = ("sb_sandbox_palette_body", tab_index(tab));
                    scrolled_body(ui, salt, content, height, |ui| {
                        ui.spacing_mut().item_spacing = vec2(0.0, gap);
                        self.palette_lists(ui, view, tiles);
                    });
                    self.palette_foot(ui, view);
                })
            })
            .inner
    }

    /// Whose units are placed, and the way to put the palette away.
    fn palette_head(&mut self, ui: &mut Ui, view: &SandboxView) {
        const CLOSE: f32 = 24.0;
        let enemies = view.enemies().count();
        let taken = self.palette.side(view);
        row(ui, SWITCH_HEIGHT, |ui| {
            ui.spacing_mut().item_spacing.x = 6.0;
            let width = ui.available_width() - CLOSE - 6.0;
            let sides = match enemies {
                0 => &[Side::You, Side::Neutral][..],
                _ => &[Side::You, Side::Enemies, Side::Neutral],
            };
            if let Some(side) = sides::switch(ui, "palette", sides, taken, enemies, width) {
                self.palette.pick_side(side);
                self.drop_unlisted(view);
            }
            let close = close_button(ui, Id::new("sb_sandbox_palette_close"), CLOSE);
            hint(
                ui,
                &close,
                &tr!("sandbox.close", "Close"),
                None,
                &[super::ADD_KEY],
            );
            if close.clicked() {
                self.set_palette_out(false);
            }
        });
    }

    /// The enemy whose units are placed, what is listed, and its groups of units.
    fn palette_lists(&mut self, ui: &mut Ui, view: &SandboxView, tiles: Tiles) {
        if self.palette.side(view) == Side::Enemies {
            let owner = Picked::Player(self.palette.owner(view));
            if view.enemies().count() > 1
                && let Some(Picked::Player(id)) =
                    sides::enemy_squares(ui, "palette", view, false, owner)
            {
                self.palette.pick_enemy(id);
                self.drop_unlisted(view);
            }
            sides::name_row(ui, view, Picked::Player(self.palette.owner(view)), false);
        }
        let tab = self.palette.tab(view);
        let map = (self.palette.side(view) == Side::Neutral).then_some(view);
        if let Some(picked) = tabs(ui, "palette", map, tab, TAB_HEIGHT) {
            self.palette.tab = Some(picked);
            self.drop_unlisted(view);
        }
        let color = view.player_color(self.palette.owner(view));
        for (index, units) in self.palette.tab(view).groups().into_iter().enumerate() {
            if index > 0 {
                widgets::divider(ui);
            }
            let picked = match self.hand {
                Some(Hand::Unit(unit_id)) => Some(unit_id),
                _ => None,
            };
            let picked = (picked, self.palette.count());
            if let Some(clicked) = unit_grid(ui, view, units, color, picked, tiles) {
                // A click on what is in hand already lets go of it.
                self.hand = (picked.0 != Some(clicked)).then_some(Hand::Unit(clicked));
            }
        }
    }

    /// How many a press places, and for a player's buildings whether they go anywhere.
    fn palette_foot(&mut self, ui: &mut Ui, view: &SandboxView) {
        row(ui, ROW, |ui| {
            ui.spacing_mut().item_spacing.x = TAB_GAP;
            count(ui, &mut self.palette);
            if view.building_rules.is_none() || self.palette.side(view) == Side::Neutral {
                return;
            }
            let label = tr!("sandbox.placeAnywhere", "Place anywhere");
            let note = tr!(
                "sandbox.placeAnywhereNote",
                "Buildings can overlap and don't need creep or a Pylon."
            );
            let id = Id::new("sb_sandbox_place_anywhere");
            let width = ui.available_width();
            let on = self.palette.anywhere;
            if check_chip(ui, id, &label, on, width, Some(&note)).clicked() {
                self.palette.anywhere = !on;
            }
        });
    }

    /// Lets go of a unit in hand that isn't among those listed.
    fn drop_unlisted(&mut self, view: &SandboxView) {
        let tab = self.palette.tab(view);
        let listed = match &self.hand {
            Some(Hand::Unit(unit_id)) => tab.lists(*unit_id),
            Some(Hand::Copies(_)) => false,
            Some(Hand::Remover) | None => true,
        };
        if !listed {
            self.hand = None;
        }
    }
}

/// The room between the palette and the console under it.
const PALETTE_FOOT: f32 = 4.0;

fn tab_index(tab: Tab) -> usize {
    match tab {
        Tab::Map => 3,
        Tab::Race(race) => race as usize,
    }
}

/// The id `tab` answers to in the row marked `salt`.
pub(super) fn tab_id(salt: &str, tab: Tab) -> Id {
    Id::new(("sb_sandbox_tab", salt, tab_index(tab)))
}

/// The three races side by side as their icons, `taken` lit. Returns the one picked this frame.
pub(super) fn race_tabs(
    ui: &mut Ui,
    salt: &str,
    taken: SpawnRace,
    height: f32,
) -> Option<SpawnRace> {
    match tabs(ui, salt, None, Tab::Race(taken), height)? {
        Tab::Race(race) => Some(race),
        Tab::Map => None,
    }
}

/// What can be listed, side by side: the map's own where there is a `map` to take its mark from,
/// then the races as their icons. Returns the one picked this frame.
fn tabs(
    ui: &mut Ui,
    salt: &str,
    map: Option<&SandboxView>,
    taken: Tab,
    height: f32,
) -> Option<Tab> {
    let shown: Vec<Tab> = map
        .map(|_| Tab::Map)
        .into_iter()
        .chain(SpawnRace::ALL.into_iter().map(Tab::Race))
        .collect();
    let count = shown.len() as f32;
    let width = (ui.available_width() - TAB_GAP * (count - 1.0)) / count;
    let mut picked = None;
    row(ui, height, |ui| {
        ui.spacing_mut().item_spacing.x = TAB_GAP;
        for tab in shown {
            let (rect, _) = ui.allocate_exact_size(vec2(width, height), Sense::hover());
            let response = ui.interact(rect, tab_id(salt, tab), Sense::click());
            let corner_radius = theme::radius(theme::RADIUS_CHIP);
            let lit = tab == taken;
            outline(ui, rect, lit, false);
            widgets::state_overlay(ui, &response, rect, corner_radius);
            widgets::focus_ring(ui, &response, rect, corner_radius);
            let color = match lit || response.hovered() {
                true => BLUE99,
                false => theme::TEXT_DIM,
            };
            match tab {
                Tab::Race(race) => {
                    let icon = icon_rect(rect.center(), 20.0, ui.ctx().pixels_per_point());
                    paint_race_icon(ui.painter(), icon, race.view(), color);
                    hint(ui, &response, &race.label(), None, &[]);
                }
                Tab::Map => {
                    if let Some(view) = map {
                        paint_map_mark(ui, rect, view, color);
                    }
                    hint(ui, &response, &tr!("sandbox.tabMap", "Map"), None, &[]);
                }
            }
            if response.clicked() && !lit {
                picked = Some(tab);
            }
        }
    });
    picked
}

/// The mark of the map's own tab: a mineral field, as its tile shows it.
fn paint_map_mark(ui: &Ui, rect: Rect, view: &SandboxView, color: Color32) {
    let icon = MAP_RESOURCES
        .iter()
        .find_map(|&unit_id| view.unit(unit_id)?.icon);
    if let Some(icon) = icon
        && let Some(texture) = icon.texture
    {
        let place = Rect::from_center_size(rect.center(), vec2(30.0, rect.height() - 4.0));
        icon.paint(ui.painter(), texture, place, color);
    }
}

/// How many units a press places, stepped by its ends and by the wheel.
fn count(ui: &mut Ui, palette: &mut Palette) {
    let size = vec2(COUNT_WIDTH, ROW);
    let (rect, hovered) = ui.allocate_exact_size(size, Sense::hover());
    let id = Id::new("sb_sandbox_count");
    let hovered = hovered.union(ui.interact(rect, id, Sense::hover()));
    if hovered.contains_pointer() {
        palette.step_count_with_wheel(ui.ctx());
        // The turn is the count's, not the palette's to scroll with too.
        ui.input_mut(|input| input.smooth_scroll_delta = Vec2::ZERO);
    }
    let note = tr!(
        "sandbox.countNote",
        "The mouse wheel changes it too, also over the map."
    );
    hint(
        ui,
        &hovered,
        &tr!("sandbox.count", "How many"),
        Some(&note),
        &[],
    );
    outline(ui, rect, false, false);
    for (more, at) in [(false, rect.left()), (true, rect.right() - ROW)] {
        let end = Rect::from_min_size(pos2(at, rect.top()), Vec2::splat(ROW));
        if count_end(ui, id.with(more), end, more).clicked() {
            palette.step_count(if more { 1 } else { -1 });
        }
    }
    let label = format!("×{}", palette.count());
    let galley = text::numeral(16.0).galley(ui, &label);
    text::paint(ui.painter(), rect.center() - galley.size() * 0.5, galley);
}

/// One end of the count: a minus, or a plus with `more`.
fn count_end(ui: &mut Ui, id: Id, rect: Rect, more: bool) -> Response {
    let response = ui.interact(rect, id, Sense::click());
    let corner_radius = theme::radius(theme::RADIUS_CHIP);
    widgets::state_overlay(ui, &response, rect, corner_radius);
    widgets::focus_ring(ui, &response, rect, corner_radius);
    let color = match response.hovered() {
        true => theme::TEXT_PRIMARY,
        false => theme::TEXT_SECONDARY,
    };
    let stroke = Stroke::new(1.6, color);
    let center = rect.center();
    let line = |along: Vec2| {
        let ends = [center - along, center + along];
        ui.painter().add(Shape::line_segment(ends, stroke));
    };
    line(vec2(4.5, 0.0));
    if more {
        line(vec2(0.0, 4.5));
    }
    response
}

/// The id the tile of `unit_id` answers to.
pub(super) fn tile_id(unit_id: u16) -> Id {
    Id::new(("sb_sandbox_tile", unit_id))
}

/// A grid of unit icons in the color of whose they are, the one of `picked` marked, with how many
/// of it are. Returns the unit clicked this frame.
fn unit_grid(
    ui: &mut Ui,
    view: &SandboxView,
    units: &[u16],
    owner: Color32,
    picked: (Option<u16>, u8),
    tiles: Tiles,
) -> Option<u16> {
    let mut clicked = None;
    let (places, height) = tiles.places(units.len());
    let (rect, _) = ui.allocate_exact_size(vec2(ui.available_width(), height), Sense::hover());
    for (&unit_id, place) in units.iter().zip(places) {
        let tile = place.translate(rect.min.to_vec2());
        let response = ui.interact(tile, tile_id(unit_id), Sense::click());
        let unit = view.unit(unit_id);
        let icon = unit.and_then(|unit| unit.icon).unwrap_or(ProductionIcon {
            texture: None,
            index: unit_id,
            size: None,
            margin: 0.0,
            wireframe: None,
        });
        let hovered = response.hovered();
        paint_unit_tile(ui, tile, &icon, owner, hovered, 1.0, TILE_CODE_SIZE);
        if picked.0 == Some(unit_id) {
            paint_picked(ui, tile, picked.1);
        }
        if let Some(unit) = unit {
            hint(ui, &response, &unit.name, None, &[]);
        }
        if response.clicked() {
            clicked = Some(unit_id);
        }
    }
    clicked
}

/// The marks of the unit in hand on its tile: an outline, and how many a press places.
fn paint_picked(ui: &Ui, tile: Rect, count: u8) {
    ui.painter().add(Shape::rect_stroke(
        tile,
        theme::radius(theme::RADIUS_CHIP),
        Stroke::new(2.0, theme::ACCENT),
        StrokeKind::Inside,
    ));
    if count < 2 {
        return;
    }
    let spec = text::numeral(12.0).with_color(crate::colors::BLUE10);
    let galley = spec.galley(ui, &count.to_string());
    let size = vec2((galley.size().x + 7.0).max(15.0), 15.0);
    let badge = Rect::from_min_size(tile.right_top() + vec2(-size.x, 0.0), size);
    ui.painter()
        .rect_filled(badge, theme::radius(theme::RADIUS_CHIP), theme::ACCENT);
    text::paint(ui.painter(), badge.center() - galley.size() * 0.5, galley);
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn tiles_stand_in_rows_from_the_grids_corner() {
        let tiles = Tiles::across(262.0, 6, 35.0);
        let (places, height) = tiles.places(7);
        let places: Vec<Rect> = places.collect();
        assert_eq!(places[0].min, pos2(0.0, 0.0));
        assert!((places[5].right() - 262.0).abs() < 0.01);
        assert_eq!(places[6].min, pos2(0.0, 39.0));
        assert_eq!(height, 74.0);
        assert_eq!(tiles.places(0).1, 0.0);
    }

    #[test]
    fn the_count_steps_along_the_choices_from_wherever_it_is() {
        let mut palette = Palette::default();
        palette.set_count(7);
        palette.step_count(1);
        assert_eq!(palette.count(), 8);
        palette.set_count(7);
        palette.step_count(-1);
        assert_eq!(palette.count(), 6);
        palette.step_count(-20);
        assert_eq!(palette.count(), 1);
        palette.step_count(20);
        assert_eq!(palette.count(), 24);
    }

    #[test]
    fn only_what_holds_resources_is_made_with_some() {
        for &unit_id in MAP_RESOURCES {
            assert!(resources_when_new(unit_id).is_some());
        }
        for unit_id in MAP_CRITTERS.iter().chain(MAP_BUILDINGS) {
            assert_eq!(resources_when_new(*unit_id), None);
        }
    }
}
