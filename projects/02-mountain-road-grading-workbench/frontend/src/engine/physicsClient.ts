import type {
  ComplianceStatus,
  ControlPoint,
  EvaluationSummary,
  FullPhysicsEvaluation,
  GeotechReport,
  GradeBreakEval,
  HydrologyReport,
  MobilityNodeReach,
  MobilityReport,
  PadTieEval,
  PondingTrap,
  PrescriptionItem,
  RoadCorridor,
  RoadEdge,
  RoadNode,
  RoadTier,
  RuleEngineConfig,
  SitePadElevation,
  SubSegmentEval,
} from "../types/cim";

export function interpTerrainAtS(edge: RoadEdge, s: number): number {
  const samples = edge.samples;
  if (!samples.length) return 0;
  if (s <= samples[0].s) return samples[0].z_terrain;
  const last = samples[samples.length - 1];
  if (s >= last.s) return last.z_terrain;

  let lo = 0;
  let hi = samples.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].s <= s) lo = mid;
    else hi = mid;
  }
  const a = samples[lo];
  const b = samples[hi];
  const ds = b.s - a.s;
  if (ds < 1e-6) return a.z_terrain;
  const t = (s - a.s) / ds;
  return a.z_terrain + t * (b.z_terrain - a.z_terrain);
}

export function interpEdgeXYAtS(edge: RoadEdge, s: number): [number, number] {
  const samples = edge.samples;
  if (!samples.length) return edge.points[0] ?? [0, 0];
  if (s <= samples[0].s) return [samples[0].x, samples[0].y];
  const last = samples[samples.length - 1];
  if (s >= last.s) return [last.x, last.y];

  let lo = 0;
  let hi = samples.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].s <= s) lo = mid;
    else hi = mid;
  }
  const a = samples[lo];
  const b = samples[hi];
  const ds = b.s - a.s;
  if (ds < 1e-6) return [a.x, a.y];
  const t = (s - a.s) / ds;
  return [a.x + t * (b.x - a.x), a.y + t * (b.y - a.y)];
}

function localTerrainMaxGrade(edge: RoadEdge, s0: number, s1: number, windowM = 15): number {
  const sub = edge.samples.filter((p) => p.s >= s0 - 1e-3 && p.s <= s1 + 1e-3);
  if (sub.length < 2) {
    const z0 = interpTerrainAtS(edge, s0);
    const z1 = interpTerrainAtS(edge, s1);
    return (Math.abs(z1 - z0) / Math.max(s1 - s0, 1e-3)) * 100;
  }
  const total = sub[sub.length - 1].s - sub[0].s;
  if (total < 1e-3) return 0;
  const endG = (Math.abs(sub[sub.length - 1].z_terrain - sub[0].z_terrain) / total) * 100;
  if (total <= windowM * 1.1) return endG;

  let maxG = endG;
  let j = 0;
  for (let i = 0; i < sub.length; i++) {
    while (j < sub.length - 1 && sub[j].s - sub[i].s < windowM) j++;
    const ds = sub[j].s - sub[i].s;
    if (ds >= Math.min(windowM * 0.6, total * 0.5)) {
      const g = (Math.abs(sub[j].z_terrain - sub[i].z_terrain) / ds) * 100;
      if (g > maxG) maxG = g;
    }
  }
  return maxG;
}

function integrateEarthwork(
  edge: RoadEdge,
  s0: number,
  s1: number,
  z0: number,
  z1: number,
  sideSlope: number,
  wallThreshM: number
) {
  const length = s1 - s0;
  if (length < 1e-3) {
    return { cut: 0, fill: 0, maxCut: 0, maxFill: 0, wallLen: 0, wallArea: 0 };
  }
  const stations: number[] = [s0];
  for (const p of edge.samples) {
    if (p.s > s0 + 0.05 && p.s < s1 - 0.05) stations.push(p.s);
  }
  stations.push(s1);

  const w = edge.width_m;
  let cut = 0;
  let fill = 0;
  let maxCut = 0;
  let maxFill = 0;
  let wallLen = 0;
  let wallArea = 0;

  for (let i = 0; i < stations.length - 1; i++) {
    const ds = stations[i + 1] - stations[i];
    if (ds < 1e-6) continue;
    const sm = 0.5 * (stations[i] + stations[i + 1]);
    const frac = (sm - s0) / length;
    const zd = z0 + frac * (z1 - z0);
    const zt = interpTerrainAtS(edge, sm);
    const h = zd - zt;
    const ah = Math.abs(h);
    const area = ah * w + sideSlope * ah * ah;
    if (h >= 0) {
      fill += area * ds;
      if (ah > maxFill) maxFill = ah;
    } else {
      cut += area * ds;
      if (ah > maxCut) maxCut = ah;
    }
    if (ah > wallThreshM) {
      wallLen += ds;
      wallArea += ah * ds;
    }
  }
  return { cut, fill, maxCut, maxFill, wallLen, wallArea };
}

const r1 = (x: number) => Math.round(x * 10) / 10;
const r2 = (x: number) => Math.round(x * 100) / 100;
const r3 = (x: number) => Math.round(x * 1000) / 1000;

/**
 * Zero-latency (< 2ms) 60fps client-side four-physics evaluator matching backend/app/kernel/*.py
 * verbatim so dragging vertical control points or scrubbing the Pareto Triangle updates all
 * 4 physics lenses instantaneously with zero network roundtrip.
 */
export function evaluatePhysicsLocal(
  nodes: RoadNode[],
  edges: RoadEdge[],
  corridors: RoadCorridor[],
  controlPoints: ControlPoint[],
  sitePads: SitePadElevation[],
  edgeTiers: Record<string, RoadTier>,
  rules: RuleEngineConfig,
  preservePrescriptions: PrescriptionItem[] = []
): FullPhysicsEvaluation {
  const nodeMap = new Map<string, RoadNode>(nodes.map((n) => [n.id, n]));
  const edgeMap = new Map<string, RoadEdge>(edges.map((e) => [e.id, e]));
  const cpMap = new Map<string, ControlPoint>(controlPoints.map((c) => [c.id, c]));

  const nodeCpMap = new Map<string, ControlPoint>();
  const edgePiMap = new Map<string, ControlPoint[]>();
  for (const cp of controlPoints) {
    if (cp.kind === "node" && cp.node_id) {
      nodeCpMap.set(cp.node_id, cp);
    } else if (cp.kind === "edge_pi" && cp.edge_id && cp.station_m != null) {
      const list = edgePiMap.get(cp.edge_id) ?? [];
      list.push(cp);
      edgePiMap.set(cp.edge_id, list);
    }
  }

  // ---- Physics #1: Multi-tier Slope Compliance & Earthwork ----
  const subsegments: SubSegmentEval[] = [];
  const edgeSubsegs = new Map<string, SubSegmentEval[]>();

  for (const edge of edges) {
    const tier = edgeTiers[edge.id] ?? edge.tier;
    const rule = rules.tiers[tier];
    const L = edge.length_m;

    const ptsList: [number, ControlPoint | null][] = [[0, nodeCpMap.get(edge.u) ?? null]];
    const pis = (edgePiMap.get(edge.id) ?? []).slice().sort((a, b) => (a.station_m ?? 0) - (b.station_m ?? 0));
    for (const pi of pis) {
      const sv = pi.station_m ?? 0;
      if (sv > 1.0 && sv < L - 1.0) ptsList.push([sv, pi]);
    }
    ptsList.push([L, nodeCpMap.get(edge.v) ?? null]);

    const cleaned: [number, ControlPoint | null][] = [ptsList[0]];
    for (let i = 1; i < ptsList.length; i++) {
      const [sv, cpObj] = ptsList[i];
      if (sv - cleaned[cleaned.length - 1][0] < 0.5) {
        if (cpObj && !cleaned[cleaned.length - 1][1]) cleaned[cleaned.length - 1] = [sv, cpObj];
      } else {
        cleaned.push([sv, cpObj]);
      }
    }

    const eList: SubSegmentEval[] = [];
    for (let idx = 0; idx < cleaned.length - 1; idx++) {
      const [s0, cp0] = cleaned[idx];
      const [s1, cp1] = cleaned[idx + 1];
      const dl = s1 - s0;
      if (dl < 0.2) continue;

      const sid = `${edge.id}_S${idx + 1}`;
      const locTerrG = localTerrainMaxGrade(edge, s0, s1);

      if (cp0 && cp1) {
        const z0 = cp0.design_z;
        const z1 = cp1.design_z;
        const signedG = ((z1 - z0) / dl) * 100;
        const absG = Math.abs(signedG);
        const reasons: string[] = [];
        let status: ComplianceStatus = "ok";

        if (absG > rule.extreme_grade_pct + 1e-4) {
          status = "extreme";
          reasons.push(`超极限纵坡 ${absG.toFixed(2)}% > ${rule.extreme_grade_pct.toFixed(1)}%`);
        } else if (absG > rule.max_grade_pct + 1e-4) {
          status = "over_limit";
          reasons.push(`超规范最大纵坡 ${absG.toFixed(2)}% > ${rule.max_grade_pct.toFixed(1)}%`);
        } else if (absG < rule.min_grade_pct - 1e-4) {
          status = "drainage_warn";
          reasons.push(`低于最小排水纵坡 ${absG.toFixed(2)}% < ${rule.min_grade_pct.toFixed(1)}%`);
        } else if (absG > rule.comfort_grade_pct + 1e-4) {
          status = "comfort_warn";
          reasons.push(`超校园舒适坡度 ${absG.toFixed(2)}% > ${rule.comfort_grade_pct.toFixed(1)}%`);
        }

        if (absG >= rule.max_grade_pct - 0.1 && dl > rule.max_steep_length_m) {
          if (status === "ok" || status === "comfort_warn") status = "over_limit";
          reasons.push(`陡坡坡长超限 ${dl.toFixed(0)}m > ${rule.max_steep_length_m.toFixed(0)}m`);
        } else if (absG > rule.max_grade_pct && dl > rule.extreme_length_m) {
          status = "extreme";
          reasons.push(`极限坡长超限 ${dl.toFixed(0)}m > ${rule.extreme_length_m.toFixed(0)}m`);
        }

        const ew = integrateEarthwork(
          edge,
          s0,
          s1,
          z0,
          z1,
          rules.side_slope_ratio,
          rules.retaining_wall_threshold_m
        );
        const flowDir = signedG < -0.05 ? 1 : signedG > 0.05 ? -1 : 0;

        const ev: SubSegmentEval = {
          id: sid,
          edge_id: edge.id,
          corridor_id: edge.corridor_id,
          tier,
          mode: "designed",
          start_cp_id: cp0.id,
          end_cp_id: cp1.id,
          s_start: r2(s0),
          s_end: r2(s1),
          length_m: r2(dl),
          z_start: r3(z0),
          z_end: r3(z1),
          signed_grade_pct: r2(signedG),
          abs_grade_pct: r2(absG),
          terrain_max_local_grade_pct: r2(locTerrG),
          status,
          reasons,
          cut_m3: r1(ew.cut),
          fill_m3: r1(ew.fill),
          max_cut_m: r2(ew.maxCut),
          max_fill_m: r2(ew.maxFill),
          retaining_wall_len_m: r1(ew.wallLen),
          retaining_wall_area_m2: r1(ew.wallArea),
          flow_dir: flowDir,
          fire_pass: absG <= rules.fire_max_grade_pct + 1e-4,
          wheelchair_pass: absG <= rules.wheelchair_max_grade_pct + 1e-4,
          climb_energy_index: r2(1 + 0.14 * absG + 0.018 * absG * absG),
        };
        subsegments.push(ev);
        eList.push(ev);
      } else {
        const zt0 = interpTerrainAtS(edge, s0);
        const zt1 = interpTerrainAtS(edge, s1);
        const signedG = ((zt1 - zt0) / dl) * 100;
        const absG = Math.abs(signedG);
        const reasons =
          locTerrG > rule.max_grade_pct
            ? [`原地形局部陡坎 ${locTerrG.toFixed(1)}%（待人工/智能补点整坡）`]
            : [];
        const flowDir = signedG < -0.05 ? 1 : signedG > 0.05 ? -1 : 0;
        const effG = Math.max(absG, locTerrG);

        const ev: SubSegmentEval = {
          id: sid,
          edge_id: edge.id,
          corridor_id: edge.corridor_id,
          tier,
          mode: "terrain_only",
          start_cp_id: cp0?.id ?? null,
          end_cp_id: cp1?.id ?? null,
          s_start: r2(s0),
          s_end: r2(s1),
          length_m: r2(dl),
          z_start: r3(zt0),
          z_end: r3(zt1),
          signed_grade_pct: r2(signedG),
          abs_grade_pct: r2(absG),
          terrain_max_local_grade_pct: r2(locTerrG),
          status: "terrain_only",
          reasons,
          cut_m3: 0,
          fill_m3: 0,
          max_cut_m: 0,
          max_fill_m: 0,
          retaining_wall_len_m: 0,
          retaining_wall_area_m2: 0,
          flow_dir: flowDir,
          fire_pass: effG <= rules.fire_max_grade_pct + 1e-4,
          wheelchair_pass: effG <= rules.wheelchair_max_grade_pct + 1e-4,
          climb_energy_index: r2(1 + 0.14 * effG + 0.018 * effG * effG),
        };
        subsegments.push(ev);
        eList.push(ev);
      }
    }
    edgeSubsegs.set(edge.id, eList);
  }

  // Grade breaks & continuous steep-slope checks per corridor
  const gradeBreaks: GradeBreakEval[] = [];
  const seenGb = new Set<string>();
  for (const corr of corridors) {
    const ordered: [SubSegmentEval, number][] = [];
    for (let i = 0; i < corr.edge_ids.length; i++) {
      const subs = edgeSubsegs.get(corr.edge_ids[i]) ?? [];
      const dir = corr.edge_directions[i];
      if (dir === 1) subs.forEach((s) => ordered.push([s, 1]));
      else [...subs].reverse().forEach((s) => ordered.push([s, -1]));
    }

    for (let i = 0; i < ordered.length - 1; i++) {
      const [sPrev, dPrev] = ordered[i];
      const [sNext, dNext] = ordered[i + 1];
      if (sPrev.mode !== "designed" || sNext.mode !== "designed") continue;
      const shared = dPrev === 1 ? sPrev.end_cp_id : sPrev.start_cp_id;
      const nxtStart = dNext === 1 ? sNext.start_cp_id : sNext.end_cp_id;
      if (!shared || shared !== nxtStart) continue;
      const key = `${corr.id}:${shared}`;
      if (seenGb.has(key)) continue;
      seenGb.add(key);

      const cp = cpMap.get(shared);
      if (!cp) continue;
      const i1 = sPrev.signed_grade_pct * dPrev;
      const i2 = sNext.signed_grade_pct * dNext;
      const delta = Math.abs(i2 - i1);
      const ctype = delta < 0.2 ? "straight" : i1 > i2 ? "crest" : "sag";
      const rule = rules.tiers[sPrev.tier];
      gradeBreaks.push({
        cp_id: cp.id,
        corridor_id: corr.id,
        x: cp.x,
        y: cp.y,
        z: cp.design_z,
        grade_in_pct: r2(i1),
        grade_out_pct: r2(i2),
        delta_grade_pct: r2(delta),
        curve_type: ctype,
        warn: delta >= rule.max_grade_delta_pct,
        recommended_radius_m: ctype === "crest" ? 400 : ctype === "sag" ? 250 : 0,
      });
    }
  }

  // ---- Physics #2: Hydrology & V-Sag Ponding Traps ----
  const inflow = new Map<string, [string, number][]>();
  const outflow = new Map<string, [string, number][]>();
  const incidentCnt = new Map<string, number>();
  let flatRiskCount = 0;

  for (const sub of subsegments) {
    if (sub.mode !== "designed" || !sub.start_cp_id || !sub.end_cp_id) continue;
    if (sub.status === "drainage_warn") flatRiskCount++;
    const u = sub.start_cp_id;
    const v = sub.end_cp_id;
    incidentCnt.set(u, (incidentCnt.get(u) ?? 0) + 1);
    incidentCnt.set(v, (incidentCnt.get(v) ?? 0) + 1);
    if (sub.flow_dir === 1) {
      outflow.set(u, [...(outflow.get(u) ?? []), [v, sub.length_m]]);
      inflow.set(v, [...(inflow.get(v) ?? []), [u, sub.length_m]]);
    } else if (sub.flow_dir === -1) {
      outflow.set(v, [...(outflow.get(v) ?? []), [u, sub.length_m]]);
      inflow.set(u, [...(inflow.get(u) ?? []), [v, sub.length_m]]);
    }
  }

  const memoUp = new Map<string, number>();
  const upLen = (id: string, vis: Set<string>): number => {
    if (memoUp.has(id)) return memoUp.get(id)!;
    if (vis.has(id)) return 0;
    vis.add(id);
    let tot = 0;
    for (const [src, len] of inflow.get(id) ?? []) {
      tot += len + upLen(src, vis);
    }
    vis.delete(id);
    memoUp.set(id, tot);
    return tot;
  };

  const pondingTraps: PondingTrap[] = [];
  const outletIds: string[] = [];
  let maxChain = 0;

  for (const [cpId] of incidentCnt) {
    const cp = cpMap.get(cpId);
    if (!cp) continue;
    const inC = (inflow.get(cpId) ?? []).length;
    const outC = (outflow.get(cpId) ?? []).length;
    const ul = upLen(cpId, new Set());
    if (ul > maxChain) maxChain = ul;

    let isBoundary = false;
    const nRef = cp.node_id ?? cp.id;
    if (cp.kind === "node" && cp.node_id) {
      const nd = nodeMap.get(cp.node_id);
      if (nd && (nd.is_municipal_gate || nd.degree <= 1)) isBoundary = true;
    }

    if (outC === 0 && inC >= 1 && isBoundary) {
      outletIds.push(nRef);
    } else if (outC === 0 && inC >= 2 && !isBoundary) {
      pondingTraps.push({
        node_id: nRef,
        cp_id: cp.id,
        x: cp.x,
        y: cp.y,
        z: cp.design_z,
        inflow_count: inC,
        outflow_count: 0,
        upstream_length_m: r1(ul),
        severity: inC >= 3 || ul >= 160 ? "high" : "medium",
        reason: `${cp.kind === "node" ? "交叉口" : "凹型变坡点"}存在 V 型汇水陷阱：${inC} 条下坡汇入（上游 ${ul.toFixed(0)}m），无顺坡地面排出口`,
      });
    }
  }
  pondingTraps.sort((a, b) => b.upstream_length_m - a.upstream_length_m);

  const hydrology: HydrologyReport = {
    ponding_traps: pondingTraps,
    flat_risk_count: flatRiskCount,
    outlet_node_ids: outletIds,
    max_runoff_chain_m: r1(maxChain),
  };

  // ---- Physics #3: Geotech Earthwork & 133 Pad Ties ----
  let totalCut = 0;
  let totalFill = 0;
  let maxCut = 0;
  let maxFill = 0;
  let wallLen = 0;
  let wallArea = 0;
  for (const s of subsegments) {
    if (s.mode === "designed") {
      totalCut += s.cut_m3;
      totalFill += s.fill_m3;
      if (s.max_cut_m > maxCut) maxCut = s.max_cut_m;
      if (s.max_fill_m > maxFill) maxFill = s.max_fill_m;
      wallLen += s.retaining_wall_len_m;
      wallArea += s.retaining_wall_area_m2;
    }
  }
  const maxCF = Math.max(totalCut, totalFill);
  const balRatio = maxCF > 1e-3 ? Math.min(totalCut, totalFill) / maxCF : 1;

  const padTies: PadTieEval[] = [];
  let cliffCount = 0;
  for (const pad of sitePads) {
    if (
      !pad.nearest_edge_id ||
      pad.nearest_station_m == null ||
      pad.dist_to_road_m == null ||
      pad.dist_to_road_m > rules.pad_tie_radius_m
    ) {
      continue;
    }
    const edge = edgeMap.get(pad.nearest_edge_id);
    if (!edge) continue;
    const sv = pad.nearest_station_m;
    const sub = (edgeSubsegs.get(edge.id) ?? []).find((x) => sv >= x.s_start - 0.1 && sv <= x.s_end + 0.1);
    if (!sub || sub.mode !== "designed") continue;
    const frac = Math.max(0, Math.min(1, (sv - sub.s_start) / Math.max(sub.length_m, 1e-3)));
    const roadZ = sub.z_start + frac * (sub.z_end - sub.z_start);
    const [rx, ry] = interpEdgeXYAtS(edge, sv);
    const dz = pad.design_z - roadZ;
    const clearDist = Math.max(2.5, pad.dist_to_road_m - edge.width_m * 0.5);
    const ramp = (Math.abs(dz) / clearDist) * 100;
    const cliffWarn = Math.abs(dz) > rules.pad_cliff_threshold_m || (ramp > rules.pad_ramp_max_pct && Math.abs(dz) > 0.8);
    if (cliffWarn) cliffCount++;
    padTies.push({
      pad_id: pad.id,
      edge_id: edge.id,
      station_m: r2(sv),
      pad_x: pad.x,
      pad_y: pad.y,
      pad_z: pad.design_z,
      road_x: r2(rx),
      road_y: r2(ry),
      road_z: r3(roadZ),
      dist_m: r2(pad.dist_to_road_m),
      delta_z_m: r2(dz),
      implied_ramp_pct: r1(ramp),
      cliff_warn: cliffWarn,
    });
  }
  padTies.sort((a, b) => Number(b.cliff_warn) - Number(a.cliff_warn) || Math.abs(b.delta_z_m) - Math.abs(a.delta_z_m));

  const geotech: GeotechReport = {
    total_cut_m3: r1(totalCut),
    total_fill_m3: r1(totalFill),
    net_earthwork_m3: r1(totalFill - totalCut),
    balance_ratio: r3(balRatio),
    max_cut_m: r2(maxCut),
    max_fill_m: r2(maxFill),
    retaining_wall_length_m: r1(wallLen),
    retaining_wall_area_m2: r1(wallArea),
    pad_ties: padTies,
    cliff_warning_count: cliffCount,
  };

  // ---- Physics #4: Mobility Reachability ----
  const eFire = new Map<string, boolean>();
  const eWheel = new Map<string, boolean>();
  const eBike = new Map<string, boolean>();
  for (const edge of edges) {
    const subs = edgeSubsegs.get(edge.id) ?? [];
    eFire.set(edge.id, subs.every((s) => s.fire_pass));
    eWheel.set(edge.id, subs.every((s) => s.wheelchair_pass));
    eBike.set(
      edge.id,
      subs.every((s) => {
        const g = s.mode === "designed" ? s.abs_grade_pct : Math.max(s.abs_grade_pct, s.terrain_max_local_grade_pct);
        return g <= rules.bike_comfort_grade_pct + 1e-4;
      })
    );
  }

  const gateIds = nodes.filter((n) => n.is_municipal_gate).map((n) => n.id);
  if (!gateIds.length && nodes.length) gateIds.push(nodes[0].id);

  const adj = new Map<string, [string, RoadEdge][]>();
  for (const e of edges) {
    adj.set(e.u, [...(adj.get(e.u) ?? []), [e.v, e]]);
    adj.set(e.v, [...(adj.get(e.v) ?? []), [e.u, e]]);
  }

  const bfs = (pass: Map<string, boolean>) => {
    const vis = new Set<string>(gateIds);
    const stack = [...gateIds];
    while (stack.length) {
      const cur = stack.pop()!;
      for (const [nb, e] of adj.get(cur) ?? []) {
        if (!vis.has(nb) && pass.get(e.id)) {
          vis.add(nb);
          stack.push(nb);
        }
      }
    }
    return vis;
  };

  const fireSet = bfs(eFire);
  const wheelSet = bfs(eWheel);
  const bikeSet = bfs(eBike);

  const bottlenecks: string[] = [];
  for (const e of edges) {
    const uIn = wheelSet.has(e.u);
    const vIn = wheelSet.has(e.v);
    if (!eWheel.get(e.id) && uIn !== vIn) bottlenecks.push(e.id);
  }

  const nodeReach: Record<string, MobilityNodeReach> = {};
  for (const n of nodes) {
    nodeReach[n.id] = {
      node_id: n.id,
      fire_reachable: fireSet.has(n.id),
      wheelchair_reachable: wheelSet.has(n.id),
      bike_comfortable: bikeSet.has(n.id),
      dist_from_gate_m: null,
      effort_cost: null,
    };
  }

  const nTot = Math.max(nodes.length, 1);
  const mobility: MobilityReport = {
    gate_node_ids: gateIds,
    fire_reach_pct: r1((fireSet.size / nTot) * 100),
    wheelchair_reach_pct: r1((wheelSet.size / nTot) * 100),
    bike_comfort_pct: r1((bikeSet.size / nTot) * 100),
    bottleneck_edge_ids: bottlenecks,
    node_reach: nodeReach,
  };

  // ---- Summary KPIs ----
  const designed = subsegments.filter((s) => s.mode === "designed");
  const terrOnly = subsegments.filter((s) => s.mode === "terrain_only");
  const desLen = designed.reduce((a, s) => a + s.length_m, 0);
  const terrLen = terrOnly.reduce((a, s) => a + s.length_m, 0);

  let okCnt = 0;
  let comfCnt = 0;
  let drainCnt = 0;
  let overCnt = 0;
  let extCnt = 0;
  let maxDesG = 0;
  let sumGLen = 0;
  for (const s of designed) {
    if (s.status === "ok") okCnt++;
    else if (s.status === "comfort_warn") comfCnt++;
    else if (s.status === "drainage_warn") drainCnt++;
    else if (s.status === "over_limit") overCnt++;
    else if (s.status === "extreme") extCnt++;
    if (s.abs_grade_pct > maxDesG) maxDesG = s.abs_grade_pct;
    sumGLen += s.abs_grade_pct * s.length_m;
  }
  const maxTerrG = subsegments.reduce((m, s) => Math.max(m, s.terrain_max_local_grade_pct), 0);
  const strictPass = okCnt + comfCnt;
  const cadDeltas = controlPoints
    .filter((c) => c.orig_design_z != null)
    .map((c) => Math.abs(c.design_z - (c.orig_design_z ?? c.design_z)));
  const avgCadDelta = cadDeltas.length ? cadDeltas.reduce((a, b) => a + b, 0) / cadDeltas.length : 0;

  const summary: EvaluationSummary = {
    designed_subseg_count: designed.length,
    terrain_only_subseg_count: terrOnly.length,
    designed_length_m: r1(desLen),
    terrain_only_length_m: r1(terrLen),
    compliant_count: strictPass,
    comfort_warn_count: comfCnt,
    drainage_warn_count: drainCnt,
    over_limit_count: overCnt,
    extreme_count: extCnt,
    compliance_rate_pct: designed.length ? r1((strictPass / designed.length) * 100) : 100,
    max_designed_grade_pct: r2(maxDesG),
    max_terrain_grade_pct: r2(maxTerrG),
    avg_designed_grade_pct: desLen > 1e-3 ? r2(sumGLen / desLen) : 0,
    ponding_trap_count: pondingTraps.length,
    total_cut_m3: geotech.total_cut_m3,
    total_fill_m3: geotech.total_fill_m3,
    net_earthwork_m3: geotech.net_earthwork_m3,
    retaining_wall_length_m: geotech.retaining_wall_length_m,
    cliff_warning_count: geotech.cliff_warning_count,
    wheelchair_reach_pct: mobility.wheelchair_reach_pct,
    fire_reach_pct: mobility.fire_reach_pct,
    avg_abs_delta_from_cad_m: r3(avgCadDelta),
  };

  return {
    summary,
    subsegments,
    grade_breaks: gradeBreaks,
    hydrology,
    geotech,
    mobility,
    prescriptions: preservePrescriptions,
  };
}
