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
//! back. Leaving the game makes them themselves again.
//!
//! Of a box over units that aren't the player acted as's, the game selects just one, or a building
//! or a geyser among them, and a double click or a Ctrl+click on one of them selects only it. So
//! the press that made such a selection is kept (see [`note_gesture`]), and the selection that
//! follows it is widened to the units of one owner the box covers (see [`preferred_owner`]), or to
//! those of the clicked one's kind and owner on screen, before the person acts as them. A box that
//! covers something of the player acted as keeps to that, as the game's own selection does. The
//! map's neutral units are selected together the same way, critters among them, though nobody can
//! be acted as to order them.

use std::cmp::Reverse;
use std::time::{Duration, Instant};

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

/// The last press's gesture, and when it was made.
static GESTURE: Mutex<Option<(SelectGesture, Instant)>> = Mutex::new(None);

/// How long after a press the selection it made is still taken to come from it.
const GESTURE_LIFETIME: Duration = Duration::from_secs(1);

/// Keeps what the person's press on the map that the game is taking asks of its selection, or
/// `None` for a plain click, which asks for just the unit clicked.
pub(in crate::bw_scr) fn note_gesture(gesture: Option<SelectGesture>) {
    *GESTURE.lock() = gesture.map(|x| (x, Instant::now()));
}

/// The gesture of the last press, while it is fresh.
fn recent_gesture() -> Option<SelectGesture> {
    GESTURE
        .lock()
        .filter(|&(_, at)| at.elapsed() < GESTURE_LIFETIME)
        .map(|(gesture, _)| gesture)
}

/// Whether `unit` can be selected with others: what the game would select together, and neutral
/// critters, which it only ever selects one at a time but shows as a group like any other unit.
unsafe fn selected_with_others(unit: Unit) -> bool {
    use bw_dat::unit;
    let is_critter = matches!(
        unit.id(),
        unit::RHYNADON
            | unit::BENGALAAS
            | unit::SCANTID
            | unit::KAKARU
            | unit::RAGNASAUR
            | unit::URSADON
    );
    let neutral_critter = unit.player() >= 8 && is_critter;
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
        let owner = match kind {
            None if acting_as(bw) != Some(picked.player()) => {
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

/// Has the console rebuilt for the units selected once the person is back to who they act as. The
/// game looks at what a selection's buttons can do again only when something of its own changes it.
pub(super) fn rebuild_console() {
    CONTROL.lock().console_outdated = true;
}

/// The units to select again so that the console is rebuilt, if it has to be.
unsafe fn outdated_selection(bw: &BwScr) -> Option<Vec<*mut crate::bw::Unit>> {
    if !std::mem::take(&mut CONTROL.lock().console_outdated) {
        return None;
    }
    let units = unsafe { super::selected(bw) };
    (!units.is_empty()).then(|| units.iter().map(|unit| **unit).collect())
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
        // Selected again only now, so the console is rebuilt for who the person acts as.
        if let Some(units) = reselect {
            bw.engine_select(&units);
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
/// player's. The owner's selection in the simulation is made the same units, since the selection
/// command the game sent for them ran as the player acted as before. Returns the units to select
/// again once the new identity is in place, which rebuilds the console for it.
///
/// Nobody is acted as for the map's neutral units, which are only selected together where the press
/// that picked one asked for more.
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
        let owner = widen
            .as_ref()
            .and_then(|units| units.first())
            .unwrap_or(&picked)
            .player();
        if owner >= 8 {
            return widen.map(|units| units.iter().map(|x| **x).collect());
        }
        if acting_as(bw) == Some(owner) {
            // The game widens a gesture over the units of who the person acts as itself, but not
            // a double click whose first click made them act as the owner.
            let units = widen?;
            // Queued behind the click's own selection command, which is queued too.
            if let Some(commands) = super::orders::select_command(bw, &units) {
                queue(SandboxAction::RunCommands {
                    player: owner,
                    commands,
                });
            }
            return Some(units.iter().map(|x| **x).collect());
        }
        if let Some(units) = widen {
            selected = units;
        }
        let person = person(bw);
        CONTROL.lock().acting_as = (Some(owner) != person).then_some(owner);
        if let Err(e) = super::orders::select_as(bw, owner, &selected) {
            warn!("Sandbox: couldn't select the units of player {owner} as them: {e:?}");
        }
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
    use super::{acts_on_units, preferred_owner};
    use crate::bw::commands::id;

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
