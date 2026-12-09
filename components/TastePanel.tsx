'use client';

// ── "What Emporika learned" ────────────────────────────────────────────
//
// The learning was invisible: it ran on a profile nobody could inspect or
// reset. This sheet is the receipt — every dimension the ranker actually uses,
// signed, with the counts behind it and one button that wipes it.
//
// It reads the same vector the ranker receives (`useTaste().wireVector`), so
// what is listed here is exactly what shapes the ranking, not a summary of it.

import { useEffect } from 'react';
import {
  Brain,
  ChevronRight,
  CircleSlash2,
  Clock3,
  MousePointerClick,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  X,
} from 'lucide-react';
import { useTaste } from '@/hooks/useTaste';
import type { TasteDimension } from '@/lib/taste/ledger';

const DIMENSION_META: Record<TasteDimension, { label: string; hint: string }> = {
  type: { label: 'Product types', hint: 'Shapes which category rises first' },
  brand: { label: 'Brands', hint: 'A gentle pull, never a filter' },
  priceBand: { label: 'Price bands', hint: 'Where your budget usually lands' },
  retailer: { label: 'Retailers', hint: 'Who wins close calls' },
};

export interface TastePanelProps {
  open: boolean;
  onClose: () => void;
  /** Product types actually applied to the list behind the sheet. */
  appliedReasons?: string[];
}

export default function TastePanel({ open, onClose, appliedReasons = [] }: TastePanelProps) {
  const { summary, votes, hasSignal, clear, unhide, hiddenGroups, vector } = useTaste();

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const grouped = summary.reduce<Record<string, typeof summary>>((acc, entry) => {
    (acc[entry.dimension] ??= []).push(entry);
    return acc;
  }, {});

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center">
      <button
        type="button"
        aria-label="Close"
        onClick={onClose}
        className="absolute inset-0 bg-black/40 backdrop-blur-[2px]"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="taste-panel-title"
        className="animate-slide-up relative max-h-[85vh] w-full max-w-lg overflow-y-auto rounded-t-3xl border border-zinc-200 bg-white p-5 shadow-2xl sm:rounded-3xl dark:border-zinc-700 dark:bg-zinc-900"
      >
        <div className="mb-3 flex items-start justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-9 w-9 items-center justify-center rounded-2xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
              <Brain size={17} strokeWidth={2.2} />
            </span>
            <div>
              <h2 id="taste-panel-title" className="text-[15px] font-semibold text-zinc-900 dark:text-zinc-50">
                What Emporika learned
              </h2>
              <p className="text-[11.5px] text-zinc-500 dark:text-zinc-400">
                On this device only · {votes} {votes === 1 ? 'vote' : 'votes'} ·{' '}
                {vector.updatedAt ? `updated ${new Date(vector.updatedAt).toLocaleDateString()}` : 'no saved profile yet'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-full p-1.5 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
          >
            <X size={16} />
          </button>
        </div>

        <div className="mb-4 grid grid-cols-2 gap-2 text-[11.5px]">
          <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-2.5 dark:border-zinc-700/70 dark:bg-zinc-800/40">
            <div className="mb-1 flex items-center gap-1.5 font-medium text-zinc-700 dark:text-zinc-200">
              <MousePointerClick size={12} strokeWidth={2.3} /> Implicit
            </div>
            <p className="text-zinc-500 dark:text-zinc-400">
              Views and cart adds count at half weight
            </p>
          </div>
          <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-2.5 dark:border-zinc-700/70 dark:bg-zinc-800/40">
            <div className="mb-1 flex items-center gap-1.5 font-medium text-zinc-700 dark:text-zinc-200">
              <Clock3 size={12} strokeWidth={2.3} /> Decays
            </div>
            <p className="text-zinc-500 dark:text-zinc-400">
              Every 60 days, older taste counts for less
            </p>
          </div>
        </div>

        {appliedReasons.length > 0 && (
          <div className="mb-4 rounded-xl border border-emerald-200/70 bg-emerald-50/70 p-2.5 dark:border-emerald-500/25 dark:bg-emerald-500/10">
            <div className="mb-1 flex items-center gap-1.5 text-[11.5px] font-medium text-emerald-700 dark:text-emerald-300">
              <Sparkles size={12} strokeWidth={2.3} /> Applied to this list
            </div>
            <ul className="space-y-0.5 text-[11.5px] text-emerald-700/90 dark:text-emerald-300/90">
              {appliedReasons.slice(0, 4).map((reason) => (
                <li key={reason} className="flex items-start gap-1">
                  <ChevronRight size={11} className="mt-0.5 shrink-0" />
                  <span>{reason}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {!hasSignal ? (
          <div className="rounded-2xl border border-dashed border-zinc-300 p-5 text-center dark:border-zinc-700">
            <CircleSlash2 size={18} className="mx-auto mb-2 text-zinc-400" />
            <p className="text-[12.5px] font-medium text-zinc-700 dark:text-zinc-200">
              Nothing learned yet
            </p>
            <p className="mt-1 text-[11.5px] text-zinc-500 dark:text-zinc-400">
              Tap the thumbs on any product. Two or three votes are enough to see the
              order change.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {hiddenGroups.length > 0 && (
              <section data-taste-hidden="">
                <header className="mb-1.5 flex items-baseline justify-between gap-2">
                  <h3 className="text-[12px] font-semibold uppercase tracking-wide text-rose-600 dark:text-rose-400">
                    Hidden from your lists
                  </h3>
                  <span className="text-[10.5px] text-zinc-400 dark:text-zinc-500">
                    two thumbs-down and the group goes
                  </span>
                </header>
                <ul className="space-y-1">
                  {hiddenGroups.map((group) => (
                    <li
                      key={`hidden:${group.dimension}:${group.key}`}
                      className="flex items-center justify-between gap-2 rounded-lg bg-rose-50/70 px-2.5 py-1.5 dark:bg-rose-500/10"
                    >
                      <span className="min-w-0 truncate text-[12px] text-rose-800 dark:text-rose-200">
                        {group.label}
                        <span className="ml-1.5 text-[10.5px] text-rose-500/80 dark:text-rose-300/70">
                          {group.dimension === 'type'
                            ? 'product type'
                            : group.dimension === 'priceBand'
                              ? 'price range'
                              : group.dimension}
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() => unhide(group.dimension, group.key)}
                        className="shrink-0 rounded-full border border-rose-300/80 px-2 py-0.5 text-[11px] font-medium text-rose-700 transition-colors hover:bg-rose-100 dark:border-rose-400/40 dark:text-rose-200 dark:hover:bg-rose-500/20"
                      >
                        Show again
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}


            {(Object.keys(DIMENSION_META) as TasteDimension[]).map((dimension) => {
              const entries = grouped[dimension];
              if (!entries || entries.length === 0) return null;
              return (
                <section key={dimension}>
                  <header className="mb-1.5 flex items-baseline justify-between gap-2">
                    <h3 className="text-[12px] font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                      {DIMENSION_META[dimension].label}
                    </h3>
                    <span className="text-[10.5px] text-zinc-400 dark:text-zinc-500">
                      {DIMENSION_META[dimension].hint}
                    </span>
                  </header>
                  <ul className="space-y-1.5">
                    {entries.map((entry) => (
                      <TasteRow
                        key={`${entry.dimension}:${entry.key}`}
                        label={entry.label}
                        weight={entry.weight}
                        votes={votes}
                      />
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
        )}

        <div className="mt-5 flex items-center justify-between gap-3 border-t border-zinc-200 pt-3 dark:border-zinc-700/70">
          <p className="text-[10.5px] leading-relaxed text-zinc-400 dark:text-zinc-500">
            Your votes stay in this browser. Only the numbers are sent with your
            own search request, never as a history.
          </p>
          <button
            type="button"
            onClick={() => {
              clear();
            }}
            disabled={!hasSignal}
            className="shrink-0 rounded-full border border-zinc-300 px-3 py-1.5 text-[11.5px] font-medium text-zinc-700 transition-colors hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700 disabled:cursor-not-allowed disabled:opacity-40 dark:border-zinc-600 dark:text-zinc-200 dark:hover:border-rose-500/50 dark:hover:bg-rose-500/10 dark:hover:text-rose-300"
          >
            Forget everything
          </button>
        </div>
      </div>
    </div>
  );
}

function TasteRow({
  label,
  weight,
  votes,
}: {
  label: string;
  weight: number;
  votes: number;
}) {
  const positive = weight >= 0;
  const magnitude = Math.min(1, Math.abs(weight));
  // Counts are approximate by construction: a row is eroded by decay, so the
  // bar shows strength, and the badge shows the sign, never a fake "3 votes".
  const hint = votes > 0 ? undefined : undefined;
  return (
    <li className="flex items-center gap-2">
      <span className="w-[38%] truncate text-[12px] text-zinc-800 dark:text-zinc-100" title={label}>
        {label}
      </span>
      <span className="relative h-1.5 flex-1 overflow-hidden rounded-full bg-zinc-200/80 dark:bg-zinc-700/60">
        <span
          className={`taste-bar absolute inset-y-0 rounded-full ${
            positive ? 'left-1/2 bg-emerald-500' : 'right-1/2 bg-rose-500'
          }`}
          style={{ width: `${Math.max(4, magnitude * 50)}%` }}
        />
        <span className="absolute inset-y-0 left-1/2 w-px bg-zinc-300 dark:bg-zinc-600" />
      </span>
      <span
        className={`inline-flex w-8 shrink-0 items-center justify-end gap-0.5 text-[10.5px] font-semibold tabular-nums ${
          positive ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
        }`}
        title={hint}
      >
        {positive ? <ThumbsUp size={9} strokeWidth={2.6} /> : <ThumbsDown size={9} strokeWidth={2.6} />}
        {`${positive ? '+' : '−'}${Math.round(magnitude * 100)}`}
      </span>
    </li>
  );
}
