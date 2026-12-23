'use client';

// ── Your searches ──────────────────────────────────────────────────────
//
// The home page is a shop window, but the best shop window is the one that
// remembers the question. Each row here is a saved search-and-filter state —
// "robot vacuum · under $350 · 4★+" — with the matches that state produced.
//
// Freshness model:
//   • the snapshot paints immediately, even offline;
//   • a stale snapshot (older than `TRACKED_REVALIDATE_MS`) revalidates in the
//     background on mount, and the pull gesture revalidates every row;
//   • refetching happens against the same `/api/search` the results page uses,
//     then the shopper's filters are applied client-side, because the keyword
//     endpoint has no server-side filter support. Applying them here is what
//     makes "under $350" mean the same thing on the home page as it did on the
//     results page;
//   • a refresh that comes back empty keeps the last known matches — an
//     outage is not evidence that the shelf emptied.

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Clock, Pencil, RefreshCw, Sparkles, X } from 'lucide-react';
import ProductCard from '@/components/ProductCard';
import ProductModal from '@/components/ProductModal';
import EditTrackedSearchDialog from '@/components/EditTrackedSearchDialog';
import { useTrackedSearches } from '@/hooks/useTrackedSearches';
import { useRegisterRefresh } from '@/hooks/useRegisterRefresh';
import { relativeTime } from '@/lib/sale-label';
import { getCachedUserLocation } from '@/lib/geolocation';
import {
  isStale,
  newMatchIds,
  shapeTrackedItems,
  trackedSearchHref,
  trackedSearchLabel,
  type TrackedSearch,
} from '@/lib/tracked-searches';
import type { UnifiedProduct } from '@/types/unified';

/**
 * Home-page load can start several rows at once. Two at a time keeps the
 * retailer fan-out (each search queries every selected provider) from looking
 * like an outage to the APIs that rate-limit us.
 */
const MAX_CONCURRENT_REFRESHES = 2;

/**
 * A row with no cards has nothing to fall back on, so one transient failure
 * leaves the shopper staring at an empty shelf right after an edit. Walmart
 * answers `429 Too many Requests` when several rows hit it at once, so an
 * empty row retries on a widening delay before letting the message stand (the
 * row also carries a manual Refresh button).
 */
const EMPTY_ROW_RETRY_DELAYS_MS = [4_000, 15_000];
let activeRefreshes = 0;
const waitingRefreshes: Array<() => void> = [];

function acquireRefreshSlot(): Promise<void> {
  if (activeRefreshes < MAX_CONCURRENT_REFRESHES) {
    activeRefreshes += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    waitingRefreshes.push(resolve);
  });
}

function releaseRefreshSlot(): void {
  const next = waitingRefreshes.shift();
  if (next) {
    // Hand the slot over without decrementing, so the count never drops below
    // the number of rows actually fetching.
    next();
    return;
  }
  activeRefreshes = Math.max(0, activeRefreshes - 1);
}

function formatUpdated(refreshedAt: number): string | undefined {
  const relative = relativeTime(new Date(refreshedAt).toISOString());
  return relative ? `Updated ${relative}` : undefined;
}

interface RailProps {
  search: TrackedSearch;
  onSelect: (product: UnifiedProduct) => void;
}

export function TrackedSearchRail({ search, onSelect }: RailProps) {
  const { saveSnapshot, untrack } = useTrackedSearches();
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newIds, setNewIds] = useState<Set<string>>(() => new Set());

  // The refresher must read the *current* entry (a rename or a filter change
  // must not resurrect the closure's copy), while its own identity stays
  // stable so the refresh bus does not re-register on every store write.
  const latest = useRef(search);
  useEffect(() => {
    latest.current = search;
  }, [search]);

  // Retries are scheduled from a ref, not from the mount effect: React hands
  // an effect its cleanup on remount (StrictMode does it on every mount), and
  // timers created there are cancelled before the failing request even
  // resolves. A pending retry on a row that really unmounted is harmless — it
  // only writes the snapshot it fetched.
  const refreshRef = useRef<() => Promise<boolean>>(async () => false);
  const retryCount = useRef(0);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const queueRetry = useCallback(() => {
    if (retryTimer.current !== null) return;
    const delay = EMPTY_ROW_RETRY_DELAYS_MS[retryCount.current];
    if (delay === undefined) return;
    retryCount.current += 1;
    retryTimer.current = setTimeout(() => {
      retryTimer.current = null;
      void refreshRef.current();
    }, delay);
  }, []);

  const refresh = useCallback(async (): Promise<boolean> => {
    const entry = latest.current;
    setIsRefreshing(true);
    setError(null);
    await acquireRefreshSlot();
    try {
      // `/api/search` splits `numItems` evenly across the requested retailers
      // with a floor of 20 each, and Walmart rejects a `rows` value above that
      // range (`Invalid rows parameter`), so asking for 20 candidates per
      // retailer is the largest request that keeps every source healthy. It is
      // also enough supply to refill a 12-card row.
      const numItems = String(Math.min(120, 20 * Math.max(entry.sources.length, 1)));
      const params = new URLSearchParams({
        query: entry.query,
        numItems,
      });
      if (entry.sources.length > 0) params.set('sources', entry.sources.join(','));
      const locality = getCachedUserLocation();
      if (locality?.country) params.set('country', locality.country);
      if (locality?.postalCode) params.set('postalCode', locality.postalCode);
      const response = await fetch(`/api/search?${params.toString()}`, {
        cache: 'no-store',
      });
      if (!response.ok) {
        throw new Error(`Search failed (${response.status})`);
      }
      const data = (await response.json()) as { items?: UnifiedProduct[] };
      const raw = data.items ?? [];
      const shaped = shapeTrackedItems(entry, raw);
      if (shaped.length === 0) {
        // Keep what we have: an empty response is usually a retailer outage.
        setError(
          entry.items.length > 0
            ? 'No matches right now — showing the last ones'
            : 'No matches found for this search'
        );
        // An empty row has nothing to fall back on, so a provider that blinked
        // would leave it blank until the shopper noticed.
        if (entry.items.length === 0) queueRetry();
        return false;
      }
      // Diff against the ids from the previous snapshot *before* saving, so
      // "new" means "not shown last time" rather than "not shown ever".
      setNewIds(new Set(newMatchIds(entry, shaped)));
      saveSnapshot(entry.id, shaped);
      retryCount.current = 0;
      return true;
    } catch (refreshError) {
      console.error('Failed to refresh tracked search:', refreshError);
      setError('Could not refresh matches');
      // A stale row keeps its cards on failure, so only an empty row retries.
      if (latest.current.items.length === 0) queueRetry();
      return false;
    } finally {
      releaseRefreshSlot();
      setIsRefreshing(false);
    }
  }, [saveSnapshot, queueRetry]);

  useEffect(() => {
    refreshRef.current = refresh;
  }, [refresh]);

  // Stale on arrival → revalidate quietly, but only with a network: an offline
  // home page should show what it already has. A row with no cards has nothing
  // to show, so it fetches regardless of when it last refreshed — that is what
  // makes an edited query produce matches without a reload.
  const revalidated = useRef<string | null>(null);
  useEffect(() => {
    const entry = latest.current;
    if (revalidated.current === entry.id) return;
    const hasNoMatches = entry.items.length === 0;
    if (!hasNoMatches && !isStale(entry)) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    revalidated.current = entry.id;

    // Only a row that is already empty retries: a stale row keeps its cards on
    // failure, so retrying there would just spend requests to change nothing.
    void refresh();
  }, [refresh, search.id]);

  useRegisterRefresh(refresh);

  const label = trackedSearchLabel(search);
  const href = trackedSearchHref(search);
  // A row without cards is collecting its first matches — an "Updated 3 min
  // ago" line beside an empty rail would claim a snapshot that is not there.
  const updated = search.items.length > 0 ? formatUpdated(search.refreshedAt) : undefined;

  return (
    <div className="mb-8 last:mb-0" data-tracked-search={search.id}>
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href={href}
              className="truncate text-base font-semibold text-gray-900 hover:underline dark:text-white md:text-lg"
            >
              {label}
            </Link>
            {newIds.size > 0 && (
              <span className="rounded-full bg-emerald-600 px-2 py-0.5 text-[11px] font-semibold text-white">
                {newIds.size} new
              </span>
            )}
          </div>
          <p
            className="mt-1 flex items-center gap-1 text-xs text-gray-500 dark:text-gray-400"
            aria-live="polite"
          >
            <Clock size={12} aria-hidden="true" />
            <span>
              {error ??
                updated ??
                'Collecting the first matches…'}
              {!error && isRefreshing ? ' · refreshing…' : ''}
            </span>
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setIsEditing(true)}
            aria-label={`Edit ${label}`}
            title="Rename, or change the query and filters"
            className="rounded-full p-2 text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-[#2a2a2a] dark:hover:text-white"
          >
            <Pencil size={15} />
          </button>
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={isRefreshing}
            aria-label={`Refresh matches for ${label}`}
            className="rounded-full p-2 text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-900 disabled:opacity-50 dark:text-gray-400 dark:hover:bg-[#2a2a2a] dark:hover:text-white"
          >
            <RefreshCw size={15} className={isRefreshing ? 'animate-spin' : undefined} />
          </button>
          <button
            type="button"
            onClick={() => untrack(search.id)}
            aria-label={`Stop tracking ${label}`}
            className="rounded-full p-2 text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-[#2a2a2a] dark:hover:text-white"
          >
            <X size={15} />
          </button>
        </div>
      </div>

      {search.items.length > 0 ? (
        <div className="flex gap-4 overflow-x-auto scrollbar-hide snap-x snap-mandatory pb-2 -mx-4 px-4 md:mx-0 md:px-0">
          {search.items.map((product) => (
            <div key={product.id} className="relative w-52 shrink-0 snap-start md:w-60">
              {newIds.has(product.id) && (
                <span className="pointer-events-none absolute bottom-2.5 left-3 z-10 rounded-full bg-emerald-600 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white shadow-sm">
                  New
                </span>
              )}
              <ProductCard product={product} onClick={() => onSelect(product)} />
            </div>
          ))}
        </div>
      ) : (
        <div className="flex gap-4">
          {[0, 1, 2, 3].map((index) => (
            <div
              key={index}
              className="w-52 shrink-0 animate-pulse rounded-2xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-[#242424] md:w-60"
            >
              <div className="aspect-square rounded-t-2xl bg-gray-100 dark:bg-[#333333]" />
              <div className="space-y-2 p-3">
                <div className="h-3 w-2/3 rounded bg-gray-100 dark:bg-[#333333]" />
                <div className="h-3 w-1/3 rounded bg-gray-100 dark:bg-[#333333]" />
              </div>
            </div>
          ))}
        </div>
      )}
      {isEditing && (
        <EditTrackedSearchDialog search={search} onClose={() => setIsEditing(false)} />
      )}
    </div>
  );
}

/**
 * Home-page section listing every tracked search. Renders nothing when the
 * shopper has not tracked one — an empty shelf here would be a reminder of a
 * feature rather than a result.
 */
export default function TrackedSearches() {
  const { searches } = useTrackedSearches();
  const [selected, setSelected] = useState<UnifiedProduct | null>(null);

  if (searches.length === 0) return null;

  return (
    <section aria-label="Your searches" className="mb-12">
      <div className="mb-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <h2 className="text-xl font-semibold text-gray-900 dark:text-white md:text-2xl">
            Your searches
          </h2>
          <Sparkles size={18} className="text-emerald-500" aria-hidden="true" />
        </div>
        <div className="flex shrink-0 items-center gap-4">
          {/* The dock's heart opens the full shelf; this is the same door from
              the home window, so the two never tell different stories. */}
          <Link
            href="/saved"
            className="inline-flex items-center gap-1 text-sm font-medium text-gray-600 transition-colors hover:text-gray-900 dark:text-gray-300 dark:hover:text-white"
          >
            See all
            <ArrowRight size={14} />
          </Link>
        </div>
      </div>

      {searches.map((search) => (
        <TrackedSearchRail key={search.id} search={search} onSelect={setSelected} />
      ))}

      {selected && (
        <ProductModal
          key={selected.id}
          product={selected}
          isOpen
          onClose={() => setSelected(null)}
        />
      )}
    </section>
  );
}
