"""Non-destructive CAD (.dwg / .dxf) parser for Shanghai land parcel schemes."""

from __future__ import annotations

import math
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import ezdxf
from ezdxf import path as ezpath
from shapely.geometry import LineString, Point, Polygon

from .models import AviationOLSInfo, BuildingModel, GreenPatch, Point2D, RoadSegment, SiteModel


def convert_dwg_to_dxf(
    dwg_path: str | Path,
    accoreconsole_path: str | Path,
    out_dxf_path: Optional[str | Path] = None,
) -> Path:
    """Convert a .dwg file to ASCII .dxf via AutoCAD accoreconsole without modifying source DWG."""
    dwg_path = Path(dwg_path).resolve()
    accore = Path(accoreconsole_path)
    if not dwg_path.exists():
        raise FileNotFoundError(f"DWG file not found: {dwg_path}")
    if not accore.exists():
        raise FileNotFoundError(f"AutoCAD accoreconsole.exe not found: {accore}")

    tmp_dir = Path(tempfile.mkdtemp(prefix="dwg_parse_"))
    try:
        tmp_dwg = tmp_dir / "input.dwg"
        tmp_dxf = tmp_dir / "input.dxf"
        scr_file = tmp_dir / "export.scr"
        shutil.copy2(dwg_path, tmp_dwg)

        scr_content = f"_.FILEDIA 0\n_.DXFOUT\n{tmp_dxf}\n16\n_.QUIT\n"
        scr_file.write_text(scr_content, encoding="ascii")

        proc = subprocess.run(
            [str(accore), "/i", str(tmp_dwg), "/s", str(scr_file)],
            cwd=str(tmp_dir),
            capture_output=True,
            timeout=60,
        )
        if not tmp_dxf.exists() or tmp_dxf.stat().st_size == 0:
            raise RuntimeError(
                f"accoreconsole failed to export DXF (exit={proc.returncode})."
            )

        if out_dxf_path is not None:
            dest = Path(out_dxf_path).resolve()
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(tmp_dxf, dest)
            return dest

        # Keep in a dedicated persistent temp file if caller did not specify destination
        persist = Path(tempfile.gettempdir()) / f"{dwg_path.stem}_converted.dxf"
        shutil.copy2(tmp_dxf, persist)
        return persist
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def _lwpolyline_to_pts(entity, flatten_dist: float = 0.08) -> List[Point2D]:
    raw_pts = [(float(p[0]), float(p[1])) for p in entity.get_points()]
    bulges = [float(p[4]) for p in entity.get_points()]
    if any(abs(b) > 1e-6 for b in bulges):
        pts = [(float(v.x), float(v.y)) for v in ezpath.make_path(entity).flattening(flatten_dist)]
    else:
        pts = raw_pts
    # Deduplicate consecutive identical points
    cleaned: List[Point2D] = []
    for pt in pts:
        if not cleaned or math.hypot(pt[0] - cleaned[-1][0], pt[1] - cleaned[-1][1]) > 1e-5:
            cleaned.append(pt)
    return cleaned


def _ensure_ccw(pts: List[Point2D]) -> List[Point2D]:
    if len(pts) >= 2 and math.hypot(pts[0][0] - pts[-1][0], pts[0][1] - pts[-1][1]) < 1e-4:
        pts = pts[:-1]
    area2 = 0.0
    n = len(pts)
    for i in range(n):
        x1, y1 = pts[i]
        x2, y2 = pts[(i + 1) % n]
        area2 += x1 * y2 - x2 * y1
    if area2 < 0:
        pts = list(reversed(pts))
    return pts


def _dominant_axis_angle(pts: List[Point2D]) -> float:
    """Return dominant long-edge angle in [0, 180) deg CCW from East."""
    weights: Dict[int, float] = {}
    exact_sum: Dict[int, float] = {}
    n = len(pts)
    for i in range(n):
        a = pts[i]
        b = pts[(i + 1) % n]
        d = math.hypot(b[0] - a[0], b[1] - a[1])
        if d < 1.0:
            continue
        ang = math.degrees(math.atan2(b[1] - a[1], b[0] - a[0])) % 180.0
        bucket = int(round(ang)) % 180
        weights[bucket] = weights.get(bucket, 0.0) + d
        exact_sum[bucket] = exact_sum.get(bucket, 0.0) + ang * d
    if not weights:
        return 0.0
    best_bucket = max(weights, key=lambda k: weights[k])
    return exact_sum[best_bucket] / weights[best_bucket]


def _local_extents(pts: List[Point2D], axis_deg: float, origin: Point2D) -> Tuple[float, float, float, float]:
    th = math.radians(-axis_deg)
    c, s = math.cos(th), math.sin(th)
    ox, oy = origin
    xs, ys = [], []
    for x, y in pts:
        dx, dy = x - ox, y - oy
        xs.append(dx * c - dy * s)
        ys.append(dx * s + dy * c)
    return min(xs), max(xs), min(ys), max(ys)


def _extract_roads_and_intersection(
    road_redlines_entities: list,
    road_centerlines_pts: List[List[Point2D]],
    parcel_poly: Polygon,
) -> Tuple[List[RoadSegment], Optional[Tuple[Point2D, Point2D]]]:
    """Identify SW and SE bordering road segments, their widths, and SW corner tangent chord."""
    roads: List[RoadSegment] = []
    intersection_chord: Optional[Tuple[Point2D, Point2D]] = None

    redline_strings = [LineString(_lwpolyline_to_pts(e, 0.1)) for e in road_redlines_entities]
    center_strings = [LineString(pts) for pts in road_centerlines_pts if len(pts) >= 2]

    # 1) Measure SW arterial road width from centerline to two bounding redlines
    sw_width = 40.0
    if center_strings and len(redline_strings) >= 2:
        c_line = center_strings[0]
        mid_pt = c_line.interpolate(0.5, normalized=True)
        dists = sorted(mid_pt.distance(rl) for rl in redline_strings)
        if len(dists) >= 2 and dists[0] > 1.0 and dists[1] > 1.0:
            sw_width = round(dists[0] + dists[1], 2)

    # Extract SW and SE bordering segments from the multi-segment redline adjacent to parcel
    px, py = parcel_poly.centroid.x, parcel_poly.centroid.y
    for ent in road_redlines_entities:
        raw = [(float(p[0]), float(p[1]), float(p[4])) for p in ent.get_points()]
        if len(raw) < 4:
            continue

        # Detect corner fillet arcs near the parcel's south-west corner (for Clause 37)
        best_chord_dist = 1e9
        for i in range(len(raw) - 1):
            x1, y1, bulge = raw[i]
            x2, y2, _ = raw[i + 1]
            if abs(bulge) > 0.15:
                mid = Point((x1 + x2) / 2.0, (y1 + y2) / 2.0)
                d_parcel = mid.distance(parcel_poly)
                if d_parcel < best_chord_dist and d_parcel < 35.0:
                    best_chord_dist = d_parcel
                    intersection_chord = ((x1, y1), (x2, y2))

        # Collect straight segments close to parcel
        se_candidates = []
        sw_candidates = []
        for i in range(len(raw) - 1):
            x1, y1, bulge = raw[i]
            x2, y2, _ = raw[i + 1]
            if abs(bulge) > 0.05:
                continue
            seg_len = math.hypot(x2 - x1, y2 - y1)
            if seg_len < 30.0:
                continue
            ls = LineString([(x1, y1), (x2, y2)])
            d_parcel = ls.distance(parcel_poly)
            ang = math.degrees(math.atan2(y2 - y1, x2 - x1)) % 180.0
            if d_parcel < 25.0:
                if abs(ang - 29.4) < 15.0:
                    se_candidates.append((d_parcel, seg_len, [(x1, y1), (x2, y2)], ls))
                elif abs(ang - 119.4) < 15.0:
                    sw_candidates.append((d_parcel, seg_len, [(x1, y1), (x2, y2)], ls))

        # SW bordering redline
        if sw_candidates:
            sw_candidates.sort(key=lambda t: t[0])
            roads.append(
                RoadSegment(
                    name="西南侧城市主/次干道",
                    width_m=sw_width,
                    redline_pts=sw_candidates[0][2],
                    centerline_pts=road_centerlines_pts[0] if road_centerlines_pts else None,
                    road_side="SW",
                )
            )

        # SE bordering redline and its opposite curb to determine exact road width
        if se_candidates:
            se_candidates.sort(key=lambda t: t[0])
            near_se = se_candidates[0]
            se_width = 10.0
            if len(se_candidates) >= 2:
                d_opp = near_se[3].distance(se_candidates[1][3])
                if 3.0 < d_opp < 80.0:
                    se_width = round(d_opp, 2)
            roads.append(
                RoadSegment(
                    name="东南侧城市支路",
                    width_m=se_width,
                    redline_pts=near_se[2],
                    centerline_pts=None,
                    road_side="SE",
                )
            )

    return roads, intersection_chord


def _extract_aviation_ols(msp, parcel_poly: Polygon) -> Optional[AviationOLSInfo]:
    """Parse official airport obstacle limitation surface (AP_机场净空控制线) and verify parcel's exact OLS zone."""
    ap_entities = [
        e for e in msp
        if any(k in e.dxf.layer for k in ("机场", "净空", "AP_"))
    ]
    if not ap_entities:
        return None

    layer_name = ap_entities[0].dxf.layer
    curves: List[Tuple[str, List[Point2D], LineString, bool]] = []
    texts: List[Dict[str, object]] = []
    arc_centers: List[Tuple[Point2D, float]] = []

    for e in ap_entities:
        t = e.dxftype()
        if t == "TEXT":
            ins = e.dxf.insert
            texts.append({"text": e.dxf.text.strip(), "x": float(ins.x), "y": float(ins.y), "rot": float(e.dxf.rotation)})
        elif t == "MTEXT":
            ins = e.dxf.insert
            texts.append({"text": e.plain_text().strip(), "x": float(ins.x), "y": float(ins.y), "rot": 0.0})
        elif t == "LWPOLYLINE":
            pts = _lwpolyline_to_pts(e, flatten_dist=2.0)
            has_b = any(abs(float(p[4])) > 1e-5 for p in e.get_points())
            if len(pts) >= 2:
                curves.append(("LWPOLY", pts, LineString(pts), has_b))
        elif t == "LINE":
            pts = [(float(e.dxf.start.x), float(e.dxf.start.y)), (float(e.dxf.end.x), float(e.dxf.end.y))]
            curves.append(("LINE", pts, LineString(pts), False))
        elif t == "ARC":
            c = e.dxf.center
            arc_centers.append(((float(c.x), float(c.y)), float(e.dxf.radius)))
            pts = [(float(v.x), float(v.y)) for v in ezpath.make_path(e).flattening(3.0)]
            if len(pts) >= 2:
                curves.append(("ARC", pts, LineString(pts), True))

    # Extract numeric contour elevation texts (e.g. 48.00, 58.00, ..., 148.00)
    elev_texts = []
    for tx in texts:
        m = re.fullmatch(r"(\d+(?:\.\d+)?)", str(tx["text"]))
        if m:
            val = float(m.group(1))
            if 20.0 <= val <= 300.0:
                elev_texts.append((val, float(tx["x"]), float(tx["y"])))

    inner_elev = min((v for v, _, _ in elev_texts), default=48.0)

    # Identify runway centerline from the two 6000m conical arc centers (north & south runway thresholds)
    runway_lines: List[LineString] = []
    runway_pts_list: List[List[Point2D]] = []
    outer_arcs = [c for c, r in arc_centers if 5800.0 <= r <= 6200.0]
    if len(outer_arcs) >= 2:
        runway_pts_list.append([outer_arcs[0], outer_arcs[1]])
        runway_lines.append(LineString([outer_arcs[0], outer_arcs[1]]))
    else:
        # Fallback: locate straight ~3600m runway centerline closest to parcel
        for kind, pts, ls, has_b in curves:
            if not has_b and 3200.0 <= ls.length <= 3800.0 and len(pts) == 2:
                runway_lines.append(ls)
                runway_pts_list.append(pts)

    # Identify 1:7 transitional outer edge (~7900m straight line at ~465m west of runway) and 48m conical start arc (bulge curve nearest parcel)
    parcel_pts = list(parcel_poly.exterior.coords)
    transitional_edges: List[List[Point2D]] = []
    conical_48_curves: List[LineString] = []
    contour_curves: List[Dict[str, object]] = []
    other_curves: List[List[Point2D]] = []

    for kind, pts, ls, has_b in curves:
        if has_b and 5000.0 <= ls.length <= 9500.0:
            # Estimate elevation by distance from nearest elevation text or arc spacing
            d_parcel = ls.distance(parcel_poly)
            contour_curves.append({"pts": pts, "dist_to_parcel": d_parcel, "is_arc": True})
            conical_48_curves.append(ls)
        elif not has_b and 7000.0 <= ls.length <= 8500.0 and len(pts) == 2:
            transitional_edges.append(pts)
        else:
            other_curves.append(pts)

    # Sort conical curves by distance to parcel -> innermost arc is the 48.00m Inner Horizontal / Conical boundary
    conical_48_curves.sort(key=lambda l: l.distance(parcel_poly))
    dist_conical_48 = conical_48_curves[0].distance(parcel_poly) if conical_48_curves else 0.0

    # Distance to nearest 1:7 transitional outer edge
    if transitional_edges:
        trans_ls = [LineString(p) for p in transitional_edges]
        dist_trans = min(l.distance(parcel_poly) for l in trans_ls)
    else:
        dist_trans = 0.0

    # Distance from parcel vertices to runway centerline / nearest threshold
    inner_radius = 4000.0
    if runway_lines:
        r_ls = runway_lines[0]
        p_dists = [Point(p).distance(r_ls) for p in parcel_pts]
        d_thr_min = min(p_dists)
        d_thr_max = max(p_dists)
    else:
        d_thr_min = d_thr_max = 0.0

    # Determine official OLS zone of the parcel!
    # Standard MH 5001 4E runway: strip half-width 150m + 1:7 transitional (45m * 7 = 315m) = 465m;
    # Inner Horizontal Surface extends from 465m to 4000m at constant +48.00m;
    # Conical Surface rises at 1:20 from 4000m (48m) to 6000m (148m).
    if d_thr_max > 0.0 and d_thr_max <= inner_radius and d_thr_min > 465.0:
        zone_type = "inner_horizontal"
        zone_label = f"机场净空 {inner_elev:.2f}m 内水平面（全地块统一水平限高）"
        is_sloped = False
        slope_at_parcel = 0.0
        limit_elev = inner_elev
    elif d_thr_max > inner_radius and d_thr_min <= 6000.0:
        zone_type = "conical"
        is_sloped = True
        slope_at_parcel = 20.0
        d_mid = 0.5 * (d_thr_min + d_thr_max)
        limit_elev = inner_elev + max(0.0, d_mid - inner_radius) / 20.0
        zone_label = f"机场净空 1:20 锥形面（中心约 {limit_elev:.2f}m）"
    elif d_thr_min > 0.0 and d_thr_min <= 465.0:
        zone_type = "transitional"
        is_sloped = True
        slope_at_parcel = 7.0
        limit_elev = inner_elev - max(0.0, (465.0 - d_thr_min)) / 7.0
        zone_label = f"机场净空 1:7 过渡面（最不利约 {limit_elev:.2f}m）"
    else:
        zone_type = "outer"
        is_sloped = False
        slope_at_parcel = 0.0
        limit_elev = inner_elev
        zone_label = f"净空控制区外围（参考 {inner_elev:.2f}m）"

    return AviationOLSInfo(
        detected=True,
        layer_name=layer_name,
        zone_type=zone_type,
        zone_label=zone_label,
        limit_elev_m=limit_elev,
        is_sloped_at_parcel=is_sloped,
        slope_ratio_at_parcel=slope_at_parcel,
        dist_to_runway_thr_min_m=d_thr_min,
        dist_to_runway_thr_max_m=d_thr_max,
        dist_to_transitional_m=dist_trans,
        dist_to_conical_48_m=dist_conical_48,
        inner_horizontal_radius_m=inner_radius,
        conical_slope_ratio=20.0,
        runway_centerlines=runway_pts_list,
        transitional_edges=transitional_edges,
        contour_curves=contour_curves,
        other_curves=other_curves,
        texts=texts,
    )


DEFAULT_UNIT_PROTOTYPES = [
    {
        "code": "A1",
        "name": "小高层A1",
        "min_face_width_m": 36.0,
        "far_area_per_floor_m2": 440.0,
        "footprint_base_area_m2": 440.0,
        "units_per_floor": 4,
    },
    {
        "code": "C1",
        "name": "小高层C1",
        "min_face_width_m": 0.0,
        "far_area_per_floor_m2": 320.0,
        "footprint_base_area_m2": 320.0,
        "units_per_floor": 4,
    },
]


def _match_unit_prototype(face_width_m: float, prototypes: List[Dict]) -> Dict:
    ordered = sorted(prototypes, key=lambda p: float(p.get("min_face_width_m", 0.0)), reverse=True)
    for proto in ordered:
        if face_width_m >= float(proto.get("min_face_width_m", 0.0)) - 1e-6:
            return proto
    return ordered[-1]


def parse_site_from_cad(
    cad_path: str | Path,
    accoreconsole_path: Optional[str | Path] = None,
    export_dxf_cache: Optional[str | Path] = None,
    unit_types_cfg: Optional[Dict] = None,
) -> SiteModel:
    """Parse a DWG or DXF parcel layout into a structured SiteModel."""
    cad_path = Path(cad_path).resolve()
    if cad_path.suffix.lower() == ".dwg":
        if not accoreconsole_path:
            raise ValueError("accoreconsole_path is required to parse .dwg files.")
        dxf_path = convert_dwg_to_dxf(cad_path, accoreconsole_path, export_dxf_cache)
    else:
        dxf_path = cad_path

    doc = ezdxf.readfile(str(dxf_path))
    msp = doc.modelspace()

    jz_closed: List[Tuple[int, List[Point2D], Polygon]] = []
    floor_texts: List[Tuple[Point, str, int]] = []
    road_redline_ents = []
    road_redlines_raw: List[List[Point2D]] = []
    road_centerlines_raw: List[List[Point2D]] = []
    fire_lane_pts: List[Point2D] = []
    fire_lane_area = 0.0
    raw_green_candidates: List[Tuple[int, str, List[Point2D], Polygon]] = []
    landscape_lines: List[List[Point2D]] = []
    explicit_parcel_candidates: List[Tuple[int, List[Point2D], Polygon]] = []

    for idx, e in enumerate(msp):
        t = e.dxftype()
        lay = e.dxf.layer
        lay_up = lay.upper()

        if t == "LWPOLYLINE":
            pts = _lwpolyline_to_pts(e, flatten_dist=0.1)
            is_closed = bool(e.closed) or (
                len(pts) >= 3 and math.hypot(pts[0][0] - pts[-1][0], pts[0][1] - pts[-1][1]) < 1e-2
            )

            if "道路红线" in lay:
                road_redline_ents.append(e)
                road_redlines_raw.append(pts)
            elif "道路中心线" in lay:
                road_centerlines_raw.append(pts)
            elif "消防" in lay:
                if is_closed and len(pts) >= 3:
                    ccw = _ensure_ccw(pts)
                    p = Polygon(ccw)
                    if p.area > fire_lane_area:
                        fire_lane_pts = ccw
                        fire_lane_area = p.area
            elif lay in ("#00", "0-用地红线", "0-SITE_BOUNDARY"):
                if is_closed and len(pts) >= 3:
                    ccw = _ensure_ccw(pts)
                    p = Polygon(ccw)
                    if p.is_valid and p.area > 100.0:
                        explicit_parcel_candidates.append((idx, ccw, p))
            elif "JZ" in lay_up or "建筑" in lay:
                if is_closed and len(pts) >= 3:
                    ccw = _ensure_ccw(pts)
                    p = Polygon(ccw)
                    if p.is_valid and p.area > 5.0:
                        jz_closed.append((idx, ccw, p))
            elif "LH" in lay_up or "绿" in lay:
                if is_closed and len(pts) >= 3:
                    ccw = _ensure_ccw(pts)
                    p = Polygon(ccw)
                    if p.is_valid and p.area > 10.0:
                        raw_green_candidates.append((idx, lay, ccw, p))
                elif len(pts) >= 2:
                    landscape_lines.append(pts)
        elif t == "LINE":
            if "LH" in lay_up or "绿" in lay:
                s, en = e.dxf.start, e.dxf.end
                if math.hypot(en.x - s.x, en.y - s.y) > 0.1:
                    landscape_lines.append([(float(s.x), float(s.y)), (float(en.x), float(en.y))])
        elif t in ("TEXT", "MTEXT"):
            txt = e.dxf.text if t == "TEXT" else e.plain_text()
            ins = e.dxf.insert
            m = re.search(r"(\d+)\s*[Ff层]", txt)
            if m:
                floor_texts.append((Point(float(ins.x), float(ins.y)), txt.strip(), int(m.group(1))))

    if not jz_closed and not explicit_parcel_candidates:
        raise ValueError(f"No closed building/parcel polylines found in {cad_path}")

    # Identify parcel boundary: explicit #00 / 0-用地红线 layer if present, else largest polygon (>2500 m2) on 1-JZ
    if explicit_parcel_candidates:
        explicit_parcel_candidates.sort(key=lambda item: item[2].area, reverse=True)
        _, parcel_pts, parcel_poly = explicit_parcel_candidates[0]
        raw_blds = [item for item in jz_closed if item[2].area < parcel_poly.area * 0.5]
    else:
        jz_closed.sort(key=lambda item: item[2].area, reverse=True)
        _, parcel_pts, parcel_poly = jz_closed[0]
        raw_blds = jz_closed[1:]

    origin = (parcel_poly.centroid.x, parcel_poly.centroid.y)

    # Separate internal residential green patches (e.g. 1-LH inside parcel) vs external public greenbelts (e.g. 0-绿地 outside parcel)
    green_patches: List[GreenPatch] = []
    external_green_patches: List[GreenPatch] = []
    for g_idx, g_lay, g_ccw, g_poly in raw_green_candidates:
        overlap_ratio = g_poly.intersection(parcel_poly).area / max(g_poly.area, 1e-6)
        if overlap_ratio < 0.5 or g_lay.startswith("0-"):
            # Determine compass side relative to parcel centroid
            dy_g = g_poly.centroid.y - origin[1]
            dx_g = g_poly.centroid.x - origin[0]
            side_lbl = "北侧" if dy_g >= abs(dx_g) * 0.5 else ("南侧" if -dy_g >= abs(dx_g) * 0.5 else ("东侧" if dx_g >= 0 else "西侧"))
            external_green_patches.append(
                GreenPatch(
                    cad_entity_idx=g_idx,
                    polygon=g_ccw,
                    area_m2=g_poly.area,
                    centroid=(g_poly.centroid.x, g_poly.centroid.y),
                    layer_name=g_lay,
                    name=f"{side_lbl}公共绿地",
                )
            )
        else:
            green_patches.append(
                GreenPatch(
                    cad_entity_idx=g_idx,
                    polygon=g_ccw,
                    area_m2=g_poly.area,
                    centroid=(g_poly.centroid.x, g_poly.centroid.y),
                    layer_name=g_lay,
                    name="小区内绿地",
                )
            )

    # Compute global dominant axis from buildings
    axis_ref = _dominant_axis_angle(raw_blds[0][1])
    prototypes = (unit_types_cfg or {}).get("prototypes") or DEFAULT_UNIT_PROTOTYPES

    # Sort buildings North -> South (descending local_y), then West -> East (ascending local_x)
    enriched = []
    for idx, pts, poly in raw_blds:
        x0, x1, y0, y1 = _local_extents(pts, axis_ref, origin)
        cy_l = (y0 + y1) / 2.0
        cx_l = (x0 + x1) / 2.0
        b_axis = _dominant_axis_angle(pts)
        # Match nearest floor label
        best_lbl = "13F"
        best_fl = 13
        best_d = 1e9
        for pt, lbl, fl in floor_texts:
            d = poly.distance(pt)
            if d < best_d:
                best_d = d
                best_lbl = lbl
                best_fl = fl
        enriched.append((idx, pts, poly, x0, x1, y0, y1, cx_l, cy_l, b_axis, best_lbl, best_fl))

    # Group into rows by local_y (tolerance 15m)
    enriched.sort(key=lambda r: (-round(r[8] / 15.0), r[7]))
    row_ys = sorted({round(r[8] / 15.0) for r in enriched}, reverse=True)
    row_labels_pool = ["北排", "中排", "南排"]

    buildings: List[BuildingModel] = []
    for seq, item in enumerate(enriched, start=1):
        idx, pts, poly, x0, x1, y0, y1, cx_l, cy_l, b_axis, best_lbl, best_fl = item
        row_idx = row_ys.index(round(cy_l / 15.0))
        row_name = row_labels_pool[row_idx] if row_idx < len(row_labels_pool) else f"第{row_idx+1}排"
        # Count how many in same row
        same_row = [r for r in enriched if round(r[8] / 15.0) == round(cy_l / 15.0)]
        if len(same_row) == 1:
            pos_tag = f"{row_name[0]}栋"
        else:
            pos_idx = [r[0] for r in same_row].index(idx)
            pos_tag = f"{row_name[0]}{'西' if pos_idx == 0 else ('东' if pos_idx == len(same_row)-1 else '中')}"

        south_az = b_axis if b_axis <= 90.0 else b_axis - 180.0
        face_w = x1 - x0
        proto = _match_unit_prototype(face_w, prototypes)
        buildings.append(
            BuildingModel(
                id=f"B{seq}",
                name=f"{seq}#楼({pos_tag})",
                cad_entity_idx=idx,
                cad_label=best_lbl,
                floors=best_fl,
                base_footprint=pts,
                centroid=(poly.centroid.x, poly.centroid.y),
                area_m2=poly.area,
                axis_angle_deg=b_axis,
                south_azimuth_deg=south_az,
                face_width_m=face_w,
                gable_depth_m=y1 - y0,
                row_name=row_name,
                unit_code=str(proto.get("code", "")),
                unit_type=str(proto.get("name", "")),
                far_area_per_floor_m2=float(proto["far_area_per_floor_m2"]) if proto.get("far_area_per_floor_m2") else None,
                footprint_base_area_m2=float(proto["footprint_base_area_m2"]) if proto.get("footprint_base_area_m2") else None,
                units_per_floor=int(proto.get("units_per_floor", 4)),
            )
        )

    # Detect attached building groups (Euclidean distance < 0.10m)
    polys_by_id = {b.id: Polygon(b.base_footprint) for b in buildings}
    group_counter = 0
    for i, ba in enumerate(buildings):
        for bb in buildings[i + 1 :]:
            if polys_by_id[ba.id].distance(polys_by_id[bb.id]) < 0.10:
                gid = ba.merged_group or bb.merged_group
                if not gid:
                    group_counter += 1
                    gid = f"G{group_counter}"
                ba.merged_group = gid
                bb.merged_group = gid

    roads, intersection_chord = _extract_roads_and_intersection(
        road_redline_ents, road_centerlines_raw, parcel_poly
    )
    aviation_ols = _extract_aviation_ols(msp, parcel_poly)

    return SiteModel(
        source_file=str(cad_path.name),
        origin=origin,
        parcel_polygon=parcel_pts,
        parcel_area_m2=parcel_poly.area,
        buildings=buildings,
        roads=roads,
        road_redlines_raw=road_redlines_raw,
        road_centerlines_raw=road_centerlines_raw,
        intersection_chord=intersection_chord,
        fire_lane_polygon=fire_lane_pts,
        fire_lane_area_m2=fire_lane_area,
        green_patches=green_patches,
        external_green_patches=external_green_patches,
        landscape_lines=landscape_lines,
        aviation_ols=aviation_ols,
    )
