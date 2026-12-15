/** The diameter of a free start location's circle on the stage, in pixels. */
export const FREE_LOCATION_SIZE = 28
/** The size of a picked start location's race button on the stage, in pixels. */
export const TOKEN_SIZE = 40
/** The space between a race button and the label under (or over) it. */
export const TOKEN_LABEL_GAP = 4
/** The space kept between the stage's edge and anything on it. */
const EDGE_INSET = 4
/** The space kept between two items that were pushed apart. */
const ITEM_GAP = 2
/** Pushes are resolved pairwise, so this bounds how long a crowded stage can take to settle. */
const MAX_ITERATIONS = 60
/**
 * How far down the map (as a fraction of its height) a token can be before its label goes above it
 * instead, so the label isn't pushed off the bottom of the stage.
 */
const LABEL_ABOVE_THRESHOLD = 0.85

/** The area of a square stage that a map is drawn in, letterboxed and centered. */
export interface StageMapBox {
  left: number
  top: number
  width: number
  height: number
}

/** Returns where a `mapWidth` x `mapHeight` map is drawn on a square stage of `stageSize`. */
export function stageMapBox(mapWidth: number, mapHeight: number, stageSize: number): StageMapBox {
  const aspect = mapWidth / mapHeight
  const width = Math.min(stageSize, stageSize * aspect)
  const height = Math.min(stageSize, stageSize / aspect)
  return { left: (stageSize - width) / 2, top: (stageSize - height) / 2, width, height }
}

/**
 * Returns the stage position (in pixels) of a point given in map pixels on a `mapWidth` x
 * `mapHeight` (in tiles) map drawn in `box`.
 */
export function mapPointToStage(
  box: StageMapBox,
  mapWidth: number,
  mapHeight: number,
  point: { x: number; y: number },
): { x: number; y: number } {
  return {
    x: box.left + (point.x / (mapWidth * 32)) * box.width,
    y: box.top + (point.y / (mapHeight * 32)) * box.height,
  }
}

/** Whether a token at `y` on the stage puts its label above itself rather than below. */
export function isTokenLabelAbove(box: StageMapBox, y: number): boolean {
  return (y - box.top) / box.height > LABEL_ABOVE_THRESHOLD
}

/** Something to place on the stage, centered on `x`, `y`. */
export type StageItem =
  | { kind: 'free'; key: string; x: number; y: number }
  | {
      kind: 'token'
      key: string
      x: number
      y: number
      labelWidth: number
      labelHeight: number
      labelAbove: boolean
    }

/** Where an item ended up: its center and, for a token, its label's top left corner. */
export interface PlacedStageItem {
  key: string
  x: number
  y: number
  label?: { left: number; top: number }
}

interface Rect {
  left: number
  top: number
  right: number
  bottom: number
}

interface Unit {
  item: StageItem
  x: number
  y: number
}

const clampValue = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

/**
 * Places the stage's items as close to their own positions as they can be while none overlap and
 * all stay inside a square stage of `stageSize`. A free location gives way to a token entirely,
 * while two of a kind share the push between them. A token's label slides sideways to stay inside
 * the stage.
 */
export function layOutStage(items: ReadonlyArray<StageItem>, stageSize: number): PlacedStageItem[] {
  const labelPosition = (unit: Unit) => {
    const item = unit.item
    if (item.kind !== 'token') {
      return undefined
    }
    return {
      left: clampValue(
        unit.x - item.labelWidth / 2,
        EDGE_INSET,
        stageSize - EDGE_INSET - item.labelWidth,
      ),
      top: item.labelAbove
        ? unit.y - TOKEN_SIZE / 2 - TOKEN_LABEL_GAP - item.labelHeight
        : unit.y + TOKEN_SIZE / 2 + TOKEN_LABEL_GAP,
    }
  }

  const clamp = (unit: Unit) => {
    const item = unit.item
    if (item.kind === 'free') {
      const half = FREE_LOCATION_SIZE / 2
      unit.x = clampValue(unit.x, EDGE_INSET + half, stageSize - EDGE_INSET - half)
      unit.y = clampValue(unit.y, EDGE_INSET + half, stageSize - EDGE_INSET - half)
    } else {
      const half = TOKEN_SIZE / 2
      const labelSpace = TOKEN_LABEL_GAP + item.labelHeight
      unit.x = clampValue(unit.x, EDGE_INSET + half, stageSize - EDGE_INSET - half)
      unit.y = item.labelAbove
        ? clampValue(unit.y, EDGE_INSET + half + labelSpace, stageSize - EDGE_INSET - half)
        : clampValue(unit.y, EDGE_INSET + half, stageSize - EDGE_INSET - half - labelSpace)
    }
  }

  const rects = (unit: Unit): Rect[] => {
    const item = unit.item
    if (item.kind === 'free') {
      const half = FREE_LOCATION_SIZE / 2
      return [
        { left: unit.x - half, top: unit.y - half, right: unit.x + half, bottom: unit.y + half },
      ]
    }
    const half = TOKEN_SIZE / 2
    const label = labelPosition(unit)!
    return [
      { left: unit.x - half, top: unit.y - half, right: unit.x + half, bottom: unit.y + half },
      {
        left: label.left,
        top: label.top,
        right: label.left + item.labelWidth,
        bottom: label.top + item.labelHeight,
      },
    ]
  }

  const units: Unit[] = items.map(item => ({ item, x: item.x, y: item.y }))
  units.forEach(clamp)

  for (let iteration = 0; iteration < MAX_ITERATIONS; iteration++) {
    let moved = false
    for (let i = 0; i < units.length; i++) {
      for (let j = i + 1; j < units.length; j++) {
        const a = units[i]
        const b = units[j]

        if (a.item.kind === 'free' && b.item.kind === 'free') {
          // Circles only need their centers apart.
          const dx = b.x - a.x
          const dy = b.y - a.y
          const distance = Math.hypot(dx, dy) || 0.001
          const needed = FREE_LOCATION_SIZE + ITEM_GAP - distance
          if (needed > 0.01) {
            moved = true
            const ux = dx / distance
            const uy = dy / distance
            a.x -= (ux * needed) / 2
            a.y -= (uy * needed) / 2
            b.x += (ux * needed) / 2
            b.y += (uy * needed) / 2
            clamp(a)
            clamp(b)
          }
          continue
        }

        // Otherwise the deepest overlap between any of the pair's rects is pushed out along its
        // shallower axis.
        let push: { axis: 'x' | 'y'; amount: number; sign: number } | undefined
        for (const ra of rects(a)) {
          for (const rb of rects(b)) {
            const overlapX = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left) + ITEM_GAP
            const overlapY = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top) + ITEM_GAP
            if (overlapX <= 0 || overlapY <= 0) {
              continue
            }
            const signX = rb.left + rb.right >= ra.left + ra.right ? 1 : -1
            const signY = rb.top + rb.bottom >= ra.top + ra.bottom ? 1 : -1
            const candidate =
              overlapX <= overlapY
                ? { axis: 'x' as const, amount: overlapX, sign: signX }
                : { axis: 'y' as const, amount: overlapY, sign: signY }
            if (!push || candidate.amount > push.amount) {
              push = candidate
            }
          }
        }
        if (!push) {
          continue
        }

        moved = true
        let shareA = 0.5
        if (a.item.kind === 'free' && b.item.kind === 'token') {
          shareA = 1
        } else if (a.item.kind === 'token' && b.item.kind === 'free') {
          shareA = 0
        }
        a[push.axis] -= push.sign * push.amount * shareA
        b[push.axis] += push.sign * push.amount * (1 - shareA)
        clamp(a)
        clamp(b)
      }
    }
    if (!moved) {
      break
    }
  }

  return units.map(unit => ({
    key: unit.item.key,
    x: unit.x,
    y: unit.y,
    label: labelPosition(unit),
  }))
}
