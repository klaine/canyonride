export type AoQuality = 'high' | 'med' | 'off';
export type ShadowQuality = 'high' | 'med' | 'low';
export type GraphicsPreset = 'ultra' | 'balanced' | 'fast';

export interface GraphicsSettings {
  dynamicRes: boolean;
  gtao: AoQuality;
  ssgi: boolean;
  liveClouds: boolean;
  volumetricFog: boolean;
  reflections: boolean;
  shadows: ShadowQuality;
  taa: boolean;
}

export type GraphicsVisualSettings = Omit<GraphicsSettings, 'dynamicRes'>;

export const GRAPHICS_STORAGE_KEY = 'canyonride_graphics_v2';

export const DEFAULT_GRAPHICS_SETTINGS: GraphicsSettings = {
  dynamicRes: true,
  gtao: 'high',
  ssgi: true,
  liveClouds: true,
  volumetricFog: true,
  reflections: true,
  shadows: 'high',
  taa: true,
};

export const GRAPHICS_PRESETS: Record<GraphicsPreset, GraphicsVisualSettings> = {
  ultra: {
    gtao: 'high',
    ssgi: true,
    liveClouds: true,
    volumetricFog: true,
    reflections: true,
    shadows: 'high',
    taa: true,
  },
  balanced: {
    gtao: 'med',
    ssgi: false,
    liveClouds: false,
    volumetricFog: true,
    reflections: false,
    shadows: 'med',
    taa: true,
  },
  fast: {
    gtao: 'off',
    ssgi: false,
    liveClouds: false,
    volumetricFog: false,
    reflections: false,
    shadows: 'low',
    taa: false,
  },
};

export function matchGraphicsPreset(settings: GraphicsSettings): GraphicsPreset | null {
  for (const name of ['ultra', 'balanced', 'fast'] as const) {
    const p = GRAPHICS_PRESETS[name];
    if (
      settings.gtao === p.gtao &&
      settings.ssgi === p.ssgi &&
      settings.liveClouds === p.liveClouds &&
      settings.volumetricFog === p.volumetricFog &&
      settings.reflections === p.reflections &&
      settings.shadows === p.shadows &&
      settings.taa === p.taa
    ) {
      return name;
    }
  }
  return null;
}

export function parseAoQuality(val: unknown, fallback: AoQuality): AoQuality {
  return val === 'high' || val === 'med' || val === 'off' ? val : fallback;
}

export function parseShadowQuality(val: unknown, fallback: ShadowQuality): ShadowQuality {
  return val === 'high' || val === 'med' || val === 'low' ? val : fallback;
}

export function parseGraphicsSettings(raw: unknown): GraphicsSettings {
  const rec = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    dynamicRes: typeof rec.dynamicRes === 'boolean' ? rec.dynamicRes : DEFAULT_GRAPHICS_SETTINGS.dynamicRes,
    gtao: parseAoQuality(rec.gtao, DEFAULT_GRAPHICS_SETTINGS.gtao),
    ssgi: typeof rec.ssgi === 'boolean' ? rec.ssgi : DEFAULT_GRAPHICS_SETTINGS.ssgi,
    liveClouds: typeof rec.liveClouds === 'boolean' ? rec.liveClouds : DEFAULT_GRAPHICS_SETTINGS.liveClouds,
    volumetricFog:
      typeof rec.volumetricFog === 'boolean' ? rec.volumetricFog : DEFAULT_GRAPHICS_SETTINGS.volumetricFog,
    reflections: typeof rec.reflections === 'boolean' ? rec.reflections : DEFAULT_GRAPHICS_SETTINGS.reflections,
    shadows: parseShadowQuality(rec.shadows, DEFAULT_GRAPHICS_SETTINGS.shadows),
    taa: typeof rec.taa === 'boolean' ? rec.taa : DEFAULT_GRAPHICS_SETTINGS.taa,
  };
}
