'use client';

// ── On-device AI opt-in ─────────────────────────────────────────────────
//
// The local model is the fine-tuned FunctionGemma 270M query parser (~280 MB
// in q8f16_1 WebLLM format). It used to ship a ~0.9 GB general model that
// downloaded itself a second after paint (the Safari iOS crash); now the
// download only starts from this control, and is not offered where it cannot fit.

import { Brain, Loader2 } from 'lucide-react';
import type { LocalAIPolicy } from '@/lib/webllm/capability';

/** Approximate browser download for the quantized 270M model. */
const DOWNLOAD_LABEL = '≈280 MB';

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
      title={`Downloads ${DOWNLOAD_LABEL} once, then queries are planned in this browser`}
      className="inline-flex items-center gap-1.5 rounded-full border border-gray-200 dark:border-[#4a4a4a] bg-white dark:bg-[#232323] px-3 py-1.5 text-[13px] font-medium text-gray-700 dark:text-gray-100 hover:border-gray-400 dark:hover:border-gray-400 transition-colors"
    >
      <Brain size={14} />
      <span className="hidden sm:inline">Enable on-device AI</span>
      <span className="tabular-nums text-gray-400 dark:text-gray-500">{DOWNLOAD_LABEL}</span>
    </button>
  );
}
