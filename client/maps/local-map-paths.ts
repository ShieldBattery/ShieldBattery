import { urlForLocalMapFile } from '../../common/map-url'
import { push } from '../navigation/routing'

/** The map files the user opened or picked themselves since the app started, by path. */
const chosenPaths = new Set<string>()

const DRIVE_PATH = /^[a-z]:[\\/]/i

/** Notes that the user chose the file at `path`, for {@link canReadLocalMapPath}. */
export function rememberChosenMapPath(path: string): void {
  chosenPaths.add(path)
}

/**
 * Whether the map file at `path`, which came from a URL, may be read. Anyone can send the user a link
 * with any path in it, and just looking for a file on a network share makes Windows sign in to
 * whichever server the path names. So paths that aren't on one of this PC's drives are only read if
 * the user chose the file themselves.
 */
export function canReadLocalMapPath(path: string): boolean {
  return DRIVE_PATH.test(path) || chosenPaths.has(path)
}

/** Opens the page of a map file on this PC that the user chose. */
export function openChosenMapFilePage(path: string): void {
  rememberChosenMapPath(path)
  push(urlForLocalMapFile(path))
}
