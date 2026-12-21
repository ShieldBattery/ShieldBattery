import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { rolldown } from 'rolldown'
import { afterEach, describe, expect, test } from 'vitest'
import { nativeAddons } from './native-addons'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sb-native-addons-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('nativeAddons', () => {
  test('rewrites and copies extensionless requires that resolve to .node addons', async () => {
    const dir = await makeTempDir()
    const outDir = path.join(dir, 'dist')
    await writeFile(path.join(dir, 'addon.node'), Buffer.from('fake-addon-binary'))
    await writeFile(path.join(dir, 'entry.js'), `module.exports = require('./addon')\n`, 'utf8')

    const bundle = await rolldown({
      input: path.join(dir, 'entry.js'),
      platform: 'node',
      plugins: [nativeAddons({ required: ['addon'] })],
    })
    const { output } = await bundle.write({ dir: outDir, format: 'cjs' })
    await bundle.close()

    const nativeFiles = await readdir(path.join(outDir, 'native'))
    expect(nativeFiles).toHaveLength(1)
    expect(nativeFiles[0]).toMatch(/^addon-[0-9a-f]{32}\.node$/)

    const chunk = output.find(o => o.type === 'chunk')
    expect(chunk?.type === 'chunk' && chunk.code).toContain(`require("./native/${nativeFiles[0]}")`)
  })

  test('fails the build when a required addon is never resolved', async () => {
    const dir = await makeTempDir()
    await writeFile(
      path.join(dir, 'entry.js'),
      `try { module.exports = require('./missing_addon') } catch { module.exports = null }\n`,
      'utf8',
    )

    const bundle = await rolldown({
      input: path.join(dir, 'entry.js'),
      platform: 'node',
      plugins: [nativeAddons({ required: ['missing_addon'] })],
    })
    try {
      await expect(bundle.generate({ format: 'cjs' })).rejects.toThrow(/missing_addon/)
    } finally {
      await bundle.close()
    }
  })
})
