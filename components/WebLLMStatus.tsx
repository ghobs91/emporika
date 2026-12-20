'use client';

// ── WebLLM status indicator ────────────────────────────────────────────
//
// Shows one of:
// - "Local AI planner ready."           (green, Brain icon)
// - "Loading local AI planner: 42%."    (blue, spinner)
// - "Using fast search mode"            (gray, Zap icon — normal fallback)
// - "AI planner error"                  (amber, AlertTriangle — real error)

import { useEffect, useState } from 'react';
import { Brain, Loader2, Zap, AlertTriangle } from 'lucide-react';

export type WebLLMStatus = 'idle' | 'loading' | 'ready' | 'fast' | 'error' | 'disabled';

interface WebLLMStatusProps {
  status: WebLLMStatus;
  progress?: number;
  error?: string;
}

export default function WebLLMStatusIndicator({ status, progress = 0, error }: WebLLMStatusProps) {
  if (status === 'idle' || status === 'disabled') return null;

  const configs: Record<WebLLMStatus, { icon: React.ReactNode; text: string; className: string }> = {
    idle: { icon: null, text: '', className: '' },
    disabled: { icon: null, text: '', className: '' },
    ready: {
      icon: <Brain size={14} />,
      text: 'Local AI planner ready.',
      className: 'bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-400 border-green-200 dark:border-green-800',
    },
    loading: {
      icon: <Loader2 size={14} className="animate-spin" />,
      text: `Loading local AI planner: ${Math.round(progress * 100)}%`,
      className: 'bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-400 border-blue-200 dark:border-blue-800',
    },
    fast: {
      icon: <Zap size={14} />,
      text: 'Using fast search mode',
      className: 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-400 border-gray-200 dark:border-gray-700',
    },
    error: {
      icon: <AlertTriangle size={14} />,
      text: 'AI planner error',
      className: 'bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-400 border-amber-200 dark:border-amber-800',
    },
  };

  const config = configs[status];
  if (!config.icon) return null;

  return (
    <div
      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border transition-all duration-200 ${config.className}`}
      title={status === 'error' ? error : status === 'fast' ? 'Local AI model unavailable — using server-side deterministic planner' : undefined}
    >
      {config.icon}
      <span>{config.text}</span>
    </div>
  );
}

/**
 * Toggle between AI-assisted and fast search modes.
 */
interface SearchModeToggleProps {
  aiEnabled: boolean;
  onToggle: () => void;
}

export function SearchModeToggle({ aiEnabled, onToggle }: SearchModeToggleProps) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={aiEnabled ? 'AI search on. Turn off AI search' : 'Fast search. Turn on AI search'}
      aria-pressed={aiEnabled}
      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border transition-all duration-200 ${
        aiEnabled
          ? 'bg-purple-100 dark:bg-purple-900/30 text-purple-700 dark:text-purple-400 border-purple-200 dark:border-purple-800'
          : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-400 border-gray-200 dark:border-gray-700'
      }`}
    >
      {aiEnabled ? <Brain size={14} /> : <Zap size={14} />}
      {/* Text label costs ~90px, which on a phone squeezes the search field to
          a sliver. Icon-only there; the aria-label keeps it announced. */}
      <span className="hidden sm:inline">{aiEnabled ? 'AI search on' : 'Fast search'}</span>
    </button>
  );
}


interface LocalAIErrorNoticeProps {
  message?: string | null;
}

/**
 * Full-width explanation shown whenever the on-device planner could not be
 * used. Status pills and tooltips are too easy to miss; this states the
 * reason in plain text next to the query interpretation.
 */
export function LocalAIErrorNotice({ message }: LocalAIErrorNoticeProps) {
  if (!message) return null;
  return (
    <div
      data-testid="local-ai-error"
      role="alert"
      className="mb-4 flex items-start gap-2.5 rounded-xl border border-amber-300/80 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/30 px-4 py-3 text-[13px] text-amber-900 dark:text-amber-200"
    >
      <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
      <div className="min-w-0">
        <p className="font-semibold">On-device AI did not interpret this query</p>
        <p className="mt-0.5 leading-snug">{message}</p>
      </div>
    </div>
  );
}
