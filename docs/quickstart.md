# Quick Start / 启动与操作手册

EarthSim 是一个**本地三维地球天气工作台**：全球预报图层 + 实时事件/空间天气 + 机场观测 + 静态专题图层。项目只接入真实公开数据源，不提供演示模式。

区域物理模拟（WPS/WRF）与卫星云图图层已移除。

## 1. 最快路径：Docker Compose（WSL 2 / Linux）

```bash
git clone https://github.com/younggis/earthsim-3d-weather.git
cd earthsim-3d-weather
cp .env.example .env
docker compose config          # 检查配置
docker compose up -d --build
curl -fsS http://localhost:8080/api/v1/health
```

打开 <http://localhost:8080>。右上角显示「● 在线」；如果初次进入没有数据，说明采集还在进行或上游暂不可用。

常用采集命令：

```bash
docker compose exec ingest-worker python -m earthsim.cli sources probe
docker compose exec ingest-worker python -m earthsim.cli sources refresh --source noaa_gfs
docker compose exec ingest-worker python -m earthsim.cli sources refresh --source awc_metar
docker compose exec ingest-worker python -m earthsim.cli sources refresh --source gfs_volume
docker compose exec ingest-worker python -m earthsim.cli sources refresh --source realtime_all
```

- `api` 只绑定宿主机 `127.0.0.1:8080`，与前端同源。
- `ingest-worker` 随 api 启动，各源定时并发采集；慢源不阻塞快源，同源在途任务去重。
- 修改 `.env` 后执行 `docker compose up -d` 重建受影响容器；数据卷 `earth_data` 保留。

## 2. Windows 11 本机（不依赖 Docker）

需要 Python 3.11+（fastapi / uvicorn / pydantic / httpx / numpy / pytest；解码预报可选 eccodes）。

```powershell
python -m pip install -e .
python -m earthsim.cli doctor          # catalog 应为 ok
cd backend
python -m uvicorn earthsim.api.app:app --host 127.0.0.1 --port 8080
```

另开一个终端抓取首批数据：

```powershell
python -m earthsim.cli sources refresh --source noaa_gfs
python -m earthsim.cli sources refresh --source awc_metar
```

浏览器打开 <http://localhost:8080>。Windows 无 `/data` 时数据自动写入仓库下 `.local-data/`。

## 3. 前端热更新开发

```bash
cd apps/web
npm install
npm run dev          # http://127.0.0.1:5173，/api 自动代理到 8080
npm test             # Vitest
npm run build        # 产物写入 apps/web/dist，由 FastAPI 同源托管
```

## 4. 进入之后看什么

1. **默认图层**：10 m 风 + 风粒子/GPU/拖尾（切换图层会自动关闭上一层专属特效）。
2. **左侧图层面板**：预报图层、显示设置、观测与事件、静态专题图层、视觉特效、实时数据源。
3. **点击地球**：右侧显示当前图层的点位数值与全部时效曲线（`/api/v1/sample`）。
4. **时间轴**：播放/倍率/缺帧提示；太阳直射点按真实 UTC 每帧计算。
5. **推荐组合**：夜间灯光 + 海运黄金航道 + 航线流光；或高清瓦片 + HRRR 3km 看区域细节。

## 5. 可选数据源配置

| 数据源 | 配置 | 说明 |
|---|---|---|
| OpenAQ 空气质量 | `EARTHSIM_OPENAQ_API_KEY` | 需要免费 key；未配置时界面给出提示 |
| NASA FIRMS 火点 | `EARTHSIM_FIRMS_MAP_KEY` | 需要免费 MAP_KEY；未配置时 EONET 野火仍可用 |
| CAMS 空气质量 | 无需 key | Open-Meteo 公共配额可能返回 429，稍后重试 |
| CelesTrak 卫星 | 无需 key | 上游 503 时会使用上次持久化的 TLE |
| NASA GIBS 卫星底图 | 无需 key | 在「高清卫星瓦片」中切换 Esri / MODIS / VIIRS，需保留署名 |

## 6. 常见诊断

| 表现 | 处理 |
|---|---|
| 地球在、天气无数据 | 看 `/api/v1/sources` 与活动快照；执行 `sources refresh --source noaa_gfs` |
| GFS 最近周期 404 | `sources probe` 看候选周期；回退上一完整批次；检查 lead hour |
| 上游 429/503 | 看 source details 的 Retry-After 与在途任务数，不要并发重复刷新 |
| 站点为空/过期 | 核对 ICAO、报告时刻与 204；看保留的最近一条历史观测 |
| 卫星轨道为空 | CelesTrak 可能 503；确认 `air-quality`/`celestrak` 源状态 |
| 颜色/位置/风向异常 | 用已知样点与反经线核对；点查显示气象来向，粒子箭头表示吹往方向 |
| 区域场被拉伸到全球 | HRRR 走独立 bbox 贴片路径；确认 manifest 带正确 bbox |
| 3D 体积云不显示 | 需 WebGL2；确认左侧开关与云密度；该图层是 RH 代理，不是真实云水 |

## 7. 导出与清理

- 点位数值：点击地球，右侧详情面板显示数值、单位与有效时刻。
- 资产（格网二进制、PNG、体数据）通过 `/api/v1/assets/{asset_id}` 交付，带 ETag 与 immutable 缓存头。
- 清理前先 `python -m earthsim.cli catalog cleanup --dry-run`；活动批次与读取中的快照受保护。

## 8. 验证命令

```bash
# 后端（backend/ 目录）
python -m pytest -q

# 前端
cd apps/web
npm test -- --run
npm run build
```

逐条验收与证据见 [acceptance.md](acceptance.md)；数据来源见 [data-sources.md](data-sources.md)；项目总览见 [../README.md](../README.md)。
