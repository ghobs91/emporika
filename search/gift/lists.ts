// ── Gift lists: saved products, grouped ─────────────────────────────────
//
// A gift list is a shopper's own shortlist: the things they saw in a gift
// guide or in Gift Genie and wanted to come back to. It is a *snapshot*, not
// a live cart — price and availability are frozen at the moment the item was
// added, so a list never claims a price the retailer has since changed.
//
// Everything in this module is pure and client-safe: storage lives in
// `lib/gift-lists.ts`, and the sharing format is a URL fragment so a list can
// be handed to someone else without a server ever holding it.

import { z } from 'zod';
import { PROVIDER_IDS } from './recipient-schema';

export const GIFT_LIST_LIMITS = {
  /** Enough for a family's worth of occasions without a management UI. */
  maxLists: 20,
  maxItems: 60,
  /** Items encoded into a share link. Longer links get truncated by chat apps. */
  maxSharedItems: 20,
  maxNameLength: 40,
  maxNoteLength: 140,
} as const;

/** A saved product, frozen at the moment it was added. */
export const giftListItemSchema = z.object({
  /** Retailer-independent product identity; the de-duplication key. */
  canonicalId: z.string().min(1).max(400),
  title: z.string().min(1).max(400),
  url: z.string().min(1).max(2000),
  provider: z.enum(PROVIDER_IDS),
  price: z.number().nonnegative().max(1_000_000).optional(),
  currency: z.string().min(1).max(8).optional(),
  imageUrl: z.string().max(2000).optional(),
  /** The shopper's own words ("she already has this one"). */
  note: z.string().max(GIFT_LIST_LIMITS.maxNoteLength).optional(),
  addedAt: z.number().int().nonnegative(),
});

export type GiftListItem = z.infer<typeof giftListItemSchema>;

export const giftListSchema = z.object({
  id: z.string().min(1).max(60),
  name: z.string().min(1).max(GIFT_LIST_LIMITS.maxNameLength),
  items: z.array(giftListItemSchema).max(GIFT_LIST_LIMITS.maxItems),
  /** Set when the list was started for a saved recipient. */
  recipientId: z.string().max(60).optional(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});

export type GiftList = z.infer<typeof giftListSchema>;

export function newListId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `l-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function cleanName(name: string, fallback = 'Untitled list'): string {
  const trimmed = name.trim().slice(0, GIFT_LIST_LIMITS.maxNameLength);
  return trimmed.length > 0 ? trimmed : fallback;
}

/** Drop anything that no longer validates, preserving order. */
export function sanitizeLists(raw: unknown): GiftList[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((entry) => giftListSchema.safeParse(entry).success)
    .slice(0, GIFT_LIST_LIMITS.maxLists) as GiftList[];
}

export function createList(
  name: string,
  now = Date.now(),
  recipientId?: string
): GiftList {
  return {
    id: newListId(),
    name: cleanName(name),
    items: [],
    ...(recipientId ? { recipientId } : {}),
    createdAt: now,
    updatedAt: now,
  };
}

export interface ItemDraft {
  canonicalId: string;
  title: string;
  url: string;
  provider: GiftListItem['provider'];
  price?: number;
  currency?: string;
  imageUrl?: string;
  note?: string;
}

export function createListItem(draft: ItemDraft, now = Date.now()): GiftListItem {
  return {
    canonicalId: draft.canonicalId,
    title: draft.title.trim().slice(0, 400),
    url: draft.url,
    provider: draft.provider,
    ...(draft.price !== undefined && Number.isFinite(draft.price) && draft.price >= 0
      ? { price: draft.price }
      : {}),
    ...(draft.currency ? { currency: draft.currency } : {}),
    ...(draft.imageUrl ? { imageUrl: draft.imageUrl } : {}),
    ...(draft.note ? { note: draft.note.slice(0, GIFT_LIST_LIMITS.maxNoteLength) } : {}),
    addedAt: now,
  };
}

/**
 * Add an item. Adding something already on the list is a no-op rather than a
 * duplicate — and it must not refresh `addedAt`, or the newest item in the
 * list would silently stop being the newest.
 */
export function addToList(list: GiftList, item: GiftListItem, now = Date.now()): GiftList {
  if (list.items.some((entry) => entry.canonicalId === item.canonicalId)) return list;
  if (list.items.length >= GIFT_LIST_LIMITS.maxItems) return list;
  return { ...list, items: [item, ...list.items], updatedAt: now };
}

export function removeFromList(list: GiftList, canonicalId: string, now = Date.now()): GiftList {
  if (!list.items.some((entry) => entry.canonicalId === canonicalId)) return list;
  return {
    ...list,
    items: list.items.filter((entry) => entry.canonicalId !== canonicalId),
    updatedAt: now,
  };
}

export function setItemNote(
  list: GiftList,
  canonicalId: string,
  note: string,
  now = Date.now()
): GiftList {
  const trimmed = note.trim().slice(0, GIFT_LIST_LIMITS.maxNoteLength);
  let changed = false;
  const items = list.items.map((entry) => {
    if (entry.canonicalId !== canonicalId) return entry;
    // Rebuild the entry without the old note so clearing it actually removes
    // the key rather than storing an empty string.
    const rest: Omit<GiftListItem, 'note'> & { note?: string } = { ...entry };
    delete rest.note;
    changed = true;
    return trimmed.length > 0 ? { ...rest, note: trimmed } : rest;
  });
  return changed ? { ...list, items, updatedAt: now } : list;
}

export function renameList(list: GiftList, name: string, now = Date.now()): GiftList {
  const next = cleanName(name, list.name);
  if (next === list.name) return list;
  return { ...list, name: next, updatedAt: now };
}

export function upsertList(lists: GiftList[], list: GiftList): GiftList[] {
  const existing = lists.findIndex((entry) => entry.id === list.id);
  if (existing === -1) return [list, ...lists].slice(0, GIFT_LIST_LIMITS.maxLists);
  return lists.map((entry) => (entry.id === list.id ? list : entry));
}

export function removeList(lists: GiftList[], id: string): GiftList[] {
  return lists.filter((entry) => entry.id !== id);
}

/** Lists that already contain this product — drives the "saved to" indicator. */
export function listsContaining(lists: GiftList[], canonicalId: string): GiftList[] {
  return lists.filter((entry) => entry.items.some((item) => item.canonicalId === canonicalId));
}

export function listTotal(list: GiftList): { total: number; currency?: string } {
  const priced = list.items.filter((item) => item.price !== undefined);
  if (priced.length === 0) return { total: 0 };
  return {
    total: priced.reduce((sum, item) => sum + (item.price ?? 0), 0),
    currency: priced[0]?.currency,
  };
}

// ── Sharing ────────────────────────────────────────────────────────────
//
// A shared list is a link, not an upload: the list is compressed to a
// URL-safe payload the recipient's browser can render, which keeps the
// promise that Emporika never stores a shopper's plans on a server. Links are
// deliberately lossy — notes, images and recipient linkage are dropped, and
// only the first `maxSharedItems` products travel.

interface SharedItem {
  i: string; // canonical id
  t: string; // title
  u: string; // url
  p: string; // provider
  c?: number; // price
  b?: string; // currency
}

export interface SharedList {
  name: string;
  items: SharedItem[];
}

function toBase64Url(text: string): string | null {
  try {
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    const encoded = btoa(binary);
    return encoded.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  } catch {
    return null;
  }
}

function fromBase64Url(payload: string): string | null {
  try {
    const padded = payload.replace(/-/g, '+').replace(/_/g, '/');
    const withPadding = padded + '='.repeat((4 - (padded.length % 4)) % 4);
    const binary = atob(withPadding);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

export function encodeSharedList(list: GiftList): string | null {
  const payload: SharedList = {
    name: list.name,
    items: list.items.slice(0, GIFT_LIST_LIMITS.maxSharedItems).map((item) => ({
      i: item.canonicalId,
      t: item.title,
      u: item.url,
      p: item.provider,
      ...(item.price !== undefined ? { c: item.price } : {}),
      ...(item.currency ? { b: item.currency } : {}),
    })),
  };
  return toBase64Url(JSON.stringify(payload));
}

const sharedItemSchema = z.object({
  i: z.string().min(1).max(400),
  t: z.string().min(1).max(400),
  u: z.string().min(1).max(2000),
  p: z.enum(PROVIDER_IDS),
  c: z.number().nonnegative().max(1_000_000).optional(),
  b: z.string().max(8).optional(),
});

const sharedListSchema = z.object({
  name: z.string().min(1).max(GIFT_LIST_LIMITS.maxNameLength),
  items: z.array(sharedItemSchema).min(1).max(GIFT_LIST_LIMITS.maxSharedItems),
});

/** Validate an inbound share payload. Anything malformed returns null. */
export function decodeSharedList(payload: string): { name: string; items: ItemDraft[] } | null {
  const json = fromBase64Url(payload);
  if (!json) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  const result = sharedListSchema.safeParse(parsed);
  if (!result.success) return null;
  return {
    name: result.data.name,
    items: result.data.items.map((item) => ({
      canonicalId: item.i,
      title: item.t,
      url: item.u,
      provider: item.p,
      ...(item.c !== undefined ? { price: item.c } : {}),
      ...(item.b ? { currency: item.b } : {}),
    })),
  };
}

/** Import a shared list as a new local list, preserving the sender's ordering. */
export function importSharedList(
  shared: { name: string; items: ItemDraft[] },
  now = Date.now()
): GiftList {
  const list = createList(shared.name, now);
  return {
    ...list,
    items: shared.items
      .slice(0, GIFT_LIST_LIMITS.maxItems)
      .map((item) => createListItem(item, now)),
  };
}
