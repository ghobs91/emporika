// ── Query relevance ─────────────────────────────────────────────────────
//
// Deterministic relevance between the shopper's query and a product title.
//
// The ranker's criteria (price, condition, seller, availability…) are all
// commerce signals: none of them can tell an "HP Smart Tank 5001" printer
// from an "HP 564XL ink cartridge". Both satisfy the brand filter, both are
// in stock, and the cartridge is cheaper — so a query for one specific model
// used to return a page of consumables. This module supplies the missing
// signal, with no model and no randomness.
//
// Vocabulary is deliberately small and explicit:
//
//   * Brands never count as content. Every accessory carries the brand, so
//     "hp" matching says nothing about whether the product is the one asked
//     for — it is excluded from coverage and only weakens the match.
//   * Model tokens ("5001", "564xl") are what the shopper typed to name one
//     product; an exact match is worth more than any other signal.
//   * Consumable nouns (ink, cartridge, toner, paper…) mark a listing as an
//     accessory. When the shopper asked for a product by model and did not
//     ask for an accessory, that listing is off-query.

import { KNOWN_BRANDS } from './planner';

// ── Vocabulary ──────────────────────────────────────────────────────────

/** Query words that carry no product identity. */
const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'best', 'buy', 'by', 'cheap',
  'deal', 'deals', 'for', 'from', 'get', 'good', 'great', 'in', 'is', 'it',
  'large', 'new', 'of', 'on', 'online', 'or', 'small', 'the', 'to', 'top',
  'under', 'up', 'with',
]);

/**
 * Nouns that name a consumable or accessory rather than the product itself.
 *
 * Kept to words that are almost never part of a device name, so
 * "Monitor with Adjustable Stand" is not read as a stand (see
 * `isAccessoryTitle` for the positional rule that decides).
 */
const ACCESSORY_NOUNS = new Set([
  'adapter', 'adapters', 'bag', 'bags', 'battery', 'batteries', 'bottle',
  'bottles', 'cable', 'cables', 'cartridge', 'cartridges', 'cartucho',
  'cartuchos', 'case', 'cases', 'charger', 'chargers', 'cover', 'covers',
  'dock', 'docks', 'drum', 'holder', 'holders', 'hub', 'hubs', 'ink',
  'inkwell', 'keyboard', 'keyboards', 'mount', 'mounts', 'paper', 'recarga',
  'recargas', 'refill', 'refills', 'ribbon', 'skin', 'skins', 'sleeve',
  'sleeves', 'stand', 'stands', 'strap', 'straps', 'tinta', 'toner',
]);

/**
 * Words that pivot a title from "the product" to "what it fits":
 * "Case **for** Mac mini", "M4 Dock **with** SSD enclosure". An accessory
 * noun before the pivot names the item; after it, it names a companion.
 */
const ACCESSORY_PIVOTS = new Set([
  'compatible', 'compatibility', 'fit', 'fits', 'for', 'para', 'with',
]);

/** Nouns that name an actual device in a title. */
const PRODUCT_NOUNS = new Set([
  'aio', 'copier', 'impressora', 'multifuncional', 'multifunction',
  'printer', 'printers', 'scanner',
]);

/**
 * Multi-word printer descriptors that contain an accessory noun but name a
 * device: "Cartridge-Free", "Ink Tank", "Inkjet", "LaserJet". Removed before
 * accessory detection so an "Ink Tank Printer" is never read as an ink bottle.
 */
const DEVICE_COMPOUNDS = [
  ['cartridge', 'free'],
  ['ink', 'tank'],
  ['ink', 'jet'],
  ['laser', 'jet'],
];
const DEVICE_COMPOUND_TOKENS = new Set(['cartridgefree', 'inkjet', 'laserjet']);

/** Drop device descriptors so only genuine accessory nouns remain. */
function stripDeviceCompounds(tokens: string[]): string[] {
  const kept: string[] = [];
  let index = 0;
  while (index < tokens.length) {
    const next = tokens[index + 1];
    if (
      next !== undefined &&
      DEVICE_COMPOUNDS.some(([a, b]) => tokens[index] === a && next === b)
    ) {
      index += 2;
      continue;
    }
    if (DEVICE_COMPOUND_TOKENS.has(tokens[index])) {
      index += 1;
      continue;
    }
    kept.push(tokens[index]);
    index += 1;
  }
  return kept;
}

/** Model-like token: a code with letters and digits, or a bare 3–5 digit number. */
function isModelToken(token: string): boolean {
  return (
    (/[a-z]/.test(token) && /\d/.test(token)) || /^\d{3,5}$/.test(token)
  );
}

/** Lowercase alphanumeric tokens ("Smart-Tank 5001" → smart, tank, 5001). */
export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

const BRAND_TOKENS = new Set(KNOWN_BRANDS.flatMap(tokenize));

// ── Types ───────────────────────────────────────────────────────────────

export interface QueryRelevance {
  /**
   * Distinctive query words, brands and stopwords removed. Model tokens stay
   * in: they are the strongest part of a product query. Empty when the query
   * carries no product identity at all (e.g. "gift for mom").
   */
  contentTokens: string[];
  /** Subset of `contentTokens` that look like model numbers ("5001", "564xl"). */
  modelTokens: string[];
  /** True when the shopper asked for an accessory/consumable themselves. */
  wantsAccessory: boolean;
}

export interface TitleRelevance {
  /** 0..1 relevance of this title to the query. 1 when the query has no signal. */
  score: number;
  /** Share of `contentTokens` present in the title (0..1). */
  coverage: number;
  matchedTokens: string[];
  missingTokens: string[];
  /** True when every query model token appears in the title. */
  exactModel: boolean;
  /** True when the title is an accessory but the query did not ask for one. */
  accessoryMismatch: boolean;
  /**
   * True when a title that names the shopper's model *and* an accessory noun
   * is a bundle/listing for that model's consumables.
   */
  isAccessory: boolean;
}

// ── Query side ──────────────────────────────────────────────────────────

/**
 * Extract the identity-bearing part of a query.
 *
 * Brand names are dropped from `contentTokens` on purpose: they are the one
 * thing every listing in a brand's catalogue shares, so counting them would
 * make an ink cartridge look half-relevant to a printer-model query.
 */
export function extractQueryRelevance(query: string): QueryRelevance {
  const tokens = tokenize(query);
  const contentTokens: string[] = [];

  for (const token of tokens) {
    if (token.length < 2) continue;
    if (STOPWORDS.has(token)) continue;
    if (BRAND_TOKENS.has(token)) continue;
    if (!contentTokens.includes(token)) contentTokens.push(token);
  }

  return {
    contentTokens,
    modelTokens: contentTokens.filter(isModelToken),
    wantsAccessory: tokens.some((token) => ACCESSORY_NOUNS.has(token)),
  };
}

// ── Title side ──────────────────────────────────────────────────────────

/**
 * Is this title an accessory/consumable rather than the product itself?
 *
 * Three shapes cover every real listing seen in the wild:
 *
 *   "HP 564XL Ink Cartridge"                    → accessory, no device named
 *   "Ink Bottle Set for Smart Tank … Printer"   → accessory before the pivot
 *   "M4 Dock with 8TB SSD Enclosure"            → accessory before the pivot
 *
 * and the mirror image is not an accessory:
 *
 *   "Dell UltraSharp 27 Monitor with Stand"     → device before the pivot
 *   "Cartridge-Free Ink Tank Printer"           → device compounds stripped
 *
 * The rule is positional because the nouns alone are ambiguous: "stand" is a
 * product in "TV stand" and an accessory in "Monitor with Stand".
 */
function isAccessoryTitle(tokens: string[]): boolean {
  const stripped = stripDeviceCompounds(tokens);
  const accessoryIndex = stripped.findIndex((token) => ACCESSORY_NOUNS.has(token));
  if (accessoryIndex === -1) return false;

  const productIndex = stripped.findIndex((token) => PRODUCT_NOUNS.has(token));
  if (productIndex !== -1) return accessoryIndex < productIndex;

  const pivotIndex = stripped.findIndex((token) => ACCESSORY_PIVOTS.has(token));
  if (pivotIndex !== -1) return accessoryIndex < pivotIndex;

  return true;
}

/**
 * Score one title against the query.
 *
 * Coverage dominates (0.75) and an exact model match adds the remaining
 * 0.25, so "HP Smart Tank 5001" (1.0) outranks "HP Smart Tank 5102" (≈0.67)
 * which outranks anything merely from the same brand (0).
 */
export function scoreTitleRelevance(
  title: string,
  relevance: QueryRelevance
): TitleRelevance {
  const tokens = tokenize(title);
  const tokenSet = new Set(tokens);
  // "Smart-Tank 5001" and "SmartTank5001" must agree on "tank" and "5001".
  const packed = tokens.join('');

  const matchedTokens: string[] = [];
  const missingTokens: string[] = [];

  for (const token of relevance.contentTokens) {
    const present =
      tokenSet.has(token) || (token.length >= 4 && packed.includes(token));
    (present ? matchedTokens : missingTokens).push(token);
  }

  const coverage =
    relevance.contentTokens.length > 0
      ? matchedTokens.length / relevance.contentTokens.length
      : 1;

  const exactModel =
    relevance.modelTokens.length > 0 &&
    relevance.modelTokens.every((token) => !missingTokens.includes(token));

  const isAccessory = isAccessoryTitle(tokens);

  const accessoryMismatch = isAccessory && !relevance.wantsAccessory;

  let score = 1;
  if (relevance.contentTokens.length > 0) {
    score = 0.75 * coverage + (exactModel ? 0.25 : 0);
  }
  // A consumable is never the thing a shopper typed a model number for. It
  // stays in the set (the shopper may want it next) but below every product,
  // even when it names the same model — ink for a 5001 is not a 5001.
  if (isAccessory && !relevance.wantsAccessory) score *= 0.4;

  return {
    score,
    coverage,
    matchedTokens,
    missingTokens,
    exactModel,
    accessoryMismatch,
    isAccessory,
  };
}

/**
 * Best relevance across a product's offers. Entity resolution keeps the
 * primary offer's title on the canonical product, but a cluster can contain
 * a better-titled listing from another retailer, so every title is scored.
 */
export function bestTitleRelevance(
  offers: Array<{ title: string }>,
  relevance: QueryRelevance
): TitleRelevance {
  let best = scoreTitleRelevance('', relevance);
  for (const offer of offers) {
    const candidate = scoreTitleRelevance(offer.title, relevance);
    if (
      candidate.score > best.score ||
      // Prefer the exact-model title when scores tie (both can round to 1).
      (candidate.score === best.score && candidate.exactModel && !best.exactModel)
    ) {
      best = candidate;
    }
  }
  return best;
}

// ── Gate ────────────────────────────────────────────────────────────────

export interface RelevanceVerdict {
  /** True when the result cannot be what the shopper asked for. */
  drop: boolean;
  reason?: string;
}

/**
 * Decide whether a product is off-query enough to remove.
 *
 * Only a query that names a specific model gates results: "HP - Smart Tank
 * 5001" is a request for one product, and a listing that shares none of its
 * words, or is a consumable for some other model, is noise. Category queries
 * ("tv stand", "gift for mom") never gate — retailers legitimately answer
 * those with synonyms ("media console"), and relevance still orders them.
 */
export function relevanceVerdict(
  relevance: QueryRelevance,
  title: TitleRelevance
): RelevanceVerdict {
  if (relevance.contentTokens.length === 0) return { drop: false };
  if (relevance.modelTokens.length === 0) return { drop: false };

  if (title.coverage === 0) {
    return {
      drop: true,
      reason: `Title matches none of the query terms: ${relevance.contentTokens.join(', ')}`,
    };
  }

  if (title.accessoryMismatch && !title.exactModel) {
    return {
      drop: true,
      reason: `Consumable listing for a different model than "${relevance.modelTokens.join(', ')}"`,
    };
  }

  return { drop: false };
}
