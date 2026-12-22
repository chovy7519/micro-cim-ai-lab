"""Reproducible builder for the GitHub Pages static 3D demo (docs/02-mountain-road-grading-workbench/).

Reads the desensitized site snapshot JSON (data/campus_site_desensitized.json), runs the exact
SciPy convex QP solver to precompute Pareto manifolds and preset solutions, and writes compact
JSON payloads into docs/02-mountain-road-grading-workbench/data/.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

PROJ_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = PROJ_DIR.parents[1]
BACKEND_DIR = PROJ_DIR / "backend"
DOCS_DATA_DIR = REPO_ROOT / "docs" / "02-mountain-road-grading-workbench" / "data"

sys.path.insert(0, str(BACKEND_DIR))

from app.api.routes import get_campus_state  # noqa: E402
from app.kernel.evaluator import evaluate_all_physics  # noqa: E402
from app.kernel.schema import (  # noqa: E402
    CampusCIMProject,
    OptimizeRequest,
    ParetoRequest,
    RuleEngineConfig,
)
from app.kernel.solver import generate_pareto_manifold, optimize_vertical_alignment  # noqa: E402


def main() -> None:
    DOCS_DATA_DIR.mkdir(parents=True, exist_ok=True)
    st = get_campus_state(force_reload=True)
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
        include_prescriptions=True,
    )

    demo_project = CampusCIMProject(
        meta=st.meta,
        terrain=st.terrain_grid,
        context=st.context,
        nodes=st.nodes,
        edges=st.edges,
        corridors=st.corridors,
        control_points=st.cad_control_points,
        site_pads=st.site_pads,
        rules=rules,
        evaluation=ev,
    )
    proj_path = DOCS_DATA_DIR / "demo_project.json"
    proj_text = demo_project.model_dump_json()
    proj_path.write_text(proj_text, encoding="utf-8")
    print(f"Wrote {proj_path} ({len(proj_text) / 1024:.1f} KB)")

    presets_payload: dict = {"pareto": {}, "optimize": {}}
    for scope in ("designed_network", "full_network"):
        pareto_res = generate_pareto_manifold(
            nodes=st.nodes,
            edges=st.edges,
            corridors=st.corridors,
            site_pads=st.site_pads,
            req=ParetoRequest(
                control_points=st.cad_control_points,
                edge_tiers=edge_tiers,
                rules=rules,
                scope=scope,
                enforce_min_grade=True,
            ),
        )
        presets_payload["pareto"][scope] = pareto_res.model_dump()

        presets_payload["optimize"][scope] = {}
        for preset in ("compliance_min_change", "earthwork_balance", "campus_comfort"):
            opt_res = optimize_vertical_alignment(
                nodes=st.nodes,
                edges=st.edges,
                corridors=st.corridors,
                site_pads=st.site_pads,
                req=OptimizeRequest(
                    control_points=st.cad_control_points,
                    edge_tiers=edge_tiers,
                    rules=rules,
                    scope=scope,
                    preset=preset,
                    enforce_max_grade=True,
                    enforce_min_grade=True,
                ),
            )
            # Store compact solution (client evaluates full physics in <1ms)
            presets_payload["optimize"][scope][preset] = {
                "success": opt_res.success,
                "message": opt_res.message,
                "solve_ms": opt_res.solve_ms,
                "control_points": [c.model_dump() for c in opt_res.control_points],
                "bottlenecks": [b.model_dump() for b in opt_res.bottlenecks],
            }

    presets_path = DOCS_DATA_DIR / "demo_presets.json"
    presets_text = json.dumps(presets_payload, ensure_ascii=False, separators=(",", ":"))
    presets_path.write_text(presets_text, encoding="utf-8")
    print(f"Wrote {presets_path} ({len(presets_text) / 1024:.1f} KB)")


if __name__ == "__main__":
    main()
