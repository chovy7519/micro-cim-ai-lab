import { useEffect, useRef, useState } from "react";
import { CircleNotch, WarningCircle } from "@phosphor-icons/react";
import { CampusSceneEngine, type SceneHoverInfo } from "./cim-3d/CampusScene";
import { IntentPaletteModal } from "./components/IntentPaletteModal";
import { LensSwitcher } from "./components/LensSwitcher";
import { ProfileSculptDock } from "./components/ProfileSculptDock";
import { RightStudioDrawer } from "./components/RightStudioDrawer";
import { RuleConfigModal } from "./components/RuleConfigModal";
import { TopCommandBar } from "./components/TopCommandBar";
import { useCimStore } from "./store/useCimStore";

export function App() {
  const {
    loading,
    busy,
    error,
    toast,
    project,
    controlPoints,
    evaluation,
    activeLens,
    interactionTool,
    cameraMode,
    verticalExaggeration,
    showContours,
    showCurtains,
    showSitePads,
    showRedlines,
    selectedCorridorId,
    selectedEdgeId,
    selectedCpId,
    cameraFly,
    initProject,
    setToast,
    setIntentModalOpen,
    selectEdge,
    selectCp,
    addEdgePI,
    setRightTab,
    undo,
    redo,
  } = useCimStore();

  const viewportRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<CampusSceneEngine | null>(null);
  const [hoverInfo, setHoverInfo] = useState<SceneHoverInfo | null>(null);

  // Boot project once
  useEffect(() => {
    void initProject();
  }, [initProject]);

  // Global keyboard shortcuts (Ctrl+K, Ctrl+Z, Ctrl+Y)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setIntentModalOpen(true);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !e.shiftKey) {
        const tag = (e.target as HTMLElement)?.tagName;
        if (tag !== "INPUT" && tag !== "TEXTAREA") {
          e.preventDefault();
          undo();
        }
      } else if (
        (e.ctrlKey || e.metaKey) &&
        (e.key.toLowerCase() === "y" || (e.shiftKey && e.key.toLowerCase() === "z"))
      ) {
        const tag = (e.target as HTMLElement)?.tagName;
        if (tag !== "INPUT" && tag !== "TEXTAREA") {
          e.preventDefault();
          redo();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setIntentModalOpen, undo, redo]);

  // Auto-dismiss toast
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 5500);
    return () => clearTimeout(t);
  }, [toast, setToast]);

  // Mount Three.js CIM engine
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const eng = new CampusSceneEngine(el, {
      onSelectEdge: (eid) => selectEdge(eid),
      onSelectCp: (cpId) => {
        selectCp(cpId);
        setRightTab("sculpt");
      },
      onAddPIAtEdge: (eid, s) => addEdgePI(eid, s),
      onHover: (info) => setHoverInfo(info),
    });
    engineRef.current = eng;
    return () => {
      eng.dispose();
      engineRef.current = null;
    };
  }, [selectEdge, selectCp, addEdgePI, setRightTab]);

  // Load static terrain & context when project arrives
  useEffect(() => {
    if (project && engineRef.current) {
      engineRef.current.loadProject(project);
    }
  }, [project]);

  // Sync dynamic road ribbons, curtains, pins & lens FX at 60fps
  useEffect(() => {
    if (project && evaluation && engineRef.current) {
      engineRef.current.updateDynamicState({
        controlPoints,
        evaluation,
        activeLens,
        selectedCorridorId,
        selectedEdgeId,
        selectedCpId,
      });
    }
  }, [
    project,
    controlPoints,
    evaluation,
    activeLens,
    selectedCorridorId,
    selectedEdgeId,
    selectedCpId,
  ]);

  // Sync viewport controls
  useEffect(() => {
    engineRef.current?.setExaggeration(verticalExaggeration);
  }, [verticalExaggeration]);

  useEffect(() => {
    engineRef.current?.setLayerVisibility({
      showContours,
      showCurtains,
      showSitePads,
      showRedlines,
    });
  }, [showContours, showCurtains, showSitePads, showRedlines]);

  useEffect(() => {
    engineRef.current?.setInteractionTool(interactionTool);
  }, [interactionTool]);

  useEffect(() => {
    engineRef.current?.setCameraMode(cameraMode);
  }, [cameraMode]);

  useEffect(() => {
    if (cameraFly && engineRef.current) {
      engineRef.current.flyTo(cameraFly.x, cameraFly.y, cameraFly.z, cameraFly.dist);
    }
  }, [cameraFly]);

  return (
    <div className="h-[100dvh] w-screen flex flex-col overflow-hidden bg-[#090d12] text-slate-100">
      <TopCommandBar />

      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Left+Center Workspace: 3D CIM Viewport + Bottom 2D Sculpting Profile Dock */}
        <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
          <div className="flex-1 min-h-0 relative overflow-hidden">
            <div ref={viewportRef} className="absolute inset-0" />
            <LensSwitcher />

            {/* Loading Overlay */}
            {loading && (
              <div className="absolute inset-0 z-30 bg-[#090d12]/88 flex flex-col items-center justify-center gap-3">
                <CircleNotch size={34} className="text-emerald-400 animate-spin" />
                <div className="text-[13px] font-medium text-slate-200">
                  正在加载山地示范区三维测绘地形与四维物理场...
                </div>
                <div className="text-[11px] text-slate-500">
                  10,159 个 GC200 实测高程点 · 62 段规划路网 · 167 处设计标高
                </div>
              </div>
            )}

            {/* Fatal Error Banner */}
            {error && !loading && (
              <div className="absolute inset-0 z-30 bg-[#090d12]/92 flex items-center justify-center p-6">
                <div className="max-w-md rounded-xl border border-rose-500/40 bg-[#131922] p-5 text-center">
                  <WarningCircle size={32} className="text-rose-400 mx-auto mb-2" />
                  <div className="font-semibold text-rose-200 mb-1">底座引擎连接失败</div>
                  <div className="text-[12px] text-slate-400 mb-3">{error}</div>
                  <button
                    type="button"
                    onClick={() => void initProject()}
                    className="px-4 py-1.5 rounded bg-emerald-500 text-slate-950 font-semibold text-[12px]"
                  >
                    重试连接
                  </button>
                </div>
              </div>
            )}

            {/* Subtle Solver Busy Badge */}
            {busy && !loading && (
              <div className="absolute bottom-3 left-3 z-20 px-3 py-1.5 rounded-full bg-[#0d1219]/92 border border-emerald-500/45 text-[11px] text-emerald-300 flex items-center gap-2 shadow-lg">
                <CircleNotch size={13} className="animate-spin" />
                <span>SciPy 空间约束求解器运行中...</span>
              </div>
            )}

            {/* Toast Notification */}
            {toast && (
              <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 max-w-xl px-3.5 py-2 rounded-lg bg-[#0f1723]/95 border border-emerald-500/45 text-[11.5px] text-slate-100 shadow-2xl">
                {toast}
              </div>
            )}

            {/* 3D Hover Tooltip */}
            {hoverInfo && (
              <div
                className="fixed z-40 pointer-events-none px-2.5 py-2 rounded-md bg-[#0b1017]/95 border border-slate-700 shadow-xl text-[11px] max-w-xs"
                style={{ left: hoverInfo.screenX + 14, top: hoverInfo.screenY + 14 }}
              >
                <div className="font-semibold text-slate-100 mb-0.5">{hoverInfo.title}</div>
                {hoverInfo.lines.map((l, i) => (
                  <div key={i} className="text-[10.5px] text-slate-300 font-mono">
                    {l}
                  </div>
                ))}
              </div>
            )}
          </div>

          <ProfileSculptDock />
        </div>

        {/* Right Studio Drawer */}
        <RightStudioDrawer />
      </div>

      {/* Modals */}
      <IntentPaletteModal />
      <RuleConfigModal />
    </div>
  );
}
export default App;
