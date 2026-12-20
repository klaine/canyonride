import type { Medal } from './Goals';

const RECORDS_KEY = 'canyonride_records_v1';
const GHOST_PREFIX = 'canyonride_ghost_v1:';
const DAILY_KEY = 'canyonride_daily_v1';
/** Oldest entries are dropped beyond these, to stay well inside the browser's storage limit. */
const MAX_RECORDS = 60;
const MAX_GHOSTS = 8;

export interface RunRecord {
  bestTime: number | null;
  bestLap?: number | null;
  bestScore: number;
  medal: Medal;
  /** When this canyon was last finished or improved (ms since epoch). */
  updated: number;
}

export interface DailyProgress {
  /** Last day finished (YYYY-MM-DD) and how many days in a row that makes. */
  lastDay: string;
  streak: number;
  /** Longest streak ever; saves from before it existed start from their current streak. */
  bestStreak: number;
  /** Daily canyons finished under that day's mutator. */
  mutatorsCleared: number;
}

const MEDAL_ORDER: readonly Medal[] = ['none', 'bronze', 'silver', 'gold'];

/** Storage can be full, blocked or absent; records are a bonus, so every failure is silent. */
function read<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: string): boolean {
  try {
    window.localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function allRecords(): Record<string, RunRecord> {
  return read<Record<string, RunRecord>>(RECORDS_KEY, {});
}

export function getRecord(key: string): RunRecord | null {
  return allRecords()[key] ?? null;
}

export interface RecordUpdate {
  record: RunRecord;
  newBestTime: boolean;
  newBestLap: boolean;
  newBestScore: boolean;
}

/** Folds a finished run into the canyon's record. `time` is null when the rider didn't make it. */
export function saveRun(
  key: string,
  run: { time: number | null; bestLap?: number | null; score: number; medal: Medal },
  now: number
): RecordUpdate {
  const records = allRecords();
  const before = records[key] ?? null;
  const newBestTime = run.time !== null && (before?.bestTime == null || run.time < before.bestTime);
  const newBestLap =
    run.bestLap != null && (before?.bestLap == null || run.bestLap < before.bestLap);
  const newBestScore = run.score > (before?.bestScore ?? 0);
  const oldMedal = before?.medal ?? 'none';
  const record: RunRecord = {
    bestTime: newBestTime ? run.time : (before?.bestTime ?? null),
    bestLap: newBestLap ? (run.bestLap ?? null) : (before?.bestLap ?? null),
    bestScore: Math.max(run.score, before?.bestScore ?? 0),
    medal: MEDAL_ORDER.indexOf(run.medal) > MEDAL_ORDER.indexOf(oldMedal) ? run.medal : oldMedal,
    updated: now,
  };
  records[key] = record;
  const newest = Object.entries(records).sort(([, a], [, b]) => b.updated - a.updated);
  write(RECORDS_KEY, JSON.stringify(Object.fromEntries(newest.slice(0, MAX_RECORDS))));
  return { record, newBestTime, newBestLap, newBestScore };
}

export function loadGhost(key: string): string | null {
  try {
    return window.localStorage.getItem(GHOST_PREFIX + key);
  } catch {
    return null;
  }
}

export function saveGhost(key: string, data: string): void {
  try {
    const records = allRecords();
    const age = (k: string) => records[k.slice(GHOST_PREFIX.length)]?.updated ?? 0;
    const others = Object.keys(window.localStorage)
      .filter((k) => k.startsWith(GHOST_PREFIX) && k !== GHOST_PREFIX + key)
      .sort((a, b) => age(b) - age(a));
    for (const k of others.slice(MAX_GHOSTS - 1)) window.localStorage.removeItem(k);
    // Full anyway? Give up the rest of the ghosts for the new one.
    if (!write(GHOST_PREFIX + key, data)) {
      for (const k of others) window.localStorage.removeItem(k);
      write(GHOST_PREFIX + key, data);
    }
  } catch {
    // no storage, no ghosts
  }
}

/** Everyone gets the same canyon on the same UTC day. */
export function dayString(now: Date): string {
  return now.toISOString().slice(0, 10);
}

export function dailySeed(now: Date): string {
  return `DAILY-${dayString(now)}`;
}

const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.floor(v)) : 0);

/** Reads whatever is stored (including saves from before the newer fields) into a complete record. */
export function sanitizeDaily(raw: unknown): DailyProgress {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const streak = count(o.streak);
  return {
    lastDay: typeof o.lastDay === 'string' ? o.lastDay : '',
    streak,
    bestStreak: Math.max(streak, count(o.bestStreak)),
    mutatorsCleared: count(o.mutatorsCleared),
  };
}

/** The saved progress as it stands on `now`: a streak not finished today or yesterday has lapsed. */
export function dailyStatus(saved: DailyProgress, now: Date): DailyProgress & { doneToday: boolean } {
  const today = dayString(now);
  const yesterday = dayString(new Date(now.getTime() - 86_400_000));
  const alive = saved.lastDay === today || saved.lastDay === yesterday;
  return { ...saved, streak: alive ? saved.streak : 0, doneToday: saved.lastDay === today };
}

/** Banks a finished daily canyon. `cleared` is true when it was ridden under the day's mutator. */
export function advanceDaily(saved: DailyProgress, now: Date, cleared: boolean): DailyProgress {
  const status = dailyStatus(saved, now);
  if (status.doneToday) return saved;
  const streak = status.streak + 1;
  return {
    lastDay: dayString(now),
    streak,
    bestStreak: Math.max(saved.bestStreak, streak),
    mutatorsCleared: saved.mutatorsCleared + (cleared ? 1 : 0),
  };
}

export function getDaily(now: Date): DailyProgress & { doneToday: boolean } {
  return dailyStatus(sanitizeDaily(read<unknown>(DAILY_KEY, null)), now);
}

export function finishDaily(now: Date, cleared = false): DailyProgress {
  const saved = sanitizeDaily(read<unknown>(DAILY_KEY, null));
  const progress = advanceDaily(saved, now, cleared);
  if (progress !== saved) write(DAILY_KEY, JSON.stringify(progress));
  return progress;
}
