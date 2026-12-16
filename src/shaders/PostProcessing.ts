import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { Pass } from 'three/examples/jsm/postprocessing/Pass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';

/**
 * Renders the 3D scene once into a dedicated 4x MSAA HalfFloat render target so downstream
 * fullscreen post-processing passes run on lightweight 1x (non-MSAA, depthless) ping-pong buffers
 * without triggering redundant per-pass MSAA resolves.
 */
class MsaaSceneRenderPass extends Pass {
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.Camera;
  readonly target: THREE.WebGLRenderTarget;

  constructor(scene: THREE.Scene, camera: THREE.Camera, target: THREE.WebGLRenderTarget) {
    super();
    this.scene = scene;
    this.camera = camera;
    this.target = target;
    this.needsSwap = false;
  }

  override setSize(width: number, height: number): void {
    this.target.setSize(Math.max(1, Math.floor(width)), Math.max(1, Math.floor(height)));
  }

  override render(renderer: THREE.WebGLRenderer): void {
    const oldAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(this.target);
    renderer.clear(true, true, false);
    renderer.render(this.scene, this.camera);
    renderer.autoClear = oldAutoClear;
  }
}

function shouldExcludeMeshFromGtao(mat: THREE.Material): boolean {
  return mat.transparent || !mat.depthWrite || mat.alphaTest > 0;
}

function collectGtaoHiddenObjects(obj: THREE.Object3D, cache: THREE.Object3D[]): void {
  if (!obj.visible) return;

  if (
    obj.userData?.skipGtao === true ||
    (obj as THREE.Points).isPoints ||
    (obj as THREE.Line).isLine ||
    (obj as unknown as { isLine2?: boolean }).isLine2
  ) {
    obj.visible = false;
    cache.push(obj);
    return;
  }

  if ((obj as THREE.Mesh).isMesh) {
    const mat = (obj as THREE.Mesh).material;
    const exclude = Array.isArray(mat)
      ? mat.some(shouldExcludeMeshFromGtao)
      : mat
        ? shouldExcludeMeshFromGtao(mat)
        : false;
    if (exclude) {
      obj.visible = false;
      cache.push(obj);
      return;
    }
  }

  const children = obj.children;
  for (let i = 0, n = children.length; i < n; i++) {
    collectGtaoHiddenObjects(children[i], cache);
  }
}

/**
 * Unified HDR Depth-Aware Cinematic Pass (runs in linear HDR right after GTAO and before Bloom):
 * 1. Camera-velocity reprojection motion blur (protected around the bike/rider ellipsoid so bike stays crisp
 *    while bridge planks, railings & close cliff rock streak naturally with parallax).
 * 2. Subtle near-foreground (<3.8m) & far-horizon (>240m) Depth of Field keeping gameplay mid-field sharp.
 * 3. Jittered screen-space volumetric sun shafts (crepuscular rays) pouring past canyon rims & bridge towers.
 */
const CanyonDepthCinematicShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    tDepth: { value: null as THREE.Texture | null },
    tAo: { value: null as THREE.Texture | null },
    uAoIntensity: { value: 0.66 },
    uResolution: { value: new THREE.Vector2(1280, 720) },
    uInvViewProj: { value: new THREE.Matrix4() },
    uPrevViewProj: { value: new THREE.Matrix4() },
    uCamPos: { value: new THREE.Vector3() },
    uBikeCenter: { value: new THREE.Vector3() },
    uSunDir: { value: new THREE.Vector3(0.56, 0.36, -0.74).normalize() },
    uSunScreenPos: { value: new THREE.Vector2(0.75, 0.82) },
    uSunShaftStrength: { value: 0.0 },
    uSunShaftColor: { value: new THREE.Color(1.0, 0.78, 0.48) },
    uSpeedNorm: { value: 0.0 },
    uMotionStrength: { value: 0.0 },
    uMotionBlurScale: { value: 1.0 },
    uDepthBlurStrength: { value: 1.0 },
    uIsFirstPerson: { value: 0.0 },
    uFrameSeed: { value: 0.0 },
    uTime: { value: 0.0 },
    uHeatShimmer: { value: 0.0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform sampler2D tDepth;
    uniform sampler2D tAo;
    uniform float uAoIntensity;
    uniform vec2 uResolution;
    uniform mat4 uInvViewProj;
    uniform mat4 uPrevViewProj;
    uniform vec3 uCamPos;
    uniform vec3 uBikeCenter;
    uniform vec3 uSunDir;
    uniform vec2 uSunScreenPos;
    uniform float uSunShaftStrength;
    uniform vec3 uSunShaftColor;
    uniform float uSpeedNorm;
    uniform float uMotionStrength;
    uniform float uMotionBlurScale;
    uniform float uDepthBlurStrength;
    uniform float uIsFirstPerson;
    uniform float uFrameSeed;
    uniform float uTime;
    uniform float uHeatShimmer;
    varying vec2 vUv;

    float ignHash(vec2 p) {
      return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
    }

    // Spatio-temporal R2 / Golden-Ratio quasi-blue-noise sequence for band-free volumetric raymarching
    float temporalBlueNoise(vec2 pixelCoord, float frameIdx) {
      float spatial = fract(52.9829189 * fract(dot(pixelCoord, vec2(0.06711056, 0.00583715))));
      return fract(spatial + frameIdx * 0.61803398875);
    }

    vec3 reconstructWorldPos(vec2 uv, float depthVal) {
      vec4 ndc = vec4(uv * 2.0 - 1.0, depthVal * 2.0 - 1.0, 1.0);
      vec4 worldH = uInvViewProj * ndc;
      return worldH.xyz / max(abs(worldH.w), 1e-5) * sign(worldH.w);
    }

    void main() {
      vec4 baseSample = texture2D(tDiffuse, vUv);
      vec2 texel = 1.0 / max(uResolution, vec2(1.0));

      float rawDepth = texture2D(tDepth, vUv).r;
      bool isSky = rawDepth >= 0.99992;
      float centerAo = isSky ? 1.0 : mix(1.0, texture2D(tAo, vUv).r, uAoIntensity);
      vec3 color = baseSample.rgb * centerAo;
      vec3 worldPos = reconstructWorldPos(vUv, rawDepth);
      vec3 toFrag = worldPos - uCamPos;
      float linearDepth = isSky ? 10500.0 : length(toFrag);
      vec3 viewRay = normalize(toFrag);

      // Protect the bike & rider body in 3rd-person using a tight 3D ellipsoid centered on the rider/chassis
      // (starts above tire contact so bridge planks underneath still get crisp motion blur!)
      float bikeProtect = 1.0;
      if (uIsFirstPerson < 0.5 && !isSky) {
        vec3 rel = (worldPos - uBikeCenter) / vec3(1.15, 0.88, 1.35);
        bikeProtect = smoothstep(0.82, 1.38, length(rel));
      }

      // --- 0. DESERT CONVECTIVE HEAT-HAZE SHIMMER (>65m in hot dry clear/dust themes, depth-guarded) ---
      if (uHeatShimmer > 0.005 && !isSky && linearDepth > 62.0) {
        float distShimmer = smoothstep(62.0, 290.0, linearDepth) * bikeProtect;
        // Strongest rising thermal plumes over lower sunlit canyon benches & gorge floor
        float lowAirMask = clamp(1.15 - max(0.0, worldPos.y - 30.0) * 0.0022, 0.30, 1.0);
        float amp = uHeatShimmer * distShimmer * lowAirMask * 0.00145;
        if (amp > 0.00004) {
          float wA = sin(vUv.y * 115.0 - uTime * 4.6 + vUv.x * 38.0);
          float wB = cos(vUv.y * 185.0 - uTime * 6.8 - vUv.x * 62.0);
          vec2 shimUv = clamp(vUv + vec2((wA + 0.55 * wB) * amp, wB * amp * 0.45), vec2(0.001), vec2(0.999));
          float shimDepth = texture2D(tDepth, shimUv).r;
          // Depth guard prevents foreground rock edges or aiming targets from bleeding into distant heat haze
          if (shimDepth < 0.9999 && abs(shimDepth - rawDepth) < 0.0012) {
            float shimAo = mix(1.0, texture2D(tAo, shimUv).r, uAoIntensity);
            color = texture2D(tDiffuse, shimUv).rgb * shimAo;
          }
        }
      }

      // --- 1. CONFIGURABLE DEPTH BLUR / DEPTH OF FIELD ---
      if (uDepthBlurStrength > 0.005) {
        float extraDof = max(0.0, uDepthBlurStrength - 1.0);
        float nearStart = 3.6 + extraDof * 1.1;
        float farStart = max(135.0, 260.0 - extraDof * 105.0);
        float farEnd = max(480.0, 1100.0 - extraDof * 420.0);
        float nearCoc = isSky ? 0.0 : smoothstep(nearStart, 1.0, linearDepth) * (1.0 - uIsFirstPerson * 0.45);
        float farCoc = smoothstep(farStart, farEnd, linearDepth) * (0.62 + extraDof * 0.34);
        float coc = max(nearCoc * 0.95, farCoc) * bikeProtect * min(uDepthBlurStrength, 1.85);

        if (coc > 0.03) {
          float radiusPx = coc * (2.55 + extraDof * 1.05);
          float angle0 = ignHash(gl_FragCoord.xy + vec2(uFrameSeed * 7.1, 3.7)) * 6.2831853;
          vec3 dofSum = color;
          float dofW = 1.0;

          // 6-tap rotated golden-angle bokeh ring with depth-leak guard
          for (int i = 0; i < 6; i++) {
            float ang = angle0 + float(i) * 1.04719755;
            float rad = (i < 3 ? 0.62 : 1.0) * radiusPx;
            vec2 tapUv = clamp(vUv + vec2(cos(ang), sin(ang)) * texel * rad, vec2(0.001), vec2(0.999));
            float tapD = texture2D(tDepth, tapUv).r;
            // Prevent sharp foreground from bleeding onto blurred background (and vice-versa on far CoC)
            float depthOk = nearCoc > farCoc
              ? 1.0
              : smoothstep(-0.00018, 0.00004, tapD - rawDepth + 0.00008);
            float w = mix(0.25, 1.0, depthOk);
            float tapAo = tapD >= 0.99992 ? 1.0 : mix(1.0, texture2D(tAo, tapUv).r, uAoIntensity);
            dofSum += texture2D(tDiffuse, tapUv).rgb * tapAo * w;
            dofW += w;
          }
          color = mix(color, dofSum / dofW, clamp(coc * 0.88, 0.0, 0.92));
        }
      }

      // --- 2. CAMERA-VELOCITY REPROJECTION + PARALLAX SPEED MOTION BLUR ---
      vec2 motionVec = vec2(0.0);
      if (uMotionStrength > 0.005) {
        vec4 prevClip = uPrevViewProj * vec4(worldPos, 1.0);
        if (prevClip.w > 0.05) {
          vec2 prevUv = (prevClip.xy / prevClip.w) * 0.5 + 0.5;
          vec2 reprojVel = (vUv - prevUv) * (isSky ? 0.14 : 0.42);
          motionVec += reprojVel * uMotionStrength;
        }

        // Subtle forward-parallax speed streak on close rushing geometry & screen edges (center aiming zone stays 100% clear)
        vec2 centered = vUv - vec2(0.5, 0.47);
        float edgeR = length(centered);
        float radialMask = smoothstep(0.24, 0.78, edgeR);
        float proximityBoost = isSky ? 0.06 : (0.28 + 0.72 * (1.0 - smoothstep(4.0, 42.0, linearDepth)));
        motionVec += centered * (uSpeedNorm * uSpeedNorm * 0.0145 * radialMask * proximityBoost * uMotionBlurScale);

        motionVec *= bikeProtect;
        float vLen = length(motionVec);
        float maxBlur = 0.022 * max(0.35, uMotionBlurScale);
        if (vLen > maxBlur) {
          motionVec *= maxBlur / vLen;
          vLen = maxBlur;
        }

        if (vLen > 0.00085) {
          float jitter = ignHash(gl_FragCoord.xy + vec2(uFrameSeed * 11.3, 19.1)) - 0.5;
          vec3 mbSum = color * 1.35;
          float mbW = 1.35;
          for (int i = 1; i <= 5; i++) {
            float t = (float(i) + jitter * 0.65) / 5.5 - 0.5;
            vec2 sUv = clamp(vUv + motionVec * t * 1.75, vec2(0.001), vec2(0.999));
            float sDepth = texture2D(tDepth, sUv).r;
            // Soft depth-discontinuity guard so bike silhouette never halos onto planks
            float dDiff = abs(sDepth - rawDepth);
            float w = 1.0 - smoothstep(0.0006, 0.0045, dDiff) * 0.65;
            float tapAo = sDepth >= 0.99992 ? 1.0 : mix(1.0, texture2D(tAo, sUv).r, uAoIntensity);
            mbSum += texture2D(tDiffuse, sUv).rgb * tapAo * w;
            mbW += w;
          }
          color = mbSum / mbW;
        }
      }

      // --- 3. SCREEN-SPACE VOLUMETRIC CANYON SUN SHAFTS (12-TAP TEMPORAL QUASI-BLUE-NOISE RAYMARCH) ---
      if (uSunShaftStrength > 0.004) {
        vec2 toSunUv = uSunScreenPos - vUv;
        float distToSun = length(toSunUv);
        vec2 rayStep = toSunUv * min(0.54 / max(distToSun, 0.15), 1.0) / 12.0;
        float dither = temporalBlueNoise(gl_FragCoord.xy, uFrameSeed);
        vec2 sampleUv = vUv + rayStep * dither;

        float shaftOcc = 0.0;
        float decay = 1.0;
        for (int i = 0; i < 12; i++) {
          if (sampleUv.x >= 0.0 && sampleUv.x <= 1.0 && sampleUv.y >= 0.0 && sampleUv.y <= 1.0) {
            float sd = texture2D(tDepth, sampleUv).r;
            // Sky gaps (sd ~ 1.0) & far backlit canyon openings emit sunlit atmospheric shafts
            float openSky = smoothstep(0.9988, 0.99985, sd);
            shaftOcc += openSky * decay;
          }
          sampleUv += rayStep;
          decay *= 0.885;
        }
        shaftOcc /= 6.6;

        float sunAlign = max(dot(viewRay, normalize(uSunDir)), 0.0);
        float scatterPhase = pow(sunAlign, 3.6) * 0.65 + pow(sunAlign, 12.0) * 0.48;
        // Paint volumetric shafts across the canyon cliffs & gorge without blowing out the open sky
        float depthWeight = isSky ? 0.06 : smoothstep(16.0, 210.0, linearDepth);
        vec3 shaftCol = uSunShaftColor * shaftOcc * scatterPhase * depthWeight * uSunShaftStrength;
        color += shaftCol;
      }

      gl_FragColor = vec4(max(color, vec3(0.0)), baseSample.a);
    }
  `,
};

/**
 * Final LDR Cinematic Grade, Subtle Speed Edge Dispersion, Vignette, Film Grain & Damage Pulse.
 */
const CanyonGradeVignetteShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uSpeedNorm: { value: 0 },
    uDamageFlash: { value: 0 },
    uGrainSeed: { value: 0 },
    uShockCenter: { value: new THREE.Vector2(0.5, 0.5) },
    uShockProgress: { value: 0 },
    uShockStrength: { value: 0 },
    uAspect: { value: 1.6 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uSpeedNorm;
    uniform float uDamageFlash;
    uniform float uGrainSeed;
    uniform vec2 uShockCenter;
    uniform float uShockProgress;
    uniform float uShockStrength;
    uniform float uAspect;
    varying vec2 vUv;

    float filmHash(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    void main() {
      vec2 sampleUv = vUv;
      float shockChroma = 0.0;
      float shockFlash = 0.0;

      // Screen-space radial concussion shockwave ripple + warm blast exposure punch on barrel detonations
      if (uShockStrength > 0.002) {
        vec2 delta = vUv - uShockCenter;
        vec2 aspectDelta = vec2(delta.x * uAspect, delta.y);
        float sd = length(aspectDelta);
        float ringR = uShockProgress * 1.35;
        float distFromRing = sd - ringR;
        float envelope = exp(-(distFromRing * distFromRing) / 0.0065);
        float wave = sin(distFromRing * 34.0) * envelope;
        float decay = pow(1.0 - uShockProgress, 1.25) * uShockStrength;

        vec2 dirUv = sd > 0.0005 ? (delta / sd) : vec2(0.0);
        sampleUv = clamp(vUv + dirUv * (wave * 0.026 * decay), vec2(0.001), vec2(0.999));
        shockChroma = envelope * decay * 0.011;
        // Brief warm fiery flash radiating from blast epicenter during first 35% of wave
        float epicenter = exp(-sd * sd * 3.5);
        shockFlash = (1.0 - smoothstep(0.0, 0.42, uShockProgress)) * uShockStrength * (0.14 + epicenter * 0.24);
      }

      vec2 centered = sampleUv - 0.5;
      float r = length(centered);

      // Micro optical lens chromatic dispersion at outer edges at high speed + shockwave prismatic split
      float caAmt = smoothstep(0.36, 0.92, r) * (0.0005 + uSpeedNorm * uSpeedNorm * 0.0024) + shockChroma;
      vec2 caOff = centered * caAmt;
      vec3 col;
      col.r = texture2D(tDiffuse, clamp(sampleUv + caOff, 0.001, 0.999)).r;
      col.g = texture2D(tDiffuse, sampleUv).g;
      col.b = texture2D(tDiffuse, clamp(sampleUv - caOff, 0.001, 0.999)).b;

      if (shockFlash > 0.001) {
        col += vec3(1.0, 0.62, 0.24) * shockFlash;
      }

      // Subtle desert cinematic split-toning: cool slate-blue lift in deep shadows, warm golden-ochre in sunlit highlights
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      float shadowW = 1.0 - smoothstep(0.04, 0.42, luma);
      float highW = smoothstep(0.45, 0.92, luma);
      col += vec3(-0.006, 0.002, 0.015) * shadowW;
      col += vec3(0.016, 0.007, -0.009) * highW;

      // Gentle filmic S-curve micro-contrast & natural vibrance (preserves desert sandstone hue)
      vec3 sCurve = col * col * (3.0 - 2.0 * col);
      col = mix(col, sCurve, 0.16);
      float satLuma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(satLuma), col, 1.05);

      // Speed-reactive optical vignette
      float vig = smoothstep(0.44, 0.96, r) * (0.17 + uSpeedNorm * 0.21);
      col *= (1.0 - vig);

      // Subtle natural optical film grain breaks 8-bit sky/haze banding
      float grain = (filmHash(gl_FragCoord.xy + vec2(uGrainSeed * 17.3, uGrainSeed * 31.7)) - 0.5) * 0.010;
      col = clamp(col + grain, 0.0, 1.0);

      if (uDamageFlash > 0.001) {
        float edge = smoothstep(0.28, 0.78, r);
        col = mix(col, vec3(0.88, 0.14, 0.08), edge * uDamageFlash * 0.72);
      }

      gl_FragColor = vec4(col, 1.0);
    }
  `,
};

export interface SceneDepthState {
  depthTexture: THREE.Texture | null;
  prevViewProj: THREE.Matrix4;
  near: number;
  far: number;
}

export interface PostPipeline {
  isSoftware: boolean;
  setLighting: (
    sunDirection: THREE.Vector3,
    shaftColor: THREE.Color,
    shaftScale?: number,
    heatShimmer?: number
  ) => void;
  setBlurSettings: (motionBlurIntensity: number, depthBlurIntensity: number) => void;
  triggerShockwave: (worldPos: THREE.Vector3, strength?: number) => void;
  setEffects: (
    speedNorm: number,
    damageFlash: number,
    bikeWorldPos?: THREE.Vector3,
    isFirstPerson?: boolean,
    dt?: number
  ) => void;
  getSceneDepthState: () => SceneDepthState | null;
  resize: (width: number, height: number, pixelRatio: number) => void;
  forceDirectRender: () => void;
  render: () => void;
  dispose: () => void;
}

export function detectSoftwareWebGL(renderer: THREE.WebGLRenderer): boolean {
  try {
    const gl = renderer.getContext();
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const rendererStr = dbg
      ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '')
      : String(gl.getParameter(gl.RENDERER) || '');
    return /swiftshader|llvmpipe|software|mesa offscreen/i.test(rendererStr);
  } catch {
    return false;
  }
}

export function createPostProcessing(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  isSoftware: boolean,
  sunDirection?: THREE.Vector3
): PostPipeline {
  if (isSoftware) {
    return {
      isSoftware: true,
      setLighting() {},
      setBlurSettings() {},
      triggerShockwave() {},
      setEffects() {},
      getSceneDepthState() {
        return null;
      },
      resize() {},
      forceDirectRender() {},
      render() {
        renderer.render(scene, camera);
      },
      dispose() {},
    };
  }

  const width = window.innerWidth;
  const height = window.innerHeight;
  const pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
  const effW = Math.max(1, Math.floor(width * pixelRatio));
  const effH = Math.max(1, Math.floor(height * pixelRatio));

  // Dedicated 4x MSAA target ONLY for the primary 3D geometry render pass (1 single MSAA resolve/frame)
  const msaaSceneTarget = new THREE.WebGLRenderTarget(effW, effH, {
    type: THREE.HalfFloatType,
    depthBuffer: true,
    stencilBuffer: false,
    samples: 4,
  });

  // Non-MSAA, depthless HalfFloat ping-pong targets for fullscreen post-processing passes
  const composerTarget = new THREE.WebGLRenderTarget(effW, effH, {
    type: THREE.HalfFloatType,
    depthBuffer: false,
    stencilBuffer: false,
  });

  const composer = new EffectComposer(renderer, composerTarget);
  composer.setPixelRatio(pixelRatio);
  composer.setSize(width, height);

  const msaaScenePass = new MsaaSceneRenderPass(scene, camera, msaaSceneTarget);
  composer.addPass(msaaScenePass);

  // Near-field Ground-Truth Ambient Occlusion:
  // - Full-res 24-bit Depth + 8-bit Normal G-buffer (shared cleanly with Motion Blur, DoF & Sun Shafts)
  // - 0.6x resolution GTAO horizon search + bilateral Poisson denoise (~2.8x faster AO shading)
  // - OUTPUT.Off + fused directly into CanyonDepthCinematicShader (eliminates 2 fullscreen passes & sky bleed)
  // - Early-exit visibility pruning skips hidden chunks, transparent FX/water/decals & alpha-cutout foliage cards
  const AO_RES_SCALE = 0.6;
  const gtaoPass = new GTAOPass(scene, camera, effW, effH);
  gtaoPass.output = GTAOPass.OUTPUT.Off;
  gtaoPass.needsSwap = false;

  const gtaoInternal = gtaoPass as unknown as {
    width: number;
    height: number;
    normalRenderTarget?: THREE.WebGLRenderTarget;
    gtaoRenderTarget: THREE.WebGLRenderTarget;
    pdRenderTarget: THREE.WebGLRenderTarget;
    gtaoMaterial: THREE.ShaderMaterial;
    pdMaterial: THREE.ShaderMaterial;
    camera: THREE.Camera;
    scene: THREE.Scene;
    _visibilityCache: THREE.Object3D[];
    _overrideVisibility: () => void;
    setSize: (w: number, h: number) => void;
  };
  if (gtaoInternal.normalRenderTarget) {
    gtaoInternal.normalRenderTarget.texture.type = THREE.UnsignedByteType;
  }
  gtaoInternal._overrideVisibility = function () {
    collectGtaoHiddenObjects(this.scene, this._visibilityCache);
  };
  gtaoInternal.setSize = function (fullW: number, fullH: number) {
    const gw = Math.max(1, Math.floor(fullW));
    const gh = Math.max(1, Math.floor(fullH));
    const aoW = Math.max(1, Math.round(gw * AO_RES_SCALE));
    const aoH = Math.max(1, Math.round(gh * AO_RES_SCALE));
    this.width = gw;
    this.height = gh;
    if (this.normalRenderTarget) this.normalRenderTarget.setSize(gw, gh);
    this.gtaoRenderTarget.setSize(aoW, aoH);
    this.pdRenderTarget.setSize(aoW, aoH);
    this.gtaoMaterial.uniforms.resolution.value.set(aoW, aoH);
    this.gtaoMaterial.uniforms.cameraProjectionMatrix.value.copy(this.camera.projectionMatrix);
    this.gtaoMaterial.uniforms.cameraProjectionMatrixInverse.value.copy(this.camera.projectionMatrixInverse);
    this.pdMaterial.uniforms.resolution.value.set(aoW, aoH);
    this.pdMaterial.uniforms.cameraProjectionMatrixInverse.value.copy(this.camera.projectionMatrixInverse);
  };
  gtaoPass.setSize(effW, effH);

  gtaoPass.updateGtaoMaterial({
    radius: 1.25,
    distanceExponent: 1.2,
    thickness: 1.3,
    scale: 1.0,
    samples: 10,
    distanceFallOff: 1.0,
  });
  gtaoPass.updatePdMaterial({
    lumaPhi: 10,
    depthPhi: 2,
    normalPhi: 3,
    radius: 4,
    rings: 2,
    samples: 10,
  });
  composer.addPass(gtaoPass);

  // Unified HDR depth-driven GTAO composite, Motion Blur, subtle DoF & volumetric sun shafts
  // Empty textureID keeps tDiffuse bound directly to the resolved 4x MSAA scene color buffer
  const depthCinematicPass = new ShaderPass(CanyonDepthCinematicShader, '');
  depthCinematicPass.uniforms.tDiffuse.value = msaaSceneTarget.texture;
  depthCinematicPass.uniforms.tDepth.value = gtaoPass.depthTexture;
  depthCinematicPass.uniforms.tAo.value = gtaoPass.gtaoMap;
  depthCinematicPass.uniforms.uAoIntensity.value = 0.66;
  depthCinematicPass.uniforms.uResolution.value.set(effW, effH);
  if (sunDirection) {
    depthCinematicPass.uniforms.uSunDir.value.copy(sunDirection).normalize();
  }
  composer.addPass(depthCinematicPass);

  // Crisp golden-hour bloom (sun disc, chrome/river glints, brake light, muzzle flashes & explosions — never washes out sky)
  const bloomPass = new UnrealBloomPass(
    new THREE.Vector2(width, height),
    0.16,
    0.46,
    0.92
  );
  composer.addPass(bloomPass);

  composer.addPass(new OutputPass());

  const gradePass = new ShaderPass(CanyonGradeVignetteShader);
  composer.addPass(gradePass);

  const aoClipBox = new THREE.Box3();
  const aoHalfExtent = new THREE.Vector3(68, 68, 68);
  const currViewProj = new THREE.Matrix4();
  const prevViewProj = new THREE.Matrix4();
  const invViewProj = new THREE.Matrix4();
  const sunWorldTarget = new THREE.Vector3();
  const sunNdc = new THREE.Vector3();
  const shockNdc = new THREE.Vector3();
  const camForward = new THREE.Vector3();
  const sunDirRef = sunDirection ? sunDirection.clone().normalize() : new THREE.Vector3(0.56, 0.36, -0.74).normalize();
  let sunShaftScaleRef = 1.0;

  let shockActive = false;
  let shockProgress = 0;
  let shockStrength = 0;
  let motionBlurScaleRef = 1.0;
  let depthBlurScaleRef = 1.0;
  gradePass.uniforms.uAspect.value = width / Math.max(1, height);

  let hasPrevMatrix = false;
  let frameCounter = 0;
  let directFallback = false;

  return {
    isSoftware: false,
    setLighting(
      nextSunDir: THREE.Vector3,
      shaftColor: THREE.Color,
      shaftScale = 1.0,
      heatShimmer = 0.0
    ) {
      sunDirRef.copy(nextSunDir).normalize();
      sunShaftScaleRef = Math.max(0, shaftScale);
      depthCinematicPass.uniforms.uSunDir.value.copy(sunDirRef);
      depthCinematicPass.uniforms.uSunShaftColor.value.copy(shaftColor);
      depthCinematicPass.uniforms.uHeatShimmer.value = THREE.MathUtils.clamp(heatShimmer, 0, 1.5);
    },
    setBlurSettings(motionBlurIntensity: number, depthBlurIntensity: number) {
      motionBlurScaleRef = THREE.MathUtils.clamp(motionBlurIntensity, 0, 2);
      depthBlurScaleRef = THREE.MathUtils.clamp(depthBlurIntensity, 0, 2);
      depthCinematicPass.uniforms.uMotionBlurScale.value = motionBlurScaleRef;
      depthCinematicPass.uniforms.uDepthBlurStrength.value = depthBlurScaleRef;
      if (motionBlurScaleRef <= 0.005) {
        depthCinematicPass.uniforms.uMotionStrength.value = 0.0;
      }
    },
    triggerShockwave(worldPos: THREE.Vector3, strength = 1.0) {
      if (directFallback) return;
      camera.updateMatrixWorld();
      shockNdc.copy(worldPos).project(camera);
      const onScreen = shockNdc.z >= -1 && shockNdc.z <= 1;
      const ux = onScreen ? THREE.MathUtils.clamp(shockNdc.x * 0.5 + 0.5, 0.08, 0.92) : 0.5;
      const uy = onScreen ? THREE.MathUtils.clamp(shockNdc.y * 0.5 + 0.5, 0.08, 0.92) : 0.5;
      gradePass.uniforms.uShockCenter.value.set(ux, uy);
      shockActive = true;
      shockProgress = 0;
      shockStrength = THREE.MathUtils.clamp(strength, 0.25, 1.25);
      gradePass.uniforms.uShockProgress.value = 0;
      gradePass.uniforms.uShockStrength.value = shockStrength;
    },
    setEffects(
      speedNorm: number,
      damageFlash: number,
      bikeWorldPos?: THREE.Vector3,
      isFirstPerson = false,
      dt = 0.016
    ) {
      if (!directFallback) {
        const clampedSpeed = THREE.MathUtils.clamp(speedNorm, 0, 1);
        gradePass.uniforms.uSpeedNorm.value = clampedSpeed;
        gradePass.uniforms.uDamageFlash.value = damageFlash;
        if (shockActive) {
          shockProgress += dt / 0.48;
          if (shockProgress >= 1.0) {
            shockActive = false;
            shockProgress = 0;
            shockStrength = 0;
            gradePass.uniforms.uShockStrength.value = 0;
          } else {
            gradePass.uniforms.uShockProgress.value = shockProgress;
            gradePass.uniforms.uShockStrength.value = shockStrength;
          }
        }
        depthCinematicPass.uniforms.uSpeedNorm.value = clampedSpeed;
        depthCinematicPass.uniforms.uTime.value += dt;
        depthCinematicPass.uniforms.uMotionBlurScale.value = motionBlurScaleRef;
        depthCinematicPass.uniforms.uDepthBlurStrength.value = depthBlurScaleRef;
        depthCinematicPass.uniforms.uMotionStrength.value =
          motionBlurScaleRef <= 0.005
            ? 0.0
            : (clampedSpeed > 0.04 ? 0.35 + clampedSpeed * 0.65 : 0.0) * motionBlurScaleRef;
        depthCinematicPass.uniforms.uIsFirstPerson.value = isFirstPerson ? 1.0 : 0.0;
        if (bikeWorldPos) {
          // Center bike protection ellipsoid around rider & chassis (above tire/plank contact)
          depthCinematicPass.uniforms.uBikeCenter.value.set(
            bikeWorldPos.x,
            bikeWorldPos.y + 0.98,
            bikeWorldPos.z
          );
        }
      }
    },
    getSceneDepthState(): SceneDepthState | null {
      if (directFallback || !hasPrevMatrix || !gtaoPass.depthTexture) return null;
      return {
        depthTexture: gtaoPass.depthTexture,
        prevViewProj,
        near: camera.near,
        far: camera.far,
      };
    },
    resize(w: number, h: number, pr: number) {
      if (!directFallback) {
        composer.setPixelRatio(pr);
        composer.setSize(w, h);
        bloomPass.resolution.set(w, h);
        gradePass.uniforms.uAspect.value = w / Math.max(1, h);
        depthCinematicPass.uniforms.uResolution.value.set(
          Math.max(1, Math.floor(w * pr)),
          Math.max(1, Math.floor(h * pr))
        );
        hasPrevMatrix = false;
      }
    },
    forceDirectRender() {
      directFallback = true;
    },
    render() {
      if (directFallback) {
        renderer.render(scene, camera);
      } else {
        aoClipBox.min.copy(camera.position).sub(aoHalfExtent);
        aoClipBox.max.copy(camera.position).add(aoHalfExtent);
        gtaoPass.setSceneClipBox(aoClipBox);

        // Update view-projection & reprojection matrices for velocity motion blur + DoF
        camera.updateMatrixWorld();
        currViewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
        invViewProj.copy(currViewProj).invert();
        if (!hasPrevMatrix) {
          prevViewProj.copy(currViewProj);
          hasPrevMatrix = true;
        }

        depthCinematicPass.uniforms.tDiffuse.value = msaaSceneTarget.texture;
        depthCinematicPass.uniforms.tDepth.value = gtaoPass.depthTexture;
        depthCinematicPass.uniforms.tAo.value = gtaoPass.gtaoMap;
        depthCinematicPass.uniforms.uInvViewProj.value.copy(invViewProj);
        depthCinematicPass.uniforms.uPrevViewProj.value.copy(prevViewProj);
        depthCinematicPass.uniforms.uCamPos.value.copy(camera.position);

        // Project sun direction to screen UV for volumetric crepuscular rays
        camera.getWorldDirection(camForward);
        const sunFacing = camForward.dot(sunDirRef);
        if (sunFacing > 0.05) {
          sunWorldTarget.copy(camera.position).addScaledVector(sunDirRef, 4000);
          sunNdc.copy(sunWorldTarget).project(camera);
          depthCinematicPass.uniforms.uSunScreenPos.value.set(
            sunNdc.x * 0.5 + 0.5,
            sunNdc.y * 0.5 + 0.5
          );
          depthCinematicPass.uniforms.uSunShaftStrength.value =
            THREE.MathUtils.smoothstep(sunFacing, 0.05, 0.55) * 0.16 * sunShaftScaleRef;
        } else {
          depthCinematicPass.uniforms.uSunShaftStrength.value = 0.0;
        }

        frameCounter = (frameCounter + 1) % 1024;
        depthCinematicPass.uniforms.uFrameSeed.value = frameCounter;
        gradePass.uniforms.uGrainSeed.value = frameCounter;

        composer.render();

        prevViewProj.copy(currViewProj);
      }
    },
    dispose() {
      msaaSceneTarget.dispose();
      composerTarget.dispose();
      gtaoPass.dispose();
      depthCinematicPass.dispose();
      bloomPass.dispose();
      gradePass.dispose();
      composer.dispose();
    },
  };
}
