import type { UnifiedProduct } from './unified';

/**
 * One entry in the home-page "Popular" feed (`/api/popular`).
 *
 * Declared here rather than in `search/popular.ts` so client components can
 * import the shape without pulling in retailer HTTP clients (which import
 * `fs`/`crypto` and must stay server-side).
 */
export interface PopularItem {
  product: UnifiedProduct;
  /** 1-based position in the row, as assigned by the producing source. */
  rank: number;
  /** Id of the popularity source that produced this item. */
  sourceId: string;
  /** Label of the popularity source that produced this item. */
  sourceLabel: string;
}

/** Source-level metadata returned alongside the feed, for observability. */
export interface PopularSourceStatus {
  id: string;
  label: string;
  /** Products this source returned before dedupe/limit. */
  fetched: number;
  error?: string;
}
