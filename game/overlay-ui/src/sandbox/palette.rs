//! The unit palette docked at the left edge of the screen: whose units to place, the race listed,
//! its units and buildings, how many a press on the map places, and the units placed last. With a
//! unit in hand a press on the map places it (see [`super::map`]); with none the map is the game's,
//! to select and order units on.

use egui::{
    Align, Area, Color32, Context, Event, Id, Layout, MouseWheelUnit, Order, Pos2, Rect, Response,
    Sense, Shape, Stroke, StrokeKind, Ui, Vec2, pos2, vec2,
};

use super::authoring::icon_button;
use super::icons::{Icon, paint_icon};
use super::inspector::{docked_frame, scrolled_body, section};
use super::{
    CONSOLE_TOP, EDGE_GAP, NEUTRAL_PLAYER, PLACE_COUNTS, SandboxUi, SandboxView, SpawnUnitView,
    hint, row,
};
use crate::colors::{BLUE60, BLUE80, BLUE99, GREY_BLUE80};
use crate::kit::text::{self, BodyWeight};
use crate::kit::widgets::ResourceRace;
use crate::kit::{theme, widgets};
use crate::observer::race_icon::{icon_rect, paint_race_icon};
use crate::observer::{ProductionIcon, RaceView, full_brightness, paint_unit_tile};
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

    fn view(self) -> RaceView {
        match self {
            SpawnRace::Terran => RaceView::Terran,
            SpawnRace::Zerg => RaceView::Zerg,
            SpawnRace::Protoss => RaceView::Protoss,
        }
    }
}

/// The unit ids the palette lists for each race, units then buildings, in the order the game's
/// own build menus give them as near as one grid allows.
const TERRAN_UNITS: &[u16] = &[0, 1, 2, 3, 5, 7, 8, 9, 11, 12, 32, 34, 58];
const TERRAN_BUILDINGS: &[u16] = &[106, 109, 110, 111, 122, 112, 113, 123, 114, 116, 124, 125];
const ZERG_UNITS: &[u16] = &[37, 38, 39, 41, 42, 43, 44, 45, 46, 47, 62, 103];
const ZERG_BUILDINGS: &[u16] = &[131, 142, 139, 135, 141, 144, 146];
const PROTOSS_UNITS: &[u16] = &[60, 61, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 83, 84];
const PROTOSS_BUILDINGS: &[u16] = &[154, 156, 160, 166, 164, 155, 167, 162, 172];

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

/// The kinds of unit the palette lists that aren't buildings, those that fly included.
pub fn mobile_units() -> impl Iterator<Item = u16> {
    SpawnRace::ALL
        .into_iter()
        .flat_map(|race| roster(race, false).iter().copied())
}

/// Every unit the palette can list, `describe` giving each one's name in the game's language, its
/// icon, the box it is placed with in map pixels and whether it is a building.
///
/// The game names a unit with its race first ("Terran Marine"), which the palette, listing one race
/// at a time, has no need of: a leading word every unit of a race shares is left off their names.
pub fn spawn_units(
    mut describe: impl FnMut(u16) -> (String, Option<ProductionIcon>, (u16, u16), bool),
) -> Vec<SpawnUnitView> {
    let mut units = Vec::new();
    for race in SpawnRace::ALL {
        let start = units.len();
        for unit_id in [roster(race, false), roster(race, true)]
            .into_iter()
            .flatten()
        {
            let (name, icon, footprint, is_building) = describe(*unit_id);
            units.push(SpawnUnitView {
                unit_id: *unit_id,
                name,
                icon,
                footprint,
                is_building,
            });
        }
        let race_units = &mut units[start..];
        let shared = shared_first_word(race_units.iter().map(|unit| unit.name.as_str()));
        if let Some(shared) = shared {
            for unit in race_units {
                unit.name = unit.name[shared..].trim_start().to_string();
            }
        }
    }
    units
}

/// How long the first word every one of `names` starts with is, when they all start with the same
/// one and every one has more after it.
pub(super) fn shared_first_word<'a>(mut names: impl Iterator<Item = &'a str>) -> Option<usize> {
    let first = names.next()?;
    let word = first.split_once(' ')?.0;
    let shares = |name: &str| {
        name.split_once(' ')
            .is_some_and(|(start, rest)| start == word && !rest.trim().is_empty())
    };
    (shares(first) && names.all(shares)).then_some(word.len())
}

/// What the unit palette has picked.
#[derive(Clone, Debug, Default)]
pub(super) struct Palette {
    /// Whether it is put away to a button.
    pub(super) collapsed: bool,
    /// Whose units it makes, or `None` for the person's.
    pub(super) owner: Option<u8>,
    /// The race listed, or `None` for the person's own until one is picked.
    pub(super) race: Option<SpawnRace>,
    /// Where on [`PLACE_COUNTS`] the count is.
    pub(super) count: usize,
    /// The unit placed by a click on the map, while one is picked.
    pub(super) unit: Option<u16>,
    /// The units placed last, most recent first.
    pub(super) recent: Vec<u16>,
    /// How far the wheel has turned towards the count's next step, for a wheel that turns by less
    /// than a notch at a time.
    wheel: f32,
}

/// How many units the palette's recent row holds.
const RECENT_LEN: usize = 6;

/// How far one notch of a mouse wheel turns it, as the host reports a turn.
pub(super) const WHEEL_NOTCH: f32 = 120.0;

impl Palette {
    pub(super) fn owner(&self, view: &SandboxView) -> u8 {
        self.owner
            .filter(|&id| id == NEUTRAL_PLAYER || view.player(id).is_some())
            .or_else(|| view.you().map(|you| you.id))
            .unwrap_or(0)
    }

    pub(super) fn race(&self, view: &SandboxView) -> SpawnRace {
        self.race
            .or_else(|| view.player(self.owner(view)).and_then(|x| x.race))
            .or_else(|| view.you().and_then(|x| x.race))
            .unwrap_or(SpawnRace::Terran)
    }

    /// Makes `owner` the one the units are made for. The race listed stays as it is, so the grid
    /// under the pointer doesn't change.
    pub(super) fn pick_owner(&mut self, owner: u8, view: &SandboxView) {
        self.race = Some(self.race(view));
        self.owner = Some(owner);
    }

    pub(super) fn count(&self) -> u8 {
        PLACE_COUNTS[self.count.min(PLACE_COUNTS.len() - 1)]
    }

    /// Moves the count along [`PLACE_COUNTS`] by `steps`, stopping at either end.
    fn step_count(&mut self, steps: i32) {
        let last = PLACE_COUNTS.len() as i32 - 1;
        self.count = (self.count as i32 + steps).clamp(0, last) as usize;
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

    /// Takes the unit whose tile was clicked in hand, or lets go of it if it already is.
    fn press(&mut self, clicked: Option<u16>) {
        if clicked.is_some() {
            self.unit = clicked.filter(|_| self.unit != clicked);
        }
    }

    pub(super) fn note_placed(&mut self, unit_id: u16) {
        self.recent.retain(|&x| x != unit_id);
        self.recent.insert(0, unit_id);
        self.recent.truncate(RECENT_LEN);
    }
}

/// How the palette's tiles are laid out: smaller and more to a row where the screen is short.
#[derive(Copy, Clone)]
pub(super) struct Tiles {
    size: Vec2,
    columns: usize,
    /// The room between the palette's rows, of tiles and of everything else in it.
    row_gap: f32,
}

const TILE_GAP: f32 = 4.0;

/// The size a unit's code is set at on a tile where the host has no icon to draw.
pub(super) const TILE_CODE_SIZE: f32 = 11.5;

impl Tiles {
    const ROOMY: Tiles = Tiles {
        size: vec2(48.0, 40.0),
        columns: 5,
        row_gap: 6.0,
    };
    const CLOSE: Tiles = Tiles {
        size: vec2(38.0, 31.0),
        columns: 6,
        row_gap: 4.0,
    };

    /// The least height the palette has the roomy tiles in.
    const ROOMY_HEIGHT: f32 = 490.0;

    fn for_height(height: f32) -> Tiles {
        match height >= Tiles::ROOMY_HEIGHT {
            true => Tiles::ROOMY,
            false => Tiles::CLOSE,
        }
    }

    /// How wide a row of them is.
    fn width(self) -> f32 {
        self.columns as f32 * (self.size.x + TILE_GAP) - TILE_GAP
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

    /// The tiles for a grid as wide as `width`, in rows of six.
    pub(super) fn across(width: f32) -> Tiles {
        const COLUMNS: usize = 6;
        let x = (width + TILE_GAP) / COLUMNS as f32 - TILE_GAP;
        Tiles {
            size: vec2(x, 38.0),
            columns: COLUMNS,
            row_gap: TILE_GAP,
        }
    }
}

/// The palette's padding, and the height of its rows of buttons.
const PAD: f32 = 10.0;
const ROW: f32 = 28.0;

/// The most a section's name takes.
const SECTION_HEIGHT: f32 = 20.0;

/// The button the palette is put away to.
const TAB: Vec2 = vec2(92.0, 36.0);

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
        let palette = &mut self.palette;
        if palette.collapsed {
            return collapsed(ctx, palette, pos2(screen.left() + EDGE_GAP, top));
        }
        // The console's art rises above the minimap's own rect, so the palette ends above whichever
        // is higher.
        let console_top = screen.top() + screen.height() * CONSOLE_TOP;
        let bottom = minimap.map_or(console_top, |x| x.top().min(console_top)) - EDGE_GAP;
        let height = (bottom - top - PAD * 2.0).max(80.0);
        let tiles = Tiles::for_height(height);
        Area::new(Id::new("sb_sandbox_palette"))
            .order(Order::Middle)
            .constrain(false)
            .fixed_pos(pos2(screen.left() + EDGE_GAP, top))
            .show(ctx, |ui| {
                docked_frame(ui, PAD, |ui| {
                    ui.set_width(tiles.width());
                    scrolled_body(ui, "sb_sandbox_palette_body", tiles.width(), height, |ui| {
                        contents(ui, palette, view, tiles, height);
                    });
                })
            })
            .inner
    }
}

/// The palette put away: a button that brings it back.
fn collapsed(ctx: &Context, palette: &mut Palette, at: Pos2) -> Rect {
    Area::new(Id::new("sb_sandbox_palette_tab"))
        .order(Order::Middle)
        .constrain(false)
        .fixed_pos(at)
        .show(ctx, |ui| {
            let label = tr!("sandbox.kindUnits", "Units");
            let spec = text::body(13.0, BodyWeight::Medium);
            let galley = spec.galley(ui, &label);
            let size = vec2(TAB.x.max(galley.size().x + 58.0), TAB.y);
            let (rect, _) = ui.allocate_exact_size(size, Sense::hover());
            let response = ui.interact(rect, Id::new("sb_sandbox_palette_show"), Sense::click());
            let corner_radius = theme::radius(theme::RADIUS_PANEL);
            ui.painter()
                .rect_filled(rect, corner_radius, theme::TIER0_FILL);
            ui.painter().add(Shape::rect_stroke(
                rect,
                corner_radius,
                Stroke::new(theme::HAIRLINE, theme::TIER0_STROKE),
                StrokeKind::Inside,
            ));
            widgets::state_overlay(ui, &response, rect, corner_radius);
            widgets::focus_ring(ui, &response, rect, corner_radius);
            let y = rect.center().y;
            let color = theme::TEXT_SECONDARY;
            paint_icon(
                ui.painter(),
                pos2(rect.left() + 18.0, y),
                18.0,
                Icon::Units,
                color,
            );
            paint_icon(
                ui.painter(),
                pos2(rect.right() - 14.0, y),
                18.0,
                Icon::ChevronRight,
                color,
            );
            text::paint_tinted(
                ui.painter(),
                pos2(rect.left() + 32.0, y - galley.size().y * 0.5),
                galley,
                color,
            );
            hint(
                ui,
                &response,
                &tr!("sandbox.paletteShow", "Show units"),
                None,
                &[],
            );
            if response.clicked() {
                palette.collapsed = false;
            }
            rect
        })
        .inner
}

/// Whose units are placed, the race listed, its units and its buildings, how many a press places,
/// and the units placed last. Those come last so that a first one moves nothing under the pointer,
/// and only where they fit in `height`, as each is among the units above.
fn contents(ui: &mut Ui, palette: &mut Palette, view: &SandboxView, tiles: Tiles, height: f32) {
    ui.spacing_mut().item_spacing = vec2(0.0, tiles.row_gap);
    owners(ui, palette, view);
    races(ui, palette, view);
    let race = palette.race(view);
    let owner = view.player_color(palette.owner(view));
    for (salt, buildings) in [("units", false), ("buildings", true)] {
        if buildings {
            widgets::divider(ui);
        }
        let units = roster(race, buildings);
        let picked = (palette.unit, palette.count());
        let clicked = unit_grid(ui, view, units, owner, picked, salt, tiles);
        palette.press(clicked);
    }
    count(ui, palette);
    let recent: Vec<u16> = palette
        .recent
        .iter()
        .copied()
        .filter(|&unit| view.unit(unit).is_some())
        .take(tiles.columns)
        .collect();
    let taken = SECTION_HEIGHT + tiles.size.y + 2.0 * tiles.row_gap;
    if !recent.is_empty() && ui.min_rect().height() + taken <= height {
        section(ui, &tr!("sandbox.recent", "Recently used"));
        let picked = (palette.unit, palette.count());
        let clicked = unit_grid(ui, view, &recent, owner, picked, "recent", tiles);
        palette.press(clicked);
    }
}

/// Whose units are placed: a chip for the person, each computer and the map's neutral units, as
/// many to a row as fit, with the way to put the palette away at the end of the first.
fn owners(ui: &mut Ui, palette: &mut Palette, view: &SandboxView) {
    let mut owners: Vec<(u8, String, Color32)> = view
        .players
        .iter()
        .map(|player| {
            let name = match player.you {
                true => tr!("sandbox.you", "You"),
                false => player.name.clone(),
            };
            (player.id, name, player.color)
        })
        .collect();
    owners.push((
        NEUTRAL_PLAYER,
        tr!("sandbox.ownerNeutral", "Neutral"),
        GREY_BLUE80,
    ));
    let width = ui.available_width();
    let gap = 4.0;
    let spec = text::body(12.5, BodyWeight::Medium);
    // Laid out ahead of drawing, a row at a time.
    let mut rows: Vec<Vec<(usize, f32)>> = vec![Vec::new()];
    let mut left = width - ROW - gap;
    for (index, (_, name, _)) in owners.iter().enumerate() {
        let wide = (spec.galley(ui, name).size().x + 27.0).min(width - ROW - gap);
        let row = rows.last().map_or(0, Vec::len);
        if wide > left && row > 0 {
            rows.push(Vec::new());
            left = width;
        }
        if let Some(row) = rows.last_mut() {
            row.push((index, wide));
        }
        left -= wide + gap;
    }
    let taken = palette.owner(view);
    let mut picked = None;
    for (at, chips) in rows.into_iter().enumerate() {
        row(ui, ROW, |ui| {
            ui.spacing_mut().item_spacing.x = gap;
            for (index, wide) in chips {
                let (id, name, color) = &owners[index];
                let response = owner_chip(ui, *id, name, *color, taken == *id, wide, &spec);
                if response.clicked() {
                    picked = Some(*id);
                }
            }
            if at == 0 {
                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                    let hide = icon_button(ui, Icon::ChevronLeft, ROW, true);
                    hint(
                        ui,
                        &hide,
                        &tr!("sandbox.paletteHide", "Hide units"),
                        None,
                        &[],
                    );
                    if hide.clicked() {
                        palette.collapsed = true;
                        palette.unit = None;
                    }
                });
            }
        });
    }
    if let Some(owner) = picked {
        palette.pick_owner(owner, view);
    }
}

fn owner_chip(
    ui: &mut Ui,
    id: u8,
    name: &str,
    color: Color32,
    taken: bool,
    width: f32,
    spec: &text::TextSpec,
) -> Response {
    let (rect, _) = ui.allocate_exact_size(vec2(width, ROW), Sense::hover());
    let response = ui.interact(rect, Id::new(("sb_sandbox_owner", id)), Sense::click());
    let corner_radius = theme::radius(theme::RADIUS_CHIP);
    if taken {
        ui.painter()
            .rect_filled(rect, corner_radius, theme::alpha(color, 0.22));
    } else {
        widgets::state_overlay(ui, &response, rect, corner_radius);
    }
    ui.painter().add(Shape::rect_stroke(
        rect,
        corner_radius,
        Stroke::new(
            theme::HAIRLINE,
            match taken {
                true => full_brightness(color),
                false => theme::CHIP_STROKE,
            },
        ),
        StrokeKind::Inside,
    ));
    widgets::focus_ring(ui, &response, rect, corner_radius);
    let swatch =
        Rect::from_center_size(pos2(rect.left() + 11.5, rect.center().y), Vec2::splat(9.0));
    ui.painter().rect_filled(swatch, theme::radius(2), color);
    let left = rect.left() + 20.0;
    let galley = spec.layout(
        ui.ctx(),
        spec.job_truncated(name, rect.right() - 6.0 - left),
    );
    if galley.elided {
        hint(ui, &response, name, None, &[]);
    }
    text::paint_tinted(
        ui.painter(),
        pos2(left, rect.center().y - galley.size().y * 0.5),
        galley,
        match taken {
            true => theme::TEXT_PRIMARY,
            false => theme::TEXT_SECONDARY,
        },
    );
    response
}

/// The race listed.
fn races(ui: &mut Ui, palette: &mut Palette, view: &SandboxView) {
    let race = palette.race(view);
    if let Some(picked) = race_buttons(ui, "palette", race)
        && picked != race
    {
        palette.race = Some(picked);
        palette.unit = None;
    }
}

/// The three races side by side as their icons, `taken` lit. Returns the one picked this frame.
pub(super) fn race_buttons(ui: &mut Ui, salt: &str, taken: SpawnRace) -> Option<SpawnRace> {
    let gap = 5.0;
    let width = (ui.available_width() - gap * 2.0) / 3.0;
    let mut picked = None;
    row(ui, ROW, |ui| {
        ui.spacing_mut().item_spacing.x = gap;
        for race in SpawnRace::ALL {
            let (rect, _) = ui.allocate_exact_size(vec2(width, ROW), Sense::hover());
            let id = Id::new(("sb_sandbox_race", salt, race as u8));
            let response = ui.interact(rect, id, Sense::click());
            let corner_radius = theme::radius(theme::RADIUS_CHIP);
            let lit = race == taken;
            if lit {
                ui.painter()
                    .rect_filled(rect, corner_radius, theme::alpha(BLUE60, 0.4));
            } else {
                widgets::state_overlay(ui, &response, rect, corner_radius);
            }
            ui.painter().add(Shape::rect_stroke(
                rect,
                corner_radius,
                Stroke::new(
                    theme::HAIRLINE,
                    match lit {
                        true => BLUE80,
                        false => theme::CHIP_STROKE,
                    },
                ),
                StrokeKind::Inside,
            ));
            widgets::focus_ring(ui, &response, rect, corner_radius);
            let icon = icon_rect(rect.center(), 20.0, ui.ctx().pixels_per_point());
            let color = match lit || response.hovered() {
                true => BLUE99,
                false => theme::TEXT_DIM,
            };
            paint_race_icon(ui.painter(), icon, race.view(), color);
            hint(ui, &response, &race.label(), None, &[]);
            if response.clicked() {
                picked = Some(race);
            }
        }
    });
    picked
}

/// How many units a press places, stepped by its ends and by the wheel.
fn count(ui: &mut Ui, palette: &mut Palette) {
    let size = vec2(ui.available_width(), ROW);
    let place = Rect::from_min_size(ui.cursor().min, size);
    let hovered = ui.interact(place, Id::new("sb_sandbox_count"), Sense::hover());
    if hovered.contains_pointer() {
        palette.step_count_with_wheel(ui.ctx());
        // The turn is the count's, not the palette's to scroll with too.
        ui.input_mut(|input| input.smooth_scroll_delta = Vec2::ZERO);
    }
    let label = tr!(
        "sandbox.countAtOnce",
        "{{count}} at once",
        count = palette.count()
    );
    palette.step_count(widgets::stepper(ui, &label, size));
}

/// A grid of unit icons in the color of whose they are, the one of `picked` marked, with how many
/// of it are. Returns the unit clicked this frame.
pub(super) fn unit_grid(
    ui: &mut Ui,
    view: &SandboxView,
    units: &[u16],
    owner: Color32,
    picked: (Option<u16>, u8),
    salt: &str,
    tiles: Tiles,
) -> Option<u16> {
    let mut clicked = None;
    let (places, height) = tiles.places(units.len());
    let (rect, _) = ui.allocate_exact_size(vec2(ui.available_width(), height), Sense::hover());
    for (&unit_id, place) in units.iter().zip(places) {
        let tile = place.translate(rect.min.to_vec2());
        let response = ui.interact(
            tile,
            Id::new(("sb_sandbox_tile", salt, unit_id)),
            Sense::click(),
        );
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
    fn every_races_units_fit_in_three_rows_of_tiles() {
        for race in SpawnRace::ALL {
            for buildings in [false, true] {
                let count = roster(race, buildings).len();
                for tiles in [Tiles::ROOMY, Tiles::CLOSE] {
                    assert!(count.div_ceil(tiles.columns) <= 3, "{race:?} {buildings}");
                }
            }
        }
    }

    #[test]
    fn tiles_stand_in_rows_from_the_grids_corner() {
        let (places, height) = Tiles::ROOMY.places(7);
        let places: Vec<Rect> = places.collect();
        assert_eq!(places[0].min, pos2(0.0, 0.0));
        assert_eq!(places[4].right(), Tiles::ROOMY.width());
        assert_eq!(places[5].min, pos2(0.0, 44.0));
        assert_eq!(height, 84.0);
        assert_eq!(Tiles::ROOMY.places(0).1, 0.0);
    }
}
