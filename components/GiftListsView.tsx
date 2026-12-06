'use client';

// ── Gift lists ──────────────────────────────────────────────────────────
//
// The shopper's shortlists: products saved from Gift Genie or a gift guide,
// grouped by occasion or person, with their own notes. Stored in this browser
// only; a list leaves the device only when the shopper copies a share link.
//
// Prices are snapshots from the moment an item was added and the UI says so —
// a list must never look like a live quote.

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  Bookmark,
  Copy,
  ExternalLink,
  Link2,
  Pencil,
  Share2,
  Trash2,
  Users,
} from 'lucide-react';
import { useGiftLists } from '@/hooks/useGiftLists';
import { useHydrated, useGiftRecipients } from '@/hooks/useGiftRecipients';
import {
  GIFT_LIST_LIMITS,
  decodeSharedList,
  encodeSharedList,
  listTotal,
  type GiftList,
  type ItemDraft,
} from '@/search/gift/lists';

import { getRetailerInfo } from '@/lib/retailer';
import type { RetailerSource } from '@/types/unified';

type IncomingList = { name: string; items: ItemDraft[] };

function money(value: number, currency = 'USD'): string {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(value);
  } catch {
    return `$${value.toFixed(2)}`;
  }
}

export default function GiftListsView() {
  const hydrated = useHydrated();
  const { lists, create, remove, rename, removeItem, setNote, importShared } = useGiftLists();
  const { recipients } = useGiftRecipients();

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [shareDismissed, setShareDismissed] = useState(false);

  const selected = useMemo(
    () => lists.find((list) => list.id === selectedId) ?? lists[0] ?? null,
    [lists, selectedId]
  );

  // Inbound share link: ?shared=<payload>. Read during render (a pure read of
  // the URL, so a refresh re-offers the import), and remove the parameter from
  // the address bar only when the shopper accepts or dismisses it — both are
  // event handlers, so history is never mutated as a side effect of rendering.
  const shared = useMemo(() => {
    if (!hydrated || typeof window === 'undefined') return null;
    const payload = new URLSearchParams(window.location.search).get('shared');
    if (!payload) return null;
    return { list: decodeSharedList(payload) };
  }, [hydrated]);
  const incoming: IncomingList | null = shareDismissed ? null : (shared?.list ?? null);
  const shareInvalid = !shareDismissed && shared !== null && shared.list === null;

  const clearSharedParam = useCallback(() => {
    const params = new URLSearchParams(window.location.search);
    if (!params.has('shared')) return;
    params.delete('shared');
    const query = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}`);
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 3000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const handleCreate = useCallback(() => {
    const name = newName.trim();
    if (!name) return;
    const list = create(name);
    setNewName('');
    setSelectedId(list.id);
  }, [create, newName]);

  const handleShare = useCallback(async (list: GiftList) => {
    const payload = encodeSharedList(list);
    if (!payload) {
      setNotice('Could not build a share link.');
      return;
    }
    const url = `${window.location.origin}/gift/lists?shared=${payload}`;
    try {
      await navigator.clipboard.writeText(url);
      setNotice(`Share link copied · ${Math.min(list.items.length, GIFT_LIST_LIMITS.maxSharedItems)} items`);
    } catch {
      setNotice(url);
    }
  }, []);

  const acceptImport = useCallback(() => {
    if (!incoming) return;
    const list = importShared(incoming);
    if (!list) {
      setNotice(`You already have ${GIFT_LIST_LIMITS.maxLists} lists.`);
      setShareDismissed(true);
      clearSharedParam();
      return;
    }
    setSelectedId(list.id);
    setShareDismissed(true);
    clearSharedParam();
    setNotice(`Imported “${list.name}”`);
  }, [importShared, incoming, clearSharedParam]);

  const dismissImport = useCallback(() => {
    setShareDismissed(true);
    clearSharedParam();
  }, [clearSharedParam]);

  const recipientName = (list: GiftList) =>
    list.recipientId ? recipients.find((entry) => entry.id === list.recipientId)?.name : undefined;

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10">
      <header className="mb-6">
        <Link
          href="/gift"
          className="inline-flex items-center gap-1 text-xs font-medium text-gray-500 hover:text-gray-800 dark:text-gray-400 dark:hover:text-gray-200"
        >
          <ArrowLeft size={13} /> Gift Genie
        </Link>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300">
              <Bookmark size={22} />
            </span>
            <div>
              <h1 className="text-2xl font-semibold tracking-tight text-gray-900 sm:text-3xl dark:text-white">
                Gift lists
              </h1>
              <p className="text-sm text-gray-500 dark:text-gray-400">
                Shortlists you keep while you decide. They live in this browser — prices are the
                quotes from when you saved them.
              </p>
            </div>
          </div>
          <Link
            href="/gift/guides"
            className="inline-flex items-center gap-1.5 rounded-full border border-gray-200 px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50 dark:border-[#3a3a3a] dark:text-gray-200 dark:hover:bg-[#1c1c1c]"
          >
            Browse gift guides
          </Link>
        </div>
      </header>

      {notice && (
        <p
          role="status"
          className="mb-4 rounded-xl bg-gray-900 px-3 py-2 text-xs text-white dark:bg-gray-100 dark:text-gray-900"
        >
          {notice}
        </p>
      )}

      {shareInvalid && (
        <div className="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-amber-200 bg-amber-50/70 p-4 dark:border-amber-900 dark:bg-amber-950/30">
          <p className="text-sm font-medium text-amber-900 dark:text-amber-200">
            That share link is not a valid gift list.
          </p>
          <button
            type="button"
            onClick={dismissImport}
            className="rounded-full px-3 py-1.5 text-xs font-semibold text-amber-800 hover:bg-amber-100 dark:text-amber-300 dark:hover:bg-amber-900/40"
          >
            Dismiss
          </button>
        </div>
      )}

      {incoming && (
        <div className="mb-5 rounded-2xl border border-blue-200 bg-blue-50/60 p-4 dark:border-blue-900 dark:bg-blue-950/30">
          <p className="text-sm font-semibold text-blue-900 dark:text-blue-100">
            <Share2 size={14} className="mr-1 inline" />
            Someone shared “{incoming.name}” with {incoming.items.length} item
            {incoming.items.length === 1 ? '' : 's'}
          </p>
          <p className="mt-1 text-xs text-blue-800/80 dark:text-blue-200/80">
            Importing copies it into this browser. Their notes and images are not included.
          </p>
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              onClick={acceptImport}
              className="rounded-full bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
            >
              Import list
            </button>
            <button
              type="button"
              onClick={dismissImport}
              className="rounded-full px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-100 dark:text-blue-300 dark:hover:bg-blue-900/40"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-12">
        <section className="lg:col-span-4" aria-label="Your lists">
          <div className="mb-3 flex items-center gap-2">
            <input
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') handleCreate();
              }}
              placeholder="New list, e.g. Mum’s birthday"
              maxLength={GIFT_LIST_LIMITS.maxNameLength}
              aria-label="New list name"
              className="min-w-0 flex-1 rounded-full border border-gray-200 px-3 py-1.5 text-xs text-gray-800 placeholder:text-gray-400 focus:border-blue-500 focus:outline-none dark:border-[#3a3a3a] dark:bg-[#1c1c1c] dark:text-gray-100"
            />
            <button
              type="button"
              onClick={handleCreate}
              disabled={newName.trim().length === 0 || lists.length >= GIFT_LIST_LIMITS.maxLists}
              className="rounded-full bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40"
            >
              Create
            </button>
          </div>

          {!hydrated && <p className="text-sm text-gray-400 dark:text-gray-500">Loading lists…</p>}

          {hydrated && lists.length === 0 && (
            <div className="rounded-2xl border border-dashed border-gray-300 p-5 text-sm text-gray-500 dark:border-[#3a3a3a] dark:text-gray-400">
              No lists yet. Save something from a gift guide or from Gift Genie with the
              bookmark button, and it lands here.
            </div>
          )}

          <ul className="space-y-2">
            {lists.map((list) => {
              const total = listTotal(list);
              const active = selected?.id === list.id;
              return (
                <li key={list.id}>
                  <div
                    className={`rounded-2xl border p-3 transition-colors ${
                      active
                        ? 'border-emerald-400 bg-emerald-50/60 dark:border-emerald-800 dark:bg-emerald-950/30'
                        : 'border-gray-200 hover:bg-gray-50 dark:border-[#2b2b2b] dark:hover:bg-[#1c1c1c]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      {renaming === list.id ? (
                        <div className="flex min-w-0 flex-1 items-center gap-1">
                          <input
                            value={renameValue}
                            autoFocus
                            maxLength={GIFT_LIST_LIMITS.maxNameLength}
                            onChange={(event) => setRenameValue(event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter') {
                                rename(list.id, renameValue);
                                setRenaming(null);
                              }
                              if (event.key === 'Escape') setRenaming(null);
                            }}
                            aria-label={`Rename ${list.name}`}
                            className="min-w-0 flex-1 rounded-lg border border-gray-300 px-2 py-1 text-xs dark:border-[#3a3a3a] dark:bg-[#242424] dark:text-gray-100"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              rename(list.id, renameValue);
                              setRenaming(null);
                            }}
                            className="rounded-lg bg-blue-600 px-2 py-1 text-[11px] font-semibold text-white"
                          >
                            Save
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setSelectedId(list.id)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <p className="truncate text-sm font-semibold text-gray-900 dark:text-white">
                            {list.name}
                          </p>
                          <p className="truncate text-xs text-gray-500 dark:text-gray-400">
                            {list.items.length} item{list.items.length === 1 ? '' : 's'}
                            {total.total > 0 ? ` · ${money(total.total, total.currency)}` : ''}
                            {recipientName(list) ? ` · for ${recipientName(list)}` : ''}
                          </p>
                        </button>
                      )}
                      <div className="flex shrink-0 gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            setRenaming(list.id);
                            setRenameValue(list.name);
                          }}
                          aria-label={`Rename ${list.name}`}
                          className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700 dark:hover:bg-[#2a2a2a] dark:hover:text-gray-200"
                        >
                          <Pencil size={13} />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            remove(list.id);
                            if (selectedId === list.id) setSelectedId(null);
                          }}
                          aria-label={`Delete ${list.name}`}
                          className="rounded-lg p-1.5 text-gray-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40 dark:hover:text-red-400"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>

        <section className="lg:col-span-8" aria-label="List contents">
          {!selected ? (
            <div className="rounded-2xl border border-gray-200 p-8 text-center text-sm text-gray-500 dark:border-[#2b2b2b] dark:text-gray-400">
              Pick a list to see what is on it.
            </div>
          ) : (
            <div className="rounded-2xl border border-gray-200 dark:border-[#2b2b2b]">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 px-4 py-3 dark:border-[#2b2b2b]">
                <div>
                  <h2 className="text-base font-semibold text-gray-900 dark:text-white">
                    {selected.name}
                  </h2>
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    {selected.items.length} item{selected.items.length === 1 ? '' : 's'}
                    {recipientName(selected) ? (
                      <span className="inline-flex items-center gap-1">
                        <Users size={11} /> for {recipientName(selected)}
                      </span>
                    ) : null}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleShare(selected)}
                  className="inline-flex items-center gap-1.5 rounded-full border border-gray-200 px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50 dark:border-[#3a3a3a] dark:text-gray-200 dark:hover:bg-[#1c1c1c]"
                >
                  <Link2 size={13} /> Copy share link
                </button>
              </div>

              {selected.items.length === 0 ? (
                <p className="px-4 py-8 text-center text-sm text-gray-500 dark:text-gray-400">
                  This list is empty. Use the bookmark button on any gift idea to fill it.
                </p>
              ) : (
                <ul className="divide-y divide-gray-100 dark:divide-[#2b2b2b]">
                  {selected.items.map((item) => (
                    <li key={item.canonicalId} className="flex gap-3 px-4 py-3">
                      {item.imageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={item.imageUrl}
                          alt=""
                          className="h-16 w-16 shrink-0 rounded-lg border border-gray-100 object-contain dark:border-[#2b2b2b]"
                          loading="lazy"
                        />
                      ) : (
                        <div className="h-16 w-16 shrink-0 rounded-lg bg-gray-100 dark:bg-[#2a2a2a]" />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <a
                              href={item.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="line-clamp-2 text-sm font-medium text-gray-900 hover:text-blue-600 dark:text-white dark:hover:text-blue-400"
                            >
                              {item.title}
                            </a>
                            <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                              {getRetailerInfo(item.provider as RetailerSource).label}
                              {item.price !== undefined
                                ? ` · ${money(item.price, item.currency)}`
                                : ' · price not published'}
                              <span className="ml-1 text-gray-400 dark:text-gray-500">
                                · saved {new Date(item.addedAt).toLocaleDateString()}
                              </span>
                            </p>
                          </div>
                          <div className="flex shrink-0 gap-1">
                            <a
                              href={item.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              aria-label={`Open ${item.title}`}
                              className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700 dark:hover:bg-[#2a2a2a] dark:hover:text-gray-200"
                            >
                              <ExternalLink size={13} />
                            </a>
                            <button
                              type="button"
                              onClick={() => removeItem(selected.id, item.canonicalId)}
                              aria-label={`Remove ${item.title}`}
                              className="rounded-lg p-1.5 text-gray-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40 dark:hover:text-red-400"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </div>
                        <input
                          defaultValue={item.note ?? ''}
                          onBlur={(event) => setNote(selected.id, item.canonicalId, event.target.value)}
                          placeholder="Add a note — who it is for, sizes, “already has this”"
                          maxLength={GIFT_LIST_LIMITS.maxNoteLength}
                          aria-label={`Note for ${item.title}`}
                          className="mt-1.5 w-full rounded-lg border border-transparent px-2 py-1 text-xs text-gray-700 placeholder:text-gray-400 hover:border-gray-200 focus:border-blue-500 focus:outline-none dark:text-gray-200 dark:hover:border-[#3a3a3a]"
                        />
                      </div>
                    </li>
                  ))}
                </ul>
              )}

              <p className="border-t border-gray-100 px-4 py-2 text-[11px] text-gray-400 dark:border-[#2b2b2b] dark:text-gray-500">
                <Copy size={11} className="mr-1 inline" />
                The share link contains the names and prices as they were when you saved them.
                Notes and product images stay on your device.
              </p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
