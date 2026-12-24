//! Measures how long the player's clicks and key presses waited in the message queue before the
//! game loop took them, to tell input the game was slow to take from input that was late to reach
//! it, or that the game took on time and was slow to act on.
//!
//! Both the time a message carries and the clock it's compared with advance in steps of up to about
//! 16 ms, so one wait can be off by that much either way. The average over many isn't affected.

use std::cell::RefCell;
use std::time::Instant;

use winapi::um::sysinfoapi::GetTickCount;
use winapi::um::winuser::*;

/// A wait this long, in milliseconds, is counted as late: several frames, and well above the steps
/// the clock advances in.
const LATE_MS: u32 = 50;

thread_local! {
    static WAITS: RefCell<Waits> = const { RefCell::new(Waits::new()) };
}

/// The waits of the input taken so far.
struct Waits {
    count: u32,
    total_ms: u64,
    late: u32,
    /// The longest wait in milliseconds, and when it ended.
    longest: Option<(u32, Instant)>,
}

impl Waits {
    const fn new() -> Waits {
        Waits {
            count: 0,
            total_ms: 0,
            late: 0,
            longest: None,
        }
    }

    /// Counts input made at `made` and taken at `taken`, both in the wrapping milliseconds of
    /// `GetTickCount`, with `now` the same moment as `taken`.
    fn add(&mut self, made: u32, taken: u32, now: Instant) {
        // Input stamped after it was taken didn't wait.
        let wait = (taken.wrapping_sub(made) as i32).max(0) as u32;
        self.count += 1;
        self.total_ms += u64::from(wait);
        if wait >= LATE_MS {
            self.late += 1;
        }
        if self.longest.is_none_or(|(longest, _)| wait > longest) {
            self.longest = Some((wait, now));
        }
    }

    fn summary(&self, now: Instant) -> Option<String> {
        let (longest, ended) = self.longest?;
        Some(format!(
            "Clicks and keys waited {:.1} ms on average for the game to take them ({} in all); {} \
             waited {LATE_MS} ms or more; the longest waited {longest} ms, {:.0} s ago",
            self.total_ms as f64 / f64::from(self.count),
            self.count,
            self.late,
            now.duration_since(ended).as_secs_f32(),
        ))
    }
}

/// Whether `message` is a mouse button, the mouse wheel or a key going down or up. Mouse moves are
/// left out: Windows merges the queued ones and keeps the newest one's time, so they don't show a
/// wait.
fn is_click_or_key(message: u32) -> bool {
    matches!(
        message,
        WM_LBUTTONDOWN..=WM_MOUSELAST | WM_KEYDOWN | WM_KEYUP | WM_SYSKEYDOWN | WM_SYSKEYUP
    )
}

/// Takes in a message as it's handed to SC:R by the game loop's pump.
pub fn message_taken(message: &MSG) {
    if is_click_or_key(message.message) {
        let taken = unsafe { GetTickCount() };
        WAITS.with_borrow_mut(|waits| waits.add(message.time, taken, Instant::now()));
    }
}

/// Logs what the waits add up to, and starts over. Call on the window's thread.
pub fn log_waits() {
    let waits = WAITS.replace(Waits::new());
    if let Some(line) = waits.summary(Instant::now()) {
        info!("{line}");
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;

    #[test]
    fn waits_add_up() {
        let start = Instant::now();
        let mut waits = Waits::new();
        waits.add(1000, 1000, start);
        waits.add(1000, 1016, start);
        waits.add(2000, 2110, start + Duration::from_secs(5));
        waits.add(3000, 3050, start + Duration::from_secs(6));
        assert_eq!(
            waits.summary(start + Duration::from_secs(65)).unwrap(),
            "Clicks and keys waited 44.0 ms on average for the game to take them (4 in all); 2 \
             waited 50 ms or more; the longest waited 110 ms, 60 s ago"
        );
    }

    #[test]
    fn waits_span_the_clock_wrapping_and_are_never_negative() {
        let now = Instant::now();
        let mut waits = Waits::new();
        waits.add(u32::MAX - 9, 10, now);
        assert_eq!(waits.longest.unwrap().0, 20);
        waits.add(1016, 1000, now);
        assert_eq!(waits.total_ms, 20);
        assert_eq!(waits.count, 2);
    }

    #[test]
    fn nothing_is_logged_without_input() {
        assert!(Waits::new().summary(Instant::now()).is_none());
    }

    #[test]
    fn only_clicks_and_keys_count() {
        for message in [
            WM_LBUTTONDOWN,
            WM_RBUTTONUP,
            WM_RBUTTONDBLCLK,
            WM_MOUSEWHEEL,
            WM_XBUTTONDOWN,
            WM_KEYDOWN,
            WM_SYSKEYUP,
        ] {
            assert!(is_click_or_key(message), "{message:#x}");
        }
        for message in [WM_MOUSEMOVE, WM_INPUT, WM_CHAR, WM_TIMER, WM_PAINT] {
            assert!(!is_click_or_key(message), "{message:#x}");
        }
    }
}
