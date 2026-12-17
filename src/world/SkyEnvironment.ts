import * as THREE from 'three';
import type { CanyonTheme } from './CanyonTheme';
import type { CanyonShaderUniforms } from '../shaders/CanyonRockMaterial';
import { IS_MOBILE_LITE } from '../core/DeviceProfile';

export interface SkyEnvironmentRig {
  skyMesh: THREE.Mesh;
  sunLight: THREE.DirectionalLight;
  hemiLight: THREE.HemisphereLight;
  sunDirection: THREE.Vector3;
  baseSunIntensity: number;
  applyTheme: (theme: CanyonTheme, renderer: THREE.WebGLRenderer, scene: THREE.Scene) => void;
  setLanternPositions: (positions: readonly THREE.Vector3[], theme: CanyonTheme) => void;
  renderFarCascade: (
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    macroOnlyGroup: THREE.Object3D,
    playerPos: THREE.Vector3,
    forwardDir: THREE.Vector3,
    uniforms: CanyonShaderUniforms,
    force?: boolean
  ) => void;
  update: (playerPos: THREE.Vector3, forwardDir: THREE.Vector3, time: number) => void;
  dispose: () => void;
}

const SHADOW_BIAS_MATRIX = new THREE.Matrix4().set(
  0.5, 0.0, 0.0, 0.5,
  0.0, 0.5, 0.0, 0.5,
  0.0, 0.0, 0.5, 0.5,
  0.0, 0.0, 0.0, 1.0
);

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

  gl_FragColor = vec4(skyCol, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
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

float cloudDensity(vec3 p, bool fine) {
  float h = (p.y - CLOUD_BASE) / (CLOUD_TOP - CLOUD_BASE);
  if (h <= 0.0 || h >= 1.0) return 0.0;
  vec3 q = p * 0.00078 + vec3(3.1, 0.0, 7.7);
  float shape = noise3(q) * 0.56 + noise3(q * 2.3 + 4.1) * 0.29 + noise3(q * 5.1 + 9.2) * 0.15;
  // Flat bases, domed tops that get sparser with height
  float profile = smoothstep(0.0, 0.07, h) * (1.0 - smoothstep(0.25, 1.0, h) * 0.85);
  float threshold = mix(0.70, 0.33, clamp(uCloudCoverage, 0.0, 1.0));
  // The trail is in full sun, so leave a break in fair-weather clouds around the sun itself
  float nearSun = smoothstep(0.93, 0.995, dot(normalize(p), normalize(uSunDir)));
  threshold += nearSun * 0.16 * (1.0 - smoothstep(0.7, 0.95, uCloudCoverage));
  float d = smoothstep(threshold, threshold + 0.16, shape * mix(0.72, 1.08, profile));
  d *= smoothstep(0.0, 0.07, h);
  if (fine && d > 0.0) {
    float detail = noise3(p * 0.0062) * 0.6 + noise3(p * 0.0151 + 2.7) * 0.4;
    d = clamp(d - detail * 0.42 * (1.0 - d), 0.0, 1.0);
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

/** Shows the baked sky, with the sun disc & glare added live so they stay sharp and hide behind clouds. */
const SKY_CUBE_FRAG = /* glsl */ `
uniform samplerCube uSkyCube;
uniform vec3 uSunDir;
uniform vec3 uSunGlowColor;
uniform float uSunDiscScale;
varying vec3 vWorldDir;
void main() {
  vec3 dir = normalize(vWorldDir);
  vec4 sky = textureCube(uSkyCube, dir);
  float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
  float glow = (pow(sunDot, 9.0) * 0.26 + pow(sunDot, 64.0) * 0.76) * (0.20 + 0.80 * uSunDiscScale);
  float disc = smoothstep(0.9982, 0.9994, sunDot) * 4.4 * uSunDiscScale;
  gl_FragColor = vec4(sky.rgb + uSunGlowColor * (glow * mix(0.45, 1.0, sky.a) + disc * sky.a * sky.a), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/** Pixels per cube face. Faces are drawn one at a time, so no single draw is long enough to stall a slow GPU. */
const SKY_CUBE_SIZE = 1024;

export function createSkyEnvironment(
  scene: THREE.Scene,
  renderer: THREE.WebGLRenderer,
  sunDirection: THREE.Vector3,
  isSoftwareRenderer: boolean
): SkyEnvironmentRig {
  const skyUniforms = {
    uSunDir: { value: sunDirection.clone().normalize() },
    uTime: { value: 0 },
    uSkyZenith: { value: new THREE.Color(0.14, 0.32, 0.58) },
    uSkyMid: { value: new THREE.Color(0.39, 0.59, 0.80) },
    uSkyHorizCool: { value: new THREE.Color(0.76, 0.82, 0.88) },
    uSkyHorizWarm: { value: new THREE.Color(0.95, 0.81, 0.65) },
    uSunGlowColor: { value: new THREE.Color(1.0, 0.89, 0.72) },
    uGroundBounce: { value: new THREE.Color(0.55, 0.35, 0.21) },
    uCloudCoverage: { value: 0.56 },
    uCloudTint: { value: new THREE.Color(1.0, 0.98, 0.95) },
    uSunDiscScale: { value: 1.0 },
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
  let bakedSkyKey = '';
  const bakeSkyCube = (targetRenderer: THREE.WebGLRenderer): void => {
    if (!skyCube) return;
    const { uTime: _time, uSunDiscScale: _disc, ...look } = skyUniforms;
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

  const skyMesh = new THREE.Mesh(skyGeo, bakesSky ? cubeSkyMat : skyMat);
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
  const shadowSize = isSoftwareRenderer ? 512 : IS_MOBILE_LITE ? 1024 : 2048;
  sunLight.shadow.mapSize.set(shadowSize, shadowSize);
  sunLight.shadow.camera.near = 60;
  sunLight.shadow.camera.far = 2600;
  const sCam = 48;
  sunLight.shadow.camera.left = -sCam;
  sunLight.shadow.camera.right = sCam;
  sunLight.shadow.camera.top = sCam;
  sunLight.shadow.camera.bottom = -sCam;
  sunLight.shadow.bias = isSoftwareRenderer ? -0.00045 : IS_MOBILE_LITE ? -0.00028 : -0.00018;
  sunLight.shadow.normalBias = isSoftwareRenderer ? 0.24 : IS_MOBILE_LITE ? 0.11 : 0.075;
  scene.add(sunLight);
  scene.add(sunLight.target);

  const hemiLight = new THREE.HemisphereLight(0x7caae6, 0xb0663b, 0.36);
  scene.add(hemiLight);

  // --- 2ND-CASCADE MID/FAR (+-225m) REAL-TIME SHADOW MAP (bridges, arches & cliff slabs 42..225m) ---
  // Skipped on mobile (terrain already has baked DEM shadows and entities sample uMacroLightTex!)
  const farCascadeHalf = 225;
  const farCascadeRes = 1024;
  let farShadowTarget: THREE.WebGLRenderTarget | null = null;
  // Tight depth range (50..900m = 850m) since far cascade only renders elevated structures near the trail (3x less peter-panning!)
  const farShadowCam = new THREE.OrthographicCamera(
    -farCascadeHalf,
    farCascadeHalf,
    farCascadeHalf,
    -farCascadeHalf,
    50,
    900
  );
  const farDepthMat = new THREE.MeshBasicMaterial({ colorWrite: false });
  const farFocus = new THREE.Vector3();
  const farSunOffset = new THREE.Vector3();
  const farProjView = new THREE.Matrix4();
  const hiddenTopChildren: THREE.Object3D[] = [];
  let farCascadeFrame = 0;

  if (!isSoftwareRenderer && !IS_MOBILE_LITE) {
    const depthTex = new THREE.DepthTexture(farCascadeRes, farCascadeRes);
    depthTex.type = THREE.UnsignedIntType;
    depthTex.minFilter = THREE.NearestFilter;
    depthTex.magFilter = THREE.NearestFilter;
    farShadowTarget = new THREE.WebGLRenderTarget(farCascadeRes, farCascadeRes, {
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

  const updateLightBasis = (dir: THREE.Vector3) => {
    lightZ.copy(dir).normalize();
    // 1450m sunward offset ensures the near shadow camera stays above all 535m canyon rims even at y=10m river floor
    sunOffset.copy(lightZ).multiplyScalar(1450);
    if (Math.abs(lightZ.y) > 0.98) {
      lightX.set(1, 0, 0);
    } else {
      lightX.crossVectors(upRef, lightZ).normalize();
    }
    lightY.crossVectors(lightZ, lightX).normalize();
  };
  updateLightBasis(sunDirection);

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

      updateLightBasis(rig.sunDirection);
      bakeSkyCube(targetRenderer);
      bakePMREM(targetRenderer, targetScene);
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
      force = false
    ) {
      if (!farShadowTarget || !farShadowTarget.depthTexture || isSoftwareRenderer) {
        if (uniforms.uHasFarShadow) uniforms.uHasFarShadow.value = 0;
        return;
      }
      farCascadeFrame = (farCascadeFrame + 1) & 3;
      if (!force && farCascadeFrame !== 1) return;

      // Center +-225m cascade on playerPos (NO forwardDir swing on switchbacks!) and snap all 3 light-space axes
      farFocus.copy(playerPos);
      const farTexel = (2 * farCascadeHalf) / farCascadeRes;
      const fx = farFocus.dot(lightX);
      const fy = farFocus.dot(lightY);
      const fz = farFocus.dot(lightZ);
      farFocus
        .addScaledVector(lightX, Math.round(fx / farTexel) * farTexel - fx)
        .addScaledVector(lightY, Math.round(fy / farTexel) * farTexel - fy)
        .addScaledVector(lightZ, Math.round(fz / farTexel) * farTexel - fz);

      farSunOffset.copy(lightZ).multiplyScalar(450);
      farShadowCam.up.copy(lightY);
      farShadowCam.position.copy(farFocus).add(farSunOffset);
      farShadowCam.lookAt(farFocus);
      farShadowCam.updateMatrixWorld(true);

      farProjView.multiplyMatrices(farShadowCam.projectionMatrix, farShadowCam.matrixWorldInverse);
      if (uniforms.uFarShadowMatrix) {
        uniforms.uFarShadowMatrix.value.multiplyMatrices(SHADOW_BIAS_MATRIX, farProjView);
      }
      if (uniforms.uFarShadowMap) {
        uniforms.uFarShadowMap.value = farShadowTarget.depthTexture;
      }
      if (uniforms.uHasFarShadow) {
        uniforms.uHasFarShadow.value = 1;
      }

      // Render ONLY opaque elevated structures (bridges, arches, kickers, camps) into the 2nd cascade;
      // traverse descendants so nested transparent FX (waterfalls, mist, cave light shafts, campfires) never cast solid shadows!
      hiddenTopChildren.length = 0;
      for (let i = 0; i < targetScene.children.length; i++) {
        const ch = targetScene.children[i];
        if (ch !== macroOnlyGroup && ch.visible && !(ch as THREE.Light).isLight) {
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

      const prevTarget = targetRenderer.getRenderTarget();
      const prevOverride = targetScene.overrideMaterial;
      const prevShadowAuto = targetRenderer.shadowMap.autoUpdate;
      targetRenderer.shadowMap.autoUpdate = false;
      targetScene.overrideMaterial = farDepthMat;
      targetRenderer.setRenderTarget(farShadowTarget);
      targetRenderer.clear(false, true, false);
      targetRenderer.render(targetScene, farShadowCam);

      targetScene.overrideMaterial = prevOverride;
      targetRenderer.setRenderTarget(prevTarget);
      targetRenderer.shadowMap.autoUpdate = prevShadowAuto;
      for (let i = 0; i < hiddenTopChildren.length; i++) {
        hiddenTopChildren[i].visible = true;
      }
    },
    update(playerPos: THREE.Vector3, forwardDir: THREE.Vector3, time: number) {
      skyUniforms.uTime.value = time;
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
