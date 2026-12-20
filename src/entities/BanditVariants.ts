import { hashSeed } from '../core/SeededRandom';

/** DOM- and three.js-free so the pick can be unit tested; it never touches the encounter rng. */
export type BanditVariant = 'rifle' | 'sniper' | 'shotgun' | 'lobber';

export interface BanditVariantConfig {
  range: number;
  /** Seconds of telegraph before the shot; the sightline turns red at `redAfter`. */
  telegraph: number;
  redAfter: number;
  cooldown: number;
  damage: number;
  pellets: number;
  projSpeed: number;
  /** Index into the shared coat palette so the archetype reads at a glance. */
  coat: number;
  /** Scatter of the aim point (m); the sniper is steady, the shotgun sprays. */
  jitterX: number;
  jitterY: number;
  /** Lobbers throw a stick of dynamite instead of firing: seconds from the throw until it goes off (0 for guns). */
  fuse: number;
}

export const BANDIT_VARIANTS: Record<BanditVariant, BanditVariantConfig> = {
  rifle: { range: 78, telegraph: 0.92, redAfter: 0.72, cooldown: 1.65, damage: 14, pellets: 1, projSpeed: 54, coat: -1, jitterX: 1.4, jitterY: 0.6, fuse: 0 },
  sniper: { range: 100, telegraph: 1.4, redAfter: 0, cooldown: 2.4, damage: 22, pellets: 1, projSpeed: 90, coat: 1, jitterX: 0.5, jitterY: 0.3, fuse: 0 },
  shotgun: { range: 28, telegraph: 0.55, redAfter: 0.4, cooldown: 1.9, damage: 6, pellets: 3, projSpeed: 48, coat: 0, jitterX: 2.6, jitterY: 1.1, fuse: 0 },
  // `damage` is the blast at its centre; `jitterX` scatters where the stick lands (m)
  lobber: { range: 52, telegraph: 1.1, redAfter: 0.8, cooldown: 2.9, damage: 16, pellets: 1, projSpeed: 0, coat: 2, jitterX: 1.6, jitterY: 0, fuse: 1.5 },
};

const DRY_OPEN = new Set(['kaibab', 'vermilion', 'painted', 'bryce']);
const TIGHT = new Set(['black_gorge', 'marble', 'alpine_gorge', 'himalaya']);
/** Deep canyon floors where a stick can be lobbed down onto the trail. */
const DEEP_FLOOR = new Set(['marble', 'black_gorge', 'vermilion']);

/** Relative weights of [rifle, sniper, shotgun, lobber] for a biome and weather. */
export function banditWeights(biomeId: string, weatherId: string): [number, number, number, number] {
  let sniper = DRY_OPEN.has(biomeId) ? 0.3 : 0.1;
  let shotgun = TIGHT.has(biomeId) ? 0.35 : 0.12;
  if (weatherId === 'dust_storm' || weatherId === 'monsoon' || weatherId === 'snowfall') sniper *= 0.3;
  if (weatherId === 'clear' && DRY_OPEN.has(biomeId)) sniper *= 1.3;
  // A downpour drowns fuses
  const lobber = (DEEP_FLOOR.has(biomeId) ? 0.3 : 0.12) * (weatherId === 'monsoon' ? 0.4 : 1);
  return [1, sniper, shotgun, lobber];
}

/** 0..1 hash of a string. FNV barely moves the high bits when only the last character changes, so finish with an avalanche mix. */
export function mixedHash(key: string): number {
  let h = hashSeed(key);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967296;
}

export function pickBanditVariant(seed: string, index: number, biomeId: string, weatherId: string): BanditVariant {
  const w = banditWeights(biomeId, weatherId);
  const total = w[0] + w[1] + w[2] + w[3];
  // Index 0 stays a plain rifleman so the first outpost teaches the basic telegraph.
  if (index === 0) return 'rifle';
  let r = mixedHash(`${seed}-bandit-kind-${index}`) * total;
  if ((r -= w[0]) < 0) return 'rifle';
  if ((r -= w[1]) < 0) return 'sniper';
  if ((r -= w[2]) < 0) return 'shotgun';
  return 'lobber';
}
