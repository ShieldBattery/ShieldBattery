//! Following a replay from a moment of it: taking its position there as a scenario, and keeping
//! the commands its players give over the [`FOLLOW_SECONDS`] after it with what each unit they
//! name was.
//!
//! The viewer asks for it at the frame the replay shows (see [`begin`]). The position is taken at
//! the start of that frame's logic step, before its commands run, which is the position shown
//! while the replay is paused on it. The replay is then simulated on to the end of what is
//! followed as fast as BW fast-forwards (see [`crate::replay_seek::fast_forward_to`]), or played at
//! its fastest speed where it can't be, every frame stepped with its commands, which is when
//! they are kept. Once followed, the replay goes back to the moment, paused, and the scenario is
//! sent to the app to open a sandbox game of (see [`finish`]); nothing reaches the replay's
//! playback controls meanwhile.
//!
//! Debug builds can also have the units of the replay and of runs of a scenario taken from one
//! noted every second, for comparing them.

use std::time::Instant;

use base64::prelude::{BASE64_STANDARD, Engine as _};
use parking_lot::Mutex;

use super::super::playback::{player_state, units_named};
use super::super::scenario;
use crate::app_messages::SandboxPractise;
use crate::bw::players::StormPlayerId;
use crate::bw::unit::Unit;
use crate::bw::{self, Bw};
use crate::bw_scr::BwScr;
use crate::bw_scr::replay_playback::ReplayCommand as PlaybackCommand;
use crate::game_thread::{self, GameThreadMessage};
use crate::sandbox_scenario::{ReplayCommand, ReplaySource, Scenario};

/// How long after the moment the replay is followed, at most: its end comes first in a replay
/// that ends sooner.
pub const FOLLOW_SECONDS: i64 = 180;

/// The speed ladder's place and multiplier the replay is played at to be followed where it can't
/// be fast-forwarded: its fastest.
const FALLBACK_SPEED: (u32, u32) = (6, 16);

/// Where practising from a moment of the replay stands.
enum Stage {
    /// The replay is followed from the moment.
    Following(Box<Follow>),
    /// The scenario was sent to the app, which opens the sandbox game.
    Opening,
    /// The app couldn't open the sandbox game, or the position couldn't be taken.
    Failed(Failure),
}

/// Why practising from the moment didn't come about.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Failure {
    /// The replay's position couldn't be taken as a scenario.
    NotTaken,
    /// The app found no map file for the replay.
    MapNotFound,
    /// The app couldn't open the sandbox game.
    NotOpened,
}

/// A follow of the replay asked for.
struct Follow {
    /// The game player id the person plays as.
    side: u8,
    /// The frame the position is taken at, once the step it is taken at has been reached: the one
    /// asked for, or the next one stepped.
    at: Option<u32>,
    /// How far after `at` the replay is followed, in frames; worked out as the position is taken
    /// when it isn't given.
    frames: Option<u32>,
    /// The speed the replay was playing at, to be put back once it is paused at the moment again.
    speed: (u32, u32),
    /// Whether the replay is played at its fastest speed, since it can't be fast-forwarded.
    played: bool,
    began: Instant,
    taken: Option<Taken>,
    #[cfg(debug_assertions)]
    debug: Option<super::notes::DebugFollow>,
}

/// The position taken, and what has been followed of the replay since.
struct Taken {
    scenario: Scenario,
    /// The scenario index of each game player id.
    index_of: [Option<u8>; 8],
    commands: Vec<ReplayCommand>,
    #[cfg(debug_assertions)]
    simplified: Vec<(String, u32)>,
}

/// Kept through SC:R starting the replay over for a seek it makes itself, which goes back to the
/// moment where the replay can't seek by keyframe: one game process plays one replay.
static STAGE: Mutex<Option<Stage>> = Mutex::new(None);

/// What the viewer is shown of practising from the moment: how far the replay has been followed,
/// as a part of the way to the end of the follow, or what came of it.
#[derive(Copy, Clone, Debug, PartialEq)]
pub enum Shown {
    Preparing(f32),
    Opening,
    Failed(Failure),
}

/// What the viewer is shown of practising from the moment, the replay being at frame `frame`, or
/// `None` while nothing is asked.
pub fn shown(frame: u32) -> Option<Shown> {
    Some(match STAGE.lock().as_ref()? {
        Stage::Following(follow) => Shown::Preparing(progress(follow.at, follow.frames, frame)),
        Stage::Opening => Shown::Opening,
        Stage::Failed(failure) => Shown::Failed(*failure),
    })
}

/// How far along a follow of `frames` frames from `at` is, the replay at `frame`, from 0 to 1: 0
/// until the position is taken.
fn progress(at: Option<u32>, frames: Option<u32>, frame: u32) -> f32 {
    let done = match (at, frames) {
        (Some(at), Some(frames)) if frames > 0 => frame.saturating_sub(at) as f32 / frames as f32,
        _ => 0.0,
    };
    done.clamp(0.0, 1.0)
}

/// Asks for the position of the replay at the next frame it steps to be taken as a scenario
/// played as the game player `side`, and the replay followed from there, the commands of its
/// players kept (see the module's docs). `speed` is the speed ladder place and multiplier the
/// replay plays at, which it is left at once paused at the moment again. The replay has to be
/// playing for the position to be taken. Returns whether it was asked: not while something is
/// asked already.
pub fn begin(side: u8, speed: (u32, u32)) -> bool {
    let mut stage = STAGE.lock();
    if matches!(*stage, Some(Stage::Following(_) | Stage::Opening)) {
        return false;
    }
    info!("Practise: player {side} from the next frame stepped asked for");
    *stage = Some(Stage::Following(Box::new(Follow {
        side,
        at: None,
        frames: None,
        speed,
        played: false,
        began: Instant::now(),
        taken: None,
        #[cfg(debug_assertions)]
        debug: None,
    })));
    true
}

/// Asks for the position at frame `at` of the replay to be taken, and `frames` frames after it
/// followed, the result written to a file rather than sent to the app (see
/// [`super::notes::DebugFollow`]). Asked before the replay reaches the frame.
#[cfg(debug_assertions)]
pub fn ask_replay_capture(side: u8, at: u32, frames: u32, debug: super::notes::DebugFollow) {
    info!("Practise: capture of player {side} at frame {at} asked for, {frames} frames followed");
    *STAGE.lock() = Some(Stage::Following(Box::new(Follow {
        side,
        at: Some(at),
        frames: Some(frames),
        speed: (6, 1),
        played: false,
        began: Instant::now(),
        taken: None,
        debug: Some(debug),
    })));
}

/// Stops following the replay, or puts away what came of practising from it. Returns the playback
/// commands that put the replay back at the moment, paused, for the caller to send.
pub fn cancel() -> Vec<PlaybackCommand> {
    let mut stage = STAGE.lock();
    match stage.take() {
        Some(Stage::Following(follow)) => {
            info!(
                "Practise: following from frame {:?} canceled after {:?}",
                follow.at,
                follow.began.elapsed()
            );
            back_to_the_moment(&follow)
        }
        // The app is opening the game already; what it does next is its own.
        Some(Stage::Opening) => {
            *stage = Some(Stage::Opening);
            Vec::new()
        }
        Some(Stage::Failed(_)) | None => Vec::new(),
    }
}

/// Takes in the app's word that the sandbox game couldn't be opened.
pub fn failed(failure: Failure) {
    let mut stage = STAGE.lock();
    if matches!(*stage, Some(Stage::Opening)) {
        warn!("Practise: the app couldn't open the sandbox game: {failure:?}");
        *stage = Some(Stage::Failed(failure));
    }
}

/// The playback commands that pause the replay and have it go back to the moment the position was
/// taken at, the speed it played at before put back.
fn back_to_the_moment(follow: &Follow) -> Vec<PlaybackCommand> {
    let (speed_index, multiplier) = follow.speed;
    let mut commands = vec![PlaybackCommand::Speed {
        speed_index,
        multiplier,
        paused: true,
    }];
    if let Some(at) = follow.at {
        commands.push(PlaybackCommand::Seek { frame: at });
    }
    commands
}

/// Takes the position, follows the replay, or finishes following it, as due at the start of the
/// replay's frame `frame`, before its commands run.
pub unsafe fn replay_frame(bw: &BwScr, frame: u32) {
    unsafe {
        let mut stage = STAGE.lock();
        let Some(Stage::Following(follow)) = stage.as_mut() else {
            return;
        };
        let at = *follow.at.get_or_insert(frame);
        if frame < at {
            return;
        }
        if follow.taken.is_none() {
            if frame > at {
                warn!("Practise: the replay was at frame {frame} past {at}; nothing taken");
                *stage = Some(Stage::Failed(Failure::NotTaken));
                return;
            }
            let Some(taken) = take(bw, follow.side) else {
                warn!("Practise: the replay's position couldn't be taken");
                *stage = Some(Stage::Failed(Failure::NotTaken));
                return;
            };
            follow.taken = Some(taken);
            let frames = *follow.frames.get_or_insert_with(|| follow_frames(bw, at));
            if frames > 0 && !crate::replay_seek::fast_forward_to(at + frames) {
                info!("Practise: the replay can't be fast-forwarded; it is played at its fastest");
                follow.played = true;
                bw.send_replay_command(PlaybackCommand::Speed {
                    speed_index: FALLBACK_SPEED.0,
                    multiplier: FALLBACK_SPEED.1,
                    paused: false,
                });
            }
        }
        #[cfg(debug_assertions)]
        if let (Some(debug), Some(taken)) = (follow.debug.as_mut(), follow.taken.as_ref()) {
            debug.note(bw, frame - at, follow.frames.unwrap_or(0), &taken.index_of);
        }
        if frame - at >= follow.frames.unwrap_or(0)
            && let Some(Stage::Following(follow)) = stage.take()
        {
            drop(stage);
            finish(bw, *follow, frame - at);
        }
    }
}

/// Finishes following the replay once it has played to its end short of the frames followed,
/// where its frame steps stop with no frame left to finish at. Called every frame drawn.
pub unsafe fn after_frame(bw: &BwScr) {
    unsafe {
        let mut stage = STAGE.lock();
        let Some(Stage::Following(follow)) = stage.as_mut() else {
            return;
        };
        let (Some(at), Some(_)) = (follow.at, follow.taken.as_ref()) else {
            return;
        };
        if !crate::replay_seek::replay_ended(bw) {
            return;
        }
        let frame = bw.rollback_frame_count().unwrap_or(at);
        if let Some(Stage::Following(follow)) = stage.take() {
            drop(stage);
            finish(bw, *follow, frame.saturating_sub(at));
        }
    }
}

/// How many frames after `at` the replay is followed (see [`follow_length`]).
unsafe fn follow_frames(bw: &BwScr, at: u32) -> u32 {
    unsafe {
        let header = bw.replay_header();
        let end = (!header.is_null()).then(|| (*header).replay_end_frame);
        follow_length(at, end)
    }
}

/// How many frames after `at` a replay ending at frame `end` is followed: [`FOLLOW_SECONDS`], or
/// up to its last frame if it ends sooner. Fast-forwarding to its last frame would end it, past
/// where the follow can finish.
fn follow_length(at: u32, end: Option<u32>) -> u32 {
    let wanted = overlay_ui::playback_controls::seconds_to_frames(FOLLOW_SECONDS, 6);
    let wanted = u32::try_from(wanted).unwrap_or(u32::MAX);
    match end {
        Some(end) => wanted.min(end.saturating_sub(1).saturating_sub(at)),
        None => wanted,
    }
}

/// Keeps `command`, which the replay's storm player `storm` gave at the replay's frame
/// `command_frame`, as it is about to run, if it is one followed. Returns whether it is to run.
pub unsafe fn replay_command(bw: &BwScr, storm: u8, command_frame: u32, command: &[u8]) -> bool {
    unsafe {
        let mut stage = STAGE.lock();
        let Some(Stage::Following(follow)) = stage.as_mut() else {
            return true;
        };
        let (Some(at), Some(frames)) = (follow.at, follow.frames) else {
            return true;
        };
        let Some(taken) = follow.taken.as_mut() else {
            return true;
        };
        if command_frame < at || command_frame >= at + frames {
            return true;
        }
        let Some(player) = bw.unique_player_for_storm(StormPlayerId(storm)) else {
            return true;
        };
        let Some(index) = taken.index_of.get(usize::from(player)).copied().flatten() else {
            return true;
        };
        #[cfg(debug_assertions)]
        if follow
            .debug
            .as_ref()
            .is_some_and(|x| x.drop_side && player == follow.side)
        {
            return false;
        }
        if !command
            .first()
            .is_some_and(|&x| super::super::control::acts_on_units(x))
        {
            return true;
        }
        let index_of = taken.index_of;
        let units = units_named(bw, command, |player| {
            index_of.get(usize::from(player)).copied().flatten()
        });
        taken.commands.push(ReplayCommand {
            frame: command_frame - at,
            player: index,
            bytes: BASE64_STANDARD.encode(command),
            units,
        });
        true
    }
}

/// Takes the replay's position as a scenario played as `side`.
unsafe fn take(bw: &BwScr, side: u8) -> Option<Taken> {
    unsafe {
        let captured = scenario::capture_replay(bw, side)?;
        let array = bw.unit_array()?;
        let mut index_of = [None; 8];
        for (i, &id) in captured.player_ids.iter().enumerate() {
            if let Some(slot) = index_of.get_mut(usize::from(id)) {
                *slot = Some(i as u8);
            }
        }
        let mut unit_tags = vec![0; captured.scenario.units.len()];
        for (&address, &index) in &captured.indexes {
            if let (Some(unit), Some(tag)) = (
                Unit::from_ptr(address as *mut bw::Unit),
                unit_tags.get_mut(index as usize),
            ) {
                *tag = array.to_unique_id(unit);
            }
        }
        let game = bw.game();
        let players = captured
            .player_ids
            .iter()
            .map(|&id| player_state(bw, id))
            .collect();
        let mut scenario = captured.scenario;
        super::view_own_side(&mut scenario);
        scenario.from_replay = Some(ReplaySource {
            frame: (*game).frame_count,
            frames: 0,
            unit_tags,
            players,
            commands: Vec::new(),
        });
        info!(
            "Practise: took frame {} as player {side}: {} units, players {:?}, simplified {:?}",
            (*game).frame_count,
            scenario.units.len(),
            captured.player_ids,
            captured.simplified,
        );
        Some(Taken {
            scenario,
            index_of,
            commands: Vec::new(),
            #[cfg(debug_assertions)]
            simplified: captured
                .simplified
                .iter()
                .map(|(state, count)| (format!("{state:?}"), *count))
                .collect(),
        })
    }
}

/// Ends the follow, `followed` frames after the moment: the replay goes back to the moment, and
/// the scenario, with what its players did over those frames, goes to the app.
unsafe fn finish(bw: &BwScr, follow: Follow, followed: u32) {
    unsafe {
        for command in back_to_the_moment(&follow) {
            bw.send_replay_command(command);
        }
        let Some(mut taken) = follow.taken else {
            return;
        };
        if let Some(source) = taken.scenario.from_replay.as_mut() {
            source.frames = followed;
            source.commands = std::mem::take(&mut taken.commands);
        }
        info!(
            "Practise: followed {followed} frames from frame {:?} in {:?}{}: {} commands kept",
            follow.at,
            follow.began.elapsed(),
            match follow.played {
                true => ", played at the fastest speed",
                false => "",
            },
            taken
                .scenario
                .from_replay
                .as_ref()
                .map_or(0, |x| x.commands.len()),
        );
        #[cfg(debug_assertions)]
        if let Some(debug) = follow.debug {
            debug.write(follow.side, &taken.scenario, &taken.simplified);
            return;
        }
        *STAGE.lock() = Some(Stage::Opening);
        game_thread::send_game_msg_to_async(GameThreadMessage::SandboxPractise(Box::new(
            SandboxPractise {
                scenario: Box::new(taken.scenario),
            },
        )));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_follow_runs_three_minutes_or_to_the_frame_before_the_replay_ends() {
        // Three minutes at fastest's 42 ms frames.
        assert_eq!(follow_length(1000, None), 4285);
        assert_eq!(follow_length(1000, Some(100_000)), 4285);
        assert_eq!(follow_length(1000, Some(2000)), 999);
        assert_eq!(follow_length(1999, Some(2000)), 0);
        assert_eq!(follow_length(5000, Some(2000)), 0);
    }

    #[test]
    fn progress_counts_from_the_moment_once_the_position_is_taken() {
        assert_eq!(progress(None, None, 500), 0.0);
        assert_eq!(progress(Some(500), None, 500), 0.0);
        assert_eq!(progress(Some(500), Some(1000), 1000), 0.5);
        assert_eq!(progress(Some(500), Some(1000), 9000), 1.0);
        assert_eq!(progress(Some(500), Some(0), 500), 0.0);
    }

    #[test]
    fn practising_is_asked_once_and_cancel_puts_the_replay_back_at_the_moment_paused() {
        *STAGE.lock() = None;
        assert!(begin(1, (6, 2)));
        assert!(!begin(0, (6, 2)), "a second ask while following is refused");
        assert_eq!(shown(0), Some(Shown::Preparing(0.0)));
        if let Some(Stage::Following(follow)) = STAGE.lock().as_mut() {
            follow.at = Some(700);
            follow.frames = Some(100);
        }
        assert_eq!(shown(750), Some(Shown::Preparing(0.5)));
        assert_eq!(
            cancel(),
            [
                PlaybackCommand::Speed {
                    speed_index: 6,
                    multiplier: 2,
                    paused: true,
                },
                PlaybackCommand::Seek { frame: 700 },
            ]
        );
        assert_eq!(shown(750), None);

        // Once the app opens the game, cancel leaves it be; its word of failing is shown until put
        // away.
        *STAGE.lock() = Some(Stage::Opening);
        assert!(!begin(0, (6, 1)));
        assert!(cancel().is_empty());
        assert_eq!(shown(0), Some(Shown::Opening));
        failed(Failure::MapNotFound);
        assert_eq!(shown(0), Some(Shown::Failed(Failure::MapNotFound)));
        assert!(
            begin(0, (6, 1)),
            "practising can be asked again after a failure"
        );
        assert!(!cancel().is_empty());
        assert_eq!(shown(0), None);
    }
}
