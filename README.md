# Micro-CIM AI Lab｜AI 驱动的轻量级微 CIM 仿真实践

> **在线体验（启用 GitHub Pages 后直达）**：
> - 实验站首页：`https://chovy7519.github.io/micro-cim-ai-lab/`
> - 01 号 3D 声学与控高仿真工作台：`https://chovy7519.github.io/micro-cim-ai-lab/01-urban-acoustic-workbench/`
> - 02 号 3D 山地道路坡度与帕累托优化工作台：`https://chovy7519.github.io/micro-cim-ai-lab/02-mountain-road-grading-workbench/`
> - 03 号 3D 住区日照、净空限高与自动强排工作台：`https://chovy7519.github.io/micro-cim-ai-lab/03-residential-sunlight-massing/`

## 为什么要建这个仓库？

传统规划行业里的 CIM（City Information Modeling）大多是重型 GIS 与市政管理底座，部署重、迭代慢，很难直接介入建筑与规划设计前期的高频推演。

以前我们在实际项目中遇到紧邻高速的声学控高、或者高差数十米的山地校园竖向坡度校核，这类专业物理分析自己几乎没法实时做——要么凭经验拍脑袋估算，要么外包或反复在 CAD 里手工试错，总图一改、标高一调，整套结论就失效了。

这个仓库记录我在 AI 辅助下探索的另一种工作方式：**轻量级微 CIM（Micro-CIM）**。不再依赖厚重的单体商业软件，而是把设计阶段真实的场地三维几何、国家标准物理算法和交互式 3D 视图装进本地可离线运行的浏览器工作台里，让规划师自己调参数、自己做方案取舍、当场导出可复核的图纸和底表。

---

## 当前实践项目

### [01 · 抬板住区三维交通噪声、分段降噪与住宅控高优化工作台](./projects/01-urban-acoustic-workbench/)

![S6 高标准极致保容一体化高清汇报导出图](./docs/assets/hero-s6-composite.png)

- **真实场地尺度**：1:1 米制比例还原 217 栋建筑（138 栋规划住宅 + 41 栋配套公建 + 38 栋中部现状建筑）、5 块 `+6 m` 抬板住区、22 块现状阔叶乔灌绿带（27.72 ha）、3 处水体与 6 条双环互通立交匝道（已全量脱敏，不上传原始项目 `.dwg`/`.skp`）。
- **浏览器端实时物理内核**：内嵌 Web Worker，采用 **HJ 2.4-2021 + ISO 9613-2（含附录 A）+ 精确三维 Fermat 边展开 Maekawa 绕射**（斜交/纵坡三维线段最短路径解析解误差 `< 1e-11 m`），支持收费站三段非匀速加减速模型与夜间逆温修正。
- **规划决策导向**：
  - **三干线主次研判**：实算南侧高速能量占比达 **97.6%（昼）/ 99.0%（夜）**，定量佐证东侧高架与东南立交免设声屏障与土丘；
  - **高速 Z0–Z4 五区段差异化施策**：核心段（Z1/Z3）按需配置高标声屏障与分段土丘，收费站现状段（Z2）设屏阻断斜向漏声，无住宅立交段（Z4）免设；
  - **住宅逐栋三维自洽控高优化**：内置 S1–S6 六套预设与一键自动控高反算引擎，在 **S4（87.2% 建面留存）→ S5 推荐（94.3%）→ S6 极致保容（97.2%，仅微调 12 栋/-45 层）** 中均保证全区 138 栋规划住宅每栋每层昼夜均 `≤ 60.0 dB(A)`；
  - **汇报级交付闭环**：支持一键导出 `2400×1320` 含右侧四大核心数据面板的高清汇报图，以及同源的 10 张可编辑矢量 SVG + 300 DPI PNG 图册与 13,106 条活公式联动 Excel 底表。

| 日光建筑沙盘（S5 核心保容） | 构造剖析台（声屏障声波路径） |
| :---: | :---: |
| ![S5 日光沙盘](./docs/assets/ui-s5-daylight.png) | ![构造剖析台](./docs/assets/ui-cutaway-node1.png) |

| 南侧高速双典型垂直剖面（含 6m 抬板与控高虚线） | 三干线主次研判与控高保容权衡 |
| :---: | :---: |
| ![双垂直剖面](./docs/assets/plate08-sections.png) | ![权衡统计](./docs/assets/plate10-tradeoff.png) |

---

### [02 · 山地道路纵坡多物理场仿真、凸帕累托优化与实时竖向雕塑工作台](./projects/02-mountain-road-grading-workbench/)

![02 号山地道路纵坡合规与填挖立体幕墙工作台](./docs/assets/p02-hero-slope.png)

- **真实山地地形与路网拓扑（全脱敏）**：用地 `61.95 ha`（929.2 亩）、地形高差 `64.26 m`（最大自然坡度 `32.22%`），基于 `10,159` 个实测高程点构建连续 Delaunay TIN 地形场与 `1,120` 条等高线；拓扑清洗为 `49` 节点、`62` 路段、`20` 条连续走廊，严格区分 `34` 处已标注控制点（设计段 `2,699.4 m`）与未标注原地形段（`3,715.4 m`），并耦合 `133` 处路外周边场地台地标高（已全量脱敏，原点与高程基准归零，不含原始 `.dwg`）。
- **四维多物理场耦合空间透镜**：
  - **纵坡合规透镜**：内置 GB 50352 / 消防 `≤ 8%` / 校园慢行 / 最小排水 `≥ 0.3%` / 连续陡坡坡长与变坡差 `Δi` 校验，三维呈现红蓝挖填立体幕墙；
  - **雨水汇流透镜**：构建有向道路汇流拓扑并实时渲染动态顺坡汇流水珠，精准揪出单段坡度 `> 0.3%` 仍会积水的 **V 型凹点内涝陷阱**；
  - **土方与路地衔接透镜**：梯形断面土方积分、挡墙风险带（`|ΔZ| > 2.5 m`），并与 `133` 处场地台地建立三维高差桥接线，标红路地断层；
  - **校园可达性透镜**：从 `5` 处校门出入口扩散计算消防车（`≤ 8%`）、无障碍轮椅（`≤ 8.33%`）与骑行舒适可达覆盖率，定位阻断卡点。
- **60fps 弹性约束联动雕塑 & 60fps 凸帕累托前沿流形**：
  - 底部 2D 纵断面或 3D 场景拖拽控制点时，前端 Projected Gauss-Seidel（PGS）投影器以 `< 0.1 ms` 联动周边未锁定路网平滑形变；支持沿路插点与山地自适应智能分坡（Auto-PI + 展线估算）。
  - 后端 SciPy 凸二次规划在共享线性可行多面体上求解「土方均衡 / 校园平顺 / 最小改动」极点（耗时 `~70 ms`），设计段合规率由 `88.2%` 跃升至 **`100.0%`**，土方均衡方案将挖填总量由 `46.6k m³` 压缩至 **`31.2k m³`（-33.0%）**，校园平顺方案将最大纵坡压至 **`5.98%`**；前端三角流形面板内任意重心滑控 100% 数学保证严格合规。
- **`⌘K` 中文规划意图编译器**：按 `Ctrl+K` 输入自然语言指令（如“锁定市政东大道入口，主干道压到 5%，按土方均衡优化”），离线即时编译为约束更新与求解动作，并支持一键导出 UTF-8 CSV 核算报告。

| 三维雨水汇流与 V 型凹点内涝透镜 | 土方挡墙与 133 处路地台地断层透镜 |
| :---: | :---: |
| ![雨水汇流透镜](./docs/assets/p02-lens-hydrology.png) | ![土方路地透镜](./docs/assets/p02-lens-geotech.png) |

| 60fps 凸帕累托前沿流形寻优（100% 合规） | 纵坡合规与 2D 纵断面弹性雕塑坞 |
| :---: | :---: |
| ![帕累托流形](./docs/assets/p02-pareto-manifold.png) | ![纵坡合规工作台](./docs/assets/p02-hero-slope.png) |

---

### [03 · 住区三维日照、机场净空控高与南边界自动强排工作台](./projects/03-residential-sunlight-massing/)

![03 号住区日照合规与自动强排 3D 工作台实景](./docs/assets/p03-hero-3d-massing.png)

- **全脱敏真实规划约束场景**：本地归零坐标系（`13,178.76 m²` 用地、`1×A1(440 m²) + 4×C1(320 m²)` 小高层、西南 40 m / 东南 10 m 道路红线、`602 m²` 北侧界外公共绿地与 MH 5001 机场净空控制面），不含任何原始商业 `.dwg`/`.dxf` 文件与真实地理定位信息。
- **Python ↔ 浏览器 JS 0 误差双引擎**：内置上海冬至日 **1 分钟步长 3D 满窗日照求解器**（611 窗位双端误差 **`0 min`**，浏览器精算 `~0.5 s`）与 **14 项《上海市城市规划管理技术规定》逐条实时核查**（含 48 m 绝对/斜坡净空 WebGL 硬件裁剪、第 33 条离界与北侧公共绿地退让、第 49 条沿路 1:1.5 组合控高、第 50 条连续面宽及扣除不计容阳台精确计容标定）。
- **边界平移 + 一键 0-FAIL 自动强排闭环**：
  - **南边界沿主轴实时平移（`-35 m` 南扩 ~ `+30 m` 北缩）**：联动裁剪用地红线、平移东南支路与更新合法计容上限；
  - **自动强排求解与弹性扫描**：一键生成 4 套 `0-FAIL / 100%` 冬至满窗日照强排方案（原界强排①可达 **`22,840 m² / FAR 1.7331`**，南扩 `-15 m` 可达 **`23,920 m² / 260 套`**），支持多方案置顶实时横评、宽屏详表对比与标准 CAD DXF 一键导出。

| 南边界平移（-15m 南扩）自动强排与多方案实时对比 | 脱敏总平合规核查图（退界 / 间距 / 北侧公共绿地） |
| :---: | :---: |
| ![南边界平移强排](./docs/assets/p03-south-shift-massing.png) | ![总平合规核查图](./docs/assets/p03-site-compliance-plan.png) |

| 冬至日各栋南立面逐层满窗日照热力图 | 48m 绝对限高竖向拆解与净空余量分析 |
| :---: | :---: |
| ![满窗日照热力图](./docs/assets/p03-sunlight-heatmap.png) | ![48m 限高竖向剖面](./docs/assets/p03-height-section.png) |

---

## 仓库目录结构

```text
micro-cim-ai-lab/
├── docs/                                         # GitHub Pages 静态发布目录（在线试玩入口）
│   ├── index.html                                # Micro-CIM AI Lab 展示首页
│   ├── assets/                                   # 展示截图与核心图册
│   ├── 01-urban-acoustic-workbench/
│   │   └── index.html                            # 01 号 100% 离线 3D 声学与控高工作台
│   ├── 02-mountain-road-grading-workbench/       # 02 号在线静态 3D 山地道路坡度工作台（含预计算 SciPy 帕累托极点）
│   └── 03-residential-sunlight-massing/          # 03 号 100% 离线 3D 住区日照、净空控高与自动强排工作台
└── projects/
    ├── 01-urban-acoustic-workbench/              # 01 号项目完整源码、脱敏数据、图册与自检闭环
    │   ├── README.md
    │   ├── src/                                  # 模块化前端源码（Three.js + Web Worker 物理引擎）
    │   ├── scripts/                              # 全流程可复现脚本（Node.js / Python，相对路径）
    │   ├── data/                                 # 全脱敏独立三维场地 JSON + 9 份 CSV + 7 表活公式 Excel
    │   ├── charts/                               # 10 张可编辑矢量 SVG + 300 DPI PNG 图册
    │   └── verification/                         # 24/24 自检闭环报告与实拍截图
    ├── 02-mountain-road-grading-workbench/       # 02 号项目完整前后端源码、脱敏快照与自动化测试
    │   ├── README.md                             # 项目技术文档与复现命令
    │   ├── start.ps1                             # Windows 一键启动 FastAPI + Vite 脚本
    │   ├── data/campus_site_desensitized.json    # 全脱敏山地三维地形与路网快照（免 DWG/AutoCAD 启动）
    │   ├── backend/                              # Python FastAPI + SciPy 凸二次规划求解器 + 12 项 pytest
    │   ├── frontend/                             # React 19 + Three.js + Zustand 60fps 空间雕塑工作台
    │   └── scripts/build_static_demo.py          # 从脱敏快照一键重新生成 GitHub Pages 静态预计算数据
    └── 03-residential-sunlight-massing/          # 03 号项目完整源码、脱敏模型、图册与 17 项单元测试
        ├── README.md                             # 项目技术文档与复现命令
        ├── core/                                 # Python 1 分钟日照、14 项法规核查与自动强排引擎
        ├── web/                                  # Three.js 离线 3D 模拟器与浏览器端双引擎源码
        ├── data/model/                           # 归零本地坐标脱敏场地 JSON 与核查 Bundle
        ├── charts/ & reports/                    # 5 张同源诊断图册与 Markdown 合规核查报告
        └── tests/                                # 17 项零 CAD 依赖单元测试 + JS 双引擎 0 误差校验
```

---

## 本地快速体验与复现

### 01 号 · 3D 声学与控高仿真工作台
1. **直接体验（零安装）**：克隆仓库后双击打开 `docs/01-urban-acoustic-workbench/index.html` 即可离线运行。
2. **全流程复算与自检**（Node.js ≥ 20、Python ≥ 3.10）：
   ```bash
   python projects/01-urban-acoustic-workbench/scripts/build_workbench.py
   node projects/01-urban-acoustic-workbench/scripts/run_compute.mjs
   python projects/01-urban-acoustic-workbench/scripts/generate_plots.py
   python projects/01-urban-acoustic-workbench/scripts/generate_tables.py
   node projects/01-urban-acoustic-workbench/scripts/verify_selfcheck.mjs
   ```

### 02 号 · 山地道路纵坡多物理场与凸帕累托工作台
1. **在线静态体验（零安装）**：访问 GitHub Pages 演示地址或本地起静态服务打开 `docs/02-mountain-road-grading-workbench/`。
2. **启动完整前后端（含 SciPy 实时凸优化与自定义 CAD 导入）**：
   ```powershell
   cd projects/02-mountain-road-grading-workbench/backend
   pip install -r requirements.txt
   pytest -v
   cd ../frontend
   npm install
   cd ..
   .\start.ps1
   ```

### 03 号 · 住区三维日照、机场净空控高与自动强排工作台
1. **直接体验（零安装）**：访问 GitHub Pages 或双击打开 `docs/03-residential-sunlight-massing/index.html` 即可 100% 离线运行。
2. **全流程复算、双引擎一致性验证与 17 项单元测试**（无需 AutoCAD，直接由脱敏 JSON 复现）：
   ```bash
   cd projects/03-residential-sunlight-massing
   pip install -r requirements.txt
   python run_audit.py
   python -m unittest discover -s tests -v
   node tests/verify_js_consistency.mjs
   ```

---

## 后续实践规划

- `03` ~~住区日照与容积率遮挡实时反算微 CIM~~（**已完成并发布** → [projects/03-residential-sunlight-massing](./projects/03-residential-sunlight-massing/)）
- `04` 片区局地风环境与抬板架空层舒适度代理仿真（Planned）
- `05` 社区慢行拓扑与 15 分钟生活圈设施选址推演（Planned）

---

## 免责与许可

- 本仓库所有空间坐标、高程基准、路名与项目信息均已完成脱敏处理，不含任何原始商业项目 `.dwg`/`.dxf`/`.skp` 文件。
- 物理仿真参数与工程单价参考均为规划前期推演与研究用途，工作台内全部实时可调，不作为正式环评报告、施工图审查或工程招投标报价依据。
- 代码与文档采用 [MIT License](./LICENSE) 开源。
