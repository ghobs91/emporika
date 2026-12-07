// ── Bandit service: the IO boundary ─────────────────────────────────────
//
// Wraps the pure bandit (search/recommendations/bandit.ts) with persistence and
// request-level helpers. Kept separate so the sampling maths stays testable and
// side-effect free.
//
// Two rules make the learned choice safe to run on a live home page:
//
//   · Per-session seeding. The RNG is seeded from (session, row, UTC day), so a
//     visitor sees a stable lead while browsing and holds it for the day. A
//     per-request coin flip would destroy the causal link between the arm and
//     the click it is supposed to learn from.
//   · Fail-open. If state cannot be loaded, the caller's default lead order is
//     used and the arm id is still returned for attribution.

import type { ClientEvent } from '@/types/events';
import {
  armId,
  armRate,
  decayBandit,
  emptyBanditState,
  rngFrom,
  selectArm,
  updateBandit,
  type ArmStats,
  type BanditState,
  type Lead,
} from './bandit';
import { loadBanditState, loadDecision, saveBanditState, saveDecision } from './store';

export interface ArmSnapshot {
  impressions: number;
  clicks: number;
  /** Beta posterior mean α/(α+β), the arm's current estimated click rate. */
  rate: number;
}

export interface LeadDecision {
  lead: Lead;
  armId: string;
  sample: number;
  /**
   * What the bandit currently believes about the chosen arm. Surfaced in the
   * trending response so the learning can be *observed* (post events, watch the
   * rate move) instead of being asserted from the code.
   */
  stats: ArmSnapshot;
}

function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

function snapshot(arm: ArmStats | undefined): ArmSnapshot {
  return {
    impressions: arm?.impressions ?? 0,
    clicks: arm?.clicks ?? 0,
    rate: Number(armRate(arm).toFixed(4)),
  };
}

/**
 * Choose the lead source for one row.
 *
 * `available` is the set of leads that actually have products for this row
 * right now — an arm with nothing behind it must never be selected, or the row
 * renders empty and the bandit learns from a self-inflicted zero.
 */
export async function chooseLead(params: {
  category: string;
  sessionId: string;
  available: readonly Lead[];
  now?: number;
}): Promise<LeadDecision> {
  const now = params.now ?? Date.now();
  const available = params.available;
  const fallbackLead = available[0] ?? 'catalog';
  const fallback: LeadDecision = {
    lead: fallbackLead,
    armId: armId(params.category, fallbackLead),
    sample: 0.5,
    stats: { impressions: 0, clicks: 0, rate: 0.5 },
  };

  if (available.length <= 1) return fallback;

  // Per-step timing, logged only when a step is slow. The persisted reads and
  // writes live on whatever store the host provides, and on a Netlify cold
  // invocation that round-trip was observed to outlast the platform's function
  // ceiling while the retailer fetches had long finished (2026-12-07: the only
  // surviving trace was 'Products grouped by department' with no 'Row leads'
  // line, i.e. the request died inside this function). Splitting the cost into
  // read/write makes that observable instead of inferred.
  const startedAt = Date.now();

  const pinned = await loadDecision(params.sessionId, params.category, now);
  const pinnedAt = Date.now();
  if (pinned) {
    const lead = available.find((candidate) => candidate === pinned.lead);
    // A pinned lead that no longer has products behind it is dropped rather
    // than served empty; the next request samples again.
    if (lead) {
      try {
        const state = await loadBanditState(now);
        return { lead, armId: pinned.armId, sample: 0, stats: snapshot(state.arms[pinned.armId]) };
      } catch {
        return { lead, armId: pinned.armId, sample: 0, stats: { impressions: 0, clicks: 0, rate: 0.5 } };
      }
    }
  }

  try {
    const state = await loadBanditState(now);
    const stateAt = Date.now();
    const choice = selectArm(
      state,
      available.map((lead) => armId(params.category, lead)),
      rngFrom(params.sessionId, params.category, utcDay(now)),
      now
    );
    if (!choice) return fallback;

    const lead = available.find((candidate) => armId(params.category, candidate) === choice.armId);
    if (!lead) return fallback;
    // Pin the decision for the rest of the UTC day: a row whose lead changes
    // under the shopper teaches the bandit from a click it did not cause.
    await saveDecision(params.sessionId, params.category, { lead, armId: choice.armId }, now);
    const savedAt = Date.now();
    if (savedAt - startedAt > SLOW_LEAD_MS) {
      console.warn(
        `[bandit] slow lead selection for ${params.category}: decisionRead=${pinnedAt - startedAt}ms banditRead=${stateAt - pinnedAt}ms decisionWrite=${savedAt - stateAt}ms`
      );
    }
    return {
      lead,
      armId: choice.armId,
      sample: choice.sample,
      stats: snapshot(state.arms[choice.armId]),
    };
  } catch (error) {
    console.warn('Bandit selection failed; using the default lead order.', error);
    return fallback;
  }
}

/** Above this, one lead selection is worth a warning in the platform logs. */
const SLOW_LEAD_MS = 500;

export interface BanditOutcomeSummary {
  arms: number;
  impressions: number;
  clicks: number;
}

/**
 * Fold a batch of client events into arm statistics.
 *
 * Impressions and clicks are counted per event (one event = one card), which
 * matches how the tracker emits them: `trackImpressions` writes an impression
 * per painted card and a click carries the same armId.
 */
export function outcomeFromEvents(
  events: readonly ClientEvent[]
): Map<string, { impressions: number; clicks: number }> {
  const perArm = new Map<string, { impressions: number; clicks: number }>();

  for (const event of events) {
    if (!event.armId) continue;
    const bucket = perArm.get(event.armId) ?? { impressions: 0, clicks: 0 };
    if (event.kind === 'impression') bucket.impressions += event.count ?? 1;
    else if (event.kind === 'click') bucket.clicks += event.count ?? 1;
    else continue;
    perArm.set(event.armId, bucket);
  }

  return perArm;
}

/** Apply a batch's outcomes and persist. Returns null when nothing changed. */
export async function recordBanditOutcomes(
  events: readonly ClientEvent[],
  now = Date.now()
): Promise<BanditOutcomeSummary | null> {
  const perArm = outcomeFromEvents(events);
  if (perArm.size === 0) return null;

  const summary: BanditOutcomeSummary = { arms: perArm.size, impressions: 0, clicks: 0 };

  try {
    const state: BanditState = decayBandit(await loadBanditState(now), now);
    for (const [id, counts] of perArm) {
      updateBandit(state, {
        armId: id,
        impressions: counts.impressions,
        clicks: counts.clicks,
        now,
      });
      summary.impressions += counts.impressions;
      summary.clicks += counts.clicks;
    }
    await saveBanditState(state);
    return summary;
  } catch (error) {
    console.warn('Bandit update failed; the batch is used for learning only.', error);
    return null;
  }
}

export { emptyBanditState };

/**
 * Every arm the bandit has ever scored, for observability only.
 *
 * The home page never reads this; it exists so a real run can show that a click
 * moved the numbers instead of asking the reader to trust the code.
 */
export async function banditView(now = Date.now()): Promise<Record<string, ArmSnapshot>> {
  try {
    const state = await loadBanditState(now);
    return Object.fromEntries(
      Object.entries(state.arms)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([id, arm]) => [id, snapshot(arm)])
    );
  } catch (error) {
    console.warn('Bandit state unreadable for the debug view.', error);
    return {};
  }
}
