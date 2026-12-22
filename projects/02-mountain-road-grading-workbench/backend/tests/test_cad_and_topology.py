from __future__ import annotations

import pytest

from app.api.routes import get_campus_state
from app.config import DEFAULT_SNAPSHOT_PATH


@pytest.fixture(scope="module")
def campus():
    assert DEFAULT_SNAPSHOT_PATH.is_file(), "Desensitized site snapshot JSON missing"
    return get_campus_state()


def test_terrain_cleaned_no_outliers(campus):
    assert campus.meta.terrain_point_count > 9000
    assert campus.meta.terrain_site_point_count > 2000
    assert 50.0 < campus.meta.terrain_relief_m < 80.0
    # Relative local elevation datum (national height datum shifted & desensitized)
    assert campus.terrain_grid.z_min > 0.0
    assert campus.terrain_grid.z_max < 90.0
    assert len(campus.context.contours) > 500


def test_desensitization_invariants(campus):
    # Origin & absolute geodetic coordinates must be zeroed out
    assert campus.meta.origin_x == 0.0
    assert campus.meta.origin_y == 0.0
    for nd in campus.nodes:
        assert nd.world_x == nd.x
        assert nd.world_y == nd.y
    for pad in campus.site_pads:
        assert pad.world_x == pad.x
        assert pad.world_y == pad.y


def test_dm_elevations_parsed_and_deduplicated(campus):
    assert campus.meta.dm_total_count >= 165
    assert campus.meta.dm_road_matched_count >= 30
    assert campus.meta.dm_site_pad_count >= 120
    for cp in campus.cad_control_points:
        assert 0.0 < cp.design_z < 80.0
        assert cp.orig_design_z == cp.design_z


def test_road_topology_single_connected_no_slivers(campus):
    assert len(campus.nodes) >= 40
    assert len(campus.edges) >= 50
    assert len(campus.corridors) >= 10
    # Zero degenerate slivers
    for edge in campus.edges:
        assert edge.length_m >= 2.0, f"Sliver edge leaked: {edge.id} len={edge.length_m}"
        assert 3.0 <= edge.width_m <= 25.0

    # Verify entire road graph is a SINGLE connected component
    adj = {n.id: [] for n in campus.nodes}
    for e in campus.edges:
        adj[e.u].append(e.v)
        adj[e.v].append(e.u)
    visited = set()
    stack = [campus.nodes[0].id]
    while stack:
        cur = stack.pop()
        if cur in visited:
            continue
        visited.add(cur)
        stack.extend(adj[cur])
    assert len(visited) == len(campus.nodes), "Road graph should be a single connected component"

    # At least one municipal gate detected
    gates = [n for n in campus.nodes if n.is_municipal_gate]
    assert len(gates) >= 1
