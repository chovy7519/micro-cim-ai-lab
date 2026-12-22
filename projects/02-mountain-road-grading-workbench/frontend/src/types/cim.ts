export type RoadTier = "arterial" | "secondary" | "branch" | "pedestrian";
export type ControlSource = "cad" | "user" | "optimized" | "auto_pi";
export type SubSegMode = "designed" | "terrain_only";
export type ComplianceStatus =
  | "ok"
  | "comfort_warn"
  | "drainage_warn"
  | "over_limit"
  | "extreme"
  | "terrain_only";
export type SpatialLens = "slope" | "hydrology" | "geotech" | "mobility";
export type SculptMode = "pin" | "elastic";

export interface RuleTierConfig {
  tier: RoadTier;
  label: string;
  min_grade_pct: number;
  comfort_grade_pct: number;
  max_grade_pct: number;
  extreme_grade_pct: number;
  max_steep_length_m: number;
  extreme_length_m: number;
  max_grade_delta_pct: number;
}

export interface RuleEngineConfig {
  tiers: Record<RoadTier, RuleTierConfig>;
  side_slope_ratio: number;
  retaining_wall_threshold_m: number;
  pad_tie_radius_m: number;
  pad_cliff_threshold_m: number;
  pad_ramp_max_pct: number;
  fire_max_grade_pct: number;
  wheelchair_max_grade_pct: number;
  bike_comfort_grade_pct: number;
}

export interface TerrainGridData {
  nx: number;
  ny: number;
  x_min: number;
  x_max: number;
  y_min: number;
  y_max: number;
  z_min: number;
  z_max: number;
  step_m: number;
  z_values: number[];
}

export interface ContourLine {
  z: number;
  major: boolean;
  points: [number, number][];
}

export interface TextAnchor {
  text: string;
  x: number;
  y: number;
  z: number;
}

export interface ContextLayers {
  site_boundary: [number, number, number][];
  site_area_m2: number;
  site_perimeter_m: number;
  road_edges: [number, number, number][][];
  municipal_roads: [number, number, number][][];
  municipal_labels: TextAnchor[];
  green_lines: [number, number, number][][];
  contours: ContourLine[];
}

export interface SitePadElevation {
  id: string;
  x: number;
  y: number;
  world_x: number;
  world_y: number;
  design_z: number;
  terrain_z: number;
  cut_fill_m: number;
  nearest_edge_id: string | null;
  nearest_station_m: number | null;
  dist_to_road_m: number | null;
}

export interface RoadNode {
  id: string;
  x: number;
  y: number;
  world_x: number;
  world_y: number;
  terrain_z: number;
  degree: number;
  is_municipal_gate: boolean;
  gate_label: string | null;
}

export interface ProfileSample {
  s: number;
  x: number;
  y: number;
  z_terrain: number;
}

export interface RoadEdge {
  id: string;
  u: string;
  v: string;
  length_m: number;
  width_m: number;
  default_tier: RoadTier;
  tier: RoadTier;
  corridor_id: string;
  points: [number, number][];
  samples: ProfileSample[];
  terrain_end_grade_pct: number;
  terrain_max_local_grade_pct: number;
}

export interface RoadCorridor {
  id: string;
  name: string;
  edge_ids: string[];
  edge_directions: number[];
  node_ids: string[];
  total_length_m: number;
  tier: RoadTier;
  avg_width_m: number;
  has_municipal_gate: boolean;
}

export interface ControlPoint {
  id: string;
  kind: "node" | "edge_pi";
  node_id?: string | null;
  edge_id?: string | null;
  station_m?: number | null;
  x: number;
  y: number;
  terrain_z: number;
  design_z: number;
  orig_design_z?: number | null;
  source: ControlSource;
  locked: boolean;
  label?: string | null;
}

export interface SubSegmentEval {
  id: string;
  edge_id: string;
  corridor_id: string;
  tier: RoadTier;
  mode: SubSegMode;
  start_cp_id: string | null;
  end_cp_id: string | null;
  s_start: number;
  s_end: number;
  length_m: number;
  z_start: number;
  z_end: number;
  signed_grade_pct: number;
  abs_grade_pct: number;
  terrain_max_local_grade_pct: number;
  status: ComplianceStatus;
  reasons: string[];
  cut_m3: number;
  fill_m3: number;
  max_cut_m: number;
  max_fill_m: number;
  retaining_wall_len_m: number;
  retaining_wall_area_m2: number;
  flow_dir: number;
  fire_pass: boolean;
  wheelchair_pass: boolean;
  climb_energy_index: number;
}

export interface GradeBreakEval {
  cp_id: string;
  corridor_id: string | null;
  x: number;
  y: number;
  z: number;
  grade_in_pct: number;
  grade_out_pct: number;
  delta_grade_pct: number;
  curve_type: "crest" | "sag" | "straight";
  warn: boolean;
  recommended_radius_m: number;
}

export interface PondingTrap {
  node_id: string;
  cp_id: string | null;
  x: number;
  y: number;
  z: number;
  inflow_count: number;
  outflow_count: number;
  upstream_length_m: number;
  severity: "high" | "medium";
  reason: string;
}

export interface HydrologyReport {
  ponding_traps: PondingTrap[];
  flat_risk_count: number;
  outlet_node_ids: string[];
  max_runoff_chain_m: number;
}

export interface PadTieEval {
  pad_id: string;
  edge_id: string;
  station_m: number;
  pad_x: number;
  pad_y: number;
  pad_z: number;
  road_x: number;
  road_y: number;
  road_z: number;
  dist_m: number;
  delta_z_m: number;
  implied_ramp_pct: number;
  cliff_warn: boolean;
}

export interface GeotechReport {
  total_cut_m3: number;
  total_fill_m3: number;
  net_earthwork_m3: number;
  balance_ratio: number;
  max_cut_m: number;
  max_fill_m: number;
  retaining_wall_length_m: number;
  retaining_wall_area_m2: number;
  pad_ties: PadTieEval[];
  cliff_warning_count: number;
}

export interface MobilityNodeReach {
  node_id: string;
  fire_reachable: boolean;
  wheelchair_reachable: boolean;
  bike_comfortable: boolean;
  dist_from_gate_m: number | null;
  effort_cost: number | null;
}

export interface MobilityReport {
  gate_node_ids: string[];
  fire_reach_pct: number;
  wheelchair_reach_pct: number;
  bike_comfort_pct: number;
  bottleneck_edge_ids: string[];
  node_reach: Record<string, MobilityNodeReach>;
}

export interface PrescriptionItem {
  id: string;
  title: string;
  target_cp_id: string | null;
  target_node_id: string | null;
  target_corridor_id: string | null;
  kind: "node_adjust" | "drainage_fix" | "auto_pi_seed";
  current_z: number | null;
  suggested_z: number | null;
  delta_z: number | null;
  impact_summary: string;
  leverage_score: number;
  patch_control_points: ControlPoint[];
}

export interface EvaluationSummary {
  designed_subseg_count: number;
  terrain_only_subseg_count: number;
  designed_length_m: number;
  terrain_only_length_m: number;
  compliant_count: number;
  comfort_warn_count: number;
  drainage_warn_count: number;
  over_limit_count: number;
  extreme_count: number;
  compliance_rate_pct: number;
  max_designed_grade_pct: number;
  max_terrain_grade_pct: number;
  avg_designed_grade_pct: number;
  ponding_trap_count: number;
  total_cut_m3: number;
  total_fill_m3: number;
  net_earthwork_m3: number;
  retaining_wall_length_m: number;
  cliff_warning_count: number;
  wheelchair_reach_pct: number;
  fire_reach_pct: number;
  avg_abs_delta_from_cad_m: number;
}

export interface FullPhysicsEvaluation {
  summary: EvaluationSummary;
  subsegments: SubSegmentEval[];
  grade_breaks: GradeBreakEval[];
  hydrology: HydrologyReport;
  geotech: GeotechReport;
  mobility: MobilityReport;
  prescriptions: PrescriptionItem[];
}

export interface ProjectMeta {
  id: string;
  name: string;
  subtitle: string;
  location: string;
  crs_note: string;
  source_file: string;
  origin_x: number;
  origin_y: number;
  terrain_point_count: number;
  terrain_site_point_count: number;
  terrain_relief_m: number;
  dm_total_count: number;
  dm_road_matched_count: number;
  dm_site_pad_count: number;
}

export interface CampusCIMProject {
  meta: ProjectMeta;
  terrain: TerrainGridData;
  context: ContextLayers;
  nodes: RoadNode[];
  edges: RoadEdge[];
  corridors: RoadCorridor[];
  control_points: ControlPoint[];
  site_pads: SitePadElevation[];
  rules: RuleEngineConfig;
  evaluation: FullPhysicsEvaluation;
  extensions: Record<string, unknown>;
}

export interface BottleneckDiagnostic {
  edge_id: string;
  corridor_id: string;
  reason: string;
  achieved_grade_pct: number;
  target_grade_pct: number;
  required_lengthening_m: number;
}

export interface OptimizeResponse {
  success: boolean;
  message: string;
  solve_ms: number;
  control_points: ControlPoint[];
  evaluation: FullPhysicsEvaluation;
  bottlenecks: BottleneckDiagnostic[];
}

export interface ParetoAnchor {
  key: "earthwork" | "comfort" | "fidelity" | "balanced";
  label: string;
  barycentric: [number, number, number];
  elevations: Record<string, number>;
  summary: EvaluationSummary;
}

export interface ParetoResponse {
  success: boolean;
  message: string;
  solve_ms: number;
  base_control_points: ControlPoint[];
  anchors: ParetoAnchor[];
  bottlenecks: BottleneckDiagnostic[];
}

export interface AutoPIResponse {
  success: boolean;
  message: string;
  added_count: number;
  required_switchback_extra_m: number;
  control_points: ControlPoint[];
  evaluation: FullPhysicsEvaluation;
}

export interface IntentAction {
  type: string;
  label: string;
  params: Record<string, unknown>;
}

export interface IntentResponse {
  understood: boolean;
  summary: string;
  actions: IntentAction[];
  updated_control_points: ControlPoint[] | null;
  updated_edge_tiers: Record<string, RoadTier> | null;
  updated_rules: RuleEngineConfig | null;
  evaluation: FullPhysicsEvaluation | null;
  switch_lens: SpatialLens | null;
  trigger_pareto: boolean;
  focus_node_id: string | null;
}

export interface ScenarioSnapshot {
  id: string;
  name: string;
  tag: string;
  createdAt: number;
  isBaseline?: boolean;
  controlPoints: ControlPoint[];
  edgeTiers: Record<string, RoadTier>;
  summary: EvaluationSummary;
}
