from __future__ import annotations

import math
from collections import defaultdict

import numpy as np

from app.kernel.schema import (
    ComplianceStatus,
    ControlPoint,
    GradeBreakEval,
    RoadCorridor,
    RoadEdge,
    RoadNode,
    RoadTier,
    RuleEngineConfig,
    SubSegmentEval,
)


def _interp_terrain_at_s(edge: RoadEdge, s: float) -> float:
    samples = edge.samples
    if not samples:
        return 0.0
    if s <= samples[0].s:
        return samples[0].z_terrain
    if s >= samples[-1].s:
        return samples[-1].z_terrain
    # Binary search
    lo, hi = 0, len(samples) - 1
    while lo + 1 < hi:
        mid = (lo + hi) // 2
        if samples[mid].s <= s:
            lo = mid
        else:
            hi = mid
    a, b = samples[lo], samples[hi]
    ds = b.s - a.s
    if ds < 1e-6:
        return a.z_terrain
    t = (s - a.s) / ds
    return a.z_terrain + t * (b.z_terrain - a.z_terrain)


def _local_terrain_max_grade(edge: RoadEdge, s0: float, s1: float, window_m: float = 15.0) -> float:
    sub = [p for p in edge.samples if s0 - 1e-3 <= p.s <= s1 + 1e-3]
    if len(sub) < 2:
        z0 = _interp_terrain_at_s(edge, s0)
        z1 = _interp_terrain_at_s(edge, s1)
        return abs(z1 - z0) / max(s1 - s0, 1e-3) * 100.0

    total = sub[-1].s - sub[0].s
    if total < 1e-3:
        return 0.0
    end_g = abs(sub[-1].z_terrain - sub[0].z_terrain) / total * 100.0
    if total <= window_m * 1.1:
        return end_g

    max_g = end_g
    j = 0
    n = len(sub)
    for i in range(n):
        while j < n - 1 and (sub[j].s - sub[i].s) < window_m:
            j += 1
        ds = sub[j].s - sub[i].s
        if ds >= min(window_m * 0.6, total * 0.5):
            g = abs(sub[j].z_terrain - sub[i].z_terrain) / ds * 100.0
            if g > max_g:
                max_g = g
    return max_g


def _integrate_earthwork(
    edge: RoadEdge,
    s0: float,
    s1: float,
    z0: float,
    z1: float,
    side_slope: float,
    wall_thresh_m: float,
) -> tuple[float, float, float, float, float, float]:
    """Integrate trapezoidal road cross-section cut/fill volume and retaining wall metrics."""
    length = s1 - s0
    if length < 1e-3:
        return 0.0, 0.0, 0.0, 0.0, 0.0, 0.0

    # Collect interior terrain sample stations plus exact endpoints
    stations = [s0]
    for p in edge.samples:
        if s0 + 0.05 < p.s < s1 - 0.05:
            stations.append(p.s)
    stations.append(s1)

    w = edge.width_m
    cut_m3 = 0.0
    fill_m3 = 0.0
    max_cut = 0.0
    max_fill = 0.0
    wall_len = 0.0
    wall_area = 0.0

    for a, b in zip(stations, stations[1:]):
        ds = b - a
        if ds < 1e-6:
            continue
        sm = 0.5 * (a + b)
        frac = (sm - s0) / length
        zd = z0 + frac * (z1 - z0)
        zt = _interp_terrain_at_s(edge, sm)
        h = zd - zt  # +fill, -cut
        ah = abs(h)
        area = ah * w + side_slope * (ah * ah)
        if h >= 0.0:
            fill_m3 += area * ds
            if ah > max_fill:
                max_fill = ah
        else:
            cut_m3 += area * ds
            if ah > max_cut:
                max_cut = ah
        if ah > wall_thresh_m:
            wall_len += ds
            wall_area += ah * ds

    return cut_m3, fill_m3, max_cut, max_fill, wall_len, wall_area


def evaluate_slope_physics(
    nodes: list[RoadNode],
    edges: list[RoadEdge],
    corridors: list[RoadCorridor],
    control_points: list[ControlPoint],
    edge_tiers: dict[str, RoadTier],
    rules: RuleEngineConfig,
) -> tuple[list[SubSegmentEval], list[GradeBreakEval]]:
    """Physics Evaluator #1: Multi-tier GB 50352 / fire / comfort / drainage / vertical curve physics."""
    node_cp_map: dict[str, ControlPoint] = {}
    edge_pi_map: dict[str, list[ControlPoint]] = defaultdict(list)

    for cp in control_points:
        if cp.kind == "node" and cp.node_id:
            node_cp_map[cp.node_id] = cp
        elif cp.kind == "edge_pi" and cp.edge_id and cp.station_m is not None:
            edge_pi_map[cp.edge_id].append(cp)

    subsegments: list[SubSegmentEval] = []
    # Map edge_id -> ordered list of SubSegmentEval (in u->v direction)
    edge_subsegs: dict[str, list[SubSegmentEval]] = defaultdict(list)

    for edge in edges:
        tier = edge_tiers.get(edge.id, edge.tier)
        rule = rules.tiers[tier]
        L = edge.length_m

        # Build ordered stations along edge (0 .. L)
        pts_list: list[tuple[float, ControlPoint | None]] = [(0.0, node_cp_map.get(edge.u))]
        for pi in sorted(edge_pi_map.get(edge.id, []), key=lambda c: c.station_m or 0.0):
            s_val = float(pi.station_m or 0.0)
            if 1.0 < s_val < L - 1.0:
                pts_list.append((s_val, pi))
        pts_list.append((L, node_cp_map.get(edge.v)))

        # Deduplicate ultra-close stations (< 0.5m)
        cleaned: list[tuple[float, ControlPoint | None]] = [pts_list[0]]
        for s_val, cp_obj in pts_list[1:]:
            if s_val - cleaned[-1][0] < 0.5:
                if cp_obj is not None and cleaned[-1][1] is None:
                    cleaned[-1] = (s_val, cp_obj)
            else:
                cleaned.append((s_val, cp_obj))

        for sub_idx, ((s0, cp0), (s1, cp1)) in enumerate(zip(cleaned, cleaned[1:])):
            dl = s1 - s0
            if dl < 0.2:
                continue
            sid = f"{edge.id}_S{sub_idx + 1}"
            loc_terr_g = _local_terrain_max_grade(edge, s0, s1)

            if cp0 is not None and cp1 is not None:
                z0 = float(cp0.design_z)
                z1 = float(cp1.design_z)
                signed_g = (z1 - z0) / dl * 100.0
                abs_g = abs(signed_g)

                reasons: list[str] = []
                status: ComplianceStatus = "ok"

                if abs_g > rule.extreme_grade_pct + 1e-4:
                    status = "extreme"
                    reasons.append(f"超极限纵坡 {abs_g:.2f}% > {rule.extreme_grade_pct:.1f}%")
                elif abs_g > rule.max_grade_pct + 1e-4:
                    status = "over_limit"
                    reasons.append(f"超规范最大纵坡 {abs_g:.2f}% > {rule.max_grade_pct:.1f}%")
                elif abs_g < rule.min_grade_pct - 1e-4:
                    status = "drainage_warn"
                    reasons.append(f"低于最小排水纵坡 {abs_g:.2f}% < {rule.min_grade_pct:.1f}%")
                elif abs_g > rule.comfort_grade_pct + 1e-4:
                    status = "comfort_warn"
                    reasons.append(f"超校园舒适坡度 {abs_g:.2f}% > {rule.comfort_grade_pct:.1f}%")

                # Check single-segment steep length rule
                if abs_g >= rule.max_grade_pct - 0.1 and dl > rule.max_steep_length_m:
                    if status in ("ok", "comfort_warn"):
                        status = "over_limit"
                    reasons.append(f"陡坡坡长超限 {dl:.0f}m > {rule.max_steep_length_m:.0f}m")
                elif abs_g > rule.max_grade_pct and dl > rule.extreme_length_m:
                    status = "extreme"
                    reasons.append(f"极限坡长超限 {dl:.0f}m > {rule.extreme_length_m:.0f}m")

                cut_m3, fill_m3, max_cut, max_fill, wall_len, wall_area = _integrate_earthwork(
                    edge,
                    s0,
                    s1,
                    z0,
                    z1,
                    side_slope=rules.side_slope_ratio,
                    wall_thresh_m=rules.retaining_wall_threshold_m,
                )

                # Flow direction: high -> low
                if signed_g < -0.05:
                    flow_dir = 1  # z0 > z1 => flows u -> v
                elif signed_g > 0.05:
                    flow_dir = -1  # z1 > z0 => flows v -> u
                else:
                    flow_dir = 0

                fire_pass = abs_g <= rules.fire_max_grade_pct + 1e-4
                wheelchair_pass = abs_g <= rules.wheelchair_max_grade_pct + 1e-4
                # Minetti-inspired climb energy multiplier (1.0 at flat, grows smoothly with slope)
                climb_energy = round(1.0 + 0.14 * abs_g + 0.018 * (abs_g ** 2), 2)

                ev = SubSegmentEval(
                    id=sid,
                    edge_id=edge.id,
                    corridor_id=edge.corridor_id,
                    tier=tier,
                    mode="designed",
                    start_cp_id=cp0.id,
                    end_cp_id=cp1.id,
                    s_start=round(s0, 2),
                    s_end=round(s1, 2),
                    length_m=round(dl, 2),
                    z_start=round(z0, 3),
                    z_end=round(z1, 3),
                    signed_grade_pct=round(signed_g, 2),
                    abs_grade_pct=round(abs_g, 2),
                    terrain_max_local_grade_pct=round(loc_terr_g, 2),
                    status=status,
                    reasons=reasons,
                    cut_m3=round(cut_m3, 1),
                    fill_m3=round(fill_m3, 1),
                    max_cut_m=round(max_cut, 2),
                    max_fill_m=round(max_fill, 2),
                    retaining_wall_len_m=round(wall_len, 1),
                    retaining_wall_area_m2=round(wall_area, 1),
                    flow_dir=flow_dir,
                    fire_pass=fire_pass,
                    wheelchair_pass=wheelchair_pass,
                    climb_energy_index=climb_energy,
                )
            else:
                # Strictly unmarked terrain-following segment!
                zt0 = _interp_terrain_at_s(edge, s0)
                zt1 = _interp_terrain_at_s(edge, s1)
                signed_g = (zt1 - zt0) / dl * 100.0
                abs_g = abs(signed_g)
                reasons = []
                if loc_terr_g > rule.max_grade_pct:
                    reasons.append(f"原地形局部陡坎 {loc_terr_g:.1f}%（待人工/智能补点整坡）")

                if signed_g < -0.05:
                    flow_dir = 1
                elif signed_g > 0.05:
                    flow_dir = -1
                else:
                    flow_dir = 0

                eff_g = max(abs_g, loc_terr_g)
                ev = SubSegmentEval(
                    id=sid,
                    edge_id=edge.id,
                    corridor_id=edge.corridor_id,
                    tier=tier,
                    mode="terrain_only",
                    start_cp_id=cp0.id if cp0 else None,
                    end_cp_id=cp1.id if cp1 else None,
                    s_start=round(s0, 2),
                    s_end=round(s1, 2),
                    length_m=round(dl, 2),
                    z_start=round(zt0, 3),
                    z_end=round(zt1, 3),
                    signed_grade_pct=round(signed_g, 2),
                    abs_grade_pct=round(abs_g, 2),
                    terrain_max_local_grade_pct=round(loc_terr_g, 2),
                    status="terrain_only",
                    reasons=reasons,
                    flow_dir=flow_dir,
                    fire_pass=(eff_g <= rules.fire_max_grade_pct + 1e-4),
                    wheelchair_pass=(eff_g <= rules.wheelchair_max_grade_pct + 1e-4),
                    climb_energy_index=round(1.0 + 0.14 * eff_g + 0.018 * (eff_g ** 2), 2),
                )

            subsegments.append(ev)
            edge_subsegs[edge.id].append(ev)

    # Corridor-level continuous steep-slope length check & vertical grade-break (变坡差 Δi) check
    cp_map = {cp.id: cp for cp in control_points}
    grade_breaks: list[GradeBreakEval] = []
    seen_gb_keys: set[tuple[str, str]] = set()

    for corr in corridors:
        # Flatten ordered subsegments along corridor direction
        ordered_subs: list[tuple[SubSegmentEval, int]] = []
        for eid, edir in zip(corr.edge_ids, corr.edge_directions):
            subs = edge_subsegs.get(eid, [])
            if edir == 1:
                ordered_subs.extend((s, 1) for s in subs)
            else:
                ordered_subs.extend((s, -1) for s in reversed(subs))

        # 1. Continuous steep-slope length across adjacent same-sign designed subsegments
        run_len = 0.0
        run_sign = 0
        run_subs: list[SubSegmentEval] = []

        def flush_run() -> None:
            if not run_subs:
                return
            tier_ref = run_subs[0].tier
            lim_len = rules.tiers[tier_ref].max_steep_length_m
            if run_len > lim_len and len(run_subs) > 1:
                for rs in run_subs:
                    msg = f"连续同向陡坡累计 {run_len:.0f}m > {lim_len:.0f}m"
                    if msg not in rs.reasons:
                        rs.reasons.append(msg)
                    if rs.status in ("ok", "comfort_warn"):
                        rs.status = "over_limit"

        for sub, sdir in ordered_subs:
            rule = rules.tiers[sub.tier]
            g_dir = sub.signed_grade_pct * sdir
            if sub.mode == "designed" and abs(g_dir) >= rule.max_grade_pct - 0.2:
                sgn = 1 if g_dir >= 0 else -1
                if sgn == run_sign:
                    run_len += sub.length_m
                    run_subs.append(sub)
                else:
                    flush_run()
                    run_sign = sgn
                    run_len = sub.length_m
                    run_subs = [sub]
            else:
                flush_run()
                run_sign = 0
                run_len = 0.0
                run_subs = []
        flush_run()

        # 2. Adjacent grade break delta |i2 - i1| at shared control points
        for (s_prev, d_prev), (s_next, d_next) in zip(ordered_subs, ordered_subs[1:]):
            if s_prev.mode != "designed" or s_next.mode != "designed":
                continue
            shared_cp_id = s_prev.end_cp_id if d_prev == 1 else s_prev.start_cp_id
            next_start_cp = s_next.start_cp_id if d_next == 1 else s_next.end_cp_id
            if not shared_cp_id or shared_cp_id != next_start_cp:
                continue
            if (corr.id, shared_cp_id) in seen_gb_keys:
                continue
            seen_gb_keys.add((corr.id, shared_cp_id))

            cp = cp_map.get(shared_cp_id)
            if cp is None:
                continue

            i1 = s_prev.signed_grade_pct * d_prev
            i2 = s_next.signed_grade_pct * d_next
            delta = abs(i2 - i1)
            # Crest (凸型): i1 > i2; Sag (凹型): i1 < i2
            if delta < 0.2:
                ctype = "straight"
            elif i1 > i2:
                ctype = "crest"
            else:
                ctype = "sag"

            rule = rules.tiers[s_prev.tier]
            warn = delta >= rule.max_grade_delta_pct
            # Suggested minimum vertical curve radius (CJJ 37 campus speed ~20-30 km/h: crest>=400m, sag>=250m)
            rec_r = 400.0 if ctype == "crest" else (250.0 if ctype == "sag" else 0.0)

            grade_breaks.append(
                GradeBreakEval(
                    cp_id=cp.id,
                    corridor_id=corr.id,
                    x=cp.x,
                    y=cp.y,
                    z=cp.design_z,
                    grade_in_pct=round(i1, 2),
                    grade_out_pct=round(i2, 2),
                    delta_grade_pct=round(delta, 2),
                    curve_type=ctype,
                    warn=warn,
                    recommended_radius_m=rec_r,
                )
            )

    return subsegments, grade_breaks
