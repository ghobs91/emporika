import type { RankedProduct } from '@/search/types';
import { decodeHtmlEntities } from '@/search/attributes';
import { formatShippingDays, shippingDaysForFulfillment } from '@/search/shipping';
import type { RetailerSource, UnifiedProduct } from '@/types/unified';
import {
  isExternalShopifySellerId,
  isExternalShopifyVariantId,
} from '@/types/shopify';

/**
 * Project a server-ranked product into the unified shape the UI renders and
 * filters. The sidebar filters operate on this shape, so every filterable
 * field the ranking data carries is mapped here (best-offer price/list price,
 * condition, shipping, availability, brand, category, rating).
 *
 * Shopify offers also carry the Cart MCP identity: `seller.domain` for the
 * merchant endpoint and `comparableVariant.id` for the variant GID. Dropping
 * them makes "Add to Cart" fall back to opening the merchant page in a new tab.
 *
 * The description and the properties parsed from it (`specifications`,
 * `attributes`, `features`) are carried too, so the modal shows the retailer's
 * own facts instead of the ranking reasons it used to display.
 */
/**
 * The stores offering a ranked product, best offer first, one entry per store.
 * Only Shopify offers carry a seller, so this is empty for every other
 * provider (and the projection then falls back to `sellerName`).
 */
function merchantOffers(ranked: RankedProduct): UnifiedProduct['merchants'] {
  const offers = [ranked.bestOffer, ...(ranked.alternateOffers ?? [])];
  const seen = new Set<string>();
  const merchants: NonNullable<UnifiedProduct['merchants']> = [];
  for (const offer of offers) {
    const offer_ = offer?.offer;
    const name = offer_?.seller?.name?.trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merchants.push(
      offer_?.seller?.domain ? { name, domain: offer_.seller.domain } : { name }
    );
  }
  return merchants.length ? merchants : undefined;
}

/**
 * A product's identity across two responses.
 *
 * `UnifiedProduct.id` is the server's `canonicalId`, which is numbered per
 * response (`cp-1`, `cp-2`, …) — the same number names a different product in a
 * different answer. It is therefore the right key inside one result set and the
 * wrong key for joining two: merging a store's separately fetched shelf on it
 * collapsed 82 Wayfair rows to 15, because `cp-54` from one response matched an
 * unrelated `cp-54` from the other (measured 2026-12-13). The listing URL is the
 * product's own address and is stable in both.
 */
export function productIdentity(product: UnifiedProduct): string {
  if (product.productUrl && product.productUrl !== '#') return product.productUrl;
  return `${product.source}|${product.name}`;
}

/**
 * A row of a separately fetched store shelf, keyed so it can join the results
 * on screen.
 *
 * The server numbers `canonicalId` per response ("cp-1", "cp-2", …), so the
 * same number names a different product in a different answer. A shelf fetched
 * on its own therefore has to be re-keyed to `productIdentity` before it is
 * merged: on the raw ids, 82 Wayfair rows collapsed to 15 (because `cp-54`
 * matched an unrelated `cp-54` from the base answer) and React warned
 * "Encountered two children with the same key … cp-72" for two products the
 * server had numbered independently (measured 2026-12-13). Both the ranked
 * product — which is what taste and votes are keyed on — and the projected
 * product carry the same identity, so the card, its filters and its votes all
 * name one product.
 */
export function supplementalEntry(ranked: RankedProduct): {
  ranked: RankedProduct;
  product: UnifiedProduct;
} {
  const product = rankedProductToUnified(ranked);
  const identity = productIdentity(product);
  return {
    ranked: { ...ranked, product: { ...ranked.product, canonicalId: identity } },
    product: { ...product, id: identity },
  };
}

/**
 * Join a store's separately fetched shelf onto the results already on screen.
 * A row both sets contain is one product, so it is kept once — joined on
 * `productIdentity`, never on the per-response id. Entries must already be
 * keyed by `supplementalEntry`; this only decides what is new.
 */
export function mergeSupplemental<T extends { product: UnifiedProduct }>(
  base: T[],
  extra: T[]
): T[] {
  if (extra.length === 0) return base;
  const merged = [...base];
  const seen = new Set(base.map((entry) => productIdentity(entry.product)));
  for (const entry of extra) {
    const identity = productIdentity(entry.product);
    if (seen.has(identity)) continue;
    seen.add(identity);
    merged.push(entry);
  }
  return merged;
}

export function rankedProductToUnified(ranked: RankedProduct): UnifiedProduct {
  const best = ranked.bestOffer?.offer;
  // Do NOT default to 0: a price-less offer (Target's catalog has no prices at
  // all) would render as a free product. Undefined renders as an em dash.
  const price = best?.price?.amount;
  const listPrice = best?.listPrice?.amount;
  const shippingCost = best?.fulfillment?.shippingCost?.amount;
  const fulfillment = best?.fulfillment;
  const shippingDays = fulfillment ? shippingDaysForFulfillment(fulfillment) : undefined;
  const shippingLabel =
    fulfillment?.shippingEstimate ??
    (shippingDays ? formatShippingDays(shippingDays) : undefined);
  const shipping = fulfillment
    ? {
        freeShipping: shippingCost === 0 ? true : undefined,
        twoDay: shippingDays ? shippingDays.maxDays <= 2 : undefined,
        twoThreeDay: shippingDays ? shippingDays.maxDays <= 3 : undefined,
        speed: shippingLabel,
        label: shippingLabel,
        minDays: shippingDays?.minDays,
        maxDays: shippingDays?.maxDays,
        originCountry: fulfillment.originCountry,
      }
    : undefined;
  const availability = best?.availability;
  const condition =
    best && best.condition !== 'unknown' ? best.condition : undefined;
  // Shopify offers also carry the Catalog API source: a Shopify merchant can be
  // added to a Shopify cart, while an external brand (a retailer that does not
  // sell on Shopify) is proxied from its own site and must be bought there.
  // The GID namespace is the marker the API itself routes on, so it survives
  // even when a projection drops the `source` field.
  const isShopify = best?.providerId === 'shopify';
  const isExternal =
    isShopify &&
    (isExternalShopifyVariantId(best?.comparableVariant?.id) ||
      isExternalShopifySellerId(best?.seller?.id));
  // Only Shopify merchants have a Cart MCP; external brands and every other
  // provider add to the local cart.
  const variantId = isShopify && !isExternal ? best?.comparableVariant?.id : undefined;

  return {
    id: ranked.product.canonicalId,
    // Retailers leave markup in titles ("… Mop &amp; All-in-One"); the card and
    // the modal both print this string, so decode it once here.
    name: /&(?:amp|#\d+|quot|apos|lt|gt|nbsp);/i.test(ranked.product.title)
      ? decodeHtmlEntities(ranked.product.title)
      : ranked.product.title,
    price,
    originalPrice:
      listPrice !== undefined && price !== undefined && listPrice > price
        ? listPrice
        : undefined,
    image: ranked.product.imageUrls?.[0] ?? best?.imageUrls?.[0] ?? '',
    productUrl: best?.productUrl ?? '#',
    source: (best?.providerId ?? 'shopify') as RetailerSource,
    variantId,
    shopifySource: isShopify ? (isExternal ? 'external' : 'shopify') : undefined,
    brand: ranked.product.brand,
    category: ranked.product.category,
    condition,
    sellerName: best?.seller?.name,
    sellerDomain: best?.seller?.domain,
    // Every store that offers it, best offer first. `sellerName` above stays
    // the store the card buys from; the Stores filter counts these, so a
    // product resold by a recognised merchant is visible under that merchant
    // instead of only under whoever happened to win the price comparison.
    merchants: merchantOffers(ranked),
    customerRating: ranked.product.rating,
    reviewCount: ranked.product.reviewCount,
    // The retailer's own description travels with the result now, not the
    // ranking reasons: the modal is where a shopper reads what the product is,
    // and the mined properties/specs sit beside it. The reasons stay a ranking
    // artefact (`ProductResultCard` renders them directly).
    shortDescription:
      ranked.product.description ?? ranked.reasonsToChoose.slice(0, 2).join(' · '),
    specifications: ranked.product.specifications,
    attributes: ranked.product.attributes,
    features: ranked.product.features,
    freeShipping: shippingCost === 0 ? true : undefined,
    shippingCost,
    shipping,
    availableOnline:
      availability === 'out_of_stock'
        ? false
        : availability === 'in_stock' || availability === 'limited'
          ? true
          : undefined,
    variants:
      ranked.product.variants && ranked.product.variants.length > 0
        ? ranked.product.variants.map((variant) => {
            const variantPrice = variant.price?.amount;
            const variantListPrice = variant.listPrice?.amount;
            return {
              id: variant.providerVariantId,
              title: variant.title,
              source: (variant.source ??
                best?.providerId ??
                'shopify') as RetailerSource,
              selectedOptions: variant.selectedOptions ?? [],
              price: variantPrice,
              originalPrice:
                variantListPrice !== undefined &&
                variantPrice !== undefined &&
                variantListPrice > variantPrice
                  ? variantListPrice
                  : undefined,
              availability: variant.availability ?? 'unknown',
              image: variant.imageUrl,
              productUrl: variant.productUrl,
              checkoutUrl: variant.checkoutUrl,
              sku: variant.sku,
            };
          })
        : undefined,
  };
}
