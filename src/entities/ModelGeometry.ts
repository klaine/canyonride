import * as THREE from 'three';
import { IS_MOBILE_LITE } from '../core/DeviceProfile';

/**
 * Small modelling toolkit for the bike & rider: smooth lofted bodies, bent plastic panels, and a baker that
 * collapses every static part of a moving joint into one mesh per material.
 */

export type Vec3 = readonly [number, number, number];

/** Scales every curve's tessellation: about 65k triangles for bike & rider on desktop, half that on phones. */
const DETAIL = IS_MOBILE_LITE ? 0.45 : 0.7;
const tessellate = (count: number, min: number) => Math.max(min, Math.round(count * DETAIL));

export interface LoftSection {
  /** Centre of this cross-section. */
  p: Vec3;
  /** Half-width, and half-height above / below the centre (below defaults to above). */
  w: number;
  h: number;
  hb?: number;
}

export interface LoftOptions {
  /** Cross-section squareness: 2 = ellipse, 3-4 = rounded box. */
  n?: number;
  /** Direction the `h` side of each section points toward. */
  up?: Vec3;
  segments?: number;
  steps?: number;
  /** How far the rounded end caps bulge past the first & last section (m). */
  round?: number;
  /** Radius multiplier for folds & wrinkles; v = 0..1 along, a = angle around. */
  wrinkle?: (v: number, a: number) => number;
}

function catmull(a: number, b: number, c: number, d: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return 0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (3 * b - a - 3 * c + d) * t3);
}

/** Catmull-Rom through evenly spaced values, u in 0..1, clamped at the ends. */
function spline(values: readonly number[], u: number): number {
  const last = values.length - 1;
  const x = Math.max(0, Math.min(last, u * last));
  const i = Math.min(last - 1, Math.floor(x));
  const at = (k: number) => values[Math.max(0, Math.min(last, k))];
  return catmull(at(i - 1), at(i), at(i + 1), at(i + 2), x - i);
}

/** Skins a smooth closed body through a spine of superellipse cross-sections. */
export function loft(sections: readonly LoftSection[], options: LoftOptions = {}): THREE.BufferGeometry {
  const { n = 2, up = [0, 1, 0], round = 0.01, wrinkle } = options;
  const segments = tessellate(options.segments ?? 18, 5);
  const steps = tessellate(options.steps ?? sections.length * 4, sections.length - 1);
  const channel = (f: (s: LoftSection) => number) => sections.map(f);
  const px = channel((s) => s.p[0]);
  const py = channel((s) => s.p[1]);
  const pz = channel((s) => s.p[2]);
  const ws = channel((s) => s.w);
  const hs = channel((s) => s.h);
  const hbs = channel((s) => s.hb ?? s.h);
  const pointAt = (u: number) => new THREE.Vector3(spline(px, u), spline(py, u), spline(pz, u));

  // [position along spine, scale, push past the end]: quarter-circle caps at both ends
  const rows: [number, number, number][] = [];
  const CAP = 3;
  for (let i = 0; i < CAP; i++) {
    const t = ((CAP - i) / CAP) * Math.PI * 0.5;
    rows.push([0, Math.cos(t), -Math.sin(t)]);
  }
  for (let i = 0; i <= steps; i++) rows.push([i / steps, 1, 0]);
  for (let i = 1; i <= CAP; i++) {
    const t = (i / CAP) * Math.PI * 0.5;
    rows.push([1, Math.cos(t), Math.sin(t)]);
  }

  const positions: number[] = [];
  const uvs: number[] = [];
  const upRef = new THREE.Vector3(...up);
  const right = new THREE.Vector3();
  const upDir = new THREE.Vector3();
  const tangent = new THREE.Vector3();
  const v = new THREE.Vector3();
  const pow = 2 / n;
  rows.forEach(([u, scale, push], r) => {
    tangent.subVectors(pointAt(Math.min(1, u + 0.02)), pointAt(Math.max(0, u - 0.02))).normalize();
    right.crossVectors(upRef, tangent).normalize();
    upDir.crossVectors(tangent, right);
    const centre = pointAt(u).addScaledVector(tangent, push * round);
    const w = spline(ws, u);
    const h = spline(hs, u);
    const hb = spline(hbs, u);
    for (let s = 0; s <= segments; s++) {
      const a = ((s % segments) / segments) * Math.PI * 2;
      const c = Math.cos(a);
      const si = Math.sin(a);
      const fold = scale * (wrinkle ? wrinkle(u, a) : 1);
      v.copy(centre)
        .addScaledVector(right, Math.sign(c) * Math.pow(Math.abs(c), pow) * w * fold)
        .addScaledVector(upDir, Math.sign(si) * Math.pow(Math.abs(si), pow) * (si > 0 ? h : hb) * fold);
      positions.push(v.x, v.y, v.z);
      uvs.push(s / segments, r / (rows.length - 1));
    }
  });

  const stride = segments + 1;
  const indices: number[] = [];
  for (let r = 0; r < rows.length - 1; r++) {
    for (let s = 0; s < segments; s++) {
      const a = r * stride + s;
      indices.push(a, a + 1, a + stride, a + 1, a + stride + 1, a + stride);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  // The first & last column share positions but not vertices; average them so no seam shows
  const normal = geo.attributes.normal;
  for (let r = 0; r < rows.length; r++) {
    const a = r * stride;
    const b = a + segments;
    v.set(normal.getX(a) + normal.getX(b), normal.getY(a) + normal.getY(b), normal.getZ(a) + normal.getZ(b)).normalize();
    normal.setXYZ(a, v.x, v.y, v.z);
    normal.setXYZ(b, v.x, v.y, v.z);
  }
  return geo;
}

/** A tube with rounded ends through the given points: bars, hoses, fingers. */
export function rod(points: readonly Vec3[], radius: number | readonly number[], options: LoftOptions = {}): THREE.BufferGeometry {
  const radii = typeof radius === 'number' ? points.map(() => radius) : radius;
  return loft(
    points.map((p, i) => ({ p, w: radii[i], h: radii[i] })),
    { segments: 10, round: Math.min(...radii) * 0.8, ...options }
  );
}

/**
 * A bent plastic or sheet-metal panel: a smooth surface through a grid of control points, with thickness.
 * `grid[row][col]`; texture u runs along columns (reversed by flipU), v runs from the first row (top) down.
 */
export function panel(
  grid: readonly (readonly Vec3[])[],
  thickness: number,
  options: { segU?: number; segV?: number; flipU?: boolean } = {}
): THREE.BufferGeometry {
  const { flipU = false } = options;
  const segU = tessellate(options.segU ?? 14, 4);
  const segV = tessellate(options.segV ?? 10, 3);
  const at = (u: number, v: number): THREE.Vector3 => {
    const axis = (k: 0 | 1 | 2) => spline(grid.map((row) => spline(row.map((p) => p[k]), u)), v);
    return new THREE.Vector3(axis(0), axis(1), axis(2));
  };
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const E = 0.01;
  const top: THREE.Vector3[][] = [];
  const bottom: THREE.Vector3[][] = [];
  for (let j = 0; j <= segV; j++) {
    top.push([]);
    bottom.push([]);
    for (let i = 0; i <= segU; i++) {
      const u = i / segU;
      const v = j / segV;
      const du = at(Math.min(1, u + E), v).sub(at(Math.max(0, u - E), v));
      const dv = at(u, Math.min(1, v + E)).sub(at(u, Math.max(0, v - E)));
      const nrm = du.cross(dv).normalize().multiplyScalar(thickness * 0.5);
      const p = at(u, v);
      top[j].push(p.clone().add(nrm));
      bottom[j].push(p.sub(nrm));
    }
  }
  const push = (p: THREE.Vector3, i: number, j: number): number => {
    positions.push(p.x, p.y, p.z);
    uvs.push(flipU ? 1 - i / segU : i / segU, 1 - j / segV);
    return positions.length / 3 - 1;
  };
  const face = (pts: THREE.Vector3[][], flip: boolean): void => {
    const ids = pts.map((row, j) => row.map((p, i) => push(p, i, j)));
    for (let j = 0; j < segV; j++) {
      for (let i = 0; i < segU; i++) {
        const [a, b, c, d] = [ids[j][i], ids[j][i + 1], ids[j + 1][i], ids[j + 1][i + 1]];
        if (flip) indices.push(a, c, b, b, c, d);
        else indices.push(a, b, c, b, d, c);
      }
    }
  };
  face(top, false);
  face(bottom, true);
  const rim = (cells: [number, number][], flip: boolean): void => {
    const t = cells.map(([i, j]) => push(top[j][i], i, j));
    const b = cells.map(([i, j]) => push(bottom[j][i], i, j));
    for (let k = 0; k < cells.length - 1; k++) {
      if (flip) indices.push(b[k], t[k], b[k + 1], b[k + 1], t[k], t[k + 1]);
      else indices.push(b[k], b[k + 1], t[k], b[k + 1], t[k + 1], t[k]);
    }
  };
  const along = (count: number, f: (k: number) => [number, number]) => Array.from({ length: count + 1 }, (_, k) => f(k));
  rim(along(segU, (i) => [i, 0]), false);
  rim(along(segU, (i) => [i, segV]), true);
  rim(along(segV, (j) => [0, j]), true);
  rim(along(segV, (j) => [segU, j]), false);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

const DUST_NOISE_GLSL = /* glsl */ `
float dustHash(vec3 p) {
  p = fract(p * 0.3183099 + vec3(0.11, 0.17, 0.13));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float dustNoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(dustHash(i), dustHash(i + vec3(1, 0, 0)), f.x), mix(dustHash(i + vec3(0, 1, 0)), dustHash(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(dustHash(i + vec3(0, 0, 1)), dustHash(i + vec3(1, 0, 1)), f.x), mix(dustHash(i + vec3(0, 1, 1)), dustHash(i + vec3(1, 1, 1)), f.x), f.y),
    f.z
  );
}
`;

/** Settles patchy canyon dust on a bike or rider material, dulling its color, shine & metal. */
export function applyTrailDust(mat: THREE.MeshStandardMaterial, amount: number): void {
  const prevCompile = mat.onBeforeCompile;
  const prevKey = mat.customProgramCacheKey;
  const key = prevKey.call(mat);
  mat.customProgramCacheKey = () => `${key}|dust-${amount.toFixed(2)}`;
  mat.onBeforeCompile = (shader, renderer) => {
    prevCompile.call(mat, shader, renderer);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vDustPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvDustPos = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vDustPos;\n${DUST_NOISE_GLSL}`)
      .replace(
        // First chunk after color, roughness & metalness are all settled
        '#include <normal_fragment_begin>',
        `{
          float trailDust = dustNoise(vDustPos * 5.0) * 0.5 + dustNoise(vDustPos * 17.0) * 0.3 + dustNoise(vDustPos * 60.0) * 0.2;
          trailDust = smoothstep(0.22, 0.9, trailDust) * ${amount.toFixed(3)};
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.36, 0.20, 0.11), trailDust);
          roughnessFactor = mix(roughnessFactor, 0.95, trailDust);
          metalnessFactor *= 1.0 - trailDust;
        }
        #include <normal_fragment_begin>`
      );
  };
}

/**
 * One material for every untextured part. Color comes from vertex colors; roughness, metalness & crevice
 * occlusion come from `aSurface`, all baked from the parts' own materials by `bakeJoint`.
 */
export function createHardwareMaterial(): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 1, envMapIntensity: 0.55 });
  mat.customProgramCacheKey = () => 'hardware-v1';
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 aSurface;\nvarying vec3 vSurface;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSurface = aSurface;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSurface;')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vSurface.x;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vSurface.y;')
      .replace(
        '#include <aomap_fragment>',
        `#include <aomap_fragment>
        {
          float cavAO = clamp(1.0 - vSurface.z, 0.36, 1.0);
          reflectedLight.indirectDiffuse *= cavAO;
          reflectedLight.indirectSpecular *= cavAO;
          reflectedLight.directDiffuse *= mix(1.0, cavAO, 0.38);
        }`
      );
  };
  return mat;
}

/**
 * Merges every mesh under `joint` into one mesh per material, so a joint costs a handful of draws however
 * detailed it is. Meshes using a `swatch` material all end up in the single `hardware` mesh.
 * `keep` lists child joints and individually animated meshes, which are left alone with everything below them.
 */
export function bakeJoint(
  joint: THREE.Object3D,
  keep: ReadonlySet<THREE.Object3D>,
  swatches: ReadonlySet<THREE.Material>,
  hardware: THREE.MeshStandardMaterial,
  register: (geo: THREE.BufferGeometry) => THREE.BufferGeometry
): void {
  joint.updateMatrixWorld(true);
  const toJoint = new THREE.Matrix4().copy(joint.matrixWorld).invert();
  const batches = new Map<THREE.Material, { mesh: THREE.Mesh; matrix: THREE.Matrix4 }[]>();
  const visit = (obj: THREE.Object3D): void => {
    for (const child of [...obj.children]) {
      if (keep.has(child)) continue;
      visit(child);
      const mesh = child as THREE.Mesh;
      if (!mesh.isMesh) continue;
      const source = mesh.material as THREE.Material;
      const target = swatches.has(source) ? hardware : source;
      const list = batches.get(target) ?? [];
      list.push({ mesh, matrix: new THREE.Matrix4().multiplyMatrices(toJoint, mesh.matrixWorld) });
      batches.set(target, list);
      // Its own children were baked above or are kept joints; re-home any that remain
      for (const rest of [...mesh.children]) obj.attach(rest);
      obj.remove(mesh);
    }
  };
  visit(joint);

  const p = new THREE.Vector3();
  const n = new THREE.Vector3();
  const normalMat = new THREE.Matrix3();
  for (const [material, parts] of batches) {
    const isHardware = material === hardware;
    const pos: number[] = [];
    const nrm: number[] = [];
    const uv: number[] = [];
    const col: number[] = [];
    const surf: number[] = [];
    const idx: number[] = [];
    for (const { mesh, matrix } of parts) {
      const geo = mesh.geometry;
      const base = pos.length / 3;
      const { position, normal, uv: uvAttr, aCavityOcc } = geo.attributes;
      const look = mesh.material as THREE.MeshStandardMaterial;
      normalMat.getNormalMatrix(matrix);
      for (let i = 0; i < position.count; i++) {
        p.fromBufferAttribute(position, i).applyMatrix4(matrix);
        n.fromBufferAttribute(normal, i).applyMatrix3(normalMat).normalize();
        pos.push(p.x, p.y, p.z);
        nrm.push(n.x, n.y, n.z);
        if (isHardware) {
          col.push(look.color.r, look.color.g, look.color.b);
          surf.push(look.roughness, look.metalness, aCavityOcc ? aCavityOcc.getX(i) : 0);
        } else {
          uv.push(uvAttr ? uvAttr.getX(i) : 0, uvAttr ? uvAttr.getY(i) : 0);
        }
      }
      if (geo.index) for (let i = 0; i < geo.index.count; i++) idx.push(base + geo.index.getX(i));
      else for (let i = 0; i < position.count; i++) idx.push(base + i);
    }
    const merged = register(new THREE.BufferGeometry());
    merged.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    merged.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    if (isHardware) {
      merged.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      merged.setAttribute('aSurface', new THREE.Float32BufferAttribute(surf, 3));
    } else {
      merged.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    }
    merged.setIndex(idx);
    const baked = new THREE.Mesh(merged, material);
    baked.castShadow = true;
    baked.receiveShadow = true;
    joint.add(baked);
  }
}
