'use client';

// ── Gift recipient wizard ──────────────────────────────────────────────
//
// Five questions, one per screen, modelled on the onboarding on Shop's gift
// shop: relation → age → category → interests → the optional extras.
//
// Visually it follows the same sheet: a violet full-screen card, one huge
// question per screen, outlined pills instead of labelled fields, and a
// single dark button that says what happens next.
//
// The wizard is only a faster way to fill `RecipientDraft`. It computes no
// searches and sends nothing: the resulting profile is stored in this
// browser exactly like one created by the old flat form, and the interest
// chips are narrowed by `wizardInterests()` in `search/gift/wizard.ts`.

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, ChevronLeft, Sparkles, X } from 'lucide-react';
import type { RecipientDraft } from '@/lib/gift-recipients';
import { getRetailerInfo } from '@/lib/retailer';
import { PROVIDER_IDS } from '@/search/gift/recipient-schema';
import { isProviderDisabled } from '@/search/providers/availability';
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

const SHEET = 'bg-[#5c5fc8]';

const pillBase =
  'inline-flex shrink-0 items-center gap-2 rounded-full border px-5 py-2.5 text-[15px] font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-white/70';
const pillIdle = 'border-white/55 bg-transparent text-white hover:border-white hover:bg-white/10';
const pillActive = 'border-white bg-white text-[#3f43a0]';

const fieldClass =
  'w-full rounded-2xl border border-white/35 bg-white/10 px-4 py-3 text-sm text-white placeholder:text-white/45 outline-none transition-colors focus:border-white/80';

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

  const titleId = useId();
  const sheetRef = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);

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

  const goBack = useCallback(
    () => setStepIndex((current) => Math.max(0, current - 1)),
    []
  );

  const toggleInterest = (id: InterestId) =>
    setInterests((current) =>
      current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]
    );

  // The sheet owns the viewport while it is open: no scrolling behind it, and
  // Escape backs out one step at a time before it closes.
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      if (stepIndex > 0) goBack();
      else onCancel();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [goBack, onCancel, stepIndex]);

  // Step 1 asks for a nickname, so the answer starts focused — typing fills
  // the sheet instead of hunting for a field.
  useEffect(() => {
    if (step === 'relation') nameRef.current?.focus();
  }, [step]);

  const lastStep = stepIndex === WIZARD_STEPS.length - 1;

  return (
    <div className="fixed inset-0 z-50 flex items-stretch justify-center sm:items-center sm:p-6">
      <button
        type="button"
        aria-label="Close gift recipient setup"
        tabIndex={-1}
        onClick={onCancel}
        className="absolute inset-0 cursor-default bg-black/60 backdrop-blur-sm"
      />

      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={`relative flex h-full w-full max-w-[560px] flex-col overflow-hidden ${SHEET} text-white shadow-2xl sm:h-auto sm:max-h-[92dvh] sm:rounded-[2.25rem]`}
      >
        {/* Circular back / close, exactly where Shopify puts them */}
        <div className="flex shrink-0 items-center justify-between px-5 pt-5 sm:px-7 sm:pt-7">
          <button
            type="button"
            onClick={goBack}
            aria-label="Previous question"
            className={`flex h-11 w-11 items-center justify-center rounded-full border border-white/45 text-white transition-colors hover:bg-white/15 focus:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${
              stepIndex === 0 ? 'invisible' : ''
            }`}
          >
            <ChevronLeft size={20} />
          </button>

          <div className="flex gap-1.5" aria-hidden="true">
            {WIZARD_STEPS.map((entry, index) => (
              <span
                key={entry}
                className={`h-1.5 rounded-full transition-all duration-300 ${
                  index === stepIndex
                    ? 'w-6 bg-white'
                    : index < stepIndex
                      ? 'w-1.5 bg-white/70'
                      : 'w-1.5 bg-white/30'
                }`}
              />
            ))}
          </div>

          <button
            type="button"
            onClick={onCancel}
            aria-label="Close gift recipient setup"
            className="flex h-11 w-11 items-center justify-center rounded-full border border-white/45 text-white transition-colors hover:bg-white/15 focus:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
          >
            <X size={20} />
          </button>
        </div>

        {/* The question itself */}
        <form
          onSubmit={(event) => {
            event.preventDefault();
            goNext();
          }}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-10 pt-7 sm:px-9 sm:pt-9">
            {step === 'relation' && (
              <div className="text-center">
                <h2
                  id={titleId}
                  className="text-[2rem] font-black leading-[1.08] tracking-tight sm:text-[2.75rem]"
                >
                  {'Who are you '}
                  <br />
                  shopping for?
                </h2>
                <p className="mt-4 text-[15px] text-white/75">
                  We’ll find the right gift guides for them.
                </p>

                <label className="mt-10 block">
                  <span className="sr-only">What do you call them?</span>
                  <input
                    ref={nameRef}
                    required
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder="Add their nickname"
                    autoComplete="off"
                    maxLength={60}
                    className="w-full border-b border-transparent bg-transparent pb-1 text-center text-2xl font-bold text-white caret-white outline-none placeholder:text-white/55 focus:border-white/40 sm:text-[1.75rem]"
                  />
                </label>

                <div className="mt-9 flex flex-wrap justify-center gap-2.5">
                  {(Object.keys(RELATION_LABELS) as RecipientRelation[]).map((id) => {
                    const active = relation === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={active}
                        title={RELATION_HINTS[id]}
                        onClick={() => setRelation(id)}
                        className={`${pillBase} ${active ? pillActive : pillIdle}`}
                      >
                        {active && <Check size={15} />}
                        {RELATION_LABELS[id]}
                      </button>
                    );
                  })}
                </div>

                {relation === null && trimmedName.length === 0 && (
                  <p className="mt-6 text-xs text-white/55">
                    Pick one and add a name to continue.
                  </p>
                )}
              </div>
            )}

            {step === 'age' && (
              <div className="text-center">
                <h2
                  id={titleId}
                  className="text-[2rem] font-black leading-[1.08] tracking-tight sm:text-[2.75rem]"
                >
                  {'How old is '}
                  <br />
                  {displayName}?
                </h2>
                <p className="mt-4 text-[15px] text-white/75">
                  A range is enough — it decides what’s appropriate, not what you’ll see elsewhere.
                </p>

                <div className="mt-9 flex flex-wrap justify-center gap-2.5">
                  {WIZARD_AGE_OPTIONS.map((option) => {
                    const active = bracket === option.id;
                    return (
                      <button
                        key={option.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setBracket(option.id)}
                        className={`${pillBase} ${active ? pillActive : pillIdle}`}
                      >
                        {active && <Check size={15} />}
                        <span className="flex flex-col items-start leading-tight">
                          {option.label}
                          <span
                            className={`text-[11px] font-medium ${active ? 'text-[#3f43a0]/70' : 'text-white/55'}`}
                          >
                            {option.detail}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {step === 'category' && (
              <div className="text-center">
                <h2
                  id={titleId}
                  className="text-[2rem] font-black leading-[1.08] tracking-tight sm:text-[2.75rem]"
                >
                  {'Pick a category '}
                  <br />
                  for {displayName}.
                </h2>
                <p className="mt-4 text-[15px] text-white/75">Let’s narrow down the search.</p>

                <div className="mt-10 flex flex-wrap justify-center gap-2.5">
                  {categoryOptions(relation ?? 'other').map((option) => {
                    const active = gender === option.gender;
                    return (
                      <button
                        key={`${option.gender}-${option.label}`}
                        type="button"
                        aria-pressed={active}
                        title={option.hint}
                        onClick={() => setGender(option.gender)}
                        className={`${pillBase} ${active ? pillActive : pillIdle}`}
                      >
                        {active && <Check size={15} />}
                        {option.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {step === 'interests' && (
              <div className="text-center">
                <h2
                  id={titleId}
                  className="text-[2rem] font-black leading-[1.08] tracking-tight sm:text-[2.75rem]"
                >
                  {`What’s ${displayName} `}
                  <br />
                  interested in?
                </h2>

                <div className="mt-7 space-y-5">
                  {grouped.map(([group, list]) => (
                    <div key={group}>
                      <p className="mb-2 text-[10px] uppercase tracking-[0.12em] text-white/45">
                        {INTEREST_GROUP_LABELS[group] ?? group}
                      </p>
                      <div className="flex flex-wrap justify-center gap-2">
                        {list.map((interest) => {
                          const active = selected.includes(interest.id);
                          return (
                            <button
                              key={interest.id}
                              type="button"
                              aria-pressed={active}
                              onClick={() => toggleInterest(interest.id)}
                              title={interest.teaser}
                              className={`inline-flex items-center gap-1.5 rounded-full border px-4 py-2 text-sm font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${
                                active
                                  ? 'border-white bg-white text-[#3f43a0]'
                                  : 'border-white/55 text-white hover:border-white hover:bg-white/10'
                              }`}
                            >
                              {active && <Check size={13} />}
                              {interest.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {step === 'extras' && (
              <div className="text-center">
                <h2
                  id={titleId}
                  className="text-[2rem] font-black leading-[1.08] tracking-tight sm:text-[2.75rem]"
                >
                  {'Anything else '}
                  <br />
                  about {displayName}?
                </h2>
                <p className="mt-4 text-[15px] text-white/75">
                  Both optional. A budget caps every search; a retailer you leave out stays out.
                </p>

                <label className="mx-auto mt-9 block max-w-xs text-left">
                  <span className="mb-1.5 block text-xs font-medium text-white/70">
                    Budget ceiling (optional)
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="text-sm text-white/60">$</span>
                    <input
                      type="number"
                      min={1}
                      step="1"
                      value={budget}
                      onChange={(event) => setBudget(event.target.value)}
                      placeholder="No ceiling"
                      className={fieldClass}
                    />
                  </div>
                </label>

                <fieldset className="mt-7">
                  <legend className="mb-2.5 text-xs font-medium text-white/70">
                    Leave out these retailers (optional)
                  </legend>
                  <div className="flex flex-wrap justify-center gap-2">
                    {PROVIDER_IDS.filter(
                      (id) => !isProviderDisabled(id as RetailerSource)
                    ).map((id) => {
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
                          className={`rounded-full border px-4 py-1.5 text-xs font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${
                            active
                              ? 'border-white/80 bg-white/15 text-white line-through'
                              : 'border-white/45 text-white/85 hover:border-white hover:bg-white/10'
                          }`}
                        >
                          {getRetailerInfo(id as RetailerSource).label}
                        </button>
                      );
                    })}
                  </div>
                </fieldset>

                <div className="mx-auto mt-7 max-w-sm rounded-2xl bg-white/10 px-4 py-3 text-xs text-white/80">
                  <p className="font-semibold text-white">
                    {relation ? `${RELATION_LABELS[relation]} · ` : ''}
                    {AGE_BRACKET_LABELS[bracket]} · {GENDER_LABELS[gender]}
                  </p>
                  <p className="mt-1">
                    {selected.length > 0
                      ? `${selected.length} interest${selected.length === 1 ? '' : 's'}: ${shortlist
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

          {/* One button, and it says what happens next */}
          <div className="relative shrink-0 px-5 pb-6 pt-3 sm:px-7 sm:pb-7">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 -top-10 h-10 bg-gradient-to-t from-[#5c5fc8] to-transparent"
            />
            <p className="mb-3 text-center text-xs text-white/55">
              {step === 'interests'
                ? `${shortlist.length} interests to explore`
                : `Step ${stepIndex + 1} of ${WIZARD_STEPS.length}`}
            </p>
            {step === 'interests' && (
              <button
                type="button"
                onClick={() => setStepIndex((current) => current + 1)}
                className="mb-2 w-full text-center text-xs font-medium text-white/60 underline-offset-2 hover:text-white hover:underline"
              >
                Skip interests
              </button>
            )}
            <button
              type="submit"
              disabled={!canContinue}
              className="flex w-full items-center justify-center gap-2 rounded-full bg-[#141414] px-6 py-4 text-[15px] font-bold text-[#f6f1e7] transition-colors hover:bg-black focus:outline-none focus-visible:ring-2 focus-visible:ring-white/70 disabled:opacity-45"
            >
              {lastStep ? (
                <>
                  <Sparkles size={16} /> {exploreLabel(trimmedName || 'them')}
                </>
              ) : (
                'Next'
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
