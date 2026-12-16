import * as THREE from 'three';
import { ProceduralRockTextureSet } from './ProceduralRockTextures';

export interface CanyonShaderUniforms {
  uStrataLUT: { value: THREE.DataTexture };
  uRockNormalAO: { value: THREE.DataTexture };
  uRockAlbedoRough: { value: THREE.DataTexture };
  uSandNormalRough: { value: THREE.DataTexture };
  uSunDir: { value: THREE.Vector3 };
  uHazeCoolColor: { value: THREE.Color };
  uHazeWarmColor: { value: THREE.Color };
  uHazeDensity: { value: number };
  uTime: { value: number };
}

export function createCanyonShaderUniforms(
  strataLUT: THREE.DataTexture,
  textures: ProceduralRockTextureSet
): CanyonShaderUniforms {
  return {
    uStrataLUT: { value: strataLUT },
    uRockNormalAO: { value: textures.cliffNormalAO },
    uRockAlbedoRough: { value: textures.cliffAlbedoRough },
    uSandNormalRough: { value: textures.sandRippleNormalRough },
    // Oblique ~30-deg raking sunlight from upper-right-ahead: lights foreground left cliff overhangs
    // and backlights/side-lights the opposite canyon rim to cast jagged shadows onto talus cones
    uSunDir: { value: new THREE.Vector3(0.52, 0.50, -0.69).normalize() },
    // Crisp clear desert sky-blue atmospheric haze (matching reference photos)
    uHazeCoolColor: { value: new THREE.Color(0x8ea9c2) },
    // Sunlit pale desert horizon mist
    uHazeWarmColor: { value: new THREE.Color(0xd2dde4) },
    uHazeDensity: { value: 0.00034 },
    uTime: { value: 0 },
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
  // Crisp near-field trail, pale blue desert atmospheric scatter over distance
  float heightFalloff = exp(-max(vCanyonWorldPos.y - 10.0, 0.0) * 0.0009);
  float opticalDepth = dist * uHazeDensity * (0.65 + 0.50 * heightFalloff);
  float distMask = smoothstep(70.0, 320.0, dist);
  float hazeFactor = (1.0 - exp(-opticalDepth)) * (0.18 + 0.82 * distMask);
  hazeFactor = clamp(hazeFactor, 0.0, 0.86);

  float sunAlign = max(dot(rayDir, normalize(uSunDir)), 0.0);
  float mieGlow = pow(sunAlign, 6.0) * 0.85;
  vec3 hazeColor = mix(uHazeCoolColor, uHazeWarmColor, clamp(mieGlow, 0.0, 1.0));

  outgoingLight = mix(outgoingLight, hazeColor, hazeFactor);
}
`;

/**
 * Injects world-space position + daylight desert aerial perspective into MeshStandardMaterial
 * (used on boulders, grass tufts, agave rosettes, timber, and props).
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
        ${CANYON_AERIAL_HAZE_PARS}`
      )
      .replace(
        '#include <opaque_fragment>',
        `${CANYON_AERIAL_HAZE_FRAG}
        #include <opaque_fragment>`
      );
  };
}

const GLSL_TRIPLANAR_LIB = /* glsl */ `
float canyonHash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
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

// Whiteout tangent-normal blend
vec3 blendWhiteout(vec3 n1, vec3 n2) {
  return normalize(vec3(n1.xy + n2.xy, n1.z * n2.z));
}

// Samples a normal map across all 3 world planes and returns world-space tangent perturbation + AO
vec4 sampleTriplanarNormalAO(
  sampler2D tex,
  vec3 wPos,
  vec3 triW,
  float scale,
  out vec3 outWorldOffset
) {
  vec4 sx = texture2D(tex, wPos.zy * scale);
  vec4 sy = texture2D(tex, wPos.xz * scale);
  vec4 sz = texture2D(tex, wPos.xy * scale);

  vec2 nx = sx.xy * 2.0 - 1.0;
  vec2 ny = sy.xy * 2.0 - 1.0;
  vec2 nz = sz.xy * 2.0 - 1.0;

  // Project tangent XY slopes onto each orthogonal world plane (zero bias on diagonal slopes)
  vec3 offX = vec3(0.0, nx.y, nx.x);
  vec3 offY = vec3(ny.x, 0.0, ny.y);
  vec3 offZ = vec3(nz.x, nz.y, 0.0);

  outWorldOffset = offX * triW.x + offY * triW.y + offZ * triW.z;
  float ao = sx.a * triW.x + sy.a * triW.y + sz.a * triW.z;
  return vec4(outWorldOffset, ao);
}

vec4 sampleTriplanarColor(sampler2D tex, vec3 wPos, vec3 triW, float scale) {
  vec4 sx = texture2D(tex, wPos.zy * scale);
  vec4 sy = texture2D(tex, wPos.xz * scale);
  vec4 sz = texture2D(tex, wPos.xy * scale);
  return sx * triW.x + sy * triW.y + sz * triW.z;
}
`;

export interface CanyonRockMaterialOptions {
  hasTrailInfo?: boolean;
  keySuffix?: string;
}

/**
 * Photorealistic Grand Canyon Sandstone & Wind-Rippled Desert Sand Shader:
 * - World-space dual-scale triplanar normal mapping (macro fracture slabs + crisp sandstone grain)
 * - Geometric face-normal chiseling on close-up rock so 3D overhangs look sharp & craggy
 * - Talus scree apron blending that buries lower horizontal strata beneath weathered colluvium
 * - Ledge-anchored 3-octave FBM desert varnish & dipping/pinching geological formations
 * - Baked kilometer-scale macro sun shadows & alcove occlusion + clear desert sky-blue aerial haze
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
    envMapIntensity: 0.55,
  });

  mat.customProgramCacheKey = () => `canyon-photoreal-${suffix}`;

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uStrataLUT = uniforms.uStrataLUT;
    shader.uniforms.uRockNormalAO = uniforms.uRockNormalAO;
    shader.uniforms.uRockAlbedoRough = uniforms.uRockAlbedoRough;
    shader.uniforms.uSandNormalRough = uniforms.uSandNormalRough;
    shader.uniforms.uSunDir = uniforms.uSunDir;
    shader.uniforms.uHazeCoolColor = uniforms.uHazeCoolColor;
    shader.uniforms.uHazeWarmColor = uniforms.uHazeWarmColor;
    shader.uniforms.uHazeDensity = uniforms.uHazeDensity;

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
        uniform sampler2D uRockNormalAO;
        uniform sampler2D uRockAlbedoRough;
        uniform sampler2D uSandNormalRough;
        varying vec3 vCanyonWorldNormal;
        varying vec2 vTrailInfo;
        varying vec3 vGeoMeta;
        ${CANYON_AERIAL_HAZE_PARS}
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
        float cliffVertical = 1.0 - smoothstep(0.18, 0.68, abs(wNorm.y));

        // Dipping & pinching geological strata + macro variation
        float macroNoise = canyonNoise2(wPos.xz * 0.011);
        float midNoise = canyonNoise2(wPos.xz * 0.048);
        float dip = (canyonNoise2(wPos.xz * 0.0024) - 0.5) * 58.0;
        float pinch = 1.0 + (canyonNoise2(wPos.xz * 0.0068 + vec2(13.7, 5.2)) - 0.5) * 0.30;
        float localWarp = (midNoise - 0.5) * 8.5 + (macroNoise - 0.5) * 20.0;
        float strataCoord = clamp(((wPos.y + dip + localWarp) * pinch) / 585.0, 0.0, 1.0);
        vec4 strataSample = texture2D(uStrataLUT, vec2(strataCoord, 0.5));

        float talusMask = clamp(vGeoMeta.x, 0.0, 1.0);

        // Wind-rippled ochre desert sand coverage:
        // 1) rideable trail bed, 2) wide riverbank wash, 3) gentle sand skirt at trail cliff toe
        float onTrail = clamp(vTrailInfo.y, 0.0, 1.0);
        float flatSlope = smoothstep(0.68, 0.91, slopeUp);
        float riverBarWash = smoothstep(26.0, 14.5, wPos.y) * smoothstep(0.42, 0.76, slopeUp);
        float sandSkirt = onTrail * smoothstep(0.05, 0.45, onTrail) * smoothstep(0.42, 0.78, slopeUp);
        float trailPresence = smoothstep(0.05, 0.55, onTrail);
        float sandCoverage = clamp(max(trailPresence * flatSlope, max(sandSkirt, riverBarWash)), 0.0, 1.0);
        float rockMask = 1.0 - sandCoverage;

        // Dual-scale triplanar rock detail + ultra-macro far-wall anti-tiling blend (>85m)
        vec4 rockDetailMacro = vec4(0.5, 0.5, 0.5, 0.8);
        vec4 rockDetailMicro = vec4(0.5, 0.5, 0.5, 0.8);
        vec3 macroOffW = vec3(0.0);
        vec3 microOffW = vec3(0.0);
        float macroAO = 1.0;
        float microAO = 1.0;

        if (rockMask > 0.02) {
          rockDetailMacro = sampleTriplanarColor(uRockAlbedoRough, wPos, triW, 0.045);
          macroAO = sampleTriplanarNormalAO(uRockNormalAO, wPos, triW, 0.045, macroOffW).a;

          if (camDist > 85.0) {
            float farBlend = smoothstep(85.0, 260.0, camDist) * 0.60;
            vec4 ultraMacro = sampleTriplanarColor(uRockAlbedoRough, wPos, triW, 0.0082);
            rockDetailMacro = mix(rockDetailMacro, ultraMacro, farBlend);
            vec3 ultraOff;
            float ultraAO = sampleTriplanarNormalAO(uRockNormalAO, wPos, triW, 0.0082, ultraOff).a;
            macroOffW = mix(macroOffW, ultraOff * 0.75, farBlend * 0.5);
            macroAO = mix(macroAO, ultraAO, farBlend * 0.5);
          }

          if (camDist < 72.0) {
            float microFade = 1.0 - smoothstep(42.0, 72.0, camDist);
            rockDetailMicro = mix(vec4(0.5, 0.5, 0.5, 0.8), sampleTriplanarColor(uRockAlbedoRough, wPos, triW, 0.30), microFade);
            vec3 rawMicroOff;
            float rawMicroAO = sampleTriplanarNormalAO(uRockNormalAO, wPos, triW, 0.30, rawMicroOff).a;
            microOffW = rawMicroOff * microFade;
            microAO = mix(1.0, rawMicroAO, microFade);
          }
        }

        // Rich cavity occlusion for crevices & overhangs + deeper sun-baked terracotta-umber rock contrast
        float rockCavityAO = clamp(mix(0.28, 1.0, macroAO) * mix(0.62, 1.0, microAO), 0.18, 1.0);
        rockCavityAO = mix(rockCavityAO, mix(0.58, 1.0, macroAO), talusMask * 0.7);
        vec3 bedrockAlbedo = strataSample.rgb * mix(vec3(0.46), vec3(1.04), rockDetailMacro.rgb) * mix(vec3(0.84), vec3(1.10), rockDetailMicro.rgb);

        // Talus scree apron colluvium buries lower horizontal strata completely (image.png)
        vec3 screeTone = mix(
          vec3(0.22, 0.092, 0.032),
          vec3(0.39, 0.165, 0.056),
          clamp(canyonFbm2(wPos.xz * 0.032) * 0.75 + rockDetailMacro.r * 0.35, 0.0, 1.0)
        );
        vec3 screeRubble = screeTone * mix(vec3(0.74), vec3(1.18), rockDetailMacro.rgb);
        vec3 rockAlbedo = mix(bedrockAlbedo, screeRubble, talusMask);

        // Subtle warm buff sandstone dust on flat rock ledges & outcrops (never chalky grey snow-caps!)
        float ledgeDust = flatSlope * (1.0 - trailPresence) * (0.45 + 0.55 * midNoise);
        rockAlbedo = mix(rockAlbedo, vec3(0.46, 0.21, 0.082), ledgeDust * 0.36);

        // Ledge-anchored multi-octave desert varnish strictly on upper sheer non-talus bedrock cliffs
        float warpV = canyonNoise2(wPos.xz * 0.025 + wPos.y * 0.01);
        float streakFbm = canyonFbm2(vec2((wPos.x + wPos.z) * 0.045 + warpV * 2.4, wPos.y * 0.008));
        float ledgeAnchor = pow(fract(strataCoord * 4.5 + warpV * 0.2), 0.7);
        float varnishMask =
          cliffVertical *
          (1.0 - talusMask) *
          smoothstep(0.32, 0.72, strataCoord) *
          smoothstep(0.56, 0.82, streakFbm) *
          mix(0.45, 1.0, ledgeAnchor);
        rockAlbedo = mix(rockAlbedo, vec3(0.13, 0.06, 0.035), varnishMask * 0.48);

        // Sample wind-rippled sand texture only where sand is visible (TRUE LINEAR RGB golden-ochre sand)
        vec3 sandRippleN = vec3(0.0, 0.0, 1.0);
        float sandSampleRough = 0.90;
        vec3 sandAlbedo = vec3(0.56, 0.24, 0.072);
        if (sandCoverage > 0.02) {
          vec4 sandSampleA = texture2D(uSandNormalRough, wPos.xz * 0.38);
          sandSampleRough = sandSampleA.a;
          if (camDist < 65.0) {
            vec4 sandSampleB = texture2D(uSandNormalRough, wPos.xz * 1.15 + vec2(0.37, 0.71));
            sandRippleN = blendWhiteout(sandSampleA.xyz * 2.0 - 1.0, sandSampleB.xyz * 2.0 - 1.0);
          } else {
            sandRippleN = sandSampleA.xyz * 2.0 - 1.0;
          }
          float rippleCrest = clamp(0.5 + sandRippleN.x * 0.55 + sandRippleN.y * 0.35, 0.0, 1.0);
          vec3 sandLit = vec3(0.65, 0.29, 0.092);
          vec3 sandShade = vec3(0.43, 0.17, 0.046);
          sandAlbedo = mix(sandShade, sandLit, rippleCrest) * mix(0.92, 1.08, midNoise);

          if (onTrail > 0.05) {
            float lat = abs(vTrailInfo.x);
            float rutA = exp(-pow((lat - 0.18) * 8.5, 2.0));
            float rutB = exp(-pow((lat - 0.36) * 9.5, 2.0));
            float trackMask = clamp((rutA * 0.65 + rutB * 0.35) * onTrail, 0.0, 1.0);
            sandAlbedo = mix(sandAlbedo, vec3(0.30, 0.11, 0.028), trackMask * 0.38);
          }
        }

        // Blend rock -> sand organically
        vec3 finalAlbedo = mix(sandAlbedo, rockAlbedo, rockMask);
        float finalAO = mix(1.0, rockCavityAO, rockMask);
        diffuseColor.rgb *= finalAlbedo;
        `
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        float rockRough = clamp(strataSample.a * 0.45 + rockDetailMicro.a * 0.55, 0.48, 0.96);
        rockRough = mix(rockRough, 0.92, talusMask * 0.8);
        float sandRough = mix(0.86, 0.96, sandSampleRough);
        roughnessFactor = mix(sandRough, rockRough, rockMask);
        `
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        {
          // Chisel steep close-up rocks (<36m) toward actual triangle facet normal; skip >36m to eliminate distant column seams!
          vec3 rockBaseW = wNorm;
          float chiselMask = 0.36 * rockMask * (1.0 - smoothstep(14.0, 36.0, camDist));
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

          // Combine macro + micro triplanar rock world tangent offsets onto chiseled base normal
          vec3 rockPerturbedW = normalize(
            rockBaseW + macroOffW * 1.05 + microOffW * 0.65
          );

          // World-space sand ripple normal (swizzle tangent XY -> world XZ)
          vec3 sandWorldN = normalize(vec3(sandRippleN.x * 0.55, max(0.45, sandRippleN.z), sandRippleN.y * 0.55));
          vec3 finalWorldNormal = normalize(mix(sandWorldN, rockPerturbedW, rockMask));

          // Transform perturbed world normal into view space (Three.js fragment lighting space)
          normal = normalize((viewMatrix * vec4(finalWorldNormal, 0.0)).xyz);
        }
        `
      )
      .replace(
        '#include <aomap_fragment>',
        `#include <aomap_fragment>
        // Baked kilometer-scale headland/rim sun shadows & alcove occlusion + close-up crevice AO
        float macroShadowWeight = smoothstep(34.0, 88.0, camDist);
        float macroSunVis = 1.0 - clamp(vGeoMeta.y, 0.0, 0.86) * macroShadowWeight;
        float macroAlcoveAO = 1.0 - clamp(vGeoMeta.z, 0.0, 0.55);

        reflectedLight.directDiffuse *= mix(0.55, 1.0, finalAO) * macroSunVis;
        reflectedLight.directSpecular *= macroSunVis;
        reflectedLight.indirectDiffuse *= finalAO * macroAlcoveAO;
        float downFacing = clamp(0.5 - 0.5 * wNorm.y, 0.0, 1.0);
        reflectedLight.indirectDiffuse += vec3(0.76, 0.45, 0.25) * downFacing * 0.20 * finalAO * macroAlcoveAO;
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
