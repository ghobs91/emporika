'use client';

// ── Wishlist boards hook ────────────────────────────────────────────────
//
// `useSyncExternalStore` over the localStorage-backed store, so the server
// render and first client render agree (no boards) and saved boards appear on
// the next paint. Mutations are wrapped here so components never touch the
// storage adapter directly.

import { useCallback, useSyncExternalStore } from 'react';
import {
  deleteBoard,
  dropItemFromBoard,
  getBoardsServerSnapshot,
  getBoardsSnapshot,
  moveBoardItem,
  renameBoardById,
  saveItemToBoard,
  startBoard,
  startBoardWithItem,
  subscribeBoards,
  updateBoardItemNote,
} from '@/lib/boards';
import type { BoardItemDraft } from '@/search/boards';

const emptySubscribe = () => () => {};

/** False during SSR and the hydration render, true once the browser snapshot is authoritative. */
export function useBoardsHydrated(): boolean {
  return useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );
}

export function useBoards() {
  const boards = useSyncExternalStore(
    subscribeBoards,
    getBoardsSnapshot,
    getBoardsServerSnapshot
  );

  const create = useCallback((name: string) => startBoard(name), []);

  const createWithItem = useCallback((name: string, draft: BoardItemDraft) => {
    return startBoardWithItem(name, draft);
  }, []);

  const addItem = useCallback((boardId: string, draft: BoardItemDraft) => {
    return saveItemToBoard(boardId, draft);
  }, []);

  const removeItem = useCallback((boardId: string, productId: string) => {
    return dropItemFromBoard(boardId, productId);
  }, []);

  const setNote = useCallback((boardId: string, productId: string, note: string) => {
    return updateBoardItemNote(boardId, productId, note);
  }, []);

  const rename = useCallback((boardId: string, name: string) => {
    return renameBoardById(boardId, name);
  }, []);

  const remove = useCallback((boardId: string) => deleteBoard(boardId), []);

  const moveItem = useCallback(
    (productId: string, fromBoardId: string, toBoardId: string) =>
      moveBoardItem(productId, fromBoardId, toBoardId),
    []
  );

  return {
    boards,
    create,
    createWithItem,
    addItem,
    removeItem,
    setNote,
    rename,
    remove,
    moveItem,
  };
}
