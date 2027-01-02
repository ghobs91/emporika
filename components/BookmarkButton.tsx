'use client';

// ── Bookmark a product to a wishlist board ──────────────────────────────
//
// One affordance, used on product cards, deal cards and the product modal: it
// opens a small menu of the shopper's boards (Pinterest-style), lets them
// create a board inline, and reflects membership so the button never claims
// something was saved when it was already there.
//
// Deliberately local: boards live in this browser (`lib/boards.ts`). Every
// click inside the control stops propagation, so a bookmark tap on a card
// opens the picker — not the product modal behind it.

import { useEffect, useMemo, useRef, useState } from 'react';
import { Bookmark, BookmarkCheck, Check, Plus } from 'lucide-react';
import { useBoards } from '@/hooks/useBoards';
import { boardsContaining } from '@/search/boards';
import { BOARD_LIMITS } from '@/search/boards';
import { toBoardItemDraft } from '@/lib/boards';
import type { UnifiedProduct } from '@/types/unified';

interface BookmarkButtonProps {
  product: UnifiedProduct;
  /** `icon` sits inline in a card title row; `pill` stands alone (modal header, deal card). */
  variant?: 'icon' | 'pill';
  className?: string;
}

export default function BookmarkButton({
  product,
  variant = 'icon',
  className = '',
}: BookmarkButtonProps) {
  const { boards, addItem, removeItem, createWithItem } = useBoards();
  const [open, setOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [flash, setFlash] = useState<string | null>(null);
  const wrapper = useRef<HTMLDivElement>(null);
  const newBoardInput = useRef<HTMLInputElement>(null);

  const draft = useMemo(() => toBoardItemDraft(product), [product]);
  const holders = useMemo(
    () => (draft ? boardsContaining(boards, draft.productId) : []),
    [boards, draft]
  );

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!wrapper.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  useEffect(() => {
    if (open && boards.length === 0) newBoardInput.current?.focus();
  }, [open, boards.length]);

  useEffect(() => {
    if (!flash) return;
    const timer = window.setTimeout(() => setFlash(null), 2200);
    return () => window.clearTimeout(timer);
  }, [flash]);

  if (!draft) return null;

  const savedCount = holders.length;
  const saved = savedCount > 0;

  const toggle = (boardId: string, name: string) => {
    const holder = holders.find((board) => board.id === boardId);
    if (holder) {
      removeItem(boardId, draft.productId);
      setFlash(`Removed from “${holder.name}”`);
      return;
    }
    const { saved: added, board } = addItem(boardId, draft);
    setFlash(added ? `Saved to “${board?.name ?? name}”` : `“${name}” is full`);
  };

  const createAndSave = () => {
    if (boards.length >= BOARD_LIMITS.maxBoards) {
      setFlash(`You can keep up to ${BOARD_LIMITS.maxBoards} boards.`);
      return;
    }
    const name = newName.trim() || 'Wishlist';
    const { board, saved: added } = createWithItem(name, draft);
    setNewName('');
    if (!board) {
      setFlash('Could not create a board.');
      return;
    }
    setFlash(added ? `Saved to “${board.name}”` : `“${board.name}” is full`);
  };

  const triggerClass =
    variant === 'pill'
      ? `inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition-colors ${
          saved
            ? 'border-blue-600 bg-blue-600 text-white hover:bg-blue-700'
            : 'border-gray-200 text-gray-600 hover:bg-gray-100 hover:text-gray-900 dark:border-[#3a3a3a] dark:text-gray-300 dark:hover:bg-[#2a2a2a] dark:hover:text-white'
        }`
      : `relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border transition-colors ${
          saved
            ? 'border-blue-600/40 bg-blue-600 text-white hover:bg-blue-700'
            : 'border-transparent text-gray-400 hover:bg-gray-100 hover:text-gray-700 dark:text-gray-500 dark:hover:bg-[#2a2a2a] dark:hover:text-gray-200'
        }`;

  const label = saved
    ? `Saved to ${savedCount} board${savedCount === 1 ? '' : 's'}`
    : 'Save to a board';

  return (
    <div
      className={`relative inline-flex ${className}`}
      ref={wrapper}
      onClick={(event) => event.stopPropagation()}
    >
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-pressed={saved}
        aria-label={variant === 'pill' ? label : label}
        title={saved ? `On ${holders.map((board) => board.name).join(', ')}` : 'Save to a board'}
        data-bookmark-button=""
        data-saved={saved ? 'true' : 'false'}
        className={triggerClass}
      >
        {saved ? (
          <BookmarkCheck size={variant === 'pill' ? 14 : 15} />
        ) : (
          <Bookmark size={variant === 'pill' ? 14 : 15} />
        )}
        {variant === 'pill' && <span>{saved ? 'Saved' : 'Save'}</span>}
        {variant === 'icon' && savedCount > 1 && (
          <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-gray-900 px-1 text-[9px] font-bold leading-none text-white ring-2 ring-white dark:bg-white dark:text-gray-900 dark:ring-[#242424]">
            {savedCount}
          </span>
        )}
      </button>

      {open && (
        <div
          role="menu"
          aria-label="Save to board"
          data-bookmark-menu=""
          className="absolute right-0 top-full z-40 mt-1.5 w-64 rounded-xl border border-gray-200 bg-white p-1.5 text-left shadow-xl dark:border-[#3a3a3a] dark:bg-[#1c1c1c]"
        >
          <p className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-gray-400 dark:text-gray-500">
            Wishlist boards
          </p>
          {flash && (
            <p
              role="status"
              data-bookmark-flash=""
              className="mx-1 mb-1 rounded-lg bg-emerald-50 px-2 py-1 text-[11px] font-medium text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300"
            >
              {flash}
            </p>
          )}

          {boards.length === 0 ? (
            <p className="px-2 pb-1 text-[11px] text-gray-500 dark:text-gray-400">
              No boards yet — name one below and this product is saved to it.
            </p>
          ) : (
            <div className="max-h-52 overflow-y-auto">
              {boards.map((board) => {
                const inside = holders.some((holder) => holder.id === board.id);
                return (
                  <button
                    key={board.id}
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={inside}
                    data-board-option={board.id}
                    data-checked={inside ? 'true' : 'false'}
                    onClick={() => toggle(board.id, board.name)}
                    className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-[#2a2a2a]"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{board.name}</span>
                      <span className="block text-[10px] text-gray-400 dark:text-gray-500">
                        {board.items.length} item{board.items.length === 1 ? '' : 's'}
                      </span>
                    </span>
                    <span className="shrink-0 text-gray-400 dark:text-gray-500">
                      {inside ? <Check size={13} /> : <Plus size={12} />}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          <div className="mt-1 flex items-center gap-1 border-t border-gray-100 pt-1.5 dark:border-[#2b2b2b]">
            <input
              ref={newBoardInput}
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  createAndSave();
                }
              }}
              placeholder={boards.length === 0 ? 'Wishlist' : 'New board name'}
              maxLength={BOARD_LIMITS.maxNameLength}
              aria-label="New board name"
              data-bookmark-new-board=""
              className="min-w-0 flex-1 rounded-lg border border-gray-200 px-2 py-1 text-xs text-gray-800 placeholder:text-gray-400 focus:border-blue-500 focus:outline-none dark:border-[#3a3a3a] dark:bg-[#242424] dark:text-gray-100"
            />
            <button
              type="button"
              onClick={createAndSave}
              disabled={boards.length >= BOARD_LIMITS.maxBoards}
              data-bookmark-create=""
              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-40"
            >
              <Plus size={12} />
              Create
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
