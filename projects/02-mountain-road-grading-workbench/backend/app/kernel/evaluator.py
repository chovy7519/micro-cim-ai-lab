from __future__ import annotations

from app.kernel.physics_geotech import evaluate_geotech_physics
from app.kernel.physics_hydrology import evaluate_hydrology_physics
from app.kernel.physics_mobility import evaluate_mobility_physics
from app.kernel.physics_slope import evaluate_slope_physics
from app.kernel.schema import (
    ControlPoint,
    EvaluationSummary,
    FullPhysicsEvaluation,
    RoadCorridor,
    RoadEdge,
    RoadNode,
    RoadTier,
    RuleEngineConfig,
    SitePadElevation,
)


def evaluate_all_physics(
    nodes: list[RoadNode],
    edges: list[RoadEdge],
    corridors: list[RoadCorridor],
    control_points: list[ControlPoint],
    site_pads: list[SitePadElevation],
    edge_tiers: dict[str, RoadTier],
    rules: RuleEngineConfig,
    include_prescriptions: bool = False,
) -> FullPhysicsEvaluation:
    """Run all 4 coupled CIM physics evaluators and assemble unified summary KPIs."""
    subsegments, grade_breaks = evaluate_slope_physics(
        nodes=nodes,
        edges=edges,
        corridors=corridors,
        control_points=control_points,
        edge_tiers=edge_tiers,
        rules=rules,
    )
    hydrology = evaluate_hydrology_physics(
        nodes=nodes,
        edges=edges,
        control_points=control_points,
        subsegments=subsegments,
    )
    geotech = evaluate_geotech_physics(
        edges=edges,
        subsegments=subsegments,
        site_pads=site_pads,
        rules=rules,
    )
    mobility = evaluate_mobility_physics(
        nodes=nodes,
        edges=edges,
        subsegments=subsegments,
        rules=rules,
    )

    designed = [s for s in subsegments if s.mode == "designed"]
    terrain_only = [s for s in subsegments if s.mode == "terrain_only"]

    designed_len = sum(s.length_m for s in designed)
    terrain_len = sum(s.length_m for s in terrain_only)

    ok_cnt = sum(1 for s in designed if s.status == "ok")
    comfort_cnt = sum(1 for s in designed if s.status == "comfort_warn")
    drainage_cnt = sum(1 for s in designed if s.status == "drainage_warn")
    over_cnt = sum(1 for s in designed if s.status == "over_limit")
    extreme_cnt = sum(1 for s in designed if s.status == "extreme")

    # Strict compliance = no over_limit, no extreme, no drainage_warn (comfort_warn still passes GB max limit)
    strict_pass_cnt = ok_cnt + comfort_cnt
    compliance_rate = (strict_pass_cnt / len(designed) * 100.0) if designed else 100.0

    max_des_g = max((s.abs_grade_pct for s in designed), default=0.0)
    avg_des_g = (
        sum(s.abs_grade_pct * s.length_m for s in designed) / designed_len
        if designed_len > 1e-3
        else 0.0
    )
    max_terr_g = max((s.terrain_max_local_grade_pct for s in subsegments), default=0.0)

    cad_deltas = [
        abs(cp.design_z - cp.orig_design_z)
        for cp in control_points
        if cp.orig_design_z is not None
    ]
    avg_cad_delta = (sum(cad_deltas) / len(cad_deltas)) if cad_deltas else 0.0

    summary = EvaluationSummary(
        designed_subseg_count=len(designed),
        terrain_only_subseg_count=len(terrain_only),
        designed_length_m=round(designed_len, 1),
        terrain_only_length_m=round(terrain_len, 1),
        compliant_count=strict_pass_cnt,
        comfort_warn_count=comfort_cnt,
        drainage_warn_count=drainage_cnt,
        over_limit_count=over_cnt,
        extreme_count=extreme_cnt,
        compliance_rate_pct=round(compliance_rate, 1),
        max_designed_grade_pct=round(max_des_g, 2),
        max_terrain_grade_pct=round(max_terr_g, 2),
        avg_designed_grade_pct=round(avg_des_g, 2),
        ponding_trap_count=len(hydrology.ponding_traps),
        total_cut_m3=geotech.total_cut_m3,
        total_fill_m3=geotech.total_fill_m3,
        net_earthwork_m3=geotech.net_earthwork_m3,
        retaining_wall_length_m=geotech.retaining_wall_length_m,
        cliff_warning_count=geotech.cliff_warning_count,
        wheelchair_reach_pct=mobility.wheelchair_reach_pct,
        fire_reach_pct=mobility.fire_reach_pct,
        avg_abs_delta_from_cad_m=round(avg_cad_delta, 3),
    )

    ev = FullPhysicsEvaluation(
        summary=summary,
        subsegments=subsegments,
        grade_breaks=grade_breaks,
        hydrology=hydrology,
        geotech=geotech,
        mobility=mobility,
        prescriptions=[],
    )

    if include_prescriptions:
        from app.kernel.prescription import generate_prescriptions

        ev.prescriptions = generate_prescriptions(
            nodes=nodes,
            edges=edges,
            corridors=corridors,
            control_points=control_points,
            site_pads=site_pads,
            edge_tiers=edge_tiers,
            rules=rules,
            current_eval=ev,
        )

    return ev
