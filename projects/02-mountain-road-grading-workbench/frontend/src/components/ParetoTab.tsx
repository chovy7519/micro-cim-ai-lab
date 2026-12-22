import { useRef, useState } from "react";
import {
  FloppyDisk,
  GitDiff,
  Lightning,
  Polygon,
  Trash,
  Warning,
} from "@phosphor-icons/react";
import { useCimStore } from "../store/useCimStore";

type OptScope = "designed_network" | "full_network" | "corridor" | "corridor_auto_seed";

// Equilateral triangle vertices inside 240x208 SVG viewBox
const V_EARTH = { x: 120, y: 20 }; // Top: Earthwork Balance
const V_COMF = { x: 24, y: 184 }; // Bottom-Left: Campus Comfort
const V_FID = { x: 216, y: 184 }; // Bottom-Right: CAD Fidelity

function baryToXY([wE, wC, wF]: [number, number, number]) {
  return {
    x: wE * V_EARTH.x + wC * V_COMF.x + wF * V_FID.x,
    y: wE * V_EARTH.y + wC * V_COMF.y + wF * V_FID.y,
  };
}

function xyToClampedBary(px: number, py: number): [number, number, number] {
  const det =
    (V_COMF.y - V_FID.y) * (V_EARTH.x - V_FID.x) +
    (V_FID.x - V_COMF.x) * (V_EARTH.y - V_FID.y);
  let wE =
    ((V_COMF.y - V_FID.y) * (px - V_FID.x) + (V_FID.x - V_COMF.x) * (py - V_FID.y)) / det;
  let wC =
    ((V_FID.y - V_EARTH.y) * (px - V_FID.x) + (V_EARTH.x - V_FID.x) * (py - V_FID.y)) / det;
  let wF = 1 - wE - wC;
  wE = Math.max(0, wE);
  wC = Math.max(0, wC);
  wF = Math.max(0, wF);
  const sum = Math.max(1e-6, wE + wC + wF);
  return [wE / sum, wC / sum, wF / sum];
}

export function ParetoTab() {
  const {
    pareto,
    paretoBary,
    scenarios,
    activeScenarioId,
    compareScenarioId,
    lastBottlenecks,
    busy,
    generatePareto,
    scrubParetoBary,
    commitParetoScenario,
    runOptimize,
    activateScenario,
    setCompareScenario,
    deleteScenario,
    flyToSubsegment,
  } = useCimStore();

  const [scope, setScope] = useState<OptScope>("designed_network");
  const [enforceMin, setEnforceMin] = useState(true);
  const [capEarthwork, setCapEarthwork] = useState(false);
  const [maxCfM, setMaxCfM] = useState(4.5);
  const [dragging, setDragging] = useState(false);

  const svgRef = useRef<SVGSVGElement>(null);

  const updatePuckFromPointer = (clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const x = ((clientX - rect.left) / rect.width) * 240;
    const y = ((clientY - rect.top) / rect.height) * 208;
    scrubParetoBary(xyToClampedBary(x, y));
  };

  const puck = baryToXY(paretoBary);
  const baseline = scenarios.find((s) => s.isBaseline);

  return (
    <div className="flex flex-col h-full overflow-y-auto px-3 py-2.5 gap-3 text-[11px]">
      {/* Scope & Constraints Config */}
      <div className="rounded-lg bg-[#111822] border border-slate-800 p-2.5 flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <span className="font-semibold text-slate-200">求解范围与硬约束</span>
          <label className="inline-flex items-center gap-1 text-[10px] text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={enforceMin}
              onChange={(e) => setEnforceMin(e.target.checked)}
              className="accent-emerald-400"
            />
            强制≥0.3%排水坡
          </label>
        </div>

        <select
          value={scope}
          onChange={(e) => setScope(e.target.value as OptScope)}
          className="h-7 rounded bg-[#090d12] border border-slate-700/80 px-2 text-[11px] text-slate-200 focus:outline-none focus:border-emerald-500"
        >
          <option value="designed_network">全网已标注路段协同优化</option>
          <option value="full_network">全网自动补齐全部 49 节点并全局优化</option>
          <option value="corridor">仅优化当前选中路线已有控制点</option>
          <option value="corridor_auto_seed">当前路线自动补齐缺失节点并优化</option>
        </select>

        <div className="flex items-center justify-between gap-2 text-[10px]">
          <label className="inline-flex items-center gap-1 text-slate-400 cursor-pointer">
            <input
              type="checkbox"
              checked={capEarthwork}
              onChange={(e) => setCapEarthwork(e.target.checked)}
              className="accent-emerald-400"
            />
            限制最大挖深/填高
          </label>
          {capEarthwork && (
            <div className="flex items-center gap-1.5">
              <input
                type="range"
                min={1.5}
                max={10}
                step={0.5}
                value={maxCfM}
                onChange={(e) => setMaxCfM(parseFloat(e.target.value))}
                className="w-20 accent-emerald-400"
              />
              <span className="font-mono text-emerald-300 w-9 tabular-nums">≤{maxCfM.toFixed(1)}m</span>
            </div>
          )}
        </div>
      </div>

      {/* 60fps Convex Pareto Simplex Manifold */}
      <div className="rounded-lg bg-[#111822] border border-emerald-500/35 p-2.5 flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5 font-semibold text-emerald-300">
            <Polygon size={14} weight="duotone" />
            <span>60fps 凸帕累托前沿流形</span>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void generatePareto({
                scope,
                enforce_min_grade: enforceMin,
                max_cut_m: capEarthwork ? maxCfM : null,
                max_fill_m: capEarthwork ? maxCfM : null,
              })
            }
            className="px-2.5 py-1 rounded bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-[10.5px] disabled:opacity-40"
          >
            {pareto ? "重算流形" : "一键生成流形"}
          </button>
        </div>

        <p className="text-[10px] text-slate-400 leading-relaxed">
          利用线性约束凸多面体闭性定理，在三角区内任意拖拽光标均以 <strong className="text-slate-200">60fps</strong> 实时形变全校 3D 路网且 <strong className="text-emerald-300">100% 严格满足国标坡度与锁定约束</strong>。
        </p>

        {/* Interactive Barycentric Triangle */}
        <div className="relative bg-[#090d12] rounded-lg border border-slate-800/90 p-1">
          <svg
            ref={svgRef}
            viewBox="0 0 240 208"
            className={`w-full h-[182px] ${pareto ? "cursor-pointer" : "opacity-45"}`}
            onPointerDown={(e) => {
              if (!pareto) return;
              (e.currentTarget as Element).setPointerCapture(e.pointerId);
              setDragging(true);
              updatePuckFromPointer(e.clientX, e.clientY);
            }}
            onPointerMove={(e) => {
              if (dragging && pareto) updatePuckFromPointer(e.clientX, e.clientY);
            }}
            onPointerUp={() => setDragging(false)}
          >
            <defs>
              <linearGradient id="paretoTriFill" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#0ea5e9" stopOpacity="0.18" />
                <stop offset="50%" stopColor="#10b981" stopOpacity="0.16" />
                <stop offset="100%" stopColor="#f59e0b" stopOpacity="0.16" />
              </linearGradient>
            </defs>

            {/* Triangle Body */}
            <polygon
              points={`${V_EARTH.x},${V_EARTH.y} ${V_COMF.x},${V_COMF.y} ${V_FID.x},${V_FID.y}`}
              fill="url(#paretoTriFill)"
              stroke="#334155"
              strokeWidth={1.5}
            />

            {/* Internal Grid Lines */}
            {[0.33, 0.66].map((f) => {
              const p1 = baryToXY([f, 1 - f, 0]);
              const p2 = baryToXY([f, 0, 1 - f]);
              const q1 = baryToXY([0, f, 1 - f]);
              const q2 = baryToXY([1 - f, f, 0]);
              return (
                <g key={f} stroke="#1e293b" strokeWidth={0.8} strokeDasharray="3 3">
                  <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} />
                  <line x1={q1.x} y1={q1.y} x2={q2.x} y2={q2.y} />
                </g>
              );
            })}

            {/* Vertex Labels */}
            <circle cx={V_EARTH.x} cy={V_EARTH.y} r={4} fill="#38bdf8" />
            <text x={V_EARTH.x} y={11} textAnchor="middle" fill="#38bdf8" fontSize="10" fontWeight="600">
              土方均衡 ({Math.round(paretoBary[0] * 100)}%)
            </text>

            <circle cx={V_COMF.x} cy={V_COMF.y} r={4} fill="#10b981" />
            <text x={24} y={201} textAnchor="start" fill="#10b981" fontSize="10" fontWeight="600">
              校园平顺 ({Math.round(paretoBary[1] * 100)}%)
            </text>

            <circle cx={V_FID.x} cy={V_FID.y} r={4} fill="#fbbf24" />
            <text x={216} y={201} textAnchor="end" fill="#fbbf24" fontSize="10" fontWeight="600">
              最小改动 ({Math.round(paretoBary[2] * 100)}%)
            </text>

            {/* Draggable Luminous Puck */}
            {pareto && (
              <g>
                <line x1={puck.x} y1={puck.y} x2={V_EARTH.x} y2={V_EARTH.y} stroke="#38bdf8" strokeOpacity={0.35} strokeWidth={1} />
                <line x1={puck.x} y1={puck.y} x2={V_COMF.x} y2={V_COMF.y} stroke="#10b981" strokeOpacity={0.35} strokeWidth={1} />
                <line x1={puck.x} y1={puck.y} x2={V_FID.x} y2={V_FID.y} stroke="#fbbf24" strokeOpacity={0.35} strokeWidth={1} />
                <circle cx={puck.x} cy={puck.y} r={11} fill="#10b981" fillOpacity={0.22} />
                <circle cx={puck.x} cy={puck.y} r={6} fill="#f8fafc" stroke="#10b981" strokeWidth={2.2} />
              </g>
            )}
          </svg>
        </div>

        {pareto && (
          <div className="flex items-center justify-between gap-1">
            <div className="flex gap-1">
              <QuickSnapBtn label="土方" onClick={() => scrubParetoBary([1, 0, 0])} />
              <QuickSnapBtn label="平顺" onClick={() => scrubParetoBary([0, 1, 0])} />
              <QuickSnapBtn label="原案" onClick={() => scrubParetoBary([0, 0, 1])} />
              <QuickSnapBtn label="均衡" onClick={() => scrubParetoBary([0.34, 0.33, 0.33])} />
            </div>
            <button
              type="button"
              onClick={() => commitParetoScenario()}
              className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[10px] text-slate-200 flex items-center gap-1"
            >
              <FloppyDisk size={11} />
              存为对比方案
            </button>
          </div>
        )}
      </div>

      {/* One-Click Direct Presets */}
      <div className="grid grid-cols-3 gap-1.5">
        <PresetBtn
          disabled={busy}
          label="合规最小改动"
          onClick={() =>
            void runOptimize({
              scope,
              preset: "compliance_min_change",
              enforce_min_grade: enforceMin,
              max_cut_m: capEarthwork ? maxCfM : null,
              max_fill_m: capEarthwork ? maxCfM : null,
            })
          }
        />
        <PresetBtn
          disabled={busy}
          label="土方均衡优先"
          onClick={() =>
            void runOptimize({
              scope,
              preset: "earthwork_balance",
              enforce_min_grade: enforceMin,
              max_cut_m: capEarthwork ? maxCfM : null,
              max_fill_m: capEarthwork ? maxCfM : null,
            })
          }
        />
        <PresetBtn
          disabled={busy}
          label="校园慢行平顺"
          onClick={() =>
            void runOptimize({
              scope,
              preset: "campus_comfort",
              enforce_min_grade: enforceMin,
              max_cut_m: capEarthwork ? maxCfM : null,
              max_fill_m: capEarthwork ? maxCfM : null,
            })
          }
        />
      </div>

      {/* Physical Bottlenecks Warning (if locked conflicts existed) */}
      {lastBottlenecks.length > 0 && (
        <div className="rounded-lg bg-rose-500/10 border border-rose-500/40 p-2.5 flex flex-col gap-1.5">
          <div className="flex items-center gap-1 text-[11px] font-semibold text-rose-300">
            <Warning size={13} />
            <span>锁定物理瓶颈诊断 ({lastBottlenecks.length})</span>
          </div>
          {lastBottlenecks.map((b, i) => (
            <button
              key={i}
              type="button"
              onClick={() => flyToSubsegment(b.edge_id)}
              className="text-left text-[10px] text-rose-200/90 hover:text-white leading-relaxed"
            >
              {b.reason}
            </button>
          ))}
        </div>
      )}

      {/* Multi-Scenario Comparison Table */}
      <div className="rounded-lg bg-[#111822] border border-slate-800 p-2.5 pb-3">
        <div className="flex items-center justify-between mb-2">
          <span className="font-semibold text-slate-200 flex items-center gap-1">
            <GitDiff size={13} className="text-purple-400" />
            多方案对比矩阵 ({scenarios.length})
          </span>
          <span className="text-[9.5px] text-slate-500">点击紫标叠加纵断面虚线</span>
        </div>

        <div className="flex flex-col gap-1.5 tabular-nums">
          {scenarios.map((sc) => {
            const isAct = sc.id === activeScenarioId;
            const isCmp = sc.id === compareScenarioId;
            const s = sc.summary;
            const totEw = (s.total_cut_m3 + s.total_fill_m3) / 1000;
            const baseEw = baseline
              ? (baseline.summary.total_cut_m3 + baseline.summary.total_fill_m3) / 1000
              : totEw;
            const ewDeltaPct = baseEw > 0.01 ? ((totEw - baseEw) / baseEw) * 100 : 0;

            return (
              <div
                key={sc.id}
                className={`p-2 rounded-md border transition-colors ${
                  isAct
                    ? "bg-emerald-500/10 border-emerald-500/45"
                    : "bg-[#0c1118] border-slate-800 hover:border-slate-700"
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <button
                    type="button"
                    onClick={() => activateScenario(sc.id)}
                    className="text-left font-medium text-slate-100 hover:text-emerald-300 truncate flex-1"
                  >
                    {sc.name}
                  </button>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => setCompareScenario(isCmp ? null : sc.id)}
                      title="在纵断面图中叠加为紫色对比虚线"
                      className={`px-1.5 py-0.5 rounded text-[9.5px] border ${
                        isCmp
                          ? "bg-purple-500/25 border-purple-400/60 text-purple-200"
                          : "bg-slate-800/80 border-slate-700 text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      {isCmp ? "对比中" : "对比"}
                    </button>
                    {!sc.isBaseline && (
                      <button
                        type="button"
                        onClick={() => deleteScenario(sc.id)}
                        className="p-0.5 text-slate-500 hover:text-rose-400"
                      >
                        <Trash size={11} />
                      </button>
                    )}
                  </div>
                </div>

                <div className="mt-1.5 grid grid-cols-4 gap-1 text-[9.5px] font-mono">
                  <MiniKpi label="合规" val={`${s.compliance_rate_pct.toFixed(0)}%`} />
                  <MiniKpi label="最陡" val={`${s.max_designed_grade_pct.toFixed(1)}%`} />
                  <MiniKpi
                    label="总土方"
                    val={`${totEw.toFixed(1)}k`}
                    sub={!sc.isBaseline ? `${ewDeltaPct >= 0 ? "+" : ""}${ewDeltaPct.toFixed(0)}%` : undefined}
                  />
                  <MiniKpi label="ΔCAD" val={`${s.avg_abs_delta_from_cad_m.toFixed(2)}m`} />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function QuickSnapBtn({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="px-1.5 py-0.5 rounded bg-slate-800/90 hover:bg-slate-700 text-[10px] text-slate-300"
    >
      {label}
    </button>
  );
}

function PresetBtn({
  label,
  disabled,
  onClick,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="py-1.5 px-1.5 rounded-md bg-[#131c28] hover:bg-[#1a2636] border border-slate-700/80 text-[10.5px] text-slate-200 font-medium flex items-center justify-center gap-1 disabled:opacity-40"
    >
      <Lightning size={11} className="text-emerald-400 shrink-0" />
      <span className="truncate">{label}</span>
    </button>
  );
}

function MiniKpi({ label, val, sub }: { label: string; val: string; sub?: string }) {
  return (
    <div className="bg-[#090d12] rounded px-1.5 py-1 border border-slate-800/80">
      <div className="text-slate-500 text-[8.5px]">{label}</div>
      <div className="text-slate-200 font-semibold">
        {val}
        {sub && <span className="text-emerald-400 ml-0.5 text-[8.5px]">{sub}</span>}
      </div>
    </div>
  );
}
