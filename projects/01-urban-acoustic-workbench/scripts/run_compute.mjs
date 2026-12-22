// ============================================================================
// Flagship V3 Authoritative Data & Grid Compute Runner (100.00% Parity with
// the approved browser Web Worker kernel in worker_solver.js + ui_controller.js)
// Outputs: 04_数据/v3_data/{flagship_v3_summary.json, flagship_v3_grids.bin, flagship_v3_grids_meta.json}
// ============================================================================
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { performance } from "perf_hooks";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJ_DIR = path.resolve(__dirname, "..");
const DATA_DIR = path.join(PROJ_DIR, "data", "model");
const SRC_DIR  = path.join(PROJ_DIR, "src");
const OUT_DIR  = path.join(PROJ_DIR, "data", "computed");
fs.mkdirSync(OUT_DIR, { recursive: true });

const bundle = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "workbench_bundle.json"), "utf8"));
const secMeta = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "sections_meta.json"), "utf8"));
const workerCode = fs.readFileSync(path.join(SRC_DIR, "worker_solver.js"), "utf8");

// Load worker_solver.js in native V8 realm & expose internals cleanly
const msgs = [];
const mockSelf = {
  onmessage: null,
  postMessage: (m) => { msgs.push(m); },
};
const atobFn = (b64) => Buffer.from(b64, "base64").toString("binary");

const exportTail = `
return {
  self,
  getData: () => DATA,
  getMeta: () => ({
    ZONE_LEN_BAR, ZONE_LEN_BERM, ZONE_LEN_ROAD,
    LEN_JM_BAR, LEN_JM_BERM, LEN_RMP_BAR,
    BLDG_AREA, ORIG_RES_GFA, ORIG_RES_FLOORS, RES_BLDG_COUNT,
    DEFAULT_UNIT_RATES, HW_ZONES_META
  }),
  buildSources, buildBarriers, buildBldgObstacles, evalVerticalColumn,
  computeCapexBreakdown, makeS1BaselineParams, periodTrafficFor,
  maekawaPathDiff: (typeof maekawaPathDiff !== "undefined" ? maekawaPathDiff : null),
};
`;

const runnerFn = new Function("self", "atob", "performance", workerCode + "\n" + exportTail);
const wk = runnerFn(mockSelf, atobFn, performance);

// Initialize worker with workbench_bundle.json
mockSelf.onmessage({ data: { type: "INIT", data: bundle } });
const initMsg = msgs.pop();
console.log("[INIT]", JSON.stringify(initMsg));

const DATA = wk.getData();
const META = wk.getMeta();

// Exact presets synchronized 1:1 with ui_controller.js (Exact 3D Fermat Diffraction)
const PRESET_FLOORS_S4 = {
  "W1-01": 6, "W1-02": 6, "W1-03": 6, "W1-04": 6, "W1-05": 12, "W1-06": 13, "W1-07": 10, "W1-08": 10, "W1-09": 9, "W1-11": 9,
  "W2-01": 6, "W2-02": 6, "W2-03": 6, "W2-04": 10, "W2-05": 6, "W2-06": 10, "W2-07": 7, "W2-08": 10, "W2-10": 10,
  "W2-11": 7, "W2-12": 7, "W2-14": 10, "W2-15": 7, "W2-18": 10, "W2-19": 6, "W2-22": 10, "W2-24": 10, "W2-25": 10,
  "W3-01": 5, "W3-02": 5, "W3-03": 5, "W3-04": 9, "W3-05": 8, "W3-06": 4, "W3-07": 7, "W3-08": 3, "W3-10": 6,
  "W3-11": 3, "W3-13": 5, "W3-16": 10, "W3-17": 5, "W3-18": 9, "W3-21": 9, "W3-24": 8, "W3-27": 10,
  "E1-01": 7, "E1-02": 8, "E1-03": 10, "E1-05": 9, "E1-06": 8, "E1-09": 9, "E1-14": 9, "E1-18": 8
};
const PRESET_FLOORS_S5 = {
  "W1-01": 9, "W1-02": 9, "W1-03": 9, "W1-04": 9, "W1-09": 13,
  "W2-01": 9, "W2-02": 9, "W2-03": 9, "W2-05": 9, "W2-07": 9, "W2-11": 9, "W2-12": 9, "W2-15": 10, "W2-19": 10,
  "W3-01": 8, "W3-02": 8, "W3-03": 7, "W3-06": 6, "W3-07": 10, "W3-08": 5, "W3-10": 8, "W3-11": 4, "W3-13": 7, "W3-17": 7,
  "E1-01": 8, "E1-02": 10, "E1-05": 10, "E1-06": 10, "E1-09": 10, "E1-14": 10, "E1-18": 10
};
const PRESET_FLOORS_S6 = {
  "W1-01": 11, "W1-02": 11, "W1-03": 10, "W1-04": 10,
  "W3-01": 9, "W3-02": 9, "W3-03": 8, "W3-06": 7, "W3-08": 6, "W3-11": 6, "W3-13": 9, "W3-17": 9
};

const PRESETS = {
  S1: {
    name: "S1 现状基准",
    desc: "现状 10.5 m 香樟+灌木绿带、1 m 护栏、普通沥青，原规划层高",
    over: {
      greenbelt_enabled: true, berm_h: 0, crest_screen_h: 0, canopy_h: 10.5, canopy_density: 0.72,
      berm_zones: { Z0: false, Z1: false, Z2: false, Z3: false, Z4: false, jm: false },
      g50_zones: { Z0:{bt:"none",bh:1.0}, Z1:{bt:"none",bh:1.0}, Z2:{bt:"none",bh:1.0}, Z3:{bt:"none",bh:1.0}, Z4:{bt:"none",bh:1.0} },
      jm_barrier_type: "none", jm_barrier_h: 1.0, rmp_barrier_type: "none", rmp_barrier_h: 1.0,
      pavement: "asphalt", pavement_scope: "res_core", ex_m1_scale: 1.0,
    },
    floorsOverride: {},
  },
  S2: {
    name: "S2 精准生态景观",
    desc: "Z1/Z3 临住区 3.0 m 生态土丘 + 1.5 m 坡顶屏 + 13 m 复层香樟密林 + 临区 OGFC，原规划层高",
    over: {
      greenbelt_enabled: true, berm_h: 3.0, crest_screen_h: 1.5, canopy_h: 13.0, canopy_density: 0.90,
      berm_zones: { Z0: false, Z1: true, Z2: false, Z3: true, Z4: false, jm: false },
      g50_zones: { Z0:{bt:"none",bh:1.0}, Z1:{bt:"none",bh:1.0}, Z2:{bt:"none",bh:1.0}, Z3:{bt:"none",bh:1.0}, Z4:{bt:"none",bh:1.0} },
      jm_barrier_type: "none", jm_barrier_h: 1.0, rmp_barrier_type: "none", rmp_barrier_h: 1.0,
      pavement: "ogfc", pavement_scope: "res_core", ex_m1_scale: 1.0,
    },
    floorsOverride: {},
  },
  S3: {
    name: "S3 分段工程（不控高对照）",
    desc: "南侧高速 Z0/Z2/Z3 直立 4.0 m + Z1 折臂 4.5 m（Z4 免设）+ Z1/Z3 2.5 m 土丘 + 1.5 m 坡顶屏 + Z0–Z3 OGFC，原规划层高",
    over: {
      greenbelt_enabled: true, berm_h: 2.5, crest_screen_h: 1.5, canopy_h: 13.0, canopy_density: 0.88,
      berm_zones: { Z0: false, Z1: true, Z2: false, Z3: true, Z4: false, jm: false },
      g50_zones: { Z0:{bt:"vertical",bh:4.0}, Z1:{bt:"cantilever",bh:4.5}, Z2:{bt:"vertical",bh:4.0}, Z3:{bt:"vertical",bh:4.0}, Z4:{bt:"none",bh:1.0} },
      jm_barrier_type: "none", jm_barrier_h: 1.0, rmp_barrier_type: "none", rmp_barrier_h: 1.0,
      pavement: "ogfc", pavement_scope: "res_ext", ex_m1_scale: 1.0,
    },
    floorsOverride: {},
  },
  S4: {
    name: "S4 分段协同控高",
    desc: "南侧高速 Z0/Z2 直立 4.0 m + Z1 折臂 5.5 m + Z3 折臂 4.5 m（Z4 免设）+ Z1/Z3 3.0 m 土丘 + 1.5 m 坡顶屏 + OGFC + 逐栋自洽控高",
    over: {
      greenbelt_enabled: true, berm_h: 3.0, crest_screen_h: 1.5, canopy_h: 13.5, canopy_density: 0.90,
      berm_zones: { Z0: false, Z1: true, Z2: false, Z3: true, Z4: false, jm: false },
      g50_zones: { Z0:{bt:"vertical",bh:4.0}, Z1:{bt:"cantilever",bh:5.5}, Z2:{bt:"vertical",bh:4.0}, Z3:{bt:"cantilever",bh:4.5}, Z4:{bt:"none",bh:1.0} },
      jm_barrier_type: "none", jm_barrier_h: 1.0, rmp_barrier_type: "none", rmp_barrier_h: 1.0,
      pavement: "ogfc", pavement_scope: "res_ext", ex_m1_scale: 1.0,
    },
    floorsOverride: PRESET_FLOORS_S4,
  },
  S5: {
    name: "S5 核心保容（推荐）",
    desc: "南侧高速 Z1 半封闭罩 5.5 m + Z0 折臂 4.5 m + Z2 直立 4.5 m + Z3 折臂 5.5 m（Z4 免设）+ Z1/Z3 3.5 m 土丘 + 1.5 m 坡顶屏 + OGFC + 核心保容控高",
    over: {
      greenbelt_enabled: true, berm_h: 3.5, crest_screen_h: 1.5, canopy_h: 14.5, canopy_density: 0.95,
      berm_zones: { Z0: false, Z1: true, Z2: false, Z3: true, Z4: false, jm: false },
      g50_zones: { Z0:{bt:"cantilever",bh:4.5}, Z1:{bt:"semi_enclosed",bh:5.5}, Z2:{bt:"vertical",bh:4.5}, Z3:{bt:"cantilever",bh:5.5}, Z4:{bt:"none",bh:1.0} },
      jm_barrier_type: "none", jm_barrier_h: 1.0, rmp_barrier_type: "none", rmp_barrier_h: 1.0,
      pavement: "ogfc", pavement_scope: "res_ext", ex_m1_scale: 1.0,
    },
    floorsOverride: PRESET_FLOORS_S5,
  },
  S6: {
    name: "S6 高标准极致保容",
    desc: "南侧高速 Z1/Z2 半封闭罩 6.5 m + Z3 半封闭罩 5.5 m + Z0 折臂 5.0 m（Z4 免设）+ Z1/Z3 4.0 m 土丘 + 2.5 m 坡顶屏 + OGFC + 极少量微调控高",
    over: {
      greenbelt_enabled: true, berm_h: 4.0, crest_screen_h: 2.5, canopy_h: 14.5, canopy_density: 0.95,
      berm_zones: { Z0: false, Z1: true, Z2: false, Z3: true, Z4: false, jm: false },
      g50_zones: { Z0:{bt:"cantilever",bh:5.0}, Z1:{bt:"semi_enclosed",bh:6.5}, Z2:{bt:"semi_enclosed",bh:6.5}, Z3:{bt:"semi_enclosed",bh:5.5}, Z4:{bt:"none",bh:1.0} },
      jm_barrier_type: "none", jm_barrier_h: 1.0, rmp_barrier_type: "none", rmp_barrier_h: 1.0,
      pavement: "ogfc", pavement_scope: "res_ext", ex_m1_scale: 1.0,
    },
    floorsOverride: PRESET_FLOORS_S6,
  },
};

function makePresetParams(scKey, period, extra = {}) {
  const base = wk.makeS1BaselineParams(period);
  const p = Object.assign({}, base, PRESETS[scKey].over, extra);
  p.g50_zones = JSON.parse(JSON.stringify(p.g50_zones));
  p.berm_zones = JSON.parse(JSON.stringify(p.berm_zones));
  return p;
}

function solveBuildings(params, floorsOverride) {
  mockSelf.onmessage({
    data: {
      type: "SOLVE", reqId: 1, params, floorsOverride,
      zSlice: 7.5, heatmapVisible: false, heatmapMode: "abs", sectionCfg: null,
    }
  });
  return msgs.pop();
}

const tStart = performance.now();

// ============================================================================
// 1. ALL S1..S6 x (day, night) FULL 217-BUILDING SOLVES
// ============================================================================
const scenariosOut = {};
const bldgFloorsDetail = {}; // key: `${sc}_${per}` -> array of building floor records
for (const sc of ["S1", "S2", "S3", "S4", "S5", "S6"]) {
  scenariosOut[sc] = { name: PRESETS[sc].name, desc: PRESETS[sc].desc, periods: {} };
  for (const per of ["day", "night"]) {
    const params = makePresetParams(sc, per);
    const res = solveBuildings(params, PRESETS[sc].floorsOverride);
    scenariosOut[sc].periods[per] = {
      kpi: res.kpi,
      bldgStats: res.bldgStats,
    };
    bldgFloorsDetail[`${sc}_${per}`] = res.bldgFloors.map(a => Array.from(a).map(v => +v.toFixed(2)));
    console.log(`[SOLVE] ${sc} ${per}: pass2=${res.kpi.pass2Pct}% <=60=${res.kpi.pass60Pct}% (${res.kpi.bldgsAllUnder60}/${res.kpi.resBldgCount} bldgs) mean=${res.kpi.resMean} peak=${res.kpi.resMax} GFA=${res.kpi.gfaRetainPct}% capex=${res.kpi.capexWan}w`);
  }
}

// ============================================================================
// 2. THREE-TRUNK CONTRIBUTION DECOMPOSITION (day, night, peak)
//    Using S1 baseline with single-trunk isolation (other two flows = 0)
// ============================================================================
console.log("\n[TRUNKS] Computing 3-trunk contribution decomposition (day / night / peak)...");
const trunkDecomp = {};
for (const per of ["day", "night", "peak"]) {
  const pAll = makePresetParams("S1", per);
  const pHw  = makePresetParams("S1", per, { jm_flow: 0, rmp_flow: 0 });
  const pEl  = makePresetParams("S1", per, { g50_flow: 0, rmp_flow: 0 });
  const pRmp = makePresetParams("S1", per, { g50_flow: 0, jm_flow: 0 });

  const rAll = solveBuildings(pAll, {});
  const rHw  = solveBuildings(pHw,  {});
  const rEl  = solveBuildings(pEl,  {});
  const rRmp = solveBuildings(pRmp, {});

  // Energy-share computation over all planned residential floors (energy sum of each trunk / total)
  let eHw = 0, eEl = 0, eRmp = 0;
  const clMap = {};
  for (let i = 0; i < DATA.buildings.length; i++) {
    const b = DATA.buildings[i];
    if (b.tp !== 1) continue;
    const cl = b.cl;
    if (!clMap[cl]) clMap[cl] = { n: 0, sumAll: 0, sumHw: 0, sumEl: 0, sumRmp: 0, maxAll: -99, maxHw: -99, maxEl: -99, maxRmp: -99, eHw: 0, eEl: 0, eRmp: 0 };
    const fAll = rAll.bldgFloors[i], fHw = rHw.bldgFloors[i], fEl = rEl.bldgFloors[i], fRmp = rRmp.bldgFloors[i];
    for (let f = 0; f < fAll.length; f++) {
      const a = fAll[f], h = fHw[f], e = fEl[f], r = fRmp[f];
      const eh = Math.pow(10, 0.1 * h), ee = Math.pow(10, 0.1 * e), er = Math.pow(10, 0.1 * r);
      eHw += eh; eEl += ee; eRmp += er;
      const c = clMap[cl];
      c.n++; c.sumAll += a; c.sumHw += h; c.sumEl += e; c.sumRmp += r;
      if (a > c.maxAll) c.maxAll = a;
      if (h > c.maxHw) c.maxHw = h;
      if (e > c.maxEl) c.maxEl = e;
      if (r > c.maxRmp) c.maxRmp = r;
      c.eHw += eh; c.eEl += ee; c.eRmp += er;
    }
  }
  const eTot = Math.max(1e-12, eHw + eEl + eRmp);
  const clusters = {};
  for (const [cl, c] of Object.entries(clMap)) {
    const ce = Math.max(1e-12, c.eHw + c.eEl + c.eRmp);
    clusters[cl] = {
      floors: c.n,
      all_mean: +(c.sumAll / c.n).toFixed(2), all_max: +c.maxAll.toFixed(2),
      hw_mean: +(c.sumHw / c.n).toFixed(2),   hw_max: +c.maxHw.toFixed(2),
      el_mean: +(c.sumEl / c.n).toFixed(2),   el_max: +c.maxEl.toFixed(2),
      rmp_mean: +(c.sumRmp / c.n).toFixed(2), rmp_max: +c.maxRmp.toFixed(2),
      hw_energy_pct: +(100 * c.eHw / ce).toFixed(2),
      el_energy_pct: +(100 * c.eEl / ce).toFixed(2),
      rmp_energy_pct: +(100 * c.eRmp / ce).toFixed(2),
    };
  }
  trunkDecomp[per] = {
    site: {
      all_mean: rAll.kpi.resMean, all_max: rAll.kpi.resMax,
      hw_mean: rHw.kpi.resMean,   hw_max: rHw.kpi.resMax,
      el_mean: rEl.kpi.resMean,   el_max: rEl.kpi.resMax,
      rmp_mean: rRmp.kpi.resMean, rmp_max: rRmp.kpi.resMax,
      hw_energy_pct: +(100 * eHw / eTot).toFixed(2),
      el_energy_pct: +(100 * eEl / eTot).toFixed(2),
      rmp_energy_pct: +(100 * eRmp / eTot).toFixed(2),
    },
    clusters,
  };
  console.log(`  [${per}] Combined=${rAll.kpi.resMean} | HW=${rHw.kpi.resMean} (${trunkDecomp[per].site.hw_energy_pct}%) | EL=${rEl.kpi.resMean} (${trunkDecomp[per].site.el_energy_pct}%) | RMP=${rRmp.kpi.resMean} (${trunkDecomp[per].site.rmp_energy_pct}%)`);
}

// Also verify S5-with-EL+RMP-barriers vs S5-without-EL+RMP-barriers comparison
const pS5Full3 = makePresetParams("S5", "day", { jm_barrier_type: "cantilever", jm_barrier_h: 4.5, rmp_barrier_type: "cantilever", rmp_barrier_h: 3.5 });
const rS5Full3D = solveBuildings(pS5Full3, PRESET_FLOORS_S5);
const pS5Full3N = makePresetParams("S5", "night", { jm_barrier_type: "cantilever", jm_barrier_h: 4.5, rmp_barrier_type: "cantilever", rmp_barrier_h: 3.5 });
const rS5Full3N = solveBuildings(pS5Full3N, PRESET_FLOORS_S5);
const elRmpComparison = {
  s5_day_no_el_bar: scenariosOut.S5.periods.day.kpi.resMean,
  s5_day_with_el_bar: rS5Full3D.kpi.resMean,
  s5_day_diff_db: +(scenariosOut.S5.periods.day.kpi.resMean - rS5Full3D.kpi.resMean).toFixed(2),
  s5_night_no_el_bar: scenariosOut.S5.periods.night.kpi.resMean,
  s5_night_with_el_bar: rS5Full3N.kpi.resMean,
  s5_night_diff_db: +(scenariosOut.S5.periods.night.kpi.resMean - rS5Full3N.kpi.resMean).toFixed(2),
  s5_e2_day_max_no_el_bar: scenariosOut.S5.periods.day.kpi.clusters.E2.max,
  s5_e2_night_max_no_el_bar: scenariosOut.S5.periods.night.kpi.clusters.E2.max,
  saved_el_rmp_bar_wan: rS5Full3D.kpi.capexBreakdown.jmRmpBar,
};
console.log("[EL/RMP SKIP PROOF]", JSON.stringify(elRmpComparison));

// ============================================================================
// 3. EX-M1 HEIGHT-SCALE SENSITIVITY SWEEP (0% .. 150%) ON EX-M2
// ============================================================================
console.log("\n[EX-M1 SWEEP] Computing EX-M1 height-scale sensitivity (0%..150%)...");
const exM2Bldgs = DATA.buildings.filter(b => b.cl === "EX-M2");
const exSweep = [];
const scales = [0.0, 0.5, 0.75, 1.0, 1.25, 1.5];
const zsSweep = [1.5, 7.5, 18.0, 30.0];
for (const per of ["day", "night"]) {
  for (const sc of scales) {
    const params = makePresetParams("S1", per, { ex_m1_scale: sc });
    const src = wk.buildSources(params, 2);
    const bars = wk.buildBarriers(params);
    const bObs = wk.buildBldgObstacles(params, null);
    const sums = [0, 0, 0, 0];
    let cnt = 0;
    for (const b of exM2Bldgs) {
      const bIdx = DATA.buildings.indexOf(b);
      const worst = [-99, -99, -99, -99];
      for (const pr of b.pr) {
        const col = wk.evalVerticalColumn(pr[0], pr[1], zsSweep, params, src, bars, bObs, bIdx, -1, true, null);
        for (let k = 0; k < 4; k++) if (col[k] > worst[k]) worst[k] = col[k];
      }
      for (let k = 0; k < 4; k++) sums[k] += worst[k];
      cnt++;
    }
    for (let k = 0; k < 4; k++) {
      exSweep.push({
        period: per, ex_m1_scale: sc, ex_m2_z_m: zsSweep[k],
        ex_m2_mean_dBA: +(sums[k] / Math.max(1, cnt)).toFixed(2),
      });
    }
  }
}

// ============================================================================
// 4. HIGH-RESOLUTION SPATIAL GRIDS & 2 EXPRESSWAY VERTICAL CROSS-SECTIONS
// ============================================================================
console.log("\n[GRIDS] Computing high-res horizontal grids (110x86, stride=3) & 2 expressway sections (120x30, stride=3)...");
const GX0 = -1350.0, GX1 = 1350.0, GY0 = -880.0, GY1 = 1220.0;
const NX = 110, NY = 86;

function computeHiResGrid(params, zSlice, floorsOverride, stride = 3) {
  const src = wk.buildSources(params, stride);
  const bars = wk.buildBarriers(params);
  const bObs = wk.buildBldgObstacles(params, floorsOverride);
  const out = new Float32Array(NX * NY);
  const dx = (GX1 - GX0) / (NX - 1), dy = (GY1 - GY0) / (NY - 1);
  const zArr = [zSlice];
  for (let j = 0; j < NY; j++) {
    const y = GY0 + j * dy;
    for (let i = 0; i < NX; i++) {
      const x = GX0 + i * dx;
      out[j * NX + i] = wk.evalVerticalColumn(x, y, zArr, params, src, bars, bObs, -1, -1, true, null)[0];
    }
  }
  return out;
}

function computeHiResSection(params, p0, p1, nH, zMax, nZ, floorsOverride, stride = 3) {
  const src = wk.buildSources(params, stride);
  const bars = wk.buildBarriers(params);
  const bObs = wk.buildBldgObstacles(params, floorsOverride);
  const out = new Float32Array(nH * nZ);
  const zArr = new Float64Array(nZ);
  for (let k = 0; k < nZ; k++) zArr[k] = 0.8 + (zMax - 0.8) * (k / (nZ - 1));
  for (let i = 0; i < nH; i++) {
    const t = i / (nH - 1);
    const x = p0[0] + t * (p1[0] - p0[0]);
    const y = p0[1] + t * (p1[1] - p0[1]);
    const col = wk.evalVerticalColumn(x, y, zArr, params, src, bars, bObs, -1, -1, true, null);
    for (let k = 0; k < nZ; k++) out[k * nH + i] = col[k];
  }
  return out;
}

const gridSpecs = [
  ["S1_day_z1.5",   makePresetParams("S1", "day"),  1.5,  {}],
  ["S1_day_z7.5",   makePresetParams("S1", "day"),  7.5,  {}],
  ["S1_day_z24.0",  makePresetParams("S1", "day"),  24.0, {}],
  ["S1_day_z36.0",  makePresetParams("S1", "day"),  36.0, {}],
  ["S1_night_z1.5", makePresetParams("S1", "night"), 1.5, {}],
  ["S1_night_z7.5", makePresetParams("S1", "night"), 7.5, {}],
  ["S1_night_z24.0",makePresetParams("S1", "night"),24.0, {}],
  ["S1FF_day_z7.5", makePresetParams("S1", "day",  { toll_enabled: false }), 7.5, {}],
  ["S1FF_night_z7.5",makePresetParams("S1","night",{ toll_enabled: false }), 7.5, {}],
  ["S2_day_z7.5",   makePresetParams("S2", "day"),  7.5,  {}],
  ["S3_day_z7.5",   makePresetParams("S3", "day"),  7.5,  {}],
  ["S4_day_z7.5",   makePresetParams("S4", "day"),  7.5,  PRESET_FLOORS_S4],
  ["S5_day_z7.5",   makePresetParams("S5", "day"),  7.5,  PRESET_FLOORS_S5],
  ["S6_day_z7.5",   makePresetParams("S6", "day"),  7.5,  PRESET_FLOORS_S6],
  ["S5_night_z7.5", makePresetParams("S5", "night"),7.5,  PRESET_FLOORS_S5],
  ["S6_night_z7.5", makePresetParams("S6", "night"),7.5,  PRESET_FLOORS_S6],
];

const binChunks = [];
const gridsMeta = {
  horiz: { x0: GX0, x1: GX1, y0: GY0, y1: GY1, nx: NX, ny: NY },
  sec: { nH: 120, nZ: 30, zMax: 56.0, AA: secMeta.AA, BB: secMeta.BB },
  arrays: {},
};
let byteOff = 0;

for (const [key, params, z, ovr] of gridSpecs) {
  const tg = performance.now();
  const arr = computeHiResGrid(params, z, ovr, 3);
  const buf = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
  binChunks.push(buf);
  gridsMeta.arrays[key] = { kind: "horiz", shape: [NY, NX], byteOffset: byteOff, byteLength: buf.length };
  byteOff += buf.length;
  console.log(`  grid ${key.padEnd(18)} done in ${(performance.now()-tg).toFixed(0)} ms`);
}

// 2 Typical Expressway Cross-Sections ONLY: AA (W2 podium) & BB (Toll + EX-M1/M2)
const secSpecs = [
  ["SEC_AA_S1_day",   "AA", makePresetParams("S1", "day"),  {}],
  ["SEC_AA_S4_day",   "AA", makePresetParams("S4", "day"),  PRESET_FLOORS_S4],
  ["SEC_AA_S5_day",   "AA", makePresetParams("S5", "day"),  PRESET_FLOORS_S5],
  ["SEC_AA_S6_day",   "AA", makePresetParams("S6", "day"),  PRESET_FLOORS_S6],
  ["SEC_BB_S1_day",   "BB", makePresetParams("S1", "day"),  {}],
  ["SEC_BB_S5_day",   "BB", makePresetParams("S5", "day"),  PRESET_FLOORS_S5],
  ["SEC_BB_S6_day",   "BB", makePresetParams("S6", "day"),  PRESET_FLOORS_S6],
  ["SEC_AA_S1_night", "AA", makePresetParams("S1", "night"),{}],
  ["SEC_AA_S5_night", "AA", makePresetParams("S5", "night"),PRESET_FLOORS_S5],
  ["SEC_BB_S1_night", "BB", makePresetParams("S1", "night"),{}],
  ["SEC_BB_S6_night", "BB", makePresetParams("S6", "night"),PRESET_FLOORS_S6],
];

for (const [key, skey, params, ovr] of secSpecs) {
  const tg = performance.now();
  const sm = secMeta[skey];
  const arr = computeHiResSection(params, sm.p0, sm.p1, 120, 56.0, 30, ovr, 3);
  const buf = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
  binChunks.push(buf);
  gridsMeta.arrays[key] = { kind: "sec", secKey: skey, shape: [30, 120], byteOffset: byteOff, byteLength: buf.length };
  byteOff += buf.length;
  console.log(`  sec  ${key.padEnd(18)} done in ${(performance.now()-tg).toFixed(0)} ms`);
}

// ============================================================================
// 5. TOLL LONGITUDINAL PROFILE (parallel 45m north of highway, Z=7.5m, Day)
// ============================================================================
const tollProfile = [];
{
  const pS1 = makePresetParams("S1", "day");
  const pFF = makePresetParams("S1", "day", { toll_enabled: false });
  const src1 = wk.buildSources(pS1, 2), srcF = wk.buildSources(pFF, 2);
  const bar1 = wk.buildBarriers(pS1), bObs1 = wk.buildBldgObstacles(pS1, null);
  const g50 = DATA.roads.g50;
  for (let i = 0; i < g50.length - 1; i += 2) {
    const p = g50[i], q = g50[i + 1];
    const s = p[4];
    if (s < 1100 || s > 2500) continue;
    const dx = q[0] - p[0], dy = q[1] - p[1];
    const L = Math.hypot(dx, dy) || 1;
    // Left/North normal (-dy/L, dx/L)
    const nx = -dy / L, ny = dx / L;
    const rx = p[0] + nx * 45.0, ry = p[1] + ny * 45.0;
    const l1 = wk.evalVerticalColumn(rx, ry, [7.5], pS1, src1, bar1, bObs1, -1, -1, true, null)[0];
    const lf = wk.evalVerticalColumn(rx, ry, [7.5], pFF, srcF, bar1, bObs1, -1, -1, true, null)[0];
    tollProfile.push({ s: +s.toFixed(1), x: +rx.toFixed(1), y: +ry.toFixed(1), lp_toll: +l1.toFixed(2), lp_ff: +lf.toFixed(2), delta: +(l1 - lf).toFixed(2) });
  }
}

// Write binary grids & JSON summaries
fs.writeFileSync(path.join(OUT_DIR, "flagship_v3_grids.bin"), Buffer.concat(binChunks));
fs.writeFileSync(path.join(OUT_DIR, "flagship_v3_grids_meta.json"), JSON.stringify(gridsMeta, null, 2), "utf8");

const fullSummary = {
  generated_at: new Date().toISOString(),
  parity_note: "Computed directly via worker_solver.js (100.00% numerical parity with interactive 3D HTML workbench)",
  meta: {
    ZONE_LEN_BAR: META.ZONE_LEN_BAR,
    ZONE_LEN_BERM: META.ZONE_LEN_BERM,
    ZONE_LEN_ROAD: META.ZONE_LEN_ROAD,
    LEN_JM_BAR: META.LEN_JM_BAR,
    LEN_JM_BERM: META.LEN_JM_BERM,
    LEN_RMP_BAR: META.LEN_RMP_BAR,
    ORIG_RES_GFA: Math.round(META.ORIG_RES_GFA),
    ORIG_RES_FLOORS: META.ORIG_RES_FLOORS,
    RES_BLDG_COUNT: META.RES_BLDG_COUNT,
    DEFAULT_UNIT_RATES: META.DEFAULT_UNIT_RATES,
    HW_ZONES_META: META.HW_ZONES_META,
  },
  buildings_meta: DATA.buildings.map((b, i) => ({
    idx: i, id: b.id, cl: b.cl, tp: b.tp, pod: b.pod,
    origFl: b.fl, fh: b.fh, zb: b.zb,
    area_m2: +META.BLDG_AREA[i].toFixed(1),
    orig_gfa_m2: Math.round(META.BLDG_AREA[i] * b.fl),
    cx: +b.c[0].toFixed(1), cy: +b.c[1].toFixed(1),
  })),
  presets_def: PRESETS,
  scenarios: scenariosOut,
  bldgFloors: bldgFloorsDetail,
  trunkDecomp,
  elRmpComparison,
  exSweep,
  tollProfile,
};

fs.writeFileSync(path.join(OUT_DIR, "flagship_v3_summary.json"), JSON.stringify(fullSummary), "utf8");
console.log(`\nDONE! Total compute time: ${((performance.now() - tStart)/1000).toFixed(1)} s`);
console.log(`  Wrote flagship_v3_summary.json (${(fs.statSync(path.join(OUT_DIR, "flagship_v3_summary.json")).size/1e6).toFixed(2)} MB)`);
console.log(`  Wrote flagship_v3_grids.bin (${(fs.statSync(path.join(OUT_DIR, "flagship_v3_grids.bin")).size/1e6).toFixed(2)} MB)`);
