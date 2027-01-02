'use client';

// ── Wishlist boards ─────────────────────────────────────────────────────
//
// The shopper's personal boards: collections of products pinned from search,
// deals or the product modal, in the spirit of a Pinterest board. Everything
// is kept in this browser (`lib/boards.ts`); the price on a saved card is the
// quote from when it was pinned and the UI says so rather than implying a live
// price.

import { useEffect, useMemo, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import {
  ArrowLeft,
  Bookmark,
  ImageOff,
  LayoutGrid,
  Pencil,
  Trash2,
} from 'lucide-react';
import ProductCard from '@/components/ProductCard';
import ProductModal from '@/components/ProductModal';
import { useBoards, useBoardsHydrated } from '@/hooks/useBoards';
import { boardItemToUnified } from '@/lib/boards';
import { getBoardsSnapshot } from '@/lib/boards';
import { BOARD_LIMITS, type Board } from '@/search/boards';
import type { UnifiedProduct } from '@/types/unified';

function coverImages(board: Board): string[] {
  return board.items
    .map((item) => item.image)
    .filter((image): image is string => typeof image === 'string' && image.length > 0)
    .slice(0, 4);
}

function CoverMosaic({ board }: { board: Board }) {
  const images = coverImages(board);
  if (images.length === 0) {
    return (
      <div className="flex h-full w-full items-center justify-center text-gray-300 dark:text-gray-600">
        <Bookmark size={30} />
      </div>
    );
  }
  if (images.length === 1) {
    return (
      <div className="relative h-full w-full">
        <Image
          src={images[0]}
          alt=""
          fill
          unoptimized
          sizes="200px"
          className="object-contain p-2"
        />
      </div>
    );
  }
  return (
    <div className="grid h-full w-full grid-cols-2 gap-0.5 p-0.5">
      {images.map((image, index) => (
        <div key={`${image}-${index}`} className="relative overflow-hidden rounded-lg bg-white dark:bg-[#242424]">
          <Image
            src={image}
            alt=""
            fill
            unoptimized
            sizes="100px"
            className="object-contain p-1"
          />
        </div>
      ))}
    </div>
  );
}

export default function BoardsView() {
  const hydrated = useBoardsHydrated();
  const { boards, create, remove, rename, removeItem, setNote, moveItem } = useBoards();

  // Reading `?board=` in the lazy initializer (browser only) lets a shared or
  // refreshed board URL open directly, while SSR and the hydration pass both
  // render the loading shell so nothing mismatches.
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    return new URLSearchParams(window.location.search).get('board');
  });
  const [newName, setNewName] = useState('');
  const [flash, setFlash] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [modalProduct, setModalProduct] = useState<UnifiedProduct | null>(null);

  const selectedBoard = useMemo(
    () => (selectedId ? boards.find((board) => board.id === selectedId) ?? null : null),
    [boards, selectedId]
  );

  useEffect(() => {
    if (!flash) return;
    const timer = window.setTimeout(() => setFlash(null), 3000);
    return () => window.clearTimeout(timer);
  }, [flash]);

  // A deleted or bogus `?board=` id renders the all-boards view (derived from
  // `selectedBoard`), and the stale parameter is dropped from the address bar.
  useEffect(() => {
    if (!hydrated || !selectedId || selectedBoard) return;
    if (!getBoardsSnapshot().some((board) => board.id === selectedId)) {
      window.history.replaceState(null, '', '/boards');
    }
  }, [hydrated, selectedId, selectedBoard]);

  const selectBoard = (id: string | null) => {
    setSelectedId(id);
    setRenaming(false);
    setConfirmDeleteId(null);
    if (typeof window !== 'undefined') {
      window.history.replaceState(
        null,
        '',
        id ? `/boards?board=${encodeURIComponent(id)}` : '/boards'
      );
    }
  };

  const handleCreate = () => {
    const name = newName.trim();
    if (!name) return;
    if (boards.length >= BOARD_LIMITS.maxBoards) {
      setFlash(`You can keep up to ${BOARD_LIMITS.maxBoards} boards.`);
      return;
    }
    const board = create(name);
    setNewName('');
    selectBoard(board.id);
    setFlash(`Created “${board.name}”`);
  };

  const handleDelete = (id: string) => {
    const target = boards.find((board) => board.id === id);
    remove(id);
    setConfirmDeleteId(null);
    if (selectedId === id) selectBoard(null);
    setFlash(target ? `Deleted “${target.name}”` : 'Board deleted');
  };

  const startRename = (board: Board) => {
    setRenameValue(board.name);
    setRenaming(true);
  };

  const saveRename = (board: Board) => {
    const name = renameValue.trim();
    if (name && name !== board.name) {
      rename(board.id, name);
      setFlash(`Renamed to “${name}”`);
    }
    setRenaming(false);
  };

  const statusBanner = flash ? (
    <p
      role="status"
      data-boards-flash=""
      className="mb-4 rounded-xl bg-gray-900 px-3 py-2 text-xs text-white dark:bg-gray-100 dark:text-gray-900"
    >
      {flash}
    </p>
  ) : null;

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10" data-boards-page="">
      <header className="mb-6">
        <div className="flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-blue-100 text-blue-600 dark:bg-blue-900/40 dark:text-blue-300">
            <LayoutGrid size={22} />
          </span>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-gray-900 sm:text-3xl dark:text-white">
              Wishlist boards
            </h1>
            <p className="text-sm text-gray-500 dark:text-gray-400">
              Pin products to your own boards as you shop. Boards stay in this browser — prices
              are the quotes from when you saved them.
            </p>
          </div>
        </div>
      </header>

      {statusBanner}

      {!hydrated && (
        <p className="text-sm text-gray-400 dark:text-gray-500">Loading boards…</p>
      )}

      {hydrated && selectedBoard && (
        <div data-board-detail={selectedBoard.id}>
          <button
            type="button"
            onClick={() => selectBoard(null)}
            data-all-boards=""
            className="mb-4 inline-flex items-center gap-1 text-xs font-medium text-gray-500 hover:text-gray-800 dark:text-gray-400 dark:hover:text-gray-200"
          >
            <ArrowLeft size={13} /> All boards
          </button>

          <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              {renaming ? (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    saveRename(selectedBoard);
                  }}
                  className="flex items-center gap-2"
                >
                  <input
                    value={renameValue}
                    onChange={(event) => setRenameValue(event.target.value)}
                    maxLength={BOARD_LIMITS.maxNameLength}
                    aria-label="Board name"
                    autoFocus
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') setRenaming(false);
                    }}
                    className="min-w-0 rounded-full border border-gray-300 px-3 py-1.5 text-sm font-semibold text-gray-900 focus:border-blue-500 focus:outline-none dark:border-[#3a3a3a] dark:bg-[#1c1c1c] dark:text-white"
                  />
                  <button
                    type="submit"
                    className="rounded-full bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={() => setRenaming(false)}
                    className="rounded-full px-2 py-1.5 text-xs font-medium text-gray-500 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-[#2a2a2a]"
                  >
                    Cancel
                  </button>
                </form>
              ) : (
                <div className="flex items-center gap-2">
                  <h2 className="truncate text-xl font-semibold tracking-tight text-gray-900 sm:text-2xl dark:text-white">
                    {selectedBoard.name}
                  </h2>
                  <button
                    type="button"
                    onClick={() => startRename(selectedBoard)}
                    data-board-rename=""
                    aria-label={`Rename ${selectedBoard.name}`}
                    title="Rename board"
                    className="rounded-full p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700 dark:hover:bg-[#2a2a2a] dark:hover:text-gray-200"
                  >
                    <Pencil size={14} />
                  </button>
                </div>
              )}
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                {selectedBoard.items.length} item{selectedBoard.items.length === 1 ? '' : 's'} ·
                prices are the quotes from when you saved them
              </p>
            </div>

            <div className="flex items-center gap-2">
              {confirmDeleteId === selectedBoard.id ? (
                <>
                  <span className="text-xs font-medium text-gray-700 dark:text-gray-200">
                    Delete this board?
                  </span>
                  <button
                    type="button"
                    onClick={() => handleDelete(selectedBoard.id)}
                    data-confirm-delete-board=""
                    className="rounded-full bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700"
                  >
                    Delete
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteId(null)}
                    className="rounded-full px-2 py-1.5 text-xs font-medium text-gray-500 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-[#2a2a2a]"
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDeleteId(selectedBoard.id)}
                  data-board-delete=""
                  className="inline-flex items-center gap-1.5 rounded-full border border-gray-200 px-3 py-1.5 text-xs font-semibold text-gray-600 hover:border-red-200 hover:bg-red-50 hover:text-red-700 dark:border-[#3a3a3a] dark:text-gray-300 dark:hover:border-red-900 dark:hover:bg-red-950/40 dark:hover:text-red-300"
                >
                  <Trash2 size={12} /> Delete board
                </button>
              )}
            </div>
          </div>

          {selectedBoard.items.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-gray-300 p-10 text-center dark:border-[#3a3a3a]">
              <Bookmark size={24} className="mx-auto text-gray-300 dark:text-gray-600" />
              <p className="mt-2 text-sm font-medium text-gray-700 dark:text-gray-200">
                Nothing on this board yet
              </p>
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                Open any product and tap the bookmark to save it here.
              </p>
              <Link
                href="/"
                className="mt-3 inline-flex rounded-full bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
              >
                Find something to save
              </Link>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
              {selectedBoard.items.map((item, index) => {
                const product = boardItemToUnified(item);
                const otherBoards = boards.filter((board) => board.id !== selectedBoard.id);
                return (
                  <div key={item.productId} data-board-item={item.productId} className="flex min-w-0 flex-col">
                    <ProductCard
                      product={product}
                      rank={index + 1}
                      hideFeedback
                      onClick={() => setModalProduct(product)}
                    />
                    <div className="mt-2 space-y-1.5">
                      <input
                        defaultValue={item.note ?? ''}
                        placeholder="Add a note…"
                        aria-label={`Note for ${item.name}`}
                        maxLength={BOARD_LIMITS.maxNoteLength}
                        data-board-note=""
                        onBlur={(event) => {
                          const value = event.target.value;
                          if ((item.note ?? '') === value) return;
                          setNote(selectedBoard.id, item.productId, value);
                          setFlash(value.trim() ? 'Note saved' : 'Note cleared');
                        }}
                        className="w-full rounded-lg border border-gray-200 px-2 py-1 text-xs text-gray-700 placeholder:text-gray-400 focus:border-blue-500 focus:outline-none dark:border-[#3a3a3a] dark:bg-[#1c1c1c] dark:text-gray-200"
                      />
                      <div className="flex items-center gap-1.5">
                        <select
                          value=""
                          disabled={otherBoards.length === 0}
                          aria-label={`Move ${item.name} to another board`}
                          data-board-move=""
                          onChange={(event) => {
                            const targetId = event.target.value;
                            if (!targetId) return;
                            const target = boards.find((board) => board.id === targetId);
                            const moved = moveItem(item.productId, selectedBoard.id, targetId);
                            setFlash(
                              moved
                                ? `Moved to “${target?.name ?? 'board'}”`
                                : `“${target?.name ?? 'That board'}” already has this item or is full`
                            );
                          }}
                          className="min-w-0 flex-1 rounded-lg border border-gray-200 bg-white px-1.5 py-1 text-[11px] text-gray-600 focus:border-blue-500 focus:outline-none disabled:opacity-40 dark:border-[#3a3a3a] dark:bg-[#1c1c1c] dark:text-gray-300"
                        >
                          <option value="">
                            {otherBoards.length === 0 ? 'No other boards' : 'Move to…'}
                          </option>
                          {otherBoards.map((board) => (
                            <option key={board.id} value={board.id}>
                              {board.name}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          onClick={() => {
                            removeItem(selectedBoard.id, item.productId);
                            setFlash(`Removed from “${selectedBoard.name}”`);
                          }}
                          data-board-remove=""
                          aria-label={`Remove ${item.name} from ${selectedBoard.name}`}
                          title="Remove from board"
                          className="rounded-lg border border-gray-200 p-1.5 text-gray-400 hover:border-red-200 hover:bg-red-50 hover:text-red-600 dark:border-[#3a3a3a] dark:hover:border-red-900 dark:hover:bg-red-950/40 dark:hover:text-red-300"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {hydrated && !selectedBoard && (
        <div>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              handleCreate();
            }}
            className="mb-6 flex max-w-md items-center gap-2"
          >
            <input
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              placeholder="New board, e.g. Living room"
              maxLength={BOARD_LIMITS.maxNameLength}
              aria-label="New board name"
              data-new-board-input=""
              className="min-w-0 flex-1 rounded-full border border-gray-200 px-3 py-1.5 text-xs text-gray-800 placeholder:text-gray-400 focus:border-blue-500 focus:outline-none dark:border-[#3a3a3a] dark:bg-[#1c1c1c] dark:text-gray-100"
            />
            <button
              type="submit"
              disabled={newName.trim().length === 0 || boards.length >= BOARD_LIMITS.maxBoards}
              data-new-board-submit=""
              className="rounded-full bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-40"
            >
              Create board
            </button>
          </form>
          {boards.length >= BOARD_LIMITS.maxBoards && (
            <p className="mb-4 text-xs text-amber-600 dark:text-amber-400">
              You’ve reached the limit of {BOARD_LIMITS.maxBoards} boards.
            </p>
          )}

          {boards.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-gray-300 p-10 text-center dark:border-[#3a3a3a]">
              <Bookmark size={26} className="mx-auto text-gray-300 dark:text-gray-600" />
              <p className="mt-2 text-sm font-medium text-gray-700 dark:text-gray-200">
                No boards yet
              </p>
              <p className="mx-auto mt-1 max-w-sm text-xs text-gray-500 dark:text-gray-400">
                Create a board above, or tap the bookmark on any product and name a board right
                there. Boards live in this browser only.
              </p>
              <Link
                href="/"
                className="mt-3 inline-flex rounded-full bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
              >
                Start shopping
              </Link>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
              {boards.map((board) => (
                <div key={board.id} className="group relative" data-board-card={board.id}>
                  <button
                    type="button"
                    onClick={() => selectBoard(board.id)}
                    className="block w-full overflow-hidden rounded-2xl border border-gray-200 bg-white text-left transition-shadow hover:shadow-md dark:border-[#2f2f2f] dark:bg-[#1c1c1c]"
                  >
                    <div className="aspect-[4/3] w-full bg-gray-100 dark:bg-[#242424]">
                      <CoverMosaic board={board} />
                    </div>
                    <div className="px-3 py-2.5">
                      <p className="truncate text-sm font-semibold text-gray-900 dark:text-white">
                        {board.name}
                      </p>
                      <p className="mt-0.5 text-[11px] text-gray-400 dark:text-gray-500">
                        {board.items.length} item{board.items.length === 1 ? '' : 's'}
                      </p>
                    </div>
                  </button>

                  {confirmDeleteId === board.id ? (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 rounded-2xl border border-red-200 bg-white/95 p-3 text-center dark:border-red-900 dark:bg-[#1c1c1c]/95">
                      <p className="text-xs font-medium text-gray-700 dark:text-gray-200">
                        Delete “{board.name}”?
                      </p>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleDelete(board.id)}
                          data-confirm-delete-board=""
                          className="rounded-full bg-red-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-red-700"
                        >
                          Delete
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="rounded-full px-2 py-1 text-[11px] font-medium text-gray-500 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-[#2a2a2a]"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(board.id)}
                      data-board-card-delete=""
                      aria-label={`Delete ${board.name}`}
                      title="Delete board"
                      className="absolute right-2 top-2 rounded-full bg-white/90 p-1.5 text-gray-400 opacity-0 shadow-sm transition-opacity hover:text-red-600 group-hover:opacity-100 focus-visible:opacity-100 dark:bg-black/60 dark:text-gray-300 dark:hover:text-red-300"
                    >
                      <Trash2 size={13} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {boards.length > 0 && (
            <p className="mt-6 inline-flex items-center gap-1 text-[11px] text-gray-400 dark:text-gray-500">
              <ImageOff size={11} /> Boards are stored on this device and are not shared or synced.
            </p>
          )}
        </div>
      )}

      {modalProduct && (
        <ProductModal
          product={modalProduct}
          isOpen
          onClose={() => setModalProduct(null)}
        />
      )}
    </div>
  );
}
