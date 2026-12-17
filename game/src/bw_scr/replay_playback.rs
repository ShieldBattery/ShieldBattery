//! The game-side half of the playback controls: sending the commands that drive playback, and
//! learning the state back off the command stream.
//!
//! Speed, pause and seek are commands rather than globals, so the overlay drives playback by
//! sending exactly what SC:R's own replay plate sends. Reading the state back the same way — from
//! the stream every command passes through, whoever sent it — is what keeps our plate and the
//! game's own from ever disagreeing, and needs no per-architecture address for either global.
//!
//! The one change no command carries is SC:R pausing playback when the replay reaches its end: it
//! sets its pause flag directly, so the state read back here still says playing. SC:R's own plate
//! sends that flag with every speed change, so a speed change after the end applies and playback
//! stays stopped. A speed command sent from here after the end goes out paused for the same reason;
//! sent unpaused, it would have the game simulate on past the end with no orders left to give.
//!
//! Starting the replay over for a seek keeps that pause, so a seek made after the end is followed
//! by a speed command that plays on, at the speed last seen here.

use std::time::{Duration, Instant};

use byteorder::{ByteOrder, LittleEndian};

use crate::bw::commands;
use crate::game_thread;

use super::BwScr;

/// The speed command: the id, the pause flag, the ladder position and the multiplier, packed with
/// no padding between them.
const SPEED_COMMAND_LEN: usize = 10;

/// The seek command: the id and the frame to jump to.
const SEEK_COMMAND_LEN: usize = 5;

/// How long a seek we sent may stay pending before another one is allowed through.
///
/// The game refuses a seek while one is in flight, and it refuses it silently — a refused command
/// never reaches the stream, so the arrival that would clear this never comes. Without a deadline
/// one refused seek would leave the playback controls unable to seek again for the rest of the replay.
const SEEK_TIMEOUT: Duration = Duration::from_secs(2);

/// Environment variable naming the speed a replay starts playing at, as the speed command's own
/// two numbers: `SB_REPLAY_SPEED=6:16` is the fastest speed setting at 16 times its rate, and
/// `0:4` the slowest setting slowed down 4 times. For checking that a replay simulates the same
/// frames at every playback rate.
#[cfg(debug_assertions)]
const SPEED_ENV_VAR: &str = "SB_REPLAY_SPEED";

/// The speed step [`SPEED_ENV_VAR`] names, if it names one the game takes.
#[cfg(debug_assertions)]
fn parse_speed_spec(spec: &str) -> Option<(u32, u32)> {
    let (speed_index, multiplier) = spec.split_once(':')?;
    let speed_index = speed_index.trim().parse().ok()?;
    let multiplier = multiplier.trim().parse().ok()?;
    (speed_index < 7 && matches!(multiplier, 1 | 2 | 4 | 8 | 16))
        .then_some((speed_index, multiplier))
}

/// How replay playback is running, as the last command to change it left it.
pub struct ReplayPlayback {
    paused: bool,
    speed_index: u32,
    multiplier: u32,
    /// The frame a seek we sent is heading for, and when it went out.
    pending_seek: Option<(u32, Instant)>,
    /// Whether the replay is starting over for a seek made after it played to its end, and still
    /// has to be told how to play once it has.
    restore_after_restart: bool,
}

/// What the overlay needs to know about playback this frame.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub struct PlaybackState {
    pub paused: bool,
    pub speed_index: u32,
    pub multiplier: u32,
    pub seek_pending: bool,
}

/// One thing the overlay wants done to playback.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum ReplayCommand {
    Seek {
        frame: u32,
    },
    Speed {
        speed_index: u32,
        multiplier: u32,
        paused: bool,
    },
}

impl Default for ReplayPlayback {
    fn default() -> ReplayPlayback {
        ReplayPlayback::new()
    }
}

impl ReplayPlayback {
    /// Playback as a replay starts it: running, at the speed the replay was recorded at, which is
    /// the ladder's own `1` rung. Any command — ours or the game's plate's — corrects this.
    pub fn new() -> ReplayPlayback {
        ReplayPlayback {
            paused: false,
            speed_index: overlay_ui::playback_controls::NORMAL_SPEED.speed_index,
            multiplier: overlay_ui::playback_controls::NORMAL_SPEED.multiplier,
            pending_seek: None,
            restore_after_restart: false,
        }
    }

    /// Reads one live command, learning whatever it does to playback.
    ///
    /// Live commands only: a replay's own recorded stream carries none of these, and treating a
    /// re-fed command as news would report a state nothing had asked for.
    pub fn note_command(&mut self, command: &[u8]) {
        match command {
            [commands::id::REPLAY_SPEED, paused, rest @ ..]
                if rest.len() == SPEED_COMMAND_LEN - 2 =>
            {
                self.paused = *paused != 0;
                self.speed_index = LittleEndian::read_u32(&rest[..4]);
                self.multiplier = LittleEndian::read_u32(&rest[4..]);
            }
            // The seek has reached the game, so the next one may go out. Any seek clears this, not
            // only ours: a seek from the game's own plate ends the wait just as well.
            [commands::id::REPLAY_SEEK, rest @ ..] if rest.len() == SEEK_COMMAND_LEN - 1 => {
                self.seek_arrived();
            }
            _ => (),
        }
    }

    /// The seek in flight has reached the game, so the next one may go out.
    fn seek_arrived(&mut self) {
        self.pending_seek = None;
    }

    /// A seek is starting the replay over, from past its end if `ended`.
    fn note_restart(&mut self, ended: bool) {
        if ended {
            self.restore_after_restart = true;
        }
    }

    /// The speed command a replay that started over from past its end still needs: playing, at the
    /// speed last seen here, which is what the plate shows.
    ///
    /// Always unpaused: past the end, the only pause is the one SC:R put there itself, since
    /// pausing a finished replay starts it over instead.
    fn take_restore(&mut self) -> Option<ReplayCommand> {
        std::mem::take(&mut self.restore_after_restart).then_some(ReplayCommand::Speed {
            speed_index: self.speed_index,
            multiplier: self.multiplier,
            paused: false,
        })
    }

    /// What the overlay should show, now.
    pub fn state(&mut self) -> PlaybackState {
        PlaybackState {
            paused: self.paused,
            speed_index: self.speed_index,
            multiplier: self.multiplier,
            seek_pending: self.seek_pending(),
        }
    }

    /// Takes the right to send a seek to `frame`, or refuses it because one is still in flight.
    fn claim_seek(&mut self, frame: u32) -> bool {
        if self.seek_pending() {
            return false;
        }
        self.pending_seek = Some((frame, Instant::now()));
        true
    }

    /// Whether a seek we sent is still on its way, forgetting one that has waited past its
    /// deadline.
    fn seek_pending(&mut self) -> bool {
        let Some((frame, sent)) = self.pending_seek else {
            return false;
        };
        if sent.elapsed() < SEEK_TIMEOUT {
            return true;
        }
        debug!("Replay seek to frame {frame} was never seen in the command stream");
        self.pending_seek = None;
        false
    }
}

/// The frame delays SC:R's lobby screen plays a game at for a `#X1` to `#X5` tag in the game's
/// name, by tag level. They replace the frame delay of every speed setting.
const SPEED_TAG_FRAME_DELAYS_MS: [u32; 5] = [36, 29, 21, 12, 1];

/// The frame delay a game name's speed tag asks for, read the way SC:R's lobby screen reads it:
/// only the name's first `#` can start the tag, an `X` of either case follows it, and the one
/// character after that is the level. Whatever comes after the level is ignored.
fn speed_tag_frame_delay_ms(game_name: &[u8]) -> Option<u32> {
    let name = game_name.split(|&b| b == 0).next()?;
    let tag = name.iter().position(|&b| b == b'#')?;
    match *name.get(tag + 1..tag + 3)? {
        [b'X' | b'x', level @ b'1'..=b'5'] => {
            Some(SPEED_TAG_FRAME_DELAYS_MS[usize::from(level - b'1')])
        }
        _ => None,
    }
}

/// The milliseconds a frame of a replay counts for in its trigger step: the frame delay the game
/// was played at. That is the delay of the speed setting in the replay's header, unless the game
/// was started from SC:R's own lobby under a name with a speed tag.
fn recorded_trigger_step_ms(
    recorded_speed: u8,
    game_name: &[u8],
    played_on_shieldbattery: bool,
) -> u32 {
    let tagged = match played_on_shieldbattery {
        true => None,
        false => speed_tag_frame_delay_ms(game_name),
    };
    tagged.unwrap_or_else(|| overlay_ui::playback_controls::frame_delay_ms(recorded_speed))
}

impl BwScr {
    /// The milliseconds the trigger step about to run should count the frame for, given the frame
    /// delay the game is passing it.
    ///
    /// Each player's trigger wait counts down by this once a frame, so it decides which frame a
    /// wait ends on and with it everything a map's triggers do afterwards. A live game passes the
    /// frame delay of the speed it is played at, the same on every client. Playback passes the
    /// frame delay it is being watched at, which is the viewer's speed setting scaled by the
    /// playback multiplier: left alone, waits would end on different frames at every playback
    /// rate, and on the recorded ones only at the recorded speed unscaled. A replay's waits count
    /// down by the recorded speed's frame delay instead, whatever rate it is watched at.
    ///
    /// Only the waits follow this. How fast frames are stepped is paced off the game's own reads
    /// of the frame delay, which stay the viewer's.
    ///
    /// SC:R's lobby screen plays a game whose name holds a `#X1` to `#X5` tag at a shorter frame
    /// delay than any speed setting has, and the game's waits count down by that delay. Nothing in
    /// a replay records that it happened, so it is read back out of the game name in the header.
    /// The header keeps the first 23 bytes of the name, and a tag that starts later than that is
    /// lost: such a game's waits are counted by its speed setting.
    /// A game started by ShieldBattery never shows that screen and is played at its speed setting
    /// whatever it is named, so the name of a replay that has ShieldBattery's section is not read.
    /// SC:R's own playback does not read the name either, and counts such a game's waits by the
    /// speed setting.
    ///
    /// The header holds the speed the game started at. Only a single player game can change speed
    /// while it is played, and the waits of one that did are counted at its starting speed
    /// throughout.
    pub unsafe fn trigger_step_elapsed_ms(&self, frame_delay_ms: u32) -> u32 {
        unsafe {
            if self.is_replay.resolve() == 0 {
                return frame_delay_ms;
            }
            let header = self.replay_header.resolve();
            if header.is_null() {
                return frame_delay_ms;
            }
            let game_info = &(*header).game_info;
            let game_name = game_info.name;
            recorded_trigger_step_ms(
                game_info.game_speed,
                &game_name,
                game_thread::sbat_replay_data().is_some(),
            )
        }
    }

    /// What the overlay should show of playback this frame.
    pub fn replay_playback_state(&self) -> PlaybackState {
        self.replay_playback.lock().state()
    }

    /// Reads a live game command for whatever it says about replay playback.
    pub fn note_replay_playback_command(&self, command: &[u8]) {
        self.replay_playback.lock().note_command(command);
    }

    /// Tells playback tracking a live seek has reached the game without ever passing through
    /// [`Self::note_replay_playback_command`]: keyframe seeking carries it out itself, and strips
    /// it from the commands BW is given.
    pub fn note_replay_seek_taken(&self) {
        self.replay_playback.lock().seek_arrived();
    }

    /// Tells playback tracking a live seek is starting the replay over, which SC:R does for every seek
    /// back that keyframe seeking leaves to it.
    pub unsafe fn note_replay_restart(&self) {
        let ended = unsafe { crate::replay_seek::replay_ended(self) };
        self.replay_playback.lock().note_restart(ended);
    }

    /// Sends the speed command a replay that started over from past its end needs to play from
    /// wherever the seek lands. Call once the restarted game steps, when commands reach it again.
    pub unsafe fn restore_replay_playback(&self) {
        let command = self.replay_playback.lock().take_restore();
        if let Some(command) = command {
            unsafe { self.send_replay_command(command) };
        }
    }

    /// Sets playback to the speed [`SPEED_ENV_VAR`] names, if it is set. Call once the replay
    /// steps, when commands reach it.
    #[cfg(debug_assertions)]
    pub unsafe fn apply_replay_speed_from_env(&self) {
        let Ok(spec) = std::env::var(SPEED_ENV_VAR) else {
            return;
        };
        let Some((speed_index, multiplier)) = parse_speed_spec(&spec) else {
            error!(
                "{SPEED_ENV_VAR}={spec:?} is not <speed 0-6>:<multiplier 1|2|4|8|16>; ignoring it"
            );
            return;
        };
        info!("{SPEED_ENV_VAR}: playing at speed setting {speed_index}, multiplier {multiplier}");
        unsafe {
            self.send_replay_command(ReplayCommand::Speed {
                speed_index,
                multiplier,
                paused: false,
            });
        }
    }

    /// Carries out one thing the overlay asked of playback.
    ///
    /// Must run on the game thread: this reaches the same command-submission path the game's own
    /// replay plate clicks into.
    pub unsafe fn send_replay_command(&self, command: ReplayCommand) {
        unsafe {
            match command {
                ReplayCommand::Seek { frame } => {
                    if !self.replay_playback.lock().claim_seek(frame) {
                        return;
                    }
                    let mut data = [0u8; SEEK_COMMAND_LEN];
                    data[0] = commands::id::REPLAY_SEEK;
                    LittleEndian::write_u32(&mut data[1..], frame);
                    self.send_game_command(&data);
                }
                ReplayCommand::Speed {
                    speed_index,
                    multiplier,
                    paused,
                } => {
                    // SC:R paused playback at the end without a command saying so; see the
                    // module docs.
                    let paused = paused || crate::replay_seek::replay_ended(self);
                    let mut data = [0u8; SPEED_COMMAND_LEN];
                    data[0] = commands::id::REPLAY_SPEED;
                    data[1] = u8::from(paused);
                    LittleEndian::write_u32(&mut data[2..6], speed_index);
                    LittleEndian::write_u32(&mut data[6..], multiplier);
                    self.send_game_command(&data);
                }
            }
        }
    }

    unsafe fn send_game_command(&self, data: &[u8]) {
        unsafe {
            (self.send_command)(data.as_ptr(), data.len());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_replay_frame_counts_for_the_recorded_speeds_frame_delay_in_its_trigger_step() {
        let live_frame_delays = [167, 111, 83, 67, 56, 48, 42];
        for (speed, delay) in live_frame_delays.into_iter().enumerate() {
            assert_eq!(
                recorded_trigger_step_ms(speed as u8, b"1v1 no rush", false),
                delay
            );
            assert_eq!(
                recorded_trigger_step_ms(speed as u8, b"1v1 no rush", true),
                delay
            );
        }
    }

    #[test]
    fn a_speed_tag_in_the_name_of_a_game_from_scrs_lobby_sets_the_frame_delay() {
        let tagged = [
            (&b"#X1"[..], 36),
            (b"#X2 bounds", 29),
            (b"bounds #x3", 21),
            (b"bgh#X4\0#X1", 12),
            (b"#X5", 1),
            (b"#X12", 36),
            (b"#X3#X5", 21),
        ];
        for (name, delay) in tagged {
            for speed in 0..7 {
                assert_eq!(
                    recorded_trigger_step_ms(speed, name, false),
                    delay,
                    "{name:?}"
                );
            }
        }
    }

    #[test]
    fn a_name_without_a_whole_speed_tag_leaves_the_recorded_speed() {
        let untagged = [
            &b""[..],
            b"#",
            b"#X",
            b"#X0",
            b"#X6",
            b"#Xx",
            b"#Y3",
            b"# X3",
            b"X3",
            b"#1 #X3",
            b"bounds\0#X3",
        ];
        for name in untagged {
            assert_eq!(speed_tag_frame_delay_ms(name), None, "{name:?}");
            assert_eq!(recorded_trigger_step_ms(6, name, false), 42, "{name:?}");
        }
    }

    #[test]
    fn a_speed_tag_in_the_name_of_a_game_played_on_shieldbattery_is_not_read() {
        for level in b'1'..=b'5' {
            let name = [b'#', b'X', level];
            assert_eq!(recorded_trigger_step_ms(6, &name, true), 42);
            assert_eq!(recorded_trigger_step_ms(2, &name, true), 83);
        }
    }

    #[cfg(debug_assertions)]
    #[test]
    fn a_speed_spec_names_only_speeds_the_game_takes() {
        assert_eq!(parse_speed_spec("6:16"), Some((6, 16)));
        assert_eq!(parse_speed_spec("0:4"), Some((0, 4)));
        assert_eq!(parse_speed_spec("7:1"), None);
        assert_eq!(parse_speed_spec("6:3"), None);
        assert_eq!(parse_speed_spec("6"), None);
    }

    #[test]
    fn a_speed_command_is_read_back_exactly_as_it_was_written() {
        let mut playback = ReplayPlayback::new();
        let mut data = [0u8; SPEED_COMMAND_LEN];
        data[0] = commands::id::REPLAY_SPEED;
        data[1] = 1;
        LittleEndian::write_u32(&mut data[2..6], 0);
        LittleEndian::write_u32(&mut data[6..], 4);
        playback.note_command(&data);
        assert_eq!(
            playback.state(),
            PlaybackState {
                paused: true,
                speed_index: 0,
                multiplier: 4,
                seek_pending: false,
            }
        );
    }

    #[test]
    fn a_command_of_the_wrong_length_says_nothing_about_playback() {
        let mut playback = ReplayPlayback::new();
        let before = playback.state();
        playback.note_command(&[commands::id::REPLAY_SPEED, 1, 0, 0]);
        playback.note_command(&[commands::id::REPLAY_SEEK]);
        assert_eq!(playback.state(), before);
    }

    #[test]
    fn only_one_seek_is_in_flight_at_a_time() {
        let mut playback = ReplayPlayback::new();
        assert!(playback.claim_seek(1000));
        assert!(playback.state().seek_pending);
        assert!(!playback.claim_seek(2000));

        let mut data = [0u8; SEEK_COMMAND_LEN];
        data[0] = commands::id::REPLAY_SEEK;
        LittleEndian::write_u32(&mut data[1..], 1000);
        playback.note_command(&data);
        assert!(!playback.state().seek_pending);
        assert!(playback.claim_seek(2000));
    }

    #[test]
    fn a_seek_keyframe_seeking_took_stops_blocking_the_next_one() {
        let mut playback = ReplayPlayback::new();
        assert!(playback.claim_seek(1000));
        playback.seek_arrived();
        assert!(!playback.state().seek_pending);
        assert!(playback.claim_seek(2000));
    }

    #[test]
    fn a_seek_the_game_never_took_stops_blocking_the_next_one() {
        let mut playback = ReplayPlayback::new();
        assert!(playback.claim_seek(1000));
        playback.pending_seek = Some((1000, Instant::now() - SEEK_TIMEOUT));
        assert!(!playback.state().seek_pending);
        assert!(playback.claim_seek(2000));
    }

    #[test]
    fn a_restart_from_past_the_end_plays_on_at_the_speed_last_seen_once() {
        let mut playback = ReplayPlayback::new();
        // A speed change made after the end, which goes out paused.
        let mut data = [0u8; SPEED_COMMAND_LEN];
        data[0] = commands::id::REPLAY_SPEED;
        data[1] = 1;
        LittleEndian::write_u32(&mut data[2..6], 6);
        LittleEndian::write_u32(&mut data[6..], 4);
        playback.note_command(&data);
        playback.note_restart(true);
        assert_eq!(
            playback.take_restore(),
            Some(ReplayCommand::Speed {
                speed_index: 6,
                multiplier: 4,
                paused: false,
            })
        );
        assert_eq!(playback.take_restore(), None);
    }

    #[test]
    fn a_restart_before_the_end_leaves_playback_alone() {
        let mut playback = ReplayPlayback::new();
        playback.note_restart(false);
        assert_eq!(playback.take_restore(), None);
    }
}
