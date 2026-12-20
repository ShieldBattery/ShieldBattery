//! The game commands the settle gives, as the game reads them, and the functions that build and
//! send the ones with more than a byte or two to them.

use super::place::top_left_tile;
use crate::bw_scr::BwScr;
use crate::bw_scr::sandbox::orders;
use bw_dat::{Unit, UnitId};

pub(super) const BUILD: u8 = 0x0c;
pub(super) const TRAIN: u8 = 0x1f;
pub(super) const TRAIN_FIGHTER: u8 = 0x27;
pub(super) const BURROW: u8 = 0x2c;
pub(super) const LIFT: u8 = 0x2f;
pub(super) const RIGHT_CLICK_EXTENDED: u8 = 0x60;
pub(super) const STOP: u8 = 0x1a;
pub(super) const UNIT_MORPH: u8 = 0x23;
pub(super) const RESEARCH: u8 = 0x30;
pub(super) const UPGRADE: u8 = 0x32;
pub(super) const BUILDING_MORPH: u8 = 0x35;
pub(super) const CLOAK: u8 = 0x21;
pub(super) const STIM: u8 = 0x36;
/// The orders a Build command builds a building with: a Drone's, an SCV's and a Probe's.
pub(super) const DRONE_BUILD: u8 = 0x19;
pub(super) const SCV_BUILD: u8 = 0x1e;
pub(super) const PROBE_BUILD: u8 = 0x1f;
/// The order a Build command builds an addon with.
pub(super) const PLACE_ADDON: u8 = 0x24;
/// The fog unit id of a command that names no unit type to find under the fog.
pub(super) const NO_FOW_UNIT: u16 = 0xe4;

/// Tells `building` to build an addon of type `addon` where its addons go.
pub(super) unsafe fn build_addon(
    bw: &BwScr,
    building: Unit,
    addon: UnitId,
) -> Result<(), orders::OrderRefused> {
    let (tile_x, tile_y) = top_left_tile(building);
    let mut build = vec![BUILD, PLACE_ADDON];
    build.extend_from_slice(&(tile_x + 4).to_le_bytes());
    build.extend_from_slice(&(tile_y + 1).to_le_bytes());
    build.extend_from_slice(&addon.0.to_le_bytes());
    unsafe { orders::command_unit(bw, building, &build) }
}

/// Right-clicks `target` with `unit` as its owner would.
pub(super) unsafe fn right_click(
    bw: &BwScr,
    unit: Unit,
    target: Unit,
) -> Result<(), orders::OrderRefused> {
    unsafe {
        let array = bw.unit_array().ok_or(orders::OrderRefused::NoGame)?;
        let position = target.position();
        let mut click = vec![RIGHT_CLICK_EXTENDED];
        click.extend_from_slice(&position.x.to_le_bytes());
        click.extend_from_slice(&position.y.to_le_bytes());
        click.extend_from_slice(&array.to_unique_id(target).to_le_bytes());
        click.extend_from_slice(&NO_FOW_UNIT.to_le_bytes());
        click.push(0);
        orders::command_unit(bw, unit, &click)
    }
}
