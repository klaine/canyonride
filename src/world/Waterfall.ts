import * as THREE from 'three';
import {
  CANYON_AERIAL_HAZE_FRAG,
  CANYON_AERIAL_HAZE_PARS,
  CANYON_MACRO_PROBE_PARS,
  CanyonShaderUniforms,
} from '../shaders/CanyonRockMaterial';
import { CanyonPath, FORD_BANK, FORD_DEPTH } from './CanyonPath';
import type { FordDef } from './RunLayout';

/** Height of the fall above the trail, and how far the spill is drawn below it (m). */
const FALL_HEIGHT = 34;
const SPILL_HEIGHT = 48;
const WATER_DEPTH = 0.2;
const MIST_PUFFS = 34;

const WATER_VERT = /* glsl */ `
attribute vec4 aFlow; // across -1..1, metres along the flow, 0 = falling / 1 = flowing over the trail, strength
varying vec4 vFlow;
varying vec3 vCanyonWorldPos;
void main() {
  vFlow = aFlow;
  vCanyonWorldPos = position;
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
}
`;

const WATER_FRAG = /* glsl */ `
uniform float uTime;
varying vec4 vFlow;
${CANYON_AERIAL_HAZE_PARS}
${CANYON_MACRO_PROBE_PARS}

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}

void main() {
  float across = vFlow.x;
  float along = vFlow.y;
  float stream = vFlow.z;
  vec2 lit = sampleCanyonMacroLight(vCanyonWorldPos);
  // Falls fray at the sides; the stream's banks are drawn by the terrain
  float edge = stream > 0.5 ? 1.0 : 1.0 - smoothstep(0.62, 1.0, abs(across) + (noise(vec2(along * 0.45 - uTime * 2.0, across * 2.0)) - 0.5) * 0.35);

  // Falling water: long strands racing down, swaying, and tearing apart the further they fall
  float speed = 9.0;
  across += (noise(vec2(along * 0.22 - uTime * 0.6, 4.0)) - 0.5) * 0.35 + (noise(vec2(along * 0.9 - uTime * 4.0, across * 4.0)) - 0.5) * 0.16;
  float strands = noise(vec2(across * 9.0, along * 0.20 - uTime * speed * 0.20));
  float fine = noise(vec2(across * 27.0 + 3.0, along * 0.55 - uTime * speed * 0.55));
  float clumps = noise(vec2(across * 3.0, along * 0.75 - uTime * speed * 0.75));
  float veil = smoothstep(0.34, 0.95, strands * 0.50 + fine * 0.30 + clumps * 0.35);
  float fallAlpha = edge * vFlow.w * (0.12 + 0.72 * veil);
  vec3 fallCol = mix(vec3(0.30, 0.40, 0.45), vec3(0.80, 0.86, 0.90), veil);

  // Shallow water running over the trail: see-through, with sliding foam & glitter
  vec2 p = vec2(across * 7.0, along * 1.1 - uTime * 2.6);
  float ripple = noise(p) * 0.6 + noise(p * 2.3 + 5.0) * 0.4;
  // Churned white where the fall lands, thinning to a few drifting lines
  float foamLine = 1.0 - abs(noise(p * 1.3 + vec2(0.0, 17.0)) * 2.0 - 1.0);
  float foam = smoothstep(0.86, 1.0, foamLine) * 0.14 + (1.0 - smoothstep(0.5, 4.2, along)) * smoothstep(0.30, 0.75, ripple);
  vec3 toCam = normalize(cameraPosition - vCanyonWorldPos);
  vec2 q = vec2(vCanyonWorldPos.x, vCanyonWorldPos.z) * 3.2 + uTime * vec2(0.9, 1.3);
  vec3 n = normalize(vec3((noise(q) - 0.5) * 0.34, 1.0, (noise(q + 9.0) - 0.5) * 0.34));
  float fresnel = pow(1.0 - max(0.0, dot(n, toCam)), 4.0);
  float glint = pow(max(0.0, dot(reflect(-normalize(uSunDir), n), toCam)), 240.0) * lit.x;
  vec3 streamCol = mix(vec3(0.05, 0.085, 0.085), vec3(0.42, 0.56, 0.68), fresnel);
  streamCol = mix(streamCol, vec3(0.90, 0.94, 0.95), foam);
  float streamAlpha = vFlow.w * edge * clamp(0.46 + 0.40 * fresnel + 0.5 * foam, 0.0, 0.9);

  vec3 albedo = mix(fallCol, streamCol, stream);
  vec3 outgoingLight = albedo * (0.30 * lit.y + 0.95 * lit.x * max(0.25, normalize(uSunDir).y)) + vec3(3.0) * glint * stream;
  float alpha = mix(fallAlpha, streamAlpha, stream);
  if (alpha < 0.01) discard;
  ${CANYON_AERIAL_HAZE_FRAG}
  gl_FragColor = vec4(outgoingLight, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const MIST_VERT = /* glsl */ `
uniform float uTime;
uniform float uPixelsPerUnit;
attribute vec4 aPuff; // drift direction xz, phase, size (m)
varying float vAlpha;
varying vec3 vPos;
void main() {
  float life = fract(uTime * 0.22 + aPuff.z);
  vec3 p = position + vec3(aPuff.x, 0.0, aPuff.y) * life * 4.6;
  p.y += life * 2.4;
  vAlpha = sin(life * 3.14159) * 0.11;
  vPos = p;
  vec4 mv = viewMatrix * vec4(p, 1.0);
  gl_PointSize = min(260.0, aPuff.w * (0.6 + life) * uPixelsPerUnit / max(0.5, -mv.z));
  gl_Position = projectionMatrix * mv;
}
`;

const MIST_FRAG = /* glsl */ `
varying float vAlpha;
varying vec3 vPos;
${CANYON_MACRO_PROBE_PARS}
void main() {
  float r = length(gl_PointCoord * 2.0 - 1.0);
  float a = vAlpha * smoothstep(1.0, 0.1, r);
  if (a < 0.004) discard;
  vec2 lit = sampleCanyonMacroLight(vPos);
  gl_FragColor = vec4(vec3(0.82, 0.88, 0.92) * (0.45 * lit.y + 0.75 * lit.x), a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export interface WaterMaterials {
  water: THREE.ShaderMaterial;
  mist: THREE.ShaderMaterial;
}

export function createWaterMaterials(uniforms: CanyonShaderUniforms): WaterMaterials {
  const shared = {
    uTime: uniforms.uTime,
    uSunDir: uniforms.uSunDir,
    uHazeCoolColor: uniforms.uHazeCoolColor,
    uHazeWarmColor: uniforms.uHazeWarmColor,
    uHazeDensity: uniforms.uHazeDensity,
    uMacroLightTex: uniforms.uMacroLightTex ?? { value: null },
    uMacroLightBounds: uniforms.uMacroLightBounds ?? { value: new THREE.Vector4(0, 0, 0.001, 0.001) },
  };
  return {
    water: new THREE.ShaderMaterial({
      vertexShader: WATER_VERT,
      fragmentShader: WATER_FRAG,
      uniforms: shared,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
    mist: new THREE.ShaderMaterial({
      vertexShader: MIST_VERT,
      fragmentShader: MIST_FRAG,
      uniforms: { ...shared, uPixelsPerUnit: { value: 800 } },
      transparent: true,
      depthWrite: false,
    }),
  };
}

/**
 * A waterfall down the cliff, a shallow stream over the trail, and the spill into the gorge.
 * `cliffAt(s, y)` is how far the cliff face is from the trail centre at that height (m).
 */
export function buildWaterfall(
  path: CanyonPath,
  ford: FordDef,
  materials: WaterMaterials,
  cliffAt: (s: number, y: number) => number
): THREE.Group {
  const centre = path.samplePath(ford.s, 'main');
  const wall = centre.wallSide || -1;
  const waterY = centre.ledgeY - FORD_DEPTH + WATER_DEPTH;
  const positions: number[] = [];
  const flow: number[] = [];
  const indices: number[] = [];

  const strip = (rows: number, cols: number, at: (r: number, u: number) => { s: number; d: number; y: number; flow: [number, number, number] }) => {
    const base = positions.length / 3;
    for (let r = 0; r <= rows; r++) {
      for (let c = 0; c <= cols; c++) {
        const u = (c / cols) * 2 - 1;
        const v = at(r, u);
        const ps = path.samplePath(v.s, 'main');
        positions.push(ps.trailPos.x + ps.right2D.x * v.d, v.y, ps.trailPos.z + ps.right2D.z * v.d);
        flow.push(u, ...v.flow);
      }
    }
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const a = base + r * (cols + 1) + c;
        indices.push(a, a + 1, a + cols + 1, a + 1, a + cols + 2, a + cols + 1);
      }
    }
  };

  // Down the cliff. Once thrown clear of the rock, water never goes back in under an overhang.
  const fallRows = 14;
  const fallCols = 8;
  const fallHalf = ford.halfLength * 0.5;
  const reach: number[][] = [];
  for (let c = 0; c <= fallCols; c++) {
    const s = ford.s + ((c / fallCols) * 2 - 1) * fallHalf;
    let nearest = Infinity;
    reach.push([]);
    for (let r = 0; r <= fallRows; r++) {
      const y = waterY + FALL_HEIGHT * (1 - r / fallRows);
      nearest = Math.min(nearest, Math.max(centre.halfWidth - 0.6, cliffAt(s, y) - 0.4));
      reach[c].push(nearest);
    }
  }
  strip(fallRows, fallCols, (r, u) => {
    const c = Math.round(((u + 1) / 2) * fallCols);
    const t = r / fallRows;
    return {
      s: ford.s + u * fallHalf * (0.55 + 0.45 * t),
      // Neighbouring strands hang together rather than each following its own bit of rock
      d: wall * ((reach[Math.max(0, c - 1)][r] + 2 * reach[c][r] + reach[Math.min(fallCols, c + 1)][r]) / 4),
      y: waterY + FALL_HEIGHT * (1 - t),
      flow: [FALL_HEIGHT * t, 0, Math.min(1, t * 5)],
    };
  });

  // Over the trail. Wider than its bed, so the terrain itself draws the shoreline.
  const upstream = ford.halfLength + 5;
  const downstream = ford.halfLength + FORD_BANK;
  const inner = centre.halfWidth + 1.4;
  const outer = centre.halfWidth + 0.45;
  strip(8, 10, (r, u) => {
    const t = r / 8;
    return {
      s: ford.s + u * (u < 0 ? upstream : downstream),
      d: wall * (inner - (inner + outer) * t),
      y: waterY,
      flow: [t * (inner + outer), 1, 1],
    };
  });

  // Off the edge & down into the gorge
  strip(10, 4, (r, u) => {
    const t = r / 10;
    const drop = SPILL_HEIGHT * t * t;
    return {
      s: ford.s + u * ford.halfLength * 0.75,
      d: -wall * (outer + 1.5 * t),
      y: waterY - drop,
      flow: [drop, 0, 1 - 0.75 * t],
    };
  });

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('aFlow', new THREE.Float32BufferAttribute(flow, 4));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  const water = new THREE.Mesh(geo, materials.water);
  water.renderOrder = 4;
  water.userData.nonBlocking = true;

  const foot = path.toWorld(ford.s, wall * reach[Math.round(fallCols / 2)][fallRows], waterY);
  const mistPos = new Float32Array(MIST_PUFFS * 3);
  const puffs = new Float32Array(MIST_PUFFS * 4);
  for (let i = 0; i < MIST_PUFFS; i++) {
    const along = (path.rng.next() * 2 - 1) * fallHalf;
    mistPos.set([foot.x + centre.tangent2D.x * along, foot.y + path.rng.next() * 0.5, foot.z + centre.tangent2D.z * along], i * 3);
    const spread = path.rng.range(-0.6, 0.6);
    puffs.set(
      [
        -centre.right2D.x * wall + centre.tangent2D.x * spread,
        -centre.right2D.z * wall + centre.tangent2D.z * spread,
        path.rng.next(),
        path.rng.range(1.6, 3.4),
      ],
      i * 4
    );
  }
  const mistGeo = new THREE.BufferGeometry();
  mistGeo.setAttribute('position', new THREE.BufferAttribute(mistPos, 3));
  mistGeo.setAttribute('aPuff', new THREE.BufferAttribute(puffs, 4));
  mistGeo.boundingSphere = new THREE.Sphere(foot.clone(), 12);
  const mist = new THREE.Points(mistGeo, materials.mist);
  mist.renderOrder = 5;
  mist.onBeforeRender = (renderer, _scene, camera) => {
    const height = renderer.getRenderTarget()?.height ?? renderer.domElement.height;
    materials.mist.uniforms.uPixelsPerUnit.value = camera.projectionMatrix.elements[5] * height * 0.5;
  };

  const group = new THREE.Group();
  group.add(water, mist);
  return group;
}
