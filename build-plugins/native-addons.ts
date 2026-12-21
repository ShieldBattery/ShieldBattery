import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import type { Plugin } from 'rolldown'
import { packageDirOf } from './third-party-licenses'

export interface NativeAddonsPlugin extends Plugin {
  /**
   * Source paths of the addons this build ships that don't belong to an installed package, so no
   * package manifest says what they are licensed under or what was compiled into them. Complete
   * once the build's modules are resolved.
   */
  unpackagedAddons(): string[]
}

export interface NativeAddonsOptions {
  /**
   * Basenames (without `.node`) of addons that must be resolved during the build. If any are
   * missing — e.g. a native module failed to compile or changed its require path — the build fails
   * rather than leaving a broken require in the bundle.
   */
  required?: string[]
}

/**
 * Ships the native addons (`.node`) that bundled dependencies require, since the packaged app
 * carries no `node_modules` for them to be resolved from.
 *
 * Each addon is copied next to the bundles under `native/`, named by its content so two
 * dependencies wanting the same addon share one copy, and the import becomes a plain relative
 * `require` of that copy. Leaving the require in the output rather than resolving it at build time
 * is the point: an addon is a binary the bundler has nothing useful to do with, and Node (and
 * Electron, which extracts it from the asar on demand) can load it directly.
 */
export function nativeAddons({ required = [] }: NativeAddonsOptions = {}): NativeAddonsPlugin {
  /** Addon copies this build needs, keyed by output-relative name. */
  const wanted = new Map<string, string>()
  const resolvedNames = new Set<string>()

  return {
    name: 'sb:native-addons',

    unpackagedAddons() {
      return Array.from(new Set(wanted.values())).filter(source => !packageDirOf(source))
    },

    async resolveId(source, importer, options) {
      if (source.startsWith('\0')) {
        return null
      }

      let resolved = await this.resolve(source, importer, { ...options, skipSelf: true })
      if (!resolved && importer && !path.extname(source)) {
        // Node's CJS loader resolves extensionless requires to `.node` addons (e.g.
        // `require('./build/Release/foo')`); the bundler's default extension list does not.
        resolved = await this.resolve(`${source}.node`, importer, { ...options, skipSelf: true })
      }
      if (!resolved || resolved.external || !resolved.id.endsWith('.node')) {
        return resolved
      }

      const contents = await readFile(resolved.id)
      const hash = createHash('sha256').update(contents).digest('hex').slice(0, 32)
      const baseName = path.basename(resolved.id, '.node')
      const fileName = `native/${baseName}-${hash}.node`
      // The same addon reached from two entries resolves twice.
      wanted.set(fileName, resolved.id)
      resolvedNames.add(baseName)

      return { id: `./${fileName}`, external: true }
    },

    buildEnd(err) {
      if (err) return
      const missing = required.filter(name => !resolvedNames.has(name))
      if (missing.length) {
        this.error(
          `Required native addon(s) were not resolved during the build: ${missing.join(', ')}. ` +
            'Make sure native dependencies in app/ were built (e.g. `pnpm run installall`).',
        )
      }
    },

    /**
     * Copied here rather than emitted as a build asset so that an addon already present can be left
     * alone. The name carries a hash of the contents, so a file that is already there is by
     * definition the right one, and rewriting it would fail whenever a running app has it loaded --
     * an operating system that locks mapped libraries will not allow the overwrite, and the build
     * dies partway with a broken output directory. A rebuild while the app is running is routine.
     */
    async writeBundle(options) {
      const outDir = options.dir
      if (!outDir) return

      await Promise.all(
        Array.from(wanted, async ([fileName, sourcePath]) => {
          const destination = path.resolve(outDir, fileName)
          const source = await stat(sourcePath)
          const existing = await stat(destination).catch(() => undefined)
          if (existing?.size === source.size) return

          await mkdir(path.dirname(destination), { recursive: true })
          await copyFile(sourcePath, destination)
        }),
      )
    },
  }
}
