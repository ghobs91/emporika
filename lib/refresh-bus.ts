// ── Refresh bus ────────────────────────────────────────────────────────
//
// One pull-to-refresh, many independent sections. Each section that can
// legitimately re-fetch its data registers a refresher when it mounts; the
// gesture fires them all through this registry instead of the gesture having
// to know which sections exist on the current page.
//
// Two properties matter:
//   • a refresher registered by an unmounted section must never run, hence the
//     unsubscribe handle each registrar keeps;
//   • one broken section must not leave the indicator spinning, hence the
//     per-refresher timeout plus `allSettled` — a page whose retailer APIs are
//     down still finishes the gesture.

export type Refresher = () => void | Promise<unknown>;

/** A section that hangs must not hang the pull gesture. */
export const REFRESH_TIMEOUT_MS = 20_000;

const refreshers = new Set<Refresher>();

/** Register a refresher; the returned function unregisters it. */
export function registerRefresher(refresher: Refresher): () => void {
  refreshers.add(refresher);
  return () => {
    refreshers.delete(refresher);
  };
}

/** Number of live refreshers — used by tests and for diagnostics. */
export function refresherCount(): number {
  return refreshers.size;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Refresh timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

/**
 * Run every registered refresher concurrently.
 *
 * Resolves once they have all settled (or timed out); never rejects, because
 * the gesture's job is to end, and individual sections surface their own
 * errors in place.
 */
export async function refreshAllSections(
  timeoutMs = REFRESH_TIMEOUT_MS
): Promise<void> {
  const running = [...refreshers].map((refresher) =>
    withTimeout(Promise.resolve().then(refresher), timeoutMs).catch(() => undefined)
  );
  await Promise.all(running);
}

/** Test seam: drop every registration without unmounting anything. */
export function clearRefreshersForTests(): void {
  refreshers.clear();
}
