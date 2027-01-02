// ── Wishlist board rules ────────────────────────────────────────────────
//
// Boards are snapshots the shopper comes back to. These tests pin the rules
// that keep them trustworthy: no duplicate products, no silent price refresh,
// bounded size, partial sanitization that cannot erase a shopper's other
// boards, and moves that refuse rather than silently lose a saved product.

import { describe, it, expect } from 'vitest';
import {
  BOARD_LIMITS,
  addItemToBoard,
  boardsContaining,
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
  type BoardItemDraft,
} from '@/search/boards';
import { boardItemToUnified, toBoardItemDraft } from '@/lib/boards';
import type { UnifiedProduct } from '@/types/unified';

const draft = (id: string, overrides: Partial<BoardItemDraft> = {}): BoardItemDraft => ({
  productId: id,
  name: `Product ${id}`,
  url: `https://example.com/${id}`,
  source: 'ebay',
  price: 20,
  ...overrides,
});

const boardWith = (items: string[], name = 'Wishlist'): Board => {
  let board = createBoard(name, 1000);
  for (const id of items) {
    board = addItemToBoard(board, createBoardItem(draft(id), 1000), 1000);
  }
  return board;
};

describe('createBoard / renameBoard', () => {
  it('trims the name and falls back when blank', () => {
    expect(createBoard('  Living room  ').name).toBe('Living room');
    expect(createBoard('   ').name).toBe('Untitled board');
  });

  it('caps the name length', () => {
    expect(createBoard('x'.repeat(200)).name).toHaveLength(BOARD_LIMITS.maxNameLength);
  });

  it('keeps the old name when renaming to nothing', () => {
    const board = createBoard('Wishlist');
    expect(renameBoard(board, '   ').name).toBe('Wishlist');
  });

  it('does not bump updatedAt when the name is unchanged', () => {
    const board = createBoard('Wishlist', 1000);
    const renamed = renameBoard(board, 'Wishlist', 5000);
    expect(renamed).toBe(board);
    expect(renamed.updatedAt).toBe(1000);
  });

  it('gives different boards different ids', () => {
    expect(createBoard('a').id).not.toBe(createBoard('a').id);
  });
});

describe('createBoardItem', () => {
  it('keeps valid optional fields and trims strings', () => {
    const item = createBoardItem(
      draft('a', {
        image: '  https://img.example/a.jpg  ',
        brand: '  Acme ',
        note: '  check payday  ',
        originalPrice: 30,
        customerRating: 4.5,
        reviewCount: 120,
        freeShipping: true,
      }),
      5000
    );
    expect(item).toMatchObject({
      productId: 'a',
      name: 'Product a',
      url: 'https://example.com/a',
      source: 'ebay',
      image: 'https://img.example/a.jpg',
      brand: 'Acme',
      note: 'check payday',
      price: 20,
      originalPrice: 30,
      customerRating: 4.5,
      reviewCount: 120,
      freeShipping: true,
      addedAt: 5000,
    });
  });

  it('drops invalid or empty optional fields instead of storing nonsense', () => {
    const item = createBoardItem(
      draft('a', {
        image: '   ',
        price: -1,
        originalPrice: Number.NaN,
        customerRating: 9,
        reviewCount: 1.5,
        note: '   ',
        shippingCost: 2.5,
      })
    );
    expect(item).not.toHaveProperty('image');
    expect(item).not.toHaveProperty('price');
    expect(item).not.toHaveProperty('originalPrice');
    expect(item).not.toHaveProperty('customerRating');
    expect(item).not.toHaveProperty('reviewCount');
    expect(item).not.toHaveProperty('note');
    expect(item.shippingCost).toBe(2.5);
  });

  it('caps the note length', () => {
    const item = createBoardItem(draft('a', { note: 'n'.repeat(500) }));
    expect(item.note).toHaveLength(BOARD_LIMITS.maxNoteLength);
  });
});

describe('sanitizeBoards', () => {
  it('returns an empty list for non-array payloads', () => {
    expect(sanitizeBoards(null)).toEqual([]);
    expect(sanitizeBoards({})).toEqual([]);
  });

  it('drops a malformed board and malformed item individually, keeping the rest', () => {
    const good = boardWith(['a']);
    const result = sanitizeBoards([
      { id: '', name: 'bad', items: [], createdAt: 1, updatedAt: 1 },
      { ...good, items: [good.items[0], { productId: 42 }] },
      'not a board',
    ]);
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe(good.id);
    expect(result[0].items.map((item) => item.productId)).toEqual(['a']);
  });

  it('collapses duplicate product ids within a board to the first entry', () => {
    const board = boardWith(['a']);
    const duplicate = { ...board.items[0], price: 99 };
    const [sanitized] = sanitizeBoards([{ ...board, items: [board.items[0], duplicate] }]);
    expect(sanitized.items).toHaveLength(1);
    expect(sanitized.items[0].price).toBe(20);
  });

  it('caps the number of boards and items per board', () => {
    const boards = Array.from({ length: BOARD_LIMITS.maxBoards + 3 }, (_, index) =>
      createBoard(`Board ${index}`)
    );
    expect(sanitizeBoards(boards)).toHaveLength(BOARD_LIMITS.maxBoards);

    const full = boardWith(['a']);
    const many = Array.from(
      { length: BOARD_LIMITS.maxItemsPerBoard + 4 },
      (_, index) => ({
        ...full.items[0],
        productId: `p-${index}`,
      })
    );
    const [sanitized] = sanitizeBoards([{ ...full, items: many }]);
    expect(sanitized.items).toHaveLength(BOARD_LIMITS.maxItemsPerBoard);
  });

  it('drops duplicate board ids', () => {
    const board = boardWith(['a']);
    expect(sanitizeBoards([board, { ...board, name: 'copy' }])).toHaveLength(1);
  });
});

describe('addItemToBoard / removeItemFromBoard', () => {
  it('puts new items first and bumps updatedAt', () => {
    let board = createBoard('Wishlist', 1000);
    board = addItemToBoard(board, createBoardItem(draft('a'), 1000), 2000);
    board = addItemToBoard(board, createBoardItem(draft('b'), 2000), 3000);
    expect(board.items.map((item) => item.productId)).toEqual(['b', 'a']);
    expect(board.updatedAt).toBe(3000);
  });

  it('ignores a duplicate product and does not refresh its addedAt', () => {
    const board = boardWith(['a']);
    const again = addItemToBoard(
      board,
      createBoardItem(draft('a', { price: 9 }), 9000),
      9000
    );
    expect(again).toBe(board);
    expect(again.updatedAt).toBe(1000);
    expect(again.items[0].price).toBe(20);
  });

  it('stops at the per-board cap', () => {
    let board = createBoard('Big', 1000);
    for (let index = 0; index < BOARD_LIMITS.maxItemsPerBoard + 3; index += 1) {
      board = addItemToBoard(board, createBoardItem(draft(`p-${index}`), 1000), 1000);
    }
    expect(board.items).toHaveLength(BOARD_LIMITS.maxItemsPerBoard);
  });

  it('removes an item and ignores a missing product', () => {
    const board = boardWith(['a', 'b']);
    const next = removeItemFromBoard(board, 'a', 4000);
    expect(next.items.map((item) => item.productId)).toEqual(['b']);
    expect(next.updatedAt).toBe(4000);
    expect(removeItemFromBoard(next, 'missing', 5000)).toBe(next);
  });
});

describe('setBoardItemNote', () => {
  it('trims, stores and later clears the note', () => {
    const board = boardWith(['a']);
    const noted = setBoardItemNote(board, 'a', '  size 9  ', 3000);
    expect(noted.items[0].note).toBe('size 9');
    expect(noted.updatedAt).toBe(3000);

    const cleared = setBoardItemNote(noted, 'a', '   ', 4000);
    expect(cleared.items[0]).not.toHaveProperty('note');
    expect(cleared.updatedAt).toBe(4000);
  });

  it('is a no-op when the note is unchanged or the product is missing', () => {
    const board = boardWith(['a']);
    const noted = setBoardItemNote(board, 'a', 'hello', 3000);
    expect(setBoardItemNote(noted, 'a', ' hello ', 4000)).toBe(noted);
    expect(setBoardItemNote(noted, 'missing', 'hello', 4000)).toBe(noted);
  });

  it('caps the note length', () => {
    const noted = setBoardItemNote(boardWith(['a']), 'a', 'z'.repeat(500), 3000);
    expect(noted.items[0].note).toHaveLength(BOARD_LIMITS.maxNoteLength);
  });
});

describe('boardsContaining', () => {
  it('returns every board that holds the product', () => {
    const one = boardWith(['a'], 'One');
    const two = boardWith(['a', 'b'], 'Two');
    const three = boardWith(['c'], 'Three');
    expect(boardsContaining([one, two, three], 'a').map((board) => board.name)).toEqual([
      'One',
      'Two',
    ]);
    expect(boardsContaining([one, two, three], 'z')).toEqual([]);
  });
});

describe('moveItemBetweenBoards', () => {
  const boards = (): Board[] => [boardWith(['a', 'b'], 'From'), boardWith(['c'], 'To')];

  it('removes the product from the source and prepends it on the target', () => {
    const [from, to] = boards();
    const next = moveItemBetweenBoards([from, to], 'a', from.id, to.id, 7000);
    const nextFrom = next.find((board) => board.id === from.id)!;
    const nextTo = next.find((board) => board.id === to.id)!;
    expect(nextFrom.items.map((item) => item.productId)).toEqual(['b']);
    expect(nextTo.items.map((item) => item.productId)).toEqual(['a', 'c']);
    expect(nextTo.updatedAt).toBe(7000);
  });

  it('drops the source copy when the target already has the product', () => {
    const from = boardWith(['a', 'b'], 'From');
    const to = boardWith(['a'], 'To');
    const next = moveItemBetweenBoards([from, to], 'a', from.id, to.id, 7000);
    const nextFrom = next.find((board) => board.id === from.id)!;
    const nextTo = next.find((board) => board.id === to.id)!;
    expect(nextFrom.items.map((item) => item.productId)).toEqual(['b']);
    expect(nextTo.items.map((item) => item.productId)).toEqual(['a']);
  });

  it('refuses when the target is full so the product cannot be lost', () => {
    const from = boardWith(['a'], 'From');
    let full = createBoard('Full', 1000);
    for (let index = 0; index < BOARD_LIMITS.maxItemsPerBoard; index += 1) {
      full = addItemToBoard(full, createBoardItem(draft(`p-${index}`), 1000), 1000);
    }
    const input = [from, full];
    expect(moveItemBetweenBoards(input, 'a', from.id, full.id, 7000)).toBe(input);
  });

  it('is a no-op for unknown boards, unknown products or the same board', () => {
    const [from, to] = boards();
    const input = [from, to];
    expect(moveItemBetweenBoards(input, 'a', from.id, from.id)).toBe(input);
    expect(moveItemBetweenBoards(input, 'missing', from.id, to.id)).toBe(input);
    expect(moveItemBetweenBoards(input, 'a', from.id, 'nope')).toBe(input);
    expect(moveItemBetweenBoards(input, 'a', 'nope', to.id)).toBe(input);
  });
});

describe('upsertBoard / removeBoard', () => {
  it('prepends a new board and caps the total', () => {
    const existing = Array.from({ length: BOARD_LIMITS.maxBoards }, (_, index) =>
      createBoard(`Board ${index}`)
    );
    const fresh = createBoard('Fresh');
    const next = upsertBoard(existing, fresh);
    expect(next).toHaveLength(BOARD_LIMITS.maxBoards);
    expect(next[0].id).toBe(fresh.id);
  });

  it('replaces an existing board in place', () => {
    const one = boardWith(['a'], 'One');
    const two = boardWith(['b'], 'Two');
    const renamed = { ...one, name: 'Renamed' };
    const next = upsertBoard([one, two], renamed);
    expect(next.map((board) => board.name)).toEqual(['Renamed', 'Two']);
  });

  it('removes a board by id', () => {
    const one = createBoard('One');
    const two = createBoard('Two');
    expect(removeBoard([one, two], one.id).map((board) => board.id)).toEqual([two.id]);
    expect(removeBoard([one, two], 'missing')).toHaveLength(2);
  });
});

describe('product snapshot conversions', () => {
  const product: UnifiedProduct = {
    id: 'p-1',
    name: 'Robot Vacuum',
    image: 'https://img.example/vac.jpg',
    productUrl: 'https://shop.example/p-1',
    source: 'walmart',
    price: 199.99,
    originalPrice: 249.99,
    brand: 'Acme',
    sellerName: 'Acme Store',
    sellerDomain: 'acme.example',
    customerRating: 4.4,
    reviewCount: 87,
    condition: 'new',
    freeShipping: true,
    shippingCost: 0,
  };

  it('freezes the renderable product fields into a draft and back', () => {
    const draftValue = toBoardItemDraft(product)!;
    expect(draftValue).toMatchObject({
      productId: 'p-1',
      name: 'Robot Vacuum',
      url: 'https://shop.example/p-1',
      source: 'walmart',
      price: 199.99,
      brand: 'Acme',
    });

    const item = createBoardItem(draftValue, 1000);
    const rebuilt = boardItemToUnified(item);
    expect(rebuilt).toMatchObject({
      id: 'p-1',
      name: 'Robot Vacuum',
      image: 'https://img.example/vac.jpg',
      productUrl: 'https://shop.example/p-1',
      source: 'walmart',
      price: 199.99,
      brand: 'Acme',
      sellerName: 'Acme Store',
      customerRating: 4.4,
      reviewCount: 87,
      condition: 'new',
      freeShipping: true,
    });
  });

  it('omits optional fields a minimal listing never carried', () => {
    const minimal: UnifiedProduct = {
      id: 'p-2',
      name: 'Plain thing',
      image: '',
      productUrl: 'https://example.com/p-2',
      source: 'ebay',
    };
    const draftValue = toBoardItemDraft(minimal)!;
    expect(draftValue).not.toHaveProperty('price');
    expect(draftValue).not.toHaveProperty('image');
    const rebuilt = boardItemToUnified(createBoardItem(draftValue, 1000));
    expect(rebuilt.price).toBeUndefined();
    expect(rebuilt.image).toBe('');
    expect(rebuilt.brand).toBeUndefined();
  });

  it('refuses to snapshot a product with no id or name', () => {
    expect(
      toBoardItemDraft({ id: '', name: 'Thing', image: '', productUrl: '', source: 'ebay' })
    ).toBeNull();
    expect(
      toBoardItemDraft({ id: 'x', name: '', image: '', productUrl: '', source: 'ebay' })
    ).toBeNull();
  });
});
