import { useEffect, useRef, useState } from "react";
import { ArrowRight, Command, Sparkle, X } from "@phosphor-icons/react";
import { useCimStore } from "../store/useCimStore";
import type { IntentResponse } from "../types/cim";

const QUICK_INTENTS = [
  "锁定校门出入口，主干道最大坡度压到 5%，按土方均衡优化",
  "生成三轴帕累托流形方案",
  "切换到雨水汇流透镜并定位凹点积水陷阱",
  "切换到土方与路地衔接透镜，限制最大挖填不超过 4 米并优化",
  "对当前未标山地路线执行智能分坡",
  "切换到校园无障碍可达性视图",
  "把 6 米以下支路设为步行无障碍通道",
  "恢复原始 CAD 方案",
];

export function IntentPaletteModal() {
  const { intentModalOpen, setIntentModalOpen, runIntent, busy } = useCimStore();
  const [text, setText] = useState("");
  const [lastRes, setLastRes] = useState<IntentResponse | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (intentModalOpen) {
      setTimeout(() => inputRef.current?.focus(), 40);
    }
  }, [intentModalOpen]);

  if (!intentModalOpen) return null;

  const submit = async (cmd: string) => {
    const trimmed = cmd.trim();
    if (!trimmed) return;
    const res = await runIntent(trimmed);
    setLastRes(res);
    if (res.understood) {
      setText("");
      // Keep brief feedback visible or close smoothly on simple lens switches
      if (res.actions.length === 1 && res.actions[0].type === "switch_lens") {
        setIntentModalOpen(false);
      }
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/65 backdrop-blur-[2px] flex items-start justify-center pt-20 px-4"
      onClick={() => setIntentModalOpen(false)}
    >
      <div
        className="w-full max-w-2xl rounded-xl bg-[#0e141c] border border-slate-700/90 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 px-4 py-3 border-b border-slate-800">
          <Command size={18} className="text-emerald-400 shrink-0" />
          <input
            ref={inputRef}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void submit(text);
              if (e.key === "Escape") setIntentModalOpen(false);
            }}
            placeholder="用中文直接下达校园规划约束与优化意图..."
            className="flex-1 bg-transparent text-[14px] text-slate-100 placeholder-slate-500 focus:outline-none"
          />
          <button
            type="button"
            disabled={busy || !text.trim()}
            onClick={() => void submit(text)}
            className="px-3 py-1 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-[12px] flex items-center gap-1 disabled:opacity-40"
          >
            执行
            <ArrowRight size={13} weight="bold" />
          </button>
          <button
            type="button"
            onClick={() => setIntentModalOpen(false)}
            className="p-1 text-slate-400 hover:text-white"
          >
            <X size={16} />
          </button>
        </div>

        {/* Last Compiled Actions Feedback */}
        {lastRes && (
          <div
            className={`px-4 py-2.5 border-b border-slate-800 text-[12px] ${
              lastRes.understood ? "bg-emerald-500/8 text-emerald-200" : "bg-amber-500/10 text-amber-200"
            }`}
          >
            <div className="font-medium">{lastRes.summary}</div>
            {lastRes.actions.length > 0 && (
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {lastRes.actions.map((a, i) => (
                  <span
                    key={i}
                    className="px-2 py-0.5 rounded bg-slate-900/90 border border-emerald-500/35 text-[10px] text-emerald-300"
                  >
                    {a.label}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Quick Intent Presets */}
        <div className="p-3">
          <div className="text-[10px] font-medium uppercase tracking-wider text-slate-500 px-1 mb-2 flex items-center gap-1.5">
            <Sparkle size={11} className="text-emerald-400" />
            常用校园规划意图指令（离线即时编译为数学约束与物理动作）
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
            {QUICK_INTENTS.map((q) => (
              <button
                key={q}
                type="button"
                disabled={busy}
                onClick={() => void submit(q)}
                className="text-left px-2.5 py-2 rounded-md bg-[#131b26] hover:bg-[#1a2534] border border-slate-800 hover:border-emerald-500/40 text-[11.5px] text-slate-300 hover:text-white transition-colors"
              >
                {q}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
