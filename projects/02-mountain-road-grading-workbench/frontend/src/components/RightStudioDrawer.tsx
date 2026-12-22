import { Heartbeat, Polygon, Sliders } from "@phosphor-icons/react";
import { useCimStore } from "../store/useCimStore";
import { DiagnosisTab } from "./DiagnosisTab";
import { ParetoTab } from "./ParetoTab";
import { SculptTab } from "./SculptTab";

export function RightStudioDrawer() {
  const { rightTab, setRightTab } = useCimStore();

  return (
    <aside className="w-[348px] shrink-0 border-l border-slate-800/90 bg-[#0d1219] flex flex-col h-full select-none z-10">
      <div className="grid grid-cols-3 border-b border-slate-800/90 bg-[#0b1016] p-1 gap-1 shrink-0">
        <TabBtn
          active={rightTab === "diagnosis"}
          icon={<Heartbeat size={13} />}
          label="诊断与处方"
          onClick={() => setRightTab("diagnosis")}
        />
        <TabBtn
          active={rightTab === "sculpt"}
          icon={<Sliders size={13} />}
          label="节点与分坡"
          onClick={() => setRightTab("sculpt")}
        />
        <TabBtn
          active={rightTab === "pareto"}
          icon={<Polygon size={13} />}
          label="帕累托寻优"
          onClick={() => setRightTab("pareto")}
        />
      </div>

      <div className="flex-1 min-h-0 overflow-hidden">
        {rightTab === "diagnosis" && <DiagnosisTab />}
        {rightTab === "sculpt" && <SculptTab />}
        {rightTab === "pareto" && <ParetoTab />}
      </div>
    </aside>
  );
}

function TabBtn({
  active,
  icon,
  label,
  onClick,
}: {
  active: boolean;
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`py-1.5 rounded-md text-[11px] font-medium flex items-center justify-center gap-1 transition-colors ${
        active
          ? "bg-emerald-500/18 text-emerald-300 border border-emerald-500/40"
          : "text-slate-400 hover:text-slate-200 border border-transparent"
      }`}
    >
      {icon}
      <span>{label}</span>
    </button>
  );
}
