from __future__ import annotations

from typing import Any, Literal
from pydantic import BaseModel, Field


RoadTier = Literal["arterial", "secondary", "branch", "pedestrian"]
ControlSource = Literal["cad", "user", "optimized", "auto_pi"]
SubSegMode = Literal["designed", "terrain_only"]
ComplianceStatus = Literal[
    "ok",
    "comfort_warn",
    "drainage_warn",
    "over_limit",
    "extreme",
    "terrain_only",
]


class RuleTierConfig(BaseModel):
    tier: RoadTier
    label: str
    min_grade_pct: float = 0.3
    comfort_grade_pct: float = 5.0
    max_grade_pct: float = 8.0
    extreme_grade_pct: float = 11.0
    max_steep_length_m: float = 200.0
    extreme_length_m: float = 100.0
    max_grade_delta_pct: float = 3.0


class RuleEngineConfig(BaseModel):
    tiers: dict[RoadTier, RuleTierConfig] = Field(
        default_factory=lambda: {
            "arterial": RuleTierConfig(
                tier="arterial",
                label="校园主干道",
                min_grade_pct=0.3,
                comfort_grade_pct=5.0,
                max_grade_pct=6.0,
                extreme_grade_pct=8.0,
                max_steep_length_m=250.0,
                extreme_length_m=200.0,
                max_grade_delta_pct=2.0,
            ),
            "secondary": RuleTierConfig(
                tier="secondary",
                label="次干道 / 消防车道",
                min_grade_pct=0.3,
                comfort_grade_pct=6.0,
                max_grade_pct=8.0,
                extreme_grade_pct=11.0,
                max_steep_length_m=200.0,
                extreme_length_m=100.0,
                max_grade_delta_pct=3.0,
            ),
            "branch": RuleTierConfig(
                tier="branch",
                label="支路 / 慢行混合道",
                min_grade_pct=0.3,
                comfort_grade_pct=3.5,
                max_grade_pct=8.0,
                extreme_grade_pct=11.0,
                max_steep_length_m=200.0,
                extreme_length_m=100.0,
                max_grade_delta_pct=3.0,
            ),
            "pedestrian": RuleTierConfig(
                tier="pedestrian",
                label="步行 / 无障碍通道",
                min_grade_pct=0.2,
                comfort_grade_pct=5.0,
                max_grade_pct=8.33,
                extreme_grade_pct=10.0,
                max_steep_length_m=120.0,
                extreme_length_m=60.0,
                max_grade_delta_pct=4.0,
            ),
        }
    )
    side_slope_ratio: float = 1.5
    retaining_wall_threshold_m: float = 2.5
    pad_tie_radius_m: float = 35.0
    pad_cliff_threshold_m: float = 1.8
    pad_ramp_max_pct: float = 10.0
    fire_max_grade_pct: float = 8.0
    wheelchair_max_grade_pct: float = 8.33
    bike_comfort_grade_pct: float = 5.0


class TerrainGridData(BaseModel):
    nx: int
    ny: int
    x_min: float
    x_max: float
    y_min: float
    y_max: float
    z_min: float
    z_max: float
    step_m: float
    # Row-major flattened float array (ny * nx), rounded to 2 decimals for compact JSON
    z_values: list[float]


class ContourLine(BaseModel):
    z: float
    major: bool
    points: list[list[float]]  # [[x, y], ...]


class TextAnchor(BaseModel):
    text: str
    x: float
    y: float
    z: float


class ContextLayers(BaseModel):
    site_boundary: list[list[float]]  # [[x, y, z], ...]
    site_area_m2: float
    site_perimeter_m: float
    road_edges: list[list[list[float]]]  # 00-RD-红线 polylines [[x,y,z],...]
    municipal_roads: list[list[list[float]]]  # 道路 layer polylines
    municipal_labels: list[TextAnchor]
    green_lines: list[list[list[float]]]
    contours: list[ContourLine]


class SitePadElevation(BaseModel):
    id: str
    x: float
    y: float
    world_x: float
    world_y: float
    design_z: float
    terrain_z: float
    cut_fill_m: float
    nearest_edge_id: str | None = None
    nearest_station_m: float | None = None
    dist_to_road_m: float | None = None


class RoadNode(BaseModel):
    id: str
    x: float
    y: float
    world_x: float
    world_y: float
    terrain_z: float
    degree: int
    is_municipal_gate: bool = False
    gate_label: str | None = None


class ProfileSample(BaseModel):
    s: float
    x: float
    y: float
    z_terrain: float


class RoadEdge(BaseModel):
    id: str
    u: str
    v: str
    length_m: float
    width_m: float
    default_tier: RoadTier
    tier: RoadTier
    corridor_id: str
    points: list[list[float]]  # [[x, y], ...]
    samples: list[ProfileSample]
    # Natural terrain diagnostics (always computed from GC200)
    terrain_end_grade_pct: float
    terrain_max_local_grade_pct: float


class RoadCorridor(BaseModel):
    id: str
    name: str
    edge_ids: list[str]
    edge_directions: list[int]  # +1 if u->v matches corridor dir, -1 if reversed
    node_ids: list[str]
    total_length_m: float
    tier: RoadTier
    avg_width_m: float
    has_municipal_gate: bool = False


class ControlPoint(BaseModel):
    id: str
    # Either anchored on a topology node OR at an intermediate station along an edge
    kind: Literal["node", "edge_pi"]
    node_id: str | None = None
    edge_id: str | None = None
    station_m: float | None = None
    x: float
    y: float
    terrain_z: float
    design_z: float
    orig_design_z: float | None = None
    source: ControlSource = "cad"
    locked: bool = False
    label: str | None = None


# ---- Multi-Physics Output Schemas ----

class SubSegmentEval(BaseModel):
    id: str
    edge_id: str
    corridor_id: str
    tier: RoadTier
    mode: SubSegMode
    start_cp_id: str | None = None
    end_cp_id: str | None = None
    s_start: float
    s_end: float
    length_m: float
    z_start: float
    z_end: float
    signed_grade_pct: float  # (z_end - z_start) / length * 100
    abs_grade_pct: float
    terrain_max_local_grade_pct: float
    status: ComplianceStatus
    reasons: list[str] = Field(default_factory=list)
    cut_m3: float = 0.0
    fill_m3: float = 0.0
    max_cut_m: float = 0.0
    max_fill_m: float = 0.0
    retaining_wall_len_m: float = 0.0
    retaining_wall_area_m2: float = 0.0
    # Flow direction in edge orientation: +1 (s_start->s_end), -1 (s_end->s_start), 0 (flat)
    flow_dir: int = 0
    # Mobility scores (0..100)
    fire_pass: bool = True
    wheelchair_pass: bool = True
    climb_energy_index: float = 1.0


class GradeBreakEval(BaseModel):
    cp_id: str
    corridor_id: str | None = None
    x: float
    y: float
    z: float
    grade_in_pct: float
    grade_out_pct: float
    delta_grade_pct: float
    curve_type: Literal["crest", "sag", "straight"]
    warn: bool
    recommended_radius_m: float


class PondingTrap(BaseModel):
    node_id: str
    cp_id: str | None = None
    x: float
    y: float
    z: float
    inflow_count: int
    outflow_count: int
    upstream_length_m: float
    severity: Literal["high", "medium"]
    reason: str


class HydrologyReport(BaseModel):
    ponding_traps: list[PondingTrap]
    flat_risk_count: int
    outlet_node_ids: list[str]
    max_runoff_chain_m: float


class PadTieEval(BaseModel):
    pad_id: str
    edge_id: str
    station_m: float
    pad_x: float
    pad_y: float
    pad_z: float
    road_x: float
    road_y: float
    road_z: float
    dist_m: float
    delta_z_m: float  # pad_z - road_z
    implied_ramp_pct: float
    cliff_warn: bool


class GeotechReport(BaseModel):
    total_cut_m3: float
    total_fill_m3: float
    net_earthwork_m3: float
    balance_ratio: float  # min(cut, fill) / max(cut, fill)
    max_cut_m: float
    max_fill_m: float
    retaining_wall_length_m: float
    retaining_wall_area_m2: float
    pad_ties: list[PadTieEval]
    cliff_warning_count: int


class MobilityNodeReach(BaseModel):
    node_id: str
    fire_reachable: bool
    wheelchair_reachable: bool
    bike_comfortable: bool
    dist_from_gate_m: float | None = None
    effort_cost: float | None = None


class MobilityReport(BaseModel):
    gate_node_ids: list[str]
    fire_reach_pct: float
    wheelchair_reach_pct: float
    bike_comfort_pct: float
    bottleneck_edge_ids: list[str]
    node_reach: dict[str, MobilityNodeReach]


class PrescriptionItem(BaseModel):
    id: str
    title: str
    target_cp_id: str | None = None
    target_node_id: str | None = None
    target_corridor_id: str | None = None
    kind: Literal["node_adjust", "drainage_fix", "auto_pi_seed"]
    current_z: float | None = None
    suggested_z: float | None = None
    delta_z: float | None = None
    impact_summary: str
    leverage_score: float
    patch_control_points: list[ControlPoint] = Field(default_factory=list)


class EvaluationSummary(BaseModel):
    designed_subseg_count: int
    terrain_only_subseg_count: int
    designed_length_m: float
    terrain_only_length_m: float
    compliant_count: int
    comfort_warn_count: int
    drainage_warn_count: int
    over_limit_count: int
    extreme_count: int
    compliance_rate_pct: float
    max_designed_grade_pct: float
    max_terrain_grade_pct: float
    avg_designed_grade_pct: float
    ponding_trap_count: int
    total_cut_m3: float
    total_fill_m3: float
    net_earthwork_m3: float
    retaining_wall_length_m: float
    cliff_warning_count: int
    wheelchair_reach_pct: float
    fire_reach_pct: float
    avg_abs_delta_from_cad_m: float


class FullPhysicsEvaluation(BaseModel):
    summary: EvaluationSummary
    subsegments: list[SubSegmentEval]
    grade_breaks: list[GradeBreakEval]
    hydrology: HydrologyReport
    geotech: GeotechReport
    mobility: MobilityReport
    prescriptions: list[PrescriptionItem] = Field(default_factory=list)


class ProjectMeta(BaseModel):
    id: str
    name: str
    subtitle: str
    location: str
    crs_note: str
    source_file: str
    origin_x: float
    origin_y: float
    terrain_point_count: int
    terrain_site_point_count: int
    terrain_relief_m: float
    dm_total_count: int
    dm_road_matched_count: int
    dm_site_pad_count: int


class CampusCIMProject(BaseModel):
    meta: ProjectMeta
    terrain: TerrainGridData
    context: ContextLayers
    nodes: list[RoadNode]
    edges: list[RoadEdge]
    corridors: list[RoadCorridor]
    control_points: list[ControlPoint]
    site_pads: list[SitePadElevation]
    rules: RuleEngineConfig
    evaluation: FullPhysicsEvaluation
    # Reserved extension slots for future Campus CIM layers (Buildings, Pipes, Grading Pads)
    extensions: dict[str, Any] = Field(
        default_factory=lambda: {
            "cim_kernel_version": "2.0-constraint-os",
            "supported_future_factors": [
                "building_entrance_tie",
                "storm_pipe_cover_depth",
                "retaining_wall_structure",
                "campus_sunlight_corridor",
            ],
        }
    )


# ---- API Request / Response Models ----

class EvaluateRequest(BaseModel):
    control_points: list[ControlPoint]
    edge_tiers: dict[str, RoadTier] = Field(default_factory=dict)
    rules: RuleEngineConfig | None = None
    include_prescriptions: bool = True


class OptimizeRequest(BaseModel):
    control_points: list[ControlPoint]
    edge_tiers: dict[str, RoadTier] = Field(default_factory=dict)
    rules: RuleEngineConfig | None = None
    scope: Literal["corridor", "corridor_auto_seed", "designed_network", "full_network"] = "designed_network"
    corridor_id: str | None = None
    preset: Literal["compliance_min_change", "earthwork_balance", "campus_comfort", "custom"] = "compliance_min_change"
    # Custom weights
    w_earthwork: float = 1.0
    w_keep_design: float = 2.0
    w_smoothness: float = 1.0
    w_site_tie: float = 0.4
    # Constraints
    enforce_max_grade: bool = True
    enforce_min_grade: bool = True
    use_comfort_as_max: bool = False
    max_cut_m: float | None = None
    max_fill_m: float | None = None


class BottleneckDiagnostic(BaseModel):
    edge_id: str
    corridor_id: str
    reason: str
    achieved_grade_pct: float
    target_grade_pct: float
    required_lengthening_m: float = 0.0


class OptimizeResponse(BaseModel):
    success: bool
    message: str
    solve_ms: float
    control_points: list[ControlPoint]
    evaluation: FullPhysicsEvaluation
    bottlenecks: list[BottleneckDiagnostic] = Field(default_factory=list)


class ParetoRequest(BaseModel):
    control_points: list[ControlPoint]
    edge_tiers: dict[str, RoadTier] = Field(default_factory=dict)
    rules: RuleEngineConfig | None = None
    scope: Literal["corridor", "corridor_auto_seed", "designed_network", "full_network"] = "designed_network"
    corridor_id: str | None = None
    enforce_min_grade: bool = True
    max_cut_m: float | None = None
    max_fill_m: float | None = None


class ParetoAnchor(BaseModel):
    key: Literal["earthwork", "comfort", "fidelity", "balanced"]
    label: str
    barycentric: list[float]  # [w_earth, w_comfort, w_fidelity]
    elevations: dict[str, float]  # cp_id -> z
    summary: EvaluationSummary


class ParetoResponse(BaseModel):
    success: bool
    message: str
    solve_ms: float
    base_control_points: list[ControlPoint]
    anchors: list[ParetoAnchor]
    bottlenecks: list[BottleneckDiagnostic] = Field(default_factory=list)


class AutoPIRequest(BaseModel):
    corridor_id: str
    control_points: list[ControlPoint]
    edge_tiers: dict[str, RoadTier] = Field(default_factory=dict)
    rules: RuleEngineConfig | None = None
    target_max_grade_pct: float = 6.0
    max_new_points: int = 8


class AutoPIResponse(BaseModel):
    success: bool
    message: str
    added_count: int
    required_switchback_extra_m: float
    control_points: list[ControlPoint]
    evaluation: FullPhysicsEvaluation


class IntentRequest(BaseModel):
    command: str
    control_points: list[ControlPoint]
    edge_tiers: dict[str, RoadTier] = Field(default_factory=dict)
    rules: RuleEngineConfig | None = None
    active_corridor_id: str | None = None


class IntentAction(BaseModel):
    type: Literal[
        "switch_lens",
        "lock_gates",
        "update_rules",
        "update_tiers",
        "run_optimize",
        "run_pareto",
        "run_auto_pi",
        "focus_trap",
        "reset_baseline",
    ]
    label: str
    params: dict[str, Any] = Field(default_factory=dict)


class IntentResponse(BaseModel):
    understood: bool
    summary: str
    actions: list[IntentAction]
    # Optional immediate execution outputs
    updated_control_points: list[ControlPoint] | None = None
    updated_edge_tiers: dict[str, RoadTier] | None = None
    updated_rules: RuleEngineConfig | None = None
    evaluation: FullPhysicsEvaluation | None = None
    switch_lens: Literal["slope", "hydrology", "geotech", "mobility"] | None = None
    trigger_pareto: bool = False
    focus_node_id: str | None = None
