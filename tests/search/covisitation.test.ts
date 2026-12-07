// ── Co-visitation tests (pure model) ─────────────────────────────────────
//
// The model's whole value is that it learns "these two products were looked at
// by the same session", which no single-retailer feed knows. These tests pin
// the three properties the serving path depends on: same-session pairs become
// neighbours, impressions are not treated as interest, and a rebuild of the
// same events produces byte-identical output.

import { describe, it, expect } from 'vitest';
import {
  buildCovisitation,
  recommendFromSnapshot,
  DEFAULT_HALF_LIFE_HOURS,
} from '@/search/recommendations/covisitation';
import type { ClientEvent } from '@/types/events';

const T0 = Date.UTC(2026, 0, 1, 12, 0, 0);
const HOUR = 3_600_000;

let seq = 0;
function event(partial: Partial<ClientEvent> & Pick<ClientEvent, 'kind' | 'product'>): ClientEvent {
  seq += 1;
  return {
    id: `evt-${String(seq).padStart(8, '0')}`,
    ts: T0,
    sessionId: 'session-aaaaaaaa',
    ...partial,
  } as ClientEvent;
}

const laptop = {
  id: 'laptop-1',
  name: 'Dell XPS 13 Laptop',
  type: 'laptops',
  brand: 'Dell',
  price: 1099,
  image: 'https://example.test/laptop.jpg',
  url: 'https://example.test/laptop',
  provider: 'bestbuy' as const,
};
const sleeve = {
  id: 'sleeve-1',
  name: 'Laptop Sleeve 13 inch',
  type: 'laptop-bags',
  image: 'https://example.test/sleeve.jpg',
  url: 'https://example.test/sleeve',
  provider: 'shopify' as const,
};
const mouse = {
  id: 'mouse-1',
  name: 'Logitech Wireless Mouse',
  type: 'mice',
  image: 'https://example.test/mouse.jpg',
  url: 'https://example.test/mouse',
  provider: 'bestbuy' as const,
};

describe('buildCovisitation', () => {
  it('pairs products engaged within the same session', () => {
    const snapshot = buildCovisitation([
      event({ kind: 'click', product: laptop }),
      event({ kind: 'click', product: sleeve, ts: T0 + HOUR }),
    ]);

    expect(snapshot.items['laptop-1'].neighbors.map((n) => n.id)).toContain('sleeve-1');
    expect(snapshot.items['sleeve-1'].neighbors.map((n) => n.id)).toContain('laptop-1');
  });

  it('does not pair impressions — otherwise it recommends the row already built', () => {
    const snapshot = buildCovisitation([
      event({ kind: 'impression', product: laptop }),
      event({ kind: 'impression', product: sleeve, ts: T0 + 1000 }),
    ]);

    // Impressions are the row that was already shown. Pairing them would make
    // the model recommend its own input, so they contribute nothing at all —
    // not even metadata, which keeps the snapshot from growing with every
    // impression the carousel renders.
    expect(snapshot.items).toEqual({});
    expect(snapshot.events).toBe(0);
    expect(snapshot.sessions).toBe(0);
  });

  it('keeps card metadata from engaged products, newest winning', () => {
    const snapshot = buildCovisitation([
      event({ kind: 'click', product: laptop }),
      event({ kind: 'click', product: { ...laptop, name: 'Dell XPS 13 (9315) Laptop' }, ts: T0 + 5000 }),
    ]);

    // One product, two clicks: the repeat collapses to a single signal (a
    // shopper clicking twice is not double the interest), neighbours stay
    // empty, and the newest card data is what gets kept.
    expect(snapshot.items['laptop-1'].pop).toBe(1);
    expect(snapshot.items['laptop-1'].neighbors).toEqual([]);
    expect(snapshot.items['laptop-1'].meta?.name).toBe('Dell XPS 13 (9315) Laptop');
  });

  it('weighs deeper engagement higher', () => {
    const cartOnly = buildCovisitation([
      event({ kind: 'add_to_cart', product: laptop }),
      event({ kind: 'click', product: mouse, ts: T0 + 1000 }),
    ]);
    const clickOnly = buildCovisitation([
      event({ kind: 'click', product: laptop }),
      event({ kind: 'click', product: mouse, ts: T0 + 1000 }),
    ]);

    const cartScore = cartOnly.items['laptop-1'].neighbors[0].score;
    const clickScore = clickOnly.items['laptop-1'].neighbors[0].score;
    expect(cartScore).toBeGreaterThan(clickScore);
  });

  it('decays pairs from older sessions by the configured half-life', () => {
    const fresh = buildCovisitation([
      event({ kind: 'click', product: laptop }),
      event({ kind: 'click', product: sleeve, ts: T0 + 1000 }),
    ]);
    const stale = buildCovisitation(
      [
        event({ kind: 'click', product: laptop }),
        event({ kind: 'click', product: sleeve, ts: T0 + 1000 }),
      ],
      { halfLifeHours: DEFAULT_HALF_LIFE_HOURS, now: T0 + 30 * 24 * HOUR }
    );

    // Decay is relative to each session's own latest event, so a rebuild a month
    // later is identical — that reproducibility is what makes the snapshot
    // comparable between runs.
    expect(stale.items['laptop-1'].neighbors[0].score).toBe(
      fresh.items['laptop-1'].neighbors[0].score
    );
  });

  it('is deterministic across rebuilds', () => {
    const events = [
      event({ kind: 'click', product: laptop }),
      event({ kind: 'add_to_cart', product: sleeve, ts: T0 + 1000 }),
      event({ kind: 'click', product: mouse, ts: T0 + 2000 }),
      event({ kind: 'click', product: laptop, ts: T0 + 3000, sessionId: 'session-bbbbbbbb' }),
      event({ kind: 'click', product: mouse, ts: T0 + 4000, sessionId: 'session-bbbbbbbb' }),
    ];

    const a = buildCovisitation(events, { now: T0 + 5000 });
    const b = buildCovisitation([...events].reverse(), { now: T0 + 9000 });
    expect(JSON.stringify(a.items)).toBe(JSON.stringify(b.items));
  });

  it('ignores duplicate event ids', () => {
    const click = event({ kind: 'click', product: laptop });
    const snapshot = buildCovisitation([click, click, click]);
    expect(snapshot.events).toBe(1);
  });
});

  it('keeps a field one event taught when a newer event omits it', () => {
    // Whole-object replacement lost `type` whenever a later event came from a
    // producer that did not send one, which then emptied the department rows.
    const merged = buildCovisitation([
      event({ kind: 'click', product: laptop }),
      event({
        kind: 'click',
        product: { id: 'laptop-1', name: 'Dell XPS 13 Laptop', image: 'https://example.test/laptop.jpg', url: 'https://example.test/laptop', provider: 'bestbuy' },
        ts: T0 + 60_000,
      }),
    ]);

    expect(merged.items['laptop-1'].meta?.type).toBe('laptops');
    expect(merged.items['laptop-1'].meta?.name).toBe('Dell XPS 13 Laptop');
  });

  it('lets an older event fill a field the newest one left empty', () => {
    const merged = buildCovisitation([
      event({ kind: 'click', product: { ...laptop, brand: undefined } as unknown as typeof laptop, ts: T0 + 5_000 }),
      event({ kind: 'click', product: laptop }),
    ]);

    expect(merged.items['laptop-1'].meta?.brand).toBe('Dell');
  });

describe('recommendFromSnapshot', () => {
  const snapshot = buildCovisitation([
    event({ kind: 'click', product: laptop }),
    event({ kind: 'add_to_cart', product: sleeve, ts: T0 + 1000 }),
    event({ kind: 'click', product: mouse, ts: T0 + 2000 }),
  ]);

  it('recommends neighbours of the seeds, never the seeds themselves', () => {
    const recommendations = recommendFromSnapshot(snapshot, {
      seeds: ['laptop-1'],
      limit: 5,
    });
    const ids = recommendations.map((item) => item.id);
    expect(ids).not.toContain('laptop-1');
    expect(ids.length).toBeGreaterThan(0);
    // Both co-engaged items are candidates; the deeper engagement ranks first.
    expect(ids[0]).toBe('sleeve-1');
  });

  it('respects the exclude list', () => {
    const recommendations = recommendFromSnapshot(snapshot, {
      seeds: ['laptop-1'],
      exclude: ['sleeve-1'],
      limit: 5,
    });
    expect(recommendations.map((item) => item.id)).not.toContain('sleeve-1');
  });

  it('falls back to popularity when there are no seeds', () => {
    const recommendations = recommendFromSnapshot(snapshot, { limit: 3 });
    expect(recommendations[0]?.id).toBe('sleeve-1');
  });

  it('filters by department', () => {
    const shoe = {
      id: 'shoe-1',
      name: 'Trail Running Shoes',
      type: 'shoes',
      image: 'https://example.test/shoe.jpg',
      url: 'https://example.test/shoe',
      provider: 'shopify' as const,
    };
    const dept = buildCovisitation([
      event({ kind: 'click', product: laptop }),
      event({ kind: 'click', product: mouse, ts: T0 + 1000 }),
      event({ kind: 'click', product: shoe, ts: T0 + 2000 }),
      // A product whose type the taxonomy cannot place still renders in an
      // unfiltered row, but it must not leak into a department row.
      event({ kind: 'click', product: sleeve, ts: T0 + 3000 }),
    ]);

    const electronics = recommendFromSnapshot(dept, {
      seeds: ['mouse-1'],
      department: 'electronics',
      limit: 10,
    });
    expect(electronics.map((item) => item.id)).toEqual(['laptop-1']);

    const fashion = recommendFromSnapshot(dept, { seeds: ['mouse-1'], department: 'fashion', limit: 10 });
    expect(fashion.map((item) => item.id)).toEqual(['shoe-1']);

    const unfiltered = recommendFromSnapshot(dept, { seeds: ['mouse-1'], limit: 10 });
    expect(unfiltered.map((item) => item.id).sort()).toEqual(['laptop-1', 'shoe-1', 'sleeve-1']);
  });

  it('drops items a card cannot be rendered from', () => {
    const nameless = buildCovisitation([
      event({ kind: 'click', product: laptop }),
      event({ kind: 'click', product: { ...sleeve, url: '' }, ts: T0 + 1000 }),
    ]);
    expect(recommendFromSnapshot(nameless, { seeds: ['laptop-1'], limit: 10 })).toEqual([]);
  });

  it('classifies an untyped item by name instead of deleting it from a row', () => {
    // Live failure: events posted without `product.type` produced a snapshot
    // holding 14 items yet zero heads for every department, because the filter
    // dropped anything untyped.
    const untyped = buildCovisitation([
      event({ kind: 'click', product: { id: 'tv-1', name: 'LG 55" Class C4 OLED evo 4K Smart TV', image: 'https://example.test/tv.jpg', url: 'https://example.test/tv', provider: 'bestbuy' } }),
      event({
        kind: 'click',
        product: { id: 'mount-1', name: 'Insignia Fixed TV Wall Mount', image: 'https://example.test/m.jpg', url: 'https://example.test/m', provider: 'bestbuy' },
        ts: T0 + 1000,
      }),
    ]);

    expect(recommendFromSnapshot(untyped, { seeds: ['tv-1'], limit: 5 }).map((item) => item.id)).toEqual([
      'mount-1',
    ]);
    expect(
      recommendFromSnapshot(untyped, { seeds: ['tv-1'], department: 'electronics', limit: 5 }).map(
        (item) => item.id
      )
    ).toEqual(['mount-1']);
  });

  it('returns nothing for an empty snapshot', () => {
    expect(recommendFromSnapshot(buildCovisitation([]), { limit: 5 })).toEqual([]);
  });
});
