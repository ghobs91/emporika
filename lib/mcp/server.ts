// ── Emporika as a remote MCP server ─────────────────────────────────────
//
// The point of this file is that a local model should not have to web-search
// "is a robot vacuum cheaper at Best Buy" and then read six marketing pages.
// It calls one tool and gets the same federated, entity-resolved, deterministically
// ranked answer this app's own UI shows — including the stores selling the same
// product at a different price.
//
// Two design rules keep it honest:
//
//   1. **The tools are thin.** They build a `SearchRequest` and call
//      `executeSearch`. No ranking, filtering or provider decision happens
//      here; the pipeline is the single source of truth, as it is for the app.
//   2. **Coverage is reported, never assumed.** Every response names the
//      retailers that were searched, the ones that failed, and the ones that
//      exist but could not be reached, because "cheapest" is a claim about a
//      set of stores and the model must know which set it was.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

import { executeSearch } from '@/search/orchestrator';
import { PROVIDER_IDS } from '@/search/schemas';
import { formatSearchForMcp, retailerName } from './format';
import { listRetailers } from './retailers';
import { buildSearchRequest, MAX_LIMIT, DEFAULT_LIMIT } from './search-tool';

/** Semver of this MCP surface, advertised during `initialize`. */
const SERVER_VERSION = '1.0.0';

const SERVER_INSTRUCTIONS = `Emporika is a live shopping search engine that federates product
listings from several retailers (whichever this deployment is configured for) and merges the
same product found at different stores into one entry.

Use \`search_products\` instead of a web search when the shopper asks what something costs, where
to buy it, or whether it is cheaper elsewhere. Prices are queried from the retailers when the
search runs; a result may be a few minutes old and is marked \`cached: true\`, so date a price you
quote only when that flag is absent, and never call a price "live" or "right now".

Call \`list_retailers\` first only when the shopper names a store you are unsure about, or when a
search comes back with a store missing.

Every response reports which retailers were searched. Do not describe a price as "the cheapest"
without qualifying it to the stores that answered, and never state that a product is in stock,
on sale, or shipping-free unless the response says so. Each product's \`reasons\` array is the
ranker's own justification, in Emporika's words — quote it as the reason Emporika ranked the item
that way, not as a fact you verified.`;

function textResult(payload: unknown, isError = false): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    ...(isError ? { isError: true } : {}),
  };
}

export function createEmporikaMcpServer(): McpServer {
  const server = new McpServer(
    { name: 'emporika', version: SERVER_VERSION },
    { instructions: SERVER_INSTRUCTIONS }
  );

  server.registerTool(
    'search_products',
    {
      title: 'Search live product listings across retailers',
      description: `Search current product listings across the retailers this server can reach and
return one entry per product, with its price, the store selling it, and the cheapest other stores
selling the same product (\`alsoAt\`).

Query in natural language exactly as the shopper said it — "robot vacuum with a mop under $300",
not "robot vacuum mop". Include the properties that matter to them; they are matched against what
the listings actually say.

Returns JSON:
- \`products[]\` — title, brand, price, currency, retailer, url, condition, rating, reviews,
  shipping ("free" or a price), specs, and \`alsoAt\` for the same product at other stores.
- \`priceRange\` — the span of the prices actually returned.
- \`retailers.searched\` / \`failed\` / \`unavailable\` — which stores answered. "Cheapest" is only
  true across \`searched\`.
- \`clarification\` — when the request is too vague to search well, this carries the question to
  put to the shopper. Ask it, then search again.
- \`note\` — one line telling you what to do next (ask the shopper, broaden the query, or warn
  that coverage was partial).

A field that is absent was not reported by any retailer. Do not fill it in: an absent \`inStock\`
is unknown, not "no", and an absent \`price\` means the store published none.`,
      inputSchema: {
        query: z
          .string()
          .min(2)
          .max(500)
          .describe(
            'The shopper\'s request in natural language, including any budget, brand, size or ' +
              'feature they mentioned (e.g. "noise cancelling headphones under $200").'
          ),
        max_price: z
          .number()
          .positive()
          .optional()
          .describe('Maximum price in the currency below. Applied as a hard filter.'),
        min_price: z.number().nonnegative().optional().describe('Minimum price, as a hard filter.'),
        currency: z
          .string()
          .length(3)
          .optional()
          .describe('ISO 4217 currency code for the price bounds. Defaults to USD.'),
        condition: z
          .enum(['new', 'used', 'refurbished', 'open_box', 'any'])
          .optional()
          .describe('Acceptable condition. Default "any": no condition filter is applied.'),
        retailers: z
          .array(z.enum(PROVIDER_IDS))
          .max(PROVIDER_IDS.length)
          .optional()
          .describe(
            'Restrict the search to these retailers. When set, only these are searched. ' +
              'Omit to search every retailer the server has. Use list_retailers to see which ' +
              'are searchable.'
          ),
        sort: z
          .enum(['relevance', 'price_low_to_high', 'price_high_to_low', 'rating'])
          .optional()
          .describe(
            'Ordering of the returned list. Default "relevance". Use price_low_to_high for ' +
              '"what is the cheapest".'
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_LIMIT)
          .optional()
          .describe(`Maximum products to return. Default ${DEFAULT_LIMIT}, max ${MAX_LIMIT}.`),
        country: z
          .string()
          .length(2)
          .optional()
          .describe('ISO 3166-1 alpha-2 country for shipping/availability context, e.g. "US".'),
        postal_code: z
          .string()
          .max(16)
          .optional()
          .describe('Postal code for local availability. Only meaningful together with country.'),
        details: z
          .boolean()
          .optional()
          .describe(
            'Include the retailer description, feature tags and every stated specification. ' +
              'Costs many more tokens; use it only when the shopper needs to compare specs.'
          ),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args) => {
      const built = buildSearchRequest(args);
      if (!built.ok) {
        return textResult(
          {
            status: 'error',
            error: built.message,
            retailers: {
              rejected: built.rejected.map((r) => ({ retailer: r.name, reason: r.note })),
            },
          },
          true
        );
      }

      const { request, rejectedRetailers, limit } = built.built;
      const response = await executeSearch(request);
      const payload = formatSearchForMcp(response, { limit, details: args.details === true });

      // A retailer the caller named but this server cannot search is not a
      // failed search — the response is real, just narrower than asked for.
      if (rejectedRetailers.length > 0) {
        payload.retailers.unavailable = [
          ...payload.retailers.unavailable,
          ...rejectedRetailers.map((r) => ({ retailer: r.name, reason: r.note ?? 'unavailable' })),
        ];
      }

      return textResult(payload, response.status === 'error');
    }
  );

  server.registerTool(
    'list_retailers',
    {
      title: 'List the retailers this server can search',
      description: `Lists every retailer this deployment knows about, whether it will actually be
searched right now, and why not when it will not (credentials not set, blocked, or deliberately
disabled).

Call this when the shopper names a specific store, or when a search comes back without a store they
expected. It makes no network requests and costs nothing.`,
      inputSchema: {},
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const retailers = listRetailers();
      return textResult({
        searchable: retailers.filter((r) => r.searchable).map((r) => r.name),
        retailers: retailers.map((r) => ({
          id: r.id,
          name: r.name,
          searchable: r.searchable,
          ...(r.note ? { note: r.note } : {}),
        })),
        note:
          retailers.filter((r) => r.searchable).length === 0
            ? 'No retailer can be searched from this deployment yet: set the API credentials for at least one retailer.'
            : `A price comparison covers only these ${retailers.filter((r) => r.searchable).length} store(s).`,
      });
    }
  );

  // A resource makes the same roster readable without spending a tool call for
  // clients that surface resources; it is static for the lifetime of a request.
  server.registerResource(
    'retailers',
    'emporika://retailers',
    {
      title: 'Retailers this server can search',
      description: 'Which retailers are searchable, and why the others are not.',
      mimeType: 'application/json',
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(
            listRetailers().map((r) => ({
              id: r.id,
              name: retailerName(r.id),
              searchable: r.searchable,
              ...(r.note ? { note: r.note } : {}),
            }))
          ),
        },
      ],
    })
  );

  return server;
}

/** Exported for the route's OPTIONS/health replies. */
export const MCP_SERVER_INFO = { name: 'emporika', version: SERVER_VERSION } as const;
