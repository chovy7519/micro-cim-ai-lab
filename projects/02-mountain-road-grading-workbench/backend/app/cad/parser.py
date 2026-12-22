from __future__ import annotations

import json
import math
import re
from dataclasses import dataclass
from pathlib import Path

import ezdxf
import numpy as np
from ezdxf import path as ezpath
from shapely.geometry import LineString, Point, Polygon

from app.cad.dwg_converter import convert_dwg_to_dxf
from app.cad.topology import build_clean_road_topology
from app.config import PROJECT_META
from app.kernel.schema import (
    ContextLayers,
    ContourLine,
    ControlPoint,
    ProjectMeta,
    RoadCorridor,
    RoadEdge,
    RoadNode,
    SitePadElevation,
    TerrainGridData,
    TextAnchor,
)
from app.kernel.terrain_field import ContinuousTerrainField


@dataclass
class ParsedCampusState:
    meta: ProjectMeta
    terrain_field: ContinuousTerrainField | None
    terrain_grid: TerrainGridData
    context: ContextLayers
    nodes: list[RoadNode]
    edges: list[RoadEdge]
    corridors: list[RoadCorridor]
    cad_control_points: list[ControlPoint]
    site_pads: list[SitePadElevation]


def load_campus_snapshot(snapshot_path: Path) -> ParsedCampusState:
    """Load a pre-parsed, desensitized campus site JSON snapshot without needing raw CAD."""
    raw = json.loads(Path(snapshot_path).read_text(encoding="utf-8"))
    return ParsedCampusState(
        meta=ProjectMeta.model_validate(raw["meta"]),
        terrain_field=None,
        terrain_grid=TerrainGridData.model_validate(raw["terrain_grid"]),
        context=ContextLayers.model_validate(raw["context"]),
        nodes=[RoadNode.model_validate(n) for n in raw["nodes"]],
        edges=[RoadEdge.model_validate(e) for e in raw["edges"]],
        corridors=[RoadCorridor.model_validate(c) for c in raw["corridors"]],
        cad_control_points=[ControlPoint.model_validate(cp) for cp in raw["cad_control_points"]],
        site_pads=[SitePadElevation.model_validate(p) for p in raw["site_pads"]],
    )


def _entity_to_local_linestring(
    entity, origin_x: float, origin_y: float, flatten_dist: float = 0.25
) -> LineString | None:
    etype = entity.dxftype()
    if etype == "LINE":
        pts = [
            (entity.dxf.start.x - origin_x, entity.dxf.start.y - origin_y),
            (entity.dxf.end.x - origin_x, entity.dxf.end.y - origin_y),
        ]
        ls = LineString(pts)
        return ls if ls.length >= 0.05 else None
    if etype in ("LWPOLYLINE", "POLYLINE", "ARC"):
        try:
            p = ezpath.make_path(entity)
            pts = [(v.x - origin_x, v.y - origin_y) for v in p.flattening(distance=flatten_dist)]
            if len(pts) >= 2:
                ls = LineString(pts)
                return ls if ls.length >= 0.05 else None
        except Exception:
            return None
    return None


def parse_campus_cad(source_path: Path, force_convert: bool = False) -> ParsedCampusState:
    """Parse campus DWG/DXF into the normalized Spatial-Constraint CIM foundation."""
    dxf_path = convert_dwg_to_dxf(source_path, force=force_convert)
    doc = ezdxf.readfile(str(dxf_path))
    msp = doc.modelspace()

    # 1. Extract site boundary (0用地红线) first to anchor local coordinate origin
    site_poly_world: Polygon | None = None
    for e in msp:
        if "红线" in e.dxf.layer and "RD" not in e.dxf.layer and e.dxftype() == "LWPOLYLINE":
            pts = [(p[0], p[1]) for p in e.get_points("xy")]
            if len(pts) >= 3:
                poly = Polygon(pts)
                if poly.is_valid and poly.area > 1000.0:
                    site_poly_world = poly
                    break
                elif poly.area > 1000.0:
                    site_poly_world = poly.buffer(0)
                    break

    # 2. Extract cleaned GC200 topographic survey elevation points
    gc_world: list[tuple[float, float, float]] = []
    for e in msp.query('INSERT[layer=="dxt"]'):
        if e.dxf.name.upper() != "GC200":
            continue
        x, y, z = float(e.dxf.insert.x), float(e.dxf.insert.y), float(e.dxf.insert.z)
        attr_z = None
        for att in e.attribs:
            try:
                attr_z = float(att.dxf.text.strip())
            except Exception:
                pass
        val_z = (
            attr_z
            if (attr_z is not None and 20.0 < attr_z < 300.0)
            else (z if 20.0 < z < 300.0 else None)
        )
        if val_z is not None:
            gc_world.append((x, y, val_z))

    if len(gc_world) < 10:
        raise ValueError("CAD dxt 图层中未找到足够的有效 GC200 测绘高程点。")

    gc_arr_world = np.array(gc_world, dtype=np.float64)
    if site_poly_world is not None:
        origin_x = float(site_poly_world.centroid.x)
        origin_y = float(site_poly_world.centroid.y)
    else:
        origin_x = float(np.mean(gc_arr_world[:, 0]))
        origin_y = float(np.mean(gc_arr_world[:, 1]))

    # Localize terrain points
    gc_local = gc_arr_world.copy()
    gc_local[:, 0] -= origin_x
    gc_local[:, 1] -= origin_y
    terrain_field = ContinuousTerrainField(gc_local)

    # Localize site boundary and compute site relief
    site_poly_local: Polygon | None = None
    site_boundary_pts: list[list[float]] = []
    site_area_m2 = 0.0
    site_perimeter_m = 0.0
    if site_poly_world is not None:
        ext_local = [(x - origin_x, y - origin_y) for x, y in site_poly_world.exterior.coords]
        site_poly_local = Polygon(ext_local)
        site_area_m2 = float(site_poly_local.area)
        site_perimeter_m = float(site_poly_local.length)
        ext_arr = np.array(ext_local, dtype=np.float64)
        ext_z = terrain_field.sample_z_array(ext_arr)
        site_boundary_pts = [
            [round(float(x), 2), round(float(y), 2), round(float(z), 2)]
            for (x, y), z in zip(ext_local, ext_z)
        ]

    # Terrain relief inside site
    if site_poly_local is not None:
        minx, miny, maxx, maxy = site_poly_local.bounds
        site_zs = [
            p[2]
            for p in gc_local
            if minx <= p[0] <= maxx and miny <= p[1] <= maxy and site_poly_local.contains(Point(p[0], p[1]))
        ]
    else:
        site_zs = gc_local[:, 2].tolist()
    site_relief = float(max(site_zs) - min(site_zs)) if site_zs else float(gc_local[:, 2].ptp())

    # Build DEM grid around site boundary (+120m context margin)
    if site_poly_local is not None:
        b_minx, b_miny, b_maxx, b_maxy = site_poly_local.bounds
        pad = 120.0
        gx_min = max(float(gc_local[:, 0].min()), b_minx - pad)
        gx_max = min(float(gc_local[:, 0].max()), b_maxx + pad)
        gy_min = max(float(gc_local[:, 1].min()), b_miny - pad)
        gy_max = min(float(gc_local[:, 1].max()), b_maxy + pad)
    else:
        gx_min, gx_max = float(gc_local[:, 0].min()), float(gc_local[:, 0].max())
        gy_min, gy_max = float(gc_local[:, 1].min()), float(gc_local[:, 1].max())

    terrain_grid = terrain_field.build_grid(gx_min, gx_max, gy_min, gy_max, step_m=7.0)

    # 3. Extract context layers: road centerlines, road redlines, municipal roads, contours, green lines
    raw_centerlines: list[LineString] = []
    road_redlines: list[LineString] = []
    municipal_roads: list[LineString] = []
    green_lines: list[LineString] = []
    municipal_labels: list[TextAnchor] = []
    contours: list[ContourLine] = []

    for e in msp:
        lyr = e.dxf.layer
        etype = e.dxftype()
        if lyr == "00-RD-中心线":
            ls = _entity_to_local_linestring(e, origin_x, origin_y, flatten_dist=0.2)
            if ls is not None:
                raw_centerlines.append(ls)
        elif lyr == "00-RD-红线":
            ls = _entity_to_local_linestring(e, origin_x, origin_y, flatten_dist=0.5)
            if ls is not None:
                road_redlines.append(ls)
        elif lyr == "道路":
            if etype in ("MTEXT", "TEXT"):
                txt = e.plain_text().strip() if etype == "MTEXT" else e.dxf.text.strip()
                if txt:
                    lx = float(e.dxf.insert.x) - origin_x
                    ly = float(e.dxf.insert.y) - origin_y
                    lz = terrain_field.sample_z(lx, ly)
                    municipal_labels.append(
                        TextAnchor(text=txt, x=round(lx, 2), y=round(ly, 2), z=round(lz, 2))
                    )
            else:
                ls = _entity_to_local_linestring(e, origin_x, origin_y, flatten_dist=1.0)
                if ls is not None:
                    municipal_roads.append(ls)
        elif lyr == "0绿化":
            ls = _entity_to_local_linestring(e, origin_x, origin_y, flatten_dist=0.6)
            if ls is not None:
                green_lines.append(ls)
        elif lyr == "dxt" and etype in ("POLYLINE", "LWPOLYLINE"):
            elev = getattr(e.dxf, "elevation", 0.0)
            if hasattr(elev, "z"):
                elev = float(elev.z)
            elif isinstance(elev, (tuple, list)):
                elev = float(elev[2]) if len(elev) > 2 else 0.0
            else:
                elev = float(elev)
            # Keep clean integer 1m contours inside site+buffer elevation band
            if 50.0 <= elev <= 125.0 and abs(elev - round(elev)) < 0.02:
                ls = _entity_to_local_linestring(e, origin_x, origin_y, flatten_dist=1.5)
                if ls is not None and ls.length >= 12.0:
                    # Clip/filter to grid bounding box
                    minx, miny, maxx, maxy = ls.bounds
                    if maxx >= gx_min and minx <= gx_max and maxy >= gy_min and miny <= gy_max:
                        simp = ls.simplify(1.2, preserve_topology=False)
                        pts = [[round(c[0], 1), round(c[1], 1)] for c in simp.coords]
                        if len(pts) >= 2:
                            z_int = round(elev)
                            contours.append(
                                ContourLine(
                                    z=float(z_int),
                                    major=(z_int % 5 == 0),
                                    points=pts,
                                )
                            )

    # 4. Build cleaned planar road network topology + corridors
    nodes, edges, corridors = build_clean_road_topology(
        raw_centerlines_local=raw_centerlines,
        road_redlines_local=road_redlines,
        municipal_roads_local=municipal_roads,
        municipal_labels=municipal_labels,
        site_boundary_poly=site_poly_local,
        terrain=terrain_field,
        origin_x=origin_x,
        origin_y=origin_y,
    )

    # 5. Extract & deduplicate 168 DM-标高 (室外标高 blocks) and match onto road network vs site pads
    raw_dm: list[tuple[float, float, float]] = []
    for e in msp.query('INSERT[layer=="DM-标高"]'):
        lx = float(e.dxf.insert.x) - origin_x
        ly = float(e.dxf.insert.y) - origin_y
        val = None
        for att in e.attribs:
            m = re.search(r"[-+]?\d+(?:\.\d+)?", att.dxf.text.strip())
            if m:
                val = float(m.group(0))
                break
        if val is not None and 20.0 < val < 300.0:
            # Deduplicate co-located identical blocks (< 0.1m)
            if not any(math.hypot(lx - ox, ly - oy) < 0.1 for ox, oy, _ in raw_dm):
                raw_dm.append((lx, ly, val))

    edge_lines = {e.id: LineString(e.points) for e in edges}
    node_map = {n.id: n for n in nodes}

    # Match DM-标高 strictly onto road nodes (<= 5.0m) or intermediate road centerline (<= 3.5m)
    matched_node_dm: dict[str, tuple[float, float, float, float]] = {}  # nid -> (dist, x, y, z)
    edge_pis: list[tuple[str, float, float, float, float]] = []  # (eid, s, x, y, z)
    site_pads: list[SitePadElevation] = []

    for idx, (lx, ly, dz) in enumerate(raw_dm):
        pt = Point(lx, ly)
        # First check closest topology node within 5.0m
        best_nid = None
        best_nd = 5.01
        for n in nodes:
            d = math.hypot(n.x - lx, n.y - ly)
            if d < best_nd:
                best_nd = d
                best_nid = n.id

        # Also check closest road edge
        best_eid = None
        best_ed = 1e9
        for e in edges:
            d = edge_lines[e.id].distance(pt)
            if d < best_ed:
                best_ed = d
                best_eid = e.id

        if best_nid is not None and best_ed <= 4.5:
            prev = matched_node_dm.get(best_nid)
            if prev is None or best_nd < prev[0]:
                matched_node_dm[best_nid] = (best_nd, lx, ly, dz)
        elif best_eid is not None and best_ed <= 3.5:
            ls = edge_lines[best_eid]
            s_proj = float(ls.project(pt))
            # If very close to edge start/end, snap to endpoint node
            e_obj = next(e for e in edges if e.id == best_eid)
            if s_proj <= 4.0:
                prev = matched_node_dm.get(e_obj.u)
                if prev is None:
                    matched_node_dm[e_obj.u] = (best_ed, lx, ly, dz)
            elif s_proj >= ls.length - 4.0:
                prev = matched_node_dm.get(e_obj.v)
                if prev is None:
                    matched_node_dm[e_obj.v] = (best_ed, lx, ly, dz)
            else:
                proj_pt = ls.interpolate(s_proj)
                edge_pis.append((best_eid, s_proj, float(proj_pt.x), float(proj_pt.y), dz))
        else:
            tz = round(terrain_field.sample_z(lx, ly), 3)
            nearest_s = (
                round(float(edge_lines[best_eid].project(pt)), 2) if best_eid is not None else None
            )
            site_pads.append(
                SitePadElevation(
                    id=f"PAD{len(site_pads) + 1:03d}",
                    x=round(lx, 2),
                    y=round(ly, 2),
                    world_x=round(lx + origin_x, 2),
                    world_y=round(ly + origin_y, 2),
                    design_z=round(dz, 3),
                    terrain_z=tz,
                    cut_fill_m=round(dz - tz, 3),
                    nearest_edge_id=best_eid,
                    nearest_station_m=nearest_s,
                    dist_to_road_m=round(float(best_ed), 2) if best_eid is not None else None,
                )
            )

    # Assemble CAD ControlPoints
    cad_control_points: list[ControlPoint] = []
    for nid, (_, _, _, dz) in sorted(matched_node_dm.items(), key=lambda kv: int(kv[0][1:])):
        n = node_map[nid]
        cad_control_points.append(
            ControlPoint(
                id=f"CP_{nid}",
                kind="node",
                node_id=nid,
                x=n.x,
                y=n.y,
                terrain_z=n.terrain_z,
                design_z=round(dz, 3),
                orig_design_z=round(dz, 3),
                source="cad",
                locked=n.is_municipal_gate,  # Auto-protect municipal tie-in gates by default (unlockable)
                label=n.gate_label or nid,
            )
        )

    for idx, (eid, s_proj, px, py, dz) in enumerate(
        sorted(edge_pis, key=lambda x: (x[0], x[1]))
    ):
        tz = round(terrain_field.sample_z(px, py), 3)
        cad_control_points.append(
            ControlPoint(
                id=f"CP_{eid}_P{idx + 1}",
                kind="edge_pi",
                edge_id=eid,
                station_m=round(s_proj, 2),
                x=round(px, 3),
                y=round(py, 3),
                terrain_z=tz,
                design_z=round(dz, 3),
                orig_design_z=round(dz, 3),
                source="cad",
                locked=False,
                label=f"{eid} 变坡点",
            )
        )

    # Drape 3D context polylines onto terrain cleanly
    def drape_lines(lines: list[LineString], max_simp: float = 0.8) -> list[list[list[float]]]:
        out: list[list[list[float]]] = []
        for ls in lines:
            minx, miny, maxx, maxy = ls.bounds
            if maxx < gx_min or minx > gx_max or maxy < gy_min or miny > gy_max:
                continue
            simp = ls.simplify(max_simp, preserve_topology=False)
            coords = np.array(simp.coords, dtype=np.float64)
            if len(coords) < 2:
                continue
            zs = terrain_field.sample_z_array(coords[:, :2])
            out.append(
                [
                    [round(float(c[0]), 2), round(float(c[1]), 2), round(float(z), 2)]
                    for c, z in zip(coords, zs)
                ]
            )
        return out

    context = ContextLayers(
        site_boundary=site_boundary_pts,
        site_area_m2=round(site_area_m2, 1),
        site_perimeter_m=round(site_perimeter_m, 1),
        road_edges=drape_lines(road_redlines, max_simp=0.5),
        municipal_roads=drape_lines(municipal_roads, max_simp=1.5),
        municipal_labels=municipal_labels,
        green_lines=drape_lines(green_lines, max_simp=0.8),
        contours=contours,
    )

    meta = ProjectMeta(
        id=PROJECT_META["id"],
        name=PROJECT_META["name"],
        subtitle=PROJECT_META["subtitle"],
        location=PROJECT_META["location"],
        crs_note=PROJECT_META["crs_note"],
        source_file=source_path.name,
        origin_x=round(origin_x, 3),
        origin_y=round(origin_y, 3),
        terrain_point_count=int(len(gc_local)),
        terrain_site_point_count=int(len(site_zs)),
        terrain_relief_m=round(site_relief, 2),
        dm_total_count=len(raw_dm),
        dm_road_matched_count=len(cad_control_points),
        dm_site_pad_count=len(site_pads),
    )

    return ParsedCampusState(
        meta=meta,
        terrain_field=terrain_field,
        terrain_grid=terrain_grid,
        context=context,
        nodes=nodes,
        edges=edges,
        corridors=corridors,
        cad_control_points=cad_control_points,
        site_pads=site_pads,
    )
