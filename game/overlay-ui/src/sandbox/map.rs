//! What the sandbox draws over the map while something is in hand: where a press will put what is
//! being placed, and what the remover will take off (see [`super::removal`]).

use egui::{
    Area, Color32, Context, Event, Id, LayerId, Order, Painter, PointerButton, Pos2, Rect,
    Response, Sense, Shape, Stroke, StrokeKind, Ui, Vec2, pos2, vec2,
};

use super::controls::map_label;
use super::palette::{Palette, resources_when_new};
use super::placement::{Footprint, TILE, group_positions};
use super::{
    BlockedTiles, BuildingRules, Hand, NEUTRAL_PLAYER, SandboxCommand, SandboxView, SpawnUnitView,
};
use crate::colors::BLUE80;
use crate::kit::{theme, tiers};
use crate::observer::{owner_tint, paint_icon_glow};
use crate::{tr, tr_plural};

/// What the layer over the map did this frame.
pub(super) struct ArmedOutcome {
    pub(super) commands: Vec<SandboxCommand>,
    /// The part of the screen the layer takes presses on.
    pub(super) hit_rect: Rect,
    /// Whether the player let go of what is in hand.
    pub(super) disarm: bool,
}

/// The size a placement's unit icon is drawn at over the map.
const GHOST_ICON: Vec2 = vec2(30.0, 28.0);

/// The room between what a press changes and the label naming it.
const LABEL_GAP: f32 = 8.0;

/// Where the console's top is, as the host has said or as it usually is.
fn console_top(ctx: &Context, screen: Rect) -> f32 {
    tiers::console_top(ctx).unwrap_or(screen.bottom() - screen.height() * 0.26)
}

/// The part of the screen that shows the map above the console.
pub(super) fn map_field(ctx: &Context) -> Rect {
    let screen = ctx.viewport_rect();
    Rect::from_min_max(screen.min, pos2(screen.right(), console_top(ctx, screen)))
}

/// Lays a layer that takes the pointer over the map above the console, `add` drawing in it.
/// Returns the part of the screen it covers.
pub(super) fn map_layer(ctx: &Context, add: impl FnOnce(&mut Ui, &Response)) -> Rect {
    let field = map_field(ctx);
    Area::new(Id::new("sb_sandbox_field"))
        .order(Order::Background)
        .constrain(false)
        .fixed_pos(field.min)
        .show(ctx, |ui| {
            let response = ui.allocate_rect(field, Sense::click_and_drag());
            add(ui, &response);
        });
    field
}

/// Takes presses on the map while units are in hand, and draws what a press will do. They stay in
/// hand after a press, so they can be placed again and again; a right press or `Esc` lets go of
/// them. The wheel steps how many of a unit the next press places, and the one after it places one
/// again.
pub(super) fn placing_layer(
    ctx: &Context,
    view: &SandboxView,
    palette: &mut Palette,
    hand: &Hand,
) -> ArmedOutcome {
    let screen = ctx.viewport_rect();
    let mut commands = Vec::new();
    let mut disarm = false;
    let hit_rect = map_layer(ctx, |ui, response| {
        if response.hovered() && matches!(hand, Hand::Unit(_)) {
            palette.step_count_with_wheel(ctx);
        }
        for (button, at) in presses_on(ctx, response.layer_id) {
            match button {
                PointerButton::Primary => {
                    let placed = place(view, palette, hand, screen, at);
                    // A press where nothing can go is one to make again somewhere else, with as
                    // many.
                    if !placed.is_empty() {
                        palette.set_count(1);
                    }
                    commands.extend(placed);
                }
                PointerButton::Secondary => {
                    disarm = true;
                    return;
                }
                _ => (),
            }
        }
        // Not drawn while the pointer is over a panel standing on the map.
        if response.hovered()
            && let Some(pointer) = ctx.pointer_hover_pos()
        {
            paint_ghost(ui, view, palette, hand, screen, pointer);
        }
    });
    ArmedOutcome {
        commands,
        hit_rect,
        disarm,
    }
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

/// What a press at the point `at` of `screen` asks for: the units in hand, or nothing where none
/// of them can go.
fn place(
    view: &SandboxView,
    palette: &Palette,
    hand: &Hand,
    screen: Rect,
    at: Pos2,
) -> Vec<SandboxCommand> {
    let owner = palette.owner(view);
    let anywhere = palette.goes_anywhere();
    let spots = spots(view, palette, hand, screen, at);
    if let Hand::Unit(unit_id) = *hand {
        // One the host couldn't read has no spots to check, and is the game's to place.
        let fits = spots.is_empty() || spots.iter().any(|spot| !spot.blocked.any());
        return fits
            .then(|| SandboxCommand::Spawn {
                unit_id,
                owner,
                count: palette.count(),
                at: view.map_window.to_map(screen, at),
                anywhere,
            })
            .into_iter()
            .collect();
    }
    let open = spots.iter().filter(|spot| !spot.blocked.any());
    open.map(|spot| SandboxCommand::Spawn {
        unit_id: spot.unit.unit_id,
        owner,
        count: 1,
        at: spot.at,
        anywhere,
    })
    .collect()
}

/// One of the places a press puts a unit.
struct Spot<'a> {
    unit: &'a SpawnUnitView,
    /// The map pixel its middle goes on.
    at: (i32, i32),
    /// The unit's box on the screen.
    rect: Rect,
    /// The tiles that keep a building from going there: none for a unit, or for a building placed
    /// anywhere.
    blocked: BlockedTiles,
}

/// Where a press at the point `at` of `screen` puts the units in hand: exactly where the game will
/// make them, which for a building is on the map's tiles.
fn spots<'a>(
    view: &'a SandboxView,
    palette: &Palette,
    hand: &Hand,
    screen: Rect,
    at: Pos2,
) -> Vec<Spot<'a>> {
    let kinds = match hand {
        Hand::Unit(unit_id) => vec![(*unit_id, palette.count())],
        Hand::Copies(kinds) => kinds.clone(),
        Hand::Remover => Vec::new(),
    };
    let units: Vec<&SpawnUnitView> = kinds
        .into_iter()
        .filter_map(|(unit_id, count)| Some((view.unit(unit_id)?, count)))
        .flat_map(|(unit, count)| (0..count).map(move |_| unit))
        .collect();
    let footprints: Vec<Footprint> = units
        .iter()
        .map(|unit| Footprint {
            size: unit.footprint,
            is_building: unit.is_building,
        })
        .collect();
    let window = view.map_window;
    let owner = palette.owner(view);
    let positions = group_positions(window.to_map(screen, at), &footprints, view.map_size);
    units
        .into_iter()
        .zip(positions)
        .map(|(unit, position)| {
            let size = vec2(
                f32::from(unit.footprint.0.max(8)),
                f32::from(unit.footprint.1.max(8)),
            ) * window.points_per_pixel;
            let rules = building_rules(view, palette, unit);
            Spot {
                unit,
                at: position,
                rect: Rect::from_center_size(window.to_screen(screen, position), size),
                blocked: rules.map_or_else(BlockedTiles::default, |blocked_tiles| {
                    blocked_tiles(unit.unit_id, owner, position)
                }),
            }
        })
        .collect()
}

/// The rules `unit` is placed by, if any.
fn building_rules(
    view: &SandboxView,
    palette: &Palette,
    unit: &SpawnUnitView,
) -> Option<BuildingRules> {
    view.building_rules
        .filter(|_| unit.is_building && !palette.goes_anywhere())
}

/// Draws the tiles of a building placed by the game's rules the way the game draws them for a
/// worker's: green where it can go and red where something keeps it off.
fn paint_tiles(painter: &Painter, spot: &Spot<'_>, tile: f32) {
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
/// and a label naming what is placed and whose it is. A building placed by the game's rules shows
/// which of its tiles they allow, and a unit is filled in the owner's color.
fn paint_ghost(
    ui: &Ui,
    view: &SandboxView,
    palette: &Palette,
    hand: &Hand,
    screen: Rect,
    at: Pos2,
) {
    let spots = spots(view, palette, hand, screen, at);
    let Some(first) = spots.first() else {
        return;
    };
    let owner = palette.owner(view);
    let color = view.player_color(owner);
    let tile = TILE as f32 * view.map_window.points_per_pixel;
    let painter = ui.painter();
    let bounds = spots
        .iter()
        .fold(Rect::NOTHING, |bounds, spot| bounds.union(spot.rect));
    for spot in &spots {
        paint_spot(painter, view, palette, spot, color, tile);
    }
    if let [spot] = &spots[..]
        && let Some(icon) = spot.unit.icon
        && let Some(texture) = icon.texture
    {
        let rect = Rect::from_center_size(bounds.center(), GHOST_ICON);
        paint_icon_glow(painter, rect, 1.0);
        icon.paint(painter, texture, rect, owner_tint(color));
    }
    let title = match (hand, spots.len()) {
        (Hand::Unit(_), 1) => first.unit.name.clone(),
        (Hand::Unit(_), count) => tr!(
            "sandbox.placingLabel",
            "×{{count}} {{name}}",
            count = count,
            name = first.unit.name
        ),
        (_, count) => tr_plural!(
            "sandbox.placingUnits",
            count as u64,
            one = "{{count}} unit",
            other = "{{count}} units"
        ),
    };
    let held = match hand {
        Hand::Unit(unit_id) => resources_when_new(*unit_id),
        _ => None,
    };
    let held = held.map(|amount| super::thousands(u32::from(amount)));
    let name = view.owner_label(owner);
    // What holds resources is the map's in name only.
    let swatch = (held.is_none() || owner != NEUTRAL_PLAYER).then_some((color, name.as_str()));
    let at = pos2(bounds.center().x, bounds.bottom() + LABEL_GAP);
    map_label(ui, at, swatch, &title, held.as_deref());
}

fn paint_spot(
    painter: &Painter,
    view: &SandboxView,
    palette: &Palette,
    spot: &Spot<'_>,
    color: Color32,
    tile: f32,
) {
    let by_rules = building_rules(view, palette, spot.unit).is_some();
    // A building's red is what the rules mark a tile it can't go on with, which a red owner's color
    // would be taken for.
    let fill = match spot.unit.is_building {
        true => BLUE80,
        false => color,
    };
    let outline = match (by_rules, spot.blocked.any()) {
        (false, _) => BLUE80,
        (true, false) => theme::TEXT_POSITIVE,
        (true, true) => theme::TEXT_NEGATIVE,
    };
    match by_rules {
        true => paint_tiles(painter, spot, tile),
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
