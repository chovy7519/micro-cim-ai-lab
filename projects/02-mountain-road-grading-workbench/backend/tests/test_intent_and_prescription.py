from __future__ import annotations

from fastapi.testclient import TestClient

from app.api.routes import get_campus_state
from app.kernel.evaluator import evaluate_all_physics
from app.kernel.prescription import _scalar_risk_energy, auto_seed_mountain_corridor
from app.kernel.schema import RuleEngineConfig
from app.main import app


client = TestClient(app)


def test_prescription_reduces_risk_energy():
    st = get_campus_state()
    rules = RuleEngineConfig()
    edge_tiers = {e.id: e.tier for e in st.edges}

    ev = evaluate_all_physics(
        st.nodes, st.edges, st.corridors, st.cad_control_points, st.site_pads, edge_tiers, rules,
        include_prescriptions=True,
    )
    node_rxs = [p for p in ev.prescriptions if p.kind in ("node_adjust", "drainage_fix")]
    assert len(node_rxs) >= 1
    top_rx = node_rxs[0]
    assert len(top_rx.patch_control_points) == len(st.cad_control_points)

    after_ev = evaluate_all_physics(
        st.nodes, st.edges, st.corridors, top_rx.patch_control_points, st.site_pads, edge_tiers, rules,
        include_prescriptions=False,
    )
    assert _scalar_risk_energy(after_ev) < _scalar_risk_energy(ev)


def test_mountain_auto_pi_on_steep_unmarked_corridor():
    st = get_campus_state()
    rules = RuleEngineConfig()
    edge_tiers = {e.id: e.tier for e in st.edges}

    ev = evaluate_all_physics(
        st.nodes, st.edges, st.corridors, st.cad_control_points, st.site_pads, edge_tiers, rules
    )
    unmarked = [s for s in ev.subsegments if s.mode == "terrain_only"]
    steepest = max(unmarked, key=lambda s: s.terrain_max_local_grade_pct)

    res = auto_seed_mountain_corridor(
        corridor_id=steepest.corridor_id,
        nodes=st.nodes,
        edges=st.edges,
        corridors=st.corridors,
        control_points=st.cad_control_points,
        site_pads=st.site_pads,
        edge_tiers=edge_tiers,
        rules=rules,
        target_max_grade_pct=6.5,
    )
    assert res.success
    assert res.added_count >= 1
    assert res.evaluation.summary.designed_subseg_count > ev.summary.designed_subseg_count


def test_api_endpoints_and_intent_compiler():
    r_health = client.get("/api/health")
    assert r_health.status_code == 200
    assert r_health.json()["status"] == "ok"

    r_proj = client.get("/api/project")
    assert r_proj.status_code == 200
    proj = r_proj.json()
    cps = proj["control_points"]
    edge_tiers = {e["id"]: e["tier"] for e in proj["edges"]}

    # Test multi-intent natural Chinese command
    r_int1 = client.post(
        "/api/intent",
        json={
            "command": "锁定出入口，主干道最大坡度压到 5%，按土方均衡优化",
            "control_points": cps,
            "edge_tiers": edge_tiers,
        },
    )
    assert r_int1.status_code == 200
    d1 = r_int1.json()
    assert d1["understood"] is True
    assert d1["updated_rules"]["tiers"]["arterial"]["max_grade_pct"] == 5.0
    assert d1["evaluation"]["summary"]["over_limit_count"] == 0

    # Test lens switching command
    r_int2 = client.post(
        "/api/intent",
        json={
            "command": "切换到雨水汇流透镜",
            "control_points": cps,
            "edge_tiers": edge_tiers,
        },
    )
    assert r_int2.status_code == 200
    assert r_int2.json()["switch_lens"] == "hydrology"

    # Test Pareto trigger command
    r_int3 = client.post(
        "/api/intent",
        json={
            "command": "生成三轴帕累托流形方案",
            "control_points": cps,
            "edge_tiers": edge_tiers,
        },
    )
    assert r_int3.status_code == 200
    assert r_int3.json()["trigger_pareto"] is True

    # Test CSV report export
    r_csv = client.post(
        "/api/export/csv",
        json={"control_points": cps, "edge_tiers": edge_tiers},
    )
    assert r_csv.status_code == 200
    assert "子段ID" in r_csv.text
