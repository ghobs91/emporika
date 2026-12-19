// eBay Browse API types based on the official documentation
// https://developer.ebay.com/api-docs/buy/browse/resources/item_summary/methods/search

export interface EbayImage {
  imageUrl: string;
  height?: number;
  width?: number;
}

export interface EbayConvertedAmount {
  value: string;
  currency: string;
  convertedFromValue?: string;
  convertedFromCurrency?: string;
}

export interface EbaySeller {
  username: string;
  feedbackPercentage?: string;
  feedbackScore?: number;
  sellerAccountType?: string;
}

export interface EbayShippingOption {
  shippingCostType?: string;
  shippingCost?: EbayConvertedAmount;
  minEstimatedDeliveryDate?: string;
  maxEstimatedDeliveryDate?: string;
  guaranteedDelivery?: boolean;
}

export interface EbayItemLocation {
  postalCode?: string;
  country?: string;
  city?: string;
  stateOrProvince?: string;
}

export interface EbayMarketingPrice {
  originalPrice?: EbayConvertedAmount;
  discountPercentage?: string;
  discountAmount?: EbayConvertedAmount;
}

export interface EbayCategory {
  categoryId: string;
  categoryName: string;
}

export interface EbayLocalizedAspect {
  /** `item_summary/search` shape. */
  localizedName?: string;
  localizedValues?: string[];
  /** `get_items_by_item_group` returns `{ name, value }` aspects instead. */
  name?: string;
  value?: string;
}

export interface EbayAvailability {
  deliveryOptions?: string[];
  availabilityThresholdType?: string;
  availabilityThreshold?: number;
  estimatedAvailabilityStatus?: 'IN_STOCK' | 'OUT_OF_STOCK' | 'LIMITED_STOCK' | string;
  estimatedAvailableQuantity?: number;
  estimatedSoldQuantity?: number;
  estimatedRemainingQuantity?: number;
}

export interface EbayItemSummary {
  itemId: string;
  title: string;
  image?: EbayImage;
  price?: EbayConvertedAmount;
  itemHref?: string;
  itemWebUrl?: string;
  itemAffiliateWebUrl?: string;
  seller?: EbaySeller;
  condition?: string;
  conditionId?: string;
  thumbnailImages?: EbayImage[];
  shippingOptions?: EbayShippingOption[];
  buyingOptions?: string[];
  itemLocation?: EbayItemLocation;
  categories?: EbayCategory[];
  shortDescription?: string;
  /** Primary item aspect set by the seller — the same value the doc calls
   * "the name brand of the item". */
  brand?: string;
  /** The complete aspect list (`{localizedName, localizedValues}`). */
  localizedAspects?: EbayLocalizedAspect[];
  marketingPrice?: EbayMarketingPrice;
  currentBidPrice?: EbayConvertedAmount;
  additionalImages?: EbayImage[];
  availableCoupons?: boolean;
  legacyItemId?: string;
  /** Present when the listing belongs to a variation group. */
  itemGroupHref?: string;
  itemGroupType?: string;
  availability?: EbayAvailability[];
}

export interface EbayItemGroupResponse {
  items?: EbayItemSummary[];
  warnings?: Array<{
    category: string;
    domain: string;
    errorId: number;
    message: string;
  }>;
}

export interface EbaySearchResponse {
  href: string;
  total: number;
  next?: string;
  prev?: string;
  limit: number;
  offset: number;
  itemSummaries?: EbayItemSummary[];
  warnings?: Array<{
    category: string;
    domain: string;
    errorId: number;
    message: string;
  }>;
}

export interface EbaySearchParams {
  q?: string;
  category_ids?: string;
  gtin?: string;
  limit?: number;
  offset?: number;
  sort?: 'price' | '-price' | 'distance' | 'newlyListed';
  filter?: string;
  fieldgroups?: string;
  aspect_filter?: string;
  epid?: string;
  auto_correct?: 'KEYWORD';
}

export interface EbayOAuthResponse {
  access_token: string;
  expires_in: number;
  token_type: string;
}

// ── Buy Marketing API ──────────────────────────────────────────────────
// https://developer.ebay.com/api-docs/buy/marketing/resources/merchandised_product/methods/getMerchandisedProducts

export type EbayMarketingMetricName = 'BEST_SELLING';

export interface EbayMarketPriceDetail {
  conditionGroup?: string;
  conditionIds?: string[];
  /** The lowest priced active item for this product on eBay. */
  estimatedStartPrice?: EbayConvertedAmount;
}

export interface EbayMerchandisedProduct {
  averageRating?: string;
  /** Catalog product identifier; feed this back into Browse search via `epid`. */
  epid?: string;
  image?: EbayImage;
  marketPriceDetails?: EbayMarketPriceDetail[];
  ratingCount?: number;
  reviewCount?: number;
  title?: string;
}

export interface EbayMerchandisedProductResponse {
  merchandisedProducts?: EbayMerchandisedProduct[];
  warnings?: Array<{
    category: string;
    domain: string;
    errorId: number;
    message: string;
  }>;
}

// ── Buy Deals API ──────────────────────────────────────────────────────
// https://developer.ebay.com/api-docs/buy/deal/resources/deal_item/methods/getDealItems
// Shapes mirror the published OAS (buy_deal_v1_oas3).

export interface EbayDealItem {
  title: string;
  /** Monetary amount, string-valued as eBay publishes it. */
  price?: EbayConvertedAmount;
  /** The seller's original price plus the discount eBay computed from it. */
  marketingPrice?: EbayMarketingPrice;
  image?: EbayImage;
  additionalImages?: EbayImage[];
  /** Present for single-SKU deal items. */
  itemId?: string;
  /** Parent item ID, present for multi-SKU (variation) deal items. */
  itemGroupId?: string;
  itemGroupType?: string;
  legacyItemId?: string;
  itemWebUrl?: string;
  itemAffiliateWebUrl?: string;
  dealWebUrl?: string;
  dealAffiliateWebUrl?: string;
  categoryId?: string;
  categoryAncestorIds?: string[];
  commissionable?: boolean;
  /** ISO timestamp after which the deal ends. */
  dealEndDate?: string;
  dealStartDate?: string;
  energyEfficiencyClass?: string;
  qualifiedPrograms?: string[];
  shippingOptions?: EbayShippingOption[];
  unitPrice?: EbayConvertedAmount;
  unitPricingMeasure?: string;
}

export interface EbayDealItemSearchResponse {
  href?: string;
  total?: number;
  limit?: number;
  offset?: number;
  next?: string;
  prev?: string;
  dealItems?: EbayDealItem[];
  warnings?: Array<{
    category: string;
    domain: string;
    errorId: number;
    message: string;
  }>;
}
