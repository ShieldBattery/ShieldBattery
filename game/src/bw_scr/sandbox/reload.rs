//! Starting a sandbox game again on its map file, which has changed in ways a running game can't
//! take on (see [`super::map_file`]).
//!
//! The game can't start itself again. It asks the app, which copies the file and starts a new game
//! in place of this one, and tells it how it is being played ([`SandboxRestart`]) so that the new
//! one goes on from there. It keeps running until the app quits it: a file that can't be played
//! changes nothing here, and its next save has the app tell of the change again.
//!
//! The new game goes on from the position this one is in (see [`super::carry_over`]), so that is
//! asked for at once. Under the map's own settings it can't, and starts over. If the person added
//! units to such a game or removed some, the controls show that the map changed, and the person says
//! when. Going back to a setup from before they did either leaves nothing to lose, and the game asks.
//!
//! A game that has the whole display to itself takes it over as it opens. Behind another window it
//! waits to be in front again before it asks, so that a file saved in an editor never puts a game
//! over that editor.

use parking_lot::Mutex;

use super::{
    Speed, WANTED_CHEAT_FLAGS, best_rates, carry_over, conditions, map_units, mining, pace, reveal,
    start,
};
use crate::app_messages::{CarriedOver, SandboxRestart};
use crate::bw_scr::BwScr;
use crate::forge;
use crate::game_thread::{GameThreadMessage, send_game_msg_to_async};

#[derive(Copy, Clone, Debug, Default, PartialEq, Eq)]
struct Reload {
    /// Whether the map file has changed in ways this game hasn't.
    changed: bool,
    /// Whether the app was asked to start again on the change last told of.
    asked: bool,
    /// Whether the person asked for it since.
    pressed: bool,
}

impl Reload {
    const NONE: Reload = Reload {
        changed: false,
        asked: false,
        pressed: false,
    };

    /// Whether it is on the person to say when the game starts again.
    fn waits_for_person(self, would_lose: bool) -> bool {
        self.changed && would_lose
    }

    /// Whether to ask the app now, which is then taken as done.
    fn take_due(&mut self, would_lose: bool, may_open: bool) -> bool {
        let due = self.changed && (self.pressed || (!self.asked && !would_lose && may_open));
        if due {
            self.asked = true;
            self.pressed = false;
        }
        due
    }
}

static RELOAD: Mutex<Reload> = Mutex::new(Reload::NONE);

/// Forgets the game before, as a game starts.
pub(super) fn reset_for_game_init() {
    *RELOAD.lock() = Reload::NONE;
}

/// Notes whether the map file, saved again, has changed in ways this game hasn't.
pub(super) fn note_file_changed(changed: bool) {
    *RELOAD.lock() = Reload {
        changed,
        ..Reload::NONE
    };
    debug!("Sandbox: the map file was saved; has changes this game can't take on: {changed}");
}

/// Notes that the person asked for the game to start again on the changed file.
pub(super) fn press() {
    RELOAD.lock().pressed = true;
}

/// Whether starting the game again loses something the person did to it.
fn would_lose(bw: &BwScr) -> bool {
    map_units::person_changed() && !carry_over::is_possible(bw)
}

/// Whether the map file changed and it is on the person to start the game again on it.
pub(super) fn waits_for_person(bw: &BwScr) -> bool {
    RELOAD.lock().waits_for_person(would_lose(bw))
}

/// Asks the app to start the game again on the changed file, if it is time to.
pub(super) unsafe fn ask_if_due(bw: &BwScr) {
    let in_front = forge::game_window_in_front();
    let may_open = in_front || !forge::takes_over_display();
    if !RELOAD.lock().take_due(would_lose(bw), may_open) {
        return;
    }
    let restart = unsafe { describe(bw, in_front) };
    let position = restart.carried_over.position.as_ref();
    debug!(
        "Sandbox: asking to start again on the changed map file: {:?} with cheats {:?}, in front \
         {in_front}; position: {}",
        restart.slots,
        restart.cheats,
        position.map_or_else(|| "how the map starts".into(), |x| carry_over::summary(x)),
    );
    send_game_msg_to_async(GameThreadMessage::SandboxRestart(Box::new(restart)));
}

/// How the game is being played.
unsafe fn describe(bw: &BwScr, in_front: bool) -> SandboxRestart {
    unsafe {
        let (speed, paused) = pace::panel();
        let (x, y) = bw.screen_position();
        SandboxRestart {
            slots: start::played_slots(bw),
            cheats: conditions::cheats_on(
                WANTED_CHEAT_FLAGS.load(std::sync::atomic::Ordering::Relaxed),
                reveal::is_revealed(),
            ),
            in_front,
            carried_over: CarriedOver {
                speed: speed.quarters(),
                paused,
                view: [x, y],
                colors: start::colors(bw),
                mining: mining::is_shown(),
                measure_mining: best_rates::are_wanted(),
                position: match carry_over::is_possible(bw) {
                    true => carry_over::capture(bw).map(Box::new),
                    false => None,
                },
            },
        }
    }
}

/// Has a game that has just started, at its first logic step, go on at the speed and with the view
/// the one before it had, showing the mining rates if that one did.
pub(super) unsafe fn go_on_from(bw: &BwScr, carried_over: &CarriedOver) {
    unsafe {
        match Speed::of_quarters(carried_over.speed) {
            Some(speed) if speed != Speed::Normal => pace::set_speed(bw, speed),
            Some(_) => (),
            None => warn!("Sandbox: no speed is {} quarters", carried_over.speed),
        }
        let [x, y] = carried_over.view;
        (bw.move_screen)(x, y);
        if carried_over.mining {
            mining::show(true);
            match carried_over.measure_mining {
                true => best_rates::measure(None, None),
                false => best_rates::shown(true),
            }
        }
        debug!(
            "Sandbox: went on at speed {}, paused {}, with the view at {:?}",
            carried_over.speed,
            carried_over.paused,
            bw.screen_position()
        );
    }
}

#[cfg(test)]
mod test {
    use super::*;

    fn changed() -> Reload {
        Reload {
            changed: true,
            ..Reload::NONE
        }
    }

    #[test]
    fn a_change_is_asked_about_once() {
        let mut reload = changed();
        assert!(reload.take_due(false, true));
        assert!(!reload.take_due(false, true));
        let mut unchanged = Reload::NONE;
        assert!(!unchanged.take_due(false, true));
    }

    #[test]
    fn a_game_with_something_to_lose_waits_for_the_person() {
        let mut reload = changed();
        assert!(reload.waits_for_person(true));
        assert!(!reload.take_due(true, true));
        reload.pressed = true;
        assert!(reload.take_due(true, true));
        assert!(!reload.take_due(true, true));
        // The file couldn't be played: the person can ask again.
        assert!(reload.waits_for_person(true));
        reload.pressed = true;
        assert!(reload.take_due(true, true));
    }

    #[test]
    fn nothing_left_to_lose_starts_the_game_again() {
        let mut reload = changed();
        assert!(!reload.take_due(true, true));
        assert!(reload.take_due(false, true));
    }

    #[test]
    fn a_game_that_would_cover_another_window_waits_to_be_in_front() {
        let mut reload = changed();
        assert!(!reload.take_due(false, false));
        assert!(reload.take_due(false, true));
    }
}
