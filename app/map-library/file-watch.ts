import { FSWatcher, watch } from 'node:fs'
import path from 'node:path'
import { getErrorStack } from '../../common/errors'

/** How long a watched file has to be left alone after a change before it's reported. */
const CHANGE_DEBOUNCE_MS = 500

/**
 * Calls `onChanged` after the file at `filePath` was saved, moved or deleted, once per save even if
 * it's written in several steps. Watches the file's folder rather than the file, since editors may
 * save by writing a new file and renaming it over the old one.
 *
 * @returns a function that stops watching
 */
export function watchFile(
  filePath: string,
  onChanged: () => void,
  logger: { warning(message: string): void },
): () => void {
  const fileName = path.basename(filePath).toLowerCase()
  let timer: NodeJS.Timeout | undefined
  let watcher: FSWatcher | undefined

  const onChange = () => {
    clearTimeout(timer)
    timer = setTimeout(onChanged, CHANGE_DEBOUNCE_MS)
  }
  const stopWatching = () => {
    watcher?.close()
    watcher = undefined
  }

  try {
    watcher = watch(path.dirname(filePath), (_event, changed) => {
      if (!watcher) {
        return
      }
      if (!changed || path.isAbsolute(changed)) {
        // The folder itself was deleted or replaced. Windows would keep reporting that endlessly.
        stopWatching()
        onChange()
      } else if (changed.toLowerCase() === fileName) {
        onChange()
      }
    })
    watcher.on('error', err => {
      logger.warning(`Error watching '${filePath}': ${getErrorStack(err)}`)
      stopWatching()
      onChange()
    })
  } catch (err) {
    logger.warning(`Couldn't watch '${filePath}': ${getErrorStack(err)}`)
  }

  return () => {
    clearTimeout(timer)
    stopWatching()
  }
}
