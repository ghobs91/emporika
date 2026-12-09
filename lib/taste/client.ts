// ── Browser adapter for the taste ledger ────────────────────────────────
//
// One cached snapshot, one subscription list. The cache matters: React's
// `useSyncExternalStore` compares snapshots by identity, so rebuilding the
// vector on every read would re-render every card on every keystroke.
//
// The vector folds in the implicit profile from `lib/learning.ts` (brands,
// product types, price bands) at half strength, which is the only place the two
// learning channels are joined — so the sheet and the ranker cannot disagree.
// The retailer is absent from both channels on purpose: which retailers are
// searched is the shopper's filter, never a learned guess.

import {
  TASTE_STORAGE_KEY,
  buildTasteVector,
  emptyLedger,
  emptyVector,
  forgetDimension,
  recordVote,
  revertVote,
  sanitizeLedgerLike,
  type TasteDimension,
  type TasteFacets,
  type TasteLedger,
  type TasteVector,
} from './ledger';
import { loadLearnedProfile, clearLearnedProfile } from '@/lib/learning';

let cachedLedger: TasteLedger | null = null;
let cachedVector: TasteVector | null = null;
let version = 0;

const listeners = new Set<() => void>();

function recompute(): void {
  const implicit = loadLearnedProfile();
  cachedVector = buildTasteVector(cachedLedger ?? emptyLedger(), implicit);
  version += 1;
}

function read(): TasteLedger {
  if (cachedLedger) return cachedLedger;
  if (typeof localStorage === 'undefined') {
    cachedLedger = emptyLedger();
    recompute();
    return cachedLedger;
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    cachedLedger = raw ? sanitizeLedgerLike(JSON.parse(raw)) : emptyLedger();
  } catch {
    cachedLedger = emptyLedger();
  }
  recompute();
  return cachedLedger;
}

function write(next: TasteLedger): void {
  cachedLedger = next;
  recompute();
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Private mode / quota: votes stay in memory for this tab.
    }
  }
  for (const listener of listeners) listener();
}

const STORAGE_KEY = TASTE_STORAGE_KEY;

/** Vote notifications, so banners can explain what just changed. */
export interface TasteVoteEvent {
  facets: TasteFacets;
  direction: 'up' | 'down' | 'undo';
}

const voteListeners = new Set<(event: TasteVoteEvent) => void>();

export function subscribeTasteVotes(listener: (event: TasteVoteEvent) => void): () => void {
  voteListeners.add(listener);
  return () => voteListeners.delete(listener);
}

function emitVote(event: TasteVoteEvent): void {
  for (const listener of voteListeners) listener(event);
}

export function subscribeTaste(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Stable snapshot for `useSyncExternalStore`. */
export function tasteLedgerSnapshot(): TasteLedger {
  return read();
}

export function tasteVectorSnapshot(): TasteVector {
  read();
  return cachedVector ?? emptyVector();
}

/** Server render has no localStorage: always the empty vector. */
export function tasteServerSnapshot(): TasteVector {
  return EMPTY_SERVER_VECTOR;
}

const EMPTY_SERVER_VECTOR = emptyVector();

export function tasteVersion(): number {
  read();
  return version;
}

/** Record a thumbs up / down. Returns the new ledger. */
export function voteOnProduct(
  facets: TasteFacets,
  vote: 'up' | 'down',
  now = Date.now()
): TasteLedger {
  const next = recordVote(read(), facets, vote, { now });
  write(next);
  emitVote({ facets, direction: vote });
  return next;
}

/** Undo a vote on this product, restoring the previous ranking. */
export function undoVote(facets: TasteFacets, now = Date.now()): TasteLedger {
  const next = revertVote(read(), facets, { now });
  write(next);
  emitVote({ facets, direction: 'undo' });
  return next;
}

/**
 * Lift a group-level suppression ("show rugs again"). The votes themselves stay
 * on record — only the standing "never show me these" is withdrawn.
 */
export function unhideDimension(
  dimension: TasteDimension,
  key: string,
  now = Date.now()
): TasteLedger {
  const next = forgetDimension(read(), dimension, key, { now });
  write(next);
  return next;
}

/** Wipe explicit votes, the implicit profile, and the cached vector. */
export function clearTaste(): void {
  clearLearnedProfile();
  write(emptyLedger());
}

export function currentVoteFor(productId: string): 1 | -1 | 0 {
  const vote = read().products[productId];
  return vote ? vote.vote : 0;
}
