import type { DealCandidate } from './types';

/**
 * Time-based lanes: the part of a deals page that makes it a *daily* feed
 * rather than a ranked catalog.
 *
 * Three lanes, each derived from evidence the source actually published — no
 * lane is populated by guessing:
 *
 *   - `newToday`   — the source published the promotion in the last 24 hours,
 *                    or (when a source publishes no timestamp at all) we first
 *                    recorded it inside that window. The card wording differs:
 *                    "posted" is a merchant claim, "first seen" is ours.
 *   - `endingSoon` — the merchant published an end time, and it falls inside
 *                    the next 48 hours.
 *   - `popular`    — the source attached a heat signal (community votes), so we
 *                    can rank by what people are actually reacting to.
 *
 * A lane that has nothing honest to show is empty, and the UI hides it. That is
 * deliberate: an "Ending soon" row filled with items that have no end date
 * would be a lie the page cannot back up.
 *
 * Lanes also do not overlap: a deal is claimed by the first lane that takes it,
 * in the order popular → newToday → endingSoon. Without that, the same post
 * appeared in both rails and the page read as if it had half as many deals as
 * it does.
 */

/** How recent a promotion must be to count as "new today". */
export const NEW_TODAY_WINDOW_MS = 24 * 60 * 60 * 1000;
/** How close an end time must be to count as "ending soon". */
export const ENDING_SOON_WINDOW_MS = 48 * 60 * 60 * 1000;
/** Lane rows are rails, not the page: keep them scannable. */
export const LANE_SIZE = 8;

/** What the lanes need to know about a deal; keeps this module store-agnostic. */
export interface LaneInput {
  id: string;
  /** The source's own publication time, when it publishes one. */
  postedAt?: string;
  /** Our first observation, used only when `postedAt` is absent. */
  firstSeenAt?: string;
  endsAt?: string;
  votes?: number;
  /** Selection score, used only to break ties between equally recent deals. */
  score?: number;
}

/** Build a lane input from a selected deal, falling back to our own history. */
export function toLaneInput(
  deal: DealCandidate,
  firstSeenAt?: string
): LaneInput {
  const sale = deal.product.sale;
  return {
    id: deal.product.id,
    postedAt: sale?.postedAt,
    firstSeenAt,
    endsAt: sale?.endsAt,
    votes: sale?.heat?.votes,
    score: deal.score,
  };
}

export interface DealLanes {
  /** Deal ids, newest first. */
  newToday: string[];
  /** Deal ids, soonest-ending first. */
  endingSoon: string[];
  /** Deal ids, most-vouched-for first. */
  popular: string[];
}

const EMPTY_LANES: DealLanes = { newToday: [], endingSoon: [], popular: [] };

function timestamp(iso: string | undefined): number | undefined {
  if (!iso) return undefined;
  const time = Date.parse(iso);
  return Number.isNaN(time) ? undefined : time;
}

/**
 * Build the lane membership lists from the already-selected deals.
 *
 * Pure: `now` is injected, so the same deals and the same clock always produce
 * the same lanes.
 */
export function buildLanes(
  deals: readonly LaneInput[],
  now: Date = new Date()
): DealLanes {
  const current = now.getTime();
  const claimed = new Set<string>();
  const claim = (ids: string[]) => {
    for (const id of ids) claimed.add(id);
    return ids;
  };

  const popular = claim(
    deals
      .filter((deal) => (deal.votes ?? 0) > 0)
      .sort((a, b) => (b.votes ?? 0) - (a.votes ?? 0) || a.id.localeCompare(b.id))
      .slice(0, LANE_SIZE)
      .map((deal) => deal.id)
  );

  const newToday = deals
    .map((deal) => ({
      deal,
      at: timestamp(deal.postedAt) ?? timestamp(deal.firstSeenAt),
      // Only a merchant timestamp may be described as "posted"; the fallback is
      // our own observation and is labelled as such on the card.
      posted: timestamp(deal.postedAt) !== undefined,
    }))
    .filter(
      (entry): entry is { deal: LaneInput; at: number; posted: boolean } =>
        entry.at !== undefined && entry.at <= current && current - entry.at <= NEW_TODAY_WINDOW_MS
    )
    // Equal timestamps happen constantly — a fresh snapshot first-sees a whole
    // run at once — so fall back to the better deal rather than to id order,
    // which would have produced a rail of nothing but one retailer.
    .sort(
      (a, b) =>
        b.at - a.at ||
        (b.deal.score ?? 0) - (a.deal.score ?? 0) ||
        a.deal.id.localeCompare(b.deal.id)
    )
    .filter((entry) => !claimed.has(entry.deal.id))
    .slice(0, LANE_SIZE)
    .map((entry) => entry.deal.id);

  claim(newToday);

  const endingSoon = deals
    .map((deal) => ({ deal, endsAt: timestamp(deal.endsAt) }))
    .filter(
      (entry): entry is { deal: LaneInput; endsAt: number } =>
        entry.endsAt !== undefined &&
        entry.endsAt > current &&
        entry.endsAt - current <= ENDING_SOON_WINDOW_MS
    )
    .sort((a, b) => a.endsAt - b.endsAt || a.deal.id.localeCompare(b.deal.id))
    .filter((entry) => !claimed.has(entry.deal.id))
    .slice(0, LANE_SIZE)
    .map((entry) => entry.deal.id);

  return { newToday, endingSoon, popular };
}

export { EMPTY_LANES };
