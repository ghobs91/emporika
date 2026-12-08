'use client';

// ── One gift guide ──────────────────────────────────────────────────────
//
// The curation page: authored copy on top, live retailer products below.
// The guide is compiled into ordinary gift searches (`curationToIntentRequests`)
// and grouped back into its editorial sections here, so the products are as
// fresh as any other search result while the structure stays hand-written.
//
// This is the same pipeline as Gift Genie — no separate endpoint, no separate
// ranking. What differs is provenance: Genie explains a *match*, a guide
// explains an *editor's reason*.

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, ArrowRight, ChevronDown, Clock3, RefreshCw, ShoppingBag, Store } from 'lucide-react';
import CurationIcon from '@/components/CurationIcon';
import ProductCard from '@/components/ProductCard';
import AddToGiftList from '@/components/AddToGiftList';
import { RESULTS_GRID_CLASS } from '@/components/ProductGrid';
import { rankedProductToUnified } from '@/lib/ranked-products';
import {
  PRICE_POINT_LABELS,
  curationToIntentRequests,
  relatedCurations,
  sectionIndexFromIntentId,
  type Curation,
  type CurationAccent,
} from '@/search/gift/curations';
import { INTERESTS } from '@/search/gift/taxonomy';
import type { GiftSearchResponse } from '@/search/gift/request';

type Phase = 'loading' | 'ready' | 'error';

/** Cards revealed per section before the shopper asks for more. */
const RESULTS_PAGE_SIZE = 8;

const PRICE_CEILINGS = [
  { value: '', label: 'Any price' },
  { value: '50', label: 'Under $50' },
  { value: '100', label: 'Under $100' },
  { value: '150', label: 'Under $150' },
] as const;

const ACCENT: Record<CurationAccent, { band: string; chip: string; rule: string; glyph: string }> = {
  blue: {
    band: 'from-blue-50 to-white dark:from-blue-950/40 dark:to-[#141414]',
    chip: 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300',
    glyph: 'bg-blue-100 text-blue-600 dark:bg-blue-900/40 dark:text-blue-300',
    rule: 'bg-blue-500',
  },
  amber: {
    band: 'from-amber-50 to-white dark:from-amber-950/40 dark:to-[#141414]',
    chip: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300',
    glyph: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
    rule: 'bg-amber-500',
  },
  emerald: {
    band: 'from-emerald-50 to-white dark:from-emerald-950/40 dark:to-[#141414]',
    chip: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300',
    glyph: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300',
    rule: 'bg-emerald-500',
  },
  rose: {
    band: 'from-rose-50 to-white dark:from-rose-950/40 dark:to-[#141414]',
    chip: 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300',
    glyph: 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300',
    rule: 'bg-rose-500',
  },
  violet: {
    band: 'from-violet-50 to-white dark:from-violet-950/40 dark:to-[#141414]',
    chip: 'bg-violet-100 text-violet-800 dark:bg-violet-900/40 dark:text-violet-300',
    glyph: 'bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-300',
    rule: 'bg-violet-500',
  },
  slate: {
    band: 'from-slate-100 to-white dark:from-slate-800/60 dark:to-[#141414]',
    chip: 'bg-slate-200 text-slate-800 dark:bg-slate-800 dark:text-slate-200',
    glyph: 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
    rule: 'bg-slate-500',
  },
};

const interestLabel = (id: string) => INTERESTS.find((entry) => entry.id === id)?.label ?? id;

export default function GiftCuration({ curation }: { curation: Curation }) {
  const [response, setResponse] = useState<GiftSearchResponse | null>(null);
  const [phase, setPhase] = useState<Phase>('loading');
  const [error, setError] = useState<string | null>(null);
  const [ceiling, setCeiling] = useState<string>('');
  const [attempt, setAttempt] = useState(0);
  const [revealed, setRevealed] = useState<Record<number, number>>({});

  const requests = useMemo(() => curationToIntentRequests(curation), [curation]);
  const searchCount = requests.length;

  // The only state this effect sets is set from the promise callbacks; the
  // transition back to "loading" happens in the retry handler, which is an
  // event, so rendering is never disturbed mid-flight.
  useEffect(() => {
    const controller = new AbortController();

    fetch('/api/gift/ideas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        intents: requests,
        // Ask for a generous slice per search: marketplaces answer with far
        // more distinct listings than Walmart or Best Buy, so a thin slice
        // lets two retailers fill the guide before the others are reached.
        resultsPerIntent: 48,
        maxResults: 120,
      }),
      signal: controller.signal,
    })
      .then(async (res) => {
        const payload = (await res.json()) as GiftSearchResponse;
        if (!res.ok && payload.status !== 'error') {
          throw new Error(`Search failed (${res.status})`);
        }
        setResponse(payload);
        setError(null);
        setPhase('ready');
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Search failed');
        setPhase('error');
      });

    return () => controller.abort();
  }, [requests, attempt]);

  const sectionIdeas = useMemo(() => {
    const buckets: Array<GiftSearchResponse['ideas']> = curation.sections.map(() => []);
    if (!response) return buckets;
    const seen = new Set<string>();
    const max = ceiling ? Number(ceiling) : undefined;

    for (const idea of response.ideas) {
      const index = sectionIndexFromIntentId(idea.intentId);
      if (index === null || !buckets[index]) continue;
      const id = idea.product.product.canonicalId;
      if (seen.has(id)) continue;
      const price = idea.product.bestOffer?.offer.price?.amount;
      if (max !== undefined && price !== undefined && price > max) continue;
      if (max !== undefined && price === undefined) continue;
      seen.add(id);
      buckets[index].push(idea);
    }
    return buckets;
  }, [response, curation.sections, ceiling]);

  const shownCount = sectionIdeas.reduce((total, bucket) => total + bucket.length, 0);
  const related = useMemo(() => relatedCurations(curation, 3), [curation]);
  const accent = ACCENT[curation.accent];

  const unavailable = response?.providersUnavailable ?? [];

  // Retailers that actually put a product in the guide — not simply the ones
  // the pipeline asked. A searched-but-empty retailer must not be counted.
  const retailerCount = useMemo(() => {
    const ids = new Set<string>();
    for (const bucket of sectionIdeas) {
      for (const idea of bucket) {
        const provider = idea.product.bestOffer?.offer.providerId;
        if (provider) ids.add(provider);
      }
    }
    return ids.size;
  }, [sectionIdeas]);
  const failedIntents = response?.intents.filter((intent) => intent.status === 'error') ?? [];

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
      <Link
        href="/gift/guides"
        className="mb-4 inline-flex items-center gap-1.5 text-xs font-semibold text-gray-500 hover:text-gray-800 dark:text-gray-400 dark:hover:text-gray-100"
      >
        <ArrowLeft size={13} /> All gift guides
      </Link>

      <header className={`rounded-3xl bg-gradient-to-b p-5 sm:p-7 ${accent.band}`}>
        <div className="flex items-center gap-2">
          <span className={`flex h-8 w-8 items-center justify-center rounded-xl ${accent.glyph}`}>
            <CurationIcon icon={curation.icon} size={15} />
          </span>
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-gray-500 dark:text-gray-400">
            Gift guide
          </p>
        </div>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight text-gray-900 sm:text-4xl dark:text-white">
          {curation.title}
        </h1>
        <p className="mt-1.5 text-sm font-medium text-gray-700 sm:text-base dark:text-gray-300">
          {curation.deck}
        </p>
        <p className="mt-3 max-w-3xl text-sm leading-relaxed text-gray-600 dark:text-gray-400">
          {curation.editorial}
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-1.5">
          {curation.tags.interests.map((id) => (
            <span key={id} className={`rounded-full px-2.5 py-1 text-[11px] font-medium ${accent.chip}`}>
              {interestLabel(id)}
            </span>
          ))}
          {curation.tags.pricePoints.map((point) => (
            <span
              key={point}
              className="rounded-full bg-white/70 px-2.5 py-1 text-[11px] font-medium text-gray-600 dark:bg-white/10 dark:text-gray-300"
            >
              {PRICE_POINT_LABELS[point]}
            </span>
          ))}
        </div>
      </header>

      <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 text-[11px] text-gray-500 dark:text-gray-400">
          <span className="inline-flex items-center gap-1">
            <ShoppingBag size={12} /> {searchCount} live searches
          </span>
          {response && (
            <>
              <span className="inline-flex items-center gap-1">
                <Store size={12} /> {retailerCount}{' '}
                {retailerCount === 1 ? 'retailer' : 'retailers'}
              </span>
              <span className="inline-flex items-center gap-1">
                <Clock3 size={12} /> {(response.timingMs / 1000).toFixed(1)}s
              </span>
            </>
          )}
          {phase === 'ready' && <span>{shownCount} products</span>}
        </div>

        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Price ceiling">
          {PRICE_CEILINGS.map((option) => (
            <button
              key={option.value || 'any'}
              type="button"
              aria-pressed={ceiling === option.value}
              onClick={() => {
                setCeiling(option.value);
                setRevealed({});
              }}
              className={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                ceiling === option.value
                  ? 'bg-gray-900 text-white dark:bg-gray-100 dark:text-gray-900'
                  : 'bg-gray-100 text-gray-600 hover:bg-gray-200 dark:bg-[#242424] dark:text-gray-300 dark:hover:bg-[#2e2e2e]'
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      {phase === 'ready' && failedIntents.length > 0 && shownCount > 0 && (
        <p className="mt-4 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
          {failedIntents.length} of {searchCount} searches came back empty or failed — the guide
          shows what did return.
        </p>
      )}

      {phase === 'error' && (
        <div className="mt-6 rounded-2xl border border-rose-200 bg-rose-50 p-5 text-sm dark:border-rose-900 dark:bg-rose-950/30">
          <p className="font-semibold text-rose-800 dark:text-rose-300">
            The retailers did not answer
          </p>
          <p className="mt-1 text-rose-700 dark:text-rose-400">{error}</p>
          <button
            type="button"
            onClick={() => {
              setPhase('loading');
              setResponse(null);
              setAttempt((value) => value + 1);
            }}
            className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700"
          >
            <RefreshCw size={12} /> Try again
          </button>
        </div>
      )}

      <div className="mt-6 space-y-9">
        {curation.sections.map((section, index) => {
          const ideas = sectionIdeas[index] ?? [];
          const visible = revealed[index] ?? RESULTS_PAGE_SIZE;
          const shown = ideas.slice(0, visible);
          const remaining = ideas.length - shown.length;
          return (
            <section key={section.heading} aria-labelledby={`section-${index}`}>
              <div className="flex items-baseline gap-2">
                <span className={`h-5 w-1 rounded-full ${accent.rule}`} aria-hidden />
                <h2
                  id={`section-${index}`}
                  className="text-lg font-semibold tracking-tight text-gray-900 dark:text-white"
                >
                  {section.heading}
                </h2>
              </div>
              <p className="mt-1 pl-3 text-sm text-gray-500 dark:text-gray-400">{section.body}</p>

              {phase === 'loading' ? (
                <ul className={`mt-3 ${RESULTS_GRID_CLASS}`} aria-busy>
                  {Array.from({ length: 4 }).map((_, skeleton) => (
                    <li key={skeleton} className="min-w-0">
                      <div className="aspect-square animate-pulse rounded-2xl bg-gray-100 dark:bg-[#242424]" />
                      <div className="mt-2 h-3 w-3/4 animate-pulse rounded bg-gray-100 dark:bg-[#242424]" />
                      <div className="mt-1.5 h-3 w-1/3 animate-pulse rounded bg-gray-100 dark:bg-[#242424]" />
                    </li>
                  ))}
                </ul>
              ) : ideas.length === 0 ? (
                <p className="mt-3 pl-3 text-xs text-gray-400 dark:text-gray-500">
                  {ceiling
                    ? `Nothing under $${ceiling} in this section right now.`
                    : 'No products came back for this section.'}
                </p>
              ) : (
                <ul className={`mt-3 ${RESULTS_GRID_CLASS}`}>
                  {shown.map((idea) => {
                    const unified = rankedProductToUnified(idea.product);
                    const listable = {
                      canonicalId: unified.id,
                      title: unified.name,
                      url: unified.productUrl,
                      provider: unified.source,
                      ...(unified.price !== undefined ? { price: unified.price } : {}),
                      currency: 'USD',
                      ...(unified.image ? { imageUrl: unified.image } : {}),
                    };
                    return (
                      <li key={idea.product.product.canonicalId} className="min-w-0">
                        <ProductCard product={unified} ranked={idea.product} hideFeedback />
                        {/* The section copy already carries the editorial line, and
                            the API's per-idea `why` repeats per search intent, so
                            only the save control sits under each card. */}
                        <div className="mt-1.5 flex justify-end">
                          <AddToGiftList product={listable} />
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}

              {remaining > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    setRevealed((current) => ({
                      ...current,
                      [index]: (current[index] ?? RESULTS_PAGE_SIZE) + RESULTS_PAGE_SIZE,
                    }))
                  }
                  className="mt-3 inline-flex items-center gap-1.5 rounded-full border border-gray-200 px-3 py-1.5 text-xs font-semibold text-gray-700 transition-colors hover:bg-gray-50 dark:border-[#3a3a3a] dark:text-gray-200 dark:hover:bg-[#1c1c1c]"
                >
                  <ChevronDown size={13} />
                  Show {Math.min(RESULTS_PAGE_SIZE, remaining)} more{' '}
                  <span className="font-normal text-gray-400 dark:text-gray-500">
                    ({remaining} left)
                  </span>
                </button>
              )}
            </section>
          );
        })}
      </div>

      {unavailable.length > 0 && (
        <p className="mt-8 text-[11px] text-gray-400 dark:text-gray-500">
          Not searched this time: {unavailable.map((entry) => entry.providerId).join(', ')}.
        </p>
      )}

      {related.length > 0 && (
        <section className="mt-10 border-t border-gray-200 pt-6 dark:border-[#2b2b2b]">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
            If you liked this guide
          </h2>
          <ul className="mt-3 grid gap-2 sm:grid-cols-3">
            {related.map((entry) => (
              <li key={entry.slug}>
                <Link
                  href={`/gift/guides/${entry.slug}`}
                  className="flex items-start justify-between gap-2 rounded-xl border border-gray-200 px-3 py-2.5 text-sm hover:border-gray-300 dark:border-[#2b2b2b] dark:hover:border-[#3a3a3a]"
                >
                  <span className="flex min-w-0 items-start gap-2">
                    <span className="mt-0.5 shrink-0 text-gray-400 dark:text-gray-500">
                      <CurationIcon icon={entry.icon} size={13} />
                    </span>
                    <span className="min-w-0">
                      <span className="block font-medium text-gray-900 dark:text-white">
                        {entry.title}
                      </span>
                      <span className="block text-xs text-gray-500 dark:text-gray-400">{entry.deck}</span>
                    </span>
                  </span>
                  <ArrowRight size={14} className="mt-1 shrink-0 text-gray-400" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
