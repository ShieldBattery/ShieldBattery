//! Saving a sandbox game's whole simulation and putting it back later.
//!
//! A sandbox game keeps two states of its simulation: the one the player saved last, and the one
//! the game started from, taken before the first logic step of frame 0. Either can be put back at
//! any time, as often as the player likes, and the game plays on from it like from any other frame.
//!
//! A state is a snapshot of the rollback engine's layout ([`Snapshots`]), compressed and kept for
//! as long as the game runs the way replay seeking keeps its keyframes ([`crate::replay_seek`]),
//! together with what the layout leaves out but the simulation's own records depend on: the unit
//! and sprite skin maps, which are kept by pool slot outside the pools, ShieldBattery's APM counts,
//! and the bytes the replay recorder has recorded so far. States are taken and put back only
//! between logic steps, where the sandbox carries out everything the player asks for.
//!
//! Putting a state back keeps what is the player's rather than the simulation's: where the camera
//! is and whether the game is paused. Which cheats are on afterwards is the sandbox's to decide
//! (see [`super`]), whatever cheat flags a state held. The start is taken after the game's starting
//! conditions are applied, so it holds the resources they gave. The local selection becomes
//! the selection the restored simulation holds for the player, since that is what the commands
//! they give next act on. The player's own turns still waiting to run were made against the state
//! that was replaced, so they run as keep-alives instead, and the control group changes they were
//! carrying are forgotten.
//!
//! A game whose local player watches as an observer, a game that runs a map's EUD triggers, and a
//! build without the analysis results the snapshot needs can't save their state.

use std::ptr;
use std::time::Instant;

use parking_lot::Mutex;

use crate::app_messages::GameSetupInfo;
use crate::bw::Bw;
use crate::bw::apm_stats::ApmStats;
use crate::bw::players::BwPlayerId;
use crate::bw_scr::{BwScr, ReplaySkinSnapshot, sent_group_changes};
use crate::game_thread;
use crate::netcode_v2;
use crate::replay_seek::Codec;
use crate::rollback::snapshot::{SnapshotExtras, Snapshots};
use crate::rollback::tick::with_ui_images_off;

/// Which of a sandbox game's states an action puts back.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Slot {
    /// The state the player saved last.
    Saved,
    /// The state the game started from.
    Start,
    /// The state the last restore of one of the others replaced.
    Undo,
}

impl Slot {
    fn describe(self) -> &'static str {
        match self {
            Slot::Saved => "the saved state",
            Slot::Start => "the start",
            Slot::Undo => "the state before the last restore",
        }
    }
}

/// One state of the simulation, kept outside the snapshot layout's slots.
struct SavedState {
    /// The frame count the simulation was on.
    frame: u32,
    /// The snapshot's bytes, compressed.
    data: Box<[u8]>,
    /// How long the snapshot's bytes are uncompressed.
    raw_bytes: usize,
    extras: SnapshotExtras,
    /// The unit and sprite skin maps and the sprite-to-unit map. Their entries are keyed by pool
    /// slot, so a unit made since the state was taken leaves its skin in the slot it took, for
    /// whatever unit the state has there.
    skins: ReplaySkinSnapshot,
    apm: Option<ApmStats>,
    /// The replay recorder's bytes up to where the snapshot's replay cursor points. The cursor
    /// alone is enough to carry on recording from a state a few frames old, whose bytes are still
    /// in the buffer as they were; a state put back after an older one has been has had them
    /// recorded over. `None` when nothing was recording.
    recorded_commands: Option<Box<[u8]>>,
}

impl SavedState {
    /// The memory the state keeps.
    fn kept_bytes(&self) -> usize {
        size_of::<SavedState>()
            + self.data.len()
            + self.extras.heap_bytes()
            + self.skins.heap_bytes()
            + self.apm.as_ref().map_or(0, ApmStats::heap_bytes)
            + self.recorded_commands.as_ref().map_or(0, |x| x.len())
    }

    fn summary(&self) -> SavedSummary {
        SavedSummary { frame: self.frame }
    }
}

/// What the sandbox controls show of one saved state.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub struct SavedSummary {
    pub frame: u32,
}

/// What the sandbox controls show of the saved states.
#[derive(Clone, Debug, Default)]
pub struct StatePanel {
    /// Why this game can't save its state, once that is known.
    pub unavailable: Option<String>,
    pub saved: Option<SavedSummary>,
    /// The state an Undo puts back.
    pub undo: Option<SavedSummary>,
}

/// Why a state couldn't be taken.
enum Refused {
    /// There is no game state yet; a later step can try again.
    NotYet,
    /// This game can't save its state at all, for the reason given.
    Unavailable(String),
    /// This attempt failed, for the reason given.
    Failed(String),
}

impl Refused {
    fn describe(&self) -> &str {
        match self {
            Refused::NotYet => "there is no game state yet",
            Refused::Unavailable(reason) | Refused::Failed(reason) => reason.as_str(),
        }
    }
}

struct States {
    /// The snapshot layout, built at the first capture, with at most one of its slots in use: for
    /// the state being taken or put back.
    layout: Option<Snapshots>,
    codec: Option<Codec>,
    /// Why this game can't save its state, once that is known.
    unavailable: Option<String>,
    /// Whether taking the start of the game is over with, done or refused.
    start_attempted: bool,
    start: Option<SavedState>,
    saved: Option<SavedState>,
    /// The state the last restore of the saved state or the start replaced.
    undo: Option<SavedState>,
    /// The state put back last and the frame it was on, until a logic step has simulated on from
    /// it.
    awaiting_first_step: Option<(Slot, u32)>,
}

static STATES: Mutex<States> = Mutex::new(States::new());

impl States {
    const fn new() -> States {
        States {
            layout: None,
            codec: None,
            unavailable: None,
            start_attempted: false,
            start: None,
            saved: None,
            undo: None,
            awaiting_first_step: None,
        }
    }

    /// Builds the snapshot layout if there is none yet.
    unsafe fn ensure_layout(&mut self, bw: &BwScr) -> Result<(), Refused> {
        unsafe {
            if let Some(reason) = &self.unavailable {
                return Err(Refused::Unavailable(reason.clone()));
            }
            if self.layout.is_some() {
                return Ok(());
            }
            let refuse = |states: &mut States, reason: String| {
                info!("Sandbox: this game can't save its state: {reason}");
                states.unavailable = Some(reason.clone());
                Err(Refused::Unavailable(reason))
            };
            if let Some(reason) = unavailable_reason(bw) {
                return refuse(self, reason);
            }
            let Some(layout) = Snapshots::build(bw) else {
                return Err(Refused::NotYet);
            };
            let codec = match Codec::new(layout.byte_len()) {
                Ok(codec) => codec,
                Err(e) => return refuse(self, format!("compression could not start: {e}")),
            };
            debug!(
                "Sandbox: a state's snapshot is {} raw bytes",
                layout.byte_len()
            );
            self.layout = Some(layout);
            self.codec = Some(codec);
            Ok(())
        }
    }

    /// Takes the simulation's state as it is now, on frame count `frame`.
    unsafe fn capture(&mut self, bw: &BwScr, frame: u32) -> Result<SavedState, Refused> {
        unsafe {
            self.ensure_layout(bw)?;
            let (Some(layout), Some(codec)) = (&mut self.layout, &mut self.codec) else {
                return Err(Refused::NotYet);
            };
            let skins = bw.replay_skin_snapshot().ok_or_else(|| {
                Refused::Unavailable("analysis did not find the unit skin maps".into())
            })?;
            with_ui_images_off(bw, || layout.take(frame));
            let taken = layout.bytes_of(frame).zip(layout.extras_of(frame));
            let result = match taken {
                Some((bytes, extras)) => codec
                    .compress(bytes)
                    .map(|data| (data, bytes.len(), extras))
                    .map_err(|e| Refused::Failed(format!("couldn't compress the snapshot: {e}"))),
                None => Err(Refused::Failed("the snapshot was not taken".into())),
            };
            layout.forget_all();
            let (data, raw_bytes, extras) = result?;
            Ok(SavedState {
                frame,
                data,
                raw_bytes,
                extras,
                skins,
                apm: bw.apm_stats(),
                recorded_commands: recorded_commands(bw),
            })
        }
    }

    /// Puts the state in `slot` back. Returns what it did, for the log.
    unsafe fn restore(&mut self, bw: &BwScr, slot: Slot) -> Result<Restored, String> {
        unsafe {
            let States {
                layout,
                codec,
                start,
                saved,
                undo,
                ..
            } = self;
            let state = match slot {
                Slot::Saved => saved.as_mut(),
                Slot::Start => start.as_mut(),
                Slot::Undo => undo.as_mut(),
            }
            .ok_or("nothing is saved there")?;
            let (Some(layout), Some(codec)) = (layout, codec) else {
                return Err("there is no snapshot layout".into());
            };
            let frame = state.frame;
            layout
                .load(frame, state.extras.clone(), |bytes| {
                    codec.decompress_exact(&state.data, bytes)
                })
                .map_err(|e| format!("couldn't decompress the snapshot: {e}"))?;
            // Reserve the skin maps' storage before the restored pools replace the current state.
            let Some(skins) = bw.prepare_replay_skin_restore(&state.skins) else {
                layout.forget_all();
                return Err("couldn't allocate the skin maps".into());
            };
            let selection = bw.rollback_local_selection();
            let pylon_auras_shown = bw.rollback_pylon_auras_shown();
            let paused = bw.is_paused.as_ref().map(|x| x.resolve());
            let restored = with_ui_images_off(bw, || {
                let restored = layout.restore_at_or_before(frame, bw);
                if restored.is_some() {
                    skins.commit();
                    // Rebuilding the selection visuals reads the units the selection holds.
                    bw.rollback_drop_stale_local_selection(&selection);
                }
                restored
            });
            if restored != Some(frame) {
                layout.forget_all();
                return Err(format!("the layout restored frame {restored:?}"));
            }
            bw.rollback_set_pylon_auras_shown(pylon_auras_shown);
            // A trigger list freed since the state was taken has been made again from new nodes,
            // which the state has to name for the next time it is put back.
            if let Some(extras) = layout.extras_of(frame) {
                state.extras = extras;
            }
            layout.forget_all();
            let recorded_commands_kept = state
                .recorded_commands
                .as_deref()
                .is_none_or(|bytes| put_back_recorded_commands(bw, bytes));
            if let Some(apm) = &state.apm {
                bw.set_apm_stats(apm.clone());
            }
            if let (Some(is_paused), Some(paused)) = (&bw.is_paused, paused) {
                is_paused.write(paused);
            }
            bw.rollback_select_local(&bw.rollback_simulated_selection());
            let neutralized_turns =
                netcode_v2::with_turn_state(|s| s.neutralize_queued_local_turns()).unwrap_or(0);
            sent_group_changes::reset();
            if let Some(mut stats) = bw.game_stats.lock() {
                stats.rewind_to(frame);
            }
            Ok(Restored {
                frame,
                raw_bytes: state.raw_bytes,
                compressed_bytes: state.data.len(),
                neutralized_turns,
                recorded_commands_kept,
            })
        }
    }

    fn panel(&self) -> StatePanel {
        StatePanel {
            unavailable: self.unavailable.clone(),
            saved: self.saved.as_ref().map(SavedState::summary),
            undo: self.undo.as_ref().map(SavedState::summary),
        }
    }
}

/// What putting a state back did.
struct Restored {
    frame: u32,
    raw_bytes: usize,
    compressed_bytes: usize,
    /// How many of the player's own turns waiting to run were made keep-alives.
    neutralized_turns: usize,
    /// Whether the replay recorder's bytes are those of the restored state, which they are unless
    /// its buffer was too small to take them back.
    recorded_commands_kept: bool,
}

/// Why this game can't save its state, if it can't.
unsafe fn unavailable_reason(bw: &BwScr) -> Option<String> {
    unsafe {
        if BwPlayerId(bw.local_unique_player_id.resolve() as u8).is_observer() {
            return Some(
                "the local player is an observer, whose UI keeps records outside the snapshot"
                    .into(),
            );
        }
        // A Use Map Settings game's trigger state is in the snapshot, the same as for the live
        // rollback that games on such maps play with. EUD triggers write to memory anywhere,
        // most of which no snapshot covers.
        if game_thread::setup_info().is_some_and(GameSetupInfo::runs_eud_triggers) {
            return Some("EUD triggers can change memory outside the snapshot".into());
        }
        if let Some(missing) = bw.rollback_missing_analysis() {
            return Some(format!("analysis did not find {missing}"));
        }
        if !bw.has_replay_skins() {
            return Some("analysis did not find the unit skin maps".into());
        }
        None
    }
}

/// The bytes the replay recorder has recorded so far, or `None` when it isn't recording.
unsafe fn recorded_commands(bw: &BwScr) -> Option<Box<[u8]>> {
    unsafe {
        let replay = bw.replay_data();
        if replay.is_null() || (*replay).recording == 0 || (*replay).data_start.is_null() {
            return None;
        }
        Some(
            std::slice::from_raw_parts((*replay).data_start, (*replay).data_length as usize).into(),
        )
    }
}

/// Writes `bytes` over the start of the replay recorder's buffer, where the restored replay cursor
/// expects the bytes it was taken with. Returns whether the buffer could take them: it only ever
/// grows, so one that held them once still does.
unsafe fn put_back_recorded_commands(bw: &BwScr, bytes: &[u8]) -> bool {
    unsafe {
        let replay = bw.replay_data();
        if replay.is_null()
            || (*replay).data_start.is_null()
            || bytes.len() > (*replay).data_capacity as usize
        {
            return false;
        }
        ptr::copy_nonoverlapping(bytes.as_ptr(), (*replay).data_start, bytes.len());
        true
    }
}

/// The simulation's state as the sync probe reads it, for the log: equal states read the same.
unsafe fn probe(bw: &BwScr) -> String {
    unsafe {
        bw.rollback_sync_probe(None)
            .map_or_else(|| "unknown".into(), |probe| probe.to_string())
    }
}

/// Takes the state the game starts from, the first time this runs in a game: right before the
/// first logic step of frame 0, the earliest point the game's state is complete and between steps,
/// as everything a state is taken from has to be. A game with no state yet is tried again on the
/// next step.
pub(super) unsafe fn capture_start_if_due(bw: &BwScr) {
    unsafe {
        let mut states = STATES.lock();
        if states.start_attempted {
            return;
        }
        let Some(frame) = bw.rollback_frame_count() else {
            return;
        };
        let started = Instant::now();
        match states.capture(bw, frame) {
            Ok(state) => {
                let elapsed = started.elapsed();
                debug!(
                    "Sandbox: captured the start at frame {frame}, before its first logic step: \
                     {} raw bytes, {} compressed, {} kept, in {:.2} ms; state {}",
                    state.raw_bytes,
                    state.data.len(),
                    state.kept_bytes(),
                    elapsed.as_secs_f64() * 1000.0,
                    probe(bw),
                );
                states.start = Some(state);
                states.start_attempted = true;
            }
            Err(Refused::NotYet) => (),
            Err(refused) => {
                debug!(
                    "Sandbox: couldn't capture the start at frame {frame}: {}",
                    refused.describe()
                );
                states.start_attempted = true;
            }
        }
    }
}

/// Takes the simulation's state as it is now into the save slot, in place of what was there.
pub(super) unsafe fn save(bw: &BwScr) {
    unsafe {
        let Some(frame) = bw.rollback_frame_count() else {
            debug!("Sandbox: save state: no game");
            return;
        };
        let mut states = STATES.lock();
        let started = Instant::now();
        match states.capture(bw, frame) {
            Ok(state) => {
                let elapsed = started.elapsed();
                debug!(
                    "Sandbox: saved the state at frame {frame}: {} raw bytes, {} compressed, {} \
                     kept, in {:.2} ms; state {}",
                    state.raw_bytes,
                    state.data.len(),
                    state.kept_bytes(),
                    elapsed.as_secs_f64() * 1000.0,
                    probe(bw),
                );
                states.saved = Some(state);
            }
            Err(refused) => {
                debug!(
                    "Sandbox: couldn't save the state at frame {frame}: {}",
                    refused.describe()
                );
            }
        }
    }
}

/// What putting a state back did besides, once it has.
#[derive(Copy, Clone, Debug)]
pub(super) struct RestoreDone {
    /// Whether the state it replaced is now the one an Undo puts back.
    pub undo_replaced: bool,
}

/// Puts the state in `slot` back, returning `None` if it couldn't. Putting back the saved state or
/// the start first keeps the state it replaces, for an Undo to put back; an Undo is undone by
/// nothing.
pub(super) unsafe fn restore(bw: &BwScr, slot: Slot) -> Option<RestoreDone> {
    unsafe {
        let mut states = STATES.lock();
        let Some(from) = bw.rollback_frame_count() else {
            debug!("Sandbox: restore {}: no game", slot.describe());
            return None;
        };
        let has_state = match slot {
            Slot::Saved => states.saved.is_some(),
            Slot::Start => states.start.is_some(),
            Slot::Undo => states.undo.is_some(),
        };
        let mut undo_replaced = false;
        if slot != Slot::Undo && has_state {
            match states.capture(bw, from) {
                Ok(state) => {
                    states.undo = Some(state);
                    undo_replaced = true;
                }
                Err(refused) => debug!(
                    "Sandbox: couldn't keep frame {from} for an undo: {}",
                    refused.describe()
                ),
            }
        }
        let started = Instant::now();
        match states.restore(bw, slot) {
            Ok(restored) => {
                let elapsed = started.elapsed();
                states.awaiting_first_step = Some((slot, restored.frame));
                if slot == Slot::Undo {
                    states.undo = None;
                }
                if !restored.recorded_commands_kept {
                    warn!(
                        "Sandbox: the replay recorder's buffer couldn't take back the restored \
                         state's bytes; the replay recorded from here may not play back"
                    );
                }
                debug!(
                    "Sandbox: restored {} at frame {} from frame {from}: {} raw bytes, {} \
                     compressed, in {:.2} ms; {} queued turns of the player's own made \
                     keep-alives; state {}",
                    slot.describe(),
                    restored.frame,
                    restored.raw_bytes,
                    restored.compressed_bytes,
                    elapsed.as_secs_f64() * 1000.0,
                    restored.neutralized_turns,
                    probe(bw),
                );
                Some(RestoreDone { undo_replaced })
            }
            Err(reason) => {
                debug!(
                    "Sandbox: couldn't restore {} at frame {from}: {reason}",
                    slot.describe()
                );
                None
            }
        }
    }
}

/// Logs the first logic step that simulates on from a state put back, once it has.
pub(super) unsafe fn after_step(bw: &BwScr) {
    unsafe {
        let mut states = STATES.lock();
        let Some((slot, restored)) = states.awaiting_first_step else {
            return;
        };
        // A paused game steps without simulating a frame.
        let Some(frame) = bw.rollback_frame_count().filter(|&x| x != restored) else {
            return;
        };
        states.awaiting_first_step = None;
        debug!(
            "Sandbox: first step after restoring {} simulated frame {frame} from frame {restored}",
            slot.describe(),
        );
    }
}

/// What the sandbox controls show of the saved states.
pub(super) fn panel() -> StatePanel {
    STATES.lock().panel()
}

/// Drops the states of the previous game, whose addresses the next game init finds again.
pub(super) fn reset_for_game_init() {
    *STATES.lock() = States::new();
}
