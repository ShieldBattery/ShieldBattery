//! Saved scenarios: a sandbox game saved as a position to be played again another day, and a
//! sandbox game rebuilt from one (see [`crate::sandbox_scenario`] for what one holds).
//!
//! Saving captures what is on the map ([`capture`]) and sends it to the app, which writes it to a
//! file of its own and answers with how that went. Save writes over the scenario the game was
//! started from, or the one it was last saved as; a game started without one, and Save as new,
//! make a new one.
//!
//! A position saved as the game opened on it is saved as the scenario read it. One edited is
//! captured afresh, but each unit the edit left untouched (see [`is_untouched`]) is still saved as
//! read, and so are the resources and creep where nothing changed them: what a capture reads of a
//! rebuilt unit is what the game made of the file, which for air units over one another is never
//! quite the file, and saving that would move them a little further with every edit and save.
//!
//! A game started from a scenario makes none of the usual starting units (see
//! [`start`](super::start)); at its first logic step, before the state it started from is taken,
//! the scenario's units are made and given their orders again ([`rebuild`]), and those saved in a
//! state are brought to it before the position is first shown ([`settle`]). So a reset to the
//! start goes back to the scenario as it was rebuilt.
//!
//! A position edited in the game can be rebuilt in it the same way, as the reference run is
//! recorded from it ([`ask_rebuild`]): the state the game was in at its first logic step, before
//! its scenario was rebuilt, is kept, and put back for the changed setup, saved as a scenario,
//! to be rebuilt and settled from it. The game is then on the position a new game started from that
//! scenario opens on, frame for frame, which is what makes a run recorded from it play back there.
//!
//! A scenario's players are the game setup's slots, in order: the app sets a scenario's game up
//! with one slot per player of the scenario, and a game's players are saved in the order of its
//! setup's slots. The game player id each slot plays as is only known once the game has shuffled them,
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
        let tags = unsafe { capture_tags(bw, captured)? };
        ReadBack::of(&captured.scenario, |index| tags.get(&index).copied())
    }

    /// Whether `now` reads the position as this read it: the same in everything, each unit
    /// [untouched](is_untouched).
    fn reads_as(&self, now: &ReadBack) -> bool {
        self.players == now.players
            && self.resources == now.resources
            && self.creep == now.creep
            && self.units.len() == now.units.len()
            && self
                .units
                .iter()
                .zip(&now.units)
                .all(|(a, b)| a.0 == b.0 && is_untouched(&a.1, &b.1))
    }
}

/// The tag of each unit `captured` saved, by the index it saved it at. `None` outside a game.
unsafe fn capture_tags(bw: &BwScr, captured: &capture::Captured) -> Option<HashMap<u32, u32>> {
    let mut tags = HashMap::with_capacity(captured.indexes.len());
    for (&address, &index) in &captured.indexes {
        let unit = unsafe { Unit::from_ptr(address as *mut crate::bw::Unit)? };
        tags.insert(index, unsafe { UnitTag::of(bw, unit)?.0 });
    }
    Some(tags)
}

/// How far a unit may stand from where a capture read it at opening, in map pixels (the x and y
/// distances summed), and still be the unit read then. Air units over one another are pushed apart
/// a pixel or two each time the world runs, and a rebuild places them where they were saved, which
/// the world then pushes apart again: what a capture reads of them is never quite where they were
/// saved. The round trip's comparison of saved positions allows as much.
const UNMOVED_PIXELS: i32 = 4;

/// Whether a unit read as `now` is still the unit read as `opened` at opening, both read back with
/// their tags (see [`ReadBack`]): every field the same, but for its place, which may be up to
/// [`UNMOVED_PIXELS`] away.
///
/// This is what a unit untouched since the position opened is. A unit is changed by whatever
/// changes what a capture reads of it: an order given to it on the setup, as the person or acting
/// as its owner (in the held world it changes the order read, not the place); its hit points set; a
/// unit it names (its transport, its building, its target, its rally) erased; anything a run whose
/// end was made the setup changed of it (moved farther, hurt, an order done, research or training
/// on, energy regained); or being given to another player. A unit killed or erased is gone from the
/// capture, and one placed is new to it. A change that leaves nothing different for a capture to
/// read (an order the unit was already following, health set to what it had) leaves it untouched:
/// the file has no way to say otherwise.
fn is_untouched(opened: &ScenarioUnit, now: &ScenarioUnit) -> bool {
    let moved = (opened.x - now.x).abs() + (opened.y - now.y).abs();
    moved <= UNMOVED_PIXELS
        && ScenarioUnit {
            x: opened.x,
            y: opened.y,
            ..now.clone()
        } == *opened
}

/// A fresh capture's units with each unit untouched since opening saved as it was read (see
/// [`merge_units`]).
#[derive(Debug, PartialEq)]
struct Merged {
    units: Vec<ScenarioUnit>,
    /// The index each unit is saved at, by its tag.
    indexes: HashMap<u32, u32>,
    /// How many units were saved as read, as captured although read, captured as new, and how many
    /// units read are gone.
    kept: usize,
    changed: usize,
    added: usize,
    removed: usize,
}

/// The units of a fresh capture, `captured` (`captured_tag` giving the tag of each by its index),
/// to be saved for a position read as `read` (`read_tag` giving the tag of the unit made for each
/// by its index), whose capture at opening read `opened` (by tag, see [`ReadBack`]).
///
/// A unit read and still there is saved where it was listed in `read`, as it was read if it is
/// [untouched](is_untouched) and as captured otherwise; units new to the position follow, as
/// captured, in the order the capture listed them. The units are numbered in that order, and
/// every index a unit names another by follows: a unit saved as read names the units it named,
/// at their new indexes. So a position read from a capture of the same build, in which nothing was
/// removed, keeps every untouched unit exactly as its file had it, index included. `None` if a
/// captured unit has no tag, or names a unit with none.
fn merge_units(
    read: &[ScenarioUnit],
    read_tag: impl Fn(u32) -> Option<u32>,
    opened: &[(u32, ScenarioUnit)],
    captured: &[ScenarioUnit],
    captured_tag: impl Fn(u32) -> Option<u32>,
) -> Option<Merged> {
    let mut by_tag: HashMap<u32, (&ScenarioUnit, ScenarioUnit)> = HashMap::new();
    for unit in captured {
        let tag = captured_tag(unit.index)?;
        by_tag.insert(tag, (unit, renumbered(unit, &captured_tag)?));
    }
    let opened: HashMap<u32, &ScenarioUnit> = opened.iter().map(|(tag, x)| (*tag, x)).collect();
    let mut order: Vec<(u32, Option<&ScenarioUnit>)> = Vec::with_capacity(captured.len());
    let mut placed = std::collections::HashSet::new();
    let mut removed = 0;
    for unit in read {
        match read_tag(unit.index) {
            Some(tag) if by_tag.contains_key(&tag) && placed.insert(tag) => {
                order.push((tag, Some(unit)))
            }
            _ => removed += 1,
        }
    }
    let mut added = 0;
    for unit in captured {
        let tag = captured_tag(unit.index)?;
        if placed.insert(tag) {
            order.push((tag, None));
            added += 1;
        }
    }
    let indexes: HashMap<u32, u32> = order
        .iter()
        .enumerate()
        .map(|(i, &(tag, _))| (tag, i as u32))
        .collect();
    let (mut kept, mut changed) = (0, 0);
    let mut units = Vec::with_capacity(order.len());
    for &(tag, read) in &order {
        let (unit, read_back) = by_tag.get(&tag)?;
        let as_read = read
            .filter(|_| opened.get(&tag).is_some_and(|x| is_untouched(x, read_back)))
            .and_then(|x| renumbered(x, |index| indexes.get(&read_tag(index)?).copied()));
        units.push(match as_read {
            Some(unit) => {
                kept += 1;
                unit
            }
            None => {
                if read.is_some() {
                    changed += 1;
                }
                renumbered(unit, |index| indexes.get(&captured_tag(index)?).copied())?
            }
        });
    }
    Some(Merged {
        units,
        indexes,
        kept,
        changed,
        added,
        removed,
    })
}

/// The resources a fresh capture found, `captured`, to be saved for a position read as `read`,
/// whose capture at opening found `opened` (sorted by place, see [`ReadBack`]): those read, as
/// listed, if the capture finds them as it did at opening; else those still there in the order
/// `read` listed them, with the amounts they hold now, and those new to it after.
fn merge_resources(
    read: &[ScenarioResource],
    opened: &[ScenarioResource],
    captured: &[ScenarioResource],
) -> Vec<ScenarioResource> {
    let mut sorted = captured.to_vec();
    sorted.sort_by_key(|x| (x.x, x.y, x.amount));
    if sorted == opened {
        return read.to_vec();
    }
    let mut taken = vec![false; captured.len()];
    let mut merged = Vec::with_capacity(captured.len());
    for resource in read {
        let found = captured
            .iter()
            .enumerate()
            .position(|(i, x)| !taken[i] && (x.x, x.y) == (resource.x, resource.y));
        if let Some(i) = found {
            taken[i] = true;
            merged.push(captured[i]);
        }
    }
    merged.extend(captured.iter().zip(&taken).filter(|x| !x.1).map(|x| *x.0));
    merged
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

/// Whether a changed setup can be rebuilt in this game: it was started from a scenario, whose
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

/// Saves the setup as a scenario, kept in the game, to be rebuilt from the state the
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
        "Sandbox scenario: rebuilding the setup: {} units, {} resources",
        scenario.units.len(),
        scenario.resources.len()
    );
    // Kept for the rest of the game: the settle and what the position is read as hold it.
    *REBUILD_DUE.lock() = Some(Box::leak(Box::new(scenario)));
    true
}

/// Whether a rebuild of the setup is due or running.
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
/// on that frame with that state hash, or when `captured` reads it as it was read then, each unit
/// [untouched](is_untouched): an edit that saves nothing different (units given to a player the
/// scenario doesn't have, a unit placed and erased again) leaves it the scenario's.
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
            if !OPENED_READ
                .lock()
                .as_ref()
                .is_some_and(|x| x.reads_as(&read_back))
            {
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

/// The units of `captured` with those untouched since the position opened saved as `read` has them
/// (see [`merge_units`]), and the index each unit is saved at by its address, with the resources
/// and creep saved as read where the capture finds them as it did at opening. `None` outside a
/// game, or before the position opened.
unsafe fn untouched_as_read(
    bw: &BwScr,
    read: &Scenario,
    captured: &capture::Captured,
) -> Option<Untouched> {
    unsafe {
        let opened = OPENED_READ.lock();
        let opened = opened.as_ref()?;
        let read_tags: HashMap<u32, u32> = REBUILT_UNITS
            .lock()
            .iter()
            .map(|&(index, tag)| (index, tag.0))
            .collect();
        let tags = capture_tags(bw, captured)?;
        let merged = merge_units(
            &read.units,
            |index| read_tags.get(&index).copied(),
            &opened.units,
            &captured.scenario.units,
            |index| tags.get(&index).copied(),
        )?;
        let indexes = captured
            .indexes
            .iter()
            .filter_map(|(&address, index)| Some((address, *merged.indexes.get(tags.get(index)?)?)))
            .collect();
        let resources = merge_resources(
            &read.resources,
            &opened.resources,
            &captured.scenario.resources,
        );
        let creep = match captured.scenario.creep == opened.creep {
            true => read.creep.clone(),
            false => captured.scenario.creep.clone(),
        };
        Some(Untouched {
            merged,
            indexes,
            resources,
            creep,
        })
    }
}

/// What a changed setup saves as it was read (see [`untouched_as_read`]).
struct Untouched {
    merged: Merged,
    /// The index each unit is saved at, by its address.
    indexes: HashMap<usize, u32>,
    resources: Vec<ScenarioResource>,
    creep: Vec<CreepRun>,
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
/// one practiced from a moment of a game, which only Save keeps.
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

/// Notes that a save asked for couldn't be made, the position to save not being one the game could
/// be put on.
pub(super) fn note_not_saved() {
    let mut saves = SAVES.lock();
    let seq = saves.next_request;
    saves.next_request += 1;
    #[cfg(debug_assertions)]
    super::debug::note_saved(Err("the position to save couldn't be put in place"));
    saves.last = Some(ScenarioSaveView {
        seq,
        result: Err(ScenarioSaveFailure::Failed),
    });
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
    // apart a pixel by their first frame, the order units and resources are listed in and what a
    // file written by an earlier build left out (the creep), and would be another start, and
    // another challenge.
    let as_opened = match as_read() {
        Some(read) => unsafe { units_as_opened(bw, read, &captured) },
        None => None,
    };
    // A position edited is captured afresh, but the units the edit left untouched are saved as
    // they were read, and so are the resources and creep it left as they were: a fresh capture of
    // them is what the rebuild made of the file, not the file, and every edit and save would move
    // them a little further from it.
    let untouched = match (as_read(), &as_opened) {
        (Some(read), None) => unsafe { untouched_as_read(bw, read, &captured) },
        _ => None,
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
    } else if let Some(read) = as_read() {
        // What each player has explored isn't captured from a sandbox game, which may show the
        // whole map: it stays as read, as a moment cut from a replay has it.
        if read.players.len() == scenario.players.len() {
            for (player, read) in scenario.players.iter_mut().zip(&read.players) {
                player.explored = read.explored.clone();
            }
        }
        if let Some(Untouched {
            merged,
            indexes: merged_indexes,
            resources,
            creep,
        }) = untouched
        {
            debug!(
                "Sandbox scenario: the position was edited: {} units saved as they were read, {} \
                 changed, {} added, {} gone",
                merged.kept, merged.changed, merged.added, merged.removed,
            );
            scenario.units = merged.units;
            scenario.resources = resources;
            scenario.creep = creep;
            indexes = merged_indexes;
        }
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

    /// The terran fixture's units as a capture would list them afresh: in reverse, numbered from
    /// 100 down, each with the tag of the unit read at its old index (`1000 + index`), and how
    /// to tell a captured unit's tag by its index.
    fn captured_again(scenario: &Scenario) -> (Vec<ScenarioUnit>, impl Fn(u32) -> Option<u32>) {
        let (relisted, _) = relisted(scenario);
        let count = scenario.units.len() as u32;
        (relisted.units, move |index: u32| {
            (index > 100 && index <= 100 + count).then(|| 1000 + (100 + count - index))
        })
    }

    fn opened(scenario: &Scenario) -> Vec<(u32, ScenarioUnit)> {
        ReadBack::of(scenario, |index| Some(1000 + index))
            .unwrap()
            .units
    }

    fn read_tag(index: u32) -> Option<u32> {
        Some(1000 + index)
    }

    #[test]
    fn untouched_units_are_saved_as_read_and_new_ones_follow() {
        let scenario = terran();
        let (mut captured, tag) = captured_again(&scenario);
        // The world pushed one unit two pixels, which leaves it untouched; another was given a
        // new order, and one more was placed.
        captured[0].x += 2;
        let changed = captured[1].index;
        captured[1].order = ScenarioOrder::Move { x: 100, y: 200 };
        let placed = ScenarioUnit {
            index: 7,
            x: 1000,
            order: ScenarioOrder::None,
            state: Default::default(),
            ..scenario.units[0].clone()
        };
        captured.push(placed.clone());
        let tag = |index: u32| match index {
            7 => Some(5000),
            other => tag(other),
        };
        let merged = merge_units(
            &scenario.units,
            read_tag,
            &opened(&scenario),
            &captured,
            tag,
        )
        .unwrap();
        let count = scenario.units.len();
        assert_eq!(
            (merged.kept, merged.changed, merged.added, merged.removed),
            (count - 1, 1, 1, 0)
        );
        let changed = (tag(changed).unwrap() - 1000) as usize;
        for (i, unit) in merged.units[..count].iter().enumerate() {
            match i == changed {
                true => assert_eq!(unit.order, ScenarioOrder::Move { x: 100, y: 200 }),
                false => assert_eq!(unit, &scenario.units[i]),
            }
        }
        assert_eq!(
            merged.units[count],
            ScenarioUnit {
                index: count as u32,
                ..placed
            }
        );
        assert_eq!(merged.indexes.get(&5000), Some(&(count as u32)));
    }

    #[test]
    fn a_unit_moved_further_or_changed_is_captured() {
        let scenario = terran();
        let (mut captured, tag) = captured_again(&scenario);
        captured[0].x += 3;
        captured[0].y += 2;
        captured[1].hit_points -= 1.0;
        let merged = merge_units(
            &scenario.units,
            read_tag,
            &opened(&scenario),
            &captured,
            &tag,
        )
        .unwrap();
        assert_eq!(merged.changed, 2);
        let moved = (tag(captured[0].index).unwrap() - 1000) as usize;
        assert_eq!(merged.units[moved].x, scenario.units[moved].x + 3);
        let hurt = (tag(captured[1].index).unwrap() - 1000) as usize;
        assert_eq!(
            merged.units[hurt].hit_points,
            scenario.units[hurt].hit_points - 1.0
        );
    }

    #[test]
    fn units_after_one_gone_are_numbered_down_with_what_names_them() {
        let scenario = terran();
        let (captured, tag) = captured_again(&scenario);
        // The first unit that names no other and that none names is erased.
        let named: Vec<u32> = scenario
            .units
            .iter()
            .flat_map(|unit| {
                let named = std::cell::RefCell::new(Vec::new());
                renumbered(unit, |index| {
                    named.borrow_mut().push(index);
                    Some(index)
                });
                named.into_inner()
            })
            .collect();
        let gone = scenario
            .units
            .iter()
            .position(|x| named.iter().filter(|&&i| i == x.index).count() == 1)
            .unwrap();
        let gone_tag = 1000 + gone as u32;
        let captured: Vec<ScenarioUnit> = captured
            .into_iter()
            .filter(|x| tag(x.index) != Some(gone_tag))
            .collect();
        let merged = merge_units(
            &scenario.units,
            read_tag,
            &opened(&scenario),
            &captured,
            &tag,
        )
        .unwrap();
        assert_eq!((merged.kept, merged.removed), (scenario.units.len() - 1, 1));
        let expected: Vec<ScenarioUnit> = scenario
            .units
            .iter()
            .filter(|x| x.index != gone as u32)
            .map(|unit| {
                renumbered(unit, |index| {
                    Some(if index > gone as u32 {
                        index - 1
                    } else {
                        index
                    })
                })
                .unwrap()
            })
            .collect();
        assert_eq!(merged.units, expected);
    }

    #[test]
    fn resources_are_saved_as_read_unless_they_changed() {
        let resource = |x: i32, amount: u16| ScenarioResource { x, y: 0, amount };
        let read = vec![resource(3, 30), resource(1, 10), resource(2, 20)];
        let mut opened = read.clone();
        opened.sort_by_key(|x| (x.x, x.y, x.amount));
        let captured = vec![resource(1, 10), resource(2, 20), resource(3, 30)];
        assert_eq!(merge_resources(&read, &opened, &captured), read);
        // One mined, one mined out, one new: those left keep their order.
        let captured = vec![resource(4, 40), resource(2, 20), resource(3, 25)];
        assert_eq!(
            merge_resources(&read, &opened, &captured),
            vec![resource(3, 25), resource(2, 20), resource(4, 40)]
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
