//! Functions for writing/reading our replay extensions.

use std::io;

use byteorder::{LE, ReadBytesExt, WriteBytesExt};
use libc::c_void;

use crate::app_messages::{GameSetupInfo, SbUserId};
use crate::bw::players::BwPlayerId;
use crate::bw::{self, Bw};
use crate::bw_scr::BwScr;
use crate::game_thread;
use crate::windows;

static REPLAY_MAGIC: &[u8] = &[
    0xc2, 0x19, 0xc2, 0x93, 0x01, 0x00, 0x00, 0x00, 0x04, 0x00, 0x00, 0x00, 0x73, 0x65, 0x52, 0x53,
];

pub const SECTION_ID: u32 = 0x74616253; // Sbat

/// The game logic version games are played with: the newest [`LogicFix::introduced_in`]. Replays
/// record the version they were played with and play back with exactly the fixes it had.
///
/// Version 2 changed no game logic. Replays from it on have UMS user selectable slots saved
/// correctly, which was broken in SB replays before that; nothing currently needs to know this,
/// but it makes it easy to tell if anything does in future.
pub const GAME_LOGIC_VERSION: u16 = 0x9;

/// A change ShieldBattery makes to how BW plays. Each one makes some games simulate differently
/// than they would in StarCraft: Remastered alone, so a game (or replay) applies a fix only if its
/// game logic version has it and the game didn't turn it off; see
/// [`game_thread::logic_fix_active`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LogicFix {
    /// Die orders always fit in a unit's order queue, and orders issued without queueing them or
    /// inserted by the game itself have their own queue limits
    /// (`bw_scr::game::can_allocate_order`).
    OrderQueueLimits,
    /// A worker that entered a gas building while on unwalkable terrain can still get out of it
    /// (`game_thread::order_harvest_gas`).
    GasWorkerUnwalkableExit,
    /// The unit cost check answers for the "None" unit id the same way on 32 and 64-bit builds
    /// (`game_thread::check_unit_resources_and_supply`).
    NoneUnitCostMatches64Bit,
    /// Workers get their collision back before starting a non-harvest order queued behind a
    /// harvest order (`game_thread::order_reset_collision_harvester`).
    HarvestCollisionRestore,
    /// Units given somewhere to go while an attack had stalled them mid-move start walking again
    /// (`game_thread::restart_stalled_walk`).
    RestartStalledWalk,
    /// Fog sprites and the pylon power fields the local client's UI makes take their sprite and
    /// image records from a pool of their own, past the end of the simulation's pools, and making
    /// a fog sprite leaves the synced random number generator untouched
    /// (`bw_scr::client_sprite_pool`). How many of those exist depends on what each client sees
    /// and selects, so taking them from the simulation's pools let a pool near its limit run out on
    /// one client and not another.
    ClientOnlySpritePool,
    /// A larva, Hydralisk or Mutalisk that has been charged for a morph takes no other order from
    /// a player's command until the morph starts (`game_thread::check_command_requirements`).
    /// BW let such an order replace the morph order, which lost the morph and its cost.
    UnstartedMorphRefusesOrders,
    /// A player's commands act only on the units of the player's selection that the player owns
    /// (`game_thread::next_command_selected_unit`).
    CommandsReachOnlyOwnedUnits,
}

impl LogicFix {
    pub const ALL: [LogicFix; 8] = [
        LogicFix::OrderQueueLimits,
        LogicFix::GasWorkerUnwalkableExit,
        LogicFix::NoneUnitCostMatches64Bit,
        LogicFix::HarvestCollisionRestore,
        LogicFix::RestartStalledWalk,
        LogicFix::ClientOnlySpritePool,
        LogicFix::UnstartedMorphRefusesOrders,
        LogicFix::CommandsReachOnlyOwnedUnits,
    ];

    /// The game logic version that introduced this fix.
    pub const fn introduced_in(self) -> u16 {
        match self {
            LogicFix::OrderQueueLimits => 1,
            LogicFix::GasWorkerUnwalkableExit => 3,
            LogicFix::NoneUnitCostMatches64Bit => 4,
            LogicFix::HarvestCollisionRestore => 5,
            LogicFix::RestartStalledWalk => 6,
            LogicFix::ClientOnlySpritePool => 7,
            LogicFix::UnstartedMorphRefusesOrders => 8,
            LogicFix::CommandsReachOnlyOwnedUnits => 9,
        }
    }

    /// The bit in [`SbatReplayData::disabled_logic_fixes`] that turns this fix off, if a game can
    /// be played without it. Bits are never reused or given a new meaning, so a replay's mask
    /// means the same thing to every later version.
    ///
    /// Fixes without one leave replays of normal games playing back the same outside
    /// ShieldBattery: they either only change games where something has already gone wrong (an
    /// exploit, a unit in a state normal play doesn't reach, a morph about to be lost along with
    /// its cost, a sprite or image pool at its limit, or a unit type normal maps don't contain), or
    /// make a build play the way StarCraft: Remastered's other build already does.
    pub const fn disable_bit(self) -> Option<u32> {
        match self {
            LogicFix::RestartStalledWalk => Some(1 << 0),
            LogicFix::OrderQueueLimits
            | LogicFix::GasWorkerUnwalkableExit
            | LogicFix::NoneUnitCostMatches64Bit
            | LogicFix::HarvestCollisionRestore
            | LogicFix::ClientOnlySpritePool
            | LogicFix::UnstartedMorphRefusesOrders
            | LogicFix::CommandsReachOnlyOwnedUnits => None,
        }
    }

    /// The [`disable_bit`](Self::disable_bit)s of the fixes a game turns off so that its replay
    /// plays back the same in StarCraft: Remastered without ShieldBattery.
    pub fn starcraft_compatible_mask() -> u32 {
        LogicFix::ALL
            .iter()
            .filter_map(|fix| fix.disable_bit())
            .fold(0, |mask, bit| mask | bit)
    }
}

/// The notice recorded at the start of every replay, one chat line per entry, sent by
/// [`REPLAY_NOTICE_SENDER`](crate::bw::commands::REPLAY_NOTICE_SENDER). ShieldBattery's game
/// logic fixes can make a replay play back differently anywhere else, and a viewer elsewhere has
/// no other way to tell where the replay came from.
///
/// `\x03` switches the text color to yellow and `\x04` to white.
pub fn notice_lines(version: &str) -> [String; 2] {
    [
        format!("\x03※ \x04Played on ShieldBattery {version} (\x03shieldbattery.net\x04)"),
        "\x03※ \x04This replay may not play back correctly outside of ShieldBattery.".into(),
    ]
}

pub struct SbatReplayData {
    pub team_game_main_players: [u8; 4],
    pub starting_races: [u8; 0xc],
    /// ShieldBattery user ids of the players, indexed by BW player id (i.e. `user_ids[player_id]`
    /// is that player's user id). Non-human/empty slots are `0`.
    pub user_ids: [SbUserId; 8],
    pub game_logic_version: u16,
    /// [`LogicFix::disable_bit`]s of the fixes the game was played without. Replays from before
    /// this was recorded played with every fix their version had.
    pub disabled_logic_fixes: u32,
    /// The players who left their race to chance in the lobby, one bit per BW player id
    /// (`1 << player_id`; see [`game_thread::lobby_random_picks`]). Replays from before this was
    /// recorded have none.
    pub random_picks: u8,
}

/// Checks if the start of file matches what SC:R currently writes to every replay
/// (This does not check for 1.16.1 / early SC:R magic bytes)
pub unsafe fn has_replay_magic_bytes(file: *mut c_void) -> bool {
    unsafe {
        match has_replay_magic_bytes_res(file) {
            Ok(o) => o,
            Err(e) => {
                error!("Unable to check file for replay magic: {e}");
                false
            }
        }
    }
}

unsafe fn has_replay_magic_bytes_res(file: *mut c_void) -> Result<bool, io::Error> {
    let mut buffer = [0u8; 0x10];
    unsafe {
        windows::file_seek(file, std::io::SeekFrom::Start(0))?;
        windows::file_read(file, &mut buffer[..])?;
    }
    Ok(buffer == REPLAY_MAGIC)
}

/// Writes `section`, a whole replay section with its id and length, at the end of a winapi file.
///
/// A replay's sections follow each other with nothing between them, so the part of one that a
/// failed write got into the file would be read as a section, and whatever was added after it as
/// its data. A write that fails is taken back out, leaving the file as it was.
unsafe fn append_section(file: *mut c_void, section: &[u8]) -> Result<(), io::Error> {
    unsafe {
        let end = windows::file_seek(file, io::SeekFrom::End(0))?;
        let result = windows::file_write(file, section);
        if result.is_err()
            && let Err(e) = windows::file_truncate(file, end)
        {
            error!("Unable to take a partly written replay section back out: {e}");
        }
        result
    }
}

/// Adds shieldbattery replay data to end of a winapi file.
pub unsafe fn add_shieldbattery_data(
    file: *mut c_void,
    bw: &BwScr,
    exe_build: u32,
    setup_info: &GameSetupInfo,
    player_id_mapping: &[game_thread::PlayerIdMapping],
) -> Result<(), io::Error> {
    // Current format: (The first two u32s are required by SC:R, after that we can have anything)
    // u32 section_id
    // u32 data_length (Not counting these first 8 bytes)
    // 0x0      u16 format_version (2)
    // 0x2      u32 starcraft_exe_build
    //      This is somewhat redundant as GCFG section that SC:R writes by default has it too,
    //      but may as well have a copy we control.
    // 0x6      u8 shieldbattery_version_string[0x10]
    // 0x16     u8 team_game_main_players[4]
    //      Think that relying on it being [0, 0, 0, 0] for non-team games is ok?
    //      BW shouldn't care at least.
    // 0x1a     u8 starting_races[0xc]
    //      This is also needed for team game replays.
    // 0x26     u128 game_id_uuid
    // 0x36     u32 user_ids[0x8]
    //      Shieldbattery ids; Same order as ingame players (Which are saved in BW's replay
    //      header, though there are 12 of them)
    // --- Format version 1 ---
    // 0x56     u16 game_logic_version (GAME_LOGIC_VERSION)
    // --- Format version 2 ---
    // 0x58     u32 disabled_logic_fixes (LogicFix::disable_bit mask)
    // --- Format version 3 ---
    // 0x5c     u8 random_picks (one bit per BW player id that picked Random in the lobby)
    //
    // A new format version only ever appends fields, so a build that knows an older version
    // still reads every field it knows from a newer one (see `parse_shieldbattery_data`). A change
    // that can't be made by appending needs a new section id instead, which older builds skip.
    let game = unsafe { bw.game() };
    let mut buffer = Vec::with_capacity(128);
    buffer.write_u32::<LE>(SECTION_ID)?;
    buffer.write_u32::<LE>(0)?;
    buffer.write_u16::<LE>(3)?;
    buffer.write_u32::<LE>(exe_build)?;
    let version = env!("SHIELDBATTERY_VERSION").as_bytes();
    let mut version_buf = [0u8; 16];
    for (out, val) in version_buf.iter_mut().zip(version.iter()) {
        *out = *val;
    }
    buffer.extend_from_slice(&version_buf[..]);
    let team_game_main_players = unsafe { (*game).team_game_main_player };
    buffer.extend_from_slice(&team_game_main_players);
    let starting_races = unsafe { (*game).starting_races };
    buffer.extend_from_slice(&starting_races);
    write_uuid(&mut buffer, &setup_info.game_id)?;

    for i in 0..8 {
        let user_id = player_id_mapping
            .iter()
            .find(|x| x.game_id == Some(BwPlayerId(i)))
            .map(|x| x.sb_user_id)
            .unwrap_or_else(|| 0.into());
        buffer.write_u32::<LE>(user_id.into())?;
    }
    buffer.write_u16::<LE>(GAME_LOGIC_VERSION)?;
    buffer.write_u32::<LE>(game_thread::disabled_logic_fixes())?;
    let players = unsafe { bw.players() };
    // SAFETY: the player table is the game's, with a slot for each of the eight player ids.
    let is_computer = |player_id: u8| unsafe {
        (*players.add(usize::from(player_id))).player_type == bw::PLAYER_TYPE_COMPUTER
    };
    buffer.write_u8(game_thread::lobby_random_picks(setup_info, is_computer))?;

    let length = buffer.len() as u32 - 8;
    (&mut buffer[4..]).write_u32::<LE>(length)?;
    unsafe { append_section(file, &buffer) }
}

/// Adds the local player's recorded first-person track to the end of a winapi file, if anything
/// was recorded.
pub unsafe fn add_first_person_data(
    file: *mut c_void,
    setup_info: &GameSetupInfo,
) -> Result<(), io::Error> {
    let Some(track) = crate::first_person::recorded_track() else {
        return Ok(());
    };
    let mut game_id = [0u8; 16];
    write_uuid(&mut game_id[..], &setup_info.game_id)?;
    let mut buffer = Vec::new();
    crate::first_person::track::write_section(&mut buffer, game_id, &[track])?;
    unsafe { append_section(file, &buffer) }
}

/// Id is expected to be "12345678-9abc-def0-1234-56789abcdef0"
/// format, otherwise returns error.
/// Writes as big-endian bytes 0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc, 0xde, 0xf0, ...
/// (Just doing this by hand as it's just 30 lines,
/// could use uuid crate otherwise to be more efficient)
fn write_uuid<W: io::Write>(mut out: W, id: &str) -> Result<(), io::Error> {
    fn bad_format() -> io::Error {
        io::Error::other("Invalid UUID string")
    }

    let mut buffer = [0u8; 16];
    let id = id.as_bytes();
    if id.len() != 36 {
        return Err(bad_format());
    }
    let mut in_pos = 0;
    let mut out_pos = 0;
    for &bytes in &[4, 2, 2, 2, 6] {
        if in_pos != 0 {
            if id[in_pos] != b'-' {
                return Err(bad_format());
            }
            in_pos += 1;
        }
        for byte in id[in_pos..].as_chunks::<2>().0.iter().take(bytes) {
            buffer[out_pos] = match std::str::from_utf8(byte)
                .ok()
                .and_then(|x| u8::from_str_radix(x, 16).ok())
            {
                Some(s) => s,
                None => return Err(bad_format()),
            };
            out_pos += 1;
            in_pos += 2;
        }
    }
    out.write_all(&buffer[..])
}

#[test]
fn test_write_uuid() {
    let mut buf = vec![];
    write_uuid(&mut buf, "12345678-9abc-def0-1234-56789abcdef0").unwrap();
    assert_eq!(
        &buf,
        &[
            0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc, 0xde, 0xf0, 0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc,
            0xde, 0xf0
        ],
    );
}

#[test]
fn notice_lines_fit_chat_records() {
    // The longest version the Sbat section's version field holds.
    for line in notice_lines("1234567890123456") {
        assert!(
            line.len() <= crate::bw::commands::CHAT_TEXT_CAPACITY,
            "{line:?}"
        );
    }
}

#[test]
fn test_parse_user_ids() {
    // Section payload as written by `add_shieldbattery_data` (offsets are relative to the payload,
    // i.e. after the 8-byte section id/length header).
    let mut data = vec![0u8; 0x58];
    (&mut data[0x0..]).write_u16::<LE>(1).unwrap(); // format_version
    data[0x16..0x1a].copy_from_slice(&[1, 2, 3, 4]); // team_game_main_players
    // user_ids[8] at 0x36, one u32 each. Only the first two slots are "human".
    let user_ids = [111u32, 222, 0, 0, 0, 0, 0, 0];
    let mut out = &mut data[0x36..0x56];
    for &id in &user_ids {
        out.write_u32::<LE>(id).unwrap();
    }
    (&mut data[0x56..])
        .write_u16::<LE>(GAME_LOGIC_VERSION)
        .unwrap();

    let parsed = parse_shieldbattery_data(&data).unwrap();
    assert_eq!(parsed.team_game_main_players, [1, 2, 3, 4]);
    assert_eq!(parsed.game_logic_version, GAME_LOGIC_VERSION);
    assert_eq!(parsed.user_ids.map(|id| id.0), user_ids);
    assert_eq!(parsed.disabled_logic_fixes, 0);
}

#[test]
fn test_parse_disabled_logic_fixes() {
    let mut data = vec![0u8; 0x5c];
    (&mut data[0x0..]).write_u16::<LE>(2).unwrap(); // format_version
    (&mut data[0x56..])
        .write_u16::<LE>(GAME_LOGIC_VERSION)
        .unwrap();
    (&mut data[0x58..])
        .write_u32::<LE>(LogicFix::starcraft_compatible_mask())
        .unwrap();

    let parsed = parse_shieldbattery_data(&data).unwrap();
    assert_eq!(
        parsed.disabled_logic_fixes,
        LogicFix::starcraft_compatible_mask()
    );
    // A format 2 section too short to hold the mask is malformed, not "nothing disabled".
    assert!(parse_shieldbattery_data(&data[..0x58]).is_none());
}

#[test]
fn test_parse_random_picks() {
    let mut data = vec![0u8; 0x5d];
    (&mut data[0x0..]).write_u16::<LE>(3).unwrap(); // format_version
    data[0x5c] = 0b0000_0101;

    let parsed = parse_shieldbattery_data(&data).unwrap();
    assert_eq!(parsed.random_picks, 0b0000_0101);
    // A format 3 section too short to hold the picks is malformed, not "nobody picked Random".
    assert!(parse_shieldbattery_data(&data[..0x5c]).is_none());
    // Older formats record no picks.
    (&mut data[0x0..]).write_u16::<LE>(2).unwrap();
    assert_eq!(parse_shieldbattery_data(&data).unwrap().random_picks, 0);
}

#[test]
fn test_parse_invalid_team_game_main_players() {
    let mut data = vec![0u8; 0x5d];
    (&mut data[0x0..]).write_u16::<LE>(3).unwrap(); // format_version
    data[0x16..0x1a].copy_from_slice(&[0, 4, 0xff, 0xff]);
    assert_eq!(
        parse_shieldbattery_data(&data)
            .unwrap()
            .team_game_main_players,
        [0, 4, 0xff, 0xff]
    );
    data[0x16..0x1a].copy_from_slice(&[0, 193, 0xff, 0xff]);
    assert_eq!(
        parse_shieldbattery_data(&data)
            .unwrap()
            .team_game_main_players,
        [0, 0, 0, 0]
    );
}

#[test]
fn test_parse_newer_format() {
    let mut data = vec![0u8; 0x80];
    (&mut data[0x0..]).write_u16::<LE>(u16::MAX).unwrap(); // format_version
    data[0x16..0x1a].copy_from_slice(&[1, 2, 3, 4]); // team_game_main_players
    (&mut data[0x56..])
        .write_u16::<LE>(GAME_LOGIC_VERSION)
        .unwrap();
    (&mut data[0x58..])
        .write_u32::<LE>(LogicFix::starcraft_compatible_mask())
        .unwrap();
    data[0x5c] = 0b0000_0101; // random_picks
    data[0x5d..].fill(0xff); // fields this build doesn't know

    let parsed = parse_shieldbattery_data(&data).unwrap();
    assert_eq!(parsed.team_game_main_players, [1, 2, 3, 4]);
    assert_eq!(parsed.game_logic_version, GAME_LOGIC_VERSION);
    assert_eq!(
        parsed.disabled_logic_fixes,
        LogicFix::starcraft_compatible_mask()
    );
    assert_eq!(parsed.random_picks, 0b0000_0101);
}

#[test]
fn game_logic_version_is_newest_fix() {
    let newest = LogicFix::ALL.iter().map(|fix| fix.introduced_in()).max();
    assert_eq!(newest, Some(GAME_LOGIC_VERSION));
}

#[test]
fn logic_fix_disable_bits_are_distinct() {
    let bits: Vec<u32> = LogicFix::ALL
        .iter()
        .filter_map(|fix| fix.disable_bit())
        .collect();
    for (i, bit) in bits.iter().enumerate() {
        assert_eq!(bit.count_ones(), 1, "{bit:#x}");
        assert!(!bits[i + 1..].contains(bit), "{bit:#x} used twice");
    }
}

/// Reads the ShieldBattery section of a replay. A section in a newer format than this build writes
/// is read for the fields this build knows: formats only append, and dropping the whole section
/// would play the replay without its team game setup or the logic fixes it was played with.
pub fn parse_shieldbattery_data(data: &[u8]) -> Option<SbatReplayData> {
    let format = (&data[0..]).read_u16::<LE>().ok()?;
    let team_game_main_players = data.get(0x16..)?.get(..4)?;
    let starting_races = data.get(0x1a..)?.get(..0xc)?;
    let mut user_id_bytes = data.get(0x36..)?.get(..0x20)?;
    let mut user_ids = [SbUserId(0); 8];
    for out in user_ids.iter_mut() {
        *out = SbUserId(user_id_bytes.read_u32::<LE>().ok()?);
    }
    let game_logic_version = if format >= 1 {
        data.get(0x56..)?.read_u16::<LE>().ok()?
    } else {
        0
    };
    let disabled_logic_fixes = if format >= 2 {
        data.get(0x58..)?.read_u32::<LE>().ok()?
    } else {
        0
    };
    let random_picks = if format >= 3 { *data.get(0x5c)? } else { 0 };
    let mut team_game_main_players: [u8; 4] = team_game_main_players.try_into().ok()?;
    // Main players are player ids (0xff for a team that doesn't exist), which BW and the overlay
    // index player arrays with. Out-of-range ones mean the section isn't one we wrote, so play the
    // replay as a non-team game rather than let them index past those arrays.
    if team_game_main_players.iter().any(|&p| p >= 8 && p != 0xff) {
        warn!("Ignoring invalid team game main players {team_game_main_players:?} in replay");
        team_game_main_players = [0; 4];
    }
    Some(SbatReplayData {
        team_game_main_players,
        starting_races: starting_races.try_into().ok()?,
        user_ids,
        game_logic_version,
        disabled_logic_fixes,
        random_picks,
    })
}
