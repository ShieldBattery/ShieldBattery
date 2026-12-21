import { describe, expect, test } from 'vitest'
import { scenarioImageCrop } from './scenario-image-crop'

describe('client/scenarios/scenario-image-crop/scenarioImageCrop', () => {
  test('centres a square with a margin on the units', () => {
    // A 128x128 map is 4096 pixels on a side; the units span 640x320 pixels
    expect(
      scenarioImageCrop({ left: 1000, top: 2000, right: 1640, bottom: 2320 }, 128, 128),
    ).toEqual({ left: 1000 + 320 - 512, top: 2000 + 160 - 512, size: 640 + 384 })
  })

  test('shows at least 24 tiles around units close together', () => {
    expect(
      scenarioImageCrop({ left: 2000, top: 2000, right: 2000, bottom: 2000 }, 128, 128),
    ).toEqual({ left: 2000 - 384, top: 2000 - 384, size: 768 })
  })

  test('keeps the crop on the map near its edges', () => {
    expect(
      scenarioImageCrop({ left: 3800, top: 3900, right: 4000, bottom: 4050 }, 128, 128),
    ).toEqual({ left: 4096 - 768, top: 4096 - 768, size: 768 })
    expect(scenarioImageCrop({ left: 10, top: 20, right: 30, bottom: 40 }, 128, 128)).toEqual({
      left: 0,
      top: 0,
      size: 768,
    })
  })

  test("is no wider than the map's shorter side", () => {
    // A 128x64 map, with units from one end to the other
    expect(scenarioImageCrop({ left: 100, top: 1000, right: 4000, bottom: 1100 }, 128, 64)).toEqual(
      { left: 2050 - 1024, top: 0, size: 2048 },
    )
  })

  test('is left out where the units stand is unknown', () => {
    expect(scenarioImageCrop(undefined, 128, 128)).toBeUndefined()
  })
})
