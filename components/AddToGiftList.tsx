'use client';

// ── "Add to gift list" ──────────────────────────────────────────────────
//
// One affordance, used anywhere a gift product is shown: results, curation
// pages, saved lists. It opens a small menu of the shopper's lists, creates a
// new one inline, and reflects membership so the button never claims
// something was saved when it was already there.
//
// Deliberately local: the list lives in this browser, and the ledger signal
// ("saved") is still recorded separately by the caller that owns the ranking.

import { useEffect, useMemo, useRef, useState } from 'react';
import { Bookmark, BookmarkCheck, Check, Plus } from 'lucide-react';
import { useGiftLists } from '@/hooks/useGiftLists';
import { PROVIDER_IDS } from '@/search/gift/recipient-schema';
import { listsContaining, type ItemDraft } from '@/search/gift/lists';
import type { GiftProviderId } from '@/search/gift/recipient-schema';

export interface ListableProduct {
  canonicalId: string;
  title: string;
  url: string;
  provider: RetailerSourceLike;
  price?: number;
  currency?: string;
  imageUrl?: string;
}

type RetailerSourceLike = string;

/** Narrow a product to the fields a list stores, or null when it cannot. */
export function toItemDraft(product: ListableProduct): ItemDraft | null {
  if (!(PROVIDER_IDS as readonly string[]).includes(product.provider)) return null;
  if (!product.canonicalId || !product.title || !product.url || product.url === '#') return null;
  return {
    canonicalId: product.canonicalId,
    title: product.title,
    url: product.url,
    provider: product.provider as GiftProviderId,
    ...(product.price !== undefined ? { price: product.price } : {}),
    ...(product.currency ? { currency: product.currency } : {}),
    ...(product.imageUrl ? { imageUrl: product.imageUrl } : {}),
  };
}

export default function AddToGiftList({ product, compact = true }: { product: ListableProduct; compact?: boolean }) {
  const { lists, create, addItem, removeItem } = useGiftLists();
  const [open, setOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [flash, setFlash] = useState<string | null>(null);
  const wrapper = useRef<HTMLDivElement>(null);

  const draft = useMemo(() => toItemDraft(product), [product]);
  const holders = useMemo(
    () => (draft ? listsContaining(lists, draft.canonicalId) : []),
    [lists, draft]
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
    if (!flash) return;
    const timer = window.setTimeout(() => setFlash(null), 2200);
    return () => window.clearTimeout(timer);
  }, [flash]);

  if (!draft) return null;

  const toggle = (listId: string) => {
    const holder = holders.find((list) => list.id === listId);
    if (holder) {
      removeItem(listId, draft.canonicalId);
      setFlash(`Removed from ${holder.name}`);
      return;
    }
    const { saved, list } = addItem(listId, draft);
    setFlash(saved ? `Saved to ${list?.name ?? 'list'}` : `${list?.name ?? 'That list'} is full`);
  };

  const createAndAdd = () => {
    const name = newName.trim();
    if (!name) return;
    const list = create(name);
    addItem(list.id, draft);
    setNewName('');
    // Close the menu once the new list exists: the flash already confirms it,
    // and leaving the popover open covers the product it was opened from.
    setOpen(false);
    setFlash(`Saved to ${list.name}`);
  };

  const savedCount = holders.length;

  return (
    <div className="relative" ref={wrapper}>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={savedCount > 0 ? `On ${savedCount} gift list${savedCount > 1 ? 's' : ''}` : 'Save to a gift list'}
        title={savedCount > 0 ? `On ${holders.map((list) => list.name).join(', ')}` : 'Save to a gift list'}
        className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full font-medium transition-colors ${
          compact ? 'px-2 py-0.5 text-[11px]' : 'px-3 py-1.5 text-xs'
        } ${
          savedCount > 0
            ? 'bg-emerald-600 text-white hover:bg-emerald-700'
            : 'text-gray-500 hover:bg-gray-100 hover:text-gray-800 dark:text-gray-400 dark:hover:bg-[#2a2a2a]'
        }`}
      >
        {savedCount > 0 ? <BookmarkCheck size={compact ? 11 : 14} /> : <Bookmark size={compact ? 11 : 14} />}
        {savedCount > 0 ? (compact ? `Listed${savedCount > 1 ? ` (${savedCount})` : ''}` : 'On a list') : compact ? 'List' : 'Save to list'}
      </button>

      {flash && (
        <span className="absolute left-0 top-full z-20 mt-1 whitespace-nowrap rounded-lg bg-gray-900 px-2 py-1 text-[11px] text-white shadow-lg dark:bg-gray-100 dark:text-gray-900">
          {flash}
        </span>
      )}

      {open && (
        <div
          role="menu"
          className="absolute right-0 z-30 mt-1 w-60 rounded-xl border border-gray-200 bg-white p-1.5 shadow-xl dark:border-[#3a3a3a] dark:bg-[#1c1c1c]"
        >
          <p className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-gray-400 dark:text-gray-500">
            Gift lists
          </p>
          {lists.length === 0 && (
            <p className="px-2 pb-1 text-[11px] text-gray-500 dark:text-gray-400">
              No lists yet — name one below and it is created with this product in it.
            </p>
          )}
          <div className="max-h-52 overflow-y-auto">
            {lists.map((list) => {
              const inside = holders.some((holder) => holder.id === list.id);
              return (
                <button
                  key={list.id}
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={inside}
                  onClick={() => toggle(list.id)}
                  className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-[#2a2a2a]"
                >
                  <span className="min-w-0 flex-1 truncate">{list.name}</span>
                  <span className="shrink-0 text-[10px] text-gray-400 dark:text-gray-500">
                    {inside ? <Check size={12} /> : list.items.length}
                  </span>
                </button>
              );
            })}
          </div>
          <div className="mt-1 flex items-center gap-1 border-t border-gray-100 pt-1.5 dark:border-[#2b2b2b]">
            <input
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  createAndAdd();
                }
              }}
              placeholder="New list name"
              maxLength={40}
              aria-label="New gift list name"
              className="min-w-0 flex-1 rounded-lg border border-gray-200 px-2 py-1 text-xs text-gray-800 placeholder:text-gray-400 focus:border-blue-500 focus:outline-none dark:border-[#3a3a3a] dark:bg-[#242424] dark:text-gray-100"
            />
            <button
              type="button"
              onClick={createAndAdd}
              disabled={newName.trim().length === 0}
              aria-label="Create list and save"
              className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2 py-1 text-xs font-semibold text-white disabled:opacity-40"
            >
              <Plus size={12} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
