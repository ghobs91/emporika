'use client';

// ── On-device AI opt-in ─────────────────────────────────────────────────
//
// The local model is the fine-tuned FunctionGemma-270M shopping planner
// (q4f16_1 MLC/WebLLM). It used to ship a ~0.9 GB general model that
// downloaded itself a second after paint (the Safari iOS crash); now the
// download only starts from this control. iOS shows it as an explicit opt-in.

import { Brain, Loader2 } from 'lucide-react';
import type { LocalAIPolicy } from '@/lib/webllm/capability';

/** Approximate browser download for the quantized FunctionGemma planner. */
const DOWNLOAD_LABEL = '≈300 MB';

interface LocalAIButtonProps {
  policy: LocalAIPolicy | null;
  status: 'idle' | 'loading' | 'ready' | 'fast' | 'error' | 'disabled';
  progress?: number;
  onEnable: () => void;
}

export default function LocalAIButton({ policy, status, progress = 0, onEnable }: LocalAIButtonProps) {
  if (status === 'loading') {
    return (
      <span
        data-testid="local-ai-progress"
        className="inline-flex items-center gap-1.5 rounded-full border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-900/30 px-3 py-1.5 text-[13px] font-medium text-blue-700 dark:text-blue-300"
      >
        <Loader2 size={14} className="animate-spin" />
        <span className="tabular-nums">{Math.round(progress * 100)}%</span>
        <span className="hidden sm:inline">local AI</span>
      </span>
    );
  }

  if (status === 'ready') {
    return (
      <span
        data-testid="local-ai-ready"
        className="inline-flex items-center gap-1.5 rounded-full border border-green-200 dark:border-green-800 bg-green-50 dark:bg-green-900/30 px-3 py-1.5 text-[13px] font-medium text-green-700 dark:text-green-300"
        title="Queries are planned by the model running in this browser"
      >
        <Brain size={14} />
        <span className="sm:hidden">AI on</span>
        <span className="hidden sm:inline">On-device AI on</span>
      </span>
    );
  }

  if (!policy?.offerDownload) return null;

  return (
    <button
      type="button"
      onClick={onEnable}
      data-testid="local-ai-enable"
      title={
        policy.modelCached
          ? 'Enable the model already stored in this browser'
          : `Downloads ${DOWNLOAD_LABEL} once, then queries are planned in this browser`
      }
      className="inline-flex items-center gap-1.5 rounded-full border border-gray-200 dark:border-[#4a4a4a] bg-white dark:bg-[#232323] px-3 py-1.5 text-[13px] font-medium text-gray-700 dark:text-gray-100 hover:border-gray-400 dark:hover:border-gray-400 transition-colors"
    >
      <Brain size={14} />
      <span className="sm:hidden">Enable AI</span>
      <span className="hidden sm:inline">Enable on-device AI</span>
      {!policy.modelCached && (
        <span className="tabular-nums text-gray-400 dark:text-gray-500">{DOWNLOAD_LABEL}</span>
      )}
    </button>
  );
}
