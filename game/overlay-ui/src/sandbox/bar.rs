//! The bar along the top of the screen, between the network chip's corner and the resource
//! readout, and what hangs off it: what runs the game (Play, the clock, the speed, Restart), then
//! what changes it (the unit palette, the remover and the cheats) and what shows more of it (what
//! workers bring in), then a menu of what is needed now and then, and leaving.
//!
//! Every control is named where the bar has the room, and those with a key have its keycap. Where
//! it hasn't, the names go one by one, the least needed first, then the keycaps, and then the gaps
//! between the controls close. Play stands first, so it stays under the
//! pointer that pressed it whatever comes and goes.

use std::sync::Arc;

use egui::{
    Align, Area, Color32, Context, Galley, Id, Order, Painter, Pos2, Rect, Response, Sense, Ui,
    Vec2, pos2, vec2,
};

use super::controls::{
    CHIP_GAP, ChipSpec, DIVIDER_WIDTH, chip_label_spec, docked_frame, key_width, outline,
    paint_chevron, upright_divider,
};
use super::icons::{Icon, paint_icon};
use super::{
    ADD_KEY, CHEATS_KEY, Hand, ITEM_GAP, PAUSE_KEY, RESTART_KEY, SPEED_LABELS, SandboxCommand,
    SandboxUi, SandboxView, clock_text, hint, hint_at, row,
};
use crate::kit::text;
use crate::kit::theme;
use crate::kit::widgets::{self, ButtonPlate, MenuSide};
use crate::net_quality::DESIGN_HEIGHT;
use crate::tr;

/// How tall the bar's row is.
const HEIGHT: f32 = 38.0;

/// The bar's padding.
const PAD: Vec2 = vec2(8.0, 6.0);

/// The room between two controls where even the names of none fit.
const TIGHT_GAP: f32 = 5.0;

/// How wide the bar's speed is, and the menu under it.
const SPEED_WIDTH: f32 = 56.0;
const SPEED_MENU_WIDTH: f32 = 96.0;

const MORE_MENU_WIDTH: f32 = 250.0;

/// Where the bar stands on a screen.
#[derive(Copy, Clone)]
pub(super) struct BarLayout {
    pub(super) origin: Pos2,
    /// Where the band the bar stands in ends, at the resource readout.
    pub(super) band_end: f32,
}

/// Where the band the bar stands in starts, past the network chip in the screen's top left corner,
/// on a 1080-point-tall screen; it scales with the screen's height, as the chip does.
pub(super) const BAND_START: f32 = 136.0;

/// How wide the resource readout in the screen's top right corner is on a 1080-point-tall screen;
/// it scales with the screen's height.
pub(super) const RESOURCES_WIDTH: f32 = 480.0;

impl BarLayout {
    pub(super) fn for_screen(screen: Rect) -> BarLayout {
        let scale = screen.height() / DESIGN_HEIGHT;
        BarLayout {
            origin: pos2(screen.left() + BAND_START * scale + 8.0, screen.top() + 8.0),
            band_end: screen.right() - RESOURCES_WIDTH * scale,
        }
    }
}

/// Where the bar and the controls that things hang from are, this frame.
pub(super) struct BarPlaces {
    pub(super) bar: Rect,
    speed: Rect,
    more: Rect,
}

impl Default for BarPlaces {
    fn default() -> BarPlaces {
        BarPlaces {
            bar: Rect::NOTHING,
            speed: Rect::NOTHING,
            more: Rect::NOTHING,
        }
    }
}

/// The menu that hangs open.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub(super) enum Menu {
    /// The speeds to run at.
    Speed,
    /// What is needed now and then.
    More,
    /// The upgrades of the units selected, over the strip that changes them.
    Upgrades,
    /// Whom to give the units selected to, over the same strip.
    GiveTo,
}

impl Menu {
    /// Whether it hangs off the strip that changes the units selected, rather than off the bar.
    pub(super) fn is_of_strip(self) -> bool {
        match self {
            Menu::Speed | Menu::More => false,
            Menu::Upgrades | Menu::GiveTo => true,
        }
    }
}

/// A row of the menu of what is needed now and then.
#[derive(Copy, Clone, PartialEq, Eq, Hash, Debug)]
pub(super) enum MoreRow {
    StartFromHere,
    Step,
    Hide,
}

/// The id `row` answers to.
pub(super) fn more_row_id(row: MoreRow) -> Id {
    Id::new(("sb_sandbox_more_row", row))
}

/// The bar's controls whose names give way where there is no room for them, the first to go first.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
enum Named {
    Restart,
    Remove,
    Cheats,
    Mining,
    Add,
}

impl Named {
    const ALL: [Named; 5] = [
        Named::Restart,
        Named::Remove,
        Named::Cheats,
        Named::Mining,
        Named::Add,
    ];

    fn name(self) -> String {
        match self {
            Named::Restart => tr!("sandbox.restart", "Restart"),
            Named::Cheats => tr!("sandbox.cheats", "Cheats"),
            Named::Remove => tr!("sandbox.remove", "Remove"),
            Named::Mining => tr!("sandbox.mining", "Mining"),
            Named::Add => tr!("sandbox.add", "Add"),
        }
    }

    fn icon(self) -> Icon {
        match self {
            Named::Restart => Icon::Restart,
            Named::Cheats => Icon::Cheats,
            Named::Remove => Icon::Delete,
            Named::Mining => Icon::Mining,
            Named::Add => Icon::Add,
        }
    }

    fn key(self) -> Option<&'static str> {
        match self {
            Named::Restart => Some(RESTART_KEY),
            Named::Cheats => Some(CHEATS_KEY),
            Named::Remove | Named::Mining => None,
            Named::Add => Some(ADD_KEY),
        }
    }
}

/// The id the bar's chip marked with `icon` answers to: one chip of a bar has each, so a press and
/// its release are of one chip whatever came or went beside it between them.
pub(super) fn chip_id(icon: Icon) -> Id {
    Id::new(("sb_sandbox_chip", icon))
}

/// Which of the bar's controls are named, by where they are on [`Named::ALL`], whether they have
/// their keycaps, and the room between them.
#[derive(Copy, Clone, PartialEq, Debug)]
struct Fit {
    names: [bool; 5],
    keys: bool,
    gap: f32,
}

/// How wide the bar's controls are in all, with neither names nor keycaps, and what each of the
/// things that can go adds.
#[derive(Copy, Clone)]
struct Widths {
    bare: f32,
    names: [f32; 5],
    keys: f32,
}

impl Widths {
    /// How the controls fit in `room`: the names go first, the least needed one before the others,
    /// then the keycaps, and then the gaps between the controls close.
    fn fit(&self, room: f32) -> Fit {
        let mut names = [true; 5];
        let mut width = self.bare + self.keys + self.names.iter().sum::<f32>();
        for (keep, name) in names.iter_mut().zip(self.names) {
            if width <= room {
                break;
            }
            *keep = false;
            width -= name;
        }
        let keys = width <= room;
        if !keys {
            width -= self.keys;
        }
        Fit {
            names,
            keys,
            gap: match width > room {
                true => TIGHT_GAP,
                false => ITEM_GAP,
            },
        }
    }
}

/// What the bar's controls take, measured before any is drawn.
struct Sizes {
    names: [String; 5],
    fit: Fit,
    play: f32,
    clock: f32,
    more: f32,
}

impl Sizes {
    fn new(ui: &Ui, view: &SandboxView, room: f32) -> Sizes {
        let ctx = ui.ctx();
        let names = Named::ALL.map(Named::name);
        let play = play_width(ui);
        let clock = clock_width(ui, &clock_text(view.clock));
        let more = more_width(ui);
        // Between Play, the clock, the speed, the five that can be named, the menu, leaving and
        // the two dividers.
        const GAPS: f32 = 11.0;
        // Room for ten minutes from the start, so no name goes as the clock reaches them.
        let clock_room = clock.max(clock_width(ui, "00:00"));
        let chip = |named: Named| ChipSpec::new(Id::NULL, named.icon());
        let bare_chip = |named| chip(named).width(ctx);
        let keyed = |named: Named| chip(named).key(named.key()).width(ctx);
        let keys = |named| keyed(named) - bare_chip(named);
        let mut widths = Widths {
            bare: play
                + clock_room
                + SPEED_WIDTH
                + more
                + theme::HIT_PANEL
                + 2.0 * DIVIDER_WIDTH
                + GAPS * ITEM_GAP,
            names: [0.0; 5],
            keys: key_width(ctx, PAUSE_KEY),
        };
        for ((named, name), width) in Named::ALL.into_iter().zip(&names).zip(&mut widths.names) {
            widths.bare += bare_chip(named);
            widths.keys += keys(named);
            let whole = chip(named).label(Some(name.as_str())).key(named.key());
            *width = whole.width(ctx) - keyed(named);
        }
        let fit = widths.fit(room);
        Sizes {
            names,
            play: match fit.keys {
                true => play + key_width(ctx, PAUSE_KEY),
                false => play,
            },
            fit,
            clock,
            more,
        }
    }

    /// The name of `named`.
    fn name(&self, named: Named) -> &str {
        &self.names[named as usize]
    }

    /// The chip of `named`, with its name and keycap where they fit.
    fn chip(&self, named: Named) -> ChipSpec<'_> {
        ChipSpec::new(chip_id(named.icon()), named.icon())
            .label(self.fit.names[named as usize].then(|| self.name(named)))
            .key(named.key().filter(|_| self.fit.keys))
    }
}

fn restart_point_note() -> String {
    tr!(
        "sandbox.setRestartPointNote",
        "Restart will come back to this moment."
    )
}

fn unavailable_note() -> String {
    tr!("sandbox.stateUnavailable", "Not available in this game.")
}

/// What a row of the menu of what is needed now and then says besides its name.
#[derive(Copy, Clone, Default)]
struct MoreSpec<'a> {
    enabled: bool,
    /// What its card says.
    note: Option<&'a str>,
}

impl SandboxUi {
    /// Draws the bar, returning where it and the controls things hang from are.
    pub(super) fn draw_bar(
        &mut self,
        ctx: &Context,
        view: &SandboxView,
        layout: &BarLayout,
        asked: &mut Vec<SandboxCommand>,
    ) -> BarPlaces {
        let area = Area::new(Id::new("sb_sandbox_bar"))
            .order(Order::Middle)
            .constrain(false)
            .fixed_pos(layout.origin);
        let mut places = BarPlaces::default();
        let room = layout.band_end - layout.origin.x - PAD.x * 2.0;
        let response = area.show(ctx, |ui| {
            docked_frame(ui, PAD, theme::TIER0_STROKE, |ui| {
                row(ui, HEIGHT, |ui| {
                    self.bar_contents(ui, view, room, asked, &mut places);
                });
            });
        });
        places.bar = response.response.rect;
        places
    }

    fn bar_contents(
        &mut self,
        ui: &mut Ui,
        view: &SandboxView,
        room: f32,
        asked: &mut Vec<SandboxCommand>,
        places: &mut BarPlaces,
    ) {
        let sizes = Sizes::new(ui, view, room);
        ui.spacing_mut().item_spacing = vec2(sizes.fit.gap, 0.0);

        self.run_controls(ui, view, &sizes, asked, places);
        upright_divider(ui);
        self.make_controls(ui, view, &sizes);
        Self::mining(ui, view, &sizes, asked);
        places.more = self.more(ui, sizes.more);
        upright_divider(ui);
        let leave = ChipSpec::new(chip_id(Icon::Leave), Icon::Leave)
            .danger()
            .show(ui);
        hint(
            ui,
            &leave,
            &tr!("sandbox.leave", "Leave"),
            Some(&tr!("sandbox.leaveNote", "Closes the game.")),
            &[],
        );
        if leave.clicked() {
            asked.push(SandboxCommand::Leave);
        }
    }

    /// What runs the game: Play or Pause, the clock, the speed, and Restart.
    fn run_controls(
        &mut self,
        ui: &mut Ui,
        view: &SandboxView,
        sizes: &Sizes,
        asked: &mut Vec<SandboxCommand>,
        places: &mut BarPlaces,
    ) {
        let (icon, label, plate) = match view.paused {
            true => (
                Icon::Play,
                tr!("sandbox.play", "Play"),
                ButtonPlate::primary(),
            ),
            false => (
                Icon::Pause,
                tr!("sandbox.pause", "Pause"),
                ButtonPlate::standard(),
            ),
        };
        let key = sizes.fit.keys.then_some(PAUSE_KEY);
        let play = play_chip(ui, icon, &label, key, sizes.play, plate);
        hint(ui, &play, &label, None, &[PAUSE_KEY]);
        if play.clicked() {
            asked.push(SandboxCommand::SetPaused(!view.paused));
        }
        clock(ui, view, sizes.clock);
        places.speed = self.speed(ui, view);
        let restart = sizes
            .chip(Named::Restart)
            .enabled(view.can_go_back())
            .show(ui);
        let note = match (view.state_unavailable, view.edited) {
            (Some(_), _) => tr!("sandbox.restartNoReturn", "This map can't go back to 0:00."),
            (None, true) => tr!(
                "sandbox.restartDropsNote",
                "Back to {{time}}, without what you changed since.",
                time = view.setup_time()
            ),
            (None, false) => tr!(
                "sandbox.restartNote",
                "Back to {{time}}.",
                time = view.setup_time()
            ),
        };
        let name = sizes.name(Named::Restart);
        hint(ui, &restart, name, Some(&note), &[RESTART_KEY]);
        if restart.clicked() {
            asked.push(SandboxCommand::Restart);
        }
    }

    /// What changes the game: the unit palette, the remover and the cheats.
    fn make_controls(&mut self, ui: &mut Ui, view: &SandboxView, sizes: &Sizes) {
        let placing = view.can_spawn && self.palette.is_out();
        let add = sizes
            .chip(Named::Add)
            .enabled(view.can_spawn)
            .lit(placing)
            .show(ui);
        let note = match view.can_spawn {
            true => tr!("sandbox.addNote", "Units, buildings, minerals and gas."),
            false => unavailable_note(),
        };
        hint(ui, &add, sizes.name(Named::Add), Some(&note), &[ADD_KEY]);
        if add.clicked() {
            self.set_palette_out(!placing);
        }

        let removing = self.hand == Some(Hand::Remover);
        let remove = sizes
            .chip(Named::Remove)
            .enabled(view.can_remove)
            .danger_lit()
            .lit(removing)
            .show(ui);
        let note = match view.can_remove {
            true => tr!(
                "sandbox.removeNote",
                "Click what to remove, or drag a box over it."
            ),
            false => unavailable_note(),
        };
        hint(ui, &remove, sizes.name(Named::Remove), Some(&note), &[]);
        if remove.clicked() {
            match removing {
                true => self.let_go(),
                false => self.hold(Hand::Remover),
            }
        }

        let cheats = sizes.chip(Named::Cheats).lit(self.cheats_open).show(ui);
        hint(ui, &cheats, sizes.name(Named::Cheats), None, &[CHEATS_KEY]);
        if cheats.clicked() {
            self.show_cheats(!self.cheats_open);
        }
    }

    /// What writes what workers bring in over the map, and takes it off.
    fn mining(ui: &mut Ui, view: &SandboxView, sizes: &Sizes, asked: &mut Vec<SandboxCommand>) {
        let shown = view.mining.is_some();
        let mining = sizes.chip(Named::Mining).lit(shown).show(ui);
        let note = tr!(
            "sandbox.miningNote",
            "What workers bring in per minute, for each mineral field and geyser."
        );
        hint(ui, &mining, sizes.name(Named::Mining), Some(&note), &[]);
        if mining.clicked() {
            asked.push(SandboxCommand::ShowMining(!shown));
        }
    }

    /// The menu of what is needed now and then. Returns where what opens it is.
    fn more(&mut self, ui: &mut Ui, width: f32) -> Rect {
        let open = self.menu == Some(Menu::More);
        let label = more_label(ui);
        let response = menu_control(ui, Id::new("sb_sandbox_more"), label, width, open, true);
        if response.clicked() {
            self.menu = (!open).then_some(Menu::More);
        }
        response.rect
    }

    /// The rows of the menu of what is needed now and then. Returns the one picked.
    fn more_rows(ui: &mut Ui, view: &SandboxView) -> Option<MoreRow> {
        let mut picked = None;
        let mut row = |row: MoreRow, icon: Icon, label: &str, spec: MoreSpec<'_>| {
            let paint = |painter: &Painter, rect: Rect, color: Color32| {
                paint_icon(painter, rect.center(), rect.width(), icon, color);
            };
            let shown = widgets::MenuRow::new(label)
                .id(more_row_id(row))
                .icon(&paint)
                .enabled(spec.enabled)
                .compact();
            let response = shown.show(ui);
            if let Some(note) = spec.note {
                // Beside the menu, clear of the rows under this one.
                let beside = pos2(response.rect.right(), response.rect.top());
                hint_at(ui, &response, beside, label, Some(note), &[]);
            }
            if response.clicked() {
                picked = Some(row);
            }
        };
        let note = restart_point_note();
        let spec = MoreSpec {
            enabled: view.can_go_back(),
            note: Some(&note),
        };
        let label = tr!("sandbox.setRestartPoint", "Set restart point");
        row(MoreRow::StartFromHere, Icon::StartFromHere, &label, spec);
        let spec = MoreSpec {
            enabled: view.paused,
            ..MoreSpec::default()
        };
        let label = tr!("sandbox.stepTitle", "Step one frame");
        row(MoreRow::Step, Icon::Step, &label, spec);
        let spec = MoreSpec {
            enabled: true,
            ..MoreSpec::default()
        };
        let label = tr!("sandbox.hideTitle", "Hide controls");
        row(MoreRow::Hide, Icon::Hide, &label, spec);
        picked
    }

    /// Carries out what a row of the menu does.
    fn pick_more(&mut self, picked: MoreRow, asked: &mut Vec<SandboxCommand>) {
        // Stepping is done again and again, so it leaves the menu open.
        if picked != MoreRow::Step {
            self.menu = None;
        }
        match picked {
            MoreRow::StartFromHere => {
                self.restart_point_asked = true;
                asked.push(SandboxCommand::StartFromHere);
            }
            MoreRow::Step => asked.push(SandboxCommand::StepFrame),
            MoreRow::Hide => self.hide(),
        }
    }

    /// The speed the game runs at, with the others in a menu under it. Returns where it is.
    fn speed(&mut self, ui: &mut Ui, view: &SandboxView) -> Rect {
        let open = self.menu == Some(Menu::Speed);
        let label = text::numeral(15.0).galley(ui, speed_label(view));
        let response = menu_control(
            ui,
            Id::new("sb_sandbox_speed"),
            label,
            SPEED_WIDTH,
            open,
            view.can_change_speed,
        );
        if !open {
            hint(
                ui,
                &response,
                &tr!("sandbox.speed", "Game speed"),
                None,
                &[],
            );
        }
        if response.clicked() {
            self.menu = match open {
                true => None,
                false => Some(Menu::Speed),
            };
        }
        response.rect
    }

    /// What hangs open under the bar, if anything does. Returns where it is.
    pub(super) fn bar_menu(
        &mut self,
        ctx: &Context,
        view: &SandboxView,
        bar: &BarPlaces,
        asked: &mut Vec<SandboxCommand>,
    ) -> Option<Rect> {
        let menu = self.menu?;
        let anchor = match menu {
            Menu::Speed => bar.speed,
            Menu::More => bar.more,
            Menu::Upgrades | Menu::GiveTo => return None,
        };
        let (rect, outside) = match menu {
            Menu::Speed => {
                let menu = widgets::popup_menu(
                    ctx,
                    Id::new("sb_sandbox_speed_menu"),
                    anchor,
                    MenuSide::Below,
                    Align::Min,
                    SPEED_MENU_WIDTH,
                    |ui| {
                        SPEED_LABELS.iter().enumerate().find_map(|(index, label)| {
                            widgets::MenuRow::new(label)
                                .selected(index == view.speed)
                                .dense()
                                .show(ui)
                                .clicked()
                                .then_some(index)
                        })
                    },
                );
                if let Some(speed) = menu.inner {
                    asked.push(SandboxCommand::SetSpeed(speed));
                    self.menu = None;
                }
                (menu.rect, menu.clicked_outside)
            }
            Menu::More | Menu::Upgrades | Menu::GiveTo => {
                let menu = widgets::popup_menu(
                    ctx,
                    Id::new("sb_sandbox_more_menu"),
                    anchor,
                    MenuSide::Below,
                    Align::Min,
                    MORE_MENU_WIDTH,
                    |ui| Self::more_rows(ui, view),
                );
                if let Some(picked) = menu.inner {
                    self.pick_more(picked, asked);
                }
                (menu.rect, menu.clicked_outside)
            }
        };
        if outside && self.menu == Some(menu) {
            self.menu = None;
        }
        Some(rect)
    }
}

fn play_spec() -> text::TextSpec {
    text::button_label(15.0).with_letter_spacing(1.4)
}

/// How wide Play is: as wide as the longer of its two names, so it doesn't move as it is pressed.
fn play_width(ui: &Ui) -> f32 {
    [tr!("sandbox.play", "Play"), tr!("sandbox.pause", "Pause")]
        .iter()
        .map(|label| play_spec().galley(ui, label).size().x)
        .fold(0.0, f32::max)
        + 44.0
}

fn clock_spec() -> text::TextSpec {
    text::numeral(24.0)
}

/// How wide the clock is: room for the longest time of its minutes, so it doesn't jitter.
fn clock_width(ui: &Ui, time: &str) -> f32 {
    let widest: String = time
        .chars()
        .map(|x| if x.is_ascii_digit() { '0' } else { x })
        .collect();
    clock_spec().galley(ui, &widest).size().x + 6.0
}

/// How far into the game it is, lit while it runs.
fn clock(ui: &mut Ui, view: &SandboxView, width: f32) {
    let (rect, response) = ui.allocate_exact_size(vec2(width, HEIGHT), Sense::hover());
    let color = match view.paused {
        true => theme::TEXT_PRIMARY,
        false => theme::TEXT_POSITIVE,
    };
    let galley = clock_spec()
        .with_color(color)
        .galley(ui, &clock_text(view.clock));
    text::paint(ui.painter(), rect.center() - galley.size() * 0.5, galley);
    hint(ui, &response, &tr!("sandbox.clock", "Game time"), None, &[]);
}

/// Play or Pause: a plate button with a glyph before its name and the keycap of its key after it.
fn play_chip(
    ui: &mut Ui,
    icon: Icon,
    label: &str,
    key: Option<&str>,
    width: f32,
    plate: ButtonPlate,
) -> Response {
    const GLYPH: f32 = 18.0;
    let spec = play_spec();
    let response = widgets::plate_button(ui, &spec, "", vec2(width, HEIGHT), plate);
    let rect = response.rect;
    let y = rect.center().y;
    let galley = spec.galley(ui, label);
    let name_width = galley.size().x;
    let key_room = key.map_or(0.0, |key| key_width(ui.ctx(), key));
    let mut x = rect.center().x - (GLYPH + CHIP_GAP + name_width + key_room) * 0.5;
    let glyph = pos2(x + GLYPH * 0.5, y);
    paint_icon(ui.painter(), glyph, GLYPH, icon, plate.label);
    x += GLYPH + CHIP_GAP;
    let at = pos2(x, y - galley.size().y * 0.5);
    text::paint_tinted(ui.painter(), at, galley, plate.label);
    if let Some(key) = key {
        let size = widgets::kbd_size(ui.ctx(), key);
        let at = pos2(x + name_width + CHIP_GAP, y - size.y * 0.5);
        widgets::paint_kbd(ui, Rect::from_min_size(at, size), key);
    }
    response
}

/// A control of the bar that opens a menu under it: `label` and a chevron in an outline `width`
/// wide, lit in the kit's blue with `lit`.
fn menu_control(
    ui: &mut Ui,
    id: Id,
    label: Arc<Galley>,
    width: f32,
    lit: bool,
    enabled: bool,
) -> Response {
    let sense = match enabled {
        true => Sense::click(),
        false => Sense::hover(),
    };
    // Allocated inside the scope for the reason a chip is.
    ui.scope(|ui| {
        let (rect, _) = ui.allocate_exact_size(vec2(width, theme::HIT_PANEL), Sense::hover());
        let response = ui.interact(rect, id, sense);
        if !enabled {
            ui.multiply_opacity(theme::DISABLED_OPACITY);
        }
        outline(ui, rect, lit, false);
        if enabled {
            let corner_radius = theme::radius(theme::RADIUS_CHIP);
            widgets::state_overlay(ui, &response, rect, corner_radius);
            widgets::focus_ring(ui, &response, rect, corner_radius);
        }
        let middle = pos2(rect.center().x - 6.0, rect.center().y);
        text::paint(ui.painter(), middle - label.size() * 0.5, label);
        paint_chevron(
            ui,
            pos2(rect.right() - 11.0, rect.center().y),
            theme::TEXT_SECONDARY,
        );
        response
    })
    .inner
}

fn more_label(ui: &Ui) -> Arc<Galley> {
    chip_label_spec()
        .with_color(theme::TEXT_SECONDARY)
        .galley(ui, &tr!("sandbox.more", "More"))
}

/// How wide the control that opens the menu of what is needed now and then is.
fn more_width(ui: &Ui) -> f32 {
    more_label(ui).size().x + 36.0
}

/// The name of the speed the game runs at.
fn speed_label(view: &SandboxView) -> &'static str {
    SPEED_LABELS[view.speed.min(SPEED_LABELS.len() - 1)]
}

/// What stands in for the bar while the controls are hidden, which brings them back when it is
/// clicked. Returns where it is, and whether it was.
pub(super) fn hidden_bar(ctx: &Context, origin: Pos2) -> (Rect, bool) {
    let label = tr!("sandbox.show", "Show controls");
    let shown = Area::new(Id::new("sb_sandbox_hidden"))
        .order(Order::Middle)
        .constrain(false)
        .fixed_pos(origin)
        .show(ctx, |ui| {
            let mut clicked = false;
            let rect = docked_frame(ui, vec2(6.0, 6.0), theme::TIER0_STROKE, |ui| {
                row(ui, theme::HIT_PANEL, |ui| {
                    clicked = ChipSpec::new(chip_id(Icon::Hide), Icon::Hide)
                        .label(Some(&label))
                        .show(ui)
                        .clicked();
                });
            });
            (rect, clicked)
        });
    shown.inner
}

#[cfg(test)]
mod test {
    use super::*;

    const WIDTHS: Widths = Widths {
        bare: 500.0,
        names: [65.0, 50.0, 60.0, 55.0, 30.0],
        keys: 100.0,
    };

    #[test]
    fn names_go_the_least_needed_first_then_the_keycaps_and_then_the_gaps_close() {
        let fit = |room| {
            let fit = WIDTHS.fit(room);
            (fit.names, fit.keys, fit.gap == ITEM_GAP)
        };
        assert_eq!(fit(860.0), ([true; 5], true, true));
        assert_eq!(fit(859.0), ([false, true, true, true, true], true, true));
        assert_eq!(fit(750.0), ([false, false, true, true, true], true, true));
        assert_eq!(fit(600.0), ([false; 5], true, true));
        assert_eq!(fit(599.0), ([false; 5], false, true));
        assert_eq!(fit(499.0), ([false; 5], false, false));
    }
}
