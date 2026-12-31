//! How much each mineral field and gas building of a sandbox game gives, as the workers mining it
//! bring it in.
//!
//! Every logic step looks at every worker for one that has handed in what it carried. From one
//! hand-in to the next is a trip, and a worker's rate is that of its last one: what it carried over
//! how long the trip took. It then shows at once what sending the worker from somewhere else did,
//! which an average would hide. The rate counts for the field the cargo came from and for the town
//! hall it went to, so workers the game moves between fields count for each as they get there.
//!
//! A trip is only one if the worker did nothing but gather from its start to its end. An order from
//! its player in between ends it, except to return its cargo, which is what it was about to do. Such
//! an order has to be looked for as it is given ([`after_orders`]), while it waits to be taken up: a
//! worker sent to a field is on its way there a logic step later, which then looks as if the game had
//! moved it on from a field another worker is at.
//!
//! What was counted belongs to the frame it was counted up to, so it is kept with the setup and put
//! back with it (see [`super::state`]). It is counted whether or not the controls show it, so that
//! turning them on doesn't wait for every worker to make another trip.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};

use bw_dat::{OrderId, order};
use parking_lot::Mutex;

use super::unit_upgrades::UnitKey;
use super::{is_dying_or_erased, orders};
use crate::bw::Bw;
use crate::bw::unit::Unit;
use crate::bw_scr::BwScr;

/// Whether the controls show the rates.
static SHOWN: AtomicBool = AtomicBool::new(false);

static MINING: Mutex<Option<Mining>> = Mutex::new(None);

/// A minute of game time, in frames of 42 ms.
const FRAMES_PER_MINUTE: f32 = 60_000.0 / 42.0;

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
enum Resource {
    Minerals,
    Gas,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
struct Cargo {
    resource: Resource,
    amount: u8,
}

/// A worker as a logic step left it.
#[derive(Copy, Clone, Debug)]
struct Seen {
    worker: UnitKey,
    owner: u8,
    order: OrderId,
    /// What its order is about: the field it mines, or the town hall it returns to.
    target: Option<UnitKey>,
    cargo: Option<Cargo>,
}

/// What a worker was found doing and has queued, between two logic steps.
struct Orders {
    now: OrderId,
    target: Option<UnitKey>,
    next: Vec<OrderId>,
}

/// A worker's last trip.
#[derive(Copy, Clone, Debug, PartialEq)]
struct Trip {
    cargo: Cargo,
    frames: u32,
    from: UnitKey,
    to: UnitKey,
}

impl Trip {
    fn per_minute(&self) -> f32 {
        f32::from(self.cargo.amount) * FRAMES_PER_MINUTE / self.frames.max(1) as f32
    }
}

#[derive(Copy, Clone, Debug)]
struct Worker {
    seen: Seen,
    /// Where what it carries came from, if it was seen being mined.
    cargo_from: Option<UnitKey>,
    /// The frame it last handed something in at, if it has only gathered since.
    handed_in: Option<u32>,
    trip: Option<Trip>,
}

impl Worker {
    fn new(seen: Seen) -> Worker {
        Worker {
            seen,
            cargo_from: None,
            handed_in: None,
            trip: None,
        }
    }

    /// The worker once it is `now`, at frame count `frame`.
    fn after(mut self, now: Seen, frame: u32) -> Worker {
        let before = std::mem::replace(&mut self.seen, now);
        if before.owner != now.owner {
            return Worker::new(now);
        }
        match (before.cargo, now.cargo) {
            (Some(cargo), None) if is_returning(before.order) => {
                self.trip = match (self.handed_in, self.cargo_from, before.target) {
                    (Some(start), Some(from), Some(to)) => Some(Trip {
                        cargo,
                        frames: frame.saturating_sub(start),
                        from,
                        to,
                    }),
                    _ => None,
                };
                self.handed_in = Some(frame);
                self.cargo_from = None;
            }
            // Lost some other way.
            (Some(_), None) => self.interrupt(),
            (cargo, Some(mined)) if cargo.map(|x| x.resource) != Some(mined.resource) => {
                self.cargo_from = before.target.filter(|_| is_mining(before.order));
            }
            _ => (),
        }
        if !is_trip_order(now.order) {
            self.interrupt();
        }
        self
    }

    /// Whether `orders`, which it has before the next logic step, take it off its trip. The game
    /// itself sends it to a field in the middle of a step, and never has that queued.
    fn is_sent_off(&self, orders: &Orders) -> bool {
        let is_unchanged = (orders.now, orders.target) == (self.seen.order, self.seen.target);
        !is_trip_order(orders.now)
            || (is_going_to_field(orders.now) && !is_unchanged)
            || orders
                .next
                .iter()
                .any(|&x| !is_trip_order(x) || is_going_to_field(x))
    }

    /// Forgets its trips, the one it is on included.
    fn interrupt(&mut self) {
        self.handed_in = None;
        self.trip = None;
    }
}

/// Every worker, and what its last trip brought in.
#[derive(Clone, Debug, Default)]
pub(super) struct Mining {
    /// The frame count of the last logic step looked at.
    frame: u32,
    workers: HashMap<UnitKey, Worker>,
}

impl Mining {
    pub(super) fn heap_bytes(&self) -> usize {
        self.workers.capacity() * size_of::<(UnitKey, Worker)>()
    }

    /// Takes in the workers as the logic step that reached frame count `frame` left them. One that
    /// isn't among them is gone.
    fn note(&mut self, frame: u32, workers: impl IntoIterator<Item = Seen>) {
        let before = std::mem::take(&mut self.workers);
        self.workers = workers
            .into_iter()
            .map(|seen| {
                let worker = match before.get(&seen.worker) {
                    Some(worker) => worker.after(seen, frame),
                    None => Worker::new(seen),
                };
                (seen.worker, worker)
            })
            .collect();
        self.frame = frame;
    }

    /// Takes in what players have just ordered the workers, `orders` telling what each one that is
    /// there does now.
    fn note_orders(&mut self, orders: impl Fn(UnitKey) -> Option<Orders>) {
        for (&key, worker) in &mut self.workers {
            if orders(key).is_some_and(|orders| worker.is_sent_off(&orders)) {
                worker.interrupt();
            }
        }
    }

    /// What every field gives and every town hall gets, by the trips of the workers whose field and
    /// town hall are both `there` still.
    fn rates(&self, there: impl Fn(UnitKey) -> bool) -> Rates {
        let mut rates = Rates::default();
        let trips = self.workers.values().filter_map(|x| x.trip);
        for trip in trips.filter(|x| there(x.from) && there(x.to)) {
            for (place, sums) in [(trip.from, &mut rates.fields), (trip.to, &mut rates.bases)] {
                let sum: &mut PerMinute = sums.entry(place).or_default();
                let resource = match trip.cargo.resource {
                    Resource::Minerals => &mut sum.minerals,
                    Resource::Gas => &mut sum.gas,
                };
                *resource.get_or_insert(0.0) += trip.per_minute();
            }
        }
        rates
    }
}

#[derive(Debug, Default)]
struct Rates {
    fields: HashMap<UnitKey, PerMinute>,
    bases: HashMap<UnitKey, PerMinute>,
}

/// What is brought in a minute, of each resource that is brought in at all.
#[derive(Copy, Clone, Debug, Default, PartialEq)]
pub struct PerMinute {
    pub minerals: Option<f32>,
    pub gas: Option<f32>,
}

/// What the workers of a sandbox game bring in, for the controls to show.
pub(in crate::bw_scr) struct Mined {
    /// The mineral fields and gas buildings, with what each gives.
    pub fields: Vec<(Unit, PerMinute)>,
    /// The town halls, with what each gets.
    pub bases: Vec<(Unit, PerMinute)>,
}

/// Whether a worker on `order` is making a trip: on its way to a field, waiting for it or mining
/// it, bringing back what it mined, or on what the game puts between those.
fn is_trip_order(order: OrderId) -> bool {
    matches!(
        order,
        order::HARVEST_OBSCURED
            | order::HARVEST_GAS_MOVE
            | WAIT_FOR_GAS
            | order::HARVEST_GAS
            | order::RETURN_GAS
            | order::HARVEST_MINERALS_MOVE
            | order::HARVEST_MINERALS_START
            | order::HARVEST_MINERALS
            | order::HARVEST_MINERALS_INTERRUPTED
            | order::HARVEST_MINERALS_UNKNOWN
            | order::RETURN_MINERALS
            | order::RESET_COLLISION
            | order::RESET_COLLISION_HARVESTER
    )
}

/// The order of a worker waiting for another one to come out of the gas building.
const WAIT_FOR_GAS: OrderId = OrderId(0x52);

fn is_going_to_field(order: OrderId) -> bool {
    matches!(
        order,
        order::HARVEST_GAS_MOVE | order::HARVEST_MINERALS_MOVE
    )
}

fn is_mining(order: OrderId) -> bool {
    matches!(order, order::HARVEST_GAS | order::HARVEST_MINERALS)
}

fn is_returning(order: OrderId) -> bool {
    matches!(order, order::RETURN_GAS | order::RETURN_MINERALS)
}

/// Shows the rates or puts them away.
pub(super) fn show(on: bool) {
    SHOWN.store(on, Ordering::Relaxed);
}

pub(super) fn is_shown() -> bool {
    SHOWN.load(Ordering::Relaxed)
}

/// Forgets the game before, as a game starts.
pub(super) fn reset_for_game_init() {
    show(false);
    *MINING.lock() = None;
}

/// What has been counted, to be put back with the units it was counted of.
pub(super) fn all() -> Mining {
    MINING.lock().clone().unwrap_or_default()
}

/// Puts back what [`all`] returned.
pub(super) fn put_back(kept: Mining) {
    *MINING.lock() = Some(kept);
}

/// Looks at the orders workers have right after their players gave some, before the logic step that
/// takes them up.
pub(super) unsafe fn after_orders() {
    if let Some(mining) = &mut *MINING.lock() {
        mining.note_orders(|key| {
            let (now, next) = unsafe { orders::orders_of(key.unit()?) };
            Some(Orders {
                now: now.order,
                target: now.unit.map(UnitKey::of),
                next: next.iter().map(|x| x.order).collect(),
            })
        });
    }
}

/// Looks at what every worker did in the logic step that has just run.
pub(super) unsafe fn after_step(bw: &BwScr) {
    unsafe {
        let Some(frame) = bw.rollback_frame_count() else {
            return;
        };
        let mut mining = MINING.lock();
        let mining = mining.get_or_insert_default();
        // A paused game steps without simulating a frame.
        if mining.frame == frame {
            return;
        }
        let on_map = bw
            .active_units()
            .filter(|unit| unit.id().is_worker())
            .map(UnitKey::of)
            .collect::<HashSet<_>>();
        // The game takes a worker in a gas building off the list of active units until it is out.
        let hidden = mining.workers.keys().filter(|x| !on_map.contains(x));
        let seen = on_map
            .iter()
            .chain(hidden)
            .filter_map(|key| key.unit())
            .filter(|&unit| unit.id().is_worker() && !is_dying_or_erased(unit))
            .map(|unit| see(unit))
            .collect::<Vec<_>>();
        mining.note(frame, seen);
    }
}

unsafe fn see(worker: Unit) -> Seen {
    let resource = if worker.is_carrying_minerals() {
        Some(Resource::Minerals)
    } else if worker.is_carrying_gas() {
        Some(Resource::Gas)
    } else {
        None
    };
    Seen {
        worker: UnitKey::of(worker),
        owner: worker.player(),
        order: worker.order(),
        target: worker.target().map(UnitKey::of),
        cargo: resource.map(|resource| Cargo {
            resource,
            amount: worker.carried_resource_amount(),
        }),
    }
}

/// What is brought in now, or `None` while it isn't to be shown.
pub(in crate::bw_scr) unsafe fn mined() -> Option<Mined> {
    if !is_shown() {
        return None;
    }
    let unit = |key: UnitKey| unsafe { key.unit() }.filter(|&unit| !is_dying_or_erased(unit));
    let rates = match &*MINING.lock() {
        Some(mining) => mining.rates(|key| unit(key).is_some()),
        None => Rates::default(),
    };
    let units = |rates: HashMap<UnitKey, PerMinute>| {
        rates
            .into_iter()
            .filter_map(|(key, rate)| Some((unit(key)?, rate)))
            .collect()
    };
    Some(Mined {
        fields: units(rates.fields),
        bases: units(rates.bases),
    })
}

#[cfg(test)]
mod test {
    use super::*;

    const HALL: usize = 1;
    const OTHER_HALL: usize = 2;
    const FIELD: usize = 11;
    const OTHER_FIELD: usize = 12;
    const REFINERY: usize = 21;

    fn key(address: usize) -> UnitKey {
        UnitKey::for_test(address)
    }

    /// Workers played through made-up trips, a logic step at a time.
    struct Play {
        mining: Mining,
        workers: Vec<Seen>,
    }

    impl Play {
        fn new(workers: usize) -> Play {
            let idle = |index: usize| Seen {
                worker: key(100 + index),
                owner: 0,
                order: order::PLAYER_GUARD,
                target: None,
                cargo: None,
            };
            Play {
                mining: Mining::default(),
                workers: (0..workers).map(idle).collect(),
            }
        }

        /// Runs `frames` logic steps.
        fn run(&mut self, frames: u32) {
            for _ in 0..frames {
                let frame = self.mining.frame + 1;
                self.mining.note(frame, self.workers.iter().copied());
            }
        }

        fn order(&mut self, worker: usize, order: OrderId, target: usize) {
            self.workers[worker].order = order;
            self.workers[worker].target = Some(key(target));
        }

        /// Has `worker` go to `field`, mine it and hand in `amount` at `hall`, `frames` after it set
        /// out.
        fn trip(&mut self, worker: usize, field: usize, hall: usize, amount: u8, frames: u32) {
            let (resource, mine, back) = match field {
                REFINERY => (Resource::Gas, order::HARVEST_GAS, order::RETURN_GAS),
                _ => (
                    Resource::Minerals,
                    order::HARVEST_MINERALS,
                    order::RETURN_MINERALS,
                ),
            };
            self.order(worker, order::HARVEST_MINERALS_MOVE, field);
            self.run(10);
            self.order(worker, mine, field);
            self.run(10);
            self.workers[worker].cargo = Some(Cargo { resource, amount });
            self.order(worker, back, hall);
            self.run(frames - 21);
            self.workers[worker].cargo = None;
            self.order(worker, order::HARVEST_MINERALS_MOVE, field);
            self.run(1);
        }

        fn rates(&self) -> Rates {
            self.mining.rates(|_| true)
        }

        /// What `field` gives a minute and what `hall` gets, in whole minerals.
        fn minerals(&self, field: usize, hall: usize) -> (Option<u32>, Option<u32>) {
            let rates = self.rates();
            let whole = |sums: &HashMap<UnitKey, PerMinute>, at| {
                let minerals = sums.get(&key(at))?.minerals?;
                Some(minerals.round() as u32)
            };
            (whole(&rates.fields, field), whole(&rates.bases, hall))
        }
    }

    #[test]
    fn a_rate_shows_after_the_first_full_trip() {
        let mut play = Play::new(1);
        play.trip(0, FIELD, HALL, 8, 150);
        assert_eq!(play.minerals(FIELD, HALL), (None, None));
        play.trip(0, FIELD, HALL, 8, 200);
        assert_eq!(play.minerals(FIELD, HALL), (Some(57), Some(57)));
        // The last trip's, not an average.
        play.trip(0, FIELD, HALL, 8, 176);
        assert_eq!(play.minerals(FIELD, HALL), (Some(65), Some(65)));
    }

    #[test]
    fn a_field_gives_less_as_workers_carry_less_from_it() {
        let mut play = Play::new(1);
        play.trip(0, FIELD, HALL, 8, 200);
        play.trip(0, FIELD, HALL, 2, 200);
        assert_eq!(play.minerals(FIELD, HALL), (Some(14), Some(14)));
    }

    #[test]
    fn workers_that_share_a_field_add_up() {
        let mut play = Play::new(2);
        for worker in [0, 1, 0, 1] {
            play.trip(worker, FIELD, HALL, 8, 200);
        }
        // Each is on its trip while the other makes its own.
        assert_eq!(play.minerals(FIELD, HALL), (Some(57), Some(57)));
    }

    #[test]
    fn a_worker_counts_for_the_field_and_the_town_hall_of_its_last_trip() {
        let mut play = Play::new(1);
        play.trip(0, FIELD, HALL, 8, 200);
        play.trip(0, FIELD, HALL, 8, 200);
        play.trip(0, OTHER_FIELD, OTHER_HALL, 8, 200);
        assert_eq!(play.minerals(FIELD, HALL), (None, None));
        assert_eq!(play.minerals(OTHER_FIELD, OTHER_HALL), (Some(57), Some(57)));
    }

    #[test]
    fn gas_is_counted_beside_minerals() {
        let mut play = Play::new(2);
        play.trip(0, FIELD, HALL, 8, 200);
        play.trip(0, FIELD, HALL, 8, 200);
        play.trip(1, REFINERY, HALL, 8, 112);
        play.trip(1, REFINERY, HALL, 8, 112);
        let rates = play.rates();
        let base = rates.bases[&key(HALL)];
        assert_eq!(base.minerals.map(f32::round), Some(57.0));
        assert_eq!(base.gas.map(f32::round), Some(102.0));
        let refinery = rates.fields[&key(REFINERY)];
        assert_eq!((refinery.minerals, refinery.gas), (None, base.gas));
    }

    /// A worker with a rate, on its way to its field, and what becomes of the rate as a player's
    /// order leaves it with `now` about `target`, and `next` queued.
    fn after_order(now: OrderId, target: usize, next: &[OrderId]) -> (Play, Option<u32>) {
        let mut play = Play::new(1);
        play.trip(0, FIELD, HALL, 8, 200);
        play.trip(0, FIELD, HALL, 8, 200);
        play.mining.note_orders(|_| {
            Some(Orders {
                now,
                target: Some(key(target)),
                next: next.to_vec(),
            })
        });
        let rate = play.minerals(FIELD, HALL).0;
        (play, rate)
    }

    #[test]
    fn a_new_order_forgets_the_rate_until_the_next_full_trip() {
        use order::{HARVEST_MINERALS_INTERRUPTED, HARVEST_MINERALS_MOVE};
        let turn = order::RESET_COLLISION_HARVESTER;
        for (now, target, next) in [
            (order::MOVE, FIELD, &[][..]),
            (HARVEST_MINERALS_MOVE, FIELD, &[order::STOP]),
            (HARVEST_MINERALS_MOVE, OTHER_FIELD, &[turn]),
            (turn, FIELD, &[HARVEST_MINERALS_MOVE]),
            (turn, REFINERY, &[order::HARVEST_GAS_MOVE]),
            (
                HARVEST_MINERALS_INTERRUPTED,
                FIELD,
                &[turn, HARVEST_MINERALS_MOVE],
            ),
        ] {
            let (mut play, rate) = after_order(now, target, next);
            assert_eq!(rate, None, "{now:?} {next:?}");
            play.trip(0, FIELD, HALL, 8, 90);
            assert_eq!(play.minerals(FIELD, HALL), (None, None));
            play.trip(0, FIELD, HALL, 8, 176);
            assert_eq!(play.minerals(FIELD, HALL), (Some(65), Some(65)));
        }
    }

    #[test]
    fn a_worker_left_alone_or_told_to_return_its_cargo_goes_on_with_its_trip() {
        let turn = order::RESET_COLLISION_HARVESTER;
        for (now, next) in [
            (order::HARVEST_MINERALS_MOVE, &[turn][..]),
            (
                order::HARVEST_MINERALS,
                &[order::HARVEST_MINERALS_INTERRUPTED, turn],
            ),
            (turn, &[order::RETURN_MINERALS]),
        ] {
            let (_, rate) = after_order(now, FIELD, next);
            assert_eq!(rate, Some(57), "{now:?} {next:?}");
        }
    }

    #[test]
    fn a_worker_the_game_moves_on_to_another_field_is_on_the_same_trip() {
        let mut play = Play::new(1);
        play.trip(0, FIELD, HALL, 8, 200);
        play.order(0, order::HARVEST_MINERALS_MOVE, FIELD);
        play.run(50);
        play.trip(0, OTHER_FIELD, HALL, 8, 150);
        assert_eq!(play.minerals(OTHER_FIELD, HALL), (Some(57), Some(57)));
    }

    #[test]
    fn cargo_lost_on_the_way_is_no_trip() {
        let mut play = Play::new(1);
        play.trip(0, FIELD, HALL, 8, 200);
        play.trip(0, FIELD, HALL, 8, 200);
        play.workers[0].cargo = Some(Cargo {
            resource: Resource::Minerals,
            amount: 8,
        });
        play.run(1);
        play.workers[0].cargo = None;
        play.run(1);
        assert_eq!(play.minerals(FIELD, HALL), (None, None));
    }

    #[test]
    fn a_field_or_town_hall_that_is_gone_takes_the_rate_with_it() {
        let mut play = Play::new(1);
        play.trip(0, FIELD, HALL, 8, 200);
        play.trip(0, FIELD, HALL, 8, 200);
        for gone in [FIELD, HALL] {
            let rates = play.mining.rates(|x| x != key(gone));
            assert!(rates.fields.is_empty() && rates.bases.is_empty());
        }
    }

    #[test]
    fn a_worker_that_dies_or_changes_hands_takes_its_rate_with_it() {
        let mined = || {
            let mut play = Play::new(1);
            play.trip(0, FIELD, HALL, 8, 200);
            play.trip(0, FIELD, HALL, 8, 200);
            play
        };
        let mut dead = mined();
        dead.workers.clear();
        dead.run(1);
        assert_eq!(dead.minerals(FIELD, HALL), (None, None));
        let mut given = mined();
        given.workers[0].owner = 1;
        given.run(1);
        assert_eq!(given.minerals(FIELD, HALL), (None, None));
    }

    #[test]
    fn what_was_counted_goes_on_from_where_it_was_kept() {
        let mut play = Play::new(1);
        play.trip(0, FIELD, HALL, 8, 200);
        let (kept, workers) = (play.mining.clone(), play.workers.clone());
        play.trip(0, FIELD, HALL, 8, 120);
        play.mining = kept;
        play.workers = workers;
        assert_eq!(play.minerals(FIELD, HALL), (None, None));
        play.trip(0, FIELD, HALL, 8, 200);
        assert_eq!(play.minerals(FIELD, HALL), (Some(57), Some(57)));
    }
}
