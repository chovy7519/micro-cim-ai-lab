import { useMemo, useRef, useState } from "react";
import {
  CaretDown,
  CaretUp,
  LockSimple,
  Magnet,
  PlusCircle,
  Sparkle,
  Waves,
} from "@phosphor-icons/react";
import { interpTerrainAtS } from "../engine/physicsClient";
import { useCimStore } from "../store/useCimStore";
import type { ComplianceStatus, ControlPoint, SubSegmentEval } from "../types/cim";

const STATUS_STROKE: Record<ComplianceStatus, string> = {
  ok: "#10b981",
  comfort_warn: "#f59e0b",
  drainage_warn: "#38bdf8",
  over_limit: "#ef4444",
  extreme: "#dc2626",
  terrain_only: "#64748b",
};

interface StationNodeMarker {
  chainage: number;
  nodeId: string;
  terrainZ: number;
  cp: ControlPoint | null;
  isGate: boolean;
}

interface CorridorControlMarker {
  chainage: number;
  edgeId: string;
  localS: number;
  cp: ControlPoint;
}

interface CorridorSubItem {
  chainStart: number;
  chainEnd: number;
  zStart: number;
  zEnd: number;
  gradePct: number;
  lengthM: number;
  status: ComplianceStatus;
  mode: "designed" | "terrain_only";
  sub: SubSegmentEval;
}

export function ProfileSculptDock() {
  const {
    project,
    controlPoints,
    evaluation,
    scenarios,
    compareScenarioId,
    selectedCorridorId,
    selectedCpId,
    sculptMode,
    profileOpen,
    busy,
    selectCorridor,
    selectCp,
    setSculptMode,
    setProfileOpen,
    beginDragCp,
    dragCpToZ,
    endDragCp,
    addControlPointAtNode,
    addEdgePI,
    seedCorridorMissingNodes,
    runAutoPI,
    flyToNode,
  } = useCimStore();

  const svgRef = useRef<SVGSVGElement>(null);
  const [draggingCpId, setDraggingCpId] = useState<string | null>(null);
  const [hoverStation, setHoverStation] = useState<{ s: number; zTerr: number; edgeId: string; localS: number } | null>(null);

  const corridor = useMemo(
    () => project?.corridors.find((c) => c.id === selectedCorridorId) ?? project?.corridors[0] ?? null,
    [project, selectedCorridorId]
  );

  // Build ordered corridor profile geometry: terrain curve, subsegments, control handles, comparison curve
  const profileData = useMemo(() => {
    if (!project || !corridor || !evaluation) return null;
    const edgeMap = new Map(project.edges.map((e) => [e.id, e]));
    const nodeMap = new Map(project.nodes.map((n) => [n.id, n]));
    const cpByNode = new Map(
      controlPoints.filter((c) => c.kind === "node" && c.node_id).map((c) => [c.node_id!, c])
    );
    const cpByEdge = new Map<string, ControlPoint[]>();
    for (const c of controlPoints) {
      if (c.kind === "edge_pi" && c.edge_id) {
        cpByEdge.set(c.edge_id, [...(cpByEdge.get(c.edge_id) ?? []), c]);
      }
    }

    const compareSc = compareScenarioId
      ? scenarios.find((s) => s.id === compareScenarioId) ?? null
      : null;
    const cmpCpMap = new Map(compareSc?.controlPoints.map((c) => [c.id, c]) ?? []);

    const terrainPts: { s: number; z: number; edgeId: string; localS: number }[] = [];
    const nodeMarkers: StationNodeMarker[] = [];
    const cpMarkers: CorridorControlMarker[] = [];
    const subItems: CorridorSubItem[] = [];
    const comparePts: { s: number; z: number }[] = [];
    const edgeSpans: { edgeId: string; dir: number; chainStart: number; chainEnd: number; len: number }[] = [];

    let offset = 0;

    for (let idx = 0; idx < corridor.edge_ids.length; idx++) {
      const eid = corridor.edge_ids[idx];
      const dir = corridor.edge_directions[idx];
      const edge = edgeMap.get(eid);
      if (!edge) continue;

      const startNodeId = dir === 1 ? edge.u : edge.v;
      const endNodeId = dir === 1 ? edge.v : edge.u;

      if (idx === 0) {
        const sn = nodeMap.get(startNodeId);
        if (sn) {
          const cp = cpByNode.get(sn.id) ?? null;
          nodeMarkers.push({
            chainage: 0,
            nodeId: sn.id,
            terrainZ: sn.terrain_z,
            cp,
            isGate: sn.is_municipal_gate,
          });
          if (cp) {
            cpMarkers.push({ chainage: 0, edgeId: eid, localS: dir === 1 ? 0 : edge.length_m, cp });
            const cRef = cmpCpMap.get(cp.id);
            if (cRef) comparePts.push({ s: 0, z: cRef.design_z });
          }
        }
      }

      // Terrain samples along edge direction
      const samps = dir === 1 ? edge.samples : [...edge.samples].reverse();
      for (const samp of samps) {
        const sLocal = dir === 1 ? samp.s : edge.length_m - samp.s;
        const ch = offset + sLocal;
        if (!terrainPts.length || ch - terrainPts[terrainPts.length - 1].s > 0.2) {
          terrainPts.push({ s: ch, z: samp.z_terrain, edgeId: eid, localS: samp.s });
        }
      }

      // Intermediate edge PIs
      const pis = (cpByEdge.get(eid) ?? [])
        .map((c) => ({
          cp: c,
          sAlong: dir === 1 ? (c.station_m ?? 0) : edge.length_m - (c.station_m ?? 0),
        }))
        .sort((a, b) => a.sAlong - b.sAlong);

      for (const pi of pis) {
        const ch = offset + pi.sAlong;
        cpMarkers.push({ chainage: ch, edgeId: eid, localS: pi.cp.station_m ?? 0, cp: pi.cp });
        const cRef = cmpCpMap.get(pi.cp.id);
        if (cRef) comparePts.push({ s: ch, z: cRef.design_z });
      }

      // Subsegments
      const eSubs = evaluation.subsegments.filter((u) => u.edge_id === eid);
      const orderedSubs = dir === 1 ? eSubs : [...eSubs].reverse();
      for (const sub of orderedSubs) {
        const c0 = offset + (dir === 1 ? sub.s_start : edge.length_m - sub.s_end);
        const c1 = offset + (dir === 1 ? sub.s_end : edge.length_m - sub.s_start);
        const z0 = dir === 1 ? sub.z_start : sub.z_end;
        const z1 = dir === 1 ? sub.z_end : sub.z_start;
        subItems.push({
          chainStart: c0,
          chainEnd: c1,
          zStart: z0,
          zEnd: z1,
          gradePct: sub.signed_grade_pct * dir,
          lengthM: sub.length_m,
          status: sub.status,
          mode: sub.mode,
          sub,
        });
      }

      edgeSpans.push({
        edgeId: eid,
        dir,
        chainStart: offset,
        chainEnd: offset + edge.length_m,
        len: edge.length_m,
      });

      offset += edge.length_m;

      const en = nodeMap.get(endNodeId);
      if (en) {
        const cp = cpByNode.get(en.id) ?? null;
        nodeMarkers.push({
          chainage: offset,
          nodeId: en.id,
          terrainZ: en.terrain_z,
          cp,
          isGate: en.is_municipal_gate,
        });
        if (cp) {
          cpMarkers.push({ chainage: offset, edgeId: eid, localS: dir === 1 ? edge.length_m : 0, cp });
          const cRef = cmpCpMap.get(cp.id);
          if (cRef) comparePts.push({ s: offset, z: cRef.design_z });
        }
      }
    }

    const allZ = [
      ...terrainPts.map((p) => p.z),
      ...cpMarkers.map((m) => m.cp.design_z),
      ...comparePts.map((p) => p.z),
    ];
    const zMinRaw = allZ.length ? Math.min(...allZ) : 60;
    const zMaxRaw = allZ.length ? Math.max(...allZ) : 100;
    const zPad = Math.max(2.5, (zMaxRaw - zMinRaw) * 0.22);

    const trapCpIds = new Set(evaluation.hydrology.ponding_traps.map((t) => t.cp_id));
    const gbByCp = new Map(
      evaluation.grade_breaks.filter((g) => g.corridor_id === corridor.id).map((g) => [g.cp_id, g])
    );

    const unmarkedCount = nodeMarkers.filter((m) => !m.cp).length;

    return {
      totalLen: Math.max(offset, 1),
      zMin: Math.floor(zMinRaw - zPad),
      zMax: Math.ceil(zMaxRaw + zPad),
      terrainPts,
      nodeMarkers,
      cpMarkers,
      subItems,
      comparePts,
      edgeSpans,
      trapCpIds,
      gbByCp,
      unmarkedCount,
    };
  }, [project, corridor, controlPoints, evaluation, scenarios, compareScenarioId]);

  if (!project || !corridor || !profileData) return null;

  const VB_W = 1080;
  const VB_H = 196;
  const PAD_L = 50;
  const PAD_R = 24;
  const PAD_T = 22;
  const PAD_B = 28;
  const plotW = VB_W - PAD_L - PAD_R;
  const plotH = VB_H - PAD_T - PAD_B;

  const sx = (s: number) => PAD_L + (s / profileData.totalLen) * plotW;
  const sy = (z: number) =>
    PAD_T + (1 - (z - profileData.zMin) / Math.max(profileData.zMax - profileData.zMin, 1)) * plotH;
  const invY = (svgY: number) =>
    profileData.zMin + (1 - (svgY - PAD_T) / plotH) * (profileData.zMax - profileData.zMin);
  const invX = (svgX: number) =>
    Math.max(0, Math.min(profileData.totalLen, ((svgX - PAD_L) / plotW) * profileData.totalLen));

  const getSvgCoords = (clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const rect = svg.getBoundingClientRect();
    return {
      x: ((clientX - rect.left) / rect.width) * VB_W,
      y: ((clientY - rect.top) / rect.height) * VB_H,
    };
  };

  const handleSvgPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const { x, y } = getSvgCoords(e.clientX, e.clientY);
    if (draggingCpId) {
      const zNew = Math.max(profileData.zMin - 4, Math.min(profileData.zMax + 4, invY(y)));
      dragCpToZ(draggingCpId, zNew);
      return;
    }
    if (x >= PAD_L && x <= VB_W - PAD_R) {
      const sChain = invX(x);
      const span = profileData.edgeSpans.find((sp) => sChain >= sp.chainStart && sChain <= sp.chainEnd + 0.01);
      if (span) {
        const edge = project.edges.find((ed) => ed.id === span.edgeId);
        if (edge) {
          const dAlong = sChain - span.chainStart;
          const localS = span.dir === 1 ? dAlong : edge.length_m - dAlong;
          setHoverStation({
            s: sChain,
            zTerr: interpTerrainAtS(edge, localS),
            edgeId: edge.id,
            localS,
          });
          return;
        }
      }
    }
    setHoverStation(null);
  };

  const handleSvgPointerUp = () => {
    if (draggingCpId) {
      setDraggingCpId(null);
      endDragCp();
    }
  };

  const handleDoubleClickProfile = (e: React.MouseEvent<SVGSVGElement>) => {
    const { x, y } = getSvgCoords(e.clientX, e.clientY);
    if (x < PAD_L || x > VB_W - PAD_R) return;
    const sChain = invX(x);
    const span = profileData.edgeSpans.find((sp) => sChain >= sp.chainStart && sChain <= sp.chainEnd + 0.01);
    if (!span) return;
    const edge = project.edges.find((ed) => ed.id === span.edgeId);
    if (!edge) return;
    const dAlong = sChain - span.chainStart;
    const localS = span.dir === 1 ? dAlong : edge.length_m - dAlong;
    const zClick = Math.round(invY(y) * 100) / 100;
    addEdgePI(edge.id, localS, zClick);
  };

  // Terrain polyline string
  const terrainPath = profileData.terrainPts
    .map((p, i) => `${i === 0 ? "M" : "L"}${sx(p.s).toFixed(1)},${sy(p.z).toFixed(1)}`)
    .join(" ");

  // Horizontal elevation grid ticks (4 ticks)
  const yTicks = [0, 0.33, 0.66, 1].map(
    (f) => profileData.zMin + f * (profileData.zMax - profileData.zMin)
  );
  // Station ticks every ~100m
  const sStep = profileData.totalLen > 900 ? 200 : profileData.totalLen > 400 ? 100 : 50;
  const xTicks: number[] = [];
  for (let s = 0; s <= profileData.totalLen; s += sStep) xTicks.push(s);

  // Horizontal collision-avoidance for top node & CP elevation labels on long corridors
  const visibleTopLabelKeys = new Set<string>();
  const labelCandidates: { key: string; cx: number; priority: number }[] = [];
  profileData.cpMarkers.forEach((m) => {
    const key = `cp:${m.cp.id}:${m.chainage.toFixed(1)}`;
    const isSel = m.cp.id === selectedCpId || m.cp.id === draggingCpId;
    labelCandidates.push({
      key,
      cx: sx(m.chainage),
      priority: isSel ? 3 : m.cp.locked ? 2 : 1,
    });
  });
  profileData.nodeMarkers.forEach((nm) => {
    if (!nm.cp) {
      labelCandidates.push({
        key: `nm:${nm.nodeId}:${nm.chainage.toFixed(1)}`,
        cx: sx(nm.chainage),
        priority: 0,
      });
    }
  });
  const placedXs: number[] = [];
  labelCandidates
    .sort((a, b) => b.priority - a.priority || a.cx - b.cx)
    .forEach((cand) => {
      const minGap = cand.priority === 0 ? 44 : 68;
      if (cand.priority === 3 || placedXs.every((px) => Math.abs(px - cand.cx) >= minGap)) {
        visibleTopLabelKeys.add(cand.key);
        placedXs.push(cand.cx);
      }
    });

  return (
    <section
      className={`shrink-0 border-t border-slate-800/90 bg-[#0c1118] transition-all select-none z-10 ${
        profileOpen ? "h-[246px]" : "h-9"
      } flex flex-col`}
    >
      {/* Dock Header */}
      <div className="h-9 shrink-0 px-3 border-b border-slate-800/80 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => setProfileOpen(!profileOpen)}
            className="text-slate-400 hover:text-white flex items-center gap-1 text-[11px] font-medium"
          >
            {profileOpen ? <CaretDown size={13} /> : <CaretUp size={13} />}
            <span>道路纵断面雕塑坞</span>
          </button>

          <select
            value={corridor.id}
            onChange={(e) => selectCorridor(e.target.value)}
            className="h-6 rounded bg-[#131b26] border border-slate-700/80 px-2 text-[11px] text-slate-100 focus:outline-none focus:border-emerald-500"
          >
            {project.corridors.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} · {c.total_length_m.toFixed(0)}m (宽{c.avg_width_m.toFixed(0)}m)
              </option>
            ))}
          </select>

          <span className="hidden md:inline text-[10px] text-slate-500">
            拖拽圆点实时调坡 · 双击空白插变坡点 · 点击虚线节点激活补点
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {/* Sculpt Mode Toggle: Elastic Constraint Propagation vs Pin Point */}
          <div className="flex items-center rounded bg-[#131b26] border border-slate-700/80 p-0.5 text-[10px]">
            <button
              type="button"
              onClick={() => setSculptMode("elastic")}
              title="拖拽节点时，周边未锁定路网按国标最大/最小纵坡实时弹性联动"
              className={`px-2 py-0.5 rounded flex items-center gap-1 transition-colors ${
                sculptMode === "elastic"
                  ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"
                  : "text-slate-400 hover:text-slate-200 border border-transparent"
              }`}
            >
              <Waves size={12} />
              弹性联动雕塑
            </button>
            <button
              type="button"
              onClick={() => setSculptMode("pin")}
              title="仅移动当前拖动的单个节点标高"
              className={`px-2 py-0.5 rounded flex items-center gap-1 transition-colors ${
                sculptMode === "pin"
                  ? "bg-slate-700 text-white border border-slate-600"
                  : "text-slate-400 hover:text-slate-200 border border-transparent"
              }`}
            >
              <Magnet size={12} />
              单点精调
            </button>
          </div>

          {profileData.unmarkedCount > 0 && (
            <button
              type="button"
              onClick={() => seedCorridorMissingNodes(corridor.id)}
              className="h-6 px-2 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[10px] text-slate-200 flex items-center gap-1"
            >
              <PlusCircle size={12} />
              补齐 {profileData.unmarkedCount} 缺失节点
            </button>
          )}

          <button
            type="button"
            disabled={busy}
            onClick={() => void runAutoPI(corridor.id, 6.0)}
            title="按山地曲率自动布设变坡点并优化至 ≤ 6%"
            className="h-6 px-2 rounded bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/40 text-[10px] text-sky-300 flex items-center gap-1 disabled:opacity-40"
          >
            <Sparkle size={12} />
            智能山地分坡
          </button>
        </div>
      </div>

      {/* Interactive SVG Engineering Profile */}
      {profileOpen && (
        <div className="flex-1 min-h-0 px-2 py-1 relative">
          <svg
            ref={svgRef}
            viewBox={`0 0 ${VB_W} ${VB_H}`}
            preserveAspectRatio="none"
            className="w-full h-full cursor-crosshair"
            onPointerMove={handleSvgPointerMove}
            onPointerUp={handleSvgPointerUp}
            onPointerLeave={handleSvgPointerUp}
            onDoubleClick={handleDoubleClickProfile}
          >
            {/* Gridlines */}
            {yTicks.map((zv, i) => (
              <g key={i}>
                <line
                  x1={PAD_L}
                  x2={VB_W - PAD_R}
                  y1={sy(zv)}
                  y2={sy(zv)}
                  stroke="#1e293b"
                  strokeDasharray="3 3"
                  strokeWidth={0.8}
                />
                <text
                  x={PAD_L - 6}
                  y={sy(zv) + 3}
                  textAnchor="end"
                  fill="#64748b"
                  fontSize="9.5"
                  fontFamily="monospace"
                >
                  {zv.toFixed(0)}m
                </text>
              </g>
            ))}

            {xTicks.map((sv) => (
              <g key={sv}>
                <line
                  x1={sx(sv)}
                  x2={sx(sv)}
                  y1={PAD_T}
                  y2={VB_H - PAD_B}
                  stroke="#182230"
                  strokeWidth={0.8}
                />
                <text
                  x={sx(sv)}
                  y={VB_H - 9}
                  textAnchor="middle"
                  fill="#64748b"
                  fontSize="9"
                  fontFamily="monospace"
                >
                  K0+{String(Math.round(sv)).padStart(3, "0")}
                </text>
              </g>
            ))}

            {/* Cut/Fill Shaded Polygons between Designed Subsegments & Terrain */}
            {profileData.subItems
              .filter((it) => it.mode === "designed")
              .map((it) => {
                const subTerr = profileData.terrainPts.filter(
                  (p) => p.s >= it.chainStart - 0.5 && p.s <= it.chainEnd + 0.5
                );
                if (subTerr.length < 2) return null;
                const avgTerr = subTerr.reduce((a, p) => a + p.z, 0) / subTerr.length;
                const avgDes = 0.5 * (it.zStart + it.zEnd);
                const isFill = avgDes >= avgTerr;
                const polyPts = [
                  `${sx(it.chainStart).toFixed(1)},${sy(it.zStart).toFixed(1)}`,
                  `${sx(it.chainEnd).toFixed(1)},${sy(it.zEnd).toFixed(1)}`,
                  ...subTerr
                    .slice()
                    .reverse()
                    .map((p) => `${sx(p.s).toFixed(1)},${sy(p.z).toFixed(1)}`),
                ].join(" ");
                return (
                  <polygon
                    key={`cf-${it.sub.id}`}
                    points={polyPts}
                    fill={isFill ? "rgba(14,165,233,0.18)" : "rgba(244,63,94,0.18)"}
                  />
                );
              })}

            {/* Natural Terrain Curve */}
            <path
              d={terrainPath}
              fill="none"
              stroke="#94a3b8"
              strokeWidth={1.3}
              strokeDasharray="4 3"
              opacity={0.75}
            />

            {/* Comparison Baseline / Scenario Overlay */}
            {profileData.comparePts.length >= 2 && (
              <path
                d={profileData.comparePts
                  .map((p, i) => `${i === 0 ? "M" : "L"}${sx(p.s).toFixed(1)},${sy(p.z).toFixed(1)}`)
                  .join(" ")}
                fill="none"
                stroke="#c084fc"
                strokeWidth={1.4}
                strokeDasharray="6 3"
                opacity={0.85}
              />
            )}

            {/* Subsegment Design Lines + Grade Engineering Annotations */}
            {profileData.subItems.map((it) => {
              const x1 = sx(it.chainStart);
              const y1 = sy(it.zStart);
              const x2 = sx(it.chainEnd);
              const y2 = sy(it.zEnd);
              const mx = 0.5 * (x1 + x2);
              const my = 0.5 * (y1 + y2);
              const spanPx = Math.abs(x2 - x1);
              return (
                <g key={it.sub.id}>
                  <line
                    x1={x1}
                    y1={y1}
                    x2={x2}
                    y2={y2}
                    stroke={STATUS_STROKE[it.status]}
                    strokeWidth={it.mode === "designed" ? 2.8 : 1.5}
                    strokeDasharray={it.mode === "designed" ? undefined : "2 4"}
                  />
                  {spanPx > 46 && (
                    <text
                      x={mx}
                      y={my - 7}
                      textAnchor="middle"
                      fill={it.mode === "designed" ? STATUS_STROKE[it.status] : "#94a3b8"}
                      fontSize="9.5"
                      fontWeight="600"
                      fontFamily="monospace"
                    >
                      {it.mode === "designed"
                        ? `${it.gradePct >= 0 ? "+" : ""}${it.gradePct.toFixed(2)}% / ${it.lengthM.toFixed(0)}m`
                        : `原地形≤${it.sub.terrain_max_local_grade_pct.toFixed(1)}%`}
                    </text>
                  )}
                </g>
              );
            })}

            {/* Unmarked Topology Node Clickable Anchors */}
            {profileData.nodeMarkers.map((nm) => (
              <g key={`nm-${nm.nodeId}-${nm.chainage.toFixed(1)}`}>
                <line
                  x1={sx(nm.chainage)}
                  x2={sx(nm.chainage)}
                  y1={PAD_T}
                  y2={VB_H - PAD_B}
                  stroke={nm.cp ? "#1e293b" : "#334155"}
                  strokeDasharray="2 3"
                  strokeWidth={0.7}
                />
                {!nm.cp && (
                  <g
                    className="cursor-pointer"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      addControlPointAtNode(nm.nodeId);
                    }}
                  >
                    <circle
                      cx={sx(nm.chainage)}
                      cy={sy(nm.terrainZ)}
                      r={4.5}
                      fill="#0f172a"
                      stroke="#94a3b8"
                      strokeWidth={1.4}
                      strokeDasharray="2 1"
                    />
                    {visibleTopLabelKeys.has(`nm:${nm.nodeId}:${nm.chainage.toFixed(1)}`) && (
                      <text
                        x={sx(nm.chainage)}
                        y={PAD_T - 6}
                        textAnchor="middle"
                        fill="#64748b"
                        fontSize="8.5"
                        fontFamily="monospace"
                      >
                        +{nm.nodeId}
                      </text>
                    )}
                  </g>
                )}
              </g>
            ))}

            {/* Draggable Control Point Handles */}
            {profileData.cpMarkers.map((m) => {
              const cx = sx(m.chainage);
              const cy = sy(m.cp.design_z);
              const selected = m.cp.id === selectedCpId || m.cp.id === draggingCpId;
              const isTrap = profileData.trapCpIds.has(m.cp.id);
              const gb = profileData.gbByCp.get(m.cp.id);

              return (
                <g
                  key={`cp-${m.cp.id}-${m.chainage.toFixed(1)}`}
                  className={m.cp.locked ? "cursor-not-allowed" : "cursor-ns-resize"}
                  onPointerDown={(ev) => {
                    ev.stopPropagation();
                    selectCp(m.cp.id);
                    if (m.cp.node_id) flyToNode(m.cp.node_id);
                    if (!m.cp.locked) {
                      (ev.currentTarget as Element).setPointerCapture(ev.pointerId);
                      beginDragCp();
                      setDraggingCpId(m.cp.id);
                    }
                  }}
                >
                  {isTrap && (
                    <circle
                      cx={cx}
                      cy={cy}
                      r={10}
                      fill="none"
                      stroke="#e879f9"
                      strokeWidth={1.6}
                      strokeDasharray="3 2"
                    />
                  )}
                  <circle
                    cx={cx}
                    cy={cy}
                    r={selected ? 6.5 : 5}
                    fill={m.cp.locked ? "#f59e0b" : m.cp.kind === "edge_pi" ? "#38bdf8" : "#f8fafc"}
                    stroke={selected ? "#10b981" : "#090d12"}
                    strokeWidth={2}
                  />
                  {visibleTopLabelKeys.has(`cp:${m.cp.id}:${m.chainage.toFixed(1)}`) && (
                    <text
                      x={cx}
                      y={PAD_T - 6}
                      textAnchor="middle"
                      fill={selected ? "#10b981" : m.cp.locked ? "#fbbf24" : "#cbd5e1"}
                      fontSize="9"
                      fontFamily="monospace"
                      fontWeight={selected ? "700" : "500"}
                    >
                      {m.cp.node_id ?? "PI"} {m.cp.design_z.toFixed(2)}
                    </text>
                  )}
                  {gb?.warn && (
                    <text
                      x={cx}
                      y={cy + 16}
                      textAnchor="middle"
                      fill="#fbbf24"
                      fontSize="8.5"
                      fontFamily="monospace"
                    >
                      Δi={gb.delta_grade_pct.toFixed(1)}%
                    </text>
                  )}
                </g>
              );
            })}

            {/* Hover crosshair readout */}
            {hoverStation && !draggingCpId && (
              <g pointerEvents="none">
                <line
                  x1={sx(hoverStation.s)}
                  x2={sx(hoverStation.s)}
                  y1={PAD_T}
                  y2={VB_H - PAD_B}
                  stroke="#38bdf8"
                  strokeWidth={0.8}
                  strokeDasharray="2 2"
                />
                <text
                  x={Math.min(VB_W - 110, sx(hoverStation.s) + 6)}
                  y={VB_H - PAD_B - 6}
                  fill="#38bdf8"
                  fontSize="9"
                  fontFamily="monospace"
                >
                  K0+{Math.round(hoverStation.s)} · 原地形 {hoverStation.zTerr.toFixed(2)}m
                </text>
              </g>
            )}
          </svg>

          {/* Mini corner badges for comparison & lock reminder */}
          <div className="absolute bottom-1.5 right-3 flex items-center gap-3 text-[10px] text-slate-400 pointer-events-none">
            <span className="inline-flex items-center gap-1">
              <span className="w-3 border-t border-dashed border-slate-400" />
              原地形线
            </span>
            {compareScenarioId && (
              <span className="inline-flex items-center gap-1 text-purple-300">
                <span className="w-3 border-t border-dashed border-purple-400" />
                对比方案叠加
              </span>
            )}
            <span className="inline-flex items-center gap-1 text-amber-300/90">
              <LockSimple size={10} /> 琥珀色点为锁定标高
            </span>
          </div>
        </div>
      )}
    </section>
  );
}
