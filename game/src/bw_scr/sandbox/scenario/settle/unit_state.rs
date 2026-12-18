//! Reading what state a unit is in, and what it may be told to do or go to.

use crate::bw::Bw;
use crate::bw_scr::BwScr;
use crate::sandbox_scenario::Carried;
use bw_dat::{Unit, order, unit as unit_id};

pub(super) const STIM_PACKS: bw_dat::TechId = bw_dat::TechId(0x00);
pub(super) const CLOAKING_FIELD: bw_dat::TechId = bw_dat::TechId(0x09);
pub(super) const PERSONNEL_CLOAKING: bw_dat::TechId = bw_dat::TechId(0x0a);
/// Enough energy for any cloak, in the game's 256ths.
pub(super) const CLOAK_ENERGY: u16 = 100 << 8;
/// The unit flags of a cloaked unit once its fade out ends.
pub(super) const CLOAKED_FADED: u32 = 0x300;

/// Whether the owner of `unit` may use `tech` with it: researched, or a hero's, which needs none.
pub(super) unsafe fn may_use_tech(bw: &BwScr, unit: Unit, tech: bw_dat::TechId) -> bool {
    let game = unsafe { bw_dat::Game::from_ptr(bw.game()) };
    unit.id().is_hero() || game.tech_researched(unit.player(), tech)
}

/// Whether `unit` has stopped where its last order took it.
pub(super) fn is_idle(unit: Unit) -> bool {
    let current = unit.order();
    current != order::MOVE && current != order::LIFTOFF && current != order::ENTER_TRANSPORT
}

/// Whether `unit` is in a transport's cargo.
pub(super) unsafe fn is_loaded(bw: &BwScr, unit: Unit) -> bool {
    unsafe {
        let Some(array) = bw.unit_array() else {
            return false;
        };
        bw.active_units()
            .filter(|x| x.has_loaded_units())
            .any(|x| x.loaded_units(&array).any(|loaded| loaded == unit))
    }
}

/// The nearest a worker can gather `kind` from: a mineral field, or a completed gas building of
/// its owner's. A mineral field the rebuild took off as mined out is on the map until the next
/// step, dying, and isn't one.
pub(super) unsafe fn nearest_resource(bw: &BwScr, worker: Unit, kind: Carried) -> Option<Unit> {
    unsafe {
        let from = worker.position();
        bw.active_units()
            .filter(|&x| !crate::bw_scr::sandbox::is_dying_or_erased(x))
            .filter(|x| match kind {
                Carried::Minerals => super::super::rebuild::is_mineral_field(x.id()),
                Carried::Gas => {
                    x.id().is_resource_container()
                        && x.player() == worker.player()
                        && x.is_completed()
                        && x.id() != unit_id::VESPENE_GEYSER
                }
            })
            .min_by_key(|x| {
                let position = x.position();
                let dx = i32::from(position.x) - i32::from(from.x);
                let dy = i32::from(position.y) - i32::from(from.y);
                dx * dx + dy * dy
            })
    }
}
