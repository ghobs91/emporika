// ── /api/mcp route tests ──────────────────────────────────────────────
//
// The route is the only door onto this deployment's retailer credentials, and
// every failure mode here is one a client cannot recover from on its own:
//
//   • a non-POST verb has to say so (405 + `Allow`) instead of pretending to
//     hold a session this app never keeps;
//   • an unauthenticated call has to be refused before anything is spent;
//   • an oversized or malformed body must come back as a *protocol* error a
//     client can parse, not as an HTML 400 page it reads as a crash;
//   • and when the transport itself breaks, the caller must get a JSON-RPC
//     envelope — never the exception text, which names upstream hosts and files.
//
// The handlers are called directly with a real `NextRequest`, so no HTTP server
// runs and nothing can reach a retailer: `executeSearch` is mocked outright.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/search/orchestrator', () => ({ executeSearch: vi.fn() }));

import { DELETE, GET, OPTIONS, POST } from '@/app/api/mcp/route';
import {
  DEFAULT_RATE_LIMIT_PER_MINUTE,
  MCP_CORS_HEADERS,
  resetRateLimitState,
} from '@/lib/mcp/auth';

const ORIGINAL_MCP_API_KEY = process.env.MCP_API_KEY;
const ORIGINAL_RATE_LIMIT = process.env.MCP_RATE_LIMIT_PER_MINUTE;

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

/** The cheapest body that makes the transport answer a real 200. */
const INITIALIZE_BODY = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'route-test', version: '1.0.0' },
  },
});

// The transport demands both content types on POST (it is a streamable-HTTP
// endpoint even when it answers with plain JSON).
const ACCEPT_BOTH = 'application/json, text/event-stream';

const ENDPOINT = 'https://emporika.test/api/mcp';

interface JsonRpcBody {
  jsonrpc?: string;
  id?: unknown;
  result?: { serverInfo?: { name?: string; version?: string } };
  error?: { code: number; message: string };
}

function makePost(
  body: string = INITIALIZE_BODY,
  options: { headers?: Record<string, string>; url?: string } = {}
): NextRequest {
  return new NextRequest(options.url ?? ENDPOINT, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: ACCEPT_BOTH,
      ...options.headers,
    },
    body,
  });
}

beforeEach(() => {
  // One bucket per caller is process-wide; without this a test that spends the
  // window 429s the next one.
  resetRateLimitState();
  delete process.env.MCP_API_KEY;
  delete process.env.MCP_RATE_LIMIT_PER_MINUTE;
});

afterEach(() => {
  restoreEnv('MCP_API_KEY', ORIGINAL_MCP_API_KEY);
  restoreEnv('MCP_RATE_LIMIT_PER_MINUTE', ORIGINAL_RATE_LIMIT);
  resetRateLimitState();
});

describe('POST — a valid request', () => {
  it('answers a JSON-RPC initialize with 200 and identifies itself', async () => {
    const response = await POST(makePost());

    expect(response.status).toBe(200);
    const body = (await response.json()) as JsonRpcBody;
    expect(body.jsonrpc).toBe('2.0');
    expect(body.result?.serverInfo?.name).toBe('emporika');
  });

  it('publishes the rate limit so a caller can throttle before it is refused', async () => {
    const response = await POST(makePost());

    expect(response.headers.get('RateLimit-Limit')).toBe(String(DEFAULT_RATE_LIMIT_PER_MINUTE));
    expect(response.headers.get('RateLimit-Remaining')).toBe(
      String(DEFAULT_RATE_LIMIT_PER_MINUTE - 1)
    );
  });

  it('carries the CORS headers every browser-based client needs', async () => {
    const response = await POST(makePost());

    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(
      MCP_CORS_HEADERS['Access-Control-Allow-Origin']
    );
    expect(response.headers.get('Access-Control-Expose-Headers')).toContain('RateLimit-Limit');
  });
});

describe('non-POST verbs', () => {
  it('answers GET with 405 and the verbs it does support', async () => {
    // This server has no standalone SSE stream; a client that opens GET must be
    // told not to wait, and `Allow` is how the spec says so.
    const response = await GET();

    expect(response.status).toBe(405);
    expect(response.headers.get('Allow')).toBe('POST, OPTIONS');
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(
      MCP_CORS_HEADERS['Access-Control-Allow-Origin']
    );
    const body = (await response.json()) as { error?: string };
    expect(body.error).toContain('Use POST');
  });

  it('answers DELETE with 405 because there is no session to delete', async () => {
    const response = await DELETE();

    expect(response.status).toBe(405);
    expect(response.headers.get('Allow')).toBe('POST, OPTIONS');
  });

  it('answers OPTIONS with 204 and no body for preflight', async () => {
    const response = await OPTIONS();

    expect(response.status).toBe(204);
    expect(response.headers.get('Access-Control-Allow-Methods')).toContain('POST');
    expect(response.headers.get('Access-Control-Allow-Headers')).toContain('Mcp-Session-Id');
    // A preflight body would be rejected by some proxies; there is nothing to say.
    expect(await response.text()).toBe('');
  });
});

describe('POST — authentication', () => {
  const key = 'route-test-secret-key';

  beforeEach(() => {
    process.env.MCP_API_KEY = key;
  });

  it('refuses a request with no key', async () => {
    const response = await POST(makePost());

    expect(response.status).toBe(401);
    expect(response.headers.get('WWW-Authenticate')).toBe('Bearer');
    const body = (await response.json()) as { error?: string };
    expect(body.error).toBe(
      'Missing or invalid API key. Send it as "Authorization: Bearer <MCP_API_KEY>".'
    );
  });

  it('refuses a wrong key', async () => {
    const response = await POST(makePost(INITIALIZE_BODY, {
      headers: { authorization: 'Bearer not-the-key' },
    }));

    expect(response.status).toBe(401);
  });

  it('accepts the key as a bearer header', async () => {
    const response = await POST(makePost(INITIALIZE_BODY, {
      headers: { authorization: `Bearer ${key}` },
    }));

    expect(response.status).toBe(200);
  });

  it('accepts the key as ?key= for clients that cannot set headers', async () => {
    const response = await POST(makePost(INITIALIZE_BODY, { url: `${ENDPOINT}?key=${key}` }));

    expect(response.status).toBe(200);
  });
});

describe('POST — rate limiting', () => {
  it('refuses the request past the window and says when to retry', async () => {
    process.env.MCP_RATE_LIMIT_PER_MINUTE = '1';

    const allowed = await POST(makePost());
    const refused = await POST(makePost());

    expect(allowed.status).toBe(200);
    expect(refused.status).toBe(429);
    expect(refused.headers.get('RateLimit-Remaining')).toBe('0');
    expect(Number(refused.headers.get('Retry-After'))).toBeGreaterThan(0);
  });
});

describe('POST — bad transport input', () => {
  it('turns an oversized body into a 413 JSON-RPC error', async () => {
    // The transport caps the body at 256 KiB; a body past that is not a genuine
    // MCP request, and the caller needs a protocol error to read.
    const oversized = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { padding: 'x'.repeat(300_000) },
    });

    const response = await POST(makePost(oversized));

    expect(response.status).toBe(413);
    const body = (await response.json()) as JsonRpcBody;
    expect(body.error?.code).toBe(-32000);
  });

  it('turns malformed JSON into a -32700 parse error', async () => {
    const response = await POST(makePost('{"jsonrpc":"2.0",'));

    expect(response.status).toBe(400);
    const body = (await response.json()) as JsonRpcBody;
    expect(body.error?.code).toBe(-32700);
  });
});

describe('POST — the transport itself throws', () => {
  const SECRET = 'walmart.internal:8443 rejected the credential';

  afterEach(() => {
    vi.doUnmock('@/lib/mcp/server');
    vi.resetModules();
    vi.restoreAllMocks();
  });

  it('answers 500 with a JSON-RPC envelope and never the exception text', async () => {
    // `createEmporikaMcpServer` is mocked only here, and only through a fresh
    // module graph: the other tests must run against the real server, so the
    // mock cannot be a file-level `vi.mock`.
    vi.resetModules();
    vi.doMock('@/lib/mcp/server', () => ({
      createEmporikaMcpServer: () => ({
        connect: async () => {
          throw new Error(SECRET);
        },
        close: async () => undefined,
      }),
    }));
    const route = await import('@/app/api/mcp/route');
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const response = await route.POST(makePost());

    expect(response.status).toBe(500);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(
      MCP_CORS_HEADERS['Access-Control-Allow-Origin']
    );
    const text = await response.text();
    // A bare `{"error": ...}` body reads to an MCP client as a parse failure, so
    // the failure is stated as a JSON-RPC protocol error instead.
    const body = JSON.parse(text) as JsonRpcBody;
    expect(body).toEqual({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32603, message: 'Internal error' },
    });
    // The message names upstream hosts and files; the caller gets none of it.
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain('walmart.internal');
    expect(logged).toHaveBeenCalled();
  });
});
