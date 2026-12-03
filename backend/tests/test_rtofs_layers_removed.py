"""The leftover RTOFS fixture layers are removed by migration."""
import sqlite3

from earthsim.catalog.db import migrate


def test_ocean_layers_and_rtofs_removed(tmp_path):
    db = tmp_path / "catalog.sqlite3"
    migrate(db)  # schema + version 2

    con = sqlite3.connect(str(db))
    con.execute("PRAGMA foreign_keys=ON")
    con.execute("DELETE FROM migrations WHERE version=2")
    con.execute("INSERT INTO datasets VALUES ('noaa-rtofs','noaa_rtofs','forecast','','demo','',1)")
    con.execute("INSERT INTO snapshots(snapshot_id,dataset_id,identity_key,state) VALUES ('noaa-rtofs-20261124','noaa-rtofs','x','published')")
    con.execute("INSERT INTO frames(frame_id,snapshot_id,layer_id,valid_time) VALUES ('noaa-rtofs-20261124-ocean_current','noaa-rtofs-20261124','ocean_current','2026-11-24T00:00:00Z')")
    con.execute("INSERT INTO assets(asset_id,frame_id,role,relative_path,media_type,sha256,bytes) VALUES ('a','noaa-rtofs-20261124-ocean_current','grid','derived/noaa-rtofs-20261124/x.bin','application/octet-stream','','4')")
    con.commit()
    con.close()

    migrate(db)  # reapply version 2

    con = sqlite3.connect(str(db))
    layers = {r[0] for r in con.execute('SELECT DISTINCT layer_id FROM frames')}
    assert not layers & {'ocean_current', 'ocean_mask', 'ocean_sst'}
    assert con.execute("SELECT count(*) FROM datasets WHERE dataset_id='noaa-rtofs'").fetchone()[0] == 0
    assert con.execute("SELECT count(*) FROM snapshots WHERE dataset_id='noaa-rtofs'").fetchone()[0] == 0
    assert con.execute("SELECT count(*) FROM source_status WHERE source_id='noaa_rtofs'").fetchone()[0] == 0
    con.close()
