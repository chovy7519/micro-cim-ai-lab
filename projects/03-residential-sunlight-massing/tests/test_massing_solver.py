"""Unit tests for south-boundary shifting and automated strong-layout (强排) massing solver."""

import json
import subprocess
import tempfile
import unittest
from pathlib import Path

from core.dxf_exporter import export_scheme_dxf
from core.massing_solver import auto_generate_massing_schemes, shift_site_south_boundary
from core.models import RegionConfig, SiteModel, SunlightConfig, VerticalParams

ROOT = Path(__file__).resolve().parent.parent


class TestMassingSolver(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cfg = json.loads((ROOT / "config.json").read_text(encoding="utf-8"))
        raw = json.loads((ROOT / cls.cfg["cad"]["input_json"]).read_text(encoding="utf-8"))
        cls.site = SiteModel.from_dict(raw)
        cls.vp = VerticalParams.from_config(cls.cfg).merged_with({"aviation_slope_enabled": False})
        cls.reg = RegionConfig.from_config(cls.cfg)
        cls.sc = SunlightConfig.from_config(cls.cfg)

    def test_south_boundary_shift_geometry_and_area(self):
        base_area = self.site.parcel_area_m2
        self.assertAlmostEqual(base_area, 13178.76, delta=5.0)

        # Expand southward by 10m -> adds ~1140 m2
        s_exp = shift_site_south_boundary(self.site, -10.0)
        self.assertGreater(s_exp.parcel_area_m2, base_area + 1100.0)
        self.assertLess(s_exp.parcel_area_m2, base_area + 1180.0)
        self.assertGreaterEqual(len(s_exp.parcel_polygon), 4)

        # Shrink northward by 10m -> loses ~1137 m2
        s_shr = shift_site_south_boundary(self.site, 10.0)
        self.assertLess(s_shr.parcel_area_m2, base_area - 1100.0)
        self.assertGreater(s_shr.parcel_area_m2, base_area - 1180.0)

        # Deep northward shrink (+35m, past east chamfer vertex v05) remains valid
        s_deep = shift_site_south_boundary(self.site, 35.0)
        self.assertGreater(s_deep.parcel_area_m2, 7000.0)
        self.assertLess(s_deep.parcel_area_m2, 10000.0)

        # SE road redline & SW intersection chord moved synchronously
        orig_se = next(r for r in self.site.roads if r.road_side == "SE")
        moved_se = next(r for r in s_shr.roads if r.road_side == "SE")
        self.assertNotAlmostEqual(orig_se.redline_pts[0][1], moved_se.redline_pts[0][1], places=1)
        if self.site.intersection_chord and s_shr.intersection_chord:
            self.assertNotAlmostEqual(
                self.site.intersection_chord[0][1],
                s_shr.intersection_chord[0][1],
                places=1,
            )

    def test_auto_massing_schemes_zero_fail_python(self):
        for dy in (0.0, 15.0, -15.0):
            schemes = auto_generate_massing_schemes(self.site, dy, self.vp, self.reg, self.sc)
            self.assertEqual(len(schemes), 4)
            for sc in schemes:
                self.assertEqual(
                    sc["audit"]["counts"]["fail"],
                    0,
                    msg=f"dy={dy} {sc['code']} had FAIL checks: {[c['title'] for c in sc['audit']['checks'] if c['status'] == 'FAIL']}",
                )
                self.assertTrue(
                    sc["audit"]["kpis"]["sunlight_overall_pass"],
                    msg=f"dy={dy} {sc['code']} failed Winter Solstice sunlight",
                )

    def test_js_vs_python_south_shift_and_massing_parity(self):
        # Verify web/massing_js.js matches Python area within 0.5 m2 and produces 0-FAIL schemes
        data_json = ROOT / "data" / "model" / "site_bundle.json"
        if not data_json.exists():
            self.skipTest("data/model/site_bundle.json not yet generated")

        js_script = r"""
const fs = require('fs');
const path = require('path');
const root = process.argv[1];
const bundle = JSON.parse(fs.readFileSync(path.join(root, 'data', 'model', 'site_bundle.json'), 'utf-8'));
const Massing = require(path.join(root, 'web', 'massing_js.js'));
const DxfIO = require(path.join(root, 'web', 'dxf_io.js'));

const shifts = [-15, 0, 15];
const out = {};
for (const dy of shifts) {
  const shifted = Massing.shiftSiteSouthBoundary(bundle.site, dy);
  const schemes = Massing.autoGenerateMassingSchemes(bundle.site, dy, bundle.vertical, bundle.region, bundle.sunlight_cfg);
  const dxf = DxfIO.exportSchemeToDXFString(schemes[0].site, schemes[0].vertical, schemes[0].audit, 'test_' + dy, bundle.site.parcel_polygon);
  out[String(dy)] = {
    area: shifted.parcel_area_m2,
    fails: schemes.map(s => s.audit.counts.fail),
    sun: schemes.map(s => s.audit.kpis.sunlight_overall_pass),
    hasOrigRef: dxf.includes('0-SITE_ORIGINAL_REF'),
  };
}
console.log(JSON.stringify(out));
"""
        proc = subprocess.run(
            ["node", "-e", js_script, str(ROOT)],
            capture_output=True,
            text=True,
            check=True,
            encoding="utf-8",
        )
        res = json.loads(proc.stdout.strip())
        for dy in (-15, 0, 15):
            py_area = shift_site_south_boundary(self.site, float(dy)).parcel_area_m2
            js_entry = res[str(dy)]
            self.assertAlmostEqual(js_entry["area"], py_area, delta=0.5)
            self.assertEqual(js_entry["fails"], [0, 0, 0, 0])
            self.assertEqual(js_entry["sun"], [True, True, True, True])
            if dy != 0:
                self.assertTrue(js_entry["hasOrigRef"])

    def test_shifted_dxf_export_python(self):
        schemes = auto_generate_massing_schemes(self.site, 10.0, self.vp, self.reg, self.sc)
        best = schemes[0]
        with tempfile.TemporaryDirectory() as td:
            out_path = Path(td) / "shifted_test.dxf"
            export_scheme_dxf(
                best["site"],
                VerticalParams(**best["vertical"]),
                best["audit"],
                out_path,
                self.site,
                best["name"],
            )
            self.assertTrue(out_path.exists())
            txt = out_path.read_text(encoding="utf-8", errors="ignore")
            self.assertIn("0-用地红线", txt)
            self.assertIn("1-JZ_原方案参考", txt)


if __name__ == "__main__":
    unittest.main()
