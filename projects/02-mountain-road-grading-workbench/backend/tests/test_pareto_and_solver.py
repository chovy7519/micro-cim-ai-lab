from __future__ import annotations

import numpy as np

from app.api.routes import get_campus_state
from app.kernel.evaluator import evaluate_all_physics
from app.kernel.schema import OptimizeRequest, ParetoRequest, RuleEngineConfig
from app.kernel.solver import generate_pareto_manifold, optimize_vertical_alignment


def test_presets_and_locked_invariance():
    st = get_campus_state()
    rules = RuleEngineConfig()
    edge_tiers = {e.id: e.tier for e in st.edges}

    base_ev = evaluate_all_physics(
        st.nodes, st.edges, st.corridors, st.cad_control_points, st.site_pads, edge_tiers, rules
    )

    # Lock two specific CPs and verify they NEVER move
    locked_cps = [c.model_copy() for c in st.cad_control_points]
    locked_ids = [locked_cps[0].id, locked_cps[1].id]
    locked_orig = {locked_cps[0].id: locked_cps[0].design_z, locked_cps[1].id: locked_cps[1].design_z}
    locked_cps[0].locked = True
    locked_cps[1].locked = True

    res_comp = optimize_vertical_alignment(
        st.nodes, st.edges, st.corridors, st.site_pads,
        OptimizeRequest(
            control_points=locked_cps,
            edge_tiers=edge_tiers,
            rules=rules,
            scope="designed_network",
            preset="compliance_min_change",
        ),
    )
    res_earth = optimize_vertical_alignment(
        st.nodes, st.edges, st.corridors, st.site_pads,
        OptimizeRequest(
            control_points=locked_cps,
            edge_tiers=edge_tiers,
            rules=rules,
            scope="designed_network",
            preset="earthwork_balance",
        ),
    )
    res_comf = optimize_vertical_alignment(
        st.nodes, st.edges, st.corridors, st.site_pads,
        OptimizeRequest(
            control_points=locked_cps,
            edge_tiers=edge_tiers,
            rules=rules,
            scope="designed_network",
            preset="campus_comfort",
        ),
    )

    for res in (res_comp, res_earth, res_comf):
        assert res.success
        assert res.solve_ms < 2000.0
        cp_map = {c.id: c for c in res.control_points}
        for lid in locked_ids:
            assert abs(cp_map[lid].design_z - locked_orig[lid]) < 1e-4

    # Compliance preset must eliminate all over-limit & drainage warnings (100% compliant)
    assert res_comp.evaluation.summary.over_limit_count == 0
    assert res_comp.evaluation.summary.extreme_count == 0
    assert res_comp.evaluation.summary.drainage_warn_count == 0
    # Earthwork preset must achieve substantially less earthwork than baseline
    base_ew = base_ev.summary.total_cut_m3 + base_ev.summary.total_fill_m3
    earth_ew = res_earth.evaluation.summary.total_cut_m3 + res_earth.evaluation.summary.total_fill_m3
    assert earth_ew < base_ew
    # Minimal-change preset must deviate less from CAD than earthwork preset
    assert res_comp.evaluation.summary.avg_abs_delta_from_cad_m <= res_earth.evaluation.summary.avg_abs_delta_from_cad_m + 0.05


def test_convex_pareto_polytope_feasibility_theorem():
    """Verify the mathematical Convex Polytope Closure Theorem across 50 random barycentric blends."""
    st = get_campus_state()
    rules = RuleEngineConfig()
    edge_tiers = {e.id: e.tier for e in st.edges}

    pareto = generate_pareto_manifold(
        st.nodes, st.edges, st.corridors, st.site_pads,
        ParetoRequest(
            control_points=st.cad_control_points,
            edge_tiers=edge_tiers,
            rules=rules,
            scope="designed_network",
            enforce_min_grade=True,
        ),
    )
    assert pareto.success
    assert len(pareto.anchors) == 4
    assert pareto.solve_ms < 2500.0

    a_map = {a.key: a for a in pareto.anchors}
    a_earth = a_map["earthwork"].elevations
    a_comf = a_map["comfort"].elevations
    a_fid = a_map["fidelity"].elevations

    rng = np.random.default_rng(42)
    for _ in range(50):
        w = rng.dirichlet([1.0, 1.0, 1.0])
        blended_cps = [c.model_copy() for c in pareto.base_control_points]
        for cp in blended_cps:
            cp.design_z = round(
                float(w[0] * a_earth[cp.id] + w[1] * a_comf[cp.id] + w[2] * a_fid[cp.id]), 3
            )
        ev = evaluate_all_physics(
            st.nodes, st.edges, st.corridors, blended_cps, st.site_pads, edge_tiers, rules
        )
        # EVERY random point in the simplex MUST strictly obey max & min linear constraints!
        assert ev.summary.over_limit_count == 0
        assert ev.summary.extreme_count == 0
        assert ev.summary.drainage_warn_count == 0


def test_infeasible_locked_conflict_graceful_bottleneck():
    """Lock two ends of a short designed segment with an impossible 20m cliff and verify no crash."""
    st = get_campus_state()
    rules = RuleEngineConfig()
    edge_tiers = {e.id: e.tier for e in st.edges}

    base_ev = evaluate_all_physics(
        st.nodes, st.edges, st.corridors, st.cad_control_points, st.site_pads, edge_tiers, rules
    )
    target_sub = next(s for s in base_ev.subsegments if s.mode == "designed" and s.length_m < 120.0)
    cps = [c.model_copy() for c in st.cad_control_points]
    cp_map = {c.id: c for c in cps}
    cp_map[target_sub.start_cp_id].locked = True
    cp_map[target_sub.end_cp_id].locked = True
    cp_map[target_sub.end_cp_id].design_z = cp_map[target_sub.start_cp_id].design_z + 20.0

    res = optimize_vertical_alignment(
        st.nodes, st.edges, st.corridors, st.site_pads,
        OptimizeRequest(
            control_points=cps,
            edge_tiers=edge_tiers,
            rules=rules,
            scope="designed_network",
            preset="compliance_min_change",
        ),
    )
    assert res.success
    assert len(res.bottlenecks) >= 1
    assert any(b.edge_id == target_sub.edge_id and b.required_lengthening_m > 10.0 for b in res.bottlenecks)
