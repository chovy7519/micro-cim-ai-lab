import { useEffect, useState } from "react";
import { SlidersHorizontal, X } from "@phosphor-icons/react";
import { useCimStore } from "../store/useCimStore";
import type { RoadTier, RuleEngineConfig } from "../types/cim";

const TIER_ORDER: RoadTier[] = ["arterial", "secondary", "branch", "pedestrian"];

export function RuleConfigModal() {
  const { ruleModalOpen, setRuleModalOpen, rules, updateRules } = useCimStore();
  const [draft, setDraft] = useState<RuleEngineConfig | null>(null);

  useEffect(() => {
    if (ruleModalOpen && rules) {
      setDraft(structuredClone(rules));
    }
  }, [ruleModalOpen, rules]);

  if (!ruleModalOpen || !draft) return null;

  const updateTier = (tier: RoadTier, field: string, value: number) => {
    if (!Number.isFinite(value)) return;
    setDraft((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        tiers: {
          ...prev.tiers,
          [tier]: {
            ...prev.tiers[tier],
            [field]: value,
          },
        },
      };
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/65 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={() => setRuleModalOpen(false)}
    >
      <div
        className="w-full max-w-3xl rounded-xl bg-[#0e141c] border border-slate-700/90 shadow-2xl overflow-hidden text-[12px]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800">
          <div className="flex items-center gap-2 font-semibold text-slate-100">
            <SlidersHorizontal size={16} className="text-emerald-400" />
            <span>多级校园道路国标规则引擎配置（GB 50352 / 消防 / 无障碍）</span>
          </div>
          <button
            type="button"
            onClick={() => setRuleModalOpen(false)}
            className="text-slate-400 hover:text-white"
          >
            <X size={16} />
          </button>
        </div>

        <div className="p-4 overflow-x-auto">
          <table className="w-full text-left border-collapse tabular-nums">
            <thead>
              <tr className="border-b border-slate-800 text-[10.5px] text-slate-400">
                <th className="py-1.5 pr-2">道路等级</th>
                <th className="py-1.5 px-1.5">最小排水(%)</th>
                <th className="py-1.5 px-1.5">舒适建议(%)</th>
                <th className="py-1.5 px-1.5">最大纵坡(%)</th>
                <th className="py-1.5 px-1.5">极限纵坡(%)</th>
                <th className="py-1.5 px-1.5">陡坡限长(m)</th>
                <th className="py-1.5 px-1.5">变坡差预警(%)</th>
              </tr>
            </thead>
            <tbody>
              {TIER_ORDER.map((t) => {
                const cfg = draft.tiers[t];
                return (
                  <tr key={t} className="border-b border-slate-800/60">
                    <td className="py-2 pr-2 font-medium text-slate-200">{cfg.label}</td>
                    <NumCell value={cfg.min_grade_pct} step={0.1} onChange={(v) => updateTier(t, "min_grade_pct", v)} />
                    <NumCell value={cfg.comfort_grade_pct} step={0.5} onChange={(v) => updateTier(t, "comfort_grade_pct", v)} />
                    <NumCell value={cfg.max_grade_pct} step={0.5} onChange={(v) => updateTier(t, "max_grade_pct", v)} />
                    <NumCell value={cfg.extreme_grade_pct} step={0.5} onChange={(v) => updateTier(t, "extreme_grade_pct", v)} />
                    <NumCell value={cfg.max_steep_length_m} step={10} onChange={(v) => updateTier(t, "max_steep_length_m", v)} />
                    <NumCell value={cfg.max_grade_delta_pct} step={0.5} onChange={(v) => updateTier(t, "max_grade_delta_pct", v)} />
                  </tr>
                );
              })}
            </tbody>
          </table>

          <div className="mt-4 grid grid-cols-3 gap-3 text-[11px]">
            <label className="flex flex-col gap-1">
              <span className="text-slate-400">挡土墙风险阈值 (m)</span>
              <input
                type="number"
                step={0.5}
                value={draft.retaining_wall_threshold_m}
                onChange={(e) =>
                  setDraft({ ...draft, retaining_wall_threshold_m: parseFloat(e.target.value) || 2.5 })
                }
                className="h-8 rounded bg-[#090d12] border border-slate-700 px-2 font-mono text-slate-100"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-slate-400">路地断层预警高差 (m)</span>
              <input
                type="number"
                step={0.2}
                value={draft.pad_cliff_threshold_m}
                onChange={(e) =>
                  setDraft({ ...draft, pad_cliff_threshold_m: parseFloat(e.target.value) || 1.8 })
                }
                className="h-8 rounded bg-[#090d12] border border-slate-700 px-2 font-mono text-slate-100"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-slate-400">土方边坡系数 (1:m)</span>
              <input
                type="number"
                step={0.25}
                value={draft.side_slope_ratio}
                onChange={(e) =>
                  setDraft({ ...draft, side_slope_ratio: parseFloat(e.target.value) || 1.5 })
                }
                className="h-8 rounded bg-[#090d12] border border-slate-700 px-2 font-mono text-slate-100"
              />
            </label>
          </div>
        </div>

        <div className="px-4 py-3 border-t border-slate-800 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => setRuleModalOpen(false)}
            className="px-3 py-1.5 rounded bg-slate-800 text-slate-300 hover:text-white text-[11.5px]"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => {
              updateRules(draft);
              setRuleModalOpen(false);
            }}
            className="px-4 py-1.5 rounded bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-[11.5px]"
          >
            应用规范并实时重算
          </button>
        </div>
      </div>
    </div>
  );
}

function NumCell({
  value,
  step,
  onChange,
}: {
  value: number;
  step: number;
  onChange: (v: number) => void;
}) {
  return (
    <td className="py-1.5 px-1.5">
      <input
        type="number"
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="w-16 h-7 rounded bg-[#090d12] border border-slate-700/80 px-1.5 text-center font-mono text-[11.5px] text-slate-100 focus:outline-none focus:border-emerald-500"
      />
    </td>
  );
}
