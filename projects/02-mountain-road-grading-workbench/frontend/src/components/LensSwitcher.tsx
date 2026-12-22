import {
  Cube,
  CursorClick,
  Drop,
  Eye,
  MapPinPlus,
  Mountains,
  Path,
  SquareHalf,
  Wheelchair,
} from "@phosphor-icons/react";
import { useCimStore } from "../store/useCimStore";
import type { SpatialLens } from "../types/cim";

const LENSES: { id: SpatialLens; label: string; sub: string; icon: typeof Path }[] = [
  { id: "slope", label: "纵坡合规", sub: "国标色带与填挖幕墙", icon: Path },
  { id: "hydrology", label: "雨水汇流", sub: "流动水箭与凹点内涝", icon: Drop },
  { id: "geotech", label: "土方路地", sub: "挡墙与133台地断层", icon: Mountains },
  { id: "mobility", label: "校园可达", sub: "轮椅/骑行/消防卡点", icon: Wheelchair },
];

export function LensSwitcher() {
  const {
    activeLens,
    setActiveLens,
    interactionTool,
    setInteractionTool,
    cameraMode,
    setCameraMode,
    verticalExaggeration,
    setVerticalExaggeration,
    showContours,
    showCurtains,
    showSitePads,
    showRedlines,
    toggleLayer,
  } = useCimStore();

  return (
    <>
      {/* Top-left floating Spatial Physics Lens Bar */}
      <div className="absolute top-3 left-3 z-10 flex flex-col gap-2 pointer-events-auto">
        <div className="flex items-center gap-1 p-1 rounded-lg bg-[#0d1219]/92 border border-slate-800 shadow-xl backdrop-blur-sm">
          {LENSES.map((l) => {
            const Icon = l.icon;
            const active = activeLens === l.id;
            return (
              <button
                key={l.id}
                type="button"
                onClick={() => setActiveLens(l.id)}
                title={l.sub}
                className={`px-2.5 py-1.5 rounded-md text-[11px] font-medium flex items-center gap-1.5 transition-all ${
                  active
                    ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/45 shadow-sm"
                    : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/70 border border-transparent"
                }`}
              >
                <Icon size={14} weight={active ? "fill" : "regular"} />
                <span>{l.label}</span>
              </button>
            );
          })}
        </div>

        {/* Compact Dynamic Legend for Active Lens */}
        <div className="px-2.5 py-1.5 rounded-md bg-[#0d1219]/88 border border-slate-800/90 text-[10px] text-slate-300 flex items-center gap-3 w-fit">
          {activeLens === "slope" && (
            <>
              <LegendDot color="#10b981" label="舒适达标" />
              <LegendDot color="#f59e0b" label="偏陡预警" />
              <LegendDot color="#ef4444" label="超规范红线" />
              <LegendDot color="#38bdf8" label="<0.3%积水" />
              <LegendDot color="#64748b" label="未标原地形" />
              <span className="text-slate-600">|</span>
              <LegendDot color="#f43f5e" label="挖方幕墙" />
              <LegendDot color="#0ea5e9" label="填方幕墙" />
            </>
          )}
          {activeLens === "hydrology" && (
            <>
              <LegendDot color="#06b6d4" label="顺坡汇流（动态水珠）" />
              <LegendDot color="#38bdf8" label="<0.3%平坡滞水" />
              <LegendDot color="#e879f9" label="汇入凹点路段" />
              <LegendDot color="#f43f5e" label="V型凹点内涝陷阱" />
            </>
          )}
          {activeLens === "geotech" && (
            <>
              <LegendDot color="#10b981" label="平顺路地衔接" />
              <LegendDot color="#f59e0b" label="中度挖填(>1.5m)" />
              <LegendDot color="#f43f5e" label="挡墙风险(>2.5m) / 路地断层桥线" />
            </>
          )}
          {activeLens === "mobility" && (
            <>
              <LegendDot color="#10b981" label="骑行/步行舒适可达" />
              <LegendDot color="#f59e0b" label="轮椅/消防可达" />
              <LegendDot color="#ef4444" label="无障碍阻断卡点" />
              <LegendDot color="#7f1d1d" label="卡点后方不可达" />
            </>
          )}
        </div>
      </div>

      {/* Top-right inside viewport: Interaction Mode, Camera 3D/2D, Exaggeration & Layers */}
      <div className="absolute top-3 right-3 z-10 flex flex-col items-end gap-2 pointer-events-auto">
        <div className="flex items-center gap-1 p-1 rounded-lg bg-[#0d1219]/92 border border-slate-800 shadow-xl">
          <button
            type="button"
            onClick={() => setInteractionTool("select")}
            className={`px-2 py-1 rounded text-[11px] flex items-center gap-1 ${
              interactionTool === "select"
                ? "bg-slate-700 text-white"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <CursorClick size={13} />
            选择
          </button>
          <button
            type="button"
            onClick={() => setInteractionTool("add_pi")}
            title="点击任意道路中心线即刻插入新变坡点"
            className={`px-2 py-1 rounded text-[11px] flex items-center gap-1 ${
              interactionTool === "add_pi"
                ? "bg-sky-500/25 text-sky-300 border border-sky-400/50"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <MapPinPlus size={13} />
            沿路补点
          </button>

          <span className="w-px h-4 bg-slate-800 mx-0.5" />

          <button
            type="button"
            onClick={() => setCameraMode(cameraMode === "3d" ? "2d" : "3d")}
            title="切换 3D 鸟瞰 / 2D 正射总平"
            className="px-2 py-1 rounded text-[11px] text-slate-300 hover:text-white hover:bg-slate-800 flex items-center gap-1"
          >
            {cameraMode === "3d" ? <Cube size={13} /> : <SquareHalf size={13} />}
            {cameraMode === "3d" ? "3D 透视" : "2D 总平"}
          </button>
        </div>

        {/* Vertical Exaggeration + Layer Toggles */}
        <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-[#0d1219]/90 border border-slate-800 text-[11px]">
          <span className="text-slate-400 text-[10px]">高程夸张</span>
          <input
            type="range"
            min={1}
            max={4}
            step={0.25}
            value={verticalExaggeration}
            onChange={(e) => setVerticalExaggeration(parseFloat(e.target.value))}
            className="w-16 accent-emerald-400 cursor-pointer"
          />
          <span className="font-mono text-[10px] text-emerald-300 w-7 tabular-nums">
            {verticalExaggeration.toFixed(1)}x
          </span>

          <span className="w-px h-3.5 bg-slate-800" />
          <Eye size={12} className="text-slate-500" />
          <LayerChip active={showContours} label="等高线" onClick={() => toggleLayer("showContours")} />
          <LayerChip active={showCurtains} label="填挖幕墙" onClick={() => toggleLayer("showCurtains")} />
          <LayerChip active={showRedlines} label="红线" onClick={() => toggleLayer("showRedlines")} />
          <LayerChip active={showSitePads} label="133台地" onClick={() => toggleLayer("showSitePads")} />
        </div>
      </div>
    </>
  );
}

function LegendDot({ color, label }: { color: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: color }} />
      <span>{label}</span>
    </span>
  );
}

function LayerChip({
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
      className={`px-1.5 py-0.5 rounded text-[10px] border transition-colors ${
        active
          ? "bg-slate-800 text-slate-200 border-slate-600"
          : "bg-transparent text-slate-500 border-slate-800 hover:text-slate-300"
      }`}
    >
      {label}
    </button>
  );
}
