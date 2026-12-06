// ── Gift lists: client persistence ──────────────────────────────────────
//
// Same contract as `lib/gift-recipients.ts`: a localStorage-backed store the
// UI subscribes to with `useSyncExternalStore`, with a referentially stable
// snapshot so re-renders cannot loop. Nothing here talks to a server — a list
// is the shopper's own plan, and only an explicitly shared link carries it
// anywhere.

import {
  addToList,
  createList,
  createListItem,
  GIFT_LIST_LIMITS,
  importSharedList,
  removeFromList,
  removeList,
  renameList,
  sanitizeLists,
  setItemNote,
  upsertList,
  type GiftList,
  type ItemDraft,
} from '@/search/gift/lists';

const STORAGE_KEY = 'emporika-gift-lists:v1';

const EMPTY: GiftList[] = [];

let cachedRaw: string | null = null;
let cachedList: GiftList[] = EMPTY;
const listeners = new Set<() => void>();

function readRaw(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function subscribeLists(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notify(): void {
  for (const listener of listeners) listener();
}

export function getListsSnapshot(): GiftList[] {
  const raw = readRaw();
  if (raw === cachedRaw) return cachedList;

  cachedRaw = raw;
  if (raw === null) {
    cachedList = EMPTY;
    return cachedList;
  }
  try {
    cachedList = sanitizeLists(JSON.parse(raw));
  } catch {
    cachedList = EMPTY;
  }
  return cachedList;
}

export function getListsServerSnapshot(): GiftList[] {
  return EMPTY;
}

export function loadLists(): GiftList[] {
  return getListsSnapshot();
}

export function saveLists(lists: GiftList[]): GiftList[] {
  const sanitized = sanitizeLists(lists);
  if (typeof window === 'undefined') return sanitized;
  const serialized = JSON.stringify(sanitized);
  try {
    window.localStorage.setItem(STORAGE_KEY, serialized);
    cachedRaw = serialized;
    cachedList = sanitized;
  } catch {
    cachedList = sanitized;
  }
  notify();
  return sanitized;
}

// ── Mutations ──────────────────────────────────────────────────────────
//
// Each one loads, mutates, saves and returns the result, so callers never
// have to remember the order.

export function startList(name: string, recipientId?: string): GiftList {
  const list = createList(name, Date.now(), recipientId);
  saveLists(upsertList(getListsSnapshot(), list));
  return list;
}

/**
 * Save a product to a list. Returns `{ saved: false }` when the list already
 * holds it — the UI shows "already saved" instead of pretending it worked.
 */
export function saveItemToList(
  listId: string,
  draft: ItemDraft
): { list: GiftList | null; saved: boolean } {
  const lists = getListsSnapshot();
  const target = lists.find((entry) => entry.id === listId);
  if (!target) return { list: null, saved: false };

  const item = createListItem(draft);
  const next = addToList(target, item);
  const saved = next !== target;
  if (saved) saveLists(upsertList(lists, next));
  return { list: next, saved };
}

export function dropItemFromList(listId: string, canonicalId: string): GiftList | null {
  const lists = getListsSnapshot();
  const target = lists.find((entry) => entry.id === listId);
  if (!target) return null;
  const next = removeFromList(target, canonicalId);
  if (next === target) return target;
  saveLists(upsertList(lists, next));
  return next;
}

export function updateItemNote(listId: string, canonicalId: string, note: string): GiftList | null {
  const lists = getListsSnapshot();
  const target = lists.find((entry) => entry.id === listId);
  if (!target) return null;
  const next = setItemNote(target, canonicalId, note);
  if (next === target) return target;
  saveLists(upsertList(lists, next));
  return next;
}

export function updateListName(listId: string, name: string): GiftList | null {
  const lists = getListsSnapshot();
  const target = lists.find((entry) => entry.id === listId);
  if (!target) return null;
  const next = renameList(target, name);
  if (next === target) return target;
  saveLists(upsertList(lists, next));
  return next;
}

export function deleteList(listId: string): GiftList[] {
  const lists = removeList(getListsSnapshot(), listId);
  return saveLists(lists.slice(0, GIFT_LIST_LIMITS.maxLists));
}

/** Add a list imported from a share link. Returns null when the store is full. */
export function addImportedList(shared: { name: string; items: ItemDraft[] }): GiftList | null {
  const lists = getListsSnapshot();
  if (lists.length >= GIFT_LIST_LIMITS.maxLists) return null;
  const list = importSharedList(shared);
  saveLists(upsertList(lists, list));
  return list;
}
