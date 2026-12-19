'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X, Star, Check } from 'lucide-react';
import Image from 'next/image';
import { UnifiedProduct, RetailerSource } from '@/types/unified';
import { isProviderDisabled } from '@/search/providers/availability';
import { getMerchantFavicon } from '@/lib/retailer';
import {
  ProductFilters,
  FacetValue,
  RATING_OPTIONS,
  RATING_PILLS,
  countActiveFilters,
  getFilterCounts,
  getCategoryFacets,
  getBrandFacets,
  getConditionFacets,
  getColorFacets,
  getSizeFacets,
  getFeatureFacets,
  getMerchantFacets,
  formatPriceBucketLabel,
  pickStoreSelection,
  toggleStoreSelection,
  effectiveStoreSelection,
  storeSelectionFilter,
} from '@/lib/filters';
import {
  colorSwatchBackground,
  isLightSwatch,
  normalizeAxisValue,
} from '@/lib/variant-options';
import {
  formatSpecNumber,
  formatSpecRange,
  getSpecFacets,
  specKeyLabel,
  type SpecFacet,
  type SpecRange,
} from '@/lib/spec-facets';

const CONDITION_LABELS: Record<string, string> = {
  new: 'New',
  used: 'Used',
  refurbished: 'Refurbished',
  open_box: 'Open box',
};

// Facet lists grow with broad queries; show the most common values first and
// let the user expand, so the panel stays scannable.
const FACET_LIMIT = 8;
// Storefronts the Stores row offers once Shopify's catalog is in the results.
const MERCHANT_PILL_LIMIT = 20;

/**
 * Collapsed facet list that still shows every selected value: an option
 * chosen by the local planner (e.g. a rare "Decaf…" feature) must be visible
 * as pressed even when its count sits below the first page of options.
 */
function visibleFacetSlice<T>(
  facets: T[],
  isSelected: (facet: T) => boolean,
  expanded: boolean
): { visible: T[]; hiddenCount: number } {
  if (expanded) return { visible: facets, hiddenCount: 0 };
  const visible = facets.filter(
    (facet, index) => index < FACET_LIMIT || isSelected(facet)
  );
  const hiddenCount = facets.filter(
    (facet, index) => index >= FACET_LIMIT && !isSelected(facet)
  ).length;
  return { visible, hiddenCount };
}

interface SearchFiltersProps {
  products: UnifiedProduct[];
  filters: ProductFilters;
  onChange: (filters: ProductFilters) => void;
  selectedSources?: RetailerSource[];
  /**
   * Change the retailer set. Pass `filters` when the same gesture also edits a
   * store filter ("All stores" clears a merchant narrowing): the URL is the
   * single source of truth, so both halves have to travel in one write.
   */
  onSourcesChange?: (sources: RetailerSource[], filters?: ProductFilters) => void;
  /** Provided by the mobile drawer; renders the sticky Reset / Done footer. */
  onClose?: () => void;
}

// ── Shared chip styles ────────────────────────────────────────────────
// Inactive chips are outlined; the active state inverts (solid, high
// contrast) so the selected set reads at a glance without a checkbox.

const PILL_BASE =
  'inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[13px] font-medium transition-colors whitespace-nowrap';

const PILL_ON =
  'border-transparent bg-gray-900 text-white dark:bg-white dark:text-gray-900';

const PILL_OFF =
  'border-gray-200 bg-transparent text-gray-600 hover:border-gray-400 dark:border-[#4a4a4a] dark:text-gray-200 dark:hover:border-gray-400 dark:hover:bg-[#2c2c2c]';

interface PillProps {
  active: boolean;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  children: React.ReactNode;
  count?: number;
  label?: string;
  title?: string;
}

function Pill({ active, onClick, children, count, label, title }: PillProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      aria-label={label}
      title={title}
      className={`${PILL_BASE} ${active ? PILL_ON : PILL_OFF}`}
    >
      {children}
      {count !== undefined && count > 0 && (
        <span
          className={`text-[11px] tabular-nums ${
            active
              ? 'text-white/70 dark:text-gray-900/70'
              : 'text-gray-400 dark:text-gray-400'
          }`}
        >
          {count.toLocaleString()}
        </span>
      )}
    </button>
  );
}

interface SectionProps {
  title: string;
  children: React.ReactNode;
  action?: React.ReactNode;
}

/** Flat, divider-free section: whitespace separates groups (shop.app style). */
function Section({ title, children, action }: SectionProps) {
  return (
    <section className="py-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="text-[13px] font-semibold text-gray-900 dark:text-gray-50">
          {title}
        </h3>
        {action}
      </div>
      {children}
    </section>
  );
}

interface QuickFilter {
  key: 'onSale' | 'freeShipping' | 'availableOnline' | 'hasReviews';
  label: string;
}

const QUICK_FILTERS: QuickFilter[] = [
  { key: 'onSale', label: 'On sale' },
  { key: 'freeShipping', label: 'Free shipping' },
  { key: 'availableOnline', label: 'In stock' },
  { key: 'hasReviews', label: 'Has reviews' },
];

export default function SearchFilters({
  products,
  filters,
  onChange,
  selectedSources,
  onSourcesChange,
  onClose,
}: SearchFiltersProps) {
  // Bounds for the price slider, taken from the products actually in view.
  // Only finite positive prices participate; if the range collapses, the
  // section is hidden rather than rendered as 0–0.
  const priceBounds = useMemo(() => {
    const prices = products
      .map((product) => product.price)
      .filter((price): price is number => typeof price === 'number' && Number.isFinite(price) && price > 0);
    if (prices.length === 0) return null;
    const min = Math.floor(Math.min(...prices));
    const max = Math.ceil(Math.max(...prices));
    return max > min ? { min, max } : null;
  }, [products]);

  const priceSlider = useMemo(() => {
    if (!priceBounds) return null;
    // Clamp to the current bounds: switching retailers can shrink the range
    // below an existing filter, which would otherwise invert the handles.
    const lower = Math.min(
      Math.max(filters.minPrice ?? priceBounds.min, priceBounds.min),
      priceBounds.max
    );
    const upper = Math.max(
      Math.min(filters.maxPrice ?? priceBounds.max, priceBounds.max),
      lower
    );
    const span = priceBounds.max - priceBounds.min;
    return {
      lower,
      upper,
      // Coarser steps on wide ranges so the handles stay controllable.
      step: span > 500 ? 10 : span > 200 ? 5 : 1,
    };
  }, [priceBounds, filters.minPrice, filters.maxPrice]);

  const counts = useMemo(() => getFilterCounts(products), [products]);
  const categoryFacets = useMemo(() => getCategoryFacets(products), [products]);
  const brandFacets = useMemo(() => getBrandFacets(products), [products]);
  const conditionFacets = useMemo(() => getConditionFacets(products), [products]);
  // Colour and size come from variant options when the retailer reports them,
  // otherwise from the stated colour/size specs — see `lib/variant-options.ts`.
  const colorFacets = useMemo(() => getColorFacets(products), [products]);
  const sizeFacets = useMemo(() => getSizeFacets(products), [products]);
  const [colorsExpanded, setColorsExpanded] = useState(false);
  const [sizesExpanded, setSizesExpanded] = useState(false);
  // Features and merchants are discovered, not declared: they exist because
  // some result's payload stated them, so the panel grows with the query.
  const featureFacets = useMemo(() => getFeatureFacets(products), [products]);
  // Specifications are discovered too ("Shape: Round", "Height: 16"), and only
  // the ones that can actually narrow the set are offered — see
  // `lib/spec-facets.ts` for the gates.
  const specFacets = useMemo(() => getSpecFacets(products), [products]);
  const merchantFacets = useMemo(() => getMerchantFacets(products), [products]);
  // The storefronts the row actually shows, in the order it shows them: a
  // selection can only be built from (and judged against) the pills on screen.
  const merchantValues = useMemo(
    () =>
      merchantFacets
        .slice(0, MERCHANT_PILL_LIMIT)
        .map((facet) => facet.value),
    [merchantFacets]
  );
  const selectedColorValues = filters.colors ?? [];
  const isColorSelected = (facet: FacetValue) =>
    selectedColorValues.some(
      (value) => normalizeAxisValue(value) === normalizeAxisValue(facet.value)
    );
  const visibleColors = visibleFacetSlice(
    colorFacets,
    isColorSelected,
    colorsExpanded
  );
  const selectedSizeValues = filters.sizes ?? [];
  const isSizeSelected = (facet: FacetValue) =>
    selectedSizeValues.some(
      (value) => normalizeAxisValue(value) === normalizeAxisValue(facet.value)
    );
  const visibleSizes = visibleFacetSlice(sizeFacets, isSizeSelected, sizesExpanded);

  const activeCount = countActiveFilters(filters);

  // Retailers that are deliberately disabled are not offered, and are dropped
  // from a stale selection so they cannot keep the "All stores" pill inactive.
  const enabledRetailerIds = ENABLED_RETAILERS.map((retailer) => retailer.source);
  const selectedEnabled = (selectedSources ?? []).filter((source) =>
    enabledRetailerIds.includes(source)
  );
  const allRetailersSelected =
    !!selectedSources &&
    enabledRetailerIds.length > 0 &&
    enabledRetailerIds.every((id) => selectedEnabled.includes(id));

  // Stores are one section now, so "All stores" means no store restriction at
  // all: every retailer plus no merchant narrowing.
  const selectedMerchants = filters.merchants ?? [];
  // A storefront with no narrowing still sells here, so its pill has to read
  // as on: an empty merchant list means "all of them", the same way a full
  // retailer list means "all of them".
  const merchantsOn = effectiveStoreSelection(selectedMerchants, merchantValues);
  const allStores = allRetailersSelected && selectedMerchants.length === 0;

  /** Modifier click = add/remove one store; a plain click narrows to it. */
  const isAdditiveClick = (event: React.MouseEvent<HTMLButtonElement>) =>
    event.shiftKey || event.metaKey || event.ctrlKey || event.altKey;

  const setPriceRange = (nextMin: number, nextMax: number) => {
    if (!priceBounds) return;
    onChange({
      ...filters,
      // Leave the filter unset while a handle rests at its bound, so the
      // active-filter chip and "clear all" behave predictably.
      minPrice: nextMin <= priceBounds.min ? undefined : nextMin,
      maxPrice: nextMax >= priceBounds.max ? undefined : nextMax,
    });
  };

  const toggleFacet = (
    key: 'categories' | 'brands' | 'conditions' | 'colors' | 'sizes' | 'features' | 'merchants',
    value: string
  ) => {
    const current = filters[key] ?? [];
    const caseInsensitive = key === 'colors' || key === 'sizes';
    const active = caseInsensitive
      ? current.some((v) => normalizeAxisValue(v) === normalizeAxisValue(value))
      : current.includes(value);
    const next = active
      ? current.filter((v) =>
          caseInsensitive
            ? normalizeAxisValue(v) !== normalizeAxisValue(value)
            : v !== value
        )
      : [...current, value];
    onChange({ ...filters, [key]: next.length > 0 ? next : undefined });
  };

  /** Values OR together inside one spec key; selecting none drops the key. */
  const toggleSpecValue = (specKey: string, value: string) => {
    const specs = { ...(filters.specs ?? {}) };
    const current = specs[specKey] ?? [];
    const next = current.includes(value)
      ? current.filter((v) => v !== value)
      : [...current, value];
    if (next.length > 0) specs[specKey] = next;
    else delete specs[specKey];
    onChange({
      ...filters,
      specs: Object.keys(specs).length > 0 ? specs : undefined,
    });
  };

  /** A bound covering the whole facet is no filter at all, so it is cleared. */
  const setSpecRange = (facet: SpecFacet, next: SpecRange) => {
    const ranges = { ...(filters.specRanges ?? {}) };
    const bounds = facet.range;
    const atMin = next.min === undefined || (bounds && next.min <= bounds.min);
    const atMax = next.max === undefined || (bounds && next.max >= bounds.max);
    if (atMin && atMax) delete ranges[facet.key];
    else ranges[facet.key] = next;
    onChange({
      ...filters,
      specRanges: Object.keys(ranges).length > 0 ? ranges : undefined,
    });
  };

  const resetAll = () => {
    onChange({});
    // "Reset" clears the whole panel, retailer selection included. The empty
    // filter set rides along with the store reset: two separate URL writes
    // would let the second one re-apply the filters the first one cleared.
    if (selectedSources && onSourcesChange) {
      onSourcesChange(enabledRetailerIds, {});
    }
  };

  return (
    <div
      className={`flex h-full min-h-0 flex-col overflow-hidden rounded-3xl border border-gray-200/80 bg-white dark:border-[#434343] dark:bg-[#232323] ${
        onClose ? 'shadow-2xl' : ''
      }`}
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-3 px-5 pt-5 pb-1">
        <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-50">
          Filters
          {activeCount > 0 && (
            <span className="ml-2 align-middle text-xs font-medium text-gray-400 dark:text-gray-400">
              {activeCount} active
            </span>
          )}
        </h2>
        <div className="flex items-center gap-2">
          {!onClose && activeCount > 0 && (
            <button
              type="button"
              onClick={resetAll}
              className="text-xs font-medium text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white transition-colors"
            >
              Reset
            </button>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close filters"
              className="flex h-8 w-8 items-center justify-center rounded-full text-gray-500 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-[#2a2a2a] transition-colors"
            >
              <X size={18} />
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-5 pb-4">
        {/* Stores lead the panel: where a product comes from is the first
            cut a shopper makes, and it is the one they change most often. */}
        {selectedSources && onSourcesChange && (
          <Section title="Stores">
            {/* One section, one pill list: the retailers we federate and the
                Shopify merchants selling here are the same question to a
                shopper — "which store is this from?" */}
            <div className="flex flex-wrap gap-2">
              <Pill
                active={allStores}
                onClick={() => {
                  const cleared =
                    selectedMerchants.length > 0
                      ? { ...filters, merchants: undefined }
                      : undefined;
                  // Every store is already on: this is a merchant clear and
                  // nothing else. Writing the source list anyway rewrote the
                  // URL, and a new URL is a new search — measured 2026-12-13,
                  // clearing the Wayfair narrowing re-asked every provider.
                  if (allRetailersSelected) {
                    if (cleared) onChange(cleared);
                    return;
                  }
                  // One write when a store was switched off: restoring the
                  // retail set and dropping the merchant narrowing are one
                  // gesture, so they cannot be applied separately.
                  onSourcesChange(enabledRetailerIds, cleared);
                }}
              >
                All stores
              </Pill>
              {ENABLED_RETAILERS.map((retailer) => {
                const active = selectedEnabled.includes(retailer.source);
                return (
                  <Pill
                    key={retailer.source}
                    active={active}
                    label={retailer.label}
                    title="Show only this store (click again for all stores; Shift-click to add or remove it)"
                    onClick={(event) => {
                      // The picker has no checkboxes, so a plain click is the
                      // whole gesture: narrow to this store, or step back out
                      // of that narrow view. Sets are built with the modifier.
                      if (isAdditiveClick(event)) {
                        const next = toggleStoreSelection(
                          selectedEnabled,
                          retailer.source
                        );
                        // Never leave the result set with zero stores.
                        onSourcesChange(
                          next.length > 0 ? next : [retailer.source]
                        );
                        return;
                      }
                      onSourcesChange(
                        pickStoreSelection(
                          selectedEnabled,
                          retailer.source,
                          enabledRetailerIds
                        )
                      );
                    }}
                  >
                    <Image
                      src={retailer.icon}
                      alt=""
                      width={13}
                      height={13}
                      className={`rounded-sm shrink-0 ${active ? '' : 'opacity-70'}`}
                      unoptimized
                    />
                    {retailer.label}
                  </Pill>
                );
              })}
              {merchantFacets.slice(0, MERCHANT_PILL_LIMIT).map((facet) => {
                const active = merchantsOn.includes(facet.value);
                const favicon = getMerchantFavicon(facet.value, facet.domain);
                return (
                  <Pill
                    key={`merchant:${facet.value}`}
                    active={active}
                    // A store reached through Shopify's catalog sits next to the
                    // retailer of the same name (a "Lowe's" storefront beside
                    // Lowe's own listings), so the channel is part of its name
                    // here — two identical buttons would be ambiguous aloud.
                    label={`${facet.value} (Shopify store)`}
                    title={`Show only ${facet.value} — sold via Shopify (click again for all stores; Shift-click to add or remove it)`}
                    onClick={(event) => {
                      // Same gesture as a retailer pill, applied to the set the
                      // pills read as on: a plain click isolates the storefront,
                      // a modifier click adds or removes it. Never zero stores,
                      // and covering all of them is the same as no narrowing.
                      const next = isAdditiveClick(event)
                        ? toggleStoreSelection(merchantsOn, facet.value)
                        : pickStoreSelection(
                            merchantsOn,
                            facet.value,
                            merchantValues
                          );
                      onChange({
                        ...filters,
                        merchants: storeSelectionFilter(
                          next.length > 0 ? next : [facet.value],
                          merchantValues
                        ),
                      });
                    }}
                  >
                    {favicon ? (
                      // The storefront's own icon; the host comes from the
                      // payload, so it is not a configured next/image domain.
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={favicon}
                        alt=""
                        width={13}
                        height={13}
                        loading="lazy"
                        className={`shrink-0 rounded-sm ${active ? '' : 'opacity-70'}`}
                        onError={(event) => {
                          event.currentTarget.style.display = 'none';
                        }}
                      />
                    ) : null}
                    {facet.value}
                  </Pill>
                );
              })}
            </div>
            <p className="mt-3 text-[11px] leading-relaxed text-gray-400 dark:text-gray-500">
              Click a store to show only it, or again for all stores.
              <span className="hidden sm:inline">
                {' '}Shift-click to add or remove one store.
              </span>
            </p>
          </Section>
        )}

        {/* Price and the shopper's own hard requirements sit directly
            under the store picker: they are the cuts that discard whole
            results, while the discovery facets below describe what is
            left. */}
        {priceSlider && priceBounds && (
          <Section title="Price">
            <PriceRangeSlider
              bounds={priceBounds}
              lower={priceSlider.lower}
              upper={priceSlider.upper}
              step={priceSlider.step}
              onCommit={setPriceRange}
            />
          </Section>
        )}

        {/* Condition sits with price: it is a requirement, not a description. */}
        {conditionFacets.length > 0 && (
          <Section title="Condition">
            <div className="flex flex-wrap gap-2">
              {conditionFacets.map((facet) => (
                <Pill
                  key={facet.value}
                  active={(filters.conditions ?? []).includes(facet.value)}
                  count={facet.count}
                  onClick={() => toggleFacet('conditions', facet.value)}
                >
                  {CONDITION_LABELS[facet.value] ?? facet.value}
                </Pill>
              ))}
            </div>
          </Section>
        )}

        {/* Colour and size variants stated by the results. */}
        {colorFacets.length > 0 && (
          <Section
            title="Color"
            action={
              (visibleColors.hiddenCount > 0 || colorsExpanded) && (
                <button
                  type="button"
                  onClick={() => setColorsExpanded((value) => !value)}
                  className="text-xs font-medium text-gray-500 hover:text-gray-900 dark:text-gray-300 dark:hover:text-white transition-colors"
                >
                  {colorsExpanded
                    ? 'Show less'
                    : `View ${visibleColors.hiddenCount} more`}
                </button>
              )
            }
          >
            <div className="flex flex-wrap gap-2">
              {visibleColors.visible.map(
                (facet) => {
                  const active = isColorSelected(facet);
                  return (
                    <button
                      key={facet.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => toggleFacet('colors', facet.value)}
                      title={`${facet.value} (${facet.count})`}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-1 text-[12px] font-medium transition-colors ${
                        active
                          ? 'border-gray-900 bg-gray-900 text-white dark:border-white dark:bg-white dark:text-gray-900'
                          : 'border-gray-200 text-gray-700 hover:border-gray-400 dark:border-[#4a4a4a] dark:text-gray-200 dark:hover:border-gray-400'
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className="h-3.5 w-3.5 rounded-full border border-black/15 shadow-inner"
                        style={{ background: colorSwatchBackground(facet.value) }}
                      />
                      <span>{facet.value}</span>
                      <span
                        className={`tabular-nums ${active ? 'text-white/70 dark:text-gray-600' : 'text-gray-400'}`}
                      >
                        {facet.count}
                      </span>
                      {active && isLightSwatch(facet.value) && (
                        <Check size={11} aria-hidden="true" />
                      )}
                    </button>
                  );
                }
              )}
            </div>
          </Section>
        )}

        {sizeFacets.length > 0 && (
          <Section
            title="Size"
            action={
              (visibleSizes.hiddenCount > 0 || sizesExpanded) && (
                <button
                  type="button"
                  onClick={() => setSizesExpanded((value) => !value)}
                  className="text-xs font-medium text-gray-500 hover:text-gray-900 dark:text-gray-300 dark:hover:text-white transition-colors"
                >
                  {sizesExpanded
                    ? 'Show less'
                    : `View ${visibleSizes.hiddenCount} more`}
                </button>
              )
            }
          >
            <div className="flex flex-wrap gap-2">
              {visibleSizes.visible.map(
                (facet) => (
                  <Pill
                    key={facet.value}
                    active={isSizeSelected(facet)}
                    count={facet.count}
                    onClick={() => toggleFacet('sizes', facet.value)}
                  >
                    {facet.value}
                  </Pill>
                )
              )}
            </div>
          </Section>
        )}

        {/* Ratings — single-select pills */}
        <Section title="Ratings">
          <div className="flex flex-wrap gap-2">
            {RATING_PILLS.map((option) => (
              <Pill
                key={option.label}
                active={filters.minRating === option.value}
                label={
                  option.value === undefined
                    ? 'All ratings'
                    : `${option.value} stars and up`
                }
                onClick={() => onChange({ ...filters, minRating: option.value })}
              >
                {option.value !== undefined && (
                  <Star size={11} className="fill-current" aria-hidden="true" />
                )}
                {option.label}
              </Pill>
            ))}
          </div>
        </Section>

        {/* Shipping */}
        <Section title="Shipping">
          <div className="flex flex-wrap gap-2">
            {(
              [
                { value: undefined, label: 'Any' },
                { value: 'free' as const, label: 'Free' },
                { value: 'twoDay' as const, label: '2-day' },
                { value: 'twoThreeDay' as const, label: '2-3 day' },
              ] as const
            ).map((option) => {
              const count =
                option.value === 'free'
                  ? counts.freeShipping
                  : option.value === 'twoDay'
                    ? counts.twoDay
                    : option.value === 'twoThreeDay'
                      ? counts.twoThreeDay
                      : undefined;
              return (
                <Pill
                  key={option.label}
                  active={filters.shippingSpeed === option.value}
                  count={count}
                  onClick={() =>
                    onChange({ ...filters, shippingSpeed: option.value })
                  }
                >
                  {option.label}
                </Pill>
              );
            })}
          </div>
        </Section>

        {/* Quick toggles — the fastest way to cut a result set down */}
        <section className="pt-3 pb-4">
          <div className="flex flex-wrap gap-2">
            {QUICK_FILTERS.map((quick) => {
              const active = !!filters[quick.key];
              const count =
                quick.key === 'onSale'
                  ? counts.onSale
                  : quick.key === 'freeShipping'
                    ? counts.freeShipping
                    : quick.key === 'availableOnline'
                      ? counts.availableOnline
                      : counts.hasReviews;
              return (
                <Pill
                  key={quick.key}
                  active={active}
                  count={count}
                  onClick={() =>
                    onChange({ ...filters, [quick.key]: active ? undefined : true })
                  }
                >
                  {quick.label}
                </Pill>
              );
            })}
          </div>
        </section>

        {/* Category — dense two-column text list for high-cardinality facets */}
        {categoryFacets.length > 0 && (
          <FacetTextList
            title="Category"
            facets={categoryFacets}
            selected={filters.categories ?? []}
            onToggle={(value) => toggleFacet('categories', value)}
          />
        )}

        {brandFacets.length > 0 && (
          <FacetTextList
            title="Brand"
            facets={brandFacets}
            selected={filters.brands ?? []}
            onToggle={(value) => toggleFacet('brands', value)}
          />
        )}

        {/* Specifications the payloads themselves state. A numeric dimension
            gets a min/max bound, a categorical one a value list. */}
        {specFacets.map((facet) =>
          facet.kind === 'range' && facet.range ? (
            <Section key={`spec-${facet.key}`} title={facet.label}>
              <SpecRangeFilter
                facet={facet}
                value={filters.specRanges?.[facet.key]}
                onChange={(next) => setSpecRange(facet, next)}
              />
            </Section>
          ) : (
            <FacetTextList
              key={`spec-${facet.key}`}
              title={facet.label}
              facets={facet.values}
              selected={filters.specs?.[facet.key] ?? []}
              onToggle={(value) => toggleSpecValue(facet.key, value)}
            />
          )
        )}

        {featureFacets.length > 0 && (
          <FacetTextList
            title="Features"
            facets={featureFacets}
            selected={filters.features ?? []}
            onToggle={(value) => toggleFacet('features', value)}
          />
        )}

      </div>

      {/* Sticky footer — mobile drawer only */}
      {onClose && (
        <div className="sticky bottom-0 flex items-center gap-3 border-t border-gray-200/80 dark:border-[#434343] bg-white/95 dark:bg-[#232323]/95 backdrop-blur px-5 py-4">
          <button
            type="button"
            onClick={resetAll}
            className="flex-1 rounded-full border border-gray-200 dark:border-[#4a4a4a] px-4 py-2.5 text-sm font-medium text-gray-700 dark:text-gray-200 hover:border-gray-400 dark:hover:border-gray-400 transition-colors"
          >
            Reset
          </button>
          <button
            type="button"
            onClick={onClose}
            className="flex-1 rounded-full bg-gray-900 dark:bg-white px-4 py-2.5 text-sm font-semibold text-white dark:text-gray-900 hover:bg-black dark:hover:bg-gray-100 transition-colors"
          >
            Done
          </button>
        </div>
      )}
    </div>
  );
}

// ── Two-column facet text list ─────────────────────────────────────────

interface FacetTextListProps {
  title: string;
  facets: FacetValue[];
  selected: string[];
  onToggle: (value: string) => void;
}

function FacetTextList({ title, facets, selected, onToggle }: FacetTextListProps) {
  const [expanded, setExpanded] = useState(false);
  const { visible, hiddenCount } = visibleFacetSlice(
    facets,
    (facet) => selected.includes(facet.value),
    expanded
  );

  return (
    <Section
      title={title}
      action={
        (hiddenCount > 0 || expanded) && (
          <button
            type="button"
            onClick={() => setExpanded((value) => !value)}
            className="text-xs font-medium text-gray-500 hover:text-gray-900 dark:text-gray-300 dark:hover:text-white transition-colors"
          >
            {expanded ? 'Show less' : `View ${hiddenCount} more`}
          </button>
        )
      }
    >
      <div className="grid grid-cols-2 gap-x-3 gap-y-1">
        {visible.map((facet) => {
          const active = selected.includes(facet.value);
          return (
            <button
              key={facet.value}
              type="button"
              onClick={() => onToggle(facet.value)}
              aria-pressed={active}
              title={`${facet.value} (${facet.count})`}
              className={`flex items-start gap-1 rounded-md px-1.5 py-1 text-left text-[13px] transition-colors ${
                active
                  ? 'font-semibold text-gray-900 dark:text-white'
                  : 'text-gray-600 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-[#2c2c2c]'
              }`}
            >
              {active && <Check size={12} className="mt-[3px] shrink-0" aria-hidden="true" />}
              <span className="min-w-0 flex-1 break-words">{facet.value}</span>
              <span className="shrink-0 pt-[1px] text-[11px] tabular-nums text-gray-400 dark:text-gray-400">
                {facet.count}
              </span>
            </button>
          );
        })}
      </div>
    </Section>
  );
}

// ── Specification range ────────────────────────────────────────────────

interface SpecRangeFilterProps {
  facet: SpecFacet;
  value?: SpecRange;
  onChange: (range: SpecRange) => void;
}

/**
 * Slider granularity for a spec's own span.
 *
 * A height that runs 12–36 inches moves in whole inches; suction power that
 * runs 2,000–30,000 Pa would need 28,000 keyboard presses at that step, so the
 * step follows the span until a drag is one meaningful jump.
 */
function specRangeStep(span: number): number {
  if (span <= 5) return 0.5;
  if (span <= 20) return 1;
  if (span <= 200) return 5;
  if (span <= 2000) return 10;
  // Two decades below the span: a 1,300–25,000 Pa suction range gets a 100 Pa
  // grid (≈240 notches), which is draggable and still lands on round numbers.
  return Math.max(1, 10 ** Math.floor(Math.log10(span) - 2));
}

/** A numeric specification: a slider that states the bound it sets. */
function SpecRangeFilter({ facet, value, onChange }: SpecRangeFilterProps) {
  const bounds = facet.range;
  // Hooks live in the slider, so the guard is a wrapper and not an early return.
  if (!bounds) return null;
  return (
    <SpecRangeSlider
      facetKey={facet.key}
      label={facet.label}
      bounds={bounds}
      value={value}
      onChange={onChange}
    />
  );
}

interface SpecRangeSliderProps {
  facetKey: string;
  label: string;
  bounds: { min: number; max: number; unit: string };
  value?: SpecRange;
  onChange: (range: SpecRange) => void;
}

/**
 * Bound control for a property the listings quantify ("Suction Power: 15,000
 * Pa", "Height: 16 in").
 *
 * The shopper's question about a number is almost always "at least this much",
 * so the track's left handle sets exactly that and the section states it in
 * words ("At least 20,000 Pa") rather than leaving a bare slider to be read. The
 * right handle keeps the range expressible ("no taller than 20 inches"), and
 * the two fields below the track still take a typed bound for precision. Bounds
 * are committed in the facet's canonical unit, which is what the filter and the
 * URL carry, so a saved search reopens the same cut.
 */
function SpecRangeSlider({
  facetKey,
  label,
  bounds,
  value,
  onChange,
}: SpecRangeSliderProps) {
  const unit = bounds.unit;
  const step = specRangeStep(bounds.max - bounds.min);
  const committed = {
    lower: Math.min(Math.max(value?.min ?? bounds.min, bounds.min), bounds.max),
    upper: Math.max(Math.min(value?.max ?? bounds.max, bounds.max), bounds.min),
  };

  const [draft, setDraft] = useState(committed);
  const [synced, setSynced] = useState(committed);
  if (synced.lower !== committed.lower || synced.upper !== committed.upper) {
    setSynced(committed);
    setDraft(committed);
  }

  // Dragging repaints locally; the commit is a URL write, so it is coalesced.
  const pendingRef = useRef<{ lower: number; upper: number } | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const commit = useCallback(
    (next: { lower: number; upper: number }) => {
      onChange({
        min: next.lower <= bounds.min ? undefined : next.lower,
        max: next.upper >= bounds.max ? undefined : next.upper,
        unit,
      });
    },
    [onChange, bounds.min, bounds.max, unit]
  );

  const flush = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const pending = pendingRef.current;
    pendingRef.current = null;
    if (pending) commit(pending);
  }, [commit]);

  const scheduleCommit = useCallback(
    (next: { lower: number; upper: number }) => {
      pendingRef.current = next;
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(flush, 160);
    },
    [flush]
  );

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    []
  );

  const snap = (input: number) => {
    const stepped = Math.round((input - bounds.min) / step) * step + bounds.min;
    return Math.min(Math.max(Number(stepped.toFixed(4)), bounds.min), bounds.max);
  };

  const setLower = (input: number) => {
    const lower = Math.min(snap(input), draft.upper);
    const next = { lower, upper: draft.upper };
    setDraft(next);
    scheduleCommit(next);
  };

  const setUpper = (input: number) => {
    const upper = Math.max(snap(input), draft.lower);
    const next = { lower: draft.lower, upper };
    setDraft(next);
    scheduleCommit(next);
  };

  /** "At least 20,000 Pa" — the bound in words, the way it is chosen. */
  const summary =
    draft.lower > bounds.min && draft.upper < bounds.max
      ? `${formatSpecNumber(draft.lower)}–${formatSpecNumber(draft.upper)}${unit ? ` ${unit}` : ''}`
      : draft.lower > bounds.min
        ? `At least ${formatSpecNumber(draft.lower)}${unit ? ` ${unit}` : ''}`
        : draft.upper < bounds.max
          ? `Up to ${formatSpecNumber(draft.upper)}${unit ? ` ${unit}` : ''}`
          : 'Any';

  // A typed bound snaps to the listing's own range and can never cross the
  // other handle, exactly as the handles themselves behave.
  const commitTyped = (raw: string, kind: 'min' | 'max') => {
    const cleaned = raw.replace(/[^0-9.]/g, '');
    const parsed = cleaned === '' ? undefined : Number(cleaned);
    if (parsed !== undefined && !Number.isFinite(parsed)) return;
    // Typed numbers are *not* snapped to the handle grid: someone asking for
    // "at least 20,000 Pa" means 20,000, not the nearest 100-step, and the
    // filter compares stated numbers. Only the handles snap.
    const clamp = (input: number) => Math.min(Math.max(input, bounds.min), bounds.max);
    const next = { ...draft };
    if (kind === 'min') {
      next.lower = parsed === undefined ? bounds.min : Math.min(clamp(parsed), draft.upper);
    } else {
      next.upper = parsed === undefined ? bounds.max : Math.max(clamp(parsed), draft.lower);
    }
    setDraft(next);
    commit(next);
  };

  const inputClass =
    'w-full rounded-xl border border-gray-200 dark:border-[#4a4a4a] bg-transparent pl-3 py-2 text-[13px] text-gray-900 dark:text-gray-100 placeholder:text-gray-400 focus:outline-none focus:border-gray-400 dark:focus:border-gray-400 tabular-nums';

  return (
    <div className="space-y-3">
      <p
        className={`text-[13px] font-medium ${
          summary === 'Any'
            ? 'text-gray-500 dark:text-gray-400'
            : 'text-gray-900 dark:text-gray-100'
        }`}
        aria-live="polite"
      >
        {summary}
      </p>

      <RangeSliderTrack
        min={bounds.min}
        max={bounds.max}
        step={step}
        lower={draft.lower}
        upper={draft.upper}
        lowerLabel={`${label} slider minimum`}
        upperLabel={`${label} slider maximum`}
        onLower={setLower}
        onUpper={setUpper}
        onCommit={flush}
      />

      <div className="flex items-center gap-2">
        {(
          [
            { kind: 'min' as const, value: value?.min, label: `Minimum ${label}` },
            { kind: 'max' as const, value: value?.max, label: `Maximum ${label}` },
          ] as const
        ).map((field) => (
          <div key={field.kind} className="relative flex-1">
            <input
              type="text"
              inputMode="decimal"
              aria-label={field.label}
              placeholder={formatSpecNumber(
                field.kind === 'min' ? bounds.min : bounds.max
              )}
              key={`${facetKey}-${field.kind}-${field.value ?? 'none'}`}
              defaultValue={field.value === undefined ? '' : formatSpecNumber(field.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur();
              }}
              onBlur={(event) => commitTyped(event.target.value, field.kind)}
              className={`${inputClass} ${unit ? 'pr-10' : 'pr-3'}`}
            />
            {unit && (
              <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[12px] text-gray-400 dark:text-gray-500">
                {unit}
              </span>
            )}
          </div>
        ))}
      </div>
      <p className="text-[11px] text-gray-400 dark:text-gray-500">
        Listings state {formatSpecNumber(bounds.min)}–{formatSpecNumber(bounds.max)}
        {unit ? ` ${unit}` : ''}
      </p>
    </div>
  );
}

// ── Two-handle track ──────────────────────────────────────────────────

interface RangeSliderTrackProps {
  min: number;
  max: number;
  step: number;
  lower: number;
  upper: number;
  lowerLabel: string;
  upperLabel: string;
  onLower: (value: number) => void;
  onUpper: (value: number) => void;
  onCommit: () => void;
}

/**
 * The drag track shared by the price slider and every numeric specification.
 * Two range inputs sit on one rail so both handles are reachable by pointer and
 * by keyboard; the fill between them is drawn behind.
 */
function RangeSliderTrack({
  min,
  max,
  step,
  lower,
  upper,
  lowerLabel,
  upperLabel,
  onLower,
  onUpper,
  onCommit,
}: RangeSliderTrackProps) {
  const span = max - min;
  const leftPct = span > 0 ? ((lower - min) / span) * 100 : 0;
  const rightPct = span > 0 ? ((upper - min) / span) * 100 : 100;
  const inputClass =
    'pointer-events-none absolute inset-x-0 top-1/2 h-5 w-full -translate-y-1/2 appearance-none bg-transparent [&::-webkit-slider-thumb]:pointer-events-auto [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-white [&::-webkit-slider-thumb]:bg-blue-600 [&::-webkit-slider-thumb]:shadow [&::-moz-range-thumb]:pointer-events-auto [&::-moz-range-thumb]:h-4 [&::-moz-range-thumb]:w-4 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-white [&::-moz-range-thumb]:bg-blue-600';

  return (
    <div className="relative h-5">
      <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-gray-200 dark:bg-gray-700" />
      <div
        className="absolute top-1/2 h-1 -translate-y-1/2 rounded-full bg-blue-500"
        style={{ left: `${leftPct}%`, right: `${100 - rightPct}%` }}
      />
      <input
        type="range"
        aria-label={lowerLabel}
        min={min}
        max={max}
        step={step}
        value={lower}
        onChange={(event) => onLower(Number(event.target.value))}
        onPointerUp={onCommit}
        onKeyUp={onCommit}
        onBlur={onCommit}
        className={inputClass}
      />
      <input
        type="range"
        aria-label={upperLabel}
        min={min}
        max={max}
        step={step}
        value={upper}
        onChange={(event) => onUpper(Number(event.target.value))}
        onPointerUp={onCommit}
        onKeyUp={onCommit}
        onBlur={onCommit}
        className={inputClass}
      />
    </div>
  );
}

// ── Price range slider ────────────────────────────────────────────────

interface PriceRangeSliderProps {
  bounds: { min: number; max: number };
  lower: number;
  upper: number;
  step: number;
  onCommit: (lower: number, upper: number) => void;
}

function PriceRangeSlider({
  bounds,
  lower,
  upper,
  step,
  onCommit,
}: PriceRangeSliderProps) {
  // Dragging follows the pointer immediately in local draft state while the
  // commit (a URL write) is coalesced, so a drag doesn't push one navigation
  // per pixel. The draft re-syncs whenever the committed range changes.
  const [draft, setDraft] = useState({ lower, upper });
  const [synced, setSynced] = useState({ lower, upper });
  if (synced.lower !== lower || synced.upper !== upper) {
    setSynced({ lower, upper });
    setDraft({ lower, upper });
  }

  const pendingRef = useRef<{ lower: number; upper: number } | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const pending = pendingRef.current;
    pendingRef.current = null;
    if (pending) onCommit(pending.lower, pending.upper);
  }, [onCommit]);

  const scheduleCommit = useCallback(
    (next: { lower: number; upper: number }) => {
      pendingRef.current = next;
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(flush, 160);
    },
    [flush]
  );

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    []
  );

  const clampMin = (value: number) =>
    Math.min(Math.max(value, bounds.min), draft.upper);
  const clampMax = (value: number) =>
    Math.max(Math.min(value, bounds.max), draft.lower);

  // Editing a bound then committing keeps the typed value honest: anything
  // outside the range snaps back to the nearest draggable value.
  const commitInput = (raw: string, kind: 'min' | 'max') => {
    const parsed = Number(raw.replace(/[^0-9.]/g, ''));
    if (!Number.isFinite(parsed) || raw.trim() === '') {
      onCommit(draft.lower, draft.upper);
      return;
    }
    if (kind === 'min') onCommit(clampMin(parsed), draft.upper);
    else onCommit(draft.lower, clampMax(parsed));
  };

  const inputClass =
    'w-full rounded-xl border border-gray-200 dark:border-[#4a4a4a] bg-transparent pl-6 pr-3 py-2 text-[13px] text-gray-900 dark:text-gray-100 focus:outline-none focus:border-gray-400 dark:focus:border-gray-400 tabular-nums';

  return (
    <div className="space-y-3">
      <RangeSliderTrack
        min={bounds.min}
        max={bounds.max}
        step={step}
        lower={draft.lower}
        upper={draft.upper}
        lowerLabel="Minimum price"
        upperLabel="Maximum price"
        onLower={(value) => {
          const next = { lower: Math.min(value, draft.upper), upper: draft.upper };
          setDraft(next);
          scheduleCommit(next);
        }}
        onUpper={(value) => {
          const next = { lower: draft.lower, upper: Math.max(value, draft.lower) };
          setDraft(next);
          scheduleCommit(next);
        }}
        onCommit={flush}
      />

      <div className="flex items-center gap-2">
        {(
          [
            { kind: 'min' as const, value: draft.lower },
            { kind: 'max' as const, value: draft.upper },
          ] as const
        ).map((field) => (
          <div key={field.kind} className="relative flex-1">
            <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[13px] text-gray-400 dark:text-gray-500">
              $
            </span>
            <input
              type="text"
              inputMode="numeric"
              aria-label={
                field.kind === 'min' ? 'Minimum price value' : 'Maximum price value'
              }
              key={`${field.kind}-${field.value}-${bounds.min}-${bounds.max}`}
              defaultValue={field.value.toLocaleString()}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur();
              }}
              onBlur={(event) => commitInput(event.target.value, field.kind)}
              className={inputClass}
            />
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Active filter chips ───────────────────────────────────────────────

const RETAILERS: {
  source: RetailerSource;
  label: string;
  icon: string;
}[] = [
  { source: 'walmart', label: 'Walmart', icon: '/walmart-favicon.png' },
  { source: 'bestbuy', label: 'Best Buy', icon: '/bestbuy-favicon.png' },
  { source: 'target', label: 'Target', icon: '/target-favicon.png' },
  { source: 'ebay', label: 'eBay', icon: '/favicon-ebay.png' },
  { source: 'shopify', label: 'Shopify', icon: '/shopify-logo.svg' },
  { source: 'lowes', label: 'Lowe\u2019s', icon: '/lowes-favicon.png' },
  { source: 'backmarket', label: 'Back Market', icon: '/backmarket-favicon.svg' },
];

/** Disabled retailers are not offered in the picker. */
const ENABLED_RETAILERS = RETAILERS.filter(
  ({ source }) => !isProviderDisabled(source)
);

interface ActiveFilterChipProps {
  label: string;
  onRemove: () => void;
}

export function ActiveFilterChip({ label, onRemove }: ActiveFilterChipProps) {
  return (
    <button
      type="button"
      onClick={onRemove}
      className="inline-flex items-center gap-1.5 rounded-full bg-gray-900 px-3 py-1.5 text-xs font-medium text-white transition-opacity hover:opacity-80 dark:bg-white dark:text-gray-900"
    >
      {label}
      <X size={12} />
    </button>
  );
}

interface ActiveFiltersProps {
  filters: ProductFilters;
  onChange: (filters: ProductFilters) => void;
}

export function ActiveFilters({ filters, onChange }: ActiveFiltersProps) {
  const chips: { key: string; label: string; remove: () => void }[] = [];

  const addFacetChips = (
    key: 'categories' | 'brands' | 'conditions' | 'colors' | 'sizes' | 'features' | 'merchants',
    labelFor: (value: string) => string = (value) => value
  ) => {
    for (const value of filters[key] ?? []) {
      chips.push({
        key: `${key}:${value}`,
        label: labelFor(value),
        remove: () => {
          const next = (filters[key] ?? []).filter((v) => v !== value);
          onChange({ ...filters, [key]: next.length > 0 ? next : undefined });
        },
      });
    }
  };

  if (filters.minPrice !== undefined || filters.maxPrice !== undefined) {
    chips.push({
      key: 'price',
      label: formatPriceBucketLabel(filters.minPrice, filters.maxPrice),
      remove: () =>
        onChange({ ...filters, minPrice: undefined, maxPrice: undefined }),
    });
  }

  if (filters.minRating !== undefined) {
    const option = RATING_OPTIONS.find((o) => o.value === filters.minRating);
    chips.push({
      key: 'rating',
      label: option?.label || `${filters.minRating}★ & up`,
      remove: () => onChange({ ...filters, minRating: undefined }),
    });
  }

  addFacetChips('categories');
  addFacetChips('brands');
  addFacetChips('conditions', (value) => CONDITION_LABELS[value] ?? value);
  addFacetChips('colors', (value) => `Color: ${value}`);
  addFacetChips('sizes', (value) => `Size: ${value}`);
  addFacetChips('features');
  addFacetChips('merchants');

  // Specification chips name their own spec ("Shape: Round") because the value
  // alone ("Round") would read like a feature tag and two specs can share it.
  for (const [specKey, values] of Object.entries(filters.specs ?? {})) {
    for (const value of values ?? []) {
      chips.push({
        key: `spec:${specKey}:${value}`,
        label: `${specKeyLabel(specKey)}: ${value}`,
        remove: () => {
          const specs = { ...(filters.specs ?? {}) };
          const next = (specs[specKey] ?? []).filter((v) => v !== value);
          if (next.length > 0) specs[specKey] = next;
          else delete specs[specKey];
          onChange({
            ...filters,
            specs: Object.keys(specs).length > 0 ? specs : undefined,
          });
        },
      });
    }
  }

  for (const [specKey, range] of Object.entries(filters.specRanges ?? {})) {
    const label = formatSpecRange(range);
    if (!label) continue;
    chips.push({
      key: `specRange:${specKey}`,
      label: `${specKeyLabel(specKey)}: ${label}`,
      remove: () => {
        const ranges = { ...(filters.specRanges ?? {}) };
        delete ranges[specKey];
        onChange({
          ...filters,
          specRanges: Object.keys(ranges).length > 0 ? ranges : undefined,
        });
      },
    });
  }

  if (filters.shippingSpeed) {
    const labels: Record<string, string> = {
      free: 'Free shipping',
      twoDay: '2-day shipping',
      twoThreeDay: '2-3 day shipping',
    };
    chips.push({
      key: 'shippingSpeed',
      label: labels[filters.shippingSpeed] || filters.shippingSpeed,
      remove: () => onChange({ ...filters, shippingSpeed: undefined }),
    });
  }

  for (const quick of QUICK_FILTERS) {
    if (!filters[quick.key]) continue;
    chips.push({
      key: quick.key,
      label: quick.label,
      remove: () => onChange({ ...filters, [quick.key]: undefined }),
    });
  }

  if (chips.length === 0) return null;

  return (
    <div className="flex flex-wrap items-center gap-2 mb-4">
      {chips.map((chip) => (
        <ActiveFilterChip key={chip.key} label={chip.label} onRemove={chip.remove} />
      ))}
      <button
        type="button"
        onClick={() => onChange({})}
        className="text-xs font-medium text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white transition-colors"
      >
        Clear all
      </button>
    </div>
  );
}
