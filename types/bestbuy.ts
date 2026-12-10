export interface BestBuyProduct {
  sku: number;
  name: string;
  type: string;
  regularPrice: number;
  salePrice: number;
  onSale: boolean;
  /** Percentage off the regular price, as a string (e.g. "23.45"). */
  percentSavings?: string;
  url: string;
  addToCartUrl?: string;
  image?: string;
  thumbnailImage?: string;
  mediumImage?: string;
  largeFrontImage?: string;
  customerReviewAverage?: number;
  customerReviewCount?: number;
  shortDescription?: string;
  longDescription?: string;
  manufacturer?: string;
  modelNumber?: string;
  upc?: string;
  /** Technical detail table (`show=details`): name/value pairs. */
  details?: Array<{ name?: string; value?: string }>;
  /** Marketing feature bullets (`show=features`). */
  features?: Array<{ feature?: string }>;
  color?: string;
  height?: string;
  width?: string;
  depth?: string;
  weight?: string;
  warrantyLabor?: string;
  warrantyParts?: string;
  includedItemList?: Array<{ includedItem?: string }>;
  categoryPath?: Array<{
    id: string;
    name: string;
  }>;
  freeShipping?: boolean;
  inStoreAvailability?: boolean;
  onlineAvailability?: boolean;
  shippingCost?: number;
  shippingLevelsOfService?: Array<{
    serviceLevelId: number;
    serviceLevelName: string;
    unitShippingPrice: number;
  }>;
}

export interface BestBuySearchResponse {
  from: number;
  to: number;
  currentPage: number;
  total: number;
  totalPages: number;
  queryTime: string;
  totalTime: string;
  partial: boolean;
  canonicalUrl: string;
  products: BestBuyProduct[];
}

export interface BestBuySearchParams {
  query: string;
  pageSize?: number;
  page?: number;
  sort?: string;
  show?: string;
  /**
   * Scope the search to one catalogue category. Without it Best Buy orders the
   * whole bag-of-words match by its own global ranking, which ignores the
   * phrase — see `search/providers/bestbuy-category.ts`.
   */
  categoryId?: string;
  /**
   * Resolve and probe catalogue categories automatically (default `true`).
   * Set to `false` to take Best Buy's raw, phrase-blind ordering as-is.
   */
  categoryScope?: boolean;
}

export interface BestBuyCategoryResponse {
  total: number;
  categories?: Array<{
    id: string;
    name: string;
    path?: Array<{ id: string; name: string }>;
  }>;
}

export interface BestBuyTrendingProduct {
  sku: number | string;
  names: {
    title: string;
  };
  prices: {
    regular: number;
    current: number;
  };
  images: {
    standard: string;
  };
  links: {
    web: string;
    addToCart?: string;
  };
  customerReviews?: {
    averageScore?: number;
    count?: number;
  };
  descriptions?: {
    short?: string | null;
  };
  /**
   * Best Buy's own position in the recommendation list (1 = most popular).
   * Ranks are a slice of a longer internal list, so only the relative order
   * is meaningful — never treat `rank` as a count of entries returned.
   */
  rank?: number;
}

/**
 * Response shape shared by Best Buy's two recommendation endpoints,
 * `/v1/products/trendingViewed` and `/v1/products/mostViewed`. They publish
 * the same `results` shape (no `categoryPath`, no `show` support), which is
 * why the category has to come from the request, not the item.
 */
export interface BestBuyTrendingResponse {
  metadata?: {
    resultSet?: {
      count: number;
    };
  };
  results: BestBuyTrendingProduct[];
}

export type BestBuyRecommendationEndpoint = 'trendingViewed' | 'mostViewed';

export type BestBuyRecommendationResponse = BestBuyTrendingResponse;
