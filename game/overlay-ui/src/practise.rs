//! Practising from a moment of a replay: the card that stands over the playback controls once
//! Practise from here is pressed. First it offers a way in as each player, the replay paused on
//! the moment; then, once asked, it says how far the replay has been followed on from the moment and
//! that the sandbox game is opening, with the one way back while it can be taken; and if it came to
//! nothing, why.
//!
//! The card sits on the plate's top edge, as wide as the plate, so it covers no more of the game
//! than it has to and reads as the plate's own.

use egui::{
    Align, Align2, Area, Color32, Context, Id, Order, Rect, Response, Ui, Vec2, pos2, vec2,
};

use crate::colors::BLUE60;
use crate::kit::text::{self, BodyWeight};
use crate::kit::{theme, tiers, widgets};
use crate::observer::MatchupPlayerView;
use crate::observer::race_icon::paint_race_icon;
use crate::playback_controls::{PANEL_WIDTH, PractiseFailure, PractiseState};
use crate::tr;

/// The gap between the card and the plate under it.
const GAP: f32 = 8.0;
/// The height of a player's row in the picker.
const ROW_HEIGHT: f32 = 30.0;
/// The height of the card's buttons.
const BUTTON_HEIGHT: f32 = 30.0;

/// What the person did with the card this frame.
#[derive(Default, Debug, PartialEq, Eq)]
pub struct PractiseCardOutcome {
    /// Where the card is on screen, for the host's hit testing.
    pub rect: Option<Rect>,
    /// Practise as this player.
    pub picked: Option<u8>,
    /// Put the card away without practising, or stop following the replay.
    pub canceled: bool,
}

/// The picker's contents: a button playing as each of the players, `first` the filled one, and
/// Cancel.
pub fn picker(
    ctx: &Context,
    plate: Rect,
    players: &[MatchupPlayerView],
    first: Option<u8>,
) -> PractiseCardOutcome {
    let mut outcome = PractiseCardOutcome::default();
    let rect = card(ctx, "sb_practise_picker", plate, |ui, width| {
        title(ui);
        for player in players {
            let primary = first.unwrap_or(players[0].player_id) == player.player_id;
            if play_as_button(ui, player, primary, width).clicked() {
                outcome.picked = Some(player.player_id);
            }
        }
        ui.add_space(2.0);
        if button(ui, &tr!("practise.cancel", "Cancel"), width, false).clicked() {
            outcome.canceled = true;
        }
    });
    outcome.rect = Some(rect);
    outcome
}

/// The card while the replay is followed from the moment, the sandbox game opens, or once it
/// came to nothing. Nothing in the other states.
pub fn progress(ctx: &Context, plate: Rect, state: PractiseState) -> PractiseCardOutcome {
    let mut outcome = PractiseCardOutcome::default();
    if !matches!(
        state,
        PractiseState::Preparing { .. } | PractiseState::Opening | PractiseState::Failed(_)
    ) {
        return outcome;
    }
    let rect = card(ctx, "sb_practise_progress", plate, |ui, width| {
        title(ui);
        match state {
            PractiseState::Preparing { percent } => {
                ui.label(text::body(14.0, BodyWeight::Medium).job_wrapped(
                    &tr!(
                        "practise.preparing",
                        "Getting the moment ready… {{percent}}%",
                        percent = percent
                    ),
                    width,
                ));
                ui.add_space(2.0);
                widgets::progress_bar(ui, f32::from(percent) / 100.0, BLUE60);
                ui.add_space(8.0);
                if button(ui, &tr!("practise.cancel", "Cancel"), width, false).clicked() {
                    outcome.canceled = true;
                }
            }
            PractiseState::Opening => {
                ui.label(
                    text::body(14.0, BodyWeight::Medium)
                        .job_wrapped(&tr!("practise.opening", "Opening the sandbox…"), width),
                );
            }
            PractiseState::Failed(failure) => {
                let reason = match failure {
                    PractiseFailure::NotTaken => tr!(
                        "practise.notTaken",
                        "The moment couldn't be taken from the replay."
                    ),
                    PractiseFailure::MapNotFound => tr!(
                        "practise.mapNotFound",
                        "The map this game was played on couldn't be found, on ShieldBattery \
                         or in your map folders."
                    ),
                    PractiseFailure::NotOpened => {
                        tr!("practise.notOpened", "The sandbox couldn't be opened.")
                    }
                };
                ui.label(
                    text::body(14.0, BodyWeight::Medium)
                        .with_color(theme::TEXT_WARNING)
                        .job_wrapped(&reason, width),
                );
                ui.add_space(8.0);
                if button(ui, &tr!("practise.close", "Close"), width, false).clicked() {
                    outcome.canceled = true;
                }
            }
            PractiseState::Ready | PractiseState::Unavailable(_) => {}
        }
    });
    outcome.rect = Some(rect);
    outcome
}

/// The card's overline.
fn title(ui: &mut Ui) {
    ui.label(text::panel_title().job(&tr!("practise.title", "Practise from here")));
}

/// A card as wide as the plate, standing on its top edge, holding what `add` puts in it, given the
/// width its contents have. Returns where it is. The picker and the progress each have their own
/// `id`: the card stands on its bottom edge, placed by the size it had the frame before, so one
/// replacing the other under the same id would stand a frame at the other's height.
fn card(ctx: &Context, id: &str, plate: Rect, add: impl FnOnce(&mut Ui, f32)) -> Rect {
    let id = Id::new(id);
    Area::new(id)
        .order(Order::Foreground)
        .pivot(Align2::RIGHT_BOTTOM)
        .fixed_pos(pos2(plate.right(), plate.top() - GAP))
        .constrain(false)
        .show(ctx, |ui| {
            let width = tiers::panel_content_width(PANEL_WIDTH);
            tiers::tier0_panel(ui, |ui| {
                ui.set_width(width);
                ui.spacing_mut().item_spacing = vec2(0.0, 6.0);
                add(ui, width);
            })
            .response
            .rect
        })
        .inner
}

/// The picker's button playing as `player`: "Play as" and their name, their color before it and
/// their race's icon after, filled for the one most likely wanted.
fn play_as_button(ui: &mut Ui, player: &MatchupPlayerView, primary: bool, width: f32) -> Response {
    let label = tr!(
        "practise.playAsPlayer",
        "Play as {{name}}",
        name = player.name
    );
    let plate = match primary {
        true => widgets::ButtonPlate::primary(),
        false => widgets::ButtonPlate::standard(),
    };
    let swatch = 10.0;
    let icon = 18.0;
    let inset = 12.0;
    // The label stands between the swatch and the race icon, cut short to fit.
    let spec = text::button_label(13.0);
    let room = width - inset * 2.0 - (icon + 8.0) * 2.0;
    let shown = spec
        .layout(ui.ctx(), spec.job_truncated(&label, room))
        .text()
        .to_string();
    let response = widgets::plate_button_aligned(
        ui,
        &spec,
        &shown,
        vec2(width, ROW_HEIGHT + 4.0),
        plate,
        Align::Center,
        inset,
    );
    let rect = response.rect;
    ui.painter().rect_filled(
        Rect::from_center_size(
            pos2(rect.left() + inset + swatch * 0.5, rect.center().y),
            Vec2::splat(swatch),
        ),
        theme::radius(2),
        player.color,
    );
    paint_race_icon(
        ui.painter(),
        Rect::from_center_size(
            pos2(rect.right() - inset - icon * 0.5, rect.center().y),
            Vec2::splat(icon),
        ),
        player.race,
        Color32::WHITE,
    );
    response
}

/// One of the card's buttons, `width` wide: the way on filled, the others outlined.
fn button(ui: &mut Ui, label: &str, width: f32, primary: bool) -> Response {
    let plate = match primary {
        true => widgets::ButtonPlate::primary(),
        false => widgets::ButtonPlate::standard(),
    };
    widgets::plate_button_aligned(
        ui,
        &text::button_label(13.0),
        label,
        vec2(width, BUTTON_HEIGHT),
        plate,
        Align::Center,
        12.0,
    )
}
