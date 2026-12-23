//! Playing back, in a run of a scenario, commands some of its players gave elsewhere: those of a
//! replay's players after the moment the scenario was taken from it (see [`super::practice`]), and
//! the orders the author recorded for a computer player in the builder (see [`super::session`]).
//!
//! Each set of commands is a [`Script`]. A command names units by the tags they had where it was
//! given, so each tag it names comes with what the unit was there as the command ran: its owner,
//! type and place ([`ReplayUnit`]). The game a run plays in has other tags, and the units made
//! after the start come out in another order, so a command is played back with each tag it names
//! swapped for the unit standing in for that one (see [`Driver`]): the unit there is for one there
//! was at the script's start, and otherwise the nearest unit of the same owner and type to where
//! the named one was, within [`MATCH_DISTANCE`], that stands in for no other. A unit once found
//! keeps standing in while it lives. A command naming only units nothing stands in for is dropped.
//!
//! Before a player's first command is played back, their control groups and selection are made
//! what they were at the start, by commands of their own, since the commands after it recall
//! groups and act on the selection made before it.
//!
//! A recorded side's orders don't adapt to how the run goes, so where one no longer makes sense the
//! side's units are sent on as an attack-move to where it was sending them: an order aimed at an
//! enemy unit nothing stands in for any more goes to where that unit was as it was recorded, and a
//! unit an order sent somewhere that sits idle for [`STUCK_FRAMES`] more than [`ARRIVED`] from it is
//! sent there once more. Once the recording has played to its end, the side's idle units do what
//! its [`Then`] says, checked every [`THEN_INTERVAL`] frames, units made since included. A side
//! played from a replay hands over to its `Then` sooner, once the run has drifted too far from the
//! replay's for its commands to make sense (see [`Following`]): from that frame on none of the
//! replay's commands are played back for any of its units. Every command that sends them is given
//! as the side, and kept with the run like the rest, so the run plays back the same.
//!
//! What a playback decides reads the world as the run has it as the side's commands run, so a run
//! played back from the commands it kept can follow its playback along, each command the playback
//! gives taken from those kept rather than given again (see [`FrameCommands`]): the playback then
//! stands at every frame where it stood as the run was made, and a run tried on from any frame
//! carries on from there exactly.

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::sync::Arc;

use bw_dat::order;

use super::orders::SELECTION_SLOTS;
use crate::bw::Bw;
use crate::bw::commands::id;
use crate::bw::unit::Unit;
use crate::bw_scr::BwScr;
use crate::sandbox_scenario::{ReplayPlayerState, ReplayUnit};

/// How far, in map pixels, the unit standing in for one a command named is looked for from where
/// the named one stood.
const MATCH_DISTANCE: i32 = 32 * 24;
/// The owner a [`ReplayUnit`] has when it is none of the scenario's players'.
pub(super) const NO_OWNER: u8 = 255;
/// The game player id of the map's neutral units.
const NEUTRAL: u8 = 11;
/// How long a unit an order sent somewhere sits idle short of it before it is sent there again: a
/// second of game time.
const STUCK_FRAMES: u32 = 24;
/// How near, in map pixels, a unit has to be to where an order sent it to have got there: three
/// tiles.
const ARRIVED: i32 = 32 * 3;
/// How many frames apart idle units are looked for.
const STUCK_INTERVAL: u32 = 8;
const THEN_INTERVAL: u32 = 24;
/// How far back the commands a side's drift is judged by go: 10 seconds of game time.
const DRIFT_WINDOW: u32 = 238;
/// The fewest commands naming units in [`DRIFT_WINDOW`] a side's drift is judged by.
const DRIFT_MIN_COMMANDS: usize = 4;
/// The fog-of-war unit type of a command that names no unit.
const NO_FOG_UNIT: u16 = 0xe4;

/// The units a game command names by their tags, as the offset of each tag in the command and
/// whether it is 4 bytes long rather than 2.
fn tag_places(command: &[u8]) -> Vec<(usize, bool)> {
    let Some(&first) = command.first() else {
        return Vec::new();
    };
    let count = || usize::from(command.get(1).copied().unwrap_or(0));
    match first {
        id::SELECT | id::SELECT_ADD | id::SELECT_REMOVE => {
            (0..count()).map(|i| (2 + i * 2, false)).collect()
        }
        id::SELECT_EXTENDED | id::SELECT_ADD_EXTENDED | id::SELECT_REMOVE_EXTENDED => {
            (0..count()).map(|i| (2 + i * 4, true)).collect()
        }
        id::RIGHT_CLICK | id::TARGETED_ORDER => vec![(5, false)],
        id::RIGHT_CLICK_EXTENDED | id::TARGETED_ORDER_EXTENDED => vec![(5, true)],
        id::UNLOAD => vec![(1, false)],
        id::UNLOAD_EXTENDED => vec![(1, true)],
        _ => Vec::new(),
    }
    .into_iter()
    .filter(|&(at, long)| command.len() >= at + if long { 4 } else { 2 })
    .collect()
}

fn read_tag(command: &[u8], (at, long): (usize, bool)) -> u32 {
    match long {
        true => u32::from_le_bytes([
            command[at],
            command[at + 1],
            command[at + 2],
            command[at + 3],
        ]),
        false => u32::from(u16::from_le_bytes([command[at], command[at + 1]])),
    }
}

/// The tags `command` names, 0 (no unit) left out.
pub fn command_tags(command: &[u8]) -> Vec<u32> {
    tag_places(command)
        .into_iter()
        .map(|place| read_tag(command, place))
        .filter(|&x| x != 0)
        .collect()
}

fn is_selection(first: u8) -> bool {
    matches!(
        first,
        id::SELECT
            | id::SELECT_ADD
            | id::SELECT_REMOVE
            | id::SELECT_EXTENDED
            | id::SELECT_ADD_EXTENDED
            | id::SELECT_REMOVE_EXTENDED
    )
}

/// Whether the game command `command` orders units rather than selecting them or setting a control
/// group.
pub(super) fn is_order(command: &[u8]) -> bool {
    command
        .first()
        .is_some_and(|&first| !is_selection(first) && first != id::HOTKEY)
}

/// `command` with each tag it names swapped for what `swap` gives for it. A selection keeps only
/// the units `swap` gives one for, and is `None` when that leaves none; a target that gets none
/// becomes no unit, the order going to the target's place; an unload of a unit that gets none is
/// `None`.
pub fn swap_tags(command: &[u8], mut swap: impl FnMut(u32) -> Option<u32>) -> Option<Vec<u8>> {
    let places = tag_places(command);
    let first = *command.first()?;
    if is_selection(first) {
        let long = places.first().is_none_or(|x| x.1);
        let tags: Vec<u32> = places
            .iter()
            .map(|&place| read_tag(command, place))
            .filter_map(&mut swap)
            .filter(|&x| long || x <= 0xffff)
            .collect();
        if tags.is_empty() {
            return None;
        }
        let mut out = vec![first, tags.len() as u8];
        for tag in tags {
            match long {
                true => out.extend_from_slice(&tag.to_le_bytes()),
                false => out.extend_from_slice(&(tag as u16).to_le_bytes()),
            }
        }
        return Some(out);
    }
    let mut out = command.to_vec();
    for (at, long) in places {
        let tag = read_tag(command, (at, long));
        let swapped = match tag {
            0 => Some(0),
            tag => swap(tag).filter(|&x| long || x <= 0xffff),
        };
        let swapped = match swapped {
            Some(x) => x,
            None if matches!(first, id::UNLOAD | id::UNLOAD_EXTENDED) => return None,
            None => 0,
        };
        match long {
            true => out[at..at + 4].copy_from_slice(&swapped.to_le_bytes()),
            false => out[at..at + 2].copy_from_slice(&(swapped as u16).to_le_bytes()),
        }
    }
    Some(out)
}

/// The target `command` names, if it is an order aimed at a unit: its tag.
pub(super) fn target_of(command: &[u8]) -> Option<u32> {
    let first = *command.first()?;
    if !matches!(
        first,
        id::RIGHT_CLICK
            | id::TARGETED_ORDER
            | id::RIGHT_CLICK_EXTENDED
            | id::TARGETED_ORDER_EXTENDED
    ) {
        return None;
    }
    let place = *tag_places(command).first()?;
    Some(read_tag(command, place)).filter(|&x| x != 0)
}

/// Where `command` sends the units it orders, if it orders them to a place rather than at a unit:
/// a right click on the ground, or a move, attack-move or patrol to a point.
fn destination(command: &[u8]) -> Option<(i16, i16)> {
    let first = *command.first()?;
    let point = || {
        Some((
            i16::from_le_bytes([*command.get(1)?, *command.get(2)?]),
            i16::from_le_bytes([*command.get(3)?, *command.get(4)?]),
        ))
    };
    match first {
        id::RIGHT_CLICK | id::RIGHT_CLICK_EXTENDED => {}
        id::TARGETED_ORDER | id::TARGETED_ORDER_EXTENDED => {
            let order_at = match first {
                id::TARGETED_ORDER => 9,
                _ => 11,
            };
            let order = bw_dat::OrderId(*command.get(order_at)?);
            if ![order::MOVE, order::ATTACK_MOVE, order::PATROL].contains(&order) {
                return None;
            }
        }
        _ => return None,
    }
    match target_of(command) {
        Some(_) => None,
        None => point(),
    }
}

/// An attack-move to `(x, y)`, in the extended form, or in the short one where `short`. Queued
/// behind the units' orders where `queued`.
fn attack_move(x: i16, y: i16, short: bool, queued: bool) -> Vec<u8> {
    let mut command = vec![match short {
        true => id::TARGETED_ORDER,
        false => id::TARGETED_ORDER_EXTENDED,
    }];
    command.extend_from_slice(&x.to_le_bytes());
    command.extend_from_slice(&y.to_le_bytes());
    match short {
        true => command.extend_from_slice(&[0, 0]),
        false => command.extend_from_slice(&[0, 0, 0, 0]),
    }
    command.extend_from_slice(&NO_FOG_UNIT.to_le_bytes());
    command.push(order::ATTACK_MOVE.0);
    command.push(u8::from(queued));
    command
}

/// `command`, an order aimed at a unit, made an attack-move to `(x, y)`, queued as it was.
fn as_attack_move(command: &[u8], (x, y): (i16, i16)) -> Option<Vec<u8>> {
    let first = *command.first()?;
    let short = matches!(first, id::RIGHT_CLICK | id::TARGETED_ORDER);
    let queued = command.last().is_some_and(|&x| x != 0);
    Some(attack_move(x, y, short, queued))
}

/// The select command of `tags`, as the game's extended selection names units.
pub(super) fn select_command(tags: &[u32]) -> Vec<u8> {
    let tags = &tags[..tags.len().min(SELECTION_SLOTS)];
    let mut command = vec![id::SELECT_EXTENDED, tags.len() as u8];
    for tag in tags {
        command.extend_from_slice(&tag.to_le_bytes());
    }
    command
}

/// A command of a [`Script`]: given at `frame` of a run as the game player `player`, naming the
/// units `units` holds what each was where it was given.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct ScriptCommand {
    pub frame: u32,
    pub player: u8,
    pub bytes: Vec<u8>,
    /// Their owners game player ids, or [`NO_OWNER`].
    pub units: Vec<ReplayUnit>,
}

/// What a recorded side's idle units do once its recording has played to its end.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub(super) enum Then {
    /// Keep their last orders and the game's own reactions.
    Stay,
    /// Attack-move to the middle of an area: its left, top, right and bottom in map pixels.
    AttackMoveTo(i32, i32, i32, i32),
    /// Attack-move to the nearest enemy unit they see, or to the nearest one anywhere.
    Hunt,
}

/// The rules a recorded side's units follow beyond its orders.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub(super) struct SideRules {
    /// The side's game player id.
    pub player: u8,
    /// How many frames its recording lasts.
    pub frames: u32,
    pub then: Then,
    /// Whether the side hands over to `then` before its recording ends, once the run has drifted
    /// too far from the one recorded for its commands to make sense (see [`Drift`]).
    pub hands_over: bool,
}

/// Commands some of a scenario's players gave elsewhere, naming units by tags of their own.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct Script {
    /// The tag of each unit there was as the script starts, with the tag of the unit standing in
    /// for it in this game.
    pub start: Vec<(u32, u32)>,
    /// What each player had selected and grouped as the script starts, by game player id.
    pub states: Vec<(u8, ReplayPlayerState)>,
    /// By frame.
    pub commands: Vec<ScriptCommand>,
    /// For a side the author recorded: what its units do beyond its orders.
    pub side: Option<SideRules>,
}

/// Where an order played back sent a unit, and how the unit is getting on.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
struct Heading {
    x: i16,
    y: i16,
    /// The frame it was first seen idle short of it.
    idle_since: Option<u32>,
    /// Whether it was sent there again already.
    retried: bool,
}

/// What becomes of a [`Heading`] as its unit is looked at.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
enum Check {
    Keep,
    /// The unit got there, or was sent there once more already and still sits short of it: what
    /// its side does with idle units takes it from here.
    Drop,
    /// The unit has sat idle short of it for [`STUCK_FRAMES`]: it is sent there once more.
    Retry,
}

impl Heading {
    fn new(x: i16, y: i16) -> Heading {
        Heading {
            x,
            y,
            idle_since: None,
            retried: false,
        }
    }

    /// Follows its unit, looked at on `frame`: idle or not, `distance` from where it was sent.
    fn check(&mut self, idle: bool, distance: i32, frame: u32) -> Check {
        if distance <= ARRIVED {
            return Check::Drop;
        }
        if !idle {
            self.idle_since = None;
            return Check::Keep;
        }
        let since = *self.idle_since.get_or_insert(frame);
        if frame - since < STUCK_FRAMES {
            return Check::Keep;
        }
        if self.retried {
            return Check::Drop;
        }
        self.retried = true;
        self.idle_since = None;
        Check::Retry
    }
}

/// `command`, an order at a unit the playback found nothing standing in for, as an attack-move to
/// where that unit was as it was recorded, if it was an enemy's: `gone` is its owner's game player
/// id and its place. An order at one's own unit or the map's is left to aim at the place.
fn at_gone_enemy(command: &ScriptCommand, gone: Option<(u8, i16, i16)>) -> Option<Vec<u8>> {
    let (owner, x, y) = gone?;
    let enemy = owner < 8 && owner != command.player;
    match enemy {
        true => as_attack_move(&command.bytes, (x, y)),
        false => None,
    }
}

/// How far a run has drifted from the one a side's commands were given in, by how many of the
/// commands naming units it played back lately named only units nothing stands in for: once more
/// than half of those of the last [`DRIFT_WINDOW`] frames did, at least [`DRIFT_MIN_COMMANDS`] of
/// them, the side's commands no longer make sense and it hands over to its [`Then`].
#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct Drift {
    /// The frame of each command lately played back, and whether it was dropped.
    recent: VecDeque<(u32, bool)>,
}

impl Drift {
    /// Notes a command played back at `frame`, `dropped` or not. Returns whether the side has
    /// drifted.
    fn note(&mut self, frame: u32, dropped: bool) -> bool {
        self.recent.push_back((frame, dropped));
        while self
            .recent
            .front()
            .is_some_and(|&(at, _)| at + DRIFT_WINDOW <= frame)
        {
            self.recent.pop_front();
        }
        let dropped = self.recent.iter().filter(|x| x.1).count();
        self.recent.len() >= DRIFT_MIN_COMMANDS && dropped * 2 > self.recent.len()
    }

    /// How many of the commands lately played back were dropped, of how many.
    fn tally(&self) -> (usize, usize) {
        let dropped = self.recent.iter().filter(|x| x.1).count();
        (dropped, self.recent.len())
    }
}

/// Whether a side that hands over once the run drifts still follows its commands: it does until
/// the frame a command played back finds it drifted (see [`Drift`]), and from then on follows
/// none of them, its [`Then`] taking every unit of it over. Decided by the commands played back
/// alone, as the run's simulation has them, so a run from the same start given the same commands
/// hands over on the same frame, and a copy kept at a frame carries on as the run did.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct Following {
    drift: Drift,
    /// The frame the side handed over on.
    handed_over: Option<u32>,
}

impl Following {
    /// Whether the side still follows its commands.
    fn follows(&self) -> bool {
        self.handed_over.is_none()
    }

    /// Notes a command naming units played back at `frame`, `dropped` or not. Returns whether this
    /// hands the side over, which happens once.
    fn note(&mut self, frame: u32, dropped: bool) -> bool {
        if !self.follows() {
            return false;
        }
        if !self.drift.note(frame, dropped) {
            return false;
        }
        self.handed_over = Some(frame);
        true
    }
}

/// Plays back one [`Script`] in a run.
#[derive(Clone, Debug)]
struct Track {
    script: Arc<Script>,
    /// How many of the script's commands the run has gone past.
    cursor: usize,
    /// Whether the units standing in for those of the start have been found.
    primed: bool,
    /// Whether finding them also makes the players' groups and selection what they were.
    prime_selection: bool,
    /// The tag of the unit standing in for each of the script's, by the script's tag.
    stand_ins: HashMap<u32, u32>,
    /// The players whose commands are no longer played back.
    released: Vec<u8>,
    /// For a recorded side: where its orders sent its units, by the units' tags.
    headings: BTreeMap<u32, Heading>,
    /// For a side that hands over once the run drifts: whether it still follows its commands.
    following: Following,
    counts: Counts,
}

/// The commands a run kept for one of its frames, as a run played back from them follows its
/// playback of other players' commands along. The kept commands of the players the playback gives
/// commands for are those it gave as the run was made, after the ones the person gave that frame
/// and before the rest, so the kept commands run in their order: first the person's
/// ([`FrameCommands::before_playback`]), then each the playback gives, as it gives it, taken from
/// the kept ones ([`FrameCommands::take`]), then what is left ([`FrameCommands::rest`]). The world
/// runs exactly the commands kept whatever the playback gives: one it gives that isn't the next
/// kept, or kept ones of its players it doesn't give, mean it no longer stands where it stood as
/// the run was made ([`FrameCommands::lost`]).
#[derive(Debug)]
pub(super) struct FrameCommands {
    /// Each kept command's game player and bytes, in order.
    kept: Vec<(u8, Vec<u8>)>,
    /// The game players the playback gives commands for.
    driven: Vec<u8>,
    /// How many of `kept` have been given out to run.
    next: usize,
    /// Whether the playback gave a command other than the next kept one.
    strayed: bool,
}

impl FrameCommands {
    pub(super) fn new(kept: Vec<(u8, Vec<u8>)>, driven: Vec<u8>) -> FrameCommands {
        FrameCommands {
            kept,
            driven,
            next: 0,
            strayed: false,
        }
    }

    /// The indexes of the kept commands to run before the playback gives its own: those before the
    /// first of a player it gives commands for.
    pub(super) fn before_playback(&mut self) -> std::ops::Range<usize> {
        let from = self.next;
        while self
            .kept
            .get(self.next)
            .is_some_and(|x| !self.driven.contains(&x.0))
        {
            self.next += 1;
        }
        from..self.next
    }

    /// The index of the kept command to run for one the playback gives as `player`: the next kept
    /// one, if it is the same, otherwise none.
    pub(super) fn take(&mut self, player: u8, bytes: &[u8]) -> Option<usize> {
        if self.strayed {
            return None;
        }
        match self.kept.get(self.next) {
            Some((kept_player, kept)) if *kept_player == player && kept == bytes => {
                self.next += 1;
                Some(self.next - 1)
            }
            _ => {
                self.strayed = true;
                None
            }
        }
    }

    /// The indexes of the kept commands left to run once the playback has given its own.
    pub(super) fn rest(&mut self) -> std::ops::Range<usize> {
        let from = self.next;
        self.next = self.kept.len();
        from..self.next
    }

    /// Whether the playback no longer stands where it stood as the run was made: it gave a command
    /// other than the next kept one, or left kept ones of its players to [`FrameCommands::rest`].
    pub(super) fn lost(&self, rest: std::ops::Range<usize>) -> bool {
        self.strayed || self.kept[rest].iter().any(|x| self.driven.contains(&x.0))
    }
}

/// What a playback did, for the log and the tooling.
#[derive(Copy, Clone, Debug, Default, PartialEq, Eq)]
pub struct Counts {
    pub played: u32,
    /// Commands left out for naming only units nothing stands in for.
    pub dropped: u32,
    /// Units given a stand-in by where they stood.
    pub found_by_place: u32,
    /// Orders at an enemy unit nothing stands in for, given as attack-moves to where it was.
    pub converted: u32,
    /// Units sent again to where an order sent them, as they sat idle short of it.
    pub retried: u32,
    /// Units sent on by what their side does once its recording has ended.
    pub sent_on: u32,
}

/// Plays back [`Script`]s in a run from the scenario's start.
#[derive(Clone, Debug, Default)]
pub(super) struct Driver {
    tracks: Vec<Track>,
}

impl Driver {
    /// Plays back `scripts` from the start of a run.
    pub(super) fn new(scripts: Vec<Arc<Script>>) -> Driver {
        Driver {
            tracks: scripts
                .into_iter()
                .map(|x| Track::new(x, 0, true))
                .collect(),
        }
    }

    /// Plays back `scripts` from frame `frame` of a run on, its commands before it left out: the
    /// players' groups and selection are left as the run has them.
    pub(super) fn resumed_from(scripts: Vec<Arc<Script>>, frame: u32) -> Driver {
        Driver {
            tracks: scripts
                .into_iter()
                .map(|script| {
                    let cursor = script.commands.partition_point(|x| x.frame < frame);
                    Track::new(script, cursor, false)
                })
                .collect(),
        }
    }

    /// Stops playing back the commands of the game player `player`, and anything its rules would
    /// give it.
    pub(super) fn release(&mut self, player: u8) {
        self.tracks
            .retain(|track| track.script.side.is_none_or(|x| x.player != player));
        for track in &mut self.tracks {
            if !track.released.contains(&player) {
                track.released.push(player);
            }
        }
    }

    /// Gives what is due at frame `frame` of the run through `run`, as the game player each is
    /// given as and its bytes: the commands of that frame, the tags they name swapped for those of
    /// the units standing in for them, and what a recorded side's rules send its units to. `run`
    /// runs each at once, as what a recorded side's units were sent to is read after it has.
    /// Returns the game players of the sides that handed over to their `Then` on this frame, the
    /// run having drifted too far from the replay's.
    pub(super) unsafe fn drive(
        &mut self,
        bw: &BwScr,
        frame: u32,
        run: &mut dyn FnMut(u8, &[u8]),
    ) -> Vec<u8> {
        let mut handed_over = Vec::new();
        for track in &mut self.tracks {
            if unsafe { track.drive(bw, frame, run) }
                && let Some(side) = track.script.side
            {
                handed_over.push(side.player);
            }
        }
        handed_over
    }

    /// The game players whose commands it plays back, as their sides.
    pub(super) fn side_players(&self) -> Vec<u8> {
        self.tracks
            .iter()
            .filter_map(|x| x.script.side.map(|x| x.player))
            .collect()
    }

    /// The sides that handed over to their `Then` before their commands ran out: each one's game
    /// player and the frame it did.
    pub(super) fn handed_over(&self) -> Vec<(u8, u32)> {
        self.tracks
            .iter()
            .filter_map(|x| Some((x.script.side?.player, x.following.handed_over?)))
            .collect()
    }

    /// What the playback did.
    pub(super) fn counts(&self) -> Counts {
        let sum = |f: fn(&Counts) -> u32| self.tracks.iter().map(|x| f(&x.counts)).sum::<u32>();
        Counts {
            played: sum(|x| x.played),
            dropped: sum(|x| x.dropped),
            found_by_place: sum(|x| x.found_by_place),
            converted: sum(|x| x.converted),
            retried: sum(|x| x.retried),
            sent_on: sum(|x| x.sent_on),
        }
    }

    /// What the playback did, for the log.
    pub(super) fn summary(&self) -> String {
        let counts = self.counts();
        let handed_over: String = self
            .handed_over()
            .into_iter()
            .map(|(player, frame)| format!(", player {player} handed over at frame {frame}"))
            .collect();
        format!(
            "{} commands played back, {} dropped, {} units found by place, {} orders at units \
             gone made attack-moves, {} units sent on again, {} sent on after their \
             recording{handed_over}",
            counts.played,
            counts.dropped,
            counts.found_by_place,
            counts.converted,
            counts.retried,
            counts.sent_on,
        )
    }
}

impl Track {
    fn new(script: Arc<Script>, cursor: usize, prime_selection: bool) -> Track {
        Track {
            script,
            cursor,
            primed: false,
            prime_selection,
            stand_ins: HashMap::new(),
            released: Vec::new(),
            headings: BTreeMap::new(),
            following: Following::default(),
            counts: Counts::default(),
        }
    }

    /// Gives what is due at frame `frame` through `run` (see [`Driver::drive`]). Returns whether
    /// the side handed over to its `Then` on this frame.
    unsafe fn drive(&mut self, bw: &BwScr, frame: u32, run: &mut dyn FnMut(u8, &[u8])) -> bool {
        unsafe {
            let script = self.script.clone();
            if !self.primed {
                self.primed = true;
                self.prime(bw, run);
            }
            let mut handed_over = false;
            while let Some(command) = script.commands.get(self.cursor) {
                if command.frame > frame || !self.following.follows() {
                    break;
                }
                self.cursor += 1;
                if self.released.contains(&command.player) {
                    continue;
                }
                let swapped = self.swap(bw, command);
                match &swapped {
                    Some(bytes) => {
                        self.counts.played += 1;
                        run(command.player, bytes);
                        if script.side.is_some() && is_order(bytes) {
                            self.note_heading(bw, command.player, bytes);
                        }
                    }
                    None => self.counts.dropped += 1,
                }
                if let Some(rules) = script.side.filter(|x| x.hands_over)
                    && !tag_places(&command.bytes).is_empty()
                    && self.following.note(frame, swapped.is_none())
                {
                    let (dropped, of) = self.following.drift.tally();
                    info!(
                        "Sandbox playback: player {} hands over to {:?} at frame {frame}, \
                         {dropped} of its last {of} commands naming units dropped",
                        rules.player, rules.then,
                    );
                    handed_over = true;
                }
            }
            if let Some(rules) = script.side {
                if frame.is_multiple_of(STUCK_INTERVAL) {
                    self.send_on_stuck(bw, rules.player, frame, run);
                }
                let ended = frame >= rules.frames || !self.following.follows();
                if ended && frame.is_multiple_of(THEN_INTERVAL) {
                    self.follow_then(bw, rules, run);
                }
            }
            handed_over
        }
    }

    /// Finds the units standing in for those of the start, and, where it is to, makes the players'
    /// groups and selection what they were.
    unsafe fn prime(&mut self, bw: &BwScr, run: &mut dyn FnMut(u8, &[u8])) {
        unsafe {
            for &(tag, stand_in) in &self.script.start {
                if alive(bw, stand_in).is_some() {
                    self.stand_ins.insert(tag, stand_in);
                }
            }
            if !self.prime_selection {
                return;
            }
            let script = self.script.clone();
            for (player, state) in &script.states {
                if self.released.contains(player) {
                    continue;
                }
                let known = |tags: &[u32]| -> Vec<u32> {
                    tags.iter()
                        .filter_map(|x| self.stand_ins.get(x).copied())
                        .collect()
                };
                for (group, tags) in &state.groups {
                    let tags = known(tags);
                    if !tags.is_empty() {
                        run(*player, &select_command(&tags));
                        run(*player, &[id::HOTKEY, 0, *group]);
                    }
                }
                let selection = known(&state.selection);
                if !selection.is_empty() {
                    run(*player, &select_command(&selection));
                }
            }
        }
    }

    /// `command` with the tags it names swapped for those of the units standing in for them. For a
    /// recorded side, an order aimed at an enemy unit nothing stands in for becomes an attack-move
    /// to where that unit was.
    unsafe fn swap(&mut self, bw: &BwScr, command: &ScriptCommand) -> Option<Vec<u8>> {
        unsafe {
            let array = bw.unit_array()?;
            let units = &command.units;
            let mut gone_target = None;
            let target = target_of(&command.bytes);
            let swapped = swap_tags(&command.bytes, |tag| {
                if let Some(&stand_in) = self.stand_ins.get(&tag)
                    && alive(bw, stand_in).is_some()
                {
                    return Some(stand_in);
                }
                let &ReplayUnit(_, owner, unit_type, x, y) = units.iter().find(|x| x.0 == tag)?;
                let owner = match owner {
                    NO_OWNER => NEUTRAL,
                    owner => owner,
                };
                let taken: HashSet<u32> = self
                    .stand_ins
                    .values()
                    .copied()
                    .filter(|&x| alive(bw, x).is_some())
                    .collect();
                let found = bw
                    .active_units()
                    .filter(|unit| {
                        unit.player() == owner
                            && unit.id().0 == unit_type
                            && !super::is_dying_or_erased(*unit)
                    })
                    .map(|unit| {
                        let position = unit.position();
                        let distance = (i32::from(position.x) - i32::from(x)).abs()
                            + (i32::from(position.y) - i32::from(y)).abs();
                        (distance, array.to_unique_id(unit))
                    })
                    .filter(|&(distance, tag)| distance <= MATCH_DISTANCE && !taken.contains(&tag))
                    .min_by_key(|x| x.0);
                match found {
                    Some((_, found)) => {
                        self.stand_ins.insert(tag, found);
                        self.counts.found_by_place += 1;
                        Some(found)
                    }
                    None => {
                        if Some(tag) == target {
                            gone_target = Some((owner, x, y));
                        }
                        None
                    }
                }
            })?;
            if self.script.side.is_some()
                && let Some(converted) = at_gone_enemy(command, gone_target)
            {
                self.counts.converted += 1;
                return Some(converted);
            }
            Some(swapped)
        }
    }

    /// Notes where `command`, an order just given as `player`, sends the units it ordered: those
    /// `player` has selected.
    unsafe fn note_heading(&mut self, bw: &BwScr, player: u8, command: &[u8]) {
        unsafe {
            let Some(array) = bw.unit_array() else {
                return;
            };
            let destination = destination(command);
            for selected in bw.simulated_selection_of(usize::from(player)) {
                let Some(unit) = Unit::from_ptr(selected.unit()) else {
                    continue;
                };
                let tag = array.to_unique_id(unit);
                match destination {
                    Some((x, y)) if can_be_sent(unit) => {
                        self.headings.insert(tag, Heading::new(x, y));
                    }
                    _ => {
                        self.headings.remove(&tag);
                    }
                }
            }
        }
    }

    /// Sends the side's units that sit idle short of where an order sent them there as an
    /// attack-move, once for each order.
    unsafe fn send_on_stuck(
        &mut self,
        bw: &BwScr,
        player: u8,
        frame: u32,
        run: &mut dyn FnMut(u8, &[u8]),
    ) {
        unsafe {
            let mut groups: BTreeMap<(i16, i16), Vec<u32>> = BTreeMap::new();
            self.headings.retain(|&tag, heading| {
                let Some(unit) = alive(bw, tag).filter(|x| x.player() == player) else {
                    return false;
                };
                let position = unit.position();
                let distance = (i32::from(position.x) - i32::from(heading.x)).abs()
                    + (i32::from(position.y) - i32::from(heading.y)).abs();
                match heading.check(super::is_idle(unit), distance, frame) {
                    Check::Keep => true,
                    Check::Drop => false,
                    Check::Retry => {
                        groups.entry((heading.x, heading.y)).or_default().push(tag);
                        true
                    }
                }
            });
            self.counts.retried += groups.values().map(|x| x.len() as u32).sum::<u32>();
            self.send(bw, player, groups, run);
        }
    }

    /// Sends the side's idle units as its recording's end has them, once the recording has played
    /// to its end.
    unsafe fn follow_then(&mut self, bw: &BwScr, rules: SideRules, run: &mut dyn FnMut(u8, &[u8])) {
        unsafe {
            if rules.then == Then::Stay {
                return;
            }
            let Some(array) = bw.unit_array() else {
                return;
            };
            let game = bw.game();
            if game.is_null() {
                return;
            }
            let game = bw_dat::Game::from_ptr(game);
            let player = rules.player;
            let idle: Vec<Unit> = bw
                .active_units()
                .filter(|&unit| {
                    unit.player() == player
                        && can_be_sent(unit)
                        && is_fighter(unit)
                        && super::is_idle(unit)
                        && !self.headings.contains_key(&array.to_unique_id(unit))
                })
                .collect();
            if idle.is_empty() {
                return;
            }
            let mut groups: BTreeMap<(i16, i16), Vec<u32>> = BTreeMap::new();
            match rules.then {
                Then::Stay => (),
                Then::AttackMoveTo(left, top, right, bottom) => {
                    let (x, y) = ((left + right) / 2, (top + bottom) / 2);
                    for unit in idle {
                        let position = unit.position();
                        let (ux, uy) = (i32::from(position.x), i32::from(position.y));
                        let inside = ux >= left && ux <= right && uy >= top && uy <= bottom;
                        let near = (ux - x).abs() + (uy - y).abs() <= ARRIVED;
                        if !inside && !near {
                            groups
                                .entry((x as i16, y as i16))
                                .or_default()
                                .push(array.to_unique_id(unit));
                        }
                    }
                }
                Then::Hunt => {
                    let enemies: Vec<(bool, i16, i16)> = bw
                        .active_units()
                        .filter(|&unit| {
                            let owner = unit.player();
                            owner < 8
                                && owner != player
                                && !game.allied(player, owner)
                                && !super::is_dying_or_erased(unit)
                                && !unit.in_transport()
                                && !unit.id().is_subunit()
                        })
                        .map(|unit| {
                            let seen = unit.sprite().is_some_and(|sprite| {
                                (**sprite).visibility_mask & (1 << player) != 0
                            });
                            let position = unit.position();
                            (seen, position.x, position.y)
                        })
                        .collect();
                    let any_seen = enemies.iter().any(|x| x.0);
                    for unit in idle {
                        let position = unit.position();
                        let nearest = enemies
                            .iter()
                            .filter(|x| x.0 || !any_seen)
                            .map(|&(_, x, y)| {
                                let distance = (i32::from(position.x) - i32::from(x)).abs()
                                    + (i32::from(position.y) - i32::from(y)).abs();
                                (distance, x, y)
                            })
                            .min();
                        if let Some((distance, x, y)) = nearest
                            && distance > ARRIVED
                        {
                            groups
                                .entry((x, y))
                                .or_default()
                                .push(array.to_unique_id(unit));
                        }
                    }
                }
            }
            self.counts.sent_on += groups.values().map(|x| x.len() as u32).sum::<u32>();
            self.send(bw, rules.player, groups, run);
        }
    }

    /// Gives each group of `player`'s units an attack-move to the place it is keyed by, and
    /// selects again what `player` had selected before, which the side's next orders act on.
    unsafe fn send(
        &mut self,
        bw: &BwScr,
        player: u8,
        groups: BTreeMap<(i16, i16), Vec<u32>>,
        run: &mut dyn FnMut(u8, &[u8]),
    ) {
        unsafe {
            if groups.is_empty() {
                return;
            }
            let Some(array) = bw.unit_array() else {
                return;
            };
            let selected: Vec<u32> = bw
                .simulated_selection_of(usize::from(player))
                .into_iter()
                .filter_map(|x| Unit::from_ptr(x.unit()))
                .map(|x| array.to_unique_id(x))
                .collect();
            for ((x, y), tags) in groups {
                for chunk in tags.chunks(SELECTION_SLOTS) {
                    run(player, &select_command(chunk));
                    run(player, &attack_move(x, y, false, false));
                }
            }
            if !selected.is_empty() {
                run(player, &select_command(&selected));
            }
        }
    }
}

/// What each unit `command` names is now, as a command of a script keeps it: the owner `owner`
/// gives for the game player owning it, or [`NO_OWNER`] for none.
pub(super) unsafe fn units_named(
    bw: &BwScr,
    command: &[u8],
    owner: impl Fn(u8) -> Option<u8>,
) -> Vec<ReplayUnit> {
    unsafe {
        let Some(array) = bw.unit_array() else {
            return Vec::new();
        };
        command_tags(command)
            .into_iter()
            .filter_map(|tag| {
                let unit = array.get_by_unique_id(tag)?;
                let position = unit.position();
                Some(ReplayUnit(
                    tag,
                    owner(unit.player()).unwrap_or(NO_OWNER),
                    unit.id().0,
                    position.x,
                    position.y,
                ))
            })
            .collect()
    }
}

/// The control groups a command can assign.
const GROUPS: usize = 10;

/// What the game player `player` has selected and in their control groups, by the units' tags.
pub(super) unsafe fn player_state(bw: &BwScr, player: u8) -> ReplayPlayerState {
    unsafe {
        let Some(array) = bw.unit_array() else {
            return ReplayPlayerState::default();
        };
        let selection = bw
            .simulated_selection_of(usize::from(player))
            .into_iter()
            .filter_map(|x| Unit::from_ptr(x.unit()))
            .map(|x| array.to_unique_id(x))
            .collect();
        let game = bw.game();
        let groups = match game.is_null() {
            true => Vec::new(),
            false => (*game)
                .selection_hotkeys
                .get(usize::from(player))
                .map(|groups| {
                    groups
                        .iter()
                        .take(GROUPS)
                        .enumerate()
                        .filter_map(|(group, tags)| {
                            let tags: Vec<u32> = tags.iter().copied().filter(|&x| x != 0).collect();
                            (!tags.is_empty()).then_some((group as u8, tags))
                        })
                        .collect()
                })
                .unwrap_or_default(),
        };
        ReplayPlayerState { selection, groups }
    }
}

/// The unit tagged `tag`, while it lives.
unsafe fn alive(bw: &BwScr, tag: u32) -> Option<Unit> {
    unsafe {
        bw.unit_array()?
            .get_by_unique_id(tag)
            .filter(|x| !super::is_dying_or_erased(*x))
    }
}

/// Whether `unit` is one an order can send somewhere: not a building, nor one that can't move by
/// itself.
pub(super) fn can_be_sent(unit: Unit) -> bool {
    use bw_dat::unit as kind;
    let id = unit.id();
    !id.is_building()
        && !id.is_subunit()
        && ![kind::LARVA, kind::EGG, kind::COCOON, kind::LURKER_EGG].contains(&id)
        && !unit.in_transport()
        && !unit.is_burrowed()
}

/// Whether `unit` fights: it has a weapon, or makes what fights for it, and is no worker.
fn is_fighter(unit: Unit) -> bool {
    use bw_dat::unit as kind;
    let id = unit.id();
    !id.is_worker()
        && (id.ground_weapon().is_some()
            || id.air_weapon().is_some()
            || [kind::CARRIER, kind::REAVER].contains(&id))
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn a_side_drifts_once_more_than_half_its_last_ten_seconds_of_commands_were_dropped() {
        let mut drift = Drift::default();
        // Too few commands to judge by, however many were dropped.
        assert!(!drift.note(0, true));
        assert!(!drift.note(10, true));
        assert!(!drift.note(20, true));
        // Half dropped is not more than half.
        let mut half = Drift::default();
        for (frame, dropped) in [(0, true), (1, false), (2, true), (3, false)] {
            assert!(!half.note(frame, dropped));
        }
        assert!(drift.note(30, false), "3 of 4 dropped");
        assert_eq!(drift.tally(), (3, 4));
    }

    #[test]
    fn a_sides_drift_forgets_commands_older_than_ten_seconds() {
        let mut drift = Drift::default();
        for frame in 0..3 {
            assert!(!drift.note(frame, true));
        }
        // Those three are out of the window by now: four played, one dropped.
        for frame in [300, 301, 302] {
            assert!(!drift.note(frame, false));
        }
        assert!(!drift.note(303, true));
        assert_eq!(drift.tally(), (1, 4));
        // The window is DRIFT_WINDOW frames: a command that old is gone.
        let mut edge = Drift::default();
        edge.note(0, true);
        edge.note(DRIFT_WINDOW - 1, true);
        edge.note(DRIFT_WINDOW, false);
        assert_eq!(edge.tally(), (1, 2));
    }

    #[test]
    fn a_side_hands_over_on_the_frame_it_drifts_and_follows_nothing_after() {
        let mut following = Following::default();
        assert!(following.follows());
        assert!(!following.note(0, false));
        assert!(!following.note(10, true));
        assert!(!following.note(12, true));
        // The fourth command naming units makes three of four dropped.
        assert!(following.note(14, true), "hands over");
        assert_eq!(following.handed_over, Some(14));
        assert!(!following.follows());
        // It hands over once: nothing noted after takes it back or hands it over again.
        for frame in 15..400 {
            assert!(!following.note(frame, false));
        }
        assert_eq!(following.handed_over, Some(14));
        assert!(!following.follows());
    }

    #[test]
    fn a_copy_kept_before_the_handover_hands_over_on_the_same_frame() {
        let notes = [
            (0, false),
            (30, true),
            (31, false),
            (40, true),
            (52, true),
            (60, false),
        ];
        let mut run = Following::default();
        let mut kept = None;
        let mut handed_over = None;
        for (i, &(frame, dropped)) in notes.iter().enumerate() {
            if i == 2 {
                kept = Some(run.clone());
            }
            if run.note(frame, dropped) {
                handed_over = Some(frame);
            }
        }
        assert_eq!(handed_over, Some(52));
        let mut again = kept.unwrap();
        let again_at = notes[2..]
            .iter()
            .find(|&&(frame, dropped)| again.note(frame, dropped))
            .map(|x| x.0);
        assert_eq!(again_at, Some(52));
        assert_eq!(again, run);
    }

    fn kept(commands: &[(u8, &[u8])]) -> Vec<(u8, Vec<u8>)> {
        commands.iter().map(|&(p, b)| (p, b.to_vec())).collect()
    }

    #[test]
    fn a_frames_kept_commands_run_in_order_the_playbacks_taken_from_them() {
        // The person (0), then the side played back (1), then a side following rules (2).
        let mut frame = FrameCommands::new(
            kept(&[(0, &[1]), (0, &[2]), (1, &[3]), (1, &[4]), (2, &[5])]),
            vec![1],
        );
        assert_eq!(frame.before_playback(), 0..2);
        assert_eq!(frame.take(1, &[3]), Some(2));
        assert_eq!(frame.take(1, &[4]), Some(3));
        let rest = frame.rest();
        assert_eq!(rest, 4..5);
        assert!(!frame.lost(rest));
    }

    #[test]
    fn a_playback_giving_other_commands_than_kept_is_lost_and_the_kept_ones_still_run() {
        let commands = kept(&[(0, &[1]), (1, &[3]), (1, &[4])]);
        let mut other = FrameCommands::new(commands.clone(), vec![1]);
        assert_eq!(other.before_playback(), 0..1);
        assert_eq!(other.take(1, &[9]), None);
        // Once lost, nothing more is taken: the kept ones are all left to run as kept.
        assert_eq!(other.take(1, &[3]), None);
        let rest = other.rest();
        assert_eq!(rest, 1..3);
        assert!(other.lost(rest));
        // Giving fewer than were kept leaves kept ones of its player to run after it.
        let mut fewer = FrameCommands::new(commands, vec![1]);
        fewer.before_playback();
        assert_eq!(fewer.take(1, &[3]), Some(1));
        let rest = fewer.rest();
        assert_eq!(rest, 2..3);
        assert!(fewer.lost(rest));
        // A frame with nothing kept and nothing given stands where it stood.
        let mut none = FrameCommands::new(Vec::new(), vec![1]);
        assert_eq!(none.before_playback(), 0..0);
        let rest = none.rest();
        assert!(!none.lost(rest));
    }

    #[test]
    fn a_selection_keeps_the_units_swapped() {
        let command = [0x63, 3, 1, 0, 0, 0, 2, 0, 0, 0, 3, 0, 0, 0];
        assert_eq!(command_tags(&command), vec![1, 2, 3]);
        let swapped = swap_tags(&command, |x| (x != 2).then_some(x + 100)).unwrap();
        assert_eq!(swapped, vec![0x63, 2, 101, 0, 0, 0, 103, 0, 0, 0]);
        assert_eq!(swap_tags(&command, |_| None), None);
    }

    #[test]
    fn a_target_nothing_stands_in_for_becomes_no_unit() {
        // Extended targeted order: x, y, target, fog unit, order, queued.
        let command = [0x61, 10, 0, 20, 0, 7, 0, 0, 0, 0xe4, 0, 14, 0];
        assert_eq!(command_tags(&command), vec![7]);
        let swapped = swap_tags(&command, |_| None).unwrap();
        assert_eq!(swapped, [0x61, 10, 0, 20, 0, 0, 0, 0, 0, 0xe4, 0, 14, 0]);
        let swapped = swap_tags(&command, |_| Some(0x1234)).unwrap();
        assert_eq!(
            swapped,
            [0x61, 10, 0, 20, 0, 0x34, 0x12, 0, 0, 0xe4, 0, 14, 0]
        );
    }

    #[test]
    fn an_order_with_no_target_is_left_as_it_is() {
        let command = [0x61, 10, 0, 20, 0, 0, 0, 0, 0, 0xe4, 0, 14, 0];
        assert!(command_tags(&command).is_empty());
        assert_eq!(swap_tags(&command, |_| None).as_deref(), Some(&command[..]));
        // Train, which names no unit.
        assert_eq!(
            swap_tags(&[0x1f, 0x25, 0], |_| None),
            Some(vec![0x1f, 0x25, 0])
        );
    }

    #[test]
    fn an_unload_of_a_unit_nothing_stands_in_for_is_dropped() {
        assert_eq!(swap_tags(&[0x62, 5, 0, 0, 0], |_| None), None);
        assert_eq!(
            swap_tags(&[0x62, 5, 0, 0, 0], |_| Some(9)),
            Some(vec![0x62, 9, 0, 0, 0])
        );
    }

    #[test]
    fn a_short_selection_leaves_out_tags_too_long_for_it() {
        let command = [0x09, 2, 1, 0, 2, 0];
        assert_eq!(
            swap_tags(&command, |x| Some(if x == 1 { 0x1_0000 } else { 5 })),
            Some(vec![0x09, 1, 5, 0])
        );
    }

    #[test]
    fn an_order_at_a_unit_becomes_an_attack_move_to_where_it_was() {
        // Extended right click on unit 7 at (100, 200), queued.
        let right_click = [0x60, 100, 0, 200, 0, 7, 0, 0, 0, 0xe4, 0, 1];
        assert_eq!(target_of(&right_click), Some(7));
        assert_eq!(
            as_attack_move(&right_click, (300, 400)).unwrap(),
            [0x61, 0x2c, 1, 0x90, 1, 0, 0, 0, 0, 0xe4, 0, 0x0e, 1]
        );
        // The short form stays short.
        let short = [0x14, 100, 0, 200, 0, 7, 0, 0xe4, 0, 0];
        assert_eq!(
            as_attack_move(&short, (1, 2)).unwrap(),
            [0x15, 1, 0, 2, 0, 0, 0, 0xe4, 0, 0x0e, 0]
        );
    }

    #[test]
    fn a_destination_is_a_place_an_order_sends_units_to() {
        let move_to = [0x60, 100, 0, 200, 0, 0, 0, 0, 0, 0xe4, 0, 0];
        assert_eq!(destination(&move_to), Some((100, 200)));
        let move_attacking = attack_move(-1, 300, false, false);
        assert_eq!(destination(&move_attacking), Some((-1, 300)));
        // At a unit, the order follows it rather than going to a place.
        let at_unit = [0x60, 100, 0, 200, 0, 7, 0, 0, 0, 0xe4, 0, 0];
        assert_eq!(destination(&at_unit), None);
        // A targeted order that casts at a place sends nobody there to wait.
        let mut cast = attack_move(5, 5, false, false);
        cast[11] = 0x77;
        assert_eq!(destination(&cast), None);
        assert_eq!(destination(&[0x1a, 0]), None);
    }

    #[test]
    fn a_unit_idle_short_of_where_it_was_sent_is_sent_there_once_more() {
        let mut heading = Heading::new(100, 100);
        let far = ARRIVED + 1;
        assert_eq!(heading.check(false, far, 8), Check::Keep);
        assert_eq!(heading.check(true, far, 16), Check::Keep);
        assert_eq!(heading.check(true, far, 16 + STUCK_FRAMES - 1), Check::Keep);
        assert_eq!(heading.check(true, far, 16 + STUCK_FRAMES), Check::Retry);
        // Moving again starts the count over.
        assert_eq!(heading.check(true, far, 48), Check::Keep);
        assert_eq!(heading.check(false, far, 56), Check::Keep);
        assert_eq!(heading.check(true, far, 64), Check::Keep);
        // Sent once more already: left to what its side does with idle units.
        assert_eq!(heading.check(true, far, 64 + STUCK_FRAMES), Check::Drop);
        let mut arrived = Heading::new(100, 100);
        assert_eq!(arrived.check(true, ARRIVED, 8), Check::Drop);
        assert_eq!(Heading::new(0, 0).check(false, 0, 8), Check::Drop);
    }

    #[test]
    fn an_order_at_an_enemy_gone_attack_moves_to_where_it_was() {
        let command = ScriptCommand {
            frame: 30,
            player: 4,
            bytes: vec![0x60, 100, 0, 200, 0, 7, 0, 0, 0, 0xe4, 0, 0],
            units: vec![ReplayUnit(7, 0, 37, 300, 400)],
        };
        assert_eq!(
            at_gone_enemy(&command, Some((0, 300, 400))),
            Some(attack_move(300, 400, false, false))
        );
        // An own unit, or the map's, or one that is still there: aimed at the place as it is.
        assert_eq!(at_gone_enemy(&command, Some((4, 300, 400))), None);
        assert_eq!(at_gone_enemy(&command, Some((NEUTRAL, 300, 400))), None);
        assert_eq!(at_gone_enemy(&command, None), None);
    }

    #[test]
    fn selections_and_groups_are_no_orders() {
        assert!(!is_order(&[0x63, 1, 1, 0, 0, 0]));
        assert!(!is_order(&[0x09, 1, 1, 0]));
        assert!(!is_order(&[0x13, 0, 1]));
        assert!(is_order(&[0x1a, 0]));
        assert!(is_order(&attack_move(1, 1, false, false)));
        assert!(!is_order(&[]));
    }
}
