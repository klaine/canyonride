import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/examples/jsm/postprocessing/Pass.js';

const FULLSCREEN_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

// 8-sample Halton(2, 3) sub-pixel sequence centered in [-0.5, +0.5]
const HALTON_8: readonly [number, number][] = [
  [0.0, -0.166667],
  [-0.25, 0.166667],
  [0.25, -0.388889],
  [-0.375, -0.055556],
  [0.125, 0.277778],
  [-0.125, -0.277778],
  [0.375, 0.055556],
  [-0.4375, 0.388889],
];

export function getTaaJitterNdc(frameIndex: number, width: number, height: number): [number, number] {
  const [jx, jy] = HALTON_8[frameIndex & 7];
  // Convert pixel offset [-0.5..0.5] to NDC offset [-1/W .. +1/W]
  return [(jx * 2.0) / Math.max(1, width), (jy * 2.0) / Math.max(1, height)];
}

// --- 1. ZERO-STALL GPU LUMINANCE EYE ADAPTATION (AUTO-EXPOSURE) ---

const LUM_DOWNSAMPLE_FRAG = /* glsl */ `
uniform sampler2D tScene;
varying vec2 vUv;

void main() {
  // 4-tap box sample per 16x16 grid cell in linear HDR
  vec2 d = vec2(0.016, 0.016);
  vec3 c0 = texture2D(tScene, clamp(vUv + vec2(-d.x, -d.y), vec2(0.01), vec2(0.99))).rgb;
  vec3 c1 = texture2D(tScene, clamp(vUv + vec2( d.x, -d.y), vec2(0.01), vec2(0.99))).rgb;
  vec3 c2 = texture2D(tScene, clamp(vUv + vec2(-d.x,  d.y), vec2(0.01), vec2(0.99))).rgb;
  vec3 c3 = texture2D(tScene, clamp(vUv + vec2( d.x,  d.y), vec2(0.01), vec2(0.99))).rgb;
  vec3 avg = (c0 + c1 + c2 + c3) * 0.25;
  float luma = clamp(dot(avg, vec3(0.2126, 0.7152, 0.0722)), 0.015, 8.0);
  // Center/lower-trail weighted metering so bright overhead sky doesn't crush trail detail
  vec2 centered = vUv - vec2(0.5, 0.42);
  float weight = exp(-dot(centered, centered) * 3.8);
  gl_FragColor = vec4(log(luma) * weight, weight, 0.0, 1.0);
}
`;

const EXP_ADAPT_FRAG = /* glsl */ `
uniform sampler2D tLumGrid;
uniform sampler2D tPrevExposure;
uniform float uDt;
uniform float uSnap;
varying vec2 vUv;

void main() {
  float logSum = 0.0;
  float wSum = 0.0;
  for (int y = 0; y < 16; y++) {
    float vy = (float(y) + 0.5) / 16.0;
    for (int x = 0; x < 16; x++) {
      float vx = (float(x) + 0.5) / 16.0;
      vec2 s = texture2D(tLumGrid, vec2(vx, vy)).rg;
      logSum += s.x;
      wSum += s.y;
    }
  }
  float avgLuma = exp(logSum / max(wSum, 1e-4));

  // Calibrated around sunlit canyon midpoint (~0.30 linear HDR):
  // Bright open vistas stay near ~0.95..1.02; dark tunnels & caves lift smoothly up to ~1.44;
  // bursting back into daylight briefly blooms before adapting rapidly down!
  float rawGain = 0.30 / max(avgLuma, 0.06);
  float targetGain = clamp(mix(1.0, rawGain, 0.42), 0.84, 1.46);

  float prevGain = texture2D(tPrevExposure, vec2(0.5)).r;
  if (prevGain <= 0.05 || uSnap > 0.5) {
    gl_FragColor = vec4(targetGain, avgLuma, 0.0, 1.0);
    return;
  }

  // Asymmetric physiological iris speed: adapts fast to blinding sunlight, slower into dark caves
  float speed = targetGain < prevGain ? 2.4 : 0.85;
  float adapted = prevGain + (targetGain - prevGain) * (1.0 - exp(-uDt * speed));
  gl_FragColor = vec4(clamp(adapted, 0.84, 1.46), avgLuma, 0.0, 1.0);
}
`;

/**
 * Zero-stall GPU auto-exposure (eye adaptation) pass.
 * Downsamples the HDR scene to 16x16 log-luminance, then smoothly adapts a 1x1 HalfFloat exposure gain.
 */
export class EyeAdaptationPass extends Pass {
  private readonly lumGridTarget: THREE.WebGLRenderTarget;
  private readonly expTargets: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private expIdx = 0;
  private snapNext = true;
  private readonly lumMat: THREE.ShaderMaterial;
  private readonly adaptMat: THREE.ShaderMaterial;
  private readonly lumQuad: FullScreenQuad;
  private readonly adaptQuad: FullScreenQuad;
  private boundUniform: { value: THREE.Texture | null } | null = null;

  constructor(sceneTexture: THREE.Texture) {
    super();
    this.needsSwap = false;

    const opts: THREE.RenderTargetOptions = {
      type: THREE.HalfFloatType,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: false,
      stencilBuffer: false,
    };
    this.lumGridTarget = new THREE.WebGLRenderTarget(16, 16, opts);
    this.expTargets = [
      new THREE.WebGLRenderTarget(1, 1, opts),
      new THREE.WebGLRenderTarget(1, 1, opts),
    ];

    this.lumMat = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: LUM_DOWNSAMPLE_FRAG,
      uniforms: { tScene: { value: sceneTexture } },
      blending: THREE.NoBlending,
      depthTest: false,
      depthWrite: false,
    });

    this.adaptMat = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: EXP_ADAPT_FRAG,
      uniforms: {
        tLumGrid: { value: this.lumGridTarget.texture },
        tPrevExposure: { value: this.expTargets[0].texture },
        uDt: { value: 0.016 },
        uSnap: { value: 1.0 },
      },
      blending: THREE.NoBlending,
      depthTest: false,
      depthWrite: false,
    });

    this.lumQuad = new FullScreenQuad(this.lumMat);
    this.adaptQuad = new FullScreenQuad(this.adaptMat);
  }

  get exposureTexture(): THREE.Texture {
    return this.expTargets[this.expIdx].texture;
  }

  setSceneTexture(tex: THREE.Texture): void {
    this.lumMat.uniforms.tScene.value = tex;
  }

  setDeltaTime(dt: number): void {
    this.adaptMat.uniforms.uDt.value = THREE.MathUtils.clamp(dt, 0.001, 0.1);
  }

  reset(): void {
    this.snapNext = true;
  }

  bindOutputUniform(u: { value: THREE.Texture | null }): void {
    this.boundUniform = u;
    u.value = this.exposureTexture;
  }

  override render(renderer: THREE.WebGLRenderer): void {
    renderer.setRenderTarget(this.lumGridTarget);
    this.lumQuad.render(renderer);

    const prevIdx = this.expIdx;
    const nextIdx = 1 - this.expIdx;
    this.adaptMat.uniforms.tPrevExposure.value = this.expTargets[prevIdx].texture;
    this.adaptMat.uniforms.uSnap.value = this.snapNext ? 1.0 : 0.0;
    this.snapNext = false;

    renderer.setRenderTarget(this.expTargets[nextIdx]);
    this.adaptQuad.render(renderer);
    this.expIdx = nextIdx;
    if (this.boundUniform) {
      this.boundUniform.value = this.expTargets[nextIdx].texture;
    }
  }

  override dispose(): void {
    this.lumGridTarget.dispose();
    this.expTargets[0].dispose();
    this.expTargets[1].dispose();
    this.lumMat.dispose();
    this.adaptMat.dispose();
    this.lumQuad.dispose();
    this.adaptQuad.dispose();
  }
}

// --- 2. TEMPORAL ANTI-ALIASING (TAA) WITH YCoCg VARIANCE CLIPPING & KARIS WEIGHTING ---

const TAA_RESOLVE_FRAG = /* glsl */ `
uniform sampler2D tCurrent;
uniform sampler2D tHistory;
uniform highp sampler2D tDepth;
uniform sampler2D tBikeMask;
uniform vec2 uTexelSize;
uniform mat4 uInvViewProj;
uniform mat4 uPrevViewProj;
uniform vec3 uBikeCenter;
uniform float uIsFirstPerson;
uniform float uReset;
varying vec2 vUv;

vec3 rgbToYCoCg(vec3 c) {
  return vec3(
    0.25 * c.r + 0.5 * c.g + 0.25 * c.b,
    0.5 * c.r - 0.5 * c.b,
    -0.25 * c.r + 0.5 * c.g - 0.25 * c.b
  );
}

vec3 yCoCgToRgb(vec3 c) {
  float tmp = c.x - c.z;
  return vec3(tmp + c.y, c.x + c.z, tmp - c.y);
}

// Karis / Reinhard luminance compression prevents HDR fireflies from pulsing during temporal blend
vec3 compressHdr(vec3 c) {
  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  return c / (1.0 + max(0.0, luma));
}

vec3 expandHdr(vec3 c) {
  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  return c / max(0.04, 1.0 - min(0.96, luma));
}

vec3 reconstructWorldPos(vec2 uv, float depthVal) {
  vec4 ndc = vec4(uv * 2.0 - 1.0, depthVal * 2.0 - 1.0, 1.0);
  vec4 worldH = uInvViewProj * ndc;
  return worldH.xyz / max(abs(worldH.w), 1e-5) * sign(worldH.w);
}

// 5-tap sharp Catmull-Rom bicubic filter eliminates repeated bilinear blur on moving history reprojection
vec3 sampleHistoryCatmullRom(sampler2D tex, vec2 uv, vec2 texelSize) {
  vec2 texSize = 1.0 / max(texelSize, vec2(1e-5));
  vec2 samplePos = uv * texSize;
  vec2 tc1 = floor(samplePos - 0.5) + 0.5;
  vec2 f = samplePos - tc1;
  vec2 f2 = f * f;
  vec2 f3 = f2 * f;

  vec2 w0 = f2 - 0.5 * (f3 + f);
  vec2 w1 = 1.5 * f3 - 2.5 * f2 + 1.0;
  vec2 w3 = 0.5 * (f3 - f2);
  vec2 w2 = 1.0 - w0 - w1 - w3;

  vec2 w12 = w1 + w2;
  vec2 tc0 = (tc1 - 1.0) * texelSize;
  vec2 tc3 = (tc1 + 2.0) * texelSize;
  vec2 tc12 = (tc1 + w2 / max(w12, vec2(1e-5))) * texelSize;

  vec2 lo = texelSize * 0.5;
  vec2 hi = 1.0 - lo;
  vec3 c0 = texture2D(tex, clamp(vec2(tc12.x, tc0.y), lo, hi)).rgb;
  vec3 c1 = texture2D(tex, clamp(vec2(tc0.x, tc12.y), lo, hi)).rgb;
  vec3 c2 = texture2D(tex, clamp(vec2(tc12.x, tc12.y), lo, hi)).rgb;
  vec3 c3 = texture2D(tex, clamp(vec2(tc3.x, tc12.y), lo, hi)).rgb;
  vec3 c4 = texture2D(tex, clamp(vec2(tc12.x, tc3.y), lo, hi)).rgb;

  float s0 = w12.x * w0.y;
  float s1 = w0.x * w12.y;
  float s2 = w12.x * w12.y;
  float s3 = w3.x * w12.y;
  float s4 = w12.x * w3.y;
  float wSum = s0 + s1 + s2 + s3 + s4;
  return max((c0 * s0 + c1 * s1 + c2 * s2 + c3 * s3 + c4 * s4) / max(wSum, 1e-5), vec3(0.0));
}

void main() {
  vec3 currRaw = max(texture2D(tCurrent, vUv).rgb, vec3(0.0));
  if (uReset > 0.5) {
    gl_FragColor = vec4(currRaw, 1.0);
    return;
  }

  // 1. Closest-depth 3x3 dilation + YCoCg neighborhood variance statistics
  float bestD = 1.0;
  vec2 bestUv = vUv;
  vec3 m1 = vec3(0.0);
  vec3 m2 = vec3(0.0);

  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      vec2 sUv = clamp(vUv + vec2(float(dx), float(dy)) * uTexelSize, vec2(0.001), vec2(0.999));
      float sd = texture2D(tDepth, sUv).r;
      if (sd < bestD) {
        bestD = sd;
        bestUv = sUv;
      }
      vec3 sc = rgbToYCoCg(compressHdr(max(texture2D(tCurrent, sUv).rgb, vec3(0.0))));
      m1 += sc;
      m2 += sc * sc;
    }
  }
  vec3 mean = m1 / 9.0;
  vec3 stddev = sqrt(max(vec3(0.0), m2 / 9.0 - mean * mean));
  const float gamma = 1.05;
  vec3 minBox = mean - stddev * gamma;
  vec3 maxBox = mean + stddev * gamma;

  // 2. Reproject pixel using closest depth sample
  bool isSky = bestD >= 0.99999;
  vec3 worldPos = reconstructWorldPos(bestUv, isSky ? 0.9995 : bestD);
  vec4 prevClip = uPrevViewProj * vec4(worldPos, 1.0);
  vec2 prevUv = prevClip.w > 0.05 ? (prevClip.xy / prevClip.w) * 0.5 + 0.5 : vec2(-1.0);

  float bikeMask = 0.0;
  if (uIsFirstPerson > 0.5) {
    bikeMask = smoothstep(0.02, 0.25, texture2D(tBikeMask, vUv).r);
    if (bikeMask > 0.001) {
      // In Helmet Cam the bike & rider travel with the camera rather than staying fixed in world space
      prevUv = prevClip.w > 0.05 ? mix(prevUv, vUv, bikeMask) : vUv;
    }
  } else if (!isSky) {
    vec3 rel = (worldPos - uBikeCenter) / vec3(1.35, 1.15, 1.65);
    bikeMask = 1.0 - smoothstep(0.85, 1.45, length(rel));
  }

  if (prevUv.x < 0.002 || prevUv.x > 0.998 || prevUv.y < 0.002 || prevUv.y > 0.998) {
    gl_FragColor = vec4(currRaw, 1.0);
    return;
  }

  // 3. Clamp Catmull-Rom history sample inside current 3x3 YCoCg variance AABB (crisp textures + zero ghosting!)
  vec3 histRaw = sampleHistoryCatmullRom(tHistory, prevUv, uTexelSize);
  vec3 histY = clamp(rgbToYCoCg(compressHdr(histRaw)), minBox, maxBox);
  vec3 currY = rgbToYCoCg(compressHdr(currRaw));

  // 4. Velocity & dynamic bike protection: keep moving bike/rider crisp while denoising rock, grass & fog
  float velPx = length((vUv - prevUv) / max(uTexelSize, vec2(1e-5)));
  float velWeight = clamp(velPx * 0.022, 0.0, 0.42);

  float alpha = clamp(0.18 + velWeight + bikeMask * 0.72, 0.18, 0.94);
  vec3 resolved = expandHdr(max(yCoCgToRgb(mix(histY, currY, alpha)), vec3(0.0)));
  gl_FragColor = vec4(resolved, 1.0);
}
`;

const COPY_FRAG = /* glsl */ `
uniform sampler2D tDiffuse;
varying vec2 vUv;
void main() {
  gl_FragColor = texture2D(tDiffuse, vUv);
}
`;

/**
 * Linear-HDR Temporal Anti-Aliasing (TAA) resolve pass with closest-depth velocity dilation,
 * YCoCg variance clipping, Karis luminance weighting, and moving-bike ghost protection.
 */
export class TaaResolvePass extends Pass {
  private readonly historyTargets: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private histIdx = 0;
  private resetNext = true;
  private readonly resolveMat: THREE.ShaderMaterial;
  private readonly copyMat: THREE.ShaderMaterial;
  private readonly resolveQuad: FullScreenQuad;
  private readonly copyQuad: FullScreenQuad;

  constructor(depthTexture: THREE.DepthTexture, width: number, height: number, bikeMaskTexture?: THREE.Texture) {
    super();
    this.needsSwap = true;

    const opts: THREE.RenderTargetOptions = {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    };
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    this.historyTargets = [
      new THREE.WebGLRenderTarget(w, h, opts),
      new THREE.WebGLRenderTarget(w, h, opts),
    ];

    this.resolveMat = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: TAA_RESOLVE_FRAG,
      uniforms: {
        tCurrent: { value: null },
        tHistory: { value: this.historyTargets[0].texture },
        tDepth: { value: depthTexture },
        tBikeMask: { value: bikeMaskTexture ?? null },
        uTexelSize: { value: new THREE.Vector2(1 / w, 1 / h) },
        uInvViewProj: { value: new THREE.Matrix4() },
        uPrevViewProj: { value: new THREE.Matrix4() },
        uBikeCenter: { value: new THREE.Vector3() },
        uIsFirstPerson: { value: 0.0 },
        uReset: { value: 1.0 },
      },
      blending: THREE.NoBlending,
      depthTest: false,
      depthWrite: false,
    });

    this.copyMat = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: COPY_FRAG,
      uniforms: { tDiffuse: { value: null } },
      blending: THREE.NoBlending,
      depthTest: false,
      depthWrite: false,
    });

    this.resolveQuad = new FullScreenQuad(this.resolveMat);
    this.copyQuad = new FullScreenQuad(this.copyMat);
  }

  get currentHistoryTexture(): THREE.Texture {
    return this.historyTargets[this.histIdx].texture;
  }

  resetHistory(): void {
    this.resetNext = true;
  }

  updateFrame(
    invViewProj: THREE.Matrix4,
    prevViewProj: THREE.Matrix4,
    bikeCenter: THREE.Vector3,
    isFirstPerson: boolean
  ): void {
    const u = this.resolveMat.uniforms;
    u.uInvViewProj.value.copy(invViewProj);
    u.uPrevViewProj.value.copy(prevViewProj);
    u.uBikeCenter.value.copy(bikeCenter);
    u.uIsFirstPerson.value = isFirstPerson ? 1.0 : 0.0;
  }

  override setSize(width: number, height: number): void {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    this.historyTargets[0].setSize(w, h);
    this.historyTargets[1].setSize(w, h);
    this.resolveMat.uniforms.uTexelSize.value.set(1 / w, 1 / h);
    this.resetNext = true;
  }

  override render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget
  ): void {
    const prevIdx = this.histIdx;
    const nextIdx = 1 - this.histIdx;

    this.resolveMat.uniforms.tCurrent.value = readBuffer.texture;
    this.resolveMat.uniforms.tHistory.value = this.historyTargets[prevIdx].texture;
    this.resolveMat.uniforms.uReset.value = this.resetNext ? 1.0 : 0.0;
    this.resetNext = false;

    renderer.setRenderTarget(this.historyTargets[nextIdx]);
    this.resolveQuad.render(renderer);
    this.histIdx = nextIdx;

    this.copyMat.uniforms.tDiffuse.value = this.historyTargets[nextIdx].texture;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.copyQuad.render(renderer);
  }

  override dispose(): void {
    this.historyTargets[0].dispose();
    this.historyTargets[1].dispose();
    this.resolveMat.dispose();
    this.copyMat.dispose();
    this.resolveQuad.dispose();
    this.copyQuad.dispose();
  }
}
