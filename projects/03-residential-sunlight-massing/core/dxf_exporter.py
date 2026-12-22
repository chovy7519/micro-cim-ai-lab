"""Standard AutoCAD DXF exporter preserving exact original world coordinates."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Dict, Optional

import ezdxf
from shapely.geometry import Polygon

from .models import SiteModel, VerticalParams


def export_scheme_dxf(
    site: SiteModel,
    vertical: VerticalParams,
    audit: Dict[str, Any],
    out_path: str | Path,
    base_site: Optional[SiteModel] = None,
    scheme_title: str = "优化方案",
) -> Path:
    """Export a site scheme to an AutoCAD 2018 ASCII DXF with zero coordinate drift."""
    out_path = Path(out_path).resolve()
    out_path.parent.mkdir(parents=True, exist_ok=True)

    doc = ezdxf.new("R2018")
    doc.header["$INSUNITS"] = 6  # Meters
    msp = doc.modelspace()

    # Define clean, standardized CAD layers
    layers = [
        ("0-R_道路红线", 1),        # Red
        ("0-R_道路中心线", 8),      # Gray
        ("0-用地红线", 6),          # Magenta
        ("1-JZ_原方案参考", 9),     # Light Gray
        ("1-JZ_优化建筑", 5),       # Blue
        ("1-CS_层数与标高标注", 7),  # White/Black
        ("2-退界控制线_12m", 30),   # Orange
        ("2-退界控制线_15m", 1),    # Red
        ("2-消防车道", 40),         # Amber
        ("2-现状绿地", 3),          # Green
        ("0-绿地_界外公共绿地", 85),  # Dark Emerald
        ("2-核查间距标注", 4),      # Cyan
    ]
    for lname, col in layers:
        if lname not in doc.layers:
            doc.layers.add(lname, color=col)

    # 1) Roads
    for rline in site.road_redlines_raw:
        if len(rline) >= 2:
            msp.add_lwpolyline(rline, dxfattribs={"layer": "0-R_道路红线"})
    for cline in site.road_centerlines_raw:
        if len(cline) >= 2:
            msp.add_lwpolyline(cline, dxfattribs={"layer": "0-R_道路中心线"})

    # 2) Parcel boundary (plus original parcel reference if shifted!) & setback envelopes
    if base_site is not None and base_site.parcel_polygon != site.parcel_polygon:
        msp.add_lwpolyline(base_site.parcel_polygon, close=True, dxfattribs={"layer": "1-JZ_原方案参考"})
    msp.add_lwpolyline(site.parcel_polygon, close=True, dxfattribs={"layer": "0-用地红线"})
    parcel_poly = Polygon(site.parcel_polygon)
    for dist_m, lay_name in [(12.0, "2-退界控制线_12m"), (15.0, "2-退界控制线_15m")]:
        buf = parcel_poly.buffer(-dist_m, join_style=2)
        if not buf.is_empty:
            geoms = list(buf.geoms) if hasattr(buf, "geoms") else [buf]
            for g in geoms:
                if hasattr(g, "exterior"):
                    msp.add_lwpolyline(list(g.exterior.coords), close=True, dxfattribs={"layer": lay_name})

    # 3) Fire lane & green patches
    if len(site.fire_lane_polygon) >= 3:
        msp.add_lwpolyline(site.fire_lane_polygon, close=True, dxfattribs={"layer": "2-消防车道"})
    for gp in site.green_patches:
        if len(gp.polygon) >= 3:
            msp.add_lwpolyline(gp.polygon, close=True, dxfattribs={"layer": "2-现状绿地"})
    for eg in getattr(site, "external_green_patches", []) or []:
        if len(eg.polygon) >= 3:
            msp.add_lwpolyline(eg.polygon, close=True, dxfattribs={"layer": "0-绿地_界外公共绿地"})

    # 4) Original ghost footprints for comparison
    if base_site is not None:
        for ob in base_site.buildings:
            msp.add_lwpolyline(ob.base_footprint, close=True, dxfattribs={"layer": "1-JZ_原方案参考"})

    # 5) Optimized building footprints & rich annotations
    h_by_id = {h["id"]: h for h in audit.get("height_details", [])}
    s_by_id = {s["id"]: s for s in audit.get("sunlight", {}).get("buildings", [])}

    for b in site.buildings:
        fp = b.transformed_footprint()
        msp.add_lwpolyline(fp, close=True, dxfattribs={"layer": "1-JZ_优化建筑"})
        cx, cy = b.transformed_centroid()
        hi = h_by_id.get(b.id, {})
        si = s_by_id.get(b.id, {})
        stilt_tag = "(首层架空)" if hi.get("is_stilt_ground") else ""
        lbl1 = f"{b.name} {b.floors}F{stilt_tag}"
        lbl2 = f"顶标高:{hi.get('max_abs_elev_m', 0):.2f}m 日照:{si.get('pass_rate_pct', 0):.0f}%"
        msp.add_text(
            lbl1,
            dxfattribs={"layer": "1-CS_层数与标高标注", "height": 3.2, "insert": (cx - 10.0, cy + 1.5)},
        )
        msp.add_text(
            lbl2,
            dxfattribs={"layer": "1-CS_层数与标高标注", "height": 2.4, "insert": (cx - 12.0, cy - 2.5)},
        )

    # 6) Spacing lines
    for sp in audit.get("spacing_pairs", []):
        if sp.get("p1") and sp.get("p2") and sp.get("relation") in ("南北平行", "东西山墙"):
            p1, p2 = tuple(sp["p1"]), tuple(sp["p2"])
            msp.add_line(p1, p2, dxfattribs={"layer": "2-核查间距标注"})
            mx, my = (p1[0] + p2[0]) / 2.0, (p1[1] + p2[1]) / 2.0
            msp.add_text(
                f"{sp['distance_m']:.1f}m",
                dxfattribs={"layer": "2-核查间距标注", "height": 2.4, "insert": (mx, my)},
            )

    # 7) Title block summary at north-east corner of parcel
    minx, miny, maxx, maxy = parcel_poly.bounds
    kpis = audit.get("kpis", {})
    summary_lines = [
        f"方案名称: {scheme_title}",
        f"基地面积: {kpis.get('parcel_area_m2', 0):.2f} m2 | 建筑密度: {kpis.get('density_pct', 0):.2f}% | FAR: {kpis.get('far', 0):.3f}",
        f"最高绝对标高: {kpis.get('max_abs_elev_m', 0):.2f}m / 限高 {kpis.get('abs_limit_m', 48):.1f}m | 冬至日照达标率: {kpis.get('sunlight_pass_rate_pct', 0):.1f}%",
        f"核查结果: PASS={audit['counts']['pass']} WARN={audit['counts']['warn']} FAIL={audit['counts']['fail']}",
    ]
    for i, line in enumerate(summary_lines):
        msp.add_text(
            line,
            dxfattribs={"layer": "1-CS_层数与标高标注", "height": 3.0, "insert": (minx, maxy + 18.0 - i * 4.5)},
        )

    doc.saveas(str(out_path))
    return out_path
