'use client';

// ── Pull to refresh ────────────────────────────────────────────────────
//
// Installed app, no browser chrome: the only way to ask "is this still the
// current page?" is a pull. Two rules make that gesture safe next to the rest
// of the UI:
//
//   • it may only start at the very top of the document, so scrolling up
//     never accidentally triggers it;
//   • a gesture that is mostly horizontal belongs to a carousel, so it is
//     abandoned before any pixel of pull is shown.
//
// What it refreshes is not this component's business: every section that can
// re-fetch registers itself on the refresh bus, then `router.refresh()` picks
// up server-rendered data. That keeps the gesture correct on pages that have
// no client sections at all.

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowDown, Loader2 } from 'lucide-react';
import { refreshAllSections, REFRESH_TIMEOUT_MS } from '@/lib/refresh-bus';

/** Distance (px, after resistance) that arms the refresh. */
const PULL_THRESHOLD = 68;
/** Hard stop, so a long swipe does not drag the indicator down the page. */
const MAX_PULL = 120;
/** Finger travel is damped: 2px of drag shows 1px of pull. */
const RESISTANCE = 0.5;
/** A refresh that finished instantly reads as "nothing happened". */
const MIN_SPIN_MS = 450;
/** Vertical travel below this is treated as a tap, not a pull. */
const START_SLOP = 8;

type Phase = 'idle' | 'pulling' | 'armed' | 'refreshing';

export default function PullToRefresh() {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>('idle');
  const [pull, setPull] = useState(0);

  const pullRef = useRef(0);
  const refreshingRef = useRef(false);
  const gesture = useRef({ startY: null as number | null, startX: 0, active: false });

  const applyPull = useCallback((distance: number) => {
    pullRef.current = distance;
    setPull(distance);
    setPhase(
      distance >= PULL_THRESHOLD ? 'armed' : distance > 0 ? 'pulling' : 'idle'
    );
  }, []);

  const runRefresh = useCallback(async () => {
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    setPhase('refreshing');
    pullRef.current = PULL_THRESHOLD;
    setPull(PULL_THRESHOLD);

    const startedAt = Date.now();
    try {
      window.navigator.vibrate?.(10);
      // Sections that own their data first, then the server-rendered tree.
      // `refreshAllSections` never rejects; `router.refresh()` is wrapped so a
      // failed refetch cannot leave the indicator stuck.
      await Promise.allSettled([
        refreshAllSections(REFRESH_TIMEOUT_MS),
        Promise.resolve(router.refresh()).catch(() => undefined),
      ]);
    } finally {
      const remaining = MIN_SPIN_MS - (Date.now() - startedAt);
      if (remaining > 0) {
        await new Promise((resolve) => setTimeout(resolve, remaining));
      }
      refreshingRef.current = false;
      applyPull(0);
    }
  }, [applyPull, router]);

  useEffect(() => {
    const atTop = () =>
      (window.scrollY || document.documentElement.scrollTop || 0) <= 0;

    const onTouchStart = (event: TouchEvent) => {
      if (refreshingRef.current || event.touches.length !== 1 || !atTop()) {
        gesture.current.startY = null;
        return;
      }
      const touch = event.touches[0];
      gesture.current.startY = touch.clientY;
      gesture.current.startX = touch.clientX;
      gesture.current.active = false;
    };

    const onTouchMove = (event: TouchEvent) => {
      const { startY, startX } = gesture.current;
      if (startY === null || refreshingRef.current || event.touches.length !== 1) {
        return;
      }

      const touch = event.touches[0];
      const dy = touch.clientY - startY;
      const dx = touch.clientX - startX;

      if (!gesture.current.active) {
        // Horizontal: the shopper is swiping a carousel, not pulling a page.
        if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > START_SLOP) {
          gesture.current.startY = null;
          return;
        }
        if (Math.abs(dy) < START_SLOP) return;
        // Upward, or the page scrolled away from the top mid-gesture: not ours.
        if (dy <= 0 || !atTop()) {
          gesture.current.startY = null;
          return;
        }
        gesture.current.active = true;
      }

      if (dy <= 0) {
        applyPull(0);
        return;
      }

      // The pull is ours: suppress the native rubber-band so the indicator is
      // the only thing that moves.
      if (event.cancelable) event.preventDefault();
      applyPull(Math.min(MAX_PULL, dy * RESISTANCE));
    };

    const onTouchEnd = () => {
      const wasActive = gesture.current.active;
      gesture.current.startY = null;
      gesture.current.active = false;
      if (!wasActive || refreshingRef.current) return;
      if (pullRef.current >= PULL_THRESHOLD) {
        void runRefresh();
      } else {
        applyPull(0);
      }
    };

    window.addEventListener('touchstart', onTouchStart, { passive: true });
    // Non-passive: `preventDefault` is what stops iOS overscroll fighting us.
    window.addEventListener('touchmove', onTouchMove, { passive: false });
    window.addEventListener('touchend', onTouchEnd, { passive: true });
    window.addEventListener('touchcancel', onTouchEnd, { passive: true });

    return () => {
      window.removeEventListener('touchstart', onTouchStart);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('touchend', onTouchEnd);
      window.removeEventListener('touchcancel', onTouchEnd);
    };
  }, [applyPull, runRefresh]);

  const visible = phase !== 'idle';
  const spinning = phase === 'refreshing';
  // Indicator trails the finger, then parks at the threshold while refreshing.
  const offset = Math.max(0, (spinning ? PULL_THRESHOLD : pull) - 44);

  return (
    <div
      aria-live="polite"
      role="status"
      className={`pointer-events-none fixed inset-x-0 top-0 z-[60] flex justify-center transition-opacity duration-150 ${
        visible ? 'opacity-100' : 'opacity-0'
      }`}
      style={{
        transform: `translate3d(0, ${offset}px, 0)`,
        transition:
          phase === 'pulling' || phase === 'armed'
            ? 'opacity 150ms ease'
            : 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1), opacity 150ms ease',
      }}
      data-testid="pull-to-refresh"
      data-phase={phase}
    >
      <div className="mt-2 flex items-center gap-2 rounded-full bg-white/95 px-3 py-1.5 text-xs font-medium text-gray-600 shadow-lg ring-1 ring-black/5 backdrop-blur dark:bg-[#242424]/95 dark:text-gray-200 dark:ring-white/10">
        {spinning ? (
          <Loader2 size={14} className="animate-spin" aria-hidden />
        ) : (
          <ArrowDown
            size={14}
            aria-hidden
            style={{
              transform: `rotate(${phase === 'armed' ? 180 : 0}deg)`,
              transition: 'transform 160ms ease',
            }}
          />
        )}
        <span>
          {spinning
            ? 'Refreshing…'
            : phase === 'armed'
              ? 'Release to refresh'
              : 'Pull to refresh'}
        </span>
      </div>
    </div>
  );
}
