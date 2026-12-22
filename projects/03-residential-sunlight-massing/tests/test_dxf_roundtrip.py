"""Automated tests for sanitized site model metrics and DXF export coordinate round-trip."""

import json
import tempfile
import unittest
from pathlib import Path

import ezdxf

from core.compliance_engine import run_compliance_audit
from core.dxf_exporter import export_scheme_dxf
from core.models import RegionConfig, SiteModel, SunlightConfig, VerticalParams

ROOT = Path(__file__).resolve().parent.parent


class TestDXFRoundtrip(unittest.TestCase):
    def _load_site(self):
        cfg = json.loads((ROOT / "config.json").read_text(encoding="utf-8"))
        raw = json.loads((ROOT / cfg["cad"]["input_json"]).read_text(encoding="utf-8"))
        return cfg, SiteModel.from_dict(raw)

    def test_load_sanitized_parcel_exact_metrics(self):
        _, site = self._load_site()

        self.assertEqual(site.origin, (0.0, 0.0))
        self.assertAlmostEqual(site.parcel_area_m2, 13178.76, delta=1.0)
        self.assertEqual(len(site.buildings), 5)
        self.assertTrue(all(b.floors == 13 for b in site.buildings))
        self.assertAlmostEqual(site.buildings[0].south_azimuth_deg, 29.39, delta=0.1)

        road_widths = sorted(r.width_m for r in site.roads)
        self.assertEqual(road_widths, [10.0, 40.0])
        self.assertIsNotNone(site.intersection_chord)

        # Verify north public greenbelt (0-绿地) & A1/C1 non-FAR balcony calibration
        self.assertEqual(len(site.external_green_patches), 1)
        self.assertAlmostEqual(site.external_green_patches[0].area_m2, 602.04, delta=2.0)
        self.assertEqual(site.buildings[0].unit_code, "A1")
        self.assertAlmostEqual(site.buildings[0].far_area_per_floor_m2, 440.0, places=1)
        self.assertTrue(all(b.unit_code == "C1" and abs(b.far_area_per_floor_m2 - 320.0) < 0.1 for b in site.buildings[1:]))

    def test_export_dxf_zero_coordinate_drift(self):
        cfg, site = self._load_site()
        vp = VerticalParams.from_config(cfg)
        reg = RegionConfig.from_config(cfg)
        sc = SunlightConfig.from_config(cfg)
        audit = run_compliance_audit(site, vp, reg, sc)

        with tempfile.TemporaryDirectory() as td:
            out_dxf = Path(td) / "test_export.dxf"
            export_scheme_dxf(site, vp, audit, out_dxf, site, "测试导出")
            self.assertTrue(out_dxf.exists())
            doc = ezdxf.readfile(str(out_dxf))
            msp = doc.modelspace()
            opt_polys = [e for e in msp if e.dxftype() == "LWPOLYLINE" and e.dxf.layer == "1-JZ_优化建筑"]
            self.assertEqual(len(opt_polys), 5)
            pts_out = [(p[0], p[1]) for p in opt_polys[0].get_points()]
            orig_pt = site.buildings[0].base_footprint[0]
            self.assertAlmostEqual(pts_out[0][0], orig_pt[0], places=3)
            self.assertAlmostEqual(pts_out[0][1], orig_pt[1], places=3)


if __name__ == "__main__":
    unittest.main()
