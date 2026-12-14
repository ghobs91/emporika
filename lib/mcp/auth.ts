// ── Access control for the remote MCP endpoint ──────────────────────────
//
// `/api/mcp` is a public door onto credentials this deployment pays for: one
// tool call fans out to every configured retailer at once. Left open on a
// public host, that is an open proxy for other people's Walmart and Best Buy
// quota, which is exactly the kind of bill nobody notices until it arrives.
//
// So:
//
//   • `MCP_API_KEY` set  → every request must present it as
//                          `Authorization: Bearer <key>` (`?key=` and
//                          `x-api-key` are accepted too, because MCP clients
//                          differ in what they can send to a remote server).
//   • `MCP_API_KEY` unset → the endpoint is open, which is what makes
//                          `npm run dev` and a self-hosted instance work with
//                          no setup. It warns once at runtime so a public
//                          deployment that forgot the key is not silent.
//   • A per-caller sliding window (`MCP_RATE_LIMIT_PER_MINUTE`, default 30)
//     bounds the cost of any single caller, key or not.
//
// The limiter is in-process and therefore per-instance: on a serverless host
// each warm instance counts separately. It is a spend guard, not a guarantee,
// and it is documented as such rather than dressed up as one.

import { timingSafeEqual } from 'node:crypto';
import type { NextRequest } from 'next/server';

/** Default requests allowed per caller per minute. One search is one request. */
export const DEFAULT_RATE_LIMIT_PER_MINUTE = 30;

export const MCP_CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, GET, DELETE, OPTIONS',
  'Access-Control-Allow-Headers':
    'Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID, X-Api-Key',
  'Access-Control-Expose-Headers':
    'Mcp-Session-Id, MCP-Protocol-Version, Retry-After, RateLimit-Limit, RateLimit-Remaining',
  'Access-Control-Max-Age': '86400',
};

export type McpAuthResult =
  | { ok: true; caller: string; anonymous: boolean }
  | { ok: false; status: 401; message: string };

let warnedOpenEndpoint = false;

/** Constant-time string compare that does not leak length through timing. */
function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  if (left.length !== right.length) {
    // Still compare against itself so the work done is length-independent.
    timingSafeEqual(left, left);
    return false;
  }
  return timingSafeEqual(left, right);
}

function presentedKey(request: NextRequest): string | undefined {
  const header = request.headers.get('authorization');
  if (header) {
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());
    if (match) return match[1].trim();
  }
  const apiKeyHeader = request.headers.get('x-api-key');
  if (apiKeyHeader) return apiKeyHeader.trim();
  // Query-string credentials are the only option some clients offer for a
  // remote server; they leak into logs, so the header is preferred and the
  // README says so.
  return request.nextUrl.searchParams.get('key')?.trim() || undefined;
}

/** True when the deployment has configured a key at all. */
export function mcpKeyConfigured(): boolean {
  return (process.env.MCP_API_KEY ?? '').trim().length > 0;
}

export function authenticateMcpRequest(request: NextRequest): McpAuthResult {
  const expected = (process.env.MCP_API_KEY ?? '').trim();

  if (!expected) {
    if (!warnedOpenEndpoint && process.env.NODE_ENV === 'production') {
      warnedOpenEndpoint = true;
      console.warn(
        '[mcp] MCP_API_KEY is not set: /api/mcp is open to anyone who can reach it, and each ' +
          'call spends retailer API quota. Set MCP_API_KEY before exposing this deployment.'
      );
    }
    return { ok: true, caller: callerId(request), anonymous: true };
  }

  const presented = presentedKey(request);
  if (!presented || !safeEqual(presented, expected)) {
    return {
      ok: false,
      status: 401,
      message:
        'Missing or invalid API key. Send it as "Authorization: Bearer <MCP_API_KEY>".',
    };
  }

  // Callers holding the same key must not share one bucket: a deployment has
  // exactly one `MCP_API_KEY`, so keying on it would give the whole world a
  // single quota and let one busy client 429 everyone else. The bucket is the
  // authenticated caller's own address, so the limit means "per client".
  return { ok: true, caller: `key:${clientAddress(request)}`, anonymous: false };
}

/**
 * The address the edge observed, not the one the caller claims.
 *
 * `X-Forwarded-For` is client-writable: a caller that sends a different value
 * on every request gets a fresh rate-limit bucket every time (measured: 40
 * requests, 40 spoofed values, 40 × HTTP 200 — no limit at all). Netlify and
 * Vercel each publish their own authoritative header; only fall back to the
 * *last* hop of XFF — the entry the nearest proxy appended — and never to the
 * first, which is the caller's own text.
 */
function clientAddress(request: NextRequest): string {
  const platform =
    request.headers.get('x-nf-client-connection-ip')?.trim() ||
    request.headers.get('x-vercel-forwarded-for')?.trim() ||
    request.headers.get('cf-connecting-ip')?.trim();
  const hops =
    request.headers
      .get('x-forwarded-for')
      ?.split(',')
      .map((hop) => hop.trim())
      .filter(Boolean) ?? [];
  return platform || hops.at(-1) || request.headers.get('x-real-ip')?.trim() || 'unknown';
}

function callerId(request: NextRequest): string {
  return `ip:${clientAddress(request)}`;
}

const buckets = new Map<string, number[]>();
const MAX_BUCKETS = 2_000;

/**
 * Drop expired buckets, and cap the map so a caller rotating a spoofable
 * address header cannot grow it without bound — expiry alone only removes
 * entries once their window has passed.
 */
function prune(now: number, windowMs: number) {
  if (buckets.size < MAX_BUCKETS) {
    if (buckets.size < 500) return;
  }
  for (const [key, hits] of buckets) {
    const live = hits.filter((t) => now - t < windowMs);
    if (live.length === 0) buckets.delete(key);
    else buckets.set(key, live);
  }
  // Insertion order is Map order: the oldest callers go first.
  while (buckets.size >= MAX_BUCKETS) {
    const oldest = buckets.keys().next().value;
    if (oldest === undefined) break;
    buckets.delete(oldest);
  }
}

export function rateLimitPerMinute(): number {
  // `.trim()` first: `Number('')` is 0, and 0 is the documented "no limit"
  // escape hatch — so a blank `MCP_RATE_LIMIT_PER_MINUTE=` line in a `.env`
  // (present but empty, the easiest possible mistake) would silently remove the
  // cost guard. An empty value is unset, not zero.
  const raw = (process.env.MCP_RATE_LIMIT_PER_MINUTE ?? '').trim();
  if (raw === '') return DEFAULT_RATE_LIMIT_PER_MINUTE;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_RATE_LIMIT_PER_MINUTE;
  return Math.floor(parsed);
}

export type RateLimitResult =
  | { ok: true; remaining: number }
  | { ok: false; retryAfterSeconds: number };

/**
 * Record one request for a caller and report whether it is allowed.
 * A limit of 0 disables the guard (documented escape hatch for a trusted host).
 */
export function checkRateLimit(
  caller: string,
  limit = rateLimitPerMinute(),
  now = Date.now()
): RateLimitResult {
  if (limit === 0) return { ok: true, remaining: Number.POSITIVE_INFINITY };

  const windowMs = 60_000;
  prune(now, windowMs);
  const hits = (buckets.get(caller) ?? []).filter((t) => now - t < windowMs);

  if (hits.length >= limit) {
    buckets.set(caller, hits);
    const oldest = hits[0];
    const retryAfterSeconds = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));
    return { ok: false, retryAfterSeconds };
  }

  hits.push(now);
  buckets.set(caller, hits);
  return { ok: true, remaining: limit - hits.length };
}

/** Test-only: forget every recorded caller. */
export function resetRateLimitState(): void {
  buckets.clear();
}
