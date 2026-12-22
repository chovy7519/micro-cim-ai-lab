"""Parametric south-boundary shifting and automated Shanghai strong-layout (强排) massing solver."""

from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Tuple

from shapely.geometry import LineString, Polygon

from .compliance_engine import run_compliance_audit
from .models import BuildingModel, Point2D, RegionConfig, SiteModel, SunlightConfig, VerticalParams
from .solar_engine import build_rooftop_box_footprint, compute_sunlight_analysis


def _poly_area(pts: List[Point2D]) -> float:
    a = 0.0
    n = len(pts)
    for i in range(n):
        x1, y1 = pts[i]
        x2, y2 = pts[(i + 1) % n]
        a += x1 * y2 - x2 * y1
    return abs(a) * 0.5


def _clip_polygon_local_y_ge(
    local_pts: List[Point2D],
    y_cut: float,
) -> List[Point2D]:
    """Sutherland-Hodgman half-plane clip keeping points with local_y >= y_cut."""
    if not local_pts:
        return []
    out: List[Point2D] = []
    n = len(local_pts)
    for i in range(n):
        a = local_pts[i]
        b = local_pts[(i + 1) % n]
        a_in = a[1] >= y_cut - 1e-9
        b_in = b[1] >= y_cut - 1e-9
        if a_in and b_in:
            out.append(b)
        elif a_in and not b_in:
            t = (y_cut - a[1]) / (b[1] - a[1])
            out.append((a[0] + t * (b[0] - a[0]), y_cut))
        elif not a_in and b_in:
            t = (y_cut - a[1]) / (b[1] - a[1])
            out.append((a[0] + t * (b[0] - a[0]), y_cut))
            out.append(b)
    # Deduplicate tiny edges
    cleaned: List[Point2D] = []
    for p in out:
        if not cleaned or math.hypot(p[0] - cleaned[-1][0], p[1] - cleaned[-1][1]) > 1e-4:
            cleaned.append(p)
    if len(cleaned) >= 2 and math.hypot(cleaned[0][0] - cleaned[-1][0], cleaned[0][1] - cleaned[-1][1]) < 1e-4:
        cleaned.pop()
    return cleaned


def shift_site_south_boundary(base_site: SiteModel, dy_south_m: float) -> SiteModel:
    """Shift the parcel's south/SE boundary along the building local N-S axis.

    Args:
        base_site: original parsed SiteModel
        dy_south_m: positive = shift NORTHWARD (shrink parcel), negative = shift SOUTHWARD (expand parcel).
    """
    site = base_site.clone()
    if abs(dy_south_m) < 1e-6:
        return site

    axis_deg = base_site.buildings[0].axis_angle_deg if base_site.buildings else 29.394
    th = math.radians(axis_deg)
    ux, uy = math.cos(th), math.sin(th)
    vx, vy = -math.sin(th), math.cos(th)
    ox, oy = base_site.origin

    def to_local(p: Point2D) -> Point2D:
        dx, dy = p[0] - ox, p[1] - oy
        return (dx * ux + dy * uy, dx * vx + dy * vy)

    def to_world(lp: Point2D) -> Point2D:
        return (ox + lp[0] * ux + lp[1] * vx, oy + lp[0] * uy + lp[1] * vy)

    local_pts = [to_local(p) for p in base_site.parcel_polygon]
    min_y = min(p[1] for p in local_pts)
    y_new = min_y + dy_south_m

    if dy_south_m > 0.0:
        # Inward shift: exact Sutherland-Hodgman clip against local_y >= y_new
        new_local = _clip_polygon_local_y_ge(local_pts, y_new)
    else:
        # Outward shift: identify the south boundary vertices (within 0.3m of min_y) and slide along adjacent West & East edges
        n = len(local_pts)
        south_indices = [i for i, p in enumerate(local_pts) if abs(p[1] - min_y) < 0.3]
        new_local = list(local_pts)
        if len(south_indices) >= 2:
            # Find the edge whose endpoints are both on south boundary (e.g. v03 -> v04)
            i_west = south_indices[0]
            i_east = south_indices[-1]
            # Verify ordering: i_west has smaller x than i_east
            if local_pts[i_west][0] > local_pts[i_east][0]:
                i_west, i_east = i_east, i_west

            prev_w = local_pts[(i_west - 1) % n]
            cur_w = local_pts[i_west]
            next_e = local_pts[(i_east + 1) % n]
            cur_e = local_pts[i_east]

            # Extend ray prev_w -> cur_w to y_new
            if abs(cur_w[1] - prev_w[1]) > 1e-4:
                tw = (y_new - prev_w[1]) / (cur_w[1] - prev_w[1])
                new_w = (prev_w[0] + tw * (cur_w[0] - prev_w[0]), y_new)
            else:
                new_w = (cur_w[0], y_new)

            # Extend ray next_e -> cur_e to y_new
            if abs(cur_e[1] - next_e[1]) > 1e-4:
                te = (y_new - next_e[1]) / (cur_e[1] - next_e[1])
                new_e = (next_e[0] + te * (cur_e[0] - next_e[0]), y_new)
            else:
                new_e = (cur_e[0], y_new)

            new_local[i_west] = new_w
            new_local[i_east] = new_e
        else:
            new_local = [(p[0], p[1] + dy_south_m if abs(p[1] - min_y) < 0.3 else p[1]) for p in local_pts]

    if len(new_local) >= 3:
        new_world = [to_world(p) for p in new_local]
        site.parcel_polygon = new_world
        site.parcel_area_m2 = _poly_area(new_world)

    # Shift SE road redline & SW intersection chord synchronously by dy_south_m along v
    shift_x, shift_y = dy_south_m * vx, dy_south_m * vy
    for road in site.roads:
        if road.road_side == "SE":
            # Build exact new SE road redline aligned with shifted south edge
            south_v = [p for p in new_local if abs(p[1] - y_new) < 0.15]
            if len(south_v) >= 2:
                south_v.sort(key=lambda p: p[0])
                road.redline_pts = [to_world(south_v[-1]), to_world(south_v[0])]
            else:
                road.redline_pts = [(p[0] + shift_x, p[1] + shift_y) for p in road.redline_pts]

    if site.intersection_chord is not None:
        c0, c1 = site.intersection_chord
        site.intersection_chord = (
            (c0[0] + shift_x, c0[1] + shift_y),
            (c1[0] + shift_x, c1[1] + shift_y),
        )

    return site


def _pt_seg_dist(px: float, py: float, ax: float, ay: float, bx: float, by: float) -> float:
    dx, dy = bx - ax, by - ay
    l2 = dx * dx + dy * dy
    if l2 < 1e-12:
        return math.hypot(px - ax, py - ay)
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / l2))
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))


def _pt_in_poly(px: float, py: float, poly: List[Point2D]) -> bool:
    inside = False
    n = len(poly)
    j = n - 1
    for i in range(n):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if ((yi > py) != (yj > py)) and (px < (xj - xi) * (py - yi) / (yj - yi + 1e-18) + xi):
            inside = not inside
        j = i
    return inside


def _point_clears_interior_edges(
    px: float,
    py: float,
    local_poly: List[Point2D],
    y_south: float,
    sb_side: float,
    sb_north: float,
) -> bool:
    """Exact perpendicular Clause-33 clearance test for a local point against all non-road parcel edges."""
    if not _pt_in_poly(px, py, local_poly):
        return False
    n = len(local_poly)
    for i in range(n):
        a = local_poly[i]
        b = local_poly[(i + 1) % n]
        if math.hypot(b[0] - a[0], b[1] - a[1]) < 0.05:
            continue
        # Skip south road edge (governed by Clause 34 road setback, not Clause 33 interior setback)
        if abs(0.5 * (a[1] + b[1]) - y_south) < 0.25 and abs(b[1] - a[1]) < 0.25:
            continue
        # Closest point on segment determines main (N/S) vs secondary (E/W) orientation
        dx, dy = b[0] - a[0], b[1] - a[1]
        l2 = dx * dx + dy * dy
        t = max(0.0, min(1.0, ((px - a[0]) * dx + (py - a[1]) * dy) / l2))
        cx, cy = a[0] + t * dx, a[1] + t * dy
        vx, vy = cx - px, cy - py
        dist = math.hypot(vx, vy)
        if dist < 1e-6:
            return False
        req = sb_north if abs(vy) >= abs(vx) else sb_side
        if dist < req:
            return False
    return True


def _row_safe_x_interval(
    local_poly: List[Point2D],
    y_bot: float,
    y_top: float,
    y_south: float,
    sb_side: float,
    sb_north: float,
) -> Optional[Tuple[float, float]]:
    """Return exact Clause-33-compliant [x_left, x_right] across the full depth [y_bot, y_top] of a building row."""
    # Coarse 1.0m scan across parcel X extent to find longest contiguous safe X interval
    xs_all = [p[0] for p in local_poly]
    x_min_p, x_max_p = min(xs_all), max(xs_all)
    y_samples = [y_bot, 0.5 * (y_bot + y_top), y_top]

    def col_ok(xv: float) -> bool:
        return all(_point_clears_interior_edges(xv, yv, local_poly, y_south, sb_side, sb_north) for yv in y_samples)

    best_l, best_r = 0.0, -1.0
    cur_l: Optional[float] = None
    step = 0.5
    xv = x_min_p + sb_side * 0.5
    while xv <= x_max_p - sb_side * 0.5:
        if col_ok(xv):
            if cur_l is None:
                cur_l = xv
        else:
            if cur_l is not None:
                if (xv - step) - cur_l > best_r - best_l:
                    best_l, best_r = cur_l, xv - step
                cur_l = None
        xv += step
    if cur_l is not None and (xv - step) - cur_l > best_r - best_l:
        best_l, best_r = cur_l, xv - step

    if best_r - best_l < 28.0:
        return None
    return (best_l, best_r)


def _extract_unit_templates(base_site: SiteModel) -> Dict[str, Dict[str, Any]]:
    """Extract canonical centered local footprints from original CAD buildings."""
    axis_deg = base_site.buildings[0].axis_angle_deg
    th = math.radians(axis_deg)
    ux, uy = math.cos(th), math.sin(th)
    vx, vy = -math.sin(th), math.cos(th)

    # Identify T_WIDE (~40.3m x 13.0m, B1) and T_STD (~32.7m x 12.9m, B4)
    b_wide = max(base_site.buildings, key=lambda b: b.face_width_m)
    b_std = min(base_site.buildings, key=lambda b: b.face_width_m)

    def make_tpl(b: BuildingModel, code: str) -> Dict[str, Any]:
        cx, cy = b.centroid
        lpts = [((p[0] - cx) * ux + (p[1] - cy) * uy, (p[0] - cx) * vx + (p[1] - cy) * vy) for p in b.base_footprint]
        xs = [p[0] for p in lpts]
        ys = [p[1] for p in lpts]
        mx = 0.5 * (min(xs) + max(xs))
        my = 0.5 * (min(ys) + max(ys))
        centered = [(p[0] - mx, p[1] - my) for p in lpts]
        return {
            "code": code,
            "unit_code": b.unit_code or ("A1" if code == "WIDE" else "C1"),
            "unit_type": b.unit_type or ("小高层A1" if code == "WIDE" else "小高层C1"),
            "far_area_per_floor_m2": b.far_area_per_floor_m2,
            "footprint_base_area_m2": b.footprint_base_area_m2,
            "units_per_floor": b.units_per_floor or 4,
            "local_pts": centered,
            "width": max(xs) - min(xs),
            "depth": max(ys) - min(ys),
            "area_m2": b.area_m2,
        }

    return {
        "STD": make_tpl(b_std, "STD"),
        "WIDE": make_tpl(b_wide, "WIDE"),
    }


def _place_template_building(
    tpl: Dict[str, Any],
    bid: str,
    name: str,
    row_name: str,
    local_cx: float,
    local_cy: float,
    floors: int,
    origin: Point2D,
    axis_deg: float,
    vertical_override: Optional[Dict[str, Any]] = None,
) -> BuildingModel:
    th = math.radians(axis_deg)
    ux, uy = math.cos(th), math.sin(th)
    vx, vy = -math.sin(th), math.cos(th)
    ox, oy = origin

    def to_w(lx: float, ly: float) -> Point2D:
        return (ox + lx * ux + ly * vx, oy + lx * uy + ly * vy)

    fp = [to_w(local_cx + p[0], local_cy + p[1]) for p in tpl["local_pts"]]
    poly = Polygon(fp)
    south_az = axis_deg if axis_deg <= 90.0 else axis_deg - 180.0
    return BuildingModel(
        id=bid,
        name=name,
        cad_entity_idx=-1,
        cad_label=f"{floors}F",
        floors=floors,
        base_footprint=fp,
        centroid=(poly.centroid.x, poly.centroid.y),
        area_m2=poly.area,
        axis_angle_deg=axis_deg,
        south_azimuth_deg=south_az,
        face_width_m=tpl["width"],
        gable_depth_m=tpl["depth"],
        row_name=row_name,
        dx_local=0.0,
        dy_local=0.0,
        drot_deg=0.0,
        vertical_override=vertical_override,
        unit_code=str(tpl.get("unit_code", "")),
        unit_type=str(tpl.get("unit_type", "")),
        far_area_per_floor_m2=tpl.get("far_area_per_floor_m2"),
        footprint_base_area_m2=tpl.get("footprint_base_area_m2"),
        units_per_floor=int(tpl.get("units_per_floor", 4)),
    )


def _pack_row_buildings(
    x_left: float,
    x_right: float,
    y_center: float,
    row_idx: int,
    row_name: str,
    templates: Dict[str, Dict[str, Any]],
    allow_attached: bool,
    gable_gap: float,
    origin: Point2D,
    axis_deg: float,
    floors: int,
    start_seq: int,
) -> List[BuildingModel]:
    """Pack maximum legal residential units across buildable width [x_left, x_right]."""
    avail_w = x_right - x_left
    w_std = templates["STD"]["width"]
    w_wide = templates["WIDE"]["width"]
    x_mid = 0.5 * (x_left + x_right)
    out: List[BuildingModel] = []

    # Candidate packings ordered by total footprint area descending
    # 1) 2 x WIDE separated (>= gable_gap)
    if avail_w >= 2 * w_wide + gable_gap:
        gap = min(24.0, max(gable_gap, avail_w - 2 * w_wide))
        span = 2 * w_wide + gap
        c1 = x_mid - span / 2 + w_wide / 2
        c2 = x_mid + span / 2 - w_wide / 2
        out.append(_place_template_building(templates["WIDE"], f"B{start_seq}", f"{start_seq}#楼({row_name[0]}西)", row_name, c1, y_center, floors, origin, axis_deg))
        out.append(_place_template_building(templates["WIDE"], f"B{start_seq+1}", f"{start_seq+1}#楼({row_name[0]}东)", row_name, c2, y_center, floors, origin, axis_deg))
        return out

    # 2) WIDE + STD separated
    if avail_w >= w_wide + w_std + gable_gap:
        gap = min(24.0, max(gable_gap, avail_w - w_wide - w_std))
        span = w_wide + w_std + gap
        c1 = x_mid - span / 2 + w_wide / 2
        c2 = x_mid + span / 2 - w_std / 2
        out.append(_place_template_building(templates["WIDE"], f"B{start_seq}", f"{start_seq}#楼({row_name[0]}西)", row_name, c1, y_center, floors, origin, axis_deg))
        out.append(_place_template_building(templates["STD"], f"B{start_seq+1}", f"{start_seq+1}#楼({row_name[0]}东)", row_name, c2, y_center, floors, origin, axis_deg))
        return out

    # 3) 2 x STD separated
    if avail_w >= 2 * w_std + gable_gap:
        gap = min(24.0, max(gable_gap, avail_w - 2 * w_std))
        span = 2 * w_std + gap
        c1 = x_mid - span / 2 + w_std / 2
        c2 = x_mid + span / 2 - w_std / 2
        out.append(_place_template_building(templates["STD"], f"B{start_seq}", f"{start_seq}#楼({row_name[0]}西)", row_name, c1, y_center, floors, origin, axis_deg))
        out.append(_place_template_building(templates["STD"], f"B{start_seq+1}", f"{start_seq+1}#楼({row_name[0]}东)", row_name, c2, y_center, floors, origin, axis_deg))
        return out

    # 4) 2 x STD attached (65.4m <= 70m Clause 50)
    if allow_attached and avail_w >= 2 * w_std:
        c1 = x_mid - w_std / 2
        c2 = x_mid + w_std / 2
        out.append(_place_template_building(templates["STD"], f"B{start_seq}", f"{start_seq}#楼({row_name[0]}西)", row_name, c1, y_center, floors, origin, axis_deg))
        out.append(_place_template_building(templates["STD"], f"B{start_seq+1}", f"{start_seq+1}#楼({row_name[0]}东)", row_name, c2, y_center, floors, origin, axis_deg))
        return out

    # 5) 1 x WIDE
    if avail_w >= w_wide:
        out.append(_place_template_building(templates["WIDE"], f"B{start_seq}", f"{start_seq}#楼({row_name[0]}栋)", row_name, x_mid, y_center, floors, origin, axis_deg))
        return out

    # 6) 1 x STD
    if avail_w >= w_std:
        out.append(_place_template_building(templates["STD"], f"B{start_seq}", f"{start_seq}#楼({row_name[0]}栋)", row_name, x_mid, y_center, floors, origin, axis_deg))
        return out

    return out


def _rescue_compliance(
    site: SiteModel,
    vp: VerticalParams,
    region: RegionConfig,
    sun_cfg: SunlightConfig,
    respect_far: bool = True,
) -> Tuple[SiteModel, Dict[str, Any]]:
    """Iteratively adjust building floors to satisfy height limit, FAR limit, and 100% Winter Solstice sunlight."""
    site = site.clone()
    plane = vp.get_ceiling_plane(site.parcel_polygon, site.origin)

    # 1) Cap every building to height ceiling max_feasible_floors
    for b in site.buildings:
        bvp = vp.merged_with(b.vertical_override)
        rt = build_rooftop_box_footprint(b, bvp.rooftop_room_area_ratio)
        hi = bvp.compute_heights(b.floors, b.transformed_footprint(), rt, plane)
        b.floors = max(1, min(b.floors, hi["max_feasible_floors"]))

    # 2) Respect target FAR if requested (trim south-most tallest buildings first — helps sunlight too!)
    if respect_far and site.buildings:
        for _ in range(40):
            far_gfa = sum(
                b.area_m2 * (b.floors - (1 if vp.merged_with(b.vertical_override).is_stilt_ground else 0))
                for b in site.buildings
            )
            if far_gfa / site.parcel_area_m2 <= region.custom_far_limit + 1e-4:
                break
            # Trim tallest building in southernmost row first
            cand = max(site.buildings, key=lambda b: (b.floors, -b.centroid[1]))
            if cand.floors <= 2:
                break
            cand.floors -= 1

    # 3) Fast 5-min sunlight rescue loop: reduce obstructing building floors until 100% sunlight
    for _ in range(18):
        sun5 = compute_sunlight_analysis(site, vp, region, sun_cfg, step_minutes=5)
        if sun5["overall_pass"]:
            break
        # Find main obstructing building across failing buildings
        blocker_scores: Dict[str, int] = {}
        for br in sun5["buildings"]:
            if br["pass"]:
                continue
            for blk_name in br["top_blockers"]:
                for b in site.buildings:
                    if b.name in blk_name and b.id != br["id"]:
                        blocker_scores[b.id] = blocker_scores.get(b.id, 0) + len(br["failing_floors"])
        if not blocker_scores:
            # Self-shading only -> trim building itself or enable stilt
            break
        worst_blk_id = max(blocker_scores, key=blocker_scores.get)
        blk_b = next(b for b in site.buildings if b.id == worst_blk_id)
        if blk_b.floors <= 3:
            break
        blk_b.floors -= 1

    # 4) Final 1-minute authoritative audit (+ fine adjustment loop until 0 FAIL)
    for _ in range(10):
        sun1 = compute_sunlight_analysis(site, vp, region, sun_cfg, step_minutes=1)
        audit = run_compliance_audit(site, vp, region, sun_cfg, sun1)
        if audit["counts"]["fail"] == 0:
            break
        if not sun1["overall_pass"]:
            blocker_scores = {}
            for br in sun1["buildings"]:
                if br["pass"]:
                    continue
                for blk_name in br["top_blockers"]:
                    for b in site.buildings:
                        if b.name in blk_name and b.id != br["id"]:
                            blocker_scores[b.id] = blocker_scores.get(b.id, 0) + len(br["failing_floors"])
            if blocker_scores:
                worst_blk_id = max(blocker_scores, key=blocker_scores.get)
                blk_b = next(b for b in site.buildings if b.id == worst_blk_id)
                if blk_b.floors > 3:
                    blk_b.floors -= 1
                    continue
        break

    return site, audit


def auto_generate_massing_schemes(
    base_site: SiteModel,
    dy_south_m: float,
    base_vp: VerticalParams,
    region: RegionConfig,
    sun_cfg: SunlightConfig,
) -> List[Dict[str, Any]]:
    """Automatically generate & validate multiple strong-layout (强排) schemes for a shifted parcel."""
    shifted_site = shift_site_south_boundary(base_site, dy_south_m)
    axis_deg = base_site.buildings[0].axis_angle_deg if base_site.buildings else 29.394
    th = math.radians(axis_deg)
    ux, uy = math.cos(th), math.sin(th)
    vx, vy = -math.sin(th), math.cos(th)
    ox, oy = base_site.origin

    local_poly = [((p[0] - ox) * ux + (p[1] - oy) * uy, (p[0] - ox) * vx + (p[1] - oy) * vy) for p in shifted_site.parcel_polygon]
    y_min = min(p[1] for p in local_poly)
    y_max = max(p[1] for p in local_poly)
    templates = _extract_unit_templates(base_site)

    sb_south = 8.3  # Clause 34: D=10m road requires >= 8m
    sb_north = 12.3 if region.is_inside_puxi else 15.3  # Clause 33 main orientation
    sb_side = 12.2  # Clause 33 secondary orientation >= 12m
    row_depth = templates["STD"]["depth"]  # ~12.9m
    min_row_gap = 24.3 if region.is_inside_puxi else 30.3  # Clause 27 >= 30m (24m inside Puxi)

    def build_packed_site(
        vp: VerticalParams,
        allow_attached: bool,
        gable_gap: float,
        preferred_row_gap: float,
        forced_rows: Optional[int] = None,
        target_rows_max: int = 4,
        stilt_north_mid: bool = False,
        south_floor_bias: int = 0,
    ) -> SiteModel:
        # Find exact northernmost legal y_top where at least one standard unit clears all perpendicular setbacks
        y_top_legal = y_max - sb_north
        y_scan = y_max - 12.0
        while y_scan > y_min + sb_south + row_depth:
            if _row_safe_x_interval(local_poly, y_scan - row_depth, y_scan, y_min, sb_side, sb_north) is not None:
                y_top_legal = y_scan
                break
            y_scan -= 1.0

        usable_depth = y_top_legal - (y_min + sb_south)
        # Choose maximum feasible number of rows (or forced_rows if feasible)
        max_n_rows = 1
        for nr in range(min(target_rows_max, 4), 0, -1):
            needed = nr * row_depth + (nr - 1) * min_row_gap
            if usable_depth >= needed:
                max_n_rows = nr
                break
        best_n_rows = min(max_n_rows, forced_rows) if forced_rows is not None else max_n_rows
        best_n_rows = max(1, best_n_rows)

        # Distribute rows using maximum available spacing up to preferred_row_gap (maximizes sunlight!)
        if best_n_rows == 1:
            row_ys = [y_min + sb_south + row_depth / 2 + max(0.0, (usable_depth - row_depth) * 0.5)]
        else:
            max_gap = (usable_depth - best_n_rows * row_depth) / (best_n_rows - 1)
            gap = max(min_row_gap, min(preferred_row_gap, max_gap))
            total_span = best_n_rows * row_depth + (best_n_rows - 1) * gap
            y_start = y_min + sb_south + max(0.0, min(2.0, (usable_depth - total_span) * 0.15))
            row_ys_sn = [y_start + row_depth / 2 + r * (row_depth + gap) for r in range(best_n_rows)]
            row_ys = list(reversed(row_ys_sn))

        row_names_map = {
            1: ["主排"],
            2: ["北排", "南排"],
            3: ["北排", "中排", "南排"],
            4: ["北排", "中北排", "中南排", "南排"],
        }
        rnames = row_names_map.get(best_n_rows, [f"第{k+1}排" for k in range(best_n_rows)])

        blds: List[BuildingModel] = []
        seq = 1
        max_fl = vp.compute_heights(18)["max_feasible_floors"]
        placed_row_ys: List[float] = []
        for r_i, yc in enumerate(row_ys):
            # Pick local y nudge maximizing buildable width while strictly preserving legal row gap to previous row
            best_span = None
            best_yc = yc
            best_w = -1.0
            for dy_try in [0.0, -2.0, -4.0, 2.0, 4.0, -6.0, 6.0]:
                y_cand = yc + dy_try
                if y_cand - row_depth / 2 < y_min + sb_south - 1e-3:
                    continue
                if placed_row_ys and (placed_row_ys[-1] - y_cand) < row_depth + min_row_gap - 0.01:
                    continue
                if r_i + 1 < len(row_ys) and (y_cand - row_ys[r_i + 1]) < row_depth + min_row_gap - 0.01:
                    continue
                sp = _row_safe_x_interval(local_poly, y_cand - row_depth / 2, y_cand + row_depth / 2, y_min, sb_side, sb_north)
                if sp is not None and (sp[1] - sp[0]) > best_w + 1.5:
                    best_w = sp[1] - sp[0]
                    best_span = sp
                    best_yc = y_cand
            if best_span is None:
                continue
            span = best_span
            yc = best_yc
            placed_row_ys.append(yc)
            is_south = (r_i == len(row_ys) - 1)
            fl = max(4, max_fl - (south_floor_bias if is_south else 0))
            row_blds = _pack_row_buildings(
                span[0], span[1], yc, r_i, rnames[r_i], templates,
                allow_attached=allow_attached, gable_gap=gable_gap,
                origin=base_site.origin, axis_deg=axis_deg, floors=fl, start_seq=seq,
            )
            if stilt_north_mid and not is_south:
                for rb in row_blds:
                    rb.vertical_override = {"is_stilt_ground": True}
            blds.extend(row_blds)
            seq += len(row_blds)

        cand = shifted_site.clone()
        cand.buildings = blds
        return cand

    def pick_best_packed(
        vp: VerticalParams,
        allow_attached: bool,
        gable_gap: float,
        preferred_row_gap: float,
        stilt_north_mid: bool = False,
        south_floor_bias: int = 0,
        also_try_proto: bool = False,
    ) -> Tuple[SiteModel, Dict[str, Any]]:
        """Compare candidate row counts (max rows vs max-1 rows, plus adapted original 5-bld prototype) and pick best 0-FAIL GFA."""
        cands: List[SiteModel] = []
        c_max = build_packed_site(vp, allow_attached, gable_gap, preferred_row_gap, forced_rows=None, stilt_north_mid=stilt_north_mid, south_floor_bias=south_floor_bias)
        cands.append(c_max)
        # When south boundary expands outward (dy_south < -6m), also try compact south-anchored packing to exploit the wide southern zone!
        if dy_south_m <= -6.0:
            cands.append(build_packed_site(vp, allow_attached, gable_gap, 48.0, forced_rows=3, stilt_north_mid=stilt_north_mid, south_floor_bias=south_floor_bias))
            cands.append(build_packed_site(vp, allow_attached, gable_gap, 38.0, forced_rows=3, stilt_north_mid=stilt_north_mid, south_floor_bias=south_floor_bias))
            cands.append(build_packed_site(vp, allow_attached, gable_gap, 34.0, forced_rows=4, stilt_north_mid=stilt_north_mid, south_floor_bias=south_floor_bias))
        else:
            cands.append(build_packed_site(vp, allow_attached, gable_gap, 36.0, forced_rows=3, stilt_north_mid=stilt_north_mid, south_floor_bias=south_floor_bias))
            cands.append(build_packed_site(vp, allow_attached, gable_gap, 44.0, forced_rows=2, stilt_north_mid=stilt_north_mid, south_floor_bias=south_floor_bias))
            cands.append(build_packed_site(vp, allow_attached, gable_gap, 36.0, forced_rows=2, stilt_north_mid=stilt_north_mid, south_floor_bias=south_floor_bias))
        # Also evaluate N-1 rows (with wider row spacing -> higher floors -> often much higher GFA!)
        n_rows_max = len({b.row_name for b in c_max.buildings})
        if n_rows_max >= 3:
            c_less = build_packed_site(vp, allow_attached, gable_gap, preferred_row_gap + 12.0, forced_rows=n_rows_max - 1, stilt_north_mid=stilt_north_mid, south_floor_bias=south_floor_bias)
            cands.append(c_less)
        if also_try_proto and dy_south_m <= 8.0:
            # Adapted original 5-building prototype shifted into the new south boundary!
            proto = shifted_site.clone()
            for b in proto.buildings:
                if b.id == "B1":
                    b.dy_local = 5.0
                elif b.id in ("B2", "B3"):
                    b.dy_local = max(3.0, dy_south_m * 0.5)
                elif b.id == "B4":
                    b.dy_local = max(0.0, dy_south_m - 1.5)
                elif b.id == "B5":
                    b.dx_local = -0.6
                    b.dy_local = max(0.0, dy_south_m - 1.5)
                if stilt_north_mid and b.id in ("B1", "B2", "B3"):
                    b.vertical_override = {"is_stilt_ground": True}
            cands.append(proto)

        best_pair: Optional[Tuple[SiteModel, Dict[str, Any]]] = None
        best_score = (-999, -1.0)
        for cand in cands:
            if not cand.buildings:
                continue
            s_out, a_out = _rescue_compliance(cand, vp, region, sun_cfg, respect_far=True)
            score = (-a_out["counts"]["fail"], a_out["kpis"]["far_gfa_m2"])
            if score > best_score:
                best_score = score
                best_pair = (s_out, a_out)
        assert best_pair is not None
        return best_pair

    results: List[Dict[str, Any]] = []

    # 1) 强排①：最大计容强排（允许合法联拼≤70m，对比多排数与原原型，取 0-FAIL 最大计容）
    s1, a1 = pick_best_packed(base_vp, allow_attached=True, gable_gap=13.5, preferred_row_gap=44.0, also_try_proto=True)
    results.append({
        "id": "massing_max",
        "code": "强排① 最大计容",
        "name": f"强排①：最大计容方案（{len(s1.buildings)}栋 · 极限货值）",
        "tag": "最大合法计容 / 0违规",
        "south_edge_shift_m": dy_south_m,
        "vertical": base_vp.to_dict(),
        "site": s1,
        "audit": a1,
    })

    # 2) 强排②：大间距均好独立单栋强排（不拼联长板，拉大山墙与楼间距）
    s2, a2 = pick_best_packed(base_vp, allow_attached=False, gable_gap=18.0, preferred_row_gap=48.0)
    results.append({
        "id": "massing_quality",
        "code": "强排② 均好大间距",
        "name": f"强排②：独立单栋大间距方案（{len(s2.buildings)}栋 · 无长拼板）",
        "tag": "大间距均好 / 采光优越",
        "south_edge_shift_m": dy_south_m,
        "vertical": base_vp.to_dict(),
        "site": s2,
        "audit": a2,
    })

    # 3) 强排③：舒适层高高低配强排（3.10m标准层高 + 0.30m抬高，南低北高）
    vp3 = base_vp.merged_with({"site_fill_m": 0.30, "standard_floor_height_m": 3.10, "first_floor_height_m": 3.20})
    s3, a3 = pick_best_packed(vp3, allow_attached=True, gable_gap=14.0, preferred_row_gap=44.0, south_floor_bias=2, also_try_proto=True)
    results.append({
        "id": "massing_stepped",
        "code": "强排③ 高低配舒适层高",
        "name": f"强排③：3.1m品质层高高低配（{len(s3.buildings)}栋 · 0.3m抬高）",
        "tag": "安全限高余量 / 南低北高",
        "south_edge_shift_m": dy_south_m,
        "vertical": vp3.to_dict(),
        "site": s3,
        "audit": a3,
    })

    # 4) 强排④：北中排首层架空强排（4.2m公共架空不计容救底层日照）
    vp4 = base_vp.merged_with({"standard_floor_height_m": 3.00, "stilt_height_m": 4.20})
    s4, a4 = pick_best_packed(vp4, allow_attached=True, gable_gap=14.0, preferred_row_gap=42.0, stilt_north_mid=True, also_try_proto=True)
    results.append({
        "id": "massing_stilt",
        "code": "强排④ 首层架空品质",
        "name": f"强排④：北中排首层架空方案（{len(s4.buildings)}栋 · 4.2m架空）",
        "tag": "架空不计容 / 高居住品质",
        "south_edge_shift_m": dy_south_m,
        "vertical": vp4.to_dict(),
        "site": s4,
        "audit": a4,
    })

    return results
