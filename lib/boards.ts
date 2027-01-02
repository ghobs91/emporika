// ── Wishlist boards: client persistence ─────────────────────────────────
//
// Same contract as `lib/gift-lists.ts`: a localStorage-backed store the UI
// subscribes to with `useSyncExternalStore`, with a referentially stable
// snapshot so re-renders cannot loop. Nothing here talks to a server — a board
// is the shopper's own collection and never leaves the browser.

import type { UnifiedProduct } from '@/types/unified';
import {
  BOARD_LIMITS,
  addItemToBoard,
  createBoard,
  createBoardItem,
  moveItemBetweenBoards,
  removeBoard,
  removeItemFromBoard,
  renameBoard,
  sanitizeBoards,
  setBoardItemNote,
  upsertBoard,
  type Board,
  type BoardItem,
  type BoardItemDraft,
  type BoardSource,
} from '@/search/boards';

const STORAGE_KEY = 'emporika-boards:v1';

const EMPTY: Board[] = [];

let cachedRaw: string | null = null;
let cachedList: Board[] = EMPTY;
const listeners = new Set<() => void>();

function readRaw(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function subscribeBoards(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notify(): void {
  for (const listener of listeners) listener();
}

export function getBoardsSnapshot(): Board[] {
  const raw = readRaw();
  if (raw === cachedRaw) return cachedList;

  cachedRaw = raw;
  if (raw === null) {
    cachedList = EMPTY;
    return cachedList;
  }
  try {
    cachedList = sanitizeBoards(JSON.parse(raw));
  } catch {
    cachedList = EMPTY;
  }
  return cachedList;
}

export function getBoardsServerSnapshot(): Board[] {
  return EMPTY;
}

export function saveBoards(boards: Board[]): Board[] {
  const sanitized = sanitizeBoards(boards);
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

// ── Product ⇄ snapshot conversion ──────────────────────────────────────

/** Narrow a product to the fields a board stores, or null when it cannot. */
export function toBoardItemDraft(product: UnifiedProduct): BoardItemDraft | null {
  if (!product.id || !product.name) return null;
  return {
    productId: product.id,
    name: product.name,
    url: product.productUrl ?? '',
    source: product.source as BoardSource,
    ...(product.image ? { image: product.image } : {}),
    ...(typeof product.price === 'number' ? { price: product.price } : {}),
    ...(typeof product.originalPrice === 'number'
      ? { originalPrice: product.originalPrice }
      : {}),
    ...(product.brand ? { brand: product.brand } : {}),
    ...(product.sellerName ? { sellerName: product.sellerName } : {}),
    ...(product.sellerDomain ? { sellerDomain: product.sellerDomain } : {}),
    ...(typeof product.customerRating === 'number'
      ? { customerRating: product.customerRating }
      : {}),
    ...(typeof product.reviewCount === 'number' ? { reviewCount: product.reviewCount } : {}),
    ...(product.condition ? { condition: product.condition } : {}),
    ...(typeof product.freeShipping === 'boolean'
      ? { freeShipping: product.freeShipping }
      : {}),
    ...(typeof product.shippingCost === 'number' ? { shippingCost: product.shippingCost } : {}),
  };
}

/** Rebuild a renderable product from the frozen snapshot on a board. */
export function boardItemToUnified(item: BoardItem): UnifiedProduct {
  return {
    id: item.productId,
    name: item.name,
    image: item.image ?? '',
    productUrl: item.url,
    source: item.source,
    ...(item.price !== undefined ? { price: item.price } : {}),
    ...(item.originalPrice !== undefined ? { originalPrice: item.originalPrice } : {}),
    ...(item.brand ? { brand: item.brand } : {}),
    ...(item.sellerName ? { sellerName: item.sellerName } : {}),
    ...(item.sellerDomain ? { sellerDomain: item.sellerDomain } : {}),
    ...(item.customerRating !== undefined ? { customerRating: item.customerRating } : {}),
    ...(item.reviewCount !== undefined ? { reviewCount: item.reviewCount } : {}),
    ...(item.condition ? { condition: item.condition } : {}),
    ...(item.freeShipping !== undefined ? { freeShipping: item.freeShipping } : {}),
    ...(item.shippingCost !== undefined ? { shippingCost: item.shippingCost } : {}),
  };
}

// ── Mutations ──────────────────────────────────────────────────────────
//
// Each one loads, mutates, saves and returns the result, so callers never
// have to remember the order.

export function startBoard(name: string): Board {
  const board = createBoard(name);
  saveBoards(upsertBoard(getBoardsSnapshot(), board));
  return board;
}

/** Create a board and put a product on it in one save. */
export function startBoardWithItem(
  name: string,
  draft: BoardItemDraft
): { board: Board | null; saved: boolean } {
  const boards = getBoardsSnapshot();
  if (boards.length >= BOARD_LIMITS.maxBoards) return { board: null, saved: false };
  let board = createBoard(name);
  const item = createBoardItem(draft);
  const next = addItemToBoard(board, item);
  const saved = next !== board;
  board = next;
  saveBoards(upsertBoard(boards, board));
  return { board, saved };
}

/**
 * Save a product to a board. Returns `{ saved: false }` when the board already
 * holds it (or is full) — the UI shows "already saved" instead of pretending
 * it worked.
 */
export function saveItemToBoard(
  boardId: string,
  draft: BoardItemDraft
): { board: Board | null; saved: boolean } {
  const boards = getBoardsSnapshot();
  const target = boards.find((entry) => entry.id === boardId);
  if (!target) return { board: null, saved: false };

  const item = createBoardItem(draft);
  const next = addItemToBoard(target, item);
  const saved = next !== target;
  if (saved) saveBoards(upsertBoard(boards, next));
  return { board: next, saved };
}

export function dropItemFromBoard(boardId: string, productId: string): Board | null {
  const boards = getBoardsSnapshot();
  const target = boards.find((entry) => entry.id === boardId);
  if (!target) return null;
  const next = removeItemFromBoard(target, productId);
  if (next === target) return target;
  saveBoards(upsertBoard(boards, next));
  return next;
}

export function updateBoardItemNote(
  boardId: string,
  productId: string,
  note: string
): Board | null {
  const boards = getBoardsSnapshot();
  const target = boards.find((entry) => entry.id === boardId);
  if (!target) return null;
  const next = setBoardItemNote(target, productId, note);
  if (next === target) return target;
  saveBoards(upsertBoard(boards, next));
  return next;
}

export function renameBoardById(boardId: string, name: string): Board | null {
  const boards = getBoardsSnapshot();
  const target = boards.find((entry) => entry.id === boardId);
  if (!target) return null;
  const next = renameBoard(target, name);
  if (next === target) return target;
  saveBoards(upsertBoard(boards, next));
  return next;
}

export function deleteBoard(boardId: string): Board[] {
  return saveBoards(removeBoard(getBoardsSnapshot(), boardId));
}

/** Move a saved product to another board by id. Returns true when it moved. */
export function moveBoardItem(
  productId: string,
  fromBoardId: string,
  toBoardId: string
): boolean {
  const boards = getBoardsSnapshot();
  const next = moveItemBetweenBoards(boards, productId, fromBoardId, toBoardId);
  if (next === boards) return false;
  saveBoards(next);
  return true;
}

// Re-exported so component code has one import for the stored product shape.
export type { Board, BoardItem, BoardItemDraft };
