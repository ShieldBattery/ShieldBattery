import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, mkdir, readdir, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { timeoutPromise } from '../../common/async/timeout-promise'
import { getErrorStack } from '../../common/errors'
import { LocalMapFileRead } from '../../common/map-library'
import { MapExtension } from '../../common/maps'

/** How often a file is read and copied, if it keeps being saved in between. */
const COPY_ATTEMPTS = 3
const COPY_RETRY_DELAY_MS = 300

/** Hashes a map file the way `hashMapBytes` does, without holding all of it in memory. */
async function hashMapFile(filePath: string, format: MapExtension): Promise<string> {
  const hash = createHash('sha256').update(format)
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk as Buffer)
  }
  return hash.digest('hex')
}

/**
 * Copies of map files on this PC, which demos are played from. StarCraft only opens maps with short
 * file names, which the file itself may not have, and other programs can save, move or delete the
 * file while a demo loads. Only the last copy made is kept, along with those a running demo needs.
 */
export class DemoMapCopies {
  private lastCopy: Promise<unknown> = Promise.resolve()
  private kept: ReadonlyArray<string> = []

  constructor(
    private readonly basePath: string,
    private readonly logger: { verbose(message: string): void },
  ) {}

  /** The path of the copy of the map file with this hash (see `hashMapBytes`). */
  getPath(hash: string, format: MapExtension): string {
    return path.join(this.basePath, hash, `map.${format}`)
  }

  /** Keeps the copies with these hashes when another one is made, instead of those kept before. */
  keep(hashes: ReadonlyArray<string>): void {
    this.kept = hashes
  }

  /**
   * Copies the map file at `filePath`, which `readFile` reads, and returns what was read. The copy
   * has the contents that were read, even if the file is saved in the meantime.
   */
  copy(
    filePath: string,
    readFile: (filePath: string) => Promise<LocalMapFileRead>,
  ): Promise<LocalMapFileRead> {
    const result = this.lastCopy.then(() => this.copyNow(filePath, readFile))
    this.lastCopy = result.catch(() => {})
    return result
  }

  private async copyNow(
    filePath: string,
    readFile: (filePath: string) => Promise<LocalMapFileRead>,
  ): Promise<LocalMapFileRead> {
    for (let attempt = 1; ; attempt++) {
      const read = await readFile(filePath)
      if (read.status !== 'read') {
        return read
      }
      const { hash, format } = read.file
      if (await this.tryCopy(filePath, hash, format)) {
        await this.removeAllBut([hash, ...this.kept])
        return read
      }
      if (attempt === COPY_ATTEMPTS) {
        return { status: 'unreadable' }
      }
      await timeoutPromise(COPY_RETRY_DELAY_MS)[0]
    }
  }

  /** Returns whether there is a copy of the file with the contents `hash` is of. */
  private async tryCopy(filePath: string, hash: string, format: MapExtension): Promise<boolean> {
    const copyPath = this.getPath(hash, format)
    const isCopied = await hashMapFile(copyPath, format).then(
      existing => existing === hash,
      () => false,
    )
    if (isCopied) {
      return true
    }

    const partialPath = path.join(path.dirname(copyPath), 'partial')
    try {
      await mkdir(path.dirname(copyPath), { recursive: true })
      await copyFile(filePath, partialPath)
      if ((await hashMapFile(partialPath, format)) !== hash) {
        return false
      }
      await rename(partialPath, copyPath)
      return true
    } catch (err) {
      this.logger.verbose(`Couldn't copy map '${filePath}': ${getErrorStack(err)}`)
      return false
    }
  }

  private async removeAllBut(hashes: ReadonlyArray<string>): Promise<void> {
    for (const name of await readdir(this.basePath)) {
      if (!hashes.includes(name)) {
        // A game that's still closing can have its copy open. The next demo removes that one.
        await rm(path.join(this.basePath, name), { recursive: true, force: true }).catch(err => {
          this.logger.verbose(`Couldn't remove map copy '${name}': ${getErrorStack(err)}`)
        })
      }
    }
  }
}
