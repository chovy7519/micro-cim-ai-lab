import { useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Crosshair,
  LockSimple,
  LockSimpleOpen,
  Mountains,
  PlusCircle,
  Sparkle,
  Trash,
} from "@phosphor-icons/react";
import { useCimStore } from "../store/useCimStore";

export function SculptTab() {
  const {
    project,
    controlPoints,
    selectedCpId,
    selectedCorridorId,
    sculptMode,
    busy,
    setSculptMode,
    setCpElevation,
    toggleLockCp,
    snapCpToTerrain,
    deleteCp,
    selectCp,
    seedCorridorMissingNodes,
    runAutoPI,
    flyToPoint,
  } = useCimStore();

  const [autoPiTarget, setAutoPiTarget] = useState(6.0);

  if (!project) return null;

  const selectedCp = controlPoints.find((c) => c.id === selectedCpId) ?? null;
  const corridor =
    project.corridors.find((c) => c.id === selectedCorridorId) ?? project.corridors[0] ?? null;

  const cpDiffTerr = selectedCp ? selectedCp.design_z - selectedCp.terrain_z : 0;
  const cpDiffCad =
    selectedCp && selectedCp.orig_design_z != null
      ? selectedCp.design_z - selectedCp.orig_design_z
      : null;

  return (
    <div className="flex flex-col h-full overflow-y-auto px-3 py-2.5 gap-3 text-[11px]">
      {/* Selected Control Point Precision Editor */}
      <div className="rounded-lg bg-[#111822] border border-slate-800 p-3">
        <div className="flex items-center justify-between mb-2">
          <span className="font-semibold text-slate-200">竖向控制点精调</span>
          <span className="text-[10px] text-slate-500">
            {sculptMode === "elastic" ? "当前：弹性约束联动" : "当前：单点精调"}
          </span>
        </div>

        {!selectedCp ? (
          <div className="text-[11px] text-slate-500 py-3 text-center">
            在 3D 场景或底部纵断面点击任意控制点以精确编辑，或在顶部切换「沿路补点」插入新变坡点。
          </div>
        ) : (
          <div className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between">
              <div>
                <div className="text-[12px] font-semibold text-white">
                  {selectedCp.label ?? selectedCp.id}
                </div>
                <div className="text-[10px] text-slate-400 font-mono">
                  {selectedCp.id} · 来源: {selectedCp.source.toUpperCase()}
                </div>
              </div>
              <button
                type="button"
                onClick={() =>
                  flyToPoint(selectedCp.x, selectedCp.y, selectedCp.design_z, 120)
                }
                className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300"
                title="相机聚焦该点"
              >
                <Crosshair size={13} />
              </button>
            </div>

            {/* Numeric Elevation Input & Nudge Buttons */}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={selectedCp.locked}
                onClick={() => setCpElevation(selectedCp.id, selectedCp.design_z - 0.2)}
                className="px-2 py-1.5 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-35 text-slate-200 flex items-center gap-0.5 font-mono"
              >
                <ArrowDown size={11} /> 0.2
              </button>
              <input
                type="number"
                step={0.05}
                disabled={selectedCp.locked}
                value={Number(selectedCp.design_z.toFixed(3))}
                onChange={(e) => {
                  const v = parseFloat(e.target.value);
                  if (Number.isFinite(v)) setCpElevation(selectedCp.id, v, false);
                }}
                className="flex-1 h-8 rounded bg-[#090d12] border border-slate-700 px-2 text-center font-mono text-[13px] font-semibold text-emerald-300 tabular-nums focus:outline-none focus:border-emerald-500 disabled:opacity-50"
              />
              <button
                type="button"
                disabled={selectedCp.locked}
                onClick={() => setCpElevation(selectedCp.id, selectedCp.design_z + 0.2)}
                className="px-2 py-1.5 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-35 text-slate-200 flex items-center gap-0.5 font-mono"
              >
                <ArrowUp size={11} /> 0.2
              </button>
            </div>

            {/* Fine Terrain-Relative Slider */}
            <div>
              <input
                type="range"
                disabled={selectedCp.locked}
                min={selectedCp.terrain_z - 10}
                max={selectedCp.terrain_z + 10}
                step={0.05}
                value={selectedCp.design_z}
                onChange={(e) => setCpElevation(selectedCp.id, parseFloat(e.target.value), false)}
                className="w-full accent-emerald-400 cursor-pointer disabled:opacity-40"
              />
              <div className="flex justify-between text-[10px] font-mono text-slate-400 tabular-nums mt-0.5">
                <span>原地形: {selectedCp.terrain_z.toFixed(2)}m</span>
                <span className={cpDiffTerr >= 0 ? "text-sky-300" : "text-rose-300"}>
                  {cpDiffTerr >= 0 ? `填 +${cpDiffTerr.toFixed(2)}m` : `挖 ${cpDiffTerr.toFixed(2)}m`}
                </span>
                {cpDiffCad != null && (
                  <span className="text-slate-400">
                    ΔCAD {cpDiffCad >= 0 ? "+" : ""}
                    {cpDiffCad.toFixed(2)}m
                  </span>
                )}
              </div>
            </div>

            {/* Quick Action Buttons */}
            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                onClick={() => toggleLockCp(selectedCp.id)}
                className={`py-1.5 rounded border text-[10.5px] flex items-center justify-center gap-1 ${
                  selectedCp.locked
                    ? "bg-amber-500/20 border-amber-500/50 text-amber-300"
                    : "bg-slate-800/80 border-slate-700 text-slate-300 hover:text-white"
                }`}
              >
                {selectedCp.locked ? <LockSimple size={12} /> : <LockSimpleOpen size={12} />}
                {selectedCp.locked ? "已锁定" : "锁定标高"}
              </button>

              <button
                type="button"
                disabled={selectedCp.locked}
                onClick={() => snapCpToTerrain(selectedCp.id)}
                className="py-1.5 rounded bg-slate-800/80 hover:bg-slate-700 border border-slate-700 text-[10.5px] text-slate-200 flex items-center justify-center gap-1 disabled:opacity-35"
              >
                <Mountains size={12} />
                贴合地形
              </button>

              <button
                type="button"
                onClick={() => deleteCp(selectedCp.id)}
                className="py-1.5 rounded bg-rose-500/12 hover:bg-rose-500/25 border border-rose-500/35 text-[10.5px] text-rose-300 flex items-center justify-center gap-1"
              >
                <Trash size={12} />
                移除
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Sculpt Mode Selector */}
      <div className="rounded-lg bg-[#111822] border border-slate-800 p-3">
        <div className="font-semibold text-slate-200 mb-1.5">拖拽联动机制</div>
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() => setSculptMode("elastic")}
            className={`p-2 rounded-md border text-left transition-colors ${
              sculptMode === "elastic"
                ? "bg-emerald-500/15 border-emerald-500/50 text-emerald-200"
                : "bg-[#0d131c] border-slate-800 text-slate-400"
            }`}
          >
            <div className="font-semibold text-[11px]">弹性约束联动</div>
            <div className="text-[9.5px] opacity-80 mt-0.5">
              拖一点时周边未锁路口在国标约束内自动平顺跟随
            </div>
          </button>
          <button
            type="button"
            onClick={() => setSculptMode("pin")}
            className={`p-2 rounded-md border text-left transition-colors ${
              sculptMode === "pin"
                ? "bg-slate-700/70 border-slate-500 text-white"
                : "bg-[#0d131c] border-slate-800 text-slate-400"
            }`}
          >
            <div className="font-semibold text-[11px]">单点独立精调</div>
            <div className="text-[9.5px] opacity-80 mt-0.5">
              仅修改选中单点标高，不影响相邻节点
            </div>
          </button>
        </div>
      </div>

      {/* Mountain Adaptive Smart Grading (Auto-PI) */}
      {corridor && (
        <div className="rounded-lg bg-[#111822] border border-sky-500/30 p-3">
          <div className="flex items-center gap-1.5 font-semibold text-sky-300 mb-1">
            <Sparkle size={13} weight="fill" />
            <span>山地自适应智能分坡（Auto-PI）</span>
          </div>
          <p className="text-[10px] text-slate-400 leading-relaxed mb-2">
            针对当前路线 <strong className="text-slate-200">{corridor.name}</strong>，自动识别山脊/谷底曲率拐点布设最少变坡点，并同步求解纵坡与展线建议。
          </p>

          <div className="flex items-center justify-between text-[10px] mb-2">
            <span className="text-slate-400">目标最大纵坡上限</span>
            <span className="font-mono text-sky-300 font-semibold">{autoPiTarget.toFixed(1)}%</span>
          </div>
          <input
            type="range"
            min={4.0}
            max={8.0}
            step={0.5}
            value={autoPiTarget}
            onChange={(e) => setAutoPiTarget(parseFloat(e.target.value))}
            className="w-full accent-sky-400 mb-2.5"
          />

          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => seedCorridorMissingNodes(corridor.id)}
              className="py-1.5 px-2 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-[10.5px] flex items-center justify-center gap-1"
            >
              <PlusCircle size={12} />
              仅补齐缺失节点
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void runAutoPI(corridor.id, autoPiTarget)}
              className="py-1.5 px-2 rounded bg-sky-500/20 hover:bg-sky-500/35 border border-sky-500/50 text-sky-200 font-medium text-[10.5px] flex items-center justify-center gap-1 disabled:opacity-40"
            >
              <Sparkle size={12} />
              一键智能分坡
            </button>
          </div>
        </div>
      )}

      {/* Control Point Directory */}
      <div className="rounded-lg bg-[#111822] border border-slate-800 p-2.5">
        <div className="flex items-center justify-between mb-1.5">
          <span className="font-semibold text-slate-300">已激活道路控制点 ({controlPoints.length})</span>
          <span className="text-[10px] text-slate-500">
            锁定 {controlPoints.filter((c) => c.locked).length}
          </span>
        </div>
        <div className="max-h-48 overflow-y-auto flex flex-col gap-1 pr-0.5">
          {controlPoints.map((cp) => {
            const active = cp.id === selectedCpId;
            const cf = cp.design_z - cp.terrain_z;
            return (
              <button
                key={cp.id}
                type="button"
                onClick={() => {
                  selectCp(cp.id);
                  flyToPoint(cp.x, cp.y, cp.design_z, 130);
                }}
                className={`w-full px-2 py-1 rounded flex items-center justify-between text-left font-mono text-[10.5px] tabular-nums transition-colors ${
                  active
                    ? "bg-emerald-500/18 border border-emerald-500/45 text-emerald-200"
                    : "bg-[#0c1118] hover:bg-slate-800/70 border border-transparent text-slate-300"
                }`}
              >
                <span className="truncate flex items-center gap-1">
                  {cp.locked && <LockSimple size={10} className="text-amber-400 shrink-0" />}
                  {cp.label ?? cp.id}
                </span>
                <span className="shrink-0 flex items-center gap-2">
                  <span>{cp.design_z.toFixed(2)}m</span>
                  <span className={cf >= 0 ? "text-sky-400" : "text-rose-400"}>
                    {cf >= 0 ? `+${cf.toFixed(1)}` : cf.toFixed(1)}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
