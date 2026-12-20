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
import { IS_MOBILE_LITE } from '../core/DeviceProfile';

export interface CanyonAtmosphereRig {
  group: THREE.Group;
  update: (cameraPos: THREE.Vector3, time: number, speedNorm: number, tunnelCover?: number) => void;
  /** Re-centres the dust, rain and snow boxes on a camera (split-screen calls it before each pane renders). */
  follow: (cameraPos: THREE.Vector3, tunnelCover?: number) => void;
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
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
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
  gl_FragColor = vec4(rainCol, vAlpha * tipFade * 0.52);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// GPU toroidal 3D drifting & wind-whipped highland snowfall / Himalayan spindrift
const SNOW_FLAKE_VERT = /* glsl */ `
uniform vec3 uCamPos;
uniform float uTime;
uniform vec3 uBoxSpan;
uniform float uSnowIntensity;
uniform float uWindStrength;
attribute float aPhase;
attribute float aSize;
varying float vAlpha;
varying vec3 vWorldPos;

void main() {
  float fallSpeed = 3.2 + fract(aPhase * 11.3) * 3.4;
  float swirlX = sin(uTime * 1.35 + aPhase * 6.28) * 1.9 + uTime * (2.6 * uWindStrength);
  float swirlZ = cos(uTime * 1.15 + aPhase * 4.71) * 1.6 + uTime * (1.4 * uWindStrength);
  vec3 drift = vec3(swirlX, -fallSpeed * uTime, swirlZ);
  vec3 rel = mod(position + drift - uCamPos + uBoxSpan * 0.5, uBoxSpan) - uBoxSpan * 0.5;
  vec3 wp = uCamPos + rel;
  vWorldPos = wp;

  float dist = length(rel);
  float edgeFade = (1.0 - smoothstep(uBoxSpan.x * 0.30, uBoxSpan.x * 0.49, dist)) * smoothstep(1.2, 4.2, dist);
  float flutter = 0.72 + 0.28 * sin(uTime * 3.1 + aPhase * 9.0);
  vAlpha = edgeFade * flutter * uSnowIntensity;

  vec4 mv = viewMatrix * vec4(wp, 1.0);
  gl_PointSize = clamp(aSize * (340.0 / max(1.2, -mv.z)), 1.6, 14.0);
  gl_Position = projectionMatrix * mv;
}
`;

const SNOW_FLAKE_FRAG = /* glsl */ `
uniform vec3 uSunDir;
varying float vAlpha;
varying vec3 vWorldPos;

void main() {
  if (vAlpha <= 0.01) discard;
  vec2 uv = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(uv, uv);
  if (r2 > 1.0) discard;
  float soft = pow(1.0 - r2, 1.85);
  vec3 viewRay = normalize(vWorldPos - cameraPosition);
  float backlit = pow(max(dot(viewRay, normalize(uSunDir)), 0.0), 2.5);
  vec3 col = mix(vec3(0.84, 0.90, 0.98), vec3(1.0, 1.0, 1.0), 0.55 + 0.45 * backlit);
  gl_FragColor = vec4(col, clamp(soft * vAlpha * (0.52 + 0.38 * backlit), 0.0, 0.85));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// Drifting Himalayan valley "Sea of Clouds" floating far below the high mountain pass (fades smoothly as you descend through it!)
const CLOUD_SEA_VERT = /* glsl */ `
varying vec3 vWorldPos;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const CLOUD_SEA_FRAG = /* glsl */ `
uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uHazeCoolColor;
uniform vec3 uHazeWarmColor;
uniform float uCloudY;
varying vec3 vWorldPos;

float cHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float cNoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(cHash(i), cHash(i + vec2(1.0, 0.0)), f.x), mix(cHash(i + vec2(0.0, 1.0)), cHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float cFbm(vec2 p) {
  float v = 0.0; float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * cNoise(p);
    p = p * 2.05 + vec2(11.3, 4.7);
    a *= 0.5;
  }
  return v;
}

void main() {
  vec2 p = vWorldPos.xz * 0.0028 + vec2(uTime * 0.012, uTime * 0.007);
  float n1 = cFbm(p);
  float n2 = cFbm(p * 2.1 - vec2(uTime * 0.018, -uTime * 0.009));
  float billow = smoothstep(0.28, 0.78, n1 * 0.68 + n2 * 0.32);

  // Fade out gracefully if camera approaches or descends below the cloud deck so there is zero hard plane clip!
  float camAbove = cameraPosition.y - uCloudY;
  float altFade = smoothstep(-25.0, 65.0, camAbove);
  float dist = length(vWorldPos - cameraPosition);
  float nearFade = smoothstep(45.0, 190.0, dist);
  float farFade = 1.0 - smoothstep(2600.0, 4800.0, dist);

  float alpha = billow * altFade * nearFade * farFade * 0.76;
  if (alpha < 0.01) discard;

  vec3 cloudShadow = mix(vec3(0.56, 0.66, 0.80), uHazeCoolColor * 1.15, 0.45);
  vec3 cloudLit = mix(vec3(0.95, 0.97, 1.0), uHazeWarmColor * 1.18, 0.25);
  vec3 col = mix(cloudShadow, cloudLit, clamp(0.35 + n2 * 0.65, 0.0, 1.0));
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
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

interface TumbleweedTrack {
  sBase: number;
  sSpan: number;
  dStart: number;
  dEnd: number;
  radius: number;
  rollSpeed: number;
  phase: number;
  /** Baked world x, z and ground y at TUMBLE_BAKE_STEPS + 1 evenly spaced points of the roll cycle. */
  path: Float32Array;
}

const TUMBLE_BAKE_STEPS = 8;

/**
 * Tangled 3D desert tumbleweed (Salsola tragus) composed of intertwined organic thorny dry stems.
 */
function createTumbleweedGeometry(rng: SeededRandom): THREE.BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const coreCol = new THREE.Color(0x4a3824);
  const outerCol = new THREE.Color(0x9e845c);
  const tmpCol = new THREE.Color();

  const loops = 11;
  const segs = 14;
  const radial = 3;
  const tang = new THREE.Vector3();
  const refUp = new THREE.Vector3();
  const right = new THREE.Vector3();
  const perp = new THREE.Vector3();

  for (let l = 0; l < loops; l++) {
    const euler = new THREE.Euler(
      rng.range(0, Math.PI * 2),
      rng.range(0, Math.PI * 2),
      rng.range(0, Math.PI * 2)
    );
    const q = new THREE.Quaternion().setFromEuler(euler);
    const rx = rng.range(0.72, 1.04);
    const ry = rng.range(0.68, 0.98);
    const rz = rng.range(0.72, 1.04);
    const wobblePhase = rng.range(0, Math.PI * 2);

    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const wob = 0.14 * Math.sin(a * 3.0 + wobblePhase);
      const p = new THREE.Vector3(
        Math.cos(a) * rx * (1.0 + wob),
        Math.sin(a * 2.0 + wobblePhase) * 0.22 * ry,
        Math.sin(a) * rz * (1.0 - wob * 0.7)
      ).applyQuaternion(q);
      pts.push(p);
    }

    const baseVert = positions.length / 3;
    for (let r = 0; r < pts.length; r++) {
      const pCurr = pts[r];
      const pNext = pts[(r + 1) % segs];
      tang.subVectors(pNext, pCurr).normalize();
      refUp.set(Math.abs(tang.y) > 0.9 ? 1 : 0, Math.abs(tang.y) > 0.9 ? 0 : 1, 0);
      right.crossVectors(tang, refUp).normalize();
      perp.crossVectors(right, tang).normalize();

      const radDist = Math.min(1, pCurr.length());
      tmpCol.copy(coreCol).lerp(outerCol, radDist);
      const tubeR = 0.020 + (1.0 - radDist) * 0.012;

      for (let s = 0; s < radial; s++) {
        const sa = (s / radial) * Math.PI * 2;
        const ca = Math.cos(sa);
        const sn = Math.sin(sa);
        positions.push(
          pCurr.x + (right.x * ca + perp.x * sn) * tubeR,
          pCurr.y + (right.y * ca + perp.y * sn) * tubeR,
          pCurr.z + (right.z * ca + perp.z * sn) * tubeR
        );
        colors.push(tmpCol.r, tmpCol.g, tmpCol.b);
      }
    }

    for (let r = 0; r < segs; r++) {
      const r0 = baseVert + r * radial;
      const r1 = baseVert + (r + 1) * radial;
      for (let s = 0; s < radial; s++) {
        const sNext = (s + 1) % radial;
        indices.push(r0 + s, r0 + sNext, r1 + s, r0 + sNext, r1 + sNext, r1 + s);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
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
  const rng = new SeededRandom(`${path.seed}-atmos`);

  const dustIntensity = effTheme.dustIntensity;
  const rainIntensity = effTheme.rainIntensity;
  const snowIntensity = effTheme.snowIntensity;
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
    effTheme.biomeId === 'himalaya'
      ? new THREE.Color(0.90, 0.95, 1.0)
      : effTheme.biomeId === 'alpine_gorge'
        ? new THREE.Color(0.84, 0.91, 0.94)
        : dustIntensity > 1.8
          ? new THREE.Color(0.95, 0.72, 0.44)
          : new THREE.Color(0.94, 0.80, 0.60);

  const baseDustOpacity = Math.min(2.0, 0.4 + dustIntensity * 0.6);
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
      uDustOpacity: { value: baseDustOpacity },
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
    // Dense enough that a monsoon reads as a downpour; phones keep the old cheaper count
    const dropCount = IS_MOBILE_LITE ? 1250 : 3000;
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

  // 2b. Optional GPU-driven 3D Highland Snowfall & Himalayan Spindrift
  let snowGeo: THREE.BufferGeometry | null = null;
  let snowMat: THREE.ShaderMaterial | null = null;
  if (snowIntensity > 0.05) {
    const flakeCount = Math.round(620 + snowIntensity * 980);
    const sBoxX = 58.0;
    const sBoxY = 40.0;
    const sBoxZ = 58.0;
    const sPos = new Float32Array(flakeCount * 3);
    const sPhase = new Float32Array(flakeCount);
    const sSize = new Float32Array(flakeCount);
    for (let i = 0; i < flakeCount; i++) {
      sPos[i * 3] = rng.range(0, sBoxX);
      sPos[i * 3 + 1] = rng.range(0, sBoxY);
      sPos[i * 3 + 2] = rng.range(0, sBoxZ);
      sPhase[i] = rng.range(0, 100);
      sSize[i] = rng.range(0.08, 0.24);
    }
    snowGeo = new THREE.BufferGeometry();
    snowGeo.setAttribute('position', new THREE.BufferAttribute(sPos, 3));
    snowGeo.setAttribute('aPhase', new THREE.BufferAttribute(sPhase, 1));
    snowGeo.setAttribute('aSize', new THREE.BufferAttribute(sSize, 1));
    snowMat = new THREE.ShaderMaterial({
      vertexShader: SNOW_FLAKE_VERT,
      fragmentShader: SNOW_FLAKE_FRAG,
      uniforms: {
        uCamPos: { value: new THREE.Vector3() },
        uTime: uniforms.uTime,
        uBoxSpan: { value: new THREE.Vector3(sBoxX, sBoxY, sBoxZ) },
        uSnowIntensity: { value: snowIntensity },
        uWindStrength: { value: windStrength },
        uSunDir: uniforms.uSunDir,
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });
    const snowPoints = new THREE.Points(snowGeo, snowMat);
    snowPoints.frustumCulled = false;
    snowPoints.renderOrder = 6;
    group.add(snowPoints);
  }

  // 2c. Himalayan High-Altitude "Sea of Clouds" swirling in the deep glacial valley below the pass!
  const cloudSeaMeshes: { mesh: THREE.Mesh; geo: THREE.BufferGeometry; mat: THREE.ShaderMaterial }[] = [];
  if (effTheme.biomeId === 'himalaya' && !path.isCircuit) {
    const midPt = path.samplePath(path.totalLength * 0.45, 'main').riverCenter;
    for (const [layerY, size] of [
      [230, 8200],
      [268, 7600],
    ] as const) {
      const cGeo = new THREE.PlaneGeometry(size, size, 1, 1);
      cGeo.rotateX(-Math.PI * 0.5);
      const cMat = new THREE.ShaderMaterial({
        vertexShader: CLOUD_SEA_VERT,
        fragmentShader: CLOUD_SEA_FRAG,
        uniforms: {
          uTime: uniforms.uTime,
          uSunDir: uniforms.uSunDir,
          uHazeCoolColor: uniforms.uHazeCoolColor,
          uHazeWarmColor: uniforms.uHazeWarmColor,
          uCloudY: { value: layerY },
        },
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const cMesh = new THREE.Mesh(cGeo, cMat);
      cMesh.position.set(midPt.x, layerY, midPt.z);
      cMesh.renderOrder = 2;
      cMesh.frustumCulled = false;
      group.add(cMesh);
      cloudSeaMeshes.push({ mesh: cMesh, geo: cGeo, mat: cMat });
    }
  }

  // 3. Soaring hawks / Alpine Golden Eagles / Himalayan Griffons circling high over the chasm
  const hawkGeo = createHawkGeometry();
  const hawkMat = new THREE.MeshStandardMaterial({
    color: effTheme.biomeId === 'himalaya' ? 0x5c5854 : effTheme.biomeId === 'alpine_gorge' ? 0x2c2016 : 0x2d211b,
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
      scale:
        effTheme.biomeId === 'himalaya'
          ? rng.range(1.45, 2.25)
          : effTheme.biomeId === 'alpine_gorge'
            ? rng.range(1.28, 2.05)
            : rng.range(1.15, 1.85),
      bobAmp: rng.range(2.0, 5.5),
    });
  }

  const hawkInst = new THREE.InstancedMesh(hawkGeo, hawkMat, Math.max(1, orbits.length));
  hawkInst.count = orbits.length;
  hawkInst.frustumCulled = false;
  group.add(hawkInst);

  // 4. Wind-blown 3D Rolling Canyon Tumbleweeds bouncing across dry ledges (fewer when soaked by monsoon)
  const tumbleGeo = createTumbleweedGeometry(rng);
  const tumbleMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.94,
    metalness: 0.0,
  });
  tumbleMat.customProgramCacheKey = () => 'canyon-tumbleweed-v1';
  tumbleMat.onBeforeCompile = (shader) => {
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
        varying vec3 vCanyonWorldPos;`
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

  const tumbleTracks: TumbleweedTrack[] = [];
  if (rainIntensity < 0.45 && !effTheme.isColdMountain) {
    for (let s = 85; s < path.totalLength - 85; s += rng.range(135, 215)) {
      const ps = path.samplePath(s, 'main');
      if (ps.onBridge) continue;
      const nearDrop = path.drops.some((dr) => s > dr.sLipStart - 24 && s < dr.sSlopeEnd + 20);
      if (nearDrop) continue;
      const wallSign = ps.wallSide === 1 ? -1 : 1;
      const track: TumbleweedTrack = {
        sBase: s,
        sSpan: rng.range(14, 24),
        dStart: -wallSign * ps.halfWidth * rng.range(0.55, 0.85),
        dEnd: wallSign * ps.halfWidth * rng.range(0.45, 0.82),
        radius: rng.range(0.30, 0.48),
        rollSpeed: rng.range(2.6, 4.8) * Math.max(0.65, windStrength),
        phase: rng.range(0, 100),
        path: new Float32Array((TUMBLE_BAKE_STEPS + 1) * 3),
      };
      // Skip spans that cross a gap jump, stunt or roofed tunnel, then bake the real ground under the roll.
      let blocked = false;
      for (let k = 0; k <= TUMBLE_BAKE_STEPS && !blocked; k++) {
        const f = k / TUMBLE_BAKE_STEPS;
        const sk = track.sBase + (f - 0.5) * track.sSpan;
        if (path.linearJumpChasmDrop(sk) > 0 || path.tunnelCover(sk) > 0.5 || path.stuntAt(sk)) blocked = true;
        else if (path.jumpCrossings.some((jc) => sk > jc.sTakeoff - jc.kickerLength - 6 && sk < jc.sLand + 10)) blocked = true;
        if (blocked) break;
        const pk = path.samplePath(sk, 'main');
        const dk = track.dStart + (track.dEnd - track.dStart) * f;
        const wx = pk.trailPos.x + pk.right2D.x * dk;
        const wz = pk.trailPos.z + pk.right2D.z * dk;
        track.path[k * 3] = wx;
        track.path[k * 3 + 1] = wz;
        track.path[k * 3 + 2] = path.getSurfaceInfo(sk, dk, undefined, 'main').groundY;
      }
      if (!blocked) tumbleTracks.push(track);
    }
  }
  const tumbleInst = new THREE.InstancedMesh(tumbleGeo, tumbleMat, Math.max(1, tumbleTracks.length));
  tumbleInst.count = 0;
  tumbleInst.frustumCulled = false;
  if (tumbleTracks.length > 0) group.add(tumbleInst);

  const dummy = new THREE.Object3D();

  const follow = (cameraPos: THREE.Vector3, tunnelCover = 0) => {
    moteMat.uniforms.uCamPos.value.copy(cameraPos);
    // Attenuate outdoor rain & blowing desert dust inside covered caves & rock tunnels!
    const outdoor = Math.max(0, 1 - tunnelCover * 1.35);
    moteMat.uniforms.uDustOpacity.value = baseDustOpacity * (0.25 + 0.75 * outdoor);
    if (rainMat) {
      rainMat.uniforms.uCamPos.value.copy(cameraPos);
      rainMat.uniforms.uRainIntensity.value = rainIntensity * outdoor;
    }
    if (snowMat) {
      snowMat.uniforms.uCamPos.value.copy(cameraPos);
      snowMat.uniforms.uSnowIntensity.value = snowIntensity * outdoor;
    }
  };

  return {
    group,
    follow,
    update(cameraPos: THREE.Vector3, time: number, _speedNorm: number, tunnelCover = 0) {
      follow(cameraPos, tunnelCover);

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

      if (tumbleTracks.length > 0) {
        let activeTumbles = 0;
        const maxTumbleDistSq = 240 * 240;
        for (let i = 0; i < tumbleTracks.length; i++) {
          const tr = tumbleTracks[i];
          const cycle = ((time * tr.rollSpeed * 0.14 + tr.phase) % 1 + 1) % 1;
          const fk = cycle * TUMBLE_BAKE_STEPS;
          const k0 = Math.min(TUMBLE_BAKE_STEPS - 1, Math.floor(fk));
          const kf = fk - k0;
          const b0 = k0 * 3;
          const wx = tr.path[b0] + (tr.path[b0 + 3] - tr.path[b0]) * kf;
          const wz = tr.path[b0 + 1] + (tr.path[b0 + 4] - tr.path[b0 + 1]) * kf;
          const gy = tr.path[b0 + 2] + (tr.path[b0 + 5] - tr.path[b0 + 2]) * kf;
          const dx0 = wx - cameraPos.x;
          const dz0 = wz - cameraPos.z;
          if (dx0 * dx0 + dz0 * dz0 > maxTumbleDistSq) continue;

          const travel = cycle * Math.hypot(tr.sSpan, tr.dEnd - tr.dStart);
          const hop = Math.abs(Math.sin(travel * 1.65 + tr.phase)) * tr.radius * 0.58;
          const edgeFade = Math.min(1, Math.min(cycle, 1 - cycle) * 7.5);
          const rad = tr.radius * edgeFade;
          if (rad < 0.04) continue;

          const wy = gy + rad * 0.88 + hop * edgeFade;

          dummy.position.set(wx, wy, wz);
          dummy.rotation.set(travel / Math.max(0.15, tr.radius), tr.phase, travel * 0.45);
          dummy.scale.setScalar(rad);
          dummy.updateMatrix();
          tumbleInst.setMatrixAt(activeTumbles++, dummy.matrix);
        }
        tumbleInst.count = activeTumbles;
        if (activeTumbles > 0) {
          tumbleInst.instanceMatrix.needsUpdate = true;
        }
      }
    },
    dispose() {
      moteGeo.dispose();
      moteMat.dispose();
      if (rainGeo) rainGeo.dispose();
      if (rainMat) rainMat.dispose();
      if (snowGeo) snowGeo.dispose();
      if (snowMat) snowMat.dispose();
      for (const cs of cloudSeaMeshes) {
        cs.geo.dispose();
        cs.mat.dispose();
      }
      hawkGeo.dispose();
      hawkMat.dispose();
      tumbleGeo.dispose();
      tumbleMat.dispose();
    },
  };
}
