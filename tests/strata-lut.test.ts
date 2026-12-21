import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { createCanyonTheme } from '../src/world/CanyonTheme';
import {
  CANYON_STRATA_FACIES_GLSL,
  STRATA_FACIES_FREQ,
  STRATA_FACIES_STRETCH,
  computeStrataFacies,
  createStrataColumn,
  strataFaciesOffset,
  type StrataColumn,
} from '../src/world/StrataProfile';
import {
  STRATA_FACIES_ROWS,
  STRATA_TEXTURE_HEIGHT,
  STRATA_TEXTURE_WIDTH,
  STRATA_TEXTURE_WIDTH_MOBILE,
  createStrataTexture,
  sampleFormationColor,
  strataFaciesV,
  type StrataTexture,
} from '../src/world/StrataTexture';

// [seed, biome, FNV-1a of hardnessLut bytes, of retreatLut bytes, descent strataMaxY], recorded on the
// commit before the strata colour texture was split out of createStrataColumn (same values as
// tests/strata-beds.test.ts): the geometry LUTs must not move with the colour texture.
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
