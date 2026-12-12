# Emporika — Product Roadmap

> Living document, refreshed daily by an automated analysis run.
> Last updated: 2026-12-12 · Run 6 · basis: 587d157 (main), working tree dirty

## What this is

Emporika is a federated shopping search engine: the browser optionally plans a
query with browser-local WebLLM, the server validates that plan, fans out to
retailer APIs it is allowed to call, normalizes and entity-resolves the results,
then filters and ranks deterministically. The product promise is honest
comparison — every offer carries the retailer that supplied it, unsupported
filters are reported rather than faked, and an unreachable retailer is shown as
unreachable instead of as "no matches".

This roadmap is the output of a read-only pass over the repository at HEAD
(`587d157`, `main`; 11 modified files and 7 untracked files in the working tree;
85 test files; eight searchable retailers; product attributes, discovered
filters, an in-place saved-search editor and a one-section store picker now
shipped). It lists what the code actually does today, the tensions that pass of
the code exposed, and a set of changes that each fit in one pull request by a
coding agent. Items are grounded in paths and commits in this repository;
nothing below assumes a feature that is not present in the tree.

## Where it stands today

- **One deterministic pipeline, two delivery modes.** `search/orchestrator.ts`
  (908 lines) validates/derives a plan, selects providers, fans out with a
  concurrency cap, then `search/normalize.ts` → `search/entity-resolution.ts` →
  `search/filter.ts` → `search/ranker.ts`. `executeSearch` (`:564`) returns a
  batch; `executeSearchStream` (`:684`) emits per-provider and partial events
  over SSE (`?stream=1`, `app/api/search/route.ts`). Ranking is pure code; the
  LLM never sets final rank. The result cache is read at `:570` and written at
  `:627,651` (and `:693,793` for the stream).
- **Eight searchable retailers, ten capability entries.** `types/unified.ts:12`
  declares `walmart | bestbuy | target | ebay | shopify | etsy | amazon | lowes`
  plus browser-collected `backmarket` and deals-only `slickdeals`;
  `search/providers/capabilities.ts:12-254` holds the ten entries. Target stays
  disabled with a dated, final rationale (`search/providers/availability.ts:46-56`).
  `search/providers/adapter.ts` is 1,488 lines — unchanged since Run 5.
- **Saved searches are now editable in place.** `40f2645` added
  `components/EditTrackedSearchDialog.tsx` (491 lines): query, price floor and
  ceiling, rating floor, the two quick toggles and **brands** — the one filter a
  shopper cannot type blind, so the dialog offers `observedBrands`, the brands
  the row has ever returned (`lib/tracked-searches.ts:79`, folded per refresh at
  `:298`). `lib/tracked-searches.ts` grew to 708 lines; `2ce6e08` documents it
  and `scripts/saved-search-edit-check.mjs` (388 lines) proves it.
  `a2d312a` made an *empty* row retry twice on a widening delay (4s, 15s,
  `components/TrackedSearches.tsx:44-49`) after a transient Walmart 429 left an
  edited row blank. Six entries maximum (`MAX_TRACKED_SEARCHES = 6`), twelve
  cards per snapshot (`TRACKED_SNAPSHOT_ITEMS = 12`).
- **Store selection is one section with intent-carrying gestures.** `3345763`
  merged the retailer pills and the discovered Shopify merchant pills into one
  "Stores" list (`components/SearchFilters.tsx:279-380`); a plain click isolates
  a store, a second click on the isolated store returns to all, and a
  shift/meta/ctrl/alt click toggles additively. The model is pure and
  unit-tested — `pickStoreSelection` / `toggleStoreSelection`
  (`lib/filters.ts:399-433`, `tests/lib/store-selection.test.ts`) — and
  `587d157` added `scripts/store-picker-check.mjs` (240 lines) as a real-browser
  proof. `handleSourcesChange` now accepts a filter set
  (`components/EmporikaApp.tsx:361-381`) so one gesture cannot be split into two
  URL writes.
- **Filters are discovered from the result set, not declared.** `lib/filters.ts`
  (443 lines) holds `getFeatureFacets` (`:371`) and `getMerchantFacets` (`:344`);
  feature tags come from the mined attributes and stores only from
  `MAJOR_RETAILERS` (`:253`, which still carries `costco` at `:262`). Filter
  state round-trips through the URL, pipe-separated because tag values contain
  commas (`lib/search-url.ts:88-89,254-258`). Note the semantics: a feature
  filter keeps only offers whose payload *stated* the tag
  (`lib/filters.ts:126-128`).
- **Product attributes are mined, merged and shown.** `search/attributes.ts`
  (854 lines) prefers structured fields, then `Label: value` pairs from prose,
  and never invents a brand; `1495d9f` made every adapter forward its own
  documented fields (Walmart `brandName`, Best Buy `details`/`features`, eBay
  `brand` and `localizedAspects` at `search/providers/adapter.ts:564`, Shopify
  `top_features`, Amazon `ItemInfo.Features`);
  `search/entity-resolution.ts:330-356` merges specs first-wins (cap 16) and
  unions features (cap 12); `151281e` renders brand, a spec grid and feature
  chips in `components/ProductModal.tsx`; `a1bf82c` is the browser proof.
- **Personalisation stopped learning retailers.** `bb5d391` removed the
  `retailer` dimension: a vote records product type, brand and price band (plus
  interest/kind/intent for gifts), and which retailers are searched is only the
  shopper's own filter. `lib/taste/ledger.ts` is 739 lines; `03a8433` capped how
  much one liked product type can own a page; `962e870` made deal votes re-rank
  and hide deals. The vector is still sent in the search POST body
  (`hooks/useIntelligentSearch.ts:280-283`) and still enters the cache key.
- **The result cache still keys on that vector.** `buildSearchCacheKey`
  (`search/cache.ts:42-58`) includes the whole `preferences` object at `:46`, so
  two shoppers with different thumbs never share a cached response, and a
  shopper's own entry changes after every vote. `defaultSearchCache` is a
  200-entry process-local LRU.
- **Provenance is stated, not implied.** `019135e` added
  `components/ResultsHeader.tsx`, a per-card Shopify/External provenance marker
  (`components/ProductCard.tsx`), and turned `ProviderStatusBar` into a
  text-and-favicon "Retailers" line. `755721a` made Shopify search include
  brands that do not sell on Shopify, so an offer can be checkoutable in-app or
  finish on the brand's own site.
- **WebLLM no longer downloads on page load.** `lib/webllm/capability.ts`
  (`localAIPolicy`) and `components/LocalAIButton.tsx` gate the ~0.9 GB download
  behind an explicit action (`lib/webllm/client.ts:4-9`); the real adapter is
  still auto-selected when WebGPU exists (`:28-34`), and `plannerModelId` is
  still only declared (`search/types.ts:475`) and never set.
- **Home-row quality got a deterministic vocabulary.** `search/product-type.ts`,
  `search/department.ts`, `search/diversity.ts` and `search/shopify-head.ts` are
  pure and unit-tested, wired into `/api/trending` but not into search results.
- **The state layer was hardened after a live 502.** `lib/snapshot-store.ts` has
  three drivers, a 2s per-operation timeout and slow-op logging; `lib/deadline.ts`
  races optional store work against the request's remaining budget (`e1f5236`,
  `ac4d6d5`, `531469a`, `a9a6e0d`).
- **Breadth beyond search.** `/deals` (merchant markdowns + Slickdeals, 30-day
  snapshots), `/explore`, `/popular`, `/gift`, Trending, `/saved`, PWA
  install/offline, and a Shopify UCP cart/checkout flow (`lib/ucp/`,
  `hooks/useMerchantCheckout.ts`).
- **Quality gates are still convention, not enforcement.** 85 test files exist;
  there are no `tests/api` or `tests/components` directories. `AGENTS.md:46`
  still records "1,016 tests, 72 files"; `README.md:214` claims "107 tests
  across 13 test files"; `public/manifest.json:9` still says "Walmart, Best Buy,
  Target, and eBay"; `README.md:93` says the availability registry "is currently
  empty". `.github/workflows/` holds only the scheduled Target catalog and trends
  jobs. Seventeen manual browser checks now live in `scripts/`, with macOS-only
  Chromium fallbacks and no npm entry point.
- **A vote-narration fix is in flight, not shipped.** The working tree carries
  `lib/taste/narration.ts` and `tests/lib/taste-narration.test.ts` (untracked)
  plus edits to `lib/taste/rerank.ts`, `hooks/useTaste.ts`,
  `components/PersonalisationBanner.tsx` and five surfaces: the banner named
  `movements[0]` — the biggest mover anywhere in the list — instead of the
  product that was voted on. Alongside it sit five untracked throwaway probes
  (`scripts/tmp-bb-probe.mjs`, `tmp-explore-audit.mjs`, `tmp-keyprobe.mjs`,
  `tmp-name-diff.mjs`, `tmp-sku.mjs`). Not proposed here; noted so the next run
  does not re-derive it.
- **The display registry is the live path.** `lib/retailer.ts` is consumed by
  `ProductCard`, `ProductModal`, `DealCard`, `PopularCard`,
  `ProviderStatusBar` and the gift surfaces. `components/ProductResultCard.tsx:30-50`
  still hardcodes five providers, but nothing imports it — an orphan, named in
  `README.md:275`.

## Gaps and tensions

1. **One query still buys three fan-outs, and a retry loop multiplies them.**
   `components/EmporikaApp.tsx:168-229` fires `aiSearch()` whenever AI mode is on
   (`:178-189`), then *always* fetches `GET /api/search?numItems=120`
   (`:195-208`) and overwrites `products`. The GET route
   (`app/api/search/route.ts`, 469 lines) is a second fan-out with a branch per
   retailer: no planner, no entity resolution, no ranker, no cache; it
   interleaves at `:416` and reports `totalResults` before any dedupe (`:420`).
   Six saved-search rows refresh through the same route two at a time
   (`components/TrackedSearches.tsx:141`, `MAX_CONCURRENT_REFRESHES = 2`), and
   since `a2d312a` each empty row retries twice more (4s, 15s), so a cold app
   open with one blinking retailer is up to 6 × 3 = 18 unranked fan-outs before
   the shopper types anything.
2. **A saved search blames the retailer for the shopper's own filter.** A
   refresh fetches by query + sources only; the row's price ceiling, rating
   floor and brand filters are applied afterwards in `shapeTrackedItems`
   (`lib/tracked-searches.ts:335`). When they leave nothing, the component sets
   "No matches right now — showing the last ones"
   (`components/TrackedSearches.tsx:151-155`) — a retailer-outage message for a
   filter that worked exactly as asked — and then spends the 4s/15s retries on
   it. The pure layer does the same silently
   (`lib/tracked-searches.ts:391` returns the old entry untouched), and the
   brand memory it offers back in the editor (`observedBrands`, schema cap 200
   at `:147`) is never pruned, so a brand that stopped appearing stays a
   one-click dead end.
3. **Coverage is built, tested and switched off — and its labels still say six.**
   `search/orchestrator.ts:463` passes `preferences?.providerCoverage ?? 0`, and
   0 means "return the window untouched"
   (`tests/search/provider-coverage.test.ts:20`); only
   `search/gift/orchestrator.ts:46` sets a quota. `search/ranker.ts:497`
   computes `Math.min(1, sourceProviders.length / 6)` and `:502` emits "Found at
   N of 6 sources" while eight retailers are searchable and `?sources=` can
   narrow the set to two. One function exists to stop a single retailer sweeping
   the window; it has never run for a normal search, and the score that would
   explain a mixed row is measured against the wrong denominator.
4. **Personalisation fractures the cache, and the home fan-out caches nothing.**
   Because `search/cache.ts:46` hashes the whole preferences object, every
   distinct taste vector is a distinct entry in a 200-entry process-local LRU; a
   vote invalidates the shopper's own entries and two shoppers never share one.
   `/api/trending` (`app/api/trending/route.ts`) has no cache at all, so each
   home load issues five Walmart queries, five Shopify Global Catalog queries
   and the Best Buy recommendation feeds, serialized behind retailer rate limits.
5. **Learning still trusts the client.** `app/api/events/route.ts:53` folds
   `recordBanditOutcomes(result.fresh)` straight from the request body with no
   same-origin check and no comparison against the decision the server pinned in
   `search/recommendations/store.ts:loadDecision`. `outcomeFromEvents`
   (`search/recommendations/bandit-service.ts:162-176`) adds whatever `armId`
   and `count` arrived (`count` up to 100, `types/events.ts:68`). Forged clicks
   move the posteriors that pick home-row leads.
6. **The tests that protect the newest surfaces are scripts, and the docs
   disagree with the tree.** Seventeen `scripts/*.mjs|*.cjs` checks assert
   behaviour about votes, suppression, head density, saved searches, saved-search
   editing, the store picker, the local model, mined attributes and discovered
   filters — but they are invoked by hand against `localhost:3000`, resolve
   Chromium from macOS-only cache paths, and no workflow or npm script runs them.
   With no CI at all, the 854-line heuristic that decides a product's brand,
   specs and feature tags has the weakest regression net, and has no
   recorded-payload corpus or precision figure to regress against. Meanwhile
   `README.md:214`, `AGENTS.md:46`, `README.md:93`, `README.md:100-110`,
   `public/manifest.json:9` and `lib/filters.ts:262` each state something the
   code contradicts.

## Proposed improvements

| ID | Proposal | Why | Size | Confidence | Status |
|----|----------|-----|------|------------|--------|
| R1 | One search per query — stop the AI-mode double fetch | Every AI search runs two full provider fan-outs; the second is normally discarded | S | high | proposed |
| R17 | Stop a saved search's own filter reading as a retailer outage | The newest surface tells the shopper the wrong reason and then retries three times | S | high | proposed |
| R2 | Retire the legacy GET search pipeline | Removes a duplicate, uncached fan-out and the path 18 saved-search requests can take | M | high | proposed |
| R14 | Turn retailer coverage on, with an honest denominator | The promotion pass is built, tested and still receives a quota of 0; its score divides by 6 | S | high | proposed |
| R16 | Separate "feature not stated" from "feature absent" | Mined features only exist where a payload stated one; the facet hides that | S | high | proposed |
| R15 | Cache retailer results, rank per request | Taste in the cache key means personalised searches never share a cache entry | M | high | proposed |
| R9 | Add a CI gate, and a home for the browser checks | Tests, types, lint and seventeen Playwright scripts are enforced only by habit | S | high | proposed |
| R7 | Map eBay aspect identifiers into entity resolution | eBay now parses `localizedAspects`; identity hints are one mapping away | S | high | proposed |
| R6 | Put a trust boundary on event ingest | Forged clicks can move bandit arms and rewrite home rows | M | high | proposed |
| R13 | Share hot home/deals payloads across instances | Eleven retailer calls per home load, none of them cached or shared | M | medium | proposed |
| R5 | Rate limit and budget-guard the public API | Anonymous callers can burn eight providers' quota; CORS is `*` | M | medium | proposed |
| R10 | Docs truth pass, incl. three new integration notes | README/manifest/AGENTS contradict the tree after attributes and filter discovery | M | high | proposed |
| R8 | Measure the WebLLM planner instead of asserting it | The download is gated now, but nothing measures the plan or names the model | M | medium | proposed |
| R12 | Split the 1,488-line provider adapter module | Every provider change edits one file that eight retailers share | L | high | proposed |

### R1 — One search per query (Size S · confidence high · status proposed)

**Problem.** `components/EmporikaApp.tsx` (`runSearch`, `:168-229`) starts an
intelligent POST whenever AI mode is enabled (`:178-189`), then unconditionally
fetches `/api/search?numItems=120&sources=…` (`:195-208`) and stores it in
`products` (`:210`). The AI response renders from separate state
(`hooks/useIntelligentSearch.ts`), so the classic fetch is normally thrown away
— after paying for it a second time in provider latency and metered quota. The
classic route now serves eight retailers, and six saved-search rows call it on
their own schedule, so the wasted call compounds. `40f2645` touched this file for
the store picker but left the two-path `runSearch` intact.

**Proposal.** Make the two paths exclusive: if AI mode is on, run the POST and
use the GET only as an explicit fallback after a failed or empty AI response.
Extract the decision into a pure helper (`shouldRunClassicSearch`) so it can be
tested without a browser.

**Touch points.**
- `components/EmporikaApp.tsx` — `runSearch` (168-229), AI/classic render branch
- `hooks/useIntelligentSearch.ts` — surface failure/empty state to the caller
- `tests/lib/` — new unit test for the branch decision

**Acceptance.**
- In AI mode, DevTools shows exactly one `/api/search` request per submitted query.
- Classic mode (AI off) is unchanged, including the `providerStatus` mapping at `:212-224`.
- AI failure or an empty result set still produces classic results, with one extra round trip at most.
- A unit test covers enabled/disabled/empty/failed cases.

**Risk.** The fallback starts later on failure; trigger it on error/empty rather
than after a timeout so the added latency is one request, not one timeout.

### R17 — Stop a saved search's own filter reading as a retailer outage (Size S · confidence high · status proposed)

**Problem.** A saved-search refresh sends only query and `sources` to
`/api/search` (`components/TrackedSearches.tsx:132-143`); the row's price
ceiling, rating floor and brand filters are applied afterwards by
`shapeTrackedItems` (`lib/tracked-searches.ts:335`). When those filters leave
nothing, the component reports
"No matches right now — showing the last ones" (`:151-155`) and, since
`a2d312a`, queues two more full fan-outs at 4s and 15s (`:44-49`, `:118-121`).
So a shopper who edited a row to `brand: Sony` and whose retailer's first page
no longer carries Sony is told the retailer blinked, waits ~20 seconds, and ends
up with the same empty answer — while the filter is the reason. The pure layer
buries the same ambiguity: `withFreshItems` returns the previous entry untouched
when shaping empties (`lib/tracked-searches.ts:391`), so no caller can tell
"nothing fetched" from "nothing matched". And the brand list offered back to the
editor (`observedBrands`, `:79`, schema cap 200 at `:147`) never ages out, so a
brand that stopped appearing stays selectable forever.

**Proposal.** Classify the empty result where it is produced. Give
`shapeTrackedItems` (or a thin wrapper) a return shape that distinguishes
`fetched: 0` from `filteredOut: n` together with the filter that did it, carry
it through `withFreshItems`, and let `TrackedSearches` render the two cases
differently: an outage keeps "showing the last ones" and keeps the retry, a
filter-caused empty says "No matches for brand Sony in what Walmart returned"
with a one-click clear that opens the editor or drops that filter. Retry only
when the fetch itself was empty or failed. Prune `observedBrands` to brands seen
in the last N refreshes (keeping any currently selected), so the editor offers
live choices.

**Touch points.**
- `lib/tracked-searches.ts` — `shapeTrackedItems` (335), `withFreshItems` (379-418), `mergeObservedBrands` (298), `observedBrands` (79, 147)
- `components/TrackedSearches.tsx` — empty/error copy (149-165), `queueRetry` (118-121)
- `components/EditTrackedSearchDialog.tsx:124-160` — brand options
- `tests/search/tracked-searches.test.ts` — both empty reasons, pruning
- `scripts/saved-search-edit-check.mjs` — a row filtered to zero by brand

**Acceptance.**
- A row whose own brand/price filter excludes every fetched item reports that filter by name and does not retry.
- A row whose fetch returned nothing (or failed) keeps today's outage message and still retries twice.
- Clearing the named filter is one click from the row and restores the cards on the next refresh.
- `observedBrands` stops offering a brand that has not appeared in the last N refreshes unless it is currently selected.
- Unit tests cover `fetched: 0`, `filteredOut > 0`, and a mixed case (fetch failed *and* filter active), with the fetch result taking precedence.

**Risk.** Both conditions can be true at once; decide by the raw fetch length, not
by the shaped one, and never let "filter" copy appear when nothing came back from
the retailer.

### R2 — Retire the legacy GET search pipeline (Size M · confidence high · status proposed)

**Problem.** `app/api/search/route.ts` (469 lines) GET builds
`Promise.allSettled` calls to every searchable adapter with `itemsPerSource =
max(20, ceil(numItems/sources))` (`:176`), then normalizes inline with
`normalizeWalmartProduct`, `normalizeBestBuyProduct`, `normalizeEbayProduct`,
`normalizeEtsyProduct`, `normalizeAmazonProduct`, `normalizeLowesProduct` and
`convertShopifyToUnified`. It bypasses `search/orchestrator.ts`: no plan, no
entity resolution, no ranker, no concurrency limit, no cache. It interleaves
sources round-robin (`:416`) and reports `totalResults` as the pre-dedupe length
(`:420`). Two user-facing consumers keep it alive: `runSearch`'s classic branch
(`components/EmporikaApp.tsx:195-208`) and every saved-search refresh
(`components/TrackedSearches.tsx:141`), which since `a2d312a` can retry twice per
empty row. The same query therefore produces different ordering, duplicates
across retailers and different filter semantics depending on which path drew the
screen.

**Proposal.** Keep the GET endpoint as a thin compatibility shell over the real
pipeline: build a deterministic `SearchPlan` (reuse `createFallbackPlan`), call
`executeSearch` with the requested sort, and project ranked results into the
legacy envelope. Delete the per-provider fetchers, the interleave helper and the
inline normalize calls — including the retry's need for three identical
unranked calls. Point `TrackedSearches` refresh at the same ranked path so saved
searches get dedupe and caching instead of raw fan-out.

**Touch points.**
- `app/api/search/route.ts` — GET handler, `parseSources`, per-provider blocks
- `search/orchestrator.ts` — result limit/sort inputs if not already exposed
- `search/planner.ts` — reuse `createFallbackPlan`
- `components/TrackedSearches.tsx:132-165` — refresh request and retry
- `tests/search/` — sort mapping and envelope-shape tests

**Acceptance.**
- GET and POST return the same ranked products, in the same order, for the same query/sources/sort.
- A saved-search refresh returns the deduped ranked envelope and can hit the result cache, so a retry after a 429 is served or short-circuited rather than re-fanned.
- No adapter is called outside `search/providers/adapter.ts` in the route.
- The route loses its normalize imports, per-provider branches and `interleaveProducts`.
- `items`, `totalResults` and `sources` remain present for existing callers, and `totalResults` equals the deduped item count.

**Risk.** GET is documented as backward compatible; preserve the envelope and
change only ordering/dedup, or version the response if an external consumer
depends on the raw shape. The open question about outside callers is unresolved.

### R14 — Turn retailer coverage on, with an honest denominator (Size S · confidence high · status proposed)

**Problem.** `search/orchestrator.ts:463` still calls
`ensureProviderCoverage(ordered, maxResults, preferences?.providerCoverage ?? 0)`.
Zero makes the function return the window untouched — the first case in
`tests/search/provider-coverage.test.ts:20` asserts exactly that. The only code
that ever sets a quota is `search/gift/orchestrator.ts:46`
(`providerCoverage: 2`). The function's own comment records the failure it was
built for: for "gaming headset microphone" Best Buy had 27 ranked products and
none reached the first 48. So a measured, tested fix exists and never runs for a
normal search, while `search/schemas.ts:117` already accepts 0–10 from callers.
The score that would explain a mixed row is wrong too: `search/ranker.ts:497`
divides by a literal `6` and `:502` prints "of 6 sources" (see *Absorbed R4*
below).

**Proposal.** Default a small quota (2) wherever a plan carries no explicit
`providerCoverage`: in the orchestrator default at `:463`, mirrored into
`createFallbackPlan`'s preferences so the plan records what happened rather than
the call site inventing it. In the same PR, pass
`eligibleProviders.length` into `rankProducts` (`:457`) and use it as the
coverage denominator and the reason string's "of N". Emit the applied quota in
`metadata` so a surprising row can be explained. **Absorbed R4** (retired this
run, see change log): the two halves are one fix — a promotion quota whose score
still divides by six would promote a retailer and then mislabel the result.

**Touch points.**
- `search/orchestrator.ts:457,463,578,706` — default quota, ranker call
- `search/ranker.ts:497,502` — `scoreProduct`/`rankProducts` signature
- `search/planner.ts` — fallback plan preferences
- `search/types.ts` — `metadata.providerCoverage` field
- `tests/search/provider-coverage.test.ts`, `tests/search/ranker.test.ts`, `tests/search/planner.test.ts`

**Acceptance.**
- A full window dominated by one retailer contains at least one result from another eligible retailer, by default.
- `providerCoverage: 0` reproduces today's order exactly.
- The reason text reads "Found at 3 of 8 sources" for an eight-eligible search and "of 2" for `?sources=walmart,ebay`.
- Scores, tie-breakers and the promotion weight are otherwise untouched; tests cover default, explicit quota, opt-out and a single-eligible-provider query.

**Risk.** Promotion can put a slightly dearer item above a cheaper one inside the
window. That is the intended trade, bounded by the quota, but it changes what
shoppers see first — the metadata field is what makes that answerable.

### R16 — Separate "feature not stated" from "feature absent" (Size S · confidence high · status proposed)

**Problem.** `getFeatureFacets` (`lib/filters.ts:371`) counts the mined tags, and
`matchesProductFilters` keeps a product only when its `features` array contains
the selected tag (`:126-128`). Tags exist only where a payload stated them, and
that coverage is uneven: Target's catalog carries no description at all, Etsy
descriptions are truncated at `MAX_DESCRIPTION_LENGTH` (`search/attributes.ts`),
Shopify has only `metadata.top_features`, and a spec table absent from one
retailer means its offer has fewer tags. So selecting "Self-emptying" silently
drops offers whose retailer never mentioned it, while the facet's count (say 4)
reads as "four offers have this" rather than "four of thirty-seven said so".
For a product whose promise is honest comparison, "didn't say" and "doesn't have"
must not look the same.

**Proposal.** Carry a denominator with the facet — `FacetValue`
(`lib/filters.ts:192`) gains `stated`/`total` for features — render it as
"4 of 37", and when a feature filter is active show an informational line plus a
one-click "include offers that didn't state it". Keep today's exclusion as the
default so no existing behaviour or test changes; persist the opt-in in the URL
beside the other filter keys. Apply the same denominator to merchant facets
(`:344`), where the denominator is the Shopify subset rather than the whole set.

**Touch points.**
- `lib/filters.ts` — `FacetValue` (192), `getFeatureFacets` (371), `matchesProductFilters` (126-132), `countActiveFilters` (201)
- `lib/search-url.ts` — one boolean filter key, round-tripped like `:88-89,254-258`
- `components/SearchFilters.tsx:436-470` — facet row copy and the opt-in
- `components/ResultsHeader.tsx` — state the shown/total split when a feature is selected
- `tests/lib/filters.test.ts`, `tests/search/search-url.test.ts`
- `scripts/discovered-filters-check.mjs` — assert the denominator and the opt-in

**Acceptance.**
- A feature facet reports how many of the current products stated it and how many could not.
- Toggling the opt-in restores the offers that never stated the feature, labelled as such, and survives a reload via the URL.
- Default behaviour is byte-identical to today for a fixed result set.
- A product with no `features` array is never presented as lacking a feature it was never asked about.
- The browser check proves the denominator and the opt-in against a live response.

**Risk.** A second axis muddies "N filters active" and the empty state; keep the
opt-in out of the active-filter count and never let it look like a product claim.

### R15 — Cache retailer results, rank per request (Size M · confidence high · status proposed)

**Problem.** `buildSearchCacheKey` (`search/cache.ts:42-58`) hashes the entire
request, including `p: request.preferences` at `:46`. Since `70c0209` the taste
vector travels in preferences on every personalised search
(`hooks/useIntelligentSearch.ts:280-283`), so each shopper's cache key is unique
and changes after every vote; `defaultSearchCache` is a 200-entry process-local
LRU. The cache therefore stores *post-ranking* responses that almost never hit
for personalised shoppers, while what is actually expensive — the provider
fan-out and normalization — is identical for everyone asking the same query.
`providerCoverage` and suppression also change the window, so even the same
shopper's entries multiply.

**Proposal.** Split the cache at the retrieval seam: cache normalized,
entity-resolved **candidate products** keyed by query + destination + variant +
eligible provider set + browser-provider presence (never by preferences, plan
weights or taste), with a short TTL; then run filter, taste affinity,
suppression, coverage and ranking per request over those candidates. Keep the
existing response cache only for requests that carry no preferences/plan, or
drop it. This also makes R13's cross-instance store useful, because the
retrieval payload is shopper-independent.

**Touch points.**
- `search/cache.ts` — new candidate-cache key/serializer; retire preferences from it
- `search/orchestrator.ts:570,627,651,693,793` — read/write at the post-entity-resolution seam
- `search/types.ts` — a small `CachedCandidates` shape if needed
- `tests/search/cache.test.ts`, `tests/search/orchestrator*` — two taste vectors, one fan-out

**Acceptance.**
- Two requests with different `taste` vectors and the same query/provider set perform one provider fan-out and produce different orderings.
- The candidate cache key contains no `preferences`, `taste` or plan weights.
- A personalised request never receives another shopper's ranked response.
- Cache hits still report `metadata.cacheHit` and `Server-Timing`; TTL expiry and failures are not cached.

**Risk.** A stale candidate can carry an expired price; keep the TTL short
(≤5 minutes, as today) and re-run price filters per request. Do not cache a
provider error as an empty candidate set — an unreachable retailer must stay
unreachable, not become "no matches".

### R9 — Add a CI gate, and a home for the browser checks (Size S · confidence high · status proposed)

**Problem.** `.github/workflows/` contains only `update-target-index.yml` and
`update-trends.yml`, both scheduled data jobs; there is no workflow on push or
pull request. `npm test`, `npx tsc --noEmit` and the lint delta are enforced by
whoever remembers. Documentation is already behind: `AGENTS.md:46` records
1,016 tests / 72 files, `README.md:214` records 107 tests / 13 files, and the
tree holds 85 test files. Seventeen browser checks in `scripts/` encode
personalisation, local-model, saved-search, saved-search-editing, store-picker,
attribute and filter regressions but have no npm script, no runner and
macOS-only Chromium fallbacks. Five `scripts/tmp-*.mjs` probes are untracked in
the working tree — the directory has become the scratch space as well as the
test suite.

**Proposal.** Add a `ci.yml` on push and pull request: `npm ci`,
`npx tsc --noEmit`, `npm test`, and ESLint compared against a committed baseline
so only new errors fail. Use Node 22 for the job; leave the Netlify build pinned
at 20. Move the browser scripts under `tests/e2e/` behind a
`playwright.config.ts` and an opt-in `npm run check:browser` job that starts
`next dev` and resolves Chromium from Playwright, not a hardcoded macOS path.
Delete the `tmp-*` probes rather than moving them, and add `scripts/tmp-*` to
`.gitignore` so the next probe does not land in a PR.

**Touch points.**
- `.github/workflows/ci.yml`
- `scripts/lint-baseline.json` (or an ESLint formatter that emits counts)
- `tests/e2e/` + `playwright.config.ts` (moved from `scripts/*.mjs|*.cjs`)
- `package.json` — `check:browser`
- `.gitignore` — `scripts/tmp-*`
- `AGENTS.md` — replace "no CI" with the gate description and a real test count

**Acceptance.**
- A PR that breaks a test, adds a lint error or a type error fails; an untouched PR passes.
- The browser job runs the existing scenarios headlessly against a dev server on Linux.
- Runtime stays within a few minutes with the npm cache enabled.
- The check names appear on the PR.
- No `scripts/tmp-*` file can be committed.

**Risk.** A full typecheck and a dev-server boot are slow cold; cache `~/.npm`
and Next's cache, keep the browser job non-blocking at first, and never run
`next build` in the gate.

### R7 — Map eBay aspect identifiers into entity resolution (Size S · confidence high · status proposed)

**Problem.** `search/entity-resolution.ts` merges offers on exact `gtin`, `upc`,
`ean` and brand-scoped `mpn` at high confidence. Walmart, Best Buy, Shopify,
Amazon and Lowe's adapters populate `canonicalProductHints`
(`search/providers/adapter.ts:169,275,691,1089,1298`), but the eBay adapter
(`:518`) does not, even though `types/ebay.ts:103,110` types `gtin` and `epid`
and `capabilities.ts` advertises `supportsGTINLookup: true`. Every eBay offer is
therefore title-matched. Since `1495d9f` the adapter already parses
`item.localizedAspects` into specifications (`:564`), and eBay publishes
`GTIN`/`UPC`/`MPN` as aspects on many listings — so the data is being read and
then dropped one layer above identity resolution.

**Proposal.** Promote `gtin`/`upc`/`ean`/`mpn` rows out of the parsed
specifications into `canonicalProductHints`, alongside `item.gtin`/`item.epid`
when the type carries them, and pass a plan-carried GTIN as the `gtin` parameter
`lib/ebay.ts:181,188` already supports. Add a fixture where an eBay listing and
a Best Buy listing share a UPC.

**Touch points.**
- `search/providers/adapter.ts:518-570` — eBay adapter, `canonicalProductHints`
- `search/attributes.ts` — spec rows to hints (reuse the existing label parsing)
- `lib/ebay.ts` — request params (already support `gtin`, `epid`)
- `tests/search/entity-resolution.test.ts`, `tests/search/ebay-provider.test.ts`

**Acceptance.**
- Two offers with the same GTIN from eBay and another retailer merge at `high` confidence with method `gtin`.
- A GTIN-scoped plan sends the `gtin` parameter instead of a keyword query.
- An aspect-derived identifier is never invented: a listing with no such row keeps title matching.
- Existing eBay adapter tests still pass.

**Risk.** A GTIN can identify a parent product across variants; rely on the
existing model/generation vetoes and keep title matching as the fallback.

### R6 — Put a trust boundary on event ingest (Size M · confidence high · status proposed)

**Problem.** `app/api/events/route.ts:53` validates a batch of up to 100 events
and immediately calls `recordBanditOutcomes` on the fresh ones.
`outcomeFromEvents` trusts whatever `armId` and `count` the client sent (`count`
up to 100 per event, `types/events.ts:68`), and there is no origin check, no
per-session rate limit and no comparison against the decision the server pinned
in `search/recommendations/store.ts:loadDecision`. Forged clicks move the
posteriors that pick home-row leads, and the log is append-only, so the poison
persists across rebuilds.

**Proposal.** Split ingest into "log" and "learn": always append the validated
batch (the log is the source of truth), but derive bandit outcomes server-side
from the pinned decision for that `sessionId`/`rowId` — accept an event only if
it matches an arm the server actually served, clamp `count` to the impression
size that was served, and ignore events older than the decision window. Add an
origin/referer check plus a generous per-session ingest limit.

**Touch points.**
- `app/api/events/route.ts:53-75` — order of append vs. learn
- `search/recommendations/bandit-service.ts:162-176` — `outcomeFromEvents`
- `search/recommendations/store.ts` — decision lookup by session/row
- `types/events.ts:55-75` — schema tightening
- `tests/search/` — bandit-service tests with a forged arm and an oversized count

**Acceptance.**
- An event naming an arm the server did not serve does not change any posterior.
- `count` above the served impression size is clamped, not trusted.
- A cross-origin POST is rejected, while a same-origin batch with a bad event still returns 202/400 per today's contract.
- A rebuild from the log reproduces the same posteriors as the incremental path.
- Unit tests cover forged arm, oversized count, stale session and the happy path.

**Risk.** Legitimate events can arrive after a decision expires (a long-lived
tab); widen the window generously rather than dropping honest clicks, and never
fail the client when learning is skipped.

### R13 — Share hot home/deals payloads across instances (Size M · confidence medium · status proposed)

**Problem.** Each home load issues five Walmart queries, five Shopify Global
Catalog queries and the Best Buy recommendation feeds (`app/api/trending/route.ts`,
no cache mentions in the file at all), serialized behind retailer rate limits, on
a serverless host where every instance repeats the work. `/deals` has the same
shape: a 30-day snapshot store but a live merchant-markdown fetch per request.
Nothing is shared between instances, so the marginal cost of a home page view is
a full retailer round.

**Proposal.** Put the trending/deals payloads behind the same
`lib/snapshot-store.ts` driver abstraction with a short TTL (60-120s) and a
single-flight lock, so one instance refreshes while others serve the last good
payload. Reuse `lib/deadline.ts` so a slow store degrades to a live fetch rather
than an error. Keep personalisation out of the shared payload — rows are shaped
per request today and must stay that way.

**Touch points.**
- `app/api/trending/route.ts`, `app/api/deals/route.ts`
- `lib/snapshot-store.ts`, `lib/deadline.ts`
- `netlify/functions/` if a warm job is the better place for the refresh
- `tests/lib/` — TTL, single-flight and store-unavailable fallback

**Acceptance.**
- Two cold instances serving the same trending request perform one retailer refresh, not two.
- A stale-but-fresh-enough payload is served with an age header; expiry triggers one refresh, not a stampede.
- Store unavailability degrades to today's live path.
- No taste/preferences field enters the shared payload.

**Risk.** Shared rows can lag a merchant's real price by the TTL; keep it under
two minutes and never share anything personalised.

### R5 — Rate limit and budget-guard the public API (Size M · confidence medium · status proposed)

**Problem.** `netlify.toml:10,20,26` sets `Access-Control-Allow-Origin = "*"` on
the API routes, and nothing limits how often an anonymous caller can hit
`/api/search`, `/api/explore`, `/api/gift/ideas` or `/api/trending`. Each request
fans out to up to eight adapters with metered keys (Amazon Associates, eBay,
Lowe's, Etsy); a script can burn a day's quota in minutes. There is no
`lib/rate-limit.ts` in the tree.

**Proposal.** Add a token-bucket limiter keyed on a coarse client key (hashed IP
+ route), stored through the existing snapshot-store driver pattern, returning
`429` with `Retry-After` on the expensive routes. Cache hits bypass the limiter.
Add a per-provider budget counter that refuses to fan out once a configured
daily call budget is spent, and narrow CORS to the app origins.

**Touch points.**
- new `lib/rate-limit.ts` on top of the `lib/snapshot-store.ts` driver pattern
- `app/api/search/route.ts`, `app/api/explore/route.ts`, `app/api/gift/ideas/route.ts`, `app/api/deals/route.ts`, `app/api/trending/route.ts`
- `netlify.toml` — narrow CORS to the app origins
- `tests/lib/` — limiter tests with a fake clock

**Acceptance.**
- N+1 requests in a window return 429 with `Retry-After`; a cache hit is never limited.
- Limits are per client key and configurable by env with a documented default.
- CORS no longer allows arbitrary origins on state-changing routes.
- A spent provider budget returns a per-retailer "unavailable" status rather than an empty result set.
- Unit tests cover bucket refill, eviction and store-unavailable fallback.

**Risk.** Serverless client-key attribution (NAT, shared IPs) is blunt; choose
generous defaults and never key on a client-supplied session id.

### R10 — Docs truth pass, including three new integration notes (Size M · confidence high · status proposed)

**Problem.** `cd97620` removed Costco from the docs and deleted
`COSTCO_INTEGRATION.md`, and `README.md:44` now says Target is disabled — so part
of this item is done. The rest still contradicts the tree: `README.md:214` says
"107 tests across 13 test files" (85 test files exist; `AGENTS.md:46` says 1,016
tests / 72 files); the provider table at `README.md:100-110` lists Walmart, Best
Buy, Target, eBay, Shopify and Back Market and omits Etsy, Amazon and Lowe's
entirely; `README.md:93` says the availability registry "is currently empty"
while `search/providers/availability.ts:46` disables Target; `DEPLOYMENT.md`
documents neither `ETSY_API_KEY`/`AMAZON_*`/`LOWES_*` nor the Blobs/state
configuration; `public/manifest.json:9` still says "Walmart, Best Buy, Target,
and eBay"; `lib/filters.ts:262` still lists Costco as a major retailer;
`README.md:275` still names the orphaned `ProductResultCard`; and
`AMAZON_INTEGRATION.md`/`ETSY_INTEGRATION.md` do not exist. Nothing documents
product-attribute mining, discovered filters, saved-search editing or the store
picker.

**Proposal.** One documentation PR plus a one-line data fix: regenerate the
provider table from `search/providers/capabilities.ts`, replace hardcoded counts
with a pointer to `npm test`, add the missing routes and directories, extend
`DEPLOYMENT.md` with the new credentials and state variables, fix the manifest
description and the stale Costco comment, and write the three integration notes
(Amazon, Etsy, Lowe's) in the existing `EBAY_INTEGRATION.md` format (auth, rate
limits, fields returned, known gaps). Document how attributes are mined, which
fields each provider publishes structurally, and how feature/store filters and
saved-search brand memory are derived.

**Touch points.**
- `README.md`, `DEPLOYMENT.md`, `public/manifest.json`
- `AMAZON_INTEGRATION.md`, `ETSY_INTEGRATION.md`, `LOWES_INTEGRATION.md` (new)
- `docs/architecture.md` — API route table, attribute pipeline and state section
- `AGENTS.md` — commands table, directory map, provider list
- `lib/filters.ts:262` — drop the retired chain from `MAJOR_RETAILERS`

**Acceptance.**
- No document states a test count or provider list that the tree contradicts.
- Every route under `app/api/` appears in the architecture table.
- The three integration docs match the clients' actual parameters and caps.
- The availability section names Target and links the reason.
- No doc or code comment still names Costco as an active or edge-blocked provider.

**Risk.** Docs drift again; R9 can host a cheap route/link check, but avoid
change-detector tests that read prose.

### R8 — Measure the WebLLM planner instead of asserting it (Size M · confidence medium · status proposed)

**Problem.** `4bf152c` fixed the worst part: `lib/webllm/capability.ts` gates the
~0.9 GB download behind an explicit action and page load only warms cached
weights (`lib/webllm/client.ts:4-9`). But the real adapter is still selected
whenever WebGPU exists (`:28-34`), and there is no measured comparison against
the deterministic planner. `SearchMetadata.plannerSource` is populated
(`search/orchestrator.ts:107-120`), but `plannerModelId` is declared at
`search/types.ts:475` and set nowhere, so a response cannot say *which* model
planned it. There is no `evals/` directory at all.

**Proposal.** Add `evals/planner/` with ~40 labelled queries (constraints,
criteria weights, query variants) and a runner that reports fallback-vs-real
plan agreement and downstream result overlap. Gate the real adapter behind "eval
parity or better", populate `plannerModelId` from the adapter, and keep the
lazy-download policy.

**Touch points.**
- `evals/planner/` — fixtures + runner
- `lib/webllm/client.ts`, `lib/webllm/real-adapter.ts` — gate flag and model id
- `search/types.ts:475`, `search/orchestrator.ts` — populate `plannerModelId`
- `components/WebLLMStatus.tsx` — show the active planner/model
- `README.md`, `AGENTS.md`

**Acceptance.**
- `npx tsx evals/planner/run.ts` prints a score table for both planners and exits non-zero below threshold.
- Real planning is only auto-enabled when the eval passes.
- Every response records `plannerSource` and, when WebLLM ran, `plannerModelId`.
- The client docstring matches the constructor's behaviour.

**Risk.** The model download is large and WebGPU availability is uneven; keep
initialisation lazy, user-visible, and never on the critical path.

### R12 — Split the 1,488-line provider adapter module (Size L · confidence high · status proposed)

**Problem.** `search/providers/adapter.ts` is 1,488 lines: eight server adapters,
shared money/error helpers, condition mapping and the registry in one file. It
has not grown since Run 5, but any provider change — the eBay hint mapping in R7,
for instance — lands in a diff surrounded by unrelated retailers, so reviewers
cannot see the blast radius.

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

**Next 2 weeks** — cheap, visible, low-risk: R17 (a saved search must not blame
the retailer for the shopper's filter, and must not retry on it), R1 (stop the
double fetch), R2 (retire the GET path — this is also what makes the retry loop
cheap), R14 (turn coverage on and fix its denominator), R9 (CI gate), R7 (eBay
identity from the aspect table it now parses), R16 (state the feature facet
denominator). Together they remove duplicated provider spend, make three labels
truthful, restore a built-and-tested ranking behaviour, and stop a mined filter
from reading as a product claim.

**Next 1-2 months** — structural: R15 (retrieval cache so personalisation stops
defeating caching), R13 (shared home/deals payloads), R6 (event trust boundary),
R5 (rate limits and budget guard), R10 (docs truth pass, now also carrying the
attribute, filter-discovery, saved-search-editing and store-picker
documentation). Land R15 before R13: caching personalised responses at the top
layer would bake in the fragmentation. R10 can run in parallel because it is
documentation.

**Later** — bigger bets that need measurement or distribution: R8 (planner eval
and honest gating), R12 (adapter split, ideally before the next provider is
added). Also later, and not yet a proposal: bound event-log growth (prune day
files past the 30-day lookback) once the hourly rebuild's read time is
measurable; and revisit extension onboarding once distribution is decided.

## Explicitly not doing

- **Re-enabling Target or working around PerimeterX.** Every route to price was
  measured and closed; the catalog is parked, not deleted
  (`search/providers/availability.ts:46-56`). Revisit only with licensed data.
- **Bringing back Costco.** It was removed end-to-end in `43eafdd`, `e202f75`
  and `cd97620`; the cookie-session design is gone with it.
- **Server-side scraping or a proxy pool for Back Market.** The user's-browser
  boundary is the design, not a shortcut (`extension/README.md`).
- **Moving planning to a server-side LLM.** WebLLM is progressive enhancement;
  `search/planner.ts` must always suffice.
- **Letting a model influence final rank.** `search/ranker.ts` stays
  deterministic: taste is an explicit, sanitised, capped additive term
  (`search/ranker.ts:308-329`), never a model score.
- **Learning a retailer preference.** `bb5d391` made this a rule: votes record
  product type, brand and price band; retailer choice is the shopper's filter.
- **Accounts, a server cart, or a database of shoppers.** The cart is
  client-side; gift profiles, saved searches and the taste ledger stay in the
  browser and only a derived, clamped vector rides along with a search request.
- **Publishing the extension to the Chrome Web Store this cycle** (review and
  listing ownership are unresolved).
- **Wholesale cleanup of the pre-existing lint backlog.** Gate new errors (R9),
  do not rewrite the backlog.
- **An ML product-type classifier for rows.** `search/product-type.ts` stays a
  deterministic, ordered keyword table; `other` is a valid answer.
- **Letting a model decide what a product is.** Brand, specs and feature tags are
  parsed by deterministic rules in `search/attributes.ts`; no LLM writes an
  attribute, and a first word is never a brand.
- **Multi-currency and non-US storefronts.** Every provider is configured for
  `US`; Etsy and Amazon are requested in USD deliberately.
- **A second saved-search section per retailer.** The store picker's whole point
  (`3345763`) is that retailers and Shopify merchants are one question; do not
  re-split them into two lists.

## Open questions

- Which host is production — Netlify, Vercel, or both? `netlify.toml` owns the
  app build and CORS; `vercel.json` now owns one cron
  (`rebuild-covisitation`). It decides whether R5/R13 use Blobs or another
  shared store.
- Does anything outside this repository call GET `/api/search` (the extension,
  a saved client, docs)? If not, R2 can collapse it to the ranked shell outright.
- Should saved-search refresh revalidate all six entries on app open, or only
  entries past `TRACKED_REVALIDATE_MS`? Today it is per-component mount, two at a
  time, with two retries per empty row.
- Should a row's own filters be applied at the provider (a brand is a real query
  parameter at several retailers) instead of after the fetch? That would make
  R17's filter-caused empty rare instead of merely honest.
- Should a discovered feature filter narrow the fetched window (today) or become
  a provider-level query, and is "include offers that didn't state it" the right
  default once the denominator is visible?
- When two retailers of one merged product disagree on a spec ("Mop Type:
  Roller" vs "Spinning"), does the modal show the primary offer's value, a
  majority, or a conflict marker? `search/entity-resolution.ts:330-343` keeps
  the first and drops the rest today.
- What should the default `providerCoverage` be — and should it be a shopper
  control ("show more retailers") rather than a hidden default?
- Should a personalised search be allowed to influence a shared cache at all, or
  is R15's "retrieve once, rank per request" the permanent architecture?
- What is the standing of the Amazon Associates account (3 qualifying sales in
  180 days), eBay's Deals API approval, and the Lowe's Product Catalog quota?
  All three bound how deep the deals feed and page depth can be.
- How long should the behavioural event log be retained — 30, 60 or 90 days —
  and is per-day deletion enough, or does co-visitation need a monthly rollup?
- Who owns the extension's distribution and store listing, and is a signed
  self-hosted build acceptable in the meantime? (Blocks any onboarding work.)

## Change log

| Date | Run | Change |
|------|-----|--------|
| 2026-12-07 | 1 | initial roadmap |
| 2026-12-08 | 2 | refreshed to `a9a6e0d`; no proposal shipped since Run 1; added R14 (retailer coverage is off for normal searches); widened R13 to the uncached home-row fan-out; recorded event-log retention as a tension |
| 2026-12-09 | 3 | refreshed to `cf5bbbc`; no proposal shipped in this window (the six commits are personalisation, Lowe's and a deals fix); re-confirmed `ensureProviderCoverage` still receives `?? 0` at `search/orchestrator.ts:506`; added R15 (taste vector in the cache key defeats result caching); raised R3/R4/R10/R12 evidence after Lowe's became the ninth searchable retailer; moved R13's search half into R15; dropped R11 (extension onboarding) to 14 active until distribution is decided |
| 2026-12-10 | 4 | refreshed to `09ce62d`; no proposal shipped in this window (12 commits: Costco removal, personalisation hardening, saved searches, Shopify external brands, lazy WebLLM); Costco gone end-to-end so the retailer count is eight and R4/R14/R5/R10 evidence was rewritten; re-confirmed `ensureProviderCoverage` still `?? 0` at `search/orchestrator.ts:463`; re-scoped R2 to cover the six saved-search GET refreshes; noted the uncommitted product-attributes work (`search/attributes.ts`) as in-flight and not proposed |
| 2026-12-11 | 5 | refreshed to `5c6fb43`; the product-attributes work landed (6297ccf, 1495d9f, 7165c52, 151281e, a1bf82c, 4ab99ce) plus filter discovery (d34bff4, 5c6fb43) — no roadmap item shipped by those commits. Dropped R3: `lib/retailer.ts` is now the registry every live card uses, and the five-provider map survives only in `components/ProductResultCard.tsx`, which nothing imports. Added R16 (a feature facet must say who never stated the tag); narrowed R7 to promoting the `localizedAspects` identifiers eBay now parses; re-verified `providerCoverage ?? 0` at `search/orchestrator.ts:463`, `/6` at `search/ranker.ts:497`, the double fetch at `EmporikaApp.tsx:202-206` and the taste-in-cache-key at `search/cache.ts:46`; counts now 83 test files and 13 browser checks, adapter 1,488 lines |
| 2026-12-12 | 6 | refreshed to `587d157` (working tree dirty: the vote-narration fix is in flight, plus five untracked `scripts/tmp-*` probes). Five commits landed since Run 5: in-place saved-search editing with brand memory (40f2645, 2ce6e08, `components/EditTrackedSearchDialog.tsx`), the empty-row retry after a Walmart 429 (a2d312a), the one-section store picker with isolate/toggle pills (3345763) and its browser check (587d157) — **no roadmap item shipped by them**. Added R17: a saved search's own brand/price filter empties the row, the UI calls it a retailer outage and spends two extra fan-outs on it (`components/TrackedSearches.tsx:151-160`, `lib/tracked-searches.ts:391`). Folded R4 into R14 — the promotion quota and the `/6` coverage denominator are one fix and one PR — and retired the R4 ID. Re-verified, unchanged: `providerCoverage ?? 0` at `search/orchestrator.ts:463`, `/ 6` at `search/ranker.ts:497`, the double fetch at `EmporikaApp.tsx:195-210`, taste in the cache key at `search/cache.ts:46`, no `canonicalProductHints` in the eBay adapter, no `ci.yml`, CORS `*`, and the README/AGENTS/manifest claims. Counts now 85 test files, 17 browser checks, adapter 1,488 lines, GET route 469 lines |
