// ── Deadline guard for optional, store-backed work ──────────────────────
//
// A request path that awaits a platform store has a cost the code cannot see:
// the round-trip belongs to the host, not to this repository. On Netlify it was
// observed to outlast the function ceiling while everything else had finished —
// `/api/trending` logged `Products grouped by department` and then died at 30s
// inside lead selection, answering 502 with no further log line (2026-12-07).
//
// Optional work (a personalised row lead, a similarity snapshot) is a
// preference, never a correctness requirement, so it must be able to lose. This
// guard races the work against the caller's remaining budget and hands back the
// deterministic fallback instead of letting one slow dependency own the whole
// response.
//
// The timer is always cleared. Leaving it pending is what makes an invocation
// look busy after the response was ready, and on a serverless host that is the
// difference between a clean finish and a killed request.

export interface DeadlineOutcome<T> {
  value: T;
  /**
   * True when the fallback was used — the budget was already exhausted, the
   * deadline passed, or the promise rejected. Callers surface this so a real
   * run can tell "personalisation is off" from "personalisation chose this".
   */
  fellBack: boolean;
}

/**
 * Await `promise` for at most `remainingMs`, else return `fallback`.
 *
 * A rejection is treated like a timeout: the caller asked for a value it can
 * render, not for an error to propagate.
 */
export async function withinDeadline<T>(
  promise: Promise<T>,
  fallback: T,
  remainingMs: number
): Promise<DeadlineOutcome<T>> {
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) {
    return { value: fallback, fellBack: true };
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let fellBack = false;

  try {
    const value = await Promise.race([
      promise.catch(() => {
        fellBack = true;
        return fallback;
      }),
      new Promise<T>((resolve) => {
        timer = setTimeout(() => {
          fellBack = true;
          resolve(fallback);
        }, remainingMs);
      }),
    ]);
    return { value, fellBack };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
