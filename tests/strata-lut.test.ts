import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { createCanyonTheme } from '../src/world/CanyonTheme';
import { createHeroBedProfile } from '../src/world/CanyonTerrainKernel';
import {
  CANYON_STRATA_FACIES_GLSL,
  STRATA_BED_WARP_FREQ,
  STRATA_BED_WARP_M,
  STRATA_BED_WARP_OFFSET,
  computeStrataBedWarp,
  createStrataAlphaRow,
  strataBedWarpKeep,
  STRATA_FACIES_FREQ,
  STRATA_FACIES_STRETCH,
  computeStrataFacies,
  createStrataColumn,
  strataFaciesOffset,
  type StrataColumn,
} from '../src/world/StrataProfile';
import {
  BED_DATA_MAX_DIST_M,
  BED_DATA_MAX_LIP_M,
  STRATA_BED_DATA_WIDTH,
  STRATA_BED_DATA_WIDTH_MOBILE,
  STRATA_FACIES_ROWS,
  STRATA_TEXTURE_HEIGHT,
  STRATA_TEXTURE_WIDTH,
  STRATA_TEXTURE_WIDTH_MOBILE,
  createStrataTexture,
  sampleFormationColor,
  sampleStrataBedData,
  strataFaciesV,
  type StrataTexture,
} from '../src/world/StrataTexture';

// [seed, biome, FNV-1a of hardnessLut bytes, of retreatLut bytes, descent strataMaxY], recorded on the
// commit before the strata colour texture was split out of createStrataColumn (the vermilion, bryce, painted and
// marble rows again when `weatherColumn` split their units; same values as
// tests/strata-beds.test.ts): the geometry LUTs must not move with the colour texture.
const SEEDS: ReadonlyArray<readonly [string, string, string, string, number]> = [
  ['KAIBAB-402', 'kaibab', 'd28edd15', '7c0c56ce', 595],
  ['BRIGHT-118', 'kaibab', 'ed93d66f', 'b691cb9e', 569],
  ['COLORADO-733', 'kaibab', 'cc196ed3', '89225583', 266],
  ['VERMILION-311', 'vermilion', 'd69dcf4b', '381a68ec', 250],
  ['ZION-207', 'vermilion', 'd700db27', 'a3ded5ff', 676],
  ['NAVAJO-905', 'vermilion', '8f1f7ad2', 'a9679055', 800],
  ['BLACKGORGE-144', 'black_gorge', 'bb0b18d5', '6d823fa7', 250],
  ['VISHNU-650', 'black_gorge', '133d55c3', '4bdea3ce', 831],
  ['GUNNISON-382', 'black_gorge', 'd29be720', '9f7a1b05', 935],
  ['BRYCE-219', 'bryce', 'f41a66ca', '5882694a', 753],
  ['ESCALANTE-561', 'bryce', '83a650ec', 'a4731904', 512],
  ['ARCHES-808', 'bryce', '7d8a4caf', 'eba800fc', 485],
  ['PAINTED-123', 'painted', '766a4aff', '24d02136', 361],
  ['SUPAI-470', 'painted', '5df499f8', '59d22611', 273],
  ['CHINLE-936', 'painted', '683f8483', '2abc99ff', 480],
  ['MARBLE-245', 'marble', 'c4ab66fa', '75a261ce', 766],
  ['REDWALL-618', 'marble', '1774144c', '68998893', 624],
  ['TOROWEAP-377', 'marble', '669e2ce4', '280a2080', 896],
  ['ALPINE-512', 'alpine_gorge', '96c8bc1a', 'b3f953e0', 856],
  ['DOLOMITE-289', 'alpine_gorge', '0dd76506', '87d7e33b', 572],
  ['MATTERHORN-743', 'alpine_gorge', 'f4e5356b', '66843168', 250],
  ['HIMALAYA-166', 'himalaya', '896a8f15', '25028b3c', 565],
  ['KHUMBU-834', 'himalaya', '3599717f', 'ecd697ba', 663],
  ['KARAKORAM-455', 'himalaya', '707ffd7c', '6c55b916', 730],
];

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
    c = createStrataColumn(createCanyonTheme(seed).formations);
    columns.set(seed, c);
  }
  return c;
}

const textures = new Map<string, StrataTexture>();
function textureOf(seed: string, strataMaxY: number, width: number): StrataTexture {
  const key = `${seed}/${width}`;
  let t = textures.get(key);
  if (!t) {
    t = createStrataTexture(columnOf(seed), seed, strataMaxY, { width });
    textures.set(key, t);
  }
  return t;
}

const WIDTHS = [STRATA_TEXTURE_WIDTH, STRATA_TEXTURE_WIDTH_MOBILE];

function srgbToLinear(byte: number): number {
  const c = byte / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

test('hardnessLut and retreatLut stay 512 entries and bit-identical', () => {
  for (const [seed, biome, hHash, rHash] of SEEDS) {
    assert.equal(createCanyonTheme(seed).biomeId, biome, seed);
    const c = columnOf(seed);
    assert.equal(c.hardnessLut.length, 512, seed);
    assert.equal(c.retreatLut.length, 512, seed);
    assert.equal(fnv(c.hardnessLut), hHash, `${seed} hardnessLut`);
    assert.equal(fnv(c.retreatLut), rHash, `${seed} retreatLut`);
  }
});

test('the column module stays free of three.js and the DOM (the terrain worker builds it)', () => {
  const src = readFileSync('src/world/StrataProfile.ts', 'utf8');
  for (const line of src.split('\n')) {
    if (/^\s*import\s/.test(line)) assert.ok(!/['"]three['"]|StrataTexture/.test(line), line);
  }
  assert.doesNotMatch(src, /\b(document|window|HTMLElement|DataTexture)\b/);
  assert.ok(!('texture' in columnOf('KAIBAB-402')), 'the column no longer carries a GPU texture');
});

test('the strata texture has its size, a full mip chain and is deterministic', () => {
  for (const width of WIDTHS) {
    const a = createStrataTexture(columnOf('BRYCE-219'), 'BRYCE-219', 753, { width });
    const b = createStrataTexture(columnOf('BRYCE-219'), 'BRYCE-219', 753, { width });
    assert.equal(a.width, width);
    assert.equal(a.height, STRATA_TEXTURE_HEIGHT);
    assert.ok(width <= 1024 && (width === STRATA_TEXTURE_WIDTH_MOBILE ? width <= 512 : true));
    assert.deepEqual(a.data, b.data);
    const mips = a.texture.mipmaps as { data: Uint8Array; width: number; height: number }[];
    assert.equal(mips[0].data, a.data);
    assert.equal(mips.length, Math.log2(width) + 1);
    for (let l = 0; l < mips.length; l++) {
      assert.equal(mips[l].width, Math.max(1, width >> l));
      assert.equal(mips[l].height, Math.max(1, STRATA_TEXTURE_HEIGHT >> l));
      assert.equal(mips[l].data.length, mips[l].width * mips[l].height * 4);
    }
    assert.equal(a.texture.generateMipmaps, false);
    assert.equal(a.texture.minFilter, THREE.LinearMipmapLinearFilter);
    assert.equal(a.texture.colorSpace, THREE.SRGBColorSpace);
    // A different seed draws different beds
    const c = createStrataTexture(columnOf('BRYCE-219'), 'BRYCE-220', 753, { width });
    assert.notDeepEqual(a.data, c.data);
  }
});

test('every facies row and every mip level carries identical alpha (hardness)', () => {
  for (const [seed, , , , maxY] of SEEDS) {
    for (const width of WIDTHS) {
      const tex = textureOf(seed, maxY, width);
      for (const mip of tex.texture.mipmaps as { data: Uint8Array; width: number; height: number }[]) {
        for (let j = 1; j < mip.height; j++) {
          for (let i = 0; i < mip.width; i++) {
            const a0 = mip.data[i * 4 + 3];
            const aj = mip.data[(j * mip.width + i) * 4 + 3];
            if (aj !== a0) assert.fail(`${seed} w${width} mip ${mip.width}x${mip.height} row ${j} texel ${i}: ${aj} != ${a0}`);
          }
        }
      }
    }
  }
});

test('the facies rows differ (lateral change) but share the formation contacts', () => {
  for (const [seed, , , , maxY] of SEEDS.slice(0, 18)) {
    const tex = textureOf(seed, maxY, STRATA_TEXTURE_WIDTH);
    const first = tex.beds[0];
    let differing = 0;
    for (let r = 1; r < STRATA_FACIES_ROWS; r++) {
      assert.deepEqual(Array.from(tex.beds[r].formationT), Array.from(first.formationT), `${seed} row ${r}`);
      const j = Math.round(((r + 0.5) / STRATA_FACIES_ROWS) * STRATA_TEXTURE_HEIGHT - 0.5);
      let diff = 0;
      for (let i = 0; i < tex.width; i++) {
        for (let c = 0; c < 3; c++) diff += Math.abs(tex.data[(j * tex.width + i) * 4 + c] - tex.data[i * 4 + c]);
      }
      if (diff / (tex.width * 3) > 2) differing++;
    }
    assert.equal(differing, STRATA_FACIES_ROWS - 1, `${seed}: every facies row has its own beds and tone`);
  }
});

test('sampleFormationColor reads the texture texels, bilinear as the GPU filters them', () => {
  const color = new THREE.Color();
  for (const [seed, , , , maxY] of SEEDS) {
    for (const width of WIDTHS) {
      const tex = textureOf(seed, maxY, width);
      const H = tex.height;
      // Texel centres: v = (j + 0.5) / H, inside the facies range [row 0 centre, last row centre]
      const jLo = Math.ceil((0.5 / STRATA_FACIES_ROWS) * H - 0.5);
      const jHi = Math.floor(((STRATA_FACIES_ROWS - 0.5) / STRATA_FACIES_ROWS) * H - 0.5);
      for (let n = 0; n < 160; n++) {
        const i = (n * 389 + seed.length * 17) % width;
        const j = jLo + ((n * 7) % (jHi - jLo + 1));
        const v = (j + 0.5) / H;
        const facies = (v * STRATA_FACIES_ROWS - 0.5) / (STRATA_FACIES_ROWS - 1);
        assert.ok(Math.abs(strataFaciesV(facies) - v) < 1e-12);
        sampleFormationColor(tex, (i + 0.5) / width, facies, color);
        const d = (j * width + i) * 4;
        assert.ok(Math.abs(color.r - srgbToLinear(tex.data[d])) < 1e-9, `${seed} r at ${i},${j}`);
        assert.ok(Math.abs(color.g - srgbToLinear(tex.data[d + 1])) < 1e-9, `${seed} g at ${i},${j}`);
        assert.ok(Math.abs(color.b - srgbToLinear(tex.data[d + 2])) < 1e-9, `${seed} b at ${i},${j}`);
        // Half way to the next texel along t: the mean of the two (in linear light)
        if (i + 1 < width) {
          sampleFormationColor(tex, (i + 1) / width, facies, color);
          const e = d + 4;
          assert.ok(Math.abs(color.g - 0.5 * (srgbToLinear(tex.data[d + 1]) + srgbToLinear(tex.data[e + 1]))) < 1e-9);
        }
      }
    }
  }
});

/** Turning points of `L` that swing by at least max(1.5, rel * L) on both sides (hysteresis). */
function extrema(L: Float64Array, rel: number): number[] {
  const out: number[] = [];
  const h = (x: number) => Math.max(1.5, rel * x);
  let dir = 0;
  let mx = 0;
  let mn = 0;
  let cand = 0;
  for (let i = 1; i < L.length; i++) {
    if (dir === 0) {
      if (L[i] > L[mx]) mx = i;
      if (L[i] < L[mn]) mn = i;
      if (L[mx] - L[i] >= h(L[mx])) {
        out.push(mx);
        dir = -1;
        cand = i;
      } else if (L[i] - L[mn] >= h(L[mn])) {
        out.push(mn);
        dir = 1;
        cand = i;
      }
    } else if (dir > 0) {
      if (L[i] > L[cand]) cand = i;
      else if (L[cand] - L[i] >= h(L[cand])) {
        out.push(cand);
        dir = -1;
        cand = i;
      }
    } else if (L[i] < L[cand]) cand = i;
    else if (L[i] - L[cand] >= h(L[cand])) {
      out.push(cand);
      dir = 1;
      cand = i;
    }
  }
  return out;
}

test('no bed is finer than the texture holds: luminance extrema at least 0.6 m and two texels apart', () => {
  // Turning points that swing by 2.5% of the tone (thick-bed tones are 5-10%), with a 1.5-level floor for 8-bit
  // rounding: weaker wiggles of thin beds near the texture's resolution do not read under the photo detail.
  const L = new Float64Array(STRATA_TEXTURE_WIDTH);
  for (const [seed, , , , maxY] of SEEDS.slice(0, 18)) {
    for (const width of WIDTHS) {
      const tex = textureOf(seed, maxY, width);
      const mPerTexel = tex.spanM / width;
      let count = 0;
      for (let j = 0; j < tex.height; j++) {
        for (let i = 0; i < width; i++) {
          const d = (j * width + i) * 4;
          L[i] = 0.2126 * tex.data[d] + 0.7152 * tex.data[d + 1] + 0.0722 * tex.data[d + 2];
        }
        const ext = extrema(L.subarray(0, width), 0.025);
        count += ext.length;
        for (let e = 1; e < ext.length; e++) {
          const gap = ext[e] - ext[e - 1];
          assert.ok(gap >= 2, `${seed} w${width} row ${j}: single-texel extremum at ${ext[e - 1]}`);
          assert.ok(gap * mPerTexel >= 0.6, `${seed} w${width} row ${j}: extrema ${(gap * mPerTexel).toFixed(2)} m apart`);
        }
      }
      // ...while the beds still show: dozens of turning points per row
      assert.ok(count / tex.height > 25, `${seed} w${width}: only ${count / tex.height} extrema per row`);
    }
  }
});

test('the facies noise matches its GLSL twin and spreads over every row', () => {
  assert.ok(CANYON_STRATA_FACIES_GLSL.includes(`xz * ${STRATA_FACIES_FREQ.toFixed(4)} + uStrataFacies`));
  assert.ok(CANYON_STRATA_FACIES_GLSL.includes(`* ${STRATA_FACIES_STRETCH.toFixed(2)} + 0.5`));
  assert.equal(Number(STRATA_FACIES_FREQ.toFixed(4)), STRATA_FACIES_FREQ);
  const off = strataFaciesOffset('KAIBAB-402');
  assert.ok(off.x >= 256 && off.x < 512 && off.z >= 256 && off.z < 512);
  assert.notDeepEqual(strataFaciesOffset('BRYCE-219'), off);
  const hist = new Array<number>(STRATA_FACIES_ROWS).fill(0);
  let maxStep = 0;
  for (let x = -6000; x <= 6000; x += 25) {
    let prev = computeStrataFacies(x, -6000, off);
    for (let z = -6000; z <= 6000; z += 25) {
      const f = computeStrataFacies(x, z, off);
      assert.ok(f >= 0 && f <= 1);
      hist[Math.min(STRATA_FACIES_ROWS - 1, Math.floor(f * STRATA_FACIES_ROWS))]++;
      maxStep = Math.max(maxStep, Math.abs(f - prev));
      prev = f;
    }
  }
  // Smooth: a ~0.9 km lattice moves the facies by well under one row per 25 m
  assert.ok(maxStep < 0.12, `facies step ${maxStep} per 25 m`);
  const total = hist.reduce((a, b) => a + b, 0);
  for (let r = 0; r < STRATA_FACIES_ROWS; r++) assert.ok(hist[r] / total > 0.04, `row ${r} only ${hist[r] / total}`);
});

test('the bed-data texture: size, half floats, no mips, deterministic', () => {
  for (const width of WIDTHS) {
    const a = createStrataTexture(columnOf('BRYCE-219'), 'BRYCE-219', 753, { width });
    const b = createStrataTexture(columnOf('BRYCE-219'), 'BRYCE-219', 753, { width });
    const bw = width === STRATA_TEXTURE_WIDTH_MOBILE ? STRATA_BED_DATA_WIDTH_MOBILE : STRATA_BED_DATA_WIDTH;
    assert.equal(a.bedDataWidth, bw);
    if (width === STRATA_TEXTURE_WIDTH_MOBILE) assert.ok(bw <= 512, 'mobile lite keeps textures at 512 px or less');
    assert.equal(a.bedData.image.width, bw);
    assert.equal(a.bedData.image.height, STRATA_FACIES_ROWS);
    assert.equal(a.bedValues.length, bw * STRATA_FACIES_ROWS * 4);
    assert.equal(a.bedData.type, THREE.HalfFloatType);
    assert.equal(a.bedData.generateMipmaps, false);
    assert.equal(a.bedData.mipmaps.length, 0);
    assert.equal(a.bedData.minFilter, THREE.LinearFilter);
    assert.deepEqual(a.bedValues, b.bedValues);
    assert.notDeepEqual(
      a.bedValues.subarray(0, bw * 4),
      a.bedValues.subarray(bw * 4, bw * 8),
      'facies rows have their own beds'
    );
    const c = createStrataTexture(columnOf('BRYCE-219'), 'BRYCE-220', 753, { width });
    assert.notDeepEqual(a.bedValues, c.bedValues);
  }
});

test('bed data: R is continuous across contacts, G changes only at bed middles, A only rises at lips', () => {
  const fromHalf = THREE.DataUtils.fromHalfFloat;
  for (const [seed, , , , maxY] of SEEDS) {
    for (const width of WIDTHS) {
      const tex = textureOf(seed, maxY, width);
      const bw = tex.bedDataWidth;
      const v = tex.bedValues;
      const half = tex.bedData.image.data as Uint16Array;
      const texelM = tex.spanM / bw;
      for (let r = 0; r < STRATA_FACIES_ROWS; r++) {
        const table = tex.beds[r];
        const o = r * bw * 4;
        let contacts = 0;
        let lipsSeen = 0;
        for (let i = 0; i < bw; i++) {
          const q = o + i * 4;
          assert.ok(v[q] >= 0 && v[q] <= BED_DATA_MAX_DIST_M, `${seed} R range`);
          assert.ok(v[q + 2] > 0 && v[q + 2] <= BED_DATA_MAX_DIST_M, `${seed} B range`);
          assert.ok(v[q + 3] >= 0 && v[q + 3] <= BED_DATA_MAX_LIP_M, `${seed} A range`);
          assert.ok(Math.abs(v[q + 1]) <= 1, `${seed} G range`);
          // The texel lies inside its bed, so the distance to a contact is at most half the bed (the column's end
          // beds have a contact on one side only)
          const hM = ((i + 0.5) / bw) * tex.spanM;
          const endBed = hM < v[q + 2] + 1e-6 || tex.spanM - hM < v[q + 2] + 1e-6;
          assert.ok(endBed || v[q] <= v[q + 2] / 2 + 1e-6, `${seed} R ${v[q]} > B/2 ${v[q + 2] / 2}`);
          if (i === 0) continue;
          const p = q - 4;
          // R is a tent: 1-Lipschitz in metres, in the float data and after half-float rounding
          const dR = Math.abs(v[q] - v[p]);
          if (dR > texelM * (1 + 1e-6) + 1e-6) assert.fail(`${seed} w${bw} row ${r} texel ${i}: R jumps ${dR} m (texel ${texelM} m)`);
          const dRh = Math.abs(fromHalf(half[q]) - fromHalf(half[p]));
          if (dRh > texelM + 0.04) assert.fail(`${seed} w${bw} row ${r} texel ${i}: half-float R jumps ${dRh} m`);
          // A contact between two texels: R falls then rises (the formation-contact test checks G across it)
          if (v[q] > v[p] + 1e-9 && i >= 2 && v[p] < v[p - 4] - 1e-9 && v[p] < texelM) contacts++;
          // G changes only near a bed middle, where R is at its peak (within a texel of B / 2); B changes at contacts
          // too (the bed below vs the bed above), where the shader's profiles do not depend on it beyond their width
          if (v[q + 1] !== v[p + 1]) {
            const peak = Math.max(v[q], v[p]);
            assert.ok(
              peak >= Math.min(v[q + 2], v[p + 2]) / 2 - 1.5 * texelM - 1e-6 || peak >= BED_DATA_MAX_DIST_M - texelM,
              `${seed} w${bw} row ${r} texel ${i}: G/B change away from a bed middle (R ${peak})`
            );
          }
          // A falls by one texel per texel (less where a lip lies between the texels) and only jumps up across a lip
          const dA = v[q + 3] - v[p + 3];
          if (dA > 1e-6) lipsSeen++;
          else assert.ok(dA >= -texelM - 1e-3, `${seed} row ${r} texel ${i}: A falls by ${-dA} m`);
          if (dA <= 1e-6 && v[q + 3] > 0 && Math.abs(dA + texelM) > 1e-3) {
            // Not a whole texel: a lip lies between them, so A at q is at most the distance to it
            assert.ok(v[q + 3] <= texelM + 1e-3, `${seed} row ${r} texel ${i}: A ${v[q + 3]} after a partial fall`);
          }
        }
        assert.ok(contacts >= table.formationT.length - 3, `${seed} w${bw} row ${r}: only ${contacts} contacts resolved`);
        let lips = 0;
        for (let k = 0; k < table.count - 1; k++) lips += table.lipTop[k];
        assert.ok(lipsSeen <= lips, `${seed} row ${r}: ${lipsSeen} A jumps for ${lips} lips`);
      }
    }
  }
});

test('bed data: every formation contact is a resolved contact with the table\'s contrast', () => {
  for (const [seed, , , , maxY] of SEEDS) {
    for (const width of WIDTHS) {
      const tex = textureOf(seed, maxY, width);
      const bw = tex.bedDataWidth;
      const texelM = tex.spanM / bw;
      const out = new Float32Array(4);
      for (let r = 0; r < STRATA_FACIES_ROWS; r++) {
        const table = tex.beds[r];
        const fT = table.formationT;
        for (let f = 1; f < fT.length - 1; f++) {
          // Skip formation contacts that another one merges away (closer than two texels)
          if ((fT[f] - fT[f - 1]) * tex.spanM < 2 * texelM || (fT[f + 1] - fT[f]) * tex.spanM < 2 * texelM) continue;
          const facies = r / (STRATA_FACIES_ROWS - 1);
          sampleStrataBedData(tex, fT[f], facies, out);
          assert.ok(out[0] <= texelM * 0.51 + 1e-6, `${seed} w${bw} row ${r} formation contact ${f}: R ${out[0]} m`);
          // The bed under the contact and the bed over it
          let k = 0;
          while (k < table.count - 1 && table.topT[k] < fT[f] - 1e-12) k++;
          const c = table.hardness[k] - table.hardness[k + 1];
          // Exactly at the contact the GPU blends the two texels around it, which see the same contact
          assert.ok(Math.abs(out[1] - c) < 1e-6, `${seed} row ${r} contact ${f}: contrast ${out[1]} vs ${c}`);
        }
      }
    }
  }
});

test('sampleStrataBedData reads the bed values at texel centres', () => {
  const out = new Float32Array(4);
  const tex = textureOf('KAIBAB-402', 595, STRATA_TEXTURE_WIDTH);
  const bw = tex.bedDataWidth;
  for (let r = 0; r < STRATA_FACIES_ROWS; r++) {
    for (let n = 0; n < 50; n++) {
      const i = (n * 613 + 7) % bw;
      sampleStrataBedData(tex, (i + 0.5) / bw, r / (STRATA_FACIES_ROWS - 1), out);
      for (let c = 0; c < 4; c++) assert.ok(Math.abs(out[c] - tex.bedValues[(r * bw + i) * 4 + c]) < 1e-4);
    }
  }
});

test('the hero cliff shelves read the same bed tables, alpha and bed warp as the shader', () => {
  assert.ok(CANYON_STRATA_FACIES_GLSL.includes(`xz * ${STRATA_BED_WARP_FREQ.toFixed(4)} + vec2(${STRATA_BED_WARP_OFFSET[0].toFixed(1)}, ${STRATA_BED_WARP_OFFSET[1].toFixed(1)})`));
  assert.ok(CANYON_STRATA_FACIES_GLSL.includes(`(n - 0.5) * ${(2 * STRATA_BED_WARP_M).toFixed(1)}`));
  assert.equal(Number(STRATA_BED_WARP_FREQ.toFixed(4)), STRATA_BED_WARP_FREQ);
  for (const [seed, , , , maxY] of SEEDS.filter((_, i) => i % 3 === 0)) {
    const col = columnOf(seed);
    const tex = textureOf(seed, maxY, STRATA_TEXTURE_WIDTH);
    const hero = createHeroBedProfile(col, seed, maxY);
    assert.equal(hero.rows.length, STRATA_FACIES_ROWS);
    assert.deepEqual(hero.faciesOffset, tex.faciesOffset);
    for (let r = 0; r < STRATA_FACIES_ROWS; r++) {
      assert.equal(hero.rows[r].table.spanM, tex.spanM, `${seed} row ${r} span`);
      assert.deepEqual(Array.from(hero.rows[r].table.topM), Array.from(tex.beds[r].topM), `${seed} row ${r} beds`);
    }
    const mip0 = (tex.texture.mipmaps as { data: Uint8Array; width: number }[])[0];
    const alpha = createStrataAlphaRow(col.formations, STRATA_TEXTURE_WIDTH);
    assert.ok(hero.warpAlpha);
    for (let i = 0; i < mip0.width; i++) {
      if (alpha[i] !== mip0.data[i * 4 + 3]) assert.fail(`${seed} alpha texel ${i}: ${alpha[i]} != ${mip0.data[i * 4 + 3]}`);
    }
    assert.equal(createHeroBedProfile(col, seed, maxY, true).warpAlpha, null);
    // The warp is held back at formation contacts (alpha seam or hardness step) and kept inside units
    const dT = STRATA_BED_WARP_M / tex.spanM;
    for (let f = 1; f < col.formations.length; f++) {
      const t0 = col.formations[f].t0;
      const keep = Math.min(strataBedWarpKeep(alpha, t0, t0 + dT), strataBedWarpKeep(alpha, t0, t0 - dT));
      assert.ok(keep < 0.95, `${seed} contact ${f} keeps the warp (${keep})`);
      const u = col.formations[f];
      const mid = (u.t0 + u.t1) / 2;
      if ((u.t1 - u.t0) * tex.spanM > 20 && u.hardness > 0.05) {
        assert.ok(strataBedWarpKeep(alpha, mid, mid + dT) > 0.99, `${seed} unit ${f} drops the warp mid-unit`);
      }
    }
  }
  let maxW = 0;
  let maxStep = 0;
  for (let x = -5000; x <= 5000; x += 10) {
    let prev = computeStrataBedWarp(x, -40);
    for (let z = -40; z <= 40; z += 2) {
      const w = computeStrataBedWarp(x, z);
      maxW = Math.max(maxW, Math.abs(w));
      maxStep = Math.max(maxStep, Math.abs(w - prev));
      prev = w;
    }
  }
  assert.ok(maxW <= STRATA_BED_WARP_M && maxW > 0.6 * STRATA_BED_WARP_M, `warp max ${maxW}`);
  assert.ok(maxStep < 0.2, `warp step ${maxStep} per 2 m`);
});
