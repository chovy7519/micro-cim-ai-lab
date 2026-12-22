from __future__ import annotations

import csv
import io
import threading
from pathlib import Path

from fastapi import APIRouter, File, HTTPException, UploadFile
from fastapi.responses import StreamingResponse

from app.cad.parser import ParsedCampusState, load_campus_snapshot, parse_campus_cad
from app.config import CACHE_DIR, DEFAULT_CAD_PATH, DEFAULT_SNAPSHOT_PATH, find_accoreconsole
from app.kernel.evaluator import evaluate_all_physics
from app.kernel.intent_compiler import compile_and_execute_intent
from app.kernel.prescription import auto_seed_mountain_corridor
from app.kernel.schema import (
    AutoPIRequest,
    AutoPIResponse,
    CampusCIMProject,
    EvaluateRequest,
    FullPhysicsEvaluation,
    IntentRequest,
    IntentResponse,
    OptimizeRequest,
    OptimizeResponse,
    ParetoRequest,
    ParetoResponse,
    RuleEngineConfig,
)
from app.kernel.solver import generate_pareto_manifold, optimize_vertical_alignment

router = APIRouter(prefix="/api", tags=["campus-cim"])

_state_lock = threading.Lock()
_cached_state: ParsedCampusState | None = None
_default_rules = RuleEngineConfig()


def get_campus_state(force_reload: bool = False, source_path: Path | None = None) -> ParsedCampusState:
    global _cached_state
    with _state_lock:
        if _cached_state is None or force_reload or source_path is not None:
            if source_path is not None:
                target = Path(source_path)
            elif DEFAULT_CAD_PATH is not None and DEFAULT_CAD_PATH.is_file():
                target = DEFAULT_CAD_PATH
            else:
                target = DEFAULT_SNAPSHOT_PATH

            if target.suffix.lower() == ".json":
                _cached_state = load_campus_snapshot(target)
            else:
                _cached_state = parse_campus_cad(target, force_convert=force_reload)
        return _cached_state


@router.get("/health")
def health_check():
    console = find_accoreconsole()
    return {
        "status": "ok",
        "kernel": "Spatial-Constraint CIM OS v2.0",
        "default_snapshot_exists": DEFAULT_SNAPSHOT_PATH.is_file(),
        "accoreconsole": str(console) if console else None,
        "loaded": _cached_state is not None,
    }


@router.get("/project", response_model=CampusCIMProject)
def get_project():
    try:
        st = get_campus_state()
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"CAD 解析失败: {exc}") from exc

    edge_tiers = {e.id: e.tier for e in st.edges}
    evaluation = evaluate_all_physics(
        nodes=st.nodes,
        edges=st.edges,
        corridors=st.corridors,
        control_points=st.cad_control_points,
        site_pads=st.site_pads,
        edge_tiers=edge_tiers,
        rules=_default_rules,
        include_prescriptions=True,
    )

    return CampusCIMProject(
        meta=st.meta,
        terrain=st.terrain_grid,
        context=st.context,
        nodes=st.nodes,
        edges=st.edges,
        corridors=st.corridors,
        control_points=st.cad_control_points,
        site_pads=st.site_pads,
        rules=_default_rules,
        evaluation=evaluation,
    )


@router.post("/evaluate", response_model=FullPhysicsEvaluation)
def evaluate_endpoint(req: EvaluateRequest):
    st = get_campus_state()
    rules = req.rules or _default_rules
    return evaluate_all_physics(
        nodes=st.nodes,
        edges=st.edges,
        corridors=st.corridors,
        control_points=req.control_points,
        site_pads=st.site_pads,
        edge_tiers=req.edge_tiers,
        rules=rules,
        include_prescriptions=req.include_prescriptions,
    )


@router.post("/optimize", response_model=OptimizeResponse)
def optimize_endpoint(req: OptimizeRequest):
    st = get_campus_state()
    try:
        return optimize_vertical_alignment(
            nodes=st.nodes,
            edges=st.edges,
            corridors=st.corridors,
            site_pads=st.site_pads,
            req=req,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/pareto", response_model=ParetoResponse)
def pareto_endpoint(req: ParetoRequest):
    st = get_campus_state()
    try:
        return generate_pareto_manifold(
            nodes=st.nodes,
            edges=st.edges,
            corridors=st.corridors,
            site_pads=st.site_pads,
            req=req,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/auto-pi", response_model=AutoPIResponse)
def auto_pi_endpoint(req: AutoPIRequest):
    st = get_campus_state()
    rules = req.rules or _default_rules
    try:
        return auto_seed_mountain_corridor(
            corridor_id=req.corridor_id,
            nodes=st.nodes,
            edges=st.edges,
            corridors=st.corridors,
            control_points=req.control_points,
            site_pads=st.site_pads,
            edge_tiers=req.edge_tiers,
            rules=rules,
            target_max_grade_pct=req.target_max_grade_pct,
            max_new_points=req.max_new_points,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/intent", response_model=IntentResponse)
def intent_endpoint(req: IntentRequest):
    st = get_campus_state()
    return compile_and_execute_intent(
        req=req,
        nodes=st.nodes,
        edges=st.edges,
        corridors=st.corridors,
        site_pads=st.site_pads,
        cad_baseline_cps=st.cad_control_points,
    )


@router.post("/reload-cad", response_model=CampusCIMProject)
async def reload_cad_endpoint(file: UploadFile | None = File(default=None)):
    try:
        if file is not None and file.filename:
            suffix = Path(file.filename).suffix.lower()
            if suffix not in (".dwg", ".dxf"):
                raise HTTPException(status_code=400, detail="仅支持上传 .dwg 或 .dxf 文件")
            CACHE_DIR.mkdir(parents=True, exist_ok=True)
            upload_path = CACHE_DIR / f"uploaded{suffix}"
            content = await file.read()
            upload_path.write_bytes(content)
            get_campus_state(force_reload=True, source_path=upload_path)
        else:
            get_campus_state(force_reload=True)
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"重新加载 CAD 失败: {exc}") from exc
    return get_project()


@router.post("/export/csv")
def export_csv_report(req: EvaluateRequest):
    st = get_campus_state()
    rules = req.rules or _default_rules
    ev = evaluate_all_physics(
        nodes=st.nodes,
        edges=st.edges,
        corridors=st.corridors,
        control_points=req.control_points,
        site_pads=st.site_pads,
        edge_tiers=req.edge_tiers,
        rules=rules,
        include_prescriptions=False,
    )

    buf = io.StringIO()
    # UTF-8 BOM for seamless Chinese display in Excel
    buf.write("\ufeff")
    writer = csv.writer(buf)
    writer.writerow(
        [
            "子段ID",
            "所属路段",
            "所属走廊",
            "道路等级",
            "模式(设计/原地形)",
            "起桩号(m)",
            "止桩号(m)",
            "段长(m)",
            "起点标高(m)",
            "终点标高(m)",
            "纵坡(%)",
            "绝对纵坡(%)",
            "原地形局部最大坡(%)",
            "合规状态",
            "诊断说明",
            "挖方(m3)",
            "填方(m3)",
            "最大挖深(m)",
            "最大填高(m)",
            "挡墙风险长(m)",
            "消防通过",
            "轮椅通过",
        ]
    )
    for s in ev.subsegments:
        writer.writerow(
            [
                s.id,
                s.edge_id,
                s.corridor_id,
                s.tier,
                "设计段" if s.mode == "designed" else "原地形段",
                s.s_start,
                s.s_end,
                s.length_m,
                s.z_start,
                s.z_end,
                s.signed_grade_pct,
                s.abs_grade_pct,
                s.terrain_max_local_grade_pct,
                s.status,
                "; ".join(s.reasons),
                s.cut_m3,
                s.fill_m3,
                s.max_cut_m,
                s.max_fill_m,
                s.retaining_wall_len_m,
                "是" if s.fire_pass else "否",
                "是" if s.wheelchair_pass else "否",
            ]
        )

    buf.seek(0)
    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="campus_road_slope_audit.csv"'
        },
    )
