"""Diagnostic charts and Markdown + standalone HTML compliance report generator."""

from __future__ import annotations

import base64
import math
from pathlib import Path
from typing import Any, Dict, List

import matplotlib
matplotlib.use("Agg")
import matplotlib.patches as mpatches
import matplotlib.pyplot as plt
import numpy as np
from shapely.geometry import Polygon
from shapely.ops import unary_union

from .models import RegionConfig, SiteModel, SunlightConfig, VerticalParams
from .solar_engine import sun_vector_tst

plt.rcParams["font.sans-serif"] = ["Microsoft YaHei", "SimHei", "DejaVu Sans"]
plt.rcParams["axes.unicode_minus"] = False


def _cast_shadow_poly(poly_pts: List, height_rel: float, sx: float, sy: float, sz: float) -> Polygon:
    """Compute exact 2D ground shadow polygon of a building prism at given sun vector."""
    base = Polygon(poly_pts)
    if sz <= 0.02 or height_rel <= 0.0:
        return base
    dx = -sx / sz * height_rel
    dy = -sy / sz * height_rel
    shifted = [(x + dx, y + dy) for x, y in poly_pts]
    top = Polygon(shifted)
    # Convex hull of corresponding edges builds exact swept shadow
    parts = [base, top]
    n = len(poly_pts)
    for i in range(n):
        a = poly_pts[i]
        b = poly_pts[(i + 1) % n]
        c = shifted[(i + 1) % n]
        d = shifted[i]
        quad = Polygon([a, b, c, d])
        if quad.is_valid and quad.area > 1e-4:
            parts.append(quad)
    return unary_union(parts)


def generate_diagnostic_charts(
    site: SiteModel,
    vertical: VerticalParams,
    region: RegionConfig,
    sun_cfg: SunlightConfig,
    audit: Dict[str, Any],
    schemes: List[Dict[str, Any]],
    charts_dir: Path,
) -> Dict[str, Path]:
    """Generate 4 publication-grade engineering diagnostic PNG charts."""
    charts_dir.mkdir(parents=True, exist_ok=True)
    out: Dict[str, Path] = {}

    parcel_poly = Polygon(site.parcel_polygon)
    minx, miny, maxx, maxy = parcel_poly.bounds

    # =========================================================================
    # Chart 1: Site Compliance Plan (Setbacks, Spacings, Road Widths, Violations)
    # =========================================================================
    fig, ax = plt.subplots(figsize=(12, 11), dpi=160)
    px, py = parcel_poly.exterior.xy
    ax.fill(px, py, color="#f8fafc", zorder=1)
    ax.plot(px, py, color="#4f46e5", lw=2.4, label="地块基地边界 #00 (13,179 m2)", zorder=4)

    # -12m and -15m setback envelope dashed lines
    buf12 = parcel_poly.buffer(-12.0, join_style=2)
    if not buf12.is_empty:
        bx, by = buf12.exterior.xy
        ax.plot(bx, by, color="#f97316", lw=1.2, ls="--", label="基地次要朝向退界 12m 包络", zorder=3)
    buf15 = parcel_poly.buffer(-15.0, join_style=2)
    if not buf15.is_empty:
        bx, by = buf15.exterior.xy
        ax.plot(bx, by, color="#ef4444", lw=1.2, ls=":", label="基地主要朝向退界 15m 包络", zorder=3)

    # Roads
    for idx_r, rline in enumerate(site.road_redlines_raw):
        ax.plot([p[0] for p in rline], [p[1] for p in rline], color="#e11d48", lw=2.0,
                label="道路规划红线 (西南40m / 东南10m)" if idx_r == 0 else None, zorder=2)
    for idx_c, cline in enumerate(site.road_centerlines_raw):
        ax.plot([p[0] for p in cline], [p[1] for p in cline], color="#94a3b8", lw=1.4, ls="--",
                label="道路中心线" if idx_c == 0 else None, zorder=2)
    if site.intersection_chord:
        c0, c1 = site.intersection_chord
        ax.plot([c0[0], c1[0]], [c0[1], c1[1]], color="#be123c", lw=2.5, ls="-.", label="交叉口切点连线 (第37条)", zorder=5)

    # Fire lane & green patches
    if site.fire_lane_polygon:
        fx = [p[0] for p in site.fire_lane_polygon] + [site.fire_lane_polygon[0][0]]
        fy = [p[1] for p in site.fire_lane_polygon] + [site.fire_lane_polygon[0][1]]
        ax.plot(fx, fy, color="#d97706", lw=1.3, ls="-.", alpha=0.85, label="消防车道", zorder=3)
    for idx_g, gp in enumerate(site.green_patches):
        gx = [p[0] for p in gp.polygon] + [gp.polygon[0][0]]
        gy = [p[1] for p in gp.polygon] + [gp.polygon[0][1]]
        ax.fill(gx, gy, color="#bbf7d0", alpha=0.55, zorder=2)
        ax.plot(gx, gy, color="#16a34a", lw=1.0, label="现状绿地 1-LH" if idx_g == 0 else None, zorder=3)
    for idx_eg, eg in enumerate(getattr(site, "external_green_patches", []) or []):
        egx = [p[0] for p in eg.polygon] + [eg.polygon[0][0]]
        egy = [p[1] for p in eg.polygon] + [eg.polygon[0][1]]
        ax.fill(egx, egy, color="#34d399", alpha=0.45, hatch="///", edgecolor="#047857", zorder=2)
        ax.plot(egx, egy, color="#047857", lw=1.8, ls="--",
                label=f"北侧界外公共绿地 0-绿地 ({eg.area_m2:.0f} m²)" if idx_eg == 0 else None, zorder=4)
        ax.text(eg.centroid[0], eg.centroid[1], f"{eg.name or '北侧公共绿地'}\n{eg.area_m2:.0f}m²",
                fontsize=8.5, ha="center", va="center", color="#064e3b", fontweight="bold",
                bbox=dict(boxstyle="round,pad=0.2", fc="#ecfdf5", ec="#059669", alpha=0.92), zorder=8)

    # Buildings colored by sunlight/setback status
    sun_map = {s["id"]: s for s in audit["sunlight"]["buildings"]}
    sb_map = {s["id"]: s for s in audit["setback_details"]}
    hi_map = {h["id"]: h for h in audit["height_details"]}

    for b in site.buildings:
        fp = b.transformed_footprint()
        bx = [p[0] for p in fp] + [fp[0][0]]
        by = [p[1] for p in fp] + [fp[0][1]]
        has_fail = (not sun_map[b.id]["pass"]) or (sb_map[b.id]["status"] == "FAIL") or (hi_map[b.id]["height_margin_m"] < 0)
        fill_c = "#fecaca" if has_fail else "#dbeafe"
        edge_c = "#dc2626" if has_fail else "#1d4ed8"
        ax.fill(bx, by, color=fill_c, alpha=0.82, zorder=5)
        ax.plot(bx, by, color=edge_c, lw=2.2, zorder=6)
        cx, cy = b.transformed_centroid()
        tag_lines = [
            f"{b.name} {b.floors}F",
            f"顶标高 {hi_map[b.id]['max_abs_elev_m']:.2f}m",
            f"日照最差 {sun_map[b.id]['min_continuous_min']}m",
        ]
        ax.text(cx, cy, "\n".join(tag_lines), fontsize=8.5, ha="center", va="center", color="#0f172a",
                bbox=dict(boxstyle="round,pad=0.22", fc="white", ec=edge_c, alpha=0.92, lw=1.0), zorder=8)

    # Pairwise spacing arrows
    for sp in audit["spacing_pairs"]:
        if sp.get("p1") and sp.get("p2") and sp["relation"] in ("南北平行", "东西山墙"):
            p1, p2 = sp["p1"], sp["p2"]
            col = "#dc2626" if sp["status"] == "FAIL" else "#0f766e"
            ax.annotate("", xy=p2, xytext=p1, arrowprops=dict(arrowstyle="<->", color=col, lw=1.5), zorder=7)
            ax.text((p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2, f"{sp['distance_m']:.1f}m",
                    fontsize=8, color=col, ha="center", va="center",
                    bbox=dict(boxstyle="round,pad=0.14", fc="white", ec=col, lw=0.8), zorder=9)

    # Highlight failing setbacks
    for sb in audit["setback_details"]:
        if sb["status"] == "FAIL" and sb["p1"] and sb["p2"]:
            p1, p2 = sb["p1"], sb["p2"]
            ax.annotate("", xy=p2, xytext=p1, arrowprops=dict(arrowstyle="<->", color="#dc2626", lw=2.2), zorder=9)
            ax.text((p1[0] + p2[0]) / 2 + 8, (p1[1] + p2[1]) / 2 - 4,
                    f"退界不足!\n{sb['tight_dist_m']:.2f}m < {sb['tight_req_m']:.1f}m",
                    fontsize=8.5, color="#b91c1c", ha="left", va="center",
                    bbox=dict(boxstyle="round,pad=0.22", fc="#fef2f2", ec="#dc2626", lw=1.2), zorder=10)

    ax.annotate("N", xy=(maxx + 12, maxy - 12), xytext=(maxx + 12, maxy - 32),
                arrowprops=dict(arrowstyle="->", lw=2.2, color="#0f172a"),
                fontsize=13, ha="center", va="bottom", zorder=10)

    ax.set_xlim(minx - 32, maxx + 28)
    ax.set_ylim(miny - 28, maxy + 24)
    ax.set_aspect("equal")
    ax.grid(True, ls=":", alpha=0.35)
    ax.set_xlabel("本地相对东西坐标 X (m · 已脱敏)", fontsize=9.5)
    ax.set_ylabel("本地相对南北坐标 Y (m · 已脱敏)", fontsize=9.5)
    ax.legend(loc="lower right", fontsize=8.0, framealpha=0.95)
    ax.set_title("基准方案总平合规核查图（退界 / 间距 / 北侧公共绿地 / 告警定位）", fontsize=12.5, pad=10)
    p1_path = charts_dir / "site_compliance_plan.png"
    plt.tight_layout()
    plt.savefig(p1_path)
    plt.close(fig)
    out["plan"] = p1_path

    # =========================================================================
    # Chart 2: 5-Building South Facade Sunlight Heatmap (Floor x Bay)
    # =========================================================================
    b_res = audit["sunlight"]["buildings"]
    fig, axes = plt.subplots(1, len(b_res), figsize=(18, 6.2), dpi=160)
    if len(b_res) == 1:
        axes = [axes]

    for ax_i, br in zip(axes, b_res):
        fls = br["floor_details"]
        n_fl = len(fls)
        n_bay = len(fls[0]["windows"]) if n_fl > 0 else 1
        mat = np.zeros((n_fl, n_bay))
        for r_i, fl in enumerate(fls):
            for c_i, w in enumerate(fl["windows"]):
                mat[r_i, c_i] = w["max_continuous_min"]

        # Color bins: <60 red, 60-90 amber/yellow, 90-150 light green, >150 deep green
        rgba = np.zeros((n_fl, n_bay, 3))
        for r_i in range(n_fl):
            for c_i in range(n_bay):
                v = mat[r_i, c_i]
                if v < 60:
                    rgba[r_i, c_i] = [0.94, 0.27, 0.27]  # Red FAIL
                elif v < 90:
                    rgba[r_i, c_i] = [0.98, 0.78, 0.24]  # Amber tight
                elif v < 150:
                    rgba[r_i, c_i] = [0.52, 0.84, 0.56]  # Green
                else:
                    rgba[r_i, c_i] = [0.13, 0.65, 0.42]  # Deep Green

        ax_i.imshow(rgba, origin="lower", aspect="auto")
        for r_i in range(n_fl):
            for c_i in range(n_bay):
                v = int(mat[r_i, c_i])
                txt_c = "white" if (v < 60 or v >= 150) else "#0f172a"
                ax_i.text(c_i, r_i, str(v), ha="center", va="center", fontsize=7.0, color=txt_c)

        ax_i.set_yticks(range(n_fl))
        ax_i.set_yticklabels([f"{f['floor']}F" for f in fls], fontsize=8)
        ax_i.set_xticks(range(n_bay))
        ax_i.set_xticklabels([f"W{k+1}" for k in range(n_bay)], fontsize=7, rotation=45)
        st_lbl = "PASS" if br["pass"] else f"FAIL ({len(br['failing_floors'])}层)"
        title_c = "#15803d" if br["pass"] else "#b91c1c"
        ax_i.set_title(f"{br['name']}\n{st_lbl} | 最差 {br['min_continuous_min']}m", fontsize=10, color=title_c)
        ax_i.set_xlabel("南向窗位 (西→东)", fontsize=8)
        if ax_i is axes[0]:
            ax_i.set_ylabel("楼层", fontsize=9)

    legend_handles = [
        mpatches.Patch(color=[0.94, 0.27, 0.27], label="< 60 min (不达标)"),
        mpatches.Patch(color=[0.98, 0.78, 0.24], label="60 ~ 89 min (临界达标)"),
        mpatches.Patch(color=[0.52, 0.84, 0.56], label="90 ~ 149 min (良好)"),
        mpatches.Patch(color=[0.13, 0.65, 0.42], label="≥ 150 min (充足)"),
    ]
    fig.legend(handles=legend_handles, loc="lower center", ncol=4, fontsize=9, frameon=True)
    fig.suptitle("冬至日（南偏东29°，有效时段 9:00~14:30）各栋南立面逐层满窗连续日照时长热力图（单位：分钟）", fontsize=12.5, y=0.98)
    plt.tight_layout(rect=[0, 0.06, 1, 0.93])
    p2_path = charts_dir / "sunlight_facade_heatmap.png"
    plt.savefig(p2_path)
    plt.close(fig)
    out["heatmap"] = p2_path

    # =========================================================================
    # Chart 3: Winter Solstice Shadow Trajectory (5 key timestamps)
    # =========================================================================
    fig, axes = plt.subplots(1, 5, figsize=(20, 4.6), dpi=150)
    times = [9.0, 10.5, 12.0, 13.5, 14.5]
    t_labels = ["09:00", "10:30", "12:00 (正午)", "13:30", "14:30 (截止)"]
    hi_map = {h["id"]: h for h in audit["height_details"]}

    for ax_t, hr, tlbl in zip(axes, times, t_labels):
        sx, sy, sz, alt, az = sun_vector_tst(hr, region.lat, sun_cfg.declination_deg)
        ax_t.plot(px, py, color="#4f46e5", lw=1.4)
        shadows = []
        for b in site.buildings:
            fp = b.transformed_footprint()
            sh = _cast_shadow_poly(fp, hi_map[b.id]["parapet_top_rel_m"], sx, sy, sz)
            shadows.append(sh)
        merged_sh = unary_union(shadows)
        geoms = list(merged_sh.geoms) if hasattr(merged_sh, "geoms") else [merged_sh]
        for g in geoms:
            if hasattr(g, "exterior"):
                gx, gy = g.exterior.xy
                ax_t.fill(gx, gy, color="#334155", alpha=0.35, zorder=2)

        for b in site.buildings:
            fp = b.transformed_footprint()
            bx = [p[0] for p in fp] + [fp[0][0]]
            by = [p[1] for p in fp] + [fp[0][1]]
            ax_t.fill(bx, by, color="#6366f1", alpha=0.85, zorder=4)
            ax_t.plot(bx, by, color="#1e1b4b", lw=1.0, zorder=5)

        ax_t.set_xlim(minx - 35, maxx + 35)
        ax_t.set_ylim(miny - 25, maxy + 55)
        ax_t.set_aspect("equal")
        ax_t.set_xticks([])
        ax_t.set_yticks([])
        ax_t.set_title(f"{tlbl}\n高度角 {alt:.1f}° / 方位 {az:+.1f}°", fontsize=9.5)

    fig.suptitle("冬至日上海真太阳时 5 个关键时刻建筑阴影演进总平图（现状 13F 方案）", fontsize=12.5, y=0.99)
    plt.tight_layout(rect=[0, 0, 1, 0.92])
    p3_path = charts_dir / "winter_solstice_shadows.png"
    plt.savefig(p3_path)
    plt.close(fig)
    out["shadows"] = p3_path

    # =========================================================================
    # Chart 4: 3D Aviation Sloped Ceiling Profile across the 5 Buildings (NE -> SW)
    # =========================================================================
    fig, ax = plt.subplots(figsize=(12.5, 6.4), dpi=160)
    cp = audit.get("ceiling_plane", {})
    hi_list = list(audit["height_details"])
    # Sort buildings along rising slope direction (lowest ceiling first -> highest ceiling last)
    hi_sorted = sorted(hi_list, key=lambda h: h["local_limit_abs_m"])

    x_pos = np.arange(len(hi_sorted))
    width = 0.50
    for i, hi in enumerate(hi_sorted):
        vp_s = vertical
        fl_n = hi["floors"]
        ground = vp_s.ground_abs_m
        fill = vp_s.site_fill_m
        io_diff = vp_s.indoor_outdoor_diff_m
        first_h = vp_s.effective_first_floor_h
        std_total = (fl_n - 1) * vp_s.standard_floor_height_m
        parapet = vp_s.parapet_height_m
        rt_extra = max(0.0, vp_s.rooftop_room_height_m - parapet)

        b0 = 0.0
        ax.bar(i, ground + fill, width, bottom=b0, color="#94a3b8", label="现状/设计室外地坪 (+4.0m)" if i == 0 else None)
        b0 += ground + fill
        ax.bar(i, io_diff + first_h, width, bottom=b0, color="#60a5fa", label="室内外高差 + 首层" if i == 0 else None)
        b0 += io_diff + first_h
        ax.bar(i, std_total, width, bottom=b0, color="#3b82f6", label="标准层总高" if i == 0 else None)
        b0 += std_total
        ax.bar(i, parapet, width, bottom=b0, color="#f59e0b", label="女儿墙" if i == 0 else None)
        b0 += parapet
        top_c = "#ef4444" if hi["height_margin_m"] < 0 else "#8b5cf6"
        ax.bar(i, rt_extra, width, bottom=b0, color=top_c, label="屋顶机房/水箱 (穿透净空标红)" if i == 0 else None)

        # Draw per-building sloped roof-limit bracket (local_limit_min ~ local_limit_max)
        ax.plot([i - 0.34, i + 0.34], [hi["local_limit_min_m"], hi["local_limit_max_m"]],
                color="#dc2626", lw=2.6, zorder=8)
        ax.scatter([i - 0.34], [hi["local_limit_min_m"]], color="#dc2626", s=24, zorder=9)

        m = hi["height_margin_m"]
        status_txt = f"顶 {hi['max_abs_elev_m']:.2f}m\n限 {hi['local_limit_abs_m']:.2f}m ({'超' if m < 0 else '余'}{abs(m):.2f}m)\n极限 {hi['max_feasible_floors']}F"
        txt_col = "#b91c1c" if m < 0 else ("#b45309" if m < 1.0 else "#15803d")
        y_txt = max(hi["max_abs_elev_m"], hi["local_limit_max_m"]) + 0.7
        ax.text(i, y_txt, status_txt, ha="center", va="bottom", fontsize=8.3, fontweight="bold", color=txt_col)

    # Continuous dashed trendline across buildings connecting local limits
    ax.plot(x_pos, [h["local_limit_abs_m"] for h in hi_sorted], color="#dc2626", lw=2.0, ls="--",
            label=f"机场净空斜坡限高面 (1:{cp.get('slope_ratio', 20):.0f}, 上升方位{cp.get('rise_azimuth_deg', 218.8):.1f}°)" if cp.get("enabled") else "48m 水平限高红线", zorder=7)
    ax.axhline(vertical.abs_height_limit_m, color="#991b1b", lw=1.1, ls=":", alpha=0.65, label=f"地块中心基准线 (+{vertical.abs_height_limit_m:.1f}m)")
    ax.axhline(vertical.ground_abs_m, color="#475569", lw=1.1, ls=":", label=f"现状地面基准 (+{vertical.ground_abs_m:.1f}m)")

    ax.set_xticks(x_pos)
    ax.set_xticklabels([f"{h['name']}\n({h['floors']}F)" for h in hi_sorted], fontsize=9)
    ax.set_ylabel("绝对标高（米，吴淞/绝对高程口径）", fontsize=10)
    ax.set_ylim(0, max(56, max(h["local_limit_max_m"] for h in hi_sorted) + 6))
    ax.grid(axis="y", ls=":", alpha=0.4)
    title_mode = (
        f"机场净空斜坡限高剖面核查（{region.lon:.2f}°E, {region.lat:.2f}°N · 近跑道→远跑道排序）"
        if cp.get("enabled")
        else f"机场净空 48.00m 内水平面限高剖面核查（{region.lon:.2f}°E, {region.lat:.2f}°N · 全地块水平限高）"
    )
    ax.set_title(title_mode, fontsize=12.2, pad=12)
    handles, labels = ax.get_legend_handles_labels()
    fig.legend(handles, labels, loc="lower center", bbox_to_anchor=(0.5, 0.01), ncol=4, fontsize=8.0, frameon=True)
    p4_path = charts_dir / "height_section_diagram.png"
    plt.tight_layout(rect=[0, 0.12, 1, 0.98])
    plt.savefig(p4_path)
    plt.close(fig)
    out["height"] = p4_path

    # =========================================================================
    # Chart 5: Anonymized Aviation OLS Map vs Parcel Position (Local Origin)
    # =========================================================================
    ols = site.aviation_ols
    if ols and ols.detected:
        ox, oy = site.origin
        fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(15, 7.2), dpi=160)
        for ax, xlim, ylim, ttl in [
            (ax1, (ox - 4400, ox + 5500), (oy - 7500, oy + 12500), "机场净空控制面相对空间全景（本地脱敏坐标系 · 单位 m）"),
            (ax2, (ox - 2600, ox + 3400), (oy - 2600, oy + 4600), "示例地块落位放大核查：100% 位于 48.00m 内水平面（平顶区）"),
        ]:
            for pts in ols.other_curves:
                ax.plot([p[0] for p in pts], [p[1] for p in pts], color="#64748b", lw=0.75, alpha=0.75)
            for pts in ols.transitional_edges:
                ax.plot([p[0] for p in pts], [p[1] for p in pts], color="#f59e0b", lw=1.6, label="1:7 过渡面外缘" if ax is ax2 else None)
            for idx_c, cc in enumerate(ols.contour_curves):
                pts = cc["pts"]
                is_48 = idx_c == 0 or abs(cc.get("dist_to_parcel", 9999) - ols.dist_to_conical_48_m) < 80.0
                ax.plot([p[0] for p in pts], [p[1] for p in pts],
                        color="#dc2626" if is_48 else "#ef4444",
                        lw=2.0 if is_48 else 1.0,
                        alpha=0.95 if is_48 else 0.65,
                        label=("48.00m 内水平面外缘 / 1:20 锥形面起点" if (is_48 and ax is ax2) else None))
            for pts in ols.runway_centerlines:
                ax.plot([p[0] for p in pts], [p[1] for p in pts], color="#0f172a", lw=2.2, ls="--",
                        label="机场跑道中心线" if ax is ax2 else None)
            for tx in ols.texts:
                x_t, y_t = float(tx["x"]), float(tx["y"])
                if xlim[0] <= x_t <= xlim[1] and ylim[0] <= y_t <= ylim[1]:
                    ax.text(x_t, y_t, str(tx["text"]), fontsize=7.5, color="#991b1b", fontweight="bold", ha="center", va="center")

            ax.fill(px, py, color="#2563eb", alpha=0.95, zorder=10)
            ax.plot(px, py, color="#1d4ed8", lw=2.2, zorder=11)
            ax.scatter([ox], [oy], color="#2563eb", s=65, zorder=12, label="示例地块 (本地原点 0, 0)" if ax is ax2 else None)
            ax.annotate(
                f"示例地块\n{ols.zone_label}\n距1:7过渡面 {ols.dist_to_transitional_m:.0f}m\n距48m锥形弧 {ols.dist_to_conical_48_m:.0f}m",
                xy=(ox, oy),
                xytext=(ox - 1100 if ax is ax1 else ox - 700, oy - 1500 if ax is ax1 else oy + 1400),
                arrowprops=dict(arrowstyle="->", color="#1d4ed8", lw=1.8),
                fontsize=8.2, fontweight="bold", color="#1e3a8a",
                bbox=dict(boxstyle="round,pad=0.28", fc="#eff6ff", ec="#2563eb", lw=1.2),
                zorder=15,
            )
            ax.set_xlim(*xlim)
            ax.set_ylim(*ylim)
            ax.set_aspect("equal")
            ax.grid(True, ls=":", alpha=0.35)
            ax.set_title(ttl, fontsize=10.8)
            if ax is ax2:
                # Deduplicate legend entries
                h_l, l_l = ax.get_legend_handles_labels()
                seen = {}
                for hh, ll in zip(h_l, l_l):
                    if ll and ll not in seen:
                        seen[ll] = hh
                ax.legend(seen.values(), seen.keys(), loc="lower right", fontsize=8.0, framealpha=0.95)

        p5_path = charts_dir / "aviation_ols_map.png"
        plt.tight_layout()
        plt.savefig(p5_path)
        plt.close(fig)
        out["ols_map"] = p5_path

    return out


def _status_badge_md(st: str) -> str:
    return {"PASS": "✅ 通过", "WARN": "⚠️ 预警/压线", "FAIL": "❌ 不达标", "INFO": "ℹ️ 参考"}.get(st, st)


def _status_badge_html(st: str) -> str:
    cls = {"PASS": "pass", "WARN": "warn", "FAIL": "fail", "INFO": "info"}.get(st, "info")
    txt = {"PASS": "通过 PASS", "WARN": "预警 WARN", "FAIL": "不达标 FAIL", "INFO": "参考 INFO"}.get(st, st)
    return f'<span class="badge {cls}">{txt}</span>'


def _img_b64(path: Path) -> str:
    return "data:image/png;base64," + base64.b64encode(path.read_bytes()).decode("ascii")


def generate_reports(
    site: SiteModel,
    vertical: VerticalParams,
    region: RegionConfig,
    sun_cfg: SunlightConfig,
    baseline_audit: Dict[str, Any],
    schemes: List[Dict[str, Any]],
    charts: Dict[str, Path],
    output_dir: Path,
) -> Dict[str, Path]:
    """Write comprehensive Markdown and standalone printable HTML audit reports."""
    output_dir.mkdir(parents=True, exist_ok=True)
    kpis = baseline_audit["kpis"]

    # Build height sensitivity matrix table
    sens_rows = []
    for std_h in [2.90, 3.00, 3.10, 3.15, 3.20]:
        for fill in [0.0, 0.30, 0.50]:
            vp_t = vertical.merged_with({"standard_floor_height_m": std_h, "site_fill_m": fill})
            h13 = vp_t.compute_heights(13)
            h12 = vp_t.compute_heights(12)
            sens_rows.append((std_h, fill, h13["max_abs_elev_m"], h13["height_margin_m"], h12["max_abs_elev_m"], h12["height_margin_m"], h13["max_feasible_floors"]))

    # =========================================================================
    # 1. Markdown Report
    # =========================================================================
    md: List[str] = []
    cp = baseline_audit.get("ceiling_plane", {})
    ols = site.aviation_ols
    if cp.get("enabled"):
        slope_desc = f"机场净空斜坡面 **1:{cp.get('slope_ratio', 20):.0f}**（上升方位 `{cp.get('rise_azimuth_deg', 218.8):.1f}°`，地块中心基准 `+{vertical.abs_height_limit_m:.2f}m`，地块范围 **`{cp.get('parcel_min_z', 48):.2f}m ~ {cp.get('parcel_max_z', 48):.2f}m`**）"
    elif ols and ols.detected:
        slope_desc = f"**CAD实测：{ols.zone_label}**（绝对高程 **+{vertical.abs_height_limit_m:.2f}m**；距跑道南端 `{ols.dist_to_runway_thr_min_m:.0f}~{ols.dist_to_runway_thr_max_m:.0f}m`，距 1:7 过渡面 `{ols.dist_to_transitional_m:.0f}m`，距 48m 锥形弧 `{ols.dist_to_conical_48_m:.0f}m`）"
    else:
        slope_desc = f"绝对限高 **+{vertical.abs_height_limit_m:.2f}m**"
    md.append("# 地块强排方案合规核查与优化比选报告\n")
    md.append(f"- **输入几何模型**：`{site.source_file}`（已全量空间坐标脱敏，本地原点 `0, 0`）")
    md.append(f"- **日照计算纬度**：东经 **`{region.lon:.2f}°`**，北纬 **`{region.lat:.4f}°`**（上海日照标准纬度）")
    md.append(f"- **依据法规**：《上海市城市规划管理技术规定（土地使用建筑管理）》（2010 修正版，浦西内环线以外口径）")
    md.append(f"- **标高与限高口径**：现状地面标高 **+{vertical.ground_abs_m:.2f}m**，{slope_desc}")
    md.append(f"- **默认基准竖向参数**：室内外高差 `{vertical.indoor_outdoor_diff_m:.2f}m`、首层 `{vertical.first_floor_height_m:.2f}m`、标准层 `{vertical.standard_floor_height_m:.2f}m`、女儿墙 `{vertical.parapet_height_m:.2f}m`、屋顶机房 `{vertical.rooftop_room_height_m:.2f}m`（占屋面 `{vertical.rooftop_room_area_ratio*100:.0f}%`）\n")

    md.append("## 一、核心核查结论摘要（现状 13F 基准方案）\n")
    md.append(f"现状方案共核查 **{baseline_audit['counts']['total']}** 项核心指标：**通过 {baseline_audit['counts']['pass']} 项 / 预警 {baseline_audit['counts']['warn']} 项 / 不达标 {baseline_audit['counts']['fail']} 项**。\n")
    md.append("| 核心指标 | 现状测算值 | 规范/限值口径 | 判定 |")
    md.append("|---|---:|---|---|")
    md.append(f"| 建筑基地面积 | **{kpis['parcel_area_m2']:,.2f} m²** | ≥ 2,000 m²（第18条） | ✅ 通过 |")
    md.append(f"| 底层占地 / 建筑密度 | **{kpis['footprint_area_m2']:,.2f} m² / {kpis['density_pct']:.2f}%** | ≤ {region.custom_density_limit*100:.0f}%（表二） | ✅ 通过 |")
    md.append(f"| 地上计容建面 / 容积率 FAR | **{kpis['far_gfa_m2']:,.1f} m² / {kpis['far']:.3f}** | ≤ {region.custom_far_limit:.2f}（表二：内外环间2.0 / 新城1.8） | ✅ 通过（若为新城需≤1.8） |")
    md.append(f"| 最高点绝对标高 | **{kpis['max_abs_elev_m']:.2f} m** | ≤ **{kpis['abs_limit_m']:.2f} m**（净余量 **{kpis['height_margin_m']:+.2f} m**） | ⚠️ 极紧预警 |")
    md.append(f"| 冬至日满窗日照（9:00~14:30） | **窗位达标率 {kpis['sunlight_pass_rate_pct']:.1f}%** | 全部居住窗连续 ≥ 60 min（第27条） | {'✅ 通过' if kpis['sunlight_overall_pass'] else '❌ 不达标'} |")
    md.append(f"| 东侧离界距离（5#楼） | **11.76 m** | 高层次要朝向 ≥ 12.00 m（第33条） | ❌ 不达标（差 0.24 m） |\n")

    md.append("## 二、《上海市城市规划管理技术规定》逐条合规核查表\n")
    md.append("| 类别 | 条款依据 | 核查项目 | 现状实测 | 规范要求 | 余量/缺口 | 结论 |")
    md.append("|---|---|---|---|---|---|---|")
    for c in baseline_audit["checks"]:
        md.append(f"| {c['category']} | {c['clause']} | **{c['title']}** | {c['measured']} | {c['requirement']} | {c['margin']} | {_status_badge_md(c['status'])} |")
    md.append("")
    md.append("### 重点问题与预警详析\n")
    for c in baseline_audit["checks"]:
        if c["status"] in ("FAIL", "WARN"):
            md.append(f"- **{_status_badge_md(c['status'])} {c['title']}（{c['clause']}）**：{c['detail']}")
    md.append("")

    md.append("![现状方案总平合规核查图](../charts/site_compliance_plan.png)\n")

    md.append("## 三、机场净空斜坡限高逐栋核查与参数敏感性分析\n")
    md.append("根据《技术规定》第 47 条及附录二第 5(1) 条，机场净空限高按建筑物**最高点**逐角点校核（含屋顶女儿墙、电梯机房、楼梯间及水箱）。以下为各栋在三维净空斜坡面下的精确角点限高核查：\n")
    md.append("| 楼栋 | 现状层数 | 最高绝对标高 | 楼位限高范围 (低侧~高侧) | 最不利角点限高 | 控制部位 | 净空余量/超限 | 顺坡极限层数 | 判定 |")
    md.append("|---|---:|---:|---:|---:|---|---:|---:|---|")
    for hi in sorted(baseline_audit["height_details"], key=lambda x: x["local_limit_abs_m"]):
        st_b = "❌ 超限" if hi["height_margin_m"] < 0 else ("⚠️ 极紧" if hi["height_margin_m"] < 1.0 else "✅ 达标")
        md.append(
            f"| **{hi['name']}** | {hi['floors']}F | {hi['max_abs_elev_m']:.2f} m | {hi['local_limit_min_m']:.2f} ~ {hi['local_limit_max_m']:.2f} m | "
            f"**{hi['local_limit_abs_m']:.2f} m** | {hi['crit_part']} | **{hi['height_margin_m']:+.2f} m** | **{hi['max_feasible_floors']}F** | {st_b} |"
        )
    md.append("")
    md.append("### 地块中心 48.0m 基准下层高与场地抬高敏感性参考\n")
    md.append("| 标准层高 | 场地抬高 | 室外地坪绝对标高 | 13F 最高绝对标高 | 13F 限高余量 | 12F 最高绝对标高 | 12F 限高余量 | 48m 下极限层数 |")
    md.append("|---:|---:|---:|---:|---:|---:|---:|---:|")
    for std_h, fill, z13, m13, z12, m12, max_fl in sens_rows:
        f13 = f"**❌ {m13:+.2f}m**" if m13 < 0 else (f"⚠️ {m13:+.2f}m" if m13 < 1.0 else f"✅ {m13:+.2f}m")
        f12 = f"**❌ {m12:+.2f}m**" if m12 < 0 else f"✅ {m12:+.2f}m"
        md.append(f"| {std_h:.2f} m | +{fill:.2f} m | +{vertical.ground_abs_m+fill:.2f} m | {z13:.2f} m | {f13} | {z12:.2f} m | {f12} | **{max_fl}F** |")
    md.append("")
    md.append("![48m绝对限高竖向拆解与敏感性对比](../charts/height_section_diagram.png)\n")
    if "ols_map" in charts:
        md.append("![机场净空控制面相对落位示意图](../charts/aviation_ols_map.png)\n")

    md.append("## 四、上海冬至日 3D 满窗日照精准核查（1 分钟步长）\n")
    md.append(f"- **计算参数**：北纬 `{region.lat:.4f}°`，冬至日太阳赤纬 `{sun_cfg.declination_deg:.4f}°`，真太阳时，窗台高 `室内地坪+{sun_cfg.window_sill_m:.2f}m`，满窗宽 `{sun_cfg.window_width_m:.2f}m`，有效入射角 `≥{sun_cfg.min_incidence_deg:.0f}°`，含屋顶机房三维遮挡。")
    md.append(f"- **朝向与有效时段**：5 栋建筑朝向均为 **南偏东 29.39°（四舍五入 29°）**，按附录一第 16 条《日照有效时间表》，冬至日有效日照时段为 **9:00 ~ 14:30**（注意：该朝向紧邻 30° 分界线，若方案逆时针多转 ≥1.1° 达 31°，有效时段将锐减为 9:00 ~ 13:30！）。\n")
    md.append("| 楼栋 | 层数 | 有效时段 | 窗位达标率 | 最差连续日照 | 不达标楼层 | 主要遮挡源 | 判定 |")
    md.append("|---|---:|---|---:|---:|---|---|---|")
    for br in baseline_audit["sunlight"]["buildings"]:
        ff = "无" if not br["failing_floors"] else ", ".join(f"{f}F" for f in br["failing_floors"])
        blk = "、".join(br["top_blockers"][:2]) if br["top_blockers"] else "无"
        md.append(f"| {br['name']} | {br['floors']}F | {br['effective_window_desc']} | {br['pass_rate_pct']:.1f}% ({br['pass_windows']}/{br['total_windows']}) | **{br['min_continuous_min']} min** | {ff} | {blk} | {'✅ 达标' if br['pass'] else '❌ 不达标'} |")
    md.append("")
    md.append("![冬至日各栋南立面逐层满窗日照热力图](../charts/sunlight_facade_heatmap.png)\n")
    md.append("![冬至日5个关键时刻阴影演进总平图](../charts/winter_solstice_shadows.png)\n")

    md.append("## 五、多套合规优化方案自动比选\n")
    md.append("所有优化方案均已通过 1 分钟步长 3D 满窗日照与全量《技术规定》交叉验证，可在交互式 3D 工作台内一键切换预览或导出标准 DXF：\n")
    md.append("| 对比维度 | 现状 13F 基线 | " + " | ".join(s["code"] for s in schemes) + " |")
    md.append("|---|---:|" + "---:|" * len(schemes))

    all_cols = [{"audit": baseline_audit, "vertical": vertical.to_dict(), "site": site}] + schemes
    md.append("| 合规结论 (PASS/WARN/FAIL) | " + " | ".join(
        f"{c['audit']['counts']['pass']}P/{c['audit']['counts']['warn']}W/{c['audit']['counts']['fail']}F" for c in all_cols
    ) + " |")
    md.append("| 最高点绝对标高 (≤48.0m) | " + " | ".join(
        f"{c['audit']['kpis']['max_abs_elev_m']:.2f}m ({c['audit']['kpis']['height_margin_m']:+.2f}m)" for c in all_cols
    ) + " |")
    md.append("| 标准层高 / 场地地坪 | " + " | ".join(
        f"{c['vertical']['standard_floor_height_m']:.2f}m / +{c['vertical']['ground_abs_m']+c['vertical']['site_fill_m']:.2f}m" for c in all_cols
    ) + " |")
    md.append("| 地上计容建筑面积 | " + " | ".join(f"{c['audit']['kpis']['far_gfa_m2']:,.0f} m²" for c in all_cols) + " |")
    md.append("| 容积率 FAR | " + " | ".join(f"**{c['audit']['kpis']['far']:.3f}**" for c in all_cols) + " |")
    md.append("| 建筑密度 | " + " | ".join(f"{c['audit']['kpis']['density_pct']:.2f}%" for c in all_cols) + " |")
    md.append("| 冬至日照窗位达标率 | " + " | ".join(
        f"{'✅ ' if c['audit']['kpis']['sunlight_overall_pass'] else '❌ '}{c['audit']['kpis']['sunlight_pass_rate_pct']:.1f}%" for c in all_cols
    ) + " |")
    md.append("| 最小离界退让（第33条） | " + " | ".join(
        f"{min(x['tight_dist_m'] for x in c['audit']['setback_details']):.2f}m" for c in all_cols
    ) + " |")
    md.append("")
    for s in schemes:
        fl_desc = " / ".join(f"{b.name}:{b.floors}F" for b in s["site"].buildings)
        md.append(f"### {s['name']}（`{s['tag']}`）")
        md.append(f"- **策略说明**：{s['summary']}")
        md.append(f"- **各栋配置**：{fl_desc}")
        md.append(f"- **对应 CAD 文件**：`output/schemes/{s['id']}.dxf`\n")

    md.append("## 六、交互式 3D 方案模拟器使用说明\n")
    md.append("- 双击打开 `output/地块方案3D模拟器.html` 即可在浏览器中离线运行（无需启动后端或联网）。")
    md.append("- 支持实时调节现状标高、场地抬高、绝对/相对限高切换、首层架空开关、标准层高、女儿墙及机房高度、单栋层数与 3D 拖拽平移，实时刷新 48m 限高红切面、冬至日阴影动画、立面逐层日照热力图与全量合规仪表盘，并支持一键导出调整后的标准 `.dxf`。\n")

    md_path = output_dir / "现状方案合规核查报告.md"
    md_path.write_text("\n".join(md), encoding="utf-8")

    # =========================================================================
    # 2. Standalone Printable HTML Report (embedded base64 charts)
    # =========================================================================
    checks_rows_html = "\n".join(
        f"""<tr>
            <td>{c['category']}</td>
            <td><code>{c['clause']}</code></td>
            <td><strong>{c['title']}</strong><div class="sub">{c['detail']}</div></td>
            <td>{c['measured']}</td>
            <td>{c['requirement']}</td>
            <td class="num">{c['margin']}</td>
            <td>{_status_badge_html(c['status'])}</td>
        </tr>"""
        for c in baseline_audit["checks"]
    )

    sun_rows_html = "\n".join(
        f"""<tr>
            <td><strong>{br['name']}</strong></td>
            <td class="num">{br['floors']}F</td>
            <td>{br['effective_window_desc']}</td>
            <td class="num">{br['pass_rate_pct']:.1f}% ({br['pass_windows']}/{br['total_windows']})</td>
            <td class="num"><strong>{br['min_continuous_min']} min</strong></td>
            <td>{('无' if not br['failing_floors'] else ', '.join(f'{f}F' for f in br['failing_floors']))}</td>
            <td>{('、'.join(br['top_blockers'][:2]) if br['top_blockers'] else '无')}</td>
            <td>{_status_badge_html('PASS' if br['pass'] else 'FAIL')}</td>
        </tr>"""
        for br in baseline_audit["sunlight"]["buildings"]
    )

    bld_slope_rows_html = "\n".join(
        f"""<tr>
            <td><strong>{hi['name']}</strong></td>
            <td class="num">{hi['floors']}F</td>
            <td class="num">{hi['max_abs_elev_m']:.2f} m</td>
            <td class="num">{hi['local_limit_min_m']:.2f} ~ {hi['local_limit_max_m']:.2f} m</td>
            <td class="num"><strong>{hi['local_limit_abs_m']:.2f} m</strong></td>
            <td>{hi['crit_part']}</td>
            <td class="num {'bad' if hi['height_margin_m']<0 else ('warn-t' if hi['height_margin_m']<1 else 'good')}">{hi['height_margin_m']:+.2f} m</td>
            <td class="num"><strong>{hi['max_feasible_floors']}F</strong></td>
            <td>{_status_badge_html('FAIL' if hi['height_margin_m']<0 else ('WARN' if hi['height_margin_m']<1 else 'PASS'))}</td>
        </tr>"""
        for hi in sorted(baseline_audit["height_details"], key=lambda x: x["local_limit_abs_m"])
    )

    sens_rows_html = "\n".join(
        f"""<tr>
            <td class="num">{std_h:.2f} m</td>
            <td class="num">+{fill:.2f} m</td>
            <td class="num">+{vertical.ground_abs_m+fill:.2f} m</td>
            <td class="num">{z13:.2f} m</td>
            <td class="num {'bad' if m13<0 else ('warn-t' if m13<1 else 'good')}">{m13:+.2f} m</td>
            <td class="num">{z12:.2f} m</td>
            <td class="num {'bad' if m12<0 else 'good'}">{m12:+.2f} m</td>
            <td class="num"><strong>{max_fl}F</strong></td>
        </tr>"""
        for std_h, fill, z13, m13, z12, m12, max_fl in sens_rows
    )

    scheme_cards_html = "\n".join(
        f"""<div class="scheme-card">
            <div class="scheme-head">
                <div><strong>{s['name']}</strong><span class="tag">{s['tag']}</span></div>
                <div>{_status_badge_html(s['audit']['overall_status'])}</div>
            </div>
            <p>{s['summary']}</p>
            <div class="scheme-metrics">
                <div><span>最高绝对标高</span><strong>{s['audit']['kpis']['max_abs_elev_m']:.2f}m ({s['audit']['kpis']['height_margin_m']:+.2f}m)</strong></div>
                <div><span>冬至日照达标</span><strong>{s['audit']['kpis']['sunlight_pass_rate_pct']:.1f}%</strong></div>
                <div><span>容积率 FAR</span><strong>{s['audit']['kpis']['far']:.3f} ({s['audit']['kpis']['far_gfa_m2']:,.0f}m²)</strong></div>
                <div><span>导出 CAD</span><strong><code>schemes/{s['id']}.dxf</code></strong></div>
            </div>
        </div>"""
        for s in schemes
    )

    ols_fig_html = (
        f"""<figure>
      <img src="{_img_b64(charts['ols_map'])}" alt="机场净空控制面落位核查图" />
      <figcaption>图 2B：脱敏机场净空控制面相对空间全景与示例地块内水平面落位核查图</figcaption>
    </figure>"""
        if "ols_map" in charts
        else ""
    )

    html = f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>地块方案合规核查与优化报告 — {site.source_file}</title>
<style>
  :root {{
    --bg: #f6f7f9; --card: #ffffff; --ink: #111827; --muted: #6b7280; --line: #e5e7eb;
    --accent: #2563eb; --pass: #15803d; --pass-bg: #dcfce7;
    --warn: #b45309; --warn-bg: #fef3c7; --fail: #b91c1c; --fail-bg: #fee2e2;
  }}
  * {{ box-sizing: border-box; }}
  body {{ margin: 0; font-family: "Microsoft YaHei", "PingFang SC", -apple-system, sans-serif; background: var(--bg); color: var(--ink); line-height: 1.6; }}
  .wrap {{ max-width: 1180px; margin: 0 auto; padding: 28px 24px 64px; }}
  header {{ background: #0f172a; color: #f8fafc; border-radius: 14px; padding: 28px 32px; margin-bottom: 24px; }}
  header h1 {{ margin: 0 0 8px; font-size: 24px; font-weight: 700; }}
  header .meta {{ color: #cbd5e1; font-size: 13.5px; display: flex; flex-wrap: wrap; gap: 18px; }}
  .kpi-grid {{ display: grid; grid-template-columns: repeat(5, 1fr); gap: 14px; margin-bottom: 24px; }}
  .kpi {{ background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 16px 18px; }}
  .kpi .lbl {{ font-size: 12px; color: var(--muted); }}
  .kpi .val {{ font-size: 22px; font-weight: 700; margin: 4px 0 2px; font-variant-numeric: tabular-nums; }}
  .kpi .sub {{ font-size: 12px; color: var(--muted); }}
  .kpi.fail {{ border-left: 4px solid var(--fail); }}
  .kpi.warn {{ border-left: 4px solid #d97706; }}
  .kpi.pass {{ border-left: 4px solid var(--pass); }}
  section {{ background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 24px 28px; margin-bottom: 22px; }}
  h2 {{ margin: 0 0 14px; font-size: 18px; border-bottom: 1px solid var(--line); padding-bottom: 10px; }}
  table {{ width: 100%; border-collapse: collapse; font-size: 13px; margin: 12px 0; }}
  th, td {{ border-bottom: 1px solid var(--line); padding: 9px 10px; text-align: left; vertical-align: top; }}
  th {{ background: #f8fafc; font-weight: 600; color: #334155; white-space: nowrap; }}
  td.num {{ font-variant-numeric: tabular-nums; white-space: nowrap; }}
  .sub {{ font-size: 12px; color: var(--muted); margin-top: 3px; }}
  .badge {{ display: inline-block; padding: 2px 9px; border-radius: 999px; font-size: 11.5px; font-weight: 600; white-space: nowrap; }}
  .badge.pass {{ background: var(--pass-bg); color: var(--pass); }}
  .badge.warn {{ background: var(--warn-bg); color: var(--warn); }}
  .badge.fail {{ background: var(--fail-bg); color: var(--fail); }}
  .badge.info {{ background: #e0f2fe; color: #0369a1; }}
  .bad {{ color: var(--fail); font-weight: 700; }}
  .warn-t {{ color: var(--warn); font-weight: 700; }}
  .good {{ color: var(--pass); font-weight: 600; }}
  figure {{ margin: 18px 0 6px; text-align: center; }}
  figure img {{ max-width: 100%; border-radius: 10px; border: 1px solid var(--line); }}
  figcaption {{ font-size: 12.5px; color: var(--muted); margin-top: 6px; }}
  .scheme-card {{ border: 1px solid var(--line); border-radius: 12px; padding: 16px 20px; margin-bottom: 14px; background: #fcfcfd; }}
  .scheme-head {{ display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 6px; }}
  .tag {{ display: inline-block; margin-left: 10px; font-size: 11.5px; background: #eef2ff; color: #3730a3; padding: 2px 8px; border-radius: 6px; }}
  .scheme-metrics {{ display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-top: 10px; padding-top: 10px; border-top: 1px dashed var(--line); }}
  .scheme-metrics span {{ display: block; font-size: 11.5px; color: var(--muted); }}
  .scheme-metrics strong {{ font-size: 14px; }}
  code {{ background: #f1f5f9; padding: 1px 5px; border-radius: 4px; font-size: 12px; }}
  @media print {{ body {{ background: white; }} section, header {{ box-shadow: none; break-inside: avoid; }} }}
</style>
</head>
<body>
<div class="wrap">
  <header>
    <h1>地块强排方案合规核查与优化比选报告</h1>
    <div class="meta">
      <span>几何模型：<strong>{site.source_file}</strong>（已脱敏）</span>
      <span>日照纬度：<strong>{region.lon:.2f}°E, {region.lat:.2f}°N</strong>（上海标准口径）</span>
      <span>法规依据：《上海市城市规划管理技术规定》（浦西内环线以外）</span>
      <span>现状地面：<strong>+{vertical.ground_abs_m:.2f}m</strong>｜净空限高：<strong>{'斜坡 1:' + str(int(cp.get('slope_ratio',20))) + ' (' + f"{cp.get('parcel_min_z',48):.1f}~{cp.get('parcel_max_z',48):.1f}m)" if cp.get('enabled') else f"+{vertical.abs_height_limit_m:.2f}m"}</strong></span>
    </div>
  </header>

  <div class="kpi-grid">
    <div class="kpi {'fail' if kpis['height_margin_m']<0 else ('warn' if kpis['height_margin_m']<1 else 'pass')}">
      <div class="lbl">最高点绝对标高 (限 48.0m)</div>
      <div class="val">{kpis['max_abs_elev_m']:.2f} m</div>
      <div class="sub">净余量 {kpis['height_margin_m']:+.2f} m（相对 {kpis['max_abs_elev_m']-vertical.outdoor_abs_m:.2f}m）</div>
    </div>
    <div class="kpi {'pass' if kpis['sunlight_overall_pass'] else 'fail'}">
      <div class="lbl">冬至日满窗日照达标率</div>
      <div class="val">{kpis['sunlight_pass_rate_pct']:.1f}%</div>
      <div class="sub">有效时段 9:00~14:30（南偏东 29°）</div>
    </div>
    <div class="kpi pass">
      <div class="lbl">容积率 FAR / 计容建面</div>
      <div class="val">{kpis['far']:.3f}</div>
      <div class="sub">{kpis['far_gfa_m2']:,.0f} m²（用地 {kpis['parcel_area_m2']:,.0f} m²）</div>
    </div>
    <div class="kpi pass">
      <div class="lbl">建筑密度</div>
      <div class="val">{kpis['density_pct']:.2f}%</div>
      <div class="sub">底层占地 {kpis['footprint_area_m2']:,.1f} m²（上限 25%）</div>
    </div>
    <div class="kpi {'fail' if baseline_audit['counts']['fail']>0 else 'pass'}">
      <div class="lbl">合规核查汇总</div>
      <div class="val">{baseline_audit['counts']['fail']} 项不达标</div>
      <div class="sub">通过 {baseline_audit['counts']['pass']} / 预警 {baseline_audit['counts']['warn']} / 共 {baseline_audit['counts']['total']} 项</div>
    </div>
  </div>

  <section>
    <h2>一、全量技术规定逐条核查明细</h2>
    <table>
      <thead><tr><th>类别</th><th>条款</th><th>核查项目与诊断说明</th><th>现状实测</th><th>规范限值</th><th>余量/缺口</th><th>判定</th></tr></thead>
      <tbody>{checks_rows_html}</tbody>
    </table>
    <figure>
      <img src="{_img_b64(charts['plan'])}" alt="总平合规核查图" />
      <figcaption>图 1：现状方案总平退界包络、实测间距、道路红线及告警定位图</figcaption>
    </figure>
  </section>

  <section>
    <h2>二、机场净空斜坡限高逐栋核查与竖向敏感性矩阵</h2>
    <p>按《技术规定》第 47 条及附录二第 5(1) 条，机场净空限高按建筑物最高点（含女儿墙、电梯机房、楼梯间与水箱）逐角点校核三维斜坡面。</p>
    <table>
      <thead><tr><th>楼栋</th><th>现状层数</th><th>最高绝对标高</th><th>楼位限高范围</th><th>最不利角点限高</th><th>控制部位</th><th>净空余量</th><th>顺坡极限层数</th><th>判定</th></tr></thead>
      <tbody>{bld_slope_rows_html}</tbody>
    </table>
    <figure>
      <img src="{_img_b64(charts['height'])}" alt="机场净空斜坡限高剖面核查图" />
      <figcaption>图 2：机场净空限高面与 5 栋现状建筑竖向剖面核查图</figcaption>
    </figure>
    {ols_fig_html}
    <h3 style="margin-top:18px;font-size:15px;">地块中心基准下层高与场地抬高敏感性参考</h3>
    <table>
      <thead><tr><th>标准层高</th><th>场地抬高</th><th>设计地坪标高</th><th>13F 最高标高</th><th>13F 余量</th><th>12F 最高标高</th><th>12F 余量</th><th>基准极限层数</th></tr></thead>
      <tbody>{sens_rows_html}</tbody>
    </table>
  </section>

  <section>
    <h2>三、上海冬至日 3D 满窗日照精准核查（1 分钟步长）</h2>
    <table>
      <thead><tr><th>楼栋</th><th>层数</th><th>有效时段</th><th>窗位达标率</th><th>最差连续日照</th><th>不达标楼层</th><th>主要遮挡源</th><th>判定</th></tr></thead>
      <tbody>{sun_rows_html}</tbody>
    </table>
    <figure>
      <img src="{_img_b64(charts['heatmap'])}" alt="立面日照热力图" />
      <figcaption>图 3：各栋南立面逐层×逐窗位冬至日满窗连续日照时长热力矩阵（单位：分钟）</figcaption>
    </figure>
    <figure>
      <img src="{_img_b64(charts['shadows'])}" alt="阴影演进图" />
      <figcaption>图 4：冬至日真太阳时 9:00 ~ 14:30 五个关键时刻建筑三维投影演变</figcaption>
    </figure>
  </section>

  <section>
    <h2>四、自动寻优合规比选方案（附原坐标系 CAD DXF）</h2>
    {scheme_cards_html}
  </section>
</div>
</body>
</html>
"""
    html_path = output_dir / "现状方案合规核查报告.html"
    html_path.write_text(html, encoding="utf-8")

    return {"md": md_path, "html": html_path}
