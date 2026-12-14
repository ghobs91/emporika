// ── MCP endpoint access control tests ──────────────────────────────────
//
// `/api/mcp` fans one call out to every configured retailer, so a public host
// without a key is an open proxy for other people's API quota. These tests pin
// the three entry points clients actually use for the key (`Authorization`,
// `x-api-key`, `?key=`), and the sliding-window limiter.
//
// `process.env` is the input here, so every test sets it explicitly and the
// original values are restored afterwards — a leaked `MCP_API_KEY` would make
// every later suite behave differently. The limiter's clock is injected, so no
// timers are involved.

import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';
import {
  DEFAULT_RATE_LIMIT_PER_MINUTE,
  authenticateMcpRequest,
  checkRateLimit,
  rateLimitPerMinute,
  resetRateLimitState,
  mcpKeyConfigured,
  MCP_CORS_HEADERS,
} from '@/lib/mcp/auth';

const ORIGINAL_MCP_API_KEY = process.env.MCP_API_KEY;
const ORIGINAL_RATE_LIMIT = process.env.MCP_RATE_LIMIT_PER_MINUTE;

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function makeRequest(init: { url?: string; headers?: Record<string, string> } = {}): NextRequest {
  // Only `headers.get` and `nextUrl.searchParams.get` are read by the module,
  // so the narrowest honest stand-in is enough — no real Request is created,
  // and nothing here can reach the network.
  return {
    headers: new Headers(init.headers ?? {}),
    nextUrl: new URL(init.url ?? 'https://emporika.test/api/mcp'),
  } as unknown as NextRequest;
}

beforeEach(() => {
  resetRateLimitState();
});

afterEach(() => {
  restoreEnv('MCP_API_KEY', ORIGINAL_MCP_API_KEY);
  restoreEnv('MCP_RATE_LIMIT_PER_MINUTE', ORIGINAL_RATE_LIMIT);
  resetRateLimitState();
});

describe('authenticateMcpRequest — no key configured', () => {
  beforeEach(() => {
    delete process.env.MCP_API_KEY;
  });

  it('reports that no key is configured', () => {
    expect(mcpKeyConfigured()).toBe(false);
  });

  it('allows the request anonymously and names the caller by address', () => {
    const result = authenticateMcpRequest(
      makeRequest({ headers: { 'x-forwarded-for': '10.0.0.1' } })
    );

    expect(result).toEqual({ ok: true, caller: 'ip:10.0.0.1', anonymous: true });
  });

  it('buckets on the hop the edge appended, not one the caller wrote', () => {
    // `X-Forwarded-For` is caller-controlled up to the last entry: the edge
    // appends the address it observed. Reading the first hop would let a client
    // rotate the header per request and never hit its own rate-limit bucket.
    const result = authenticateMcpRequest(
      makeRequest({ headers: { 'x-forwarded-for': '198.51.100.7, 203.0.113.9' } })
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.caller).toBe('ip:203.0.113.9');
  });

  it('prefers the platform header over a caller-written X-Forwarded-For', () => {
    // Netlify publishes the address it observed in `x-nf-client-connection-ip`.
    // Without reading it, a client that sends its own XFF chain gets a fresh
    // bucket per request (measured: 40 spoofed values, 40 × HTTP 200, no limit).
    const netlify = authenticateMcpRequest(
      makeRequest({
        headers: {
          'x-forwarded-for': '1.2.3.4',
          'x-nf-client-connection-ip': '203.0.113.50',
        },
      })
    );
    const vercel = authenticateMcpRequest(
      makeRequest({
        headers: { 'x-forwarded-for': '1.2.3.4', 'x-vercel-forwarded-for': '203.0.113.51' },
      })
    );

    expect(netlify.ok && netlify.caller).toBe('ip:203.0.113.50');
    expect(vercel.ok && vercel.caller).toBe('ip:203.0.113.51');
  });

  it('falls back to x-real-ip when no forwarded chain arrived', () => {
    const result = authenticateMcpRequest(makeRequest({ headers: { 'x-real-ip': '192.0.2.5' } }));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.caller).toBe('ip:192.0.2.5');
  });

  it('still names an unknown caller when no address header arrived', () => {
    const result = authenticateMcpRequest(makeRequest());

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.anonymous).toBe(true);
    expect(result.caller).toBe('ip:unknown');
  });

  it('treats a blank key as unset rather than as a key nobody can send', () => {
    process.env.MCP_API_KEY = '   ';

    expect(mcpKeyConfigured()).toBe(false);
    expect(authenticateMcpRequest(makeRequest()).ok).toBe(true);
  });
});

describe('authenticateMcpRequest — key configured', () => {
  const key = 'super-secret-key-1234';

  beforeEach(() => {
    process.env.MCP_API_KEY = key;
    resetRateLimitState();
  });

  it('reports that a key is configured', () => {
    expect(mcpKeyConfigured()).toBe(true);
  });

  it('rejects a request with no key at all', () => {
    const result = authenticateMcpRequest(makeRequest());

    expect(result).toEqual({
      ok: false,
      status: 401,
      message: 'Missing or invalid API key. Send it as "Authorization: Bearer <MCP_API_KEY>".',
    });
  });

  it('rejects a wrong key from every transport', () => {
    const attempts: Array<Record<string, string>> = [
      { authorization: 'Bearer wrong-key' },
      { 'x-api-key': 'wrong-key' },
    ];

    for (const headers of attempts) {
      expect(authenticateMcpRequest(makeRequest({ headers })).ok, JSON.stringify(headers)).toBe(
        false
      );
    }

    const queryAttempt = authenticateMcpRequest(
      makeRequest({ url: 'https://emporika.test/api/mcp?key=wrong-key' })
    );
    expect(queryAttempt.ok).toBe(false);
  });

  it('accepts the key as a Bearer token', () => {
    const result = authenticateMcpRequest(
      makeRequest({ headers: { authorization: `Bearer ${key}` } })
    );

    expect(result).toEqual({ ok: true, caller: 'key:unknown', anonymous: false });
  });

  it('buckets an authenticated caller by its own address, not by the shared key', () => {
    // One `MCP_API_KEY` means every client presents the same secret; keying the
    // bucket on it would give the whole deployment one quota, so a single busy
    // client would 429 everyone else.
    const a = authenticateMcpRequest(
      makeRequest({
        headers: { authorization: `Bearer ${key}`, 'x-nf-client-connection-ip': '203.0.113.7' },
      })
    );
    const b = authenticateMcpRequest(
      makeRequest({
        headers: { authorization: `Bearer ${key}`, 'x-nf-client-connection-ip': '198.51.100.9' },
      })
    );

    expect(a).toEqual({ ok: true, caller: 'key:203.0.113.7', anonymous: false });
    expect(b).toEqual({ ok: true, caller: 'key:198.51.100.9', anonymous: false });
  });

  it('accepts the Bearer scheme case-insensitively', () => {
    const result = authenticateMcpRequest(
      makeRequest({ headers: { authorization: `bearer ${key}` } })
    );

    expect(result.ok).toBe(true);
  });

  it('accepts the key as x-api-key', () => {
    const result = authenticateMcpRequest(makeRequest({ headers: { 'x-api-key': key } }));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.anonymous).toBe(false);
  });

  it('accepts the key as a query parameter', () => {
    const result = authenticateMcpRequest(
      makeRequest({ url: `https://emporika.test/api/mcp?key=${key}` })
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.caller).toBe('key:unknown');
  });
});

describe('checkRateLimit', () => {
  it('allows the limit and rejects the next request in the same window', () => {
    expect(checkRateLimit('ip:1.2.3.4', 2, 1_000)).toEqual({ ok: true, remaining: 1 });
    expect(checkRateLimit('ip:1.2.3.4', 2, 1_100)).toEqual({ ok: true, remaining: 0 });

    const rejected = checkRateLimit('ip:1.2.3.4', 2, 1_200);
    expect(rejected.ok).toBe(false);
    if (rejected.ok) return;
    expect(rejected.retryAfterSeconds).toBe(60);
  });

  it('keeps rejecting inside the window and recovers once it has elapsed', () => {
    checkRateLimit('ip:1.2.3.4', 1, 1_000);

    const stillBlocked = checkRateLimit('ip:1.2.3.4', 1, 60_999);
    expect(stillBlocked.ok).toBe(false);
    if (stillBlocked.ok) return;
    expect(stillBlocked.retryAfterSeconds).toBe(1);

    // Exactly 60s after the recorded hit the window no longer contains it.
    expect(checkRateLimit('ip:1.2.3.4', 1, 61_000).ok).toBe(true);
  });

  it('keeps a separate bucket per caller', () => {
    checkRateLimit('ip:a', 1, 1_000);
    expect(checkRateLimit('ip:a', 1, 1_100).ok).toBe(false);
    expect(checkRateLimit('ip:b', 1, 1_100).ok).toBe(true);
  });

  it('disables the guard when the limit is 0', () => {
    const result = checkRateLimit('ip:a', 0, 1_000);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.remaining).toBe(Number.POSITIVE_INFINITY);
  });

  it('forgets every caller on reset', () => {
    checkRateLimit('ip:a', 1, 1_000);
    expect(checkRateLimit('ip:a', 1, 1_100).ok).toBe(false);

    resetRateLimitState();

    expect(checkRateLimit('ip:a', 1, 1_200).ok).toBe(true);
  });
});

describe('rateLimitPerMinute', () => {
  it('defaults when the variable is unset', () => {
    delete process.env.MCP_RATE_LIMIT_PER_MINUTE;

    expect(DEFAULT_RATE_LIMIT_PER_MINUTE).toBe(30);
    expect(rateLimitPerMinute()).toBe(DEFAULT_RATE_LIMIT_PER_MINUTE);
  });

  it('parses a valid integer', () => {
    process.env.MCP_RATE_LIMIT_PER_MINUTE = '12';

    expect(rateLimitPerMinute()).toBe(12);
  });

  it('floors a fractional value', () => {
    process.env.MCP_RATE_LIMIT_PER_MINUTE = '12.9';

    expect(rateLimitPerMinute()).toBe(12);
  });

  it('falls back to the default for garbage and negative values', () => {
    for (const value of ['not-a-number', '-5']) {
      process.env.MCP_RATE_LIMIT_PER_MINUTE = value;
      expect(rateLimitPerMinute(), value).toBe(DEFAULT_RATE_LIMIT_PER_MINUTE);
    }
  });

  it('treats a blank value as unset, not as the zero that disables the guard', () => {
    // `MCP_RATE_LIMIT_PER_MINUTE=` in a .env is present-but-empty, `Number('')`
    // is 0, and 0 is the "no limit" escape hatch — so the easiest possible
    // configuration mistake would have removed the cost guard entirely.
    for (const value of ['', '   ']) {
      process.env.MCP_RATE_LIMIT_PER_MINUTE = value;
      expect(rateLimitPerMinute(), JSON.stringify(value)).toBe(DEFAULT_RATE_LIMIT_PER_MINUTE);
    }
  });

  it('returns 0 for an explicit 0, which disables the guard', () => {
    // Documented escape hatch for a trusted host: 0 means "no guard", not
    // "the default", so `checkRateLimit` allows everything.
    process.env.MCP_RATE_LIMIT_PER_MINUTE = '0';

    expect(rateLimitPerMinute()).toBe(0);
    expect(checkRateLimit('ip:a', rateLimitPerMinute(), 1_000).ok).toBe(true);
  });
});

describe('MCP_CORS_HEADERS', () => {
  it('lets a browser MCP client send and read the session header', () => {
    expect(MCP_CORS_HEADERS['Access-Control-Allow-Origin']).toBe('*');
    expect(MCP_CORS_HEADERS['Access-Control-Allow-Methods']).toContain('POST');
    expect(MCP_CORS_HEADERS['Access-Control-Allow-Headers']).toContain('Mcp-Session-Id');
    expect(MCP_CORS_HEADERS['Access-Control-Allow-Headers']).toContain('Authorization');
    expect(MCP_CORS_HEADERS['Access-Control-Expose-Headers']).toContain('Mcp-Session-Id');
    expect(MCP_CORS_HEADERS['Access-Control-Expose-Headers']).toContain('Retry-After');
  });
});
