from __future__ import annotations

import re

from app.kernel.evaluator import evaluate_all_physics
from app.kernel.prescription import auto_seed_mountain_corridor
from app.kernel.schema import (
    ControlPoint,
    IntentAction,
    IntentRequest,
    IntentResponse,
    OptimizeRequest,
    RoadCorridor,
    RoadEdge,
    RoadNode,
    RoadTier,
    RuleEngineConfig,
    SitePadElevation,
)
from app.kernel.solver import optimize_vertical_alignment


def compile_and_execute_intent(
    req: IntentRequest,
    nodes: list[RoadNode],
    edges: list[RoadEdge],
    corridors: list[RoadCorridor],
    site_pads: list[SitePadElevation],
    cad_baseline_cps: list[ControlPoint],
) -> IntentResponse:
    """Offline AI-Native Chinese Spatial Planning Intent Compiler.

    Compiles natural Chinese planning commands into deterministic, verifiable CIM operations
    (locking gates, tuning multi-tier rules, switching physics lenses, running QP optimization,
    triggering Pareto manifold, or running Mountain Auto-PI grading).
    """
    cmd = req.command.strip()
    if not cmd:
        return IntentResponse(
            understood=False,
            summary="请输入规划意图指令，例如：“锁定市政东大道入口，主干道压到 5%，按土方均衡优化”。",
            actions=[],
        )

    cps = [c.model_copy() for c in req.control_points]
    edge_tiers = dict(req.edge_tiers)
    rules = (req.rules or RuleEngineConfig()).model_copy(deep=True)
    node_map = {n.id: n for n in nodes}

    actions: list[IntentAction] = []
    switch_lens: str | None = None
    trigger_pareto = False
    focus_node_id: str | None = None
    ran_solver = False
    summaries: list[str] = []

    # 1. Reset baseline
    if any(k in cmd for k in ("恢复原始", "重置方案", "回到原始", "初始CAD")):
        cps = [c.model_copy() for c in cad_baseline_cps]
        edge_tiers = {e.id: e.default_tier for e in edges}
        rules = RuleEngineConfig()
        actions.append(IntentAction(type="reset_baseline", label="恢复原始 CAD 标高与默认规范"))
        summaries.append("已重置为原始 CAD 设计标高与默认国标配置")

    # 2. Switch spatial physics lens
    if any(k in cmd for k in ("雨水", "汇流", "内涝", "积水透镜", "水文")):
        switch_lens = "hydrology"
        actions.append(IntentAction(type="switch_lens", label="切换至「雨水汇流与凹点内涝」透镜", params={"lens": "hydrology"}))
        summaries.append("已切换三维视图至雨水汇流透镜")
    elif any(k in cmd for k in ("路地", "台地", "挡墙", "土方透镜", "场地衔接")):
        switch_lens = "geotech"
        actions.append(IntentAction(type="switch_lens", label="切换至「土方与路地衔接」透镜", params={"lens": "geotech"}))
        summaries.append("已切换三维视图至土方与路地衔接透镜")
    elif any(k in cmd for k in ("无障碍", "轮椅", "可达性", "消防可达", "能耗")):
        switch_lens = "mobility"
        actions.append(IntentAction(type="switch_lens", label="切换至「校园无障碍/消防可达性」透镜", params={"lens": "mobility"}))
        summaries.append("已切换三维视图至校园可达性透镜")
    elif any(k in cmd for k in ("纵坡透镜", "合规透镜", "坡度视图")):
        switch_lens = "slope"
        actions.append(IntentAction(type="switch_lens", label="切换至「纵坡合规」透镜", params={"lens": "slope"}))
        summaries.append("已切换三维视图至纵坡合规透镜")

    # 3. Lock / Unlock municipal gates (市政东大道 / 西南环山路 / 出入口 / 校门)
    if any(k in cmd for k in ("锁定", "固定")):
        want_east_ave = any(k in cmd for k in ("东大道", "市政东"))
        want_ring_rd = any(k in cmd for k in ("环山路", "西南"))
        want_all_gates = any(k in cmd for k in ("出入口", "校门", "市政", "接口")) or (
            not want_east_ave and not want_ring_rd and "所有" not in cmd
        )
        locked_names: list[str] = []
        for cp in cps:
            if cp.kind == "node" and cp.node_id and cp.node_id in node_map:
                nd = node_map[cp.node_id]
                if not nd.is_municipal_gate:
                    continue
                lbl = nd.gate_label or ""
                if (
                    (want_east_ave and "东大道" in lbl)
                    or (want_ring_rd and "环山路" in lbl)
                    or want_all_gates
                ):
                    cp.locked = True
                    locked_names.append(cp.label or cp.node_id)
        if locked_names:
            actions.append(
                IntentAction(
                    type="lock_gates",
                    label=f"锁定 {len(locked_names)} 处市政/校门接口标高",
                    params={"gates": locked_names},
                )
            )
            summaries.append(f"已锁定 {len(locked_names)} 处出入口标高（{', '.join(locked_names[:3])}）")

    # 4. Update road tier classifications (e.g., "6米以下支路设为步行无障碍")
    m_width_tier = re.search(r"(\d+(?:\.\d+)?)\s*米?以下.*?(步行|无障碍|慢行|支路)", cmd)
    if m_width_tier:
        w_lim = float(m_width_tier.group(1))
        target_tier: RoadTier = "pedestrian" if ("步行" in m_width_tier.group(2) or "无障碍" in m_width_tier.group(2)) else "branch"
        changed = 0
        for e in edges:
            if e.width_m <= w_lim + 0.05:
                edge_tiers[e.id] = target_tier
                changed += 1
        if changed > 0:
            actions.append(
                IntentAction(
                    type="update_tiers",
                    label=f"将 {changed} 段 ≤{w_lim:.0f}m 道路重分类为 {target_tier}",
                    params={"count": changed, "tier": target_tier},
                )
            )
            summaries.append(f"已将 {changed} 条路宽 ≤{w_lim:.0f}m 路段调整为「{rules.tiers[target_tier].label}」")

    # 5. Parse explicit grade limits (e.g., "主干道压到 5%", "最大坡度 6%", "控制在 5.5%")
    grade_matches = list(
        re.finditer(
            r"(主干道|次干道|消防|支路|步行|全校|全网|所有|纵坡|坡度)?[^\d%]{0,8}(\d+(?:\.\d+)?)\s*%",
            cmd,
        )
    )
    rule_changed_desc: list[str] = []
    for gm in grade_matches:
        ctx = gm.group(1) or ""
        val = float(gm.group(2))
        if val <= 0.1 or val > 15.0:
            continue
        # Ignore 0.3% when talking about drainage minimum
        if val < 1.0 and any(k in cmd for k in ("排水", "最小", "积水")):
            for t in rules.tiers.values():
                t.min_grade_pct = val
            rule_changed_desc.append(f"最小排水坡度={val:.1f}%")
            continue
        if "主干道" in ctx:
            rules.tiers["arterial"].max_grade_pct = val
            rules.tiers["arterial"].comfort_grade_pct = min(rules.tiers["arterial"].comfort_grade_pct, val)
            rule_changed_desc.append(f"主干道≤{val:.1f}%")
        elif "次干道" in ctx or "消防" in ctx:
            rules.tiers["secondary"].max_grade_pct = val
            rule_changed_desc.append(f"次干道≤{val:.1f}%")
        elif "支路" in ctx:
            rules.tiers["branch"].max_grade_pct = val
            rule_changed_desc.append(f"支路≤{val:.1f}%")
        elif "步行" in ctx:
            rules.tiers["pedestrian"].max_grade_pct = val
            rule_changed_desc.append(f"步行道≤{val:.1f}%")
        else:
            for t in rules.tiers.values():
                t.max_grade_pct = min(t.max_grade_pct, val) if val <= 8.0 else val
            rule_changed_desc.append(f"全网最大纵坡≤{val:.1f}%")

    # Parse max cut/fill depth constraint (e.g., "挖填不超过 4 米")
    max_cf_m: float | None = None
    m_cf = re.search(r"(?:挖填|挖深|填高|高差)[^\d]{0,6}(\d+(?:\.\d+)?)\s*米?", cmd)
    if m_cf:
        val_cf = float(m_cf.group(1))
        if 1.0 <= val_cf <= 15.0:
            max_cf_m = val_cf
            rule_changed_desc.append(f"挖填限值≤{val_cf:.1f}m")

    if rule_changed_desc:
        actions.append(
            IntentAction(
                type="update_rules",
                label="更新国标/自定义约束：" + "、".join(rule_changed_desc),
            )
        )
        summaries.append("约束更新：" + "、".join(rule_changed_desc))

    # 6. Mountain Auto-PI Smart Grading
    if any(k in cmd for k in ("智能分坡", "自动分坡", "自动补点", "山地分坡")):
        target_cid = req.active_corridor_id
        if not target_cid:
            # Pick steepest unmarked corridor automatically
            base_ev = evaluate_all_physics(
                nodes, edges, corridors, cps, site_pads, edge_tiers, rules, include_prescriptions=False
            )
            unmarked = [s for s in base_ev.subsegments if s.mode == "terrain_only"]
            if unmarked:
                steepest = max(unmarked, key=lambda s: s.terrain_max_local_grade_pct)
                target_cid = steepest.corridor_id
            elif corridors:
                target_cid = corridors[0].id

        if target_cid:
            tgt_g = min(rules.tiers["secondary"].max_grade_pct, 6.0)
            pi_res = auto_seed_mountain_corridor(
                corridor_id=target_cid,
                nodes=nodes,
                edges=edges,
                corridors=corridors,
                control_points=cps,
                site_pads=site_pads,
                edge_tiers=edge_tiers,
                rules=rules,
                target_max_grade_pct=tgt_g,
            )
            cps = pi_res.control_points
            ran_solver = True
            actions.append(
                IntentAction(
                    type="run_auto_pi",
                    label=f"对路线 {target_cid} 执行自适应智能分坡（新增 {pi_res.added_count} 点）",
                    params={"corridor_id": target_cid, "added": pi_res.added_count},
                )
            )
            summaries.append(pi_res.message)

    # 7. Pareto manifold generation trigger
    if any(k in cmd for k in ("帕累托", "多方案", "流形", "权衡")):
        trigger_pareto = True
        actions.append(IntentAction(type="run_pareto", label="生成三轴凸帕累托最优解流形"))
        summaries.append("已触发三轴帕累托最优流形求解")

    # 8. Direct QP Optimization trigger
    want_opt = any(
        k in cmd
        for k in ("优化", "求解", "修复", "消除", "压到", "拉顺", "平衡土方", "土方最优", "最小改动", "平顺")
    )
    if want_opt and not ran_solver and not trigger_pareto:
        if any(k in cmd for k in ("土方", "挖填")):
            preset = "earthwork_balance"
            preset_lbl = "土方均衡优先"
        elif any(k in cmd for k in ("平顺", "舒适", "慢行")):
            preset = "campus_comfort"
            preset_lbl = "校园慢行平顺"
        else:
            preset = "compliance_min_change"
            preset_lbl = "合规最小改动"

        scope = "full_network" if any(k in cmd for k in ("全网补齐", "全部路段", "整校补齐")) else "designed_network"
        if ("当前路线" in cmd or "选中路线" in cmd) and req.active_corridor_id:
            scope = "corridor"

        opt_req = OptimizeRequest(
            control_points=cps,
            edge_tiers=edge_tiers,
            rules=rules,
            scope=scope,  # type: ignore[arg-type]
            corridor_id=req.active_corridor_id,
            preset=preset,  # type: ignore[arg-type]
            enforce_max_grade=True,
            enforce_min_grade=True,
            max_cut_m=max_cf_m,
            max_fill_m=max_cf_m,
        )
        opt_res = optimize_vertical_alignment(nodes, edges, corridors, site_pads, opt_req)
        cps = opt_res.control_points
        ran_solver = True
        actions.append(
            IntentAction(
                type="run_optimize",
                label=f"执行凸二次规划优化（{preset_lbl}）",
                params={"preset": preset, "scope": scope},
            )
        )
        summaries.append(opt_res.message)

    # Evaluate final state
    final_eval = evaluate_all_physics(
        nodes=nodes,
        edges=edges,
        corridors=corridors,
        control_points=cps,
        site_pads=site_pads,
        edge_tiers=edge_tiers,
        rules=rules,
        include_prescriptions=True,
    )

    # 9. Focus on ponding trap if requested
    if any(k in cmd for k in ("找出积水", "定位凹点", "查看积水", "凹点")) and final_eval.hydrology.ponding_traps:
        top_trap = final_eval.hydrology.ponding_traps[0]
        focus_node_id = top_trap.node_id
        switch_lens = switch_lens or "hydrology"
        actions.append(
            IntentAction(
                type="focus_trap",
                label=f"定位最大积水凹点 {top_trap.node_id}（上游汇流 {top_trap.upstream_length_m:.0f}m）",
                params={"node_id": top_trap.node_id},
            )
        )
        summaries.append(f"检出 {len(final_eval.hydrology.ponding_traps)} 处凹点汇水陷阱，已定位至最严重处 {top_trap.node_id}")

    if not actions:
        return IntentResponse(
            understood=False,
            summary="暂未匹配到明确的空间规划动作。可尝试：“锁定市政东大道入口，主干道压到 5%，土方均衡优化”或“切换至雨水汇流透镜”。",
            actions=[],
        )

    return IntentResponse(
        understood=True,
        summary="；".join(summaries),
        actions=actions,
        updated_control_points=cps,
        updated_edge_tiers=edge_tiers,
        updated_rules=rules,
        evaluation=final_eval,
        switch_lens=switch_lens,  # type: ignore[arg-type]
        trigger_pareto=trigger_pareto,
        focus_node_id=focus_node_id,
    )
