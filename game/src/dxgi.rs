//! The one place the DLL makes DXGI factories of its own.
//!
//! Under Wine the DLL makes none until the game has made one itself (see [`game_goes_first`]):
//! DXVK has crashed inside a factory creation made after an earlier one failed, and the DLL's own
//! creation must not be what calls into DXGI first. The game's factory creation exports are hooked
//! there to learn when the game has made one. A game that draws a frame without having made one uses
//! a renderer that needs none, which ends the wait as well.

use std::cell::Cell;
use std::ffi::c_void;
use std::ptr::null_mut;
use std::sync::OnceLock;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use parking_lot::{Condvar, Mutex};
use winapi::Interface;
use winapi::shared::dxgi::{CreateDXGIFactory1, IDXGIFactory1};
use winapi::shared::winerror::HRESULT;
use winapi::um::unknwnbase::IUnknown;

/// Set to `1` in a debug build to have the DLL leave the first factory to the game outside Wine
/// too, as it does under Wine.
#[cfg(debug_assertions)]
const GAME_FIRST_ENV_VAR: &str = "SB_DXGI_GAME_FIRST";

static GATE: FactoryGate = FactoryGate::new();

thread_local! {
    /// Whether this thread is inside a factory creation already accounted for: one of the DLL's
    /// own, or the game's outermost call, from within which DXGI can call its other creation
    /// exports.
    static IN_CREATION: Cell<bool> = const { Cell::new(false) };
}

/// What the game has done about a DXGI factory of its own so far.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum GameFactory {
    /// Nothing yet: the game may still make one.
    NotYet,
    /// The game tried to make one and couldn't. DXGI is taken to be unusable in this process, as
    /// it is after a failed creation of the DLL's own, until the game does make one.
    Failed,
    /// The game has made one, or has set up a renderer that uses none. Either way the DLL no
    /// longer goes ahead of the game by making its own.
    Settled,
}

/// When the DLL may make factories of its own.
struct FactoryGate {
    /// Whether an earlier creation of the DLL's own failed, held while creating one so creations
    /// never overlap.
    failed: Mutex<bool>,
    /// Never held while holding `failed`'s lock.
    game: Mutex<GameFactory>,
    game_changed: Condvar,
}

impl FactoryGate {
    const fn new() -> FactoryGate {
        FactoryGate {
            failed: Mutex::new(false),
            game: Mutex::new(GameFactory::NotYet),
            game_changed: Condvar::new(),
        }
    }

    /// Runs `create`, unless the game must go first and hasn't settled the matter (see
    /// [`GameFactory`]), or an earlier `create` failed. Being held back by the game gives `None`
    /// without counting as a failure of the DLL's own, so a later call can create; after such a
    /// failure every call gives `None`.
    fn create<T>(&self, game_first: bool, create: impl FnOnce() -> Option<T>) -> Option<T> {
        if game_first && *self.game.lock() != GameFactory::Settled {
            return None;
        }
        let mut failed = self.failed.lock();
        if *failed {
            return None;
        }
        let made = create();
        if made.is_none() {
            *failed = true;
        }
        made
    }

    /// Notes that the game has made a factory and wakes anything waiting for that. Returns whether
    /// that settled the matter, which only the first one does.
    fn note_game_made(&self) -> bool {
        self.set_game(|_| GameFactory::Settled)
    }

    /// Notes that a factory creation of the game's failed. Changes nothing once the game has made
    /// one.
    fn note_game_failed(&self) {
        self.set_game(|game| match game {
            GameFactory::Settled => GameFactory::Settled,
            GameFactory::NotYet | GameFactory::Failed => GameFactory::Failed,
        });
    }

    /// Notes that the game has drawn a frame. Returns whether that settled the matter: it does
    /// when the game got that far without trying to make a factory, which means its renderer
    /// uses none. It doesn't after a failed creation, which leaves DXGI unusable.
    fn note_game_drew_frame(&self) -> bool {
        self.set_game(|game| match game {
            GameFactory::NotYet => GameFactory::Settled,
            other => other,
        })
    }

    /// Changes the game's state with `change` and wakes anything waiting on it. Returns whether
    /// the state became [`GameFactory::Settled`] by this.
    fn set_game(&self, change: impl FnOnce(GameFactory) -> GameFactory) -> bool {
        let mut game = self.game.lock();
        let before = *game;
        *game = change(before);
        let settled = before != GameFactory::Settled && *game == GameFactory::Settled;
        drop(game);
        self.game_changed.notify_all();
        settled
    }

    /// Whether the DLL makes no factory only because the game hasn't done anything about one yet.
    fn waiting_for_game(&self, game_first: bool) -> bool {
        game_first && *self.game.lock() == GameFactory::NotYet
    }

    /// Waits up to `timeout` for the game to settle the matter or fail at it, if it must go first.
    /// Returns what the game has done by then.
    fn wait_for_game(&self, game_first: bool, timeout: Duration) -> GameFactory {
        if !game_first {
            return GameFactory::Settled;
        }
        let mut game = self.game.lock();
        self.game_changed
            .wait_while_for(&mut game, |game| *game == GameFactory::NotYet, timeout);
        *game
    }
}

/// Whether the DLL leaves the first DXGI factory to the game, making none of its own until the
/// game has made one. True under Wine.
pub fn game_goes_first() -> bool {
    static GAME_FIRST: OnceLock<bool> = OnceLock::new();
    *GAME_FIRST.get_or_init(decide_game_first)
}

fn decide_game_first() -> bool {
    if crate::machine_info::running_under_wine() {
        info!("DXGI: under Wine, the DLL makes no DXGI factory until the game has made one");
        return true;
    }
    #[cfg(debug_assertions)]
    if std::env::var(GAME_FIRST_ENV_VAR).is_ok_and(|value| value.trim() == "1") {
        info!(
            "DXGI: the DLL makes no DXGI factory until the game has made one \
             ({GAME_FIRST_ENV_VAR}=1)"
        );
        return true;
    }
    false
}

/// Makes a DXGI factory, returning a reference the caller must release. Returns `None` when
/// creation fails, and from then on without trying again.
///
/// DXVK (under Wine) has crashed inside a `CreateDXGIFactory1` call made shortly after one of
/// these failed, so a failure is taken to mean DXGI is unusable in this process. The game's own
/// renderer setup doesn't come through here and decides for itself.
///
/// While the game has yet to make a factory and [`game_goes_first`], returns `None` without trying
/// and without that counting as a failure; [`wait_for_game_factory`] waits for the game.
pub fn create_factory1() -> Option<*mut IDXGIFactory1> {
    GATE.create(game_goes_first(), || {
        let mut factory = null_mut();
        let result = as_own_creation(|| unsafe {
            CreateDXGIFactory1(&IDXGIFactory1::uuidof(), &mut factory)
        });
        if result < 0 || factory.is_null() {
            warn!(
                "Couldn't make a DXGI factory: CreateDXGIFactory1 returned {:#010x}",
                result as u32
            );
            return None;
        }
        Some(factory as *mut IDXGIFactory1)
    })
}

/// Notes that the game has drawn a frame, which means its renderer is set up. A game that got
/// there without making a DXGI factory uses a renderer that needs none and won't make one later,
/// so the DLL may make factories of its own from then on. To be called for every frame; all but
/// the first call do nothing.
pub fn game_drew_frame() {
    static SEEN: AtomicBool = AtomicBool::new(false);
    if SEEN.swap(true, Ordering::Relaxed) {
        return;
    }
    if game_goes_first() && GATE.note_game_drew_frame() {
        info!(
            "The game drew a frame without making a DXGI factory, so its renderer doesn't use \
             DXGI; the DLL makes DXGI factories of its own from here on"
        );
    }
}

/// Why [`wait_for_game_factory`] found that the DLL may not make a DXGI factory.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HeldBack {
    /// The game did nothing about a factory of its own in the time waited.
    GameMadeNone,
    /// The game's own factory creation failed.
    GameFailed,
}

/// Waits up to `timeout` for the game to make its first DXGI factory (or to show it needs none),
/// when [`game_goes_first`]. Gives `Ok` when [`create_factory1`] may try to make one, which is
/// right away otherwise.
pub fn wait_for_game_factory(timeout: Duration) -> Result<(), HeldBack> {
    match GATE.wait_for_game(game_goes_first(), timeout) {
        GameFactory::Settled => Ok(()),
        GameFactory::NotYet => Err(HeldBack::GameMadeNone),
        GameFactory::Failed => Err(HeldBack::GameFailed),
    }
}

/// Whether [`create_factory1`] gives `None` only because the game has yet to make a factory.
pub fn waiting_for_game_factory() -> bool {
    GATE.waiting_for_game(game_goes_first())
}

/// Runs `create`, a DXGI factory creation of the DLL's own, so that the hooks on DXGI's creation
/// exports pass it through untouched.
pub fn as_own_creation<T>(create: impl FnOnce() -> T) -> T {
    let _scope = CreationScope::enter();
    create()
}

/// Marks the thread as inside a factory creation until dropped.
struct CreationScope {
    outer: bool,
}

impl CreationScope {
    fn enter() -> CreationScope {
        CreationScope {
            outer: IN_CREATION.replace(true),
        }
    }
}

impl Drop for CreationScope {
    fn drop(&mut self) {
        IN_CREATION.set(self.outer);
    }
}

/// Whether a call reaching a creation export hook is the game's own outermost one, rather than one
/// of the DLL's or one DXGI makes from within another creation.
fn is_games_outermost_creation() -> bool {
    // Threads the loader starts without TLS can't read `IN_CREATION`. They don't create DXGI
    // factories, so whatever reaches here on one is passed through.
    crate::windows::thread_has_tls() && !IN_CREATION.get()
}

/// Handles a call to the DXGI export named `export`, hooked when [`game_goes_first`]. `create`
/// calls the original, which leaves the factory in `factory`. Once the game has made a factory,
/// its swap chain creation methods are replaced (see [`crate::frame_pacing`]) and the DLL may make
/// factories of its own.
pub unsafe fn game_creation(
    export: &str,
    factory: *mut *mut c_void,
    create: impl FnOnce() -> HRESULT,
) -> HRESULT {
    if !is_games_outermost_creation() {
        return create();
    }
    let result = {
        let _scope = CreationScope::enter();
        create()
    };
    if result < 0 {
        warn!(
            "The game's DXGI factory creation ({export}) failed with {:#010x}",
            result as u32
        );
        GATE.note_game_failed();
        return result;
    }
    let made = match factory.is_null() {
        true => null_mut(),
        false => unsafe { *factory },
    };
    if made.is_null() {
        return result;
    }
    unsafe {
        crate::frame_pacing::track_swap_chains_from(made as *mut IUnknown);
    }
    if GATE.note_game_made() {
        info!(
            "The game made its first DXGI factory ({export}), frame statistics will track the \
             swap chain it makes"
        );
    }
    result
}

#[cfg(test)]
mod tests {
    use std::time::Instant;

    use super::*;

    #[test]
    fn waiting_on_the_game_doesnt_count_as_failure() {
        let gate = FactoryGate::new();
        let calls = Cell::new(0);
        let create = || {
            calls.set(calls.get() + 1);
            Some(calls.get())
        };
        assert!(gate.waiting_for_game(true));
        assert_eq!(gate.create(true, create), None);
        assert_eq!(calls.get(), 0);
        assert!(gate.note_game_made());
        assert!(!gate.note_game_made());
        assert!(!gate.waiting_for_game(true));
        assert_eq!(gate.create(true, create), Some(1));
        assert_eq!(gate.create(true, create), Some(2));
    }

    #[test]
    fn a_game_that_draws_without_a_factory_ends_the_wait() {
        let gate = FactoryGate::new();
        assert_eq!(gate.create(true, || Some(1)), None);
        assert!(gate.note_game_drew_frame());
        assert!(!gate.note_game_drew_frame());
        assert!(!gate.waiting_for_game(true));
        assert_eq!(gate.create(true, || Some(1)), Some(1));
    }

    #[test]
    fn a_failed_creation_by_the_game_holds_the_dll_back() {
        let gate = FactoryGate::new();
        gate.note_game_failed();
        // Not waiting any more, but not allowed either, even once the game draws.
        assert!(!gate.waiting_for_game(true));
        assert_eq!(gate.create(true, || Some(1)), None);
        assert!(!gate.note_game_drew_frame());
        assert_eq!(gate.create(true, || Some(1)), None);
        assert_eq!(
            gate.wait_for_game(true, Duration::from_secs(30)),
            GameFactory::Failed
        );
        // The game making one after all shows DXGI works.
        assert!(gate.note_game_made());
        assert_eq!(gate.create(true, || Some(1)), Some(1));
        // A later failure of the game's doesn't take that back.
        gate.note_game_failed();
        assert_eq!(gate.create(true, || Some(2)), Some(2));
    }

    #[test]
    fn failure_stops_further_attempts() {
        let gate = FactoryGate::new();
        gate.note_game_made();
        assert_eq!(gate.create(true, || None::<u32>), None);
        let mut called = false;
        let retried = gate.create(true, || {
            called = true;
            Some(1)
        });
        assert_eq!(retried, None);
        assert!(!called);
    }

    #[test]
    fn creates_right_away_when_the_game_neednt_go_first() {
        let gate = FactoryGate::new();
        assert!(!gate.waiting_for_game(false));
        assert_eq!(gate.create(false, || Some(7)), Some(7));
        assert_eq!(
            gate.wait_for_game(false, Duration::ZERO),
            GameFactory::Settled
        );
    }

    #[test]
    fn waits_for_the_game_up_to_the_timeout() {
        let gate = FactoryGate::new();
        let start = Instant::now();
        assert_eq!(
            gate.wait_for_game(true, Duration::from_millis(20)),
            GameFactory::NotYet
        );
        assert!(start.elapsed() >= Duration::from_millis(20));

        let start = Instant::now();
        std::thread::scope(|scope| {
            scope.spawn(|| {
                std::thread::sleep(Duration::from_millis(20));
                gate.note_game_made();
            });
            assert_eq!(
                gate.wait_for_game(true, Duration::from_secs(30)),
                GameFactory::Settled
            );
        });
        assert!(start.elapsed() < Duration::from_secs(30));
        // Once made, there's nothing left to wait for.
        assert_eq!(
            gate.wait_for_game(true, Duration::ZERO),
            GameFactory::Settled
        );
    }

    #[test]
    fn own_and_nested_creations_pass_through_the_hooks() {
        assert!(is_games_outermost_creation());
        as_own_creation(|| {
            assert!(!is_games_outermost_creation());
            as_own_creation(|| assert!(!is_games_outermost_creation()));
            // Leaving the inner creation keeps the outer one marked.
            assert!(!is_games_outermost_creation());
        });
        assert!(is_games_outermost_creation());
    }
}
