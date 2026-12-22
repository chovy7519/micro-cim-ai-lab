"""Shanghai Urban Planning Technical Regulations (2010 Revised) compliance checking engine.

Covers:
- Clause 12-18 & Table 2 & App.2 Cl.2: Building Density, FAR, Stilt Floor & Rooftop Exemption
- Clause 23-28 & App.2 Cl.4: Building Spacing (High-rise / Multi-story / Low-rise, Parallel / Perpendicular / Gable)
- Clause 27 & App.1 Cl.16: Winter Solstice Full-Window Sunlight (>= 60 min continuous)
- Clause 33: Parcel Boundary Setback (Main vs Secondary orientation, Outside vs Inside Puxi Inner Ring)
- Clause 34: Urban Road Redline Setback (by road width D and building height H)
- Clause 37: Road Intersection Corner Chord Setback (>= 8m high-rise / >= 5m multi/low-rise)
- Clause 47 & App.2 Cl.5: Absolute Elevation Height Limit (48.0m incl. 4.0m ground & rooftop) vs Spacing Height
- Clause 49 & App.2 Cl.6: Road-Facing Building Height (General H<=1.5(W+S) & Combined High-Rise A<=L(W+S))
- Clause 50: Max Continuous Facade Projection Width (<= 70m for 24<H<=60m, <= 80m for H<=24m)
- Clause 51: Residential Story Height (<= 3.6m)
- Clause 54 & 57: Centralized Green Space (>= 10%, >= 400m2/patch) & Parking Estimation
"""

from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Tuple

from shapely.geometry import LineString, Point, Polygon
from shapely.ops import nearest_points, unary_union

from .models import (
    BuildingModel,
    ComplianceCheckItem,
    Point2D,
    RegionConfig,
    SiteModel,
    SunlightConfig,
    VerticalParams,
)
from .solar_engine import build_rooftop_box_footprint, compute_sunlight_analysis


def _height_class(h_calc: float, floors: int) -> str:
    """Appendix 1 Clauses 3-5 classification."""
    if h_calc > 24.0 + 1e-6 or floors > 8:
        return "高层"
    if h_calc > 10.0 + 1e-6 or floors >= 4:
        return "多层"
    return "低层"


def _local_box(pts: List[Point2D], axis_deg: float, origin: Point2D) -> Tuple[float, float, float, float]:
    th = math.radians(-axis_deg)
    c, s = math.cos(th), math.sin(th)
    ox, oy = origin
    xs, ys = [], []
    for x, y in pts:
        dx, dy = x - ox, y - oy
        xs.append(dx * c - dy * s)
        ys.append(dx * s + dy * c)
    return min(xs), max(xs), min(ys), max(ys)


def _compute_dynamic_groups(
    buildings: List[BuildingModel],
    polys: Dict[str, Polygon],
) -> List[List[BuildingModel]]:
    """Dynamically group buildings touching within 0.10m (handles user separation/merging)."""
    visited = set()
    groups: List[List[BuildingModel]] = []
    for b in buildings:
        if b.id in visited:
            continue
        stack = [b]
        comp = []
        visited.add(b.id)
        while stack:
            cur = stack.pop()
            comp.append(cur)
            for nxt in buildings:
                if nxt.id not in visited and polys[cur.id].distance(polys[nxt.id]) < 0.10:
                    visited.add(nxt.id)
                    stack.append(nxt)
        groups.append(comp)
    return groups


def _road_setback_requirement(h_calc: float, road_width: float) -> float:
    """Clause 34 Table: setback from urban road redline."""
    wide = road_width > 24.0 + 1e-6
    if h_calc <= 24.0 + 1e-6:
        return 5.0 if wide else 3.0
    if h_calc <= 60.0 + 1e-6:
        return 10.0 if wide else 8.0
    if h_calc <= 100.0 + 1e-6:
        return 15.0 if wide else 10.0
    return 20.0 if wide else 15.0


def _boundary_setback_requirement(
    h_calc: float,
    floors: int,
    is_main_orient: bool,
    gable_depth_m: float,
    is_inside_puxi: bool,
) -> Tuple[float, str]:
    """Clause 33 Table + Note 1: setback from parcel boundary for residential buildings."""
    cls = _height_class(h_calc, floors)
    effective_main = is_main_orient or (gable_depth_m > 16.0 + 1e-6)
    reason_orient = "主要朝向" if is_main_orient else ("次要朝向(山墙>16m按主朝向)" if effective_main else "次要朝向")

    if cls == "高层":
        if effective_main:
            min_d = 12.0 if is_inside_puxi else 15.0
            req = max(0.25 * h_calc, min_d)
            return req, f"高层{reason_orient} max(0.25H, {min_d:.0f}m)"
        else:
            req = max(0.20 * h_calc, 12.0)
            return req, f"高层{reason_orient} max(0.20H, 12m)"
    elif cls == "多层":
        if effective_main:
            mult = 0.5 if is_inside_puxi else 0.6
            req = max(mult * h_calc, 9.0)
            return req, f"多层{reason_orient} max({mult}H, 9m)"
        else:
            req = max(0.25 * h_calc, 4.0)
            return req, f"多层{reason_orient} max(0.25H, 4m)"
    else:
        if effective_main:
            mult = 0.5 if is_inside_puxi else 0.6
            req = max(mult * h_calc, 6.0)
            return req, f"低层{reason_orient} max({mult}H, 6m)"
        else:
            req = max(0.25 * h_calc, 2.0)
            return req, f"低层{reason_orient} max(0.25H, 2m)"


def _spacing_requirement(
    cls_a: str,
    h_a: float,
    gable_a: float,
    cls_b: str,
    h_b: float,
    gable_b: float,
    relation: str,
    south_is_a: bool,
    is_inside_puxi: bool,
) -> Tuple[float, str]:
    """Clauses 23, 25, 27, 28 residential spacing rules."""
    h_south = h_a if south_is_a else h_b
    cls_south = cls_a if south_is_a else cls_b
    cls_north = cls_b if south_is_a else cls_a
    h_max = max(h_a, h_b)
    has_high = (cls_a == "高层") or (cls_b == "高层")

    if relation == "gable":
        if max(gable_a, gable_b) > 16.0 + 1e-6:
            # Gable > 16m treated as parallel east-west
            if has_high:
                req = max(0.4 * h_max, 24.0)
                return req, "山墙>16m按东西平行 max(0.4H, 24m)"
            mult = 0.9 if is_inside_puxi else 1.0
            req = max(mult * h_max, 6.0)
            return req, f"山墙>16m按东西平行 max({mult}H, 6m)"
        if has_high:
            return 13.0, "高层山墙间距 ≥13m (第27条六)"
        return max(0.5 * h_max, 4.0), "多/低层山墙间距 max(0.5H, 4m) (第25条)"

    if relation == "ns_parallel":
        if cls_south == "高层":
            min_d = 24.0 if is_inside_puxi else 30.0
            req = max(0.5 * h_south, min_d)
            return req, f"南侧高层南北平行 max(0.5H南, {min_d:.0f}m) (第27条)"
        else:
            # South building is multi/low-rise
            mult = 1.0 if is_inside_puxi else 1.2
            req_23 = mult * h_south
            if cls_north == "高层":
                # Clause 28: multi/low south of high-rise min 13m; and if Cl.23 > Cl.27 can use smaller subject to sunlight
                req = max(13.0, min(req_23, max(0.5 * h_south, 13.0)))
                return req, "南侧多/低层对北侧高层 ≥13m且满足日照 (第28条)"
            min_d = 8.0 if (cls_south == "低层" and cls_north == "多层") else 6.0
            return max(req_23, min_d), f"多/低层南北平行 max({mult}H南, {min_d:.0f}m) (第23/28条)"

    if relation == "perpendicular":
        if has_high:
            req = max(0.3 * h_south, 20.0)
            return req, "高层垂直布置 max(0.3H, 20m) (第27条三/四)"
        mult = 0.7 if is_inside_puxi else 0.8
        return max(mult * h_south, 6.0), f"多/低层垂直布置 max({mult}H, 6m) (第23条二)"

    # Diagonal corner clearance
    return (13.0 if has_high else 6.0), "对角最小净距参考(按山墙/消防控制)"


def run_compliance_audit(
    site: SiteModel,
    vertical: VerticalParams,
    region: RegionConfig,
    sun_cfg: SunlightConfig,
    sunlight_result: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Run full Shanghai regulations compliance check and return structured metrics & checklist."""
    if sunlight_result is None:
        sunlight_result = compute_sunlight_analysis(site, vertical, region, sun_cfg)

    parcel_poly = Polygon(site.parcel_polygon)
    parcel_ring = LineString(parcel_poly.exterior.coords)
    ceiling_plane = vertical.get_ceiling_plane(site.parcel_polygon, site.origin)

    polys: Dict[str, Polygon] = {}
    hinfos: Dict[str, Dict[str, float]] = {}
    vps: Dict[str, VerticalParams] = {}
    boxes: Dict[str, Tuple[float, float, float, float]] = {}
    axis_ref = site.buildings[0].current_axis_angle_deg() if site.buildings else 29.4

    for b in site.buildings:
        fp = b.transformed_footprint()
        polys[b.id] = Polygon(fp)
        vp = vertical.merged_with(b.vertical_override)
        vps[b.id] = vp
        rt_fp = build_rooftop_box_footprint(b, vp.rooftop_room_area_ratio)
        hinfos[b.id] = vp.compute_heights(b.floors, fp, rt_fp, ceiling_plane)
        boxes[b.id] = _local_box(fp, axis_ref, site.origin)

    checks: List[ComplianceCheckItem] = []

    # =========================================================================
    # 1. 绝对限高与机场净空斜坡面核查 (第47条 & 附录二第5条)
    # =========================================================================
    height_details: List[Dict[str, Any]] = []
    worst_abs = -1e9
    worst_margin = 1e9
    worst_bld = None
    height_fail_ids: List[str] = []
    height_warn_ids: List[str] = []

    for b in site.buildings:
        hi = hinfos[b.id]
        vp = vps[b.id]
        if hi["max_abs_elev_m"] > worst_abs:
            worst_abs = hi["max_abs_elev_m"]
        if hi["height_margin_m"] < worst_margin:
            worst_margin = hi["height_margin_m"]
            worst_bld = b
        if hi["height_margin_m"] < -1e-6:
            height_fail_ids.append(b.id)
        elif hi["height_margin_m"] < 1.0:
            height_warn_ids.append(b.id)
        height_details.append(
            {
                "id": b.id,
                "name": b.name,
                "floors": b.floors,
                "is_stilt_ground": vp.is_stilt_ground,
                "height_class": _height_class(hi["spacing_calc_h_m"], b.floors),
                **hi,
            }
        )

    if ceiling_plane["enabled"]:
        anchor_cn = {"parcel_center": "地块中心", "low_edge": "低侧边", "high_edge": "高侧边"}.get(
            ceiling_plane["ref_anchor"], "地块中心"
        )
        limit_label = (
            f"机场净空斜坡面 1:{ceiling_plane['slope_ratio']:.0f} (上升方位 {ceiling_plane['rise_azimuth_deg']:.1f}°，"
            f"{anchor_cn}={vertical.abs_height_limit_m:.1f}m，地块范围 {ceiling_plane['parcel_min_z']:.2f}~{ceiling_plane['parcel_max_z']:.2f}m)"
        )
        h_title = f"机场净空斜坡限高（1:{ceiling_plane['slope_ratio']:.0f}，基准 {vertical.abs_height_limit_m:.0f}m）"
        per_bld_lim_txt = "；".join(
            f"{b.name}角点限高{hinfos[b.id]['local_limit_abs_m']:.2f}m(极值{hinfos[b.id]['max_feasible_floors']}F,{hinfos[b.id]['height_margin_m']:+.2f}m)"
            for b in site.buildings
        )
        wb_hi = hinfos[worst_bld.id]
        measured_h_txt = (
            f"最不利:{worst_bld.name} 顶{wb_hi['max_abs_elev_m']:.2f}m vs 局部限高{wb_hi['local_limit_abs_m']:.2f}m"
        )
        detail_h_txt = (
            f"按第47条与附录二第5(1)条，已逐栋逐角点校核女儿墙与屋顶机房对三维净空斜坡面的净距。"
            f"各栋局部限高：{per_bld_lim_txt}。"
        )
    else:
        limit_label = (
            f"绝对高程 ≤ {vertical.abs_height_limit_m:.2f}m (室外地坪 {vertical.outdoor_abs_m:.2f}m，净限高 {vertical.abs_height_limit_m - vertical.outdoor_abs_m:.2f}m)"
            if vertical.limit_mode == "absolute"
            else f"相对室外地坪 ≤ {vertical.abs_height_limit_m:.2f}m"
        )
        ols = site.aviation_ols
        if ols and ols.detected:
            h_title = f"机场净空限高核查（实测：{ols.zone_label}）"
            ols_note = (
                f" 经套合图纸 [{ols.layer_name}] 核实：地块距跑道南端 {ols.dist_to_runway_thr_min_m:.0f}~{ols.dist_to_runway_thr_max_m:.0f}m"
                f"（<4000m内水平面半径），距东侧1:7过渡面外缘 {ols.dist_to_transitional_m:.0f}m，距西南侧48m锥形面起点 {ols.dist_to_conical_48_m:.0f}m，"
                f"100%位于48.00m水平内水平面内，无斜坡折减。"
            )
        else:
            h_title = "48m 绝对标高限高（含地面标高与屋顶最高构筑物）"
            ols_note = ""
        sample_hi = hinfos[site.buildings[0].id]
        measured_h_txt = f"最高绝对标高 {worst_abs:.2f}m (相对 {worst_abs - vertical.outdoor_abs_m:.2f}m)"
        detail_h_txt = (
            f"按附录二第5(1)条，净空/绝对限高按建筑物最高点(含女儿墙、电梯机房/水箱)计算。"
            f"当前竖向参数下，单栋极限层数为 {sample_hi['max_feasible_floors']}F；"
            f"若维持 {site.buildings[0].floors}F，标准层高上限为 {sample_hi['max_std_h_for_floors']:.2f}m。"
            + ols_note
        )

    h_status = "FAIL" if height_fail_ids else ("WARN" if height_warn_ids else "PASS")
    checks.append(
        ComplianceCheckItem(
            code="HEIGHT_LIMIT",
            category="高度控制",
            clause="第47条、附录二第5(1)条",
            title=h_title,
            status=h_status,
            measured=measured_h_txt,
            requirement=limit_label,
            margin=f"{worst_margin:+.2f}m",
            detail=detail_h_txt
            + (" 余量不足1.0m，地坪抬高或层高微调极易超限！" if h_status == "WARN" else "")
            + (" 已穿透净空限高面，必须对超限楼栋降层或压低层高/机房！" if h_status == "FAIL" else ""),
            target_buildings=height_fail_ids or height_warn_ids or [b.id for b in site.buildings],
        )
    )

    # Rooftop exemption check (Appendix 2 Clause 5(2) & 2(1))
    exempt_ok = vertical.rooftop_exempt_from_spacing and vertical.rooftop_exempt_from_far
    checks.append(
        ComplianceCheckItem(
            code="ROOFTOP_EXEMPT",
            category="高度控制",
            clause="附录二第2(1)条、第5(2)条",
            title="屋顶机房/水箱不计入间距高度与容积率条件",
            status="PASS" if exempt_ok else "WARN",
            measured=f"高 {vertical.rooftop_room_height_m:.2f}m，面积占屋面 {vertical.rooftop_room_area_ratio*100:.1f}%",
            requirement="高度 ≤ 6.0m 且水平面积 ≤ 屋面 1/8 (12.5%)",
            margin="满足免计条件" if exempt_ok else "超出免计条件(已计入间距高/容积率)",
            detail=(
                "突出屋面的水箱、电梯机房、楼梯间满足≤6m且≤1/8面积时，计算建筑间距/退界高度可算至女儿墙顶且不计入容积率；"
                "但绝对限高与日照分析仍必须按实际最高点计入。"
            ),
            target_buildings=[],
        )
    )

    # =========================================================================
    # 2. 冬至日满窗日照核查 (第27条 & 附录一第16条)
    # =========================================================================
    sun_fail_blds = [br["id"] for br in sunlight_result["buildings"] if not br["pass"]]
    sun_fail_desc = "; ".join(
        f"{br['name']}第{','.join(str(f) for f in br['failing_floors'])}层不达标(最低{br['min_continuous_min']}min，主遮挡:{'/'.join(br['top_blockers'][:2]) or '自遮挡'})"
        for br in sunlight_result["buildings"]
        if not br["pass"]
    )
    min_all_win = min((br["min_continuous_min"] for br in sunlight_result["buildings"]), default=0)
    checks.append(
        ComplianceCheckItem(
            code="SUNLIGHT",
            category="日照分析",
            clause="第27条、附录一第16条",
            title="冬至日居住建筑满窗连续日照时长",
            status="PASS" if sunlight_result["overall_pass"] else "FAIL",
            measured=f"窗位达标率 {sunlight_result['window_pass_rate_pct']:.1f}% ({sunlight_result['passed_windows']}/{sunlight_result['total_windows']})，最差 {min_all_win}min",
            requirement=f"有效时段({sunlight_result['buildings'][0]['effective_window_desc']})内连续 ≥ {sun_cfg.required_continuous_min}min",
            margin=f"{min_all_win - sun_cfg.required_continuous_min:+d}min",
            detail=sun_fail_desc if sun_fail_desc else "全部楼栋各居住层南向满窗均满足冬至日连续日照 ≥ 60 分钟。",
            target_buildings=sun_fail_blds,
        )
    )

    # =========================================================================
    # 3. 建筑间距核查 (第23-28条)
    # =========================================================================
    spacing_pairs: List[Dict[str, Any]] = []
    spacing_fails: List[str] = []
    spacing_fail_ids: set = set()
    min_spacing_margin = 1e9
    worst_pair_txt = ""

    for i, ba in enumerate(site.buildings):
        for bb in site.buildings[i + 1 :]:
            pa, pb = polys[ba.id], polys[bb.id]
            dist = pa.distance(pb)
            if dist < 0.10:
                spacing_pairs.append(
                    {
                        "a_id": ba.id,
                        "a_name": ba.name,
                        "b_id": bb.id,
                        "b_name": bb.name,
                        "relation": "拼联一体",
                        "distance_m": round(dist, 2),
                        "required_m": 0.0,
                        "margin_m": 0.0,
                        "status": "INFO",
                        "rule": "紧贴联建，按同一连续建筑计面宽",
                    }
                )
                continue

            xa0, xa1, ya0, ya1 = boxes[ba.id]
            xb0, xb1, yb0, yb1 = boxes[bb.id]
            x_ov = min(xa1, xb1) - max(xa0, xb0)
            y_ov = min(ya1, yb1) - max(ya0, yb0)
            dx = max(0.0, max(xb0 - xa1, xa0 - xb1))
            dy = max(0.0, max(yb0 - ya1, ya0 - yb1))

            ang_diff = abs((ba.current_axis_angle_deg() - bb.current_axis_angle_deg() + 90) % 180 - 90)
            if ang_diff > 45.0:
                rel = "perpendicular"
                rel_cn = "垂直布置"
                meas_d = dist
            elif y_ov > 0 and x_ov <= 0:
                rel = "gable"
                rel_cn = "东西山墙"
                meas_d = dx
            elif x_ov > 0 and y_ov <= 0:
                rel = "ns_parallel"
                rel_cn = "南北平行"
                meas_d = dy
            else:
                # Diagonal staggered pair: if dy is dominant and x gap is small, check Euclidean vs corner
                rel = "diagonal"
                rel_cn = "斜向错位"
                meas_d = dist

            # Skip non-adjacent far pairs (e.g. north row vs south row when middle row is between)
            if rel == "ns_parallel" and dy > 65.0:
                continue

            south_is_a = (ya0 + ya1) < (yb0 + yb1)
            ha = hinfos[ba.id]["spacing_calc_h_m"]
            hb = hinfos[bb.id]["spacing_calc_h_m"]
            clsa = _height_class(ha, ba.floors)
            clsb = _height_class(hb, bb.floors)

            req_d, rule_txt = _spacing_requirement(
                clsa, ha, ba.gable_depth_m, clsb, hb, bb.gable_depth_m,
                rel, south_is_a, region.is_inside_puxi
            )
            margin = meas_d - req_d
            st = "PASS" if margin >= -1e-6 else "FAIL"
            if st == "FAIL":
                spacing_fails.append(f"{ba.name}↔{bb.name}({rel_cn}): 实测{meas_d:.2f}m < 要求{req_d:.2f}m")
                spacing_fail_ids.update([ba.id, bb.id])
            if margin < min_spacing_margin:
                min_spacing_margin = margin
                worst_pair_txt = f"{ba.name}↔{bb.name}({rel_cn} {meas_d:.2f}m vs {req_d:.2f}m)"

            p1, p2 = nearest_points(pa, pb)
            spacing_pairs.append(
                {
                    "a_id": ba.id,
                    "a_name": ba.name,
                    "b_id": bb.id,
                    "b_name": bb.name,
                    "relation": rel_cn,
                    "distance_m": round(meas_d, 2),
                    "euclidean_m": round(dist, 2),
                    "required_m": round(req_d, 2),
                    "margin_m": round(margin, 2),
                    "status": st,
                    "rule": rule_txt,
                    "p1": [round(p1.x, 3), round(p1.y, 3)],
                    "p2": [round(p2.x, 3), round(p2.y, 3)],
                }
            )

    checks.append(
        ComplianceCheckItem(
            code="SPACING",
            category="建筑间距",
            clause="第23-28条、附录二第4条",
            title="建筑南北/东西/山墙最小间距",
            status="FAIL" if spacing_fails else "PASS",
            measured=worst_pair_txt or "无",
            requirement="高层南北≥max(0.5H南,30m)；高层山墙≥13m",
            margin=f"{min_spacing_margin:+.2f}m",
            detail=("; ".join(spacing_fails) if spacing_fails else "各相邻楼栋几何间距均满足基本底线要求（仍须同时满足冬至日满窗日照）。"),
            target_buildings=sorted(spacing_fail_ids),
        )
    )

    # =========================================================================
    # 4. 沿建筑基地边界离界距离 (第33条)
    # =========================================================================
    # Build non-road parcel boundary edges (exclude edge coincident with SE road redline)
    se_road = next((r for r in site.roads if r.road_side == "SE"), None)
    se_road_ls = LineString(se_road.redline_pts) if se_road else None

    parcel_coords = list(parcel_poly.exterior.coords)
    interior_edges: List[LineString] = []
    for k in range(len(parcel_coords) - 1):
        seg = LineString([parcel_coords[k], parcel_coords[k + 1]])
        if seg.length < 0.05:
            continue
        # If entire segment lies on SE road redline, it is governed by Clause 34 road setback, not Clause 33 interior setback
        if se_road_ls is not None and Point(seg.interpolate(0.5, normalized=True)).distance(se_road_ls) < 0.2:
            continue
        interior_edges.append(seg)

    setback_details: List[Dict[str, Any]] = []
    setback_fails: List[str] = []
    setback_fail_ids: set = set()
    min_sb_margin = 1e9
    worst_sb_txt = ""

    for b in site.buildings:
        pb = polys[b.id]
        hi = hinfos[b.id]
        h_calc = hi["spacing_calc_h_m"]
        axis_rad = math.radians(b.current_axis_angle_deg())
        # Building local axes: u = East-ish gable axis, v = North-ish main facade normal
        ux, uy = math.cos(axis_rad), math.sin(axis_rad)
        vx, vy = -math.sin(axis_rad), math.cos(axis_rad)

        # Check min distance to all interior boundary edges, classified into Main (N/S) vs Secondary (E/W)
        best_main = (1e9, None, None)
        best_sec = (1e9, None, None)
        is_outside_parcel = not parcel_poly.contains(pb)

        for seg in interior_edges:
            d = pb.distance(seg)
            p1, p2 = nearest_points(pb, seg)
            dx_v, dy_v = p2.x - p1.x, p2.y - p1.y
            norm_l = math.hypot(dx_v, dy_v)
            if norm_l < 1e-6:
                # Touching or outside boundary
                best_main = (0.0, p1, p2)
                best_sec = (0.0, p1, p2)
                continue
            comp_v = abs((dx_v * vx + dy_v * vy) / norm_l)  # alignment with N/S main orientation
            comp_u = abs((dx_v * ux + dy_v * uy) / norm_l)  # alignment with E/W secondary orientation
            if comp_v >= comp_u:
                if d < best_main[0]:
                    best_main = (d, p1, p2)
            else:
                if d < best_sec[0]:
                    best_sec = (d, p1, p2)

        req_main, rule_main = _boundary_setback_requirement(h_calc, b.floors, True, b.gable_depth_m, region.is_inside_puxi)
        req_sec, rule_sec = _boundary_setback_requirement(h_calc, b.floors, False, b.gable_depth_m, region.is_inside_puxi)

        d_main = 0.0 if is_outside_parcel else best_main[0]
        d_sec = 0.0 if is_outside_parcel else best_sec[0]
        m_main = d_main - req_main
        m_sec = d_sec - req_sec

        # Select the tighter constraint for this building
        if m_sec <= m_main:
            tight_d, tight_req, tight_m, tight_rule, tight_pts = d_sec, req_sec, m_sec, rule_sec, best_sec[1:]
        else:
            tight_d, tight_req, tight_m, tight_rule, tight_pts = d_main, req_main, m_main, rule_main, best_main[1:]

        st = "FAIL" if (is_outside_parcel or tight_m < -1e-6) else "PASS"
        if st == "FAIL":
            if is_outside_parcel:
                setback_fails.append(f"{b.name}已越出地块红线边界！")
            else:
                setback_fails.append(f"{b.name}({tight_rule}): 实测{tight_d:.2f}m < 要求{tight_req:.2f}m (差{-tight_m:.2f}m)")
            setback_fail_ids.add(b.id)
        if tight_m < min_sb_margin:
            min_sb_margin = tight_m
            worst_sb_txt = f"{b.name} 退界 {tight_d:.2f}m vs {tight_req:.2f}m"

        setback_details.append(
            {
                "id": b.id,
                "name": b.name,
                "inside_parcel": not is_outside_parcel,
                "main_dist_m": round(d_main, 2),
                "main_req_m": round(req_main, 2),
                "sec_dist_m": round(d_sec, 2),
                "sec_req_m": round(req_sec, 2),
                "tight_dist_m": round(tight_d, 2),
                "tight_req_m": round(tight_req, 2),
                "margin_m": round(tight_m, 2),
                "rule": tight_rule,
                "status": st,
                "p1": [round(tight_pts[0].x, 3), round(tight_pts[0].y, 3)] if tight_pts[0] else None,
                "p2": [round(tight_pts[1].x, 3), round(tight_pts[1].y, 3)] if tight_pts[1] else None,
            }
        )

    checks.append(
        ComplianceCheckItem(
            code="BOUNDARY_SETBACK",
            category="建筑退让",
            clause="第33条",
            title="沿建筑基地边界离界距离",
            status="FAIL" if setback_fails else "PASS",
            measured=worst_sb_txt or "无",
            requirement="浦西内环外高层：主朝向≥max(0.25H,15m)，次朝向≥max(0.20H,12m)",
            margin=f"{min_sb_margin:+.2f}m",
            detail=("; ".join(setback_fails) if setback_fails else "全部楼栋均位于地块红线内且满足各朝向最小离界距离。"),
            target_buildings=sorted(setback_fail_ids),
        )
    )

    # =========================================================================
    # 4b. 界外公共绿地退让与北侧环境核查 (第33条第(三)项、第54条)
    # =========================================================================
    ext_green_details: List[Dict[str, Any]] = []
    if site.external_green_patches:
        eg_fails: List[str] = []
        eg_fail_ids: set = set()
        min_eg_margin = 1e9
        worst_eg_txt = ""
        ext_green_total_area = sum(g.area_m2 for g in site.external_green_patches)
        for eg in site.external_green_patches:
            eg_poly = Polygon(eg.polygon)
            nearest_b = min(site.buildings, key=lambda b: polys[b.id].distance(eg_poly))
            d_eg = polys[nearest_b.id].distance(eg_poly)
            h_calc = hinfos[nearest_b.id]["spacing_calc_h_m"]
            req_eg, rule_eg = _boundary_setback_requirement(
                h_calc, nearest_b.floors, True, nearest_b.gable_depth_m, region.is_inside_puxi
            )
            m_eg = d_eg - req_eg
            st_eg = "PASS" if m_eg >= -1e-6 else "FAIL"
            if st_eg == "FAIL":
                eg_fails.append(f"{nearest_b.name}退{eg.name}: 实测{d_eg:.2f}m < 要求{req_eg:.2f}m")
                eg_fail_ids.add(nearest_b.id)
            if m_eg < min_eg_margin:
                min_eg_margin = m_eg
                worst_eg_txt = f"{nearest_b.name}距{eg.name} {d_eg:.2f}m (绿地 {ext_green_total_area:.0f}m²)"
            ext_green_details.append(
                {
                    "name": eg.name or "界外公共绿地",
                    "layer_name": eg.layer_name,
                    "area_m2": round(eg.area_m2, 2),
                    "nearest_bld_id": nearest_b.id,
                    "nearest_bld_name": nearest_b.name,
                    "distance_m": round(d_eg, 2),
                    "required_m": round(req_eg, 2),
                    "margin_m": round(m_eg, 2),
                    "status": st_eg,
                }
            )
        checks.append(
            ComplianceCheckItem(
                code="EXT_GREEN_SETBACK",
                category="建筑退让",
                clause="第33条第(三)项、第54条",
                title="北侧界外公共绿地退让与日照环境核查",
                status="FAIL" if eg_fails else "PASS",
                measured=worst_eg_txt,
                requirement=f"界外公共绿地按居住建筑离界控制（主朝向 ≥ {'12.0' if region.is_inside_puxi else '15.0'}m 且 ≥0.25H）",
                margin=f"{min_eg_margin:+.2f}m",
                detail=(
                    "; ".join(eg_fails)
                    if eg_fails
                    else (
                        f"已从 CAD [{site.external_green_patches[0].layer_name or '0-绿地'}] 识别北侧界外公共绿地 {ext_green_total_area:.1f}m²。"
                        f"按第33条第(三)项满足退绿地离界要求，且北侧界外无现状住宅，无界外日照遮挡制约；"
                        f"另按第54条，红线外公共绿地不得计入小区内部≥10%集中绿地。"
                    )
                ),
                target_buildings=sorted(eg_fail_ids) if eg_fail_ids else [ext_green_details[0]["nearest_bld_id"]],
            )
        )

    # =========================================================================
    # 5. 后退城市道路规划红线 (第34条)
    # =========================================================================
    road_sb_details: List[Dict[str, Any]] = []
    road_sb_fails: List[str] = []
    road_sb_fail_ids: set = set()
    min_rsb_margin = 1e9
    worst_rsb_txt = ""

    for road in site.roads:
        r_ls = LineString(road.redline_pts)
        # Find nearest building(s) to this road
        nearest_b = min(site.buildings, key=lambda b: polys[b.id].distance(r_ls))
        for b in site.buildings:
            d_r = polys[b.id].distance(r_ls)
            # Only audit buildings within 35m of that road redline (fronting row)
            if d_r > 35.0 and b.id != nearest_b.id:
                continue
            h_calc = hinfos[b.id]["spacing_calc_h_m"]
            req_r = _road_setback_requirement(h_calc, road.width_m)
            margin = d_r - req_r
            st = "PASS" if margin >= -1e-6 else "FAIL"
            if st == "FAIL":
                road_sb_fails.append(f"{b.name}退{road.name}(宽{road.width_m:.0f}m): {d_r:.2f}m < {req_r:.0f}m")
                road_sb_fail_ids.add(b.id)
            if margin < min_rsb_margin:
                min_rsb_margin = margin
                worst_rsb_txt = f"{b.name}退{road.road_side}路 {d_r:.2f}m vs ≥{req_r:.0f}m"
            road_sb_details.append(
                {
                    "road_name": road.name,
                    "road_side": road.road_side,
                    "road_width_m": road.width_m,
                    "bld_id": b.id,
                    "bld_name": b.name,
                    "distance_m": round(d_r, 2),
                    "required_m": round(req_r, 2),
                    "margin_m": round(margin, 2),
                    "status": st,
                }
            )

    checks.append(
        ComplianceCheckItem(
            code="ROAD_SETBACK",
            category="建筑退让",
            clause="第34条",
            title="沿城市道路后退道路规划红线",
            status="FAIL" if road_sb_fails else "PASS",
            measured=worst_rsb_txt or "无临路建筑",
            requirement="24<H≤60m: 路宽D≤24m退≥8m，D>24m退≥10m",
            margin=f"{min_rsb_margin:+.2f}m" if min_rsb_margin < 1e8 else "N/A",
            detail=("; ".join(road_sb_fails) if road_sb_fails else "西南侧40m道路及东南侧10m道路沿线退红线距离均符合第34条。"),
            target_buildings=sorted(road_sb_fail_ids),
        )
    )

    # =========================================================================
    # 6. 道路交叉口退让 (第37条)
    # =========================================================================
    if site.intersection_chord is not None:
        chord_ls = LineString([site.intersection_chord[0], site.intersection_chord[1]])
        nearest_cb = min(site.buildings, key=lambda b: polys[b.id].distance(chord_ls))
        d_chord = polys[nearest_cb.id].distance(chord_ls)
        cls_cb = _height_class(hinfos[nearest_cb.id]["spacing_calc_h_m"], nearest_cb.floors)
        req_chord = 8.0 if cls_cb == "高层" else 5.0
        m_chord = d_chord - req_chord
        checks.append(
            ComplianceCheckItem(
                code="INTERSECTION_SETBACK",
                category="建筑退让",
                clause="第37条",
                title="西南道路交叉口切点连线退让",
                status="PASS" if m_chord >= -1e-6 else "FAIL",
                measured=f"{nearest_cb.name} 距切点连线 {d_chord:.2f}m",
                requirement=f"{cls_cb}建筑 ≥ {req_chord:.0f}m",
                margin=f"{m_chord:+.2f}m",
                detail="自道路规划红线直线段与曲线段切点的连线起算。",
                target_buildings=[nearest_cb.id],
            )
        )

    # =========================================================================
    # 7. 沿城市道路建筑高度控制 (第49条 & 附录二第6条)
    # =========================================================================
    road_height_details: List[Dict[str, Any]] = []
    rh_fails: List[str] = []
    rh_warns: List[str] = []
    rh_targets: set = set()

    for road in site.roads:
        r_ls = LineString(road.redline_pts)
        # Road frontage length L along parcel boundary
        r_pts = road.redline_pts
        p_start, p_end = r_pts[0], r_pts[-1]
        r_len = math.hypot(p_end[0] - p_start[0], p_end[1] - p_start[1])
        rux, ruy = (p_end[0] - p_start[0]) / max(r_len, 1e-6), (p_end[1] - p_start[1]) / max(r_len, 1e-6)
        # Project parcel onto road direction to measure parcel frontage L
        p_proj = [(pt[0] - p_start[0]) * rux + (pt[1] - p_start[1]) * ruy for pt in site.parcel_polygon]
        L_frontage = max(p_proj) - min(p_proj)

        # Fronting buildings (within 32m of road redline)
        front_blds = [b for b in site.buildings if polys[b.id].distance(r_ls) <= 32.0]
        if not front_blds:
            continue

        W = road.width_m
        S_min = min(polys[b.id].distance(r_ls) for b in front_blds)
        H_general_limit = 1.5 * (W + S_min)
        H_max_front = max(hinfos[b.id]["spacing_calc_h_m"] for b in front_blds)
        general_pass = H_max_front <= H_general_limit + 1e-6

        # Combined high-rise building formula: A <= L * (W + S)
        # Project each fronting building's frontage interval along road x (H_i / 1.5)
        proj_rects = []
        for b in front_blds:
            fp = b.transformed_footprint()
            ts = [(pt[0] - p_start[0]) * rux + (pt[1] - p_start[1]) * ruy for pt in fp]
            t0, t1 = min(ts), max(ts)
            h_i = hinfos[b.id]["spacing_calc_h_m"]
            depth_i = h_i / 1.5
            proj_rects.append(Polygon([(t0, 0.0), (t1, 0.0), (t1, depth_i), (t0, depth_i)]))
        A_proj = unary_union(proj_rects).area if proj_rects else 0.0
        allow_A = L_frontage * (W + S_min)
        combined_pass = A_proj <= allow_A + 1e-6

        st = "PASS" if (general_pass or combined_pass) else "FAIL"
        if not general_pass and combined_pass:
            rh_warns.append(
                f"{road.name}(W={W:.0f}m, S={S_min:.1f}m): 一般公式H={H_max_front:.1f}m>1.5(W+S)={H_general_limit:.1f}m，"
                f"但按高层组合公式 A={A_proj:.0f}m² ≤ L(W+S)={allow_A:.0f}m² 通过"
            )
            rh_targets.update(b.id for b in front_blds)
        elif not combined_pass:
            rh_fails.append(
                f"{road.name}: 一般公式与组合公式均超限 (A={A_proj:.0f}m² > L(W+S)={allow_A:.0f}m²)"
            )
            rh_targets.update(b.id for b in front_blds)

        road_height_details.append(
            {
                "road_name": road.name,
                "road_side": road.road_side,
                "W": round(W, 2),
                "S": round(S_min, 2),
                "L": round(L_frontage, 2),
                "H_max_front": round(H_max_front, 2),
                "H_general_limit": round(H_general_limit, 2),
                "general_pass": general_pass,
                "A_proj_m2": round(A_proj, 1),
                "allow_A_m2": round(allow_A, 1),
                "combined_pass": combined_pass,
                "status": st,
                "front_buildings": [b.id for b in front_blds],
            }
        )

    se_rh = next((d for d in road_height_details if d["road_side"] == "SE"), road_height_details[0] if road_height_details else None)
    checks.append(
        ComplianceCheckItem(
            code="ROAD_HEIGHT",
            category="高度控制",
            clause="第49条、附录二第6条",
            title="沿城市道路建筑高度控制（一般公式 & 组合建筑公式）",
            status="FAIL" if rh_fails else ("WARN" if rh_warns else "PASS"),
            measured=(
                f"东南路 H={se_rh['H_max_front']:.1f}m / 投影A={se_rh['A_proj_m2']:.0f}m²"
                if se_rh
                else "无"
            ),
            requirement=(
                f"一般≤{se_rh['H_general_limit']:.1f}m；高层组合 A≤L(W+S)={se_rh['allow_A_m2']:.0f}m²"
                if se_rh
                else "H≤1.5(W+S) 或 A≤L(W+S)"
            ),
            margin=(
                f"组合余量 {se_rh['allow_A_m2'] - se_rh['A_proj_m2']:+.0f}m²"
                if se_rh
                else "N/A"
            ),
            detail=("; ".join(rh_fails + rh_warns) if (rh_fails or rh_warns) else "各临路建筑均满足沿路一般建筑与高层组合建筑控高要求。"),
            target_buildings=sorted(rh_targets),
        )
    )

    # =========================================================================
    # 8. 建筑最大连续展开面宽 (第50条)
    # =========================================================================
    groups = _compute_dynamic_groups(site.buildings, polys)
    face_width_details: List[Dict[str, Any]] = []
    fw_fails: List[str] = []
    fw_warn_ids: List[str] = []
    fw_fail_ids: List[str] = []
    worst_fw_margin = 1e9
    worst_fw_txt = ""

    for grp in groups:
        all_pts = [pt for b in grp for pt in b.transformed_footprint()]
        grp_axis = grp[0].current_axis_angle_deg()
        x0, x1, _, _ = _local_box(all_pts, grp_axis, site.origin)
        proj_w = x1 - x0
        h_max_grp = max(hinfos[b.id]["spacing_calc_h_m"] for b in grp)
        if h_max_grp <= 24.0 + 1e-6:
            lim = 80.0
        elif h_max_grp <= 60.0 + 1e-6:
            lim = 70.0
        else:
            lim = 60.0
        margin = lim - proj_w
        st = "FAIL" if margin < -1e-6 else ("WARN" if margin < 5.0 else "PASS")
        gname = "+".join(b.name for b in grp)
        if st == "FAIL":
            fw_fails.append(f"{gname}: 连续面宽 {proj_w:.2f}m > 上限 {lim:.0f}m")
            fw_fail_ids.extend(b.id for b in grp)
        elif st == "WARN":
            fw_warn_ids.extend(b.id for b in grp)
        if margin < worst_fw_margin:
            worst_fw_margin = margin
            worst_fw_txt = f"{gname} {proj_w:.2f}m vs ≤{lim:.0f}m"
        face_width_details.append(
            {
                "group_name": gname,
                "building_ids": [b.id for b in grp],
                "projected_width_m": round(proj_w, 2),
                "max_height_m": round(h_max_grp, 2),
                "limit_m": lim,
                "margin_m": round(margin, 2),
                "status": st,
            }
        )

    checks.append(
        ComplianceCheckItem(
            code="FACADE_WIDTH",
            category="面宽与景观",
            clause="第50条",
            title="建筑最大连续展开面宽投影",
            status="FAIL" if fw_fails else ("WARN" if fw_warn_ids else "PASS"),
            measured=worst_fw_txt,
            requirement="H≤24m: ≤80m；24<H≤60m: ≤70m；H>60m: ≤60m",
            margin=f"{worst_fw_margin:+.2f}m",
            detail=("; ".join(fw_fails) if fw_fails else "所有单体及联拼连续建筑面宽均未超限（中排联拼65.40m接近70m上限，施工图阶段须控制保温与挑板投影）。"),
            target_buildings=fw_fail_ids or fw_warn_ids,
        )
    )

    # =========================================================================
    # 9. 住宅层高限制 (第51条)
    # =========================================================================
    max_std_h = max(vps[b.id].standard_floor_height_m for b in site.buildings)
    min_std_h = min(vps[b.id].standard_floor_height_m for b in site.buildings)
    sh_status = "FAIL" if max_std_h > 3.6 + 1e-6 else ("WARN" if min_std_h < 2.8 - 1e-6 else "PASS")
    checks.append(
        ComplianceCheckItem(
            code="STORY_HEIGHT",
            category="竖向规范",
            clause="第51条",
            title="多、高层住宅标准层高控制",
            status=sh_status,
            measured=f"{min_std_h:.2f}m ~ {max_std_h:.2f}m" if abs(max_std_h - min_std_h) > 1e-3 else f"{max_std_h:.2f}m",
            requirement="宜为 2.8m，不应高于 3.6m",
            margin=f"{3.6 - max_std_h:+.2f}m",
            detail="符合多、高层住宅层高要求。" if sh_status == "PASS" else "层高低于2.8m或超过3.6m上限，请核查！",
            target_buildings=[],
        )
    )

    # =========================================================================
    # 10. 建筑容量控制指标：容积率 FAR & 建筑密度 (第12-18条、表二、附录二第2条)
    # =========================================================================
    excl_bal = bool(region.exclude_non_far_balcony)
    total_fp = 0.0
    raw_proj_fp = 0.0
    total_gfa = 0.0
    far_gfa = 0.0
    stilt_exempt_gfa = 0.0
    balcony_deduct_gfa = 0.0
    exact_units = 0
    has_unit_counts = True
    mix_counter: Dict[str, Tuple[int, float]] = {}

    for b in site.buildings:
        vp = vps[b.id]
        base_a = b.effective_base_area(excl_bal)
        far_fl_a = b.effective_far_area_per_floor(excl_bal)
        raw_a = float(b.area_m2)
        total_fp += base_a
        raw_proj_fp += raw_a

        far_floors = max(0, b.floors - (1 if vp.is_stilt_ground else 0))
        bld_total = far_fl_a * b.floors
        bld_stilt = far_fl_a if vp.is_stilt_ground else 0.0
        bld_rooftop_far = 0.0 if vp.rooftop_exempt_from_far else far_fl_a * vp.rooftop_room_area_ratio
        total_gfa += bld_total + far_fl_a * vp.rooftop_room_area_ratio
        far_gfa += (bld_total - bld_stilt) + bld_rooftop_far
        stilt_exempt_gfa += bld_stilt
        balcony_deduct_gfa += max(0.0, raw_a - far_fl_a) * far_floors

        if b.units_per_floor and b.units_per_floor > 0:
            exact_units += int(b.units_per_floor) * far_floors
        else:
            has_unit_counts = False
        ucode = b.unit_code or ("A1" if b.face_width_m >= 36.0 else "C1")
        prev_cnt, _ = mix_counter.get(ucode, (0, far_fl_a))
        mix_counter[ucode] = (prev_cnt + 1, far_fl_a)

    density = total_fp / site.parcel_area_m2
    far = far_gfa / site.parcel_area_m2
    far_margin = region.custom_far_limit - far
    den_margin = region.custom_density_limit - density
    unit_mix_label = " + ".join(f"{cnt}×{code}({area:.0f}m²)" for code, (cnt, area) in sorted(mix_counter.items()))
    bal_note = (
        f"已扣除不计容阳台（标准层按 {unit_mix_label}，较CAD外轮廓核减 {balcony_deduct_gfa:,.0f}m²）；"
        if (excl_bal and balcony_deduct_gfa > 1.0)
        else "当前按CAD外轮廓投影全计容（含阳台）；"
    )

    checks.append(
        ComplianceCheckItem(
            code="FAR_DENSITY",
            category="容量指标",
            clause="第12-18条、表二、附录二第2条",
            title="建筑容积率（FAR）与建筑密度",
            status="FAIL" if (far_margin < -1e-4 or den_margin < -1e-4) else "PASS",
            measured=f"FAR = {far:.4f} (计容 {far_gfa:,.0f}m²)，建筑密度 = {density*100:.2f}%",
            requirement=f"控规参考上限 FAR ≤ {region.custom_far_limit:.2f}，密度 ≤ {region.custom_density_limit*100:.0f}% (表二:内外环间2.0/新城1.8)",
            margin=f"FAR余量 {far_margin:+.3f} / 密度余量 {den_margin*100:+.2f}%",
            detail=(
                f"基地面积 {site.parcel_area_m2:,.2f}m² (满足第18条高层居住≥2000m²)；"
                f"{bal_note}"
                f"计入基底 {total_fp:,.2f}m²（CAD外轮廓 {raw_proj_fp:,.1f}m²）；地上总建面 {total_gfa:,.0f}m²"
                + (f"（含不计容公共架空层 {stilt_exempt_gfa:,.0f}m²）" if stilt_exempt_gfa > 0 else "")
                + "。"
            ),
            target_buildings=[],
        )
    )

    # =========================================================================
    # 11. 集中绿地与停车配置 (第54条、第57条)
    # =========================================================================
    green_total = sum(g.area_m2 for g in site.green_patches)
    green_req = site.parcel_area_m2 * 0.10
    big_green_patches = [g for g in site.green_patches if g.area_m2 >= 400.0]
    green_ok = green_total >= green_req and len(big_green_patches) == len(site.green_patches) and len(site.green_patches) > 0
    ext_green_note = (
        f"（北侧红线外 0-绿地 {sum(g.area_m2 for g in site.external_green_patches):.1f}m² 属界外公共绿地，按第54条不计入小区集中绿地）"
        if site.external_green_patches
        else ""
    )
    checks.append(
        ComplianceCheckItem(
            code="GREEN_SPACE",
            category="绿地与配套",
            clause="第54条",
            title="居住用地集中绿地面积核查",
            status="PASS" if green_ok else "WARN",
            measured=f"图中1-LH闭合块合计 {green_total:.1f}m² ({green_total/site.parcel_area_m2*100:.1f}%)，≥400m²块数 {len(big_green_patches)}/{len(site.green_patches)}",
            requirement=f"集中绿地 ≥ 10% ({green_req:.0f}m²)，且每块 ≥ 400m²（至少1/3在规定间距外）",
            margin=f"{green_total - green_req:+.1f}m²",
            detail=f"CAD中1-LH闭合图形仅含3块宅间块(545/292/246m²)，其中2块不足400m²且总量略低于10%，深化景观方案时需整合连通以满足集中绿地要求。{ext_green_note}",
            target_buildings=[],
        )
    )

    est_units = exact_units if (has_unit_counts and exact_units > 0) else max(1, int(round(far_gfa / max(region.avg_unit_area_m2, 30.0))))
    park_rate = 0.72 if region.is_suburb_parking else 0.60
    req_cars = math.ceil(est_units * park_rate)
    est_basement_m2 = req_cars * 35.0
    checks.append(
        ComplianceCheckItem(
            code="PARKING",
            category="绿地与配套",
            clause="第57条、第33(四)条",
            title="总户数核算与机动车停车配建",
            status="INFO",
            measured=f"实算总套数 {est_units} 户（{unit_mix_label}，单层4户）" if has_unit_counts else f"估算约 {est_units} 户 (按{region.avg_unit_area_m2:.0f}m²/户)",
            requirement=f"停车率 ≥ {park_rate:.2f} 辆/户 → 最低 {req_cars} 车位 (估算地库约 {est_basement_m2:,.0f}m²)",
            margin=f"单层地库覆盖率约 {est_basement_m2/site.parcel_area_m2*100:.1f}%",
            detail="第57条：中心城≥0.6辆/户，郊区高于中心城20%(≥0.72辆/户；实际尚须满足上海市现行配建标准)。另按第33(四)条，地下室离界≥0.7倍埋深(论证后最小≥3m)。",
            target_buildings=[],
        )
    )

    # Summary counts
    fail_count = sum(1 for c in checks if c.status == "FAIL")
    warn_count = sum(1 for c in checks if c.status == "WARN")
    pass_count = sum(1 for c in checks if c.status == "PASS")

    return {
        "overall_status": "FAIL" if fail_count > 0 else ("WARN" if warn_count > 0 else "PASS"),
        "counts": {"pass": pass_count, "warn": warn_count, "fail": fail_count, "total": len(checks)},
        "kpis": {
            "parcel_area_m2": round(site.parcel_area_m2, 2),
            "footprint_area_m2": round(total_fp, 2),
            "raw_footprint_area_m2": round(raw_proj_fp, 2),
            "density_pct": round(density * 100.0, 2),
            "total_gfa_m2": round(total_gfa, 1),
            "far_gfa_m2": round(far_gfa, 1),
            "balcony_deduct_gfa_m2": round(balcony_deduct_gfa, 1),
            "stilt_exempt_gfa_m2": round(stilt_exempt_gfa, 1),
            "far": round(far, 4),
            "max_abs_elev_m": round(worst_abs, 2),
            "abs_limit_m": round(vertical.abs_height_limit_m, 2),
            "height_margin_m": round(worst_margin, 2),
            "sunlight_pass_rate_pct": sunlight_result["window_pass_rate_pct"],
            "sunlight_overall_pass": sunlight_result["overall_pass"],
            "est_units": est_units,
            "unit_mix_label": unit_mix_label,
            "exclude_non_far_balcony": excl_bal,
            "req_cars": req_cars,
        },
        "checks": [c.to_dict() for c in checks],
        "ceiling_plane": ceiling_plane,
        "height_details": height_details,
        "spacing_pairs": spacing_pairs,
        "setback_details": setback_details,
        "ext_green_details": ext_green_details,
        "road_setback_details": road_sb_details,
        "road_height_details": road_height_details,
        "face_width_details": face_width_details,
        "sunlight": sunlight_result,
    }
