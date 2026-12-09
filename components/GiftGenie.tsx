'use client';

// ── Gift Genie ─────────────────────────────────────────────────────────
//
// Local-first by construction:
//   • the recipient profile is built and stored in this browser only;
//   • the *brief* (which searches to run) is computed here, not on a server;
//   • only search terms, a budget ceiling and age exclusions are sent out;
//   • ranking, type filtering, dedupe, bundling and learning all happen on
//     this device, including the embedding model when semantic search is on.
//
// No model calls, no profile uploads, no third-party analytics.

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import {
  Gift, Plus, Sparkles, Trash2, Pencil, Loader2, RefreshCw, AlertCircle,
  Bookmark, Compass, ShieldCheck,
} from 'lucide-react';
import ProductModal from '@/components/ProductModal';
import GiftRecipientWizard from '@/components/GiftRecipientWizard';
import GiftGenieResults, { type GiftRun, type TrendSurface } from '@/components/GiftGenieResults';
import { useGiftRecipients, useHydrated } from '@/hooks/useGiftRecipients';
import { useRegisterRefresh } from '@/hooks/useRegisterRefresh';
import {
  AGE_BRACKET_LABELS,
  GENDER_LABELS,
  INTERESTS,
  ageBracketForAge,
} from '@/search/gift/taxonomy';
import type { RecipientDraft } from '@/lib/gift-recipients';
import { buildGiftBrief } from '@/search/gift/brief';
import { briefToIntentRequests } from '@/search/gift/request';
import type { GiftIntentRequest, GiftSearchResponse } from '@/search/gift/request';
import type { GiftRecipient } from '@/search/gift/types';
import { getRetailerInfo } from '@/lib/retailer';
import type { RetailerSource, UnifiedProduct } from '@/types/unified';
import {
  getLedgerServerSnapshot,
  getLedgerSnapshot,
  recordGiftVote,
  signalsForIdea,
  subscribeLedger,
  type Ledger,
  type LedgerAction,
} from '@/lib/gift/ledger';
import {
  getSemanticState,
  subscribeSemantic,
} from '@/lib/gift/semantic';
import { embedProducts, embedQuery, matchCorpus } from '@/lib/gift/semantic-search';
import { rankGiftIdeas, type RankedIdea } from '@/lib/gift/rank';
import { isDiyOrRepairProfile } from '@/lib/gift/product-type';
import {
  cohortChain,
  cohortLabel,
  loadTrends,
  resolvedCohort,
  termsForCohorts,
  trendAffinityForProducts,
  trendAffinityForQueries,
  type LoadedTrends,
} from '@/lib/gift/trends';

const MAX_INTENTS = 6;
const MAX_RESULTS = 60;


interface Run extends GiftRun {
  queryVector: Float32Array | null;
  ideaVectors: Map<string, Float32Array> | null;
  /** Trend context that produced this run's boost. */
  trendSurface: TrendSurface | null;
  /**
   * Trend scores captured when the run was created.
   *
   * They used to live only in the `requestIdeas` closure, so every re-rank
   * after a vote dropped the trend component and the whole order shifted for a
   * reason the shopper never asked for.
   */
  trendTerms: {
    products: Map<string, { score: number; term: string; category: string }>;
    intents: Map<string, { score: number; term: string; category: string }>;
  };
}

export default function GiftGenie() {
  const { recipients, add, update, remove } = useGiftRecipients();
  const hydrated = useHydrated();
  const ledger = useSyncExternalStore(subscribeLedger, getLedgerSnapshot, getLedgerServerSnapshot);
  const semantic = useSyncExternalStore(subscribeSemantic, getSemanticState, getSemanticState);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editor, setEditor] = useState<{ mode: 'new' } | { mode: 'edit'; id: string } | null>(null);
  // Semantic/free-text and the replacement-parts filter are no longer surfaced:
  // learned per-recipient signals now do the shaping. Kept as inert defaults so
  // the request contract is unchanged.
  const [context] = useState('');
  const [allowParts] = useState(false);
  const [run, setRun] = useState<Run | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openProduct, setOpenProduct] = useState<UnifiedProduct | null>(null);
  const [saved, setSaved] = useState<Set<string>>(new Set());
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  const [trends, setTrends] = useState<LoadedTrends | null>(null);

  // Load the static trend manifest on boot (cached; offline falls back to the
  // last copy). Async setState keeps this out of the render path.
  useEffect(() => {
    let alive = true;
    loadTrends().then((loaded) => {
      if (alive) setTrends(loaded);
    });
    return () => {
      alive = false;
    };
  }, []);

  const selected = useMemo(
    () => recipients.find((r) => r.id === selectedId) ?? recipients[0] ?? null,
    [recipients, selectedId]
  );

  const activeRun = run && selected && run.recipientId === selected.id ? run : null;

  /** Re-run the local ranker over an existing response (ledger/filters changed). */
  const rerank = useCallback(
    (current: Run, overrides: { ledger?: Ledger; allowParts?: boolean } = {}) => {
      const result = rankGiftIdeas(current.response.ideas, {
        budgetMax: current.brief.budget.max,
        interests: current.brief.appliedInterests,
        ledger: overrides.ledger ?? ledger,
        recipientId: current.recipientId,
        semanticQuery: context,
        semanticVector: current.queryVector,
        ideaVectors: current.ideaVectors,
        allowReplacementParts:
          overrides.allowParts ?? (allowParts || isDiyOrRepairProfile(current.brief.appliedInterests)),
        productTypeHints: Object.fromEntries(
          current.brief.intents
            .filter((entry) => entry.intent.productType)
            .map((entry) => [entry.intent.id, entry.intent.productType!])
        ),
        exclusions: current.brief.exclusions,
        trend: current.trendTerms.products,
        intentTrend: current.trendTerms.intents,
      });
      setRun({ ...current, result });
    },
    [allowParts, context, ledger]
  );

  /** Cohort + strongest term for the UI pill. */
  const trendSurfaceFor = useCallback(
    (
      recipient: GiftRecipient,
      terms: ReturnType<typeof termsForCohorts>,
      matched?: Map<string, { score: number; term: string; category: string }>
    ): TrendSurface | null => {
      if (!trends) return null;
      const chain = cohortChain(recipient.gender, ageBracketForAge(recipient.age));
      const resolved = resolvedCohort(trends.manifest, chain);
      if (!resolved) return null;
      // Prefer the term that actually boosted products; fall back to the
      // cohort's first term so the pill still says something specific.
      const scored = new Map<string, number>();
      for (const entry of matched?.values() ?? []) {
        scored.set(entry.term, Math.max(scored.get(entry.term) ?? 0, entry.score));
      }
      const topTerm =
        [...scored.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ??
        terms.find((term) => term.cohort === resolved)?.term ??
        terms[0]?.term ??
        null;
      return {
        cohortLabel: cohortLabel(resolved),
        updatedAt: trends.manifest.updatedAt,
        ageDays: trends.ageDays,
        topTerm,
        source: trends.source,
      };
    },
    [trends]
  );

  const requestIdeas = useCallback(
    async (recipient: GiftRecipient) => {
      setBusy(true);
      setError(null);
      try {
        // 1. Compile the profile locally. Nothing here leaves the device.
        const brief = buildGiftBrief(recipient, { maxIntents: MAX_INTENTS });
        const requests = briefToIntentRequests(brief);

        // 2. Optional semantic expansion: free text → extra searches.
        let semanticSearches = 0;
        const selectedIds = new Set(brief.intents.map((entry) => entry.intent.id));
        const selectedQueries = new Set(
          brief.intents.map((entry) => entry.intent.query.trim().toLowerCase())
        );

        const extra: GiftIntentRequest[] = [];
        const matching =
          semantic.status === 'ready' && context.trim().length >= 3;
        if (matching) {
          const matches = await matchCorpus(context, {
            excludeIds: selectedIds,
            excludeQueries: selectedQueries,
            limit: 2,
          });
          for (const match of matches) {
            extra.push({
              intentId: match.entry.id,
              query: match.entry.query,
              label: `${match.entry.label} · semantic`,
              families: match.entry.families as GiftIntentRequest['families'],
              why: match.entry.why,
              maxPrice: brief.budget.max,
            });
          }
          semanticSearches = extra.length;
        }

        // 3. Ask the server to search those queries only.
        const response = await fetch('/api/gift/ideas', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            intents: [...requests, ...extra],
            excludedProviders: recipient.excludedProviders,
            maxResults: MAX_RESULTS,
          }),
        });
        const payload = (await response.json()) as GiftSearchResponse & { details?: string[] };
        if (!response.ok) {
          setError([payload.error ?? 'Gift search failed', ...(payload.details ?? [])].join(' — '));
          return;
        }

        // 4. Trend affinity: cohort terms from the static manifest, matched
        //    against both the product titles and the queries that found them.
        const cohortTerms = trends
          ? termsForCohorts(
              trends.manifest,
              cohortChain(recipient.gender, ageBracketForAge(recipient.age))
            )
          : [];

        const [productTrend, intentTrend] = cohortTerms.length
          ? await Promise.all([
              trendAffinityForProducts(
                payload.ideas.map((idea) => ({
                  canonicalId: idea.product.product.canonicalId,
                  title: idea.product.product.title,
                })),
                cohortTerms
              ),
              trendAffinityForQueries(
                brief.intents.map((entry) => entry.intent.query),
                cohortTerms
              ),
            ])
          : [new Map(), new Map()];

        // 5. Rank locally: trend + semantic + budget + learned affinity + dedupe.
        const queryVector = matching ? await embedQuery(context) : null;
        const ideaVectors = semantic.status === 'ready'
          ? await embedProducts(payload.ideas.map((idea) => idea.product))
          : null;

        const next: Run = {
          recipientId: recipient.id,
          brief,
          response: payload,
          result: {
            ideas: [],
            bundles: [],
            hidden: { dismissed: 0, replacementParts: 0, ageExcluded: 0 },
            duplicatesRemoved: 0,
            explored: 0,
          },
          semanticSearches,
          semanticMatching: matching,
          queryVector,
          ideaVectors,
          trendSurface: trendSurfaceFor(recipient, cohortTerms, productTrend),
          trendTerms: { products: productTrend, intents: intentTrend },
        };

        setRun({
          ...next,
          result: rankGiftIdeas(payload.ideas, {
            budgetMax: brief.budget.max,
            interests: brief.appliedInterests,
            ledger,
            recipientId: recipient.id,
            semanticQuery: context,
            semanticVector: queryVector,
            ideaVectors,
            allowReplacementParts: allowParts || isDiyOrRepairProfile(brief.appliedInterests),
            productTypeHints: Object.fromEntries(
              brief.intents
                .filter((entry) => entry.intent.productType)
                .map((entry) => [entry.intent.id, entry.intent.productType!])
            ),
            exclusions: brief.exclusions,
            trend: productTrend as Map<string, { score: number; term: string; category: string }>,
            intentTrend: intentTrend as Map<string, { score: number; term: string; category: string }>,
          }),
        });
        setSaved(new Set());
        setDismissed(new Set());
      } catch (requestError) {
        setError(requestError instanceof Error ? requestError.message : 'Gift search failed');
      } finally {
        setBusy(false);
      }
    },
    [allowParts, context, ledger, semantic.status, trendSurfaceFor, trends]
  );

  // Pull-to-refresh re-runs the searches behind the ideas on screen. Before a
  // run exists there is nothing to refresh, and the gesture must not start a
  // retailer fan-out the shopper never asked for.
  useRegisterRefresh(() => {
    if (!selected || busy || !activeRun) return;
    return requestIdeas(selected);
  });

  const interact = useCallback(
    (idea: RankedIdea, action: LedgerAction) => {
      if (!activeRun) return;
      const signals = signalsForIdea({
        recipientId: activeRun.recipientId,
        interests: idea.interestIds,
        productType: idea.productType,
        ...(idea.productKind ? { productKind: idea.productKind } : {}),
        brands: idea.product.product.brand ? [idea.product.product.brand] : [],
        intentId: idea.intentId,
        retailer: idea.product.bestOffer?.offer.providerId,
        ...(typeof idea.price === 'number' ? { price: idea.price } : {}),
      });

      // One fold, one write, one notify — a vote touches up to seven rows.
      const nextLedger = recordGiftVote({ recipientId: activeRun.recipientId, action, signals });

      setSaved((current) => {
        const next = new Set(current);
        if (action === 'saved') next.add(idea.product.product.canonicalId);
        if (action === 'dismissed') next.delete(idea.product.product.canonicalId);
        return next;
      });
      setDismissed((current) => {
        const next = new Set(current);
        if (action === 'dismissed') next.add(idea.product.product.canonicalId);
        if (action === 'saved') next.delete(idea.product.product.canonicalId);
        return next;
      });

      rerank(activeRun, { ledger: nextLedger });
    },
    [activeRun, rerank]
  );

  const handleSubmit = useCallback(
    (draft: RecipientDraft) => {
      const values = { ...draft, name: draft.name.trim() };
      if (values.name.length === 0) {
        setError('Give this person a name so you can tell their profile apart.');
        return;
      }

      if (editor?.mode === 'edit') {
        const existing = recipients.find((r) => r.id === editor.id);
        if (existing) {
          const next = update(existing, values);
          setSelectedId(next.id);
          setEditor(null);
          setRun(null);
          // The wizard's last button says “Explore gifts for …”, so go
          // straight into the first search instead of stopping on an empty pane.
          void requestIdeas(next);
        }
      } else {
        const created = add(values);
        setSelectedId(created.id);
        setEditor(null);
        setRun(null);
        void requestIdeas(created);
      }
    },
    [add, editor, recipients, requestIdeas, update]
  );

  const handleDelete = useCallback(
    (id: string) => {
      remove(id);
      if (run?.recipientId === id) setRun(null);
      if (selectedId === id) setSelectedId(null);
    },
    [remove, run, selectedId]
  );

  const editing = editor?.mode === 'edit' ? recipients.find((r) => r.id === editor.id) : undefined;

  return (
    <div className="mx-auto max-w-[1400px] px-4 py-8 sm:px-6 sm:py-10">
      <header className="mb-6">
        <div className="flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-blue-100 text-blue-600 dark:bg-blue-900/40 dark:text-blue-300">
            <Gift size={22} />
          </span>
          <div>
            <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-gray-900 dark:text-white">
              Gift Genie
            </h1>
            <p className="text-sm text-gray-500 dark:text-gray-400">
              Matching, ranking and learning all run in this browser. Only the compiled search
              terms are sent to the retailers.
            </p>
          </div>
        </div>
        <p className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
          <ShieldCheck size={14} />
          Profiles and interaction history stay on this device
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
          <Link
            href="/gift/guides"
            className="inline-flex items-center gap-1.5 rounded-full border border-gray-200 px-3 py-1.5 font-semibold text-gray-700 hover:bg-gray-50 dark:border-[#3a3a3a] dark:text-gray-200 dark:hover:bg-[#1c1c1c]"
          >
            <Compass size={13} /> Browse gift guides
          </Link>
          <Link
            href="/gift/lists"
            className="inline-flex items-center gap-1.5 rounded-full border border-gray-200 px-3 py-1.5 font-semibold text-gray-700 hover:bg-gray-50 dark:border-[#3a3a3a] dark:text-gray-200 dark:hover:bg-[#1c1c1c]"
          >
            <Bookmark size={13} /> Your gift lists
          </Link>
        </div>
      </header>

      <div className="grid gap-6 lg:grid-cols-[minmax(260px,300px)_minmax(0,1fr)] xl:gap-8">
        {/* ── Recipients ───────────────────────────────────────────── */}
        {/* Pinned while the ideas column scrolls: switching recipient is the
            most frequent action on this page. */}
        <section
          className="lg:sticky lg:top-6 lg:max-h-[calc(100dvh-3rem)] lg:self-start lg:overflow-y-auto lg:pr-1"
          aria-label="Gift recipients"
        >
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
              Shopping for
            </h2>
            <button
              type="button"
              onClick={() => setEditor({ mode: 'new' })}
              className="inline-flex items-center gap-1.5 rounded-full bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-blue-700"
            >
              <Plus size={14} /> Add person
            </button>
          </div>

          {!hydrated && (
            <p className="text-sm text-gray-400 dark:text-gray-500">Loading saved people…</p>
          )}

          {hydrated && recipients.length === 0 && !editor && (
            <div className="rounded-2xl border border-dashed border-gray-300 p-5 text-sm text-gray-500 dark:border-[#3a3a3a] dark:text-gray-400">
              Nobody saved yet. Add someone and Gift Genie will build a shortlist of searches from
              their age, gender and interests — on this device.
            </div>
          )}

          <ul className="space-y-2">
            {recipients.map((recipient) => {
              const isActive = selected?.id === recipient.id;
              return (
                <li key={recipient.id}>
                  <div
                    className={`rounded-2xl border p-3 transition-colors ${
                      isActive
                        ? 'border-blue-400 bg-blue-50/60 dark:border-blue-700 dark:bg-blue-950/30'
                        : 'border-gray-200 hover:bg-gray-50 dark:border-[#2b2b2b] dark:hover:bg-[#1c1c1c]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setSelectedId(recipient.id)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <p className="truncate text-sm font-semibold text-gray-900 dark:text-white">
                          {recipient.name}
                        </p>
                        <p className="truncate text-xs text-gray-500 dark:text-gray-400">
                          {AGE_BRACKET_LABELS[ageBracketForAge(recipient.age)]} ·{' '}
                          {GENDER_LABELS[recipient.gender]}
                          {recipient.budget ? ` · under $${recipient.budget}` : ''}
                          {recipient.excludedProviders?.length
                            ? ` · no ${recipient.excludedProviders
                                .map((id) => getRetailerInfo(id as RetailerSource).label)
                                .join(', ')}`
                            : ''}
                        </p>
                        {recipient.interests.length > 0 && (
                          <p className="mt-1 truncate text-xs text-gray-400 dark:text-gray-500">
                            {recipient.interests
                              .map((id) => INTERESTS.find((i) => i.id === id)?.label ?? id)
                              .join(', ')}
                          </p>
                        )}
                      </button>
                      <div className="flex shrink-0 gap-1">
                        <button
                          type="button"
                          onClick={() => setEditor({ mode: 'edit', id: recipient.id })}
                          aria-label={`Edit ${recipient.name}`}
                          className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700 dark:hover:bg-[#2a2a2a] dark:hover:text-gray-200"
                        >
                          <Pencil size={14} />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(recipient.id)}
                          aria-label={`Remove ${recipient.name}`}
                          className="rounded-lg p-1.5 text-gray-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40 dark:hover:text-red-400"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>

        {/* ── Ideas / editor ───────────────────────────────────────── */}
        <section className="min-w-0" aria-label="Gift ideas">
          {editor && (
            <GiftRecipientWizard
              key={editor.mode === 'edit' ? editor.id : 'new'}
              initial={editing}
              onCancel={() => setEditor(null)}
              onSubmit={handleSubmit}
            />
          )}

          {!editor && !selected && (
            <div className="rounded-2xl border border-gray-200 p-8 text-center text-sm text-gray-500 dark:border-[#2b2b2b] dark:text-gray-400">
              Add a person to get started.
            </div>
          )}

          {!editor && selected && (
            <div>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
                    Ideas for {selected.name}
                  </h2>
                  <p className="text-sm text-gray-500 dark:text-gray-400">
                    {AGE_BRACKET_LABELS[ageBracketForAge(selected.age)]} ·{' '}
                    {GENDER_LABELS[selected.gender]}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => requestIdeas(selected)}
                  disabled={busy}
                  className="inline-flex items-center gap-2 rounded-full bg-gray-900 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-gray-700 disabled:opacity-60 dark:bg-white dark:text-gray-900 dark:hover:bg-gray-200"
                >
                  {busy ? (
                    <>
                      <Loader2 size={16} className="animate-spin" /> Searching…
                    </>
                  ) : activeRun ? (
                    <>
                      <RefreshCw size={16} /> Refresh ideas
                    </>
                  ) : (
                    <>
                      <Sparkles size={16} /> Get gift ideas
                    </>
                  )}
                </button>
              </div>

              {error && (
                <p
                  role="alert"
                  className="mb-4 flex items-start gap-2 rounded-xl bg-red-50 p-3 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300"
                >
                  <AlertCircle size={16} className="mt-0.5 shrink-0" /> {error}
                </p>
              )}

              {!activeRun && !busy && (
                <div className="rounded-2xl border border-dashed border-gray-300 p-8 text-center text-sm text-gray-500 dark:border-[#3a3a3a] dark:text-gray-400">
                  Gift Genie will compile this profile into a few searches locally, then rank what
                  comes back by budget fit, meaning and what you have saved or dismissed before.
                </div>
              )}

              {activeRun && (
                <>
                  <GiftGenieResults
                    run={activeRun}
                    saved={saved}
                    dismissed={dismissed}
                    trend={activeRun.trendSurface ?? trendSurfaceFor(selected, [])}
                    onOpen={setOpenProduct}
                    onInteract={interact}
                  />
                </>
              )}
            </div>
          )}
        </section>
      </div>

      {openProduct && (
        <ProductModal
          key={openProduct.id}
          product={openProduct}
          isOpen
          onClose={() => setOpenProduct(null)}
        />
      )}
    </div>
  );
}
