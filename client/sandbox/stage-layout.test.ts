import { describe, expect, test } from 'vitest'
import {
  FREE_LOCATION_SIZE,
  isTokenLabelAbove,
  layOutStage,
  mapPointToStage,
  PlacedStageItem,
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

interface Box {
  left: number
  top: number
  right: number
  bottom: number
}

/** The rects a placed item covers: its circle or token, and a token's label. */
function boxesOf(item: StageItem, placed: PlacedStageItem): Box[] {
  const half = (item.kind === 'free' ? FREE_LOCATION_SIZE : TOKEN_SIZE) / 2
  const boxes = [
    {
      left: placed.x - half,
      top: placed.y - half,
      right: placed.x + half,
      bottom: placed.y + half,
    },
  ]
  if (item.kind === 'token' && placed.label) {
    boxes.push({
      left: placed.label.left,
      top: placed.label.top,
      right: placed.label.left + item.labelWidth,
      bottom: placed.label.top + item.labelHeight,
    })
  }
  return boxes
}

function expectNoOverlaps(items: ReadonlyArray<StageItem>, placed: ReadonlyArray<PlacedStageItem>) {
  const overlaps = (a: Box, b: Box) =>
    a.left < b.right - 0.01 &&
    b.left < a.right - 0.01 &&
    a.top < b.bottom - 0.01 &&
    b.top < a.bottom - 0.01
  const overlapping: string[] = []
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const pair = `${items[i].key} and ${items[j].key}`
      if (items[i].kind === 'free' && items[j].kind === 'free') {
        // Circles only need their centers apart.
        const distance = Math.hypot(placed[i].x - placed[j].x, placed[i].y - placed[j].y)
        if (distance < FREE_LOCATION_SIZE - 0.01) {
          overlapping.push(pair)
        }
      } else if (
        boxesOf(items[i], placed[i]).some(a =>
          boxesOf(items[j], placed[j]).some(b => overlaps(a, b)),
        )
      ) {
        overlapping.push(pair)
      }
    }
  }
  expect(overlapping).toEqual([])
}

function expectInside(items: ReadonlyArray<StageItem>, placed: ReadonlyArray<PlacedStageItem>) {
  items.forEach((item, i) => {
    for (const box of boxesOf(item, placed[i])) {
      expect(box.left).toBeGreaterThanOrEqual(0)
      expect(box.top).toBeGreaterThanOrEqual(0)
      expect(box.right).toBeLessThanOrEqual(STAGE)
      expect(box.bottom).toBeLessThanOrEqual(STAGE)
    }
  })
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
  })

  test('puts a label above its token only near the bottom of the stage', () => {
    expect(isTokenLabelAbove(420, STAGE)).toBe(true)
    // Near the bottom of a letterboxed map but with room under it on the stage.
    expect(isTokenLabelAbove(336, STAGE)).toBe(false)
    expect(isTokenLabelAbove(200, STAGE)).toBe(false)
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

  test('separates free locations that sit on exactly the same point', () => {
    const items = Array.from({ length: 8 }, (_, i) => free(String(i), 224, 224))
    const placed = layOutStage(items, STAGE)
    expectNoOverlaps(items, placed)
    expectInside(items, placed)
    // They stay gathered around their shared point rather than scattering across the stage.
    for (const p of placed) {
      expect(Math.hypot(p.x - 224, p.y - 224)).toBeLessThan(FREE_LOCATION_SIZE * 3)
    }
  })

  test('separates tokens and free locations that all sit on the same point', () => {
    const items: StageItem[] = [
      token('a', 224, 224),
      token('b', 224, 224),
      ...Array.from({ length: 6 }, (_, i) => free(String(i), 224, 224)),
    ]
    const placed = layOutStage(items, STAGE)
    expectNoOverlaps(items, placed)
    expectInside(items, placed)
  })

  test('is the same every time for the same items', () => {
    const items: StageItem[] = [
      token('a', 224, 224),
      ...Array.from({ length: 7 }, (_, i) => free(String(i), 224, 224)),
    ]
    expect(layOutStage(items, STAGE)).toEqual(layOutStage(items, STAGE))
  })

  test('moves a free location wedged between two tokens clear of both', () => {
    const items: StageItem[] = [token('a', 200, 200), token('b', 244, 200), free('f', 222, 200)]
    const placed = layOutStage(items, STAGE)
    expectNoOverlaps(items, placed)
    expect([placed[0].x, placed[0].y]).toEqual([200, 200])
    expect([placed[1].x, placed[1].y]).toEqual([244, 200])
  })

  test('moves a free location pinned against the stage edge by a token clear of it', () => {
    const items: StageItem[] = [token('a', 30, 200), free('f', 10, 200)]
    const placed = layOutStage(items, STAGE)
    expectNoOverlaps(items, placed)
    expectInside(items, placed)
  })

  test('lays out a token without a label as just the token', () => {
    const items: StageItem[] = [
      { kind: 'token', key: 't', x: 200, y: 200, labelWidth: 0, labelHeight: 0, labelAbove: false },
      free('f', 200, 236),
    ]
    const [t, f] = layOutStage(items, STAGE)
    expect(t.label).toBeUndefined()
    // Nothing is pushed out of the way of a label that isn't there.
    expect(f.y - FREE_LOCATION_SIZE / 2).toBeLessThan(t.y + TOKEN_SIZE / 2 + TOKEN_LABEL_GAP + 4)
    expectNoOverlaps(items, [t, f])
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
