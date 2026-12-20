//! The resources panel: what each player has taken out of the map all game, and what they have lost
//! of it.
//!
//! A left stats wing, hung under the economy panel. One row per player, led by the bar of their own
//! color and their name, then two columns, each with the minerals and the gas apart:
//!
//! - **Mined**, everything the player has gathered since the game began. Two players with the same
//!   income now can be thousands of minerals apart over the game.
//! - **Lost**, what everything of theirs that was destroyed had cost: units, workers and buildings.
//!   Read against what was mined, it says how much of a game's economy is gone, and which of two
//!   players a long run of trades has favored.
//!
//! Both only climb, where every number of the economy panel beside them rises and falls.

use egui::{Align, Color32, Context, Id, Sense, Ui, vec2};

use crate::kit::widgets::ResourceGlyph;
use crate::observer::{
    EdgeCursor, RaceView, STAT_BAR_GAP, STAT_COLOR_BAR, STAT_HEADING_HEIGHT, STAT_ROW_GAP,
    STAT_ROW_HEIGHT, Wing, WingOutcome, paint_explained_heading, paint_first_team_name,
    paint_resource_value, paint_stat_identity, paint_team_divider, stat_table_height,
    teams_worth_dividing, vision_alpha, wing_panel,
};
use crate::shell::Panel;
use crate::tr;

/// How wide the panel is, in overlay points: the economy panel's width, which it hangs under.
pub const PANEL_WIDTH: f32 = super::economy::PANEL_WIDTH;

/// The room inside the panel's chrome.
const CONTENT_WIDTH: f32 = 450.0;

/// Width the player's name is laid out in.
const NAME_WIDTH: f32 = 110.0;

/// Gap between the name and the first column.
const NAME_GAP: f32 = 6.0;

/// Width of one resource of a column: its glyph and six digits, which is more than a player mines
/// in any game but a very long one on a map with endless minerals.
const VALUE_WIDTH: f32 = 68.0;

/// Gap between a column's minerals and its gas.
const VALUE_GAP: f32 = 8.0;

/// What a column takes of the row.
const COLUMN_WIDTH: f32 = VALUE_WIDTH * 2.0 + VALUE_GAP;

/// Gap between the two columns, far wider than the one inside either of them, so the row reads as
/// two pairs rather than as four numbers.
const COLUMN_GAP: f32 = 26.0;

/// The columns are the row and the row is the panel. Checked where the widths are written, because
/// a column more than fits would be drawn outside the panel's chrome.
const _: () = assert!(
    STAT_COLOR_BAR
        + STAT_BAR_GAP
        + NAME_WIDTH
        + NAME_GAP
        + COLUMN_WIDTH
        + COLUMN_GAP
        + COLUMN_WIDTH
        == CONTENT_WIDTH
);

/// One player's row.
pub struct ResourcesPlayerView {
    pub name: String,
    /// Which side of the game they are on, which is where the table's dividers fall.
    pub team: u8,
    /// The color this player is on the map, which is what ties the row to what the watcher sees.
    pub color: Color32,
    /// Whether the watcher currently sees the game through this player's eyes.
    pub vision: bool,
    /// Which race's art their gas is drawn in.
    pub race: RaceView,
    /// Everything the player has gathered since the game began.
    pub minerals_mined: u32,
    pub gas_mined: u32,
    /// What everything of theirs that was destroyed had cost them.
    pub minerals_lost: u32,
    pub gas_lost: u32,
}

/// Everything the resources panel draws from.
pub struct ResourcesView {
    /// The players it has rows for, in the order the game lists them.
    pub players: Vec<ResourcesPlayerView>,
}

impl ResourcesView {
    /// Whether there is anything at all to draw.
    pub fn is_empty(&self) -> bool {
        self.players.is_empty()
    }
}

/// How tall the panel is for `view`, chrome included, which is what the wing it hangs in has to
/// have room for before it is drawn.
pub(crate) fn panel_height(view: &ResourcesView) -> f32 {
    stat_table_height(view.players.iter().map(|player| player.team))
}

/// Draws the resources panel against the left edge of the screen at `top`, fading and sliding it in
/// and out. Returns nothing at all once it is gone, or while there is nobody to report on.
pub fn render_resources_view(
    view: &ResourcesView,
    ctx: &Context,
    shown: bool,
    top: f32,
) -> Option<WingOutcome> {
    let wing = wing_panel(
        ctx,
        Panel::Resources,
        Wing::Left,
        top,
        PANEL_WIDTH,
        shown && !view.is_empty(),
        |ui| draw_panel(ui, view),
    )?;
    Some(WingOutcome {
        rect: wing.rect,
        closed: wing.closed,
    })
}

fn draw_panel(ui: &mut Ui, view: &ResourcesView) {
    let divided = teams_worth_dividing(view.players.iter().map(|player| player.team));
    let mut side = view.players.first().map(|player| player.team);
    draw_headings(ui, side.filter(|_| divided));
    for player in &view.players {
        if divided && side != Some(player.team) {
            side = Some(player.team);
            ui.add_space(STAT_ROW_GAP);
            let (row, _) =
                ui.allocate_exact_size(vec2(CONTENT_WIDTH, STAT_HEADING_HEIGHT), Sense::hover());
            paint_team_divider(ui, row, player.team);
        }
        ui.add_space(STAT_ROW_GAP);
        draw_row(ui, player);
    }
}

/// Draws the row of column headings, each saying on hover what its column counts. `first_team` is
/// the team a divided table opens with, named over the names.
fn draw_headings(ui: &mut Ui, first_team: Option<u8>) {
    let (row, _) = ui.allocate_exact_size(vec2(CONTENT_WIDTH, STAT_HEADING_HEIGHT), Sense::hover());
    let mut cursor = EdgeCursor::from_left(row);
    let names = cursor.take(STAT_COLOR_BAR + STAT_BAR_GAP + NAME_WIDTH);
    if let Some(team) = first_team {
        paint_first_team_name(ui, names, team);
    }
    cursor.skip(NAME_GAP);
    paint_explained_heading(
        ui,
        cursor.take(COLUMN_WIDTH),
        Id::new("sb_resources_heading_mined"),
        &tr!("observer.columnMined", "Mined"),
        &tr!(
            "observer.columnMinedHint",
            "Minerals and gas gathered since the game began"
        ),
    );
    cursor.skip(COLUMN_GAP);
    paint_explained_heading(
        ui,
        cursor.take(COLUMN_WIDTH),
        Id::new("sb_resources_heading_lost"),
        &tr!("observer.columnLost", "Lost"),
        &tr!(
            "observer.columnLostHint",
            "What destroyed units, workers and buildings had cost"
        ),
    );
}

/// Draws one player's row.
fn draw_row(ui: &mut Ui, player: &ResourcesPlayerView) {
    let (row, _) = ui.allocate_exact_size(vec2(CONTENT_WIDTH, STAT_ROW_HEIGHT), Sense::hover());
    let alpha = vision_alpha(player.vision);
    let mut cursor = EdgeCursor::from_left(row);
    paint_stat_identity(
        ui,
        &mut cursor,
        None,
        NAME_WIDTH,
        &player.name,
        player.color,
        alpha,
    );
    cursor.skip(NAME_GAP);
    let columns = [
        (player.minerals_mined, player.gas_mined),
        (player.minerals_lost, player.gas_lost),
    ];
    for (index, (minerals, gas)) in columns.into_iter().enumerate() {
        if index > 0 {
            cursor.skip(COLUMN_GAP);
        }
        paint_resource_value(
            ui,
            cursor.take(VALUE_WIDTH),
            ResourceGlyph::Minerals,
            player.race,
            minerals,
            Align::LEFT,
            alpha,
        );
        cursor.skip(VALUE_GAP);
        paint_resource_value(
            ui,
            cursor.take(VALUE_WIDTH),
            ResourceGlyph::Gas,
            player.race,
            gas,
            Align::LEFT,
            alpha,
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kit::text;
    use crate::observer::{STAT_GLYPH, STAT_GLYPH_GAP, STAT_VALUE_SIZE, fit_count};

    #[test]
    fn the_worked_out_height_is_the_height_the_panel_draws_at() {
        let player = |team| ResourcesPlayerView {
            name: "Rhynso".to_string(),
            team,
            color: Color32::WHITE,
            vision: true,
            race: RaceView::Terran,
            minerals_mined: 14_250,
            gas_mined: 4_816,
            minerals_lost: 6_150,
            gas_lost: 1_925,
        };
        for teams in [vec![1, 2], vec![1, 1, 2, 2], vec![1, 1, 1, 2, 2, 2]] {
            let view = ResourcesView {
                players: teams.iter().map(|team| player(*team)).collect(),
            };
            let rect = crate::observer::test_support::settled_rect(|ctx| {
                render_resources_view(&view, ctx, true, 100.0).map(|outcome| outcome.rect)
            })
            .expect("the panel is drawn");
            assert_eq!(rect.height(), panel_height(&view), "{teams:?}");
        }
    }

    #[test]
    fn the_columns_fill_the_panels_own_width() {
        assert_eq!(
            crate::kit::tiers::panel_content_width(PANEL_WIDTH),
            CONTENT_WIDTH
        );
    }

    #[test]
    fn six_digits_are_written_out_whole() {
        let ctx = Context::default();
        crate::install_fonts_and_style(&ctx, &crate::DynamicFonts::default());
        ctx.begin_pass(egui::RawInput::default());
        let spec = text::numeral(STAT_VALUE_SIZE);
        let room = VALUE_WIDTH - STAT_GLYPH - STAT_GLYPH_GAP;
        assert_eq!(fit_count(&ctx, &spec, 888_888, room), "888888");
        // A layout check has no GPU texture store to hand the atlas to.
        ctx.end_pass().textures_delta.clear();
    }
}
