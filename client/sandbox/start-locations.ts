import { ReadonlyDeep } from 'type-fest'
import { MapStartLocation } from '../../common/maps'

/**
 * How far from the map's center (as a fraction of the distance to its edge) a start location counts
 * as central, where no clock hour describes it.
 */
const CENTRAL_RADIUS = 0.15

/**
 * A map's start location with the name the sandbox setup shows for it. Every location of a map is
 * named the same way: by its clock hour when each one has an hour of its own, otherwise by its
 * number, 1 to N clockwise from the one nearest 12 o'clock.
 */
export type NamedStartLocation = MapStartLocation &
  ({ naming: 'clock'; hour: number } | { naming: 'numbered'; number: number })

/** The short label for `location`, as shown on the map: its clock hour or its number. */
export function startLocationLabel(location: NamedStartLocation): string {
  return String(location.naming === 'clock' ? location.hour : location.number)
}

/**
 * Names the start locations of a `width` x `height` (in tiles) map, leaving out any that lie off
 * the map. Returns them in the order they're listed in: by hour from 12 o'clock, or by number.
 */
export function nameStartLocations(
  locations: ReadonlyDeep<MapStartLocation[]>,
  width: number,
  height: number,
): NamedStartLocation[] {
  const centerX = width * 16
  const centerY = height * 16
  const placed = locations
    .filter(l => l.x >= 0 && l.x <= width * 32 && l.y >= 0 && l.y <= height * 32)
    .map(l => {
      const dx = l.x - centerX
      const dy = l.y - centerY
      // Degrees clockwise from straight up
      const angle = ((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360
      return {
        location: { slot: l.slot, x: l.x, y: l.y },
        angle,
        hour: Math.round(angle / 30) % 12 || 12,
        central: Math.hypot(dx / centerX, dy / centerY) < CENTRAL_RADIUS,
      }
    })

  const hours = new Set(placed.map(p => p.hour))
  if (hours.size === placed.length && !placed.some(p => p.central)) {
    return placed
      .sort((a, b) => (a.hour % 12) - (b.hour % 12))
      .map(p => ({ ...p.location, naming: 'clock', hour: p.hour }))
  }

  const byAngle = placed.sort((a, b) => a.angle - b.angle)
  const distanceFromTwelve = (angle: number) => Math.min(angle, 360 - angle)
  let first = 0
  byAngle.forEach((p, i) => {
    if (distanceFromTwelve(p.angle) < distanceFromTwelve(byAngle[first].angle)) {
      first = i
    }
  })
  return [...byAngle.slice(first), ...byAngle.slice(0, first)].map((p, i) => ({
    ...p.location,
    naming: 'numbered',
    number: i + 1,
  }))
}
