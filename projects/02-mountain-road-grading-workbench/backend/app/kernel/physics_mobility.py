from __future__ import annotations

import heapq
from collections import defaultdict

from app.kernel.schema import (
    MobilityNodeReach,
    MobilityReport,
    RoadEdge,
    RoadNode,
    RuleEngineConfig,
    SubSegmentEval,
)


def evaluate_mobility_physics(
    nodes: list[RoadNode],
    edges: list[RoadEdge],
    subsegments: list[SubSegmentEval],
    rules: RuleEngineConfig,
) -> MobilityReport:
    """Physics Evaluator #4: Gate-seeded fire-truck, wheelchair, and bike reachability field."""
    edge_subs: dict[str, list[SubSegmentEval]] = defaultdict(list)
    for sub in subsegments:
        edge_subs[sub.edge_id].append(sub)

    # Aggregate passability & climb-energy cost per edge
    edge_fire: dict[str, bool] = {}
    edge_wheel: dict[str, bool] = {}
    edge_bike: dict[str, bool] = {}
    edge_effort: dict[str, float] = {}

    for edge in edges:
        subs = edge_subs.get(edge.id, [])
        if not subs:
            edge_fire[edge.id] = True
            edge_wheel[edge.id] = True
            edge_bike[edge.id] = True
            edge_effort[edge.id] = edge.length_m
            continue

        edge_fire[edge.id] = all(s.fire_pass for s in subs)
        edge_wheel[edge.id] = all(s.wheelchair_pass for s in subs)
        edge_bike[edge.id] = all(
            (s.abs_grade_pct if s.mode == "designed" else max(s.abs_grade_pct, s.terrain_max_local_grade_pct))
            <= rules.bike_comfort_grade_pct + 1e-4
            for s in subs
        )
        edge_effort[edge.id] = sum(s.length_m * s.climb_energy_index for s in subs)

    gate_ids = [n.id for n in nodes if n.is_municipal_gate]
    if not gate_ids and nodes:
        gate_ids = [nodes[0].id]

    adj: dict[str, list[tuple[str, RoadEdge]]] = defaultdict(list)
    for edge in edges:
        adj[edge.u].append((edge.v, edge))
        adj[edge.v].append((edge.u, edge))

    def bfs_reachable(pass_map: dict[str, bool]) -> set[str]:
        vis = set(gate_ids)
        stack = list(gate_ids)
        while stack:
            cur = stack.pop()
            for nb, e in adj[cur]:
                if nb not in vis and pass_map.get(e.id, False):
                    vis.add(nb)
                    stack.append(nb)
        return vis

    fire_reach = bfs_reachable(edge_fire)
    wheel_reach = bfs_reachable(edge_wheel)
    bike_reach = bfs_reachable(edge_bike)

    # Dijkstra from gates for distance & climb-energy cost
    dist_map: dict[str, float] = {g: 0.0 for g in gate_ids}
    effort_map: dict[str, float] = {g: 0.0 for g in gate_ids}
    pq: list[tuple[float, float, str]] = [(0.0, 0.0, g) for g in gate_ids]
    while pq:
        eff, dst, cur = heapq.heappop(pq)
        if eff > effort_map.get(cur, 1e18) + 1e-6:
            continue
        for nb, e in adj[cur]:
            neff = eff + edge_effort[e.id]
            ndst = dst + e.length_m
            if neff < effort_map.get(nb, 1e18) - 1e-6:
                effort_map[nb] = neff
                dist_map[nb] = ndst
                heapq.heappush(pq, (neff, ndst, nb))

    # Identify exact wheelchair bottleneck edges: one end reachable, the other blocked
    bottlenecks: list[str] = []
    for edge in edges:
        u_in = edge.u in wheel_reach
        v_in = edge.v in wheel_reach
        if not edge_wheel[edge.id] and (u_in != v_in):
            bottlenecks.append(edge.id)

    n_total = max(len(nodes), 1)
    node_reach: dict[str, MobilityNodeReach] = {}
    for n in nodes:
        node_reach[n.id] = MobilityNodeReach(
            node_id=n.id,
            fire_reachable=(n.id in fire_reach),
            wheelchair_reachable=(n.id in wheel_reach),
            bike_comfortable=(n.id in bike_reach),
            dist_from_gate_m=round(dist_map[n.id], 1) if n.id in dist_map else None,
            effort_cost=round(effort_map[n.id], 1) if n.id in effort_map else None,
        )

    return MobilityReport(
        gate_node_ids=gate_ids,
        fire_reach_pct=round(len(fire_reach) / n_total * 100.0, 1),
        wheelchair_reach_pct=round(len(wheel_reach) / n_total * 100.0, 1),
        bike_comfort_pct=round(len(bike_reach) / n_total * 100.0, 1),
        bottleneck_edge_ids=bottlenecks,
        node_reach=node_reach,
    )
