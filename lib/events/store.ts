// ── Event store ─────────────────────────────────────────────────────────
//
// Append-only behavioural log, used by the co-visitation builder and the row
// bandit. Three drivers, chosen once per process:
//
//   · `file`   — JSONL under `data/events/YYYY-MM-DD.jsonl`. Default in local
//                development and anywhere a writable working directory exists.
//                It is the driver a real end-to-end run uses, and it is what
//                `scripts` and curl-driven checks read.
//   · `blobs`  — Netlify Blobs, when the function runtime injects
//                `NETLIFY_BLOBS_CONTEXT` (same detection as the deals snapshot
//                store). Day-keyed JSON arrays; append is read-modify-write.
//   · `memory` — process-local. Used by tests and as the last-resort fallback
//                when nothing durable is available. Explicitly *not* durable.
//
// Selection order: `EMPORIKA_EVENT_STORE` (explicit) → Netlify Blobs → file
// (when the directory is writable) → memory. The chosen driver is logged once,
// because silently degrading to memory is the failure mode that makes a
// "learning" system look broken months later.

import { appendFile, mkdir, readdir, readFile, access } from 'node:fs/promises';
import path from 'node:path';
import { constants as fsConstants } from 'node:fs';
import type { ClientEvent } from '@/types/events';

export type EventStoreDriver = 'file' | 'blobs' | 'memory';

export interface AppendResult {
  /** Events written by this call. */
  accepted: number;
  /** Events skipped because this process already appended their id. */
  duplicates: number;
  /**
   * The events that were actually written. Callers that learn from the batch
   * (bandit outcomes, the interest profile) must use this, not the input: a
   * client that re-sends a batch for any reason would otherwise train twice on
   * the same impressions and teach the arm a denominator it never had.
   */
  fresh: ClientEvent[];
}

export interface EventStore {
  readonly driver: EventStoreDriver;
  /** Append events, skipping ids this process has already seen. */
  append(events: readonly ClientEvent[]): Promise<AppendResult>;
  /** Every stored event, oldest file first. Malformed lines are skipped. */
  readAll(): Promise<ClientEvent[]>;
}

const BLOBS_STORE = 'emporika-events';
const DEFAULT_DIR = path.join(process.cwd(), 'data', 'events');

/** UTC day key, so the same event lands in the same file on every host. */
export function dayKey(ts: number): string {
  return new Date(ts).toISOString().slice(0, 10);
}

/**
 * Bounded process-level memory of appended event ids.
 *
 * The log is append-only and never rewritten, so a duplicate would live in it
 * forever and inflate the co-visitation pairs — a client that flushes twice
 * (timer plus `pagehide`) is a realistic case, not a theoretical one. This only
 * has to cover the retry window of live traffic, hence a ring, not the whole
 * log: a full-log scan on every POST would be far more expensive than a rare
 * duplicate surviving a process restart.
 */
const RECENT_LIMIT = 20_000;
const recentIds = new Set<string>();
const recentOrder: string[] = [];

/**
 * Event ids already present in durable storage, per UTC day.
 *
 * The ring covers the retry window inside one process; this covers the restart
 * boundary. Without it a second flush after a deploy re-appended ids the log
 * already held — observed live: a replay of a stored batch returned
 * `accepted: 17, duplicates: 0` on a freshly started server. The co-visitation
 * builder de-dupes by id, so pairs stayed clean, but the bandit trained twice on
 * the same impressions and clicks.
 *
 * Seeded lazily from storage (one read per day per process) and pruned to the
 * last few days, so the cost stays proportional to a day of traffic.
 */
const dayIds = new Map<string, Set<string>>();
const MAX_DAY_INDEXES = 3;

function indexDayIds(day: string): Set<string> {
  const existing = dayIds.get(day);
  if (existing) return existing;
  const created = new Set<string>();
  dayIds.set(day, created);
  while (dayIds.size > MAX_DAY_INDEXES) {
    const oldest = [...dayIds.keys()].sort()[0];
    if (oldest === day) break;
    dayIds.delete(oldest);
  }
  return created;
}

/**
 * Splits a batch into new and already-seen events **without touching the ring**.
 *
 * The ring is only updated by `remember`, once the events are actually
 * persisted. Marking ids up front looked equivalent and was not: a failed write
 * (observed live — `ENOENT` after the event directory was removed) left every
 * id marked, so the client's next flush was answered "20 duplicates" and those
 * events were lost for good.
 */
function seen(event: ClientEvent): boolean {
  if (recentIds.has(event.id)) return true;
  return dayIds.get(dayKey(event.ts))?.has(event.id) ?? false;
}

function selectNew(events: readonly ClientEvent[]): { fresh: ClientEvent[]; duplicates: number } {
  const fresh: ClientEvent[] = [];
  let duplicates = 0;
  for (const event of events) {
    if (seen(event)) duplicates += 1;
    else fresh.push(event);
  }
  return { fresh, duplicates };
}

/** Records persisted event ids so a retried batch is recognised as a duplicate. */
function remember(events: readonly ClientEvent[]): void {
  for (const event of events) {
    indexDayIds(dayKey(event.ts)).add(event.id);
    if (recentIds.has(event.id)) continue;
    recentIds.add(event.id);
    recentOrder.push(event.id);
  }
  while (recentOrder.length > RECENT_LIMIT) {
    const evicted = recentOrder.shift();
    if (evicted) recentIds.delete(evicted);
  }
}

function eventDir(): string {
  return process.env.EMPORIKA_EVENT_DIR || DEFAULT_DIR;
}

async function isWritableDir(dir: string): Promise<boolean> {
  try {
    await mkdir(dir, { recursive: true });
    await access(dir, fsConstants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Loads a day's stored ids into the index, once per process.
 *
 * A missing file is not an error — it just means the day has seen no events
 * yet — so the empty set is cached and no further reads happen.
 */
async function seedDays(days: readonly string[], dir = eventDir()): Promise<void> {
  for (const day of days) {
    if (dayIds.has(day)) continue;
    const set = indexDayIds(day);
    try {
      const raw = await readFile(path.join(dir, `${day}.jsonl`), 'utf8');
      for (const line of raw.split('\n')) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line) as ClientEvent;
          if (parsed?.id) set.add(parsed.id);
        } catch {
          // Malformed line: `readAll` skips it too, so nothing to index.
        }
      }
    } catch {
      // No file for this day yet.
    }
  }
}

/** Same idea for the Blobs driver, which reads whole day arrays anyway. */
async function seedBlobDays(days: readonly string[]): Promise<void> {
  const pending = days.filter((day) => !dayIds.has(day));
  if (pending.length === 0) return;
  try {
    const { getStore } = await import('@netlify/blobs');
    const blobs = getStore(BLOBS_STORE);
    for (const day of pending) {
      const set = indexDayIds(day);
      const values = ((await blobs.get(`events/${day}.json`, { type: 'json' })) as ClientEvent[] | null) ?? [];
      for (const value of values) if (value?.id) set.add(value.id);
    }
  } catch (error) {
    console.warn('Event day index could not be seeded; relying on the in-process ring.', error);
  }
}

// ── file driver ─────────────────────────────────────────────────────────

function createFileStore(dir: string): EventStore {
  return {
    driver: 'file',
    async append(events) {
      await seedDays([...new Set(events.map((event) => dayKey(event.ts)))]);
      const { fresh, duplicates } = selectNew(events);
      const byDay = new Map<string, ClientEvent[]>();
      for (const event of fresh) {
        const key = dayKey(event.ts);
        const bucket = byDay.get(key);
        if (bucket) bucket.push(event);
        else byDay.set(key, [event]);
      }

      // The directory is created at selection time, but a long-lived server can
      // lose it underneath (a deploy cleans `data/`, or the store was picked
      // before the mount appeared). `mkdir` is idempotent and cheap next to the
      // append, so it is re-asserted rather than assumed — observed live:
      // `ENOENT: no such file or directory, open '…/data/events/2026-12-06.jsonl'`
      // which silently turned a whole batch into a rejected batch.
      await mkdir(dir, { recursive: true });
      for (const [key, bucket] of byDay) {
        const file = path.join(dir, `${key}.jsonl`);
        const lines = bucket.map((event) => JSON.stringify(event)).join('\n') + '\n';
        await appendFile(file, lines, 'utf8');
      }
      remember(fresh);
      return { accepted: fresh.length, duplicates, fresh };
    },
    async readAll() {
      let files: string[];
      try {
        files = (await readdir(dir)).filter((name) => name.endsWith('.jsonl')).sort();
      } catch {
        return [];
      }

      const events: ClientEvent[] = [];
      for (const name of files) {
        const raw = await readFile(path.join(dir, name), 'utf8');
        for (const line of raw.split('\n')) {
          if (!line.trim()) continue;
          try {
            events.push(JSON.parse(line) as ClientEvent);
          } catch {
            // A torn write (process killed mid-append) must not poison the
            // whole log: skip the line and keep the rest.
            console.warn(`Event store: skipping malformed line in ${name}`);
          }
        }
      }
      return events;
    },
  };
}

// ── blobs driver ────────────────────────────────────────────────────────

function createBlobsStore(): EventStore {
  // Imported lazily so the file/memory paths never load the SDK.
  let pending: Promise<typeof import('@netlify/blobs')> | null = null;
  const sdk = () => (pending ??= import('@netlify/blobs'));
  const store = async () => {
    const { getStore } = await sdk();
    return getStore(BLOBS_STORE);
  };

  const key = (day: string) => `events/${day}.json`;

  return {
    driver: 'blobs',
    async append(events) {
      const days = [...new Set(events.map((event) => dayKey(event.ts)))];
      await seedBlobDays(days);
      const { fresh, duplicates } = selectNew(events);
      const byDay = new Map<string, ClientEvent[]>();
      for (const event of fresh) {
        const day = dayKey(event.ts);
        const bucket = byDay.get(day);
        if (bucket) bucket.push(event);
        else byDay.set(day, [event]);
      }

      const blobs = await store();
      for (const [day, bucket] of byDay) {
        const existing = ((await blobs.get(key(day), { type: 'json' })) as ClientEvent[] | null) ?? [];
        await blobs.setJSON(key(day), [...existing, ...bucket]);
      }
      remember(fresh);
      return { accepted: fresh.length, duplicates, fresh };
    },
    async readAll() {
      const blobs = await store();
      const { blobs: entries } = await blobs.list({ prefix: 'events/' });
      const days = entries.map((entry) => entry.key).sort();
      const events: ClientEvent[] = [];
      for (const day of days) {
        const values = (await blobs.get(day, { type: 'json' })) as ClientEvent[] | null;
        if (values) events.push(...values);
      }
      return events;
    },
  };
}

// ── memory driver ───────────────────────────────────────────────────────

const memoryEvents: ClientEvent[] = [];

const memoryStore: EventStore = {
  driver: 'memory',
  async append(events) {
    const { fresh, duplicates } = selectNew(events);
    memoryEvents.push(...fresh);
    remember(fresh);
    return { accepted: fresh.length, duplicates, fresh };
  },
  async readAll() {
    return [...memoryEvents];
  },
};

// ── selection ───────────────────────────────────────────────────────────

let selected: EventStore | null = null;
let selectionError: string | null = null;

async function selectStore(): Promise<EventStore> {
  const explicit = process.env.EMPORIKA_EVENT_STORE as EventStoreDriver | undefined;
  if (explicit === 'file' || explicit === 'blobs' || explicit === 'memory') {
    return explicit === 'blobs'
      ? createBlobsStore()
      : explicit === 'memory'
        ? memoryStore
        : createFileStore(eventDir());
  }

  if (process.env.NETLIFY_BLOBS_CONTEXT) return createBlobsStore();

  const dir = eventDir();
  if (await isWritableDir(dir)) return createFileStore(dir);

  selectionError = `no writable event directory at ${dir}`;
  return memoryStore;
}

/**
 * The event store for this process. Selection is async because the file driver
 * probes writability, so the first call does the work and later calls reuse it.
 */
export async function getEventStore(): Promise<EventStore> {
  if (selected) return selected;
  selected = await selectStore();
  if (selected.driver === 'memory') {
    console.warn(
      `Event store: in-memory (${selectionError ?? 'explicitly selected'}). ` +
        'Interaction history will not survive a restart; set EMPORIKA_EVENT_DIR to a writable path.'
    );
  } else {
    console.info(`Event store: ${selected.driver}${selected.driver === 'file' ? ` at ${eventDir()}` : ''}`);
  }
  return selected;
}

/** Test seam: forget the chosen store and any in-memory contents. */
export function resetEventStore(): void {
  selected = null;
  selectionError = null;
  memoryEvents.length = 0;
  recentIds.clear();
  dayIds.clear();
  recentOrder.length = 0;
}
