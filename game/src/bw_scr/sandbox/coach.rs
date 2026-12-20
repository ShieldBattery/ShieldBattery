//! The coaching of a scenario: its moments (see [`crate::sandbox_scenario::ScenarioMoment`]), and
//! whether an attempt did what each asks in time.
//!
//! A moment comes up at its frame of a run and stays up for its window. One with a move mark is
//! done once the person gives a move, an attack-move or a right click on the ground within
//! [`MOVE_REACH`] of where the mark points, and one with a ring once they give an order aimed at a
//! unit it rings, while it is up; one whose window closes first is missed. A moment that marks
//! only a caption, a path or a key asks nothing that can be told done, and is only shown. The
//! commands are read as they run, so a command at the frame a window closes on still counts.
//!
//! How a run stands with its moments is plain data, cloned into each keyframe of the run like its
//! judge (see [`super::judge`]).

use super::scenario::UnitTag;
use crate::bw::commands::id;
use crate::sandbox_scenario::MomentResult;

/// How near to where a move mark points a move has to go to do it, in map pixels: three tiles.
const MOVE_REACH: i32 = 96;

/// A moment in this game's terms: units by their tags.
#[derive(Clone, Debug)]
pub struct Moment {
    pub frame: u32,
    pub window: u32,
    pub caption: Option<String>,
    pub marks: Vec<Mark>,
}

#[derive(Clone, Debug)]
pub enum Mark {
    Move {
        from: Option<(i32, i32)>,
        to: (i32, i32),
    },
    Ring {
        units: Vec<UnitTag>,
    },
    Path {
        points: Vec<(i32, i32)>,
    },
    Key {
        text: String,
    },
}

impl Moment {
    /// Whether it asks something that can be told done.
    pub fn is_checked(&self) -> bool {
        self.marks
            .iter()
            .any(|x| matches!(x, Mark::Move { .. } | Mark::Ring { .. }))
    }

    /// Whether it is up on frame `frame`.
    pub fn is_up(&self, frame: u32) -> bool {
        frame >= self.frame && frame <= self.frame.saturating_add(self.window)
    }
}

/// How a run stands with each moment: `None` while it is to come or up.
#[derive(Clone, Debug, Default)]
pub struct Coach {
    results: Vec<Option<MomentResult>>,
}

/// What a command a player gave aims at, as far as the coaching reads it.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
struct Aim {
    point: (i32, i32),
    /// The unit it is aimed at, by its unique id, if any.
    unit: Option<u32>,
}

/// What the order or right click `command` aims at, or `None` for another command.
fn aim(command: &[u8]) -> Option<Aim> {
    let u16_at = |at: usize| {
        Some(u16::from_le_bytes(
            command.get(at..at + 2)?.try_into().ok()?,
        ))
    };
    let u32_at = |at: usize| {
        Some(u32::from_le_bytes(
            command.get(at..at + 4)?.try_into().ok()?,
        ))
    };
    let point = (i32::from(u16_at(1)? as i16), i32::from(u16_at(3)? as i16));
    let unit = match *command.first()? {
        id::RIGHT_CLICK | id::TARGETED_ORDER => u32::from(u16_at(5)?),
        id::RIGHT_CLICK_EXTENDED | id::TARGETED_ORDER_EXTENDED => u32_at(5)?,
        _ => return None,
    };
    Some(Aim {
        point,
        unit: (unit != 0).then_some(unit),
    })
}

impl Coach {
    pub fn new(moments: &[Moment]) -> Coach {
        Coach {
            results: vec![None; moments.len()],
        }
    }

    /// Notes `command`, run on frame `frame` as the person, for the moments up then.
    pub fn note_command(&mut self, moments: &[Moment], frame: u32, command: &[u8]) {
        let Some(aim) = aim(command) else {
            return;
        };
        for (moment, result) in moments.iter().zip(&mut self.results) {
            if result.is_some() || !moment.is_up(frame) {
                continue;
            }
            let done = moment.marks.iter().any(|mark| match mark {
                Mark::Move { to, .. } => {
                    let (dx, dy) = (i64::from(aim.point.0 - to.0), i64::from(aim.point.1 - to.1));
                    aim.unit.is_none()
                        && dx * dx + dy * dy <= i64::from(MOVE_REACH) * i64::from(MOVE_REACH)
                }
                Mark::Ring { units } => aim.unit.is_some_and(|x| units.iter().any(|u| u.0 == x)),
                Mark::Path { .. } | Mark::Key { .. } => false,
            });
            if done {
                *result = Some(MomentResult::Done);
            }
        }
    }

    /// Closes the moments whose window has closed by frame `frame`.
    pub fn after_step(&mut self, moments: &[Moment], frame: u32) {
        for (moment, result) in moments.iter().zip(&mut self.results) {
            if result.is_none() && frame > moment.frame.saturating_add(moment.window) {
                *result = Some(match moment.is_checked() {
                    true => MomentResult::Missed,
                    false => MomentResult::Shown,
                });
            }
        }
    }

    /// How the run did at each moment, those still to come or up counted as shown.
    pub fn results(&self) -> Vec<MomentResult> {
        self.results
            .iter()
            .map(|x| x.unwrap_or(MomentResult::Shown))
            .collect()
    }

    /// How the run stands with moment `index`, `None` while it is to come or up.
    pub fn result(&self, index: usize) -> Option<MomentResult> {
        self.results.get(index).copied().flatten()
    }
}

/// How hints are shown while trying.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Hints {
    /// Every moment's.
    Always,
    /// Every moment's on the first attempts, then only those of the moments the last attempt
    /// missed and of those that ask nothing that can be told done, then none once the scenario is
    /// learned: its top level reached, or for a scenario without levels, an attempt passed.
    Fading,
    Off,
}

impl Hints {
    /// The name the app's settings keep it by.
    pub fn setting(self) -> &'static str {
        match self {
            Hints::Always => "always",
            Hints::Fading => "fading",
            Hints::Off => "off",
        }
    }

    /// The setting named `name`, if it is one.
    pub fn from_setting(name: &str) -> Option<Hints> {
        [Hints::Always, Hints::Fading, Hints::Off]
            .into_iter()
            .find(|x| x.setting() == name)
    }
}

/// How many attempts show every hint before hints start to fade.
const ATTEMPTS_WITH_EVERY_HINT: usize = 2;

/// Which moments show their hint in the next attempt, given the moment results of the attempts
/// before it (oldest first) and whether the scenario is `learned`.
pub fn hinted(
    moments: &[Moment],
    hints: Hints,
    history: &[Vec<MomentResult>],
    learned: bool,
) -> Vec<bool> {
    let every = |on| vec![on; moments.len()];
    match hints {
        Hints::Always => every(true),
        Hints::Off => every(false),
        Hints::Fading => {
            if learned {
                return every(false);
            }
            if history.len() < ATTEMPTS_WITH_EVERY_HINT {
                return every(true);
            }
            let last = history.last().map(|x| x.as_slice()).unwrap_or(&[]);
            moments
                .iter()
                .enumerate()
                .map(|(index, moment)| {
                    !moment.is_checked() || last.get(index) != Some(&MomentResult::Done)
                })
                .collect()
        }
    }
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn the_hints_setting_reads_back_as_the_app_keeps_it() {
        for hints in [Hints::Always, Hints::Fading, Hints::Off] {
            assert_eq!(Hints::from_setting(hints.setting()), Some(hints));
        }
        assert_eq!(Hints::from_setting("sometimes"), None);
    }

    fn moment(frame: u32, marks: Vec<Mark>) -> Moment {
        Moment {
            frame,
            window: 48,
            caption: None,
            marks,
        }
    }

    fn right_click(x: i16, y: i16, target: u32) -> Vec<u8> {
        let mut command = vec![id::RIGHT_CLICK_EXTENDED];
        command.extend_from_slice(&x.to_le_bytes());
        command.extend_from_slice(&y.to_le_bytes());
        command.extend_from_slice(&target.to_le_bytes());
        command.extend_from_slice(&[0xe4, 0, 0]);
        command
    }

    #[test]
    fn a_move_near_the_mark_in_the_window_does_a_moment() {
        let moments = [moment(
            100,
            vec![Mark::Move {
                from: None,
                to: (500, 500),
            }],
        )];
        let mut coach = Coach::new(&moments);
        coach.note_command(&moments, 90, &right_click(500, 500, 0));
        assert_eq!(coach.result(0), None, "before the window");
        coach.note_command(&moments, 120, &right_click(700, 500, 0));
        assert_eq!(coach.result(0), None, "too far");
        coach.note_command(&moments, 148, &right_click(560, 560, 0));
        assert_eq!(coach.result(0), Some(MomentResult::Done));
    }

    #[test]
    fn a_ring_is_done_by_an_order_on_a_unit_it_rings() {
        let moments = [moment(
            0,
            vec![Mark::Ring {
                units: vec![UnitTag(9)],
            }],
        )];
        let mut coach = Coach::new(&moments);
        coach.note_command(&moments, 5, &right_click(1, 1, 8));
        assert_eq!(coach.result(0), None);
        coach.note_command(&moments, 6, &right_click(1, 1, 9));
        assert_eq!(coach.result(0), Some(MomentResult::Done));
    }

    #[test]
    fn a_window_closed_misses_a_checked_moment_and_shows_the_others() {
        let moments = [
            moment(
                0,
                vec![Mark::Move {
                    from: None,
                    to: (0, 0),
                }],
            ),
            moment(0, vec![Mark::Key { text: "S".into() }]),
            moment(500, vec![]),
        ];
        let mut coach = Coach::new(&moments);
        coach.after_step(&moments, 49);
        assert_eq!(coach.result(0), Some(MomentResult::Missed));
        assert_eq!(coach.result(1), Some(MomentResult::Shown));
        assert_eq!(coach.result(2), None);
        assert_eq!(
            coach.results(),
            [
                MomentResult::Missed,
                MomentResult::Shown,
                MomentResult::Shown
            ]
        );
    }

    #[test]
    fn hints_fade_after_the_first_attempts_and_stop_once_learned() {
        let moments = [
            moment(
                0,
                vec![Mark::Move {
                    from: None,
                    to: (0, 0),
                }],
            ),
            moment(
                10,
                vec![Mark::Move {
                    from: None,
                    to: (0, 0),
                }],
            ),
            moment(20, vec![]),
        ];
        let missed_second = vec![
            MomentResult::Done,
            MomentResult::Missed,
            MomentResult::Shown,
        ];
        assert_eq!(
            hinted(&moments, Hints::Fading, &[], false),
            [true, true, true]
        );
        assert_eq!(
            hinted(
                &moments,
                Hints::Fading,
                std::slice::from_ref(&missed_second),
                false
            ),
            [true, true, true]
        );
        let two = [missed_second.clone(), missed_second.clone()];
        assert_eq!(
            hinted(&moments, Hints::Fading, &two, false),
            [false, true, true]
        );
        assert_eq!(hinted(&moments, Hints::Fading, &two, true), [false; 3]);
        assert_eq!(hinted(&moments, Hints::Always, &two, true), [true; 3]);
        assert_eq!(hinted(&moments, Hints::Off, &[], false), [false; 3]);
    }
}
