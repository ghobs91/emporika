// ── GET|POST /api/cron/rebuild-covisitation ─────────────────────────────
//
// Rebuilds the item-item co-visitation model from the interaction log and
// persists it for the trending route to read. Hourly in `vercel.json`.
//
// Auth follows the existing cron route: `Authorization: Bearer <CRON_SECRET>`,
// enforced only when the secret is configured, so a local `curl` works without
// one and production is not open to the public.
//
// The rebuild is a single pass over the log, which is the one place a big
// retailer integration would need pagination or windowing — it currently reads
// everything because the log is a few thousand lines per day at this scale, and
// correctness beats a premature index.

import { NextResponse } from 'next/server';
import { getEventStore } from '@/lib/events/store';
import { buildCovisitation, type CovisitationSnapshot } from '@/search/recommendations/covisitation';
import { saveCovisitationSnapshot } from '@/search/recommendations/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Only the recent past matters: older engagements are decayed to noise. */
const LOOKBACK_DAYS = 30;

function authorised(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return true;
  const header = request.headers.get('authorization') ?? '';
  return header === `Bearer ${secret}`;
}

async function rebuild() {
  const startedAt = Date.now();
  const store = await getEventStore();
  const events = await store.readAll();

  const cutoff = startedAt - LOOKBACK_DAYS * 86_400_000;
  const windowed = events.filter((event) => event.ts >= cutoff);

  const snapshot: CovisitationSnapshot = buildCovisitation(windowed, { now: startedAt });
  await saveCovisitationSnapshot(snapshot);

  const stats = {
    ok: true,
    driver: store.driver,
    read: events.length,
    windowed: windowed.length,
    engagedEvents: snapshot.events,
    sessions: snapshot.sessions,
    items: Object.keys(snapshot.items).length,
    /** Items with at least one neighbour — the ones a row can actually use. */
    itemsWithNeighbors: Object.values(snapshot.items).filter((item) => item.neighbors.length > 0).length,
    builtAt: snapshot.builtAt,
    tookMs: Date.now() - startedAt,
  };

  console.log('[cron] co-visitation rebuilt', stats);
  return stats;
}

export async function GET(request: Request) {
  if (!authorised(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    return NextResponse.json(await rebuild());
  } catch (error) {
    console.error('[cron] co-visitation rebuild failed:', error);
    return NextResponse.json({ ok: false, error: 'Rebuild failed' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  return GET(request);
}
