//! Simple rules for a computer player's side: groups of its units given timed orders, which react
//! to what happens to them in three ways a group can have on or off, and can start their orders
//! over every so often. No conditions beyond these: a side that needs to adapt more is recorded, or
//! played by something smarter.
//!
//! A group's order is given at its frame of a run, counted from the start, to every unit of the
//! group that isn't busy with a reaction; one busy goes back to the group's current order once it
//! is done. Every [`CHECK_INTERVAL`] frames, each group looks at its units:
//!
//! - **Retreat** (below a share of hit points and shields): the unit moves to the group's point and
//!   stays there from then on, given no more of the group's orders.
//! - **Fight back** (when one of the group's units has lost health since the last look, and an
//!   enemy it can attack is near enough to have hit it): every unit of the group that can attack
//!   that enemy attacks it, and goes back to the order once it is dead, out of sight or more than
//!   [`FIGHT_GIVE_UP`] away.
//! - **Chase** (an enemy unit coming within the group's range): the nearest unit able to attack it
//!   attacks it, and gives up once it is more than twice the range away.
//!
//! What a group decides reads only what the game's simulation holds that no command changes at
//! once: where units are, their health, what their side sees, and the orders of the side's own
//! units, which only its rules give. So a run deciding as it plays back the commands it kept
//! decides as the run did when it gave them, wherever in a frame's commands it looks, and the
//! state it keeps (each group's retreated and busy units and the health they were last seen with)
//! comes out the same at every frame: the run keeps it with its keyframes, and a run tried on from
//! any frame carries on from it exactly.
//!
//! Units of the side in no group, and units it makes later, follow no rules: they keep still as a
//! side holding still does.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use bw_dat::{Unit, UnitId, order};

use super::orders::SELECTION_SLOTS;
use super::playback::{can_be_sent, select_command};
use crate::bw::Bw;
use crate::bw::commands::id;
use crate::bw_scr::BwScr;

/// How many frames apart the groups look at their units for their reactions: a third of a second.
pub const CHECK_INTERVAL: u32 = 8;
/// How far, in map pixels, an enemy a group fights back against may get before the group gives up
/// on it: 14 tiles.
pub const FIGHT_GIVE_UP: i32 = 32 * 14;
/// How far beyond its weapon's reach an enemy may stand and still be taken to have hit a unit: two
/// tiles, for the reach the enemy's upgrades add and the bodies of the two.
const HIT_SLACK: i32 = 64;
/// How near to where it is sent a unit has to be to have got there: two tiles.
const ARRIVED: i32 = 64;
/// The reach of a Carrier's Interceptors and a Reaver's Scarabs, which have no weapon of their own:
/// eight tiles.
const LAUNCHED_REACH: i32 = 32 * 8;
const HOLD_POSITION: u8 = 0x2b;
const STOP: u8 = 0x1a;
/// The fog-of-war unit type of a command that names no unit type to find under the fog.
const NO_FOG_UNIT: u16 = 0xe4;

/// An order a group is given, as this game plays it.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum GroupOrder {
    Move(i16, i16),
    AttackMove(i16, i16),
    Patrol(i16, i16),
    Hold,
    Stop,
    /// Attack the unit tagged `.0`, which stood at `(.1, .2)` as the order was made: an attack-move
    /// there once it is gone.
    Attack(u32, i16, i16),
    /// Gather from the mineral field or gas building standing at the point.
    Gather(i16, i16),
}

/// A group of a side's units and its rules, as this game plays them.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Group {
    /// Its units, by their tags.
    pub units: Vec<u32>,
    /// By frame.
    pub orders: Vec<(u32, GroupOrder)>,
    pub fight_back: bool,
    /// The share of hit points and shields, in percent, below which a unit retreats, and where to.
    pub retreat: Option<(u8, i16, i16)>,
    /// In map pixels.
    pub chase: Option<i32>,
    /// In frames.
    pub repeat_every: Option<u32>,
}

/// A side following simple rules: its game player id and its groups.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Side {
    pub player: u8,
    pub groups: Vec<Group>,
}

impl Group {
    /// The order due in the frames from `from` to `to`, both included: the last of those whose
    /// frame (in a round of its repeats) falls among them, by index.
    fn due(&self, from: u32, to: u32) -> Option<usize> {
        let mut due = None;
        for (index, &(frame, _)) in self.orders.iter().enumerate() {
            let hit = match self.repeat_every.filter(|&x| x > 0) {
                None => frame >= from && frame <= to,
                Some(every) => {
                    // The first frame at or after `from` that is `frame` in some round.
                    let first = match from <= frame {
                        true => frame,
                        false => {
                            let rounds = (from - frame).div_ceil(every);
                            frame.saturating_add(rounds.saturating_mul(every))
                        }
                    };
                    first <= to
                }
            };
            if hit {
                due = Some(match due {
                    Some(at) if self.last_given(at, to) > self.last_given(index, to) => at,
                    _ => index,
                });
            }
        }
        due
    }

    /// The last frame at or before `to` that the order at `index` is given on.
    fn last_given(&self, index: usize, to: u32) -> u32 {
        let frame = self.orders[index].0;
        match self.repeat_every.filter(|&x| x > 0) {
            Some(every) if to >= frame => frame + (to - frame) / every * every,
            _ => frame,
        }
    }

    /// The order the group is on at frame `frame`, the frame's own included: the last given, by
    /// index.
    fn current(&self, frame: u32) -> Option<usize> {
        self.orders
            .iter()
            .enumerate()
            .filter(|x| x.1.0 <= frame)
            .max_by_key(|&(index, _)| (self.last_given(index, frame), index))
            .map(|x| x.0)
    }

    /// Whether the order given at frame `frame` is one of a round after the first.
    fn is_repeat(&self, index: usize, frame: u32) -> bool {
        self.last_given(index, frame) != self.orders[index].0
    }
}

/// Why a unit is busy with a reaction rather than its group's order.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
enum Reason {
    FightBack,
    Chase,
}

/// A unit busy with a reaction: the enemy it attacks, how far that may get before it gives up, and
/// where it was as it started, to go back to.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
struct Busy {
    target: u32,
    reason: Reason,
    give_up: i32,
    from: (i16, i16),
}

/// What a group keeps between frames.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct GroupState {
    retreated: BTreeSet<u32>,
    busy: BTreeMap<u32, Busy>,
    /// The hit points and shields each unit had as it was last looked at, in 256ths.
    health: BTreeMap<u32, i32>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct SideState {
    side: Arc<Side>,
    groups: Vec<GroupState>,
    released: bool,
}

/// What the rules did, for the log and the tooling.
#[derive(Copy, Clone, Debug, Default, PartialEq, Eq)]
pub struct Counts {
    /// Group orders given at their frames, the first round's and the repeats'.
    pub orders: u32,
    /// Of those, the ones given in a round after the first.
    pub repeats: u32,
    /// Units that started attacking back.
    pub fought_back: u32,
    pub retreated: u32,
    /// Units that started chasing an enemy, and that gave up on one.
    pub chased: u32,
    pub gave_up: u32,
    /// Units sent back to their group's order, or their retreat, after a reaction.
    pub returned: u32,
}

/// The rules of a run's sides, and where they have got: cloned with a run's keyframes.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Rules {
    sides: Vec<SideState>,
    /// The first frame not decided yet.
    next_frame: u32,
    counts: Counts,
}

/// One of the side's units as a group looks at it.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct Own {
    pub tag: u32,
    pub x: i32,
    pub y: i32,
    pub health: i32,
    pub max_health: i32,
    pub idle: bool,
    pub air: bool,
    /// Whether an order can send it somewhere: not a building, nor burrowed, loaded or an egg.
    pub mobile: bool,
    pub hits_ground: bool,
    pub hits_air: bool,
}

/// An enemy of the side, as its groups see it.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct Enemy {
    pub tag: u32,
    pub x: i32,
    pub y: i32,
    pub air: bool,
    /// Whether the side sees it, and could target it.
    pub seen: bool,
    /// Whether a chase goes after it: not a building, a larva or an egg.
    pub chased: bool,
    /// How far its weapons reach ground and air units, in map pixels, if it has them.
    pub reach_ground: Option<i32>,
    pub reach_air: Option<i32>,
}

/// What a group's units are told to do.
#[derive(Copy, Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Act {
    Order(GroupOrder),
    /// Move to the point, then hold there: back to where a unit held before a reaction.
    MoveAndHold(i16, i16),
}

/// The units of a side's player told to do something at once.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Action {
    pub player: u8,
    pub units: Vec<u32>,
    pub act: Act,
}

impl Own {
    fn can_attack(&self, enemy: &Enemy) -> bool {
        match enemy.air {
            true => self.hits_air,
            false => self.hits_ground,
        }
    }
}

fn distance_squared(a: (i32, i32), b: (i32, i32)) -> i64 {
    let dx = i64::from(a.0 - b.0);
    let dy = i64::from(a.1 - b.1);
    dx * dx + dy * dy
}

/// What enemies are ranked by for `unit` to go after the first: nearest first, and of those as near
/// as each other, the first by where they stand, which is the same in every game where their tags
/// may not be.
fn nearest_first(unit: &Own, enemy: &Enemy) -> (i64, i32, i32, u32) {
    (
        distance_squared((unit.x, unit.y), (enemy.x, enemy.y)),
        enemy.y,
        enemy.x,
        enemy.tag,
    )
}

fn within(a: (i32, i32), b: (i32, i32), reach: i32) -> bool {
    distance_squared(a, b) <= i64::from(reach) * i64::from(reach)
}

/// Gathers `units` told to do `act` into `actions`, together with those told the same before.
fn tell(actions: &mut Vec<(Act, Vec<u32>)>, act: Act, units: impl IntoIterator<Item = u32>) {
    let units: Vec<u32> = units.into_iter().collect();
    if units.is_empty() {
        return;
    }
    match actions.iter_mut().find(|x| x.0 == act) {
        Some(entry) => entry.1.extend(units),
        None => actions.push((act, units)),
    }
}

impl Rules {
    /// The rules of `sides`, from the start of a run.
    pub fn new(sides: &[Arc<Side>]) -> Rules {
        Rules {
            sides: sides
                .iter()
                .map(|side| SideState {
                    side: side.clone(),
                    groups: vec![GroupState::default(); side.groups.len()],
                    released: false,
                })
                .collect(),
            next_frame: 0,
            counts: Counts::default(),
        }
    }

    pub fn is_empty(&self) -> bool {
        self.sides.is_empty()
    }

    /// The game player ids of the sides following rules.
    pub fn players(&self) -> Vec<u8> {
        self.sides.iter().map(|x| x.side.player).collect()
    }

    /// Stops the rules of the game player `player`'s side, as the author takes it over.
    pub fn release(&mut self, player: u8) {
        for side in &mut self.sides {
            if side.side.player == player {
                side.released = true;
            }
        }
    }

    /// What the rules did, for the debug controls' notes.
    #[cfg(any(debug_assertions, test))]
    pub fn counts(&self) -> Counts {
        self.counts
    }

    /// What the rules did, for the log.
    pub fn summary(&self) -> String {
        let x = self.counts;
        format!(
            "{} group orders given ({} of them repeats), {} units fought back, {} retreated, {} \
             chased and {} gave up, {} went back to their orders",
            x.orders, x.repeats, x.fought_back, x.retreated, x.chased, x.gave_up, x.returned
        )
    }

    /// Decides what the sides' groups do at frame `frame` of the run, from `own`, each side's
    /// units by tag, and `enemies`, each side's enemies, both by the side's game player id. A frame
    /// decided already decides nothing again; frames skipped are decided with it.
    pub fn decide(
        &mut self,
        frame: u32,
        own: &BTreeMap<u8, BTreeMap<u32, Own>>,
        enemies: &BTreeMap<u8, Vec<Enemy>>,
    ) -> Vec<Action> {
        if frame < self.next_frame {
            return Vec::new();
        }
        let from = self.next_frame;
        self.next_frame = frame + 1;
        let check = (from..=frame).any(|x| x.is_multiple_of(CHECK_INTERVAL));
        let mut out = Vec::new();
        let no_units = BTreeMap::new();
        for side in &mut self.sides {
            if side.released {
                continue;
            }
            let player = side.side.player;
            let units = own.get(&player).unwrap_or(&no_units);
            let enemies = enemies.get(&player).map_or(&[][..], |x| x.as_slice());
            for (group, state) in side.side.groups.iter().zip(&mut side.groups) {
                let actions = decide_group(
                    group,
                    state,
                    (from, frame, check),
                    units,
                    enemies,
                    &mut self.counts,
                );
                out.extend(
                    actions
                        .into_iter()
                        .map(|(act, units)| Action { player, units, act }),
                );
            }
        }
        out
    }
}

/// Decides what `group` does over the frames from `from` to `to`, looking at its units on the
/// last if `check`.
fn decide_group(
    group: &Group,
    state: &mut GroupState,
    (from, to, check): (u32, u32, bool),
    units: &BTreeMap<u32, Own>,
    enemies: &[Enemy],
    counts: &mut Counts,
) -> Vec<(Act, Vec<u32>)> {
    let mut actions = Vec::new();
    let alive: Vec<&Own> = group.units.iter().filter_map(|x| units.get(x)).collect();
    state.retreated.retain(|x| units.contains_key(x));
    state.busy.retain(|x, _| units.contains_key(x));
    let seen = |tag: u32| enemies.iter().find(|x| x.tag == tag && x.seen);
    // Units done with a reaction, with where each was as it started.
    let mut returning: Vec<(u32, (i16, i16))> = Vec::new();
    if check {
        let mut hit: Vec<&Own> = Vec::new();
        for unit in &alive {
            if state
                .health
                .get(&unit.tag)
                .is_some_and(|&was| unit.health < was)
            {
                hit.push(unit);
            }
            state.health.insert(unit.tag, unit.health);
        }
        state.health.retain(|x, _| units.contains_key(x));
        if let Some((below, x, y)) = group.retreat {
            let low: Vec<u32> = alive
                .iter()
                .filter(|unit| {
                    unit.mobile
                        && !state.retreated.contains(&unit.tag)
                        && i64::from(unit.health) * 100
                            < i64::from(below) * i64::from(unit.max_health)
                })
                .map(|x| x.tag)
                .collect();
            for &tag in &low {
                state.retreated.insert(tag);
                state.busy.remove(&tag);
            }
            counts.retreated += low.len() as u32;
            tell(&mut actions, Act::Order(GroupOrder::Move(x, y)), low);
        }
        // Units done with a reaction go back to what they were doing.
        let done: Vec<u32> = state
            .busy
            .iter()
            .filter(|&(tag, busy)| {
                let Some(unit) = units.get(tag) else {
                    return true;
                };
                match seen(busy.target) {
                    None => true,
                    Some(enemy) => {
                        unit.idle || !within((unit.x, unit.y), (enemy.x, enemy.y), busy.give_up)
                    }
                }
            })
            .map(|x| *x.0)
            .collect();
        for tag in &done {
            if let Some(busy) = state.busy.remove(tag) {
                // Lost from sight or left behind, rather than killed.
                if busy.reason == Reason::Chase && enemies.iter().any(|x| x.tag == busy.target) {
                    counts.gave_up += 1;
                }
                returning.push((*tag, busy.from));
            }
        }
        if group.fight_back {
            // The first unit hit that an enemy it can attack could have hit.
            let attacker = hit.iter().find_map(|unit| {
                enemies
                    .iter()
                    .filter(|enemy| enemy.seen && unit.can_attack(enemy))
                    .filter(|enemy| {
                        let reach = match unit.air {
                            true => enemy.reach_air,
                            false => enemy.reach_ground,
                        };
                        reach.is_some_and(|reach| {
                            within((unit.x, unit.y), (enemy.x, enemy.y), reach + HIT_SLACK)
                        })
                    })
                    .min_by_key(|enemy| nearest_first(unit, enemy))
                    .map(|enemy| (unit.tag, *enemy))
            });
            if let Some((hit_unit, enemy)) = attacker {
                let retreated = state.retreated.contains(&hit_unit);
                // A unit that retreated fights back alone; the rest of the group together.
                let joining: Vec<&Own> = alive
                    .iter()
                    .copied()
                    .filter(|unit| match retreated {
                        true => unit.tag == hit_unit,
                        false => !state.retreated.contains(&unit.tag),
                    })
                    .filter(|unit| {
                        unit.mobile
                            && unit.can_attack(&enemy)
                            && !state.busy.contains_key(&unit.tag)
                    })
                    .collect();
                for unit in &joining {
                    state.busy.insert(
                        unit.tag,
                        Busy {
                            target: enemy.tag,
                            reason: Reason::FightBack,
                            give_up: FIGHT_GIVE_UP,
                            from: (unit.x as i16, unit.y as i16),
                        },
                    );
                    returning.retain(|x| x.0 != unit.tag);
                }
                counts.fought_back += joining.len() as u32;
                tell(
                    &mut actions,
                    Act::Order(GroupOrder::Attack(
                        enemy.tag,
                        enemy.x as i16,
                        enemy.y as i16,
                    )),
                    joining.iter().map(|x| x.tag),
                );
            }
        }
        if let Some(range) = group.chase {
            for unit in &alive {
                if !unit.mobile
                    || state.retreated.contains(&unit.tag)
                    || state.busy.contains_key(&unit.tag)
                {
                    continue;
                }
                let target = enemies
                    .iter()
                    .filter(|enemy| enemy.seen && enemy.chased && unit.can_attack(enemy))
                    .filter(|enemy| within((unit.x, unit.y), (enemy.x, enemy.y), range))
                    .min_by_key(|enemy| nearest_first(unit, enemy));
                if let Some(enemy) = target {
                    state.busy.insert(
                        unit.tag,
                        Busy {
                            target: enemy.tag,
                            reason: Reason::Chase,
                            give_up: range * 2,
                            from: (unit.x as i16, unit.y as i16),
                        },
                    );
                    returning.retain(|x| x.0 != unit.tag);
                    counts.chased += 1;
                    tell(
                        &mut actions,
                        Act::Order(GroupOrder::Attack(
                            enemy.tag,
                            enemy.x as i16,
                            enemy.y as i16,
                        )),
                        [unit.tag],
                    );
                }
            }
        }
    }
    // The order due now goes to every unit of the group free for it.
    if let Some(index) = group.due(from, to) {
        let order = group.orders[index].1;
        let free: Vec<u32> = alive
            .iter()
            .filter(|unit| {
                unit.mobile
                    && !state.retreated.contains(&unit.tag)
                    && !state.busy.contains_key(&unit.tag)
            })
            .map(|x| x.tag)
            .collect();
        returning.retain(|x| !free.contains(&x.0));
        counts.orders += 1;
        if group.is_repeat(index, to) {
            counts.repeats += 1;
        }
        tell(&mut actions, Act::Order(order), free);
    }
    let current = group.current(to).map(|x| group.orders[x].1);
    // In the group's own order, which is the same in every game where their tags may not be.
    returning.sort_by_key(|x| group.units.iter().position(|&tag| tag == x.0));
    for (tag, (x, y)) in returning {
        let Some(unit) = units.get(&tag) else {
            continue;
        };
        counts.returned += 1;
        if state.retreated.contains(&tag) {
            if let Some((_, to_x, to_y)) = group.retreat
                && !within(
                    (unit.x, unit.y),
                    (i32::from(to_x), i32::from(to_y)),
                    ARRIVED,
                )
            {
                tell(
                    &mut actions,
                    Act::Order(GroupOrder::Move(to_x, to_y)),
                    [tag],
                );
            }
            continue;
        }
        let act = match current {
            Some(GroupOrder::Hold) => Act::MoveAndHold(x, y),
            Some(GroupOrder::Stop) | None => Act::Order(GroupOrder::Move(x, y)),
            Some(order) => Act::Order(order),
        };
        tell(&mut actions, act, [tag]);
    }
    actions
}

/// How far the weapon `weapon` reaches, in map pixels.
fn weapon_reach(weapon: Option<bw_dat::WeaponId>) -> Option<i32> {
    weapon.map(|x| x.max_range() as i32)
}

/// How far `id`'s attacks reach ground and air units, in map pixels.
fn reach(id: UnitId) -> (Option<i32>, Option<i32>) {
    use bw_dat::unit as kind;
    match id {
        kind::CARRIER | kind::GANTRITHOR => (Some(LAUNCHED_REACH), Some(LAUNCHED_REACH)),
        kind::REAVER | kind::WARBRINGER => (Some(LAUNCHED_REACH), None),
        id => (
            weapon_reach(id.ground_weapon()),
            weapon_reach(id.air_weapon()),
        ),
    }
}

/// Each side's own units by tag, and each side's enemies, by the side's game player id.
type Looked = (BTreeMap<u8, BTreeMap<u32, Own>>, BTreeMap<u8, Vec<Enemy>>);

/// Looks at the units of each side in `sides` and their enemies, as [`Rules::decide`] takes them.
pub unsafe fn look(bw: &BwScr, sides: &[u8]) -> Looked {
    use bw_dat::unit as kind;
    let mut own: BTreeMap<u8, BTreeMap<u32, Own>> = BTreeMap::new();
    let mut enemies: BTreeMap<u8, Vec<Enemy>> = BTreeMap::new();
    unsafe {
        let Some(array) = bw.unit_array() else {
            return (own, enemies);
        };
        let game = bw.game();
        if game.is_null() || sides.is_empty() {
            return (own, enemies);
        }
        let game = bw_dat::Game::from_ptr(game);
        for unit in bw.active_units() {
            if super::is_dying_or_erased(unit) || unit.id().is_subunit() || unit.in_transport() {
                continue;
            }
            let owner = unit.player();
            if owner >= 8 {
                continue;
            }
            let tag = array.to_unique_id(unit);
            let position = unit.position();
            let (x, y) = (i32::from(position.x), i32::from(position.y));
            let id = unit.id();
            let (reach_ground, reach_air) = reach(id);
            for &side in sides {
                if owner == side {
                    own.entry(side).or_default().insert(
                        tag,
                        Own {
                            tag,
                            x,
                            y,
                            health: unit.health(),
                            max_health: (id.hitpoints() + id.shields()).max(1),
                            idle: super::is_idle(unit),
                            air: unit.is_air(),
                            mobile: can_be_sent(unit),
                            hits_ground: reach_ground.is_some(),
                            hits_air: reach_air.is_some(),
                        },
                    );
                } else if !game.allied(side, owner) {
                    let chased = !id.is_building()
                        && ![kind::LARVA, kind::EGG, kind::COCOON, kind::LURKER_EGG].contains(&id);
                    enemies.entry(side).or_default().push(Enemy {
                        tag,
                        x,
                        y,
                        air: unit.is_air(),
                        seen: unit.is_visible_to(side) && !unit.is_invisible_hidden_to(side),
                        chased,
                        reach_ground,
                        reach_air,
                    });
                }
            }
        }
    }
    (own, enemies)
}

/// The commands that carry out `action`, as its player gives them: a selection of up to a
/// selection's worth of its units, then the order, for each such selection.
pub unsafe fn commands(bw: &BwScr, action: &Action) -> Vec<Vec<u8>> {
    unsafe {
        let order = match action.act {
            Act::Order(order) => order_command(bw, order),
            Act::MoveAndHold(x, y) => Some(targeted_order(order::MOVE, x, y, 0)),
        };
        let Some(order) = order else {
            return Vec::new();
        };
        let mut out = Vec::new();
        for chunk in action.units.chunks(SELECTION_SLOTS) {
            out.push(select_command(chunk));
            out.push(order.clone());
            if matches!(action.act, Act::MoveAndHold(..)) {
                out.push(vec![HOLD_POSITION, 1]);
            }
        }
        out
    }
}

/// The game command of `order`, or `None` for a gather with nothing left to gather from.
unsafe fn order_command(bw: &BwScr, order: GroupOrder) -> Option<Vec<u8>> {
    unsafe {
        Some(match order {
            GroupOrder::Move(x, y) => targeted_order(order::MOVE, x, y, 0),
            GroupOrder::AttackMove(x, y) => targeted_order(order::ATTACK_MOVE, x, y, 0),
            GroupOrder::Patrol(x, y) => targeted_order(order::PATROL, x, y, 0),
            GroupOrder::Hold => vec![HOLD_POSITION, 0],
            GroupOrder::Stop => vec![STOP, 0],
            GroupOrder::Attack(tag, x, y) => match alive(bw, tag) {
                Some(target) => {
                    let position = target.position();
                    targeted_order(order::ATTACK, position.x, position.y, tag)
                }
                None => targeted_order(order::ATTACK_MOVE, x, y, 0),
            },
            GroupOrder::Gather(x, y) => {
                let (tag, at) = resource_at(bw, x, y)?;
                targeted_order(order::HARVEST, at.0, at.1, tag)
            }
        })
    }
}

/// The extended targeted order command: `{ u8 id, u16 x, u16 y, u32 target tag, u16 fog unit id,
/// u8 order, u8 queued }`, `target` 0 for none.
fn targeted_order(order: bw_dat::OrderId, x: i16, y: i16, target: u32) -> Vec<u8> {
    let mut command = vec![id::TARGETED_ORDER_EXTENDED];
    command.extend_from_slice(&x.to_le_bytes());
    command.extend_from_slice(&y.to_le_bytes());
    command.extend_from_slice(&target.to_le_bytes());
    command.extend_from_slice(&NO_FOG_UNIT.to_le_bytes());
    command.push(order.0);
    command.push(0);
    command
}

/// The unit tagged `tag`, while it lives.
unsafe fn alive(bw: &BwScr, tag: u32) -> Option<Unit> {
    unsafe {
        bw.unit_array()?
            .get_by_unique_id(tag)
            .filter(|x| !super::is_dying_or_erased(*x))
    }
}

/// The mineral field or gas building standing at `(x, y)`, give or take a tile: its tag and place.
unsafe fn resource_at(bw: &BwScr, x: i16, y: i16) -> Option<(u32, (i16, i16))> {
    use bw_dat::unit as kind;
    unsafe {
        let array = bw.unit_array()?;
        bw.active_units()
            .filter(|unit| {
                let id = unit.id();
                (id.is_resource_container() && !matches!(id, kind::VESPENE_GEYSER))
                    || matches!(id, kind::REFINERY | kind::EXTRACTOR | kind::ASSIMILATOR)
            })
            .filter(|unit| !super::is_dying_or_erased(*unit))
            .map(|unit| {
                let position = unit.position();
                let distance = (i32::from(position.x) - i32::from(x)).abs()
                    + (i32::from(position.y) - i32::from(y)).abs();
                (distance, array.to_unique_id(unit), (position.x, position.y))
            })
            .filter(|x| x.0 <= 32)
            .min()
            .map(|(_, tag, at)| (tag, at))
    }
}

/// Runs what the rules decide at frame `frame` through `run`, as the game player each is given as
/// and its bytes, the side's selection put back after its orders. Returns whether anything ran.
pub unsafe fn drive(
    bw: &BwScr,
    rules: &mut Rules,
    frame: u32,
    run: &mut dyn FnMut(u8, &[u8]),
) -> bool {
    unsafe {
        if rules.is_empty() || frame < rules.next_frame {
            return false;
        }
        let players = rules.players();
        let (own, enemies) = look(bw, &players);
        let actions = rules.decide(frame, &own, &enemies);
        if actions.is_empty() {
            return false;
        }
        let Some(array) = bw.unit_array() else {
            return false;
        };
        for player in players {
            let mine: Vec<&Action> = actions.iter().filter(|x| x.player == player).collect();
            if mine.is_empty() {
                continue;
            }
            let selected: Vec<u32> = bw
                .simulated_selection_of(usize::from(player))
                .into_iter()
                .filter_map(|x| Unit::from_ptr(x.unit()))
                .map(|x| array.to_unique_id(x))
                .collect();
            for action in mine {
                for command in commands(bw, action) {
                    run(player, &command);
                }
            }
            if !selected.is_empty() {
                run(player, &select_command(&selected));
            }
        }
        true
    }
}

/// Decides what the rules do at frame `frame` without giving it, for a run that plays back the
/// commands they gave: keeps their state where the run that gave them had it.
pub unsafe fn follow(bw: &BwScr, rules: &mut Rules, frame: u32) {
    unsafe {
        if rules.is_empty() || frame < rules.next_frame {
            return;
        }
        let (own, enemies) = look(bw, &rules.players());
        rules.decide(frame, &own, &enemies);
    }
}

#[cfg(test)]
mod test {
    use super::*;

    const SIDE: u8 = 1;

    fn group(orders: Vec<(u32, GroupOrder)>) -> Group {
        Group {
            units: vec![1, 2, 3],
            orders,
            fight_back: false,
            retreat: None,
            chase: None,
            repeat_every: None,
        }
    }

    fn own(tag: u32, x: i32, y: i32) -> Own {
        Own {
            tag,
            x,
            y,
            health: 100 * 256,
            max_health: 100 * 256,
            idle: true,
            air: false,
            mobile: true,
            hits_ground: true,
            hits_air: false,
        }
    }

    fn enemy(tag: u32, x: i32, y: i32) -> Enemy {
        Enemy {
            tag,
            x,
            y,
            air: false,
            seen: true,
            chased: true,
            reach_ground: Some(32 * 4),
            reach_air: None,
        }
    }

    struct World {
        own: BTreeMap<u8, BTreeMap<u32, Own>>,
        enemies: BTreeMap<u8, Vec<Enemy>>,
    }

    impl World {
        fn new(units: &[Own], enemies: &[Enemy]) -> World {
            World {
                own: [(SIDE, units.iter().map(|x| (x.tag, *x)).collect())].into(),
                enemies: [(SIDE, enemies.to_vec())].into(),
            }
        }

        fn unit(&mut self, tag: u32) -> &mut Own {
            self.own.get_mut(&SIDE).unwrap().get_mut(&tag).unwrap()
        }
    }

    fn rules(groups: Vec<Group>) -> Rules {
        Rules::new(&[Arc::new(Side {
            player: SIDE,
            groups,
        })])
    }

    fn acts(actions: &[Action]) -> Vec<(Act, Vec<u32>)> {
        actions.iter().map(|x| (x.act, x.units.clone())).collect()
    }

    fn three() -> Vec<Own> {
        vec![own(1, 100, 100), own(2, 120, 100), own(3, 140, 100)]
    }

    #[test]
    fn an_order_is_given_on_its_frame_and_only_once() {
        let mut rules = rules(vec![group(vec![(10, GroupOrder::Move(500, 600))])]);
        let world = World::new(&three(), &[]);
        for frame in 0..10 {
            assert!(rules.decide(frame, &world.own, &world.enemies).is_empty());
        }
        assert_eq!(
            acts(&rules.decide(10, &world.own, &world.enemies)),
            [(Act::Order(GroupOrder::Move(500, 600)), vec![1, 2, 3])]
        );
        // The same frame again, as a paused game decides it, gives nothing more.
        assert!(rules.decide(10, &world.own, &world.enemies).is_empty());
        assert!(rules.decide(11, &world.own, &world.enemies).is_empty());
        assert_eq!(rules.counts().orders, 1);
    }

    #[test]
    fn frames_skipped_are_decided_with_the_next() {
        let mut rules = rules(vec![group(vec![(10, GroupOrder::Hold)])]);
        let world = World::new(&three(), &[]);
        rules.decide(5, &world.own, &world.enemies);
        assert_eq!(
            acts(&rules.decide(12, &world.own, &world.enemies)),
            [(Act::Order(GroupOrder::Hold), vec![1, 2, 3])]
        );
    }

    #[test]
    fn repeats_start_the_orders_over_every_round() {
        let mut g = group(vec![
            (0, GroupOrder::AttackMove(1, 1)),
            (30, GroupOrder::Move(2, 2)),
        ]);
        g.repeat_every = Some(100);
        let mut given = Vec::new();
        let mut rules = rules(vec![g.clone()]);
        let world = World::new(&three(), &[]);
        for frame in 0..=330 {
            for action in rules.decide(frame, &world.own, &world.enemies) {
                given.push((frame, action.act));
            }
        }
        let expected: Vec<(u32, Act)> = [0, 100, 200, 300]
            .iter()
            .flat_map(|&round| {
                [
                    (round, Act::Order(GroupOrder::AttackMove(1, 1))),
                    (round + 30, Act::Order(GroupOrder::Move(2, 2))),
                ]
            })
            .collect();
        assert_eq!(given, expected);
        assert_eq!(rules.counts().orders, 8);
        assert_eq!(rules.counts().repeats, 6);
        // The order a group is on: the last given, the previous round's before a round's first.
        assert_eq!(g.current(29), Some(0));
        assert_eq!(g.current(130), Some(1));
        g.orders[0].0 = 10;
        assert_eq!(g.current(5), None);
        assert_eq!(g.current(105), Some(1));
        assert_eq!(g.due(95, 112), Some(0));
    }

    #[test]
    fn a_unit_hit_brings_the_group_to_fight_back_then_back_to_its_order() {
        let mut g = group(vec![(0, GroupOrder::Move(900, 100))]);
        g.fight_back = true;
        let mut rules = rules(vec![g]);
        let mut world = World::new(&three(), &[enemy(50, 200, 100)]);
        rules.decide(0, &world.own, &world.enemies);
        for frame in 1..=8 {
            rules.decide(frame, &world.own, &world.enemies);
        }
        // Hit between two looks.
        world.unit(1).health -= 10 * 256;
        for frame in 9..16 {
            assert!(rules.decide(frame, &world.own, &world.enemies).is_empty());
        }
        assert_eq!(
            acts(&rules.decide(16, &world.own, &world.enemies)),
            [(Act::Order(GroupOrder::Attack(50, 200, 100)), vec![1, 2, 3])]
        );
        assert_eq!(rules.counts().fought_back, 3);
        for tag in 1..=3 {
            world.unit(tag).idle = false;
        }
        // The enemy dies: back to the order.
        world.enemies.get_mut(&SIDE).unwrap().clear();
        for frame in 17..24 {
            assert!(rules.decide(frame, &world.own, &world.enemies).is_empty());
        }
        assert_eq!(
            acts(&rules.decide(24, &world.own, &world.enemies)),
            [(Act::Order(GroupOrder::Move(900, 100)), vec![1, 2, 3])]
        );
        assert_eq!(rules.counts().returned, 3);
    }

    #[test]
    fn nothing_fights_back_what_it_cannot_attack_or_without_the_reaction() {
        let mut g = group(Vec::new());
        g.fight_back = true;
        let mut flyer = enemy(50, 200, 100);
        flyer.air = true;
        let mut rules_on = rules(vec![g.clone()]);
        let mut world = World::new(&three(), &[flyer]);
        rules_on.decide(0, &world.own, &world.enemies);
        world.unit(1).health -= 256;
        assert!(rules_on.decide(8, &world.own, &world.enemies).is_empty());
        // Off: a ground enemy that hit them is left to the game.
        g.fight_back = false;
        let mut rules_off = rules(vec![g]);
        let mut world = World::new(&three(), &[enemy(50, 200, 100)]);
        rules_off.decide(0, &world.own, &world.enemies);
        world.unit(1).health -= 256;
        assert!(rules_off.decide(8, &world.own, &world.enemies).is_empty());
        // Too far to have hit them.
        let mut g = group(Vec::new());
        g.fight_back = true;
        let mut rules_far = rules(vec![g]);
        let mut world = World::new(&three(), &[enemy(50, 900, 100)]);
        rules_far.decide(0, &world.own, &world.enemies);
        world.unit(1).health -= 256;
        assert!(rules_far.decide(8, &world.own, &world.enemies).is_empty());
    }

    #[test]
    fn a_unit_low_on_health_retreats_and_stays_out_of_the_orders() {
        let mut g = group(vec![(16, GroupOrder::AttackMove(900, 900))]);
        g.retreat = Some((30, 10, 20));
        let mut rules = rules(vec![g]);
        let mut world = World::new(&three(), &[]);
        world.unit(2).health = 29 * 256;
        assert_eq!(
            acts(&rules.decide(0, &world.own, &world.enemies)),
            [(Act::Order(GroupOrder::Move(10, 20)), vec![2])]
        );
        for frame in 1..16 {
            assert!(rules.decide(frame, &world.own, &world.enemies).is_empty());
        }
        // Healed or not, it stays at the point.
        world.unit(2).health = 100 * 256;
        assert_eq!(
            acts(&rules.decide(16, &world.own, &world.enemies)),
            [(Act::Order(GroupOrder::AttackMove(900, 900)), vec![1, 3])]
        );
        assert_eq!(rules.counts().retreated, 1);
    }

    #[test]
    fn a_chase_goes_after_enemies_in_range_and_gives_up_beyond_twice_it() {
        let mut g = group(vec![(0, GroupOrder::Hold)]);
        g.chase = Some(32 * 6);
        let mut rules = rules(vec![g]);
        let units = [own(1, 100, 100)];
        let mut world = World::new(&units, &[enemy(50, 100 + 32 * 7, 100)]);
        world.own.get_mut(&SIDE).unwrap().retain(|x, _| *x == 1);
        rules.decide(0, &world.own, &world.enemies);
        // Out of range: nothing.
        assert!(rules.decide(8, &world.own, &world.enemies).is_empty());
        world.enemies.get_mut(&SIDE).unwrap()[0].x = 100 + 32 * 5;
        assert_eq!(
            acts(&rules.decide(16, &world.own, &world.enemies)),
            [(
                Act::Order(GroupOrder::Attack(50, 100 + 32 * 5, 100)),
                vec![1]
            )]
        );
        world.unit(1).idle = false;
        world.unit(1).x = 200;
        // Within twice the range: it keeps after it.
        world.enemies.get_mut(&SIDE).unwrap()[0].x = 200 + 32 * 11;
        assert!(rules.decide(24, &world.own, &world.enemies).is_empty());
        // Beyond: it gives up and holds again where it started.
        world.enemies.get_mut(&SIDE).unwrap()[0].x = 200 + 32 * 13;
        assert_eq!(
            acts(&rules.decide(32, &world.own, &world.enemies)),
            [(Act::MoveAndHold(100, 100), vec![1])]
        );
        assert_eq!(rules.counts().chased, 1);
        assert_eq!(rules.counts().gave_up, 1);
    }

    #[test]
    fn a_chase_leaves_buildings_and_what_it_cannot_see() {
        let mut g = group(Vec::new());
        g.chase = Some(32 * 6);
        let mut rules = rules(vec![g]);
        let mut building = enemy(50, 150, 100);
        building.chased = false;
        let mut hidden = enemy(51, 160, 100);
        hidden.seen = false;
        let world = World::new(&three(), &[building, hidden]);
        assert!(rules.decide(0, &world.own, &world.enemies).is_empty());
    }

    #[test]
    fn a_side_released_decides_nothing_more() {
        let mut rules = rules(vec![group(vec![(4, GroupOrder::Stop)])]);
        let world = World::new(&three(), &[]);
        rules.release(SIDE);
        assert!(rules.decide(4, &world.own, &world.enemies).is_empty());
    }

    #[test]
    fn deciding_again_from_a_kept_state_decides_the_same() {
        let mut g = group(vec![(0, GroupOrder::Move(900, 100))]);
        g.fight_back = true;
        g.chase = Some(32 * 3);
        g.retreat = Some((50, 0, 0));
        g.repeat_every = Some(40);
        let mut rules = rules(vec![g]);
        let mut world = World::new(&three(), &[enemy(50, 200, 100)]);
        let mut kept = None;
        let mut first = Vec::new();
        for frame in 0..100 {
            if frame == 37 {
                kept = Some((rules.clone(), world.own.clone()));
            }
            if frame % 10 == 3 {
                world.unit(frame % 3 + 1).health -= 7 * 256;
            }
            if frame >= 37 {
                first.push(acts(&rules.decide(frame, &world.own, &world.enemies)));
            } else {
                rules.decide(frame, &world.own, &world.enemies);
            }
        }
        let (mut again, own) = kept.unwrap();
        world.own = own;
        let mut second = Vec::new();
        for frame in 37..100 {
            if frame % 10 == 3 {
                world.unit(frame % 3 + 1).health -= 7 * 256;
            }
            second.push(acts(&again.decide(frame, &world.own, &world.enemies)));
        }
        assert_eq!(first, second);
        assert_eq!(again, rules);
    }

    #[test]
    fn units_gone_drop_out_of_what_a_group_keeps() {
        let mut g = group(Vec::new());
        g.retreat = Some((50, 0, 0));
        let mut rules = rules(vec![g]);
        let mut world = World::new(&three(), &[]);
        world.unit(1).health = 10 * 256;
        rules.decide(0, &world.own, &world.enemies);
        world.own.get_mut(&SIDE).unwrap().remove(&1);
        rules.decide(8, &world.own, &world.enemies);
        assert!(rules.sides[0].groups[0].retreated.is_empty());
        assert!(!rules.sides[0].groups[0].health.contains_key(&1));
    }
}
