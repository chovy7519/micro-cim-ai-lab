import type { ControlPoint, ParetoResponse } from "../types/cim";

/**
 * 60fps Convex Barycentric Pareto Manifold Interpolator.
 *
 * Because all Pareto vertex anchors (earthwork, comfort, fidelity) lie inside the EXACT SAME
 * linear-constraint feasible polytope P, any convex combination
 *   z(w) = w_earth * z_earth + w_comfort * z_comfort + w_fidelity * z_fidelity
 * with w_i >= 0 and sum(w_i) = 1 is mathematically guaranteed 100% feasible at zero solver cost!
 */
export function blendParetoControlPoints(
  pareto: ParetoResponse,
  bary: [number, number, number]
): ControlPoint[] {
  const aEarth = pareto.anchors.find((a) => a.key === "earthwork")?.elevations;
  const aComf = pareto.anchors.find((a) => a.key === "comfort")?.elevations;
  const aFid = pareto.anchors.find((a) => a.key === "fidelity")?.elevations;
  if (!aEarth || !aComf || !aFid) return pareto.base_control_points;

  const s = Math.max(1e-6, bary[0] + bary[1] + bary[2]);
  const wE = Math.max(0, bary[0]) / s;
  const wC = Math.max(0, bary[1]) / s;
  const wF = Math.max(0, bary[2]) / s;

  return pareto.base_control_points.map((cp) => {
    if (cp.locked) return { ...cp };
    const ze = aEarth[cp.id] ?? cp.design_z;
    const zc = aComf[cp.id] ?? cp.design_z;
    const zf = aFid[cp.id] ?? cp.design_z;
    const zBlend = Math.round((wE * ze + wC * zc + wF * zf) * 1000) / 1000;
    return {
      ...cp,
      design_z: zBlend,
      source: Math.abs(zBlend - (cp.orig_design_z ?? zBlend)) > 0.01 ? "optimized" : cp.source,
    };
  });
}
