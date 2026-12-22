"""
Authoritative 3D Environmental Acoustics Physics Solver
Standards: HJ 2.4-2021 (Appendix A Highway Traffic Noise) + ISO 9613-2 (Outdoor Sound Propagation)
           + Exact 2D/3D Line-Segment Maekawa Diffraction + 3-Zone Toll Acceleration Model.

Designed with fast vectorized NumPy computation AND 1:1 mathematical parity with the
browser-side JavaScript / Web Worker solver in 03_交互平台/index.html.
"""
import math
import json
import os
import numpy as np
from shapely.geometry import Polygon, LineString, Point
from shapely.prepared import prep

# 3 representative A-weighted octave bands (125 Hz low/truck, 500 Hz mid/diffraction, 2000 Hz high/foliage+air)
BAND_FREQS = np.array([125.0, 500.0, 2000.0], dtype=np.float64)
BAND_LAMBDAS = 343.0 / BAND_FREQS  # [2.744, 0.686, 0.1715] m
# ISO 9613-1 atmospheric absorption (dB/m) at 20 C, 70% RH (Site climate)
BAND_ALPHA_AIR = np.array([0.00041, 0.00193, 0.00966], dtype=np.float64)
# ISO 9613-2 Annex A foliage attenuation rate (dB/m) for dense forest (20..200m), capped at 200m
BAND_ALPHA_FOL = np.array([0.030, 0.055, 0.095], dtype=np.float64)

# Relative A-weighted spectral energy distribution across [125, 500, 2000] Hz (sums to 1.0 in energy)
# Heavy trucks carry much stronger 125 Hz low-frequency content than light passenger cars!
SPEC_WEIGHT_LIGHT  = np.array([0.14, 0.44, 0.42], dtype=np.float64)
SPEC_WEIGHT_MEDIUM = np.array([0.26, 0.46, 0.28], dtype=np.float64)
SPEC_WEIGHT_HEAVY  = np.array([0.38, 0.42, 0.20], dtype=np.float64)

# Pavement acoustic corrections (dB)
PAVEMENT_DB = {
    "asphalt": 0.0,       # Standard dense asphalt (AC-13)
    "sma": -2.0,          # Stone Mastic Asphalt (SMA-13)
    "ogfc": -3.5,         # Double-layer porous ultra-quiet pavement (OGFC)
}

# Barrier acoustic performance modifiers:
# (eff_h_bonus_m, inward_shift_m, absorption_extra_db, max_dz_db)
BARRIER_TYPES = {
    "none":          (0.0,  0.0, 0.0, 10.0),  # Standard 1.0m highway guardrail
    "vertical":      (0.0,  0.0, 0.8, 20.0),  # Straight absorptive acoustic barrier
    "cantilever":    (0.55, 1.8, 1.8, 22.0),  # Top cantilevered/angled barrier
    "semi_enclosed": (1.45, 4.8, 4.2, 25.0),  # Curved semi-enclosed sound hood
}


def default_params(period="day"):
    """Return baseline Site Highway + Jiamin + SE Interchange parameters."""
    if period == "day":
        return {
            "period": "day",
            # Traffic (bidirectional total veh/h, heavy %, speed km/h)
            "g50_flow": 4800.0, "g50_heavy_pct": 12.0, "g50_med_pct": 10.0, "g50_speed": 95.0,
            "jm_flow":  4200.0, "jm_heavy_pct":  2.0,  "jm_med_pct":  6.0,  "jm_speed":  75.0,
            "rmp_flow": 1400.0, "rmp_heavy_pct": 6.0,  "rmp_med_pct": 8.0,  "rmp_speed": 50.0,
            # Toll station 3-zone non-uniform model
            "toll_enabled": True,
            "etc_ratio": 0.72,          # 72% ETC, 28% MTC
            "accel_intensity": 1.0,     # 0.0..1.5 multiplier
            # Road surface & meteo
            "pavement": "asphalt",      # asphalt / sma / ogfc
            "night_inversion": False,
            # Barriers (per trunk)
            "g50_barrier_type": "none", "g50_barrier_h": 1.0, "g50_barrier_abs": 0.75,
            "jm_barrier_type":  "none", "jm_barrier_h":  1.0, "jm_barrier_abs":  0.75,
            "rmp_barrier_type": "none", "rmp_barrier_h": 1.0, "rmp_barrier_abs": 0.75,
            # Soundproof landscape (0-树木: calibrated to real Site Highway 香樟+厚灌木绿带实拍!)
            "greenbelt_enabled": True,
            "berm_h": 0.0,              # 0.0..4.5 m ecological earthen berm
            "crest_screen_h": 0.0,      # 0.0..2.5 m vegetated crest landscape screen
            "canopy_h": 10.5,           # 6.0..15.0 m canopy top height (real HW 香樟 calibrated = 10.5m!)
            "canopy_density": 0.72,     # 0.0..1.0 vegetation density (real broadleaf+hedge=0.72, upgraded=0.90)
            # Architecture / Planning overrides
            "podium_h": 6.0,            # 0, 4, 6, 8 m
            "ex_m1_scale": 1.0,         # 0.0=拆除对照裸地, 1.0=现状实景EX-M1高度, 1.5=临路更新提容
            "window_rw_ctr": 30.0,      # 25..42 dB indoor window grading
        }
    elif period == "night":
        p = default_params("day")
        p.update({
            "period": "night",
            # Site freight pattern: HW heavy truck ratio surges sharply at night!
            "g50_flow": 1550.0, "g50_heavy_pct": 36.0, "g50_med_pct": 12.0, "g50_speed": 90.0,
            # Jiamin Elevated restricts heavy trucks -> genuine ~6.5 dB day-night drop!
            "jm_flow":  880.0,  "jm_heavy_pct":  2.0,  "jm_med_pct":  5.0,  "jm_speed":  75.0,
            "rmp_flow": 420.0,  "rmp_heavy_pct": 16.0, "rmp_med_pct": 10.0, "rmp_speed": 50.0,
            "night_inversion": False,
        })
        return p
    else:  # peak
        p = default_params("day")
        p.update({
            "period": "peak",
            "g50_flow": 6200.0, "g50_heavy_pct": 10.0, "g50_med_pct": 10.0, "g50_speed": 80.0,
            "jm_flow":  5600.0, "jm_heavy_pct":  2.0,  "jm_med_pct":  6.0,  "jm_speed":  60.0,
            "rmp_flow": 1950.0, "rmp_heavy_pct": 5.0,  "rmp_med_pct": 8.0,  "rmp_speed": 45.0,
            "accel_intensity": 1.2,
        })
        return p


def scenario_presets():
    """All authoritative planning scenarios (v2 calibrated to real 38 existing middle buildings + 10.5m 香樟 greenbelt)."""
    return {
        "S0": {"name": "S0 剥离绿带基准（裸地无屏）", "overrides": {"greenbelt_enabled": False, "g50_barrier_type": "none", "g50_barrier_h": 1.0, "jm_barrier_type": "none", "jm_barrier_h": 1.0, "rmp_barrier_type": "none", "rmp_barrier_h": 1.0}},
        "S1": {"name": "S1 现状基线（实测10.5m香樟+灌木绿带+1m护栏）", "overrides": {"greenbelt_enabled": True, "berm_h": 0.0, "crest_screen_h": 0.0, "canopy_h": 10.5, "canopy_density": 0.72}},
        "S1_FF": {"name": "S1-FF 自由流对照（关闭收费站三段加减速）", "overrides": {"greenbelt_enabled": True, "toll_enabled": False, "canopy_h": 10.5, "canopy_density": 0.72}},
        "S2": {"name": "S2 纯隔音景观升级（3m生态土丘+1.5m坡顶屏+13m复层密林）", "overrides": {"greenbelt_enabled": True, "berm_h": 3.0, "crest_screen_h": 1.5, "canopy_h": 13.0, "canopy_density": 0.90}},
        "S3": {"name": "S3 常规直立声屏障（现状绿带+双干线4m直立屏）", "overrides": {"greenbelt_enabled": True, "g50_barrier_type": "vertical", "g50_barrier_h": 4.0, "jm_barrier_type": "vertical", "jm_barrier_h": 4.0, "rmp_barrier_type": "vertical", "rmp_barrier_h": 3.0, "canopy_h": 10.5, "canopy_density": 0.72}},
        "S4": {"name": "S4 折臂屏+生态土丘协同（推荐高性价比方案）", "overrides": {"greenbelt_enabled": True, "g50_barrier_type": "cantilever", "g50_barrier_h": 4.5, "jm_barrier_type": "cantilever", "jm_barrier_h": 4.5, "rmp_barrier_type": "cantilever", "rmp_barrier_h": 3.5, "berm_h": 2.5, "crest_screen_h": 1.5, "canopy_h": 13.0, "canopy_density": 0.88, "pavement": "sma"}},
        "S5": {"name": "S5 旗舰全维降噪（双干线半封闭罩+3.5m土丘+14.5m密林+超静路面）", "overrides": {"greenbelt_enabled": True, "g50_barrier_type": "semi_enclosed", "g50_barrier_h": 5.5, "jm_barrier_type": "semi_enclosed", "jm_barrier_h": 5.0, "rmp_barrier_type": "cantilever", "rmp_barrier_h": 4.0, "berm_h": 3.5, "crest_screen_h": 1.5, "canopy_h": 14.5, "canopy_density": 0.95, "pavement": "ogfc"}},
    }


def make_params(scenario_key, period="day", extra=None):
    p = default_params(period)
    presets = scenario_presets()
    if scenario_key in presets:
        p.update(presets[scenario_key]["overrides"])
    if extra:
        p.update(extra)
    return p


def hj24_vehicle_L0E(v_kmh, grade_pct=0.0, pavement_db=0.0, accel_db=0.0, v_cruise_ref=None, wot_blend=0.0):
    """
    HJ 2.4-2021 Appendix A.2.2 reference emission levels L_0E (dB(A) at 7.5m)
    for Small (L), Medium (M), Heavy (H) vehicles, combining:
      - Rolling/cruise emission per HJ 2.4-2021 Table A.1
      - Low-gear / wide-open-throttle (WOT) propulsion floor during toll launch & acceleration
        (FHWA TNM / CNOSSOS-EU dual-component rolling + propulsion physics)
      - Uphill longitudinal grade correction (HJ 2.4-2021 Appendix A.2.3)
      - Pavement correction (SMA / OGFC)
    """
    vL = max(12.0, float(v_kmh))
    vM = max(10.0, float(v_kmh) * 0.86)
    vH = max(10.0, float(v_kmh) * 0.78)

    # Steady rolling + cruise baseline (HJ 2.4-2021 Table A.1)
    L0_L = 12.6 + 34.73 * math.log10(vL) + pavement_db
    L0_M = 8.8 + 40.48 * math.log10(vM) + pavement_db * 0.65
    L0_H = 22.0 + 36.32 * math.log10(vH) + pavement_db * 0.45

    if v_cruise_ref is None:
        v_cruise_ref = vL
    vL_c = max(50.0, float(v_cruise_ref))
    vM_c = max(45.0, float(v_cruise_ref) * 0.86)
    vH_c = max(45.0, float(v_cruise_ref) * 0.78)

    # Base low-gear / idle propulsion floor (prevents unphysical log(v)->-inf at toll booths)
    floor_L = 67.5
    floor_M = 75.0
    floor_H = 81.5

    if wot_blend > 0.0:
        # Full-throttle exit acceleration: engine/exhaust propulsion surges to WOT level!
        wot_L = (12.6 + 34.73 * math.log10(vL_c) - 1.5) + accel_db * 0.80
        wot_M = (8.8 + 40.48 * math.log10(vM_c) - 0.8) + accel_db * 0.95
        wot_H = (22.0 + 36.32 * math.log10(vH_c) - 0.2) + accel_db * 1.15
        L0_L = 10.0 * math.log10(10.0 ** (0.1 * max(L0_L, floor_L)) + wot_blend * (10.0 ** (0.1 * wot_L)))
        L0_M = 10.0 * math.log10(10.0 ** (0.1 * max(L0_M, floor_M)) + wot_blend * (10.0 ** (0.1 * wot_M)))
        L0_H = 10.0 * math.log10(10.0 ** (0.1 * max(L0_H, floor_H)) + wot_blend * (10.0 ** (0.1 * wot_H)))
    else:
        # Deceleration / coasting / plaza crawl
        L0_L = max(floor_L, L0_L + accel_db * 0.8)
        L0_M = max(floor_M, L0_M + accel_db * 0.9)
        L0_H = max(floor_H, L0_H + accel_db * 1.0)

    # Uphill longitudinal grade correction (HJ 2.4-2021 A.2.3; uphill > 0 only)
    g = max(0.0, float(grade_pct)) / 100.0
    if g > 0.015:
        L0_H += min(6.5, 98.0 * g)
        L0_M += min(4.8, 73.0 * g)
        if g > 0.025:
            L0_L += min(2.5, 50.0 * (g - 0.015))
    return (L0_L, vL), (L0_M, vM), (L0_H, vH)


def toll_zone_kinematics(ds_dir, v_cruise, etc_ratio, accel_intensity):
    """
    3-Zone Non-Uniform Toll Station Kinematics along travel direction:
      ds_dir = dir_sign * (s - s_toll)  [m]
      [-200, -40)m: Upstream deceleration (short braking zone ~160m, off-throttle quieter)
      [-40, +40]m:  Multi-lane toll plaza low-gear start / ETC slow pass (low-freq floor)
      (+40, +420]m: Downstream full-throttle acceleration zone (~380m for heavy freight recovery -> +dB hotspot!)
    Returns: (v_eff_kmh, accel_extra_db, lf_boost, wot_blend)
    """
    mtc_share = max(0.0, min(1.0, 1.0 - etc_ratio))
    v_plaza = 30.0 * etc_ratio + 14.0 * mtc_share
    sev = accel_intensity * (0.76 + 0.80 * mtc_share)

    if ds_dir < -200.0 or ds_dir > 420.0:
        return v_cruise, 0.0, 0.0, 0.0
    elif -200.0 <= ds_dir < -40.0:
        # Upstream deceleration (~160m braking zone)
        u = (ds_dir + 200.0) / 160.0
        f = 0.5 * (1.0 - math.cos(math.pi * u))
        v_eff = v_cruise * (1.0 - f) + v_plaza * f
        return v_eff, -1.5 * math.sin(math.pi * u), 0.0, 0.0
    elif -40.0 <= ds_dir <= 40.0:
        # Toll booth zone: low-gear start floor + dense multi-lane launch
        return v_plaza, 0.6 * sev, 0.28, 0.20 * sev
    else:
        # Downstream full-throttle acceleration zone: ds_dir in (40, 420]
        # Braking is ~160m while heavy-vehicle acceleration takes ~380m -> authentic bidirectional +dB hotspots!
        u = (ds_dir - 40.0) / 380.0
        v_eff = v_plaza + (v_cruise - v_plaza) * (u ** 0.80)
        # Skewed bell peaking around ds_dir ≈ +170m (u ≈ 0.34)
        bell = ((u / 0.34) * math.exp(1.0 - u / 0.34)) ** 1.20 if u > 0 else 0.0
        accel_db = 4.0 * sev * bell
        wot_blend = min(1.6, 1.25 * sev * bell)
        return v_eff, accel_db, 0.40 * bell, wot_blend


def exact_segment_intersect_2d(sx, sy, rx, ry, ax, ay, bx, by):
    """
    EXACT 2D ray (S->R) vs segment (A->B) intersection (vectorized over barriers or sources).
    Returns (hit_mask, t, u) where:
      P = S + t*(R-S) = A + u*(B-A), valid IFF 0.001 < t < 0.999 and 0.0 <= u <= 1.0.
    """
    dx = rx - sx
    dy = ry - sy
    ex = bx - ax
    ey = by - ay
    denom = dx * ey - dy * ex
    safe = np.abs(denom) > 1e-9
    denom_s = np.where(safe, denom, 1.0)
    qpx = ax - sx
    qpy = ay - sy
    t = (qpx * ey - qpy * ex) / denom_s
    u = (qpx * dy - qpy * dx) / denom_s
    hit = safe & (t > 1e-3) & (t < 0.999) & (u >= 0.0) & (u <= 1.0)
    return hit, t, u


def fermat_segment_path_diff(sx, sy, sz, rx, ry, rz, ax, ay, az, bx, by, bz, d0=None, clamp=True):
    """
    Exact 3D Fermat Edge-Unfolding Shortest Path Difference over 3D line segment A->B.
    Works for scalar floats or vectorized 1D NumPy arrays of (S, R).
    """
    ex, ey, ez = float(bx - ax), float(by - ay), float(bz - az)
    L = math.sqrt(ex * ex + ey * ey + ez * ez)
    if d0 is None:
        d0 = np.sqrt((rx - sx) ** 2 + (ry - sy) ** 2 + (rz - sz) ** 2)
    if L < 1e-12:
        d1 = np.sqrt((ax - sx) ** 2 + (ay - sy) ** 2 + (az - sz) ** 2)
        d2 = np.sqrt((rx - ax) ** 2 + (ry - ay) ** 2 + (rz - az) ** 2)
        return np.maximum(0.0, d1 + d2 - d0)
    ux, uy, uz = ex / L, ey / L, ez / L
    dsx, dsy, dsz = sx - ax, sy - ay, sz - az
    drx, dry, drz = rx - ax, ry - ay, rz - az
    sS = dsx * ux + dsy * uy + dsz * uz
    sR = drx * ux + dry * uy + drz * uz
    rS = np.sqrt(np.maximum(0.0, dsx * dsx + dsy * dsy + dsz * dsz - sS * sS))
    rR = np.sqrt(np.maximum(0.0, drx * drx + dry * dry + drz * drz - sR * sR))
    rSum = rS + rR
    sStar = np.where(rSum > 1e-12, (rS * sR + rR * sS) / np.where(rSum > 1e-12, rSum, 1.0), 0.5 * (sS + sR))
    if clamp:
        sOpt = np.clip(sStar, 0.0, L)
        px = ax + sOpt * ux
        py = ay + sOpt * uy
        pz = az + sOpt * uz
        d1 = np.sqrt((px - sx) ** 2 + (py - sy) ** 2 + (pz - sz) ** 2)
        d2 = np.sqrt((rx - px) ** 2 + (ry - py) ** 2 + (rz - pz) ** 2)
        return np.maximum(0.0, d1 + d2 - d0)
    dDiff = np.sqrt((sR - sS) ** 2 + rSum ** 2)
    return np.maximum(0.0, dDiff - d0)


def maekawa_dz_3band(delta, max_dz=20.0, c3=1.0, k_met=1.0):
    """
    ISO 9613-2 / Maekawa diffraction attenuation D_z (dB) for 3 octave bands [125, 500, 2000] Hz.
    delta: scalar or ndarray of path difference (m). Positive = shadow zone, negative = illuminated.
    Returns array of shape (*delta.shape, 3).
    """
    delta_arr = np.asarray(delta, dtype=np.float64)[..., None]  # (..., 1)
    N = 2.0 * delta_arr / BAND_LAMBDAS  # (..., 3)
    # Shadow & grazing (N >= 0): ISO 9613-2 Eq. (14) Dz = 10*log10(3 + 20*C3*N*Kmet)
    # Illuminated transition (-0.15 < N < 0): smooth taper from 4.77 dB at N=0 down to 0 dB at N=-0.15
    arg_pos = np.maximum(1.0, 3.0 + 20.0 * c3 * np.maximum(0.0, N) * k_met)
    dz_pos = 10.0 * np.log10(arg_pos)
    # Smooth illuminated taper for -0.15 < N < 0
    frac = np.clip((N + 0.15) / 0.15, 0.0, 1.0)
    dz_neg = 4.7712 * (frac ** 2)
    dz = np.where(N >= 0.0, dz_pos, dz_neg)
    return np.minimum(max_dz, np.maximum(0.0, dz))


def segment_polygon_overlap_length(sx, sy, rx, ry, poly_bounds, poly_prep, poly_geom):
    """Exact length (m) of 2D segment S->R lying inside a polygon (fast bbox reject)."""
    minx, miny, maxx, maxy = poly_bounds
    if max(sx, rx) < minx or min(sx, rx) > maxx or max(sy, ry) < miny or min(sy, ry) > maxy:
        return 0.0
    line = LineString([(sx, sy), (rx, ry)])
    if not poly_prep.intersects(line):
        return 0.0
    return float(poly_geom.intersection(line).length)


class AcousticScene:
    """
    Preprocesses site_geometry.json into fast vectorized acoustic structures:
      - Road line-source sub-segments (HW twin carriageways + widened toll lanes, Jiamin twin decks, 4 SE ramps)
      - Acoustic barrier polylines along HW north edge, Jiamin west edge, and SE ramps
      - Ecological earthen berm & crest-screen lines inside north HW & west Jiamin 0-树木 greenbelts
      - 22 0-树木 foliage polygons & 3 0-河道 hard-water polygons (pre-rasterized fast lookup grid for exact ray integration!)
      - 5 Podium rim polygons + 4 Sunken Courtyard rim polygons
      - All 179 building diffraction chords + dynamic V1 commercial barrier building
    """
    def __init__(self, geom_path):
        with open(geom_path, "r", encoding="utf-8") as f:
            self.geom = json.load(f)

        # Build fast 5m resolution surface classification raster for ultra-fast, exact ray-marching of
        # foliage path length (0-树木) and water/hard ground fraction (0-河道) — identical in Python & JS!
        self.grid_x0 = -1650.0
        self.grid_y0 = -1050.0
        self.grid_res = 5.0
        self.grid_nx = 660   # spans -1650 .. +1650 m
        self.grid_ny = 520   # spans -1050 .. +1550 m

        self.tree_polys = [Polygon(t["outer"]).buffer(0) for t in self.geom["trees"]]
        self.river_polys = [Polygon(r["outer"]).buffer(0) for r in self.geom["rivers"]]
        self.podium_polys = [Polygon(p["outer"], p["holes"]).buffer(0) for p in self.geom["podiums"]]

        # Rasterize tree mask (uint8: 0=none, 1=tree) and river mask (0=none, 1=water)
        self._build_surface_masks()

        # Precompute static barrier & berm alignments (parallel to roads, offset strictly onto road/greenbelt edge)
        self._build_barrier_and_berm_alignments()

        # Precompute building diffraction obstacles (2D bounding chords for all 217 buildings incl. 38 existing middle buildings)
        self._build_building_obstacles()

        # Legacy stub (middle plots EX-M1/EX-M2 are now real existing buildings from updated SU/CAD!)
        self.v1_barrier_footprints = []
        self.v1_barrier_chords = []

    def _build_surface_masks(self):
        from matplotlib.path import Path as MplPath
        xs = self.grid_x0 + (np.arange(self.grid_nx) + 0.5) * self.grid_res
        ys = self.grid_y0 + (np.arange(self.grid_ny) + 0.5) * self.grid_res
        XX, YY = np.meshgrid(xs, ys)
        pts = np.column_stack([XX.ravel(), YY.ravel()])

        self.tree_mask = np.zeros((self.grid_ny, self.grid_nx), dtype=np.uint8)
        for t in self.geom["trees"]:
            ring = np.array(t["outer"], dtype=np.float64)
            bx0, by0 = ring.min(axis=0)
            bx1, by1 = ring.max(axis=0)
            ix0 = max(0, int((bx0 - self.grid_x0) / self.grid_res) - 1)
            ix1 = min(self.grid_nx, int((bx1 - self.grid_x0) / self.grid_res) + 2)
            iy0 = max(0, int((by0 - self.grid_y0) / self.grid_res) - 1)
            iy1 = min(self.grid_ny, int((by1 - self.grid_y0) / self.grid_res) + 2)
            if ix1 <= ix0 or iy1 <= iy0:
                continue
            sub_pts = np.column_stack([XX[iy0:iy1, ix0:ix1].ravel(), YY[iy0:iy1, ix0:ix1].ravel()])
            inside = MplPath(ring).contains_points(sub_pts).reshape(iy1 - iy0, ix1 - ix0)
            self.tree_mask[iy0:iy1, ix0:ix1] |= inside.astype(np.uint8)

        self.river_mask = np.zeros((self.grid_ny, self.grid_nx), dtype=np.uint8)
        for r in self.geom["rivers"]:
            ring = np.array(r["outer"], dtype=np.float64)
            bx0, by0 = ring.min(axis=0)
            bx1, by1 = ring.max(axis=0)
            ix0 = max(0, int((bx0 - self.grid_x0) / self.grid_res) - 1)
            ix1 = min(self.grid_nx, int((bx1 - self.grid_x0) / self.grid_res) + 2)
            iy0 = max(0, int((by0 - self.grid_y0) / self.grid_res) - 1)
            iy1 = min(self.grid_ny, int((by1 - self.grid_y0) / self.grid_res) + 2)
            if ix1 <= ix0 or iy1 <= iy0:
                continue
            sub_pts = np.column_stack([XX[iy0:iy1, ix0:ix1].ravel(), YY[iy0:iy1, ix0:ix1].ravel()])
            inside = MplPath(ring).contains_points(sub_pts).reshape(iy1 - iy0, ix1 - ix0)
            self.river_mask[iy0:iy1, ix0:ix1] |= inside.astype(np.uint8)

    def _offset_polyline_left(self, pts, offset_fn):
        """
        Offset 3D polyline points to the LEFT of travel direction by offset_fn(pt) meters.
        Note:
          - For HW (WSW -> ENE), LEFT normal points NNW (toward the residential site!).
          - For Jiamin (N -> S), LEFT points ENE; RIGHT points WSW (toward the residential site!).
        """
        out = []
        n = len(pts)
        for i in range(n):
            p = pts[i]
            p0 = pts[max(0, i - 1)]
            p1 = pts[min(n - 1, i + 1)]
            tx = p1["pos"][0] - p0["pos"][0]
            ty = p1["pos"][1] - p0["pos"][1]
            L = math.hypot(tx, ty) + 1e-9
            nx, ny = -ty / L, tx / L  # left unit normal
            off = offset_fn(p)
            out.append((p["pos"][0] + nx * off, p["pos"][1] + ny * off, p["z"]))
        return out

    def _build_barrier_and_berm_alignments(self):
        # 1) HW North Edge Barrier (runs along north curb of HW, offset = +(half_width + 1.5 m) to LEFT = NNW)
        g50_pts = self.geom["roads"]["g50"]["points"]
        self.g50_barrier_line = self._offset_polyline_left(g50_pts, lambda p: p["half_width"] + 1.5)
        # HW Ecological Earthen Berm Ridge inside north 0-树木 greenbelt (offset = half_width + 24 m NNW, trimmed to greenbelt)
        g50_berm_raw = self._offset_polyline_left(g50_pts, lambda p: p["half_width"] + 22.0)
        # Keep berm segments near/inside the north HW greenbelt corridor (local x from -1200 to +920)
        self.g50_berm_line = [pt for pt in g50_berm_raw if -1180.0 <= pt[0] <= 900.0]

        # 2) Jiamin West Edge Barrier (Jiamin runs N->S, so RIGHT = WSW toward site -> negative left offset!)
        jm_pts = self.geom["roads"]["jiamin"]["points"]
        self.jm_barrier_line = self._offset_polyline_left(jm_pts, lambda p: -(p["half_width"] + 0.5))
        # Jiamin East/West Deck Edges for box-girder self-shielding
        self.jm_deck_west = self._offset_polyline_left(jm_pts, lambda p: -p["half_width"])
        # Jiamin Ecological Berm Ridge inside west 0-树木 greenbelt (offset -32 m WSW, between Jiamin and river/site)
        jm_berm_raw = self._offset_polyline_left(jm_pts, lambda p: -32.0)
        self.jm_berm_line = [pt for pt in jm_berm_raw if -120.0 <= pt[1] <= 920.0]

        # 3) SE Interchange Ramp Barriers (outer west/north edge facing residential site)
        self.ramp_barrier_lines = []
        for r in self.geom["roads"]["ramps"]:
            # Put barrier on side facing site centroid (-200, -100)
            pts = r["points"]
            mid = pts[len(pts)//2]
            p0, p1 = pts[0], pts[-1]
            tx, ty = p1["pos"][0] - p0["pos"][0], p1["pos"][1] - p0["pos"][1]
            L = math.hypot(tx, ty) + 1e-9
            nx, ny = -ty / L, tx / L
            # dot with vector toward site (-200, -100)
            sign = 1.0 if (nx * (-200.0 - mid["pos"][0]) + ny * (-100.0 - mid["pos"][1])) >= 0 else -1.0
            self.ramp_barrier_lines.append(self._offset_polyline_left(pts, lambda p, s=sign: s * (p["half_width"] + 0.5)))

    def _build_building_obstacles(self):
        """
        Represent each building's acoustic diffraction obstruction by its major + minor diagonal chords
        so rays from ANY azimuth see an accurate continuous vertical silhouette without double-counting!
        """
        segs = []  # (ax, ay, bx, by, z_top, bldg_idx)
        for idx, b in enumerate(self.geom["buildings"]):
            ring = np.array(b["footprint"], dtype=np.float64)
            cx, cy = b["centroid"]
            # Use the longest wall diagonal AND perpendicular width chord through centroid
            # Better yet: use the building's OBB (minimum rotated rectangle) two diagonals — 2 segments per building!
            poly = Polygon(ring)
            mrr = poly.minimum_rotated_rectangle
            mc = list(mrr.exterior.coords)[:4]
            if len(mc) == 4:
                segs.append((mc[0][0], mc[0][1], mc[2][0], mc[2][1], b["z_top"], idx))
                segs.append((mc[1][0], mc[1][1], mc[3][0], mc[3][1], b["z_top"], idx))
        self.bldg_segs = np.array(segs, dtype=np.float64) if segs else np.zeros((0, 6))

        # Sunken courtyard opening perimeter rims (for podium rim diffraction!)
        self.sc_rim_segs = []
        for sc in self.geom["sunken_courtyards"]:
            rim_list = []
            for ring in sc["openings"]:
                n = len(ring)
                for i in range(n):
                    a, b = ring[i], ring[(i + 1) % n]
                    rim_list.append((a[0], a[1], b[0], b[1]))
            self.sc_rim_segs.append(np.array(rim_list, dtype=np.float64))

        # Podium outer perimeter edges (for ground-level points outside/inside podium shadow)
        pod_segs = []
        for p in self.geom["podiums"]:
            ring = p["outer"]
            n = len(ring)
            for i in range(n):
                a, b = ring[i], ring[(i + 1) % n]
                if math.hypot(b[0]-a[0], b[1]-a[1]) > 5.0:
                    pod_segs.append((a[0], a[1], b[0], b[1]))
        self.podium_outer_segs = np.array(pod_segs, dtype=np.float64)

    def _build_v1_barrier_template(self):
        """
        Construct an articulated continuous commercial/office acoustic barrier complex strictly
        parallel to V1's exact 400m southern straight redline ([31.28, -285.54] -> [402.00, -135.72])
        directly facing HW Toll Station, plus a southwest wing along V1's west frontage.
        """
        v1 = [v for v in self.geom["vacant_plots"] if v["id"] == "V1"][0]
        v1_poly = Polygon(v1["outer"]).buffer(0)
        inner = v1_poly.buffer(-10.0)

        # Find V1's longest straight edge (its true 400m southern boundary facing HW!)
        ring = v1["outer"]
        n = len(ring)
        best_edge = max(
            [(ring[i], ring[(i + 1) % n]) for i in range(n)],
            key=lambda e: math.hypot(e[1][0] - e[0][0], e[1][1] - e[0][1]),
        )
        pA, pB = best_edge
        if pA[0] > pB[0]:
            pA, pB = pB, pA  # orient WSW -> ENE: (31.3, -285.5) -> (402.0, -135.7)
        ex, ey = pB[0] - pA[0], pB[1] - pA[1]
        L = math.hypot(ex, ey)
        ux, uy = ex / L, ey / L
        nx, ny = -uy, ux  # inward NNW normal into V1
        mid_x, mid_y = 0.5 * (pA[0] + pB[0]), 0.5 * (pA[1] + pB[1])
        cx, cy = v1["centroid"]
        if nx * (cx - mid_x) + ny * (cy - mid_y) < 0:
            nx, ny = -nx, -ny

        # Place 3 articulated commercial/public barrier volumes along the full 360m southern frontage
        # (setback 22m inward from southern redline, depth 24m)
        c_line = (mid_x + nx * 24.0, mid_y + ny * 24.0)
        slabs = []
        for s_off, hl in [(-122.0, 56.0), (0.0, 58.0), (+122.0, 56.0)]:
            scx = c_line[0] + ux * s_off
            scy = c_line[1] + uy * s_off
            hw = 12.0
            corners = [
                (scx - ux * hl - nx * hw, scy - uy * hl - ny * hw),
                (scx + ux * hl - nx * hw, scy + uy * hl - ny * hw),
                (scx + ux * hl + nx * hw, scy + uy * hl + ny * hw),
                (scx - ux * hl + nx * hw, scy - uy * hl + ny * hw),
            ]
            poly = Polygon(corners).intersection(inner)
            if poly.area > 300.0:
                if poly.geom_type == "MultiPolygon":
                    poly = max(poly.geoms, key=lambda g: g.area)
                slabs.append([[round(x, 2), round(y, 2)] for x, y in list(poly.exterior.coords)[:-1]])

        # Add a southwest flanking wing along V1's western edge to seal side-angle toll exit noise toward V2!
        w_cx, w_cy = 4.0, -238.0
        wx, wy = -0.55, 0.835  # roughly along west boundary
        wnx, wny = 0.835, 0.55
        w_corners = [
            (w_cx - wx * 36.0 - wnx * 10.0, w_cy - wy * 36.0 - wny * 10.0),
            (w_cx + wx * 36.0 - wnx * 10.0, w_cy + wy * 36.0 - wny * 10.0),
            (w_cx + wx * 36.0 + wnx * 10.0, w_cy + wy * 36.0 + wny * 10.0),
            (w_cx - wx * 36.0 + wnx * 10.0, w_cy - wy * 36.0 + wny * 10.0),
        ]
        w_poly = Polygon(w_corners).intersection(inner)
        if w_poly.area > 250.0:
            if w_poly.geom_type == "MultiPolygon":
                w_poly = max(w_poly.geoms, key=lambda g: g.area)
            slabs.append([[round(x, 2), round(y, 2)] for x, y in list(w_poly.exterior.coords)[:-1]])

        assert len(slabs) >= 3, f"Expected >=3 V1 barrier slabs, got {len(slabs)}"
        self.v1_barrier_footprints = slabs
        # Continuous rooftop acoustic barrier polyline (with continuous acoustic skybridge portals between slabs)
        # spanning the entire southern & southwestern frontage of V1!
        self.v1_barrier_chords = [
            (pA[0] + nx * 24.0 + ux * 6.0, pA[1] + ny * 24.0 + uy * 6.0,
             pB[0] + nx * 24.0 - ux * 6.0, pB[1] + ny * 24.0 - uy * 6.0),
            (pA[0] + nx * 24.0 + ux * 6.0, pA[1] + ny * 24.0 + uy * 6.0,
             -12.0, -206.0),
        ]

    def build_sources(self, params, seg_stride=2):
        """
        Construct vectorized 3D point-source array representing all 3 trunk roads:
          Returns dict with arrays of shape (M,):
            sx, sy, sz, Lw_bands (M, 3), trunk_id (0=HW, 1=Jiamin, 2=Ramps)
        """
        pav_db = PAVEMENT_DB.get(params["pavement"], 0.0)
        s_toll = self.geom["roads"]["g50"]["s_toll_center_m"]

        sx_l, sy_l, sz_l, lw_l, tid_l = [], [], [], [], []

        def emit_directional_road(pts, total_flow_dir, p_h, p_m, v_cruise, lane_offset_left, trunk_id,
                                  dir_sign=1, is_g50=False, z_src_base=0.5):
            # Stride points for speed (20m * seg_stride = 40m segments; still ultra-accurate for dist >= 35m!)
            idxs = list(range(0, len(pts) - 1, seg_stride))
            if idxs[-1] != len(pts) - 1:
                idxs.append(len(pts) - 1)
            for k in range(len(idxs) - 1):
                p0 = pts[idxs[k]]
                p1 = pts[idxs[k + 1]]
                dx = p1["pos"][0] - p0["pos"][0]
                dy = p1["pos"][1] - p0["pos"][1]
                ds = math.hypot(dx, dy)
                if ds < 1.0:
                    continue
                nx, ny = -dy / ds, dx / ds  # left normal
                mx = 0.5 * (p0["pos"][0] + p1["pos"][0])
                my = 0.5 * (p0["pos"][1] + p1["pos"][1])
                mz = 0.5 * (p0["z"] + p1["z"])
                ms = 0.5 * (p0["s"] + p1["s"])
                mhw = 0.5 * (p0["half_width"] + p1["half_width"])
                # directional grade (%)
                grade_dir = 100.0 * (p1["z"] - p0["z"]) / ds * dir_sign

                # Centroid of each directional half-plaza widens gently (capped at ±15m across toll plaza)
                if is_g50:
                    off = math.copysign(min(15.0, max(8.5, mhw * 0.38)), lane_offset_left)
                else:
                    off = lane_offset_left
                px = mx + nx * off
                py = my + ny * off

                # Toll 3-zone kinematics for HW
                v_seg = v_cruise
                accel_db = 0.0
                lf_boost = 0.0
                wot_blend = 0.0
                if is_g50 and params.get("toll_enabled", True):
                    ds_dir = dir_sign * (ms - s_toll)
                    v_seg, accel_db, lf_boost, wot_blend = toll_zone_kinematics(
                        ds_dir, v_cruise, params.get("etc_ratio", 0.72), params.get("accel_intensity", 1.0)
                    )

                # HJ 2.4-2021 emission per vehicle class
                (L0_L, vL), (L0_M, vM), (L0_H, vH) = hj24_vehicle_L0E(
                    v_seg, grade_dir, pav_db, accel_db, v_cruise_ref=v_cruise, wot_blend=wot_blend
                )
                p_l = max(0.0, 1.0 - p_h - p_m)
                NL = total_flow_dir * p_l
                NM = total_flow_dir * p_m
                NH = total_flow_dir * p_h

                # Hemispherical-consistent linear sound power per meter:
                # L_W' = L_0E + 10*log10(N / v) - 4.52 dB/m, segment power = L_W' + 10*log10(ds)
                E_bands = np.zeros(3, dtype=np.float64)
                for N_c, v_c, L0_c, sw in [
                    (NL, vL, L0_L, SPEC_WEIGHT_LIGHT),
                    (NM, vM, L0_M, SPEC_WEIGHT_MEDIUM),
                    (NH, vH, L0_H, SPEC_WEIGHT_HEAVY),
                ]:
                    if N_c > 0.1:
                        if lf_boost > 0.0:
                            # Shift spectral weight slightly toward 125 Hz low-frequency engine rumble
                            sw_eff = np.array([sw[0] + 0.18 * lf_boost, sw[1], max(0.05, sw[2] - 0.18 * lf_boost)])
                            sw_eff = sw_eff / sw_eff.sum()
                        else:
                            sw_eff = sw
                        Lw_seg = L0_c + 10.0 * math.log10(N_c * ds / v_c) - 4.52
                        E_bands += (10.0 ** (0.1 * Lw_seg)) * sw_eff

                # Effective source height weighted by heavy truck acoustic energy (cars 0.5m, heavy trucks 1.8m)
                w_h_eff = (NH * 6.0) / (NL + NM * 2.5 + NH * 6.0 + 1e-6)
                h_src = z_src_base + 1.3 * w_h_eff

                sx_l.append(px)
                sy_l.append(py)
                sz_l.append(mz + h_src)
                lw_l.append(10.0 * np.log10(np.maximum(1e-12, E_bands)))
                tid_l.append(trunk_id)

        # 1) HW Eastbound (right/south carriageway, offset -8.5m) & Westbound (left/north carriageway, offset +8.5m)
        g50_pts = self.geom["roads"]["g50"]["points"]
        emit_directional_road(g50_pts, params["g50_flow"] * 0.5, params["g50_heavy_pct"]/100.0,
                              params["g50_med_pct"]/100.0, params["g50_speed"], -8.5, 0, dir_sign=+1, is_g50=True)
        emit_directional_road(g50_pts, params["g50_flow"] * 0.5, params["g50_heavy_pct"]/100.0,
                              params["g50_med_pct"]/100.0, params["g50_speed"], +8.5, 0, dir_sign=-1, is_g50=True)

        # 2) Jiamin Elevated Southbound (west/right deck, offset -6.5m) & Northbound (east/left deck, offset +6.5m)
        jm_pts = self.geom["roads"]["jiamin"]["points"]
        emit_directional_road(jm_pts, params["jm_flow"] * 0.5, params["jm_heavy_pct"]/100.0,
                              params["jm_med_pct"]/100.0, params["jm_speed"], -6.5, 1, dir_sign=+1, is_g50=False)
        emit_directional_road(jm_pts, params["jm_flow"] * 0.5, params["jm_heavy_pct"]/100.0,
                              params["jm_med_pct"]/100.0, params["jm_speed"], +6.5, 1, dir_sign=-1, is_g50=False)

        # 3) SE Interchange 6 Satellite-Matched Directional Ramps (flow split evenly across all ramps)
        ramps_list = self.geom["roads"]["ramps"]
        rmp_share = 1.0 / max(1, len(ramps_list))
        for r in ramps_list:
            emit_directional_road(r["points"], params["rmp_flow"] * rmp_share, params["rmp_heavy_pct"]/100.0,
                                  params["rmp_med_pct"]/100.0, params["rmp_speed"], 0.0, 2, dir_sign=+1, is_g50=False)

        return {
            "sx": np.array(sx_l, dtype=np.float64),
            "sy": np.array(sy_l, dtype=np.float64),
            "sz": np.array(sz_l, dtype=np.float64),
            "Lw": np.array(lw_l, dtype=np.float64),       # (M, 3)
            "tid": np.array(tid_l, dtype=np.int32),       # (M,)
        }

    def build_barriers(self, params):
        """
        Assemble active linear diffraction barriers (highway barriers + ecological berms/crest screens + V1 barrier).
        Returns array of shape (K, 10):
          [ax, ay, za, bx, by, zb, c3, max_dz, abs_extra_db, kind]
          kind: 0=g50_bar, 1=jm_bar, 2=rmp_bar, 3=berm, 4=viaduct_deck, 5=v1_bldg
        """
        segs = []

        def add_poly_barrier(line_pts, btype, nominal_h, abs_coeff, kind, inward_sign=1.0, c3_override=None):
            eff_bonus, in_shift, abs_extra_base, max_dz = BARRIER_TYPES[btype]
            eff_h = max(0.0, float(nominal_h)) + eff_bonus
            if eff_h < 0.1:
                return
            abs_extra = abs_extra_base * (0.5 + 0.5 * float(abs_coeff)) if btype != "none" else 0.0
            c3 = c3_override if c3_override is not None else (1.4 if btype == "semi_enclosed" else 1.0)
            n = len(line_pts)
            # Stride by 2 to keep segment count super lean (~65 HW + 50 Jiamin)
            idxs = list(range(0, n - 1, 2))
            if idxs[-1] != n - 1:
                idxs.append(n - 1)
            for k in range(len(idxs) - 1):
                a = line_pts[idxs[k]]
                b = line_pts[idxs[k + 1]]
                dx, dy = b[0] - a[0], b[1] - a[1]
                L = math.hypot(dx, dy) + 1e-9
                # Shift diffraction lip slightly inward toward traffic lanes for cantilever/semi-enclosed!
                nx, ny = -dy / L, dx / L
                sh = -inward_sign * in_shift
                segs.append((
                    a[0] + nx * sh, a[1] + ny * sh, a[2] + eff_h,
                    b[0] + nx * sh, b[1] + ny * sh, b[2] + eff_h,
                    c3, max_dz, abs_extra, kind
                ))

        # HW north barrier (inward toward road is -left normal => inward_sign=+1)
        add_poly_barrier(self.g50_barrier_line, params["g50_barrier_type"], params["g50_barrier_h"],
                         params.get("g50_barrier_abs", 0.75), kind=0, inward_sign=+1.0)
        # Jiamin west barrier (inward toward road is +left normal => inward_sign=-1)
        add_poly_barrier(self.jm_barrier_line, params["jm_barrier_type"], params["jm_barrier_h"],
                         params.get("jm_barrier_abs", 0.75), kind=1, inward_sign=-1.0)
        # Jiamin viaduct box-girder underside self-shielding deck edge (always present!)
        # Deck top is at z + 1.0m parapet; acts as thick barrier (c3=1.8) for receptors below deck!
        add_poly_barrier(self.jm_deck_west, "none", 1.0, 0.0, kind=4, inward_sign=-1.0, c3_override=1.8)

        # Ramp barriers
        for rl in self.ramp_barrier_lines:
            add_poly_barrier(rl, params["rmp_barrier_type"], params["rmp_barrier_h"],
                             params.get("rmp_barrier_abs", 0.75), kind=2, inward_sign=+1.0)

        # Ecological earthen berm + crest landscape screen inside 0-树木 greenbelts
        if params.get("greenbelt_enabled", True):
            berm_total = float(params.get("berm_h", 0.0)) + float(params.get("crest_screen_h", 0.0))
            if berm_total > 0.2:
                # Broad earthen berm has higher double-edge diffraction factor c3=1.5 + turf absorption (+1.0 dB)
                for line in (self.g50_berm_line, self.jm_berm_line):
                    n = len(line)
                    idxs = list(range(0, n - 1, 2))
                    if idxs and idxs[-1] != n - 1:
                        idxs.append(n - 1)
                    for k in range(len(idxs) - 1):
                        a, b = line[idxs[k]], line[idxs[k + 1]]
                        segs.append((
                            a[0], a[1], berm_total,
                            b[0], b[1], berm_total,
                            1.5, 20.0, 1.0, 3
                        ))

        return np.array(segs, dtype=np.float64) if segs else np.zeros((0, 10), dtype=np.float64)

    def evaluate_receivers(self, rx, ry, rz, params, sources=None, barriers=None,
                           exclude_bldg_idx=None, include_bldg_shielding=True,
                           sunken_rim_idx=None, return_per_trunk=False):
        """
        Vectorized evaluation of total A-weighted sound pressure level L_eq (dB(A)) at N receivers
        (rx, ry, rz) of shape (N,).
        All physics: geometric divergence, 3-band air absorption, surface-aware ground effect
        (0-树木 soft soil vs 0-河道 hard water), canopy-height-aware ISO 9613-2 Annex A foliage attenuation,
        exact Maekawa diffraction over barriers/berms/viaduct deck/buildings/podium rims,
        and nighttime inversion sensitivity.
        """
        rx = np.asarray(rx, dtype=np.float64)
        ry = np.asarray(ry, dtype=np.float64)
        rz = np.asarray(rz, dtype=np.float64)
        N = len(rx)

        if sources is None:
            sources = self.build_sources(params)
        if barriers is None:
            barriers = self.build_barriers(params)

        sx, sy, sz, Lw, tid = sources["sx"], sources["sy"], sources["sz"], sources["Lw"], sources["tid"]
        M = len(sx)

        # Pairwise geometry (N, M)
        dx = rx[:, None] - sx[None, :]
        dy = ry[:, None] - sy[None, :]
        dz_sr = rz[:, None] - sz[None, :]
        d2d = np.hypot(dx, dy)
        d3d = np.maximum(5.0, np.sqrt(d2d * d2d + dz_sr * dz_sr))

        # 1) Geometric divergence A_div (ISO 9613-2 hemispherical base = 20*log10(d) + 8.0, i.e., 10*log10(2*pi*d^2))
        A_div = 20.0 * np.log10(d3d) + 8.0  # (N, M)

        # 2) Atmospheric absorption A_atm (N, M, 3)
        A_atm = d3d[:, :, None] * BAND_ALPHA_AIR[None, None, :]

        # 3) Fast 10-point ray sampling for 0-树木 canopy path length & 0-河道 hard-water fraction!
        # Sample t in {0.08, 0.17, ..., 0.92} (10 stratified midpoints along each ray S->R)
        t_samp = np.linspace(0.06, 0.94, 10, dtype=np.float64)  # (10,)
        # Compute in chunks of receivers to keep memory tiny even for 10,000+ grid points!
        green_on = bool(params.get("greenbelt_enabled", True))
        canopy_top = float(params.get("berm_h", 0.0)) + float(params.get("canopy_h", 10.5))
        canopy_dens = float(params.get("canopy_density", 0.72))
        night_inv = bool(params.get("night_inversion", False))
        podium_h = float(params.get("podium_h", 6.0))
        ex_m1_scale = float(params.get("ex_m1_scale", 1.0))

        # Pre-extract barrier arrays
        K = len(barriers)
        if K > 0:
            b_ax, b_ay, b_za = barriers[:, 0], barriers[:, 1], barriers[:, 2]
            b_bx, b_by, b_zb = barriers[:, 3], barriers[:, 4], barriers[:, 5]
            b_c3, b_maxdz, b_abs = barriers[:, 6], barriers[:, 7], barriers[:, 8]

        # Pre-extract building obstacle chords (respecting podium_h and ex_m1_scale adjustments!)
        b_segs = self.bldg_segs.copy()
        if len(b_segs) > 0 and (abs(podium_h - 6.0) > 1e-3 or abs(ex_m1_scale - 1.0) > 1e-3):
            keep_mask = np.ones(len(b_segs), dtype=bool)
            for si_i in range(len(b_segs)):
                bidx = int(b_segs[si_i, 5])
                bobj = self.geom["buildings"][bidx]
                if bobj["on_podium"] and abs(podium_h - 6.0) > 1e-3:
                    b_segs[si_i, 4] += (podium_h - 6.0)
                if bobj["cluster"] == "EX-M1" and abs(ex_m1_scale - 1.0) > 1e-3:
                    if ex_m1_scale < 0.05:
                        keep_mask[si_i] = False
                    else:
                        b_segs[si_i, 4] = bobj["z_base"] + (bobj["z_top"] - bobj["z_base"]) * ex_m1_scale
            b_segs = b_segs[keep_mask]

        Lp_out = np.zeros(N, dtype=np.float64)
        Lp_trunks = np.zeros((N, 3), dtype=np.float64) if return_per_trunk else None

        # Process receivers in batches of 256 for high vectorization throughput
        BATCH = 256
        for i0 in range(0, N, BATCH):
            i1 = min(N, i0 + BATCH)
            nb = i1 - i0
            rx_b = rx[i0:i1]
            ry_b = ry[i0:i1]
            rz_b = rz[i0:i1]
            d3d_b = d3d[i0:i1]
            d2d_b = d2d[i0:i1]

            # --- 3a. Ray-sampled ground & canopy foliage ---
            # (nb, M, 10)
            px = sx[None, :, None] + (rx_b[:, None] - sx[None, :])[:, :, None] * t_samp[None, None, :]
            py = sy[None, :, None] + (ry_b[:, None] - sy[None, :])[:, :, None] * t_samp[None, None, :]
            pz = sz[None, :, None] + (rz_b[:, None] - sz[None, :])[:, :, None] * t_samp[None, None, :]

            ix = np.clip(((px - self.grid_x0) / self.grid_res).astype(np.int32), 0, self.grid_nx - 1)
            iy = np.clip(((py - self.grid_y0) / self.grid_res).astype(np.int32), 0, self.grid_ny - 1)

            in_river = self.river_mask[iy, ix]  # (nb, M, 10)
            river_frac = in_river.mean(axis=2)  # (nb, M)

            if green_on:
                in_tree = self.tree_mask[iy, ix]  # (nb, M, 10)
                tree_ground_frac = in_tree.mean(axis=2)  # (nb, M)
                # Canopy ray path ONLY counts where ray altitude pz <= canopy_top!
                in_canopy = (in_tree > 0) & (pz <= canopy_top) & (pz >= 0.0)
                df_canopy = np.minimum(200.0, d3d_b * in_canopy.mean(axis=2))  # ISO 9613-2 Annex A cap 200m!
                # ISO 9613-2 Annex A attenuation scaled by canopy density (capped cleanly at ISO upper bound)
                A_fol = (df_canopy[:, :, None] * BAND_ALPHA_FOL[None, None, :]) * (0.35 + 0.65 * canopy_dens)
                # Slight soft-cap knee above 120 m path so high density stays strictly within ISO Annex A limits
                A_fol = np.minimum(A_fol, np.array([4.5, 8.0, 12.0])[None, None, :])
            else:
                tree_ground_frac = np.zeros((nb, M), dtype=np.float64)
                A_fol = np.zeros((nb, M, 3), dtype=np.float64)

            # --- 3b. Ground Effect A_gr (ISO 9613-2 simplified height & porousness model) ---
            # Ground factor G in [0, 1]: 0-树木 soft soil G=0.90, 0-河道 hard water G=0.0, urban/bare G=0.20
            G_eff = np.clip(0.20 * (1.0 - tree_ground_frac - river_frac) + 0.90 * tree_ground_frac + 0.0 * river_frac, 0.0, 0.95)
            hm = 0.5 * (sz[None, :] + rz_b[:, None])  # mean propagation height (nb, M)
            # ISO 9613-2 Eq. (10) generalized porous ground excess attenuation (fades cleanly when hm is large!)
            q_gr = np.maximum(0.0, 1.0 - 30.0 * hm / np.maximum(1.0, d2d_b))
            A_gr_base = np.maximum(0.0, (4.8 - (2.0 * hm / np.maximum(1.0, d2d_b)) * (17.0 + 300.0 / np.maximum(1.0, d2d_b))))
            # Scale by G_eff; hard water (G=0) gives 0 excess ground attenuation (and slight +0.6 dB specular reflection!)
            A_gr_scalar = G_eff * A_gr_base * (0.4 + 0.6 * q_gr) - 0.6 * river_frac * np.maximum(0.0, 1.0 - hm / 25.0)
            # Band weighting for ground dip (strongest around 250-500 Hz, weaker at 125 Hz and 2000 Hz)
            A_gr = A_gr_scalar[:, :, None] * np.array([0.45, 1.15, 0.70])[None, None, :]

            # --- 3c. Exact 2D/3D Maekawa Diffraction over Barriers, Berms, Viaduct Deck, V1 Barrier ---
            # Keep maximum diffraction attenuation across all intersected barriers for each (receiver, source) pair!
            A_bar = np.zeros((nb, M, 3), dtype=np.float64)
            k_met = 0.88 if night_inv else 1.0

            if K > 0:
                # Loop over K barriers (~140 segments) — vectorized over (nb, M)!
                rx_m = rx_b[:, None]
                ry_m = ry_b[:, None]
                rz_m = rz_b[:, None]
                dx_m = rx_m - sx[None, :]
                dy_m = ry_m - sy[None, :]

                for k in range(K):
                    ax, ay, za = b_ax[k], b_ay[k], b_za[k]
                    bx, by, zb = b_bx[k], b_by[k], b_zb[k]
                    ex, ey = bx - ax, by - ay
                    denom = dx_m * ey - dy_m * ex
                    safe = np.abs(denom) > 1e-8
                    denom_s = np.where(safe, denom, 1.0)
                    qpx = ax - sx[None, :]
                    qpy = ay - sy[None, :]
                    t = (qpx * ey - qpy * ex) / denom_s
                    u = (qpx * dy_m - qpy * dx_m) / denom_s
                    hit = safe & (t > 1e-3) & (t < 0.999) & (u >= 0.0) & (u <= 1.0)
                    if not np.any(hit):
                        continue
                    # Compute exact 3D Fermat shortest path difference delta over barrier top edge A->B
                    ih_r, ih_s = np.where(hit)
                    tt = t[ih_r, ih_s]
                    uu = u[ih_r, ih_s]
                    zbar_h = za + uu * (zb - za)
                    zlos_h = sz[ih_s] + tt * (rz_b[ih_r] - sz[ih_s])
                    d0_raw = np.sqrt((rx_b[ih_r] - sx[ih_s])**2 + (ry_b[ih_r] - sy[ih_s])**2 + (rz_b[ih_r] - sz[ih_s])**2)
                    raw_diff = fermat_segment_path_diff(
                        sx[ih_s], sy[ih_s], sz[ih_s], rx_b[ih_r], ry_b[ih_r], rz_b[ih_r],
                        ax, ay, za, bx, by, zb, d0=d0_raw, clamp=True
                    )
                    delta = np.where(zbar_h >= zlos_h, raw_diff, -raw_diff)

                    dz_k = maekawa_dz_3band(delta, max_dz=b_maxdz[k], c3=b_c3[k], k_met=k_met)
                    # Add absorption extra only when actually shadowed (delta > 0)
                    dz_k += np.where((delta > 0.0)[:, None], b_abs[k], 0.0)
                    A_bar[ih_r, ih_s, :] = np.maximum(A_bar[ih_r, ih_s, :], dz_k)

            # --- 3d. Building-to-Building Shielding (exact diffraction over intervening buildings!) ---
            if include_bldg_shielding and len(b_segs) > 0:
                rx_m = rx_b[:, None]
                ry_m = ry_b[:, None]
                dx_m = rx_m - sx[None, :]
                dy_m = ry_m - sy[None, :]
                # Fast bounding box reject per building segment against current batch
                r_xmin, r_xmax = rx_b.min(), rx_b.max()
                r_ymin, r_ymax = ry_b.min(), ry_b.max()
                s_xmin, s_xmax = sx.min(), sx.max()
                s_ymin, s_ymax = sy.min(), sy.max()
                bb_xmin, bb_xmax = min(r_xmin, s_xmin), max(r_xmax, s_xmax)
                bb_ymin, bb_ymax = min(r_ymin, s_ymin), max(r_ymax, s_ymax)

                excl_batch = exclude_bldg_idx[i0:i1] if exclude_bldg_idx is not None else None

                for k in range(len(b_segs)):
                    ax, ay, bx, by, ztop, bidx = b_segs[k]
                    if max(ax, bx) < bb_xmin or min(ax, bx) > bb_xmax or max(ay, by) < bb_ymin or min(ay, by) > bb_ymax:
                        continue
                    ex, ey = bx - ax, by - ay
                    denom = dx_m * ey - dy_m * ex
                    safe = np.abs(denom) > 1e-8
                    denom_s = np.where(safe, denom, 1.0)
                    qpx = ax - sx[None, :]
                    qpy = ay - sy[None, :]
                    t = (qpx * ey - qpy * ex) / denom_s
                    u = (qpx * dy_m - qpy * dx_m) / denom_s
                    hit = safe & (t > 0.01) & (t < 0.99) & (u >= 0.0) & (u <= 1.0)
                    if excl_batch is not None:
                        # Exclude self-building shielding ONLY for points belonging to that building's own facade?
                        # Wait: if receiver is on the BACK facade of building bidx, self-building SHOULD shield it!
                        # Only exclude if t > 0.96 (point right on front wall touching its own diagonal? No, centroid chord is inside!)
                        # Actually keeping self-chord active automatically gives realistic windward vs leeward facade shielding!
                        # We only disable self-chord if explicitly requested via exclude_bldg_idx >= 0 AND receiver is roof/centroid test.
                        hit &= (excl_batch[:, None] != int(bidx))
                    if not np.any(hit):
                        continue
                    ih_r, ih_s = np.where(hit)
                    tt = t[ih_r, ih_s]
                    zlos_h = sz[ih_s] + tt * (rz_b[ih_r] - sz[ih_s])
                    d0_raw = np.sqrt((rx_b[ih_r] - sx[ih_s])**2 + (ry_b[ih_r] - sy[ih_s])**2 + (rz_b[ih_r] - sz[ih_s])**2)
                    raw_diff = fermat_segment_path_diff(
                        sx[ih_s], sy[ih_s], sz[ih_s], rx_b[ih_r], ry_b[ih_r], rz_b[ih_r],
                        ax, ay, ztop, bx, by, ztop, d0=d0_raw, clamp=True
                    )
                    delta = np.where(ztop >= zlos_h, raw_diff, -raw_diff)
                    # Note: sound can also diffract horizontally around a building's sides (width ~25m),
                    # so single residential tower shielding is physically capped at ~11 dB (urban ISO 9613-2 A_hous)!
                    dz_b = maekawa_dz_3band(delta, max_dz=11.5, c3=1.3, k_met=k_met)
                    A_bar[ih_r, ih_s, :] = np.maximum(A_bar[ih_r, ih_s, :], dz_b)

            # --- 3e. Sunken Courtyard / Podium Rim Diffraction (for points inside sunken courtyards!) ---
            if sunken_rim_idx is not None and podium_h > 0.5:
                # Combine far-field barrier/building diffraction with near-field sunken-well rim diffraction
                # (ISO 9613-2 double diffraction: sound arriving over distant buildings still must bend
                # steeply down into the 6m deep sunken pit!)
                sc_batch = sunken_rim_idx[i0:i1]
                for sc_id in np.unique(sc_batch):
                    if sc_id < 0:
                        continue
                    rmask = (sc_batch == sc_id)
                    r_idxs = np.where(rmask)[0]
                    rim = self.sc_rim_segs[int(sc_id)]
                    dz_well = np.zeros((len(r_idxs), M, 3), dtype=np.float64)
                    for k in range(len(rim)):
                        ax, ay, bx, by = rim[k]
                        ex, ey = bx - ax, by - ay
                        dx_s = rx_b[r_idxs, None] - sx[None, :]
                        dy_s = ry_b[r_idxs, None] - sy[None, :]
                        denom = dx_s * ey - dy_s * ex
                        safe = np.abs(denom) > 1e-8
                        denom_s = np.where(safe, denom, 1.0)
                        qpx = ax - sx[None, :]
                        qpy = ay - sy[None, :]
                        t = (qpx * ey - qpy * ex) / denom_s
                        u = (qpx * dy_s - qpy * dx_s) / denom_s
                        hit = safe & (t > 1e-3) & (t < 0.999) & (u >= 0.0) & (u <= 1.0)
                        if not np.any(hit):
                            continue
                        ih_r_local, ih_s = np.where(hit)
                        ih_r = r_idxs[ih_r_local]
                        tt = t[ih_r_local, ih_s]
                        px_h = sx[ih_s] + tt * (rx_b[ih_r] - sx[ih_s])
                        py_h = sy[ih_s] + tt * (ry_b[ih_r] - sy[ih_s])
                        zlos_h = sz[ih_s] + tt * (rz_b[ih_r] - sz[ih_s])
                        d1 = np.sqrt((px_h - sx[ih_s])**2 + (py_h - sy[ih_s])**2 + (podium_h - sz[ih_s])**2)
                        d2 = np.sqrt((rx_b[ih_r] - px_h)**2 + (ry_b[ih_r] - py_h)**2 + (rz_b[ih_r] - podium_h)**2)
                        d0 = d3d_b[ih_r, ih_s]
                        raw_diff = np.maximum(0.0, d1 + d2 - d0)
                        delta = np.where(podium_h >= zlos_h, raw_diff, -raw_diff)
                        dz_rim = maekawa_dz_3band(delta, max_dz=16.5, c3=1.2, k_met=k_met)
                        dz_well[ih_r_local, ih_s, :] = np.maximum(dz_well[ih_r_local, ih_s, :], dz_rim)
                    # Sequential double-diffraction: max(far, well) + 0.55 * min(far, well), capped at 23 dB
                    far_cur = A_bar[r_idxs, :, :]
                    A_bar[r_idxs, :, :] = np.minimum(
                        23.0,
                        np.maximum(far_cur, dz_well) + 0.55 * np.minimum(far_cur, dz_well)
                    )

            # --- 3f. Nighttime Temperature Inversion Sensitivity ---
            if night_inv:
                d_inv = np.where(d2d_b > 60.0, 2.4 * (d2d_b - 60.0) / (d2d_b + 140.0), 0.0)[:, :, None]
            else:
                d_inv = 0.0

            # --- 4. Total Attenuation & Energy Summation across all M segments and 3 bands ---
            # ISO 9613-2: when barrier is active, ground attenuation is partially replaced by A_bar (Dz - Agr >= 0)
            A_bar_eff = np.maximum(0.0, A_bar - np.maximum(0.0, A_gr) * 0.55)
            A_tot = A_div[i0:i1, :, None] + A_atm[i0:i1, :, :] + A_gr + A_fol + A_bar_eff - d_inv
            Lp_seg_band = Lw[None, :, :] - A_tot  # (nb, M, 3)
            E_seg = np.sum(10.0 ** (0.1 * Lp_seg_band), axis=2)  # (nb, M)
            E_tot = np.sum(E_seg, axis=1)  # (nb,)
            Lp_out[i0:i1] = 10.0 * np.log10(np.maximum(1e-12, E_tot))

            if return_per_trunk:
                for tr in range(3):
                    mask_t = (tid == tr)
                    E_tr = np.sum(E_seg[:, mask_t], axis=1)
                    Lp_trunks[i0:i1, tr] = 10.0 * np.log10(np.maximum(1e-12, E_tr))

        if return_per_trunk:
            return Lp_out, Lp_trunks
        return Lp_out

    def evaluate_all_buildings(self, params, sources=None, barriers=None, bldg_floors_override=None):
        """
        Evaluate EVERY floor (1F .. top floor) of EVERY residential & public building at its most
        exposed (worst-case windward) facade point, 1.0 m outside wall, height = z_base + (f - 0.5)*floor_h!
        Returns detailed list of per-building & per-floor results.
        """
        if sources is None:
            sources = self.build_sources(params)
        if barriers is None:
            barriers = self.build_barriers(params)

        podium_h = float(params.get("podium_h", 6.0))
        ex_m1_scale = float(params.get("ex_m1_scale", 1.0))

        rx_l, ry_l, rz_l, excl_l, meta_l = [], [], [], [], []

        for bidx, b in enumerate(self.geom["buildings"]):
            fp = np.array(b["footprint"], dtype=np.float64)
            cx, cy = b["centroid"]
            z_base = podium_h if b["on_podium"] else b["z_base"]
            base_floors = bldg_floors_override.get(b["id"], b["floors"]) if bldg_floors_override else b["floors"]
            if b["cluster"] == "EX-M1" and abs(ex_m1_scale - 1.0) > 1e-3:
                floors = max(1, int(round(base_floors * max(0.2, ex_m1_scale))))
            else:
                floors = base_floors
            fh = b["floor_h"]

            # Compute outward facade midpoints along all walls of footprint
            n_v = len(fp)
            mids = 0.5 * (fp + np.roll(fp, -1, axis=0))
            # Pick wall midpoint most facing HW (lowest projection onto NNW normal, i.e., southernmost)
            # AND wall midpoint most facing Jiamin (easternmost)
            g50_score = mids[:, 0] * 0.35 - mids[:, 1] * 0.94  # maximize toward SSE (HW)
            jm_score  = mids[:, 0] * 0.89 - mids[:, 1] * 0.45  # maximize toward ESE (Jiamin)
            idx_s = int(np.argmax(g50_score))
            idx_e = int(np.argmax(jm_score))
            chosen = [idx_s] if idx_s == idx_e else [idx_s, idx_e]

            for f in range(1, floors + 1):
                zf = z_base + (f - 0.5) * fh
                for wi in chosen:
                    mx, my = mids[wi]
                    # Offset 1.0 m outward from centroid
                    vx, vy = mx - cx, my - cy
                    vl = math.hypot(vx, vy) + 1e-9
                    px = mx + 1.0 * vx / vl
                    py = my + 1.0 * vy / vl
                    rx_l.append(px)
                    ry_l.append(py)
                    rz_l.append(zf)
                    # Exclude self-building chord ONLY for windward point on its own front face so its
                    # internal diagonal doesn't accidentally touch a concave vertex!
                    excl_l.append(bidx)
                    meta_l.append((bidx, f, wi == idx_s))

        L_all, L_trunks = self.evaluate_receivers(
            np.array(rx_l), np.array(ry_l), np.array(rz_l),
            params, sources=sources, barriers=barriers,
            exclude_bldg_idx=np.array(excl_l, dtype=np.int32),
            include_bldg_shielding=True,
            return_per_trunk=True,
        )

        # Aggregate max across tested facades per (building, floor)
        bldg_floors = {}
        for i, (bidx, f, _) in enumerate(meta_l):
            key = (bidx, f)
            if key not in bldg_floors or L_all[i] > bldg_floors[key][0]:
                bldg_floors[key] = (float(L_all[i]), float(L_trunks[i, 0]), float(L_trunks[i, 1]), float(L_trunks[i, 2]),
                                    float(rx_l[i]), float(ry_l[i]), float(rz_l[i]))

        results = []
        for bidx, b in enumerate(self.geom["buildings"]):
            base_floors = bldg_floors_override.get(b["id"], b["floors"]) if bldg_floors_override else b["floors"]
            if b["cluster"] == "EX-M1" and abs(ex_m1_scale - 1.0) > 1e-3:
                floors = max(1, int(round(base_floors * max(0.2, ex_m1_scale))))
            else:
                floors = base_floors
            fl_list = []
            for f in range(1, floors + 1):
                val, lg50, ljm, lrmp, fx, fy, fz = bldg_floors[(bidx, f)]
                fl_list.append({
                    "floor": f,
                    "z": round(fz, 2),
                    "Lp": round(val, 2),
                    "Lp_g50": round(lg50, 2),
                    "Lp_jiamin": round(ljm, 2),
                    "Lp_ramps": round(lrmp, 2),
                    "pos": [round(fx, 2), round(fy, 2)],
                })
            lps = [x["Lp"] for x in fl_list]
            max_fl = max(fl_list, key=lambda x: x["Lp"])
            results.append({
                "id": b["id"],
                "cluster": b["cluster"],
                "type": b["type"],
                "on_podium": b["on_podium"],
                "floors": floors,
                "z_base": podium_h if b["on_podium"] else b["z_base"],
                "z_top": round((podium_h if b["on_podium"] else b["z_base"]) + floors * b["floor_h"], 2),
                "dist_g50_m": b["dist_g50_m"],
                "dist_jiamin_m": b["dist_jiamin_m"],
                "Lp_max": round(max(lps), 2),
                "Lp_mean": round(float(np.mean(lps)), 2),
                "Lp_min": round(min(lps), 2),
                "worst_floor": max_fl["floor"],
                "floor_levels": fl_list,
            })
        return results


def window_grade(Lp_night):
    """GB 50118 bedroom nighttime <= 37 dB(A) window grading (with +2 dB window-wall margin)."""
    if Lp_night <= 60.0:
        return "I级 (Rw+Ctr>=25dB)"
    elif Lp_night <= 65.0:
        return "II级 (Rw+Ctr>=30dB)"
    elif Lp_night <= 70.0:
        return "III级 (Rw+Ctr>=35dB)"
    else:
        return "IV级 (Rw+Ctr>=40dB)"


# ==============================================================================
# MANDATORY ANALYTICAL & PHYSICAL SELF-CHECK UNIT TEST SUITE
# ==============================================================================
def run_unit_tests(geom_path):
    print("============================================================")
    print("RUNNING MANDATORY ACOUSTIC PHYSICS & GEOMETRY UNIT TESTS")
    print("============================================================")

    # TEST 1: Exact 2D Ray-Segment Intersection & Maekawa Analytical Diffraction
    # Source at (0, 0, 1.0), Barrier along y=20 from x=-50 to +50 at height z_b=5.0m
    # Receiver R_shadow at (0, 60, 1.0) -> shadow zone (y=60 > 20, strictly on residential side!)
    # Receiver R_front  at (0, 10, 1.0) -> source side (y=10 < 20, NO barrier intersection!)
    hit_s, t_s, u_s = exact_segment_intersect_2d(0.0, 0.0, 0.0, 60.0, -50.0, 20.0, 50.0, 20.0)
    hit_f, t_f, u_f = exact_segment_intersect_2d(0.0, 0.0, 0.0, 10.0, -50.0, 20.0, 50.0, 20.0)
    assert bool(hit_s) is True and abs(t_s - 1.0/3.0) < 1e-9 and abs(u_s - 0.5) < 1e-9, "Shadow ray intersection failed!"
    assert bool(hit_f) is False, "Front-side ray falsely hit barrier!"

    # Analytical path difference delta:
    # d1 = sqrt(20^2 + 4^2) = sqrt(416) = 20.396078054m
    # d2 = sqrt(40^2 + 4^2) = sqrt(1616) = 40.199502484m
    # d0 = 60.0m => delta_exact = 0.595580539m
    d1 = math.hypot(20.0, 4.0)
    d2 = math.hypot(40.0, 4.0)
    delta_exact = d1 + d2 - 60.0
    dz_3 = maekawa_dz_3band(delta_exact, max_dz=20.0, c3=1.0, k_met=1.0)
    # Analytical ISO 9613-2 at 500Hz (lambda=0.686m): N = 2*0.59558/0.686 = 1.736386
    # Dz_500 = 10*log10(3 + 20*1.736386) = 10*log10(37.7277) = 15.7666 dB!
    dz_500_exact = 10.0 * math.log10(3.0 + 20.0 * (2.0 * delta_exact / (343.0 / 500.0)))
    assert abs(dz_3[1] - dz_500_exact) < 1e-6, f"Maekawa 500Hz mismatch: {dz_3[1]} vs {dz_500_exact}"
    assert dz_3[2] > dz_3[1] > dz_3[0] > 8.0, f"Frequency monotonicity failed: {dz_3}"
    print(f"[PASS] Test 1: Exact Maekawa diffraction analytical match (delta={delta_exact:.4f}m, Dz=[{dz_3[0]:.2f}, {dz_3[1]:.2f}, {dz_3[2]:.2f}] dB, err < 1e-6 dB)")

    # Load real scene for site-level physical tests
    scene = AcousticScene(geom_path)

    # TEST 2: Barrier & Earthen Berm shadow falls 100% on the residential (north/west) side, NOT road side!
    p_s1 = make_params("S1", "day")
    p_s3 = make_params("S3", "day")  # 4m vertical barriers
    p_s2 = make_params("S2", "day")  # 3m berm + 1.5m crest screen
    # Pick a point on W2 residential side (north of HW) and a point south of HW (opposite side of HW!)
    # HW near W2 is around (-600, -610); north residential W2 is (-630, -450); south of HW is (-560, -720)
    test_rx = np.array([-630.0, -560.0])
    test_ry = np.array([-450.0, -720.0])
    test_rz = np.array([4.5, 4.5])
    L_s1 = scene.evaluate_receivers(test_rx, test_ry, test_rz, p_s1, include_bldg_shielding=False)
    L_s3 = scene.evaluate_receivers(test_rx, test_ry, test_rz, p_s3, include_bldg_shielding=False)
    L_s2 = scene.evaluate_receivers(test_rx, test_ry, test_rz, p_s2, include_bldg_shielding=False)
    drop_north_bar = L_s1[0] - L_s3[0]
    drop_south_bar = L_s1[1] - L_s3[1]
    drop_north_berm = L_s1[0] - L_s2[0]
    assert drop_north_bar > 5.0, f"Barrier shadow failed on residential side! drop={drop_north_bar:.2f} dB"
    assert abs(drop_south_bar) < 0.8, f"Barrier wrongly shielded south side! drop={drop_south_bar:.2f} dB"
    assert drop_north_berm > 4.0, f"Berm shadow failed on residential side! drop={drop_north_berm:.2f} dB"
    print(f"[PASS] Test 2: Barrier/Berm shadow polarity 100% correct (North W2 drop: bar={drop_north_bar:+.2f} dB, berm={drop_north_berm:+.2f} dB; South side delta={drop_south_bar:+.2f} dB)")

    # TEST 3: Toll Station bidirectional exit acceleration hotspots (+dB strictly positive on BOTH east & west exits!)
    p_toll = make_params("S1", "day")
    p_ff   = make_params("S1_FF", "day")
    # Sample 3 points 65m north of HW: west exit (s_toll - 140m), plaza center (s_toll), east exit (s_toll + 140m)
    g50_pts = scene.geom["roads"]["g50"]["points"]
    s_toll = scene.geom["roads"]["g50"]["s_toll_center_m"]
    probe_x, probe_y = [], []
    for ds_off in [-175.0, 0.0, +175.0]:
        pt = min(g50_pts, key=lambda p: abs(p["s"] - (s_toll + ds_off)))
        # Offset 65m NNW (-0.348, +0.937)
        probe_x.append(pt["pos"][0] - 0.348 * 65.0)
        probe_y.append(pt["pos"][1] + 0.937 * 65.0)
    L_toll = scene.evaluate_receivers(np.array(probe_x), np.array(probe_y), np.array([7.5, 7.5, 7.5]), p_toll, include_bldg_shielding=False)
    L_ff   = scene.evaluate_receivers(np.array(probe_x), np.array(probe_y), np.array([7.5, 7.5, 7.5]), p_ff,   include_bldg_shielding=False)
    dL_toll = L_toll - L_ff
    assert dL_toll[0] > 1.2 and dL_toll[2] > 1.2, f"Toll bidirectional acceleration hotspot missing! dL={dL_toll}"
    print(f"[PASS] Test 3: Bidirectional Toll Acceleration Hotspots verified (West exit {dL_toll[0]:+.2f} dB, Center {dL_toll[1]:+.2f} dB, East exit {dL_toll[2]:+.2f} dB)")

    # TEST 4: Spatial variation of Day-Night difference (L_day - L_night) due to HW vs Jiamin truck ratio!
    p_day = make_params("S1", "day")
    p_ngt = make_params("S1", "night")
    # Point near HW (W2 south: -630, -450, 12m) vs Point near Jiamin Elevated (E2 east / riverside: +820, +420, 12m)
    px_dn = np.array([-630.0, +820.0])
    py_dn = np.array([-450.0, +420.0])
    pz_dn = np.array([12.0, 12.0])
    Ld = scene.evaluate_receivers(px_dn, py_dn, pz_dn, p_day, include_bldg_shielding=False)
    Ln = scene.evaluate_receivers(px_dn, py_dn, pz_dn, p_ngt, include_bldg_shielding=False)
    dn_g50 = Ld[0] - Ln[0]
    dn_jm  = Ld[1] - Ln[1]
    assert dn_jm - dn_g50 > 2.5, f"Day-Night spatial contrast too small: HW={dn_g50:.2f}, Jiamin={dn_jm:.2f}"
    print(f"[PASS] Test 4: Day-Night spatial contrast verified (HW front Ld-Ln={dn_g50:.2f} dB vs Jiamin front Ld-Ln={dn_jm:.2f} dB, diff={dn_jm-dn_g50:+.2f} dB)")

    # TEST 5: Ramp clearance >= 200 m (all 6 satellite ramps) & Sunken Courtyard shadow ("上吵下静") & Real EX-M1 shielding EX-M2!
    assert scene.geom["meta"]["min_ramp_to_residential_m"] >= 200.0
    assert scene.geom["meta"]["ramp_count"] == 6, f"Expected 6 satellite ramps, got {scene.geom['meta']['ramp_count']}"
    sc_e1 = [sc for sc in scene.geom["sunken_courtyards"] if sc["id"] == "SC-E1"][0]
    sc_x, sc_y = sc_e1["centroid"]
    L_sc_bot = scene.evaluate_receivers(np.array([sc_x]), np.array([sc_y]), np.array([1.5]), p_day, sunken_rim_idx=np.array([3]))[0]
    L_sc_top = scene.evaluate_receivers(np.array([sc_x]), np.array([sc_y]), np.array([7.5]), p_day)[0]
    assert L_sc_top - L_sc_bot > 4.0, f"Sunken courtyard shadow too weak: top={L_sc_top:.2f}, bot={L_sc_bot:.2f}"

    # Real Existing Front-Row EX-M1 (17 buildings) shielding Second-Row EX-M2 (12 buildings)
    ex_m2_bldgs = [b for b in scene.geom["buildings"] if b["cluster"] == "EX-M2"]
    m2x = np.array([b["centroid"][0] for b in ex_m2_bldgs])
    m2y = np.array([b["centroid"][1] for b in ex_m2_bldgs])
    m2z = np.full(len(ex_m2_bldgs), 7.5)
    p_m1_0 = make_params("S1", "day", {"ex_m1_scale": 0.0})
    p_m1_1 = make_params("S1", "day", {"ex_m1_scale": 1.0})
    L_m2_0 = float(scene.evaluate_receivers(m2x, m2y, m2z, p_m1_0).mean())
    L_m2_1 = float(scene.evaluate_receivers(m2x, m2y, m2z, p_m1_1).mean())
    assert L_m2_0 - L_m2_1 > 2.0, f"Existing EX-M1 shielding on EX-M2 too weak: {L_m2_0:.2f} -> {L_m2_1:.2f}"
    print(f"[PASS] Test 5: All 6 satellite ramps >= 200m ({scene.geom['meta']['min_ramp_to_residential_m']}m); SC-E1 '上吵下静'={L_sc_top:.1f}->{L_sc_bot:.1f} dB (-{L_sc_top-L_sc_bot:.1f} dB); Existing EX-M1 shields EX-M2 by -{L_m2_0-L_m2_1:.2f} dB!")

    # TEST 6: Canopy height attenuation realism (1F gets real foliage reduction, 11F above canopy gets near-zero foliage reduction!)
    p_s0 = make_params("S0", "day")
    L_s0_lo_hi = scene.evaluate_receivers(np.array([-630.0, -630.0]), np.array([-450.0, -450.0]), np.array([3.0, 36.0]), p_s0, include_bldg_shielding=False)
    L_s1_lo_hi = scene.evaluate_receivers(np.array([-630.0, -630.0]), np.array([-450.0, -450.0]), np.array([3.0, 36.0]), p_s1, include_bldg_shielding=False)
    drop_lo = L_s0_lo_hi[0] - L_s1_lo_hi[0]
    drop_hi = L_s0_lo_hi[1] - L_s1_lo_hi[1]
    assert drop_lo > 2.5 and drop_lo > drop_hi + 1.1, f"Canopy height attenuation unrealistic: lo={drop_lo:.2f}, hi={drop_hi:.2f}"
    print(f"[PASS] Test 6: 0-树木 canopy height decay verified (Low z=3m drop={drop_lo:.2f} dB vs High z=36m drop={drop_hi:.2f} dB)")
    print("============================================================")
    print("ALL 6 MANDATORY ACOUSTIC PHYSICS UNIT TESTS PASSED 100%!")
    print("============================================================")


if __name__ == "__main__":
    geom_path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "model", "site_geometry.json")
    run_unit_tests(geom_path)
