'use client';

// ── \"Your vote changed this\" banner ───────────────────────────────────
//
// A vote re-ranks silently otherwise: the cards move, but the shopper has no
// idea whether anything happened or whether it was one card or twelve. This
// banner says what moved, offers the undo, and links to the learned profile.
//
// It only appears after an actual vote in this session — never on load — and it
// disappears on its own, because a permanent explanation becomes furniture.

import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Sparkles, Undo2, X } from 'lucide-react';
import { subscribeTasteVotes, type TasteVoteEvent } from '@/lib/taste/client';
import { useTaste } from '@/hooks/useTaste';
import { suppressionFor } from '@/lib/taste/ledger';
import type { Movement } from '@/lib/taste/rerank';

const VISIBLE_MS = 9000;

export interface PersonalisationBannerProps {
  /** Position changes from the latest re-rank, biggest jump first. */
  movements?: Movement[];
  /** How many products the shopper's downvotes removed from this list. */
  hiddenCount?: number;
  /** Strongest learned reason currently applied, if any. */
  reason?: string;
  /** Opens the \"what Emporika learned\" sheet. */
  onOpenProfile?: () => void;
  className?: string;
}

export default function PersonalisationBanner({
  movements = [],
  hiddenCount = 0,
  reason,
  onOpenProfile,
  className = '',
}: PersonalisationBannerProps) {
  const { undo, vector } = useTaste();
  // The banner is driven entirely by the vote event stream: a new vote shows it,
  // an undo (or a dismissal, or the timeout) clears it. Keeping the timer inside
  // the subscription means no effect ever cascades a render from a render.
  const [event, setEvent] = useState<TasteVoteEvent | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const clearTimer = () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
    const unsubscribe = subscribeTasteVotes((next) => {
      clearTimer();
      if (!next || next.direction === 'undo') {
        setDismissed(false);
        setEvent(null);
        return;
      }
      setDismissed(false);
      setEvent(next);
      timer.current = setTimeout(() => {
        timer.current = null;
        setEvent(null);
      }, VISIBLE_MS);
    });
    return () => {
      clearTimer();
      unsubscribe();
    };
  }, []);

  const visible = Boolean(event) && !dismissed;
  const hide = () => setDismissed(true);

  if (!visible || !event) return null;

  const up = event.direction === 'up';
  const biggest = movements[0];
  const texture = up ? 'emerald' : 'zinc';

  // What to say, in order of what the shopper can actually see change.
  // The banner is rendered by every surface, and a vote in one row can suppress
  // a group that a different row never showed (or the vote happened in a carousel
  // with no banner of its own). So the suppression is read from the profile the
  // vote produced — the one thing every surface agrees on — never from the list
  // this banner happens to sit above.
  const suppressed = event.direction === 'down' ? suppressionFor(event.facets, vector) : null;
  const headline = up
    ? biggest
      ? `${biggest.name.length > 42 ? `${biggest.name.slice(0, 42)}…` : biggest.name} moved up ${Math.abs(
          biggest.to - biggest.from
        )} ${Math.abs(biggest.to - biggest.from) === 1 ? 'spot' : 'spots'}`
      : 'Taste saved — it will shape your next search'
    : suppressed
      ? `${suppressed.label[0].toUpperCase()}${suppressed.label.slice(1)} hidden from your lists`
      : hiddenCount > 0
        ? `Hidden from these results${hiddenCount > 1 ? ` (${hiddenCount})` : ''}`
        : 'We will show fewer like this';

  const detail = up
    ? reason
      ? `Learned: ${reason.toLowerCase()}`
      : movements.length > 1
        ? `${movements.length} items re-ranked`
        : 'Saved to your profile'
    : suppressed
      ? 'Two thumbs-down and the whole group goes — undo to bring it back'
      : hiddenCount > 0
        ? 'Your other picks moved up'
        : 'Saved to your profile';

  return (
    <div
      role="status"
      aria-live="polite"
      data-taste-banner=""
      className={[
        'taste-rise relative flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border px-3.5 py-2.5 text-[12.5px]',
        up
          ? 'border-emerald-200/80 bg-emerald-50/80 dark:border-emerald-500/25 dark:bg-emerald-500/10'
          : 'border-zinc-200/80 bg-zinc-100/80 dark:border-zinc-700/70 dark:bg-zinc-800/50',
        className,
      ].join(' ')}
    >
      <span
        className={[
          'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full',
          texture === 'emerald'
            ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
            : 'bg-zinc-500/15 text-zinc-600 dark:text-zinc-300',
        ].join(' ')}
      >
        <Sparkles size={14} strokeWidth={2.3} />
      </span>

      <div className="min-w-0 flex-1 basis-full sm:basis-0">
        <p className="line-clamp-2 font-medium text-zinc-900 dark:text-zinc-100">{headline}</p>
        <p className="line-clamp-2 text-[11.5px] text-zinc-500 dark:text-zinc-400">{detail}</p>
      </div>

      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => undo(event.facets)}
          className="inline-flex items-center gap-1 rounded-full border border-zinc-300/80 bg-white/70 px-2.5 py-1 text-[11.5px] font-medium text-zinc-700 transition-colors hover:bg-white dark:border-zinc-600/70 dark:bg-zinc-900/60 dark:text-zinc-200 dark:hover:bg-zinc-900"
        >
          <Undo2 size={12} strokeWidth={2.3} />
          Undo
        </button>
        {onOpenProfile && (
          <button
            type="button"
            onClick={onOpenProfile}
            className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11.5px] font-medium text-zinc-600 transition-colors hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-white"
          >
            What&apos;s learned
            <ArrowUpRight size={12} strokeWidth={2.4} />
          </button>
        )}
        <button
          type="button"
          onClick={hide}
          aria-label="Dismiss"
          className="rounded-full p-1 text-zinc-400 transition-colors hover:text-zinc-700 dark:hover:text-zinc-200"
        >
          <X size={13} />
        </button>
      </div>
    </div>
  );
}
