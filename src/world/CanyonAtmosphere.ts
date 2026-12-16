import * as THREE from 'three';
import { CanyonPath } from './CanyonPath';
import { CanyonShaderUniforms } from '../shaders/CanyonRockMaterial';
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
attribute float aPhase;
attribute float aSize;
varying float vAlpha;
varying vec3 vWorldPos;

void main() {
  // Wrap motes toroidally around camera so sunlit desert specks fly past continuously at zero CPU cost
  vec3 drift = vec3(
    uTime * 1.45 + sin(uTime * 0.65 + aPhase) * 1.8,
    sin(uTime * 0.45 + aPhase * 1.7) * 1.4 - uTime * 0.12,
    uTime * 0.85 + cos(uTime * 0.55 + aPhase * 1.3) * 1.8
  );
  vec3 rel = mod(position + drift - uCamPos + uBoxSpan * 0.5, uBoxSpan) - uBoxSpan * 0.5;
  vec3 wp = uCamPos + rel;
  vWorldPos = wp;

  float dist = length(rel);
  float edgeFade = (1.0 - smoothstep(uBoxSpan * 0.30, uBoxSpan * 0.49, dist)) * smoothstep(1.2, 4.5, dist);
  float twinkle = 0.65 + 0.35 * sin(uTime * 2.4 + aPhase * 4.0);
  vAlpha = edgeFade * twinkle;

  vec4 mv = viewMatrix * vec4(wp, 1.0);
  gl_PointSize = clamp(aSize * (280.0 / max(1.0, -mv.z)), 1.5, 10.0);
  gl_Position = projectionMatrix * mv;
}
`;

const DUST_MOTE_FRAG = /* glsl */ `
uniform vec3 uSunDir;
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
  vec3 col = mix(vec3(0.86, 0.72, 0.54), vec3(1.18, 0.96, 0.66), backlit);
  gl_FragColor = vec4(col, soft * vAlpha * (0.28 + 0.42 * backlit));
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
 * Adds living canyon depth & scale:
 * - Sunlit drifting ambient desert dust motes wrapping continuously around the camera (THREE.Points — GTAO-safe)
 * - Soaring canyon hawks circling lazily on thermal updrafts across the gorge abyss
 */
export function buildCanyonAtmosphere(
  path: CanyonPath,
  uniforms: CanyonShaderUniforms
): CanyonAtmosphereRig {
  const group = new THREE.Group();
  const rng = new SeededRandom(`${path.seed}-atmos`);

  // 1. Toroidal ambient sunlit dust motes
  const moteCount = 260;
  const boxSpan = 64.0;
  const mPos = new Float32Array(moteCount * 3);
  const mPhase = new Float32Array(moteCount);
  const mSize = new Float32Array(moteCount);

  for (let i = 0; i < moteCount; i++) {
    mPos[i * 3] = rng.range(0, boxSpan);
    mPos[i * 3 + 1] = rng.range(0, boxSpan);
    mPos[i * 3 + 2] = rng.range(0, boxSpan);
    mPhase[i] = rng.range(0, Math.PI * 2);
    mSize[i] = rng.range(0.09, 0.24);
  }

  const moteGeo = new THREE.BufferGeometry();
  moteGeo.setAttribute('position', new THREE.BufferAttribute(mPos, 3));
  moteGeo.setAttribute('aPhase', new THREE.BufferAttribute(mPhase, 1));
  moteGeo.setAttribute('aSize', new THREE.BufferAttribute(mSize, 1));

  const moteMat = new THREE.ShaderMaterial({
    vertexShader: DUST_MOTE_VERT,
    fragmentShader: DUST_MOTE_FRAG,
    uniforms: {
      uCamPos: { value: new THREE.Vector3() },
      uTime: uniforms.uTime,
      uBoxSpan: { value: boxSpan },
      uSunDir: uniforms.uSunDir,
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
  });

  const motePoints = new THREE.Points(moteGeo, moteMat);
  motePoints.frustumCulled = false;
  motePoints.renderOrder = 5;
  group.add(motePoints);

  // 2. Soaring canyon hawks / condors circling high over the chasm
  const hawkGeo = createHawkGeometry();
  const hawkMat = new THREE.MeshStandardMaterial({
    color: 0x2d211b,
    roughness: 0.85,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });
  hawkMat.customProgramCacheKey = () => 'canyon-hawk-soar';
  hawkMat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uniforms.uTime;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime;`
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
      );
  };

  const orbits: HawkOrbit[] = [];
  for (let s = 140; s < path.totalLength - 140; s += rng.range(125, 185)) {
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

  const hawkInst = new THREE.InstancedMesh(hawkGeo, hawkMat, orbits.length);
  hawkInst.frustumCulled = false;
  group.add(hawkInst);

  const dummy = new THREE.Object3D();

  return {
    group,
    update(cameraPos: THREE.Vector3, time: number, _speedNorm: number) {
      moteMat.uniforms.uCamPos.value.copy(cameraPos);

      for (let i = 0; i < orbits.length; i++) {
        const o = orbits[i];
        const ang = o.phase + time * o.angularSpeed;
        const x = o.centerX + Math.cos(ang) * o.radius;
        const z = o.centerZ + Math.sin(ang) * o.radius;
        const y = o.centerY + Math.sin(ang * 1.5 + i) * o.bobAmp;

        // Tangent heading along circular thermal orbit (-Z forward)
        const dirSign = o.angularSpeed >= 0 ? 1 : -1;
        const tx = -Math.sin(ang) * dirSign;
        const tz = Math.cos(ang) * dirSign;
        const yaw = Math.atan2(-tx, -tz);

        dummy.position.set(x, y, z);
        dummy.rotation.set(0, yaw, -dirSign * 0.28, 'YXZ');
        dummy.scale.setScalar(o.scale);
        dummy.updateMatrix();
        hawkInst.setMatrixAt(i, dummy.matrix);
      }
      hawkInst.instanceMatrix.needsUpdate = true;
    },
    dispose() {
      moteGeo.dispose();
      moteMat.dispose();
      hawkGeo.dispose();
      hawkMat.dispose();
    },
  };
}
