import type { RetailerSource } from '@/types/unified';

export interface RetailerInfo {
  label: string;
  favicon: string;
}

/** Shared display metadata (name + favicon) for the supported retailers. */
export function getRetailerInfo(source: RetailerSource): RetailerInfo {
  switch (source) {
    case 'walmart':
      return { label: 'Walmart', favicon: '/walmart-favicon.png' };
    case 'target':
      return { label: 'Target', favicon: '/target-favicon.png' };
    case 'bestbuy':
      return { label: 'Best Buy', favicon: '/bestbuy-favicon.png' };
    case 'ebay':
      return { label: 'eBay', favicon: '/favicon-ebay.png' };
    case 'shopify':
      return { label: 'Shopify', favicon: '/shopify-logo.svg' };
    case 'etsy':
      return { label: 'Etsy', favicon: '/etsy-favicon.png' };
    case 'amazon':
      return { label: 'Amazon', favicon: '/amazon-favicon.png' };
    case 'lowes':
      return { label: 'Lowe\u2019s', favicon: '/lowes-favicon.png' };
    case 'backmarket':
      return { label: 'Back Market', favicon: '/backmarket-favicon.svg' };
    case 'slickdeals':
      return { label: 'Slickdeals', favicon: '/slickdeals-favicon.svg' };
    default:
      return { label: source, favicon: '' };
  }
}

/**
 * Favicons we ship for merchants that are also one of the retailers above.
 * Everything else is fetched from the merchant's own storefront, the same host
 * the product image already comes from.
 */
const MERCHANT_FAVICONS: Record<string, string> = {
  target: '/target-favicon.png',
  lowes: '/lowes-favicon.png',
  'best buy': '/bestbuy-favicon.png',
  walmart: '/walmart-favicon.png',
  etsy: '/etsy-favicon.png',
  amazon: '/amazon-favicon.png',
  'back market': '/backmarket-favicon.svg',
  slickdeals: '/slickdeals-favicon.svg',
};

/**
 * Icon for a Shopify merchant: the shipped asset when we have one, otherwise
 * `favicon.ico` on the merchant's own domain. The domain comes from a retailer
 * payload, so it is validated as a bare hostname rather than trusted as a URL —
 * a facet value must never be able to point an image anywhere it likes. Returns
 * '' when there is nothing to show, and the caller keeps its text-only pill.
 */
export function getMerchantFavicon(name: string, domain?: string): string {
  // "Lowe's" and "Lowe’s" are one store; the apostrophe is styling.
  const shipped = MERCHANT_FAVICONS[name.trim().toLowerCase().replace(/['’]/g, '')];
  if (shipped) return shipped;
  const host = (domain ?? '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/.*$/, '');
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(host)) {
    return '';
  }
  return `https://${host}/favicon.ico`;
}

/** Explore-page href listing only products from a single retailer. */
export function retailerExploreHref(source: RetailerSource): string {
  return `/explore?source=${encodeURIComponent(source)}`;
}

/**
 * Explore-page href for a specific Shopify merchant storefront. Passing the
 * storefront domain lets the explore feed scope the Shopify catalog search to
 * that merchant; the name is used as a display label and fallback match.
 */
export function merchantExploreHref(sellerName: string, sellerDomain?: string): string {
  const params = new URLSearchParams({ source: 'shopify', merchant: sellerName });
  if (sellerDomain) params.set('merchantDomain', sellerDomain);
  return `/explore?${params.toString()}`;
}

/** Explore-page href for a browse category. */
export function categoryExploreHref(category: string): string {
  return `/explore?category=${encodeURIComponent(category)}`;
}

/** Decode HTML entities in retailer-provided titles (client-safe). */
export function decodeHtmlEntities(text: string): string {
  if (typeof document === 'undefined') return text;
  const textarea = document.createElement('textarea');
  textarea.innerHTML = text;
  return textarea.value;
}
