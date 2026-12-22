"""
Flagship V3 Master-Grade Editable Chart Suite (10 Desensitized Plates -> Editable SVG + 300 DPI PNG)
100.00% numerically synchronized with the approved offline 3D Web Worker solver (v3_data/flagship_v3_*).
- Live editable Chinese vector text in SVG (svg.fonttype = 'none', NO outlined text!)
- 100% desensitized (no real expressway/elevated/river/datum/district names)
- NO GB 50118 window grading, NO indoor bedroom noise, NO Web Audio, NO sunken courtyard emphasis, NO tree-stripping plot
- ONLY 2 typical South Expressway vertical cross-sections (A-A' & B-B'), showing trimmed building roofs & 6m solid podium!
"""
import os, sys, json, math
import numpy as np
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import matplotlib.colors as mcolors
from matplotlib.patches import Polygon as MplPoly, Rectangle
from matplotlib.lines import Line2D
from matplotlib.gridspec import GridSpec
from shapely.geometry import Polygon, LineString, Point

plt.rcParams["font.sans-serif"] = ["Microsoft YaHei", "SimHei", "DejaVu Sans"]
plt.rcParams["axes.unicode_minus"] = False
plt.rcParams["figure.facecolor"] = "#FFFFFF"
plt.rcParams["axes.facecolor"] = "#FAFBFD"
plt.rcParams["savefig.dpi"] = 300
plt.rcParams["svg.fonttype"] = "none"  # KEEP ALL TEXT LIVE EDITABLE IN AI / CDR / INKSCAPE!

PROJ_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(PROJ_DIR, "data", "model")
V3_DIR   = os.path.join(PROJ_DIR, "data", "computed")
OUT_PNG  = os.path.join(PROJ_DIR, "charts", "png")
OUT_SVG  = os.path.join(PROJ_DIR, "charts", "svg")
os.makedirs(OUT_PNG, exist_ok=True)
os.makedirs(OUT_SVG, exist_ok=True)

NOISE_LEVELS = [40, 45, 50, 55, 60, 65, 70, 75, 80]
NOISE_COLORS = [
    "#1b7837", "#5aae61", "#a6dba0", "#fee08b",
    "#fdae61", "#f46d43", "#d73027", "#a50026", "#5e004f"
]
NOISE_CMAP = mcolors.LinearSegmentedColormap.from_list("acoustic_iso", NOISE_COLORS, N=256)
NOISE_NORM = mcolors.Normalize(vmin=40.0, vmax=80.0)


def save_dual(fig, stem):
    fig.savefig(os.path.join(OUT_PNG, f"{stem}.png"), dpi=300, bbox_inches="tight")
    fig.savefig(os.path.join(OUT_SVG, f"{stem}.svg"), format="svg", bbox_inches="tight")
    plt.close(fig)


def load_v3():
    with open(os.path.join(DATA_DIR, "site_geometry.json"), "r", encoding="utf-8") as f:
        geom = json.load(f)
    with open(os.path.join(V3_DIR, "flagship_v3_summary.json"), "r", encoding="utf-8") as f:
        summ = json.load(f)
    with open(os.path.join(V3_DIR, "flagship_v3_grids_meta.json"), "r", encoding="utf-8") as f:
        gmeta = json.load(f)
    raw = open(os.path.join(V3_DIR, "flagship_v3_grids.bin"), "rb").read()
    grids = {}
    for k, info in gmeta["arrays"].items():
        arr = np.frombuffer(raw, dtype=np.float32, count=info["byteLength"] // 4, offset=info["byteOffset"])
        grids[k] = arr.reshape(info["shape"]).copy()
    hm = gmeta["horiz"]
    grids["xs"] = np.linspace(hm["x0"], hm["x1"], hm["nx"])
    grids["ys"] = np.linspace(hm["y0"], hm["y1"], hm["ny"])
    grids["gmeta"] = gmeta
    return geom, summ, grids


def draw_base_overlay(ax, geom, alpha_tree=0.14, show_bldg=True, show_roads=True, show_labels=False,
                      floors_override=None, active_zones=None, active_berm_zones=None):
    for r in geom["rivers"]:
        ax.add_patch(MplPoly(r["outer"], closed=True, fc="#38bdf8", ec="#0284c7", lw=0.6, alpha=0.35, zorder=3))
    if alpha_tree > 0:
        for t in geom["trees"]:
            ax.add_patch(MplPoly(t["outer"], closed=True, fc="#22c55e", ec="#15803d", lw=0.4, alpha=alpha_tree, zorder=2))
    for p in geom["podiums"]:
        ax.add_patch(MplPoly(p["outer"], closed=True, fc="none", ec="#b45309", lw=0.95, ls="--", alpha=0.82, zorder=4))
    for vp in geom["vacant_plots"]:
        ax.add_patch(MplPoly(vp["outer"], closed=True, fc="none", ec="#475569", lw=0.8, ls=":", alpha=0.68, zorder=5))
    if show_bldg:
        for b in geom["buildings"]:
            trimmed = bool(floors_override and b["id"] in floors_override and floors_override[b["id"]] < b["floors"])
            if trimmed:
                fc, ec, lw = "#fef08a", "#b45309", 0.85
            elif b["type"] == "residential":
                fc, ec, lw = "#f8fafc", "#1e293b", 0.38
            elif b["type"] == "existing":
                fc, ec, lw = "#64748b", "#1e293b", 0.42
            else:
                fc, ec, lw = "#cbd5e1", "#334155", 0.35
            ax.add_patch(MplPoly(b["footprint"], closed=True, fc=fc, ec=ec, lw=lw, alpha=0.92, zorder=6))
    if show_roads:
        g50 = geom["roads"]["g50"]["points"]
        ax.plot([p["pos"][0] for p in g50], [p["pos"][1] for p in g50], color="#1e293b", lw=2.3, zorder=7)
        ax.plot([p["pos"][0] for p in g50], [p["pos"][1] for p in g50], color="#facc15", lw=0.7, ls="--", zorder=8)
        if active_zones:
            # Highlight segmented barriers along South Expressway north edge
            z_bounds = [("Z0", 0, 340), ("Z1", 340, 1660), ("Z2", 1660, 2000), ("Z3", 2000, 2660), ("Z4", 2660, 9999)]
            bt_col = {"vertical": "#0284c7", "cantilever": "#7c3aed", "semi_enclosed": "#0f766e"}
            for zid, s0, s1 in z_bounds:
                zc = active_zones.get(zid, {"bt": "none"})
                if zc["bt"] != "none":
                    seg = [p for p in g50 if s0 <= p["s"] <= s1]
                    if len(seg) >= 2:
                        ax.plot([p["pos"][0] for p in seg], [p["pos"][1] + 15 for p in seg],
                                color=bt_col.get(zc["bt"], "#0284c7"), lw=3.0, alpha=0.92, zorder=9)
        if active_berm_zones:
            z_bounds = [("Z1", 340, 1660), ("Z3", 2000, 2660)]
            for zid, s0, s1 in z_bounds:
                if active_berm_zones.get(zid):
                    seg = [p for p in g50 if s0 <= p["s"] <= s1]
                    if len(seg) >= 2:
                        ax.plot([p["pos"][0] for p in seg], [p["pos"][1] + 38 for p in seg],
                                color="#15803d", lw=2.2, ls=":", alpha=0.9, zorder=9)
        jm = geom["roads"]["jiamin"]["points"]
        ax.plot([p["pos"][0] for p in jm], [p["pos"][1] for p in jm], color="#0f172a", lw=2.4, zorder=7)
        ax.plot([p["pos"][0] for p in jm], [p["pos"][1] for p in jm], color="#38bdf8", lw=0.8, zorder=8)
        for r in geom["roads"]["ramps"]:
            pts = r["points"]
            ax.plot([p["pos"][0] for p in pts], [p["pos"][1] for p in pts], color="#334155", lw=1.35, zorder=7)
    if show_labels:
        for p in geom["podiums"]:
            ax.text(p["centroid"][0], p["centroid"][1] + 55, p["id"], fontsize=8.0, fontweight="bold",
                    color="#7c2d12", ha="center", va="center", zorder=11, clip_on=True,
                    bbox=dict(boxstyle="round,pad=0.16", fc="#fffbebdd", ec="#d97706", lw=0.55))
        ax.text(-80, 825, "N1", fontsize=8.0, fontweight="bold", color="#0f172a", ha="center", clip_on=True,
                bbox=dict(boxstyle="round,pad=0.16", fc="#ffffffdd", ec="#334155", lw=0.55), zorder=11)


def add_scale_north(ax, x_min=-1300, y_min=-820):
    ax.plot([x_min + 60, x_min + 260], [y_min + 55, y_min + 55], color="#0f172a", lw=2.5, zorder=20)
    ax.plot([x_min + 60, x_min + 60], [y_min + 45, y_min + 65], color="#0f172a", lw=1.5, zorder=20)
    ax.plot([x_min + 260, x_min + 260], [y_min + 45, y_min + 65], color="#0f172a", lw=1.5, zorder=20)
    ax.text(x_min + 160, y_min + 78, "200 m", fontsize=7.5, fontweight="bold", ha="center", color="#0f172a", zorder=20,
            bbox=dict(boxstyle="round,pad=0.12", fc="#ffffffcc", ec="none"))
    ax.annotate("N", xy=(0.955, 0.94), xytext=(0.955, 0.85), xycoords="axes fraction",
                ha="center", va="center", fontsize=9, fontweight="bold", color="#0f172a",
                arrowprops=dict(arrowstyle="-|>", color="#0f172a", lw=1.5),
                bbox=dict(boxstyle="circle,pad=0.15", fc="#ffffffcc", ec="#64748b", lw=0.6))


def style_map_ax(ax, title, xlim=(-1320, 1280), ylim=(-860, 1180)):
    ax.set_aspect("equal")
    ax.set_xlim(*xlim)
    ax.set_ylim(*ylim)
    ax.set_title(title, fontsize=10.5, fontweight="bold", pad=7, color="#0f172a")
    ax.set_xlabel("局部正东向坐标 X (m · 正北朝上)", fontsize=8.3, color="#334155")
    ax.set_ylabel("局部正北向坐标 Y (m · 1:1米制)", fontsize=8.3, color="#334155")
    ax.tick_params(labelsize=7.5, colors="#475569")
    ax.grid(True, ls=":", lw=0.4, color="#cbd5e1", alpha=0.7)


# ==============================================================================
# 图 01  标高排雷证据与干线纵断面校核
# ==============================================================================
def plot_01(geom):
    fig = plt.figure(figsize=(16, 11.2))
    gs = GridSpec(2, 2, height_ratios=[1.35, 1.0], hspace=0.28, wspace=0.22)
    ax_map = fig.add_subplot(gs[0, :])
    ax_hw  = fig.add_subplot(gs[1, 0])
    ax_el  = fig.add_subplot(gs[1, 1])

    draw_base_overlay(ax_map, geom, alpha_tree=0.16, show_bldg=True, show_roads=True, show_labels=True)
    cat_styles = {
        "site_ground": ("#64748b", "o", 14, "场地基准地面点 (中位 H0 = 4.35 m)"),
        "g50_east_measured": ("#dc2626", "D", 34, "南侧高速东段 11 个实测点 (6.92→13.47 m)"),
        "west_overpass_crossroad": ("#ea580c", "^", 30, "西侧跨线桥「上跨」点 (峰值 11.78 m)"),
        "east_underpass_crossroad": ("#7c3aed", "v", 34, "东侧「下穿」穿行路点 (3.81 / 3.70 m)"),
        "jiamin_ground_beneath_viaduct": ("#0284c7", "s", 28, "东侧高架桥下地面路陷阱点 (5.08–5.33 m)"),
        "anomaly_low": ("#be185d", "X", 55, "东北角剔除河道异常低点 (1.45 / 1.69 m)"),
    }
    for cat, (col, mk, sz, lbl) in cat_styles.items():
        pts = [e for e in geom["elevations"] if e["category"] == cat]
        if pts:
            ax_map.scatter([p["pos"][0] for p in pts], [p["pos"][1] for p in pts],
                           c=col, marker=mk, s=sz, label=f"{lbl} (n={len(pts)})", zorder=10, edgecolors="white", lw=0.4)

    ann_items = [
        (-1065, -772, "西侧上跨桥 11.78 m\n(南侧高速主线 Z=+0.5 m)", (-1220, -450), "#ea580c"),
        (30, -382, "高速收费站广场\nZ=+0.7 m (多车道拓宽)", (-160, -680), "#0f172a"),
        (487, -198, "东侧下穿 3.81/3.70 m\n→ 高速跨桥抬升 Z=+3.7 m", (250, -565), "#7c3aed"),
        (1074, 45, f"东南双环互通立交 (卫星复刻)\n核心高架段 Z=+8.5~16.5 m\n(西侧接高速低路堤引坡 +1.37~8.5 m\n防架空断开 · 距住宅≥{geom['meta']['min_ramp_to_residential_m']} m)", (620, -805), "#dc2626"),
        (920, 440, "东侧高架路 (N→S)\n重构桥面 Z=+11.0~13.5 m\n(图纸 5.08-5.33 m 系桥下地面!)", (230, 560), "#0284c7"),
        (612, 955, "剔除异常低点\n1.45 m / 1.69 m", (760, 1020), "#be185d"),
    ]
    for tx, ty, txt, (ox, oy), col in ann_items:
        ax_map.annotate(txt, xy=(tx, ty), xytext=(ox, oy), fontsize=7.6, fontweight="bold", color=col,
                        bbox=dict(boxstyle="round,pad=0.24", fc="#ffffffeb", ec=col, lw=0.9),
                        arrowprops=dict(arrowstyle="->", color=col, lw=1.1, connectionstyle="arc3,rad=0.12"), zorder=15)

    style_map_ax(ax_map, "CAD「00-标高」全点位空间排雷与三大干线三维高程重构总图（绝对基准 H0 = 4.35 m → 相对 Z = 0.00 m）",
                 xlim=(-1350, 1320), ylim=(-860, 1260))
    ax_map.legend(loc="upper left", fontsize=7.2, framealpha=0.95, ncol=1)
    add_scale_north(ax_map)

    g50 = geom["roads"]["g50"]["points"]
    gs_arr = np.array([p["s"] for p in g50])
    gz_arr = np.array([p["z"] for p in g50])
    ax_hw.fill_between(gs_arr, 0, gz_arr, color="#fca5a5", alpha=0.35)
    ax_hw.plot(gs_arr, gz_arr, color="#dc2626", lw=2.4, label="南侧高速重构三维主线相对高程 Z (m)")
    ax_hw.axhline(0.0, color="#475569", lw=1.0, ls="--", label="场地现状基准地面 Z=0.0 m (绝对 4.35 m)")
    ax_hw.axhline(6.0, color="#d97706", lw=1.0, ls=":", label="5 块住区抬板顶面 Z=+6.0 m (绝对 10.35 m)")

    east_m = sorted([e for e in geom["elevations"] if e["category"] == "g50_east_measured"], key=lambda e: e["cad"][0])
    em_s, em_z = [], []
    for e in east_m:
        pt = min(g50, key=lambda p: math.hypot(p["pos"][0]-e["pos"][0], p["pos"][1]-e["pos"][1]))
        em_s.append(pt["s"]); em_z.append(e["rel_z"])
    ax_hw.scatter(em_s, em_z, color="#991b1b", s=38, zorder=8, edgecolors="white", lw=0.6, label="CAD 东段 11 个实测控制点 (含约 4% 爬坡)")
    s_toll = geom["roads"]["g50"]["s_toll_center_m"]
    ax_hw.annotate("西侧上跨\n(跨线桥 +7.43 m)", xy=(520, 0.5), xytext=(200, 4.8), fontsize=7.4, color="#ea580c", fontweight="bold",
                   arrowprops=dict(arrowstyle="->", color="#ea580c", lw=1.0), bbox=dict(boxstyle="round,pad=0.2", fc="#fff7ed", ec="#ea580c", lw=0.7))
    ax_hw.annotate("收费站广场\nZ=+0.7 m", xy=(s_toll, 0.7), xytext=(s_toll - 250, 3.6), fontsize=7.4, color="#0f172a", fontweight="bold",
                   arrowprops=dict(arrowstyle="->", color="#0f172a", lw=1.0), bbox=dict(boxstyle="round,pad=0.2", fc="#f8fafc", ec="#334155", lw=0.7))
    ax_hw.annotate("东侧下穿跨桥\nZ=+3.7 m", xy=(2160, 3.7), xytext=(1760, 7.6), fontsize=7.4, color="#7c3aed", fontweight="bold",
                   arrowprops=dict(arrowstyle="->", color="#7c3aed", lw=1.0), bbox=dict(boxstyle="round,pad=0.2", fc="#f5f3ff", ec="#7c3aed", lw=0.7))
    ax_hw.annotate("东段实测爬坡\n+1.35→+9.12 m (~4%纵坡)", xy=(2660, 6.5), xytext=(2130, 10.6), fontsize=7.4, color="#b91c1c", fontweight="bold",
                   arrowprops=dict(arrowstyle="->", color="#b91c1c", lw=1.0), bbox=dict(boxstyle="round,pad=0.2", fc="#fef2f2", ec="#b91c1c", lw=0.7))
    ax_hw.set_title("南侧高速独立纵断面重构（自西向东 WSW → ENE）", fontsize=10.4, fontweight="bold")
    ax_hw.set_xlabel("沿南侧高速主线里程 K (m)", fontsize=8.4)
    ax_hw.set_ylabel("相对现状地面高程 Z (m)", fontsize=8.4)
    ax_hw.set_ylim(-1.0, 13.0)
    ax_hw.grid(True, ls=":", alpha=0.7)
    ax_hw.legend(loc="upper left", fontsize=7.1, framealpha=0.92)

    jm = geom["roads"]["jiamin"]["points"]
    js_arr = np.array([p["s"] for p in jm])
    jz_arr = np.array([p["z"] for p in jm])
    ax_el.fill_between(js_arr, jz_arr - 2.2, jz_arr, color="#0284c7", alpha=0.30, label="高架箱梁结构厚度 (~2.2 m，计入底板自遮挡)")
    ax_el.plot(js_arr, jz_arr, color="#0369a1", lw=2.5, label="东侧高架重构主线桥面 Z=+11.0→+13.5 m (N→S)")
    jm_gr = [e for e in geom["elevations"] if e["category"] == "jiamin_ground_beneath_viaduct"]
    jgs, jgz = [], []
    for e in jm_gr:
        pt = min(jm, key=lambda p: math.hypot(p["pos"][0]-e["pos"][0], p["pos"][1]-e["pos"][1]))
        jgs.append(pt["s"]); jgz.append(e["rel_z"])
    ax_el.scatter(jgs, jgz, color="#0ea5e9", marker="s", s=34, zorder=8, edgecolors="#0f172a", lw=0.5,
                  label="CAD 沿线测点 (5.08–5.33 m→Z≈+0.8 m，系桥下地面路!)")
    ax_el.axvspan(1280, 1780, color="#f43f5e", alpha=0.10, label="东南双环互通范围 (6 条匝道 Z=+8.5~+16.5 m)")
    ax_el.axhline(6.0, color="#d97706", lw=1.0, ls=":", label="东侧住区 E1/E2 抬板顶面 Z=+6.0 m")
    ax_el.axhline(0.0, color="#475569", lw=1.0, ls="--")
    ax_el.annotate("严禁误用桥下地面标高!\n重构高架主线连续 Z=+11.0 m", xy=(850, 0.9), xytext=(150, 7.1), fontsize=7.5, color="#0369a1", fontweight="bold",
                   arrowprops=dict(arrowstyle="->", color="#0369a1", lw=1.0), bbox=dict(boxstyle="round,pad=0.22", fc="#f0f9ff", ec="#0284c7", lw=0.8))
    ax_el.annotate("跨立交平滑抬升\nZ=+13.5 m", xy=(1530, 13.5), xytext=(1050, 15.6), fontsize=7.5, color="#be123c", fontweight="bold",
                   arrowprops=dict(arrowstyle="->", color="#be123c", lw=1.0), bbox=dict(boxstyle="round,pad=0.22", fc="#fff1f2", ec="#be123c", lw=0.8))
    ax_el.set_title("东侧高架路独立纵断面重构（严格自北向南 N → S）", fontsize=10.4, fontweight="bold")
    ax_el.set_xlabel("沿东侧高架路主线里程 K (m，北端 0 → 南端 1987 m)", fontsize=8.4)
    ax_el.set_ylabel("相对现状地面高程 Z (m)", fontsize=8.4)
    ax_el.set_ylim(-1.0, 18.0)
    ax_el.grid(True, ls=":", alpha=0.7)
    ax_el.legend(loc="center left", bbox_to_anchor=(0.01, 0.25), fontsize=6.7, framealpha=0.95)

    fig.suptitle("图 01  现状测绘标高排雷证据链与双干线三维独立纵断面校核", fontsize=13.8, fontweight="bold", y=0.985)
    save_dual(fig, "图01_标高排雷证据与干线纵断面校核")


# ==============================================================================
# 图 02  1:1 场地现状总平面、南侧高速五区段划分及双剖面位置
# ==============================================================================
def plot_02(geom, grids):
    sec_meta = grids["gmeta"]["sec"]
    fig, ax = plt.subplots(figsize=(15.5, 11.4))
    for t in geom["trees"]:
        ax.add_patch(MplPoly(t["outer"], closed=True, fc="#bbf7d0", ec="#15803d", lw=0.6, alpha=0.55, zorder=2))
    for r in geom["rivers"]:
        ax.add_patch(MplPoly(r["outer"], closed=True, fc="#7dd3fc", ec="#0369a1", lw=0.9, alpha=0.82, zorder=3))
    for p in geom["podiums"]:
        ax.add_patch(MplPoly(p["outer"], closed=True, fc="#fef3c7", ec="#d97706", lw=1.35, alpha=0.66, zorder=4))
    for vp in geom["vacant_plots"]:
        ax.add_patch(MplPoly(vp["outer"], closed=True, fc="#f1f5f9", ec="#475569", lw=1.0, ls=":", alpha=0.45, zorder=4))
    for b in geom["buildings"]:
        if b["type"] == "existing":
            fc = "#475569"
        elif b["type"] == "public":
            fc = "#94a3b8"
        elif b["floors"] >= 14:
            fc = "#dc2626"
        elif b["floors"] == 13:
            fc = "#2563eb"
        else:
            fc = "#f97316"
        ax.add_patch(MplPoly(b["footprint"], closed=True, fc=fc, ec="#0f172a", lw=0.45, alpha=0.92, zorder=7))

    # Color-coded South Expressway 5 zones (Z0..Z4)
    g50 = geom["roads"]["g50"]["points"]
    zone_specs = [
        ("Z0", 0,    340,  "#d97706", "Z0 防绕射\n340 m", (-1120, -610)),
        ("Z1", 340,  1660, "#dc2626", "Z1 W1–W3核心段 (1320 m)\n重点高标屏 + 生态土丘", (-620, -695)),
        ("Z2", 1660, 2000, "#7c3aed", "Z2 收费站/现状段 (341 m)\n须设屏防斜向漏声!", (55, -565)),
        ("Z3", 2000, 2660, "#0284c7", "Z3 E1东住区段 (658 m)\n分级设屏 + 生态土丘", (575, -390)),
        ("Z4", 2660, 9999, "#64748b", "Z4 东端立交段 (479 m)\n无规划住宅 · 免设屏/土丘", (1005, -240)),
    ]
    for zid, s0, s1, col, lbl, (lx, ly) in zone_specs:
        seg = [p for p in g50 if s0 <= p["s"] <= s1]
        if len(seg) >= 2:
            ax.plot([p["pos"][0] for p in seg], [p["pos"][1] for p in seg], color=col, lw=6.0, alpha=0.85, zorder=8)
            mid = seg[-2]["pos"] if zid == "Z0" else seg[len(seg) // 2]["pos"]
            ax.annotate(lbl, xy=(mid[0], mid[1]), xytext=(lx, ly), fontsize=7.5, fontweight="bold", color=col,
                        ha="center", va="center",
                        bbox=dict(boxstyle="round,pad=0.22", fc="#fffffff0", ec=col, lw=0.95),
                        arrowprops=dict(arrowstyle="->", color=col, lw=1.0), zorder=16)
    ax.plot([p["pos"][0] for p in g50], [p["pos"][1] for p in g50], color="#fef08a", lw=0.9, ls="--", zorder=9)

    jm = geom["roads"]["jiamin"]["points"]
    ax.plot([p["pos"][0] for p in jm], [p["pos"][1] for p in jm], color="#0f172a", lw=4.5, zorder=8)
    ax.plot([p["pos"][0] for p in jm], [p["pos"][1] for p in jm], color="#38bdf8", lw=1.2, zorder=9)
    ax.annotate("东侧高架路 (N→S · Z=+11.0~13.5 m)\n预设方案免设声屏障/土丘", xy=(830, 520), xytext=(480, 900),
                fontsize=7.6, fontweight="bold", color="#0369a1", ha="center",
                bbox=dict(boxstyle="round,pad=0.24", fc="#f0f9fff0", ec="#0284c7", lw=0.9),
                arrowprops=dict(arrowstyle="->", color="#0284c7", lw=1.1), zorder=16)
    for r in geom["roads"]["ramps"]:
        pts = r["points"]
        ax.plot([p["pos"][0] for p in pts], [p["pos"][1] for p in pts], color="#be123c", lw=2.1, zorder=9)

    # ONLY 2 South Expressway Vertical Section Cut Lines: A-A' and B-B'!
    for skey, col in [("AA", "#0f766e"), ("BB", "#6d28d9")]:
        p0, p1 = sec_meta[skey]["p0"], sec_meta[skey]["p1"]
        ax.plot([p0[0], p1[0]], [p0[1], p1[1]], color=col, lw=2.3, ls="--", zorder=12)
        ax.scatter([p0[0], p1[0]], [p0[1], p1[1]], c=col, s=50, zorder=13, edgecolors="white", lw=0.9)
        ax.text(p0[0], p0[1] - 32, f"{skey[0]}", fontsize=9.8, fontweight="bold", color="white", ha="center", va="center",
                bbox=dict(boxstyle="circle,pad=0.2", fc=col, ec="white", lw=0.9), zorder=14)
        ax.text(p1[0], p1[1] + 32, f"{skey[0]}'", fontsize=9.8, fontweight="bold", color="white", ha="center", va="center",
                bbox=dict(boxstyle="circle,pad=0.2", fc=col, ec="white", lw=0.9), zorder=14)

    cl_lbls = [
        (-955, -505, "W1 抬板住区\n17栋(11-17F)"),
        (-610, -325, "W2 抬板住区\n32栋(11F)"),
        (-285, -165, "W3 抬板住区\n32栋(11F)"),
        (525, 45, "E1 抬板住区\n28栋(11F)"),
        (435, 345, "E2 抬板住区\n24栋(11F)"),
        (-95, 865, "N1 北侧非抬板组团\n5栋13F住宅 + 14栋公建"),
        (165, -200, "中部现状建筑群 (38栋)\nEX-M1(17) · EX-M2(12) · EX-M3(9)"),
    ]
    for lx, ly, txt in cl_lbls:
        ax.text(lx, ly, txt, fontsize=7.9, fontweight="bold", color="#0f172a", ha="center", va="center", zorder=14,
                bbox=dict(boxstyle="round,pad=0.22", fc="#ffffffea", ec="#475569", lw=0.8))

    handles = [
        MplPoly([[0,0]], fc="#bbf7d0", ec="#15803d", label="0-树木 现状绿带 (22 块 · 27.72 ha · 阔叶香樟+灌木)"),
        MplPoly([[0,0]], fc="#7dd3fc", ec="#0369a1", label="0-河道 现状水面 (3 处 · 3.83 ha)"),
        MplPoly([[0,0]], fc="#fef3c7", ec="#d97706", label="5 块 +6 m 抬板规划住区 (W1–E2)"),
        MplPoly([[0,0]], fc="#f97316", ec="#0f172a", label="11F 规划抬板住宅 (123 栋)"),
        MplPoly([[0,0]], fc="#dc2626", ec="#0f172a", label="14F/17F 规划抬板住宅 (W1 · 10 栋)"),
        MplPoly([[0,0]], fc="#2563eb", ec="#0f172a", label="13F 规划非抬板住宅 (N1 · 5 栋)"),
        MplPoly([[0,0]], fc="#475569", ec="#0f172a", label="中部已建成现状建筑群 (EX-M1/M2/M3 · 38 栋)"),
        MplPoly([[0,0]], fc="#94a3b8", ec="#0f172a", label="2F–5F 社区配套公建 (41 栋)"),
        Line2D([0], [0], color="#dc2626", lw=4, label="南侧高速 5 区段 (Z0–Z3 分级设屏 · Z4 免设)"),
        Line2D([0], [0], color="#0f766e", lw=2.2, ls="--", label="南侧高速 2 条典型垂直剖切线 (A-A' 与 B-B')"),
    ]
    ax.legend(handles=handles, loc="upper left", fontsize=7.6, framealpha=0.95, ncol=2)
    style_map_ax(ax, "图 02  1:1 真实尺度场地现状总平面、217 栋建筑布局、南侧高速五区段及双剖面位置图",
                 xlim=(-1340, 1320), ylim=(-860, 1180))
    add_scale_north(ax)
    save_dual(fig, "图02_1比1场地现状总平面与高速五区段及双剖面位置")


# ==============================================================================
# 图 03  基准工况 S1 昼间多高度平面等声级线图 (Z = 1.5 / 7.5 / 24.0 / 36.0 m)
# ==============================================================================
def plot_03(geom, grids, summ):
    xs, ys = grids["xs"], grids["ys"]
    k1 = summ["scenarios"]["S1"]["periods"]["day"]["kpi"]
    fig, axes = plt.subplots(2, 2, figsize=(16.2, 13))
    specs = [
        ("S1_day_z1.5",  "昼间 Z = 1.5 m（现状自然地面人耳高度）"),
        ("S1_day_z7.5",  "昼间 Z = 7.5 m（+6 m 抬板顶面步行高度 · 2类 60 dB 红线）"),
        ("S1_day_z24.0", "昼间 Z = 24.0 m（抬板住区 6F–7F 中高层窗外）"),
        ("S1_day_z36.0", "昼间 Z = 36.0 m（抬板住区 10F–11F 高层窗外）"),
    ]
    cf = None
    for ax, (k, ttl) in zip(axes.ravel(), specs):
        Z = grids[k]
        cf = ax.contourf(xs, ys, Z, levels=np.linspace(40, 80, 41), cmap=NOISE_CMAP, norm=NOISE_NORM, extend="both")
        cs = ax.contour(xs, ys, Z, levels=[50, 55, 65, 70, 75], colors="#1e293b", linewidths=0.6, alpha=0.72)
        ax.clabel(cs, inline=True, fontsize=6.9, fmt="%d", colors="#0f172a")
        cs60 = ax.contour(xs, ys, Z, levels=[60.0], colors="#991b1b", linewidths=1.7, linestyles="-")
        ax.clabel(cs60, inline=True, fontsize=7.6, fmt="60 dB", colors="#991b1b")
        draw_base_overlay(ax, geom, alpha_tree=0.09, show_bldg=True, show_roads=True, show_labels=True)
        style_map_ax(ax, ttl)
    cbar = fig.colorbar(cf, ax=axes.ravel().tolist(), shrink=0.78, pad=0.02, aspect=32)
    cbar.set_label("昼间等效声级 Leq,d [dB(A)]（粗红线 = 2 类区限值 60 dB · 4a 类限值 70 dB）", fontsize=9.8, fontweight="bold")
    cbar.set_ticks(NOISE_LEVELS)
    fig.suptitle(f"图 03  现状基准（S1）昼间多高度水平声场等值线图（规划住宅均噪 {k1['resMean']} / 峰值 {k1['resMax']} dB · 2 类达标率 {k1['pass2Pct']}%）",
                 fontsize=13.2, fontweight="bold", y=0.985)
    save_dual(fig, "图03_基准工况S1昼间多高度平面等声级线")


# ==============================================================================
# 图 04  基准工况 S1 夜间多高度等声级线与昼夜差空间分布
# ==============================================================================
def plot_04(geom, grids, summ):
    xs, ys = grids["xs"], grids["ys"]
    kn = summ["scenarios"]["S1"]["periods"]["night"]["kpi"]
    fig, axes = plt.subplots(2, 2, figsize=(16.5, 13))
    fig.subplots_adjust(left=0.06, right=0.88, top=0.92, bottom=0.06, hspace=0.24, wspace=0.18)
    night_specs = [
        ("S1_night_z1.5",  "夜间 Z = 1.5 m（地面参考高度 · 含夜间逆温效应）"),
        ("S1_night_z7.5",  "夜间 Z = 7.5 m（+6 m 抬板顶面 · 粗蓝线=2类50 dB / 粗红线=60 dB）"),
        ("S1_night_z24.0", "夜间 Z = 24.0 m（6F–7F 窗外 · 夜间大货车占比 36% 直达）"),
    ]
    cf = None
    for ax, (k, ttl) in zip(axes.ravel()[:3], night_specs):
        Z = grids[k]
        cf = ax.contourf(xs, ys, Z, levels=np.linspace(40, 80, 41), cmap=NOISE_CMAP, norm=NOISE_NORM, extend="both")
        cs = ax.contour(xs, ys, Z, levels=[45, 55, 65, 70], colors="#1e293b", linewidths=0.6, alpha=0.72)
        ax.clabel(cs, inline=True, fontsize=6.9, fmt="%d", colors="#0f172a")
        cs50 = ax.contour(xs, ys, Z, levels=[50.0], colors="#1d4ed8", linewidths=1.55)
        ax.clabel(cs50, inline=True, fontsize=7.4, fmt="50", colors="#1d4ed8")
        cs60 = ax.contour(xs, ys, Z, levels=[60.0], colors="#991b1b", linewidths=1.55)
        ax.clabel(cs60, inline=True, fontsize=7.4, fmt="60", colors="#991b1b")
        draw_base_overlay(ax, geom, alpha_tree=0.09, show_bldg=True, show_roads=True, show_labels=True)
        style_map_ax(ax, ttl)

    ax_dn = axes.ravel()[3]
    dn_diff = grids["S1_day_z7.5"] - grids["S1_night_z7.5"]
    cf_dn = ax_dn.contourf(xs, ys, dn_diff, levels=np.linspace(1.0, 6.5, 23), cmap="RdYlBu", extend="both")
    cs_dn = ax_dn.contour(xs, ys, dn_diff, levels=[2.0, 2.5, 3.0, 4.0, 5.0, 6.0], colors="#0f172a", linewidths=0.75)
    ax_dn.clabel(cs_dn, inline=True, fontsize=7.5, fmt="%.1f dB")
    draw_base_overlay(ax_dn, geom, alpha_tree=0.08, show_bldg=True, show_roads=True, show_labels=True)
    style_map_ax(ax_dn, "昼夜声级差空间分布 Ld - Ln（Z = 7.5 m · 大货车占比差异与逆温驱动）")
    ax_dn.annotate("南侧高速夜间大货车占比飙升至 36%\n→ Ld - Ln 仅 1.8~2.4 dB（夜间严峻）",
                   xy=(-500, -480), xytext=(-1240, 150), fontsize=7.5, fontweight="bold", color="#991b1b",
                   bbox=dict(boxstyle="round,pad=0.22", fc="#fef2f2ee", ec="#dc2626", lw=0.85),
                   arrowprops=dict(arrowstyle="->", color="#dc2626", lw=1.1), zorder=15)
    ax_dn.annotate("东侧高架路夜间禁货 (2%)\n→ Ld - Ln 达 5.0~6.2 dB",
                   xy=(820, 400), xytext=(50, 930), fontsize=7.5, fontweight="bold", color="#1e3a8a",
                   bbox=dict(boxstyle="round,pad=0.22", fc="#eff6ffee", ec="#2563eb", lw=0.85),
                   arrowprops=dict(arrowstyle="->", color="#2563eb", lw=1.1), zorder=15)

    cax_top = fig.add_axes([0.905, 0.535, 0.018, 0.37])
    cbar = fig.colorbar(cf, cax=cax_top)
    cbar.set_label("夜间等效声级 Leq,n [dB(A)]\n（2类 50 / 控高线 60）", fontsize=9.2, fontweight="bold")
    cax_bot = fig.add_axes([0.905, 0.075, 0.018, 0.36])
    cbar_dn = fig.colorbar(cf_dn, cax=cax_bot)
    cbar_dn.set_label("昼夜声级差 Ld - Ln (dB)", fontsize=9.2, fontweight="bold")

    fig.suptitle(f"图 04  现状基准（S1）夜间多高度声场与昼夜差空间异质性诊断（夜间住宅均噪 {kn['resMean']} / 峰值 {kn['resMax']} dB）",
                 fontsize=13.2, fontweight="bold", y=0.97)
    save_dual(fig, "图04_基准工况S1夜间多高度等声级线与昼夜差空间分布")


# ==============================================================================
# 图 05  高速收费站三段非匀速加减速热点分析 (ETC 72%, 加速强度 0.50x)
# ==============================================================================
def plot_05(geom, grids, summ):
    xs, ys = grids["xs"], grids["ys"]
    fig = plt.figure(figsize=(15.5, 10.2))
    gs = GridSpec(2, 1, height_ratios=[1.65, 1.0], hspace=0.28)
    ax_m = fig.add_subplot(gs[0])
    ax_p = fig.add_subplot(gs[1])

    dL_toll = grids["S1_day_z7.5"] - grids["S1FF_day_z7.5"]
    vmax = max(3.5, float(np.percentile(dL_toll, 99.8)) + 0.4)
    norm_t = mcolors.TwoSlopeNorm(vmin=-1.2, vcenter=0.0, vmax=vmax)
    cf = ax_m.contourf(xs, ys, dL_toll, levels=np.linspace(-1.2, vmax, 32), cmap="RdBu_r", norm=norm_t, extend="both")
    cs = ax_m.contour(xs, ys, dL_toll, levels=[0.5, 1.0, 1.5, 2.0, 2.5, 3.0], colors="#7f1d1d", linewidths=0.85)
    ax_m.clabel(cs, inline=True, fontsize=7.8, fmt="+%.1f dB")
    draw_base_overlay(ax_m, geom, alpha_tree=0.10, show_bldg=True, show_roads=True, show_labels=True)

    style_map_ax(ax_m, "收费站三段非匀速声学模型 ΔL = L(三段加减速) - L(自由流对照)（昼间 Z = 7.5 m · ETC 72% · 加速强度 0.50x）",
                 xlim=(-820, 720), ylim=(-680, 140))
    cbar = fig.colorbar(cf, ax=ax_m, shrink=0.86, pad=0.015, ticks=[-1.0, -0.5, 0.0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0])
    cbar.set_label("收费站加减速附加噪声 ΔL_toll (dB)", fontsize=9.4, fontweight="bold")

    ax_m.annotate("西向出站加速热点\n(+dB 斜向辐射 W3 东南部，\n佐证 Z2 收费站段仍须设声屏障!)", xy=(-130, -395), xytext=(-640, -75),
                  fontsize=8.0, fontweight="bold", color="#991b1b",
                  bbox=dict(boxstyle="round,pad=0.25", fc="#fef2f2f2", ec="#dc2626", lw=1.0),
                  arrowprops=dict(arrowstyle="->", color="#dc2626", lw=1.25), zorder=16)
    ax_m.annotate("收费广场低档起步区\n(多车道拓宽 · 低频推进保底)", xy=(30, -374), xytext=(-140, -615),
                  fontsize=7.8, fontweight="bold", color="#92400e",
                  bbox=dict(boxstyle="round,pad=0.24", fc="#fffbebf2", ec="#d97706", lw=0.95),
                  arrowprops=dict(arrowstyle="->", color="#d97706", lw=1.2), zorder=16)
    ax_m.annotate("东向出站加速 + 爬坡叠加热点\n(+dB 辐射 EX-M1 及 E1 西南角)", xy=(215, -295), xytext=(320, -565),
                  fontsize=8.0, fontweight="bold", color="#991b1b",
                  bbox=dict(boxstyle="round,pad=0.25", fc="#fef2f2f2", ec="#dc2626", lw=1.0),
                  arrowprops=dict(arrowstyle="->", color="#dc2626", lw=1.25), zorder=16)

    tp = summ["tollProfile"]
    s_toll = geom["roads"]["g50"]["s_toll_center_m"]
    ds_arr = np.array([p["s"] - s_toll for p in tp])
    d_arr  = np.array([p["delta"] for p in tp])
    l1_arr = np.array([p["lp_toll"] for p in tp])
    lf_arr = np.array([p["lp_ff"] for p in tp])

    ax_p2 = ax_p.twinx()
    ax_p.axvspan(-45, 45, color="#fef3c7", alpha=0.65, label="收费广场低速起步区")
    ax_p.axvspan(45, 360, color="#fee2e2", alpha=0.35, label="东向出站加速区 (偏 EX-M1/E1)")
    ax_p.axvspan(-360, -45, color="#ffedd5", alpha=0.35, label="西向出站加速区 (偏 W3)")
    l_del, = ax_p.plot(ds_arr, d_arr, color="#dc2626", lw=2.6, label="距高速北侧 45 m 实算增量 ΔL (dB)")
    ax_p.axhline(0.0, color="#334155", lw=1.0, ls="--")
    l_t, = ax_p2.plot(ds_arr, l1_arr, color="#0f766e", lw=1.8, ls="-", label="三段非匀速声级 Lp_toll [dB(A)]")
    l_f, = ax_p2.plot(ds_arr, lf_arr, color="#2563eb", lw=1.6, ls="-.", label="自由流对照声级 Lp_ff [dB(A)]")
    ax_p.set_xlabel("距高速收费站中心相对里程 s - s_toll (m，负值偏西 W3 侧 / 正值偏东 EX-M1 与 E1 侧)", fontsize=8.8, fontweight="bold")
    ax_p.set_ylabel("附加噪声增量 ΔL (dB)", fontsize=8.8, fontweight="bold", color="#b91c1c")
    ax_p2.set_ylabel("北侧 45 m (Z=7.5 m) 声级 [dB(A)]", fontsize=8.8, fontweight="bold", color="#0f766e")
    ax_p.set_title("高速收费站沿线北侧 45 m 实算纵向声级剖面与双向加速增量曲线（昼间 80 km/h · ETC 72% · 0.50x）", fontsize=10.2, fontweight="bold")
    ax_p.grid(True, ls=":", alpha=0.7)
    ax_p.legend([l_del, l_t, l_f], [l_del.get_label(), l_t.get_label(), l_f.get_label()], loc="upper right", fontsize=8.0, framealpha=0.94)

    fig.suptitle("图 05  高速收费站三段非匀速加减速声学机理与双向加速热点分布图", fontsize=13.5, fontweight="bold", y=0.985)
    save_dual(fig, "图05_高速收费站三段非匀速加减速热点分析")


# ==============================================================================
# 图 06  多梯度分段降噪与控高方案昼间空间声场对比 (S2 / S3 / S5 / S6, Z=7.5m)
# ==============================================================================
def plot_06(geom, grids, summ):
    xs, ys = grids["xs"], grids["ys"]
    fig, axes = plt.subplots(2, 2, figsize=(16.2, 13.2))
    specs = [
        ("S2", "S2_day_z7.5"),
        ("S3", "S3_day_z7.5"),
        ("S5", "S5_day_z7.5"),
        ("S6", "S6_day_z7.5"),
    ]
    cf = None
    for ax, (sc, gkey) in zip(axes.ravel(), specs):
        Z = grids[gkey]
        sc_meta = summ["presets_def"][sc]
        kpi = summ["scenarios"][sc]["periods"]["day"]["kpi"]
        cf = ax.contourf(xs, ys, Z, levels=np.linspace(40, 80, 41), cmap=NOISE_CMAP, norm=NOISE_NORM, extend="both")
        cs = ax.contour(xs, ys, Z, levels=[50, 55, 65, 70], colors="#1e293b", linewidths=0.58, alpha=0.72)
        ax.clabel(cs, inline=True, fontsize=6.9, fmt="%d", colors="#0f172a")
        cs60 = ax.contour(xs, ys, Z, levels=[60.0], colors="#991b1b", linewidths=1.75)
        ax.clabel(cs60, inline=True, fontsize=7.6, fmt="60", colors="#991b1b")
        draw_base_overlay(
            ax, geom, alpha_tree=0.08, show_bldg=True, show_roads=True, show_labels=True,
            floors_override=sc_meta["floorsOverride"],
            active_zones=sc_meta["over"]["g50_zones"],
            active_berm_zones=sc_meta["over"]["berm_zones"],
        )
        ttl = f"{sc_meta['name']}｜昼间 2类达标 {kpi['pass2Pct']}% · 均/峰 {kpi['resMean']}/{kpi['resMax']} dB"
        style_map_ax(ax, ttl)
        badge = (f"全层≤60: {kpi['bldgsAllUnder60']}/{kpi['resBldgCount']}栋 · 建面留存 {kpi['gfaRetainPct']}%\n"
                 f"实建屏障 {kpi['capexBreakdown']['g50BarLen']} m · 土丘 {kpi['capexBreakdown']['bermLen']} m · 控高 {kpi['trimmedCount']} 栋")
        ax.text(0.02, 0.97, badge, transform=ax.transAxes, fontsize=7.6, fontweight="bold", color="#0f172a",
                va="top", ha="left", bbox=dict(boxstyle="round,pad=0.28", fc="#fffffff0", ec="#0f766e", lw=0.9), zorder=18)

    cbar = fig.colorbar(cf, ax=axes.ravel().tolist(), shrink=0.78, pad=0.02, aspect=32)
    cbar.set_label("昼间等效声级 Leq,d [dB(A)]（Z = 7.5 m · 粗红线 = 2 类 60 dB · 黄色高亮楼栋 = 梯级控高楼栋）", fontsize=9.5, fontweight="bold")
    cbar.set_ticks(NOISE_LEVELS)
    fig.suptitle("图 06  多梯度分段降噪与住宅控高方案昼间空间声场对比图（东侧高架与东南立交全方案免设屏障）", fontsize=13.2, fontweight="bold", y=0.985)
    save_dual(fig, "图06_多梯度分段降噪与控高方案昼间空间声场对比")


# ==============================================================================
# 图 07  多梯度方案相对 S1 昼间降噪幅度 ΔdB 空间分布 (S2 / S3 / S5 / S6)
# ==============================================================================
def plot_07(geom, grids, summ):
    xs, ys = grids["xs"], grids["ys"]
    base_d = grids["S1_day_z7.5"]
    cmap_d = mcolors.LinearSegmentedColormap.from_list("drop_blue", ["#f8fafc", "#e0f2fe", "#7dd3fc", "#0ea5e9", "#0369a1", "#1e3a8a", "#0f172a"])
    norm_d = mcolors.Normalize(vmin=0.0, vmax=15.0)
    fig, axes = plt.subplots(2, 2, figsize=(16.2, 13.0))
    specs = [
        ("S2", "S2_day_z7.5", "S2 精准生态景观（仅 Z1/Z3 土丘+坡顶屏+复层密林+临区OGFC）"),
        ("S3", "S3_day_z7.5", "S3 分段工程不控高（Z0–Z3 差异化屏障 + Z4 免设）"),
        ("S5", "S5_day_z7.5", "S5 核心保容推荐（Z1 半封闭5.5m + Z2 直立4.5m + Z3 折臂5.5m + 控高）"),
        ("S6", "S6_day_z7.5", "S6 高标准极致保容（Z1/Z2 半封闭6.5m + Z3 半封闭5.5m + 微调控高）"),
    ]
    cf = None
    for ax, (sc, gkey, ttl) in zip(axes.ravel(), specs):
        dZ = np.clip(base_d - grids[gkey], 0.0, 18.0)
        sc_meta = summ["presets_def"][sc]
        cf = ax.contourf(xs, ys, dZ, levels=np.linspace(0, 15, 31), cmap=cmap_d, norm=norm_d, extend="max")
        cs = ax.contour(xs, ys, dZ, levels=[2, 4, 6, 8, 10, 12, 14], colors="#0f172a", linewidths=0.7, alpha=0.82)
        ax.clabel(cs, inline=True, fontsize=7.4, fmt="-%d")
        draw_base_overlay(
            ax, geom, alpha_tree=0.08, show_bldg=True, show_roads=True, show_labels=True,
            floors_override=sc_meta["floorsOverride"],
            active_zones=sc_meta["over"]["g50_zones"],
            active_berm_zones=sc_meta["over"]["berm_zones"],
        )
        style_map_ax(ax, ttl)
    cbar = fig.colorbar(cf, ax=axes.ravel().tolist(), shrink=0.78, pad=0.02, aspect=32)
    cbar.set_label("相对现状基准（S1）昼间降噪幅度 ΔL = L(S1) - L(方案) [dB]（Z = 7.5 m）", fontsize=9.8, fontweight="bold")
    fig.suptitle("图 07  多梯度分段降噪与控高方案相对 S1 空间降噪幅度（ΔdB）对比图", fontsize=13.5, fontweight="bold", y=0.985)
    save_dual(fig, "图07_多梯度方案相对S1昼间降噪幅度ΔdB空间分布")


# ==============================================================================
# 图 08  南侧高速双典型垂直声场剖面 (ONLY A-A' 与 B-B' — 含实心6m抬板与控高屋顶虚线!)
# ==============================================================================
def draw_sec_panel(ax, geom, grids, skey, arr_key, sc_key, summ, title, annotations):
    sm = grids["gmeta"]["sec"]
    p0, p1 = np.array(sm[skey]["p0"]), np.array(sm[skey]["p1"])
    nH, nZ, zMax = sm["nH"], sm["nZ"], sm["zMax"]
    L = float(np.linalg.norm(p1 - p0))
    ds = np.linspace(0.0, L, nH)
    ts = ds / L
    hx = p0[0] + ts * (p1[0] - p0[0])
    hy = p0[1] + ts * (p1[1] - p0[1])
    zs = np.linspace(0.8, zMax, nZ)
    Z = grids[arr_key]

    cf = ax.contourf(ds, zs, Z, levels=np.linspace(40, 80, 41), cmap=NOISE_CMAP, norm=NOISE_NORM, extend="both")
    cs = ax.contour(ds, zs, Z, levels=[45, 50, 55, 65, 70, 75], colors="#1e293b", linewidths=0.68, alpha=0.82)
    ax.clabel(cs, inline=True, fontsize=7.2, fmt="%d")
    cs60 = ax.contour(ds, zs, Z, levels=[60.0], colors="#991b1b", linewidths=1.85)
    ax.clabel(cs60, inline=True, fontsize=7.8, fmt="60 dB", colors="#991b1b")

    sec_pts = [Point(x, y) for x, y in zip(hx, hy)]
    sec_line = LineString(list(zip(hx, hy)))

    # Solid 6m raised podium deck silhouette
    in_pod = np.zeros(len(ds), dtype=bool)
    for p in geom["podiums"]:
        poly = Polygon(p["outer"]).buffer(0)
        for i, pt in enumerate(sec_pts):
            if poly.contains(pt):
                in_pod[i] = True
    i = 0
    while i < len(ds):
        if in_pod[i]:
            j = i
            while j < len(ds) and in_pod[j]:
                j += 1
            ax.add_patch(Rectangle((ds[i], 0), ds[min(j, len(ds)-1)] - ds[i], 6.0,
                                   fc="#cbd5e1", ec="#475569", lw=1.1, hatch="///", zorder=8))
            i = j
        else:
            i += 1

    # Projected building silhouettes (including dashed original roofline if height-trimmed!)
    fl_ovr = summ["presets_def"][sc_key]["floorsOverride"]
    u = (p1 - p0) / L
    for b in geom["buildings"]:
        poly = Polygon(b["footprint"])
        if poly.distance(sec_line) < 13.0:
            projs = [float(np.dot(np.array(v) - p0, u)) for v in b["footprint"]]
            s0, s1 = max(0.0, min(projs)), min(L, max(projs))
            if s1 - s0 > 4.0:
                orig_fl = b["floors"]
                cur_fl = fl_ovr.get(b["id"], orig_fl)
                cur_h = cur_fl * b["floor_h"]
                orig_h = orig_fl * b["floor_h"]
                bfc = "#94a3b8" if b["type"] == "existing" else "#f8fafc"
                ax.add_patch(Rectangle((s0, b["z_base"]), s1 - s0, cur_h, fc=bfc, ec="#0f172a", lw=1.15, alpha=0.94, zorder=9))
                for fl in range(1, cur_fl):
                    zf = b["z_base"] + fl * b["floor_h"]
                    ax.plot([s0, s1], [zf, zf], color="#64748b", lw=0.35, zorder=10)
                if cur_fl < orig_fl:
                    # Ghost dashed outline of trimmed upper floors!
                    ax.add_patch(Rectangle((s0, b["z_base"] + cur_h), s1 - s0, orig_h - cur_h,
                                           fc="#fef08a", ec="#dc2626", lw=1.3, ls="--", alpha=0.32, zorder=9))
                    ax.text(0.5*(s0+s1), b["z_base"] + orig_h + 1.0, f"{b['id']}\n{orig_fl}→{cur_fl}F",
                            fontsize=6.8, fontweight="bold", color="#b91c1c", ha="center", va="bottom",
                            bbox=dict(boxstyle="round,pad=0.14", fc="#ffffffeb", ec="#dc2626", lw=0.7), zorder=14)

    # Earthen berm + crest screen silhouette when active in Z1/Z3
    ov = summ["presets_def"][sc_key]["over"]
    if skey == "AA" and ov["berm_zones"].get("Z1") and ov["berm_h"] > 0.1:
        bh_m = ov["berm_h"]
        ch_m = ov["crest_screen_h"]
        for t in geom["trees"]:
            tp = Polygon(t["outer"])
            if tp.intersects(sec_line):
                in_t = [idx for idx, pt in enumerate(sec_pts) if tp.contains(pt)]
                if len(in_t) >= 2:
                    ts0, ts1 = ds[in_t[0]], ds[in_t[-1]]
                    if ts0 > 80 and ts1 < 340:
                        mid = 0.5 * (ts0 + ts1)
                        ax.fill([ts0, mid - 3, mid + 3, ts1], [0, bh_m, bh_m, 0], color="#854d0e", alpha=0.78, zorder=8)
                        if ch_m > 0.1:
                            ax.plot([mid, mid], [bh_m, bh_m + ch_m], color="#15803d", lw=2.6, zorder=11)

    for ann in annotations:
        kind = ann["kind"]
        if kind == "road":
            ax.add_patch(Rectangle((ann["s"] - ann["hw"], ann["z"] - 1.2), 2 * ann["hw"], 1.2,
                                   fc="#1e293b", ec="#facc15", lw=1.0, zorder=11))
        elif kind == "barrier" and sc_key != "S1":
            zid = ann["zone"]
            zc = ov["g50_zones"][zid]
            if zc["bt"] != "none":
                bh = zc["bh"]
                bx, bz = ann["s"], ann["z"]
                ax.plot([bx, bx], [bz, bz + bh], color="#0284c7", lw=3.2, zorder=12)
                if zc["bt"] == "semi_enclosed":
                    # Curved top hood arc overhanging road
                    th = np.linspace(0, 0.5 * np.pi, 12)
                    ax.plot(bx - 5.5 * (1 - np.cos(th)), bz + bh + 1.4 * np.sin(th), color="#0f766e", lw=2.8, zorder=12)
                elif zc["bt"] == "cantilever":
                    ax.plot([bx, bx - 2.6], [bz + bh, bz + bh + 0.6], color="#7c3aed", lw=2.6, zorder=12)
        elif kind == "text":
            ax.annotate(ann["txt"], xy=(ann["s"], ann["z"]), xytext=(ann["tx"], ann["tz"]),
                        fontsize=7.4, fontweight="bold", color=ann.get("col", "#0f172a"),
                        bbox=dict(boxstyle="round,pad=0.2", fc="#ffffffec", ec=ann.get("col", "#334155"), lw=0.8),
                        arrowprops=dict(arrowstyle="->", color=ann.get("col", "#334155"), lw=1.0), zorder=15)

    ax.set_title(title, fontsize=10.0, fontweight="bold", pad=6)
    ax.set_xlabel("沿剖切线水平投影距离 S (m · 南→北)", fontsize=8.3)
    ax.set_ylabel("相对地面高程 Z (m)", fontsize=8.3)
    ax.set_ylim(0, 56)
    ax.set_xlim(0, ds[-1])
    ax.grid(True, ls=":", alpha=0.55)
    return cf


def plot_08(geom, grids, summ):
    sm = grids["gmeta"]["sec"]
    def find_road_s(skey):
        p0, p1 = np.array(sm[skey]["p0"]), np.array(sm[skey]["p1"])
        L = float(np.linalg.norm(p1 - p0))
        ds = np.linspace(0, L, sm["nH"])
        hx = p0[0] + (ds / L) * (p1[0] - p0[0])
        hy = p0[1] + (ds / L) * (p1[1] - p0[1])
        best = (1e9, 0.0, 0.0)
        for p in geom["roads"]["g50"]["points"]:
            d = np.hypot(hx - p["pos"][0], hy - p["pos"][1])
            idx = int(np.argmin(d))
            if d[idx] < best[0]:
                best = (float(d[idx]), float(ds[idx]), float(p["z"]))
        return best[1], best[2]

    s_aa, z_aa = find_road_s("AA")
    s_bb, z_bb = find_road_s("BB")

    fig, axes = plt.subplots(2, 2, figsize=(16.2, 11.6), gridspec_kw={"hspace": 0.30, "wspace": 0.16})
    ann_aa_s1 = [
        {"kind": "road", "s": s_aa, "z": z_aa, "hw": 16.0},
        {"kind": "text", "s": s_aa, "z": z_aa + 1.5, "tx": max(15, s_aa - 25), "tz": 26, "txt": "南侧高速 Z1 核心段\n(地面/低路堤 Z=+0.5 m)", "col": "#b91c1c"},
        {"kind": "text", "s": 240.0, "z": 6.0, "tx": 248, "tz": 46.5, "txt": "W2 +6 m 实心抬板住区 (11F)\n现状首排高层直冲 >65 dB", "col": "#991b1b"},
    ]
    ann_aa_s5 = [
        {"kind": "road", "s": s_aa, "z": z_aa, "hw": 16.0},
        {"kind": "barrier", "zone": "Z1", "s": s_aa + 18.0, "z": z_aa},
        {"kind": "text", "s": s_aa + 18.0, "z": z_aa + 6.0, "tx": max(15, s_aa - 28), "tz": 27, "txt": "Z1 5.5 m 半封闭弧罩\n+ 3.5 m 土丘 + 1.5 m 坡顶屏", "col": "#0f766e"},
        {"kind": "text", "s": 295.0, "z": 6.0, "tx": 270, "tz": 47.5, "txt": "首排梯级控高至 9F\n全部楼层落入 ≤60 dB 声影区", "col": "#0f766e"},
    ]
    ann_bb_s1 = [
        {"kind": "road", "s": s_bb, "z": z_bb, "hw": 36.0},
        {"kind": "text", "s": s_bb, "z": z_bb + 1.5, "tx": max(15, s_bb - 15), "tz": 28, "txt": "高速收费站广场 (Z2)\n拓宽多车道 + 双向加速", "col": "#b91c1c"},
        {"kind": "text", "s": s_bb + 165.0, "z": 18.0, "tx": s_bb + 85, "tz": 46.5, "txt": "EX-M1 中部现状前排\n(实景建筑体量遮挡)", "col": "#334155"},
        {"kind": "text", "s": s_bb + 360.0, "z": 16.0, "tx": s_bb + 235, "tz": 43.5, "txt": "EX-M2 现状二排建筑\n(受前排遮挡)", "col": "#0f766e"},
    ]
    ann_bb_s6 = [
        {"kind": "road", "s": s_bb, "z": z_bb, "hw": 36.0},
        {"kind": "barrier", "zone": "Z2", "s": s_bb + 38.0, "z": z_bb},
        {"kind": "text", "s": s_bb + 38.0, "z": z_bb + 6.5, "tx": max(15, s_bb - 12), "tz": 29, "txt": "Z2 收费站段 6.5 m 半封闭罩\n阻断斜向漏声辐射相邻住区", "col": "#0f766e"},
        {"kind": "text", "s": s_bb + 270.0, "z": 16.0, "tx": s_bb + 185, "tz": 45.5, "txt": "Z2 声屏障 + EX-M1 现状楼群\n协同压低 60 dB 声场包络", "col": "#0f766e"},
    ]
    cf = draw_sec_panel(axes[0, 0], geom, grids, "AA", "SEC_AA_S1_day", "S1", summ, "A-A' 剖面（S1 现状昼间）：高速西段直冲 W2 抬板首排中高层", ann_aa_s1)
    draw_sec_panel(axes[0, 1], geom, grids, "AA", "SEC_AA_S5_day", "S5", summ, "A-A' 剖面（S5 核心保容昼间）：半罩 + 土丘 + 梯级控高全层 ≤60 dB", ann_aa_s5)
    draw_sec_panel(axes[1, 0], geom, grids, "BB", "SEC_BB_S1_day", "S1", summ, "B-B' 剖面（S1 现状昼间）：收费站加速直冲 EX-M1，后排获遮挡", ann_bb_s1)
    draw_sec_panel(axes[1, 1], geom, grids, "BB", "SEC_BB_S6_day", "S6", summ, "B-B' 剖面（S6 高标保容昼间）：Z2 设屏阻断斜向漏声与全域降噪", ann_bb_s6)

    cbar = fig.colorbar(cf, ax=axes.ravel().tolist(), shrink=0.80, pad=0.02, aspect=30)
    cbar.set_label("昼间等效声级 Leq,d [dB(A)]（粗红线 = 2 类 60 dB · 红色虚框 = 被控高削减楼层）", fontsize=9.6, fontweight="bold")
    fig.suptitle("图 08  南侧高速双典型精准投影垂直声场剖面（仅保留 A-A' 西段抬板住区 · B-B' 收费站与中部现状区）", fontsize=13.0, fontweight="bold", y=0.985)
    save_dual(fig, "图08_南侧高速双典型垂直声场剖面AA与BB")


# ==============================================================================
# 图 09  全区 138 栋规划住宅逐层受噪热力图（S1 现状 vs S5 核心保容 vs S6 极致保容）
# ==============================================================================
def plot_09(summ):
    bmeta = summ["buildings_meta"]
    cl_order = ["W1", "W2", "W3", "E1", "E2", "N1"]
    res_indices, bldgs, cl_bounds = [], [], []
    for cl in cl_order:
        items = sorted([b for b in bmeta if b["tp"] == 1 and b["cl"] == cl], key=lambda x: x["id"])
        cl_bounds.append((cl, len(bldgs), len(bldgs) + len(items)))
        for it in items:
            res_indices.append(it["idx"])
            bldgs.append(it["id"])

    n_b, max_f = len(bldgs), 17
    def build_mat(sc):
        mat = np.full((max_f, n_b), np.nan)
        trimmed_mask = np.zeros((max_f, n_b), dtype=bool)
        fl_arrs = summ["bldgFloors"][f"{sc}_day"]
        for col_i, bIdx in enumerate(res_indices):
            orig_fl = bmeta[bIdx]["origFl"]
            vals = fl_arrs[bIdx]
            for f, v in enumerate(vals):
                if f < max_f:
                    mat[f, col_i] = v
            if len(vals) < orig_fl:
                for f in range(len(vals), min(orig_fl, max_f)):
                    trimmed_mask[f, col_i] = True
        return mat, trimmed_mask

    fig, axes = plt.subplots(3, 1, figsize=(17.2, 13.5), sharex=True, gridspec_kw={"hspace": 0.26})
    cmap_h = NOISE_CMAP.copy()
    cmap_h.set_bad("#f1f5f9")
    norm_h = mcolors.Normalize(vmin=42, vmax=74)

    rows = [
        ("S1", "现状基准 S1（昼间 · 无工程措施与控高）"),
        ("S5", "核心保容推荐 S5（昼间 · Z1 半封闭罩 + 分段折臂/直立 + 梯级控高）"),
        ("S6", "高标准极致保容 S6（昼间 · Z1/Z2/Z3 半封闭罩 + 4m 土丘/2.5m 坡顶屏 + 微调控高）"),
    ]
    im = None
    for ax, (sc, lbl) in zip(axes, rows):
        mat, tmask = build_mat(sc)
        kpi = summ["scenarios"][sc]["periods"]["day"]["kpi"]
        im = ax.imshow(mat, aspect="auto", origin="lower", cmap=cmap_h, norm=norm_h, interpolation="nearest")
        # Mark trimmed upper floors with distinct neutral charcoal hatch blocks
        ty, tx = np.where(tmask)
        if len(tx):
            ax.scatter(tx, ty, marker="s", s=16, c="#334155", alpha=0.85, zorder=5, label="控高削减楼层")
        ax.set_yticks(range(0, max_f, 2))
        ax.set_yticklabels([f"{f+1}F" for f in range(0, max_f, 2)], fontsize=8)
        ax.set_ylabel("住宅楼层", fontsize=9.2, fontweight="bold")
        ax.set_title(f"{lbl}｜2 类达标率 {kpi['pass2Pct']}% · 均/峰 {kpi['resMean']}/{kpi['resMax']} dB · 建面留存 {kpi['gfaRetainPct']}% (调{kpi['trimmedCount']}栋/{kpi['floorsDelta']}层)",
                     fontsize=10.5, fontweight="bold", pad=7)
        for cl, i0, i1 in cl_bounds:
            if i0 > 0:
                ax.axvline(i0 - 0.5, color="#0f172a", lw=1.5)
            mid = 0.5 * (i0 + i1 - 1)
            sub = mat[:, i0:i1]
            ax.text(mid, max_f - 0.8, f"{cl} ({i1-i0}栋)\n均{np.nanmean(sub):.1f}/峰{np.nanmax(sub):.1f}",
                    ha="center", va="top", fontsize=7.4, fontweight="bold", color="#0f172a",
                    bbox=dict(boxstyle="round,pad=0.18", fc="#ffffffeb", ec="#475569", lw=0.65))
        if len(tx):
            ax.legend(loc="lower right", fontsize=7.6, framealpha=0.95)

    xticks = list(range(0, n_b, 6))
    axes[-1].set_xticks(xticks)
    axes[-1].set_xticklabels([bldgs[i] for i in xticks], rotation=45, ha="right", fontsize=7.5)
    axes[-1].set_xlabel("全区 138 栋规划住宅建筑编号（按片区 W1 → W2 → W3 → E1 → E2 → N1 顺序排列）", fontsize=9.4, fontweight="bold")
    cbar = fig.colorbar(im, ax=axes.ravel().tolist(), shrink=0.82, pad=0.014, aspect=34)
    cbar.set_label("昼间最不利立面声级 Leq,d [dB(A)]（GB 3096-2008 室外 2 类限值 = 60.0 dB · 灰黑格 = 控高削减层）", fontsize=9.4, fontweight="bold")
    fig.suptitle("图 09  全区 138 栋规划住宅昼间逐层受噪热力图谱（S1 现状基准 vs S5 核心保容 vs S6 极致保容）", fontsize=13.5, fontweight="bold", y=0.985)
    save_dual(fig, "图09_全区138栋规划住宅逐层受噪热力图_S1与S5及S6对比")


# ==============================================================================
# 图 10  三干线主次研判、2 类达标率及分段降噪与住宅控高保容权衡 (无门窗/无室内/无下沉庭院!)
# ==============================================================================
def plot_10(summ):
    fig, axes = plt.subplots(2, 2, figsize=(16.5, 11.8), gridspec_kw={"hspace": 0.32, "wspace": 0.24})

    # (a) 3-Trunk Contribution Decomposition by Cluster (Day)
    ax1 = axes[0, 0]
    cls = ["W1", "W2", "W3", "E1", "E2", "N1"]
    td = summ["trunkDecomp"]["day"]["clusters"]
    xc = np.arange(len(cls))
    wc = 0.25
    v_hw  = [td[c]["hw_mean"]  for c in cls]
    v_el  = [td[c]["el_mean"]  for c in cls]
    v_rmp = [td[c]["rmp_mean"] for c in cls]
    b1 = ax1.bar(xc - wc, v_hw,  width=wc, color="#dc2626", label="南侧高速单独贡献 (全区能量 97.6%)")
    b2 = ax1.bar(xc,      v_el,  width=wc, color="#0284c7", label="东侧高架单独贡献 (全区能量 2.1%)")
    b3 = ax1.bar(xc + wc, v_rmp, width=wc, color="#7c3aed", label="东南立交单独贡献 (全区能量 0.3%)")
    for bars in (b1, b2, b3):
        for bar in bars:
            h = bar.get_height()
            ax1.text(bar.get_x() + bar.get_width()/2, h + 0.6, f"{h:.1f}", ha="center", va="bottom", fontsize=6.6, fontweight="bold")
    ax1.axhline(60.0, color="#991b1b", ls="--", lw=1.2, label="室外 2 类昼间限值 60 dB(A)")
    ax1.set_xticks(xc); ax1.set_xticklabels(cls, fontsize=9.0, fontweight="bold")
    ax1.set_ylim(20, 74)
    ax1.set_ylabel("片区住宅昼间立面均噪 [dB(A)]", fontsize=8.8, fontweight="bold")
    ax1.set_title("(a) 三干线贡献拆解与主次研判（佐证东侧高架与东南立交免设屏）", fontsize=10.2, fontweight="bold")
    ax1.legend(loc="upper right", fontsize=7.1, framealpha=0.95)
    ax1.grid(axis="y", ls=":", alpha=0.7)

    # (b) S1..S6 Class-2 Compliance Evolution (Day <=60, All-Bldgs <=60, Night <=50)
    ax2 = axes[0, 1]
    scs = ["S1", "S2", "S3", "S4", "S5", "S6"]
    xs_i = np.arange(len(scs))
    w2 = 0.26
    d_p2   = [summ["scenarios"][s]["periods"]["day"]["kpi"]["pass2Pct"] for s in scs]
    d_b60  = [100.0 * summ["scenarios"][s]["periods"]["day"]["kpi"]["bldgsAllUnder60"] / 138.0 for s in scs]
    n_p2   = [summ["scenarios"][s]["periods"]["night"]["kpi"]["pass2Pct"] for s in scs]
    r1 = ax2.bar(xs_i - 0.28, d_p2,  width=w2, color="#0f766e", label="昼间 2 类楼层达标率 (≤60 dB)")
    r2 = ax2.bar(xs_i,        d_b60, width=w2, color="#2563eb", label="全栋全层 ≤60 dB 达标栋数占比 (/138栋)")
    r3 = ax2.bar(xs_i + 0.28, n_p2,  width=w2, color="#0ea5e9", label="夜间 2 类楼层达标率 (≤50 dB)")
    for bars in (r1, r2, r3):
        for bar in bars:
            h = bar.get_height()
            ax2.text(bar.get_x() + bar.get_width()/2, h + 1.2, f"{h:.0f}%", ha="center", va="bottom", fontsize=6.1, fontweight="bold")
    ax2.set_xticks(xs_i); ax2.set_xticklabels(scs, fontsize=9.2, fontweight="bold")
    ax2.set_ylim(0, 118)
    ax2.set_ylabel("规划住宅达标比例 (%)", fontsize=8.8, fontweight="bold")
    ax2.set_title("(b) S1–S6 多梯度方案 GB 3096-2008 室外 2 类区达标演进", fontsize=10.2, fontweight="bold")
    ax2.legend(loc="upper left", fontsize=7.2, framealpha=0.95)
    ax2.grid(axis="y", ls=":", alpha=0.7)

    # (c) Segmented Mitigation vs Residential Height-Control & GFA Retention Trade-off
    ax3 = axes[1, 0]
    ax3_r = ax3.twinx()
    gfa_pct = [summ["scenarios"][s]["periods"]["day"]["kpi"]["gfaRetainPct"] for s in scs]
    trim_n  = [summ["scenarios"][s]["periods"]["day"]["kpi"]["trimmedCount"] for s in scs]
    fl_cut  = [-summ["scenarios"][s]["periods"]["day"]["kpi"]["floorsDelta"] for s in scs]
    bar_len = [summ["scenarios"][s]["periods"]["day"]["kpi"]["capexBreakdown"]["g50BarLen"] for s in scs]
    pk_day  = [summ["scenarios"][s]["periods"]["day"]["kpi"]["resMax"] for s in scs]

    bars_gfa = ax3.bar(xs_i, gfa_pct, width=0.50,
                       color=["#94a3b8", "#94a3b8", "#cbd5e1", "#38bdf8", "#0f766e", "#15803d"],
                       edgecolor="#0f172a", lw=0.7, alpha=0.88, label="住宅计容建面留存率 (%)")
    l_cut, = ax3_r.plot(xs_i, fl_cut, "o-", color="#dc2626", lw=2.3, ms=6.5, label="控高削减总层数 (层)")
    for i, (gp, tn, fc, pk) in enumerate(zip(gfa_pct, trim_n, fl_cut, pk_day)):
        tag = f"{gp:.1f}%\n(峰{pk:.1f}dB)" if i < 3 else f"{gp:.1f}%\n调{tn}栋/-{fc}层"
        ax3.text(i, gp + 0.6, tag, ha="center", va="bottom", fontsize=7.1, fontweight="bold",
                 color="#475569" if i < 3 else "#0f172a")
    ax3.set_xticks(xs_i)
    ax3.set_xticklabels([f"{s}\n(屏{bl}m)" for s, bl in zip(scs, bar_len)], fontsize=8.3, fontweight="bold")
    ax3.set_ylim(78, 111)
    ax3_r.set_ylim(-15, 250)
    ax3.set_ylabel("住宅计容建筑面积留存率 (%)", fontsize=8.8, fontweight="bold", color="#0f766e")
    ax3_r.set_ylabel("控高削减总层数 (层)", fontsize=8.8, fontweight="bold", color="#dc2626")
    ax3.set_title("(c) 分段降噪等级 vs 住宅控高削减与计容建面留存权衡（S4–S6 均全层 ≤60 dB）", fontsize=10.2, fontweight="bold")
    ax3.grid(axis="y", ls=":", alpha=0.7)
    ax3.legend([bars_gfa, l_cut], ["住宅计容建面留存率 (%)", "控高削减总层数 (层)"], loc="upper right", fontsize=7.4, framealpha=0.95)

    # (d) EX-M1 Front-Row Existing Building Shielding Sensitivity on EX-M2 (Day)
    ax4 = axes[1, 1]
    sw_d = [r for r in summ["exSweep"] if r["period"] == "day"]
    z_styles = [
        (1.5,  "#0f766e", "o-", "EX-M2 地面层 (Z = 1.5 m)"),
        (7.5,  "#2563eb", "s-", "EX-M2 低层 2F–3F (Z = 7.5 m)"),
        (18.0, "#d97706", "^-", "EX-M2 中高层 6F (Z = 18.0 m)"),
        (30.0, "#dc2626", "D-", "EX-M2 顶层参考 (Z = 30.0 m)"),
    ]
    for zh, col, fmt, lbl in z_styles:
        sub = sorted([r for r in sw_d if abs(r["ex_m2_z_m"] - zh) < 0.1], key=lambda x: x["ex_m1_scale"])
        xs_s = [r["ex_m1_scale"] * 100.0 for r in sub]
        ys_s = [r["ex_m2_mean_dBA"] for r in sub]
        ax4.plot(xs_s, ys_s, fmt, color=col, lw=2.2, ms=5.5, label=lbl)
        v0 = next(r["ex_m2_mean_dBA"] for r in sub if r["ex_m1_scale"] == 0.0)
        v1 = next(r["ex_m2_mean_dBA"] for r in sub if r["ex_m1_scale"] == 1.0)
        ax4.annotate(f"现状 -{v0-v1:.1f} dB", xy=(100, v1), xytext=(103, v1 + 0.3), fontsize=7.4, fontweight="bold", color=col,
                     bbox=dict(boxstyle="round,pad=0.14", fc="#ffffffdd", ec="none"))
    ax4.axvline(100.0, color="#334155", ls="-.", lw=1.4, label="现状 SU 实景 EX-M1 (100% · 17 栋)")
    ax4.axvspan(100, 150, color="#dbeafe", alpha=0.35, label="临路更新提容增遮推演区间 (100–150%)")
    ax4.axhline(60.0, color="#991b1b", ls="--", lw=1.1, label="室外 2 类昼间限值 60 dB(A)")
    ax4.set_xlabel("中部前排现状建筑 EX-M1 高度比例（0% 拆除对照 → 100% 现状实景 → 150% 更新提容）", fontsize=8.4, fontweight="bold")
    ax4.set_ylabel("二排现状建筑 EX-M2 昼间平均受噪 [dB(A)]", fontsize=8.8, fontweight="bold")
    ax4.set_xlim(-5, 158)
    ax4.set_title("(d) 中部前排现状建筑 EX-M1 对二排 EX-M2 实景遮挡敏感性", fontsize=10.2, fontweight="bold")
    ax4.legend(loc="lower left", fontsize=7.0, framealpha=0.95)
    ax4.grid(True, ls=":", alpha=0.7)

    fig.suptitle("图 10  三干线主次研判、GB 3096 室外 2 类达标率与分段降噪-控高保容权衡综合统计", fontsize=13.4, fontweight="bold", y=0.985)
    save_dual(fig, "图10_三干线主次研判_2类达标率及降噪控高保容权衡")


def main():
    geom, summ, grids = load_v3()
    print("Generating 10 Flagship V3 editable SVG + 300-DPI PNG desensitized plates...")
    plot_01(geom);               print("  [01/10] OK")
    plot_02(geom, grids);        print("  [02/10] OK")
    plot_03(geom, grids, summ);  print("  [03/10] OK")
    plot_04(geom, grids, summ);  print("  [04/10] OK")
    plot_05(geom, grids, summ);  print("  [05/10] OK")
    plot_06(geom, grids, summ);  print("  [06/10] OK")
    plot_07(geom, grids, summ);  print("  [07/10] OK")
    plot_08(geom, grids, summ);  print("  [08/10] OK")
    plot_09(summ);               print("  [09/10] OK")
    plot_10(summ);               print("  [10/10] OK")
    print("ALL 10 FLAGSHIP V3 EDITABLE SVG + 300 DPI PNG PLATES COMPLETE!")


if __name__ == "__main__":
    main()
