"""NASA GEOS-CF v2 0.25° Zarr PM2.5 adapter unit tests."""
from datetime import datetime, timezone

import numpy as np
from numcodecs import Blosc

from earthsim.api.routes import LAYER_INFO
from earthsim.config import get_settings
from earthsim.fields import grid as gmod
from earthsim.ingest import geos_cf


def test_parse_time_origin():
    dt = geos_cf.parse_time_origin("hours since 2026-11-30 00:30:00")
    assert dt == datetime(2026, 11, 30, 0, 30, tzinfo=timezone.utc)


def test_decode_chunk_and_assemble_global_grid():
    codec = Blosc()
    tile_a = np.full((2, 1, 4, 4), 18.5, dtype=np.float32)
    tile_a[1, 0, 0, 0] = 1e15   # fill value -> NaN
    tile_a[1, 0, 0, 1] = -3.0   # negative -> NaN
    raw = codec.encode(tile_a.tobytes())
    decoded = geos_cf.decode_chunk(raw, (2, 1, 4, 4), dtype="<f4")
    assert np.allclose(decoded[0], 18.5)

    grid = geos_cf.assemble_global_grid(
        {(0, 0): decoded},
        ny=6, nx=6, cy=4, cx=4, t_index=1,
    )
    assert grid.shape == (6, 7)
    assert np.isnan(grid[0, 0])
    assert np.isnan(grid[0, 1])
    assert grid[0, 2] == np.float32(18.5)
    assert np.isnan(grid[0, 6])  # wrap seam copies column 0

    grid0 = geos_cf.assemble_global_grid(
        {(0, 0): decoded},
        ny=6, nx=6, cy=4, cx=4, t_index=0,
    )
    assert grid0[0, 0] == np.float32(18.5)
    assert grid0[0, 6] == np.float32(18.5)  # wrap seam copies column 0


def test_build_frames_and_registration():
    times = ["2026-12-05T07:30:00Z", "2026-12-05T08:30:00Z"]
    grids = [np.full((721, 1441), 12.25, dtype=np.float32) for _ in times]
    frames = geos_cf.build_frames(times, grids)
    assert len(frames) == 2
    assert {f["layer_id"] for f in frames} == {"geos_pm25"}
    path = get_settings().data_root / frames[0]["assets"][0]["relative_path"]
    arr = gmod.read_grid_binary(path, gmod.GridSpec.from_dict(frames[0]["grid"]), 1)
    assert arr.shape == (721, 1441, 1)
    assert arr[10, 20, 0] == np.float32(12.25)
    assert LAYER_INFO["geos_pm25"]["palette"] == "pm25"
