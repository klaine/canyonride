import * as THREE from 'three';
import { PlankTextureSet, ProceduralRockTextureSet } from './ProceduralRockTextures';
import { CLOUD_SHADOW_GLSL } from '../world/CloudShadows';
import { CANYON_STRATA_COORD_GLSL } from '../world/StrataProfile';

export interface CanyonShaderUniforms {
  uStrataLUT: { value: THREE.DataTexture };
  uCliffDiff: { value: THREE.Texture };
  uCliffNor: { value: THREE.Texture };
  uCliffArm: { value: THREE.Texture };
  uCliffDisp: { value: THREE.Texture };
  uCaprockDiff: { value: THREE.Texture };
  uCaprockNor: { value: THREE.Texture };
  uCaprockArm: { value: THREE.Texture };
  uSandDiff: { value: THREE.Texture };
  uSandNor: { value: THREE.Texture };
  uGravelDiff: { value: THREE.Texture };
  uGravelNor: { value: THREE.Texture };
  uSandRippleNor: { value: THREE.DataTexture };
  planks: PlankTextureSet;
  uSunDir: { value: THREE.Vector3 };
  uHazeCoolColor: { value: THREE.Color };
  uHazeWarmColor: { value: THREE.Color };
  uHazeDensity: { value: number };
  uTime: { value: number };
  /** CPU-side sun intensity multiplier from the cloud shadow at the rider (see CloudShadows.ts). */
  uCloudSunScale: { value: number };
}

export function createCanyonShaderUniforms(
  strataLUT: THREE.DataTexture,
  textures: ProceduralRockTextureSet
): CanyonShaderUniforms {
  return {
    uStrataLUT: { value: strataLUT },
    uCliffDiff: textures.cliffDiff,
    uCliffNor: textures.cliffNor,
    uCliffArm: textures.cliffArm,
    uCliffDisp: textures.cliffDisp,
    uCaprockDiff: textures.caprockDiff,
    uCaprockNor: textures.caprockNor,
    uCaprockArm: textures.caprockArm,
    uSandDiff: textures.sandDiff,
    uSandNor: textures.sandNor,
    uGravelDiff: textures.gravelDiff,
    uGravelNor: textures.gravelNor,
    uSandRippleNor: { value: textures.sandRippleNormalRough },
    planks: textures.planks,
    // Oblique ~21-deg golden-hour raking sunlight from upper-right-ahead for rich cliff & plank relief
    uSunDir: { value: new THREE.Vector3(0.56, 0.36, -0.74).normalize() },
    uHazeCoolColor: { value: new THREE.Color(0x7c97b8) },
    uHazeWarmColor: { value: new THREE.Color(0xe6c39b) },
    uHazeDensity: { value: 0.00072 },
    uTime: { value: 0 },
    uCloudSunScale: { value: 1 },
  };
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
 * Injects world-space position, cloud shadows, and spectral desert aerial perspective
 * into MeshStandardMaterial (timber, props, targets, cables).
 */
export function applyCanyonAerialHaze(
  material: THREE.MeshStandardMaterial,
  uniforms: CanyonShaderUniforms,
  cacheKeySuffix = 'canyon-haze'
): void {
  material.customProgramCacheKey = () => cacheKeySuffix;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uSunDir = uniforms.uSunDir;
    shader.uniforms.uHazeCoolColor = uniforms.uHazeCoolColor;
    shader.uniforms.uHazeWarmColor = uniforms.uHazeWarmColor;
    shader.uniforms.uHazeDensity = uniforms.uHazeDensity;
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uCloudSunScale = uniforms.uCloudSunScale;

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
        ${CANYON_AERIAL_HAZE_PARS}
        ${CANYON_CLOUD_PARS}`
      )
      .replace(
        '#include <aomap_fragment>',
        `#include <aomap_fragment>
        {
          float cloudSun = canyonCloudSunFactor(vCanyonWorldPos);
          reflectedLight.directDiffuse *= cloudSun;
          reflectedLight.directSpecular *= cloudSun;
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
 * Injects desert wind sway, upward-bent soft foliage normals, backlit golden sun translucency,
 * cloud shadows, and spectral aerial perspective into vegetation materials.
 */
export function applyCanyonFoliageShader(
  material: THREE.MeshStandardMaterial,
  uniforms: CanyonShaderUniforms,
  swayAmp: number,
  translucencyTint: THREE.Color,
  cacheKeySuffix: string
): void {
  material.customProgramCacheKey = () => cacheKeySuffix;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uSunDir = uniforms.uSunDir;
    shader.uniforms.uHazeCoolColor = uniforms.uHazeCoolColor;
    shader.uniforms.uHazeWarmColor = uniforms.uHazeWarmColor;
    shader.uniforms.uHazeDensity = uniforms.uHazeDensity;
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uCloudSunScale = uniforms.uCloudSunScale;
    shader.uniforms.uFoliageTransCol = { value: translucencyTint };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime;
        varying vec3 vCanyonWorldPos;
        varying float vTipMask;`
      )
      .replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
        objectNormal = normalize(mix(objectNormal, vec3(0.0, 1.0, 0.0), 0.52));`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vTipMask = clamp(position.y * 1.25, 0.0, 1.0);
        {
          vec4 instOrigin = vec4(0.0, 0.0, 0.0, 1.0);
          #ifdef USE_INSTANCING
            instOrigin = instanceMatrix * instOrigin;
          #endif
          instOrigin = modelMatrix * instOrigin;
          float gust = sin(uTime * 2.25 + instOrigin.x * 0.37 + instOrigin.z * 0.29)
                     + 0.45 * sin(uTime * 3.9 - instOrigin.z * 0.51);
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
        varying float vTipMask;
        ${CANYON_AERIAL_HAZE_PARS}
        ${CANYON_CLOUD_PARS}`
      )
      .replace(
        '#include <aomap_fragment>',
        `#include <aomap_fragment>
        {
          float cloudSun = canyonCloudSunFactor(vCanyonWorldPos);
          reflectedLight.directDiffuse *= cloudSun;
          reflectedLight.directSpecular *= cloudSun;
          vec3 viewRay = normalize(vCanyonWorldPos - cameraPosition);
          float backLit = pow(max(dot(viewRay, normalize(uSunDir)), 0.0), 3.6);
          reflectedLight.directDiffuse += diffuseColor.rgb * uFoliageTransCol * backLit * vTipMask * 0.85 * cloudSun;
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

vec3 blendWhiteout(vec3 n1, vec3 n2) {
  return normalize(vec3(n1.xy + n2.xy, n1.z * n2.z));
}

// Rotated top-down UV frame so caprock/slickrock textures never align with canyon axes
const mat2 CANYON_TOP_ROT = mat2(0.7986, 0.6018, -0.6018, 0.7986);
// Coprime secondary UV rotation for anti-tiling blend
const mat2 CANYON_ANTI_ROT = mat2(0.9397, -0.3420, 0.3420, 0.9397);

vec3 sampleTriplanarAlbedo(sampler2D texSide, sampler2D texTop, vec3 wPos, vec3 triW, float scale) {
  vec3 sx = texture2D(texSide, wPos.zy * scale).rgb;
  vec3 sy = texture2D(texTop, (CANYON_TOP_ROT * wPos.xz) * (scale * 0.88) + vec2(0.31, 0.17)).rgb;
  vec3 sz = texture2D(texSide, wPos.xy * scale).rgb;
  return sx * triW.x + sy * triW.y + sz * triW.z;
}

vec2 sampleTriplanarAoRough(sampler2D armSide, sampler2D armTop, vec3 wPos, vec3 triW, float scale) {
  vec2 sx = texture2D(armSide, wPos.zy * scale).rg;
  vec2 sy = texture2D(armTop, (CANYON_TOP_ROT * wPos.xz) * (scale * 0.88) + vec2(0.31, 0.17)).rg;
  vec2 sz = texture2D(armSide, wPos.xy * scale).rg;
  return sx * triW.x + sy * triW.y + sz * triW.z;
}

vec3 sampleTriplanarWorldNormalOffset(sampler2D norSide, sampler2D norTop, vec3 wPos, vec3 triW, float scale) {
  vec2 nx = texture2D(norSide, wPos.zy * scale).xy * 2.0 - 1.0;
  vec2 ny = (texture2D(norTop, (CANYON_TOP_ROT * wPos.xz) * (scale * 0.88) + vec2(0.31, 0.17)).xy * 2.0 - 1.0) * CANYON_TOP_ROT;
  vec2 nz = texture2D(norSide, wPos.xy * scale).xy * 2.0 - 1.0;

  vec3 offX = vec3(0.0, nx.y, nx.x);
  vec3 offY = vec3(ny.x, 0.0, ny.y);
  vec3 offZ = vec3(nz.x, nz.y, 0.0);
  return offX * triW.x + offY * triW.y + offZ * triW.z;
}
`;

export interface CanyonRockMaterialOptions {
  hasTrailInfo?: boolean;
  keySuffix?: string;
}

/**
 * Next-Gen Photoscanned & Geology-Coupled Grand Canyon Terrain Shader:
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
  const suffix = options.keySuffix ?? (hasTrailInfo ? 'trail' : 'rock');

  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.86,
    metalness: 0.02,
    envMapIntensity: 0.52,
  });

  mat.customProgramCacheKey = () => `canyon-geology-v2-${suffix}`;

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uStrataLUT = uniforms.uStrataLUT;
    shader.uniforms.uCliffDiff = uniforms.uCliffDiff;
    shader.uniforms.uCliffNor = uniforms.uCliffNor;
    shader.uniforms.uCliffArm = uniforms.uCliffArm;
    shader.uniforms.uCliffDisp = uniforms.uCliffDisp;
    shader.uniforms.uCaprockDiff = uniforms.uCaprockDiff;
    shader.uniforms.uCaprockNor = uniforms.uCaprockNor;
    shader.uniforms.uCaprockArm = uniforms.uCaprockArm;
    shader.uniforms.uSandDiff = uniforms.uSandDiff;
    shader.uniforms.uSandNor = uniforms.uSandNor;
    shader.uniforms.uGravelDiff = uniforms.uGravelDiff;
    shader.uniforms.uGravelNor = uniforms.uGravelNor;
    shader.uniforms.uSandRippleNor = uniforms.uSandRippleNor;
    shader.uniforms.uSunDir = uniforms.uSunDir;
    shader.uniforms.uHazeCoolColor = uniforms.uHazeCoolColor;
    shader.uniforms.uHazeWarmColor = uniforms.uHazeWarmColor;
    shader.uniforms.uHazeDensity = uniforms.uHazeDensity;
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uCloudSunScale = uniforms.uCloudSunScale;

    const trailAttrVert = hasTrailInfo
      ? `attribute vec2 aTrailInfo;
         attribute vec3 aGeoMeta;
         varying vec2 vTrailInfo;
         varying vec3 vGeoMeta;`
      : `varying vec2 vTrailInfo;
         varying vec3 vGeoMeta;`;

    const trailAssignVert = hasTrailInfo
      ? `vTrailInfo = aTrailInfo;
         vGeoMeta = aGeoMeta;`
      : `vTrailInfo = vec2(0.0, 0.0);
         vGeoMeta = vec3(0.0, 0.0, 0.0);`;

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
          canyonWn = mat3( instanceMatrix ) * canyonWn;
        #endif
        vCanyonWorldNormal = normalize( mat3( modelMatrix ) * canyonWn );
        ${trailAssignVert}`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D uStrataLUT;
        uniform sampler2D uCliffDiff;
        uniform sampler2D uCliffNor;
        uniform sampler2D uCliffArm;
        uniform sampler2D uCliffDisp;
        uniform sampler2D uCaprockDiff;
        uniform sampler2D uCaprockNor;
        uniform sampler2D uCaprockArm;
        uniform sampler2D uSandDiff;
        uniform sampler2D uSandNor;
        uniform sampler2D uGravelDiff;
        uniform sampler2D uGravelNor;
        uniform sampler2D uSandRippleNor;
        varying vec3 vCanyonWorldNormal;
        varying vec2 vTrailInfo;
        varying vec3 vGeoMeta;
        ${CANYON_AERIAL_HAZE_PARS}
        ${CANYON_CLOUD_PARS}
        ${GLSL_TRIPLANAR_LIB}`
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>

        vec3 wPos = vCanyonWorldPos;
        vec3 wNorm = normalize(vCanyonWorldNormal);
        vec3 triW = pow(abs(wNorm), vec3(5.0));
        triW /= max(triW.x + triW.y + triW.z, 1e-5);
        float camDist = length(wPos - cameraPosition);

        float slopeUp = clamp(wNorm.y, 0.0, 1.0);
        float cliffVertical = 1.0 - smoothstep(0.20, 0.68, abs(wNorm.y));

        // 1:1 coupled stratigraphic coordinate + lithological hardness (strataSample.a)
        float macroNoise = canyonNoise2(wPos.xz * 0.012);
        float midNoise = canyonNoise2(wPos.xz * 0.052);
        // Break concentric topographic contour rings on rounded/horizontal cliff crests
        float crestWarp = triW.y * (canyonFbm2(wPos.xz * 0.032 + vec2(3.1, 7.4)) - 0.5) * 0.058;
        float strataCoord = clamp(canyonStrataCoord(wPos) + crestWarp, 0.0, 1.0);
        vec4 strataSample = texture2D(uStrataLUT, vec2(strataCoord, 0.5));
        vec3 capWeathered = mix(strataSample.rgb, vec3(0.41, 0.27, 0.16), 0.34);
        strataSample.rgb = mix(strataSample.rgb, capWeathered, smoothstep(0.30, 0.82, triW.y) * 0.56);
        float formationHardness = strataSample.a;

        float talusMask = clamp(vGeoMeta.x, 0.0, 1.0);
        // Physical angle-of-repose gate (~55 deg max): sheer/steep walls NEVER accumulate smoothed talus smears!
        float angleOfRepose = smoothstep(0.52, 0.75, slopeUp);
        float shaleBenchRubble = (1.0 - smoothstep(0.20, 0.52, formationHardness)) * smoothstep(0.46, 0.78, slopeUp);
        float rubbleMask = clamp(max(talusMask * angleOfRepose, shaleBenchRubble * 0.72), 0.0, 1.0);

        // Trail & riverbank encoding:
        // - Trail vertices have vTrailInfo.x in [-1.05, 1.05] and vTrailInfo.y > 0
        // - Riverbar vertices encode vTrailInfo.x = 2.0 + heightAboveRiver
        float isRiverBank = step(1.95, vTrailInfo.x);
        float hAboveRiver = max(0.0, vTrailInfo.x - 2.0);
        float rawOnTrail = (1.0 - isRiverBank) * clamp(vTrailInfo.y, 0.0, 1.0);

        float flatSlope = smoothstep(0.66, 0.90, slopeUp);
        float riverBarWash = max(
          isRiverBank * clamp(vTrailInfo.y, 0.0, 1.0),
          smoothstep(23.0, 14.0, wPos.y) * smoothstep(0.46, 0.78, slopeUp) * (1.0 - rawOnTrail)
        );
        float sandSkirt = rawOnTrail * smoothstep(0.04, 0.45, rawOnTrail) * smoothstep(0.42, 0.78, slopeUp);
        float trailPresence = smoothstep(0.08, 0.58, rawOnTrail);
        float sandZoneCoverage = clamp(max(trailPresence * flatSlope, max(sandSkirt, riverBarWash)), 0.0, 1.0);

        // Exposed slickrock slabs poking through the sandy trail (stronger on steeper trail pitches & bends)
        float slickNoise = canyonFbm2(wPos.xz * 0.046 + vec2(4.7, 9.1));
        float trailCenterLat = abs(vTrailInfo.x);
        float slickrockMask = 0.0;
        if (trailPresence > 0.05) {
          float slickBias = (1.0 - smoothstep(0.96, 0.996, slopeUp)) * 0.16;
          slickrockMask = trailPresence * smoothstep(0.57 - slickBias, 0.73 - slickBias, slickNoise);
        }

        // Soften distant opposite-wall trail outer shoulders toward canyon rock so far trails read as rugged dirt tracks
        float farTrailSoften = smoothstep(70.0, 185.0, camDist) * smoothstep(0.52, 0.96, abs(vTrailInfo.x));
        float sandCoverage = sandZoneCoverage * (1.0 - slickrockMask * 0.88) * (1.0 - farTrailSoften * 0.72);
        float rockMask = 1.0 - sandCoverage;

        // --- PHOTOSCAN ROCK & CLIFF SAMPLING + ANALYTIC MID-DISTANCE CLIFF CHISELING ---
        vec3 rockPhotoCol = vec3(0.24, 0.15, 0.09);
        vec2 rockArm = vec2(0.85, 0.84);
        vec3 macroOffW = vec3(0.0);
        vec3 microOffW = vec3(0.0);
        vec3 chiselFacetOffW = vec3(0.0);
        float chiselJointAO = 1.0;
        float microSunShadow = 1.0;

        if (rockMask > 0.02) {
          // 2-step world-space triplanar parallax on close steep cliffs (<65m) using uCliffDisp heightmap
          vec3 rockSamplePos = wPos;
          if (camDist < 65.0 && cliffVertical > 0.20) {
            float pomFade = (1.0 - smoothstep(30.0, 65.0, camDist)) * cliffVertical;
            vec3 viewToCam = normalize(cameraPosition - wPos);
            vec3 tangView = viewToCam - wNorm * dot(viewToCam, wNorm);
            float sideSum = max(triW.x + triW.z, 1e-4);
            float hX = texture2D(uCliffDisp, wPos.zy * 0.16).r;
            float hZ = texture2D(uCliffDisp, wPos.xy * 0.16).r;
            float h0 = (hX * triW.x + hZ * triW.z) / sideSum;
            vec3 p1 = wPos - tangView * ((0.5 - h0) * 0.42 * pomFade);
            float hX2 = texture2D(uCliffDisp, p1.zy * 0.16).r;
            float hZ2 = texture2D(uCliffDisp, p1.xy * 0.16).r;
            float h1 = (hX2 * triW.x + hZ2 * triW.z) / sideSum;
            rockSamplePos = wPos - tangView * ((0.5 - mix(h0, h1, 0.6)) * 0.48 * pomFade);
          }

          // Keep both anti-tiling layers at realistic cliff block scales (~11m and ~19.5m — never a blurry 58m stretch!)
          float scA = 0.088;
          float scB = 0.051;
          vec3 colA = sampleTriplanarAlbedo(uCliffDiff, uCaprockDiff, rockSamplePos, triW, scA);
          vec2 armA = sampleTriplanarAoRough(uCliffArm, uCaprockArm, rockSamplePos, triW, scA);
          vec3 offA = sampleTriplanarWorldNormalOffset(uCliffNor, uCaprockNor, rockSamplePos, triW, scA);

          vec3 wPosShift = rockSamplePos + vec3(37.4, 11.9, -23.6);
          vec3 colB = sampleTriplanarAlbedo(uCliffDiff, uCaprockDiff, wPosShift, triW, scB);
          vec2 armB = sampleTriplanarAoRough(uCliffArm, uCaprockArm, wPosShift, triW, scB);
          vec3 offB = sampleTriplanarWorldNormalOffset(uCliffNor, uCaprockNor, wPosShift, triW, scB);

          float antiTileMix = clamp(0.25 + macroNoise * 0.50, 0.12, 0.78);
          rockPhotoCol = mix(colA, colB, antiTileMix);
          rockArm = mix(armA, armB, antiTileMix * 0.65);
          macroOffW = mix(offA, offB * 0.95, antiTileMix * 0.55);

          // Extend crisp ~3.6m fracture & block detail all the way out to 285m so close & mid cliffs stay sharp!
          if (camDist < 285.0) {
            float microFade = 1.0 - smoothstep(120.0, 285.0, camDist);
            float scMicro = 0.275;
            vec3 mCol = sampleTriplanarAlbedo(uCliffDiff, uCaprockDiff, rockSamplePos, triW, scMicro);
            vec2 mArm = sampleTriplanarAoRough(uCliffArm, uCaprockArm, rockSamplePos, triW, scMicro);
            vec3 mOff = sampleTriplanarWorldNormalOffset(uCliffNor, uCaprockNor, rockSamplePos, triW, scMicro);

            rockPhotoCol = mix(rockPhotoCol, rockPhotoCol * 0.52 + mCol * 0.48, microFade * 0.78);
            rockArm.x *= mix(1.0, clamp(mArm.x * 1.10, 0.30, 1.0), microFade * 0.80);
            rockArm.y = mix(rockArm.y, mArm.y, microFade * 0.60);
            microOffW = mOff * microFade;
          }

          // Multi-scale analytic 3D cliff chiseling (active from 0m -> 600m!):
          // Fine sedimentary ledges & vertical fractures sculpt close cliffs (<95m), handing off smoothly
          // into larger bedding overhangs & blocks at mid/far distance so near walls never look soft or blobby.
          float nearChiselW = 1.0 - smoothstep(48.0, 105.0, camDist);
          float farChiselW = smoothstep(32.0, 115.0, camDist);
          float cliffHardMask = cliffVertical * smoothstep(0.24, 0.70, formationHardness) * (1.0 - rubbleMask * 0.62);
          if (cliffHardMask > 0.02) {
            float hStrat = rockSamplePos.y + canyonStrataDipOffset(wPos.xz) + (midNoise - 0.5) * 2.0;
            vec2 wallTan = normalize(vec2(-wNorm.z, wNorm.x) + vec2(1e-4));
            float alongWall = dot(rockSamplePos.xz, wallTan);

            float ledgeTiltY = 0.0;
            float lateralTilt = 0.0;
            float seamOcc = 0.0;

            // Macro monolith vs finely-bedded variation breaks repetitive horizontal striping on big lower cliffs!
            float wallMonolith = smoothstep(0.28, 0.74, canyonFbm2(wPos.xz * 0.011 + vec2(wPos.y * 0.0035, 1.9)));
            float bedScaleMix = mix(1.0, 0.42, wallMonolith);
            float vertJointBoost = mix(0.85, 1.65, wallMonolith);

            // Fine close-range sedimentary beds (1.55m) + tight vertical fractures (0..105m)
            if (nearChiselW > 0.01) {
              float bedNear = fract(hStrat / 1.55 + (midNoise - 0.5) * 0.38);
              float underN = 1.0 - smoothstep(0.02, 0.19, bedNear);
              float shelfN = smoothstep(0.81, 0.97, bedNear);
              float tierIdxN = floor(hStrat / 1.55);
              float blkCoordN = alongWall * 0.24 + (midNoise - 0.5) * 1.4 + tierIdxN * 2.83;
              float blkIdN = floor(blkCoordN);
              float blkFracN = fract(blkCoordN);
              float rndN = canyonHash21(vec2(blkIdN, tierIdxN + 7.0));
              float hasCrackN = step(0.46, canyonHash21(vec2(blkIdN + 11.0, tierIdxN + 7.0)));
              float jointNotchN = ((1.0 - smoothstep(0.0, 0.12, blkFracN)) - (1.0 - smoothstep(0.0, 0.12, 1.0 - blkFracN))) * hasCrackN;
              float jointCreaseN = max(1.0 - smoothstep(0.0, 0.10, blkFracN), 1.0 - smoothstep(0.0, 0.10, 1.0 - blkFracN)) * hasCrackN;

              ledgeTiltY += (shelfN * 0.44 - underN * 0.58) * nearChiselW * bedScaleMix;
              lateralTilt += ((rndN - 0.5) * 0.42 + jointNotchN * 0.48) * nearChiselW * vertJointBoost;
              seamOcc += (underN * 0.28 * bedScaleMix + jointCreaseN * 0.32) * nearChiselW;
            }

            // Medium 3.8m beds (modulated by monolith mask so massive Redwall/Muav faces vary naturally)
            {
              float bedA = fract(hStrat / 3.8 + (macroNoise - 0.5) * 0.45);
              float underA = 1.0 - smoothstep(0.02, 0.18, bedA);
              float shelfA = smoothstep(0.82, 0.97, bedA);
              float tierIdxA = floor(hStrat / 3.8);
              float warpAlongA = (midNoise - 0.5) * 1.65 + (macroNoise - 0.5) * 2.8;
              float blkCoordA = alongWall * 0.095 + warpAlongA + tierIdxA * 3.71;
              float blkIdA = floor(blkCoordA);
              float blkFracA = fract(blkCoordA);
              float rndA = canyonHash21(vec2(blkIdA, tierIdxA));
              float hasCrackA = step(0.40, canyonHash21(vec2(blkIdA + 17.0, tierIdxA)));
              float jointNotchA = ((1.0 - smoothstep(0.0, 0.11, blkFracA)) - (1.0 - smoothstep(0.0, 0.11, 1.0 - blkFracA))) * hasCrackA;
              float jointCreaseA = max(1.0 - smoothstep(0.0, 0.09, blkFracA), 1.0 - smoothstep(0.0, 0.09, 1.0 - blkFracA)) * hasCrackA;

              float medW = 0.65 + 0.35 * farChiselW;
              ledgeTiltY += (shelfA * 0.40 - underA * 0.54) * medW * bedScaleMix;
              lateralTilt += ((rndA - 0.5) * 0.58 + jointNotchA * 0.58) * medW * vertJointBoost;
              seamOcc += (underA * 0.26 * bedScaleMix + jointCreaseA * 0.32) * medW;
            }

            // Macro 11.8m formation overhangs + broad vertical fluted cliff columns (kills horizontal wallpaper look!)
            if (farChiselW > 0.01) {
              float bedB = fract((hStrat + macroNoise * 3.1) / 11.8);
              float underB = 1.0 - smoothstep(0.02, 0.16, bedB);
              float shelfB = smoothstep(0.84, 0.98, bedB);
              float tierIdxB = floor(hStrat / 11.8);
              float blkCoordB = alongWall * 0.039 + (macroNoise - 0.5) * 2.1 + tierIdxB * 5.13;
              float blkIdB = floor(blkCoordB);
              float blkFracB = fract(blkCoordB);
              float rndB = canyonHash21(vec2(blkIdB, tierIdxB + 41.0));
              float hasCrackB = step(0.32, canyonHash21(vec2(blkIdB + 29.0, tierIdxB + 41.0)));
              float jointNotchB = ((1.0 - smoothstep(0.0, 0.09, blkFracB)) - (1.0 - smoothstep(0.0, 0.09, 1.0 - blkFracB))) * hasCrackB;
              float jointCreaseB = max(1.0 - smoothstep(0.0, 0.07, blkFracB), 1.0 - smoothstep(0.0, 0.07, 1.0 - blkFracB)) * hasCrackB;

              // Tall continuous vertical cliff flutings & dihedral rock pillars spanning multiple formations
              float fluteCoord = alongWall * 0.052 + (macroNoise - 0.5) * 2.4;
              float fluteRaw = canyonNoise2(vec2(fluteCoord, wPos.y * 0.0055)) - 0.5;
              float fluteCrease = 1.0 - smoothstep(0.02, 0.24, abs(fluteRaw) * 2.0);
              float fluteTilt = sign(fluteRaw) * (1.0 - abs(fluteRaw) * 2.0) * 0.72;

              ledgeTiltY += (shelfB * 0.54 - underB * 0.72) * farChiselW * mix(1.0, 0.60, wallMonolith);
              lateralTilt += ((rndB - 0.5) * 0.58 + jointNotchB * 0.55 + fluteTilt) * farChiselW;
              seamOcc += (underB * 0.34 + jointCreaseB * 0.34 + fluteCrease * 0.34) * farChiselW;
            }

            chiselFacetOffW = vec3(
              wallTan.x * lateralTilt,
              ledgeTiltY,
              wallTan.y * lateralTilt
            ) * (cliffHardMask * 1.15);

            chiselJointAO = 1.0 - clamp(seamOcc, 0.0, 0.72) * cliffHardMask;
          }

          // Horizon-mapped self-shadowing inside cliff joints & bedding seams (smooth LOD transition, no popping!)
          if (cliffVertical > 0.15 && camDist < 280.0) {
            vec3 sd = normalize(uSunDir);
            bool xMajor = abs(wNorm.x) > abs(wNorm.z);
            float uvScale = mix(0.24, scA, smoothstep(55.0, 105.0, camDist));
            vec2 wallUv = (xMajor ? rockSamplePos.zy : rockSamplePos.xy) * uvScale;
            vec2 sun2D = xMajor ? vec2(sd.z, sd.y) : vec2(sd.x, sd.y);
            float wallOut = xMajor ? sd.x * sign(wNorm.x) : sd.z * sign(wNorm.z);
            float sunLen2D = length(sun2D);
            if (sunLen2D > 0.05 && wallOut > -0.30) {
              vec2 stepDir = sun2D / sunLen2D;
              float graze = clamp(1.0 - max(0.0, wallOut) * 0.85, 0.30, 1.0);
              float h0 = texture2D(uCliffDisp, wallUv).r;
              float h1 = texture2D(uCliffDisp, wallUv + stepDir * 0.014).r;
              float h2 = texture2D(uCliffDisp, wallUv + stepDir * 0.032).r;
              float rise = max(0.0, wallOut) * 0.13;
              float occ = max(h1 - h0 - rise, (h2 - h0 - rise * 2.1) * 0.88) * graze;
              float fadeMs = (1.0 - smoothstep(160.0, 280.0, camDist)) * cliffVertical;
              microSunShadow = 1.0 - clamp(occ * 3.3, 0.0, 0.66) * fadeMs;
            }
          }
        }

        // Normalize photoscan diffuse around 1.0 using mostly luminance so red formations stay natural & crisp
        vec3 meanCliff = mix(vec3(0.235, 0.148, 0.088), vec3(0.285, 0.258, 0.222), triW.y);
        vec3 chromaDetail = clamp(rockPhotoCol / meanCliff, vec3(0.38), vec3(1.55));
        float lumDetail = clamp(dot(rockPhotoCol, vec3(0.299, 0.587, 0.114)) / dot(meanCliff, vec3(0.299, 0.587, 0.114)), 0.38, 1.55);
        vec3 rockDetailMult = mix(vec3(lumDetail), chromaDetail, 0.16);

        // Coconino Sandstone (~0.78..0.88) fossil sand-dune diagonal cross-bedding
        float coconinoMask = smoothstep(0.775, 0.795, strataCoord) * (1.0 - smoothstep(0.865, 0.885, strataCoord)) * cliffVertical;
        if (coconinoMask > 0.01) {
          float xbedPhase = (wPos.x * 0.52 + wPos.z * 0.44) * 0.48 + wPos.y * 1.35 + macroNoise * 4.2;
          float xbed = sin(xbedPhase);
          rockDetailMult *= 1.0 + xbed * 0.09 * coconinoMask;
          macroOffW.y += cos(xbedPhase) * 0.16 * coconinoMask;
        }

        float rockCavityAO = clamp(mix(0.24, 1.0, rockArm.x) * chiselJointAO, 0.18, 1.0);
        vec3 bedrockAlbedo = strataSample.rgb * rockDetailMult * mix(0.76, 1.0, chiselJointAO);

        // --- TALUS BOULDER FIELDS, INTERBEDDED SHALE RIBS & EROSIONAL GULLIES ---
        // (Avoids mipmap-flattened fine pebble blur at distance by combining coarse rockfall boulder
        //  relief, thin emerging siltstone/sandstone ribs poking through shale slopes, and crisp V-gullies!)
        vec3 rubbleOffW = vec3(0.0);
        float rillAO = 1.0;
        if (rubbleMask > 0.02) {
          // Close-up fine pebble gravel (<65m) hands off to coarse multi-meter fallen talus boulders at mid/far range
          float closePebbleW = 1.0 - smoothstep(25.0, 75.0, camDist);
          vec3 fineGrav = sampleTriplanarAlbedo(uGravelDiff, uGravelDiff, wPos, triW, 0.24);
          vec3 boulderCol = sampleTriplanarAlbedo(uCaprockDiff, uCaprockDiff, wPos + vec3(11.4, 3.7, -8.9), triW, 0.095);
          vec3 gravCol = mix(boulderCol, fineGrav, closePebbleW);

          vec3 boulderOff = sampleTriplanarWorldNormalOffset(uCaprockNor, uCaprockNor, wPos + vec3(11.4, 3.7, -8.9), triW, 0.095);
          vec3 slabTalusOff = sampleTriplanarWorldNormalOffset(uCliffNor, uCaprockNor, wPos, triW, 0.14);
          rubbleOffW = (boulderOff * 0.95 + slabTalusOff * 0.65);
          if (closePebbleW > 0.02) {
            vec3 fineOff = sampleTriplanarWorldNormalOffset(uGravelNor, uGravelNor, wPos, triW, 0.24);
            rubbleOffW = mix(rubbleOffW, fineOff * 0.95, closePebbleW * 0.65);
          }

          // Thin resistant interbedded siltstone/sandstone ledges poking horizontally out through shale benches!
          float hBench = wPos.y + canyonStrataDipOffset(wPos.xz) + (midNoise - 0.5) * 1.4;
          float ribPhase = fract(hBench / 5.4);
          float emergingRib = smoothstep(0.74, 0.88, ribPhase) * (1.0 - smoothstep(0.93, 1.0, ribPhase));
          // Where a hard rock rib pokes through the slope, expose solid stratified bedrock & sharp shelf normal!
          rubbleMask *= (1.0 - emergingRib * 0.82);
          rubbleOffW.y += (emergingRib - (1.0 - smoothstep(0.62, 0.74, ribPhase)) * 0.35) * 0.75;

          // Deep V-cut downslope erosional gullies / rockfall chutes with crisp sunlit side-normals
          vec2 downSlope = normalize(wNorm.xz + vec2(1e-4));
          vec2 acrossSlope = vec2(-downSlope.y, downSlope.x);
          float acrossCoord = dot(wPos.xz, acrossSlope);
          float rillRaw1 = canyonNoise2(vec2(acrossCoord * 0.068 + macroNoise * 1.9, wPos.y * 0.015)) - 0.5;
          float rillRaw2 = canyonNoise2(vec2(acrossCoord * 0.19 + midNoise * 1.5, wPos.y * 0.040)) - 0.5;
          float rill1 = abs(rillRaw1) * 2.0;
          float rill2 = abs(rillRaw2) * 2.0;
          float gullyCrease = 1.0 - smoothstep(0.03, 0.38, rill1 * 0.66 + rill2 * 0.34);
          float rillSideTilt = (sign(rillRaw1) * (1.0 - rill1) * 0.68 + sign(rillRaw2) * (1.0 - rill2) * 0.38);
          rubbleOffW += vec3(acrossSlope.x * rillSideTilt, -gullyCrease * 0.22, acrossSlope.y * rillSideTilt);
          rillAO = 1.0 - gullyCrease * 0.44;

          float gravLum = clamp(dot(gravCol, vec3(0.3, 0.59, 0.11)) / mix(0.26, 0.22, closePebbleW), 0.42, 1.58);
          // Keep talus/bench rubble tightly anchored to the local geological formation color (no beige fog band!)
          vec3 screeBase = mix(strataSample.rgb * 0.92, vec3(0.33, 0.22, 0.14), 0.22);
          vec3 screeAlbedo = screeBase * gravLum * mix(0.68, 1.06, 1.0 - gullyCrease);

          bedrockAlbedo = mix(bedrockAlbedo, screeAlbedo, rubbleMask * 0.72);
          rockCavityAO = mix(rockCavityAO, clamp(0.46 + 0.54 * gravLum, 0.30, 1.0) * rillAO, rubbleMask * 0.68);
        }

        vec3 rockAlbedo = bedrockAlbedo;

        // Warm buff dust settling on flat ledges & caprock benches (excluding active trail)
        float ledgeDust = flatSlope * (1.0 - trailPresence) * (0.40 + 0.60 * midNoise);
        rockAlbedo = mix(rockAlbedo, mix(strataSample.rgb, vec3(0.46, 0.32, 0.19), 0.55), ledgeDust * 0.32);

        // --- INNER-GORGE VISHNU SCHIST VERTICAL FOLIATION & PALE PINK ZOROASTER GRANITE VEINS (<14% height) ---
        float vishnuMask = (1.0 - smoothstep(0.08, 0.135, strataCoord)) * cliffVertical;
        if (vishnuMask > 0.01) {
          vec2 vTan = normalize(vec2(-wNorm.z, wNorm.x) + vec2(1e-4));
          float vAlong = dot(wPos.xz, vTan);
          float fol = canyonFbm2(vec2(vAlong * 0.16, wPos.y * 0.025) + vec2(macroNoise * 2.0, 0.0));
          float dikeCoord = abs(sin((vAlong * 0.035 + wPos.y * 0.022 + fol * 3.2) * 3.14159));
          float graniteVein = (1.0 - smoothstep(0.02, 0.12, dikeCoord)) * smoothstep(0.42, 0.72, fol);
          vec3 darkSchist = vec3(0.085, 0.088, 0.102) * (0.72 + 0.55 * fol);
          vec3 roseGranite = vec3(0.56, 0.39, 0.33);
          rockAlbedo = mix(rockAlbedo, mix(darkSchist, roseGranite, graniteVein * 0.82), vishnuMask * 0.75);
          chiselFacetOffW += vec3(vTan.x, 0.12, vTan.y) * ((fol - 0.5) * 0.95 * vishnuMask);
        }

        // --- BROAD VERTICAL DESERT VARNISH TAPESTRIES & FRESH ROCKFALL FRACTURE SCARS ---
        // Dramatic dark manganese water-runoff drapes & pale exposed fresh-sheared cliff scars cut vertically
        // across horizontal sedimentary strata (especially vivid on towering lower-gorge Redwall & Muav walls!)
        float warpV = canyonNoise2(wPos.xz * 0.022 + wPos.y * 0.009);
        float broadCurtain = canyonFbm2(vec2((wPos.x - wPos.z) * 0.028 + warpV * 2.6, wPos.y * 0.0042));
        float fineStreak = canyonFbm2(vec2((wPos.x + wPos.z) * 0.075 + warpV * 1.9, wPos.y * 0.0085));
        float hardCliff = smoothstep(0.42, 0.85, formationHardness);
        float varnishMask =
          cliffVertical *
          hardCliff *
          (1.0 - rubbleMask * 0.75) *
          smoothstep(0.14, 0.28, strataCoord) *
          smoothstep(0.48, 0.78, broadCurtain * 0.62 + fineStreak * 0.38);
        rockAlbedo = mix(rockAlbedo, vec3(0.055, 0.038, 0.036), varnishMask * 0.66);

        // Freshly sheared rockfall scars expose brighter unweathered salmon-buff stone between dark varnish drapes
        float scarNoise = canyonFbm2(vec2((wPos.x - wPos.z) * 0.019 + 11.4, wPos.y * 0.008 + 5.2));
        float scarMask =
          cliffVertical *
          (1.0 - varnishMask) *
          (1.0 - rubbleMask * 0.65) *
          smoothstep(0.64, 0.84, scarNoise) *
          smoothstep(0.16, 0.34, strataCoord);
        vec3 freshRockCol = mix(strataSample.rgb * 1.38, vec3(0.64, 0.44, 0.30), 0.38);
        rockAlbedo = mix(rockAlbedo, freshRockCol, scarMask * 0.52);

        // --- FAR-WALL & BENCH PINYON-JUNIPER / BLACKBRUSH DESERT SHRUB SPECKLE ---
        float shrubShadowAO = 1.0;
        vec3 shrubNormOff = vec3(0.0);
        // Only fade in beyond 95m on gentler benches/plateaus (slopeUp > 0.60) with jagged FBM edges so they read as fine distant scrub, never mid-range spots
        float shrubDistFade = smoothstep(95.0, 210.0, camDist) * (1.0 - smoothstep(700.0, 1200.0, camDist));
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
            float hasShrub = step(1.0 - habitat * patchDensity * 0.68, rnd.x);
            if (hasShrub > 0.5) {
              vec2 center = vec2(0.25 + rnd.y * 0.50, 0.25 + fract(rnd.x * 17.3) * 0.50);
              float edgeJagged = (canyonNoise2(wPos.xz * 2.8) - 0.5) * 0.16;
              float radius = 0.19 + rnd.y * 0.14;
              vec2 dVec = f - center;
              float d = length(dVec) + edgeJagged;
              float crown = (1.0 - smoothstep(radius * 0.45, radius, d)) * shrubDistFade;
              if (crown > 0.01) {
                vec3 sageTone = mix(vec3(0.095, 0.112, 0.068), vec3(0.135, 0.142, 0.088), rnd.y);
                rockAlbedo = mix(rockAlbedo, sageTone, crown * 0.62);
                shrubNormOff = vec3(dVec.x, 0.22, dVec.y) * (crown * 1.1);
                rockCavityAO = mix(rockCavityAO, 0.68, crown * 0.45);
              }
              vec2 sunStep = -normalize(uSunDir.xz + vec2(1e-4)) * (radius * 0.65);
              float sd = length(f - (center + sunStep)) + edgeJagged * 0.5;
              float sDot = (1.0 - smoothstep(radius * 0.30, radius * 0.95, sd)) * shrubDistFade;
              shrubShadowAO = 1.0 - sDot * 0.28;
            }
          }
        }

        // --- 5-ZONE PHOTOREALISTIC TRAIL & RIVERBAR SURFACE ---
        vec3 sandWorldOff = vec3(0.0);
        float sandFinalRough = 0.88;
        float sandCavityAO = 1.0;
        vec3 sandAlbedo = vec3(0.45, 0.26, 0.13);

        if (sandCoverage > 0.02) {
          // 1. Base photoscanned desert sand (coprime dual-scale to prevent repeats)
          vec2 sUv1 = wPos.xz * 0.34;
          vec2 sUv2 = (CANYON_ANTI_ROT * wPos.xz) * 0.078 + vec2(0.17, 0.63);
          vec3 sPhoto = mix(texture2D(uSandDiff, sUv1).rgb, texture2D(uSandDiff, sUv2).rgb, 0.42);
          vec2 sNor = texture2D(uSandNor, sUv1).xy * 2.0 - 1.0;

          // 2. Transverse wind-blown sand ripples (stronger in drift pockets & riverbars, pressed flat on racing line)
          float lat = trailCenterLat;
          float racingLine = rawOnTrail * (1.0 - smoothstep(0.18, 0.48, lat));
          float shoulderGravel = rawOnTrail * smoothstep(0.50, 0.88, lat + (midNoise - 0.5) * 0.26);
          // Also scatter gravel around slickrock margins!
          shoulderGravel = clamp(max(shoulderGravel, slickrockMask * (1.0 - slickrockMask) * 2.4), 0.0, 1.0);
          float rippleWeight = clamp(1.0 - racingLine * 0.78 - shoulderGravel * 0.70, 0.12, 1.0);

          vec4 ripA = texture2D(uSandRippleNor, wPos.xz * 0.38);
          vec3 ripN = ripA.xyz * 2.0 - 1.0;
          if (camDist < 60.0) {
            vec3 ripB = texture2D(uSandRippleNor, wPos.xz * 1.12 + vec2(0.37, 0.71)).xyz * 2.0 - 1.0;
            ripN = blendWhiteout(ripN, ripB);
          }

          // Warm Colorado Canyon ochre-tan sand calibrated from photoscan luminance
          float sLum = clamp(dot(sPhoto, vec3(0.3, 0.59, 0.11)) / 0.26, 0.62, 1.38);
          float rippleCrest = clamp(0.5 + ripN.x * 0.45 + ripN.y * 0.30, 0.0, 1.0);
          vec3 driftSand = mix(vec3(0.39, 0.21, 0.098), vec3(0.54, 0.31, 0.150), rippleCrest) * sLum;
          // Sun-baked compacted hardpan in the center riding line
          vec3 hardpan = vec3(0.50, 0.29, 0.145) * mix(0.88, 1.10, sLum);
          sandAlbedo = mix(driftSand, hardpan, racingLine * 0.75);
          sandFinalRough = mix(mix(0.85, 0.95, ripA.a), 0.76, racingLine * 0.75);

          // Subtle tire track scuffs inside the hardpan line
          if (rawOnTrail > 0.05) {
            float rutA = exp(-pow((lat - 0.16) * 9.0, 2.0));
            float rutB = exp(-pow((lat - 0.33) * 10.0, 2.0));
            float trackMask = clamp((rutA * 0.65 + rutB * 0.35) * rawOnTrail, 0.0, 1.0);
            sandAlbedo *= 1.0 - trackMask * 0.16;
            ripN.x += (lat < 0.16 ? -1.0 : 1.0) * rutA * 0.22;
          }

          vec2 combSandXY = sNor * 0.42 + ripN.xy * (0.52 * rippleWeight);
          sandWorldOff = vec3(combSandXY.x, 0.0, combSandXY.y);

          // 3. Coarse scree / pebble gravel shoulders (sandy_gravel_02 photoscan)
          if (shoulderGravel > 0.02) {
            vec2 gUv = wPos.xz * 0.46;
            vec3 gCol = texture2D(uGravelDiff, gUv).rgb;
            vec2 gNor = texture2D(uGravelNor, gUv).xy * 2.0 - 1.0;
            float gLum = clamp(dot(gCol, vec3(0.3, 0.59, 0.11)) / 0.22, 0.42, 1.52);
            vec3 gravelTinted = mix(gCol * 1.15, vec3(0.42, 0.24, 0.12) * gLum, 0.45);
            sandAlbedo = mix(sandAlbedo, gravelTinted, shoulderGravel * 0.85);
            sandWorldOff = mix(sandWorldOff, vec3(gNor.x, 0.0, gNor.y) * 0.78, shoulderGravel * 0.85);
            sandCavityAO = mix(1.0, clamp(0.65 + 0.35 * gLum, 0.48, 1.0), shoulderGravel * 0.7);
            sandFinalRough = mix(sandFinalRough, 0.91, shoulderGravel * 0.8);
          }

          // 4. Wet capillary-darkened sand & specular silt sheen right along the river waterline
          float wetMask = isRiverBank * (1.0 - smoothstep(0.08, 0.68 + midNoise * 0.30, hAboveRiver));
          if (wetMask > 0.01) {
            sandAlbedo *= mix(1.0, 0.52, wetMask);
            sandFinalRough = mix(sandFinalRough, 0.26, wetMask * 0.88);
            sandWorldOff *= (1.0 - wetMask * 0.65);
          }
        }

        // Crisp micro-ledge bevel where trail sand meets exposed slickrock slabs
        float slickEdgeGrad = slickrockMask * (1.0 - slickrockMask) * 1.2;

        vec3 finalAlbedo = mix(sandAlbedo, rockAlbedo, rockMask);
        finalAlbedo = mix(vec3(dot(finalAlbedo, vec3(0.2126, 0.7152, 0.0722))), finalAlbedo, 0.94);
        float finalAO = mix(sandCavityAO, rockCavityAO, rockMask);
        diffuseColor.rgb *= finalAlbedo;
        `
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        // Dry desert sandstone stays matte (0.78..0.97) with zero waxy plastic sheen; only trail slickrock & wet sandbars catch low-roughness glint
        float baseRockRough = mix(0.96, 0.82, formationHardness);
        float rockRough = clamp(mix(baseRockRough, max(rockArm.y, 0.74), 0.45), 0.78, 0.97);
        rockRough = mix(rockRough, 0.95, rubbleMask * 0.75);
        rockRough = mix(rockRough, 0.72, slickrockMask * 0.75);
        roughnessFactor = mix(sandFinalRough, rockRough, rockMask);
        `
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        vec3 finalWorldNormal = wNorm;
        {
          // Chisel steep close-up rocks (<38m) slightly toward triangle facet normal for crisp 3D overhangs
          vec3 rockBaseW = wNorm;
          float chiselMask = 0.32 * rockMask * (1.0 - slickrockMask) * (1.0 - smoothstep(14.0, 38.0, camDist));
          if (chiselMask > 0.005) {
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

          // Boost normal map relief slightly at mid-distance (60..320m) to counteract mipmap smoothing
          float midNormalBoost = 1.0 + smoothstep(50.0, 190.0, camDist) * 0.35;
          vec3 rockPerturbedW = normalize(
            rockBaseW +
            macroOffW * ((1.22 - rubbleMask * 0.40) * midNormalBoost) +
            microOffW * (0.85 - rubbleMask * 0.28) +
            chiselFacetOffW +
            rubbleOffW * rubbleMask +
            shrubNormOff +
            vec3(slickEdgeGrad * 0.25, 0.0, slickEdgeGrad * 0.25)
          );

          vec3 sandPerturbedW = normalize(wNorm + sandWorldOff);
          finalWorldNormal = normalize(mix(sandPerturbedW, rockPerturbedW, rockMask));

          normal = normalize((viewMatrix * vec4(finalWorldNormal, 0.0)).xyz);
        }
        `
      )
      .replace(
        '#include <aomap_fragment>',
        `#include <aomap_fragment>
        {
          float macroShadowWeight = smoothstep(28.0, 46.0, camDist);
          float macroSunVis = 1.0 - clamp(vGeoMeta.y, 0.0, 0.86) * macroShadowWeight;
          float macroAlcoveAO = 1.0 - clamp(vGeoMeta.z, 0.0, 0.62);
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

          float directVis = mix(0.46, 1.0, finalAO) * microSunShadow * shrubShadowAO * macroSunVis * cloudSun;
          reflectedLight.directDiffuse *= directVis * orenNayarBoost;
          reflectedLight.directSpecular *= directVis;

          // Directional sky-vault normal response inside shadows: upward-tilted rock shelves & stepped benches
          // catch cool bright sky while undercut overhangs & deep vertical ravines drop into crisp shadow!
          float skyDomeFacing = clamp(0.5 + 0.5 * finalWorldNormal.y, 0.0, 1.0);
          float skyDirectionalContrast = mix(0.44, 1.38, pow(skyDomeFacing, 1.22));
          reflectedLight.indirectDiffuse *= finalAO * macroAlcoveAO * skyDirectionalContrast;
          reflectedLight.indirectSpecular *= finalAO * macroAlcoveAO * skyDirectionalContrast;

          // Warm canyon wall inter-reflection using sculpted finalWorldNormal so shadowed lower-gorge buttresses,
          // rock fins, and vertical flutes catch vivid sunlit-opposite-wall bounce on one side & cool shade on the other!
          vec2 awayFromSun = -normalize(uSunDir.xz);
          float bounceFacing = clamp(dot(finalWorldNormal.xz, awayFromSun) * 0.78 + 0.22, 0.0, 1.0) * (1.0 - slopeUp * 0.62);
          float downFacing = clamp(0.5 - 0.5 * finalWorldNormal.y, 0.0, 1.0);
          vec3 bounceLight = vec3(1.0, 0.62, 0.36) * (bounceFacing * 0.30 + downFacing * 0.14);
          reflectedLight.indirectDiffuse += diffuseColor.rgb * bounceLight * finalAO * macroAlcoveAO;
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
