//! The bar along the top of the screen, between the network chip's corner and the resource
//! readout, and what hangs off it: what runs the game (Play, the clock, the speed, Restart), then
//! what changes it (the unit palette and the cheats), then a menu of what is needed now and then,
//! and leaving.
//!
//! Every control is named where the bar has the room. Where it hasn't, the names go one by one, the
//! least needed first, then the gaps between them close. Play stands first, so it stays under the
//! pointer that pressed it whatever comes and goes.

use std::sync::Arc;

use egui::{
    Align, Area, Color32, Context, Frame, Galley, Id, Margin, Order, Painter, Pos2, Rect, Response,
    Sense, Shape, Stroke, StrokeKind, Ui, Vec2, pos2, vec2,
};

use super::icons::{Icon, paint_icon};
use super::{
    HIDE_KEY, ITEM_GAP, PANEL_SHADOW, PAUSE_KEY, SPEED_LABELS, SandboxCommand, SandboxUi,
    SandboxView, hint, hint_at, row,
};
use crate::colors::{BLUE60, BLUE80};
use crate::kit::text::{self, BodyWeight};
use crate::kit::theme;
use crate::kit::widgets::{self, ButtonPlate, MenuSide};
use crate::net_quality::DESIGN_HEIGHT;
use crate::tr;

/// The keycap of the key that goes back to the setup.
pub const RESTART_KEY: &str = "F5";

/// How tall the bar's row is.
const HEIGHT: f32 = 38.0;

/// The bar's padding.
const PAD: Vec2 = vec2(8.0, 6.0);

/// The room between two controls where even the names of none fit.
const TIGHT_GAP: f32 = 5.0;

/// How wide the bar's speed is, and the menu under it.
const SPEED_WIDTH: f32 = 56.0;
const SPEED_MENU_WIDTH: f32 = 96.0;

/// The size of a chip's glyph.
const ICON_SIZE: f32 = 18.0;

/// How much of a chip its name takes: the room before the glyph, between the two, and after.
const CHIP_PAD: f32 = 12.0;
const CHIP_GAP: f32 = 6.0;

const MORE_MENU_WIDTH: f32 = 250.0;
/// The height of a row that holds a keycap.
const KEYCAP_ROW_HEIGHT: f32 = 22.0;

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

/// What of the bar's hangs open under it.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub(super) enum BarMenu {
    /// The speeds to run at.
    Speed,
    /// What is needed now and then.
    More,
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

/// Which of the bar's controls are named, and the room between them.
#[derive(Copy, Clone, PartialEq, Debug)]
struct Fit {
    restart: bool,
    cheats: bool,
    units: bool,
    gap: f32,
}

/// The names of the bar's controls that give way where there is no room for them.
struct Names {
    restart: String,
    cheats: String,
    units: String,
}

impl Names {
    fn new() -> Names {
        Names {
            restart: tr!("sandbox.restart", "Restart"),
            cheats: tr!("sandbox.cheats", "Cheats"),
            units: tr!("sandbox.addUnits", "Add units"),
        }
    }
}

/// How wide the bar's controls are in all, with none of the ones that can go unnamed named, and
/// what each of the things that can go adds.
#[derive(Copy, Clone)]
struct Widths {
    unnamed: f32,
    restart: f32,
    cheats: f32,
    units: f32,
}

impl Widths {
    /// How the controls fit in `room`: the names go first, the least needed one before the others,
    /// then the gaps between the controls close.
    fn fit(&self, room: f32) -> Fit {
        let names = [self.restart, self.cheats, self.units];
        let mut keeps = [true; 3];
        let mut width = self.unnamed + names.iter().sum::<f32>();
        for (keep, name) in keeps.iter_mut().zip(names) {
            if width <= room {
                break;
            }
            *keep = false;
            width -= name;
        }
        let [restart, cheats, units] = keeps;
        Fit {
            restart,
            cheats,
            units,
            gap: match width > room {
                true => TIGHT_GAP,
                false => ITEM_GAP,
            },
        }
    }
}

/// What the bar's controls take, measured before any is drawn.
struct Sizes {
    names: Names,
    fit: Fit,
    play: f32,
    clock: f32,
    more: f32,
}

impl Sizes {
    fn new(ui: &Ui, view: &SandboxView, room: f32) -> Sizes {
        let names = Names::new();
        let play = play_width(ui);
        let clock = clock_width(ui, &clock_text(view));
        let more = more_width(ui);
        let name = |name: &str| name_width(ui, name);
        // Restart, the units, the cheats and leaving, between Play, the clock, the speed, the menu
        // and the two dividers.
        const CHIPS: f32 = 4.0;
        const CONTROLS: f32 = CHIPS + 6.0;
        // Room for ten minutes from the start, so no name goes as the clock reaches them.
        let clock_room = clock.max(clock_width(ui, "00:00"));
        let unnamed =
            CHIPS * theme::HIT_PANEL + play + clock_room + SPEED_WIDTH + more + 2.0 * DIVIDER_WIDTH;
        let widths = Widths {
            unnamed: unnamed + (CONTROLS - 1.0) * ITEM_GAP,
            restart: name(&names.restart),
            cheats: name(&names.cheats),
            units: name(&names.units),
        };
        Sizes {
            fit: widths.fit(room),
            names,
            play,
            clock,
            more,
        }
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
    /// The keycap of the key that does the same.
    key: Option<&'a str>,
}

/// How long the game has run on from the setup.
fn clock_text(view: &SandboxView) -> String {
    // A frame of game time is 42 ms.
    let seconds = u64::from(view.clock) * 42 / 1000;
    format!("{}:{:02}", seconds / 60, seconds % 60)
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
        let corner_radius = theme::radius(theme::RADIUS_PANEL);
        let room = layout.band_end - layout.origin.x - PAD.x * 2.0;
        let response = area.show(ctx, |ui| {
            let frame = Frame::NONE
                .fill(theme::TIER0_FILL)
                .corner_radius(corner_radius)
                .shadow(PANEL_SHADOW)
                .inner_margin(Margin::symmetric(PAD.x as i8, PAD.y as i8))
                .show(ui, |ui| {
                    row(ui, HEIGHT, |ui| {
                        self.bar_contents(ui, view, room, asked, &mut places);
                    });
                });
            ui.painter().add(Shape::rect_stroke(
                frame.response.rect,
                corner_radius,
                Stroke::new(theme::HAIRLINE, theme::TIER0_STROKE),
                StrokeKind::Inside,
            ));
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
        divider(ui);
        self.make_controls(ui, view, &sizes);
        places.more = self.more(ui, sizes.more);
        divider(ui);
        let leave = chip(
            ui,
            ChipSpec::new(Icon::Leave, &tr!("sandbox.leave", "Leave"), true).danger(),
        );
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
        let Sizes { names, fit, .. } = sizes;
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
        let play = plate_chip(ui, icon, &label, vec2(sizes.play, HEIGHT), plate, true);
        hint(ui, &play, &label, None, &[PAUSE_KEY]);
        if play.clicked() {
            asked.push(SandboxCommand::SetPaused(!view.paused));
        }
        clock(ui, view, sizes.clock);
        places.speed = self.speed(ui, view);
        let restart = chip(
            ui,
            ChipSpec::new(Icon::Restart, &names.restart, !fit.restart).enabled(view.can_go_back()),
        );
        let note = match (view.state_unavailable, view.edited) {
            (Some(_), _) => tr!("sandbox.restartNoReturn", "This map can't go back to 0:00."),
            (None, true) => tr!(
                "sandbox.restartDropsNote",
                "Back to 0:00, without what you changed since."
            ),
            (None, false) => tr!("sandbox.restartNote", "Back to 0:00."),
        };
        hint(ui, &restart, &names.restart, Some(&note), &[RESTART_KEY]);
        if restart.clicked() {
            asked.push(SandboxCommand::Restart);
        }
    }

    /// What changes the game: the unit palette and the cheats.
    fn make_controls(&mut self, ui: &mut Ui, view: &SandboxView, sizes: &Sizes) {
        let Sizes { names, fit, .. } = sizes;
        let placing = view.can_spawn && self.palette.is_out();
        let units = chip(
            ui,
            ChipSpec::new(Icon::Units, &names.units, !fit.units)
                .enabled(view.can_spawn)
                .lit(placing),
        );
        let note = (!view.can_spawn).then(unavailable_note);
        hint(ui, &units, &names.units, note.as_deref(), &[]);
        if units.clicked() {
            self.palette.set_out(!placing);
        }

        let cheats = chip(
            ui,
            ChipSpec::new(Icon::Cheats, &names.cheats, !fit.cheats).lit(self.cheats_open),
        );
        hint(ui, &cheats, &names.cheats, None, &[]);
        if cheats.clicked() {
            self.show_cheats(!self.cheats_open);
        }
    }

    /// The menu of what is needed now and then. Returns where what opens it is.
    fn more(&mut self, ui: &mut Ui, width: f32) -> Rect {
        let open = self.menu == Some(BarMenu::More);
        let label = more_label(ui);
        let response = menu_control(ui, Id::new("sb_sandbox_more"), label, width, open, true);
        if response.clicked() {
            self.menu = (!open).then_some(BarMenu::More);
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
            let mut shown = widgets::MenuRow::new(label)
                .id(more_row_id(row))
                .icon(&paint)
                .enabled(spec.enabled)
                .compact();
            if let Some(key) = spec.key {
                shown = shown.note(key);
            }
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
            ..MoreSpec::default()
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
            key: Some(HIDE_KEY),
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
            MoreRow::Hide => self.toggle_hidden(),
        }
    }

    /// The speed the game runs at, with the others in a menu under it. Returns where it is.
    fn speed(&mut self, ui: &mut Ui, view: &SandboxView) -> Rect {
        let open = self.menu == Some(BarMenu::Speed);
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
                false => Some(BarMenu::Speed),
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
            BarMenu::Speed => bar.speed,
            BarMenu::More => bar.more,
        };
        let (rect, outside) = match menu {
            BarMenu::Speed => {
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
            BarMenu::More => {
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

/// How long the game has run on from the setup, lit while it runs.
fn clock(ui: &mut Ui, view: &SandboxView, width: f32) {
    let (rect, response) = ui.allocate_exact_size(vec2(width, HEIGHT), Sense::hover());
    let color = match view.paused {
        true => theme::TEXT_PRIMARY,
        false => theme::TEXT_POSITIVE,
    };
    let galley = clock_spec().with_color(color).galley(ui, &clock_text(view));
    text::paint(ui.painter(), rect.center() - galley.size() * 0.5, galley);
    hint(ui, &response, &tr!("sandbox.clock", "Game time"), None, &[]);
}

/// What naming a chip adds to its width.
fn name_width(ui: &Ui, name: &str) -> f32 {
    let label = chip_label_spec().galley(ui, name).size().x;
    CHIP_PAD + ICON_SIZE + CHIP_GAP + label + CHIP_PAD - theme::HIT_PANEL
}

/// The outline of one of the bar's controls, lit in the kit's blue while it is on.
fn outline(ui: &Ui, rect: Rect, lit: bool) {
    let corner_radius = theme::radius(theme::RADIUS_CHIP);
    if lit {
        ui.painter()
            .rect_filled(rect, corner_radius, theme::alpha(BLUE60, 0.45));
    }
    let edge = match lit {
        true => BLUE80,
        false => theme::CHIP_STROKE,
    };
    ui.painter().add(Shape::rect_stroke(
        rect,
        corner_radius,
        Stroke::new(theme::HAIRLINE, edge),
        StrokeKind::Inside,
    ));
}

/// A plate button with a glyph before its name.
pub(super) fn plate_chip(
    ui: &mut Ui,
    icon: Icon,
    label: &str,
    size: Vec2,
    plate: ButtonPlate,
    enabled: bool,
) -> Response {
    let spec = match size.y >= HEIGHT {
        true => play_spec(),
        false => text::button_label(13.0).with_letter_spacing(1.2),
    };
    let response = ui
        .add_enabled_ui(enabled, |ui| {
            widgets::plate_button(ui, &spec, "", size, plate)
        })
        .inner;
    let color = match enabled {
        true => plate.label,
        false => theme::alpha(plate.label, theme::DISABLED_OPACITY),
    };
    let rect = response.rect;
    let glyph = 18.0;
    let galley = spec.galley(ui, label);
    let left = rect.center().x - (glyph + CHIP_GAP + galley.size().x) * 0.5;
    paint_icon(
        ui.painter(),
        pos2(left + glyph * 0.5, rect.center().y),
        glyph,
        icon,
        color,
    );
    text::paint_tinted(
        ui.painter(),
        pos2(
            left + glyph + CHIP_GAP,
            rect.center().y - galley.size().y * 0.5,
        ),
        galley,
        color,
    );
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
        outline(ui, rect, lit);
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
    more_label(ui).size().x + 2.0 * CHIP_PAD + 12.0
}

const CHEVRON_SIZE: Vec2 = vec2(10.0, 6.0);

fn paint_chevron(ui: &Ui, center: Pos2, color: Color32) {
    let chevron = Rect::from_center_size(center, CHEVRON_SIZE);
    ui.painter().add(Shape::line(
        vec![
            chevron.left_top() + vec2(0.7, 0.7),
            pos2(chevron.center().x, chevron.bottom() - 0.8),
            chevron.right_top() + vec2(-0.7, 0.7),
        ],
        Stroke::new(1.4, color),
    ));
}

/// One of the bar's chips.
struct ChipSpec<'a> {
    icon: Icon,
    label: &'a str,
    compact: bool,
    enabled: bool,
    danger: bool,
    lit: bool,
}

impl<'a> ChipSpec<'a> {
    fn new(icon: Icon, label: &'a str, compact: bool) -> ChipSpec<'a> {
        ChipSpec {
            icon,
            label,
            compact,
            enabled: true,
            danger: false,
            lit: false,
        }
    }

    fn enabled(mut self, enabled: bool) -> Self {
        self.enabled = enabled;
        self
    }

    fn danger(mut self) -> Self {
        self.danger = true;
        self
    }

    /// Lights the chip in the kit's blue while what it opens is open.
    fn lit(mut self, lit: bool) -> Self {
        self.lit = lit;
        self
    }
}

/// The style of a chip's label.
fn chip_label_spec() -> text::TextSpec {
    text::body(12.5, BodyWeight::Medium).with_letter_spacing(0.8)
}

/// A chip: an outline holding a glyph, and a name where there is room for one. A disabled chip
/// still senses the pointer, so its card can say why.
fn chip(ui: &mut Ui, spec: ChipSpec<'_>) -> Response {
    let gap = 6.0;
    let label = (!spec.compact).then(|| chip_label_spec().galley(ui, spec.label));
    let width = match &label {
        Some(label) => 12.0 + ICON_SIZE + gap + label.size().x + 12.0,
        None => theme::HIT_PANEL,
    };
    let sense = match spec.enabled {
        true => Sense::click(),
        false => Sense::hover(),
    };
    // The allocation is made inside the scope: a scope allocates its own rect in the bar, and one
    // left empty beside the chip would still take a gap of the bar's spacing.
    ui.scope(|ui| {
        let (rect, _) = ui.allocate_exact_size(vec2(width, theme::HIT_PANEL), Sense::hover());
        // Named for its glyph, which one chip of a bar has, so a press and its release are of one
        // chip whatever came or went beside it between them.
        let response = ui.interact(rect, Id::new(("sb_sandbox_chip", spec.icon)), sense);
        if !ui.is_rect_visible(rect) {
            return response;
        }
        if !spec.enabled {
            ui.multiply_opacity(theme::DISABLED_OPACITY);
        }
        let corner_radius = theme::radius(theme::RADIUS_CHIP);
        match spec.danger {
            true => {
                let edge = theme::alpha(theme::TEXT_NEGATIVE, 0.4);
                ui.painter().add(Shape::rect_stroke(
                    rect,
                    corner_radius,
                    Stroke::new(theme::HAIRLINE, edge),
                    StrokeKind::Inside,
                ));
            }
            false => outline(ui, rect, spec.lit),
        }
        if spec.enabled {
            widgets::state_overlay(ui, &response, rect, corner_radius);
            widgets::focus_ring(ui, &response, rect, corner_radius);
        }
        let color = if spec.danger {
            theme::TEXT_DANGER
        } else if spec.enabled && (spec.lit || response.hovered()) {
            theme::TEXT_PRIMARY
        } else {
            theme::TEXT_SECONDARY
        };
        let y = rect.center().y;
        match label {
            Some(label) => {
                let x = rect.left() + 12.0;
                paint_icon(
                    ui.painter(),
                    pos2(x + ICON_SIZE * 0.5, y),
                    ICON_SIZE,
                    spec.icon,
                    color,
                );
                text::paint_tinted(
                    ui.painter(),
                    pos2(x + ICON_SIZE + gap, y - label.size().y * 0.5),
                    label,
                    color,
                );
            }
            None => paint_icon(ui.painter(), rect.center(), ICON_SIZE, spec.icon, color),
        }
        response
    })
    .inner
}

/// A hairline standing between two groups of the bar's controls.
const DIVIDER_WIDTH: f32 = 3.0;

fn divider(ui: &mut Ui) {
    let (rect, _) = ui.allocate_exact_size(vec2(DIVIDER_WIDTH, 24.0), Sense::hover());
    ui.painter().add(Shape::line_segment(
        [
            pos2(rect.center().x, rect.top()),
            pos2(rect.center().x, rect.bottom()),
        ],
        Stroke::new(theme::HAIRLINE, theme::TIER0_STROKE),
    ));
}

/// The name of the speed the game runs at.
fn speed_label(view: &SandboxView) -> &'static str {
    SPEED_LABELS[view.speed.min(SPEED_LABELS.len() - 1)]
}

/// What stands in for the bar while the controls are hidden: a reminder of the key that brings them
/// back, which brings them back when clicked as well. Returns where it is.
pub(super) fn hidden_bar(ctx: &Context, origin: Pos2, hidden: &mut bool) -> Rect {
    Area::new(Id::new("sb_sandbox_hidden"))
        .order(Order::Middle)
        .constrain(false)
        .fixed_pos(origin)
        .show(ctx, |ui| {
            let corner_radius = theme::radius(theme::RADIUS_PANEL);
            let frame = Frame::NONE
                .fill(theme::TIER0_FILL)
                .corner_radius(corner_radius)
                .shadow(PANEL_SHADOW)
                .inner_margin(Margin::symmetric(12, 8))
                .show(ui, |ui| {
                    row(ui, KEYCAP_ROW_HEIGHT, |ui| {
                        ui.spacing_mut().item_spacing.x = ITEM_GAP;
                        let (icon, _) =
                            ui.allocate_exact_size(Vec2::splat(ICON_SIZE), Sense::hover());
                        paint_icon(
                            ui.painter(),
                            icon.center(),
                            ICON_SIZE,
                            Icon::Hide,
                            theme::TEXT_DIM,
                        );
                        ui.label(
                            text::body(13.0, BodyWeight::Regular)
                                .with_color(theme::TEXT_SECONDARY)
                                .job(&tr!("sandbox.hidden", "Controls hidden")),
                        );
                        widgets::kbd(ui, HIDE_KEY);
                    });
                });
            let rect = frame.response.rect;
            ui.painter().add(Shape::rect_stroke(
                rect,
                corner_radius,
                Stroke::new(theme::HAIRLINE, theme::TIER0_STROKE),
                StrokeKind::Inside,
            ));
            let response = ui.interact(rect, Id::new("sb_sandbox_hidden_show"), Sense::click());
            widgets::state_overlay(ui, &response, rect, corner_radius);
            if response.clicked() {
                *hidden = false;
            }
            rect
        })
        .inner
}

#[cfg(test)]
mod test {
    use super::*;

    const WIDTHS: Widths = Widths {
        unnamed: 500.0,
        restart: 65.0,
        cheats: 60.0,
        units: 80.0,
    };

    #[test]
    fn names_go_the_least_needed_first_and_then_the_gaps_close() {
        let named = |room| {
            let fit = WIDTHS.fit(room);
            ([fit.restart, fit.cheats, fit.units], fit.gap == ITEM_GAP)
        };
        assert_eq!(named(705.0), ([true; 3], true));
        assert_eq!(named(704.0), ([false, true, true], true));
        assert_eq!(named(600.0), ([false, false, true], true));
        assert_eq!(named(500.0), ([false; 3], true));
        assert_eq!(named(499.0), ([false; 3], false));
    }
}
