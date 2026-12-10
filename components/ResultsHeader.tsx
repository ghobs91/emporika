'use client';

// ── Results header ─────────────────────────────────────────────────────
//
// The search screen used to stack three separate pills — a coloured coverage
// chip, a coloured query chip and a coloured "tuned" chip — each on its own row
// with no container. Nothing said which was a filter, which was a status and
// which was an action, so the shopper read them as noise.
//
// This header gives that information one frame with two rows and a hairline
// between them:
//
//   row 1 — what was searched for (text, editable) · how many items · tuning
//   row 2 — which retailers answered, and with how many products
//
// Only the row-1 controls are interactive; coverage is a status, so it stays
// plain text with colour reserved for the retailers that need attention.

import { Sparkles } from 'lucide-react';
import type { ProviderStatus } from '@/types/unified';
import ProviderStatusBar from '@/components/ProviderStatusBar';
import SearchPromptPills from '@/components/SearchPromptPills';

interface ResultsHeaderProps {
  query: string;
  onQueryChange?: (query: string) => void;
  /** Number of results currently shown after source/filter selection. */
  itemCount?: number;
  statuses?: ProviderStatus[];
  streaming?: boolean;
  /** Voted-on personalisation surface, folded into the header instead of a pill. */
  tuned?: { votes: number; onOpen: () => void };
  /** Shopify external merchants present in the results, by name and count. */
  merchants?: Array<{ name: string; count: number }>;
}

export default function ResultsHeader({
  query,
  onQueryChange,
  itemCount,
  statuses = [],
  streaming,
  tuned,
  merchants = [],
}: ResultsHeaderProps) {
  const hasCoverage = statuses.length > 0 || merchants.length > 0 || streaming;
  if (!query && !hasCoverage) return null;

  return (
    <section
      aria-label="Search summary"
      className="mb-4 overflow-hidden rounded-xl border border-gray-200 bg-white dark:border-[#3a3a3a] dark:bg-[#1e1e1e]"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3.5 py-2.5">
        <div className="min-w-0 flex-1">
          <SearchPromptPills query={query} {...(onQueryChange ? { onChange: onQueryChange } : {})} />
        </div>

        {typeof itemCount === 'number' && (
          <span className="shrink-0 text-[11.5px] tabular-nums text-gray-400 dark:text-gray-500">
            {itemCount.toLocaleString()} {itemCount === 1 ? 'item' : 'items'}
          </span>
        )}

        {tuned && (
          <button
            type="button"
            onClick={tuned.onOpen}
            className="inline-flex shrink-0 items-center gap-1 text-[11.5px] font-medium text-emerald-700 underline-offset-2 transition-colors hover:text-emerald-800 hover:underline dark:text-emerald-300 dark:hover:text-emerald-200"
            aria-label="What Emporika has learned about your taste"
          >
            <Sparkles size={11} strokeWidth={2.4} aria-hidden />
            Tuned · {tuned.votes} {tuned.votes === 1 ? 'vote' : 'votes'}
          </button>
        )}
      </div>

      {hasCoverage && (
        <div className="border-t border-gray-100 px-3.5 py-2 dark:border-[#2e2e2e]">
          <ProviderStatusBar
            statuses={statuses}
            merchants={merchants}
            showCounts={statuses.length > 1}
            {...(streaming ? { streaming } : {})}
          />
        </div>
      )}
    </section>
  );
}
