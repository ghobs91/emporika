'use client';

// ── Taste hook: one subscription, one vector ────────────────────────────
//
// Cards, rows and the summary sheet all read the same snapshot, so a vote
// anywhere updates the ranking everywhere on the next paint.

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  clearTaste,
  currentVoteFor,
  subscribeTaste,
  subscribeTasteVotes,
  tasteServerSnapshot,
  tasteVectorSnapshot,
  undoVote,
  unhideDimension,
  voteOnProduct,
  type TasteVoteEvent,
} from '@/lib/taste/client';
import {
  compactVector,
  facetsFor,
  summarizeSuppressed,
  summarizeTaste,
  tasteAffinity,
  vectorIsEmpty,
  type Suppression,
  type TasteAffinity,
  type TasteDimension,
  type TasteFacets,
  type TasteSummaryEntry,
  type TasteVector,
} from '@/lib/taste/ledger';

export interface UseTasteResult {
  vector: TasteVector;
  /** Top dimensions, strongest first — drives the summary sheet. */
  summary: TasteSummaryEntry[];
  /** Groups currently hidden from the lists ("rugs", a brand). */
  hiddenGroups: Suppression[];
  /** Number of explicit votes on record. */
  votes: number;
  hasSignal: boolean;
  isVoted: (productId: string) => 1 | -1 | 0;
  affinityFor: (facets: TasteFacets) => TasteAffinity;
  vote: (facets: TasteFacets, direction: 'up' | 'down') => void;
  undo: (facets: TasteFacets) => void;
  /** Lift a group-level suppression so its products come back. */
  unhide: (dimension: TasteDimension, key: string) => void;
  clear: () => void;
  /** Trimmed vector for the request body / explore query string. */
  wireVector: TasteVector;
}

export function useTaste(): UseTasteResult {
  const vector = useSyncExternalStore(
    subscribeTaste,
    tasteVectorSnapshot,
    tasteServerSnapshot
  );

  const summary = useMemo(() => summarizeTaste(vector), [vector]);
  const hiddenGroups = useMemo(() => summarizeSuppressed(vector), [vector]);
  const wireVector = useMemo(() => compactVector(vector), [vector]);
  const hasSignal = useMemo(() => !vectorIsEmpty(vector), [vector]);

  const vote = useCallback((facets: TasteFacets, direction: 'up' | 'down') => {
    voteOnProduct(facets, direction);
  }, []);

  const undo = useCallback((facets: TasteFacets) => {
    undoVote(facets);
  }, []);

  const unhide = useCallback((dimension: TasteDimension, key: string) => {
    unhideDimension(dimension, key);
  }, []);

  const clear = useCallback(() => {
    clearTaste();
  }, []);

  const affinityFor = useCallback(
    (facets: TasteFacets) => tasteAffinity(facets, vector),
    [vector]
  );

  return {
    vector,
    summary,
    hiddenGroups,
    votes: vector.votes,
    hasSignal,
    isVoted: currentVoteFor,
    affinityFor,
    vote,
    undo,
    unhide,
    clear,
    wireVector,
  };
}

export { facetsFor };

/**
 * The vote that just happened, cleared after `durationMs`.
 *
 * Used to keep "moved up 3" markers on the cards for a moment after the
 * re-rank, then let them fade: a permanent badge would read as a property of
 * the product rather than a record of what the shopper's vote just did.
 */
export function useRecentVote(durationMs = 6000): TasteVoteEvent | null {
  const [event, setEvent] = useState<TasteVoteEvent | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = subscribeTasteVotes((next) => {
      if (timer) clearTimeout(timer);
      setEvent(next.direction === 'undo' ? null : next);
      timer = setTimeout(() => setEvent(null), durationMs);
    });
    return () => {
      unsubscribe();
      if (timer) clearTimeout(timer);
    };
  }, [durationMs]);

  return event;
}

export interface VoteBaseline {
  /**
   * The order each keyed list was showing when the latest vote landed.
   * `null` when no vote is fresh, or after `holdMs`.
   */
  before: Record<string, readonly string[]> | null;
  /**
   * Hand the hook what this render shows, keyed per list. Call it at the end of
   * the render with the personalised output.
   */
  record: (orders: Record<string, readonly string[]>) => void;
}

/**
 * The order a list was showing immediately before the latest vote.
 *
 * A movement is only true against a list the shopper can see: the server-ranked
 * index is not the position on screen, because the personalisation head is
 * diversified even at zero votes. Recording each render's order and snapshotting
 * it inside the vote handler works because the handler runs from the click,
 * before React commits the vote's own re-render — so the ref still holds the
 * list as it was clicked. The snapshot outlives that re-render (and any that
 * follow it) so the badge and the banner keep describing the same move.
 */
export function useVoteBaseline(holdMs = 12000): VoteBaseline {
  const live = useRef<Record<string, readonly string[]>>({});
  const [before, setBefore] = useState<Record<string, readonly string[]> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const record = useCallback((orders: Record<string, readonly string[]>) => {
    live.current = orders;
  }, []);

  useEffect(() => {
    const unsubscribe = subscribeTasteVotes((next) => {
      if (next.direction === 'undo') return;
      setBefore({ ...live.current });
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setBefore(null), holdMs);
    });
    return () => {
      unsubscribe();
      if (timer.current) clearTimeout(timer.current);
    };
  }, [holdMs]);

  return { before, record };
}
