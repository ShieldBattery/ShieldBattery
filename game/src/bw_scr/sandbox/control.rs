//! Acting as another player of a sandbox game: selecting their units with the game's own selection,
//! giving them orders from the command card, the hotkeys and a right click, and having every such
//! command take effect at once, even where the world is held still and no logic step runs.
//!
//! What makes the game's UI act for a player is the local player id: box selection keeps to that
//! player's units, the command card and the hotkeys are offered for them, and the resources shown
//! are theirs. So while the person acts as another player, that id is the other player's, but only
//! between the game loop's calls for a logic step. Each call puts the person's own id back for its
//! whole length (see [`as_person`]), so everything the sandbox carries out there (its queued
//! actions, the states it takes and puts back) and every logic step sees the person as the local
//! player, and nothing of the other identity reaches the simulation or the states kept of it. The
//! person's storm id is never changed. The minimap's units are drawn as the person too (see
//! [`draw_as_person`]), so everyone keeps their color there whoever's units are selected.
//!
//! The commands the person gives go out through the game's command sender. The game would keep them
//! for its next turn, which a world held still never takes, and run them as the person: so each one
//! that acts on units (selecting them, ordering them, training, building, research and control
//! groups) is taken out there and run between steps as the player acted as (see
//! [`super::orders::run_commands`]). The orders given on the setup are part of it from then on: the
//! game runs from them.
//!
//! Selecting a unit of another player makes the person act as that player, so a click on one of
//! their units is all it takes to command them, and a click on one of the person's own takes them
//! back. The map's neutral units are commanded the same way, all but its minerals and geysers, which
//! take no orders (see [`takes_orders`]). Leaving the game makes them themselves again.
//!
//! Of a box over units that aren't the player acted as's, the game selects just one, or a building
//! or a geyser among them, and a double click or a Ctrl+click on one of them selects only it. So
//! the press that made such a selection is kept (see [`note_gesture`]), and the selection the game
//! makes for it (see [`note_selected`]) is widened to the units of one owner the box covers (see
//! [`preferred_owner`]), or to those of the clicked one's kind and owner on screen, before the person
//! acts as them. A box that covers something of the player acted as keeps to that, as the game's own
//! selection does. The map's neutral units are selected together the same way, critters among them.

use std::cmp::Reverse;
use std::time::{Duration, Instant};

use bw_dat::UnitId;
use overlay_ui::sandbox::NEUTRAL_PLAYER;
use parking_lot::Mutex;

use super::orders::SELECTION_SLOTS;
use super::{MapArea, SandboxAction, queue};
use crate::bw::Bw;
use crate::bw::unit::Unit;
use crate::bw_scr::BwScr;
use crate::game_thread;

struct Control {
    /// The player the person acts as, while it isn't themselves.
    acting_as: Option<u8>,
    /// The person's own local player id while another one is written in its place.
    person: Option<u8>,
    /// Whether what the units selected can do has changed without the game noticing.
    console_outdated: bool,
}

static CONTROL: Mutex<Control> = Mutex::new(Control {
    acting_as: None,
    person: None,
    console_outdated: false,
});

/// What the person's last press on the map asked of the game's selection, past the unit the game
/// picks with it.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub(in crate::bw_scr) enum SelectGesture {
    /// A box drawn over `area`.
    Box(MapArea),
    /// A double click or a Ctrl+click, which selects every unit of the kind clicked in `area`, the
    /// part of the map on screen.
    SameKind(MapArea),
}

/// A press's gesture, and what came of it.
#[derive(Copy, Clone)]
struct NotedGesture {
    gesture: SelectGesture,
    at: Instant,
    /// Whether the game has selected something since the press. Until it has, the selection is the
    /// one from before the press: the game selects with the release, and a press that gives an
    /// order or hits nothing selects nothing at all.
    selected: bool,
}

/// The last press's gesture.
static GESTURE: Mutex<Option<NotedGesture>> = Mutex::new(None);

/// How long after a press the selection it made is still taken to come from it.
const GESTURE_LIFETIME: Duration = Duration::from_secs(1);

/// Keeps what the person's press on the map that the game is taking asks of its selection, or
/// `None` for a plain click, which asks for just the unit clicked.
pub(in crate::bw_scr) fn note_gesture(gesture: Option<SelectGesture>) {
    *GESTURE.lock() = gesture.map(|gesture| NotedGesture {
        gesture,
        at: Instant::now(),
        selected: false,
    });
}

/// Notes that the game selected something for the person, as opposed to a step or the sandbox
/// changing what is selected.
pub(in crate::bw_scr) fn note_selected() {
    if let Some(noted) = &mut *GESTURE.lock() {
        noted.selected = true;
    }
}

/// The gesture of the last press, once the game has made its selection for it and while it is
/// fresh.
fn recent_gesture() -> Option<SelectGesture> {
    GESTURE
        .lock()
        .filter(|noted| noted.selected && noted.at.elapsed() < GESTURE_LIFETIME)
        .map(|noted| noted.gesture)
}

/// Whether the person can act as `player`: one of the eight, or the one the map's neutral units
/// belong to.
pub(super) fn can_act_as(player: u8) -> bool {
    player < 8 || player == NEUTRAL_PLAYER
}

/// Whether `unit` is one of the map's minerals or geysers.
pub(super) fn is_resource(unit: UnitId) -> bool {
    use bw_dat::unit;
    matches!(
        unit,
        unit::MINERAL_FIELD_1
            | unit::MINERAL_FIELD_2
            | unit::MINERAL_FIELD_3
            | unit::VESPENE_GEYSER
    )
}

pub(super) fn is_critter(unit: UnitId) -> bool {
    use bw_dat::unit;
    matches!(
        unit,
        unit::RHYNADON
            | unit::BENGALAAS
            | unit::SCANTID
            | unit::KAKARU
            | unit::RAGNASAUR
            | unit::URSADON
    )
}

/// Whether selecting `unit`, one of `owner`'s, makes the person act as `owner`. The map's minerals
/// and geysers don't: they take no orders, and clicking one only looks at what it holds.
fn takes_orders(unit: UnitId, owner: u8) -> bool {
    can_act_as(owner) && !(owner == NEUTRAL_PLAYER && is_resource(unit))
}

/// Whether `unit` can be selected with others: what the game would select together, and neutral
/// critters, which it only ever selects one at a time but shows as a group like any other unit.
unsafe fn selected_with_others(unit: Unit) -> bool {
    let neutral_critter = unit.player() >= 8 && is_critter(unit.id());
    neutral_critter || unsafe { crate::bw_scr::selection::can_be_group_selected(*unit) }
}

/// Whose units a box selects, of the `owners` of all it covers: the person's own, then those of the
/// player with the most there, then the map's.
fn preferred_owner(owners: &[u8], person: Option<u8>) -> Option<u8> {
    let count = |owner: u8| owners.iter().filter(|&&x| x == owner).count();
    let rank = |owner: u8| {
        (
            Some(owner) == person,
            owner < 8,
            count(owner),
            Reverse(owner),
        )
    };
    owners.iter().copied().max_by_key(|&owner| rank(owner))
}

/// The units `gesture` selects where the game picked just `picked`, all of one owner: of those the
/// person can see and that are selected together, the ones the box covers, or the ones of
/// `picked`'s kind and owner on screen. Just `picked` when there are none.
unsafe fn widened(bw: &BwScr, gesture: SelectGesture, picked: Unit) -> Vec<Unit> {
    unsafe {
        let (area, kind) = match gesture {
            SelectGesture::Box(area) => (area, None),
            SelectGesture::SameKind(area) => (area, Some(picked.id())),
        };
        let visions = bw.local_visions.resolve();
        let found: Vec<Unit> = bw
            .active_units()
            .filter(|&unit| {
                let seen = unit
                    .sprite()
                    .is_some_and(|sprite| (**sprite).visibility_mask & visions != 0);
                kind.is_none_or(|kind| unit.id() == kind)
                    && !super::is_dying_or_erased(unit)
                    && seen
                    && area.touches(unit)
                    && selected_with_others(unit)
            })
            .collect();
        // Acting as the map's neutral units, the game takes a mineral field in the box for one of
        // their own and picks it over everyone else's units.
        let keeps_owner =
            acting_as(bw) == Some(picked.player()) && takes_orders(picked.id(), picked.player());
        let owner = match kind {
            None if !keeps_owner => {
                let owners: Vec<u8> = found.iter().map(|unit| unit.player()).collect();
                preferred_owner(&owners, person(bw))
            }
            _ => Some(picked.player()),
        };
        // The one picked goes first, so it is never among those there is no room for.
        let (first, others): (Vec<Unit>, Vec<Unit>) = found
            .into_iter()
            .filter(|unit| Some(unit.player()) == owner)
            .partition(|&unit| unit == picked);
        let units: Vec<Unit> = first
            .into_iter()
            .chain(others)
            .take(SELECTION_SLOTS)
            .collect();
        match units.is_empty() {
            true => vec![picked],
            false => units,
        }
    }
}

/// Has the units selected selected again once the person is back to who they act as, which rebuilds
/// the console for them: the game looks at what a selection's buttons can do again only when
/// something of its own changes it. The game's command that selects them goes with it, for none as
/// well, so what the game last sent as selected is what is selected from then on.
pub(super) fn rebuild_console() {
    CONTROL.lock().console_outdated = true;
}

/// The units to select again so that the console is rebuilt, if it has to be: none if nothing is
/// selected.
unsafe fn outdated_selection(bw: &BwScr) -> Option<Vec<*mut crate::bw::Unit>> {
    if !std::mem::take(&mut CONTROL.lock().console_outdated) {
        return None;
    }
    let units = unsafe { super::selected(bw) };
    Some(units.iter().map(|unit| **unit).collect())
}

/// Puts the person's own identity back for as long as `f` runs, and the identity of the player
/// they act as back once it has returned.
pub(super) unsafe fn as_person<R>(bw: &BwScr, f: impl FnOnce() -> R) -> R {
    unsafe {
        lift(bw);
        let result = f();
        let outdated = outdated_selection(bw);
        let reselect = follow_selection(bw).or(outdated);
        apply(bw);
        // Selected again only now, so the console is rebuilt for who the person acts as, and the
        // command that selects them, which their next orders act on, is run as that player.
        if let Some(units) = reselect {
            let acting_as = acting_as(bw);
            match units.iter().all(|&unit| Some((*unit).player) == acting_as) {
                true => bw.engine_select_and_send(&units),
                false => bw.engine_select(&units),
            }
        }
        result
    }
}

/// Puts back the local player id it was made over when it is dropped (see [`draw_as_person`]).
pub(in crate::bw_scr) struct DrawnAsPerson<'a> {
    bw: &'a BwScr,
    acting_as: u32,
}

impl Drop for DrawnAsPerson<'_> {
    fn drop(&mut self) {
        unsafe { self.bw.local_player_id.write(self.acting_as) };
    }
}

/// Has what is drawn until the guard is dropped drawn for the person themselves. `None` while they
/// are who the game takes them for already.
///
/// The game draws the minimap's units in the logic step and, every now and then, between steps as
/// well, and gives the local player's their own color: drawn for the player acted as, that player's
/// and the person's would change colors for as long as that one drawing is up.
pub(in crate::bw_scr) fn draw_as_person(bw: &BwScr) -> Option<DrawnAsPerson<'_>> {
    let person = u32::from(CONTROL.lock().person?);
    let acting_as = unsafe { bw.local_player_id.resolve() };
    if acting_as == person {
        return None;
    }
    unsafe { bw.local_player_id.write(person) };
    Some(DrawnAsPerson { bw, acting_as })
}

/// The person's own player id: the local player id, or what it was before another was written in
/// its place. `None` for an observer, or before the game has one.
pub(super) unsafe fn person(bw: &BwScr) -> Option<u8> {
    let control = CONTROL.lock();
    match control.person {
        Some(person) => Some(person),
        None => u8::try_from(unsafe { bw.local_player_id.resolve() })
            .ok()
            .filter(|&x| x < 8),
    }
}

/// The player the person acts as.
pub(super) unsafe fn acting_as(bw: &BwScr) -> Option<u8> {
    let acting_as = CONTROL.lock().acting_as;
    acting_as.or_else(|| unsafe { person(bw) })
}

/// The other player the person acts as, or `None` while they are themselves.
#[cfg(debug_assertions)]
pub(super) fn acting_as_other() -> Option<u8> {
    CONTROL.lock().acting_as
}

/// Writes the person's own id back, if another is written.
unsafe fn lift(bw: &BwScr) {
    let mut control = CONTROL.lock();
    if let Some(person) = control.person.take() {
        unsafe { bw.local_player_id.write(u32::from(person)) };
    }
}

/// Writes the id of the player the person acts as in place of their own, if they act as another.
unsafe fn apply(bw: &BwScr) {
    let mut control = CONTROL.lock();
    let Some(player) = control.acting_as else {
        return;
    };
    unsafe {
        let Some(own) = u8::try_from(bw.local_player_id.resolve())
            .ok()
            .filter(|&x| x < 8)
        else {
            control.acting_as = None;
            return;
        };
        if own == player {
            control.acting_as = None;
            return;
        }
        control.person = Some(own);
        bw.local_player_id.write(u32::from(player));
    }
}

/// Makes the person act as `player`, or as themselves. Runs between steps, with the person's own
/// identity in place. The selection is emptied, since it holds the units of who they acted as
/// before; the game's UI is rebuilt for the new identity on the next selection.
pub(super) unsafe fn act_as(bw: &BwScr, player: Option<u8>) {
    unsafe {
        let person = person(bw);
        let player = player.filter(|&x| x < 8 && Some(x) != person);
        let mut control = CONTROL.lock();
        if control.acting_as == player {
            return;
        }
        let before = control.acting_as;
        control.acting_as = player;
        drop(control);
        bw.engine_select(&[]);
        debug!("Sandbox: acting as {player:?} (the person is {person:?}), was {before:?}");
    }
}

/// Makes the person act as the owner of the units they have selected, when those are all one other
/// player's. Returns the units to select again once the new identity is in place, which rebuilds the
/// console for it and makes them the owner's selection in the simulation: the selection command the
/// game sent for them is run as the player acted as before.
///
/// Nobody is acted as for a unit that takes no orders (see [`takes_orders`]).
unsafe fn follow_selection(bw: &BwScr) -> Option<Vec<*mut crate::bw::Unit>> {
    unsafe {
        if bw.game().is_null() {
            return None;
        }
        let mut selected: Vec<Unit> = bw.client_selection().into_iter().flatten().collect();
        let picked = *selected.first()?;
        if selected.iter().any(|x| x.player() != picked.player()) {
            return None;
        }
        let widen = match (selected.as_slice(), recent_gesture()) {
            ([picked], Some(gesture)) => {
                note_gesture(None);
                Some(widened(bw, gesture, *picked))
            }
            _ => None,
        }
        .filter(|units| *units != selected);
        let first = *widen
            .as_ref()
            .and_then(|units| units.first())
            .unwrap_or(&picked);
        let owner = first.player();
        if !takes_orders(first.id(), owner) || acting_as(bw) == Some(owner) {
            // The game widens a gesture over the units of who the person acts as itself, but not
            // a double click whose first click made them act as the owner.
            return widen.map(|units| units.iter().map(|x| **x).collect());
        }
        if let Some(units) = widen {
            selected = units;
        }
        let person = person(bw);
        CONTROL.lock().acting_as = (Some(owner) != person).then_some(owner);
        debug!(
            "Sandbox: the selection is {} units of player {owner}; acting as them (the person is \
             {person:?})",
            selected.len(),
        );
        Some(selected.iter().map(|x| **x).collect())
    }
}

/// Makes the person themselves again. Runs between steps, with the person's own identity in place.
pub(super) unsafe fn release(bw: &BwScr) {
    unsafe { act_as(bw, None) };
}

/// Forgets who the person acted as, for a new game.
pub(super) fn reset_for_game_init() {
    *CONTROL.lock() = Control {
        acting_as: None,
        person: None,
        console_outdated: false,
    };
    note_gesture(None);
}

/// Whether the game's command `id` acts on units: selections, orders, training, building,
/// research and control groups. Pausing, chat, alliances, vision, leaving and the network's own
/// commands are left to the game.
pub(super) fn acts_on_units(id: u8) -> bool {
    matches!(id, 0x09..=0x0c | 0x13..=0x15 | 0x18..=0x36 | 0x5a | 0x60..=0x65)
}

/// Takes `command`, which the local player's input is about to send, out of the game's turn when
/// it acts on units, queueing it to run between steps as the player the person acts as, whether the
/// game is paused or not. Returns whether it took it.
pub(in crate::bw_scr) unsafe fn intercept(bw: &BwScr, command: &[u8]) -> bool {
    if !game_thread::is_sandbox() {
        return false;
    }
    let Some(&id) = command.first() else {
        return false;
    };
    if !acts_on_units(id) {
        return false;
    }
    let Some(player) = (unsafe { acting_as(bw) }) else {
        return false;
    };
    queue(SandboxAction::RunCommands {
        player,
        commands: command.to_vec(),
    });
    true
}

#[cfg(test)]
mod test {
    use bw_dat::unit;
    use overlay_ui::sandbox::NEUTRAL_PLAYER;

    use super::{
        SelectGesture, acts_on_units, note_gesture, note_selected, preferred_owner, recent_gesture,
        takes_orders,
    };
    use crate::bw::commands::id;
    use crate::bw_scr::sandbox::MapArea;

    #[test]
    fn everything_neutral_takes_orders_but_minerals_and_geysers() {
        for unit in [unit::MARINE, unit::KAKARU, unit::BARRACKS, unit::REFINERY] {
            assert!(takes_orders(unit, NEUTRAL_PLAYER), "{unit:?}");
        }
        for unit in [
            unit::MINERAL_FIELD_1,
            unit::MINERAL_FIELD_2,
            unit::MINERAL_FIELD_3,
            unit::VESPENE_GEYSER,
        ] {
            assert!(!takes_orders(unit, NEUTRAL_PLAYER), "{unit:?}");
            assert!(takes_orders(unit, 3), "{unit:?}");
        }
        // The players between the eight and the neutral one, which units of a map can belong to.
        assert!(!takes_orders(unit::MARINE, 8));
    }

    #[test]
    fn a_gesture_waits_for_the_selection_the_game_makes_for_it() {
        let gesture = SelectGesture::SameKind(MapArea {
            left: 0,
            top: 0,
            right: 640,
            bottom: 400,
        });
        // A selection from before the press isn't the gesture's.
        note_gesture(None);
        note_selected();
        note_gesture(Some(gesture));
        assert_eq!(recent_gesture(), None);
        note_selected();
        assert_eq!(recent_gesture(), Some(gesture));
        // A plain click takes the gesture before it back.
        note_gesture(None);
        note_selected();
        assert_eq!(recent_gesture(), None);
    }

    #[test]
    fn a_box_takes_the_persons_units_then_a_players_then_the_maps() {
        assert_eq!(preferred_owner(&[], Some(5)), None);
        assert_eq!(preferred_owner(&[11, 11], Some(5)), Some(11));
        assert_eq!(preferred_owner(&[11, 11, 3], Some(5)), Some(3));
        assert_eq!(preferred_owner(&[2, 3, 3, 11], Some(5)), Some(3));
        assert_eq!(preferred_owner(&[3, 2], Some(5)), Some(2));
        assert_eq!(preferred_owner(&[3, 3, 5, 11], Some(5)), Some(5));
    }

    #[test]
    fn unit_commands_are_taken_and_the_rest_left_to_the_game() {
        for taken in [
            id::SELECT,
            id::SELECT_ADD,
            id::HOTKEY,
            id::RIGHT_CLICK,
            id::TARGETED_ORDER,
            id::UNLOAD,
            id::RIGHT_CLICK_EXTENDED,
            id::TARGETED_ORDER_EXTENDED,
            id::SELECT_EXTENDED,
        ] {
            assert!(acts_on_units(taken), "{taken:#x}");
        }
        for left in [
            id::NOP,
            id::VISION,
            id::ALLIANCE,
            id::PAUSE,
            id::RESUME,
            id::CHEAT,
            id::SYNC,
            id::LEAVE_GAME,
            id::MINIMAP_PING,
            id::CHAT,
            id::SET_TURN_RATE,
            id::SET_NETWORK_SPEED,
        ] {
            assert!(!acts_on_units(left), "{left:#x}");
        }
    }
}
