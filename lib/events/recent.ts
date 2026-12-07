// ── Recent engagements (seeds for recommendations) ───────────────────────
//
// The co-visitation model is asked "what should this shopper see next?" with a
// list of seed products. Two options existed for sourcing those seeds:
//
//   1. a server-side index of session → recent product ids, or
//   2. a small ring of ids kept next to the existing learned profile.
//
// (2) wins: the ids already live on the device that produced them, the ring
// survives reloads (unlike an in-process index on a serverless host), and it
// costs no extra request. The trade-off — a different device sees a cold
// start — is exactly the same trade-off `lib/learning.ts` already makes for
// brand preferences, so the system stays internally consistent.
//
// Only ids and timestamps are stored. Card details are deliberately not
// duplicated here; they are in the event log and in the snapshot.

const STORAGE_KEY = 'emporika-recent-engagements';
/** Enough to describe a session; decaying anyway, so more adds noise. */
export const MAX_RECENT_ENGAGEMENTS = 24;

export interface RecentEngagement {
  /** Product id, exactly as the provider issued it. */
  id: string;
  at: number;
}

export function loadRecentEngagements(): RecentEngagement[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (entry): entry is RecentEngagement =>
          typeof entry === 'object' &&
          entry !== null &&
          typeof (entry as RecentEngagement).id === 'string' &&
          (entry as RecentEngagement).id.length > 0 &&
          typeof (entry as RecentEngagement).at === 'number'
      )
      .slice(0, MAX_RECENT_ENGAGEMENTS);
  } catch {
    return [];
  }
}

/** Move an id to the front of the ring. Best-effort: storage can be disabled. */
export function rememberEngagement(id: string, now = Date.now()): void {
  if (typeof localStorage === 'undefined' || !id) return;
  try {
    const existing = loadRecentEngagements().filter((entry) => entry.id !== id);
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([{ id, at: now }, ...existing].slice(0, MAX_RECENT_ENGAGEMENTS))
    );
  } catch {
    // Private mode / quota: recommendations fall back to the cold-start row.
  }
}

/**
 * Seed ids, most recent first. `limit` keeps the query string short — the
 * server sums neighbour scores, so eight seeds already describe intent.
 */
export function recentSeedIds(limit = 8): string[] {
  return loadRecentEngagements()
    .slice(0, Math.max(0, limit))
    .map((entry) => entry.id);
}

export function clearRecentEngagements(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}
