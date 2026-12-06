// ── Amazon Product Advertising API 5.0 client (server-only) ──────────────
//
// PA-API is not a key-in-a-header API: every request is an AWS SigV4 signed
// POST. This module implements the signer with `node:crypto` (no SDK
// dependency) against the same canonical-request recipe Amazon's own
// `paapi5-nodejs-sdk` uses:
//
//   headers  content-encoding: amz-1.0
//            content-type: application/json; charset=utf-8
//            host: <marketplace host>
//            x-amz-date: <yyyymmddThhmmssZ>
//            x-amz-target: com.amazon.paapi5.v1.ProductAdvertisingAPIv1.SearchItems
//   service  ProductAdvertisingAPI
//   region   us-east-1 (per host; see the host/region table in Amazon's docs)
//
// Two properties matter and are easy to get wrong:
//   • the payload hash must be of the *exact* body string that is sent, so the
//     body is serialized once and that same string is hashed and posted;
//   • the signed `host` header must match the Host header on the wire. We sign
//     `host` but let fetch derive it from the URL — same value, and browsers /
//     undici treat `Host` as a forbidden header anyway.
//
// Credentials are the Associate account's AWS keys plus the partner tag. They
// are read server-side only and never reach the browser bundle.

import { createHash, createHmac } from 'node:crypto';
import type {
  AmazonItem,
  AmazonSearchItemsRequest,
  AmazonSearchItemsResponse,
} from '@/types/amazon';

const DEFAULT_HOST = 'webservices.amazon.com';
const DEFAULT_REGION = 'us-east-1';
const DEFAULT_MARKETPLACE = 'www.amazon.com';

const SERVICE = 'ProductAdvertisingAPI';
const SEARCH_PATH = '/paapi5/searchitems';
const TARGET_PREFIX = 'com.amazon.paapi5.v1.ProductAdvertisingAPIv1.';

/** PA-API caps `ItemCount` at 10 per request — pages are the only way past it. */
export const MAX_ITEM_COUNT = 10;

const REQUEST_TIMEOUT_MS = 5_000;

/** Everything the caller asked for, minus fields this app never reads. */
export const DEFAULT_RESOURCES = [
  'ItemInfo.Title',
  'ItemInfo.ByLineInfo',
  'ItemInfo.ExternalIds',
  'ItemInfo.ManufactureInfo',
  'ItemInfo.Features',
  'ItemInfo.Classifications',
  'Images.Primary.Large',
  'Offers.Listings.Price',
  'Offers.Listings.Condition',
  'Offers.Listings.SavingBasis',
  'Offers.Listings.Availability.Type',
  'Offers.Listings.DeliveryInfo.IsFreeShippingEligible',
  'Offers.Listings.DeliveryInfo.ShippingCharges',
  'Offers.Listings.MerchantInfo',
  'Offers.Summaries.LowestPrice',
  'BrowseNodeInfo.BrowseNodes',
  'CustomerReviews.Count',
  'CustomerReviews.StarRating',
];

export class AmazonApiError extends Error {
  readonly status?: number;
  /** PA-API error code, e.g. `TooManyRequests`, `AssociateNotEligible`. */
  readonly code?: string;

  constructor(message: string, status?: number, code?: string) {
    super(message);
    this.name = 'AmazonApiError';
    this.status = status;
    this.code = code;
  }
}

export interface AmazonConfig {
  accessKey: string;
  secretKey: string;
  partnerTag: string;
  host: string;
  region: string;
  marketplace: string;
}

/** All three credentials are required; a partial set is treated as unconfigured. */
export function getAmazonConfig(): AmazonConfig | undefined {
  const accessKey = process.env.AMAZON_ACCESS_KEY?.trim();
  const secretKey = process.env.AMAZON_SECRET_KEY?.trim();
  const partnerTag = process.env.AMAZON_PARTNER_TAG?.trim();

  if (!accessKey || !secretKey || !partnerTag) return undefined;

  return {
    accessKey,
    secretKey,
    partnerTag,
    host: process.env.AMAZON_HOST?.trim() || DEFAULT_HOST,
    region: process.env.AMAZON_REGION?.trim() || DEFAULT_REGION,
    marketplace: process.env.AMAZON_MARKETPLACE?.trim() || DEFAULT_MARKETPLACE,
  };
}

export function isAmazonConfigured(): boolean {
  return getAmazonConfig() !== undefined;
}

/** Amazon rate-limits per account; this is the signal for "back off", not "blocked". */
export function isAmazonThrottled(error: unknown): boolean {
  if (!(error instanceof AmazonApiError)) return false;
  return (
    error.code === 'TooManyRequests' ||
    error.status === 429 ||
    /too many requests|throttl/i.test(error.message)
  );
}

export function isAmazonAuthError(error: unknown): boolean {
  if (!(error instanceof AmazonApiError)) return false;
  if (error.status === 401 || error.status === 403) return true;
  return (
    error.code === 'AssociateNotEligible' ||
    error.code === 'InvalidSignature' ||
    error.code === 'InvalidAccessKeyId' ||
    error.code === 'AccessDenied'
  );
}

// ── SigV4 ───────────────────────────────────────────────────────────────

const sha256Hex = (value: string): string =>
  createHash('sha256').update(value, 'utf8').digest('hex');

const hmac = (key: Buffer | string, value: string): Buffer =>
  createHmac('sha256', key).update(value, 'utf8').digest();

/** `2026-12-03T05:54:22.123Z` → `20261203T055422Z` (AWS basic ISO-8601). */
export function toAmzDate(date: Date): string {
  return date.toISOString().replace(/[:\-]|\.\d{3}/g, '');
}

export interface SigV4Params {
  accessKey: string;
  secretKey: string;
  region: string;
  service: string;
  /** Value of the Host header that will be on the wire. */
  host: string;
  method: string;
  path: string;
  /** The exact body string being sent; hashed byte-for-byte. */
  body: string;
  /** Extra headers to sign, beyond the five PA-API requires. */
  headers: Record<string, string>;
  /** Signing instant. Injectable so tests can pin it. */
  now?: Date;
}

export interface SigV4Result {
  authorization: string;
  amzDate: string;
  signedHeaders: string;
  canonicalRequest: string;
  stringToSign: string;
}

/**
 * Sign a request the way `paapi5-nodejs-sdk` does. Exported for tests: the
 * canonical request and string-to-sign are returned so a mismatch can be
 * diffed against the reference implementation instead of just "auth failed".
 */
export function signSigV4(params: SigV4Params): SigV4Result {
  const now = params.now ?? new Date();
  const amzDate = toAmzDate(now);
  const dateStamp = amzDate.slice(0, 8);

  const headers: Record<string, string> = {
    ...params.headers,
    host: params.host,
    'x-amz-date': amzDate,
  };

  const names = Object.keys(headers)
    .map((name) => name.toLowerCase().trim())
    .sort();
  const canonicalHeaders = names
    .map((name) => `${name}:${headers[name]!.toString().trim()}\n`)
    .join('');
  const signedHeaders = names.join(';');

  const canonicalRequest = [
    params.method.toUpperCase(),
    params.path,
    // PA-API sends no query string; an empty canonical query is still required.
    '',
    canonicalHeaders,
    signedHeaders,
    sha256Hex(params.body),
  ].join('\n');

  const credentialScope = [dateStamp, params.region, params.service, 'aws4_request'].join('/');
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const signingKey = hmac(
    hmac(hmac(hmac(`AWS4${params.secretKey}`, dateStamp), params.region), params.service),
    'aws4_request'
  );
  const signature = createHmac('sha256', signingKey)
    .update(stringToSign, 'utf8')
    .digest('hex');

  return {
    authorization:
      `AWS4-HMAC-SHA256 Credential=${params.accessKey}/${credentialScope}, ` +
      `SignedHeaders=${signedHeaders}, Signature=${signature}`,
    amzDate,
    signedHeaders,
    canonicalRequest,
    stringToSign,
  };
}

// ── Search ──────────────────────────────────────────────────────────────

export interface AmazonSearchParams {
  keywords: string;
  /** 1–10; clamped. */
  itemCount?: number;
  itemPage?: number;
  /** Major units, in `currency`. */
  minPrice?: number;
  maxPrice?: number;
  currency?: string;
  condition?: AmazonSearchItemsRequest['Condition'];
  searchIndex?: string;
  sortBy?: AmazonSearchItemsRequest['SortBy'];
  resources?: string[];
  signal?: AbortSignal;
}

export interface AmazonSearchResult {
  items: AmazonItem[];
  totalResultCount: number;
  /** Per-item or partial errors Amazon returned alongside results. */
  errors: Array<{ Code?: string; Message?: string }>;
}

export class AmazonAPI {
  /**
   * `SearchItems`. Returns items plus any partial errors: PA-API can answer
   * 200 with both a `SearchResult` and an `Errors` array.
   */
  async searchItems(params: AmazonSearchParams): Promise<AmazonSearchResult> {
    const config = getAmazonConfig();
    if (!config) {
      throw new AmazonApiError(
        'Amazon credentials are not configured (AMAZON_ACCESS_KEY, AMAZON_SECRET_KEY, AMAZON_PARTNER_TAG)',
        401,
        'MissingCredentials'
      );
    }

    const currency = params.currency ?? 'USD';
    const body: AmazonSearchItemsRequest = {
      Keywords: params.keywords,
      PartnerTag: config.partnerTag,
      PartnerType: 'Associates',
      Marketplace: config.marketplace,
      ItemCount: Math.min(Math.max(params.itemCount ?? MAX_ITEM_COUNT, 1), MAX_ITEM_COUNT),
      Resources: params.resources ?? DEFAULT_RESOURCES,
      ...(params.itemPage !== undefined ? { ItemPage: params.itemPage } : {}),
      ...(params.minPrice !== undefined
        ? { MinPrice: { Amount: params.minPrice, Currency: currency } }
        : {}),
      ...(params.maxPrice !== undefined
        ? { MaxPrice: { Amount: params.maxPrice, Currency: currency } }
        : {}),
      ...(params.condition ? { Condition: params.condition } : {}),
      ...(params.searchIndex ? { SearchIndex: params.searchIndex } : {}),
      ...(params.sortBy ? { SortBy: params.sortBy } : {}),
    };

    // Serialize once: the signature covers these exact bytes.
    const payload = JSON.stringify(body);

    const signed = signSigV4({
      accessKey: config.accessKey,
      secretKey: config.secretKey,
      region: config.region,
      service: SERVICE,
      host: config.host,
      method: 'POST',
      path: SEARCH_PATH,
      body: payload,
      headers: {
        'content-encoding': 'amz-1.0',
        'content-type': 'application/json; charset=utf-8',
        'x-amz-target': `${TARGET_PREFIX}SearchItems`,
      },
    });

    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const signal = params.signal ? AbortSignal.any([params.signal, timeout]) : timeout;

    const response = await fetch(`https://${config.host}${SEARCH_PATH}`, {
      method: 'POST',
      headers: {
        'content-encoding': 'amz-1.0',
        'content-type': 'application/json; charset=utf-8',
        'x-amz-date': signed.amzDate,
        'x-amz-target': `${TARGET_PREFIX}SearchItems`,
        Authorization: signed.authorization,
      },
      body: payload,
      cache: 'no-store',
      signal,
    });

    const text = await response.text();
    let parsed: AmazonSearchItemsResponse = {};
    try {
      parsed = JSON.parse(text) as AmazonSearchItemsResponse;
    } catch {
      // Non-JSON error page (e.g. a proxy 5xx) — fall through to the status check.
    }

    const errors = parsed.Errors ?? [];
    const firstError = errors[0];

    if (!response.ok) {
      throw new AmazonApiError(
        `Amazon PA-API error: ${response.status} ${response.statusText}` +
          (firstError?.Code || firstError?.Message
            ? ` - ${firstError.Code ?? ''}${firstError.Code && firstError.Message ? ': ' : ''}${firstError.Message ?? ''}`
            : text ? ` - ${text.slice(0, 200)}` : ''),
        response.status,
        firstError?.Code
      );
    }

    // A 200 with errors and no results is a failure (e.g. AssociateNotEligible).
    if (!parsed.SearchResult && firstError) {
      throw new AmazonApiError(
        `Amazon PA-API error: ${firstError.Code ?? 'Unknown'}${firstError.Message ? `: ${firstError.Message}` : ''}`,
        response.status,
        firstError.Code
      );
    }

    return {
      items: parsed.SearchResult?.Items ?? [],
      totalResultCount: parsed.SearchResult?.TotalResultCount ?? 0,
      errors,
    };
  }
}

export const amazonAPI = new AmazonAPI();
