/**
 * Deal facets: the cheap ways to cut a deals page that shoppers actually use.
 *
 * Unlike the time lanes (`lanes.ts`), facets are **filters, not groups**: a $19
 * clearance item with a coupon belongs to "under $25", "clearance" and "coupons"
 * at once. That is why they are lists of ids the page applies to its existing
 * feed, instead of separate ranked lists — the same card can appear under more
 * than one filter without pretending there is more inventory than there is.
 *
 * Each facet is derived only from data a source actually published:
 *
 *   - price buckets — the advertised price;
 *   - clearance     — the merchant's own clearance flag (`sale.kind`);
 *   - coupons       — a code the post spells out (`sale.couponCode`);
 *   - freebies      — a post that says the product itself is free.
 *
 * A facet with no members is returned empty and the UI hides its chip: an
 * "Under $25" filter that yields nothing is worse than no filter.
 */

import type { DealCandidate } from './types';

export type PriceBucket = 'under25' | 'under50' | 'under100';

export interface DealFacets {
  /** Members of each price ceiling, cheapest first. */
  price: Record<PriceBucket, string[]>;
  /** Deals the merchant flagged as clearance. */
  clearance: string[];
  /** Deals that carry an explicit promo code. */
  coupons: string[];
  /** Deals whose product is free. */
  freebies: string[];
}

export const EMPTY_FACETS: DealFacets = {
  price: { under25: [], under50: [], under100: [] },
  clearance: [],
  coupons: [],
  freebies: [],
};

/** Ceilings are inclusive: "$25" means "a quarter, not a cent more". */
export const PRICE_BUCKETS: ReadonlyArray<{ id: PriceBucket; max: number; label: string }> = [
  { id: 'under25', max: 25, label: 'Under $25' },
  { id: 'under50', max: 50, label: 'Under $50' },
  { id: 'under100', max: 100, label: 'Under $100' },
];

export function buildFacets(deals: readonly DealCandidate[]): DealFacets {
  const facets: DealFacets = {
    price: { under25: [], under50: [], under100: [] },
    clearance: [],
    coupons: [],
    freebies: [],
  };

  for (const deal of deals) {
    const { product } = deal;
    const price = product.price;
    const id = product.id;

    if (typeof price === 'number' && Number.isFinite(price)) {
      for (const bucket of PRICE_BUCKETS) {
        if (price <= bucket.max) facets.price[bucket.id].push(id);
      }
    }

    if (product.sale?.kind === 'clearance') facets.clearance.push(id);
    if (product.sale?.couponCode) facets.coupons.push(id);
    if (product.sale?.kind === 'freebie') facets.freebies.push(id);
  }

  // Cheapest first inside each bucket: an "under $25" rail is about the deals
  // that hurt least, not about our score.
  const priceById = new Map(
    deals
      .filter((deal) => typeof deal.product.price === 'number')
      .map((deal) => [deal.product.id, deal.product.price as number])
  );
  for (const bucket of PRICE_BUCKETS) {
    facets.price[bucket.id].sort(
      (a, b) => (priceById.get(a) ?? 0) - (priceById.get(b) ?? 0) || a.localeCompare(b)
    );
  }

  return facets;
}
