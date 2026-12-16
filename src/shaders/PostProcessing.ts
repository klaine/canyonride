import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';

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
    uResolution: { value: new THREE.Vector2(1280, 720) },
    uInvViewProj: { value: new THREE.Matrix4() },
    uPrevViewProj: { value: new THREE.Matrix4() },
    uCamPos: { value: new THREE.Vector3() },
    uBikeCenter: { value: new THREE.Vector3() },
    uSunDir: { value: new THREE.Vector3(0.56, 0.36, -0.74).normalize() },
    uSunScreenPos: { value: new THREE.Vector2(0.75, 0.82) },
    uSunShaftStrength: { value: 0.0 },
    uSpeedNorm: { value: 0.0 },
    uMotionStrength: { value: 0.0 },
    uIsFirstPerson: { value: 0.0 },
    uFrameSeed: { value: 0.0 },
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
    uniform vec2 uResolution;
    uniform mat4 uInvViewProj;
    uniform mat4 uPrevViewProj;
    uniform vec3 uCamPos;
    uniform vec3 uBikeCenter;
    uniform vec3 uSunDir;
    uniform vec2 uSunScreenPos;
    uniform float uSunShaftStrength;
    uniform float uSpeedNorm;
    uniform float uMotionStrength;
    uniform float uIsFirstPerson;
    uniform float uFrameSeed;
    varying vec2 vUv;

    float ignHash(vec2 p) {
      return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
    }

    vec3 reconstructWorldPos(vec2 uv, float depthVal) {
      vec4 ndc = vec4(uv * 2.0 - 1.0, depthVal * 2.0 - 1.0, 1.0);
      vec4 worldH = uInvViewProj * ndc;
      return worldH.xyz / max(abs(worldH.w), 1e-5) * sign(worldH.w);
    }

    void main() {
      vec4 baseSample = texture2D(tDiffuse, vUv);
      vec3 color = baseSample.rgb;
      vec2 texel = 1.0 / max(uResolution, vec2(1.0));

      float rawDepth = texture2D(tDepth, vUv).r;
      bool isSky = rawDepth >= 0.99992;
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

      // --- 1. SUBTLE DEPTH OF FIELD (near lens foreground <3.6m + far canyon background >260m) ---
      float nearCoc = isSky ? 0.0 : smoothstep(3.6, 1.0, linearDepth) * (1.0 - uIsFirstPerson * 0.45);
      float farCoc = smoothstep(260.0, 1100.0, linearDepth) * 0.62;
      float coc = max(nearCoc * 0.95, farCoc) * bikeProtect;

      if (coc > 0.03) {
        float radiusPx = coc * 2.55;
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
          dofSum += texture2D(tDiffuse, tapUv).rgb * w;
          dofW += w;
        }
        color = mix(color, dofSum / dofW, clamp(coc * 0.88, 0.0, 0.85));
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
        motionVec += centered * (uSpeedNorm * uSpeedNorm * 0.0145 * radialMask * proximityBoost);

        motionVec *= bikeProtect;
        float vLen = length(motionVec);
        float maxBlur = 0.022;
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
            mbSum += texture2D(tDiffuse, sUv).rgb * w;
            mbW += w;
          }
          color = mbSum / mbW;
        }
      }

      // --- 3. SCREEN-SPACE VOLUMETRIC CANYON SUN SHAFTS (CREPUSCULAR RAYS) ---
      if (uSunShaftStrength > 0.004) {
        vec2 toSunUv = uSunScreenPos - vUv;
        float distToSun = length(toSunUv);
        vec2 rayStep = toSunUv * min(0.52 / max(distToSun, 0.15), 1.0) / 9.0;
        float dither = ignHash(gl_FragCoord.xy + vec2(uFrameSeed * 5.7, 29.3));
        vec2 sampleUv = vUv + rayStep * dither;

        float shaftOcc = 0.0;
        float decay = 1.0;
        for (int i = 0; i < 9; i++) {
          if (sampleUv.x >= 0.0 && sampleUv.x <= 1.0 && sampleUv.y >= 0.0 && sampleUv.y <= 1.0) {
            float sd = texture2D(tDepth, sampleUv).r;
            // Sky gaps (sd ~ 1.0) & far backlit canyon openings emit sunlit atmospheric shafts
            float openSky = smoothstep(0.9988, 0.99985, sd);
            shaftOcc += openSky * decay;
          }
          sampleUv += rayStep;
          decay *= 0.86;
        }
        shaftOcc /= 5.2;

        float sunAlign = max(dot(viewRay, normalize(uSunDir)), 0.0);
        float scatterPhase = pow(sunAlign, 3.6) * 0.65 + pow(sunAlign, 12.0) * 0.48;
        // Paint volumetric shafts across the canyon cliffs & gorge without blowing out the open sky
        float depthWeight = isSky ? 0.06 : smoothstep(16.0, 210.0, linearDepth);
        vec3 shaftCol = vec3(1.0, 0.78, 0.48) * shaftOcc * scatterPhase * depthWeight * uSunShaftStrength;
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
      vec2 centered = vUv - 0.5;
      float r = length(centered);

      // Micro optical lens chromatic dispersion at outer edges only at high speed (0 at screen center)
      float caAmt = smoothstep(0.36, 0.92, r) * (0.0005 + uSpeedNorm * uSpeedNorm * 0.0024);
      vec2 caOff = centered * caAmt;
      vec3 col;
      col.r = texture2D(tDiffuse, clamp(vUv + caOff, 0.001, 0.999)).r;
      col.g = texture2D(tDiffuse, vUv).g;
      col.b = texture2D(tDiffuse, clamp(vUv - caOff, 0.001, 0.999)).b;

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

export interface PostPipeline {
  isSoftware: boolean;
  setEffects: (
    speedNorm: number,
    damageFlash: number,
    bikeWorldPos?: THREE.Vector3,
    isFirstPerson?: boolean
  ) => void;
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

  // Near-field Ground-Truth Ambient Occlusion (grounds bike, boulders, cliff overhangs & bridge planks
  // while exposing a full-scene 24-bit DepthTexture reused by our motion blur, DoF & sun-shaft pass!)
  const gtaoPass = new GTAOPass(scene, camera, width, height);
  gtaoPass.blendIntensity = 0.66;
  gtaoPass.updateGtaoMaterial({
    radius: 1.25,
    distanceExponent: 1.2,
    thickness: 1.3,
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

  // Unified HDR depth-driven Motion Blur, subtle DoF & volumetric sun shafts
  const depthCinematicPass = new ShaderPass(CanyonDepthCinematicShader);
  depthCinematicPass.uniforms.tDepth.value = gtaoPass.depthTexture;
  depthCinematicPass.uniforms.uResolution.value.set(
    Math.max(1, Math.floor(width * pixelRatio)),
    Math.max(1, Math.floor(height * pixelRatio))
  );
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
  const camForward = new THREE.Vector3();
  const sunDirRef = sunDirection ? sunDirection.clone().normalize() : new THREE.Vector3(0.56, 0.36, -0.74).normalize();

  let hasPrevMatrix = false;
  let frameCounter = 0;
  let directFallback = false;

  return {
    isSoftware: false,
    setEffects(
      speedNorm: number,
      damageFlash: number,
      bikeWorldPos?: THREE.Vector3,
      isFirstPerson = false
    ) {
      if (!directFallback) {
        const clampedSpeed = THREE.MathUtils.clamp(speedNorm, 0, 1);
        gradePass.uniforms.uSpeedNorm.value = clampedSpeed;
        gradePass.uniforms.uDamageFlash.value = damageFlash;
        depthCinematicPass.uniforms.uSpeedNorm.value = clampedSpeed;
        depthCinematicPass.uniforms.uMotionStrength.value =
          clampedSpeed > 0.04 ? 0.35 + clampedSpeed * 0.65 : 0.0;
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
    resize(w: number, h: number, pr: number) {
      if (!directFallback) {
        composer.setPixelRatio(pr);
        composer.setSize(w, h);
        bloomPass.resolution.set(w, h);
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

        depthCinematicPass.uniforms.tDepth.value = gtaoPass.depthTexture;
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
            THREE.MathUtils.smoothstep(sunFacing, 0.05, 0.55) * 0.16;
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
      renderTarget.dispose();
      gtaoPass.dispose();
      depthCinematicPass.dispose();
      bloomPass.dispose();
      gradePass.dispose();
      composer.dispose();
    },
  };
}
