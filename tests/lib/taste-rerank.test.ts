import { describe, expect, it } from 'vitest';
import { buildTasteVector, emptyLedger, facetsFor, recordVote } from '@/lib/taste/ledger';
import { personaliseRanked, personaliseUnified } from '@/lib/taste/rerank';
import type { RankedProduct } from '@/search/types';
import type { UnifiedProduct } from '@/types/unified';

const NOW = new Date('2026-12-08T12:00:00.000Z').getTime();

function ranked(id: string, title: string, brand: string, price: number): RankedProduct {
  return {
    product: {
      canonicalId: id,
      identity: { title, confidence: 'high', matchMethod: 'gtin' },
      title,
      brand,
      offers: [
        {
          offerId: `offer-${id}`,
          providerId: 'bestbuy',
          providerProductId: id,
          title,
          condition: 'new',
          availability: 'in_stock',
          price: { amount: price, currency: 'USD' },
          evidence: { fieldsProvided: ['title', 'price'], sourceSearches: ['test'] },
          uncertaintyFlags: [],
        },
      ],
      sourceProviders: ['bestbuy'],
      sourceSearches: ['test'],
      matchedFeatures: [],
      missingData: [],
      warnings: [],
    },
    bestOffer: {
      offer: {
        offerId: `offer-${id}`,
        providerId: 'bestbuy',
        providerProductId: id,
        title,
        condition: 'new',
        availability: 'in_stock',
        price: { amount: price, currency: 'USD' },
        evidence: { fieldsProvided: ['title', 'price'], sourceSearches: ['test'] },
        uncertaintyFlags: [],
      },
      effectivePrice: price,
    },
    score: 1,
    scoreBreakdown: [],
    rank: 1,
  } as unknown as RankedProduct;
}

function unified(id: string, name: string, brand: string, price: number): UnifiedProduct {
  return {
    id,
    name,
    brand,
    price,
    currency: 'USD',
    source: 'bestbuy',
    availability: 'in_stock',
    url: `https://example.com/${id}`,
    image: '',
  } as unknown as UnifiedProduct;
}

describe('taste re-ranking', () => {
  it('is a stable no-op without a profile', () => {
    const results = [ranked('a', 'Wireless Headphones', 'Sony', 199), ranked('b', 'Toaster', 'Cuisinart', 49)];
    const outcome = personaliseRanked(results, null);
    expect(outcome.items.map((item) => item.product.canonicalId)).toEqual(['a', 'b']);
    expect(outcome.movements).toHaveLength(0);
    expect(outcome.changed).toBe(false);
  });

  it('lifts a liked product type on a realistic page and reports the movement', () => {
    const liked = recordVote(
      emptyLedger(),
      facetsFor({ id: 'seed', name: 'Sony Wireless Headphones', brand: 'Sony', price: 199 }),
      'up',
      { now: NOW }
    );
    const vector = buildTasteVector(liked, undefined, { now: NOW });
    // A full results page: 24 cards, the liked type at position 12.
    const results = Array.from({ length: 24 }, (_, index) =>
      index === 12
        ? ranked('liked', 'Noise Cancelling Headphones', 'Bose', 279)
        : ranked(`p${index}`, `Kitchen Item ${index}`, 'Cuisinart', 20 + index)
    );
    const outcome = personaliseRanked(results, vector);
    const position = outcome.items.findIndex((item) => item.product.canonicalId === 'liked');
    expect(position).toBeLessThan(12);
    expect(outcome.movements[0]).toMatchObject({ id: 'liked', from: 12, direction: 'up' });
    expect(outcome.reason).toBeTruthy();
    expect(outcome.changed).toBe(true);
  });

  it('lifts an explicitly liked product by most of a page', () => {
    const liked = recordVote(
      emptyLedger(),
      facetsFor({ id: 'p20', name: 'Kitchen Item 20', brand: 'Cuisinart' }),
      'up',
      { now: NOW }
    );
    const vector = buildTasteVector(liked, undefined, { now: NOW });
    const results = Array.from({ length: 24 }, (_, index) =>
      ranked(`p${index}`, `Kitchen Item ${index}`, 'Cuisinart', 20 + index)
    );
    const outcome = personaliseRanked(results, vector);
    const position = outcome.items.findIndex((item) => item.product.canonicalId === 'p20');
    // One thumb is worth ~10 places of 24 — dramatic, but it never hijacks the
    // whole list (see TASTE_WEIGHT).
    expect(position).toBeLessThanOrEqual(11);
    expect(outcome.movements.find((movement) => movement.id === 'p20')).toMatchObject({
      from: 20,
      direction: 'up',
    });
  });

  it('moves a card against the order the shopper saw, not the server order', () => {
    // No votes yet, but the head is already diversified: the server's first 12
    // cards are all kitchen items, so the on-screen list interleaves them.
    // Measuring a movement against the server index is what produced "moved up
    // 116 spots" for a card that never left the third slot.
    const results = Array.from({ length: 24 }, (_, index) =>
      index < 12
        ? ranked(`k${index}`, `Kitchen Item ${index}`, 'Cuisinart', 20 + index)
        : ranked(`h${index}`, `Wireless Headphones ${index}`, 'Sony', 199 + index)
    );
    const shown = personaliseRanked(results, null);
    const shownIds = shown.items.map((item) => item.product.canonicalId);
    const target = shownIds.find(
      (id, position) =>
        position < 12 && results.findIndex((entry) => entry.product.canonicalId === id) >= 12
    );
    expect(target).toBeTruthy();
    const serverPosition = results.findIndex((entry) => entry.product.canonicalId === target);
    const shownPosition = shownIds.indexOf(target ?? '');
    expect(shownPosition).toBeLessThan(serverPosition);

    const liked = recordVote(
      emptyLedger(),
      facetsFor({ id: target ?? '', name: 'Wireless Headphones', brand: 'Sony' }),
      'up',
      { now: NOW }
    );
    const vector = buildTasteVector(liked, undefined, { now: NOW });
    const outcome = personaliseRanked(results, vector, { previousOrder: shownIds });

    expect(outcome.movements.find((movement) => movement.id === target)).toMatchObject({
      from: shownPosition,
      to: 0,
      direction: 'up',
    });
  });

  it('claims no movement for a card the previous list never showed', () => {
    const results = [
      ranked('a', 'Wireless Headphones', 'Sony', 199),
      ranked('b', 'Stainless Toaster', 'Cuisinart', 49),
    ];
    const outcome = personaliseRanked(results, null, { previousOrder: ['b'] });
    // `a` has no place in the baseline, so there is nothing true to say about
    // how far it moved — silence beats a number derived from the server order.
    expect(outcome.movements.find((movement) => movement.id === 'a')).toBeUndefined();
  });

  it('hides a downvoted product and keeps the rest in order', () => {    const disliked = recordVote(
      emptyLedger(),
      facetsFor({ id: 'b', name: 'Stainless Toaster' }),
      'down',
      { now: NOW }
    );
    const vector = buildTasteVector(disliked, undefined, { now: NOW });
    const results = [
      ranked('a', 'Wireless Headphones', 'Sony', 199),
      ranked('b', 'Stainless Toaster', 'Cuisinart', 49),
      ranked('c', 'Blender', 'Ninja', 89),
    ];
    const outcome = personaliseRanked(results, vector);
    expect(outcome.items.map((item) => item.product.canonicalId)).toEqual(['a', 'c']);
    expect(outcome.hidden).toEqual(['b']);
  });

  it('honours an explicit sort: no reordering, but the vote still hides', () => {
    let ledger = recordVote(
      emptyLedger(),
      facetsFor({ id: 'a', name: 'Wireless Headphones', brand: 'Sony' }),
      'up',
      { now: NOW }
    );
    ledger = recordVote(ledger, facetsFor({ id: 'c', name: 'Blender' }), 'down', { now: NOW });
    const vector = buildTasteVector(ledger, undefined, { now: NOW });
    const results = [
      ranked('a', 'Wireless Headphones', 'Sony', 199),
      ranked('b', 'Stainless Toaster', 'Cuisinart', 49),
      ranked('c', 'Blender', 'Ninja', 89),
    ];
    const outcome = personaliseRanked(results, vector, { reorder: false });
    expect(outcome.items.map((item) => item.product.canonicalId)).toEqual(['a', 'b']);
    expect(outcome.movements).toHaveLength(0);
  });

  it('is deterministic across runs with identical inputs', () => {
    const ledger = recordVote(
      emptyLedger(),
      facetsFor({ id: 'seed', name: 'Wireless Headphones', brand: 'Sony' }),
      'up',
      { now: NOW }
    );
    const vector = buildTasteVector(ledger, undefined, { now: NOW });
    const build = () => [
      unified('1', 'Wireless Headphones', 'Sony', 199),
      unified('2', 'Bluetooth Headphones', 'JBL', 99),
      unified('3', 'Toaster', 'Cuisinart', 49),
    ];
    const first = personaliseUnified(build(), vector).items.map((item) => item.id);
    const second = personaliseUnified(build(), vector).items.map((item) => item.id);
    expect(first).toEqual(second);
  });

  it('hides a whole product type once it has two downvotes, and says which', () => {
    const rug = (id: string) => facetsFor({ id, name: 'Washable Area Rug 5x7', price: 79 });
    let ledger = recordVote(emptyLedger(), rug('r1'), 'down', { now: NOW });
    ledger = recordVote(ledger, rug('r2'), 'down', { now: NOW });
    const vector = buildTasteVector(ledger, undefined, { now: NOW });

    const products = [
      unified('r1', 'Washable Area Rug 5x7', 'nuLOOM', 79),
      unified('r2', 'Shag Area Rug 8x10', 'Safavieh', 149),
      unified('r3', 'Vintage Distressed Area Rug', 'nuLOOM', 99),
      unified('lamp', 'Ceramic Table Lamp', 'Threshold', 39),
    ];
    const outcome = personaliseUnified(products, vector);
    // Both voted rugs AND the sibling rug are gone: one product downvote must
    // not leave three more of the same thing on the shelf.
    expect(outcome.hidden.sort()).toEqual(['r1', 'r2', 'r3']);
    expect(outcome.items.map((item) => item.id)).toEqual(['lamp']);
    expect(outcome.suppressions).toHaveLength(1);
    expect(outcome.suppressions[0]).toMatchObject({ dimension: 'type', key: 'rugs', label: 'rugs' });
  });

  it('a single downvote hides one card and leaves the rest of the type visible', () => {
    const ledger = recordVote(
      emptyLedger(),
      facetsFor({ id: 'r1', name: 'Washable Area Rug 5x7', price: 79 }),
      'down',
      { now: NOW }
    );
    const vector = buildTasteVector(ledger, undefined, { now: NOW });
    const products = [
      unified('r1', 'Washable Area Rug 5x7', 'nuLOOM', 79),
      unified('r2', 'Shag Area Rug 8x10', 'Safavieh', 149),
    ];
    const outcome = personaliseUnified(products, vector);
    expect(outcome.hidden).toEqual(['r1']);
    expect(outcome.items.map((item) => item.id)).toEqual(['r2']);
    expect(outcome.suppressions).toEqual([]);
  });

  it('renumbers ranks after a hide so the badges never skip', () => {
    const ledger = recordVote(
      emptyLedger(),
      facetsFor({ id: 'b', name: 'Stainless Toaster' }),
      'down',
      { now: NOW }
    );
    const vector = buildTasteVector(ledger, undefined, { now: NOW });
    const results = [
      ranked('a', 'Wireless Headphones', 'Sony', 199),
      ranked('b', 'Stainless Toaster', 'Cuisinart', 49),
      ranked('c', 'Ceramic Table Lamp', 'Threshold', 39),
    ];
    const outcome = personaliseRanked(results, vector, { reorder: false });
    expect(outcome.items.map((item) => item.rank)).toEqual([1, 2]);
    expect(outcome.items.map((item) => item.product.canonicalId)).toEqual(['a', 'c']);
  });
});

describe('Taste re-rank — diversity of the visible head', () => {
  // The reported bug: one headphones vote turned a 60-item electronics page
  // into a wall of headphones, because affinity alone sorts every headphone
  // above every laptop.
  const headphones = Array.from({ length: 20 }, (_, index) =>
    ranked(`hp-${index}`, `Wireless Noise Cancelling Headphones ${index}`, 'Soundcore', 99 + index)
  );
  const laptops = Array.from({ length: 4 }, (_, index) =>
    ranked(`lap-${index}`, `Windows 11 Laptop ${index}`, 'Vaio', 499 + index)
  );
  const page = [...headphones, ...laptops];

  const headphoneLover = buildTasteVector(
    recordVote(
      emptyLedger(),
      facetsFor({ id: 'liked-hp', name: 'AirPods Pro 3', brand: 'Apple', price: 149 }),
      'up',
      { now: NOW }
    ),
    undefined,
    { now: NOW }
  );

  it('stops one product type from owning the visible head', () => {
    // Without a vote the head is whatever the server sent; with the vote every
    // headphone sorts above every laptop, so the head was 12 of 12 headphones.
    const { items } = personaliseRanked(page, headphoneLover);
    const headIds = items.slice(0, 12).map((entry) => entry.product.canonicalId);
    expect(headIds.filter((id) => id.startsWith('hp-')).length).toBeLessThan(12);
    expect(headIds.some((id) => id.startsWith('lap-'))).toBe(true);
  });

  it('holds a mixed page to three cards per type at the top', () => {
    const mixed = [
      ...Array.from({ length: 5 }, (_, i) => ranked(`m-hp-${i}`, `Wireless Bluetooth Headphones ${i}`, 'Skullcandy', 90 + i)),
      ...Array.from({ length: 5 }, (_, i) => ranked(`m-lap-${i}`, `Windows 11 Laptop ${i}`, 'Vaio', 500 + i)),
      ...Array.from({ length: 5 }, (_, i) => ranked(`m-tab-${i}`, `Android Tablet ${i}`, 'Samsung', 300 + i)),
      ...Array.from({ length: 5 }, (_, i) => ranked(`m-phone-${i}`, `Unlocked Smartphone ${i}`, 'Motorola', 250 + i)),
      ...Array.from({ length: 5 }, (_, i) => ranked(`m-cam-${i}`, `Mirrorless Camera ${i}`, 'Canon', 700 + i)),
    ];
    const { items } = personaliseRanked(mixed, headphoneLover);
    const counts = new Map<string, number>();
    for (const entry of items.slice(0, 12)) {
      const type = entry.product.canonicalId.split('-')[1] ?? 'other';
      counts.set(type, (counts.get(type) ?? 0) + 1);
    }
    for (const [, count] of counts) expect(count).toBeLessThanOrEqual(3);
    // Interleaved, not stacked: five types share the twelve slots.
    expect(counts.size).toBe(5);
  });

  it('keeps every card — the cap reorders, it never drops supply', () => {
    const { items, hidden } = personaliseRanked(page, headphoneLover);
    expect(items).toHaveLength(page.length);
    expect(hidden).toEqual([]);
  });

  it('never shows one card twice when a liked product sits mid-bucket', () => {
    // The reported duplicate key: a 12-card row of near-identical earbuds, the
    // shopper upvotes one that is not at the front. Its explicit-up affinity is
    // not enough to lift it to the top of the bucket, so the prefill put it on
    // screen and the bucket cursor then landed on the same entry again.
    const row = Array.from({ length: 12 }, (_, i) =>
      unified(`bestbuy-64${1000 + i}`, `Wireless Noise Cancelling Headphones ${i}`, 'JBL', 59 + i)
    );
    const likedId = row[9].id;
    const vector = buildTasteVector(
      recordVote(
        emptyLedger(),
        facetsFor({ id: likedId, name: row[9].name, brand: 'JBL', price: 68 }),
        'up',
        { now: NOW }
      ),
      undefined,
      { now: NOW }
    );

    const { items } = personaliseUnified(row, vector);
    const ids = items.map((entry) => entry.id);
    expect(ids.filter((id) => id === likedId)).toHaveLength(1);
    expect(ids).toHaveLength(row.length);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('lets an explicitly liked product lead even when its type is capped', () => {
    const liked = ranked('hp-liked', 'Crusher ANC 2 Headphones', 'Skullcandy', 129);
    const withLiked = [liked, ...headphones, ...laptops];
    const vector = buildTasteVector(
      recordVote(
        emptyLedger(),
        facetsFor({ id: 'hp-liked', name: 'Crusher ANC 2 Headphones', brand: 'Skullcandy', price: 129 }),
        'up',
        { now: NOW }
      ),
      undefined,
      { now: NOW }
    );
    const { items } = personaliseRanked(withLiked, vector);
    expect(items[0]?.product.canonicalId).toBe('hp-liked');
  });
});
