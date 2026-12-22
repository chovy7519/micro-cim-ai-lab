from __future__ import annotations

import math
from collections import defaultdict

import numpy as np

from app.kernel.evaluator import evaluate_all_physics
from app.kernel.schema import (
    AutoPIResponse,
    ControlPoint,
    FullPhysicsEvaluation,
    PrescriptionItem,
    RoadCorridor,
    RoadEdge,
    RoadNode,
    RoadTier,
    RuleEngineConfig,
    SitePadElevation,
)


def _scalar_risk_energy(ev: FullPhysicsEvaluation) -> float:
    """Unified scalar physical loss used to rank node leverage & surgical prescriptions."""
    s = ev.summary
    # Heavy penalty on violations, drainage traps, retaining walls, and earthwork volume
    violation_cost = (
        s.extreme_count * 400.0
        + s.over_limit_count * 220.0
        + s.drainage_warn_count * 90.0
        + s.comfort_warn_count * 25.0
        + s.ponding_trap_count * 140.0
        + s.cliff_warning_count * 20.0
    )
    earth_cost = (s.total_cut_m3 + s.total_fill_m3) / 1000.0 * 4.5
    wall_cost = s.retaining_wall_length_m * 0.4
    return violation_cost + earth_cost + wall_cost


def generate_prescriptions(
    nodes: list[RoadNode],
    edges: list[RoadEdge],
    corridors: list[RoadCorridor],
    control_points: list[ControlPoint],
    site_pads: list[SitePadElevation],
    edge_tiers: dict[str, RoadTier],
    rules: RuleEngineConfig,
    current_eval: FullPhysicsEvaluation,
    top_k: int = 5,
) -> list[PrescriptionItem]:
    """Gradient-leverage diagnostic engine: finds highest-impact 1-click surgical fixes."""
    base_energy = _scalar_risk_energy(current_eval)
    cp_index = {cp.id: i for i, cp in enumerate(control_points)}

    # Collect CPs adjacent to any issue (violation, comfort warn, drainage warn, high cut/fill, ponding trap)
    candidate_cp_ids: set[str] = set()
    cp_edge_map: dict[str, list[str]] = defaultdict(list)

    for sub in current_eval.subsegments:
        if sub.mode != "designed":
            continue
        if sub.start_cp_id:
            cp_edge_map[sub.start_cp_id].append(sub.corridor_id)
        if sub.end_cp_id:
            cp_edge_map[sub.end_cp_id].append(sub.corridor_id)
        has_issue = (
            sub.status != "ok"
            or sub.max_cut_m > rules.retaining_wall_threshold_m
            or sub.max_fill_m > rules.retaining_wall_threshold_m
        )
        if has_issue:
            if sub.start_cp_id:
                candidate_cp_ids.add(sub.start_cp_id)
            if sub.end_cp_id:
                candidate_cp_ids.add(sub.end_cp_id)

    for trap in current_eval.hydrology.ponding_traps:
        if trap.cp_id:
            candidate_cp_ids.add(trap.cp_id)

    prescriptions: list[PrescriptionItem] = []

    # 1D local coordinate line-search on each unlocked high-priority candidate node
    for cp_id in candidate_cp_ids:
        idx = cp_index.get(cp_id)
        if idx is None:
            continue
        cp = control_points[idx]
        if cp.locked:
            continue

        best_z = cp.design_z
        best_energy = base_energy
        best_eval = current_eval

        # Search discrete realistic vertical nudges (-3.0m .. +3.0m) plus terrain snap
        offsets = [-2.5, -1.5, -0.8, -0.4, 0.4, 0.8, 1.5, 2.5]
        test_zs = [round(cp.design_z + dz, 2) for dz in offsets]
        if abs(cp.terrain_z - cp.design_z) > 0.35:
            test_zs.append(round(cp.terrain_z, 2))

        for tz in test_zs:
            trial_cps = [c.model_copy() for c in control_points]
            trial_cps[idx].design_z = tz
            ev = evaluate_all_physics(
                nodes=nodes,
                edges=edges,
                corridors=corridors,
                control_points=trial_cps,
                site_pads=site_pads,
                edge_tiers=edge_tiers,
                rules=rules,
                include_prescriptions=False,
            )
            e_val = _scalar_risk_energy(ev)
            if e_val < best_energy - 2.0:
                best_energy = e_val
                best_z = tz
                best_eval = ev

        gain = base_energy - best_energy
        if gain > 5.0 and abs(best_z - cp.design_z) >= 0.15:
            dz = best_z - cp.design_z
            verb = "抬升" if dz > 0 else "下调"
            impacts: list[str] = []

            d_over = (
                (current_eval.summary.over_limit_count + current_eval.summary.extreme_count)
                - (best_eval.summary.over_limit_count + best_eval.summary.extreme_count)
            )
            d_drain = current_eval.summary.drainage_warn_count - best_eval.summary.drainage_warn_count
            d_trap = current_eval.summary.ponding_trap_count - best_eval.summary.ponding_trap_count
            d_comf = current_eval.summary.comfort_warn_count - best_eval.summary.comfort_warn_count
            d_earth = (
                (current_eval.summary.total_cut_m3 + current_eval.summary.total_fill_m3)
                - (best_eval.summary.total_cut_m3 + best_eval.summary.total_fill_m3)
            )

            if d_over > 0:
                impacts.append(f"消除 {d_over} 处超限坡段")
            if d_trap > 0:
                impacts.append(f"消除 {d_trap} 处凹点积水陷阱")
            if d_drain > 0:
                impacts.append(f"修复 {d_drain} 处排水平坡风险")
            if d_comf > 0:
                impacts.append(f"改善 {d_comf} 处偏陡舒适段")
            if d_earth > 200:
                impacts.append(f"减少土方约 {d_earth:,.0f} m³")
            elif d_earth < -300:
                impacts.append(f"土方微增 {abs(d_earth):,.0f} m³")

            if not impacts:
                impacts.append(f"综合风险势能下降 {gain:.0f}")

            patched = [c.model_copy() for c in control_points]
            patched[idx].design_z = best_z
            patched[idx].source = "optimized"

            corr_id = cp_edge_map[cp_id][0] if cp_edge_map.get(cp_id) else None
            prescriptions.append(
                PrescriptionItem(
                    id=f"RX_{cp.id}",
                    title=f"{verb}控制点 {cp.label or cp.id} {abs(dz):.2f}m（{cp.design_z:.2f} → {best_z:.2f}m）",
                    target_cp_id=cp.id,
                    target_node_id=cp.node_id,
                    target_corridor_id=corr_id,
                    kind="drainage_fix" if (d_trap > 0 or d_drain > 0) else "node_adjust",
                    current_z=round(cp.design_z, 3),
                    suggested_z=round(best_z, 3),
                    delta_z=round(dz, 3),
                    impact_summary="，".join(impacts),
                    leverage_score=round(gain, 1),
                    patch_control_points=patched,
                )
            )

    # Also suggest Mountain Auto-PI seeding for the steepest unmarked terrain corridor!
    steep_unmarked_by_corr: dict[str, tuple[float, float]] = {}
    for sub in current_eval.subsegments:
        if sub.mode == "terrain_only" and sub.terrain_max_local_grade_pct > 8.0:
            prev = steep_unmarked_by_corr.get(sub.corridor_id)
            if prev is None or sub.terrain_max_local_grade_pct > prev[0]:
                steep_unmarked_by_corr[sub.corridor_id] = (
                    sub.terrain_max_local_grade_pct,
                    sub.length_m,
                )

    corr_map = {c.id: c for c in corridors}
    for cid, (max_tg, seg_len) in sorted(
        steep_unmarked_by_corr.items(), key=lambda kv: -kv[1][0]
    )[:2]:
        corr = corr_map.get(cid)
        if corr is None:
            continue
        prescriptions.append(
            PrescriptionItem(
                id=f"RX_AUTOPI_{cid}",
                title=f"对未标山地路线 {corr.name} 执行自适应智能分坡",
                target_corridor_id=cid,
                kind="auto_pi_seed",
                impact_summary=f"该路线原地形局部陡坎高达 {max_tg:.1f}%，一键按山脊/谷底曲率布设最优变坡点并拉顺纵坡",
                leverage_score=round(max_tg * 4.0, 1),
            )
        )

    prescriptions.sort(key=lambda p: -p.leverage_score)
    return prescriptions[:top_k]


def _rdp_indices(xs: np.ndarray, ys: np.ndarray, eps: float) -> list[int]:
    """Ramer-Douglas-Peucker inflection detector on a 1D elevation profile (s, z_terrain)."""
    n = len(xs)
    if n <= 2:
        return [0, n - 1]
    x0, y0 = xs[0], ys[0]
    x1, y1 = xs[-1], ys[-1]
    dx = x1 - x0
    dy = y1 - y0
    denom = math.hypot(dx, dy)
    if denom < 1e-9:
        dists = np.abs(ys - y0)
    else:
        dists = np.abs(dy * (xs - x0) - dx * (ys - y0)) / denom

    max_idx = int(np.argmax(dists))
    if dists[max_idx] > eps:
        left = _rdp_indices(xs[: max_idx + 1], ys[: max_idx + 1], eps)
        right = _rdp_indices(xs[max_idx:], ys[max_idx:], eps)
        return left[:-1] + [r + max_idx for r in right]
    return [0, n - 1]


def auto_seed_mountain_corridor(
    corridor_id: str,
    nodes: list[RoadNode],
    edges: list[RoadEdge],
    corridors: list[RoadCorridor],
    control_points: list[ControlPoint],
    site_pads: list[SitePadElevation],
    edge_tiers: dict[str, RoadTier],
    rules: RuleEngineConfig,
    target_max_grade_pct: float = 6.0,
    max_new_points: int = 8,
) -> AutoPIResponse:
    """Smart Terrain-Adaptive Break-Point Seeding (Auto-PI) + Switchback Lengthening Advisor.

    1. Seeds any unmarked topology nodes on the selected corridor with terrain elevation.
    2. Detects high-curvature terrain ridge/valley inflections along long steep edges using RDP
       and inserts vertical break points (edge_pi).
    3. Runs the convex QP vertical optimizer over the corridor so all newly seeded PIs obey
       target_max_grade_pct while hugging the natural mountain terrain.
    4. If end-to-end locked relief physically exceeds target_max_grade_pct, computes the exact
       horizontal switchback lengthening ΔL needed!
    """
    from app.kernel.solver import optimize_vertical_alignment
    from app.kernel.schema import OptimizeRequest

    corr = next((c for c in corridors if c.id == corridor_id), None)
    if corr is None:
        raise ValueError(f"未找到路线 {corridor_id}")

    node_map = {n.id: n for n in nodes}
    edge_map = {e.id: e for e in edges}

    updated_cps = [c.model_copy() for c in control_points]
    existing_node_cps = {c.node_id for c in updated_cps if c.kind == "node" and c.node_id}
    existing_edge_pis: dict[str, list[float]] = defaultdict(list)
    for c in updated_cps:
        if c.kind == "edge_pi" and c.edge_id and c.station_m is not None:
            existing_edge_pis[c.edge_id].append(c.station_m)

    added_count = 0

    # 1. Seed unmarked topology nodes along the corridor
    for nid in corr.node_ids:
        if nid not in existing_node_cps and nid in node_map:
            nd = node_map[nid]
            updated_cps.append(
                ControlPoint(
                    id=f"CP_{nid}",
                    kind="node",
                    node_id=nid,
                    x=nd.x,
                    y=nd.y,
                    terrain_z=nd.terrain_z,
                    design_z=round(nd.terrain_z, 3),
                    orig_design_z=None,
                    source="auto_pi",
                    locked=nd.is_municipal_gate,
                    label=nd.gate_label or f"{nid}(智能补点)",
                )
            )
            existing_node_cps.add(nid)
            added_count += 1

    # 2. Detect mountain inflection points along edges with high vertical curvature
    pi_budget = max(0, max_new_points)
    for eid in corr.edge_ids:
        if pi_budget <= 0:
            break
        edge = edge_map[eid]
        if edge.length_m < 45.0 or len(edge.samples) < 6:
            continue
        xs = np.array([p.s for p in edge.samples], dtype=np.float64)
        # Scale z by 6x so vertical undulations of >1.2m stand out clearly in RDP
        zs = np.array([p.z_terrain for p in edge.samples], dtype=np.float64)
        # Try eps=1.5m vertical deviation threshold
        idxs = _rdp_indices(xs, zs * 6.0, eps=1.5 * 6.0)
        interior = [i for i in idxs if 0 < i < len(edge.samples) - 1]
        for si in interior:
            if pi_budget <= 0:
                break
            samp = edge.samples[si]
            if samp.s < 18.0 or samp.s > edge.length_m - 18.0:
                continue
            if any(abs(samp.s - ex_s) < 20.0 for ex_s in existing_edge_pis[eid]):
                continue
            cp_id = f"CP_{eid}_AUTO_{len(existing_edge_pis[eid]) + 1}"
            updated_cps.append(
                ControlPoint(
                    id=cp_id,
                    kind="edge_pi",
                    edge_id=eid,
                    station_m=round(samp.s, 2),
                    x=samp.x,
                    y=samp.y,
                    terrain_z=samp.z_terrain,
                    design_z=round(samp.z_terrain, 3),
                    orig_design_z=None,
                    source="auto_pi",
                    locked=False,
                    label=f"{eid} 智能变坡点",
                )
            )
            existing_edge_pis[eid].append(samp.s)
            added_count += 1
            pi_budget -= 1

    # 3. Optimize the corridor elevations smoothly using custom tier cap = target_max_grade_pct
    tuned_rules = rules.model_copy(deep=True)
    for t_cfg in tuned_rules.tiers.values():
        t_cfg.max_grade_pct = min(t_cfg.max_grade_pct, target_max_grade_pct)

    opt_req = OptimizeRequest(
        control_points=updated_cps,
        edge_tiers=edge_tiers,
        rules=tuned_rules,
        scope="corridor",
        corridor_id=corridor_id,
        preset="custom",
        w_earthwork=2.2,
        w_keep_design=0.6,
        w_smoothness=1.5,
        w_site_tie=0.3,
        enforce_max_grade=True,
        enforce_min_grade=True,
    )
    opt_res = optimize_vertical_alignment(
        nodes=nodes,
        edges=edges,
        corridors=corridors,
        site_pads=site_pads,
        req=opt_req,
    )

    # Re-evaluate against original project rules for clean UI reporting
    final_eval = evaluate_all_physics(
        nodes=nodes,
        edges=edges,
        corridors=corridors,
        control_points=opt_res.control_points,
        site_pads=site_pads,
        edge_tiers=edge_tiers,
        rules=rules,
        include_prescriptions=True,
    )

    extra_switchback_m = sum(b.required_lengthening_m for b in opt_res.bottlenecks)
    msg = (
        f"已在 {corr.name} 智能布设 {added_count} 个变坡/节点并完成纵坡寻优（目标 ≤ {target_max_grade_pct:.1f}%）。"
    )
    if extra_switchback_m > 1.0:
        msg += f" 注意：受锁定端点高差限制，如需完全压低坡度，建议局部平面展线增加约 {extra_switchback_m:.1f} m。"

    return AutoPIResponse(
        success=True,
        message=msg,
        added_count=added_count,
        required_switchback_extra_m=round(extra_switchback_m, 1),
        control_points=opt_res.control_points,
        evaluation=final_eval,
    )
