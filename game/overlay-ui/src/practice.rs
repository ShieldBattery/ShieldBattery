//! Practicing from a moment of a replay: the menu a right click on the replay's track opens for the
//! moment under the pointer, and the card that stands over the playback controls.
//!
//! Both offer a way in as each player: the menu from the moment clicked, and the card, which the
//! in-game menu's Practice from here brings up, from the one shown, the replay paused on it. Once
//! asked, the card says how far the replay has been followed on from the moment and that the
//! sandbox game is opening, with the one way back while it can be taken; and if it came to nothing,
//! why.
//!
//! The card sits on the plate's top edge, as wide as the plate, so it covers no more of the game
//! than it has to and reads as the plate's own.

use egui::{
    Align, Align2, Area, Color32, Context, Id, Order, Pos2, Rect, Response, Ui, Vec2, pos2, vec2,
};

use crate::colors::BLUE60;
use crate::kit::text::{self, BodyWeight};
use crate::kit::widgets::MenuSide;
use crate::kit::{theme, tiers, widgets};
use crate::observer::MatchupPlayerView;
use crate::observer::race_icon::paint_race_icon;
use crate::playback_controls::{PANEL_WIDTH, PracticeFailure, PracticeState, PracticeUnavailable};
use crate::tr;

/// The gap between the card and the plate under it.
const GAP: f32 = 8.0;
/// The height of a player's row in the picker.
const ROW_HEIGHT: f32 = 30.0;
/// The height of the card's buttons.
const BUTTON_HEIGHT: f32 = 30.0;

/// How wide the menu of a moment is, and the room its contents keep from its edges.
const MENU_WIDTH: f32 = 236.0;
const MENU_INSET: f32 = 8.0;

/// What the person did with the menu of a moment this frame.
#[derive(Debug, PartialEq, Eq)]
pub struct MomentMenuOutcome {
    /// Where the menu is on screen, for the host's hit testing.
    pub rect: Rect,
    /// Practice as this player.
    pub picked: Option<u8>,
    /// Put the menu away.
    pub closed: bool,
}

/// The menu a right click on the track at `at` opens for the moment `clock` reads as: a way in as
/// each of the `players`, or, where the moment can't be practiced from, why.
pub fn moment_menu(
    ctx: &Context,
    at: Pos2,
    clock: &str,
    players: &[MatchupPlayerView],
    unavailable: Option<PracticeUnavailable>,
) -> MomentMenuOutcome {
    let menu = widgets::popup_menu(
        ctx,
        Id::new("sb_practice_moment_menu"),
        Rect::from_center_size(at, Vec2::splat(2.0)),
        MenuSide::Above,
        Align::Center,
        MENU_WIDTH,
        |ui| {
            let width = ui.available_width() - MENU_INSET * 2.0;
            ui.horizontal(|ui| {
                ui.add_space(MENU_INSET);
                ui.set_min_height(24.0);
                let title = tr!(
                    "practice.fromMoment",
                    "Practice from {{time}}",
                    time = clock
                );
                ui.label(text::panel_title().job_truncated(&title, width));
            });
            if let Some(unavailable) = unavailable {
                ui.horizontal(|ui| {
                    ui.add_space(MENU_INSET);
                    ui.label(
                        text::body(12.0, BodyWeight::Medium)
                            .with_color(theme::TEXT_SECONDARY)
                            .job_wrapped(&unavailable_reason(unavailable), width),
                    );
                });
                ui.add_space(MENU_INSET);
                return None;
            }
            let mut picked = None;
            for player in players {
                let label = play_as_label(player);
                if widgets::MenuRow::new(&label)
                    .swatch(player.color)
                    .dense()
                    .show(ui)
                    .clicked()
                {
                    picked = Some(player.player_id);
                }
            }
            picked
        },
    );
    MomentMenuOutcome {
        rect: menu.rect,
        picked: menu.inner,
        closed: menu.clicked_outside,
    }
}

/// Why a moment can't be practiced from.
pub fn unavailable_reason(unavailable: PracticeUnavailable) -> String {
    match unavailable {
        PracticeUnavailable::MapSettings => tr!(
            "practice.mapSettings",
            "A game played under its map's own settings can't be practiced from: the sandbox \
             doesn't run the map's triggers."
        ),
        PracticeUnavailable::AtEnd => tr!(
            "practice.atEnd",
            "Go back from the end of the replay to practice from a moment of it."
        ),
    }
}

/// What a way in as `player` says.
fn play_as_label(player: &MatchupPlayerView) -> String {
    tr!(
        "practice.playAsPlayer",
        "Play as {{name}}",
        name = player.name
    )
}

/// What the person did with the card this frame.
#[derive(Default, Debug, PartialEq, Eq)]
pub struct PracticeCardOutcome {
    /// Where the card is on screen, for the host's hit testing.
    pub rect: Option<Rect>,
    /// Practice as this player.
    pub picked: Option<u8>,
    /// Put the card away without practicing, or stop following the replay.
    pub canceled: bool,
}

/// The picker's contents: a button playing as each of the players, `first` the filled one, and
/// Cancel.
pub fn picker(
    ctx: &Context,
    plate: Rect,
    players: &[MatchupPlayerView],
    first: Option<u8>,
) -> PracticeCardOutcome {
    let mut outcome = PracticeCardOutcome::default();
    let rect = card(ctx, "sb_practice_picker", plate, |ui, width| {
        title(ui);
        for player in players {
            let primary = first.unwrap_or(players[0].player_id) == player.player_id;
            if play_as_button(ui, player, primary, width).clicked() {
                outcome.picked = Some(player.player_id);
            }
        }
        ui.add_space(2.0);
        if button(ui, &tr!("practice.cancel", "Cancel"), width, false).clicked() {
            outcome.canceled = true;
        }
    });
    outcome.rect = Some(rect);
    outcome
}

/// The card while the replay is followed from the moment, the sandbox game opens, or once it
/// came to nothing. Nothing in the other states.
pub fn progress(ctx: &Context, plate: Rect, state: PracticeState) -> PracticeCardOutcome {
    let mut outcome = PracticeCardOutcome::default();
    if !matches!(
        state,
        PracticeState::Preparing { .. } | PracticeState::Opening | PracticeState::Failed(_)
    ) {
        return outcome;
    }
    let rect = card(ctx, "sb_practice_progress", plate, |ui, width| {
        title(ui);
        match state {
            PracticeState::Preparing { percent } => {
                ui.label(text::body(14.0, BodyWeight::Medium).job_wrapped(
                    &tr!(
                        "practice.preparing",
                        "Getting the moment ready… {{percent}}%",
                        percent = percent
                    ),
                    width,
                ));
                ui.add_space(2.0);
                widgets::progress_bar(ui, f32::from(percent) / 100.0, BLUE60);
                ui.add_space(8.0);
                if button(ui, &tr!("practice.cancel", "Cancel"), width, false).clicked() {
                    outcome.canceled = true;
                }
            }
            PracticeState::Opening => {
                ui.label(
                    text::body(14.0, BodyWeight::Medium)
                        .job_wrapped(&tr!("practice.opening", "Opening the sandbox…"), width),
                );
            }
            PracticeState::Failed(failure) => {
                let reason = match failure {
                    PracticeFailure::NotTaken => tr!(
                        "practice.notTaken",
                        "The moment couldn't be taken from the replay."
                    ),
                    PracticeFailure::MapNotFound => tr!(
                        "practice.mapNotFound",
                        "The map this game was played on couldn't be found, on ShieldBattery \
                         or in your map folders."
                    ),
                    PracticeFailure::NotOpened => {
                        tr!("practice.notOpened", "The sandbox couldn't be opened.")
                    }
                };
                ui.label(
                    text::body(14.0, BodyWeight::Medium)
                        .with_color(theme::TEXT_WARNING)
                        .job_wrapped(&reason, width),
                );
                ui.add_space(8.0);
                if button(ui, &tr!("practice.close", "Close"), width, false).clicked() {
                    outcome.canceled = true;
                }
            }
            PracticeState::Ready | PracticeState::Unavailable(_) => {}
        }
    });
    outcome.rect = Some(rect);
    outcome
}

/// The card's overline.
fn title(ui: &mut Ui) {
    ui.label(text::panel_title().job(&tr!("practice.title", "Practice from here")));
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
    let label = play_as_label(player);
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
