import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { OutlawRiders } from '../src/entities/moments/OutlawRiders';
import type { MomentStage } from '../src/entities/moments/Moment';
import type { OutlawBike } from '../src/entities/DirtBike';
import type { EncounterManager } from '../src/entities/EncounterManager';
import type { BikePhysics } from '../src/entities/BikePhysics';
import { createCanyonTheme } from '../src/world/CanyonTheme';
import { CanyonPath } from '../src/world/CanyonPath';
import { planTailWindows, TAIL_SPAN, tailWindowsFor } from '../src/entities/moments/TailTriggers';
import { BANDIT_VARIANTS, banditWeights, mixedHash, pickBanditVariant, type BanditVariant } from '../src/entities/BanditVariants';

test('bandit variant pick is deterministic and starts with a rifleman', () => {
  for (let i = 0; i < 40; i++) {
    assert.equal(
      pickBanditVariant('KAIBAB-402', i, 'kaibab', 'clear'),
      pickBanditVariant('KAIBAB-402', i, 'kaibab', 'clear')
    );
  }
  assert.equal(pickBanditVariant('ANY', 0, 'marble', 'clear'), 'rifle');
});

test('bandit variants are weighted per biome and weather', () => {
  const count = (biome: string, weather: string, kind: BanditVariant): number => {
    let n = 0;
    for (let i = 1; i <= 600; i++) if (pickBanditVariant('SEED-' + (i >> 4), i, biome, weather) === kind) n++;
    return n;
  };
  assert.ok(count('kaibab', 'clear', 'sniper') > count('marble', 'clear', 'sniper'));
  assert.ok(count('kaibab', 'clear', 'sniper') > count('kaibab', 'dust_storm', 'sniper'));
  assert.ok(count('black_gorge', 'clear', 'shotgun') > count('kaibab', 'clear', 'shotgun'));
  assert.ok(banditWeights('kaibab', 'clear').every((w) => w > 0));
  assert.ok(BANDIT_VARIANTS.sniper.range > BANDIT_VARIANTS.rifle.range);
  assert.ok(BANDIT_VARIANTS.shotgun.range < BANDIT_VARIANTS.rifle.range);
  assert.ok(count('marble', 'clear', 'lobber') > count('kaibab', 'clear', 'lobber'));
  assert.ok(count('marble', 'clear', 'lobber') > count('marble', 'monsoon', 'lobber'));
  assert.ok(count('kaibab', 'clear', 'lobber') > 0);
});

test('only the lobber throws, and its fuse outlasts its telegraph warning window', () => {
  for (const [kind, cfg] of Object.entries(BANDIT_VARIANTS)) {
    assert.equal(cfg.fuse > 0, kind === 'lobber', kind);
  }
  assert.ok(BANDIT_VARIANTS.lobber.fuse >= 1.2);
});

test('mixedHash spreads sequential keys', () => {
  let low = 0;
  for (let i = 0; i < 200; i++) if (mixedHash('S-skeet-' + i) < 0.5) low++;
  assert.ok(low > 70 && low < 130, `got ${low}`);
});

test('tail rider stretches are seeded, plain trail, and never on circuits or in the glider', () => {
  let found = 0;
  for (const route of ['descent', 'climb'] as const) {
    for (let i = 0; i < 6; i++) {
      const seed = 'TAIL-' + i;
      const path = new CanyonPath(seed, createCanyonTheme(seed), route, {});
      const windows = tailWindowsFor(path);
      assert.deepEqual(windows, tailWindowsFor(new CanyonPath(seed, createCanyonTheme(seed), route, {})));
      assert.ok(windows.length <= 2);
      found += windows.length;
      for (const w of windows) {
        assert.ok(w.sEnd - w.sStart >= 150 && w.sEnd - w.sStart <= TAIL_SPAN, JSON.stringify(w));
        assert.ok(w.sStart >= 200 && w.sEnd < path.totalLength - 150);
        const hits = (a: number, b: number) => a < w.sEnd + 50 && b > w.sStart - 20;
        for (const sec of path.layout.sections) {
          if (['rockslide', 'flood', 'storm', 'chase'].includes(sec.type)) assert.ok(!hits(sec.sStart, sec.sEnd), `${seed} ${sec.type}`);
        }
        for (const j of path.jumpCrossings) assert.ok(!hits(j.sTakeoff, j.sLand), `${seed} jump`);
        for (const b of path.bridges) assert.ok(!hits(b.sStart, b.sEnd), `${seed} bridge`);
        for (const d of path.drops) assert.ok(!hits(d.sLipStart, d.sSlopeEnd), `${seed} drop`);
        for (const st of path.stunts) assert.ok(!hits(st.sStart, st.sEnd), `${seed} stunt`);
      }
    }
  }
  assert.ok(found >= 6, `only ${found} tail stretches in 12 runs`);
  assert.deepEqual(tailWindowsFor(new CanyonPath('CIRC-2', createCanyonTheme('CIRC-2'), 'circuit', {})), []);
  assert.deepEqual(tailWindowsFor(new CanyonPath('GLIDE-1', createCanyonTheme('GLIDE-1'), 'glider', {})), []);
});

test('tail rider stretches keep clear of blocked trail and of each other', () => {
  const blocked: Array<[number, number]> = [[600, 700], [1500, 1520], [2400, 2900]];
  for (let i = 0; i < 40; i++) {
    const w = planTailWindows('SYN-' + i, 4000, blocked);
    assert.ok(w.length >= 1);
    for (const x of w) for (const [a, b] of blocked) assert.ok(b + 50 <= x.sStart || a - 70 >= x.sEnd, JSON.stringify(x));
    if (w.length === 2) assert.ok(w[1].sStart > w[0].sEnd + 300);
  }
});

function rideTail(opts: { assist?: boolean; respawnAt?: number }) {
  const path = new CanyonPath('TAIL-1', createCanyonTheme('TAIL-1'), 'descent', {});
  const window = tailWindowsFor(path)[0];
  const noop = () => {};
  const bonuses: string[] = [];
  const hooks = { announce: noop, shake: noop, tremor: noop, rumble: noop, hurt: noop, thud: noop, dust: noop, explode: noop, dustVolume: noop, bonus: (label: string) => bonuses.push(label) };
  const encounters = { addExternalTarget: noop, removeExternalTarget: noop, bumpCombo: noop, banditsEliminated: 0 };
  const bike = { root: new THREE.Group(), frontWheel: new THREE.Object3D(), rearWheel: new THREE.Object3D(), dispose: noop };
  const tail = new OutlawRiders(window, { path, hooks } as unknown as MomentStage, [bike as unknown as OutlawBike], () => encounters as unknown as EncounterManager, { tail: { giveUpAfter: 12 } });
  const knocks: number[] = [];
  let t = 0;
  const rider = {
    s: window.sStart - 30, d: 0, y: 0, speed: 28, branch: 'main', lap: 1, assist: opts.assist ?? false, isRespawning: false,
    knock: () => knocks.push(t),
  };
  let gaveUpAt = -1;
  let goneAt = -1;
  for (; t < 22; t += 1 / 60) {
    if (opts.respawnAt !== undefined && Math.abs(t - opts.respawnAt) < 1 / 120) {
      rider.isRespawning = true;
      rider.s -= 40;
    }
    if (rider.s < window.sEnd + 150) rider.s += (rider.speed / 60) / path.arcScaleAt(rider.s, 'main');
    rider.y = path.getSurfaceInfo(rider.s, rider.d, undefined, 'main').groundY;
    tail.update(1 / 60, t, rider as unknown as BikePhysics);
    const tel = tail.telemetry();
    if (tel.gaveUp && gaveUpAt < 0) gaveUpAt = t;
    if (tel.riders[0].state === 'gone' && goneAt < 0) goneAt = t;
  }
  return { knocks, gaveUpAt, goneAt, bonuses };
}

test('a tail rider rams, gives up, drops back and leaves no state behind', () => {
  const plain = rideTail({});
  assert.ok(plain.knocks.length > 0, 'it should ram an unassisted rider');
  assert.ok(plain.gaveUpAt > 0 && plain.goneAt > plain.gaveUpAt, JSON.stringify(plain));
  assert.ok(plain.knocks.every((k) => k <= plain.gaveUpAt), 'no ram after giving up');
  assert.ok(plain.bonuses.includes('SHOOK OFF THE TAIL'));
  assert.equal(rideTail({ assist: true }).knocks.length, 0, 'Auto Steering is never rammed');
  const respawn = rideTail({ respawnAt: 4 });
  assert.ok(Math.abs(respawn.goneAt - 4) < 0.05, `retired at ${respawn.goneAt}`);
  assert.ok(respawn.knocks.every((k) => k < 4));
});
