import { WalmartProduct } from './walmart';
import { BestBuyProduct, BestBuyTrendingProduct } from './bestbuy';
import { TargetProduct, TargetFeaturedDealsProduct } from './target';
import { EbayItemSummary, EbayMerchandisedProduct } from './ebay';
import type { EtsyShopListingWithAssociations } from './etsy';
import type { AmazonItem, AmazonOfferListing } from './amazon';
import type { LowesItem } from './lowes';
import { lowesProductUrl } from '@/lib/lowes';
import { decodeHtmlEntities, extractProductAttributes } from '@/search/attributes';
import type { ProductAttributes, ProductSpec } from '@/search/attributes';

export type RetailerSource =
  | 'walmart' | 'bestbuy' | 'target' | 'ebay' | 'shopify' | 'etsy' | 'amazon' | 'lowes'
  // Collected in the user's browser via the extension — see search/browser-providers.ts
  | 'backmarket'
  // Deals-forward syndication feed, not a searchable retailer. Items carry the
  // Slickdeals thread as `productUrl` and are labelled as syndicated content —
  // see search/deals/sources/slickdeals.ts.
  | 'slickdeals';

/** Normalized product condition, used for the condition facet. */
export type ProductCondition = 'new' | 'used' | 'refurbished' | 'open_box';

/**
 * How the retailer told us an item is discounted.
 *
 * Every value means the *merchant* declared the markdown: an item-level flag,
 * a dedicated deals endpoint, or a "was" price the merchant publishes. A sale
 * is never recorded because we compared two prices the merchant never linked —
 * that difference is a list price, not a promotion.
 */
export type SaleEvidence =
  /** The retailer's API marks this item as discounted (e.g. `onSale`, `clearance`). */
  | 'merchant-flag'
  /** The item came from the retailer's dedicated deals feed. */
  | 'merchant-endpoint'
  /** The retailer publishes a comparison price (compare-at, strikethrough, MSRP). */
  | 'merchant-compare-at'
  /**
   * A deal-editorial partner published the price and vetted the deal, but the
   * merchant did not declare anything to us directly.
   */
  | 'syndication-feed';

/** The shape of the promotion, in the merchant's own vocabulary. */
export type SaleKind =
  | 'freebie'
  | 'clearance'
  | 'flash-deal'
  | 'daily-deal'
  | 'limited-time'
  | 'on-sale'
  | 'deal-feed'
  | 'compare-at';

/**
 * A markdown the merchant itself declares, with its provenance.
 *
 * Deals feeds require this — an item with only an `originalPrice` was not
 * necessarily on sale, it merely had a higher list price at some point.
 */
export interface SaleSignal {
  kind: SaleKind;
  /** The merchant's own label for the promotion, when it publishes one. */
  label?: string;
  /**
   * The comparison price the merchant itself presents. Absent when the merchant
   * flags a markdown without publishing one: the promotion is still real, it
   * just carries no arithmetic we could show.
   */
  wasPrice?: number;
  /** Retailer that declared the markdown. */
  declaredBy: RetailerSource;
  evidence: SaleEvidence;
  /** ISO timestamp the merchant says the promotion ends, when it says so. */
  endsAt?: string;
  /**
   * Promo/coupon code the source states outright. Only set when the source
   * publishes the code — guessing one would send shoppers to a dead checkout.
   */
  couponCode?: string;
  /**
   * ISO timestamp the promotion was published. Only set when the source states
   * it (a deal post's date, a deal feed's `dealStartDate`); never guessed from
   * when our own process first happened to see the item.
   */
  postedAt?: string;
  /**
   * Demand evidence attached to the promotion by the source, when it publishes
   * any. Absent for retailers that only tell us a price.
   */
  heat?: SaleHeat;
}

/**
 * Popularity of the *promotion* (not the product): community votes on the deal
 * post that surfaced it, and its comment count.
 */
export interface SaleHeat {
  votes?: number;
  comments?: number;
}

// Unified product interface that works across all retailers
export interface ShippingInfo {
  freeShipping?: boolean;
  twoDay?: boolean; // Walmart 2-day eligible
  twoThreeDay?: boolean; // Walmart 2-3 day shipping available
  speed?: string; // e.g., "Standard", "Expedited", "Express" from Best Buy levels
  /** Seller-stated delivery window in days, when known. */
  minDays?: number;
  maxDays?: number;
  /** Merchant's own shipping wording, e.g. "2-day shipping" or "Arrives in 3-5 days". */
  label?: string;
  /** Country the item ships from (ISO alpha-2), when stated. */
  originCountry?: string;
  levels?: Array<{
    name: string; // e.g., "Standard", "Expedited", "Express"
    price: number;
  }>;
  estimatedDates?: {
    min?: string; // ISO date string
    max?: string; // ISO date string
  };
}

export type VariantAvailability = 'in_stock' | 'out_of_stock' | 'limited' | 'unknown';

/** A buyable colour/size variation of a product, when the retailer reports it. */
export interface UnifiedVariant {
  id?: string;
  title?: string;
  source: RetailerSource;
  selectedOptions: Array<{ name: string; value: string }>;
  price?: number;
  originalPrice?: number;
  availability: VariantAvailability;
  image?: string;
  productUrl?: string;
  checkoutUrl?: string;
  sku?: string;
}

export interface UnifiedProduct {
  id: string;
  name: string;
  /**
   * Price in dollars, when the retailer publishes one. Optional because
   * Target's catalog enumeration carries no price at all (redsky.target.com is
   * PerimeterX-blocked and the storefront HTML omits it); a fabricated 0 would
   * render as a free product.
   */
  price?: number;
  originalPrice?: number;
  /**
   * Set only when the merchant explicitly declares a markdown. Absent means
   * "not known to be on sale", never "full price".
   */
  sale?: SaleSignal;
  image: string;
  productUrl: string;
  source: RetailerSource;
  /** Product brand, when known (used for deterministic preference learning). */
  brand?: string;
  /** Leaf product category, when known (used for the category facet). */
  category?: string;
  /** Normalized condition. Retailers that only expose new goods report 'new'. */
  condition?: ProductCondition;
  customerRating?: number;
  reviewCount?: number;
  /** Plain-text description (HTML stripped). Also the source of the attributes below. */
  shortDescription?: string;
  /** Label/value properties mined from the description (e.g. `Mop Type: Roller`). */
  specifications?: ProductSpec[];
  /** Slug-keyed view of `specifications`, plus the resolved brand. */
  attributes?: ProductAttributes;
  /** Feature tags derived from the properties (e.g. "Roller Mop"). */
  features?: string[];
  freeShipping?: boolean;
  availableOnline?: boolean;
  shipping?: ShippingInfo;
  /** Cheapest known shipping cost in dollars (0 = free). Absent when unknown. */
  shippingCost?: number;
  /** Shopify only: direct checkout URL that adds the variant to cart */
  checkoutUrl?: string;
  /**
   * Shopify only: whether the offer is a Shopify merchant (`shopify`, addable
   * to a Shopify cart) or a brand that does not sell on Shopify (`external`,
   * proxied from the brand's site — checkout happens there).
   */
  shopifySource?: 'shopify' | 'external';
  /** Shopify only: seller's myshopify.com domain for Cart MCP calls */
  sellerDomain?: string;
  /** Shopify only: merchant/storefront display name */
  sellerName?: string;
  /**
   * Shopify only: every store offering this product, best offer first.
   *
   * `sellerName` is the store the card actually buys from; this list is the
   * wider answer to "who sells it", which is what the Stores filter asks. A
   * canonical product merged from a Walmart offer and a Wayfair offer is sold
   * by both, and dropping the second one made the facet undercount the tail
   * (the very merchants external search exists to surface).
   */
  merchants?: Array<{ name: string; domain?: string }>;
  /** Shopify only: variant GID for Cart MCP calls (never an external variant) */
  variantId?: string;
  /**
   * Distinct buyable variations (colour, size, …) reported by the retailer.
   * Shopify and eBay return them natively; for the other retailers the
   * colour/size stated in attributes or specifications drives the filters.
   */
  variants?: UnifiedVariant[];
}

// ── Shared attribute helpers ───────────────────────────────────────────

/** Map a retailer's condition string to the normalized condition facet value. */
export function normalizeCondition(condition?: string): ProductCondition | undefined {
  if (!condition) return undefined;
  const c = condition.toLowerCase();
  if (c.includes('new')) return 'new';
  if (c.includes('used') || c.includes('pre-owned')) return 'used';
  if (c.includes('refurbished')) return 'refurbished';
  if (c.includes('open box')) return 'open_box';
  return undefined;
}

/** Take the leaf segment of a category path ("A/B/C" → "C"). */
export function leafCategory(path?: string): string | undefined {
  if (!path) return undefined;
  const parts = path.split('/').map((p) => p.trim()).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : undefined;
}

/**
 * Walmart's own markdown declarations, most specific first.
 *
 * `extraSavings` and `annualEvent` are deliberately excluded: in live responses
 * they are set on 93% and 78% of the catalog, so they mark a seasonal pricing
 * program rather than a promotion a shopper would call a deal.
 */
function walmartSaleSignal(product: WalmartProduct): SaleSignal | undefined {
  const price = product.salePrice;
  const strike =
    product.strikeThroughPrice !== undefined && product.strikeThroughPrice > price
      ? product.strikeThroughPrice
      : undefined;
  const msrp = product.msrp !== undefined && product.msrp > price ? product.msrp : undefined;

  const flags: Array<[boolean | undefined, SaleKind, string]> = [
    [product.clearance, 'clearance', 'Clearance'],
    [product.flashDeal, 'flash-deal', 'Flash deal'],
    [product.limitedTimeDeal, 'limited-time', 'Limited time'],
    [product.isDailyDeal, 'daily-deal', 'Daily deal'],
  ];
  const flag = flags.find(([value]) => value === true);

  if (flag) {
    return {
      kind: flag[1],
      label: flag[2],
      wasPrice: strike ?? msrp,
      declaredBy: 'walmart',
      evidence: 'merchant-flag',
    };
  }

  // A strikethrough price is Walmart's own "was" price — the clearest
  // comparison the retailer publishes.
  if (strike !== undefined) {
    return {
      kind: 'compare-at',
      label: 'Rollback',
      wasPrice: strike,
      declaredBy: 'walmart',
      evidence: 'merchant-compare-at',
    };
  }

  // Walmart's list price when it is above the sale price. This is how Walmart
  // itself marks a markdown on the product page; it is still a merchant
  // comparison, not one we computed, and the deals feed caps how far a
  // comparison price may be trusted.
  if (msrp !== undefined) {
    return {
      kind: 'compare-at',
      label: 'Was price',
      wasPrice: msrp,
      declaredBy: 'walmart',
      evidence: 'merchant-compare-at',
    };
  }

  return undefined;
}

/**
 * Attach the brand and properties the listing's own text states.
 *
 * The description is the retailer's text, so this is where a listing that says
 * "Brand: Roborock" / "Mop Type: Roller" (or opens with a recognised brand)
 * gets its brand and attributes. A brand the retailer already sent is never
 * overwritten, and an unrecognised first word is never promoted to a brand.
 */
export function withProductAttributes(product: UnifiedProduct): UnifiedProduct {
  const extracted = extractProductAttributes({
    title: product.name,
    description: product.shortDescription,
    brand: product.brand,
  });
  return {
    ...product,
    // Retailer titles carry HTML entities ("… Mop &amp; All-in-One"), which are
    // markup, not the product's name.
    name: /&(?:amp|#\d+|quot|apos|lt|gt|nbsp);/i.test(product.name)
      ? decodeHtmlEntities(product.name)
      : product.name,
    brand: product.brand ?? extracted.brand,
    shortDescription: extracted.description ?? product.shortDescription,
    specifications:
      extracted.specifications.length > 0 ? extracted.specifications : undefined,
    attributes:
      Object.keys(extracted.attributes).length > 0 ? extracted.attributes : undefined,
    features: extracted.features.length > 0 ? extracted.features : undefined,
  };
}

export function normalizeWalmartProduct(product: WalmartProduct): UnifiedProduct {
  // Extract clean product URL from tracking URL
  // Tracking URLs look like: https://goto.walmart.com/c/568844/9383?veh=aff&sourceid=...&u=https%3A%2F%2Fwww.walmart.com%2Fip%2F516833054
  // We want just: https://www.walmart.com/ip/516833054
  let productUrl = product.productUrl;
  
  if (product.productTrackingUrl) {
    try {
      const url = new URL(product.productTrackingUrl);
      const targetUrl = url.searchParams.get('u');
      if (targetUrl) {
        productUrl = decodeURIComponent(targetUrl);
      }
    } catch (e) {
      // If parsing fails, fall back to productUrl
      console.error('Failed to parse Walmart tracking URL:', e);
    }
  }
  
  // Build shipping info
  const shipping: ShippingInfo = {};
  if (product.freeShippingOver35Dollars !== undefined) {
    shipping.freeShipping = product.freeShippingOver35Dollars;
  }
  if (product.isTwoDayShippingEligible !== undefined) {
    shipping.twoDay = product.isTwoDayShippingEligible;
  }
  if (product.twoThreeDayShippingRate !== undefined) {
    shipping.twoThreeDay = true;
  }

  // Cheapest known shipping rate (0 when the retailer advertises free shipping).
  const shippingCost =
    product.freeShippingOver35Dollars === true
      ? 0
      : product.standardShipRate ?? product.twoThreeDayShippingRate;

  return withProductAttributes({
    id: `walmart-${product.itemId}`,
    name: product.name,
    price: product.salePrice,
    originalPrice: product.msrp > product.salePrice ? product.msrp : undefined,
    sale: walmartSaleSignal(product),
    brand: product.brandName,
    sellerName: product.sellerInfo,
    image: product.largeImage || product.mediumImage || product.thumbnailImage,
    productUrl: productUrl,
    source: 'walmart',
    category: leafCategory(product.categoryPath),
    condition: 'new',
    customerRating: product.customerRating ? parseFloat(product.customerRating) : undefined,
    reviewCount: product.numReviews,
    shortDescription: product.shortDescription,
    freeShipping: product.freeShippingOver35Dollars,
    availableOnline: product.availableOnline,
    shipping: Object.keys(shipping).length > 0 ? shipping : undefined,
    shippingCost,
  });
}

export function normalizeBestBuyProduct(product: BestBuyProduct): UnifiedProduct {
  // Build shipping info
  const shipping: ShippingInfo = {};
  if (product.freeShipping !== undefined) {
    shipping.freeShipping = product.freeShipping;
  }
  if (product.shippingLevelsOfService && product.shippingLevelsOfService.length > 0) {
    shipping.levels = product.shippingLevelsOfService.map(level => ({
      name: level.serviceLevelName,
      price: level.unitShippingPrice,
    }));
    // Extract a speed label from the fastest (last) level, e.g. "Express", "Expedited"
    const fastest = product.shippingLevelsOfService[product.shippingLevelsOfService.length - 1];
    const name = fastest.serviceLevelName.toLowerCase();
    if (name.includes('express') || name.includes('expedited') || name.includes('next day') || name.includes('overnight')) {
      shipping.speed = fastest.serviceLevelName;
    } else if (product.shippingLevelsOfService.length > 1) {
      // Use the second level if Standard is the first
      shipping.speed = product.shippingLevelsOfService[1].serviceLevelName;
    }
  }
  
  const onSale = product.onSale === true;

  return withProductAttributes({
    id: `bestbuy-${product.sku}`,
    name: product.name,
    price: product.salePrice,
    originalPrice: product.regularPrice > product.salePrice ? product.regularPrice : undefined,
    // Best Buy's `onSale` flag is the merchant's own declaration; the regular
    // price travels with it as the comparison price the merchant publishes.
    sale: onSale
      ? {
          kind: 'on-sale',
          label: 'On sale',
          wasPrice:
            product.regularPrice > product.salePrice ? product.regularPrice : undefined,
          declaredBy: 'bestbuy',
          evidence: 'merchant-flag',
        }
      : undefined,
    image: product.largeFrontImage || product.image || product.mediumImage || product.thumbnailImage || '',
    productUrl: product.url,
    source: 'bestbuy',
    brand: product.manufacturer,
    category: product.categoryPath?.length
      ? product.categoryPath[product.categoryPath.length - 1].name
      : undefined,
    condition: 'new',
    customerRating: product.customerReviewAverage,
    reviewCount: product.customerReviewCount,
    shortDescription: product.shortDescription,
    freeShipping: product.freeShipping,
    availableOnline: product.onlineAvailability,
    shipping: Object.keys(shipping).length > 0 ? shipping : undefined,
    shippingCost:
      product.freeShipping === true
        ? 0
        : product.shippingLevelsOfService?.length
          ? Math.min(...product.shippingLevelsOfService.map(level => level.unitShippingPrice))
          : undefined,
  });
}

export function normalizeBestBuyTrendingProduct(product: BestBuyTrendingProduct): UnifiedProduct {
  return withProductAttributes({
    id: `bestbuy-${product.sku}`,
    name: product.names.title,
    price: product.prices.current,
    originalPrice: product.prices.regular > product.prices.current ? product.prices.regular : undefined,
    image: product.images.standard,
    productUrl: product.links.web,
    source: 'bestbuy',
    condition: 'new',
    customerRating: product.customerReviews?.averageScore,
    reviewCount: product.customerReviews?.count,
    shortDescription: product.descriptions?.short || undefined,
    freeShipping: undefined,
    availableOnline: true,
  });
}

export function normalizeTargetProduct(product: TargetProduct | TargetFeaturedDealsProduct, index?: number): UnifiedProduct {
  const title = product.item?.product_description?.title || 'Untitled';
  
  // Handle different price structures between TargetProduct and TargetFeaturedDealsProduct
  const price = product.price?.current_retail || 
    ('current_retail_min' in (product.price || {}) ? (product.price as any).current_retail_min : 0) || 0;
  const originalPrice = product.price?.reg_retail;
  let imageUrl = product.item?.enrichment?.images?.primary_image_url || '';
  
  // Fix protocol-relative URLs for Next.js Image component
  if (imageUrl.startsWith('//')) {
    imageUrl = `https:${imageUrl}`;
  }
  
  const rating = product.ratings_and_reviews?.statistics?.rating?.average;
  const reviewCount = product.ratings_and_reviews?.statistics?.rating?.count;
  
  // Handle different description structures
  const description = 'bullet_descriptions' in (product.item?.product_description || {})
    ? (product.item?.product_description as any).bullet_descriptions?.join(' ')
    : undefined;
  
  // Handle fulfillment (only exists on TargetProduct)
  const isAvailable = 'fulfillment' in product
    ? product.fulfillment?.shipping_options?.availability_status === 'IN_STOCK'
    : undefined;

  // Create unique ID using tcin and optional index to prevent duplicates
  const uniqueId = index !== undefined ? `target-${product.tcin}-${index}` : `target-${product.tcin}`;
  
  // Use buy_url from enrichment if available (from featured deals), otherwise construct it
  const buyUrl = 'buy_url' in (product.item?.enrichment || {})
    ? (product.item?.enrichment as any).buy_url
    : undefined;
  const productUrl = buyUrl || `https://www.target.com/p/-/A-${product.tcin}`;

  // Category lives under different keys for search vs. featured-deals payloads.
  const classification = product.item?.product_classification;
  const category =
    classification && 'product_type_name' in classification
      ? classification.product_type_name
      : classification && 'item_type' in classification
        ? classification.item_type?.name
        : undefined;

  return withProductAttributes({
    id: uniqueId,
    name: title,
    price: price,
    originalPrice: originalPrice && originalPrice > price ? originalPrice : undefined,
    image: imageUrl,
    productUrl: productUrl,
    source: 'target',
    brand: product.item && 'primary_brand' in product.item
      ? product.item.primary_brand?.name
      : undefined,
    category,
    condition: 'new',
    customerRating: rating,
    reviewCount: reviewCount,
    shortDescription: description,
    freeShipping: undefined, // Target doesn't provide this in the search API
    availableOnline: isAvailable,
  });
}

export function normalizeEbayProduct(product: EbayItemSummary): UnifiedProduct {
  const price = product.price ? parseFloat(product.price.value) : 0;
  const originalPrice = product.marketingPrice?.originalPrice 
    ? parseFloat(product.marketingPrice.originalPrice.value) 
    : undefined;
  
  // Use the best available image
  const imageUrl = product.image?.imageUrl || 
    product.thumbnailImages?.[0]?.imageUrl || 
    product.additionalImages?.[0]?.imageUrl || 
    '';
  
  // Note: eBay's feedback data is for the seller, not the product, so we exclude it
  
  // Build shipping info
  const shipping: ShippingInfo = {};
  const hasFreeShipping = product.shippingOptions?.some(option => 
    option.shippingCost?.value === '0' || option.shippingCost?.value === '0.0'
  );
  if (hasFreeShipping) {
    shipping.freeShipping = true;
  }
  
  // Get estimated delivery dates if available
  const shippingOption = product.shippingOptions?.[0];
  if (shippingOption?.minEstimatedDeliveryDate || shippingOption?.maxEstimatedDeliveryDate) {
    shipping.estimatedDates = {
      min: shippingOption.minEstimatedDeliveryDate,
      max: shippingOption.maxEstimatedDeliveryDate,
    };
  }

  const shippingCosts = (product.shippingOptions || [])
    .map(option => (option.shippingCost?.value !== undefined ? parseFloat(option.shippingCost.value) : NaN))
    .filter(n => !Number.isNaN(n));
  const shippingCost = hasFreeShipping
    ? 0
    : shippingCosts.length > 0
      ? Math.min(...shippingCosts)
      : undefined;

  const hasMarkdown = originalPrice !== undefined && originalPrice > price;

  return withProductAttributes({
    id: `ebay-${product.itemId}`,
    name: product.title,
    price: price,
    originalPrice: hasMarkdown ? originalPrice : undefined,
    // `marketingPrice` is eBay's own seller-discount block (original price plus
    // the discount eBay computed), so the markdown is declared by the merchant.
    sale: hasMarkdown
      ? {
          kind: 'on-sale',
          label: 'Seller discount',
          wasPrice: originalPrice,
          declaredBy: 'ebay',
          evidence: 'merchant-flag',
        }
      : undefined,
    image: imageUrl,
    productUrl: product.itemAffiliateWebUrl || product.itemWebUrl || `https://www.ebay.com/itm/${product.legacyItemId || product.itemId}`,
    source: 'ebay',
    category: product.categories?.length
      ? product.categories[product.categories.length - 1].categoryName
      : undefined,
    condition: normalizeCondition(product.condition),
    customerRating: undefined, // eBay only provides seller ratings, not product ratings
    reviewCount: undefined, // eBay only provides seller feedback, not product reviews
    shortDescription: product.shortDescription,
    freeShipping: hasFreeShipping,
    availableOnline: true, // eBay items are always available online
    shipping: Object.keys(shipping).length > 0 ? shipping : undefined,
    shippingCost,
  });
}

/**
 * Normalize a Buy Marketing `merchandised_product` catalog item into a card.
 * Marketing returns catalog products (EPID, title, image, lowest active
 * price, ratings) rather than a seller listing, so the card opens eBay's
 * catalog product page when an EPID is present and falls back to a title
 * search otherwise. A product with no published market price stays priceless
 * rather than rendering as free.
 */
export function normalizeEbayMerchandisedProduct(
  product: EbayMerchandisedProduct,
  categoryName?: string
): UnifiedProduct {
  const prices = (product.marketPriceDetails ?? [])
    .map((detail) => detail.estimatedStartPrice?.value)
    .map((value) => (value !== undefined ? parseFloat(value) : NaN))
    .filter((value) => Number.isFinite(value));
  const price = prices.length > 0 ? Math.min(...prices) : undefined;
  const rating = product.averageRating !== undefined ? parseFloat(product.averageRating) : NaN;
  const epid = product.epid?.trim();
  const title = product.title?.trim() ?? '';
  const key =
    epid ||
    title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') ||
    'unknown';

  return withProductAttributes({
    id: `ebay-product-${key}`,
    name: title,
    price,
    image: product.image?.imageUrl ?? '',
    productUrl: epid
      ? `https://www.ebay.com/p/${encodeURIComponent(epid)}`
      : `https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent(title)}`,
    source: 'ebay',
    category: categoryName,
    customerRating: Number.isFinite(rating) ? rating : undefined,
    reviewCount: product.reviewCount,
    availableOnline: true,
  });
}

/**
 * ── Etsy ───────────────────────────────────────────────────────────────
 *
 * Etsy publishes no condition field. The only honest signal is `when_made`:
 * Etsy defines vintage as 20+ years old, and the API enumerates eras
 * (`1990s`, `before_2007`, …) rather than a boolean. Eras map to `used`;
 * everything else (including handmade and made-to-order) is new.
 */
export function etsyListingCondition(listing: { when_made?: string }): ProductCondition {
  const era = listing.when_made;
  if (!era) return 'new';
  if (era === 'made_to_order') return 'new';
  // Decade values and `before_*` values are the vintage side of the enum.
  if (/s$/.test(era) || era.startsWith('before_')) return 'used';
  return 'new';
}

/** Etsy descriptions are shop-written HTML; strip markup for card display. */
export function etsyPlainText(html?: string): string | undefined {
  if (!html) return undefined;
  const text = html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > 0 ? text : undefined;
}

/** `amount / divisor`, or undefined when Etsy sent nothing usable. */
export function etsyMoneyToNumber(money?: { amount?: number; divisor?: number }): number | undefined {
  if (!money || typeof money.amount !== 'number' || typeof money.divisor !== 'number') return undefined;
  if (!Number.isFinite(money.amount) || !Number.isFinite(money.divisor) || money.divisor <= 0) return undefined;
  return money.amount / money.divisor;
}

export function normalizeEtsyProduct(listing: EtsyShopListingWithAssociations): UnifiedProduct {
  const images = [...(listing.images ?? [])].sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0));
  const image = images[0]?.url_570xN ?? images[0]?.url_fullxfull ?? '';
  const quantity = listing.quantity;

  return withProductAttributes({
    id: `etsy-${listing.listing_id}`,
    name: listing.title,
    price: etsyMoneyToNumber(listing.price),
    // Etsy has no list/MSRP price. Digital downloads and supplies run through
    // the same fields; the card only needs the listing to be complete.
    image,
    productUrl: listing.url,
    source: 'etsy',
    // Etsy has no brand field. The shop is the seller, not a brand, and using
    // it as one produced false brand vetoes elsewhere (see the Shopify adapter),
    // so the shop name travels on the provider candidate's `seller` only.
    category: undefined,
    condition: etsyListingCondition(listing),
    customerRating: undefined, // listing reviews are a separate endpoint, not search data
    reviewCount: undefined,
    shortDescription: etsyPlainText(listing.description),
    freeShipping: undefined, // shipping needs /listings/batch/shipping — not fetched
    availableOnline:
      (listing.state ? listing.state === 'active' : true) &&
      (quantity === undefined || quantity > 0),
  });
}

/**
 * ── Amazon ─────────────────────────────────────────────────────────────
 */

/**
 * The listing a shopper would actually get: the Buy Box winner when Amazon
 * names one, otherwise the cheapest offer it returned.
 *
 * `Listings[0]` is not a contract — Amazon orders the array by its own
 * relevance, so taking the head can show a used copy at a higher price than the
 * new one sitting behind it.
 */
export function amazonBestListing(item: AmazonItem): AmazonOfferListing | undefined {
  const listings = item.Offers?.Listings ?? [];
  if (listings.length === 0) return undefined;

  const buyBox = listings.find((listing) => listing.IsBuyBoxWinner === true);
  if (buyBox) return buyBox;

  const priced = listings.filter(
    (listing) => typeof listing.Price?.Amount === 'number' && Number.isFinite(listing.Price.Amount)
  );
  if (priced.length === 0) return listings[0];

  return priced.reduce((cheapest, listing) =>
    (listing.Price?.Amount as number) < (cheapest.Price?.Amount as number) ? listing : cheapest
  );
}

/**
 * PA-API's condition enum is New / Used / Refurbished / Collectible. The last
 * one has no slot in our facet and is never a new item, so it maps to `used`.
 */
export function amazonListingCondition(condition?: string): ProductCondition | undefined {
  switch (condition) {
    case 'New':
      return 'new';
    case 'Used':
    case 'Collectible':
      return 'used';
    case 'Refurbished':
      return 'refurbished';
    default:
      return undefined;
  }
}

/** Amazon's `SavingBasis` is the list price it publishes next to the offer. */
function amazonSaleSignal(
  listing: AmazonOfferListing | undefined,
  price: number | undefined
): SaleSignal | undefined {
  const basis = listing?.SavingBasis?.Amount;
  if (price === undefined || basis === undefined || !Number.isFinite(basis) || basis <= price) {
    return undefined;
  }
  return {
    kind: 'compare-at',
    label: 'List price',
    wasPrice: basis,
    declaredBy: 'amazon',
    evidence: 'merchant-compare-at',
  };
}

function amazonShipping(listing: AmazonOfferListing | undefined): {
  freeShipping?: boolean;
  shippingCost?: number;
} {
  if (!listing) return {};
  if (listing.DeliveryInfo?.IsFreeShippingEligible === true) {
    return { freeShipping: true, shippingCost: 0 };
  }
  const charge = listing.DeliveryInfo?.ShippingCharges?.[0]?.Amount;
  if (typeof charge === 'number' && Number.isFinite(charge)) {
    return { freeShipping: charge === 0, shippingCost: charge };
  }
  return {};
}

export function normalizeAmazonProduct(item: AmazonItem): UnifiedProduct {
  const listing = amazonBestListing(item);
  const price = listing?.Price?.Amount;
  const priceValue =
    typeof price === 'number' && Number.isFinite(price) && price > 0 ? price : undefined;

  const features = item.ItemInfo?.Features?.DisplayValues ?? [];
  const shipping = amazonShipping(listing);

  return withProductAttributes({
    id: `amazon-${item.ASIN}`,
    name: item.ItemInfo?.Title?.DisplayValue ?? item.ASIN,
    price: priceValue,
    originalPrice:
      listing?.SavingBasis?.Amount !== undefined &&
      priceValue !== undefined &&
      listing.SavingBasis.Amount > priceValue
        ? listing.SavingBasis.Amount
        : undefined,
    sale: amazonSaleSignal(listing, priceValue),
    image: item.Images?.Primary?.Large?.URL ?? item.Images?.Primary?.Medium?.URL ?? '',
    productUrl: item.DetailPageURL ?? `https://www.amazon.com/dp/${item.ASIN}`,
    source: 'amazon',
    brand:
      item.ItemInfo?.ByLineInfo?.Brand?.DisplayValue ??
      item.ItemInfo?.ByLineInfo?.Manufacturer?.DisplayValue,
    category: item.BrowseNodeInfo?.BrowseNodes?.[0]?.DisplayName,
    condition: amazonListingCondition(listing?.Condition),
    customerRating: item.CustomerReviews?.StarRating?.Value,
    reviewCount: item.CustomerReviews?.Count,
    shortDescription: features.length > 0 ? features.join(' • ') : undefined,
    freeShipping: shipping.freeShipping,
    shippingCost: shipping.shippingCost,
    // `Availability.Type` is 'Now' when the offer is buyable. Any other value is
    // not documented as "out of stock", so it stays unknown rather than false.
    availableOnline:
      listing?.Availability?.Type === undefined
        ? undefined
        : listing.Availability.Type === 'Now',
  });
}

export function normalizeLowesProduct(item: LowesItem): UnifiedProduct {
  const price =
    typeof item.price === 'number' && Number.isFinite(item.price) && item.price > 0 ? item.price : undefined;
  const wasPrice =
    item.wasPrice !== undefined && price !== undefined && item.wasPrice > price ? item.wasPrice : undefined;

  return withProductAttributes({
    id: `lowes-${item.omniItemId}`,
    name: item.title,
    price,
    // `wasPrice` is a comparison price the catalog publishes; Lowe's documents
    // no sale/clearance flag, so `originalPrice` travels and `sale` stays unset
    // — the same rule as Etsy. A markdown is only recorded when the merchant
    // says so (`SaleEvidence`).
    originalPrice: wasPrice,
    image: item.imageUrls[0] ?? '',
    // Lowe's payloads normally carry `pdp_url`; the fallback lives in one place
    // (`lowesProductUrl`) so the adapter and the normalizer cannot disagree.
    productUrl: lowesProductUrl(item),
    source: 'lowes',
    brand: item.brand,
    // The feed publishes a slash-delimited path; the leaf is the useful facet.
    category: item.categoryPath?.[item.categoryPath.length - 1],
    // The catalog response is not documented to carry condition, so none is
    // claimed rather than assuming 'new' for a retailer that also sells
    // open-box and outlet inventory.
    condition: undefined,
    customerRating: item.rating,
    reviewCount: item.reviewCount,
    // Descriptions arrive as shop-written HTML (same problem as Etsy), so the
    // mark-up stripper is shared.
    shortDescription: etsyPlainText(item.description),
    availableOnline: item.availability === 'unknown' ? undefined : item.availability === 'in_stock',
  });
}

export interface UnifiedSearchResponse {
  query: string;
  totalResults: number;
  items: UnifiedProduct[];
  sources: {
    walmart?: {
      count: number;
      error?: string;
    };
    bestbuy?: {
      count: number;
      error?: string;
    };
    target?: {
      count: number;
      error?: string;
    };
    ebay?: {
      count: number;
      error?: string;
    };
    shopify?: {
      count: number;
      error?: string;
    };
    etsy?: {
      count: number;
      error?: string;
    };
    amazon?: {
      count: number;
      error?: string;
    };
    lowes?: {
      count: number;
      error?: string;
    };
  };
}

/** Per-retailer search outcome, surfaced in the UI so silent degradation is visible. */
export interface ProviderStatus {
  providerId: RetailerSource;
  count: number;
  /** Set when the provider request failed outright. */
  error?: string;
  /**
   * Set when the retailer could not be searched at all (edge bot block, missing
   * credentials, or a browser-only retailer with no extension). Kept separate
   * from `error` and from `count: 0` so "unreachable" is never rendered as
   * "this retailer has nothing".
   */
  unavailable?: ProviderUnavailability;
}

/** Why a retailer produced no candidates for a request. */
export type ProviderUnavailabilityKind =
  /** The retailer's edge returns a bot challenge / 403 to non-browser clients. */
  | 'blocked_by_edge'
  /** Required credentials or session state are missing. */
  | 'missing_credentials'
  /** The request never completed (DNS, TLS, timeout, abort). */
  | 'network_error'
  /** Only collectable in the user's browser, and the extension returned nothing. */
  | 'browser_required'
  /**
   * The retailer is served from a locally built index that is missing,
   * unreadable, or too large for the in-memory query layer. Distinct from an
   * empty result set: nothing was learned about the retailer's catalog.
   */
  | 'index_unavailable';

export interface ProviderUnavailability {
  kind: ProviderUnavailabilityKind;
  /** Human-readable and safe to show in the UI (no credentials, no stack traces). */
  detail: string;
}
