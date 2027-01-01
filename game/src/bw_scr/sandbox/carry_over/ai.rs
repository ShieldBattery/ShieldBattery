//! Holding the computer players' AI while a position is made, and giving it the units made.
//!
//! The game runs the AI for the players whose slot is a computer's. A held player's slot is an
//! unused one, as that of a computer whose AI is off is (see [`super::super::computer_ai`]), and
//! the scripts are taken out of the list the game runs them from.
//!
//! As a melee game starts, before its first logic step, each computer's script has already taken up
//! the units the computer starts with as its town. The town is where its workers gather, and what
//! the script has everything built and trained by, and the game drops one that nothing is left of.
//! So as the starting units make way for the position's, one worker stays until a building of the
//! computer's can take its place in the town. The other units are handed over once they are in
//! their states, each as what it was to the AI before ([`AiRole`]): workers and buildings to the
//! town, soldiers to the map region they stand in, which is where an attack takes them from.

use bw_dat::{Game, Unit, structs, unit as unit_id};
use scr_analysis::{Analysis, scarf};

use super::super::computer_ai::give_computer_idle_orders;
use super::super::{SyncedRngEnabled, is_dying_or_erased};
use crate::bw::{self, Bw};
use crate::bw_scr::{BwScr, Value};
use crate::sandbox_position::AiRole;

/// What the AI is held with and handed units through.
pub(in crate::bw_scr::sandbox) struct AiHandover {
    first_script: Value<*mut structs::AiScript>,
    /// The first of each player's regions, which are in the order of the map's pathing regions.
    regions: Value<*mut *mut structs::AiRegion>,
    /// `give_ai(unit)`, with which a map's Create Unit trigger hands a computer's unit to
    /// its AI: a worker, a building, or what comes out of a Hatchery to the player's first town,
    /// and any other to guard where it stands.
    give_ai: unsafe extern "C" fn(*mut bw::Unit),
    /// `add_military_ai(region, unit, always_this_region)`.
    add_military_ai: unsafe extern "C" fn(*mut structs::AiRegion, *mut bw::Unit, u32),
}

impl AiHandover {
    pub(in crate::bw_scr::sandbox) fn analyze(
        analysis: &mut Analysis<'_>,
        ctx: &'static scarf::OperandContext<'static>,
    ) -> Option<AiHandover> {
        let (give_ai, add_military_ai) = (analysis.give_ai()?, analysis.add_military_ai()?);
        Some(AiHandover {
            first_script: Value::new(ctx, analysis.first_ai_script()?),
            regions: Value::new(ctx, analysis.ai_regions()?),
            give_ai: unsafe { std::mem::transmute(give_ai.0 as usize) },
            add_military_ai: unsafe { std::mem::transmute(add_military_ai.0 as usize) },
        })
    }

    unsafe fn give(&self, bw: &BwScr, unit: Unit, role: AiRole) {
        unsafe {
            if role != AiRole::Soldier {
                (self.give_ai)(*unit);
                return;
            }
            let position = unit.position();
            let pathing = bw.pathing();
            let regions = *self.regions.resolve().add(usize::from(unit.player()));
            if pathing.is_null() || regions.is_null() {
                return;
            }
            let pathing = bw_dat::Pathing::from_ptr(pathing);
            if let Some(region) = pathing.region_id_for_point(&position) {
                (self.add_military_ai)(regions.add(usize::from(region)), *unit, 0);
            }
        }
    }
}

/// What `unit` is to the AI of the computer it is, if the AI has it.
pub(super) fn role(unit: Unit) -> Option<AiRole> {
    match () {
        _ if unit.guard_ai().is_some() => Some(AiRole::Guard),
        _ if unit.military_ai().is_some() => Some(AiRole::Soldier),
        _ if unit.has_ai() => Some(AiRole::Town),
        _ => None,
    }
}

/// A computer player whose AI is on.
#[derive(Copy, Clone)]
struct Computer {
    player: u8,
    player_type: u8,
    /// The worker that holds its town (see the module's docs).
    worker: Option<Unit>,
}

/// The computer players' AI.
pub(super) struct Computers {
    bw: &'static BwScr,
    computers: Vec<Computer>,
    /// The scripts, while they are held.
    first_script: *mut structs::AiScript,
}

impl Computers {
    /// The computers of a game that hasn't run a logic step.
    pub(super) unsafe fn of(bw: &'static BwScr) -> Computers {
        let computers = (0..8u8)
            .map(|player| Computer {
                player,
                player_type: unsafe { (*bw.players().add(player.into())).player_type },
                worker: None,
            })
            .filter(|x| {
                matches!(
                    x.player_type,
                    bw::PLAYER_TYPE_COMPUTER | bw::PLAYER_TYPE_LOBBY_COMPUTER
                )
            })
            .collect();
        Computers {
            bw,
            computers,
            first_script: std::ptr::null_mut(),
        }
    }

    pub(super) unsafe fn hold(&mut self) {
        unsafe {
            self.set_types(|_| bw::PLAYER_TYPE_UNUSED);
            if let Some(ai) = &self.bw.sandbox.ai_handover {
                self.first_script = ai.first_script.resolve();
                ai.first_script.write(std::ptr::null_mut());
            }
        }
    }

    pub(super) unsafe fn release(&mut self) {
        unsafe {
            self.set_types(|x| x.player_type);
            if let Some(ai) = &self.bw.sandbox.ai_handover {
                ai.first_script.write(self.first_script);
            }
        }
    }

    unsafe fn set_types(&self, type_of: impl Fn(&Computer) -> u8) {
        for computer in &self.computers {
            unsafe {
                (*self.bw.players().add(computer.player.into())).player_type = type_of(computer);
            }
        }
    }

    /// Picks the worker of each computer's that holds its town, of the units the game starts with.
    pub(super) unsafe fn pick_holders(&mut self) {
        for computer in &mut self.computers {
            computer.worker = unsafe {
                self.bw
                    .active_units()
                    .find(|x| x.player() == computer.player && x.id().is_worker() && x.has_ai())
            };
        }
    }

    /// The workers that hold the towns.
    pub(super) fn holders(&self) -> impl Iterator<Item = Unit> {
        self.computers.iter().filter_map(|x| x.worker)
    }

    /// Has a building or a worker of `made`, the units made and what they are to the AI, take the
    /// place in each town of the worker that holds it, which can then go.
    pub(super) unsafe fn hand_over_first(&self, made: &[(Unit, AiRole)]) {
        let Some(ai) = &self.bw.sandbox.ai_handover else {
            return;
        };
        unsafe {
            // The game hands no units to a player that is no computer.
            self.set_types(|x| x.player_type);
            for computer in &self.computers {
                let first = made
                    .iter()
                    .filter(|(x, role)| *role == AiRole::Town && x.player() == computer.player)
                    .map(|x| x.0)
                    .filter(|x| x.id().is_worker() || x.id().is_building())
                    .max_by_key(|x| (x.id().is_town_hall(), x.id().is_building()));
                if let Some(first) = first {
                    ai.give(self.bw, first, AiRole::Town);
                }
                debug!(
                    "Sandbox: player {}'s town goes on with {:?}, taken up: {}",
                    computer.player,
                    first.map(|x| x.id()),
                    first.is_some_and(|x| x.has_ai()),
                );
            }
            self.set_types(|_| bw::PLAYER_TYPE_UNUSED);
        }
    }

    /// Hands the AI the units of `made` it doesn't have yet, each with what it is to be to it, and
    /// the Larvae of the Hatcheries it has. What it had none of stays out of its hands, such as what
    /// the person placed for a computer.
    pub(super) unsafe fn hand_over(&self, made: &[(Unit, AiRole)]) {
        if self.computers.is_empty() {
            return;
        }
        let Some(ai) = &self.bw.sandbox.ai_handover else {
            warn!("Sandbox: what hands units to the AI wasn't found; it goes on without any");
            return;
        };
        let theirs = |unit: Unit| self.computers.iter().any(|x| x.player == unit.player());
        unsafe {
            let halls: Vec<(Unit, *mut structs::BuildingAi)> = made
                .iter()
                .filter(|x| x.0.id().is_town_hall())
                .filter_map(|&(x, _)| Some((x, x.building_ai()?)))
                .collect();
            let rng = SyncedRngEnabled::new(&self.bw.enable_rng);
            for &(unit, role) in made {
                if theirs(unit) && !unit.has_ai() {
                    ai.give(self.bw, unit, role);
                }
            }
            let larvae: Vec<Unit> = self
                .bw
                .active_units()
                .filter(|x| x.id() == unit_id::LARVA && theirs(*x) && !x.has_ai())
                .filter(|x| !is_dying_or_erased(*x) && x.related().is_some_and(|x| x.has_ai()))
                .collect();
            for &larva in &larvae {
                ai.give(self.bw, larva, AiRole::Town);
            }
            drop(rng);
            // Each town hall handed over became its town's main one.
            for (hall, hall_ai) in halls {
                (*(*hall_ai).town).main_building = *hall;
            }
            let mut reissued = 0;
            for computer in &self.computers {
                reissued += give_computer_idle_orders(self.bw, computer.player);
            }
            let without: Vec<_> = made
                .iter()
                .filter(|x| !x.0.has_ai())
                .map(|&(x, role)| (x.id(), role))
                .collect();
            debug!(
                "Sandbox: handed the computers' {} units and {} Larvae to their AI, all but \
                 {without:?}, and gave {reissued} its idle order; frame {}",
                made.len(),
                larvae.len(),
                (**Game::from_ptr(self.bw.game())).frame_count,
            );
        }
    }
}
