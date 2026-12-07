// ── Deterministic interaction learning ──────────────────────────────────
//
// Turns local user interactions (clicks, add-to-cart, checkout) into
// *shopper preferences* that the existing deterministic planner/ranker
// already understands (preferred brands). No model, no server, no
// randomness: the same interaction history always yields the same
// preferences, and the LLM/ranker boundary is untouched.
//
// Persistence is localStorage (client only). All derivation functions are
// pure and covered by tests; the storage adapter is a thin wrapper.

import type { ShopperPreferences } from '@/search/types';

export type InteractionKind = 'click' | 'add_to_cart' | 'purchase';

export interface InteractionSignal {
  kind: InteractionKind;
  providerId?: string;
  brand?: string;
  /** Taxonomy id from search/product-type.ts (`headphones`, `shoes`, …). */
  productType?: string;
  /** Price paid/seen, used to learn a price band rather than an exact number. */
  price?: number;
}

export interface LearnedProfile {
  /** Normalized brand token → accumulated weight. */
  brands: Record<string, number>;
  /** Retailer/provider id → accumulated weight. */
  providers: Record<string, number>;
  /** Product-type id → accumulated weight. */
  productTypes: Record<string, number>;
  /** Price band label → accumulated weight. */
  priceBands: Record<string, number>;
  updatedAt: number;
}

/** Bounded weights per interaction kind (a purchase counts most). */
export const KIND_WEIGHT: Record<InteractionKind, number> = {
  click: 1,
  add_to_cart: 2,
  purchase: 3,
};

const MAX_BRAND_ENTRIES = 50;
const MAX_PROVIDER_ENTRIES = 10;
const MAX_TYPE_ENTRIES = 25;
const MAX_PRICE_BAND_ENTRIES = 6;

/** A brand is only surfaced after it accumulates at least this weight. */
export const MIN_BRAND_WEIGHT = 2;
const MAX_DERIVED_BRANDS = 3;

/** Same idea for types: one stray click must not reshape the ranking. */
export const MIN_TYPE_WEIGHT = 2;
const MAX_DERIVED_TYPES = 3;
const MIN_PRICE_BAND_WEIGHT = 3;
const MAX_DERIVED_PRICE_BANDS = 2;

/**
 * Interest half-life, in days. Tastes move; a click from eight months ago
 * should not outvote last week. Weights are decayed on every write, which is
 * cheaper than timestamping every observation and keeps the profile a plain
 * `Record<string, number>` that is trivially testable and already understood by
 * the storage adapter.
 */
export const DEFAULT_INTEREST_HALF_LIFE_DAYS = 45;

/**
 * Price bands. Coarse on purpose: exact prices are noisy (a $249 item and a
 * $253 item are the same intent), and a band generalises to products the
 * shopper has never seen.
 */
export const PRICE_BANDS = [
  { id: 'under-25', max: 25 },
  { id: '25-100', max: 100 },
  { id: '100-250', max: 250 },
  { id: '250-500', max: 500 },
  { id: '500-plus', max: Number.POSITIVE_INFINITY },
] as const;

export type PriceBandId = (typeof PRICE_BANDS)[number]['id'];

/** Band for a price; undefined when the price is unknown or nonsensical. */
export function priceBand(price: number | undefined): PriceBandId | undefined {
  if (typeof price !== 'number' || !Number.isFinite(price) || price < 0) return undefined;
  for (const band of PRICE_BANDS) {
    if (price <= band.max) return band.id;
  }
  return undefined;
}

export function emptyProfile(): LearnedProfile {
  return { brands: {}, providers: {}, productTypes: {}, priceBands: {}, updatedAt: 0 };
}

/** Halve every accumulated weight once per elapsed half-life. */
function decayed(record: Record<string, number>, factor: number): Record<string, number> {
  if (factor >= 1) return record;
  const out: Record<string, number> = {};
  for (const [key, weight] of Object.entries(record)) {
    const next = weight * factor;
    // Drop signal that has decayed into noise instead of keeping near-zero keys
    // forever; the thresholds in derivePreferences would hide them anyway.
    if (next >= 0.05) out[key] = next;
  }
  return out;
}

function normalizeBrandKey(brand: string): string {
  return brand.trim().toLowerCase().replace(/\s+/g, ' ');
}

function capEntries(record: Record<string, number>, max: number): Record<string, number> {
  const entries = Object.entries(record);
  if (entries.length <= max) return record;
  return Object.fromEntries(entries.sort((a, b) => b[1] - a[1]).slice(0, max));
}

/** Fold a new interaction into the profile (pure). */
export function recordSignal(
  profile: LearnedProfile,
  signal: InteractionSignal,
  options?: { now?: number; halfLifeDays?: number }
): LearnedProfile {
  const now = options?.now ?? Date.now();
  const halfLifeDays = options?.halfLifeDays ?? DEFAULT_INTEREST_HALF_LIFE_DAYS;
  const weight = KIND_WEIGHT[signal.kind];

  // Age the existing evidence first, in whole half-lives only.
  //
  // Quantising (rather than decaying continuously) keeps the profile stable: a
  // second write a millisecond later must not shave 0.0000001 off every weight,
  // or the same interaction history would produce slightly different
  // preferences on every click and no two runs could be compared. A profile
  // with `updatedAt === 0` has never been written and is left alone.
  let ageFactor = 1;
  if (profile.updatedAt > 0 && now > profile.updatedAt) {
    const elapsedDays = (now - profile.updatedAt) / 86_400_000;
    const halves = Math.floor(elapsedDays / Math.max(0.5, halfLifeDays));
    if (halves >= 1) ageFactor = Math.pow(0.5, halves);
  }

  const brands = decayed({ ...profile.brands }, ageFactor);
  const providers = decayed({ ...profile.providers }, ageFactor);
  const productTypes = decayed({ ...profile.productTypes }, ageFactor);
  const priceBands = decayed({ ...profile.priceBands }, ageFactor);

  if (signal.brand) {
    const key = normalizeBrandKey(signal.brand);
    if (key) brands[key] = (brands[key] ?? 0) + weight;
  }
  if (signal.providerId) {
    providers[signal.providerId] = (providers[signal.providerId] ?? 0) + weight;
  }
  if (signal.productType) {
    const key = signal.productType.trim().toLowerCase();
    if (key) productTypes[key] = (productTypes[key] ?? 0) + weight;
  }
  const band = priceBand(signal.price);
  if (band) priceBands[band] = (priceBands[band] ?? 0) + weight;

  return {
    brands: capEntries(brands, MAX_BRAND_ENTRIES),
    providers: capEntries(providers, MAX_PROVIDER_ENTRIES),
    productTypes: capEntries(productTypes, MAX_TYPE_ENTRIES),
    priceBands: capEntries(priceBands, MAX_PRICE_BAND_ENTRIES),
    updatedAt: now,
  };
}

/**
 * Derive `ShopperPreferences` from a profile. Only entries with enough
 * accumulated weight are emitted, strongest first. Returns `{}` when nothing
 * clears a threshold so callers can merge it without side effects.
 */
export function derivePreferences(
  profile: LearnedProfile,
  options?: {
    minWeight?: number;
    maxBrands?: number;
    minTypeWeight?: number;
    maxTypes?: number;
  }
): ShopperPreferences {
  const minWeight = options?.minWeight ?? MIN_BRAND_WEIGHT;
  const maxBrands = options?.maxBrands ?? MAX_DERIVED_BRANDS;
  const minTypeWeight = options?.minTypeWeight ?? MIN_TYPE_WEIGHT;
  const maxTypes = options?.maxTypes ?? MAX_DERIVED_TYPES;

  const top = (record: Record<string, number>, min: number, max: number): string[] =>
    Object.entries(record)
      .filter(([, weight]) => weight >= min)
      .sort(([, a], [, b]) => b - a)
      .slice(0, max)
      .map(([key]) => key);

  const preferredBrands = top(profile.brands, minWeight, maxBrands);
  const preferredProductTypes = top(profile.productTypes, minTypeWeight, maxTypes);
  const preferredPriceBands = top(
    profile.priceBands,
    MIN_PRICE_BAND_WEIGHT,
    MAX_DERIVED_PRICE_BANDS
  );

  return {
    ...(preferredBrands.length > 0 ? { preferredBrands } : {}),
    ...(preferredProductTypes.length > 0 ? { preferredProductTypes } : {}),
    ...(preferredPriceBands.length > 0 ? { preferredPriceBands } : {}),
  };
}

/**
 * Merge learned preferences under explicit ones. Explicit user choices always
 * win; learned brands/priorities are appended (deduped) rather than replacing.
 */
export function mergePreferences(
  explicit: ShopperPreferences | undefined,
  learned: ShopperPreferences
): ShopperPreferences {
  const dedupe = (values: string[] | undefined) => {
    if (!values || values.length === 0) return undefined;
    const seen = new Set<string>();
    const out: string[] = [];
    for (const value of values) {
      const key = value.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(value);
      }
    }
    return out;
  };

  const preferredBrands = dedupe([
    ...(explicit?.preferredBrands ?? []),
    ...(learned.preferredBrands ?? []),
  ]);
  const priorities = dedupe([
    ...(explicit?.priorities ?? []),
    ...(learned.priorities ?? []),
  ]);
  const preferredProductTypes = dedupe([
    ...(explicit?.preferredProductTypes ?? []),
    ...(learned.preferredProductTypes ?? []),
  ]);
  const preferredPriceBands = dedupe([
    ...(explicit?.preferredPriceBands ?? []),
    ...(learned.preferredPriceBands ?? []),
  ]);

  return {
    ...learned,
    ...explicit,
    ...(preferredBrands ? { preferredBrands } : {}),
    ...(priorities ? { priorities } : {}),
    ...(preferredProductTypes ? { preferredProductTypes } : {}),
    ...(preferredPriceBands ? { preferredPriceBands } : {}),
  };
}

// ── Client storage adapter ──────────────────────────────────────────────

const STORAGE_KEY = 'emporika-learned-profile';

export function loadLearnedProfile(): LearnedProfile {
  if (typeof window === 'undefined') return emptyProfile();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return emptyProfile();
    const parsed = JSON.parse(raw) as Partial<LearnedProfile>;
    return {
      brands: parsed.brands ?? {},
      providers: parsed.providers ?? {},
      productTypes: parsed.productTypes ?? {},
      priceBands: parsed.priceBands ?? {},
      updatedAt: parsed.updatedAt ?? 0,
    };
  } catch {
    return emptyProfile();
  }
}

export function saveLearnedProfile(profile: LearnedProfile): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
  } catch {
    // localStorage unavailable/full — learning is best-effort.
  }
}

/** Record an interaction and persist the updated profile. */
export function recordInteraction(signal: InteractionSignal): LearnedProfile {
  const next = recordSignal(loadLearnedProfile(), signal);
  saveLearnedProfile(next);
  return next;
}

export function clearLearnedProfile(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}
