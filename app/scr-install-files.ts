import { AsyncCascStorage, openInstall } from '@shieldbattery/broodcasc/node'
import log from './logger'

/** How long an install's storage stays open after it was last read from. */
export const IDLE_CLOSE_MS = 30 * 1000

interface OpenInstall {
  installDir: string
  /** The open storage, or `undefined` if the install couldn't be opened. */
  storage: Promise<AsyncCascStorage | undefined>
  closeTimer?: ReturnType<typeof setTimeout>
}

let current: OpenInstall | undefined

function open(installDir: string): OpenInstall {
  const install: OpenInstall = {
    installDir,
    storage: openInstall(installDir).catch(err => {
      log.error(`Couldn't open the StarCraft install to read its files: ${err?.stack ?? err}`)
      // The next read tries again, since the install may have been fixed by then.
      if (current === install) {
        current = undefined
      }
      return undefined
    }),
  }
  return install
}

function close(install: OpenInstall) {
  clearTimeout(install.closeTimer)
  if (current === install) {
    current = undefined
  }
  // Reads already asked for are answered before the storage closes.
  install.storage
    .then(storage => storage?.close())
    .catch(err => {
      log.error(`Error closing the StarCraft install's files: ${err?.stack ?? err}`)
    })
}

/**
 * Reads one of the game's own files out of the StarCraft install at `installDir`, or returns
 * `undefined` if the install doesn't have it or can't be opened. The install stays open for a short
 * time between reads, so reading many files in a row only opens it once. It isn't kept open past
 * that: a game patch replaces the files, and an open one would go on reading the old catalog.
 */
export async function readScrInstallFile(
  installDir: string,
  file: string,
): Promise<Uint8Array<ArrayBuffer> | undefined> {
  if (current && current.installDir !== installDir) {
    close(current)
  }
  const install = (current ??= open(installDir))
  const storage = await install.storage
  if (!storage) {
    return undefined
  }

  const contents = storage.readFile(file)
  if (current === install) {
    clearTimeout(install.closeTimer)
    install.closeTimer = setTimeout(() => close(install), IDLE_CLOSE_MS)
  }
  try {
    return await contents
  } catch (err: any) {
    if (err?.code === 'NotFound' || err?.code === 'NotInstalled') {
      return undefined
    }
    if (!err?.code) {
      // Only failures to read the file have a code. Anything else means the storage itself stopped
      // working, so the next read needs a new one.
      close(install)
    }
    throw err
  }
}
