import { describe, expect, it } from 'vitest'
import { TILE_SOURCES, clampTileZoom, gibsDate, tileSourceUrl } from './tiles'

describe('satellite tile sources', () => {
  it('keeps Esri on its existing endpoint and higher zoom cap', () => {
    expect(tileSourceUrl('esri', 14, 8000, 12000, '2026-12-01')).toContain('arcgisonline.com')
    expect(clampTileZoom('esri', 20)).toBe(14)
  })

  it('builds GIBS daily imagery URLs with a valid tile matrix set', () => {
    const url = tileSourceUrl('modis', 3, 3, 4, '2026-12-01')
    expect(url).toContain('gibs.earthdata.nasa.gov/wmts/epsg3857/best/')
    expect(url).toContain('MODIS_Terra_CorrectedReflectance_TrueColor/default/2026-12-01/')
    expect(url).toContain('GoogleMapsCompatible_Level9/3/3/4.jpeg')
    expect(tileSourceUrl('viirs', 2, 1, 2, '2026-12-01')).toContain('VIIRS_SNPP_CorrectedReflectance_TrueColor')
    expect(clampTileZoom('modis', 14)).toBe(9)
  })

  it('uses yesterday in UTC for the daily product date', () => {
    expect(gibsDate(Date.UTC(2026, 11, 3, 12))).toBe('2026-12-02')
    expect(TILE_SOURCES.modis.attribution).toContain('NASA EOSDIS GIBS')
  })
})
