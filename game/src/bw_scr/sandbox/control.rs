//! Acting as another player of a sandbox game while it is being edited: selecting their units with
//! the game's own selection, giving them orders from the command card, the hotkeys and a right
//! click, and having every such command take effect at once, though no logic step runs.
//!
//! What makes the game's UI act for a player is the local player id: box selection keeps to that
//! player's units, the command card and the hotkeys are offered for them, and the resources shown
//! are theirs. So while the person acts as another player, that id is the other player's, but only
//! between the game loop's calls for a logic step. Each call puts the person's own id back for its
//! whole length (see [`as_person`]), so everything the sandbox carries out there (its queued
//! actions, the states it takes and puts back, a scenario's capture) and every logic step sees the
//! person as the local player, and nothing of the other identity reaches the simulation or what is
//! saved of it. The person's storm id is never changed.
//!
//! The commands the person gives while the game is edited go out through the game's command
//! sender. The game would keep them for its next turn, which an edited game never takes, and run
//! them as the person: so each one that acts on units (selecting them, ordering them, training,
//! building, research and control groups) is taken out there and run between steps as the player
//! acted as (see [`super::orders::run_commands`]). The orders it gives are part of the edited
//! position from then on: Play starts from them, and a scenario saved keeps them.
//!
//! Selecting a unit of another player while editing makes the person act as that player, so a
//! click on one of their units is all it takes to command them, and a click on one of the person's
//! own takes them back. Leaving the edit for Play, or the game, makes them themselves again. The
//! same holds while a take of the reference run is recorded in Play, where what the person gives
//! as another player is recorded as that player's orders (see [`super::session`]); the take's end
//! makes them themselves again.
//!
//! Of a box over units that aren't the player acted as's, the game selects just one, and a double
//! click or a Ctrl+click on one of them selects only it. So the press that made such a selection
//! is kept (see [`note_gesture`]), and the selection that follows it is widened to every unit of
//! that unit's owner the box covers, or of its kind on screen, before the person acts as them. A
//! box that covers units of the player acted as keeps to those, as the game's own selection does.

use std::time::{Duration, Instant};

use parking_lot::Mutex;

use super::mode::{self, Mode};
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
}

static CONTROL: Mutex<Control> = Mutex::new(Control {
    acting_as: None,
    person: None,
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

/// The units `gesture` selects along with `picked`, the one unit the game picked: the units of its
/// owner that the box covers, or of its kind on screen, that the person can see and the game would
/// select together. Just `picked` when it can't be selected with others.
unsafe fn widened(bw: &BwScr, gesture: SelectGesture, picked: Unit) -> Vec<Unit> {
    use crate::bw_scr::selection::can_be_group_selected;
    unsafe {
        if !can_be_group_selected(*picked) {
            return vec![picked];
        }
        let (area, kind) = match gesture {
            SelectGesture::Box(area) => (area, None),
            SelectGesture::SameKind(area) => (area, Some(picked.id())),
        };
        let visions = bw.local_visions.resolve();
        let mut units = vec![picked];
        for unit in bw.active_units() {
            if units.len() == SELECTION_SLOTS {
                break;
            }
            let seen = unit
                .sprite()
                .is_some_and(|sprite| (**sprite).visibility_mask & visions != 0);
            if *unit != *picked
                && unit.player() == picked.player()
                && kind.is_none_or(|kind| unit.id() == kind)
                && !super::is_dying_or_erased(unit)
                && seen
                && area.touches(unit)
                && can_be_group_selected(*unit)
            {
                units.push(unit);
            }
        }
        units
    }
}

/// Puts the person's own identity back for as long as `f` runs, and the identity of the player
/// they act as back once it has returned.
pub(super) unsafe fn as_person<R>(bw: &BwScr, f: impl FnOnce() -> R) -> R {
    unsafe {
        lift(bw);
        let result = f();
        let reselect = follow_selection(bw);
        apply(bw);
        // Selected again only now, so the console is rebuilt for who the person acts as.
        if let Some(units) = reselect {
            bw.engine_select(&units);
        }
        result
    }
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

/// While the game is edited, or a take is recorded, makes the person act as the owner of the units
/// they have selected, when those are all one other player's. The owner's selection in the
/// simulation is made the same units, since the selection command the game sent for them ran as the
/// player acted as before: at once in an edited game, and in a take by a command of the owner's
/// that it records with the rest. Returns the units to select again once the new identity is in
/// place, which rebuilds the console for it.
unsafe fn follow_selection(bw: &BwScr) -> Option<Vec<*mut crate::bw::Unit>> {
    unsafe {
        if !follows_selection() || bw.game().is_null() {
            return None;
        }
        let mut selected: Vec<Unit> = bw.client_selection().into_iter().flatten().collect();
        let owner = selected.first()?.player();
        if owner >= 8 || selected.iter().any(|x| x.player() != owner) {
            return None;
        }
        let widen = match (selected.as_slice(), recent_gesture()) {
            ([picked], Some(gesture)) => {
                note_gesture(None);
                Some(widened(bw, gesture, *picked))
            }
            _ => None,
        };
        if acting_as(bw) == Some(owner) {
            // The game widens a gesture over the units of who the person acts as itself, but not
            // a double click whose first click made them act as the owner.
            let units = widen.filter(|x| x.len() > 1)?;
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
        if mode::mode() == Mode::Edit {
            if let Err(e) = super::orders::select_as(bw, owner, &selected) {
                warn!("Sandbox: couldn't select the units of player {owner} as them: {e:?}");
            }
        } else if let Some(commands) = super::orders::select_command(bw, &selected) {
            queue(SandboxAction::RunCommands {
                player: owner,
                commands,
            });
        }
        debug!(
            "Sandbox: the selection is {} units of player {owner}; acting as them (the person is \
             {person:?})",
            selected.len(),
        );
        Some(selected.iter().map(|x| **x).collect())
    }
}

/// Whether the person acts as the owner of the units they select: while the game is edited, and
/// while a take is recorded.
pub(super) fn follows_selection() -> bool {
    match mode::mode() {
        Mode::Edit => true,
        Mode::Play => super::session::is_recording(),
        _ => false,
    }
}

/// Makes the person themselves again, as leaving the edit does. Runs between steps, with the
/// person's own identity in place.
pub(super) unsafe fn release(bw: &BwScr) {
    unsafe { act_as(bw, None) };
}

/// Forgets who the person acted as, for a new game.
pub(super) fn reset_for_game_init() {
    *CONTROL.lock() = Control {
        acting_as: None,
        person: None,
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
/// it acts on units and the sandbox runs such commands itself, queueing it to run between steps as
/// the player the person acts as. Returns whether it took it.
///
/// An edited game runs them at once, though no step runs, as the player acted as. An attempt at a
/// scenario, and the reference run being recorded, keep each one with the frame it ran at (see
/// [`super::session`]), so that playing the run back gives the same game. While the world is held
/// on a scenario's start, and while a run is played back, the person's input gives no command
/// that acts on units, a selection included: one would change the run played back, and left in
/// the turn it would run in the next.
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
    match mode::mode() {
        Mode::Edit => (),
        Mode::Play if super::session::is_recording() => (),
        Mode::Play => return false,
        Mode::Try if super::session::takes_commands() => (),
        Mode::Opening | Mode::Watch | Mode::Try | Mode::Review => {
            debug!("Sandbox: command {command:x?} given while a run is played back; dropped");
            return true;
        }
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
    use super::acts_on_units;
    use crate::bw::commands::id;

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
