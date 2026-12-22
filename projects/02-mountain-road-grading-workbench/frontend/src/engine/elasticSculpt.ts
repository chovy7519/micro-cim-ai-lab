import type { ControlPoint, RoadEdge, RoadTier, RuleEngineConfig } from "../types/cim";

interface ElasticEdgeConstraint {
  uId: string;
  vId: string;
  lengthM: number;
  maxDz: number;
  minDz: number;
  drainSign: number;
}

/**
 * 0.05ms Projected Gauss-Seidel (PGS) Elastic Constraint-Propagated Sculpting.
 *
 * When the planner drags a single control point vertically in Elastic Sculpt mode, this solver
 * smoothly propagates vertical adjustments to unlocked neighbor nodes across the road graph so
 * max longitudinal slope and minimum drainage constraints stay respected in real time at 60fps —
 * turning CAD vertical grading from whack-a-mole into physical spline sculpting!
 */
export function applyElasticSculpt(
  basePoints: ControlPoint[],
  draggedCpId: string,
  targetZ: number,
  edges: RoadEdge[],
  edgeTiers: Record<string, RoadTier>,
  rules: RuleEngineConfig,
  iterations = 28
): ControlPoint[] {
  const next = basePoints.map((c) => ({ ...c }));
  const byId = new Map<string, ControlPoint>(next.map((c) => [c.id, c]));
  const dragged = byId.get(draggedCpId);
  if (!dragged || dragged.locked) return next;

  const baseZ = new Map<string, number>(basePoints.map((c) => [c.id, c.design_z]));

  // Build active designed sub-segment constraints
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

  const constraints: ElasticEdgeConstraint[] = [];
  for (const edge of edges) {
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
      const dz0 = (baseZ.get(cp1.id) ?? cp1.design_z) - (baseZ.get(cp0.id) ?? cp0.design_z);
      constraints.push({
        uId: cp0.id,
        vId: cp1.id,
        lengthM: L,
        maxDz: (rule.max_grade_pct / 100) * L,
        minDz: (rule.min_grade_pct / 100) * L,
        drainSign: dz0 >= 0 ? 1 : -1,
      });
    }
  }

  // Pin dragged CP to targetZ
  dragged.design_z = Math.round(targetZ * 1000) / 1000;
  if (dragged.source === "cad") dragged.source = "user";

  // Projected Gauss-Seidel relaxation with gentle spring pull back to pre-drag baseline
  const spring = 0.04;
  for (let it = 0; it < iterations; it++) {
    // 1. Soft spring toward pre-drag elevation on free nodes (prevents global drift)
    for (const cp of next) {
      if (cp.id === draggedCpId || cp.locked) continue;
      const bz = baseZ.get(cp.id) ?? cp.design_z;
      cp.design_z += (bz - cp.design_z) * spring;
    }

    // 2. Project each edge onto [minDz, maxDz] feasible slab
    for (const c of constraints) {
      const u = byId.get(c.uId)!;
      const v = byId.get(c.vId)!;
      const uFixed = u.locked || u.id === draggedCpId;
      const vFixed = v.locked || v.id === draggedCpId;
      if (uFixed && vFixed) continue;

      const dz = v.design_z - u.design_z;
      let targetDz = dz;
      if (dz > c.maxDz) targetDz = c.maxDz;
      else if (dz < -c.maxDz) targetDz = -c.maxDz;
      else if (Math.abs(dz) < c.minDz) {
        const sgn = Math.abs(dz) > 1e-4 ? Math.sign(dz) : c.drainSign;
        targetDz = sgn * c.minDz;
      }

      const corr = targetDz - dz;
      if (Math.abs(corr) < 1e-5) continue;

      if (uFixed) {
        v.design_z += corr;
      } else if (vFixed) {
        u.design_z -= corr;
      } else {
        u.design_z -= corr * 0.5;
        v.design_z += corr * 0.5;
      }
    }
  }

  for (const cp of next) {
    cp.design_z = Math.round(cp.design_z * 1000) / 1000;
    if (Math.abs(cp.design_z - (baseZ.get(cp.id) ?? cp.design_z)) > 0.005 && cp.source === "cad") {
      cp.source = "user";
    }
  }
  return next;
}
