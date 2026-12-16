import * as THREE from 'three';
import { CanyonPath } from './CanyonPath';
import type { CanyonTheme } from './CanyonTheme';
import {
  CANYON_AERIAL_HAZE_FRAG,
  CANYON_AERIAL_HAZE_PARS,
  CANYON_CLOUD_PARS,
  CanyonShaderUniforms,
} from '../shaders/CanyonRockMaterial';
import { SeededRandom } from '../core/SeededRandom';

export interface CanyonAtmosphereRig {
  group: THREE.Group;
  update: (cameraPos: THREE.Vector3, time: number, speedNorm: number) => void;
  dispose: () => void;
}

const DUST_MOTE_VERT = /* glsl */ `
uniform vec3 uCamPos;
uniform float uTime;
uniform float uBoxSpan;
uniform float uWindStrength;
uniform float uDustScale;
attribute float aPhase;
attribute float aSize;
varying float vAlpha;
varying vec3 vWorldPos;

void main() {
  // Wrap motes toroidally around camera so sunlit desert specks / sandstorm gusts fly past at zero CPU cost
  vec3 drift = vec3(
    uTime * (1.45 * uWindStrength) + sin(uTime * 0.65 + aPhase) * (1.8 * uWindStrength),
    sin(uTime * 0.45 + aPhase * 1.7) * 1.4 - uTime * 0.12,
    uTime * (0.85 * uWindStrength) + cos(uTime * 0.55 + aPhase * 1.3) * (1.8 * uWindStrength)
  );
  vec3 rel = mod(position + drift - uCamPos + uBoxSpan * 0.5, uBoxSpan) - uBoxSpan * 0.5;
  vec3 wp = uCamPos + rel;
  vWorldPos = wp;

  float dist = length(rel);
  float edgeFade = (1.0 - smoothstep(uBoxSpan * 0.30, uBoxSpan * 0.49, dist)) * smoothstep(1.2, 4.5, dist);
  float twinkle = 0.65 + 0.35 * sin(uTime * 2.4 + aPhase * 4.0);
  vAlpha = edgeFade * twinkle;

  vec4 mv = viewMatrix * vec4(wp, 1.0);
  gl_PointSize = clamp(aSize * uDustScale * (280.0 / max(1.0, -mv.z)), 1.5, 18.0);
  gl_Position = projectionMatrix * mv;
}
`;

const DUST_MOTE_FRAG = /* glsl */ `
uniform vec3 uSunDir;
uniform float uDustOpacity;
uniform vec3 uDustTint;
varying float vAlpha;
varying vec3 vWorldPos;

void main() {
  if (vAlpha <= 0.01) discard;
  vec2 uv = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(uv, uv);
  if (r2 > 1.0) discard;

  float soft = pow(1.0 - r2, 2.2);
  vec3 viewRay = normalize(vWorldPos - cameraPosition);
  float backlit = pow(max(dot(viewRay, normalize(uSunDir)), 0.0), 3.0);
  vec3 col = mix(uDustTint * 0.88, uDustTint * 1.24, backlit);
  gl_FragColor = vec4(col, clamp(soft * vAlpha * (0.28 + 0.42 * backlit) * uDustOpacity, 0.0, 0.72));
}
`;

// GPU toroidal 3D slanted monsoon rain streaks (rendered as LineSegments — zero GTAO interference, 60 FPS)
const RAIN_STREAK_VERT = /* glsl */ `
uniform vec3 uCamPos;
uniform float uTime;
uniform vec3 uBoxSpan;
uniform float uRainIntensity;
attribute float aPhase;
attribute float aEndpoint; // 0 = top tail of streak, 1 = bottom drop head
varying float vAlpha;
varying float vEndpoint;

void main() {
  float fallSpeed = 30.0 + fract(aPhase * 13.7) * 10.0;
  vec3 windVel = vec3(5.8 + sin(aPhase * 7.1) * 1.4, -fallSpeed, 2.6);
  vec3 rel = mod(position + windVel * uTime - uCamPos + uBoxSpan * 0.5, uBoxSpan) - uBoxSpan * 0.5;
  vec3 streakVec = normalize(windVel) * (1.25 + fract(aPhase * 5.3) * 0.65);
  vec3 wp = uCamPos + rel + streakVec * aEndpoint;

  float horizDist = length(rel.xz);
  float edgeFade = (1.0 - smoothstep(uBoxSpan.x * 0.30, uBoxSpan.x * 0.49, horizDist))
                 * smoothstep(1.6, 5.2, length(rel));
  vAlpha = edgeFade * uRainIntensity;
  vEndpoint = aEndpoint;

  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

const RAIN_STREAK_FRAG = /* glsl */ `
varying float vAlpha;
varying float vEndpoint;

void main() {
  if (vAlpha <= 0.01) discard;
  float tipFade = smoothstep(0.0, 0.35, vEndpoint) * (1.0 - smoothstep(0.85, 1.0, vEndpoint) * 0.35);
  vec3 rainCol = vec3(0.74, 0.82, 0.90);
  gl_FragColor = vec4(rainCol, vAlpha * tipFade * 0.42);
}
`;

/**
 * Low-poly swept-wing canyon condor / red-tailed hawk geometry (wings lie in XZ plane, beak toward -Z).
 */
function createHawkGeometry(): THREE.BufferGeometry {
  const positions = new Float32Array([
    // Central body / head / wedge tail
    0.0, 0.04, -0.75,   // 0 beak
    -0.16, 0.02, -0.15, // 1 left shoulder
    0.16, 0.02, -0.15,  // 2 right shoulder
    0.0, 0.05, 0.35,    // 3 rump
    -0.28, 0.01, 0.85,  // 4 left tail corner
    0.28, 0.01, 0.85,   // 5 right tail corner
    // Left inner & outer swept wing
    -0.95, 0.08, -0.05, // 6 left mid-wing leading
    -0.88, 0.05, 0.32,  // 7 left mid-wing trailing
    -1.75, 0.16, 0.18,  // 8 left primary tip
    // Right inner & outer swept wing
    0.95, 0.08, -0.05,  // 9 right mid-wing leading
    0.88, 0.05, 0.32,   // 10 right mid-wing trailing
    1.75, 0.16, 0.18,   // 11 right primary tip
  ]);
  const indices = [
    0, 1, 2,
    1, 3, 2,
    3, 4, 5,
    1, 6, 7,
    1, 7, 3,
    6, 8, 7,
    2, 10, 9,
    2, 3, 10,
    9, 10, 11,
  ];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

interface HawkOrbit {
  centerX: number;
  centerY: number;
  centerZ: number;
  radius: number;
  angularSpeed: number;
  phase: number;
  scale: number;
  bobAmp: number;
}

/**
 * Adds living canyon depth, scale & weather dynamics:
 * - Sunlit drifting ambient desert dust motes (scales into swirling Sirocco dust storm gusts)
 * - GPU-animated 3D slanted monsoon rain streaks when weather is Monsoon Rain
 * - Soaring canyon hawks circling lazily on thermal updrafts across the gorge abyss
 */
export function buildCanyonAtmosphere(
  path: CanyonPath,
  uniforms: CanyonShaderUniforms,
  theme?: CanyonTheme
): CanyonAtmosphereRig {
  const effTheme = theme ?? path.theme;
  const group = new THREE.Group();
  group.userData.skipGtao = true;
  const rng = new SeededRandom(`${path.seed}-atmos`);

  const dustIntensity = effTheme.dustIntensity;
  const rainIntensity = effTheme.rainIntensity;
  const windStrength = effTheme.windStrength;

  // 1. Toroidal ambient sunlit dust motes / blowing Sirocco sandstorm puffs
  const moteCount = Math.round(260 * Math.max(0.45, Math.min(2.8, dustIntensity)));
  const boxSpan = dustIntensity > 1.8 ? 56.0 : 64.0;
  const mPos = new Float32Array(moteCount * 3);
  const mPhase = new Float32Array(moteCount);
  const mSize = new Float32Array(moteCount);

  for (let i = 0; i < moteCount; i++) {
    mPos[i * 3] = rng.range(0, boxSpan);
    mPos[i * 3 + 1] = rng.range(0, boxSpan);
    mPos[i * 3 + 2] = rng.range(0, boxSpan);
    mPhase[i] = rng.range(0, Math.PI * 2);
    mSize[i] = rng.range(0.09, dustIntensity > 1.8 ? 0.36 : 0.24);
  }

  const moteGeo = new THREE.BufferGeometry();
  moteGeo.setAttribute('position', new THREE.BufferAttribute(mPos, 3));
  moteGeo.setAttribute('aPhase', new THREE.BufferAttribute(mPhase, 1));
  moteGeo.setAttribute('aSize', new THREE.BufferAttribute(mSize, 1));

  const dustTint =
    dustIntensity > 1.8
      ? new THREE.Color(0.95, 0.72, 0.44)
      : new THREE.Color(0.94, 0.80, 0.60);

  const moteMat = new THREE.ShaderMaterial({
    vertexShader: DUST_MOTE_VERT,
    fragmentShader: DUST_MOTE_FRAG,
    uniforms: {
      uCamPos: { value: new THREE.Vector3() },
      uTime: uniforms.uTime,
      uBoxSpan: { value: boxSpan },
      uSunDir: uniforms.uSunDir,
      uWindStrength: { value: windStrength },
      uDustScale: { value: dustIntensity > 1.8 ? 1.55 : 1.0 },
      uDustOpacity: { value: Math.min(2.0, 0.4 + dustIntensity * 0.6) },
      uDustTint: { value: dustTint },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
  });

  const motePoints = new THREE.Points(moteGeo, moteMat);
  motePoints.frustumCulled = false;
  motePoints.renderOrder = 5;
  group.add(motePoints);

  // 2. Optional GPU-driven 3D Monsoon Rain Streaks
  let rainGeo: THREE.BufferGeometry | null = null;
  let rainMat: THREE.ShaderMaterial | null = null;
  if (rainIntensity > 0.05) {
    const dropCount = 1250;
    const rBoxX = 56.0;
    const rBoxY = 38.0;
    const rBoxZ = 56.0;
    const rPos = new Float32Array(dropCount * 2 * 3);
    const rPhase = new Float32Array(dropCount * 2);
    const rEnd = new Float32Array(dropCount * 2);

    for (let i = 0; i < dropCount; i++) {
      const px = rng.range(0, rBoxX);
      const py = rng.range(0, rBoxY);
      const pz = rng.range(0, rBoxZ);
      const ph = rng.range(0, 100);
      const v0 = i * 2;
      const v1 = v0 + 1;
      rPos[v0 * 3] = px;
      rPos[v0 * 3 + 1] = py;
      rPos[v0 * 3 + 2] = pz;
      rPos[v1 * 3] = px;
      rPos[v1 * 3 + 1] = py;
      rPos[v1 * 3 + 2] = pz;
      rPhase[v0] = ph;
      rPhase[v1] = ph;
      rEnd[v0] = 0.0;
      rEnd[v1] = 1.0;
    }

    rainGeo = new THREE.BufferGeometry();
    rainGeo.setAttribute('position', new THREE.BufferAttribute(rPos, 3));
    rainGeo.setAttribute('aPhase', new THREE.BufferAttribute(rPhase, 1));
    rainGeo.setAttribute('aEndpoint', new THREE.BufferAttribute(rEnd, 1));

    rainMat = new THREE.ShaderMaterial({
      vertexShader: RAIN_STREAK_VERT,
      fragmentShader: RAIN_STREAK_FRAG,
      uniforms: {
        uCamPos: { value: new THREE.Vector3() },
        uTime: uniforms.uTime,
        uBoxSpan: { value: new THREE.Vector3(rBoxX, rBoxY, rBoxZ) },
        uRainIntensity: { value: rainIntensity },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });

    const rainLines = new THREE.LineSegments(rainGeo, rainMat);
    rainLines.frustumCulled = false;
    rainLines.renderOrder = 6;
    group.add(rainLines);
  }

  // 3. Soaring canyon hawks / condors circling high over the chasm (fewer in heavy monsoon)
  const hawkGeo = createHawkGeometry();
  const hawkMat = new THREE.MeshStandardMaterial({
    color: 0x2d211b,
    roughness: 0.85,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });
  hawkMat.customProgramCacheKey = () => 'canyon-hawk-soar-v2';
  hawkMat.onBeforeCompile = (shader) => {
    shader.uniforms.uSunDir = uniforms.uSunDir;
    shader.uniforms.uHazeCoolColor = uniforms.uHazeCoolColor;
    shader.uniforms.uHazeWarmColor = uniforms.uHazeWarmColor;
    shader.uniforms.uHazeDensity = uniforms.uHazeDensity;
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uCloudSunScale = uniforms.uCloudSunScale;
    shader.uniforms.uCloudShadowStrength = uniforms.uCloudShadowStrength ?? { value: 0.62 };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime;
        varying vec3 vCanyonWorldPos;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        {
          // Slow majestic wing-tip flex + occasional gentle glide flap
          float wingSpan = abs(position.x);
          vec4 instPos = vec4(0.0, 0.0, 0.0, 1.0);
          #ifdef USE_INSTANCING
            instPos = instanceMatrix * instPos;
          #endif
          float flapWave = sin(uTime * 2.1 + instPos.x * 0.13 + instPos.z * 0.09);
          float flap = smoothstep(0.55, 1.0, sin(uTime * 0.45 + instPos.z * 0.05)) * flapWave * 0.34;
          transformed.y += wingSpan * wingSpan * (0.04 + flap);
        }`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vec4 canyonWp = vec4( transformed, 1.0 );
        #ifdef USE_INSTANCING
          canyonWp = instanceMatrix * canyonWp;
        #endif
        canyonWp = modelMatrix * canyonWp;
        vCanyonWorldPos = canyonWp.xyz;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        ${CANYON_AERIAL_HAZE_PARS}
        ${CANYON_CLOUD_PARS}`
      )
      .replace(
        '#include <aomap_fragment>',
        `#include <aomap_fragment>
        {
          float cloudSun = canyonCloudSunFactor(vCanyonWorldPos);
          reflectedLight.directDiffuse *= cloudSun;
          reflectedLight.directSpecular *= cloudSun;
        }`
      )
      .replace(
        '#include <opaque_fragment>',
        `${CANYON_AERIAL_HAZE_FRAG}
        #include <opaque_fragment>`
      );
  };

  const orbits: HawkOrbit[] = [];
  const hawkStepMul = rainIntensity > 0.3 ? 2.2 : 1.0;
  for (let s = 140; s < path.totalLength - 140; s += rng.range(125, 185) * hawkStepMul) {
    const ps = path.samplePath(s, 'main');
    const dirSign = rng.chance(0.5) ? 1 : -1;
    orbits.push({
      centerX: ps.riverCenter.x + rng.range(-48, 48),
      centerY: ps.ledgeY + rng.range(18, 65),
      centerZ: ps.riverCenter.z + rng.range(-35, 35),
      radius: rng.range(26, 62),
      angularSpeed: dirSign * rng.range(0.16, 0.28),
      phase: rng.range(0, Math.PI * 2),
      scale: rng.range(1.15, 1.85),
      bobAmp: rng.range(2.0, 5.5),
    });
  }

  const hawkInst = new THREE.InstancedMesh(hawkGeo, hawkMat, Math.max(1, orbits.length));
  hawkInst.count = orbits.length;
  hawkInst.frustumCulled = false;
  group.add(hawkInst);

  const dummy = new THREE.Object3D();

  return {
    group,
    update(cameraPos: THREE.Vector3, time: number, _speedNorm: number) {
      moteMat.uniforms.uCamPos.value.copy(cameraPos);
      if (rainMat) rainMat.uniforms.uCamPos.value.copy(cameraPos);

      let activeCount = 0;
      const maxDistSq = 920 * 920;
      for (let i = 0; i < orbits.length; i++) {
        const o = orbits[i];
        const dx = o.centerX - cameraPos.x;
        const dz = o.centerZ - cameraPos.z;
        if (dx * dx + dz * dz > maxDistSq) continue;

        const ang = o.phase + time * o.angularSpeed;
        const x = o.centerX + Math.cos(ang) * o.radius;
        const z = o.centerZ + Math.sin(ang) * o.radius;
        const y = o.centerY + Math.sin(ang * 1.5 + i) * o.bobAmp;

        const dirSign = o.angularSpeed >= 0 ? 1 : -1;
        const tx = -Math.sin(ang) * dirSign;
        const tz = Math.cos(ang) * dirSign;
        const yaw = Math.atan2(-tx, -tz);

        dummy.position.set(x, y, z);
        dummy.rotation.set(0, yaw, -dirSign * 0.28, 'YXZ');
        dummy.scale.setScalar(o.scale);
        dummy.updateMatrix();
        hawkInst.setMatrixAt(activeCount++, dummy.matrix);
      }
      hawkInst.count = activeCount;
      if (activeCount > 0) {
        hawkInst.instanceMatrix.needsUpdate = true;
      }
    },
    dispose() {
      moteGeo.dispose();
      moteMat.dispose();
      if (rainGeo) rainGeo.dispose();
      if (rainMat) rainMat.dispose();
      hawkGeo.dispose();
      hawkMat.dispose();
    },
  };
}
