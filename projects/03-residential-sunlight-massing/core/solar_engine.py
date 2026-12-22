"""Shanghai Winter Solstice 3D full-window sunlight (满窗日照) ray-casting engine.

Strictly follows:
- 《上海市城市规划管理技术规定（土地使用建筑管理）》第27条、第30条、附录一第16条《日照有效时间表》、附录二第5(1)条
- GB/T 50947-2019 《建筑日照计算参数标准》（真太阳时、满窗1.8m、窗台0.9m、有效入射角>=15°）
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Tuple

import numpy as np

from .models import (
    BuildingModel,
    Point2D,
    RegionConfig,
    SiteModel,
    SunlightConfig,
    VerticalParams,
)


def _round_half_up(val: float) -> int:
    """Standard Chinese rounding (四舍五入) per Appendix 1 Note."""
    return int(math.floor(abs(val) + 0.5))


def get_effective_sunlight_window(south_azimuth_deg: float) -> Tuple[float, float, int, str]:
    """Look up Appendix 1 Clause 16《日照有效时间表》.

    Args:
        south_azimuth_deg: angle from Due South in [-90, 90].
            Positive = 南偏东 (South-East), Negative = 南偏西 (South-West).

    Returns:
        (start_hour, end_hour, rounded_deg_signed, description)
    """
    abs_deg = _round_half_up(south_azimuth_deg)
    is_east = south_azimuth_deg >= 0.0
    signed_deg = abs_deg if is_east else -abs_deg

    if abs_deg == 0:
        return 9.0, 15.0, 0, "正南向 (9:00~15:00)"
    if abs_deg <= 15:
        d_txt = f"南偏{'东' if is_east else '西'}{abs_deg}°"
        return 9.0, 15.0, signed_deg, f"{d_txt} (9:00~15:00)"
    if abs_deg <= 30:
        if is_east:
            return 9.0, 14.5, signed_deg, f"南偏东{abs_deg}° (9:00~14:30)"
        return 9.5, 15.0, signed_deg, f"南偏西{abs_deg}° (9:30~15:00)"
    if abs_deg <= 45:
        if is_east:
            return 9.0, 13.5, signed_deg, f"南偏东{abs_deg}° (9:00~13:30)"
        return 10.5, 15.0, signed_deg, f"南偏西{abs_deg}° (10:30~15:00)"
    if abs_deg <= 60:
        if is_east:
            return 9.0, 12.5, signed_deg, f"南偏东{abs_deg}° (9:00~12:30)"
        return 11.5, 15.0, signed_deg, f"南偏西{abs_deg}° (11:30~15:00)"
    if abs_deg <= 75:
        if is_east:
            return 9.0, 11.5, signed_deg, f"南偏东{abs_deg}° (9:00~11:30)"
        return 12.5, 15.0, signed_deg, f"南偏西{abs_deg}° (12:30~15:00)"
    if abs_deg <= 90:
        if is_east:
            return 9.0, 10.5, signed_deg, f"南偏东{abs_deg}° (9:00~10:30)"
        return 13.5, 15.0, signed_deg, f"南偏西{abs_deg}° (13:30~15:00)"
    return 0.0, 0.0, signed_deg, "超90°不作日照分析"


def sun_vector_tst(
    hour_tst: float,
    lat_deg: float = 31.2333,
    dec_deg: float = -23.4333,
) -> Tuple[float, float, float, float, float]:
    """Compute 3D unit vector pointing toward sun in ENU coordinates (+X=East, +Y=North, +Z=Up).

    Returns:
        (sx, sy, sz, altitude_deg, azimuth_from_south_deg)
        where azimuth_from_south_deg < 0 is East of South (morning) and > 0 is West of South (afternoon).
    """
    phi = math.radians(lat_deg)
    dec = math.radians(dec_deg)
    omega = math.radians(15.0 * (hour_tst - 12.0))

    sx = -math.cos(dec) * math.sin(omega)
    sy = math.cos(phi) * math.sin(dec) - math.sin(phi) * math.cos(dec) * math.cos(omega)
    sz = math.sin(phi) * math.sin(dec) + math.cos(phi) * math.cos(dec) * math.cos(omega)

    alt_deg = math.degrees(math.asin(max(-1.0, min(1.0, sz))))
    az_from_south_deg = math.degrees(math.atan2(-sx, -sy))
    return sx, sy, sz, alt_deg, az_from_south_deg


def format_hm(hour_float: float) -> str:
    total_min = int(round(hour_float * 60))
    return f"{total_min // 60:02d}:{total_min % 60:02d}"


def build_rooftop_box_footprint(bld: BuildingModel, area_ratio: float) -> List[Point2D]:
    """Build deterministic rooftop equipment room footprint centered along facade, slightly north of center.

    Identical algorithm is mirrored in web/solar_js.js for exact JS/Python consistency.
    """
    pts = bld.transformed_footprint()
    cx, cy = bld.transformed_centroid()
    axis_rad = math.radians(bld.current_axis_angle_deg())
    ux, uy = math.cos(axis_rad), math.sin(axis_rad)
    vx, vy = -math.sin(axis_rad), math.cos(axis_rad)

    xs = [(p[0] - cx) * ux + (p[1] - cy) * uy for p in pts]
    ys = [(p[0] - cx) * vx + (p[1] - cy) * vy for p in pts]
    min_x, max_x = min(xs), max(xs)
    min_y, max_y = min(ys), max(ys)

    target_area = max(4.0, bld.area_m2 * max(0.01, min(0.50, area_ratio)))
    box_d = min((max_y - min_y) * 0.48, math.sqrt(target_area / 1.8))
    box_w = min((max_x - min_x) * 0.70, target_area / max(box_d, 1.0))

    lx_mid = 0.5 * (min_x + max_x)
    ly_mid = 0.5 * (min_y + max_y) + 0.12 * (max_y - min_y)
    ly_mid = min(ly_mid, max_y - 0.8 - box_d / 2.0)
    ly_mid = max(ly_mid, min_y + 0.8 + box_d / 2.0)

    local_corners = [
        (lx_mid - box_w / 2.0, ly_mid - box_d / 2.0),
        (lx_mid + box_w / 2.0, ly_mid - box_d / 2.0),
        (lx_mid + box_w / 2.0, ly_mid + box_d / 2.0),
        (lx_mid - box_w / 2.0, ly_mid + box_d / 2.0),
    ]
    return [
        (cx + lx * ux + ly * vx, cy + lx * uy + ly * vy)
        for lx, ly in local_corners
    ]


@dataclass
class OccluderPrism:
    owner_id: str
    owner_name: str
    is_rooftop: bool
    poly: List[Point2D]
    z_min: float
    z_max: float
    ax: np.ndarray
    ay: np.ndarray
    dx: np.ndarray
    dy: np.ndarray
    bbox: Tuple[float, float, float, float]


def _make_prism(
    owner_id: str,
    owner_name: str,
    poly: List[Point2D],
    z_min: float,
    z_max: float,
    is_rooftop: bool = False,
) -> OccluderPrism:
    n = len(poly)
    ax = np.array([poly[i][0] for i in range(n)], dtype=np.float64)
    ay = np.array([poly[i][1] for i in range(n)], dtype=np.float64)
    bx = np.array([poly[(i + 1) % n][0] for i in range(n)], dtype=np.float64)
    by = np.array([poly[(i + 1) % n][1] for i in range(n)], dtype=np.float64)
    return OccluderPrism(
        owner_id=owner_id,
        owner_name=owner_name,
        is_rooftop=is_rooftop,
        poly=poly,
        z_min=z_min,
        z_max=z_max,
        ax=ax,
        ay=ay,
        dx=bx - ax,
        dy=by - ay,
        bbox=(float(ax.min()), float(ay.min()), float(ax.max()), float(ay.max())),
    )


def _points_in_poly_batch(px: np.ndarray, py: np.ndarray, prism: OccluderPrism) -> np.ndarray:
    """Vectorized even-odd point-in-polygon check for arrays px, py of arbitrary shape."""
    # Shape: (..., 1) vs (E,)
    xi = prism.ax
    yi = prism.ay
    xj = np.roll(prism.ax, -1)
    yj = np.roll(prism.ay, -1)

    px_e = px[..., None]
    py_e = py[..., None]
    cond_y = (yi > py_e) != (yj > py_e)
    x_int = (xj - xi) * (py_e - yi) / np.where(np.abs(yj - yi) > 1e-12, yj - yi, 1e-12) + xi
    crossings = cond_y & (px_e < x_int)
    return (np.sum(crossings, axis=-1) % 2) == 1


def _batch_ray_hits_prism(
    px: float,
    py: float,
    pz_arr: np.ndarray,  # shape (F,)
    sx_arr: np.ndarray,  # shape (T,)
    sy_arr: np.ndarray,  # shape (T,)
    sz_arr: np.ndarray,  # shape (T,)
    prism: OccluderPrism,
) -> np.ndarray:
    """Vectorized exact 3D ray-vs-vertical-prism check across all floors F and times T.

    Returns bool array of shape (F, T).
    """
    F = pz_arr.shape[0]
    T = sx_arr.shape[0]
    hit = np.zeros((F, T), dtype=bool)

    active_f = pz_arr < (prism.z_max - 1e-4)
    if not np.any(active_f):
        return hit

    # Compute 2D ray-edge intersections ONCE across all T minutes and E prism edges -> shape (T, E)
    sx_c = sx_arr[:, None]  # (T, 1)
    sy_c = sy_arr[:, None]  # (T, 1)
    denom = sx_c * prism.dy[None, :] - sy_c * prism.dx[None, :]
    qx = prism.ax[None, :] - px
    qy = prism.ay[None, :] - py
    valid_d = np.abs(denom) > 1e-10
    safe_d = np.where(valid_d, denom, 1.0)
    t_edge = (qx * prism.dy[None, :] - qy * prism.dx[None, :]) / safe_d
    u_edge = (qx * sy_c - qy * sx_c) / safe_d
    edge_ok = valid_d & (t_edge >= 0.02) & (u_edge >= -1e-7) & (u_edge <= 1.0 + 1e-7)

    # Filter down to only time steps that have at least one valid forward 2D edge hit or cap possibility
    # Compute t_bot and t_top for active floors: shape (Fa, T)
    pz_a = pz_arr[active_f][:, None]
    sz_r = np.maximum(sz_arr[None, :], 1e-6)
    t_top = (prism.z_max - pz_a) / sz_r
    t_bot = np.maximum(0.02, (prism.z_min - pz_a) / sz_r)
    valid_ft = (sz_arr[None, :] > 1e-6) & (t_bot <= t_top)

    # Check edge hits: compare (Fa, T, 1) against (1, T, E)
    t_edge_masked = np.where(edge_ok, t_edge, -1.0)[None, :, :]  # (1, T, E)
    edge_hit = valid_ft & np.any(
        (t_edge_masked >= t_bot[:, :, None]) & (t_edge_masked <= t_top[:, :, None]),
        axis=2,
    )

    # Cap hits (for points where ray pierces top or bottom cap without crossing side edges in [t_bot, t_top])
    need_cap = valid_ft & (~edge_hit)
    if np.any(need_cap):
        x1 = px + t_top * sx_arr[None, :]
        y1 = py + t_top * sy_arr[None, :]
        bminx, bminy, bmaxx, bmaxy = prism.bbox
        in_bb1 = need_cap & (x1 >= bminx) & (x1 <= bmaxx) & (y1 >= bminy) & (y1 <= bmaxy)
        if np.any(in_bb1):
            idx_f, idx_t = np.nonzero(in_bb1)
            cap1 = _points_in_poly_batch(x1[idx_f, idx_t], y1[idx_f, idx_t], prism)
            edge_hit[idx_f[cap1], idx_t[cap1]] = True

        if prism.is_rooftop:
            need_cap0 = valid_ft & (~edge_hit)
            x0 = px + t_bot * sx_arr[None, :]
            y0 = py + t_bot * sy_arr[None, :]
            in_bb0 = need_cap0 & (x0 >= bminx) & (x0 <= bmaxx) & (y0 >= bminy) & (y0 <= bmaxy)
            if np.any(in_bb0):
                idx_f, idx_t = np.nonzero(in_bb0)
                cap0 = _points_in_poly_batch(x0[idx_f, idx_t], y0[idx_f, idx_t], prism)
                edge_hit[idx_f[cap0], idx_t[cap0]] = True

    hit[active_f, :] = edge_hit
    return hit


def extract_south_windows_2d(
    bld: BuildingModel,
    window_width_m: float = 1.80,
    sample_spacing_m: float = 3.60,
) -> List[Dict[str, Any]]:
    """Extract calculation windows along all south-facing facade segments of a building."""
    pts = bld.transformed_footprint()
    axis_rad = math.radians(bld.current_axis_angle_deg())
    snx, sny = math.sin(axis_rad), -math.cos(axis_rad)
    ux, uy = math.cos(axis_rad), math.sin(axis_rad)
    cx, cy = bld.transformed_centroid()

    windows: List[Dict[str, Any]] = []
    n = len(pts)
    for i in range(n):
        a = pts[i]
        b = pts[(i + 1) % n]
        ex, ey = b[0] - a[0], b[1] - a[1]
        seg_len = math.hypot(ex, ey)
        if seg_len < 2.2:
            continue
        nx, ny = ey / seg_len, -ex / seg_len
        dot_south = nx * snx + ny * sny
        if dot_south < 0.85:
            continue

        tx, ty = ex / seg_len, ey / seg_len
        margin = 0.45
        usable = seg_len - 2.0 * margin
        if usable < window_width_m:
            centers = [seg_len / 2.0]
            eff_w = min(window_width_m, max(0.8, seg_len - 0.4))
        else:
            count = max(1, int(round(usable / sample_spacing_m)))
            step = usable / count
            centers = [margin + (k + 0.5) * step for k in range(count)]
            eff_w = window_width_m

        out_offset = 0.03
        for s_pos in centers:
            mx = a[0] + tx * s_pos + nx * out_offset
            my = a[1] + ty * s_pos + ny * out_offset
            half_w = eff_w / 2.0
            lx = mx - tx * half_w
            ly = my - ty * half_w
            rx = mx + tx * half_w
            ry = my + ty * half_w
            local_u = (mx - cx) * ux + (my - cy) * uy
            windows.append(
                {
                    "left": (lx, ly),
                    "mid": (mx, my),
                    "right": (rx, ry),
                    "normal": (nx, ny),
                    "width_m": round(eff_w, 2),
                    "local_u": round(local_u, 2),
                }
            )

    windows.sort(key=lambda w: w["local_u"])
    for idx, w in enumerate(windows, start=1):
        w["bay_index"] = idx
    return windows


def compute_sunlight_analysis(
    site: SiteModel,
    vertical: VerticalParams,
    region: RegionConfig,
    sun_cfg: SunlightConfig,
    step_minutes: Optional[int] = None,
) -> Dict[str, Any]:
    """Run vectorized 3D Winter Solstice full-window sunlight simulation for all buildings."""
    dt_min = max(1, int(step_minutes if step_minutes is not None else sun_cfg.step_minutes))

    prisms: List[OccluderPrism] = []
    bld_heights: Dict[str, Dict[str, float]] = {}
    bld_vp: Dict[str, VerticalParams] = {}

    for b in site.buildings:
        vp = vertical.merged_with(b.vertical_override)
        bld_vp[b.id] = vp
        hinfo = vp.compute_heights(b.floors)
        bld_heights[b.id] = hinfo

        fp = b.transformed_footprint()
        prisms.append(
            _make_prism(
                owner_id=b.id,
                owner_name=b.name,
                poly=fp,
                z_min=hinfo["outdoor_abs_m"],
                z_max=hinfo["parapet_top_abs_m"],
                is_rooftop=False,
            )
        )
        if sun_cfg.include_rooftop_shade and vp.rooftop_room_height_m > vp.parapet_height_m + 0.01:
            rt_poly = build_rooftop_box_footprint(b, vp.rooftop_room_area_ratio)
            prisms.append(
                _make_prism(
                    owner_id=b.id,
                    owner_name=f"{b.name}屋顶机房",
                    poly=rt_poly,
                    z_min=hinfo["parapet_top_abs_m"] - 0.1,
                    z_max=hinfo["max_abs_elev_m"],
                    is_rooftop=True,
                )
            )

    for obs in site.external_obstacles:
        prisms.append(
            _make_prism(
                owner_id=obs.id,
                owner_name=obs.name,
                poly=obs.footprint,
                z_min=obs.base_abs_m,
                z_max=obs.base_abs_m + obs.height_m,
                is_rooftop=False,
            )
        )

    min_inc_sin = math.sin(math.radians(sun_cfg.min_incidence_deg))

    building_results: List[Dict[str, Any]] = []
    total_windows = 0
    passed_windows = 0
    total_res_floors = 0
    passed_res_floors = 0

    for b in site.buildings:
        vp = bld_vp[b.id]
        south_az = b.current_south_azimuth_deg()
        start_h, end_h, rounded_az, window_desc = get_effective_sunlight_window(south_az)
        start_m = int(round(start_h * 60))
        end_m = int(round(end_h * 60))
        sample_minutes = list(range(start_m, end_m + 1, dt_min))
        T = len(sample_minutes)
        max_win_min = end_m - start_m

        # Precompute sun vector arrays for this building's effective window
        s_vecs = [sun_vector_tst(m / 60.0, region.lat, sun_cfg.declination_deg) for m in sample_minutes]
        sx_arr = np.array([v[0] for v in s_vecs], dtype=np.float64)
        sy_arr = np.array([v[1] for v in s_vecs], dtype=np.float64)
        sz_arr = np.array([v[2] for v in s_vecs], dtype=np.float64)

        win_2d = extract_south_windows_2d(
            b,
            window_width_m=sun_cfg.window_width_m,
            sample_spacing_m=sun_cfg.window_sample_spacing_m,
        )

        start_floor = 2 if vp.is_stilt_ground else 1
        res_floors = list(range(start_floor, b.floors + 1))
        F = len(res_floors)
        pz_list = []
        for fl in res_floors:
            if fl == 1:
                fl_base = vp.indoor_outdoor_diff_m
            else:
                fl_base = vp.indoor_outdoor_diff_m + vp.effective_first_floor_h + (fl - 2) * vp.standard_floor_height_m
            pz_list.append(vp.outdoor_abs_m + fl_base + sun_cfg.window_sill_m)
        pz_arr = np.array(pz_list, dtype=np.float64)

        # Evaluate each 2D window bay across all F floors simultaneously!
        # Store per-(floor_idx, bay_idx) result
        floor_win_grid: List[List[Dict[str, Any]]] = [[] for _ in range(F)]
        bld_blocker_counts: Dict[str, int] = {}

        for w in win_2d:
            nx, ny = w["normal"]
            inc_ok = (sz_arr > 1e-4) & ((sx_arr * nx + sy_arr * ny) >= min_inc_sin)
            pts_to_test = [w["left"], w["mid"], w["right"]] if sun_cfg.full_window_mode else [w["mid"]]

            # blocker_idx[f, t] = index of first prism blocking this window (-1 if unblocked)
            blocker_idx = np.full((F, T), -1, dtype=np.int32)
            for pt_xy in pts_to_test:
                for p_idx, pr in enumerate(prisms):
                    h_mat = _batch_ray_hits_prism(pt_xy[0], pt_xy[1], pz_arr, sx_arr, sy_arr, sz_arr, pr)
                    # Record first blocker where not yet blocked and incidence is valid
                    newly_blocked = h_mat & (blocker_idx == -1)
                    blocker_idx[newly_blocked] = p_idx

            lit_mat = inc_ok[None, :] & (blocker_idx == -1)

            for f_i, fl in enumerate(res_floors):
                lit_row = lit_mat[f_i]
                blk_row = blocker_idx[f_i]

                # Max continuous lit run & total lit
                max_cont = 0
                total_lit = int(np.sum(lit_row)) * dt_min
                best_span: Optional[Tuple[int, int]] = None
                run_start = -1
                for t_i in range(T):
                    if lit_row[t_i]:
                        if run_start < 0:
                            run_start = t_i
                    else:
                        if run_start >= 0:
                            run_min = (t_i - run_start) * dt_min
                            if run_min > max_cont:
                                max_cont = run_min
                                best_span = (sample_minutes[run_start], sample_minutes[t_i - 1])
                            run_start = -1
                if run_start >= 0:
                    run_min = (T - run_start) * dt_min
                    if run_min > max_cont:
                        max_cont = run_min
                        best_span = (sample_minutes[run_start], sample_minutes[-1])

                max_cont = min(max_cont, max_win_min)
                total_lit = min(total_lit, max_win_min)
                is_pass = max_cont >= sun_cfg.required_continuous_min

                # Blocker attribution over valid-incidence blocked minutes
                valid_blk = blk_row[inc_ok & (blk_row >= 0)]
                main_blocker = None
                if valid_blk.size > 0:
                    uniq, cnts = np.unique(valid_blk, return_counts=True)
                    top_p = int(uniq[int(np.argmax(cnts))])
                    main_blocker = prisms[top_p].owner_name
                    for u_id, c_val in zip(uniq, cnts):
                        oname = prisms[int(u_id)].owner_name
                        bld_blocker_counts[oname] = bld_blocker_counts.get(oname, 0) + int(c_val) * dt_min

                span_str = f"{format_hm(best_span[0]/60)}~{format_hm(best_span[1]/60)}" if best_span else "无有效日照"
                floor_win_grid[f_i].append(
                    {
                        "bay_index": w["bay_index"],
                        "mid": [round(w["mid"][0], 3), round(w["mid"][1], 3)],
                        "sill_abs_z": round(float(pz_arr[f_i]), 3),
                        "max_continuous_min": int(max_cont),
                        "total_lit_min": int(total_lit),
                        "pass": bool(is_pass),
                        "best_span": span_str,
                        "main_blocker": main_blocker,
                    }
                )

        floors_data: List[Dict[str, Any]] = []
        bld_pass_win = 0
        bld_total_win = 0
        bld_min_cont = 9999

        for f_i, fl in enumerate(res_floors):
            f_wins = floor_win_grid[f_i]
            f_pass_cnt = sum(1 for w in f_wins if w["pass"])
            f_min = min((w["max_continuous_min"] for w in f_wins), default=0)
            f_all_pass = f_pass_cnt == len(f_wins) and len(f_wins) > 0

            bld_total_win += len(f_wins)
            bld_pass_win += f_pass_cnt
            total_windows += len(f_wins)
            passed_windows += f_pass_cnt
            if f_min < bld_min_cont:
                bld_min_cont = f_min
            total_res_floors += 1
            if f_all_pass:
                passed_res_floors += 1

            floors_data.append(
                {
                    "floor": fl,
                    "sill_abs_z": round(float(pz_arr[f_i]), 3),
                    "min_continuous_min": int(f_min),
                    "pass_windows": f_pass_cnt,
                    "total_windows": len(f_wins),
                    "pass": f_all_pass,
                    "windows": f_wins,
                }
            )

        failing_floors = [f["floor"] for f in floors_data if not f["pass"]]
        top_blockers = sorted(bld_blocker_counts.items(), key=lambda kv: kv[1], reverse=True)[:3]

        building_results.append(
            {
                "id": b.id,
                "name": b.name,
                "floors": b.floors,
                "is_stilt_ground": vp.is_stilt_ground,
                "start_res_floor": start_floor,
                "south_azimuth_deg": round(south_az, 2),
                "rounded_azimuth_deg": rounded_az,
                "effective_window_desc": window_desc,
                "effective_start_h": start_h,
                "effective_end_h": end_h,
                "pass_windows": bld_pass_win,
                "total_windows": bld_total_win,
                "pass_rate_pct": round(100.0 * bld_pass_win / max(1, bld_total_win), 1),
                "min_continuous_min": int(bld_min_cont) if bld_total_win > 0 else 0,
                "failing_floors": failing_floors,
                "pass": len(failing_floors) == 0,
                "top_blockers": [k for k, _ in top_blockers],
                "floor_details": floors_data,
            }
        )

    return {
        "lat": region.lat,
        "declination_deg": sun_cfg.declination_deg,
        "step_minutes": dt_min,
        "required_continuous_min": sun_cfg.required_continuous_min,
        "full_window_mode": sun_cfg.full_window_mode,
        "include_rooftop_shade": sun_cfg.include_rooftop_shade,
        "overall_pass": passed_windows == total_windows and total_windows > 0,
        "passed_windows": passed_windows,
        "total_windows": total_windows,
        "window_pass_rate_pct": round(100.0 * passed_windows / max(1, total_windows), 1),
        "passed_floors": passed_res_floors,
        "total_floors": total_res_floors,
        "buildings": building_results,
    }
