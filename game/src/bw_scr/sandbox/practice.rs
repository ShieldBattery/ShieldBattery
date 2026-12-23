//! Practicing from a moment of a replay: the replay's position at that moment taken as a scenario,
//! and its players' commands from there on played back in the game rebuilt from it.
//!
//! In the replay, the position is captured at the frame the viewer asks at (see
//! [`scenario::capture_replay`]), with the tag each unit had and what each player had selected
//! and in their control groups. The replay is then followed on for a while (see [`follow`]), and
//! every command its players give that acts on units is kept, with what each unit it names was as
//! the command ran: its owner, type and place. All of it is the scenario's [`ReplaySource`], which
//! goes to the app to open a sandbox game of, straight in Try.
//!
//! In the game rebuilt from the position, each side the replay plays has the replay's commands
//! played back as a script of its own (see [`super::playback`]), each tag a command names swapped
//! for the unit standing in for it there: the unit rebuilt from the one there was at the moment,
//! or the nearest one of the same owner and type to where the replay's was. Its units are sent on
//! where an order no longer makes sense, as a recorded side's are, and once the replay's commands
//! run out, or the game has drifted from the replay's, the side does what its end says: hunt,
//! unless the scenario says otherwise. Watching the scenario shows the replay's own run, every
//! player's commands played back as they are.
//!
//! The person can play the moment as another of its players instead (see [`swapped`]), which
//! the app opens as a game of its own.

use std::sync::Arc;

use base64::prelude::{BASE64_STANDARD, Engine as _};

use super::playback::{Script, ScriptCommand, SideRules, Then};
use super::scenario::{self, UnitTag};
use crate::bw_scr::BwScr;
use crate::sandbox_scenario::{
    ControlledBy, PlayerKind, Point, ReplaySource, ReplayUnit, Scenario, ScenarioUnit,
};

pub(super) use super::playback::NO_OWNER;

mod follow;
#[cfg(debug_assertions)]
mod notes;

#[cfg(debug_assertions)]
pub use follow::ask_replay_capture;
pub use follow::{
    Failure, Shown, after_frame, begin, cancel, failed, replay_command, replay_frame, shown,
};
#[cfg(debug_assertions)]
pub(super) use notes::note_run_frame;
#[cfg(debug_assertions)]
pub use notes::{DebugFollow, note_runs_to};

// ---- In the game rebuilt from the replay's position ----

/// The replay the launched scenario was taken from, if it was.
pub(super) fn source() -> Option<&'static ReplaySource> {
    scenario::launched_scenario()?.from_replay.as_ref()
}

/// Every player of the launched scenario, by their game player id, if it was taken from a replay.
pub(super) fn all_players() -> Option<Vec<u8>> {
    source()?;
    Some(scenario::slot_players().into_iter().flatten().collect())
}

/// How many frames of the replay after the moment the launched scenario holds, if it was taken
/// from one.
pub(super) fn replay_frames() -> Option<u32> {
    source().map(|x| x.frames)
}

/// The replay's commands of each of the sides `sides` from the moment the launched scenario was
/// taken at, to be played back in a run from its start, if it was taken from a replay: a script
/// for each side, with the side's units sent on as a recorded side's are, and handed over to what
/// its `Then` says once the replay's commands run out or the run drifts from the replay's.
pub(super) unsafe fn side_scripts(bw: &BwScr, sides: &[(u8, Then)]) -> Vec<Arc<Script>> {
    let frames = replay_frames().unwrap_or(0);
    sides
        .iter()
        .filter_map(|&(player, then)| {
            let script = unsafe { replay_script(bw, &[player])? };
            Some(Arc::new(Script {
                side: Some(SideRules {
                    player,
                    frames,
                    then,
                    hands_over: true,
                }),
                ..Arc::unwrap_or_clone(script)
            }))
        })
        .collect()
}

/// The replay's commands of the game players `players` from the moment the launched scenario was
/// taken at, played back as they are, to be played back in a run from its start, if it was taken
/// from a replay.
pub(super) unsafe fn replay_script(bw: &BwScr, players: &[u8]) -> Option<Arc<Script>> {
    let source = source()?;
    let slot_players = scenario::slot_players();
    let player_id = |index: u8| slot_players.get(usize::from(index)).copied().flatten();
    let start = source
        .unit_tags
        .iter()
        .enumerate()
        .filter(|x| *x.1 != 0)
        .filter_map(|(index, &tag)| unsafe {
            let unit = scenario::rebuilt_unit(bw, index as u32)?;
            Some((tag, UnitTag::of(bw, unit)?.0))
        })
        .collect();
    let states = source
        .players
        .iter()
        .enumerate()
        .filter_map(|(index, state)| {
            let player = player_id(index as u8).filter(|x| players.contains(x))?;
            Some((player, state.clone()))
        })
        .collect();
    let commands = source
        .commands
        .iter()
        .filter_map(|command| {
            let player = player_id(command.player).filter(|x| players.contains(x))?;
            Some(ScriptCommand {
                frame: command.frame,
                player,
                bytes: BASE64_STANDARD.decode(&command.bytes).ok()?,
                units: command
                    .units
                    .iter()
                    .map(|&ReplayUnit(tag, owner, unit_type, x, y)| {
                        let owner = match owner {
                            NO_OWNER => NO_OWNER,
                            index => player_id(index).unwrap_or(NO_OWNER),
                        };
                        ReplayUnit(tag, owner, unit_type, x, y)
                    })
                    .collect(),
            })
        })
        .collect();
    Some(Arc::new(Script {
        start,
        states,
        commands,
        side: None,
    }))
}

/// `scenario` played as its player `other` rather than as its local player, for a scenario taken
/// from a replay: the two change places in its players, and everything naming either by its index
/// names the other. The local player's side is the one the replay plays then, controlled as
/// `opponent` says, and the view starts on the new local player's units. `None` for a scenario
/// with goals, coaching or a reference run of its own, which are all of the local player's, or one
/// with no player `other`.
pub(super) fn swapped(
    scenario: &Scenario,
    other: usize,
    opponent: ControlledBy,
) -> Option<Scenario> {
    if other == 0
        || other >= scenario.players.len()
        || !scenario.goals.is_empty()
        || scenario.levels.is_some()
        || scenario.reference.is_some()
        || !scenario.moments.is_empty()
    {
        return None;
    }
    let swap = |index: u8| match usize::from(index) {
        0 => other as u8,
        x if x == other => 0,
        _ => index,
    };
    let mut scenario = scenario.clone();
    scenario.players.swap(0, other);
    let you = &mut scenario.players[0];
    you.kind = PlayerKind::You;
    you.ai_off = false;
    you.controlled_by = None;
    you.recording = None;
    you.rules = None;
    you.replay_end = None;
    let them = &mut scenario.players[other];
    them.kind = PlayerKind::Computer;
    them.ai_off = true;
    them.controlled_by = Some(match scenario.from_replay.is_some() {
        true => opponent,
        false => ControlledBy::HoldStill,
    });
    them.recording = None;
    them.rules = None;
    them.replay_end = None;
    for unit in &mut scenario.units {
        unit.owner = swap(unit.owner);
        for player in unit
            .state
            .parasited_by
            .iter_mut()
            .chain(unit.state.blinded_by.iter_mut())
        {
            *player = swap(*player);
        }
    }
    if let Some(source) = scenario.from_replay.as_mut() {
        if other < source.players.len() {
            source.players.swap(0, other);
        }
        for command in &mut source.commands {
            command.player = swap(command.player);
            for unit in &mut command.units {
                if unit.1 != NO_OWNER {
                    unit.1 = swap(unit.1);
                }
            }
        }
    }
    if let Some(camera) = view_over(&scenario, 0) {
        scenario.camera = camera;
    }
    Some(scenario)
}

/// The size of the view a scenario's camera is placed for, in map pixels: the game's at 640x480.
const VIEW: (i32, i32) = (640, 400);

/// Moves the camera of a scenario taken from a replay over the units of the player practicing, its
/// first, where the replay's view shows none of them: the replay may have been watched from any
/// player's side, and the moment opens as this one's.
pub(super) fn view_own_side(scenario: &mut Scenario) {
    let camera = scenario.camera;
    let in_view = scenario.units.iter().any(|unit| {
        unit.owner == 0
            && (camera.x..camera.x + VIEW.0).contains(&unit.x)
            && (camera.y..camera.y + VIEW.1).contains(&unit.y)
    });
    if !in_view && let Some(over) = view_over(scenario, 0) {
        scenario.camera = over;
    }
}

/// The units.dat ids of the town halls: the Command Center, the Hatchery, the Lair, the Hive and
/// the Nexus.
const TOWN_HALLS: [u16; 5] = [0x6a, 0x83, 0x84, 0x85, 0x9a];

/// How far from a town hall a unit of its owner counts as at its base, in map pixels.
const BASE_REACH: i64 = 384;

/// Where the view starts over the units of the scenario's player `player`: centered on their main
/// building, the town hall with the most of their units at its base (the first listed of those
/// with as many), or on the middle of their units where they have no town hall; kept on the map.
/// `None` where they have no units.
fn view_over(scenario: &Scenario, player: u8) -> Option<Point> {
    let (x, y) = center_over(scenario, player)?;
    let width = i32::from(scenario.map.width) * 32;
    let height = i32::from(scenario.map.height) * 32;
    Some(Point {
        x: (x - VIEW.0 / 2).clamp(0, (width - VIEW.0).max(0)),
        y: (y - VIEW.1 / 2).clamp(0, (height - VIEW.1).max(0)),
    })
}

/// The map pixel the view over the units of the scenario's player `player` is centered on (see
/// [`view_over`]), or `None` where they have no units.
pub(super) fn center_over(scenario: &Scenario, player: u8) -> Option<(i32, i32)> {
    let units: Vec<_> = scenario
        .units
        .iter()
        .filter(|x| x.owner == player)
        .collect();
    if units.is_empty() {
        return None;
    }
    let at_base = |hall: &ScenarioUnit| {
        units
            .iter()
            .filter(|x| {
                let dx = i64::from(x.x - hall.x);
                let dy = i64::from(x.y - hall.y);
                dx * dx + dy * dy <= BASE_REACH * BASE_REACH
            })
            .count()
    };
    let mut main: Option<(&ScenarioUnit, usize)> = None;
    for &hall in units.iter().filter(|x| TOWN_HALLS.contains(&x.unit_type)) {
        let count = at_base(hall);
        if main.is_none_or(|(_, most)| count > most) {
            main = Some((hall, count));
        }
    }
    Some(match main {
        Some((hall, _)) => (hall.x, hall.y),
        None => {
            let count = units.len() as i64;
            let x = units.iter().map(|x| i64::from(x.x)).sum::<i64>() / count;
            let y = units.iter().map(|x| i64::from(x.y)).sum::<i64>() / count;
            (x as i32, y as i32)
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sandbox_scenario::ScenarioGoals;

    const REPLAY_SAMPLE: &str =
        include_str!("../../../../common/sandbox/scenario-replay-sample.json");

    /// The replay sample as a scenario practiced from the moment: no goals, coaching or run of
    /// its own.
    fn cut() -> Scenario {
        let mut scenario: Scenario = serde_json::from_str(REPLAY_SAMPLE).expect("The sample reads");
        scenario.goals = ScenarioGoals::default();
        scenario.levels = None;
        scenario.reference = None;
        scenario.moments.clear();
        scenario
    }

    #[test]
    fn swapping_sides_plays_the_other_player_and_the_replay_plays_the_local_one() {
        let scenario = cut();
        let swapped = swapped(&scenario, 1, ControlledBy::Replay).expect("swapped");
        assert_eq!(swapped.players[0].race, scenario.players[1].race);
        assert_eq!(swapped.players[0].kind, PlayerKind::You);
        assert_eq!(swapped.players[0].controlled_by, None);
        assert_eq!(swapped.players[1].race, scenario.players[0].race);
        assert_eq!(swapped.players[1].kind, PlayerKind::Computer);
        assert_eq!(swapped.players[1].controlled_by, Some(ControlledBy::Replay));
        assert_eq!(swapped.players[0].team, scenario.players[1].team);
        for (before, after) in scenario.units.iter().zip(&swapped.units) {
            let owner = match before.owner {
                0 => 1,
                1 => 0,
                other => other,
            };
            assert_eq!(after.owner, owner);
            assert_eq!(
                (after.x, after.y, after.unit_type),
                (before.x, before.y, before.unit_type)
            );
        }
        let source = scenario.from_replay.as_ref().unwrap();
        let after = swapped.from_replay.as_ref().unwrap();
        assert_eq!(after.players[0], source.players[1]);
        for (before, after) in source.commands.iter().zip(&after.commands) {
            assert_eq!(after.player, 1 - before.player);
            assert_eq!(after.bytes, before.bytes);
        }
        // Swapped back, it is the scenario it was, but for where the view starts and what the
        // replay's side was set to do once its commands run out.
        let mut back = super::swapped(&swapped, 1, ControlledBy::Replay).expect("swapped back");
        back.camera = scenario.camera;
        back.players[1].replay_end = scenario.players[1].replay_end;
        back.players[1].ai_off = scenario.players[1].ai_off;
        assert_eq!(back, scenario);
    }

    #[test]
    fn a_moment_opens_viewing_your_units_where_the_replay_viewed_none_of_them() {
        let mut scenario = cut();
        let over = view_over(&scenario, 0).expect("units");
        let kept = Point {
            x: over.x + 8,
            y: over.y + 8,
        };
        scenario.camera = kept;
        view_own_side(&mut scenario);
        assert_eq!((scenario.camera.x, scenario.camera.y), (kept.x, kept.y));

        let other = view_over(&scenario, 1).expect("units");
        scenario.camera = other;
        let shows_yours = scenario.units.iter().any(|x| {
            x.owner == 0
                && (other.x..other.x + VIEW.0).contains(&x.x)
                && (other.y..other.y + VIEW.1).contains(&x.y)
        });
        assert!(!shows_yours, "the sample's sides stand apart");
        view_own_side(&mut scenario);
        assert_eq!((scenario.camera.x, scenario.camera.y), (over.x, over.y));
    }

    #[test]
    fn a_moment_opens_viewing_the_main_building_of_a_side_with_two_bases() {
        let mut scenario = cut();
        let hatchery = scenario
            .units
            .iter()
            .find(|x| x.owner == 0 && x.unit_type == 0x83)
            .expect("the sample's Hatchery")
            .clone();
        // A second Hatchery far off with a lone Drone beside it, and the main's units as they are.
        let mut natural = hatchery.clone();
        natural.index = 100;
        natural.x = 3000;
        natural.y = 3000;
        let mut drone = natural.clone();
        drone.index = 101;
        drone.unit_type = 0x29;
        drone.x += 40;
        scenario.units.push(natural.clone());
        scenario.units.push(drone);
        let camera = view_over(&scenario, 0).expect("units");
        assert_eq!(
            (camera.x, camera.y),
            (hatchery.x - VIEW.0 / 2, hatchery.y - VIEW.1 / 2)
        );

        // Listed first or not, the base with more units is the main one.
        scenario.units.retain(|x| x.index != hatchery.index);
        scenario.units.insert(0, hatchery.clone());
        let units = scenario.units.clone();
        scenario.units = units
            .iter()
            .filter(|x| x.index == natural.index)
            .chain(units.iter().filter(|x| x.index != natural.index))
            .cloned()
            .collect();
        let camera = view_over(&scenario, 0).expect("units");
        assert_eq!(
            (camera.x, camera.y),
            (hatchery.x - VIEW.0 / 2, hatchery.y - VIEW.1 / 2)
        );

        // With no town hall, the middle of the side's units.
        scenario
            .units
            .retain(|x| x.owner != 0 || !TOWN_HALLS.contains(&x.unit_type));
        let units: Vec<_> = scenario.units.iter().filter(|x| x.owner == 0).collect();
        let x = units.iter().map(|x| x.x).sum::<i32>() / units.len() as i32;
        let y = units.iter().map(|x| x.y).sum::<i32>() / units.len() as i32;
        let camera = view_over(&scenario, 0).expect("units");
        assert_eq!((camera.x, camera.y), (x - VIEW.0 / 2, y - VIEW.1 / 2));
    }

    #[test]
    fn swapping_sides_can_have_the_other_side_hold_still_and_puts_the_view_on_your_units() {
        let swapped = swapped(&cut(), 1, ControlledBy::HoldStill).expect("swapped");
        assert_eq!(
            swapped.players[1].controlled_by,
            Some(ControlledBy::HoldStill)
        );
        let camera = view_over(&swapped, 0).expect("units");
        assert_eq!((swapped.camera.x, swapped.camera.y), (camera.x, camera.y));
        let units: Vec<_> = swapped.units.iter().filter(|x| x.owner == 0).collect();
        let x = units.iter().map(|x| x.x).sum::<i32>() / units.len() as i32;
        assert!(camera.x <= x && x <= camera.x + VIEW.0);
    }

    #[test]
    fn a_scenario_with_goals_or_no_other_player_isnt_swapped() {
        let mut with_goals = cut();
        with_goals.goals = serde_json::from_str::<Scenario>(REPLAY_SAMPLE)
            .unwrap()
            .goals;
        assert!(swapped(&with_goals, 1, ControlledBy::Replay).is_none());
        assert!(swapped(&cut(), 0, ControlledBy::Replay).is_none());
        assert!(swapped(&cut(), 5, ControlledBy::Replay).is_none());
    }
}
