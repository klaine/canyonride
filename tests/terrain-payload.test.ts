import test from 'node:test';
import assert from 'node:assert/strict';
import { computeCanyonTerrainPayload, type CanyonTerrainPayload } from '../src/world/CanyonTerrainKernel';
import { CanyonPath, type PathBranch } from '../src/world/CanyonPath';
import { createCanyonTheme, type CanyonCustomOptions } from '../src/world/CanyonTheme';

// Properties of the worker's terrain payload that must survive any reshaping of the walls (the hero cliff,
// talus, strata-following geometry) and any legitimate layout change. No golden hashes: circuits and runs may
// change shape; what may not change is that the mesh is deterministic, that the rideable columns sit on the
// physics surface, that rock stays out of the rider's head space, and that chunks meet without seams.

interface Case {
  seed: string;
  opts: CanyonCustomOptions;
}

const CASES: Case[] = [
  { seed: 'KAIBAB-402', opts: {} },
  { seed: 'BRYCE-77', opts: { biome: 'bryce' } },
  { seed: 'HIMAL-9', opts: { biome: 'himalaya' } },
  { seed: 'KAIBAB-402', opts: { route: 'circuit', circuitArchetype: 'stacked_gorge' } },
  { seed: 'KAIBAB-402', opts: { route: 'circuit', circuitArchetype: 'mesa_ring' } },
];

const payloads = new Map<Case, CanyonTerrainPayload>();
function payloadOf(c: Case): CanyonTerrainPayload {
  let p = payloads.get(c);
  if (!p) {
    p = computeCanyonTerrainPayload(c.seed, c.opts);
    payloads.set(c, p);
  }
  return p;
}
const label = (c: Case) => `${c.seed} ${c.opts.route ?? 'descent'} ${c.opts.circuitArchetype ?? c.opts.biome ?? ''}`;

const HERO_L = Math.fround(-1.1);
const HERO_R = Math.fround(1.1);
const isTrailCol = (lat: number) => Math.abs(lat) <= 1.0001;

/**
 * Rideable column blocks of a chunk: runs of columns whose aTrailInfo.x (lateral, -1..1) marks them as trail.
 * The toe is the wall-side end, the lip the drop-side end; heroCols are the hero cliff columns behind the toe.
 */
function trailBlocks(tInfo: Float32Array, totalCols: number) {
  const blocks: { c0: number; c1: number; toe: number; lip: number; heroCols: number[] }[] = [];
  for (let c = 0; c < totalCols; c++) {
    if (!isTrailCol(tInfo[c * 4])) continue;
    const c0 = c;
    while (c + 1 < totalCols && isTrailCol(tInfo[(c + 1) * 4])) c++;
    const c1 = c;
    const heroCols: number[] = [];
    if (c0 > 0 && tInfo[(c0 - 1) * 4] === HERO_L) {
      for (let k = c0 - 1; k >= 0 && tInfo[k * 4] === HERO_L; k--) heroCols.push(k);
      blocks.push({ c0, c1, toe: c0, lip: c1, heroCols });
    } else {
      for (let k = c1 + 1; k < totalCols && tInfo[k * 4] === HERO_R; k++) heroCols.push(k);
      blocks.push({ c0, c1, toe: c1, lip: c0, heroCols });
    }
  }
  return blocks;
}

test('terrain payload is a pure function of seed and options: two builds give identical bytes', () => {
  const c = CASES[0];
  const a = payloadOf(c);
  const b = computeCanyonTerrainPayload(c.seed, c.opts);
  assert.equal(a.chunks.length, b.chunks.length);
  const same = (x: ArrayBufferView, y: ArrayBufferView, what: string) => {
    const bx = new Uint8Array(x.buffer, x.byteOffset, x.byteLength);
    const by = new Uint8Array(y.buffer, y.byteOffset, y.byteLength);
    assert.equal(bx.length, by.length, what);
    let diff = -1;
    for (let i = 0; i < bx.length; i++) if (bx[i] !== by[i]) { diff = i; break; }
    assert.equal(diff, -1, `${what} differs at byte ${diff}`);
  };
  for (let i = 0; i < a.chunks.length; i++) {
    const x = a.chunks[i], y = b.chunks[i];
    for (const k of ['positions', 'normals', 'trailInfos', 'geoMetas', 'wallMetas', 'bounce', 'uvs', 'indices'] as const) {
      same(x[k], y[k], `chunk ${i} ${k}`);
    }
  }
  same(a.demGrid.dem, b.demGrid.dem, 'dem');
  same(a.probeData.halfRgba, b.probeData.halfRgba, 'macro probe');
});

test('every chunk has the same column layout, two or four trail blocks, and a hero cliff behind each toe', () => {
  for (const c of CASES) {
    const p = payloadOf(c);
    const cols = p.chunks[0].totalCols;
    const first = trailBlocks(p.chunks[0].trailInfos, cols).map((b) => `${b.c0}-${b.c1}`).join(',');
    for (const ch of p.chunks) {
      assert.equal(ch.totalCols, cols, label(c));
      const blocks = trailBlocks(ch.trailInfos, cols);
      assert.ok(blocks.length === 2 || blocks.length === 4, `${label(c)}: ${blocks.length} trail blocks`);
      assert.equal(blocks.map((b) => `${b.c0}-${b.c1}`).join(','), first, `${label(c)}: trail columns move between chunks`);
      for (const b of blocks) assert.ok(b.heroCols.length >= 6, `${label(c)}: trail block ${b.c0}-${b.c1} has no hero cliff`);
    }
  }
});

test('rock stays out of the head space above the trail', () => {
  // Hero cliff vertices less than 2.4 m above the trail (the headClear band) must stay behind the toe by the
  // kernel's floor of 0.65 m x trail weight, whatever the slab displacement does above them.
  for (const c of CASES) {
    const p = payloadOf(c);
    let checked = 0;
    let worst = -Infinity;
    let worstAt = '';
    for (let ci = 0; ci < p.chunks.length; ci++) {
      const ch = p.chunks[ci];
      const tc = ch.totalCols, P = ch.positions, T = ch.trailInfos;
      const blocks = trailBlocks(T, tc);
      for (let r = 0; r < ch.numRows; r++) {
        for (const b of blocks) {
          const mid = r * tc + ((b.c0 + b.c1) >> 1);
          const w = T[mid * 4 + 1];
          if (w < 0.5) continue;
          const vt = r * tc + b.toe, vl = r * tc + b.lip;
          let dx = P[vl * 3] - P[vt * 3], dz = P[vl * 3 + 2] - P[vt * 3 + 2];
          const len = Math.hypot(dx, dz) || 1;
          dx /= len;
          dz /= len;
          const midY = P[mid * 3 + 1];
          for (const hc of b.heroCols) {
            const vh = r * tc + hc;
            if (P[vh * 3 + 1] - midY >= 2.4) continue;
            checked++;
            const intrusion = (P[vh * 3] - P[vt * 3]) * dx + (P[vh * 3 + 2] - P[vt * 3 + 2]) * dz;
            const slack = intrusion + 0.65 * w;
            if (slack > worst) {
              worst = slack;
              worstAt = `chunk ${ci} row ${r} col ${hc}: ${intrusion.toFixed(3)} m past the toe at trail weight ${w.toFixed(2)}`;
            }
          }
        }
      }
    }
    assert.ok(checked > 50, `${label(c)}: only ${checked} hero vertices in head space`);
    assert.ok(worst <= 0.01, `${label(c)}: ${worstAt}`);
  }
});

test('trail vertices lie on the physics surface of linear runs', () => {
  // Rows where a structure (trestle deck, over-under, loops, the span over a hall's chasm) carries the rider above the carved terrain are skipped,
  // and so are bridges, pits, gap air and kickers, which the surface query reports itself.
  const structures = new Set(['trestle', 'over_under', 'death_loop', 'corkscrew', 'halls']);
  for (const c of CASES.filter((x) => !x.opts.route)) {
    const p = payloadOf(c);
    const path = new CanyonPath(c.seed, createCanyonTheme(c.seed, c.opts), c.opts.route, {});
    const skip = path.layout.sections.filter((x) => structures.has(x.type)).map((x) => [x.sStart - 6, x.sEnd + 6]);
    const errs: number[] = [];
    const branches: PathBranch[] = ['main', 'alt'];
    for (const ch of p.chunks) {
      const tc = ch.totalCols, P = ch.positions, T = ch.trailInfos, U = ch.uvs;
      for (let r = 0; r < ch.numRows; r++) {
        const s = U[r * tc * 2 + 1] / 0.02;
        if (s < 2 || s > path.totalLength - 2 || skip.some(([a, b]) => s >= a && s <= b)) continue;
        const samples = branches.map((b) => path.samplePath(s, b));
        for (let col = 0; col < tc; col++) {
          const v = r * tc + col;
          if (T[v * 4 + 1] < 0.999 || !isTrailCol(T[v * 4])) continue;
          let best = Infinity;
          for (let bi = 0; bi < 2; bi++) {
            const ps = samples[bi];
            if (bi === 1 && ps.trailPos.distanceTo(samples[0].trailPos) < 0.01) continue;
            const d = (P[v * 3] - ps.trailPos.x) * ps.right2D.x + (P[v * 3 + 2] - ps.trailPos.z) * ps.right2D.z;
            const q = path.getSurfaceInfo(s, d, undefined, branches[bi]);
            if (!q.isOnLedge || q.isPit || q.isGapAir || q.isKicker || q.onBridgeStyle) continue;
            if (d < q.minLedgeD + 0.4 || d > q.maxLedgeD - 0.4) continue;
            best = Math.min(best, Math.abs(P[v * 3 + 1] - q.groundY));
          }
          if (best < Infinity) errs.push(best);
        }
      }
    }
    errs.sort((a, b) => a - b);
    assert.ok(errs.length > 5000, `${label(c)}: only ${errs.length} trail vertices checked`);
    const p99 = errs[Math.floor(errs.length * 0.99)];
    const over = errs.filter((e) => e > 0.5).length / errs.length;
    assert.ok(p99 < 0.1, `${label(c)}: 99th percentile trail height error ${p99.toFixed(3)} m`);
    assert.ok(over < 0.01, `${label(c)}: ${(over * 100).toFixed(2)}% of trail vertices more than 0.5 m off the surface`);
  }
});

test('chunk boundary rows match their neighbours', () => {
  for (const c of CASES) {
    const p = payloadOf(c);
    const n = p.chunks.length;
    const ring = Boolean(c.opts.circuitArchetype === 'mesa_ring');
    let seams = 0;
    for (let i = 0; i < (ring ? n : n - 1); i++) {
      const a = p.chunks[i], b = p.chunks[(i + 1) % n];
      if (i + 1 < n) assert.ok(Math.abs(a.sEnd - b.sStart) < 1e-6, `${label(c)}: chunks ${i}/${i + 1} leave a gap in s`);
      const tc = a.totalCols, last = (a.numRows - 1) * tc;
      const stepA = (a.sEnd - a.sStart) / (a.numRows - 1), stepB = (b.sEnd - b.sStart) / (b.numRows - 1);
      // Normals only agree where both chunks use the same row step (their overlap rows sit at the same s).
      const sameStep = Math.abs(stepA - stepB) < 1e-6;
      for (let col = 0; col < tc; col++) {
        for (let k = 0; k < 3; k++) {
          const pa = a.positions[(last + col) * 3 + k], pb = b.positions[col * 3 + k];
          assert.ok(Math.abs(pa - pb) < 1e-3, `${label(c)}: seam ${i} col ${col} position ${pa} vs ${pb}`);
          if (sameStep) {
            const na = a.normals[(last + col) * 3 + k], nb = b.normals[col * 3 + k];
            assert.ok(Math.abs(na - nb) < 1e-3, `${label(c)}: seam ${i} col ${col} normal ${na} vs ${nb}`);
          }
        }
        // Baked wall weathering (aWallMeta) is keyed on s and world position, so it meets too (lap seam included)
        for (let k = 0; k < 4; k++) {
          const wa = a.wallMetas[(last + col) * 4 + k], wb = b.wallMetas[col * 4 + k];
          assert.ok(Math.abs(wa - wb) <= 1, `${label(c)}: seam ${i} col ${col} wall meta ${k}: ${wa} vs ${wb}`);
        }
        if (sameStep) seams++;
      }
    }
    assert.ok(seams > 0, `${label(c)}: no seam compared`);
  }
});
