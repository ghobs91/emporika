'use client';

// ── Gift guide index ────────────────────────────────────────────────────
//
// The browse surface: every curation, filterable by who it is for, what it is
// about and what it costs. Guides are static editorial data
// (`search/gift/curations.ts`), so this page needs no network and works
// offline; the products only load once a guide is opened.
//
// If the shopper has saved recipients, the ones whose interests match are
// surfaced first — that is the whole point of saving them.

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Compass, Filter, Gift, Sparkles } from 'lucide-react';
import CurationIcon from '@/components/CurationIcon';
import { useGiftRecipients } from '@/hooks/useGiftRecipients';
import {
  CURATIONS,
  PRICE_POINT_LABELS,
  filterCurations,
  curationsForRecipient,
  curationSearchCount,
  type CurationAccent,
  type PricePoint,
} from '@/search/gift/curations';
import { AGE_BRACKETS, INTEREST_IDS, RECIPIENT_RELATIONS } from '@/search/gift/types';
import { AGE_BRACKET_LABELS, INTERESTS } from '@/search/gift/taxonomy';
import { RELATION_LABELS } from '@/search/gift/wizard';

const ACCENT_CLASSES: Record<CurationAccent, { chip: string; ring: string; icon: string }> = {
  blue: {
    chip: 'bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300',
    ring: 'hover:border-blue-300 dark:hover:border-blue-800',
    icon: 'bg-blue-100 text-blue-600 dark:bg-blue-900/40 dark:text-blue-300',
  },
  amber: {
    chip: 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300',
    ring: 'hover:border-amber-300 dark:hover:border-amber-800',
    icon: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
  },
  emerald: {
    chip: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300',
    ring: 'hover:border-emerald-300 dark:hover:border-emerald-800',
    icon: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300',
  },
  rose: {
    chip: 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300',
    ring: 'hover:border-rose-300 dark:hover:border-rose-800',
    icon: 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300',
  },
  violet: {
    chip: 'bg-violet-50 text-violet-700 dark:bg-violet-950/40 dark:text-violet-300',
    ring: 'hover:border-violet-300 dark:hover:border-violet-800',
    icon: 'bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-300',
  },
  slate: {
    chip: 'bg-slate-100 text-slate-700 dark:bg-slate-800/60 dark:text-slate-300',
    ring: 'hover:border-slate-300 dark:hover:border-slate-700',
    icon: 'bg-slate-100 text-slate-700 dark:bg-slate-800/60 dark:text-slate-300',
  },
};

const PRICE_POINTS: PricePoint[] = ['budget', 'midrange', 'luxury'];

const interestLabel = (id: string) => INTERESTS.find((entry) => entry.id === id)?.label ?? id;

export default function GiftGuidesIndex() {
  const { recipients } = useGiftRecipients();
  const [relation, setRelation] = useState<string>('');
  const [bracket, setBracket] = useState<string>('');
  const [interest, setInterest] = useState<string>('');
  const [pricePoint, setPricePoint] = useState<PricePoint | ''>('');

  const filtered = useMemo(
    () =>
      filterCurations({
        ...(relation ? { relation: relation as (typeof RECIPIENT_RELATIONS)[number] } : {}),
        ...(bracket ? { bracket: bracket as (typeof AGE_BRACKETS)[number] } : {}),
        ...(interest ? { interest: interest as (typeof INTEREST_IDS)[number] } : {}),
        ...(pricePoint ? { pricePoint } : {}),
      }),
    [relation, bracket, interest, pricePoint]
  );

  const suggestions = useMemo(() => {
    const out: Array<{ recipient: string; guides: typeof CURATIONS }> = [];
    for (const recipient of recipients.slice(0, 3)) {
      const guides = curationsForRecipient({
        interests: recipient.interests,
        ...(recipient.relation ? { relation: recipient.relation } : {}),
        bracket: undefined,
        ...(recipient.budget ? { priceCeiling: recipient.budget } : {}),
      }).slice(0, 3);
      if (guides.length > 0) out.push({ recipient: recipient.name, guides });
    }
    return out;
  }, [recipients]);

  const activeFilters = [relation, bracket, interest, pricePoint].filter(Boolean).length;

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10">
      <header className="mb-6">
        <div className="flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-300">
            <Compass size={22} />
          </span>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-gray-900 sm:text-3xl dark:text-white">
              Gift guides
            </h1>
            <p className="text-sm text-gray-500 dark:text-gray-400">
              {CURATIONS.length} hand-written guides. Every product inside one is a live retailer
              result — nothing here is a stale catalogue.
            </p>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
          <Link
            href="/gift"
            className="inline-flex items-center gap-1.5 rounded-full border border-gray-200 px-3 py-1.5 font-semibold text-gray-700 hover:bg-gray-50 dark:border-[#3a3a3a] dark:text-gray-200 dark:hover:bg-[#1c1c1c]"
          >
            <Gift size={13} /> Gift Genie
          </Link>
          <Link
            href="/gift/lists"
            className="inline-flex items-center gap-1.5 rounded-full border border-gray-200 px-3 py-1.5 font-semibold text-gray-700 hover:bg-gray-50 dark:border-[#3a3a3a] dark:text-gray-200 dark:hover:bg-[#1c1c1c]"
          >
            Your gift lists
          </Link>
        </div>
      </header>

      {suggestions.length > 0 && activeFilters === 0 && (
        <section className="mb-7" aria-label="Suggested for your people">
          <h2 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
            <Sparkles size={13} /> Matched to people you saved
          </h2>
          <div className="space-y-3">
            {suggestions.map(({ recipient, guides }) => (
              <div key={recipient} className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium text-gray-900 dark:text-white">{recipient}</span>
                {guides.map((guide) => (
                  <Link
                    key={guide.slug}
                    href={`/gift/guides/${guide.slug}`}
                    className="rounded-full bg-gray-100 px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-200 dark:bg-[#242424] dark:text-gray-200 dark:hover:bg-[#2e2e2e]"
                  >
                    {guide.title}
                  </Link>
                ))}
              </div>
            ))}
          </div>
        </section>
      )}

      <section
        aria-label="Filter guides"
        className="mb-6 rounded-2xl border border-gray-200 p-3 dark:border-[#2b2b2b]"
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 text-xs font-semibold text-gray-500 dark:text-gray-400">
            <Filter size={12} /> For
          </span>
          <select
            value={relation}
            onChange={(event) => setRelation(event.target.value)}
            aria-label="Who the guide is for"
            className="rounded-full border border-gray-200 px-2.5 py-1 text-xs text-gray-700 dark:border-[#3a3a3a] dark:bg-[#1c1c1c] dark:text-gray-200"
          >
            <option value="">anyone</option>
            {RECIPIENT_RELATIONS.map((id) => (
              <option key={id} value={id}>
                {RELATION_LABELS[id]}
              </option>
            ))}
          </select>
          <select
            value={bracket}
            onChange={(event) => setBracket(event.target.value)}
            aria-label="Age band"
            className="rounded-full border border-gray-200 px-2.5 py-1 text-xs text-gray-700 dark:border-[#3a3a3a] dark:bg-[#1c1c1c] dark:text-gray-200"
          >
            <option value="">any age</option>
            {AGE_BRACKETS.map((id) => (
              <option key={id} value={id}>
                {AGE_BRACKET_LABELS[id]}
              </option>
            ))}
          </select>
          <select
            value={interest}
            onChange={(event) => setInterest(event.target.value)}
            aria-label="Interest"
            className="rounded-full border border-gray-200 px-2.5 py-1 text-xs text-gray-700 dark:border-[#3a3a3a] dark:bg-[#1c1c1c] dark:text-gray-200"
          >
            <option value="">any interest</option>
            {INTERESTS.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.label}
              </option>
            ))}
          </select>
          <span className="mx-1 h-4 w-px bg-gray-200 dark:bg-[#3a3a3a]" />
          {PRICE_POINTS.map((point) => (
            <button
              key={point}
              type="button"
              aria-pressed={pricePoint === point}
              onClick={() => setPricePoint(pricePoint === point ? '' : point)}
              className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${
                pricePoint === point
                  ? 'bg-gray-900 text-white dark:bg-gray-100 dark:text-gray-900'
                  : 'bg-gray-100 text-gray-700 hover:bg-gray-200 dark:bg-[#242424] dark:text-gray-200 dark:hover:bg-[#2e2e2e]'
              }`}
            >
              {PRICE_POINT_LABELS[point]}
            </button>
          ))}
          {activeFilters > 0 && (
            <button
              type="button"
              onClick={() => {
                setRelation('');
                setBracket('');
                setInterest('');
                setPricePoint('');
              }}
              className="ml-auto text-xs font-medium text-blue-600 hover:underline dark:text-blue-400"
            >
              Clear {activeFilters} filter{activeFilters === 1 ? '' : 's'}
            </button>
          )}
        </div>
      </section>

      {filtered.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-gray-300 p-8 text-center text-sm text-gray-500 dark:border-[#3a3a3a] dark:text-gray-400">
          No guide matches those filters. Try clearing the price or age.
        </p>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((curation) => {
            const accent = ACCENT_CLASSES[curation.accent];
            return (
              <li key={curation.slug} className="min-w-0">
                <Link
                  href={`/gift/guides/${curation.slug}`}
                  className={`flex h-full flex-col rounded-2xl border border-gray-200 p-4 transition-colors dark:border-[#2b2b2b] ${accent.ring}`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className={`flex h-9 w-9 items-center justify-center rounded-xl ${accent.icon}`}>
                      <CurationIcon icon={curation.icon} size={17} />
                    </span>
                    <span className="text-[11px] text-gray-400 dark:text-gray-500">
                      {curationSearchCount(curation)} searches
                    </span>
                  </div>
                  <h2 className="mt-3 text-base font-semibold text-gray-900 dark:text-white">
                    {curation.title}
                  </h2>
                  <p className="mt-1 flex-1 text-xs leading-relaxed text-gray-500 dark:text-gray-400">
                    {curation.deck}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-1">
                    {curation.tags.interests.slice(0, 3).map((id) => (
                      <span
                        key={id}
                        className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${accent.chip}`}
                      >
                        {interestLabel(id)}
                      </span>
                    ))}
                    {curation.tags.pricePoints.map((point) => (
                      <span
                        key={point}
                        className="rounded-full bg-gray-100 px-2 py-0.5 text-[10px] font-medium text-gray-600 dark:bg-[#242424] dark:text-gray-300"
                      >
                        {PRICE_POINT_LABELS[point]}
                      </span>
                    ))}
                  </div>
                  <span className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-blue-600 dark:text-blue-400">
                    Open guide <ArrowRight size={12} />
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
