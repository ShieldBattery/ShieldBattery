//! What becomes of the units a map file places as a game is made again on a changed version of the
//! file.
//!
//! It is decided by comparing three things: the file the game before was started on, the file now,
//! and what the game before had. What the file changed goes by the file. What it didn't change is
//! as the game before had it, so a mineral field the person removed stays away, one that was mined
//! has what was left of it, and one the file moved, which is one it lost and one it gained, is
//! where the file has it now.

use crate::sandbox_position::{Placed, PlacedNow, Values};

/// How far apart, along either axis and in map pixels, the same unit of two versions of a map file
/// can stand: the game moves one it has no room for. Less than any two units of a kind that aren't
/// on top of each other are apart, and less than a tile, which one moved in a map editor is moved
/// by at least.
const SAME_PLACE: i32 = 16;

/// A unit the map file places now, as the game made it.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub(in crate::bw_scr::sandbox) struct Filed {
    pub unit_type: u16,
    pub x: i32,
    pub y: i32,
    pub start: Values,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub(super) enum Fate {
    /// It stays as the file has it.
    AsFiled,
    /// It is taken off the map.
    Gone,
    /// It is made what it was in the game before.
    AsKept(PlacedNow),
}

#[derive(Debug, PartialEq, Eq)]
pub(super) struct Compared {
    /// What becomes of each unit the file places now.
    pub fates: Vec<Fate>,
    /// Which of those each unit placed before is, or `None` for one the file no longer has there.
    pub still: Vec<Option<usize>>,
}

impl Compared {
    /// Whether the unit `now` is one the file didn't place there before.
    pub(super) fn is_new(&self, now: usize) -> bool {
        !self.still.contains(&Some(now))
    }
}

pub(super) fn compare(before: &[Placed], now: &[Filed]) -> Compared {
    let mut pairs: Vec<(i32, usize, usize)> = Vec::new();
    for (i, old) in before.iter().enumerate() {
        for (j, new) in now.iter().enumerate() {
            let apart = (old.x - new.x).abs().max((old.y - new.y).abs());
            if old.unit_type == new.unit_type && apart < SAME_PLACE {
                pairs.push((apart, i, j));
            }
        }
    }
    pairs.sort_unstable();
    let mut still = vec![None; before.len()];
    let mut fates = vec![Fate::AsFiled; now.len()];
    let mut taken = vec![false; now.len()];
    for (_, i, j) in pairs {
        if still[i].is_some() || taken[j] {
            continue;
        }
        still[i] = Some(j);
        taken[j] = true;
        fates[j] = fate(&before[i], &now[j]);
    }
    Compared { fates, still }
}

fn fate(before: &Placed, now: &Filed) -> Fate {
    match before.now {
        Some(kept) => Fate::AsKept(PlacedNow {
            values: merged(before.start, now.start, kept.values),
            ..kept
        }),
        None if before.start == now.start => Fate::Gone,
        // The person did away with it and the file changed it since.
        None => Fate::AsFiled,
    }
}

/// `kept`, with what the file changed from `before` to `now` as it is in `now`.
fn merged(before: Values, now: Values, kept: Values) -> Values {
    fn pick<T: PartialEq>(before: T, now: T, kept: T) -> T {
        match before == now {
            true => kept,
            false => now,
        }
    }
    Values {
        hit_points: pick(before.hit_points, now.hit_points, kept.hit_points),
        shields: pick(before.shields, now.shields, kept.shields),
        energy: pick(before.energy, now.energy, kept.energy),
        amount: pick(before.amount, now.amount, kept.amount),
        invincible: pick(before.invincible, now.invincible, kept.invincible),
    }
}

#[cfg(test)]
mod test {
    use super::*;

    const MINERALS: u16 = 176;
    const OTHER_MINERALS: u16 = 177;

    fn holding(amount: u16) -> Values {
        Values {
            hit_points: 256,
            amount,
            ..Values::default()
        }
    }

    /// A mineral field at `(x, 64)` that started with `start` and has `now` left, if it is there.
    fn placed(x: i32, start: u16, now: Option<u16>) -> Placed {
        Placed {
            unit_type: MINERALS,
            x,
            y: 64,
            start: holding(start),
            now: now.map(|amount| PlacedNow {
                x,
                y: 64,
                values: holding(amount),
            }),
        }
    }

    fn filed(x: i32, amount: u16) -> Filed {
        Filed {
            unit_type: MINERALS,
            x,
            y: 64,
            start: holding(amount),
        }
    }

    fn left(x: i32, amount: u16) -> Fate {
        Fate::AsKept(PlacedNow {
            x,
            y: 64,
            values: holding(amount),
        })
    }

    #[test]
    fn what_the_file_left_alone_is_as_the_game_had_it() {
        let before = [placed(320, 1500, Some(1212)), placed(384, 1500, None)];
        let compared = compare(&before, &[filed(384, 1500), filed(320, 1500)]);
        assert_eq!(compared.fates, [Fate::Gone, left(320, 1212)]);
        assert_eq!(compared.still, [Some(1), Some(0)]);
        assert!(!compared.is_new(0) && !compared.is_new(1));
    }

    #[test]
    fn a_field_moved_in_the_file_is_where_the_file_has_it() {
        let compared = compare(&[placed(320, 1500, Some(1212))], &[filed(352, 1500)]);
        assert_eq!(compared.fates, [Fate::AsFiled]);
        assert_eq!(compared.still, [None]);
        assert!(compared.is_new(0));
    }

    #[test]
    fn a_field_added_in_the_file_is_there() {
        let before = [placed(320, 1500, Some(1500))];
        let compared = compare(&before, &[filed(320, 1500), filed(384, 1500)]);
        assert_eq!(compared.fates, [left(320, 1500), Fate::AsFiled]);
        assert!(compared.is_new(1));
    }

    #[test]
    fn a_field_removed_in_the_file_is_gone_whatever_was_left_of_it() {
        let compared = compare(&[placed(320, 1500, Some(8))], &[]);
        assert_eq!(compared.still, [None]);
    }

    #[test]
    fn the_file_wins_where_both_changed_the_same() {
        let before = [placed(320, 1500, Some(900)), placed(384, 1500, None)];
        let compared = compare(&before, &[filed(320, 5000), filed(384, 5000)]);
        assert_eq!(compared.fates, [left(320, 5000), Fate::AsFiled]);
    }

    #[test]
    fn what_the_file_changed_leaves_the_rest_as_it_was() {
        let mut critter = placed(320, 0, Some(0));
        critter.now = Some(PlacedNow {
            x: 500,
            y: 510,
            values: Values {
                hit_points: 100,
                ..Values::default()
            },
        });
        let mut now = filed(320, 0);
        now.start.invincible = true;
        let compared = compare(&[critter], &[now]);
        let kept = Fate::AsKept(PlacedNow {
            x: 500,
            y: 510,
            values: Values {
                hit_points: 100,
                invincible: true,
                ..Values::default()
            },
        });
        assert_eq!(compared.fates, [kept]);
    }

    #[test]
    fn each_field_is_taken_for_the_one_closest_to_it() {
        let before = [placed(320, 1500, Some(1)), placed(330, 1500, Some(2))];
        let compared = compare(&before, &[filed(331, 1500), filed(321, 1500)]);
        assert_eq!(compared.fates, [left(330, 2), left(320, 1)]);
    }

    #[test]
    fn a_field_made_another_kind_is_another_field() {
        let now = Filed {
            unit_type: OTHER_MINERALS,
            ..filed(320, 1500)
        };
        let compared = compare(&[placed(320, 1500, Some(8))], &[now]);
        assert_eq!(compared.fates, [Fate::AsFiled]);
    }
}
