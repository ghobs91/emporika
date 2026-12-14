// ── Which retailers this deployment can actually search ────────────────
//
// "Best price" is only true relative to the stores that were contacted. A
// model that calls `search_products`, gets four retailers back and tells the
// shopper "this is the cheapest anywhere" has made a claim the server cannot
// support — the missing retailer may be blocked by an edge, unconfigured, or
// deliberately disabled.
//
// So the same knowledge the app uses to decide eligibility is exposed to MCP
// clients as its own tool (`list_retailers`), and reused here to reject a
// retailer filter that would otherwise leave nothing to search. Nothing in this
// file decides eligibility: `getAvailableProviders` does, and it is the
// function the orchestrator itself calls.

import { PROVIDER_IDS } from '@/search/schemas';
import { getAvailableProviders } from '@/search/providers/adapter';
import { getDisablement } from '@/search/providers/availability';
import { getRetailerInfo } from '@/lib/retailer';
import type { ProviderId } from '@/search/types';

export interface McpRetailer {
  id: ProviderId;
  name: string;
  /** True when a search will actually query it right now. */
  searchable: boolean;
  /** Why it will not be searched, and what would change that. */
  note?: string;
}

/** Shopper-facing name for a provider id, falling back to the raw id. */
export function providerLabel(id: string): string {
  try {
    return getRetailerInfo(id as ProviderId).label;
  } catch {
    return id;
  }
}

/**
 * The full retailer roster with its live status.
 *
 * `getAvailableProviders()` is the authority for "configured", and it is called
 * without browser-collected providers: an MCP client has no browser extension
 * feeding it listings, so Back Market cannot be searched over this transport.
 */
export function listRetailers(): McpRetailer[] {
  const available = new Set<string>(getAvailableProviders());

  return PROVIDER_IDS.map((id) => {
    const retailer: McpRetailer = { id, name: providerLabel(id), searchable: available.has(id) };
    if (available.has(id)) return retailer;

    const disablement = getDisablement(id);
    if (disablement) {
      retailer.note = disablement.reason;
      return retailer;
    }

    retailer.note = unconfiguredReason(id);
    return retailer;
  });
}

function unconfiguredReason(id: ProviderId): string {
  // Back Market is the one retailer whose listings never come from an API:
  // they are collected by the browser extension. An MCP caller has no browser
  // to drive, so it is structurally unreachable here, not merely unconfigured.
  if (id === 'backmarket') {
    return 'browser-collected only: its listings come from the shopper\u2019s own browser extension, which this endpoint cannot drive';
  }
  // Naming the exact missing variable would mean copying the credential rules
  // out of `getAvailableProviders`, and a second copy drifts. The tool's job is
  // to say the store was not searched and why it matters, not to debug deploys.
  return 'not configured on this server \u2014 its API credentials are not set';
}

export interface RetailerFilter {
  /** Retailers the caller named that can be searched, in caller order. */
  searchable: ProviderId[];
  /** Retailers the caller named that will not be searched, with the reason. */
  rejected: McpRetailer[];
}

/** Split a caller's retailer filter into what will and will not be searched. */
export function resolveRequestedRetailers(requested: readonly string[]): RetailerFilter {
  const roster = new Map(listRetailers().map((r) => [r.id, r]));
  const searchable: ProviderId[] = [];
  const rejected: McpRetailer[] = [];

  for (const raw of requested) {
    const id = raw.trim().toLowerCase();
    const retailer = roster.get(id as ProviderId);
    if (!retailer) {
      rejected.push({
        id: id as ProviderId,
        name: raw,
        searchable: false,
        note: 'not a retailer this server knows',
      });
    } else if (retailer.searchable) {
      if (!searchable.includes(retailer.id)) searchable.push(retailer.id);
    } else {
      rejected.push(retailer);
    }
  }

  return { searchable, rejected };
}
