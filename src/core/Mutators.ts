/**
 * Run mutators: rule twists that live in the run, never in the canyon. They must not touch the path, theme or
 * terrain (the worker and the world key know nothing about them). DOM- and three.js-free so node can test it.
 */

import { SeededRandom } from './SeededRandom';

export type MutatorId = 'glass' | 'timeattack' | 'pacifist' | 'lowgrav';

export interface MutatorDef {
  id: MutatorId;
  label: string;
  blurb: string;
  /** Multiplies the final score. */
  scoreMult: number;
}

/** Canonical order: record keys and the stored list always spell a set the same way. */
export const MUTATORS: readonly MutatorDef[] = [
  { id: 'glass', label: 'Glass Cannon', blurb: 'One crash ends the run', scoreMult: 1.5 },
  { id: 'timeattack', label: 'Time Attack', blurb: 'A 45 s clock; clean sections refill it', scoreMult: 1.25 },
  { id: 'pacifist', label: 'Pacifist', blurb: 'No bandits, no shooting', scoreMult: 1.3 },
  { id: 'lowgrav', label: 'Low Gravity', blurb: 'Floaty jumps and long air', scoreMult: 1 },
];

export const MUTATORS_KEY = 'canyonride_mutators_v1';
export const TIME_ATTACK_SECONDS = 45;
/** Extra seconds for entering a new section, so a rider who never rides one cleanly can still finish. */
export const TIME_ATTACK_SECTION_BONUS = 10;
export const LOW_GRAVITY_SCALE = 0.6;

const BY_ID = new Map<string, MutatorDef>(MUTATORS.map((m) => [m.id, m]));

export function mutatorDef(id: MutatorId): MutatorDef {
  return BY_ID.get(id)!;
}

/** Today's twist: a pure function of the daily seed string, so everyone gets the same one. */
export function dailyMutator(seed: string): MutatorId {
  return MUTATORS[new SeededRandom(`${seed}-mutator-v1`).int(0, MUTATORS.length - 1)].id;
}

/** "glass,pacifist" (URL) or a JSON array (storage) to a de-duplicated list in canonical order. */
export function parseMutators(raw: string | null | undefined): MutatorId[] {
  if (!raw) return [];
  let parts: unknown[];
  const text = raw.trim();
  if (text.startsWith('[')) {
    try {
      const json = JSON.parse(text) as unknown;
      parts = Array.isArray(json) ? json : [];
    } catch {
      return [];
    }
  } else {
    parts = text.split(/[,+\s]+/);
  }
  const wanted = new Set(parts.filter((p): p is string => typeof p === 'string').map((p) => p.toLowerCase()));
  return MUTATORS.filter((m) => wanted.has(m.id)).map((m) => m.id);
}

/** Appended to the record key. Empty for no mutators, so every existing record keeps its key. */
export function mutatorSuffix(ids: readonly MutatorId[]): string {
  const set = new Set(ids);
  const list = MUTATORS.filter((m) => set.has(m.id));
  return list.length ? `|${list.map((m) => m.id).join('+')}` : '';
}

export function scoreMultiplier(ids: readonly MutatorId[]): number {
  let mult = 1;
  for (const id of ids) mult *= mutatorDef(id).scoreMult;
  return mult;
}

export function mutatorSummary(ids: readonly MutatorId[]): string {
  return ids.map((id) => mutatorDef(id).label.toUpperCase()).join(' + ');
}
