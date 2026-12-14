// ── The search tool's input contract and request mapping ────────────────
//
// Kept separate from the MCP server wiring so the mapping can be tested
// without a protocol connection, and so there is exactly one place that
// translates "what a model asked for" into the `SearchRequest` the pipeline
// validates. Every field here lands on a mechanism that already exists:
//
//   max_price / min_price → preferences.budget → plan.hardFilters (a real
//                           filter, not a hint — see search/planner.ts)
//   retailers             → preferences.includedProviders (authoritative:
//                           a retailer that is not named is not searched)
//   condition             → preferences.allowedConditions ('any' adds none)
//   sort                  → SearchRequest.sort (applied before the cap, so the
//                           requested order decides which items survive it)
//   limit                 → preferences.maxResults
//
// Nothing here reaches the ranker, which stays deterministic and ordered by
// the pipeline — the tool only chooses what to *ask*, never how to rank.

import type { SearchRequest, SearchSort, ShopperPreferences } from '@/search/types';
import { searchRequestSchema } from '@/search/schemas';
import { resolveRequestedRetailers } from './retailers';

export type McpCondition = 'new' | 'used' | 'refurbished' | 'open_box' | 'any';

export type McpSort = 'relevance' | 'price_low_to_high' | 'price_high_to_low' | 'rating';

export interface SearchToolArgs {
  query: string;
  max_price?: number;
  min_price?: number;
  currency?: string;
  condition?: McpCondition;
  retailers?: string[];
  sort?: McpSort;
  limit?: number;
  country?: string;
  postal_code?: string;
  details?: boolean;
}

/** Tool-level ceiling, mirrored in the Zod schema so a bad caller is rejected early. */
export const MAX_LIMIT = 30;
export const DEFAULT_LIMIT = 10;

const SORT_MAP: Record<McpSort, SearchSort> = {
  relevance: 'relevance',
  price_low_to_high: 'price-asc',
  price_high_to_low: 'price-desc',
  rating: 'rating-desc',
};

export function clampLimit(limit: number | undefined): number {
  if (!Number.isFinite(limit ?? NaN)) return DEFAULT_LIMIT;
  return Math.max(1, Math.min(Math.floor(limit as number), MAX_LIMIT));
}

export interface BuiltSearch {
  request: SearchRequest;
  /** Retailers the caller named that will not be searched, with the reason. */
  rejectedRetailers: ReturnType<typeof resolveRequestedRetailers>['rejected'];
  limit: number;
}

/**
 * A refusal the model can act on. `rejected` stays empty: nothing about
 * retailer availability was learned when the arguments themselves are wrong.
 */
function reject(
  message: string
): { ok: false; message: string; rejected: BuiltSearch['rejectedRetailers'] } {
  return { ok: false, message, rejected: [] };
}

/**
 * Map tool arguments onto a validated `SearchRequest`.
 *
 * When the caller names retailers and none of them can be searched, `request`
 * is `undefined`: running the search against the default roster instead would
 * return prices from stores the caller explicitly did not ask for, presented as
 * if they had.
 */
export function buildSearchRequest(
  args: SearchToolArgs
): { ok: true; built: BuiltSearch } | { ok: false; message: string; rejected: BuiltSearch['rejectedRetailers'] } {
  const limit = clampLimit(args.limit);
  const preferences: ShopperPreferences = { maxResults: limit };

  // A model writes numbers loosely, and `executeSearch` does not validate its
  // own input (`/api/search` validates at the route, which this path bypasses),
  // so the sanity checks have to live here. Each one answers with what to do
  // next rather than a stack trace — the caller is a language model, not a
  // developer reading a 500.
  if (args.max_price !== undefined && !(Number.isFinite(args.max_price) && args.max_price > 0)) {
    return reject(
      `max_price must be a positive number (received ${JSON.stringify(args.max_price)}). Omit it to search without a ceiling.`
    );
  }
  if (args.min_price !== undefined && !(Number.isFinite(args.min_price) && args.min_price >= 0)) {
    return reject(
      `min_price must be zero or a positive number (received ${JSON.stringify(args.min_price)}).`
    );
  }
  if (
    args.max_price !== undefined &&
    args.min_price !== undefined &&
    args.min_price > args.max_price
  ) {
    return reject(
      `min_price (${args.min_price}) is above max_price (${args.max_price}); no price can satisfy both. Swap them or drop one.`
    );
  }
  if (args.currency !== undefined && !/^[A-Za-z]{3}$/.test(args.currency.trim())) {
    return reject(
      `currency must be a three-letter code such as "USD" (received ${JSON.stringify(args.currency)}).`
    );
  }

  // Retailer coverage is a relevance-era idea: it reserves a slot for each
  // responding retailer's best match, which is what makes a relevance-ordered
  // result a comparison instead of a wall of cheap marketplace listings. It
  // also reorders the window, so it must be off whenever the caller asked for
  // a specific ordering — a response sorted "price low to high" that ends
  // 9.99, 26.99, 9.99 breaks the one promise that ordering makes. Measured on
  // live data: coverage 1 under `price_low_to_high` produced exactly that.
  const ordersResults = args.sort !== undefined && args.sort !== 'relevance';
  preferences.providerCoverage = ordersResults ? 0 : 1;

  if (args.max_price !== undefined || args.min_price !== undefined) {
    preferences.budget = {
      max: args.max_price,
      min: args.min_price,
      // A lower-case "usd" is what a model actually sends; the pipeline
      // compares currencies, so normalise rather than reject.
      currency: args.currency?.trim().toUpperCase(),
    };
  }

  if (args.condition && args.condition !== 'any') {
    preferences.allowedConditions = [args.condition];
  }

  let rejectedRetailers: BuiltSearch['rejectedRetailers'] = [];
  if (args.retailers?.length) {
    const { searchable, rejected } = resolveRequestedRetailers(args.retailers);
    rejectedRetailers = rejected;
    if (searchable.length === 0) {
      const reasons = rejected.map((r) => `${r.name}: ${r.note ?? 'unavailable'}`).join('; ');
      return {
        ok: false,
        message: `None of the requested retailers can be searched right now (${reasons}). Call list_retailers to see which stores are available, or retry without the retailers filter.`,
        rejected,
      };
    }
    preferences.includedProviders = searchable;
  }

  const request: SearchRequest = { query: args.query.trim(), preferences };
  if (args.sort) request.sort = SORT_MAP[args.sort];
  if (args.postal_code && !args.country) {
    // Silently dropping it would answer with national pricing while the model
    // believes it asked for a local one — the one kind of widening this tool
    // refuses to do quietly.
    return reject(
      'postal_code needs a country (two-letter code such as "US") — pass both, or neither and the search uses national pricing.'
    );
  }
  if (args.country) {
    request.destination = { country: args.country.toUpperCase(), postalCode: args.postal_code };
  }

  // Final net: the pipeline trusts its caller, so hand it nothing that the
  // shared contract would reject.
  const parsed = searchRequestSchema.safeParse(request);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'request'}: ${issue.message}`)
      .join('; ');
    return reject(`The search request is not valid: ${issues}`);
  }

  return { ok: true, built: { request: parsed.data as SearchRequest, rejectedRetailers, limit } };
}
