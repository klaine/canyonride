import * as THREE from 'three';
import type { CanyonBiomeId } from '../world/CanyonTheme';
import type { TextureQuality } from '../core/GraphicsSettings';
import { PlankTextureSet, ProceduralRockTextureSet } from './ProceduralRockTextures';
import { CLOUD_SHADOW_GLSL } from '../world/CloudShadows';
import { CANYON_STRATA_COORD_GLSL, CANYON_STRATA_FACIES_GLSL, STRATA_MAX_ELEVATION } from '../world/StrataProfile';
import { IS_MOBILE_LITE } from '../core/DeviceProfile';
import { ROCK_DEBUG_UNIFORM, rockDbg, rockDebugEnabled } from './RockDebug';
import { STRATA_FACIES_ROWS } from '../world/StrataTexture';

/** Texture v of facies row 0 (a plain string, so a rockDbg() snippet using it is dropped whole from production). */
const FACIES_ROW0_V = (0.5 / STRATA_FACIES_ROWS).toFixed(4);

export interface CanyonShaderUniforms {
  uStrataLUT: { value: THREE.DataTexture };
  /** Bed data from the same bed tables (`StrataTexture.bedData`): contact distance, contrast, thickness, depth below a lip. */
  uStrataBeds: { value: THREE.DataTexture };
  uStrataMaxY?: { value: number };
  /** Lattice offset of the lateral facies noise (`strataFaciesOffset(seed)`, `StrataTexture.faciesOffset`). */
  uStrataFacies: { value: THREE.Vector2 };
  uCliffDiff: { value: THREE.Texture };
  uCliffNor: { value: THREE.Texture };
  uCliffArm: { value: THREE.Texture };
  uCaprockDiff: { value: THREE.Texture };
  uCaprockNor: { value: THREE.Texture };
  uCaprockArm: { value: THREE.Texture };
  uGravelDiff: { value: THREE.Texture };
  uGravelNor: { value: THREE.Texture };
  /** 2 layers: 0 = normal + height, 1 = AO / stone mask / tint / roughness (one sampler for both). */
  uTrailGravel: { value: THREE.DataArrayTexture };
  /** Per-biome 512x512 geological detail map (RG=normal XY, B=relief height, A=vein/crack/grain feature mask). */
  uBiomeRockDetail: { value: THREE.DataArrayTexture };
  /** Jointed blocks on terrain walls: strength 0..1, and the layer of `uBiomeRockDetail` that holds them. */
  uWallJoint: { value: THREE.Vector2 };
  /** (biomeIndex 0..7, roughnessOffset, featureColorContrast, reliefNormalStrength) */
  uBiomeParams: { value: THREE.Vector4 };
  /** Biome mineral vein / fracture / chalk highlight tint. */
  uBiomeVeinColor: { value: THREE.Color };
  /** Mountain surface layering: (snowLineY, snowCoverage, mossGrassStrength, glacialIceStrength) */
  uBiomeSurfaceParams: { value: THREE.Vector4 };
  /** Mountain geological style: (strataTilt, varnishSuppress, trailColdness, snowSparkle) */
  uBiomeGeoStyle: { value: THREE.Vector4 };
  planks: PlankTextureSet;
  uSunDir: { value: THREE.Vector3 };
  uHazeCoolColor: { value: THREE.Color };
  uHazeWarmColor: { value: THREE.Color };
  uHazeDensity: { value: number };
  uTime: { value: number };
  /** CPU-side sun intensity multiplier from the cloud shadow at the rider (see CloudShadows.ts). */
  uCloudSunScale: { value: number };
  /** Weather-driven strength of drifting cumulus shadows (0 = clear skies, 0.62 = partly cloudy). */
  uCloudShadowStrength?: { value: number };
  /** Monsoon rain surface wetness (0 = bone-dry desert, ~0.8 = rain-slicked wet sandstone & trail). */
  uWetness?: { value: number };
  /** 2D RGBA16F DEM macro shadow-ceiling & horizon-AO probe texture for bridges & dynamic entities. */
  uMacroLightTex?: { value: THREE.DataTexture };
  /** World XZ -> UV transform for uMacroLightTex: (minX, minZ, 1/spanX, 1/spanZ). */
  uMacroLightBounds?: { value: THREE.Vector4 };
  /** 2-cascade Mid (+-165m) + Far (+-520m) real-time directional shadow depth atlas (left=Mid, right=Far). */
  uFarShadowMap?: { value: THREE.Texture };
  /** World -> atlas-left [0..0.5, 0..1] UV+depth matrix for Mid cascade (+-165m). */
  uFarShadowMatrix?: { value: THREE.Matrix4 };
  /** World -> atlas-right [0.5..1, 0..1] UV+depth matrix for Far cascade (+-520m). */
  uFar2ShadowMatrix?: { value: THREE.Matrix4 };
  /** 1.0 when uFarShadowMap is active, 0.0 in software fallback or before first cascade render. */
  uHasFarShadow?: { value: number };
  /** Biome ground-bounce color for shadow inter-reflection & prop dust (replaces hardcoded orange). */
  uBiomeBounceColor?: { value: THREE.Color };
  /** Texture sharpness level driven by GraphicsSettings.textures: 1.0 = ultra, 0.5 = high, 0.0 = med. */
  uTexSharpness: { value: number };
}

/**
 * Splits PointLight direct lighting from DirectionalLight sun lighting inside Three.js's lights_fragment_begin
 * so sun shadows, cloud shadows & macro DEM occlusion never dim local lanterns, campfires, or muzzle flashes!
 */
export const LIGHTS_BEGIN_SPLIT_PT = THREE.ShaderChunk.lights_fragment_begin.replace(
  '#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )',
  `vec3 canyonPtDirectDiff = reflectedLight.directDiffuse;
  vec3 canyonPtDirectSpec = reflectedLight.directSpecular;
  #if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )`
);

function createDefaultWhiteDepthStub(): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
  tex.needsUpdate = true;
  return tex;
}

function createDefaultMacroLightTexture(): THREE.DataTexture {
  const tex = new THREE.DataTexture(
    new Uint16Array(4),
    1,
    1,
    THREE.RGBAFormat,
    THREE.HalfFloatType
  );
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

export function createCanyonShaderUniforms(
  strataLUT: THREE.DataTexture,
  strataBeds: THREE.DataTexture,
  textures: ProceduralRockTextureSet
): CanyonShaderUniforms {
  return {
    uStrataLUT: { value: strataLUT },
    uStrataBeds: { value: strataBeds },
    uStrataMaxY: { value: STRATA_MAX_ELEVATION },
    uStrataFacies: { value: new THREE.Vector2(256, 256) },
    uCliffDiff: textures.cliffDiff,
    uCliffNor: textures.cliffNor,
    uCliffArm: textures.cliffArm,
    uCaprockDiff: textures.caprockDiff,
    uCaprockNor: textures.caprockNor,
    uCaprockArm: textures.caprockArm,
    uGravelDiff: textures.gravelDiff,
    uGravelNor: textures.gravelNor,
    uTrailGravel: textures.trailGravel,
    uBiomeRockDetail: textures.biomeRockDetail,
    uWallJoint: { value: new THREE.Vector2(1, 0) },
    uBiomeParams: { value: new THREE.Vector4(0, 0.0, 0.24, 0.58) },
    uBiomeVeinColor: { value: new THREE.Color(0.28, 0.14, 0.08) },
    uBiomeSurfaceParams: { value: new THREE.Vector4(9999.0, 0.0, 0.0, 0.0) },
    uBiomeGeoStyle: { value: new THREE.Vector4(0.0, 0.0, 0.0, 0.0) },
    planks: textures.planks,
    // Oblique ~21-deg golden-hour raking sunlight from upper-right-ahead for rich cliff & plank relief
    uSunDir: { value: new THREE.Vector3(0.56, 0.36, -0.74).normalize() },
    uHazeCoolColor: { value: new THREE.Color(0x7c97b8) },
    uHazeWarmColor: { value: new THREE.Color(0xe6c39b) },
    uHazeDensity: { value: 0.00072 },
    uTime: { value: 0 },
    uCloudSunScale: { value: 1 },
    uCloudShadowStrength: { value: 0.62 },
    uWetness: { value: 0 },
    uMacroLightTex: { value: createDefaultMacroLightTexture() },
    uMacroLightBounds: { value: new THREE.Vector4(0, 0, 0.001, 0.001) },
    uFarShadowMap: { value: createDefaultWhiteDepthStub() },
    uFarShadowMatrix: { value: new THREE.Matrix4() },
    uFar2ShadowMatrix: { value: new THREE.Matrix4() },
    uHasFarShadow: { value: 0 },
    uBiomeBounceColor: { value: new THREE.Color(0.58, 0.34, 0.20) },
    uTexSharpness: { value: 1.0 },
  };
}

export function setCanyonTextureSharpness(
  uniforms: CanyonShaderUniforms,
  quality: TextureQuality
): void {
  uniforms.uTexSharpness.value = quality === 'ultra' ? 1.0 : quality === 'high' ? 0.5 : 0.0;
}

/** How strongly each biome's walls show joints and broken blocks: crystalline rock most, soft clay hardly. */
const WALL_JOINT: Record<CanyonBiomeId, number> = {
  kaibab: 1,
  vermilion: 0.55,
  black_gorge: 0.95,
  bryce: 0.5,
  painted: 0.2,
  marble: 0.4,
  alpine_gorge: 0.85,
  himalaya: 0.95,
};

/**
 * Configures biome-specific geological surface physics (roughness, mineral vein tint, fracture relief)
 * and switches the shared per-biome 512x512 detail height/normal/feature map.
 */
export function setCanyonBiomeMaterial(
  uniforms: CanyonShaderUniforms,
  textures: ProceduralRockTextureSet,
  biomeId: CanyonBiomeId
): void {
  textures.setBiome(biomeId);
  uniforms.uBiomeRockDetail.value = textures.biomeRockDetail.value;
  uniforms.uBiomeSurfaceParams.value.set(9999.0, 0.0, 0.0, 0.0);
  uniforms.uBiomeGeoStyle.value.set(0.0, 0.0, 0.0, 0.0);
  uniforms.uWallJoint.value.set(WALL_JOINT[biomeId], biomeId === 'kaibab' ? 0 : 1);
  switch (biomeId) {
    case 'vermilion':
      // Sweeping aeolian Navajo cross-bedding, rich iron-oxide contrast, fine warm sandstone
      uniforms.uBiomeParams.value.set(1, -0.02, 0.34, 0.72);
      uniforms.uBiomeVeinColor.value.setRGB(0.46, 0.14, 0.07);
      break;
    case 'black_gorge':
      // Fractured columnar basalt with crisper mineral sheen & bright diagonal quartz/pegmatite dikes
      uniforms.uBiomeParams.value.set(2, -0.14, 0.52, 0.92);
      uniforms.uBiomeVeinColor.value.setRGB(0.62, 0.60, 0.58);
      break;
    case 'bryce':
      // Vertical rain-fluted chalky Claron limestone with extra-matte powdery ivory-coral relief. The pale flute
      // colour is kept faint (0.19): fine bright lines at full strength shimmer in motion
      uniforms.uBiomeParams.value.set(3, 0.06, 0.19, 0.76);
      uniforms.uBiomeVeinColor.value.setRGB(0.92, 0.84, 0.72);
      break;
    case 'painted':
      // Desiccated polygonal bentonite mud-cracks ("popcorn clay"), powdery matte finish, softer sandstone joints
      uniforms.uBiomeParams.value.set(4, 0.05, 0.38, 0.70);
      uniforms.uBiomeVeinColor.value.setRGB(0.32, 0.24, 0.22);
      break;
    case 'marble':
      // Water-polished sinuous dolomitic marble with luminous calcite veins & satin specular response
      uniforms.uBiomeParams.value.set(5, -0.18, 0.48, 0.64);
      uniforms.uBiomeVeinColor.value.setRGB(0.84, 0.82, 0.78);
      break;
    case 'alpine_gorge':
      // Pale cleaved Dolomite limestone & alpine granite with lush emerald meadows up to ~620m and snow-capped upper peaks (>640m)
      uniforms.uBiomeParams.value.set(6, -0.08, 0.34, 0.82);
      uniforms.uBiomeVeinColor.value.setRGB(0.24, 0.29, 0.24);
      uniforms.uBiomeSurfaceParams.value.set(640.0, 0.78, 1.0, 0.06);
      uniforms.uBiomeGeoStyle.value.set(0.14, 1.0, 0.85, 0.30);
      break;
    case 'himalaya':
      // High-contrast dark Himalayan gneiss & pale leucogranite sheared at ~35 deg with heavy snowpack & blue glacial ice
      uniforms.uBiomeParams.value.set(7, -0.14, 0.48, 0.94);
      uniforms.uBiomeVeinColor.value.setRGB(0.76, 0.80, 0.86);
      uniforms.uBiomeSurfaceParams.value.set(90.0, 0.94, 0.0, 0.78);
      uniforms.uBiomeGeoStyle.value.set(0.95, 1.0, 1.0, 0.88);
      break;
    case 'kaibab':
    default:
      // Classic stratified Grand Canyon sandstone with iron-oxide seams
      uniforms.uBiomeParams.value.set(0, 0.0, 0.24, 0.62);
      uniforms.uBiomeVeinColor.value.setRGB(0.28, 0.14, 0.08);
      break;
  }
}

export const CANYON_AERIAL_HAZE_PARS = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uHazeCoolColor;
uniform vec3 uHazeWarmColor;
uniform float uHazeDensity;
varying vec3 vCanyonWorldPos;
`;

export const CANYON_AERIAL_HAZE_FRAG = /* glsl */ `
{
  vec3 toFrag = vCanyonWorldPos - cameraPosition;
  float dist = length(toFrag);
  vec3 rayDir = toFrag / max(dist, 0.001);

  // Analytic exponential height-fog integral along view ray: pools cool-gold mist deep in the inner gorge
  // while keeping high rims crisp and near foreground (<26m) razor-clear.
  float yCam = max(cameraPosition.y - 12.0, 0.0);
  float yFrag = max(vCanyonWorldPos.y - 12.0, 0.0);
  float dY = yFrag - yCam;
  float kH = 0.0052;
  float heightIntegral = abs(dY) > 0.5
    ? (exp(-kH * yCam) - exp(-kH * yFrag)) / (kH * dY)
    : exp(-kH * yCam);
  float gorgeBoost = 0.42 + 1.55 * clamp(heightIntegral, 0.0, 1.0);

  float distMask = smoothstep(26.0, 175.0, dist);
  float opticalDepth = dist * uHazeDensity * gorgeBoost * (0.08 + 0.92 * distMask);

  // Spectral Rayleigh + desert dust extinction: shifts distant red rock through dusty mauve into canyon blue
  vec3 transmittance = exp(-opticalDepth * vec3(0.58, 0.84, 1.24));
  transmittance = max(transmittance, vec3(0.16));

  float sunAlign = max(dot(rayDir, normalize(uSunDir)), 0.0);
  float mieGlow = pow(sunAlign, 5.0) * 0.78 + pow(sunAlign, 18.0) * 0.45;
  float lowChasmWarmth = clamp(exp(-yFrag * 0.009) * 0.35, 0.0, 0.35);
  vec3 hazeColor = mix(
    uHazeCoolColor,
    uHazeWarmColor,
    clamp(mieGlow + lowChasmWarmth * (0.30 + 0.70 * sunAlign), 0.0, 1.0)
  );

  outgoingLight = outgoingLight * transmittance + hazeColor * (1.0 - transmittance);
}
`;

/** Shared GLSL for cloud shadows; needs uSunDir declared before it. */
export const CANYON_CLOUD_PARS = /* glsl */ `
uniform float uTime;
${CLOUD_SHADOW_GLSL}
`;

/**
 * 3D altitude-aware Macro Canyon Shadow & Sky-Dome AO probe sampled from the baked DEM ceiling grid.
 * Marches only canyon rims >= 70m away so it never double-shadows with the +-48m DirectionalLight shadow box,
 * while letting high suspension towers, soaring hawks, and big-air riders climb out into direct sun!
 */
export const CANYON_MACRO_PROBE_PARS = /* glsl */ `
uniform sampler2D uMacroLightTex;
uniform vec4 uMacroLightBounds;

vec2 sampleCanyonMacroLight(vec3 worldPos) {
  vec2 uv = (worldPos.xz - uMacroLightBounds.xy) * uMacroLightBounds.zw;
  if (uv.x <= 0.002 || uv.x >= 0.998 || uv.y <= 0.002 || uv.y >= 0.998) {
    return vec2(1.0, 1.0);
  }
  vec4 mp = texture2D(uMacroLightTex, uv);
  if (mp.a < 0.5) return vec2(1.0, 1.0);
  float shadowDef = clamp((mp.r - worldPos.y - 1.5) * mp.g, 0.0, 0.85);
  float skyDef = clamp((mp.b - worldPos.y) * 0.0052, 0.0, 0.48);
  return vec2(1.0 - shadowDef, 1.0 - skyDef);
}
`;

export const CANYON_FAR_SHADOW_PARS = /* glsl */ `
uniform sampler2D uFarShadowMap;
uniform mat4 uFarShadowMatrix;
uniform mat4 uFar2ShadowMatrix;
uniform float uHasFarShadow;

float sampleCanyonAtlasTile(vec3 sc, float minU, float maxU, float refBias, float filterRadius) {
  float edgeX = smoothstep(minU + 0.008, minU + 0.036, sc.x) * (1.0 - smoothstep(maxU - 0.036, maxU - 0.008, sc.x));
  float edgeY = smoothstep(0.015, 0.075, sc.y) * (1.0 - smoothstep(0.925, 0.985, sc.y));
  float mask = edgeX * edgeY;
  if (mask <= 0.005 || sc.z <= 0.002 || sc.z >= 0.998) return 1.0;

  vec2 texel = 1.0 / max(vec2(textureSize(uFarShadowMap, 0)), vec2(1.0));
  float refZ = sc.z - refBias;
  // Per-pixel Interleaved Gradient Noise rotates a 6-tap Vogel disk for smooth, band-free penumbrae at lower tap cost
  float ang0 = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 6.2831853;
  float lit = 0.0;
  for (int i = 0; i < 6; i++) {
    float r = sqrt((float(i) + 0.5) / 6.0) * filterRadius;
    float a = ang0 + float(i) * 2.39996323;
    vec2 tapUv = sc.xy + vec2(cos(a), sin(a)) * (r * texel);
    tapUv.x = clamp(tapUv.x, minU + 0.001, maxU - 0.001);
    tapUv.y = clamp(tapUv.y, 0.001, 0.999);
    lit += refZ <= texture2D(uFarShadowMap, tapUv).r ? 1.0 : 0.0;
  }
  float vis = mix(0.12, 1.0, lit * (1.0 / 6.0));
  return mix(1.0, vis, mask);
}

float sampleCanyonFarShadow(vec3 biasedWorldPos, float camDist) {
  if (uHasFarShadow < 0.5 || camDist < 32.0 || camDist > 520.0) return 1.0;

  // Seamless 3-cascade handoff: Near (0..42m) -> Mid (34..162m) -> Far (140..515m) -> Baked DEM (>480m)
  float midWeight = smoothstep(32.0, 44.0, camDist) * (1.0 - smoothstep(138.0, 162.0, camDist));
  float farWeight = smoothstep(134.0, 160.0, camDist) * (1.0 - smoothstep(455.0, 515.0, camDist));
  float totalW = midWeight + farWeight;
  if (totalW <= 0.005) return 1.0;

  float visAccum = 0.0;
  if (midWeight > 0.005) {
    vec4 scMid = uFarShadowMatrix * vec4(biasedWorldPos, 1.0);
    float midVis = sampleCanyonAtlasTile(scMid.xyz, 0.0, 0.5, 0.00058, 1.9);
    visAccum += midVis * midWeight;
  }
  if (farWeight > 0.005) {
    vec4 scFar = uFar2ShadowMatrix * vec4(biasedWorldPos, 1.0);
    float farVis = sampleCanyonAtlasTile(scFar.xyz, 0.5, 1.0, 0.00088, 2.4);
    visAccum += farVis * farWeight;
  }
  float blended = visAccum / totalW;
  return mix(1.0, blended, min(1.0, totalW));
}
`;

/**
 * Injects world-space position, cloud shadows, macro DEM gorge shadow probes, and spectral desert aerial perspective
 * into MeshStandardMaterial / MeshPhysicalMaterial (timber bridges, props, targets, bandits, cables).
 */
export function applyCanyonAerialHaze(
  material: THREE.MeshStandardMaterial,
  uniforms: CanyonShaderUniforms,
  _cacheKeySuffix = 'canyon-haze'
): void {
  // Constant GLSL program cache key lets bridges, props, targets, barrels & bandits share compiled PBR programs!
  material.customProgramCacheKey = () => 'canyon-haze-mp1';
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uSunDir = uniforms.uSunDir;
    shader.uniforms.uHazeCoolColor = uniforms.uHazeCoolColor;
    shader.uniforms.uHazeWarmColor = uniforms.uHazeWarmColor;
    shader.uniforms.uHazeDensity = uniforms.uHazeDensity;
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uCloudSunScale = uniforms.uCloudSunScale;
    shader.uniforms.uCloudShadowStrength = uniforms.uCloudShadowStrength ?? { value: 0.62 };
    shader.uniforms.uWetness = uniforms.uWetness ?? { value: 0 };
    shader.uniforms.uFarShadowMap =
      uniforms.uFarShadowMap ?? { value: createDefaultWhiteDepthStub() };
    shader.uniforms.uFarShadowMatrix =
      uniforms.uFarShadowMatrix ?? { value: new THREE.Matrix4() };
    shader.uniforms.uFar2ShadowMatrix =
      uniforms.uFar2ShadowMatrix ?? { value: new THREE.Matrix4() };
    shader.uniforms.uHasFarShadow = uniforms.uHasFarShadow ?? { value: 0 };
    shader.uniforms.uMacroLightTex =
      uniforms.uMacroLightTex ?? { value: createDefaultMacroLightTexture() };
    shader.uniforms.uMacroLightBounds =
      uniforms.uMacroLightBounds ?? { value: new THREE.Vector4(0, 0, 0.001, 0.001) };
    shader.uniforms.uBiomeBounceColor =
      uniforms.uBiomeBounceColor ?? { value: new THREE.Color(0.58, 0.34, 0.20) };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vCanyonWorldPos;`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vec4 canyonWp = vec4( transformed, 1.0 );
        #ifdef USE_INSTANCING
          canyonWp = instanceMatrix * canyonWp;
        #endif
        canyonWp = modelMatrix * canyonWp;
        vCanyonWorldPos = canyonWp.xyz;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uBiomeBounceColor;
        ${CANYON_AERIAL_HAZE_PARS}
        ${CANYON_CLOUD_PARS}
        ${CANYON_MACRO_PROBE_PARS}
        ${CANYON_FAR_SHADOW_PARS}`
      )
      .replace('#include <lights_fragment_begin>', LIGHTS_BEGIN_SPLIT_PT)
      .replace(
        '#include <aomap_fragment>',
        `#include <aomap_fragment>
        {
          float cloudSun = canyonCloudSunFactor(vCanyonWorldPos);
          vec2 macroLit = sampleCanyonMacroLight(vCanyonWorldPos);
          float farVis = sampleCanyonFarShadow(vCanyonWorldPos + vec3(0.0, 0.34, 0.0), length(vCanyonWorldPos - cameraPosition));
          float sunVis = min(macroLit.x, farVis);
          float directVis = cloudSun * sunVis;
          vec3 sunDiff = max(vec3(0.0), reflectedLight.directDiffuse - canyonPtDirectDiff);
          vec3 sunSpec = max(vec3(0.0), reflectedLight.directSpecular - canyonPtDirectSpec);
          reflectedLight.directDiffuse = canyonPtDirectDiff + sunDiff * directVis;
          reflectedLight.directSpecular = canyonPtDirectSpec + sunSpec * directVis;
          reflectedLight.indirectDiffuse *= macroLit.y;
          reflectedLight.indirectSpecular *= macroLit.y;
          // Biome-matched canyon-wall bounce light inside deep gorge shadows
          reflectedLight.indirectDiffuse += diffuseColor.rgb * (uBiomeBounceColor * 1.65) * ((1.0 - sunVis) * 0.22 * macroLit.y);
        }`
      )
      .replace(
        '#include <opaque_fragment>',
        `${CANYON_AERIAL_HAZE_FRAG}
        #include <opaque_fragment>`
      );
  };
}

/**
 * Injects desert wind sway, optional canopy normal softening, per-instance DEM canyon shadow continuity,
 * botanical color/dryness variation, root contact AO, backlit sun translucency, cloud shadows, and aerial haze.
 */
export function applyCanyonFoliageShader(
  material: THREE.MeshStandardMaterial,
  uniforms: CanyonShaderUniforms,
  swayAmp: number,
  translucencyTint: THREE.Color,
  cacheKeySuffix: string,
  options: { normalUpBlend?: number; useInstLit?: boolean; tintVariance?: number; heightScale?: number; crownNormals?: boolean } = {}
): void {
  const normalUpBlend = options.normalUpBlend ?? 0.42;
  const useInstLit = options.useInstLit ?? false;
  const tintVariance = options.tintVariance ?? 0.16;
  const heightScale = Math.max(0.5, options.heightScale ?? 1.0);

  // Match the rock's muted sky reflections; at full strength the blue sky IBL turns plants teal
  material.envMapIntensity = 0.35;
  material.customProgramCacheKey = () => `${cacheKeySuffix}-v5`;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uSunDir = uniforms.uSunDir;
    shader.uniforms.uHazeCoolColor = uniforms.uHazeCoolColor;
    shader.uniforms.uHazeWarmColor = uniforms.uHazeWarmColor;
    shader.uniforms.uHazeDensity = uniforms.uHazeDensity;
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uCloudSunScale = uniforms.uCloudSunScale;
    shader.uniforms.uCloudShadowStrength = uniforms.uCloudShadowStrength ?? { value: 0.62 };
    shader.uniforms.uWetness = uniforms.uWetness ?? { value: 0 };
    shader.uniforms.uBiomeBounceColor =
      uniforms.uBiomeBounceColor ?? { value: new THREE.Color(0.58, 0.34, 0.20) };
    shader.uniforms.uFoliageTransCol = { value: translucencyTint };

    const litAttrDecl = useInstLit ? 'attribute vec2 aInstLit;' : '';
    const litAssign = useInstLit ? 'vInstLit = aInstLit;' : 'vInstLit = vec2(0.0, 0.0);';

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime;
        ${litAttrDecl}
        varying vec3 vCanyonWorldPos;
        varying float vTipMask;
        varying float vRootAO;
        varying vec2 vInstLit;
        varying float vPlantSeed;`
      )
      .replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
        objectNormal = normalize(mix(objectNormal, vec3(0.0, 1.0, 0.0), ${normalUpBlend.toFixed(3)}));`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vTipMask = clamp((position.y / ${heightScale.toFixed(3)}) * 1.15, 0.0, 1.0);
        vRootAO = mix(0.46, 1.0, smoothstep(-0.02, ${(0.24 * heightScale).toFixed(3)}, position.y));
        ${litAssign}
        {
          vec4 instOrigin = vec4(0.0, 0.0, 0.0, 1.0);
          #ifdef USE_INSTANCING
            instOrigin = instanceMatrix * instOrigin;
          #endif
          instOrigin = modelMatrix * instOrigin;
          vPlantSeed = fract(sin(dot(instOrigin.xz, vec2(12.9898, 78.233))) * 43758.5453);
          float gust = sin(uTime * 2.15 + instOrigin.x * 0.37 + instOrigin.z * 0.29 + position.x * 1.6)
                     + 0.45 * sin(uTime * 3.85 - instOrigin.z * 0.51 + position.z * 1.9);
          float bend = vTipMask * vTipMask * ${swayAmp.toFixed(4)};
          transformed.x += gust * bend;
          transformed.z += gust * bend * 0.55;
        }`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vec4 canyonWp = vec4( transformed, 1.0 );
        #ifdef USE_INSTANCING
          canyonWp = instanceMatrix * canyonWp;
        #endif
        canyonWp = modelMatrix * canyonWp;
        vCanyonWorldPos = canyonWp.xyz;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uFoliageTransCol;
        uniform vec3 uBiomeBounceColor;
        varying float vTipMask;
        varying float vRootAO;
        varying vec2 vInstLit;
        varying float vPlantSeed;
        ${CANYON_AERIAL_HAZE_PARS}
        ${CANYON_CLOUD_PARS}`
      )
      .replace('#include <lights_fragment_begin>', LIGHTS_BEGIN_SPLIT_PT)
      .replace(
        '#include <normal_fragment_begin>',
        // Crown-shaped normals already face out of the tree: keep them as they are on the backs of cards
        options.crownNormals
          ? THREE.ShaderChunk.normal_fragment_begin.replace(
              'float faceDirection = gl_FrontFacing ? 1.0 : - 1.0;',
              'const float faceDirection = 1.0;'
            )
          : '#include <normal_fragment_begin>'
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          // Subtle natural per-plant dryness & sun-bleach botanical tint variation (kills clone uniformity)
          vec3 dryTint = vec3(1.0 + ${(tintVariance * 0.75).toFixed(3)}, 1.0 + ${(tintVariance * 0.15).toFixed(3)}, 1.0 - ${(tintVariance * 0.65).toFixed(3)});
          vec3 oliveTint = vec3(1.0 - ${(tintVariance * 0.20).toFixed(3)}, 1.0 + ${(tintVariance * 0.12).toFixed(3)}, 1.0 - ${(tintVariance * 0.45).toFixed(3)});
          diffuseColor.rgb *= mix(oliveTint, dryTint, vPlantSeed);
          diffuseColor.rgb *= mix(0.84, 1.12, fract(vPlantSeed * 7.31));
        }`
      )
      .replace(
        '#include <aomap_fragment>',
        `#include <aomap_fragment>
        {
          float cloudSun = canyonCloudSunFactor(vCanyonWorldPos);
          float cloudSunRaw = canyonCloudSunRaw(vCanyonWorldPos);
          float macroSunVis = 1.0 - clamp(vInstLit.x, 0.0, 0.86);
          float macroSkyVis = 1.0 - clamp(vInstLit.y, 0.0, 0.58);
          float sunFactor = cloudSun * macroSunVis;

          vec3 sunDiff = max(vec3(0.0), reflectedLight.directDiffuse - canyonPtDirectDiff);
          vec3 sunSpec = max(vec3(0.0), reflectedLight.directSpecular - canyonPtDirectSpec);
          reflectedLight.directDiffuse =
            canyonPtDirectDiff * mix(0.65, 1.0, vRootAO) +
            sunDiff * (sunFactor * mix(0.65, 1.0, vRootAO));
          reflectedLight.directSpecular =
            canyonPtDirectSpec * vRootAO +
            sunSpec * (sunFactor * vRootAO);
          reflectedLight.indirectDiffuse *= vRootAO * macroSkyVis;
          reflectedLight.indirectSpecular *= vRootAO * macroSkyVis;
          // Biome-matched light bounced off sunlit dirt & cliffs, so shaded leaves read natural across all biomes
          vec3 foliageBounce = mix(vec3(0.66, 0.62, 0.54), uBiomeBounceColor * 1.65, 0.72);
          reflectedLight.indirectDiffuse += diffuseColor.rgb * foliageBounce * (0.20 * vRootAO * macroSkyVis);

          vec3 viewRay = normalize(vCanyonWorldPos - cameraPosition);
          float backLit = pow(max(dot(viewRay, normalize(uSunDir)), 0.0), 3.6);
          reflectedLight.directDiffuse += diffuseColor.rgb * uFoliageTransCol * backLit * vTipMask * 0.78 * (cloudSunRaw * macroSunVis);
        }`
      )
      .replace(
        '#include <opaque_fragment>',
        `${CANYON_AERIAL_HAZE_FRAG}
        #include <opaque_fragment>`
      );
  };
}

const GLSL_TRIPLANAR_LIB = /* glsl */ `
${CANYON_STRATA_COORD_GLSL}
${CANYON_STRATA_FACIES_GLSL}

// Weight of the Ultra/High texture sharpening (gradient scale, negative LOD bias). The canyon rock fragment sets it
// to fade out by 150 m, so a sharpened mip does not keep the photo's fine stripes on distant walls.
float canyonNearSharp = 1.0;

float canyonHash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

vec2 canyonHash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

float canyonNoise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(canyonHash21(i), canyonHash21(i + vec2(1.0, 0.0)), f.x),
    mix(canyonHash21(i + vec2(0.0, 1.0)), canyonHash21(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

float canyonFbm2(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 3; i++) {
    v += a * canyonNoise2(p);
    p = p * 2.07 + vec2(13.1, 7.7);
    a *= 0.5;
  }
  return v / 0.875;
}

// Integer-hashed value noise (the facies lattice hash): exact on any GPU, cells kept positive by the callers' offsets
float canyonValueNoiseU(vec2 p) {
  vec2 i = floor(p);
  vec2 f = p - i;
  vec2 u = f * f * (3.0 - 2.0 * f);
  uvec2 c = uvec2(i);
  return mix(
    mix(canyonFaciesHash(c), canyonFaciesHash(c + uvec2(1u, 0u)), u.x),
    mix(canyonFaciesHash(c + uvec2(0u, 1u)), canyonFaciesHash(c + uvec2(1u, 1u)), u.x),
    u.y
  );
}

// Broad weathering tone (iron-stained pockets vs sun-bleached zones) at a world position: a 2-octave ~100 m value
// fbm plus a ~300 m octave, rising slowly with height, centred on 0.5 with a spread (sd ~0.16) matched to the old
// 3-octave macroWeather fbm. Every rock mesh (terrain, arches, ramps, tunnels, formations, prop rocks, far mesas)
// evaluates this same field, so their tones agree where they meet. 3 value noises.
/** Fractal noise laid on the face it shades (w: triplanar weights): plan-view noise runs down steep walls as streaks. */
float canyonFaceFbm(vec3 p, vec3 w) {
  float n = 0.0;
  if (w.x > 0.04) n += w.x * canyonFbm2(p.zy + 3.7);
  if (w.y > 0.04) n += w.y * canyonFbm2(p.xz);
  if (w.z > 0.04) n += w.z * canyonFbm2(p.xy + 8.3);
  return n / max(step(0.04, w.x) * w.x + step(0.04, w.y) * w.y + step(0.04, w.z) * w.z, 1e-3);
}
float canyonWallTone(vec3 w) {
  vec2 p = vec2(w.x * 0.010 + w.y * 0.008 + 1201.7, w.z * 0.010 + 1187.3);
  float f = (canyonValueNoiseU(p) + 0.5 * canyonValueNoiseU(p * 2.07 + vec2(13.1, 7.7))) * (1.0 / 1.5);
  float q = canyonValueNoiseU(vec2(w.x * 0.0033 + w.y * 0.0026 + 1307.9, w.z * 0.0033 + 1311.1));
  return 0.5 + ((f - 0.5) * 0.57 + (q - 0.5) * 0.36) * (1.0 / 0.74);
}

vec3 blendWhiteout(vec3 n1, vec3 n2) {
  return normalize(vec3(n1.xy + n2.xy, n1.z * n2.z));
}

// Rotated top-down UV frame so caprock/slickrock textures never align with canyon axes
const mat2 CANYON_TOP_ROT = mat2(0.7986, 0.6018, -0.6018, 0.7986);
// Coprime secondary UV rotation for anti-tiling blend
const mat2 CANYON_ANTI_ROT = mat2(0.9397, -0.3420, 0.3420, 0.9397);

#ifndef CANYON_MOBILE_LITE
// --- SEAMLESS HEX-TRIANGLE STOCHASTIC ANTI-TILING (Heitz & Deliot — Desktop Tier) ---
// Breaks all repeating wallpaper grids across 100m+ canyon walls while keeping horizontal strata level
// and rock cracks razor-sharp via gradient-preserving textureGrad() + power-sharpened barycentric weights.
void hexTileCoords(vec2 uv, out vec2 v1, out vec2 v2, out vec2 v3, out vec3 w) {
  vec2 skewed = mat2(1.0, 0.0, -0.57735027, 1.15470054) * (uv * 1.12);
  vec2 baseId = floor(skewed);
  vec2 f = fract(skewed);
  if (f.x > f.y) {
    v1 = baseId;
    v2 = baseId + vec2(1.0, 0.0);
    v3 = baseId + vec2(1.0, 1.0);
    w = vec3(1.0 - f.x, f.x - f.y, f.y);
  } else {
    v1 = baseId;
    v2 = baseId + vec2(0.0, 1.0);
    v3 = baseId + vec2(1.0, 1.0);
    w = vec3(1.0 - f.y, f.y - f.x, f.x);
  }
  // Fast power-4 sharpening (replaces dynamic pow()) + top-2 culling to skip the 3rd hex vertex (~33% fewer fetches)
  vec3 w2 = max(w, vec3(0.0));
  w2 = w2 * w2;
  w = w2 * w2;
  w /= max(w.x + w.y + w.z, 1e-5);
}

vec3 topTwoHexWeights(vec3 w) {
  vec3 wAct = step(vec3(0.03), w) * w;
  if (wAct.x > 0.0 && wAct.y > 0.0 && wAct.z > 0.0) {
    if (wAct.x <= wAct.y && wAct.x <= wAct.z) wAct.x = 0.0;
    else if (wAct.y <= wAct.z) wAct.y = 0.0;
    else wAct.z = 0.0;
  }
  return wAct / max(wAct.x + wAct.y + wAct.z, 1e-5);
}

vec4 sampleHexRGBA(sampler2D tex, vec2 uv, vec2 duvdx, vec2 duvdy) {
  vec2 v1, v2, v3;
  vec3 w;
  hexTileCoords(uv, v1, v2, v3, w);
  vec3 wAct = topTwoHexWeights(w);

  vec4 res = vec4(0.0);
  if (wAct.x > 0.0) {
    vec2 h1 = canyonHash22(v1);
    float f1 = step(0.5, fract(h1.x * 13.7)) * 2.0 - 1.0;
    float s1 = 0.88 + fract(h1.y * 19.3) * 0.24;
    res += textureGrad(tex, vec2(uv.x * f1, uv.y) * s1 + h1, vec2(duvdx.x * f1, duvdx.y) * s1, vec2(duvdy.x * f1, duvdy.y) * s1) * wAct.x;
  }
  if (wAct.y > 0.0) {
    vec2 h2 = canyonHash22(v2);
    float f2 = step(0.5, fract(h2.x * 13.7)) * 2.0 - 1.0;
    float s2 = 0.88 + fract(h2.y * 19.3) * 0.24;
    res += textureGrad(tex, vec2(uv.x * f2, uv.y) * s2 + h2, vec2(duvdx.x * f2, duvdx.y) * s2, vec2(duvdy.x * f2, duvdy.y) * s2) * wAct.y;
  }
  if (wAct.z > 0.0) {
    vec2 h3 = canyonHash22(v3);
    float f3 = step(0.5, fract(h3.x * 13.7)) * 2.0 - 1.0;
    float s3 = 0.88 + fract(h3.y * 19.3) * 0.24;
    res += textureGrad(tex, vec2(uv.x * f3, uv.y) * s3 + h3, vec2(duvdx.x * f3, duvdx.y) * s3, vec2(duvdy.x * f3, duvdy.y) * s3) * wAct.z;
  }
  return res;
}

vec2 sampleHexNormalXY(sampler2D tex, vec2 uv, vec2 duvdx, vec2 duvdy) {
  vec2 v1, v2, v3;
  vec3 w;
  hexTileCoords(uv, v1, v2, v3, w);
  vec3 wAct = topTwoHexWeights(w);

  vec2 res = vec2(0.0);
  if (wAct.x > 0.0) {
    vec2 h1 = canyonHash22(v1);
    float f1 = step(0.5, fract(h1.x * 13.7)) * 2.0 - 1.0;
    float s1 = 0.88 + fract(h1.y * 19.3) * 0.24;
    vec2 n1 = textureGrad(tex, vec2(uv.x * f1, uv.y) * s1 + h1, vec2(duvdx.x * f1, duvdx.y) * s1, vec2(duvdy.x * f1, duvdy.y) * s1).xy * 2.0 - 1.0;
    n1.x *= f1;
    res += n1 * wAct.x;
  }
  if (wAct.y > 0.0) {
    vec2 h2 = canyonHash22(v2);
    float f2 = step(0.5, fract(h2.x * 13.7)) * 2.0 - 1.0;
    float s2 = 0.88 + fract(h2.y * 19.3) * 0.24;
    vec2 n2 = textureGrad(tex, vec2(uv.x * f2, uv.y) * s2 + h2, vec2(duvdx.x * f2, duvdx.y) * s2, vec2(duvdy.x * f2, duvdy.y) * s2).xy * 2.0 - 1.0;
    n2.x *= f2;
    res += n2 * wAct.y;
  }
  if (wAct.z > 0.0) {
    vec2 h3 = canyonHash22(v3);
    float f3 = step(0.5, fract(h3.x * 13.7)) * 2.0 - 1.0;
    float s3 = 0.88 + fract(h3.y * 19.3) * 0.24;
    vec2 n3 = textureGrad(tex, vec2(uv.x * f3, uv.y) * s3 + h3, vec2(duvdx.x * f3, duvdx.y) * s3, vec2(duvdy.x * f3, duvdy.y) * s3).xy * 2.0 - 1.0;
    n3.x *= f3;
    res += n3 * wAct.z;
  }
  return res;
}

// Unified single-pass Hex PBR sampler: computes hex lattice coordinates, vertex hashes & transformed gradients ONCE
// across Albedo + ARM + Normal maps while skipping near-zero barycentric taps (<0.4% weight).
void sampleHexPBR(
  sampler2D texDiff,
  sampler2D texArm,
  sampler2D texNor,
  vec2 uv,
  vec2 duvdx,
  vec2 duvdy,
  out vec3 outCol,
  out vec2 outArm,
  out vec2 outNor
) {
  vec2 v1, v2, v3;
  vec3 w;
  hexTileCoords(uv, v1, v2, v3, w);
  vec3 wAct = topTwoHexWeights(w);

  outCol = vec3(0.0);
  outArm = vec2(0.0);
  outNor = vec2(0.0);

  if (wAct.x > 0.0) {
    vec2 h1 = canyonHash22(v1);
    float f1 = step(0.5, fract(h1.x * 13.7)) * 2.0 - 1.0;
    float s1 = 0.88 + fract(h1.y * 19.3) * 0.24;
    vec2 uv1 = vec2(uv.x * f1, uv.y) * s1 + h1;
    vec2 dx1 = vec2(duvdx.x * f1, duvdx.y) * s1;
    vec2 dy1 = vec2(duvdy.x * f1, duvdy.y) * s1;
    outCol += textureGrad(texDiff, uv1, dx1, dy1).rgb * wAct.x;
    outArm += textureGrad(texArm, uv1, dx1, dy1).rg * wAct.x;
    vec2 n1 = textureGrad(texNor, uv1, dx1, dy1).xy * 2.0 - 1.0;
    n1.x *= f1;
    outNor += n1 * wAct.x;
  }
  if (wAct.y > 0.0) {
    vec2 h2 = canyonHash22(v2);
    float f2 = step(0.5, fract(h2.x * 13.7)) * 2.0 - 1.0;
    float s2 = 0.88 + fract(h2.y * 19.3) * 0.24;
    vec2 uv2 = vec2(uv.x * f2, uv.y) * s2 + h2;
    vec2 dx2 = vec2(duvdx.x * f2, duvdx.y) * s2;
    vec2 dy2 = vec2(duvdy.x * f2, duvdy.y) * s2;
    outCol += textureGrad(texDiff, uv2, dx2, dy2).rgb * wAct.y;
    outArm += textureGrad(texArm, uv2, dx2, dy2).rg * wAct.y;
    vec2 n2 = textureGrad(texNor, uv2, dx2, dy2).xy * 2.0 - 1.0;
    n2.x *= f2;
    outNor += n2 * wAct.y;
  }
  if (wAct.z > 0.0) {
    vec2 h3 = canyonHash22(v3);
    float f3 = step(0.5, fract(h3.x * 13.7)) * 2.0 - 1.0;
    float s3 = 0.88 + fract(h3.y * 19.3) * 0.24;
    vec2 uv3 = vec2(uv.x * f3, uv.y) * s3 + h3;
    vec2 dx3 = vec2(duvdx.x * f3, duvdx.y) * s3;
    vec2 dy3 = vec2(duvdy.x * f3, duvdy.y) * s3;
    outCol += textureGrad(texDiff, uv3, dx3, dy3).rgb * wAct.z;
    outArm += textureGrad(texArm, uv3, dx3, dy3).rg * wAct.z;
    vec2 n3 = textureGrad(texNor, uv3, dx3, dy3).xy * 2.0 - 1.0;
    n3.x *= f3;
    outNor += n3 * wAct.z;
  }
}

void sampleHexAlbedoNormal(
  sampler2D texDiff,
  sampler2D texNor,
  vec2 uv,
  vec2 duvdx,
  vec2 duvdy,
  out vec3 outCol,
  out vec2 outNor
) {
  vec2 v1, v2, v3;
  vec3 w;
  hexTileCoords(uv, v1, v2, v3, w);
  vec3 wAct = topTwoHexWeights(w);

  outCol = vec3(0.0);
  outNor = vec2(0.0);

  if (wAct.x > 0.0) {
    vec2 h1 = canyonHash22(v1);
    float f1 = step(0.5, fract(h1.x * 13.7)) * 2.0 - 1.0;
    float s1 = 0.88 + fract(h1.y * 19.3) * 0.24;
    vec2 uv1 = vec2(uv.x * f1, uv.y) * s1 + h1;
    vec2 dx1 = vec2(duvdx.x * f1, duvdx.y) * s1;
    vec2 dy1 = vec2(duvdy.x * f1, duvdy.y) * s1;
    outCol += textureGrad(texDiff, uv1, dx1, dy1).rgb * wAct.x;
    vec2 n1 = textureGrad(texNor, uv1, dx1, dy1).xy * 2.0 - 1.0;
    n1.x *= f1;
    outNor += n1 * wAct.x;
  }
  if (wAct.y > 0.0) {
    vec2 h2 = canyonHash22(v2);
    float f2 = step(0.5, fract(h2.x * 13.7)) * 2.0 - 1.0;
    float s2 = 0.88 + fract(h2.y * 19.3) * 0.24;
    vec2 uv2 = vec2(uv.x * f2, uv.y) * s2 + h2;
    vec2 dx2 = vec2(duvdx.x * f2, duvdx.y) * s2;
    vec2 dy2 = vec2(duvdy.x * f2, duvdy.y) * s2;
    outCol += textureGrad(texDiff, uv2, dx2, dy2).rgb * wAct.y;
    vec2 n2 = textureGrad(texNor, uv2, dx2, dy2).xy * 2.0 - 1.0;
    n2.x *= f2;
    outNor += n2 * wAct.y;
  }
  if (wAct.z > 0.0) {
    vec2 h3 = canyonHash22(v3);
    float f3 = step(0.5, fract(h3.x * 13.7)) * 2.0 - 1.0;
    float s3 = 0.88 + fract(h3.y * 19.3) * 0.24;
    vec2 uv3 = vec2(uv.x * f3, uv.y) * s3 + h3;
    vec2 dx3 = vec2(duvdx.x * f3, duvdx.y) * s3;
    vec2 dy3 = vec2(duvdy.x * f3, duvdy.y) * s3;
    outCol += textureGrad(texDiff, uv3, dx3, dy3).rgb * wAct.z;
    vec2 n3 = textureGrad(texNor, uv3, dx3, dy3).xy * 2.0 - 1.0;
    n3.x *= f3;
    outNor += n3 * wAct.z;
  }
}

// Biome detail anti-tiling: hex cells with their own offset and a u-mirror, but no rotation and no scale change,
// so layered content stays level (beds, laminae) and upright (flutes). The normal's x is un-mirrored; the
// dominant cell's transformed uv, mirror sign and height are kept for the sun micro-shadow taps.
void bioHexTap(
  sampler2DArray tex, vec2 uv, vec2 dx, vec2 dy, vec2 cell, float wt,
  inout vec4 res, inout float best, inout vec2 domUv, inout float domF, inout float domH
) {
  if (wt <= 0.0) return;
  vec2 h = canyonHash22(cell + vec2(37.0, 11.0));
  float f = step(0.5, fract(h.x * 13.7)) * 2.0 - 1.0;
  vec2 tuv = vec2(uv.x * f, uv.y) + h;
  vec4 s = textureGrad(tex, vec3(tuv, 0.0), vec2(dx.x * f, dx.y), vec2(dy.x * f, dy.y));
  if (wt > best) { best = wt; domUv = tuv; domF = f; domH = s.b; }
  s.r = f > 0.0 ? s.r : 1.0 - s.r;
  res += s * wt;
}

vec4 sampleBioHex(sampler2DArray tex, vec2 uv, vec2 dx, vec2 dy, out vec2 domUv, out float domF, out float domH) {
  vec2 v1, v2, v3;
  vec3 w;
  hexTileCoords(uv, v1, v2, v3, w);
  vec3 wAct = topTwoHexWeights(w);
  vec4 res = vec4(0.0);
  float best = -1.0;
  domUv = uv;
  domF = 1.0;
  domH = 0.5;
  bioHexTap(tex, uv, dx, dy, v1, wAct.x, res, best, domUv, domF, domH);
  bioHexTap(tex, uv, dx, dy, v2, wAct.y, res, best, domUv, domF, domH);
  bioHexTap(tex, uv, dx, dy, v3, wAct.z, res, best, domUv, domF, domH);
  return res;
}

// Jointed-block map on a wall: x = metres along, y = metres up the strata (both already scaled to tiles). Every tile row
// slides sideways by its own hash and every other one is mirrored; the row seam is a bed contact, so nothing shows.
vec4 wallBlockTap(sampler2DArray tex, vec2 uv, vec2 dx, vec2 dy, float salt) {
  float row = floor(uv.y);
  vec2 h = canyonHash22(vec2(row, salt));
  float f = h.y < 0.5 ? -1.0 : 1.0;
  vec4 s = textureGrad(tex, vec3(uv.x * f + h.x, uv.y, uWallJoint.y), vec2(dx.x * f, dx.y), vec2(dy.x * f, dy.y));
  if (f < 0.0) s.r = 1.0 - s.r;
  return s;
}

// Cap desktop triplanar hex sampling to the top-2 dominant axes (~33% fewer texture fetches on 45-deg cliff bevels)
vec3 topTwoTriWeights(vec3 triW) {
  vec3 actW = step(vec3(0.045), triW) * triW;
  if (actW.x > 0.0 && actW.y > 0.0 && actW.z > 0.0) {
    if (actW.x <= actW.y && actW.x <= actW.z) actW.x = 0.0;
    else if (actW.y <= actW.z) actW.y = 0.0;
    else actW.z = 0.0;
  }
  return actW / max(actW.x + actW.y + actW.z, 1e-5);
}

void sampleTriplanarHexPBR(
  sampler2D diffSide,
  sampler2D diffTop,
  sampler2D armSide,
  sampler2D armTop,
  sampler2D norSide,
  sampler2D norTop,
  vec3 wPos,
  vec3 triW,
  float scale,
  out vec3 outCol,
  out vec2 outArm,
  out vec3 outOffW
) {
  vec2 uvX = wPos.zy * scale;
  vec2 uvY = (CANYON_TOP_ROT * wPos.xz) * (scale * 0.88) + vec2(0.31, 0.17);
  vec2 uvZ = wPos.xy * scale;
  float gradScale = mix(1.0, 0.80, uTexSharpness * canyonNearSharp);
  vec2 dxX = dFdx(uvX) * gradScale, dyX = dFdy(uvX) * gradScale;
  vec2 dxY = dFdx(uvY) * gradScale, dyY = dFdy(uvY) * gradScale;
  vec2 dxZ = dFdx(uvZ) * gradScale, dyZ = dFdy(uvZ) * gradScale;

  vec3 actW = topTwoTriWeights(triW);

  outCol = vec3(0.0);
  outArm = vec2(0.0);
  outOffW = vec3(0.0);

  if (actW.x > 0.0) {
    vec3 cx; vec2 ax; vec2 nx;
    sampleHexPBR(diffSide, armSide, norSide, uvX, dxX, dyX, cx, ax, nx);
    outCol += cx * actW.x;
    outArm += ax * actW.x;
    outOffW += vec3(0.0, nx.y, nx.x) * actW.x;
  }
  if (actW.y > 0.0) {
    vec3 cy; vec2 ay; vec2 ny;
    sampleHexPBR(diffTop, armTop, norTop, uvY, dxY, dyY, cy, ay, ny);
    ny = ny * CANYON_TOP_ROT;
    outCol += cy * actW.y;
    outArm += ay * actW.y;
    outOffW += vec3(ny.x, 0.0, ny.y) * actW.y;
  }
  if (actW.z > 0.0) {
    vec3 cz; vec2 az; vec2 nz;
    sampleHexPBR(diffSide, armSide, norSide, uvZ, dxZ, dyZ, cz, az, nz);
    outCol += cz * actW.z;
    outArm += az * actW.z;
    outOffW += vec3(nz.x, nz.y, 0.0) * actW.z;
  }
}

void sampleTriplanarHexAlbedoNormal(
  sampler2D diffSide,
  sampler2D diffTop,
  sampler2D norSide,
  sampler2D norTop,
  vec3 wPos,
  vec3 triW,
  float scale,
  out vec3 outCol,
  out vec3 outOffW
) {
  vec2 uvX = wPos.zy * scale;
  vec2 uvY = (CANYON_TOP_ROT * wPos.xz) * (scale * 0.88) + vec2(0.31, 0.17);
  vec2 uvZ = wPos.xy * scale;
  float gradScale = mix(1.0, 0.80, uTexSharpness * canyonNearSharp);
  vec2 dxX = dFdx(uvX) * gradScale, dyX = dFdy(uvX) * gradScale;
  vec2 dxY = dFdx(uvY) * gradScale, dyY = dFdy(uvY) * gradScale;
  vec2 dxZ = dFdx(uvZ) * gradScale, dyZ = dFdy(uvZ) * gradScale;

  vec3 actW = topTwoTriWeights(triW);

  outCol = vec3(0.0);
  outOffW = vec3(0.0);

  if (actW.x > 0.0) {
    vec3 cx; vec2 nx;
    sampleHexAlbedoNormal(diffSide, norSide, uvX, dxX, dyX, cx, nx);
    outCol += cx * actW.x;
    outOffW += vec3(0.0, nx.y, nx.x) * actW.x;
  }
  if (actW.y > 0.0) {
    vec3 cy; vec2 ny;
    sampleHexAlbedoNormal(diffTop, norTop, uvY, dxY, dyY, cy, ny);
    ny = ny * CANYON_TOP_ROT;
    outCol += cy * actW.y;
    outOffW += vec3(ny.x, 0.0, ny.y) * actW.y;
  }
  if (actW.z > 0.0) {
    vec3 cz; vec2 nz;
    sampleHexAlbedoNormal(diffSide, norSide, uvZ, dxZ, dyZ, cz, nz);
    outCol += cz * actW.z;
    outOffW += vec3(nz.x, nz.y, 0.0) * actW.z;
  }
}

vec3 sampleTriplanarHexWorldNormalOffset(sampler2D norSide, sampler2D norTop, vec3 wPos, vec3 triW, float scale) {
  vec2 uvX = wPos.zy * scale;
  vec2 uvY = (CANYON_TOP_ROT * wPos.xz) * (scale * 0.88) + vec2(0.31, 0.17);
  vec2 uvZ = wPos.xy * scale;
  float gradScale = mix(1.0, 0.80, uTexSharpness * canyonNearSharp);
  vec2 dxX = dFdx(uvX) * gradScale, dyX = dFdy(uvX) * gradScale;
  vec2 dxY = dFdx(uvY) * gradScale, dyY = dFdy(uvY) * gradScale;
  vec2 dxZ = dFdx(uvZ) * gradScale, dyZ = dFdy(uvZ) * gradScale;

  vec3 actW = topTwoTriWeights(triW);

  vec3 res = vec3(0.0);
  if (actW.x > 0.0) {
    vec2 nx = sampleHexNormalXY(norSide, uvX, dxX, dyX);
    res += vec3(0.0, nx.y, nx.x) * actW.x;
  }
  if (actW.y > 0.0) {
    vec2 ny = sampleHexNormalXY(norTop, uvY, dxY, dyY) * CANYON_TOP_ROT;
    res += vec3(ny.x, 0.0, ny.y) * actW.y;
  }
  if (actW.z > 0.0) {
    vec2 nz = sampleHexNormalXY(norSide, uvZ, dxZ, dyZ);
    res += vec3(nz.x, nz.y, 0.0) * actW.z;
  }
  return res;
}
#endif

vec3 sampleTriplanarAlbedo(sampler2D texSide, sampler2D texTop, vec3 wPos, vec3 triW, float scale) {
  float lodBias = mix(0.0, -0.35, uTexSharpness * canyonNearSharp);
  vec3 sx = texture2D(texSide, wPos.zy * scale, lodBias).rgb;
  vec3 sy = texture2D(texTop, (CANYON_TOP_ROT * wPos.xz) * (scale * 0.88) + vec2(0.31, 0.17), lodBias).rgb;
  vec3 sz = texture2D(texSide, wPos.xy * scale, lodBias).rgb;
  return sx * triW.x + sy * triW.y + sz * triW.z;
}

vec2 sampleTriplanarAoRough(sampler2D armSide, sampler2D armTop, vec3 wPos, vec3 triW, float scale) {
  float lodBias = mix(0.0, -0.35, uTexSharpness * canyonNearSharp);
  vec2 sx = texture2D(armSide, wPos.zy * scale, lodBias).rg;
  vec2 sy = texture2D(armTop, (CANYON_TOP_ROT * wPos.xz) * (scale * 0.88) + vec2(0.31, 0.17), lodBias).rg;
  vec2 sz = texture2D(armSide, wPos.xy * scale, lodBias).rg;
  return sx * triW.x + sy * triW.y + sz * triW.z;
}

vec3 sampleTriplanarWorldNormalOffset(sampler2D norSide, sampler2D norTop, vec3 wPos, vec3 triW, float scale) {
  float lodBias = mix(0.0, -0.35, uTexSharpness * canyonNearSharp);
  vec2 nx = texture2D(norSide, wPos.zy * scale, lodBias).xy * 2.0 - 1.0;
  vec2 ny = (texture2D(norTop, (CANYON_TOP_ROT * wPos.xz) * (scale * 0.88) + vec2(0.31, 0.17), lodBias).xy * 2.0 - 1.0) * CANYON_TOP_ROT;
  vec2 nz = texture2D(norSide, wPos.xy * scale, lodBias).xy * 2.0 - 1.0;

  vec3 offX = vec3(0.0, nx.y, nx.x);
  vec3 offY = vec3(ny.x, 0.0, ny.y);
  vec3 offZ = vec3(nz.x, nz.y, 0.0);
  return offX * triW.x + offY * triW.y + offZ * triW.z;
}
`;

export interface CanyonRockMaterialOptions {
  hasTrailInfo?: boolean;
  isPropRock?: boolean;
  /**
   * Fallen cliff blocks (implies isPropRock): per-instance `aFallenSrc` (x = strata metres, dip included, at the
   * block's centre where it broke off the cliff; yz = tilt of its beds in the block's own frame). The strata colour
   * is read along the block's bed normal from there, so it carries the source cliff's beds, tilted as it rolled.
   */
  isFallenBlock?: boolean;
  isFarHorizon?: boolean;
  keySuffix?: string;
}

/**
 * Next-Gen Photoscanned & Geology-Coupled Canyon Terrain Shader:
 * - 1:1 CPU/GPU coupled stratigraphic column (`uStrataLUT` RGB = formation palette, A = lithological hardness)
 * - Photoscanned Namaqualand sandstone cliff (`cliff_side`), weathered caprock/slickrock (`rock_boulder_dry`),
 *   packed desert hardpan (`dense_sand`), and angular scree colluvium (`sandy_gravel_02`) with coprime anti-tiling
 * - Normal-map horizon self-shadowing (micro-shadows) inside cliff cracks & bedding overhangs
 * - 5-zone trail bed: exposed slickrock slabs, packed hardpan racing line, wind-rippled drift sand,
 *   pebbly scree shoulders, and wet darkened riverbank sandbars
 * - Downslope erosional rills + distant pinyon-juniper / blackbrush shrub speckles + Oren-Nayar rough diffuse
 */
export function createCanyonRockMaterial(
  uniforms: CanyonShaderUniforms,
  options: CanyonRockMaterialOptions = {}
): THREE.MeshStandardMaterial {
  const hasTrailInfo = options.hasTrailInfo ?? true;
  const isFallenBlock = options.isFallenBlock ?? false;
  const isPropRock = (options.isPropRock ?? false) || isFallenBlock;
  const isFarHorizon = options.isFarHorizon ?? false;
  const mobileLite = IS_MOBILE_LITE;
  const suffix = options.keySuffix ?? (isPropRock ? 'prop-rock' : hasTrailInfo ? 'trail' : 'rock');

  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.88,
    metalness: 0.0,
    envMapIntensity: 0.30,
  });

  mat.customProgramCacheKey = () =>
    `canyon-geology-v19-${suffix}-${isFarHorizon ? 'far' : 'near'}-${mobileLite ? 'mob' : 'dsk'}${rockDbg('-dbg')}`;

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uStrataLUT = uniforms.uStrataLUT;
    shader.uniforms.uStrataBeds = uniforms.uStrataBeds;
    shader.uniforms.uStrataMaxY = uniforms.uStrataMaxY ?? { value: STRATA_MAX_ELEVATION };
    shader.uniforms.uStrataFacies = uniforms.uStrataFacies;
    shader.uniforms.uCliffDiff = uniforms.uCliffDiff;
    shader.uniforms.uCliffNor = uniforms.uCliffNor;
    shader.uniforms.uCliffArm = uniforms.uCliffArm;
    shader.uniforms.uCaprockDiff = uniforms.uCaprockDiff;
    shader.uniforms.uCaprockNor = uniforms.uCaprockNor;
    shader.uniforms.uCaprockArm = uniforms.uCaprockArm;
    shader.uniforms.uGravelDiff = uniforms.uGravelDiff;
    shader.uniforms.uGravelNor = uniforms.uGravelNor;
    shader.uniforms.uTrailGravel = uniforms.uTrailGravel;
    shader.uniforms.uBiomeRockDetail = uniforms.uBiomeRockDetail;
    shader.uniforms.uWallJoint = uniforms.uWallJoint;
    shader.uniforms.uBiomeParams = uniforms.uBiomeParams;
    shader.uniforms.uBiomeVeinColor = uniforms.uBiomeVeinColor;
    shader.uniforms.uBiomeSurfaceParams = uniforms.uBiomeSurfaceParams;
    shader.uniforms.uBiomeGeoStyle = uniforms.uBiomeGeoStyle;
    shader.uniforms.uSunDir = uniforms.uSunDir;
    shader.uniforms.uHazeCoolColor = uniforms.uHazeCoolColor;
    shader.uniforms.uHazeWarmColor = uniforms.uHazeWarmColor;
    shader.uniforms.uHazeDensity = uniforms.uHazeDensity;
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uCloudSunScale = uniforms.uCloudSunScale;
    shader.uniforms.uCloudShadowStrength = uniforms.uCloudShadowStrength ?? { value: 0.62 };
    shader.uniforms.uWetness = uniforms.uWetness ?? { value: 0 };
    shader.uniforms.uFarShadowMap =
      uniforms.uFarShadowMap ?? { value: createDefaultWhiteDepthStub() };
    shader.uniforms.uFarShadowMatrix =
      uniforms.uFarShadowMatrix ?? { value: new THREE.Matrix4() };
    shader.uniforms.uFar2ShadowMatrix =
      uniforms.uFar2ShadowMatrix ?? { value: new THREE.Matrix4() };
    shader.uniforms.uHasFarShadow = uniforms.uHasFarShadow ?? { value: 0 };
    shader.uniforms.uBiomeBounceColor =
      uniforms.uBiomeBounceColor ?? { value: new THREE.Color(0.58, 0.34, 0.20) };
    shader.uniforms.uTexSharpness = uniforms.uTexSharpness;
    if (rockDebugEnabled()) shader.uniforms.uRockDbg = ROCK_DEBUG_UNIFORM;

    const trailAttrVert = isPropRock
      ? `attribute float aVertexAO;
         attribute vec4 aInstGeoMeta;${isFallenBlock ? `
         attribute vec4 aFallenSrc;
         varying float vFallenStrataH;` : ''}
         varying vec2 vTrailInfo;
         varying vec3 vGeoMeta;
         varying vec4 vRockExtra;
         varying float vInstSeed;`
      : hasTrailInfo
        ? `// (lateral -1..1, trail mask, wheel-rut amount, 1 + surface); kickers & arches leave .zw at WebGL's default 0, 1
           attribute vec4 aTrailInfo;
           attribute vec3 aGeoMeta;
           attribute vec4 aBounce;
           // Baked wall weathering (worker, normalized bytes): drip source, weathering tone, seep, rim shelter.
           // Every mesh drawn with this material carries it (CanyonGenerator fills neutral (0, 0.5, 0, 1) where none is baked)
           attribute vec4 aWallMeta;
           // Metres in front of the wall smoothed down the canyon (CanyonGenerator, WallFlatten.ts); 0 off the terrain chunks
           attribute float aWallFlat;
           varying vec4 vBounce;
           varying vec4 vWallMeta;
           varying float vWallS;
           varying float vWallFlat;
           varying float vRut;
           varying float vSurface;
           varying vec2 vTrailInfo;
           varying vec3 vGeoMeta;
           varying vec4 vRockExtra;
           varying float vInstSeed;`
        : `varying vec2 vTrailInfo;
           varying vec3 vGeoMeta;
           varying vec4 vRockExtra;
           varying float vInstSeed;`;

    const trailAssignVert = isPropRock
      ? `vTrailInfo = vec2(0.0, 0.0);
         vGeoMeta = vec3(0.0, aInstGeoMeta.x, aInstGeoMeta.y);
         vRockExtra = vec4(aVertexAO, aInstGeoMeta.z, aInstGeoMeta.w, position.y);
         vec3 instOrigin = vec3(0.0);
         #ifdef USE_INSTANCING
           instOrigin = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
         #else
           instOrigin = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
         #endif
         vInstSeed = fract(sin(dot(instOrigin.xz, vec2(12.9898, 78.233))) * 43758.5453);${isFallenBlock ? `
         // Strata metres at this vertex: the source height plus the distance along the block's bed normal (its local
         // (tilt.x, 1, tilt.z) through the instance's cofactor, so non-uniform scale keeps the beds planar)
         #ifdef USE_INSTANCING
           vec3 fbBedN = normalize(mat3(modelMatrix) * (instCof * normalize(vec3(aFallenSrc.y, 1.0, aFallenSrc.z))));
         #else
           vec3 fbBedN = vec3(0.0, 1.0, 0.0);
         #endif
         vFallenStrataH = aFallenSrc.x + dot(canyonWp.xyz - instOrigin, fbBedN);` : ''}`
      : hasTrailInfo
        ? `vTrailInfo = aTrailInfo.xy;
           vRut = aTrailInfo.z;
           vSurface = aTrailInfo.w - 1.0;
           vBounce = aBounce;
           vWallMeta = aWallMeta;
           vWallS = uv.y * 50.0;
           vWallFlat = aWallFlat;
           vGeoMeta = aGeoMeta;
           vRockExtra = vec4(1.0, -999.0, -999.0, 0.0);
           vInstSeed = 0.5;`
        : `vTrailInfo = vec2(0.0, 0.0);
           vGeoMeta = vec3(0.0, 0.0, 0.0);
           vRockExtra = vec4(1.0, -999.0, -999.0, 0.0);
           vInstSeed = 0.5;`;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        ${trailAttrVert}
        varying vec3 vCanyonWorldPos;
        varying vec3 vCanyonWorldNormal;`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vec4 canyonWp = vec4( transformed, 1.0 );
        #ifdef USE_INSTANCING
          canyonWp = instanceMatrix * canyonWp;
        #endif
        canyonWp = modelMatrix * canyonWp;
        vCanyonWorldPos = canyonWp.xyz;

        vec3 canyonWn = objectNormal;
        #ifdef USE_INSTANCING
          // Exact cofactor/adjugate normal matrix so non-uniformly scaled cobbles & boulders never get skewed lighting!
          mat3 instM = mat3( instanceMatrix );
          mat3 instCof = mat3(
            cross( instM[1], instM[2] ),
            cross( instM[2], instM[0] ),
            cross( instM[0], instM[1] )
          );
          canyonWn = instCof * canyonWn;
        #endif
        vCanyonWorldNormal = normalize( mat3( modelMatrix ) * canyonWn );
        ${trailAssignVert}`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        ${mobileLite ? '#define CANYON_MOBILE_LITE 1' : ''}
        ${isPropRock ? '#define CANYON_PROP_ROCK 1' : ''}
        ${isFallenBlock ? '#define CANYON_FALLEN_BLOCK 1\n        varying float vFallenStrataH;' : ''}
        ${hasTrailInfo && !isPropRock ? '#define CANYON_HAS_TRAIL 1' : ''}
        ${isFarHorizon ? '#define CANYON_FAR_MESA 1' : ''}${rockDbg(`
        #define CANYON_ROCK_DEBUG 1
        uniform int uRockDbg;
        #define RDBG(b) ((uRockDbg & (b)) != 0)`)}
        uniform sampler2D uStrataLUT;
        uniform sampler2D uStrataBeds;
        uniform float uStrataMaxY;
        uniform vec2 uStrataFacies;
        uniform sampler2D uCliffDiff;
        uniform sampler2D uCliffNor;
        uniform sampler2D uCliffArm; // .rg = AO + Roughness, .b = packed Cliff Displacement Height!
        uniform sampler2D uCaprockDiff;
        uniform sampler2D uCaprockNor;
        uniform sampler2D uCaprockArm;
        // Mean linear colour of cliff_side_diff_1k.jpg over that of rock_boulder_dry_diff_1k.jpg: tints the caprock
        // grain of the micro layer to the bedded photo's mean on desert side walls (no hue or brightness shift)
        #define CANYON_CAPROCK_TO_CLIFF vec3(0.533, 0.270, 0.127)
        uniform sampler2D uGravelDiff;
        uniform sampler2D uGravelNor;
        uniform vec2 uWallJoint; // strength, layer of uBiomeRockDetail
        uniform sampler2DArray uBiomeRockDetail;
        uniform vec4 uBiomeParams;
        uniform vec3 uBiomeVeinColor;
        uniform vec4 uBiomeSurfaceParams;
        uniform vec4 uBiomeGeoStyle;
        #ifdef CANYON_HAS_TRAIL
          uniform sampler2DArray uTrailGravel; // layer 0 = normal + height, layer 1 = AO / stone / tint / roughness
          varying float vRut;
          varying float vSurface;
          varying vec4 vBounce;
          varying vec4 vWallMeta;
          varying float vWallS; // metres along the canyon (terrain uv.y / 0.02)
          varying float vWallFlat;
        #endif
        uniform float uWetness;
        uniform vec3 uBiomeBounceColor;
        uniform float uTexSharpness;
        varying vec3 vCanyonWorldNormal;
        varying vec2 vTrailInfo;
        varying vec3 vGeoMeta;
        varying vec4 vRockExtra;
        varying float vInstSeed;
        ${CANYON_AERIAL_HAZE_PARS}
        ${CANYON_CLOUD_PARS}
        #ifndef CANYON_FAR_MESA
          ${CANYON_FAR_SHADOW_PARS}
        #endif
        ${GLSL_TRIPLANAR_LIB}`
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>

        vec3 wPos = vCanyonWorldPos;
        vec3 wNorm = normalize(vCanyonWorldNormal);
        float camDist = length(wPos - cameraPosition);
        canyonNearSharp = 1.0 - smoothstep(110.0, 150.0, camDist);

        // Vertex normals are smoothed across the trail lip and cliff toe, so steep faces there claim to be nearly
        // flat (and flat ones steep), which picks the wrong projection axis and smears textures into streaks.
        // Where the two disagree, texture projection & slope masks follow the true facet instead. Limited to the
        // trail and the faces touching it: on open cliffs this would expose the mesh's triangles.
        // (Rock lighting keeps using the smooth wNorm.)
        vec3 shapeNorm = wNorm;
        vec3 cachedFacetNorm = wNorm;
        bool hasCachedFacet = false;
        #ifdef CANYON_HAS_TRAIL
          vec3 facetCross = cross(dFdx(wPos), dFdy(wPos));
          float facetLen = length(facetCross);
          float nearTrail = smoothstep(0.0, 0.10, vTrailInfo.y) * (1.0 - smoothstep(70.0, 130.0, camDist));
          if (nearTrail > 0.0 && facetLen > 1e-9) {
            vec3 facetNorm = facetCross / facetLen;
            if (dot(facetNorm, wNorm) < 0.0) facetNorm = -facetNorm;
            cachedFacetNorm = facetNorm;
            hasCachedFacet = true;
            float slopeMismatch = smoothstep(0.08, 0.26, abs(wNorm.y - facetNorm.y));
            shapeNorm = normalize(mix(wNorm, facetNorm, slopeMismatch * nearTrail));
          }
        #endif
        vec3 triW = pow(abs(shapeNorm), vec3(5.0));
        triW /= max(triW.x + triW.y + triW.z, 1e-5);

        float slopeUp = clamp(shapeNorm.y, 0.0, 1.0);
        float cliffVertical = 1.0 - smoothstep(0.20, 0.68, abs(shapeNorm.y));

        // 1:1 coupled stratigraphic coordinate + lithological hardness (strataSample.a)
        float macroNoise = canyonNoise2(wPos.xz * 0.012);
        float midNoise = canyonNoise2(wPos.xz * 0.052);
        // Break concentric topographic contour rings on rounded/horizontal cliff crests (skip on sheer vertical walls)
        float crestWarp = triW.y > 0.02 ? triW.y * (canyonFbm2(wPos.xz * 0.032 + vec2(3.1, 7.4)) - 0.5) * 0.058 : 0.0;
        // Past ~150 m the strata height is read where the view ray meets the wall smoothed down the canyon
        // (aWallFlat, WallFlatten.ts), not on the wall's 5-20 m blocks, which jog up to ~10 m in and out: a level
        // contact drawn on them steps in perspective, and with crisp beds that read as rectangular stair-steps.
        // Nearer, beds stay on the real geometry (hero cliff shelves, ledges). ALU only.
        vec3 strataPos = wPos;
        #ifdef CANYON_HAS_TRAIL
          float wallFlatW = smoothstep(130.0, 230.0, camDist);${rockDbg(`
          #ifdef CANYON_ROCK_DEBUG
            if (RDBG(4194304)) wallFlatW = 0.0;
          #endif`)}
          if (wallFlatW > 0.0) {
            vec3 viewDir = (wPos - cameraPosition) / max(camDist, 1e-3);
            strataPos.y += viewDir.y * vWallFlat / max(-dot(viewDir, wNorm), 0.35) * wallFlatW;
          }
        #endif
        float strataCoord = clamp(canyonStrataCoord(strataPos) + crestWarp, 0.0, 1.0);
        #ifdef CANYON_FALLEN_BLOCK
          // The bed it broke from, carried along the block's own (tilted) bedding
          strataCoord = clamp(vFallenStrataH / max(180.0, uStrataMaxY), 0.0, 1.0);${rockDbg(`
          #ifdef CANYON_ROCK_DEBUG
            if (RDBG(268435456)) strataCoord = clamp(canyonStrataCoord(strataPos) + crestWarp, 0.0, 1.0);
          #endif`)}
        #endif
        // Lateral facies: which of the texture's facies rows (own bed draw, thickness and tone per unit) this
        // wall shows, from a ~0.9 km noise; filtering blends neighbouring rows (StrataTexture.ts)
        float strataFaciesV = canyonStrataFacies(wPos.xz) * ${((STRATA_FACIES_ROWS - 1) / STRATA_FACIES_ROWS).toFixed(4)} + ${FACIES_ROW0_V};${rockDbg(`
        #ifdef CANYON_ROCK_DEBUG
          if (RDBG(2048)) strataFaciesV = ${FACIES_ROW0_V};
        #endif`)}
        vec4 strataSample = texture2D(uStrataLUT, vec2(strataCoord, strataFaciesV));
        // Where the bed data is read: the colour's own coordinate (warp included), so ledges sit on the colour beds
        float bedT = strataCoord;
        #if !defined(CANYON_MOBILE_LITE) && !defined(CANYON_FAR_MESA)
          // Colour bed warp, +-2.5 m over ~90 m, so beds are not ruled lines. Hardness (alpha) stays on the
          // unwarped sample, and where the warped one lands in a formation contact (its alpha differs: contact
          // blend or seam) the colour stays unwarped too, so colour contacts keep to the geometric slope breaks.
          // The kernel's hero cliff shelves follow the same warp and keep (computeStrataBedWarp, strataBedWarpKeep).
          float bedWarpT = canyonStrataBedWarp(wPos.xz) / max(180.0, uStrataMaxY);${rockDbg(`
          #ifdef CANYON_ROCK_DEBUG
            if (RDBG(2048) || RDBG(32768)) bedWarpT = 0.0;
          #endif`)}
          vec4 strataWarped = texture2D(uStrataLUT, vec2(clamp(strataCoord + bedWarpT, 0.0, 1.0), strataFaciesV));
          float bedWarpKeep = 1.0 - smoothstep(0.6 / 255.0, 5.0 / 255.0, abs(strataWarped.a - strataSample.a));
          strataSample.rgb = mix(strataSample.rgb, strataWarped.rgb, bedWarpKeep);
          bedT = clamp(strataCoord + bedWarpT * bedWarpKeep, 0.0, 1.0);
          // Near bed tone: inside 70-140 m the table's bed-to-bed tone (+-5-17% in the texture) is lost under the
          // photo grain, varnish and weathering, so the wall reads as one flat formation colour. Push each bed away
          // from the formation's colour about ~12 m around it (the texture's own mips, one fetch) by up to 2x. Off
          // near formation contacts (the mip's interpolated hardness differs there), where the colour already
          // changes and the mean would be a blend of two units; never past 140 m, so far walls keep their beds.
          float bedToneW = 1.0 - smoothstep(70.0, 140.0, camDist);${rockDbg(`
          #ifdef CANYON_ROCK_DEBUG
            if (RDBG(16777216)) bedToneW = 0.0;
          #endif`)}
          if (bedToneW > 0.0) {
            float bedToneLod = log2(max(12.0 * float(textureSize(uStrataLUT, 0).x) / max(180.0, uStrataMaxY), 1.0));
            vec4 strataMean = textureLod(uStrataLUT, vec2(bedT, strataFaciesV), bedToneLod);
            float bedToneKeep = 1.0 - smoothstep(2.0 / 255.0, 14.0 / 255.0, abs(strataMean.a - strataSample.a));
            strataSample.rgb = max(strataMean.rgb + (strataSample.rgb - strataMean.rgb) * (1.0 + bedToneW * bedToneKeep), vec3(0.0));
          }
        #endif${rockDbg(`
        #ifdef CANYON_ROCK_DEBUG
          if (RDBG(1024)) {
            float dbgStep = (13.0 / 3.0) / max(180.0, uStrataMaxY);
            vec3 dbgSum = vec3(0.0);
            for (int k = -3; k <= 3; k++) dbgSum += texture2D(uStrataLUT, vec2(clamp(strataCoord + float(k) * dbgStep, 0.0, 1.0), strataFaciesV)).rgb;
            strataSample.rgb = dbgSum / 7.0;
          }
          if (RDBG(1)) strataSample.rgb = vec3(0.36, 0.25, 0.17);
        #endif`)}
        float isMountainBiome = uBiomeGeoStyle.y;
        float stLum = dot(strataSample.rgb, vec3(0.30, 0.59, 0.11));
        if (isMountainBiome > 0.5) {
          // Completely eliminate horizontal canyon sedimentary bands on mountain ranges:
          // synthesize 3D isotropic Dolomite/granite (Alpine) or steeply sheared 3D dark gneiss & leucogranite (Himalaya)
          float m3dA = canyonFaceFbm(wPos * 0.009, triW);
          float m3dB = canyonFaceFbm(wPos * 0.027 + 5.3, triW);
          if (uBiomeParams.x > 6.5) {
            // Himalaya: stark high-contrast charcoal-indigo metamorphic gneiss sheared by diagonal pale leucogranite veins
            float diagShear = canyonFbm2(vec2((wPos.x * 0.6 + wPos.z * 0.5) * 0.014 + wPos.y * 0.012, wPos.y * 0.008 - wPos.x * 0.009));
            float paleBand = smoothstep(0.56, 0.78, diagShear);
            vec3 darkGneiss = mix(vec3(0.065, 0.078, 0.105), vec3(0.145, 0.165, 0.205), m3dA);
            vec3 paleGranite = mix(vec3(0.32, 0.36, 0.42), vec3(0.48, 0.52, 0.58), m3dB);
            strataSample.rgb = mix(darkGneiss, paleGranite, paleBand * 0.65);
          } else {
            // Alpine Gorge: clean pale silver-ivory Dolomite limestone & crisp cool alpine granite (zero horizontal desert stripes!)
            vec3 darkGranite = vec3(0.20, 0.22, 0.23);
            vec3 paleDolomite = vec3(0.46, 0.47, 0.45);
            strataSample.rgb = mix(darkGranite, paleDolomite, clamp(m3dA * 0.65 + m3dB * 0.35 + smoothstep(250.0, 680.0, wPos.y) * 0.25, 0.0, 1.0));
          }
          strataSample.a = 0.88;
          stLum = dot(strataSample.rgb, vec3(0.30, 0.59, 0.11));
        } else {
          vec3 capWeathered = mix(strataSample.rgb * vec3(1.05, 1.00, 0.93), vec3(stLum) * vec3(1.14, 1.00, 0.84), 0.30);
          strataSample.rgb = mix(strataSample.rgb, capWeathered, smoothstep(0.30, 0.82, triW.y) * 0.52);
        }
        float formationHardness = strataSample.a;

        float talusMask = clamp(vGeoMeta.x, 0.0, 1.0);
        // Physical angle-of-repose gate (~55 deg max): sheer/steep walls NEVER accumulate smoothed talus smears!
        float angleOfRepose = smoothstep(0.52, 0.75, slopeUp);
        float shaleBenchRubble = (1.0 - smoothstep(0.20, 0.52, formationHardness)) * smoothstep(0.46, 0.78, slopeUp);
        float rubbleMask = clamp(max(talusMask * angleOfRepose, shaleBenchRubble * 0.72), 0.0, 1.0);

        // --- WASH: rain carries each unit's colour down over the ones below ---
        // Colour by height alone reads as a layer cake. Plumb streaks of uneven length take the colour from 3-60 m
        // further up, broad patches of patina fade the layering out and back in along the wall, and debris wears the
        // mixed colour of the cliffs it fell from. Mips of the strata texture give the mixed colours.
        if (isMountainBiome < 0.5) {
          float washSpan = max(180.0, uStrataMaxY);
          float washTexels = float(textureSize(uStrataLUT, 0).x) / washSpan;
          float washBroad = canyonNoise2(wPos.xz * 0.019 + vec2(8.3, 2.9));
          float washMid = canyonNoise2(wPos.xz * 0.083 + vec2(1.7 + wPos.y * 0.011, 6.1 - wPos.y * 0.009));
          float washFine = mix(canyonNoise2(wPos.xz * 0.34 + vec2(5.9 + wPos.y * 0.03, 0.4 + wPos.y * 0.024)), 0.5, smoothstep(120.0, 380.0, camDist));
          float washRun = washMid * 0.55 + washFine * 0.25 + washBroad * 0.20;
          float washM = 3.0 + 57.0 * washRun * washRun * smoothstep(0.15, 0.85, washBroad * 0.5 + washMid * 0.5);
          washM = mix(washM, 26.0 + 30.0 * washBroad, rubbleMask);
          vec3 washCol = textureLod(uStrataLUT, vec2(min(1.0, strataCoord + washM / washSpan), strataFaciesV),
            log2(max(mix(7.0, 30.0, rubbleMask) * washTexels, 1.0))).rgb;
          float washAmt = mix(smoothstep(0.30, 0.74, washRun) * mix(0.16, 0.66, smoothstep(0.38, 0.66, washBroad)), 0.70, rubbleMask);
          strataSample.rgb = mix(strataSample.rgb, washCol, washAmt);
          float patina = smoothstep(0.30, 0.75, canyonNoise2(wPos.xz * 0.0065 + vec2(wPos.y * 0.0075, -wPos.y * 0.006)) * 0.7 + washMid * 0.3);
          vec3 patinaCol = textureLod(uStrataLUT, vec2(clamp(strataCoord + 20.0 / washSpan, 0.0, 1.0), strataFaciesV),
            log2(max(130.0 * washTexels, 1.0))).rgb;
          strataSample.rgb = mix(strataSample.rgb, patinaCol, 0.16 + 0.44 * patina);
        }

        float flatSlope = smoothstep(0.66, 0.90, slopeUp);
        #ifdef CANYON_HAS_TRAIL
          // Trail & riverbank encoding:
          // - Trail vertices have vTrailInfo.x in [-1.05, 1.05] and vTrailInfo.y > 0
          // - Riverbar vertices encode vTrailInfo.x = 2.0 + heightAboveRiver
          float isRiverBank = step(1.95, vTrailInfo.x);
          float hAboveRiver = max(0.0, vTrailInfo.x - 2.0);
          float rawOnTrail = (1.0 - isRiverBank) * clamp(vTrailInfo.y, 0.0, 1.0);

          float riverBarWash = max(
            isRiverBank * clamp(vTrailInfo.y, 0.0, 1.0),
            smoothstep(23.0, 14.0, wPos.y) * smoothstep(0.46, 0.78, slopeUp) * (1.0 - rawOnTrail)
          );
          float sandSkirt = rawOnTrail * smoothstep(0.04, 0.45, rawOnTrail) * smoothstep(0.42, 0.78, slopeUp);
          float trailPresence = smoothstep(0.08, 0.58, rawOnTrail);
          float sandZoneCoverage = clamp(max(trailPresence * flatSlope, max(sandSkirt, riverBarWash)), 0.0, 1.0);

          // Dirt & gravel are projected straight down, so let triplanar rock take over before they stretch
          sandZoneCoverage *= smoothstep(0.54, 0.76, slopeUp + (canyonNoise2(wPos.xz * 1.7) - 0.5) * 0.14);

          // Exposed fractured sandstone bedrock / slickrock accent slabs (~20% of trail — ONLY evaluated on trail!)
          float slickrockMask = 0.0;
          // Trail sections of deep sand (+1) or bare bedrock (-1), with ragged edges
          float sandSection = 0.0;
          if (trailPresence > 0.05) {
            float slickNoise =
              canyonFbm2(wPos.xz * 0.056 + vec2(4.7, 9.1)) * 0.72 +
              canyonNoise2(wPos.xz * 0.145 + vec2(1.9, 6.3)) * 0.28;
            float trailCenterLat = abs(vTrailInfo.x);
            float slickBias =
              (1.0 - smoothstep(0.93, 0.992, slopeUp)) * 0.07 +
              smoothstep(0.55, 0.92, trailCenterLat) * 0.04;
            float edgeBreak = (canyonNoise2(wPos.xz * 0.55) - 0.5) * 0.065;
            slickrockMask = trailPresence * smoothstep(0.575 - slickBias, 0.695 - slickBias, slickNoise + edgeBreak);
            float raggedSurface = vSurface + (canyonNoise2(wPos.xz * 0.42) - 0.5) * 0.7 * (1.0 - abs(vSurface) * 0.6);
            sandSection = trailPresence * smoothstep(0.32, 0.68, raggedSurface);
            float bareRock = smoothstep(0.32, 0.68, -raggedSurface) * (0.80 + 0.20 * smoothstep(0.42, 0.50, slickNoise));
            slickrockMask = max(slickrockMask * (1.0 - sandSection), trailPresence * bareRock);
          }

          float farTrailSoften = (1.0 - isRiverBank) * smoothstep(70.0, 185.0, camDist) * smoothstep(0.52, 0.96, abs(vTrailInfo.x));
          float sandCoverage = sandZoneCoverage * (1.0 - slickrockMask * 0.80) * (1.0 - farTrailSoften * 0.72);
          float rockMask = 1.0 - sandCoverage;
        #else
          const float isRiverBank = 0.0;
          const float hAboveRiver = 99.0;
          const float rawOnTrail = 0.0;
          const float trailPresence = 0.0;
          const float slickrockMask = 0.0;
          const float sandCoverage = 0.0;
          const float rockMask = 1.0;
        #endif

        // Horizontal wall tangent, shared by the chisel joints
        vec2 wallTan = normalize(vec2(-wNorm.z, wNorm.x) + vec2(1e-4));
        // Coconino Sandstone (~0.78..0.88) / Wingate fossil-dune cross-bedding (none on non-canyon mountain rock)
        float isVermilion = uBiomeParams.x > 0.5 && uBiomeParams.x < 1.5 ? 1.0 : 0.0;
        float coconinoMask = max(
          smoothstep(0.775, 0.795, strataCoord) * (1.0 - smoothstep(0.865, 0.885, strataCoord)),
          isVermilion * smoothstep(0.24, 0.38, strataCoord) * 0.85
        ) * cliffVertical * (1.0 - uBiomeGeoStyle.y);
        // Bed data (StrataTexture.ts, the same bed tables as the colour): metres to the nearest bed contact, its signed
        // hardness contrast, the bed's thickness and the depth below the nearest hard lip. hStrat is metres up the
        // strata column at the colour's coordinate, plus a ragged +-0.25 m jitter near the camera so lips are not ruled.
        float bedSpanM = max(180.0, uStrataMaxY);
        float lipJitter = camDist < 140.0 && cliffVertical > 0.02 ? (canyonNoise2(wPos.xz * 0.31 + vec2(wPos.y * 0.05, 8.7)) - 0.5) * 0.5 * (1.0 - smoothstep(60.0, 140.0, camDist)) : 0.0;
        float hStrat = bedT * bedSpanM + lipJitter;
        vec4 bedData = texture2D(uStrataBeds, vec2(clamp(hStrat / bedSpanM, 0.0, 1.0), strataFaciesV));
        // Which side of its nearest contact a pixel lies: d(distance) / d(height) is +1 above the contact, -1 below.
        // Derivatives here, outside every branch; where a quad straddles a contact or a bed middle this reads ~0,
        // and there every profile that uses it is flat.
        vec2 bedDh = vec2(dFdx(hStrat), dFdy(hStrat));
        float bedSide = clamp(dot(vec2(dFdx(bedData.r), dFdy(bedData.r)), bedDh) / max(dot(bedDh, bedDh), 1e-6), -1.0, 1.0);
        // Metres of strata height one pixel spans
        float hStratFw = max(abs(bedDh.x) + abs(bedDh.y), 0.01);

        // --- PHOTOSCAN ROCK & CLIFF SAMPLING + ANALYTIC MID-DISTANCE CLIFF CHISELING ---
        vec3 rockPhotoCol = vec3(0.24, 0.15, 0.09);
        vec2 rockArm = vec2(0.85, 0.84);
        vec3 macroOffW = vec3(0.0);
        vec3 microOffW = vec3(0.0);
        vec3 chiselFacetOffW = vec3(0.0);
        float chiselJointAO = 1.0;
        // Near sub-bed tone (+-9%, set in the chisel block below)
        float subBedTone = 0.0;
        float microSunShadow = 1.0;
        float biomeFeatureMask = 0.0;
        float biomeDetailAO = 1.0;
        float propContactSoften = 0.0;
        float rainPuddleMask = 0.0;
        // Terrain: up to 1 where the jointed-block map is laid along the wall (see WALL BLOCKS), and its tone
        float wallBlockW = 0.0;
        float wallBlockTone = 1.0;
        float alpineGrassMask = 0.0;
        float snowMask = 0.0;
        float glacialIceMask = 0.0;

        if (rockMask > 0.02) {
          // Pure 3D world-locked coordinates (zero camera-perspective UV sliding or dFdx/dFdy mip swimming on close gorge walls!)
          vec3 rockSamplePos = wPos;
          float scA = 0.074;
          #ifdef CANYON_HAS_TRAIL
            // Metres along the wall per metre of vWallS, signed: + where wallTan points down the canyon. Small on faces
            // that look along the canyon, where vWallS hardly changes and the blocks would smear, so they fade there.
            vec2 wsDs = vec2(dFdx(vWallS), dFdy(vWallS));
            vec2 wsDt = vec2(dot(dFdx(wPos.xz), wallTan), dot(dFdy(wPos.xz), wallTan));
            float wsGrad = dot(wsDs, wsDt) / max(dot(wsDt, wsDt), 1e-8);
            wallBlockW = uWallJoint.x * cliffVertical * smoothstep(0.25, 0.5, abs(wsGrad)) * (1.0 - rubbleMask * 0.8);${rockDbg(`
            #ifdef CANYON_ROCK_DEBUG
              if (RDBG(16)) wallBlockW = 0.0;
            #endif`)}
          #endif

          #ifdef CANYON_MOBILE_LITE
            // Fast-compiling mobile triplanar rock path (~10x fewer texture instructions for instant iOS Metal PSO compile!)
            // No hex tiling here: an ALU-only wobble (about +-1.5 m, from the 19 m and 83 m noise already computed)
            // keeps the 13.5 m photo tile off an exact world grid. The vertical part follows the 19 m noise, so the
            // tile's top and bottom rows wave along the wall; the sideways part also waves with height (~27 m), so
            // the photo's vertical joints are not plumb lines every tile.
            float mWob = sin(wPos.y * 0.23 + midNoise * 6.2832) * 0.9;
            rockSamplePos += vec3((macroNoise - 0.5) * 3.2 + mWob, (midNoise - 0.5) * 3.2, (0.5 - macroNoise) * 3.2 - mWob);
            if (isMountainBiome > 0.5) {
              rockPhotoCol = sampleTriplanarAlbedo(uCaprockDiff, uCaprockDiff, rockSamplePos, triW, scA * 1.15);
              rockArm = sampleTriplanarAoRough(uCaprockArm, uCaprockArm, rockSamplePos, triW, scA * 1.15);
              macroOffW = sampleTriplanarWorldNormalOffset(uCaprockNor, uCaprockNor, rockSamplePos, triW, scA * 1.15);
            } else {
              rockPhotoCol = sampleTriplanarAlbedo(uCliffDiff, uCaprockDiff, rockSamplePos, triW, scA);
              rockArm = sampleTriplanarAoRough(uCliffArm, uCaprockArm, rockSamplePos, triW, scA);
              macroOffW = sampleTriplanarWorldNormalOffset(uCliffNor, uCaprockNor, rockSamplePos, triW, scA);
            }
            #ifndef CANYON_FAR_MESA
              if (camDist < 120.0) {
                float microFade = 1.0 - smoothstep(60.0, 110.0, camDist);
                vec3 mPos = rockSamplePos + vec3(19.3, 7.1, -13.7);
                // Isotropic caprock grain (the bedded cliff photo is used at the macro scale only), tinted to the
                // cliff photo's mean on desert side walls.
                vec3 mCol = sampleTriplanarAlbedo(uCaprockDiff, uCaprockDiff, mPos, triW, 0.235);
                vec3 mOff = sampleTriplanarWorldNormalOffset(uCaprockNor, uCaprockNor, mPos, triW, 0.235);
                mCol *= mix(CANYON_CAPROCK_TO_CLIFF, vec3(1.0), max(triW.y, step(0.5, isMountainBiome)));
                rockPhotoCol = mix(rockPhotoCol, rockPhotoCol * 0.54 + mCol * 0.46, microFade * 0.70);
                microOffW = mOff * microFade;
                // Single dominant-axis biome geological tap on mobile so basalt/marble/bryce/painted stay distinct.
                // Each axis has its own offset so corners do not mirror one tile; it fades by 120 m and shows in
                // macroNoise patches (no extra noise or tap).
                vec2 mBioUv = triW.y > 0.5 ? (rockSamplePos.xz * 0.12 + vec2(0.19, 0.37)) : (triW.x > triW.z ? rockSamplePos.zy * 0.12 + vec2(0.61, 0.08) : rockSamplePos.xy * 0.12 + vec2(0.43, 0.71));
                vec4 mBio = texture(uBiomeRockDetail, vec3(mBioUv, 0.0));
                // As on desktop, the net is uneven inside a patch (a few metres, from the 19 m noise phase-warping two
                // waves, no extra noise) and loses about a third of its contrast past ~10 m
                float mCrackDen = smoothstep(0.30, 0.80, 0.5 + 0.5 * sin(wPos.y * 0.71 + dot(wPos.xz, vec2(0.23, -0.19)) + midNoise * 11.0) *
                  sin(dot(wPos.xz, vec2(0.17, 0.21)) - wPos.y * 0.37 + macroNoise * 9.0));
                float mBioFade = (1.0 - smoothstep(45.0, 120.0, camDist)) * mix(0.15, 1.0, smoothstep(0.42, 0.64, macroNoise)) *
                  mix(1.0, 0.66, smoothstep(5.0, 12.0, camDist)) * mix(0.30, 1.0, mCrackDen);
                biomeFeatureMask = clamp(mBio.a * uBiomeParams.z * mBioFade, 0.0, 1.0);
                biomeDetailAO = mix(1.0, 0.76 + mBio.b * 0.34, mBioFade * 0.45);
              }
            #endif
            #ifdef CANYON_PROP_ROCK
              if (camDist < 36.0) {
                float propDetFade = 1.0 - smoothstep(14.0, 36.0, camDist);
                vec3 pPos = wPos + vec3(vInstSeed * 9.7, 0.0, vInstSeed * 5.3);
                vec3 pCol = sampleTriplanarAlbedo(uCaprockDiff, uCaprockDiff, pPos, triW, 0.88);
                #ifdef CANYON_FALLEN_BLOCK
                  vec3 fbGrainTint = mix(CANYON_CAPROCK_TO_CLIFF, vec3(1.0), triW.y);${rockDbg(`
                  #ifdef CANYON_ROCK_DEBUG
                    if (RDBG(268435456)) fbGrainTint = vec3(1.0);
                  #endif`)}
                  pCol *= fbGrainTint;
                #endif
                vec3 pOff = sampleTriplanarWorldNormalOffset(uCaprockNor, uCaprockNor, pPos, triW, 0.88);
                rockPhotoCol = mix(rockPhotoCol, rockPhotoCol * 0.44 + pCol * 0.56, propDetFade * 0.80);
                microOffW += pOff * (0.85 * propDetFade);
              }
            #endif
          #else
          // Unified single-pass stochastic hex-tile rock sampling:
          // Desert canyons use horizontally-layered cliff_side; mountain ranges use isotropic fractured granite/boulder rock (zero horizontal canyon stripes!)
          if (isMountainBiome > 0.5) {
            sampleTriplanarHexPBR(
              uCaprockDiff, uCaprockDiff,
              uCaprockArm, uCaprockArm,
              uCaprockNor, uCaprockNor,
              rockSamplePos, triW, scA * 1.15,
              rockPhotoCol, rockArm, macroOffW
            );
          } else {
            sampleTriplanarHexPBR(
              uCliffDiff, uCaprockDiff,
              uCliffArm, uCaprockArm,
              uCliffNor, uCaprockNor,
              rockSamplePos, triW, scA,
              rockPhotoCol, rockArm, macroOffW
            );
          }

          #ifndef CANYON_FAR_MESA
            // Crisp stochastic ~4.2m fracture & block detail out to 110m (unified single-pass hex Albedo+Normal).
            // Isotropic caprock scan on every axis: the bedded cliff photo is used at the macro scale only, so its
            // ledges do not repeat as 0.4 m stripes. Tinted to the cliff photo's mean on desert side walls (no hue
            // or brightness shift), and gone by 110 m before the scan's blotches could read as a pattern.
            if (camDist < 110.0) {
              float microFade = 1.0 - smoothstep(70.0, 110.0, camDist);
              float scMicro = 0.235;
              vec3 mPos = rockSamplePos + vec3(19.3, 7.1, -13.7);
              vec3 mCol;
              vec3 mOff;
              sampleTriplanarHexAlbedoNormal(
                uCaprockDiff, uCaprockDiff,
                uCaprockNor, uCaprockNor,
                mPos, triW, scMicro,
                mCol, mOff
              );
              mCol *= mix(CANYON_CAPROCK_TO_CLIFF, vec3(1.0), max(triW.y, step(0.5, isMountainBiome)));
              rockPhotoCol = mix(rockPhotoCol, rockPhotoCol * 0.54 + mCol * 0.46, microFade * 0.72);
              microOffW = mOff * microFade;
            }
            #ifndef CANYON_PROP_ROCK
              // Ultra close-up sub-meter rock grain & crystalline pore detail on nearby cliffs and slickrock (<36m)
              if (uTexSharpness > 0.75 && camDist < 36.0) {
                float ultraNearFade = (1.0 - smoothstep(14.0, 36.0, camDist)) * smoothstep(0.75, 1.0, uTexSharpness);
                vec3 uPos = rockSamplePos + vec3(-7.3, 11.1, 4.9);
                vec3 uCol = sampleTriplanarAlbedo(uCaprockDiff, uCaprockDiff, uPos, triW, 0.96);
                vec3 uOff = sampleTriplanarWorldNormalOffset(uCaprockNor, uCaprockNor, uPos, triW, 0.96);
                float uLum = clamp(dot(uCol, vec3(0.299, 0.587, 0.114)) / 0.262, 0.58, 1.44);
                rockPhotoCol *= mix(1.0, uLum, ultraNearFade * 0.44);
                microOffW += uOff * (0.58 * ultraNearFade);
              }
            #endif
          #endif

          #ifdef CANYON_PROP_ROCK
            // High-resolution close-up rock grain & pitted sandstone pores for boulders, outcrops & embedded trail cobbles
            if (camDist < 48.0) {
              float propDetFade = 1.0 - smoothstep(18.0, 48.0, camDist);
              vec3 pCol = sampleTriplanarAlbedo(uCaprockDiff, uCaprockDiff, wPos + vec3(vInstSeed * 9.7, 0.0, vInstSeed * 5.3), triW, 0.88);
              #ifdef CANYON_FALLEN_BLOCK
                // Cliff rock, not a pale boulder: the caprock grain tinted to the cliff photo's mean on its sides, as
                // the walls' micro layer is (no brightness shift against the wall it fell from)
                vec3 fbGrainTint = mix(CANYON_CAPROCK_TO_CLIFF, vec3(1.0), triW.y);${rockDbg(`
                #ifdef CANYON_ROCK_DEBUG
                  if (RDBG(268435456)) fbGrainTint = vec3(1.0);
                #endif`)}
                pCol *= fbGrainTint;
              #endif
              vec2 pArm = sampleTriplanarAoRough(uCaprockArm, uCaprockArm, wPos + vec3(vInstSeed * 9.7, 0.0, vInstSeed * 5.3), triW, 0.88);
              vec3 pOff = sampleTriplanarWorldNormalOffset(uCaprockNor, uCaprockNor, wPos + vec3(vInstSeed * 9.7, 0.0, vInstSeed * 5.3), triW, 0.88);
              rockPhotoCol = mix(rockPhotoCol, rockPhotoCol * 0.42 + pCol * 0.58, propDetFade * 0.85);
              rockArm.x *= mix(1.0, clamp(pArm.x * 1.12, 0.32, 1.0), propDetFade * 0.82);
              microOffW += pOff * (0.95 * propDetFade);
              if (camDist < 18.0) {
                float finePoreFade = 1.0 - smoothstep(6.0, 18.0, camDist);
                vec3 fOff = sampleTriplanarWorldNormalOffset(uCaprockNor, uCaprockNor, wPos * 2.25 + vec3(3.1, 7.4, 1.9), triW, 1.0);
                microOffW += fOff * (0.55 * finePoreFade);
              }
            }
          #endif

${rockDbg(`          #ifdef CANYON_ROCK_DEBUG
            if (RDBG(4)) rockArm = vec2(0.85, 0.84);
            if (RDBG(8)) { macroOffW = vec3(0.0); microOffW = vec3(0.0); }
            if (RDBG(16)) { biomeFeatureMask = 0.0; biomeDetailAO = 1.0; }
          #endif
`)}          // --- APERIODIC COORDINATE-INVARIANT 3D CLIFF BEDDING & VERTICAL DIHEDRAL FRACTURES ---
          // (Pure world-space coordinates: NEVER dot(wPos, wNorm-dependent vector), eliminating contour rings & brick grids!)
          float nearChiselW = 1.0 - smoothstep(48.0, 115.0, camDist);
          float farChiselW = smoothstep(32.0, 115.0, camDist);
          float cliffHardMask = cliffVertical * smoothstep(0.24, 0.70, formationHardness) * (1.0 - rubbleMask * 0.62);
          if (cliffHardMask > 0.02) {
            // Macro monolith vs finely-bedded variation so beds organically pinch out across massive walls
            float wallMonolith = smoothstep(0.26, 0.76, canyonFbm2(wPos.xz * 0.012 + vec2(wPos.y * 0.0045, 1.9)));

            // Bedding relief from the bed data, on the colour's own beds. At each contact: a step where the hardness
            // changes (a lip, the normal tilting up, where a hard bed lies under a softer one; an undercut, tilting down
            // with a shadow under it, where a hard bed lies over a softer one) and a groove at every parting. Bands are
            // crisp (a lip ~0.14 x its bed, a groove ~0.03 x) and sharp on the hard side; each is widened to at least
            // 1.5 px with its strength scaled down by as much (a prefilter: far lips become soft lines, not shimmer),
            // and fades once it would spread over ~40% of its bed, so thin beds go first. Lip strength wanders along
            // the wall, so lips are not ruled lines.
            float bedC = bedData.g;
            float bedThick = max(bedData.b, 0.05);
            float bedGain = clamp(abs(bedC) * 3.2, 0.0, 1.0);
            // Near (inside 60-130 m) beds of about the same hardness still weather into small steps at their partings,
            // so a thick unit of one formation is not a blank face: at least a third of a lip there, stepping out or
            // undercut by the sign of the table's slight contrast (so it changes from contact to contact)
            float partLedgeW = 1.0 - smoothstep(60.0, 130.0, camDist);${rockDbg(`
            #ifdef CANYON_ROCK_DEBUG
              if (RDBG(33554432)) partLedgeW = 0.0;
            #endif`)}
            bedGain = max(bedGain, 0.34 * partLedgeW * smoothstep(1.5, 4.0, bedThick));
            // +1 on the softer bed's side of the contact, -1 on the harder one's
            float softSide = bedSide * (bedC >= 0.0 ? 1.0 : -1.0);
            float bedPxW = 1.5 * hStratFw;
            float lipW0 = clamp(bedThick * 0.14, 0.12, 1.2);
            float lipW = max(lipW0, bedPxW);
            float lipFp = (lipW0 / lipW) * (1.0 - smoothstep(0.25, 0.42, lipW / bedThick));
            float shadeW0 = clamp(bedThick * 0.20, 0.25, 1.2);
            float shadeW = max(shadeW0, bedPxW);
            float shadeFp = (shadeW0 / shadeW) * (1.0 - smoothstep(0.30, 0.48, shadeW / bedThick));
            // Partings are slots a few cm to 0.3 m wide, so far away they thin out with the footprint instead of drawing
            // a 0.6 m ink line, and each one pinches and swells along the wall (phase from the slow xz noises plus the
            // height, so neighbouring partings do not swell together): no ruled lines at 150 m
            float grooveW0 = clamp(bedThick * 0.03, 0.06, 0.30);
            float grooveW = max(grooveW0, bedPxW);
            float groovePinch = smoothstep(-0.35, 0.6, sin(6.2832 * (midNoise * 1.1 + macroNoise * 0.8) + hStrat * 0.7));
            float grooveFp = (grooveW0 / grooveW) * (1.0 - smoothstep(0.25, 0.42, grooveW / bedThick)) * mix(0.25, 1.0, groovePinch);
            float stepX = clamp(bedData.r / (lipW * mix(0.6, 2.2, softSide * 0.5 + 0.5)), 0.0, 1.0);
            float stepBump = (1.0 - stepX) * (1.0 - stepX) * lipFp;
            float shadeX = clamp(bedData.r / shadeW, 0.0, 1.0);
            float grooveX = clamp(bedData.r / grooveW, 0.0, 1.0);
            float grooveDepth = smoothstep(0.4, 6.0, bedThick) * (0.35 + 0.5 * (1.0 - bedGain)) * grooveFp;
            // Weathered beds round off toward their partings (pillows): the face tilts up under each parting and down
            // above it across ~40% of the bed, so raking light picks out every bed of a cliff, not only its contacts
            float pillowW0 = bedThick * 0.40;
            float pillowW = max(pillowW0, bedPxW);
            float pillowX = clamp(bedData.r / pillowW, 0.0, 1.0);
            float pillowAmp = smoothstep(0.8, 4.0, bedThick) * 0.55 * (pillowW0 / pillowW) * (1.0 - smoothstep(0.45, 0.5, pillowW / bedThick));
            float lipVar = mix(0.55, 1.30, smoothstep(0.22, 0.78, midNoise * 0.55 + macroNoise * 0.45));
            float bedRelief = lipVar * mix(1.0, 0.6, wallMonolith) * (1.0 - isMountainBiome);
            float bedUndercut = (
              (bedC < 0.0 ? bedGain * (1.0 - shadeX) * (1.0 - shadeX) * smoothstep(-0.2, 0.6, softSide) * shadeFp : 0.0) +
              (1.0 - grooveX) * (1.0 - grooveX) * grooveDepth
            ) * bedRelief;
            float ledgeTiltY = (
              (bedC >= 0.0 ? 1.0 : -1.0) * bedGain * stepBump * 1.1 -
              bedSide * (4.0 * grooveX * (1.0 - grooveX) * grooveDepth + (1.0 - pillowX) * (1.0 - pillowX) * pillowAmp)
            ) * bedRelief;
            // Near sub-beds: a table bed 2-16 m thick is one face of one tone, which up close reads as plaster. Inside
            // 60-130 m it splits into thin beds: partings on a 1D jittered-cell lattice up the strata height (nominal
            // 1.7 m, each moved +-0.35 cell by hash, so beds run ~0.6-2.8 m), each parting with a hashed strength
            // (about half are faint) that also pinches out along the wall (~12 m noise), and each thin bed a hashed
            // tone of +-9%. Beds round off toward their partings and the parting is a groove; both are widened to the
            // pixel footprint with their strength scaled down. None within ~1 m of a table contact (its lip rules).
            float subBedW = partLedgeW * smoothstep(2.0, 5.0, bedThick) * smoothstep(0.5, 1.4, bedData.r) * (1.0 - isMountainBiome) * (1.0 - wallBlockW * 0.75);${rockDbg(`
            #ifdef CANYON_ROCK_DEBUG
              if (RDBG(134217728)) subBedW = 0.0;
            #endif`)}
            if (subBedW > 0.01) {
              const float subCellM = 1.7;
              float subH = (hStrat + (canyonNoise2(wPos.xz * 0.05 + vec2(wPos.y * 0.008, 13.1)) - 0.5) * 0.9) * (1.0 / subCellM);
              float subC = floor(subH);
              float subU = subH - subC;
              float subJ0 = (canyonHash21(vec2(subC, 41.3)) - 0.5) * 0.7;
              float subJ1 = (canyonHash21(vec2(subC + 1.0, 41.3)) - 0.5) * 0.7;
              float subD0 = subU - subJ0;
              float subD1 = 1.0 + subJ1 - subU;
              bool subNear0 = abs(subD0) < abs(subD1);
              float subBId = subNear0 ? subC : subC + 1.0;
              float subId = subD0 < 0.0 ? subC - 1.0 : (subD1 < 0.0 ? subC + 1.0 : subC);
              float subDist = min(abs(subD0), abs(subD1)) * subCellM;
              // +1 above its nearest parting, -1 below
              float subSide = subNear0 ? sign(subD0) : -sign(subD1);
              float subStr = mix(0.25, 1.0, smoothstep(0.35, 0.7, canyonHash21(vec2(subBId, 7.7)))) *
                smoothstep(0.2, 0.6, canyonNoise2(wPos.xz * 0.085 + vec2(subBId * 3.1, wPos.y * 0.01)));
              float subGW0 = 0.10;
              float subGW = max(subGW0, bedPxW);
              float subGX = clamp(subDist / subGW, 0.0, 1.0);
              float subPW0 = 0.55;
              float subPW = max(subPW0, bedPxW);
              float subPX = clamp(subDist / subPW, 0.0, 1.0);
              float subFp = (subGW0 / subGW) * (1.0 - smoothstep(0.3, 0.6, bedPxW));
              float subPFp = (subPW0 / subPW) * (1.0 - smoothstep(0.5, 0.9, bedPxW));
              bedUndercut += (1.0 - subGX) * (1.0 - subGX) * subStr * subFp * 0.85 * subBedW;
              ledgeTiltY -= subSide * (1.0 - subPX) * (1.0 - subPX) * subStr * subPFp * 0.75 * subBedW;
              subBedTone = (canyonHash21(vec2(subId, 19.9)) - 0.5) * 0.18 * subBedW * (1.0 - smoothstep(0.35, 0.8, bedPxW));
            }${rockDbg(`
            #ifdef CANYON_ROCK_DEBUG
              if (RDBG(65536)) { bedUndercut = 0.0; ledgeTiltY = 0.0; }
            #endif`)}

            // Coordinate-invariant vertical rock joints, dihedral cliff columns & broad flutings (pure wPos.xz + slow wPos.y!)
            vec2 fPosA = wPos.xz * 0.036 + vec2(wPos.y * 0.0022, -wPos.y * 0.0018);
            vec2 fPosB = (CANYON_ANTI_ROT * wPos.xz) * 0.092 + vec2(-wPos.y * 0.006, wPos.y * 0.005);
            float fluteA = canyonFbm2(fPosA) - 0.5;
            float fluteB = canyonNoise2(fPosB + vec2(macroNoise * 1.6, 0.0)) - 0.5;
            float crackA = 1.0 - smoothstep(0.015, 0.16, abs(fluteA) * 2.0);
            float crackB = (1.0 - smoothstep(0.015, 0.14, abs(fluteB) * 2.0)) * (0.45 + 0.55 * nearChiselW);
            // Gate vertical joints organically so cracks appear in natural clusters instead of uniform stripes
            float crackGate = smoothstep(0.32, 0.70, canyonNoise2(wPos.xz * 0.025 + vec2(wPos.y * 0.011, 4.4)));
            float vertJointOcc = clamp((crackA * 0.42 + crackB * 0.34) * crackGate, 0.0, 0.55);

            // Dihedral joint tilt, continuous through each zero crossing (f / (|f| + 0.04) rounds the old sign() flip
            // that drew straight-edged light/dark panels) and fading with distance instead of growing.
            float lateralTilt =
              ((fluteA / (abs(fluteA) + 0.04)) * (1.0 - abs(fluteA) * 2.0) * (0.8 - 0.45 * farChiselW) +
               (fluteB / (abs(fluteB) + 0.04)) * (1.0 - abs(fluteB) * 2.0) * 0.38 * crackGate) *
              mix(0.85, 1.45, wallMonolith);

            float seamOcc = clamp(bedUndercut * 0.6 + vertJointOcc, 0.0, 0.75);
            // Modulate macro cliff chiseling per biome (sharper basalt/gneiss in Black Gorge & Himalaya, softer clay in Painted)
            float biomeChiselScale =
              (uBiomeParams.x > 1.5 && uBiomeParams.x < 2.5) || uBiomeParams.x > 6.5 ? 1.26 :
              uBiomeParams.x > 5.5 && uBiomeParams.x < 6.5 ? 1.08 :
              uBiomeParams.x > 3.5 && uBiomeParams.x < 4.5 ? 0.52 :
              uBiomeParams.x > 4.5 ? 0.84 : 1.0;

            chiselFacetOffW = vec3(
              wallTan.x * lateralTilt,
              ledgeTiltY * (1.0 - uBiomeGeoStyle.x * 0.65),
              wallTan.y * lateralTilt
            ) * (cliffHardMask * 1.08 * biomeChiselScale);

            chiselJointAO = 1.0 - seamOcc * cliffHardMask * biomeChiselScale;
          }${rockDbg(`
          #ifdef CANYON_ROCK_DEBUG
            if (RDBG(2)) { chiselFacetOffW = vec3(0.0); chiselJointAO = 1.0; }
          #endif`)}

          // --- PER-BIOME GEOLOGICAL MICRO-DETAIL (PURE WORLD-LOCKED TOP-2 TRIPLANAR + SUN MICRO-SHADOWS) ---
          #ifndef CANYON_FAR_MESA
          {
            float bioScale =
              uBiomeParams.x > 6.5 ? 0.14 :
              uBiomeParams.x > 5.5 ? 0.155 :
              uBiomeParams.x > 1.5 && uBiomeParams.x < 2.5 ? 0.145 :
              uBiomeParams.x > 3.5 && uBiomeParams.x < 4.5 ? 0.28 :
              uBiomeParams.x > 4.5 ? 0.125 : 0.175;
            // Per-axis offsets so the X and Z projections never show the same cell at a corner
            vec2 bUvX = wPos.zy * bioScale + vec2(0.61, 0.08);
            vec2 bUvY = (CANYON_TOP_ROT * wPos.xz) * (bioScale * 0.92) + vec2(0.19, 0.37);
            vec2 bUvZ = wPos.xy * bioScale + vec2(0.43, 0.71);
            float bioGradScale = mix(1.0, 0.85, uTexSharpness);
            vec2 bDxX = dFdx(bUvX) * bioGradScale, bDyX = dFdy(bUvX) * bioGradScale;
            vec2 bDxY = dFdx(bUvY) * bioGradScale, bDyY = dFdy(bUvY) * bioGradScale;
            vec2 bDxZ = dFdx(bUvZ) * bioGradScale, bDyZ = dFdy(bUvZ) * bioGradScale;

            // Gone by 120 m, so the 0.2-2 m flutes, veins and cracks never alias into moire
            float bioFade = 1.0 - smoothstep(45.0, 120.0, camDist);${rockDbg(`
            #ifdef CANYON_ROCK_DEBUG
              if (RDBG(16)) bioFade = 0.0;
            #endif`)}
            #ifdef CANYON_HAS_TRAIL
              if (uBiomeParams.x < 0.5) bioFade = 0.0;
            #endif
            if (bioFade > 0.01) {
              // ~60 m patches (a lattice of its own, rising with height so vertical walls vary too) inside ~220 m
              // zones, so whole walls can fall outside: the detail is strong in about a third of the rock and nearly
              // gone between patches, instead of a crack net or flute lines over every wall like wallpaper
              float bioPatch = smoothstep(0.50, 0.70,
                canyonNoise2(wPos.xz * 0.0165 + wPos.y * vec2(0.0125, -0.0105) + vec2(5.3, 1.7)) * 0.6 +
                canyonNoise2(wPos.xz * 0.0045 + vec2(2.1, 9.4)) * 0.4);
              // Where the X and Z projections hand over, oriented features (flutes, joints) kink along the seam:
              // fade them out there
              bioPatch *= 1.0 - smoothstep(0.18, 0.30, min(triW.x, triW.z));
              // Inside a patch the net is uneven too: a ~4 m mask, stretched along the beds on walls (height varies it
              // faster than distance along the wall), gathers the cracks on some joints and beds and lets them die
              // out between (crackDen 0..1: strength, and which of the fainter lines survive). The lines also lose
              // about a third of their contrast past ~10 m, where an even dark net otherwise reads as wallpaper.
              float crackDen = smoothstep(0.22, 0.72, canyonNoise2(wPos.xz * 0.24 + wPos.y * vec2(0.33, -0.29) + vec2(7.9, 3.3)));
              float crackContrast = mix(1.0, 0.66, smoothstep(5.0, 12.0, camDist));
              vec3 bActW = topTwoTriWeights(triW);
              float bHeight = 0.0;
              float bFeat = 0.0;
              vec2 bDomUvX = bUvX, bDomUvY = bUvY, bDomUvZ = bUvZ;
              float bDomFx = 1.0, bDomFy = 1.0, bDomFz = 1.0;
              float bHx = 0.5;
              float bHy = 0.5;
              float bHz = 0.5;
              vec3 bWorldOff = vec3(0.0);
              float bNorScale = uBiomeParams.w * bioFade * mix(0.06, 1.0, bioPatch) * mix(0.35, 1.0, crackDen);

              if (bActW.x > 0.0) {
                vec4 sx = sampleBioHex(uBiomeRockDetail, bUvX, bDxX, bDyX, bDomUvX, bDomFx, bHx);
                vec2 nx = (sx.rg * 2.0 - 1.0) * bNorScale;
                bWorldOff += vec3(0.0, nx.y, nx.x) * bActW.x;
                bHeight += sx.b * bActW.x;
                bFeat += sx.a * bActW.x;
              }
              if (bActW.y > 0.0) {
                vec4 sy = sampleBioHex(uBiomeRockDetail, bUvY, bDxY, bDyY, bDomUvY, bDomFy, bHy);
                vec2 ny = ((sy.rg * 2.0 - 1.0) * bNorScale) * CANYON_TOP_ROT;
                bWorldOff += vec3(ny.x, 0.0, ny.y) * bActW.y;
                bHeight += sy.b * bActW.y;
                bFeat += sy.a * bActW.y;
              }
              if (bActW.z > 0.0) {
                vec4 sz = sampleBioHex(uBiomeRockDetail, bUvZ, bDxZ, bDyZ, bDomUvZ, bDomFz, bHz);
                vec2 nz = (sz.rg * 2.0 - 1.0) * bNorScale;
                bWorldOff += vec3(nz.x, nz.y, 0.0) * bActW.z;
                bHeight += sz.b * bActW.z;
                bFeat += sz.a * bActW.z;
              }

              float bioPatchFade = bioFade * mix(0.02, 1.0, bioPatch) * crackContrast;
              // Sparse stretches keep only the strongest lines (the feature mask squared and faded), dense ones all
              bFeat = mix(bFeat * bFeat * 0.35, bFeat, crackDen);
              biomeFeatureMask = bFeat * bioPatchFade;
              biomeDetailAO = mix(1.0, clamp(0.54 + bHeight * 0.56, 0.42, 1.05), bioPatchFade * 0.72 * mix(0.40, 1.0, crackDen));
              microOffW += bWorldOff * 0.78;

              // World-locked sun horizon self-shadowing across biome rock joints, flutes & mud-cracks (zero view-angle
              // swimming), traced in the dominant axis's dominant hex cell so it matches the relief drawn there
              float bioShadowFade = (1.0 - smoothstep(25.0, 60.0, camDist)) * mix(0.06, 1.0, bioPatch) * crackContrast * mix(0.35, 1.0, crackDen);
              if (bioShadowFade > 0.02) {
                vec3 sdB = normalize(uSunDir);
                vec2 sUv;
                vec2 sDx;
                vec2 sDy;
                vec2 sunTan;
                float domH;
                float domF;
                if (triW.x >= triW.y && triW.x >= triW.z) {
                  sUv = bDomUvX; sDx = bDxX; sDy = bDyX; domF = bDomFx;
                  sunTan = vec2(sdB.z, sdB.y);
                  domH = bHx;
                } else if (triW.z >= triW.y) {
                  sUv = bDomUvZ; sDx = bDxZ; sDy = bDyZ; domF = bDomFz;
                  sunTan = vec2(sdB.x, sdB.y);
                  domH = bHz;
                } else {
                  sUv = bDomUvY; sDx = bDxY; sDy = bDyY; domF = bDomFy;
                  sunTan = CANYON_TOP_ROT * sdB.xz;
                  domH = bHy;
                }
                sunTan.x *= domF;
                sDx.x *= domF;
                sDy.x *= domF;
                float sh1 = textureGrad(uBiomeRockDetail, vec3(sUv + sunTan * 0.014, 0.0), sDx, sDy).b;
                float sh2 = textureGrad(uBiomeRockDetail, vec3(sUv + sunTan * 0.030, 0.0), sDx, sDy).b;
                float occB = max(sh1 - domH - 0.05, (sh2 - domH - 0.10) * 0.82);
                microSunShadow *= 1.0 - clamp(occB * 2.2, 0.0, 0.48) * bioShadowFade;
              }
            }
          }
          #endif

          // --- WALL BLOCKS (terrain walls): beds and joints laid along the wall and up the strata, at two scales ---
          #ifdef CANYON_HAS_TRAIL
          {
            vec2 wbM = vec2(vWallS, hStrat);
            vec2 wbDx = dFdx(wbM), wbDy = dFdy(wbM);
            if (wallBlockW > 0.02) {
              vec3 wbT = vec3(wallTan.x, 0.0, wallTan.y) * sign(wsGrad);
              vec3 wbV = normalize(cameraPosition - wPos);
              vec3 wbS = normalize(uSunDir);
              // Soft shale breaks into smaller, shallower pieces than the cliff formers
              float wbHard = mix(0.45, 1.0, smoothstep(0.28, 0.70, formationHardness));
              // Jointing comes in swarms: ~40-90 m stretches are well broken, others stay massive
              float wbSwarm = smoothstep(0.32, 0.66, canyonFbm2(wbM * vec2(0.016, 0.021) + 17.3));

              // Large joints: the same map at ~62 m, so big faces break into buttress-sized blocks out to ~900 m
              float wbFar = (1.0 - smoothstep(450.0, 900.0, camDist)) * wallBlockW * wbHard * mix(0.30, 0.85, 1.0 - wbSwarm);
              float bigTone = 1.0;
              if (wbFar > 0.02) {
                const float scB = 0.0162;
                vec4 big = wallBlockTap(uBiomeRockDetail, wbM * scB, wbDx * scB, wbDy * scB, 31.0);
                vec2 bn = (big.rg * 2.0 - 1.0) * wbFar;
                chiselFacetOffW += (wbT * bn.x + vec3(0.0, bn.y * 0.45, 0.0)) * 0.85;
                bigTone = mix(1.0, 0.80 + big.b * 0.34, wbFar);
                chiselJointAO *= 1.0 - big.a * 0.42 * wbFar;
              }

              // Blocks of 0.5-4 m, with parallax so cracks and set-back blocks have real depth close up
              float wbNear = (1.0 - smoothstep(35.0, 120.0, camDist)) * wallBlockW * wbHard * mix(0.60, 1.0, wbSwarm);
              if (wbNear > 0.02) {
                const float scN = 0.075;
                const float wbDepthM = 0.55;
                vec2 wbUv = wbM * scN;
                vec2 gx = wbDx * scN, gy = wbDy * scN;
                #ifndef CANYON_MOBILE_LITE
                float wbPar = (1.0 - smoothstep(22.0, 45.0, camDist)) * wbNear;
                if (wbPar > 0.02) {
                  vec2 slide = vec2(dot(wbV, wbT) * abs(wsGrad), wbV.y) / max(dot(wbV, wNorm), 0.35) * (wbDepthM * scN * wbPar);
                  vec2 base = wbUv;
                  for (int k = 0; k < 3; k++) {
                    float pd = 1.0 - wallBlockTap(uBiomeRockDetail, wbUv, gx, gy, 7.0).b;
                    wbUv = mix(wbUv, base - slide * pd, 0.7);
                  }
                }
                #endif
                vec4 blk = wallBlockTap(uBiomeRockDetail, wbUv, gx, gy, 7.0);
                vec2 kn = (blk.rg * 2.0 - 1.0) * wbNear;
                microOffW += (wbT * kn.x + vec3(0.0, kn.y, 0.0)) * 1.15;
                biomeDetailAO *= mix(1.0, clamp(0.50 + blk.b * 0.74, 0.35, 1.08) * (1.0 - blk.a * 0.55), wbNear);
                wallBlockTone = mix(1.0, 0.74 + blk.b * 0.42, wbNear);
                #ifndef CANYON_MOBILE_LITE
                // Sun shadows cast by proud blocks and into cracks
                float wbShF = (1.0 - smoothstep(35.0, 80.0, camDist)) * wbNear;
                float wbSn = dot(wbS, wNorm);
                if (wbShF > 0.02 && wbSn > 0.02) {
                  vec2 sunUv = vec2(dot(wbS, wbT) * abs(wsGrad), wbS.y) / max(wbSn, 0.22) * (wbDepthM * scN);
                  float so1 = wallBlockTap(uBiomeRockDetail, wbUv + sunUv * 0.12, gx, gy, 7.0).b - blk.b - 0.12;
                  float so2 = wallBlockTap(uBiomeRockDetail, wbUv + sunUv * 0.30, gx, gy, 7.0).b - blk.b - 0.30;
                  microSunShadow *= 1.0 - clamp(max(so1, so2) * 6.0, 0.0, 0.70) * wbShF;
                }
                #endif
              }
              wallBlockTone *= bigTone;
            }
          }
          #endif

          #ifndef CANYON_FAR_MESA
            // Rock-locked normal-map horizon self-shadowing (zero extra texture fetches & 100% locked to hex cracks!)
            if (cliffVertical > 0.15 && camDist < 260.0) {
              vec3 sd = normalize(uSunDir);
              float baseNdl = dot(wNorm, sd);
              if (baseNdl > -0.25) {
                vec3 microN = normalize(wNorm + macroOffW * 1.15 + microOffW * 0.75 + chiselFacetOffW * 0.65);
                float microNdl = dot(microN, sd);
                float cavityDepth = 1.0 - clamp(rockArm.x * chiselJointAO, 0.15, 1.0);
                float graze = clamp(1.0 - max(0.0, baseNdl) * 0.80, 0.30, 1.0);
                float slopeOcc = max(0.0, baseNdl - microNdl) * 1.15 + cavityDepth * graze * 0.62;
                float fadeMs = (1.0 - smoothstep(150.0, 260.0, camDist)) * cliffVertical;
                microSunShadow *= 1.0 - clamp(slopeOcc, 0.0, 0.60) * fadeMs;
              }
            }
          #endif
          #endif
        }

        // Normalize photoscan diffuse around 1.0 using mostly luminance so red formations stay natural & crisp
        vec3 meanCliff = mix(vec3(0.235, 0.148, 0.088), vec3(0.285, 0.258, 0.222), triW.y);${rockDbg(`
        #ifdef CANYON_ROCK_DEBUG
          if (RDBG(4)) rockPhotoCol = meanCliff;
        #endif`)}
        vec3 chromaDetail = clamp(rockPhotoCol / meanCliff, vec3(0.38), vec3(1.55));
        float lumDetail = clamp(dot(rockPhotoCol, vec3(0.299, 0.587, 0.114)) / dot(meanCliff, vec3(0.299, 0.587, 0.114)), 0.38, 1.55);
        vec3 rockDetailMult = mix(vec3(lumDetail), chromaDetail, 0.16);
        // Photo contrast eases off with distance (to 75% by 500 m) and on massive units past 50-140 m (to 88%), so the
        // scan's grain does not read as fine stripes on far walls; the Ultra boost applies only within 150 m. One
        // contrast scale for every axis and unit, never a switch of UV scale, so nothing seams. (The plan's 35% / 55%
        // turned 200-400 m walls to plaster once the cliff photo was de-banded: that grain is now what reads as rock.)
        float photoContrast = (1.0 - smoothstep(200.0, 500.0, camDist) * 0.25) *
          (1.0 - smoothstep(0.78, 0.86, formationHardness) * smoothstep(50.0, 140.0, camDist) * 0.12) *
          (1.0 + uTexSharpness * 0.14 * canyonNearSharp);
        rockDetailMult = clamp(mix(vec3(1.0), rockDetailMult, photoContrast), vec3(0.32), vec3(1.68));

        // Broad weathering panels (canyonWallTone, ~100 m + ~300 m), scaled to about +-15% on soft units and +-23%
        // on hard cliff formers. Same centre tone as before, (1.0, 0.94, 0.88), so the walls' mean colour does not
        // shift. One field for every rock mesh, so terrain, arches, formations and far mesas match where they meet.
        #ifdef CANYON_HAS_TRAIL
          vec4 wallMeta = vWallMeta;
        #else
          const vec4 wallMeta = vec4(0.0, 0.5, 0.0, 1.0);
        #endif
        float macroWeather = canyonWallTone(wPos);
        vec3 macroTone = max(vec3(1.0, 0.94, 0.88) + (macroWeather - 0.5) * vec3(0.28, 0.24, 0.16) *
          (1.4 * mix(0.75, 1.2, formationHardness)), vec3(0.55));
        rockDetailMult *= macroTone;${rockDbg(`
        #ifdef CANYON_ROCK_DEBUG
          if (RDBG(512)) rockDetailMult /= macroTone;
        #endif`)}

        // Cross-bed sets in the Coconino / Wingate dune units. Set boundaries are a 1D jittered-cell lookup on the
        // strata height of the bed data (plus a +-2 m wobble), and every bed contact: nominal every 9 m, each moved +-0.4 T by hash, so sets run ~2-16 m with no lattice.
        // Each set hashes its own foreset dip (12-28 deg), dip azimuth and laminae spacing (0.25-0.6 m). Laminae fade
        // by footprint (gone by ~120 m); the darker set bases fade by footprint further out (~400 m).
        if (coconinoMask > 0.01${rockDbg(' && !RDBG(256)')}) {
          float setH = hStrat + (canyonNoise2(wPos.xz * 0.034 + vec2(wPos.y * 0.021, 5.3)) - 0.5) * 4.0;
          float xbCell = floor(setH * (1.0 / 9.0));
          float xbU = setH * (1.0 / 9.0) - xbCell;
          float xbJ0 = (canyonHash21(vec2(xbCell, 3.7)) - 0.5) * 0.8;
          float xbJ1 = (canyonHash21(vec2(xbCell + 1.0, 3.7)) - 0.5) * 0.8;
          float xbId = xbU < xbJ0 ? xbCell - 1.0 : (xbU >= 1.0 + xbJ1 ? xbCell + 1.0 : xbCell);
          // Height above the set's base; a set from cell - 1 starts >= 5 m lower, so its base seam is out of reach.
          float xbAbove = xbId > xbCell ? (xbU - 1.0 - xbJ1) * 9.0 : (xbId < xbCell ? 9.0 : (xbU - xbJ0) * 9.0);
          vec2 xbHa = canyonHash22(vec2(xbId, 11.9));
          vec2 xbDir = normalize(canyonHash22(vec2(xbId, 27.3)) * 2.0 - 1.0 + vec2(1e-3));
          float xbDip = tan(radians(12.0 + 16.0 * xbHa.x));
          float xbPhase = (setH + dot(wPos.xz, xbDir) * xbDip) / mix(0.25, 0.6, xbHa.y) + xbHa.x * 17.0;
          float xbLamW = 1.0 - smoothstep(0.25, 0.5, fwidth(xbPhase));
          float xbT = fract(xbPhase);
          float xbLamAmp = (0.55 + 0.45 * canyonHash21(vec2(floor(xbPhase), xbId * 1.37 + 5.1))) * xbLamW;
          float xbLam = (xbT * (1.0 - xbT) * 4.0 - 0.667) * xbLamAmp;
          // Set bases darken, and so does every bed contact of the bed data (a bed contact always ends a set)
          float xbSeam = max(1.0 - smoothstep(0.0, 0.6, xbAbove), (1.0 - smoothstep(0.0, 0.6, bedData.r)) * smoothstep(1.5, 4.0, bedData.b)) *
            (1.0 - smoothstep(0.3, 0.6, fwidth(setH)));
          float xbTone = (fract(xbHa.x * 7.31 + xbHa.y * 3.17) - 0.5) * 0.06;
          rockDetailMult *= 1.0 + (xbLam * (0.13 + isVermilion * 0.07) + xbTone - xbSeam * 0.10) * coconinoMask;
          macroOffW.y += (1.0 - 2.0 * xbT) * xbLamAmp * (1.0 - smoothstep(35.0, 60.0, camDist)) *
            (0.10 + isVermilion * 0.06) * coconinoMask;
        }

        float rockCavityAO = clamp(mix(0.24, 1.0, rockArm.x) * chiselJointAO * biomeDetailAO, 0.16, 1.0);
        vec3 bedrockAlbedo = strataSample.rgb * (1.0 + subBedTone) * wallBlockTone * rockDetailMult * mix(0.76, 1.0, chiselJointAO);
        // Apply biome-specific geological feature coloring (quartz veins, calcite marble swirls, chalk flutes, mud cracks)
        if (biomeFeatureMask > 0.01) {
          float featMix = clamp(biomeFeatureMask * uBiomeParams.z * (1.0 - rubbleMask * 0.45), 0.0, 0.62);
          bedrockAlbedo = mix(bedrockAlbedo, uBiomeVeinColor * mix(vec3(1.0), rockDetailMult, 0.45), featMix);
        }
        // Black Gorge: pale pegmatite dikes cut across the dark rock in two slanting families, each dike with its own
        // place and width, pinching out and swelling along its length
        if (uBiomeParams.x > 1.5 && uBiomeParams.x < 2.5) {
          float dkWarp = (canyonNoise2(wPos.xz * 0.021 + wPos.y * vec2(0.017, -0.014)) - 0.5) * 11.0 +
            (canyonNoise2(wPos.xz * 0.11 + wPos.y * vec2(0.09, 0.12) + 4.7) - 0.5) * 1.3 +
            (canyonNoise2(wPos.xz * 0.9 + wPos.y * vec2(0.7, 0.8)) - 0.5) * 0.5 * (1.0 - smoothstep(40.0, 120.0, camDist));
          float dkSwell = canyonNoise2(wPos.xz * 0.013 + wPos.y * vec2(-0.012, 0.016) + 9.1);
          float dike = 0.0;
          for (int k = 0; k < 2; k++) {
            float along = k == 0 ? dot(wPos, vec3(0.42, 0.78, 0.31)) + dkWarp : dot(wPos, vec3(-0.55, 0.60, 0.48)) - dkWarp * 0.8;
            float period = k == 0 ? 46.0 : 71.0;
            float cell = floor(along / period);
            vec2 dh = canyonHash22(vec2(cell, 23.0 + float(k) * 17.0));
            float dM = abs(along - (cell + 0.3 + 0.4 * dh.x) * period);
            float halfW = mix(0.25, 2.1, dh.y * dh.y) * smoothstep(0.24, 0.60, k == 0 ? dkSwell : 1.0 - dkSwell);
            float px = max(fwidth(along), 0.08);
            dike = max(dike, (1.0 - smoothstep(halfW, halfW + px, dM)) * min(1.0, halfW / px) * step(0.02, halfW));
          }
          vec3 pegmatite = vec3(0.25, 0.215, 0.195) * rockDetailMult;
          bedrockAlbedo = mix(bedrockAlbedo, pegmatite, dike * 0.72 * (1.0 - rubbleMask) * smoothstep(0.55, 0.85, formationHardness) * smoothstep(0.15, 0.6, cliffVertical));
        }

        // --- TALUS BOULDER FIELDS, APERIODIC SHALE RIBS & COORDINATE-INVARIANT EROSIONAL GULLIES ---
        vec3 rubbleOffW = vec3(0.0);
        float rillAO = 1.0;
        if (rubbleMask > 0.02) {
          float closePebbleW = 1.0 - smoothstep(25.0, 75.0, camDist);
          #ifdef CANYON_MOBILE_LITE
            vec3 gravCol = sampleTriplanarAlbedo(uGravelDiff, uCaprockDiff, wPos + vec3(11.4, 3.7, -8.9), triW, 0.14);
            rubbleOffW = sampleTriplanarWorldNormalOffset(uGravelNor, uCaprockNor, wPos + vec3(11.4, 3.7, -8.9), triW, 0.14) * 0.90;
            float gullyCrease = 0.0;
          #else
          // Unified stochastic anti-tiled fallen talus boulders handing off smoothly into fine scree up close (<75m)
          vec3 boulderCol;
          vec3 boulderOff;
          sampleTriplanarHexAlbedoNormal(
            uCaprockDiff, uCaprockDiff,
            uCaprockNor, uCaprockNor,
            wPos + vec3(11.4, 3.7, -8.9), triW, 0.092,
            boulderCol, boulderOff
          );
          vec3 gravCol = boulderCol;
          rubbleOffW = boulderOff * 0.96;

          #ifndef CANYON_FAR_MESA
            if (camDist < 145.0) {
              float slabW = 1.0 - smoothstep(90.0, 145.0, camDist);
              vec3 slabTalusOff = sampleTriplanarWorldNormalOffset(uCaprockNor, uCaprockNor, (wPos + vec3(4.1, 1.9, -6.3)) * 1.04, triW, 0.125);
              rubbleOffW += slabTalusOff * (0.58 * slabW);
            }
            if (closePebbleW > 0.02) {
              vec3 fineGrav = sampleTriplanarAlbedo(uGravelDiff, uGravelDiff, wPos, triW, 0.24);
              vec3 fineOff = sampleTriplanarWorldNormalOffset(uGravelNor, uGravelNor, wPos, triW, 0.24);
              gravCol = mix(boulderCol, fineGrav, closePebbleW);
              rubbleOffW = mix(rubbleOffW, fineOff * 0.92, closePebbleW * 0.65);
            }
          #endif

          // Aperiodic resistant interbedded siltstone/sandstone ledges poking sporadically through shale slopes!
          float hBench = wPos.y + canyonStrataDipOffset(wPos.xz) + (macroNoise - 0.5) * 3.2;
          float ribWave = canyonNoise2(vec2(hBench * 0.15, 2.9)) * canyonNoise2(vec2(hBench * 0.38, 8.1));
          float ribPatch = smoothstep(0.32, 0.72, canyonFbm2(wPos.xz * 0.022 + vec2(4.1, 1.3)));
          float emergingRib = smoothstep(0.42, 0.64, ribWave) * ribPatch;
          rubbleMask *= (1.0 - emergingRib * 0.78);
          rubbleOffW.y += (emergingRib - smoothstep(0.28, 0.42, ribWave) * ribPatch * 0.35) * 0.65;

          // Pure world-space downslope erosional gullies & rockfall chutes (ZERO normal-dot corduroy striping!)
          vec2 downSlope = normalize(wNorm.xz + vec2(1e-4));
          vec2 acrossSlope = vec2(-downSlope.y, downSlope.x);
          vec2 gCoord1 = wPos.xz * 0.036 + vec2(macroNoise * 1.4, midNoise * 0.8) + downSlope * (wPos.y * 0.004);
          vec2 gCoord2 = (CANYON_ANTI_ROT * wPos.xz) * 0.088 + vec2(midNoise * 1.1, macroNoise * 0.9);
          float rillRaw1 = canyonFbm2(gCoord1) - 0.5;
          float rillRaw2 = canyonNoise2(gCoord2 + vec2(0.0, wPos.y * 0.010)) - 0.5;
          float rill1 = abs(rillRaw1) * 2.0;
          float rill2 = abs(rillRaw2) * 2.0;
          float gullyCrease = 1.0 - smoothstep(0.02, 0.34, rill1 * 0.68 + rill2 * 0.32);
          float rillSideTilt = (sign(rillRaw1) * (1.0 - rill1) * 0.58 + sign(rillRaw2) * (1.0 - rill2) * 0.32);
          rubbleOffW += vec3(acrossSlope.x * rillSideTilt, -gullyCrease * 0.20, acrossSlope.y * rillSideTilt);
          rillAO = 1.0 - gullyCrease * 0.40;
          #endif

          float gravLum = clamp(dot(gravCol, vec3(0.3, 0.59, 0.11)) / mix(0.26, 0.22, closePebbleW), 0.42, 1.58);
          // Keep talus/bench rubble tightly anchored to the local geological formation color (works across all 6 biomes!)
          vec3 screeBase = mix(strataSample.rgb * 0.92, strataSample.rgb * vec3(1.04, 0.98, 0.90) + vec3(0.02, 0.015, 0.01), 0.26);
          vec3 screeAlbedo = screeBase * gravLum * mix(0.70, 1.06, 1.0 - gullyCrease);

          bedrockAlbedo = mix(bedrockAlbedo, screeAlbedo, rubbleMask * 0.72);
          rockCavityAO = mix(rockCavityAO, clamp(0.46 + 0.54 * gravLum, 0.30, 1.0) * rillAO, rubbleMask * 0.68);
        }

        vec3 rockAlbedo = bedrockAlbedo;

        // Biome-matched mineral dust settling on flat ledges & caprock benches (excluding active trail)
        float ledgeDust = flatSlope * (1.0 - trailPresence) * (0.40 + 0.60 * midNoise) * (1.0 - uBiomeGeoStyle.y * 0.85);
        rockAlbedo = mix(rockAlbedo, strataSample.rgb * vec3(1.12, 1.06, 0.96) + vec3(0.03, 0.022, 0.014), ledgeDust * 0.30);

        // --- INNER-GORGE METAMORPHIC FOLIATION & GRANITE/QUARTZ DIKES (<14% height) ---
        // (Coupled to local biome basement strata — charcoal Vishnu Schist in Kaibab/Black Gorge, marble/coral veins elsewhere!)
        float vishnuMask = (1.0 - smoothstep(0.08, 0.135, strataCoord)) * cliffVertical * (1.0 - uBiomeGeoStyle.y * 0.65);
        if (vishnuMask > 0.01) {
          vec2 vTan = normalize(vec2(-wNorm.z, wNorm.x) + vec2(1e-4));
          vec2 schCoord = (CANYON_ANTI_ROT * wPos.xz) * 0.095 + vec2(wPos.y * 0.014, -wPos.y * 0.022);
          float fol = canyonFbm2(schCoord + vec2(macroNoise * 1.8, midNoise * 0.9));
          float dikeNoise = canyonFbm2(wPos.xz * 0.032 + vec2(wPos.y * 0.026, -wPos.y * 0.018) + vec2(fol * 1.4));
          float graniteVein = (1.0 - smoothstep(0.015, 0.075, abs(dikeNoise - 0.52))) * smoothstep(0.42, 0.74, fol);
          vec3 darkBasement = clamp(strataSample.rgb * 0.85, vec3(0.04), vec3(0.42)) * rockDetailMult * (0.76 + 0.48 * fol);
          vec3 quartzTint = mix(vec3(0.45, 0.46, 0.48), vec3(0.56, 0.39, 0.33), smoothstep(0.01, 0.14, strataSample.r - strataSample.b));
          vec3 mineralVein = mix(strataSample.rgb * 1.38 + vec3(0.10, 0.09, 0.08), quartzTint, 0.45) * mix(vec3(1.0), rockDetailMult, 0.72);
          rockAlbedo = mix(rockAlbedo, mix(darkBasement, mineralVein, graniteVein * 0.80), vishnuMask * 0.68);
          chiselFacetOffW += vec3(vTan.x, 0.12, vTan.y) * ((fol - 0.5) * 0.85 * vishnuMask);
        }

        // --- BROAD VERTICAL DESERT VARNISH TAPESTRIES & FRESH ROCKFALL FRACTURE SCARS ---
        // Guarded to vertical non-mountain non-rubble rock faces on desktop so flat trail & far mesas skip ~40 hashes/px
        float varnishGloss = 0.0;
        #ifndef CANYON_MOBILE_LITE
        if (cliffVertical > 0.01 && uBiomeGeoStyle.y < 0.99 && rubbleMask < 0.98${rockDbg(' && !RDBG(128)')}) {
          // Curtains and streaks are keyed on world xz alone, so a curtain is the same column at every height and hangs
          // plumb on a wall of any orientation (the old (x - z) / (x + z) axes stretched them sideways on walls running
          // along them). Not dot(wPos.xz, wallTan): hundreds of metres from the origin that jumps with every facet's
          // normal. Height enters only through a slow warp (a gentle meander) and the curtains' reach.
          float warpV = canyonNoise2(wPos.xz * 0.022 + vec2(wPos.y * 0.005, 1.3));
          // Down its length a curtain thins, breaks and resumes: a value noise over xz (~11 m) blended between layers
          // ~34 m apart up the strata (so nothing slants), instead of one uniform bar with ruler-straight sides
          float cbK = hStrat * (1.0 / 34.0);
          float cbI = floor(cbK);
          vec2 cbUv = wPos.xz * 0.09 + warpV * vec2(1.1, -0.8);
          float runnelTint = 0.0;
          float curtainBody = mix(
            canyonNoise2(cbUv + cbI * vec2(7.31, 3.17)),
            canyonNoise2(cbUv + (cbI + 1.0) * vec2(7.31, 3.17)),
            smoothstep(0.0, 1.0, cbK - cbI)
          );
          #ifdef CANYON_HAS_TRAIL
            // Terrain: separate streaks, each hanging from a lip, darkest at its top, narrowing and fading down to an
            // end of its own. They thicken and merge only under the worker's pour-off sources (rim low points, side
            // drainages, seeded ~46 m / ~17 m peaks along each wall: aWallMeta.r, spread ~28 m along the wall on the
            // main thread so no streak ends on the plumb line where a pour-off starts). Between streaks the rock
            // shows. Fine structure (edge wander, pinching, ~2 m drips) fades out over 160-450 m, and the streak edges
            // soften with distance, so far walls get a soft darker tone under their lips instead of shimmer.
            float fineW = 1.0 - smoothstep(160.0, 450.0, camDist);
            // Edges wander up to ~0.35 m sideways down the fall (two waves of height): plumb, but never ruled
            vec2 sXZ = wPos.xz + vec2(sin(wPos.y * 0.83 + warpV * 9.0), sin(wPos.y * 0.57 + warpV * 7.0 + 1.7)) * (0.35 * fineW);
            // ~6 m streaks with ~2 m drips in them; the drips drift with height (~17 m) so each starts, thins and
            // ends on its own
            float fineStreak = canyonFbm2(sXZ * 0.16 + vec2(warpV * 1.4, 4.7));
            float dripN = mix(0.5, canyonNoise2(sXZ * 0.47 + vec2(wPos.y * 0.06, 2.3) + warpV * 0.8), fineW);
            float streakV = 0.5 + (fineStreak - 0.5) * 0.9 + (dripN - 0.5) * 0.8;
            // A ~3.5 m value that stays the same down each streak's fall: its length, strength, start and pinch phase
            float streakLen = canyonNoise2(sXZ * 0.29 + vec2(warpV * 0.6, 17.3));
            // Pour-off strength, broken along the wall by a ~14 m noise
            float gateN = canyonNoise2(wPos.xz * 0.07 + vec2(warpV * 1.7, 8.3));
            float pour = clamp(wallMeta.r * mix(0.5, 1.5, gateN), 0.0, 1.0);
            float scarGate = 1.0 - smoothstep(0.05, 0.35, wallMeta.r);
            // Each streak starts 0.3-8 m under its lip (bedData.a: metres below the nearest hard lip at or above), or
            // as far under the top of a harder bed (bedData.g > 0: the contact above is a lip), so tops are ragged
            float sTop = mix(0.3, 8.0, dripN * 0.5 + (1.0 - streakLen) * 0.5);
            float lipC = (bedSide < -0.25 && bedData.g > 0.04) ? bedData.r : 99.0;
            // Lengths 2-25 m anywhere on a hard face; under a pour-off the longest run most of the wall
            float sLen = mix(2.0, 25.0, streakLen * streakLen) + sqrt(pour) * mix(15.0, 130.0, streakLen);
            // Under a pour-off water also runs down walls with no lip for a long way up (soft or thinly bedded rock):
            // there a streak swells and thins every 40-75 m as if 20-80% of the way down its fall, each at a phase
            // of its own. Smooth (no restart line) and pushed out of reach where the pour-off is weak.
            float sVirt = 0.2 + 0.3 * (1.0 + sin(wPos.y * (6.2832 / mix(40.0, 75.0, streakLen)) + streakLen * 6.2832));
            float sLipD = min(bedData.a, sTop + sLen * sVirt + (1.0 - smoothstep(0.03, 0.14, pour)) * 400.0);
            float sStart = smoothstep(sTop - 0.5, sTop + 1.0, min(sLipD, lipC));
            float sFall = clamp((sLipD - sTop) / max(sLen, 1.0), 0.0, 1.0);${rockDbg(`
            #ifdef CANYON_ROCK_DEBUG
              if (RDBG(131072)) { sFall = 0.0; sStart = 1.0; }
            #endif`)}
            // Threshold on the streak field: lower under a pour-off (more and wider streaks, merging into a sheet only
            // under a strong one), higher on softer beds (streaks thin out over them instead of stopping on a ruled
            // contact), rising down the fall so every streak narrows to its own end (a tall peak lasts longest), and
            // swelling / pinching each streak by up to ~0.5 m along its fall
            float hardV = smoothstep(0.15, 0.60, formationHardness);
            float sPinch = (sin(wPos.y * 1.3 + streakLen * 17.0) + sin(wPos.y * 0.53 + streakLen * 29.0)) * 0.05 * fineW;
            float sThr = mix(0.52, 0.445, smoothstep(0.0, 0.5, pour)) + sFall * 0.24 + (1.0 - hardV) * 0.13 + sPinch;
            float sEdge = mix(0.035, 0.18, smoothstep(160.0, 650.0, camDist));
            // Crisp edge, darker core
            float sCore = smoothstep(sThr - sEdge, sThr + sEdge, streakV) * (0.6 + 0.4 * smoothstep(sThr, sThr + 0.16, streakV));
            // Near (inside 45-110 m) a ~6 m streak is a broad smudge: there it is a light stain carrying a few thin
            // runnels, a dark-brown tint of the rock (applied below, after the varnish colour)
            float thinStreakW = 1.0 - smoothstep(45.0, 110.0, camDist);${rockDbg(`
            #ifdef CANYON_ROCK_DEBUG
              if (RDBG(67108864)) thinStreakW = 0.0;
            #endif`)}
            if (thinStreakW > 0.0 && sCore > 0.0) {
              // Runnels are where a ~1.7 m value noise over xz alone crosses 0.5: each crossing is a plumb line on
              // the wall (no height in the noise, so no forks or loops), its distance along the wall from the
              // noise's gradient along the wall (finite differences, vertex normal), so every runnel has the
              // width it is given and wall relief barely moves it. Crossings where the contour runs along the
              // wall are dropped. Sideways wander: two value noises over ~25 m of height, +-0.25 m.
              // Eight value noises, no texture fetch.
              vec2 rWander = (vec2(
                canyonNoise2(vec2(wPos.y * 0.04, wPos.x * 0.05 + 3.1)),
                canyonNoise2(vec2(wPos.y * 0.04 + 7.7, wPos.z * 0.05))
              ) - 0.5) * 0.5;
              vec2 rP = (CANYON_ANTI_ROT * (wPos.xz + rWander)) * 0.6 + vec2(31.7, 5.3);
              float rN = canyonNoise2(rP);
              vec2 rG = vec2(canyonNoise2(rP + vec2(0.03, 0.0)), canyonNoise2(rP + vec2(0.0, 0.03))) - rN;
              vec2 rTan = CANYON_ANTI_ROT * normalize(vec2(-wNorm.z, wNorm.x) + vec2(1e-4));
              float rGt = abs(dot(rG, rTan)) * (0.6 / 0.03);
              float rDist = abs(rN - 0.5) / max(rGt, 1e-3);
              float rCross = smoothstep(0.35, 0.6, abs(dot(rG, rTan)) / max(length(rG), 1e-5));
              // Which runnels exist (about half; the streak mask groups them), their width and how far they run:
              // a ~1.9 m noise over xz, so constant down each runnel
              float rPick = canyonNoise2(rP * 0.9 + vec2(-7.1, 22.9));
              float rKeep = smoothstep(0.36, 0.48, rPick);
              float rH = fract(rPick * 37.13);
              // Each runnel starts 0-2 m under the streak's top (so under each lip), darkest there, and narrows to
              // half and fades to a fifth over 0.5-1.3x the streak's length
              float rDown = sLipD - sTop - rH * 2.0;
              float rLen = max(sLen * mix(0.5, 1.3, fract(rH * 7.31)), 4.0);
              float rFall = clamp(rDown / rLen, 0.0, 1.0);
              // Width and strength swell and pinch along the fall (~3 m value noise), breaking where it runs low;
              // a ~0.7 m one makes the edges ragged
              float rSwell = canyonNoise2(vec2(wPos.y * 0.33, rPick * 41.0));
              float rRag = canyonNoise2(vec2(wPos.y * 1.4, rPick * 53.0 + 9.1));
              float rRad = mix(0.09, 0.20, rH) * mix(1.0, 0.5, rFall) * (0.6 + 0.8 * rSwell) * (0.7 + 0.6 * rRag);
              // 0.18-0.4 m wide at the top. Under ~2 px wide it is widened and weakened by the same factor
              float rRadMin = camDist * 0.0017;
              float rAA = rRad / max(rRad, rRadMin);
              rRad = max(rRad, rRadMin);
              // Soft-edged (no flat-topped core): a hard core at one tone reads as a pen line
              float rProf = 1.0 - smoothstep(0.0, 1.0, rDist / rRad);
              runnelTint = rProf * rAA * rKeep * rCross *
                smoothstep(-0.3, 0.5, rDown) * (1.0 - 0.8 * rFall) * smoothstep(0.12, 0.40, rSwell) *
                smoothstep(0.0, 0.35, sCore) * thinStreakW;
              sCore *= mix(1.0, 0.34, thinStreakW);
            }
            float sFade = 1.0 - sFall * mix(0.5, 1.0, sFall);
            // Far away (no streaks resolved) the tone also fades down from the lip, so a thin hard band under a
            // pour-off reads as a stain hanging from its lip rather than a filled box
            float farW = smoothstep(300.0, 650.0, camDist);
            sFade *= mix(1.0, 0.5 + 0.5 * exp(-min(max(sLipD - sTop, 0.0) / 14.0, 40.0)), farW);
            float varnishShape = sCore * sFade * sStart * mix(0.72, 1.0, streakLen);
            float hardCliff = smoothstep(0.08, 0.40, formationHardness);
            const float bodyFloor = 0.45;
            const float varnishDark = 0.46;
          #else
            float fineStreak = canyonFbm2(wPos.xz * 0.16 + vec2(warpV * 1.4, 4.7));
            // ~6 m streaks inside each curtain, softened past 400 m so they never alias
            float streakFloor = mix(0.15, 0.60, smoothstep(400.0, 900.0, camDist));
            float broadCurtain = canyonFbm2(wPos.xz * 0.028 + warpV * vec2(0.9, -0.7));
            // Where curtains run and where they stop (~130 m tall cells up the strata), so they do not span every wall
            float curtainReach = canyonNoise2(wPos.xz * 0.012 + vec2(hStrat * 0.0075, 2.9));
            float curtainGate = smoothstep(0.15, 0.45, curtainReach) * smoothstep(0.42, 0.74, broadCurtain);
            float scarGate = smoothstep(0.30, 0.60, 1.0 - curtainReach);
            float lipReach = mix(20.0, 120.0, smoothstep(0.25, 0.75, warpV));
            float streakTerm = mix(streakFloor, 1.0, smoothstep(0.36, 0.64, fineStreak));
            // Varnish hangs from hard lips: full strength just under a lip, fading over 20-120 m down (per curtain),
            // none above the highest lip. Kept provably finite (exponent capped, divisor >= 1 m, mask clamped below):
            // on SwiftShader this term came out non-finite on a few far-wall pixels and drew world-locked black dots
            float lipAnchor = exp(-min(bedData.a / max(lipReach, 1.0), 40.0));${rockDbg(`
            #ifdef CANYON_ROCK_DEBUG
              if (RDBG(131072)) lipAnchor = 1.0;
            #endif`)}
            float varnishShape = curtainGate * lipAnchor * streakTerm;
            float hardCliff = smoothstep(0.42, 0.85, formationHardness);
            const float bodyFloor = 0.15;
            const float varnishDark = 0.58;
          #endif
          // Steep faces only (past ~70 deg): on sloping risers the plumb columns would read as smudges
          float varnishMask =
            smoothstep(0.55, 0.95, cliffVertical) *
            hardCliff *
            (1.0 - rubbleMask * 0.75) *
            (1.0 - uBiomeGeoStyle.y) *
            smoothstep(0.14, 0.28, strataCoord) *
            varnishShape *
            mix(bodyFloor, 1.0, smoothstep(0.30, 0.70, curtainBody));
          varnishMask = clamp(varnishMask, 0.0, 1.0);
          rockAlbedo = mix(rockAlbedo, vec3(0.058, 0.040, 0.038) * mix(vec3(1.0), rockDetailMult, 0.78), varnishMask * varnishDark);
          // Varnish is a smooth clay-manganese skin: a little glossier than the bare rock
          varnishGloss = varnishMask;
          if (runnelTint > 0.0) {
            // Near runnels darken the rock towards a brown (a multiply, to about 0.6 at most, so a runnel stays a
            // stain on the rock rather than a drawn line): its grain shows
            float runnelMask = clamp(
              smoothstep(0.55, 0.95, cliffVertical) * hardCliff * (1.0 - rubbleMask * 0.75) * (1.0 - uBiomeGeoStyle.y) *
              smoothstep(0.14, 0.28, strataCoord) * mix(0.5, 1.0, smoothstep(0.30, 0.70, curtainBody)) * runnelTint,
              0.0, 1.0);
            rockAlbedo *= mix(vec3(1.0), vec3(0.66, 0.57, 0.49), runnelMask);
            varnishGloss = max(varnishGloss, runnelMask);
          }

          // Freshly sheared rockfall scars expose brighter unweathered stone between dark varnish drapes; plumb
          // columns too, cut to length where the curtains stop (a fresh scar has not varnished yet)
          float scarNoise = canyonFbm2(wPos.xz * 0.019 + vec2(11.4, 5.2)) * scarGate;
          float scarMask =
            cliffVertical *
            (1.0 - varnishMask) *
            (1.0 - rubbleMask * 0.65) *
            (1.0 - uBiomeGeoStyle.y * 0.75) *
            smoothstep(0.64, 0.84, scarNoise) *
            smoothstep(0.16, 0.34, strataCoord);
          vec3 freshRockCol = (strataSample.rgb * 1.28 + vec3(0.048, 0.032, 0.020)) * mix(vec3(1.0), rockDetailMult, 0.82);
          rockAlbedo = mix(rockAlbedo, freshRockCol, scarMask * 0.50);
        }
        #endif

        // --- BAKED WALL WEATHERING (aWallMeta): phone varnish, seeps at hard-over-soft contacts, rim bleaching ---
        float wetGloss = 0.0;
        #ifdef CANYON_HAS_TRAIL
          #ifdef CANYON_MOBILE_LITE
          // Phones: the same streaks as desktop (each from a lip, narrowing and fading to its own end, merging only
          // under pour-offs) from two value noises: ~6 m streaks (also breaking the pour-off strength along the wall)
          // and a ~2.3 m value that gives the drips and, constant down the fall, each streak's length and start
          if (cliffVertical > 0.5 && uBiomeGeoStyle.y < 0.99 && rubbleMask < 0.98${rockDbg(' && !RDBG(128)')}) {
            float mFine = 1.0 - smoothstep(160.0, 450.0, camDist);
            vec2 mXZ = wPos.xz + vec2(sin(wPos.y * 0.83), sin(wPos.y * 0.57 + 1.7)) * (0.35 * mFine);
            float mStreak = canyonNoise2(mXZ * 0.16 + vec2(wPos.y * 0.004, 4.7));
            float mLen = canyonNoise2(mXZ * 0.43 + vec2(3.1, 17.3));
            float mV = 0.5 + (mStreak - 0.5) * 0.75 + (mix(0.5, mLen, mFine) - 0.5) * 0.5;
            float mPour = clamp(wallMeta.r * mix(0.5, 1.5, mStreak), 0.0, 1.0);
            float mTop = mix(0.3, 8.0, mLen);
            float mLipC = (bedSide < -0.25 && bedData.g > 0.04) ? bedData.r : 99.0;
            float mSLen = mix(2.0, 25.0, mLen * mLen) + sqrt(mPour) * mix(15.0, 130.0, mLen);
            // as on desktop, under a pour-off a streak also swells and thins every 40-75 m where no lip is near
            float mLipD = min(bedData.a, mTop + mSLen * (0.2 + 0.3 * (1.0 + sin(wPos.y * (6.2832 / mix(40.0, 75.0, mLen)) + mLen * 6.2832))) +
              (1.0 - smoothstep(0.03, 0.14, mPour)) * 400.0);
            float mFall = clamp((mLipD - mTop) / max(mSLen, 1.0), 0.0, 1.0);
            float mThr =
              mix(0.52, 0.445, smoothstep(0.0, 0.5, mPour)) + mFall * 0.24 +
              (1.0 - smoothstep(0.15, 0.60, formationHardness)) * 0.13 +
              (sin(wPos.y * 1.3 + mLen * 17.0) + sin(wPos.y * 0.53 + mLen * 29.0)) * 0.05 * mFine;
            float mEdge = mix(0.035, 0.18, smoothstep(160.0, 650.0, camDist));
            float mFade = (1.0 - mFall * mix(0.5, 1.0, mFall)) *
              mix(1.0, 0.5 + 0.5 * exp(-min(max(mLipD - mTop, 0.0) / 14.0, 40.0)), smoothstep(300.0, 650.0, camDist));
            float mVarnish =
              smoothstep(0.55, 0.95, cliffVertical) *
              smoothstep(0.08, 0.40, formationHardness) *
              (1.0 - rubbleMask * 0.75) *
              (1.0 - uBiomeGeoStyle.y) *
              smoothstep(0.14, 0.28, strataCoord) *
              smoothstep(mThr - mEdge, mThr + mEdge, mV) * (0.6 + 0.4 * smoothstep(mThr, mThr + 0.16, mV)) *
              mFade *
              smoothstep(mTop - 0.5, mTop + 1.0, min(mLipD, mLipC)) *
              mix(0.72, 1.0, mLen);
            // Kept finite and in range (the exponent is capped above, the divisor >= 1 m)
            mVarnish = clamp(mVarnish, 0.0, 1.0);
            rockAlbedo = mix(rockAlbedo, vec3(0.058, 0.040, 0.038) * mix(vec3(1.0), rockDetailMult, 0.78), mVarnish * 0.62);
            varnishGloss = mVarnish;
          }
          #endif
          // Seeps: water stops on the softer bed under a hard one and leaks out along the contact, darkening a band
          // 1-4 m either side (longer below) on seep-prone stretches (aWallMeta.b). Widened to the pixel footprint with
          // the strength scaled down, so far walls keep the same mean darkening without a sub-pixel line.
          if (wallMeta.b > 0.01 && cliffVertical > 0.2${rockDbg(' && !RDBG(524288)')}) {
            float seepW = (1.0 + 3.0 * wallMeta.b) * mix(1.0, 2.4, step(bedSide, -0.25));
            float seepWpx = max(seepW, hStratFw * 1.5);
            float seepMask =
              wallMeta.b *
              smoothstep(0.06, 0.25, -bedData.g) *
              exp(-bedData.r / seepWpx) * (seepW / seepWpx) *
              smoothstep(0.2, 0.6, cliffVertical) *
              (1.0 - rubbleMask * 0.6) *
              (1.0 - uBiomeGeoStyle.y * 0.7);
            rockAlbedo *= mix(vec3(1.0), vec3(0.60, 0.62, 0.64), seepMask * 0.85);
            wetGloss = seepMask;
          }
          // Rim bleaching: the top ~30 m of a wall below the rim (aWallMeta.a = 1 - exposure) is paler and greyer
          float rimExposure = (1.0 - wallMeta.a) * smoothstep(0.15, 0.5, cliffVertical)${rockDbg(' * (RDBG(1048576) ? 0.0 : 1.0)')};
          rockAlbedo = mix(rockAlbedo, vec3(dot(rockAlbedo, vec3(0.30, 0.59, 0.11))) * 1.10 + 0.012, rimExposure * 0.14);
        #endif

        // --- ALPINE MEADOW GRASS & MOSS, HIGH-ALTITUDE SNOWPACK & BLUE GLACIAL ICE (WORLD-Y ZONATION) ---
        if (uBiomeSurfaceParams.z > 0.01 || uBiomeSurfaceParams.y > 0.01 || uBiomeSurfaceParams.w > 0.01) {
          float mtnPatch = canyonFaceFbm(wPos * 0.0085 + vec3(1.3, 6.2, 5.1), triW);
          float mtnDetail = canyonFaceFbm(wPos * 0.042 + vec3(3.7, 0.9, -8.2), triW);
          float mtnMicro = canyonNoise2(wPos.xz * 0.22 + vec2(wPos.y * 0.14, 1.9));
          // How far the rock's own relief tips this spot upward: snow and turf lodge there, and leave the faces bare
          float ledgeCatch = clamp(macroOffW.y * 0.55 + microOffW.y * 0.25, -0.22, 0.30) * (1.0 - smoothstep(500.0, 1100.0, camDist) * 0.6);
          // Crags and spires: massive rock split by steep joints and broken across by ledges, a tone per block. Laid on
          // the face, so needles and ridges read as fractured stone; snow (below) lodges on the breaks only.
          float cragW = (1.0 - smoothstep(0.30, 0.58, slopeUp)) * uBiomeGeoStyle.y * (1.0 - trailPresence) * smoothstep(35.0, 130.0, camDist);
          float cragBreak = 0.0;
          if (cragW > 0.01) {
            float alongX = abs(wNorm.z) > abs(wNorm.x) ? wPos.x : wPos.z;
            // Two joint sets lean opposite ways; both wander, and die out in patches
            float lean = (mtnPatch - 0.5) * 60.0;
            vec2 jA = vec2(alongX + wPos.y * 0.16 + lean, wPos.y - alongX * 0.22 + lean * 0.7);
            vec2 jB = vec2(alongX - wPos.y * 0.24 - lean, wPos.y + alongX * 0.12);
            float bigN = canyonNoise2(vec2(jA.x * 0.055, jA.y * 0.011));
            float midN = canyonNoise2(vec2(jB.x * 0.15 + 3.1, jB.y * 0.034 + 7.7));
            float brkN = canyonNoise2(vec2(jA.x * 0.020 + 5.5, jA.y * 0.085));
            float cpx = 0.02 + camDist * 0.00009;
            float cracks = max((1.0 - smoothstep(0.0, cpx * 1.6, abs(bigN - 0.5))), (1.0 - smoothstep(0.0, cpx * 2.4, abs(midN - 0.47))) * 0.65);
            float brk = 1.0 - smoothstep(0.0, cpx * 2.0, abs(brkN - 0.52));
            float slab = smoothstep(0.47, 0.53, bigN) * 0.5 + smoothstep(0.44, 0.50, midN) * 0.3 + smoothstep(0.49, 0.55, brkN) * 0.2;
            rockAlbedo *= mix(1.0, mix(0.70, 1.26, slab) * (1.0 - 0.36 * max(cracks, brk * 0.7)), cragW);
            rockCavityAO *= 1.0 - 0.30 * cragW * max(cracks, brk * 0.6);
            chiselFacetOffW += vec3(wNorm.z, 0.0, -wNorm.x) * ((slab - 0.5) * 0.42 * cragW) + vec3(0.0, (brkN - 0.5) * 0.7 * cragW, 0.0);
            // The upper side of a break is where snow can rest
            cragBreak = smoothstep(0.52, 0.535, brkN) * (1.0 - smoothstep(0.545, 0.60, brkN)) * smoothstep(0.38, 0.62, mtnDetail * 0.6 + mtnMicro * 0.4);
          }
          // Bare rock: open fractures some 12 m and 45 m apart, and dark stains where meltwater runs down the walls
          float mtnBare = (1.0 - smoothstep(0.45, 0.80, slopeUp)) * uBiomeGeoStyle.y;
          if (mtnBare > 0.02) {
            float frA = abs(canyonFaceFbm(wPos * 0.021 + 11.7, triW) - 0.5);
            float frB = abs(mtnDetail - 0.5);
            float frPx = camDist * 0.00006;
            float fracture = max((1.0 - smoothstep(0.004, 0.020 + frPx, frA)) * 0.75, (1.0 - smoothstep(0.004, 0.026 + frPx * 2.0, frB)) * 0.45) * smoothstep(0.35, 0.60, mtnPatch);
            float seepRun = canyonNoise2(wPos.xz * 0.11 + vec2(wPos.y * 0.006, 4.4)) * 0.6 + canyonNoise2(wPos.xz * 0.37 + vec2(2.2, wPos.y * 0.015)) * 0.4;
            float seep = smoothstep(0.54, 0.72, seepRun) * smoothstep(0.46, 0.66, canyonNoise2(vec2(dot(wPos.xz, vec2(0.013, 0.017)), wPos.y * 0.017 + 7.7)));
            seep *= cliffVertical * (1.0 - smoothstep(6.5, 6.6, uBiomeParams.x) * 0.5);
            rockAlbedo *= 1.0 - mtnBare * (1.0 - trailPresence) * clamp(fracture * 0.50 + seep * 0.42, 0.0, 0.72);
            rockCavityAO *= 1.0 - fracture * mtnBare * 0.35;
          }

          // 1. Lush Alpine Meadow Grass & Moss (Alpine Gorge: sweeping green mountain pastures across slopes & valley floor, bare Dolomite rock on sheer walls!)
          if (uBiomeSurfaceParams.z > 0.01) {
            float timberlineFade = 1.0 - smoothstep(uBiomeSurfaceParams.x - 50.0, uBiomeSurfaceParams.x + 95.0, wPos.y + (mtnPatch - 0.5) * 110.0);
            // Near-field tuft/soil breakup on a dominant-axis projection, so steep grass faces are not smeared down the XZ noise
            float grassNear = 1.0 - smoothstep(10.0, 110.0, camDist);
            float tuft = 0.5;
            if (grassNear > 0.01) {
              vec3 gAbs = abs(wNorm);
              vec2 gUV = (gAbs.y >= gAbs.x && gAbs.y >= gAbs.z) ? wPos.xz : (gAbs.x > gAbs.z ? wPos.zy : wPos.xy);
              tuft = mix(canyonNoise2(gUV * 0.16 + vec2(1.7, 5.9)), canyonNoise2(gUV * 0.5 + vec2(7.3, 2.1)), 0.6);
              #ifndef CANYON_MOBILE_LITE
              tuft = mix(tuft, canyonNoise2(gUV * 2.4 + vec2(-4.6, 9.8)), 0.45);
              #endif
            }
            // Noise-offset boundary keeps the grass/cliff edge from running as a straight facet line
            // Turf thins out on steep ground, and outcrops break through it in patches
            float outcrop = smoothstep(0.54, 0.68, mtnPatch * 0.45 + mtnDetail * 0.55) * (1.0 - smoothstep(0.78, 0.95, slopeUp));
            float grassSlope = smoothstep(0.42, 0.56, slopeUp + ledgeCatch + (mtnDetail - 0.5) * 0.34 + (tuft - 0.5) * 0.16 * grassNear - outcrop * 0.34);
            float riverClear = isRiverBank > 0.5 ? smoothstep(0.8, 3.2, hAboveRiver) : 1.0;
            alpineGrassMask = grassSlope * timberlineFade * riverClear * (1.0 - trailPresence * 0.90) * uBiomeSurfaceParams.z;
            #ifdef CANYON_PROP_ROCK
              // Loose stones and boulders carry lichen, not lawn
              alpineGrassMask *= 0.12;
            #endif
            // Subtle dark mossy streaks tucked into wet cliff ledges
            float ledgeMoss = smoothstep(0.14, 0.38, slopeUp) * (1.0 - grassSlope) * smoothstep(0.36, 0.70, mtnDetail) * timberlineFade * uBiomeSurfaceParams.z * 0.45;
            // Olive turf, straw-coloured where it dries out on banks, with dark knee-high shrub in clumps 3-8 m across
            vec3 emeraldGrass = mix(vec3(0.058, 0.092, 0.026), vec3(0.128, 0.158, 0.048), clamp(mtnPatch * 0.60 + mtnDetail * 0.40, 0.0, 1.0));
            vec3 sunMeadow = mix(emeraldGrass, vec3(0.215, 0.190, 0.082), smoothstep(0.50, 0.72, mtnDetail) * (0.35 + 0.55 * mtnMicro));
            float shrubN = canyonNoise2(wPos.xz * 0.20 + vec2(9.4, 3.3)) * 0.65 + canyonNoise2(wPos.xz * 0.61 + vec2(1.1, 6.8)) * 0.35;
            float shrubPatch = smoothstep(0.44, 0.62, canyonNoise2(wPos.xz * 0.021 + vec2(4.9, 7.2)));
            float alpineShrub = smoothstep(0.54, 0.62, shrubN) * shrubPatch * smoothstep(12.0, 45.0, camDist);
            sunMeadow = mix(sunMeadow, vec3(0.026, 0.046, 0.018) * (0.7 + 0.7 * mtnMicro), alpineShrub * 0.82);
            vec3 darkMoss = vec3(0.046, 0.068, 0.028) * (0.75 + 0.50 * mtnMicro);
            // Blades, clumps and stones from the rock scan's own grain, with bare earth where the turf is worn through
            float turfGrain = clamp(dot(rockPhotoCol, vec3(0.30, 0.59, 0.11)) / 0.262, 0.45, 1.7);
            sunMeadow *= mix(1.0, 0.45 + 0.60 * turfGrain * turfGrain, 0.35 + 0.55 * grassNear);
            float bareEarth = smoothstep(0.60, 0.70, tuft * 0.45 + mtnDetail * 0.35 + (turfGrain - 0.6) * 0.2) * grassNear * (1.0 - smoothstep(0.80, 0.97, slopeUp) * 0.6);
            sunMeadow = mix(sunMeadow, vec3(0.135, 0.108, 0.074) * (0.55 + 0.5 * turfGrain), bareEarth * 0.75);
            rockAlbedo = mix(rockAlbedo, darkMoss, ledgeMoss);
            vec3 tuftTint = mix(vec3(0.50, 0.62, 0.42), vec3(1.40, 1.30, 0.95), smoothstep(0.25, 0.75, tuft));
            rockAlbedo = mix(rockAlbedo, sunMeadow * mix(0.85, 1.15, mtnMicro) * mix(vec3(1.0), tuftTint, grassNear), alpineGrassMask * 0.96);
            microOffW += vec3(tuft - 0.5, 0.0, 0.5 - tuft) * 0.05 * grassNear * alpineGrassMask;
            rockCavityAO = mix(rockCavityAO, clamp(0.72 + 0.28 * mtnMicro, 0.52, 1.0), alpineGrassMask * 0.60);
          }

          // 2. Blue Glacial Serac Ice (Himalaya steep ice-couloirs, frozen cliff veins & high glacial walls)
          if (uBiomeSurfaceParams.w > 0.01) {
            float iceBandNoise = canyonFbm2(vec2(wPos.x * 0.014 - wPos.z * 0.012, wPos.y * 0.011 + 6.4));
            float iceWallSlope = smoothstep(0.18, 0.62, 1.0 - abs(slopeUp - 0.38)) * (1.0 - trailPresence * 0.95);
            float iceElev = smoothstep(uBiomeSurfaceParams.x - 45.0, uBiomeSurfaceParams.x + 190.0, wPos.y + (iceBandNoise - 0.5) * 140.0);
            glacialIceMask = smoothstep(0.50, 0.78, iceBandNoise * 0.68 + mtnDetail * 0.32) * iceWallSlope * iceElev * uBiomeSurfaceParams.w;
            vec3 iceDeep = vec3(0.18, 0.44, 0.62);
            vec3 iceFrost = vec3(0.62, 0.82, 0.92);
            vec3 iceCol = mix(iceDeep, iceFrost, clamp(mtnDetail * 0.65 + mtnMicro * 0.35, 0.0, 1.0));
            rockAlbedo = mix(rockAlbedo, iceCol, glacialIceMask * 0.82);
          }

          // 3. Wind-Crusted High-Altitude Snowpack (world-Y snowline + slope accumulation + exposed alpine rock faces & snow couloirs)
          if (uBiomeSurfaceParams.y > 0.01) {
            float snowElevNoise = (mtnPatch - 0.5) * 140.0 + (mtnDetail - 0.5) * 48.0;
            float snowElevMask = smoothstep(uBiomeSurfaceParams.x - 55.0, uBiomeSurfaceParams.x + 150.0, wPos.y + snowElevNoise);
            // World-space down-slope rocky ribs & snow-filled couloirs visible cleanly at 200m..4000m on alpine/Himalayan faces
            vec2 mtnDown = normalize(wNorm.xz + vec2(1e-4));
            vec2 mtnAcross = vec2(-mtnDown.y, mtnDown.x);
            float ribFieldA = canyonFaceFbm(wPos * 0.0056 + 2.9, triW);
            float ribFieldB = canyonFaceFbm(wPos * vec3(0.019, 0.008, 0.019) + 7.1 + ribFieldA * 1.4, triW);
            float rockButtress = smoothstep(0.36, 0.72, ribFieldA * 0.58 + ribFieldB * 0.42);
            // Steep mountain faces (>36..40 deg, slopeUp < 0.78) expose dramatic dark Dolomite/gneiss ribs laced with snow couloirs
            float isHimalayaMat = step(6.5, uBiomeParams.x);
            float farPeakBoost = smoothstep(140.0, 460.0, camDist) * smoothstep(560.0, 820.0, wPos.y);
            float summitSnowBonus = smoothstep(780.0, 1480.0, wPos.y) * 0.08;
            float baseThresh = mix(0.56, 0.52, isHimalayaMat) + farPeakBoost * 0.14 - summitSnowBonus;
            // Each dent in the mesh swings the normal from flat to sheer within a few metres, and snow that followed it
            // would lie in smooth round blobs: lean on the mesh slope only in part, and let ragged noise draw the edges
            float snowUp = mix(slopeUp, 0.60, mix(0.66, 0.12, smoothstep(120.0, 500.0, camDist)) * smoothstep(0.12, 0.42, slopeUp));
            float snowTatter = canyonFaceFbm(wPos * vec3(0.19, 0.13, 0.19) + 4.6, triW);
            float couloirCarve = (rockButtress - 0.48) * (0.20 + farPeakBoost * 0.16) + (mtnDetail - 0.5) * 0.42 + (snowTatter - 0.5) * 0.46 - ledgeCatch;
            // Snow ends on a crisp edge near by; farther off the edge covers more ground per pixel
            float snowEdge = mix(0.05, 0.14, smoothstep(60.0, 700.0, camDist));
            float snowSlope = smoothstep(baseThresh + 0.09 - snowEdge, baseThresh + 0.09 + snowEdge, snowUp - couloirCarve);
            // Thin lines of snow lodged on the tilted foliation ledges of faces too steep to hold a cover
            float ledgeH = dot(wPos, vec3(0.30, 0.93, 0.21)) + (mtnDetail - 0.5) * 9.0;
            float ledgeN = canyonNoise2(vec2(ledgeH * 0.16, mtnPatch * 5.0 + 2.6));
            float ledgeLine = smoothstep(0.66, 0.76, ledgeN) * smoothstep(0.42, 0.60, mtnMicro * 0.5 + mtnPatch * 0.5) *
              smoothstep(0.08, 0.30, slopeUp) * (1.0 - smoothstep(350.0, 900.0, camDist));
            snowSlope = mix(max(snowSlope, ledgeLine * 0.85), max(snowSlope * smoothstep(0.40, 0.55, slopeUp), cragBreak * 0.75), cragW);
            // Keep center wheel track carved through snow, while berms/shoulders/cliffs hold snow
            float trailCarve = trailPresence * (1.0 - smoothstep(0.46, 0.92, abs(vTrailInfo.x)) * 0.55);
            snowMask = clamp(snowElevMask * snowSlope * uBiomeSurfaceParams.y * (1.0 - trailCarve * 0.88), 0.0, 1.0);
            // Add subtle macro crag-rib shading & normal relief across distant mountain rock faces so peaks never look flat/smooth
            if (farPeakBoost > 0.01) {
              float cragTilt = (ribFieldB - 0.5) * 0.75 * farPeakBoost * (1.0 - snowMask * 0.55);
              chiselFacetOffW += vec3(mtnAcross.x * cragTilt, (ribFieldA - 0.5) * 0.35 * farPeakBoost, mtnAcross.y * cragTilt);
              rockAlbedo *= mix(1.0, mix(0.68, 1.12, ribFieldB), farPeakBoost * (1.0 - snowMask) * 0.65);
            }
            if (snowMask > 0.01) {
              vec3 snowBase = mix(vec3(0.76, 0.83, 0.92), vec3(0.95, 0.97, 1.00), clamp(0.52 + mtnDetail * 0.32 + slopeUp * 0.20, 0.0, 1.0));
              // Subtle sunlit diamond-dust snow sparkle at near/mid distance
              float sparkle = 0.0;
              if (uBiomeGeoStyle.w > 0.05 && camDist < 85.0) {
                float spGrid = canyonHash21(floor(wPos.xz * 7.5 + floor(wPos.y * 5.0)));
                sparkle = smoothstep(0.965, 0.998, spGrid) * (1.0 - smoothstep(25.0, 85.0, camDist)) * uBiomeGeoStyle.w;
              }
              rockAlbedo = mix(rockAlbedo, snowBase + vec3(0.28, 0.30, 0.34) * sparkle, snowMask * 0.95);
              rockCavityAO = mix(rockCavityAO, mix(0.84, 1.0, mtnMicro), snowMask * 0.72);
              // Crack horizon-shadow was evaluated before the snowline: drifted snow fills those joints
              microSunShadow = mix(microSunShadow, 1.0, snowMask * 0.80);
            }
          }
        }

        // --- FAR-WALL & BENCH PINYON-JUNIPER / BLACKBRUSH DESERT SHRUB SPECKLE ---
        float shrubShadowAO = 1.0;
        vec3 shrubNormOff = vec3(0.0);
        #ifndef CANYON_MOBILE_LITE
        // Only fade in beyond 95m on gentler benches/plateaus in desert canyons (suppressed on mountain ranges!)
        float shrubDistFade = smoothstep(95.0, 210.0, camDist) * (1.0 - smoothstep(700.0, 1200.0, camDist)) * (1.0 - uBiomeGeoStyle.y);
        // Pixels across one 1.61 m shrub cell: below ~3 px the crowns would speckle, so they give way to their mean tint
        float shrubCellPx = 1.0 / max(length(fwidth(wPos.xz)) * 0.62, 1e-4);
        float shrubCrownW = smoothstep(2.2, 3.8, shrubCellPx);
        if (shrubDistFade > 0.01 && trailPresence < 0.05 && slopeUp > 0.60 && (isRiverBank < 0.5 || hAboveRiver > 1.8)) {
          float habitat = clamp(
            (1.0 - formationHardness) * 0.65 +
            talusMask * 0.50 +
            smoothstep(0.92, 0.99, strataCoord) * 0.80,
            0.0, 1.0
          ) * smoothstep(0.60, 0.84, slopeUp);

          if (habitat > 0.10) {
            vec2 shrubGrid = wPos.xz * 0.62;
            vec2 cell = floor(shrubGrid);
            vec2 f = fract(shrubGrid);
            vec2 rnd = canyonHash22(cell);
            float patchDensity = canyonFbm2(wPos.xz * 0.026 + vec2(7.3, 2.9));
            // Mean of the crowns (shrub odds x ~12% crown cover) where they are too small to draw
            float shrubCover = habitat * patchDensity * 0.68 * 0.12 * (1.0 - shrubCrownW) * shrubDistFade;
            rockAlbedo = mix(rockAlbedo, vec3(0.115, 0.127, 0.078), shrubCover * 0.62);
            shrubShadowAO = 1.0 - shrubCover * 0.28;
            float hasShrub = step(1.0 - habitat * patchDensity * 0.68, rnd.x) * step(0.01, shrubCrownW);
            if (hasShrub > 0.5) {
              vec2 center = vec2(0.25 + rnd.y * 0.50, 0.25 + fract(rnd.x * 17.3) * 0.50);
              float edgeJagged = (canyonNoise2(wPos.xz * 2.8) - 0.5) * 0.16;
              float radius = 0.19 + rnd.y * 0.14;
              vec2 dVec = f - center;
              float d = length(dVec) + edgeJagged;
              float crown = (1.0 - smoothstep(radius * 0.45, radius, d)) * shrubDistFade * shrubCrownW;
              if (crown > 0.01) {
                vec3 sageTone = mix(vec3(0.095, 0.112, 0.068), vec3(0.135, 0.142, 0.088), rnd.y);
                rockAlbedo = mix(rockAlbedo, sageTone, crown * 0.62);
                shrubNormOff = vec3(dVec.x, 0.22, dVec.y) * (crown * 1.1);
                rockCavityAO = mix(rockCavityAO, 0.68, crown * 0.45);
              }
              vec2 sunStep = -normalize(uSunDir.xz + vec2(1e-4)) * (radius * 0.65);
              float sd = length(f - (center + sunStep)) + edgeJagged * 0.5;
              float sDot = (1.0 - smoothstep(radius * 0.30, radius * 0.95, sd)) * shrubDistFade * shrubCrownW;
              shrubShadowAO *= 1.0 - sDot * 0.28;
            }
          }
        }
        #endif

        // --- 5-ZONE ROCKY GRAVEL ENDURO TRAIL & RIVERBAR SURFACE (PURE WORLD-LOCKED RELIEF + SUN MICRO-SHADOWS) ---
        vec3 sandWorldOff = vec3(0.0);
        float sandFinalRough = 0.88;
        float sandCavityAO = 1.0;
        float trailMicroShadow = 1.0;
        vec3 sandAlbedo = vec3(0.44, 0.25, 0.13);
        float riverWetMask = 0.0;

        #ifdef CANYON_HAS_TRAIL
        // Rotated because the photo has faint parallel ripples that would otherwise lie square across the trail
        vec2 gravelUv = (CANYON_TOP_ROT * wPos.xz) * 0.567;
        float gravelGradScale = mix(1.0, 0.58, uTexSharpness);
        vec2 gravelDx = dFdx(gravelUv) * gravelGradScale;
        vec2 gravelDy = dFdy(gravelUv) * gravelGradScale;
        float trailLodBias = mix(0.0, -0.72, uTexSharpness);
        if (sandCoverage > 0.02) {
          // 1. Trail zone mapping: organic meandering singletrack line, rocky wash bands & chunky scree shoulders (zero straight seams!)
          // The packed line follows the real wheel rut sculpted into the mesh (see TrailRelief.ts)
          // with crumbling, uneven edges rather than a painted stripe
          float rutCrumble = (canyonNoise2(wPos.xz * 2.3) - 0.5) * 0.55 + (canyonNoise2(wPos.xz * 0.7 + vec2(4.1, 8.7)) - 0.5) * 0.45;
          float trackMask = smoothstep(0.12, 0.95, vRut * (1.0 + rutCrumble)) * rawOnTrail;

          float lat = abs(vTrailInfo.x);
          float shoulderZone = rawOnTrail * smoothstep(0.36, 0.86, lat + (midNoise - 0.5) * 0.28);
          float washBand = smoothstep(0.32, 0.70, canyonFbm2(wPos.xz * 0.068 + vec2(11.3, 4.9)));
          float slickMargin = slickrockMask * (1.0 - slickrockMask) * 3.0;

          // Rocky gravel runs organically across the entire trail (slightly more packed along the meandering singletrack, chunkier on shoulders & washes)
          float gravelDensity = clamp(
            0.48 + shoulderZone * 0.48 + washBand * 0.38 + slickMargin * 0.46 - trackMask * 0.38,
            0.28,
            1.0
          );
          // Riverbanks keep slightly sandier fine gravel mixed with river cobbles
          gravelDensity = mix(gravelDensity, 0.52 + midNoise * 0.32, isRiverBank);
          gravelDensity *= 1.0 - sandSection * 0.9;

          // 2. Pure world-locked angular faceted cobble/gravel sampling (eliminates approach-distance POM sliding & mip swimming!)
          vec2 gUvCoarse = wPos.xz * 0.50;
          vec4 coarseNorH = texture(uTrailGravel, vec3(gUvCoarse, 0.0), trailLodBias);
          vec4 coarseData = texture(uTrailGravel, vec3(gUvCoarse, 1.0), trailLodBias);
          vec2 coarseNor = coarseNorH.xy * 2.0 - 1.0;
          float hCoarse = coarseNorH.a;

          vec2 fineNor = vec2(0.0);
          float fineCav = 1.0;
          float fineStone = 0.0;
          float fineTint = 0.5;
          #ifndef CANYON_MOBILE_LITE
          // Raking golden-hour sun horizon self-shadowing across raised cobbles & gravel mounds (<62m)
          float sunShadowFade = 1.0 - smoothstep(32.0, 62.0, camDist);
          if (sunShadowFade > 0.01) {
            vec2 sun2D = normalize(uSunDir.xz + vec2(1e-4));
            float sH1 = texture(uTrailGravel, vec3(gUvCoarse + sun2D * 0.011, 0.0), trailLodBias).a;
            float sH2 = texture(uTrailGravel, vec3(gUvCoarse + sun2D * 0.024, 0.0), trailLodBias).a;
            float occ = max(sH1 - hCoarse - 0.045, (sH2 - hCoarse - 0.095) * 0.86);
            trailMicroShadow = 1.0 - clamp(occ * 2.75, 0.0, 0.58) * (0.40 + 0.60 * gravelDensity) * sunShadowFade;
          }

          // Second rotated high-frequency crushed pebble & sharp grit octave (<46m) prevents close-up softness without near pop-in
          float closeGritFade = 1.0 - smoothstep(20.0, 46.0, camDist);
          vec2 fineUv = (CANYON_ANTI_ROT * wPos.xz) * 1.46 + vec2(0.31, 0.77);
          if (closeGritFade > 0.01) {
            vec4 fNorH = texture(uTrailGravel, vec3(fineUv, 0.0), trailLodBias);
            vec4 fDat = texture(uTrailGravel, vec3(fineUv, 1.0), trailLodBias);
            fineNor = ((fNorH.xy * 2.0 - 1.0) * CANYON_ANTI_ROT) * closeGritFade;
            fineCav = mix(1.0, fDat.r, closeGritFade * 0.58);
            fineStone = fDat.g * closeGritFade;
            fineTint = fDat.b;
          }
          #endif

          // 3. Dusty Canyon Dirt Matrix (dual-scale photoscanned sandy_gravel_02 — saves 1 fragment sampler!)
          vec2 sUv2 = (CANYON_ANTI_ROT * wPos.xz) * 0.11 + vec2(0.17, 0.63);
          vec3 gPhotoCol;
          vec2 gPhotoNor;
          #ifdef CANYON_MOBILE_LITE
            gPhotoCol = texture2D(uGravelDiff, gravelUv).rgb;
            gPhotoNor = texture2D(uGravelNor, gravelUv).xy * 2.0 - 1.0;
          #else
            // Hex anti-tiling: a plain 1.76m repeat shows up as evenly spaced bands across the trail
            sampleHexAlbedoNormal(uGravelDiff, uGravelNor, gravelUv, gravelDx, gravelDy, gPhotoCol, gPhotoNor);
          #endif
          gPhotoNor = gPhotoNor * CANYON_TOP_ROT;
          vec3 sPhotoCol = mix(gPhotoCol, texture2D(uGravelDiff, sUv2, trailLodBias).rgb, 0.56);
          float sLum = clamp(dot(sPhotoCol, vec3(0.3, 0.59, 0.11)) / 0.26, 0.64, 1.36);
          float gLum = clamp(dot(gPhotoCol, vec3(0.3, 0.59, 0.11)) / 0.22, 0.52, 1.48);

          vec3 localGeologyDirt = clamp(strataSample.rgb * 0.98 + vec3(0.03, 0.02, 0.012), vec3(0.06), vec3(0.62));
          float coldTrail = uBiomeGeoStyle.z;
          // Pale grey limestone strata (cold-looking under blue sky light) become windblown packed dust, not slate, on desert trails
          float geoLum = dot(localGeologyDirt, vec3(0.30, 0.59, 0.11));
          float geoGrey = 1.0 - smoothstep(0.06, 0.26, localGeologyDirt.r - localGeologyDirt.b);
          localGeologyDirt = mix(localGeologyDirt, geoLum * vec3(1.34, 0.98, 0.66), geoGrey * 0.85 * (1.0 - coldTrail));
          vec3 warmDirtRef = vec3(0.41, 0.23, 0.112);
          // Alpine Gorge: damp dark grey-slate gravel & forest earth; Himalaya: frost-rimmed charcoal shale & snow shoulders
          vec3 coldDirtRef = uBiomeParams.x > 6.5 ? vec3(0.24, 0.27, 0.31) : vec3(0.22, 0.23, 0.21);
          vec3 dirtRef = mix(warmDirtRef, coldDirtRef, coldTrail);
          vec3 dirtBase = mix(
            mix(dirtRef, localGeologyDirt, 0.54 - coldTrail * 0.16) * sLum,
            mix(gPhotoCol * 1.10, mix(dirtRef * 0.96, localGeologyDirt, 0.58 - coldTrail * 0.16) * gLum, 0.52 + coldTrail * 0.26),
            0.55 + gravelDensity * 0.35
          );
          // Subtle color variation along the trail (iron-oxide patches vs paler dusty limestone pockets / frost-crusted slate)
          float patchTone = canyonFbm2(wPos.xz * 0.038 + vec2(5.2, 8.8));
          dirtBase *= mix(vec3(0.92, 0.86, 0.82), vec3(1.08, 1.02, 0.94), patchTone);

          // 4. Multi-Mineral Angular Canyon Gravel & Embedded Cobble Tinting (inherits biome rock clasts!)
          float stoneCov = clamp(max(coarseData.g * gravelDensity, fineStone * (0.42 + 0.40 * gravelDensity)), 0.0, 1.0);
          stoneCov *= 1.0 - sandSection * 0.82;
          // Blown sand in desert canyons — or wind-rippled bright powder snowdrifts in Himalaya!
          vec3 looseSand = uBiomeParams.x > 6.5
            ? vec3(0.84, 0.89, 0.95) * mix(0.92, 1.04, patchTone)
            : (localGeologyDirt * 1.12 + vec3(0.085, 0.066, 0.040)) * mix(0.94, 1.05, patchTone) * mix(1.0, sLum, 0.25);
          dirtBase = mix(dirtBase, looseSand, sandSection * 0.88);
          float tintKey = mix(fineTint, coarseData.b, step(0.25, coarseData.g));
          vec3 stoneDark = mix(mix(vec3(0.18, 0.115, 0.085), vec3(0.14, 0.16, 0.19), coldTrail), localGeologyDirt * 0.55, 0.55);
          vec3 stoneRed = mix(mix(vec3(0.35, 0.165, 0.090), vec3(0.24, 0.27, 0.30), coldTrail), localGeologyDirt * 0.92, 0.55);
          vec3 stoneOchre = mix(mix(vec3(0.46, 0.285, 0.158), vec3(0.36, 0.39, 0.42), coldTrail), localGeologyDirt * 1.18, 0.55);
          vec3 stoneBuff = mix(mix(vec3(0.55, 0.425, 0.295), vec3(0.56, 0.60, 0.64), coldTrail), localGeologyDirt * 1.38 + vec3(0.06), 0.52);
          vec3 stoneCol = mix(stoneDark, stoneRed, smoothstep(0.05, 0.35, tintKey));
          stoneCol = mix(stoneCol, stoneOchre, smoothstep(0.35, 0.68, tintKey));
          stoneCol = mix(stoneCol, stoneBuff, smoothstep(0.68, 0.96, tintKey));
          // Slightly dust-coat lower stone flanks while exposed stone tops stay crisp & weathered
          stoneCol = mix(dirtBase * 0.88, stoneCol * mix(0.84, 1.14, gLum), smoothstep(0.22, 0.72, hCoarse));

          sandAlbedo = mix(dirtBase, stoneCol, stoneCov * 0.84);

          // Snow-drifted trail shoulders in Himalaya & mossy-loam outer shoulders in Alpine Gorge
          if (rawOnTrail > 0.05 && coldTrail > 0.5) {
            if (uBiomeParams.x > 6.5) {
              float shoulderSnow = smoothstep(0.44, 0.94, lat + (midNoise - 0.5) * 0.26) * (1.0 - trackMask * 0.85);
              float frostPatch = smoothstep(0.54, 0.84, patchTone) * (1.0 - trackMask * 0.75) * 0.42;
              float trailSnow = clamp(max(shoulderSnow * 0.86, frostPatch), 0.0, 0.92);
              sandAlbedo = mix(sandAlbedo, vec3(0.84, 0.89, 0.96) * mix(0.90, 1.04, midNoise), trailSnow);
              snowMask = max(snowMask, trailSnow * (1.0 - rockMask));
            } else {
              float shoulderMoss = smoothstep(0.64, 0.98, lat + (midNoise - 0.5) * 0.22) * (1.0 - trackMask);
              sandAlbedo = mix(sandAlbedo, vec3(0.11, 0.18, 0.07) * mix(0.85, 1.15, midNoise), shoulderMoss * 0.58);
            }
          }

          // Wheel-packed dirt in the rut is darker & finer
          if (rawOnTrail > 0.05) {
            sandAlbedo *= 1.0 - trackMask * (0.15 + 0.13 * sandSection);
          }

          // Deep contact crevice AO tucked between stones & gravel pockets (gives crisp 3D depth even inside canyon shadow!)
          float coarseCav = mix(1.0, coarseData.r, 0.45 + 0.50 * gravelDensity);
          sandCavityAO = clamp(coarseCav * fineCav * mix(1.0, clamp(0.68 + 0.32 * gLum, 0.50, 1.0), 0.50), 0.30, 1.0);

          // Tactile multi-scale rocky gravel normals (strong faceted cobble slopes + fine crushed grit + photo micro-grain)
          float coarseStr = (0.72 + 0.82 * gravelDensity) * (1.0 - smoothstep(32.0, 95.0, camDist) * 0.55);
          vec2 combSandXY =
            coarseNor * coarseStr +
            fineNor * (0.52 + 0.26 * gravelDensity) +
            gPhotoNor * (0.50 - 0.32 * smoothstep(20.0, 70.0, camDist));

          if (sandSection > 0.02) {
            // Wind ripples & churned-up tyre marks, smoothed away where the wheels have packed the rut
            float warp = canyonNoise2(wPos.xz * 0.35) * 5.0 + canyonNoise2(wPos.xz * 1.1) * 1.6;
            float ripplePhase = dot(wPos.xz, vec2(5.2, 8.6)) + warp;
            float rippleFade = (1.0 - smoothstep(14.0, 44.0, camDist)) * (1.0 - trackMask) * smoothstep(0.28, 0.62, canyonNoise2(wPos.xz * 0.21 + vec2(7.7, 2.2)));
            combSandXY = mix(combSandXY, combSandXY * 0.45 + vec2(0.52, 0.86) * cos(ripplePhase) * 0.42 * rippleFade, sandSection);
            // Coarser, darker grains gather in the troughs, and the wind leaves broad paler drifts
            float drift = canyonFbm2(wPos.xz * 0.16 + vec2(3.1, 12.4));
            sandAlbedo *= mix(1.0, (0.80 + 0.40 * drift) * (1.0 + 0.11 * sin(ripplePhase) * rippleFade), sandSection);
            sandCavityAO = mix(sandCavityAO, 1.0, sandSection * 0.6);
          }

          // Keep gentle wind-blown ripples strictly on sandy riverbars (NOT smoothing over the rocky bike trail)
          if (isRiverBank > 0.5) {
            float ripPhase = (wPos.x * 2.1 + wPos.z * 3.4 + midNoise * 3.5);
            combSandXY += vec2(cos(ripPhase) * 0.18, sin(ripPhase) * 0.12);
          }

          sandWorldOff = vec3(combSandXY.x, 0.0, combSandXY.y);
          sandFinalRough = mix(0.93, clamp(coarseData.a, 0.74, 0.94), stoneCov * 0.85);
          sandFinalRough = mix(sandFinalRough, 0.80, trackMask * 0.45);

          // 4b. Monsoon rain rut puddles: glossy standing water in low wheel ruts & trail pockets with animated raindrop ripples!
          if (uWetness > 0.08 && rawOnTrail > 0.05 && flatSlope > 0.55) {
            float puddleNoise = canyonFbm2(wPos.xz * 0.095 + vec2(3.7, 9.1));
            float puddleBasin = smoothstep(0.46, 0.70, puddleNoise + trackMask * 0.34);
            rainPuddleMask = puddleBasin * flatSlope * rawOnTrail * smoothstep(0.08, 0.55, uWetness) * (1.0 - sandSection * 0.5);
            if (rainPuddleMask > 0.02) {
              // Darken submerged wet dirt & flatten gravel normals into reflective standing water
              sandAlbedo *= mix(1.0, 0.52, rainPuddleMask);
              sandWorldOff *= (1.0 - rainPuddleMask * 0.92);
              sandFinalRough = mix(sandFinalRough, 0.16, rainPuddleMask * 0.92);
              #ifndef CANYON_MOBILE_LITE
              if (camDist < 42.0) {
                float ripFade = (1.0 - smoothstep(20.0, 42.0, camDist)) * rainPuddleMask;
                vec2 rCell = floor(wPos.xz * 1.45);
                vec2 rFrac = fract(wPos.xz * 1.45) - 0.5;
                vec2 rRnd = canyonHash22(rCell);
                float rAge = fract(uTime * 1.35 + rRnd.x * 6.0);
                vec2 rOff = rFrac - (rRnd - 0.5) * 0.45;
                float rDist = length(rOff);
                float ring = sin((rDist - rAge * 0.42) * 52.0) * exp(-abs(rDist - rAge * 0.42) * 18.0) * (1.0 - rAge);
                vec2 ringDir = rOff / max(rDist, 0.005);
                sandWorldOff.xz += ringDir * (ring * 0.24 * ripFade);
              }
              #endif
            }
          }

          // 5. Wet capillary-darkened sand, river cobbles & damp silt sheen right along the river waterline
          float wetSandMask = isRiverBank * (1.0 - smoothstep(0.05, 0.85 + midNoise * 0.36, hAboveRiver));
          if (wetSandMask > 0.01) {
            float subBed = isRiverBank * (1.0 - smoothstep(0.02, 0.28, hAboveRiver));
            if (subBed > 0.02) {
              vec3 riverPebbleCol = vec3(0.24, 0.19, 0.12) * gLum;
              sandAlbedo = mix(sandAlbedo, riverPebbleCol, subBed * 0.65);
            }
            sandAlbedo *= mix(1.0, 0.48, wetSandMask);
            sandFinalRough = mix(sandFinalRough, 0.68, wetSandMask * 0.85);
            sandWorldOff *= (1.0 - wetSandMask * 0.35);
          }
        }

        // Wet capillary darkening + damp waterline band on river-washed cliffs & schist boulders too
        riverWetMask = isRiverBank * (1.0 - smoothstep(0.05, 1.05 + midNoise * 0.42, hAboveRiver));
        if (riverWetMask > 0.01) {
          rockAlbedo *= mix(1.0, 0.44, riverWetMask);
        }
        #endif

        #ifdef CANYON_PROP_ROCK
          {
            // 1. Sculpted vertex crevice AO + per-boulder natural geological mineral variation
            rockCavityAO *= clamp(vRockExtra.x, 0.28, 1.0);
            float isRiverRock = step(-500.0, vRockExtra.y);

            // Vary each boulder naturally (sandstone/ochre/schist in canyons; pale granite/dark slate in mountain biomes!)
            vec3 tintRed = mix(vec3(1.08, 0.86, 0.74), vec3(0.96, 1.00, 1.04), uBiomeGeoStyle.z);
            vec3 tintOchre = mix(vec3(1.04, 0.96, 0.84), vec3(0.86, 0.90, 0.94), uBiomeGeoStyle.z);
            vec3 tintSchist = vec3(0.68, 0.64, 0.62);
            vec3 boulderTint = mix(tintSchist, tintRed, smoothstep(0.15, 0.52, vInstSeed));
            boulderTint = mix(boulderTint, tintOchre, smoothstep(0.52, 0.88, vInstSeed));
            // River-gorge boulders carry heavier dark Vishnu Schist & mineral-stained granite tones
            boulderTint = mix(boulderTint, mix(vec3(0.56, 0.52, 0.48), mix(vec3(0.84, 0.66, 0.52), vec3(0.76, 0.80, 0.84), uBiomeGeoStyle.z), vInstSeed), isRiverRock * 0.65);
            #ifdef CANYON_FALLEN_BLOCK
              // A fallen block keeps its cliff's colour: only a +-6% tone per block, no boulder mineral tints
              vec3 fallenTint = vec3(0.94 + 0.12 * vInstSeed);${rockDbg(`
              #ifdef CANYON_ROCK_DEBUG
                if (RDBG(268435456)) fallenTint = boulderTint;
              #endif`)}
              boulderTint = fallenTint;
            #endif
            rockAlbedo *= boulderTint;

            // 2. River waterline dark glossy wetness + subtle river-mineral/moss collar on riverbank boulders
            float propWet = 0.0;
            if (isRiverRock > 0.5) {
              float hOverWater = wPos.y - vRockExtra.y;
              float splashNoise = (midNoise - 0.5) * 0.45 + (canyonNoise2(wPos.xz * 0.45) - 0.5) * 0.22;
              propWet = 1.0 - smoothstep(-0.08, 1.05 + splashNoise, hOverWater);
              float mossBand = smoothstep(-0.20, 0.12, hOverWater) * (1.0 - smoothstep(0.18, 0.58 + splashNoise * 0.4, hOverWater));
              rockAlbedo = mix(rockAlbedo, rockAlbedo * vec3(0.52, 0.58, 0.36), mossBand * 0.52);
              rockAlbedo *= mix(1.0, 0.36, propWet);
              riverWetMask = max(riverWetMask, propWet);
            }

            // 3. Enhanced terrain-to-prop contact blending: dusty dirt/gravel skirt + seam normal softening + crevice AO!
            if (vRockExtra.z > -500.0) {
              float hAboveGnd = wPos.y - vRockExtra.z;
              float skirtNoise = (midNoise - 0.5) * 0.30 + (canyonNoise2(wPos.xz * 0.72) - 0.5) * 0.14;
              float dryBaseMask = (1.0 - smoothstep(-0.08, 0.58 + skirtNoise, hAboveGnd)) * (1.0 - propWet);
              vec3 localSoil = mix(uBiomeBounceColor * mix(0.68, 0.86, midNoise), strataSample.rgb * 0.95, 0.42);
              rockAlbedo = mix(rockAlbedo, localSoil, dryBaseMask * 0.76);
              rockCavityAO *= mix(0.58, 1.0, smoothstep(-0.10, 0.48, hAboveGnd));
              propContactSoften = dryBaseMask * 0.65;
            }

            // Subtle biome-matched dust / moss cap (Alpine) / snow cap (Himalaya) settling on dry upward-facing boulder tops
            float topDust = smoothstep(0.60, 0.92, slopeUp) * (1.0 - propWet) * (0.16 + 0.22 * midNoise);
            if (uBiomeSurfaceParams.z > 0.5) {
              rockAlbedo = mix(rockAlbedo, vec3(0.10, 0.18, 0.07) * (0.85 + 0.30 * midNoise), smoothstep(0.54, 0.88, slopeUp) * (1.0 - propWet) * smoothstep(0.35, 0.75, midNoise) * 0.45);
            } else if (uBiomeSurfaceParams.y > 0.8) {
              float bSnow = smoothstep(0.52, 0.84, slopeUp) * (1.0 - propWet) * (0.68 + 0.32 * midNoise);
              rockAlbedo = mix(rockAlbedo, vec3(0.88, 0.93, 0.98), bSnow * 0.86);
              snowMask = max(snowMask, bSnow);
            } else {
              rockAlbedo = mix(rockAlbedo, mix(uBiomeBounceColor * 0.82, strataSample.rgb * 1.10, 0.35), topDust);
            }
          }
        #endif

        // Crisp rocky step bevel & crevice darkening where trail dirt laps against exposed slickrock slabs
        float slickEdgeGrad = slickrockMask * (1.0 - slickrockMask) * 2.4;
        sandCavityAO *= (1.0 - slickEdgeGrad * 0.34);

        #ifdef CANYON_HAS_TRAIL
          // Bedrock the trail runs over (shoulders, slickrock slabs, the tops of rock-arch bridges, which carry only a faint
          // trail weight) is coated in the same warm dust as the dirt, so pale grey limestone does not lay a cold slate
          // road through desert canyons
          float trailDustCoat = smoothstep(0.0, 0.06, rawOnTrail) * flatSlope * (1.0 - smoothstep(0.3, 0.7, uBiomeGeoStyle.z));${rockDbg(`
          #ifdef CANYON_ROCK_DEBUG
            if (RDBG(8388608)) trailDustCoat = 0.0;
          #endif`)}
          if (trailDustCoat > 0.01) {
            float rockLum = dot(rockAlbedo, vec3(0.30, 0.59, 0.11));
            // Relative warmth: pale limestone is bright, so even a fair red-blue gap leaves it near-neutral under sky light
            float rockGrey = 1.0 - smoothstep(0.15, 0.55, (rockAlbedo.r - rockAlbedo.b) / max(rockLum, 0.02));
            rockAlbedo = mix(rockAlbedo, rockLum * vec3(1.42, 0.97, 0.58), rockGrey * trailDustCoat * 0.9);
          }
        #endif
        vec3 finalAlbedo = mix(sandAlbedo, rockAlbedo, rockMask);

        #ifdef CANYON_HAS_TRAIL
          // Subtle animated refracted sunlight caustics dancing on submerged shallow riverbed & cobbles
          float submergedMask = isRiverBank * (1.0 - smoothstep(0.0, 0.10, hAboveRiver));
          if (submergedMask > 0.02 && camDist < 110.0) {
            vec2 cUv1 = wPos.xz * 0.52 + vec2(uTime * 0.32, uTime * 0.55);
            vec2 cUv2 = (CANYON_ANTI_ROT * wPos.xz) * 0.74 - vec2(uTime * 0.24, -uTime * 0.41);
            float c1 = 1.0 - abs(canyonNoise2(cUv1) * 2.0 - 1.0);
            float c2 = 1.0 - abs(canyonNoise2(cUv2) * 2.0 - 1.0);
            float caustic = pow(clamp(c1 * c2, 0.0, 1.0), 2.8);
            float causticSun = max(0.0, 1.0 - vGeoMeta.y * 1.15) * (1.0 - smoothstep(45.0, 110.0, camDist));
            finalAlbedo += vec3(0.28, 0.24, 0.14) * caustic * submergedMask * causticSun;
          }
        #endif

        // Monsoon rain surface darkening: porous sandstone & packed dirt darken realistically when rain-soaked
        if (uWetness > 0.01) {
          float rainCatch = mix(0.38, 1.0, smoothstep(0.15, 0.85, slopeUp));
          finalAlbedo *= mix(1.0, mix(0.76, 0.58, rainCatch), uWetness);
        }

        finalAlbedo = mix(vec3(dot(finalAlbedo, vec3(0.2126, 0.7152, 0.0722))), finalAlbedo, 0.94);
        float finalAO = mix(sandCavityAO, rockCavityAO, rockMask);
        microSunShadow = mix(trailMicroShadow, microSunShadow, rockMask);${rockDbg(`
        #ifdef CANYON_ROCK_DEBUG
          if (RDBG(64)) microSunShadow = 1.0;
          if (RDBG(8192)) finalAlbedo = vec3(0.30);
          if (RDBG(4096)) finalAlbedo = triW * 0.55;
          if (RDBG(262144)) finalAlbedo = vec3(clamp(bedData.r * 0.5, 0.0, 1.0), clamp(bedSide * 0.5 + 0.5, 0.0, 1.0), clamp(bedData.b / 20.0, 0.0, 1.0)) * 0.6;
          if (RDBG(2097152)) finalAlbedo = vec3(wallMeta.r, wallMeta.b, 1.0 - wallMeta.a) * 0.7;
        #endif`)}
        diffuseColor.rgb *= finalAlbedo;
        `
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        // Biome-calibrated rock roughness: matte chalk/clay in Bryce/Painted, satin water-worn sheen in Marble/Black Gorge
        float baseRockRough = mix(0.96, 0.84, formationHardness) + uBiomeParams.y;
        float rockRough = clamp(mix(baseRockRough, max(rockArm.y + uBiomeParams.y * 0.55, 0.60), 0.42), 0.60, 0.98);
        rockRough -= varnishGloss * 0.10 + wetGloss * 0.14;
        rockRough = mix(rockRough, 0.96, rubbleMask * 0.75);
        rockRough = mix(rockRough, clamp(0.84 + uBiomeParams.y * 0.45, 0.64, 0.92), slickrockMask * 0.70);
        rockRough = mix(rockRough, 0.93, propContactSoften * 0.85);
        #ifdef CANYON_HAS_TRAIL
          rockRough = mix(rockRough, 0.95, trailDustCoat * 0.85);
        #endif
        rockRough = mix(rockRough, 0.56, riverWetMask * 0.80);
        // Mountain surface roughness: matte alpine grass, crisp frosty snow, glassy blue glacial ice
        rockRough = mix(rockRough, 0.94, alpineGrassMask * 0.85);
        rockRough = mix(rockRough, 0.28, glacialIceMask * 0.82);
        rockRough = mix(rockRough, 0.58, snowMask * 0.72);
        roughnessFactor = mix(sandFinalRough, rockRough, rockMask);
        roughnessFactor = mix(roughnessFactor, 0.56, snowMask * (1.0 - rockMask) * 0.65);
        if (uWetness > 0.01) {
          float puddleSheen = smoothstep(0.45, 0.95, slopeUp) * (0.55 + 0.45 * max(slickrockMask, 1.0 - rockMask));
          float wetTarget = mix(mix(0.72, 0.46, puddleSheen), 0.14, rainPuddleMask);
          roughnessFactor = mix(roughnessFactor, wetTarget, max(uWetness * 0.75, rainPuddleMask * 0.92));
        }
        `
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        vec3 finalWorldNormal = wNorm;
        {
          // Chisel steep close-up cliffs (<38m) slightly toward triangle facet normal; keep sculpted prop boulders smooth!
          vec3 rockBaseW = wNorm;
          #ifdef CANYON_PROP_ROCK
            float chiselMask = 0.0;
          #else
            float chiselMask = 0.08 * rockMask * (1.0 - slickrockMask) * (1.0 - smoothstep(14.0, 38.0, camDist));
          #endif
          if (chiselMask > 0.005) {
            if (hasCachedFacet) {
              rockBaseW = normalize(mix(wNorm, cachedFacetNorm, chiselMask));
            } else {
              vec3 dPosWpX = dFdx(vCanyonWorldPos);
              vec3 dPosWpY = dFdy(vCanyonWorldPos);
              vec3 cr = cross(dPosWpX, dPosWpY);
              float crLen = length(cr);
              if (crLen > 1e-6) {
                vec3 faceNorm = cr / crLen;
                if (dot(faceNorm, wNorm) < 0.0) faceNorm = -faceNorm;
                rockBaseW = normalize(mix(wNorm, faceNorm, chiselMask));
              }
            }
          }

          // Boost normal map relief slightly at mid-distance (60..320m) to counteract mipmap smoothing
          float midNormalBoost = 1.0 + smoothstep(50.0, 190.0, camDist) * 0.10;
          // Snow blankets the rock's crack/facet relief (the gneiss hex pattern would otherwise read through powder)
          float snowSmooth = 1.0 - snowMask * 0.78;
          vec3 rockPerturbedW = normalize(
            rockBaseW +
            ((macroOffW * ((1.22 - rubbleMask * 0.40) * midNormalBoost) +
              microOffW * (0.85 - rubbleMask * 0.28) +
              chiselFacetOffW) * snowSmooth +
             rubbleOffW * rubbleMask +
             shrubNormOff +
             sandWorldOff * (slickrockMask * 0.34)) * (1.0 - propContactSoften * 0.52)
          );

          // Follows the corrected slope, or the trail's outer edge would catch light like the cliff below it
          vec3 sandPerturbedW = normalize(shapeNorm + sandWorldOff);
          finalWorldNormal = normalize(mix(sandPerturbedW, rockPerturbedW, rockMask));${rockDbg(`
          #ifdef CANYON_ROCK_DEBUG
            if (RDBG(16384)) finalWorldNormal = wNorm;
          #endif`)}

          normal = normalize((viewMatrix * vec4(finalWorldNormal, 0.0)).xyz);
        }
        `
      )
      .replace('#include <lights_fragment_begin>', LIGHTS_BEGIN_SPLIT_PT)
      .replace(
        '#include <aomap_fragment>',
        `#include <aomap_fragment>
        {
          // Keep indoor tunnel/cave darkness active even inside 28m (protects cave gloom & Top/Side roof-hidden views)
          float indoorCover = smoothstep(0.56, 0.80, vGeoMeta.z);
          float macroShadowWeight = max(smoothstep(28.0, 46.0, camDist), indoorCover);
          float demSunVis = 1.0 - clamp(vGeoMeta.y, 0.0, 0.86) * macroShadowWeight;
          #if defined(CANYON_FAR_MESA) || defined(CANYON_MOBILE_LITE)
            float macroSunVis = demSunVis;
          #else
            float farCascadeVis = sampleCanyonFarShadow(vCanyonWorldPos + finalWorldNormal * 0.48, camDist);
            // Inside 460m prefer crisp real-time 2-cascade terrain/prop shadows while keeping distant rim & tunnel occlusion intact
            float demWeight = max(indoorCover, 0.30 + 0.70 * smoothstep(380.0, 515.0, camDist));
            float macroSunVis = min(mix(1.0, demSunVis, demWeight), farCascadeVis);
          #endif
          float macroAlcoveAO = 1.0 - clamp(vGeoMeta.z, 0.0, 0.85);${rockDbg(`
          #ifdef CANYON_ROCK_DEBUG
            if (RDBG(32)) { macroSunVis = 1.0; macroAlcoveAO = 1.0; }
          #endif`)}
          float cloudSun = canyonCloudSunFactor(vCanyonWorldPos);

          // Oren-Nayar rough diffuse retro-reflection so dusty sandstone & sand don't look like plastic Lambert
          vec3 sunW = normalize(uSunDir);
          vec3 viewW = normalize(cameraPosition - vCanyonWorldPos);
          float ndl = max(dot(finalWorldNormal, sunW), 0.0);
          float ndv = max(dot(finalWorldNormal, viewW), 0.0);
          float s2 = roughnessFactor * roughnessFactor;
          float onA = 1.0 - 0.5 * (s2 / (s2 + 0.33));
          float onB = 0.45 * (s2 / (s2 + 0.09));
          float sTerm = max(0.0, dot(sunW, viewW) - ndl * ndv);
          float tInv = sTerm > 0.0 ? 1.0 / max(max(ndl, ndv), 0.08) : 0.0;
          float orenNayarBoost = clamp(onA + onB * sTerm * tInv, 0.72, 1.32);

          // Micro-cavity specular occlusion (elevated on wet puddles, riverbanks & water-polished marble/basalt)
          float biomeSheen = clamp(-uBiomeParams.y * 1.4, 0.0, 0.28) * rockMask * (1.0 - rubbleMask * 0.7);
          float specOcc = mix(0.16 + biomeSheen, 0.82, clamp(max(max(riverWetMask, uWetness * 0.65), rainPuddleMask), 0.0, 1.0)) * mix(0.55, 1.0, finalAO);
          float directVis = mix(0.46, 1.0, finalAO) * microSunShadow * shrubShadowAO * macroSunVis * cloudSun;
          vec3 sunDiff = max(vec3(0.0), reflectedLight.directDiffuse - canyonPtDirectDiff);
          vec3 sunSpec = max(vec3(0.0), reflectedLight.directSpecular - canyonPtDirectSpec);
          float ptAO = mix(0.55, 1.0, finalAO);
          reflectedLight.directDiffuse = canyonPtDirectDiff * ptAO + sunDiff * (directVis * orenNayarBoost);
          reflectedLight.directSpecular = canyonPtDirectSpec * specOcc + sunSpec * (directVis * specOcc);

          // Directional sky-vault normal response inside shadows: upward-tilted rock shelves & stepped benches
          // catch cool bright sky while undercut overhangs & deep vertical ravines drop into crisp shadow!
          float skyDomeFacing = clamp(0.5 + 0.5 * finalWorldNormal.y, 0.0, 1.0);
          float skyDirectionalContrast = mix(0.44, 1.38, pow(skyDomeFacing, 1.22));
          reflectedLight.indirectDiffuse *= finalAO * macroAlcoveAO * skyDirectionalContrast;
          reflectedLight.indirectSpecular *= finalAO * macroAlcoveAO * skyDirectionalContrast * (0.28 + biomeSheen * 1.1 + 0.65 * clamp(max(max(riverWetMask, uWetness * 0.6), rainPuddleMask), 0.0, 1.0));

          // Biome-matched canyon wall inter-reflection using sculpted finalWorldNormal
          vec2 awayFromSun = -normalize(uSunDir.xz + vec2(1e-4, 0.0));
          float bounceFacing = clamp(dot(finalWorldNormal.xz, awayFromSun) * 0.78 + 0.22, 0.0, 1.0) * (1.0 - slopeUp * 0.62);
          float downFacing = clamp(0.5 - 0.5 * finalWorldNormal.y, 0.0, 1.0);
          vec3 bounceLight = (uBiomeBounceColor * 1.65) * (bounceFacing * 0.30 + downFacing * 0.14);
          float bounceAO = finalAO;
          #ifdef CANYON_HAS_TRAIL
            // Baked: real light from the sunlit rock around this spot, tinted by the local stone (BounceLight.ts)
            if (vBounce.w < 0.0) {
              float bounceAmt = length(vBounce.xyz);
              float bounceFace = max(0.0, dot(finalWorldNormal, vBounce.xyz / max(bounceAmt, 1e-4))) * 0.8 + 0.2;
              vec3 wallTint = mix(vec3(0.96, 0.72, 0.52), strataSample.rgb / max(stLum, 0.06), 0.2);
              // Kaibab keeps its sandstone tint; elsewhere the light takes the colour of that biome's rock
              if (uBiomeParams.x > 0.5) wallTint = mix(uBiomeBounceColor * (0.76 / max(dot(uBiomeBounceColor, vec3(0.2126, 0.7152, 0.0722)), 0.05)), strataSample.rgb / max(stLum, 0.06), 0.25);
              // Light keeps bouncing between lit walls, so some of it arrives from every side, and pale rock
              // around a crack lights the crack (AO acts less on it than on sky light)
              bounceLight = wallTint * (bounceAmt * (bounceFace * 1.35 + 0.22) + 0.075 + downFacing * 0.05);
              // Near-black rock in a narrow slot: without this its shade is a flat silhouette
              if (uBiomeParams.x > 1.5 && uBiomeParams.x < 2.5) bounceLight = bounceLight * 1.7 + wallTint * 0.09;
              bounceAO = sqrt(clamp(finalAO, 0.0, 1.0));
              // The eye opens up in shade: lift it there only, so sunlit faces keep their contrast
              const vec3 lumW = vec3(0.2126, 0.7152, 0.0722);
              float directShare = dot(reflectedLight.directDiffuse, lumW) / max(dot(diffuseColor.rgb, lumW), 1e-3);
              bounceLight *= 1.0 + 0.8 * (1.0 - smoothstep(0.04, 0.45, directShare));
            }
          #endif
          reflectedLight.indirectDiffuse += diffuseColor.rgb * bounceLight * bounceAO * macroAlcoveAO;
          #ifdef CANYON_HAS_TRAIL
            // A desert trail down in the canyon sees far more sunlit wall than the slot of sky above it, so in shade its
            // dust should not turn sky-blue slate: take most of the blue cast out of the light it gets there
            // In sun the baked wall bounce already makes this light warm, and swapping it for its luminance would turn
            // sunlit dirt grey: so it acts only where the sun's share of the light is small, and only ever takes blue
            // out (light at least as warm as the target, red minus blue >= 0.16 of its luminance, keeps its own tint)
            float trailShadeWarm = trailDustCoat * 0.6;
            if (trailShadeWarm > 0.01) {
              vec3 trailInd = reflectedLight.indirectDiffuse;
              float indLum = dot(trailInd, vec3(0.2126, 0.7152, 0.0722));
              float sunLum = dot(reflectedLight.directDiffuse, vec3(0.2126, 0.7152, 0.0722));
              trailShadeWarm *= 1.0 - smoothstep(0.25, 0.6, sunLum / max(sunLum + indLum, 1e-5));
              trailShadeWarm *= 1.0 - smoothstep(0.0, 0.16, (trailInd.r - trailInd.b) / max(indLum, 1e-5));
              reflectedLight.indirectDiffuse = mix(trailInd, indLum * vec3(1.06, 0.99, 0.9), trailShadeWarm);
            }
          #endif
        }
        `
      )
      .replace(
        '#include <opaque_fragment>',
        `${CANYON_AERIAL_HAZE_FRAG}
        #include <opaque_fragment>`
      );
  };

  return mat;
}

/**
 * Object-space triplanar rock material for moving/tumbling boulders (e.g. Rockslide) that matches
 * every biome's stone color, micro-geology, roughness, wetness, shadows, and aerial haze without
 * world-space texture sliding or the reddish-brown color cast of the raw sandstone cliff photo.
 * Per-boulder biome/strata colors are supplied via `InstancedMesh.setColorAt()` (or `material.color`).
 */
export function createDynamicRockMaterial(
  uniforms: CanyonShaderUniforms
): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.88,
    metalness: 0.0,
    envMapIntensity: 0.30,
  });

  mat.customProgramCacheKey = () => 'canyon-dynamic-rock-v2';

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uCaprockDiff = uniforms.uCaprockDiff;
    shader.uniforms.uCaprockNor = uniforms.uCaprockNor;
    shader.uniforms.uCaprockArm = uniforms.uCaprockArm;
    shader.uniforms.uBiomeRockDetail = uniforms.uBiomeRockDetail;
    shader.uniforms.uBiomeParams = uniforms.uBiomeParams;
    shader.uniforms.uBiomeVeinColor = uniforms.uBiomeVeinColor;
    shader.uniforms.uBiomeSurfaceParams = uniforms.uBiomeSurfaceParams;
    shader.uniforms.uSunDir = uniforms.uSunDir;
    shader.uniforms.uHazeCoolColor = uniforms.uHazeCoolColor;
    shader.uniforms.uHazeWarmColor = uniforms.uHazeWarmColor;
    shader.uniforms.uHazeDensity = uniforms.uHazeDensity;
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uCloudSunScale = uniforms.uCloudSunScale;
    shader.uniforms.uCloudShadowStrength = uniforms.uCloudShadowStrength ?? { value: 0.62 };
    shader.uniforms.uWetness = uniforms.uWetness ?? { value: 0 };
    shader.uniforms.uFarShadowMap =
      uniforms.uFarShadowMap ?? { value: createDefaultWhiteDepthStub() };
    shader.uniforms.uFarShadowMatrix =
      uniforms.uFarShadowMatrix ?? { value: new THREE.Matrix4() };
    shader.uniforms.uFar2ShadowMatrix =
      uniforms.uFar2ShadowMatrix ?? { value: new THREE.Matrix4() };
    shader.uniforms.uHasFarShadow = uniforms.uHasFarShadow ?? { value: 0 };
    shader.uniforms.uMacroLightTex =
      uniforms.uMacroLightTex ?? { value: createDefaultMacroLightTexture() };
    shader.uniforms.uMacroLightBounds =
      uniforms.uMacroLightBounds ?? { value: new THREE.Vector4(0, 0, 0.001, 0.001) };
    shader.uniforms.uBiomeBounceColor =
      uniforms.uBiomeBounceColor ?? { value: new THREE.Color(0.58, 0.34, 0.20) };
    shader.uniforms.uTexSharpness = uniforms.uTexSharpness;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vCanyonWorldPos;
        varying vec3 vObjPos;
        varying vec3 vObjNorm;
        varying vec3 vObjToWorldX;
        varying vec3 vObjToWorldY;
        varying vec3 vObjToWorldZ;
        varying float vInstSeed;`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vec4 canyonWp = vec4( transformed, 1.0 );
        mat3 dynNormM = mat3( modelMatrix );
        #ifdef USE_INSTANCING
          canyonWp = instanceMatrix * canyonWp;
          mat3 instM = mat3( instanceMatrix );
          mat3 instCof = mat3(
            cross( instM[1], instM[2] ),
            cross( instM[2], instM[0] ),
            cross( instM[0], instM[1] )
          );
          dynNormM = dynNormM * instCof;
          vInstSeed = fract(sin(float(gl_InstanceID) * 12.9898 + 4.1414) * 43758.5453);
        #else
          vInstSeed = 0.5;
        #endif
        canyonWp = modelMatrix * canyonWp;
        vCanyonWorldPos = canyonWp.xyz;
        vObjPos = position;
        vObjNorm = normalize( objectNormal );
        vObjToWorldX = dynNormM[0];
        vObjToWorldY = dynNormM[1];
        vObjToWorldZ = dynNormM[2];`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D uCaprockDiff;
        uniform sampler2D uCaprockNor;
        uniform sampler2D uCaprockArm;
        uniform sampler2DArray uBiomeRockDetail;
        uniform vec4 uBiomeParams;
        uniform vec3 uBiomeVeinColor;
        uniform vec4 uBiomeSurfaceParams;
        uniform float uWetness;
        uniform vec3 uBiomeBounceColor;
        uniform float uTexSharpness;
        varying vec3 vObjPos;
        varying vec3 vObjNorm;
        varying vec3 vObjToWorldX;
        varying vec3 vObjToWorldY;
        varying vec3 vObjToWorldZ;
        varying float vInstSeed;
        const mat2 DYN_TOP_ROT = mat2(0.7986, 0.6018, -0.6018, 0.7986);
        ${CANYON_AERIAL_HAZE_PARS}
        ${CANYON_CLOUD_PARS}
        ${CANYON_MACRO_PROBE_PARS}
        ${CANYON_FAR_SHADOW_PARS}`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec3 dynObjN = normalize(vObjNorm);
        vec3 dynTriW = pow(abs(dynObjN), vec3(4.0));
        dynTriW /= max(dynTriW.x + dynTriW.y + dynTriW.z, 1e-5);
        vec3 dynSamplePos = vObjPos + vec3(vInstSeed * 7.3, vInstSeed * 3.1, vInstSeed * 5.7);

        vec2 dUvX = dynSamplePos.zy * 0.52;
        vec2 dUvY = (DYN_TOP_ROT * dynSamplePos.xz) * 0.46 + vec2(0.31, 0.17);
        vec2 dUvZ = dynSamplePos.xy * 0.52;
        float dynLodBias = mix(0.0, -0.35, uTexSharpness);

        vec3 dynPhotoCol =
          texture2D(uCaprockDiff, dUvX, dynLodBias).rgb * dynTriW.x +
          texture2D(uCaprockDiff, dUvY, dynLodBias).rgb * dynTriW.y +
          texture2D(uCaprockDiff, dUvZ, dynLodBias).rgb * dynTriW.z;
        vec2 dynArm =
          texture2D(uCaprockArm, dUvX, dynLodBias).rg * dynTriW.x +
          texture2D(uCaprockArm, dUvY, dynLodBias).rg * dynTriW.y +
          texture2D(uCaprockArm, dUvZ, dynLodBias).rg * dynTriW.z;
        vec2 dNx = texture2D(uCaprockNor, dUvX, dynLodBias).xy * 2.0 - 1.0;
        vec2 dNy = (texture2D(uCaprockNor, dUvY, dynLodBias).xy * 2.0 - 1.0) * DYN_TOP_ROT;
        vec2 dNz = texture2D(uCaprockNor, dUvZ, dynLodBias).xy * 2.0 - 1.0;
        vec3 dynObjOff =
          vec3(0.0, dNx.y, dNx.x) * dynTriW.x +
          vec3(dNy.x, 0.0, dNy.y) * dynTriW.y +
          vec3(dNz.x, dNz.y, 0.0) * dynTriW.z;

        // Per-biome geological micro-detail (skip triplanar taps on mobile lite for performance)
        vec3 dynBioOff = vec3(0.0);
        float dynBioHeight = 0.5;
        float dynBioFeat = 0.0;
        #ifndef CANYON_MOBILE_LITE
          vec2 bUvX = dynSamplePos.zy * 0.38;
          vec2 bUvY = (DYN_TOP_ROT * dynSamplePos.xz) * 0.35;
          vec2 bUvZ = dynSamplePos.xy * 0.38;
          vec4 bSx = texture(uBiomeRockDetail, vec3(bUvX, 0.0), dynLodBias);
          vec4 bSy = texture(uBiomeRockDetail, vec3(bUvY, 0.0), dynLodBias);
          vec4 bSz = texture(uBiomeRockDetail, vec3(bUvZ, 0.0), dynLodBias);
          vec2 bNx = (bSx.rg * 2.0 - 1.0) * uBiomeParams.w;
          vec2 bNy = ((bSy.rg * 2.0 - 1.0) * uBiomeParams.w) * DYN_TOP_ROT;
          vec2 bNz = (bSz.rg * 2.0 - 1.0) * uBiomeParams.w;
          dynBioOff =
            vec3(0.0, bNx.y, bNx.x) * dynTriW.x +
            vec3(bNy.x, 0.0, bNy.y) * dynTriW.y +
            vec3(bNz.x, bNz.y, 0.0) * dynTriW.z;
          dynBioHeight = bSx.b * dynTriW.x + bSy.b * dynTriW.y + bSz.b * dynTriW.z;
          dynBioFeat = bSx.a * dynTriW.x + bSy.a * dynTriW.y + bSz.a * dynTriW.z;
        #endif

        vec3 dynPerturbedObjN = normalize(dynObjN + dynObjOff * 0.78 + dynBioOff * 0.42);
        vec3 dynWorldNormal = normalize(
          vObjToWorldX * dynPerturbedObjN.x +
          vObjToWorldY * dynPerturbedObjN.y +
          vObjToWorldZ * dynPerturbedObjN.z +
          vec3(0.0, 1e-5, 0.0)
        );

        // Normalize out photoscan color cast so every biome's stone palette stays true (no brown tint!)
        vec3 dynMeanRock = vec3(0.285, 0.258, 0.222);
        vec3 dynChromaDet = clamp(dynPhotoCol / dynMeanRock, vec3(0.42), vec3(1.52));
        float dynLumDet = clamp(dot(dynPhotoCol, vec3(0.299, 0.587, 0.114)) / 0.262, 0.42, 1.52);
        vec3 dynDetailMult = mix(vec3(dynLumDet), dynChromaDet, 0.14);

        vec3 dynAlbedo = diffuseColor.rgb * dynDetailMult;
        if (dynBioFeat > 0.01) {
          float featMix = clamp(dynBioFeat * uBiomeParams.z * 0.72, 0.0, 0.52);
          dynAlbedo = mix(dynAlbedo, uBiomeVeinColor * mix(vec3(1.0), dynDetailMult, 0.45), featMix);
        }
        // High-altitude snowy peaks (Himalaya): light powder frost caught in boulder crevices
        if (uBiomeSurfaceParams.y > 0.8) {
          float frost = clamp((1.0 - dynArm.x) * 0.65 + smoothstep(0.55, 0.92, dynWorldNormal.y) * 0.35, 0.0, 1.0);
          dynAlbedo = mix(dynAlbedo, vec3(0.84, 0.89, 0.95), frost * 0.28);
        }
        if (uWetness > 0.01) {
          dynAlbedo *= mix(1.0, 0.68, uWetness);
        }
        dynAlbedo = mix(vec3(dot(dynAlbedo, vec3(0.2126, 0.7152, 0.0722))), dynAlbedo, 0.94);
        float dynRockAO = clamp(mix(0.36, 1.0, dynArm.x) * mix(0.62, 1.04, dynBioHeight), 0.26, 1.0);
        diffuseColor.rgb = dynAlbedo;`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        float dynBaseRough = clamp(0.88 + uBiomeParams.y, 0.62, 0.96);
        roughnessFactor = clamp(mix(dynBaseRough, max(dynArm.y + uBiomeParams.y * 0.55, 0.60), 0.42), 0.60, 0.98);
        if (uWetness > 0.01) {
          roughnessFactor = mix(roughnessFactor, 0.48, uWetness * 0.75);
        }`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        normal = normalize((viewMatrix * vec4(dynWorldNormal, 0.0)).xyz);`
      )
      .replace('#include <lights_fragment_begin>', LIGHTS_BEGIN_SPLIT_PT)
      .replace(
        '#include <aomap_fragment>',
        `#include <aomap_fragment>
        {
          float cloudSun = canyonCloudSunFactor(vCanyonWorldPos);
          vec2 macroLit = sampleCanyonMacroLight(vCanyonWorldPos);
          float farVis = sampleCanyonFarShadow(vCanyonWorldPos + dynWorldNormal * 0.34, length(vCanyonWorldPos - cameraPosition));
          float sunVis = min(macroLit.x, farVis);
          float directVis = cloudSun * sunVis * mix(0.55, 1.0, dynRockAO);
          vec3 sunDiff = max(vec3(0.0), reflectedLight.directDiffuse - canyonPtDirectDiff);
          vec3 sunSpec = max(vec3(0.0), reflectedLight.directSpecular - canyonPtDirectSpec);
          reflectedLight.directDiffuse = canyonPtDirectDiff + sunDiff * directVis;
          reflectedLight.directSpecular = canyonPtDirectSpec + sunSpec * directVis;
          reflectedLight.indirectDiffuse *= macroLit.y * dynRockAO;
          reflectedLight.indirectSpecular *= macroLit.y * dynRockAO * 0.45;
          reflectedLight.indirectDiffuse += diffuseColor.rgb * (uBiomeBounceColor * 1.65) * ((1.0 - sunVis) * 0.24 * macroLit.y * dynRockAO);
        }`
      )
      .replace(
        '#include <opaque_fragment>',
        `${CANYON_AERIAL_HAZE_FRAG}
        #include <opaque_fragment>`
      );
  };

  return mat;
}
