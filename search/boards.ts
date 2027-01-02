// ── Wishlist boards: saved products, grouped ─────────────────────────────
//
// A board is a shopper's own collection: products they bookmarked to come
// back to later, grouped by whatever they call the board ("Living room",
// "Gift ideas for Sam", "Watches"). Like gift lists, a board is a *snapshot*,
// not a live cart — price, image and rating are frozen at the moment the
// product was saved, so a board never claims a price the retailer has since
// changed.
//
// Everything in this module is pure and client-safe: storage lives in
// `lib/boards.ts`, and the React binding in `hooks/useBoards.ts`.

import { z } from 'zod';

export const BOARD_LIMITS = {
  /** Enough for a varied wishlist without needing a management UI. */
  maxBoards: 24,
  maxItemsPerBoard: 80,
  maxNameLength: 40,
  maxNoteLength: 160,
} as const;

/**
 * The retailer sources a saved product may carry. Kept in sync with
 * `RetailerSource` in `types/unified.ts` without importing the app type here,
 * so this module stays pure.
 */
export const BOARD_SOURCES = [
  'walmart',
  'bestbuy',
  'target',
  'ebay',
  'shopify',
  'etsy',
  'amazon',
  'lowes',
  'backmarket',
  'slickdeals',
] as const;

export type BoardSource = (typeof BOARD_SOURCES)[number];

const moneySchema = z.number().finite().nonnegative().max(1_000_000);

/** A saved product, frozen at the moment it was bookmarked. */
export const boardItemSchema = z.object({
  /** Retailer-independent product identity; the de-duplication key. */
  productId: z.string().min(1).max(400),
  name: z.string().min(1).max(400),
  /** Retailer product page. May be empty when the listing has no link. */
  url: z.string().max(2000),
  source: z.enum(BOARD_SOURCES),
  image: z.string().max(2000).optional(),
  price: moneySchema.optional(),
  originalPrice: moneySchema.optional(),
  brand: z.string().max(160).optional(),
  sellerName: z.string().max(200).optional(),
  sellerDomain: z.string().max(200).optional(),
  customerRating: z.number().min(0).max(5).optional(),
  reviewCount: z.number().int().nonnegative().max(100_000_000).optional(),
  condition: z.enum(['new', 'used', 'refurbished', 'open_box']).optional(),
  freeShipping: z.boolean().optional(),
  shippingCost: moneySchema.optional(),
  /** The shopper's own words ("check back after payday", "size 9"). */
  note: z.string().max(BOARD_LIMITS.maxNoteLength).optional(),
  addedAt: z.number().int().nonnegative(),
});

export type BoardItem = z.infer<typeof boardItemSchema>;

export const boardSchema = z.object({
  id: z.string().min(1).max(60),
  name: z.string().min(1).max(BOARD_LIMITS.maxNameLength),
  items: z.array(boardItemSchema).max(BOARD_LIMITS.maxItemsPerBoard),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});

export type Board = z.infer<typeof boardSchema>;

export interface BoardItemDraft {
  productId: string;
  name: string;
  url: string;
  source: BoardSource;
  image?: string;
  price?: number;
  originalPrice?: number;
  brand?: string;
  sellerName?: string;
  sellerDomain?: string;
  customerRating?: number;
  reviewCount?: number;
  condition?: 'new' | 'used' | 'refurbished' | 'open_box';
  freeShipping?: boolean;
  shippingCost?: number;
  note?: string;
}

const boardMetaSchema = z.object({
  id: z.string().min(1).max(60),
  name: z.string().min(1).max(BOARD_LIMITS.maxNameLength),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});

export function newBoardId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `b-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function cleanName(name: string, fallback = 'Untitled board'): string {
  const trimmed = name.trim().slice(0, BOARD_LIMITS.maxNameLength);
  return trimmed.length > 0 ? trimmed : fallback;
}

function cleanOptionalString(value: string | undefined, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim().slice(0, max);
  return trimmed.length > 0 ? trimmed : undefined;
}

function validMoney(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1_000_000;
}

/**
 * Drop anything that no longer validates, preserving order.
 *
 * Boards and items are sanitized one by one rather than rejecting the whole
 * payload: a single malformed saved product must not erase a shopper's other
 * boards. Duplicate product ids within one board collapse to the first entry.
 */
export function sanitizeBoards(raw: unknown): Board[] {
  if (!Array.isArray(raw)) return [];
  const boards: Board[] = [];
  const seenBoardIds = new Set<string>();

  for (const entry of raw) {
    if (boards.length >= BOARD_LIMITS.maxBoards) break;
    if (!entry || typeof entry !== 'object') continue;

    const meta = boardMetaSchema.safeParse(entry);
    if (!meta.success || seenBoardIds.has(meta.data.id)) continue;

    const rawItems = (entry as { items?: unknown }).items;
    const items: BoardItem[] = [];
    const seenProducts = new Set<string>();

    if (Array.isArray(rawItems)) {
      for (const rawItem of rawItems) {
        if (items.length >= BOARD_LIMITS.maxItemsPerBoard) break;
        const parsed = boardItemSchema.safeParse(rawItem);
        if (!parsed.success) continue;
        if (seenProducts.has(parsed.data.productId)) continue;
        seenProducts.add(parsed.data.productId);
        items.push(parsed.data);
      }
    }

    seenBoardIds.add(meta.data.id);
    boards.push({ ...meta.data, items });
  }

  return boards;
}

export function createBoard(name: string, now = Date.now()): Board {
  return {
    id: newBoardId(),
    name: cleanName(name),
    items: [],
    createdAt: now,
    updatedAt: now,
  };
}

export function createBoardItem(draft: BoardItemDraft, now = Date.now()): BoardItem {
  const item: BoardItem = {
    productId: draft.productId.trim().slice(0, 400),
    name: draft.name.trim().slice(0, 400),
    url: draft.url.trim().slice(0, 2000),
    source: draft.source,
    addedAt: now,
  };

  const image = cleanOptionalString(draft.image, 2000);
  if (image) item.image = image;
  if (validMoney(draft.price)) item.price = draft.price;
  if (validMoney(draft.originalPrice)) item.originalPrice = draft.originalPrice;

  const brand = cleanOptionalString(draft.brand, 160);
  if (brand) item.brand = brand;
  const sellerName = cleanOptionalString(draft.sellerName, 200);
  if (sellerName) item.sellerName = sellerName;
  const sellerDomain = cleanOptionalString(draft.sellerDomain, 200);
  if (sellerDomain) item.sellerDomain = sellerDomain;

  if (
    typeof draft.customerRating === 'number' &&
    Number.isFinite(draft.customerRating) &&
    draft.customerRating >= 0 &&
    draft.customerRating <= 5
  ) {
    item.customerRating = draft.customerRating;
  }
  if (
    typeof draft.reviewCount === 'number' &&
    Number.isInteger(draft.reviewCount) &&
    draft.reviewCount >= 0 &&
    draft.reviewCount <= 100_000_000
  ) {
    item.reviewCount = draft.reviewCount;
  }
  if (draft.condition) item.condition = draft.condition;
  if (typeof draft.freeShipping === 'boolean') item.freeShipping = draft.freeShipping;
  if (validMoney(draft.shippingCost)) item.shippingCost = draft.shippingCost;

  const note = cleanOptionalString(draft.note, BOARD_LIMITS.maxNoteLength);
  if (note) item.note = note;

  return item;
}

/**
 * Add an item. Adding a product already on the board is a no-op rather than a
 * duplicate — and it must not refresh `addedAt`, or the newest item would
 * silently stop being the newest.
 */
export function addItemToBoard(board: Board, item: BoardItem, now = Date.now()): Board {
  if (board.items.some((entry) => entry.productId === item.productId)) return board;
  if (board.items.length >= BOARD_LIMITS.maxItemsPerBoard) return board;
  return { ...board, items: [item, ...board.items], updatedAt: now };
}

export function removeItemFromBoard(board: Board, productId: string, now = Date.now()): Board {
  if (!board.items.some((entry) => entry.productId === productId)) return board;
  return {
    ...board,
    items: board.items.filter((entry) => entry.productId !== productId),
    updatedAt: now,
  };
}

export function setBoardItemNote(
  board: Board,
  productId: string,
  note: string,
  now = Date.now()
): Board {
  const trimmed = note.trim().slice(0, BOARD_LIMITS.maxNoteLength);
  let changed = false;
  const items = board.items.map((entry) => {
    if (entry.productId !== productId) return entry;
    if ((entry.note ?? '') === trimmed) return entry;
    const rest: Omit<BoardItem, 'note'> & { note?: string } = { ...entry };
    delete rest.note;
    changed = true;
    return trimmed.length > 0 ? { ...rest, note: trimmed } : rest;
  });
  return changed ? { ...board, items, updatedAt: now } : board;
}

export function renameBoard(board: Board, name: string, now = Date.now()): Board {
  const next = cleanName(name, board.name);
  if (next === board.name) return board;
  return { ...board, name: next, updatedAt: now };
}

export function upsertBoard(boards: Board[], board: Board): Board[] {
  const existing = boards.findIndex((entry) => entry.id === board.id);
  if (existing === -1) return [board, ...boards].slice(0, BOARD_LIMITS.maxBoards);
  return boards.map((entry) => (entry.id === board.id ? board : entry));
}

export function removeBoard(boards: Board[], id: string): Board[] {
  return boards.filter((entry) => entry.id !== id);
}

/** Boards that already hold this product — drives the saved indicator. */
export function boardsContaining(boards: Board[], productId: string): Board[] {
  return boards.filter((entry) => entry.items.some((item) => item.productId === productId));
}

/**
 * Move a product from one board to another, keeping one copy of the product
 * at most. If the target already holds it, the source copy is simply dropped.
 * The move is refused (the input array is returned unchanged) when the target
 * board is full, so a move can never silently lose the saved product.
 */
export function moveItemBetweenBoards(
  boards: Board[],
  productId: string,
  fromBoardId: string,
  toBoardId: string,
  now = Date.now()
): Board[] {
  if (fromBoardId === toBoardId) return boards;
  const from = boards.find((entry) => entry.id === fromBoardId);
  const to = boards.find((entry) => entry.id === toBoardId);
  if (!from || !to) return boards;

  const item = from.items.find((entry) => entry.productId === productId);
  if (!item) return boards;

  const alreadyThere = to.items.some((entry) => entry.productId === productId);
  if (!alreadyThere && to.items.length >= BOARD_LIMITS.maxItemsPerBoard) return boards;

  const nextFrom = removeItemFromBoard(from, productId, now);
  const nextTo = alreadyThere
    ? { ...to, updatedAt: now }
    : addItemToBoard(to, item, now);

  return boards.map((entry) => {
    if (entry.id === from.id) return nextFrom;
    if (entry.id === to.id) return nextTo;
    return entry;
  });
}
