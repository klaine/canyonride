import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/examples/jsm/postprocessing/Pass.js';
import type { CanyonShaderUniforms } from './CanyonRockMaterial';
import { CLOUD_SHADOW_GLSL } from '../world/CloudShadows';

const VOL_RES_SCALE = 0.5;

const VOL_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const VOL_MARCH_FRAG = /* glsl */ `
uniform highp sampler2D tDepth;
uniform sampler2D uFarShadowMap;
uniform mat4 uFarShadowMatrix;
uniform mat4 uFar2ShadowMatrix;
uniform float uHasFarShadow;
uniform sampler2D uMacroLightTex;
uniform vec4 uMacroLightBounds;
uniform mat4 uInvViewProj;
uniform vec3 uCamPos;
uniform float uCamNear;
uniform float uCamFar;
uniform vec3 uSunDir;
uniform vec3 uSunShaftColor;
uniform vec3 uHazeCoolColor;
uniform vec3 uHazeWarmColor;
uniform float uHazeDensity;
uniform float uSunShaftScale;
uniform float uDustIntensity;
uniform float uTime;
uniform float uFrameSeed;
varying vec2 vUv;

${CLOUD_SHADOW_GLSL}

float linearizeDepth(float d) {
  return (uCamNear * uCamFar) / max(1e-4, uCamFar - d * (uCamFar - uCamNear));
}

vec3 reconstructWorldPos(vec2 uv, float depthVal) {
  vec4 ndc = vec4(uv * 2.0 - 1.0, depthVal * 2.0 - 1.0, 1.0);
  vec4 worldH = uInvViewProj * ndc;
  return worldH.xyz / max(abs(worldH.w), 1e-5) * sign(worldH.w);
}

float temporalBlueNoise(vec2 pixelCoord, float frameIdx) {
  float spatial = fract(52.9829189 * fract(dot(pixelCoord, vec2(0.06711056, 0.00583715))));
  return fract(spatial + frameIdx * 0.61803398875);
}

float vHash3(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}

float vNoise3(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(
      mix(vHash3(i), vHash3(i + vec3(1.0, 0.0, 0.0)), f.x),
      mix(vHash3(i + vec3(0.0, 1.0, 0.0)), vHash3(i + vec3(1.0, 1.0, 0.0)), f.x),
      f.y
    ),
    mix(
      mix(vHash3(i + vec3(0.0, 0.0, 1.0)), vHash3(i + vec3(1.0, 0.0, 1.0)), f.x),
      mix(vHash3(i + vec3(0.0, 1.0, 1.0)), vHash3(i + vec3(1.0, 1.0, 1.0)), f.x),
      f.y
    ),
    f.z
  );
}

float sampleCascadeLit(vec3 worldPos, float camDist) {
  float vis = 1.0;

  // 1. Real-time Mid (+-165m) / Far (+-520m) 2-cascade depth atlas
  if (uHasFarShadow > 0.5) {
    if (camDist < 155.0) {
      vec4 sc = uFarShadowMatrix * vec4(worldPos, 1.0);
      if (sc.x > 0.006 && sc.x < 0.494 && sc.y > 0.006 && sc.y < 0.994 && sc.z > 0.002 && sc.z < 0.998) {
        vis = (sc.z - 0.0012 <= texture2D(uFarShadowMap, sc.xy).r) ? 1.0 : 0.0;
      }
    } else if (camDist < 510.0) {
      vec4 sc2 = uFar2ShadowMatrix * vec4(worldPos, 1.0);
      if (sc2.x > 0.506 && sc2.x < 0.994 && sc2.y > 0.006 && sc2.y < 0.994 && sc2.z > 0.002 && sc2.z < 0.998) {
        vis = (sc2.z - 0.0018 <= texture2D(uFarShadowMap, sc2.xy).r) ? 1.0 : 0.0;
      }
    }
  }

  // 2. Canyon-wide DEM ceiling probe (catches tall canyon rims > 500m away!)
  vec2 mUv = (worldPos.xz - uMacroLightBounds.xy) * uMacroLightBounds.zw;
  if (mUv.x > 0.002 && mUv.x < 0.998 && mUv.y > 0.002 && mUv.y < 0.998) {
    vec4 mp = texture2D(uMacroLightTex, mUv);
    if (mp.a > 0.5) {
      float shadowDef = clamp((mp.r - worldPos.y - 1.5) * mp.g, 0.0, 1.0);
      vis = min(vis, 1.0 - shadowDef);
    }
  }

  // 3. Animated cumulus cloud shadow column in 3D space
  vis *= canyonCloudSunRaw(worldPos);
  return vis;
}

float henyeyGreenstein(float cosTheta, float g) {
  float g2 = g * g;
  return (1.0 - g2) / (12.56637 * pow(max(0.05, 1.0 + g2 - 2.0 * g * cosTheta), 1.5));
}

void main() {
  float rawDepth = texture2D(tDepth, vUv).r;
  float linZ = linearizeDepth(rawDepth);
  bool isSky = rawDepth >= 0.99999 || linZ >= uCamFar * 0.85;

  vec3 worldEnd = reconstructWorldPos(vUv, isSky ? 0.9995 : rawDepth);
  vec3 toFrag = worldEnd - uCamPos;
  float fragDist = isSky ? 500.0 : length(toFrag);
  vec3 rayDir = toFrag / max(length(toFrag), 1e-4);

  float marchNear = 10.0;
  float marchFar = min(fragDist, 480.0);
  if (marchFar <= marchNear + 1.0 || uSunShaftScale <= 0.005) {
    gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }

  vec3 sunDir = normalize(uSunDir);
  float cosTheta = dot(rayDir, sunDir);
  // Dual-lobe phase: crisp warm forward Mie shafts when facing sun + soft sideways scatter across gorge slots
  float forwardPhase = henyeyGreenstein(cosTheta, 0.68) * 2.25 + henyeyGreenstein(cosTheta, 0.25) * 0.72;
  float sideScatter = 0.22 + 0.28 * max(0.0, cosTheta);

  float jitter = temporalBlueNoise(gl_FragCoord.xy, uFrameSeed);
  const int STEPS = 12;
  float ratio = marchFar / marchNear;

  vec3 scatterAccum = vec3(0.0);
  float transmittance = 1.0;

  // Scale fog extinction gently with biome haze & Sirocco dust without washing out crisp foreground
  float densityScale = clamp(uHazeDensity * 1.45, 0.00055, 0.0032) * (0.72 + 0.38 * clamp(uDustIntensity, 0.4, 2.8));
  vec3 windDrift = vec3(uTime * 1.8, -uTime * 0.25, uTime * 0.9);

  for (int i = 0; i < STEPS; i++) {
    float f0 = (float(i) + jitter) / float(STEPS);
    float f1 = (float(i + 1) + jitter) / float(STEPS);
    float t0 = marchNear * pow(ratio, f0);
    float t1 = min(marchFar, marchNear * pow(ratio, f1));
    float dt = max(0.0, t1 - t0);
    float tMid = 0.5 * (t0 + t1);
    vec3 p = uCamPos + rayDir * tMid;

    // Height-stratified gorge mist + animated 3D drifting desert dust wisps
    float heightFalloff = 0.28 + 1.35 * exp(-max(0.0, p.y - 14.0) * 0.0062);
    float wisp = 0.72 + 0.56 * vNoise3(p * 0.0115 + windDrift * 0.025);
    float sigma = densityScale * heightFalloff * wisp;

    float lit = sampleCascadeLit(p, tMid);
    // Warm sunlit god-ray beam vs cool ambient canyon mist inside deep shadow
    vec3 inSun = mix(uHazeWarmColor, uSunShaftColor, 0.65) * (forwardPhase * 0.72 + sideScatter * 0.36);
    vec3 inShadow = uHazeCoolColor * 0.14;
    vec3 stepLight = mix(inShadow, inSun, lit);

    float stepExt = clamp(sigma * dt, 0.0, 0.35);
    // Only accumulate excess volumetric shafts (sky already receives distant haze via terrain aerial perspective)
    scatterAccum += stepLight * stepExt * transmittance;
    transmittance *= exp(-stepExt * 0.55);
  }

  // Keep sky gently affected so beams terminate naturally against sunlit horizon without washing out distant rims
  float skyAtten = isSky ? 0.24 : 1.0;
  vec3 outScatter = scatterAccum * uSunShaftScale * skyAtten * 0.38;
  gl_FragColor = vec4(clamp(outScatter, vec3(0.0), vec3(0.85)), clamp(transmittance, 0.58, 1.0));
}
`;

const VOL_BILATERAL_FRAG = /* glsl */ `
uniform sampler2D tVol;
uniform highp sampler2D tDepth;
uniform vec2 uTexelSize;
uniform vec2 uAxis;
uniform float uCamNear;
uniform float uCamFar;
varying vec2 vUv;

float linearizeDepth(float d) {
  return (uCamNear * uCamFar) / max(1e-4, uCamFar - d * (uCamFar - uCamNear));
}

void main() {
  float centerD = linearizeDepth(texture2D(tDepth, vUv).r);
  vec4 sum = texture2D(tVol, vUv) * 0.28;
  float wSum = 0.28;

  const float offsets[4] = float[4](-2.5, -1.25, 1.25, 2.5);
  const float weights[4] = float[4](0.12, 0.24, 0.24, 0.12);

  for (int i = 0; i < 4; i++) {
    vec2 uv = clamp(vUv + uAxis * (offsets[i] * uTexelSize), vec2(0.001), vec2(0.999));
    float d = linearizeDepth(texture2D(tDepth, uv).r);
    float relDiff = abs(d - centerD) / max(centerD, 2.0);
    float depthW = exp(-relDiff * 8.5);
    float w = weights[i] * depthW;
    sum += texture2D(tVol, uv) * w;
    wSum += w;
  }

  gl_FragColor = sum / max(wSum, 1e-4);
}
`;

/**
 * Half-resolution 3D shadow-coupled volumetric fog & god-rays pass with separable depth-aware bilateral blur.
 * Produces real world-space volumetric shafts from any camera angle (even looking sideways across the gorge).
 */
export class VolumetricFogPass extends Pass {
  readonly outputTarget: THREE.WebGLRenderTarget;
  private readonly tempTarget: THREE.WebGLRenderTarget;
  private readonly marchMat: THREE.ShaderMaterial;
  private readonly blurMat: THREE.ShaderMaterial;
  private readonly marchQuad: FullScreenQuad;
  private readonly blurQuad: FullScreenQuad;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly canyonUniforms?: CanyonShaderUniforms;

  constructor(
    camera: THREE.PerspectiveCamera,
    depthTexture: THREE.DepthTexture,
    canyonUniforms?: CanyonShaderUniforms
  ) {
    super();
    this.camera = camera;
    this.canyonUniforms = canyonUniforms;
    this.needsSwap = false;

    const rtOpts: THREE.RenderTargetOptions = {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    };
    this.tempTarget = new THREE.WebGLRenderTarget(1, 1, rtOpts);
    this.outputTarget = new THREE.WebGLRenderTarget(1, 1, rtOpts);

    const whiteStub = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
    whiteStub.needsUpdate = true;

    this.marchMat = new THREE.ShaderMaterial({
      vertexShader: VOL_VERT,
      fragmentShader: VOL_MARCH_FRAG,
      uniforms: {
        tDepth: { value: depthTexture },
        uFarShadowMap: { value: canyonUniforms?.uFarShadowMap?.value ?? whiteStub },
        uFarShadowMatrix: { value: canyonUniforms?.uFarShadowMatrix?.value ?? new THREE.Matrix4() },
        uFar2ShadowMatrix: { value: canyonUniforms?.uFar2ShadowMatrix?.value ?? new THREE.Matrix4() },
        uHasFarShadow: { value: 0 },
        uMacroLightTex: { value: canyonUniforms?.uMacroLightTex?.value ?? whiteStub },
        uMacroLightBounds: { value: canyonUniforms?.uMacroLightBounds?.value ?? new THREE.Vector4(0, 0, 0.001, 0.001) },
        uInvViewProj: { value: new THREE.Matrix4() },
        uCamPos: { value: new THREE.Vector3() },
        uCamNear: { value: 0.25 },
        uCamFar: { value: 11000.0 },
        uSunDir: { value: new THREE.Vector3(0.56, 0.36, -0.74).normalize() },
        uSunShaftColor: { value: new THREE.Color(1.0, 0.78, 0.48) },
        uHazeCoolColor: { value: new THREE.Color(0x7c97b8) },
        uHazeWarmColor: { value: new THREE.Color(0xe6c39b) },
        uHazeDensity: { value: 0.00072 },
        uSunShaftScale: { value: 1.0 },
        uDustIntensity: { value: 1.0 },
        uCloudSunScale: { value: 1.0 },
        uCloudShadowStrength: { value: 0.62 },
        uTime: { value: 0.0 },
        uFrameSeed: { value: 0.0 },
      },
      blending: THREE.NoBlending,
      depthTest: false,
      depthWrite: false,
    });

    this.blurMat = new THREE.ShaderMaterial({
      vertexShader: VOL_VERT,
      fragmentShader: VOL_BILATERAL_FRAG,
      uniforms: {
        tVol: { value: this.tempTarget.texture },
        tDepth: { value: depthTexture },
        uTexelSize: { value: new THREE.Vector2(1 / 640, 1 / 360) },
        uAxis: { value: new THREE.Vector2(1, 0) },
        uCamNear: { value: 0.25 },
        uCamFar: { value: 11000.0 },
      },
      blending: THREE.NoBlending,
      depthTest: false,
      depthWrite: false,
    });

    this.marchQuad = new FullScreenQuad(this.marchMat);
    this.blurQuad = new FullScreenQuad(this.blurMat);
  }

  get texture(): THREE.Texture {
    return this.outputTarget.texture;
  }

  setAtmosphere(
    sunDir: THREE.Vector3,
    shaftColor: THREE.Color,
    shaftScale: number,
    dustIntensity = 1.0
  ): void {
    this.marchMat.uniforms.uSunDir.value.copy(sunDir).normalize();
    this.marchMat.uniforms.uSunShaftColor.value.copy(shaftColor);
    this.marchMat.uniforms.uSunShaftScale.value = Math.max(0, shaftScale);
    this.marchMat.uniforms.uDustIntensity.value = Math.max(0.2, dustIntensity);
  }

  updateFrame(invViewProj: THREE.Matrix4, time: number, frameSeed: number): void {
    const u = this.marchMat.uniforms;
    u.uInvViewProj.value.copy(invViewProj);
    u.uCamPos.value.copy(this.camera.position);
    u.uCamNear.value = this.camera.near;
    u.uCamFar.value = this.camera.far;
    u.uTime.value = time;
    u.uFrameSeed.value = frameSeed;

    if (this.canyonUniforms) {
      if (this.canyonUniforms.uFarShadowMap) u.uFarShadowMap.value = this.canyonUniforms.uFarShadowMap.value;
      if (this.canyonUniforms.uFarShadowMatrix) u.uFarShadowMatrix.value = this.canyonUniforms.uFarShadowMatrix.value;
      if (this.canyonUniforms.uFar2ShadowMatrix) u.uFar2ShadowMatrix.value = this.canyonUniforms.uFar2ShadowMatrix.value;
      u.uHasFarShadow.value = this.canyonUniforms.uHasFarShadow?.value ?? 0;
      if (this.canyonUniforms.uMacroLightTex) u.uMacroLightTex.value = this.canyonUniforms.uMacroLightTex.value;
      if (this.canyonUniforms.uMacroLightBounds) u.uMacroLightBounds.value = this.canyonUniforms.uMacroLightBounds.value;
      u.uHazeCoolColor.value.copy(this.canyonUniforms.uHazeCoolColor.value);
      u.uHazeWarmColor.value.copy(this.canyonUniforms.uHazeWarmColor.value);
      u.uHazeDensity.value = this.canyonUniforms.uHazeDensity.value;
      u.uCloudShadowStrength.value = this.canyonUniforms.uCloudShadowStrength?.value ?? 0.62;
    }

    this.blurMat.uniforms.uCamNear.value = this.camera.near;
    this.blurMat.uniforms.uCamFar.value = this.camera.far;
  }

  override setSize(width: number, height: number): void {
    const vw = Math.max(1, Math.round(width * VOL_RES_SCALE));
    const vh = Math.max(1, Math.round(height * VOL_RES_SCALE));
    this.tempTarget.setSize(vw, vh);
    this.outputTarget.setSize(vw, vh);
    this.blurMat.uniforms.uTexelSize.value.set(1 / vw, 1 / vh);
  }

  override render(renderer: THREE.WebGLRenderer): void {
    // 1. Half-res 3D volumetric raymarch -> outputTarget
    renderer.setRenderTarget(this.outputTarget);
    this.marchQuad.render(renderer);

    // 2. Separable depth-aware bilateral blur: Horizontal (output -> temp), then Vertical (temp -> output)
    this.blurMat.uniforms.tVol.value = this.outputTarget.texture;
    this.blurMat.uniforms.uAxis.value.set(1, 0);
    renderer.setRenderTarget(this.tempTarget);
    this.blurQuad.render(renderer);

    this.blurMat.uniforms.tVol.value = this.tempTarget.texture;
    this.blurMat.uniforms.uAxis.value.set(0, 1);
    renderer.setRenderTarget(this.outputTarget);
    this.blurQuad.render(renderer);
  }

  override dispose(): void {
    this.tempTarget.dispose();
    this.outputTarget.dispose();
    this.marchMat.dispose();
    this.blurMat.dispose();
    this.marchQuad.dispose();
    this.blurQuad.dispose();
  }
}
