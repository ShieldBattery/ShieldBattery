//! The panel docked at the right edge of the screen, between the resource readout and the command
//! card, and what the sandbox's panels are built of. It is there only while there is something for
//! it to show: the scenario being made or the cheats, opened from the bar and closed there, by
//! its own Close or by `Esc`; the group of a side's simple rules open; or else, while the unit
//! palette is out, the units selected (whose they are, their health and their order).

use egui::{
    Area, Color32, Context, Frame, Id, Margin, Order, Rect, ScrollArea, Sense, Shape, Stroke,
    StrokeKind, Ui, UiBuilder, Vec2, pos2, vec2,
};

use super::authoring::icon_button;
use super::icons::{Icon, paint_icon};
use super::palette::{SpawnRace, TILE_CODE_SIZE};
use super::{
    EDGE_GAP, HEALTH_STEPS, PANEL_SHADOW, Page, Panel, SandboxCommand, SandboxUi, SandboxView,
    SelectionView, SessionCommand, hint, row, thousands,
};
use crate::colors::{BLUE60, BLUE80, BLUE99};
use crate::kit::text::{self, BodyWeight};
use crate::kit::widgets::ButtonPlate;
use crate::kit::{theme, widgets};
use crate::observer::{ProductionIcon, paint_unit_tile};
use crate::{tr, tr_plural};

/// How wide the panel is.
pub(super) const WIDTH: f32 = 336.0;

/// How far down the screen the panel starts on a 1080-point-tall screen, clear of the resource
/// readout.
const TOP: f32 = 64.0;

/// Where the command card's top is, as a share of the screen's height, which the panel ends above.
const COMMAND_CARD_TOP: f32 = 733.0 / 1080.0;

/// The panel's padding.
const PAD: f32 = 12.0;

/// The height of a row of chips.
pub(super) const CHIP_ROW: f32 = 30.0;

/// The height of the button under the scenario that tries it, and the room over it.
const TRY_HEIGHT: f32 = 38.0;
const TRY_GAP: f32 = 10.0;

/// Where the panel stands on `screen`: its top left corner, and the most height it has.
pub(super) fn place(screen: Rect) -> (egui::Pos2, f32) {
    let top = screen.top() + TOP;
    let bottom = screen.top() + screen.height() * COMMAND_CARD_TOP - 9.0;
    (
        pos2(screen.right() - EDGE_GAP - WIDTH, top),
        (bottom - top).max(120.0),
    )
}

/// What the panel shows this frame.
#[derive(Copy, Clone, PartialEq, Eq)]
enum Shown {
    Settings,
    Scenario(Page),
    Group,
    Selection,
}

fn shown(sandbox: &SandboxUi, view: &SandboxView) -> Option<Shown> {
    let group = super::groups::open_group(view).is_some();
    match sandbox.panel {
        Some(Panel::Settings) => Some(Shown::Settings),
        Some(Panel::Scenario(Page::Front | Page::Computers)) | None if group => Some(Shown::Group),
        Some(Panel::Scenario(page)) => Some(Shown::Scenario(page)),
        // What changes the units selected goes with what places them, so that selecting units puts
        // nothing up while the game is only played.
        None if !sandbox.palette.is_out(view) => None,
        None => view.selection.as_ref().map(|_| Shown::Selection),
    }
}

/// Draws the panel, returning where it is, or `None` with nothing to show.
pub(super) fn draw(
    ctx: &Context,
    sandbox: &mut SandboxUi,
    view: &SandboxView,
    preview: Option<&super::SessionView>,
    screen: Rect,
    asked: &mut Vec<SandboxCommand>,
) -> Option<Rect> {
    let shown = shown(sandbox, view)?;
    let (origin, max_height) = place(screen);
    let rect = Area::new(Id::new("sb_sandbox_inspector"))
        .order(Order::Middle)
        .constrain(false)
        .fixed_pos(origin)
        .show(ctx, |ui| {
            docked_frame(ui, PAD, |ui| {
                let content = WIDTH - PAD * 2.0;
                ui.set_width(content);
                ui.spacing_mut().item_spacing = vec2(0.0, 6.0);
                let header_height = header(ui, sandbox, view, shown, asked);
                ui.add_space(2.0);
                widgets::divider(ui);
                ui.add_space(4.0);
                let can_try = shown == Shown::Scenario(Page::Front) && can_try(sandbox, view);
                let foot = match can_try {
                    true => TRY_HEIGHT + TRY_GAP,
                    false => 0.0,
                };
                let height = max_height - PAD * 2.0 - header_height - 16.0 - foot;
                // Each thing it shows scrolls on its own.
                let body = match shown {
                    Shown::Settings => "sb_sandbox_settings_body",
                    Shown::Scenario(page) => page.body_id(),
                    Shown::Group => "sb_sandbox_group_body",
                    Shown::Selection => "sb_sandbox_selection_body",
                };
                scrolled_body(ui, body, content, height, |ui| {
                    ui.spacing_mut().item_spacing = vec2(0.0, 6.0);
                    match shown {
                        Shown::Settings => {
                            let has_scenario = sandbox.scenario_on_bar(view);
                            let state = &mut sandbox.settings;
                            super::settings::settings(ui, state, view, has_scenario, asked);
                        }
                        Shown::Scenario(page) => {
                            scenario_page(ui, sandbox, view, preview, page, asked);
                        }
                        Shown::Group => {
                            super::groups::detail(ui, &mut sandbox.groups, view, asked);
                        }
                        Shown::Selection => {
                            if let Some(selection) = &view.selection {
                                selected(ui, view, selection, asked);
                            }
                        }
                    }
                });
                if can_try {
                    ui.add_space(TRY_GAP - 6.0);
                    try_button(ui, asked);
                }
            })
        })
        .inner;
    Some(rect)
}

/// Whether the scenario can be tried: it has something to pass, which an attempt needs, in a game
/// that can go back to its start.
pub(super) fn can_try(sandbox: &SandboxUi, view: &SandboxView) -> bool {
    sandbox.authoring.goal_form.is_none()
        && view.state_unavailable.is_none()
        && view.scenario_draft.as_ref().is_some_and(|x| x.playable())
}

/// The button that tries the scenario as a player would.
fn try_button(ui: &mut Ui, asked: &mut Vec<SandboxCommand>) {
    let label = tr!("sandbox.tryIt", "Try it");
    let size = vec2(ui.available_width(), TRY_HEIGHT);
    let response =
        super::bar::plate_chip(ui, Icon::Play, &label, size, ButtonPlate::primary(), true);
    if response.clicked() {
        asked.push(SandboxCommand::Session(SessionCommand::Try));
    }
}

/// One page of the scenario being made.
fn scenario_page(
    ui: &mut Ui,
    sandbox: &mut SandboxUi,
    view: &SandboxView,
    preview: Option<&super::SessionView>,
    page: Page,
    asked: &mut Vec<SandboxCommand>,
) {
    let mut opened = None;
    match page {
        Page::Front => {
            opened = super::authoring::front(ui, &mut sandbox.authoring, view, asked);
        }
        Page::Fails => super::authoring::fails(ui, &mut sandbox.authoring, view, asked),
        Page::Levels => super::authoring::levels_page(ui, view, asked),
        Page::Computers => opened = super::authoring::computers(ui, view, asked),
        Page::Areas => super::areas::inspector(ui, &mut sandbox.areas, view, asked),
        Page::ExampleRun => {
            super::reference::inspector(ui, &mut sandbox.reference, view, preview, asked);
        }
    }
    if let Some(page) = opened.or_else(|| sandbox.authoring.open_page.take()) {
        sandbox.show_panel(Some(Panel::Scenario(page)));
    }
}

/// The fill, edge and shadow of a panel docked at the edge of the screen, `add` laying out what it
/// holds. Returns where it is.
pub(super) fn docked_frame(ui: &mut Ui, pad: f32, add: impl FnOnce(&mut Ui)) -> Rect {
    let corner_radius = theme::radius(theme::RADIUS_PANEL);
    let frame = Frame::NONE
        .fill(theme::TIER0_FILL)
        .corner_radius(corner_radius)
        .shadow(PANEL_SHADOW)
        .inner_margin(Margin::same(pad as i8))
        .show(ui, add);
    ui.painter().add(Shape::rect_stroke(
        frame.response.rect,
        corner_radius,
        Stroke::new(theme::HAIRLINE, theme::TIER0_STROKE),
        StrokeKind::Inside,
    ));
    frame.response.rect
}

/// How much of a docked panel's padding the scroll bar of its body stands in.
const BAR_ROOM: f32 = 8.0;

/// The body of a docked panel, `width` across and as tall as what `add` lays out in it up to
/// `height`, past which it scrolls, with a fade along its bottom while more of it lies below.
pub(super) fn scrolled_body(
    ui: &mut Ui,
    id: &str,
    width: f32,
    height: f32,
    add: impl FnOnce(&mut Ui),
) {
    // Given its place outright: an area's own space is only as tall as it was the frame before,
    // which would hold the panel at its first height, and the scroll bar stands past the body,
    // which would widen the panel as it came and went.
    let place = Rect::from_min_size(ui.cursor().min, vec2(width + BAR_ROOM, height.max(40.0)));
    let mut child = ui.new_child(UiBuilder::new().max_rect(place));
    let scroll = &mut child.spacing_mut().scroll;
    scroll.bar_width = BAR_ROOM - 3.0;
    scroll.bar_inner_margin = 3.0;
    scroll.bar_outer_margin = 0.0;
    let scrolled = ScrollArea::vertical()
        .id_salt(id)
        .max_height(place.height())
        .auto_shrink([false, true])
        .show(&mut child, |ui| {
            ui.set_width(width);
            add(ui);
        });
    let shown = child.min_rect().height();
    let below = scrolled.content_size.y - scrolled.state.offset.y - shown;
    if below > 1.0 {
        let body = Rect::from_min_size(place.min, vec2(width, shown));
        ui.painter()
            .add(more_below_fade(body, below.min(MORE_BELOW)));
    }
    ui.allocate_space(vec2(width, shown));
}

/// How tall the fade over the bottom of a panel's body is while more of it lies below.
const MORE_BELOW: f32 = 32.0;

/// A fade into the panel's fill along the bottom of `body`, `height` tall, saying more of the
/// body lies below where it scrolls to.
fn more_below_fade(body: Rect, height: f32) -> Shape {
    const ROWS: usize = 6;
    let top = body.bottom() - height;
    let mut mesh = egui::Mesh::default();
    for row in 0..=ROWS {
        let along = row as f32 / ROWS as f32;
        let y = top + height * along;
        let color = theme::TIER0_FILL.gamma_multiply(along * along * (3.0 - 2.0 * along));
        mesh.colored_vertex(pos2(body.left(), y), color);
        mesh.colored_vertex(pos2(body.right(), y), color);
    }
    for row in 0..ROWS as u32 {
        let top = row * 2;
        mesh.add_triangle(top, top + 1, top + 2);
        mesh.add_triangle(top + 1, top + 3, top + 2);
    }
    Shape::mesh(mesh)
}

/// The header: a glyph, the selected units' icon or the way back, what the panel shows and a line
/// under it, and for what the bar opens, the way to close it. Returns how tall it is.
fn header(
    ui: &mut Ui,
    sandbox: &mut SandboxUi,
    view: &SandboxView,
    shown: Shown,
    asked: &mut Vec<SandboxCommand>,
) -> f32 {
    enum Lead {
        Glyph(Icon),
        /// The way back to the scenario's front page.
        Back,
        /// The icon of a kind of unit, and the color of whose it is.
        Unit(Option<ProductionIcon>, Color32),
    }
    let (lead, title, subtitle) = match shown {
        Shown::Settings => (
            Lead::Glyph(Icon::Cheats),
            tr!("sandbox.cheats", "Cheats"),
            view.map_name.clone(),
        ),
        Shown::Scenario(Page::Front) => (
            Lead::Glyph(Icon::Scenario),
            view.scenario_name(),
            view.map_name.clone(),
        ),
        Shown::Scenario(page) => (Lead::Back, page.title(), view.scenario_name()),
        Shown::Group => {
            let (title, subtitle) = super::groups::header_text(view).unwrap_or_default();
            (Lead::Glyph(Icon::Computers), title, subtitle)
        }
        Shown::Selection => match &view.selection {
            Some(selection) => {
                let owner = view.player_name(selection.owner);
                let race = view
                    .player(selection.owner)
                    .and_then(|x| x.race)
                    .map(SpawnRace::label);
                let subtitle = match race {
                    Some(race) => format!("{owner} · {race}"),
                    None => owner,
                };
                (
                    Lead::Unit(selection.icon, view.player_color(selection.owner)),
                    selection_title(selection),
                    subtitle,
                )
            }
            None => return 0.0,
        },
    };
    let closes = shown != Shown::Selection;
    let lead_size = 34.0;
    let height = 40.0;
    row(ui, height, |ui| {
        ui.spacing_mut().item_spacing.x = 10.0;
        match lead {
            Lead::Back => {
                let back = icon_button(ui, Icon::Back, lead_size, true);
                hint(ui, &back, &tr!("sandbox.back", "Back"), None, &["Esc"]);
                if back.clicked() {
                    sandbox.show_panel(Some(Panel::Scenario(Page::Front)));
                }
            }
            Lead::Glyph(icon) => {
                let (rect, _) = ui.allocate_exact_size(Vec2::splat(lead_size), Sense::hover());
                ui.painter().rect_filled(
                    rect,
                    theme::radius(theme::RADIUS_CHIP),
                    theme::alpha(BLUE60, 0.22),
                );
                paint_icon(ui.painter(), rect.center(), 22.0, icon, BLUE99);
            }
            Lead::Unit(icon, owner) => {
                let (rect, _) = ui.allocate_exact_size(Vec2::splat(lead_size), Sense::hover());
                if let Some(icon) = icon {
                    paint_unit_tile(ui, rect, &icon, owner, false, 1.0, TILE_CODE_SIZE);
                }
            }
        }
        let width = match closes {
            true => ui.available_width() - CHIP_ROW - 10.0,
            false => ui.available_width(),
        };
        let (rect, response) = ui.allocate_exact_size(vec2(width, height), Sense::hover());
        let title_spec = text::player_name(20.0);
        let title_galley = title_spec.layout(ui.ctx(), title_spec.job_truncated(&title, width));
        let subtitle_spec = text::body(12.5, BodyWeight::Regular).with_color(theme::TEXT_DIM);
        let subtitle_galley =
            subtitle_spec.layout(ui.ctx(), subtitle_spec.job_truncated(&subtitle, width));
        // Cut short, the whole title and subtitle show on hover.
        if title_galley.elided || subtitle_galley.elided {
            hint(ui, &response, &title, Some(&subtitle), &[]);
        }
        let title_height = title_galley.size().y;
        let top = rect.center().y - (title_height + subtitle_galley.size().y) * 0.5;
        text::paint(ui.painter(), pos2(rect.left(), top), title_galley);
        text::paint(
            ui.painter(),
            pos2(rect.left(), top + title_height),
            subtitle_galley,
        );
        if closes {
            let close = icon_button(ui, Icon::Close, CHIP_ROW, true);
            hint(ui, &close, &tr!("sandbox.close", "Close"), None, &["Esc"]);
            if close.clicked() {
                if shown == Shown::Group {
                    asked.push(super::groups::close_group());
                }
                sandbox.show_panel(None);
            }
        }
    });
    height
}

/// The panel's title for `selection`: the kind and how many, or how many of mixed kinds.
fn selection_title(selection: &SelectionView) -> String {
    match (&selection.name, selection.count) {
        (Some(name), 1) => name.clone(),
        (Some(name), count) => tr!(
            "sandbox.selectionOfKind",
            "×{{count}} {{name}}",
            name = name,
            count = count
        ),
        (None, count) => tr_plural!(
            "sandbox.selectionMixed",
            count as u64,
            one = "{{count}} unit",
            other = "{{count}} units"
        ),
    }
}

/// The heading over one of a panel's sections.
pub(super) fn section(ui: &mut Ui, label: &str) {
    ui.add_space(2.0);
    ui.label(text::column_label().job(label));
}

/// A one-line field to type into, as wide as the room it stands in, `placeholder` shown while it
/// is empty. Takes at most `max` UTF-16 units, as a scenario's text is measured where it is checked
/// and stored: a character outside the Basic Multilingual Plane (an emoji, say) counts twice.
pub(super) fn text_field(
    ui: &mut Ui,
    id: Id,
    typed: &mut String,
    placeholder: &str,
    max: usize,
) -> egui::Response {
    let spec = text::body(13.5, BodyWeight::Regular);
    let field = egui::TextEdit::singleline(typed)
        .id(id)
        .font(spec.font.clone())
        .text_color(theme::TEXT_PRIMARY)
        .background_color(egui::Color32::from_rgba_unmultiplied(24, 32, 49, 200))
        .hint_text(
            text::body(13.5, BodyWeight::Regular)
                .with_color(theme::TEXT_DIM)
                .job(placeholder),
        )
        .char_limit(max)
        .margin(Margin::symmetric(8, 6))
        .desired_width(ui.available_width());
    let response = ui.add(field);
    if typed.encode_utf16().count() > max {
        *typed = super::authoring::truncate_utf16(typed, max);
    }
    response
}

/// A line of quiet text, wrapped to the panel.
pub(super) fn note(ui: &mut Ui, note: &str) {
    let width = ui.available_width();
    ui.label(
        text::body(12.5, BodyWeight::Regular)
            .with_color(theme::TEXT_DIM)
            .job_wrapped(note, width),
    );
}

/// A chip that is one of a set, lit in the kit's blue while it is the one taken, marked with a
/// player's color where it stands for one. Returns its response.
pub(super) fn choice_chip(
    ui: &mut Ui,
    id: Id,
    label: &str,
    color: Option<Color32>,
    taken: bool,
    width: f32,
) -> egui::Response {
    let (rect, _) = ui.allocate_exact_size(vec2(width, CHIP_ROW), Sense::hover());
    let response = ui.interact(rect, id, Sense::click());
    let corner_radius = theme::radius(theme::RADIUS_CHIP);
    let painter = ui.painter();
    if taken {
        painter.rect_filled(rect, corner_radius, theme::alpha(BLUE60, 0.4));
    }
    painter.add(Shape::rect_stroke(
        rect,
        corner_radius,
        Stroke::new(
            theme::HAIRLINE,
            match taken {
                true => BLUE80,
                false => theme::CHIP_STROKE,
            },
        ),
        StrokeKind::Inside,
    ));
    if !taken {
        widgets::state_overlay(ui, &response, rect, corner_radius);
    }
    widgets::focus_ring(ui, &response, rect, corner_radius);
    let mut x = rect.left() + 8.0;
    if let Some(color) = color {
        let swatch = Rect::from_min_size(pos2(x, rect.center().y - 5.0), Vec2::splat(10.0));
        ui.painter().rect_filled(swatch, theme::radius(2), color);
        x += 16.0;
    }
    let spec = text::body(13.0, BodyWeight::Medium).with_color(match taken {
        true => BLUE99,
        false => theme::TEXT_SECONDARY,
    });
    let job = spec.job_truncated(label, rect.right() - 6.0 - x);
    let galley = spec.layout(ui.ctx(), job);
    text::paint(
        ui.painter(),
        pos2(x, rect.center().y - galley.size().y * 0.5),
        galley,
    );
    response
}

/// Lays out `count` chips of a set `per_row` to a row, each as wide as the row allows, `add`
/// drawing the one at an index at the width given.
pub(super) fn chip_rows(
    ui: &mut Ui,
    count: usize,
    per_row: usize,
    mut add: impl FnMut(&mut Ui, usize, f32),
) {
    let gap = 6.0;
    let per_row = per_row.max(1);
    let width = (ui.available_width() - gap * (per_row - 1) as f32) / per_row as f32;
    let mut index = 0;
    while index < count {
        row(ui, CHIP_ROW, |ui| {
            ui.spacing_mut().item_spacing.x = gap;
            for _ in 0..per_row {
                if index >= count {
                    break;
                }
                add(ui, index, width);
                index += 1;
            }
        });
    }
}

/// The units selected: their health, what they are doing, and the way to take them off the map.
fn selected(
    ui: &mut Ui,
    view: &SandboxView,
    selection: &SelectionView,
    asked: &mut Vec<SandboxCommand>,
) {
    if selection.max_hit_points > 0 {
        health(ui, selection, asked);
    }
    if let Some(order) = selection.order {
        section(ui, &tr!("sandbox.order", "Order"));
        ui.label(text::body(14.0, BodyWeight::Medium).job(&order.text()));
    }
    ui.add_space(2.0);
    let label = tr!("sandbox.remove", "Remove");
    let size = vec2(ui.available_width(), CHIP_ROW + 2.0);
    let plate = ButtonPlate::destructive();
    let response = super::bar::plate_chip(ui, Icon::Delete, &label, size, plate, view.can_remove);
    hint(ui, &response, &label, None, &["Delete"]);
    if response.clicked() {
        asked.push(SandboxCommand::RemoveSelection);
    }
}

/// The selected units' health together, and the shares of their most it can be set to.
fn health(ui: &mut Ui, selection: &SelectionView, asked: &mut Vec<SandboxCommand>) {
    section(ui, &tr!("sandbox.health", "Health"));
    let fraction = selection.hit_points as f32 / selection.max_hit_points as f32;
    let color = if fraction > 0.66 {
        theme::TEXT_POSITIVE
    } else if fraction > 0.33 {
        theme::TEXT_WARNING
    } else {
        theme::TEXT_NEGATIVE
    };
    widgets::progress_bar(ui, fraction, color);
    let health = match selection.count {
        0 | 1 => format!(
            "{} / {}",
            thousands(selection.hit_points),
            thousands(selection.max_hit_points)
        ),
        _ => tr!(
            "sandbox.healthTogether",
            "{{hp}} / {{max}} together",
            hp = thousands(selection.hit_points),
            max = thousands(selection.max_hit_points)
        ),
    };
    ui.label(text::numeral(15.0).job(&health));
    chip_rows(
        ui,
        HEALTH_STEPS.len(),
        HEALTH_STEPS.len(),
        |ui, index, width| {
            let percent = HEALTH_STEPS[index];
            let label = format!("{percent}%");
            let spec = text::numeral(14.0).with_color(theme::TEXT_SECONDARY);
            let response = widgets::chip_button(ui, &spec, &label, vec2(width, CHIP_ROW));
            hint(
                ui,
                &response,
                &tr!("sandbox.setHealth", "Set health"),
                Some(&tr!(
                    "sandbox.setHealthNote",
                    "Sets every selected unit to this share of its most."
                )),
                &[],
            );
            if response.clicked() {
                asked.push(SandboxCommand::SetSelectionHealth(percent));
            }
        },
    );
}
