import type { SaleSignal } from '@/types/unified';

const KIND_LABELS: Record<SaleSignal['kind'], string> = {
  freebie: 'Free',
  clearance: 'Clearance',
  'flash-deal': 'Flash deal',
  'daily-deal': 'Daily deal',
  'limited-time': 'Limited time',
  'on-sale': 'On sale',
  'deal-feed': 'Deal',
  'compare-at': 'Sale',
};

/**
 * The promotion name to show the shopper.
 *
 * Prefers the merchant's own wording ("Clearance", "Rollback", "eBay deal") and
 * only falls back to a generic label for the signal kind. Never invents a
 * promotion the merchant did not declare.
 */
export function saleLabel(sale: SaleSignal): string {
  const label = sale.label?.trim();
  return label && label.length > 0 ? label : KIND_LABELS[sale.kind];
}

/**
 * The comparison price to strike through: the merchant's published "was" price
 * when there is one, otherwise the list price we were given. Deals always carry
 * the former, so their strikethrough is the merchant's claim, not a comparison
 * we constructed.
 */
export function saleComparisonPrice(product: {
  originalPrice?: number;
  sale?: SaleSignal;
}): number | undefined {
  const wasPrice = product.sale?.wasPrice ?? product.originalPrice;
  return wasPrice !== undefined && Number.isFinite(wasPrice) && wasPrice > 0
    ? wasPrice
    : undefined;
}

/** Shim so this module works in the Node test environment and in the browser. */
function toTime(iso: string | undefined): number | undefined {
  if (!iso) return undefined;
  const time = Date.parse(iso);
  return Number.isNaN(time) ? undefined : time;
}

/**
 * "3h ago", "just now", "Nov 24" — how long ago the promotion was published.
 *
 * Returns `undefined` when the source published no date, so a card can omit the
 * line rather than claim a freshness it cannot prove.
 */
export function relativeTime(
  iso: string | undefined,
  now: Date = new Date()
): string | undefined {
  const time = toTime(iso);
  if (time === undefined) return undefined;

  const minutes = Math.floor((now.getTime() - time) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;

  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;

  return new Date(time).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/** Has the merchant's stated end time already passed? */
export function isExpired(endsAt: string | undefined, now: Date = new Date()): boolean {
  const time = toTime(endsAt);
  return time !== undefined && time <= now.getTime();
}

/**
 * "ends in 6h", "ends in 2d" — remaining time on a promotion with a published
 * end date. `undefined` once it has passed (an expired deal has no time left).
 */
export function timeLeft(
  endsAt: string | undefined,
  now: Date = new Date()
): string | undefined {
  const time = toTime(endsAt);
  if (time === undefined) return undefined;

  const minutes = Math.floor((time - now.getTime()) / 60_000);
  if (minutes <= 0) return undefined;
  if (minutes < 60) return `ends in ${minutes}m`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `ends in ${hours}h`;

  return `ends in ${Math.floor(hours / 24)}d`;
}
