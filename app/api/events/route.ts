// ── POST /api/events — behavioural log ingest ───────────────────────────
//
// The browser sends batches of impression/click/cart events here
// (lib/events/client.ts). This route validates them and appends to the
// append-only log that the co-visitation rebuild (and, in future, the ranking
// feature store) reads.
//
// Contract choices:
//
//   · Validation is all-or-nothing per batch. A malformed batch is rejected
//     with the Zod issues so a client bug is visible instead of silently
//     dropping half the traffic.
//   · Ingest never fails the client. A store error returns 202 with
//     `accepted: 0` — the page must not break because analytics is down, and
//     the tracker drops failed batches on purpose (retrying would double-count
//     impressions).
//   · Bandit outcomes are folded in inline. Impressions arrive before the
//     clicks they measure, so incremental counts are what Thompson sampling
//     wants; there is no separate training step.

import { NextResponse } from 'next/server';
import { EventBatchSchema, type EventIngestResult } from '@/types/events';
import { getEventStore } from '@/lib/events/store';
import { recordBanditOutcomes } from '@/search/recommendations/bandit-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ error: 'Body must be JSON' }, { status: 400 });
  }

  const parsed = EventBatchSchema.safeParse(payload);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid event batch', issues: parsed.error.issues.slice(0, 10) },
      { status: 400 }
    );
  }

  const { events } = parsed.data;

  try {
    const store = await getEventStore();
    const result = await store.append(events);

    // Learning is best-effort and never changes the response status: the log is
    // the source of truth and the bandit can always be rebuilt from it.
    const outcome = await recordBanditOutcomes(result.fresh);
    if (outcome) {
      console.log(
        `[events] bandit: ${outcome.arms} arm(s), ${outcome.impressions} impression(s), ${outcome.clicks} click(s)`
      );
    }

    const body: EventIngestResult = {
      // `append` deduplicates by event id, so "accepted" is what landed now.
      accepted: result.accepted,
      duplicates: result.duplicates,
      rejected: Math.max(0, events.length - result.accepted - result.duplicates),
      driver: store.driver,
    };

    console.log(
      `[events] ${body.accepted} accepted, ${body.duplicates} duplicate(s), ${body.rejected} rejected (${body.driver})`
    );
    return NextResponse.json(body);
  } catch (error) {
    console.error('[events] append failed:', error);
    return NextResponse.json(
      { accepted: 0, duplicates: 0, rejected: events.length, driver: 'unavailable' },
      { status: 202 }
    );
  }
}
