/**
 * Why a game that was set to launch through the Battle.net app launched without it:
 *
 * - `notFound`: the Battle.net app's executable wasn't found
 * - `starcraftRunning`: another copy of StarCraft was running and couldn't be closed
 * - `timedOut`: Battle.net was asked to launch StarCraft and didn't in time (signed out, an update
 *   pending, or just slow)
 * - `failed`: Battle.net couldn't be started, or the launch couldn't be set up
 */
export type BattleNetLaunchFailure = 'notFound' | 'starcraftRunning' | 'timedOut' | 'failed'
