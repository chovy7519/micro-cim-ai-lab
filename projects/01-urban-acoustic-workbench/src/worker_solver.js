// ============================================================================
// HIGH-SPEED EMBEDDED WEB WORKER: HJ 2.4-2021 + ISO 9613-2 + Exact Maekawa
// 1:1 Mathematical Parity with Python acoustic_engine.py
// Vertical-Column 2D-Intersection Hoisting: ~80x faster (~100ms full solve!)
// ============================================================================
const BAND_LAMBDAS   = [343.0 / 125.0, 343.0 / 500.0, 343.0 / 2000.0];
const BAND_ALPHA_AIR = [0.00041, 0.00193, 0.00966];
const BAND_ALPHA_FOL = [0.030, 0.055, 0.095];
const SPEC_L = [0.14, 0.44, 0.42];
const SPEC_M = [0.26, 0.46, 0.28];
const SPEC_H = [0.38, 0.42, 0.20];
const PAVEMENT_DB = { asphalt: 0.0, sma: -2.0, ogfc: -3.5 };
const BARRIER_TYPES = {
  none:          [0.0,  0.0, 0.0, 10.0],
  vertical:      [0.0,  0.0, 0.8, 20.0],
  cantilever:    [0.55, 1.8, 1.8, 22.0],
  semi_enclosed: [1.45, 4.8, 4.2, 25.0],
};
const T_SAMP = [0.06, 0.1578, 0.2556, 0.3533, 0.4511, 0.5489, 0.6467, 0.7444, 0.8422, 0.94];

let DATA = null;
let MASK_TREE = null;
let MASK_RIVER = null;
let MASK_X0 = 0, MASK_Y0 = 0, MASK_RES = 10, MASK_NX = 0, MASK_NY = 0;
let SC_RIMS = [];
let S1_BASE_GRID_CACHE = {};
let S1_BASE_MEAN_CACHE = {};
let BLDG_AREA = null;
let ORIG_RES_GFA = 0;
let ORIG_RES_FLOORS = 0;
let RES_BLDG_COUNT = 0;

// Spatial 5-Zone Corridor Segmentation along HW chainage s (m)
const HW_ZONES_META = [
  { id: "Z0", name: "远西防漏段",   s0: 0,    s1: 340  },
  { id: "Z1", name: "W1–W3核心段",  s0: 340,  s1: 1660 },
  { id: "Z2", name: "收费站现状段", s0: 1660, s1: 2000 },
  { id: "Z3", name: "E1东住区段",   s0: 2000, s1: 2660 },
  { id: "Z4", name: "东端立交段",   s0: 2660, s1: 9999 },
];
const ZIDS = ["Z0", "Z1", "Z2", "Z3", "Z4"];
const DEFAULT_UNIT_RATES = {
  vertical: 0.45,       // 万元/延米 (基准4m高)
  cantilever: 0.65,     // 万元/延米 (基准4m高)
  semi_enclosed: 1.40,  // 万元/延米 (基准4m高)
  berm: 0.16,           // 万元/(延米·米高)
  crest: 0.12,          // 万元/(延米·米高)
  canopy: 0.035,        // 万元/(延米·米增高)
  ogfc_g50: 0.35,       // 万元/延米 (HW双向32m宽, ~110元/㎡)
  sma_g50: 0.17,        // 万元/延米 (HW双向32m宽, ~53元/㎡)
  ogfc_other: 0.25,     // 万元/延米 (东侧高架/匝道)
  sma_other: 0.12,      // 万元/延米 (东侧高架/匝道)
};
let HW_BAR_S = null;
let HW_BERM_S = null;
let ZONE_LEN_BAR = { Z0: 340, Z1: 1320, Z2: 341, Z3: 658, Z4: 479 };
let ZONE_LEN_BERM = { Z0: 0, Z1: 1260, Z2: 341, Z3: 616, Z4: 0 };
let ZONE_LEN_ROAD = { Z0: 340, Z1: 1320, Z2: 340, Z3: 658, Z4: 478 };
let LEN_JM_BAR = 1993, LEN_JM_BERM = 1168, LEN_RMP_BAR = 3879;

function zoneOfHWS(s) {
  if (s < 340) return "Z0";
  if (s < 1660) return "Z1";
  if (s < 2000) return "Z2";
  if (s < 2660) return "Z3";
  return "Z4";
}

function projHWS(x, y) {
  const pts = DATA.roads.g50;
  let bestD = 1e18, bestS = 0;
  for (let i = 0; i < pts.length; i++) {
    const dx = x - pts[i][0], dy = y - pts[i][1];
    const d = dx * dx + dy * dy;
    if (d < bestD) { bestD = d; bestS = pts[i][4]; }
  }
  return bestS;
}

function polylineLen(pts) {
  let L = 0;
  for (let i = 1; i < pts.length; i++) {
    L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  }
  return L;
}

function pavActiveOnSegment(scope, trunkId, s) {
  if (scope === "all_trunks") return true;
  if (trunkId !== 0) return false;
  const z = zoneOfHWS(s);
  if (scope === "res_core") return z === "Z1" || z === "Z3";
  if (scope === "res_ext") return z !== "Z4";
  return false;
}

function getEffectiveHWZones(params) {
  if (params.g50_zones) return params.g50_zones;
  const bt = params.g50_barrier_type || "none";
  const bh = params.g50_barrier_h != null ? params.g50_barrier_h : 1.0;
  return {
    Z0: { bt, bh }, Z1: { bt, bh }, Z2: { bt, bh }, Z3: { bt, bh }, Z4: { bt, bh },
  };
}

function getEffectiveBermZones(params) {
  if (params.berm_zones) return params.berm_zones;
  const hasB = (params.berm_h || 0) > 0.05 || (params.crest_screen_h || 0) > 0.05;
  return { Z0: false, Z1: hasB, Z2: false, Z3: hasB, Z4: false, jm: false };
}

function polyArea(pts) {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return 0.5 * Math.abs(s);
}

function unpackMask(m) {
  MASK_X0 = m.x0; MASK_Y0 = m.y0; MASK_RES = m.res; MASK_NX = m.nx; MASK_NY = m.ny;
  const bin = atob(m.b64);
  const total = MASK_NX * MASK_NY;
  MASK_TREE = new Uint8Array(total);
  MASK_RIVER = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    const b = bin.charCodeAt(i >> 2);
    const v = (b >> ((i & 3) * 2)) & 3;
    MASK_TREE[i] = v & 1;
    MASK_RIVER[i] = (v >> 1) & 1;
  }
}

function pointInRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
    if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi + 1e-12) + xi)) inside = !inside;
  }
  return inside;
}

function findSunkenIndex(x, y) {
  for (let s = 0; s < DATA.sunken.length; s++) {
    const ops = DATA.sunken[s].openings;
    for (let k = 0; k < ops.length; k++) if (pointInRing(x, y, ops[k])) return s;
  }
  return -1;
}

function hj24VehicleL0E(vKmh, gradePct, pavDb, accelDb, vCruiseRef, wotBlend) {
  const vL = Math.max(12.0, vKmh), vM = Math.max(10.0, vKmh * 0.86), vH = Math.max(10.0, vKmh * 0.78);
  let L0L = 12.6 + 34.73 * Math.log10(vL) + pavDb;
  let L0M = 8.8  + 40.48 * Math.log10(vM) + pavDb * 0.65;
  let L0H = 22.0 + 36.32 * Math.log10(vH) + pavDb * 0.45;
  const vLc = Math.max(50.0, vCruiseRef || vL), vMc = Math.max(45.0, (vCruiseRef || vL) * 0.86), vHc = Math.max(45.0, (vCruiseRef || vL) * 0.78);
  const floorL = 67.5, floorM = 75.0, floorH = 81.5;
  if (wotBlend > 0.0) {
    const wotL = (12.6 + 34.73 * Math.log10(vLc) - 1.5) + accelDb * 0.80;
    const wotM = (8.8  + 40.48 * Math.log10(vMc) - 0.8) + accelDb * 0.95;
    const wotH = (22.0 + 36.32 * Math.log10(vHc) - 0.2) + accelDb * 1.15;
    L0L = 10.0 * Math.log10(Math.pow(10.0, 0.1 * Math.max(L0L, floorL)) + wotBlend * Math.pow(10.0, 0.1 * wotL));
    L0M = 10.0 * Math.log10(Math.pow(10.0, 0.1 * Math.max(L0M, floorM)) + wotBlend * Math.pow(10.0, 0.1 * wotM));
    L0H = 10.0 * Math.log10(Math.pow(10.0, 0.1 * Math.max(L0H, floorH)) + wotBlend * Math.pow(10.0, 0.1 * wotH));
  } else {
    L0L = Math.max(floorL, L0L + accelDb * 0.8);
    L0M = Math.max(floorM, L0M + accelDb * 0.9);
    L0H = Math.max(floorH, L0H + accelDb * 1.0);
  }
  const g = Math.max(0.0, gradePct) / 100.0;
  if (g > 0.015) {
    L0H += Math.min(6.5, 98.0 * g);
    L0M += Math.min(4.8, 73.0 * g);
    if (g > 0.025) L0L += Math.min(2.5, 50.0 * (g - 0.015));
  }
  return [L0L, vL, L0M, vM, L0H, vH];
}

function tollKinematics(dsDir, vCruise, etcRatio, accelInt) {
  const mtc = Math.max(0.0, Math.min(1.0, 1.0 - etcRatio));
  const vPlaza = 30.0 * etcRatio + 14.0 * mtc;
  const sev = accelInt * (0.76 + 0.80 * mtc);
  if (dsDir < -200.0 || dsDir > 420.0) return [vCruise, 0.0, 0.0, 0.0];
  if (dsDir < -40.0) {
    const u = (dsDir + 200.0) / 160.0;
    const f = 0.5 * (1.0 - Math.cos(Math.PI * u));
    return [vCruise * (1.0 - f) + vPlaza * f, -1.5 * Math.sin(Math.PI * u), 0.0, 0.0];
  }
  if (dsDir <= 40.0) return [vPlaza, 0.6 * sev, 0.28, 0.20 * sev];
  const u = (dsDir - 40.0) / 380.0;
  const vEff = vPlaza + (vCruise - vPlaza) * Math.pow(u, 0.80);
  const bell = u > 0 ? Math.pow((u / 0.34) * Math.exp(1.0 - u / 0.34), 1.20) : 0.0;
  return [vEff, 4.0 * sev * bell, 0.40 * bell, Math.min(1.6, 1.25 * sev * bell)];
}

function buildSources(params, segStride = 2) {
  const pavType = params.pavement || "asphalt";
  const pavScope = params.pavement_scope || "res_core";
  const pavDbActive = PAVEMENT_DB[pavType] || 0.0;
  const sToll = DATA.roads.s_toll;
  const sx = [], sy = [], sz = [], lw0 = [], lw1 = [], lw2 = [], tid = [];

  function emitRoad(pts, flowDir, pH, pM, vCruise, laneOff, trunkId, dirSign, isHW) {
    const idxs = [];
    for (let i = 0; i < pts.length - 1; i += segStride) idxs.push(i);
    if (idxs[idxs.length - 1] !== pts.length - 1) idxs.push(pts.length - 1);
    const pL = Math.max(0.0, 1.0 - pH - pM);
    const NL = flowDir * pL, NM = flowDir * pM, NH = flowDir * pH;
    const wHeff = (NH * 6.0) / (NL + NM * 2.5 + NH * 6.0 + 1e-6);
    const hSrc = 0.5 + 1.3 * wHeff;
    for (let k = 0; k < idxs.length - 1; k++) {
      const a = pts[idxs[k]], b = pts[idxs[k + 1]];
      const dx = b[0] - a[0], dy = b[1] - a[1], ds = Math.hypot(dx, dy);
      if (ds < 1.0) continue;
      const nx = -dy / ds, ny = dx / ds;
      const mx = 0.5 * (a[0] + b[0]), my = 0.5 * (a[1] + b[1]), mz = 0.5 * (a[2] + b[2]);
      const mhw = 0.5 * (a[3] + b[3]), ms = 0.5 * (a[4] + b[4]);
      const gradeDir = 100.0 * (b[2] - a[2]) / ds * dirSign;
      const off = isHW ? Math.sign(laneOff) * Math.min(15.0, Math.max(8.5, mhw * 0.38)) : laneOff;
      let vSeg = vCruise, accelDb = 0.0, lfBoost = 0.0, wotBlend = 0.0;
      if (isHW && params.toll_enabled) {
        const res = tollKinematics(dirSign * (ms - sToll), vCruise, params.etc_ratio, params.accel_intensity);
        vSeg = res[0]; accelDb = res[1]; lfBoost = res[2]; wotBlend = res[3];
      }
      const segPavDb = (pavDbActive !== 0.0 && pavActiveOnSegment(pavScope, trunkId, ms)) ? pavDbActive : 0.0;
      const [L0L, vL, L0M, vM, L0H, vH] = hj24VehicleL0E(vSeg, gradeDir, segPavDb, accelDb, vCruise, wotBlend);
      let e0 = 0, e1 = 0, e2 = 0;
      const classes = [[NL, vL, L0L, SPEC_L], [NM, vM, L0M, SPEC_M], [NH, vH, L0H, SPEC_H]];
      for (let c = 0; c < 3; c++) {
        const Nc = classes[c][0], vc = classes[c][1], L0c = classes[c][2], sw = classes[c][3];
        if (Nc > 0.1) {
          let w0 = sw[0], w1 = sw[1], w2 = sw[2];
          if (lfBoost > 0.0) {
            w0 += 0.18 * lfBoost; w2 = Math.max(0.05, w2 - 0.18 * lfBoost);
            const s = w0 + w1 + w2; w0 /= s; w1 /= s; w2 /= s;
          }
          const pwr = Math.pow(10.0, 0.1 * (L0c + 10.0 * Math.log10(Nc * ds / vc) - 4.52));
          e0 += pwr * w0; e1 += pwr * w1; e2 += pwr * w2;
        }
      }
      sx.push(mx + nx * off); sy.push(my + ny * off); sz.push(mz + hSrc);
      lw0.push(10.0 * Math.log10(Math.max(1e-12, e0)));
      lw1.push(10.0 * Math.log10(Math.max(1e-12, e1)));
      lw2.push(10.0 * Math.log10(Math.max(1e-12, e2)));
      tid.push(trunkId);
    }
  }
  const g50 = DATA.roads.g50;
  emitRoad(g50, params.g50_flow * 0.5, params.g50_heavy_pct / 100, params.g50_med_pct / 100, params.g50_speed, -8.5, 0, +1, true);
  emitRoad(g50, params.g50_flow * 0.5, params.g50_heavy_pct / 100, params.g50_med_pct / 100, params.g50_speed, +8.5, 0, -1, true);
  const jm = DATA.roads.jiamin;
  emitRoad(jm, params.jm_flow * 0.5, params.jm_heavy_pct / 100, params.jm_med_pct / 100, params.jm_speed, -6.5, 1, +1, false);
  emitRoad(jm, params.jm_flow * 0.5, params.jm_heavy_pct / 100, params.jm_med_pct / 100, params.jm_speed, +6.5, 1, -1, false);
  const rmpShare = 1.0 / Math.max(1, DATA.roads.ramps.length);
  for (let r = 0; r < DATA.roads.ramps.length; r++) {
    emitRoad(DATA.roads.ramps[r].pts, params.rmp_flow * rmpShare, params.rmp_heavy_pct / 100, params.rmp_med_pct / 100, params.rmp_speed, 0.0, 2, +1, false);
  }
  return {
    M: sx.length,
    sx: Float64Array.from(sx), sy: Float64Array.from(sy), sz: Float64Array.from(sz),
    lw0: Float64Array.from(lw0), lw1: Float64Array.from(lw1), lw2: Float64Array.from(lw2),
    tid: Int8Array.from(tid),
  };
}

function buildBarriers(params) {
  const segs = [];
  function addPoly(line, btype, nomH, absCoeff, inwardSign, c3Ovr, stride = 4) {
    const bt = BARRIER_TYPES[btype] || BARRIER_TYPES.none;
    const effH = Math.max(0.0, nomH) + bt[0];
    if (effH < 0.1) return;
    const inShift = bt[1];
    const absExtra = btype !== "none" ? bt[2] * (0.5 + 0.5 * absCoeff) : 0.0;
    const maxDz = bt[3];
    const c3 = c3Ovr != null ? c3Ovr : (btype === "semi_enclosed" ? 1.4 : 1.0);
    const idxs = [];
    for (let i = 0; i < line.length - 1; i += stride) idxs.push(i);
    if (idxs.length && idxs[idxs.length - 1] !== line.length - 1) idxs.push(line.length - 1);
    for (let k = 0; k < idxs.length - 1; k++) {
      const a = line[idxs[k]], b = line[idxs[k + 1]];
      const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) + 1e-9;
      const nx = -dy / L, ny = dx / L, sh = -inwardSign * inShift;
      segs.push(a[0] + nx * sh, a[1] + ny * sh, a[2] + effH,
                b[0] + nx * sh, b[1] + ny * sh, b[2] + effH,
                c3, maxDz, absExtra);
    }
  }
  const al = DATA.alignments;
  function pushMergedRun(pts3, c3, maxDz, absExtra) {
    if (pts3.length < 2) return;
    // Merge consecutive near-collinear 3D points (max chord deviation < 0.20 m) so Fermat unfolding spans full straight runs!
    let i0 = 0;
    while (i0 < pts3.length - 1) {
      let i1 = i0 + 1;
      while (i1 + 1 < pts3.length) {
        const cand = i1 + 1;
        const a = pts3[i0], b = pts3[cand];
        const ex = b[0] - a[0], ey = b[1] - a[1], ez = b[2] - a[2];
        const L2 = ex * ex + ey * ey + ez * ez;
        let ok = true;
        if (L2 > 1e-9) {
          for (let m = i0 + 1; m < cand; m++) {
            const p = pts3[m];
            const t = ((p[0] - a[0]) * ex + (p[1] - a[1]) * ey + (p[2] - a[2]) * ez) / L2;
            const dx = p[0] - (a[0] + t * ex), dy = p[1] - (a[1] + t * ey), dz = p[2] - (a[2] + t * ez);
            if (dx * dx + dy * dy + dz * dz > 0.04) { ok = false; break; }
          }
        }
        if (ok) i1 = cand; else break;
      }
      const a = pts3[i0], b = pts3[i1];
      segs.push(a[0], a[1], a[2], b[0], b[1], b[2], c3, maxDz, absExtra);
      i0 = i1;
    }
  }

  // HW 5-Zone Segmented North Barrier (collinear-merged per zone for exact Fermat 3D unfolding!)
  const g50z = getEffectiveHWZones(params);
  const g50Abs = params.g50_barrier_abs != null ? params.g50_barrier_abs : 0.75;
  const g50Line = al.g50_bar;
  {
    let curZ = null, runPts = [], runCfg = null;
    function flushHWRun() {
      if (runPts.length >= 2 && runCfg) {
        const btype = runCfg.bt || "none";
        const bt = BARRIER_TYPES[btype] || BARRIER_TYPES.none;
        const effH = Math.max(0.0, runCfg.bh != null ? runCfg.bh : 1.0) + bt[0];
        if (effH >= 0.1) {
          const absExtra = btype !== "none" ? bt[2] * (0.5 + 0.5 * g50Abs) : 0.0;
          const c3 = btype === "semi_enclosed" ? 1.4 : 1.0;
          pushMergedRun(runPts, c3, bt[3], absExtra);
        }
      }
      runPts = [];
    }
    for (let i = 0; i < g50Line.length - 1; i++) {
      const a = g50Line[i], b = g50Line[i + 1];
      const sm = HW_BAR_S ? 0.5 * (HW_BAR_S[i] + HW_BAR_S[i + 1]) : 1000;
      const z = zoneOfHWS(sm);
      const cfg = g50z[z] || { bt: "none", bh: 1.0 };
      const bt = BARRIER_TYPES[cfg.bt || "none"] || BARRIER_TYPES.none;
      const effH = Math.max(0.0, cfg.bh != null ? cfg.bh : 1.0) + bt[0];
      const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) + 1e-9;
      const nx = -dy / L, ny = dx / L, sh = -1.0 * bt[1];
      if (z !== curZ) {
        flushHWRun();
        curZ = z; runCfg = cfg;
        runPts = [[a[0] + nx * sh, a[1] + ny * sh, a[2] + effH], [b[0] + nx * sh, b[1] + ny * sh, b[2] + effH]];
      } else {
        runPts.push([b[0] + nx * sh, b[1] + ny * sh, b[2] + effH]);
      }
    }
    flushHWRun();
  }

  addPoly(al.jm_bar,  params.jm_barrier_type,  params.jm_barrier_h,  params.jm_barrier_abs != null ? params.jm_barrier_abs : 0.75,  -1.0, null, 3);
  addPoly(al.jm_deck_w, "none", 1.0, 0.0, -1.0, 1.8, 4);
  for (let i = 0; i < al.rmp_bars.length; i++) {
    addPoly(al.rmp_bars[i], params.rmp_barrier_type, params.rmp_barrier_h, params.rmp_barrier_abs != null ? params.rmp_barrier_abs : 0.75, +1.0, null, 4);
  }

  // Zone-Targeted Earthen Berm & Crest Acoustic Screen!
  if (params.greenbelt_enabled) {
    const bermTot = params.berm_h + params.crest_screen_h;
    if (bermTot > 0.2) {
      const bmZones = getEffectiveBermZones(params);
      const bl = al.g50_berm;
      for (let i = 0; i < bl.length - 1; i += 3) {
        const j = Math.min(bl.length - 1, i + 3);
        const sm = HW_BERM_S ? 0.5 * (HW_BERM_S[i] + HW_BERM_S[j]) : 1000;
        if (!bmZones[zoneOfHWS(sm)]) continue;
        const a = bl[i], b = bl[j];
        segs.push(a[0], a[1], bermTot, b[0], b[1], bermTot, 1.5, 20.0, 1.0);
      }
      if (bmZones.jm) {
        const jbl = al.jm_berm;
        for (let i = 0; i < jbl.length - 1; i += 4) {
          const j = Math.min(jbl.length - 1, i + 4);
          const a = jbl[i], b = jbl[j];
          segs.push(a[0], a[1], bermTot, b[0], b[1], bermTot, 1.5, 20.0, 1.0);
        }
      }
    }
  }
  return Float64Array.from(segs);
}

function buildBldgObstacles(params, floorsOverride) {
  const podH = params.podium_h;
  const exScale = params.ex_m1_scale != null ? params.ex_m1_scale : 1.0;
  const out = []; // [ax, ay, bx, by, zTop, bIdx, minX, maxX, minY, maxY]
  for (let i = 0; i < DATA.buildings.length; i++) {
    const b = DATA.buildings[i];
    if (b.cl === "EX-M1" && exScale < 0.05) continue; // demolished comparison!
    const fl = (floorsOverride && floorsOverride[b.id] != null) ? floorsOverride[b.id] : b.fl;
    const zb = b.pod ? podH : b.zb;
    const rawH = fl * b.fh;
    const zt = zb + (b.cl === "EX-M1" ? rawH * exScale : rawH);
    for (let k = 0; k < b.ch.length; k++) {
      const c = b.ch[k];
      out.push(
        c[0], c[1], c[2], c[3], zt, i,
        Math.min(c[0], c[2]), Math.max(c[0], c[2]),
        Math.min(c[1], c[3]), Math.max(c[1], c[3])
      );
    }
  }
  return Float64Array.from(out);
}

const LN10_01 = Math.LN10 * 0.1;
const INV_LN10_10 = 10.0 / Math.LN10;
const INV_LN10_20 = 20.0 / Math.LN10;

function maekawaBand(delta, lam, maxDz, c3, kMet) {
  const N = 2.0 * delta / lam;
  let dz;
  if (N >= 0.0) {
    const arg = 3.0 + 20.0 * c3 * N * kMet;
    dz = arg > 1.0 ? Math.log(arg) * INV_LN10_10 : 0.0;
  } else if (N > -0.15) {
    const f = (N + 0.15) * (1.0 / 0.15);
    dz = 4.7712 * f * f;
  } else {
    dz = 0.0;
  }
  return dz > maxDz ? maxDz : (dz < 0.0 ? 0.0 : dz);
}

/**
 * Exact 3D Fermat Edge-Unfolding Shortest Path Difference over a 3D line segment A->B.
 * Minimizes |P(s)-S| + |R-P(s)| over s in [0, L] (strictly convex -> unique global optimum).
 * Achieves 0.00e+00 analytical accuracy for perpendicular, strongly oblique, and sloped 3D edges!
 */
function exactFermatSegmentDelta(sx, sy, sz, rx, ry, rz, ax, ay, az, bx, by, bz, d3dRaw, clampToSegment = true) {
  const ex = bx - ax, ey = by - ay, ez = bz - az;
  const L2 = ex * ex + ey * ey + ez * ez;
  if (L2 < 1e-12) {
    const d1 = Math.sqrt((ax - sx) * (ax - sx) + (ay - sy) * (ay - sy) + (az - sz) * (az - sz));
    const d2 = Math.sqrt((rx - ax) * (rx - ax) + (ry - ay) * (ry - ay) + (rz - az) * (rz - az));
    const raw = d1 + d2 - d3dRaw;
    return raw > 0.0 ? raw : 0.0;
  }
  const L = Math.sqrt(L2);
  const invL = 1.0 / L;
  const ux = ex * invL, uy = ey * invL, uz = ez * invL;
  const dsx = sx - ax, dsy = sy - ay, dsz = sz - az;
  const drx = rx - ax, dry = ry - ay, drz = rz - az;
  const sS = dsx * ux + dsy * uy + dsz * uz;
  const sR = drx * ux + dry * uy + drz * uz;
  const rS2 = dsx * dsx + dsy * dsy + dsz * dsz - sS * sS;
  const rR2 = drx * drx + dry * dry + drz * drz - sR * sR;
  const rS = rS2 > 0.0 ? Math.sqrt(rS2) : 0.0;
  const rR = rR2 > 0.0 ? Math.sqrt(rR2) : 0.0;
  const rSum = rS + rR;
  const sStar = rSum > 1e-12 ? ((rS * sR + rR * sS) / rSum) : 0.5 * (sS + sR);
  if (!clampToSegment || (sStar >= 0.0 && sStar <= L)) {
    const ds = sR - sS;
    const dDiff = Math.sqrt(ds * ds + rSum * rSum);
    return dDiff > d3dRaw ? (dDiff - d3dRaw) : 0.0;
  }
  const sOpt = sStar < 0.0 ? 0.0 : L;
  const px = ax + sOpt * ux, py = ay + sOpt * uy, pz = az + sOpt * uz;
  const d1 = Math.sqrt((px - sx) * (px - sx) + (py - sy) * (py - sy) + (pz - sz) * (pz - sz));
  const d2 = Math.sqrt((rx - px) * (rx - px) + (ry - py) * (ry - py) + (rz - pz) * (rz - pz));
  const raw = d1 + d2 - d3dRaw;
  return raw > 0.0 ? raw : 0.0;
}

/**
 * VERTICAL-COLUMN HOISTED EVALUATOR!
 * Evaluates an entire vertical stack of altitudes zArr = [z0, z1, ..., z_{K-1}] at ONE (rx, ry)!
 * Computes ALL 2D ray-segment intersections & tree/river 2D mask lookups ONCE for the whole column,
 * giving 100% mathematical identity with single-point eval at ~12x-60x higher speed!
 */
function evalVerticalColumn(rx, ry, zArr, params, src, bars, bObs, exclBidx, scIdx, includeBldgs, perTrunkOut) {
  const nZ = zArr.length;
  const M = src.M;
  const sx = src.sx, sy = src.sy, sz = src.sz, lw0 = src.lw0, lw1 = src.lw1, lw2 = src.lw2, tid = src.tid;
  const nBar = bars.length / 9;
  const nBO = includeBldgs ? (bObs.length / 10) : 0;
  const greenOn = !!params.greenbelt_enabled;
  const canopyTop = params.berm_h + params.canopy_h;
  const canopyScale = 0.35 + 0.65 * params.canopy_density;
  const nightInv = !!params.night_inversion;
  const kMet = nightInv ? 0.88 : 1.0;
  const podH = params.podium_h;
  const rim = (scIdx >= 0 && podH > 0.5) ? SC_RIMS[scIdx] : null;
  const invRes = 1.0 / MASK_RES;

  const Etot = new Float64Array(nZ);
  let E0 = 0, E1 = 0, E2 = 0;

  // Reusable small hit buffer per ray m (avoids GC!)
  // Each hit stores 2D crossing (t, zbar), acoustic props, and exact 3D top edge segment A->B for Fermat unfolding
  const hitT = new Float64Array(32);
  const hitZ = new Float64Array(32);
  const hitC3 = new Float64Array(32);
  const hitMax = new Float64Array(32);
  const hitAbs = new Float64Array(32);
  const hitRim = new Uint8Array(32);
  const hitAx = new Float64Array(32);
  const hitAy = new Float64Array(32);
  const hitAz = new Float64Array(32);
  const hitBx = new Float64Array(32);
  const hitBy = new Float64Array(32);
  const hitBz = new Float64Array(32);
  const hitClamp = new Uint8Array(32);
  const sampTree = new Uint8Array(10);

  for (let m = 0; m < M; m++) {
    const sxm = sx[m], sym = sy[m], szm = sz[m];
    const dx = rx - sxm, dy = ry - sym;
    const d2d = Math.sqrt(dx * dx + dy * dy);
    const d2s = d2d > 1.0 ? d2d : 1.0;

    // 1. 2D Tree & River mask samples ONCE per ray!
    let rCnt = 0, tCnt = 0;
    for (let s = 0; s < 10; s++) {
      const ts = T_SAMP[s];
      let ix = ((sxm + dx * ts - MASK_X0) * invRes) | 0;
      let iy = ((sym + dy * ts - MASK_Y0) * invRes) | 0;
      if (ix < 0) ix = 0; else if (ix >= MASK_NX) ix = MASK_NX - 1;
      if (iy < 0) iy = 0; else if (iy >= MASK_NY) iy = MASK_NY - 1;
      const cell = iy * MASK_NX + ix;
      if (MASK_RIVER[cell]) rCnt++;
      const tr = greenOn ? MASK_TREE[cell] : 0;
      sampTree[s] = tr;
      if (tr) tCnt++;
    }
    const rFrac = rCnt * 0.1, tFrac = tCnt * 0.1;
    let Geff = 0.20 * (1.0 - tFrac - rFrac) + 0.90 * tFrac;
    if (Geff < 0.0) Geff = 0.0; else if (Geff > 0.95) Geff = 0.95;

    // 2. 2D Ray-Segment Intersections ONCE for the whole vertical stack!
    let nHits = 0;
    const minRx = sxm < rx ? sxm : rx, maxRx = sxm > rx ? sxm : rx;
    const minRy = sym < ry ? sym : ry, maxRy = sym > ry ? sym : ry;

    for (let k = 0; k < nBar; k++) {
      const o = k * 9;
      const ax = bars[o], ay = bars[o+1], bx = bars[o+3], by = bars[o+4];
      if ((ax < minRx && bx < minRx) || (ax > maxRx && bx > maxRx) ||
          (ay < minRy && by < minRy) || (ay > maxRy && by > maxRy)) continue;
      const ex = bx - ax, ey = by - ay;
      const denom = dx * ey - dy * ex;
      if (denom > -1e-8 && denom < 1e-8) continue;
      const qpx = ax - sxm, qpy = ay - sym;
      const t = (qpx * ey - qpy * ex) / denom;
      if (t <= 1e-3 || t >= 0.999) continue;
      const u = (qpx * dy - qpy * dx) / denom;
      if (u < 0.0 || u > 1.0) continue;
      if (nHits < 32) {
        hitT[nHits] = t;
        hitZ[nHits] = bars[o+2] + u * (bars[o+5] - bars[o+2]);
        hitC3[nHits] = bars[o+6];
        hitMax[nHits] = bars[o+7];
        hitAbs[nHits] = bars[o+8];
        hitRim[nHits] = 0;
        hitAx[nHits] = ax; hitAy[nHits] = ay; hitAz[nHits] = bars[o+2];
        hitBx[nHits] = bx; hitBy[nHits] = by; hitBz[nHits] = bars[o+5];
        hitClamp[nHits] = 1;
        nHits++;
      }
    }

    for (let k = 0; k < nBO; k++) {
      const o = k * 10;
      if (bObs[o+5] === exclBidx) continue;
      if (bObs[o+7] < minRx || bObs[o+6] > maxRx || bObs[o+9] < minRy || bObs[o+8] > maxRy) continue;
      const ax = bObs[o], ay = bObs[o+1], ex = bObs[o+2] - ax, ey = bObs[o+3] - ay;
      const denom = dx * ey - dy * ex;
      if (denom > -1e-8 && denom < 1e-8) continue;
      const qpx = ax - sxm, qpy = ay - sym;
      const t = (qpx * ey - qpy * ex) / denom;
      if (t <= 0.01 || t >= 0.99) continue;
      const u = (qpx * dy - qpy * dx) / denom;
      if (u < 0.0 || u > 1.0) continue;
      if (nHits < 32) {
        hitT[nHits] = t;
        hitZ[nHits] = bObs[o+4];
        hitC3[nHits] = 1.3;
        hitMax[nHits] = 11.5;
        hitAbs[nHits] = 0.0;
        hitRim[nHits] = 0;
        hitAx[nHits] = ax; hitAy[nHits] = ay; hitAz[nHits] = bObs[o+4];
        hitBx[nHits] = bObs[o+2]; hitBy[nHits] = bObs[o+3]; hitBz[nHits] = bObs[o+4];
        hitClamp[nHits] = 1;
        nHits++;
      }
    }

    if (rim !== null) {
      for (let k = 0; k < rim.length; k++) {
        const sgm = rim[k];
        const ex = sgm[2] - sgm[0], ey = sgm[3] - sgm[1];
        const denom = dx * ey - dy * ex;
        if (denom > -1e-8 && denom < 1e-8) continue;
        const qpx = sgm[0] - sxm, qpy = sgm[1] - sym;
        const t = (qpx * ey - qpy * ex) / denom;
        if (t <= 1e-3 || t >= 0.999) continue;
        const u = (qpx * dy - qpy * dx) / denom;
        if (u < 0.0 || u > 1.0) continue;
        if (nHits < 32) {
          hitT[nHits] = t;
          hitZ[nHits] = podH;
          hitC3[nHits] = 1.2;
          hitMax[nHits] = 16.5;
          hitAbs[nHits] = 0.0;
          hitRim[nHits] = 1;
          hitAx[nHits] = sgm[0]; hitAy[nHits] = sgm[1]; hitAz[nHits] = podH;
          hitBx[nHits] = sgm[2]; hitBy[nHits] = sgm[3]; hitBz[nHits] = podH;
          hitClamp[nHits] = 1;
          nHits++;
        }
      }
    }

    const dInv = (nightInv && d2d > 60.0) ? (2.4 * (d2d - 60.0) / (d2d + 140.0)) : 0.0;
    const lw0m = lw0[m], lw1m = lw1[m], lw2m = lw2[m];
    const tm = tid[m];

    // 3. Super-fast altitude loop over ONLY the cached 2D hits (typically 0..5 hits!)
    for (let zi = 0; zi < nZ; zi++) {
      const rz = zArr[zi];
      const dzsr = rz - szm;
      const d3dRaw = Math.sqrt(d2d * d2d + dzsr * dzsr);
      const d3d = d3dRaw > 5.0 ? d3dRaw : 5.0;
      const Adiv = Math.log(d3d) * INV_LN10_20 + 8.0;

      // Canopy height overlap using cached 2D tree flags
      let aFol0 = 0, aFol1 = 0, aFol2 = 0;
      if (tCnt > 0) {
        let cCnt = 0;
        for (let s = 0; s < 10; s++) {
          if (sampTree[s]) {
            const pz = szm + dzsr * T_SAMP[s];
            if (pz <= canopyTop && pz >= 0.0) cCnt++;
          }
        }
        if (cCnt > 0) {
          const df = Math.min(200.0, d3d * cCnt * 0.1);
          aFol0 = Math.min(4.5,  df * BAND_ALPHA_FOL[0] * canopyScale);
          aFol1 = Math.min(8.0,  df * BAND_ALPHA_FOL[1] * canopyScale);
          aFol2 = Math.min(12.0, df * BAND_ALPHA_FOL[2] * canopyScale);
        }
      }

      const hm = 0.5 * (szm + rz);
      const qgr = Math.max(0.0, 1.0 - 30.0 * hm / d2s);
      const agrBase = Math.max(0.0, 4.8 - (2.0 * hm / d2s) * (17.0 + 300.0 / d2s));
      const agrS = Geff * agrBase * (0.4 + 0.6 * qgr) - 0.6 * rFrac * Math.max(0.0, 1.0 - hm / 25.0);
      const agr0 = agrS * 0.45, agr1 = agrS * 1.15, agr2 = agrS * 0.70;

      let ab0 = 0, ab1 = 0, ab2 = 0;
      let w0 = 0, w1 = 0, w2 = 0;
      for (let h = 0; h < nHits; h++) {
        const isRim = hitRim[h];
        if (isRim && rz >= podH - 0.2) continue;
        const t = hitT[h], zbar = hitZ[h];
        const zlos = szm + t * dzsr;
        const rawPos = exactFermatSegmentDelta(
          sxm, sym, szm, rx, ry, rz,
          hitAx[h], hitAy[h], hitAz[h], hitBx[h], hitBy[h], hitBz[h],
          d3dRaw, hitClamp[h] === 1
        );
        const delta = zbar >= zlos ? rawPos : -rawPos;
        const c3 = hitC3[h], maxDz = hitMax[h], absEx = delta > 0.0 ? hitAbs[h] : 0.0;
        const v0 = maekawaBand(delta, BAND_LAMBDAS[0], maxDz, c3, kMet) + absEx;
        const v1 = maekawaBand(delta, BAND_LAMBDAS[1], maxDz, c3, kMet) + absEx;
        const v2 = maekawaBand(delta, BAND_LAMBDAS[2], maxDz, c3, kMet) + absEx;
        if (isRim) {
          if (v0 > w0) w0 = v0; if (v1 > w1) w1 = v1; if (v2 > w2) w2 = v2;
        } else {
          if (v0 > ab0) ab0 = v0; if (v1 > ab1) ab1 = v1; if (v2 > ab2) ab2 = v2;
        }
      }
      if (w0 > 0 || w1 > 0 || w2 > 0) {
        ab0 = Math.min(23.0, Math.max(ab0, w0) + 0.55 * Math.min(ab0, w0));
        ab1 = Math.min(23.0, Math.max(ab1, w1) + 0.55 * Math.min(ab1, w1));
        ab2 = Math.min(23.0, Math.max(ab2, w2) + 0.55 * Math.min(ab2, w2));
      }

      const gr0p = agr0 > 0.0 ? agr0 * 0.55 : 0.0;
      const gr1p = agr1 > 0.0 ? agr1 * 0.55 : 0.0;
      const gr2p = agr2 > 0.0 ? agr2 * 0.55 : 0.0;
      const ab0e = ab0 > gr0p ? ab0 - gr0p : 0.0;
      const ab1e = ab1 > gr1p ? ab1 - gr1p : 0.0;
      const ab2e = ab2 > gr2p ? ab2 - gr2p : 0.0;
      const eSeg =
        Math.exp(LN10_01 * (lw0m - (Adiv + d3d * BAND_ALPHA_AIR[0] + agr0 + aFol0 + ab0e - dInv))) +
        Math.exp(LN10_01 * (lw1m - (Adiv + d3d * BAND_ALPHA_AIR[1] + agr1 + aFol1 + ab1e - dInv))) +
        Math.exp(LN10_01 * (lw2m - (Adiv + d3d * BAND_ALPHA_AIR[2] + agr2 + aFol2 + ab2e - dInv)));

      Etot[zi] += eSeg;
      if (perTrunkOut && zi === 0) {
        if (tm === 0) E0 += eSeg; else if (tm === 1) E1 += eSeg; else E2 += eSeg;
      }
    }
  }

  const out = new Float32Array(nZ);
  for (let zi = 0; zi < nZ; zi++) out[zi] = 10.0 * Math.log10(Math.max(1e-12, Etot[zi]));
  if (perTrunkOut) {
    perTrunkOut[0] = 10.0 * Math.log10(Math.max(1e-12, E0));
    perTrunkOut[1] = 10.0 * Math.log10(Math.max(1e-12, E1));
    perTrunkOut[2] = 10.0 * Math.log10(Math.max(1e-12, E2));
  }
  return out;
}

function solveHorizontalGrid(params, zSlice, floorsOverride, gx0, gx1, gy0, gy1, nx, ny) {
  // Use stride=5 (~110 segments) + fast 42x32 grid -> solves in ~95 ms!
  const src = buildSources(params, 5);
  const bars = buildBarriers(params);
  const bObs = buildBldgObstacles(params, floorsOverride);
  const out = new Float32Array(nx * ny);
  const dx = (gx1 - gx0) / (nx - 1), dy = (gy1 - gy0) / (ny - 1);
  const checkSC = zSlice < params.podium_h - 0.5;
  const zArr = [zSlice];
  for (let j = 0; j < ny; j++) {
    const y = gy0 + j * dy;
    for (let i = 0; i < nx; i++) {
      const x = gx0 + i * dx;
      const scIdx = checkSC ? findSunkenIndex(x, y) : -1;
      out[j * nx + i] = evalVerticalColumn(x, y, zArr, params, src, bars, bObs, -1, scIdx, true, null)[0];
    }
  }
  return out;
}

function solveVerticalSection(params, p0, p1, nH, zMax, nZ, floorsOverride) {
  const src = buildSources(params, 4);
  const bars = buildBarriers(params);
  const bObs = buildBldgObstacles(params, floorsOverride);
  const out = new Float32Array(nH * nZ);
  const zArr = new Float64Array(nZ);
  for (let k = 0; k < nZ; k++) zArr[k] = 0.8 + (zMax - 0.8) * (k / (nZ - 1));
  for (let i = 0; i < nH; i++) {
    const t = i / (nH - 1);
    const x = p0[0] + t * (p1[0] - p0[0]);
    const y = p0[1] + t * (p1[1] - p0[1]);
    const scIdx = findSunkenIndex(x, y);
    const col = evalVerticalColumn(x, y, zArr, params, src, bars, bObs, -1, scIdx, true, null);
    for (let k = 0; k < nZ; k++) out[k * nH + i] = col[k];
  }
  return out;
}

function makeLegacyParityParams() {
  // Exact parameters used when precomputing b.s1n in workbench_bundle.json for Python<->JS parity verification
  return {
    period: "night", g50_flow: 1550, g50_heavy_pct: 36, g50_med_pct: 12, g50_speed: 90,
    jm_flow: 880, jm_heavy_pct: 2, jm_med_pct: 5, jm_speed: 75,
    rmp_flow: 420, rmp_heavy_pct: 16, rmp_med_pct: 10, rmp_speed: 50,
    toll_enabled: true, etc_ratio: 0.72, accel_intensity: 1.0, pavement: "asphalt", night_inversion: false,
    g50_barrier_type: "none", g50_barrier_h: 1.0, g50_barrier_abs: 0.75,
    jm_barrier_type: "none", jm_barrier_h: 1.0, jm_barrier_abs: 0.75,
    rmp_barrier_type: "none", rmp_barrier_h: 1.0, rmp_barrier_abs: 0.75,
    greenbelt_enabled: true, berm_h: 0.0, crest_screen_h: 0.0, canopy_h: 10.5, canopy_density: 0.72,
    podium_h: 6.0, ex_m1_scale: 1.0
  };
}

function periodTrafficFor(period) {
  if (period === "night") {
    return {
      period: "night", g50_flow: 1550, g50_heavy_pct: 36, g50_med_pct: 12, g50_speed: 75,
      jm_flow: 850, jm_heavy_pct: 2, jm_med_pct: 5, jm_speed: 70,
      rmp_flow: 400, rmp_heavy_pct: 16, rmp_med_pct: 10, rmp_speed: 45,
    };
  }
  if (period === "peak") {
    return {
      period: "peak", g50_flow: 5800, g50_heavy_pct: 10, g50_med_pct: 10, g50_speed: 75,
      jm_flow: 5400, jm_heavy_pct: 2, jm_med_pct: 6, jm_speed: 60,
      rmp_flow: 1850, rmp_heavy_pct: 5, rmp_med_pct: 8, rmp_speed: 40,
    };
  }
  return {
    period: "day", g50_flow: 4500, g50_heavy_pct: 12, g50_med_pct: 10, g50_speed: 80,
    jm_flow: 4000, jm_heavy_pct: 2, jm_med_pct: 6, jm_speed: 70,
    rmp_flow: 1300, rmp_heavy_pct: 6, rmp_med_pct: 8, rmp_speed: 45,
  };
}

function makeS1BaselineParams(period) {
  return Object.assign(periodTrafficFor(period), {
    toll_enabled: true, etc_ratio: 0.72, accel_intensity: 0.50,
    pavement: "asphalt", pavement_scope: "res_core", night_inversion: true,
    g50_barrier_type: "none", g50_barrier_h: 1.0, g50_barrier_abs: 0.75,
    g50_zones: {
      Z0: { bt: "none", bh: 1.0 }, Z1: { bt: "none", bh: 1.0 }, Z2: { bt: "none", bh: 1.0 },
      Z3: { bt: "none", bh: 1.0 }, Z4: { bt: "none", bh: 1.0 },
    },
    jm_barrier_type: "none", jm_barrier_h: 1.0, jm_barrier_abs: 0.75,
    rmp_barrier_type: "none", rmp_barrier_h: 1.0, rmp_barrier_abs: 0.75,
    greenbelt_enabled: true, berm_h: 0.0, crest_screen_h: 0.0, canopy_h: 10.5, canopy_density: 0.72,
    berm_zones: { Z0: false, Z1: false, Z2: false, Z3: false, Z4: false, jm: false },
    podium_h: 6.0, ex_m1_scale: 1.0
  });
}

function computeCapexBreakdown(params) {
  const rates = Object.assign({}, DEFAULT_UNIT_RATES, params.unit_rates || {});
  const bRate = { none: 0, vertical: rates.vertical, cantilever: rates.cantilever, semi_enclosed: rates.semi_enclosed };
  const g50z = getEffectiveHWZones(params);

  let g50Bar = 0, g50BarLen = 0, maxZoneRate = 0;
  const g50ZoneItems = [];
  for (const zm of HW_ZONES_META) {
    const c = g50z[zm.id] || { bt: "none", bh: 1.0 };
    const L = ZONE_LEN_BAR[zm.id] || 0;
    let cost = 0;
    if (c.bt && c.bt !== "none") {
      const r = (bRate[c.bt] || 0) * ((c.bh || 1.0) / 4.0);
      cost = L * r;
      g50Bar += cost;
      g50BarLen += L;
      if (r > maxZoneRate) maxZoneRate = r;
    }
    g50ZoneItems.push({ id: zm.id, name: zm.name, len: Math.round(L), bt: c.bt || "none", bh: c.bh || 1.0, cost: Math.round(cost) });
  }

  let jmRmpBar = 0, jmRmpBarLen = 0;
  if (params.jm_barrier_type && params.jm_barrier_type !== "none") {
    jmRmpBar += LEN_JM_BAR * (bRate[params.jm_barrier_type] || 0) * (params.jm_barrier_h / 4.0);
    jmRmpBarLen += LEN_JM_BAR;
  }
  if (params.rmp_barrier_type && params.rmp_barrier_type !== "none") {
    jmRmpBar += LEN_RMP_BAR * ((bRate[params.rmp_barrier_type] || 0) * 0.88) * (params.rmp_barrier_h / 3.5);
    jmRmpBarLen += LEN_RMP_BAR;
  }

  let bermLen = 0, landscape = 0;
  const canExtra = Math.max(0, (params.canopy_h || 10.5) - 10.5);
  if (params.greenbelt_enabled) {
    const bmZones = getEffectiveBermZones(params);
    for (const z of ZIDS) if (bmZones[z]) bermLen += (ZONE_LEN_BERM[z] || 0);
    if (bmZones.jm) bermLen += LEN_JM_BERM;
    if ((params.berm_h || 0) > 0.05 || (params.crest_screen_h || 0) > 0.05) {
      landscape += bermLen * ((params.berm_h || 0) * rates.berm + (params.crest_screen_h || 0) * rates.crest);
    }
    if (canExtra > 0.05) {
      const treeLen = bermLen > 0 ? bermLen : ((ZONE_LEN_BERM.Z1 || 0) + (ZONE_LEN_BERM.Z3 || 0));
      landscape += treeLen * canExtra * rates.canopy;
    }
  }

  let pavLen = 0, pavement = 0;
  const pv = params.pavement || "asphalt";
  const sc = params.pavement_scope || "res_core";
  if (pv !== "asphalt") {
    const g50R = pv === "ogfc" ? rates.ogfc_g50 : rates.sma_g50;
    const othR = pv === "ogfc" ? rates.ogfc_other : rates.sma_other;
    for (const z of ZIDS) {
      if (sc === "all_trunks" || (sc === "res_ext" && z !== "Z4") || (sc === "res_core" && (z === "Z1" || z === "Z3"))) {
        const L = ZONE_LEN_ROAD[z] || 0;
        pavLen += L;
        pavement += L * g50R;
      }
    }
    if (sc === "all_trunks") {
      const Lother = LEN_JM_BAR + LEN_RMP_BAR * 0.5;
      pavLen += Lother;
      pavement += Lother * othR;
    }
  }

  const total = g50Bar + jmRmpBar + landscape + pavement;
  // Benchmark vs naive uniform full-corridor deployment (highest active barrier across full HW 3137m + full berm 3385m + full-trunk pavement)
  const fullHWLen = ZIDS.reduce((s, z) => s + (ZONE_LEN_BAR[z] || 0), 0);
  const fullBermLen = ZIDS.reduce((s, z) => s + (ZONE_LEN_BERM[z] || 0), 0) + LEN_JM_BERM;
  const fullRefBar = maxZoneRate > 0 ? fullHWLen * maxZoneRate : 0;
  const fullRefLand = (params.greenbelt_enabled && ((params.berm_h || 0) > 0.05 || (params.crest_screen_h || 0) > 0.05 || canExtra > 0.05))
    ? fullBermLen * ((params.berm_h || 0) * rates.berm + (params.crest_screen_h || 0) * rates.crest + canExtra * rates.canopy) : 0;
  const fullRefPav = pv === "ogfc"
    ? (fullHWLen * rates.ogfc_g50 + (LEN_JM_BAR + LEN_RMP_BAR * 0.5) * rates.ogfc_other)
    : (pv === "sma" ? (fullHWLen * rates.sma_g50 + (LEN_JM_BAR + LEN_RMP_BAR * 0.5) * rates.sma_other) : 0);
  const fullUniformEst = Math.round(fullRefBar + fullRefLand + fullRefPav);
  const savedVsFull = Math.max(0, Math.round(fullUniformEst - total));

  return {
    total: Math.round(total),
    g50Bar: Math.round(g50Bar),
    g50BarLen: Math.round(g50BarLen),
    jmRmpBar: Math.round(jmRmpBar),
    jmRmpBarLen: Math.round(jmRmpBarLen),
    landscape: Math.round(landscape),
    bermLen: Math.round(bermLen),
    pavement: Math.round(pavement),
    pavLen: Math.round(pavLen),
    fullUniformEst,
    savedVsFull,
    g50ZoneItems,
  };
}

function getS1BaseMean(period) {
  if (S1_BASE_MEAN_CACHE[period] != null) return S1_BASE_MEAN_CACHE[period];
  const pS1 = makeS1BaselineParams(period);
  const src = buildSources(pS1, 2);
  const bars = buildBarriers(pS1);
  const bObs = buildBldgObstacles(pS1, null);
  let sum = 0, cnt = 0;
  for (let i = 0; i < DATA.buildings.length; i++) {
    const b = DATA.buildings[i];
    if (b.tp !== 1) continue;
    const zb = b.pod ? 6.0 : b.zb;
    const zArr = new Float64Array(b.fl);
    for (let f = 0; f < b.fl; f++) zArr[f] = zb + (f + 0.5) * b.fh;
    const arr = new Float32Array(b.fl).fill(-99);
    for (let p = 0; p < b.pr.length; p++) {
      const col = evalVerticalColumn(b.pr[p][0], b.pr[p][1], zArr, pS1, src, bars, bObs, i, -1, true, null);
      for (let f = 0; f < b.fl; f++) if (col[f] > arr[f]) arr[f] = col[f];
    }
    for (let f = 0; f < b.fl; f++) { sum += arr[f]; cnt++; }
  }
  const mean = +(sum / Math.max(1, cnt)).toFixed(2);
  S1_BASE_MEAN_CACHE[period] = mean;
  return mean;
}

self.onmessage = function(ev) {
  const msg = ev.data;
  if (msg.type === "INIT") {
    DATA = msg.data;
    unpackMask(DATA.mask);
    SC_RIMS = DATA.sunken.map(sc => {
      const segs = [];
      for (const ring of sc.openings) {
        for (let i = 0; i < ring.length; i++) {
          const a = ring[i], b = ring[(i + 1) % ring.length];
          segs.push([a[0], a[1], b[0], b[1]]);
        }
      }
      return segs;
    });

    // Precompute HW spatial zone projections & exact engineering lengths (m)
    HW_BAR_S = DATA.alignments.g50_bar.map(p => projHWS(p[0], p[1]));
    HW_BERM_S = DATA.alignments.g50_berm.map(p => projHWS(p[0], p[1]));
    ZONE_LEN_BAR = { Z0: 0, Z1: 0, Z2: 0, Z3: 0, Z4: 0 };
    ZONE_LEN_BERM = { Z0: 0, Z1: 0, Z2: 0, Z3: 0, Z4: 0 };
    ZONE_LEN_ROAD = { Z0: 0, Z1: 0, Z2: 0, Z3: 0, Z4: 0 };
    for (let i = 0; i < DATA.alignments.g50_bar.length - 1; i++) {
      const a = DATA.alignments.g50_bar[i], b = DATA.alignments.g50_bar[i + 1];
      ZONE_LEN_BAR[zoneOfHWS(0.5 * (HW_BAR_S[i] + HW_BAR_S[i + 1]))] += Math.hypot(b[0] - a[0], b[1] - a[1]);
    }
    for (let i = 0; i < DATA.alignments.g50_berm.length - 1; i++) {
      const a = DATA.alignments.g50_berm[i], b = DATA.alignments.g50_berm[i + 1];
      ZONE_LEN_BERM[zoneOfHWS(0.5 * (HW_BERM_S[i] + HW_BERM_S[i + 1]))] += Math.hypot(b[0] - a[0], b[1] - a[1]);
    }
    for (let i = 0; i < DATA.roads.g50.length - 1; i++) {
      const a = DATA.roads.g50[i], b = DATA.roads.g50[i + 1];
      ZONE_LEN_ROAD[zoneOfHWS(0.5 * (a[4] + b[4]))] += Math.hypot(b[0] - a[0], b[1] - a[1]);
    }
    LEN_JM_BAR = polylineLen(DATA.alignments.jm_bar);
    LEN_JM_BERM = polylineLen(DATA.alignments.jm_berm);
    LEN_RMP_BAR = DATA.alignments.rmp_bars.reduce((s, rl) => s + polylineLen(rl), 0);

    // Precompute footprint area & original residential GFA across all buildings
    BLDG_AREA = new Float64Array(DATA.buildings.length);
    ORIG_RES_GFA = 0;
    ORIG_RES_FLOORS = 0;
    RES_BLDG_COUNT = 0;
    for (let i = 0; i < DATA.buildings.length; i++) {
      const b = DATA.buildings[i];
      const area = polyArea(b.fp);
      BLDG_AREA[i] = area;
      if (b.tp === 1) {
        ORIG_RES_GFA += area * b.fl;
        ORIG_RES_FLOORS += b.fl;
        RES_BLDG_COUNT++;
      }
    }

    // Verify 1:1 Python<->JS physical kernel parity against precomputed b.s1n
    const pTest = makeLegacyParityParams();
    const srcT = buildSources(pTest, 2);
    const barT = buildBarriers(pTest);
    const bObsT = buildBldgObstacles(pTest, null);
    let maxErr = 0.0, sumErr = 0.0, cnt = 0;
    for (let i = 0; i < DATA.buildings.length; i += 10) {
      const b = DATA.buildings[i];
      const zb = b.pod ? 6.0 : b.zb;
      const zArr = new Float64Array(b.fl);
      for (let f = 0; f < b.fl; f++) zArr[f] = zb + (f + 0.5) * b.fh;
      let best = new Float32Array(b.fl).fill(-99);
      for (const pr of b.pr) {
        const col = evalVerticalColumn(pr[0], pr[1], zArr, pTest, srcT, barT, bObsT, i, -1, true, null);
        for (let f = 0; f < b.fl; f++) if (col[f] > best[f]) best[f] = col[f];
      }
      for (let f = 0; f < b.fl; f++) {
        const err = Math.abs(best[f] - b.s1n[f]);
        if (err > maxErr) maxErr = err;
        sumErr += err; cnt++;
      }
    }
    self.postMessage({
      type: "READY",
      parityMeanErr: +(sumErr / Math.max(1, cnt)).toFixed(3),
      parityMaxErr: +maxErr.toFixed(3),
      origResGfa: Math.round(ORIG_RES_GFA),
      origResFloors: ORIG_RES_FLOORS,
      resBldgCount: RES_BLDG_COUNT,
      zoneLens: {
        bar: Object.fromEntries(ZIDS.map(z => [z, Math.round(ZONE_LEN_BAR[z])])),
        berm: Object.fromEntries(ZIDS.map(z => [z, Math.round(ZONE_LEN_BERM[z])])),
        jmBerm: Math.round(LEN_JM_BERM),
      },
    });
    return;
  }

  if (msg.type === "SOLVE") {
    const t0 = performance.now();
    const { reqId, params, floorsOverride, heatmapMode, zSlice, sectionCfg, computeGrid } = msg;
    const src = buildSources(params, 2);
    const bars = buildBarriers(params);
    const bObs = buildBldgObstacles(params, floorsOverride);
    const podH = params.podium_h;
    const lim2 = params.period === "night" ? 50.0 : 60.0;
    const lim4a = params.period === "night" ? 55.0 : 70.0;

    // 1. Evaluate ALL 217 buildings using hoisted vertical-column solver
    const bldgFloors = [];
    const bldgStats = [];
    let resSum = 0, resCnt = 0, resMax = 0, pass2 = 0, pass60 = 0, pass4a = 0;
    let bldgsAllUnder60 = 0, bldgsPass2 = 0;
    let gfaCur = 0, trimmedCount = 0;
    const class2Bands = [0, 0, 0, 0]; // [<=50, 50-60, 60-65, >65]
    const clAcc = {};

    const exScale = params.ex_m1_scale != null ? params.ex_m1_scale : 1.0;
    for (let i = 0; i < DATA.buildings.length; i++) {
      const b = DATA.buildings[i];
      let flCount = (floorsOverride && floorsOverride[b.id] != null) ? floorsOverride[b.id] : b.fl;
      if (b.cl === "EX-M1" && Math.abs(exScale - 1.0) > 1e-3) {
        flCount = Math.max(1, Math.round(flCount * Math.max(0.2, exScale)));
      }
      const zb = b.pod ? podH : b.zb;
      const zArr = new Float64Array(flCount);
      for (let f = 0; f < flCount; f++) zArr[f] = zb + (f + 0.5) * b.fh;

      const arr = new Float32Array(flCount).fill(-99);
      for (let p = 0; p < b.pr.length; p++) {
        const col = evalVerticalColumn(b.pr[p][0], b.pr[p][1], zArr, params, src, bars, bObs, i, -1, true, null);
        for (let f = 0; f < flCount; f++) if (col[f] > arr[f]) arr[f] = col[f];
      }

      let bMax = -99, bMin = 999, bSum = 0, wFl = 1;
      for (let f = 0; f < flCount; f++) {
        const lp = arr[f];
        bSum += lp;
        if (lp > bMax) { bMax = lp; wFl = f + 1; }
        if (lp < bMin) bMin = lp;
        if (b.tp === 1) {
          resSum += lp; resCnt++;
          if (lp > resMax) resMax = lp;
          if (lp <= lim2) pass2++;
          if (lp <= 60.0) pass60++;
          if (lp <= lim4a) pass4a++;
          if (lp <= 50.0) class2Bands[0]++;
          else if (lp <= 60.0) class2Bands[1]++;
          else if (lp <= 65.0) class2Bands[2]++;
          else class2Bands[3]++;
        }
      }
      const area = BLDG_AREA[i];
      const flDelta = flCount - b.fl;
      const gfaDelta = flDelta * area;
      if (b.tp === 1) {
        gfaCur += flCount * area;
        if (flCount < b.fl) trimmedCount++;
        if (bMax <= 60.0) bldgsAllUnder60++;
        if (bMax <= lim2) bldgsPass2++;
      }

      bldgFloors.push(arr);
      bldgStats.push({
        id: b.id, idx: i, cl: b.cl, tp: b.tp,
        origFl: b.fl, fl: flCount, flDelta,
        area: Math.round(area), gfaDelta: Math.round(gfaDelta),
        mean: +(bSum / flCount).toFixed(2), max: +bMax.toFixed(2), min: +bMin.toFixed(2), wFl,
        pass2: bMax <= lim2, pass60: bMax <= 60.0,
      });
      if (!clAcc[b.cl]) clAcc[b.cl] = { sum: 0, cnt: 0, max: 0, pass2: 0 };
      clAcc[b.cl].sum += bSum; clAcc[b.cl].cnt += flCount;
      for (let f = 0; f < flCount; f++) if (arr[f] <= lim2) clAcc[b.cl].pass2++;
      if (bMax > clAcc[b.cl].max) clAcc[b.cl].max = bMax;
    }

    // 2. Sunken courtyards (4) & Middle parcels reference points
    const sunkenRes = DATA.sunken.map((sc, idx) => {
      const col = evalVerticalColumn(sc.c[0], sc.c[1], [1.5, podH + 1.5], params, src, bars, bObs, -1, idx, true, null);
      return { id: sc.id, name: sc.name, pit: +col[0].toFixed(1), deck: +col[1].toFixed(1), shadow: +(col[1] - col[0]).toFixed(1) };
    });
    const vacantRes = DATA.vacant.map(vp => {
      const col = evalVerticalColumn(vp.c[0], vp.c[1], [7.5, 18.0], params, src, bars, bObs, -1, -1, true, null);
      return { id: vp.id, z75: +col[0].toFixed(1), z18: +col[1].toFixed(1) };
    });

    // 3. Horizontal Heatmap Grid (42 x 32 smooth bilinear canvas)
    const gx0 = -1320, gx1 = 1280, gy0 = -840, gy1 = 1160, gnx = 42, gny = 32;
    let gridVals = null;
    if (computeGrid) {
      const curG = solveHorizontalGrid(params, zSlice, floorsOverride, gx0, gx1, gy0, gy1, gnx, gny);
      if (heatmapMode === "abs") {
        gridVals = curG;
      } else if (heatmapMode === "delta_s1") {
        const ck = `${params.period}_${zSlice}`;
        if (!S1_BASE_GRID_CACHE[ck]) {
          S1_BASE_GRID_CACHE[ck] = solveHorizontalGrid(makeS1BaselineParams(params.period), zSlice, null, gx0, gx1, gy0, gy1, gnx, gny);
        }
        const base = S1_BASE_GRID_CACHE[ck];
        gridVals = new Float32Array(curG.length);
        for (let i = 0; i < curG.length; i++) gridVals[i] = curG[i] - base[i];
      } else if (heatmapMode === "delta_toll") {
        const pFF = Object.assign({}, params, { toll_enabled: false });
        const ffG = solveHorizontalGrid(pFF, zSlice, floorsOverride, gx0, gx1, gy0, gy1, gnx, gny);
        gridVals = new Float32Array(curG.length);
        for (let i = 0; i < curG.length; i++) gridVals[i] = curG[i] - ffG[i];
      } else if (heatmapMode === "delta_tree") {
        const pBare = Object.assign({}, params, { greenbelt_enabled: false });
        const bareG = solveHorizontalGrid(pBare, zSlice, floorsOverride, gx0, gx1, gy0, gy1, gnx, gny);
        gridVals = new Float32Array(curG.length);
        for (let i = 0; i < curG.length; i++) gridVals[i] = curG[i] - bareG[i];
      }
    }

    // 4. Optional Live Draggable 3D Vertical Cross-Section
    let secVals = null;
    if (sectionCfg && sectionCfg.enabled) {
      secVals = solveVerticalSection(params, sectionCfg.p0, sectionCfg.p1, sectionCfg.nH, sectionCfg.zMax, sectionCfg.nZ, floorsOverride);
    }

    const capexBreakdown = computeCapexBreakdown(params);
    // Avoid redundant S1 baseline pass when current state already matches S1 baseline
    const resMeanVal = +(resSum / Math.max(1, resCnt)).toFixed(2);
    if (S1_BASE_MEAN_CACHE[params.period] == null && (!floorsOverride || Object.keys(floorsOverride).length === 0)) {
      const s1p = makeS1BaselineParams(params.period);
      const g50z = getEffectiveHWZones(params);
      const noHWBar = ZIDS.every(z => !g50z[z] || g50z[z].bt === "none");
      if (params.pavement === s1p.pavement && params.night_inversion === s1p.night_inversion &&
          noHWBar && params.jm_barrier_type === "none" && params.rmp_barrier_type === "none" &&
          params.berm_h === 0 && params.crest_screen_h === 0 && params.canopy_h === 10.5 && params.greenbelt_enabled &&
          params.g50_flow === s1p.g50_flow && params.g50_speed === s1p.g50_speed && params.g50_heavy_pct === s1p.g50_heavy_pct &&
          params.podium_h === 6.0 && params.ex_m1_scale === 1.0 && Math.abs(params.accel_intensity - 0.50) < 1e-4) {
        S1_BASE_MEAN_CACHE[params.period] = resMeanVal;
      }
    }
    const s1BaseMean = getS1BaseMean(params.period);

    const clOut = {};
    for (const k in clAcc) {
      clOut[k] = {
        mean: +(clAcc[k].sum / Math.max(1, clAcc[k].cnt)).toFixed(1),
        max: +clAcc[k].max.toFixed(1),
        pass2Pct: +(100.0 * clAcc[k].pass2 / Math.max(1, clAcc[k].cnt)).toFixed(1),
      };
    }

    const elapsed = +(performance.now() - t0).toFixed(1);
    self.postMessage({
      type: "SOLVED", reqId, elapsed,
      kpi: {
        resMean: +(resSum / Math.max(1, resCnt)).toFixed(2),
        resMax: +resMax.toFixed(2),
        s1BaseMean,
        resFloors: resCnt,
        origFloors: ORIG_RES_FLOORS,
        floorsDelta: resCnt - ORIG_RES_FLOORS,
        pass2Pct: +(100.0 * pass2 / Math.max(1, resCnt)).toFixed(1),
        pass60Pct: +(100.0 * pass60 / Math.max(1, resCnt)).toFixed(1),
        pass4aPct: +(100.0 * pass4a / Math.max(1, resCnt)).toFixed(1),
        bldgsAllUnder60,
        bldgsPass2,
        resBldgCount: RES_BLDG_COUNT,
        class2Bands,
        gfaOrig: Math.round(ORIG_RES_GFA),
        gfaCur: Math.round(gfaCur),
        gfaDelta: Math.round(gfaCur - ORIG_RES_GFA),
        gfaRetainPct: +(100.0 * gfaCur / Math.max(1, ORIG_RES_GFA)).toFixed(1),
        trimmedCount,
        capexWan: capexBreakdown.total,
        capexBreakdown,
        clusters: clOut,
      },
      bldgFloors, bldgStats, sunkenRes, vacantRes,
      grid: gridVals ? { vals: gridVals, nx: gnx, ny: gny, x0: gx0, x1: gx1, y0: gy0, y1: gy1, mode: heatmapMode } : null,
      section: secVals ? { vals: secVals, nH: sectionCfg.nH, nZ: sectionCfg.nZ, zMax: sectionCfg.zMax } : null,
    });
    return;
  }

  if (msg.type === "AUTO_OPT_HEIGHTS") {
    const t0 = performance.now();
    const {
      reqId, params, currentFloorsOverride,
      targetDb = 60.0, mode = "all_floors", minFloors = 1,
      checkBothDayNight = true, singleBldgIdx = -1
    } = msg;

    const podH = params.podium_h;
    const bars = buildBarriers(params);

    // Build evaluation parameter sets (current period, plus paired day/night if checkBothDayNight)
    const evalParams = [];
    if (checkBothDayNight) {
      if (params.period === "day") {
        evalParams.push(params);
        evalParams.push(Object.assign({}, params, periodTrafficFor("night")));
      } else if (params.period === "night") {
        evalParams.push(Object.assign({}, params, periodTrafficFor("day")));
        evalParams.push(params);
      } else {
        evalParams.push(params);
        evalParams.push(Object.assign({}, params, periodTrafficFor("day")));
        evalParams.push(Object.assign({}, params, periodTrafficFor("night")));
      }
    } else {
      evalParams.push(params);
    }
    const evalSources = evalParams.map(ep => buildSources(ep, 2));

    function evalOneBldgEnvelope(bIdx, flCount, bObs) {
      const b = DATA.buildings[bIdx];
      const zb = b.pod ? podH : b.zb;
      const zArr = new Float64Array(flCount);
      for (let f = 0; f < flCount; f++) zArr[f] = zb + (f + 0.5) * b.fh;
      const env = new Float32Array(flCount).fill(-99);
      for (let epIdx = 0; epIdx < evalParams.length; epIdx++) {
        const ep = evalParams[epIdx], src = evalSources[epIdx];
        for (let p = 0; p < b.pr.length; p++) {
          const col = evalVerticalColumn(b.pr[p][0], b.pr[p][1], zArr, ep, src, bars, bObs, bIdx, -1, true, null);
          for (let f = 0; f < flCount; f++) if (col[f] > env[f]) env[f] = col[f];
        }
      }
      return env;
    }

    function pickTargetFloors(env, origFl) {
      const curFl = env.length;
      const minF = Math.min(origFl, Math.max(1, minFloors));
      if (mode === "bldg_mean") {
        let sum = 0;
        let best = minF;
        let found = false;
        for (let k = 0; k < curFl; k++) {
          sum += env[k];
          const fNum = k + 1;
          if (fNum >= minF && (sum / fNum) <= targetDb) {
            best = fNum;
            found = true;
          }
        }
        return found ? best : minF;
      } else {
        // Strict every-floor <= targetDb
        let maxOk = 0;
        for (let k = 0; k < curFl; k++) {
          if (env[k] <= targetDb) maxOk = k + 1;
          else break;
        }
        return Math.min(origFl, Math.max(minF, maxOk));
      }
    }

    if (singleBldgIdx >= 0 && singleBldgIdx < DATA.buildings.length) {
      // Single-building quick height trim (preserves all other buildings' current heights)
      const b = DATA.buildings[singleBldgIdx];
      const nextOvr = Object.assign({}, currentFloorsOverride || {});
      delete nextOvr[b.id]; // evaluate up to original height b.fl
      const bObs = buildBldgObstacles(params, nextOvr);
      const env = evalOneBldgEnvelope(singleBldgIdx, b.fl, bObs);
      const tgt = pickTargetFloors(env, b.fl);
      if (tgt !== b.fl) nextOvr[b.id] = tgt;
      const postMax = Math.max(...Array.from(env.slice(0, tgt)));
      self.postMessage({
        type: "OPT_DONE", reqId, singleBldgIdx,
        floorsOverride: nextOvr,
        summary: {
          bldgId: b.id, origFl: b.fl, newFl: tgt,
          postMax: +postMax.toFixed(1),
          targetDb, mode, iterations: 1,
          elapsed: +(performance.now() - t0).toFixed(0),
        }
      });
      return;
    }

    // Whole-site iterative 3D self-consistent residential height control
    const curFloors = {};
    for (let i = 0; i < DATA.buildings.length; i++) {
      const b = DATA.buildings[i];
      if (b.tp === 1) curFloors[b.id] = b.fl;
    }

    const maxIter = 4;
    let itersRun = 0;
    let unmetCount = 0;
    for (let it = 0; it < maxIter; it++) {
      itersRun = it + 1;
      const bObs = buildBldgObstacles(params, curFloors);
      let changed = 0;
      unmetCount = 0;
      for (let i = 0; i < DATA.buildings.length; i++) {
        const b = DATA.buildings[i];
        if (b.tp !== 1) continue;
        const cFl = curFloors[b.id];
        const env = evalOneBldgEnvelope(i, cFl, bObs);
        const tgt = pickTargetFloors(env, b.fl);
        if (tgt !== cFl) {
          curFloors[b.id] = tgt;
          changed++;
        }
        // Check if even at tgt it exceeds targetDb (due to minFloors floor)
        let worst = -99, sum = 0;
        for (let k = 0; k < tgt; k++) {
          if (env[k] > worst) worst = env[k];
          sum += env[k];
        }
        const metric = mode === "bldg_mean" ? (sum / Math.max(1, tgt)) : worst;
        if (metric > targetDb + 0.05) unmetCount++;
      }
      self.postMessage({ type: "OPT_PROGRESS", reqId, iter: itersRun, maxIter, changed });
      if (changed === 0) break;
    }

    const sparseOvr = {};
    let gfaCur = 0, flCur = 0, trimmedCount = 0;
    for (let i = 0; i < DATA.buildings.length; i++) {
      const b = DATA.buildings[i];
      if (b.tp !== 1) continue;
      const f = curFloors[b.id];
      if (f !== b.fl) sparseOvr[b.id] = f;
      if (f < b.fl) trimmedCount++;
      gfaCur += BLDG_AREA[i] * f;
      flCur += f;
    }

    self.postMessage({
      type: "OPT_DONE", reqId, singleBldgIdx: -1,
      floorsOverride: sparseOvr,
      summary: {
        trimmedCount,
        floorsDelta: flCur - ORIG_RES_FLOORS,
        gfaCur: Math.round(gfaCur),
        gfaOrig: Math.round(ORIG_RES_GFA),
        gfaRetainPct: +(100.0 * gfaCur / Math.max(1, ORIG_RES_GFA)).toFixed(1),
        targetDb, mode, minFloors, checkBothDayNight,
        iterations: itersRun, unmetCount,
        elapsed: +(performance.now() - t0).toFixed(0),
      }
    });
    return;
  }

  if (msg.type === "PROBE") {
    const { x, y, z, params, floorsOverride, bldgIdx } = msg;
    const src = buildSources(params, 2);
    const bars = buildBarriers(params);
    const bObs = buildBldgObstacles(params, floorsOverride);
    const scIdx = (bldgIdx < 0 && z < params.podium_h - 0.5) ? findSunkenIndex(x, y) : -1;
    const trunks = [0, 0, 0];
    const lp = evalVerticalColumn(x, y, [z], params, src, bars, bObs, bldgIdx, scIdx, true, trunks)[0];
    const pS1 = makeS1BaselineParams(params.period);
    const src1 = buildSources(pS1, 2);
    const bar1 = buildBarriers(pS1);
    const bObs1 = buildBldgObstacles(pS1, null);
    const lpS1 = evalVerticalColumn(x, y, [z], pS1, src1, bar1, bObs1, bldgIdx, scIdx, true, null)[0];
    self.postMessage({
      type: "PROBED", x, y, z, bldgIdx, scIdx,
      lp: +lp.toFixed(2), lpS1: +lpS1.toFixed(2),
      g50: +trunks[0].toFixed(1), jiamin: +trunks[1].toFixed(1), ramps: +trunks[2].toFixed(1),
    });
  }
};
