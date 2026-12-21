//! What the host tells the controls of a scenario's levels: the headline number a passing attempt
//! is measured by, the bars that place it on one of the ladder's levels, and the levels reached.
//!
//! A level is shown as the ladder shows a division: its name in its colour, with the MMR its
//! headline value places at beside it ("Diamond level · 2150"). Times are frames of game time,
//! shown as minutes and seconds; the other headline numbers are minerals and gas.

use egui::text::LayoutJob;
use egui::{Color32, Rect, Sense, Stroke, Ui, pos2, vec2};

use super::scenario_play::clock_of_frames;
use crate::kit::text::{self, BodyWeight};
use crate::kit::{theme, widgets};
use crate::tr;

/// What a scenario's headline number measures of a passing attempt.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum HeadlineKind {
    /// The time it took to pass: lower is better.
    TimeTaken,
    /// What the person's units lost were worth: lower is better.
    ValueLost,
    /// What the enemies' units killed were worth: higher is better.
    ValueKilled,
    /// The minerals and gas gathered: higher is better.
    Mined,
    /// The time the attempt lasted: higher is better.
    TimeSurvived,
}

impl HeadlineKind {
    pub const ALL: [HeadlineKind; 5] = [
        HeadlineKind::TimeTaken,
        HeadlineKind::ValueLost,
        HeadlineKind::ValueKilled,
        HeadlineKind::Mined,
        HeadlineKind::TimeSurvived,
    ];

    /// Whether it counts frames of game time rather than minerals and gas.
    pub fn is_time(self) -> bool {
        matches!(self, HeadlineKind::TimeTaken | HeadlineKind::TimeSurvived)
    }

    /// Whether a lower value is the better one.
    pub fn lower_is_better(self) -> bool {
        matches!(self, HeadlineKind::TimeTaken | HeadlineKind::ValueLost)
    }

    /// Its name, as a title: "Time taken".
    pub fn name(self) -> String {
        match self {
            HeadlineKind::TimeTaken => tr!("sandbox.headlineTimeTaken", "Time taken"),
            HeadlineKind::ValueLost => tr!("sandbox.headlineValueLost", "Value lost"),
            HeadlineKind::ValueKilled => tr!("sandbox.headlineValueKilled", "Enemy value killed"),
            HeadlineKind::Mined => tr!("sandbox.headlineMined", "Resources mined"),
            HeadlineKind::TimeSurvived => tr!("sandbox.headlineTimeSurvived", "Time survived"),
        }
    }

    /// `value` as it is shown: a time as minutes and seconds, minerals and gas as a number.
    pub fn format(self, value: u32) -> String {
        match self.is_time() {
            true => clock_of_frames(value),
            false => value.to_string(),
        }
    }

    /// A bar of `value` as the value it asks for, saying what is measured where a time taken
    /// doesn't: "1:12 or faster", "Lose 300 or less".
    pub fn aim(self, value: u32) -> String {
        let value = self.format(value);
        match self {
            HeadlineKind::TimeTaken => {
                tr!("sandbox.aimFaster", "{{value}} or faster", value = value)
            }
            HeadlineKind::ValueLost => {
                tr!(
                    "sandbox.aimLoseLess",
                    "Lose {{value}} or less",
                    value = value
                )
            }
            HeadlineKind::ValueKilled => {
                tr!(
                    "sandbox.aimKillMore",
                    "Kill {{value}} or more",
                    value = value
                )
            }
            HeadlineKind::Mined => {
                tr!(
                    "sandbox.aimMineMore",
                    "Mine {{value}} or more",
                    value = value
                )
            }
            HeadlineKind::TimeSurvived => tr!(
                "sandbox.aimSurviveLonger",
                "Survive {{value}} or longer",
                value = value
            ),
        }
    }
}

/// A level: one of the ladder's tiers, lowest first.
#[derive(Copy, Clone, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub enum LevelTier {
    Bronze,
    Silver,
    Gold,
    Platinum,
    Diamond,
    Champion,
}

impl LevelTier {
    pub const ALL: [LevelTier; 6] = [
        LevelTier::Bronze,
        LevelTier::Silver,
        LevelTier::Gold,
        LevelTier::Platinum,
        LevelTier::Diamond,
        LevelTier::Champion,
    ];

    /// Its name alone: "Diamond".
    pub fn name(self) -> String {
        match self {
            LevelTier::Bronze => tr!("sandbox.levelBronze", "Bronze"),
            LevelTier::Silver => tr!("sandbox.levelSilver", "Silver"),
            LevelTier::Gold => tr!("sandbox.levelGold", "Gold"),
            LevelTier::Platinum => tr!("sandbox.levelPlatinum", "Platinum"),
            LevelTier::Diamond => tr!("sandbox.levelDiamond", "Diamond"),
            LevelTier::Champion => tr!("sandbox.levelChampion", "Champion"),
        }
    }

    /// Its name as a level: "Diamond level".
    pub fn level_name(self) -> String {
        tr!("sandbox.levelName", "{{level}} level", level = self.name())
    }

    /// The colour the ladder shows its divisions in.
    pub fn color(self) -> Color32 {
        let rgb = match self {
            LevelTier::Bronze => 0xBD7956,
            LevelTier::Silver => 0x9CA1A3,
            LevelTier::Gold => 0xD5BF6D,
            LevelTier::Platinum => 0x72CBF4,
            LevelTier::Diamond => 0xB96CED,
            LevelTier::Champion => 0xF27537,
        };
        let [_, r, g, b] = u32::to_be_bytes(rgb);
        Color32::from_rgb(r, g, b)
    }

    /// The tier above it, if it isn't the top one.
    pub fn next(self) -> Option<LevelTier> {
        LevelTier::ALL.get(self as usize + 1).copied()
    }
}

/// A level reached: the tier, and the MMR the headline value places at.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub struct LevelView {
    pub tier: LevelTier,
    pub mmr: u32,
}

impl LevelView {
    /// "Diamond level · 2150".
    pub fn text(self) -> String {
        tr!(
            "sandbox.levelWithMmr",
            "{{level}} · {{mmr}}",
            level = self.tier.level_name(),
            mmr = self.mmr
        )
    }
}

/// A headline value and the level it reached.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub struct ReachedView {
    pub value: u32,
    pub level: LevelView,
}

/// The best level reached at a scenario.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub struct BestView {
    pub headline: HeadlineKind,
    pub reached: ReachedView,
    /// Whether it was reached at an earlier version of what the scenario asks.
    pub earlier: bool,
}

/// The headline value an attempt needs for each level from Silver up, which any pass reaches
/// Bronze below.
#[derive(Copy, Clone, PartialEq, Eq, Debug, Default)]
pub struct Bars(pub [u32; 5]);

impl Bars {
    /// The bar of `tier`, `None` for Bronze.
    pub fn of(&self, tier: LevelTier) -> Option<u32> {
        (tier as usize).checked_sub(1).map(|index| self.0[index])
    }

    /// The tiers from Silver up with their bars.
    pub fn tiers(&self) -> impl Iterator<Item = (LevelTier, u32)> + '_ {
        LevelTier::ALL[1..].iter().copied().zip(self.0)
    }
}

/// A scenario's levels as they are shown while it is played.
#[derive(Clone, PartialEq, Debug)]
pub struct LevelsView {
    pub headline: HeadlineKind,
    pub bars: Bars,
    /// Whether the bars were set by the scenario's author, which they are until bars come from
    /// players' games.
    pub set_by_author: bool,
    /// The author's run the bars were spaced from, if they were.
    pub run: Option<ReachedView>,
    pub best: Option<BestView>,
    /// The headline value of the run shown, at the frame the world is on.
    pub value: Option<u32>,
    /// The other run's at the same frame, while an attempt is reviewed: the reference run's while
    /// the attempt is shown, the attempt's while the reference run is.
    pub compared: Option<u32>,
}

impl LevelsView {
    /// The best to show for this scenario's headline number: one reached at an earlier version in
    /// another headline number is left out.
    pub fn best(&self) -> Option<BestView> {
        self.best.filter(|x| x.headline == self.headline)
    }

    /// The bar to aim for before any level is reached: the level of the author's run, or Silver.
    pub fn aim(&self) -> (LevelTier, u32) {
        let tier = self
            .run
            .map(|x| x.level.tier)
            .filter(|&x| x != LevelTier::Bronze)
            .unwrap_or(LevelTier::Silver);
        (tier, self.bars.of(tier).unwrap_or(self.bars.0[0]))
    }

    /// The level above `tier` and its bar, if `tier` isn't the top one.
    pub fn next(&self, tier: LevelTier) -> Option<(LevelTier, u32)> {
        let next = tier.next()?;
        Some((next, self.bars.of(next)?))
    }
}

/// Where the author's run the bars are spaced from came from.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum RunSourceView {
    /// The reference run, which passed.
    Reference,
    /// A Try of the author's that passed.
    Try,
    /// The run the saved bars were spaced from.
    Saved,
}

/// A scenario's levels as the builder makes them.
#[derive(Clone, PartialEq, Debug)]
pub struct DraftLevelsView {
    pub headline: HeadlineKind,
    pub bars: Bars,
    /// The headline value of the author's run, and where it came from: what the bars are spaced
    /// from.
    pub run: Option<(u32, RunSourceView)>,
    /// The headline value the bars are spaced from while there is no run of the author's.
    pub nominal: u32,
    /// The level the author says their run is at.
    pub run_tier: LevelTier,
}

/// A change to the scenario's levels.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum LevelsEdit {
    /// Measures a passing attempt by this headline number, the bars spaced from the author's run,
    /// or by none.
    SetHeadline(Option<HeadlineKind>),
    /// Says the author's run is at this level, spacing the bars from it there.
    SetRunTier(LevelTier),
    /// Spaces the bars from the author's run again.
    SetFromRun,
    /// Steps the bar at this index (0 for Silver) by `delta` of its units.
    StepBar { index: usize, delta: i32 },
}

/// A line laid out of `parts`, each its text in its spec, wrapped at `width`.
fn line(ui: &mut Ui, parts: &[(&str, text::TextSpec)], width: f32) {
    let mut job = LayoutJob::default();
    for (part, spec) in parts {
        job.append(part, 0.0, spec.format());
    }
    job.wrap.max_width = width;
    ui.label(job);
}

/// The headline number, the best level reached at it and the next bar above, or the bar to aim
/// for before one is: the opening card's part of the levels. `tight` keeps it to one line.
pub(super) fn standing(ui: &mut Ui, levels: &LevelsView, width: f32, tight: bool) {
    let headline = levels.headline;
    let label_spec = text::body(13.5, BodyWeight::Medium).with_color(theme::TEXT_LABEL);
    let value_spec = text::body(14.0, BodyWeight::Regular).with_color(theme::TEXT_SECONDARY);
    let level_spec =
        |tier: LevelTier| text::body(15.0, BodyWeight::Semibold).with_color(tier.color());
    let small = |ui: &mut Ui, line: &str| {
        ui.label(
            text::body(12.5, BodyWeight::Regular)
                .with_color(theme::TEXT_DIM)
                .job_wrapped(line, width),
        );
    };
    ui.add_space(4.0);
    match levels.best() {
        Some(best) => {
            let label = match best.earlier {
                false => tr!("sandbox.levelsYourBest", "Your best"),
                true => tr!(
                    "sandbox.levelsYourEarlierBest",
                    "Your best, earlier version"
                ),
            };
            let label = format!("{label}   ");
            let value = format!(" · {}", headline.format(best.reached.value));
            line(
                ui,
                &[
                    (&label, label_spec),
                    (
                        &best.reached.level.text(),
                        level_spec(best.reached.level.tier),
                    ),
                    (&value, value_spec),
                ],
                width,
            );
            if tight {
                return;
            }
            if best.earlier {
                small(
                    ui,
                    &tr!(
                        "sandbox.levelsEarlier",
                        "Reached before the scenario last changed what it asks"
                    ),
                );
            }
            small(
                ui,
                &format!(
                    "{} · {}",
                    headline.name(),
                    next_line(levels, best.reached.level.tier)
                ),
            );
        }
        None => {
            // The aim says what is measured: "Aim for Diamond: 0:10 or faster".
            let (tier, bar) = levels.aim();
            let label = format!("{}   ", tr!("sandbox.levelsAimFor", "Aim for"));
            let aim = format!(": {}", headline.aim(bar));
            line(
                ui,
                &[
                    (&label, label_spec),
                    (&tier.name(), level_spec(tier)),
                    (&aim, value_spec),
                ],
                width,
            );
        }
    }
}

/// The level a passing attempt reached and its MMR, in the level's colour, marked when it is a new
/// best: for the result, in the row of its title.
pub(super) fn reached_title(ui: &mut Ui, reached: ReachedView, new_best: bool, size: f32) {
    ui.label(
        text::headline(size)
            .with_color(reached.level.tier.color())
            .job(&reached.level.text()),
    );
    if new_best {
        widgets::tag(
            ui,
            &tr!("sandbox.levelsNewBest", "New best"),
            widgets::TagStyle::Hue {
                color: theme::TEXT_POSITIVE,
                filled: true,
            },
        );
    }
}

/// The rest of the level a passing attempt reached, for its result: its headline value and the next
/// bar above, and who set the bars, which `tight` leaves out.
pub(super) fn reached_lines(
    ui: &mut Ui,
    levels: &LevelsView,
    reached: ReachedView,
    width: f32,
    tight: bool,
) {
    let headline = levels.headline;
    let value = tr!(
        "sandbox.levelsValue",
        "{{headline}}: {{value}}",
        headline = headline.name(),
        value = headline.format(reached.value)
    );
    let next = next_line(levels, reached.level.tier);
    ui.label(
        text::body(14.0, BodyWeight::Medium)
            .with_color(theme::TEXT_SECONDARY)
            .job_wrapped(&format!("{value} · {next}"), width),
    );
    if levels.set_by_author && !tight {
        ui.label(
            text::body(12.0, BodyWeight::Regular)
                .with_color(theme::TEXT_DIM)
                .job(&tr!(
                    "sandbox.levelsSetByAuthor",
                    "Levels set by the author"
                )),
        );
    }
}

/// The bar above `tier`, as the next to reach, or that `tier` is the top level.
fn next_line(levels: &LevelsView, tier: LevelTier) -> String {
    match levels.next(tier) {
        Some((next, bar)) => tr!(
            "sandbox.levelsNextAim",
            "Next, {{level}}: {{aim}}",
            level = next.name(),
            aim = levels.headline.aim(bar)
        ),
        None => tr!("sandbox.levelsTop", "The top level"),
    }
}

/// The height of the strip of bars.
const STRIP: f32 = 22.0;

/// The bars as a strip, worst at the left: each level's stretch in its colour, a tick at each bar,
/// and a mark at each of `marks`' headline values, in its colour. A value past the strip's ends
/// marks its end.
pub(super) fn strip(ui: &mut Ui, levels: &LevelsView, marks: &[(u32, Color32)], width: f32) {
    let (rect, _) = ui.allocate_exact_size(vec2(width, STRIP), Sense::hover());
    let goodness = |value: u32| match levels.headline.lower_is_better() {
        true => -f64::from(value),
        false => f64::from(value),
    };
    let first = goodness(levels.bars.0[0]);
    let last = goodness(levels.bars.0[4]);
    // Bronze and Champion each get a quarter of the bars' spread.
    let margin = ((last - first) * 0.25).max(1.0);
    let (from, to) = (first - margin, last + margin);
    let x = |value: u32| {
        let share = ((goodness(value) - from) / (to - from)).clamp(0.0, 1.0);
        rect.left() + share as f32 * rect.width()
    };
    let track = Rect::from_min_max(
        pos2(rect.left(), rect.center().y + 1.0),
        pos2(rect.right(), rect.center().y + 6.0),
    );
    let painter = ui.painter();
    let mut left = track.left();
    for (index, tier) in LevelTier::ALL.iter().enumerate() {
        let right = match levels.bars.0.get(index) {
            Some(&bar) => x(bar),
            None => track.right(),
        };
        let stretch = Rect::from_min_max(pos2(left, track.top()), pos2(right, track.bottom()));
        painter.rect_filled(stretch, 0.0, theme::alpha(tier.color(), 0.55));
        left = right;
    }
    for &bar in &levels.bars.0 {
        let at = x(bar);
        painter.line_segment(
            [pos2(at, track.top() - 3.0), pos2(at, track.bottom() + 3.0)],
            Stroke::new(1.0, theme::TEXT_DIM),
        );
    }
    for &(value, color) in marks {
        let at = x(value);
        painter.add(egui::Shape::convex_polygon(
            vec![
                pos2(at, track.top() - 1.0),
                pos2(at - 6.5, rect.top()),
                pos2(at + 6.5, rect.top()),
            ],
            color,
            Stroke::NONE,
        ));
        painter.line_segment(
            [pos2(at, track.top() - 1.0), pos2(at, rect.bottom())],
            Stroke::new(2.0, color),
        );
    }
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn a_time_is_shown_in_minutes_and_seconds() {
        assert_eq!(HeadlineKind::TimeTaken.format(1440), "1:00");
        assert_eq!(HeadlineKind::TimeSurvived.format(24 * 75), "1:15");
        assert_eq!(HeadlineKind::ValueLost.format(325), "325");
    }

    #[test]
    fn the_aim_before_a_level_is_the_authors() {
        let mut levels = LevelsView {
            headline: HeadlineKind::TimeTaken,
            bars: Bars([1200, 1100, 1000, 900, 800]),
            set_by_author: true,
            run: None,
            best: None,
            value: None,
            compared: None,
        };
        assert_eq!(levels.aim(), (LevelTier::Silver, 1200));
        levels.run = Some(ReachedView {
            value: 900,
            level: LevelView {
                tier: LevelTier::Diamond,
                mmr: 1880,
            },
        });
        assert_eq!(levels.aim(), (LevelTier::Diamond, 900));
        assert_eq!(
            levels.next(LevelTier::Diamond),
            Some((LevelTier::Champion, 800))
        );
        assert_eq!(levels.next(LevelTier::Champion), None);
    }
}
