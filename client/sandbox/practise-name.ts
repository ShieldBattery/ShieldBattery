import i18n from '../i18n/i18next'

/** How long a frame of a game lasts at the speed games are played at, in milliseconds. */
const FASTEST_FRAME_MS = 42

/** The game time of `frame`, as a game clock reads it: `m:ss`. */
export function momentTime(frame: number): string {
  const seconds = Math.floor((frame * FASTEST_FRAME_MS) / 1000)
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

/** A replay file named by an id, as the replays of ShieldBattery games are kept, says nothing. */
const ID_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * What the replay at `replayPath` is called: its file's name without its folder or extension, or,
 * where the file is named by an id, the names of `players` (those who played, not watched) joined
 * with "vs".
 */
export function replayName(replayPath: string | undefined, players: readonly string[]): string {
  const file =
    (replayPath ?? '')
      .split(/[\\/]/)
      .pop()
      ?.replace(/\.rep$/i, '') ?? ''
  if (file && !ID_NAME.test(file)) {
    return file
  }
  return players.join(' vs ')
}

/** The name a scenario taken at `frame` of the replay called `replay` on map `map` starts with. */
export function practiseName(map: string, frame: number, replay: string): string {
  const time = momentTime(frame)
  return replay
    ? i18n.t('sandbox.practise.name', {
        defaultValue: '{{map}} · {{time}} from {{replay}}',
        map,
        time,
        replay,
      })
    : i18n.t('sandbox.practise.nameNoReplay', {
        defaultValue: '{{map}} · {{time}}',
        map,
        time,
      })
}
