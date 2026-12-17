import {
  EbayDealItemSearchResponse,
  EbaySearchParams,
  EbaySearchResponse,
  EbayOAuthResponse,
} from '@/types/ebay';

/** A non-2xx response from any eBay API, with the status kept for routing. */
export class EbayApiError extends Error {
  readonly status: number;
  readonly body: string;

  constructor(status: number, statusText: string, body: string) {
    super(`eBay API error: ${status} ${statusText} - ${body}`);
    this.name = 'EbayApiError';
    this.status = status;
    this.body = body;
  }
}

export class EbayAPI {
  private clientId: string;
  private clientSecret: string;
  private accessToken: string | null = null;
  private tokenExpiry: number = 0;
  private isSandbox: boolean;
  private apiBase: string;
  private dealsBase: string;
  private oauthBase: string;
  /** Cleared when eBay rejects `buy.deal` for this keyset, so we stop asking. */
  private dealsScopeAvailable = true;

  constructor(clientId: string, clientSecret: string) {
    this.clientId = clientId;
    this.clientSecret = clientSecret;

    // Allow explicit override; otherwise try to detect sandbox credentials
    // (eBay sandbox keys often, but not always, contain 'SBX' or 'SANDBOX').
    const envSandbox = process.env.EBAY_SANDBOX?.toLowerCase();
    this.isSandbox = envSandbox === 'true' || envSandbox === '1' ||
                     clientId.includes('SBX') || clientId.includes('SANDBOX') ||
                     clientSecret.includes('SBX') || clientSecret.includes('SANDBOX');

    // Use appropriate endpoints
    if (this.isSandbox) {
      this.apiBase = 'https://api.sandbox.ebay.com/buy/browse/v1';
      this.dealsBase = 'https://api.sandbox.ebay.com/buy/deal/v1';
      this.oauthBase = 'https://api.sandbox.ebay.com/identity/v1/oauth2/token';
    } else {
      this.apiBase = 'https://api.ebay.com/buy/browse/v1';
      this.dealsBase = 'https://api.ebay.com/buy/deal/v1';
      this.oauthBase = 'https://api.ebay.com/identity/v1/oauth2/token';
    }
  }

  /**
   * eBay's dedicated Buy Deals feed (`/buy/deal/v1/deal_item`).
   *
   * This is the merchant-endorsed deal list: every returned item is one eBay
   * chose to promote, with `dealStartDate`/`dealEndDate` and its own
   * `marketingPrice` block. It needs the app to be approved for the Deals API —
   * an unapproved app gets HTTP 403 (`errorId 1100`, "Insufficient
   * permissions"). Callers should treat that status as "fall back", not
   * "retry", and surface it as a warning so the degraded feed is visible.
   */
  async getDealItems(params: {
    limit?: number;
    offset?: number;
    categoryIds?: string;
    deliveryCountry?: string;
  } = {}): Promise<EbayDealItemSearchResponse> {
    // Once eBay has refused `buy.deal` at the token endpoint the deal call can
    // only ever return 403, so fail with the same shape without spending a
    // round trip on it. Measured 2026-12-08: this keyset gets `invalid_scope`
    // for buy.deal and 403/errorId 1100 from /deal_item.
    if (!this.dealsScopeAvailable) {
      throw new EbayApiError(
        403,
        'Insufficient permissions',
        'buy.deal scope was not granted to this keyset (invalid_scope at the token endpoint)'
      );
    }

    const token = await this.getAccessToken();
    const searchParams = new URLSearchParams();
    if (params.limit !== undefined) searchParams.set('limit', String(params.limit));
    if (params.offset !== undefined) searchParams.set('offset', String(params.offset));
    if (params.categoryIds) searchParams.set('category_ids', params.categoryIds);
    if (params.deliveryCountry) searchParams.set('delivery_country', params.deliveryCountry);

    const query = searchParams.toString();
    const url = `${this.dealsBase}/deal_item${query ? `?${query}` : ''}`;

    const response = await fetch(url, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Accept': 'application/json',
        'X-EBAY-C-MARKETPLACE-ID': 'EBAY_US',
      },
      cache: 'no-store',
    });

    if (!response.ok) {
      throw new EbayApiError(response.status, response.statusText, await response.text());
    }

    return response.json();
  }

  /**
   * Get OAuth access token using client credentials grant flow
   */
  private async getAccessToken(): Promise<string> {
    // Return cached token if still valid
    if (this.accessToken && Date.now() < this.tokenExpiry) {
      return this.accessToken;
    }

    // RFC 6749 §2.3.1: URL-encode the client id/secret before base64 encoding
    // so special characters don't corrupt the Basic auth value.
    const credentials = Buffer.from(
      `${encodeURIComponent(this.clientId)}:${encodeURIComponent(this.clientSecret)}`
    ).toString('base64');

    const base = this.isSandbox
      ? 'https://api.sandbox.ebay.com/oauth/api_scope'
      : 'https://api.ebay.com/oauth/api_scope';

    // Buy Deals needs `buy.deal` on the token; Browse works with the base
    // scope. Request both, and fall back to the base scope when eBay rejects
    // the combined request (`invalid_scope`) — e.g. an application whose
    // keyset is not yet approved for the Deals API. Falling back keeps Browse
    // working instead of breaking every eBay call.
    const dealScope = `${base}/buy.deal`;
    const candidates = this.dealsScopeAvailable ? [`${dealScope} ${base}`, base] : [base];
    let lastError = '';

    for (const [index, scope] of candidates.entries()) {
      const response = await fetch(this.oauthBase, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Authorization': `Basic ${credentials}`,
        },
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          scope,
        }),
      });

      if (!response.ok) {
        const body = await response.text();
        // `invalid_scope` means the keyset is not approved for the Deals API;
        // remembering that skips the doomed request on every token refresh.
        if (index === 0 && body.includes('invalid_scope')) this.dealsScopeAvailable = false;
        lastError = `eBay OAuth error: ${response.status} ${response.statusText} - ${body}`;
        continue;
      }

      const data: EbayOAuthResponse = await response.json();
      this.accessToken = data.access_token;
      // Set expiry to 5 minutes before actual expiry for safety
      this.tokenExpiry = Date.now() + (data.expires_in - 300) * 1000;
      return this.accessToken;
    }

    throw new Error(lastError);
  }

  /**
   * Search for products on eBay
   */
  async searchProducts(params: EbaySearchParams): Promise<EbaySearchResponse> {
    const token = await this.getAccessToken();

    const searchParams = new URLSearchParams();
    
    if (params.q) searchParams.append('q', params.q);
    if (params.category_ids) searchParams.append('category_ids', params.category_ids);
    if (params.gtin) searchParams.append('gtin', params.gtin);
    if (params.limit) searchParams.append('limit', params.limit.toString());
    if (params.offset) searchParams.append('offset', params.offset.toString());
    if (params.sort) searchParams.append('sort', params.sort);
    if (params.filter) searchParams.append('filter', params.filter);
    if (params.fieldgroups) searchParams.append('fieldgroups', params.fieldgroups);
    if (params.aspect_filter) searchParams.append('aspect_filter', params.aspect_filter);
    if (params.epid) searchParams.append('epid', params.epid);
    if (params.auto_correct) searchParams.append('auto_correct', params.auto_correct);

    const url = `${this.apiBase}/item_summary/search?${searchParams.toString()}`;

    const response = await fetch(url, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Accept': 'application/json',
        'X-EBAY-C-MARKETPLACE-ID': 'EBAY_US',
        'X-EBAY-C-ENDUSERCTX': 'affiliateCampaignId=<ePNCampaignId>,affiliateReferenceId=<referenceId>',
      },
      cache: 'no-store',
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`eBay API error: ${response.status} ${response.statusText} - ${errorText}`);
    }

    return response.json();
  }

  /**
   * Get trending/popular items from eBay
   * eBay doesn't have a dedicated trending endpoint, so we'll search for popular items
   */
  async getTrendingProducts(categoryId?: string): Promise<EbaySearchResponse> {
    const token = await this.getAccessToken();

    // Search for items with high popularity and recent listings
    // Use category_ids for Electronics (popular trending category) if not specified
    const searchParams = new URLSearchParams({
      limit: '25',
      sort: 'newlyListed',
      filter: 'buyingOptions:{FIXED_PRICE},conditions:{NEW}',
    });

    // Add category filter if provided
    if (categoryId) {
      searchParams.append('category_ids', categoryId);
    } else {
      // Default to Electronics category
      searchParams.append('category_ids', '293');
    }

    const url = `${this.apiBase}/item_summary/search?${searchParams.toString()}`;

    const response = await fetch(url, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Accept': 'application/json',
        'X-EBAY-C-MARKETPLACE-ID': 'EBAY_US',
      },
      cache: 'no-store',
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`eBay trending API error: ${response.status} ${response.statusText} - ${errorText}`);
    }

    return response.json();
  }

  /**
   * Category-scoped ranked listings for the home category carousels.
   *
   * eBay's Buy Marketing API publishes `most_watched_items` and
   * `merchandised_product`, but both require approval for the Buy Marketing
   * API and take a *leaf* category id. Measured 2026-12-16: this keyset gets
   * `invalid_scope` at the token endpoint and HTTP 403/errorId 1100 from both
   * paths, while our app categories are department ids (293, 11700, 888,
   * 220), not leaves. Browse `item_summary/search` with `category_ids` and no
   * `sort` returns eBay's default Best Match ordering for that department and
   * works with the base scope. Keeping `sort` omitted is deliberate: any
   * explicit sort replaces Best Match with price/recency.
   */
  async getCategoryPopularProducts(
    categoryId: string,
    limit: number = 60
  ): Promise<EbaySearchResponse> {
    const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 200);
    return this.searchProducts({
      category_ids: categoryId,
      limit: safeLimit,
      fieldgroups: 'EXTENDED',
    });
  }

  /**
   * Get best-selling/merchandised products from eBay by category
   * Note: eBay Browse API doesn't have a direct "best selling" endpoint.
   * This approximates popular items by using newlyListed sort with category filters.
   * For production use, consider the eBay Marketing API's getMerchandisedProducts method.
   */
  async getBestSellingProducts(categoryId?: string, limit: number = 25): Promise<EbaySearchResponse> {
    const token = await this.getAccessToken();

    // eBay Browse API doesn't have a direct "best selling" endpoint
    // Use newlyListed to get recently added popular items
    const searchParams = new URLSearchParams({
      limit: limit.toString(),
      sort: 'newlyListed',
      filter: 'buyingOptions:{FIXED_PRICE},conditions:{NEW}',
    });

    // Add category filter if provided
    if (categoryId) {
      searchParams.append('category_ids', categoryId);
    }

    const url = `${this.apiBase}/item_summary/search?${searchParams.toString()}`;

    const response = await fetch(url, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Accept': 'application/json',
        'X-EBAY-C-MARKETPLACE-ID': 'EBAY_US',
      },
      cache: 'no-store',
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`eBay best-selling API error: ${response.status} ${response.statusText} - ${errorText}`);
    }

    return response.json();
  }
}

export const ebayAPI = new EbayAPI(
  process.env.EBAY_CLIENT_ID || '',
  process.env.EBAY_CLIENT_SECRET || ''
);
