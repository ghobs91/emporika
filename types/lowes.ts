// ── Lowe's Product Catalog API types ────────────────────────────────────
//
// Source: https://developer.lowes.com/portal/business-components/Product%20Catalog/
//
// What Lowe's publishes publicly — and therefore what is fixed here:
//
//   • Host       https://apis-b2b.lowes.com/lowesx-marketplace-gateway/api/v1
//   • Auth       `Authorization: Bearer <access_token>` +
//                `X-Partner-Id: <client_id>`
//   • Endpoints  GET  /search/items?searchTerms=…
//                POST /items               (batch by omniItemId / itemNumber)
//                POST /products/details     (single omniItemId)
//   • Money      decimal USD, **dollars not cents** (`"selling_price": 8.98`),
//                and `stock` is an integer unit count, not a boolean.
//   • Identity   `omniItemId` is the item key; `itemNumber` is the older,
//                coarser one (one itemNumber can resolve to several
//                omniItemIds, and Lowe's caps that expansion at 25).
//
// Verified against the live gateway (2026-12-08, real request): the host and
// `/search/items` path resolve, TLS completes, and an unauthenticated or
// invalid token is answered `401 {"error":"invalid_token",
// "error_description":"JWT token invalid"}`. The partner token is a JWT — a
// token-shaped string is rejected with `No mandatory 'iss' in claims`, so the
// token Lowe's issues is issued by them, not composed by the partner.
//
// What is NOT public: the JSON response body. Every sample in Lowe's docs is a
// comment placeholder (`{ "// Related item List Details" }`), and the endpoint
// documentation sits behind the partner login we are still waiting on. So the
// raw payload is typed as `unknown` and read through `lib/lowes.ts`, which
// resolves the documented field names plus the aliases Lowe's uses elsewhere
// (the SFTP feeds above share this vocabulary). When partner access arrives,
// the *only* place that needs the real shape is that reader.

/**
 * Documented error envelope.
 *
 * The gateway actually answers `{ "error": "invalid_token",
 * "error_description": "JWT token invalid" }` for a rejected token, while the
 * partner docs show `{ code, message }`. Both are read: the message is the only
 * part a human can act on.
 */
export interface LowesErrorBody {
  /** Documented shape on the gateway's own failures (e.g. `AUTHENTICATION_ERROR`). */
  code?: string;
  message?: string;
  /** Observed shape on auth failures. */
  error?: string;
  error_description?: string;
  success?: boolean;
}

/**
 * One product as the client hands it to the rest of the app.
 *
 * This is deliberately *flattened and alias-resolved* rather than a mirror of
 * the wire format: the adapter and normalizer should not have to know that a
 * price might live at `price.sellingPrice` or at `pricing.currentPrice`. Absent
 * fields stay absent — nothing here is defaulted to a plausible-looking value.
 */
export interface LowesItem {
  /** Lowe's item key (`omniItemId`). Empty only when the payload named none. */
  omniItemId: string;
  /** Legacy item number, when the payload carries one. */
  itemNumber?: string;
  title: string;
  description?: string;
  brand?: string;
  modelNumber?: string;
  /** Manufacturer identifiers, when present — used for cross-retailer joins. */
  gtin?: string[];
  imageUrls: string[];
  /** Product detail page on lowes.com. */
  productUrl?: string;
  /** Selling price in **dollars**. */
  price?: number;
  /** Comparison ("was") price in dollars, only when it exceeds `price`. */
  wasPrice?: number;
  availability: 'in_stock' | 'out_of_stock' | 'unknown';
  /** Unit count when the payload reports one; `0` on its own is not "sold out". */
  quantity?: number;
  categoryPath?: string[];
  rating?: number;
  reviewCount?: number;
  /**
   * Fields the reader actually found in the payload, so the adapter can report
   * `rawFieldAvailability` honestly instead of assuming the shape was right.
   */
  found: {
    price: boolean;
    image: boolean;
    url: boolean;
    brand: boolean;
    rating: boolean;
    reviews: boolean;
    description: boolean;
    availability: boolean;
    category: boolean;
  };
}

/** Result of one `/search/items` call. */
export interface LowesSearchPage {
  items: LowesItem[];
  /** Total matches Lowe's reports, when it reports one. */
  totalCount?: number;
  /**
   * Structural surprises worth surfacing as a warning — an unrecognised
   * envelope, or items we could not read a title out of. These mean "the wire
   * format moved", not "Lowe's has nothing", so they are never silent.
   */
  warnings: string[];
}
