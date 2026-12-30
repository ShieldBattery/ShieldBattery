import { createHash } from 'node:crypto'
import { describe, expect, test } from 'vitest'
import { hashMapFile, mapFileIdToHash } from './map-file-hash'

describe('maps/map-file-hash', () => {
  test('hashes the lowercase extension followed by the contents', async () => {
    const contents = new Uint8Array([0, 1, 2, 250, 255])
    const expected = createHash('sha256').update('scx').update(contents).digest('hex')
    expect(await hashMapFile(new File([contents], '(4)Bound.SCX'))).toBe(expected)
  })

  test('reads the hash out of a MapFile id', async () => {
    const contents = new Uint8Array([9, 8, 7])
    const id = createHash('sha256').update('scm').update(contents).digest('base64')
    expect(mapFileIdToHash(id)).toBe(await hashMapFile(new File([contents], 'x.scm')))
  })

  test('tells apart files that differ only in extension', async () => {
    const contents = new Uint8Array([1, 2, 3])
    expect(await hashMapFile(new File([contents], 'a.scm'))).not.toBe(
      await hashMapFile(new File([contents], 'a.scx')),
    )
  })
})
