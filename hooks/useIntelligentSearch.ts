'use client';

// ── Intelligent search hook ────────────────────────────────────────────
//
// Stream-first search flow: tries SSE progressive results
// (POST /api/search?stream=1) and falls back to the batched POST when the
// stream ends without a `final` event (proxies that buffer SSE, aborts).
// WebLLM initialization stays non-blocking and only enhances later searches.

import { useState, useCallback, useRef, useEffect } from 'react';
import type {
  SearchApiResponse,
  SearchStatus as SearchStatusType,
  SearchSort,
  ShopperPreferences,
  RankedProduct,
  ProviderId,
  SearchMetadata,
} from '@/search/types';
import { getWebLLMClient } from '@/lib/webllm/client';
import { errorDetail, localAIError, type LocalAIError } from '@/lib/webllm/status';
import type { LocalAIPolicy } from '@/lib/webllm/capability';
import {
  sanitizeSearchArgsForUi,
  sanitizeShoppingPlanArgsForUi,
  toolCallToSearchRequest,
  type FunctionGemmaToolCall,
} from '@/lib/webllm/functiongemma';
import { shoppingPlanToSearchRequest } from '@/lib/queryPlanner/adapter';
import { fallbackParseShoppingPlan } from '@/lib/queryPlanner/parser';
import { derivePreferences, loadLearnedProfile, mergePreferences } from '@/lib/learning';
import { compactVector } from '@/lib/taste/ledger';
import { tasteVectorSnapshot } from '@/lib/taste/client';
import type { RetailerSource } from '@/types/unified';
import { BROWSER_PROVIDER_IDS } from '@/search/browser-providers';
import { isProviderDisabled } from '@/search/providers/availability';
import { requestBrowserResults } from '@/lib/extension-bridge';
import { withTargetCorpus } from '@/lib/target-corpus-provider';

export type { SearchStatusType, SearchApiResponse };

/**
 * How many ranked results to request per search. The server caps at 120
 * (schema limit); the UI paginates this list locally so we never re-hit
 * retailer APIs just to show the next page.
 */
const MAX_RESULTS = 120;

/**
 * How many results a store-scoped request asks for. Same cap as a normal
 * search, for the same reason: the catalog answers a scoped question with a
 * blend of storefronts, so the cap is what decides how much of the store's own
 * shelf survives — at 50 the store held 10 of the rows, at 120 it held 49
 * (measured 2026-12-13).
 */
const STORE_RESULT_LIMIT = MAX_RESULTS;

export interface IntelligentSearchState {
  response: SearchApiResponse | null;
  isLoading: boolean;
  /** True while progressive (partial) results are shown and providers are still running. */
  streaming: boolean;
  query: string;
  webllmStatus: {
    status: 'idle' | 'loading' | 'ready' | 'fast' | 'error' | 'disabled';
    progress: number;
    error?: string;
  };
  aiEnabled: boolean;
  /**
   * Structured tool call produced by the local Qwen parser for the
   * current request, when one was used. Null means the existing deterministic
   * server planner handled the search (no WebGPU / model not ready / fallback).
   */
  parsedQuery: {
    query: string;
    tool: FunctionGemmaToolCall['tool'];
    arguments: Record<string, unknown>;
    elapsedMs: number;
    source: 'qwen' | 'functiongemma' | 'fallback';
  } | null;
  /**
   * What this device may do with the ~570 MB on-device model. `null` until
   * the first capability probe resolves.
   */
  localAI: LocalAIPolicy | null;
}

export interface LocalQueryCallOutcome {
  call: FunctionGemmaToolCall;
  elapsedMs: number;
  raw: string;
  source: 'qwen' | 'functiongemma' | 'fallback';
  error?: LocalAIError;
}

interface StreamPartialFrame {
  results: RankedProduct[];
  providersDone: ProviderId[];
  providersPending: ProviderId[];
  totalCandidates: number;
}

function errorResponse(query: string, message: string): SearchApiResponse {
  return {
    status: 'error' as SearchStatusType,
    query,
    metadata: {
      plannerSource: 'fallback',
      providersSearched: [],
      providersFailed: [],
      providersUnavailable: [],
      totalCandidates: 0,
      entityResolutionCounts: { highConfidence: 0, mediumConfidence: 0, lowConfidence: 0, unmatched: 0 },
      filtersApplied: [],
      timingMs: { planning: 0, search: 0, entityResolution: 0, ranking: 0, total: 0 },
    },
    error: message,
  };
}

function partialMetadata(frame: StreamPartialFrame): SearchMetadata {
  return {
    plannerSource: 'fallback',
    providersSearched: frame.providersDone,
    providersFailed: [],
    providersUnavailable: [],
    totalCandidates: frame.totalCandidates,
    entityResolutionCounts: { highConfidence: 0, mediumConfidence: 0, lowConfidence: 0, unmatched: 0 },
    filtersApplied: [],
    timingMs: { planning: 0, search: 0, entityResolution: 0, ranking: 0, total: 0 },
  };
}

export function useIntelligentSearch() {
  const [state, setState] = useState<IntelligentSearchState>({
    response: null,
    isLoading: false,
    streaming: false,
    query: '',
    webllmStatus: { status: 'idle', progress: 0 },
    aiEnabled: true,
    parsedQuery: null,
    localAI: null,
  });

  const abortRef = useRef<AbortController | null>(null);
  const client = getWebLLMClient();

  /**
   * Warm the local model. Without `allowDownload` this only loads weights that
   * are already cached — the download itself must come from a user tap, because
   * 0.9 GB is not something a page may start on its own (it crashed Safari on
   * an iPhone).
   */
  const reportLocalError = useCallback((error?: LocalAIError) => {
    if (!error || error.code === 'aborted') return;
    setState(s => ({
      ...s,
      webllmStatus: { status: 'error', progress: 0, error: error.message },
    }));
  }, []);

  const warmWebLLM = useCallback(async (options?: { allowDownload?: boolean }) => {
    setState(s => ({ ...s, webllmStatus: { status: 'loading', progress: 0 } }));

    try {
      await client.initialize((progress) => {
        setState(s => ({
          ...s,
          webllmStatus: { status: 'loading', progress },
        }));
      }, options);

      const status = await client.getStatus();
      const localAI = await client.getCapabilities();
      if (status.available) {
        setState(s => ({
          ...s,
          localAI,
          webllmStatus: { status: 'ready', progress: 1 },
        }));
        return;
      }

      let error: LocalAIError;
      const blocked = client.blockedReason;
      if (status.error) {
        error = localAIError('init-failed', status.error);
      } else if (
        blocked === 'webgpu' ||
        blocked === 'memory' ||
        blocked === 'data-saver' ||
        blocked === 'download-needed'
      ) {
        error = localAIError(blocked);
      } else if (!localAI.supported) {
        error = localAIError(
          localAI.reason === 'memory'
            ? 'memory'
            : localAI.reason === 'data-saver'
              ? 'data-saver'
              : 'webgpu'
        );
      } else if (!localAI.modelCached) {
        error = localAIError(localAI.reason === 'data-saver' ? 'data-saver' : 'download-needed');
      } else {
        error = localAIError('not-ready');
      }

      setState(s => ({
        ...s,
        localAI,
        webllmStatus: { status: 'error', progress: 0, error: error.message },
      }));
    } catch (error) {
      let localAI: LocalAIPolicy | null = null;
      try {
        localAI = await client.getCapabilities();
      } catch {
        localAI = null;
      }
      const failure = localAIError('init-failed', errorDetail(error));
      setState(s => ({
        ...s,
        ...(localAI ? { localAI } : {}),
        webllmStatus: { status: 'error', progress: 0, error: failure.message },
      }));
    }
  }, [client]);

  // Probe the device once. Cached weights are warmed silently (no network);
  // everything else waits for the shopper to ask for it.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const localAI = await client.getCapabilities();
      if (cancelled) return;
      await Promise.resolve();
      if (cancelled) return;
      setState(s => {
        const next = { ...s, localAI };
        if (!localAI.supported) {
          const reason = localAI.reason === 'memory' ? 'memory' : 'webgpu';
          next.webllmStatus = {
            status: 'error',
            progress: 0,
            error: localAIError(reason).message,
          };
        } else if (localAI.reason === 'data-saver') {
          next.webllmStatus = {
            status: 'error',
            progress: 0,
            error: localAIError('data-saver').message,
          };
        }
        return next;
      });
      if (localAI.autoWarm) void warmWebLLM();
    })();
    return () => {
      cancelled = true;
    };
  }, [client, warmWebLLM]);

  /** Explicit opt-in from the "enable on-device AI" control. */
  const enableLocalAI = useCallback(() => warmWebLLM({ allowDownload: true }), [warmWebLLM]);

  /**
   * Resolve the local model's plan for a query. The on-device model is used
   * whenever WebGPU can run it: a cached model is warmed, an in-flight load is
   * waited for, and the parse is retried rather than silently skipped. Only a
   * concrete failure (unsupported WebGPU, missing download, engine error,
   * timeout, invalid output) falls back to the deterministic planner — and
   * that failure is recorded in `webllmStatus.error` so the UI can say why.
   */
  const resolveLocalParse = useCallback(
    async (query: string, signal?: AbortSignal): Promise<LocalQueryCallOutcome> => {
      const buildFallback = (error?: LocalAIError): LocalQueryCallOutcome => ({
        call: {
          tool: 'plan_shopping_search',
          arguments: fallbackParseShoppingPlan(query),
        },
        elapsedMs: 0,
        raw: error ? `fallback:${error.code}` : 'fallback',
        source: 'fallback',
        ...(error ? { error } : {}),
      });
      const fail = (error: LocalAIError): LocalQueryCallOutcome => {
        reportLocalError(error);
        return buildFallback(error);
      };

      if (!client.isEnabled()) return fail(localAIError('disabled'));

      const policy = await client.getCapabilities();
      if (!policy.supported) {
        const code =
          policy.reason === 'memory'
            ? 'memory'
            : policy.reason === 'data-saver'
              ? 'data-saver'
              : 'webgpu';
        return fail(localAIError(code));
      }

      const initialStatus = await client.getStatus();
      if (!initialStatus.available && initialStatus.state !== 'loading') {
        if (policy.modelCached) {
          // Weights are already on disk: warm them now, without network.
          await client.initialize();
        } else if (!client.isInitializing()) {
          // The download is opt-in from LocalAIButton; a search must not start
          // it silently. Say so instead of pretending the model ran.
          return fail(
            localAIError(policy.reason === 'data-saver' ? 'data-saver' : 'download-needed')
          );
        }
      }
      if (client.isInitializing()) await client.waitForInitialization();

      const status = await client.getStatus();
      if (!status.available) {
        const blocked = client.blockedReason;
        if (
          blocked === 'webgpu' ||
          blocked === 'memory' ||
          blocked === 'data-saver' ||
          blocked === 'download-needed'
        ) {
          return fail(localAIError(blocked));
        }
        const detail = status.error ?? status.state;
        return fail(localAIError(status.error ? 'init-failed' : 'not-ready', detail));
      }

      const detailed = await client.parseQueryDetailed(query, signal);
      if (!detailed.ok) {
        if (detailed.error.code === 'aborted') {
          return buildFallback(detailed.error);
        }
        reportLocalError(detailed.error);
        return buildFallback(detailed.error);
      }

      setState(s => ({
        ...s,
        webllmStatus: { status: 'ready', progress: 1 },
      }));
      return {
        call: detailed.parse.call,
        elapsedMs: detailed.parse.elapsedMs,
        raw: detailed.parse.raw,
        source:
          detailed.parse.call.tool === 'plan_shopping_search' ? 'functiongemma' : 'qwen',
      };
    },
    [client, reportLocalError]
  );

  /** Parse before the URL is written so the URL can carry the model's plan. */
  const parseLocalQuery = useCallback(
    async (query: string): Promise<LocalQueryCallOutcome> => resolveLocalParse(query),
    [resolveLocalParse]
  );

  /** Batched POST search (fallback when streaming is unavailable). */
  const runBatched = useCallback(async (
    payload: Record<string, unknown>,
    signal: AbortSignal,
    query: string,
  ) => {
    const response = await fetch('/api/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });

    if (!response.ok) {
      const error = await response.json();
      setState(s => ({
        ...s,
        isLoading: false,
        streaming: false,
        response: errorResponse(query, error.error || error.details || 'Search failed'),
      }));
      return;
    }

    const data: SearchApiResponse = await response.json();
    setState(s => ({
      ...s,
      isLoading: false,
      streaming: false,
      response: data,
    }));
  }, []);

  /**
   * SSE progressive search. Resolves true once the `final` event lands;
   * any earlier failure (or a stream that ends without `final`) resolves
   * false so the caller can fall back to the batched POST.
   */
  const runStreamed = useCallback(async (
    payload: Record<string, unknown>,
    signal: AbortSignal,
    query: string,
  ): Promise<boolean> => {
    const response = await fetch('/api/search?stream=1', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(payload),
      signal,
    });

    if (!response.ok || !response.body) return false;

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let gotFinal = false;

    try {
      while (!gotFinal) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const frames = buffer.split('\n\n');
        buffer = frames.pop() ?? '';

        for (const frame of frames) {
          let event = '';
          let data = '';
          for (const line of frame.split('\n')) {
            if (line.startsWith('event:')) event = line.slice(6).trim();
            else if (line.startsWith('data:')) data += line.slice(5).trim();
          }
          if (!event || !data) continue;

          if (event === 'partial') {
            const frame = JSON.parse(data) as StreamPartialFrame;
            setState(s => ({
              ...s,
              isLoading: true,
              streaming: true,
              response: {
                status: 'partial_results' as SearchStatusType,
                query,
                results: frame.results,
                metadata: partialMetadata(frame),
              },
            }));
          } else if (event === 'final') {
            gotFinal = true;
            const data_ = JSON.parse(data) as SearchApiResponse;
            setState(s => ({
              ...s,
              isLoading: false,
              streaming: false,
              response: data_,
            }));
          }
          // `provider` events are progress-only; reserved for future UI.
        }
      }
    } finally {
      reader.releaseLock();
    }

    return gotFinal;
  }, []);

  /** Execute an intelligent search. Streams when possible, else batched. */
  const search = useCallback(async (
    query: string,
    preferences?: ShopperPreferences,
    selectedSources?: RetailerSource[],
    destination?: { country: string; postalCode?: string },
    sort?: SearchSort,
  ) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setState(s => ({
      ...s,
      isLoading: true,
      streaming: false,
      query,
      response: null,
      // A new query starts with no interpretation visible; the local parser
      // below fills this in once Qwen returns a validated tool call.
      parsedQuery: null,
    }));

    // ── Local on-device query parser ──
    // Waits for a cached warm-up / in-flight load rather than skipping the
    // model. Deterministic fallback is only returned with a recorded reason
    // when the local engine genuinely cannot answer (see resolveLocalParse).
    if (controller.signal.aborted) return;
    const localOutcome = await resolveLocalParse(query, controller.signal);
    if (controller.signal.aborted) return;
    const parsedCall: FunctionGemmaToolCall = localOutcome.call;
    const parseSource: 'qwen' | 'functiongemma' | 'fallback' = localOutcome.source;
    const parseElapsedMs = localOutcome.elapsedMs;

    // Map the model's validated function arguments onto Emporika's existing
    // SearchRequest/SearchPlan contract. The model only plans — provider
    // federation, deterministic filtering and ranking stay server-side.
    const toolRequest =
      parsedCall?.tool === 'search_products'
        ? toolCallToSearchRequest(parsedCall.arguments, {
            destination,
            sort,
            includedProviders: selectedSources,
            maxResults: MAX_RESULTS,
            originalQuery: query,
          })
        : parsedCall?.tool === 'plan_shopping_search'
          ? shoppingPlanToSearchRequest(parsedCall.arguments, {
              destination,
              sort,
              includedProviders: selectedSources,
              maxResults: MAX_RESULTS,
              originalQuery: query,
            })
          : null;

    const effectiveQuery = toolRequest?.query ?? query;

    if (parsedCall) {
      setState(s => ({
        ...s,
        parsedQuery: {
          query,
          tool: parsedCall.tool,
          arguments:
            parsedCall.tool === 'search_products'
              ? sanitizeSearchArgsForUi(parsedCall.arguments)
              : sanitizeShoppingPlanArgsForUi(
                  parsedCall.arguments as unknown as Record<string, unknown>
                ),
          elapsedMs: parseElapsedMs,
          source: parseSource,
        },
      }));
    } else {
      // Fallback path: no local tool call was produced, so don't leave the
      // previous query's interpretation on screen.
      setState(s => ({ ...s, parsedQuery: null }));
    }

    // Fold deterministic learned signals (e.g. repeatedly chosen brands) under
    // explicit preferences. Explicit choices (including the model's parsed
    // args) always win.
    const learned = derivePreferences(loadLearnedProfile());
    // Explicit thumbs up / down travel with the request so the server ranks
    // with the same taste the cards are scored against locally.
    const taste = compactVector(tasteVectorSnapshot());
    const explicitPreferences = toolRequest?.preferences ?? preferences;
    const preferencesWithSources = {
      ...explicitPreferences,
      ...(selectedSources && !explicitPreferences?.includedProviders
        ? { includedProviders: selectedSources }
        : {}),
    };
    const requestPreferences = {
      ...mergePreferences(preferencesWithSources, learned),
      ...(taste.votes > 0 || Object.keys(taste.types ?? {}).length > 0 ? { taste } : {}),
      maxResults: explicitPreferences?.maxResults ?? preferences?.maxResults ?? MAX_RESULTS,
    };

    // The model never chooses stores: the shopper's selectedSources stay in
    // force regardless of any legacy `retailers` argument in a parsed call.
    const effectiveSources: RetailerSource[] | undefined = selectedSources;

    // Back Market and Target listings are collected in the user's own
    // browser by the extension. Best-effort: no extension → the provider is
    // simply absent from the request and from the eligible set.
    const browserProviders = BROWSER_PROVIDER_IDS.filter(
      (id) =>
        !isProviderDisabled(id) && (!effectiveSources || effectiveSources.includes(id))
    );
    const extensionResults = browserProviders.length
      ? await requestBrowserResults({ query: effectiveQuery, providers: browserProviders })
      : null;

    // When the shopper has opted into the local Target catalog, its results are
    // merged into the same channel the extension uses: retrieval happens in the
    // browser, ranking stays on the server. Without this, Target can only answer
    // the server's precomputed vocabulary, so queries like "samsung 65 inch tv"
    // come back empty even though the catalog holds them.
    const browserResults = await withTargetCorpus(
      extensionResults,
      effectiveQuery,
      effectiveSources
    );

    const payload = {
      query: effectiveQuery,
      destination: toolRequest?.destination ?? destination,
      sort: toolRequest?.sort ?? sort,
      preferences: requestPreferences,
      ...(toolRequest?.candidatePlan ? { candidatePlan: toolRequest.candidatePlan } : {}),
      ...(browserResults ? { browserResults } : {}),
    };

    // Stream first; fall back to batched when the stream dies early.
    // An abort surfaces as a throw — same as the old behavior (no silent fallback).
    let streamed = false;
    try {
      streamed = await runStreamed(payload, controller.signal, query);
    } catch {
      streamed = false;
    }
    if (!streamed && !controller.signal.aborted) {
      await runBatched(payload, controller.signal, query);
    }
  }, [resolveLocalParse, runBatched, runStreamed]);

  /**
   * Ask the catalog a store-scoped question without touching the results on
   * screen.
   *
   * A bare `"coffee table"` is answered from the catalog's own popularity
   * model, not by relevance, so the stores that hold real depth are barely
   * represented in it: the feed held 4 Wayfair listings for that query across
   * ten pages, while `"coffee table Wayfair"` holds 135 (measured 2026-12-13).
   * Asking per store is therefore the only way to state a store's real count,
   * and doing it here — not inside `search()` — is what keeps picking a store
   * in the filters free: the caller merges these in the background and the
   * click itself only filters.
   *
   * Only Shopify is asked. A store is a storefront on the Shopify catalog, so
   * the other retailers cannot add its shelf and would multiply the request by
   * every provider we run.
   */
  const fetchStoreResults = useCallback(
    async (
      query: string,
      store: string,
      options?: {
        sort?: SearchSort;
        signal?: AbortSignal;
        destination?: { country: string; postalCode?: string };
      }
    ): Promise<RankedProduct[]> => {
      const response = await fetch('/api/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query,
          sort: options?.sort,
          ...(options?.destination ? { destination: options.destination } : {}),
          preferences: { includedProviders: ['shopify'], maxResults: STORE_RESULT_LIMIT },
          merchantScope: [store],
        }),
        signal: options?.signal,
      });
      if (!response.ok) {
        throw new Error(`Store search failed (${response.status})`);
      }
      const data = (await response.json()) as SearchApiResponse;
      return data.results ?? [];
    },
    []
  );

  return {
    state,
    search,
    parseLocalQuery,
    fetchStoreResults,
    enableLocalAI,
  };
}
