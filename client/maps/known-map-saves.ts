import { SbUserId } from '../../common/users/sb-user-id'
import {
  getUserLocalStorageValue,
  setUserLocalStorageValue,
  useUserLocalStorageValue,
} from '../react/state-hooks'

/**
 * For each map file on this PC, the last save of it that the server is known to have: one that was
 * uploaded, or that the server turned out to have already. Newer saves of the file join that save's
 * map when they're uploaded. This is remembered by the file's path (and per user), so it outlasts the
 * file being deleted and written again, and the app's index of map files being rebuilt.
 */
const STORAGE_KEY = 'maps.knownSaves'

/** How many files are remembered. Past that, the ones whose save was noted longest ago are dropped. */
export const MAX_REMEMBERED_FILES = 5000

/** The hash of each file's save by the file's path, the one noted last at the end. */
type KnownSaves = Readonly<Record<string, string>>

/** Paths on Windows can be spelled in several ways. */
function pathKey(path: string): string {
  return path.replaceAll('/', '\\').toLowerCase()
}

function validateKnownSaves(value: unknown): KnownSaves | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as KnownSaves)
    : undefined
}

function loadKnownSaves(userId: SbUserId): KnownSaves {
  return validateKnownSaves(getUserLocalStorageValue(userId, STORAGE_KEY)) ?? {}
}

/** The hash of the last save of the file at `path` that the server is known to have. */
export function getKnownSave(userId: SbUserId, path: string): string | undefined {
  return loadKnownSaves(userId)[pathKey(path)]
}

/** Like {@link getKnownSave} for the current user, updating whenever it changes. */
export function useKnownSave(path: string): string | undefined {
  const [saves] = useUserLocalStorageValue<KnownSaves | undefined>(
    STORAGE_KEY,
    undefined,
    validateKnownSaves,
  )
  return saves?.[pathKey(path)]
}

/** Notes that the server has the save of the file at `path` with this hash. */
export function rememberKnownSave(userId: SbUserId, path: string, hash: string): void {
  const { [pathKey(path)]: previous, ...others } = loadKnownSaves(userId)
  if (previous === hash) {
    return
  }
  const entries = [...Object.entries(others), [pathKey(path), hash]]
  setUserLocalStorageValue<KnownSaves>(
    userId,
    STORAGE_KEY,
    Object.fromEntries(entries.slice(-MAX_REMEMBERED_FILES)),
  )
}

/** Makes the next save of the file at `path` start a map of its own when it's uploaded. */
export function forgetKnownSave(userId: SbUserId, path: string): void {
  const { [pathKey(path)]: _forgotten, ...others } = loadKnownSaves(userId)
  setUserLocalStorageValue<KnownSaves>(userId, STORAGE_KEY, others)
}
