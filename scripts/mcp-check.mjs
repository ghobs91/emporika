#!/usr/bin/env node
// Real MCP client against a running Emporika server.
//
// This is the honest check that the remote MCP surface works the way a local
// LLM's tool-calling stack will use it: an actual `@modelcontextprotocol/sdk`
// client doing initialize → tools/list → tools/call over HTTP, against the real
// federated search pipeline and the real retailer APIs.
//
// It asserts the contract a model depends on — not the visual output:
//   • the handshake succeeds and advertises both tools
//   • list_retailers reports at least one searchable store
//   • search_products returns a payload whose shape matches the tool description
//   • every product carries a price or is explicitly unpriced
//   • `retailers.searched` names the stores the answer is limited to
//
// Usage:
//   node scripts/mcp-check.mjs [baseUrl] [query]
//   node scripts/mcp-check.mjs http://localhost:3000 "robot vacuum under $300"
//
// Set MCP_API_KEY in the environment (or pass it as the third argument) when
// the server requires one.

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const baseUrl = (process.argv[2] ?? 'http://localhost:3000').replace(/\/$/, '');
const query = process.argv[3] ?? 'robot vacuum with a mop under $400';
const apiKey = process.env.MCP_API_KEY ?? process.argv[4];

const failures = [];
function check(condition, message, detail) {
  if (condition) {
    console.log(`  ✅ ${message}`);
  } else {
    console.log(`  ❌ ${message}${detail !== undefined ? ` — ${detail}` : ''}`);
    failures.push(message);
  }
}

function firstText(result) {
  const block = result?.content?.find((c) => c.type === 'text');
  if (!block) throw new Error('tool result carried no text content');
  return block.text;
}

const headers = apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined;
const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/api/mcp`), {
  requestInit: headers ? { headers } : undefined,
});
const client = new Client({ name: 'emporika-mcp-check', version: '1.0.0' }, { capabilities: {} });

console.log(`\n▸ Connecting to ${baseUrl}/api/mcp${apiKey ? ' (with API key)' : ''}`);

try {
  await client.connect(transport);
  const info = client.getServerVersion();
  console.log(`  server: ${info?.name} ${info?.version}`);
  check(!!info?.name, 'initialize handshake completed', JSON.stringify(info));

  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name).sort();
  console.log(`  tools: ${names.join(', ')}`);
  check(names.includes('search_products'), 'search_products is advertised');
  check(names.includes('list_retailers'), 'list_retailers is advertised');

  const searchTool = tools.find((t) => t.name === 'search_products');
  check(
    !!searchTool?.inputSchema?.properties?.query,
    'search_products documents a `query` parameter'
  );

  console.log('\n▸ list_retailers');
  const roster = JSON.parse(firstText(await client.callTool({ name: 'list_retailers', arguments: {} })));
  console.log(`  searchable: ${roster.searchable.join(', ') || '(none)'}`);
  for (const retailer of roster.retailers ?? []) {
    if (!retailer.searchable) console.log(`  not searched: ${retailer.name} — ${retailer.note}`);
  }
  check((roster.searchable ?? []).length > 0, 'at least one retailer is searchable');

  console.log(`\n▸ search_products: "${query}"`);
  const started = Date.now();
  const result = await client.callTool({
    name: 'search_products',
    arguments: { query, limit: 5 },
  });
  const elapsed = Date.now() - started;
  const payload = JSON.parse(firstText(result));

  console.log(`  status: ${payload.status}  returned: ${payload.returned}  (${elapsed}ms)`);
  if (payload.note) console.log(`  note: ${payload.note}`);
  console.log(`  searched: ${(payload.retailers?.searched ?? []).join(', ') || '(none)'}`);
  for (const failed of payload.retailers?.failed ?? []) {
    console.log(`  failed: ${failed.retailer} — ${failed.reason}`);
  }
  for (const missing of payload.retailers?.unavailable ?? []) {
    console.log(`  unavailable: ${missing.retailer} — ${missing.reason}`);
  }
  if (payload.clarification) {
    console.log(`  clarification: ${payload.clarification.question}`);
  }
  if (payload.priceRange) {
    const { min, max, currency } = payload.priceRange;
    console.log(`  price range: ${min}–${max} ${currency}`);
  }
  for (const product of (payload.products ?? []).slice(0, 5)) {
    const price = product.price === undefined ? 'price not published' : `${product.price} ${product.currency}`;
    const others = (product.alsoAt ?? []).map((o) => `${o.retailer} ${o.price ?? '—'}`).join(', ');
    console.log(`  • ${product.title.slice(0, 70)}`);
    console.log(`      ${price} @ ${product.retailer}${others ? `  also: ${others}` : ''}`);
    if (product.url) console.log(`      ${product.url.slice(0, 90)}`);
  }

  check(payload.status !== undefined, 'response carries a status');
  check(payload.returned === (payload.products ?? []).length, 'returned matches products length');
  check((payload.retailers?.searched ?? []).length > 0, 'response names the retailers searched');
  check(
    (payload.products ?? []).every((p) => p.title && p.retailer && (p.price === undefined || Number.isFinite(p.price))),
    'every product has a title, a retailer, and either a finite price or no price'
  );
  check(
    payload.products === undefined || payload.products.length <= 5,
    'limit was honoured'
  );
  check(
    payload.status !== 'error',
    'search did not fail',
    payload.error ?? payload.note
  );

  console.log('\n▸ resource read: emporika://retailers');
  try {
    const resource = await client.readResource({ uri: 'emporika://retailers' });
    const listed = JSON.parse(resource.contents?.[0]?.text ?? '[]');
    check(Array.isArray(listed) && listed.length > 0, 'retailer resource lists retailers');
  } catch (error) {
    check(false, 'retailer resource is readable', error.message);
  }
} catch (error) {
  console.error(`\n❌ MCP check failed: ${error?.stack ?? error}`);
  failures.push('connection');
} finally {
  await client.close().catch(() => undefined);
}

if (failures.length > 0) {
  console.log(`\n❌ ${failures.length} check(s) failed:\n   - ${failures.join('\n   - ')}\n`);
  process.exit(1);
}
console.log('\n✅ MCP surface verified.\n');
