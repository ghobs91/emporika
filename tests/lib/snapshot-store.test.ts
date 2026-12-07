// ── Snapshot store driver tests ──────────────────────────────────────────
//
// The file driver exists so learned state (bandit arms, co-visitation
// snapshot, pinned decisions) survives a restart on a host that is not Netlify.
// These tests use the real filesystem in a temp directory — no mocks — because
// the whole point is durability across a simulated process restart.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { getSnapshotStore, resetSnapshotStore, STORE_NAMES } from '@/lib/snapshot-store';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'emporika-state-'));
  process.env.EMPORIKA_STATE_DIR = dir;
  process.env.EMPORIKA_STATE_DRIVER = 'file';
  resetSnapshotStore();
});

afterEach(async () => {
  delete process.env.EMPORIKA_STATE_DIR;
  delete process.env.EMPORIKA_STATE_DRIVER;
  resetSnapshotStore();
  await rm(dir, { recursive: true, force: true });
});

describe('file driver', () => {
  it('survives a restart', async () => {
    const store = getSnapshotStore(STORE_NAMES.recommendations);
    expect(store.driver).toBe('file');
    await store.set('bandit/state', { arms: { 'row:home:lead:shopify': { impressions: 4 } } });

    // A restart forgets every in-process cache; the document remains.
    resetSnapshotStore();

    const reopened = getSnapshotStore(STORE_NAMES.recommendations);
    expect(await reopened.get('bandit/state')).toEqual({
      arms: { 'row:home:lead:shopify': { impressions: 4 } },
    });
  });

  it('keeps named stores in separate documents', async () => {
    await getSnapshotStore(STORE_NAMES.deals).set('snapshots', { deals: 1 });
    await getSnapshotStore(STORE_NAMES.recommendations).set('covisitation/snapshot', { items: 2 });

    resetSnapshotStore();

    expect(await getSnapshotStore(STORE_NAMES.deals).get('snapshots')).toEqual({ deals: 1 });
    expect(await getSnapshotStore(STORE_NAMES.recommendations).get('covisitation/snapshot')).toEqual({
      items: 2,
    });
  });

  it('writes plain JSON a person can read', async () => {
    await getSnapshotStore(STORE_NAMES.recommendations).set('bandit/state', { arms: {} });

    const raw = await readFile(path.join(dir, `${STORE_NAMES.recommendations}.json`), 'utf8');
    expect(JSON.parse(raw)).toEqual({ 'bandit/state': { arms: {} } });
  });

  it('returns null for a key that was never written', async () => {
    expect(await getSnapshotStore(STORE_NAMES.recommendations).get('missing')).toBeNull();
  });

  it('degrades to memory when the directory cannot be written', async () => {
    // A file where the state directory should be: mkdir fails with ENOTDIR.
    const blocked = path.join(dir, 'blocked');
    await writeFile(blocked, 'not a directory', 'utf8');
    process.env.EMPORIKA_STATE_DIR = blocked;
    resetSnapshotStore();

    const store = getSnapshotStore(STORE_NAMES.recommendations);
    await store.set('bandit/state', { arms: {} });
    expect(await store.get('bandit/state')).toEqual({ arms: {} });
  });

  it('still reads a document written before the process started', async () => {
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, `${STORE_NAMES.recommendations}.json`),
      JSON.stringify({ 'covisitation/snapshot': { items: 3 } }),
      'utf8'
    );

    expect(await getSnapshotStore(STORE_NAMES.recommendations).get('covisitation/snapshot')).toEqual({
      items: 3,
    });
  });
});
