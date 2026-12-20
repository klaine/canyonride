import test from 'node:test';
import assert from 'node:assert/strict';
import { createCanyonTheme } from '../src/world/CanyonTheme';
import { CanyonPath } from '../src/world/CanyonPath';
import { createStrataColumn, type StrataColumn } from '../src/world/StrataProfile';
import {
  BED_CYCLIC_THICK_RANGE,
  BED_CYCLIC_THIN_RANGE,
  BED_MARKER_RANGE,
  BED_MASSIVE_RANGE,
  BED_THIN_RANGE,
  BedRegime,
  bedIndexAt,
  bedThicknessAt,
  contactDistanceAt,
  contactStrengthAt,
  createBedQuery,
  createBedTable,
  depthBelowLipAt,
  queryBedInto,
  type BedTable,
} from '../src/world/StrataBeds';

// [seed, biome, FNV-1a of hardnessLut bytes, of retreatLut bytes, descent strataMaxY],
// recorded before StrataBeds.ts existed. The geometry LUTs must never move with the bed table.
const SEEDS: ReadonlyArray<readonly [string, string, string, string, number]> = [
  ['KAIBAB-402', 'kaibab', 'd28edd15', '7c0c56ce', 595],
  ['BRIGHT-118', 'kaibab', 'ed93d66f', 'b691cb9e', 569],
  ['COLORADO-733', 'kaibab', 'cc196ed3', '89225583', 266],
  ['VERMILION-311', 'vermilion', '922cfd5c', 'fe86ec06', 250],
  ['ZION-207', 'vermilion', '41ec005f', '4d52c722', 676],
  ['NAVAJO-905', 'vermilion', 'be76ff85', '40001199', 800],
  ['BLACKGORGE-144', 'black_gorge', 'bb0b18d5', '6d823fa7', 250],
  ['VISHNU-650', 'black_gorge', '133d55c3', '4bdea3ce', 831],
  ['GUNNISON-382', 'black_gorge', 'd29be720', '9f7a1b05', 935],
  ['BRYCE-219', 'bryce', '94190e65', '970ac387', 753],
  ['ESCALANTE-561', 'bryce', '422cd76e', 'b100b723', 512],
  ['ARCHES-808', 'bryce', '6f1c6bc9', 'e62b9125', 485],
  ['PAINTED-123', 'painted', 'b2fe48ad', '95719fd0', 361],
  ['SUPAI-470', 'painted', 'a11b0d80', '2d4f4c97', 273],
  ['CHINLE-936', 'painted', '08e0d929', 'c459043c', 480],
  ['MARBLE-245', 'marble', 'a83ddd0a', '7037ed41', 766],
  ['REDWALL-618', 'marble', 'f24928d7', 'd0ed1219', 624],
  ['TOROWEAP-377', 'marble', 'ff8558b6', 'd5b595d3', 896],
  ['ALPINE-512', 'alpine_gorge', '96c8bc1a', 'b3f953e0', 856],
  ['DOLOMITE-289', 'alpine_gorge', '0dd76506', '87d7e33b', 572],
  ['MATTERHORN-743', 'alpine_gorge', 'f4e5356b', '66843168', 250],
  ['HIMALAYA-166', 'himalaya', '896a8f15', '25028b3c', 565],
  ['KHUMBU-834', 'himalaya', '3599717f', 'ecd697ba', 663],
  ['KARAKORAM-455', 'himalaya', '707ffd7c', '6c55b916', 730],
];
const ROWS = 8;

function fnv(a: Float32Array): string {
  const b = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  let h = 2166136261 >>> 0;
  for (let i = 0; i < b.length; i++) {
    h ^= b[i];
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

const columns = new Map<string, StrataColumn>();
function columnOf(seed: string): StrataColumn {
  let c = columns.get(seed);
  if (!c) {
    c = createStrataColumn(createCanyonTheme(seed).formations, seed);
    columns.set(seed, c);
  }
  return c;
}

function rangeOf(regime: number): readonly [number, number] {
  switch (regime) {
    case BedRegime.massive:
      return BED_MASSIVE_RANGE;
    case BedRegime.thin:
      return BED_THIN_RANGE;
    case BedRegime.cyclicThick:
      return BED_CYCLIC_THICK_RANGE;
    case BedRegime.cyclicThin:
      return BED_CYCLIC_THIN_RANGE;
    default:
      return BED_MARKER_RANGE;
  }
}

/** True when bed i fills the whole stretch between hard edges (formation contacts or a marker). */
function fillsSegment(t: BedTable, i: number): boolean {
  const edgeBelow = i === 0 || t.formation[i - 1] !== t.formation[i] || t.marker[i - 1] === 1;
  const edgeAbove = i === t.count - 1 || t.formation[i + 1] !== t.formation[i] || t.marker[i + 1] === 1;
  return edgeBelow && edgeAbove;
}

function tableSignature(t: BedTable): string {
  return JSON.stringify([
    t.count,
    t.spanM,
    Array.from(t.topM),
    Array.from(t.hardness),
    Array.from(t.toneValue),
    Array.from(t.toneWarm),
    Array.from(t.regime),
    Array.from(t.marker),
    Array.from(t.lipTop),
  ]);
}

test('seeds resolve to the biomes and strataMaxY the table was recorded with', () => {
  for (const [seed, biome, , , maxY] of SEEDS) {
    const theme = createCanyonTheme(seed);
    assert.equal(theme.biomeId, biome, seed);
    assert.equal(new CanyonPath(seed, theme, 'descent', {}).strataMaxY, maxY, seed);
  }
});

test('hardness and retreat LUTs are unchanged by building bed tables', () => {
  for (const [seed, , hard, retreat, maxY] of SEEDS) {
    const col = columnOf(seed);
    assert.equal(fnv(col.hardnessLut), hard, `${seed} hardnessLut`);
    assert.equal(fnv(col.retreatLut), retreat, `${seed} retreatLut`);
    for (let row = 0; row < ROWS; row++) createBedTable(col, seed, maxY, row);
    assert.equal(fnv(col.hardnessLut), hard, `${seed} hardnessLut after createBedTable`);
    assert.equal(fnv(col.retreatLut), retreat, `${seed} retreatLut after createBedTable`);
    const fresh = createStrataColumn(createCanyonTheme(seed).formations, seed);
    assert.equal(fnv(fresh.hardnessLut), hard, `${seed} fresh hardnessLut`);
    assert.equal(fnv(fresh.retreatLut), retreat, `${seed} fresh retreatLut`);
  }
});

test('same inputs give identical tables; rows and seeds differ', () => {
  for (const [seed, , , , maxY] of SEEDS) {
    const col = columnOf(seed);
    const a0 = tableSignature(createBedTable(col, seed, maxY, 0));
    assert.equal(tableSignature(createBedTable(col, seed, maxY, 0)), a0, seed);
    const freshCol = createStrataColumn(createCanyonTheme(seed).formations, seed);
    assert.equal(tableSignature(createBedTable(freshCol, seed, maxY)), a0, `${seed} default row is 0`);
    const a3 = tableSignature(createBedTable(col, seed, maxY, 3));
    assert.equal(tableSignature(createBedTable(col, seed, maxY, 3)), a3, `${seed} row 3`);
    assert.notEqual(a3, a0, `${seed} row 3 is its own draw`);
  }
  const k = columnOf('KAIBAB-402');
  assert.notEqual(
    tableSignature(createBedTable(k, 'KAIBAB-402', 595)),
    tableSignature(createBedTable(k, 'KAIBAB-403', 595)),
    'the seed hash drives the draw'
  );
});

test('beds tile the column with no gaps or overlaps, and formation boundaries are contacts in every row', () => {
  for (const [seed, , , , pathMaxY] of SEEDS) {
    const col = columnOf(seed);
    const nF = col.formations.length;
    for (const maxY of [pathMaxY, 120, 1140]) {
      for (let row = 0; row < ROWS; row++) {
        const t = createBedTable(col, seed, maxY, row);
        const tag = `${seed} maxY ${maxY} row ${row}`;
        assert.equal(t.spanM, Math.max(180, maxY), tag);
        assert.ok(t.count >= nF, tag);
        assert.equal(t.bottomT[0], 0, tag);
        assert.equal(t.bottomM[0], 0, tag);
        assert.equal(t.topT[t.count - 1], 1, tag);
        assert.equal(t.topM[t.count - 1], t.spanM, tag);
        for (let i = 0; i < t.count; i++) {
          assert.ok(t.thickM[i] > 0, `${tag} bed ${i} has thickness`);
          assert.ok(Math.abs(t.thickM[i] - (t.topM[i] - t.bottomM[i])) < 1e-9, tag);
          assert.ok(Math.abs(t.topT[i] * t.spanM - t.topM[i]) < 1e-6, tag);
          if (i > 0) {
            assert.equal(t.bottomT[i], t.topT[i - 1], `${tag} bed ${i} starts where ${i - 1} ends`);
            assert.equal(t.bottomM[i], t.topM[i - 1], `${tag} bed ${i} metres`);
            assert.ok(t.formation[i] >= t.formation[i - 1], tag);
          }
        }
        // Every formation boundary is exactly a bed top, the same value in every row.
        assert.equal(t.formationT.length, nF + 1, tag);
        for (let f = 0; f < nF; f++) {
          const boundary = f === nF - 1 ? 1 : col.formations[f].t1;
          assert.equal(t.formationT[f + 1], boundary, tag);
          let found = false;
          for (let i = 0; i < t.count; i++) {
            if (t.topT[i] === boundary && t.formation[i] === f && (i === t.count - 1 || t.formation[i + 1] === f + 1)) {
              found = true;
            }
          }
          assert.ok(found, `${tag} boundary of ${col.formations[f].name} is a contact`);
        }
      }
    }
  }
});

test('bed thicknesses stay inside their regime and markers are 1-3 per seed in every row', () => {
  const regimeCounts = new Map<number, number>();
  for (const [seed, , , , maxY] of SEEDS) {
    const col = columnOf(seed);
    let markerFormations = '';
    for (let row = 0; row < ROWS; row++) {
      const t = createBedTable(col, seed, maxY, row);
      const tag = `${seed} row ${row}`;
      for (let i = 0; i < t.count; i++) {
        const unitHard = col.formations[t.formation[i]].hardness;
        const r = t.regime[i];
        regimeCounts.set(r, (regimeCounts.get(r) ?? 0) + 1);
        if (r === BedRegime.massive) assert.ok(unitHard > 0.75, tag);
        if (r === BedRegime.thin) assert.ok(unitHard < 0.45, tag);
        if (r === BedRegime.cyclicThick || r === BedRegime.cyclicThin) assert.ok(unitHard >= 0.45 && unitHard <= 0.75, tag);
        assert.equal(r === BedRegime.marker, t.marker[i] === 1, tag);
        const [lo, hi] = rangeOf(r);
        const th = t.thickM[i];
        const inRange = th >= lo - 1e-6 && th <= hi + 1e-6;
        // A stretch shorter than the thinnest bed of its regime is a single bed.
        assert.ok(inRange || (th < lo && fillsSegment(t, i)), `${tag} bed ${i} regime ${r} ${th.toFixed(3)} m outside [${lo}, ${hi}]`);
        assert.ok(t.hardness[i] >= 0 && t.hardness[i] <= 1, tag);
        assert.ok(Math.abs(t.hardness[i] - unitHard) <= 0.1500001 + 1e-6, `${tag} bed hardness follows its unit`);
        const tone = Math.abs(t.toneValue[i]);
        if (t.marker[i]) assert.ok(tone >= 0.03 && tone <= 0.2, `${tag} marker tone ${tone}`);
        else if (row === 0) assert.ok(tone >= 0.03 - 1e-6 && tone <= 0.06 + 1e-6, `${tag} bed tone ${tone}`);
        else assert.ok(tone <= 0.12 + 1e-6, `${tag} bed tone with drift ${tone}`);
        assert.ok(Math.abs(t.toneWarm[i]) <= 0.08 + 1e-6, tag);
      }
      let markers = 0;
      const fs: number[] = [];
      for (let i = 0; i < t.count; i++) {
        if (t.marker[i]) {
          markers++;
          fs.push(t.formation[i]);
        }
      }
      assert.ok(markers >= 1 && markers <= 3, `${tag} has ${markers} markers`);
      const sig = fs.join(',');
      if (row === 0) markerFormations = sig;
      else assert.equal(sig, markerFormations, `${tag} markers sit in the same formations as row 0`);
    }
  }
  for (const r of [BedRegime.massive, BedRegime.thin, BedRegime.cyclicThick, BedRegime.cyclicThin, BedRegime.marker]) {
    assert.ok((regimeCounts.get(r) ?? 0) > 0, `regime ${r} occurs`);
  }
});

test('massive units carry a few thick beds and thin units many thin ones', () => {
  const t = createBedTable(columnOf('KAIBAB-402'), 'KAIBAB-402', 595);
  const perFormation = new Map<number, number>();
  for (let i = 0; i < t.count; i++) perFormation.set(t.formation[i], (perFormation.get(t.formation[i]) ?? 0) + 1);
  const col = columnOf('KAIBAB-402');
  const idx = (name: string) => col.formations.findIndex((f) => f.name === name);
  // Redwall: 0.16 * 595 = 95 m of massive limestone. Bright Angel: 71 m of shale.
  assert.ok((perFormation.get(idx('Redwall')) ?? 0) <= 14, `Redwall beds ${perFormation.get(idx('Redwall'))}`);
  assert.ok((perFormation.get(idx('BrightAngel')) ?? 0) >= 30, `Bright Angel beds ${perFormation.get(idx('BrightAngel'))}`);
  assert.ok(t.count > 120 && t.count < 1200, `KAIBAB-402 has ${t.count} beds`);
});

test('the bed-thickness sequence has no hidden period', () => {
  // Log thickness with each unit's (and each cyclic member's) own mean taken out, so regime
  // changes and the designed thick/thin alternation are not read as a period. A hidden period
  // in the generator would recur in every facies row at the same lag, so the lag products are
  // pooled over all rows of a seed (one row of an all-massive column has only ~70 beds, too few
  // to tell a 0.3 peak from chance), and over every seed for a stricter overall bound.
  const maxLag = 40;
  const allC = new Float64Array(maxLag + 1);
  let allVar = 0;
  for (const [seed, , , , maxY] of SEEDS) {
    const col = columnOf(seed);
    const c = new Float64Array(maxLag + 1);
    let var0 = 0;
    let n = 0;
    for (let row = 0; row < ROWS; row++) {
      const t = createBedTable(col, seed, maxY, row);
      const sums = new Map<string, { s: number; n: number }>();
      const keyOf = (i: number) => `${t.formation[i]}:${t.regime[i]}`;
      const beds: number[] = [];
      for (let i = 0; i < t.count; i++) {
        if (t.marker[i]) continue;
        beds.push(i);
        const e = sums.get(keyOf(i)) ?? { s: 0, n: 0 };
        e.s += Math.log(t.thickM[i]);
        e.n++;
        sums.set(keyOf(i), e);
      }
      const x = beds.map((i) => {
        const e = sums.get(keyOf(i))!;
        return Math.log(t.thickM[i]) - e.s / e.n;
      });
      n += x.length;
      for (const v of x) var0 += v * v;
      for (let lag = 1; lag <= maxLag; lag++) {
        for (let i = 0; i + lag < x.length; i++) c[lag] += x[i] * x[i + lag];
      }
    }
    assert.ok(var0 > 0, seed);
    for (let lag = 1; lag <= maxLag; lag++) {
      const r = c[lag] / var0;
      assert.ok(r <= 0.3, `${seed}: autocorrelation ${r.toFixed(3)} at lag ${lag} (n ${n})`);
      allC[lag] += c[lag];
    }
    allVar += var0;
  }
  for (let lag = 1; lag <= maxLag; lag++) {
    const r = allC[lag] / allVar;
    assert.ok(r <= 0.1, `all seeds: autocorrelation ${r.toFixed(3)} at lag ${lag}`);
  }
});

test('contact strength, lips and undercuts follow the hardness of neighbouring beds', () => {
  for (const [seed, , , , maxY] of SEEDS) {
    const t = createBedTable(columnOf(seed), seed, maxY);
    let lips = 0;
    for (let i = 0; i < t.count; i++) {
      const above = i + 1 < t.count ? t.hardness[i + 1] : NaN;
      assert.ok(Math.abs(t.contactStrength[i] - (i + 1 < t.count ? Math.abs(t.hardness[i] - above) : 0)) < 1e-6, seed);
      if (t.lipTop[i]) {
        lips++;
        assert.ok(t.hardness[i] >= 0.6, seed);
        if (i + 1 < t.count) assert.ok(t.hardness[i] - above >= 0.2 - 1e-6, seed);
      }
      if (t.hardOverSoft[i]) assert.ok(i > 0 && t.hardness[i] - t.hardness[i - 1] >= 0.2 - 1e-6, seed);
      // nextLipM is the nearest lip at or above this bed's top.
      let expect = Infinity;
      for (let j = i; j < t.count; j++) {
        if (t.lipTop[j]) {
          expect = t.topM[j];
          break;
        }
      }
      assert.equal(t.nextLipM[i], expect, seed);
    }
    assert.ok(lips >= 1, `${seed} has a hard-unit lip`);
  }
});

test('queries match a brute-force scan of the table', () => {
  const q = createBedQuery();
  for (const [seed, , , , maxY] of SEEDS.slice(0, 8)) {
    const t = createBedTable(columnOf(seed), seed, maxY, 2);
    for (let k = 0; k <= 4000; k++) {
      const h = (k / 4000) * (t.spanM + 20) - 10;
      const hc = Math.max(0, Math.min(t.spanM, h));
      let idx = t.count - 1;
      for (let i = 0; i < t.count; i++) {
        if (hc < t.topM[i]) {
          idx = i;
          break;
        }
      }
      assert.equal(bedIndexAt(t, h), idx, `${seed} h ${h}`);
      let best = Infinity;
      let bestStrength = 0;
      for (let i = 0; i < t.count - 1; i++) {
        const d = Math.abs(t.topM[i] - hc);
        if (d < best || (d === best && t.topM[i] >= hc)) {
          best = d;
          bestStrength = t.contactStrength[i];
        }
      }
      const dist = contactDistanceAt(t, h);
      assert.ok(Math.abs(dist - best) < 1e-9, `${seed} h ${h}: ${dist} vs ${best}`);
      if (Math.abs((hc - t.bottomM[idx]) - (t.topM[idx] - hc)) > 1e-9) {
        assert.equal(contactStrengthAt(t, h), bestStrength, `${seed} h ${h} strength`);
      }
      assert.equal(bedThicknessAt(t, h), t.thickM[idx]);
      const lipDepth = depthBelowLipAt(t, h);
      assert.equal(lipDepth, t.nextLipM[idx] === Infinity ? Infinity : Math.max(0, t.nextLipM[idx] - hc));
      queryBedInto(t, h, q);
      assert.equal(q.index, idx);
      assert.ok(Math.abs(q.contactDistM - best) < 1e-9);
      assert.equal(q.thicknessM, t.thickM[idx]);
      assert.equal(q.hardness, t.hardness[idx]);
      assert.equal(q.depthBelowLipM, lipDepth);
      assert.ok(q.phase >= 0 && q.phase <= 1);
    }
  }
});

test('the bed table module stays free of three.js and the DOM', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync('src/world/StrataBeds.ts', 'utf8');
  for (const line of src.split('\n')) {
    if (!/^\s*import\s/.test(line)) continue;
    assert.ok(!/['"]three['"]/.test(line), line);
    // Type-only imports are erased; runtime imports must be DOM-free modules.
    if (/from '\.\/StrataProfile'/.test(line)) assert.match(line, /^\s*import type /, line);
  }
  assert.doesNotMatch(src, /\b(document|window|HTMLElement)\b/);
});
