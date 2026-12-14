# AGENTS.md — Emporika

## Purpose

Emporika is a universal shopping search engine that federates product discovery across multiple retailers (Walmart, Best Buy, Target, eBay, Shopify Global Catalog MCP) with AI-assisted natural-language query planning (WebLLM in the browser, progressive enhancement) and deterministic server-side filtering and ranking.

## Tech stack

- **Framework**: Next.js 16 (App Router), React 19, TypeScript (strict mode)
- **Styling**: Tailwind CSS v4, Lucide React icons
- **Validation**: Zod v4
- **Testing**: Vitest 4 (Node environment, no browser/WebGPU needed)
- **Linting**: ESLint 9 via `eslint-config-next` (flat config in `eslint.config.mjs`)
- **PWA**: `@ducanh2912/next-pwa`, disabled when `NODE_ENV === "development"`
- **Browser AI**: `@mlc-ai/web-llm`. `lib/webllm/client.ts` picks the real adapter when the browser exposes WebGPU (`navigator.gpu.requestAdapter`) and the mock adapter otherwise. Loading is gated by `lib/webllm/capability.ts` (`localAIPolicy`): page load only warms weights already in Cache Storage, the ~0.9 GB download requires an explicit tap on `components/LocalAIButton.tsx`, and iOS/iPadOS plus `saveData` connections never download it. Everything falls back to deterministic planning
- **Package manager**: npm (use `package-lock.json`; do not add yarn/pnpm lockfiles)

## Directory map

| Path | Purpose |
|------|---------|
| `app/` | Next.js App Router pages and API routes (`app/page.tsx` = main search UI, `app/api/*/route.ts` = route handlers) |
| `components/` | React UI components (SearchBar, ProductCard, filters, pagination, cart, trending, PWA) |
| `search/` | Domain core: orchestrator, planner, schemas, normalize, entity-resolution, offer-normalize, filter, ranker, errors, telemetry, providers, `attributes.ts` (brand + property/feature extraction from retailer text), plus the home-row pipeline (`product-type.ts`, `department.ts`, `diversity.ts`, `shopify-head.ts`, `bestbuy-recommendations.ts`) and personalisation (`recommendations/`) |
| `lib/mcp/` | Remote MCP server (`POST /api/mcp`): `server.ts` (tools + instructions), `search-tool.ts` (tool args → `SearchRequest`), `format.ts` (search response → model-facing JSON), `retailers.ts` (availability roster), `auth.ts` (optional API key, CORS, per-caller rate limit) |
| `hooks/` | `useIntelligentSearch.ts`, `useMerchantCheckout.ts`, `useTargetStore.ts` |
| `context/` | `CartContext.tsx` (client-side cart state) |
| `types/` | Retailer-specific type definitions (`unified.ts`, `cart.ts`, etc.) |
| `tests/search/` | Vitest suites: `schemas`, `ranker`, `entity-resolution`, `provider-selection`, `product-type`, `department`, `diversity`, `covisitation`, `bandit`, `shopify-head`, `lowes-provider` |
| `data/` | Runtime state, git-ignored: `data/events/` (JSONL behavioural event log) |
| `scripts/` | `diagnose-ebay.mjs` (eBay integration diagnostics), `gift-learning-check.cjs` (real-browser check of per-recipient gift learning, needs `node scripts/...` against `npm run dev -- --port 3001`), `check-local-ai-model.mjs` (real-browser check that a page load downloads no model shards and the opt-in click does), `taste-retailer-check.cjs` (real-browser + real-provider check that a thumbs-down never becomes a retailer preference and only `sources=` removes a retailer; run against a live dev server: `node scripts/taste-retailer-check.cjs [baseUrl]`), `product-attributes-check.mjs` (real-browser check that the modal prints the mined brand, the spec grid and the feature tags: `node scripts/product-attributes-check.mjs [baseUrl] [query]`), `discovered-filters-check.mjs` (real-browser check that discovered features and Shopify merchant stores reach the filter panel, the retailers row and the grid: `node scripts/discovered-filters-check.mjs [baseUrl] [query]`), `saved-search-edit-check.mjs` (real-browser + real-provider check that editing a saved search renames in place, refuses contradictory price bounds, and re-asks `/api/search` for the new query while keeping one row: `node scripts/saved-search-edit-check.mjs [baseUrl]`), `taste-duplicate-card-check.mjs` (real-browser + real-provider check that upvoting a card never paints that product twice and React logs no duplicate-key warning: `node scripts/taste-duplicate-card-check.mjs [baseUrl] [query] [cardIndexes]`), `store-pills-check.mjs` (real-browser + real-provider check that the Shopify storefront pills read as on by default, paint exactly like a federated retailer pill, isolate / shift-remove without issuing a provider search, and survive a reload: `node scripts/store-pills-check.mjs [baseUrl] [query]`), `spec-slider-check.mjs` (real-browser + real-provider check that a measurable specification renders as a two-handle slider, that a typed "at least" bound is taken literally, narrows the grid, survives a reload, is written into a tracked search, and that dragging the handle commits: `node scripts/spec-slider-check.mjs [baseUrl] [query]`), `spec-filters-check.mjs` (real-browser + real-provider check that the specifications the results state reach the filter panel as value options and dimension bounds, that a selection narrows the grid, survives a reload and stays in the URL, and that a listing whose only size is one composite text block is still filtered by the mined axis: `node scripts/spec-filters-check.mjs [baseUrl] [query]`), `mcp-check.mjs` (real MCP client check of `POST /api/mcp`: handshake, both tools, a searchable retailer, the payload contract and the product shape, against a live server: `node scripts/mcp-check.mjs [baseUrl] [query]`) |
| `public/` | Static assets, PWA icons, generated `sw.js` (git-ignored) |

The `@/` import alias resolves to the repository root (see `tsconfig.json` `paths`).

## Commands

Verified this session unless marked otherwise. All are npm scripts from `package.json`.

| Command | Purpose | Status |
|---------|---------|--------|
| `npm install` | Install dependencies | [inferred, not verified] |
| `npm run dev` | Dev server at `http://localhost:3000` | [inferred, not verified] |
| `npm run build` | Production build | [inferred, not verified] |
| `npm run start` | Serve production build | [inferred, not verified] |
| `npm test` | Run Vitest once (1,016 tests, 72 files) | ✅ passed 2026-12-06 |
| `npm run test:watch` | Vitest watch mode | [inferred, not verified] |
| `npm run test:ui` | Vitest UI (`@vitest/ui`) | [inferred, not verified] |
| `npm run lint` | ESLint (flat config) | ❌ exits 1: 231 errors / 3,822 warnings (pre-existing; e.g. `no-explicit-any` in `types/unified.ts`) |
| `npx tsc --noEmit` | Type check | ✅ passed 2026-08-20 |

There is no Makefile/justfile and no CI workflow in this repo.

## Development workflow

1. **Inspect** the relevant code first (`search/` for search behavior, `lib/` for retailer APIs, `components/` for UI).
2. **Plan** minimal changes; the search pipeline is deterministic — preserve that property.
3. **Implement** with Zod validation at every boundary (`search/schemas.ts`).
4. **Verify**: `npm test` then `npx tsc --noEmit`, and treat new ESLint errors as failures even though the repo currently has 231 pre-existing ones (do not add to them; do not fix them unless asked).
5. **Keep the running instance on port 3000 current**: the user's live app is `http://localhost:3000`. After every change, make sure a dev server is listening there (start `npm run dev -- --port 3000` in the background if nothing is, log to `/tmp/emporika-dev-3000.log`) and that it actually serves the new code — reload and check the rendered output, do not assume hot reload worked. Use a throwaway port (e.g. `--port 3001`) for experiments, but never leave the user's 3000 instance stale or stopped.
6. **Report** what changed, what was verified, and any behavior changes.

## Personalisation (home rows + search)

The home rows are composed from per-row sources and then shaped, in this order:

1. `search/product-type.ts` — one ordered taxonomy, most-specific rule first. A **carrier beats its contents** (`backpacks` before `laptops`, `phone-cases` before `phones`), so "Laptop Backpack" is fashion, not electronics.
2. `search/department.ts` — the only place that decides which row an item belongs in. Department comes from the **name** (or a retailer category slug), never from a description: "padded 16-inch laptop compartment" describes compatibility, not identity. `lib/categorize-product.ts` stays lenient for *search* recall; row composition uses the strict rule.
3. `search/shopify-head.ts` — the Shopify drift gate. Only on-category items are used; an empty on-category set drops the query. Never bypass the gate when the shelf is thin (that is when drift is worst).
4. `search/recommendations/` — co-visitation model (`covisitation.ts`), its serving (`source.ts`), persistence (`store.ts`), and the Thompson-sampling bandit that picks which source leads each row (`bandit.ts` + `bandit-service.ts`). The bandit pins its choice per (session, row, UTC day); a lead that changes under the shopper attributes clicks to an arm that was never shown.
5. `search/diversity.ts` — soft per-product-type cap, applied last. When supply forces it (>2 types cannot fill 12 cards) the balanced fill still wins; a single-shelf row is the bug being prevented.

Behavioural events (`types/events.ts`, `lib/events/store.ts`, `app/api/events/route.ts`) are the training data for steps 4–5; `app/api/cron/rebuild-covisitation/route.ts` rebuilds the snapshot hourly. `lib/learning.ts` is a separate, on-device profile (brands, product types, price bands) with half-life decay, surfaced to the ranker as a small deterministic bonus never as a filter.

**A vote's movement is measured against the order the shopper saw.** `lib/taste/rerank.ts`
re-ranks the already-returned list client-side, and `settle()` reports each card's
movement against the `previousOrder` its surface passed — captured by
`useVoteBaseline` (`hooks/useTaste.ts`) inside the vote event, before React commits
the vote's own re-render. It is *not* measured against the server's rank index:
`spreadByType` interleaves the visible head even at zero votes, so the server index
is not the position on screen, and the server baseline produced claims like "moved
up 116 spots" for a card sitting third. Ids the baseline never contained get no
movement at all rather than a number. The banner then names the voted product's own
movement (`lib/taste/narration.ts`) and nothing else: `movements[0]` is the biggest
jump anywhere in the list, which is how one unrelated product came to be announced
for every vote.

Gift Genie learns **per recipient**, not per shopper: `lib/gift/ledger.ts` records every vote against six dimensions (interest, brand, product type, product kind, price band, search intent) and `lib/gift/rank.ts` scores all six back. The retailer is deliberately not one of them, and the same holds for the search-side taste ledger and `lib/learning.ts`: which retailers are searched is the shopper's own filter (`includedProviders` / `excludedProviders`), never a learned guess — a vote is about a product, not about who sold it. `productKind` comes from the shared taxonomy in `search/product-type.ts`, which is the axis that generalises across searches (a dismissed TV teaches nothing about headphones, but it does count against the next television). Affinity is a weighted mean over the dimensions that have evidence, softened by a fixed prior (`weightAffinity`), so one narrow signal cannot own the score. Hiding a search/kind/interest needs repeated downvotes (`SUPPRESSION_MIN_DOWNVOTES`) — demotion happens on the first vote. `lib/gift/explore.ts` reserves a few grid slots for kinds the recipient has never voted on, pinned per recipient per UTC day. Everything stays in `localStorage`; the recipient is never sent to a server.

## Product attributes (brand, specs, features)

Retailer payloads carry far more than a title and a price, and the description is
not just modal copy: `search/attributes.ts` turns it into the product's own
labels. It is a pure module (no imports from `search/types.ts` or
`types/unified.ts`, to keep the dependency direction clean) and is called from
`search/normalize.ts`, so every provider flows through one parser.

- **Brand** comes from an explicit source only: the API's brand field, a
  `Brand:`/`Manufacturer:` spec in the description, or a curated `KNOWN_BRANDS`
  match (`search/deals/brands.ts`) that *starts* the title after
  restored/renewed/refurbished/open-box qualifiers. The first word of a title is
  never a brand — that rule stands (see commit 5d79174), so "Waterproof Robotic
  Vacuum Cleaner" stays unbranded rather than becoming a "Waterproof" product.
- **Specifications** are the `Label: value` pairs in the text (Walmart's
  `Assembled Product Dimensions`, Best Buy's `Technical Details: - Weight: 8 lb`,
  Shopify `Brand: roborock` blocks). Marketing headings that open a promo
  sentence are rejected, `Features` bullets are mined instead, and the brand row
  is dropped from the grid because the brand is rendered on its own line.
- **Features** are the drillable properties — the `Features:` list, bulleted
  feature sections, spec values, and `Mop Type: Roller` → "Roller Mop". A
  title-only listing (common on eBay) falls back to its comma-separated
  segments, so "… Mop Combo, 8000Pa Suction, Self-Emptying" still tags suction
  and self-emptying. `search/ranker.ts` matches a query's requested features
  against this text (stemmed token coverage), not against field names.
- **Structured fields win over prose.** Each adapter passes what its own API
  documents as structured (`structuredSpecs`/`flatSpecs` in
  `search/providers/adapter.ts`): Walmart `brandName` + `attributes` +
  model/color/size, Best Buy `details`/`features`/dimensions/warranty, eBay
  `brand` + `localizedAspects`, Shopify `metadata.top_features` and
  `unique_selling_points`. They arrive as `extraSpecs`/`extraFeatures`, are
  parsed first, and the description only fills the gaps. A description that is a
  flattened table (labels on their own line, values on the next) is read as a
  table only when it contains at least two `• Label: value` bullets, because
  prose uses short standalone lines for headings and "C28 Omni / Robot Vacuum
  Cleaner with Mop" is not a spec.
- Everything is capped and deduped (`MAX_SPECS` 16, `MAX_FEATURES` 12), and the
  description is trimmed to 1,600 characters with the trailing half-sentence
  discarded. `attributes` is the flat slug map (`mop-type: roller`).
- The values travel `ProviderProductCandidate` → `NormalizedOffer` →
  `CanonicalProduct` → `rankedProductToUnified` → `UnifiedProduct`, and the
  modal shows brand, spec grid, feature chips and the retailer description
  (`components/ProductModal.tsx`). The eight `types/unified.ts` normalizers and
  the Shopify converter wrap their result in `withProductAttributes`, so a
  retailer that returns no brand yet still gets one when its description states
  it; that wrapper also decodes HTML entities a retailer left in the title.
- **The features become filters.** `getFeatureFacets` (`lib/filters.ts`) counts
  the tags present in the result set and `components/SearchFilters.tsx` renders
  them as a Features section, so the panel lists the properties this query
  actually returned instead of a fixed vocabulary. `matchesProductFilters`
  excludes a product whose payload never stated the selected tag — the same rule
  as brand and condition. Feature tags are free text containing commas
  ("20,000 Pa"), so they are serialized in the URL pipe-separated
  (`lib/search-url.ts`); a comma-joined list reads one tag back as two.
- **Specifications become filters too, including dimensions written as one
  block.** `lib/spec-facets.ts` turns the specifications the result set states
  into panel sections: a value facet for a key whose value repeats (Material,
  Shape, Panel Type), and a **range facet — a two-handle slider plus typed
  bounds — for a key whose values are all one measurable quantity** (Suction
  Power in Pa, Weight, Screen Size, Pile Height). The range facet is what
  "filter for at least 20,000 Pa" means: `SpecRange` carries `min`/`max`/`unit`,
  the slider spans the stated span, and a typed bound is taken literally rather
  than snapped to the drag grid (`commitTyped` in `components/SearchFilters.tsx`
  only clamps to the span), because a shopper who types 20,000 wants 20,000 and
  must not be handed 20,300. The step comes from `specRangeStep` (a span of
  23,700 Pa drags in 100 Pa increments; small integer spans drag by 1). A key
  only becomes a range when every stated value parses to one unit family and at
  least 80% of the listing's values parse (`parseSpecNumber` in
  `lib/spec-facets.ts`), so a batch of marketing prose
  (`"18500Pa - Includes main and side brushes - Compatible with app control"`)
  is read as its number rather than demoting the section to a list of strings;
  a genuinely unquantified value ("High", "10x stronger than standard") is
  ignored rather than invented. The unit is written into the URL exactly as the
  listings state it (`specRange.suction-power=Pa|20000..`, hence the
  case-preserving unit group in `SPEC_RANGE_PATTERN`), and `formatSpecRange`
  gives the chip and the slider the same words ("At least 20,000 Pa",
  "Up to 10,000 Pa", "1,300–36,000 Pa"). `parseDimensions` mines the axes
  out of a composite size block (`Dimensions: 24" H x 10" W x 13.75" D`, `Size:
  55′′ L × 35′′ W × 16′′ H`, `W 31.5 x D 30.7 x H 13.8 in.`), reading the axis
  from the number's suffix (`24H`) or the following token (`24" H`), honouring a
  unit stated once (`24 x 10 x 13.75 in`) and a label that states the order
  (`(L x W x H)`), and refusing a bare list with no axes — an unlabelled
  `55" x 35"` is a guess, not a measurement. A directly stated
  `Height: 18 in` always wins over the mined value, and `length` is mined but
  never offered as a section on its own. Options need evidence (a value stated
  by ≥2 listings, an axis by ≥3 with ≥2 distinct numbers) and the filters match
  the same text the section was built from, so a selection can never empty the
  grid by claiming a product states something it does not. The bounds travel as
  `spec.<key>=` / `specRange.<key>=` in the URL and through `ProductFilters`
  (`components/SearchFilters.tsx` renders them, `lib/search-url.ts` serializes
  them, `EditTrackedSearchDialog` carries them so editing a tracked search
  cannot silently widen it). The panel's section order is deliberate —
  **Stores (retailers and storefronts in one row) → Price → Condition → Ratings →
  Shipping → the discovered specification facets (ranges before values) →
  Category → Brand → Features** — so the filters every shopper reaches for sit
  directly under the stores they picked, and the per-query discoveries that only
  some searches have stay below them.
- **Shopify external merchants are stores, not providers.** A Shopify result
  carries `sellerName`, so `productMerchant` maps it to a store name — but only
  for retailers in `MAJOR_RETAILERS` (Home Depot, Lowe's, Target, Etsy, Wayfair,
  and the other chains a shopper recognises). The catalog also carries thousands
  of one-off merchants ("shopabunda", "PawsDrift"), and each of those would turn
  the Stores filter into a list of strangers. Recognised merchants appear as
  pills in the same Stores row as the federated retailers (they answer the same
  shopper question — "which store is this from?") and as text after the retailer
  counts in the coverage row (`components/ProviderStatusBar.tsx`); the merchant
  list and the facet list are derived from the same product set so the row and
  the panel never disagree. A storefront pill is `Pill` exactly like a retailer
  pill: no count, and pressed whenever that store's products are in the grid.
  `filters.merchants` is inclusion-only, so an empty list is how "no merchant
  narrowing" is said, which means every offered storefront — `effectiveStoreSelection`
  (`lib/filters.ts`) expands it for the pills, and `storeSelectionFilter` writes
  a selection covering all of them back as `undefined` (anything else would leave
  "All stores" reading as off while every store is on screen). Isolating or
  adding a storefront stays a client-side filter: it must not re-ask the
  providers. Both state the store's icon —
  `getMerchantFavicon` (`lib/retailer.ts`) uses a shipped asset for a chain we
  already ship one for, otherwise `favicon.ico` on the storefront the payload
  named (validated as a bare hostname, never a URL); a storefront that refuses
  it falls back to the text-only pill.

## Tracked searches and pull-to-refresh

A tracked search is the shopper's own question pinned to the home page. `lib/tracked-searches.ts` owns the store (`localStorage` key `emporika-tracked-searches:v1`, max 6 entries, 12-item snapshot, 80 remembered ids): the id is the search state itself (`buildSearchUrl`), so re-tracking the same query and filters updates that row instead of adding a duplicate, and each row holds exactly the products the grid was showing, in the grid's order — snapshotting a different set than the shopper saw would make the row a claim about a search they never ran. `components/TrackedSearches.tsx` renders the rows at the top of the home empty state and revalidates a snapshot older than 15 minutes through the same `/api/search`; when a retailer fails the old items stay and are topped up, never blanked. `components/TrackSearchButton.tsx` is the toggle beside the sort control.

A row is editable in place (`components/EditTrackedSearchDialog.tsx`, opened from the pencil in the rail that both the home section and `/saved` render): the name, query, price bounds, rating floor, on-sale/free-shipping switches, sort and retailers. `editTrackedSearch` keeps the entry's `createdAt` and its position but lets the canonical id move with the new state; a changed query or filter **drops the snapshot** (those cards answered the old question, so keeping them would present yesterday's matches under today's query) and the rail refetches because it now holds no cards. A rename alone keeps the snapshot untouched. Brands are editable here because a shopper cannot type a brand they were never shown: `observedBrands` on each entry is the brand memory, filled from the source-scoped results **before** the row's filters run (so narrowing to one brand never erases the others), capped at `MAX_OBSERVED_BRANDS` (40), matched case-insensitively but stored in the retailer's own spelling — that exact string is what `filters.brands` has to match. `brandChoices` offers the current cards' brands first, then the remembered ones; a brand never seen can still be typed in. Filters the dialog does not show — categories, feature tags, merchants, conditions, shipping speed, the online/reviews switches — are carried over verbatim, so editing can never silently widen a search narrowed on the results page. Editing into a state another row already tracks merges the two rows and keeps the fresher snapshot.

Pull-to-refresh is a bus, not a page reload: pages register their own refetch with `hooks/useRegisterRefresh.ts` (home rows, deals, explore, gift ideas, the current search) and `components/PullToRefresh.tsx`, mounted in `components/AppShell.tsx`, owns the gesture and calls them together — a reload would lose scroll position, cart state and any in-flight search. `html { overscroll-behavior-y: contain }` in `app/globals.css` keeps the browser's native pull-to-refresh from racing it.

## Remote MCP server (`POST /api/mcp`)

Emporika is callable by a local LLM as an MCP tool, so an assistant asked "what
is the best price on X" can query real retailers instead of web-searching.
`app/api/mcp/route.ts` is a thin Web-standard handler: authenticate → rate limit
→ a **fresh `McpServer` + stateless transport per request** (`sessionIdGenerator:
undefined`, `enableJsonResponse: true`) → `server.close()`. Stateless because a
serverless instance shares nothing with the next request, and a search needs no
progress stream; `GET`/`DELETE` answer 405 rather than pretending to hold a
session.

The surface is two tools and one resource. `search_products` maps tool args onto
the **existing** `SearchRequest` (`buildSearchRequest` in `lib/mcp/search-tool.ts`)
and runs `executeSearch` — the MCP path must never grow its own search logic, so
every guarantee the web UI has (deterministic ranking, filters, entity
resolution, provider timeouts) is the same one the model gets. `list_retailers`
and `emporika://retailers` report `getAvailableProviders()` plus the reasons the
others are missing, because a model must be able to say which stores its answer
covers.

Projection (`lib/mcp/format.ts`) is where the model-facing contract lives:

- **A gap is stated, never hidden.** `retailers.searched` bounds the claim, and
  `failed` / `unavailable` name each store that did not answer and why
  (`errorType` translated to a sentence — `missing_credentials` is not a
  reason a shopper understands). Both are deduped: the planner's availability
  probe and the fetch stage can each record the same rejected credential, and a
  model reading "Etsy — key rejected" twice cannot tell one skipped store from
  two.
- **No invented numbers.** A listing with no published price has no `price` key
  (never `0`), `listPrice` appears only when strictly greater than `price`, and
  `condition: 'unknown'` is omitted rather than asserted.
- **`alsoAt` means other stores.** Offers from the headline's own retailer are
  excluded (the ranker already chose between them) and each other retailer
  contributes only its cheapest offer. Measured on live eBay data, including
  them produced three identical "eBay / 6.78" rows for one product, which reads
  as three competing stores.
- **An ordering is a promise.** `preferences.providerCoverage` is 0 whenever the
  caller asked for a sort and 1 only for relevance: coverage reorders the window
  to reserve a slot per retailer, which under `price_low_to_high` returned
  `9.99, 26.99, 9.99`.
- **Money keeps its own currency.** A Shopify storefront can quote GBP or CAD
  next to USD listings, so a paid shipping rate is rendered with the amount's
  currency (`£9.99`, never a hardcoded `$9.99`) and `priceRange` is computed in
  the currency most products used, naming the rest in `otherCurrencies` — pooling
  the numbers produced a span that was arithmetically impossible in whichever
  currency it was labelled with.
- **A cached price is labelled.** `search/orchestrator.ts` serves the same query
  from `defaultSearchCache` for up to `SEARCH_CACHE_TTL_MS` (5 min), so the
  payload carries `cached: true` on `metadata.cacheHit` and the server
  instructions tell the model to date such a price. Verified against the live dev
  server: two identical calls, the second returned `cached: true`.

The tool description is the only place a model learns the rules, so it states
them: a price is current *as of the search*, `reasons` is the ranker's own
justification to quote as Emporika's reasoning (not a verified fact), and a
price is never "the cheapest" without naming the stores that answered.

Auth is optional (`MCP_API_KEY` unset = open, with a one-time production
warning) and constant-time when set; the rate limit is per caller, in memory,
per instance — a real MCP search costs a client ~5 requests, so the default is
30/min, not 5. The caller is the address the **edge** observed
(`X-Nf-Client-Connection-Ip`, `X-Vercel-Forwarded-For`, `CF-Connecting-IP`),
falling back to the last `X-Forwarded-For` hop — never the first, which the
caller writes. Measured on a dev server with a 3/min limit: a fixed platform
header plus a rotating `X-Forwarded-For` gives `200, 200, 200, 429, 429`, while
the rotation with no platform header gives five `200`s, so a self-hosted reverse
proxy must publish one of those headers or the limit is advisory. An
authenticated caller is bucketed by its own address, not by the shared key:
one `MCP_API_KEY` across the deployment would otherwise mean one global quota.
CORS is answered by the route *and* by a Netlify header rule for
`/api/mcp` (the generic `/api/*` rule does not admit `Mcp-Session-Id` /
`MCP-Protocol-Version` / `X-Api-Key`, which would fail every browser preflight).
`node scripts/mcp-check.mjs [baseUrl] [query]` is the real-client check to re-run
for any change here; `tests/mcp/` covers the projection, the mapping, auth and
the route/server envelopes in Node.

**Verifying the auth path needs a second checkout, not a second port.** Next 16
refuses two dev servers in one directory (`.next/dev/lock`), so copy the repo to
(e.g.) `/tmp/emporika-mcp` excluding `node_modules`/`.next`/`data`, then
`cp -al node_modules` (a *symlink* makes Turbopack panic: "Symlink node_modules
is invalid, it points out of the filesystem root") and copy
`data/target-precomputed.json`, whose absence breaks every route via
`lib/target-precomputed.ts`. Start it with `MCP_API_KEY=… npx next dev --port 3001`.

## Conventions

- **TypeScript strict mode** is on; avoid `any` in new code.
- **Deterministic ranking**: the LLM never determines final rank — `search/ranker.ts` is the single source of truth. Do not make ranking depend on LLM output or randomness.
- **Progressive enhancement**: WebLLM is optional. Everything must work via `search/planner.ts` (deterministic fallback). **Never start the model download from a page load** — it is ~0.9 GB (measured 934.2 MB) and a 1.7B-parameter model in a Safari web process is what iOS reported as "A problem repeatedly occurred"; the download belongs to an explicit tap (`localAIPolicy` in `lib/webllm/capability.ts`).
- **Unsupported filters are reported, never faked**: adapters set `metadata.unsupportedFilters` rather than pretending a filter was applied (`search/providers/capabilities.ts`).
- **Server-only credentials**: retailer API keys, tokens, and provider URLs are read server-side only and must never reach the browser bundle or client components.
- **Git**: Conventional Commits (`type(scope): subject`, e.g. `feat(search):`, `fix(ebay):`), matching the repo history. Two remotes exist: `origin` (GitHub) and `rad` (Radicle). **Push only to `origin`** — Radicle is intentionally not used.

## Testing expectations

- Tests live in `tests/search/` and run in a Node environment (`vitest.config.ts`).
- Tests must not require WebGPU, browser model downloads, live retailer APIs, or Shopify MCP access.
- Any change to `search/` behavior (schemas, ranking, filtering, entity resolution, provider selection) should come with or update a test in `tests/search/`.
- `npm test` must pass before considering work done.

## Environment and secrets

- Never commit `.env*` files (already git-ignored) or any secret value. `*.pem` is ignored but **`WM_IO_my_rsa_key_pair` at the repo root is tracked** — an encrypted RSA private key. Do not add to it or copy it anywhere; treat it as sensitive.
- Never invent environment variables. The complete set read by code (as of 2026-08-20) is:

| Variable | Used for | Notes |
|----------|----------|-------|
| `WALMART_CONSUMER_ID` | Walmart API | required for Walmart search |
| `WALMART_PRIVATE_KEY_BASE64` | Walmart API signing | required for Walmart search |
| `WALMART_KEY_VERSION` | Walmart API signing | required (usually `"1"`) |
| `BESTBUY_API_KEY` | Best Buy API | required for Best Buy search |
| `TARGET_STORE_ID` | Target store context | Target search |
| `TARGET_ZIP` | Target zip context | Target search |
| `EBAY_CLIENT_ID` | eBay OAuth | required for eBay search |
| `EBAY_CLIENT_SECRET` | eBay OAuth | required for eBay search |
| `EBAY_SANDBOX` | eBay sandbox mode | optional; set `true` for sandbox keys |
| `ETSY_API_KEY` | Etsy Open API v3 auth | required for Etsy search; value is `keystring:shared_secret` (`ETSY_KEYSTRING` + `ETSY_SHARED_SECRET` also accepted) |
| `AMAZON_ACCESS_KEY` / `AMAZON_SECRET_KEY` / `AMAZON_PARTNER_TAG` | Amazon Product Advertising API 5.0 (SigV4) | all three required for Amazon search; needs an approved Associates account with PA-API access |
| `AMAZON_HOST` / `AMAZON_REGION` / `AMAZON_MARKETPLACE` | Amazon marketplace overrides | optional; default `webservices.amazon.com` / `us-east-1` / `www.amazon.com` |
| `LOWES_PARTNER_ID` | Lowe's Product Catalog API | required for Lowe's search; sent as `X-Partner-Id` (the `client_id` Lowe's assigns on approval) |
| `LOWES_ACCESS_TOKEN` | Lowe's Product Catalog API | required for Lowe's search; sent as `Authorization: Bearer`. Lowe's issues this JWT itself — a self-made JWT is rejected with `No mandatory 'iss' in claims` |
| `LOWES_API_BASE` / `LOWES_STORE_NUMBER` / `LOWES_ZIP` | Lowe's gateway/store context | optional; base defaults to `https://apis-b2b.lowes.com/lowesx-marketplace-gateway/api/v1`; without store/zip Lowe's answers national pricing and `unknown` availability |
| `CRON_SECRET` | Cron route auth | `/api/cron/rebuild-covisitation` requires `Authorization: Bearer <CRON_SECRET>` when set |
| `MCP_API_KEY` | `/api/mcp` auth | optional; unset = open endpoint (production logs a one-time warning). Set = every request needs `Authorization: Bearer <key>`, `X-Api-Key`, or `?key=`, compared with `timingSafeEqual` |
| `MCP_RATE_LIMIT_PER_MINUTE` | `/api/mcp` rate limit | optional; default 30 per caller per minute, in-memory per server instance. One MCP search costs a client ~5 requests, so keep it above that |
| `SHOPIFY_CLIENT_ID` / `SHOPIFY_CLIENT_SECRET` | Shopify MCP auth | server-side only |
| `SHOPIFY_BUYER_TOKEN` | Buyer-linked JWT for personalized Shopify catalog + checkout auto-discounts | optional; server-side only; preferred over client credentials when set |
| `SHOPIFY_AGENT_PROFILE` | Shopify agent profile | fetched during MCP negotiation |
| `NEXT_PUBLIC_WEBLLM_ENABLED` | Toggle WebLLM | optional; default enabled unless `"false"`. Enabled only means the opt-in control is offered — the model downloads on a tap, never on load |
| `NEXT_PUBLIC_GIFT_EMBEDDING_MODEL` | Local embedding model for Gift Genie semantic search | optional; one of `arctic-xs` (default, 22.6 MB), `gte-small` (33.1 MB), `minilm-l6` |
| `NEXT_PUBLIC_WEBLLM_DEFAULT_MODEL` | WebLLM model | default `Qwen3-1.7B-q4f16_1-MLC` |
| `NEXT_PUBLIC_WEBLLM_LOW_MEMORY_MODEL` | Low-memory fallback model | default `Qwen3-4B-q4f16_1-MLC` |
| `NEXT_PUBLIC_WEBLLM_ENHANCED_MODEL` | Enhanced model | default `Qwen3-8B-q4f16_1-MLC` |
| `NEXT_PUBLIC_BASE_URL` | Base URL for cron self-calls | optional |
| `VERCEL_URL` | Auto-set by Vercel | used by cron route |
| `SEARCH_MAX_PROVIDER_QUERIES` / `SEARCH_MAX_CONCURRENCY` / `SEARCH_MAX_ENRICHMENT_PRODUCTS` / `SEARCH_TIMEOUT_MS` / `PROVIDER_TOOL_TIMEOUT_MS` / `PLANNER_CLARIFICATION_THRESHOLD` | Search pipeline tuning | optional, with code defaults |
| `EMPORIKA_EVENT_STORE` | Force an event-log driver (`file` / `blobs` / `memory`) | optional; default auto-detects (Blobs on Netlify, else writable `data/events`, else memory with a warning) |
| `EMPORIKA_EVENT_DIR` | Override the JSONL event-log directory | optional; default `<repo>/data/events` |
| `EMPORIKA_STATE_DRIVER` | Force a derived-state driver (`blobs` / `file` / `memory`) | optional; default auto-detects (Blobs on Netlify, memory under test, else `file`) |
| `EMPORIKA_STATE_DIR` | Override the derived-state directory | optional; default `<repo>/data/state` |

Defaults for models live in `lib/webllm/types.ts`; search-tuning defaults are read in `search/` (see `search/orchestrator.ts`).

## Safety constraints

- Do not invent APIs, files, test results, environment variables, or deployment behavior.
- Do not modify generated files (`.next/`, `public/sw.js`, PWA icons) unless explicitly asked.
- Do not access production systems or perform destructive operations (deploys, data deletion, history rewrites) without explicit user approval.
- Do not report tests as passing unless they were actually run.
- Do not touch or commit secrets; never copy values out of `.env*` files.

## Tool usage policy

- Read local code (`search/`, `lib/`, `app/api/`) before consulting external documentation.
- Use external docs (Context7 etc.) only for unfamiliar third-party APIs (e.g. `@mlc-ai/web-llm`, `@ducanh2912/next-pwa`).
- Browser/E2E tooling is only relevant for user-facing UI changes; there are no E2E tests configured.
- No repository issue/CI tools exist to consult.

## Known Unknowns

- **Primary hosting target is ambiguous**: `DEPLOYMENT.md` and `netlify.toml` document Netlify, but `vercel.json` defines a Vercel Cron (`/api/cron/rebuild-covisitation` hourly) — production may be Vercel, Netlify, or both. Confirm before changing deployment config.
- `.env.example` was read successfully this session and now documents the Lowe's variables; its coverage of the table above is otherwise unverified.
- **Lowe's response body is unpublished**: the partner docs show only placeholder samples, so `lib/lowes.ts` reads payloads through an alias-tolerant reader (`readSearchPage` / `readItem`) over documented field names plus the snake_case vocabulary of Lowe's SFTP feeds. Verified live: DNS/TLS/`GET /search/items` and the 401 error envelope. NOT verified: any successful response shape, whether `maxResults`/`storeNumber`/`zipCode` are honoured, the `https://mobileimages.lowes.com` image base, and the `https://www.lowes.com/pd/{omniItemId}` PDP fallback (`www.lowes.com` answers 403 to non-browser clients). Re-check all five when partner credentials arrive; `readSearchPage` logs an "unrecognised search envelope" warning rather than inventing items.
- The purpose and provenance of the tracked `WM_IO_my_rsa_key_pair` file are unknown; it appears to be an encrypted RSA private key and needs a human decision (rotate + remove from history, or delete).
- No CI is configured; nothing currently gates `npm test`, `npx tsc --noEmit`, or lint on push.
- Personalisation state (co-visitation snapshot, bandit arms, pinned row decisions) is durable in `data/state/emporika-recommendations.json` on a writable local filesystem, and in Netlify Blobs when `NETLIFY_BLOBS_CONTEXT` exists. On a host with an ephemeral or read-only filesystem (Vercel functions) it silently degrades to the **memory** driver, where a cron rebuild and the serving route only agree inside one process — set `EMPORIKA_STATE_DRIVER`/`EMPORIKA_STATE_DIR` (or use Netlify Blobs) before relying on learning there. Verified: a learned arm and a rebuilt co-visitation snapshot both survived a `next dev` restart locally.
- Local Node version observed: v26.0.0; Netlify builds pin Node 20 (`netlify.toml`). The minimum supported local Node version is not documented.
- **iPhone Safari crash (2026-12-09)**: https://emporika.netlify.app/ showed "A problem repeatedly occurred" on the user's iPhone. Measured on the deployed build (Chromium, iPhone 14 emulation, real network): the home page started the WebLLM worker ~1 s after paint and wrote **934.2 MB** of model shards into Cache Storage (`webllm/model`, 32 entries) plus 5.3 MB `webllm/wasm`, with no user action. Fixed by `lib/webllm/capability.ts` + `components/LocalAIButton.tsx`: after the fix a page load issues zero model requests (phone and desktop verified against the local dev server) and the download starts only on an explicit tap. NOT verified on a physical iPhone — the WebLLM auto-download is the leading cause, not a proven one, and re-verification needs a deploy plus a real device load. Secondary risk if it recurs: the home page renders ~220 remote images / 4,489 DOM nodes.
