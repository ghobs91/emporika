// ── Cross-retailer entity resolution ────────────────────────────────────
//
// Groups NormalizedOffer objects into CanonicalProducts by matching
// product identities across different retailers.

import type {
  CanonicalProduct,
  NormalizedOffer,
  ProviderId,
} from './types';
import type { ProductAttributes, ProductSpec } from './attributes';

// ── Normalization helpers ──────────────────────────────────────────────

function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeBrand(brand: string): string {
  return brand.toLowerCase().replace(/[^a-z0-9]/g, '').trim();
}

function normalizeMpn(mpn: string): string {
  return mpn.toLowerCase().replace(/[^a-z0-9]/g, '').trim();
}

/**
 * Leaf segment of a category path ("A/B/C" → "C"). Tolerates both a
 * pre-segmented array and a single slash-delimited element.
 */
function leafCategory(path?: string[]): string | undefined {
  if (!path?.length) return undefined;
  const last = path[path.length - 1];
  const parts = last.split('/').map(s => s.trim()).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : undefined;
}

/**
 * Token-based title similarity (Jaccard-like, simplified).
 * Returns a score between 0 and 1.
 */
function titleSimilarity(a: string, b: string): number {
  const tokensA = new Set(normalizeTitle(a).split(/\s+/).filter(t => t.length > 1));
  const tokensB = new Set(normalizeTitle(b).split(/\s+/).filter(t => t.length > 1));

  if (tokensA.size === 0 || tokensB.size === 0) return 0;

  let intersection = 0;
  for (const token of tokensA) {
    if (tokensB.has(token)) intersection++;
  }

  const union = tokensA.size + tokensB.size - intersection;
  return intersection / union;
}

// ── Identifier extraction ──────────────────────────────────────────────

interface OfferIdentity {
  offer: NormalizedOffer;
  gtin?: string;
  upc?: string;
  ean?: string;
  mpn?: string;
  brand?: string;
  model?: string;
  shopifyUpid?: string;
  normalizedTitle: string;
}

function extractIdentity(offer: NormalizedOffer): OfferIdentity {
  // ProviderProductCandidate includes canonicalProductHints;
  // we store those hints on the offer via evidence, so we extract from
  // the underlying provider product ID structure.
  return {
    offer,
    normalizedTitle: normalizeTitle(offer.title),
  };
}

// ── Main entity resolution ─────────────────────────────────────────────

/**
 * Group a flat list of normalized offers into canonical products.
 *
 * Resolution strategy (in priority order):
 * 1. Shopify UPID — within Shopify, use UPID as primary grouping key
 * 2. Exact GTIN match
 * 3. Exact UPC match
 * 4. Exact EAN match
 * 5. Exact MPN + normalized brand + model match
 * 6. Normalized title similarity (lower confidence, only if > 0.75 threshold)
 *
 * Never merges different generations, model years, sizes, variants, conditions.
 */
export function resolveEntities(
  offers: NormalizedOffer[]
): CanonicalProduct[] {
  if (offers.length === 0) return [];

  // ── Pass 1: Build identity lookup for each offer ──────────────────────
  // We extract identifiers from the offer's evidence and provider-specific
  // fields. For this implementation, we work with the evidence fields provided.

  // ── Pass 2: Cluster by matching strategy ──────────────────────────────

  const used = new Set<number>();
  const products: CanonicalProduct[] = [];
  let canonicalIdCounter = 0;

  for (let i = 0; i < offers.length; i++) {
    if (used.has(i)) continue;

    const cluster: NormalizedOffer[] = [offers[i]];
    used.add(i);
    // Method/confidence of the first successful join into this cluster.
    let clusterMethod: CanonicalProduct['identity']['matchMethod'] = 'unmatched';
    let clusterConfidence: 'high' | 'medium' | 'low' = 'high';

    for (let j = i + 1; j < offers.length; j++) {
      if (used.has(j)) continue;

      const matchResult = matchOffers(offers[i], offers[j]);
      if (matchResult.matched) {
        if (cluster.length === 1) {
          clusterMethod = matchResult.method;
          clusterConfidence = matchResult.confidence;
        }
        cluster.push(offers[j]);
        used.add(j);
      }
    }

    products.push(buildCanonicalProduct(cluster, ++canonicalIdCounter, offers[i], clusterMethod, clusterConfidence));
  }

  return products;
}

interface MatchResult {
  matched: boolean;
  method: CanonicalProduct['identity']['matchMethod'];
  confidence: 'high' | 'medium' | 'low';
}

function matchOffers(a: NormalizedOffer, b: NormalizedOffer): MatchResult {
  // Same provider same product — auto-match
  if (a.providerId === b.providerId && a.providerProductId === b.providerProductId) {
    return { matched: true, method: 'shopify_upid', confidence: 'high' };
  }

  const ha = a.identityHints ?? {};
  const hb = b.identityHints ?? {};

  const sameId = (x?: string, y?: string) =>
    !!x && !!y && x.trim().toLowerCase() === y.trim().toLowerCase();

  // Shopify UPID: same product across variant-level offers
  if (sameId(ha.shopifyUpid, hb.shopifyUpid)) {
    return { matched: true, method: 'shopify_upid', confidence: 'high' };
  }

  // Exact GTIN / UPC / EAN matches are high-confidence cross-retailer identity
  if (sameId(ha.gtin, hb.gtin)) {
    return { matched: true, method: 'gtin', confidence: 'high' };
  }
  if (sameId(ha.upc, hb.upc)) {
    return { matched: true, method: 'upc', confidence: 'high' };
  }
  if (sameId(ha.ean, hb.ean)) {
    return { matched: true, method: 'ean', confidence: 'high' };
  }

  // MPN match requires brand agreement (MPNs are only unique per brand)
  if (
    sameId(ha.mpn, hb.mpn) &&
    ha.brand !== undefined && hb.brand !== undefined &&
    normalizeBrand(ha.brand) === normalizeBrand(hb.brand)
  ) {
    return { matched: true, method: 'mpn_brand_model', confidence: 'high' };
  }

  // ── Title-similarity fallback with vetoes ────────────────────────────

  // Brand veto: both brands known and different → different products,
  // no matter how similar the titles ("Sony headphones" vs "Bose headphones").
  if (
    ha.brand !== undefined && hb.brand !== undefined &&
    normalizeBrand(ha.brand) !== normalizeBrand(hb.brand)
  ) {
    return { matched: false, method: 'unmatched', confidence: 'low' };
  }

  // Identical modulo punctuation/spacing/case ("WH-1000XM5" vs "WH1000XM5",
  // "128 GB" vs "128GB") — same product even when token sets differ.
  const alnum = (t: string) => t.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (alnum(a.title) === alnum(b.title)) {
    return { matched: true, method: 'normalized_title', confidence: 'medium' };
  }

  // Model-token veto: both titles carry model-like tokens (letters+digits,
  // e.g. XM4/XM5, 128GB/256GB) with no overlap → different generations or
  // variants of the same family. Never merge those.
  const modelsA = modelTokens(a.title);
  const modelsB = modelTokens(b.title);
  if (modelsA.size > 0 && modelsB.size > 0 && !hasOverlap(modelsA, modelsB)) {
    return { matched: false, method: 'unmatched', confidence: 'low' };
  }

  // Generation veto: bare model numbers are invisible to `modelTokens`,
  // which requires letters AND digits. "PlayStation 4 Slim" and
  // "PlayStation 5 Slim" both reduced to {playstation, slim, unlocked} and
  // merged, producing a card whose title/image came from one generation and
  // whose price and link came from the other.
  const generationsA = generationTokens(a.title);
  const generationsB = generationTokens(b.title);
  if (generationsA.size > 0 && generationsB.size > 0 && !hasOverlap(generationsA, generationsB)) {
    return { matched: false, method: 'unmatched', confidence: 'low' };
  }

  const sim = titleSimilarity(a.title, b.title);

  if (sim > 0.90) {
    return { matched: true, method: 'normalized_title', confidence: 'medium' };
  }

  if (sim > 0.75) {
    return { matched: true, method: 'normalized_title', confidence: 'low' };
  }

  return { matched: false, method: 'unmatched', confidence: 'low' };
}

/**
 * Model-like tokens: contain both letters and digits (XM5, 1000XM4, 128GB,
 * 55IN). Compared after stripping non-alphanumerics so "WH-1000XM5" and
 * "WH1000XM5" still agree.
 */
function modelTokens(title: string): Set<string> {
  const tokens = new Set<string>();
  for (const raw of title.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)) {
    if (raw.length >= 3 && /[a-z]/.test(raw) && /\d/.test(raw)) {
      tokens.add(raw);
    }
  }
  return tokens;
}

/** True when the two token sets share at least one token. */
function hasOverlap(a: Set<string>, b: Set<string>): boolean {
  for (const token of a) {
    if (b.has(token)) return true;
  }
  return false;
}

/**
 * Bare numeric model tokens — generations and model years ("4", "15", "2024").
 *
 * `modelTokens` deliberately requires letters *and* digits, which leaves
 * "PlayStation 4" and "PlayStation 5" with identical token sets and therefore
 * mergeable. These tokens are only used to veto, never to match.
 */
function generationTokens(title: string): Set<string> {
  const tokens = new Set<string>();
  for (const raw of title.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)) {
    if (/^\d{1,4}$/.test(raw)) tokens.add(raw);
  }
  return tokens;
}

// ── Canonical product builder ──────────────────────────────────────────

function buildCanonicalProduct(
  offers: NormalizedOffer[],
  index: number,
  primaryOffer: NormalizedOffer,
  matchMethod: CanonicalProduct['identity']['matchMethod'],
  matchConfidence: 'high' | 'medium' | 'low'
): CanonicalProduct {
  const sourceProviders = [...new Set(offers.map(o => o.providerId))];
  const sourceSearches = [...new Set(offers.flatMap(o => o.evidence.sourceSearches))];

  // Canonical identity comes from the primary offer's hints (falling back
  // to the first defined value in the cluster). This also powers
  // brand-exclusion filtering downstream — previously always undefined.
  const primaryHints = primaryOffer.identityHints ?? {};
  const firstHint = (key: 'gtin' | 'upc' | 'ean' | 'mpn' | 'brand' | 'model') =>
    primaryHints[key] ?? offers.map(o => o.identityHints?.[key]).find(v => v !== undefined);

  // Collect unique warnings / missing data
  const warnings = [...new Set(offers.flatMap(o => {
    const w: string[] = [];
    if (o.uncertaintyFlags.includes('price_missing')) w.push('Price missing for some offers');
    if (o.uncertaintyFlags.includes('availability_unknown')) w.push('Availability unverified for some offers');
    if (o.uncertaintyFlags.includes('shipping_unverified')) w.push('Shipping data incomplete');
    return w;
  }))];

  const missingData = offers.flatMap(o => o.uncertaintyFlags);

  // Ratings: trust the most-reviewed offer's rating, and keep the highest
  // review count seen across retailers.
  const ratedOffer = [...offers]
    .sort((a, b) => (b.reviewCount ?? 0) - (a.reviewCount ?? 0))
    .find(o => o.rating !== undefined);
  const rating = ratedOffer?.rating;
  const reviewCount = offers.reduce<number | undefined>(
    (max, o) => (o.reviewCount !== undefined ? Math.max(max ?? 0, o.reviewCount) : max),
    undefined
  );

  // Best images from any offer
  const imageUrls = offers
    .flatMap(o => o.imageUrls || [])
    .filter(Boolean) as string[];

  // Category: first offer that reports a usable path wins.
  const category = offers
    .map(o => leafCategory(o.categoryPath))
    .find(c => c !== undefined);

  // Attributes travel with the offers now, so the cluster keeps the primary
  // offer's label/value pairs and tops them up with any property another
  // retailer states that the primary one omitted. First value per label wins:
  // a merged product cannot show two conflicting "Mop Type" rows.
  const brand = firstHint('brand');
  const orderedOffers = [primaryOffer, ...offers.filter(o => o !== primaryOffer)];
  const specifications: ProductSpec[] = [];
  const seenLabels = new Set<string>();
  for (const offer of orderedOffers) {
    for (const spec of offer.specifications ?? []) {
      if (specifications.length >= 16) break;
      const label = spec.label.toLowerCase();
      if (seenLabels.has(label)) continue;
      seenLabels.add(label);
      specifications.push(spec);
    }
  }

  const attributes: ProductAttributes = {};
  if (brand) attributes.brand = brand;
  for (const offer of orderedOffers) {
    for (const [key, value] of Object.entries(offer.attributes ?? {})) {
      if (attributes[key] === undefined) attributes[key] = value;
    }
  }

  const description = orderedOffers
    .map(o => o.description)
    .find((value): value is string => typeof value === 'string' && value.length > 0);
  const features = [...new Set(orderedOffers.flatMap(o => o.features ?? []))].slice(0, 12);

  // Variants are per-retailer inventory: the same canonical product can carry
  // colour/size variants from each merged offer. Keep the primary offer's
  // variants first and dedupe per provider so the modal's variant matrix stays
  // the headline offer's own inventory while filters see every offer's options.
  const variants: NonNullable<CanonicalProduct['variants']> = [];
  const seenVariants = new Set<string>();
  for (const offer of orderedOffers) {
    for (const variant of offer.variants ?? []) {
      if (variants.length >= 500) break;
      const optionKey = (variant.selectedOptions ?? [])
        .map((option) => `${option.name.toLowerCase()}=${option.value.toLowerCase()}`)
        .sort()
        .join('|');
      const variantKey =
        variant.providerVariantId ??
        (optionKey || variant.title?.toLowerCase() || '');
      const key = `${offer.providerId}|${variantKey}`;
      if (seenVariants.has(key)) continue;
      seenVariants.add(key);
      variants.push({
        ...variant,
        availability: variant.availability ?? 'unknown',
        source: variant.source ?? offer.providerId,
      });
    }
  }

  return {
    canonicalId: `cp-${index}`,
    identity: {
      gtin: firstHint('gtin'),
      upc: firstHint('upc'),
      ean: firstHint('ean'),
      mpn: firstHint('mpn'),
      brand,
      model: firstHint('model'),
      title: primaryOffer.title,
      confidence: matchConfidence,
      matchMethod,
    },
    title: primaryOffer.title,
    description,
    brand,
    category,
    specifications: specifications.length > 0 ? specifications : undefined,
    attributes: Object.keys(attributes).length > 0 ? attributes : undefined,
    features: features.length > 0 ? features : undefined,
    rating,
    reviewCount,
    imageUrls: imageUrls.length > 0 ? imageUrls : undefined,
    variants: variants.length > 0 ? variants : undefined,
    offers,
    sourceProviders,
    sourceSearches,
    matchedFeatures: [],
    missingData: [...new Set(missingData)],
    warnings,
  };
}
