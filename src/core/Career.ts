/** Lifetime totals across every solo run, and the bike liveries they unlock. DOM- and three.js-free so node can test it. */

export const CAREER_KEY = 'canyonride_career_v1';

export interface Career {
  runs: number;
  finishes: number;
  metres: number;
  gold: number;
  flips: number;
  spins: number;
  gaps: number;
  headshots: number;
  barrels: number;
  rings: number;
  bestMultiplier: number;
  /** Longest daily-canyon streak seen. */
  bestStreak: number;
  /** Id of the chosen livery; empty means the classic orange bike. */
  livery: string;
}

export interface RunStats {
  won: boolean;
  gold: boolean;
  metres: number;
  flips: number;
  spins: number;
  gaps: number;
  headshots: number;
  barrels: number;
  rings: number;
  bestMultiplier: number;
  streak?: number;
}

export interface LiveryUnlock {
  id: string;
  label: string;
  /** What the rider has to do, shown on the locked swatch. */
  requirement: string;
  test: (c: Career) => boolean;
}

export const CLASSIC_LIVERY = 'classic';

export const LIVERY_UNLOCKS: readonly LiveryUnlock[] = [
  { id: 'dune', label: 'Dune', requirement: 'Finish 10 runs', test: (c) => c.finishes >= 10 },
  { id: 'gilt', label: 'Gilt', requirement: 'Earn 5 gold medals', test: (c) => c.gold >= 5 },
  { id: 'nightfall', label: 'Nightfall', requirement: 'Land 200 flips', test: (c) => c.flips >= 200 },
  { id: 'ember', label: 'Ember', requirement: 'Score 50 headshots', test: (c) => c.headshots >= 50 },
  { id: 'aurora', label: 'Aurora', requirement: 'Reach a 7-day daily streak', test: (c) => c.bestStreak >= 7 },
];

export function createCareer(): Career {
  return {
    runs: 0, finishes: 0, metres: 0, gold: 0, flips: 0, spins: 0, gaps: 0, headshots: 0,
    barrels: 0, rings: 0, bestMultiplier: 0, bestStreak: 0, livery: '',
  };
}

const COUNTERS: readonly (keyof Career)[] = [
  'runs', 'finishes', 'metres', 'gold', 'flips', 'spins', 'gaps', 'headshots', 'barrels', 'rings',
  'bestMultiplier', 'bestStreak',
];

/** Anything that is not a plain object of finite non-negative numbers falls back field by field. */
export function sanitizeCareer(raw: unknown): Career {
  const c = createCareer();
  if (!raw || typeof raw !== 'object') return c;
  const src = raw as Record<string, unknown>;
  for (const k of COUNTERS) {
    const v = src[k];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) (c[k] as number) = v;
  }
  if (typeof src.livery === 'string' && src.livery.length < 32) c.livery = src.livery;
  return c;
}

type Store = Pick<Storage, 'getItem' | 'setItem'>;

function defaultStore(): Store | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function loadCareer(store: Store | null = defaultStore()): Career {
  try {
    const raw = store?.getItem(CAREER_KEY);
    return sanitizeCareer(raw ? JSON.parse(raw) : null);
  } catch {
    return createCareer();
  }
}

export function saveCareer(career: Career, store: Store | null = defaultStore()): void {
  try {
    store?.setItem(CAREER_KEY, JSON.stringify(career));
  } catch {
    // Career is a bonus; a full or blocked store only costs the progress.
  }
}

export function unlockedLiveryIds(c: Career): string[] {
  return LIVERY_UNLOCKS.filter((u) => u.test(c)).map((u) => u.id);
}

/** The livery to ride: the saved choice if it is still unlocked, otherwise the classic bike. */
export function activeLiveryId(c: Career): string {
  return c.livery && unlockedLiveryIds(c).includes(c.livery) ? c.livery : CLASSIC_LIVERY;
}

/** Folds one finished run into the career and returns the liveries it unlocked. */
export function addRun(c: Career, run: RunStats): LiveryUnlock[] {
  const before = unlockedLiveryIds(c);
  c.runs++;
  if (run.won) c.finishes++;
  if (run.gold) c.gold++;
  c.metres += Math.max(0, run.metres);
  c.flips += run.flips;
  c.spins += run.spins;
  c.gaps += run.gaps;
  c.headshots += run.headshots;
  c.barrels += run.barrels;
  c.rings += run.rings;
  c.bestMultiplier = Math.max(c.bestMultiplier, run.bestMultiplier);
  c.bestStreak = Math.max(c.bestStreak, run.streak ?? 0);
  return LIVERY_UNLOCKS.filter((u) => u.test(c) && !before.includes(u.id));
}
