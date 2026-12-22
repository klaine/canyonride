import type { DemGridPayload } from './CanyonTerrainKernel';

/** Azimuths & distances (m) at which each vertex looks for sunlit rock around it. */
const AZIMUTH_COUNT = 10;
const RINGS = [
  { dist: 14, weight: 0.2 },
  { dist: 38, weight: 0.3 },
  { dist: 85, weight: 0.3 },
  { dist: 170, weight: 0.2 },
] as const;
/** Brings a vertex deep in shade opposite a sunlit wall to roughly 0.3-0.6. */
const GAIN = 11;
/** Distances (m) of the `scan` bake: close enough together that a cliff, thin in plan, is not stepped over. */
const SCAN_STEPS = [10, 22, 38, 60, 92, 138, 200, 285, 400];
/** Puts rock that sees a big sunlit wall at roughly 0.25-0.4. */
const SCAN_GAIN = 5.0;
/** Distances (m) toward the sun at which terrain can shade a patch of wall. */
const SUN_STEPS = [12, 26, 46, 74, 112, 165, 240, 340, 450];

/**
 * One bounce of sunlight off the canyon walls, baked once per canyon in the terrain worker.
 *
 * Returns, per vertex, a vector pointing toward the surrounding sunlit rock whose length is how much light it
 * sends (packed to signed bytes). The 4th component is -1 to mark baked vertices: meshes without this attribute
 * read WebGL's default of +1 and keep the shader's generic bounce instead.
 *
 * `scan` (what the terrain uses) walks outward per azimuth and weighs each lit patch by the slice of the view it fills above
 * the horizon so far, so tall walls across a wide canyon count and hidden rock does not. Without it, the older
 * fixed-ring bake runs, which misses most steep walls.
 */
export function createBounceBaker(
  grid: DemGridPayload,
  sunDir: { x: number; y: number; z: number },
  sunStrength: number,
  scan = false
): (positions: Float32Array) => Int8Array {
  const { dem, gw, gh, minX, minZ, spanX, spanZ, maxDemY } = grid;
  const cellX = spanX / (gw - 1);
  const cellZ = spanZ / (gh - 1);

  const sunVisible = (x: number, z: number, h: number): number => {
    let vis = 1;
    for (const t of SUN_STEPS) {
      const rayY = h + 2 + sunDir.y * t;
      if (rayY > maxDemY) break;
      const cx = Math.round(x + (sunDir.x * t) / cellX);
      const cz = Math.round(z + (sunDir.z * t) / cellZ);
      if (cx < 0 || cz < 0 || cx >= gw || cz >= gh) break;
      vis = Math.min(vis, 1 - (dem[cz * gw + cx] - rayY) / (3 + t * 0.04));
      if (vis <= 0) return 0;
    }
    return vis;
  };

  // Light leaving each DEM cell, and the cell's normal
  const emit = new Float32Array(gw * gh);
  const nx = new Float32Array(gw * gh);
  const ny = new Float32Array(gw * gh);
  const nz = new Float32Array(gw * gh);
  /** `scan` only: how much sun reaches each cell, whichever way it faces. */
  const sunVis = new Float32Array(scan ? gw * gh : 0);
  for (let z = 1; z < gh - 1; z++) {
    for (let x = 1; x < gw - 1; x++) {
      const i = z * gw + x;
      const h = dem[i];
      const l = dem[i - 1];
      const r = dem[i + 1];
      const b = dem[i - gw];
      const f = dem[i + gw];
      if (scan) {
        if (h > -900) sunVis[i] = sunVisible(x, z, h) * sunStrength;
        continue;
      }
      if (h < -900 || l < -900 || r < -900 || b < -900 || f < -900) continue;
      const gx = (l - r) / (2 * cellX);
      const gz = (b - f) / (2 * cellZ);
      const inv = 1 / Math.sqrt(gx * gx + 1 + gz * gz);
      nx[i] = gx * inv;
      ny[i] = inv;
      nz[i] = gz * inv;
      const facing = nx[i] * sunDir.x + ny[i] * sunDir.y + nz[i] * sunDir.z;
      if (facing > 0.02) emit[i] = facing * sunVisible(x, z, h) * sunStrength;
    }
  }

  const taps = AZIMUTH_COUNT * RINGS.length;
  const offX = new Float32Array(taps);
  const offZ = new Float32Array(taps);
  const dist = new Float32Array(taps);
  const gain = new Float32Array(taps);
  for (let a = 0, k = 0; a < AZIMUTH_COUNT; a++) {
    const angle = (a / AZIMUTH_COUNT) * Math.PI * 2 + 0.2;
    for (const ring of RINGS) {
      offX[k] = Math.cos(angle) * ring.dist;
      offZ[k] = Math.sin(angle) * ring.dist;
      dist[k] = ring.dist;
      gain[k] = (ring.weight * GAIN) / AZIMUTH_COUNT;
      k++;
    }
  }

  const steps = SCAN_STEPS.length;
  const scanX = new Float32Array(AZIMUTH_COUNT);
  const scanZ = new Float32Array(AZIMUTH_COUNT);
  for (let a = 0; a < AZIMUTH_COUNT; a++) {
    const angle = (a / AZIMUTH_COUNT) * Math.PI * 2 + 0.2;
    scanX[a] = Math.cos(angle);
    scanZ[a] = Math.sin(angle);
  }
  const lit = { x: 0, y: 0, z: 0 };
  const scanLight = (x: number, y: number, z: number): void => {
    lit.x = 0;
    lit.y = 0;
    lit.z = 0;
    for (let a = 0; a < AZIMUTH_COUNT; a++) {
      let horizon = -1; // sine of the highest elevation reached so far
      let prevD = 0;
      let prevH = y;
      let prevVis = -1;
      for (let k = 0; k < steps; k++) {
        const d = SCAN_STEPS[k];
        const cx = Math.floor(x + (scanX[a] * d) / cellX);
        const cz = Math.floor(z + (scanZ[a] * d) / cellZ);
        if (cx < 0 || cz < 0 || cx >= gw || cz >= gh) break;
        const i = cz * gw + cx;
        const h = dem[i];
        if (h < -900) continue;
        // The ground between two samples is one face, so a cliff between them is lit as a cliff, not as the plateau
        // behind its rim. It gets the mean sun of its foot and top.
        const rise = h - prevH;
        const run = d - prevD;
        const vis = sunVis[i];
        const sun = prevVis < 0 ? vis : (vis + prevVis) * 0.5;
        prevD = d;
        prevH = h;
        prevVis = vis;
        const dy = h - y;
        const sin = dy / Math.sqrt(d * d + dy * dy);
        if (sin <= horizon) continue;
        const mid = Math.max(-0.95, (sin + horizon) * 0.5);
        const slice = sin - horizon;
        horizon = sin;
        const facing = (-rise * (scanX[a] * sunDir.x + scanZ[a] * sunDir.z) + run * sunDir.y) / Math.sqrt(rise * rise + run * run);
        // k = 0 is the viewer's own slope: it cannot light itself
        if (k === 0 || sun <= 0 || facing <= 0.02) continue;
        const flat = Math.sqrt(1 - mid * mid);
        const light = (facing * sun * slice * SCAN_GAIN) / AZIMUTH_COUNT;
        lit.x += scanX[a] * flat * light;
        lit.y += mid * light;
        lit.z += scanZ[a] * flat * light;
      }
    }
  };

  return (positions) => {
    const count = positions.length / 3;
    const out = new Int8Array(count * 4);
    for (let v = 0; v < count; v++) {
      const x = (positions[v * 3] - minX) / cellX + 0.5;
      const y = positions[v * 3 + 1];
      const z = (positions[v * 3 + 2] - minZ) / cellZ + 0.5;
      let bx = 0;
      let by = 0;
      let bz = 0;
      if (scan) {
        scanLight(x, y, z);
        bx = lit.x;
        by = lit.y;
        bz = lit.z;
      }
      for (let k = 0; !scan && k < taps; k++) {
        const cx = Math.floor(x + offX[k] / cellX);
        const cz = Math.floor(z + offZ[k] / cellZ);
        if (cx < 0 || cz < 0 || cx >= gw || cz >= gh) continue;
        const i = cz * gw + cx;
        if (emit[i] <= 0) continue;
        const dy = dem[i] - y;
        const inv = 1 / Math.sqrt(dist[k] * dist[k] + dy * dy);
        const tx = offX[k] * inv;
        const ty = dy * inv;
        const tz = offZ[k] * inv;
        // Only rock that faces this vertex can light it
        const toward = -(nx[i] * tx + ny[i] * ty + nz[i] * tz);
        if (toward <= 0) continue;
        const light = emit[i] * toward * gain[k];
        bx += tx * light;
        by += ty * light;
        bz += tz * light;
      }
      const len = Math.sqrt(bx * bx + by * by + bz * bz);
      const scale = (len > 1 ? 1 / len : 1) * 127;
      out[v * 4] = Math.round(bx * scale);
      out[v * 4 + 1] = Math.round(by * scale);
      out[v * 4 + 2] = Math.round(bz * scale);
      out[v * 4 + 3] = -127;
    }
    return out;
  };
}
