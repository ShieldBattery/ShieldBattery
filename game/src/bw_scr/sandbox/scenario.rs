//! Saved scenarios: a sandbox game saved as a position to be played again another day, and a
//! sandbox game rebuilt from one (see [`crate::sandbox_scenario`] for what one holds).
//!
//! Saving captures what is on the map ([`capture`]) and sends it to the app, which writes it to a
//! file of its own and answers with how that went. Save writes over the scenario the game was
//! started from, or the one it was last saved as; a game started without one, and Save as new,
//! make a new one.
//!
//! A game started from a scenario makes none of the usual starting units (see
//! [`start`](super::start)); at its first logic step, before the state it started from is taken,
//! the scenario's units are made and given their orders again ([`rebuild`]), and those saved in a
//! state are brought to it before the position is first shown ([`settle`]). So a reset to the
//! start goes back to the scenario as it was rebuilt.
//!
//! A position edited in the game can be rebuilt in it the same way, as the reference run is
//! recorded from it ([`ask_rebuild`]): the state the game was in at its first logic step, before
//! its scenario was rebuilt, is kept, and put back for the edited position, saved as a scenario,
//! to be rebuilt and settled from it. The game is then on the position a new game started from that
//! scenario opens on, frame for frame, which is what makes a run recorded from it play back there.
//!
//! A scenario's players are the setup's slots, in order: the app sets a scenario's game up with
//! one slot per player of the scenario, and a game's players are saved in the order of its setup's
//! slots. The game player id each slot plays as is only known once the game has shuffled them,
//! as it makes the starting units, and is kept here from then on.

mod capture;
mod intent;
mod rebuild;
mod settle;

pub(super) use intent::intent;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use overlay_ui::sandbox::{
    ScenarioSaveFailure, ScenarioSaveView, ScenarioSaved, ScenarioUnavailable, ScenarioView,
    SimplifiedState,
};
use parking_lot::Mutex;

use super::state::{self, Kept};
use crate::app_messages::{SandboxSaveRefusal, SandboxScenarioSave, SandboxScenarioSaved};
use crate::bw::Bw;
use crate::bw::unit::Unit;
use crate::bw_scr::BwScr;
use crate::game_thread::{self, GameThreadMessage};
use crate::sandbox_scenario::{
    ControlledBy, CreepRun, PlayerKind, Scenario, ScenarioOrder, ScenarioPlayer, ScenarioResource,
    ScenarioUnit,
};

/// The game player id each of the setup's slots plays as, `None` for a slot that is no player.
static SLOT_PLAYERS: Mutex<Vec<Option<u8>>> = Mutex::new(Vec::new());

/// Whether the scenario the game was started from has been rebuilt.
static REBUILT: AtomicBool = AtomicBool::new(false);

/// The unit made for each of the scenario's units, by its index in the scenario.
static REBUILT_UNITS: Mutex<Vec<(u32, UnitTag)>> = Mutex::new(Vec::new());

/// The state the game was in at its first logic step, just before the scenario it was started from
/// was rebuilt, which a position edited in the game is rebuilt from (see [`ask_rebuild`]).
static BEFORE_REBUILD: Mutex<Option<Kept>> = Mutex::new(None);

/// The scenario last rebuilt in the game after it started, which the position is read as since.
static REREAD: Mutex<Option<&'static Scenario>> = Mutex::new(None);

/// The scenario to rebuild at the next call of the game loop for a logic step.
static REBUILD_DUE: Mutex<Option<&'static Scenario>> = Mutex::new(None);

/// A unit as the game's unique id names it: its slot in the unit array and how many units the
/// slot has held. A slot freed by a unit's death and taken by another gives the new one another
/// id, so a unit kept by its tag across logic steps is never taken for whatever was made in its
/// place. Both parts are held in the unit's own memory, so a kept position put back gives each
/// unit back the id it had.
///
/// The count is 5 bits, so the 32nd unit to take a slot after the tagged one has its id again.
/// Slots are taken again soon after they are freed (Scarabs and Spider Mines come and go), so a
/// tag kept while the world runs is to be checked every logic step and given up the first time
/// it names no unit, never resolved again after that.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub struct UnitTag(pub(super) u32);

impl UnitTag {
    /// The tag of `unit`, or `None` outside a game.
    pub(super) unsafe fn of(bw: &BwScr, unit: Unit) -> Option<UnitTag> {
        unsafe { Some(UnitTag(bw.unit_array()?.to_unique_id(unit))) }
    }

    /// The unit tagged, while it lives: not dying, and not given the order to.
    pub(super) unsafe fn unit(self, bw: &BwScr) -> Option<Unit> {
        unsafe {
            let unit = bw.unit_array()?.get_by_unique_id(self.0)?;
            (unit.order() != bw_dat::order::DIE).then_some(unit)
        }
    }
}

/// The frame and state hash of the position the game opened on, once it has.
static OPENED: Mutex<Option<(u32, String)>> = Mutex::new(None);

/// What a capture read of the position the game opened on, once it has.
static OPENED_READ: Mutex<Option<ReadBack>> = Mutex::new(None);

/// What a capture of the game read, its units known by their tags rather than by the indexes the
/// capture gave them and its resources by where they stand: two captures read the same position
/// when these are equal, whatever order the game listed things in.
#[derive(Debug, PartialEq)]
struct ReadBack {
    players: Vec<ScenarioPlayer>,
    /// By tag, each unit's `index` and the indexes it names others by made tags.
    units: Vec<(u32, ScenarioUnit)>,
    resources: Vec<ScenarioResource>,
    creep: Vec<CreepRun>,
}

impl ReadBack {
    /// What `scenario` reads as, `tag` giving the tag of each of its units by index. `None` if a
    /// unit has no tag.
    fn of(scenario: &Scenario, tag: impl Fn(u32) -> Option<u32>) -> Option<ReadBack> {
        let mut units = scenario
            .units
            .iter()
            .map(|unit| Some((tag(unit.index)?, renumbered(unit, &tag)?)))
            .collect::<Option<Vec<_>>>()?;
        units.sort_by_key(|x| x.0);
        let mut resources = scenario.resources.clone();
        resources.sort_by_key(|x| (x.x, x.y, x.amount));
        Some(ReadBack {
            players: scenario.players.clone(),
            units,
            resources,
            creep: scenario.creep.clone(),
        })
    }

    /// What `captured` read. `None` outside a game.
    unsafe fn captured(bw: &BwScr, captured: &capture::Captured) -> Option<ReadBack> {
        let mut tags = HashMap::with_capacity(captured.indexes.len());
        for (&address, &index) in &captured.indexes {
            let unit = unsafe { Unit::from_ptr(address as *mut crate::bw::Unit)? };
            tags.insert(index, unsafe { UnitTag::of(bw, unit)?.0 });
        }
        ReadBack::of(&captured.scenario, |index| tags.get(&index).copied())
    }
}

/// `unit` with its own index and every index it names another unit by given by `renumber`.
/// `None` if `renumber` gives none for one.
fn renumbered(unit: &ScenarioUnit, renumber: impl Fn(u32) -> Option<u32>) -> Option<ScenarioUnit> {
    let mut unit = unit.clone();
    unit.index = renumber(unit.index)?;
    if let ScenarioOrder::AttackUnit { target } = &mut unit.order {
        *target = renumber(*target)?;
    }
    let state = &mut unit.state;
    for index in [
        &mut state.loaded_in,
        &mut state.attached_to,
        &mut state.builder,
    ]
    .into_iter()
    .flatten()
    {
        *index = renumber(*index)?;
    }
    if let Some(index) = state.rally.as_mut().and_then(|x| x.unit.as_mut()) {
        *index = renumber(*index)?;
    }
    Some(unit)
}

/// The scenario Save writes over, once the game has been saved as one.
static SAVED_AS: Mutex<Option<Identity>> = Mutex::new(None);

static SAVES: Mutex<Saves> = Mutex::new(Saves {
    next_request: 1,
    in_flight: None,
    last: None,
});

/// How long the app is given to answer a save before it counts as failed.
const SAVE_TIMEOUT: Duration = Duration::from_secs(15);

/// What a scenario is known by, beyond what is on the map.
#[derive(Clone, Debug)]
struct Identity {
    id: String,
    name: String,
    description: Option<String>,
    created_at: String,
}

struct Saves {
    next_request: u32,
    in_flight: Option<InFlight>,
    /// How the last save went, numbered by its request.
    last: Option<ScenarioSaveView>,
}

struct InFlight {
    request_id: u32,
    since: Instant,
    simplified: Vec<(SimplifiedState, u32)>,
    identity: Identity,
}

/// Forgets the scenario of the game before, as a game starts.
pub(super) fn reset_for_game_init() {
    SLOT_PLAYERS.lock().clear();
    REBUILT.store(false, Ordering::Relaxed);
    settle::reset_for_game_init();
    REBUILT_UNITS.lock().clear();
    *BEFORE_REBUILD.lock() = None;
    *REREAD.lock() = None;
    *REBUILD_DUE.lock() = None;
    *OPENED.lock() = None;
    *OPENED_READ.lock() = None;
    *SAVED_AS.lock() = None;
    let mut saves = SAVES.lock();
    saves.in_flight = None;
    saves.last = None;
}

/// Keeps the game player id each of the setup's slots plays as, once the game has decided them.
pub(super) fn set_slot_players(ids: Vec<Option<u8>>) {
    *SLOT_PLAYERS.lock() = ids;
}

/// The scenario the game is started from, in a sandbox game that has one and isn't played under
/// the map's own settings.
pub(super) fn launched_scenario() -> Option<&'static Scenario> {
    if !game_thread::is_sandbox() || game_thread::is_replay() || game_thread::is_ums() {
        return None;
    }
    game_thread::setup_info()?
        .sandbox_options
        .scenario
        .as_deref()
}

/// Rebuilds the scenario the game is started from, the first time it is called in such a game.
/// Must run between logic steps, before the game's start state is taken.
pub(super) unsafe fn rebuild_if_due(bw: &BwScr) {
    let Some(scenario) = launched_scenario() else {
        return;
    };
    unsafe {
        let game = bw.game();
        if game.is_null() || REBUILT.swap(true, Ordering::Relaxed) {
            return;
        }
        state::prepare(bw);
        let kept = state::capture(bw);
        if kept.is_none() {
            warn!(
                "Sandbox scenario: the state before the rebuild couldn't be kept; an edited \
                 position can't be rebuilt"
            );
        }
        *BEFORE_REBUILD.lock() = kept;
        let slot_players = SLOT_PLAYERS.lock().clone();
        let (made, _) = rebuild::rebuild(bw, scenario, &slot_players);
        set_rebuilt_units(bw, &made);
    }
}

/// The scenario the position is read as: the one last rebuilt in the game, or the one it was
/// started from.
pub(super) fn as_read() -> Option<&'static Scenario> {
    REREAD.lock().or_else(launched_scenario)
}

/// Whether an edited position can be rebuilt in this game: it was started from a scenario, whose
/// state before its rebuild was kept.
pub(super) fn can_rebuild() -> bool {
    BEFORE_REBUILD.lock().is_some()
}

/// Whether the game is on the position it opened on, or was last rebuilt to.
pub(super) unsafe fn is_as_opened(bw: &BwScr) -> bool {
    unsafe {
        let Some(frame) = bw.rollback_frame_count() else {
            return false;
        };
        OPENED
            .lock()
            .as_ref()
            .is_some_and(|x| *x == (frame, super::session::hash(bw)))
    }
}

/// Saves the edited position as a scenario, kept in the game, to be rebuilt from the state the
/// game was in before its own scenario was (see [`run_rebuild`]). Returns whether it will be.
pub(super) unsafe fn ask_rebuild(bw: &BwScr) -> bool {
    if !can_rebuild() {
        return false;
    }
    let Some((mut scenario, _)) = (unsafe { capture_scenario(bw, true) }) else {
        return false;
    };
    if let Some(identity) = current_identity() {
        scenario.id = identity.id;
        scenario.name = identity.name;
    }
    info!(
        "Sandbox scenario: rebuilding the edited position: {} units, {} resources",
        scenario.units.len(),
        scenario.resources.len()
    );
    // Kept for the rest of the game: the settle and what the position is read as hold it.
    *REBUILD_DUE.lock() = Some(Box::leak(Box::new(scenario)));
    true
}

/// Whether a rebuild of the edited position is due or running.
pub(super) fn is_rebuild_due() -> bool {
    REBUILD_DUE.lock().is_some()
}

/// Rebuilds the scenario [`ask_rebuild`] asked for, if one is due, with `step`, which runs one
/// logic step: puts back the state the game was in before its own scenario was rebuilt, rebuilds
/// the new one there, and runs the logic steps a game started from it runs before opening on it,
/// the settle's among them. Returns the last step's return value, or `None` with no rebuild due.
///
/// Must run between logic steps, from the game loop's call for one.
pub(super) unsafe fn run_rebuild(bw: &BwScr, step: &mut impl FnMut() -> usize) -> Option<usize> {
    let scenario = (*REBUILD_DUE.lock())?;
    unsafe {
        let started = std::time::Instant::now();
        let put_back = {
            let mut kept = BEFORE_REBUILD.lock();
            kept.as_mut().is_some_and(|x| state::put_back(bw, x))
        };
        if !put_back {
            warn!("Sandbox scenario: the state before the rebuild couldn't be put back");
            *REBUILD_DUE.lock() = None;
            return None;
        }
        let slot_players = SLOT_PLAYERS.lock().clone();
        let (made, _) = rebuild::rebuild(bw, scenario, &slot_players);
        set_rebuilt_units(bw, &made);
        // The logic step a new game rebuilds its scenario in, then the settle's: the game is held
        // still from there, and opens on the frame they end on.
        let ret = step();
        let ret = settle::run(bw, step).unwrap_or(ret);
        *REREAD.lock() = Some(scenario);
        *REBUILD_DUE.lock() = None;
        note_opened(bw);
        info!(
            "Sandbox scenario: rebuilt the edited position in {:.1} ms; opened at {:?}",
            started.elapsed().as_secs_f64() * 1000.0,
            OPENED.lock().as_ref(),
        );
        Some(ret)
    }
}

/// Keeps `made` as the unit made for each of the scenario's units, by its index.
unsafe fn set_rebuilt_units(bw: &BwScr, made: &HashMap<u32, Unit>) {
    let mut units: Vec<(u32, UnitTag)> = made
        .iter()
        .filter_map(|(&index, &unit)| Some((index, unsafe { UnitTag::of(bw, unit)? })))
        .collect();
    units.sort_unstable_by_key(|x| x.0);
    *REBUILT_UNITS.lock() = units;
}

/// Whether the scenario's units are all in the states they were saved in, or as near as they
/// could be brought: no settle is due or running. What starts from the rebuilt position (the
/// scenario played, the first edit) waits for this.
pub(super) fn is_settled() -> bool {
    !settle::is_settling()
}

/// Whether the scenario the game was started from has been rebuilt and is settled, or the game
/// was started without one.
#[cfg(debug_assertions)]
pub(super) fn is_rebuilt_and_settled() -> bool {
    (launched_scenario().is_none() || REBUILT.load(Ordering::Relaxed)) && is_settled()
}

/// Runs the logic steps that bring the rebuilt scenario's units to their saved states, if they
/// are due, with `step`, which runs one. Returns the last step's return value, or `None` when none
/// ran.
///
/// Must run between logic steps, from the game loop's call for one.
pub(super) unsafe fn settle(bw: &BwScr, step: &mut impl FnMut() -> usize) -> Option<usize> {
    unsafe { settle::run(bw, step) }
}

/// Captures a replay at the frame it is on as a scenario played as its game player `side` (see
/// [`capture::capture_replay`]).
pub(super) unsafe fn capture_replay(bw: &BwScr, side: u8) -> Option<capture::Captured> {
    unsafe { capture::capture_replay(bw, side) }
}

/// The tag of the unit made for each of the scenario's units, by its index.
#[cfg(debug_assertions)]
pub(super) fn rebuilt_tags() -> Vec<(u32, UnitTag)> {
    REBUILT_UNITS.lock().clone()
}

/// The unit made for the scenario's unit `index`, if one was made and it still lives.
pub(super) unsafe fn rebuilt_unit(bw: &BwScr, index: u32) -> Option<Unit> {
    let tag = {
        let units = REBUILT_UNITS.lock();
        let i = units.binary_search_by_key(&index, |x| x.0).ok()?;
        units[i].1
    };
    unsafe { tag.unit(bw) }
}

/// Notes the position the game is on as the one it opened on: the one the first edit, or the
/// scenario played, starts from.
pub(super) unsafe fn note_opened(bw: &BwScr) {
    unsafe {
        let frame = bw.rollback_frame_count().unwrap_or(0);
        *OPENED.lock() = Some((frame, super::session::hash(bw)));
        *OPENED_READ.lock() = capture::capture(bw).and_then(|x| ReadBack::captured(bw, &x));
    }
}

/// The index in the launched scenario of each unit made for it, by the unit's address, if the
/// position is the one the game opened on and every unit in it was made for the scenario: such a
/// position is the scenario's own, saved as it was read. It is the one opened on when the game is
/// on that frame with that state hash, or when `captured` reads it as it was read then: an edit
/// that saves nothing different (units given to a player the scenario doesn't have, a unit placed
/// and erased again) leaves it the scenario's.
unsafe fn units_as_opened(
    bw: &BwScr,
    launched: &Scenario,
    captured: &capture::Captured,
) -> Option<HashMap<usize, u32>> {
    unsafe {
        let frame = bw.rollback_frame_count()?;
        let opened = OPENED.lock().clone()?;
        if opened != (frame, super::session::hash(bw)) {
            let read_back = ReadBack::captured(bw, captured)?;
            if OPENED_READ.lock().as_ref() != Some(&read_back) {
                return None;
            }
        }
        let mut indexes = HashMap::new();
        for &(index, tag) in REBUILT_UNITS.lock().iter() {
            indexes.insert(*tag.unit(bw)? as usize, index);
        }
        let all = indexes.len() == launched.units.len()
            && indexes.len() == captured.indexes.len()
            && captured.indexes.keys().all(|x| indexes.contains_key(x));
        all.then_some(indexes)
    }
}

/// The game player id each of the setup's slots plays as.
pub(super) fn slot_players() -> Vec<Option<u8>> {
    SLOT_PLAYERS.lock().clone()
}

/// The orders of `unit`, as a scenario would read them: any unit an order targets counts as one
/// saved.
pub(super) unsafe fn unit_orders(unit: crate::bw::unit::Unit) -> intent::UnitOrders {
    unsafe { capture::unit_orders(unit, &|target| target.map(|_| 0)) }
}

/// Why this game can't be saved as a scenario, or `None` when it can.
fn unavailable(bw: &BwScr) -> Option<ScenarioUnavailable> {
    if game_thread::is_ums() {
        return Some(ScenarioUnavailable::MapSettings);
    }
    if bw.sandbox.unit_creation.is_none() || game_thread::is_replay() {
        return Some(ScenarioUnavailable::NotSupported);
    }
    None
}

/// What the scenario controls show.
pub(super) fn panel(bw: &BwScr) -> ScenarioView {
    let mut saves = SAVES.lock();
    if saves
        .in_flight
        .as_ref()
        .is_some_and(|x| x.since.elapsed() > SAVE_TIMEOUT)
    {
        let request = saves.in_flight.take().map_or(0, |x| x.request_id);
        warn!("Sandbox scenario: the app never answered save request {request}");
        #[cfg(debug_assertions)]
        super::debug::note_saved(Err("the app never answered"));
        saves.last = Some(ScenarioSaveView {
            seq: request,
            result: Err(ScenarioSaveFailure::Failed),
        });
    }
    ScenarioView {
        name: current_identity().map(|x| x.name),
        unavailable: unavailable(bw),
        saving: saves.in_flight.is_some(),
        last_save: saves.last.clone(),
    }
}

/// The scenario Save writes over: the one last saved, or the one the game was started from.
fn current_identity() -> Option<Identity> {
    if let Some(saved) = SAVED_AS.lock().clone() {
        return Some(saved);
    }
    launched_scenario().map(|scenario| Identity {
        id: scenario.id.clone(),
        name: scenario.name.clone(),
        description: scenario.description.clone(),
        created_at: scenario.created_at.clone(),
    })
}

/// Whether the game is of a scenario the person never saved, and hasn't saved since it started:
/// one practised from a moment of a game, which only Save keeps.
pub(super) fn is_unsaved() -> bool {
    launched_unsaved() && SAVED_AS.lock().is_none()
}

/// Whether the game was launched from a scenario the person never saved. Its attempts are kept
/// by none, even once it is saved in the game: they were made at a version of it never written.
pub(super) fn launched_unsaved() -> bool {
    game_thread::setup_info().is_some_and(|x| x.sandbox_options.unsaved)
        && launched_scenario().is_some()
}

/// Whether a save the person asked for is waiting on the app.
pub(super) fn is_saving() -> bool {
    SAVES.lock().in_flight.is_some()
}

/// The name the scenario was saved under in this game, once it has been.
pub(super) fn saved_name() -> Option<String> {
    SAVED_AS.lock().as_ref().map(|x| x.name.clone())
}

/// Sends the scenario the game was launched from to the app to save as it was launched, under its
/// own id and name, its computer players' units given their orders by the replay it was taken
/// from where `from_replay`, holding still otherwise: for a scenario never saved, which the
/// position played changes nothing of.
pub(super) fn save_launched(from_replay: bool) {
    let Some(launched) = launched_scenario() else {
        return;
    };
    let mut saves = SAVES.lock();
    if saves.in_flight.is_some() {
        debug!("Sandbox scenario: not saved: a save is already in flight");
        return;
    }
    let mut scenario = launched.clone();
    scenario.updated_at = now_iso();
    let controlled_by = match from_replay && scenario.from_replay.is_some() {
        true => ControlledBy::Replay,
        false => ControlledBy::HoldStill,
    };
    for player in &mut scenario.players {
        if player.kind == PlayerKind::Computer {
            player.controlled_by = Some(controlled_by);
            if controlled_by != ControlledBy::Replay {
                player.replay_end = None;
            }
        }
    }
    let identity = Identity {
        id: scenario.id.clone(),
        name: scenario.name.clone(),
        description: scenario.description.clone(),
        created_at: scenario.created_at.clone(),
    };
    let request_id = saves.next_request;
    saves.next_request += 1;
    info!(
        "Sandbox scenario: saving {} \"{}\" as launched (request {request_id}), its opponents \
         {controlled_by:?}",
        scenario.id, scenario.name,
    );
    saves.in_flight = Some(InFlight {
        request_id,
        since: Instant::now(),
        simplified: Vec::new(),
        identity,
    });
    game_thread::send_game_msg_to_async(GameThreadMessage::SandboxScenarioSave(Box::new(
        SandboxScenarioSave {
            request_id,
            overwrite: false,
            scenario: Box::new(scenario),
        },
    )));
}

/// Captures the game as a scenario and sends it to the app to save, writing over the current one
/// unless `as_new` is set or there is none. Must run between logic steps.
pub(super) unsafe fn save(bw: &BwScr, as_new: bool) {
    if let Some(reason) = unavailable(bw) {
        debug!("Sandbox scenario: not saved: {reason:?}");
        #[cfg(debug_assertions)]
        super::debug::note_saved(Err(&format!("{reason:?}")));
        return;
    }
    let mut saves = SAVES.lock();
    if saves.in_flight.is_some() {
        debug!("Sandbox scenario: not saved: a save is already in flight");
        #[cfg(debug_assertions)]
        super::debug::note_saved(Err("a save is already in flight"));
        return;
    }
    let now = now_iso();
    let overwrite = current_identity().filter(|_| !as_new);
    let identity = overwrite.clone().unwrap_or_else(|| Identity {
        id: new_uuid(),
        name: default_name(),
        description: None,
        created_at: now.clone(),
    });
    let request_id = saves.next_request;
    saves.next_request += 1;
    let Some((mut scenario, simplified)) = (unsafe { capture_scenario(bw, false) }) else {
        warn!("Sandbox scenario: nothing could be captured");
        #[cfg(debug_assertions)]
        super::debug::note_saved(Err("nothing could be captured"));
        saves.last = Some(ScenarioSaveView {
            seq: request_id,
            result: Err(ScenarioSaveFailure::Failed),
        });
        return;
    };
    scenario.id = identity.id.clone();
    scenario.name = identity.name.clone();
    scenario.description = identity.description.clone();
    scenario.created_at = identity.created_at.clone();
    scenario.updated_at = now;
    info!(
        "Sandbox scenario: saving {} \"{}\" (request {request_id}, {}): {} players, {} units, {} \
         resources, simplified {simplified:?}, {} pass and {} fail goals, {} moments, reference \
         run {:?}",
        scenario.id,
        scenario.name,
        if overwrite.is_some() {
            "over the current one"
        } else {
            "as new"
        },
        scenario.players.len(),
        scenario.units.len(),
        scenario.resources.len(),
        scenario.goals.pass.len(),
        scenario.goals.fail.len(),
        scenario.moments.len(),
        scenario
            .reference
            .as_ref()
            .map(|x| (x.frames, x.commands.len())),
    );
    saves.in_flight = Some(InFlight {
        request_id,
        since: Instant::now(),
        simplified,
        identity,
    });
    game_thread::send_game_msg_to_async(GameThreadMessage::SandboxScenarioSave(Box::new(
        SandboxScenarioSave {
            request_id,
            overwrite: overwrite.is_some(),
            scenario: Box::new(scenario),
        },
    )));
}

/// Captures the game as a scenario with what the builder made of it, and the states of units it
/// saved simplified. `rebuilt` is whether it is for the position to be rebuilt in this game, which
/// keeps the recordings of sides set to hold still for the builder (see
/// [`super::authoring::sides_for_save`]). Must run between logic steps.
unsafe fn capture_scenario(
    bw: &BwScr,
    rebuilt: bool,
) -> Option<(Scenario, Vec<(SimplifiedState, u32)>)> {
    let captured = unsafe { capture::capture(bw)? };
    // A position never edited, or edited back to what it was, is saved as the scenario read, which
    // the game rebuilds to the same state: what it captures of it may differ, in air units pushed
    // apart a pixel by their first frame, a patrol's way back, the order units and resources are
    // listed in and what a file written by an earlier build left out (the creep), and would be
    // another start, and another challenge.
    let as_opened = match as_read() {
        Some(read) => unsafe { units_as_opened(bw, read, &captured) },
        None => None,
    };
    let capture::Captured {
        mut scenario,
        simplified,
        mut indexes,
        player_ids,
    } = captured;
    if let Some(read) = as_read()
        && let Some(as_opened) = as_opened
    {
        debug!("Sandbox scenario: the position is the one opened on, saved as it was read");
        scenario.players = read.players.clone();
        scenario.resources = read.resources.clone();
        scenario.creep = read.creep.clone();
        scenario.units = read.units.clone();
        scenario.from_replay = read.from_replay.clone();
        indexes = as_opened;
    }
    let player_index = |player: u8| {
        player_ids
            .iter()
            .position(|&x| x == player)
            .map(|x| x as u8)
    };
    let unit_index = |tag: u32| {
        let unit = unsafe { UnitTag(tag).unit(bw)? };
        indexes.get(&(*unit as usize)).copied()
    };
    let authored = super::authoring::for_save(
        unsafe { super::authoring::map_pixels(bw) },
        player_index,
        unit_index,
    );
    if let Some(authored) = &authored {
        let counts = (scenario.units.len(), authored.areas.len());
        for super::authoring::SavedSide {
            index,
            controlled_by,
            recording,
            mut rules,
            replay_end,
        } in super::authoring::sides_for_save(player_index, unit_index, counts, rebuilt)
        {
            // A unit given to another player since it was grouped is no longer the side's.
            for group in rules.iter_mut().flat_map(|x| x.groups.iter_mut()) {
                group.units.retain(|&unit| {
                    scenario
                        .units
                        .iter()
                        .any(|x| x.index == unit && x.owner == index)
                });
            }
            if let Some(player) = scenario
                .players
                .get_mut(usize::from(index))
                .filter(|x| x.kind == PlayerKind::Computer)
            {
                // A position no longer the replay's has no replay to be played by.
                player.controlled_by = Some(match controlled_by {
                    ControlledBy::Replay if scenario.from_replay.is_none() => {
                        ControlledBy::HoldStill
                    }
                    other => other,
                });
                player.recording = recording;
                player.rules = rules;
                player.replay_end = replay_end.filter(|_| scenario.from_replay.is_some());
            }
        }
    }
    if let Some(authored) = authored {
        scenario.seed = authored.seed;
        scenario.vary_luck = authored.vary_luck;
        scenario.vision = authored.vision;
        scenario.areas = authored.areas;
        scenario.goals = authored.goals;
        scenario.levels = authored.levels;
        scenario.moments = authored.moments;
        scenario.reference = authored.reference;
    }
    Some((scenario, simplified))
}

/// Takes in the app's answer to a save.
pub fn saved(answer: &SandboxScenarioSaved) {
    let mut saves = SAVES.lock();
    let Some(in_flight) = saves
        .in_flight
        .take_if(|x| x.request_id == answer.request_id)
    else {
        warn!(
            "Sandbox scenario: an answer to save request {} came with none in flight",
            answer.request_id
        );
        return;
    };
    let result = match &answer.error {
        None => {
            info!(
                "Sandbox scenario: saved {} as \"{}\" (request {})",
                answer.id, answer.name, answer.request_id
            );
            #[cfg(debug_assertions)]
            super::debug::note_saved(Ok(&answer.id));
            *SAVED_AS.lock() = Some(Identity {
                id: answer.id.clone(),
                name: answer.name.clone(),
                ..in_flight.identity
            });
            Ok(ScenarioSaved {
                name: answer.name.clone(),
                simplified: in_flight.simplified,
            })
        }
        Some(error) => {
            warn!(
                "Sandbox scenario: the app couldn't save request {}: {error}",
                answer.request_id
            );
            #[cfg(debug_assertions)]
            super::debug::note_saved(Err(error));
            Err(match answer.refused {
                Some(SandboxSaveRefusal::NotYours) => ScenarioSaveFailure::NotYours,
                Some(SandboxSaveRefusal::Other) | None => ScenarioSaveFailure::Failed,
            })
        }
    };
    saves.last = Some(ScenarioSaveView {
        seq: answer.request_id,
        result,
    });
}

/// A new scenario's name: the map's, then the local date and time.
fn default_name() -> String {
    let map = game_thread::setup_info()
        .and_then(|setup| match &setup.map {
            crate::app_messages::MapInfo::Game(info) => Some(info.name.clone()),
            crate::app_messages::MapInfo::Replay(_) => None,
        })
        .unwrap_or_default();
    // Not chrono::Local, which can panic on zones Wine describes oddly; GetLocalTime can't fail.
    let now = unsafe {
        let mut now: winapi::um::minwinbase::SYSTEMTIME = std::mem::zeroed();
        winapi::um::sysinfoapi::GetLocalTime(&mut now);
        now
    };
    let time = format!(
        "{:04}-{:02}-{:02} {:02}:{:02}",
        now.wYear, now.wMonth, now.wDay, now.wHour, now.wMinute
    );
    name_with_time(&map, &time)
}

/// The longest a scenario's name can be, in UTF-16 code units.
const MAX_NAME: usize = 256;

/// `map` followed by `time`, the map's name cut short enough for the whole to be a name a scenario
/// can have.
fn name_with_time(map: &str, time: &str) -> String {
    match map.trim() {
        "" => time.into(),
        map => {
            let room = MAX_NAME.saturating_sub(time.encode_utf16().count() + 1);
            let map = super::authoring::truncate_utf16(map, room);
            format!("{} {time}", map.trim_end())
        }
    }
}

/// The time now as an ISO 8601 date, read without the game's hooked clock.
fn now_iso() -> String {
    /// FILETIME of 1970-01-01 00:00:00 UTC.
    const UNIX_EPOCH_FILETIME: u64 = 116_444_736_000_000_000;
    let since_epoch = crate::windows::precise_system_time().saturating_sub(UNIX_EPOCH_FILETIME);
    let secs = (since_epoch / 10_000_000) as i64;
    let nanos = (since_epoch % 10_000_000) as u32 * 100;
    chrono::DateTime::from_timestamp(secs, nanos)
        .unwrap_or_default()
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

/// A random (version 4) UUID.
fn new_uuid() -> String {
    let mut bytes = [0u8; 16];
    if let Err(e) = getrandom::fill(&mut bytes) {
        warn!("Sandbox scenario: no OS randomness for a new id: {e}");
        let time = crate::windows::precise_system_time().to_le_bytes();
        bytes[..8].copy_from_slice(&time);
        bytes[8..].copy_from_slice(&std::process::id().to_le_bytes().repeat(2));
    }
    uuid_text(bytes)
}

/// `bytes` as the text of a version 4 UUID.
fn uuid_text(mut bytes: [u8; 16]) -> String {
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    format!(
        "{}-{}-{}-{}-{}",
        &hex[0..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..32]
    )
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn a_uuid_is_written_as_version_4() {
        let text = uuid_text([0xff; 16]);
        assert_eq!(text, "ffffffff-ffff-4fff-bfff-ffffffffffff");
        let text = uuid_text([0; 16]);
        assert_eq!(text, "00000000-0000-4000-8000-000000000000");
    }

    #[test]
    fn a_default_name_fits_a_scenario() {
        let time = "2026-12-18 20:45";
        assert_eq!(
            name_with_time("  Fighting Spirit ", time),
            "Fighting Spirit 2026-12-18 20:45"
        );
        assert_eq!(name_with_time("", time), time);
        let long = name_with_time(&"\u{1F600}".repeat(200), time);
        assert!(long.encode_utf16().count() <= MAX_NAME);
        assert!(long.ends_with(time));
    }

    fn terran() -> Scenario {
        serde_json::from_str(include_str!(
            "../../../../common/sandbox/round-trip-fixtures/terran.json"
        ))
        .unwrap()
    }

    /// `scenario` listed in reverse, its units renumbered from 100 down, with the tag each unit
    /// would have by its new index.
    fn relisted(scenario: &Scenario) -> (Scenario, impl Fn(u32) -> Option<u32>) {
        let count = scenario.units.len() as u32;
        let renumber = move |index: u32| Some(100 + count - index);
        let mut relisted = scenario.clone();
        relisted.units = scenario
            .units
            .iter()
            .rev()
            .map(|unit| renumbered(unit, renumber).unwrap())
            .collect();
        relisted.resources.reverse();
        (relisted, move |index: u32| {
            Some(1000 + (100 + count - index))
        })
    }

    #[test]
    fn a_position_reads_back_the_same_however_it_is_listed() {
        let scenario = terran();
        let (relisted, tag) = relisted(&scenario);
        let read = ReadBack::of(&scenario, |index| Some(1000 + index)).unwrap();
        assert_eq!(ReadBack::of(&relisted, tag), Some(read));
    }

    #[test]
    fn a_unit_changed_reads_back_otherwise() {
        let scenario = terran();
        let read = ReadBack::of(&scenario, |index| Some(1000 + index)).unwrap();
        let mut moved = scenario.clone();
        moved.units[0].x += 1;
        assert_ne!(ReadBack::of(&moved, |index| Some(1000 + index)), Some(read));

        // A passenger moved to another transport names another unit.
        let read = ReadBack::of(&scenario, |index| Some(1000 + index)).unwrap();
        let mut reloaded = scenario.clone();
        let passenger = reloaded
            .units
            .iter()
            .position(|x| x.state.loaded_in.is_some())
            .unwrap();
        let transport = reloaded.units[passenger].state.loaded_in.unwrap();
        let other = reloaded
            .units
            .iter()
            .find(|x| [11, 125].contains(&x.unit_type) && x.index != transport)
            .unwrap()
            .index;
        reloaded.units[passenger].state.loaded_in = Some(other);
        assert_ne!(
            ReadBack::of(&reloaded, |index| Some(1000 + index)),
            Some(read)
        );
    }

    #[test]
    fn a_unit_without_a_tag_reads_back_as_nothing() {
        let scenario = terran();
        assert_eq!(
            ReadBack::of(&scenario, |index| (index != 3).then_some(1000 + index)),
            None
        );
    }
}
