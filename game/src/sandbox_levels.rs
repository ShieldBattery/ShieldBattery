//! Where a passing attempt's headline number places it: a level, one of the ladder's tiers, and an
//! MMR beside it, from the bars a scenario sets (see [`crate::sandbox_scenario::ScenarioLevels`]).
//!
//! The bars are headline values at the tiers' lower edges. Between two bars, the MMR goes in a
//! straight line from the lower tier's lowest MMR to the next tier's lowest: the MMR the solo
//! ladder's division bounds give a player whose points settle there (points are about
//! [`POINTS_FOR_RATING_TARGET_FACTOR`] times rating). Bronze has no lower edge and Champion no upper
//! one, so each is given one of its neighbour's spans: Bronze runs from MMR 0 one Silver span (in
//! headline values) below the Silver bar, and Champion from its bar to one Diamond span past it, as
//! many MMR above its lowest as Diamond is wide, and no further.
//!
//! The ladder's numbers live in `common/matchmaking.ts`; `common/sandbox/levels.test.ts` fails if
//! the table here stops matching them.

use crate::sandbox_scenario::{AttemptLevel, HeadlineMetric, LevelBars, LevelTier};

/// The ladder's points factor: a player of rating R settles at about R times this many points.
pub const POINTS_FOR_RATING_TARGET_FACTOR: u32 = 4;

/// Each level's lowest points in the solo ladder's divisions (version 2 of the bounds): the low
/// bound of its first division, Bronze's taken as 0. With each level's colour as the ladder shows
/// its divisions, which the overlay shows levels in.
const TIERS: [(LevelTier, u32, u32); 6] = [
    (LevelTier::Bronze, 0, 0xBD7956),
    (LevelTier::Silver, 2400, 0x9CA1A3),
    (LevelTier::Gold, 5600, 0xD5BF6D),
    (LevelTier::Platinum, 6560, 0x72CBF4),
    (LevelTier::Diamond, 7520, 0xB96CED),
    (LevelTier::Champion, 8480, 0xF27537),
];

/// The most a headline value or a bar can be.
pub const MAX_HEADLINE_VALUE: u32 = 10_000_000;

/// How far apart bars spaced from a run are, as a share of the run's value, in percent.
const SPACING_PERCENT: u32 = 12;

/// The lowest MMR of `tier`.
fn floor_mmr(tier: LevelTier) -> u32 {
    TIERS[tier.index()].1 / POINTS_FOR_RATING_TARGET_FACTOR
}

/// The MMR `tier` spans: from its lowest to the next tier's lowest, Champion's as wide as
/// Diamond's.
pub fn mmr_span(tier: LevelTier) -> (u32, u32) {
    let low = floor_mmr(tier);
    let high = match LevelTier::ALL.get(tier.index() + 1) {
        Some(&next) => floor_mmr(next),
        None => low + (low - floor_mmr(LevelTier::Diamond)),
    };
    (low, high)
}

/// `value` turned so that higher is better whichever way `metric` goes.
fn goodness(metric: HeadlineMetric, value: u32) -> i64 {
    match metric.lower_is_better() {
        true => -i64::from(value),
        false => i64::from(value),
    }
}

/// Whether `bars` get strictly better from Silver to Champion, as `metric` goes.
pub fn bars_ordered(metric: HeadlineMetric, bars: &LevelBars) -> bool {
    bars.values()
        .windows(2)
        .all(|x| goodness(metric, x[1]) > goodness(metric, x[0]))
}

/// The level a passing attempt whose headline value is `value` reaches with `bars`, which are to be
/// ordered (see [`bars_ordered`]): with bars out of order, the MMR is the level's lowest.
pub fn level_of(metric: HeadlineMetric, bars: &LevelBars, value: u32) -> AttemptLevel {
    let at = goodness(metric, value);
    let edges = bars.values().map(|x| goodness(metric, x));
    let reached = edges.iter().filter(|&&edge| at >= edge).count();
    let tier = LevelTier::ALL[reached];
    // The headline values the tier spans, in goodness.
    let (from, to) = match reached {
        0 => (edges[0] - (edges[1] - edges[0]), edges[0]),
        5 => (edges[4], edges[4] + (edges[4] - edges[3])),
        _ => (edges[reached - 1], edges[reached]),
    };
    let (low, high) = mmr_span(tier);
    let mmr = match to - from {
        width if width <= 0 => low,
        width => low + ((i64::from(high - low) * (at - from).clamp(0, width)) / width) as u32,
    };
    AttemptLevel {
        value,
        tier,
        mmr: mmr.min(high),
    }
}

/// The smallest step between two bars: a second for the metrics of time, a Zergling's worth
/// (half of a pair) for the others.
pub fn bar_unit(metric: HeadlineMetric) -> u32 {
    match metric.is_time() {
        true => 24,
        false => 25,
    }
}

/// The headline value a scenario's bars are spaced from while the author has no run of their own
/// to space them from: a minute, or 500 minerals and gas.
pub fn nominal_value(metric: HeadlineMetric) -> u32 {
    match metric.is_time() {
        true => 24 * 60,
        false => 500,
    }
}

/// Bars spaced from a run whose headline value is `value`, which the author says is at `tier`: the
/// bar of `tier` at `value` (Bronze's run a step short of Silver), and the others a step apart, a
/// step being [`SPACING_PERCENT`] of `value` rounded to a whole [`bar_unit`], one at least. Bars
/// that would go past what a headline value can be are moved up together until none does, which
/// puts the run on a higher level than `tier`: a run that lost nothing is at the top.
pub fn spaced_bars(metric: HeadlineMetric, value: u32, tier: LevelTier) -> LevelBars {
    let unit = i64::from(bar_unit(metric));
    let value = i64::from(value.min(MAX_HEADLINE_VALUE));
    let step = ((value * i64::from(SPACING_PERCENT) / 100 + unit / 2) / unit).max(1) * unit;
    let direction = match metric.lower_is_better() {
        true => -1,
        false => 1,
    };
    let at = tier.index() as i64;
    let mut bars = [0i64; 5];
    for (index, bar) in bars.iter_mut().enumerate() {
        *bar = value + direction * step * (index as i64 + 1 - at);
    }
    let lowest = bars.iter().copied().min().unwrap_or(0);
    if lowest < 0 {
        bars.iter_mut().for_each(|x| *x -= lowest);
    }
    let highest = bars.iter().copied().max().unwrap_or(0);
    let over = highest - i64::from(MAX_HEADLINE_VALUE);
    if over > 0 {
        bars.iter_mut().for_each(|x| *x = (*x - over).max(0));
    }
    LevelBars::from_values(bars.map(|x| x as u32))
}

/// `bars` with the bar at `index` (0 for Silver) stepped by `delta` units of [`bar_unit`], kept a
/// unit away from the bars on either side so that they stay ordered, and within what a headline
/// value can be.
pub fn step_bar(metric: HeadlineMetric, bars: &LevelBars, index: usize, delta: i32) -> LevelBars {
    let mut values = bars.values();
    let Some(&old) = values.get(index) else {
        return *bars;
    };
    let unit = i64::from(bar_unit(metric));
    let mut new =
        (i64::from(old) + i64::from(delta) * unit).clamp(0, i64::from(MAX_HEADLINE_VALUE));
    // The bars around it, as headline values: the worse one before it, the better one after.
    let worse = index.checked_sub(1).map(|x| i64::from(values[x]));
    let better = values.get(index + 1).map(|&x| i64::from(x));
    let (low, high) = match metric.lower_is_better() {
        true => (better.map(|x| x + 1), worse.map(|x| x - 1)),
        false => (worse.map(|x| x + 1), better.map(|x| x - 1)),
    };
    if let Some(low) = low {
        new = new.max(low);
    }
    if let Some(high) = high {
        new = new.min(high);
    }
    values[index] = new.clamp(0, i64::from(MAX_HEADLINE_VALUE)) as u32;
    let stepped = LevelBars::from_values(values);
    match bars_ordered(metric, &stepped) {
        true => stepped,
        false => *bars,
    }
}

#[cfg(test)]
mod test {
    use super::*;

    const TIME: HeadlineMetric = HeadlineMetric::TimeTaken;
    const KILLED: HeadlineMetric = HeadlineMetric::ValueKilled;

    fn bars(values: [u32; 5]) -> LevelBars {
        LevelBars::from_values(values)
    }

    #[test]
    fn the_levels_span_the_ladders_mmr() {
        assert_eq!(mmr_span(LevelTier::Bronze), (0, 600));
        assert_eq!(mmr_span(LevelTier::Silver), (600, 1400));
        assert_eq!(mmr_span(LevelTier::Gold), (1400, 1640));
        assert_eq!(mmr_span(LevelTier::Platinum), (1640, 1880));
        assert_eq!(mmr_span(LevelTier::Diamond), (1880, 2120));
        assert_eq!(mmr_span(LevelTier::Champion), (2120, 2360));
    }

    #[test]
    fn a_value_on_a_bar_is_at_the_bottom_of_its_level() {
        let time = bars([1200, 1100, 1000, 900, 800]);
        for (value, tier, mmr) in [
            (1200, LevelTier::Silver, 600),
            (1100, LevelTier::Gold, 1400),
            (1000, LevelTier::Platinum, 1640),
            (900, LevelTier::Diamond, 1880),
            (800, LevelTier::Champion, 2120),
        ] {
            assert_eq!(
                level_of(TIME, &time, value),
                AttemptLevel { value, tier, mmr }
            );
        }
    }

    #[test]
    fn between_bars_the_mmr_goes_in_a_straight_line() {
        let time = bars([1200, 1100, 1000, 900, 800]);
        assert_eq!(level_of(TIME, &time, 950).mmr, 1760);
        assert_eq!(level_of(TIME, &time, 1150).mmr, 1000);
        let killed = bars([100, 200, 300, 400, 500]);
        assert_eq!(level_of(KILLED, &killed, 350).tier, LevelTier::Platinum);
        assert_eq!(level_of(KILLED, &killed, 350).mmr, 1760);
    }

    #[test]
    fn bronze_and_champion_get_a_neighbours_span_and_stop_there() {
        let time = bars([1200, 1100, 1000, 900, 800]);
        assert_eq!(level_of(TIME, &time, 1201).tier, LevelTier::Bronze);
        assert_eq!(level_of(TIME, &time, 1250).mmr, 300);
        assert_eq!(level_of(TIME, &time, 1300).mmr, 0);
        assert_eq!(level_of(TIME, &time, 5000).mmr, 0);
        assert_eq!(level_of(TIME, &time, 750).mmr, 2240);
        assert_eq!(level_of(TIME, &time, 700).mmr, 2360);
        assert_eq!(level_of(TIME, &time, 0).mmr, 2360);
        assert_eq!(level_of(TIME, &time, 0).tier, LevelTier::Champion);
    }

    #[test]
    fn a_better_value_is_never_a_lower_level_or_mmr() {
        let killed = bars([100, 175, 250, 400, 425]);
        let mut last = level_of(KILLED, &killed, 0);
        for value in 1..1000 {
            let level = level_of(KILLED, &killed, value);
            assert!(
                level.tier >= last.tier && level.mmr >= last.mmr,
                "at {value}"
            );
            last = level;
        }
    }

    #[test]
    fn bars_must_get_strictly_better() {
        assert!(bars_ordered(TIME, &bars([5, 4, 3, 2, 1])));
        assert!(!bars_ordered(TIME, &bars([1, 2, 3, 4, 5])));
        assert!(!bars_ordered(TIME, &bars([5, 4, 4, 2, 1])));
        assert!(bars_ordered(KILLED, &bars([1, 2, 3, 4, 5])));
        assert!(!bars_ordered(KILLED, &bars([5, 4, 3, 2, 1])));
        // Placed on bars out of order, a value still gets a level rather than an error.
        for value in [0, 3, 6] {
            level_of(KILLED, &bars([5, 4, 3, 2, 1]), value);
            level_of(TIME, &bars([1, 2, 2, 4, 5]), value);
        }
    }

    #[test]
    fn bars_spaced_from_a_run_put_it_on_the_level_named() {
        // 1:00 of game time, at Diamond: a step of 12% of it, in whole seconds.
        let spaced = spaced_bars(TIME, 1440, LevelTier::Diamond);
        assert_eq!(spaced, bars([1944, 1776, 1608, 1440, 1272]));
        assert!(bars_ordered(TIME, &spaced));
        assert_eq!(level_of(TIME, &spaced, 1440).tier, LevelTier::Diamond);
        let spaced = spaced_bars(KILLED, 1000, LevelTier::Gold);
        assert_eq!(spaced, bars([875, 1000, 1125, 1250, 1375]));
        assert_eq!(level_of(KILLED, &spaced, 1000).tier, LevelTier::Gold);
        for tier in LevelTier::ALL {
            for metric in [
                HeadlineMetric::TimeTaken,
                HeadlineMetric::ValueLost,
                HeadlineMetric::ValueKilled,
                HeadlineMetric::Mined,
                HeadlineMetric::TimeSurvived,
            ] {
                let spaced = spaced_bars(metric, 3000, tier);
                assert!(bars_ordered(metric, &spaced), "{metric:?} {tier:?}");
                assert_eq!(level_of(metric, &spaced, 3000).tier, tier, "{metric:?}");
            }
        }
    }

    #[test]
    fn bars_with_no_room_below_are_moved_up_together() {
        // Nothing lost is at the top whatever level was named.
        let spaced = spaced_bars(HeadlineMetric::ValueLost, 0, LevelTier::Diamond);
        assert_eq!(spaced, bars([100, 75, 50, 25, 0]));
        assert_eq!(
            level_of(HeadlineMetric::ValueLost, &spaced, 0).tier,
            LevelTier::Champion
        );
        let spaced = spaced_bars(KILLED, 50, LevelTier::Champion);
        assert!(bars_ordered(KILLED, &spaced));
        assert_eq!(spaced.silver, 0);
    }

    #[test]
    fn a_stepped_bar_stays_between_its_neighbours() {
        let time = bars([1200, 1100, 1000, 900, 800]);
        assert_eq!(step_bar(TIME, &time, 2, 1).platinum, 1024);
        assert_eq!(step_bar(TIME, &time, 2, 10).platinum, 1099);
        assert_eq!(step_bar(TIME, &time, 2, -10).platinum, 901);
        assert_eq!(step_bar(TIME, &time, 4, -100).champion, 0);
        let killed = bars([100, 200, 300, 400, 500]);
        assert_eq!(step_bar(KILLED, &killed, 0, -10).silver, 0);
        assert_eq!(step_bar(KILLED, &killed, 0, 10).silver, 199);
    }

    #[test]
    fn the_overlay_shows_each_level_in_the_ladders_colour() {
        for (tier, _, rgb) in TIERS {
            let [_, r, g, b] = rgb.to_be_bytes();
            let shown = overlay_ui::sandbox::LevelTier::ALL[tier.index()];
            assert_eq!(shown.color(), egui::Color32::from_rgb(r, g, b), "{tier:?}");
        }
    }
}
