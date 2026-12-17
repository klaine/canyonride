import * as THREE from 'three';
import { CanyonPath } from './CanyonPath';
import type { CanyonWorldGeometry } from './CanyonGenerator';
import type { CanyonTheme } from './CanyonTheme';
import {
  CANYON_AERIAL_HAZE_PARS,
  CANYON_AERIAL_HAZE_FRAG,
  CANYON_CLOUD_PARS,
  CanyonShaderUniforms,
} from '../shaders/CanyonRockMaterial';

const RIVER_VERT = /* glsl */ `
uniform float uTime;

attribute vec2 aFlowCoord;  // (signed meters from centerline, downstream s meters)
attribute vec4 aRiverMeta;  // (waterDepth m, rapidIntensity 0..1, shadowDeficit 0..0.88, skyDeficit 0..0.60)
attribute vec4 aRiverFrame; // (riverRight.x, riverRight.z, riverTangent.x, riverTangent.z)

varying vec3 vCanyonWorldPos;
varying vec2 vFlowCoord;
varying vec4 vRiverMeta;
varying vec4 vRiverFrame;
varying float vWaveCrest;

void main() {
  vFlowCoord = aFlowCoord;
  vRiverMeta = aRiverMeta;
  vRiverFrame = aRiverFrame;

  vec3 pos = position;
  float depth = aRiverMeta.x;
  float rapid = aRiverMeta.y;

  // Real 3D standing rapid swells & surging river chop (smoothly locked to 0 right at the shoreline)
  float waveMask = smoothstep(0.08, 0.85, depth);
  float swellA = sin(aFlowCoord.y * 0.24 - uTime * 2.55 + aFlowCoord.x * 0.16);
  float swellB = sin(aFlowCoord.y * 0.51 - uTime * 3.85 - aFlowCoord.x * 0.34);
  float haystack = sin(aFlowCoord.y * 0.92 - uTime * 5.20 + sin(aFlowCoord.x * 0.45) * 2.1);

  float dispY = (swellA * 0.045 + swellB * 0.025 + rapid * (haystack * 0.14 + swellB * 0.09)) * waveMask;
  pos.y += dispY;
  vWaveCrest = clamp((haystack * 0.5 + 0.5) * rapid + max(0.0, swellA + swellB) * 0.22, 0.0, 1.0);

  vec4 wp = modelMatrix * vec4(pos, 1.0);
  vCanyonWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

// Physically grounded canyon river shader (linear HDR space, rendered before ACES OutputPass):
// - Zero-stretch dual-phase flow advection (never shears into stripes regardless of run time)
// - 4 rotated isotropic world-meter wave octaves (current boils, oblique wind chop, capillary ripples, shore lap)
// - Gorge-aware reflections (dark Vishnu Schist & sunlit terracotta canyon walls flanking an open desert sky ribbon)
// - Exact terrain-coupled Beer-Lambert shoreline transparency revealing wet submerged cobbles & underwater caustics
// - Exact DEM canyon-wall shadow continuity + cloud shadows + dual-lobe GGX sun glints + lacy cellular whitewater foam
const RIVER_FRAG = /* glsl */ `
varying vec2 vFlowCoord;
varying vec4 vRiverMeta;
varying vec4 vRiverFrame;
varying float vWaveCrest;
uniform vec3 uWaterShallow;
uniform vec3 uWaterMid;
uniform vec3 uWaterDeep;
uniform vec3 uWaterAerated;
uniform vec3 uWaterWallLit;
uniform vec3 uWaterWallShadow;
uniform vec3 uSkyZenith;
uniform vec3 uSkyMid;
uniform vec3 uSkyHorizCool;
uniform vec3 uSkyHorizWarm;
uniform vec3 uSunGlowColor;
uniform sampler2D tSceneDepth;
uniform float uHasSceneDepth;
uniform sampler2D tSceneColor;
uniform float uHasSceneColor;
uniform mat4 uPrevViewProj;
uniform float uCamNear;
uniform float uCamFar;
${CANYON_AERIAL_HAZE_PARS}
${CANYON_CLOUD_PARS}

vec2 rHash2(vec2 p) {
  p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
  return -1.0 + 2.0 * fract(sin(p) * 43758.5453123);
}

// Smooth C2 gradient noise (eliminates grid/block artifacts of value noise in specular highlights)
float gNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a = dot(rHash2(i + vec2(0.0, 0.0)), f - vec2(0.0, 0.0));
  float b = dot(rHash2(i + vec2(1.0, 0.0)), f - vec2(1.0, 0.0));
  float c = dot(rHash2(i + vec2(0.0, 1.0)), f - vec2(0.0, 1.0));
  float d = dot(rHash2(i + vec2(1.0, 1.0)), f - vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y) * 0.5 + 0.5;
}

const mat2 ROT_A = mat2(0.866, 0.500, -0.500, 0.866);   // +30 deg
const mat2 ROT_B = mat2(0.848, -0.530, 0.530, 0.848);   // -32 deg
const mat2 ROT_C = mat2(0.616, 0.788, -0.788, 0.616);   // +52 deg

// Trochoidal-shaped multi-scale river wave field in pure isotropic world meters (zero UV shear!)
float sampleWaveHeight(vec2 fc, float flowSpeed, float rapid, float detailFade, float microFade) {
  // Dual-phase cyclic advection (Valve flow-map technique): center vs bank speed difference NEVER stretches over time
  float cycle = 6.0;
  float phase0 = fract(uTime / cycle);
  float phase1 = fract(uTime / cycle + 0.5);
  float phaseBlend = abs(2.0 * phase0 - 1.0);
  float advDist = flowSpeed * 2.45 * cycle;

  vec2 uvA = fc - vec2(0.0, phase0 * advDist);
  vec2 uvB = fc - vec2(0.0, phase1 * advDist);

  // 1. Macro river current swells & boiling eddies (~8.5m wavelength)
  float boilA = gNoise(uvA * vec2(0.115, 0.095));
  float boilB = gNoise(uvB * vec2(0.115, 0.095) + vec2(4.7, 9.3));
  float h = mix(boilA, boilB, phaseBlend) * 0.52;

  // 2. Two oblique criss-crossing wind-chop & current V-wave trains (~2.6m & ~1.7m wavelengths)
  vec2 c1 = ROT_A * (fc - vec2(uTime * 0.32, uTime * 2.15));
  vec2 c2 = ROT_B * (fc - vec2(-uTime * 0.28, uTime * 1.75));
  float w1 = 1.0 - abs(gNoise(c1 * 0.36) * 2.0 - 1.0);
  float w2 = 1.0 - abs(gNoise(c2 * 0.54 + vec2(11.3, 5.7)) * 2.0 - 1.0);
  h += (w1 * w1 * 0.28 + w2 * w2 * 0.21) * (1.0 + rapid * 0.85);

  // 3. Crisp medium capillary chop (~0.85m wavelength, smoothly distance-filtered)
  if (detailFade > 0.01) {
    vec2 m1 = ROT_C * (fc - vec2(uTime * 0.45, uTime * 2.75));
    vec2 m2 = ROT_B * (fc - vec2(-uTime * 0.52, uTime * 1.35));
    float mw = (gNoise(m1 * 1.12) + gNoise(m2 * 1.48 + vec2(3.1, 17.4))) * 0.5;
    h += mw * (0.14 + rapid * 0.14) * detailFade;
  }

  // 4. Fine close-range diamond-glint capillary ripples (~0.32m wavelength)
  if (microFade > 0.01) {
    vec2 f1 = ROT_A * (fc - vec2(0.18 * uTime, uTime * 2.95));
    vec2 f2 = ROT_C * (fc - vec2(-0.24 * uTime, uTime * 2.25));
    float fw = gNoise(f1 * 2.85) * 0.6 + gNoise(f2 * 3.70 + vec2(7.2, 2.9)) * 0.4;
    h += fw * (0.065 + rapid * 0.06) * microFade;
  }

  return h;
}

// GGX microfacet specular distribution (physically sharp sparkling sun glints)
float ggxSpec(vec3 N, vec3 V, vec3 L, float rough) {
  vec3 H = normalize(L + V);
  float ndh = max(dot(N, H), 0.0);
  float ndl = max(dot(N, L), 0.0);
  float ndv = max(dot(N, V), 0.001);
  float a = rough * rough;
  float a2 = a * a;
  float denom = ndh * ndh * (a2 - 1.0) + 1.0;
  float D = a2 / (3.14159265 * denom * denom + 1e-5);
  float k = (rough + 1.0) * (rough + 1.0) * 0.125;
  float gV = ndv / (ndv * (1.0 - k) + k);
  float gL = ndl / (ndl * (1.0 - k) + k);
  return D * gV * gL * 0.25;
}

void main() {
  vec3 toFrag = vCanyonWorldPos - cameraPosition;
  float camDist = length(toFrag);
  vec3 viewDir = toFrag / max(camDist, 0.001); // camera -> fragment
  vec3 V = -viewDir;                           // fragment -> camera
  vec3 sunDir = normalize(uSunDir);

  float rawDepth = vRiverMeta.x;
  float rapid = clamp(vRiverMeta.y, 0.0, 1.0);
  float shadowDeficit = clamp(vRiverMeta.z, 0.0, 0.90);
  float skyDeficit = clamp(vRiverMeta.w, 0.0, 0.65);

  vec2 riverRight2D = normalize(vRiverFrame.xy);
  vec2 riverTang2D = normalize(vRiverFrame.zw);

  // Organic meandering shoreline depth perturbation + gentle animated shore lapping wave
  float shoreWarp = gNoise(vFlowCoord * 0.22 + vec2(2.3, 8.1));
  float shoreFine = gNoise(vFlowCoord * 0.85 - vec2(0.0, uTime * 0.35));
  float lapPulse = sin(vFlowCoord.y * 0.36 - uTime * 1.95 + shoreWarp * 5.0) * 0.065;
  float effDepth = rawDepth + (shoreWarp - 0.5) * 0.34 + (shoreFine - 0.5) * 0.10 + lapPulse;

  if (effDepth < -0.02) discard;

  // True 3D opaque scene-depth coupling (detects submerged 3D instanced river boulders & rocky banks!)
  float boulderContactMask = 0.0;
  float opticalBedClarity = 0.0;
  if (uHasSceneDepth > 0.5 && camDist < 125.0) {
    vec4 prevClip = uPrevViewProj * vec4(vCanyonWorldPos, 1.0);
    if (prevClip.w > 0.25) {
      vec3 prevNdc = prevClip.xyz / prevClip.w;
      vec2 prevUv = prevNdc.xy * 0.5 + 0.5;
      if (prevUv.x > 0.004 && prevUv.x < 0.996 && prevUv.y > 0.004 && prevUv.y < 0.996) {
        float rawSceneZ = texture2D(tSceneDepth, prevUv).r;
        if (rawSceneZ < 0.9998) {
          float sceneViewDist = (uCamNear * uCamFar) / ((uCamNear - uCamFar) * rawSceneZ + uCamFar);
          float rayThickness = sceneViewDist - prevClip.w;
          if (rayThickness >= 0.03 && rayThickness < 4.2) {
            float vertOpticalDepth = max(0.0, rayThickness * max(0.26, abs(viewDir.y)));
            // If a submerged 3D boulder rises shallower than the macro riverbed, tighten local water depth!
            if (vertOpticalDepth < effDepth + 0.35) {
              float prevEff = effDepth;
              effDepth = min(effDepth, vertOpticalDepth + lapPulse * 0.45);
              // Detect 3D rock obstacle emerging mid-stream (smoothly faded out over 95..125m!)
              float depthFade = 1.0 - smoothstep(95.0, 125.0, camDist);
              float obstacleRise = smoothstep(0.18, 0.88, prevEff - vertOpticalDepth);
              boulderContactMask = obstacleRise * (1.0 - smoothstep(0.06, 0.55, vertOpticalDepth)) * depthFade;
              opticalBedClarity = (1.0 - smoothstep(0.04, 0.68, vertOpticalDepth)) * depthFade;
            }
          }
        }
      }
    }
  }

  float shoreAlpha = smoothstep(0.0, 0.24, effDepth);
  float flowSpeed = mix(0.50, 1.0, smoothstep(0.0, 1.8, effDepth));

  // Distance-filtered wave detail masks (crisp up close, zero shimmer aliasing in the distance)
  float detailFade = 1.0 - smoothstep(45.0, 210.0, camDist);
  float microFade = 1.0 - smoothstep(18.0, 95.0, camDist);

  // Compute analytic central-difference wave normal in true meters, then rotate into world space
  float eps = 0.09 + camDist * 0.0012;
  float hC = sampleWaveHeight(vFlowCoord, flowSpeed, rapid, detailFade, microFade);
  float hX = sampleWaveHeight(vFlowCoord + vec2(eps, 0.0), flowSpeed, rapid, detailFade, microFade);
  float hY = sampleWaveHeight(vFlowCoord + vec2(0.0, eps), flowSpeed, rapid, detailFade, microFade);

  // Subtle broken shore-parallel lapping ripple in shallow margin (< 0.9m)
  float shallowBand = 1.0 - smoothstep(0.04, 0.90, effDepth);
  float shoreRipple = cos(effDepth * 8.5 - uTime * 2.5 + shoreWarp * 5.2) * (0.045 * shoreFine) * shallowBand;

  float slopeScale = (0.36 + rapid * 0.34) * (1.0 - smoothstep(140.0, 750.0, camDist) * 0.42);
  float gx = ((hX - hC) / eps) * slopeScale + sign(vFlowCoord.x) * shoreRipple;
  float gz = ((hY - hC) / eps) * slopeScale;

  vec3 rRight3 = vec3(riverRight2D.x, 0.0, riverRight2D.y);
  vec3 rTang3 = vec3(riverTang2D.x, 0.0, riverTang2D.y);
  vec3 N = normalize(vec3(0.0, 1.0, 0.0) - rRight3 * gx - rTang3 * gz);

  // Prevent inverted grazing reflection rays
  float ndv = clamp(dot(V, N), 0.001, 1.0);
  vec3 reflDir = reflect(-V, N);
  reflDir.y = max(reflDir.y, 0.015);
  reflDir = normalize(reflDir);

  // Physically accurate Schlick Fresnel for pure water (F0 = 0.02)
  float fresnel = 0.02 + 0.98 * pow(1.0 - ndv, 5.0);

  // True canyon illumination using UNCOMPENSATED cloud shadow so river never surges 2.63x brighter when a cloud passes over the rider!
  float cloudSun = canyonCloudSunRaw(vCanyonWorldPos);
  float sunVis = clamp((1.0 - shadowDeficit * 1.08) * cloudSun, 0.0, 1.0);
  float skyOpen = clamp(1.0 - skyDeficit * 1.10, 0.24, 1.0);

  // --- 1. CANYON-GORGE ENVIRONMENT REFLECTION (SKY CORRIDOR + FLANKING CLIFF WALLS) ---
  float reflElev = clamp(reflDir.y, 0.0, 1.0);
  float reflSunDot = max(dot(reflDir, sunDir), 0.0);

  // Sky ribbon reflection matching biome SkyEnvironment.ts (linear HDR values)
  vec3 skyZenith = uSkyZenith * 0.84;
  vec3 skyMid = uSkyMid * 0.85;
  vec3 skyHoriz = mix(uSkyHorizCool * 0.82, uSkyHorizWarm * 0.88, pow(reflSunDot, 2.2) * 0.75 + 0.15);
  vec3 skyRefl = mix(skyMid, skyZenith, smoothstep(0.06, 0.58, reflElev));
  skyRefl = mix(skyRefl, skyHoriz, exp(-reflElev * 4.4) * 0.88);
  // Subtle reflected cumulus wisps overhead
  vec2 cloudReflUv = reflDir.xz / (reflElev + 0.18) * 1.1 + vec2(uTime * 0.004, uTime * 0.002);
  float cloudRefl = smoothstep(0.56, 0.78, gNoise(cloudReflUv));
  skyRefl = mix(skyRefl, mix(vec3(0.76, 0.74, 0.70), uSunGlowColor * 0.78, 0.35), cloudRefl * 0.35 * smoothstep(0.08, 0.30, reflElev));
  skyRefl += uSunGlowColor * pow(reflSunDot, 10.0) * 0.22 * sunVis;

  // Canyon wall reflection silhouette: towering dark Vishnu Schist & warm terracotta cliffs rise on the left/right flanks
  vec2 reflHoriz = normalize(reflDir.xz + vec2(1e-4));
  float sideFactor = abs(dot(reflHoriz, riverRight2D)); // 1 = looking sideways at gorge walls, 0 = looking along open valley
  float wallRimElev = mix(0.05 + skyDeficit * 0.14, 0.36 + skyDeficit * 0.58, pow(sideFactor, 1.25));
  // Subtle silhouette undulation so reflected rim breaks naturally across ripples
  float rimCrag = (gNoise(vec2(atan(reflHoriz.y, reflHoriz.x) * 3.5, vFlowCoord.y * 0.006)) - 0.5) * 0.08;
  float wallMask = 1.0 - smoothstep(wallRimElev + rimCrag - 0.10, wallRimElev + rimCrag + 0.10, reflElev);

  // Determine whether reflected cliff wall faces the sun or sits in cool gorge shadow
  float wallSunSide = dot(reflHoriz, normalize(sunDir.xz + vec2(1e-4)));
  float wallLit = smoothstep(-0.35, 0.45, -wallSunSide) * (0.45 + 0.55 * cloudSun);
  float strataBand = gNoise(vec2(reflElev * 22.0, dot(reflHoriz, riverTang2D) * 5.0 + vFlowCoord.y * 0.012));

  vec3 darkSchist = uWaterWallShadow * 0.48;
  vec3 shadowCliff = mix(uWaterWallShadow * 0.72, uWaterWallShadow * 1.38, strataBand);
  vec3 sunlitCliff = mix(uWaterWallLit * 0.52, uWaterWallLit * 1.05, strataBand);
  vec3 wallCol = mix(shadowCliff, sunlitCliff, wallLit * smoothstep(0.05, 0.34, reflElev));
  wallCol = mix(darkSchist, wallCol, smoothstep(0.02, 0.18, reflElev));

  // Subtle reflected cliff shadow darkening right near steep gorge edges
  float bankShadowEdge = smoothstep(2.4, 0.15, effDepth) * 0.30;
  vec3 envRefl = mix(skyRefl, wallCol, wallMask * 0.90) * (1.0 - bankShadowEdge);

  // --- 1b. REAL SCREEN-SPACE REFLECTIONS (SSR) OF CLIFFS, BRIDGES, ARCHES, COTTONWOODS & LIVE CLOUDS ---
  if (uHasSceneDepth > 0.5 && uHasSceneColor > 0.5 && camDist < 420.0) {
    float ssrDistFade = 1.0 - smoothstep(240.0, 420.0, camDist);
    float ssrJitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    float maxStepDist = mix(18.0, 145.0, smoothstep(15.0, 220.0, camDist));
    float ssrThickness = mix(1.4, 16.0, smoothstep(15.0, 240.0, camDist));
    vec3 ssrCol = vec3(0.0);
    float ssrAlpha = 0.0;
    for (int ri = 0; ri < 10; ri++) {
      float rf = (float(ri) + 0.35 + ssrJitter * 0.65) / 10.0;
      vec3 sp = vCanyonWorldPos + reflDir * (rf * rf * maxStepDist + 0.8);
      vec4 sClip = uPrevViewProj * vec4(sp, 1.0);
      if (sClip.w <= 0.25) break;
      vec3 sNdc = sClip.xyz / sClip.w;
      vec2 sUv = sNdc.xy * 0.5 + 0.5;
      if (sUv.x < 0.015 || sUv.x > 0.985 || sUv.y < 0.015 || sUv.y > 0.985) break;
      float rawZ = texture2D(tSceneDepth, sUv).r;
      float sceneZ = (uCamNear * uCamFar) / ((uCamNear - uCamFar) * rawZ + uCamFar);
      float rayZ = sClip.w;
      bool hitSky = rawZ >= 0.9998 && ri >= 8;
      if (hitSky || (rayZ > sceneZ + 0.15 && rayZ < sceneZ + ssrThickness)) {
        float edge = smoothstep(0.015, 0.10, sUv.x) * (1.0 - smoothstep(0.90, 0.985, sUv.x))
                   * smoothstep(0.015, 0.10, sUv.y) * (1.0 - smoothstep(0.90, 0.985, sUv.y));
        ssrCol = min(texture2D(tSceneColor, sUv).rgb, vec3(2.4));
        ssrAlpha = edge * ssrDistFade * (1.0 - rapid * 0.45);
        break;
      }
    }
    envRefl = mix(envRefl, ssrCol, clamp(ssrAlpha * 0.82, 0.0, 0.82));
  }

  // --- 2. BIOME RIVER VOLUME SCATTER & SUBSURFACE WAVE GLOW (LINEAR HDR) ---
  vec3 shallowScatter = uWaterShallow;
  vec3 midEmerald = uWaterMid;
  vec3 deepGorge = uWaterDeep;

  vec3 waterBody = mix(shallowScatter, midEmerald, smoothstep(0.12, 1.05, effDepth));
  waterBody = mix(waterBody, deepGorge, smoothstep(0.85, 2.90, effDepth));
  // Subtle swirling mineral-silt turbidity eddies in mid-channel
  waterBody *= mix(0.86, 1.16, hC);

  // Realistic gorge illumination on water volume
  float bodyLight = (0.16 + 0.34 * skyOpen) + sunVis * 0.95;
  waterBody *= bodyLight;

  // Backlit subsurface translucency through steep sunlit wave crests
  float backLight = pow(clamp(dot(viewDir, sunDir), 0.0, 1.0), 3.2);
  float crestThin = clamp(vWaveCrest * 0.7 + max(0.0, hC - 0.55) * 1.4, 0.0, 1.0);
  vec3 sssGlow = uWaterAerated * 0.76 * crestThin * (0.28 + 0.72 * backLight) * sunVis;
  waterBody += sssGlow;

  // --- 3. DUAL-LOBE GGX SUN GLINTS + SOFT SKY-CORRIDOR SHEEN (MODERATED FOR NATURAL DESERT WATER) ---
  float specTight = ggxSpec(N, V, sunDir, 0.095);
  float specBroad = ggxSpec(N, V, sunDir, 0.260);
  float specDepthGate = smoothstep(0.14, 0.60, effDepth);
  vec3 sunSpec = uSunGlowColor * (specTight * 0.22 + specBroad * 0.10) * sunVis * specDepthGate * smoothstep(0.0, 0.20, sunDir.y);
  // Keep river sun glints warm and natural without triggering harsh bloom fireflies
  sunSpec = min(sunSpec, vec3(0.72));

  // --- 4. ORGANIC LACY WHITEWATER FOAM (RAPIDS, EDDIES & LAPPING SHORELINE) ---
  vec2 foamUv1 = ROT_A * (vFlowCoord - vec2(0.0, uTime * 2.25)) * 0.58;
  vec2 foamUv2 = ROT_B * (vFlowCoord - vec2(uTime * 0.18, uTime * 1.55)) * 1.45;
  float fBase = gNoise(foamUv1);
  float fCell = 1.0 - abs(gNoise(foamUv2 + vec2(fBase * 1.6)) * 2.0 - 1.0);
  float fMicro = gNoise(vFlowCoord * 2.9 - vec2(0.0, uTime * 2.6));
  float foamLace = smoothstep(0.38, 0.78, fBase * 0.55 + fCell * 0.45) * (0.65 + 0.35 * fMicro);

  // Delicate, naturally broken shore-lapping foam lace along shallow water edge + 3D boulder bow-wake foam rings!
  float shoreRimBand = smoothstep(0.03, 0.16, effDepth) * (1.0 - smoothstep(0.16, 0.46, effDepth));
  float shoreFoam = shoreRimBand * smoothstep(0.44, 0.80, foamLace + lapPulse * 1.6) * (0.34 + rapid * 0.38);
  float boulderWakeFoam = boulderContactMask * smoothstep(0.28, 0.74, foamLace + fMicro * 0.35) * 0.92;

  // Rapid riffle & standing-wave whitewater froth + trailing aerated bubble streaks
  float rapidNoise = gNoise(vFlowCoord * vec2(0.24, 0.09) - vec2(0.0, uTime * 0.42));
  float rapidFroth = rapid * smoothstep(0.30, 0.76, hC * 0.62 + rapidNoise * 0.48) * foamLace;
  float streakFoam = rapid * smoothstep(0.54, 0.84, fBase * 0.65 + fMicro * 0.35) * 0.46;

  // Aerated subsurface bubbles underneath whitewater rapids
  float aerated = clamp((rapid * 0.58 + rapidFroth * 0.88) * smoothstep(0.15, 0.80, effDepth), 0.0, 0.85);
  waterBody = mix(waterBody, uWaterAerated * (0.35 + 0.65 * (sunVis * 0.7 + skyOpen * 0.3)), aerated * 0.60);

  float foam = clamp(rapidFroth * 0.90 + streakFoam + shoreFoam * 0.52 + boulderWakeFoam, 0.0, 0.90);
  // Physically shaded foam (cool soft slate-cream in deep gorge shadow, warm sunlit ivory in direct sun)
  vec3 foamLit = mix(vec3(0.14, 0.17, 0.20) * (0.55 + 0.45 * skyOpen), vec3(0.76, 0.73, 0.68), sunVis);
  foamLit *= (0.85 + 0.15 * fMicro);

  // --- 5. ENERGY-CONSERVING BEER-LAMBERT DEPTH TRANSPARENCY & SUBMERGED REFRACTION CLARITY ---
  float waterOpacity = clamp(1.0 - exp(-max(effDepth, 0.0) * (1.32 - opticalBedClarity * 0.38)), 0.0, 0.97);
  float cov = clamp(1.0 - (1.0 - waterOpacity) * (1.0 - fresnel) * (1.0 - foam), 0.0, 1.0);
  float outAlpha = clamp(cov * shoreAlpha, 0.0, 1.0);

  // Surface reflection + depth-weighted water volume + lacy foam (normalized cleanly without amplifying edge specular!)
  vec3 refractedBody = waterBody * waterOpacity;
  vec3 baseSurface = mix(refractedBody, envRefl, fresnel);
  baseSurface = mix(baseSurface, foamLit, foam);
  vec3 outgoingLight = baseSurface / max(cov, 0.22) + sunSpec;

  ${CANYON_AERIAL_HAZE_FRAG}

  gl_FragColor = vec4(max(outgoingLight, vec3(0.0)), outAlpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export function createRiverMesh(
  path: CanyonPath,
  uniforms: CanyonShaderUniforms,
  worldGeo?: CanyonWorldGeometry,
  theme?: CanyonTheme
): THREE.Mesh {
  // High-res sampling matching the full sculpted canyon extent (or seamless closed 360-deg ring on Mesa Ring!)
  const rowS: number[] = [];
  if (path.isRingCanyon) {
    const step = 4.5;
    const nSegs = Math.max(48, Math.round(path.canyonLength / step));
    for (let i = 0; i <= nSegs; i++) {
      rowS.push((i / nSegs) * path.canyonLength);
    }
  } else {
    const sMaxRiver = path.canyonLength + path.downstreamLength - 4;
    for (let s = -path.upstreamLength + 2; s <= sMaxRiver; s += s < -60 || s > path.canyonLength + 60 ? 6.0 : 4.5) {
      rowS.push(s);
    }
    if (rowS[rowS.length - 1] < sMaxRiver) rowS.push(sMaxRiver);
  }

  const numRows = rowS.length;
  const cols = 20;

  const positions = new Float32Array(numRows * cols * 3);
  const flowCoords = new Float32Array(numRows * cols * 2);
  const riverMetas = new Float32Array(numRows * cols * 4);
  const riverFrames = new Float32Array(numRows * cols * 4);
  const indices: number[] = [];

  // Precompute non-uniform edge-packed lateral fractions in [-1, 1] for silky smooth shoreline depth feathering
  const colFracs: number[] = [];
  for (let c = 0; c < cols; c++) {
    const lin = (c / (cols - 1)) * 2.0 - 1.0;
    const sinPacked = Math.sin(lin * Math.PI * 0.5);
    colFracs.push(lin * 0.55 + sinPacked * 0.45);
  }

  for (let r = 0; r < numRows; r++) {
    const s = rowS[r];
    const dw = path.sampleExtendedDualWall(s);
    const centerPosX = dw.riverCenter.x;
    const centerPosZ = dw.riverCenter.z;
    const ry = dw.riverY;

    // Extend generously into both gently sloping sandbars (waterDepth <= 0 feathers cleanly to alpha = 0!)
    const hw = dw.riverHalfWidth + 6.5;

    // Local downstream tangent derived strictly perpendicular to riverRight2D (flipped on climb to match aFlowCoord.y = -s!)
    const flowSign = path.climbs ? -1 : 1;
    const rRightX = dw.riverRight2D.x;
    const rRightZ = dw.riverRight2D.z;
    const rTangX = rRightZ * flowSign;
    const rTangZ = -rRightX * flowSign;

    // Whitewater rapid intensity peaks in gorge bridge narrows + periodic rocky riffle reaches
    // (Mesa Ring uses calm Lake-Powell-style canyon reservoir water!)
    let bridgeRapid = 0;
    if (!path.isRingCanyon) {
      for (const br of path.bridges) {
        const midS = (br.sStart + br.sEnd) * 0.5;
        const midU = path.isCircuit ? (path.samplePath(midS, br.branch).canyonU ?? midS) : midS;
        bridgeRapid = Math.max(bridgeRapid, Math.exp(-Math.pow((s - midU) / 52.0, 2)));
      }
    }
    const rifflePatch = path.isRingCanyon
      ? 0.08
      : Math.max(0, Math.sin(s * 0.017 + 0.9) * 0.5 + 0.5 - 0.52) * 1.45;
    const rapidBoost = (theme?.rapidBoost ?? 1.0) * (path.isRingCanyon ? 0.25 : 1.0);
    const baseRapid = Math.min(1.0, Math.max(bridgeRapid * 0.92, rifflePatch * 0.72) * rapidBoost);

    for (let c = 0; c < cols; c++) {
      const frac = colFracs[c];
      const signedDist = frac * hw;
      const wx = centerPosX + rRightX * signedDist;
      const wz = centerPosZ + rRightZ * signedDist;

      let waterDepth: number;
      let shadowDeficit = 0.25;
      let skyDeficit = 0.28;

      if (worldGeo && s >= -path.upstreamLength && s <= path.canyonLength + path.downstreamLength) {
        const env = worldGeo.sampleRiverEnvironment(s, signedDist, wx, ry, wz);
        waterDepth = env.waterDepth;
        shadowDeficit = env.shadowDeficit;
        skyDeficit = env.skyDeficit;
      } else {
        // Smooth fallback profile beyond terrain chunk ends
        const normR = Math.abs(signedDist) / Math.max(1.0, dw.riverHalfWidth);
        waterDepth = normR < 1.0 ? 0.35 + (1.0 - normR * normR) * 3.1 : 0.35 - (normR - 1.0) * 2.4;
      }

      // Rapids churn strongest in mid-channel and shallow rocky shoals
      const centerWeight = 1.0 - Math.min(1.0, Math.abs(signedDist) / (dw.riverHalfWidth + 1.0)) * 0.35;
      const rapid = Math.max(0, Math.min(1, baseRapid * centerWeight));

      const idx = r * cols + c;
      positions[idx * 3] = wx;
      positions[idx * 3 + 1] = ry;
      positions[idx * 3 + 2] = wz;

      flowCoords[idx * 2] = signedDist;
      flowCoords[idx * 2 + 1] = path.climbs ? -s : s;

      riverMetas[idx * 4] = waterDepth;
      riverMetas[idx * 4 + 1] = rapid;
      riverMetas[idx * 4 + 2] = shadowDeficit;
      riverMetas[idx * 4 + 3] = skyDeficit;

      riverFrames[idx * 4] = rRightX;
      riverFrames[idx * 4 + 1] = rRightZ;
      riverFrames[idx * 4 + 2] = rTangX;
      riverFrames[idx * 4 + 3] = rTangZ;
    }
  }

  for (let r = 0; r < numRows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c;
      const b = a + 1;
      const d = (r + 1) * cols + c;
      const e = d + 1;
      indices.push(a, b, d, b, e, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aFlowCoord', new THREE.BufferAttribute(flowCoords, 2));
  geo.setAttribute('aRiverMeta', new THREE.BufferAttribute(riverMetas, 4));
  geo.setAttribute('aRiverFrame', new THREE.BufferAttribute(riverFrames, 4));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  const mat = new THREE.ShaderMaterial({
    vertexShader: RIVER_VERT,
    fragmentShader: RIVER_FRAG,
    uniforms: {
      uTime: uniforms.uTime,
      uSunDir: uniforms.uSunDir,
      uHazeCoolColor: uniforms.uHazeCoolColor,
      uHazeWarmColor: uniforms.uHazeWarmColor,
      uHazeDensity: uniforms.uHazeDensity,
      uCloudSunScale: uniforms.uCloudSunScale,
      uCloudShadowStrength: uniforms.uCloudShadowStrength ?? { value: 0.62 },
      uWaterShallow: { value: (theme?.waterShallowColor ?? new THREE.Color(0.052, 0.058, 0.028)).clone() },
      uWaterMid: { value: (theme?.waterMidColor ?? new THREE.Color(0.010, 0.044, 0.040)).clone() },
      uWaterDeep: { value: (theme?.waterDeepColor ?? new THREE.Color(0.0035, 0.014, 0.017)).clone() },
      uWaterAerated: { value: (theme?.waterAeratedColor ?? new THREE.Color(0.055, 0.145, 0.132)).clone() },
      uWaterWallLit: { value: (theme?.waterWallLitColor ?? new THREE.Color(0.245, 0.128, 0.062)).clone() },
      uWaterWallShadow: { value: (theme?.waterWallShadowColor ?? new THREE.Color(0.042, 0.028, 0.024)).clone() },
      uSkyZenith: { value: (theme?.skyZenith ?? new THREE.Color(0.14, 0.32, 0.58)).clone() },
      uSkyMid: { value: (theme?.skyMid ?? new THREE.Color(0.39, 0.59, 0.80)).clone() },
      uSkyHorizCool: { value: (theme?.skyHorizCool ?? new THREE.Color(0.76, 0.82, 0.88)).clone() },
      uSkyHorizWarm: { value: (theme?.skyHorizWarm ?? new THREE.Color(0.95, 0.81, 0.65)).clone() },
      uSunGlowColor: { value: (theme?.sunGlowColor ?? new THREE.Color(1.0, 0.89, 0.72)).clone() },
      tSceneDepth: { value: null as THREE.Texture | null },
      uHasSceneDepth: { value: 0 },
      tSceneColor: { value: null as THREE.Texture | null },
      uHasSceneColor: { value: 0 },
      uPrevViewProj: { value: new THREE.Matrix4() },
      uCamNear: { value: 0.25 },
      uCamFar: { value: 11000 },
    },
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1;
  return mesh;
}

/**
 * Feeds last frame's resolved opaque scene depth + matching projection state into the river material
 * so submerged 3D instanced boulders & shorelines generate accurate optical depth & bow-wake foam.
 */
export function syncRiverSceneDepth(
  riverMesh: THREE.Mesh,
  depthState: {
    depthTexture: THREE.Texture | null;
    colorTexture?: THREE.Texture | null;
    prevViewProj: THREE.Matrix4;
    near: number;
    far: number;
  } | null
): void {
  const mat = riverMesh.material as THREE.ShaderMaterial;
  if (!mat?.uniforms?.uHasSceneDepth) return;
  if (!depthState || !depthState.depthTexture) {
    mat.uniforms.uHasSceneDepth.value = 0;
    mat.uniforms.tSceneDepth.value = null;
    if (mat.uniforms.uHasSceneColor) mat.uniforms.uHasSceneColor.value = 0;
    if (mat.uniforms.tSceneColor) mat.uniforms.tSceneColor.value = null;
    return;
  }
  mat.uniforms.tSceneDepth.value = depthState.depthTexture;
  mat.uniforms.uHasSceneDepth.value = 1;
  if (mat.uniforms.tSceneColor && mat.uniforms.uHasSceneColor) {
    mat.uniforms.tSceneColor.value = depthState.colorTexture ?? null;
    mat.uniforms.uHasSceneColor.value = depthState.colorTexture ? 1 : 0;
  }
  mat.uniforms.uPrevViewProj.value.copy(depthState.prevViewProj);
  mat.uniforms.uCamNear.value = depthState.near;
  mat.uniforms.uCamFar.value = depthState.far;
}
