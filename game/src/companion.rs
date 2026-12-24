use winapi::um::winuser::MSG;

use crate::app_messages::GameServerAuth;

pub struct Response {
    pub key_id: u32,
    pub body: Vec<u8>,
    pub signature: [u8; 64],
}

#[cfg(sb_companion)]
mod implementation {
    include!(env!("SB_GAME_COMPANION_ENTRY"));
}

#[cfg(not(sb_companion))]
mod implementation {
    pub fn initialize(_server_port: u16) {
        // TODO(tec27): implement
    }

    pub fn collect(_message: &dyn Fn(u32, &[u8]) -> Vec<u8>) -> Option<super::Response> {
        // TODO(tec27): implement
        None
    }

    pub fn countdown_started(_length: std::time::Duration) {
        // TODO(tec27): implement
    }

    pub fn session_summary() -> Option<Vec<u8>> {
        // TODO(tec27): implement
        None
    }

    pub fn session_established(
        _server_url: &str,
        _game_id: &str,
        _user_id: u32,
        _result_code: &str,
    ) {
        // TODO(tec27): implement
    }

    pub fn message_removed(_message: &super::MSG) {
        // TODO(tec27): implement
    }
}

/// Called on the main thread during injection, before game hooks or async tasks start.
pub fn initialize(server_port: u16) {
    implementation::initialize(server_port)
}

#[inline(always)]
pub fn collect(message: impl Fn(u32, &[u8]) -> Vec<u8>) -> Option<Response> {
    implementation::collect(&message)
}

/// Called once when the pre-game countdown starts, with how long it runs. Returns right away.
pub fn countdown_started(length: std::time::Duration) {
    implementation::countdown_started(length)
}

/// Returns right away.
pub fn session_summary() -> Option<Vec<u8>> {
    implementation::session_summary()
}

/// Called once a session is established. Returns right away.
pub fn session_established(server_auth: &GameServerAuth) {
    implementation::session_established(
        &server_auth.server_url,
        &server_auth.game_id,
        server_auth.user_id.0,
        &server_auth.result_code,
    )
}

/// Called for each window message the game removes from its queue, before it's handled.
/// Returns right away.
pub fn message_removed(message: &MSG) {
    implementation::message_removed(message)
}
