// ── /api/mcp — Emporika as a remote MCP server ──────────────────────────
//
// Transport: MCP "Streamable HTTP" over a Web `Request`/`Response`, which is
// what a Next.js route handler already is.
//
// Stateless and JSON-only, deliberately:
//
//   • Stateless (`sessionIdGenerator: undefined`). Every call carries its own
//     tools/call, and this app keeps no per-conversation state, so a session id
//     would buy nothing and would break on a host that runs several instances:
//     the second request would land on a process that never saw the first.
//   • JSON responses (`enableJsonResponse: true`). A search is one
//     request/response with no progress notifications, so an SSE stream would
//     hold a serverless connection open — and time out — for a result that was
//     ready immediately.
//
// GET is answered 405: this server offers no standalone SSE stream, which the
// spec allows and clients handle. OPTIONS exists so a browser-based MCP client
// (MCP Inspector, for instance) can pass preflight.

import { NextRequest, NextResponse } from 'next/server';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';

import { createEmporikaMcpServer } from '@/lib/mcp/server';
import {
  MCP_CORS_HEADERS,
  authenticateMcpRequest,
  checkRateLimit,
  rateLimitPerMinute,
} from '@/lib/mcp/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// A search fans out to every configured retailer and the pipeline caps itself
// at SEARCH_TIMEOUT_MS (20s by default); 60s leaves room for the slowest host.
export const maxDuration = 60;

function corsHeaders(extra?: Record<string, string>): Record<string, string> {
  return { ...MCP_CORS_HEADERS, ...extra };
}

function errorResponse(message: string, status: number, extra?: Record<string, string>) {
  return NextResponse.json(
    { error: message },
    { status, headers: corsHeaders(extra) }
  );
}

export async function POST(request: NextRequest) {
  const auth = authenticateMcpRequest(request);
  if (!auth.ok) {
    return errorResponse(auth.message, auth.status, { 'WWW-Authenticate': 'Bearer' });
  }

  const rate = checkRateLimit(auth.caller);
  if (!rate.ok) {
    return errorResponse(
      `Rate limit exceeded (${rateLimitPerMinute()} requests per minute). Retry in ${rate.retryAfterSeconds}s.`,
      429,
      {
        'Retry-After': String(rate.retryAfterSeconds),
        'RateLimit-Limit': String(rateLimitPerMinute()),
        'RateLimit-Remaining': '0',
      }
    );
  }
  // Published so a caller can throttle itself before it is refused, and so the
  // limit is observable at all rather than only visible as a 429.
  const rateHeaders: Record<string, string> = {
    'RateLimit-Limit': String(rateLimitPerMinute()),
    'RateLimit-Remaining': String(rate.remaining),
  };

  const server = createEmporikaMcpServer();
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
    // A tools/call body is a few hundred bytes; anything approaching this is
    // not a genuine MCP request.
    maxRequestBodySize: 256 * 1024,
  });

  try {
    await server.connect(transport);
    const response = await transport.handleRequest(request);

    // Rebuild rather than mutate: a transport response may be a stream, and its
    // headers object is not guaranteed to be writable.
    const headers = new Headers(response.headers);
    for (const [key, value] of Object.entries(MCP_CORS_HEADERS)) headers.set(key, value);
    for (const [key, value] of Object.entries(rateHeaders)) headers.set(key, value);

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  } catch (error) {
    // Unexpected: a tool failure is already converted to an `isError` result
    // inside the server, so reaching here means the transport itself broke.
    // The caller gets a JSON-RPC protocol error, not a bare `{"error": ...}`
    // body (which a client reads as a parse failure) and not the exception
    // message — that is exactly the text that names upstream hosts and files.
    console.error('[mcp] request failed:', error);
    return NextResponse.json(
      { jsonrpc: '2.0', id: null, error: { code: -32603, message: 'Internal error' } },
      { status: 500, headers: corsHeaders() }
    );
  } finally {
    // Stateless: the server holds nothing between requests, so closing it here
    // is what keeps a long-lived process from leaking one per call.
    await server.close().catch(() => undefined);
  }
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}

export async function GET() {
  return errorResponse('This MCP endpoint does not offer an SSE stream. Use POST.', 405, {
    Allow: 'POST, OPTIONS',
  });
}

export async function DELETE() {
  return errorResponse('This MCP endpoint is stateless; there is no session to delete.', 405, {
    Allow: 'POST, OPTIONS',
  });
}
