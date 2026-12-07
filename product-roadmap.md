# Emporika — Product Roadmap
> Living document, refreshed by an automated analysis run. Last updated: 2026-12-07 · Run 1 · basis: HEAD of main.

## What this is

Emporika is a federated shopping search engine: the browser optionally plans a
query with browser-local WebLLM, the server validates that plan, fans out to
retailer APIs it is allowed to call, normalizes and entity-resolves the results,
then filters and ranks deterministically. The product promise is honest
comparison — every offer carries the retailer that supplied it, unsupported
filters are reported rather than faked, and an unreachable retailer is shown as
unreachable instead of as "no matches".

This roadmap is the output of a read-only pass over the repository at HEAD
(`426e3b3`). It lists what the code actually does today, the tensions that pass
of the code exposed, and a small set of changes that each fit in one pull
request by a coding agent. Items are grounded in paths and commits in this
repository; nothing below assumes a feature that is not present in the tree.

## Where it stands today

- **One deterministic pipeline, two delivery modes.** `search/orchestrator.ts`
  validates/derives a plan, selects providers, fans out with a concurrency cap,
  then `search/normalize.ts` → `search/entity-resolution.ts` → `search/filter.ts`
  → `search/ranker.ts`. `executeSearch` returns a batch; `executeSearchStream`
  emits per-provider and partial events over SSE (`?stream=1`,
  `app/api/search/route.ts`). Ranking is pure code; the LLM never sets final rank.
- **Nine retailer ids, eight currently searchable, plus a deals feed.**
  `types/unified.ts:9-16` declares `walmart | bestbuy | target | ebay | costco |
  shopify | etsy | amazon | backmarket` (plus `slickdeals` as non-searchable);
  Target is the one deliberate exception. Capabilities for each are
  exhaustive in `search/providers/capabilities.ts`. Amazon and Etsy landed in
  `2a87e16`; both are server-side and keyed (`lib/amazon.ts` SigV4,
  `lib/etsy.ts` `x-api-key`).
- **Deliberate capability limits are documented in code.** Target is off in
  `search/providers/availability.ts` (price only exists behind PerimeterX HTTP
  435) with its catalog pipeline parked, not deleted. Costco and Back Market are
  collected by the user's own browser through `extension/`, then posted to
  `/api/search` and passed through the same pipeline.
- **Breadth beyond search.** `/deals` (explicit merchant markdowns +
  Slickdeals editorial, with 30-day snapshots in `lib/deal-snapshots.ts`),
  `/explore`, `/popular`, `/gift` (Gift Genie, local-first — `docs/gift-genie.md`),
  Trending, PWA install/offline, and a Shopify UCP cart/checkout flow
  (`lib/ucp/`, `hooks/useMerchantCheckout.ts`).
- **Personalisation is real, and server-side.** Behavioural events
  (`app/api/events/route.ts`, `lib/events/`) feed a co-visitation model and a
  Thompson-sampling bandit that picks the lead source per home row
  (`search/recommendations/`), rebuilt hourly by
  `app/api/cron/rebuild-covisitation/route.ts`. State uses Netlify Blobs, a
  file, or memory (`EMPORIKA_STATE_DRIVER`).
- **Quality gates are convention, not enforcement.** 1,016 tests across 72 files
  pass (`AGENTS.md`, 2026-12-06) and `tsc --noEmit` passes; `npm run lint` exits
  1 with 231 pre-existing errors. `.github/workflows/` contains only the
  scheduled Target catalog and trends jobs — there is no CI on push or PR.
- **Recent history is breadth-first.** `855c491` gift lists/guides, `6a35378`
  deal snapshots and Slickdeals, `099d685` popular rail, `2a87e16` Amazon+Etsy,
  `1ca6587` pinned navbar/category rail, then two fixes bounding the deals route
  to the platform function budget (`1f1e59d`, `426e3b3`).

## Gaps and tensions

1. **Two search pipelines run at once.** `components/EmporikaApp.tsx` fires
   `aiSearch()` (POST `/api/search`) whenever AI mode is on, then *always* fetches
   GET `/api/search?numItems=120` for the same query; the classic set is only
   rendered when the AI response is empty. The GET route is a second
   implementation of fan-out (`app/api/search/route.ts`, 444 lines) with no
   planner, no entity resolution, no ranker and no concurrency cap, returning a
   different result shape (`UnifiedProduct`) rendered by a different card.
2. **Provider metadata is still shaped for the pre-Etsy/Amazon world.**
   `components/ProductResultCard.tsx` hardcodes label and badge-colour maps for
   six retailers, so Etsy, Amazon and Back Market render as raw ids on ranked
   cards; `search/ranker.ts:418,423` scores coverage against a literal `6` while
   nine retailer ids are declared (eight enabled); `README.md`'s provider table
   lists six.
3. **The public API is unmetered while every search spends metered quota.**
   There is no rate limiting in `app/`, `lib/` or `search/`, `netlify.toml` sets
   `Access-Control-Allow-Origin: *` for `/api/*`, and a single search can issue
   requests against Amazon (≈1 rps per account, per
   `search/providers/capabilities.ts`) and Best Buy's per-second throttle
   (`lib/bestbuy.ts`). `/api/events` additionally accepts anonymous batches of
   up to 100 events that are folded straight into bandit arms.
4. **Identity resolution has capability the adapters do not feed.** Entity
   resolution already merges on exact `gtin`/`upc`/`ean`/`mpn` at high
   confidence (`search/entity-resolution.ts:165-186`), and `types/ebay.ts:93,100`
   declares `gtin` and `epid` on eBay item summaries — but the eBay adapter
   never sets `canonicalProductHints` (`search/providers/adapter.ts:443+`), so
   eBay offers are matched on titles only.
5. **Caches and learned state are per-instance on a serverless host.**
   `ResultCache` is process memory (`search/cache.ts`), and `/api/deals` and
   `/api/popular` each keep a module-level `let cache`. With N function
   instances, each cold start repeats provider calls; `AGENTS.md` already flags
   that recommendation state silently degrades to memory on ephemeral hosts.
6. **Docs and gates drift from the code.** `README.md:221` claims "107 tests
   across 13 test files" against 72 files; `DEPLOYMENT.md` lists no Etsy, Amazon
   or Blobs configuration; `EBAY_/COSTCO_/SHOPIFY_INTEGRATION.md` exist but the
   two newest providers have none; `public/manifest.json` still describes
   "Walmart, Best Buy, Target, and eBay". Nothing fails when this drifts.

## Proposed improvements

| ID | Proposal | Why | Size | Confidence | Area |
|----|----------|-----|------|------------|------|
| R1 | One search per query — stop the AI-mode double fetch | Every AI search currently runs two full provider fan-outs; the second result set is discarded | S | high | UI / search |
| R2 | Retire the legacy GET search pipeline | Removes a duplicate, uncapped fan-out and the second result shape | M | high | search |
| R3 | Single provider display registry | Etsy/Amazon/Back Market render as raw ids; adding a retailer touches N files | S | high | UI |
| R4 | Make coverage scoring provider-count aware | Hardcoded `/6` misreports and caps coverage at six retailers | S | high | ranking |
| R5 | Rate limit and budget-guard the public API | Anonymous callers can burn metered provider quota; CORS is `*` | M | medium | platform |
| R6 | Put a trust boundary on event ingest | Forged clicks can move bandit arms and rewrite home rows | M | high | personalisation |
| R7 | Feed eBay GTIN/EPID into entity resolution | High-confidence matching exists but eBay never supplies identifiers | S | high | entity resolution |
| R8 | Measure the WebLLM planner instead of asserting it | Docs say mock; code auto-enables a real 1.7B model with no eval | M | medium | AI planning |
| R9 | Add a CI gate | Tests, types and lint are enforced only by habit today | S | high | developer experience |
| R10 | Docs truth pass, incl. two new integration notes | README/DEPLOYMENT/manifest contradict the tree | M | high | docs |
| R11 | In-app onboarding for browser-collected retailers | Costco/Back Market need a side-loaded extension with no in-app path | M | medium | extension / UI |
| R12 | Split the 1,324-line provider adapter module | Every provider change edits one 52 KB file | L | high | refactor |
| R13 | Share hot caches across function instances | Cold instances re-spend provider quota for identical requests | M | medium | platform |

### R1 — One search per query (Size S · confidence high)

**Problem.** `components/EmporikaApp.tsx` (`runSearch`) starts an intelligent
POST whenever AI mode is enabled, then unconditionally fetches
`/api/search?numItems=120&sources=…` and stores the result in `products`. The
render below only uses `products` when the AI response has no results, so the
classic fetch is normally thrown away — after paying for it twice in provider
latency and quota, and once more in browser work.

**Proposal.** Make the two paths exclusive: if AI mode is on, run the POST and
use the GET only as an explicit fallback after a failed or empty AI response.
Extract the decision into a small pure helper (`shouldRunClassicSearch`) so it
can be tested without a browser.

**Touch points.**
- `components/EmporikaApp.tsx` — `runSearch`, AI/classic render branch
- `hooks/useIntelligentSearch.ts` — surface failure/empty state to the caller
- `tests/` — new unit test for the branch decision

**Acceptance.**
- In AI mode, DevTools shows exactly one `/api/search` request per submitted query.
- Classic mode (AI off) is byte-for-byte unchanged.
- AI failure still produces classic results, with one extra round trip at most.
- A unit test covers enabled/disabled/empty-response cases.

**Risk.** The AI failure path becomes slightly slower because the fallback starts
later; mitigate by triggering it on error/empty rather than after a timeout.

### R2 — Retire the legacy GET search pipeline (Size M · confidence high)

**Problem.** `app/api/search/route.ts` GET builds `Promise.allSettled` calls to
eight adapters with `itemsPerSource = max(20, ceil(numItems/sources))`, then
normalizes inline. It bypasses `search/orchestrator.ts` entirely: no plan, no
entity resolution, no ranker, no concurrency limit, and no cache. The UI then
renders `UnifiedProduct` cards with client-side sorting, so the same query
produces different ordering, duplicates across retailers, and different filter
semantics depending on which mode drew the screen.

**Proposal.** Keep the GET endpoint as a thin compatibility shell over the real
pipeline: build a deterministic `SearchPlan` (the fallback planner already
handles this), call `executeSearch` with `sort`, and project ranked results into
the legacy response envelope. Delete the per-provider fetchers and the inline
`normalize*` calls from the route.

**Touch points.**
- `app/api/search/route.ts` — GET handler, `parseSources`, per-provider blocks
- `search/orchestrator.ts` — expose result limit/sort inputs if needed
- `search/planner.ts` — reuse `createFallbackPlan`
- `tests/search/` — sort mapping and envelope-shape tests

**Acceptance.**
- GET and POST return the same ranked products for the same query/sources/sort.
- No adapter is called outside `search/providers/adapter.ts`.
- The route loses its duplicate normalize imports and per-provider branches.
- Existing response fields (`items`, `totalResults`, `sources`) remain present.

**Risk.** GET is described as "backward compatible", so an external consumer may
depend on the raw shape; preserve the envelope and change only the ordering and
dedup semantics, or version the response.

### R3 — Single provider display registry (Size S · confidence high)

**Problem.** `components/ProductResultCard.tsx` carries its own `sourceLabel` and
`sourceColor` maps for `walmart | bestbuy | target | ebay | costco | shopify`.
`lib/retailer.ts` already owns labels and favicons for all nine (plus Slickdeals),
and `components/RetailerToggle.tsx` carries a third list (labels and icons).
A ranked card from Etsy, Amazon or Back Market therefore prints the raw provider
id and a neutral grey chip, which reads as a bug to a shopper.

**Proposal.** Make `lib/retailer.ts` the one display registry: label, favicon,
badge classes (static Tailwind strings), and a `providerIds` list typed against
`RetailerSource`. Consume it from `ProductResultCard`, `ProviderStatusBar` and
`RetailerToggle`; delete the local maps.

**Touch points.**
- `lib/retailer.ts`
- `components/ProductResultCard.tsx`
- `components/RetailerToggle.tsx`
- `components/ProviderStatusBar.tsx`
- `tests/lib/` — registry completeness test

**Acceptance.**
- Every id in `types/unified.ts` has a label and badge style; a test fails if one is added without them.
- Etsy, Amazon and Back Market cards show names, not ids.
- No duplicated retailer label map remains in `components/`.

**Risk.** Dynamic Tailwind class construction is purged at build time; keep the
class strings literal in the record.

### R4 — Make coverage scoring provider-count aware (Size S · confidence high)

**Problem.** `search/ranker.ts:418` computes
`Math.min(1, product.sourceProviders.length / 6)` and line 423 emits
`Found at N of 6 sources`, written when six retailers existed. There are now
seven server-searchable retailers plus browser-collected Back Market (eight
enabled), so the score saturates early and the explanation is factually wrong on
multi-retailer products.

**Proposal.** Pass the number of retailers that were actually eligible for this
search (or the enabled set) into `rankProducts`, use it as the denominator, and
emit the real count in the reason string. Keep the 0.02 bonus weight unchanged.

**Touch points.**
- `search/ranker.ts` — `scoreProduct`, `rankProducts` signature
- `search/orchestrator.ts` — pass eligible provider count
- `tests/search/ranker.test.ts`

**Acceptance.**
- Reason text reads "Found at 3 of 8 sources" for an eight-eligible search.
- Deterministic output for a fixed input; new test with ≥7 providers.
- No change to ranking order beyond the intended small bonus shift.

**Risk.** Slightly different scores reorder near-ties; the bonus is 0.02, so the
effect is bounded and the tie-breakers remain stable.

### R5 — Rate limit and budget-guard the public API (Size M · confidence medium)

**Problem.** Nothing in `app/`, `lib/` or `search/` throttles callers, while
`netlify.toml` advertises `Access-Control-Allow-Origin: *` on `/api/*`. Each
`/api/search`, `/api/explore`, `/api/gift/ideas` or `/api/deals` request spends
metered quota: Amazon allows about one request per second per account and caps a
call at ten items, Best Buy throttles per second, and Costco cookies are a single
shared session. A crawler or a looping client degrades the product for everyone
and can exhaust an account's daily budget.

**Proposal.** Add a small shared limiter module (token bucket per client key,
with the existing state-store pattern: Blobs when present, memory otherwise) and
apply it to the expensive routes with a `429` and `Retry-After`. Add a provider
guard that refuses to fan out more Amazon queries than the plan allows, and skip
the limiter for cache hits.

**Touch points.**
- `lib/` — new `rate-limit.ts` on top of `lib/snapshot-store.ts` driver pattern
- `app/api/search/route.ts`, `app/api/explore/route.ts`, `app/api/gift/ideas/route.ts`, `app/api/deals/route.ts`
- `netlify.toml` — narrow CORS to the app origins
- `tests/lib/` — limiter tests with a fake clock

**Acceptance.**
- N+1 requests in a window returns 429 with `Retry-After`; a cache hit is never limited.
- Limits are per client key and configurable by env with a documented default.
- CORS no longer allows arbitrary origins on state-changing routes.
- Unit tests cover bucket refill, eviction and store-unavailable fallback.

**Risk.** Serverless client-key attribution (NAT, shared IPs) makes limits blunt;
choose generous defaults and never key on a client-supplied session id.

### R6 — Put a trust boundary on event ingest (Size M · confidence high)

**Problem.** `app/api/events/route.ts` validates a batch of up to 100 events
(`types/events.ts:74`) and immediately calls `recordBanditOutcomes` on the fresh
ones. `outcomeFromEvents` trusts whatever `armId` and `count` the client sent
(`count` may be up to 100 per event, `types/events.ts:68`), and there is no
origin check, no page-minted token and no per-session cap. The bandit *does*
persist the arm it pinned per session/row/UTC day (`loadDecision` in
`search/recommendations/store.ts`) — the ingest path simply never consults it.
Anyone can POST impressions and clicks for arbitrary arms, skewing the
Thompson-sampling posteriors that choose the lead source for home rows and
inflating the co-visitation snapshot rebuilt hourly.

**Proposal.** Keep the log accepting everything (analytics must not break the
page), but separate "logged" from "learned": count a click toward an arm only
when `loadDecision` confirms this server pinned that arm for that session and row
today, and clamp `count` to 1 for learning. Add a same-origin check and a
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
- Tests cover forged arm, replayed event id, and over-cap session.

**Risk.** Strict verification can drop real clicks after a deploy that resets
pinned decisions; fail open for logging, fail closed only for learning.

### R7 — Feed eBay GTIN/EPID into entity resolution (Size S · confidence high)

**Problem.** `search/entity-resolution.ts:165-186` merges offers on exact
`gtin`, `upc`, `ean` and brand-scoped `mpn` at high confidence. Walmart, Best
Buy, Shopify and Amazon adapters populate `canonicalProductHints`
(`search/providers/adapter.ts:126,218,697,1088`), but the eBay adapter does not,
even though `types/ebay.ts:93,100` types `gtin` and `epid` on item summaries.
Every eBay offer is therefore title-matched, which both misses true matches
(different title conventions) and risks the 0.75 threshold merging neighbours.

**Proposal.** Map `item.gtin`/`item.epid` into `canonicalProductHints.gtin` (and
`ean` where appropriate), and pass a plan-carried GTIN as the `gtin` search
parameter that `lib/ebay.ts:169` already supports. Add a fixture where an eBay
listing and a Best Buy listing share a UPC.

**Touch points.**
- `search/providers/adapter.ts` — eBay adapter
- `lib/ebay.ts` — request params (already support `gtin`)
- `types/ebay.ts`
- `tests/search/entity-resolution.test.ts`, `tests/search/ebay-provider.test.ts`

**Acceptance.**
- Two offers with the same GTIN from eBay and another retailer merge at `high` confidence with method `gtin`.
- A GTIN-scoped plan sends the `gtin` parameter instead of a keyword query.
- Existing eBay adapter tests still pass.

**Risk.** A GTIN can identify a parent product across variants; rely on the
existing model/generation vetoes and keep title matching as the fallback.

### R8 — Measure the WebLLM planner instead of asserting it (Size M · confidence medium)

**Problem.** `README.md` and `lib/webllm/client.ts:4` say a mock adapter is
always active, but the client constructor instantiates `RealWebLLMAdapter`
whenever `navigator.gpu` exists and `NEXT_PUBLIC_WEBLLM_ENABLED !== 'false'`
(`lib/webllm/client.ts:28-34`). So WebGPU users may already download a 1.7B model
and plan with it, with no measured comparison against the deterministic planner
and no way to tell from the response which planner ran. There is also no
planner eval anywhere in the tree (`scripts/` has target-relevance and embedding
benches only).

**Proposal.** Add `evals/planner/` with ~40 labelled queries (constraints,
criteria weights, query variants) and a runner that reports fallback vs real
plan agreement and downstream result overlap. Gate the real adapter behind
"eval parity or better", record the model id in `SearchMetadata`, and correct
the docs to say what is actually enabled.

**Touch points.**
- `evals/planner/` — fixtures + runner
- `lib/webllm/client.ts`, `lib/webllm/real-adapter.ts` — gate flag
- `search/types.ts` — planner model field in metadata
- `components/WebLLMStatus.tsx` — show active planner
- `README.md`, `AGENTS.md`

**Acceptance.**
- `npx tsx evals/planner/run.ts` prints a score table for both planners and exits non-zero below threshold.
- Real planning is only auto-enabled when the eval passes.
- A response records which planner produced it.

**Risk.** The model download is large and WebGPU availability is uneven; keep
initialisation lazy, user-visible, and never on the critical path.

### R9 — Add a CI gate (Size S · confidence high)

**Problem.** `AGENTS.md` states there is no CI workflow; `.github/workflows/`
contains only `update-target-index.yml` and `update-trends.yml`, both scheduled
data jobs. `npm test`, `npx tsc --noEmit` and the lint delta are enforced only by
whoever remembers, and the repo already carries 231 lint errors that nobody can
distinguish from new ones.

**Proposal.** Add a `ci.yml` on push and pull request: `npm ci`,
`npx tsc --noEmit`, `npm test`, and ESLint compared against a committed baseline
so only new errors fail. Node 22 for the job (tests use modern APIs); leave the
Netlify build pinned at 20.

**Touch points.**
- `.github/workflows/ci.yml`
- `scripts/lint-baseline.json` (or an eslint formatter that emits counts)
- `AGENTS.md` — replace "no CI" with the gate description

**Acceptance.**
- A PR that breaks a test or adds a lint error fails; an untouched PR passes.
- Runtime stays within a few minutes with npm cache enabled.
- The check names appear on the PR.

**Risk.** 1,016 tests and a full typecheck can be slow on a cold cache; cache
`~/.npm` and Next's build cache, and do not run `next build` in the gate.

### R10 — Docs truth pass, including two new integration notes (Size M · confidence high)

**Problem.** `README.md:221` says "107 tests across 13 test files" (the tree has
72 test files and AGENTS records 1,016 tests); the provider table and project
structure predate deals, explore, gift, popular and the Amazon/Etsy adapters;
`DEPLOYMENT.md` documents neither `ETSY_API_KEY`/`AMAZON_*` nor the Netlify
Blobs/state configuration; `public/manifest.json` still says "Walmart, Best Buy,
Target, and eBay"; and `AMAZON_INTEGRATION.md`/`ETSY_INTEGRATION.md` do not
exist although every older provider has one.

**Proposal.** One docs-only PR: regenerate the provider table from
`search/providers/capabilities.ts`, replace hardcoded counts with a pointer to
`npm test`, add the missing routes and directories, extend `DEPLOYMENT.md` with
the new credentials and Blobs/state variables, fix the manifest description, and
write the two integration notes in the existing `EBAY_INTEGRATION.md` format
(auth, rate limits, fields returned, known gaps).

**Touch points.**
- `README.md`, `DEPLOYMENT.md`, `public/manifest.json`
- `AMAZON_INTEGRATION.md`, `ETSY_INTEGRATION.md` (new)
- `docs/architecture.md` — API route table and state section
- `AGENTS.md` — commands table if counts are quoted

**Acceptance.**
- No document states a test count that `npm test` contradicts.
- Every route under `app/api/` appears in the architecture table.
- The two new integration docs match the clients' actual parameters and caps.

**Risk.** Docs drift again; R9 can host a cheap link/route check, but avoid
change-detector tests that read prose.

### R11 — In-app onboarding for browser-collected retailers (Size M · confidence medium)

**Problem.** Costco and Back Market are only reachable through the unpacked
extension documented in `extension/README.md` (developer mode, load unpacked),
and the allowed origins are hardcoded to `http://localhost:3000` and
`https://emporika.netlify.app` in `extension/manifest.json` and
`ALLOWED_WEB_ORIGINS` in `extension/src/background.js`. In the app, the shopper
sees "Costco: not searchable" with no explanation of what to install or why, and
deploy previews silently fail the handshake.

**Proposal.** Add a "Connect browser retailers" panel (reachable from the
provider status bar and the retailer picker) that explains the model, offers the
extension package, pings the extension for its version and allowed-origin
status, and shows per-retailer readiness. Drive the origin allowlist from an env
value so previews work without editing two files.

**Touch points.**
- `components/ProviderStatusBar.tsx`, `components/RetailerToggle.tsx`
- new `components/BrowserRetailerSetup.tsx`
- `lib/extension-bridge.ts` — readiness/version handshake
- `extension/manifest.json`, `extension/src/background.js`
- `extension/README.md`

**Acceptance.**
- Without the extension, the panel states what is missing and links the install steps.
- With it, Costco/Back Market readiness is shown per retailer and searches include them.
- An unknown origin produces an explicit "extension not connected to this origin" message, not silence.

**Risk.** Chrome Web Store review is out of scope; this ships side-load guidance
only, and the panel must not imply a one-click install that does not exist.

### R12 — Split the 1,324-line provider adapter module (Size L · confidence high)

**Problem.** `search/providers/adapter.ts` is 1,324 lines and ~52 KB: eight
adapters, shared money/error helpers, condition mapping, and the registry, all in
one file. Any provider change — the eBay GTIN fix in R7, for instance — lands in
a diff surrounded by unrelated retailers, and reviewers cannot see the blast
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
- `adapter.ts` (or registry module) is under ~200 lines.
- All 1,016 tests pass with unchanged assertions; no import cycles.
- No adapter's runtime behaviour changes in this PR.

**Risk.** A mechanical move can hide an accidental edit; keep the diff
move-only, run the suite, and land it separately from R7.

### R13 — Share hot caches across function instances (Size M · confidence medium)

**Problem.** `ResultCache` lives in process memory (200 entries, 5-minute TTL,
`search/cache.ts`), and `/api/deals` and `/api/popular` each hold a module-level
`let cache`. On Netlify/Vercel that means each instance warms its own copy;
identical popular queries, deal builds and repeated searches re-spend provider
quota on every cold instance — the same quota R5 is trying to protect.

**Proposal.** Add a cache driver over the existing state-store seam
(`lib/snapshot-store.ts` pattern: Blobs, file, memory) with an explicit key
namespace and TTL. Store only sanitized `SearchApiResponse` and deal/popular
payloads — never raw provider responses — and read with a short timeout that
falls back to the in-process cache.

**Touch points.**
- new `lib/cache-store.ts` (or extend `search/cache.ts`)
- `search/orchestrator.ts` — read-through cache
- `app/api/deals/route.ts`, `app/api/popular/route.ts`
- `tests/search/cache.test.ts`, `tests/lib/`

**Acceptance.**
- Two simulated instances share a cached response; logs show a cross-instance hit.
- TTL expiry is honoured; nothing past TTL is served.
- No credential, raw provider payload or prompt text is written to the store.

**Risk.** Blob latency can exceed the in-memory lookup; bound the read and treat
a miss as normal, and keep prices short-lived since a stale price is a trust bug.

## Sequence

**Next 2 weeks** — cheap, visible, low-risk: R1 (stop the double fetch), R3
(provider display), R4 (coverage denominator), R7 (eBay GTIN), R9 (CI gate).
Together they cut duplicated provider spend, fix two user-visible label/count
errors, and make regressions visible.

**Next 1-2 months** — structural: R2 (one search pipeline), R6 (event trust
boundary), R5 (rate limits and budget guard), R10 (docs truth pass), R13 (shared
cache). R5 and R13 reinforce each other; land R13 first if quota pressure is the
trigger.

**Later** — bigger bets that need measurement or distribution: R8 (planner
eval and honest gating), R11 (extension onboarding), R12 (adapter split, ideally
before the next provider is added).

## Explicitly not doing

- **Re-enabling Target or working around PerimeterX.** Every route to price was
  measured and closed; the parked catalog is documented in
  `search/providers/availability.ts`. Revisit only with licensed data.
- **Server-side scraping or a proxy pool for Costco/Back Market.** The
  user's-browser boundary is the design, not a shortcut (`extension/README.md`).
- **Moving planning to a server-side LLM.** WebLLM is progressive enhancement;
  `search/planner.ts` must always suffice.
- **Letting a model influence final rank.** `search/ranker.ts` stays the single
  deterministic source of truth.
- **Accounts, a server cart, or a database of shoppers.** The cart is
  client-side; gift profiles never leave the device.
- **Publishing the extension to the Chrome Web Store this cycle** (review and
  listing ownership are unresolved).
- **Wholesale cleanup of the 231 pre-existing lint errors.** Gate new ones (R9),
  do not rewrite the backlog.
- **Multi-currency and non-US storefronts.** Every provider is configured for
  `US`; Etsy and Amazon are requested in USD deliberately.

## Open questions

- Which host is production — Netlify, Vercel, or both? `netlify.toml` and
  `DEPLOYMENT.md` say Netlify; `vercel.json` owns two crons. It decides whether
  R5/R13 use Blobs or another shared store.
- Is `RealWebLLMAdapter` intentionally live for WebGPU browsers, or should it
  stay behind an explicit opt-in until R8 lands?
- Does anything outside this repository call GET `/api/search` (the extension,
  a saved client, docs)? If not, R2 can delete the legacy path outright.
- What is the standing of the Amazon Associates account (3 qualifying sales in
  180 days) and eBay's Deals API approval? Both bound how much of the deals feed
  and page depth is real.
- Should price history extend beyond the 30-day deal snapshot into per-product
  history, and what retention/privacy stance would that require?
- Who owns the extension's distribution and store listing, and is a signed
  self-hosted build acceptable in the meantime?

## Change log

| Date | Run | Change |
|------|-----|--------|
| 2026-12-07 | 1 | initial roadmap |
