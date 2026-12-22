//! Keeping a sandbox game's setup while the game runs from it, and putting it back after.
//!
//! A sandbox game keeps one state of its simulation: the setup, taken as the game runs from it and
//! again each time starting from here replaces it (see [`super::mode`]). It is put back each time
//! the game goes back to 0:00, as often as the person likes, and the game plays on from it like
//! from any other frame.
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
//! (see [`super`]), whatever cheat flags a state held. The local selection becomes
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
use crate::bw::unit::Unit;
use crate::bw_scr::selection::SelectedUnit;
use crate::bw_scr::{BwScr, ReplaySkinSnapshot, sent_group_changes};
use crate::game_thread;
use crate::netcode_v2;
use crate::replay_seek::Codec;
use crate::rollback::observer_ui;
use crate::rollback::snapshot::{SnapshotExtras, Snapshots};
use crate::rollback::tick::with_ui_images_off;

/// One state of the simulation, kept outside the snapshot layout's slots.
#[derive(Clone)]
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
}

/// What the sandbox controls show of the setup.
#[derive(Clone, Debug, Default)]
pub struct StatePanel {
    /// Why this game can't keep its state, once that is known.
    pub unavailable: Option<String>,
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
    setup: Option<SavedState>,
    /// The frame the setup was put back on, until a logic step has simulated on from it.
    awaiting_first_step: Option<u32>,
}

static STATES: Mutex<States> = Mutex::new(States::new());

impl States {
    const fn new() -> States {
        States {
            layout: None,
            codec: None,
            unavailable: None,
            setup: None,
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

    /// Puts the setup back. Returns what it did, for the log.
    unsafe fn restore(&mut self, bw: &BwScr) -> Result<Restored, String> {
        unsafe {
            let States {
                layout,
                codec,
                setup,
                ..
            } = self;
            let state = setup.as_mut().ok_or("no position is kept")?;
            let (Some(layout), Some(codec)) = (layout, codec) else {
                return Err("there is no snapshot layout".into());
            };
            restore_saved(bw, layout, codec, state)
        }
    }

    fn panel(&self) -> StatePanel {
        StatePanel {
            unavailable: self.unavailable.clone(),
        }
    }
}

/// Puts `state` back with `layout`, the snapshot layout it was taken with. Returns what it did, for
/// the log.
unsafe fn restore_saved(
    bw: &BwScr,
    layout: &mut Snapshots,
    codec: &mut Codec,
    state: &mut SavedState,
) -> Result<Restored, String> {
    unsafe {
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
        // The observer UI's research records stay as the game left them, which can be past the
        // end of research the state has yet to finish.
        observer_ui::simulation_restored();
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
        // A unit erased while the game was edited is still dying in the state, until its
        // next step takes it off the map; the simulation's selection can still hold it.
        let mut selection = bw.rollback_simulated_selection();
        selection.retain(|x| (*x.unit()).order != bw_dat::order::DIE.0);
        bw.rollback_select_local(&selection);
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

/// Builds the snapshot layout, the first time this runs in a game, so that the first position kept
/// doesn't wait on it. A game with no state yet is tried again on the next call; one that can't
/// keep its state says why once.
pub(super) unsafe fn prepare(bw: &BwScr) {
    unsafe {
        let mut states = STATES.lock();
        let started = Instant::now();
        match states.ensure_layout(bw) {
            Ok(()) => debug!(
                "Sandbox: the snapshot layout is ready, in {:.2} ms",
                started.elapsed().as_secs_f64() * 1000.0
            ),
            Err(refused) => debug!("Sandbox: no snapshot layout yet: {}", refused.describe()),
        }
    }
}

/// Whether there is a setup to put back.
pub(super) fn is_kept() -> bool {
    STATES.lock().setup.is_some()
}

/// Takes the simulation's state as it is now as the setup, in place of the one kept before.
/// Returns whether it could.
pub(super) unsafe fn save(bw: &BwScr) -> bool {
    unsafe {
        let Some(frame) = bw.rollback_frame_count() else {
            debug!("Sandbox: keep the position: no game");
            return false;
        };
        let mut states = STATES.lock();
        let started = Instant::now();
        match states.capture(bw, frame) {
            Ok(state) => {
                let elapsed = started.elapsed();
                let probed = probe(bw);
                debug!(
                    "Sandbox: kept the position at frame {frame}: {} raw bytes, {} compressed, {} \
                     kept, in {:.2} ms; state {probed}",
                    state.raw_bytes,
                    state.data.len(),
                    state.kept_bytes(),
                    elapsed.as_secs_f64() * 1000.0,
                );
                #[cfg(debug_assertions)]
                super::debug::note_position(
                    crate::debug_control::SandboxPositionKind::Kept,
                    frame,
                    &probed,
                );
                states.setup = Some(state);
                true
            }
            Err(refused) => {
                debug!(
                    "Sandbox: couldn't keep the position at frame {frame}: {}",
                    refused.describe()
                );
                false
            }
        }
    }
}

/// Puts the setup back, returning whether it could, with the selection of the player the
/// person acts as kept as it was rather than as the position had it.
///
/// The game sends a selection command only for a selection that differs from the last one it
/// sent, and the last one it sent is what that player's selection was before the position went
/// back. Were the position's own selection kept, selecting the same units again would send
/// nothing, and the next orders would reach the units the position had selected instead of the
/// ones the person sees selected.
pub(super) unsafe fn restore(bw: &BwScr) -> bool {
    unsafe {
        let player = super::control::acting_as(bw);
        let selected = player.map_or_else(Vec::new, |x| bw.simulated_selection_of(x.into()));
        let restored = restore_position(bw);
        if let (true, Some(player)) = (restored, player) {
            keep_selection(bw, player, selected);
        }
        if restored {
            super::authoring::forget_lost_while_running();
        }
        restored
    }
}

/// Runs `f` with the setup put back in place of the moment the game has reached, then puts that
/// moment back with everything the person sees of it as it was. Returns what `f` did, or `None`
/// when the setup or the moment couldn't be kept or put back, `f` then not run.
pub(super) unsafe fn on_setup<R>(bw: &BwScr, f: impl FnOnce() -> R) -> Option<R> {
    unsafe {
        let mut moment = capture(bw)?;
        if !restore_position(bw) {
            return None;
        }
        let result = f();
        if !put_back(bw, &mut moment) {
            // Left on the setup, which nothing later mistakes for the moment: the game's mode still
            // counts the run from it, now at its first frame.
            return Some(result);
        }
        if let Some(player) = super::control::acting_as(bw) {
            bw.rollback_select_local(&bw.simulated_selection_of(player.into()));
        }
        Some(result)
    }
}

/// Makes the units of `selected` that the position put back still has, and that are `player`'s
/// own, `player`'s selection in the simulation and the local selection.
///
/// Another player's unit is left out: a box over another player's units selects one of them as
/// the player before the editor acts as their owner (see [`super::control`]), and selected
/// locally again it would have the editor act as that owner with that one unit.
unsafe fn keep_selection(bw: &BwScr, player: u8, selected: Vec<SelectedUnit>) {
    unsafe {
        let selected = selected
            .into_iter()
            .filter(|x| {
                x.is_current()
                    && (*x.unit()).player == player
                    && (*x.unit()).order != bw_dat::order::DIE.0
            })
            .collect::<Vec<_>>();
        let units = selected
            .iter()
            .filter_map(|x| Unit::from_ptr(x.unit()))
            .collect::<Vec<_>>();
        if let Err(e) = super::orders::select_as(bw, player, &units) {
            warn!(
                "Sandbox: couldn't keep player {player}'s selection over the position put back: {e:?}"
            );
        }
        bw.rollback_select_local(&selected);
        debug!(
            "Sandbox: kept player {player}'s selection of {} units over the position put back",
            selected.len()
        );
    }
}

/// Puts the setup back, as the state has it, returning whether it could.
unsafe fn restore_position(bw: &BwScr) -> bool {
    unsafe {
        let mut states = STATES.lock();
        let Some(from) = bw.rollback_frame_count() else {
            debug!("Sandbox: put the setup back: no game");
            return false;
        };
        let started = Instant::now();
        match states.restore(bw) {
            Ok(restored) => {
                let elapsed = started.elapsed();
                states.awaiting_first_step = Some(restored.frame);
                if !restored.recorded_commands_kept {
                    warn!(
                        "Sandbox: the replay recorder's buffer couldn't take back the restored \
                         state's bytes; the replay recorded from here may not play back"
                    );
                }
                let probed = probe(bw);
                debug!(
                    "Sandbox: put the setup back at frame {} from frame {from}: {} raw \
                     bytes, {} compressed, in {:.2} ms; {} queued turns of the player's own made \
                     keep-alives; state {probed}",
                    restored.frame,
                    restored.raw_bytes,
                    restored.compressed_bytes,
                    elapsed.as_secs_f64() * 1000.0,
                    restored.neutralized_turns,
                );
                #[cfg(debug_assertions)]
                super::debug::note_position(
                    crate::debug_control::SandboxPositionKind::PutBack,
                    restored.frame,
                    &probed,
                );
                true
            }
            Err(reason) => {
                debug!("Sandbox: couldn't put the setup back at frame {from}: {reason}");
                false
            }
        }
    }
}

/// A state of the simulation kept apart from the setup, to be put back as often as asked:
/// the start of a run of a scenario, or one of the keyframes a run is sought through.
#[derive(Clone)]
pub(super) struct Kept(SavedState);

impl Kept {
    /// The frame count the simulation was on.
    pub fn frame(&self) -> u32 {
        self.0.frame
    }
}

/// Takes the simulation's state as it is now, apart from the setup, or `None` when the
/// game can't keep its state.
pub(super) unsafe fn capture(bw: &BwScr) -> Option<Kept> {
    unsafe {
        let frame = bw.rollback_frame_count()?;
        match STATES.lock().capture(bw, frame) {
            Ok(state) => Some(Kept(state)),
            Err(refused) => {
                debug!(
                    "Sandbox: couldn't keep the state at frame {frame}: {}",
                    refused.describe()
                );
                None
            }
        }
    }
}

/// Puts `kept` back as it was, the local selection made the one the state holds for the person,
/// returning whether it could.
pub(super) unsafe fn put_back(bw: &BwScr, kept: &mut Kept) -> bool {
    unsafe {
        let mut states = STATES.lock();
        let from = bw.rollback_frame_count().unwrap_or(0);
        let States { layout, codec, .. } = &mut *states;
        let (Some(layout), Some(codec)) = (layout, codec) else {
            debug!("Sandbox: put a kept state back: there is no snapshot layout");
            return false;
        };
        match restore_saved(bw, layout, codec, &mut kept.0) {
            Ok(restored) => {
                states.awaiting_first_step = Some(restored.frame);
                debug!(
                    "Sandbox: put the state of frame {} back from frame {from}; {} queued turns of \
                     the player's own made keep-alives",
                    restored.frame, restored.neutralized_turns,
                );
                true
            }
            Err(reason) => {
                warn!(
                    "Sandbox: couldn't put the state of frame {} back: {reason}",
                    kept.frame()
                );
                false
            }
        }
    }
}

/// Logs the first logic step that simulates on from the setup put back, once it has.
pub(super) unsafe fn after_step(bw: &BwScr) {
    unsafe {
        let mut states = STATES.lock();
        let Some(restored) = states.awaiting_first_step else {
            return;
        };
        // A paused game steps without simulating a frame.
        let Some(frame) = bw.rollback_frame_count().filter(|&x| x != restored) else {
            return;
        };
        states.awaiting_first_step = None;
        debug!("Sandbox: first step from the setup simulated frame {frame} from frame {restored}");
    }
}

/// What the sandbox controls show of the setup.
pub(super) fn panel() -> StatePanel {
    STATES.lock().panel()
}

/// Drops the states of the previous game, whose addresses the next game init finds again.
pub(super) fn reset_for_game_init() {
    *STATES.lock() = States::new();
}
