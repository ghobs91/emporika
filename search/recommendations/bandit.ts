// ── Row-lead bandit ─────────────────────────────────────────────────────
//
// The home page picks which retailer/strategy leads each row. That is a
// decision with a measurable outcome (did people click the cards?), so it is
// modelled as a multi-armed bandit rather than a hard-coded list — hard-coding
// is how the electronics row ended up permanently led by whichever source
// happened to be first in the array.
//
// Thompson sampling over Beta(α, β) per arm:
//
//   · simple enough to reason about and to test without randomness (the RNG is
//     injected and seeded),
//   · explores automatically — an arm is tried in proportion to how plausible
//     it still is, so a new or previously-bad source is not starved,
//   · no separate epsilon schedule to tune.
//
// Two implementation decisions worth knowing:
//
//   · Counts are decayed toward the prior with a long half-life (14 days) so a
//     lead that worked last quarter does not stay frozen at the top forever.
//   · Arms are namespaced per row (`row:electronics:lead:shopify`). A source can
//     be right for fashion and wrong for electronics; pooling them would learn
//     an average nobody wants.

export const BANDIT_VERSION = 1 as const;
export const PRIOR_ALPHA = 1;
export const PRIOR_BETA = 1;
export const DEFAULT_HALF_LIFE_DAYS = 14;

export type Lead = 'bestbuy' | 'shopify' | 'covisitation' | 'catalog';

export interface ArmStats {
  alpha: number;
  beta: number;
  impressions: number;
  clicks: number;
  updatedAt: string;
}

export interface BanditState {
  version: typeof BANDIT_VERSION;
  arms: Record<string, ArmStats>;
  updatedAt: string;
}

export function armId(category: string, lead: Lead | string): string {
  return `row:${category}:lead:${lead}`;
}

export function emptyBanditState(now = Date.now()): BanditState {
  return { version: BANDIT_VERSION, arms: {}, updatedAt: new Date(now).toISOString() };
}

function armOf(state: BanditState, id: string, now: number): ArmStats {
  const existing = state.arms[id];
  if (existing) return existing;
  const created: ArmStats = {
    alpha: PRIOR_ALPHA,
    beta: PRIOR_BETA,
    impressions: 0,
    clicks: 0,
    updatedAt: new Date(now).toISOString(),
  };
  state.arms[id] = created;
  return created;
}

// ── Deterministic RNG ───────────────────────────────────────────────────

/** Small, fast, seedable PRNG. Not cryptographic — it only picks bandit arms. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** FNV-1a; stable across runs and processes, unlike `Math.random`. */
export function hashString(value: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * Build a PRNG from parts. Seeding per (session, row, day) keeps a visitor's
 * rows stable while they browse — the same person clicking around should not
 * see the lead source flip on every request, which would make the click signal
 * meaningless.
 */
export function rngFrom(...parts: Array<string | number>): () => number {
  return mulberry32(hashString(parts.join('|')));
}

// ── Sampling ────────────────────────────────────────────────────────────

function gaussian(rng: () => number): number {
  // Box–Muller. Guard log(0).
  const u1 = Math.max(rng(), Number.EPSILON);
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

function sampleGamma(shape: number, rng: () => number): number {
  // Marsaglia–Tsang (2000). Valid for shape >= 1; smaller shapes are boosted
  // and rescaled, which is where the `* Math.pow(u, 1 / shape)` term comes from.
  if (shape < 1) {
    const u = Math.max(rng(), Number.EPSILON);
    return sampleGamma(shape + 1, rng) * Math.pow(u, 1 / shape);
  }
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x: number;
    let v: number;
    do {
      x = gaussian(rng);
      v = 1 + c * x;
    } while (v <= 0);
    v = v * v * v;
    const u = rng();
    if (u < 1 - 0.0331 * x * x * x * x) return d * v;
    if (Math.log(Math.max(u, Number.EPSILON)) < 0.5 * x * x + d * (1 - v + Math.log(v))) {
      return d * v;
    }
  }
}

/** Beta(α, β) sample as the ratio of two gammas. */
export function sampleBeta(alpha: number, beta: number, rng: () => number): number {
  const a = Math.max(alpha, Number.EPSILON);
  const b = Math.max(beta, Number.EPSILON);
  const x = sampleGamma(a, rng);
  const y = sampleGamma(b, rng);
  const sum = x + y;
  return sum > 0 ? x / sum : 0.5;
}

export interface ArmChoice {
  armId: string;
  /** The drawn Thompson sample; useful in logs when explaining a choice. */
  sample: number;
}

/**
 * Pick the arm with the highest drawn sample. Unknown arms are given the prior,
 * which keeps them competitive without special-casing exploration.
 */
export function selectArm(
  state: BanditState,
  armIds: readonly string[],
  rng: () => number,
  now = Date.now()
): ArmChoice | null {
  if (armIds.length === 0) return null;

  let best: ArmChoice | null = null;
  for (const id of armIds) {
    const arm = state.arms[id] ?? armOf(state, id, now);
    const sample = sampleBeta(arm.alpha, arm.beta, rng);
    if (!best || sample > best.sample) best = { armId: id, sample };
  }
  return best;
}

/**
 * Fold observed impressions/clicks into an arm.
 *
 * `impressions` is the number of cards shown under that arm and `clicks` how
 * many were opened, so β grows with exposure and α with success: the posterior
 * mean α/(α+β) is exactly the smoothed CTR.
 */
export function updateBandit(
  state: BanditState,
  update: { armId: string; impressions: number; clicks: number; now?: number }
): BanditState {
  const now = update.now ?? Date.now();
  const impressions = Math.max(0, Math.floor(update.impressions));
  const clicks = Math.max(0, Math.min(impressions, Math.floor(update.clicks)));
  if (impressions === 0 && clicks === 0) return state;

  const arm = armOf(state, update.armId, now);
  arm.alpha += clicks;
  arm.beta += impressions - clicks;
  arm.impressions += impressions;
  arm.clicks += clicks;
  arm.updatedAt = new Date(now).toISOString();
  state.updatedAt = arm.updatedAt;
  return state;
}

/**
 * Move every arm's counts toward the prior by whole half-lives elapsed.
 *
 * Fractional aging is skipped on purpose: decaying by 0.98 on every request
 * would make the state depend on traffic volume rather than time.
 */
export function decayBandit(
  state: BanditState,
  now = Date.now(),
  halfLifeDays: number = DEFAULT_HALF_LIFE_DAYS
): BanditState {
  const last = Date.parse(state.updatedAt);
  if (!Number.isFinite(last) || now <= last) return state;

  const elapsedDays = (now - last) / 86_400_000;
  const halves = Math.floor(elapsedDays / Math.max(0.5, halfLifeDays));
  if (halves <= 0) return state;

  const factor = Math.pow(0.5, halves);

  for (const arm of Object.values(state.arms)) {
    // Decay the evidence, not the prior: (α-1) and (β-1) are what observations
    // added, so shrinking them keeps unseen arms at α=β=1.
    arm.alpha = PRIOR_ALPHA + (arm.alpha - PRIOR_ALPHA) * factor;
    arm.beta = PRIOR_BETA + (arm.beta - PRIOR_BETA) * factor;
    arm.impressions = Math.round(arm.impressions * factor);
    arm.clicks = Math.round(arm.clicks * factor);
    arm.updatedAt = new Date(now).toISOString();
  }
  state.updatedAt = new Date(now).toISOString();
  return state;
}

/** Smoothed CTR, for logging and for the API response. */
export function armRate(arm: ArmStats | undefined): number {
  if (!arm) return 0.5;
  return arm.alpha / (arm.alpha + arm.beta);
}
