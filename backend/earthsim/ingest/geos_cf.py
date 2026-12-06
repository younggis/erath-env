"""NASA GEOS-CF v2 0.25° global surface PM2.5 adapter (keyless AWS S3 Zarr).

Reads the latest hourly analysis from NASA GMAO's public cloud-optimized Zarr
store (``s3://smce-geos-cf-public/geos-cf-v2-ana-latest.zarr``). The native
grid is 0.25° x 0.25° (1440x721, south-to-north, -180..179.75), 20x finer than
the 5° Open-Meteo CAMS sample. Only the final time-chunk (~15-40 MB across 435
Blosc/LZ4 tiles) is fetched per refresh.
"""
from __future__ import annotations

import hashlib
import logging
import math
import re
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
from typing import Any

import httpx
import numpy as np
from numcodecs import Blosc

from ..catalog import repository as repo
from ..config import get_settings
from ..fields import grid as gmod
from ..fields.timeutil import to_iso
from .base import IngestError, mark_failure, mark_success

log = logging.getLogger(__name__)

SOURCE_ID = "nasa_geos_cf"
DATASET_ID = "nasa-geos-cf"
ZARR_BASE = "https://smce-geos-cf-public.s3.amazonaws.com/geos-cf-v2-ana-latest.zarr"
VAR_NAME = "pm25_rh35"
LAYER_ID = "geos_pm25"
MAX_FRAMES = 4
MISSING_THRESHOLD = 1e10
GEOS_GRID = gmod.GridSpec(
    "EPSG:4326", nx=1441, ny=721, lon0=-180.0, lat0=-90.0,
    dx=0.25, dy=0.25, wrap_longitude=True,
)
BBOX = {"west": -180, "south": -90, "east": 180, "north": 90}

_UNITS_RE = re.compile(r"hours\s+since\s+(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})")
_BLOSC = Blosc()


def parse_time_origin(units: str) -> datetime:
    """Parse CF time units like ``hours since 2026-11-30 00:30:00`` as UTC."""
    m = _UNITS_RE.search(units or "")
    if not m:
        raise IngestError("BAD_TIME_UNITS", f"无法解析 GEOS-CF 时间基准：{units!r}")
    dt = datetime.strptime(f"{m.group(1)} {m.group(2)}", "%Y-%m-%d %H:%M:%S")
    return dt.replace(tzinfo=timezone.utc)


def decode_chunk(raw: bytes, shape: tuple[int, ...], dtype: str = "<f4") -> np.ndarray:
    """Decode one Blosc-compressed Zarr v2 chunk into a numpy array."""
    buf = _BLOSC.decode(raw)
    arr = np.frombuffer(buf, dtype=dtype)
    expected = int(np.prod(shape))
    if arr.size != expected:
        raise IngestError("BAD_CHUNK", f"GEOS-CF 分块长度不符：{arr.size} != {expected}")
    return arr.reshape(shape)


def assemble_global_grid(
    tiles: dict[tuple[int, int], np.ndarray],
    *,
    ny: int = 721,
    nx: int = 1440,
    cy: int = 50,
    cx: int = 50,
    t_index: int = 0,
) -> np.ndarray:
    """Stitch (jy, ix) spatial tiles for one time step into a (721, 1441) float32 grid."""
    out = np.full((ny, nx + 1), np.nan, dtype=np.float32)
    for (jy, ix), tile in tiles.items():
        y0 = jy * cy
        x0 = ix * cx
        y1 = min(ny, y0 + cy)
        x1 = min(nx, x0 + cx)
        if y0 >= ny or x0 >= nx:
            continue
        sub = tile[t_index, 0, : y1 - y0, : x1 - x0]
        out[y0:y1, x0:x1] = sub
    # Mask GEOS-CF fill values (~1e15) and non-physical negatives.
    bad = (~np.isfinite(out)) | (out >= MISSING_THRESHOLD) | (out < 0.0)
    out[bad] = np.nan
    out[:, nx] = out[:, 0]  # wrap seam at +180°
    return out


def fetch_latest(*, max_workers: int = 16, timeout: float = 30.0) -> tuple[list[str], list[np.ndarray]]:
    """Fetch the latest hourly PM2.5 0.25° grids from the public GEOS-CF v2 Zarr store."""
    headers = {"User-Agent": "earthsim/1.0 (local research simulator)"}
    limits = httpx.Limits(max_connections=max_workers + 4, max_keepalive_connections=max_workers + 4)
    with httpx.Client(timeout=timeout, follow_redirects=True, headers=headers, limits=limits) as client:
        r_meta = client.get(f"{ZARR_BASE}/.zmetadata")
        r_meta.raise_for_status()
        meta = r_meta.json().get("metadata") or {}

        t_arr_meta = meta.get("time/.zarray")
        t_attrs = meta.get("time/.zattrs") or {}
        v_meta = meta.get(f"{VAR_NAME}/.zarray")
        if not t_arr_meta or not v_meta:
            raise IngestError("BAD_ZARR", "GEOS-CF Zarr 元数据缺少 time 或 pm25_rh35")

        origin = parse_time_origin(t_attrs.get("units", ""))
        total_t = int(t_arr_meta["shape"][0])
        ct = int(v_meta["chunks"][0])
        clev = int(v_meta["chunks"][1])
        cy = int(v_meta["chunks"][2])
        cx = int(v_meta["chunks"][3])
        ny = int(v_meta["shape"][2])
        nx = int(v_meta["shape"][3])
        if (ny, nx) != (721, 1440):
            raise IngestError("BAD_GRID", f"GEOS-CF 网格尺寸异常：{(ny, nx)}")

        last_t = total_t - 1
        t_chunk_idx = last_t // ct
        t_in_chunk = last_t % ct

        r_t = client.get(f"{ZARR_BASE}/time/{t_chunk_idx}")
        r_t.raise_for_status()
        t_hours = decode_chunk(r_t.content, (ct,), dtype=t_arr_meta.get("dtype", "<i8"))

        start_idx = max(0, t_in_chunk - (MAX_FRAMES - 1))
        t_indices = list(range(start_idx, t_in_chunk + 1))
        times_iso = [to_iso(origin + timedelta(hours=int(t_hours[i]))) for i in t_indices]

        ny_chunks = math.ceil(ny / cy)
        nx_chunks = math.ceil(nx / cx)
        coords = [(jy, ix) for jy in range(ny_chunks) for ix in range(nx_chunks)]
        chunk_shape = (ct, clev, cy, cx)
        dtype = v_meta.get("dtype", "<f4")

        def _get_tile(coord: tuple[int, int]) -> tuple[tuple[int, int], np.ndarray]:
            jy, ix = coord
            url = f"{ZARR_BASE}/{VAR_NAME}/{t_chunk_idx}.0.{jy}.{ix}"
            resp = client.get(url)
            resp.raise_for_status()
            return coord, decode_chunk(resp.content, chunk_shape, dtype=dtype)

        tiles: dict[tuple[int, int], np.ndarray] = {}
        with ThreadPoolExecutor(max_workers=max_workers) as pool:
            futs = [pool.submit(_get_tile, c) for c in coords]
            for fut in as_completed(futs):
                coord, arr = fut.result()
                tiles[coord] = arr

    grids = [
        assemble_global_grid(tiles, ny=ny, nx=nx, cy=cy, cx=cx, t_index=ti)
        for ti in t_indices
    ]
    return times_iso, grids


def build_frames(times_iso: list[str], grids: list[np.ndarray]) -> list[dict[str, Any]]:
    if not times_iso or len(times_iso) != len(grids):
        raise IngestError("NO_FRAMES", "GEOS-CF 未生成有效帧")
    init_time = times_iso[-1]
    snap_id = f"nasa-geos-cf-{init_time[:13].replace('-', '').replace(':', '')}Z"
    frames: list[dict[str, Any]] = []
    for idx, (valid_time, values) in enumerate(zip(times_iso, grids)):
        fid = f"{snap_id}-{LAYER_ID}-f{idx:03d}"
        rel = f"derived/{snap_id}/{fid}.bin"
        path = get_settings().data_root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        gmod.write_grid_binary(path, values[:, :, None])
        dig = hashlib.sha256(path.read_bytes()).hexdigest()
        level = {"type": "surface", "value": 0, "unit": ""}
        fields = [{"id": LAYER_ID, "unit": "ug/m3"}]
        frames.append({
            "frame_id": fid, "layer_id": LAYER_ID, "level_type": "surface", "level_value": 0.0,
            "valid_time": valid_time, "bbox": BBOX,
            "grid": GEOS_GRID.to_dict(), "fields": fields,
            "manifest": {
                "schema_version": 1, "frame_id": fid, "snapshot_id": snap_id,
                "kind": "forecast", "source_id": SOURCE_ID, "layer_id": LAYER_ID,
                "init_time": init_time, "valid_time": valid_time, "level": level,
                "grid": gmod.describe_grid(GEOS_GRID), "fields": fields,
                "encoding": {"dtype": "float32", "missing": "nan"},
            },
            "assets": [{
                "asset_id": fid + "-bin", "role": "grid", "relative_path": rel,
                "media_type": "application/octet-stream", "sha256": dig,
                "bytes": path.stat().st_size,
            }],
        })
    return frames


def refresh() -> dict[str, Any]:
    try:
        times_iso, grids = fetch_latest()
        frames = build_frames(times_iso, grids)
        init_time = times_iso[-1]
        snap_id = frames[0]["manifest"]["snapshot_id"]
        repo.ensure_dataset(
            DATASET_ID, SOURCE_ID, "forecast",
            "NASA GEOS-CF v2 全球 PM2.5（0.25° 高分辨率，免密公开 Zarr）",
            "NASA GMAO GEOS-CF v2",
            "https://gmao.gsfc.nasa.gov/weather_prediction/GEOS-CF/",
        )
        active = repo.get_active_snapshot(DATASET_ID)
        publish = not (active and active.get("init_time") and init_time < active["init_time"])
        snapshot = {
            "snapshot_id": snap_id, "dataset_id": DATASET_ID, "identity_key": init_time,
            "init_time": init_time, "payload_version": "1", "state": "published",
            "published_at": to_iso(datetime.now(timezone.utc)),
            "details": {
                "source_url": ZARR_BASE,
                "resolution": "0.25° x 0.25° (1441x721)",
                "variable": VAR_NAME,
            },
        }
        repo.insert_snapshot(snapshot, frames, publish=publish)
        mark_success(SOURCE_ID, {"init_time": init_time, "frames": len(frames), "publish": publish})
        return {"ok": True, "snapshot_id": snap_id, "init_time": init_time,
                "frames": len(frames), "publish": publish}
    except Exception as e:  # noqa: BLE001
        err = e if isinstance(e, IngestError) else IngestError("FETCH_FAILED", str(e))
        mark_failure(SOURCE_ID, err)
        return {"ok": False, "error": err.code}
