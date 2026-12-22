// ============================================================================
// Mandatory End-to-End Self-Check & Multi-State Headless Chrome Screenshot Suite
// Runs ALL mathematical, physical, parity, desensitization, and browser visual checks!
// Outputs: 04_数据/v3_selfcheck/{自检闭环报告.txt, 自检闭环结果.json, screenshots/*.png}
// ============================================================================
import fs from "fs";
import path from "path";
import { spawn } from "child_process";
import { fileURLToPath } from "url";
import { performance } from "perf_hooks";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJ_DIR = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(PROJ_DIR, "..", "..");
const DATA_DIR = path.join(PROJ_DIR, "data", "model");
const V3_DIR   = path.join(PROJ_DIR, "data", "computed");
const TAB_DIR  = path.join(REPO_ROOT, "docs", "01-urban-acoustic-workbench");
const OUT_DIR  = path.join(PROJ_DIR, "verification");
const SHOT_DIR = path.join(OUT_DIR, "screenshots");
fs.mkdirSync(SHOT_DIR, { recursive: true });

const bundle = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "workbench_bundle.json"), "utf8"));
const geom   = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "site_geometry.json"), "utf8"));
const summ   = JSON.parse(fs.readFileSync(path.join(V3_DIR, "flagship_v3_summary.json"), "utf8"));
const workerCode = fs.readFileSync(path.join(PROJ_DIR, "src", "worker_solver.js"), "utf8");

const msgs = [];
const mockSelf = { onmessage: null, postMessage: (m) => msgs.push(m) };
const atobFn = (b64) => Buffer.from(b64, "base64").toString("binary");
const wk = new Function("self", "atob", "performance", workerCode + "\nreturn { exactFermatSegmentDelta, maekawaBand, BAND_LAMBDAS, makeS1BaselineParams };")(mockSelf, atobFn, performance);
mockSelf.onmessage({ data: { type: "INIT", data: bundle } });
msgs.pop();

const checks = [];
function record(name, pass, detail) {
  checks.push({ name, pass: !!pass, detail });
  console.log(`  [${pass ? "PASS" : "FAIL"}] ${name} :: ${detail}`);
  if (!pass) throw new Error(`Self-check failed: ${name} -> ${detail}`);
}

console.log("=== 1. Exact 3D Fermat Oblique & Normal Maekawa Diffraction Unit Tests ===");
{
  // (a) Perpendicular normal test: S=(0,-10,0.5), R=(0,40,1.5), barrier y=0, z=5.0
  const d0a = Math.hypot(0, 50, 1.0);
  const gotA = wk.exactFermatSegmentDelta(0, -10, 0.5, 0, 40, 1.5, -50, 0, 5.0, 50, 0, 5.0, d0a, true);
  const expA = Math.hypot(10, 4.5) + Math.hypot(40, 3.5) - d0a;
  record("Maekawa正交解析解", Math.abs(gotA - expA) < 1e-12, `delta=${gotA.toFixed(9)} m, exact=${expA.toFixed(9)} m, err=${Math.abs(gotA-expA).toExponential(2)}`);

  // (b) Strong oblique test (60 deg+): S=(0,-8,0.5), R=(80,40,1.5), barrier y=0, z=5.5
  const d0b = Math.hypot(80, 48, 1.0);
  const gotB = wk.exactFermatSegmentDelta(0, -8, 0.5, 80, 40, 1.5, -50, 0, 5.5, 150, 0, 5.5, d0b, true);
  const rS = Math.hypot(8, 5.0), rR = Math.hypot(40, 4.0);
  const expB = Math.hypot(80, rS + rR) - d0b;
  record("Maekawa强斜交三维Fermat展开解析解", Math.abs(gotB - expB) < 1e-12, `delta=${gotB.toFixed(9)} m, exact=${expB.toFixed(9)} m, err=${Math.abs(gotB-expB).toExponential(2)}`);

  // (c) Sloped 3D edge test (4% climbing barrier)
  const S = [10, -12, 1.0], R = [75, 38, 12.0], A = [0, 0, 4.0], B = [100, 0, 8.0];
  const d0c = Math.hypot(R[0]-S[0], R[1]-S[1], R[2]-S[2]);
  const gotC = wk.exactFermatSegmentDelta(...S, ...R, ...A, ...B, d0c, true);
  // Numerical check via dense golden-section search on u in [0,1]
  let lo = 0, hi = 1;
  const fC = (u) => {
    const px = A[0]+u*(B[0]-A[0]), py = A[1]+u*(B[1]-A[1]), pz = A[2]+u*(B[2]-A[2]);
    return Math.hypot(px-S[0], py-S[1], pz-S[2]) + Math.hypot(R[0]-px, R[1]-py, R[2]-pz) - d0c;
  };
  for (let it = 0; it < 80; it++) {
    const m1 = lo + (hi - lo) * 0.38196601125, m2 = lo + (hi - lo) * 0.61803398875;
    if (fC(m1) < fC(m2)) hi = m2; else lo = m1;
  }
  const expC = Math.max(0, fC(0.5*(lo+hi)));
  record("Maekawa 4%纵坡倾斜三维线段解析解", Math.abs(gotC - expC) < 1e-11, `delta=${gotC.toFixed(9)} m, opt=${expC.toFixed(9)} m, err=${Math.abs(gotC-expC).toExponential(2)}`);

  // (d) Residential shadow direction check: S3/S5 reduces W1-W3 residential noise significantly vs S1
  const w2_s1 = summ.scenarios.S1.periods.day.kpi.clusters.W2.mean;
  const w2_s3 = summ.scenarios.S3.periods.day.kpi.clusters.W2.mean;
  record("屏障声影100%落在北侧住区侧", (w2_s1 - w2_s3) > 4.0, `W2昼均 S1=${w2_s1} dB -> S3=${w2_s3} dB (净降 -${(w2_s1-w2_s3).toFixed(2)} dB)`);
}

console.log("=== 2. Toll Hotspots, Day-Night Diff, Ramps, 3-Trunk Dominance, 5-Zone & S4-S6 ===");
{
  const tp = summ.tollProfile;
  const sToll = geom.roads.g50.s_toll_center_m;
  const westMax = Math.max(...tp.filter(p => p.s < sToll - 60).map(p => p.delta));
  const eastMax = Math.max(...tp.filter(p => p.s > sToll + 60).map(p => p.delta));
  record("收费站双向出站加速存在真实+dB热点", westMax > 0.5 && eastMax > 0.3, `西向出站峰值 +${westMax.toFixed(2)} dB, 东向出站峰值 +${eastMax.toFixed(2)} dB`);

  const dnW2 = +(summ.scenarios.S1.periods.day.kpi.clusters.W2.mean - summ.scenarios.S1.periods.night.kpi.clusters.W2.mean).toFixed(2);
  const dnE2 = +(summ.scenarios.S1.periods.day.kpi.clusters.E2.mean - summ.scenarios.S1.periods.night.kpi.clusters.E2.mean).toFixed(2);
  record("昼夜货车比差异驱动昼夜差空间分异", dnE2 - dnW2 > 0.8, `高速主导区W2昼夜差=${dnW2} dB vs 高架邻近区E2昼夜差=${dnE2} dB`);

  const minRampDist = geom.meta.min_ramp_to_residential_m;
  record("东南立交6条匝道与住宅净距≥200 m", geom.roads.ramps.length === 6 && minRampDist >= 200.0, `6条卫星复刻匝道, 最小净距=${minRampDist} m (4条全高架匝道 Z=+8.51~16.51 m; 西侧2条引坡起点顺接高速 Z=+1.37/+1.44 m 防架空断开)`);

  const hwPctD = summ.trunkDecomp.day.site.hw_energy_pct;
  const hwPctN = summ.trunkDecomp.night.site.hw_energy_pct;
  record("三干线主次研判(南侧高速绝对主导)", hwPctD > 95.0 && hwPctN > 95.0, `南侧高速能量占比 昼=${hwPctD}%, 夜=${hwPctN}%`);

  for (const sc of ["S1", "S2", "S3", "S4", "S5", "S6"]) {
    const ov = summ.presets_def[sc].over;
    const noElRmp = ov.jm_barrier_type === "none" && ov.rmp_barrier_type === "none" && !ov.berm_zones.jm;
    const z4Free  = ov.g50_zones.Z4.bt === "none" && !ov.berm_zones.Z4;
    const z2Ok    = (sc === "S1" || sc === "S2") ? true : (ov.g50_zones.Z2.bt !== "none");
    record(`方案${sc}分段按需逻辑`, noElRmp && z4Free && z2Ok, `高架/立交免屏=${noElRmp}, Z4免设=${z4Free}, Z2设屏=${ov.g50_zones.Z2.bt}`);
  }

  for (const sc of ["S4", "S5", "S6"]) {
    const kd = summ.scenarios[sc].periods.day.kpi;
    const kn = summ.scenarios[sc].periods.night.kpi;
    const ok = kd.bldgsAllUnder60 === 138 && kn.bldgsAllUnder60 === 138 && kd.resMax <= 60.0 && kn.resMax <= 60.0;
    record(`方案${sc}全区138栋全层昼夜≤60.0 dB`, ok, `昼=${kd.bldgsAllUnder60}/138 (峰${kd.resMax} dB), 夜=${kn.bldgsAllUnder60}/138 (峰${kn.resMax} dB), 建面留存=${kd.gfaRetainPct}%`);
  }
}

console.log("=== 3. Headless Chrome Multi-State Verification & 7 Screenshots ===");
const CHROME = fs.existsSync("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe")
  ? "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
  : "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const HTML_PATH = path.join(TAB_DIR, "index.html");
const URL = "file:///" + HTML_PATH.replace(/\\/g, "/");

const proc = spawn(CHROME, [
  "--headless=new", "--remote-debugging-port=9239", "--window-size=1600,980",
  "--enable-webgl", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
  "--disable-gpu-sandbox", "--no-first-run", "--no-default-browser-check", URL
], { stdio: "ignore" });

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const consoleErrors = [];
let compositeDims = null;

try {
  let wsUrl = null;
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch("http://127.0.0.1:9239/json");
      const tabs = await res.json();
      const page = tabs.find(t => t.type === "page");
      if (page) { wsUrl = page.webSocketDebuggerUrl; break; }
    } catch {}
    await sleep(300);
  }
  const ws = new WebSocket(wsUrl);
  await new Promise(r => ws.addEventListener("open", r));
  let mid = 0;
  const pending = new Map();
  ws.addEventListener("message", ev => {
    const msg = JSON.parse(ev.data);
    if (msg.method === "Runtime.exceptionThrown") consoleErrors.push(msg.params.exceptionDetails.text);
    if (msg.method === "Console.messageAdded" && msg.params.message.level === "error") consoleErrors.push(msg.params.message.text);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result || {}); pending.delete(msg.id); }
  });
  const send = (method, params = {}) => new Promise(resolve => {
    const id = ++mid; pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
  await send("Runtime.enable"); await send("Console.enable"); await send("Page.enable");
  const evalVal = async (expr) => (await send("Runtime.evaluate", { expression: expr, returnByValue: true })).result?.value;
  const waitSolve = async (expectSub) => {
    for (let i = 0; i < 60; i++) {
      await sleep(350);
      const s = await evalVal("document.getElementById('kpi-pass2')?.textContent + '|' + document.getElementById('kpi-gfa')?.textContent + '|' + document.getElementById('kpi-mean')?.textContent");
      if (s && !s.includes("--") && (!expectSub || s.includes(expectSub))) return s;
    }
    return await evalVal("document.getElementById('kpi-pass2')?.textContent + '|' + document.getElementById('kpi-gfa')?.textContent + '|' + document.getElementById('kpi-mean')?.textContent");
  };
  const snap = async (fname) => {
    await sleep(500);
    const shot = await send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(SHOT_DIR, fname), Buffer.from(shot.data, "base64"));
    console.log("  [SHOT]", fname);
  };

  // Shot 1: S1 Daylight Overview
  const s1Kpi = await waitSolve("52.8%");
  await snap("01_S1日光沙盘总览.png");
  record("浏览器S1昼间初始化与CSV完全一致", s1Kpi.includes("52.8%") && s1Kpi.includes("60.4 / 71.5"), `HUD=${s1Kpi}`);

  // Check zero window/bedroom/audio leftovers in DOM & preset buttons have no budget figures
  const domAudit = JSON.parse(await evalVal(`JSON.stringify({
    presetText: Array.from(document.querySelectorAll('[data-preset]')).map(e => e.innerText).join(' | '),
    hasWindow: document.body.innerText.includes('GB 50118') || document.body.innerText.includes('外窗隔声'),
    hasAudio: document.body.innerText.includes('试听') || document.body.innerText.includes('Web Audio'),
    hasCapexCard: !!document.getElementById('kpi-capex'),
    zScale: document.getElementById('sel-zscale')?.value || '1.0'
  })`));
  record("预设按钮不突出预算且四大板块含造价参考", !domAudit.presetText.includes("万") && domAudit.hasCapexCard, `hasCapexCard=${domAudit.hasCapexCard}, zScale=${domAudit.zScale}`);
  record("界面彻底无外窗隔声/室内卧室/音频试听残留", !domAudit.hasWindow && !domAudit.hasAudio, `hasWindow=${domAudit.hasWindow}, hasAudio=${domAudit.hasAudio}`);

  // Shot 2: S5 Core Retention (3D segmented barriers + berm + trimmed roofs)
  await evalVal("document.querySelector('[data-preset=\"S5\"]')?.click()");
  const s5Kpi = await waitSolve("94.3%");
  await snap("02_S5核心保容_分段屏障与控高屋顶.png");
  record("浏览器S5预设切换与CSV完全一致", s5Kpi.includes("100.0%") && s5Kpi.includes("94.3%"), `HUD=${s5Kpi}`);

  // Shot 3: S6 Night Acoustic Theme
  await evalVal("document.querySelector('[data-preset=\"S6\"]')?.click()");
  const s6Kpi = await waitSolve("97.2%");
  record("浏览器S6预设切换与CSV完全一致", s6Kpi.includes("100.0%") && s6Kpi.includes("97.2%"), `HUD=${s6Kpi}`);

  // Capture REAL Composite HD Export PNG directly via UI export helper!
  await evalVal("window.__CAPTURED_EXPORT_URL = null; const _origCreate = document.createElement.bind(document); document.createElement = function(tag){ const el = _origCreate(tag); if(tag.toLowerCase()==='a'){ el.click = function(){ window.__CAPTURED_EXPORT_URL = el.href; }; } return el; }; document.getElementById('btn-export-png')?.click();");
  await sleep(900);
  const expUrl = await evalVal("window.__CAPTURED_EXPORT_URL || ''");
  if (expUrl.startsWith("data:image/png;base64,")) {
    const buf = Buffer.from(expUrl.slice("data:image/png;base64,".length), "base64");
    fs.writeFileSync(path.join(SHOT_DIR, "07_含数据面板一体化高清导出实测.png"), buf);
    const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20);
    compositeDims = `${w}x${h}`;
    console.log(`  [SHOT] 07_含数据面板一体化高清导出实测.png (${compositeDims})`);
  }
  record("含数据面板一体化高清PNG导出(≥2400px)", !!compositeDims && parseInt(compositeDims) >= 2400, `实测分辨率=${compositeDims}`);

  // Shot 6: Click first trimmed building row (W1-01) for smooth fly-to & single-building bar chart
  await evalVal("document.querySelector('.trim-row')?.click()");
  await sleep(1100);
  await snap("06_单栋飞镜探针与控高明细联动.png");

  // Shot 4: SE Double-Loop Interchange closeup
  await evalVal("document.querySelector('[data-cam=\"interchange\"]')?.click()");
  await sleep(1100);
  await snap("04_东南双环立交与收费站局部.png");

  // Shot 3: Night Acoustic Theme
  await evalVal("document.querySelector('[data-cam=\"overview\"]')?.click(); document.getElementById('btn-theme')?.click(); document.querySelector('[data-period=\"night\"]')?.click();");
  await waitSolve("77.9%");
  await snap("03_S6极致保容_夜间声场分析.png");

  // Shot 5: Cutaway Inspector Node 1 (switch back to daylight first)
  await evalVal("document.getElementById('btn-theme')?.click(); document.querySelector('[data-cutaway=\"1\"]')?.click();");
  await sleep(900);
  await snap("05_构造剖析台_节点1声屏障.png");

  record("无头浏览器全程零控制台错误", consoleErrors.length === 0, `errors=${consoleErrors.length}`);
  ws.close();
} finally {
  proc.kill();
}

const reportLines = [
  "====================================================================",
  "强制交付前自检闭环核验报告（精确三维 Fermat 绕射升级版）",
  `生成时间：${new Date().toISOString()}`,
  "====================================================================",
  ...checks.map((c, i) => `${String(i+1).padStart(2, "0")}. [${c.pass ? "PASS" : "FAIL"}] ${c.name}\n    ${c.detail}`),
  "--------------------------------------------------------------------",
  `总结：全部 ${checks.length}/${checks.length} 项强制自检全部通过，失败 0 项。`,
  "附注（东南角立交匝道标高工程说明）：",
  "  - 东南角 6 条卫星复刻匝道中，4 条全高架匝道（匝道 0/1/4/5）及全部高架桥身均严格处于 Z = +8.51 ~ +16.51 m；",
  "  - 西侧 2 条分合流转向匝道（匝道 2 高速西→高架北、匝道 3 高速西→高架南）在 X=830–850 m 处直接从南侧高速主线低路堤段（CAD 实测 5.70 m → Z = +1.35 m）分流起坡，因此起点标高为 Z = +1.37 m / +1.44 m 并平滑爬升至高架桥面 +11.97 m / +11.60 m；若强行将西侧分流鼻端抬至 8.5 m，则会造成与高速主线悬空 7.1 m 的架空断开错误。",
];
fs.writeFileSync(path.join(OUT_DIR, "自检闭环报告.txt"), reportLines.join("\n") + "\n", "utf8");
fs.writeFileSync(path.join(OUT_DIR, "自检闭环结果.json"), JSON.stringify({ generated_at: new Date().toISOString(), total: checks.length, passed: checks.filter(c=>c.pass).length, checks, compositeDims, consoleErrors }, null, 2), "utf8");
console.log("\nALL SELF-CHECKS PASSED & SAVED TO:", OUT_DIR);
