import { useMemo, useState } from "react";
import {
  CheckCircle,
  Drop,
  Lightning,
  Mountains,
  Path,
  Sparkle,
  Warning,
  Wheelchair,
} from "@phosphor-icons/react";
import { useCimStore } from "../store/useCimStore";
import type { ComplianceStatus, RoadTier } from "../types/cim";

type FilterKey = "issues" | "ponding" | "terrain_steep" | "cliffs" | "all_designed";

const STATUS_BADGE: Record<ComplianceStatus, { label: string; cls: string }> = {
  ok: { label: "达标", cls: "text-emerald-300 bg-emerald-500/15 border-emerald-500/35" },
  comfort_warn: { label: "偏陡", cls: "text-amber-300 bg-amber-500/15 border-amber-500/35" },
  drainage_warn: { label: "积水", cls: "text-sky-300 bg-sky-500/15 border-sky-500/35" },
  over_limit: { label: "超限", cls: "text-rose-300 bg-rose-500/15 border-rose-500/40" },
  extreme: { label: "超极限", cls: "text-red-200 bg-red-600/30 border-red-500/60" },
  terrain_only: { label: "原地形", cls: "text-slate-300 bg-slate-700/50 border-slate-600/60" },
};

const TIER_OPTIONS: { value: RoadTier; label: string }[] = [
  { value: "arterial", label: "主干道" },
  { value: "secondary", label: "次干道/消防" },
  { value: "branch", label: "支路/慢行" },
  { value: "pedestrian", label: "步行/无障碍" },
];

export function DiagnosisTab() {
  const {
    evaluation,
    edgeTiers,
    busy,
    setEdgeTier,
    flyToSubsegment,
    flyToNode,
    flyToPoint,
    setActiveLens,
    applyPrescription,
  } = useCimStore();

  const [filter, setFilter] = useState<FilterKey>("issues");

  const filteredSubs = useMemo(() => {
    if (!evaluation) return [];
    const subs = evaluation.subsegments;
    if (filter === "issues") {
      return subs
        .filter((s) => s.mode === "designed" && s.status !== "ok")
        .sort((a, b) => b.abs_grade_pct - a.abs_grade_pct);
    }
    if (filter === "terrain_steep") {
      return subs
        .filter((s) => s.mode === "terrain_only" && s.terrain_max_local_grade_pct >= 6.0)
        .sort((a, b) => b.terrain_max_local_grade_pct - a.terrain_max_local_grade_pct);
    }
    if (filter === "all_designed") {
      return subs
        .filter((s) => s.mode === "designed")
        .sort((a, b) => b.abs_grade_pct - a.abs_grade_pct);
    }
    return [];
  }, [evaluation, filter]);

  if (!evaluation) return null;
  const { summary, hydrology, geotech, mobility, prescriptions } = evaluation;

  return (
    <div className="flex flex-col h-full overflow-y-auto px-3 py-2.5 gap-3">
      {/* 4-Physics Compact Health Matrix */}
      <div className="grid grid-cols-2 gap-1.5 text-[11px] tabular-nums">
        <MetricTile
          icon={<Path size={13} />}
          title="设计段纵坡"
          main={`${summary.compliant_count}/${summary.designed_subseg_count} 达标`}
          sub={`超限 ${summary.over_limit_count + summary.extreme_count} · 偏陡 ${summary.comfort_warn_count} · 未标 ${summary.terrain_only_subseg_count}`}
          tone={summary.over_limit_count + summary.extreme_count > 0 ? "bad" : summary.drainage_warn_count > 0 ? "warn" : "good"}
          onClick={() => setActiveLens("slope")}
        />
        <MetricTile
          icon={<Drop size={13} />}
          title="三维雨水汇流"
          main={`${summary.ponding_trap_count} 处凹点陷阱`}
          sub={`平坡 ${hydrology.flat_risk_count} 段 · 汇流 ${hydrology.max_runoff_chain_m.toFixed(0)}m`}
          tone={summary.ponding_trap_count > 0 || hydrology.flat_risk_count > 0 ? "warn" : "good"}
          onClick={() => {
            setActiveLens("hydrology");
            setFilter("ponding");
          }}
        />
        <MetricTile
          icon={<Mountains size={13} />}
          title="土方与路地衔接"
          main={`挡墙 ${geotech.retaining_wall_length_m.toFixed(0)} m`}
          sub={`挖 ${(geotech.total_cut_m3 / 1000).toFixed(1)}k / 填 ${(geotech.total_fill_m3 / 1000).toFixed(1)}k · 断层 ${geotech.cliff_warning_count}`}
          tone={geotech.cliff_warning_count > 3 ? "warn" : "neutral"}
          onClick={() => {
            setActiveLens("geotech");
            setFilter("cliffs");
          }}
        />
        <MetricTile
          icon={<Wheelchair size={13} />}
          title="校园无障碍/消防"
          main={`轮椅 ${mobility.wheelchair_reach_pct.toFixed(0)}%`}
          sub={`消防 ${mobility.fire_reach_pct.toFixed(0)}% · 阻断卡点 ${mobility.bottleneck_edge_ids.length} 处`}
          tone={mobility.wheelchair_reach_pct < 70 ? "warn" : "good"}
          onClick={() => setActiveLens("mobility")}
        />
      </div>

      {/* Gradient-Leverage Surgical Prescriptions */}
      {prescriptions.length > 0 && (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/[0.04] p-2.5">
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-300">
              <Lightning size={13} weight="fill" />
              <span>梯度杠杆 · 手术级一键处方</span>
            </div>
            <span className="text-[10px] text-slate-500">按 ∂风险/∂Z 排序</span>
          </div>
          <div className="flex flex-col gap-1.5">
            {prescriptions.slice(0, 4).map((rx) => (
              <div
                key={rx.id}
                className="rounded-md bg-[#0f1620] border border-slate-800 hover:border-emerald-500/40 p-2 transition-colors"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="text-[11px] font-medium text-slate-100 leading-snug">
                    {rx.title}
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void applyPrescription(rx)}
                    className="shrink-0 px-2 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/35 border border-emerald-500/45 text-[10px] font-medium text-emerald-200 flex items-center gap-1 disabled:opacity-40"
                  >
                    <Sparkle size={10} />
                    应用
                  </button>
                </div>
                <div className="mt-1 text-[10px] text-slate-400 leading-relaxed">
                  {rx.impact_summary}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Filter Pills */}
      <div className="flex flex-wrap gap-1">
        <FilterChip active={filter === "issues"} label={`设计预警 (${summary.over_limit_count + summary.extreme_count + summary.drainage_warn_count + summary.comfort_warn_count})`} onClick={() => setFilter("issues")} />
        <FilterChip active={filter === "ponding"} label={`凹点内涝 (${hydrology.ponding_traps.length})`} onClick={() => setFilter("ponding")} />
        <FilterChip active={filter === "terrain_steep"} label={`原地形陡坎`} onClick={() => setFilter("terrain_steep")} />
        <FilterChip active={filter === "cliffs"} label={`路地断层 (${geotech.cliff_warning_count})`} onClick={() => setFilter("cliffs")} />
        <FilterChip active={filter === "all_designed"} label={`全部设计段 (${summary.designed_subseg_count})`} onClick={() => setFilter("all_designed")} />
      </div>

      {/* Audit List */}
      <div className="flex flex-col gap-1.5 pb-4">
        {filter === "ponding" && (
          <>
            {hydrology.ponding_traps.length === 0 ? (
              <EmptyGood text="当前已标注路网未检出 V 型凹点汇水陷阱。" />
            ) : (
              hydrology.ponding_traps.map((t) => (
                <div
                  key={t.node_id}
                  onClick={() => {
                    setActiveLens("hydrology");
                    flyToNode(t.node_id);
                  }}
                  className="p-2 rounded-md bg-[#111822] hover:bg-[#172130] border border-fuchsia-500/30 cursor-pointer"
                >
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-semibold text-fuchsia-300 flex items-center gap-1">
                      <Drop size={12} weight="fill" />
                      凹点 {t.node_id} (Z={t.z.toFixed(2)}m)
                    </span>
                    <span className="text-[10px] font-mono text-slate-400">
                      汇入 {t.inflow_count} 路 · 上游 {t.upstream_length_m}m
                    </span>
                  </div>
                  <div className="mt-1 text-[10px] text-slate-400">{t.reason}</div>
                </div>
              ))
            )}
          </>
        )}

        {filter === "cliffs" && (
          <>
            {geotech.pad_ties.filter((p) => p.cliff_warn).length === 0 ? (
              <EmptyGood text="所有邻近校园场地台地（DM-标高）均与道路平顺衔接。" />
            ) : (
              geotech.pad_ties
                .filter((p) => p.cliff_warn)
                .slice(0, 20)
                .map((p) => (
                  <div
                    key={p.pad_id}
                    onClick={() => {
                      setActiveLens("geotech");
                      flyToPoint(p.pad_x, p.pad_y, p.pad_z, 120);
                    }}
                    className="p-2 rounded-md bg-[#111822] hover:bg-[#172130] border border-rose-500/30 cursor-pointer text-[11px]"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-rose-300">
                        台地 {p.pad_id} ↔ 路段 {p.edge_id}
                      </span>
                      <span className="font-mono text-rose-200">
                        ΔZ {p.delta_z_m >= 0 ? "+" : ""}
                        {p.delta_z_m.toFixed(2)}m
                      </span>
                    </div>
                    <div className="mt-0.5 text-[10px] text-slate-400 tabular-nums">
                      台地 {p.pad_z.toFixed(2)}m vs 道路 {p.road_z.toFixed(2)}m · 距 {p.dist_m.toFixed(1)}m · 隐含坡 {p.implied_ramp_pct.toFixed(1)}%
                    </div>
                  </div>
                ))
            )}
          </>
        )}

        {(filter === "issues" || filter === "terrain_steep" || filter === "all_designed") && (
          <>
            {filteredSubs.length === 0 ? (
              <EmptyGood text="该筛选条件下无异常路段，全部符合当前规范！" />
            ) : (
              filteredSubs.map((s) => {
                const badge = STATUS_BADGE[s.status];
                const tier = edgeTiers[s.edge_id] ?? s.tier;
                return (
                  <div
                    key={s.id}
                    onClick={() => flyToSubsegment(s.edge_id, 0.5 * (s.s_start + s.s_end))}
                    className="p-2 rounded-md bg-[#111822] hover:bg-[#172130] border border-slate-800/90 hover:border-slate-700 cursor-pointer transition-colors"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className={`px-1.5 py-0.5 rounded text-[9.5px] font-medium border ${badge.cls}`}>
                          {badge.label}
                        </span>
                        <span className="text-[11px] font-mono text-slate-200 truncate">
                          {s.corridor_id}/{s.edge_id}
                        </span>
                      </div>
                      <span className="text-[12px] font-mono font-semibold text-slate-100 tabular-nums shrink-0">
                        {s.mode === "designed"
                          ? `${s.abs_grade_pct.toFixed(2)}%`
                          : `地形≤${s.terrain_max_local_grade_pct.toFixed(1)}%`}
                      </span>
                    </div>

                    <div className="mt-1 flex items-center justify-between gap-2 text-[10px] text-slate-400 tabular-nums">
                      <span>
                        长 {s.length_m.toFixed(1)}m · {s.z_start.toFixed(1)}→{s.z_end.toFixed(1)}m
                      </span>
                      <select
                        value={tier}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => setEdgeTier(s.edge_id, e.target.value as RoadTier)}
                        className="bg-[#0b1017] border border-slate-700/80 rounded px-1 py-0.5 text-[10px] text-slate-300 focus:outline-none"
                      >
                        {TIER_OPTIONS.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    {s.reasons.length > 0 && (
                      <div className="mt-1 text-[10px] text-amber-300/90 flex items-start gap-1">
                        <Warning size={11} className="shrink-0 mt-0.5" />
                        <span>{s.reasons[0]}</span>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </>
        )}
      </div>
    </div>
  );
}

function MetricTile({
  icon,
  title,
  main,
  sub,
  tone,
  onClick,
}: {
  icon: React.ReactNode;
  title: string;
  main: string;
  sub: string;
  tone: "good" | "warn" | "bad" | "neutral";
  onClick: () => void;
}) {
  const accent =
    tone === "good"
      ? "text-emerald-300 border-emerald-500/25"
      : tone === "warn"
        ? "text-amber-300 border-amber-500/25"
        : tone === "bad"
          ? "text-rose-300 border-rose-500/35"
          : "text-slate-200 border-slate-800";
  return (
    <button
      type="button"
      onClick={onClick}
      className={`text-left p-2 rounded-lg bg-[#111822] hover:bg-[#16202e] border ${accent} transition-colors`}
    >
      <div className="flex items-center gap-1 text-[10px] text-slate-400">
        {icon}
        <span>{title}</span>
      </div>
      <div className="mt-1 text-[12.5px] font-semibold font-mono">{main}</div>
      <div className="mt-0.5 text-[9.5px] text-slate-500 truncate">{sub}</div>
    </button>
  );
}

function FilterChip({
  active,
  label,
  onClick,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`px-2 py-1 rounded text-[10px] border transition-colors ${
        active
          ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/45"
          : "bg-[#111822] text-slate-400 border-slate-800 hover:text-slate-200"
      }`}
    >
      {label}
    </button>
  );
}

function EmptyGood({ text }: { text: string }) {
  return (
    <div className="p-4 rounded-lg border border-emerald-500/25 bg-emerald-500/5 text-center text-[11px] text-emerald-300 flex flex-col items-center gap-1.5">
      <CheckCircle size={20} weight="duotone" />
      <span>{text}</span>
    </div>
  );
}
