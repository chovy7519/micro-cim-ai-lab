# Micro-CIM AI Lab｜AI 驱动的轻量级微 CIM 仿真实践

> **在线体验（启用 GitHub Pages 后直达）**：
> - 实验站首页：`https://chovy7519.github.io/micro-cim-ai-lab/`
> - 01 号 3D 声学与控高仿真工作台：`https://chovy7519.github.io/micro-cim-ai-lab/01-urban-acoustic-workbench/`

## 为什么要建这个仓库？

传统规划行业里的 CIM（City Information Modeling）大多是重型 GIS 与市政管理底座，部署重、迭代慢，很难直接介入建筑与规划设计前期的高频推演。

以前我们在实际项目中遇到紧邻高速、高架的居住区方案，声学模拟这类专业物理分析自己几乎没法做——要么翻参考案例拍脑袋估算，要么外包给专业声学顾问等几周拿一份静态 PDF 报告。报告刚发下来，总图一改、楼层一调，整套结论就失效了。

这个仓库记录我在 AI 辅助下探索的另一种工作方式：**轻量级微 CIM（Micro-CIM）**。不再依赖厚重的单体商业软件，而是把设计阶段真实的场地三维几何、国家标准物理算法和交互式 3D 视图装进一个本地可离线运行的浏览器工作台里，让规划师自己调参数、自己做方案取舍、当场导出可复核的图纸和底表。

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

## 仓库目录结构

```text
micro-cim-ai-lab/
├── docs/                                         # GitHub Pages 静态发布目录（在线试玩入口）
│   ├── index.html                                # Micro-CIM AI Lab 展示首页
│   ├── assets/                                   # 展示截图与核心图册
│   └── 01-urban-acoustic-workbench/
│       └── index.html                            # 100% 离线可双击运行的 3D 交互工作台
└── projects/
    └── 01-urban-acoustic-workbench/              # 01 号项目完整源码、数据、图册与自检闭环
        ├── README.md                             # 项目技术文档与复现命令
        ├── src/                                  # 模块化前端源码（Three.js + Web Worker 物理引擎）
        ├── scripts/                              # 全流程可复现脚本（Node.js / Python，相对路径）
        ├── data/
        │   ├── model/                            # 全脱敏独立三维场地 JSON（不含原始 DWG/SKP）
        │   └── tables/                           # 9 份 S1–S6 全量 CSV + 7 表全活公式 Excel
        ├── charts/                               # 10 张可编辑矢量 SVG + 300 DPI PNG 图册
        └── verification/                         # 24/24 自检闭环报告与 7 张无头浏览器实拍截图
```

---

## 本地快速体验与复现

1. **直接体验 3D 工作台（零安装）**：克隆仓库后双击打开 `docs/01-urban-acoustic-workbench/index.html` 即可离线运行。
2. **重新编译工作台**：
   ```bash
   python projects/01-urban-acoustic-workbench/scripts/build_workbench.py
   ```
3. **全流程复算数据、重绘图册与执行自检**（需 Node.js ≥ 20、Python ≥ 3.10 与 `numpy/pandas/matplotlib/shapely/openpyxl`）：
   ```bash
   node projects/01-urban-acoustic-workbench/scripts/run_compute.mjs
   python projects/01-urban-acoustic-workbench/scripts/generate_plots.py
   python projects/01-urban-acoustic-workbench/scripts/generate_tables.py
   node projects/01-urban-acoustic-workbench/scripts/verify_selfcheck.mjs
   ```

---

## 后续实践规划

- `02` 住区日照与容积率遮挡实时反算微 CIM（Planned）
- `03` 片区局地风环境与抬板架空层舒适度代理仿真（Planned）
- `04` 社区慢行拓扑与 15 分钟生活圈设施选址推演（Planned）

---

## 免责与许可

- 本仓库所有空间坐标、路名与项目信息均已完成脱敏处理，不含任何原始商业项目 `.dwg`/`.skp` 文件。
- 声学交通量与工程单价参考均为规划前期校核经验参数，工作台内全部实时可调，不作为正式环评报告或工程招投标报价依据。
- 代码与文档采用 [MIT License](./LICENSE) 开源。
