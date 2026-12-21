//! Practising from a moment of a replay: the card that stands over the playback controls once
//! Practise from here is pressed. First it asks which player to play as, the replay paused on the
//! moment; then, once asked, it says how far the replay has been followed on from the moment and
//! that the sandbox game is opening, with the one way back while it can be taken; and if it came to
//! nothing, why.
//!
//! The card sits on the plate's top edge, as wide as the plate, so it covers no more of the game
//! than it has to and reads as the plate's own.

use egui::{
    Align, Align2, Area, Color32, Context, Id, Order, Rect, Response, Sense, Shape, Stroke,
    StrokeKind, Ui, Vec2, pos2, vec2,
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
/// The gap between two buttons side by side.
const BUTTON_GAP: f32 = 8.0;

/// What the person did with the card this frame.
#[derive(Default, Debug, PartialEq, Eq)]
pub struct PractiseCardOutcome {
    /// Where the card is on screen, for the host's hit testing.
    pub rect: Option<Rect>,
    /// The player picked in the picker.
    pub picked: Option<u8>,
    /// Practise as the player picked.
    pub confirmed: bool,
    /// Put the card away without practising, or stop following the replay.
    pub canceled: bool,
}

/// The picker's contents: the players, the one picked marked.
pub fn picker(
    ctx: &Context,
    plate: Rect,
    players: &[MatchupPlayerView],
    picked: Option<u8>,
) -> PractiseCardOutcome {
    let mut outcome = PractiseCardOutcome::default();
    let rect = card(ctx, "sb_practise_picker", plate, |ui, width| {
        title(ui);
        ui.label(
            text::column_label()
                .with_color(theme::TEXT_SECONDARY)
                .job(&tr!("practise.playAs", "Play as")),
        );
        ui.add_space(2.0);
        for player in players {
            let row = player_row(ui, player, picked == Some(player.player_id), width);
            if row.clicked() {
                outcome.picked = Some(player.player_id);
            }
        }
        ui.add_space(4.0);
        ui.label(
            text::body(12.0, BodyWeight::Regular)
                .with_color(theme::TEXT_SECONDARY)
                .job_wrapped(
                    &tr!(
                        "practise.pickerNote",
                        "The other players do what they did in the game from here. You start \
                         trying straight away."
                    ),
                    width,
                ),
        );
        ui.add_space(6.0);
        let half = (width - BUTTON_GAP) * 0.5;
        ui.horizontal(|ui| {
            ui.spacing_mut().item_spacing = vec2(BUTTON_GAP, 0.0);
            if button(ui, &tr!("practise.cancel", "Cancel"), half, false).clicked() {
                outcome.canceled = true;
            }
            let go = ui.add_enabled_ui(picked.is_some(), |ui| {
                button(ui, &tr!("practise.confirm", "Practise"), half, true)
            });
            if go.inner.clicked() {
                outcome.confirmed = true;
            }
        });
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

/// A row of the picker: the player's color, name and race, marked where it is the one picked.
fn player_row(ui: &mut Ui, player: &MatchupPlayerView, picked: bool, width: f32) -> Response {
    let (rect, response) = ui.allocate_exact_size(vec2(width, ROW_HEIGHT), Sense::click());
    if !ui.is_rect_visible(rect) {
        return response;
    }
    let corner_radius = theme::radius(theme::RADIUS_CHIP);
    if picked {
        ui.painter()
            .rect_filled(rect, corner_radius, theme::alpha(BLUE60, 0.22));
        ui.painter().add(Shape::rect_stroke(
            rect,
            corner_radius,
            Stroke::new(theme::HAIRLINE, BLUE60),
            StrokeKind::Inside,
        ));
    }
    widgets::state_overlay(ui, &response, rect, corner_radius);
    widgets::focus_ring(ui, &response, rect, corner_radius);
    let mut x = rect.left() + 10.0;
    // The ring of a choice of one, filled where picked.
    let ring = pos2(x + 6.0, rect.center().y);
    ui.painter().circle_stroke(
        ring,
        6.0,
        Stroke::new(theme::HAIRLINE + 0.5, theme::TEXT_SECONDARY),
    );
    if picked {
        ui.painter().circle_filled(ring, 3.5, theme::TEXT_PRIMARY);
    }
    x += 20.0;
    ui.painter().rect_filled(
        Rect::from_center_size(pos2(x + 5.0, rect.center().y), Vec2::splat(10.0)),
        theme::radius(2),
        player.color,
    );
    x += 18.0;
    let icon = 18.0;
    let name_width = rect.right() - 10.0 - icon - 8.0 - x;
    let spec = text::body(14.0, BodyWeight::Medium).with_color(theme::TEXT_PRIMARY);
    let galley = spec.layout(ui.ctx(), spec.job_truncated(&player.name, name_width));
    ui.painter().galley(
        pos2(x, rect.center().y - galley.size().y * 0.5),
        galley,
        theme::TEXT_PRIMARY,
    );
    paint_race_icon(
        ui.painter(),
        Rect::from_center_size(
            pos2(rect.right() - 10.0 - icon * 0.5, rect.center().y),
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
