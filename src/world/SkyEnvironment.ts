import * as THREE from 'three';
import type { CanyonTheme } from './CanyonTheme';

export interface SkyEnvironmentRig {
  skyMesh: THREE.Mesh;
  sunLight: THREE.DirectionalLight;
  hemiLight: THREE.HemisphereLight;
  sunDirection: THREE.Vector3;
  baseSunIntensity: number;
  applyTheme: (theme: CanyonTheme, renderer: THREE.WebGLRenderer, scene: THREE.Scene) => void;
  update: (playerPos: THREE.Vector3, forwardDir: THREE.Vector3, time: number) => void;
  dispose: () => void;
}

const SKY_VERT = /* glsl */ `
varying vec3 vWorldDir;
void main() {
  vWorldDir = position;
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPosition;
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
}
`;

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
    depthWrite: false,
    fog: false,
  });

  const skyMesh = new THREE.Mesh(skyGeo, skyMat);
  skyMesh.frustumCulled = false;
  skyMesh.renderOrder = -10;
  scene.add(skyMesh);

  let envRT: THREE.WebGLRenderTarget | null = null;
  const bakePMREM = (targetRenderer: THREE.WebGLRenderer, targetScene: THREE.Scene) => {
    const pmrem = new THREE.PMREMGenerator(targetRenderer);
    pmrem.compileEquirectangularShader();
    const skyBakeScene = new THREE.Scene();
    const bakeSky = new THREE.Mesh(new THREE.SphereGeometry(100, 32, 20), skyMat);
    skyBakeScene.add(bakeSky);
    const nextRT = pmrem.fromScene(skyBakeScene, 0.025);
    if (envRT) envRT.dispose();
    envRT = nextRT;
    targetScene.environment = envRT.texture;
    bakeSky.geometry.dispose();
    pmrem.dispose();
  };
  bakePMREM(renderer, scene);

  const sunLight = new THREE.DirectionalLight(0xffe7c6, 4.1);
  sunLight.castShadow = true;
  const shadowSize = isSoftwareRenderer ? 512 : 2048;
  sunLight.shadow.mapSize.set(shadowSize, shadowSize);
  sunLight.shadow.camera.near = 25;
  sunLight.shadow.camera.far = 310;
  const sCam = 48;
  sunLight.shadow.camera.left = -sCam;
  sunLight.shadow.camera.right = sCam;
  sunLight.shadow.camera.top = sCam;
  sunLight.shadow.camera.bottom = -sCam;
  sunLight.shadow.bias = isSoftwareRenderer ? -0.0024 : -0.0010;
  sunLight.shadow.normalBias = isSoftwareRenderer ? 0.24 : 0.075;
  scene.add(sunLight);
  scene.add(sunLight.target);

  const hemiLight = new THREE.HemisphereLight(0x7caae6, 0xb0663b, 0.36);
  scene.add(hemiLight);

  const sunOffset = new THREE.Vector3();
  const shadowFocus = new THREE.Vector3();
  const lightZ = new THREE.Vector3();
  const lightX = new THREE.Vector3();
  const lightY = new THREE.Vector3();
  const upRef = new THREE.Vector3(0, 1, 0);

  const updateLightBasis = (dir: THREE.Vector3) => {
    lightZ.copy(dir).normalize();
    sunOffset.copy(lightZ).multiplyScalar(175);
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
      bakePMREM(targetRenderer, targetScene);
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
    },
    dispose() {
      skyGeo.dispose();
      skyMat.dispose();
      if (envRT) envRT.dispose();
    },
  };

  return rig;
}
