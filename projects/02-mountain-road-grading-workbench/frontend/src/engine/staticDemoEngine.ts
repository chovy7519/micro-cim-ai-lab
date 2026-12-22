import { evaluatePhysicsLocal, interpEdgeXYAtS, interpTerrainAtS } from "./physicsClient";
import type {
  AutoPIResponse,
  BottleneckDiagnostic,
  CampusCIMProject,
  ControlPoint,
  FullPhysicsEvaluation,
  IntentAction,
  IntentResponse,
  OptimizeResponse,
  ParetoAnchor,
  ParetoResponse,
  PrescriptionItem,
  RoadEdge,
  RoadNode,
  RoadTier,
  RuleEngineConfig,
} from "../types/cim";

interface PrecomputedOptCompact {
  success: boolean;
  message: string;
  solve_ms: number;
  control_points: ControlPoint[];
  bottlenecks: BottleneckDiagnostic[];
}

interface StaticPresetsBundle {
  pareto: Record<string, ParetoResponse>;
  optimize: Record<string, Record<string, PrecomputedOptCompact>>;
}

let cachedProject: CampusCIMProject | null = null;
let cachedPresets: StaticPresetsBundle | null = null;

async function ensurePresets(): Promise<StaticPresetsBundle | null> {
  if (cachedPresets) return cachedPresets;
  try {
    const res = await fetch("./data/demo_presets.json");
    if (res.ok) {
      cachedPresets = (await res.json()) as StaticPresetsBundle;
      return cachedPresets;
    }
  } catch {
    // Fallback to pure-TS solver
  }
  return null;
}

export async function loadStaticProject(): Promise<CampusCIMProject> {
  const res = await fetch("./data/demo_project.json");
  if (!res.ok) {
    throw new Error(`加载离线示范区数据失败 (${res.status})`);
  }
  const proj = (await res.json()) as CampusCIMProject;
  cachedProject = proj;
  void ensurePresets();
  return proj;
}

function scalarRiskEnergy(ev: FullPhysicsEvaluation): number {
  const s = ev.summary;
  const violation =
    s.extreme_count * 400 +
    s.over_limit_count * 220 +
    s.drainage_warn_count * 90 +
    s.comfort_warn_count * 25 +
    s.ponding_trap_count * 140 +
    s.cliff_warning_count * 20;
  const earth = ((s.total_cut_m3 + s.total_fill_m3) / 1000) * 4.5;
  const wall = s.retaining_wall_length_m * 0.4;
  return violation + earth + wall;
}

function generatePrescriptionsLocal(
  proj: CampusCIMProject,
  controlPoints: ControlPoint[],
  edgeTiers: Record<string, RoadTier>,
  rules: RuleEngineConfig,
  currentEval: FullPhysicsEvaluation,
  topK = 5
): PrescriptionItem[] {
  const baseEnergy = scalarRiskEnergy(currentEval);
  const cpIndex = new Map<string, number>();
  controlPoints.forEach((c, i) => cpIndex.set(c.id, i));

  const candIds = new Set<string>();
  const cpCorr = new Map<string, string>();
  for (const sub of currentEval.subsegments) {
    if (sub.mode !== "designed") continue;
    if (sub.start_cp_id) cpCorr.set(sub.start_cp_id, sub.corridor_id);
    if (sub.end_cp_id) cpCorr.set(sub.end_cp_id, sub.corridor_id);
    if (
      sub.status !== "ok" ||
      sub.max_cut_m > rules.retaining_wall_threshold_m ||
      sub.max_fill_m > rules.retaining_wall_threshold_m
    ) {
      if (sub.start_cp_id) candIds.add(sub.start_cp_id);
      if (sub.end_cp_id) candIds.add(sub.end_cp_id);
    }
  }
  for (const t of currentEval.hydrology.ponding_traps) {
    if (t.cp_id) candIds.add(t.cp_id);
  }

  const out: PrescriptionItem[] = [];
  const offsets = [-2.0, -1.0, -0.5, 0.5, 1.0, 2.0];

  for (const cpId of candIds) {
    const idx = cpIndex.get(cpId);
    if (idx == null) continue;
    const cp = controlPoints[idx];
    if (cp.locked) continue;

    let bestZ = cp.design_z;
    let bestE = baseEnergy;
    let bestEv = currentEval;

    const testZs = offsets.map((d) => Math.round((cp.design_z + d) * 100) / 100);
    if (Math.abs(cp.terrain_z - cp.design_z) > 0.35) {
      testZs.push(Math.round(cp.terrain_z * 100) / 100);
    }

    for (const tz of testZs) {
      const trial = controlPoints.map((c) => ({ ...c }));
      trial[idx].design_z = tz;
      const ev = evaluatePhysicsLocal(
        proj.nodes,
        proj.edges,
        proj.corridors,
        trial,
        proj.site_pads,
        edgeTiers,
        rules,
        []
      );
      const eVal = scalarRiskEnergy(ev);
      if (eVal < bestE - 2.0) {
        bestE = eVal;
        bestZ = tz;
        bestEv = ev;
      }
    }

    if (bestE < baseEnergy - 2.0) {
      const dz = Math.round((bestZ - cp.design_z) * 100) / 100;
      const patch = controlPoints.map((c) => ({ ...c }));
      patch[idx].design_z = bestZ;
      if (patch[idx].source === "cad") patch[idx].source = "optimized";

      const isDrain =
        bestEv.summary.ponding_trap_count < currentEval.summary.ponding_trap_count ||
        bestEv.summary.drainage_warn_count < currentEval.summary.drainage_warn_count;

      const impacts: string[] = [];
      const dv =
        currentEval.summary.over_limit_count +
        currentEval.summary.extreme_count -
        (bestEv.summary.over_limit_count + bestEv.summary.extreme_count);
      if (dv > 0) impacts.push(`消除 ${dv} 处超限`);
      const dd = currentEval.summary.drainage_warn_count - bestEv.summary.drainage_warn_count;
      if (dd > 0) impacts.push(`消除 ${dd} 处平坡积水`);
      const dt = currentEval.summary.ponding_trap_count - bestEv.summary.ponding_trap_count;
      if (dt > 0) impacts.push(`消除 ${dt} 处凹点内涝`);
      const dew =
        currentEval.summary.total_cut_m3 +
        currentEval.summary.total_fill_m3 -
        (bestEv.summary.total_cut_m3 + bestEv.summary.total_fill_m3);
      if (dew > 400) impacts.push(`减土方 ${(dew / 1000).toFixed(1)}k m³`);

      out.push({
        id: `RX_${cp.id}`,
        title: `${dz >= 0 ? "抬高" : "压低"} ${cp.label ?? cp.id} ${Math.abs(dz).toFixed(2)}m (→ ${bestZ.toFixed(2)}m)`,
        target_cp_id: cp.id,
        target_node_id: cp.node_id ?? null,
        target_corridor_id: cpCorr.get(cp.id) ?? null,
        kind: isDrain ? "drainage_fix" : "node_adjust",
        current_z: cp.design_z,
        suggested_z: bestZ,
        delta_z: dz,
        impact_summary: impacts.length ? impacts.join(" · ") : `综合风险能量下降 ${(baseEnergy - bestE).toFixed(0)}`,
        leverage_score: Math.round((baseEnergy - bestE) * 10) / 10,
        patch_control_points: patch,
      });
    }
  }

  out.sort((a, b) => b.leverage_score - a.leverage_score);
  return out.slice(0, topK);
}

export function evaluateStatic(params: {
  control_points: ControlPoint[];
  edge_tiers: Record<string, RoadTier>;
  rules: RuleEngineConfig;
  include_prescriptions?: boolean;
}): FullPhysicsEvaluation {
  if (!cachedProject) throw new Error("项目未加载");
  const ev = evaluatePhysicsLocal(
    cachedProject.nodes,
    cachedProject.edges,
    cachedProject.corridors,
    params.control_points,
    cachedProject.site_pads,
    params.edge_tiers,
    params.rules,
    []
  );
  if (params.include_prescriptions) {
    ev.prescriptions = generatePrescriptionsLocal(
      cachedProject,
      params.control_points,
      params.edge_tiers,
      params.rules,
      ev
    );
  }
  return ev;
}

function sameBaselineConditions(
  proj: CampusCIMProject,
  cps: ControlPoint[],
  edgeTiers: Record<string, RoadTier>,
  rules: RuleEngineConfig,
  enforceMin: boolean,
  maxCut?: number | null,
  maxFill?: number | null
): boolean {
  if (!enforceMin || maxCut != null || maxFill != null) return false;
  if (cps.length !== proj.control_points.length) return false;
  for (let i = 0; i < cps.length; i++) {
    const a = cps[i];
    const b = proj.control_points[i];
    if (a.id !== b.id || a.locked !== b.locked || Math.abs(a.design_z - b.design_z) > 0.02) {
      return false;
    }
  }
  for (const e of proj.edges) {
    if ((edgeTiers[e.id] ?? e.tier) !== e.tier) return false;
  }
  const tiers: RoadTier[] = ["arterial", "secondary", "branch", "pedestrian"];
  for (const t of tiers) {
    if (
      Math.abs(rules.tiers[t].max_grade_pct - proj.rules.tiers[t].max_grade_pct) > 0.01 ||
      Math.abs(rules.tiers[t].min_grade_pct - proj.rules.tiers[t].min_grade_pct) > 0.01
    ) {
      return false;
    }
  }
  return true;
}

function prepareScopeCps(
  proj: CampusCIMProject,
  cps: ControlPoint[],
  scope: "corridor" | "corridor_auto_seed" | "designed_network" | "full_network",
  corridorId?: string | null
): { working: ControlPoint[]; activeEdges: Set<string> } {
  const working = cps.map((c) => ({ ...c }));
  const nodeMap = new Map<string, RoadNode>(proj.nodes.map((n) => [n.id, n]));
  const existingNodeIds = new Set(working.filter((c) => c.kind === "node" && c.node_id).map((c) => c.node_id!));
  const activeEdges = new Set<string>();

  if (scope === "corridor" || scope === "corridor_auto_seed") {
    const corr = proj.corridors.find((c) => c.id === corridorId) ?? proj.corridors[0];
    if (corr) {
      corr.edge_ids.forEach((eid) => activeEdges.add(eid));
      if (scope === "corridor_auto_seed") {
        for (const nid of corr.node_ids) {
          if (!existingNodeIds.has(nid)) {
            const nd = nodeMap.get(nid);
            if (!nd) continue;
            working.push({
              id: `CP_${nid}`,
              kind: "node",
              node_id: nid,
              x: nd.x,
              y: nd.y,
              terrain_z: nd.terrain_z,
              design_z: nd.terrain_z,
              orig_design_z: null,
              source: "optimized",
              locked: nd.is_municipal_gate,
              label: nd.gate_label ?? `${nid}(自动补点)`,
            });
            existingNodeIds.add(nid);
          }
        }
      }
    }
  } else if (scope === "full_network") {
    proj.edges.forEach((e) => activeEdges.add(e.id));
    for (const nd of proj.nodes) {
      if (!existingNodeIds.has(nd.id)) {
        working.push({
          id: `CP_${nd.id}`,
          kind: "node",
          node_id: nd.id,
          x: nd.x,
          y: nd.y,
          terrain_z: nd.terrain_z,
          design_z: nd.terrain_z,
          orig_design_z: null,
          source: "optimized",
          locked: nd.is_municipal_gate,
          label: nd.gate_label ?? `${nd.id}(自动补点)`,
        });
        existingNodeIds.add(nd.id);
      }
    }
  } else {
    proj.edges.forEach((e) => activeEdges.add(e.id));
  }
  return { working, activeEdges };
}

function solvePgsLocal(
  proj: CampusCIMProject,
  working: ControlPoint[],
  activeEdges: Set<string>,
  edgeTiers: Record<string, RoadTier>,
  rules: RuleEngineConfig,
  weights: { earth: number; comfort: number; fidelity: number },
  enforceMin: boolean,
  maxCut?: number | null,
  maxFill?: number | null
): { cps: ControlPoint[]; bottlenecks: BottleneckDiagnostic[] } {
  const next = working.map((c) => ({ ...c }));
  const byId = new Map<string, ControlPoint>(next.map((c) => [c.id, c]));
  const nodeCp = new Map<string, ControlPoint>();
  const edgePis = new Map<string, ControlPoint[]>();
  for (const cp of next) {
    if (cp.kind === "node" && cp.node_id) nodeCp.set(cp.node_id, cp);
    else if (cp.kind === "edge_pi" && cp.edge_id && cp.station_m != null) {
      const arr = edgePis.get(cp.edge_id) ?? [];
      arr.push(cp);
      edgePis.set(cp.edge_id, arr);
    }
  }

  interface SegC {
    edgeId: string;
    corrId: string;
    u: string;
    v: string;
    L: number;
    maxG: number;
    maxDz: number;
    minDz: number;
    sign: number;
  }
  const segs: SegC[] = [];
  const activeCpIds = new Set<string>();

  for (const edge of proj.edges) {
    if (!activeEdges.has(edge.id)) continue;
    const tier = edgeTiers[edge.id] ?? edge.tier;
    const rule = rules.tiers[tier];
    const stations: [number, ControlPoint | null][] = [[0, nodeCp.get(edge.u) ?? null]];
    const pis = (edgePis.get(edge.id) ?? []).slice().sort((a, b) => (a.station_m ?? 0) - (b.station_m ?? 0));
    for (const pi of pis) {
      const sv = pi.station_m ?? 0;
      if (sv > 1 && sv < edge.length_m - 1) stations.push([sv, pi]);
    }
    stations.push([edge.length_m, nodeCp.get(edge.v) ?? null]);

    for (let i = 0; i < stations.length - 1; i++) {
      const [s0, cp0] = stations[i];
      const [s1, cp1] = stations[i + 1];
      const L = s1 - s0;
      if (!cp0 || !cp1 || L < 0.5) continue;
      activeCpIds.add(cp0.id);
      activeCpIds.add(cp1.id);
      const dz0 = cp1.design_z - cp0.design_z;
      const tdz = cp1.terrain_z - cp0.terrain_z;
      const sign = Math.abs(dz0) > 0.02 ? Math.sign(dz0) : tdz >= 0 ? 1 : -1;
      const maxG = rule.max_grade_pct;
      segs.push({
        edgeId: edge.id,
        corrId: edge.corridor_id,
        u: cp0.id,
        v: cp1.id,
        L,
        maxG,
        maxDz: ((maxG - 0.03) / 100) * L,
        minDz: enforceMin ? ((rule.min_grade_pct + 0.02) / 100) * L : 0,
        sign,
      });
    }
  }

  const baseZ = new Map<string, number>(next.map((c) => [c.id, c.design_z]));
  const adj = new Map<string, string[]>();
  for (const s of segs) {
    adj.set(s.u, [...(adj.get(s.u) ?? []), s.v]);
    adj.set(s.v, [...(adj.get(s.v) ?? []), s.u]);
  }

  const wSum = Math.max(1e-6, weights.earth + weights.comfort + weights.fidelity);
  const wE = weights.earth / wSum;
  const wC = weights.comfort / wSum;
  const wF = weights.fidelity / wSum;

  for (let it = 0; it < 140; it++) {
    // 1. Objective gradient pull
    for (const cp of next) {
      if (cp.locked || !activeCpIds.has(cp.id)) continue;
      const origZ = cp.orig_design_z ?? baseZ.get(cp.id) ?? cp.terrain_z;
      const nbrs = adj.get(cp.id) ?? [];
      const avgNbr = nbrs.length
        ? nbrs.reduce((acc, nid) => acc + byId.get(nid)!.design_z, 0) / nbrs.length
        : cp.design_z;
      const target = wE * cp.terrain_z + wC * avgNbr + wF * origZ;
      cp.design_z += (target - cp.design_z) * 0.14;

      if (maxCut != null && cp.design_z < cp.terrain_z - maxCut) {
        cp.design_z = cp.terrain_z - maxCut;
      }
      if (maxFill != null && cp.design_z > cp.terrain_z + maxFill) {
        cp.design_z = cp.terrain_z + maxFill;
      }
    }

    // 2. Hard linear slope slab projection
    for (const s of segs) {
      const u = byId.get(s.u)!;
      const v = byId.get(s.v)!;
      if (u.locked && v.locked) continue;
      const dz = v.design_z - u.design_z;
      let want = dz;
      const effMax = wC > 0.65 ? Math.min(s.maxDz, (0.0595) * s.L) : s.maxDz;
      if (dz > effMax) want = effMax;
      else if (dz < -effMax) want = -effMax;
      else if (enforceMin && s.sign * dz < s.minDz) want = s.sign * s.minDz;

      const corr = want - dz;
      if (Math.abs(corr) < 1e-6) continue;
      if (u.locked) v.design_z += corr;
      else if (v.locked) u.design_z -= corr;
      else {
        u.design_z -= corr * 0.5;
        v.design_z += corr * 0.5;
      }
    }
  }

  for (const cp of next) {
    cp.design_z = Math.round(cp.design_z * 1000) / 1000;
    if (Math.abs(cp.design_z - (baseZ.get(cp.id) ?? cp.design_z)) > 0.01 && cp.source === "cad") {
      cp.source = "optimized";
    }
  }

  const bottlenecks: BottleneckDiagnostic[] = [];
  for (const s of segs) {
    const u = byId.get(s.u)!;
    const v = byId.get(s.v)!;
    const g = (Math.abs(v.design_z - u.design_z) / s.L) * 100;
    if (g > s.maxG + 0.05) {
      const reqLen = Math.max(0, (Math.abs(v.design_z - u.design_z) / (s.maxG / 100)) - s.L);
      bottlenecks.push({
        edge_id: s.edgeId,
        corridor_id: s.corrId,
        reason: `${s.edgeId} 受锁定端点高差制约，当前最小可达坡度 ${g.toFixed(2)}% > 上限 ${s.maxG.toFixed(1)}%（建议展线 +${reqLen.toFixed(1)}m）`,
        achieved_grade_pct: Math.round(g * 100) / 100,
        target_grade_pct: s.maxG,
        required_lengthening_m: Math.round(reqLen * 10) / 10,
      });
    }
  }

  return { cps: next, bottlenecks };
}

export async function optimizeStatic(params: {
  control_points: ControlPoint[];
  edge_tiers: Record<string, RoadTier>;
  rules: RuleEngineConfig;
  scope: "corridor" | "corridor_auto_seed" | "designed_network" | "full_network";
  corridor_id?: string | null;
  preset: "compliance_min_change" | "earthwork_balance" | "campus_comfort" | "custom";
  w_earthwork?: number;
  w_keep_design?: number;
  w_smoothness?: number;
  enforce_min_grade?: boolean;
  max_cut_m?: number | null;
  max_fill_m?: number | null;
}): Promise<OptimizeResponse> {
  if (!cachedProject) throw new Error("项目未加载");
  const t0 = performance.now();
  const enforceMin = params.enforce_min_grade ?? true;
  const presets = await ensurePresets();

  if (
    presets &&
    (params.scope === "designed_network" || params.scope === "full_network") &&
    params.preset !== "custom" &&
    sameBaselineConditions(
      cachedProject,
      params.control_points,
      params.edge_tiers,
      params.rules,
      enforceMin,
      params.max_cut_m,
      params.max_fill_m
    )
  ) {
    const pre = presets.optimize?.[params.scope]?.[params.preset];
    if (pre) {
      const ev = evaluateStatic({
        control_points: pre.control_points,
        edge_tiers: params.edge_tiers,
        rules: params.rules,
        include_prescriptions: true,
      });
      return {
        success: pre.success,
        message: `${pre.message}（离线预计算 SciPy 精确解）`,
        solve_ms: pre.solve_ms,
        control_points: pre.control_points.map((c) => ({ ...c })),
        evaluation: ev,
        bottlenecks: pre.bottlenecks,
      };
    }
  }

  const { working, activeEdges } = prepareScopeCps(
    cachedProject,
    params.control_points,
    params.scope,
    params.corridor_id
  );
  const w =
    params.preset === "earthwork_balance"
      ? { earth: 0.78, comfort: 0.14, fidelity: 0.08 }
      : params.preset === "campus_comfort"
        ? { earth: 0.12, comfort: 0.80, fidelity: 0.08 }
        : params.preset === "custom"
          ? {
              earth: params.w_earthwork ?? 1,
              comfort: params.w_smoothness ?? 1,
              fidelity: params.w_keep_design ?? 2,
            }
          : { earth: 0.15, comfort: 0.15, fidelity: 0.70 };

  const { cps, bottlenecks } = solvePgsLocal(
    cachedProject,
    working,
    activeEdges,
    params.edge_tiers,
    params.rules,
    w,
    enforceMin,
    params.max_cut_m,
    params.max_fill_m
  );
  const ev = evaluateStatic({
    control_points: cps,
    edge_tiers: params.edge_tiers,
    rules: params.rules,
    include_prescriptions: true,
  });
  const ms = Math.round((performance.now() - t0) * 10) / 10;
  return {
    success: true,
    message: `浏览器端约束投影求解完成（耗时 ${ms} ms）：合规率 ${ev.summary.compliance_rate_pct.toFixed(1)}%，最大纵坡 ${ev.summary.max_designed_grade_pct.toFixed(2)}%`,
    solve_ms: ms,
    control_points: cps,
    evaluation: ev,
    bottlenecks,
  };
}

export async function paretoStatic(params: {
  control_points: ControlPoint[];
  edge_tiers: Record<string, RoadTier>;
  rules: RuleEngineConfig;
  scope: "corridor" | "corridor_auto_seed" | "designed_network" | "full_network";
  corridor_id?: string | null;
  enforce_min_grade?: boolean;
  max_cut_m?: number | null;
  max_fill_m?: number | null;
}): Promise<ParetoResponse> {
  if (!cachedProject) throw new Error("项目未加载");
  const t0 = performance.now();
  const enforceMin = params.enforce_min_grade ?? true;
  const presets = await ensurePresets();

  if (
    presets &&
    (params.scope === "designed_network" || params.scope === "full_network") &&
    sameBaselineConditions(
      cachedProject,
      params.control_points,
      params.edge_tiers,
      params.rules,
      enforceMin,
      params.max_cut_m,
      params.max_fill_m
    )
  ) {
    const pre = presets.pareto?.[params.scope];
    if (pre) {
      return {
        ...pre,
        message: `${pre.message}（离线 SciPy 精确凸包）`,
      };
    }
  }

  const { working, activeEdges } = prepareScopeCps(
    cachedProject,
    params.control_points,
    params.scope,
    params.corridor_id
  );
  const specs: { key: ParetoAnchor["key"]; label: string; bary: [number, number, number]; w: { earth: number; comfort: number; fidelity: number } }[] = [
    { key: "earthwork", label: "土方均衡极点", bary: [1, 0, 0], w: { earth: 0.85, comfort: 0.08, fidelity: 0.07 } },
    { key: "comfort", label: "校园平顺极点", bary: [0, 1, 0], w: { earth: 0.08, comfort: 0.84, fidelity: 0.08 } },
    { key: "fidelity", label: "最小改动极点", bary: [0, 0, 1], w: { earth: 0.08, comfort: 0.08, fidelity: 0.84 } },
    { key: "balanced", label: "三轴折中中心", bary: [0.34, 0.33, 0.33], w: { earth: 0.34, comfort: 0.33, fidelity: 0.33 } },
  ];

  const anchors: ParetoAnchor[] = [];
  let bottlenecks: BottleneckDiagnostic[] = [];
  for (const sp of specs) {
    const res = solvePgsLocal(
      cachedProject,
      working,
      activeEdges,
      params.edge_tiers,
      params.rules,
      sp.w,
      enforceMin,
      params.max_cut_m,
      params.max_fill_m
    );
    if (!bottlenecks.length) bottlenecks = res.bottlenecks;
    const ev = evaluatePhysicsLocal(
      cachedProject.nodes,
      cachedProject.edges,
      cachedProject.corridors,
      res.cps,
      cachedProject.site_pads,
      params.edge_tiers,
      params.rules,
      []
    );
    const elevs: Record<string, number> = {};
    for (const c of res.cps) elevs[c.id] = c.design_z;
    anchors.push({
      key: sp.key,
      label: sp.label,
      barycentric: sp.bary,
      elevations: elevs,
      summary: ev.summary,
    });
  }

  const ms = Math.round((performance.now() - t0) * 10) / 10;
  return {
    success: true,
    message: `已在浏览器端生成 3 轴凸帕累托流形（耗时 ${ms} ms），拖拽三角光标即可 60fps 实时形变全网。`,
    solve_ms: ms,
    base_control_points: working,
    anchors,
    bottlenecks,
  };
}

export function autoPIStatic(params: {
  corridor_id: string;
  control_points: ControlPoint[];
  edge_tiers: Record<string, RoadTier>;
  rules: RuleEngineConfig;
  target_max_grade_pct?: number;
  max_new_points?: number;
}): AutoPIResponse {
  if (!cachedProject) throw new Error("项目未加载");
  const proj = cachedProject;
  const corr = proj.corridors.find((c) => c.id === params.corridor_id);
  if (!corr) throw new Error("未找到目标路线");
  const targetG = params.target_max_grade_pct ?? 6.0;
  const maxNew = params.max_new_points ?? 8;

  const { working, activeEdges } = prepareScopeCps(proj, params.control_points, "corridor_auto_seed", corr.id);
  const edgeMap = new Map<string, RoadEdge>(proj.edges.map((e) => [e.id, e]));
  let added = working.length - params.control_points.length;

  // Insert curvature inflection PIs on long steep corridor edges
  let extraSwitchback = 0;
  for (const eid of corr.edge_ids) {
    if (added >= maxNew) break;
    const edge = edgeMap.get(eid);
    if (!edge || edge.length_m < 45) continue;
    const dz = Math.abs(edge.samples[edge.samples.length - 1].z_terrain - edge.samples[0].z_terrain);
    const reqL = dz / (targetG / 100);
    if (reqL > edge.length_m) extraSwitchback += reqL - edge.length_m;

    // Pick peak deviation sample from straight line between endpoints
    const z0 = edge.samples[0].z_terrain;
    const z1 = edge.samples[edge.samples.length - 1].z_terrain;
    let bestDev = 0;
    let bestS = -1;
    for (const smp of edge.samples) {
      if (smp.s < 18 || smp.s > edge.length_m - 18) continue;
      const lin = z0 + (smp.s / edge.length_m) * (z1 - z0);
      const dev = Math.abs(smp.z_terrain - lin);
      if (dev > bestDev) {
        bestDev = dev;
        bestS = smp.s;
      }
    }
    if (bestDev >= 1.2 && bestS > 0) {
      const hasNear = working.some(
        (c) => c.kind === "edge_pi" && c.edge_id === eid && Math.abs((c.station_m ?? 0) - bestS) < 20
      );
      if (!hasNear) {
        const [px, py] = interpEdgeXYAtS(edge, bestS);
        const tz = Math.round(interpTerrainAtS(edge, bestS) * 1000) / 1000;
        working.push({
          id: `CP_${eid}_AUTO${added + 1}`,
          kind: "edge_pi",
          edge_id: eid,
          station_m: Math.round(bestS * 100) / 100,
          x: Math.round(px * 1000) / 1000,
          y: Math.round(py * 1000) / 1000,
          terrain_z: tz,
          design_z: tz,
          orig_design_z: null,
          source: "auto_pi",
          locked: false,
          label: `${eid} 智能变坡点 K+${Math.round(bestS)}`,
        });
        added++;
      }
    }
  }

  const nextRules: RuleEngineConfig = structuredClone(params.rules);
  for (const t of Object.keys(nextRules.tiers) as RoadTier[]) {
    nextRules.tiers[t].max_grade_pct = Math.min(nextRules.tiers[t].max_grade_pct, targetG);
  }
  const { cps } = solvePgsLocal(
    proj,
    working,
    activeEdges,
    params.edge_tiers,
    nextRules,
    { earth: 0.55, comfort: 0.35, fidelity: 0.1 },
    true
  );
  const ev = evaluateStatic({
    control_points: cps,
    edge_tiers: params.edge_tiers,
    rules: params.rules,
    include_prescriptions: true,
  });
  return {
    success: true,
    message: `已完成 ${corr.name} 自适应智能分坡（新增 ${added} 处控制/变坡点${extraSwitchback > 5 ? `，陡坎段建议展线 +${extraSwitchback.toFixed(0)}m` : ""}）`,
    added_count: added,
    required_switchback_extra_m: Math.round(extraSwitchback * 10) / 10,
    control_points: cps,
    evaluation: ev,
  };
}

export async function intentStatic(params: {
  command: string;
  control_points: ControlPoint[];
  edge_tiers: Record<string, RoadTier>;
  rules: RuleEngineConfig;
  active_corridor_id?: string | null;
}): Promise<IntentResponse> {
  if (!cachedProject) throw new Error("项目未加载");
  const proj = cachedProject;
  const cmd = params.command.trim();
  if (!cmd) {
    return {
      understood: false,
      summary: "请输入规划意图指令，例如：“锁定市政东大道入口，主干道压到 5%，按土方均衡优化”。",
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

  let cps = params.control_points.map((c) => ({ ...c }));
  let edgeTiers: Record<string, RoadTier> = { ...params.edge_tiers };
  let rules: RuleEngineConfig = structuredClone(params.rules);
  const nodeMap = new Map(proj.nodes.map((n) => [n.id, n]));

  const actions: IntentAction[] = [];
  const summaries: string[] = [];
  let switchLens: IntentResponse["switch_lens"] = null;
  let triggerPareto = false;
  let focusNodeId: string | null = null;
  let ranSolver = false;

  if (["恢复原始", "重置方案", "回到原始", "初始CAD"].some((k) => cmd.includes(k))) {
    cps = proj.control_points.map((c) => ({ ...c }));
    edgeTiers = {};
    for (const e of proj.edges) edgeTiers[e.id] = e.default_tier;
    rules = structuredClone(proj.rules);
    actions.push({ type: "reset_baseline", label: "恢复原始设计标高与默认规范", params: {} });
    summaries.push("已重置为初始设计标高与默认国标配置");
  }

  if (["雨水", "汇流", "内涝", "积水透镜", "水文"].some((k) => cmd.includes(k))) {
    switchLens = "hydrology";
    actions.push({ type: "switch_lens", label: "切换至「雨水汇流与凹点内涝」透镜", params: { lens: "hydrology" } });
    summaries.push("已切换三维视图至雨水汇流透镜");
  } else if (["路地", "台地", "挡墙", "土方透镜", "场地衔接"].some((k) => cmd.includes(k))) {
    switchLens = "geotech";
    actions.push({ type: "switch_lens", label: "切换至「土方与路地衔接」透镜", params: { lens: "geotech" } });
    summaries.push("已切换三维视图至土方与路地衔接透镜");
  } else if (["无障碍", "轮椅", "可达性", "消防可达", "能耗"].some((k) => cmd.includes(k))) {
    switchLens = "mobility";
    actions.push({ type: "switch_lens", label: "切换至「校园无障碍/消防可达性」透镜", params: { lens: "mobility" } });
    summaries.push("已切换三维视图至校园可达性透镜");
  } else if (["纵坡透镜", "合规透镜", "坡度视图"].some((k) => cmd.includes(k))) {
    switchLens = "slope";
    actions.push({ type: "switch_lens", label: "切换至「纵坡合规」透镜", params: { lens: "slope" } });
    summaries.push("已切换三维视图至纵坡合规透镜");
  }

  if (cmd.includes("锁定") || cmd.includes("固定")) {
    const wantEast = cmd.includes("东大道") || cmd.includes("市政东");
    const wantRing = cmd.includes("环山路") || cmd.includes("西南");
    const wantAll =
      ["出入口", "校门", "市政", "接口"].some((k) => cmd.includes(k)) ||
      (!wantEast && !wantRing && !cmd.includes("所有"));
    const lockedNames: string[] = [];
    for (const cp of cps) {
      if (cp.kind === "node" && cp.node_id) {
        const nd = nodeMap.get(cp.node_id);
        if (!nd || !nd.is_municipal_gate) continue;
        const lbl = nd.gate_label ?? "";
        if ((wantEast && lbl.includes("东大道")) || (wantRing && lbl.includes("环山路")) || wantAll) {
          cp.locked = true;
          lockedNames.push(cp.label ?? cp.node_id);
        }
      }
    }
    if (lockedNames.length) {
      actions.push({ type: "lock_gates", label: `锁定 ${lockedNames.length} 处市政/校门接口标高`, params: { gates: lockedNames } });
      summaries.push(`已锁定 ${lockedNames.length} 处出入口标高`);
    }
  }

  const mWidth = cmd.match(/(\d+(?:\.\d+)?)\s*米?以下.*?(步行|无障碍|慢行|支路)/);
  if (mWidth) {
    const wLim = parseFloat(mWidth[1]);
    const tgt: RoadTier = mWidth[2].includes("步行") || mWidth[2].includes("无障碍") ? "pedestrian" : "branch";
    let changed = 0;
    for (const e of proj.edges) {
      if (e.width_m <= wLim + 0.05) {
        edgeTiers[e.id] = tgt;
        changed++;
      }
    }
    if (changed > 0) {
      actions.push({ type: "update_tiers", label: `将 ${changed} 段 ≤${wLim.toFixed(0)}m 道路重分类为 ${tgt}`, params: {} });
      summaries.push(`已将 ${changed} 条路宽 ≤${wLim.toFixed(0)}m 路段调整为「${rules.tiers[tgt].label}」`);
    }
  }

  const ruleDescs: string[] = [];
  const gradeRe = /(主干道|次干道|消防|支路|步行|全校|全网|所有|纵坡|坡度)?[^\d%]{0,8}(\d+(?:\.\d+)?)\s*%/g;
  for (const gm of cmd.matchAll(gradeRe)) {
    const ctx = gm[1] ?? "";
    const val = parseFloat(gm[2]);
    if (val <= 0.1 || val > 15.0) continue;
    if (val < 1.0 && ["排水", "最小", "积水"].some((k) => cmd.includes(k))) {
      (Object.keys(rules.tiers) as RoadTier[]).forEach((t) => (rules.tiers[t].min_grade_pct = val));
      ruleDescs.push(`最小排水坡度=${val.toFixed(1)}%`);
    } else if (ctx.includes("主干道")) {
      rules.tiers.arterial.max_grade_pct = val;
      rules.tiers.arterial.comfort_grade_pct = Math.min(rules.tiers.arterial.comfort_grade_pct, val);
      ruleDescs.push(`主干道≤${val.toFixed(1)}%`);
    } else if (ctx.includes("次干道") || ctx.includes("消防")) {
      rules.tiers.secondary.max_grade_pct = val;
      ruleDescs.push(`次干道≤${val.toFixed(1)}%`);
    } else if (ctx.includes("支路")) {
      rules.tiers.branch.max_grade_pct = val;
      ruleDescs.push(`支路≤${val.toFixed(1)}%`);
    } else if (ctx.includes("步行")) {
      rules.tiers.pedestrian.max_grade_pct = val;
      ruleDescs.push(`步行道≤${val.toFixed(1)}%`);
    } else {
      (Object.keys(rules.tiers) as RoadTier[]).forEach((t) => {
        rules.tiers[t].max_grade_pct = val <= 8 ? Math.min(rules.tiers[t].max_grade_pct, val) : val;
      });
      ruleDescs.push(`全网最大纵坡≤${val.toFixed(1)}%`);
    }
  }

  let maxCfM: number | null = null;
  const mCf = cmd.match(/(?:挖填|挖深|填高|高差)[^\d]{0,6}(\d+(?:\.\d+)?)\s*米?/);
  if (mCf) {
    const v = parseFloat(mCf[1]);
    if (v >= 1 && v <= 15) {
      maxCfM = v;
      ruleDescs.push(`挖填限值≤${v.toFixed(1)}m`);
    }
  }
  if (ruleDescs.length) {
    actions.push({ type: "update_rules", label: "更新约束：" + ruleDescs.join("、"), params: {} });
    summaries.push("约束更新：" + ruleDescs.join("、"));
  }

  if (["智能分坡", "自动分坡", "自动补点", "山地分坡"].some((k) => cmd.includes(k))) {
    const cid = params.active_corridor_id ?? proj.corridors[0]?.id;
    if (cid) {
      const pi = autoPIStatic({
        corridor_id: cid,
        control_points: cps,
        edge_tiers: edgeTiers,
        rules,
        target_max_grade_pct: Math.min(rules.tiers.secondary.max_grade_pct, 6.0),
      });
      cps = pi.control_points;
      ranSolver = true;
      actions.push({ type: "run_auto_pi", label: `对路线 ${cid} 执行智能分坡`, params: { corridor_id: cid } });
      summaries.push(pi.message);
    }
  }

  if (["帕累托", "多方案", "流形", "权衡"].some((k) => cmd.includes(k))) {
    triggerPareto = true;
    actions.push({ type: "run_pareto", label: "生成三轴凸帕累托最优解流形", params: {} });
    summaries.push("已触发三轴帕累托最优流形求解");
  }

  const wantOpt = ["优化", "求解", "修复", "消除", "压到", "拉顺", "平衡土方", "土方最优", "最小改动", "平顺"].some(
    (k) => cmd.includes(k)
  );
  if (wantOpt && !ranSolver && !triggerPareto) {
    const preset =
      cmd.includes("土方") || cmd.includes("挖填")
        ? "earthwork_balance"
        : cmd.includes("平顺") || cmd.includes("舒适") || cmd.includes("慢行")
          ? "campus_comfort"
          : "compliance_min_change";
    const scope = ["全网补齐", "全部路段", "整校补齐"].some((k) => cmd.includes(k))
      ? "full_network"
      : (cmd.includes("当前路线") || cmd.includes("选中路线")) && params.active_corridor_id
        ? "corridor"
        : "designed_network";
    const opt = await optimizeStatic({
      control_points: cps,
      edge_tiers: edgeTiers,
      rules,
      scope,
      corridor_id: params.active_corridor_id,
      preset,
      enforce_min_grade: true,
      max_cut_m: maxCfM,
      max_fill_m: maxCfM,
    });
    cps = opt.control_points;
    actions.push({ type: "run_optimize", label: `执行约束优化（${preset}）`, params: { preset, scope } });
    summaries.push(opt.message);
  }

  const finalEval = evaluateStatic({
    control_points: cps,
    edge_tiers: edgeTiers,
    rules,
    include_prescriptions: true,
  });

  if (
    ["找出积水", "定位凹点", "查看积水", "凹点"].some((k) => cmd.includes(k)) &&
    finalEval.hydrology.ponding_traps.length > 0
  ) {
    const trap = finalEval.hydrology.ponding_traps[0];
    focusNodeId = trap.node_id;
    switchLens = switchLens ?? "hydrology";
    actions.push({ type: "focus_trap", label: `定位最大积水凹点 ${trap.node_id}`, params: { node_id: trap.node_id } });
    summaries.push(`检出 ${finalEval.hydrology.ponding_traps.length} 处凹点汇水陷阱，已定位至 ${trap.node_id}`);
  }

  if (!actions.length) {
    return {
      understood: false,
      summary: "暂未匹配到明确的空间规划动作。可尝试：“锁定市政东大道入口，主干道压到 5%，土方均衡优化”或“切换至雨水汇流透镜”。",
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

  return {
    understood: true,
    summary: summaries.join("；"),
    actions,
    updated_control_points: cps,
    updated_edge_tiers: edgeTiers,
    updated_rules: rules,
    evaluation: finalEval,
    switch_lens: switchLens,
    trigger_pareto: triggerPareto,
    focus_node_id: focusNodeId,
  };
}

export function exportCsvStatic(params: {
  control_points: ControlPoint[];
  edge_tiers: Record<string, RoadTier>;
  rules: RuleEngineConfig;
}): Blob {
  const ev = evaluateStatic({
    control_points: params.control_points,
    edge_tiers: params.edge_tiers,
    rules: params.rules,
    include_prescriptions: false,
  });
  const header = [
    "子段ID", "所属路段", "所属走廊", "道路等级", "模式(设计/原地形)",
    "起桩号(m)", "止桩号(m)", "段长(m)", "起点标高(m)", "终点标高(m)",
    "纵坡(%)", "绝对纵坡(%)", "原地形局部最大坡(%)", "合规状态", "诊断说明",
    "挖方(m3)", "填方(m3)", "最大挖深(m)", "最大填高(m)", "挡墙风险长(m)",
    "消防通过", "轮椅通过",
  ];
  const esc = (v: string | number) => {
    const s = String(v);
    return /[,"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = [header.map(esc).join(",")];
  for (const s of ev.subsegments) {
    rows.push(
      [
        s.id, s.edge_id, s.corridor_id, s.tier,
        s.mode === "designed" ? "设计段" : "原地形段",
        s.s_start, s.s_end, s.length_m, s.z_start, s.z_end,
        s.signed_grade_pct, s.abs_grade_pct, s.terrain_max_local_grade_pct,
        s.status, s.reasons.join("; "),
        s.cut_m3, s.fill_m3, s.max_cut_m, s.max_fill_m, s.retaining_wall_len_m,
        s.fire_pass ? "是" : "否", s.wheelchair_pass ? "是" : "否",
      ]
        .map(esc)
        .join(",")
    );
  }
  return new Blob(["\ufeff" + rows.join("\r\n")], { type: "text/csv;charset=utf-8" });
}
