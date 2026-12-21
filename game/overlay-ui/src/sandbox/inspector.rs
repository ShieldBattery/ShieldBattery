//! The inspector docked at the right edge of the screen while the game is edited, between the
//! resource readout and the command card. Its header names what it shows: the scenario with nothing
//! selected (its players, their starting resources and the cheats), the unit palette with the
//! Units tool, what the Erase tool does, the units selected (whose they are, their health and
//! their order), the group of a side's simple rules open, or the scenario's goals with the Goals
//! tool.

use egui::{
    Align, Area, Context, Frame, Id, Layout, Margin, Order, Rect, ScrollArea, Sense, Shape, Stroke,
    StrokeKind, Ui, Vec2, pos2, vec2,
};

use super::icons::{Icon, paint_icon};
use super::{
    COMMAND_ICON_TINT, EDGE_GAP, HEALTH_STEPS, NEUTRAL_PLAYER, PANEL_SHADOW, PLACE_COUNTS,
    RESOURCE_STEPS, SandboxCommand, SandboxUi, SandboxView, SelectionView, SpawnRace, Tool, hint,
    roster, row, thousands,
};
use crate::colors::{BLUE60, BLUE80, BLUE99};
use crate::kit::text::{self, BodyWeight};
use crate::kit::{theme, widgets};
use crate::{tr, tr_plural};

/// How wide the inspector is.
pub(super) const WIDTH: f32 = 336.0;

/// How far down the screen the inspector starts on a 1080-point-tall screen, clear of the resource
/// readout.
const TOP: f32 = 64.0;

/// Where the command card's top is, as a share of the screen's height, which the inspector ends
/// above.
const COMMAND_CARD_TOP: f32 = 733.0 / 1080.0;

/// The inspector's padding.
const PAD: f32 = 12.0;

/// A tile of the unit palette, and the room between tiles.
const TILE: Vec2 = vec2(48.0, 40.0);
const TILE_GAP: f32 = 4.0;
const TILE_ICON: Vec2 = vec2(32.0, 30.0);
pub(super) const TILE_COLUMNS: usize = 6;

/// The height of a row of chips.
pub(super) const CHIP_ROW: f32 = 30.0;

/// Where the inspector stands on `screen`: its top left corner, and the most height it has.
pub(super) fn place(screen: Rect) -> (egui::Pos2, f32) {
    let top = screen.top() + TOP;
    let bottom = screen.top() + screen.height() * COMMAND_CARD_TOP - 9.0;
    (
        pos2(screen.right() - EDGE_GAP - WIDTH, top),
        (bottom - top).max(120.0),
    )
}

/// Draws the inspector, returning where it is.
pub(super) fn draw(
    ctx: &Context,
    sandbox: &mut SandboxUi,
    view: &SandboxView,
    preview: Option<&super::SessionView>,
    screen: Rect,
    asked: &mut Vec<SandboxCommand>,
) -> Rect {
    let (origin, max_height) = place(screen);
    Area::new(Id::new("sb_sandbox_inspector"))
        .order(Order::Middle)
        .constrain(false)
        .fixed_pos(origin)
        .show(ctx, |ui| {
            let corner_radius = theme::radius(theme::RADIUS_PANEL);
            let frame = Frame::NONE
                .fill(theme::TIER0_FILL)
                .corner_radius(corner_radius)
                .shadow(PANEL_SHADOW)
                .inner_margin(Margin::same(PAD as i8))
                .show(ui, |ui| {
                    let content = WIDTH - PAD * 2.0;
                    ui.set_width(content);
                    ui.spacing_mut().item_spacing = vec2(0.0, 6.0);
                    let header_height = header(ui, sandbox, view);
                    ui.add_space(2.0);
                    widgets::divider(ui);
                    ui.add_space(4.0);
                    let body_height = max_height - PAD * 2.0 - header_height - 16.0;
                    // Given its height outright: an area's own space is only as tall as it was
                    // the frame before, which would hold the inspector at its first height.
                    let body_height = body_height.max(40.0);
                    ui.allocate_ui(vec2(content, body_height), |ui| {
                        let scrolled = ScrollArea::vertical()
                            .id_salt("sb_sandbox_inspector_body")
                            .max_height(body_height)
                            .auto_shrink([false, true])
                            .show(ui, |ui| {
                                ui.set_width(content);
                                ui.spacing_mut().item_spacing = vec2(0.0, 6.0);
                                match (sandbox.tool(), &view.selection) {
                                    (Tool::Units, _) => units(ui, sandbox, view),
                                    (Tool::Erase, _) => erase(ui, view, asked),
                                    (Tool::Goals, _) => {
                                        super::authoring::goals(
                                            ui,
                                            &mut sandbox.authoring,
                                            view,
                                            asked,
                                        );
                                        if let Some(tool) = sandbox.authoring.open_tool.take() {
                                            sandbox.set_tool(tool, None);
                                        }
                                    }
                                    (Tool::Areas, _) => {
                                        super::areas::inspector(
                                            ui,
                                            &mut sandbox.areas,
                                            view,
                                            asked,
                                        );
                                    }
                                    (Tool::Reference, _) => {
                                        super::reference::inspector(
                                            ui,
                                            &mut sandbox.reference,
                                            view,
                                            preview,
                                            asked,
                                        );
                                    }
                                    (Tool::Select, _)
                                        if super::groups::open_group(view).is_some() =>
                                    {
                                        super::groups::detail(ui, &mut sandbox.groups, view, asked)
                                    }
                                    (Tool::Select, Some(selection)) => selected(
                                        ui,
                                        view,
                                        selection,
                                        sandbox.shows_authoring(),
                                        asked,
                                    ),
                                    (Tool::Select, None) => {
                                        let authoring = sandbox.shows_authoring();
                                        if let Some(tool) = scenario(ui, view, authoring, asked) {
                                            sandbox.set_tool(tool, None);
                                        }
                                    }
                                }
                            });
                        let below = scrolled.content_size.y
                            - scrolled.state.offset.y
                            - scrolled.inner_rect.height();
                        if below > 1.0 {
                            ui.painter()
                                .add(more_below_fade(scrolled.inner_rect, below.min(MORE_BELOW)));
                        }
                    });
                });
            ui.painter().add(Shape::rect_stroke(
                frame.response.rect,
                corner_radius,
                Stroke::new(theme::HAIRLINE, theme::TIER0_STROKE),
                StrokeKind::Inside,
            ));
            frame.response.rect
        })
        .inner
}

/// How tall the fade over the bottom of the inspector's body is while more of it lies below.
const MORE_BELOW: f32 = 32.0;

/// A fade into the inspector's fill along the bottom of `body`, `height` tall, saying more of the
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

/// The header: a glyph or the selected units' icon, what the inspector shows, and a line under it.
/// Returns how tall it is.
fn header(ui: &mut Ui, sandbox: &SandboxUi, view: &SandboxView) -> f32 {
    enum Lead {
        Glyph(Icon),
        Unit(Option<crate::observer::ProductionIcon>),
    }
    let picked = sandbox
        .palette
        .unit
        .and_then(|unit_id| view.unit(unit_id))
        .filter(|_| sandbox.tool() == Tool::Units);
    let group = super::groups::header_text(view).filter(|_| sandbox.tool() == Tool::Select);
    let (lead, title, subtitle) = match (sandbox.tool(), &view.selection) {
        (Tool::Select, _) if let Some((title, subtitle)) = &group => {
            (Lead::Glyph(Icon::Select), title.clone(), subtitle.clone())
        }
        (Tool::Units, _) if let Some(unit) = picked => (
            Lead::Unit(unit.icon),
            unit.name.clone(),
            tr!(
                "sandbox.unitsPickedSubtitle",
                "×{{count}} for {{owner}}",
                count = sandbox.palette.count(),
                owner = view.player_name(sandbox.palette.owner(view))
            ),
        ),
        (Tool::Units, _) => (
            Lead::Glyph(Icon::Units),
            tr!("sandbox.toolUnits", "Units"),
            tr!(
                "sandbox.unitsSubtitle",
                "Pick a unit, then click the map to place it"
            ),
        ),
        (Tool::Erase, _) => (
            Lead::Glyph(Icon::Erase),
            tr!("sandbox.toolErase", "Erase"),
            tr!("sandbox.eraseSubtitle", "Any player's units"),
        ),
        (Tool::Goals, _) => (
            Lead::Glyph(Icon::Goals),
            tr!("sandbox.toolGoals", "Goals"),
            view.scenario_name(),
        ),
        (Tool::Areas, _) => (
            Lead::Glyph(Icon::Areas),
            tr!("sandbox.toolAreas", "Areas"),
            view.scenario_name(),
        ),
        (Tool::Reference, _) => (
            Lead::Glyph(Icon::Reference),
            tr!("sandbox.toolReference", "Reference"),
            view.scenario_name(),
        ),
        (Tool::Select, Some(selection)) => {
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
                Lead::Unit(selection.icon),
                selection_title(selection),
                subtitle,
            )
        }
        (Tool::Select, None) => (
            Lead::Glyph(Icon::Scenario),
            view.scenario_name(),
            view.map_name.clone(),
        ),
    };
    let lead_size = 34.0;
    let height = 40.0;
    let place = Rect::from_min_size(ui.cursor().min, vec2(ui.available_width(), height));
    let cut = row(ui, height, |ui| {
        ui.spacing_mut().item_spacing.x = 10.0;
        let (rect, _) = ui.allocate_exact_size(Vec2::splat(lead_size), Sense::hover());
        match lead {
            Lead::Glyph(icon) => {
                ui.painter().rect_filled(
                    rect,
                    theme::radius(theme::RADIUS_CHIP),
                    theme::alpha(BLUE60, 0.22),
                );
                paint_icon(ui.painter(), rect.center(), 22.0, icon, BLUE99);
            }
            Lead::Unit(icon) => {
                ui.painter().rect_filled(
                    rect,
                    theme::radius(theme::RADIUS_CHIP),
                    theme::alpha(BLUE60, 0.18),
                );
                if let Some(icon) = icon
                    && let Some(texture) = icon.texture
                {
                    icon.paint(
                        ui.painter(),
                        texture,
                        Rect::from_center_size(rect.center(), vec2(30.0, 28.0)),
                        COMMAND_ICON_TINT,
                    );
                }
            }
        }
        ui.vertical(|ui| {
            ui.spacing_mut().item_spacing.y = 0.0;
            let width = ui.available_width();
            let title_spec = text::player_name(20.0);
            let title_galley = title_spec.layout(ui.ctx(), title_spec.job_truncated(&title, width));
            let subtitle_spec = text::body(12.5, BodyWeight::Regular).with_color(theme::TEXT_DIM);
            let subtitle_galley =
                subtitle_spec.layout(ui.ctx(), subtitle_spec.job_truncated(&subtitle, width));
            let cut = title_galley.elided || subtitle_galley.elided;
            ui.label(title_galley);
            ui.label(subtitle_galley);
            cut
        })
        .inner
    });
    // Cut short, the header's whole title and subtitle show on hover.
    if cut {
        let response = ui.interact(
            place,
            Id::new("sb_sandbox_inspector_header"),
            Sense::hover(),
        );
        hint(ui, &response, &title, Some(&subtitle), &[]);
    }
    height
}

/// The inspector's title for `selection`: the kind and how many, or how many of mixed kinds.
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

/// The heading over one of the inspector's sections.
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

/// A line of quiet text, wrapped to the inspector.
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
    color: Option<egui::Color32>,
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
    ui.painter().galley(
        pos2(x, rect.center().y - galley.size().y * 0.5),
        galley,
        spec.color,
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

/// Who the person's selection and orders act for: one chip per player, the one acted as lit.
fn acting_as(ui: &mut Ui, view: &SandboxView, asked: &mut Vec<SandboxCommand>) {
    section(ui, &tr!("sandbox.actingAs", "Commanding as"));
    let players = &view.players;
    chip_rows(
        ui,
        players.len(),
        players.len().clamp(1, 3),
        |ui, index, width| {
            let player = &players[index];
            let taken = view.acting_as == Some(player.id);
            let response = choice_chip(
                ui,
                Id::new(("sb_sandbox_act_as", player.id)),
                &player.name,
                Some(player.color),
                taken,
                width,
            );
            if response.clicked() && !taken {
                asked.push(SandboxCommand::ActAs(player.id));
            }
        },
    );
}

/// The scenario, with nothing selected: who the person commands as, its goals and settings once
/// the builder shows them (`authoring`), its players and their starting resources, and the cheats.
/// Returns the tool a row of the goals asks for.
fn scenario(
    ui: &mut Ui,
    view: &SandboxView,
    authoring: bool,
    asked: &mut Vec<SandboxCommand>,
) -> Option<Tool> {
    acting_as(ui, view, asked);
    let tool = match authoring {
        true => super::authoring::summary(ui, view, asked),
        false => None,
    };
    // The players' heading names the two columns of steppers under each player as well.
    let half = (ui.available_width() - 6.0) / 2.0;
    row(ui, 18.0, |ui| {
        ui.spacing_mut().item_spacing.x = 0.0;
        let (rect, _) = ui.allocate_exact_size(vec2(ui.available_width(), 18.0), Sense::hover());
        let spec = text::column_label();
        for (x, label) in [
            (rect.left(), tr!("sandbox.startingConditions", "Players")),
            (
                rect.left() + half - 4.0,
                tr!("sandbox.mineralsColumn", "Minerals"),
            ),
            (rect.right() - 4.0, tr!("sandbox.gasColumn", "Gas")),
        ] {
            let galley = spec.galley(ui, &label);
            let left = match x == rect.left() {
                true => x,
                false => x - galley.size().x,
            };
            ui.painter().galley(
                pos2(left, rect.center().y - galley.size().y * 0.5),
                galley,
                spec.color,
            );
        }
    });
    for player in &view.players {
        row(ui, 20.0, |ui| {
            ui.spacing_mut().item_spacing.x = 8.0;
            let (bar, _) = ui.allocate_exact_size(vec2(3.0, 14.0), Sense::hover());
            ui.painter().rect_filled(bar, 0.0, player.color);
            ui.label(text::body(14.0, BodyWeight::Semibold).job(&player.name));
            if let Some(race) = player.race {
                ui.label(
                    text::body(12.5, BodyWeight::Regular)
                        .with_color(theme::TEXT_DIM)
                        .job(&race.label()),
                );
            }
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                if player.ai_off {
                    widgets::tag(
                        ui,
                        &tr!("sandbox.aiOff", "AI off"),
                        widgets::TagStyle::Neutral,
                    );
                } else if player.you {
                    widgets::tag(ui, &tr!("sandbox.you", "You"), widgets::TagStyle::Muted);
                }
            });
        });
        row(ui, CHIP_ROW, |ui| {
            ui.spacing_mut().item_spacing.x = 6.0;
            let minerals = resource_stepper(ui, &thousands(player.minerals), half);
            let gas = resource_stepper(ui, &thousands(player.gas), half);
            if minerals != 0 || gas != 0 {
                asked.push(SandboxCommand::SetResources {
                    player: player.id,
                    minerals: step_resource(player.minerals, minerals),
                    gas: step_resource(player.gas, gas),
                });
            }
        });
    }
    section(ui, &tr!("sandbox.cheats", "Cheats"));
    let cheats = &view.cheats;
    chip_rows(ui, cheats.len(), 2, |ui, index, width| {
        let (cheat, on) = cheats[index];
        let response = choice_chip(
            ui,
            Id::new(("sb_sandbox_cheat", cheat as u8)),
            &cheat.label(),
            None,
            on,
            width,
        );
        if let Some(description) = cheat.description() {
            hint(ui, &response, &cheat.label(), Some(&description), &[]);
        }
        if response.clicked() {
            asked.push(SandboxCommand::SetCheat { cheat, on: !on });
        }
    });
    tool
}

/// A stepper over a player's minerals or gas, `label` naming the amount. Returns the step taken.
fn resource_stepper(ui: &mut Ui, label: &str, width: f32) -> i32 {
    widgets::stepper(ui, label, vec2(width, CHIP_ROW))
}

/// The amount a step of `delta` from `amount` reaches on [`RESOURCE_STEPS`].
pub(super) fn step_resource(amount: u32, delta: i32) -> u32 {
    match delta.signum() {
        1 => RESOURCE_STEPS
            .iter()
            .copied()
            .find(|&x| x > amount)
            .unwrap_or(amount),
        -1 => RESOURCE_STEPS
            .iter()
            .rev()
            .copied()
            .find(|&x| x < amount)
            .unwrap_or(0),
        _ => amount,
    }
}

/// The units selected: whose they are, their health and what they are doing.
fn selected(
    ui: &mut Ui,
    view: &SandboxView,
    selection: &SelectionView,
    authoring: bool,
    asked: &mut Vec<SandboxCommand>,
) {
    acting_as(ui, view, asked);
    section(ui, &tr!("sandbox.health", "Health"));
    let fraction = match selection.max_hit_points {
        0 => 1.0,
        most => selection.hit_points as f32 / most as f32,
    };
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
    if let Some(order) = selection.order {
        section(ui, &tr!("sandbox.order", "Order"));
        ui.label(text::body(14.0, BodyWeight::Medium).job(&order.text()));
    }
    if authoring {
        super::groups::selection_section(ui, view, selection, asked);
    }
    ui.add_space(2.0);
    erase_selected(ui, view, selection, asked);
}

/// The Erase tool's inspector: the way to erase the units selected, while some are.
fn erase(ui: &mut Ui, view: &SandboxView, asked: &mut Vec<SandboxCommand>) {
    if let Some(selection) = &view.selection {
        erase_selected(ui, view, selection, asked);
    }
}

/// The button erasing the units selected, which Delete does too.
fn erase_selected(
    ui: &mut Ui,
    view: &SandboxView,
    selection: &SelectionView,
    asked: &mut Vec<SandboxCommand>,
) {
    let label = tr_plural!(
        "sandbox.eraseSelected",
        selection.count as u64,
        one = "Erase the unit selected",
        other = "Erase the {{count}} selected"
    );
    let spec = text::body(13.0, BodyWeight::Medium).with_color(theme::TEXT_SECONDARY);
    let response = ui
        .add_enabled_ui(view.can_remove, |ui| {
            widgets::chip_button(ui, &spec, &label, vec2(ui.available_width(), CHIP_ROW))
        })
        .inner;
    hint(ui, &response, &label, None, &["Delete"]);
    if response.clicked() {
        asked.push(SandboxCommand::RemoveSelection);
    }
}

/// The unit palette: whose units it places, the race listed, the units placed last, every unit of
/// that race, and how many one click places.
fn units(ui: &mut Ui, sandbox: &mut SandboxUi, view: &SandboxView) {
    let palette = &mut sandbox.palette;
    section(ui, &tr!("sandbox.owner", "Owner"));
    let mut owners: Vec<(u8, String, Option<egui::Color32>)> = view
        .players
        .iter()
        .map(|player| (player.id, player.name.clone(), Some(player.color)))
        .collect();
    owners.push((
        NEUTRAL_PLAYER,
        tr!("sandbox.ownerNeutral", "Neutral"),
        Some(super::GREY_BLUE80),
    ));
    let owner = palette.owner(view);
    let mut picked_owner = None;
    chip_rows(
        ui,
        owners.len(),
        owners.len().clamp(1, 3),
        |ui, index, width| {
            let (id, name, color) = &owners[index];
            let response = choice_chip(
                ui,
                Id::new(("sb_sandbox_owner", *id)),
                name,
                *color,
                owner == *id,
                width,
            );
            if response.clicked() {
                picked_owner = Some(*id);
            }
        },
    );
    if let Some(id) = picked_owner {
        palette.pick_owner(id, view);
    }
    let race = palette.race(view);
    let mut race_index = SpawnRace::ALL.iter().position(|&x| x == race).unwrap_or(0);
    let labels = SpawnRace::ALL.map(SpawnRace::label);
    let size = vec2(ui.available_width(), CHIP_ROW);
    if widgets::segmented_even(
        ui,
        &mut race_index,
        &labels.each_ref().map(String::as_str),
        size,
    )
    .changed()
    {
        palette.race = Some(SpawnRace::ALL[race_index]);
        palette.unit = None;
    }
    let race = palette.race(view);
    let recent: Vec<u16> = palette
        .recent
        .iter()
        .copied()
        .filter(|&unit| view.unit(unit).is_some())
        .collect();
    if !recent.is_empty() {
        section(ui, &tr!("sandbox.recent", "Recently used"));
        if let Some(unit) = unit_grid(ui, view, &recent, palette.unit, "recent") {
            palette.unit = Some(unit);
        }
    }
    section(ui, &tr!("sandbox.kindUnits", "Units"));
    if let Some(unit) = unit_grid(ui, view, roster(race, false), palette.unit, "units") {
        palette.unit = Some(unit);
    }
    section(ui, &tr!("sandbox.kindBuildings", "Buildings"));
    if let Some(unit) = unit_grid(ui, view, roster(race, true), palette.unit, "buildings") {
        palette.unit = Some(unit);
    }
    section(ui, &tr!("sandbox.count", "Count"));
    let label = format!("×{}", palette.count());
    let delta = widgets::stepper(ui, &label, vec2(ui.available_width(), CHIP_ROW));
    palette.count = match delta.signum() {
        1 => (palette.count + 1).min(PLACE_COUNTS.len() - 1),
        -1 => palette.count.saturating_sub(1),
        _ => palette.count,
    };
}

/// A grid of command icons, returning the unit picked from it this frame.
pub(super) fn unit_grid(
    ui: &mut Ui,
    view: &SandboxView,
    units: &[u16],
    selected: Option<u16>,
    salt: &str,
) -> Option<u16> {
    let rows = units.len().div_ceil(TILE_COLUMNS);
    let height = rows as f32 * TILE.y + rows.saturating_sub(1) as f32 * TILE_GAP;
    let (rect, _) = ui.allocate_exact_size(vec2(ui.available_width(), height), Sense::hover());
    let mut picked = None;
    for (index, &unit_id) in units.iter().enumerate() {
        let column = (index % TILE_COLUMNS) as f32;
        let row = (index / TILE_COLUMNS) as f32;
        let tile = Rect::from_min_size(
            rect.min + vec2(column * (TILE.x + TILE_GAP), row * (TILE.y + TILE_GAP)),
            TILE,
        );
        let response = ui.interact(
            tile,
            Id::new(("sb_sandbox_tile", salt, unit_id)),
            Sense::click(),
        );
        let unit = view.unit(unit_id);
        let corner_radius = theme::radius(theme::RADIUS_CHIP);
        let painter = ui.painter();
        let is_selected = selected == Some(unit_id);
        painter.rect_filled(
            tile,
            corner_radius,
            match is_selected {
                true => theme::alpha(BLUE60, 0.4),
                false => egui::Color32::from_rgba_unmultiplied(24, 32, 49, 178),
            },
        );
        let edge = if is_selected {
            BLUE80
        } else if response.hovered() {
            theme::alpha(BLUE80, 0.45)
        } else {
            theme::alpha(BLUE80, 0.1)
        };
        painter.add(Shape::rect_stroke(
            tile,
            corner_radius,
            Stroke::new(theme::HAIRLINE, edge),
            StrokeKind::Inside,
        ));
        widgets::state_overlay(ui, &response, tile, corner_radius);
        match unit.and_then(|unit| unit.icon.map(|icon| (icon, icon.texture))) {
            Some((icon, Some(texture))) => icon.paint(
                ui.painter(),
                texture,
                Rect::from_center_size(tile.center(), TILE_ICON),
                COMMAND_ICON_TINT,
            ),
            _ => {
                // A host that can't draw the game's icons names the unit by its first letters.
                let short: String = match unit {
                    Some(unit) => unit.name.chars().take(3).collect(),
                    None => unit_id.to_string(),
                };
                let spec = text::body(12.0, BodyWeight::Medium).with_color(theme::TEXT_SECONDARY);
                let galley = spec.galley(ui, &short);
                ui.painter()
                    .galley(tile.center() - galley.size() * 0.5, galley, spec.color);
            }
        }
        if let Some(unit) = unit {
            hint(ui, &response, &unit.name, None, &[]);
        }
        if response.clicked() {
            picked = Some(unit_id);
        }
    }
    picked
}

#[cfg(test)]
mod test {
    use super::step_resource;

    #[test]
    fn resources_step_along_the_ladder_from_any_amount() {
        assert_eq!(step_resource(50, 1), 100);
        assert_eq!(step_resource(50, -1), 0);
        assert_eq!(step_resource(0, -1), 0);
        assert_eq!(step_resource(737, 1), 1_000);
        assert_eq!(step_resource(737, -1), 500);
        assert_eq!(step_resource(50_000, 1), 50_000);
        assert_eq!(step_resource(80_000, -1), 50_000);
    }
}
