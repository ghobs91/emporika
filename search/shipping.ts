/**
 * Shipping normalization shared by every provider adapter, the hard filter,
 * and the ranker.
 *
 * Retailers describe delivery in incompatible ways: Walmart flags 2-day
 * eligibility, Best Buy names service levels, eBay publishes delivery dates,
 * Amazon only exposes fulfilment flags, and Shopify storefronts put "ships in
 * 2-3 days" in free text. This module turns all of those into one honest
 * shape — a day range when the merchant actually stated one — rather than
 * guessing a speed from the retailer's name.
 *
 * It also resolves locality. A seller host's country-code TLD or eBay's
 * `itemLocation` tells us the origin directly; the Shopify catalogue's
 * `ships_from` filter is not used because it drops external merchants with no
 * declared origin (including The Home Depot), so a US shopper is not shown an
 * India-based store just because it will ship worldwide while a known US brand
 * stays visible.
 */

export interface ShippingDays {
  minDays: number;
  maxDays: number;
}

export interface ShippingTextResult extends ShippingDays {
  /** The merchant's own phrase, trimmed for display. */
  label: string;
}

export interface ShippingCandidate {
  shippingSupported?: boolean;
  shippingEstimate?: string;
  shippingCost?: { amount: number };
  shippingMinDays?: number;
  shippingMaxDays?: number;
  originCountry?: string;
}

import { decodeHtmlEntities } from './attributes';

const DAY_MS = 86_400_000;
const MAX_SHIPPING_DAYS = 120;

function numberFromWord(value: string): number | undefined {
  switch (value) {
    case 'one': return 1;
    case 'two': return 2;
    case 'three': return 3;
    case 'four': return 4;
    case 'five': return 5;
    case 'six': return 6;
    case 'seven': return 7;
    case 'eight': return 8;
    case 'nine': return 9;
    case 'ten': return 10;
    case 'eleven': return 11;
    case 'twelve': return 12;
    case 'fourteen': return 14;
    case 'twenty': return 20;
    case 'thirty': return 30;
    default: return undefined;
  }
}

function toNumber(token: string): number | undefined {
  if (/^\d+$/.test(token)) return Number(token);
  return numberFromWord(token.toLowerCase());
}

function clampDays(min: number, max: number): ShippingDays {
  const lo = Math.max(0, Math.min(MAX_SHIPPING_DAYS, Math.round(min)));
  const hi = Math.max(0, Math.min(MAX_SHIPPING_DAYS, Math.round(max)));
  return lo <= hi ? { minDays: lo, maxDays: hi } : { minDays: hi, maxDays: lo };
}

const ISO_ALPHA2 = new Set(
  `AD AE AF AG AI AL AM AO AR AT AU AW AZ BA BB BD BE BF BG BH BI BJ BM BN BO BR BS BT BW BY BZ CA CD CF CG CH CI CL CM CN CO CR CU CV CY CZ DE DJ DK DM DO DZ EC EE EG ER ES ET FI FJ FK FO FR GA GB GD GE GF GH GI GL GM GN GP GQ GR GT GW GY HK HN HR HT HU ID IE IL IN IQ IR IS IT JM JO JP KE KG KH KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MG MK ML MM MN MO MQ MR MS MT MU MV MW MX MY MZ NA NC NE NG NI NL NO NP NZ OM PA PE PF PG PH PK PL PR PT PY QA RE RO RS RW SA SB SC SD SE SG SI SK SL SN SO SR ST SV SY SZ TD TG TH TJ TM TN TO TR TT TW TZ UA UG US UY UZ VA VC VE VN VU YE ZA ZM ZW`
    .split(' ')
);

const COUNTRY_NAMES: Record<string, string> = {
  'united states': 'US',
  'united states of america': 'US',
  usa: 'US',
  india: 'IN',
  indonesia: 'ID',
  china: 'CN',
  'united kingdom': 'GB',
  uk: 'GB',
  canada: 'CA',
  australia: 'AU',
  germany: 'DE',
  france: 'FR',
  japan: 'JP',
  mexico: 'MX',
  brazil: 'BR',
  vietnam: 'VN',
  thailand: 'TH',
  turkey: 'TR',
  pakistan: 'PK',
  bangladesh: 'BD',
  philippines: 'PH',
  malaysia: 'MY',
  singapore: 'SG',
  'south korea': 'KR',
  'korea': 'KR',
};

/** Normalize an ISO alpha-2 code or a common country name to alpha-2. */
export function normalizeCountryCode(value: string | undefined | null): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.length === 2) {
    const upper = trimmed.toUpperCase();
    return ISO_ALPHA2.has(upper) ? upper : undefined;
  }
  return COUNTRY_NAMES[trimmed.toLowerCase()];
}

const TLD_COUNTRY_ALIASES: Record<string, string> = {
  uk: 'GB',
};

/** TLDs that are widely used as generic domains and must not imply an origin. */
const GENERIC_CC_TLDS = new Set(['ai', 'cc', 'co', 'io', 'me', 'tv']);

export function hostnameFromSeller(value: string | undefined | null): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return undefined;
  // A seller name is not always a host: only treat it as one when it looks
  // like a domain (or a URL).
  const withProtocol = /^https?:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const host = new URL(withProtocol).hostname.replace(/\.$/, '');
    if (!host || host === 'localhost' || !host.includes('.')) return undefined;
    return host;
  } catch {
    return undefined;
  }
}

/** Infer a merchant's country from its country-code TLD, when it has one. */
export function countryFromHost(host: string | undefined | null): string | undefined {
  const resolved = hostnameFromSeller(host) ?? (host && host.includes('.') ? host.trim().toLowerCase() : undefined);
  if (!resolved) return undefined;
  const labels = resolved.split('.');
  const tld = labels[labels.length - 1];
  if (!tld || tld.length !== 2 || GENERIC_CC_TLDS.has(tld)) return undefined;
  const country = TLD_COUNTRY_ALIASES[tld] ?? tld.toUpperCase();
  return ISO_ALPHA2.has(country) ? country : undefined;
}

/**
 * Cross-border marketplaces that ship from abroad by nature. A US shopper
 * searching locally should not be handed `indonesian.alibaba.com` merely
 * because its host carries no country TLD. The home market is kept.
 */
const CROSS_BORDER_MARKETPLACES: Array<{ suffix: string; home: string }> = [
  { suffix: 'alibaba.com', home: 'CN' },
  { suffix: 'aliexpress.com', home: 'CN' },
  { suffix: 'made-in-china.com', home: 'CN' },
  { suffix: 'dhgate.com', home: 'CN' },
  { suffix: 'temu.com', home: 'CN' },
  { suffix: 'wish.com', home: 'US' },
];

export function isCrossBorderMarketplaceHost(
  seller: string | undefined | null,
  destinationCountry: string | undefined | null
): boolean {
  const host = hostnameFromSeller(seller);
  const destination = normalizeCountryCode(destinationCountry);
  if (!host || !destination) return false;
  const marketplace = CROSS_BORDER_MARKETPLACES.find(
    (entry) => host === entry.suffix || host.endsWith(`.${entry.suffix}`)
  );
  return marketplace ? destination !== marketplace.home : false;
}

export function formatShippingDays(days: ShippingDays): string {
  const { minDays, maxDays } = days;
  if (maxDays <= 0) return 'Same-day delivery';
  if (minDays <= 0) return `Up to ${maxDays} ${maxDays === 1 ? 'day' : 'days'}`;
  if (minDays === maxDays) {
    return maxDays === 1 ? '1-day delivery' : `${maxDays}-day delivery`;
  }
  return `${minDays}–${maxDays} day delivery`;
}

function parseDayExpression(raw: string): ShippingDays | undefined {
  const text = raw
    .toLowerCase()
    .replace(/[–—−]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return undefined;

  if (/\b(same[- ]day|today)\b/.test(text)) return { minDays: 0, maxDays: 0 };
  if (/\b(overnight|next[- ]day|1[- ]day|one[- ]day)\b/.test(text)) return { minDays: 1, maxDays: 1 };

  const num = '(\\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fourteen|twenty|thirty)';
  const rangeDays = new RegExp(`${num}\\s*(?:-|to)\\s*${num}\\s*(?:business\\s+)?days?\\b`).exec(text);
  if (rangeDays) {
    const a = toNumber(rangeDays[1]);
    const b = toNumber(rangeDays[2]);
    if (a !== undefined && b !== undefined) return clampDays(a, b);
  }

  const rangeWeeks = new RegExp(`${num}\\s*(?:-|to)\\s*${num}\\s*weeks?\\b`).exec(text);
  if (rangeWeeks) {
    const a = toNumber(rangeWeeks[1]);
    const b = toNumber(rangeWeeks[2]);
    if (a !== undefined && b !== undefined) return clampDays(a * 7, b * 7);
  }

  const singleDays = new RegExp(`(within|up to|in|takes?|after)?\\s*${num}[\\s-]*(?:business[\\s-]+)?days?\\b`).exec(text);
  if (singleDays) {
    const value = toNumber(singleDays[singleDays.length - 1]);
    if (value !== undefined) {
      const upperBound = Boolean(singleDays[1]);
      return upperBound ? clampDays(0, value) : clampDays(value, value);
    }
  }

  const singleWeeks = new RegExp(`${num}\\s*weeks?\\b`).exec(text);
  if (singleWeeks) {
    const value = toNumber(singleWeeks[1]);
    if (value !== undefined) return clampDays(value * 7, value * 7);
  }

  return undefined;
}

/** Parse "2-day", "3–5 business days", "ships within 7 days", etc. */
export function parseShippingDays(text: string | undefined | null): ShippingDays | undefined {
  if (!text) return undefined;
  return parseDayExpression(text);
}

/** Convert provider delivery date windows into days from now. */
export function shippingDaysFromDates(
  minDate: string | undefined | null,
  maxDate: string | undefined | null,
  now: Date = new Date()
): ShippingDays | undefined {
  const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const toDays = (value: string | undefined | null): number | undefined => {
    if (!value) return undefined;
    const parsed = Date.parse(value);
    if (!Number.isFinite(parsed)) return undefined;
    const diff = Math.ceil((parsed - start) / DAY_MS);
    return Math.max(0, diff);
  };
  const min = toDays(minDate);
  const max = toDays(maxDate);
  if (min === undefined && max === undefined) return undefined;
  const low = min ?? max!;
  const high = max ?? min!;
  return clampDays(low, high);
}

/**
 * Pull a shipping statement out of merchant prose. Only sentences that talk
 * about shipping/delivery are considered, so "battery lasts 30 days" never
 * becomes a delivery speed.
 */
export function extractShippingFromText(
  text: string | undefined | null
): { label: string; minDays?: number; maxDays?: number; freeShipping?: boolean } | undefined {
  if (!text) return undefined;
  const plain = decodeHtmlEntities(text.replace(/<[^>]*>/g, ' '));
  const sentences = plain
    .split(/(?<=[.!?])\s+|\n+|•|;/)
    .map((sentence) => sentence.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  let freeShipping = false;
  let daysEstimate: { label: string; minDays: number; maxDays: number } | undefined;

  for (const sentence of sentences) {
    const mentionsShipping = /\b(ships?|shipping|shipped|deliver|delivery|delivered|arrives?|dispatch|handling|courier)\b/i.test(sentence);
    if (!mentionsShipping) continue;
    const days = parseDayExpression(sentence);
    const mentionsFree = /\b(free shipping|free delivery|ships free)\b/i.test(sentence);
    const conditionalFree = /\b(over|above|minimum|orders? (?:over|above|of)|more than)\b|\$\s*\d/i.test(sentence);
    if (mentionsFree && !conditionalFree) freeShipping = true;
    // Keep scanning after a free-shipping sentence: merchants commonly state
    // speed in the next line ("Free shipping. Ships in 4–7 days.").
    if (days && !daysEstimate) {
      const label = sentence.length > 100 ? `${sentence.slice(0, 97)}…` : sentence;
      daysEstimate = { label, minDays: days.minDays, maxDays: days.maxDays };
    }
  }

  if (daysEstimate) return { ...daysEstimate, freeShipping };
  if (freeShipping) return { label: 'Free shipping', freeShipping: true };
  return undefined;
}

export function shippingDaysForFulfillment(fulfillment: ShippingCandidate | undefined): ShippingDays | undefined {
  if (!fulfillment) return undefined;
  if (
    typeof fulfillment.shippingMinDays === 'number' &&
    typeof fulfillment.shippingMaxDays === 'number' &&
    Number.isFinite(fulfillment.shippingMinDays) &&
    Number.isFinite(fulfillment.shippingMaxDays)
  ) {
    return clampDays(fulfillment.shippingMinDays, fulfillment.shippingMaxDays);
  }
  return parseShippingDays(fulfillment.shippingEstimate);
}

/**
 * Score how fast a listing can reach the shopper. Returns a raw value in
 * [0, 1.5] plus the reason shown in the ranking breakdown. Missing shipping
 * information is not treated as fast.
 */
export function scoreShipping(fulfillment: ShippingCandidate | undefined): { raw: number; reason: string } {
  if (!fulfillment) return { raw: 0.3, reason: 'Shipping information not provided' };
  if (fulfillment.shippingSupported === false) return { raw: 0, reason: 'No shipping available' };

  const days = shippingDaysForFulfillment(fulfillment);
  if (days) {
    const max = days.maxDays;
    const raw =
      max <= 0 ? 1.5
        : max <= 1 ? 1.45
        : max <= 2 ? 1.35
        : max <= 3 ? 1.25
        : max <= 5 ? 1.1
        : max <= 7 ? 0.95
        : max <= 10 ? 0.8
        : max <= 14 ? 0.6
        : max <= 21 ? 0.4
        : 0.25;
    const reason = `${formatShippingDays(days)}${fulfillment.shippingCost?.amount === 0 ? ' · free' : ''}`;
    return { raw, reason };
  }

  if (fulfillment.shippingEstimate) {
    return { raw: 1.05, reason: `Shipping supported (${fulfillment.shippingEstimate})` };
  }
  if (fulfillment.shippingSupported) {
    return { raw: 1, reason: 'Shipping supported' };
  }
  return { raw: 0.3, reason: 'Shipping information not provided' };
}
