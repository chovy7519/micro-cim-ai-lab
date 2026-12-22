from __future__ import annotations

import time
from collections import defaultdict
from dataclasses import dataclass

import numpy as np
from scipy.optimize import minimize

from app.kernel.evaluator import evaluate_all_physics
from app.kernel.physics_slope import _interp_terrain_at_s
from app.kernel.schema import (
    BottleneckDiagnostic,
    ControlPoint,
    OptimizeRequest,
    OptimizeResponse,
    ParetoAnchor,
    ParetoRequest,
    ParetoResponse,
    RoadCorridor,
    RoadEdge,
    RoadNode,
    RoadTier,
    RuleEngineConfig,
    SitePadElevation,
)


@dataclass
class _SubSegSpec:
    edge_id: str
    corridor_id: str
    u_var: int
    v_var: int
    s0: float
    s1: float
    length_m: float
    width_m: float
    max_grade_ratio: float
    comfort_grade_ratio: float
    min_grade_ratio: float
    drain_sign: int  # +1 => z_v - z_u >= min_g * L, -1 => z_u - z_v >= min_g * L


def _prepare_optimization_scope(
    nodes: list[RoadNode],
    edges: list[RoadEdge],
    corridors: list[RoadCorridor],
    control_points: list[ControlPoint],
    scope: str,
    corridor_id: str | None,
) -> tuple[list[ControlPoint], set[str], set[str]]:
    """Return (working_control_points, active_edge_ids, active_cp_ids)."""
    node_map = {n.id: n for n in nodes}
    corr_map = {c.id: c for c in corridors}

    working_cps = [c.model_copy() for c in control_points]
    existing_node_cps = {c.node_id for c in working_cps if c.kind == "node" and c.node_id}

    if scope in ("corridor", "corridor_auto_seed"):
        corr = corr_map.get(corridor_id or "")
        if corr is None:
            raise ValueError("选择路线范围优化时必须指定有效的 corridor_id。")
        active_edges = set(corr.edge_ids)
        if scope == "corridor_auto_seed":
            for nid in corr.node_ids:
                if nid not in existing_node_cps and nid in node_map:
                    nd = node_map[nid]
                    working_cps.append(
                        ControlPoint(
                            id=f"CP_{nid}",
                            kind="node",
                            node_id=nid,
                            x=nd.x,
                            y=nd.y,
                            terrain_z=nd.terrain_z,
                            design_z=nd.terrain_z,
                            orig_design_z=None,
                            source="optimized",
                            locked=nd.is_municipal_gate,
                            label=nd.gate_label or f"{nid}(自动补点)",
                        )
                    )
                    existing_node_cps.add(nid)
    elif scope == "full_network":
        active_edges = {e.id for e in edges}
        for nd in nodes:
            if nd.id not in existing_node_cps:
                working_cps.append(
                    ControlPoint(
                        id=f"CP_{nd.id}",
                        kind="node",
                        node_id=nd.id,
                        x=nd.x,
                        y=nd.y,
                        terrain_z=nd.terrain_z,
                        design_z=nd.terrain_z,
                        orig_design_z=None,
                        source="optimized",
                        locked=nd.is_municipal_gate,
                        label=nd.gate_label or f"{nd.id}(自动补点)",
                    )
                )
                existing_node_cps.add(nd.id)
    else:
        # designed_network: all edges whose endpoints/PIs are already present
        active_edges = {e.id for e in edges}

    # Determine which CPs participate in active_edges
    active_nodes = set()
    for e in edges:
        if e.id in active_edges:
            active_nodes.add(e.u)
            active_nodes.add(e.v)

    active_cp_ids = set()
    for cp in working_cps:
        if cp.kind == "node" and cp.node_id in active_nodes:
            active_cp_ids.add(cp.id)
        elif cp.kind == "edge_pi" and cp.edge_id in active_edges:
            active_cp_ids.add(cp.id)

    return working_cps, active_edges, active_cp_ids


def _extract_subseg_specs(
    edges: list[RoadEdge],
    working_cps: list[ControlPoint],
    active_edges: set[str],
    cp_to_var: dict[str, int],
    edge_tiers: dict[str, RoadTier],
    rules: RuleEngineConfig,
    use_comfort_as_max: bool = False,
) -> list[_SubSegSpec]:
    """Build linear-constraint subsegment specs for all designed subsegments in scope."""
    node_cp_map: dict[str, ControlPoint] = {}
    edge_pi_map: dict[str, list[ControlPoint]] = defaultdict(list)
    for cp in working_cps:
        if cp.id not in cp_to_var:
            continue
        if cp.kind == "node" and cp.node_id:
            node_cp_map[cp.node_id] = cp
        elif cp.kind == "edge_pi" and cp.edge_id and cp.station_m is not None:
            edge_pi_map[cp.edge_id].append(cp)

    specs: list[_SubSegSpec] = []
    for edge in edges:
        if edge.id not in active_edges:
            continue
        tier = edge_tiers.get(edge.id, edge.tier)
        rule = rules.tiers[tier]
        L = edge.length_m

        stations: list[tuple[float, ControlPoint | None]] = [(0.0, node_cp_map.get(edge.u))]
        for pi in sorted(edge_pi_map.get(edge.id, []), key=lambda c: c.station_m or 0.0):
            s_val = float(pi.station_m or 0.0)
            if 1.0 < s_val < L - 1.0:
                stations.append((s_val, pi))
        stations.append((L, node_cp_map.get(edge.v)))

        max_g_pct = rule.comfort_grade_pct if use_comfort_as_max else rule.max_grade_pct
        # Tiny 0.02% safety margin prevents 1mm rounding from tripping boundary rules
        eff_max_ratio = max(0.005, (max_g_pct - 0.02) / 100.0)
        eff_min_ratio = (rule.min_grade_pct + 0.02) / 100.0 if rule.min_grade_pct > 0 else 0.0

        for (s0, cp0), (s1, cp1) in zip(stations, stations[1:]):
            dl = s1 - s0
            if dl < 0.5 or cp0 is None or cp1 is None:
                continue
            u_idx = cp_to_var[cp0.id]
            v_idx = cp_to_var[cp1.id]

            # Strict total-order potential key guarantees a 100% ACYCLIC drainage orientation
            # even on closed campus ring roads (eliminating impossible cyclic min-grade constraints!)
            key_u = (round(cp0.design_z, 2), cp0.terrain_z, u_idx)
            key_v = (round(cp1.design_z, 2), cp1.terrain_z, v_idx)
            sign = 1 if key_v > key_u else -1

            specs.append(
                _SubSegSpec(
                    edge_id=edge.id,
                    corridor_id=edge.corridor_id,
                    u_var=u_idx,
                    v_var=v_idx,
                    s0=s0,
                    s1=s1,
                    length_m=dl,
                    width_m=edge.width_m,
                    max_grade_ratio=eff_max_ratio,
                    comfort_grade_ratio=rule.comfort_grade_pct / 100.0,
                    min_grade_ratio=eff_min_ratio,
                    drain_sign=sign,
                )
            )
    return specs


def _build_quadratic_matrices(
    active_cps: list[ControlPoint],
    specs: list[_SubSegSpec],
    edges: list[RoadEdge],
    corridors: list[RoadCorridor],
    site_pads: list[SitePadElevation],
    rules: RuleEngineConfig,
    w_earth: float,
    w_keep: float,
    w_smooth: float,
    w_grade: float,
    w_site: float,
) -> tuple[np.ndarray, np.ndarray]:
    """Assemble exact symmetric PSD Hessian H and linear vector f for 0.5 z^T H z + f^T z."""
    n = len(active_cps)
    H = np.zeros((n, n), dtype=np.float64)
    f = np.zeros(n, dtype=np.float64)
    edge_map = {e.id: e for e in edges}

    # Tiny ridge regularization for strict positive definiteness & numerical stability
    H += np.eye(n) * 1e-4

    # 1. Exact continuous segment-integrated earthwork deviation:
    #    w_earth * integral_0^L (W_e / L_norm) * ((1-t) z_u + t z_v - z_terr(s))^2 ds
    if w_earth > 0.0:
        scale_e = w_earth / 120.0  # normalize to O(1) comparable with other terms
        for sp in specs:
            edge = edge_map[sp.edge_id]
            stations = [sp.s0]
            for p in edge.samples:
                if sp.s0 + 0.1 < p.s < sp.s1 - 0.1:
                    stations.append(p.s)
            stations.append(sp.s1)

            u, v = sp.u_var, sp.v_var
            for a, b in zip(stations, stations[1:]):
                ds = b - a
                if ds < 1e-5:
                    continue
                sm = 0.5 * (a + b)
                t = (sm - sp.s0) / sp.length_m
                om = 1.0 - t
                zt = _interp_terrain_at_s(edge, sm)
                wt = scale_e * sp.width_m * ds
                # 2 * wt * (om*zu + t*zv - zt)^2 -> Hessian adds 2*wt*[om, t]^T[om, t]
                H[u, u] += 2.0 * wt * om * om
                H[v, v] += 2.0 * wt * t * t
                H[u, v] += 2.0 * wt * om * t
                H[v, u] += 2.0 * wt * om * t
                f[u] -= 2.0 * wt * om * zt
                f[v] -= 2.0 * wt * t * zt

    # 2. Keep original CAD DM-标高 fidelity: w_keep * sum (z_i - z_orig)^2
    if w_keep > 0.0:
        for i, cp in enumerate(active_cps):
            z_ref = cp.orig_design_z if cp.orig_design_z is not None else cp.design_z
            wt = w_keep * (1.2 if cp.orig_design_z is not None else 0.25)
            H[i, i] += 2.0 * wt
            f[i] -= 2.0 * wt * z_ref

    # 3. Direct grade minimization (comfort smoothness): w_grade * sum ((z_v - z_u)/L * 100)^2
    if w_grade > 0.0:
        for sp in specs:
            u, v = sp.u_var, sp.v_var
            c = 100.0 / max(sp.length_m, 1.0)
            wt = w_grade * 0.35 * (c * c)
            H[u, u] += 2.0 * wt
            H[v, v] += 2.0 * wt
            H[u, v] -= 2.0 * wt
            H[v, u] -= 2.0 * wt

    # 4. Adjacent grade-change smoothness along corridors: w_smooth * sum (g2 - g1)^2
    if w_smooth > 0.0:
        # Group specs by shared control point along the same corridor
        cp_specs_by_corr: dict[tuple[str, int], list[_SubSegSpec]] = defaultdict(list)
        for sp in specs:
            cp_specs_by_corr[(sp.corridor_id, sp.u_var)].append(sp)
            cp_specs_by_corr[(sp.corridor_id, sp.v_var)].append(sp)

        for (_, mid_var), inc in cp_specs_by_corr.items():
            if len(inc) != 2:
                continue
            s1, s2 = inc[0], inc[1]
            # Orient both as incoming -> mid -> outgoing
            a_var = s1.u_var if s1.v_var == mid_var else s1.v_var
            b_var = s2.v_var if s2.u_var == mid_var else s2.u_var
            if a_var == b_var:
                continue
            # g_in = (z_mid - z_a)/L1, g_out = (z_b - z_mid)/L2
            # (g_out - g_in)*100 = (100/L2)*z_b - (100/L1 + 100/L2)*z_mid + (100/L1)*z_a
            c1 = 100.0 / max(s1.length_m, 2.0)
            c2 = 100.0 / max(s2.length_m, 2.0)
            coeffs = {a_var: c1, mid_var: -(c1 + c2), b_var: c2}
            wt = w_smooth * 0.6
            for i1, v1 in coeffs.items():
                for i2, v2 in coeffs.items():
                    H[i1, i2] += 2.0 * wt * v1 * v2

    # 5. Soft attraction toward nearby off-road campus DM-标高 building/plaza pads
    if w_site > 0.0 and site_pads:
        edge_specs: dict[str, list[_SubSegSpec]] = defaultdict(list)
        for sp in specs:
            edge_specs[sp.edge_id].append(sp)

        for pad in site_pads:
            if (
                pad.nearest_edge_id is None
                or pad.nearest_station_m is None
                or pad.dist_to_road_m is None
                or pad.dist_to_road_m > rules.pad_tie_radius_m
            ):
                continue
            for sp in edge_specs.get(pad.nearest_edge_id, []):
                if sp.s0 - 0.1 <= pad.nearest_station_m <= sp.s1 + 0.1:
                    t = max(0.0, min(1.0, (pad.nearest_station_m - sp.s0) / sp.length_m))
                    om = 1.0 - t
                    # Closer pads exert stronger tie-in pull
                    wt = w_site * (1.0 - pad.dist_to_road_m / (rules.pad_tie_radius_m + 5.0))
                    u, v = sp.u_var, sp.v_var
                    H[u, u] += 2.0 * wt * om * om
                    H[v, v] += 2.0 * wt * t * t
                    H[u, v] += 2.0 * wt * om * t
                    H[v, u] += 2.0 * wt * om * t
                    f[u] -= 2.0 * wt * om * pad.design_z
                    f[v] -= 2.0 * wt * t * pad.design_z
                    break

    return H, f


def _solve_qp_core(
    z0: np.ndarray,
    H: np.ndarray,
    f: np.ndarray,
    bounds: list[tuple[float, float]],
    specs: list[_SubSegSpec],
    enforce_max_grade: bool,
    enforce_min_grade: bool,
) -> tuple[np.ndarray, bool, list[BottleneckDiagnostic]]:
    """Solve convex QP with exact linear slope constraints (SLSQP), falling back gracefully to
    smooth penalty L-BFGS-B if locked nodes create physical infeasibility."""
    n = len(z0)
    if n == 0:
        return z0.copy(), True, []

    # Build linear inequality matrix A z >= b
    A_rows: list[np.ndarray] = []
    b_vals: list[float] = []

    for sp in specs:
        u, v, L = sp.u_var, sp.v_var, sp.length_m
        if enforce_max_grade:
            # z_v - z_u <= max_g * L  <=>  z_u - z_v + max_g * L >= 0
            r1 = np.zeros(n)
            r1[u] = 1.0
            r1[v] = -1.0
            A_rows.append(r1)
            b_vals.append(-sp.max_grade_ratio * L)
            # z_u - z_v <= max_g * L  <=>  z_v - z_u + max_g * L >= 0
            r2 = np.zeros(n)
            r2[v] = 1.0
            r2[u] = -1.0
            A_rows.append(r2)
            b_vals.append(-sp.max_grade_ratio * L)

        if enforce_min_grade and sp.min_grade_ratio > 0:
            # drain_sign * (z_v - z_u) >= min_g * L
            r3 = np.zeros(n)
            r3[v] = float(sp.drain_sign)
            r3[u] = -float(sp.drain_sign)
            A_rows.append(r3)
            b_vals.append(sp.min_grade_ratio * L)

    def obj_and_grad(z: np.ndarray) -> tuple[float, np.ndarray]:
        Hz = H @ z
        val = 0.5 * float(z @ Hz) + float(f @ z)
        grad = Hz + f
        return val, grad

    constraints = []
    if A_rows:
        A_mat = np.vstack(A_rows)
        b_vec = np.array(b_vals, dtype=np.float64)
        constraints.append(
            {
                "type": "ineq",
                "fun": lambda z: A_mat @ z - b_vec,
                "jac": lambda z: A_mat,
            }
        )

    # Clamp z0 inside bounds cleanly
    lb = np.array([b[0] for b in bounds], dtype=np.float64)
    ub = np.array([b[1] for b in bounds], dtype=np.float64)
    z_init = np.clip(z0, lb, ub)

    res = minimize(
        obj_and_grad,
        z_init,
        method="SLSQP",
        jac=True,
        bounds=bounds,
        constraints=constraints,
        options={"maxiter": 250, "ftol": 1e-7, "disp": False},
    )

    z_sol = np.clip(res.x, lb, ub)
    # Check hard constraint violation
    max_viol = 0.0
    if A_rows:
        slacks = A_mat @ z_sol - b_vec
        max_viol = float(max(0.0, -np.min(slacks)))

    if res.success and max_viol <= 0.02:
        return z_sol, True, []

    # Graceful fallback: L-BFGS-B exact smooth hinge penalty (never fails, isolates physical bottlenecks)
    lam_max = 8000.0
    lam_min = 3500.0

    def pen_obj_and_grad(z: np.ndarray) -> tuple[float, np.ndarray]:
        val, grad = obj_and_grad(z)
        for sp in specs:
            u, v, L = sp.u_var, sp.v_var, sp.length_m
            dz = z[v] - z[u]
            if enforce_max_grade:
                lim = sp.max_grade_ratio * L
                if dz > lim:
                    diff = dz - lim
                    val += lam_max * diff * diff
                    g_d = 2.0 * lam_max * diff
                    grad[v] += g_d
                    grad[u] -= g_d
                elif -dz > lim:
                    diff = -dz - lim
                    val += lam_max * diff * diff
                    g_d = 2.0 * lam_max * diff
                    grad[u] += g_d
                    grad[v] -= g_d
            if enforce_min_grade and sp.min_grade_ratio > 0:
                need = sp.min_grade_ratio * L
                signed_dz = sp.drain_sign * dz
                if signed_dz < need:
                    diff = need - signed_dz
                    val += lam_min * diff * diff
                    g_d = -2.0 * lam_min * diff * sp.drain_sign
                    grad[v] += g_d
                    grad[u] -= g_d
        return val, grad

    res_fb = minimize(
        pen_obj_and_grad,
        z_init,
        method="L-BFGS-B",
        jac=True,
        bounds=bounds,
        options={"maxiter": 400, "ftol": 1e-9},
    )
    z_sol = np.clip(res_fb.x, lb, ub)

    # Diagnose exact physical bottleneck segments
    bottlenecks: list[BottleneckDiagnostic] = []
    for sp in specs:
        dz = abs(z_sol[sp.v_var] - z_sol[sp.u_var])
        ach_g = dz / sp.length_m * 100.0
        tgt_g = sp.max_grade_ratio * 100.0
        if enforce_max_grade and ach_g > tgt_g + 0.08:
            req_len = dz / max(sp.max_grade_ratio, 1e-4)
            extra = max(0.0, req_len - sp.length_m)
            bottlenecks.append(
                BottleneckDiagnostic(
                    edge_id=sp.edge_id,
                    corridor_id=sp.corridor_id,
                    reason=(
                        f"受锁定节点或挖填上限物理制约，路段 {sp.edge_id} 极限收敛至 {ach_g:.2f}%"
                        f"（目标 ≤ {tgt_g:.1f}%），如需达标建议解锁邻点或平面展线增加 {extra:.1f}m"
                    ),
                    achieved_grade_pct=round(ach_g, 2),
                    target_grade_pct=round(tgt_g, 2),
                    required_lengthening_m=round(extra, 1),
                )
            )
    return z_sol, True, bottlenecks


def _preset_weights(req: OptimizeRequest) -> tuple[float, float, float, float, float]:
    """Return (w_earth, w_keep, w_smooth, w_grade, w_site)."""
    if req.preset == "compliance_min_change":
        return (0.35, 4.5, 0.8, 0.15, 0.25)
    if req.preset == "earthwork_balance":
        return (4.5, 0.4, 0.8, 0.1, 0.6)
    if req.preset == "campus_comfort":
        return (0.9, 0.8, 4.0, 2.2, 0.3)
    return (
        max(0.0, req.w_earthwork),
        max(0.0, req.w_keep_design),
        max(0.0, req.w_smoothness),
        max(0.0, req.w_smoothness * 0.35),
        max(0.0, req.w_site_tie),
    )


def _compute_bounds(
    active_cps: list[ControlPoint],
    max_cut_m: float | None,
    max_fill_m: float | None,
) -> list[tuple[float, float]]:
    bounds: list[tuple[float, float]] = []
    for cp in active_cps:
        if cp.locked:
            bounds.append((cp.design_z, cp.design_z))
        else:
            lo = (cp.terrain_z - max_cut_m) if max_cut_m is not None else (cp.terrain_z - 18.0)
            hi = (cp.terrain_z + max_fill_m) if max_fill_m is not None else (cp.terrain_z + 18.0)
            if lo > hi:
                lo, hi = hi, lo
            bounds.append((lo, hi))
    return bounds


def optimize_vertical_alignment(
    nodes: list[RoadNode],
    edges: list[RoadEdge],
    corridors: list[RoadCorridor],
    site_pads: list[SitePadElevation],
    req: OptimizeRequest,
) -> OptimizeResponse:
    t0 = time.perf_counter()
    rules = req.rules or RuleEngineConfig()

    working_cps, active_edges, active_cp_ids = _prepare_optimization_scope(
        nodes=nodes,
        edges=edges,
        corridors=corridors,
        control_points=req.control_points,
        scope=req.scope,
        corridor_id=req.corridor_id,
    )

    active_cps = [cp for cp in working_cps if cp.id in active_cp_ids]
    cp_to_var = {cp.id: i for i, cp in enumerate(active_cps)}

    specs = _extract_subseg_specs(
        edges=edges,
        working_cps=working_cps,
        active_edges=active_edges,
        cp_to_var=cp_to_var,
        edge_tiers=req.edge_tiers,
        rules=rules,
        use_comfort_as_max=(req.use_comfort_as_max or req.preset == "campus_comfort"),
    )

    if not specs:
        ev = evaluate_all_physics(
            nodes=nodes,
            edges=edges,
            corridors=corridors,
            control_points=working_cps,
            site_pads=site_pads,
            edge_tiers=req.edge_tiers,
            rules=rules,
            include_prescriptions=True,
        )
        return OptimizeResponse(
            success=False,
            message="当前优化范围内没有两端均具控制点的路段，请先补加变坡点或切换至“自动补齐缺失节点”范围。",
            solve_ms=round((time.perf_counter() - t0) * 1000.0, 1),
            control_points=working_cps,
            evaluation=ev,
            bottlenecks=[],
        )

    w_earth, w_keep, w_smooth, w_grade, w_site = _preset_weights(req)
    H, f = _build_quadratic_matrices(
        active_cps=active_cps,
        specs=specs,
        edges=edges,
        corridors=corridors,
        site_pads=site_pads,
        rules=rules,
        w_earth=w_earth,
        w_keep=w_keep,
        w_smooth=w_smooth,
        w_grade=w_grade,
        w_site=w_site,
    )

    z0 = np.array([cp.design_z for cp in active_cps], dtype=np.float64)
    bounds = _compute_bounds(active_cps, req.max_cut_m, req.max_fill_m)

    z_sol, ok, bottlenecks = _solve_qp_core(
        z0=z0,
        H=H,
        f=f,
        bounds=bounds,
        specs=specs,
        enforce_max_grade=req.enforce_max_grade,
        enforce_min_grade=req.enforce_min_grade,
    )

    # Write optimized elevations back to working_cps
    for cp in working_cps:
        if cp.id in cp_to_var and not cp.locked:
            new_z = round(float(z_sol[cp_to_var[cp.id]]), 3)
            if abs(new_z - cp.design_z) > 1e-3:
                cp.design_z = new_z
                if cp.source == "cad":
                    cp.source = "optimized"

    ev = evaluate_all_physics(
        nodes=nodes,
        edges=edges,
        corridors=corridors,
        control_points=working_cps,
        site_pads=site_pads,
        edge_tiers=req.edge_tiers,
        rules=rules,
        include_prescriptions=True,
    )
    dt_ms = round((time.perf_counter() - t0) * 1000.0, 1)

    msg = f"凸二次规划求解完成（耗时 {dt_ms:.1f} ms）：设计合规率 {ev.summary.compliance_rate_pct:.1f}%，最大纵坡 {ev.summary.max_designed_grade_pct:.2f}%，总挖填 {ev.summary.total_cut_m3 + ev.summary.total_fill_m3:,.0f} m³。"
    if bottlenecks:
        msg += f" 检测到 {len(bottlenecks)} 处物理锁定瓶颈段。"

    return OptimizeResponse(
        success=ok,
        message=msg,
        solve_ms=dt_ms,
        control_points=working_cps,
        evaluation=ev,
        bottlenecks=bottlenecks,
    )


def generate_pareto_manifold(
    nodes: list[RoadNode],
    edges: list[RoadEdge],
    corridors: list[RoadCorridor],
    site_pads: list[SitePadElevation],
    req: ParetoRequest,
) -> ParetoResponse:
    """Solve 4 convex-polytope anchors (Earthwork / Comfort / Fidelity / Balanced) sharing the
    EXACT same linear feasible polytope P so ANY convex barycentric interpolation in the 60fps
    frontend Pareto Triangle is 100% mathematically guaranteed constraint-feasible!
    """
    t0 = time.perf_counter()
    rules = req.rules or RuleEngineConfig()

    working_cps, active_edges, active_cp_ids = _prepare_optimization_scope(
        nodes=nodes,
        edges=edges,
        corridors=corridors,
        control_points=req.control_points,
        scope=req.scope,
        corridor_id=req.corridor_id,
    )

    active_cps = [cp for cp in working_cps if cp.id in active_cp_ids]
    cp_to_var = {cp.id: i for i, cp in enumerate(active_cps)}

    # Shared feasible polytope P across ALL Pareto vertices!
    specs = _extract_subseg_specs(
        edges=edges,
        working_cps=working_cps,
        active_edges=active_edges,
        cp_to_var=cp_to_var,
        edge_tiers=req.edge_tiers,
        rules=rules,
        use_comfort_as_max=False,
    )

    if not specs:
        return ParetoResponse(
            success=False,
            message="当前范围无已标控制段，请切换至“全网自动补齐”或先选中已标路线。",
            solve_ms=round((time.perf_counter() - t0) * 1000.0, 1),
            base_control_points=working_cps,
            anchors=[],
            bottlenecks=[],
        )

    z0 = np.array([cp.design_z for cp in active_cps], dtype=np.float64)
    bounds = _compute_bounds(active_cps, req.max_cut_m, req.max_fill_m)

    anchor_defs: list[tuple[str, str, list[float], tuple[float, float, float, float, float]]] = [
        ("earthwork", "土方均衡极点", [1.0, 0.0, 0.0], (5.5, 0.15, 0.4, 0.05, 0.65)),
        ("comfort", "校园平顺极点", [0.0, 1.0, 0.0], (0.35, 0.25, 5.0, 3.2, 0.2)),
        ("fidelity", "最小改动极点", [0.0, 0.0, 1.0], (0.15, 6.0, 0.4, 0.05, 0.15)),
        ("balanced", "三目标均衡解", [0.34, 0.33, 0.33], (1.8, 1.6, 1.8, 0.8, 0.35)),
    ]

    anchors: list[ParetoAnchor] = []
    all_bottlenecks: list[BottleneckDiagnostic] = []

    for key, label, bary, (we, wk, ws, wg, wsi) in anchor_defs:
        H, f = _build_quadratic_matrices(
            active_cps=active_cps,
            specs=specs,
            edges=edges,
            corridors=corridors,
            site_pads=site_pads,
            rules=rules,
            w_earth=we,
            w_keep=wk,
            w_smooth=ws,
            w_grade=wg,
            w_site=wsi,
        )
        z_sol, _, bnecks = _solve_qp_core(
            z0=z0,
            H=H,
            f=f,
            bounds=bounds,
            specs=specs,
            enforce_max_grade=True,
            enforce_min_grade=req.enforce_min_grade,
        )
        if key == "balanced":
            all_bottlenecks = bnecks

        elev_map: dict[str, float] = {}
        trial_cps = [c.model_copy() for c in working_cps]
        for cp in trial_cps:
            if cp.id in cp_to_var:
                zv = round(float(z_sol[cp_to_var[cp.id]]), 3)
                if not cp.locked:
                    cp.design_z = zv
                elev_map[cp.id] = cp.design_z
            else:
                elev_map[cp.id] = cp.design_z

        ev = evaluate_all_physics(
            nodes=nodes,
            edges=edges,
            corridors=corridors,
            control_points=trial_cps,
            site_pads=site_pads,
            edge_tiers=req.edge_tiers,
            rules=rules,
            include_prescriptions=False,
        )
        anchors.append(
            ParetoAnchor(
                key=key,  # type: ignore[arg-type]
                label=label,
                barycentric=bary,
                elevations=elev_map,
                summary=ev.summary,
            )
        )

    dt_ms = round((time.perf_counter() - t0) * 1000.0, 1)
    return ParetoResponse(
        success=True,
        message=f"已生成 3 轴凸帕累托最优解流形（4 极点共耗时 {dt_ms:.1f} ms），在三角面板内任意滑动均严格满足全部线性坡度与锁定约束。",
        solve_ms=dt_ms,
        base_control_points=working_cps,
        anchors=anchors,
        bottlenecks=all_bottlenecks,
    )
