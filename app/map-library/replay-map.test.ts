import { describe, expect, test } from 'vitest'
import { chkSize } from './replay-map'

function section(name: string, data: number[]): number[] {
  const length = data.length
  return [
    ...Array.from(name, c => c.charCodeAt(0)),
    length & 0xff,
    (length >> 8) & 0xff,
    (length >> 16) & 0xff,
    (length >> 24) & 0xff,
    ...data,
  ]
}

describe('app/map-library/replay-map', () => {
  test("a scenario.chk's size and tileset are read from its DIM and ERA sections", () => {
    const chk = new Uint8Array([
      ...section('VER ', [0xcd, 0x00]),
      ...section('ERA ', [0x04, 0x00]),
      ...section('DIM ', [0x80, 0x00, 0x60, 0x00]),
    ])
    expect(chkSize(chk)).toEqual({ width: 128, height: 96, tileset: 4 })
  })

  test('the last of each section is the one read, and the tileset is taken modulo 8', () => {
    const chk = new Uint8Array([
      ...section('DIM ', [0x40, 0x00, 0x40, 0x00]),
      ...section('ERA ', [0x0a, 0x00]),
      ...section('DIM ', [0x80, 0x00, 0x80, 0x00]),
    ])
    expect(chkSize(chk)).toEqual({ width: 128, height: 128, tileset: 2 })
  })

  test('a scenario.chk lacking either section has no size', () => {
    expect(chkSize(new Uint8Array(section('DIM ', [0x80, 0x00, 0x80, 0x00])))).toBeUndefined()
    expect(chkSize(new Uint8Array([1, 2, 3]))).toBeUndefined()
  })
})
