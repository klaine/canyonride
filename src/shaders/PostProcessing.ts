import * as THREE from 'three';
import type { DustVolume } from '../entities/moments/Moment';
import type { CanyonShaderUniforms } from './CanyonRockMaterial';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { FullScreenQuad, Pass } from 'three/examples/jsm/postprocessing/Pass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { VolumetricFogPass } from './VolumetricFogPass';
import { EyeAdaptationPass, getTaaJitterNdc, TaaResolvePass } from './TemporalAAPass';
import { SsgiPass } from './SsgiPass';
import { DEFAULT_GRAPHICS_SETTINGS, type GraphicsSettings } from '../core/GraphicsSettings';
import type { GpuProfiler } from '../debug/GpuProfiler';

/**
 * Renders the 3D scene once into a dedicated 4x MSAA HalfFloat render target so downstream
 * fullscreen post-processing passes run on lightweight 1x (non-MSAA, depthless) ping-pong buffers
 * without triggering redundant per-pass MSAA resolves.
 */
class MsaaSceneRenderPass extends Pass {
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  readonly target: THREE.WebGLRenderTarget;
  jitterX = 0;
  jitterY = 0;

  constructor(scene: THREE.Scene, camera: THREE.PerspectiveCamera, target: THREE.WebGLRenderTarget) {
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
    const pEl = this.camera.projectionMatrix.elements;
    const orig8 = pEl[8];
    const orig9 = pEl[9];
    pEl[8] = orig8 + this.jitterX;
    pEl[9] = orig9 + this.jitterY;
    try {
      renderer.autoClear = false;
      renderer.setRenderTarget(this.target);
      renderer.clear(true, true, false);
      renderer.render(this.scene, this.camera);
    } finally {
      pEl[8] = orig8;
      pEl[9] = orig9;
      renderer.autoClear = oldAutoClear;
    }
  }
}

/**
 * Renders the active player vehicle & rider into a 4x MSAA coverage mask (Helmet Cam only),
 * depth-tested against the resolved scene depth so occluded parts are rejected while MSAA
 * silhouette edges match the primary 4x MSAA color buffer subsample-for-subsample.
 */
class BikeMaskPass extends Pass {
  readonly target: THREE.WebGLRenderTarget;
  jitterX = 0;
  jitterY = 0;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly material: THREE.ShaderMaterial;
  private readonly emptyGroup = new THREE.Group();
  private readonly savedClearColor = new THREE.Color();
  private readonly savedMeshes: THREE.Mesh[] = [];
  private readonly savedMaterials: (THREE.Material | THREE.Material[])[] = [];
  private readonly hiddenObjects: THREE.Object3D[] = [];

  constructor(
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    depthTexture: THREE.DepthTexture,
    width: number,
    height: number
  ) {
    super();
    this.scene = scene;
    this.camera = camera;
    this.needsSwap = false;
    this.enabled = false;
    this.target = new THREE.WebGLRenderTarget(Math.max(1, width), Math.max(1, height), {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
      samples: 4,
    });
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        tSceneDepth: { value: depthTexture },
        uCamNear: { value: camera.near },
        uCamFar: { value: camera.far },
      },
      vertexShader: /* glsl */ `
        void main() {
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform highp sampler2D tSceneDepth;
        uniform float uCamNear;
        uniform float uCamFar;

        float linearizeDepth(float d) {
          return (uCamNear * uCamFar) / max(1e-4, uCamFar - d * (uCamFar - uCamNear));
        }

        void main() {
          ivec2 size = textureSize(tSceneDepth, 0);
          ivec2 coord = clamp(ivec2(gl_FragCoord.xy), ivec2(0), size - 1);
          float sceneD = texelFetch(tSceneDepth, coord, 0).r;
          float sceneZ = linearizeDepth(sceneD);
          float fragZ = linearizeDepth(gl_FragCoord.z);
          // Discard only when genuinely occluded by closer world geometry; keep bike/rider
          // pixels and MSAA boundary pixels where resolved scene depth picked the farther background.
          if (fragZ > sceneZ + max(0.06, sceneZ * 0.08)) discard;
          gl_FragColor = vec4(1.0, 1.0, 1.0, 1.0);
        }
      `,
      side: THREE.DoubleSide,
      blending: THREE.NoBlending,
      depthTest: false,
      depthWrite: false,
    });
  }

  override setSize(width: number, height: number): void {
    this.target.setSize(Math.max(1, Math.floor(width)), Math.max(1, Math.floor(height)));
  }

  private isMaskExcludedMaterial(mat: THREE.Material | THREE.Material[]): boolean {
    if (Array.isArray(mat)) {
      return mat.every((m) => m.transparent || m.depthWrite === false);
    }
    return mat.transparent || mat.depthWrite === false;
  }

  override render(renderer: THREE.WebGLRenderer): void {
    const oldAutoClear = renderer.autoClear;
    renderer.getClearColor(this.savedClearColor);
    const oldClearAlpha = renderer.getClearAlpha();
    const pEl = this.camera.projectionMatrix.elements;
    const orig8 = pEl[8];
    const orig9 = pEl[9];

    this.material.uniforms.uCamNear.value = this.camera.near;
    this.material.uniforms.uCamFar.value = this.camera.far;
    pEl[8] = orig8 + this.jitterX;
    pEl[9] = orig9 + this.jitterY;

    this.savedMeshes.length = 0;
    this.savedMaterials.length = 0;
    this.hiddenObjects.length = 0;

    try {
      renderer.autoClear = false;
      renderer.setRenderTarget(this.target);
      renderer.setClearColor(0x000000, 0);
      renderer.clear(true, false, false);

      let drawn = false;
      const children = this.scene.children;
      for (let i = 0; i < children.length; i++) {
        const root = children[i];
        if (!root.visible || root.userData?.playerMaskUuid !== root.uuid) continue;

        root.traverseVisible((obj) => {
          if (obj instanceof THREE.Mesh) {
            if (this.isMaskExcludedMaterial(obj.material)) {
              this.hiddenObjects.push(obj);
              obj.visible = false;
            } else {
              this.savedMeshes.push(obj);
              this.savedMaterials.push(obj.material);
              obj.material = this.material;
            }
          }
        });

        renderer.render(root, this.camera);
        drawn = true;
      }

      if (!drawn) {
        // Ensure the cleared MSAA renderbuffer resolves into this.target.texture when nothing drew
        renderer.render(this.emptyGroup, this.camera);
      }
    } finally {
      for (let i = 0; i < this.savedMeshes.length; i++) {
        this.savedMeshes[i].material = this.savedMaterials[i];
      }
      for (let i = 0; i < this.hiddenObjects.length; i++) {
        this.hiddenObjects[i].visible = true;
      }
      this.savedMeshes.length = 0;
      this.savedMaterials.length = 0;
      this.hiddenObjects.length = 0;
      pEl[8] = orig8;
      pEl[9] = orig9;
      renderer.setClearColor(this.savedClearColor, oldClearAlpha);
      renderer.autoClear = oldAutoClear;
    }
  }

  override dispose(): void {
    this.target.dispose();
    this.material.dispose();
  }
}

/**
 * Rebuilds view-space normals from the resolved scene depth so GTAO never has to redraw the scene
 * into a separate normal G-buffer (that second scene traversal used to cost ~half the CPU frame).
 * Running once at AO resolution is also far cheaper than letting GTAO + its denoiser reconstruct
 * normals per tap.
 */
class DepthNormalPass extends Pass {
  readonly target: THREE.WebGLRenderTarget;
  resScale = 1.0;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly material: THREE.ShaderMaterial;
  private readonly quad: FullScreenQuad;

  constructor(camera: THREE.PerspectiveCamera, depthTexture: THREE.DepthTexture) {
    super();
    this.camera = camera;
    this.needsSwap = false;
    this.target = new THREE.WebGLRenderTarget(1, 1, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: false,
    });
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        tDepth: { value: depthTexture },
        uProjInverse: { value: new THREE.Matrix4() },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform highp sampler2D tDepth;
        uniform mat4 uProjInverse;
        varying vec2 vUv;

        float depthAt(ivec2 p, ivec2 maxP) {
          return texelFetch(tDepth, clamp(p, ivec2(0), maxP), 0).r;
        }
        vec3 viewPos(vec2 uv, float d) {
          vec4 v = uProjInverse * vec4(vec3(uv, d) * 2.0 - 1.0, 1.0);
          return v.xyz / v.w;
        }

        void main() {
          ivec2 size = textureSize(tDepth, 0);
          ivec2 maxP = size - 1;
          vec2 px = 1.0 / vec2(size);
          ivec2 p = ivec2(vUv * vec2(size));
          vec2 uv = (vec2(p) + 0.5) * px;

          float c = depthAt(p, maxP);
          if (c >= 1.0) {
            gl_FragColor = vec4(0.5, 0.5, 1.0, 1.0);
            return;
          }
          float l1 = depthAt(p - ivec2(1, 0), maxP);
          float l2 = depthAt(p - ivec2(2, 0), maxP);
          float r1 = depthAt(p + ivec2(1, 0), maxP);
          float r2 = depthAt(p + ivec2(2, 0), maxP);
          float b1 = depthAt(p - ivec2(0, 1), maxP);
          float b2 = depthAt(p - ivec2(0, 2), maxP);
          float t1 = depthAt(p + ivec2(0, 1), maxP);
          float t2 = depthAt(p + ivec2(0, 2), maxP);

          // Differentiate toward whichever neighbour lies on the same surface so silhouettes stay crisp
          vec3 ce = viewPos(uv, c);
          vec3 dx = abs(2.0 * l1 - l2 - c) < abs(2.0 * r1 - r2 - c)
            ? ce - viewPos(uv - vec2(px.x, 0.0), l1)
            : viewPos(uv + vec2(px.x, 0.0), r1) - ce;
          vec3 dy = abs(2.0 * b1 - b2 - c) < abs(2.0 * t1 - t2 - c)
            ? ce - viewPos(uv - vec2(0.0, px.y), b1)
            : viewPos(uv + vec2(0.0, px.y), t1) - ce;
          gl_FragColor = vec4(normalize(cross(dx, dy)) * 0.5 + 0.5, 1.0);
        }
      `,
      blending: THREE.NoBlending,
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new FullScreenQuad(this.material);
  }

  override setSize(width: number, height: number): void {
    this.target.setSize(
      Math.max(1, Math.round(width * this.resScale)),
      Math.max(1, Math.round(height * this.resScale))
    );
  }

  override render(renderer: THREE.WebGLRenderer): void {
    this.material.uniforms.uProjInverse.value.copy(this.camera.projectionMatrixInverse);
    renderer.setRenderTarget(this.target);
    this.quad.render(renderer);
  }

  override dispose(): void {
    this.target.dispose();
    this.material.dispose();
    this.quad.dispose();
  }
}

/**
 * Unified HDR Depth-Aware Cinematic Pass (runs in linear HDR right after GTAO and before Bloom):
 * 1. Camera-velocity reprojection motion blur (protected around the bike/rider ellipsoid so bike stays crisp
 *    while bridge planks, railings & close cliff rock streak naturally with parallax).
 * 2. Subtle near-foreground (<3.8m) Depth of Field, plus optional far-horizon blur above 100% slider strength.
 * 3. Jittered screen-space volumetric sun shafts (crepuscular rays) pouring past canyon rims & bridge towers.
 */
const CanyonDepthCinematicShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    tDepth: { value: null as THREE.Texture | null },
    tAo: { value: null as THREE.Texture | null },
    tSsgi: { value: null as THREE.Texture | null },
    tNormal: { value: null as THREE.Texture | null },
    tVolumetric: { value: null as THREE.Texture | null },
    tExposure: { value: null as THREE.Texture | null },
    tBikeMask: { value: null as THREE.Texture | null },
    uAoIntensity: { value: 0.68 },
    uSsgiIntensity: { value: 0.42 },
    uVolumetricEnabled: { value: 1.0 },
    uSsrEnabled: { value: 1.0 },
    uWetness: { value: 0.0 },
    uContactShadowStrength: { value: 0.56 },
    uResolution: { value: new THREE.Vector2(1280, 720) },
    uViewProj: { value: new THREE.Matrix4() },
    uInvViewProj: { value: new THREE.Matrix4() },
    uPrevViewProj: { value: new THREE.Matrix4() },
    uCamNear: { value: 0.25 },
    uCamFar: { value: 11000.0 },
    uCamPos: { value: new THREE.Vector3() },
    uBikeCenter: { value: new THREE.Vector3() },
    uSunDir: { value: new THREE.Vector3(0.56, 0.36, -0.74).normalize() },
    uSunScreenPos: { value: new THREE.Vector2(0.75, 0.82) },
    uSunShaftStrength: { value: 0.0 },
    uSunShaftColor: { value: new THREE.Color(1.0, 0.78, 0.48) },
    uSpeedNorm: { value: 0.0 },
    uMotionStrength: { value: 0.0 },
    uVelocityScale: { value: 1.0 },
    uMotionBlurScale: { value: 1.7 },
    uRadialStreakScale: { value: 1.0 },
    uDepthBlurStrength: { value: 1.7 },
    uIsFirstPerson: { value: 0.0 },
    uFrameSeed: { value: 0.0 },
    uTime: { value: 0.0 },
    uHeatShimmer: { value: 0.0 },
    uDustAxis: { value: new THREE.Vector3(0, 0, -1) },
    uDustFront: { value: 0.0 },
    uDustDepth: { value: 0.0 },
    uDustOpacity: { value: 0.0 },
    uDustColor: { value: new THREE.Color(0.5, 0.34, 0.2) },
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
    uniform sampler2D tSsgi;
    uniform sampler2D tNormal;
    uniform sampler2D tVolumetric;
    uniform sampler2D tExposure;
    uniform sampler2D tBikeMask;
    uniform float uAoIntensity;
    uniform float uSsgiIntensity;
    uniform float uVolumetricEnabled;
    uniform float uSsrEnabled;
    uniform float uWetness;
    uniform float uContactShadowStrength;
    uniform vec2 uResolution;
    uniform mat4 uViewProj;
    uniform mat4 uInvViewProj;
    uniform mat4 uPrevViewProj;
    uniform float uCamNear;
    uniform float uCamFar;
    uniform vec3 uCamPos;
    uniform vec3 uBikeCenter;
    uniform vec3 uSunDir;
    uniform vec2 uSunScreenPos;
    uniform float uSunShaftStrength;
    uniform vec3 uSunShaftColor;
    uniform float uSpeedNorm;
    uniform float uMotionStrength;
    uniform float uVelocityScale;
    uniform float uMotionBlurScale;
    uniform float uRadialStreakScale;
    uniform float uDepthBlurStrength;
    uniform float uIsFirstPerson;
    uniform float uFrameSeed;
    uniform float uTime;
    uniform float uHeatShimmer;
    uniform vec3 uDustAxis;
    uniform float uDustFront;
    uniform float uDustDepth;
    uniform float uDustOpacity;
    uniform vec3 uDustColor;
    varying vec2 vUv;

    float dustHash(vec3 p) {
      p = fract(p * vec3(0.1031, 0.1030, 0.0973));
      p += dot(p, p.yxz + 33.33);
      return fract((p.x + p.y) * p.z);
    }
    float dustNoise(vec3 p) {
      vec3 i = floor(p);
      vec3 f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      return mix(
        mix(mix(dustHash(i), dustHash(i + vec3(1, 0, 0)), f.x), mix(dustHash(i + vec3(0, 1, 0)), dustHash(i + vec3(1, 1, 0)), f.x), f.y),
        mix(mix(dustHash(i + vec3(0, 0, 1)), dustHash(i + vec3(1, 0, 1)), f.x), mix(dustHash(i + vec3(0, 1, 1)), dustHash(i + vec3(1, 1, 1)), f.x), f.y),
        f.z
      );
    }

    /**
     * Blowing dust between two planes across the canyon. The near face billows and leans back with height,
     * so it reads as a rolling wall from outside and as streaming murk from within.
     */
    vec3 applyDustWall(vec3 color, vec3 ray, float dist) {
      float along = dot(ray, uDustAxis);
      float camAt = dot(uCamPos, uDustAxis) - uDustFront;
      float safeAlong = abs(along) < 1e-3 ? 1e-3 : along;
      float a = -camAt / safeAlong;
      float b = (uDustDepth - camAt) / safeAlong;
      float tIn = max(0.0, min(a, b));
      float tOut = min(dist, max(a, b));
      if (tOut <= tIn) return color;

      float outsideMix = 1.0 - smoothstep(-28.0, 8.0, camAt);
      vec3 entry = uCamPos + ray * tIn;
      vec3 drift = vec3(uTime * 1.6, -uTime * 2.6, uTime * 1.1);
      float billow = dustNoise(entry * 0.028 + drift * 0.10) * 0.60 + dustNoise(entry * 0.075 + drift * 0.22) * 0.28 + dustNoise(entry * 0.19 + drift * 0.4) * 0.12;
      if (outsideMix > 0.0) {
        // Hollows between the billows sit deeper; the crest leans back and thins out
        float height = max(0.0, entry.y - uCamPos.y);
        tIn += outsideMix * ((1.0 - billow) * 34.0 + height * height * 0.0035);
      }
      float depthIn = max(0.0, tOut - tIn);
      float streaks = 0.75 + 0.5 * dustNoise(vec3(ray.xy * 5.0, 0.0) + vec3(uTime * 3.2, uTime * 0.5, uTime * 0.9));
      float density = mix(0.030 * streaks, 0.06, outsideMix) * mix(0.35, 1.0, uDustOpacity);
      float amount = 1.0 - exp(-depthIn * density);
      float sunward = pow(max(0.0, dot(ray, normalize(uSunDir))), 3.0);
      float crest = mix(0.35, smoothstep(-10.0, 90.0, entry.y - uCamPos.y), outsideMix);
      float detail = mix(0.92 + 0.16 * streaks, mix(0.62, 1.18, billow), outsideMix);
      vec3 dust = uDustColor * (0.40 + 0.45 * crest + 0.55 * sunward) * detail;
      return mix(color, dust, min(amount, 0.985) * uDustOpacity);
    }

    float ignHash(vec2 p) {
      return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
    }

    // Spatio-temporal R2 / Golden-Ratio quasi-blue-noise sequence for band-free volumetric raymarching
    float temporalBlueNoise(vec2 pixelCoord, float frameIdx) {
      float spatial = fract(52.9829189 * fract(dot(pixelCoord, vec2(0.06711056, 0.00583715))));
      return fract(spatial + frameIdx * 0.61803398875);
    }

    float linearizeDepth(float d) {
      return (uCamNear * uCamFar) / max(1e-4, uCamFar - d * (uCamFar - uCamNear));
    }

    vec3 reconstructWorldPos(vec2 uv, float depthVal) {
      vec4 ndc = vec4(uv * 2.0 - 1.0, depthVal * 2.0 - 1.0, 1.0);
      vec4 worldH = uInvViewProj * ndc;
      return worldH.xyz / max(abs(worldH.w), 1e-5) * sign(worldH.w);
    }

    void main() {
      vec2 texel = 1.0 / max(uResolution, vec2(1.0));
      float rawDepth = texture2D(tDepth, vUv).r;
      float viewZ = linearizeDepth(rawDepth);
      // World-space sky check works identically in 3rd-person (near=0.25) AND Helmet Cam (near=0.06)!
      bool isSky = rawDepth >= 0.99999 || viewZ >= uCamFar * 0.85;

      // Subtle hot-desert mirage heat shimmer on distant terrain in dry hot biomes
      vec2 baseUv = vUv;
      if (uHeatShimmer > 0.01 && !isSky && viewZ > 45.0) {
        float shimMask = smoothstep(45.0, 260.0, viewZ) * (1.0 - smoothstep(0.55, 0.95, vUv.y));
        float wave = sin(vUv.y * 190.0 + uTime * 9.5 + sin(vUv.x * 42.0 - uTime * 3.1) * 2.0);
        baseUv = clamp(vUv + vec2(wave * 0.00055 * uHeatShimmer * shimMask, 0.0), vec2(0.001), vec2(0.999));
      }

      vec4 baseSample = texture2D(tDiffuse, baseUv);
      float peakLuma = max(baseSample.r, max(baseSample.g, baseSample.b));
      float rawAo = isSky ? 1.0 : mix(1.0, texture2D(tAo, baseUv).r, uAoIntensity);
      // Protect bright emissive/transparent VFX (explosions, sun shafts, sparks) from inheriting opaque background AO
      float centerAo = mix(rawAo, 1.0, smoothstep(1.0, 2.4, peakLuma));
      vec3 color = baseSample.rgb * centerAo;
      vec3 worldPos = reconstructWorldPos(vUv, rawDepth);
      vec3 toFrag = worldPos - uCamPos;
      float linearDepth = isSky ? 10500.0 : length(toFrag);
      vec3 viewRay = normalize(toFrag);

      // Protect the bike & rider body: in Helmet Cam use the pixel-perfect 4x MSAA mask
      // (covers handlebars, arms, revolver, fender & MSAA silhouette edges even against open sky);
      // in 3rd-person use a tight 3D ellipsoid centered on the rider/chassis above tire contact.
      float bikeProtect = 1.0;
      if (uIsFirstPerson > 0.5) {
        float fpBikeMask = smoothstep(0.02, 0.25, texture2D(tBikeMask, vUv).r);
        bikeProtect = 1.0 - fpBikeMask;
      } else if (!isSky) {
        vec3 rel = (worldPos - uBikeCenter) / vec3(1.15, 0.88, 1.35);
        bikeProtect = smoothstep(0.82, 1.38, length(rel));
      }

      // --- 0. SCREEN-SPACE CONTACT SHADOWS (8-step jittered depth march toward sun for micro-grounding) ---
      if (!isSky && uContactShadowStrength > 0.01 && linearDepth > 0.45 && linearDepth < 56.0 && peakLuma < 1.35) {
        float csDistFade = (1.0 - smoothstep(32.0, 56.0, linearDepth)) * smoothstep(0.45, 1.15, linearDepth);
        float csEmissiveGuard = 1.0 - smoothstep(0.85, 1.35, peakLuma);
        vec3 sunDirN = normalize(uSunDir);
        float maxRayLen = mix(0.32, 1.55, smoothstep(2.0, 38.0, linearDepth));
        float thickness = mix(0.055, 0.34, smoothstep(2.0, 40.0, linearDepth));
        float csJitter = temporalBlueNoise(gl_FragCoord.xy + vec2(37.0, 19.0), uFrameSeed);
        float csOcc = 0.0;
        for (int ci = 0; ci < 8; ci++) {
          float frac = (float(ci) + 0.35 + csJitter * 0.65) / 8.0;
          vec3 sampleW = worldPos + sunDirN * (frac * frac * maxRayLen + 0.03);
          vec4 sClip = uViewProj * vec4(sampleW, 1.0);
          if (sClip.w <= 0.1) continue;
          vec3 sNdc = sClip.xyz / sClip.w;
          vec2 sUv = sNdc.xy * 0.5 + 0.5;
          if (sUv.x < 0.002 || sUv.x > 0.998 || sUv.y < 0.002 || sUv.y > 0.998) break;
          float sDepth = texture2D(tDepth, sUv).r;
          float sampleSceneZ = linearizeDepth(sDepth);
          float rayZ = linearizeDepth(sNdc.z * 0.5 + 0.5);
          float deltaZ = rayZ - sampleSceneZ;
          if (deltaZ > 0.018 && deltaZ < thickness) {
            float hitW = (1.0 - frac * 0.65) * (1.0 - smoothstep(thickness * 0.55, thickness, deltaZ));
            csOcc = max(csOcc, hitW);
          }
        }
        color *= 1.0 - csOcc * uContactShadowStrength * csDistFade * csEmissiveGuard * 0.44;
      }

      // --- 0b. 1-BOUNCE COLORED CANYON SSGI (illuminates shadowed gorges, alcoves & overhangs with real wall bounce) ---
      if (!isSky && uSsgiIntensity > 0.01 && peakLuma < 1.6) {
        vec3 giBounce = max(texture2D(tSsgi, baseUv).rgb, vec3(0.0));
        // Concentrate radiosity inside shaded rock/trails while protecting bright direct sunlight from washing out
        float shadowBoost = mix(0.42, 0.10, smoothstep(0.16, 0.95, peakLuma));
        vec3 albedoTint = clamp(baseSample.rgb / max(peakLuma, 0.18), vec3(0.25), vec3(1.0));
        color += giBounce * albedoTint * (shadowBoost * uSsgiIntensity * centerAo);
      }

      // --- 0c. MONSOON RAIN PUDDLE SCREEN-SPACE REFLECTIONS (SSR) ---
      if (!isSky && uSsrEnabled > 0.5 && uWetness > 0.14 && linearDepth > 1.2 && linearDepth < 48.0 && bikeProtect > 0.5) {
        // Reconstruct world-up alignment from view normal via simple screen-space upward slope heuristic (flat ground)
        vec3 vN = normalize(texture2D(tNormal, baseUv).xyz * 2.0 - 1.0);
        // Flat rain-holding trail surfaces have upward-facing normals and sit lower in screen space
        float puddleMask = smoothstep(0.14, 0.65, uWetness) * (1.0 - smoothstep(26.0, 48.0, linearDepth)) * bikeProtect;
        // Match the trail puddle basin distribution from CanyonRockMaterial.ts
        float pNoise = dustNoise(vec3(worldPos.xz * 0.095 + vec2(3.7, 9.1), 0.5));
        float flatGround = smoothstep(0.50, 0.78, pNoise) * smoothstep(0.15, 0.55, vN.y) * (1.0 - smoothstep(0.55, 0.85, baseUv.y));
        float ssrWeight = puddleMask * flatGround;
        if (ssrWeight > 0.04) {
          vec3 reflW = normalize(reflect(viewRay, vec3(0.0, 1.0, 0.0)));
          if (reflW.y > 0.02) {
            float ssrJitter = temporalBlueNoise(gl_FragCoord.xy + vec2(11.0, 53.0), uFrameSeed);
            vec3 hitCol = vec3(0.0);
            float hitAlpha = 0.0;
            for (int ri = 0; ri < 10; ri++) {
              float rf = (float(ri) + 0.35 + ssrJitter * 0.65) / 10.0;
              vec3 rp = worldPos + reflW * (rf * rf * 26.0 + 0.25);
              vec4 rClip = uViewProj * vec4(rp, 1.0);
              if (rClip.w <= 0.1) break;
              vec3 rNdc = rClip.xyz / rClip.w;
              vec2 rUv = rNdc.xy * 0.5 + 0.5;
              if (rUv.x < 0.01 || rUv.x > 0.99 || rUv.y < 0.01 || rUv.y > 0.99) break;
              float rD = texture2D(tDepth, rUv).r;
              float rSceneZ = linearizeDepth(rD);
              float rRayZ = linearizeDepth(rNdc.z * 0.5 + 0.5);
              if (rRayZ > rSceneZ + 0.05 && rRayZ < rSceneZ + 2.6) {
                float edgeFade = smoothstep(0.01, 0.10, rUv.x) * (1.0 - smoothstep(0.90, 0.99, rUv.x))
                               * smoothstep(0.01, 0.10, rUv.y) * (1.0 - smoothstep(0.90, 0.99, rUv.y));
                hitCol = min(texture2D(tDiffuse, rUv).rgb, vec3(2.2));
                hitAlpha = edgeFade;
                break;
              }
            }
            if (hitAlpha > 0.01) {
              float fres = 0.04 + 0.96 * pow(1.0 - clamp(-viewRay.y, 0.0, 1.0), 4.0);
              color = mix(color, hitCol, clamp(ssrWeight * hitAlpha * fres * 0.72, 0.0, 0.62));
            }
          }
        }
      }

      // --- 1. CONFIGURABLE DEPTH BLUR / DEPTH OF FIELD ---
      // Calibrated so slider 100% => uDepthBlurStrength = 1.7, and slider 200% => uDepthBlurStrength = 3.4 (2x).
      // Up to 100% only the near foreground softens: a real wide lens keeps canyon vistas sharp to the horizon.
      // Past 100% far blur fades in as a deliberate stylistic effect.
      if (uDepthBlurStrength > 0.005) {
        float extraDof = max(0.0, uDepthBlurStrength - 1.0);
        float nearStart = 3.6 + extraDof * 1.1;
        float farStart = max(85.0, 260.0 - extraDof * 105.0);
        float farEnd = max(310.0, 1100.0 - extraDof * 420.0);
        float nearCoc = isSky ? 0.0 : smoothstep(nearStart, 1.0, linearDepth) * (1.0 - uIsFirstPerson * 0.45);
        float farBlur = clamp((uDepthBlurStrength - 1.7) / 1.7, 0.0, 1.0);
        float farCoc = farBlur * smoothstep(farStart, farEnd, linearDepth) * min(0.62 + extraDof * 0.34, 1.06);
        float coc = max(nearCoc * 0.95, farCoc) * bikeProtect * min(uDepthBlurStrength, 2.08);

        if (coc > 0.03) {
          float radiusPx = coc * (2.55 + extraDof * 1.05);
          float angle0 = ignHash(gl_FragCoord.xy + vec2(uFrameSeed * 7.1, 3.7)) * 6.2831853;
          vec3 dofSum = color;
          float dofW = 1.0;

          // 8-tap rotated golden-angle bokeh disc (smooth up through 200% max blur) with depth-leak guard
          for (int i = 0; i < 8; i++) {
            float ang = angle0 + float(i) * 2.39996323;
            float rad = (i < 4 ? 0.56 : 1.0) * radiusPx;
            vec2 tapUv = clamp(vUv + vec2(cos(ang), sin(ang)) * texel * rad, vec2(0.001), vec2(0.999));
            float tapD = texture2D(tDepth, tapUv).r;
            float tapLinZ = linearizeDepth(tapD);
            bool tapSky = tapD >= 0.99999 || tapLinZ >= uCamFar * 0.85;
            // Relative metric depth-leak guard (consistent across all camera near planes & distances!)
            float relZ = (tapLinZ - viewZ) / max(viewZ, 1.0);
            float depthOk = nearCoc > farCoc
              ? 1.0
              : smoothstep(-0.18, 0.04, relZ + 0.06);
            float tapBike = uIsFirstPerson > 0.5
              ? smoothstep(0.02, 0.25, texture2D(tBikeMask, tapUv).r)
              : 0.0;
            float w = mix(0.25, 1.0, depthOk) * (1.0 - tapBike);
            float tapAo = tapSky ? 1.0 : centerAo;
            dofSum += texture2D(tDiffuse, tapUv).rgb * tapAo * w;
            dofW += w;
          }
          color = mix(color, dofSum / dofW, clamp(coc * 0.88, 0.0, 0.95));
        }
      }

      // --- 2. CAMERA-VELOCITY REPROJECTION + PARALLAX SPEED MOTION BLUR ---
      vec2 motionVec = vec2(0.0);
      if (uMotionStrength > 0.005) {
        vec4 prevClip = uPrevViewProj * vec4(worldPos, 1.0);
        if (prevClip.w > 0.05) {
          vec2 prevUv = (prevClip.xy / prevClip.w) * 0.5 + 0.5;
          // uVelocityScale normalizes per-frame camera displacement to a fixed 60 Hz reference so blur
          // strength never pulses with frame-rate swings (e.g. heavier vistas opening up after turns)
          vec2 reprojVel = (vUv - prevUv) * (isSky ? 0.14 : 0.42) * uVelocityScale;
          motionVec += reprojVel * uMotionStrength;
        }

        // Subtle forward-parallax speed streak on close rushing geometry & screen edges in forward-facing chase/helmet views
        if (uRadialStreakScale > 0.005) {
          vec2 centered = vUv - vec2(0.5, 0.47);
          float edgeR = length(centered);
          float radialMask = smoothstep(0.24, 0.78, edgeR);
          float proximityBoost = isSky ? 0.06 : (0.28 + 0.72 * (1.0 - smoothstep(4.0, 42.0, linearDepth)));
          motionVec += centered * (uSpeedNorm * uSpeedNorm * 0.0145 * radialMask * proximityBoost * uMotionBlurScale * uRadialStreakScale);
        }

        motionVec *= bikeProtect;
        float vLen = length(motionVec);
        float maxBlur = 0.022 * max(0.35, uMotionBlurScale);
        if (vLen > maxBlur) {
          motionVec *= maxBlur / vLen;
          vLen = maxBlur;
        }

        // Soft fade-in instead of a hard on/off threshold so blur never pops between frames
        float mbFade = smoothstep(0.00025, 0.0013, vLen);
        if (mbFade > 0.001) {
          float jitter = ignHash(gl_FragCoord.xy + vec2(uFrameSeed * 11.3, 19.1)) - 0.5;
          vec3 mbSum = color * 1.35;
          float mbW = 1.35;
          for (int i = 1; i <= 7; i++) {
            float t = (float(i) + jitter * 0.65) / 7.5 - 0.5;
            vec2 sUv = clamp(vUv + motionVec * t * 1.75, vec2(0.001), vec2(0.999));
            float sDepth = texture2D(tDepth, sUv).r;
            float sLinZ = linearizeDepth(sDepth);
            bool sSky = sDepth >= 0.99999 || sLinZ >= uCamFar * 0.85;
            // Soft metric depth-discontinuity guard + exact Helmet Cam bike/rider mask so silhouette never halos
            float relDiff = abs(sLinZ - viewZ) / max(viewZ, 1.0);
            float sBike = uIsFirstPerson > 0.5
              ? smoothstep(0.02, 0.25, texture2D(tBikeMask, sUv).r)
              : 0.0;
            float w = (1.0 - smoothstep(0.12, 0.55, relDiff) * 0.65) * (1.0 - sBike);
            float tapAo = sSky ? 1.0 : centerAo;
            mbSum += texture2D(tDiffuse, sUv).rgb * tapAo * w;
            mbW += w;
          }
          color = mix(color, mbSum / mbW, mbFade);
        }
      }

      // --- 3. 3D SHADOW-COUPLED VOLUMETRIC FOG & GOD-RAYS + SUBTLE HORIZON CREPUSCULAR GLARE ---
      if (uVolumetricEnabled > 0.5) {
        vec4 vol = texture2D(tVolumetric, baseUv);
        // Apply volumetric transmittance gently on non-sky geometry, then add 3D shadowed scattering beams!
        float transWeight = isSky ? 1.0 : mix(1.0, vol.a, 0.45);
        color = color * transWeight + vol.rgb;
      }
      if (uVolumetricEnabled > 0.5 && uSunShaftStrength > 0.004) {
        vec2 toSunUv = uSunScreenPos - vUv;
        float distToSun = length(toSunUv);
        vec2 rayStep = toSunUv * min(0.54 / max(distToSun, 0.15), 1.0) / 5.0;
        float dither = temporalBlueNoise(gl_FragCoord.xy, uFrameSeed);
        vec2 sampleUv = vUv + rayStep * dither;

        float shaftOcc = 0.0;
        float decay = 1.0;
        for (int i = 0; i < 5; i++) {
          if (sampleUv.x >= 0.0 && sampleUv.x <= 1.0 && sampleUv.y >= 0.0 && sampleUv.y <= 1.0) {
            float sd = texture2D(tDepth, sampleUv).r;
            float sLin = linearizeDepth(sd);
            float openSky = sd >= 0.99999 ? 1.0 : smoothstep(1400.0, 3200.0, sLin);
            shaftOcc += openSky * decay;
          }
          sampleUv += rayStep;
          decay *= 0.78;
        }
        shaftOcc /= 3.4;

        float sunAlign = max(dot(viewRay, normalize(uSunDir)), 0.0);
        float scatterPhase = pow(sunAlign, 4.2) * 0.55 + pow(sunAlign, 14.0) * 0.45;
        float depthWeight = isSky ? 0.04 : smoothstep(22.0, 240.0, linearDepth);
        vec3 shaftCol = uSunShaftColor * shaftOcc * scatterPhase * depthWeight * (uSunShaftStrength * 0.55);
        color += shaftCol;
      }

      if (uDustDepth > 0.0 && uDustOpacity > 0.001) color = applyDustWall(color, viewRay, linearDepth);

      // --- 4. GPU EYE ADAPTATION (SMOOTH IRIS AUTO-EXPOSURE FOR TUNNELS, CAVES & SUNLIT EXITS) ---
      float eyeGain = texture2D(tExposure, vec2(0.5)).r;
      if (eyeGain > 0.1) {
        color *= eyeGain;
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
    uExposure: { value: 1.0 },
    uTexelSize: { value: new THREE.Vector2(1 / 1280, 1 / 720) },
    uSharpenStrength: { value: 1.0 },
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
    uniform float uExposure;
    uniform vec2 uTexelSize;
    uniform float uSharpenStrength;
    uniform float uSpeedNorm;
    uniform float uDamageFlash;
    uniform float uGrainSeed;
    uniform vec2 uShockCenter;
    uniform float uShockProgress;
    uniform float uShockStrength;
    uniform float uAspect;
    varying vec2 vUv;

    vec3 neutralToneMapSRGB(vec3 hdr) {
      const float startCompression = 0.8 - 0.04;
      const float desaturation = 0.15;
      vec3 color = max(hdr * uExposure, vec3(0.0));
      float x = min(color.r, min(color.g, color.b));
      float offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
      color -= offset;
      float peak = max(color.r, max(color.g, color.b));
      if (peak >= startCompression) {
        float d = 1.0 - startCompression;
        float newPeak = 1.0 - d * d / (peak + d - startCompression);
        color *= newPeak / peak;
        float g = 1.0 - 1.0 / (desaturation * (peak - newPeak) + 1.0);
        color = mix(color, vec3(newPeak), g);
      }
      color = clamp(color, 0.0, 1.0);
      vec3 lo = color * 12.92;
      vec3 hi = 1.055 * pow(color, vec3(1.0 / 2.4)) - 0.055;
      return mix(lo, hi, step(vec3(0.0031308), color));
    }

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
      // Fused Khronos PBR Neutral tone map + sRGB encoding (eliminates standalone OutputPass full-res blit)
      vec3 col;
      col.r = neutralToneMapSRGB(texture2D(tDiffuse, clamp(sampleUv + caOff, 0.001, 0.999)).rgb).r;
      col.g = neutralToneMapSRGB(texture2D(tDiffuse, sampleUv).rgb).g;
      col.b = neutralToneMapSRGB(texture2D(tDiffuse, clamp(sampleUv - caOff, 0.001, 0.999)).rgb).b;

      // Contrast-Adaptive Sharpening (FidelityFX CAS 5-tap): restores fine rock, gravel, plank & decal detail with zero edge ringing
      if (uSharpenStrength > 0.005) {
        vec3 sN = neutralToneMapSRGB(texture2D(tDiffuse, clamp(sampleUv + vec2(0.0, -uTexelSize.y), 0.001, 0.999)).rgb);
        vec3 sS = neutralToneMapSRGB(texture2D(tDiffuse, clamp(sampleUv + vec2(0.0,  uTexelSize.y), 0.001, 0.999)).rgb);
        vec3 sW = neutralToneMapSRGB(texture2D(tDiffuse, clamp(sampleUv + vec2(-uTexelSize.x, 0.0), 0.001, 0.999)).rgb);
        vec3 sE = neutralToneMapSRGB(texture2D(tDiffuse, clamp(sampleUv + vec2( uTexelSize.x, 0.0), 0.001, 0.999)).rgb);
        vec3 mn = min(col, min(min(sN, sS), min(sW, sE)));
        vec3 mx = max(col, max(max(sN, sS), max(sW, sE)));
        vec3 amp = sqrt(clamp(min(mn, 2.0 - mx) / max(mx, vec3(1e-4)), 0.0, 1.0));
        float peak = mix(-0.125, -0.19, clamp(uSharpenStrength, 0.0, 1.0)) * clamp(uSharpenStrength, 0.0, 1.0);
        vec3 weight = amp * peak;
        col = clamp((col + (sN + sS + sW + sE) * weight) / (1.0 + 4.0 * weight), 0.0, 1.0);
      }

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
  colorTexture: THREE.Texture | null;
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
    heatShimmer?: number,
    dustIntensity?: number
  ) => void;
  setBlurSettings: (motionBlurIntensity: number, depthBlurIntensity: number) => void;
  setGraphicsSettings: (settings: GraphicsSettings) => void;
  triggerShockwave: (worldPos: THREE.Vector3, strength?: number) => void;
  /** Resets TAA history & snaps GPU eye adaptation (call on world reload, respawn, or teleport). */
  resetTemporal: () => void;
  /** Draws a wall of blowing dust across the canyon (see DustWall.ts), or clears it. */
  setDust: (volume: DustVolume | null, color?: THREE.Color) => void;
  setEffects: (
    speedNorm: number,
    damageFlash: number,
    bikeWorldPos?: THREE.Vector3,
    isFirstPerson?: boolean,
    dt?: number,
    radialStreakScale?: number
  ) => void;
  getSceneDepthState: () => SceneDepthState | null;
  resize: (width: number, height: number, pixelRatio: number) => void;
  forceDirectRender: () => void;
  render: () => void;
  /** Dev harness: lets a GPU profiling run time each pass separately (see `GpuProfiler`). */
  instrument: (profiler: GpuProfiler) => void;
  dispose: () => void;
}

/** `?msaa=0|2|4` pins the scene's MSAA sample count, for comparing cost and image quality on a given GPU. */
const MSAA_URL_OVERRIDE: number | null = (() => {
  const raw = new URLSearchParams(window.location.search).get('msaa');
  return raw === '0' || raw === '2' || raw === '4' ? Number(raw) : null;
})();

/**
 * The scene keeps 4x MSAA even with TAA on. The TAA resolve deliberately keeps little history on the bike and on
 * fast-moving pixels (it reprojects with the camera only), so MSAA is what anti-aliases those.
 *
 * Measured on a Radeon RX 6800 at 2560x1440, Ultra, same paused frame:
 * - GPU frame time: 4x 10.9 ms, 2x 11.2 ms, 0x 9.9 ms. So 0x saves about 9%, and 2x saves nothing.
 * - Frame-to-frame flicker around the bike (pixels whose luma deviates by more than 12/255): 9.6% at 4x, 16.6% at 0x.
 * Dropping MSAA is therefore not free; revisit only together with proper motion handling for the bike in TAA.
 */
function sceneSamplesFor(_settings: GraphicsSettings): number {
  return MSAA_URL_OVERRIDE ?? 4;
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
  sunDirection?: THREE.Vector3,
  isMobileLite = false,
  canyonUniforms?: CanyonShaderUniforms
): PostPipeline {
  if (isSoftware || isMobileLite) {
    let savedFogColor: THREE.Color | null = null;
    let savedFogDensity = 0;
    return {
      isSoftware,
      setLighting() {},
      setBlurSettings() {},
      setGraphicsSettings() {},
      triggerShockwave() {},
      resetTemporal() {},
      setDust(volume, color) {
        if (scene.fog instanceof THREE.FogExp2) {
          if (volume && volume.opacity > 0.01) {
            if (!savedFogColor) {
              savedFogColor = scene.fog.color.clone();
              savedFogDensity = scene.fog.density;
            }
            const t = THREE.MathUtils.clamp(volume.opacity * 0.78, 0, 0.85);
            if (color) scene.fog.color.copy(savedFogColor).lerp(color, t);
            scene.fog.density = savedFogDensity + t * 0.018;
          } else if (savedFogColor) {
            scene.fog.color.copy(savedFogColor);
            scene.fog.density = savedFogDensity;
            savedFogColor = null;
          }
        }
      },
      setEffects() {},
      getSceneDepthState() {
        return null;
      },
      resize() {},
      forceDirectRender() {},
      instrument() {},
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

  // Dedicated 4x MSAA target ONLY for the primary 3D geometry render pass (1 single MSAA resolve/frame).
  // Its depth resolves alongside color into sceneDepthTexture, which feeds GTAO, Motion Blur, DoF, Sun Shafts
  // and (one frame later) the river's depth-coupled shoreline, so the scene is only ever drawn once.
  const sceneDepthTexture = new THREE.DepthTexture(effW, effH, THREE.UnsignedIntType);
  const msaaSceneTarget = new THREE.WebGLRenderTarget(effW, effH, {
    type: THREE.HalfFloatType,
    depthBuffer: true,
    stencilBuffer: false,
    samples: 4,
    depthTexture: sceneDepthTexture,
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

  const bikeMaskPass = new BikeMaskPass(scene, camera, sceneDepthTexture, effW, effH);
  composer.addPass(bikeMaskPass);

  const depthNormalPass = new DepthNormalPass(camera, sceneDepthTexture);
  depthNormalPass.setSize(effW, effH);
  composer.addPass(depthNormalPass);

  // Near-field Ground-Truth Ambient Occlusion:
  // - Reads the main pass's resolved depth + normals rebuilt from it (no second scene draw)
  // - Half-resolution GTAO horizon search + bilateral Poisson denoise
  // - OUTPUT.Off + fused directly into CanyonDepthCinematicShader (eliminates 2 fullscreen passes & sky bleed)
  const gtaoPass = new GTAOPass(scene, camera, effW, effH, {
    depthTexture: sceneDepthTexture,
    normalTexture: depthNormalPass.target.texture,
  });
  gtaoPass.output = GTAOPass.OUTPUT.Off;
  gtaoPass.needsSwap = false;

  let aoResScale = 1.0;
  const setGtaoFullSize = gtaoPass.setSize.bind(gtaoPass);
  gtaoPass.setSize = (fullW: number, fullH: number) => {
    setGtaoFullSize(
      Math.max(1, Math.round(fullW * aoResScale)),
      Math.max(1, Math.round(fullH * aoResScale))
    );
  };
  gtaoPass.setSize(effW, effH);

  gtaoPass.updateGtaoMaterial({
    radius: 1.4,
    distanceExponent: 1.2,
    thickness: 1.35,
    scale: 1.0,
    samples: 12,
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

  // Temporally accumulated 1-bounce colored canyon SSGI pass
  const ssgiPass = new SsgiPass(
    camera,
    msaaSceneTarget.texture,
    sceneDepthTexture,
    depthNormalPass.target.texture
  );
  ssgiPass.setSize(effW, effH);
  composer.addPass(ssgiPass);

  // Half-resolution 3D shadow-coupled volumetric fog & god-rays pass (works from any camera angle!)
  const volumetricFogPass = new VolumetricFogPass(camera, sceneDepthTexture, canyonUniforms);
  volumetricFogPass.setSize(effW, effH);
  composer.addPass(volumetricFogPass);

  // Zero-stall GPU luminance eye adaptation (auto-exposure for dark tunnels, caves & sunlit exits)
  const eyeAdaptPass = new EyeAdaptationPass(msaaSceneTarget.texture);
  composer.addPass(eyeAdaptPass);

  // Unified HDR depth-driven GTAO, Contact Shadows, SSGI, Monsoon SSR, 3D Volumetric Fog, Motion Blur, DoF & Eye Adaptation
  // Empty textureID keeps tDiffuse bound directly to the resolved 4x MSAA scene color buffer
  const depthCinematicPass = new ShaderPass(CanyonDepthCinematicShader, '');
  depthCinematicPass.uniforms.tDiffuse.value = msaaSceneTarget.texture;
  depthCinematicPass.uniforms.tDepth.value = sceneDepthTexture;
  depthCinematicPass.uniforms.tAo.value = gtaoPass.gtaoMap;
  depthCinematicPass.uniforms.tNormal.value = depthNormalPass.target.texture;
  ssgiPass.bindOutputUniform(depthCinematicPass.uniforms.tSsgi);
  depthCinematicPass.uniforms.tVolumetric.value = volumetricFogPass.texture;
  eyeAdaptPass.bindOutputUniform(depthCinematicPass.uniforms.tExposure);
  depthCinematicPass.uniforms.tBikeMask.value = bikeMaskPass.target.texture;
  depthCinematicPass.uniforms.uAoIntensity.value = 0.68;
  depthCinematicPass.uniforms.uResolution.value.set(effW, effH);
  if (sunDirection) {
    depthCinematicPass.uniforms.uSunDir.value.copy(sunDirection).normalize();
  }
  composer.addPass(depthCinematicPass);

  // Linear-HDR Temporal Anti-Aliasing (TAA) with YCoCg variance clipping & Karis weighting
  const taaPass = new TaaResolvePass(sceneDepthTexture, effW, effH, bikeMaskPass.target.texture);
  composer.addPass(taaPass);

  // Restrained emissive-only bloom (sun disc, brake light, lanterns, muzzle flashes & explosions — never glints on sunlit metal or rock)
  const bloomPass = new UnrealBloomPass(
    new THREE.Vector2(effW, effH),
    0.09,
    0.36,
    1.18
  );
  composer.addPass(bloomPass);

  const gradePass = new ShaderPass(CanyonGradeVignetteShader);
  composer.addPass(gradePass);

  const aoClipBox = new THREE.Box3();
  let targetsDisposed = false;
  const disposeTargets = () => {
    if (targetsDisposed) return;
    targetsDisposed = true;
    sceneDepthTexture.dispose();
    msaaSceneTarget.dispose();
    composerTarget.dispose();
    bikeMaskPass.dispose();
    depthNormalPass.dispose();
    gtaoPass.dispose();
    ssgiPass.dispose();
    volumetricFogPass.dispose();
    eyeAdaptPass.dispose();
    depthCinematicPass.dispose();
    taaPass.dispose();
    bloomPass.dispose();
    gradePass.dispose();
    composer.dispose();
  };
  const aoHalfExtent = new THREE.Vector3(92, 92, 92);
  const currViewProj = new THREE.Matrix4();
  const prevViewProj = new THREE.Matrix4();
  const invViewProj = new THREE.Matrix4();
  const sunWorldTarget = new THREE.Vector3();
  const sunNdc = new THREE.Vector3();
  const shockNdc = new THREE.Vector3();
  const camForward = new THREE.Vector3();
  const sunDirRef = sunDirection ? sunDirection.clone().normalize() : new THREE.Vector3(0.56, 0.36, -0.74).normalize();
  let sunShaftScaleRef = 1.0;

  const BLUR_CALIBRATION_SCALE = 1.7;
  let shockActive = false;
  let shockProgress = 0;
  let shockStrength = 0;
  let motionBlurScaleRef = BLUR_CALIBRATION_SCALE;
  let depthBlurScaleRef = BLUR_CALIBRATION_SCALE;
  gradePass.uniforms.uAspect.value = width / Math.max(1, height);
  gradePass.uniforms.uTexelSize.value.set(1 / Math.max(1, effW), 1 / Math.max(1, effH));

  let hasPrevMatrix = false;
  let frameCounter = 0;
  let directFallback = false;
  let savedDirectFogColor: THREE.Color | null = null;
  let savedDirectFogDensity = 0;
  // Motion-blur temporal stability state
  let lastSimDt = 1 / 60;
  let motionStrengthSmoothed = 0;
  const prevCamPos = new THREE.Vector3();
  const prevCamQuat = new THREE.Quaternion();
  let curEffW = effW;
  let curEffH = effH;
  let curIsFirstPerson = false;
  let currentGfx: GraphicsSettings = { ...DEFAULT_GRAPHICS_SETTINGS };

  let sceneSamples = 4;
  const setSceneSamples = (samples: number) => {
    if (samples === sceneSamples) return;
    sceneSamples = samples;
    // A new sample count needs new GPU storage: dispose() drops it and three rebuilds it on the next render.
    // The bike mask must match the scene target sample for sample (see BikeMaskPass).
    msaaSceneTarget.samples = samples;
    msaaSceneTarget.dispose();
    bikeMaskPass.target.samples = samples;
    bikeMaskPass.target.dispose();
    hasPrevMatrix = false;
    ssgiPass.resetHistory();
    taaPass.resetHistory();
  };

  const applyGraphicsSettings = (next: GraphicsSettings) => {
    const prevSsgi = currentGfx.ssgi;
    const prevTaa = currentGfx.taa;
    currentGfx = { ...next };
    setSceneSamples(sceneSamplesFor(next));

    const gtaoOn = next.gtao !== 'off';
    // Half-res GTAO & DepthNormal cuts 75% of horizon/normal pixels on High/Ultra with TAA + denoise smoothing
    const nextAoScale = 0.5;
    const nextNormalScale = 0.5;

    depthNormalPass.enabled = gtaoOn || next.ssgi || next.reflections;
    gtaoPass.enabled = gtaoOn;
    ssgiPass.enabled = next.ssgi;
    volumetricFogPass.enabled = next.volumetricFog;
    taaPass.enabled = next.taa;
    bloomPass.enabled = gtaoOn || next.volumetricFog || next.taa;

    if (depthNormalPass.resScale !== nextNormalScale) {
      depthNormalPass.resScale = nextNormalScale;
      depthNormalPass.setSize(curEffW, curEffH);
    }
    if (aoResScale !== nextAoScale) {
      aoResScale = nextAoScale;
      gtaoPass.setSize(curEffW, curEffH);
    }

    depthCinematicPass.uniforms.uAoIntensity.value = gtaoOn ? 0.68 : 0.0;
    depthCinematicPass.uniforms.uSsgiIntensity.value = next.ssgi ? 0.42 : 0.0;
    depthCinematicPass.uniforms.uVolumetricEnabled.value = next.volumetricFog ? 1.0 : 0.0;
    depthCinematicPass.uniforms.uSsrEnabled.value = next.reflections ? 1.0 : 0.0;
    depthCinematicPass.uniforms.uContactShadowStrength.value = next.shadows === 'high' ? 0.56 : 0.0;
    gradePass.uniforms.uSharpenStrength.value =
      next.textures === 'ultra'
        ? next.taa
          ? 1.0
          : 0.85
        : next.textures === 'high'
          ? next.taa
            ? 0.45
            : 0.25
          : 0.0;

    if (next.ssgi && !prevSsgi) ssgiPass.resetHistory();
    if (next.taa && !prevTaa) taaPass.resetHistory();
    if (!next.taa) {
      msaaScenePass.jitterX = 0;
      msaaScenePass.jitterY = 0;
    }
  };

  return {
    isSoftware: false,
    setGraphicsSettings(settings: GraphicsSettings) {
      applyGraphicsSettings(settings);
    },
    setLighting(
      nextSunDir: THREE.Vector3,
      shaftColor: THREE.Color,
      shaftScale = 1.0,
      heatShimmer = 0.0,
      dustIntensity = 1.0
    ) {
      sunDirRef.copy(nextSunDir).normalize();
      sunShaftScaleRef = Math.max(0, shaftScale);
      depthCinematicPass.uniforms.uSunDir.value.copy(sunDirRef);
      depthCinematicPass.uniforms.uSunShaftColor.value.copy(shaftColor);
      depthCinematicPass.uniforms.uHeatShimmer.value = THREE.MathUtils.clamp(heatShimmer, 0, 1.5);
      // Slightly boost crevice AO under overcast/stormy/dusty skies for readable rocky depth
      const weatherAoBoost = shaftScale < 0.55 || dustIntensity > 1.3 ? 0.74 : 0.68;
      depthCinematicPass.uniforms.uAoIntensity.value = currentGfx.gtao !== 'off' ? weatherAoBoost : 0.0;
      volumetricFogPass.setAtmosphere(sunDirRef, shaftColor, sunShaftScaleRef, dustIntensity);
    },
    resetTemporal() {
      hasPrevMatrix = false;
      ssgiPass.resetHistory();
      taaPass.resetHistory();
      eyeAdaptPass.reset();
    },
    setBlurSettings(motionBlurIntensity: number, depthBlurIntensity: number) {
      // Slider 100% (1.0) maps to 1.7 (previous 170%), and slider 200% (2.0) maps to 3.4 (2x of new 100%)
      motionBlurScaleRef =
        THREE.MathUtils.clamp(motionBlurIntensity, 0, 2) * BLUR_CALIBRATION_SCALE;
      depthBlurScaleRef =
        THREE.MathUtils.clamp(depthBlurIntensity, 0, 2) * BLUR_CALIBRATION_SCALE;
      depthCinematicPass.uniforms.uMotionBlurScale.value = motionBlurScaleRef;
      depthCinematicPass.uniforms.uDepthBlurStrength.value = depthBlurScaleRef;
      if (motionBlurScaleRef <= 0.005) {
        depthCinematicPass.uniforms.uMotionStrength.value = 0.0;
        motionStrengthSmoothed = 0;
      }
    },
    setDust(volume: DustVolume | null, color?: THREE.Color) {
      if (directFallback) {
        if (scene.fog instanceof THREE.FogExp2) {
          if (volume && volume.opacity > 0.01) {
            if (!savedDirectFogColor) {
              savedDirectFogColor = scene.fog.color.clone();
              savedDirectFogDensity = scene.fog.density;
            }
            const t = THREE.MathUtils.clamp(volume.opacity * 0.78, 0, 0.85);
            if (color) scene.fog.color.copy(savedDirectFogColor).lerp(color, t);
            scene.fog.density = savedDirectFogDensity + t * 0.018;
          } else if (savedDirectFogColor) {
            scene.fog.color.copy(savedDirectFogColor);
            scene.fog.density = savedDirectFogDensity;
            savedDirectFogColor = null;
          }
        }
        return;
      }
      const u = depthCinematicPass.uniforms;
      u.uDustDepth.value = volume ? volume.depth : 0;
      u.uDustOpacity.value = volume ? volume.opacity : 0;
      if (!volume) return;
      u.uDustAxis.value.copy(volume.axis);
      u.uDustFront.value = volume.front;
      if (color) u.uDustColor.value.copy(color);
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
      dt = 0.016,
      radialStreakScale = 1.0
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
        depthCinematicPass.uniforms.uRadialStreakScale.value = THREE.MathUtils.clamp(
          radialStreakScale,
          0,
          1
        );
        depthCinematicPass.uniforms.uDepthBlurStrength.value = depthBlurScaleRef;
        const motionDampen = 0.45 + 0.55 * THREE.MathUtils.clamp(radialStreakScale, 0, 1);
        // Smooth speed gate (no hard 0 -> 35% jump) + exponential smoothing so strength never toggles
        const speedGate = THREE.MathUtils.smoothstep(clampedSpeed, 0.02, 0.1);
        const motionTarget =
          motionBlurScaleRef <= 0.005
            ? 0.0
            : speedGate * (0.35 + clampedSpeed * 0.65) * motionBlurScaleRef * motionDampen;
        const safeDt = THREE.MathUtils.clamp(dt, 0.001, 0.05);
        lastSimDt = safeDt;
        motionStrengthSmoothed +=
          (motionTarget - motionStrengthSmoothed) * (1 - Math.exp(-6.0 * safeDt));
        if (motionBlurScaleRef <= 0.005) motionStrengthSmoothed = 0;
        depthCinematicPass.uniforms.uMotionStrength.value = motionStrengthSmoothed;
        depthCinematicPass.uniforms.uIsFirstPerson.value = isFirstPerson ? 1.0 : 0.0;
        curIsFirstPerson = isFirstPerson;
        eyeAdaptPass.setDeltaTime(safeDt);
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
      if (directFallback || !hasPrevMatrix) return null;
      return {
        depthTexture: sceneDepthTexture,
        // Use pre-exposure scene target so RiverMesh SSR never double-applies Eye Adaptation exiting tunnels
        colorTexture: currentGfx.reflections ? msaaSceneTarget.texture : null,
        prevViewProj,
        near: camera.near,
        far: camera.far,
      };
    },
    resize(w: number, h: number, pr: number) {
      if (!directFallback) {
        composer.setPixelRatio(pr);
        composer.setSize(w, h);
        const pw = Math.max(1, Math.floor(w * pr));
        const ph = Math.max(1, Math.floor(h * pr));
        curEffW = pw;
        curEffH = ph;
        ssgiPass.setSize(pw, ph);
        volumetricFogPass.setSize(pw, ph);
        taaPass.setSize(pw, ph);
        bloomPass.resolution.set(pw, ph);
        gradePass.uniforms.uAspect.value = w / Math.max(1, h);
        gradePass.uniforms.uTexelSize.value.set(1 / Math.max(1, pw), 1 / Math.max(1, ph));
        depthCinematicPass.uniforms.uResolution.value.set(pw, ph);
        hasPrevMatrix = false;
        // Preserve iris exposure across Dynamic Resolution steps to prevent 1-frame exposure pop
      }
    },
    forceDirectRender() {
      if (!directFallback) {
        directFallback = true;
        disposeTargets();
      }
    },
    render() {
      if (directFallback) {
        renderer.render(scene, camera);
      } else {
        if (gtaoPass.enabled) {
          aoClipBox.min.copy(camera.position).sub(aoHalfExtent);
          aoClipBox.max.copy(camera.position).add(aoHalfExtent);
          gtaoPass.setSceneClipBox(aoClipBox);
        }

        // Update view-projection & reprojection matrices for velocity motion blur + DoF
        camera.updateMatrixWorld();
        currViewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
        invViewProj.copy(currViewProj).invert();
        if (!hasPrevMatrix) {
          prevViewProj.copy(currViewProj);
          prevCamPos.copy(camera.position);
          prevCamQuat.copy(camera.quaternion);
          hasPrevMatrix = true;
        }
        // Camera cut detection (mode switch, respawn, teleport): skip reprojection for this frame
        // so a hard cut never flashes a single frame of maximum smear.
        const camJump = camera.position.distanceTo(prevCamPos);
        const camTurn = camera.quaternion.angleTo(prevCamQuat);
        // Allow for the distance a fast bike (~45 m/s) legitimately covers in a slow frame
        if (camJump > 3.5 + 45 * lastSimDt || camTurn > 0.6) {
          prevViewProj.copy(currViewProj);
          ssgiPass.resetHistory();
          taaPass.resetHistory();
          eyeAdaptPass.reset();
        }
        prevCamPos.copy(camera.position);
        prevCamQuat.copy(camera.quaternion);
        depthCinematicPass.uniforms.uVelocityScale.value = THREE.MathUtils.clamp(
          1 / 60 / lastSimDt,
          0.3,
          3.0
        );

        frameCounter = (frameCounter + 1) % 1024;
        if (taaPass.enabled) {
          const [jx, jy] = getTaaJitterNdc(frameCounter, curEffW, curEffH);
          msaaScenePass.jitterX = jx;
          msaaScenePass.jitterY = jy;
        } else {
          msaaScenePass.jitterX = 0;
          msaaScenePass.jitterY = 0;
        }
        bikeMaskPass.enabled = curIsFirstPerson;
        bikeMaskPass.jitterX = msaaScenePass.jitterX;
        bikeMaskPass.jitterY = msaaScenePass.jitterY;

        if (ssgiPass.enabled) {
          ssgiPass.updateFrame(invViewProj, prevViewProj, frameCounter);
        }
        if (volumetricFogPass.enabled) {
          volumetricFogPass.updateFrame(invViewProj, depthCinematicPass.uniforms.uTime.value, frameCounter);
        }
        eyeAdaptPass.setSceneTexture(msaaSceneTarget.texture);

        depthCinematicPass.uniforms.tDiffuse.value = msaaSceneTarget.texture;
        depthCinematicPass.uniforms.tDepth.value = sceneDepthTexture;
        depthCinematicPass.uniforms.tAo.value = gtaoPass.gtaoMap;
        depthCinematicPass.uniforms.tNormal.value = depthNormalPass.target.texture;
        depthCinematicPass.uniforms.tVolumetric.value = volumetricFogPass.texture;
        depthCinematicPass.uniforms.tExposure.value = eyeAdaptPass.exposureTexture;
        depthCinematicPass.uniforms.tBikeMask.value = bikeMaskPass.target.texture;
        depthCinematicPass.uniforms.uWetness.value = canyonUniforms?.uWetness?.value ?? 0.0;
        depthCinematicPass.uniforms.uViewProj.value.copy(currViewProj);
        depthCinematicPass.uniforms.uInvViewProj.value.copy(invViewProj);
        depthCinematicPass.uniforms.uPrevViewProj.value.copy(prevViewProj);
        depthCinematicPass.uniforms.uCamNear.value = camera.near;
        depthCinematicPass.uniforms.uCamFar.value = camera.far;
        depthCinematicPass.uniforms.uCamPos.value.copy(camera.position);

        if (taaPass.enabled) {
          taaPass.updateFrame(
            invViewProj,
            prevViewProj,
            depthCinematicPass.uniforms.uBikeCenter.value,
            curIsFirstPerson
          );
        }

        // Project sun direction to screen UV for subtle horizon crepuscular glare
        if (volumetricFogPass.enabled) {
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
        } else {
          depthCinematicPass.uniforms.uSunShaftStrength.value = 0.0;
        }

        depthCinematicPass.uniforms.uFrameSeed.value = frameCounter;
        gradePass.uniforms.uGrainSeed.value = frameCounter;
        gradePass.uniforms.uExposure.value = renderer.toneMappingExposure;

        composer.render();

        // Update exposure texture reference after eyeAdaptPass flipped its ping-pong buffer
        depthCinematicPass.uniforms.tExposure.value = eyeAdaptPass.exposureTexture;
        prevViewProj.copy(currViewProj);
      }
    },
    instrument(profiler: GpuProfiler) {
      const passes: Array<[Pass, string]> = [
        [msaaScenePass, 'scene'],
        [bikeMaskPass, 'bike mask'],
        [depthNormalPass, 'depth-normal prepass'],
        [gtaoPass, 'GTAO + denoise'],
        [ssgiPass, 'SSGI'],
        [volumetricFogPass, 'volumetric fog'],
        [eyeAdaptPass, 'eye adaptation'],
        [depthCinematicPass, 'cinematic composite (AO, SSR, DoF, motion blur)'],
        [taaPass, 'TAA resolve'],
        [bloomPass, 'bloom'],
        [gradePass, 'tone map + grade + sharpen'],
      ];
      for (const [pass, label] of passes) profiler.wrap(pass, 'render', label);
    },
    dispose() {
      disposeTargets();
    },
  };
}
