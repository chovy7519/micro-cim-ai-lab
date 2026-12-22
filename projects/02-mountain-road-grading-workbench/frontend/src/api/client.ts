import {
  autoPIStatic,
  evaluateStatic,
  exportCsvStatic,
  intentStatic,
  loadStaticProject,
  optimizeStatic,
  paretoStatic,
} from "../engine/staticDemoEngine";
import type {
  AutoPIResponse,
  CampusCIMProject,
  ControlPoint,
  FullPhysicsEvaluation,
  IntentResponse,
  OptimizeResponse,
  ParetoResponse,
  RoadTier,
  RuleEngineConfig,
} from "../types/cim";

let staticMode = import.meta.env.VITE_STATIC_DEMO === "true";

export function isStaticDemoMode(): boolean {
  return staticMode;
}

async function jsonPost<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`HTTP ${res.status}: ${text}`);
  }
  return res.json() as Promise<T>;
}

export const cimApi = {
  async fetchProject(): Promise<CampusCIMProject> {
    if (!staticMode) {
      try {
        const res = await fetch("/api/project");
        const ct = res.headers.get("content-type") ?? "";
        if (res.ok && ct.includes("application/json")) {
          return (await res.json()) as CampusCIMProject;
        }
      } catch {
        // Fall through to static demo mode cleanly (e.g. GitHub Pages)
      }
      staticMode = true;
    }
    return loadStaticProject();
  },

  async evaluate(params: {
    control_points: ControlPoint[];
    edge_tiers: Record<string, RoadTier>;
    rules: RuleEngineConfig;
    include_prescriptions?: boolean;
  }): Promise<FullPhysicsEvaluation> {
    if (staticMode) return evaluateStatic(params);
    return jsonPost<FullPhysicsEvaluation>("/api/evaluate", params);
  },

  async optimize(params: {
    control_points: ControlPoint[];
    edge_tiers: Record<string, RoadTier>;
    rules: RuleEngineConfig;
    scope: "corridor" | "corridor_auto_seed" | "designed_network" | "full_network";
    corridor_id?: string | null;
    preset: "compliance_min_change" | "earthwork_balance" | "campus_comfort" | "custom";
    w_earthwork?: number;
    w_keep_design?: number;
    w_smoothness?: number;
    w_site_tie?: number;
    enforce_max_grade?: boolean;
    enforce_min_grade?: boolean;
    use_comfort_as_max?: boolean;
    max_cut_m?: number | null;
    max_fill_m?: number | null;
  }): Promise<OptimizeResponse> {
    if (staticMode) return optimizeStatic(params);
    return jsonPost<OptimizeResponse>("/api/optimize", params);
  },

  async pareto(params: {
    control_points: ControlPoint[];
    edge_tiers: Record<string, RoadTier>;
    rules: RuleEngineConfig;
    scope: "corridor" | "corridor_auto_seed" | "designed_network" | "full_network";
    corridor_id?: string | null;
    enforce_min_grade?: boolean;
    max_cut_m?: number | null;
    max_fill_m?: number | null;
  }): Promise<ParetoResponse> {
    if (staticMode) return paretoStatic(params);
    return jsonPost<ParetoResponse>("/api/pareto", params);
  },

  async autoPI(params: {
    corridor_id: string;
    control_points: ControlPoint[];
    edge_tiers: Record<string, RoadTier>;
    rules: RuleEngineConfig;
    target_max_grade_pct?: number;
    max_new_points?: number;
  }): Promise<AutoPIResponse> {
    if (staticMode) return autoPIStatic(params);
    return jsonPost<AutoPIResponse>("/api/auto-pi", params);
  },

  async intent(params: {
    command: string;
    control_points: ControlPoint[];
    edge_tiers: Record<string, RoadTier>;
    rules: RuleEngineConfig;
    active_corridor_id?: string | null;
  }): Promise<IntentResponse> {
    if (staticMode) return intentStatic(params);
    return jsonPost<IntentResponse>("/api/intent", params);
  },

  async reloadCad(file?: File): Promise<CampusCIMProject> {
    if (staticMode) {
      throw new Error(
        "在线静态演示模式暂不支持直接上传解析 .dwg/.dxf，克隆仓库运行 ./start.ps1 即可开启完整本地 CAD 导入与 SciPy 求解后端。"
      );
    }
    const form = new FormData();
    if (file) form.append("file", file);
    const res = await fetch("/api/reload-cad", {
      method: "POST",
      body: file ? form : undefined,
    });
    if (!res.ok) throw new Error(`重载 CAD 失败: ${await res.text()}`);
    return res.json() as Promise<CampusCIMProject>;
  },

  async exportCsv(params: {
    control_points: ControlPoint[];
    edge_tiers: Record<string, RoadTier>;
    rules: RuleEngineConfig;
  }): Promise<void> {
    let blob: Blob;
    if (staticMode) {
      blob = exportCsvStatic(params);
    } else {
      const res = await fetch("/api/export/csv", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(params),
      });
      if (!res.ok) throw new Error("导出报告失败");
      blob = await res.blob();
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "山地校园示范区_道路坡度合规与土方报告.csv";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },
};
