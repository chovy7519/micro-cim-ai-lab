import { useRef } from "react";
import {
  ArrowCounterClockwise,
  ArrowClockwise,
  Command,
  DownloadSimple,
  FolderOpen,
  Mountains,
  SlidersHorizontal,
} from "@phosphor-icons/react";
import { useCimStore } from "../store/useCimStore";

export function TopCommandBar() {
  const {
    project,
    evaluation,
    scenarios,
    activeScenarioId,
    undoStack,
    redoStack,
    busy,
    setIntentModalOpen,
    setRuleModalOpen,
    activateScenario,
    undo,
    redo,
    reloadCad,
    exportCsv,
  } = useCimStore();

  const fileInputRef = useRef<HTMLInputElement>(null);
  const sum = evaluation?.summary;

  return (
    <header className="h-12 shrink-0 border-b border-slate-800/90 bg-[#0d1219] px-3 flex items-center justify-between gap-3 select-none z-20">
      {/* Brand + Campus Identity */}
      <div className="flex items-center gap-2.5 min-w-0">
        <div className="w-7 h-7 rounded-md bg-emerald-500/15 border border-emerald-500/40 flex items-center justify-center text-emerald-400 shrink-0">
          <Mountains size={16} weight="duotone" />
        </div>
        <div className="leading-tight truncate">
          <div className="flex items-center gap-2">
            <span className="text-[13px] font-semibold tracking-tight text-slate-100 truncate">
              {project?.meta.name ?? "山地校园规划示范区"}
            </span>
            <span className="hidden xl:inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono bg-slate-800 text-emerald-400 border border-slate-700/80">
              CIM-OS v2
            </span>
          </div>
          <div className="text-[10px] text-slate-400 truncate">
            空间约束数字底座 · 道路坡度与多物理场优化
          </div>
        </div>
      </div>

      {/* Center: ⌘K AI-Native Planning Intent Bar */}
      <button
        type="button"
        onClick={() => setIntentModalOpen(true)}
        className="flex items-center gap-2.5 px-3 h-8 rounded-md bg-[#131b26] hover:bg-[#182231] border border-slate-700/80 hover:border-emerald-500/50 transition-colors text-left min-w-[230px] max-w-[380px] flex-1"
      >
        <Command size={14} className="text-emerald-400 shrink-0" />
        <span className="text-[12px] text-slate-400 truncate flex-1">
          输入中文规划意图：锁定校门、主干道压到5%、土方最优...
        </span>
        <kbd className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700">
          Ctrl K
        </kbd>
      </button>

      {/* Live Multi-Physics KPI Strip */}
      {sum && (
        <div className="hidden lg:flex items-center gap-1.5 text-[11px] tabular-nums">
          <KpiPill
            label="设计合规"
            value={`${sum.compliance_rate_pct.toFixed(0)}%`}
            tone={sum.over_limit_count + sum.extreme_count + sum.drainage_warn_count === 0 ? "good" : "warn"}
          />
          <KpiPill
            label="最大纵坡"
            value={`${sum.max_designed_grade_pct.toFixed(2)}%`}
            tone={sum.max_designed_grade_pct > 8 ? "bad" : sum.max_designed_grade_pct > 6 ? "warn" : "good"}
          />
          <KpiPill
            label="凹点内涝"
            value={`${sum.ponding_trap_count}`}
            tone={sum.ponding_trap_count > 0 ? "bad" : "good"}
          />
          <KpiPill
            label="挖填总量"
            value={`${((sum.total_cut_m3 + sum.total_fill_m3) / 1000).toFixed(1)}k m³`}
            tone="neutral"
          />
          <KpiPill
            label="无障碍可达"
            value={`${sum.wheelchair_reach_pct.toFixed(0)}%`}
            tone={sum.wheelchair_reach_pct < 65 ? "warn" : "good"}
          />
        </div>
      )}

      {/* Right Actions: Scenario Switcher, Undo/Redo, Rules, Export, CAD Reload */}
      <div className="flex items-center gap-1.5 shrink-0">
        <select
          value={activeScenarioId ?? ""}
          onChange={(e) => {
            if (e.target.value) activateScenario(e.target.value);
          }}
          title="切换已保存方案"
          className="h-7 max-w-[145px] rounded bg-[#131b26] border border-slate-700/80 px-2 text-[11px] text-slate-200 focus:outline-none focus:border-emerald-500"
        >
          {!activeScenarioId && <option value="">当前编辑态 (未存)</option>}
          {scenarios.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>

        <div className="flex items-center border border-slate-800 rounded bg-[#131b26]">
          <button
            type="button"
            onClick={undo}
            disabled={undoStack.length === 0}
            title="撤销 (Ctrl+Z)"
            className="p-1.5 text-slate-300 hover:text-white disabled:opacity-30"
          >
            <ArrowCounterClockwise size={14} />
          </button>
          <button
            type="button"
            onClick={redo}
            disabled={redoStack.length === 0}
            title="重做 (Ctrl+Y)"
            className="p-1.5 text-slate-300 hover:text-white disabled:opacity-30 border-l border-slate-800"
          >
            <ArrowClockwise size={14} />
          </button>
        </div>

        <button
          type="button"
          onClick={() => setRuleModalOpen(true)}
          title="国标规则阈值配置"
          className="h-7 px-2 rounded bg-[#131b26] hover:bg-slate-800 border border-slate-700/80 text-[11px] text-slate-200 flex items-center gap-1"
        >
          <SlidersHorizontal size={13} />
          <span className="hidden xl:inline">规范</span>
        </button>

        <button
          type="button"
          onClick={() => void exportCsv()}
          disabled={!evaluation}
          title="导出合规与土方核算 CSV"
          className="h-7 px-2 rounded bg-[#131b26] hover:bg-slate-800 border border-slate-700/80 text-[11px] text-slate-200 flex items-center gap-1 disabled:opacity-40"
        >
          <DownloadSimple size={13} />
          <span className="hidden xl:inline">导出</span>
        </button>

        <input
          ref={fileInputRef}
          type="file"
          accept=".dwg,.dxf"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void reloadCad(f);
            e.target.value = "";
          }}
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={busy}
          title="导入新版 DWG / DXF 底图"
          className="h-7 px-2 rounded bg-[#131b26] hover:bg-slate-800 border border-slate-700/80 text-[11px] text-slate-200 flex items-center gap-1 disabled:opacity-40"
        >
          <FolderOpen size={13} />
          <span className="hidden 2xl:inline">底图</span>
        </button>
      </div>
    </header>
  );
}

function KpiPill({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone: "good" | "warn" | "bad" | "neutral";
}) {
  const cls =
    tone === "good"
      ? "text-emerald-400 border-emerald-500/30 bg-emerald-500/8"
      : tone === "warn"
        ? "text-amber-300 border-amber-500/30 bg-amber-500/8"
        : tone === "bad"
          ? "text-rose-400 border-rose-500/35 bg-rose-500/10"
          : "text-slate-200 border-slate-700/80 bg-slate-800/60";
  return (
    <div className={`px-2 py-1 rounded border flex items-center gap-1.5 ${cls}`}>
      <span className="text-[10px] text-slate-400">{label}</span>
      <span className="font-semibold font-mono">{value}</span>
    </div>
  );
}
