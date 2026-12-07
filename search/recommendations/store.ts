// ── Recommendation state: persistence + process cache ───────────────────
//
// Two pieces of derived state are kept between requests:
//
//   · the co-visitation snapshot (search/recommendations/covisitation.ts),
//     rebuilt by the cron route, and
//   · the bandit's arm statistics (search/recommendations/bandit.ts),
//     written on every reward update.
//
// Both go through the existing named snapshot store, so they are durable on
// Netlify Blobs and process-local in `next dev`. Reads are cached in-process
// with a short TTL because the trending route is the hottest path on the site
// and neither value changes per request — the bandit's cache is also
// explicitly invalidated by `recordBanditOutcome`, so a click is reflected on
// the next page load rather than after the TTL.
//
// Every function here is failure-tolerant: a missing snapshot or a store error
// degrades to "no recommendations", never to a broken home page.

import { getSnapshotStore, STORE_NAMES } from '@/lib/snapshot-store';
import type { CovisitationSnapshot } from './covisitation';
import { COVISITATION_VERSION } from './covisitation';
import type { BanditState } from './bandit';
import { decayBandit, emptyBanditState, BANDIT_VERSION } from './bandit';

const COVISITATION_KEY = 'covisitation/snapshot';
const BANDIT_KEY = 'bandit/state';
const DECISIONS_KEY = 'bandit/decisions';

/** Snapshot freshness check for a request path; the cron owns the rebuild. */
const SNAPSHOT_TTL_MS = 60_000;
const BANDIT_TTL_MS = 15_000;

let snapshotCache: { value: CovisitationSnapshot | null; at: number } | null = null;
let banditCache: { value: BanditState | null; at: number } | null = null;
let decisionCache: { value: DecisionTable; at: number } | null = null;

function store() {
  return getSnapshotStore(STORE_NAMES.recommendations);
}

export async function loadCovisitationSnapshot(now = Date.now()): Promise<CovisitationSnapshot | null> {
  if (snapshotCache && now - snapshotCache.at < SNAPSHOT_TTL_MS) return snapshotCache.value;

  try {
    const value = await store().get<CovisitationSnapshot>(COVISITATION_KEY);
    // Version mismatch means the snapshot was written by a different model
    // shape; treating it as absent is safer than reading it with new semantics.
    const usable = value && value.version === COVISITATION_VERSION ? value : null;
    snapshotCache = { value: usable, at: now };
    return usable;
  } catch (error) {
    console.warn('Covisitation snapshot unreadable; recommendations disabled.', error);
    snapshotCache = { value: null, at: now };
    return null;
  }
}

export async function saveCovisitationSnapshot(snapshot: CovisitationSnapshot): Promise<void> {
  await store().set(COVISITATION_KEY, snapshot);
  snapshotCache = { value: snapshot, at: Date.now() };
}

export async function loadBanditState(now = Date.now()): Promise<BanditState> {
  if (banditCache && now - banditCache.at < BANDIT_TTL_MS && banditCache.value) {
    return decayBandit(banditCache.value, now);
  }

  let value: BanditState | null = null;
  try {
    const stored = await store().get<BanditState>(BANDIT_KEY);
    value = stored && stored.version === BANDIT_VERSION ? stored : null;
  } catch (error) {
    console.warn('Bandit state unreadable; falling back to the configured lead order.', error);
  }

  const state = value ?? emptyBanditState(now);
  banditCache = { value: state, at: now };
  return decayBandit(state, now);
}

export async function saveBanditState(state: BanditState): Promise<void> {
  await store().set(BANDIT_KEY, state);
  banditCache = { value: state, at: Date.now() };
}

/** Test seam: drop both caches (the stores themselves keep their contents). */
export function resetRecommendationCache(): void {
  snapshotCache = null;
  banditCache = null;
  decisionCache = null;
}

// ── Pinned row decisions ────────────────────────────────────────────────
//
// The bandit samples once and then *pins* the result for (session, row, UTC
// day). Without the pin the same session changed leads during a day as soon as
// its own clicks moved the arm statistics, because the RNG seed was stable but
// the distributions were not — reproduced live: electronics went
// covisitation → bestbuy mid-session. That breaks attribution (the click was
// earned by a row that no longer exists) and is exactly the "a lead that
// changes mid-render is a bug" case the service promises not to have.

export interface DecisionRecord {
  lead: string;
  armId: string;
}

export interface DecisionTable {
  version: 1;
  day: string;
  entries: Record<string, DecisionRecord>;
}

/** Beyond this the table is rebuilt; a day of sessions never gets close. */
const MAX_DECISIONS = 20_000;

function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

function decisionKey(sessionId: string, category: string): string {
  return `${sessionId}|${category}`;
}

async function loadDecisionTable(now: number): Promise<DecisionTable> {
  const day = utcDay(now);
  if (decisionCache && decisionCache.value.day === day) return decisionCache.value;

  let table: DecisionTable | null = null;
  try {
    const stored = await store().get<DecisionTable>(DECISIONS_KEY);
    if (stored && stored.version === 1 && stored.day === day) table = stored;
  } catch (error) {
    console.warn('Row decisions unreadable; sampling a fresh lead.', error);
  }

  const value: DecisionTable = table ?? { version: 1, day, entries: {} };
  decisionCache = { value, at: now };
  return value;
}

export async function loadDecision(
  sessionId: string,
  category: string,
  now = Date.now()
): Promise<DecisionRecord | null> {
  try {
    const table = await loadDecisionTable(now);
    return table.entries[decisionKey(sessionId, category)] ?? null;
  } catch {
    return null;
  }
}

export async function saveDecision(
  sessionId: string,
  category: string,
  record: DecisionRecord,
  now = Date.now()
): Promise<void> {
  try {
    const table = await loadDecisionTable(now);
    const entries = { ...table.entries, [decisionKey(sessionId, category)]: record };
    const next: DecisionTable = {
      version: 1,
      day: table.day,
      entries: Object.keys(entries).length > MAX_DECISIONS ? { [decisionKey(sessionId, category)]: record } : entries,
    };
    decisionCache = { value: next, at: now };
    await store().set(DECISIONS_KEY, next);
  } catch (error) {
    console.warn('Row decision could not be saved; the lead stays in-process only.', error);
  }
}
