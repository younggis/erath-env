# EarthSim — Real-Data 3D Earth Weather Workstation

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Python 3.11+](https://img.shields.io/badge/python-3.11%2B-3776ab.svg)](https://www.python.org/)
[![Vue 3](https://img.shields.io/badge/Vue-3-42b883.svg)](https://vuejs.org/)
[![Three.js](https://img.shields.io/badge/Three.js-WebGL-049ef4.svg)](https://threejs.org/)
[![FastAPI](https://img.shields.io/badge/FastAPI-REST-009688.svg)](https://fastapi.tiangolo.com/)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](#contributing)

[简体中文](README.zh-CN.md)

![EarthSim globe with global wind particles and day/night terminator](docs/shots/hero-globe.png)

**EarthSim turns live, published Earth data into an interactive WebGL planet.** Explore global forecasts, ocean waves, air quality, realtime hazards and human infrastructure on one 3D globe — with GPU particle wind, volumetric clouds, real solar lighting, and click-to-query values at any location.

> No synthetic demo mode: every visible layer comes from a real public data source, with freshness and attribution shown in the UI.

## Why EarthSim

- **Real data only** — NOAA GFS/ECMWF IFS/HRRR/GEFS, NOAA Wave & OISST, CAMS, AWC METAR, USGS, OpenSky, GDACS/EONET/FIRMS and more. No mock or demo datasets.
- **One globe, many layers** — 30+ forecast layers, plus rivers, shipping lanes, power plants, submarine cables, volcanoes, tectonic plates, stations, buoys, satellites and realtime events.
- **GPU-first rendering** — WebGL2 ping-pong particle simulation (16,000 by default, up to 30,000), volumetric clouds, shader-driven glow arcs and additive effects.
- **Honest about freshness** — every source is classified as live / stale / missing with age and timestamps; failures keep the last published batch instead of faking data.
- **Local-first and self-hosted** — SQLite catalog, atomic publish transactions, ETag/304 assets, Docker Compose or plain Python on Windows/Linux.

## What you can explore

| Category | Highlights |
|---|---|
| Global forecasts | 10 m wind, temperature, humidity, pressure, precipitation, CAPE/CIN, visibility, snow, 500 hPa fields ([screenshot](docs/shots/final-temp2m.png)) |
| Ocean & atmosphere | Waves, wave drift, SST, 3D volumetric cloud, IFS cloud layers, CAMS AOD/dust/PM2.5, GEFS ensembles ([screenshot](docs/shots/wave-ocean-check.png)) |
| Night-side effects | NASA Black Marble city lights, golden shipping lanes, glowing flight arcs, real sun-driven terminator ([screenshot](docs/shots/hero-night.png)) |
| Human infrastructure | 34,935 power plants as capacity-scaled pillars, 4,000 flight routes, 1,633 rivers, submarine cables, airports/buoys ([screenshot](docs/shots/hero-layers.png)) |
| Realtime events | Earthquakes, flights, cyclones, CME, aurora, solar wind, GDACS/EONET hazards, FIRMS fires, satellite orbits ([screenshot](docs/shots/hero-realtime.png)) |
| Close-up detail | Esri World Imagery or NASA GIBS MODIS/VIIRS daily imagery LOD tiles, HRRR 3 km over CONUS, local DEM exaggeration, click-to-query forecast cards ([screenshot](docs/shots/07-county-zoom.png)) |

## Quick start

### Docker Compose (recommended)

```bash
git clone https://github.com/younggis/earthsim-3d-weather.git
cd earthsim-3d-weather
cp .env.example .env
docker compose up -d --build
curl -fsS http://localhost:8080/api/v1/health
```

Open <http://localhost:8080>. The ingest worker refreshes public sources automatically. To trigger a source manually:

```bash
docker compose exec ingest-worker python -m earthsim.cli sources refresh --source noaa_gfs
docker compose exec ingest-worker python -m earthsim.cli sources refresh --source awc_metar
```

### Without Docker (Windows / Linux)

```bash
python -m pip install -e .
python -m earthsim.cli doctor
cd backend
python -m uvicorn earthsim.api.app:app --host 127.0.0.1 --port 8080
# in another terminal, fetch real data:
python -m earthsim.cli sources refresh --source noaa_gfs
python -m earthsim.cli sources refresh --source awc_metar
```

### Frontend development

```bash
cd apps/web
npm install
npm run dev     # http://127.0.0.1:5173, /api proxied to :8080
npm test
npm run build   # writes apps/web/dist, served by FastAPI
```

## Data sources

| Source | Use | Cadence / note |
|---|---|---|
| NOAA GFS 0.25° | Global forecast fields | ~4–5 h cycles; 36 h lead by default |
| ECMWF IFS 0.25° | Surface comparison fields | Open data S3 |
| NOAA HRRR 3 km | CONUS high-resolution LOD | Automatic zoom-in overlay |
| NOAA GFS-Wave / OISST | Waves and daily sea surface temperature | OISST lags ~2 weeks (AVHRR-only) |
| CAMS via Open-Meteo | AOD / dust / PM2.5 | 5° downsampled visualization; IP quota may apply |
| GEFS 0.5° | Ensemble mean / spread / probability | Probability is a Gaussian approximation |
| AWC METAR, NDBC, OpenAQ | Stations, buoys, air quality | OpenAQ requires a free API key |
| NASA EOSDIS GIBS | MODIS/VIIRS daily true-colour satellite basemap | Public WMTS, no key, attribution required |
| USGS, OpenSky, NHC, GDACS, EONET, FIRMS, CelesTrak | Realtime events and orbits | Per-source freshness thresholds |

Full details, URLs and attributions: [docs/data-sources.md](docs/data-sources.md).

## Architecture

```mermaid
flowchart LR
  A[Public data APIs] --> B[Ingest adapters]
  B --> C[(SQLite catalog + assets)]
  C --> D[FastAPI /api/v1]
  D --> E[Vue 3 + Three.js globe]
  E --> F[GPU particles / shaders / overlays]
```

Backend: `backend/earthsim` (FastAPI, catalog, ingest, fields). Frontend: `apps/web` (Vue 3, TypeScript, Three.js). Static public-data assets are bundled under `backend/earthsim/static`.

## API at a glance

```bash
curl http://localhost:8080/api/v1/health
curl http://localhost:8080/api/v1/layers
curl 'http://localhost:8080/api/v1/sample?frame_id=<frame>&lon=139.7&lat=35.6'
curl http://localhost:8080/api/v1/data-status
```

All list endpoints are sorted and bounded; binary/JSON assets use opaque IDs with ETag and immutable-style cache headers.

## Performance

- GPU particle simulation state lives in floating-point textures; the CPU does not iterate particles per frame.
- Additive glow layers are batched into single draw calls (flight arcs, cables, rivers, stations).
- Quality tiers auto-adjust pixel ratio, clouds and bloom based on a rolling FPS estimate; WebGL2 fallback keeps the globe usable without `EXT_color_buffer_float`.

## FAQ

**No data on first launch?** Run the `sources refresh` commands above and check `/api/v1/data-status`. Sources show live/stale/missing explicitly.

**CAMS returns 429?** The public Open-Meteo quota is shared; retry later. The adapter and tests are ready.

**Satellites empty?** CelesTrak can return 503. TLEs are persisted to disk, so the last good set survives restarts and is shown when available.

**Air-quality stations empty?** Set `EARTHSIM_OPENAQ_API_KEY` (free) and refresh `openaq`; the UI explains this when the key is missing.

## Roadmap / Contributing

Ideas welcome: DWD ICON global model (deferred for now — its GRIB uses a UUID icosahedral grid needing external grid remapping), story-mode presets, shareable view links, and offline exports. We do not consume Zoom Earth's tiles/API: its terms prohibit scraping/mirroring, so we integrate the same public upstream providers directly instead. See [docs/acceptance.md](docs/acceptance.md) for current verification status. Issues and pull requests are welcome — please run `pytest` and `npm test && npm run build` before submitting.

## License

MIT — see [LICENSE](LICENSE). Data belongs to its respective providers; see [docs/data-sources.md](docs/data-sources.md) for attribution.
