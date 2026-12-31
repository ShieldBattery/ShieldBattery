//! The bar under the main one that offers to measure what the map's bases can give at best, which
//! takes the PC a while, and shows how far that is.

use egui::{Area, Context, Id, Order, Pos2, Rect, Sense, Vec2, pos2, vec2};

use super::controls::{ChipSpec, docked_frame};
use super::map::map_field;
use super::{ITEM_GAP, MeasureView, SandboxCommand, SandboxView, row};
use crate::colors::{BLUE80, GREY_BLUE80};
use crate::kit::text::{self, BodyWeight, TextSpec};
use crate::kit::theme;
use crate::{tr, tr_plural};

/// The room between the bar's edge and what is in it.
const PAD: Vec2 = vec2(8.0, 6.0);

/// The room on either side of the bar's words.
const WORDS_PAD: f32 = 4.0;

/// How big the line that fills up as bases are measured is.
const PROGRESS: Vec2 = vec2(120.0, 6.0);

/// The id the button that starts or stops the measuring answers to.
pub(super) fn button_id() -> Id {
    Id::new("sb_sandbox_measure_mining")
}

/// Draws the bar with its top right corner at `corner` and at most `room` wide, returning where it
/// is. Where it has too little room it goes without the line that fills up, and then wraps its
/// words.
pub(super) fn draw(
    ctx: &Context,
    view: &SandboxView,
    measure: MeasureView,
    corner: Pos2,
    room: f32,
    asked: &mut Vec<SandboxCommand>,
) -> Rect {
    let words_spec = text::body(14.0, BodyWeight::Medium);
    let count_spec = words_spec.clone().with_color(theme::TEXT_SECONDARY);
    let width_of = |spec: &TextSpec, words: &str| spec.layout(ctx, spec.job(words)).size().x;
    let (words, button, progress) = match measure {
        MeasureView::Offered => (
            tr!(
                "sandbox.notMeasured",
                "Best rates for this map aren't measured yet"
            ),
            tr!("sandbox.measure", "Measure"),
            None,
        ),
        MeasureView::Running {
            finished_bases,
            total_bases,
        } => (
            tr!("sandbox.measuring", "Measuring this map"),
            tr!("sandbox.stopMeasuring", "Stop"),
            Some((
                finished_bases as f32 / total_bases.max(1) as f32,
                tr_plural!(
                    "sandbox.measuredBases",
                    total_bases,
                    one = "{{finished}} of {{count}} base",
                    other = "{{finished}} of {{count}} bases",
                    finished = finished_bases,
                ),
            )),
        ),
    };
    let button = ChipSpec::text(button_id(), &button);
    let count_width = progress
        .as_ref()
        .map_or(0.0, |(_, count)| width_of(&count_spec, count) + ITEM_GAP);
    let words_width = width_of(&words_spec, &words);
    let around_words = 2.0 * (PAD.x + WORDS_PAD) + ITEM_GAP + button.width(ctx) + count_width;
    let line_width = PROGRESS.x + ITEM_GAP;
    let has_line = progress.is_some() && around_words + words_width + line_width <= room;
    let around_words = around_words + if has_line { line_width } else { 0.0 };
    // Rounded up, or the last word wraps for the fraction of a point it lacks.
    let words_width = words_width.min(room - around_words).max(0.0).ceil();
    let width = around_words + words_width;

    let area = Area::new(Id::new("sb_sandbox_measure"))
        .order(Order::Middle)
        .constrain(false)
        .fixed_pos(pos2(corner.x - width, corner.y));
    let shown = area.show(ctx, |ui| {
        ui.style_mut().wrap_mode = Some(egui::TextWrapMode::Extend);
        docked_frame(ui, PAD, theme::TIER0_STROKE, |ui| {
            let galley = words_spec.layout(ctx, words_spec.job_wrapped(&words, words_width));
            let height = galley.size().y.max(theme::HIT_PANEL);
            row(ui, height, |ui| {
                ui.spacing_mut().item_spacing = Vec2::ZERO;
                ui.add_space(WORDS_PAD);
                let size = vec2(words_width, height);
                let (rect, _) = ui.allocate_exact_size(size, Sense::hover());
                let at = pos2(rect.left(), rect.center().y - galley.size().y * 0.5);
                text::paint(ui.painter(), at, galley);
                if let Some((share, count)) = &progress {
                    if has_line {
                        ui.add_space(ITEM_GAP);
                        let (line, _) = ui.allocate_exact_size(PROGRESS, Sense::hover());
                        let radius = theme::radius(3);
                        let groove = theme::alpha(GREY_BLUE80, 0.22);
                        ui.painter().rect_filled(line, radius, groove);
                        let filled = vec2(line.width() * share, line.height());
                        let filled = Rect::from_min_size(line.min, filled);
                        ui.painter().rect_filled(filled, radius, BLUE80);
                    }
                    ui.add_space(ITEM_GAP);
                    ui.label(count_spec.job(count));
                }
                ui.add_space(ITEM_GAP + WORDS_PAD);
                if button.show(ui).clicked() {
                    asked.push(match measure {
                        MeasureView::Offered => SandboxCommand::MeasureMining {
                            near: view
                                .map_window
                                .to_map(ctx.viewport_rect(), map_field(ctx).center()),
                        },
                        MeasureView::Running { .. } => SandboxCommand::StopMeasuring,
                    });
                }
            });
        })
    });
    shown.inner
}
