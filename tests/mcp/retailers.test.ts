// ── MCP retailer roster tests ───────────────────────────────────────────
//
// `list_retailers` exists so a model can stop claiming "cheapest anywhere"
// after asking four stores. The roster is derived, never re-decided here, so
// these tests mock the one authority (`getAvailableProviders`) instead of
// reading deployment credentials: availability depends on env vars that differ
// per machine, and a test that asserts "Walmart is searchable" would only be
// asserting that this machine has a `.env`.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { providerLabel, listRetailers, resolveRequestedRetailers } from '@/lib/mcp/retailers';
import { PROVIDER_IDS } from '@/search/schemas';
import type { ProviderId } from '@/search/types';

const availableMock = vi.hoisted(() => vi.fn());

vi.mock('@/search/providers/adapter', () => ({
  getAvailableProviders: availableMock,
}));

beforeEach(() => {
  availableMock.mockReset();
  availableMock.mockReturnValue(['walmart', 'ebay']);
});

describe('providerLabel', () => {
  it('renders the names a shopper would say', () => {
    expect(providerLabel('walmart')).toBe('Walmart');
    expect(providerLabel('bestbuy')).toBe('Best Buy');
    expect(providerLabel('ebay')).toBe('eBay');
    expect(providerLabel('shopify')).toBe('Shopify');
  });

  it('preserves the apostrophe in Lowe’s', () => {
    expect(providerLabel('lowes')).toBe('Lowe\u2019s');
  });

  it('falls back to the raw id when the retailer is unknown', () => {
    expect(providerLabel('not-a-retailer')).toBe('not-a-retailer');
  });
});

describe('resolveRequestedRetailers', () => {
  it('accepts an available retailer, case- and whitespace-insensitively', () => {
    const result = resolveRequestedRetailers([' Walmart ']);

    expect(result.searchable).toEqual(['walmart']);
    expect(result.rejected).toEqual([]);
  });

  it('keeps the caller order and does not repeat an id', () => {
    const result = resolveRequestedRetailers(['ebay', 'walmart', 'eBay']);

    expect(result.searchable).toEqual(['ebay', 'walmart']);
    expect(result.rejected).toEqual([]);
  });

  it('rejects a disabled retailer with the reason the app gives', () => {
    availableMock.mockReturnValue(['walmart', 'ebay']);
    const result = resolveRequestedRetailers(['target']);

    expect(result.searchable).toEqual([]);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0].id).toBe('target');
    expect(result.rejected[0].name).toBe('Target');
    expect(result.rejected[0].searchable).toBe(false);
    expect(result.rejected[0].note).toBe('Target is not currently searchable.');
  });

  it('rejects an unknown provider id without pretending to know it', () => {
    const result = resolveRequestedRetailers(['nowhere']);

    expect(result.searchable).toEqual([]);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0].name).toBe('nowhere');
    expect(result.rejected[0].searchable).toBe(false);
    expect(result.rejected[0].note).toBe('not a retailer this server knows');
  });

  it('splits a mixed filter into what will and will not be searched', () => {
    const result = resolveRequestedRetailers(['ebay', 'target', 'nowhere']);

    expect(result.searchable).toEqual(['ebay']);
    expect(result.rejected.map((r) => r.id)).toEqual(['target', 'nowhere' as ProviderId]);
  });

  it('returns both lists empty for an empty filter', () => {
    const result = resolveRequestedRetailers([]);

    expect(result).toEqual({ searchable: [], rejected: [] });
  });
});

describe('listRetailers', () => {
  it('lists every known provider exactly once, in display order', () => {
    const roster = listRetailers();

    expect(roster).toHaveLength(PROVIDER_IDS.length);
    expect(roster.map((r) => r.id)).toEqual([...PROVIDER_IDS]);
  });

  it('marks exactly the available providers searchable', () => {
    const roster = listRetailers();
    const searchable = roster.filter((r) => r.searchable).map((r) => r.id);

    expect(searchable).toEqual(['walmart', 'ebay']);
  });

  it('gives every non-searchable retailer a readable note', () => {
    const unavailable = listRetailers().filter((r) => !r.searchable);

    expect(unavailable.length).toBeGreaterThan(0);
    for (const retailer of unavailable) {
      expect(retailer.note, `${retailer.id} needs a note`).toBeTruthy();
      expect(retailer.note?.trim().length ?? 0).toBeGreaterThan(0);
    }
  });

  it('names the disabled retailer reason and the browser-only retailer', () => {
    const byId = new Map(listRetailers().map((r) => [r.id, r]));

    expect(byId.get('target')?.note).toBe('Target is not currently searchable.');
    expect(byId.get('backmarket')?.note).toContain('browser');
    expect(byId.get('amazon')?.note).toContain('not configured');
  });

  it('follows the mocked availability rather than any real credential', () => {
    availableMock.mockReturnValue(['walmart', 'bestbuy', 'target']);

    const roster = listRetailers();
    const searchable = roster.filter((r) => r.searchable).map((r) => r.id);

    expect(searchable).toEqual(['walmart', 'bestbuy', 'target']);
    // Target is searchable only because the mock said so; its note is gone.
    expect(roster.find((r) => r.id === 'target')?.note).toBeUndefined();
    expect(roster.find((r) => r.id === 'ebay')?.note).toBeTruthy();
  });

  it('lists nothing searchable when the deployment has no credentials', () => {
    availableMock.mockReturnValue([]);

    const roster = listRetailers();

    expect(roster.every((r) => !r.searchable)).toBe(true);
    expect(roster.every((r) => Boolean(r.note))).toBe(true);
  });
});
