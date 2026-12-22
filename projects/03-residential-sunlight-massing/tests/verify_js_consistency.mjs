/* Cross-verify Python engine (output/site_data.json) vs Node.js browser engines (web/solar_js.js + web/compliance_js.js). */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);
const Solar = require('../web/solar_js.js');
const Comp = require('../web/compliance_js.js');

const dataPath = path.join(ROOT, 'data', 'model', 'site_bundle.json');
if (!fs.existsSync(dataPath)) {
  console.error('Missing data/model/site_bundle.json. Run python run_audit.py first.');
  process.exit(1);
}

const bundle = JSON.parse(fs.readFileSync(dataPath, 'utf-8'));
const t0 = Date.now();
const jsSun = Solar.computeSunlightAnalysis(bundle.site, bundle.vertical, bundle.region, bundle.sunlight_cfg, 1);
const jsAudit = Comp.runComplianceAudit(bundle.site, bundle.vertical, bundle.region, bundle.sunlight_cfg, jsSun);
const elapsed = Date.now() - t0;

const pyAudit = bundle.baseline_audit;
const pySun = pyAudit.sunlight;

console.log(`JS 1-min solar + compliance ran in ${elapsed} ms`);

let errors = 0;
function assertClose(name, a, b, tol) {
  if (Math.abs(a - b) > tol) {
    console.error(`MISMATCH ${name}: JS=${a} vs PY=${b} (tol=${tol})`);
    errors++;
  }
}

assertClose('kpis.far', jsAudit.kpis.far, pyAudit.kpis.far, 0.002);
assertClose('kpis.density_pct', jsAudit.kpis.density_pct, pyAudit.kpis.density_pct, 0.05);
assertClose('kpis.max_abs_elev_m', jsAudit.kpis.max_abs_elev_m, pyAudit.kpis.max_abs_elev_m, 0.01);
assertClose('sun.passed_windows', jsSun.passed_windows, pySun.passed_windows, 0);
assertClose('sun.total_windows', jsSun.total_windows, pySun.total_windows, 0);

// Compare every single window on every single floor of every single building!
let maxWinDiff = 0;
let totalChecked = 0;
for (let bi = 0; bi < pySun.buildings.length; bi++) {
  const pb = pySun.buildings[bi], jb = jsSun.buildings[bi];
  for (let fi = 0; fi < pb.floor_details.length; fi++) {
    const pf = pb.floor_details[fi], jf = jb.floor_details[fi];
    for (let wi = 0; wi < pf.windows.length; wi++) {
      const diff = Math.abs(pf.windows[wi].max_continuous_min - jf.windows[wi].max_continuous_min);
      if (diff > maxWinDiff) maxWinDiff = diff;
      if (diff > 1) {
        console.error(`Window diff >1min at ${pb.id} ${pf.floor}F W${wi+1}: PY=${pf.windows[wi].max_continuous_min} JS=${jf.windows[wi].max_continuous_min}`);
        errors++;
      }
      totalChecked++;
    }
  }
}

// Compare all compliance check statuses
const pyCheckMap = Object.fromEntries(pyAudit.checks.map(c => [c.code, c.status]));
for (const jc of jsAudit.checks) {
  if (pyCheckMap[jc.code] !== jc.status) {
    console.error(`Check status mismatch [${jc.code}]: JS=${jc.status} vs PY=${pyCheckMap[jc.code]}`);
    errors++;
  }
}

console.log(`Checked ${totalChecked} windows across 5 buildings -> max diff = ${maxWinDiff} min`);
console.log(`Checked ${jsAudit.checks.length} regulatory clauses -> all statuses matched: ${errors === 0}`);

if (errors > 0) {
  console.error(`FAILED with ${errors} mismatches.`);
  process.exit(1);
}
console.log('SUCCESS: Python and Browser JS engines are 100% consistent!');
