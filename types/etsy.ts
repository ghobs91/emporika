// ── Etsy Open API v3 types ──────────────────────────────────────────────
//
// Field names and shapes are taken from Etsy's published OpenAPI document
// (https://www.etsy.com/openapi/generated/oas/3.0.0.json), not guessed:
// money is `{ amount, divisor, currency_code }` — the price is amount/divisor —
// and only the *batch* endpoint can attach images or shop data, because
// `findAllListingsActive` has no `includes` parameter.

/** Etsy money. The displayed price is `amount / divisor`. */
export interface EtsyMoney {
  amount: number;
  divisor: number;
  currency_code: string;
}

/** `ShopListing` — what `findAllListingsActive` returns. */
export interface EtsyShopListing {
  listing_id: number;
  user_id?: number;
  shop_id?: number;
  title: string;
  description?: string;
  /** 'active' | 'inactive' | ... — only active listings are ever returned by search. */
  state?: string;
  /** Units available. Etsy never exposes 0 here; sold-out listings go inactive instead. */
  quantity?: number;
  /** Full URL to the listing page on etsy.com. */
  url: string;
  /** Minimum possible price when the listing has variations. */
  price?: EtsyMoney;
  /** Only present when the request passed a `currency` parameter. */
  converted_price?: EtsyMoney;
  taxonomy_id?: number;
  tags?: string[];
  materials?: string[];
  who_made?: 'i_did' | 'someone_else' | 'collective';
  /** Era the maker made the item in; the `*s`/`before_*` values mark vintage. */
  when_made?: string;
  is_supply?: boolean;
  is_customizable?: boolean;
  has_variations?: boolean;
  num_favorers?: number;
  listing_type?: 'physical' | 'download' | 'both';
}

/** `ListingImage` — attached by `includes=Images`. */
export interface EtsyListingImage {
  listing_id: number;
  listing_image_id: number;
  rank?: number;
  url_75x75?: string;
  url_170x135?: string;
  url_570xN?: string;
  url_fullxfull?: string;
  alt_text?: string | null;
}

/** `Shop` — attached by `includes=Shop`. */
export interface EtsyShop {
  shop_id?: number;
  shop_name?: string;
  title?: string;
  url?: string;
  icon_url_fullxfull?: string;
}

/** `ShopListingWithAssociations` — what `/listings/batch` returns. */
export interface EtsyShopListingWithAssociations extends EtsyShopListing {
  images?: EtsyListingImage[];
  shop?: EtsyShop | null;
}

/** `ShopListings` — paged envelope for both endpoints. */
export interface EtsyListingsResponse<T> {
  count: number;
  results: T[];
}

export type EtsyActiveListingsResponse = EtsyListingsResponse<EtsyShopListing>;
export type EtsyBatchListingsResponse = EtsyListingsResponse<EtsyShopListingWithAssociations>;

/** `ErrorSchema` — Etsy answers failures with `{ error }`. */
export interface EtsyErrorResponse {
  error: string;
}
