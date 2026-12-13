import type { RankedProduct } from '@/search/types';
import { decodeHtmlEntities } from '@/search/attributes';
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

export function rankedProductToUnified(ranked: RankedProduct): UnifiedProduct {
  const best = ranked.bestOffer?.offer;
  // Do NOT default to 0: a price-less offer (Target's catalog has no prices at
  // all) would render as a free product. Undefined renders as an em dash.
  const price = best?.price?.amount;
  const listPrice = best?.listPrice?.amount;
  const shippingCost = best?.fulfillment?.shippingCost?.amount;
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
    availableOnline:
      availability === 'out_of_stock'
        ? false
        : availability === 'in_stock' || availability === 'limited'
          ? true
          : undefined,
  };
}
