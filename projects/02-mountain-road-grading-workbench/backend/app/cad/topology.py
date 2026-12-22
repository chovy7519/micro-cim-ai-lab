from __future__ import annotations

import math
from collections import defaultdict
from typing import Any

import numpy as np
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import snap, unary_union

from app.kernel.schema import (
    ProfileSample,
    RoadCorridor,
    RoadEdge,
    RoadNode,
    RoadTier,
    TextAnchor,
)
from app.kernel.terrain_field import ContinuousTerrainField


def _tier_from_width(width_m: float) -> RoadTier:
    if width_m >= 12.0:
        return "arterial"
    if width_m >= 7.0:
        return "secondary"
    return "branch"


def _snap_and_node_lines(raw_lines: list[LineString], snap_tol: float = 0.8) -> list[LineString]:
    """Snap near-touching CAD centerline endpoints and node all intersections cleanly."""
    if not raw_lines:
        return []

    # Step 1: Snap each line's endpoints onto nearby lines so tiny T-junction gaps close cleanly
    snapped: list[LineString] = []
    merged_ref = unary_union(raw_lines)
    for line in raw_lines:
        if line.length < 0.1:
            continue
        s_line = snap(line, merged_ref, snap_tol)
        snapped.append(s_line)

    # Step 2: Node all intersections via unary_union
    noded = unary_union(snapped)
    if noded.geom_type == "LineString":
        geoms = [noded]
    elif noded.geom_type == "MultiLineString":
        geoms = list(noded.geoms)
    else:
        geoms = [g for g in getattr(noded, "geoms", []) if g.geom_type == "LineString"]

    # Step 3: Filter out 0m degenerate slivers
    return [g for g in geoms if g.length >= 0.15]


def _compute_terrain_slopes(samples: list[ProfileSample], window_m: float = 15.0) -> tuple[float, float]:
    """Return (end_to_end_grade_pct, max_local_window_grade_pct) along terrain samples."""
    if len(samples) < 2:
        return 0.0, 0.0
    total_len = samples[-1].s - samples[0].s
    if total_len < 1e-3:
        return 0.0, 0.0

    end_grade = abs(samples[-1].z_terrain - samples[0].z_terrain) / total_len * 100.0
    if total_len <= window_m * 1.1:
        return round(end_grade, 2), round(end_grade, 2)

    max_local = end_grade
    s_arr = np.array([p.s for p in samples])
    z_arr = np.array([p.z_terrain for p in samples])

    # Sliding window of ~window_m across densely sampled terrain
    n = len(samples)
    j = 0
    for i in range(n):
        while j < n - 1 and (s_arr[j] - s_arr[i]) < window_m:
            j += 1
        ds = s_arr[j] - s_arr[i]
        if ds >= min(window_m * 0.6, total_len * 0.5):
            g = abs(z_arr[j] - z_arr[i]) / ds * 100.0
            if g > max_local:
                max_local = g

    return round(float(end_grade), 2), round(float(max_local), 2)


def _direction_at_endpoint(pts: list[list[float]], at_start: bool) -> tuple[float, float]:
    """Unit tangent vector pointing AWAY from the chosen endpoint into the edge."""
    if len(pts) < 2:
        return (1.0, 0.0)
    if at_start:
        dx = pts[1][0] - pts[0][0]
        dy = pts[1][1] - pts[0][1]
    else:
        dx = pts[-2][0] - pts[-1][0]
        dy = pts[-2][1] - pts[-1][1]
    norm = math.hypot(dx, dy)
    if norm < 1e-9:
        return (1.0, 0.0)
    return (dx / norm, dy / norm)


def build_clean_road_topology(
    raw_centerlines_local: list[LineString],
    road_redlines_local: list[LineString],
    municipal_roads_local: list[LineString],
    municipal_labels: list[TextAnchor],
    site_boundary_poly: Polygon | None,
    terrain: ContinuousTerrainField,
    origin_x: float,
    origin_y: float,
    sliver_contract_m: float = 2.5,
) -> tuple[list[RoadNode], list[RoadEdge], list[RoadCorridor]]:
    """Build a topologically clean, sliver-free campus road graph + continuous corridors."""
    noded_segs = _snap_and_node_lines(raw_centerlines_local, snap_tol=0.8)

    # Cluster initial endpoints within 0.6m
    raw_nodes: list[list[float]] = []

    def get_raw_node(xy: tuple[float, float], tol: float = 0.6) -> int:
        for idx, (nx, ny) in enumerate(raw_nodes):
            if math.hypot(nx - xy[0], ny - xy[1]) <= tol:
                return idx
        raw_nodes.append([xy[0], xy[1]])
        return len(raw_nodes) - 1

    raw_edges: list[tuple[int, int, LineString]] = []
    for seg in noded_segs:
        u = get_raw_node(seg.coords[0][:2])
        v = get_raw_node(seg.coords[-1][:2])
        if u == v and seg.length < 3.0:
            continue
        raw_edges.append((u, v, seg))

    # Union-Find to contract micro-sliver edges (< sliver_contract_m) cleanly into unified junctions
    parent = list(range(len(raw_nodes)))

    def find(a: int) -> int:
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    def union(a: int, b: int) -> None:
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra

    for u, v, seg in raw_edges:
        if seg.length < sliver_contract_m:
            union(u, v)

    # Compute merged node coordinates as centroids of merged clusters
    cluster_pts: dict[int, list[list[float]]] = defaultdict(list)
    for idx, pt in enumerate(raw_nodes):
        cluster_pts[find(idx)].append(pt)

    cluster_to_nid: dict[int, str] = {}
    node_xy_map: dict[str, tuple[float, float]] = {}
    # Stable spatial sort (west-to-east, south-to-north) for reproducible node IDs
    sorted_clusters = sorted(
        cluster_pts.items(),
        key=lambda kv: (
            round(sum(p[0] for p in kv[1]) / len(kv[1]), 1),
            round(sum(p[1] for p in kv[1]) / len(kv[1]), 1),
        ),
    )
    for idx, (root, pts) in enumerate(sorted_clusters):
        nid = f"N{idx + 1:02d}"
        cx = sum(p[0] for p in pts) / len(pts)
        cy = sum(p[1] for p in pts) / len(pts)
        cluster_to_nid[root] = nid
        node_xy_map[nid] = (cx, cy)

    # Rebuild cleaned edges with snapped endpoint coords & deduplicated parallel slivers
    red_union = unary_union(road_redlines_local) if road_redlines_local else None
    muni_union = unary_union(municipal_roads_local) if municipal_roads_local else None

    clean_edge_Drafts: list[dict[str, Any]] = []
    seen_geom_keys: set[tuple[str, str, int]] = set()
    for u_raw, v_raw, seg in raw_edges:
        if seg.length < sliver_contract_m:
            continue
        nu = cluster_to_nid[find(u_raw)]
        nv = cluster_to_nid[find(v_raw)]
        if nu == nv and seg.length < 5.0:
            continue

        coords = [[float(c[0]), float(c[1])] for c in seg.coords]
        coords[0] = [node_xy_map[nu][0], node_xy_map[nu][1]]
        coords[-1] = [node_xy_map[nv][0], node_xy_map[nv][1]]
        ls = LineString(coords)
        if ls.length < 1.0:
            continue

        # Deduplicate exact duplicate centerlines
        ekey = (min(nu, nv), max(nu, nv), int(round(ls.length)))
        if ekey in seen_geom_keys:
            continue
        seen_geom_keys.add(ekey)

        # Estimate road width from 00-RD-红线 using median of 3 interior samples
        width_m = 8.0
        if red_union is not None:
            hw_samples = []
            for frac in (0.25, 0.5, 0.75):
                mp = ls.interpolate(frac, normalized=True)
                d = red_union.distance(mp)
                if 1.5 <= d <= 15.0:
                    hw_samples.append(d * 2.0)
            if hw_samples:
                width_m = round(float(np.median(hw_samples)), 1)

        clean_edge_Drafts.append(
            {
                "u": nu,
                "v": nv,
                "ls": ls,
                "coords": coords,
                "width_m": width_m,
            }
        )

    # Sort edges stably by midpoint for deterministic IDs
    clean_edge_Drafts.sort(
        key=lambda d: (round(d["ls"].centroid.x, 1), round(d["ls"].centroid.y, 1))
    )

    # Recompute degrees and prune isolated unused nodes
    deg: dict[str, int] = defaultdict(int)
    for d in clean_edge_Drafts:
        deg[d["u"]] += 1
        deg[d["v"]] += 1

    # Detect municipal gates (nodes near municipal roads or site boundary exits)
    road_nodes: list[RoadNode] = []
    active_nids = sorted(deg.keys(), key=lambda s: int(s[1:]))
    for nid in active_nids:
        nx, ny = node_xy_map[nid]
        pt = Point(nx, ny)
        tz = round(terrain.sample_z(nx, ny), 3)
        is_gate = False
        gate_label = None
        if muni_union is not None and muni_union.distance(pt) <= 22.0 and deg[nid] <= 2:
            is_gate = True
        elif site_boundary_poly is not None and site_boundary_poly.exterior.distance(pt) <= 18.0 and deg[nid] == 1:
            is_gate = True

        if is_gate and municipal_labels:
            # Find nearest named municipal road label (skip '绿化带边线')
            named_lbls = [l for l in municipal_labels if "绿化" not in l.text]
            if named_lbls:
                nearest = min(named_lbls, key=lambda l: math.hypot(l.x - nx, l.y - ny))
                if math.hypot(nearest.x - nx, nearest.y - ny) < 700.0:
                    gate_label = f"{nearest.text}接入口"
                else:
                    gate_label = "校园出入口"
            else:
                gate_label = "校园出入口"

        road_nodes.append(
            RoadNode(
                id=nid,
                x=round(nx, 3),
                y=round(ny, 3),
                world_x=round(nx + origin_x, 3),
                world_y=round(ny + origin_y, 3),
                terrain_z=tz,
                degree=deg[nid],
                is_municipal_gate=is_gate,
                gate_label=gate_label,
            )
        )

    # Guarantee at least 1 gate node exists (fallback: lowest elevation degree-1 boundary node)
    if not any(n.is_municipal_gate for n in road_nodes) and road_nodes:
        fallback = min(road_nodes, key=lambda n: (n.degree > 1, n.terrain_z))
        fallback.is_municipal_gate = True
        fallback.gate_label = "主出入口"

    # Build RoadEdge objects with dense 3m terrain profile sampling
    road_edges: list[RoadEdge] = []
    for idx, d in enumerate(clean_edge_Drafts):
        eid = f"E{idx + 1:02d}"
        ls: LineString = d["ls"]
        length_m = float(ls.length)
        n_steps = max(2, int(math.ceil(length_m / 3.0)))
        ss = np.linspace(0.0, length_m, n_steps + 1)
        xy_samples = np.array([ls.interpolate(float(s)).coords[0][:2] for s in ss])
        z_samples = terrain.sample_z_array(xy_samples)
        samples = [
            ProfileSample(
                s=round(float(s), 2),
                x=round(float(xy[0]), 3),
                y=round(float(xy[1]), 3),
                z_terrain=round(float(z), 3),
            )
            for s, xy, z in zip(ss, xy_samples, z_samples)
        ]
        end_g, max_loc_g = _compute_terrain_slopes(samples, window_m=15.0)
        tier = _tier_from_width(d["width_m"])

        # Simplify rendering points slightly (0.15m tolerance) while keeping endpoints exact
        simp_ls = ls.simplify(0.15, preserve_topology=True)
        pts_out = [[round(c[0], 3), round(c[1], 3)] for c in simp_ls.coords]
        pts_out[0] = [round(d["coords"][0][0], 3), round(d["coords"][0][1], 3)]
        pts_out[-1] = [round(d["coords"][-1][0], 3), round(d["coords"][-1][1], 3)]

        road_edges.append(
            RoadEdge(
                id=eid,
                u=d["u"],
                v=d["v"],
                length_m=round(length_m, 2),
                width_m=d["width_m"],
                default_tier=tier,
                tier=tier,
                corridor_id="",
                points=pts_out,
                samples=samples,
                terrain_end_grade_pct=end_g,
                terrain_max_local_grade_pct=max_loc_g,
            )
        )

    # Chain edges into continuous Corridors by smallest deflection angle + width similarity
    corridors = _chain_corridors(road_nodes, road_edges)
    return road_nodes, road_edges, corridors


def _chain_corridors(
    nodes: list[RoadNode], edges: list[RoadEdge]
) -> list[RoadCorridor]:
    """Group road edges into intuitive continuous corridors (R01, R02, ...) for longitudinal profiling."""
    edge_map = {e.id: e for e in edges}
    node_map = {n.id: n for n in nodes}
    incident: dict[str, list[str]] = defaultdict(list)
    for e in edges:
        incident[e.u].append(e.id)
        incident[e.v].append(e.id)

    assigned: set[str] = set()
    # Process wider / arterial roads first so main campus spines stay unbroken
    ordered_eids = sorted(
        [e.id for e in edges],
        key=lambda eid: (-edge_map[eid].width_m, -edge_map[eid].length_m),
    )

    def pick_best_next(curr_eid: str, curr_node: str, used_in_chain: set[str]) -> str | None:
        curr_e = edge_map[curr_eid]
        # Incoming vector pointing INTO curr_node = opposite of vector pointing AWAY from curr_node
        at_start = curr_e.u == curr_node
        vx, vy = _direction_at_endpoint(curr_e.points, at_start=at_start)
        in_x, in_y = -vx, -vy  # travel direction arriving at curr_node

        best_eid = None
        best_score = -1e9
        for cand_eid in incident[curr_node]:
            if cand_eid in assigned or cand_eid in used_in_chain or cand_eid == curr_eid:
                continue
            cand_e = edge_map[cand_eid]
            cand_at_start = cand_e.u == curr_node
            out_x, out_y = _direction_at_endpoint(cand_e.points, at_start=cand_at_start)
            cos_theta = max(-1.0, min(1.0, in_x * out_x + in_y * out_y))
            angle_deg = math.degrees(math.acos(cos_theta))
            if angle_deg > 62.0:
                continue
            width_pen = abs(cand_e.width_m - curr_e.width_m) * 0.08
            score = cos_theta - width_pen
            if score > best_score:
                best_score = score
                best_eid = cand_eid
        return best_eid

    raw_corridors: list[tuple[list[str], list[int], list[str]]] = []

    for seed_eid in ordered_eids:
        if seed_eid in assigned:
            continue
        seed_e = edge_map[seed_eid]
        chain_eids = [seed_eid]
        chain_dirs = [1]  # +1 means u -> v
        chain_nodes = [seed_e.u, seed_e.v]
        used_local = {seed_eid}

        # Extend forward from tail node
        while True:
            tail_node = chain_nodes[-1]
            nxt = pick_best_next(chain_eids[-1], tail_node, used_local)
            if nxt is None:
                break
            ne = edge_map[nxt]
            d = 1 if ne.u == tail_node else -1
            other = ne.v if d == 1 else ne.u
            if other in chain_nodes and len(chain_nodes) > 2:
                # Allow closing a clean loop once, then stop
                chain_eids.append(nxt)
                chain_dirs.append(d)
                chain_nodes.append(other)
                used_local.add(nxt)
                break
            chain_eids.append(nxt)
            chain_dirs.append(d)
            chain_nodes.append(other)
            used_local.add(nxt)

        # Extend backward from head node
        while True:
            head_node = chain_nodes[0]
            prv = pick_best_next(chain_eids[0], head_node, used_local)
            if prv is None:
                break
            pe = edge_map[prv]
            d = 1 if pe.v == head_node else -1
            other = pe.u if d == 1 else pe.v
            if other in chain_nodes:
                break
            chain_eids.insert(0, prv)
            chain_dirs.insert(0, d)
            chain_nodes.insert(0, other)
            used_local.add(prv)

        assigned.update(chain_eids)
        raw_corridors.append((chain_eids, chain_dirs, chain_nodes))

    # Sort corridors by avg width desc, total length desc
    raw_corridors.sort(
        key=lambda item: (
            -sum(edge_map[eid].width_m * edge_map[eid].length_m for eid in item[0])
            / max(sum(edge_map[eid].length_m for eid in item[0]), 1.0),
            -sum(edge_map[eid].length_m for eid in item[0]),
        )
    )

    tier_cn = {
        "arterial": "主干道",
        "secondary": "次干道",
        "branch": "支路",
        "pedestrian": "步行道",
    }

    corridors: list[RoadCorridor] = []
    for idx, (ceids, cdirs, cnodes) in enumerate(raw_corridors):
        cid = f"R{idx + 1:02d}"
        tot_len = sum(edge_map[eid].length_m for eid in ceids)
        avg_w = (
            sum(edge_map[eid].width_m * edge_map[eid].length_m for eid in ceids)
            / max(tot_len, 1.0)
        )
        tier = _tier_from_width(avg_w)
        has_gate = any(node_map[nid].is_municipal_gate for nid in cnodes if nid in node_map)
        gate_names = [
            node_map[nid].gate_label
            for nid in cnodes
            if nid in node_map and node_map[nid].is_municipal_gate and node_map[nid].gate_label
        ]
        suffix = f" ({gate_names[0].replace('接入口', '')}线)" if gate_names else ""
        cname = f"{cid} · {tier_cn[tier]}{suffix}"

        for eid in ceids:
            edge_map[eid].corridor_id = cid

        corridors.append(
            RoadCorridor(
                id=cid,
                name=cname,
                edge_ids=ceids,
                edge_directions=cdirs,
                node_ids=cnodes,
                total_length_m=round(tot_len, 2),
                tier=tier,
                avg_width_m=round(avg_w, 1),
                has_municipal_gate=has_gate,
            )
        )

    return corridors
