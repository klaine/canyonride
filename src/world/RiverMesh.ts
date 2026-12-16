import * as THREE from 'three';
import { CanyonPath } from './CanyonPath';
import { CANYON_AERIAL_HAZE_PARS, CANYON_AERIAL_HAZE_FRAG, CanyonShaderUniforms } from '../shaders/CanyonRockMaterial';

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

// Silty slate-blue desert river reflecting clear cerulean sky with sandy ochre bank edges (image.png)
const RIVER_FRAG = /* glsl */ `
uniform float uTime;
varying vec2 vRiverUV;
varying float vEdgeFactor;
${CANYON_AERIAL_HAZE_PARS}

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

void main() {
  vec3 toFrag = vCanyonWorldPos - cameraPosition;
  vec3 viewDir = normalize(toFrag);

  // Flowing river wave normals
  vec2 flow1 = vRiverUV * vec2(2.6, 22.0) - vec2(0.0, uTime * 1.15);
  vec2 flow2 = vRiverUV * vec2(5.2, 42.0) - vec2(uTime * 0.12, uTime * 1.85);
  float n1 = rNoise(flow1);
  float n2 = rNoise(flow2);
  float nx = (n1 - rNoise(flow1 + vec2(0.15, 0.0))) * 0.9 + (n2 - rNoise(flow2 + vec2(0.15, 0.0))) * 0.5;
  float nz = (n1 - rNoise(flow1 + vec2(0.0, 0.15))) * 0.9 + (n2 - rNoise(flow2 + vec2(0.0, 0.15))) * 0.5;
  vec3 waveNormal = normalize(vec3(nx * 0.42, 1.0, nz * 0.42));

  // Fresnel sky reflection
  vec3 reflDir = reflect(viewDir, waveNormal);
  float ndv = max(dot(-viewDir, waveNormal), 0.0);
  float fresnel = pow(1.0 - ndv, 3.0);
  fresnel = clamp(0.26 + 0.70 * fresnel, 0.0, 0.94);

  float sunReflect = max(dot(reflDir, normalize(uSunDir)), 0.0);
  vec3 skyRefl = mix(vec3(0.56, 0.72, 0.86), vec3(0.84, 0.90, 0.94), pow(sunReflect, 2.5));
  float specular = pow(sunReflect, 110.0) * 1.25;

  // Silty desert slate-blue water body + shallow ochre sandbar edge transition
  vec3 riverBody = vec3(0.36, 0.45, 0.50);
  vec3 shallowShore = vec3(0.66, 0.52, 0.37);
  vec3 waterCol = mix(riverBody, shallowShore, smoothstep(0.68, 1.0, vEdgeFactor));
  vec3 outgoingLight = mix(waterCol, skyRefl, fresnel) + vec3(1.0, 0.95, 0.85) * specular;

  float shoreFoam = smoothstep(0.86, 0.99, vEdgeFactor) * smoothstep(0.58, 0.88, n1);
  outgoingLight = mix(outgoingLight, vec3(0.86, 0.82, 0.75), shoreFoam * 0.32);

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
  const step = 12;
  const numRows = Math.floor((sEnd - sStart) / step) + 1;
  const cols = 7;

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
    const hw = ps.riverHalfWidth * 1.15;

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
    },
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  return mesh;
}
