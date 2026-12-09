// ── Shopper taste ledger (deterministic, on-device, shared by server ranker) ──
//
// Every thumbs up / thumbs down outside Gift Genie lands here. A vote is
// aggregated into four dimensions — product type (the shared taxonomy from
// `search/product-type.ts`), brand, retailer and price band — and also kept as
// an explicit per-product record so "not this one" is immediate and undoable.
//
// Why a separate store from `lib/learning.ts`:
//   · `lib/learning.ts` learns from *implicit* signals (a click, a cart add)
//     and only ever adds positive brand weight. It cannot express "no".
//   · explicit feedback is a different magnitude of evidence: a thumbs down
//     must demote a whole product type now, not after three accidental opens.
//   · this store is signed and query-independent, which is exactly what the
//     ranker needs to explain itself ("You downvoted smart TVs").
//
// Everything here is pure. The browser adapter lives in `lib/taste/client.ts`;
// the server receives a derived `TasteVector` inside `ShopperPreferences`.

import { classifyProductType } from '@/search/product-type';
import type { PriceBandId } from '@/lib/learning';
import { priceBand } from '@/lib/learning';

export const TASTE_STORAGE_KEY = 'emporika-taste:v1';

/**
 * Days after which a vote loses half its influence. Shorter than the implicit
 * profile's 45 days because a vote is a deliberate statement about *now* — a
 * thumbs down from two seasons ago should not keep hiding a category.
 */
export const TASTE_HALF_LIFE_DAYS = 60;

/** A like is a nudge; a dislike is a veto. Asymmetric on purpose. */
export const UP_WEIGHT = 1;
export const DOWN_WEIGHT = -1.6;

/**
 * Contribution caps, in ranker score units (the relevance term is ~1).
 *
 * Sized so one vote is felt: in a 60-card result a liked product type is worth
 * roughly three places, a liked brand one or two, and an explicitly liked
 * product most of the page. A 24-card page is the tightest case that must
 * still respond visibly, so a type vote is worth ~2 places there (0.18 × 0.4
 * against a 1/23 gap). Any smaller and the ranking claims to learn while
 * looking identical; any larger and one click would own the whole list.
 */
export const TASTE_WEIGHT = {
  type: 0.3,
  brand: 0.15,
  retailer: 0.08,
  priceBand: 0.12,
  explicitUp: 0.45,
  explicitDown: -1.2,
} as const;

/**
 * A dimension needs this much normalised contribution before the card states
 * it aloud. Set below a single type vote (0.12 × 0.4 ≈ 0.048) so the first
 * thumb a shopper casts produces a visible sentence, not later.
 */
export const REASON_THRESHOLD = 0.03;

export type TasteDimension = 'type' | 'brand' | 'retailer' | 'priceBand';

export interface TasteFacets {
  /** Canonical id (search) or provider id (browse). Stable within a surface. */
  productId: string;
  /** Taxonomy id from `search/product-type.ts`; `other` when unknown. */
  type: string;
  /** Human label for the type, so reasons read as sentences. */
  label: string;
  /** Product name, kept so the profile can list what was voted on. */
  name?: string;
  brand?: string;
  retailer?: string;
  priceBand?: PriceBandId;
}

export interface TasteRow {
  dimension: TasteDimension;
  key: string;
  up: number;
  down: number;
  at: number;
}

export interface TasteVote {
  vote: 1 | -1;
  at: number;
  name: string;
  type: string;
}

export interface TasteLedger {
  version: 1;
  rows: TasteRow[];
  /** Explicit per-product votes, keyed by the id the card was rendered with. */
  products: Record<string, TasteVote>;
  updatedAt: number;
}

/**
 * The wire/ranker shape. Plain records so it survives JSON, a URL param, and
 * the server's zod boundary without any revival step.
 */
export interface TasteVector {
  version: 1;
  /** Dimension → key → normalised weight in [-1, 1]. */
  types: Record<string, number>;
  brands: Record<string, number>;
  retailers: Record<string, number>;
  priceBands: Record<string, number>;
  /** Explicit votes: product id → 1 | -1. */
  products: Record<string, number>;
  /** Human labels for type ids, so the server can say "headphones". */
  labels: Record<string, string>;
  /** Total explicit votes, for the UI's "signals learned" counter. */
  votes: number;
  updatedAt: number;
}

export interface TasteAffinity {
  contribution: number;
  reasons: string[];
  /** Primary dimension that produced the contribution, for UI grouping. */
  dimension?: TasteDimension;
  direction: 'up' | 'down' | 'none';
}

export function emptyLedger(): TasteLedger {
  return { version: 1, rows: [], products: {}, updatedAt: 0 };
}

export function emptyVector(): TasteVector {
  return {
    version: 1,
    types: {},
    brands: {},
    retailers: {},
    priceBands: {},
    products: {},
    labels: {},
    votes: 0,
    updatedAt: 0,
  };
}

function normalizeKey(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Facets for a card. Classification uses the name first, never a description. */
export function facetsFor(input: {
  id: string;
  name: string;
  brand?: string | undefined;
  retailer?: string | undefined;
  price?: number | undefined;
  /** Pre-classified type, when the caller already has it. */
  type?: string | undefined;
  label?: string | undefined;
  /** Retailer/leaf category — the taxonomy's last-resort signal. */
  category?: string | undefined;
  description?: string | undefined;
}): TasteFacets {
  const known = input.type && input.type !== 'other';
  let type = input.type ?? 'other';
  let label = input.label ?? '';
  if (!known) {
    // Brand-only titles ("Crusher® ANC 2") classify as `other` from the name
    // alone, which quietly defeats every per-type cap: twelve Skullcandy
    // headphones land in three buckets and look like three product types. The
    // retailer category is the same fallback the row pipeline uses.
    const classified = classifyProductType({
      name: input.name,
      ...(input.category ? { category: input.category } : {}),
      ...(input.description ? { description: input.description } : {}),
    });
    type = classified.type;
    label = classified.label;
  }
  const band = priceBand(input.price);
  const brand = input.brand ? normalizeKey(input.brand) : undefined;
  return {
    productId: input.id,
    type,
    label: label || type.replace(/-/g, ' '),
    ...(input.name ? { name: input.name.slice(0, 200) } : {}),
    ...(brand ? { brand } : {}),
    ...(input.retailer ? { retailer: normalizeKey(input.retailer) } : {}),
    ...(band ? { priceBand: band } : {}),
  };
}

function rowKey(dimension: TasteDimension, key: string): string {
  return `${dimension}:${key}`;
}

/** Drop signal that has decayed into noise instead of keeping near-zero rows. */
function decayValue(value: number, factor: number): number {
  const next = value * factor;
  return Math.abs(next) < 0.05 ? 0 : next;
}

function ageFactor(lastAt: number, now: number): number {
  if (!lastAt || now <= lastAt) return 1;
  const elapsedDays = (now - lastAt) / 86_400_000;
  // Whole half-lives only: a second write a millisecond later must not move
  // every weight, or the same history stops producing the same ranking.
  const halves = Math.floor(elapsedDays / Math.max(0.5, TASTE_HALF_LIFE_DAYS));
  return halves >= 1 ? Math.pow(0.5, halves) : 1;
}

function decayed(ledger: TasteLedger, now: number): TasteLedger {
  if (!ledger.updatedAt || now <= ledger.updatedAt) return ledger;
  const factor = ageFactor(ledger.updatedAt, now);
  if (factor >= 1) return ledger;
  const rows: TasteRow[] = [];
  for (const row of ledger.rows) {
    const up = decayValue(row.up, factor);
    const down = decayValue(row.down, factor);
    if (up !== 0 || down !== 0) rows.push({ ...row, up, down });
  }
  const products: Record<string, TasteVote> = {};
  for (const [id, vote] of Object.entries(ledger.products)) {
    // The explicit veto fades on the same schedule; otherwise one angry click
    // would erase a product type for the lifetime of the browser profile.
    if (ageFactor(vote.at, now) >= 0.05) products[id] = vote;
  }
  return { ...ledger, rows, products, updatedAt: now };
}

/** Fold one vote into the ledger (pure). */
export function recordVote(
  ledger: TasteLedger,
  facets: TasteFacets,
  vote: 'up' | 'down',
  options?: { now?: number }
): TasteLedger {
  const now = options?.now ?? Date.now();
  const base = decayed(ledger, now);
  const rows = new Map<string, TasteRow>();
  for (const row of base.rows) rows.set(rowKey(row.dimension, row.key), row);

  const bump = (dimension: TasteDimension, key: string | undefined) => {
    if (!key) return;
    const id = rowKey(dimension, key);
    const existing = rows.get(id) ?? { dimension, key, up: 0, down: 0, at: now };
    const next: TasteRow = {
      ...existing,
      up: existing.up + (vote === 'up' ? UP_WEIGHT : 0),
      down: existing.down + (vote === 'down' ? Math.abs(DOWN_WEIGHT) : 0),
      at: now,
    };
    rows.set(id, next);
  };

  if (facets.type && facets.type !== 'other') bump('type', facets.type);
  bump('brand', facets.brand);
  bump('retailer', facets.retailer);
  bump('priceBand', facets.priceBand);

  const products: Record<string, TasteVote> = { ...base.products };
  products[facets.productId] = {
    vote: vote === 'up' ? 1 : -1,
    at: now,
    name: facets.name ?? facets.productId,
    type: facets.type,
  };

  return {
    version: 1,
    rows: [...rows.values()].slice(-120),
    products,
    updatedAt: now,
  };
}

/** Remove a vote (undo). Bumps are recomputed by subtracting one observation. */
export function revertVote(
  ledger: TasteLedger,
  facets: TasteFacets,
  options?: { now?: number }
): TasteLedger {
  const now = options?.now ?? Date.now();
  const base = decayed(ledger, now);
  const vote = base.products[facets.productId];
  if (!vote) return base;

  const rows = new Map<string, TasteRow>();
  for (const row of base.rows) rows.set(rowKey(row.dimension, row.key), row);

  const unbump = (dimension: TasteDimension, key: string | undefined) => {
    if (!key) return;
    const id = rowKey(dimension, key);
    const existing = rows.get(id);
    if (!existing) return;
    const next: TasteRow = vote.vote === 1
      ? { ...existing, up: Math.max(0, existing.up - UP_WEIGHT) }
      : { ...existing, down: Math.max(0, existing.down - Math.abs(DOWN_WEIGHT)) };
    if (next.up === 0 && next.down === 0) rows.delete(id);
    else rows.set(id, next);
  };

  if (facets.type && facets.type !== 'other') unbump('type', facets.type);
  unbump('brand', facets.brand);
  unbump('retailer', facets.retailer);
  unbump('priceBand', facets.priceBand);

  const products = { ...base.products };
  delete products[facets.productId];

  return { version: 1, rows: [...rows.values()], products, updatedAt: now };
}

/** Signed saturation: monotone, bounded, and stable for tiny weights. */
function saturate(weight: number, k: number): number {
  return weight / (Math.abs(weight) + k);
}

/** Shape of the implicit profile from `lib/learning.ts` this module accepts. */
export interface ImplicitSignals {
  brands?: Record<string, number>;
  productTypes?: Record<string, number>;
  priceBands?: Record<string, number>;
  providers?: Record<string, number>;
}

/**
 * Build the vector the ranker consumes. Explicit votes dominate; implicit
 * clicks are folded in at half strength so a single accidental open cannot
 * look like a preference.
 */
export function buildTasteVector(
  ledger: TasteLedger,
  implicit?: ImplicitSignals,
  options?: { now?: number }
): TasteVector {
  const now = options?.now ?? Date.now();
  // Decay on read, not only on write: a profile left untouched for a year must
  // not rank as if every vote were cast today. Same whole-half-life schedule as
  // the write path, so the two can never disagree.
  const factor = ageFactor(ledger.updatedAt, now);
  const vector = emptyVector();
  vector.votes = Object.keys(ledger.products).length;
  vector.updatedAt = ledger.updatedAt;
  for (const [id, vote] of Object.entries(ledger.products)) {
    if (factor < 0.05) break;
    vector.products[id] = vote.vote;
  }

  const add = (
    bucket: Record<string, number>,
    key: string,
    weight: number
  ) => {
    bucket[key] = (bucket[key] ?? 0) + weight;
  };

  for (const row of ledger.rows) {
    if (factor < 0.05) break;
    const weight = (row.up - row.down) * factor;
    const bucket =
      row.dimension === 'type' ? vector.types
      : row.dimension === 'brand' ? vector.brands
      : row.dimension === 'retailer' ? vector.retailers
      : vector.priceBands;
    add(bucket, row.key, weight);
    if (row.dimension === 'type') vector.labels[row.key] = row.key.replace(/-/g, ' ');
  }

  if (implicit) {
    for (const [key, weight] of Object.entries(implicit.productTypes ?? {})) {
      add(vector.types, normalizeKey(key), weight * 0.5);
    }
    for (const [key, weight] of Object.entries(implicit.brands ?? {})) {
      add(vector.brands, normalizeKey(key), weight * 0.5);
    }
    for (const [key, weight] of Object.entries(implicit.priceBands ?? {})) {
      add(vector.priceBands, key, weight * 0.5);
    }
    for (const [key, weight] of Object.entries(implicit.providers ?? {})) {
      add(vector.retailers, normalizeKey(key), weight * 0.5);
    }
  }

  const normalise = (bucket: Record<string, number>, k: number) => {
    for (const [key, weight] of Object.entries(bucket)) {
      const value = Number(saturate(weight, k).toFixed(3));
      if (value === 0) delete bucket[key];
      else bucket[key] = value;
    }
  };
  normalise(vector.types, 1.5);
  normalise(vector.brands, 2);
  normalise(vector.retailers, 2);
  normalise(vector.priceBands, 2);

  return vector;
}

export function vectorIsEmpty(vector: TasteVector | null | undefined): boolean {
  if (!vector) return true;
  return (
    Object.keys(vector.types).length === 0 &&
    Object.keys(vector.brands).length === 0 &&
    Object.keys(vector.retailers).length === 0 &&
    Object.keys(vector.priceBands).length === 0 &&
    Object.keys(vector.products).length === 0
  );
}

function weightOf(bucket: Record<string, number>, key: string | undefined): number {
  if (!key) return 0;
  return bucket[key] ?? 0;
}

/**
 * How much this product should be nudged for this shopper, plus the sentence
 * the card can show. Symmetric by construction: the same maths that promotes a
 * liked type demotes a disliked one, so the UI never has to special-case it.
 */
export function tasteAffinity(
  facets: TasteFacets,
  vector: TasteVector | null | undefined
): TasteAffinity {
  if (!vector) return { contribution: 0, reasons: [], direction: 'none' };

  let contribution = 0;
  let dimension: TasteDimension | undefined;
  let strongest = 0;
  const reasons: string[] = [];

  const typeWeight = facets.type !== 'other' ? weightOf(vector.types, facets.type) : 0;
  if (typeWeight !== 0) {
    contribution += typeWeight * TASTE_WEIGHT.type;
    if (Math.abs(typeWeight) > Math.abs(strongest)) {
      strongest = typeWeight;
      dimension = 'type';
    }
    if (Math.abs(typeWeight) >= REASON_THRESHOLD) {
      const label = vector.labels[facets.type] ?? facets.label.toLowerCase();
      reasons.push(
        typeWeight > 0 ? `More ${label} because you liked them` : `Fewer ${label} after your thumbs down`
      );
    }
  }

  const brandWeight = weightOf(vector.brands, facets.brand);
  if (brandWeight !== 0) {
    contribution += brandWeight * TASTE_WEIGHT.brand;
    if (Math.abs(brandWeight) > Math.abs(strongest)) {
      strongest = brandWeight;
      dimension = 'brand';
    }
    if (Math.abs(brandWeight) >= REASON_THRESHOLD && facets.brand) {
      reasons.push(
        brandWeight > 0
          ? `${facets.brand.replace(/\b\w/g, (c) => c.toUpperCase())} is a brand you pick`
          : `You've been skipping ${facets.brand}`
      );
    }
  }

  const bandWeight = weightOf(vector.priceBands, facets.priceBand);
  if (bandWeight !== 0) {
    contribution += bandWeight * TASTE_WEIGHT.priceBand;
    if (Math.abs(bandWeight) >= REASON_THRESHOLD) {
      reasons.push(
        bandWeight > 0 ? 'In a price range you shop in' : 'Outside the prices you pick'
      );
    }
  }

  const retailerWeight = weightOf(vector.retailers, facets.retailer);
  if (retailerWeight !== 0) {
    contribution += retailerWeight * TASTE_WEIGHT.retailer;
    if (Math.abs(retailerWeight) >= REASON_THRESHOLD && facets.retailer) {
      reasons.push(
        retailerWeight > 0 ? `You shop at ${facets.retailer}` : `You've been skipping ${facets.retailer}`
      );
    }
  }

  const explicit = vector.products[facets.productId];
  if (explicit === 1) {
    contribution += TASTE_WEIGHT.explicitUp;
    reasons.unshift('You gave this a thumbs up');
  } else if (explicit === -1) {
    contribution += TASTE_WEIGHT.explicitDown;
    reasons.unshift('You gave this a thumbs down');
  }

  const rounded = Number(contribution.toFixed(3));
  return {
    contribution: rounded,
    reasons,
    ...(dimension ? { dimension } : {}),
    direction: rounded > 0 ? 'up' : rounded < 0 ? 'down' : 'none',
  };
}

/** True when the shopper explicitly downvoted this exact product. */
export function isDownvoted(
  vector: TasteVector | null | undefined,
  productId: string
): boolean {
  return vector?.products[productId] === -1;
}

/**
 * How negative a dimension has to get before its whole group is hidden.
 *
 * One thumbs-down only demotes (the shopping list is still a list of
 * suggestions, not a filter): a single vote about one rug must not erase every
 * rug on the site. Two downvotes on the same group is a stated preference, so
 * the group is hidden outright — that is the difference between "not this one"
 * and "not this kind".
 *
 * The thresholds are the saturated weights those vote counts produce:
 *   types (k=1.5)   one vote -0.52, two -0.68  → -0.60 needs 2
 *   brands (k=2)    one vote -0.44, two -0.62  → -0.50 needs 2
 *   retailer        two votes -0.62, three -0.71 → -0.65 needs 3
 *
 * Price band is deliberately absent: "I don't want this rug" is not "I never
 * shop under $25", and hiding a whole band would empty half the store on
 * evidence the shopper never gave.
 */
export const SUPPRESSION_THRESHOLDS: Record<TasteDimension, number> = {
  type: -0.6,
  brand: -0.5,
  priceBand: -2,
  retailer: -0.65,
};

export interface Suppression {
  dimension: TasteDimension;
  key: string;
  label: string;
  weight: number;
}

function dimensionLabel(dimension: TasteDimension, key: string, vector: TasteVector): string {
  if (dimension === 'type') return vector.labels[key] ?? key.replace(/-/g, ' ');
  if (dimension === 'brand') return key.replace(/\b\w/g, (c) => c.toUpperCase());
  if (dimension === 'retailer') return key.replace(/\b\w/g, (c) => c.toUpperCase());
  return key;
}

/**
 * The group this product belongs to that the shopper has asked not to see.
 * Checked most-specific first, so the reason shown in the UI names the thing the
 * shopper would name ("rugs", not "walmart").
 */
export function suppressionFor(
  facets: TasteFacets,
  vector: TasteVector | null | undefined
): Suppression | null {
  if (!vector) return null;
  const check = (
    dimension: TasteDimension,
    key: string | undefined,
    bucket: Record<string, number>
  ): Suppression | null => {
    if (!key) return null;
    const weight = bucket[key] ?? 0;
    if (weight === 0 || weight > SUPPRESSION_THRESHOLDS[dimension]) return null;
    return { dimension, key, label: dimensionLabel(dimension, key, vector), weight };
  };
  return (
    check('type', facets.type !== 'other' ? facets.type : undefined, vector.types) ??
    check('brand', facets.brand, vector.brands) ??
    check('retailer', facets.retailer, vector.retailers) ??
    check('priceBand', facets.priceBand, vector.priceBands)
  );
}

export function isSuppressed(
  facets: TasteFacets,
  vector: TasteVector | null | undefined
): boolean {
  return suppressionFor(facets, vector) !== null;
}

/** Everything currently hidden from the lists, strongest first. */
export function summarizeSuppressed(vector: TasteVector): Suppression[] {
  const out: Suppression[] = [];
  const push = (dimension: TasteDimension, bucket: Record<string, number>) => {
    for (const [key, weight] of Object.entries(bucket)) {
      if (weight === 0 || weight > SUPPRESSION_THRESHOLDS[dimension]) continue;
      out.push({ dimension, key, label: dimensionLabel(dimension, key, vector), weight });
    }
  };
  push('type', vector.types);
  push('brand', vector.brands);
  push('retailer', vector.retailers);
  push('priceBand', vector.priceBands);
  return out.sort((a, b) => a.weight - b.weight);
}

/**
 * Forget one group outright — the "show these again" button in the sheet.
 *
 * Removing the rows is not the same as reverting a vote: the group weight goes
 * back to zero (so the group is visible again) but the individual product vetoes
 * stay, because those were explicit statements about those exact products.
 */
export function forgetDimension(
  ledger: TasteLedger,
  dimension: TasteDimension,
  key: string,
  options?: { now?: number }
): TasteLedger {
  const now = options?.now ?? Date.now();
  const base = decayed(ledger, now);
  const rows = base.rows.filter(
    (row) => !(row.dimension === dimension && row.key === key)
  );
  return { version: 1, rows, products: { ...base.products }, updatedAt: now };
}

export interface TasteSummaryEntry {
  dimension: TasteDimension;
  key: string;
  label: string;
  weight: number;
}

/**
 * Ranked, human-readable summary for the "What Emporika has learned" sheet.
 * Only dimensions the shopper can act on are listed, strongest first.
 */
export function summarizeTaste(vector: TasteVector): TasteSummaryEntry[] {
  const entries: TasteSummaryEntry[] = [];
  const push = (dimension: TasteDimension, bucket: Record<string, number>) => {
    for (const [key, weight] of Object.entries(bucket)) {
      if (Math.abs(weight) < 0.15) continue;
      entries.push({
        dimension,
        key,
        label:
          dimension === 'type'
            ? (vector.labels[key] ?? key.replace(/-/g, ' '))
            : key,
        weight,
      });
    }
  };
  push('type', vector.types);
  push('brand', vector.brands);
  push('priceBand', vector.priceBands);
  push('retailer', vector.retailers);
  return entries.sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight)).slice(0, 12);
}

/** Sanitise anything read back from storage or a URL parameter. */
export function sanitizeVector(raw: unknown): TasteVector {
  const vector = emptyVector();
  if (!raw || typeof raw !== 'object') return vector;
  const source = raw as Partial<TasteVector>;
  const copy = (bucket: unknown): Record<string, number> => {
    const out: Record<string, number> = {};
    if (!bucket || typeof bucket !== 'object') return out;
    for (const [key, value] of Object.entries(bucket as Record<string, unknown>)) {
      if (typeof key !== 'string' || key.length === 0 || key.length > 120) continue;
      if (typeof value !== 'number' || !Number.isFinite(value)) continue;
      const clamped = Math.max(-1, Math.min(1, value));
      if (clamped !== 0) out[key] = Number(clamped.toFixed(3));
    }
    return out;
  };
  vector.types = copy(source.types);
  vector.brands = copy(source.brands);
  vector.retailers = copy(source.retailers);
  vector.priceBands = copy(source.priceBands);
  vector.products = copy(source.products);
  if (source.labels && typeof source.labels === 'object') {
    for (const [key, value] of Object.entries(source.labels as Record<string, unknown>)) {
      if (typeof value === 'string' && key.length <= 120 && value.length <= 80) {
        vector.labels[key] = value;
      }
    }
  }
  vector.votes = typeof source.votes === 'number' && Number.isFinite(source.votes)
    ? Math.max(0, Math.min(10_000, Math.round(source.votes)))
    : 0;
  vector.updatedAt = typeof source.updatedAt === 'number' && Number.isFinite(source.updatedAt)
    ? source.updatedAt
    : 0;
  return vector;
}

/** Sanitise a ledger read back from storage (version drift, tampering). */
export function sanitizeLedgerLike(raw: unknown): TasteLedger {
  const ledger = emptyLedger();
  if (!raw || typeof raw !== 'object') return ledger;
  const source = raw as Partial<TasteLedger>;
  const dimensions: TasteDimension[] = ['type', 'brand', 'retailer', 'priceBand'];
  if (Array.isArray(source.rows)) {
    for (const candidate of source.rows) {
      if (!candidate || typeof candidate !== 'object') continue;
      const row = candidate as Partial<TasteRow>;
      if (!row.dimension || !dimensions.includes(row.dimension)) continue;
      if (typeof row.key !== 'string' || row.key.length === 0 || row.key.length > 120) continue;
      const up = typeof row.up === 'number' && Number.isFinite(row.up) ? Math.max(0, row.up) : 0;
      const down = typeof row.down === 'number' && Number.isFinite(row.down) ? Math.max(0, row.down) : 0;
      if (up === 0 && down === 0) continue;
      ledger.rows.push({
        dimension: row.dimension,
        key: row.key,
        up,
        down,
        at: typeof row.at === 'number' && Number.isFinite(row.at) ? row.at : 0,
      });
    }
  }
  if (source.products && typeof source.products === 'object') {
    for (const [id, candidate] of Object.entries(source.products)) {
      if (!candidate || typeof candidate !== 'object' || id.length === 0 || id.length > 200) continue;
      const vote = candidate as Partial<TasteVote>;
      if (vote.vote !== 1 && vote.vote !== -1) continue;
      ledger.products[id] = {
        vote: vote.vote,
        at: typeof vote.at === 'number' && Number.isFinite(vote.at) ? vote.at : 0,
        name: typeof vote.name === 'string' ? vote.name.slice(0, 200) : id,
        type: typeof vote.type === 'string' ? vote.type.slice(0, 80) : 'other',
      };
    }
  }
  ledger.updatedAt =
    typeof source.updatedAt === 'number' && Number.isFinite(source.updatedAt)
      ? source.updatedAt
      : 0;
  return ledger;
}

/** Compact form sent over the wire: top-N per dimension, no labels bloat. */
export function compactVector(vector: TasteVector, perDimension = 6): TasteVector {
  const top = (bucket: Record<string, number>) =>
    Object.fromEntries(
      Object.entries(bucket)
        .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
        .slice(0, perDimension)
    );
  const compact: TasteVector = {
    ...vector,
    types: top(vector.types),
    brands: top(vector.brands),
    retailers: top(vector.retailers),
    priceBands: top(vector.priceBands),
    products: Object.fromEntries(Object.entries(vector.products).slice(-40)),
  };
  for (const key of Object.keys(compact.labels)) {
    if (!(key in compact.types)) delete compact.labels[key];
  }
  return compact;
}
