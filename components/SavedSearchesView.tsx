'use client';

// ── Saved searches ─────────────────────────────────────────────────────
//
// The shelf behind the dock's heart. On the home page a tracked search is a
// single row in a shop window; here it is the whole collection, one row per
// saved query with the matches that query last produced.
//
// Nothing new is stored for this route: it reads the same
// `lib/tracked-searches.ts` store the home rows and the results-page toggle
// write to, so tracking a search anywhere makes it appear here on the next
// paint, and removing it here removes it everywhere. The rows are the same
// `TrackedSearchRail` component the home page renders — refresh, staleness and
// the "new since last visit" diff must mean one thing in both places.
//
// Storage is browser-only: an empty list after hydration is a real empty list,
// never a failed read, and the empty state says how to fill it instead of
// pretending a collection exists.

import { useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Heart, Search, Sparkles } from 'lucide-react';
import ProductModal from '@/components/ProductModal';
import { TrackedSearchRail } from '@/components/TrackedSearches';
import { useTrackedSearches } from '@/hooks/useTrackedSearches';
import { useHydrated } from '@/hooks/useGiftRecipients';
import { MAX_TRACKED_SEARCHES } from '@/lib/tracked-searches';
import type { UnifiedProduct } from '@/types/unified';

export default function SavedSearchesView() {
  const hydrated = useHydrated();
  const { searches } = useTrackedSearches();
  const [selected, setSelected] = useState<UnifiedProduct | null>(null);

  return (
    <div className="mx-auto w-full max-w-6xl px-4 pb-28 pt-6 md:px-6 lg:pb-12">
      <header className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-rose-100 text-rose-600 dark:bg-rose-900/40 dark:text-rose-300">
            <Heart size={22} />
          </span>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-gray-900 sm:text-3xl dark:text-white">
              Saved searches
            </h1>
            <p className="max-w-xl text-sm text-gray-500 dark:text-gray-400">
              A query, the filters that made it yours, and the matches it last found —
              kept in this browser, up to {MAX_TRACKED_SEARCHES} of them.
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 rounded-full border border-gray-200 px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50 dark:border-[#3a3a3a] dark:text-gray-200 dark:hover:bg-[#1c1c1c]"
          >
            <ArrowLeft size={13} />
            Home
          </Link>
          <Link
            href="/search/results"
            className="inline-flex items-center gap-1.5 rounded-full bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
          >
            <Search size={13} />
            New search
          </Link>
        </div>
      </header>

      {/* Before hydration the store legitimately reads empty; showing the empty
          state here would flash "you have nothing saved" at a shopper who does. */}
      {!hydrated ? (
        <div className="space-y-8" aria-busy="true" aria-label="Loading saved searches">
          {[0, 1].map((row) => (
            <div key={row} className="animate-pulse">
              <div className="mb-3 h-4 w-48 rounded bg-gray-100 dark:bg-[#333333]" />
              <div className="flex gap-4">
                {[0, 1, 2, 3].map((card) => (
                  <div
                    key={card}
                    className="w-52 shrink-0 rounded-2xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-[#242424] md:w-60"
                  >
                    <div className="aspect-square rounded-t-2xl bg-gray-100 dark:bg-[#333333]" />
                    <div className="space-y-2 p-3">
                      <div className="h-3 w-2/3 rounded bg-gray-100 dark:bg-[#333333]" />
                      <div className="h-3 w-1/3 rounded bg-gray-100 dark:bg-[#333333]" />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : searches.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-gray-300 p-8 text-center dark:border-[#3a3a3a]">
          <span className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-gray-100 text-gray-500 dark:bg-[#242424] dark:text-gray-400">
            <Heart size={22} />
          </span>
          <h2 className="text-base font-semibold text-gray-900 dark:text-white">
            Nothing tracked yet
          </h2>
          <p className="mx-auto mt-1 max-w-md text-sm text-gray-500 dark:text-gray-400">
            Run a search, then tap <span className="font-medium">Track search</span> beside the
            sort control. The query, your filters and the matches come here — and to the top of
            the home page.
          </p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <Link
              href="/"
              className="rounded-full bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700"
            >
              Search something
            </Link>
            <Link
              href="/deals"
              className="rounded-full border border-gray-200 px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 dark:border-[#3a3a3a] dark:text-gray-200 dark:hover:bg-[#1c1c1c]"
            >
              Browse deals
            </Link>
          </div>
        </div>
      ) : (
        <>
          <div className="mb-5 flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400">
            <Sparkles size={15} className="text-emerald-500" aria-hidden="true" />
            <span>
              {searches.length} saved search{searches.length === 1 ? '' : 'es'} · newest first
            </span>
          </div>

          {searches.map((search) => (
            <TrackedSearchRail key={search.id} search={search} onSelect={setSelected} />
          ))}
        </>
      )}

      {selected && (
        <ProductModal
          key={selected.id}
          product={selected}
          isOpen
          onClose={() => setSelected(null)}
        />
      )}
    </div>
  );
}
