//! Takes SC:R's graphics device away on purpose, in a debug build with `SB_FORCE_DEVICE_LOSS` set,
//! to check how the game handles losing it.
//!
//! `SB_FORCE_DEVICE_LOSS=<seconds>`: the given number of seconds after SC:R first makes a swap
//! chain, which is early in its startup, every graphics device this process has open in the kernel
//! is marked as failed. Direct3D then reports SC:R's device as removed and fails its calls, as
//! after a GPU reset, but no other program's graphics are touched.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

const ENV_VAR: &str = "SB_FORCE_DEVICE_LOSS";

#[repr(C)]
struct GetDeviceState {
    device: u32,
    state_type: u32,
    /// A union of what each state type returns, the largest of which is well below this size.
    state: [u64; 32],
}

#[repr(C)]
struct MarkDeviceAsError {
    device: u32,
    reason: u32,
}

const DEVICE_STATE_EXECUTION: u32 = 1;
const DEVICE_ERROR_REASON_GENERIC: u32 = 0x8000_0000;

type GetDeviceStateFn = unsafe extern "system" fn(*mut GetDeviceState) -> i32;
type MarkDeviceAsErrorFn = unsafe extern "system" fn(*const MarkDeviceAsError) -> i32;

/// Called when SC:R has made a swap chain; the first call starts the countdown.
pub fn device_made() {
    static STARTED: AtomicBool = AtomicBool::new(false);
    let Ok(value) = std::env::var(ENV_VAR) else {
        return;
    };
    if STARTED.swap(true, Ordering::Relaxed) {
        return;
    }
    let Ok(seconds) = value.trim().parse::<f64>() else {
        warn!("{ENV_VAR}={value} is not a number of seconds, keeping the graphics device");
        return;
    };
    let after = Duration::from_secs_f64(seconds.max(0.0));
    info!("{ENV_VAR}: the game will lose its graphics device in {seconds} seconds");
    std::thread::spawn(move || {
        std::thread::sleep(after);
        match unsafe { fail_devices() } {
            Ok(0) => error!("{ENV_VAR}: found no graphics device to fail"),
            Ok(count) => info!("{ENV_VAR}: marked {count} kernel graphics devices as failed"),
            Err(e) => error!("{ENV_VAR}: couldn't fail the graphics device: {e}"),
        }
    });
}

/// Marks this process's kernel graphics devices as failed, returning how many there were.
///
/// Nothing hands out the handles of devices that Direct3D opened, so this tries the values handles
/// take: a table index above 6 low bits, with the table's own bits at the top.
unsafe fn fail_devices() -> Result<usize, String> {
    unsafe {
        let gdi = crate::windows::load_library("gdi32").map_err(|e| e.to_string())?;
        let proc_address = |name| gdi.proc_address(name).map_err(|e| format!("{name}: {e}"));
        let get_state: GetDeviceStateFn =
            std::mem::transmute(proc_address("D3DKMTGetDeviceState")?);
        let mark_as_error: MarkDeviceAsErrorFn =
            std::mem::transmute(proc_address("D3DKMTMarkDeviceAsError")?);
        let mut failed = 0;
        for table in [0x4000_0000u32, 0x8000_0000, 0xc000_0000, 0] {
            for low in 0..0x4_0000u32 {
                let device = table | low;
                let mut state = GetDeviceState {
                    device,
                    state_type: DEVICE_STATE_EXECUTION,
                    state: [0; 32],
                };
                if get_state(&mut state) < 0 {
                    continue;
                }
                let status = mark_as_error(&MarkDeviceAsError {
                    device,
                    reason: DEVICE_ERROR_REASON_GENERIC,
                });
                if status < 0 {
                    warn!("{ENV_VAR}: marking device {device:#x} failed with {status:#x}");
                } else {
                    failed += 1;
                }
            }
        }
        Ok(failed)
    }
}
