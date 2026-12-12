//! Map pings between allies: how one is carried, the ones that have landed, and their sounds.
//!
//! A ping rides the chat channel as a line of its own (see [`encode`]), sent to allies, which also
//! reaches every observer. Each client picks it out of the game's chat commands as they run (see
//! `ProcessGameCommands` in `patching.rs`), so the same path picks up this client's own pings, its
//! allies', and those saved in a replay: the line is a chat command like any other, recorded as
//! one. The game still prints the line, rewritten by the print hook into the ping's name and what
//! it says about the unit it was placed on.

use std::collections::VecDeque;
use std::time::{Duration, Instant};

use overlay_ui::pings::{PIN_SECONDS, PingKind};
use parking_lot::Mutex;

use crate::bw;

const PREFIX: &str = "<ping:";

/// A ping as a chat line carries it.
#[derive(Copy, Clone, Debug, PartialEq)]
pub struct Ping {
    pub kind: PingKind,
    pub point: bw::Point,
    /// The unique id of the unit the ping was placed on, for a ping that says what it is about.
    pub target: Option<u32>,
}

/// The chat line that carries `ping`. Readable as it is, since a replay viewer outside
/// ShieldBattery shows it as chat.
pub fn encode(ping: &Ping) -> String {
    let Ping {
        kind,
        point,
        target,
    } = ping;
    match target {
        Some(unit) => format!("{PREFIX}{}@{},{}#{unit}>", kind.name(), point.x, point.y),
        None => format!("{PREFIX}{}@{},{}>", kind.name(), point.x, point.y),
    }
}

/// The ping a chat line ends with, if it ends with one. Read from the end so a line printed with
/// its sender's name in front reads the same as the bare line.
pub fn decode(text: &[u8]) -> Option<Ping> {
    find(text).map(|(_, ping)| ping)
}

/// [`decode`], with where in `text` the ping starts.
pub fn find(text: &[u8]) -> Option<(usize, Ping)> {
    let start = text
        .windows(PREFIX.len())
        .rposition(|window| window == PREFIX.as_bytes())?;
    let body = std::str::from_utf8(&text[start + PREFIX.len()..]).ok()?;
    let body = body.strip_suffix('>')?;
    let (name, place) = body.split_once('@')?;
    let (place, target) = match place.split_once('#') {
        Some((place, unit)) => (place, Some(unit.parse::<u32>().ok()?)),
        None => (place, None),
    };
    let (x, y) = place.split_once(',')?;
    let coordinate = |value: &str| {
        value
            .parse::<u16>()
            .ok()
            .and_then(|v| i16::try_from(v).ok())
    };
    let point = bw::Point {
        x: coordinate(x)?,
        y: coordinate(y)?,
    };
    let ping = Ping {
        kind: PingKind::from_name(name)?,
        point,
        target,
    };
    Some((start, ping))
}

/// How long a game frame lasts at the speed games are played at.
const SECONDS_PER_FRAME: f32 = 0.042;

/// How many frames a pin is up for.
const PIN_FRAMES: u32 = (PIN_SECONDS / SECONDS_PER_FRAME) as u32 + 1;

/// A ping older than this when it is first drawn makes no sound: a replay that seeked past it ran
/// its frame with nothing drawn, and the moment it marked has gone.
const SOUND_FRAMES: u32 = 24;

/// A ping the game has run.
#[derive(Copy, Clone, Debug, PartialEq)]
pub struct ReceivedPing {
    pub kind: PingKind,
    pub point: bw::Point,
    /// The `players[]` index of whoever sent it.
    pub player: u8,
    /// The game frame it ran on.
    pub frame: u32,
}

/// A ping on the map now, as the overlay draws it.
#[derive(Copy, Clone, Debug, PartialEq)]
pub struct LivePing {
    pub ping: ReceivedPing,
    /// How long it has been up, in seconds of game time.
    pub age: f32,
}

/// The pings the game has run whose pins are still up.
#[derive(Default)]
pub struct PingStore {
    pings: Vec<(ReceivedPing, bool)>,
}

impl PingStore {
    /// Puts `ping` up, unless the same ping from the same player is up already: chat shown while
    /// the game is stalled runs again once its step does, to be recorded, and a ping run twice is
    /// still one ping.
    pub fn push(&mut self, ping: ReceivedPing) {
        let same = |(up, _): &(ReceivedPing, bool)| {
            (up.kind, up.point, up.player) == (ping.kind, ping.point, ping.player)
        };
        if !self.pings.iter().any(same) {
            self.pings.push((ping, false));
        }
    }

    /// The pings up at `frame`, with the newest one to sound now, if any. Forgets every ping whose
    /// pin is down, and every one from after `frame`, which a replay seeking backwards leaves
    /// behind.
    pub fn live(&mut self, frame: u32) -> (Vec<LivePing>, Option<ReceivedPing>) {
        self.pings
            .retain(|(ping, _)| ping.frame <= frame && frame - ping.frame < PIN_FRAMES);
        let mut sound = None;
        let live = self
            .pings
            .iter_mut()
            .map(|(ping, sounded)| {
                let frames = frame - ping.frame;
                if !std::mem::replace(sounded, true) && frames <= SOUND_FRAMES {
                    sound = Some(*ping);
                }
                LivePing {
                    ping: *ping,
                    age: frames as f32 * SECONDS_PER_FRAME,
                }
            })
            .collect();
        (live, sound)
    }
}

/// How many pings a player may send in [`LIMIT_WINDOW`].
const LIMIT_COUNT: usize = 4;
const LIMIT_WINDOW: Duration = Duration::from_secs(5);

/// Keeps a player from sending more pings than allies can read.
#[derive(Default)]
pub struct SendLimiter {
    sent: VecDeque<Instant>,
}

impl SendLimiter {
    /// Whether a ping may go out at `now`, counting it as sent if so.
    pub fn allow(&mut self, now: Instant) -> bool {
        while self
            .sent
            .front()
            .is_some_and(|&sent| now.saturating_duration_since(sent) >= LIMIT_WINDOW)
        {
            self.sent.pop_front();
        }
        if self.sent.len() >= LIMIT_COUNT {
            return false;
        }
        self.sent.push_back(now);
        true
    }
}

fn sound_file(kind: PingKind) -> &'static [u8] {
    match kind {
        PingKind::Attention => include_bytes!("../../files/sounds/ping-attention.wav"),
        PingKind::Attack => include_bytes!("../../files/sounds/ping-attack.wav"),
        PingKind::Move => include_bytes!("../../files/sounds/ping-move.wav"),
        PingKind::Help => include_bytes!("../../files/sounds/ping-help.wav"),
        PingKind::Warning => include_bytes!("../../files/sounds/ping-warning.wav"),
    }
}

/// The sound playing now, scaled to the volume it was played at. Windows reads a sound played from
/// memory for as long as it plays, so the buffer outlives every call and is only rewritten with
/// nothing playing from it.
static PLAYING: Mutex<Vec<u8>> = Mutex::new(Vec::new());

/// Plays `kind`'s sound at `volume` (0.0 to 1.0), cutting off any ping sound still playing.
pub fn play_sound(kind: PingKind, volume: f32) {
    use winapi::um::playsoundapi::{PlaySoundW, SND_ASYNC, SND_MEMORY, SND_NODEFAULT};
    let mut buffer = PLAYING.lock();
    unsafe {
        PlaySoundW(std::ptr::null(), std::ptr::null_mut(), 0);
    }
    if volume <= 0.0 {
        return;
    }
    buffer.clear();
    buffer.extend_from_slice(sound_file(kind));
    if !scale_samples(&mut buffer, volume.min(1.0)) {
        warn!("Ping sound for {kind:?} is not 16-bit PCM WAV; not played");
        return;
    }
    unsafe {
        PlaySoundW(
            buffer.as_ptr() as *const u16,
            std::ptr::null_mut(),
            SND_ASYNC | SND_MEMORY | SND_NODEFAULT,
        );
    }
}

/// Scales the samples of the 16-bit PCM WAV file in `wav` by `volume`. `false` if `wav` is not
/// one.
fn scale_samples(wav: &mut [u8], volume: f32) -> bool {
    if wav.len() < 12 || &wav[0..4] != b"RIFF" || &wav[8..12] != b"WAVE" {
        return false;
    }
    let mut at = 12;
    let mut pcm16 = false;
    while at + 8 <= wav.len() {
        let id = [wav[at], wav[at + 1], wav[at + 2], wav[at + 3]];
        let size = u32::from_le_bytes([wav[at + 4], wav[at + 5], wav[at + 6], wav[at + 7]]);
        let body = at + 8;
        let end = body.saturating_add(size as usize).min(wav.len());
        match &id {
            b"fmt " if end - body >= 16 => {
                let format = u16::from_le_bytes([wav[body], wav[body + 1]]);
                let bits = u16::from_le_bytes([wav[body + 14], wav[body + 15]]);
                pcm16 = format == 1 && bits == 16;
            }
            b"data" => {
                if !pcm16 {
                    return false;
                }
                let (samples, _) = wav[body..end].as_chunks_mut::<2>();
                for sample in samples {
                    let value = i16::from_le_bytes(*sample) as f32 * volume;
                    *sample = (value as i16).to_le_bytes();
                }
                return true;
            }
            _ => {}
        }
        // Chunks are padded to an even length.
        at = body.saturating_add(size as usize + (size as usize & 1));
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bw::commands;

    fn ping(frame: u32) -> ReceivedPing {
        ReceivedPing {
            kind: PingKind::Help,
            point: bw::Point { x: 10, y: 20 },
            player: 1,
            frame,
        }
    }

    #[test]
    fn a_sent_ping_reads_back_as_itself() {
        for kind in PingKind::ALL {
            for target in [None, Some(0), Some(u32::MAX)] {
                let ping = Ping {
                    kind,
                    point: bw::Point { x: 4095, y: 17 },
                    target,
                };
                let line = encode(&ping);
                assert!(line.len() <= commands::CHAT_TEXT_CAPACITY, "{line}");
                assert_eq!(decode(line.as_bytes()), Some(ping));
            }
        }
    }

    #[test]
    fn a_ping_printed_after_its_senders_name_still_reads() {
        let line = b"\x03Player One:\x04 <ping:attention@100,200#4097>";
        assert_eq!(
            decode(line),
            Some(Ping {
                kind: PingKind::Attention,
                point: bw::Point { x: 100, y: 200 },
                target: Some(4097),
            })
        );
    }

    #[test]
    fn chat_that_is_not_a_ping_reads_as_none() {
        for line in [
            &b"gg"[..],
            b"<ping:attack@100,200> after",
            b"<ping:retreat@1,2>",
            b"<ping:attack@-1,2>",
            b"<ping:attack@40000,2>",
            b"<ping:attack@1;2>",
            b"<ping:attack@1,2#>",
            b"<ping:attack@1,2#unit>",
        ] {
            assert_eq!(decode(line), None, "{}", String::from_utf8_lossy(line));
        }
    }

    #[test]
    fn a_ping_sounds_once_and_only_when_fresh() {
        let mut store = PingStore::default();
        store.push(ping(100));
        assert_eq!(store.live(101).1, Some(ping(100)));
        assert_eq!(store.live(102).1, None);
        let mut store = PingStore::default();
        store.push(ping(100));
        assert_eq!(store.live(100 + SOUND_FRAMES + 1).1, None);
    }

    #[test]
    fn a_ping_run_again_while_up_stays_one_ping() {
        let mut store = PingStore::default();
        store.push(ping(100));
        assert_eq!(store.live(101).1, Some(ping(100)));
        store.push(ping(103));
        let (live, sound) = store.live(104);
        assert_eq!(live.len(), 1);
        assert_eq!(sound, None);
        store.push(ReceivedPing {
            player: 2,
            ..ping(104)
        });
        assert_eq!(store.live(105).0.len(), 2);
    }

    #[test]
    fn pins_go_when_their_time_is_up_or_a_seek_goes_back_past_them() {
        let mut store = PingStore::default();
        store.push(ping(100));
        assert_eq!(store.live(100 + PIN_FRAMES - 1).0.len(), 1);
        assert_eq!(store.live(100 + PIN_FRAMES).0.len(), 0);
        store.push(ping(500));
        assert_eq!(store.live(40).0.len(), 0);
        assert_eq!(store.live(500).0.len(), 0);
    }

    #[test]
    fn a_player_may_only_send_so_many_pings_at_once() {
        let mut limiter = SendLimiter::default();
        let start = Instant::now();
        for _ in 0..LIMIT_COUNT {
            assert!(limiter.allow(start));
        }
        assert!(!limiter.allow(start + Duration::from_secs(1)));
        assert!(limiter.allow(start + LIMIT_WINDOW));
    }

    #[test]
    fn every_ping_sound_is_one_windows_can_play_at_any_volume() {
        for kind in PingKind::ALL {
            let mut wav = sound_file(kind).to_vec();
            assert!(scale_samples(&mut wav, 0.5), "{kind:?}");
        }
    }

    #[test]
    fn scaling_a_sound_scales_only_its_samples() {
        let mut wav = Vec::new();
        wav.extend_from_slice(b"RIFF\0\0\0\0WAVEfmt ");
        wav.extend_from_slice(&16u32.to_le_bytes());
        wav.extend_from_slice(&[1, 0, 1, 0, 0x44, 0xac, 0, 0, 0x88, 0x58, 1, 0, 2, 0, 16, 0]);
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&4u32.to_le_bytes());
        wav.extend_from_slice(&1000i16.to_le_bytes());
        wav.extend_from_slice(&(-1000i16).to_le_bytes());
        let header = wav[..wav.len() - 4].to_vec();
        assert!(scale_samples(&mut wav, 0.5));
        assert_eq!(&wav[..header.len()], &header[..]);
        assert_eq!(
            &wav[header.len()..],
            &[500i16.to_le_bytes(), (-500i16).to_le_bytes()].concat()[..]
        );
    }
}
