import { describe, it, expect } from 'vitest'
import {
  TRAIL_SEGMENTS,
  windTrailHistorySize,
  isTrailJump,
} from './windTrails'

describe('world-space wind trail helpers', () => {
  it('computes history target size within WebGL2 texture limits up to 30k particles', () => {
    expect(windTrailHistorySize(91, 91)).toEqual({
      width: 91 * TRAIL_SEGMENTS,
      height: 91,
    })
    const max30k = windTrailHistorySize(174, 173)
    expect(max30k.width).toBe(174 * TRAIL_SEGMENTS)
    expect(max30k.width).toBeLessThanOrEqual(2048)
    expect(max30k.height).toBe(173)
  })

  it('detects particle respawn via age wrap', () => {
    expect(isTrailJump(120, 35, 120.2, 35.1, 0.45, 0.44)).toBe(false)
    expect(isTrailJump(120, 35, -40, -10, 0.01, 0.96)).toBe(true)
  })

  it('treats antimeridian crossings as continuous rather than jumps', () => {
    expect(isTrailJump(-179.6, 42.0, 179.7, 42.1, 0.50, 0.49)).toBe(false)
    expect(isTrailJump(179.5, 42.0, -179.8, 42.0, 0.50, 0.49)).toBe(false)
    expect(isTrailJump(10.0, 20.0, 55.0, -10.0, 0.50, 0.49)).toBe(true)
  })
})
