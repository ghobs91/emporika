'use client';

// ── Per-recipient exploration ───────────────────────────────────────────
//
// Votes make the ranking *more* certain, which is exactly the failure mode: a
// recipient who upvotes two cookbooks and downvotes a gadget gets a grid of
// nothing but cookbooks, and a great idea two kinds away is never shown, so it
// can never earn a vote. The home rows solved this with a bandit; the gift grid
// is the same problem one recipient at a time.
//
// The arms here are *product kinds*, and the reward is a vote. Kinds the
// recipient has never voted on start at Beta(1, 1) and are sampled each day; the
// sample only decides *presentation* — a few reserved slots, high up — never the
// score, so nothing about the ranking becomes random.
//
// Why a daily pin rather than per-render sampling: the same recipient should see
// the same shortlist on two visits in one day. A pick that changes between
// renders makes every vote ambiguous, because the voter cannot tell whether the
// change came from their vote or from the sampler.

import { evidence, type Ledger } from './ledger';
import { hashString, mulberry32, sampleBeta } from '@/search/recommendations/bandit';

/** Share of the grid reserved for kinds the recipient has not voted on. */
export const EXPLORE_SHARE = 0.15;

/** Do not explore until the shopper has actually expressed a view. */
export const EXPLORE_MIN_VOTES = 3;

/** One candidate per kind: the best-scoring idea of that kind. */
export interface ExplorationCandidate {
  id: string;
  kind: string;
}

export interface ExplorationPick {
  id: string;
  kind: string;
  /** Where to place it (0-based index into the visible grid). */
  slot: number;
  reason: string;
}

export interface ExplorationInput {
  candidates: readonly ExplorationCandidate[];
  ledger: Ledger;
  recipientId: string;
  /** Number of visible ideas, used to place the picks through the grid. */
  total: number;
  now?: number;
  share?: number;
}

/** Decayed vote totals for a recipient, across every dimension. */
export function voteTotals(
  ledger: Ledger,
  recipientId: string,
  now = Date.now()
): { up: number; down: number; total: number } {
  let up = 0;
  let down = 0;
  const counted = new Set<string>();

  for (const row of ledger.rows) {
    if (row.recipientId !== recipientId) continue;
    const key = `${row.dimension}|${row.key}`;
    if (counted.has(key)) continue;
    counted.add(key);
    const seen = evidence(ledger, { recipientId, dimension: row.dimension, key: row.key }, now);
    up += seen.up;
    down += seen.down;
  }

  const round = (value: number): number => Math.round(value * 100) / 100;
  return { up: round(up), down: round(down), total: round(up + down) };
}

function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/**
 * Reserved slots for exploration picks.
 *
 * Spread rather than front-loaded: one in the first screen, the rest through the
 * grid, so an unpicked kind never displaces the recipients' favourites outright.
 */
export function explorationSlots(total: number, count: number): number[] {
  if (count <= 0 || total <= 0) return [];
  const slots: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const spread = Math.round(((i + 1) * total) / (count + 1));
    const slot = Math.min(total - 1, Math.max(1, spread));
    // Keep slots strictly increasing and distinct.
    slots.push(slots.length === 0 ? slot : Math.max(slot, slots[slots.length - 1] + 1));
  }
  return slots.filter((slot) => slot < total).slice(0, count);
}

/**
 * Which unvoted kinds to surface today, deterministically.
 *
 * Deterministic per (recipient, UTC day) so a vote is the only thing that can
 * change the shortlist within a day.
 */
export function planExploration(input: ExplorationInput): ExplorationPick[] {
  const now = input.now ?? Date.now();
  const share = input.share ?? EXPLORE_SHARE;
  const totals = voteTotals(input.ledger, input.recipientId, now);
  if (totals.total < EXPLORE_MIN_VOTES) return [];

  const unvoted = input.candidates.filter((candidate) => {
    const seen = evidence(
      input.ledger,
      { recipientId: input.recipientId, dimension: 'productKind', key: candidate.kind },
      now
    );
    return seen.total === 0;
  });
  if (unvoted.length === 0) return [];

  const rng = mulberry32(hashString(`${input.recipientId}|${utcDay(now)}|explore`));
  const sampled = unvoted
    .map((candidate) => ({
      candidate,
      sample: sampleBeta(1, 1, rng),
      // Stable tiebreak so a re-render without a rng call order change is stable.
      tie: hashString(`${input.recipientId}|${candidate.kind}`),
    }))
    .sort((a, b) => b.sample - a.sample || a.tie - b.tie);

  const wanted = Math.max(1, Math.ceil(share * Math.max(1, input.total)));
  const chosen = sampled.slice(0, Math.min(wanted, sampled.length));
  const slots = explorationSlots(input.total, chosen.length);

  return chosen.map((entry, index) => ({
    id: entry.candidate.id,
    kind: entry.candidate.kind,
    slot: slots[index] ?? input.total - 1,
    reason: `New kind for ${entry.candidate.kind.replace(/-/g, ' ')} — you haven't voted on these yet`,
  }));
}

/** Apply a plan to a sorted list: picks move up into their slots, nothing is dropped. */
export function applyExploration<T extends { id: string }>(
  ordered: readonly T[],
  picks: readonly ExplorationPick[]
): Array<T & { exploration?: { kind: string; reason: string } }> {
  if (picks.length === 0) return ordered.map((entry) => ({ ...entry }));

  const byId = new Map(picks.map((pick) => [pick.id, pick]));
  const remaining = ordered.filter((entry) => !byId.has(entry.id));
  const out: Array<T & { exploration?: { kind: string; reason: string } }> = [];

  for (let index = 0; index < ordered.length; index += 1) {
    const pick = picks.find((entry) => entry.slot === index);
    if (pick) {
      const idea = ordered.find((entry) => entry.id === pick.id);
      if (idea) {
        out.push({ ...idea, exploration: { kind: pick.kind, reason: pick.reason } });
        continue;
      }
    }
    const next = remaining.shift();
    if (next) out.push({ ...next });
  }

  // Any pick whose slot was past the end still ships, at the end.
  for (const pick of picks) {
    if (out.some((entry) => entry.id === pick.id)) continue;
    const idea = ordered.find((entry) => entry.id === pick.id);
    if (idea) out.push({ ...idea, exploration: { kind: pick.kind, reason: pick.reason } });
  }

  return out;
}
