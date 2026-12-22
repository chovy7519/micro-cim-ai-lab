"""Automated tests for Shanghai Urban Planning Technical Regulations compliance engine."""

import json
import unittest
from pathlib import Path

from core.compliance_engine import run_compliance_audit
from core.models import RegionConfig, SiteModel, SunlightConfig, VerticalParams

ROOT = Path(__file__).resolve().parent.parent


class TestComplianceEngine(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cfg = json.loads((ROOT / "config.json").read_text(encoding="utf-8"))
        raw = json.loads((ROOT / cls.cfg["cad"]["input_json"]).read_text(encoding="utf-8"))
        cls.site = SiteModel.from_dict(raw)
        cls.vp = VerticalParams.from_config(cls.cfg)
        cls.reg = RegionConfig.from_config(cls.cfg)
        cls.sc = SunlightConfig.from_config(cls.cfg)

    def test_height_48m_absolute_dual_definition(self):
        # Flat plane baseline: 4.0 + 0.45 + 3.10 + 12*3.0 + 3.60 = 47.15m (<= 48.0, margin +0.85m)
        vp_flat = self.vp.merged_with({"aviation_slope_enabled": False})
        h = vp_flat.compute_heights(13)
        self.assertAlmostEqual(h["max_abs_elev_m"], 47.15, places=2)
        self.assertAlmostEqual(h["spacing_calc_h_m"], 40.75, places=2)  # parapet top = 0.45+3.1+36+1.2
        self.assertTrue(h["rooftop_exempt_spacing"])
        self.assertEqual(h["max_feasible_floors"], 13)

        # Raising standard floor height to 3.15m breaks 48.0m absolute limit!
        vp_over = vp_flat.merged_with({"standard_floor_height_m": 3.15})
        h_over = vp_over.compute_heights(13)
        self.assertGreater(h_over["max_abs_elev_m"], 48.0)
        self.assertLess(h_over["height_margin_m"], 0.0)
        self.assertEqual(h_over["max_feasible_floors"], 12)

        # Rooftop area ratio > 1/8 (15%) removes spacing/FAR exemption!
        vp_big_rt = vp_flat.merged_with({"rooftop_room_area_ratio": 0.15})
        h_big = vp_big_rt.compute_heights(13)
        self.assertFalse(h_big["rooftop_exempt_spacing"])
        self.assertFalse(h_big["rooftop_exempt_far"])
        self.assertAlmostEqual(h_big["spacing_calc_h_m"], h_big["rooftop_top_rel_m"], places=2)

    def test_aviation_sloped_ceiling_plane(self):
        # Verify official CAD OLS layer detected as flat 48.0m inner_horizontal
        self.assertIsNotNone(self.site.aviation_ols)
        self.assertTrue(self.site.aviation_ols.detected)
        self.assertEqual(self.site.aviation_ols.zone_type, "inner_horizontal")
        self.assertFalse(self.site.aviation_ols.is_sloped_at_parcel)
        self.assertAlmostEqual(self.site.aviation_ols.limit_elev_m, 48.0, places=1)
        self.assertGreater(self.site.aviation_ols.dist_to_transitional_m, 1900.0)
        self.assertGreater(self.site.aviation_ols.dist_to_conical_48_m, 1200.0)

        # Also verify optional manual 1:20 conical slope simulation works accurately:
        # NE B1 has lower ceiling than SW B4, and B1 13F (47.15m) breaches its local ceiling (< 47m)
        vp_sloped = self.vp.merged_with({"aviation_slope_enabled": True, "aviation_slope_ratio": 20.0})
        audit = run_compliance_audit(self.site, vp_sloped, self.reg, self.sc)
        h_map = {h["id"]: h for h in audit["height_details"]}
        self.assertLess(h_map["B1"]["local_limit_abs_m"], h_map["B4"]["local_limit_abs_m"])
        self.assertLess(h_map["B1"]["height_margin_m"], 0.0)
        self.assertEqual(h_map["B1"]["max_feasible_floors"], 12)
        self.assertGreater(h_map["B4"]["height_margin_m"], 2.0)

        h_check = next(c for c in audit["checks"] if c["code"] == "HEIGHT_LIMIT")
        self.assertEqual(h_check["status"], "FAIL")
        self.assertIn("B1", h_check["target_buildings"])

        # Switching anchor to low_edge=48.0m lifts entire parcel ceiling >= 48.0m so all 13F pass height!
        vp_low = vp_sloped.merged_with({"aviation_ref_anchor": "low_edge"})
        audit_low = run_compliance_audit(self.site, vp_low, self.reg, self.sc)
        self.assertTrue(all(h["height_margin_m"] > 0.0 for h in audit_low["height_details"]))

    def test_baseline_catches_east_setback_and_shift_fixes_it(self):
        audit = run_compliance_audit(self.site, self.vp, self.reg, self.sc)
        sb_check = next(c for c in audit["checks"] if c["code"] == "BOUNDARY_SETBACK")
        self.assertEqual(sb_check["status"], "FAIL")
        self.assertIn("B5", sb_check["target_buildings"])

        # Shift B5 west by 0.6m -> boundary setback should PASS!
        fixed_site = self.site.clone()
        b5 = next(b for b in fixed_site.buildings if b.id == "B5")
        b5.dx_local = -0.6
        audit_fixed = run_compliance_audit(fixed_site, self.vp, self.reg, self.sc)
        sb_fixed = next(c for c in audit_fixed["checks"] if c["code"] == "BOUNDARY_SETBACK")
        self.assertEqual(sb_fixed["status"], "PASS")

    def test_clause49_road_height_general_vs_combined(self):
        audit = run_compliance_audit(self.site, self.vp, self.reg, self.sc)
        se_rh = next(r for r in audit["road_height_details"] if r["road_side"] == "SE")
        self.assertEqual(se_rh["W"], 10.0)
        self.assertFalse(se_rh["general_pass"])   # 40.75m > 1.5*(10+10)=30m
        self.assertTrue(se_rh["combined_pass"])   # A <= L*(W+S)

    def test_clause50_merged_facade_width(self):
        audit = run_compliance_audit(self.site, self.vp, self.reg, self.sc)
        mid_grp = next(g for g in audit["face_width_details"] if len(g["building_ids"]) == 2)
        self.assertAlmostEqual(mid_grp["projected_width_m"], 65.40, places=1)
        self.assertEqual(mid_grp["limit_m"], 70.0)

    def test_stilt_ground_floor_far_exemption(self):
        vp_stilt = self.vp.merged_with({"is_stilt_ground": True})
        audit_no = run_compliance_audit(self.site, self.vp, self.reg, self.sc)
        audit_yes = run_compliance_audit(self.site, vp_stilt, self.reg, self.sc)
        # FAR GFA drops by exact calibrated total base area (1720.0 m2)
        diff = audit_no["kpis"]["far_gfa_m2"] - audit_yes["kpis"]["far_gfa_m2"]
        self.assertAlmostEqual(diff, audit_no["kpis"]["footprint_area_m2"], delta=1.5)

    def test_balcony_excluded_excel_parity_and_north_greenbelt(self):
        audit = run_compliance_audit(self.site, self.vp, self.reg, self.sc)
        k = audit["kpis"]
        # Exact match with user's Excel table: 1*440 + 4*320 = 1720 m2 base, 22360 m2 GFA, FAR 1.6967, 13.05%, 260 units
        self.assertAlmostEqual(k["footprint_area_m2"], 1720.0, delta=0.5)
        self.assertAlmostEqual(k["far_gfa_m2"], 22360.0, delta=1.0)
        self.assertAlmostEqual(k["far"], 1.6967, places=3)
        self.assertAlmostEqual(k["density_pct"], 13.05, places=2)
        self.assertEqual(k["est_units"], 260)

        # Toggle off balcony exclusion -> returns raw CAD envelope area (~25534 m2)
        reg_raw = RegionConfig(**{**self.reg.to_dict(), "exclude_non_far_balcony": False})
        audit_raw = run_compliance_audit(self.site, self.vp, reg_raw, self.sc)
        self.assertGreater(audit_raw["kpis"]["far_gfa_m2"], 25000.0)

        # North public greenbelt (0-绿地) Clause 33(3) check passes at 20.11m >= 15.0m, and fails if B1 pushes +8m north
        eg_chk = next(c for c in audit["checks"] if c["code"] == "EXT_GREEN_SETBACK")
        self.assertEqual(eg_chk["status"], "PASS")
        self.assertAlmostEqual(audit["ext_green_details"][0]["distance_m"], 20.11, delta=0.2)

        pushed = self.site.clone()
        pushed.buildings[0].dy_local = 8.0
        audit_pushed = run_compliance_audit(pushed, self.vp, self.reg, self.sc)
        eg_fail = next(c for c in audit_pushed["checks"] if c["code"] == "EXT_GREEN_SETBACK")
        self.assertEqual(eg_fail["status"], "FAIL")


if __name__ == "__main__":
    unittest.main()
