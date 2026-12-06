import { describe, it, expect } from 'vitest'
import {
  catmullRom,
  shouldUpsampleField,
  bicubicSample,
  upsampleScalarGrid,
} from './field'

describe('FieldLayer scalar bicubic upsampling', () => {
  it('upsamples coarse grids like 5° CAMS and skips native high-res grids', () => {
    expect(shouldUpsampleField(73, 36)).toBe(true)
    expect(shouldUpsampleField(360, 181)).toBe(true)
    expect(shouldUpsampleField(721, 361)).toBe(false)
    expect(shouldUpsampleField(1441, 721)).toBe(false)
  })

  it('reproduces linear ramps exactly and clamps bicubic overshoot', () => {
    expect(catmullRom(0, 10, 20, 30, 0.5)).toBeCloseTo(15, 6)
    // Sharp step [0, 0, 100, 100] should never dip negative after clamping.
    const grid = new Float32Array([
      0, 0, 100, 100,
      0, 0, 100, 100,
      0, 0, 100, 100,
      0, 0, 100, 100,
    ])
    for (const fx of [0.25, 0.5, 0.75, 1.25, 1.5, 1.75]) {
      const v = bicubicSample(grid, 4, 4, fx, 1.5, false)
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThanOrEqual(100)
    }
  })

  it('falls back cleanly near NaN cells and preserves aspect ratio on upsample', () => {
    const grid = new Float32Array(73 * 36).fill(12)
    grid[0] = Number.NaN
    const up = upsampleScalarGrid(grid, 73, 36, true, 146)
    expect(up.nx).toBe(146)
    expect(up.ny).toBe(72)
    // Interior remains smooth and exact at 12.
    expect(up.values[36 * up.nx + 73]).toBeCloseTo(12, 4)
  })
})
