from __future__ import annotations

from collections import defaultdict

from app.kernel.schema import (
    ControlPoint,
    HydrologyReport,
    PondingTrap,
    RoadEdge,
    RoadNode,
    SubSegmentEval,
)


def evaluate_hydrology_physics(
    nodes: list[RoadNode],
    edges: list[RoadEdge],
    control_points: list[ControlPoint],
    subsegments: list[SubSegmentEval],
) -> HydrologyReport:
    """Physics Evaluator #2: Directed road stormwater runoff graph & V-sag ponding trap detector.

    Unlike 1D slope tables that only catch grades < 0.3%, this builds the exact directed flow
    topology across all junctions and vertical break points to catch V-shaped drainage bowls
    where 2+ downhill segments converge with zero downhill escape route.
    """
    node_map = {n.id: n for n in nodes}
    cp_map = {cp.id: cp for cp in control_points}
    edge_map = {e.id: e for e in edges}

    # Build directed flow graph over control-point vertices (both junction CPs and intermediate PIs)
    inflow_edges: dict[str, list[tuple[str, float]]] = defaultdict(list)  # target_cp -> [(src_cp, len)]
    outflow_edges: dict[str, list[tuple[str, float]]] = defaultdict(list)  # src_cp -> [(dst_cp, len)]
    designed_incident: dict[str, int] = defaultdict(int)
    flat_risk_count = 0

    for sub in subsegments:
        if sub.mode != "designed" or not sub.start_cp_id or not sub.end_cp_id:
            continue
        if sub.status == "drainage_warn":
            flat_risk_count += 1
        u_cp, v_cp = sub.start_cp_id, sub.end_cp_id
        designed_incident[u_cp] += 1
        designed_incident[v_cp] += 1

        if sub.flow_dir == 1:
            # u_cp -> v_cp (downhill)
            outflow_edges[u_cp].append((v_cp, sub.length_m))
            inflow_edges[v_cp].append((u_cp, sub.length_m))
        elif sub.flow_dir == -1:
            # v_cp -> u_cp (downhill)
            outflow_edges[v_cp].append((u_cp, sub.length_m))
            inflow_edges[u_cp].append((v_cp, sub.length_m))

    # Compute upstream runoff accumulation length for each CP via memoized DFS (cycle-safe)
    memo_up: dict[str, float] = {}

    def upstream_length(cp_id: str, visiting: set[str]) -> float:
        if cp_id in memo_up:
            return memo_up[cp_id]
        if cp_id in visiting:
            return 0.0
        visiting.add(cp_id)
        total = 0.0
        for src_id, seg_len in inflow_edges.get(cp_id, []):
            total += seg_len + upstream_length(src_id, visiting)
        visiting.remove(cp_id)
        memo_up[cp_id] = total
        return total

    ponding_traps: list[PondingTrap] = []
    outlet_node_ids: list[str] = []
    max_chain = 0.0

    for cp_id, inc_cnt in designed_incident.items():
        cp = cp_map.get(cp_id)
        if cp is None:
            continue
        in_cnt = len(inflow_edges.get(cp_id, []))
        out_cnt = len(outflow_edges.get(cp_id, []))
        up_len = upstream_length(cp_id, set())
        if up_len > max_chain:
            max_chain = up_len

        is_gate_or_boundary = False
        node_ref_id = cp.node_id or cp.id
        if cp.kind == "node" and cp.node_id and cp.node_id in node_map:
            nd = node_map[cp.node_id]
            if nd.is_municipal_gate or nd.degree <= 1:
                is_gate_or_boundary = True

        if out_cnt == 0 and in_cnt >= 1 and is_gate_or_boundary:
            outlet_node_ids.append(node_ref_id)
        elif out_cnt == 0 and in_cnt >= 2 and not is_gate_or_boundary:
            # True V-sag ponding bowl!
            severity = "high" if (in_cnt >= 3 or up_len >= 160.0) else "medium"
            kind_str = "交叉口" if cp.kind == "node" else "路段凹型变坡点"
            ponding_traps.append(
                PondingTrap(
                    node_id=node_ref_id,
                    cp_id=cp.id,
                    x=cp.x,
                    y=cp.y,
                    z=cp.design_z,
                    inflow_count=in_cnt,
                    outflow_count=0,
                    upstream_length_m=round(up_len, 1),
                    severity=severity,
                    reason=(
                        f"{kind_str}存在 V 型汇水陷阱：{in_cnt} 条道路向此下坡汇流"
                        f"（上游累计汇流 {up_len:.0f}m），无顺坡地面排出口，需调高标高或增设雨水收水口"
                    ),
                )
            )

    ponding_traps.sort(key=lambda t: (-t.upstream_length_m, -t.inflow_count))

    return HydrologyReport(
        ponding_traps=ponding_traps,
        flat_risk_count=flat_risk_count,
        outlet_node_ids=outlet_node_ids,
        max_runoff_chain_m=round(max_chain, 1),
    )
