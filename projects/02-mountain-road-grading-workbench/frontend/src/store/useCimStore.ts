import { create } from "zustand";
import { cimApi } from "../api/client";
import { applyElasticSculpt } from "../engine/elasticSculpt";
import { blendParetoControlPoints } from "../engine/paretoBlend";
import { evaluatePhysicsLocal, interpEdgeXYAtS, interpTerrainAtS } from "../engine/physicsClient";
import type {
  BottleneckDiagnostic,
  CampusCIMProject,
  ControlPoint,
  FullPhysicsEvaluation,
  IntentResponse,
  ParetoResponse,
  PrescriptionItem,
  RoadTier,
  RuleEngineConfig,
  ScenarioSnapshot,
  SculptMode,
  SpatialLens,
} from "../types/cim";

interface HistoryEntry {
  controlPoints: ControlPoint[];
  edgeTiers: Record<string, RoadTier>;
}

interface CameraFlyRequest {
  x: number;
  y: number;
  z: number;
  dist?: number;
  nonce: number;
}

interface CimState {
  loading: boolean;
  busy: boolean;
  error: string | null;
  toast: string | null;

  project: CampusCIMProject | null;
  controlPoints: ControlPoint[];
  edgeTiers: Record<string, RoadTier>;
  rules: RuleEngineConfig | null;
  evaluation: FullPhysicsEvaluation | null;

  // Multi-scenario management
  scenarios: ScenarioSnapshot[];
  activeScenarioId: string | null;
  compareScenarioId: string | null;

  // 60fps Convex Pareto Manifold
  pareto: ParetoResponse | null;
  paretoBary: [number, number, number];
  lastBottlenecks: BottleneckDiagnostic[];

  // Spatial studio & interaction controls
  activeLens: SpatialLens;
  sculptMode: SculptMode;
  interactionTool: "select" | "add_pi";
  cameraMode: "3d" | "2d";
  verticalExaggeration: number;

  showContours: boolean;
  showCurtains: boolean;
  showSitePads: boolean;
  showRedlines: boolean;

  selectedCorridorId: string | null;
  selectedEdgeId: string | null;
  selectedCpId: string | null;
  profileOpen: boolean;
  rightTab: "diagnosis" | "sculpt" | "pareto";

  intentModalOpen: boolean;
  ruleModalOpen: boolean;
  cameraFly: CameraFlyRequest | null;

  // Undo / Redo
  undoStack: HistoryEntry[];
  redoStack: HistoryEntry[];
  dragSnapshot: ControlPoint[] | null;

  // Actions
  initProject: () => Promise<void>;
  reloadCad: (file?: File) => Promise<void>;
  setToast: (msg: string | null) => void;
  setActiveLens: (lens: SpatialLens) => void;
  setSculptMode: (mode: SculptMode) => void;
  setInteractionTool: (tool: "select" | "add_pi") => void;
  setCameraMode: (mode: "3d" | "2d") => void;
  setVerticalExaggeration: (v: number) => void;
  toggleLayer: (key: "showContours" | "showCurtains" | "showSitePads" | "showRedlines") => void;
  setProfileOpen: (open: boolean) => void;
  setRightTab: (tab: "diagnosis" | "sculpt" | "pareto") => void;
  setIntentModalOpen: (open: boolean) => void;
  setRuleModalOpen: (open: boolean) => void;

  selectCorridor: (corridorId: string | null) => void;
  selectEdge: (edgeId: string | null) => void;
  selectCp: (cpId: string | null) => void;
  flyToPoint: (x: number, y: number, z: number, dist?: number) => void;
  flyToSubsegment: (edgeId: string, sMid?: number) => void;
  flyToNode: (nodeId: string) => void;

  // Direct manipulation & sculpting
  beginDragCp: () => void;
  dragCpToZ: (cpId: string, targetZ: number) => void;
  endDragCp: () => void;
  setCpElevation: (cpId: string, newZ: number, pushHistory?: boolean) => void;
  toggleLockCp: (cpId: string) => void;
  snapCpToTerrain: (cpId: string) => void;
  deleteCp: (cpId: string) => void;
  addControlPointAtNode: (nodeId: string) => void;
  addEdgePI: (edgeId: string, stationM: number, initialZ?: number) => void;
  seedCorridorMissingNodes: (corridorId: string) => void;

  setEdgeTier: (edgeId: string, tier: RoadTier) => void;
  updateRules: (nextRules: RuleEngineConfig) => void;

  // Optimization, Prescriptions, Auto-PI, Pareto, Intent
  refreshServerEvaluation: () => Promise<void>;
  applyPrescription: (rx: PrescriptionItem) => Promise<void>;
  runOptimize: (opts: {
    scope: "corridor" | "corridor_auto_seed" | "designed_network" | "full_network";
    preset: "compliance_min_change" | "earthwork_balance" | "campus_comfort" | "custom";
    w_earthwork?: number;
    w_keep_design?: number;
    w_smoothness?: number;
    w_site_tie?: number;
    enforce_min_grade?: boolean;
    max_cut_m?: number | null;
    max_fill_m?: number | null;
  }) => Promise<void>;
  generatePareto: (opts: {
    scope: "corridor" | "corridor_auto_seed" | "designed_network" | "full_network";
    enforce_min_grade?: boolean;
    max_cut_m?: number | null;
    max_fill_m?: number | null;
  }) => Promise<void>;
  scrubParetoBary: (bary: [number, number, number]) => void;
  commitParetoScenario: (name?: string) => void;
  runAutoPI: (corridorId: string, targetMaxGradePct?: number) => Promise<void>;
  runIntent: (command: string) => Promise<IntentResponse>;

  // Scenario snapshots & Undo/Redo
  saveCurrentAsScenario: (name: string, tag?: string) => void;
  activateScenario: (id: string) => void;
  setCompareScenario: (id: string | null) => void;
  deleteScenario: (id: string) => void;
  resetToCadBaseline: () => void;
  undo: () => void;
  redo: () => void;
  exportCsv: () => Promise<void>;
}

const cloneCps = (cps: ControlPoint[]) => cps.map((c) => ({ ...c }));

function recomputeLocal(
  project: CampusCIMProject,
  controlPoints: ControlPoint[],
  edgeTiers: Record<string, RoadTier>,
  rules: RuleEngineConfig,
  prevPrescriptions: PrescriptionItem[]
): FullPhysicsEvaluation {
  return evaluatePhysicsLocal(
    project.nodes,
    project.edges,
    project.corridors,
    controlPoints,
    project.site_pads,
    edgeTiers,
    rules,
    prevPrescriptions
  );
}

export const useCimStore = create<CimState>((set, get) => ({
  loading: false,
  busy: false,
  error: null,
  toast: null,

  project: null,
  controlPoints: [],
  edgeTiers: {},
  rules: null,
  evaluation: null,

  scenarios: [],
  activeScenarioId: null,
  compareScenarioId: null,

  pareto: null,
  paretoBary: [0.34, 0.33, 0.33],
  lastBottlenecks: [],

  activeLens: "slope",
  sculptMode: "elastic",
  interactionTool: "select",
  cameraMode: "3d",
  verticalExaggeration: 2.0,

  showContours: true,
  showCurtains: true,
  showSitePads: false,
  showRedlines: true,

  selectedCorridorId: null,
  selectedEdgeId: null,
  selectedCpId: null,
  profileOpen: true,
  rightTab: "diagnosis",

  intentModalOpen: false,
  ruleModalOpen: false,
  cameraFly: null,

  undoStack: [],
  redoStack: [],
  dragSnapshot: null,

  setToast: (msg) => set({ toast: msg }),
  setActiveLens: (lens) =>
    set((st) => ({
      activeLens: lens,
      showSitePads: lens === "geotech" ? true : st.showSitePads,
    })),
  setSculptMode: (mode) => set({ sculptMode: mode }),
  setInteractionTool: (tool) => set({ interactionTool: tool }),
  setCameraMode: (mode) => set({ cameraMode: mode }),
  setVerticalExaggeration: (v) => set({ verticalExaggeration: v }),
  toggleLayer: (key) => set((st) => ({ [key]: !st[key] } as Partial<CimState>)),
  setProfileOpen: (open) => set({ profileOpen: open }),
  setRightTab: (tab) => set({ rightTab: tab }),
  setIntentModalOpen: (open) => set({ intentModalOpen: open }),
  setRuleModalOpen: (open) => set({ ruleModalOpen: open }),

  initProject: async () => {
    set({ loading: true, error: null });
    try {
      const proj = await cimApi.fetchProject();
      const edgeTiers: Record<string, RoadTier> = {};
      for (const e of proj.edges) edgeTiers[e.id] = e.tier;

      // Pick the richest designed corridor as initial selection for the 2D profile
      const designedByCorr = new Map<string, number>();
      for (const s of proj.evaluation.subsegments) {
        if (s.mode === "designed") {
          designedByCorr.set(s.corridor_id, (designedByCorr.get(s.corridor_id) ?? 0) + 1);
        }
      }
      const bestCorr =
        proj.corridors
          .slice()
          .sort((a, b) => (designedByCorr.get(b.id) ?? 0) - (designedByCorr.get(a.id) ?? 0))[0]
          ?.id ?? proj.corridors[0]?.id ?? null;

      const baseline: ScenarioSnapshot = {
        id: "baseline-cad",
        name: "原始 CAD 方案",
        tag: "CAD 基准",
        createdAt: Date.now(),
        isBaseline: true,
        controlPoints: cloneCps(proj.control_points),
        edgeTiers: { ...edgeTiers },
        summary: proj.evaluation.summary,
      };

      set({
        loading: false,
        project: proj,
        controlPoints: cloneCps(proj.control_points),
        edgeTiers,
        rules: proj.rules,
        evaluation: proj.evaluation,
        scenarios: [baseline],
        activeScenarioId: baseline.id,
        compareScenarioId: null,
        selectedCorridorId: bestCorr,
        undoStack: [],
        redoStack: [],
      });
    } catch (e) {
      set({ loading: false, error: e instanceof Error ? e.message : String(e) });
    }
  },

  reloadCad: async (file?: File) => {
    set({ busy: true, error: null });
    try {
      const proj = await cimApi.reloadCad(file);
      const edgeTiers: Record<string, RoadTier> = {};
      for (const e of proj.edges) edgeTiers[e.id] = e.tier;
      const baseline: ScenarioSnapshot = {
        id: "baseline-cad",
        name: "原始 CAD 方案",
        tag: "CAD 基准",
        createdAt: Date.now(),
        isBaseline: true,
        controlPoints: cloneCps(proj.control_points),
        edgeTiers: { ...edgeTiers },
        summary: proj.evaluation.summary,
      };
      set({
        busy: false,
        project: proj,
        controlPoints: cloneCps(proj.control_points),
        edgeTiers,
        rules: proj.rules,
        evaluation: proj.evaluation,
        scenarios: [baseline],
        activeScenarioId: baseline.id,
        compareScenarioId: null,
        pareto: null,
        toast: `已重新加载底图：${proj.meta.source_file}`,
      });
    } catch (e) {
      set({ busy: false, toast: e instanceof Error ? e.message : "重载失败" });
    }
  },

  selectCorridor: (corridorId) =>
    set({ selectedCorridorId: corridorId, profileOpen: corridorId ? true : get().profileOpen }),

  selectEdge: (edgeId) => {
    const { project } = get();
    if (!project || !edgeId) {
      set({ selectedEdgeId: null });
      return;
    }
    const edge = project.edges.find((e) => e.id === edgeId);
    set({
      selectedEdgeId: edgeId,
      selectedCorridorId: edge?.corridor_id ?? get().selectedCorridorId,
      profileOpen: true,
    });
  },

  selectCp: (cpId) => {
    const { project, controlPoints } = get();
    if (!cpId) {
      set({ selectedCpId: null });
      return;
    }
    const cp = controlPoints.find((c) => c.id === cpId);
    let corrId = get().selectedCorridorId;
    if (project && cp) {
      if (cp.edge_id) {
        const e = project.edges.find((x) => x.id === cp.edge_id);
        if (e) corrId = e.corridor_id;
      } else if (cp.node_id) {
        const c = project.corridors.find((x) => x.node_ids.includes(cp.node_id!));
        if (c) corrId = c.id;
      }
    }
    set({ selectedCpId: cpId, selectedCorridorId: corrId });
  },

  flyToPoint: (x, y, z, dist = 160) =>
    set({ cameraFly: { x, y, z, dist, nonce: Date.now() + Math.random() } }),

  flyToSubsegment: (edgeId, sMid) => {
    const { project, evaluation } = get();
    if (!project) return;
    const edge = project.edges.find((e) => e.id === edgeId);
    if (!edge) return;
    const s = sMid ?? edge.length_m * 0.5;
    const [x, y] = interpEdgeXYAtS(edge, s);
    const sub = evaluation?.subsegments.find(
      (u) => u.edge_id === edgeId && s >= u.s_start - 0.5 && s <= u.s_end + 0.5
    );
    const z = sub
      ? 0.5 * (sub.z_start + sub.z_end)
      : interpTerrainAtS(edge, s);
    set({
      selectedEdgeId: edgeId,
      selectedCorridorId: edge.corridor_id,
      profileOpen: true,
      cameraFly: { x, y, z, dist: 155, nonce: Date.now() + Math.random() },
    });
  },

  flyToNode: (nodeId) => {
    const { project, controlPoints } = get();
    if (!project) return;
    const nd = project.nodes.find((n) => n.id === nodeId);
    if (!nd) return;
    const cp = controlPoints.find((c) => c.node_id === nodeId);
    const corr = project.corridors.find((c) => c.node_ids.includes(nodeId));
    set({
      selectedCpId: cp?.id ?? get().selectedCpId,
      selectedCorridorId: corr?.id ?? get().selectedCorridorId,
      profileOpen: true,
      cameraFly: {
        x: nd.x,
        y: nd.y,
        z: cp?.design_z ?? nd.terrain_z,
        dist: 130,
        nonce: Date.now() + Math.random(),
      },
    });
  },

  beginDragCp: () => {
    const { controlPoints } = get();
    set({ dragSnapshot: cloneCps(controlPoints) });
  },

  dragCpToZ: (cpId, targetZ) => {
    const { project, dragSnapshot, controlPoints, edgeTiers, rules, sculptMode, evaluation } = get();
    if (!project || !rules) return;
    const base = dragSnapshot ?? controlPoints;
    let nextCps: ControlPoint[];
    if (sculptMode === "elastic") {
      nextCps = applyElasticSculpt(base, cpId, targetZ, project.edges, edgeTiers, rules);
    } else {
      nextCps = base.map((c) =>
        c.id === cpId && !c.locked
          ? {
              ...c,
              design_z: Math.round(targetZ * 1000) / 1000,
              source: c.source === "cad" ? "user" : c.source,
            }
          : { ...c }
      );
    }
    const nextEval = recomputeLocal(project, nextCps, edgeTiers, rules, evaluation?.prescriptions ?? []);
    set({ controlPoints: nextCps, evaluation: nextEval, activeScenarioId: null });
  },

  endDragCp: () => {
    const { dragSnapshot, edgeTiers, undoStack } = get();
    if (dragSnapshot) {
      set({
        undoStack: [...undoStack.slice(-29), { controlPoints: dragSnapshot, edgeTiers: { ...edgeTiers } }],
        redoStack: [],
        dragSnapshot: null,
      });
      // Refresh prescriptions asynchronously from authoritative backend
      void get().refreshServerEvaluation();
    }
  },

  setCpElevation: (cpId, newZ, pushHistory = true) => {
    const { project, controlPoints, edgeTiers, rules, sculptMode, evaluation, undoStack } = get();
    if (!project || !rules) return;
    const nextCps =
      sculptMode === "elastic"
        ? applyElasticSculpt(controlPoints, cpId, newZ, project.edges, edgeTiers, rules)
        : controlPoints.map((c) =>
            c.id === cpId && !c.locked
              ? {
                  ...c,
                  design_z: Math.round(newZ * 1000) / 1000,
                  source: c.source === "cad" ? "user" : c.source,
                }
              : { ...c }
          );
    const nextEval = recomputeLocal(project, nextCps, edgeTiers, rules, evaluation?.prescriptions ?? []);
    set({
      controlPoints: nextCps,
      evaluation: nextEval,
      activeScenarioId: null,
      undoStack: pushHistory
        ? [...undoStack.slice(-29), { controlPoints: cloneCps(controlPoints), edgeTiers: { ...edgeTiers } }]
        : undoStack,
      redoStack: pushHistory ? [] : get().redoStack,
    });
  },

  toggleLockCp: (cpId) => {
    const { controlPoints } = get();
    set({
      controlPoints: controlPoints.map((c) => (c.id === cpId ? { ...c, locked: !c.locked } : c)),
    });
  },

  snapCpToTerrain: (cpId) => {
    const cp = get().controlPoints.find((c) => c.id === cpId);
    if (!cp || cp.locked) return;
    get().setCpElevation(cpId, cp.terrain_z, true);
  },

  deleteCp: (cpId) => {
    const { project, controlPoints, edgeTiers, rules, evaluation, undoStack } = get();
    if (!project || !rules) return;
    const nextCps = controlPoints.filter((c) => c.id !== cpId);
    const nextEval = recomputeLocal(project, nextCps, edgeTiers, rules, evaluation?.prescriptions ?? []);
    set({
      controlPoints: nextCps,
      evaluation: nextEval,
      selectedCpId: get().selectedCpId === cpId ? null : get().selectedCpId,
      activeScenarioId: null,
      undoStack: [...undoStack.slice(-29), { controlPoints: cloneCps(controlPoints), edgeTiers: { ...edgeTiers } }],
      redoStack: [],
      toast: `已移除控制点 ${cpId}`,
    });
  },

  addControlPointAtNode: (nodeId) => {
    const { project, controlPoints, edgeTiers, rules, evaluation, undoStack } = get();
    if (!project || !rules) return;
    if (controlPoints.some((c) => c.kind === "node" && c.node_id === nodeId)) {
      const ex = controlPoints.find((c) => c.kind === "node" && c.node_id === nodeId)!;
      set({ selectedCpId: ex.id });
      return;
    }
    const nd = project.nodes.find((n) => n.id === nodeId);
    if (!nd) return;
    const newCp: ControlPoint = {
      id: `CP_${nd.id}`,
      kind: "node",
      node_id: nd.id,
      x: nd.x,
      y: nd.y,
      terrain_z: nd.terrain_z,
      design_z: nd.terrain_z,
      orig_design_z: null,
      source: "user",
      locked: false,
      label: nd.gate_label ?? `${nd.id}(人工补点)`,
    };
    const nextCps = [...cloneCps(controlPoints), newCp];
    const nextEval = recomputeLocal(project, nextCps, edgeTiers, rules, evaluation?.prescriptions ?? []);
    set({
      controlPoints: nextCps,
      evaluation: nextEval,
      selectedCpId: newCp.id,
      activeScenarioId: null,
      undoStack: [...undoStack.slice(-29), { controlPoints: cloneCps(controlPoints), edgeTiers: { ...edgeTiers } }],
      redoStack: [],
      toast: `已在路口 ${nd.id} 补加设计标高（初值 ${nd.terrain_z.toFixed(2)}m）`,
    });
  },

  addEdgePI: (edgeId, stationM, initialZ) => {
    const { project, controlPoints, edgeTiers, rules, evaluation, undoStack } = get();
    if (!project || !rules) return;
    const edge = project.edges.find((e) => e.id === edgeId);
    if (!edge) return;

    // If clicked near edge start or end (< 6m), snap to topology node instead of creating tiny sliver PI
    if (stationM <= 6.0) {
      get().addControlPointAtNode(edge.u);
      return;
    }
    if (stationM >= edge.length_m - 6.0) {
      get().addControlPointAtNode(edge.v);
      return;
    }

    const [x, y] = interpEdgeXYAtS(edge, stationM);
    const tz = Math.round(interpTerrainAtS(edge, stationM) * 1000) / 1000;
    // If inside an existing designed subsegment, initialize Z on the current design grade line!
    let dz = initialZ ?? tz;
    if (initialZ == null && evaluation) {
      const sub = evaluation.subsegments.find(
        (s) => s.edge_id === edgeId && s.mode === "designed" && stationM >= s.s_start && stationM <= s.s_end
      );
      if (sub) {
        const f = (stationM - sub.s_start) / Math.max(sub.length_m, 1e-3);
        dz = Math.round((sub.z_start + f * (sub.z_end - sub.z_start)) * 1000) / 1000;
      }
    }

    const piId = `CP_${edgeId}_U${Date.now().toString().slice(-4)}`;
    const newCp: ControlPoint = {
      id: piId,
      kind: "edge_pi",
      edge_id: edgeId,
      station_m: Math.round(stationM * 100) / 100,
      x: Math.round(x * 1000) / 1000,
      y: Math.round(y * 1000) / 1000,
      terrain_z: tz,
      design_z: dz,
      orig_design_z: null,
      source: "user",
      locked: false,
      label: `${edgeId} 变坡点 K+${Math.round(stationM)}`,
    };
    const nextCps = [...cloneCps(controlPoints), newCp];
    const nextEval = recomputeLocal(project, nextCps, edgeTiers, rules, evaluation?.prescriptions ?? []);
    set({
      controlPoints: nextCps,
      evaluation: nextEval,
      selectedCpId: newCp.id,
      selectedEdgeId: edgeId,
      selectedCorridorId: edge.corridor_id,
      profileOpen: true,
      activeScenarioId: null,
      undoStack: [...undoStack.slice(-29), { controlPoints: cloneCps(controlPoints), edgeTiers: { ...edgeTiers } }],
      redoStack: [],
      toast: `已在 ${edgeId} (+${stationM.toFixed(1)}m) 插入新变坡点`,
    });
  },

  seedCorridorMissingNodes: (corridorId) => {
    const { project, controlPoints, edgeTiers, rules, evaluation, undoStack } = get();
    if (!project || !rules) return;
    const corr = project.corridors.find((c) => c.id === corridorId);
    if (!corr) return;
    const existing = new Set(controlPoints.filter((c) => c.kind === "node").map((c) => c.node_id));
    const nextCps = cloneCps(controlPoints);
    let added = 0;
    for (const nid of corr.node_ids) {
      if (existing.has(nid)) continue;
      const nd = project.nodes.find((n) => n.id === nid);
      if (!nd) continue;
      nextCps.push({
        id: `CP_${nd.id}`,
        kind: "node",
        node_id: nd.id,
        x: nd.x,
        y: nd.y,
        terrain_z: nd.terrain_z,
        design_z: nd.terrain_z,
        orig_design_z: null,
        source: "user",
        locked: nd.is_municipal_gate,
        label: nd.gate_label ?? `${nd.id}(贴地补点)`,
      });
      existing.add(nid);
      added++;
    }
    if (added === 0) {
      set({ toast: "该路线所有拓扑节点均已具备控制标高" });
      return;
    }
    const nextEval = recomputeLocal(project, nextCps, edgeTiers, rules, evaluation?.prescriptions ?? []);
    set({
      controlPoints: nextCps,
      evaluation: nextEval,
      activeScenarioId: null,
      undoStack: [...undoStack.slice(-29), { controlPoints: cloneCps(controlPoints), edgeTiers: { ...edgeTiers } }],
      redoStack: [],
      toast: `已沿 ${corr.name} 按原地形补齐 ${added} 个缺失节点`,
    });
  },

  setEdgeTier: (edgeId, tier) => {
    const { project, controlPoints, edgeTiers, rules, evaluation, undoStack } = get();
    if (!project || !rules) return;
    const nextTiers = { ...edgeTiers, [edgeId]: tier };
    const nextEval = recomputeLocal(project, controlPoints, nextTiers, rules, evaluation?.prescriptions ?? []);
    set({
      edgeTiers: nextTiers,
      evaluation: nextEval,
      undoStack: [...undoStack.slice(-29), { controlPoints: cloneCps(controlPoints), edgeTiers: { ...edgeTiers } }],
      redoStack: [],
    });
  },

  updateRules: (nextRules) => {
    const { project, controlPoints, edgeTiers, evaluation } = get();
    if (!project) return;
    const nextEval = recomputeLocal(project, controlPoints, edgeTiers, nextRules, evaluation?.prescriptions ?? []);
    set({ rules: nextRules, evaluation: nextEval });
    void get().refreshServerEvaluation();
  },

  refreshServerEvaluation: async () => {
    const { controlPoints, edgeTiers, rules } = get();
    if (!rules) return;
    try {
      const ev = await cimApi.evaluate({
        control_points: controlPoints,
        edge_tiers: edgeTiers,
        rules,
        include_prescriptions: true,
      });
      set({ evaluation: ev });
    } catch {
      // Keep local evaluation seamlessly
    }
  },

  applyPrescription: async (rx) => {
    const { controlPoints, edgeTiers, undoStack } = get();
    if (rx.kind === "auto_pi_seed" && rx.target_corridor_id) {
      await get().runAutoPI(rx.target_corridor_id, 6.0);
      return;
    }
    if (!rx.patch_control_points.length) return;
    const { project, rules } = get();
    if (!project || !rules) return;
    const nextCps = cloneCps(rx.patch_control_points);
    const nextEval = recomputeLocal(project, nextCps, edgeTiers, rules, []);
    set({
      controlPoints: nextCps,
      evaluation: nextEval,
      selectedCpId: rx.target_cp_id ?? get().selectedCpId,
      selectedCorridorId: rx.target_corridor_id ?? get().selectedCorridorId,
      activeScenarioId: null,
      undoStack: [...undoStack.slice(-29), { controlPoints: cloneCps(controlPoints), edgeTiers: { ...edgeTiers } }],
      redoStack: [],
      toast: `已应用手术级处方：${rx.title}`,
    });
    if (rx.target_node_id) get().flyToNode(rx.target_node_id);
    await get().refreshServerEvaluation();
  },

  runOptimize: async (opts) => {
    const { controlPoints, edgeTiers, rules, selectedCorridorId, undoStack } = get();
    if (!rules) return;
    set({ busy: true });
    try {
      const res = await cimApi.optimize({
        control_points: controlPoints,
        edge_tiers: edgeTiers,
        rules,
        scope: opts.scope,
        corridor_id: selectedCorridorId,
        preset: opts.preset,
        w_earthwork: opts.w_earthwork,
        w_keep_design: opts.w_keep_design,
        w_smoothness: opts.w_smoothness,
        w_site_tie: opts.w_site_tie,
        enforce_max_grade: true,
        enforce_min_grade: opts.enforce_min_grade ?? true,
        max_cut_m: opts.max_cut_m,
        max_fill_m: opts.max_fill_m,
      });

      const presetNames: Record<string, string> = {
        compliance_min_change: "合规最小改动方案",
        earthwork_balance: "土方均衡优先方案",
        campus_comfort: "校园慢行平顺方案",
        custom: "自定义优化方案",
      };
      const snap: ScenarioSnapshot = {
        id: `sc-${Date.now()}`,
        name: `${presetNames[opts.preset]} #${get().scenarios.length}`,
        tag: opts.preset === "earthwork_balance" ? "土方优先" : opts.preset === "campus_comfort" ? "慢行平顺" : "合规优先",
        createdAt: Date.now(),
        controlPoints: cloneCps(res.control_points),
        edgeTiers: { ...edgeTiers },
        summary: res.evaluation.summary,
      };

      set({
        busy: false,
        controlPoints: cloneCps(res.control_points),
        evaluation: res.evaluation,
        lastBottlenecks: res.bottlenecks,
        scenarios: [...get().scenarios, snap],
        activeScenarioId: snap.id,
        compareScenarioId: "baseline-cad",
        undoStack: [...undoStack.slice(-29), { controlPoints: cloneCps(controlPoints), edgeTiers: { ...edgeTiers } }],
        redoStack: [],
        toast: res.message,
      });
    } catch (e) {
      set({ busy: false, toast: e instanceof Error ? e.message : "求解失败" });
    }
  },

  generatePareto: async (opts) => {
    const { controlPoints, edgeTiers, rules, selectedCorridorId, project, undoStack } = get();
    if (!rules || !project) return;
    set({ busy: true });
    try {
      const res = await cimApi.pareto({
        control_points: controlPoints,
        edge_tiers: edgeTiers,
        rules,
        scope: opts.scope,
        corridor_id: selectedCorridorId,
        enforce_min_grade: opts.enforce_min_grade ?? true,
        max_cut_m: opts.max_cut_m,
        max_fill_m: opts.max_fill_m,
      });
      if (!res.success || !res.anchors.length) {
        set({ busy: false, toast: res.message });
        return;
      }
      const initBary: [number, number, number] = [0.34, 0.33, 0.33];
      const blended = blendParetoControlPoints(res, initBary);
      const nextEval = recomputeLocal(project, blended, edgeTiers, rules, get().evaluation?.prescriptions ?? []);
      set({
        busy: false,
        pareto: res,
        paretoBary: initBary,
        lastBottlenecks: res.bottlenecks,
        controlPoints: blended,
        evaluation: nextEval,
        compareScenarioId: "baseline-cad",
        activeScenarioId: null,
        undoStack: [...undoStack.slice(-29), { controlPoints: cloneCps(controlPoints), edgeTiers: { ...edgeTiers } }],
        redoStack: [],
        toast: res.message,
      });
    } catch (e) {
      set({ busy: false, toast: e instanceof Error ? e.message : "帕累托流形生成失败" });
    }
  },

  scrubParetoBary: (bary) => {
    const { pareto, project, edgeTiers, rules, evaluation } = get();
    if (!pareto || !project || !rules) return;
    const blended = blendParetoControlPoints(pareto, bary);
    const nextEval = recomputeLocal(project, blended, edgeTiers, rules, evaluation?.prescriptions ?? []);
    set({
      paretoBary: bary,
      controlPoints: blended,
      evaluation: nextEval,
      activeScenarioId: null,
    });
  },

  commitParetoScenario: (name) => {
    const { paretoBary, controlPoints, edgeTiers, evaluation, scenarios } = get();
    if (!evaluation) return;
    const [wE, wC, wF] = paretoBary.map((x) => Math.round(x * 100));
    const snap: ScenarioSnapshot = {
      id: `pareto-${Date.now()}`,
      name: name ?? `帕累托流形 (土${wE}/顺${wC}/原${wF})`,
      tag: "帕累托解",
      createdAt: Date.now(),
      controlPoints: cloneCps(controlPoints),
      edgeTiers: { ...edgeTiers },
      summary: evaluation.summary,
    };
    set({
      scenarios: [...scenarios, snap],
      activeScenarioId: snap.id,
      compareScenarioId: "baseline-cad",
      toast: `已保存方案：${snap.name}`,
    });
  },

  runAutoPI: async (corridorId, targetMaxGradePct = 6.0) => {
    const { controlPoints, edgeTiers, rules, undoStack } = get();
    if (!rules) return;
    set({ busy: true });
    try {
      const res = await cimApi.autoPI({
        corridor_id: corridorId,
        control_points: controlPoints,
        edge_tiers: edgeTiers,
        rules,
        target_max_grade_pct: targetMaxGradePct,
      });
      set({
        busy: false,
        controlPoints: cloneCps(res.control_points),
        evaluation: res.evaluation,
        selectedCorridorId: corridorId,
        profileOpen: true,
        activeScenarioId: null,
        undoStack: [...undoStack.slice(-29), { controlPoints: cloneCps(controlPoints), edgeTiers: { ...edgeTiers } }],
        redoStack: [],
        toast: res.message,
      });
    } catch (e) {
      set({ busy: false, toast: e instanceof Error ? e.message : "智能分坡失败" });
    }
  },

  runIntent: async (command) => {
    const { controlPoints, edgeTiers, rules, selectedCorridorId, undoStack } = get();
    if (!rules) {
      return {
        understood: false,
        summary: "项目尚未加载完成",
        actions: [],
        updated_control_points: null,
        updated_edge_tiers: null,
        updated_rules: null,
        evaluation: null,
        switch_lens: null,
        trigger_pareto: false,
        focus_node_id: null,
      };
    }
    set({ busy: true });
    try {
      const res = await cimApi.intent({
        command,
        control_points: controlPoints,
        edge_tiers: edgeTiers,
        rules,
        active_corridor_id: selectedCorridorId,
      });
      if (res.understood) {
        const nextCps = res.updated_control_points ? cloneCps(res.updated_control_points) : controlPoints;
        const nextTiers = res.updated_edge_tiers ?? edgeTiers;
        const nextRules = res.updated_rules ?? rules;
        set({
          controlPoints: nextCps,
          edgeTiers: nextTiers,
          rules: nextRules,
          evaluation: res.evaluation ?? get().evaluation,
          activeLens: res.switch_lens ?? get().activeLens,
          showSitePads: res.switch_lens === "geotech" ? true : get().showSitePads,
          activeScenarioId: null,
          undoStack: [...undoStack.slice(-29), { controlPoints: cloneCps(controlPoints), edgeTiers: { ...edgeTiers } }],
          redoStack: [],
          toast: res.summary,
        });
        if (res.focus_node_id) get().flyToNode(res.focus_node_id);
        if (res.trigger_pareto) {
          set({ rightTab: "pareto" });
          await get().generatePareto({ scope: "designed_network", enforce_min_grade: true });
        }
      } else {
        set({ toast: res.summary });
      }
      set({ busy: false });
      return res;
    } catch (e) {
      set({ busy: false, toast: e instanceof Error ? e.message : "意图执行失败" });
      throw e;
    }
  },

  saveCurrentAsScenario: (name, tag = "自定义") => {
    const { controlPoints, edgeTiers, evaluation, scenarios } = get();
    if (!evaluation) return;
    const snap: ScenarioSnapshot = {
      id: `custom-${Date.now()}`,
      name,
      tag,
      createdAt: Date.now(),
      controlPoints: cloneCps(controlPoints),
      edgeTiers: { ...edgeTiers },
      summary: evaluation.summary,
    };
    set({
      scenarios: [...scenarios, snap],
      activeScenarioId: snap.id,
      toast: `已保存快照：${name}`,
    });
  },

  activateScenario: (id) => {
    const { scenarios, project, rules, evaluation } = get();
    const sc = scenarios.find((s) => s.id === id);
    if (!sc || !project || !rules) return;
    const nextCps = cloneCps(sc.controlPoints);
    const nextTiers = { ...sc.edgeTiers };
    const nextEval = recomputeLocal(project, nextCps, nextTiers, rules, evaluation?.prescriptions ?? []);
    set({
      controlPoints: nextCps,
      edgeTiers: nextTiers,
      evaluation: nextEval,
      activeScenarioId: sc.id,
      toast: `已切换至方案：${sc.name}`,
    });
  },

  setCompareScenario: (id) => set({ compareScenarioId: id }),

  deleteScenario: (id) =>
    set((st) => ({
      scenarios: st.scenarios.filter((s) => s.id !== id || s.isBaseline),
      compareScenarioId: st.compareScenarioId === id ? null : st.compareScenarioId,
      activeScenarioId: st.activeScenarioId === id ? null : st.activeScenarioId,
    })),

  resetToCadBaseline: () => {
    const baseline = get().scenarios.find((s) => s.isBaseline);
    if (baseline) get().activateScenario(baseline.id);
  },

  undo: () => {
    const { undoStack, redoStack, controlPoints, edgeTiers, project, rules, evaluation } = get();
    if (!undoStack.length || !project || !rules) return;
    const prev = undoStack[undoStack.length - 1];
    const nextEval = recomputeLocal(project, prev.controlPoints, prev.edgeTiers, rules, evaluation?.prescriptions ?? []);
    set({
      controlPoints: cloneCps(prev.controlPoints),
      edgeTiers: { ...prev.edgeTiers },
      evaluation: nextEval,
      undoStack: undoStack.slice(0, -1),
      redoStack: [...redoStack.slice(-29), { controlPoints: cloneCps(controlPoints), edgeTiers: { ...edgeTiers } }],
      activeScenarioId: null,
      toast: "已撤销上一步操作",
    });
  },

  redo: () => {
    const { undoStack, redoStack, controlPoints, edgeTiers, project, rules, evaluation } = get();
    if (!redoStack.length || !project || !rules) return;
    const next = redoStack[redoStack.length - 1];
    const nextEval = recomputeLocal(project, next.controlPoints, next.edgeTiers, rules, evaluation?.prescriptions ?? []);
    set({
      controlPoints: cloneCps(next.controlPoints),
      edgeTiers: { ...next.edgeTiers },
      evaluation: nextEval,
      redoStack: redoStack.slice(0, -1),
      undoStack: [...undoStack.slice(-29), { controlPoints: cloneCps(controlPoints), edgeTiers: { ...edgeTiers } }],
      activeScenarioId: null,
      toast: "已重做操作",
    });
  },

  exportCsv: async () => {
    const { controlPoints, edgeTiers, rules } = get();
    if (!rules) return;
    await cimApi.exportCsv({
      control_points: controlPoints,
      edge_tiers: edgeTiers,
      rules,
    });
    set({ toast: "已导出道路坡度合规与土方核算 CSV 报告" });
  },
}));
