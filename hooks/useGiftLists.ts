'use client';

// ── Gift lists hook ─────────────────────────────────────────────────────
//
// `useSyncExternalStore` over the localStorage-backed store, so the server
// render and first client render agree (no lists) and saved lists appear on
// the next paint. Mutations are wrapped here so components never touch the
// storage adapter directly.

import { useCallback, useSyncExternalStore } from 'react';
import {
  addImportedList,
  deleteList,
  dropItemFromList,
  getListsServerSnapshot,
  getListsSnapshot,
  saveItemToList,
  startList,
  subscribeLists,
  updateItemNote,
  updateListName,
} from '@/lib/gift-lists';
import type { ItemDraft } from '@/search/gift/lists';

export function useGiftLists() {
  const lists = useSyncExternalStore(subscribeLists, getListsSnapshot, getListsServerSnapshot);

  const create = useCallback((name: string, recipientId?: string) => startList(name, recipientId), []);

  const addItem = useCallback((listId: string, draft: ItemDraft) => saveItemToList(listId, draft), []);

  const removeItem = useCallback((listId: string, canonicalId: string) => dropItemFromList(listId, canonicalId), []);

  const setNote = useCallback((listId: string, canonicalId: string, note: string) => updateItemNote(listId, canonicalId, note), []);

  const rename = useCallback((listId: string, name: string) => updateListName(listId, name), []);

  const remove = useCallback((listId: string) => deleteList(listId), []);

  const importShared = useCallback((shared: { name: string; items: ItemDraft[] }) => addImportedList(shared), []);

  return { lists, create, addItem, removeItem, setNote, rename, remove, importShared };
}
