'use client';

// ── Gift Genie results ──────────────────────────────────────────────────
//
// Presentation only. All scoring already happened in `lib/gift/rank`; this
// component renders the cards and the signals behind them (learned chips,
// exploration, bundles, provider gaps) without a diagnostic panel.

import { useMemo } from 'react';
import { Lightbulb, Sparkles, ThumbsDown, ThumbsUp, TrendingUp } from 'lucide-react';
import ProductCard from '@/components/ProductCard';
import AddToGiftList from '@/components/AddToGiftList';
import { rankedProductToUnified } from '@/lib/ranked-products';
import type { GiftBrief } from '@/search/gift/types';
import type { GiftSearchResponse } from '@/search/gift/request';
import type { Bundle, RankedIdea, RankResult } from '@/lib/gift/rank';
import type { LedgerAction } from '@/lib/gift/ledger';
import { getRetailerInfo } from '@/lib/retailer';
import type { RetailerSource, UnifiedProduct } from '@/types/unified';

/**
 * Gift cards carry less text than a search result but are read at a glance,
 * so they get fewer, wider columns than `RESULTS_GRID_CLASS`.
 */
const GIFT_GRID_CLASS =
  'grid grid-cols-1 gap-x-5 gap-y-8 sm:grid-cols-2 xl:grid-cols-3';

export interface GiftRun {
  recipientId: string;
  brief: GiftBrief;
  response: GiftSearchResponse;
  result: RankResult;
  semanticSearches: number;
  semanticMatching: boolean;
}

export interface TrendSurface {
  /** Human cohort label, e.g. "women in their 30s". */
  cohortLabel: string;
  /** ISO timestamp from trends.json. */
  updatedAt: string;
  ageDays: number;
  /** Strongest active term for this cohort, if any. */
  topTerm: string | null;
  source: 'network' | 'cache' | 'none';
}

export default function GiftGenieResults({
  run,
  saved,
  dismissed,
  trend,
  onOpen,
  onInteract,
}: {
  run: GiftRun;
  saved: ReadonlySet<string>;
  dismissed: ReadonlySet<string>;
  trend: TrendSurface | null;
  onOpen: (product: UnifiedProduct) => void;
  onInteract: (idea: RankedIdea, action: LedgerAction) => void;
}) {
  const { brief, response, result } = run;

  // A single "not for them" removes the card at once; the ledger only hides
  // whole searches/interests after repeated evidence.
  const ideas = useMemo(
    () => result.ideas.filter((idea) => !dismissed.has(idea.product.product.canonicalId)),
    [result.ideas, dismissed]
  );

  const trendingCount = ideas.filter((idea) => idea.trend).length;

  return (
    <div className="space-y-5">
      {brief.droppedInterests.length > 0 && (
        <ul className="space-y-1">
          {brief.droppedInterests.map((dropped) => (
            <li key={dropped.id} className="text-xs text-amber-600 dark:text-amber-400">
              {dropped.reason}
            </li>
          ))}
        </ul>
      )}

      {response.providersUnavailable.length > 0 && (
        <ul className="space-y-1">
          {response.providersUnavailable.map((entry) => (
            <li key={entry.providerId} className="text-xs text-gray-500 dark:text-gray-400">
              {getRetailerInfo(entry.providerId as RetailerSource).label}: {entry.detail}
            </li>
          ))}
        </ul>
      )}

      {result.bundles.length > 0 && <Bundles bundles={result.bundles} onOpen={onOpen} />}

      {ideas.length === 0 ? (
        <div className="rounded-2xl border border-gray-200 p-8 text-center text-sm text-gray-500 dark:border-[#2b2b2b] dark:text-gray-400">
          Nothing came back once parts and dismissed items were filtered out. Try adding an
          interest, raising the budget, or toggling replacement parts on.
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-gray-400 dark:text-gray-500">
              {ideas.length} ideas from {response.intents.filter((i) => i.resultCount > 0).length}{' '}
              searches in {(response.timingMs / 1000).toFixed(1)}s
              {trendingCount > 0 ? ` · ${trendingCount} trend-boosted` : ''}
            </p>
            {trend && trend.source !== 'none' && (
              <TrendPill trend={trend} trendingCount={trendingCount} />
            )}
          </div>
          <div className={GIFT_GRID_CLASS} data-testid="gift-ideas-grid">
            {ideas.map((idea) => (
              <IdeaCard
                key={idea.product.product.canonicalId}
                idea={idea}
                saved={saved.has(idea.product.product.canonicalId)}
                onOpen={onOpen}
                onInteract={onInteract}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// ── Trend pill ─────────────────────────────────────────────────────────

function TrendPill({ trend, trendingCount }: { trend: TrendSurface; trendingCount: number }) {
  const freshness =
    trend.ageDays <= 1 ? 'updated today' : trend.ageDays <= 7 ? `updated ${trend.ageDays}d ago` : `updated ${trend.ageDays}d ago`;

  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-700 dark:bg-amber-950/40 dark:text-amber-300"
      title={`Trend manifest for ${trend.cohortLabel}, generated ${trend.updatedAt.slice(0, 10)}`}
    >
      <TrendingUp size={12} />
      Trending
      {trend.topTerm ? <span className="font-normal">· {trend.topTerm}</span> : null}
      {trendingCount > 0 ? (
        <span className="rounded-full bg-amber-100 px-1.5 text-[10px] dark:bg-amber-900/60">
          {trendingCount}
        </span>
      ) : null}
      <span className="font-normal text-amber-600/70 dark:text-amber-400/70">· {freshness}</span>
    </span>
  );
}

// ── Cards ──────────────────────────────────────────────────────────────

function IdeaCard({
  idea,
  saved,
  onOpen,
  onInteract,
}: {
  idea: RankedIdea;
  saved: boolean;
  onOpen: (product: UnifiedProduct) => void;
  onInteract: (idea: RankedIdea, action: LedgerAction) => void;
}) {
  const product = useMemo(() => rankedProductToUnified(idea.product), [idea.product]);

  return (
    <div className="min-w-0" data-kind={idea.productKind ?? 'other'} data-rank={idea.position}>
      <ProductCard
        product={product}
        rank={idea.position}
        ranked={idea.product}
        hideFeedback
        onClick={() => onOpen(product)}
      />
      {idea.learned.length > 0 && (
        <p
          className="mt-1 flex flex-wrap items-center gap-1 text-[10px] text-violet-700 dark:text-violet-300"
          title="Signals learned from your votes for this person"
        >
          <Sparkles size={9} />
          {idea.learned.slice(0, 2).map((reason) => (
            <span
              key={reason}
              className="rounded-full bg-violet-50 px-1.5 py-0.5 font-medium dark:bg-violet-950/40"
            >
              {reason}
            </span>
          ))}
        </p>
      )}
      {idea.exploration && (
        <p className="mt-1 flex items-center gap-1 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
          <Lightbulb size={9} />
          <span title={idea.exploration.reason}>Something new · {idea.exploration.kind.replace(/-/g, ' ')}</span>
        </p>
      )}
      {/* The votes ARE the product: every click moves this person's model, so
          they get a full-width row rather than a pair of 11px text links. */}
      <div className="mt-3 grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => onInteract(idea, 'saved')}
          aria-pressed={saved}
          className={`inline-flex min-h-10 items-center justify-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-xs font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500 ${
            saved
              ? 'border-blue-600 bg-blue-600 text-white hover:bg-blue-700'
              : 'border-gray-300 text-gray-700 hover:border-blue-500 hover:bg-blue-50 hover:text-blue-700 dark:border-[#3a3a3a] dark:text-gray-100 dark:hover:border-blue-500 dark:hover:bg-blue-950/40 dark:hover:text-blue-200'
          }`}
          title="More ideas like this one for this person"
        >
          <ThumbsUp size={14} strokeWidth={2.2} /> {saved ? 'Loved' : 'More like this'}
        </button>
        <button
          type="button"
          onClick={() => onInteract(idea, 'dismissed')}
          className="inline-flex min-h-10 items-center justify-center gap-1.5 whitespace-nowrap rounded-full border border-gray-300 px-3 text-xs font-semibold text-gray-700 transition-colors hover:border-rose-400 hover:bg-rose-50 hover:text-rose-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-500 dark:border-[#3a3a3a] dark:text-gray-100 dark:hover:border-rose-500 dark:hover:bg-rose-950/40 dark:hover:text-rose-200"
          title="Fewer ideas like this one for this person"
        >
          <ThumbsDown size={14} strokeWidth={2.2} /> Not for them
        </button>
      </div>
      <div className="mt-1.5">
        <AddToGiftList
          product={{
            canonicalId: product.id,
            title: product.name,
            url: product.productUrl,
            provider: product.source,
            ...(product.price !== undefined ? { price: product.price } : {}),
            currency: 'USD',
            ...(product.image ? { imageUrl: product.image } : {}),
          }}
        />
      </div>
    </div>
  );
}

function Bundles({ bundles, onOpen }: { bundles: Bundle[]; onOpen: (p: UnifiedProduct) => void }) {
  return (
    <div className="rounded-2xl border border-violet-200 bg-violet-50/50 p-4 dark:border-violet-900/60 dark:bg-violet-950/20">
      <p className="text-xs font-semibold uppercase tracking-wide text-violet-700 dark:text-violet-300">
        Pair them up
      </p>
      <ul className="mt-2 space-y-3">
        {bundles.map((bundle) => (
          <li key={bundle.id}>
            <p className="text-xs font-medium text-violet-800 dark:text-violet-200">{bundle.label}</p>
            <p className="text-[11px] text-violet-700/80 dark:text-violet-300/80">{bundle.rationale}</p>
            <div className="mt-1 flex flex-wrap gap-2">
              {bundle.items.map((item) => (
                <button
                  key={item.product.product.canonicalId}
                  type="button"
                  onClick={() => onOpen(rankedProductToUnified(item.product))}
                  className="rounded-full bg-white px-2.5 py-1 text-[11px] text-gray-700 shadow-sm hover:bg-gray-50 dark:bg-[#1c1c1c] dark:text-gray-200"
                >
                  {item.product.product.title.slice(0, 44)}
                  {item.price ? ` · $${item.price.toFixed(0)}` : ''}
                </button>
              ))}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ── Trend answer (natural-language question) ───────────────────────────

export function TrendAnswerCard({
  question,
  answer,
  onUseInSearch,
}: {
  question: string;
  answer: {
    summary: string;
    matches: Array<{ term: string; category: string; similarity: number }>;
    resolved: string | null;
    updatedAt: string;
    ageDays: number;
    semantic: boolean;
  };
  onUseInSearch: () => void;
}) {
  return (
    <div className="rounded-2xl border border-amber-200 bg-amber-50/60 p-4 dark:border-amber-900/60 dark:bg-amber-950/20">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-300">
          <TrendingUp size={13} /> Trend answer
        </p>
        <span className="text-[10px] text-amber-700/70 dark:text-amber-400/70">
          {answer.semantic ? 'semantic' : 'keyword'} match · manifest {answer.updatedAt.slice(0, 10)}
          {answer.ageDays > 7 ? ` · ${answer.ageDays}d old` : ''}
        </span>
      </div>

      <p className="mt-1.5 text-xs text-amber-900/80 dark:text-amber-200/80">“{question}”</p>
      <p className="mt-1 text-sm font-medium text-amber-900 dark:text-amber-100">{answer.summary}</p>

      {answer.matches.length > 0 && (
        <ul className="mt-2 flex flex-wrap gap-1.5">
          {answer.matches.map((match) => (
            <li
              key={`${match.category}:${match.term}`}
              className="rounded-full bg-white/80 px-2 py-0.5 text-[11px] text-amber-900 dark:bg-amber-900/40 dark:text-amber-100"
              title={`${match.category} · ${Math.round(match.similarity * 100)}% match`}
            >
              {match.term}
              <span className="ml-1 text-amber-600/60 dark:text-amber-400/60">
                {Math.round(match.similarity * 100)}%
              </span>
            </li>
          ))}
        </ul>
      )}

      <button
        type="button"
        onClick={onUseInSearch}
        className="mt-2.5 inline-flex items-center gap-1 rounded-full bg-amber-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-700"
      >
        <Sparkles size={11} /> Boost these in the next search
      </button>
    </div>
  );
}
