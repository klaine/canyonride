import { hasOwnRoute } from '../world/CanyonTheme';
import type { CanyonCustomOptions, CircuitArchetype, CircuitMode, LinearArchetype, Route } from '../world/CanyonTheme';

export interface WorldKeyOptions {
  route: Route;
  linearArchetype: LinearArchetype | 'auto';
  circuitArchetype: CircuitArchetype | 'auto';
  circuitMode: CircuitMode;
  forgivingGaps: boolean;
  customOptions: CanyonCustomOptions;
}

/**
 * Names the world a (seed, options) pair builds: the loaded world is reused, and records and ghosts are
 * filed, under it. It must change whenever anything the theme, path or terrain reads changes
 * (`tests/world-key.test.ts` checks this against CanyonPath).
 */
export function worldKey(cleanSeed: string, o: WorldKeyOptions): string {
  const gaps = o.forgivingGaps ? 'forgiving' : 'strict';
  const linearTag = `|${o.linearArchetype}|${gaps}`;
  // Glider keys stay bare for the defaults so existing glider records keep their key
  const gliderTag = `|glider${o.linearArchetype !== 'auto' ? `|${o.linearArchetype}` : ''}${o.forgivingGaps ? '|forgiving' : ''}`;
  const way =
    o.route === 'climb'
      ? `|climb${linearTag}`
      : o.route === 'glider'
        ? gliderTag
        : o.route === 'circuit'
          ? `|circuit${o.circuitMode === 'hotlap' ? '|hotlap' : ''}|${o.circuitArchetype}|${gaps}`
          : linearTag;
  const c = o.customOptions;
  // Biomes a seed doesn't draw itself once shared its route; times and ghosts from then don't fit the one they have now
  const biome = c.biome ?? 'auto';
  const ownRoute = biome !== 'auto' && hasOwnRoute(cleanSeed, biome) ? '|route2' : '';
  return `${cleanSeed}${way}|${biome}|${c.timeOfDay ?? 'auto'}|${c.weather ?? 'auto'}${ownRoute}`;
}
