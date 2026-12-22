from __future__ import annotations

from collections import defaultdict

from app.kernel.schema import (
    GeotechReport,
    PadTieEval,
    RoadEdge,
    RuleEngineConfig,
    SitePadElevation,
    SubSegmentEval,
)


def _interp_edge_xy_at_s(edge: RoadEdge, s: float) -> tuple[float, float]:
    samples = edge.samples
    if not samples:
        return edge.points[0][0], edge.points[0][1]
    if s <= samples[0].s:
        return samples[0].x, samples[0].y
    if s >= samples[-1].s:
        return samples[-1].x, samples[-1].y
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
        return a.x, a.y
    t = (s - a.s) / ds
    return a.x + t * (b.x - a.x), a.y + t * (b.y - a.y)


def evaluate_geotech_physics(
    edges: list[RoadEdge],
    subsegments: list[SubSegmentEval],
    site_pads: list[SitePadElevation],
    rules: RuleEngineConfig,
) -> GeotechReport:
    """Physics Evaluator #3: Earthwork volume balance, retaining wall risks, and 133 site-pad cliffs."""
    edge_map = {e.id: e for e in edges}
    edge_subs: dict[str, list[SubSegmentEval]] = defaultdict(list)

    total_cut = 0.0
    total_fill = 0.0
    max_cut = 0.0
    max_fill = 0.0
    wall_len = 0.0
    wall_area = 0.0

    for sub in subsegments:
        edge_subs[sub.edge_id].append(sub)
        if sub.mode == "designed":
            total_cut += sub.cut_m3
            total_fill += sub.fill_m3
            if sub.max_cut_m > max_cut:
                max_cut = sub.max_cut_m
            if sub.max_fill_m > max_fill:
                max_fill = sub.max_fill_m
            wall_len += sub.retaining_wall_len_m
            wall_area += sub.retaining_wall_area_m2

    max_cf = max(total_cut, total_fill)
    min_cf = min(total_cut, total_fill)
    balance_ratio = (min_cf / max_cf) if max_cf > 1e-3 else 1.0

    # Couple roads with nearby off-road campus building/terrace DM-标高 pads
    pad_ties: list[PadTieEval] = []
    cliff_count = 0

    for pad in site_pads:
        if (
            pad.nearest_edge_id is None
            or pad.nearest_station_m is None
            or pad.dist_to_road_m is None
            or pad.dist_to_road_m > rules.pad_tie_radius_m
        ):
            continue
        edge = edge_map.get(pad.nearest_edge_id)
        if edge is None:
            continue

        # Find the subsegment covering nearest_station_m
        s_val = pad.nearest_station_m
        matched_sub: SubSegmentEval | None = None
        for sub in edge_subs.get(edge.id, []):
            if sub.s_start - 0.1 <= s_val <= sub.s_end + 0.1:
                matched_sub = sub
                break
        if matched_sub is None or matched_sub.mode != "designed":
            continue

        frac = (s_val - matched_sub.s_start) / max(matched_sub.length_m, 1e-3)
        frac = max(0.0, min(1.0, frac))
        road_z = matched_sub.z_start + frac * (matched_sub.z_end - matched_sub.z_start)
        rx, ry = _interp_edge_xy_at_s(edge, s_val)
        delta_z = pad.design_z - road_z
        # Clear horizontal setback outside half road width (min 2.5m)
        clear_dist = max(2.5, pad.dist_to_road_m - edge.width_m * 0.5)
        implied_ramp = abs(delta_z) / clear_dist * 100.0
        cliff_warn = (abs(delta_z) > rules.pad_cliff_threshold_m) or (
            implied_ramp > rules.pad_ramp_max_pct and abs(delta_z) > 0.8
        )
        if cliff_warn:
            cliff_count += 1

        pad_ties.append(
            PadTieEval(
                pad_id=pad.id,
                edge_id=edge.id,
                station_m=round(s_val, 2),
                pad_x=pad.x,
                pad_y=pad.y,
                pad_z=pad.design_z,
                road_x=round(rx, 2),
                road_y=round(ry, 2),
                road_z=round(road_z, 3),
                dist_m=round(pad.dist_to_road_m, 2),
                delta_z_m=round(delta_z, 2),
                implied_ramp_pct=round(implied_ramp, 1),
                cliff_warn=cliff_warn,
            )
        )

    pad_ties.sort(key=lambda t: (-int(t.cliff_warn), -abs(t.delta_z_m)))

    return GeotechReport(
        total_cut_m3=round(total_cut, 1),
        total_fill_m3=round(total_fill, 1),
        net_earthwork_m3=round(total_fill - total_cut, 1),
        balance_ratio=round(balance_ratio, 3),
        max_cut_m=round(max_cut, 2),
        max_fill_m=round(max_fill, 2),
        retaining_wall_length_m=round(wall_len, 1),
        retaining_wall_area_m2=round(wall_area, 1),
        pad_ties=pad_ties,
        cliff_warning_count=cliff_count,
    )
