# EarthSim — 真实数据三维地球天气工作台

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Python 3.11+](https://img.shields.io/badge/python-3.11%2B-3776ab.svg)](https://www.python.org/)
[![Vue 3](https://img.shields.io/badge/Vue-3-42b883.svg)](https://vuejs.org/)
[![Three.js](https://img.shields.io/badge/Three.js-WebGL-049ef4.svg)](https://threejs.org/)
[![FastAPI](https://img.shields.io/badge/FastAPI-REST-009688.svg)](https://fastapi.tiangolo.com/)

[English](README.md)

![EarthSim 全球风场与昼夜分界](docs/shots/hero-globe.png)

**EarthSim 把真实发布的地球数据变成可交互的 WebGL 三维地球。** 在一个球面上探索全球预报、海浪、空气质量、实时灾害与人类基础设施：GPU 风粒子、体积云、真实太阳光照，以及任意位置的点击数值查询。

> 没有演示/模拟模式：所有可见图层都来自真实公开数据源，界面同时显示数据新鲜度和来源署名。

## 为什么选择 EarthSim

- **只用真实数据**：NOAA GFS/ECMWF IFS/HRRR/GEFS、NOAA 海浪与 OISST、CAMS、AWC METAR、USGS、OpenSky、GDACS/EONET/FIRMS 等，无 mock 数据。
- **一个地球，多层信息**：30+ 预报图层，另有河流、航线、电厂、海缆、火山、板块、站点、浮标、卫星与实时事件。
- **GPU 优先渲染**：WebGL2 ping-pong 粒子（默认 16,000，可调至 30,000）、体积云、着色器流光与辉光。
- **诚实的数据状态**：每个数据源标记 live/stale/missing 并显示时间；采集失败保留上一批已发布数据，不伪造。
- **本地优先、可自托管**：SQLite 目录、原子发布事务、ETag/304 资产，支持 Docker Compose 或 Windows/Linux 原生运行。

## 能看什么

| 类别 | 亮点 |
|---|---|
| 全球预报 | 10m 风、温度、湿度、气压、降水、CAPE/CIN、能见度、雪深、500hPa 场（[截图](docs/shots/final-temp2m.png)） |
| 海洋与大气 | 海浪、波向粒子、海温、3D 体积云、IFS 云分层、CAMS 气溶胶、GEFS 集合（[截图](docs/shots/wave-ocean-check.png)） |
| 夜侧特效 | NASA Black Marble 城市灯光、海运黄金航道、航线流光、真实太阳晨昏线（[截图](docs/shots/hero-night.png)） |
| 人文设施 | 34,935 座电厂光柱、4,000 条航线、1,633 条河流、海底光缆、机场/浮标（[截图](docs/shots/hero-layers.png)） |
| 实时事件 | 地震、航班、气旋、CME、极光、太阳风、GDACS/EONET 灾害、FIRMS 火点、卫星轨道（[截图](docs/shots/hero-realtime.png)） |
| 近景细节 | Esri 或 NASA GIBS MODIS/VIIRS 每日卫星影像 LOD、美国 HRRR 3km、局部 DEM 夸张、点击生成预报卡（[截图](docs/shots/07-county-zoom.png)） |

## 快速开始

### Docker Compose（推荐）

```bash
git clone https://github.com/younggis/earthsim-3d-weather.git
cd earthsim-3d-weather
cp .env.example .env
docker compose up -d --build
curl -fsS http://localhost:8080/api/v1/health
```

打开 <http://localhost:8080>。采集服务会自动刷新公开数据源；也可手动触发：

```bash
docker compose exec ingest-worker python -m earthsim.cli sources refresh --source noaa_gfs
docker compose exec ingest-worker python -m earthsim.cli sources refresh --source awc_metar
```

### 不使用 Docker

```bash
python -m pip install -e .
python -m earthsim.cli doctor
cd backend
python -m uvicorn earthsim.api.app:app --host 127.0.0.1 --port 8080
# 另一个终端抓取真实数据：
python -m earthsim.cli sources refresh --source noaa_gfs
python -m earthsim.cli sources refresh --source awc_metar
```

### 前端开发

```bash
cd apps/web
npm install
npm run dev     # http://127.0.0.1:5173，/api 代理到 8080
npm test
npm run build   # 产物写入 apps/web/dist，由 FastAPI 托管
```

## 数据来源

| 来源 | 用途 | 频率 / 说明 |
|---|---|---|
| NOAA GFS 0.25° | 全球预报场 | 约 4–5 小时一轮，默认 36 时效 |
| ECMWF IFS 0.25° | 模式对比地表场 | 公开 S3 |
| NOAA HRRR 3km | 美国区域高分辨率 LOD | 放大时自动叠加 |
| NOAA 海浪 / OISST | 海浪与日海温 | OISST 约滞后两周 |
| CAMS（Open-Meteo） | AOD / 沙尘 / PM2.5 | 5° 降采样可视化，可能遇到 IP 限流 |
| GEFS 0.5° | 集合均值 / 离散度 / 概率 | 概率为高斯近似 |
| AWC METAR、NDBC、OpenAQ | 站点、浮标、空气质量 | OpenAQ 需免费 API key |
| NASA EOSDIS GIBS | MODIS/VIIRS 每日真彩色卫星底图 | 公共 WMTS，无需 key，需署名 |
| USGS、OpenSky、NHC、GDACS、EONET、FIRMS、CelesTrak | 实时事件与卫星轨道 | 各源独立新鲜度阈值 |

完整 URL、署名与验证记录见 [docs/data-sources.md](docs/data-sources.md)。

## 架构

```mermaid
flowchart LR
  A[公开数据 API] --> B[采集适配器]
  B --> C[(SQLite 目录 + 资产)]
  C --> D[FastAPI /api/v1]
  D --> E[Vue 3 + Three.js 地球]
  E --> F[GPU 粒子 / 着色器 / 叠加层]
```

后端位于 `backend/earthsim`，前端位于 `apps/web`；静态公开数据资产打包在 `backend/earthsim/static`。

## 常见问题

**首次打开没有数据？** 执行上面的 `sources refresh`，并查看 `/api/v1/data-status`；每个源都有 live/stale/missing 标记。

**CAMS 返回 429？** Open-Meteo 公共配额共享，稍后重试即可；适配器与测试已就绪。

**卫星图层为空？** CelesTrak 可能返回 503。TLE 已持久化到磁盘，重启后会恢复上次成功的数据。

**空气质量站为空？** 设置 `EARTHSIM_OPENAQ_API_KEY`（免费）后刷新 `openaq`；未配置时界面会给出提示。

## 贡献与许可

欢迎 issue 与 PR：DWD ICON 全球模式（暂缓：其 GRIB 使用 UUID 二十面体网格，需外部网格文件重插值）、叙事化预设、可分享视角链接、离线导出等。本项目不抓取 Zoom Earth 的瓦片/API（其条款禁止抓取与镜像），而是直接接入相同的公开上游数据源。提交前请运行 `pytest` 与 `npm test && npm run build`。当前验证状态见 [docs/acceptance.md](docs/acceptance.md)。

MIT 许可，见 [LICENSE](LICENSE)。数据版权归各数据提供方所有，署名见 [docs/data-sources.md](docs/data-sources.md)。
