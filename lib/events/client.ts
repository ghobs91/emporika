// ── Client event tracker ────────────────────────────────────────────────
//
// Browser side of the behavioural log (types/events.ts, lib/events/store.ts).
// Three jobs, all best-effort: identify the session, build well-formed events,
// and get them to the server without blocking the page.
//
// Delivery: a module-level queue flushed on a timer or when it reaches
// `MAX_BATCH`. `fetch(..., {keepalive: true})` is used so a flush survives a
// navigation; `pagehide` flushes synchronously via `sendBeacon`. A failed
// flush is dropped rather than retried — duplicate impressions would inflate
// the co-visitation pairs, and losing a few signals is harmless.
//
// Nothing here throws into the UI, and nothing here is required for the page to
// work: with the endpoint unavailable the site behaves exactly as before.

import type { ClientEvent, EventKind, EventProduct, EventSurface } from '@/types/events';
import { classifyProductType } from '@/search/product-type';
import { rememberEngagement } from '@/lib/events/recent';
import type { UnifiedProduct } from '@/types/unified';

export const SESSION_KEY = 'emporika-session-id';
export const PROFILE_KEY = 'emporika-profile-id';

const ENDPOINT = '/api/events';
const MAX_BATCH = 40;
const FLUSH_DELAY_MS = 1200;

let queue: ClientEvent[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let installed = false;

function randomId(): string {
  try {
    if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
      return crypto.randomUUID();
    }
  } catch {
    // fall through
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function readStorage(kind: 'session' | 'local', key: string): string | null {
  try {
    const storage = kind === 'session' ? window.sessionStorage : window.localStorage;
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(kind: 'session' | 'local', key: string, value: string): void {
  try {
    const storage = kind === 'session' ? window.sessionStorage : window.localStorage;
    storage.setItem(key, value);
  } catch {
    // Private mode / storage disabled: the id simply does not persist.
  }
}

/** Per-tab id. Regenerated when the tab closes, which is what "session" means. */
export function getSessionId(): string {
  if (typeof window === 'undefined') return 'server';
  const existing = readStorage('session', SESSION_KEY);
  if (existing) return existing;
  const created = randomId();
  writeStorage('session', SESSION_KEY, created);
  return created;
}

/** Durable anonymous id; lets a returning visitor's signals be joined. */
export function getProfileId(): string {
  if (typeof window === 'undefined') return 'server';
  const existing = readStorage('local', PROFILE_KEY);
  if (existing) return existing;
  const created = randomId();
  writeStorage('local', PROFILE_KEY, created);
  return created;
}

/** Collapse a card into the compact product payload the log stores. */
export function toEventProduct(product: UnifiedProduct): EventProduct {
  const classified = classifyProductType({
    name: product.name,
    description: product.shortDescription,
    category: product.category,
  });
  return {
    id: product.id,
    name: product.name.slice(0, 300),
    ...(classified.type !== 'other' ? { type: classified.type } : {}),
    ...(product.brand ? { brand: product.brand.slice(0, 120) } : {}),
    ...(typeof product.price === 'number' && Number.isFinite(product.price) && product.price >= 0
      ? { price: product.price }
      : {}),
    ...(product.image ? { image: product.image.slice(0, 1200) } : {}),
    ...(product.productUrl ? { url: product.productUrl.slice(0, 2400) } : {}),
    provider: product.source,
  };
}

export interface TrackInput {
  kind: EventKind;
  surface?: EventSurface;
  rowId?: string;
  slot?: number;
  armId?: string;
  query?: string;
  product?: EventProduct;
  count?: number;
}

/** Queue one event. Returns the event for tests/inspection. */
export function trackEvent(input: TrackInput): ClientEvent {
  const event: ClientEvent = {
    id: randomId(),
    kind: input.kind,
    ts: Date.now(),
    sessionId: getSessionId(),
    profileId: getProfileId(),
    ...(input.surface ? { surface: input.surface } : {}),
    ...(input.rowId ? { rowId: input.rowId } : {}),
    ...(input.slot !== undefined ? { slot: input.slot } : {}),
    ...(input.armId ? { armId: input.armId } : {}),
    ...(input.query ? { query: input.query.slice(0, 300) } : {}),
    ...(input.product ? { product: input.product } : {}),
    ...(input.count && input.count > 1 ? { count: Math.min(100, input.count) } : {}),
  };

  queue.push(event);

  // Engagements (not impressions) become recommendation seeds: an impression is
  // evidence the card was on screen, not evidence of interest.
  if (input.product && (input.kind === 'click' || input.kind === 'add_to_cart' || input.kind === 'purchase')) {
    rememberEngagement(input.product.id, event.ts);
  }

  if (queue.length >= MAX_BATCH) {
    void flushEvents();
  } else {
    scheduleFlush();
  }
  return event;
}

function scheduleFlush(): void {
  if (typeof window === 'undefined' || timer) return;
  timer = setTimeout(() => {
    timer = null;
    void flushEvents();
  }, FLUSH_DELAY_MS);
  // Do not keep a Node/SSR process alive because of telemetry.
  (timer as unknown as { unref?: () => void })?.unref?.();
}

/** Send whatever is queued. Safe to call from a visibility/pagehide handler. */
export async function flushEvents(useBeacon = false): Promise<void> {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (queue.length === 0) return;

  const batch = queue;
  queue = [];

  if (typeof window === 'undefined') return;

  try {
    if (useBeacon && typeof navigator !== 'undefined' && 'sendBeacon' in navigator) {
      const blob = new Blob([JSON.stringify({ events: batch })], { type: 'application/json' });
      navigator.sendBeacon(ENDPOINT, blob);
      return;
    }
    await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ events: batch }),
      keepalive: true,
    });
  } catch {
    // Dropped on purpose: see the header comment.
  }
}

// ── Convenience wrappers ────────────────────────────────────────────────

const impressedKeys = new Set<string>();

/**
 * Log the cards a row actually painted. Deduped per (row, product) for the
 * lifetime of the page so a re-render cannot inflate the counts, but *not*
 * deduped across page loads — a second visit is a second impression.
 */
export function trackImpressions(params: {
  surface: EventSurface;
  rowId: string;
  armId?: string;
  products: readonly UnifiedProduct[];
  startSlot?: number;
}): number {
  const start = params.startSlot ?? 0;
  let sent = 0;
  params.products.forEach((product, index) => {
    const key = `${params.rowId}:${product.id}`;
    if (impressedKeys.has(key)) return;
    impressedKeys.add(key);
    trackEvent({
      kind: 'impression',
      surface: params.surface,
      rowId: params.rowId,
      slot: start + index,
      armId: params.armId,
      product: toEventProduct(product),
    });
    sent += 1;
  });
  return sent;
}

/** A card was opened. Pair this with the row's armId for bandit attribution. */
export function trackProductClick(params: {
  surface: EventSurface;
  product: UnifiedProduct;
  rowId?: string;
  slot?: number;
  armId?: string;
}): ClientEvent {
  return trackEvent({
    kind: 'click',
    surface: params.surface,
    rowId: params.rowId,
    slot: params.slot,
    armId: params.armId,
    product: toEventProduct(params.product),
  });
}

/** Install the pagehide flush once per page. */
export function installEventFlush(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener('pagehide', () => {
    void flushEvents(true);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void flushEvents(true);
  });
}

/** Test seam: clear the queue and the impression dedupe set. */
export function resetTrackerForTests(): void {
  queue = [];
  impressedKeys.clear();
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
}

/** Test seam: how many events are waiting to be sent. */
export function pendingEventCount(): number {
  return queue.length;
}
