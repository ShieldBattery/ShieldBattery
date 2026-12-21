//! Notices SC:R losing its graphics device, and has the game leave when it does.
//!
//! Windows takes the device away when the GPU stops responding, its driver crashes or is updated,
//! or there is no memory left for it. SC:R never makes another one. It goes on running without
//! drawing anything, until a texture it couldn't create crashes it. So once the device is lost,
//! nothing more is rendered, the game loop is asked to end the way leaving from the menu does
//! (which reports the result, saves the replay and tells the other players), and the app is told,
//! to explain it to the player.

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::Duration;

use parking_lot::Mutex;
use winapi::Interface;
use winapi::shared::winerror::{
    DXGI_ERROR_DEVICE_HUNG, DXGI_ERROR_DEVICE_REMOVED, DXGI_ERROR_DEVICE_RESET,
    DXGI_ERROR_DRIVER_INTERNAL_ERROR, DXGI_ERROR_INVALID_CALL, HRESULT, S_OK,
};
use winapi::um::d3d11::ID3D11Device;
use winapi::um::unknwnbase::IUnknown;

use crate::app_messages::GraphicsDeviceLost;
use crate::game_thread::{GameThreadMessage, send_game_msg_to_async};

/// The device SC:R renders with, 0 until it has made a swap chain with one. No reference to it is
/// held, so it may only be used while SC:R is rendering, when SC:R's own keeps it alive.
static DEVICE: AtomicUsize = AtomicUsize::new(0);
static LOST: AtomicBool = AtomicBool::new(false);
/// Whether a present that failed as if the device were lost has been logged.
static LOGGED_FAILED_PRESENT: AtomicBool = AtomicBool::new(false);
static GAME_LOOP_ENDED: AtomicBool = AtomicBool::new(false);
/// The names of the GPUs that take part in showing the game.
static GPUS: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// How long the game gets to leave after losing its device before the process is ended.
const LEAVE_TIMEOUT: Duration = Duration::from_secs(15);

/// With less than this left of the system's commit limit, running out of memory is a likely reason
/// for the loss: a single allocation for the GPU can be hundreds of megabytes.
const LOW_COMMIT_LEFT: u64 = 1 << 30;

/// Notes the device SC:R made its swap chain with, and the GPUs that render and show the game.
pub unsafe fn track(device: *mut IUnknown, gpus: Vec<String>) {
    unsafe {
        *GPUS.lock() = gpus;
        let mut d3d11_device = std::ptr::null_mut();
        if !device.is_null()
            && (*device).QueryInterface(&ID3D11Device::uuidof(), &mut d3d11_device) >= 0
            && !d3d11_device.is_null()
        {
            let d3d11_device = d3d11_device as *mut ID3D11Device;
            (*d3d11_device).Release();
            DEVICE.store(d3d11_device as usize, Ordering::Release);
            #[cfg(debug_assertions)]
            crate::forced_device_loss::device_made();
        } else {
            DEVICE.store(0, Ordering::Release);
        }
    }
}

/// Whether the device has been found to be lost.
pub fn is_lost() -> bool {
    LOST.load(Ordering::Acquire)
}

/// Asks the device whether it is lost, and returns the answer. Must be called on the game thread
/// while SC:R is rendering.
///
/// A lost device fails to create textures before it fails to present, and rendering with one of
/// those is what crashes SC:R, so this has to be checked ahead of rendering each frame.
pub unsafe fn check() -> bool {
    if is_lost() {
        return true;
    }
    match unsafe { removed_reason() } {
        Some(reason) if reason < 0 => {
            lose("found before rendering", reason);
            true
        }
        _ => false,
    }
}

/// Notes what presenting a frame returned. Must be called on the game thread, right after SC:R
/// presents.
pub unsafe fn presented(result: HRESULT) {
    if !is_device_lost(result) || is_lost() {
        return;
    }
    // Only the device knows the reason. One that says nothing is wrong with it can still be
    // rendered with, whatever the present returned.
    let reason = unsafe { removed_reason() };
    if reason == Some(S_OK) {
        if !LOGGED_FAILED_PRESENT.swap(true, Ordering::Relaxed) {
            warn!("Present failed with {result:#x}, but the graphics device isn't lost");
        }
        return;
    }
    lose(
        &format!("present failed with {result:#x}"),
        reason.unwrap_or(result),
    );
}

/// Notes that the game loop has returned, so the game is on its way out by itself.
pub fn game_loop_ended() {
    GAME_LOOP_ENDED.store(true, Ordering::Release);
}

/// Why the device is gone, `S_OK` if it isn't, or `None` without a device to ask.
unsafe fn removed_reason() -> Option<HRESULT> {
    let device = DEVICE.load(Ordering::Acquire) as *mut ID3D11Device;
    (!device.is_null()).then(|| unsafe { (*device).GetDeviceRemovedReason() })
}

fn is_device_lost(result: HRESULT) -> bool {
    matches!(
        result,
        DXGI_ERROR_DEVICE_REMOVED
            | DXGI_ERROR_DEVICE_HUNG
            | DXGI_ERROR_DEVICE_RESET
            | DXGI_ERROR_DRIVER_INTERNAL_ERROR
    )
}

fn lose(how: &str, reason: HRESULT) {
    if LOST.swap(true, Ordering::AcqRel) {
        return;
    }
    warn!(
        "Graphics device lost: {how}, reason: {}. Leaving the game",
        describe_removed_reason(reason)
    );
    crate::machine_info::log_memory("when the graphics device was lost");
    let low_memory = crate::machine_info::commit_left().is_some_and(|left| left < LOW_COMMIT_LEFT);
    send_game_msg_to_async(GameThreadMessage::GraphicsDeviceLost(GraphicsDeviceLost {
        low_memory,
        gpus: GPUS.lock().clone(),
    }));
    let spawned = std::thread::Builder::new()
        .name("graphics device loss timeout".into())
        .spawn(end_process_if_stuck);
    if let Err(e) = spawned {
        warn!("Couldn't start a thread to time the game leaving: {e}");
    }
}

/// Ends the process if the game loop doesn't return in time. Nothing is drawn any more, so whatever
/// holds the game up, the player can't see it to do anything about it.
fn end_process_if_stuck() {
    std::thread::sleep(LEAVE_TIMEOUT);
    if GAME_LOOP_ENDED.load(Ordering::Acquire) || crate::crash_dump::crash_in_progress() {
        return;
    }
    error!(
        "The game didn't leave within {} s of losing its graphics device, ending the process",
        LEAVE_TIMEOUT.as_secs()
    );
    crate::log_writer::flush(Duration::from_secs(1));
    crate::forge::mouse_speed::restore();
    unsafe {
        use winapi::um::processthreadsapi::{GetCurrentProcess, TerminateProcess};
        TerminateProcess(GetCurrentProcess(), 0);
    }
}

fn describe_removed_reason(reason: HRESULT) -> String {
    let name = match reason {
        S_OK => "none given",
        DXGI_ERROR_DEVICE_HUNG => "DEVICE_HUNG",
        DXGI_ERROR_DEVICE_REMOVED => "DEVICE_REMOVED",
        DXGI_ERROR_DEVICE_RESET => "DEVICE_RESET",
        DXGI_ERROR_DRIVER_INTERNAL_ERROR => "DRIVER_INTERNAL_ERROR",
        DXGI_ERROR_INVALID_CALL => "INVALID_CALL",
        _ => "unrecognized",
    };
    format!("{name} ({reason:#x})")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tells_a_lost_device_from_other_failures() {
        const DXGI_STATUS_OCCLUDED: HRESULT = 0x087a_0001;
        assert!(is_device_lost(DXGI_ERROR_DEVICE_REMOVED));
        assert!(!is_device_lost(S_OK));
        assert!(!is_device_lost(DXGI_STATUS_OCCLUDED));
        assert!(!is_device_lost(DXGI_ERROR_INVALID_CALL));
        assert_eq!(
            describe_removed_reason(DXGI_ERROR_DEVICE_HUNG),
            "DEVICE_HUNG (0x887a0006)"
        );
    }
}
