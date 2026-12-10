'use client';

import type { ProviderStatus } from '@/types/unified';
import { getMerchantFavicon, getRetailerInfo } from '@/lib/retailer';
import Image from 'next/image';
import { AlertCircle, Loader2, PlugZap, ShieldAlert } from 'lucide-react';

interface ProviderStatusBarProps {
  statuses: ProviderStatus[];
  /** True while providers are still running (progressive results). */
  streaming?: boolean;
  /**
   * Per-retailer counts. Off when the header already states the grid size and
   * only one retailer answered — "87 items · Shopify 87" says one thing twice.
   */
  showCounts?: boolean;
  /**
   * External merchants reached through Shopify's catalog. They are stores a
   * shopper can shop, so they belong on the same line as the retailers — but
   * `providerId` is "shopify" for all of them, so they are passed separately
   * rather than invented as providers.
   */
  merchants?: Array<{ name: string; count: number; domain?: string }>;
}

/**
 * Per-retailer coverage, stated as one line of text rather than a row of
 * coloured pills.
 *
 * The pills this replaced competed with the query chip and the personalisation
 * chip for the same visual weight, so a shopper could not tell which was a
 * filter, which was a status and which was an action. Coverage is a status: a
 * retailer name, a count, and colour only where something needs attention.
 *
 * `unavailable` is deliberately distinct from `count: 0`. Target is
 * edge-blocked server-side and collected in the browser, so "the extension did
 * not supply it" is a configuration problem the shopper can act on, not an
 * absence of matching products.
 */
export default function ProviderStatusBar({
  statuses,
  streaming,
  showCounts = true,
  merchants = [],
}: ProviderStatusBarProps) {
  if (statuses.length === 0 && !streaming) return null;

  // One actionable line for the most likely cause, instead of repeating it per
  // retailer in every tooltip.
  const needsBrowser = statuses.find(
    (status) => status.unavailable?.kind === 'browser_required'
  );

  return (
    <div>
      <div
        className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11.5px] leading-tight"
        role="status"
        aria-label="Retailer results"
      >
        <span className="text-[9.5px] font-semibold uppercase tracking-wide text-gray-400 dark:text-gray-500">
          Retailers
        </span>
        {statuses.map(({ providerId, count, error, unavailable }) => {
          const info = getRetailerInfo(providerId);
          const label = unavailable
            ? `${info.label}: not searchable — ${unavailable.detail}`
            : error
              ? `${info.label}: ${error}`
              : `${info.label}: ${count} results`;

          const tone = unavailable
            ? 'text-amber-700 dark:text-amber-400'
            : error
              ? 'text-red-600 dark:text-red-400'
              : count === 0
                ? 'text-gray-400 dark:text-gray-500'
                : 'text-gray-600 dark:text-gray-300';

          return (
            <span key={providerId} className="inline-flex items-center gap-1" title={label}>
              {info.favicon ? (
                <Image
                  src={info.favicon}
                  alt=""
                  width={11}
                  height={11}
                  className="rounded-sm opacity-80"
                  unoptimized
                />
              ) : (
                <span
                  aria-hidden="true"
                  className={`h-1.5 w-1.5 rounded-full ${
                    unavailable ? 'bg-amber-500' : error ? 'bg-red-500' : count === 0 ? 'bg-gray-300 dark:bg-gray-600' : 'bg-emerald-500'
                  }`}
                />
              )}
              <span className={tone}>{info.label}</span>
              {unavailable ? (
                unavailable.kind === 'browser_required' ? (
                  <PlugZap size={10} aria-hidden className="text-amber-600 dark:text-amber-400" />
                ) : (
                  <ShieldAlert size={10} aria-hidden className="text-amber-600 dark:text-amber-400" />
                )
              ) : error ? (
                <AlertCircle size={10} aria-hidden className="text-red-600 dark:text-red-400" />
              ) : showCounts ? (
                <span className={`tabular-nums font-semibold ${tone}`}>{count}</span>
              ) : null}
            </span>
          );
        })}
        {merchants.slice(0, 8).map((merchant) => {
          const favicon = getMerchantFavicon(merchant.name, merchant.domain);
          return (
          <span
            key={merchant.name}
            className="inline-flex items-center gap-1"
            title={`${merchant.name}: ${merchant.count} results sold through Shopify`}
          >
            {favicon ? (
              // The host is whichever storefront the payload named, so it
              // cannot be a configured next/image domain.
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={favicon}
                alt=""
                width={13}
                height={13}
                loading="lazy"
                className="shrink-0 rounded-sm opacity-80"
                onError={(event) => {
                  const icon = event.currentTarget;
                  icon.style.display = 'none';
                  const dot = icon.nextElementSibling;
                  if (dot instanceof HTMLElement) dot.style.display = 'inline-block';
                }}
              />
            ) : null}
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 rounded-full bg-gray-300 dark:bg-gray-600"
              style={{ display: favicon ? 'none' : 'inline-block' }}
            />
            <span className="text-gray-600 dark:text-gray-300">{merchant.name}</span>
            {showCounts ? (
              <span className="tabular-nums font-semibold text-gray-600 dark:text-gray-300">
                {merchant.count}
              </span>
            ) : null}
          </span>
          );
        })}
        {streaming && (
          <span className="inline-flex items-center gap-1 text-gray-400 dark:text-gray-500">
            <Loader2 size={10} className="animate-spin" aria-hidden />
            searching…
          </span>
        )}
      </div>
      {needsBrowser && (
        <p className="mt-1.5 flex items-start gap-1.5 text-[11px] text-amber-700 dark:text-amber-400">
          <PlugZap size={11} className="mt-0.5 shrink-0" aria-hidden />
          <span>
            {getRetailerInfo(needsBrowser.providerId).label} can only be searched
            from your own browser. Install or reload the Emporika extension to
            include it.
          </span>
        </p>
      )}
    </div>
  );
}
