import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/examples/jsm/postprocessing/Pass.js';

const SSGI_RES_SCALE = 0.5;

const SSGI_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const SSGI_MARCH_FRAG = /* glsl */ `
uniform sampler2D tScene;
uniform highp sampler2D tDepth;
uniform sampler2D tNormal;
uniform mat4 uProj;
uniform mat4 uProjInverse;
uniform float uCamNear;
uniform float uCamFar;
uniform float uFrameSeed;
varying vec2 vUv;

float linearizeDepth(float d) {
  return (uCamNear * uCamFar) / max(1e-4, uCamFar - d * (uCamFar - uCamNear));
}

vec3 viewPosFromDepth(vec2 uv, float d) {
  vec4 v = uProjInverse * vec4(vec3(uv, d) * 2.0 - 1.0, 1.0);
  return v.xyz / max(abs(v.w), 1e-5) * sign(v.w);
}

vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

// Cosine-weighted hemisphere direction around view-space normal N
vec3 cosineHemisphere(vec3 N, vec2 xi) {
  float phi = 6.2831853 * xi.x;
  float cosT = sqrt(max(0.0, 1.0 - xi.y));
  float sinT = sqrt(max(0.0, xi.y));
  vec3 up = abs(N.z) < 0.99 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
  vec3 T = normalize(cross(up, N));
  vec3 B = cross(N, T);
  return normalize(T * (cos(phi) * sinT) + B * (sin(phi) * sinT) + N * cosT);
}

void main() {
  float rawD = texture2D(tDepth, vUv).r;
  float linZ = linearizeDepth(rawD);
  if (rawD >= 0.99999 || linZ >= uCamFar * 0.85 || linZ > 360.0) {
    gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }

  vec3 originV = viewPosFromDepth(vUv, rawD);
  vec3 N = normalize(texture2D(tNormal, vUv).xyz * 2.0 - 1.0);
  float distFade = 1.0 - smoothstep(220.0, 360.0, linZ);

  // Scale ray reach smoothly with distance so near rocks bounce off nearby walls & far cliffs bounce across gorges
  float maxRayLen = clamp(linZ * 0.32, 3.2, 34.0);
  float thickness = clamp(linZ * 0.075, 0.35, 5.5);

  const int RAYS = 5;
  const int STEPS = 7;
  vec3 giAccum = vec3(0.0);

  vec2 baseSeed = gl_FragCoord.xy + vec2(uFrameSeed * 13.7, uFrameSeed * 29.3);

  for (int r = 0; r < RAYS; r++) {
    vec2 xi = hash22(baseSeed + vec2(float(r) * 17.3, float(r) * 7.1));
    vec3 rayDir = cosineHemisphere(N, xi);
    float jitter = fract(xi.x * 5.71 + xi.y * 3.13);

    for (int s = 0; s < STEPS; s++) {
      float tFrac = (float(s) + 0.35 + jitter * 0.65) / float(STEPS);
      float dist = tFrac * tFrac * maxRayLen + 0.22;
      vec3 pV = originV + rayDir * dist;
      if (pV.z >= -uCamNear) break;

      vec4 clip = uProj * vec4(pV, 1.0);
      if (clip.w <= 0.05) break;
      vec3 ndc = clip.xyz / clip.w;
      vec2 sUv = ndc.xy * 0.5 + 0.5;
      if (sUv.x < 0.004 || sUv.x > 0.996 || sUv.y < 0.004 || sUv.y > 0.996) break;

      float hitRawD = texture2D(tDepth, sUv).r;
      if (hitRawD >= 0.99999) continue;
      float hitZ = linearizeDepth(hitRawD);
      float rayZ = -pV.z;
      float deltaZ = rayZ - hitZ;

      if (deltaZ > 0.06 && deltaZ < thickness) {
        vec3 hitN = normalize(texture2D(tNormal, sUv).xyz * 2.0 - 1.0);
        // Reject back-facing thin occluders that wouldn't reflect light toward origin
        if (dot(hitN, -rayDir) > -0.15) {
          vec3 rad = max(texture2D(tScene, sUv).rgb, vec3(0.0));
          // Soft firefly clamp prevents bright explosions/lamps from blowing out bounce buffers
          float luma = dot(rad, vec3(0.2126, 0.7152, 0.0722));
          if (luma > 2.0) rad *= 2.0 / luma;
          float falloff = 1.0 - smoothstep(0.0, maxRayLen, dist) * 0.65;
          giAccum += rad * falloff;
        }
        break;
      }
    }
  }

  vec3 bounce = (giAccum / float(RAYS)) * distFade;
  gl_FragColor = vec4(bounce, 1.0);
}
`;

const SSGI_BILATERAL_FRAG = /* glsl */ `
uniform sampler2D tGi;
uniform highp sampler2D tDepth;
uniform sampler2D tNormal;
uniform vec2 uTexelSize;
uniform vec2 uAxis;
uniform float uCamNear;
uniform float uCamFar;
varying vec2 vUv;

float linearizeDepth(float d) {
  return (uCamNear * uCamFar) / max(1e-4, uCamFar - d * (uCamFar - uCamNear));
}

void main() {
  float cD = linearizeDepth(texture2D(tDepth, vUv).r);
  vec3 cN = normalize(texture2D(tNormal, vUv).xyz * 2.0 - 1.0);
  vec3 sum = texture2D(tGi, vUv).rgb * 0.28;
  float wSum = 0.28;

  const float offs[4] = float[4](-2.5, -1.25, 1.25, 2.5);
  const float wts[4] = float[4](0.12, 0.24, 0.24, 0.12);

  for (int i = 0; i < 4; i++) {
    vec2 uv = clamp(vUv + uAxis * (offs[i] * uTexelSize), vec2(0.001), vec2(0.999));
    float d = linearizeDepth(texture2D(tDepth, uv).r);
    vec3 n = normalize(texture2D(tNormal, uv).xyz * 2.0 - 1.0);
    float relD = abs(d - cD) / max(cD, 1.5);
    float wDepth = exp(-relD * 9.0);
    float wNorm = pow(max(0.0, dot(cN, n)), 4.0);
    float w = wts[i] * wDepth * (0.15 + 0.85 * wNorm);
    sum += texture2D(tGi, uv).rgb * w;
    wSum += w;
  }

  gl_FragColor = vec4(sum / max(wSum, 1e-4), 1.0);
}
`;

const SSGI_TEMPORAL_FRAG = /* glsl */ `
uniform sampler2D tCurr;
uniform sampler2D tHistory;
uniform highp sampler2D tDepth;
uniform vec2 uTexelSize;
uniform mat4 uInvViewProj;
uniform mat4 uPrevViewProj;
uniform float uReset;
varying vec2 vUv;

vec3 reconstructWorldPos(vec2 uv, float depthVal) {
  vec4 ndc = vec4(uv * 2.0 - 1.0, depthVal * 2.0 - 1.0, 1.0);
  vec4 worldH = uInvViewProj * ndc;
  return worldH.xyz / max(abs(worldH.w), 1e-5) * sign(worldH.w);
}

void main() {
  vec3 curr = texture2D(tCurr, vUv).rgb;
  if (uReset > 0.5) {
    gl_FragColor = vec4(curr, 1.0);
    return;
  }
  float d = texture2D(tDepth, vUv).r;
  if (d >= 0.99999) {
    gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }
  vec3 wp = reconstructWorldPos(vUv, d);
  vec4 prevClip = uPrevViewProj * vec4(wp, 1.0);
  vec2 prevUv = prevClip.w > 0.05 ? (prevClip.xy / prevClip.w) * 0.5 + 0.5 : vec2(-1.0);
  if (prevUv.x < 0.002 || prevUv.x > 0.998 || prevUv.y < 0.002 || prevUv.y > 0.998) {
    gl_FragColor = vec4(curr, 1.0);
    return;
  }

  // Tight 3x3 neighborhood clamp kills temporal color trailing on camera turns
  vec3 cMin = curr;
  vec3 cMax = curr;
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      vec3 s = texture2D(tCurr, clamp(vUv + vec2(float(dx), float(dy)) * uTexelSize, vec2(0.001), vec2(0.999))).rgb;
      cMin = min(cMin, s);
      cMax = max(cMax, s);
    }
  }
  vec3 hist = clamp(texture2D(tHistory, prevUv).rgb, cMin * 0.85, cMax * 1.15);
  gl_FragColor = vec4(mix(hist, curr, 0.24), 1.0);
}
`;

/**
 * Half-resolution temporally accumulated 1-bounce Screen-Space Global Illumination (SSGI) pass
 * with depth+normal bilateral denoising. Captures real colored canyon-wall radiosity into shaded slots.
 */
export class SsgiPass extends Pass {
  private readonly rawTarget: THREE.WebGLRenderTarget;
  private readonly blurTarget: THREE.WebGLRenderTarget;
  private readonly histTargets: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private histIdx = 0;
  private resetNext = true;
  private readonly marchMat: THREE.ShaderMaterial;
  private readonly blurMat: THREE.ShaderMaterial;
  private readonly tempMat: THREE.ShaderMaterial;
  private readonly marchQuad: FullScreenQuad;
  private readonly blurQuad: FullScreenQuad;
  private readonly tempQuad: FullScreenQuad;
  private readonly camera: THREE.PerspectiveCamera;
  private boundUniform: { value: THREE.Texture | null } | null = null;

  constructor(
    camera: THREE.PerspectiveCamera,
    sceneTexture: THREE.Texture,
    depthTexture: THREE.DepthTexture,
    normalTexture: THREE.Texture
  ) {
    super();
    this.camera = camera;
    this.needsSwap = false;

    const opts: THREE.RenderTargetOptions = {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    };
    this.rawTarget = new THREE.WebGLRenderTarget(1, 1, opts);
    this.blurTarget = new THREE.WebGLRenderTarget(1, 1, opts);
    this.histTargets = [
      new THREE.WebGLRenderTarget(1, 1, opts),
      new THREE.WebGLRenderTarget(1, 1, opts),
    ];

    this.marchMat = new THREE.ShaderMaterial({
      vertexShader: SSGI_VERT,
      fragmentShader: SSGI_MARCH_FRAG,
      uniforms: {
        tScene: { value: sceneTexture },
        tDepth: { value: depthTexture },
        tNormal: { value: normalTexture },
        uProj: { value: new THREE.Matrix4() },
        uProjInverse: { value: new THREE.Matrix4() },
        uCamNear: { value: 0.25 },
        uCamFar: { value: 11000.0 },
        uFrameSeed: { value: 0.0 },
      },
      blending: THREE.NoBlending,
      depthTest: false,
      depthWrite: false,
    });

    this.blurMat = new THREE.ShaderMaterial({
      vertexShader: SSGI_VERT,
      fragmentShader: SSGI_BILATERAL_FRAG,
      uniforms: {
        tGi: { value: this.rawTarget.texture },
        tDepth: { value: depthTexture },
        tNormal: { value: normalTexture },
        uTexelSize: { value: new THREE.Vector2(1 / 640, 1 / 360) },
        uAxis: { value: new THREE.Vector2(1, 0) },
        uCamNear: { value: 0.25 },
        uCamFar: { value: 11000.0 },
      },
      blending: THREE.NoBlending,
      depthTest: false,
      depthWrite: false,
    });

    this.tempMat = new THREE.ShaderMaterial({
      vertexShader: SSGI_VERT,
      fragmentShader: SSGI_TEMPORAL_FRAG,
      uniforms: {
        tCurr: { value: this.rawTarget.texture },
        tHistory: { value: this.histTargets[0].texture },
        tDepth: { value: depthTexture },
        uTexelSize: { value: new THREE.Vector2(1 / 640, 1 / 360) },
        uInvViewProj: { value: new THREE.Matrix4() },
        uPrevViewProj: { value: new THREE.Matrix4() },
        uReset: { value: 1.0 },
      },
      blending: THREE.NoBlending,
      depthTest: false,
      depthWrite: false,
    });

    this.marchQuad = new FullScreenQuad(this.marchMat);
    this.blurQuad = new FullScreenQuad(this.blurMat);
    this.tempQuad = new FullScreenQuad(this.tempMat);
  }

  get texture(): THREE.Texture {
    return this.histTargets[this.histIdx].texture;
  }

  bindOutputUniform(u: { value: THREE.Texture | null }): void {
    this.boundUniform = u;
    u.value = this.texture;
  }

  resetHistory(): void {
    this.resetNext = true;
  }

  updateFrame(
    invViewProj: THREE.Matrix4,
    prevViewProj: THREE.Matrix4,
    frameSeed: number
  ): void {
    this.marchMat.uniforms.uProj.value.copy(this.camera.projectionMatrix);
    this.marchMat.uniforms.uProjInverse.value.copy(this.camera.projectionMatrixInverse);
    this.marchMat.uniforms.uCamNear.value = this.camera.near;
    this.marchMat.uniforms.uCamFar.value = this.camera.far;
    this.marchMat.uniforms.uFrameSeed.value = frameSeed;

    this.blurMat.uniforms.uCamNear.value = this.camera.near;
    this.blurMat.uniforms.uCamFar.value = this.camera.far;

    this.tempMat.uniforms.uInvViewProj.value.copy(invViewProj);
    this.tempMat.uniforms.uPrevViewProj.value.copy(prevViewProj);
  }

  override setSize(width: number, height: number): void {
    const sw = Math.max(1, Math.round(width * SSGI_RES_SCALE));
    const sh = Math.max(1, Math.round(height * SSGI_RES_SCALE));
    this.rawTarget.setSize(sw, sh);
    this.blurTarget.setSize(sw, sh);
    this.histTargets[0].setSize(sw, sh);
    this.histTargets[1].setSize(sw, sh);
    this.blurMat.uniforms.uTexelSize.value.set(1 / sw, 1 / sh);
    this.tempMat.uniforms.uTexelSize.value.set(1 / sw, 1 / sh);
    this.resetNext = true;
  }

  override render(renderer: THREE.WebGLRenderer): void {
    // 1. Half-res 1-bounce cosine-hemisphere SSGI raymarch -> rawTarget
    renderer.setRenderTarget(this.rawTarget);
    this.marchQuad.render(renderer);

    // 2. Separable depth+normal bilateral denoise: H (raw -> blur), V (blur -> raw)
    this.blurMat.uniforms.tGi.value = this.rawTarget.texture;
    this.blurMat.uniforms.uAxis.value.set(1, 0);
    renderer.setRenderTarget(this.blurTarget);
    this.blurQuad.render(renderer);

    this.blurMat.uniforms.tGi.value = this.blurTarget.texture;
    this.blurMat.uniforms.uAxis.value.set(0, 1);
    renderer.setRenderTarget(this.rawTarget);
    this.blurQuad.render(renderer);

    // 3. Temporal accumulation with 3x3 neighborhood clamp -> histTargets[nextIdx]
    const prevIdx = this.histIdx;
    const nextIdx = 1 - this.histIdx;
    this.tempMat.uniforms.tCurr.value = this.rawTarget.texture;
    this.tempMat.uniforms.tHistory.value = this.histTargets[prevIdx].texture;
    this.tempMat.uniforms.uReset.value = this.resetNext ? 1.0 : 0.0;
    this.resetNext = false;

    renderer.setRenderTarget(this.histTargets[nextIdx]);
    this.tempQuad.render(renderer);
    this.histIdx = nextIdx;
    if (this.boundUniform) {
      this.boundUniform.value = this.histTargets[nextIdx].texture;
    }
  }

  override dispose(): void {
    this.rawTarget.dispose();
    this.blurTarget.dispose();
    this.histTargets[0].dispose();
    this.histTargets[1].dispose();
    this.marchMat.dispose();
    this.blurMat.dispose();
    this.tempMat.dispose();
    this.marchQuad.dispose();
    this.blurQuad.dispose();
    this.tempQuad.dispose();
  }
}
