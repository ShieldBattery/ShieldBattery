//! What the sandbox draws over the map: where a press will put the unit in hand.

use egui::{
    Area, Context, Event, Id, LayerId, Order, Painter, PointerButton, Pos2, Rect, Sense, Shape,
    Stroke, StrokeKind, Ui, Vec2, pos2, vec2,
};

use super::icons::{Icon, paint_icon};
use super::palette::Palette;
use super::placement::TILE;
use super::{
    BlockedTiles, BuildingRules, SandboxCommand, SandboxView, SpawnUnitView, spawn_positions,
};
use crate::colors::BLUE80;
use crate::kit::text::{self, BodyWeight};
use crate::kit::{theme, tiers};
use crate::observer::{owner_tint, paint_icon_glow};
use crate::tr;

/// What the layer over the map did this frame.
pub(super) struct ArmedOutcome {
    pub(super) commands: Vec<SandboxCommand>,
    /// The part of the screen the layer takes presses on.
    pub(super) hit_rect: Rect,
    /// Whether the player let go of the unit in hand.
    pub(super) disarm: bool,
}

/// The size a placement's unit icon is drawn at over the map.
const GHOST_ICON: Vec2 = vec2(30.0, 28.0);

/// Where the console's top is, as the host has said or as it usually is.
fn console_top(ctx: &Context, screen: Rect) -> f32 {
    tiers::console_top(ctx).unwrap_or(screen.bottom() - screen.height() * 0.26)
}

/// Takes presses on the map above the console while a unit is in hand, and draws what a press will
/// do. The unit stays in hand after a press, so it can be placed again and again; a right press or
/// `Esc` lets go of it, and the wheel steps how many a press places.
pub(super) fn armed_layer(
    ctx: &Context,
    view: &SandboxView,
    palette: &mut Palette,
    unit_id: u16,
) -> ArmedOutcome {
    let screen = ctx.viewport_rect();
    let field = Rect::from_min_max(screen.min, pos2(screen.right(), console_top(ctx, screen)));
    let mut outcome = ArmedOutcome {
        commands: Vec::new(),
        hit_rect: field,
        disarm: false,
    };
    Area::new(Id::new("sb_sandbox_field"))
        .order(Order::Background)
        .constrain(false)
        .fixed_pos(field.min)
        .show(ctx, |ui| {
            let response = ui.allocate_rect(field, Sense::click_and_drag());
            if response.hovered() {
                palette.step_count_with_wheel(ctx);
            }
            for (button, at) in presses_on(ctx, response.layer_id) {
                match button {
                    PointerButton::Primary => {
                        let fits = view.unit(unit_id).is_none_or(|unit| {
                            let spots = spots(view, palette, unit, screen, at);
                            spots.iter().any(|spot| !spot.blocked.any())
                        });
                        if fits {
                            outcome.commands.push(SandboxCommand::Spawn {
                                unit_id,
                                owner: palette.owner(view),
                                count: palette.count(),
                                at: view.map_window.to_map(screen, at),
                                anywhere: palette.anywhere,
                            });
                        }
                    }
                    PointerButton::Secondary => {
                        outcome.disarm = true;
                        return;
                    }
                    _ => (),
                }
            }
            // Not drawn while the pointer is over a panel standing on the map.
            if response.hovered()
                && let Some(pointer) = ctx.pointer_hover_pos()
            {
                paint_ghost(ui, view, palette, unit_id, screen, pointer);
            }
        });
    outcome
}

/// The buttons pressed over `layer` this frame, and where, in the order they were.
///
/// A placement acts on the press rather than on a click, which is a press and a release close
/// together: placing one unit after another quickly, the pointer is on its way to the next spot
/// before the button is up.
fn presses_on(ctx: &Context, layer: LayerId) -> Vec<(PointerButton, Pos2)> {
    let pressed: Vec<(PointerButton, Pos2)> = ctx.input(|input| {
        input
            .events
            .iter()
            .filter_map(|event| match event {
                Event::PointerButton {
                    pos,
                    button,
                    pressed: true,
                    ..
                } => Some((*button, *pos)),
                _ => None,
            })
            .collect()
    });
    pressed
        .into_iter()
        .filter(|&(_, at)| ctx.layer_id_at(at) == Some(layer))
        .collect()
}

/// One of the places a press puts a unit.
struct Spot {
    /// The unit's box on the screen.
    rect: Rect,
    /// The tiles that keep a building from going there: none for a unit, or for a building placed
    /// anywhere.
    blocked: BlockedTiles,
}

/// Where a press at the point `at` of `screen` puts the units of `unit` in hand: exactly where the
/// game will make them, which for a building is on the map's tiles.
fn spots(
    view: &SandboxView,
    palette: &Palette,
    unit: &SpawnUnitView,
    screen: Rect,
    at: Pos2,
) -> Vec<Spot> {
    let window = view.map_window;
    let owner = palette.owner(view);
    let size = vec2(
        f32::from(unit.footprint.0.max(8)),
        f32::from(unit.footprint.1.max(8)),
    ) * window.points_per_pixel;
    let rules = building_rules(view, palette, unit);
    spawn_positions(
        window.to_map(screen, at),
        u32::from(palette.count()),
        unit.footprint,
        unit.is_building,
        view.map_size,
    )
    .into_iter()
    .map(|position| Spot {
        rect: Rect::from_center_size(window.to_screen(screen, position), size),
        blocked: rules.map_or_else(BlockedTiles::default, |blocked_tiles| {
            blocked_tiles(unit.unit_id, owner, position)
        }),
    })
    .collect()
}

/// The rules the unit in hand is placed by, if any.
fn building_rules(
    view: &SandboxView,
    palette: &Palette,
    unit: &SpawnUnitView,
) -> Option<BuildingRules> {
    view.building_rules
        .filter(|_| unit.is_building && !palette.anywhere)
}

/// Draws the tiles of a building placed by the game's rules the way the game draws them for a
/// worker's: green where it can go and red where something keeps it off.
fn paint_tiles(painter: &Painter, spot: &Spot, tile: f32) {
    let columns = (spot.rect.width() / tile).round() as usize;
    let rows = (spot.rect.height() / tile).round() as usize;
    for row in 0..rows {
        for column in 0..columns {
            let corner = spot.rect.min + vec2(column as f32, row as f32) * tile;
            let fill = match spot.blocked.is_blocked(column, row) {
                true => theme::alpha(theme::TEXT_NEGATIVE, 0.5),
                false => theme::alpha(theme::TEXT_POSITIVE, 0.24),
            };
            let rect = Rect::from_min_size(corner, Vec2::splat(tile)).shrink(0.5);
            painter.rect_filled(rect, 0.0, fill);
        }
    }
}

/// Draws where a placement at `at` puts its units: each one's box where the game will make it,
/// and a label naming what is placed and what steps how many. A building placed by the game's
/// rules shows which of its tiles they allow, and a unit is filled in the owner's color.
fn paint_ghost(
    ui: &Ui,
    view: &SandboxView,
    palette: &Palette,
    unit_id: u16,
    screen: Rect,
    at: Pos2,
) {
    let Some(unit) = view.unit(unit_id) else {
        return;
    };
    let owner = palette.owner(view);
    let color = view.player_color(owner);
    let count = palette.count();
    let tile = TILE as f32 * view.map_window.points_per_pixel;
    let by_rules = building_rules(view, palette, unit).is_some();
    // A building's red is what the rules mark a tile it can't go on with, which a red owner's color
    // would be taken for.
    let fill = match unit.is_building {
        true => BLUE80,
        false => color,
    };
    let painter = ui.painter();
    let mut bounds = Rect::NOTHING;
    for spot in spots(view, palette, unit, screen, at) {
        bounds = bounds.union(spot.rect);
        let outline = match (by_rules, spot.blocked.any()) {
            (false, _) => BLUE80,
            (true, false) => theme::TEXT_POSITIVE,
            (true, true) => theme::TEXT_NEGATIVE,
        };
        match by_rules {
            true => paint_tiles(painter, &spot, tile),
            false => {
                painter.rect_filled(spot.rect, theme::radius(2), theme::alpha(fill, 0.28));
            }
        }
        painter.add(Shape::rect_stroke(
            spot.rect,
            theme::radius(2),
            Stroke::new(1.5, outline),
            StrokeKind::Outside,
        ));
    }
    if let Some(icon) = unit.icon
        && let Some(texture) = icon.texture
        && count == 1
    {
        let rect = Rect::from_center_size(bounds.center(), GHOST_ICON);
        paint_icon_glow(painter, rect, 1.0);
        icon.paint(painter, texture, rect, owner_tint(color));
    }
    let label = tr!(
        "sandbox.ghostLabel",
        "×{{count}} {{name}} · {{owner}}",
        count = count,
        name = unit.name,
        owner = view.player_name(owner)
    );
    let spec = text::body(13.0, BodyWeight::Semibold);
    let galley = spec.galley(ui, &label);
    let wheel_spec = text::body(12.0, BodyWeight::Medium).with_color(theme::TEXT_SECONDARY);
    let wheel = wheel_spec.galley(ui, &tr!("sandbox.ghostWheel", "Scroll"));
    const GAP: f32 = 12.0;
    const GLYPH: f32 = 15.0;
    let content = galley.size().x + GAP + GLYPH + 3.0 + wheel.size().x;
    let pill = Rect::from_min_size(
        pos2(
            bounds.center().x - content * 0.5 - 8.0,
            bounds.bottom() + 8.0,
        ),
        vec2(content + 16.0, galley.size().y + 6.0),
    );
    let corner_radius = theme::radius(theme::RADIUS_CHIP);
    painter.rect_filled(pill, corner_radius, theme::alpha(theme::TIER0_FILL, 0.92));
    painter.add(Shape::rect_stroke(
        pill,
        corner_radius,
        Stroke::new(theme::HAIRLINE, theme::alpha(BLUE80, 0.6)),
        StrokeKind::Inside,
    ));
    let glyph_left = pill.left() + 8.0 + galley.size().x + GAP;
    text::paint(painter, pill.min + vec2(8.0, 3.0), galley);
    let y = pill.center().y;
    let center = pos2(glyph_left + GLYPH * 0.5, y);
    paint_icon(painter, center, GLYPH, Icon::Mouse, theme::TEXT_SECONDARY);
    text::paint(
        painter,
        pos2(glyph_left + GLYPH + 3.0, y - wheel.size().y * 0.5),
        wheel,
    );
}
