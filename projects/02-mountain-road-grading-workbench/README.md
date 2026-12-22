# 02 · 山地道路纵坡多物理场仿真、凸帕累托优化与实时竖向雕塑工作台

本目录为 **Micro-CIM AI Lab** 的第 02 号完整实践案例，聚焦丘陵山地校园及大型规划片区的道路竖向设计高频痛点：如何在地形高差超过 `60 m` 的复杂山地路网中，打通**纵坡合规校验、三维雨水汇流与凹点内涝诊断、土方挖填与周边场地台地断层衔接、无障碍/消防可达性评估**四维物理场，并在浏览器端实现 **60fps 弹性约束联动雕塑** 与 **60fps 凸帕累托前沿流形滑控寻优**。

> **在线体验（GitHub Pages 静态离线版）**：[打开 02 号 3D 山地道路坡度工作台](../../docs/02-mountain-road-grading-workbench/index.html)  
> **脱敏说明**：本案例所有项目名称、行政区划、周边市政路名均已脱敏；平面坐标已做原点归零处理（`origin_x = 0, origin_y = 0`），高程已平移至相对局部高程基准（保留 1:1 真实工程尺度与 100% 物理等价性），不含任何原始商业项目 `.dwg`/`.dxf` 文件。

---

## 一、示范区场地规模与基准诊断

- **真实山地尺度（已脱敏）**：用地 `61.95 ha`（929.2 亩），自然地形高差 `64.26 m`（最大自然坡度 `32.22%`），由 `10,159` 个实测高程点构建连续 Delaunay TIN 地形场与 `1,120` 条 1m/5m 等高线。
- **拓扑自愈路网**：`49` 个连通拓扑路口（含 `5` 处对外市政/校园出入口）、`62` 条路段、`20` 条连续道路走廊；严格区分 `34` 处已标注道路竖向控制点（设计段 `2,699.4 m`）与未标注原地形段（`3,715.4 m`），并耦合 `133` 处路外周边场地台地标高。
- **基准方案四维诊断**：设计段合规率 `88.2%`（30/34），检出 `4` 处 `< 0.3%` 平坡排水预警与 `4` 处 **V 型凹点内涝陷阱**，总挖填方 `46.6k m³`（挖 `15.3k` / 填 `31.3k`）、高边坡挡墙风险 `393.5 m`、路地断层 `10` 处、轮椅无障碍可达 `59.2%`、消防可达 `51.0%`。

---

## 二、核心架构与算法特性（Spatial-Constraint CIM OS v2.0）

1. **四维多物理场耦合空间透镜**
   - **纵坡合规透镜**：内置 GB 50352 / 消防 `≤ 8%` / 校园慢行 / 最小排水 `≥ 0.3%` / 连续陡坡坡长与变坡差 `Δi` 校验，三维实时渲染红蓝挖填立体幕墙。
   - **三维雨水汇流透镜**：构建有向道路汇流拓扑并动画渲染顺坡汇流水珠，精准识别单段坡度 `> 0.3%` 但双向汇聚仍会积水的 **V 型凹点内涝陷阱**。
   - **土方与路地衔接透镜**：梯形断面土方积分、挡土墙风险带（`|ΔZ| > 2.5 m`），并与周边 `133` 处场地台地建立三维高差桥接线，标红路地断层。
   - **校园可达性透镜**：从 `5` 处对外出入口扩散求解消防车（`≤ 8%`）、无障碍轮椅（`≤ 8.33%`）与骑行舒适可达覆盖率，定位阻断卡点。
2. **60fps 弹性约束联动雕塑（Elastic Sculpt）**
   - 在底部 2D 纵断面或 3D 场景垂直拖拽控制点时，前端 Projected Gauss-Seidel（PGS）投影器以 `< 0.1 ms` 让周边未锁定节点在国标最大/最小纵坡约束内平滑联动；同时支持单点独立精调、沿路点击插入变坡点以及山地自适应智能分坡（Auto-PI + 展线长度估算）。
3. **60fps 凸帕累托前沿流形（Convex Pareto Manifold）**
   - 后端 SciPy 凸二次规划结合标量势能无环排水定向，在同一线性可行多面体上求解「土方均衡 / 校园平顺 / 最小改动」极点；依据凸多面体闭性定理，前端在三角重心面板内任意拖拽均以 60fps 实时形变全网且 **100% 数学保证严格合规**。
   - 经全量单元测试（50 组随机 Dirichlet 重心采样）验证零越界：

| 优化预设（已标注路网） | 求解耗时 | 设计段合规率 | 最大纵坡 | 挖填总土方 | 相对基准土方变化 |
|---|---:|---:|---:|---:|---:|
| **原始基准方案** | — | 88.2% | 6.43% | 46.6k m³ | — |
| **合规最小改动** | ~25 ms | **100.0%** | 7.98% | 35.7k m³ | **-23.4%** |
| **土方均衡优先** | ~25 ms | **100.0%** | 7.98% | **31.2k m³** | **-33.0%** |
| **校园慢行平顺** | ~25 ms | **100.0%** | **5.98%** | 47.1k m³ | +1.1% |

4. **`⌘K` 中文空间规划意图编译器**
   - 按 `Ctrl+K` 输入自然语言规划指令（如“锁定市政东大道入口，主干道最大坡度压到 5%，按土方均衡优化”），离线即时编译为节点锁定、规则修改、透镜切换或求解动作。

---

## 三、目录清单

```text
02-mountain-road-grading-workbench/
├── README.md                              # 项目说明与复现指南
├── start.ps1                              # Windows 一键启动前后端脚本
├── data/
│   └── campus_site_desensitized.json      # 全脱敏独立三维场地快照（默认加载，无需 CAD/AutoCAD）
├── backend/
│   ├── app/
│   │   ├── api/routes.py                  # FastAPI 接口（/project, /evaluate, /optimize, /pareto, /auto-pi, /intent, /export/csv）
│   │   ├── cad/                           # 脱敏快照加载器 + 可选 DWG/DXF 解析与拓扑清洗管线
│   │   └── kernel/                        # 四维物理场评估、SciPy 凸帕累托求解器、梯度杠杆处方、意图编译器
│   ├── tests/                             # 12 项全自动单元测试（脱敏不变量 / 四维物理 / 50 组帕累托凸性验证 / 意图编译）
│   └── requirements.txt
├── frontend/
│   └── src/
│       ├── cim-3d/CampusScene.ts          # Three.js 三维地形、填挖幕墙、汇流水珠、台地断层场景引擎
│       ├── engine/                        # 浏览器端 4 物理场镜像、PGS 弹性雕塑、凸帕累托插值与离线演示引擎
│       └── components/                    # 透镜切换器、纵断面雕塑坞、帕累托三角面板、意图指令板
└── scripts/
    └── build_static_demo.py               # 从脱敏快照重新生成 GitHub Pages 静态预计算数据
```

---

## 四、本地快速启动与测试

### 1. 直接在线体验（零安装）
直接打开 GitHub Pages 静态演示页 `docs/02-mountain-road-grading-workbench/index.html`（内置预计算 SciPy 精确帕累托极点与浏览器端约束投影求解回退）。

### 2. 本地全栈启动（完整 FastAPI + SciPy 实时求解 + 可选 CAD 上传）
```powershell
# 安装后端依赖（Python >= 3.10）
cd projects/02-mountain-road-grading-workbench/backend
pip install -r requirements.txt

# 安装前端依赖（Node.js >= 20）
cd ../frontend
npm install

# 一键启动（或分终端运行 uvicorn + npm run dev）
cd ..
.\start.ps1
```
- 前端地址：`http://127.0.0.1:5173`
- 后端 API 文档：`http://127.0.0.1:8000/docs`
- 默认直接加载 `data/campus_site_desensitized.json`，无需安装 AutoCAD；如需解析本地 `.dxf`/`.dwg`，可在界面右上角点击「底图」上传或设置环境变量 `CAMPUS_CAD_PATH`。

### 3. 自动化测试与静态演示重新编译
```powershell
# 运行全部 12 项后端单元测试（含脱敏不变量与 50 组帕累托凸多面体验证）
cd projects/02-mountain-road-grading-workbench/backend
pytest -v

# 重新生成静态演示预计算数据并构建前端到 docs/02-mountain-road-grading-workbench/
python projects/02-mountain-road-grading-workbench/scripts/build_static_demo.py
cd projects/02-mountain-road-grading-workbench/frontend
$env:VITE_STATIC_DEMO="true"; npm run build -- --outDir ../../../docs/02-mountain-road-grading-workbench --emptyOutDir false
```
