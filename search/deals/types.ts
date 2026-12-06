import type { ProductCategory } from '@/types/categories';
import type { RetailerSource, UnifiedProduct } from '@/types/unified';

/**
 * A product a merchant has explicitly declared on sale, plus the numbers the
 * deals UI needs. Always carries `product.sale` — a candidate without sale
 * provenance is a bug, not a deal.
 */
export interface DealCandidate {
  product: UnifiedProduct;
  /** Deterministic category, from lib/categorize-product. */
  category: ProductCategory;
  /**
   * Dollars between the merchant's own comparison price and the current price.
   * `0` when the merchant declared the markdown but published no comparison
   * price (e.g. a clearance flag with no strikethrough) — never invented.
   */
  savings: number;
  /** Fraction off the merchant's comparison price, 0–1. `0` when there is none. */
  discountPct: number;
  /** Deterministic ordering key; higher sorts first. */
  score: number;
}

/** One merchant's contribution to the feed, including why it is reduced. */
export interface DealSourceResult {
  source: RetailerSource;
  candidates: DealCandidate[];
  /**
   * Set when the source ran in a reduced mode (safe to show in the UI), e.g.
   * eBay's Deals API awaiting Partner Network approval.
   */
  warning?: string;
  /** Set when the source failed outright. */
  error?: string;
}
