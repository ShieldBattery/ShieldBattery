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
 * How far down the stage (as a fraction of its size) a token can be before its label goes above it
 * instead, so the label isn't pushed off the bottom of the stage. Measured against the stage rather
 * than the map, so a letterboxed map's tokens keep their labels below while there is room.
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

/** Whether a token at `y` on a stage of `stageSize` puts its label above itself rather than below. */
export function isTokenLabelAbove(y: number, stageSize: number): boolean {
  return y / stageSize > LABEL_ABOVE_THRESHOLD
}

/**
 * Something to place on the stage, centered on `x`, `y`. A token without a label has a
 * `labelWidth` and `labelHeight` of 0.
 */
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
 * The angle between neighbours on the spiral that items sharing one point are first spread along,
 * which keeps any number of them from lining up.
 */
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))
/** How far apart (in pixels) successive items on that spiral start out. */
const SPREAD_STEP = 0.5
/** The angle step (in degrees) of the search for a clear spot for a free location. */
const SEARCH_ANGLE_STEP = 10

/** Whether two rects are closer than {@link ITEM_GAP}, give or take rounding. */
const rectsOverlap = (a: Rect, b: Rect) => {
  const gap = ITEM_GAP - 0.01
  return (
    a.left < b.right + gap &&
    b.left < a.right + gap &&
    a.top < b.bottom + gap &&
    b.top < a.bottom + gap
  )
}

/**
 * Places the stage's items as close to their own positions as they can be while none overlap and
 * all stay inside a square stage of `stageSize`. A free location gives way to a token entirely,
 * while two of a kind share the push between them. A token's label slides sideways to stay inside
 * the stage. Items on exactly the same point are spread around it, and a free location that
 * pushing leaves overlapping something (e.g. wedged between two tokens) moves to the nearest spot
 * where it overlaps nothing.
 */
export function layOutStage(items: ReadonlyArray<StageItem>, stageSize: number): PlacedStageItem[] {
  const labelPosition = (unit: Unit) => {
    const item = unit.item
    if (item.kind !== 'token' || !item.labelWidth || !item.labelHeight) {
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
      const labelSpace =
        item.labelWidth && item.labelHeight ? TOKEN_LABEL_GAP + item.labelHeight : 0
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
    const result = [
      { left: unit.x - half, top: unit.y - half, right: unit.x + half, bottom: unit.y + half },
    ]
    const label = labelPosition(unit)
    if (label) {
      result.push({
        left: label.left,
        top: label.top,
        right: label.left + item.labelWidth,
        bottom: label.top + item.labelHeight,
      })
    }
    return result
  }

  const units: Unit[] = items.map(item => ({ item, x: item.x, y: item.y }))
  units.forEach(clamp)

  // Pushes act along the line between two items, which items on the same point don't have, so
  // they're first spread a little around that point.
  const samePoint = new Map<string, Unit[]>()
  for (const unit of units) {
    const point = `${unit.x.toFixed(2)},${unit.y.toFixed(2)}`
    samePoint.set(point, [...(samePoint.get(point) ?? []), unit])
  }
  for (const group of samePoint.values()) {
    if (group.length < 2) {
      continue
    }
    group.forEach((unit, i) => {
      unit.x += Math.cos(i * GOLDEN_ANGLE) * (i + 1) * SPREAD_STEP
      unit.y += Math.sin(i * GOLDEN_ANGLE) * (i + 1) * SPREAD_STEP
      clamp(unit)
    })
  }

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

  // A free location caught between items that push it opposite ways (two tokens, or a token and
  // the stage's edge) can still overlap one of them once the pushes run out. It searches outward
  // from where it ended up for the nearest spot that's clear of everything, and stays put only if
  // there's none.
  const overlapsAnother = (unit: Unit) => {
    const own = rects(unit)
    return units.some(other => {
      if (other === unit) {
        return false
      } else if (other.item.kind === 'free') {
        // Two circles only need their centers apart, as above.
        return Math.hypot(other.x - unit.x, other.y - unit.y) < FREE_LOCATION_SIZE + ITEM_GAP - 0.01
      } else {
        return rects(other).some(r => own.some(o => rectsOverlap(o, r)))
      }
    })
  }
  const freeHalf = FREE_LOCATION_SIZE / 2
  const minCoord = EDGE_INSET + freeHalf
  const maxCoord = stageSize - EDGE_INSET - freeHalf
  for (const unit of units) {
    if (unit.item.kind !== 'free' || !overlapsAnother(unit)) {
      continue
    }
    const startX = unit.x
    const startY = unit.y
    let found = false
    for (let radius = 1; radius < stageSize && !found; radius++) {
      for (let angle = 0; angle < 360; angle += SEARCH_ANGLE_STEP) {
        const x = startX + Math.cos((angle * Math.PI) / 180) * radius
        const y = startY + Math.sin((angle * Math.PI) / 180) * radius
        if (x < minCoord || x > maxCoord || y < minCoord || y > maxCoord) {
          continue
        }
        unit.x = x
        unit.y = y
        if (!overlapsAnother(unit)) {
          found = true
          break
        }
      }
    }
    if (!found) {
      unit.x = startX
      unit.y = startY
    }
  }

  return units.map(unit => ({
    key: unit.item.key,
    x: unit.x,
    y: unit.y,
    label: labelPosition(unit),
  }))
}
