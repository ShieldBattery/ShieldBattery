//! How the person presses Return Cargo in a game against others, for the controls to teach when to:
//! the key it is on, and how long after the press a worker turns back.

use std::sync::atomic::{AtomicU32, Ordering};

use crate::netcode_v2;

/// The key StarCraft has Return Cargo on unless the player picks another.
const DEFAULT_KEY: char = 'c';

/// How many frames after a key is pressed its command usually runs in a game between players. A
/// sandbox game runs it sooner, as it waits for nobody else's.
const INPUT_DELAY: u32 = 6;

/// How many more frames that takes for each turn past the first that the player's settings keep in
/// flight.
const FRAMES_PER_TURN: u32 = 2;

static KEY: AtomicU32 = AtomicU32::new(DEFAULT_KEY as u32);

/// Sets the key the player has Return Cargo on, or StarCraft's own with `None`.
pub fn set_key(key: Option<char>) {
    KEY.store(key.unwrap_or(DEFAULT_KEY) as u32, Ordering::Relaxed);
}

/// The key Return Cargo is on, the way the key's cap has it.
pub(in crate::bw_scr) fn key() -> String {
    let key = char::from_u32(KEY.load(Ordering::Relaxed)).unwrap_or(DEFAULT_KEY);
    key.to_uppercase().collect()
}

/// How many frames after a key is pressed its command runs in a game between players, with the
/// input delay the player's settings ask for.
pub(in crate::bw_scr) fn input_delay() -> u32 {
    INPUT_DELAY + (netcode_v2::min_pipe_turns() - 1) * FRAMES_PER_TURN
}
