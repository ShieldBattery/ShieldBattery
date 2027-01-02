//! Limits how often each user can do something that is costly to the server.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::users::SbUserId;

/// Lets each user do something `count` times per `window`, which starts with the first of them.
pub struct UserThrottle {
    count: u32,
    window: Duration,
    windows: Mutex<HashMap<SbUserId, (Instant, u32)>>,
}

impl UserThrottle {
    pub fn new(count: u32, window: Duration) -> Self {
        Self {
            count,
            window,
            windows: Mutex::default(),
        }
    }

    /// Counts one more by the user, or returns how long until they can do it again.
    pub fn try_acquire(&self, user_id: SbUserId) -> Result<(), Duration> {
        let now = Instant::now();
        let mut windows = self.windows.lock().expect("user throttle lock");
        windows.retain(|_, (start, _)| now.duration_since(*start) < self.window);
        let (start, count) = windows.entry(user_id).or_insert((now, 0));
        if *count >= self.count {
            Err(self.window.saturating_sub(now.duration_since(*start)))
        } else {
            *count += 1;
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn past_the_limit_users_are_told_when_to_try_again() {
        let window = Duration::from_secs(60);
        let throttle = UserThrottle::new(20, window);
        for _ in 0..20 {
            assert_eq!(throttle.try_acquire(SbUserId(1)), Ok(()));
        }
        let retry_after = throttle.try_acquire(SbUserId(1)).unwrap_err();
        assert!(retry_after > Duration::ZERO && retry_after <= window);
        assert_eq!(throttle.try_acquire(SbUserId(2)), Ok(()));
    }
}
