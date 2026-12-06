// ── Gift list rules ─────────────────────────────────────────────────────
//
// A list is a snapshot of things the shopper wants to come back to. These
// tests pin the rules that keep it honest: no duplicates, no silent price
// refresh, bounded size, and a share link that cannot smuggle in a payload
// the importer would trust blindly.

import { describe, it, expect } from 'vitest';
import {
  GIFT_LIST_LIMITS,
  addToList,
  createList,
  createListItem,
  decodeSharedList,
  encodeSharedList,
  importSharedList,
  listTotal,
  listsContaining,
  removeFromList,
  removeList,
  renameList,
  sanitizeLists,
  setItemNote,
  upsertList,
  type GiftList,
} from '@/search/gift/lists';

const draft = (id: string, overrides: Partial<Parameters<typeof createListItem>[0]> = {}) => ({
  canonicalId: id,
  title: `Product ${id}`,
  url: `https://example.com/${id}`,
  provider: 'ebay' as const,
  price: 20,
  currency: 'USD',
  ...overrides,
});

const listWith = (items: string[] = []): GiftList => {
  let list = createList('Birthday', 1000);
  for (const id of items) list = addToList(list, createListItem(draft(id), 1000), 1000);
  return list;
};

describe('createList / renameList', () => {
  it('trims the name and falls back when it is blank', () => {
    expect(createList('  Mum  ').name).toBe('Mum');
    expect(createList('   ').name).toBe('Untitled list');
  });

  it('caps the name so a pasted paragraph cannot break the layout', () => {
    expect(createList('x'.repeat(200)).name).toHaveLength(GIFT_LIST_LIMITS.maxNameLength);
  });

  it('keeps the old name when renaming to nothing', () => {
    const list = createList('Birthday');
    expect(renameList(list, '   ').name).toBe('Birthday');
  });

  it('does not bump updatedAt when the name is unchanged', () => {
    const list = createList('Birthday', 1000);
    expect(renameList(list, 'Birthday', 5000).updatedAt).toBe(1000);
  });
});

describe('addToList / removeFromList', () => {
  it('puts new items first', () => {
    const list = listWith(['a', 'b']);
    expect(list.items.map((item) => item.canonicalId)).toEqual(['b', 'a']);
  });

  it('ignores a duplicate rather than storing it twice', () => {
    const list = listWith(['a']);
    const again = addToList(list, createListItem(draft('a', { price: 9 }), 9000), 9000);
    expect(again).toBe(list);
    expect(again.updatedAt).toBe(1000);
  });

  it('stops at the item cap instead of growing without bound', () => {
    let list = createList('Big');
    for (let index = 0; index < GIFT_LIST_LIMITS.maxItems + 5; index += 1) {
      list = addToList(list, createListItem(draft(`id-${index}`)));
    }
    expect(list.items).toHaveLength(GIFT_LIST_LIMITS.maxItems);
  });

  it('removes only the named item and leaves the rest untouched', () => {
    const list = listWith(['a', 'b', 'c']);
    const next = removeFromList(list, 'b', 2000);
    expect(next.items.map((item) => item.canonicalId)).toEqual(['c', 'a']);
    expect(next.updatedAt).toBe(2000);
  });

  it('is a no-op when the item is not on the list', () => {
    const list = listWith(['a']);
    expect(removeFromList(list, 'missing', 2000)).toBe(list);
  });
});

describe('notes', () => {
  it('stores a trimmed note and clears it when emptied', () => {
    const list = listWith(['a']);
    const noted = setItemNote(list, 'a', '  she has this  ', 2000);
    expect(noted.items[0].note).toBe('she has this');
    const cleared = setItemNote(noted, 'a', '   ', 3000);
    expect(cleared.items[0].note).toBeUndefined();
    expect(cleared.items[0].price).toBe(20);
  });

  it('caps the note length', () => {
    const list = setItemNote(listWith(['a']), 'a', 'y'.repeat(400));
    expect(list.items[0].note).toHaveLength(GIFT_LIST_LIMITS.maxNoteLength);
  });
});

describe('item snapshots', () => {
  it('drops a non-finite price rather than storing NaN', () => {
    expect(createListItem(draft('a', { price: Number.NaN })).price).toBeUndefined();
  });

  it('keeps price and currency frozen at add time', () => {
    const list = listWith(['a']);
    expect(list.items[0].price).toBe(20);
    expect(list.items[0].currency).toBe('USD');
  });
});

describe('sanitizeLists', () => {
  it('drops malformed entries and keeps valid ones', () => {
    const valid = listWith(['a']);
    const raw = [valid, { id: 'broken' }, null, 'nope'];
    expect(sanitizeLists(raw)).toHaveLength(1);
    expect(sanitizeLists(raw)[0].id).toBe(valid.id);
  });

  it('rejects an unknown retailer id', () => {
    const list = listWith(['a']);
    const tampered = { ...list, items: [{ ...list.items[0], provider: 'wish' }] };
    expect(sanitizeLists([tampered])).toHaveLength(0);
  });

  it('returns an empty list for a non-array payload', () => {
    expect(sanitizeLists({})).toEqual([]);
    expect(sanitizeLists(undefined)).toEqual([]);
  });
});

describe('upsertList / removeList', () => {
  it('replaces in place instead of duplicating', () => {
    const a = createList('A', 1);
    const b = createList('B', 2);
    const lists = upsertList([a, b], { ...a, name: 'A2' });
    expect(lists.map((entry) => entry.name)).toEqual(['A2', 'B']);
  });

  it('removes by id', () => {
    const a = createList('A', 1);
    const b = createList('B', 2);
    expect(removeList([a, b], a.id).map((entry) => entry.name)).toEqual(['B']);
  });
});

describe('listsContaining / listTotal', () => {
  it('finds every list holding a product', () => {
    const a = listWith(['x', 'y']);
    const b = listWith(['x']);
    expect(listsContaining([a, b], 'x')).toHaveLength(2);
    expect(listsContaining([a, b], 'y')).toHaveLength(1);
  });

  it('sums only priced items', () => {
    let list = listWith([]);
    list = addToList(list, createListItem(draft('a', { price: 20 })));
    list = addToList(list, createListItem({ ...draft('b'), price: undefined }));
    expect(listTotal(list)).toEqual({ total: 20, currency: 'USD' });
  });
});

describe('share links', () => {
  it('round-trips a list through the URL payload', () => {
    const list = listWith(['a', 'b']);
    const payload = encodeSharedList(list);
    expect(payload).not.toBeNull();
    const decoded = decodeSharedList(payload ?? '');
    expect(decoded?.name).toBe('Birthday');
    expect(decoded?.items.map((item) => item.canonicalId)).toEqual(['b', 'a']);
    expect(decoded?.items[0].price).toBe(20);
  });

  it('produces a URL-safe payload', () => {
    const payload = encodeSharedList(listWith(['a'])) ?? '';
    expect(payload).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it('carries at most the sharing cap and drops notes and images', () => {
    let list = createList('Many');
    for (let index = 0; index < GIFT_LIST_LIMITS.maxSharedItems + 10; index += 1) {
      list = addToList(
        list,
        createListItem({ ...draft(`id-${index}`), note: 'private', imageUrl: 'https://img/x.jpg' })
      );
    }
    const decoded = decodeSharedList(encodeSharedList(list) ?? '');
    expect(decoded?.items).toHaveLength(GIFT_LIST_LIMITS.maxSharedItems);
    expect(decoded?.items[0].note).toBeUndefined();
    expect(decoded?.items[0].imageUrl).toBeUndefined();
  });

  it('refuses a payload that is not a valid list', () => {
    expect(decodeSharedList('not-base64!!')).toBeNull();
    expect(decodeSharedList(btoa(JSON.stringify({ name: 'x', items: [] })))).toBeNull();
    expect(
      decodeSharedList(btoa(JSON.stringify({ name: 'x', items: [{ i: 'a', t: 'a', u: 'u', p: 'wish' }] })))
    ).toBeNull();
    expect(decodeSharedList('')).toBeNull();
  });

  it('imports as a new local list with fresh ids and timestamps', () => {
    const shared = decodeSharedList(encodeSharedList(listWith(['a', 'b'])) ?? '');
    const imported = importSharedList(shared!, 7000);
    expect(imported.name).toBe('Birthday');
    expect(imported.createdAt).toBe(7000);
    expect(imported.items.map((item) => item.addedAt)).toEqual([7000, 7000]);
    expect(imported.items[0].note).toBeUndefined();
  });
});
