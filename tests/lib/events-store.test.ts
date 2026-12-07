// ── Event store tests ───────────────────────────────────────────────────
//
// The event log is the only durable record of what shoppers did, so two
// properties matter more than speed: an appended event is readable back
// unchanged, and a re-sent batch is not counted twice (a duplicate impression
// inflates an arm's denominator and teaches the bandit the wrong thing).
//
// These tests exercise the real file driver (tmp directory, real fs) as well as
// the memory fallback, because the file driver is what a local/dev run uses.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { dayKey, getEventStore, resetEventStore } from '@/lib/events/store';
import { EventBatchSchema, type ClientEvent } from '@/types/events';

function makeEvent(overrides: Partial<ClientEvent> = {}): ClientEvent {
  return {
    id: `evt-${Math.random().toString(36).slice(2, 12)}`,
    kind: 'click',
    ts: Date.UTC(2026, 5, 1, 12, 0, 0),
    sessionId: 'session-aaaaaaaa',
    surface: 'home',
    rowId: 'home:electronics',
    product: { id: 'p1', name: 'Wireless Headphones', type: 'headphones', provider: 'bestbuy' },
    ...overrides,
  } as ClientEvent;
}

describe('event store (file driver)', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'emporika-events-'));
    process.env.EMPORIKA_EVENT_STORE = 'file';
    process.env.EMPORIKA_EVENT_DIR = dir;
    resetEventStore();
  });

  afterEach(async () => {
    delete process.env.EMPORIKA_EVENT_STORE;
    delete process.env.EMPORIKA_EVENT_DIR;
    resetEventStore();
    await rm(dir, { recursive: true, force: true });
  });

  it('writes one JSONL file per UTC day and reads it back unchanged', async () => {
    const store = await getEventStore();
    expect(store.driver).toBe('file');

    const event = makeEvent();
    const result = await store.append([event]);
    expect(result).toMatchObject({ accepted: 1, duplicates: 0 });
    expect(result.fresh.map((item) => item.id)).toEqual([event.id]);

    // Written where the cron builder looks for it, keyed by the event's day.
    const files = await readdir(dir);
    expect(files).toEqual([`${dayKey(event.ts)}.jsonl`]);
    const lines = (await readFile(path.join(dir, files[0]), 'utf8')).trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]).id).toBe(event.id);

    expect(await store.readAll()).toEqual([event]);
  });

  it('appends across calls instead of overwriting', async () => {
    const store = await getEventStore();
    await store.append([makeEvent({ id: 'evt-11111111' })]);
    await store.append([makeEvent({ id: 'evt-22222222' })]);

    const all = await store.readAll();
    expect(all.map((event) => event.id)).toEqual(['evt-11111111', 'evt-22222222']);
  });

  it('recreates the day directory if it disappears between writes', async () => {
    // Live failure: the store was selected, `data/events` was then removed, and
    // `appendFile` failed with ENOENT for the whole batch.
    const store = await getEventStore();
    await store.append([makeEvent({ id: 'evt-before' })]);
    await rm(dir, { recursive: true, force: true });

    const event = makeEvent({ id: 'evt-after' });
    expect(await store.append([event])).toMatchObject({ accepted: 1, duplicates: 0 });
    expect((await store.readAll()).map((item) => item.id)).toEqual(['evt-after']);
  });

  it('does not mark a batch as seen when the write throws', async () => {
    // The ids must only be remembered after a successful write. Marking them up
    // front turned a failed write into permanent data loss: the client's retry
    // was answered "duplicate" and the events were never stored.
    const store = await getEventStore();
    const event = makeEvent({ id: 'evt-retry-me' });

    // A file where the day directory should be makes `mkdir` fail for sure.
    await rm(dir, { recursive: true, force: true });
    await writeFile(dir, 'not a directory');

    await expect(store.append([event])).rejects.toThrow();

    await rm(dir, { force: true });
    expect(await store.append([event])).toMatchObject({ accepted: 1, duplicates: 0 });
    expect((await store.readAll()).map((item) => item.id)).toEqual(['evt-retry-me']);
  });

  it('refuses to count the same event id twice', async () => {
    const store = await getEventStore();
    const event = makeEvent({ id: 'evt-duplicate' });

    expect(await store.append([event])).toMatchObject({ accepted: 1, duplicates: 0 });
    // A retried batch (beacon + fetch, double-click, re-render) must not inflate
    // the log: the second delivery is acknowledged but not written.
    expect(await store.append([event])).toMatchObject({ accepted: 0, duplicates: 1 });
    expect((await store.readAll())).toHaveLength(1);
  });

  it('returns events oldest day first and survives a malformed line', async () => {
    const store = await getEventStore();
    const early = makeEvent({ id: 'evt-early', ts: Date.UTC(2026, 5, 1) });
    const late = makeEvent({ id: 'evt-late', ts: Date.UTC(2026, 5, 3) });
    await store.append([late]);
    await store.append([early]);

    // Simulate a torn write from a killed process.
    const { writeFile } = await import('node:fs/promises');
    await writeFile(path.join(dir, `${dayKey(late.ts)}.jsonl`), '{"id":"truncated\n', {
      flag: 'a',
    });

    const ids = (await store.readAll()).map((event) => event.id);
    expect(ids).toEqual(['evt-early', 'evt-late']);
  });

  it('treats ids already in the log as duplicates after a restart', async () => {
    // Observed live: replaying a stored batch against a freshly started server
    // returned `accepted: 17, duplicates: 0` and doubled the arm's counts.
    const first = await getEventStore();
    const batch = [makeEvent({ id: 'evt-restart-1' }), makeEvent({ id: 'evt-restart-2' })];
    expect(await first.append(batch)).toMatchObject({ accepted: 2 });

    // A restart keeps the file but loses the process ring.
    resetEventStore();
    const second = await getEventStore();
    expect(await second.append(batch)).toMatchObject({ accepted: 0, duplicates: 2 });
    expect(await second.readAll()).toHaveLength(2);
  });
});

describe('event store (memory driver)', () => {
  beforeEach(() => {
    process.env.EMPORIKA_EVENT_STORE = 'memory';
    resetEventStore();
  });

  afterEach(() => {
    delete process.env.EMPORIKA_EVENT_STORE;
    resetEventStore();
  });

  it('keeps events in order and dedupes within the process', async () => {
    const store = await getEventStore();
    expect(store.driver).toBe('memory');

    await store.append([makeEvent({ id: 'evt-aaaaaaaa' })]);
    await store.append([makeEvent({ id: 'evt-bbbbbbbb' })]);
    await store.append([makeEvent({ id: 'evt-aaaaaaaa' })]);

    expect((await store.readAll()).map((event) => event.id)).toEqual([
      'evt-aaaaaaaa',
      'evt-bbbbbbbb',
    ]);
  });

  it('drops everything on reset so tests stay isolated', async () => {
    const store = await getEventStore();
    await store.append([makeEvent()]);
    resetEventStore();
    expect(await (await getEventStore()).readAll()).toEqual([]);
  });
});

describe('event contract', () => {
  it('accepts what the client tracker sends', () => {
    const parsed = EventBatchSchema.safeParse({
      events: [
        makeEvent({ kind: 'impression', slot: 0, armId: 'row:home:lead:covisitation', count: 12 }),
      ],
    });
    expect(parsed.success).toBe(true);
  });

  it('rejects a batch that a hostile page could try', () => {
    // Unbounded batch, unknown kind, and a missing session id.
    expect(EventBatchSchema.safeParse({ events: [] }).success).toBe(false);
    expect(
      EventBatchSchema.safeParse({ events: [makeEvent({ kind: 'exfiltrate' } as never)] }).success
    ).toBe(false);
    expect(
      EventBatchSchema.safeParse({ events: [{ ...makeEvent(), sessionId: undefined }] }).success
    ).toBe(false);
    expect(
      EventBatchSchema.safeParse({
        events: Array.from({ length: 101 }, () => makeEvent()),
      }).success
    ).toBe(false);
  });
});
