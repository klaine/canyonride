import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';

const VignetteSpeedShader = {
  uniforms: {
    tDiffuse: { value: null },
    uSpeedNorm: { value: 0 },
    uDamageFlash: { value: 0 },
    uGrainSeed: { value: 0 },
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
    varying vec2 vUv;

    float filmHash(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    void main() {
      vec4 col = texture2D(tDiffuse, vUv);
      vec2 centered = vUv - 0.5;
      float r = length(centered);

      float vig = smoothstep(0.46, 0.95, r) * (0.18 + uSpeedNorm * 0.22);
      col.rgb *= (1.0 - vig);

      // Subtle natural optical film grain breaks 8-bit sky/haze banding
      float grain = (filmHash(gl_FragCoord.xy + vec2(uGrainSeed * 17.3, uGrainSeed * 31.7)) - 0.5) * 0.011;
      col.rgb = clamp(col.rgb + grain, 0.0, 1.0);

      if (uDamageFlash > 0.001) {
        float edge = smoothstep(0.28, 0.78, r);
        col.rgb = mix(col.rgb, vec3(0.88, 0.14, 0.08), edge * uDamageFlash * 0.72);
      }

      gl_FragColor = col;
    }
  `,
};

export interface PostPipeline {
  isSoftware: boolean;
  setEffects: (speedNorm: number, damageFlash: number) => void;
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
  isSoftware: boolean
): PostPipeline {
  if (isSoftware) {
    return {
      isSoftware: true,
      setEffects() {},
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

  const renderTarget = new THREE.WebGLRenderTarget(
    Math.max(1, Math.floor(width * pixelRatio)),
    Math.max(1, Math.floor(height * pixelRatio)),
    {
      type: THREE.HalfFloatType,
      samples: 4,
    }
  );

  const composer = new EffectComposer(renderer, renderTarget);
  composer.setPixelRatio(pixelRatio);
  composer.setSize(width, height);

  composer.addPass(new RenderPass(scene, camera));

  // Near-field Ground-Truth Ambient Occlusion (grounds boulders on sand, cliff overhangs & bridge planks
  // while clipped cleanly to +-68m around the camera so distant hazed canyon walls stay pristine)
  const gtaoPass = new GTAOPass(scene, camera, width, height);
  gtaoPass.blendIntensity = 0.62;
  gtaoPass.updateGtaoMaterial({
    radius: 1.15,
    distanceExponent: 1.2,
    thickness: 1.25,
    scale: 1.0,
    samples: 12,
    distanceFallOff: 1.0,
  });
  gtaoPass.updatePdMaterial({
    lumaPhi: 10,
    depthPhi: 2,
    normalPhi: 3,
    radius: 6,
    rings: 2,
    samples: 12,
  });
  composer.addPass(gtaoPass);

  // Crisp subtle daylight bloom (sun highlights, muzzle flashes, explosions only)
  const bloomPass = new UnrealBloomPass(
    new THREE.Vector2(width, height),
    0.16,
    0.45,
    0.96
  );
  composer.addPass(bloomPass);

  composer.addPass(new OutputPass());

  const vignettePass = new ShaderPass(VignetteSpeedShader);
  composer.addPass(vignettePass);

  const aoClipBox = new THREE.Box3();
  const aoHalfExtent = new THREE.Vector3(68, 68, 68);
  let frameCounter = 0;
  let directFallback = false;

  return {
    isSoftware: false,
    setEffects(speedNorm: number, damageFlash: number) {
      if (!directFallback) {
        vignettePass.uniforms.uSpeedNorm.value = speedNorm;
        vignettePass.uniforms.uDamageFlash.value = damageFlash;
      }
    },
    resize(w: number, h: number, pr: number) {
      if (!directFallback) {
        composer.setPixelRatio(pr);
        composer.setSize(w, h);
        bloomPass.resolution.set(w, h);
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
        frameCounter = (frameCounter + 1) % 1024;
        vignettePass.uniforms.uGrainSeed.value = frameCounter;
        composer.render();
      }
    },
    dispose() {
      renderTarget.dispose();
      gtaoPass.dispose();
      bloomPass.dispose();
      composer.dispose();
    },
  };
}
