import * as THREE from 'three';
import { CanyonPath } from './CanyonPath';
import {
  CANYON_AERIAL_HAZE_PARS,
  CANYON_AERIAL_HAZE_FRAG,
  CANYON_CLOUD_PARS,
  CanyonShaderUniforms,
} from '../shaders/CanyonRockMaterial';

const RIVER_VERT = /* glsl */ `
attribute float aEdgeFactor;
varying vec3 vCanyonWorldPos;
varying vec2 vRiverUV;
varying float vEdgeFactor;

void main() {
  vRiverUV = uv;
  vEdgeFactor = aEdgeFactor;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vCanyonWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

// Deep jade-emerald Colorado River water with warm canyon-wall reflections, whitewater riffles,
// shallow silt/sandbar transitions, cloud shadows, and spectral aerial haze.
const RIVER_FRAG = /* glsl */ `
varying vec2 vRiverUV;
varying float vEdgeFactor;
${CANYON_AERIAL_HAZE_PARS}
${CANYON_CLOUD_PARS}

float rHash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

float rNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(rHash(i), rHash(i + vec2(1.0, 0.0)), f.x),
    mix(rHash(i + vec2(0.0, 1.0)), rHash(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

float rFbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 3; i++) {
    v += a * rNoise(p);
    p = p * 2.13 + vec2(7.1, 3.9);
    a *= 0.5;
  }
  return v / 0.875;
}

void main() {
  vec3 toFrag = vCanyonWorldPos - cameraPosition;
  vec3 viewDir = normalize(toFrag);

  // Faster current in channel center, slower drag near sandbars
  float centerFlow = 1.0 - vEdgeFactor * 0.45;
  vec2 flow1 = vRiverUV * vec2(3.2, 24.0) - vec2(0.0, uTime * 1.15 * centerFlow);
  vec2 flow2 = vRiverUV * vec2(6.8, 48.0) - vec2(uTime * 0.10, uTime * 1.90 * centerFlow);
  float n1 = rFbm(flow1);
  float n2 = rNoise(flow2);
  float nx = (n1 - rNoise(flow1 + vec2(0.14, 0.0))) * 1.05 + (n2 - rNoise(flow2 + vec2(0.14, 0.0))) * 0.55;
  float nz = (n1 - rNoise(flow1 + vec2(0.0, 0.14))) * 1.05 + (n2 - rNoise(flow2 + vec2(0.0, 0.14))) * 0.55;
  vec3 waveNormal = normalize(vec3(nx * 0.44, 1.0, nz * 0.44));

  vec3 reflDir = reflect(viewDir, waveNormal);
  float ndv = max(dot(-viewDir, waveNormal), 0.0);
  float fresnel = clamp(0.14 + 0.80 * pow(1.0 - ndv, 3.6), 0.0, 0.92);

  float cloudSun = canyonCloudSunFactor(vCanyonWorldPos);
  float sunReflect = max(dot(reflDir, normalize(uSunDir)), 0.0);

  // High grazing angles reflect warm sunlit terracotta canyon walls; steep upward angles reflect sky blue
  float canyonWallBounce = 1.0 - smoothstep(0.10, 0.52, reflDir.y);
  vec3 skyRefl = mix(vec3(0.40, 0.58, 0.76), vec3(0.78, 0.85, 0.90), pow(sunReflect, 2.5));
  vec3 wallRefl = vec3(0.46, 0.28, 0.17) * (0.55 + 0.45 * cloudSun);
  vec3 envRefl = mix(skyRefl, wallRefl, canyonWallBounce * 0.62);

  float specular = pow(sunReflect, 130.0) * 1.45 * cloudSun;

  // Authentic Colorado River jade-emerald deep channel -> silty olive-amber -> wet sandbar shore
  vec3 deepJade = vec3(0.11, 0.27, 0.24);
  vec3 midSilt = vec3(0.20, 0.34, 0.26);
  vec3 shallowShore = vec3(0.42, 0.30, 0.18);
  vec3 waterCol = mix(deepJade, midSilt, smoothstep(0.15, 0.68, vEdgeFactor + (n1 - 0.5) * 0.2));
  waterCol = mix(waterCol, shallowShore, smoothstep(0.72, 1.0, vEdgeFactor));
  waterCol *= (0.58 + 0.42 * cloudSun);

  vec3 outgoingLight = mix(waterCol, envRefl, fresnel) + vec3(1.0, 0.95, 0.85) * specular;

  // Periodic whitewater riffle zones (especially dramatic underneath canyon bridges!) & shore foam
  float rapidZone = smoothstep(0.62, 0.88, sin(vRiverUV.y * 0.21) * 0.5 + 0.5);
  float rapidFoam = rapidZone * smoothstep(0.58, 0.84, n1 * 0.7 + n2 * 0.35) * (1.0 - vEdgeFactor * 0.4);
  float shoreFoam = smoothstep(0.85, 0.99, vEdgeFactor) * smoothstep(0.54, 0.84, n1);
  float foam = clamp(rapidFoam * 0.65 + shoreFoam * 0.42, 0.0, 0.85);
  outgoingLight = mix(outgoingLight, vec3(0.86, 0.84, 0.79) * (0.65 + 0.35 * cloudSun), foam);

  ${CANYON_AERIAL_HAZE_FRAG}

  gl_FragColor = vec4(outgoingLight, 1.0);
}
`;

export function createRiverMesh(
  path: CanyonPath,
  uniforms: CanyonShaderUniforms
): THREE.Mesh {
  const sStart = -240;
  const sEnd = 4200;
  const step = 10;
  const numRows = Math.floor((sEnd - sStart) / step) + 1;
  const cols = 9;

  const positions = new Float32Array(numRows * cols * 3);
  const uvs = new Float32Array(numRows * cols * 2);
  const edgeFactors = new Float32Array(numRows * cols);
  const indices: number[] = [];

  for (let r = 0; r < numRows; r++) {
    const s = sStart + r * step;
    const clampedS = Math.max(0, Math.min(path.totalLength, s));
    const ps = path.samplePath(clampedS);

    const dirZ = -0.90;
    const centerPosX = s === clampedS
      ? ps.riverCenter.x
      : ps.riverCenter.x + (s - clampedS) * 0.14 * Math.sin(s * 0.0018);
    const centerPosZ = s === clampedS
      ? ps.riverCenter.z
      : ps.riverCenter.z + (s - clampedS) * dirZ;

    const ry = s < 0
      ? ps.riverY + (-s / path.totalLength) * 9.0
      : Math.max(5.5, ps.riverY - Math.max(0, s - path.totalLength) * 0.003);
    const hw = ps.riverHalfWidth * 1.16;

    for (let c = 0; c < cols; c++) {
      const frac = (c / (cols - 1)) * 2 - 1;
      const idx = r * cols + c;
      positions[idx * 3] = centerPosX + ps.riverRight2D.x * frac * hw;
      positions[idx * 3 + 1] = ry;
      positions[idx * 3 + 2] = centerPosZ + ps.riverRight2D.z * frac * hw;

      uvs[idx * 2] = c / (cols - 1);
      uvs[idx * 2 + 1] = s * 0.04;
      edgeFactors[idx] = Math.abs(frac);
    }
  }

  for (let r = 0; r < numRows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c;
      const b = a + 1;
      const d = (r + 1) * cols + c;
      const e = d + 1;
      indices.push(a, b, d, b, e, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setAttribute('aEdgeFactor', new THREE.BufferAttribute(edgeFactors, 1));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  const mat = new THREE.ShaderMaterial({
    vertexShader: RIVER_VERT,
    fragmentShader: RIVER_FRAG,
    uniforms: {
      uTime: uniforms.uTime,
      uSunDir: uniforms.uSunDir,
      uHazeCoolColor: uniforms.uHazeCoolColor,
      uHazeWarmColor: uniforms.uHazeWarmColor,
      uHazeDensity: uniforms.uHazeDensity,
      uCloudSunScale: uniforms.uCloudSunScale,
    },
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  return mesh;
}
