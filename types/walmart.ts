export interface WalmartProduct {
  /** Merchant-declared brand name, e.g. "Sony", "onn". */
  brandName?: string;
  itemId: number;
  parentItemId: number;
  name: string;
  msrp: number;
  salePrice: number;
  upc: string;
  categoryPath: string;
  shortDescription?: string;
  longDescription?: string;
  thumbnailImage: string;
  mediumImage?: string;
  largeImage?: string;
  productTrackingUrl: string;
  standardShipRate?: number;
  marketplace?: boolean;
  modelNumber?: string;
  /** Free-form spec map. The affiliate doc says only "Various attributes for
   * the item"; live responses are `Record<string, string>` or `{name,value}[]`. */
  attributes?: Record<string, unknown> | Array<{ name?: string; value?: unknown }> | null;
  /** Flat structured properties the affiliate API returns alongside `attributes`. */
  color?: string;
  size?: string;
  gender?: string;
  age?: string;
  productUrl: string;
  customerRating?: string;
  numReviews?: number;
  customerRatingImage?: string;
  categoryNode?: string;
  bundle?: boolean;
  stock?: string;
  addToCartUrl?: string;
  affiliateAddToCartUrl?: string;
  freeShippingOver35Dollars?: boolean;
  offerType?: string;
  isTwoDayShippingEligible?: boolean;
  availableOnline?: boolean;
  twoThreeDayShippingRate?: number;
  /** Merchant's own struck-through "was" price. Only on item detail responses. */
  strikeThroughPrice?: number;
  // Walmart's markdown declarations. `extraSavings`/`annualEvent` are catalog-
  // wide seasonal programs (93%/78% of live results), not per-item promotions.
  clearance?: boolean;
  flashDeal?: boolean;
  limitedTimeDeal?: boolean;
  isDailyDeal?: boolean;
  preOrder?: boolean;
  /** Catalog-wide seasonal pricing flags (93%/78% of live results). Not sale signals. */
  extraSavings?: boolean;
  annualEvent?: boolean;
  conditionName?: string;
  sellerInfo?: string;
}

export interface WalmartSearchResponse {
  query: string;
  sort: string;
  responseGroup: string;
  totalResults: number;
  start: number;
  numItems: number;
  items: WalmartProduct[];
}

export interface WalmartSearchParams {
  query: string;
  sort?: 'relevance' | 'price' | 'title' | 'bestseller' | 'customerRating' | 'new';
  order?: 'ascending' | 'descending';
  start?: number;
  numItems?: number;
  categoryId?: string;
  format?: 'json' | 'xml';
}

export interface WalmartTrendingResponse {
  items: WalmartProduct[];
}

/** `/items/{itemId}` returns the item object at the top level. */
export type WalmartItemResponse = WalmartProduct;
