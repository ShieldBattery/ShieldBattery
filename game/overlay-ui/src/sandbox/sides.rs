//! Whose things a panel is about: the person's, an enemy's or the map's own. A switch as wide as
//! the panel says which, colored the same way everywhere, and with several enemies a row of squares
//! in their colors picks one of them.

use egui::{Color32, Id, Rect, Response, Sense, Shape, Stroke, StrokeKind, Ui, Vec2, pos2, vec2};

use super::palette::SpawnRace;
use super::{PlayerView, SandboxView, hint, row};
use crate::colors::{BLUE10, BLUE50, BLUE80, GREY_BLUE40, GREY_BLUE50, GREY_BLUE90};
use crate::kit::text::{self, BodyWeight};
use crate::kit::widgets::ResourceGlyph;
use crate::kit::{theme, widgets};
use crate::observer::RaceView;
use crate::observer::race_icon::{icon_rect, paint_race_icon};
use crate::tr;

#[derive(Copy, Clone, PartialEq, Eq, Hash, Debug)]
pub(super) enum Side {
    You,
    Enemies,
    /// The map's own: its minerals and gas, critters and buildings nobody plays.
    Neutral,
}

/// The red of the enemies' side.
const ENEMY_FILL: Color32 = Color32::from_rgb(143, 43, 43);

impl Side {
    fn label(self, enemies: usize) -> String {
        match self {
            Side::You => tr!("sandbox.you", "You"),
            Side::Enemies if enemies == 1 => tr!("sandbox.enemy", "Enemy"),
            Side::Enemies => tr!("sandbox.enemies", "Enemies"),
            Side::Neutral => tr!("sandbox.ownerNeutral", "Neutral"),
        }
    }

    /// The fill and the edge of its part of the switch while it is picked.
    fn colors(self) -> (Color32, Color32) {
        match self {
            Side::You => (BLUE50, BLUE80),
            Side::Enemies => (ENEMY_FILL, theme::TEXT_DANGER),
            Side::Neutral => (GREY_BLUE50, GREY_BLUE90),
        }
    }

    /// The edge of a panel that is about it.
    pub(super) fn panel_edge(self) -> Color32 {
        match self {
            Side::Neutral => theme::TIER0_STROKE,
            _ => theme::alpha(self.colors().1, 0.5),
        }
    }
}

/// How tall the switch is.
pub(super) const SWITCH_HEIGHT: f32 = 32.0;

/// How wide each of `labels` is drawn in a switch with `room` for them all: the same, or if one
/// needs more than that, its own width and an equal share of what is left over.
fn part_widths(ui: &Ui, labels: &[String], room: f32) -> Vec<f32> {
    let count = labels.len().max(1) as f32;
    let spec = text::player_name(15.0);
    let needed: Vec<f32> = labels
        .iter()
        .map(|label| spec.layout(ui.ctx(), spec.job(label)).size().x.ceil() + PART_PAD)
        .collect();
    let each = room / count;
    if needed.iter().all(|&x| x <= each) {
        return vec![each; labels.len()];
    }
    let spare = (room - needed.iter().sum::<f32>()) / count;
    needed.iter().map(|x| x + spare).collect()
}

/// The least room kept beside a side's name in the switch, on both ends together.
const PART_PAD: f32 = 8.0;

/// The switch between `sides`, `width` wide, `taken` lit. `salt` tells the switches of two panels
/// apart. Returns the side picked this frame.
pub(super) fn switch(
    ui: &mut Ui,
    salt: &str,
    sides: &[Side],
    taken: Side,
    enemies: usize,
    width: f32,
) -> Option<Side> {
    const PAD: f32 = 3.0;
    let (rect, _) = ui.allocate_exact_size(vec2(width, SWITCH_HEIGHT), Sense::hover());
    let back = theme::alpha(Color32::from_rgb(8, 12, 20), 0.75);
    ui.painter()
        .rect_filled(rect, theme::radius(theme::RADIUS_PANEL), back);
    let labels: Vec<String> = sides.iter().map(|x| x.label(enemies)).collect();
    let room = rect.width() - PAD * (sides.len() as f32 + 1.0);
    let widths = part_widths(ui, &labels, room);
    let mut left = rect.left() + PAD;
    let mut picked = None;
    for ((&side, label), width) in sides.iter().zip(&labels).zip(widths) {
        let part = Rect::from_min_size(
            pos2(left, rect.top() + PAD),
            vec2(width, rect.height() - PAD * 2.0),
        );
        left += width + PAD;
        let response = ui.interact(part, side_id(salt, side), Sense::click());
        let corner_radius = theme::radius(theme::RADIUS_CHIP);
        let lit = side == taken;
        if lit {
            let (fill, edge) = side.colors();
            ui.painter().rect_filled(part, corner_radius, fill);
            ui.painter().add(Shape::rect_stroke(
                part,
                corner_radius,
                Stroke::new(theme::HAIRLINE, edge),
                StrokeKind::Inside,
            ));
        }
        widgets::state_overlay(ui, &response, part, corner_radius);
        widgets::focus_ring(ui, &response, part, corner_radius);
        let spec = text::player_name(15.0).with_color(match lit || response.hovered() {
            true => theme::TEXT_PRIMARY,
            false => theme::TEXT_SECONDARY,
        });
        let galley = spec.layout(ui.ctx(), spec.job_truncated(label, width - PART_PAD));
        if galley.elided {
            hint(ui, &response, label, None, &[]);
        }
        text::paint(ui.painter(), part.center() - galley.size() * 0.5, galley);
        if response.clicked() {
            picked = Some(side);
        }
    }
    picked.filter(|&side| side != taken)
}

/// The id `side`'s part of the switch marked `salt` answers to.
pub(super) fn side_id(salt: &str, side: Side) -> Id {
    Id::new(("sb_sandbox_side", salt, side))
}

/// How big a player's square is, and the room around it that marks it as picked.
pub(super) const SQUARE: f32 = 25.0;
const RING: f32 = 3.0;

/// How tall a row of squares is.
pub(super) const SQUARES_HEIGHT: f32 = SQUARE + RING * 2.0;

/// The id the square of player `id`, or of all the enemies, answers to in the row marked `salt`.
pub(super) fn square_id(salt: &str, id: Option<u8>) -> Id {
    Id::new(("sb_sandbox_player", salt, id))
}

/// One of a row of squares: a player, or all the enemies at once.
#[derive(Copy, Clone)]
pub(super) enum Square<'a> {
    All,
    Player(&'a PlayerView),
}

/// The square of a player: their race's icon on their color, outlined in white while it is
/// `picked`.
pub(super) fn square(ui: &mut Ui, salt: &str, square: Square<'_>, picked: bool) -> Response {
    let (rect, _) = ui.allocate_exact_size(Vec2::splat(SQUARE), Sense::hover());
    let player = match square {
        Square::All => None,
        Square::Player(player) => Some(player),
    };
    let id = square_id(salt, player.map(|x| x.id));
    let response = ui.interact(rect.expand(RING), id, Sense::click());
    let color = player.map_or(GREY_BLUE40, |player| player.color);
    let corner_radius = theme::radius(theme::RADIUS_CHIP);
    let strength = match picked || response.hovered() {
        true => 1.0,
        false => 0.82,
    };
    let fill = color.gamma_multiply(strength);
    ui.painter().rect_filled(rect, corner_radius, fill);
    let ink = ink_on(color).gamma_multiply(strength);
    match player {
        Some(player) => {
            let icon = icon_rect(rect.center(), 18.0, ui.ctx().pixels_per_point());
            let race = player.race.map_or(RaceView::Random, SpawnRace::view);
            paint_race_icon(ui.painter(), icon, race, ink);
            let race = player.race.map(SpawnRace::label);
            hint(ui, &response, &player.name, race.as_deref(), &[]);
        }
        None => {
            let label = tr!("sandbox.allShort", "All");
            let spec = text::body(11.0, BodyWeight::Semibold).with_color(ink);
            let galley = spec.layout(ui.ctx(), spec.job_truncated(&label, rect.width()));
            text::paint(ui.painter(), rect.center() - galley.size() * 0.5, galley);
            hint(ui, &response, &all_enemies(), None, &[]);
        }
    }
    if picked {
        ui.painter().add(Shape::rect_stroke(
            rect.expand(RING),
            theme::radius(theme::RADIUS_PANEL),
            Stroke::new(2.0, Color32::WHITE),
            StrokeKind::Inside,
        ));
    }
    widgets::focus_ring(ui, &response, rect.expand(RING), corner_radius);
    response
}

/// What stands out on `color`: the dark of the panels on a light one, and white on a dark one.
fn ink_on(color: Color32) -> Color32 {
    let [r, g, b, _] = color.to_array().map(u32::from);
    match (r * 299 + g * 587 + b * 114) / 1000 > 130 {
        true => BLUE10,
        false => Color32::WHITE,
    }
}

/// What a row of squares picks.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub(super) enum Picked {
    All,
    Player(u8),
}

/// A square for each enemy, with one for all of them first where `all` is offered. Returns the one
/// picked this frame.
pub(super) fn enemy_squares(
    ui: &mut Ui,
    salt: &str,
    view: &SandboxView,
    all: bool,
    taken: Picked,
) -> Option<Picked> {
    let mut picked = None;
    row(ui, SQUARES_HEIGHT, |ui| {
        let count = view.enemies().count() + usize::from(all);
        let room = ui.available_width() - RING * 2.0 - count as f32 * SQUARE;
        ui.spacing_mut().item_spacing.x = (room / (count.max(2) - 1) as f32).clamp(4.0, 13.0);
        let gap = ui.spacing().item_spacing.x;
        ui.add_space(RING - gap.min(RING));
        ui.allocate_exact_size(vec2(0.0, SQUARE), Sense::hover());
        ui.add_space(RING - gap);
        if all && square(ui, salt, Square::All, taken == Picked::All).clicked() {
            picked = Some(Picked::All);
        }
        for player in view.enemies() {
            let lit = taken == Picked::Player(player.id);
            if square(ui, salt, Square::Player(player), lit).clicked() {
                picked = Some(Picked::Player(player.id));
            }
        }
    });
    picked.filter(|&x| x != taken)
}

fn all_enemies() -> String {
    tr!("sandbox.allEnemies", "All enemies")
}

/// How tall the row naming a player is.
pub(super) const NAME_HEIGHT: f32 = 24.0;

/// The name of the enemy a panel is about, or of all of them, in the enemy's color, with what they
/// have in minerals and gas where `held` is asked for.
pub(super) fn name_row(ui: &mut Ui, view: &SandboxView, who: Picked, held: bool) {
    let player = match who {
        Picked::All => None,
        Picked::Player(id) => view.player(id),
    };
    let width = ui.available_width();
    let (rect, response) = ui.allocate_exact_size(vec2(width, NAME_HEIGHT), Sense::hover());
    let y = rect.center().y;
    let color = player.map_or(theme::TEXT_SECONDARY, |player| player.color);
    let square = Rect::from_center_size(pos2(rect.left() + 7.5, y), Vec2::splat(9.0));
    ui.painter().rect_filled(square, theme::radius(2), color);
    let mut right = rect.right();
    if let Some(player) = player.filter(|_| held) {
        let race = player.race.map(SpawnRace::resource_race);
        for (glyph, amount) in [
            (ResourceGlyph::Gas, player.gas),
            (ResourceGlyph::Minerals, player.minerals),
        ] {
            let galley = text::numeral(15.0).galley(ui, &super::thousands(amount));
            right -= galley.size().x;
            let at = pos2(right, y - galley.size().y * 0.5);
            text::paint(ui.painter(), at, galley);
            right -= 20.0;
            let icon = Rect::from_center_size(pos2(right + 8.0, y), Vec2::splat(16.0));
            widgets::paint_resource_icon(ui.painter(), icon, glyph, race, 1.0);
            right -= 8.0;
        }
    }
    let name = player.map_or_else(all_enemies, |player| player.name.clone());
    let race = player.and_then(|x| x.race).map(SpawnRace::label);
    let race_spec = text::body(12.5, BodyWeight::Medium).with_color(theme::TEXT_DIM);
    let race_galley = race.as_ref().map(|race| race_spec.galley(ui, race));
    let race_width = race_galley.as_ref().map_or(0.0, |x| x.size().x + 8.0);
    let left = square.right() + 8.0;
    let spec = text::player_name(17.0);
    let room = (right - left - race_width).max(30.0);
    let galley = spec.layout(ui.ctx(), spec.job_truncated(&name, room));
    if galley.elided {
        hint(ui, &response, &name, race.as_deref(), &[]);
    }
    let name_width = galley.size().x;
    text::paint(ui.painter(), pos2(left, y - galley.size().y * 0.5), galley);
    if let Some(galley) = race_galley {
        let at = pos2(left + name_width + 8.0, y - galley.size().y * 0.5);
        text::paint(ui.painter(), at, galley);
    }
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn a_square_is_marked_in_what_stands_out_on_its_color() {
        assert_eq!(ink_on(Color32::from_rgb(252, 252, 56)), BLUE10);
        assert_eq!(ink_on(Color32::from_rgb(244, 4, 4)), Color32::WHITE);
        assert_eq!(ink_on(Color32::from_rgb(112, 48, 20)), Color32::WHITE);
    }
}
