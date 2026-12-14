// ── Emporika MCP server tests ─────────────────────────────────────────
//
// `createEmporikaMcpServer` is what a local model actually talks to. Its two
// rules — the tools are thin (they build a `SearchRequest` and hand it to
// `executeSearch`, so the pipeline stays the single source of truth) and
// coverage is reported rather than assumed — are only observable through the
// protocol, so these tests connect a real MCP `Client` to the real server over
// the SDK's in-memory transport pair.
//
// `executeSearch` is mocked: a tool call must map and project, not federate a
// real search. Everything else (schema validation, the router, the resource)
// runs for real, because a fake there would prove nothing about a client.
//
// Retailer availability is read from `listRetailers()` rather than hard-coded:
// it depends on which credentials a deployment has, and a test that assumed
// Walmart is configured would fail on a machine where it is not.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

vi.mock('@/search/orchestrator', () => ({ executeSearch: vi.fn() }));

import { createEmporikaMcpServer } from '@/lib/mcp/server';
import { listRetailers } from '@/lib/mcp/retailers';
import { DEFAULT_LIMIT } from '@/lib/mcp/search-tool';
import { executeSearch } from '@/search/orchestrator';
import type { SearchApiResponse, SearchMetadata } from '@/search/types';

const executeSearchMock = vi.mocked(executeSearch);

function makeMetadata(overrides: Partial<SearchMetadata> = {}): SearchMetadata {
  return {
    plannerSource: 'fallback',
    providersSearched: [],
    providersFailed: [],
    providersUnavailable: [],
    totalCandidates: 0,
    entityResolutionCounts: {
      highConfidence: 0,
      mediumConfidence: 0,
      lowConfidence: 0,
      unmatched: 0,
    },
    filtersApplied: [],
    timingMs: { planning: 0, search: 0, entityResolution: 0, ranking: 0, total: 0 },
    ...overrides,
  };
}

function makeResponse(overrides: Partial<SearchApiResponse> = {}): SearchApiResponse {
  // Empty results on purpose: `format.test.ts` already pins how a product is
  // projected, and what is under test here is the tool's wiring, not the
  // projection's per-field rules.
  return {
    status: 'results',
    query: 'robot vacuum',
    results: [],
    metadata: makeMetadata({ providersSearched: ['ebay'] }),
    ...overrides,
  };
}

interface Connected {
  client: Client;
}

/**
 * A real client on the other end of an in-memory transport pair. This is the
 * same protocol path an HTTP client takes, minus the HTTP layer the route test
 * covers, so `listTools` / `callTool` / `readResource` exercise the real router.
 */
async function connect(): Promise<Connected> {
  const server = createEmporikaMcpServer();
  const client = new Client({ name: 'emporika-test-client', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return { client };
}

/** `callTool` resolves to a result union (a compatibility shape has no `content`). */
type ToolCallResponse = Awaited<ReturnType<Client['callTool']>>;

function textOf(result: ToolCallResponse): string {
  if (!('content' in result)) {
    throw new Error('expected a content-bearing tool result');
  }
  const [first] = (result as CallToolResult).content;
  if (!first || first.type !== 'text') {
    throw new Error('expected one text content block in the tool result');
  }
  return first.text;
}

function textPayload<T>(result: ToolCallResponse): T {
  return JSON.parse(textOf(result)) as T;
}

interface SearchPayload {
  status: string;
  query: string;
  returned: number;
  cached?: true;
  note?: string;
  error?: string;
  retailers: {
    searched: string[];
    failed: Array<{ retailer: string; reason: string }>;
    unavailable: Array<{ retailer: string; reason: string }>;
  };
}

interface PayloadWithCache {
  cached?: true;
}

/** Shape of a `buildSearchRequest` refusal: a status, a message, and why. */
interface RefusalPayload {
  status: string;
  error: string;
  retailers: {
    rejected: Array<{ retailer: string; reason: string }>;
  };
}

interface RetailerListPayload {
  searchable: string[];
  retailers: Array<{ id: string; name: string; searchable: boolean; note?: string }>;
  note: string;
}

let connection: Client;
let closeConnection: () => Promise<void>;

beforeEach(async () => {
  executeSearchMock.mockReset();
  executeSearchMock.mockResolvedValue(makeResponse());
  ({ client: connection } = await connect());
  // The client owns the transport, so closing it ends the pair; the server half
  // is closed with it (in-memory transports share one channel).
  closeConnection = async () => {
    await connection.close().catch(() => undefined);
  };
});

afterEach(async () => {
  await closeConnection();
});

describe('the advertised surface', () => {
  it('lists exactly the two tools a shopper question needs', async () => {
    const { tools } = await connection.listTools();

    expect(tools.map((tool) => tool.name).sort()).toEqual(['list_retailers', 'search_products']);
  });

  it('marks both tools read-only, because a search spends quota, not state', async () => {
    const { tools } = await connection.listTools();

    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint).toBe(true);
      expect(tool.annotations?.destructiveHint).toBe(false);
    }
    const search = tools.find((tool) => tool.name === 'search_products');
    expect(search?.annotations?.openWorldHint).toBe(true);
  });

  it('requires a query on search_products', async () => {
    const { tools } = await connection.listTools();
    const search = tools.find((tool) => tool.name === 'search_products');

    expect(search?.inputSchema.required).toContain('query');
    expect(search?.inputSchema.properties).toHaveProperty('max_price');
  });

  it('exposes the retailer roster as an application/json resource', async () => {
    const { resources } = await connection.listResources();
    const resource = resources.find((entry) => entry.uri === 'emporika://retailers');

    expect(resource?.mimeType).toBe('application/json');
  });

  it('reads the roster resource as the same list the tool reports', async () => {
    const read = await connection.readResource({ uri: 'emporika://retailers' });
    const [contents] = read.contents;
    if (!contents || !('text' in contents)) throw new Error('expected text contents');

    const roster = JSON.parse(contents.text) as Array<{
      id: string;
      name: string;
      searchable: boolean;
      note?: string;
    }>;

    expect(roster.map((entry) => entry.id)).toEqual(listRetailers().map((entry) => entry.id));
    // A store that will not be searched has to say why, or the model cannot
    // tell "not configured" from "checked and found nothing".
    for (const entry of roster.filter((item) => !item.searchable)) {
      expect(entry.note).toBeTruthy();
    }
  });
});

describe('list_retailers', () => {
  it('reports every known retailer and its live status', async () => {
    const result = await connection.callTool({ name: 'list_retailers', arguments: {} });
    const payload = textPayload<RetailerListPayload>(result);
    const roster = listRetailers();

    expect(result.isError).toBeFalsy();
    expect(payload.retailers).toHaveLength(roster.length);
    expect(payload.searchable).toEqual(roster.filter((r) => r.searchable).map((r) => r.name));
  });

  it('states the coverage of a price comparison in its own words', async () => {
    const result = await connection.callTool({ name: 'list_retailers', arguments: {} });
    const payload = textPayload<RetailerListPayload>(result);
    const searchableCount = listRetailers().filter((r) => r.searchable).length;

    // The note is the model's instruction about what "cheapest" means; it must
    // follow the roster rather than be a fixed sentence.
    if (searchableCount === 0) {
      expect(payload.note).toContain('set the API credentials');
    } else {
      expect(payload.note).toBe(
        `A price comparison covers only these ${searchableCount} store(s).`
      );
    }
  });

  it('never offers Back Market, which only a shopper’s browser can collect', async () => {
    const result = await connection.callTool({ name: 'list_retailers', arguments: {} });
    const payload = textPayload<RetailerListPayload>(result);
    const backMarket = payload.retailers.find((r) => r.id === 'backmarket');

    expect(backMarket?.searchable).toBe(false);
    expect(backMarket?.note).toContain('browser');
  });

  it('makes no search to answer', async () => {
    await connection.callTool({ name: 'list_retailers', arguments: {} });

    expect(executeSearchMock).not.toHaveBeenCalled();
  });
});

describe('search_products — the request it builds', () => {
  it('passes the query to the pipeline with the default cap', async () => {
    await connection.callTool({
      name: 'search_products',
      arguments: { query: '  robot vacuum with a mop  ' },
    });

    expect(executeSearchMock).toHaveBeenCalledTimes(1);
    const request = executeSearchMock.mock.calls[0][0];
    expect(request.query).toBe('robot vacuum with a mop');
    expect(request.preferences?.maxResults).toBe(DEFAULT_LIMIT);
    // Relevance ordering reserves a slot per retailer; that is what makes the
    // list a comparison instead of a wall of one store's cheap listings.
    expect(request.preferences?.providerCoverage).toBe(1);
    expect(request.sort).toBeUndefined();
    expect(request.preferences?.includedProviders).toBeUndefined();
  });

  it('maps sort, budget and condition onto the mechanisms that enforce them', async () => {
    await connection.callTool({
      name: 'search_products',
      arguments: {
        query: 'noise cancelling headphones',
        max_price: 200,
        min_price: 50,
        currency: 'usd',
        condition: 'refurbished',
        sort: 'price_low_to_high',
        limit: 5,
      },
    });

    const request = executeSearchMock.mock.calls[0][0];
    expect(request.sort).toBe('price-asc');
    expect(request.preferences?.maxResults).toBe(5);
    expect(request.preferences?.budget).toEqual({ max: 200, min: 50, currency: 'USD' });
    expect(request.preferences?.allowedConditions).toEqual(['refurbished']);
    // A requested ordering is a promise, so retailer coverage — which reorders
    // the window — must be off whenever a sort was asked for.
    expect(request.preferences?.providerCoverage).toBe(0);
  });

  it('omits the condition filter for "any" rather than asserting a condition', async () => {
    await connection.callTool({
      name: 'search_products',
      arguments: { query: 'robot vacuum', condition: 'any' },
    });

    expect(executeSearchMock.mock.calls[0][0].preferences?.allowedConditions).toBeUndefined();
  });
});

describe('search_products — the result it returns', () => {
  it('projects the pipeline response, naming the stores that answered', async () => {
    executeSearchMock.mockResolvedValueOnce(makeResponse());

    const result = await connection.callTool({
      name: 'search_products',
      arguments: { query: 'robot vacuum' },
    });
    const payload = textPayload<SearchPayload>(result);

    expect(result.isError).toBeFalsy();
    expect(payload.status).toBe('results');
    expect(payload.query).toBe('robot vacuum');
    expect(payload.returned).toBe(0);
    expect(payload.retailers.searched).toEqual(['eBay']);
  });

  it('marks a cached answer so the model does not call the price live', async () => {
    executeSearchMock.mockResolvedValueOnce(
      makeResponse({ metadata: makeMetadata({ providersSearched: ['ebay'], cacheHit: true }) })
    );

    const result = await connection.callTool({
      name: 'search_products',
      arguments: { query: 'robot vacuum' },
    });

    expect(textPayload<PayloadWithCache>(result).cached).toBe(true);
  });

  it('reports a failed search as a tool error carrying the note', async () => {
    executeSearchMock.mockResolvedValueOnce(
      makeResponse({ status: 'error', error: 'every retailer timed out' })
    );

    const result = await connection.callTool({
      name: 'search_products',
      arguments: { query: 'robot vacuum' },
    });
    const payload = textPayload<SearchPayload>(result);

    // The HTTP status stays 200: the call succeeded, the search did not. Only
    // `isError` tells the model the content is a failure, not a result list.
    expect(result.isError).toBe(true);
    expect(payload.error).toBe('every retailer timed out');
    expect(payload.note).toBe('Search failed: every retailer timed out');
  });
});

describe('search_products — refusals', () => {
  it('returns the invalid-argument message as a tool error without searching', async () => {
    const result = await connection.callTool({
      name: 'search_products',
      arguments: { query: 'robot vacuum', max_price: 20, min_price: 50 },
    });
    const payload = textPayload<RefusalPayload>(result);

    expect(result.isError).toBe(true);
    expect(payload.status).toBe('error');
    expect(payload.error).toContain('is above max_price');
    expect(executeSearchMock).not.toHaveBeenCalled();
  });

  it('refuses a retailer filter where nothing named can be searched', async () => {
    // Running the search against the default roster instead would return prices
    // from stores the caller explicitly did not ask for, presented as if they had.
    const result = await connection.callTool({
      name: 'search_products',
      arguments: { query: 'robot vacuum', retailers: ['backmarket'] },
    });
    const payload = textPayload<RefusalPayload>(result);

    expect(result.isError).toBe(true);
    expect(payload.error).toContain('list_retailers');
    expect(payload.retailers.rejected[0]?.retailer).toBe('Back Market');
    expect(executeSearchMock).not.toHaveBeenCalled();
  });

  it('rejects arguments the tool schema forbids before any mapping runs', async () => {
    // `max_price` is `.positive()` in the tool schema, so this fails at the
    // protocol boundary — the model is corrected before a search is spent.
    const result = await connection.callTool({
      name: 'search_products',
      arguments: { query: 'robot vacuum', max_price: 0 },
    });

    expect(result.isError).toBe(true);
    expect(executeSearchMock).not.toHaveBeenCalled();
    expect(textOf(result)).toContain('Input validation error');
  });
});

/**
 * A retailer the caller named but this server cannot search is a narrower
 * answer, not a failed one. Reaching that branch needs at least one searchable
 * retailer, so this suite pretends one credential is set — the same env-driven
 * condition a real deployment satisfies — and restores it afterwards. Nothing
 * leaves the process: `executeSearch` is mocked.
 */
describe('search_products — partial retailer coverage', () => {
  const ORIGINAL_WALMART_CONSUMER_ID = process.env.WALMART_CONSUMER_ID;

  beforeEach(() => {
    process.env.WALMART_CONSUMER_ID = 'test-consumer-id';
  });

  afterEach(() => {
    if (ORIGINAL_WALMART_CONSUMER_ID === undefined) delete process.env.WALMART_CONSUMER_ID;
    else process.env.WALMART_CONSUMER_ID = ORIGINAL_WALMART_CONSUMER_ID;
  });

  it('appends the refused retailer to `unavailable` instead of dropping it silently', async () => {
    const result = await connection.callTool({
      name: 'search_products',
      arguments: { query: 'robot vacuum', retailers: ['walmart', 'backmarket'] },
    });
    const payload = textPayload<SearchPayload>(result);

    expect(result.isError).toBeFalsy();
    expect(executeSearchMock).toHaveBeenCalledTimes(1);
    // The store that *can* be searched is the only one passed to the pipeline;
    // the other is named in the answer rather than silently missing from it.
    expect(executeSearchMock.mock.calls[0][0].preferences?.includedProviders).toEqual(['walmart']);
    expect(payload.retailers.unavailable.map((entry) => entry.retailer)).toContain('Back Market');
  });
});
