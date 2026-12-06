'use client';

// ── Gift recipient wizard ──────────────────────────────────────────────
//
// Five questions, one per screen, modelled on the onboarding on Shop's gift
// shop: relation → age → category → interests → the optional extras.
//
// The wizard is only a faster way to fill `RecipientDraft`. It computes no
// searches and sends nothing: the resulting profile is stored in this
// browser exactly like one created by the old flat form, and the interest
// chips are narrowed by `wizardInterests()` in `search/gift/wizard.ts`.

import { useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Baby,
  Check,
  Gift,
  Heart,
  HeartHandshake,
  Sparkles,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react';
import type { RecipientDraft } from '@/lib/gift-recipients';
import { getRetailerInfo } from '@/lib/retailer';
import { PROVIDER_IDS } from '@/search/gift/recipient-schema';
import {
  INTEREST_GROUP_LABELS,
  AGE_BRACKET_LABELS,
  GENDER_LABELS,
  ageBracketForAge,
} from '@/search/gift/taxonomy';
import {
  RELATION_HINTS,
  RELATION_LABELS,
  WIZARD_AGE_OPTIONS,
  WIZARD_STEPS,
  WIZARD_STEP_LABELS,
  categoryOptions,
  exploreLabel,
  wizardInterests,
  type RecipientRelation,
} from '@/search/gift/wizard';
import type {
  AgeBracket,
  Gender,
  GiftRecipient,
  InterestGroup,
  InterestId,
} from '@/search/gift/types';
import type { RetailerSource } from '@/types/unified';

const RELATION_ICONS: Record<RecipientRelation, LucideIcon> = {
  partner: Heart,
  child: Baby,
  friend: Users,
  parent: HeartHandshake,
  other: Gift,
};

const cardBase =
  'rounded-2xl border p-4 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500';
const cardIdle =
  'border-gray-200 hover:border-gray-400 dark:border-[#2b2b2b] dark:hover:border-gray-500';
const cardActive =
  'border-blue-500 bg-blue-50 dark:border-blue-500 dark:bg-blue-950/40';

const inputClass =
  'w-full rounded-xl border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 outline-none focus:border-blue-500 dark:border-[#3a3a3a] dark:bg-[#1c1c1c] dark:text-white';

export default function GiftRecipientWizard({
  initial,
  onSubmit,
  onCancel,
}: {
  /** Existing profile when editing; omit when adding someone new. */
  initial?: GiftRecipient;
  onSubmit: (draft: RecipientDraft) => void;
  onCancel: () => void;
}) {
  const [stepIndex, setStepIndex] = useState(0);
  const [name, setName] = useState(initial?.name ?? '');
  const [relation, setRelation] = useState<RecipientRelation | null>(initial?.relation ?? null);
  const [bracket, setBracket] = useState<AgeBracket>(() =>
    initial ? ageBracketForAge(initial.age) : 'adult'
  );
  const [gender, setGender] = useState<Gender>(initial?.gender ?? 'unspecified');
  const [interests, setInterests] = useState<InterestId[]>(() => [...(initial?.interests ?? [])]);
  const [budget, setBudget] = useState(
    initial?.budget !== undefined ? String(initial.budget) : ''
  );
  const [excludedProviders, setExcludedProviders] = useState<string[]>(() => [
    ...(initial?.excludedProviders ?? []),
  ]);

  const step = WIZARD_STEPS[stepIndex];
  const trimmedName = name.trim();
  const displayName = trimmedName.length > 0 ? trimmedName : 'them';

  const shortlist = useMemo(
    () => wizardInterests({ relation: relation ?? 'other', bracket, gender }),
    [relation, bracket, gender]
  );

  // Selections outside the current shortlist (e.g. after changing the age)
  // are dropped rather than kept invisibly.
  const allowed = useMemo(() => new Set(shortlist.map((entry) => entry.id)), [shortlist]);
  const selected = useMemo(
    () => interests.filter((id) => allowed.has(id)),
    [interests, allowed]
  );

  const grouped = useMemo(() => {
    const map = new Map<InterestGroup, typeof shortlist>();
    for (const entry of shortlist) {
      const list = map.get(entry.group) ?? [];
      list.push(entry);
      map.set(entry.group, list);
    }
    return Array.from(map.entries());
  }, [shortlist]);

  // Nobody is assumed to be a partner: step 1 has to be answered.
  const canContinue = step !== 'relation' || (trimmedName.length > 0 && relation !== null);

  const representativeAge =
    WIZARD_AGE_OPTIONS.find((option) => option.id === bracket)?.representativeAge ?? 32;

  const finish = () => {
    const parsedBudget = Number.parseFloat(budget);
    onSubmit({
      name: trimmedName,
      gender,
      ...(relation ? { relation } : {}),
      age: representativeAge,
      interests: selected,
      ...(Number.isFinite(parsedBudget) && parsedBudget > 0 ? { budget: parsedBudget } : {}),
      ...(excludedProviders.length > 0 ? { excludedProviders } : {}),
    });
  };

  const goNext = () => {
    if (!canContinue) return;
    if (stepIndex === WIZARD_STEPS.length - 1) {
      finish();
      return;
    }
    setStepIndex((current) => current + 1);
  };

  const goBack = () => setStepIndex((current) => Math.max(0, current - 1));

  const toggleInterest = (id: InterestId) =>
    setInterests((current) =>
      current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]
    );

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        goNext();
      }}
      className="mb-6 overflow-hidden rounded-2xl border border-gray-200 dark:border-[#2b2b2b]"
    >
      {/* Header: title + progress + close */}
      <div className="border-b border-gray-200 px-5 py-4 dark:border-[#2b2b2b]">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-[11px] font-medium uppercase tracking-wide text-gray-400 dark:text-gray-500">
              {initial ? `Editing ${initial.name}` : 'New gift recipient'}
            </p>
            <p className="text-sm font-semibold text-gray-900 dark:text-white">
              Step {stepIndex + 1} of {WIZARD_STEPS.length} · {WIZARD_STEP_LABELS[step]}
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Close wizard"
            className="rounded-lg p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-700 dark:hover:bg-[#2a2a2a]"
          >
            <X size={16} />
          </button>
        </div>
        <div
          className="mt-3 h-1.5 overflow-hidden rounded-full bg-gray-100 dark:bg-[#2a2a2a]"
          role="progressbar"
          aria-valuemin={1}
          aria-valuemax={WIZARD_STEPS.length}
          aria-valuenow={stepIndex + 1}
          aria-label="Wizard progress"
        >
          <div
            className="h-full rounded-full bg-blue-600 transition-[width] duration-300"
            style={{ width: `${((stepIndex + 1) / WIZARD_STEPS.length) * 100}%` }}
          />
        </div>
      </div>

      <div className="px-5 py-6">
        {step === 'relation' && (
          <div>
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
              Shopping for someone special?
            </h2>
            <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
              Start with who they are. We’ll use that to pick the interests worth asking about.
            </p>

            <div className="mt-4 grid gap-2 sm:grid-cols-3">              {(Object.keys(RELATION_LABELS) as RecipientRelation[]).map((id) => {
                const Icon = RELATION_ICONS[id];
                const active = relation === id;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setRelation(id)}
                    className={`${cardBase} ${active ? cardActive : cardIdle}`}
                  >
                    <span className="flex items-center gap-2">
                      <Icon
                        size={18}
                        className={
                          active ? 'text-blue-600 dark:text-blue-400' : 'text-gray-500 dark:text-gray-400'
                        }
                      />
                      <span className="text-sm font-semibold text-gray-900 dark:text-white">
                        {RELATION_LABELS[id]}
                      </span>
                    </span>
                    <span className="mt-1 block text-xs text-gray-500 dark:text-gray-400">
                      {RELATION_HINTS[id]}
                    </span>
                  </button>
                );
              })}
            </div>

            {relation === null && (
              <p className="mt-2 text-[11px] text-gray-400 dark:text-gray-500">
                Pick one and add a name to continue.
              </p>
            )}

            <label className="mt-5 block">
              <span className="mb-1 block text-xs font-medium text-gray-600 dark:text-gray-300">
                What do you call them?
              </span>
              <input
                required
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="e.g. Priya, Mom, my nephew Leo"
                autoComplete="off"
                maxLength={60}
                className={inputClass}
              />
              <span className="mt-1 block text-[11px] text-gray-400 dark:text-gray-500">
                Saved on this device only — it labels their gift profile.
              </span>
            </label>
          </div>
        )}

        {step === 'age' && (
          <div>
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
              How old is {displayName}?
            </h2>
            <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
              An age range is enough. It decides which gift ideas are appropriate, not what you’ll
              see elsewhere.
            </p>

            <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
              {WIZARD_AGE_OPTIONS.map((option) => {
                const active = bracket === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setBracket(option.id)}
                    className={`${cardBase} ${active ? cardActive : cardIdle} px-3 py-2.5`}
                  >
                    <span className="block text-sm font-semibold text-gray-900 dark:text-white">
                      {option.label}
                    </span>
                    <span className="block text-xs text-gray-500 dark:text-gray-400">
                      {option.detail}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {step === 'category' && (
          <div>
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
              Pick a category for {displayName}.
            </h2>
            <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
              This narrows the gift ideas. “All” is a fine answer — it just searches the wider
              range.
            </p>

            <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
              {categoryOptions(relation ?? 'other').map((option) => {
                const active = gender === option.gender;
                return (
                  <button
                    key={`${option.gender}-${option.label}`}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setGender(option.gender)}
                    className={`${cardBase} ${active ? cardActive : cardIdle} px-3 py-2.5`}
                  >
                    <span className="block text-sm font-semibold text-gray-900 dark:text-white">
                      {option.label}
                    </span>
                    <span className="block text-xs text-gray-500 dark:text-gray-400">
                      {option.hint}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {step === 'interests' && (
          <div>
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
              What’s {displayName} interested in?
            </h2>
            <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
              {shortlist.length} ideas worth asking about for{' '}
              {relation === 'child'
                ? 'a child'
                : relation
                  ? `a ${RELATION_LABELS[relation].toLowerCase()}`
                  : 'this person'}{' '}
              this age. Pick any, or skip.
            </p>

            <div className="mt-4 space-y-3">
              {grouped.map(([group, list]) => (
                <div key={group}>
                  <p className="mb-1.5 text-[11px] uppercase tracking-wide text-gray-400 dark:text-gray-500">
                    {INTEREST_GROUP_LABELS[group] ?? group}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {list.map((interest) => {
                      const active = selected.includes(interest.id);
                      return (
                        <button
                          key={interest.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => toggleInterest(interest.id)}
                          title={interest.teaser}
                          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs transition-colors ${
                            active
                              ? 'border-blue-500 bg-blue-600 text-white'
                              : 'border-gray-200 text-gray-600 hover:border-gray-400 dark:border-[#3a3a3a] dark:text-gray-300 dark:hover:border-gray-500'
                          }`}
                        >
                          {active && <Check size={11} />}
                          {interest.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>

            {selected.length > 0 && (
              <p className="mt-3 text-xs text-gray-500 dark:text-gray-400">
                {selected.length} selected ·{' '}
                {shortlist
                  .filter((interest) => selected.includes(interest.id))
                  .map((interest) => interest.label)
                  .join(', ')}
              </p>
            )}
          </div>
        )}

        {step === 'extras' && (
          <div>
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
              Anything else about {displayName}?
            </h2>
            <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
              Both optional. A budget caps every search; leaving a retailer out keeps it out of
              their profile for good.
            </p>

            <label className="mt-4 block max-w-xs">
              <span className="mb-1 block text-xs font-medium text-gray-600 dark:text-gray-300">
                Budget ceiling (optional)
              </span>
              <div className="flex items-center gap-2">
                <span className="text-sm text-gray-500 dark:text-gray-400">$</span>
                <input
                  type="number"
                  min={1}
                  step="1"
                  value={budget}
                  onChange={(event) => setBudget(event.target.value)}
                  placeholder="No ceiling"
                  className={inputClass}
                />
              </div>
            </label>

            <fieldset className="mt-5">
              <legend className="mb-2 text-xs font-medium text-gray-600 dark:text-gray-300">
                Leave out these retailers (optional)
              </legend>
              <div className="flex flex-wrap gap-1.5">
                {PROVIDER_IDS.map((id) => {
                  const active = excludedProviders.includes(id);
                  return (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={active}
                      onClick={() =>
                        setExcludedProviders((current) =>
                          active
                            ? current.filter((entry) => entry !== id)
                            : [...current, id]
                        )
                      }
                      className={`rounded-full border px-2.5 py-1 text-xs transition-colors ${
                        active
                          ? 'border-red-400 bg-red-50 text-red-700 line-through dark:border-red-800 dark:bg-red-950/40 dark:text-red-300'
                          : 'border-gray-200 text-gray-600 hover:border-gray-400 dark:border-[#3a3a3a] dark:text-gray-300 dark:hover:border-gray-500'
                      }`}
                    >
                      {getRetailerInfo(id as RetailerSource).label}
                    </button>
                  );
                })}
              </div>
            </fieldset>

            <div className="mt-5 rounded-xl bg-gray-50 px-4 py-3 text-xs text-gray-600 dark:bg-[#1c1c1c] dark:text-gray-300">
              <p className="font-medium text-gray-900 dark:text-white">
                {relation ? `${RELATION_LABELS[relation]} · ` : ''}
                {AGE_BRACKET_LABELS[bracket]} · {GENDER_LABELS[gender]}
              </p>
              <p className="mt-1">
                {selected.length > 0
                  ? `Interests: ${shortlist
                      .filter((interest) => selected.includes(interest.id))
                      .map((interest) => interest.label)
                      .join(', ')}`
                  : 'No interests picked — searches will cover the whole category.'}
                {budget.trim() !== '' && Number.parseFloat(budget) > 0
                  ? ` · under $${Math.round(Number.parseFloat(budget))}`
                  : ''}
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Footer navigation */}
      <div className="flex items-center justify-between gap-3 border-t border-gray-200 px-5 py-4 dark:border-[#2b2b2b]">
        <button
          type="button"
          onClick={goBack}
          disabled={stepIndex === 0}
          className="inline-flex items-center gap-1.5 rounded-full px-3 py-2 text-sm font-medium text-gray-600 transition-colors hover:bg-gray-100 disabled:invisible dark:text-gray-300 dark:hover:bg-[#242424]"
        >
          <ArrowLeft size={15} /> Back
        </button>

        <div className="flex items-center gap-2">
          {step === 'interests' && (
            <button
              type="button"
              onClick={() => setStepIndex((current) => current + 1)}
              className="rounded-full px-3 py-2 text-sm font-medium text-gray-500 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-[#242424]"
            >
              Skip
            </button>
          )}
          <button
            type="submit"
            disabled={!canContinue}
            className="inline-flex items-center gap-1.5 rounded-full bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-50"
          >
            {stepIndex === WIZARD_STEPS.length - 1 ? (
              <>
                <Sparkles size={15} /> {exploreLabel(trimmedName || 'them')}
              </>
            ) : (
              <>
                Next <ArrowRight size={15} />
              </>
            )}
          </button>
        </div>
      </div>
    </form>
  );
}
