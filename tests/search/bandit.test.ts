// ── Bandit tests (pure Thompson sampling) ────────────────────────────────
//
// The bandit decides which source leads a home row. Its job is not to be
// clever but to be *fair and self-correcting*: an arm that gets clicked
// proportionally more often must win more often, exploration must never die,
// and a session must keep a stable lead while it is looking at the page (a lead
// that changes mid-render is a bug, not personalisation).

import { describe, it, expect } from 'vitest';
import {
  armId,
  armRate,
  decayBandit,
  emptyBanditState,
  rngFrom,
  selectArm,
  updateBandit,
  BANDIT_VERSION,
  DEFAULT_HALF_LIFE_DAYS,
} from '@/search/recommendations/bandit';
import { chooseLead, outcomeFromEvents } from '@/search/recommendations/bandit-service';
import { saveBanditState } from '@/search/recommendations/store';
import type { ClientEvent } from '@/types/events';

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 1);
const leads = ['covisitation', 'shopify', 'bestbuy', 'catalog'] as const;
const electronicsArms = leads.map((lead) => armId('electronics', lead));
const electronicsRow = 'row:electronics';
const rowArm = (lead: string) => `${electronicsRow}:lead:${lead}`;

function drawCounts(
  state: ReturnType<typeof emptyBanditState>,
  armIds: string[],
  draws: number,
  seed: string
): Record<string, number> {
  const counts: Record<string, number> = Object.fromEntries(armIds.map((id) => [id, 0]));
  const rng = rngFrom(seed);
  for (let index = 0; index < draws; index += 1) {
    const choice = selectArm(state, armIds, rng, T0);
    if (choice) counts[choice.armId] = (counts[choice.armId] ?? 0) + 1;
  }
  return counts;
}

describe('arm ids', () => {
  it('names the category and the lead so an impression can be attributed', () => {
    expect(armId('fashion', 'covisitation')).toBe('row:fashion:lead:covisitation');
  });

  it('starts every arm at an uninformative prior', () => {
    const state = emptyBanditState(T0);
    expect(state.version).toBe(BANDIT_VERSION);
    const after = updateBandit(state, {
      armId: electronicsArms[0],
      impressions: 1,
      clicks: 0,
      now: T0,
    });
    const stats = after.arms[electronicsArms[0]];
    expect(stats.alpha).toBe(1);
    expect(stats.beta).toBe(2);
    expect(armRate(stats)).toBeCloseTo(1 / 3, 6);
  });

  it('moves the rate toward the observed click-through rate', () => {
    const state = updateBandit(emptyBanditState(T0), {
      armId: electronicsArms[0],
      impressions: 100,
      clicks: 20,
      now: T0,
    });
    // Beta(1+20, 1+80) → mean 21/102 ≈ 0.206: the observed 0.2 plus the prior.
    expect(armRate(state.arms[electronicsArms[0]])).toBeCloseTo(21 / 102, 6);
  });

  it('records raw counts too, so the evidence is visible', () => {
    let state = updateBandit(emptyBanditState(T0), {
      armId: electronicsArms[0],
      impressions: 10,
      clicks: 3,
      now: T0,
    });
    state = updateBandit(state, {
      armId: electronicsArms[0],
      impressions: 5,
      clicks: 1,
      now: T0 + DAY,
    });
    expect(state.arms[electronicsArms[0]].impressions).toBe(15);
    expect(state.arms[electronicsArms[0]].clicks).toBe(4);
  });

  it('clamps nonsense counts instead of corrupting the posterior', () => {
    const state = updateBandit(emptyBanditState(T0), {
      armId: electronicsArms[0],
      impressions: 5,
      clicks: 99,
      now: T0,
    });
    // Clicks can never exceed impressions.
    expect(state.arms[electronicsArms[0]].alpha).toBe(6);
    expect(state.arms[electronicsArms[0]].beta).toBe(1);

    const noop = updateBandit(emptyBanditState(T0), {
      armId: electronicsArms[0],
      impressions: 0,
      clicks: 0,
      now: T0,
    });
    expect(noop.arms).toEqual({});
  });
});

describe('selectArm', () => {
  it('prefers the arm with the better observed rate', () => {
    let state = updateBandit(emptyBanditState(T0), {
      armId: electronicsArms[0],
      impressions: 200,
      clicks: 40,
      now: T0,
    });
    state = updateBandit(state, {
      armId: electronicsArms[1],
      impressions: 200,
      clicks: 30,
      now: T0,
    });

    // Sampled, not greedy: with a 20%-vs-15% gap over 200 impressions each, the
    // stronger arm must win most draws while the weaker one still gets a fair
    // share (measured: ~345/400 with this seed). Exploration is what stops the
    // bandit from locking in on day one.
    const counts = drawCounts(state, [electronicsArms[0], electronicsArms[1]], 400, 'test');
    expect(counts[electronicsArms[0]]).toBeGreaterThan(counts[electronicsArms[1]]);
    expect(counts[electronicsArms[1]]).toBeGreaterThan(0);
  });

  it('is deterministic for the same seed', () => {
    const state = updateBandit(emptyBanditState(T0), {
      armId: electronicsArms[0],
      impressions: 10,
      clicks: 4,
      now: T0,
    });
    expect(drawCounts(state, electronicsArms, 50, 'same seed')).toEqual(
      drawCounts(state, electronicsArms, 50, 'same seed')
    );
    // ...and different for a different seed, or it is not sampling anything.
    expect(drawCounts(state, electronicsArms, 50, 'other seed')).not.toEqual(
      drawCounts(state, electronicsArms, 50, 'same seed')
    );
  });

  it('gives an unseen arm a real chance', () => {
    const state = updateBandit(emptyBanditState(T0), {
      armId: electronicsArms[0],
      impressions: 50,
      clicks: 20,
      now: T0,
    });
    const counts = drawCounts(state, [electronicsArms[0], electronicsArms[2]], 200, 'explore');
    expect(counts[electronicsArms[2]]).toBeGreaterThan(0);
  });

  it('returns null when given nothing to choose from', () => {
    expect(selectArm(emptyBanditState(T0), [], () => 0.5, T0)).toBeNull();
  });

  it("draws samples inside the beta distribution's support", () => {
    const state = emptyBanditState(T0);
    const rng = rngFrom('support');
    for (let index = 0; index < 100; index += 1) {
      const choice = selectArm(state, electronicsArms, rng, T0);
      expect(choice!.sample).toBeGreaterThanOrEqual(0);
      expect(choice!.sample).toBeLessThanOrEqual(1);
    }
  });
});

describe('decayBandit', () => {
  it('forgets old evidence in whole half-lives and keeps the prior', () => {
    const state = updateBandit(emptyBanditState(T0), {
      armId: electronicsArms[0],
      impressions: 100,
      clicks: 40,
      now: T0,
    });

    const later = decayBandit(state, T0 + DEFAULT_HALF_LIFE_DAYS * DAY, DEFAULT_HALF_LIFE_DAYS);
    const stats = later.arms[electronicsArms[0]];
    // Fresh evidence halves but the prior survives, so the arm is never reset.
    expect(stats.alpha).toBeCloseTo(1 + 20, 6);
    expect(stats.beta).toBeCloseTo(1 + 30, 6);
    expect(stats.impressions).toBe(50);
    expect(stats.clicks).toBe(20);
  });

  it('does not erode the state inside one half-life', () => {
    const state = updateBandit(emptyBanditState(T0), {
      armId: electronicsArms[0],
      impressions: 100,
      clicks: 40,
      now: T0,
    });
    const before = { ...state.arms[electronicsArms[0]] };
    const sameDay = decayBandit(state, T0 + DAY, DEFAULT_HALF_LIFE_DAYS);
    expect(sameDay.arms[electronicsArms[0]].alpha).toBe(before.alpha);
    expect(sameDay.arms[electronicsArms[0]].beta).toBe(before.beta);
  });
});

describe('chooseLead', () => {
  const now = Date.UTC(2026, 0, 2, 9);

  it('returns a stable lead for a session and category', async () => {
    const first = await chooseLead({
      category: 'electronics',
      sessionId: 'session-aaaaaaaa',
      available: leads,
      now,
    });
    const second = await chooseLead({
      category: 'electronics',
      sessionId: 'session-aaaaaaaa',
      available: leads,
      now,
    });
    // The second call is served from the pinned decision, so there is no new
    // sample: the lead and its arm are identical and `sample` is 0.
    expect(second.lead).toBe(first.lead);
    expect(second.armId).toBe(first.armId);
    expect(second.sample).toBe(0);
    expect(leads).toContain(first.lead);
    expect(first.armId).toBe(armId('electronics', first.lead));
  });

  it('keeps its pinned lead when the statistics move under it', async () => {
    // Live failure: electronics flipped covisitation → bestbuy mid-session as
    // soon as the shopper's own clicks shifted the arm statistics. A row whose
    // lead changes under the shopper attributes clicks to an arm that was never
    // shown.
    const first = await chooseLead({
      category: 'fashion',
      sessionId: 'session-bbbbbbbb',
      available: leads,
      now,
    });

    const moved = emptyBanditState(now);
    for (const lead of leads) {
      updateBandit(moved, {
        armId: armId('fashion', lead),
        impressions: 500,
        clicks: lead === first.lead ? 0 : 400,
        now,
      });
    }
    await saveBanditState(moved);

    const second = await chooseLead({
      category: 'fashion',
      sessionId: 'session-bbbbbbbb',
      available: leads,
      now,
    });
    expect(second.lead).toBe(first.lead);
    expect(second.armId).toBe(first.armId);

    await saveBanditState(emptyBanditState(now));
  });

  it('does not pretend to choose when one source is all there is', async () => {
    const decision = await chooseLead({
      category: 'fashion',
      sessionId: 'session-aaaaaaaa',
      available: ['catalog'],
      now,
    });
    expect(decision).toMatchObject({
      lead: 'catalog',
      armId: armId('fashion', 'catalog'),
      sample: 0.5,
    });
  });

  it('reports what the bandit believes about the arm it picked', async () => {
    // The trending response surfaces this, which is how learning is observed on
    // a real run rather than asserted from the code.
    const state = emptyBanditState(now);
    updateBandit(state, { armId: armId('electronics', 'bestbuy'), impressions: 100, clicks: 30, now });
    await saveBanditState(state);

    const decision = await chooseLead({
      category: 'electronics',
      sessionId: 'session-aaaaaaaa',
      available: ['bestbuy', 'catalog'],
      now,
    });

    const bestBuy = decision.armId === armId('electronics', 'bestbuy');
    expect(decision.stats).toMatchObject(
      bestBuy
        ? // Beta posterior: α = 1 prior + 30 clicks, β = 1 prior + 70 misses.
          { impressions: 100, clicks: 30, rate: Number((31 / 102).toFixed(4)) }
        : { impressions: 0, clicks: 0, rate: 0.5 }
    );

    // Leave no learned state behind for the tests that follow.
    await saveBanditState(emptyBanditState(now));
  });

  it('only ever returns an available lead', async () => {
    for (let index = 0; index < 20; index += 1) {
      const decision = await chooseLead({
        category: 'toys',
        sessionId: `session-${String(index).padStart(8, '0')}`,
        available: ['shopify', 'covisitation'],
        now,
      });
      expect(['shopify', 'covisitation']).toContain(decision.lead);
    }
  });
});

describe('outcomeFromEvents', () => {
  const event = (partial: Partial<ClientEvent>): ClientEvent =>
    ({ id: 'evt-0123456', ts: T0, sessionId: 'session-aaaaaaaa', ...partial }) as ClientEvent;

  it('counts impressions by card and clicks by event', () => {
    const outcomes = outcomeFromEvents([
      event({ kind: 'impression', armId: rowArm('b'), count: 12 }),
      event({ kind: 'click', armId: rowArm('b'), product: { id: 'p1', name: 'P1' } }),
      event({ kind: 'click', armId: rowArm('a'), product: { id: 'p2', name: 'P2' } }),
      event({ kind: 'impression', armId: rowArm('a'), count: 12 }),
    ]);

    expect(outcomes.get(rowArm('b'))).toEqual({ impressions: 12, clicks: 1 });
    expect(outcomes.get(rowArm('a'))).toEqual({ impressions: 12, clicks: 1 });
  });

  it('counts one card per event when no count is given', () => {
    const outcomes = outcomeFromEvents([event({ kind: 'impression', armId: rowArm('a') })]);
    expect(outcomes.get(rowArm('a'))).toEqual({ impressions: 1, clicks: 0 });
  });

  it('ignores events without an arm id and kinds that are not a reward', () => {
    const outcomes = outcomeFromEvents([
      event({ kind: 'click', product: { id: 'p1', name: 'P1' } }),
      event({ kind: 'impression' }),
      event({ kind: 'add_to_cart', armId: rowArm('a'), product: { id: 'p1', name: 'P1' } }),
      event({ kind: 'dismiss', armId: rowArm('a') }),
    ]);
    expect(outcomes.size).toBe(0);
  });
});
