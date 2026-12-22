"""Automated tests for Shanghai Winter Solstice solar engine."""

import math
import unittest

from core.models import BuildingModel, RegionConfig, SiteModel, SunlightConfig, VerticalParams
from core.solar_engine import compute_sunlight_analysis, get_effective_sunlight_window, sun_vector_tst


class TestSolarEngine(unittest.TestCase):
    def test_shanghai_winter_solstice_noon_altitude(self):
        # At 12:00 TST, altitude = 90 - (lat - dec) = 90 - (31.2333 + 23.4333) = 35.3334 deg
        sx, sy, sz, alt, az = sun_vector_tst(12.0, lat_deg=31.2333, dec_deg=-23.4333)
        self.assertAlmostEqual(alt, 35.3334, places=3)
        self.assertAlmostEqual(az, 0.0, places=3)
        self.assertAlmostEqual(sx, 0.0, places=6)
        self.assertLess(sy, 0.0)  # Due South
        self.assertAlmostEqual(math.hypot(sx, sy, sz), 1.0, places=6)

    def test_morning_afternoon_symmetry(self):
        s9 = sun_vector_tst(9.0, 31.2333, -23.4333)
        s15 = sun_vector_tst(15.0, 31.2333, -23.4333)
        self.assertAlmostEqual(s9[2], s15[2], places=6)  # same altitude
        self.assertAlmostEqual(s9[0], -s15[0], places=6)  # east vs west symmetry
        self.assertGreater(s9[0], 0.0)  # morning sun in East (+X)
        self.assertLess(s15[0], 0.0)    # afternoon sun in West (-X)

    def test_effective_window_appendix1_table(self):
        # Exact boundary cases including half-up rounding
        self.assertEqual(get_effective_sunlight_window(0.0)[:2], (9.0, 15.0))
        self.assertEqual(get_effective_sunlight_window(15.4)[:2], (9.0, 15.0))
        self.assertEqual(get_effective_sunlight_window(15.5)[:2], (9.0, 14.5))  # rounds to 16
        self.assertEqual(get_effective_sunlight_window(29.39)[:2], (9.0, 14.5)) # our site!
        self.assertEqual(get_effective_sunlight_window(30.4)[:2], (9.0, 14.5))
        self.assertEqual(get_effective_sunlight_window(30.5)[:2], (9.0, 13.5))  # rounds to 31
        self.assertEqual(get_effective_sunlight_window(-29.4)[:2], (9.5, 15.0))
        self.assertEqual(get_effective_sunlight_window(-31.0)[:2], (10.5, 15.0))

    def test_analytic_shadow_cutoff_parallel_slabs(self):
        # Create two ultra-wide (400m) East-West slabs spaced at D meters.
        # South slab height H_rel above 1F window sill: noon shadow length = H_rel / tan(35.3334 deg)
        # If D > H_rel / tan(35.3334) + margin, 1F center gets noon sunlight; if D << shadow_len, 0 min!
        vp = VerticalParams(
            ground_abs_m=4.0, site_fill_m=0.0, indoor_outdoor_diff_m=0.0,
            first_floor_height_m=3.0, standard_floor_height_m=3.0,
            parapet_height_m=0.0, rooftop_room_height_m=0.0,
        )
        reg = RegionConfig(lat=31.2333)
        sc = SunlightConfig(window_sill_m=0.9, window_width_m=1.8, window_sample_spacing_m=50.0, step_minutes=2)

        def make_pair(spacing_m: float):
            # South slab 10F = 30m high; sill = 0.9m -> deltaH = 29.1m -> noon shadow = 29.1 / tan(35.3334) = 41.04m
            s_fp = [(-200.0, -10.0), (200.0, -10.0), (200.0, 0.0), (-200.0, 0.0)]
            n_fp = [(-20.0, spacing_m), (20.0, spacing_m), (20.0, spacing_m + 10.0), (-20.0, spacing_m + 10.0)]
            b_south = BuildingModel("S", "南楼", 1, "10F", 10, s_fp, (0.0, -5.0), 4000.0, 0.0, 0.0, 400.0, 10.0, "南排")
            b_north = BuildingModel("N", "北楼", 2, "1F", 1, n_fp, (0.0, spacing_m + 5.0), 400.0, 0.0, 0.0, 40.0, 10.0, "北排")
            return SiteModel("analytic", (0.0, 0.0), [(-250, -50), (250, -50), (250, 150), (-250, 150)], 100000.0,
                             [b_north, b_south], [], [], [], None, [], 0.0, [], [])

        # Spacing 35m < 41.04m -> 1F completely blocked all day!
        res_blocked = compute_sunlight_analysis(make_pair(35.0), vp, reg, sc)
        north_blocked = res_blocked["buildings"][0]
        self.assertEqual(north_blocked["min_continuous_min"], 0)
        self.assertFalse(north_blocked["pass"])

        # Spacing 48m > 41.04m -> 1F gets substantial midday sunlight (> 60 min)!
        res_lit = compute_sunlight_analysis(make_pair(48.0), vp, reg, sc)
        north_lit = res_lit["buildings"][0]
        self.assertGreater(north_lit["min_continuous_min"], 120)
        self.assertTrue(north_lit["pass"])


if __name__ == "__main__":
    unittest.main()
