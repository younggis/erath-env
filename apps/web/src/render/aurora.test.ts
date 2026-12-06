import { describe, it, expect } from 'vitest'
import { GLOBE_R } from './geo'
import { AURORA_R_IN, AURORA_R_OUT, auroraProbabilityByte } from './aurora'

describe('volumetric aurora helpers', () => {
  it('places the auroral shell cleanly above the globe surface', () => {
    expect(AURORA_R_IN).toBeGreaterThan(GLOBE_R)
    expect(AURORA_R_OUT).toBeGreaterThan(AURORA_R_IN)
  })

  it('normalises NOAA OVATION 0..100 probability to 0..255 bytes', () => {
    expect(auroraProbabilityByte(0)).toBe(0)
    expect(auroraProbabilityByte(50)).toBe(128)
    expect(auroraProbabilityByte(100)).toBe(255)
    expect(auroraProbabilityByte(150)).toBe(255)
    expect(auroraProbabilityByte(-5)).toBe(0)
    expect(auroraProbabilityByte(null)).toBe(0)
    expect(auroraProbabilityByte(undefined)).toBe(0)
    expect(auroraProbabilityByte(Number.NaN)).toBe(0)
  })
})
