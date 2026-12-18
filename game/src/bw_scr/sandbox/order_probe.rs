//! TEMPORARY, debug builds only; delete this module, its `SandboxAction::OrderProbe`, the Insert
//! key that queues it and the `census` call once the scenario rebuild orders units itself.
//!
//! Exercises [`orders`](super::orders) and [`computer_ai`](super::computer_ai) in a live game and
//! logs what came of it, every line starting `Sandbox probe:`.
//!
//! - Every 30 game seconds, a census of every player: slot type, units by type, the orders they
//!   carry out, and the AI scripts and towns the player has.
//! - Insert (queued as [`SandboxAction::OrderProbe`](super::SandboxAction::OrderProbe)): makes ten
//!   Zerglings for the first computer, its AI off if one is, beside that computer's town hall.
//!   Six attack-move to the local player's town hall, one attacks that town hall itself, one moves
//!   to the map's center and is stopped 3 s later, one patrols, one holds position. Four of the
//!   local player's workers gather from four mineral fields, one each, and 8 s later one carrying
//!   minerals is sent away and 2 s after that told to return its cargo. Every probe unit's order
//!   is logged each game second for 90 s.

use std::fmt::Write;
use std::sync::atomic::{AtomicU32, Ordering};

use bw_dat::{Unit, unit};
use parking_lot::Mutex;

use super::orders::{self, UnitOrder};
use super::{SyncedRngEnabled, computer_ai};
use crate::bw::{self, Bw};
use crate::bw_scr::BwScr;

/// Frames between two censuses: 30 game seconds.
const CENSUS_INTERVAL: u32 = 30 * 24;
/// Frames the probe units are logged for.
const PROBE_FRAMES: u32 = 90 * 24;

static LAST_CENSUS: AtomicU32 = AtomicU32::new(u32::MAX);
static PROBE: Mutex<Option<Probe>> = Mutex::new(None);

struct Probe {
    start: u32,
    last_report: u32,
    /// The probe's units, by their unique ids, with what they were told.
    units: Vec<(u32, String)>,
    local_hall: (i16, i16),
    stopper: Option<u32>,
    returner: Option<u32>,
    stopped: bool,
    sent_away: bool,
    returned: bool,
}

pub(super) fn reset_for_game_init() {
    LAST_CENSUS.store(u32::MAX, Ordering::Relaxed);
    *PROBE.lock() = None;
}

/// Logs a census when one is due, and carries the probe on.
pub(super) unsafe fn on_step(bw: &BwScr) {
    unsafe {
        let Some(frame) = frame(bw) else {
            return;
        };
        let last = LAST_CENSUS.load(Ordering::Relaxed);
        if last == u32::MAX || frame.wrapping_sub(last) >= CENSUS_INTERVAL || frame < last {
            LAST_CENSUS.store(frame, Ordering::Relaxed);
            census(bw, frame);
        }
        step_probe(bw, frame);
    }
}

unsafe fn frame(bw: &BwScr) -> Option<u32> {
    unsafe {
        let game = bw.game();
        (!game.is_null()).then(|| (*game).frame_count)
    }
}

unsafe fn census(bw: &BwScr, frame: u32) {
    unsafe {
        let players = bw.players();
        let scripts = ai_scripts_by_player(bw);
        let towns = ai_towns_by_player(bw);
        let mut line = format!("Sandbox probe: census at frame {frame} ({} s)", frame / 24);
        for player in 0..8u8 {
            let kind = (*players.add(usize::from(player))).player_type;
            if !matches!(
                kind,
                bw::PLAYER_TYPE_COMPUTER | bw::PLAYER_TYPE_HUMAN | bw::PLAYER_TYPE_UNUSED
            ) {
                continue;
            }
            let mut types: Vec<(u16, u32)> = Vec::new();
            let mut orders: Vec<(u8, u32)> = Vec::new();
            let mut workers = Vec::new();
            for unit in bw.active_units().filter(|x| x.player() == player) {
                bump(&mut types, unit.id().0);
                bump(&mut orders, unit.order().0);
                if unit.id().is_worker() {
                    let p = unit.position();
                    workers.push((p.x, p.y));
                }
            }
            workers.sort();
            let game = bw.game();
            let _ = write!(
                line,
                " | player {player} type {kind} ai_off {} scripts {:?} towns {:?} minerals {} \
                 units {} orders {} worker positions {workers:?}",
                computer_ai::is_ai_off(player),
                scripts.map(|x| x[usize::from(player)]),
                towns.map(|x| x[usize::from(player)]),
                (*game).minerals[usize::from(player)],
                describe_counts(&types, |id| format!("{id:#x}")),
                describe_counts(&orders, |order| format!("{order:#x}")),
            );
        }
        debug!("{line}");
    }
}

fn bump<T: PartialEq + Copy>(counts: &mut Vec<(T, u32)>, key: T) {
    match counts.iter_mut().find(|x| x.0 == key) {
        Some(entry) => entry.1 += 1,
        None => counts.push((key, 1)),
    }
}

fn describe_counts<T: Ord + Copy>(counts: &[(T, u32)], name: impl Fn(T) -> String) -> String {
    let mut sorted = counts.to_vec();
    sorted.sort();
    let parts: Vec<String> = sorted
        .iter()
        .map(|&(key, count)| format!("{}x{count}", name(key)))
        .collect();
    format!("[{}]", parts.join(" "))
}

/// How many AI scripts each player has running: the list's entries hold `next` first and the
/// player at 0x10 (32-bit) / 0x18 (64-bit).
unsafe fn ai_scripts_by_player(bw: &BwScr) -> Option<[u32; 8]> {
    unsafe {
        let first = bw.sandbox.first_ai_script.as_ref()?;
        let player_offset = if cfg!(target_pointer_width = "64") {
            0x18
        } else {
            0x10
        };
        let mut counts = [0u32; 8];
        let mut script = first.resolve() as *const u8;
        let mut walked = 0;
        while !script.is_null() && walked < 1000 {
            let player = *(script.add(player_offset) as *const u32);
            if let Some(count) = counts.get_mut(player as usize) {
                *count += 1;
            }
            script = *(script as *const *const u8);
            walked += 1;
        }
        Some(counts)
    }
}

/// How many AI towns each player has: each player's entry is two pointers, the second its first
/// town, and a town holds `next` first.
unsafe fn ai_towns_by_player(bw: &BwScr) -> Option<[u32; 8]> {
    unsafe {
        let heads = bw.sandbox.player_ai_towns.as_ref()?.resolve() as *const *const u8;
        let mut counts = [0u32; 8];
        for (player, count) in counts.iter_mut().enumerate() {
            let mut town = *heads.add(player * 2 + 1);
            while !town.is_null() && *count < 1000 {
                *count += 1;
                town = *(town as *const *const u8);
            }
        }
        Some(counts)
    }
}

/// Starts the probe (see the module's docs).
pub(super) unsafe fn start(bw: &BwScr) {
    unsafe {
        let Some(frame) = frame(bw) else {
            return;
        };
        let Some(local) = u8::try_from(bw.local_player_id.resolve())
            .ok()
            .filter(|&x| x < 8)
        else {
            debug!("Sandbox probe: no local player");
            return;
        };
        let players = bw.players();
        let computers: Vec<u8> = (0..8u8)
            .filter(|&p| {
                p != local
                    && (computer_ai::is_ai_off(p)
                        || (*players.add(usize::from(p))).player_type == bw::PLAYER_TYPE_COMPUTER)
            })
            .collect();
        let Some(&computer) = computers
            .iter()
            .find(|&&p| computer_ai::is_ai_off(p))
            .or(computers.first())
        else {
            debug!("Sandbox probe: no computer to make Zerglings for");
            return;
        };
        let hall_of = |player: u8| {
            bw.active_units()
                .find(|x| x.player() == player && x.id().is_town_hall())
        };
        let (Some(local_hall), Some(computer_hall)) = (hall_of(local), hall_of(computer)) else {
            debug!("Sandbox probe: no town hall for player {local} or {computer}");
            return;
        };
        let Some(creation) = &bw.sandbox.unit_creation else {
            debug!("Sandbox probe: unit creation unavailable");
            return;
        };
        let lp = local_hall.position();
        let cp = computer_hall.position();
        let local_xy = (lp.x, lp.y);
        // Beside the computer's town hall, toward the local player.
        let (dx, dy) = (f64::from(lp.x - cp.x), f64::from(lp.y - cp.y));
        let length = (dx * dx + dy * dy).sqrt().max(1.0);
        let spawn = (
            i32::from(cp.x) + (dx / length * 200.0) as i32,
            i32::from(cp.y) + (dy / length * 200.0) as i32,
        );
        let map_size = (
            bw.map_width_pixels.resolve(),
            bw.map_height_pixels.resolve(),
        );
        let placement = unit::ZERGLING.placement();
        let positions = super::spawn_positions(
            spawn,
            10,
            (placement.width, placement.height),
            false,
            map_size,
        );
        let rng = SyncedRngEnabled::new(&bw.enable_rng);
        let lings: Vec<Unit> = positions
            .iter()
            .filter_map(|&(x, y)| creation.create(unit::ZERGLING, x, y, computer))
            .collect();
        drop(rng);
        let Some(array) = bw.unit_array() else {
            return;
        };
        let tag = |unit: Unit| array.to_unique_id(unit);
        debug!(
            "Sandbox probe: start at frame {frame}: made {} Zerglings for player {computer} (AI \
             off {}) around {spawn:?}, {:.0} px from the local town hall at {local_xy:?}",
            lings.len(),
            computer_ai::is_ai_off(computer),
            length - 200.0,
        );
        let center = ((map_size.0 / 2) as i16, (map_size.1 / 2) as i16);
        let mut probe = Probe {
            start: frame,
            last_report: frame,
            units: Vec::new(),
            local_hall: local_xy,
            stopper: None,
            returner: None,
            stopped: false,
            sent_away: false,
            returned: false,
        };
        let selection_before = describe_selections(bw, local);
        for (i, &ling) in lings.iter().enumerate() {
            let (order, label) = match i {
                0..=5 => (
                    UnitOrder::AttackMove {
                        x: local_xy.0,
                        y: local_xy.1,
                    },
                    "attack-move to the local town hall".to_string(),
                ),
                6 => (
                    UnitOrder::Attack(local_hall),
                    format!("attack the local town hall {:#x}", tag(local_hall)),
                ),
                7 => {
                    probe.stopper = Some(tag(ling));
                    (
                        UnitOrder::Move {
                            x: center.0,
                            y: center.1,
                        },
                        "move to the map center, stop at 3 s".to_string(),
                    )
                }
                8 => {
                    let p = ling.position();
                    (
                        UnitOrder::Patrol {
                            x: p.x.saturating_add(320),
                            y: p.y,
                        },
                        format!("patrol to ({}, {})", p.x.saturating_add(320), p.y),
                    )
                }
                _ => (UnitOrder::HoldPosition, "hold position".to_string()),
            };
            give(bw, ling, order);
            probe.units.push((tag(ling), label));
        }
        // Four of the local workers onto the four mineral fields nearest the local town hall.
        let mut fields: Vec<Unit> = bw
            .active_units()
            .filter(|x| {
                matches!(
                    x.id(),
                    unit::MINERAL_FIELD_1 | unit::MINERAL_FIELD_2 | unit::MINERAL_FIELD_3
                )
            })
            .collect();
        fields.sort_by_key(|x| distance(x.position(), lp) as i64);
        let workers: Vec<Unit> = bw
            .active_units()
            .filter(|x| x.player() == local && x.id().is_worker())
            .take(4)
            .collect();
        for (&worker, &field) in workers.iter().zip(fields.iter()) {
            give(bw, worker, UnitOrder::Gather(field));
            let p = field.position();
            probe.units.push((
                tag(worker),
                format!(
                    "gather from mineral field {:#x} at ({}, {})",
                    tag(field),
                    p.x,
                    p.y
                ),
            ));
        }
        let selection_after = describe_selections(bw, local);
        debug!(
            "Sandbox probe: local selection before the orders {selection_before}, after \
             {selection_after}"
        );
        report(bw, &probe, frame);
        *PROBE.lock() = Some(probe);
    }
}

unsafe fn give(bw: &BwScr, unit: Unit, order: UnitOrder) {
    unsafe {
        if let Err(refused) = orders::order_unit(bw, unit, order) {
            debug!(
                "Sandbox probe: {order:?} for {:p} refused: {refused:?}",
                *unit
            );
        }
    }
}

fn distance(a: bw::Point, b: bw::Point) -> f64 {
    let (dx, dy) = (f64::from(a.x - b.x), f64::from(a.y - b.y));
    (dx * dx + dy * dy).sqrt()
}

/// The local player's selection on screen and in the simulation, as unit pointers.
unsafe fn describe_selections(bw: &BwScr, local: u8) -> String {
    unsafe {
        let client: Vec<String> = bw
            .client_selection()
            .into_iter()
            .flatten()
            .map(|x| format!("{:p}", *x))
            .collect();
        let simulated: Vec<String> = match bw.selection.simulated_selections.as_ref() {
            Some(selections) => {
                let row = selections.resolve().add(usize::from(local) * 12);
                (0..12)
                    .map(|i| *row.add(i))
                    .take_while(|x| !x.is_null())
                    .map(|x| format!("{x:p}"))
                    .collect()
            }
            None => Vec::new(),
        };
        format!("client {client:?} simulated {simulated:?}")
    }
}

unsafe fn step_probe(bw: &BwScr, frame: u32) {
    unsafe {
        let mut guard = PROBE.lock();
        let Some(probe) = guard.as_mut() else {
            return;
        };
        let elapsed = frame.wrapping_sub(probe.start);
        let Some(array) = bw.unit_array() else {
            return;
        };
        if !probe.stopped && elapsed >= 3 * 24 {
            probe.stopped = true;
            if let Some(ling) = probe.stopper.and_then(|x| array.get_by_unique_id(x)) {
                give(bw, ling, UnitOrder::Stop);
                debug!(
                    "Sandbox probe: told {:#x} to stop",
                    probe.stopper.unwrap_or(0)
                );
            }
        }
        if !probe.sent_away && elapsed >= 8 * 24 {
            probe.sent_away = true;
            let local = bw.local_player_id.resolve() as u8;
            let carrier = bw
                .active_units()
                .find(|x| x.player() == local && x.id().is_worker() && x.is_carrying_minerals());
            if let Some(worker) = carrier {
                let id = array.to_unique_id(worker);
                probe.returner = Some(id);
                let p = worker.position();
                let away = (p.x.saturating_sub(250), p.y.saturating_add(250));
                give(
                    bw,
                    worker,
                    UnitOrder::Move {
                        x: away.0,
                        y: away.1,
                    },
                );
                probe.units.push((
                    id,
                    format!("carrying minerals, sent to {away:?}, return cargo at 10 s"),
                ));
            } else {
                debug!("Sandbox probe: no local worker carries minerals at 8 s");
            }
        }
        if !probe.returned && elapsed >= 10 * 24 {
            probe.returned = true;
            if let Some(worker) = probe.returner.and_then(|x| array.get_by_unique_id(x)) {
                give(bw, worker, UnitOrder::ReturnCargo);
                debug!(
                    "Sandbox probe: told {:#x} to return its cargo",
                    probe.returner.unwrap_or(0)
                );
            }
        }
        if frame.wrapping_sub(probe.last_report) >= 24 {
            probe.last_report = frame;
            report(bw, probe, frame);
        }
        if elapsed >= PROBE_FRAMES {
            debug!("Sandbox probe: done");
            *guard = None;
        }
    }
}

unsafe fn report(bw: &BwScr, probe: &Probe, frame: u32) {
    unsafe {
        let Some(array) = bw.unit_array() else {
            return;
        };
        let hall = bw::Point {
            x: probe.local_hall.0,
            y: probe.local_hall.1,
        };
        let mut line = format!("Sandbox probe: {} s", frame.wrapping_sub(probe.start) / 24);
        for (id, label) in &probe.units {
            let Some(unit) = array.get_by_unique_id(*id) else {
                let _ = write!(line, "\n  {id:#x} ({label}): gone");
                continue;
            };
            let state = orders::order_state(unit);
            let p = unit.position();
            let describe = |target: &orders::OrderTarget| {
                let unit = target.unit.map(|x| {
                    format!(
                        " unit {:#x} type {:#x} player {} hp {}",
                        array.to_unique_id(x),
                        x.id().0,
                        x.player(),
                        x.hitpoints() >> 8,
                    )
                });
                format!(
                    "{:#x} at {:?}{} fow {:#x}",
                    target.order.0,
                    target.position,
                    unit.unwrap_or_default(),
                    target.fow_unit,
                )
            };
            let queued: Vec<String> = state.queued.iter().map(describe).collect();
            let _ = write!(
                line,
                "\n  {id:#x} type {:#x} player {} ({label}): at ({}, {}) {:.0} px from the local \
                 hall, hp {}, order {} state {} queue {queued:?} secondary {:#x} kills {} \
                 carrying minerals {}",
                unit.id().0,
                unit.player(),
                p.x,
                p.y,
                distance(p, hall),
                unit.hitpoints() >> 8,
                describe(&state.current),
                state.order_state,
                state.secondary_order.0,
                unit.kills(),
                unit.is_carrying_minerals(),
            );
        }
        debug!("{line}");
    }
}
