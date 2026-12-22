import * as THREE from 'three';
import type { CanyonTheme } from './CanyonTheme';
import type { CanyonShaderUniforms } from '../shaders/CanyonRockMaterial';
import { IS_MOBILE_LITE } from '../core/DeviceProfile';
import type { ShadowQuality } from '../core/GraphicsSettings';

export interface SkyEnvironmentRig {
  skyMesh: THREE.Mesh;
  sunLight: THREE.DirectionalLight;
  hemiLight: THREE.HemisphereLight;
  sunDirection: THREE.Vector3;
  baseSunIntensity: number;
  applyTheme: (theme: CanyonTheme, renderer: THREE.WebGLRenderer, scene: THREE.Scene) => void;
  /** Redraws the sky cube, the PMREM environment and the far cascades after a WebGL context restore emptied them. */
  rebakeAfterContextRestore: (renderer: THREE.WebGLRenderer, scene: THREE.Scene) => void;
  setElevationScale: (scale: number) => void;
  setLiveVolumetricClouds: (enabled: boolean) => void;
  /** Off where no TAA pass follows: the live clouds' ray-march dither then holds still instead of shimmering. */
  setTemporalJitter: (enabled: boolean) => void;
  setShadowQuality: (quality: ShadowQuality, uniforms?: CanyonShaderUniforms) => void;
  setLanternPositions: (positions: readonly THREE.Vector3[], theme: CanyonTheme) => void;
  renderFarCascade: (
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    macroOnlyGroup: THREE.Object3D,
    playerPos: THREE.Vector3,
    forwardDir: THREE.Vector3,
    uniforms: CanyonShaderUniforms,
    force?: boolean,
    extraCastersGroup?: THREE.Object3D
  ) => void;
  update: (playerPos: THREE.Vector3, forwardDir: THREE.Vector3, time: number) => void;
  /** Starts a double-pulse lightning flash at `time` (the same clock update() receives). Sky uniform and hemi light only. */
  flash: (strength: number, time: number) => void;
  dispose: () => void;
}

const LANTERN_CORONA_VERT = /* glsl */ `
uniform float uTime;
uniform float uCoronaScale;
attribute float aSeed;
varying float vFlicker;

void main() {
  float flick = 0.84 + 0.16 * sin(uTime * 11.4 + aSeed * 19.3) * cos(uTime * 7.1 + aSeed * 5.7);
  vFlicker = flick;
  vec4 mv = viewMatrix * modelMatrix * vec4(position, 1.0);
  mv.z += 0.18; // Bias slightly forward of the lantern glass center so the soft halo isn't self-occluded
  gl_PointSize = clamp(uCoronaScale * flick * (175.0 / max(2.5, -mv.z)), 0.0, 14.0);
  gl_Position = projectionMatrix * mv;
}
`;

const LANTERN_CORONA_FRAG = /* glsl */ `
uniform float uCoronaOpacity;
varying float vFlicker;

void main() {
  if (uCoronaOpacity <= 0.01) discard;
  vec2 uv = gl_PointCoord * 2.0 - 1.0;
  float r = length(uv);
  if (r > 1.0) discard;
  float core = exp(-r * r * 7.5);
  float halo = pow(max(0.0, 1.0 - r), 2.4) * 0.48;
  vec3 col = mix(vec3(1.0, 0.46, 0.10), vec3(1.0, 0.88, 0.58), core);
  gl_FragColor = vec4(col, (core + halo) * uCoronaOpacity * vFlicker);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const SKY_VERT = /* glsl */ `
varying vec3 vWorldDir;
void main() {
  vWorldDir = position;
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  vec4 clip = projectionMatrix * mvPosition;
  // Pin sky dome to clip depth 1.0 so drawing it LAST skips 65-85% occluded canyon pixels!
  gl_Position = clip.xyww;
}
`;

// Dynamic desert daylight / sunset / dawn / alpine sky parameterized by CanyonTheme:
// zenith -> mid-sky -> cool/warm sunlit horizon haze + dynamic cumulus/cirrus + ground bounce for PMREM IBL.
const SKY_FRAG = /* glsl */ `
uniform vec3 uSunDir;
uniform float uTime;
uniform vec3 uSkyZenith;
uniform vec3 uSkyMid;
uniform vec3 uSkyHorizCool;
uniform vec3 uSkyHorizWarm;
uniform vec3 uSunGlowColor;
uniform vec3 uGroundBounce;
uniform float uCloudCoverage;
uniform vec3 uCloudTint;
uniform float uSunDiscScale;
uniform float uLightning;
varying vec3 vWorldDir;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbmCirrus(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * noise2(p);
    p = p * 2.1 + vec2(9.2, 5.4);
    a *= 0.5;
  }
  return v;
}

void main() {
  vec3 dir = normalize(vWorldDir);
  vec3 sunDir = normalize(uSunDir);

  float elev = clamp(dir.y, -0.35, 1.0);
  float sunDot = max(dot(dir, sunDir), 0.0);

  // Biome-driven sky gradient with directional sunlit horizon glow
  vec3 horizonPale = mix(uSkyHorizCool, uSkyHorizWarm, pow(sunDot, 2.1) * 0.80 + 0.14);
  vec3 skyCol = mix(uSkyMid, uSkyZenith, smoothstep(0.06, 0.62, elev));
  float horizonBand = exp(-max(elev, 0.0) * 4.5);
  skyCol = mix(skyCol, horizonPale, horizonBand * 0.92);

  // High-altitude desert cirrus wisps & fair-weather / storm cumulus modulated by biome & weather
  if (dir.y > 0.03 && uCloudCoverage > 0.05) {
    vec2 uv = dir.xz / (dir.y + 0.22);
    uv += vec2(uTime * 0.0015, uTime * 0.0008);
    float cirrus = fbmCirrus(uv * vec2(0.65, 1.8));
    float wisp = smoothstep(0.64 - uCloudCoverage * 0.14, 0.86 - uCloudCoverage * 0.08, cirrus) * smoothstep(0.03, 0.20, dir.y);
    vec3 wispCol = mix(vec3(0.95, 0.96, 0.98), uSkyHorizWarm, 0.28) * uCloudTint;
    skyCol = mix(skyCol, wispCol, wisp * (0.14 + uCloudCoverage * 0.28));

    vec2 cuv = dir.xz / (dir.y + 0.10) * 1.6 + vec2(uTime * 0.0040, uTime * 0.0018);
    float cum = fbmCirrus(cuv + vec2(3.7, 1.3));
    float cumThresh = mix(0.70, 0.26, clamp(uCloudCoverage, 0.0, 1.0));
    float cumMask = smoothstep(cumThresh, cumThresh + 0.20, cum) * smoothstep(0.02, 0.14, dir.y);
    float cumTop = fbmCirrus(cuv * 1.8 + vec2(0.9, 4.2));
    float sunSide = 0.5 + 0.5 * dot(normalize(vec3(dir.x, 0.0, dir.z) + 1e-4), normalize(vec3(sunDir.x, 0.0, sunDir.z)));
    vec3 cloudShadowCol = mix(uSkyMid * 0.85, vec3(0.58, 0.62, 0.70), 0.55) * uCloudTint;
    vec3 cloudLitCol = mix(vec3(1.0, 0.98, 0.95), uSunGlowColor, 0.35) * uCloudTint;
    vec3 cumCol = mix(cloudShadowCol, cloudLitCol, clamp(cumTop * 0.85 + sunSide * 0.32, 0.0, 1.0));
    skyCol = mix(skyCol, cumCol, cumMask * (0.55 + uCloudCoverage * 0.42));
  }

  // Sun disc + Mie atmospheric glare tinted & modulated by weather visibility
  float mieGlow = (pow(sunDot, 9.0) * 0.26 + pow(sunDot, 64.0) * 0.76) * (0.20 + 0.80 * uSunDiscScale);
  float sunDisc = smoothstep(0.9982, 0.9994, sunDot) * 4.4 * uSunDiscScale;
  skyCol += uSunGlowColor * (mieGlow + sunDisc);

  // Biome-matched canyon ground bounce below horizon (baked into PMREM IBL reflections)
  if (dir.y < 0.0) {
    skyCol = mix(horizonPale * 0.82, uGroundBounce, smoothstep(0.0, -0.28, dir.y));
  }

  skyCol += vec3(0.66, 0.74, 1.0) * uLightning * (0.45 + 0.55 * smoothstep(-0.1, 0.6, dir.y));

  gl_FragColor = vec4(skyCol, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/**
 * Cumulus structure shared by the baked and the live clouds (needs noise3). `billow` folds value noise into round
 * lobes meeting in creases, the cauliflower look: large lobes are part of the shape, so they shade each other,
 * small ones only carve the lit surface. Same number of noise reads as plain fbm.
 */
const CLOUD_BILLOW_GLSL = /* glsl */ `
float billow(float n) {
  return min(1.0, abs(n * 2.0 - 1.0) * 1.7);
}
float cloudShape(vec3 q) {
  // The broadest octave is stretched upright: lobes stack into towers over one flat base,
  // and the finer ones count only where it is thick, or they would float beside it as separate little balls.
  float mass = noise3(q * vec3(1.0, 0.6, 1.0));
  float lobes = noise3(q * 2.3 + 4.1) * 0.29 + billow(noise3(q * 5.6 + 9.2)) * 0.15;
  return mass * 0.56 + lobes * mix(0.35, 1.08, smoothstep(0.34, 0.62, mass));
}
float cloudErode(float d, float h, float n1, float n2) {
  float crease = 1.0 - (billow(n1) * 0.62 + billow(n2) * 0.38);
  // Ragged wisps under the base, firm lobes above it
  float wisp = n1 * 0.6 + n2 * 0.4;
  float bite = mix(wisp, crease, smoothstep(0.06, 0.34, h));
  return clamp((d - bite * 0.62 * (1.0 - d * 0.45)) * 1.4, 0.0, 1.0);
}
`;

/**
 * High-quality sky, rendered ONCE per canyon into a cube map: the same theme gradient as SKY_FRAG plus ray-marched
 * volumetric cumulus lit by the sun, and high cirrus. RGB = sky without the sun, A = how much sun gets through.
 */
const SKY_BAKE_FRAG = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uSkyZenith;
uniform vec3 uSkyMid;
uniform vec3 uSkyHorizCool;
uniform vec3 uSkyHorizWarm;
uniform vec3 uSunGlowColor;
uniform vec3 uGroundBounce;
uniform float uCloudCoverage;
uniform vec3 uCloudTint;
varying vec3 vWorldDir;

const float CLOUD_BASE = 1500.0;
const float CLOUD_TOP = 3000.0;

float hash31(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}
float noise3(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash31(i), hash31(i + vec3(1, 0, 0)), f.x), mix(hash31(i + vec3(0, 1, 0)), hash31(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(hash31(i + vec3(0, 0, 1)), hash31(i + vec3(1, 0, 1)), f.x), mix(hash31(i + vec3(0, 1, 1)), hash31(i + vec3(1, 1, 1)), f.x), f.y),
    f.z
  );
}

${CLOUD_BILLOW_GLSL}
float cloudDensity(vec3 p, bool fine) {
  float h = (p.y - CLOUD_BASE) / (CLOUD_TOP - CLOUD_BASE);
  if (h <= 0.0 || h >= 1.0) return 0.0;
  vec3 q = p * 0.00078 + vec3(3.1, 0.0, 7.7);
  float shape = cloudShape(q);
  // Flat bases, domed tops that get sparser with height
  float profile = smoothstep(0.0, 0.07, h) * (1.0 - smoothstep(0.25, 1.0, h) * 0.85);
  float threshold = mix(0.72, 0.33, clamp(uCloudCoverage, 0.0, 1.0));
  // The trail is in full sun, so leave a break in fair-weather clouds around the sun itself
  float nearSun = smoothstep(0.93, 0.995, dot(normalize(p), normalize(uSunDir)));
  threshold += nearSun * 0.16 * (1.0 - smoothstep(0.7, 0.95, uCloudCoverage));
  float d = smoothstep(threshold, threshold + 0.09, shape * mix(0.72, 1.08, profile));
  d *= smoothstep(0.0, 0.07, h);
  if (fine && d > 0.0) {
    d = cloudErode(d, h, noise3(p * 0.0062), noise3(p * 0.0151 + 2.7));
  }
  return d;
}

float henyey(float c, float g) {
  float g2 = g * g;
  return (1.0 - g2) / pow(1.0 + g2 - 2.0 * g * c, 1.5) * 0.0796;
}

void main() {
  vec3 dir = normalize(vWorldDir);
  vec3 sunDir = normalize(uSunDir);
  float elev = clamp(dir.y, -0.35, 1.0);
  float sunDot = max(dot(dir, sunDir), 0.0);

  vec3 horizonPale = mix(uSkyHorizCool, uSkyHorizWarm, pow(sunDot, 2.1) * 0.80 + 0.14);
  vec3 skyCol = mix(uSkyMid, uSkyZenith, smoothstep(0.06, 0.62, elev));
  skyCol = mix(skyCol, horizonPale, exp(-max(elev, 0.0) * 4.5) * 0.92);
  float sunThrough = 1.0;

  if (dir.y > 0.015) {
    // Cirrus: thin streaks far above, brightest around the sun
    vec2 cuv = dir.xz / (dir.y + 0.18) * vec2(0.9, 2.4);
    vec3 cp = vec3(cuv.x + noise3(vec3(cuv * 0.8, 1.0)) * 1.4, cuv.y, 3.0);
    float cirrus = noise3(cp) * 0.5 + noise3(cp * 2.7) * 0.3 + noise3(cp * 7.1) * 0.2;
    cirrus = smoothstep(0.50, 0.88, cirrus) * smoothstep(0.03, 0.22, dir.y) * (0.16 + 0.34 * uCloudCoverage);
    skyCol = mix(skyCol, mix(uSkyHorizCool, uSunGlowColor, 0.45 + 0.4 * pow(sunDot, 4.0)) * uCloudTint * 1.05, cirrus);
    sunThrough *= 1.0 - cirrus * 0.5;

    if (uCloudCoverage > 0.03) {
      float tNear = CLOUD_BASE / dir.y;
      float tFar = min(CLOUD_TOP / dir.y, tNear + 9000.0);
      const int STEPS = 56;
      float stepLen = (tFar - tNear) / float(STEPS);
      // Interleaved gradient noise (much cleaner than white-noise hash31 in static baked clouds)
      float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
      float t = tNear + stepLen * ign;
      float cosSun = dot(dir, sunDir);
      float phase = mix(henyey(cosSun, 0.72), henyey(cosSun, -0.2), 0.45) * 12.56;
      vec3 sunCol = uSunGlowColor * uCloudTint * mix(1.75, 0.75, smoothstep(0.6, 1.0, uCloudCoverage));
      vec3 skyAmbient = mix(uSkyMid, uSkyHorizCool, 0.55) * uCloudTint;
      vec3 light = vec3(0.0);
      float trans = 1.0;
      for (int i = 0; i < STEPS; i++) {
        vec3 p = dir * t;
        float d = cloudDensity(p, true);
        if (d > 0.01) {
          float toSun = 0.0;
          float ls = 70.0;
          vec3 lp = p;
          for (int j = 0; j < 5; j++) {
            lp += sunDir * ls;
            toSun += cloudDensity(lp, false) * ls;
            ls *= 1.75;
          }
          // Direct beam plus a cheap stand-in for light scattered many times inside the cloud
          float beam = exp(-toSun * 0.0075) * (0.55 + 0.45 * phase) + 0.34 * exp(-toSun * 0.0016);
          float heightIn = clamp((p.y - CLOUD_BASE) / (CLOUD_TOP - CLOUD_BASE), 0.0, 1.0);
          vec3 lit = sunCol * beam * 0.62 + skyAmbient * mix(0.42, 0.88, heightIn);
          float absorb = 1.0 - exp(-d * stepLen * 0.011);
          light += lit * absorb * trans;
          trans *= 1.0 - absorb;
          if (trans < 0.02) break;
        }
        t += stepLen;
      }
      // Distant clouds melt into the horizon haze
      float haze = 1.0 - exp(-tNear / 15000.0);
      float cover = (1.0 - trans) * smoothstep(0.015, 0.07, dir.y);
      light = mix(light / max(1.0 - trans, 1e-3), horizonPale, haze);
      skyCol = mix(skyCol, light, cover);
      sunThrough *= 1.0 - cover;
    }
  }
  if (dir.y < 0.0) {
    skyCol = mix(horizonPale * 0.82, uGroundBounce, smoothstep(0.0, -0.28, dir.y));
  }
  gl_FragColor = vec4(skyCol, sunThrough);
}
`;

/**
 * Live temporally-jittered 3D volumetric cloud sky (desktop):
 * - Drawn LAST with clip depth 1.0 so Early-Z rejects 65-85% occluded canyon pixels
 * - Clouds genuinely drift, billow, and evolve in 3D synced with CloudShadows.ts wind velocity
 * - Temporal golden-ratio blue-noise jitter resolves smoothly through TaaResolvePass!
 */
const SKY_LIVE_VOLUMETRIC_FRAG = /* glsl */ `
uniform vec3 uSunDir;
uniform float uTime;
uniform float uFrameSeed;
uniform vec3 uViewOrigin;
uniform vec3 uSkyZenith;
uniform vec3 uSkyMid;
uniform vec3 uSkyHorizCool;
uniform vec3 uSkyHorizWarm;
uniform vec3 uSunGlowColor;
uniform vec3 uGroundBounce;
uniform float uCloudCoverage;
uniform vec3 uCloudTint;
uniform float uSunDiscScale;
uniform float uLightning;
varying vec3 vWorldDir;

const float CLOUD_BASE = 1500.0;
const float CLOUD_TOP = 3000.0;

float hash31(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}
float noise3(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash31(i), hash31(i + vec3(1, 0, 0)), f.x), mix(hash31(i + vec3(0, 1, 0)), hash31(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(hash31(i + vec3(0, 0, 1)), hash31(i + vec3(1, 0, 1)), f.x), mix(hash31(i + vec3(0, 1, 1)), hash31(i + vec3(1, 1, 1)), f.x), f.y),
    f.z
  );
}

${CLOUD_BILLOW_GLSL}
float liveCloudDensity(vec3 p, vec3 ro, bool fine) {
  float h = (p.y - CLOUD_BASE) / (CLOUD_TOP - CLOUD_BASE);
  if (h <= 0.0 || h >= 1.0) return 0.0;
  // Sync drift with CloudShadows.ts CLOUD_WIND (7.0, 3.2 m/s) + gentle upward convective evolution
  vec3 windP = p + vec3(7.0 * uTime, -0.45 * uTime, 3.2 * uTime);
  vec3 q = windP * 0.00078 + vec3(3.1, 0.0, 7.7);
  float shape = cloudShape(q);
  float profile = smoothstep(0.0, 0.08, h) * (1.0 - smoothstep(0.26, 1.0, h) * 0.85);
  float threshold = mix(0.72, 0.33, clamp(uCloudCoverage, 0.0, 1.0));
  float nearSun = smoothstep(0.93, 0.995, dot(normalize(p - ro), normalize(uSunDir)));
  threshold += nearSun * 0.14 * (1.0 - smoothstep(0.7, 0.95, uCloudCoverage));
  float d = smoothstep(threshold, threshold + 0.09, shape * mix(0.72, 1.08, profile));
  d *= smoothstep(0.0, 0.07, h);
  if (fine && d > 0.0) {
    d = cloudErode(d, h, noise3(windP * 0.0062 + vec3(0.0, uTime * 0.015, 0.0)), noise3(windP * 0.0145 + 2.7));
  }
  return d;
}

float henyey(float c, float g) {
  float g2 = g * g;
  return (1.0 - g2) / pow(max(0.05, 1.0 + g2 - 2.0 * g * c), 1.5) * 0.0796;
}

void main() {
  vec3 dir = normalize(vWorldDir);
  vec3 sunDir = normalize(uSunDir);
  float elev = clamp(dir.y, -0.35, 1.0);
  float sunDot = max(dot(dir, sunDir), 0.0);

  vec3 horizonPale = mix(uSkyHorizCool, uSkyHorizWarm, pow(sunDot, 2.1) * 0.80 + 0.14);
  vec3 skyCol = mix(uSkyMid, uSkyZenith, smoothstep(0.06, 0.62, elev));
  skyCol = mix(skyCol, horizonPale, exp(-max(elev, 0.0) * 4.5) * 0.92);
  float sunThrough = 1.0;

  if (dir.y > 0.015) {
    // High-altitude drifting cirrus streaks
    vec2 cuv = dir.xz / (dir.y + 0.18) * vec2(0.9, 2.4) + vec2(uTime * 0.0022, uTime * 0.0010);
    vec3 cp = vec3(cuv.x + noise3(vec3(cuv * 0.8, 1.0)) * 1.4, cuv.y, 3.0);
    float cirrus = noise3(cp) * 0.5 + noise3(cp * 2.7) * 0.3 + noise3(cp * 7.1) * 0.2;
    cirrus = smoothstep(0.50, 0.88, cirrus) * smoothstep(0.03, 0.22, dir.y) * (0.16 + 0.34 * uCloudCoverage);
    skyCol = mix(skyCol, mix(uSkyHorizCool, uSunGlowColor, 0.45 + 0.4 * pow(sunDot, 4.0)) * uCloudTint * 1.05, cirrus);
    sunThrough *= 1.0 - cirrus * 0.5;

    if (uCloudCoverage > 0.03) {
      // World-anchored clouds: march from the real view position (capped so a high glider still has sky above it).
      vec3 ro = vec3(uViewOrigin.x, min(uViewOrigin.y, CLOUD_BASE - 250.0), uViewOrigin.z);
      float tNear = (CLOUD_BASE - ro.y) / dir.y;
      float tFar = min((CLOUD_TOP - ro.y) / dir.y, tNear + 8600.0);
      const int STEPS = 28;
      float stepLen = (tFar - tNear) / float(STEPS);
      // Spatio-temporal golden-ratio blue-noise jitter resolved cleanly by TAA!
      float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))) + uFrameSeed * 0.61803398875);
      float t = tNear + stepLen * ign;
      float cosSun = dot(dir, sunDir);
      float phase = mix(henyey(cosSun, 0.74), henyey(cosSun, -0.22), 0.42) * 12.56;
      vec3 sunCol = uSunGlowColor * uCloudTint * mix(1.85, 0.78, smoothstep(0.6, 1.0, uCloudCoverage));
      vec3 skyAmbient = mix(uSkyMid, uSkyHorizCool, 0.55) * uCloudTint;
      vec3 light = vec3(0.0);
      float trans = 1.0;

      for (int i = 0; i < STEPS; i++) {
        vec3 p = ro + dir * t;
        float d = liveCloudDensity(p, ro, true);
        if (d > 0.01) {
          float toSun = 0.0;
          float ls = 85.0;
          vec3 lp = p;
          for (int j = 0; j < 4; j++) {
            lp += sunDir * ls;
            toSun += liveCloudDensity(lp, ro, false) * ls;
            ls *= 1.85;
          }
          // Beer-Powder self-shadowing + luminous silver lining around cloud edges
          float beer = exp(-toSun * 0.0072);
          float powder = 0.58 + 0.42 * (1.0 - exp(-toSun * 0.018));
          float beam = beer * powder * (0.55 + 0.52 * phase) + 0.36 * exp(-toSun * 0.0016);
          float heightIn = clamp((p.y - CLOUD_BASE) / (CLOUD_TOP - CLOUD_BASE), 0.0, 1.0);
          vec3 lit = sunCol * beam * 0.66 + skyAmbient * mix(0.42, 0.90, heightIn);
          float absorb = 1.0 - exp(-d * stepLen * 0.0115);
          light += lit * absorb * trans;
          trans *= 1.0 - absorb;
          if (trans < 0.02) break;
        }
        t += stepLen;
      }
      float haze = 1.0 - exp(-tNear / 15000.0);
      float cover = (1.0 - trans) * smoothstep(0.015, 0.07, dir.y);
      light = mix(light / max(1.0 - trans, 1e-3), horizonPale, haze);
      skyCol = mix(skyCol, light, cover);
      sunThrough *= 1.0 - cover;
    }
  }
  if (dir.y < 0.0) {
    skyCol = mix(horizonPale * 0.82, uGroundBounce, smoothstep(0.0, -0.28, dir.y));
  }

  float glow = (pow(sunDot, 9.0) * 0.26 + pow(sunDot, 64.0) * 0.76) * (0.20 + 0.80 * uSunDiscScale);
  float disc = smoothstep(0.9982, 0.9994, sunDot) * 4.4 * uSunDiscScale;
  skyCol += uSunGlowColor * (glow * mix(0.45, 1.0, sunThrough) + disc * sunThrough * sunThrough);

  skyCol += vec3(0.66, 0.74, 1.0) * uLightning * (0.45 + 0.55 * smoothstep(-0.1, 0.6, dir.y));

  gl_FragColor = vec4(skyCol, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/** Shows the baked sky, with the sun disc & glare added live so they stay sharp and hide behind clouds. */
const SKY_CUBE_FRAG = /* glsl */ `
uniform samplerCube uSkyCube;
uniform vec3 uSunDir;
uniform vec3 uSunGlowColor;
uniform float uSunDiscScale;
uniform float uLightning;
varying vec3 vWorldDir;
void main() {
  vec3 dir = normalize(vWorldDir);
  vec4 sky = textureCube(uSkyCube, dir);
  float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
  float glow = (pow(sunDot, 9.0) * 0.26 + pow(sunDot, 64.0) * 0.76) * (0.20 + 0.80 * uSunDiscScale);
  float disc = smoothstep(0.9982, 0.9994, sunDot) * 4.4 * uSunDiscScale;
  gl_FragColor = vec4(sky.rgb + uSunGlowColor * (glow * mix(0.45, 1.0, sky.a) + disc * sky.a * sky.a) + vec3(0.66, 0.74, 1.0) * uLightning * (0.45 + 0.55 * smoothstep(-0.1, 0.6, dir.y)), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/** Pixels per cube face. Live volumetric sky is active on desktop, so the cube only feeds PMREMGenerator. */
const SKY_CUBE_SIZE = 256;

export function createSkyEnvironment(
  scene: THREE.Scene,
  renderer: THREE.WebGLRenderer,
  sunDirection: THREE.Vector3,
  isSoftwareRenderer: boolean
): SkyEnvironmentRig {
  const skyUniforms = {
    uSunDir: { value: sunDirection.clone().normalize() },
    uTime: { value: 0 },
    uFrameSeed: { value: 0 },
    uViewOrigin: { value: new THREE.Vector3() },
    uSkyZenith: { value: new THREE.Color(0.14, 0.32, 0.58) },
    uSkyMid: { value: new THREE.Color(0.39, 0.59, 0.80) },
    uSkyHorizCool: { value: new THREE.Color(0.76, 0.82, 0.88) },
    uSkyHorizWarm: { value: new THREE.Color(0.95, 0.81, 0.65) },
    uSunGlowColor: { value: new THREE.Color(1.0, 0.89, 0.72) },
    uGroundBounce: { value: new THREE.Color(0.55, 0.35, 0.21) },
    uCloudCoverage: { value: 0.56 },
    uCloudTint: { value: new THREE.Color(1.0, 0.98, 0.95) },
    uSunDiscScale: { value: 1.0 },
    uLightning: { value: 0 },
  };

  const skyGeo = new THREE.SphereGeometry(9500, 48, 32);
  const skyMat = new THREE.ShaderMaterial({
    vertexShader: SKY_VERT,
    fragmentShader: SKY_FRAG,
    uniforms: skyUniforms,
    side: THREE.BackSide,
    depthTest: true,
    depthWrite: false,
    depthFunc: THREE.LessEqualDepth,
    fog: false,
  });

  // Desktop bakes the detailed sky; phones & software rendering keep the cheap live one
  const bakesSky = !isSoftwareRenderer && !IS_MOBILE_LITE;
  const skyCube = bakesSky
    ? new THREE.WebGLCubeRenderTarget(SKY_CUBE_SIZE, {
        type: THREE.HalfFloatType,
        generateMipmaps: false,
        minFilter: THREE.LinearFilter,
        depthBuffer: false,
      })
    : null;
  const cubeSkyMat = new THREE.ShaderMaterial({
    vertexShader: SKY_VERT,
    fragmentShader: SKY_CUBE_FRAG,
    uniforms: { ...skyUniforms, uSkyCube: { value: skyCube?.texture ?? null } },
    side: THREE.BackSide,
    depthTest: true,
    depthWrite: false,
    depthFunc: THREE.LessEqualDepth,
    fog: false,
  });
  const liveVolumetricSkyMat = new THREE.ShaderMaterial({
    vertexShader: SKY_VERT,
    fragmentShader: SKY_LIVE_VOLUMETRIC_FRAG,
    uniforms: skyUniforms,
    side: THREE.BackSide,
    depthTest: true,
    depthWrite: false,
    depthFunc: THREE.LessEqualDepth,
    fog: false,
  });
  let bakedSkyKey = '';
  const bakeSkyCube = (targetRenderer: THREE.WebGLRenderer): void => {
    if (!skyCube) return;
    const { uTime: _time, uFrameSeed: _fs, uViewOrigin: _vo, uSunDiscScale: _disc, uLightning: _lit, ...look } = skyUniforms;
    const key = JSON.stringify(Object.values(look).map((u) => u.value));
    if (key === bakedSkyKey) return;
    bakedSkyKey = key;
    const bakeMat = new THREE.ShaderMaterial({
      vertexShader: SKY_VERT,
      fragmentShader: SKY_BAKE_FRAG,
      uniforms: skyUniforms,
      side: THREE.BackSide,
      depthTest: false,
      depthWrite: false,
      blending: THREE.NoBlending,
    });
    const dome = new THREE.Mesh(new THREE.SphereGeometry(100, 48, 32), bakeMat);
    const bakeScene = new THREE.Scene();
    bakeScene.add(dome);
    const shadowAuto = targetRenderer.shadowMap.autoUpdate;
    targetRenderer.shadowMap.autoUpdate = false;
    new THREE.CubeCamera(1, 200, skyCube).update(targetRenderer, bakeScene);
    targetRenderer.shadowMap.autoUpdate = shadowAuto;
    dome.geometry.dispose();
    bakeMat.dispose();
  };

  const skyMesh = new THREE.Mesh(skyGeo, bakesSky ? liveVolumetricSkyMat : skyMat);
  skyMesh.frustumCulled = false;
  // Draw sky AFTER opaque canyon geometry so early-Z rejects 65-85% occluded sky pixels!
  skyMesh.renderOrder = 1000;
  scene.add(skyMesh);

  let envRT: THREE.WebGLRenderTarget | null = null;
  let bakedPmremKey = '';
  const bakePMREM = (targetRenderer: THREE.WebGLRenderer, targetScene: THREE.Scene) => {
    const key = bakedSkyKey || JSON.stringify([skyUniforms.uSkyZenith.value, skyUniforms.uSkyHorizWarm.value, skyUniforms.uCloudCoverage.value]);
    if (envRT && key === bakedPmremKey) return;
    bakedPmremKey = key;
    const pmrem = new THREE.PMREMGenerator(targetRenderer);
    pmrem.compileEquirectangularShader();
    // Suppress the direct HDR sun disc inside IBL so scene.environment provides natural sky + canyon bounce
    // without double-stacking an HDR sun hotspot on top of the DirectionalLight specular!
    const prevSunDisc = skyUniforms.uSunDiscScale.value;
    skyUniforms.uSunDiscScale.value = 0.0;
    const skyBakeScene = new THREE.Scene();
    const bakeSky = new THREE.Mesh(new THREE.SphereGeometry(100, 32, 20), bakesSky ? cubeSkyMat : skyMat);
    skyBakeScene.add(bakeSky);
    const nextRT = pmrem.fromScene(skyBakeScene, 0.025);
    skyUniforms.uSunDiscScale.value = prevSunDisc;
    if (envRT) envRT.dispose();
    envRT = nextRT;
    targetScene.environment = envRT.texture;
    bakeSky.geometry.dispose();
    pmrem.dispose();
  };
  // Initial sky/PMREM bake is deferred until applyTheme() runs immediately after createSkyEnvironment()!
  void renderer;

  const sunLight = new THREE.DirectionalLight(0xffe7c6, 4.1);
  sunLight.castShadow = true;
  const maxGpuTex = renderer.capabilities?.maxTextureSize ?? 2048;
  const shadowSize = isSoftwareRenderer
    ? 512
    : IS_MOBILE_LITE
      ? 1024
      : Math.min(4096, maxGpuTex);
  sunLight.shadow.mapSize.set(shadowSize, shadowSize);
  sunLight.shadow.camera.near = 60;
  sunLight.shadow.camera.far = 2600;
  const sCam = isSoftwareRenderer || IS_MOBILE_LITE ? 48 : 44;
  sunLight.shadow.camera.left = -sCam;
  sunLight.shadow.camera.right = sCam;
  sunLight.shadow.camera.top = sCam;
  sunLight.shadow.camera.bottom = -sCam;
  sunLight.shadow.bias = isSoftwareRenderer ? -0.00045 : IS_MOBILE_LITE ? -0.00028 : -0.00014;
  sunLight.shadow.normalBias = isSoftwareRenderer ? 0.24 : IS_MOBILE_LITE ? 0.11 : 0.058;
  scene.add(sunLight);
  scene.add(sunLight.target);

  const hemiLight = new THREE.HemisphereLight(0x7caae6, 0xb0663b, 0.36);
  scene.add(hemiLight);

  // --- CASCADES 1 & 2: FULL-TERRAIN + PROPS 4096x2048 2-CASCADE SHADOW ATLAS ---
  // Left half [0..0.5]:  Mid cascade (+-165m, 2048x2048) — crisp cliffs, trees, bridges & formations 36..162m
  // Right half [0.5..1]: Far cascade (+-520m, 2048x2048) — canyon ridges, overhangs, monoliths & arches 142..515m
  // Alternates 1 cascade per frame so GPU cost stays bounded while delivering true 520m real-time canyon shadows!
  const midCascadeHalf = 165;
  const far2CascadeHalf = 520;
  const cascadeTileRes = Math.min(2048, maxGpuTex >= 4096 ? 2048 : 1024);
  const atlasW = cascadeTileRes * 2;
  const atlasH = cascadeTileRes;
  let farShadowTarget: THREE.WebGLRenderTarget | null = null;

  const midShadowCam = new THREE.OrthographicCamera(
    -midCascadeHalf,
    midCascadeHalf,
    midCascadeHalf,
    -midCascadeHalf,
    40,
    1400
  );
  const far2ShadowCam = new THREE.OrthographicCamera(
    -far2CascadeHalf,
    far2CascadeHalf,
    far2CascadeHalf,
    -far2CascadeHalf,
    60,
    2200
  );
  const MID_ATLAS_BIAS = new THREE.Matrix4().set(
    0.25, 0.0, 0.0, 0.25,
    0.0, 0.5, 0.0, 0.5,
    0.0, 0.0, 0.5, 0.5,
    0.0, 0.0, 0.0, 1.0
  );
  const FAR2_ATLAS_BIAS = new THREE.Matrix4().set(
    0.25, 0.0, 0.0, 0.75,
    0.0, 0.5, 0.0, 0.5,
    0.0, 0.0, 0.5, 0.5,
    0.0, 0.0, 0.0, 1.0
  );
  const farDepthMat = new THREE.MeshBasicMaterial({ colorWrite: false });
  const farFocus = new THREE.Vector3();
  const farSunOffset = new THREE.Vector3();
  const farProjView = new THREE.Matrix4();
  const savedViewport = new THREE.Vector4();
  const savedScissor = new THREE.Vector4();
  const hiddenTopChildren: THREE.Object3D[] = [];
  let farCascadeFrame = 0;
  let farCascadesEnabled = true;
  let forceNextCascade = false;

  if (!isSoftwareRenderer && !IS_MOBILE_LITE) {
    const depthTex = new THREE.DepthTexture(atlasW, atlasH);
    depthTex.type = THREE.UnsignedIntType;
    depthTex.minFilter = THREE.NearestFilter;
    depthTex.magFilter = THREE.NearestFilter;
    farShadowTarget = new THREE.WebGLRenderTarget(atlasW, atlasH, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: true,
      stencilBuffer: false,
      depthTexture: depthTex,
    });
  }

  // --- PERSISTENT POOLED WARM (2200 K) CAMP / BRIDGE / SIGN LANTERN ACCENT LIGHTS ---
  // Omitted on mobile so NUM_POINT_LIGHTS === 0 across every material shader (corona glow sprites remain active!)
  const lanternLights: THREE.PointLight[] = [];
  const lanternLightPoolCount = IS_MOBILE_LITE ? 0 : 2;
  for (let i = 0; i < lanternLightPoolCount; i++) {
    const pl = new THREE.PointLight(0xff9436, 0, 26, 1.65);
    pl.position.set(0, -9999, 0);
    scene.add(pl);
    lanternLights.push(pl);
  }
  let registeredLanterns: THREE.Vector3[] = [];
  let lanternBaseIntensity = 0;

  const coronaGeo = new THREE.BufferGeometry();
  const coronaMat = new THREE.ShaderMaterial({
    vertexShader: LANTERN_CORONA_VERT,
    fragmentShader: LANTERN_CORONA_FRAG,
    uniforms: {
      uTime: skyUniforms.uTime,
      uCoronaScale: { value: 2.2 },
      uCoronaOpacity: { value: 0.0 },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const coronaPoints = new THREE.Points(coronaGeo, coronaMat);
  coronaPoints.frustumCulled = false;
  coronaPoints.renderOrder = 7;
  coronaPoints.visible = false;
  scene.add(coronaPoints);

  const sunOffset = new THREE.Vector3();
  const shadowFocus = new THREE.Vector3();
  const lightZ = new THREE.Vector3();
  const lightX = new THREE.Vector3();
  const lightY = new THREE.Vector3();
  const upRef = new THREE.Vector3(0, 1, 0);

  let elevationScale = 1.0;

  const updateLightBasis = (dir: THREE.Vector3) => {
    lightZ.copy(dir).normalize();
    // 1450m * elevationScale sunward offset keeps the near shadow camera above tall rims even at the river floor
    const sunDist = 1450 * elevationScale;
    sunOffset.copy(lightZ).multiplyScalar(sunDist);
    sunLight.shadow.camera.far = Math.round(sunDist + 1150);
    sunLight.shadow.camera.updateProjectionMatrix();
    if (Math.abs(lightZ.y) > 0.98) {
      lightX.set(1, 0, 0);
    } else {
      lightX.crossVectors(upRef, lightZ).normalize();
    }
    lightY.crossVectors(lightZ, lightX).normalize();
  };
  updateLightBasis(sunDirection);

  let hemiBase = hemiLight.intensity;
  let flashStrength = 0;
  let temporalJitter = true;
  let flashStart = 0;
  const flashPulse = (x: number): number => (x < 0 || x > 0.3 ? 0 : Math.exp(-x * 14));

  const rig: SkyEnvironmentRig = {
    skyMesh,
    sunLight,
    hemiLight,
    sunDirection: sunDirection.clone().normalize(),
    baseSunIntensity: 4.1,
    applyTheme(theme: CanyonTheme, targetRenderer: THREE.WebGLRenderer, targetScene: THREE.Scene) {
      rig.sunDirection.copy(theme.sunDir).normalize();
      rig.baseSunIntensity = theme.sunLightIntensity;
      skyUniforms.uSunDir.value.copy(rig.sunDirection);
      skyUniforms.uSkyZenith.value.copy(theme.skyZenith);
      skyUniforms.uSkyMid.value.copy(theme.skyMid);
      skyUniforms.uSkyHorizCool.value.copy(theme.skyHorizCool);
      skyUniforms.uSkyHorizWarm.value.copy(theme.skyHorizWarm);
      skyUniforms.uSunGlowColor.value.copy(theme.sunGlowColor);
      skyUniforms.uGroundBounce.value.copy(theme.groundBounceColor);
      skyUniforms.uCloudCoverage.value = theme.cloudCoverage;
      skyUniforms.uCloudTint.value.copy(theme.cloudTint);
      skyUniforms.uSunDiscScale.value = theme.sunDiscScale;

      sunLight.color.copy(theme.sunLightColor);
      sunLight.intensity = theme.sunLightIntensity;
      hemiLight.color.copy(theme.hemiSkyColor);
      hemiLight.groundColor.copy(theme.hemiGroundColor);
      hemiLight.intensity = theme.hemiIntensity;
      hemiBase = theme.hemiIntensity;
      flashStrength = 0;
      skyUniforms.uLightning.value = 0;

      updateLightBasis(rig.sunDirection);
      bakeSkyCube(targetRenderer);
      bakePMREM(targetRenderer, targetScene);
    },
    rebakeAfterContextRestore(targetRenderer: THREE.WebGLRenderer, targetScene: THREE.Scene) {
      // The cached keys still match, but the render targets they describe were lost with the old context
      bakedSkyKey = '';
      bakedPmremKey = '';
      envRT = null;
      bakeSkyCube(targetRenderer);
      bakePMREM(targetRenderer, targetScene);
      forceNextCascade = true;
    },
    setElevationScale(scale: number) {
      elevationScale = Math.max(1.0, Math.min(2.2, scale));
      updateLightBasis(rig.sunDirection);
    },
    setLiveVolumetricClouds(enabled: boolean) {
      if (!bakesSky) return;
      skyMesh.material = enabled ? liveVolumetricSkyMat : cubeSkyMat;
    },
    setTemporalJitter(enabled: boolean) {
      temporalJitter = enabled;
      if (!enabled) skyUniforms.uFrameSeed.value = 0;
    },
    setShadowQuality(quality: ShadowQuality, uniforms?: CanyonShaderUniforms) {
      if (isSoftwareRenderer || IS_MOBILE_LITE) return;
      const nextFarEnabled = quality !== 'low';
      if (nextFarEnabled && !farCascadesEnabled) {
        forceNextCascade = true;
      }
      farCascadesEnabled = nextFarEnabled;
      if (!farCascadesEnabled && uniforms?.uHasFarShadow) {
        uniforms.uHasFarShadow.value = 0;
      }
      const targetSize =
        quality === 'high'
          ? Math.min(4096, maxGpuTex)
          : quality === 'med'
            ? Math.min(2048, maxGpuTex)
            : Math.min(1024, maxGpuTex);
      if (sunLight.shadow.mapSize.x !== targetSize || sunLight.shadow.mapSize.y !== targetSize) {
        sunLight.shadow.mapSize.set(targetSize, targetSize);
        sunLight.shadow.map?.dispose();
        sunLight.shadow.map = null;
      }
      sunLight.shadow.bias =
        quality === 'high' ? -0.00014 : quality === 'med' ? -0.0002 : -0.00028;
      sunLight.shadow.normalBias =
        quality === 'high' ? 0.058 : quality === 'med' ? 0.08 : 0.11;
    },
    setLanternPositions(positions: readonly THREE.Vector3[], theme: CanyonTheme) {
      registeredLanterns = positions.map((p) => p.clone());
      const isWarmNightfall =
        theme.timeOfDayId === 'dawn' ||
        theme.timeOfDayId === 'sunset' ||
        theme.rainIntensity > 0.15;
      const isGolden = theme.timeOfDayId === 'golden';
      // Always keep a warm minimum intensity so interior tunnel lamps, cave crystals & campfires illuminate shadows at any hour!
      lanternBaseIntensity = isWarmNightfall ? 7.8 : isGolden ? 3.8 : 2.6;

      if (registeredLanterns.length > 0 && lanternBaseIntensity > 0.1) {
        const posArr = new Float32Array(registeredLanterns.length * 3);
        const seedArr = new Float32Array(registeredLanterns.length);
        for (let i = 0; i < registeredLanterns.length; i++) {
          const p = registeredLanterns[i];
          posArr[i * 3] = p.x;
          posArr[i * 3 + 1] = p.y;
          posArr[i * 3 + 2] = p.z;
          seedArr[i] = ((i * 0.6180339) % 1);
        }
        coronaGeo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
        coronaGeo.setAttribute('aSeed', new THREE.BufferAttribute(seedArr, 1));
        coronaMat.uniforms.uCoronaOpacity.value = isWarmNightfall ? 0.52 : isGolden ? 0.24 : 0.14;
        coronaMat.uniforms.uCoronaScale.value = isWarmNightfall ? 0.85 : 0.52;
        coronaPoints.visible = true;
      } else {
        coronaPoints.visible = false;
        for (const pl of lanternLights) pl.intensity = 0;
      }
    },
    renderFarCascade(
      targetRenderer: THREE.WebGLRenderer,
      targetScene: THREE.Scene,
      macroOnlyGroup: THREE.Object3D,
      playerPos: THREE.Vector3,
      _forwardDir: THREE.Vector3,
      uniforms: CanyonShaderUniforms,
      force = false,
      extraCastersGroup?: THREE.Object3D
    ) {
      if (!farCascadesEnabled || !farShadowTarget || !farShadowTarget.depthTexture || isSoftwareRenderer) {
        if (uniforms.uHasFarShadow) uniforms.uHasFarShadow.value = 0;
        return;
      }
      const doForce = force || forceNextCascade;
      forceNextCascade = false;
      farCascadeFrame = (farCascadeFrame + 1) & 3;
      const updateMid = doForce || (farCascadeFrame & 1) === 0;
      const updateFar2 = doForce || farCascadeFrame === 1;
      if (!updateMid && !updateFar2) return;

      if (uniforms.uFarShadowMap) {
        uniforms.uFarShadowMap.value = farShadowTarget.depthTexture;
      }
      if (uniforms.uHasFarShadow) {
        uniforms.uHasFarShadow.value = 1;
      }

      // Render terrain, bridges, arches, monoliths, rock formations & solid tree trunks into the 2-cascade atlas;
      // skip sky, river, horizon mesas, alpha-cutout leaf cards, tiny pebbles & transparent VFX.
      hiddenTopChildren.length = 0;
      for (let i = 0; i < targetScene.children.length; i++) {
        const ch = targetScene.children[i];
        if (
          ch !== macroOnlyGroup &&
          ch !== extraCastersGroup &&
          ch.visible &&
          !(ch as THREE.Light).isLight
        ) {
          ch.visible = false;
          hiddenTopChildren.push(ch);
        }
      }
      const hideSkipped = (node: THREE.Object3D) => {
        for (let i = 0; i < node.children.length; i++) {
          const ch = node.children[i];
          if (!ch.visible) continue;
          if (
            ch.userData?.skipFarCascade === true ||
            ch instanceof THREE.Sprite ||
            ch instanceof THREE.Points
          ) {
            ch.visible = false;
            hiddenTopChildren.push(ch);
          } else if (ch.children.length > 0) {
            hideSkipped(ch);
          }
        }
      };
      hideSkipped(macroOnlyGroup);
      if (extraCastersGroup) hideSkipped(extraCastersGroup);

      const prevTarget = targetRenderer.getRenderTarget();
      const prevOverride = targetScene.overrideMaterial;
      const prevShadowAuto = targetRenderer.shadowMap.autoUpdate;
      const prevScissorTest = targetRenderer.getScissorTest();
      targetRenderer.getViewport(savedViewport);
      targetRenderer.getScissor(savedScissor);
      targetRenderer.shadowMap.autoUpdate = false;
      targetScene.overrideMaterial = farDepthMat;
      targetRenderer.setRenderTarget(farShadowTarget);
      targetRenderer.setScissorTest(true);

      const renderTile = (
        cam: THREE.OrthographicCamera,
        halfExtent: number,
        sunDist: number,
        vpX: number,
        biasMat: THREE.Matrix4,
        outMatrix?: { value: THREE.Matrix4 }
      ) => {
        farFocus.copy(playerPos);
        const texel = (2 * halfExtent) / cascadeTileRes;
        const fx = farFocus.dot(lightX);
        const fy = farFocus.dot(lightY);
        const fz = farFocus.dot(lightZ);
        farFocus
          .addScaledVector(lightX, Math.round(fx / texel) * texel - fx)
          .addScaledVector(lightY, Math.round(fy / texel) * texel - fy)
          .addScaledVector(lightZ, Math.round(fz / texel) * texel - fz);

        farSunOffset.copy(lightZ).multiplyScalar(sunDist);
        cam.up.copy(lightY);
        cam.position.copy(farFocus).add(farSunOffset);
        cam.lookAt(farFocus);
        cam.updateMatrixWorld(true);

        farProjView.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
        if (outMatrix) {
          outMatrix.value.multiplyMatrices(biasMat, farProjView);
        }

        // Write into the tile via target-local viewport/scissor (CSS-pixel-ratio independent!)
        farShadowTarget!.viewport.set(vpX, 0, cascadeTileRes, cascadeTileRes);
        farShadowTarget!.scissor.set(vpX, 0, cascadeTileRes, cascadeTileRes);
        farShadowTarget!.scissorTest = true;
        targetRenderer.setRenderTarget(farShadowTarget);
        targetRenderer.clear(false, true, false);
        targetRenderer.render(targetScene, cam);
      };

      if (updateMid) {
        renderTile(midShadowCam, midCascadeHalf, 720, 0, MID_ATLAS_BIAS, uniforms.uFarShadowMatrix);
      }
      if (updateFar2) {
        renderTile(
          far2ShadowCam,
          far2CascadeHalf,
          1120,
          cascadeTileRes,
          FAR2_ATLAS_BIAS,
          uniforms.uFar2ShadowMatrix
        );
      }

      farShadowTarget.viewport.set(0, 0, atlasW, atlasH);
      farShadowTarget.scissor.set(0, 0, atlasW, atlasH);
      farShadowTarget.scissorTest = false;
      targetScene.overrideMaterial = prevOverride;
      targetRenderer.setRenderTarget(prevTarget);
      targetRenderer.setViewport(savedViewport);
      targetRenderer.setScissor(savedScissor);
      targetRenderer.setScissorTest(prevScissorTest);
      targetRenderer.shadowMap.autoUpdate = prevShadowAuto;
      for (let i = 0; i < hiddenTopChildren.length; i++) {
        hiddenTopChildren[i].visible = true;
      }
    },
    flash(strength: number, time: number) {
      flashStrength = strength;
      flashStart = time;
    },
    update(playerPos: THREE.Vector3, forwardDir: THREE.Vector3, time: number) {
      skyUniforms.uTime.value = time;
      // Stateless in `time`, so every split-screen viewport's update() lands on the same level.
      if (flashStrength > 0) {
        const dt = time - flashStart;
        const lvl = dt > 0.6 ? 0 : flashStrength * (flashPulse(dt) + 0.65 * flashPulse(dt - 0.17));
        if (dt > 0.6) flashStrength = 0;
        skyUniforms.uLightning.value = lvl;
        hemiLight.intensity = hemiBase * (1 + lvl * 3.2);
      }
      if (temporalJitter) skyUniforms.uFrameSeed.value = (skyUniforms.uFrameSeed.value + 1) % 1024;
      skyUniforms.uViewOrigin.value.copy(playerPos);
      skyMesh.position.copy(playerPos);

      // Focus shadow map 14m ahead of rider so cliff overhangs, outcrops & grass cast crisp trail shadows
      shadowFocus.copy(playerPos).addScaledVector(forwardDir, 14);
      const texel = (2 * sCam) / Math.max(1, sunLight.shadow.mapSize.x);
      const fx = shadowFocus.dot(lightX);
      const fy = shadowFocus.dot(lightY);
      shadowFocus
        .addScaledVector(lightX, Math.round(fx / texel) * texel - fx)
        .addScaledVector(lightY, Math.round(fy / texel) * texel - fy);
      sunLight.position.copy(shadowFocus).add(sunOffset);
      sunLight.target.position.copy(shadowFocus);
      sunLight.target.updateMatrixWorld();

      // Assign the pooled warm PointLights to the closest camp/bridge/sign lanterns within 68m (desktop)
      if (lanternLights.length > 0 && lanternBaseIntensity > 0.1 && registeredLanterns.length > 0) {
        let bestIdx0 = -1;
        let bestIdx1 = -1;
        let bestD0 = 68 * 68;
        let bestD1 = 68 * 68;
        for (let i = 0; i < registeredLanterns.length; i++) {
          const d2 = registeredLanterns[i].distanceToSquared(playerPos);
          if (d2 < bestD0) {
            bestD1 = bestD0;
            bestIdx1 = bestIdx0;
            bestD0 = d2;
            bestIdx0 = i;
          } else if (d2 < bestD1) {
            bestD1 = d2;
            bestIdx1 = i;
          }
        }
        const picks = [bestIdx0, bestIdx1];
        const dists = [bestD0, bestD1];
        for (let k = 0; k < lanternLights.length; k++) {
          const idx = picks[k];
          const pl = lanternLights[k];
          if (pl && idx >= 0) {
            pl.position.copy(registeredLanterns[idx]);
            const rangeFade = 1.0 - THREE.MathUtils.smoothstep(Math.sqrt(dists[k]), 38, 68);
            const flicker =
              0.86 + 0.14 * Math.sin(time * 12.8 + idx * 3.7) * Math.cos(time * 7.9 + idx * 1.9);
            pl.intensity = lanternBaseIntensity * rangeFade * flicker;
          } else if (pl) {
            pl.intensity = 0;
          }
        }
      }
    },
    dispose() {
      skyGeo.dispose();
      skyMat.dispose();
      cubeSkyMat.dispose();
      liveVolumetricSkyMat.dispose();
      skyCube?.dispose();
      farDepthMat.dispose();
      if (farShadowTarget) {
        farShadowTarget.depthTexture?.dispose();
        farShadowTarget.dispose();
      }
      coronaGeo.dispose();
      coronaMat.dispose();
      if (envRT) envRT.dispose();
    },
  };

  return rig;
}
