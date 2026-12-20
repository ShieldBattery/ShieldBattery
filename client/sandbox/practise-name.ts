import i18n from '../i18n/i18next'

/** How long a frame of a game lasts at the speed games are played at, in milliseconds. */
const FASTEST_FRAME_MS = 42

/** The game time of `frame`, as a game clock reads it: `m:ss`. */
export function momentTime(frame: number): string {
  const seconds = Math.floor((frame * FASTEST_FRAME_MS) / 1000)
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

/** The name of the replay file at `replayPath`, without its folder or extension. */
export function replayName(replayPath: string | undefined): string {
  return (
    (replayPath ?? '')
      .split(/[\\/]/)
      .pop()
      ?.replace(/\.rep$/i, '') ?? ''
  )
}

/** The name a scenario taken at `frame` of the replay at `replayPath` on map `map` starts with. */
export function practiseName(map: string, frame: number, replayPath: string | undefined): string {
  const time = momentTime(frame)
  const replay = replayName(replayPath)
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
