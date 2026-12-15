import { describe, expect, test } from 'vitest'
import {
  FREE_LOCATION_SIZE,
  isTokenLabelAbove,
  layOutStage,
  mapPointToStage,
  StageItem,
  stageMapBox,
  TOKEN_LABEL_GAP,
  TOKEN_SIZE,
} from './stage-layout'

const STAGE = 448

function token(key: string, x: number, y: number, labelAbove = false): StageItem {
  return { kind: 'token', key, x, y, labelWidth: 40, labelHeight: 20, labelAbove }
}

function free(key: string, x: number, y: number): StageItem {
  return { kind: 'free', key, x, y }
}

describe('stageMapBox', () => {
  test('fills a square stage with a square map', () => {
    expect(stageMapBox(128, 128, STAGE)).toEqual({ left: 0, top: 0, width: STAGE, height: STAGE })
  })

  test('letterboxes a wide map', () => {
    expect(stageMapBox(256, 128, STAGE)).toEqual({
      left: 0,
      top: 112,
      width: STAGE,
      height: 224,
    })
  })

  test('maps a point into the letterboxed box', () => {
    const box = stageMapBox(256, 128, STAGE)
    expect(mapPointToStage(box, 256, 128, { x: 8192, y: 4096 })).toEqual({ x: 448, y: 336 })
    expect(isTokenLabelAbove(box, 336)).toBe(true)
    expect(isTokenLabelAbove(box, 200)).toBe(false)
  })
})

describe('layOutStage', () => {
  test('leaves items that do not touch where they are', () => {
    const placed = layOutStage([free('a', 100, 100), free('b', 300, 300)], STAGE)
    expect(placed.map(p => [p.key, p.x, p.y])).toEqual([
      ['a', 100, 100],
      ['b', 300, 300],
    ])
  })

  test('pushes overlapping free locations apart evenly', () => {
    const [a, b] = layOutStage([free('a', 200, 200), free('b', 210, 200)], STAGE)
    expect(b.x - a.x).toBeGreaterThanOrEqual(FREE_LOCATION_SIZE)
    expect(a.y).toBe(200)
    expect(b.y).toBe(200)
    expect((a.x + b.x) / 2).toBeCloseTo(205)
  })

  test('moves a free location out of the way of a token, not the token', () => {
    const [t, f] = layOutStage([token('t', 200, 200), free('f', 215, 200)], STAGE)
    expect([t.x, t.y]).toEqual([200, 200])
    expect(f.x - FREE_LOCATION_SIZE / 2).toBeGreaterThanOrEqual(t.x + TOKEN_SIZE / 2)
  })

  test('puts a token label under the token, or above it when asked', () => {
    const [below, above] = layOutStage([token('b', 100, 100), token('a', 300, 380, true)], STAGE)
    expect(below.label).toEqual({ left: 80, top: 100 + TOKEN_SIZE / 2 + TOKEN_LABEL_GAP })
    expect(above.label).toEqual({ left: 280, top: 380 - TOKEN_SIZE / 2 - TOKEN_LABEL_GAP - 20 })
  })

  test('keeps everything inside the stage', () => {
    const placed = layOutStage([token('t', 2, 446), free('f', 447, 0)], STAGE)
    const [t, f] = placed
    expect(t.x - TOKEN_SIZE / 2).toBeGreaterThanOrEqual(0)
    expect(t.label!.top + 20).toBeLessThanOrEqual(STAGE)
    expect(t.label!.left).toBeGreaterThanOrEqual(0)
    expect(f.x + FREE_LOCATION_SIZE / 2).toBeLessThanOrEqual(STAGE)
    expect(f.y - FREE_LOCATION_SIZE / 2).toBeGreaterThanOrEqual(0)
  })

  test('separates two tokens and their labels', () => {
    const [a, b] = layOutStage([token('a', 200, 200), token('b', 205, 230)], STAGE)
    const rects = [a, b].flatMap(p => [
      {
        left: p.x - TOKEN_SIZE / 2,
        top: p.y - TOKEN_SIZE / 2,
        right: p.x + TOKEN_SIZE / 2,
        bottom: p.y + TOKEN_SIZE / 2,
      },
      {
        left: p.label!.left,
        top: p.label!.top,
        right: p.label!.left + 40,
        bottom: p.label!.top + 20,
      },
    ])
    const [aToken, aLabel, bToken, bLabel] = rects
    const overlaps = (r1: typeof aToken, r2: typeof aToken) =>
      r1.left < r2.right && r2.left < r1.right && r1.top < r2.bottom && r2.top < r1.bottom
    for (const r1 of [aToken, aLabel]) {
      for (const r2 of [bToken, bLabel]) {
        expect(overlaps(r1, r2)).toBe(false)
      }
    }
  })
})
