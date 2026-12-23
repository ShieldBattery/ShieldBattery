//! A scenario being played: opening on it, watching its reference run, trying it and reviewing an
//! attempt.
//!
//! One bar along the top, where the builder's stands, says which of these the person is in and
//! holds what that mode can do: a pill naming the mode in its color, the scenario's name, then
//! the mode's controls, and the way out at its end. Watching and reviewing hang a timeline under
//! it. The goals stand in one compact panel at the right edge, under the resource readout; the
//! opening and the result of an attempt are cards in the middle of the world, and the moment
//! watching holds on is a callout by its marks. A thin edge in the mode's color runs around the
//! world, cool while watching or reviewing and the person's commands go nowhere, blue while trying
//! and they play, and a strip above the console lists the keys the mode answers to. Nothing stands
//! on the console, the minimap or the command card.

mod cards;
mod coaching;
mod cut;
mod goals;
mod timeline;

pub use cut::handed_over_notice;

use egui::{
    Area, Color32, Context, Frame, Id, Key, LayerId, Margin, Modifiers, Order, Rect, Response,
    Sense, Shape, Stroke, StrokeKind, Ui, pos2, vec2,
};

pub(in crate::sandbox) use coaching::paint_marks;
pub(in crate::sandbox) use goals::goal_rule;

use super::icons::{Icon, paint_icon};
use super::{
    AttemptOutcome, BarLayout, Cheat, ChipSpec, HintsSetting, ITEM_GAP, PANEL_SHADOW, RunShown,
    SPEED_LABELS, SandboxCommand, SandboxView, ScenarioMode, SessionCommand, SessionView, chip,
    divider, hint, row, speed_stepper,
};
use crate::colors::{AMBER60, BLUE10, BLUE60, BLUE99, PURPLE70, PURPLE95};
use crate::kit::text::{self, BodyWeight};
use crate::kit::theme;
use crate::kit::widgets::{self, MenuSide};
use crate::playback_controls::play_pause_button;
use crate::tr;

/// The key that tries the scenario from its start: the opening's Try now, Skip while watching,
/// Try again while trying and after.
pub const TRY_KEY: &str = "F5";
/// The key that watches the reference run from its start.
pub const WATCH_KEY: &str = "F6";
/// The key that goes on: from a moment watching holds on, or from a result to reviewing it; and
/// while watching or reviewing, play and pause.
pub const CONTINUE_KEY: &str = "Space";
/// The key that rewinds the attempt being tried, again and again while it is held. A function key
/// the game leaves free, since every other key may be one the person plays with.
pub const REWIND_KEY: &str = "F7";
/// The key that turns from the attempt reviewed to the reference run, and back.
pub const FLIP_KEY: &str = "Tab";
/// The key that has the view follow the run watched or reviewed again, or stop following it.
pub const FOLLOW_KEY: &str = "F8";
/// The keys that slow down and speed up a run watched or reviewed.
const SPEED_KEYS: &str = "−/+";

/// How many repeats of the held rewind key make one more rewind: the key repeats far faster than
/// anyone can follow five seconds of the game going back.
const REWIND_REPEATS: u32 = 6;

/// The coach's ink.
pub(in crate::sandbox) const INK: Color32 = AMBER60;

/// The color of the modes the person watches in, their commands going nowhere.
const PASSIVE: Color32 = PURPLE70;
/// The color of the mode the person plays in.
const ACTIVE: Color32 = BLUE60;

/// The color `mode` is marked in, or `None` for the opening, which is neither.
fn mode_tint(mode: ScenarioMode) -> Option<Color32> {
    match mode {
        ScenarioMode::Watch | ScenarioMode::Review => Some(PASSIVE),
        ScenarioMode::Try => Some(ACTIVE),
        ScenarioMode::Opening => None,
    }
}

/// `seconds` as minutes and seconds.
pub(super) fn clock(seconds: f32) -> String {
    let whole = seconds.max(0.0) as u32;
    format!("{}:{:02}", whole / 60, whole % 60)
}

/// How many seconds of game time `frames` are, at 42 ms a frame.
fn seconds(frames: u32) -> f32 {
    frames as f32 * 0.042
}

/// `frames` of game time as minutes and seconds.
pub(in crate::sandbox) fn clock_of_frames(frames: u32) -> String {
    clock(seconds(frames))
}

/// What the keys act on, as the last frame left the scenario.
#[derive(Copy, Clone, Debug)]
struct Memo {
    mode: ScenarioMode,
    from_builder: bool,
    has_reference: bool,
    held: bool,
    paused: bool,
    at_end: bool,
    result_up: bool,
    can_rewind: bool,
    speed: usize,
    can_change_speed: bool,
    attempts: u32,
    undecided: bool,
    follow: Option<bool>,
}

/// What the controls of a played scenario keep of their own across frames.
#[derive(Default)]
pub(super) struct PlayUi {
    /// The attempt whose result was put away to review it, by its number.
    result_seen: Option<u32>,
    hints_menu_open: bool,
    /// How many times the held rewind key has repeated since it last rewound.
    rewind_repeats: u32,
    /// The mode whose bar ran past its band, and how far it is squeezed for that.
    squeezed: Option<((ScenarioMode, bool), Squeeze)>,
    memo: Option<Memo>,
}

/// Whether the attempt just ended has its result up: one that passed or failed, while its last
/// frame is shown, until the person moves on from it. One stopped has its result up only in a
/// scenario taken from a replay, which has no goals to pass or fail and whose result card holds the
/// only way to save it, swap sides or change its opponent.
fn result_up(session: &SessionView, seen: Option<u32>) -> bool {
    session.mode == ScenarioMode::Review
        && session.shown == Some(RunShown::Attempt)
        && seen != Some(session.attempts)
        && session.attempt_ended.as_ref().is_some_and(|x| {
            (x.outcome != AttemptOutcome::Stopped || session.cut.is_some())
                && session.run_frame >= x.frame
        })
}

/// Whether the run shown is still undecided at the frame shown, so an attempt can be tried on from
/// it: one taken on past where the run passed or failed would end as it starts.
fn undecided_here(session: &SessionView) -> bool {
    let ended = match session.shown {
        Some(RunShown::Attempt) => session.attempt_ended.as_ref(),
        Some(RunShown::Reference) => session.reference_ended.as_ref(),
        None => None,
    };
    ended.is_none_or(|x| x.outcome == AttemptOutcome::Stopped || session.run_frame < x.frame)
}

/// What reviewing the attempt from its result asks for: its run played from the start.
fn review_from_start() -> Vec<SandboxCommand> {
    vec![
        SandboxCommand::Session(SessionCommand::Seek(0)),
        SandboxCommand::SetPaused(false),
    ]
}

/// Whether the run shown has played to its end.
fn at_end(session: &SessionView) -> bool {
    session
        .run_frames
        .is_some_and(|frames| session.run_frame >= frames)
}

impl PlayUi {
    /// Notes what the keys between this frame and the next act on.
    pub(super) fn remember(&mut self, view: &SandboxView) {
        self.memo = view.session.as_ref().map(|session| Memo {
            mode: session.mode,
            from_builder: session.from_builder,
            has_reference: session.has_reference,
            held: session.held_at.is_some(),
            paused: view.paused,
            at_end: at_end(session),
            result_up: result_up(session, self.result_seen),
            can_rewind: session.can_rewind,
            speed: view.speed,
            can_change_speed: view.can_change_speed,
            attempts: session.attempts,
            undecided: undecided_here(session),
            follow: session.follow,
        });
        if view
            .session
            .as_ref()
            .is_none_or(|x| x.mode != ScenarioMode::Try)
        {
            self.hints_menu_open = false;
        }
    }

    /// Whether a scenario is being played.
    pub(super) fn is_on(&self) -> bool {
        self.memo.is_some()
    }

    /// Notes that the person moved on from the result up, by asking for anything at all.
    pub(super) fn note_asked(&mut self) {
        if self.memo.is_some_and(|x| x.result_up) {
            self.dismiss_result();
        }
    }

    /// What `key` pressed asks of the scenario in the mode it is in, or `None` for a key the mode
    /// leaves to the game. An empty list is a key taken that asks the game for nothing.
    pub(super) fn key(&mut self, key: Key, modifiers: Modifiers) -> Option<Vec<SandboxCommand>> {
        let memo = self.memo?;
        let session = |command| vec![SandboxCommand::Session(command)];
        let plain = modifiers.is_none();
        let watching_or_reviewing = matches!(memo.mode, ScenarioMode::Watch | ScenarioMode::Review);
        Some(match key {
            Key::F5
                if modifiers.shift_only()
                    && memo.mode == ScenarioMode::Review
                    && !memo.result_up =>
            {
                match memo.undecided {
                    true => session(SessionCommand::TryFromHere),
                    false => Vec::new(),
                }
            }
            Key::F5 if plain => session(SessionCommand::Try),
            Key::F6 if plain && memo.has_reference && memo.mode != ScenarioMode::Try => {
                session(SessionCommand::Watch)
            }
            Key::Space if plain && memo.result_up => {
                self.dismiss_result();
                review_from_start()
            }
            Key::Space if plain && memo.mode == ScenarioMode::Watch && memo.held => {
                session(SessionCommand::Continue)
            }
            Key::Space if plain && watching_or_reviewing => {
                play_or_pause(memo.mode, memo.paused, memo.at_end)
            }
            Key::F7 if plain && memo.mode == ScenarioMode::Try => {
                self.rewind_repeats = 0;
                match memo.can_rewind {
                    true => session(SessionCommand::Rewind),
                    false => Vec::new(),
                }
            }
            Key::Tab
                if plain
                    && memo.mode == ScenarioMode::Review
                    && memo.has_reference
                    && !memo.result_up =>
            {
                session(SessionCommand::Flip)
            }
            Key::F8 if plain && watching_or_reviewing => match memo.follow {
                Some(on) => session(SessionCommand::Follow(!on)),
                None => Vec::new(),
            },
            Key::Minus if watching_or_reviewing && memo.can_change_speed => {
                vec![SandboxCommand::SetSpeed(memo.speed.saturating_sub(1))]
            }
            Key::Plus | Key::Equals if watching_or_reviewing && memo.can_change_speed => {
                vec![SandboxCommand::SetSpeed(
                    (memo.speed + 1).min(SPEED_LABELS.len() - 1),
                )]
            }
            _ => return None,
        })
    }

    /// What a repeat of `key`, held, asks for: rewinding on while the rewind key is held.
    pub(super) fn key_repeated(&mut self, key: Key) -> Vec<SandboxCommand> {
        let Some(memo) = self.memo else {
            return Vec::new();
        };
        if key != Key::F7 || memo.mode != ScenarioMode::Try || !memo.can_rewind {
            return Vec::new();
        }
        self.rewind_repeats += 1;
        if self.rewind_repeats < REWIND_REPEATS {
            return Vec::new();
        }
        self.rewind_repeats = 0;
        vec![SandboxCommand::Session(SessionCommand::Rewind)]
    }

    /// Puts away the result of the attempt just ended, to review it.
    fn dismiss_result(&mut self) {
        if let Some(memo) = self.memo.as_mut() {
            memo.result_up = false;
            self.result_seen = Some(memo.attempts);
        }
    }

    /// Lets go of what `Esc` lets go of first in a played scenario: the hints menu, then the
    /// result up, then a scenario played from the setup it is made on, back there. Returns what that
    /// asks for, or `None` when there was nothing.
    pub(super) fn escape(&mut self) -> Option<Vec<SandboxCommand>> {
        let memo = self.memo?;
        if std::mem::take(&mut self.hints_menu_open) {
            return Some(Vec::new());
        }
        if memo.result_up {
            self.dismiss_result();
            return Some(Vec::new());
        }
        memo.from_builder.then(|| vec![SandboxCommand::BackToSetup])
    }

    /// Whether the person may pause the scenario: while watching or reviewing.
    pub(super) fn can_pause(&self) -> bool {
        self.memo
            .is_some_and(|x| matches!(x.mode, ScenarioMode::Watch | ScenarioMode::Review))
    }
}

/// Play or pause the run watched or reviewed. A review paused at its end plays again from its
/// start; watching ended has its own card to go on from.
fn play_or_pause(mode: ScenarioMode, paused: bool, at_end: bool) -> Vec<SandboxCommand> {
    match (paused, at_end, mode) {
        (true, true, ScenarioMode::Review) => review_from_start(),
        (true, true, _) => Vec::new(),
        (paused, _, _) => vec![SandboxCommand::SetPaused(!paused)],
    }
}

/// What the person asked of the scenario this frame, and the screen rects its surfaces own.
#[derive(Default)]
pub(super) struct PlayOutcome {
    pub commands: Vec<SandboxCommand>,
    pub hit_rects: Vec<Rect>,
}

/// Draws a frame of the scenario being played: the mode's edge and the coaching under everything,
/// then the bar and its timeline, the goals, the card the mode stops on, and the strip of keys.
pub(super) fn frame(
    ctx: &Context,
    state: &mut PlayUi,
    view: &SandboxView,
    session: &SessionView,
    layout: &BarLayout,
) -> PlayOutcome {
    let mut out = PlayOutcome::default();
    let screen = ctx.viewport_rect();
    mode_edge(ctx, session.mode, screen);
    let shown = (session.mode, session.from_builder);
    let roomiest = match layout.compact {
        true => Squeeze::Glyphs,
        false => Squeeze::Named,
    };
    let squeeze = match state.squeezed {
        Some((of, squeeze)) if of == shown => squeeze.max(roomiest),
        _ => roomiest,
    };
    let bar = bar(
        ctx,
        state,
        view,
        session,
        layout,
        squeeze,
        &mut out.commands,
    );
    if bar.rect.right() > layout.band_end
        && let Some(tighter) = squeeze.tighter()
    {
        state.squeezed = Some((shown, tighter));
        ctx.request_repaint();
    }
    out.hit_rects.push(bar.rect);
    let mut top = bar.rect.bottom() + 12.0;
    let mut above = bar.rect;
    if matches!(session.mode, ScenarioMode::Watch | ScenarioMode::Review) {
        let (rect, sought) = timeline::draw(ctx, view, session, bar.rect);
        out.hit_rects.push(rect);
        top = rect.bottom() + 12.0;
        above = above.union(rect);
        if let Some(frame) = sought {
            out.commands
                .push(SandboxCommand::Session(SessionCommand::Seek(frame)));
        }
    }
    let result_up = result_up(session, state.result_seen);
    // A card in the middle of the world stops everything for a choice; the coaching would show
    // through it, and the strip of keys would run into it on a small screen, its buttons showing
    // their keys anyway.
    let card_up = match session.mode {
        ScenarioMode::Opening => true,
        ScenarioMode::Watch => session.held_at.is_none() && at_end(session) && view.paused,
        ScenarioMode::Review => result_up,
        ScenarioMode::Try => false,
    };
    let goals = goals::panel(ctx, session, screen, above);
    out.hit_rects.extend(goals);
    if !card_up {
        coaching::draw(ctx, session, screen, top, goals);
    }
    let world = coaching::world(screen);
    let mut room = Rect::from_min_max(pos2(world.left(), top), world.max);
    // On a screen too narrow for a card centered on it to keep off the goals panel, the cards are
    // centered in the room left of the panel instead.
    if let Some(goals) = goals
        && room.center().x + cards::WIDEST * 0.5 > goals.left() - CARD_GAP
    {
        room.set_right(goals.left() - CARD_GAP);
    }
    let mut dismissed = false;
    match session.mode {
        ScenarioMode::Opening => {
            let name = view.scenario_name();
            out.hit_rects
                .push(cards::opening(ctx, &name, session, room, &mut out.commands));
        }
        ScenarioMode::Watch => {
            if let Some(index) = session.held_at {
                out.hit_rects.extend(cards::held_moment(
                    ctx,
                    session,
                    index,
                    screen,
                    top,
                    goals,
                    &mut out.commands,
                ));
            } else if at_end(session) && view.paused {
                out.hit_rects
                    .push(cards::watch_end(ctx, room, &mut out.commands));
            }
        }
        ScenarioMode::Review if result_up => {
            if let Some(ended) = &session.attempt_ended {
                out.hit_rects.push(cards::result(
                    ctx,
                    session,
                    ended,
                    room,
                    &mut out.commands,
                    &mut dismissed,
                ));
            }
        }
        ScenarioMode::Review | ScenarioMode::Try => {}
    }
    if dismissed {
        state.dismiss_result();
    }
    if state.hints_menu_open
        && let Some(anchor) = bar.hints
    {
        let (rect, chosen, closed) = hints_menu(ctx, anchor, session.hints);
        out.hit_rects.push(rect);
        if let Some(hints) = chosen {
            out.commands
                .push(SandboxCommand::Session(SessionCommand::SetHints(hints)));
        }
        if chosen.is_some() || closed {
            state.hints_menu_open = false;
        }
    }
    if !card_up {
        key_strip(ctx, screen, &strip_keys(session, view));
    }
    out
}

/// Where the bar is, and the control the hints menu hangs off while trying.
struct BarPlaces {
    rect: Rect,
    hints: Option<Rect>,
}

/// The height of the bar's row.
const BAR_HEIGHT: f32 = 38.0;

/// How far the strip of keys stands above the console.
const KEY_STRIP_GAP: f32 = 10.0;

/// How tall the strip of keys is, its padding included.
const KEY_STRIP_HEIGHT: f32 = 32.0;

/// The strip of keys' padding above and below its row.
const KEY_STRIP_PAD: i8 = 5;

/// The least room between a card and the goals panel beside it.
const CARD_GAP: f32 = 12.0;

/// What a mode's bar goes without where it would run past its band.
#[derive(Copy, Clone, PartialEq, Eq, PartialOrd, Ord, Debug)]
enum Squeeze {
    /// Nothing.
    Named,
    /// The names of its controls.
    Glyphs,
    /// Those, the mode's and the scenario's.
    Bare,
}

impl Squeeze {
    fn tighter(self) -> Option<Squeeze> {
        match self {
            Squeeze::Named => Some(Squeeze::Glyphs),
            Squeeze::Glyphs => Some(Squeeze::Bare),
            Squeeze::Bare => None,
        }
    }
}

/// How wide the scenario's name may run on the bar.
const NAME_WIDTH: f32 = 220.0;
const NAME_WIDTH_COMPACT: f32 = 96.0;

/// The bar along the top: the mode, the scenario's name, the mode's controls, and the way out.
fn bar(
    ctx: &Context,
    state: &mut PlayUi,
    view: &SandboxView,
    session: &SessionView,
    layout: &BarLayout,
    squeeze: Squeeze,
    asked: &mut Vec<SandboxCommand>,
) -> BarPlaces {
    let compact = squeeze > Squeeze::Named;
    let mut hints = None;
    let corner_radius = theme::radius(theme::RADIUS_PANEL);
    let rect = Area::new(Id::new("sb_scenario_bar"))
        .order(Order::Middle)
        .constrain(false)
        .fixed_pos(layout.origin)
        .show(ctx, |ui| {
            let frame = Frame::NONE
                .fill(theme::TIER0_FILL)
                .corner_radius(corner_radius)
                .shadow(PANEL_SHADOW)
                .inner_margin(Margin::symmetric(8, 6))
                .show(ui, |ui| {
                    row(ui, BAR_HEIGHT, |ui| {
                        ui.spacing_mut().item_spacing = vec2(ITEM_GAP, 0.0);
                        mode_pill(ui, session.mode, squeeze);
                        if squeeze < Squeeze::Bare {
                            scenario_name(ui, view, compact);
                        }
                        match session.mode {
                            ScenarioMode::Opening => {}
                            ScenarioMode::Watch => {
                                watch_controls(ui, view, session, compact, asked)
                            }
                            ScenarioMode::Try => {
                                hints = try_controls(ui, state, session, compact, asked);
                            }
                            ScenarioMode::Review => {
                                review_controls(ui, view, session, compact, asked)
                            }
                        }
                        divider(ui);
                        way_out(ui, session.from_builder, compact, asked);
                    });
                });
            let rect = frame.response.rect;
            ui.painter().add(Shape::rect_stroke(
                rect,
                corner_radius,
                Stroke::new(theme::HAIRLINE, theme::TIER0_STROKE),
                StrokeKind::Inside,
            ));
            // The mode's color along the bar's bottom edge ties it to the edge around the world.
            if let Some(tint) = mode_tint(session.mode) {
                ui.painter().line_segment(
                    [
                        pos2(rect.left() + 4.0, rect.bottom() - 1.0),
                        pos2(rect.right() - 4.0, rect.bottom() - 1.0),
                    ],
                    Stroke::new(2.0, tint),
                );
            }
            rect
        })
        .inner;
    BarPlaces { rect, hints }
}

/// The scenario's name, cut short to its room with the whole of it on its card.
fn scenario_name(ui: &mut Ui, view: &SandboxView, compact: bool) {
    let width = match compact {
        true => NAME_WIDTH_COMPACT,
        false => NAME_WIDTH,
    };
    let spec = text::player_name(17.0);
    let name = view.scenario_name();
    let galley = spec.layout(ui.ctx(), spec.job_truncated(&name, width));
    let truncated = galley.size().x >= width - 1.0;
    let (rect, response) = ui.allocate_exact_size(galley.size(), Sense::hover());
    text::paint(ui.painter(), rect.min, galley);
    if truncated {
        hint(ui, &response, &name, None, &[]);
    }
}

/// The pill at the bar's start naming the mode, in its color.
fn mode_pill(ui: &mut Ui, mode: ScenarioMode, squeeze: Squeeze) {
    let (icon, label) = match mode {
        ScenarioMode::Opening => (Icon::Scenario, tr!("sandbox.modeScenario", "Scenario")),
        ScenarioMode::Watch => (Icon::Watch, tr!("sandbox.modeWatching", "Watching")),
        ScenarioMode::Try => (Icon::Try, tr!("sandbox.modeTrying", "Trying")),
        ScenarioMode::Review => (Icon::Review, tr!("sandbox.modeReviewing", "Reviewing")),
    };
    let tint = mode_tint(mode).unwrap_or(theme::TEXT_SECONDARY);
    let spec = text::button_label(14.0).with_letter_spacing(1.4);
    let galley = spec.galley(ui, &label);
    let icon_size = 18.0;
    let (pad, gap) = match squeeze {
        Squeeze::Named => (14.0, 8.0),
        Squeeze::Glyphs | Squeeze::Bare => (10.0, 6.0),
    };
    let named = match squeeze {
        Squeeze::Named | Squeeze::Glyphs => gap + galley.size().x,
        Squeeze::Bare => 0.0,
    };
    let width = pad + icon_size + named + pad;
    let (rect, response) = ui.allocate_exact_size(vec2(width, BAR_HEIGHT - 4.0), Sense::hover());
    let corner_radius = theme::radius(theme::RADIUS_CHIP);
    let text_color = match mode {
        ScenarioMode::Opening => theme::TEXT_PRIMARY,
        ScenarioMode::Try => BLUE99,
        _ => PURPLE95,
    };
    let painter = ui.painter();
    painter.rect_filled(rect, corner_radius, theme::alpha(tint, 0.22));
    painter.add(Shape::rect_stroke(
        rect,
        corner_radius,
        Stroke::new(theme::HAIRLINE, theme::alpha(tint, 0.8)),
        StrokeKind::Inside,
    ));
    let left = rect.left() + pad;
    paint_icon(
        painter,
        pos2(left + icon_size * 0.5, rect.center().y),
        icon_size,
        icon,
        text_color,
    );
    if squeeze < Squeeze::Bare {
        let y = rect.center().y - galley.size().y * 0.5;
        let at = pos2(left + icon_size + gap, y);
        text::paint_tinted(painter, at, galley, text_color);
    }
    let note = match mode {
        ScenarioMode::Opening => tr!(
            "sandbox.modeScenarioNote",
            "The scenario's start, held still until you watch or try it."
        ),
        ScenarioMode::Watch => tr!(
            "sandbox.modeWatchingNote",
            "The example run plays back. Your commands don't reach the game while you watch."
        ),
        ScenarioMode::Try => tr!(
            "sandbox.modeTryingNote",
            "Your attempt, at normal speed. The game doesn't stop until it ends."
        ),
        ScenarioMode::Review => tr!(
            "sandbox.modeReviewingNote",
            "Your last attempt plays back. Your commands don't reach the game while you review."
        ),
    };
    hint(ui, &response, &label, Some(&note), &[]);
}

/// The way out at the bar's end: back to the setup for a scenario tried while making it, else Leave.
fn way_out(ui: &mut Ui, from_builder: bool, compact: bool, asked: &mut Vec<SandboxCommand>) {
    if from_builder {
        let label = tr!("sandbox.scenarioBackTitle", "Back to 0:00");
        let back = chip(ui, ChipSpec::new(Icon::Back, &label, compact));
        hint(
            ui,
            &back,
            &label,
            Some(&tr!(
                "sandbox.scenarioBackNote",
                "Stops here and goes back to making the scenario."
            )),
            &["Esc"],
        );
        if back.clicked() {
            asked.push(SandboxCommand::BackToSetup);
        }
        return;
    }
    let leave = chip(
        ui,
        ChipSpec::new(Icon::Leave, &tr!("sandbox.leave", "Leave"), true).danger(),
    );
    hint(
        ui,
        &leave,
        &tr!("sandbox.scenarioLeaveTitle", "Leave the scenario"),
        Some(&tr!("sandbox.leaveNote", "Closes the game.")),
        &[],
    );
    if leave.clicked() {
        asked.push(SandboxCommand::Leave);
    }
}

/// A chip on the bar, with its card naming it and its keys. Returns whether it was clicked.
fn bar_chip(
    ui: &mut Ui,
    icon: Icon,
    label: &str,
    note: &str,
    keys: &[&str],
    compact: bool,
) -> bool {
    let response = chip(ui, ChipSpec::new(icon, label, compact));
    hint(ui, &response, label, Some(note), keys);
    response.clicked()
}

/// Play and pause, the speed, and the reveal: what any run watched or reviewed has.
fn transport(
    ui: &mut Ui,
    view: &SandboxView,
    session: &SessionView,
    compact: bool,
    asked: &mut Vec<SandboxCommand>,
) {
    let play = play_pause_button(ui, view.paused, vec2(42.0, 34.0));
    let title = match (view.paused, session.held_at.is_some()) {
        (true, true) => tr!("sandbox.momentContinue", "Continue"),
        (true, false) => tr!("sandbox.play", "Play"),
        (false, _) => tr!("sandbox.pause", "Pause"),
    };
    hint(ui, &play, &title, None, &[CONTINUE_KEY]);
    if play.clicked() {
        asked.extend(play_or_pause(session.mode, view.paused, at_end(session)));
    }
    if let Some(speed) = speed_stepper(ui, view) {
        asked.push(SandboxCommand::SetSpeed(speed));
    }
    let revealed = view
        .cheats
        .iter()
        .any(|&(cheat, on)| cheat == Cheat::RevealMap && on);
    let label = tr!("sandbox.reveal", "Reveal map");
    let reveal = toggle_chip(ui, Icon::Reveal, &label, revealed, compact);
    hint(
        ui,
        &reveal,
        &label,
        Some(&tr!(
            "sandbox.revealNote",
            "Shows the whole map while you watch. Trying keeps the scenario's own vision."
        )),
        &[],
    );
    if reveal.clicked() {
        asked.push(SandboxCommand::SetCheat {
            cheat: Cheat::RevealMap,
            on: !revealed,
        });
    }
    if let Some(following) = session.follow {
        let label = tr!("sandbox.follow", "Follow");
        let follow = toggle_chip(ui, Icon::Follow, &label, following, compact);
        let note = match (following, session.shown) {
            (true, _) => tr!(
                "sandbox.followOnNote",
                "The view goes where the run's player looked. Move it yourself to look elsewhere."
            ),
            (false, Some(RunShown::Attempt)) => tr!(
                "sandbox.followAttemptNote",
                "Brings the view back to where you looked during the attempt."
            ),
            (false, _) => tr!(
                "sandbox.followReferenceNote",
                "Brings the view back to where the example run's player looked."
            ),
        };
        hint(ui, &follow, &label, Some(&note), &[FOLLOW_KEY]);
        if follow.clicked() {
            asked.push(SandboxCommand::Session(SessionCommand::Follow(!following)));
        }
    }
}

/// A chip that is on or off, lit while on.
fn toggle_chip(ui: &mut Ui, icon: Icon, label: &str, on: bool, compact: bool) -> Response {
    let response = chip(ui, ChipSpec::new(icon, label, compact));
    if on {
        let rect = response.rect;
        let corner_radius = theme::radius(theme::RADIUS_CHIP);
        ui.painter()
            .rect_filled(rect, corner_radius, theme::alpha(PASSIVE, 0.28));
        ui.painter().add(Shape::rect_stroke(
            rect,
            corner_radius,
            Stroke::new(theme::HAIRLINE, PASSIVE),
            StrokeKind::Inside,
        ));
    }
    response
}

/// Watching's controls: play and pause, the speed, the reveal, and Skip on to trying.
fn watch_controls(
    ui: &mut Ui,
    view: &SandboxView,
    session: &SessionView,
    compact: bool,
    asked: &mut Vec<SandboxCommand>,
) {
    divider(ui);
    transport(ui, view, session, compact, asked);
    divider(ui);
    if bar_chip(
        ui,
        Icon::Step,
        &tr!("sandbox.watchSkip", "Skip to Try"),
        &tr!(
            "sandbox.watchSkipNote",
            "Stops watching and starts an attempt from the scenario's start."
        ),
        &[TRY_KEY],
        compact,
    ) {
        asked.push(SandboxCommand::Session(SessionCommand::Try));
    }
}

/// Trying's controls: the attempt and its time, Rewind, Try again, Stop, the hints and Watch.
/// Returns where the hints control is, which its menu hangs off.
fn try_controls(
    ui: &mut Ui,
    state: &mut PlayUi,
    session: &SessionView,
    compact: bool,
    asked: &mut Vec<SandboxCommand>,
) -> Option<Rect> {
    divider(ui);
    stacked(
        ui,
        &tr!(
            "sandbox.attemptNumber",
            "Attempt {{attempt}}",
            attempt = session.attempts
        ),
        &clock(seconds(session.run_frame)),
        64.0,
    );
    divider(ui);
    let rewind = tr!("sandbox.rewind", "Rewind");
    let rewind_chip = chip(
        ui,
        ChipSpec::new(Icon::Rewind, &rewind, compact).enabled(session.can_rewind),
    );
    hint(
        ui,
        &rewind_chip,
        &rewind,
        Some(&tr!(
            "sandbox.rewindNote",
            "Goes back 5 seconds and plays on from there. Hold the key to keep going back."
        )),
        &[REWIND_KEY],
    );
    if session.can_rewind && rewind_chip.clicked() {
        asked.push(SandboxCommand::Session(SessionCommand::Rewind));
    }
    if bar_chip(
        ui,
        Icon::Restart,
        &tr!("sandbox.attemptRetry", "Try again"),
        &tr!(
            "sandbox.attemptRestartNote",
            "Puts every unit back where the scenario starts and begins a new attempt."
        ),
        &[TRY_KEY],
        compact,
    ) {
        asked.push(SandboxCommand::Session(SessionCommand::Try));
    }
    if bar_chip(
        ui,
        Icon::Stop,
        &tr!("sandbox.attemptStop", "Stop"),
        &tr!(
            "sandbox.attemptStopNote",
            "Ends the attempt here and plays it back to review."
        ),
        &[],
        compact,
    ) {
        asked.push(SandboxCommand::Session(SessionCommand::Stop));
    }
    let mut hints_rect = None;
    if !session.moments.is_empty() {
        divider(ui);
        let label = match session.hints {
            HintsSetting::Always => tr!("sandbox.hintsAlways", "Hints: always"),
            HintsSetting::Fading => tr!("sandbox.hintsFading", "Hints: fading"),
            HintsSetting::Off => tr!("sandbox.hintsOff", "Hints: off"),
        };
        let response = chip(ui, ChipSpec::new(Icon::Hints, &label, compact));
        if !state.hints_menu_open {
            hint(
                ui,
                &response,
                &label,
                Some(&tr!(
                    "sandbox.hintsNote",
                    "Which of the scenario's moments show as hints while you try."
                )),
                &[],
            );
        }
        if response.clicked() {
            state.hints_menu_open = !state.hints_menu_open;
        }
        hints_rect = Some(response.rect);
    }
    if session.has_reference
        && bar_chip(
            ui,
            Icon::Watch,
            &tr!("sandbox.resultWatch", "Watch"),
            &tr!(
                "sandbox.watchNote",
                "Ends this attempt and watches the example run from the start."
            ),
            &[],
            compact,
        )
    {
        asked.push(SandboxCommand::Session(SessionCommand::Watch));
    }
    hints_rect
}

/// Reviewing's controls: which run is shown, the transport, and the ways on: trying from the
/// frame shown, trying again from the start, or watching the reference run.
fn review_controls(
    ui: &mut Ui,
    view: &SandboxView,
    session: &SessionView,
    compact: bool,
    asked: &mut Vec<SandboxCommand>,
) {
    divider(ui);
    if session.has_reference && run_switch(ui, session.shown, compact) {
        asked.push(SandboxCommand::Session(SessionCommand::Flip));
    }
    transport(ui, view, session, compact, asked);
    divider(ui);
    let label = tr!("sandbox.tryFromHere", "Try from here");
    let open = undecided_here(session);
    let response = chip(
        ui,
        ChipSpec::new(Icon::TryFromHere, &label, compact).enabled(open),
    );
    let note = match open {
        true => tr!(
            "sandbox.tryFromHereNote",
            "Starts a new attempt from the moment shown, the run up to here kept."
        ),
        false => tr!(
            "sandbox.tryFromHereDecided",
            "The run had already passed or failed here. Go back to before it did."
        ),
    };
    hint(ui, &response, &label, Some(&note), &["Shift", TRY_KEY]);
    if open && response.clicked() {
        asked.push(SandboxCommand::Session(SessionCommand::TryFromHere));
    }
    if bar_chip(
        ui,
        Icon::Restart,
        &tr!("sandbox.attemptRetry", "Try again"),
        &tr!(
            "sandbox.attemptRestartNote",
            "Puts every unit back where the scenario starts and begins a new attempt."
        ),
        &[TRY_KEY],
        compact,
    ) {
        asked.push(SandboxCommand::Session(SessionCommand::Try));
    }
    if session.has_reference
        && bar_chip(
            ui,
            Icon::Watch,
            &tr!("sandbox.resultWatch", "Watch"),
            &tr!(
                "sandbox.watchFromReviewNote",
                "Watches the example run from the start, its moments stopping it."
            ),
            &[WATCH_KEY],
            compact,
        )
    {
        asked.push(SandboxCommand::Session(SessionCommand::Watch));
    }
}

/// The switch between the attempt reviewed and the reference run, at the same frame. Returns
/// whether the person turned it.
fn run_switch(ui: &mut Ui, shown: Option<RunShown>, compact: bool) -> bool {
    let runs = [
        (RunShown::Attempt, tr!("sandbox.runYou", "You")),
        (
            RunShown::Reference,
            match compact {
                true => tr!("sandbox.goalsReferenceShort", "Ex."),
                false => tr!("sandbox.runReference", "Example"),
            },
        ),
    ];
    let spec = text::button_label(13.0).with_letter_spacing(1.2);
    let widths: Vec<f32> = runs
        .iter()
        .map(|(_, label)| spec.galley(ui, label).size().x + 24.0)
        .collect();
    let (rect, _) =
        ui.allocate_exact_size(vec2(widths.iter().sum(), theme::HIT_PANEL), Sense::hover());
    let corner_radius = theme::radius(theme::RADIUS_CHIP);
    ui.painter().add(Shape::rect_stroke(
        rect,
        corner_radius,
        Stroke::new(theme::HAIRLINE, theme::alpha(PASSIVE, 0.6)),
        StrokeKind::Inside,
    ));
    let mut turned = false;
    let mut left = rect.left();
    for (index, ((run, label), width)) in runs.iter().zip(&widths).enumerate() {
        let half = Rect::from_min_size(pos2(left, rect.top()), vec2(*width, rect.height()));
        left = half.right();
        let active = shown == Some(*run);
        let response = ui.interact(half, Id::new(("sb_scenario_run", index)), Sense::click());
        if active {
            ui.painter().rect_filled(
                half.shrink(2.0),
                theme::radius(2),
                theme::alpha(PASSIVE, 0.5),
            );
        } else {
            widgets::state_overlay(ui, &response, half, corner_radius);
        }
        let color = match active {
            true => PURPLE95,
            false => theme::TEXT_SECONDARY,
        };
        let galley = spec.galley(ui, label);
        text::paint_tinted(
            ui.painter(),
            half.center() - galley.size() * 0.5,
            galley,
            color,
        );
        if !active {
            hint(
                ui,
                &response,
                &tr!("sandbox.flipTitle", "Switch run"),
                Some(&tr!(
                    "sandbox.flipNote",
                    "Shows the other run at the same moment, the camera where it is."
                )),
                &[FLIP_KEY],
            );
            turned |= response.clicked();
        }
    }
    turned
}

/// A small label in capitals over a number, the two as one column at least `min_width` wide.
fn stacked(ui: &mut Ui, label: &str, value: &str, min_width: f32) {
    let label_spec = text::column_label().with_size(10.5);
    let label = label_spec.galley(ui, label);
    let value_spec = text::numeral_strong(21.0);
    let value = value_spec.galley(ui, value);
    let width = label.size().x.max(value.size().x).max(min_width);
    let (rect, _) = ui.allocate_exact_size(vec2(width, BAR_HEIGHT), Sense::hover());
    let painter = ui.painter();
    text::paint(painter, pos2(rect.left(), rect.top()), label);
    text::paint(
        painter,
        pos2(rect.left(), rect.bottom() - value.size().y + 3.0),
        value,
    );
}

/// The menu of the hints settings, under their control. Returns where it is, the setting picked,
/// and whether a click outside closed it.
fn hints_menu(
    ctx: &Context,
    anchor: Rect,
    current: HintsSetting,
) -> (Rect, Option<HintsSetting>, bool) {
    let menu = widgets::popup_menu(
        ctx,
        Id::new("sb_scenario_hints_menu"),
        anchor,
        MenuSide::Below,
        egui::Align::Min,
        300.0,
        |ui| {
            let mut chosen = None;
            for (setting, title, note) in [
                (
                    HintsSetting::Always,
                    tr!("sandbox.hintsAlwaysTitle", "Always"),
                    tr!(
                        "sandbox.hintsAlwaysNote",
                        "Every moment shows, every attempt."
                    ),
                ),
                (
                    HintsSetting::Fading,
                    tr!("sandbox.hintsFadingTitle", "Fading"),
                    tr!(
                        "sandbox.hintsFadingNote",
                        "Every moment on the first attempts, then only those missed last time, \
                         none once you pass."
                    ),
                ),
                (
                    HintsSetting::Off,
                    tr!("sandbox.hintsOffTitle", "Off"),
                    tr!("sandbox.hintsOffNote", "No hints while you try."),
                ),
            ] {
                if hints_row(ui, setting == current, &title, &note) {
                    chosen = Some(setting);
                }
            }
            chosen
        },
    );
    (menu.rect, menu.inner, menu.clicked_outside)
}

/// One setting of the hints menu: a radio mark, its name and what it does. Returns whether it was
/// clicked.
fn hints_row(ui: &mut Ui, current: bool, title: &str, note: &str) -> bool {
    let width = ui.available_width();
    let note_spec = text::body(12.0, BodyWeight::Regular).with_color(theme::TEXT_SECONDARY);
    let note = note_spec.layout(ui.ctx(), note_spec.job_wrapped(note, width - 34.0));
    let height = 24.0 + note.size().y + 6.0;
    let (rect, response) = ui.allocate_exact_size(vec2(width, height), Sense::click());
    let corner_radius = theme::radius(theme::RADIUS_CHIP);
    if current {
        ui.painter()
            .rect_filled(rect, corner_radius, theme::MENU_ROW_LIT);
    }
    widgets::state_overlay(ui, &response, rect, corner_radius);
    let painter = ui.painter();
    let dot = pos2(rect.left() + 14.0, rect.top() + 14.0);
    painter.circle_stroke(dot, 6.0, Stroke::new(1.5, theme::TEXT_SECONDARY));
    if current {
        painter.circle_filled(dot, 3.0, theme::TEXT_PRIMARY);
    }
    let title_spec = text::body(14.0, BodyWeight::Semibold);
    let title = title_spec.galley(ui, title);
    text::paint(
        ui.painter(),
        pos2(rect.left() + 28.0, rect.top() + 4.0),
        title,
    );
    text::paint(
        ui.painter(),
        pos2(rect.left() + 28.0, rect.top() + 24.0),
        note,
    );
    response.clicked()
}

/// The thin edge in the mode's color around the world above the console, fading out toward it.
fn mode_edge(ctx: &Context, mode: ScenarioMode, screen: Rect) {
    let Some(tint) = mode_tint(mode) else {
        return;
    };
    let world = coaching::world(screen);
    let painter = ctx.layer_painter(LayerId::new(Order::Background, Id::new("sb_scenario_edge")));
    let width = 3.0;
    let glow = 6.0;
    let top = Rect::from_min_max(world.min, pos2(world.right(), world.top() + width));
    painter.rect_filled(top, 0, theme::alpha(tint, 0.9));
    // A softer band inside it, so the edge reads as light rather than as a border.
    painter.rect_filled(
        Rect::from_min_max(
            pos2(world.left(), top.bottom()),
            pos2(world.right(), top.bottom() + glow),
        ),
        0,
        theme::alpha(tint, 0.16),
    );
    // The sides fade out over the last third, toward the console's art.
    let fade_from = world.top() + world.height() * 0.66;
    let steps = 12;
    let step = (world.bottom() - fade_from) / steps as f32;
    for (x, glow_x) in [
        (world.left(), world.left() + width),
        (world.right() - width, world.right() - width - glow),
    ] {
        painter.rect_filled(
            Rect::from_min_max(pos2(x, world.top()), pos2(x + width, fade_from)),
            0,
            theme::alpha(tint, 0.9),
        );
        painter.rect_filled(
            Rect::from_min_max(pos2(glow_x, world.top()), pos2(glow_x + glow, fade_from)),
            0,
            theme::alpha(tint, 0.16),
        );
        for i in 0..steps {
            let alpha = 0.9 * (1.0 - (i as f32 + 0.5) / steps as f32);
            let y = fade_from + i as f32 * step;
            painter.rect_filled(
                Rect::from_min_max(pos2(x, y), pos2(x + width, y + step)),
                0,
                theme::alpha(tint, alpha),
            );
        }
    }
}

/// One entry of the strip of keys: the keys, and what they do.
type KeyEntry = (Vec<&'static str>, String);

/// The keys the mode answers to, for the strip above the console.
fn strip_keys(session: &SessionView, view: &SandboxView) -> Vec<KeyEntry> {
    let mut keys: Vec<KeyEntry> = Vec::new();
    let reference = session.has_reference;
    match session.mode {
        ScenarioMode::Opening => {}
        ScenarioMode::Watch if session.held_at.is_some() => {
            keys.push((
                vec![CONTINUE_KEY],
                tr!("sandbox.momentContinue", "Continue"),
            ));
            keys.push((vec![TRY_KEY], tr!("sandbox.watchSkip", "Skip to Try")));
        }
        ScenarioMode::Watch => {
            keys.push((vec![CONTINUE_KEY], play_label(view.paused)));
            keys.push((vec![SPEED_KEYS], tr!("sandbox.speedKeys", "Speed")));
            if session.follow == Some(false) {
                keys.push((vec![FOLLOW_KEY], tr!("sandbox.follow", "Follow")));
            }
            keys.push((vec![TRY_KEY], tr!("sandbox.watchSkip", "Skip to Try")));
        }
        ScenarioMode::Try => {
            keys.push((vec![REWIND_KEY], tr!("sandbox.rewindHold", "Rewind (hold)")));
            keys.push((vec![TRY_KEY], tr!("sandbox.attemptRetry", "Try again")));
        }
        ScenarioMode::Review => {
            keys.push((vec![CONTINUE_KEY], play_label(view.paused)));
            if session.follow == Some(false) {
                keys.push((vec![FOLLOW_KEY], tr!("sandbox.follow", "Follow")));
            }
            if reference {
                keys.push((vec![FLIP_KEY], tr!("sandbox.flipKey", "You / Example")));
            }
            if undecided_here(session) {
                keys.push((
                    vec!["Shift", TRY_KEY],
                    tr!("sandbox.tryFromHere", "Try from here"),
                ));
            }
            keys.push((vec![TRY_KEY], tr!("sandbox.attemptRetry", "Try again")));
            if reference {
                keys.push((vec![WATCH_KEY], tr!("sandbox.resultWatch", "Watch")));
            }
        }
    }
    if session.from_builder {
        keys.push((
            vec!["Esc"],
            tr!("sandbox.scenarioBackTitle", "Back to 0:00"),
        ));
    }
    keys
}

fn play_label(paused: bool) -> String {
    match paused {
        true => tr!("sandbox.play", "Play"),
        false => tr!("sandbox.pause", "Pause"),
    }
}

/// The strip above the console listing the keys the mode answers to. It takes no input.
fn key_strip(ctx: &Context, screen: Rect, keys: &[KeyEntry]) {
    if keys.is_empty() {
        return;
    }
    let bottom = coaching::world(screen).bottom() - KEY_STRIP_GAP;
    let id = Id::new("sb_scenario_keys");
    // Centered by its width as last drawn.
    let width = ctx
        .memory(|memory| memory.area_rect(id))
        .map_or(0.0, |x| x.width());
    Area::new(id)
        .order(Order::Middle)
        .interactable(false)
        .constrain(false)
        .pivot(egui::Align2::LEFT_BOTTOM)
        .fixed_pos(pos2(screen.center().x - width * 0.5, bottom))
        .show(ctx, |ui| {
            ui.style_mut().wrap_mode = Some(egui::TextWrapMode::Extend);
            let corner_radius = theme::radius(theme::RADIUS_PANEL);
            Frame::NONE
                .fill(theme::alpha(BLUE10, 0.72))
                .corner_radius(corner_radius)
                .inner_margin(Margin::symmetric(12, KEY_STRIP_PAD))
                .show(ui, |ui| {
                    row(
                        ui,
                        KEY_STRIP_HEIGHT - 2.0 * f32::from(KEY_STRIP_PAD),
                        |ui| {
                            ui.spacing_mut().item_spacing = vec2(6.0, 0.0);
                            let spec = text::body(12.5, BodyWeight::Medium)
                                .with_color(theme::TEXT_SECONDARY);
                            for (index, (caps, label)) in keys.iter().enumerate() {
                                if index > 0 {
                                    ui.add_space(10.0);
                                }
                                for cap in caps {
                                    widgets::kbd(ui, cap);
                                }
                                ui.label(spec.job(label));
                            }
                        },
                    );
                });
        });
}
