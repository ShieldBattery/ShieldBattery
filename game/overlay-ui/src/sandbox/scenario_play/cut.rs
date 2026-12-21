//! The rows a card of a scenario taken from a moment of a replay carries: the side played, with the
//! way to play another one, who plays the other sides, and saving it where it was never saved.

use egui::{Align, Color32, Id, Rect, Sense, Ui, Vec2, vec2};

use super::super::{SandboxCommand, SessionCommand};
use crate::kit::text::{self, BodyWeight};
use crate::kit::{theme, widgets};
use crate::observer::RaceView;
use crate::observer::race_icon::paint_race_icon;
use crate::sandbox::session::CutView;
use crate::tr;

/// The height of a row.
const ROW_HEIGHT: f32 = 30.0;
/// The width of the label each row starts with.
const LABEL_WIDTH: f32 = 96.0;
/// The gap between two controls side by side.
const GAP: f32 = 8.0;

/// The rows for `cut`, `width` wide.
pub(super) fn rows(ui: &mut Ui, cut: &CutView, width: f32, asked: &mut Vec<SandboxCommand>) {
    let room = width - LABEL_WIDTH;
    super::super::row(ui, ROW_HEIGHT, |ui| {
        label(ui, &tr!("sandbox.cutPlayAs", "Play as"));
        let (icon, _) = ui.allocate_exact_size(Vec2::splat(ROW_HEIGHT), Sense::hover());
        paint_race_icon(
            ui.painter(),
            Rect::from_center_size(icon.center(), Vec2::splat(18.0)),
            cut.you,
            Color32::WHITE,
        );
        let name_width = 84.0;
        widgets::text_cell(
            ui,
            &text::body(14.0, BodyWeight::Medium).with_color(theme::TEXT_PRIMARY),
            &race_name(cut.you),
            vec2(name_width, ROW_HEIGHT),
            Align::LEFT,
        );
        if let Some(next) = cut.next {
            let swap_width = room - ROW_HEIGHT - name_width;
            let label = match cut.swapping {
                true => tr!("sandbox.cutSwapping", "Opening…"),
                false => tr!(
                    "sandbox.cutSwap",
                    "Play {{race}} instead",
                    race = race_name(next)
                ),
            };
            let swap = ui.add_enabled_ui(!cut.swapping, |ui| button(ui, &label, swap_width, false));
            if swap.inner.clicked() {
                asked.push(SandboxCommand::Session(SessionCommand::SwapSides));
            }
        }
    });
    super::super::row(ui, ROW_HEIGHT, |ui| {
        label(ui, &tr!("sandbox.cutOpponent", "Opponent"));
        ui.spacing_mut().item_spacing.x = GAP;
        let half = (room - GAP) / 2.0;
        let replay = button(
            ui,
            &tr!("sandbox.cutFromReplay", "From the replay"),
            half,
            cut.from_replay,
        );
        let still = button(
            ui,
            &tr!("sandbox.cutHoldsStill", "Holds still"),
            half,
            !cut.from_replay,
        );
        if replay.clicked() && !cut.from_replay {
            asked.push(SandboxCommand::Session(SessionCommand::SetOpponent(true)));
        }
        if still.clicked() && cut.from_replay {
            asked.push(SandboxCommand::Session(SessionCommand::SetOpponent(false)));
        }
    });
    if cut.unsaved || cut.saved_as.is_some() {
        super::super::row(ui, ROW_HEIGHT, |ui| {
            label(ui, &tr!("sandbox.cutScenario", "Scenario"));
            match (&cut.saved_as, cut.saving) {
                (Some(name), _) => {
                    let spec =
                        text::body(13.0, BodyWeight::Regular).with_color(theme::TEXT_SECONDARY);
                    let saved = tr!("sandbox.cutSavedAs", "Saved as “{{name}}”", name = name);
                    let cell =
                        widgets::text_cell(ui, &spec, &saved, vec2(room, ROW_HEIGHT), Align::LEFT);
                    // A name too long for the row is cut short there, and read whole on hover.
                    let whole = spec.layout(ui.ctx(), spec.job(&saved)).size().x;
                    if let (true, Some(pointer)) = (whole > room, cell.hover_pos()) {
                        widgets::tooltip(ui.ctx(), Id::new("sb_cut_saved_as"), pointer, |ui| {
                            widgets::hint_card(ui, &saved, None, &[])
                        });
                    }
                }
                (None, saving) => {
                    let label = match saving {
                        true => tr!("sandbox.cutSaving", "Saving…"),
                        false => tr!("sandbox.cutSave", "Save as a scenario"),
                    };
                    let save = ui.add_enabled_ui(!saving, |ui| button(ui, &label, room, false));
                    if save.inner.clicked() {
                        asked.push(SandboxCommand::Session(SessionCommand::Save));
                    }
                }
            }
        });
    }
}

/// The label a row starts with.
fn label(ui: &mut Ui, label: &str) {
    widgets::text_cell(
        ui,
        &text::column_label().with_color(theme::TEXT_SECONDARY),
        label,
        vec2(LABEL_WIDTH, ROW_HEIGHT),
        Align::LEFT,
    );
}

/// An outlined button `width` wide, lit where it is the choice made.
fn button(ui: &mut Ui, label: &str, width: f32, chosen: bool) -> egui::Response {
    let plate = match chosen {
        true => widgets::ButtonPlate::primary(),
        false => widgets::ButtonPlate::standard(),
    };
    widgets::plate_button_aligned(
        ui,
        &text::button_label(12.5),
        label,
        vec2(width, ROW_HEIGHT),
        plate,
        Align::Center,
        10.0,
    )
}

/// What a race is called.
/// The notice the game shows as a side played from the replay stops following it, the run having
/// drifted too far from the replay's for its commands to make sense: `race` is the side's.
pub fn handed_over_notice(race: RaceView) -> String {
    tr!(
        "sandbox.cutHandedOver",
        "{{race}} stopped following the replay.",
        race = race_name(race)
    )
}

fn race_name(race: RaceView) -> String {
    match race {
        RaceView::Terran => tr!("sandbox.raceTerran", "Terran"),
        RaceView::Zerg => tr!("sandbox.raceZerg", "Zerg"),
        RaceView::Protoss => tr!("sandbox.raceProtoss", "Protoss"),
        RaceView::Random => tr!("sandbox.raceRandom", "Random"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_race_has_a_name() {
        for race in [
            RaceView::Terran,
            RaceView::Zerg,
            RaceView::Protoss,
            RaceView::Random,
        ] {
            assert!(!race_name(race).is_empty());
        }
    }

    #[test]
    fn the_handover_notice_names_the_sides_race() {
        assert_eq!(
            handed_over_notice(RaceView::Zerg),
            "Zerg stopped following the replay."
        );
    }
}
