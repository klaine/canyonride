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
}
`;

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
    // Suppress the direct HDR sun disc inside IBL so scene.environment provides natural sky + canyon bounce
    // without double-stacking an HDR sun hotspot on top of the DirectionalLight specular!
    const prevSunDisc = skyUniforms.uSunDiscScale.value;
    skyUniforms.uSunDiscScale.value = 0.0;
    const skyBakeScene = new THREE.Scene();
    const bakeSky = new THREE.Mesh(new THREE.SphereGeometry(100, 32, 20), skyMat);
    skyBakeScene.add(bakeSky);
    const nextRT = pmrem.fromScene(skyBakeScene, 0.025);
    skyUniforms.uSunDiscScale.value = prevSunDisc;
    if (envRT) envRT.dispose();
    envRT = nextRT;
    targetScene.environment = envRT.texture;
    bakeSky.geometry.dispose();
    pmrem.dispose();
  };
  bakePMREM(renderer, scene);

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
  const farShadowCam = new THREE.OrthographicCamera(
    -farCascadeHalf,
    farCascadeHalf,
    farCascadeHalf,
    -farCascadeHalf,
    60,
    2700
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
  coronaPoints.userData.skipGtao = true;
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
      bakePMREM(targetRenderer, targetScene);
    },
    setLanternPositions(positions: readonly THREE.Vector3[], theme: CanyonTheme) {
      registeredLanterns = positions.map((p) => p.clone());
      const isWarmNightfall =
        theme.timeOfDayId === 'dawn' ||
        theme.timeOfDayId === 'sunset' ||
        theme.rainIntensity > 0.15;
      const isGolden = theme.timeOfDayId === 'golden';
      lanternBaseIntensity = isWarmNightfall ? 7.8 : isGolden ? 2.4 : 0.0;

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
        coronaMat.uniforms.uCoronaOpacity.value = isWarmNightfall ? 0.52 : 0.22;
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

      farSunOffset.copy(lightZ).multiplyScalar(1550);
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

      // Render ONLY elevated structures (bridges, arches, kickers, camps) into the 2nd cascade;
      // terrain-on-terrain macro shadows >46m are already handled acne-free by the 16-ray baked DEM!
      hiddenTopChildren.length = 0;
      for (let i = 0; i < targetScene.children.length; i++) {
        const ch = targetScene.children[i];
        if (ch !== macroOnlyGroup && ch.visible && !(ch as THREE.Light).isLight) {
          ch.visible = false;
          hiddenTopChildren.push(ch);
        }
      }
      for (let i = 0; i < macroOnlyGroup.children.length; i++) {
        const mch = macroOnlyGroup.children[i];
        if (mch.visible && mch.userData?.skipFarCascade === true) {
          mch.visible = false;
          hiddenTopChildren.push(mch);
        }
      }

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
