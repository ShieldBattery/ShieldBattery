//! The Reference tool: the reference run of the scenario being made, recorded by playing it as it
//! should be played, and the moments of coaching along it.
//!
//! A strip under the bar holds the run: Record while there is none, and once there is, its time
//! with the moments as diamonds along it to play, pause and scrub over, and the way to add a moment
//! where the run is or to record it again. The run is looked over in a session opened on the edited
//! position (see [`SessionView::preview`]), which ends as the tool is put away. The inspector edits
//! the moment picked: its caption, how long its hint stays up, and its marks, placed by clicking the
//! map (a move's start and end, the units to ring, a path's points) or typed (a key prompt).
//!
//! Marks are drawn in the coaching's amber, as a player sees them; the handles of what is being
//! placed in the sandbox's authoring blue.

use egui::{
    Area, Context, Frame, Id, LayerId, Margin, Order, Pos2, Rect, Sense, Shape, Stroke, StrokeKind,
    Ui, pos2, vec2,
};

use super::authoring::{icon_button, unavailable, warning};
use super::icons::{Icon, paint_icon};
use super::inspector::{CHIP_ROW, chip_rows, choice_chip, note, section, text_field};
use super::map::console_top;
use super::scenario_play::{INK, clock_of_frames, paint_marks};
use super::{
    BarPlaces, DraftMomentView, EDGE_GAP, MarkView, Mode, NewMark, PANEL_SHADOW, SandboxCommand,
    SandboxView, ScenarioEdit, ScenarioMode, SessionCommand, SessionView, hint, inspector,
    play_pause_button, row, speed_stepper,
};
use crate::colors::{BLUE60, BLUE80, BLUE99};
use crate::kit::text::{self, BodyWeight};
use crate::kit::{theme, widgets};
use crate::tr;

/// The key that records the reference run, and stops recording it.
pub const RECORD_KEY: &str = "R";
/// The key that adds a moment where the run is.
pub const MOMENT_KEY: &str = "M";

/// The most moments a scenario can have, and marks a moment can have.
const MAX_MOMENTS: usize = 64;
const MAX_MARKS: usize = 8;
/// The longest a caption, and a key prompt, can be, in characters typed.
const MAX_CAPTION: usize = 120;
const MAX_KEY_TEXT: usize = 24;
/// The most points a path can go through.
const MAX_PATH_POINTS: usize = 32;
/// The step and range of a moment's window, in frames.
const WINDOW_STEP: u32 = 12;
const MAX_WINDOW: u32 = 24 * 60;

/// The height of the strip's row, and its track's bar.
pub(super) const HEIGHT: f32 = 32.0;
pub(super) const BAR: f32 = 4.0;
/// A moment's diamond, corner to corner, and how far from it a press still lands on it.
pub(super) const DIAMOND: f32 = 11.0;
pub(super) const MOMENT_REACH: f32 = 8.0;
/// The widest the strip gets.
const MAX_WIDTH: f32 = 980.0;

/// A mark being placed on the map.
#[derive(Clone, Debug, PartialEq)]
enum Arming {
    /// A move: its start once clicked, then its end.
    Move { from: Option<Pos2> },
    /// Rings: each unit clicked is ringed, or its ring taken off.
    Ring,
    /// A path: the points clicked so far.
    Path { points: Vec<Pos2> },
    /// A key prompt, typed in the inspector.
    Key,
}

/// What the Reference tool keeps of its own.
#[derive(Default)]
pub(super) struct ReferenceUi {
    /// The moment picked, by index.
    moment: Option<usize>,
    /// A moment asked for on this frame of the run, to be picked once it is there.
    picking_frame: Option<u32>,
    arming: Option<Arming>,
    /// The caption being typed, for the moment at this index.
    caption: Option<(usize, String)>,
    key_text: String,
    /// Whether Record asks first whether to replace the run there is.
    confirming_replace: bool,
    /// Whether the session that looks over the run has been asked for.
    preview_asked: bool,
}

impl ReferenceUi {
    /// Lets go of what a tool or mode change ends.
    pub(super) fn reset(&mut self) {
        self.arming = None;
        self.caption = None;
        self.confirming_replace = false;
        self.preview_asked = false;
    }

    /// Lets go of whatever `Esc` lets go of first: a mark being placed, the question of replacing
    /// the run, then the moment picked.
    pub(super) fn escape(&mut self) -> bool {
        if self.arming.take().is_some() {
            return true;
        }
        if std::mem::take(&mut self.confirming_replace) {
            return true;
        }
        self.moment.take().is_some()
    }

    /// Keeps the moment picked one the scenario has, picking one asked for once it is there.
    pub(super) fn remember(&mut self, view: &SandboxView) {
        let Some(draft) = &view.scenario_draft else {
            return;
        };
        if let Some(frame) = self.picking_frame
            && let Some(index) = draft.moments.iter().rposition(|x| x.frame == frame)
        {
            self.picking_frame = None;
            self.pick(Some(index));
        }
        if self.moment.is_some_and(|x| x >= draft.moments.len()) {
            self.pick(None);
        }
        if draft.reference_frames.is_none() || draft.recording {
            self.preview_asked = false;
        }
    }

    #[cfg(test)]
    pub(super) fn pick_for_test(&mut self, moment: usize) {
        self.pick(Some(moment));
    }

    fn pick(&mut self, moment: Option<usize>) {
        if self.moment != moment {
            self.moment = moment;
            self.arming = None;
            self.caption = None;
        }
    }

    /// What the tool asks of the game this frame beyond the person's clicks: the session that
    /// looks over the run, opened once there is a run to look over.
    pub(super) fn wanted(&mut self, view: &SandboxView) -> Option<SandboxCommand> {
        let draft = view.scenario_draft.as_ref()?;
        let want = view.mode == Mode::Edit
            && view.session.is_none()
            && draft.reference_frames.is_some()
            && !draft.recording;
        if want && !self.preview_asked {
            self.preview_asked = true;
            return Some(SandboxCommand::Session(SessionCommand::Preview));
        }
        None
    }

    /// Carries out a key of the tool's, returning what it asks for, or `None` for a key it doesn't
    /// take. `preview` is the session looking over the run, if it is open.
    pub(super) fn key(
        &mut self,
        key: egui::Key,
        modifiers: egui::Modifiers,
        view: &SandboxView,
        preview: Option<&SessionView>,
    ) -> Option<Vec<SandboxCommand>> {
        let draft = view.scenario_draft.as_ref()?;
        let plain = modifiers.is_none();
        match key {
            egui::Key::R if modifiers.alt && !modifiers.ctrl && !modifiers.shift => {
                if draft.recording {
                    return Some(vec![SandboxCommand::SetMode(Mode::Edit)]);
                }
                if !draft.can_record {
                    return Some(Vec::new());
                }
                if draft.reference_frames.is_some() {
                    self.confirming_replace = true;
                    return Some(Vec::new());
                }
                Some(record(preview.is_some()))
            }
            _ if preview.is_none() => None,
            egui::Key::Space if plain => Some(vec![SandboxCommand::SetPaused(!view.paused)]),
            egui::Key::M if plain => {
                let session = preview?;
                Some(self.add_moment(draft, session).into_iter().collect())
            }
            egui::Key::Enter if plain => match self.arming.take() {
                Some(Arming::Path { points }) => {
                    Some(self.finish_path(points).into_iter().collect())
                }
                other => {
                    self.arming = other;
                    None
                }
            },
            egui::Key::Delete if plain => {
                let moment = self.moment.take()?;
                Some(vec![edit(ScenarioEdit::RemoveMoment(moment))])
            }
            egui::Key::Minus => Some(vec![SandboxCommand::SetSpeed(view.speed.saturating_sub(1))]),
            egui::Key::Plus | egui::Key::Equals => Some(vec![SandboxCommand::SetSpeed(
                (view.speed + 1).min(super::SPEED_LABELS.len() - 1),
            )]),
            _ => None,
        }
    }

    /// Asks for a moment where the run is, to be picked once it is there.
    fn add_moment(
        &mut self,
        draft: &super::ScenarioDraftView,
        session: &SessionView,
    ) -> Option<SandboxCommand> {
        if draft.moments.len() >= MAX_MOMENTS {
            return None;
        }
        self.picking_frame = Some(session.run_frame);
        Some(edit(ScenarioEdit::AddMoment {
            frame: session.run_frame,
        }))
    }

    fn finish_path(&mut self, points: Vec<Pos2>) -> Option<SandboxCommand> {
        let moment = self.moment?;
        (points.len() >= 2).then(|| {
            edit(ScenarioEdit::AddMark {
                moment,
                mark: NewMark::Path { points },
            })
        })
    }
}

fn edit(edit: ScenarioEdit) -> SandboxCommand {
    SandboxCommand::EditScenario(edit)
}

/// What Record asks for: the run looked over is left first, back to the edited position it is
/// recorded from.
fn record(previewing: bool) -> Vec<SandboxCommand> {
    let mut asked = Vec::new();
    if previewing {
        asked.push(SandboxCommand::Session(SessionCommand::Leave));
    }
    asked.push(SandboxCommand::Record);
    asked
}

/// Draws the strip under the bar, returning where it is.
pub(super) fn strip(
    ctx: &Context,
    state: &mut ReferenceUi,
    view: &SandboxView,
    preview: Option<&SessionView>,
    bar: &BarPlaces,
    asked: &mut Vec<SandboxCommand>,
) -> Option<Rect> {
    let draft = view.scenario_draft.as_ref()?;
    Some(strip_panel(
        ctx,
        "sb_sandbox_reference_strip",
        bar,
        |ui, width| {
            if draft.recording {
                recording(ui, view, draft, asked);
            } else if let Some(session) = preview.filter(|x| x.mode != ScenarioMode::Opening) {
                transport(ui, state, view, draft, session, width, asked);
            } else if draft.reference_frames.is_some() {
                note_line(ui, &tr!("sandbox.referenceOpening", "Opening the run…"));
            } else {
                no_run(ui, draft, asked);
            }
        },
    ))
}

/// A panel under the bar holding one row of a strip's controls, as wide as the room beside the
/// inspector allows: `add` lays out the row, given how wide it is. Returns where the panel is.
pub(super) fn strip_panel(
    ctx: &Context,
    id: &str,
    bar: &BarPlaces,
    add: impl FnOnce(&mut Ui, f32),
) -> Rect {
    let screen = ctx.viewport_rect();
    let room = inspector::place(screen).0.x - EDGE_GAP - bar.bar.left();
    let width = bar.bar.width().max(MAX_WIDTH).min(room);
    Area::new(Id::new(id))
        .order(Order::Middle)
        .constrain(false)
        .fixed_pos(pos2(bar.bar.left(), bar.bar.bottom() + 4.0))
        .show(ctx, |ui| {
            let corner_radius = theme::radius(theme::RADIUS_PANEL);
            let frame = Frame::NONE
                .fill(theme::TIER0_FILL)
                .corner_radius(corner_radius)
                .shadow(PANEL_SHADOW)
                .inner_margin(Margin::symmetric(10, 5))
                .show(ui, |ui| {
                    ui.set_width(width - 20.0);
                    row(ui, HEIGHT, |ui| {
                        ui.spacing_mut().item_spacing = vec2(8.0, 0.0);
                        add(ui, width - 20.0);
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

/// A line of quiet text in the strip.
fn note_line(ui: &mut Ui, line: &str) {
    ui.label(
        text::body(13.0, BodyWeight::Regular)
            .with_color(theme::TEXT_SECONDARY)
            .job(line),
    );
}

/// A button of the strip, named, with a glyph.
fn strip_button(
    ui: &mut Ui,
    icon: Icon,
    label: &str,
    primary: bool,
    enabled: bool,
) -> egui::Response {
    let spec = text::button_label(13.0).with_letter_spacing(1.2);
    let galley = spec.galley(ui, label);
    let size = vec2(galley.size().x + 44.0, 30.0);
    let plate = match primary {
        true => widgets::ButtonPlate::primary(),
        false => widgets::ButtonPlate::standard(),
    };
    let response = ui
        .add_enabled_ui(enabled, |ui| {
            widgets::plate_button_aligned(ui, &spec, label, size, plate, egui::Align::Max, 12.0)
        })
        .inner;
    let color = match enabled {
        true => theme::TEXT_PRIMARY,
        false => theme::alpha(theme::TEXT_PRIMARY, theme::DISABLED_OPACITY),
    };
    paint_icon(
        ui.painter(),
        pos2(response.rect.left() + 18.0, response.rect.center().y),
        16.0,
        icon,
        color,
    );
    response
}

/// The strip with no run yet: Record, and what it does or why it can't.
fn no_run(ui: &mut Ui, draft: &super::ScenarioDraftView, asked: &mut Vec<SandboxCommand>) {
    let label = tr!("sandbox.referenceRecord", "Record");
    let button = strip_button(ui, Icon::Record, &label, true, draft.can_record);
    let why = match draft.can_record {
        true => tr!(
            "sandbox.referenceRecordNote",
            "Plays from the edited position. Play your side as it should be played, then Stop."
        ),
        false => tr!(
            "sandbox.referenceRecordUnavailable",
            "Save the scenario and open it again to record a reference run."
        ),
    };
    hint(ui, &button, &label, Some(&why), &["Alt", RECORD_KEY]);
    if button.clicked() {
        asked.extend(record(false));
    }
    note_line(ui, &why);
}

/// The strip while the run is recorded: how long it is so far, who is recorded, and Stop.
fn recording(
    ui: &mut Ui,
    view: &SandboxView,
    draft: &super::ScenarioDraftView,
    asked: &mut Vec<SandboxCommand>,
) {
    let label = tr!("sandbox.referenceStop", "Stop");
    let stop = strip_button(ui, Icon::Stop, &label, true, true);
    hint(
        ui,
        &stop,
        &label,
        Some(&tr!(
            "sandbox.referenceStopNote",
            "Keeps what was played as the reference run, back at the edited position."
        )),
        &["Alt", RECORD_KEY],
    );
    if stop.clicked() {
        asked.push(SandboxCommand::SetMode(Mode::Edit));
    }
    let (dot, _) = ui.allocate_exact_size(vec2(12.0, HEIGHT), Sense::hover());
    ui.painter()
        .circle_filled(dot.center(), 5.0, theme::TEXT_NEGATIVE);
    ui.label(text::numeral(15.0).job(&clock_of_frames(draft.recording_frames.unwrap_or(0))));
    note_line(ui, &recorded_line(view, draft));
}

/// Who the take being recorded records: the person, and each side given orders in it, by its race
/// where it has one.
pub(super) fn recorded_line(view: &SandboxView, draft: &super::ScenarioDraftView) -> String {
    let mut who = vec![tr!("sandbox.referenceRecordingYou", "You")];
    for side in &draft.recording_sides {
        let player = view.players.iter().find(|x| x.id == side.player);
        let name = match player {
            Some(player) => match player.race {
                Some(race) => race.label(),
                None => player.name.clone(),
            },
            None => continue,
        };
        who.push(match side.replacing {
            true => tr!(
                "sandbox.referenceRecordingReplacing",
                "{{side}} (replacing)",
                side = name
            ),
            false => name,
        });
    }
    let who = who.join(", ");
    let others = view.players.iter().any(|x| !x.you);
    match others && draft.recording_sides.is_empty() {
        true => tr!(
            "sandbox.referenceRecordingOthers",
            "Recording · {{who}} · Click another side's units to command it",
            who = who
        ),
        false => tr!(
            "sandbox.referenceRecordingWho",
            "Recording · {{who}}",
            who = who
        ),
    }
}

/// The strip over a run looked over: play and pause, the time and the track with the moments
/// along it, the speed, and the ways to add a moment and to record the run again.
fn transport(
    ui: &mut Ui,
    state: &mut ReferenceUi,
    view: &SandboxView,
    draft: &super::ScenarioDraftView,
    session: &SessionView,
    width: f32,
    asked: &mut Vec<SandboxCommand>,
) {
    let start = ui.cursor().left();
    let at_end = session
        .run_frames
        .is_some_and(|frames| session.run_frame >= frames);
    let play = play_pause_button(ui, view.paused, vec2(38.0, 30.0));
    let play_title = match view.paused {
        true => tr!("sandbox.resume", "Resume"),
        false => tr!("sandbox.pause", "Pause"),
    };
    hint(ui, &play, &play_title, None, &["Space"]);
    if play.clicked() {
        match view.paused && at_end {
            true => asked.push(SandboxCommand::Session(SessionCommand::Seek(0))),
            false => asked.push(SandboxCommand::SetPaused(!view.paused)),
        }
    }
    let frames = session.run_frames.unwrap_or(session.run_frame).max(1);
    let time_spec = text::numeral(14.0);
    ui.label(time_spec.job(&clock_of_frames(session.run_frame)));

    // The track takes what the controls after it leave.
    let after = match state.confirming_replace {
        true => 330.0,
        false => 330.0 + 8.0,
    };
    let track_width = (width - (ui.cursor().left() - start) - after - 50.0).max(120.0);
    if let Some(aim) = track(ui, state, draft, session, frames, track_width) {
        match aim {
            Aim::Moment(index) => {
                state.pick(Some(index));
                asked.push(SandboxCommand::Session(SessionCommand::Seek(
                    draft.moments[index].frame,
                )));
            }
            Aim::Frame(frame) => asked.push(SandboxCommand::Session(SessionCommand::Seek(frame))),
        }
    }
    ui.label(
        time_spec
            .clone()
            .with_color(theme::TEXT_DIM)
            .job(&clock_of_frames(frames)),
    );
    if state.confirming_replace {
        note_line(
            ui,
            &tr!("sandbox.referenceReplaceAsk", "Replace the reference run?"),
        );
        let replace = strip_button(
            ui,
            Icon::Record,
            &tr!("sandbox.referenceReplace", "Replace"),
            true,
            true,
        );
        let keep = strip_button(
            ui,
            Icon::Close,
            &tr!("sandbox.referenceKeep", "Keep"),
            false,
            true,
        );
        if replace.clicked() {
            state.confirming_replace = false;
            asked.extend(record(true));
        }
        if keep.clicked() {
            state.confirming_replace = false;
        }
        return;
    }
    if let Some(speed) = speed_stepper(ui, view) {
        asked.push(SandboxCommand::SetSpeed(speed));
    }
    let add_label = tr!("sandbox.referenceAddMoment", "Add moment");
    let full = draft.moments.len() >= MAX_MOMENTS;
    let add = strip_button(ui, Icon::AddMoment, &add_label, false, !full);
    let add_note = match full {
        true => tr!(
            "sandbox.referenceMomentsFull",
            "A scenario has at most 64 moments."
        ),
        false => tr!(
            "sandbox.referenceAddMomentNote",
            "A moment of coaching where the run is: a caption and marks on the map."
        ),
    };
    hint(ui, &add, &add_label, Some(&add_note), &[MOMENT_KEY]);
    if add.clicked()
        && let Some(command) = state.add_moment(draft, session)
    {
        asked.push(command);
    }
    let again_label = tr!("sandbox.referenceRecordAgain", "Record again");
    let again = icon_button(ui, Icon::Record, 30.0, draft.can_record);
    hint(
        ui,
        &again,
        &again_label,
        Some(&tr!(
            "sandbox.referenceRecordAgainNote",
            "Replaces the reference run. The moments stay where they are."
        )),
        &["Alt", RECORD_KEY],
    );
    if again.clicked() {
        state.confirming_replace = true;
    }
}

/// What a press on the track is aimed at.
#[derive(Copy, Clone, PartialEq, Debug)]
enum Aim {
    Moment(usize),
    Frame(u32),
}

/// The track: the run's frames from left to right, the moments as diamonds on it, the one picked
/// lit. Returns what a press asked for.
fn track(
    ui: &mut Ui,
    state: &ReferenceUi,
    draft: &super::ScenarioDraftView,
    session: &SessionView,
    frames: u32,
    width: f32,
) -> Option<Aim> {
    let (rect, response) = ui.allocate_exact_size(vec2(width, HEIGHT), Sense::click_and_drag());
    let x_of = |frame: u32| rect.left() + rect.width() * (frame.min(frames) as f32 / frames as f32);
    let frame_at = |x: f32| {
        (((x - rect.left()) / rect.width()).clamp(0.0, 1.0) * frames as f32).round() as u32
    };
    let painter = ui.painter();
    let mid = rect.center().y + 3.0;
    let bar = Rect::from_min_max(
        pos2(rect.left(), mid - BAR * 0.5),
        pos2(rect.right(), mid + BAR * 0.5),
    );
    painter.rect_filled(bar, BAR * 0.5, theme::alpha(BLUE80, 0.18));
    let played = Rect::from_min_max(bar.min, pos2(x_of(session.run_frame), bar.max.y));
    painter.rect_filled(played, BAR * 0.5, theme::alpha(BLUE80, 0.6));
    for (index, moment) in draft.moments.iter().enumerate() {
        let fill = match state.moment == Some(index) {
            true => BLUE80,
            false => INK,
        };
        paint_diamond(painter, pos2(x_of(moment.frame), mid - 9.0), DIAMOND, fill);
    }
    let head = x_of(session.run_frame);
    painter.line_segment(
        [
            pos2(head, rect.top() + 4.0),
            pos2(head, rect.bottom() - 2.0),
        ],
        Stroke::new(2.0, BLUE99),
    );
    if let Some(pointer) = response.hover_pos() {
        let near = draft
            .moments
            .iter()
            .position(|x| (x_of(x.frame) - pointer.x).abs() <= MOMENT_REACH);
        let text = match near {
            Some(index) => {
                let moment = &draft.moments[index];
                let caption = moment
                    .caption
                    .clone()
                    .unwrap_or_else(|| tr!("sandbox.momentNoCaption", "No caption"));
                format!("{} · {caption}", clock_of_frames(moment.frame))
            }
            None => clock_of_frames(frame_at(pointer.x)),
        };
        response.clone().on_hover_text_at_pointer(text);
    }
    if response.clicked() || response.drag_stopped() {
        let pointer = response.interact_pointer_pos()?;
        if response.clicked()
            && let Some(index) = draft
                .moments
                .iter()
                .position(|x| (x_of(x.frame) - pointer.x).abs() <= MOMENT_REACH)
        {
            return Some(Aim::Moment(index));
        }
        return Some(Aim::Frame(frame_at(pointer.x)));
    }
    None
}

/// A diamond on a strip's track at `center`, `size` corner to corner.
pub(super) fn paint_diamond(painter: &egui::Painter, center: Pos2, size: f32, fill: egui::Color32) {
    let half = size * 0.5;
    painter.add(Shape::convex_polygon(
        vec![
            center + vec2(0.0, -half),
            center + vec2(half, 0.0),
            center + vec2(0.0, half),
            center + vec2(-half, 0.0),
        ],
        fill,
        Stroke::new(1.0, theme::alpha(egui::Color32::BLACK, 0.5)),
    ));
}

/// The Reference tool's inspector: the run, the moments along it, and the moment picked.
pub(super) fn inspector(
    ui: &mut Ui,
    state: &mut ReferenceUi,
    view: &SandboxView,
    preview: Option<&SessionView>,
    asked: &mut Vec<SandboxCommand>,
) {
    let Some(draft) = &view.scenario_draft else {
        unavailable(ui);
        return;
    };
    if let Some(stale) = draft.stale_reference() {
        warning(ui, &stale);
    }
    let Some(frames) = draft.reference_frames else {
        section(ui, &tr!("sandbox.referenceRun", "Reference run"));
        note(
            ui,
            &tr!(
                "sandbox.referenceExplain",
                "The reference run shows how the scenario is played. Players watch it, and compare \
                 their attempts with it. Record it, then add moments of coaching along it."
            ),
        );
        if !draft.can_record {
            note(
                ui,
                &tr!(
                    "sandbox.referenceRecordUnavailable",
                    "Save the scenario and open it again to record a reference run."
                ),
            );
        }
        return;
    };
    match state
        .moment
        .and_then(|x| draft.moments.get(x).map(|m| (x, m)))
    {
        Some((index, moment)) => moment_editor(ui, state, index, moment, preview, asked),
        None => {
            section(
                ui,
                &tr!(
                    "sandbox.referenceRunLength",
                    "Reference run · {{time}}",
                    time = clock_of_frames(frames)
                ),
            );
            if draft.moments.is_empty() {
                note(
                    ui,
                    &tr!(
                        "sandbox.referenceNoMoments",
                        "No moments yet. Play or scrub the run to where coaching helps, then Add \
                         moment."
                    ),
                );
            }
            for (index, moment) in draft.moments.iter().enumerate() {
                if moment_row(ui, index, moment).clicked() {
                    state.pick(Some(index));
                    asked.push(SandboxCommand::Session(SessionCommand::Seek(moment.frame)));
                }
            }
        }
    }
}

/// A row naming a moment by its time and caption, which picks it when clicked.
fn moment_row(ui: &mut Ui, index: usize, moment: &DraftMomentView) -> egui::Response {
    let (rect, _) = ui.allocate_exact_size(vec2(ui.available_width(), 32.0), Sense::hover());
    let response = ui.interact(
        rect,
        Id::new(("sb_reference_moment", index)),
        Sense::click(),
    );
    let corner_radius = theme::radius(theme::RADIUS_CHIP);
    ui.painter().add(Shape::rect_stroke(
        rect,
        corner_radius,
        Stroke::new(theme::HAIRLINE, theme::CHIP_STROKE),
        StrokeKind::Inside,
    ));
    widgets::state_overlay(ui, &response, rect, corner_radius);
    let time_spec = text::numeral(13.0).with_color(INK);
    let time = time_spec.galley(ui, &clock_of_frames(moment.frame));
    ui.painter().galley(
        pos2(rect.left() + 10.0, rect.center().y - time.size().y * 0.5),
        time,
        time_spec.color,
    );
    let caption = moment
        .caption
        .clone()
        .unwrap_or_else(|| tr!("sandbox.momentNoCaption", "No caption"));
    let spec = text::body(13.0, BodyWeight::Medium).with_color(match moment.caption {
        Some(_) => theme::TEXT_PRIMARY,
        None => theme::TEXT_DIM,
    });
    let x = rect.left() + 58.0;
    let galley = spec.layout(
        ui.ctx(),
        spec.job_truncated(&caption, rect.right() - 10.0 - x),
    );
    ui.painter().galley(
        pos2(x, rect.center().y - galley.size().y * 0.5),
        galley,
        spec.color,
    );
    response
}

/// The moment picked: its caption, its window, its marks and the ways to add more, and Delete.
fn moment_editor(
    ui: &mut Ui,
    state: &mut ReferenceUi,
    index: usize,
    moment: &DraftMomentView,
    preview: Option<&SessionView>,
    asked: &mut Vec<SandboxCommand>,
) {
    let mut edit = |change: ScenarioEdit| asked.push(SandboxCommand::EditScenario(change));
    row(ui, CHIP_ROW, |ui| {
        ui.spacing_mut().item_spacing.x = 6.0;
        let back = icon_button(ui, Icon::Back, CHIP_ROW, true);
        hint(
            ui,
            &back,
            &tr!("sandbox.momentsAll", "All moments"),
            None,
            &["Esc"],
        );
        if back.clicked() {
            state.pick(None);
        }
        ui.label(text::body(14.0, BodyWeight::Semibold).job(&tr!(
            "sandbox.momentAt",
            "Moment at {{time}}",
            time = clock_of_frames(moment.frame)
        )));
        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
            let delete = icon_button(ui, Icon::Delete, CHIP_ROW, true);
            hint(
                ui,
                &delete,
                &tr!("sandbox.momentDelete", "Delete moment"),
                None,
                &["Delete"],
            );
            if delete.clicked() {
                state.pick(None);
                edit(ScenarioEdit::RemoveMoment(index));
            }
        });
    });
    if state.moment != Some(index) {
        return;
    }

    section(ui, &tr!("sandbox.momentCaption", "Caption"));
    let mut typed = match &state.caption {
        Some((at, typed)) if *at == index => typed.clone(),
        _ => moment.caption.clone().unwrap_or_default(),
    };
    let field = text_field(
        ui,
        Id::new(("sb_reference_caption", index)),
        &mut typed,
        &tr!("sandbox.momentCaptionHint", "What to do here"),
        MAX_CAPTION,
    );
    if field.changed() || field.has_focus() {
        state.caption = Some((index, typed.clone()));
    }
    // What was typed is committed from the buffer, once: a pass run again in the same frame
    // sees the focus lost too, with the buffer already taken.
    if field.lost_focus()
        && let Some((at, typed)) = state.caption.take()
        && at == index
        && Some(typed.trim()) != moment.caption.as_deref()
    {
        edit(ScenarioEdit::SetMomentCaption {
            moment: index,
            caption: typed,
        });
    }

    section(ui, &tr!("sandbox.momentWindow", "Hint shows for"));
    let label = format!("{:.1} s", moment.window as f32 * 0.042);
    let delta = widgets::stepper(ui, &label, vec2(ui.available_width(), CHIP_ROW));
    if delta != 0 {
        let frames = match delta > 0 {
            true => moment.window + WINDOW_STEP,
            false => moment.window.saturating_sub(WINDOW_STEP),
        }
        .clamp(WINDOW_STEP, MAX_WINDOW);
        if frames != moment.window {
            edit(ScenarioEdit::SetMomentWindow {
                moment: index,
                frames,
            });
        }
    }

    section(ui, &tr!("sandbox.momentMarks", "Marks"));
    if moment.marks.is_empty() {
        note(
            ui,
            &tr!(
                "sandbox.momentNoMarks",
                "No marks: the caption shows alone."
            ),
        );
    }
    for (mark_index, mark) in moment.marks.iter().enumerate() {
        row(ui, CHIP_ROW, |ui| {
            ui.spacing_mut().item_spacing.x = 8.0;
            let (icon, label) = mark_label(mark);
            let (glyph, _) = ui.allocate_exact_size(vec2(18.0, CHIP_ROW), Sense::hover());
            paint_icon(ui.painter(), glyph.center(), 16.0, icon, INK);
            ui.label(text::body(13.0, BodyWeight::Medium).job(&label));
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                let remove = ui
                    .push_id(("sb_reference_mark_remove", mark_index), |ui| {
                        icon_button(ui, Icon::Delete, CHIP_ROW, true)
                    })
                    .inner;
                hint(
                    ui,
                    &remove,
                    &tr!("sandbox.markRemove", "Remove mark"),
                    None,
                    &[],
                );
                if remove.clicked() {
                    edit(ScenarioEdit::RemoveMark {
                        moment: index,
                        mark: mark_index,
                    });
                }
            });
        });
    }
    let full = moment.marks.len() >= MAX_MARKS;
    let can_place = preview.is_some() && !full;
    let kinds = [
        (
            Arming::Move { from: None },
            Icon::MarkMove,
            tr!("sandbox.markMove", "Move arrow"),
        ),
        (
            Arming::Ring,
            Icon::MarkRing,
            tr!("sandbox.markRing", "Ring units"),
        ),
        (
            Arming::Path { points: Vec::new() },
            Icon::MarkPath,
            tr!("sandbox.markPath", "Path"),
        ),
        (
            Arming::Key,
            Icon::MarkKey,
            tr!("sandbox.markKey", "Key prompt"),
        ),
    ];
    chip_rows(ui, kinds.len(), 2, |ui, kind_index, width| {
        let (arming, _, label) = &kinds[kind_index];
        let armed = state
            .arming
            .as_ref()
            .is_some_and(|x| std::mem::discriminant(x) == std::mem::discriminant(arming));
        let response = ui
            .add_enabled_ui(can_place, |ui| {
                choice_chip(
                    ui,
                    Id::new(("sb_reference_mark_kind", kind_index)),
                    label,
                    None,
                    armed,
                    width,
                )
            })
            .inner;
        if response.clicked() {
            state.arming = match armed {
                true => None,
                false => Some(arming.clone()),
            };
        }
    });
    if full {
        note(
            ui,
            &tr!("sandbox.marksFull", "A moment has at most 8 marks."),
        );
    }
    let how = match &state.arming {
        Some(Arming::Move { from: None }) => Some(tr!(
            "sandbox.markMoveFrom",
            "Click the map where the move starts."
        )),
        Some(Arming::Move { from: Some(_) }) => Some(tr!(
            "sandbox.markMoveTo",
            "Click the map where the move ends."
        )),
        Some(Arming::Ring) => Some(tr!(
            "sandbox.markRingHow",
            "Click units to ring them, and a ringed unit to take its ring off."
        )),
        Some(Arming::Path { points }) => Some(match points.len() {
            0 | 1 => tr!(
                "sandbox.markPathHow",
                "Click the map at each point of the path."
            ),
            _ => tr!(
                "sandbox.markPathEnd",
                "Click more points, or press Enter to end the path."
            ),
        }),
        Some(Arming::Key) | None => None,
    };
    if let Some(how) = how {
        note(ui, &how);
    }
    if state.arming == Some(Arming::Key) {
        row(ui, CHIP_ROW + 4.0, |ui| {
            ui.spacing_mut().item_spacing.x = 6.0;
            let width = ui.available_width() - 90.0;
            let field = ui
                .allocate_ui(vec2(width, CHIP_ROW + 4.0), |ui| {
                    text_field(
                        ui,
                        Id::new("sb_reference_key_text"),
                        &mut state.key_text,
                        &tr!("sandbox.markKeyHint", "Key to press, e.g. A"),
                        MAX_KEY_TEXT,
                    )
                })
                .inner;
            let entered =
                field.lost_focus() && ui.input(|input| input.key_pressed(egui::Key::Enter));
            let spec = text::button_label(13.0).with_letter_spacing(1.2);
            let add = widgets::plate_button(
                ui,
                &spec,
                &tr!("sandbox.markAdd", "Add"),
                vec2(84.0, CHIP_ROW + 4.0),
                widgets::ButtonPlate::primary(),
            );
            if (add.clicked() || entered) && !state.key_text.trim().is_empty() {
                edit(ScenarioEdit::AddMark {
                    moment: index,
                    mark: NewMark::Key {
                        text: std::mem::take(&mut state.key_text),
                    },
                });
                state.arming = None;
            }
        });
    }
}

/// The glyph and the words a mark is listed with.
fn mark_label(mark: &MarkView) -> (Icon, String) {
    match mark {
        MarkView::Move { .. } => (Icon::MarkMove, tr!("sandbox.markMove", "Move arrow")),
        MarkView::Ring { units } => (
            Icon::MarkRing,
            tr!(
                "sandbox.markRingCount",
                "Ring around {{count}} units",
                count = units.len()
            ),
        ),
        MarkView::Path { points } => (
            Icon::MarkPath,
            tr!(
                "sandbox.markPathCount",
                "Path through {{count}} points",
                count = points.len()
            ),
        ),
        MarkView::Key { text } => (
            Icon::MarkKey,
            tr!("sandbox.markKeyNamed", "Key prompt: {{key}}", key = text),
        ),
    }
}

/// Takes clicks on the map while a mark is being placed, and draws the marks of the moment picked
/// with what is being placed. Returns the part of the screen it takes presses on.
pub(super) fn map_layer(
    ctx: &Context,
    state: &mut ReferenceUi,
    view: &SandboxView,
    asked: &mut Vec<SandboxCommand>,
) -> Option<Rect> {
    let draft = view.scenario_draft.as_ref()?;
    let screen = ctx.viewport_rect();
    let world = Rect::from_min_max(screen.min, pos2(screen.right(), console_top(ctx, screen)));
    if let Some(moment) = state.moment.and_then(|x| draft.moments.get(x)) {
        let painter = ctx
            .layer_painter(LayerId::new(
                Order::Background,
                Id::new("sb_reference_marks"),
            ))
            .with_clip_rect(world);
        let shown = super::MomentView {
            frame: moment.frame,
            window: moment.window,
            caption: moment.caption.clone(),
            marks: moment.marks.clone(),
            up: true,
            hinted: true,
            result: None,
        };
        paint_marks(ctx, &painter, &shown, INK, 1.0);
        paint_handles(&painter, &moment.marks);
    }
    let moment = state.moment?;
    let arming = state.arming.clone()?;
    if arming == Arming::Key {
        return None;
    }
    let mut taken = None;
    Area::new(Id::new("sb_reference_field"))
        .order(Order::Background)
        .constrain(false)
        .fixed_pos(world.min)
        .show(ctx, |ui| {
            let response = ui.allocate_rect(world, Sense::click());
            taken = Some(world);
            let pointer = ctx.pointer_hover_pos().filter(|x| world.contains(*x));
            let painter = ui.painter();
            match &arming {
                Arming::Move { from } => {
                    if let (Some(from), Some(pointer)) = (from, pointer) {
                        painter.line_segment([*from, pointer], Stroke::new(2.0, BLUE80));
                    }
                    if let Some(from) = from {
                        handle(painter, *from);
                    }
                }
                Arming::Path { points } => {
                    let mut line = points.clone();
                    line.extend(pointer);
                    if line.len() >= 2 {
                        painter.add(Shape::line(line, Stroke::new(2.0, BLUE80)));
                    }
                    for &point in points {
                        handle(painter, point);
                    }
                }
                Arming::Ring | Arming::Key => (),
            }
            if let Some(pointer) = pointer {
                painter.circle_stroke(pointer, 6.0, Stroke::new(1.5, BLUE80));
            }
            if response.secondary_clicked() {
                state.arming = match arming.clone() {
                    Arming::Path { points } => {
                        asked.extend(state.finish_path(points));
                        None
                    }
                    _ => None,
                };
                return;
            }
            let Some(at) = response
                .clicked()
                .then(|| response.interact_pointer_pos())
                .flatten()
            else {
                return;
            };
            match arming.clone() {
                Arming::Move { from: None } => state.arming = Some(Arming::Move { from: Some(at) }),
                Arming::Move { from: Some(from) } => {
                    asked.push(edit(ScenarioEdit::AddMark {
                        moment,
                        mark: NewMark::Move { from, to: at },
                    }));
                    state.arming = None;
                }
                Arming::Ring => asked.push(edit(ScenarioEdit::ToggleRingAt { moment, at })),
                Arming::Path { mut points } => {
                    points.push(at);
                    match points.len() >= MAX_PATH_POINTS {
                        true => {
                            asked.extend(state.finish_path(points));
                            state.arming = None;
                        }
                        false => state.arming = Some(Arming::Path { points }),
                    }
                }
                Arming::Key => (),
            }
        });
    taken
}

/// The handles of a moment's marks: a dot in the authoring blue at each point placed.
fn paint_handles(painter: &egui::Painter, marks: &[MarkView]) {
    for mark in marks {
        match mark {
            MarkView::Move { from, to, .. } => {
                for point in from.iter().chain([to]) {
                    handle(painter, *point);
                }
            }
            MarkView::Path { points } => {
                for &point in points {
                    handle(painter, point);
                }
            }
            MarkView::Ring { .. } | MarkView::Key { .. } => (),
        }
    }
}

fn handle(painter: &egui::Painter, at: Pos2) {
    painter.circle_filled(at, 5.0, BLUE60);
    painter.circle_stroke(at, 5.0, Stroke::new(1.5, BLUE99));
}

/// The keys the strip shows for the tool as it stands.
pub(super) fn keys(
    state: &ReferenceUi,
    view: &SandboxView,
    preview: Option<&SessionView>,
) -> Vec<(Vec<&'static str>, String)> {
    let mut keys = Vec::new();
    let Some(draft) = &view.scenario_draft else {
        return keys;
    };
    if draft.recording {
        keys.push((
            vec!["Alt", RECORD_KEY],
            tr!("sandbox.referenceStop", "Stop"),
        ));
        return keys;
    }
    if preview.is_some() {
        keys.push((vec!["Space"], tr!("sandbox.keyPlayPause", "Play / pause")));
        keys.push((
            vec![MOMENT_KEY],
            tr!("sandbox.referenceAddMoment", "Add moment"),
        ));
        if matches!(state.arming, Some(Arming::Path { .. })) {
            keys.push((vec!["Enter"], tr!("sandbox.keyEndPath", "End path")));
        }
        if state.moment.is_some() {
            keys.push((vec!["Delete"], tr!("sandbox.momentDelete", "Delete moment")));
        }
    }
    if draft.can_record {
        let label = match draft.reference_frames {
            Some(_) => tr!("sandbox.referenceRecordAgain", "Record again"),
            None => tr!("sandbox.referenceRecord", "Record"),
        };
        keys.push((vec!["Alt", RECORD_KEY], label));
    }
    keys
}
