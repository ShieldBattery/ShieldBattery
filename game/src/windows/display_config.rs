//! The display configuration tables: which outputs are active, what the monitor shown each one's
//! picture calls itself, and which GPU that monitor is plugged into.
//!
//! The GPU a monitor is plugged into is the one that scans its picture out, so a game rendering on
//! any other GPU has every frame copied over to it. DXGI can't be asked this reliably: an output is
//! listed under whichever adapter enumerated it, and on hybrid-graphics laptops the discrete GPU can
//! list the built-in panel that the integrated GPU drives.

use std::ffi::c_void;
use std::fmt;
use std::mem;
use std::ptr::null_mut;

use winapi::Interface;
use winapi::shared::basetsd::UINT32;
use winapi::shared::dxgi::{CreateDXGIFactory1, DXGI_ADAPTER_DESC, IDXGIFactory1};
use winapi::shared::ntdef::LUID;
use winapi::shared::winerror::ERROR_SUCCESS;
use winapi::um::wingdi::{
    DISPLAYCONFIG_ADAPTER_NAME, DISPLAYCONFIG_DEVICE_INFO_GET_ADAPTER_NAME,
    DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME, DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME,
    DISPLAYCONFIG_DEVICE_INFO_HEADER, DISPLAYCONFIG_MODE_INFO, DISPLAYCONFIG_PATH_INFO,
    DISPLAYCONFIG_SOURCE_DEVICE_NAME, DISPLAYCONFIG_TARGET_DEVICE_NAME, DISPLAYCONFIG_TOPOLOGY_ID,
    QDC_ONLY_ACTIVE_PATHS,
};
use winapi::um::winnt::LONG;

use super::{load_library, os_string_from_winapi_with_nul};

// user32 exports these, but the winapi crate declares only the structures they work on, so the
// functions themselves are declared here. Both architectures call user32 with the `system` ABI, and
// the import library decorates the names for whichever one is being built.
#[link(name = "user32")]
unsafe extern "system" {
    fn GetDisplayConfigBufferSizes(
        flags: UINT32,
        num_paths: *mut UINT32,
        num_modes: *mut UINT32,
    ) -> LONG;
    fn QueryDisplayConfig(
        flags: UINT32,
        num_paths: *mut UINT32,
        paths: *mut DISPLAYCONFIG_PATH_INFO,
        num_modes: *mut UINT32,
        modes: *mut DISPLAYCONFIG_MODE_INFO,
        current_topology: *mut DISPLAYCONFIG_TOPOLOGY_ID,
    ) -> LONG;
    fn DisplayConfigGetDeviceInfo(packet: *mut DISPLAYCONFIG_DEVICE_INFO_HEADER) -> LONG;
}

/// More adapters than any real machine has; bounds the enumeration loop.
const MAX_ADAPTERS: u32 = 32;

/// One monitor being shown an output's picture.
pub struct ActivePath {
    /// The system's name for the output ("\\.\DISPLAY1").
    pub output: String,
    /// The name the monitor's own hardware reports ("AORUS FO27Q2"), empty if it reports none.
    pub monitor_name: String,
    /// The GPU the monitor is plugged into.
    pub adapter: LUID,
    /// The kind of connector the monitor is on.
    pub connection: Connection,
}

/// The kind of connector a monitor is on, as the driver of the adapter it is plugged into reports
/// it (a `DISPLAYCONFIG_VIDEO_OUTPUT_TECHNOLOGY` value).
///
/// The driver picks the value, and an indirect display's driver is free to report an ordinary
/// connector, so [`AdapterDevice::indirect`] is what says whether an adapter is one.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Connection(pub u32);

impl fmt::Display for Connection {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let name = match self.0 {
            0 => "VGA",
            4 => "DVI",
            5 => "HDMI",
            6 => "LVDS (built-in panel)",
            10 => "DisplayPort",
            11 => "embedded DisplayPort (built-in panel)",
            15 => "Miracast (wireless display)",
            16 => "wired indirect display",
            17 => "virtual indirect display",
            18 => "DisplayPort over a USB tunnel",
            0x8000_0000 => "built-in panel",
            other => return write!(f, "connector type {other:#x}"),
        };
        f.write_str(name)
    }
}

/// Every monitor currently shown a picture. Several can be shown the same output's, so an output
/// can appear more than once. Empty when the display configuration can't be read (as under Wine
/// builds that don't implement it).
pub fn active_paths() -> Vec<ActivePath> {
    let mut path_count: UINT32 = 0;
    let mut mode_count: UINT32 = 0;
    unsafe {
        if GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &mut path_count, &mut mode_count)
            != ERROR_SUCCESS as LONG
        {
            return Vec::new();
        }
        let mut paths: Vec<DISPLAYCONFIG_PATH_INFO> = vec![mem::zeroed(); path_count as usize];
        let mut modes: Vec<DISPLAYCONFIG_MODE_INFO> = vec![mem::zeroed(); mode_count as usize];
        if QueryDisplayConfig(
            QDC_ONLY_ACTIVE_PATHS,
            &mut path_count,
            paths.as_mut_ptr(),
            &mut mode_count,
            modes.as_mut_ptr(),
            null_mut(),
        ) != ERROR_SUCCESS as LONG
        {
            return Vec::new();
        }
        let mut active = Vec::with_capacity(path_count as usize);
        for path in paths.iter().take(path_count as usize) {
            let mut source: DISPLAYCONFIG_SOURCE_DEVICE_NAME = mem::zeroed();
            source.header._type = DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME;
            source.header.size = mem::size_of::<DISPLAYCONFIG_SOURCE_DEVICE_NAME>() as UINT32;
            source.header.adapterId = path.sourceInfo.adapterId;
            source.header.id = path.sourceInfo.id;
            if DisplayConfigGetDeviceInfo(&mut source.header) != ERROR_SUCCESS as LONG {
                continue;
            }
            let mut target: DISPLAYCONFIG_TARGET_DEVICE_NAME = mem::zeroed();
            target.header._type = DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME;
            target.header.size = mem::size_of::<DISPLAYCONFIG_TARGET_DEVICE_NAME>() as UINT32;
            target.header.adapterId = path.targetInfo.adapterId;
            target.header.id = path.targetInfo.id;
            let monitor_name = match DisplayConfigGetDeviceInfo(&mut target.header) {
                result if result == ERROR_SUCCESS as LONG => {
                    wide_string(&target.monitorFriendlyDeviceName)
                }
                _ => String::new(),
            };
            active.push(ActivePath {
                output: wide_string(&source.viewGdiDeviceName),
                monitor_name,
                adapter: path.targetInfo.adapterId,
                connection: Connection(path.targetInfo.outputTechnology),
            });
        }
        active
    }
}

/// The monitor shown `output`'s picture, or the first such monitor when several are.
pub fn output_path(output: &str) -> Option<ActivePath> {
    active_paths()
        .into_iter()
        .find(|path| path.output == output)
}

/// DXGI's description of the adapter with `luid`. Only for use once the game has made its swap
/// chain, which means DXGI works in this process, so it skips `crate::dxgi::create_factory1`'s
/// checks.
pub fn adapter_desc(luid: LUID) -> Option<DXGI_ADAPTER_DESC> {
    unsafe {
        let mut factory = null_mut();
        let result = crate::dxgi::as_own_creation(|| {
            CreateDXGIFactory1(&IDXGIFactory1::uuidof(), &mut factory)
        });
        if result < 0 || factory.is_null() {
            return None;
        }
        let factory = factory as *mut IDXGIFactory1;
        let mut found = None;
        for index in 0..MAX_ADAPTERS {
            let mut adapter = null_mut();
            if (*factory).EnumAdapters(index, &mut adapter) < 0 || adapter.is_null() {
                break;
            }
            let mut desc: DXGI_ADAPTER_DESC = mem::zeroed();
            let described = (*adapter).GetDesc(&mut desc) >= 0;
            (*adapter).Release();
            if described && same_luid(desc.AdapterLuid, luid) {
                found = Some(desc);
                break;
            }
        }
        (*factory).Release();
        found
    }
}

pub fn same_luid(a: LUID, b: LUID) -> bool {
    a.LowPart == b.LowPart && a.HighPart == b.HighPart
}

/// What Windows knows of a display adapter beyond DXGI's description of it.
///
/// DXGI's description can't tell an indirect display adapter from a GPU, and may give one the name
/// and IDs of the GPU that renders for it, so these are what tell such adapters apart.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct AdapterDevice {
    /// The bus the adapter's device is on and its hardware ID there
    /// ("PCI VEN_10DE&DEV_2484&SUBSYS_39093842&REV_A1", "USB VID_17E9&PID_4307"). `None` when the
    /// system won't name the adapter's device.
    pub hardware: Option<String>,
    /// Whether the adapter is an indirect display: one that renders nothing itself and is handed
    /// each finished frame by a GPU, to get it to its monitor some other way (over USB, over the
    /// network, or to software). `None` when the system won't say.
    pub indirect: Option<bool>,
}

impl AdapterDevice {
    /// "indirect display adapter on USB VID_17E9&PID_4307", "on PCI VEN_10DE&DEV_2484", or `None`
    /// when nothing is known.
    pub fn describe(&self) -> Option<String> {
        let indirect = self.indirect == Some(true);
        match (&self.hardware, indirect) {
            (Some(hardware), true) => Some(format!("indirect display adapter on {hardware}")),
            (Some(hardware), false) => Some(format!("on {hardware}")),
            (None, true) => Some("indirect display adapter".into()),
            (None, false) => None,
        }
    }
}

/// Looks up the device behind the adapter with `luid`.
pub fn adapter_device(luid: LUID) -> AdapterDevice {
    AdapterDevice {
        hardware: adapter_device_path(luid)
            .as_deref()
            .and_then(bus_and_hardware_id),
        indirect: adapter_type(luid).map(|flags| flags & ADAPTER_TYPE_INDIRECT_DISPLAY != 0),
    }
}

fn adapter_device_path(luid: LUID) -> Option<String> {
    unsafe {
        let mut name: DISPLAYCONFIG_ADAPTER_NAME = mem::zeroed();
        name.header._type = DISPLAYCONFIG_DEVICE_INFO_GET_ADAPTER_NAME;
        name.header.size = mem::size_of::<DISPLAYCONFIG_ADAPTER_NAME>() as UINT32;
        name.header.adapterId = luid;
        if DisplayConfigGetDeviceInfo(&mut name.header) != ERROR_SUCCESS as LONG {
            return None;
        }
        Some(wide_string(&name.adapterDevicePath))
    }
}

/// The bus and hardware ID from an adapter's device path, as "PCI VEN_10DE&DEV_2484". The path is
/// `\\?\<bus>#<hardware ID>#<instance>#{<interface>}`; the instance names the one device, and for a
/// USB device it can be the serial number, so it's left out.
fn bus_and_hardware_id(device_path: &str) -> Option<String> {
    let path = device_path.strip_prefix(r"\\?\").unwrap_or(device_path);
    let (bus, rest) = path.split_once('#')?;
    let id = rest.split('#').next().unwrap_or_default();
    if bus.is_empty() || id.is_empty() {
        return None;
    }
    Some(format!("{bus} {id}"))
}

/// `D3DKMT_OPENADAPTERFROMLUID`.
#[repr(C)]
struct OpenAdapterFromLuid {
    luid: LUID,
    adapter: u32,
}

/// `D3DKMT_QUERYADAPTERINFO`.
#[repr(C)]
struct QueryAdapterInfo {
    adapter: u32,
    kind: u32,
    data: *mut c_void,
    data_size: u32,
}

/// `D3DKMT_CLOSEADAPTER`.
#[repr(C)]
struct CloseAdapter {
    adapter: u32,
}

/// `KMTQAITYPE_ADAPTERTYPE`: the query answers with a `D3DKMT_ADAPTERTYPE`, 32 bits of flags.
const QUERY_ADAPTER_TYPE: u32 = 15;
/// `D3DKMT_ADAPTERTYPE::IndirectDisplayDevice`.
const ADAPTER_TYPE_INDIRECT_DISPLAY: u32 = 1 << 6;

/// The graphics kernel's `D3DKMT_ADAPTERTYPE` flags for the adapter with `luid`.
///
/// gdi32's D3DKMT functions are looked up by name rather than imported, so a system whose gdi32
/// lacks one (as some Wine versions' might) only loses this answer.
fn adapter_type(luid: LUID) -> Option<u32> {
    type Open = unsafe extern "system" fn(*mut OpenAdapterFromLuid) -> i32;
    type Query = unsafe extern "system" fn(*mut QueryAdapterInfo) -> i32;
    type Close = unsafe extern "system" fn(*mut CloseAdapter) -> i32;
    let gdi32 = load_library("gdi32").ok()?;
    unsafe {
        let open: Open = mem::transmute(gdi32.proc_address("D3DKMTOpenAdapterFromLuid").ok()?);
        let query: Query = mem::transmute(gdi32.proc_address("D3DKMTQueryAdapterInfo").ok()?);
        let close: Close = mem::transmute(gdi32.proc_address("D3DKMTCloseAdapter").ok()?);
        let mut opened = OpenAdapterFromLuid { luid, adapter: 0 };
        // Each returns an NTSTATUS, negative on failure.
        if open(&mut opened) < 0 {
            return None;
        }
        let mut flags: u32 = 0;
        let mut info = QueryAdapterInfo {
            adapter: opened.adapter,
            kind: QUERY_ADAPTER_TYPE,
            data: (&raw mut flags).cast(),
            data_size: mem::size_of::<u32>() as u32,
        };
        let queried = query(&mut info) >= 0;
        close(&mut CloseAdapter {
            adapter: opened.adapter,
        });
        queried.then_some(flags)
    }
}

/// A fixed-size UTF-16 field as a string, ending where the field's own terminator does.
fn wide_string(wide: &[u16]) -> String {
    os_string_from_winapi_with_nul(wide)
        .to_string_lossy()
        .into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    const INTERFACE: &str = "{5b45201d-f2f2-4f3b-85bb-30ff1f953599}";

    #[test]
    fn device_path_keeps_bus_and_hardware_id() {
        let path = |rest: &str| format!(r"\\?\{rest}#{INTERFACE}");
        assert_eq!(
            bus_and_hardware_id(&path(
                "PCI#VEN_10DE&DEV_2484&SUBSYS_39093842&REV_A1#4&2283f625&0&0008"
            ))
            .as_deref(),
            Some("PCI VEN_10DE&DEV_2484&SUBSYS_39093842&REV_A1"),
        );
        assert_eq!(
            bus_and_hardware_id(&path("USB#VID_17E9&PID_4307#SERIAL1234")).as_deref(),
            Some("USB VID_17E9&PID_4307"),
        );
        assert_eq!(
            bus_and_hardware_id(&path("ROOT#DISPLAY#0000")).as_deref(),
            Some("ROOT DISPLAY"),
        );
    }

    #[test]
    fn device_path_without_both_parts_is_dropped() {
        assert_eq!(bus_and_hardware_id(""), None);
        assert_eq!(bus_and_hardware_id("PCI"), None);
        assert_eq!(bus_and_hardware_id(r"\\?\PCI#"), None);
        assert_eq!(bus_and_hardware_id("#VEN_10DE"), None);
    }

    #[test]
    fn adapter_devices_are_described() {
        let device = |hardware: Option<&str>, indirect| AdapterDevice {
            hardware: hardware.map(String::from),
            indirect,
        };
        assert_eq!(
            device(Some("USB VID_17E9&PID_4307"), Some(true))
                .describe()
                .as_deref(),
            Some("indirect display adapter on USB VID_17E9&PID_4307"),
        );
        assert_eq!(
            device(Some("PCI VEN_10DE&DEV_2484"), Some(false))
                .describe()
                .as_deref(),
            Some("on PCI VEN_10DE&DEV_2484"),
        );
        assert_eq!(
            device(Some("PCI VEN_10DE&DEV_2484"), None)
                .describe()
                .as_deref(),
            Some("on PCI VEN_10DE&DEV_2484"),
        );
        assert_eq!(
            device(None, Some(true)).describe().as_deref(),
            Some("indirect display adapter"),
        );
        assert_eq!(device(None, Some(false)).describe(), None);
        assert_eq!(device(None, None).describe(), None);
    }

    #[test]
    fn connections_are_named() {
        assert_eq!(Connection(5).to_string(), "HDMI");
        assert_eq!(Connection(10).to_string(), "DisplayPort");
        assert_eq!(Connection(0x8000_0000).to_string(), "built-in panel");
        assert_eq!(Connection(9).to_string(), "connector type 0x9");
    }
}
