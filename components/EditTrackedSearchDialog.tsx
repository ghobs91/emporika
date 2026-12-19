'use client';

// ── Edit a saved search ────────────────────────────────────────────────
//
// A saved row is the shopper's own question, and questions get refined: the
// budget moves, the rating floor drops, "vacuum" becomes "vacuum and mop".
// Editing here changes *that row* — same provenance, same place in the
// collection — instead of tracking a second search and leaving the stale one
// behind.
//
// Only the fields a saved row actually advertises are editable: the name, the
// query, the price ceiling/floor, the rating floor, the brands, the two quick
// switches, the ordering and the retailers. Filters narrowed on the results
// page (categories, feature tags, merchants, conditions, shipping speed) are
// not shown here but are carried over untouched on save — an edit must not
// silently widen a search the shopper narrowed somewhere else.
//
// Brands are the exception, because a shopper cannot type a brand they have
// never been shown: the choices come from the row's own brand memory
// (`observedBrands`, filled from every refresh) plus the brands its current
// cards carry. A brand the memory has not seen can still be typed in.
//
// A changed query or filter drops the row's snapshot (see
// `editTrackedSearch`), so saving here means "re-ask this question", and the
// rail immediately fetches fresh matches.

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Check, X } from 'lucide-react';
import RetailerToggle from '@/components/RetailerToggle';
import SortSelect from '@/components/SortSelect';
import { useTrackedSearches } from '@/hooks/useTrackedSearches';
import {
  brandChoices,
  derivedTrackedLabel,
  type TrackedSearch,
} from '@/lib/tracked-searches';
import type { ProductFilters } from '@/lib/filters';
import type { SearchSortOption } from '@/lib/search-url';
import type { RetailerSource } from '@/types/unified';

interface EditTrackedSearchDialogProps {
  search: TrackedSearch;
  onClose: () => void;
}

const RATING_CHOICES: { label: string; value: number | undefined }[] = [
  { label: 'Any', value: undefined },
  { label: '4★+', value: 4 },
  { label: '3★+', value: 3 },
  { label: '2★+', value: 2 },
  { label: '1★+', value: 1 },
];

/** Filters this dialog does not edit but must preserve verbatim. */
const CARRIED_FILTER_KEYS = [
  'categories',
  'conditions',
  'colors',
  'sizes',
  'features',
  'merchants',
  'specs',
  'specRanges',
  'shippingSpeed',
  'availableOnline',
  'hasReviews',
] as const satisfies readonly (keyof ProductFilters)[];

/** `filtersSchema` accepts at most this many brands on a stored row. */
const MAX_BRAND_FILTERS = 20;

const FIELD =
  'w-full rounded-xl border border-gray-200 bg-transparent px-3 py-2 text-[13px] text-gray-900 placeholder:text-gray-400 focus:border-gray-400 focus:outline-none dark:border-[#4a4a4a] dark:text-gray-100 dark:placeholder:text-gray-500 dark:focus:border-gray-400 tabular-nums';
const LABEL = 'mb-1.5 block text-xs font-medium text-gray-600 dark:text-gray-300';

/** `''` and non-numeric text mean "no bound", not zero. */
function toPrice(raw: string): number | undefined {
  const trimmed = raw.trim().replace(/[$,\s]/g, '');
  if (!trimmed) return undefined;
  const value = Number(trimmed);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

function priceText(value: number | undefined): string {
  return typeof value === 'number' ? String(value) : '';
}

export default function EditTrackedSearchDialog({
  search,
  onClose,
}: EditTrackedSearchDialogProps) {
  const { edit } = useTrackedSearches();
  const [query, setQuery] = useState(search.query);
  const [label, setLabel] = useState(search.label ?? '');
  const [minPrice, setMinPrice] = useState(priceText(search.filters.minPrice));
  const [maxPrice, setMaxPrice] = useState(priceText(search.filters.maxPrice));
  const [minRating, setMinRating] = useState<number | undefined>(search.filters.minRating);
  const [onSale, setOnSale] = useState(Boolean(search.filters.onSale));
  const [freeShipping, setFreeShipping] = useState(Boolean(search.filters.freeShipping));
  const [sources, setSources] = useState<RetailerSource[]>(search.sources);
  const [sort, setSort] = useState<SearchSortOption>(search.sort);
  const [brands, setBrands] = useState<string[]>(search.filters.brands ?? []);
  const [brandDraft, setBrandDraft] = useState('');
  const [error, setError] = useState<string | null>(null);

  const queryRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    queryRef.current?.focus();
    queryRef.current?.select();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
    };
  }, [onClose]);

  const carried = CARRIED_FILTER_KEYS.filter((key) => search.filters[key] !== undefined);

  // Brands this search has actually returned, plus any selected brand the
  // memory does not know yet so it can still be switched off again.
  const brandOptions = useMemo(() => {
    const known = brandChoices(search);
    const extra = brands.filter(
      (brand) => !known.some((option) => option.toLowerCase() === brand.toLowerCase())
    );
    return [...known, ...extra];
  }, [search, brands]);

  function toggleBrand(brand: string) {
    setError(null);
    setBrands((current) => {
      const present = current.some(
        (selected) => selected.toLowerCase() === brand.toLowerCase()
      );
      if (present) {
        return current.filter(
          (selected) => selected.toLowerCase() !== brand.toLowerCase()
        );
      }
      if (current.length >= MAX_BRAND_FILTERS) {
        setError(`A saved search can filter by up to ${MAX_BRAND_FILTERS} brands.`);
        return current;
      }
      return [...current, brand];
    });
  }

  function addBrandDraft() {
    const typed = brandDraft.trim().replace(/\s+/g, ' ').slice(0, 200);
    if (!typed) return;
    setBrandDraft('');
    toggleBrand(typed);
  }

  const trimmedQuery = query.trim();
  const nextMin = toPrice(minPrice);
  const nextMax = toPrice(maxPrice);
  const preview = derivedTrackedLabel({
    query: trimmedQuery || search.query,
    filters: {
      ...search.filters,
      minPrice: nextMin,
      maxPrice: nextMax,
      minRating,
      brands: brands.length > 0 ? brands : undefined,
      onSale: onSale || undefined,
      freeShipping: freeShipping || undefined,
    },
  });

  const priceRangeInvalid =
    typeof nextMin === 'number' && typeof nextMax === 'number' && nextMin > nextMax;
  // Non-numeric text must be refused, not silently read as "no bound": a
  // stored row whose maxPrice parses to 0 would be dropped by the schema.
  const priceTextInvalid =
    (minPrice.trim() !== '' && nextMin === undefined) ||
    (maxPrice.trim() !== '' && nextMax === undefined) ||
    nextMax === 0;

  const canSave = trimmedQuery.length > 0 && !priceRangeInvalid && !priceTextInvalid;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!trimmedQuery) {
      setError('A saved search needs a query.');
      return;
    }
    if (priceRangeInvalid) {
      setError('The minimum price cannot be above the maximum.');
      return;
    }
    if (priceTextInvalid) {
      setError('Prices need to be numbers, and the maximum must be above $0.');
      return;
    }

    // Start from the stored filters so the ones this dialog does not show
    // survive; then set (or clear) exactly the fields it owns.
    const filters: ProductFilters = { ...search.filters };
    delete filters.minPrice;
    delete filters.maxPrice;
    delete filters.minRating;
    delete filters.onSale;
    delete filters.freeShipping;
    delete filters.brands;
    if (typeof nextMin === 'number') filters.minPrice = nextMin;
    if (typeof nextMax === 'number') filters.maxPrice = nextMax;
    if (typeof minRating === 'number') filters.minRating = minRating;
    if (onSale) filters.onSale = true;
    if (freeShipping) filters.freeShipping = true;
    if (brands.length > 0) filters.brands = brands.slice(0, MAX_BRAND_FILTERS);

    onClose();
    edit(search.id, { query: trimmedQuery, filters, sources, sort }, label);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center">
      <button
        type="button"
        aria-label="Cancel editing"
        tabIndex={-1}
        onClick={onClose}
        className="absolute inset-0 cursor-default bg-black/40 backdrop-blur-[2px]"
      />

      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="edit-tracked-search-title"
        onSubmit={handleSubmit}
        className="animate-slide-up relative max-h-[88dvh] w-full max-w-lg overflow-y-auto rounded-t-3xl border border-gray-200 bg-white p-5 shadow-2xl sm:rounded-3xl dark:border-[#3a3a3a] dark:bg-[#1e1e1e]"
      >
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <h2
              id="edit-tracked-search-title"
              className="text-[15px] font-semibold text-gray-900 dark:text-gray-50"
            >
              Edit saved search
            </h2>
            <p className="text-[11.5px] text-gray-500 dark:text-gray-400">
              Changing the question replaces this row&rsquo;s matches with fresh ones.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-full p-1.5 text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-700 dark:hover:bg-[#2a2a2a] dark:hover:text-gray-200"
          >
            <X size={16} />
          </button>
        </div>

        <div className="space-y-4">
          <label className="block">
            <span className={LABEL}>Query</span>
            <input
              ref={queryRef}
              type="text"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setError(null);
              }}
              maxLength={300}
              placeholder="robot vacuum"
              className={FIELD}
            />
          </label>

          <label className="block">
            <span className={LABEL}>Name</span>
            <input
              type="text"
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              maxLength={80}
              placeholder={preview}
              className={FIELD}
            />
            <span className="mt-1 block text-[11px] text-gray-500 dark:text-gray-400">
              Shown as &ldquo;{preview}&rdquo;{label.trim() ? '' : ' — leave blank to derive it'}
            </span>
          </label>

          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className={LABEL}>Minimum price</span>
              <div className="relative">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[13px] text-gray-400 dark:text-gray-500">
                  $
                </span>
                <input
                  type="text"
                  inputMode="decimal"
                  value={minPrice}
                  onChange={(event) => {
                    setMinPrice(event.target.value);
                    setError(null);
                  }}
                  placeholder="Any"
                  className={`${FIELD} pl-6`}
                />
              </div>
            </label>
            <label className="block">
              <span className={LABEL}>Maximum price</span>
              <div className="relative">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[13px] text-gray-400 dark:text-gray-500">
                  $
                </span>
                <input
                  type="text"
                  inputMode="decimal"
                  value={maxPrice}
                  onChange={(event) => {
                    setMaxPrice(event.target.value);
                    setError(null);
                  }}
                  placeholder="Any"
                  className={`${FIELD} pl-6`}
                />
              </div>
            </label>
          </div>

          <fieldset>
            <legend className={LABEL}>Minimum rating</legend>
            <div className="flex flex-wrap gap-1.5">
              {RATING_CHOICES.map((choice) => {
                const active = minRating === choice.value;
                return (
                  <button
                    key={choice.label}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setMinRating(choice.value)}
                    className={`rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
                      active
                        ? 'border-blue-500 bg-blue-50 text-blue-700 dark:border-blue-500/60 dark:bg-blue-500/15 dark:text-blue-300'
                        : 'border-gray-200 text-gray-600 hover:border-gray-400 dark:border-[#4a4a4a] dark:text-gray-300 dark:hover:border-gray-400'
                    }`}
                  >
                    {choice.label}
                  </button>
                );
              })}
            </div>
          </fieldset>

          <fieldset>
            <legend className={LABEL}>Brands</legend>
            {brandOptions.length === 0 ? (
              <p className="text-[11.5px] text-gray-500 dark:text-gray-400">
                No brands seen yet — this search has not returned any matches.
              </p>
            ) : (
              <div className="flex flex-wrap gap-1.5" data-brand-choices>
                {brandOptions.map((brand) => {
                  const active = brands.some(
                    (selected) => selected.toLowerCase() === brand.toLowerCase()
                  );
                  return (
                    <button
                      key={brand}
                      type="button"
                      data-brand={brand}
                      aria-pressed={active}
                      onClick={() => toggleBrand(brand)}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
                        active
                          ? 'border-blue-500 bg-blue-50 text-blue-700 dark:border-blue-500/60 dark:bg-blue-500/15 dark:text-blue-300'
                          : 'border-gray-200 text-gray-600 hover:border-gray-400 dark:border-[#4a4a4a] dark:text-gray-300 dark:hover:border-gray-400'
                      }`}
                    >
                      {active && <Check size={12} aria-hidden="true" />}
                      {brand}
                    </button>
                  );
                })}
              </div>
            )}
            <div className="mt-2 flex items-center gap-2">
              <input
                type="text"
                value={brandDraft}
                aria-label="Add a brand to filter by"
                placeholder="Add a brand"
                maxLength={200}
                onChange={(event) => {
                  setBrandDraft(event.target.value);
                  setError(null);
                }}
                onKeyDown={(event) => {
                  // Enter in a field must add the brand, not submit the dialog.
                  if (event.key !== 'Enter') return;
                  event.preventDefault();
                  addBrandDraft();
                }}
                className={FIELD}
              />
              <button
                type="button"
                onClick={addBrandDraft}
                disabled={!brandDraft.trim()}
                className="shrink-0 rounded-full border border-gray-200 px-3 py-2 text-xs font-semibold text-gray-700 transition-colors hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-[#3a3a3a] dark:text-gray-200 dark:hover:bg-[#2a2a2a]"
              >
                Add
              </button>
            </div>
            <span className="mt-1 block text-[11px] text-gray-500 dark:text-gray-400">
              The brands this search has returned before. Pick any, or type one it has
              not shown yet.
            </span>
          </fieldset>

          <div className="flex flex-wrap gap-2">
            {[
              { label: 'On sale', value: onSale, set: setOnSale },
              { label: 'Free shipping', value: freeShipping, set: setFreeShipping },
            ].map((toggle) => (
              <button
                key={toggle.label}
                type="button"
                aria-pressed={toggle.value}
                onClick={() => toggle.set(!toggle.value)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
                  toggle.value
                    ? 'border-emerald-500/60 bg-emerald-50 text-emerald-700 dark:border-emerald-500/40 dark:bg-emerald-500/10 dark:text-emerald-300'
                    : 'border-gray-200 text-gray-600 hover:border-gray-400 dark:border-[#4a4a4a] dark:text-gray-300 dark:hover:border-gray-400'
                }`}
              >
                {toggle.value && <Check size={12} aria-hidden="true" />}
                {toggle.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <span className={LABEL}>Sort by</span>
              <SortSelect value={sort} onChange={setSort} />
            </div>
          </div>

          <fieldset>
            <legend className={LABEL}>Retailers</legend>
            <RetailerToggle selected={sources} onChange={setSources} />
          </fieldset>

          {carried.length > 0 && (
            <p className="rounded-xl border border-gray-200 bg-gray-50 px-3 py-2 text-[11.5px] text-gray-600 dark:border-[#3a3a3a] dark:bg-[#262626] dark:text-gray-300">
              Keeping the filters you set on the results page (categories, features,
              merchants, condition and shipping).
            </p>
          )}

          {error && (
            <p role="alert" className="text-[12px] font-medium text-rose-600 dark:text-rose-400">
              {error}
            </p>
          )}
        </div>

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-full border border-gray-200 px-4 py-2 text-sm font-semibold text-gray-700 transition-colors hover:bg-gray-50 dark:border-[#3a3a3a] dark:text-gray-200 dark:hover:bg-[#2a2a2a]"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!canSave}
            className="rounded-full bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Save changes
          </button>
        </div>
      </form>
    </div>
  );
}
