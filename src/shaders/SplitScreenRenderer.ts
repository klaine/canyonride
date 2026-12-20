import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import type { ViewportRect } from '../core/InputManager';

export type SplitLayout = 'side' | 'stack';
export type SplitPlayerCount = 2 | 3 | 4;

export interface SplitViewportInput {
  camera: THREE.PerspectiveCamera;
  speedNorm: number;
  damageFlash: number;
  spinoutFlash: number;
  /** Called immediately before rendering this viewport (sets per-player LOD visibility, roofs, Helmet Cam, sky). */
  beforeRender: () => void;
  /** World position the sun shadow map is centred on for this pane (the pane's rider). */
  shadowFocus: THREE.Vector3;
}

/** A pane re-renders the sun shadow map when its rider is this far from the map's centre (frustum is about +/-44 m). */
const SHADOW_REFOCUS_DIST = 20;

/**
 * Lightweight 4x MSAA HDR Split-Screen Renderer for 2-to-4 player local split-screen.
 * Renders each player's camera into a single shared half-screen (2P) or quarter-screen (3P/4P)
 * 4x MSAA HalfFloat render target (~1x total screen pixels!) and blits each pane to its viewport
 * with Three.js Neutral tone mapping, sRGB output, speed vignette, and per-viewport damage / spinout edge flash.
 */
export class SplitScreenRenderer {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly useMsaaBlit: boolean;
  private target: THREE.WebGLRenderTarget | null = null;
  private readonly blitMat: THREE.ShaderMaterial;
  private readonly quad: FullScreenQuad;
  private readonly quadClearColor = new THREE.Color(0x120c09);
  private readonly prevClearColor = new THREE.Color();
  private readonly tmpPrevViewport = new THREE.Vector4();
  private readonly tmpPrevScissor = new THREE.Vector4();
  private readonly shadowCentre = new THREE.Vector3();
  private curW = 1;
  private curH = 1;
  private curPr = 1;
  private curPlayerCount: SplitPlayerCount = 2;
  private curLayout: SplitLayout = 'side';
  private cssVps: ViewportRect[] = [];

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    isSoftware: boolean,
    isMobileLite: boolean
  ) {
    this.renderer = renderer;
    this.scene = scene;
    this.useMsaaBlit = !isSoftware && !isMobileLite;

    this.blitMat = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null as THREE.Texture | null },
        uTexelSize: { value: new THREE.Vector2(1 / 640, 1 / 720) },
        uExposure: { value: 0.92 },
        uSpeedNorm: { value: 0 },
        uDamageFlash: { value: 0 },
        uSpinoutFlash: { value: 0 },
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
        uniform vec2 uTexelSize;
        uniform float uExposure;
        uniform float uSpeedNorm;
        uniform float uDamageFlash;
        uniform float uSpinoutFlash;
        varying vec2 vUv;

        // Khronos PBR Neutral tone mapping (matches renderer.toneMapping = THREE.NeutralToneMapping)
        vec3 neutralToneMapping(vec3 color) {
          const float startCompression = 0.8 - 0.04;
          const float desaturation = 0.15;
          color *= uExposure;
          float x = min(color.r, min(color.g, color.b));
          float offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
          color -= offset;
          float peak = max(color.r, max(color.g, color.b));
          if (peak < startCompression) return max(color, vec3(0.0));
          float d = 1.0 - startCompression;
          float newPeak = 1.0 - d * d / (peak + d - startCompression);
          color *= newPeak / peak;
          float g = 1.0 - 1.0 / (desaturation * (peak - newPeak) + 1.0);
          return max(mix(color, vec3(newPeak), g), vec3(0.0));
        }

        vec3 linearToSRGB(vec3 c) {
          vec3 lo = c * 12.92;
          vec3 hi = 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055;
          return mix(lo, hi, step(vec3(0.0031308), c));
        }

        void main() {
          vec2 centered = vUv - 0.5;
          float r = length(centered);
          vec3 hdr = texture2D(tDiffuse, vUv).rgb;
          vec3 col = linearToSRGB(clamp(neutralToneMapping(hdr), 0.0, 1.0));

          // Lightweight 5-tap CAS sharpening for crisp split-screen rock & trail detail
          vec3 sN = linearToSRGB(clamp(neutralToneMapping(texture2D(tDiffuse, clamp(vUv + vec2(0.0, -uTexelSize.y), 0.001, 0.999)).rgb), 0.0, 1.0));
          vec3 sS = linearToSRGB(clamp(neutralToneMapping(texture2D(tDiffuse, clamp(vUv + vec2(0.0,  uTexelSize.y), 0.001, 0.999)).rgb), 0.0, 1.0));
          vec3 sW = linearToSRGB(clamp(neutralToneMapping(texture2D(tDiffuse, clamp(vUv + vec2(-uTexelSize.x, 0.0), 0.001, 0.999)).rgb), 0.0, 1.0));
          vec3 sE = linearToSRGB(clamp(neutralToneMapping(texture2D(tDiffuse, clamp(vUv + vec2( uTexelSize.x, 0.0), 0.001, 0.999)).rgb), 0.0, 1.0));
          vec3 mn = min(col, min(min(sN, sS), min(sW, sE)));
          vec3 mx = max(col, max(max(sN, sS), max(sW, sE)));
          vec3 amp = sqrt(clamp(min(mn, 2.0 - mx) / max(mx, vec3(1e-4)), 0.0, 1.0));
          vec3 weight = amp * -0.135;
          col = clamp((col + (sN + sS + sW + sE) * weight) / (1.0 + 4.0 * weight), 0.0, 1.0);

          // Gentle desert cinematic split-tone & micro-contrast
          float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
          float shadowW = 1.0 - smoothstep(0.04, 0.42, luma);
          float highW = smoothstep(0.45, 0.92, luma);
          col += vec3(-0.005, 0.002, 0.013) * shadowW;
          col += vec3(0.014, 0.006, -0.008) * highW;

          // Speed-reactive optical vignette
          float vig = smoothstep(0.44, 0.96, r) * (0.14 + uSpeedNorm * 0.20);
          col *= (1.0 - vig);

          // Per-player damage & spinout flash
          if (uDamageFlash > 0.001) {
            float edge = smoothstep(0.28, 0.78, r);
            col = mix(col, vec3(0.88, 0.14, 0.08), edge * uDamageFlash * 0.72);
          }
          if (uSpinoutFlash > 0.001) {
            float edge = smoothstep(0.26, 0.76, r);
            col = mix(col, vec3(1.0, 0.72, 0.16), edge * uSpinoutFlash * 0.55);
          }

          gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
        }
      `,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.quad = new FullScreenQuad(this.blitMat);
  }

  /** Returns CSS-pixel viewport rects (top-left origin) for active players (2, 3, or 4). */
  static getCssViewports(
    width: number,
    height: number,
    playerCount: SplitPlayerCount,
    layout: SplitLayout
  ): ViewportRect[] {
    const w = Math.max(2, width);
    const h = Math.max(2, height);
    if (playerCount >= 3) {
      const halfW = Math.floor(w * 0.5);
      const halfH = Math.floor(h * 0.5);
      const vps: ViewportRect[] = [
        { x: 0, y: 0, width: halfW, height: halfH }, // P1: Top-Left
        { x: halfW, y: 0, width: w - halfW, height: halfH }, // P2: Top-Right
        { x: 0, y: halfH, width: halfW, height: h - halfH }, // P3: Bottom-Left
      ];
      if (playerCount === 4) {
        vps.push({ x: halfW, y: halfH, width: w - halfW, height: h - halfH }); // P4: Bottom-Right
      }
      return vps;
    }
    if (layout === 'stack') {
      const halfH = Math.floor(h * 0.5);
      return [
        { x: 0, y: 0, width: w, height: halfH },
        { x: 0, y: halfH, width: w, height: h - halfH },
      ];
    }
    const halfW = Math.floor(w * 0.5);
    return [
      { x: 0, y: 0, width: halfW, height: h },
      { x: halfW, y: 0, width: w - halfW, height: h },
    ];
  }

  resize(
    width: number,
    height: number,
    pixelRatio: number,
    playerCount: SplitPlayerCount,
    layout: SplitLayout
  ): void {
    this.curW = Math.max(2, width);
    this.curH = Math.max(2, height);
    this.curPr = Math.max(0.5, pixelRatio);
    this.curPlayerCount = playerCount;
    this.curLayout = layout;
    this.cssVps = SplitScreenRenderer.getCssViewports(this.curW, this.curH, playerCount, layout);
    if (!this.useMsaaBlit) return;

    const splitW = playerCount >= 3 || layout === 'side';
    const splitH = playerCount >= 3 || layout === 'stack';
    const vpW = Math.max(1, Math.floor(this.curW * (splitW ? 0.5 : 1.0) * this.curPr));
    const vpH = Math.max(1, Math.floor(this.curH * (splitH ? 0.5 : 1.0) * this.curPr));

    if (!this.target) {
      this.target = new THREE.WebGLRenderTarget(vpW, vpH, {
        type: THREE.HalfFloatType,
        depthBuffer: true,
        stencilBuffer: false,
        samples: 4,
      });
    } else if (this.target.width !== vpW || this.target.height !== vpH) {
      this.target.setSize(vpW, vpH);
    }
  }

  render(
    playerCount: SplitPlayerCount,
    layout: SplitLayout,
    viewports: readonly SplitViewportInput[]
  ): void {
    const w = window.innerWidth;
    const h = Math.max(1, window.innerHeight);
    const pr = this.renderer.getPixelRatio();
    if (
      this.cssVps.length === 0 ||
      Math.max(2, w) !== this.curW ||
      Math.max(2, h) !== this.curH ||
      Math.abs(pr - this.curPr) > 0.01 ||
      playerCount !== this.curPlayerCount ||
      layout !== this.curLayout
    ) {
      this.resize(w, h, pr, playerCount, layout);
    }

    const cssVps = this.cssVps;
    const count = Math.min(viewports.length, cssVps.length);

    const oldAutoClear = this.renderer.autoClear;
    const oldScissorTest = this.renderer.getScissorTest();
    const prevViewport = this.tmpPrevViewport;
    const prevScissor = this.tmpPrevScissor;
    const oldShadowAuto = this.renderer.shadowMap.autoUpdate;
    this.renderer.getViewport(prevViewport);
    this.renderer.getScissor(prevScissor);

    try {
      for (let i = 0; i < count; i++) {
        const item = viewports[i];
        const css = cssVps[i];
        const aspect = css.width / Math.max(1, css.height);
        if (Math.abs(item.camera.aspect - aspect) > 1e-4) {
          item.camera.aspect = aspect;
          item.camera.updateProjectionMatrix();
        }

        item.beforeRender();

        // WebGL viewport coordinates use bottom-left origin in CSS pixels (Three.js multiplies by pixelRatio internally)
        const glX = css.x;
        const glY = h - css.y - css.height;
        const glW = css.width;
        const glH = css.height;

        // Riders bunched together share one shadow map; a pane whose rider is away from it renders its own
        const refocus = i === 0 || item.shadowFocus.distanceToSquared(this.shadowCentre) > SHADOW_REFOCUS_DIST * SHADOW_REFOCUS_DIST;
        this.renderer.shadowMap.autoUpdate = oldShadowAuto && refocus;
        if (oldShadowAuto && refocus) this.shadowCentre.copy(item.shadowFocus);
        if (this.useMsaaBlit && this.target) {
          // 1. Render 3D scene into shared half/quarter-screen 4x MSAA HDR target
          this.renderer.setScissorTest(false);
          this.renderer.autoClear = true;
          this.renderer.setRenderTarget(this.target);
          this.renderer.clear(true, true, false);
          this.renderer.render(this.scene, item.camera);

          // 2. Blit tone-mapped & graded viewport onto its pane of the screen canvas
          this.renderer.setRenderTarget(null);
          this.renderer.autoClear = false;
          this.renderer.setViewport(glX, glY, glW, glH);
          this.renderer.setScissor(glX, glY, glW, glH);
          this.renderer.setScissorTest(true);

          this.blitMat.uniforms.tDiffuse.value = this.target.texture;
          this.blitMat.uniforms.uTexelSize.value.set(1 / Math.max(1, this.target.width), 1 / Math.max(1, this.target.height));
          this.blitMat.uniforms.uExposure.value = this.renderer.toneMappingExposure;
          this.blitMat.uniforms.uSpeedNorm.value = THREE.MathUtils.clamp(item.speedNorm, 0, 1);
          this.blitMat.uniforms.uDamageFlash.value = THREE.MathUtils.clamp(item.damageFlash, 0, 1);
          this.blitMat.uniforms.uSpinoutFlash.value = THREE.MathUtils.clamp(item.spinoutFlash, 0, 1);
          this.quad.render(this.renderer);
        } else {
          // Direct hardware-viewport render fallback for software WebGL / mobileLite
          this.renderer.setRenderTarget(null);
          this.renderer.autoClear = false;
          this.renderer.setViewport(glX, glY, glW, glH);
          this.renderer.setScissor(glX, glY, glW, glH);
          this.renderer.setScissorTest(true);
          this.renderer.clear(true, true, false);
          this.renderer.render(this.scene, item.camera);
        }
      }

      // In 3-player mode, clear the unused bottom-right quadrant cleanly behind the live standings panel
      if (playerCount === 3) {
        const halfW = Math.floor(w * 0.5);
        const halfH = Math.floor(h * 0.5);
        const brW = w - halfW;
        const brH = h - halfH;
        const prevAlpha = this.renderer.getClearAlpha();
        this.renderer.getClearColor(this.prevClearColor);
        this.renderer.setRenderTarget(null);
        this.renderer.setViewport(halfW, 0, brW, brH);
        this.renderer.setScissor(halfW, 0, brW, brH);
        this.renderer.setScissorTest(true);
        this.renderer.setClearColor(this.quadClearColor, 1);
        this.renderer.clear(true, true, false);
        this.renderer.setClearColor(this.prevClearColor, prevAlpha);
      }
    } finally {
      this.renderer.setRenderTarget(null);
      this.renderer.shadowMap.autoUpdate = oldShadowAuto;
      this.renderer.setScissorTest(oldScissorTest);
      this.renderer.setViewport(prevViewport);
      this.renderer.setScissor(prevScissor);
      this.renderer.autoClear = oldAutoClear;
    }
  }

  dispose(): void {
    this.target?.dispose();
    this.target = null;
    this.blitMat.dispose();
    this.quad.dispose();
  }
}
