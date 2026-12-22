from __future__ import annotations

from app.api.routes import get_campus_state
from app.kernel.evaluator import evaluate_all_physics
from app.kernel.schema import (
    ControlPoint,
    ProfileSample,
    RoadCorridor,
    RoadEdge,
    RoadNode,
    RuleEngineConfig,
    SitePadElevation,
)


def test_real_campus_four_physics_evaluation():
    st = get_campus_state()
    rules = RuleEngineConfig()
    edge_tiers = {e.id: e.tier for e in st.edges}
    ev = evaluate_all_physics(
        nodes=st.nodes,
        edges=st.edges,
        corridors=st.corridors,
        control_points=st.cad_control_points,
        site_pads=st.site_pads,
        edge_tiers=edge_tiers,
        rules=rules,
        include_prescriptions=False,
    )
    # Strict separation: both designed & unmarked terrain_only segments exist
    assert ev.summary.designed_subseg_count >= 25
    assert ev.summary.terrain_only_subseg_count >= 15
    assert ev.summary.max_terrain_grade_pct > 15.0
    assert ev.summary.drainage_warn_count >= 1
    assert ev.geotech.total_cut_m3 > 0 or ev.geotech.total_fill_m3 > 0
    assert len(ev.geotech.pad_ties) >= 5
    assert 0.0 <= ev.mobility.wheelchair_reach_pct <= 100.0


def test_synthetic_vsag_ponding_trap_and_wheelchair_block():
    """Verify V-sag ponding bowl detection even when every segment grade > 0.3% (1.5%!),
    and wheelchair block detection on an >8.33% segment."""
    nodes = [
        RoadNode(id="N1", x=0, y=0, world_x=0, world_y=0, terrain_z=80.0, degree=1, is_municipal_gate=True, gate_label="校门"),
        RoadNode(id="N2", x=100, y=0, world_x=100, world_y=0, terrain_z=78.5, degree=2),
        RoadNode(id="N3", x=200, y=0, world_x=200, world_y=0, terrain_z=80.0, degree=2),
        RoadNode(id="N4", x=250, y=0, world_x=250, world_y=0, terrain_z=85.0, degree=1),
    ]

    def mk_edge(eid, u, v, x0, x1, z0, z1):
        L = abs(x1 - x0)
        return RoadEdge(
            id=eid,
            u=u,
            v=v,
            length_m=L,
            width_m=8.0,
            default_tier="secondary",
            tier="secondary",
            corridor_id="R01",
            points=[[x0, 0.0], [x1, 0.0]],
            samples=[
                ProfileSample(s=0.0, x=x0, y=0.0, z_terrain=z0),
                ProfileSample(s=L * 0.5, x=(x0 + x1) * 0.5, y=0.0, z_terrain=(z0 + z1) * 0.5),
                ProfileSample(s=L, x=x1, y=0.0, z_terrain=z1),
            ],
            terrain_end_grade_pct=abs(z1 - z0) / L * 100.0,
            terrain_max_local_grade_pct=abs(z1 - z0) / L * 100.0,
        )

    edges = [
        mk_edge("E1", "N1", "N2", 0, 100, 80.0, 78.5),   # -1.5% downhill into N2
        mk_edge("E2", "N2", "N3", 100, 200, 78.5, 80.0), # +1.5% uphill out of N2 -> N2 is a V-SAG TRAP!
        mk_edge("E3", "N3", "N4", 200, 250, 80.0, 85.0), # +10.0% exceeds wheelchair 8.33% & fire 8%!
    ]
    corridors = [
        RoadCorridor(
            id="R01",
            name="R01 · 测试路",
            edge_ids=["E1", "E2", "E3"],
            edge_directions=[1, 1, 1],
            node_ids=["N1", "N2", "N3", "N4"],
            total_length_m=250.0,
            tier="secondary",
            avg_width_m=8.0,
            has_municipal_gate=True,
        )
    ]
    cps = [
        ControlPoint(id="CP_N1", kind="node", node_id="N1", x=0, y=0, terrain_z=80.0, design_z=80.0, orig_design_z=80.0),
        ControlPoint(id="CP_N2", kind="node", node_id="N2", x=100, y=0, terrain_z=78.5, design_z=78.5, orig_design_z=78.5),
        ControlPoint(id="CP_N3", kind="node", node_id="N3", x=200, y=0, terrain_z=80.0, design_z=80.0, orig_design_z=80.0),
        ControlPoint(id="CP_N4", kind="node", node_id="N4", x=250, y=0, terrain_z=85.0, design_z=85.0, orig_design_z=85.0),
    ]
    pads = [
        SitePadElevation(
            id="PAD1", x=50, y=10, world_x=50, world_y=10,
            design_z=83.0, terrain_z=80.0, cut_fill_m=3.0,
            nearest_edge_id="E1", nearest_station_m=50.0, dist_to_road_m=10.0,
        )
    ]

    ev = evaluate_all_physics(
        nodes=nodes,
        edges=edges,
        corridors=corridors,
        control_points=cps,
        site_pads=pads,
        edge_tiers={"E1": "secondary", "E2": "secondary", "E3": "secondary"},
        rules=RuleEngineConfig(),
        include_prescriptions=False,
    )

    # 1. V-sag trap at N2 MUST be caught even though drainage_warn_count == 0!
    assert ev.summary.drainage_warn_count == 0
    assert any(t.node_id == "N2" for t in ev.hydrology.ponding_traps)
    # 2. E3 (+10%) must be flagged over_limit & block wheelchair access to N4
    assert ev.summary.over_limit_count == 1
    assert "E3" in ev.mobility.bottleneck_edge_ids
    assert ev.mobility.node_reach["N3"].wheelchair_reachable is True
    assert ev.mobility.node_reach["N4"].wheelchair_reachable is False
    # 3. Pad cliff warning caught (83.0 vs road ~79.25 => +3.75m delta)
    assert ev.geotech.cliff_warning_count == 1
