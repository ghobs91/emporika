# Emporika — Product Roadmap

> Living document, refreshed daily by an automated analysis run.
> Last updated: 2026-12-08 · Run 2 · basis: a9a6e0d (main)

## What this is

Emporika is a federated shopping search engine: the browser optionally plans a
query with browser-local WebLLM, the server validates that plan, fans out to
retailer APIs it is allowed to call, normalizes and entity-resolves the results,
then filters and ranks deterministically. The product promise is honest
comparison — every offer carries the retailer that supplied it, unsupported
filters are reported rather than faked, and an unreachable retailer is shown as
unreachable instead of as "no matches".

This roadmap is the output of a read-only pass over the repository at HEAD
(`a9a6e0d`, `main`; 73 test files). It lists what the code actually does today,
the tensions that pass of the code exposed, and a set of changes that each fit
in one pull request by a coding agent. Items are grounded in paths and commits
in this repository; nothing below assumes a feature that is not present in the
tree.

## Where it stands today

- **One deterministic pipeline, two delivery modes.** `search/orchestrator.ts`
  validates/derives a plan, selects providers, fans out with a concurrency cap,
  then `search/normalize.ts` → `search/entity-resolution.ts` → `search/filter.ts`
  → `search/ranker.ts`. `executeSearch` returns a batch; `executeSearchStream`
  emits per-provider and partial events over SSE (`?stream=1`,
  `app/api/search/route.ts`). Ranking is pure code (`search/ranker.ts:1-5`); the
  LLM never sets final rank.
- **Nine retailer ids, eight enabled, one deliberate exception.**
  `types/unified.ts` declares `walmart | bestbuy | target | ebay | costco |
  shopify | etsy | amazon | backmarket` (plus `slickdeals` as non-searchable).
  Target is disabled with a dated, final rationale in
  `search/providers/availability.ts:55-66`; Amazon and Etsy landed in `2a87e16`
  and are server-side and keyed (`lib/amazon.ts` SigV4, `lib/etsy.ts`
  `x-api-key`). Capabilities are exhaustive in
  `search/providers/capabilities.ts`.
- **Personalisation is now a full subsystem, not a stub.** Browser events
  (`lib/events/client.ts`) → append-only day-keyed log (`lib/events/store.ts`) →
  hourly co-visitation rebuild (`app/api/cron/rebuild-covisitation/route.ts`,
  scheduled in `vercel.json`) → item-item snapshot, Thompson-sampling bandit
  with per-session/day pinned row leads (`search/recommendations/`), and
  on-device gift learning (`lib/learning.ts`, `lib/gift/ledger.ts`,
  `lib/gift/explore.ts`). The home route composes rows from Walmart, Shopify,
  Best Buy recommendations, co-visitation and the bandit under a 5s
  personalisation budget (`app/api/trending/route.ts:46`).
- **Home-row quality got a deterministic vocabulary.** `search/product-type.ts`
  (ordered keyword taxonomy), `search/department.ts` (department by kind, not
  use case), `search/diversity.ts` (soft per-type cap with balanced fill) and
  `search/shopify-head.ts` (drop a drifting query rather than fill a row with
  it) are all pure and unit-tested. They are wired into `/api/trending`, not
  into search results.
- **The state layer was hardened after a live 502.** `lib/snapshot-store.ts`
  has three drivers (Netlify Blobs, file, memory), a 2s per-operation timeout
  (`:50`, applied at `:221,238`) and slow-op logging; `lib/deadline.ts` races
  optional store work against the request's remaining budget. Commits
  `e1f5236`, `ac4d6d5`, `531469a`, `a9a6e0d` (2026-12-07) are this work.
- **Breadth beyond search.** `/deals` (merchant markdowns + Slickdeals, 30-day
  snapshots), `/explore`, `/popular`, `/gift` (Gift Genie, local-first),
  Trending, PWA install/offline, and a Shopify UCP cart/checkout flow
  (`lib/ucp/`, `hooks/useMerchantCheckout.ts`).
- **Quality gates are convention, not enforcement.** 73 test files exist;
  `AGENTS.md:46` still records "1,016 tests, 72 files" and `README.md:221`
  claims "107 tests across 13 test files". `npx tsc --noEmit` passes by
  reputation; `npm run lint` is documented as exiting 1 with 231 pre-existing
  errors. `.github/workflows/` contains only the scheduled Target catalog and
  trends jobs — there is no CI on push or pull request.
- **Recent history is personalisation, then robustness.** `2484e09`
  co-visitation + bandit, `e1e0ca4` department/product-type rows, `5532e50` and
  `65c4a30` on-device learning, `133ce7f` real-browser gift probes, then the
  four state-store/trending fixes above.

## Gaps and tensions

1. **One search runs twice, through two pipelines, and the better one leaves a
   built feature switched off.** `components/EmporikaApp.tsx:150-201` fires
   `aiSearch()` whenever AI mode is on, then *always* fetches GET
   `/api/search?numItems=120` and keeps the result in `products`; the GET route
   (`app/api/search/route.ts:150-404`, 444 lines) is a second fan-out with eight
   inline fetchers, no planner, no entity resolution, no ranker and no cache.
   Separately, the real pipeline's retailer-coverage pass is dead in production:
   `search/orchestrator.ts:506` passes `preferences?.providerCoverage ?? 0`, and
   0 means "return the window untouched"; only `search/gift/orchestrator.ts:46`
   ever sets it.
2. **Retailer metadata, scoring and docs still assume six providers.**
   `components/ProductResultCard.tsx:29-46` hardcodes label and badge-colour
   maps for six retailers, so Etsy, Amazon and Back Market render as raw ids;
   `components/RetailerToggle.tsx:12-21` keeps a third list; `lib/retailer.ts`
   has all ten ids but its docstring still says "the six supported retailers";
   `search/ranker.ts:418,423` scores coverage against a literal `6` while eight
   are enabled; `README.md:97-110`'s provider table omits Etsy and Amazon
   entirely, and `README.md:93` says the availability registry "is currently
   empty" while Target sits in it.
3. **The public surface is unmetered and the home fan-out is uncached.**
   Nothing in `app/`, `lib/` or `search/` throttles callers; `netlify.toml`
   advertises `Access-Control-Allow-Origin: *` on `/api/*`. `/api/trending`
   (543 lines) has no cache at all (no `cache`/`revalidate`/`s-maxage` in the
   file) and every home page load issues five Walmart queries, five Shopify
   Global Catalog queries and the Best Buy recommendation feeds, all serialized
   behind retailer rate limits. Amazon allows one request per second per
   account; Best Buy's pool is stringently limited (`lib/bestbuy.ts:21`).
4. **Learning trusts the client.** `app/api/events/route.ts:53` folds
   `recordBanditOutcomes(result.fresh)` straight from the request body.
   `outcomeFromEvents` (`search/recommendations/bandit-service.ts:162-176`) adds
   whatever `armId` and `count` arrived (count may be 1–100,
   `types/events.ts:68`; batches up to 100 events, `:74`), with no origin check
   and no comparison against the decision the server actually pinned in
   `search/recommendations/store.ts:loadDecision`. Forged clicks move the
   posteriors that pick home-row leads.
5. **Identity resolution has capability the eBay adapter does not feed.**
   `search/entity-resolution.ts` merges on exact `gtin`/`upc`/`ean`/`mpn` at
   high confidence, `types/ebay.ts:93,100` declares `gtin` and `epid`, and
   `search/providers/capabilities.ts:88` says eBay `supportsGTINLookup: true` —
   but the eBay adapter (`search/providers/adapter.ts:445-540`) never sets
   `canonicalProductHints`, so every eBay offer is title-matched.
6. **Personalisation state grows without a retention rule.** The event log is
   append-only (`lib/events/store.ts:51` `data/events`, day-keyed JSONL) and
   `readAll` (`:228`) reads every file; the hourly rebuild then filters to 30
   days in memory (`rebuild-covisitation/route.ts:32-40`). Nothing deletes an
   old day file or Blobs key, so rebuild cost grows monotonically with traffic.

## Proposed improvements

| ID | Proposal | Why | Size | Confidence | Status |
|----|----------|-----|------|------------|--------|
| R1 | One search per query — stop the AI-mode double fetch | Every AI search runs two full provider fan-outs; the second set is normally discarded | S | high | proposed |
| R2 | Retire the legacy GET search pipeline | Removes a duplicate, uncapped fan-out and the second result shape | M | high | proposed |
| R3 | Single provider display registry | Etsy/Amazon/Back Market render as raw ids; adding a retailer touches four files | S | high | proposed |
| R4 | Make coverage scoring provider-count aware | Hardcoded `/6` caps coverage and prints a false count | S | high | proposed |
| R14 | Turn retailer coverage on for the main search | The promotion pass is built, tested and never enabled outside gift mode | S | high | proposed |
| R9 | Add a CI gate | Tests, types and lint are enforced only by habit today | S | high | proposed |
| R7 | Feed eBay GTIN/EPID into entity resolution | High-confidence matching exists but eBay never supplies identifiers | S | high | proposed |
| R6 | Put a trust boundary on event ingest | Forged clicks can move bandit arms and rewrite home rows | M | high | proposed |
| R5 | Rate limit and budget-guard the public API | Anonymous callers can burn metered provider quota; CORS is `*` | M | medium | proposed |
| R13 | Share hot payloads across function instances | Search, deals, popular and home rows all re-spend quota per cold instance | M | medium | proposed |
| R10 | Docs truth pass, incl. two new integration notes | README/DEPLOYMENT/manifest contradict the tree | M | high | proposed |
| R8 | Measure the WebLLM planner instead of asserting it | Docs say mock; code auto-enables a real 1.7B model with no eval | M | medium | proposed |
| R11 | In-app onboarding for browser-collected retailers | Costco/Back Market need a side-loaded extension with no in-app path | M | medium | proposed |
| R12 | Split the 1,324-line provider adapter module | Every provider change edits one 52 KB file | L | high | proposed |

### R1 — One search per query (Size S · confidence high · status proposed)

**Problem.** `components/EmporikaApp.tsx` (`runSearch`, lines 150-201) starts an
intelligent POST whenever AI mode is enabled (`:167`), then unconditionally
fetches `/api/search?numItems=120&sources=…` (`:188`) and stores the result in
`products`. The AI response is rendered from a separate state, so the classic
fetch is normally thrown away — after paying for it a second time in provider
latency and metered quota.

**Proposal.** Make the two paths exclusive: if AI mode is on, run the POST and
use the GET only as an explicit fallback after a failed or empty AI response.
Extract the decision into a pure helper (`shouldRunClassicSearch`) so it can be
tested without a browser.

**Touch points.**
- `components/EmporikaApp.tsx` — `runSearch`, AI/classic render branch
- `hooks/useIntelligentSearch.ts` — surface failure/empty state to the caller
- `tests/` — new unit test for the branch decision

**Acceptance.**
- In AI mode, DevTools shows exactly one `/api/search` request per submitted query.
- Classic mode (AI off) is unchanged.
- AI failure or an empty result set still produces classic results, with one extra round trip at most.
- A unit test covers enabled/disabled/empty/failed cases.

**Risk.** The fallback starts later on failure; trigger it on error/empty rather
than after a timeout so the added latency is one request, not one timeout.

### R2 — Retire the legacy GET search pipeline (Size M · confidence high · status proposed)

**Problem.** `app/api/search/route.ts:150` GET builds `Promise.allSettled` calls
to eight adapters with `itemsPerSource = max(20, ceil(numItems/sources))`
(`:166`), then normalizes inline with `normalizeWalmartProduct`,
`normalizeBestBuyProduct`, `normalizeEbayProduct`, `normalizeCostcoProduct`,
`normalizeEtsyProduct`, `normalizeAmazonProduct` and
`convertShopifyToUnified`. It bypasses `search/orchestrator.ts`: no plan, no
entity resolution, no ranker, no concurrency limit, no cache. The same query
therefore produces different ordering, duplicates across retailers and
different filter semantics depending on which mode drew the screen.

**Proposal.** Keep the GET endpoint as a thin compatibility shell over the real
pipeline: build a deterministic `SearchPlan` (reuse `createFallbackPlan`), call
`executeSearch` with the requested sort, and project ranked results into the
legacy envelope. Delete the per-provider fetchers and inline normalize calls.

**Touch points.**
- `app/api/search/route.ts` — GET handler, `parseSources`, per-provider blocks
- `search/orchestrator.ts` — result limit/sort inputs if not already exposed
- `search/planner.ts` — reuse `createFallbackPlan`
- `tests/search/` — sort mapping and envelope-shape tests

**Acceptance.**
- GET and POST return the same ranked products, in the same order, for the same query/sources/sort.
- No adapter is called outside `search/providers/adapter.ts` in the route.
- The route loses its normalize imports and eight per-provider branches.
- `items`, `totalResults` and `sources` remain present for existing callers.

**Risk.** GET is documented as backward compatible; preserve the envelope and
change only ordering/dedup, or version the response if an external consumer
depends on the raw shape.

### R3 — Single provider display registry (Size S · confidence high · status proposed)

**Problem.** `components/ProductResultCard.tsx:29-46` carries `sourceLabel` and
`sourceColor` maps for `walmart | bestbuy | target | ebay | costco | shopify`.
`lib/retailer.ts` already owns labels and favicons for all ten ids, and
`components/RetailerToggle.tsx:12-21` carries a third list. A ranked card from
Etsy, Amazon or Back Market therefore prints the raw provider id and a neutral
grey chip, which reads as a bug to a shopper.

**Proposal.** Make `lib/retailer.ts` the one display registry: label, favicon,
badge classes (static Tailwind strings) and a `providerIds` list typed against
`RetailerSource`. Consume it from `ProductResultCard`, `RetailerToggle` and
`ProviderStatusBar`; delete the local maps and fix the file's "six supported
retailers" docstring.

**Touch points.**
- `lib/retailer.ts`
- `components/ProductResultCard.tsx`
- `components/RetailerToggle.tsx`
- `components/ProviderStatusBar.tsx` (already uses `getRetailerInfo`; keep it)
- `tests/lib/` — registry completeness test

**Acceptance.**
- Every id in `types/unified.ts` has a label and badge style; a test fails if one is added without them.
- Etsy, Amazon and Back Market cards show names, not ids.
- No duplicated retailer label map remains in `components/`.

**Risk.** Dynamic Tailwind class construction is purged at build time; keep the
class strings literal in the record.

### R4 — Make coverage scoring provider-count aware (Size S · confidence high · status proposed)

**Problem.** `search/ranker.ts:418` computes
`Math.min(1, product.sourceProviders.length / 6)` and `:423` emits
`Found at N of 6 sources`, written when six retailers existed. Eight are
enabled today and the count varies per query because `?sources=` narrows the
set, so the score saturates early and the explanation is factually wrong.

**Proposal.** Pass the number of providers that were actually eligible for this
search into `rankProducts`, use it as the denominator, and emit the real count
in the reason string. Keep the 0.02 bonus weight unchanged. `eligibleProviders`
is already in scope at `search/orchestrator.ts:500`.

**Touch points.**
- `search/ranker.ts` — `scoreProduct`, `rankProducts` signature
- `search/orchestrator.ts` — pass `eligibleProviders.length`
- `tests/search/ranker.test.ts`

**Acceptance.**
- Reason text reads "Found at 3 of 8 sources" for an eight-eligible search.
- Deterministic output for a fixed input; a new test covers ≥7 providers.
- No change to ranking order beyond the intended small bonus shift.

**Risk.** Slightly different scores reorder near-ties; the bonus is 0.02, so the
effect is bounded and tie-breakers stay stable.

### R14 — Turn retailer coverage on for the main search (Size S · confidence high · status proposed)

**Problem.** `search/orchestrator.ts:506` calls
`ensureProviderCoverage(ordered, maxResults, preferences?.providerCoverage ?? 0)`.
Zero makes the function return the window untouched — the first case in
`tests/search/provider-coverage.test.ts:20` asserts exactly that. The only code
that ever sets a quota is `search/gift/orchestrator.ts:46` (`providerCoverage:
2`). The function's own comment records the failure it was built for: for
"gaming headset microphone" Best Buy had 27 ranked products and none reached
the first 48. So a measured, tested fix exists and never runs for a normal
search, while `search/schemas.ts:116` already accepts 0–10 from callers.

**Proposal.** Give the main plan a default coverage quota (2–3 per retailer)
from the fallback planner/orchestrator, allow a request to override it, and keep
`0` as an explicit opt-out. Add an orchestrator-level test that a
single-retailer-dominated ranked list still surfaces a second retailer in the
wire window.

**Touch points.**
- `search/orchestrator.ts:506` — default quota
- `search/planner.ts` — fallback plan preferences (or orchestrator default)
- `search/schemas.ts:116` — unchanged validation, documented default
- `tests/search/provider-coverage.test.ts`, `tests/search/planner.test.ts`

**Acceptance.**
- A full window dominated by one retailer contains at least one result from another eligible retailer, by default.
- `providerCoverage: 0` reproduces today's order exactly.
- Scores and tie-breakers are untouched; only the window composition changes.
- Tests cover default, explicit quota and opt-out; a single-retailer search is unchanged.

**Risk.** Promotion can put a slightly dearer item above a cheaper one inside the
window. That is the intended trade, bounded by the quota, but it changes what
shoppers see first — record the applied quota in response metadata so a
surprising row can be explained.

### R9 — Add a CI gate (Size S · confidence high · status proposed)

**Problem.** `.github/workflows/` contains only `update-target-index.yml` and
`update-trends.yml`, both scheduled data jobs; there is no workflow on push or
pull request. `npm test`, `npx tsc --noEmit` and the lint delta are enforced by
whoever remembers, `AGENTS.md:46` records a test count that is already stale
(1,016 tests / 72 files against 73 test files on disk), and the repo carries 231
pre-existing lint errors that nobody can distinguish from new ones.

**Proposal.** Add a `ci.yml` on push and pull request: `npm ci`,
`npx tsc --noEmit`, `npm test`, and ESLint compared against a committed baseline
so only new errors fail. Use Node 22 for the job (tests use modern APIs); leave
the Netlify build pinned at 20.

**Touch points.**
- `.github/workflows/ci.yml`
- `scripts/lint-baseline.json` (or an ESLint formatter that emits counts)
- `AGENTS.md` — replace "no CI" with the gate description

**Acceptance.**
- A PR that breaks a test or adds a lint error fails; an untouched PR passes.
- Runtime stays within a few minutes with the npm cache enabled.
- The check names appear on the PR.

**Risk.** The suite and a full typecheck can be slow cold; cache `~/.npm` and
Next's cache, and do not run `next build` in the gate.

### R7 — Feed eBay GTIN/EPID into entity resolution (Size S · confidence high · status proposed)

**Problem.** `search/entity-resolution.ts` merges offers on exact `gtin`, `upc`,
`ean` and brand-scoped `mpn` at high confidence. Walmart, Best Buy, Shopify and
Amazon adapters populate `canonicalProductHints`
(`search/providers/adapter.ts:126,218,697,1088`), but the eBay adapter does not,
even though `types/ebay.ts:93,100` types `gtin` and `epid` and
`capabilities.ts:88` advertises `supportsGTINLookup: true`. Every eBay offer is
therefore title-matched, which both misses true matches and risks the 0.75
threshold merging neighbours.

**Proposal.** Map `item.gtin`/`item.epid` into `canonicalProductHints.gtin`
(and `ean` where appropriate), and pass a plan-carried GTIN as the `gtin`
parameter `lib/ebay.ts` already supports. Add a fixture where an eBay listing
and a Best Buy listing share a UPC.

**Touch points.**
- `search/providers/adapter.ts` — eBay adapter (445-540)
- `lib/ebay.ts` — request params (already support `gtin`, `epid`)
- `types/ebay.ts`
- `tests/search/entity-resolution.test.ts`, `tests/search/ebay-provider.test.ts`

**Acceptance.**
- Two offers with the same GTIN from eBay and another retailer merge at `high` confidence with method `gtin`.
- A GTIN-scoped plan sends the `gtin` parameter instead of a keyword query.
- Existing eBay adapter tests still pass.

**Risk.** A GTIN can identify a parent product across variants; rely on the
existing model/generation vetoes and keep title matching as the fallback.

### R6 — Put a trust boundary on event ingest (Size M · confidence high · status proposed)

**Problem.** `app/api/events/route.ts:53` validates a batch of up to 100 events
and immediately calls `recordBanditOutcomes` on the fresh ones.
`outcomeFromEvents` trusts whatever `armId` and `count` the client sent
(`count` up to 100 per event, `types/events.ts:68`), and there is no origin
check, no page-minted token and no per-session cap. The bandit *does* persist
the arm it pinned per session/row/day (`loadDecision` in
`search/recommendations/store.ts`), but the ingest path never consults it.
Anyone can POST impressions and clicks for arbitrary arms, skewing the
posteriors that choose the lead source for home rows and inflating the
co-visitation snapshot.

**Proposal.** Keep the log accepting everything (analytics must not break the
page), but separate "logged" from "learned": count a click toward an arm only
when `loadDecision` confirms this server pinned that arm for that session and
row today, and clamp `count` to 1 for learning. Add a same-origin check and a
per-session hourly cap; reject unknown arms from the learning path while still
storing the events.

**Touch points.**
- `app/api/events/route.ts`
- `search/recommendations/bandit-service.ts` — verify arm against the pinned decision
- `types/events.ts` — optional minted token field
- `lib/events/client.ts` — send the token
- `tests/search/bandit.test.ts`, `tests/lib/events-store.test.ts`

**Acceptance.**
- A forged batch with an unknown or never-pinned arm records zero arm outcomes and logs a warning.
- An event with `count: 100` contributes at most 1 to an arm's learning count.
- Legitimate batches still return `accepted > 0` and never 5xx.
- Tests cover a forged arm, a replayed event id and an over-cap session.

**Risk.** Strict verification drops real clicks after a deploy that resets
pinned decisions; fail open for logging, fail closed only for learning.

### R5 — Rate limit and budget-guard the public API (Size M · confidence medium · status proposed)

**Problem.** Nothing in `app/`, `lib/` or `search/` throttles callers (only
provider-side retry exists, e.g. `lib/shopify.ts:180`), while `netlify.toml`
advertises `Access-Control-Allow-Origin: *` on `/api/*`. Each `/api/search`,
`/api/explore`, `/api/gift/ideas`, `/api/trending` or `/api/deals` request
spends metered quota: Amazon allows about one request per second per account and
ten items per call, Best Buy throttles per second, and Costco cookies are a
single shared session. A crawler or a looping client degrades the product for
everyone and can exhaust an account's daily budget.

**Proposal.** Add a small shared limiter (token bucket per client key, on the
existing state-store pattern: Blobs when present, memory otherwise) and apply it
to the expensive routes with a `429` and `Retry-After`. Add a provider guard
that refuses to fan out more Amazon queries than the plan allows, and skip the
limiter for cache hits.

**Touch points.**
- new `lib/rate-limit.ts` on top of `lib/snapshot-store.ts` driver pattern
- `app/api/search/route.ts`, `app/api/explore/route.ts`, `app/api/gift/ideas/route.ts`, `app/api/deals/route.ts`, `app/api/trending/route.ts`
- `netlify.toml` — narrow CORS to the app origins
- `tests/lib/` — limiter tests with a fake clock

**Acceptance.**
- N+1 requests in a window return 429 with `Retry-After`; a cache hit is never limited.
- Limits are per client key and configurable by env with a documented default.
- CORS no longer allows arbitrary origins on state-changing routes.
- Unit tests cover bucket refill, eviction and store-unavailable fallback.

**Risk.** Serverless client-key attribution (NAT, shared IPs) is blunt; choose
generous defaults and never key on a client-supplied session id.

### R13 — Share hot payloads across function instances (Size M · confidence medium · status proposed)

**Problem.** `ResultCache` is process memory (`search/cache.ts:107`, 200 entries,
5-minute TTL), `/api/deals` and `/api/popular` each hold a module-level `let
cache` (`app/api/deals/route.ts:101`, `app/api/popular/route.ts:34`), and
`/api/trending` has no cache at all while issuing eleven retailer requests per
load. On a serverless host each instance warms its own copy, so identical
searches, deal builds and home loads re-spend provider quota on every cold
instance — the same quota R5 is trying to protect.

**Proposal.** Add a cache driver over the existing state-store seam
(`lib/snapshot-store.ts` pattern, with `lib/deadline.ts` bounding reads), with an
explicit key namespace and TTL. Use it for: normalized home-row provider pools
(keyed by query/category, short TTL, composition and personalisation still per
request), search responses, and the deals/popular payloads. Store normalized
products only — never raw provider responses, credentials or prompt text — and
fall back to the in-process cache on a miss or timeout. Split the home-pool part
into its own PR if the diff outgrows one review.

**Touch points.**
- new `lib/cache-store.ts` (or extend `search/cache.ts`)
- `app/api/trending/route.ts` — cache the Walmart/Shopify/Best Buy pools
- `search/orchestrator.ts` — read-through search cache
- `app/api/deals/route.ts`, `app/api/popular/route.ts`
- `tests/search/cache.test.ts`, `tests/lib/`

**Acceptance.**
- Two simulated instances share a cached payload; logs show a cross-instance hit.
- A second anonymous home load inside the TTL issues zero retailer fetches and reports `Server-Timing: cache`.
- TTL expiry is honoured; nothing past TTL is served; failures are never cached.
- No credential, raw provider payload or prompt text is written to the store.

**Risk.** Blob latency can exceed the in-memory lookup; bound the read and treat
a miss as normal. Stale prices are a trust bug — keep product TTLs short (≤10
minutes) and never cache a provider error as an empty result.

### R10 — Docs truth pass, including two new integration notes (Size M · confidence high · status proposed)

**Problem.** `README.md:221` says "107 tests across 13 test files" (73 test
files exist; `AGENTS.md:46` says 1,016 tests / 72 files); the provider table at
`README.md:97-110` omits Etsy and Amazon and predates deals, explore, gift and
popular; `README.md:93` says the availability registry "is currently empty"
while `search/providers/availability.ts` disables Target; `DEPLOYMENT.md`
documents neither `ETSY_API_KEY`/`AMAZON_*` nor the Blobs/state configuration;
`public/manifest.json:9` still says "Walmart, Best Buy, Target, and eBay"; and
`AMAZON_INTEGRATION.md`/`ETSY_INTEGRATION.md` do not exist although
`COSTCO_`, `EBAY_` and `SHOPIFY_INTEGRATION.md` do.

**Proposal.** One docs-only PR: regenerate the provider table from
`search/providers/capabilities.ts`, replace hardcoded counts with a pointer to
`npm test`, add the missing routes and directories, extend `DEPLOYMENT.md` with
the new credentials and state variables, fix the manifest description, and write
the two integration notes in the existing `EBAY_INTEGRATION.md` format (auth,
rate limits, fields returned, known gaps).

**Touch points.**
- `README.md`, `DEPLOYMENT.md`, `public/manifest.json`
- `AMAZON_INTEGRATION.md`, `ETSY_INTEGRATION.md` (new)
- `docs/architecture.md` — API route table and state section
- `AGENTS.md` — commands table and directory map

**Acceptance.**
- No document states a test count or provider list that the tree contradicts.
- Every route under `app/api/` appears in the architecture table.
- The two new integration docs match the clients' actual parameters and caps.
- The availability section names Target and links the reason.

**Risk.** Docs drift again; R9 can host a cheap route/link check, but avoid
change-detector tests that read prose.

### R8 — Measure the WebLLM planner instead of asserting it (Size M · confidence medium · status proposed)

**Problem.** `lib/webllm/client.ts:4` says a mock adapter is always active, but
the constructor instantiates `RealWebLLMAdapter` whenever WebGPU exists and
`NEXT_PUBLIC_WEBLLM_ENABLED !== 'false'` (`:28-34`). WebGPU users may already
download a 1.7B model and plan with it, with no measured comparison against the
deterministic planner and no way to tell from the response which planner ran.
There is no `evals/` directory at all.

**Proposal.** Add `evals/planner/` with ~40 labelled queries (constraints,
criteria weights, query variants) and a runner that reports fallback-vs-real
plan agreement and downstream result overlap. Gate the real adapter behind "eval
parity or better", record the model id in `SearchMetadata`, and correct the
docs to say what is actually enabled.

**Touch points.**
- `evals/planner/` — fixtures + runner
- `lib/webllm/client.ts`, `lib/webllm/real-adapter.ts` — gate flag
- `search/types.ts` — planner model field in metadata
- `components/WebLLMStatus.tsx` — show the active planner
- `README.md`, `AGENTS.md`

**Acceptance.**
- `npx tsx evals/planner/run.ts` prints a score table for both planners and exits non-zero below threshold.
- Real planning is only auto-enabled when the eval passes.
- A response records which planner produced it.

**Risk.** The model download is large and WebGPU availability is uneven; keep
initialisation lazy, user-visible, and never on the critical path.

### R11 — In-app onboarding for browser-collected retailers (Size M · confidence medium · status proposed)

**Problem.** Costco and Back Market are only reachable through the unpacked
extension documented in `extension/README.md` (developer mode, load unpacked),
and the allowed origins are hardcoded to `http://localhost:3000` and
`https://emporika.netlify.app` in `extension/manifest.json:25-26` and
`ALLOWED_WEB_ORIGINS` (`extension/src/background.js:119-121`). In the app the
shopper sees "Costco: not searchable" with no explanation of what to install,
and deploy previews silently fail the handshake.

**Proposal.** Add a "Connect browser retailers" panel (reachable from the
provider status bar and the retailer picker) that explains the model, offers the
extension package, pings the extension for its version and allowed-origin
status, and shows per-retailer readiness. Drive the origin allowlist from an env
value so previews work without editing two files.

**Touch points.**
- `components/ProviderStatusBar.tsx`, `components/RetailerToggle.tsx`
- new `components/BrowserRetailerSetup.tsx`
- `lib/extension-bridge.ts` — readiness/version handshake (`ensureExtensionReady` exists)
- `extension/manifest.json`, `extension/src/background.js`
- `extension/README.md`

**Acceptance.**
- Without the extension, the panel states what is missing and links the install steps.
- With it, Costco/Back Market readiness is shown per retailer and searches include them.
- An unknown origin produces an explicit "extension not connected to this origin" message, not silence.

**Risk.** Chrome Web Store review is out of scope; this ships side-load guidance
only, and the panel must not imply a one-click install that does not exist.

### R12 — Split the 1,324-line provider adapter module (Size L · confidence high · status proposed)

**Problem.** `search/providers/adapter.ts` is 1,324 lines and ~52 KB: eight
adapters, shared money/error helpers, condition mapping and the registry in one
file. Any provider change — the eBay GTIN fix in R7, for instance — lands in a
diff surrounded by unrelated retailers, and reviewers cannot see the blast
radius.

**Proposal.** Move each adapter to `search/providers/adapters/<provider>.ts`
with shared helpers in `search/providers/adapter-support.ts` and the registry
kept in `adapter.ts` (or `providers/registry.ts`). Pure move: no behaviour edits
in the same PR.

**Touch points.**
- `search/providers/adapter.ts` (split)
- new `search/providers/adapters/*.ts`
- importers of `getProvider`/`providerAdapters` (orchestrator, routes, tests)
- `AGENTS.md` directory map

**Acceptance.**
- `adapter.ts` (or the registry module) is under ~200 lines.
- All tests pass with unchanged assertions; no import cycles.
- No adapter's runtime behaviour changes in this PR.

**Risk.** A mechanical move can hide an accidental edit; keep the diff move-only,
run the suite, and land it separately from R7.

## Sequence

**Next 2 weeks** — cheap, visible, low-risk: R1 (stop the double fetch), R3
(provider display), R4 (coverage denominator), R14 (turn coverage promotion on),
R9 (CI gate), R7 (eBay GTIN). Together they remove duplicated provider spend,
fix three user-visible errors, restore a built-and-tested ranking behaviour, and
make regressions visible.

**Next 1-2 months** — structural: R2 (one search pipeline), R6 (event trust
boundary), R5 (rate limits and budget guard), R13 (shared payload cache), R10
(docs truth pass). R5 and R13 reinforce each other; land R13 first if quota
pressure is the trigger.

**Later** — bigger bets that need measurement or distribution: R8 (planner eval
and honest gating), R11 (extension onboarding), R12 (adapter split, ideally
before the next provider is added). Also later, and not yet a proposal: bound
event-log growth (prune day files past the 30-day lookback) once the hourly
rebuild's read time is measurable.

## Explicitly not doing

- **Re-enabling Target or working around PerimeterX.** Every route to price was
  measured and closed; the catalog is parked, not deleted
  (`search/providers/availability.ts:55-66`). Revisit only with licensed data.
- **Server-side scraping or a proxy pool for Costco/Back Market.** The
  user's-browser boundary is the design, not a shortcut (`extension/README.md`).
- **Moving planning to a server-side LLM.** WebLLM is progressive enhancement;
  `search/planner.ts` must always suffice.
- **Letting a model influence final rank.** `search/ranker.ts` stays the single
  deterministic source of truth. `learnedAffinity` reads explicit preferences
  passed with the request, never browser storage inside the ranker.
- **Accounts, a server cart, or a database of shoppers.** The cart is
  client-side; gift profiles never leave the device.
- **Publishing the extension to the Chrome Web Store this cycle** (review and
  listing ownership are unresolved).
- **Wholesale cleanup of the 231 pre-existing lint errors.** Gate new ones (R9),
  do not rewrite the backlog.
- **An ML product-type classifier for rows.** `search/product-type.ts` stays a
  deterministic, ordered keyword table; `other` is a valid answer.
- **Multi-currency and non-US storefronts.** Every provider is configured for
  `US`; Etsy and Amazon are requested in USD deliberately.

## Open questions

- Which host is production — Netlify, Vercel, or both? `netlify.toml` owns the
  app build and CORS; `vercel.json` owns the only two cron entries
  (`refresh-costco`, `rebuild-covisitation`). It decides whether R5/R13 use Blobs
  or another shared store.
- Is `RealWebLLMAdapter` intentionally live for WebGPU browsers, or should it
  stay behind an explicit opt-in until R8 lands?
- Does anything outside this repository call GET `/api/search` (the extension,
  a saved client, docs)? If not, R2 can delete the legacy path outright.
- What should the default `providerCoverage` be — and should it be a shopper
  control ("show more retailers") rather than a hidden default?
- What is the standing of the Amazon Associates account (3 qualifying sales in
  180 days) and eBay's Deals API approval? Both bound how much of the deals feed
  and page depth is real.
- How long should the behavioural event log be retained — 30, 60 or 90 days —
  and is per-day deletion enough, or does co-visitation need a monthly rollup?
- Who owns the extension's distribution and store listing, and is a signed
  self-hosted build acceptable in the meantime?

## Change log

| Date | Run | Change |
|------|-----|--------|
| 2026-12-07 | 1 | initial roadmap |
| 2026-12-08 | 2 | refreshed to `a9a6e0d`; no proposal shipped since Run 1; added R14 (retailer coverage is off for normal searches); widened R13 to the uncached home-row fan-out; recorded event-log retention as a tension |
