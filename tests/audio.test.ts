import test from 'node:test';
import assert from 'node:assert/strict';
import { AudioEngine } from '../src/core/AudioEngine';

// Minimal recording AudioContext: counts created nodes and remembers the last target of every gain.
interface MockParam {
  value: number;
  target: number;
  setValueAtTime(v: number): void;
  setTargetAtTime(v: number): void;
  linearRampToValueAtTime(v: number): void;
  exponentialRampToValueAtTime(v: number): void;
}
function param(): MockParam {
  const p: MockParam = {
    value: 0,
    target: 0,
    setValueAtTime(v) { p.value = v; p.target = v; },
    setTargetAtTime(v) { p.target = v; },
    linearRampToValueAtTime(v) { p.target = v; },
    exponentialRampToValueAtTime(v) { p.target = v; },
  };
  return p;
}
let created = 0;
let gains: { gain: MockParam }[] = [];
function node(extra: Record<string, unknown> = {}): Record<string, unknown> {
  created++;
  return {
    connect() {}, disconnect() {}, start() {}, stop() {},
    frequency: param(), Q: param(), gain: param(), delayTime: param(), playbackRate: param(), detune: param(),
    threshold: param(), knee: param(), ratio: param(), attack: param(), release: param(),
    ...extra,
  };
}
class MockCtx {
  state = 'running';
  currentTime = 1;
  sampleRate = 8000;
  destination = {};
  resume() { this.state = 'running'; return Promise.resolve(); }
  createGain() { const n = node() as { gain: MockParam }; gains.push(n); return n; }
  createBuffer(_c: number, len: number) { return { getChannelData: () => new Float32Array(len) }; }
  createDynamicsCompressor() { return node(); }
  createDelay() { return node(); }
  createBiquadFilter() { return node({ type: '' }); }
  createWaveShaper() { return node({ curve: null }); }
  createOscillator() { return node({ type: '' }); }
  createBufferSource() { return node({ buffer: null, loop: false }); }
}

function makeEngine(): { audio: AudioEngine; ctx: MockCtx } {
  let ctx!: MockCtx;
  (globalThis as unknown as { window: unknown }).window = {
    AudioContext: class { constructor() { ctx = new MockCtx(); return ctx as unknown as object; } },
  };
  gains = [];
  const audio = new AudioEngine();
  audio.unlock();
  return { audio, ctx };
}

test('ride loops stay silent after mute -> menu -> unmute', () => {
  const { audio } = makeEngine();
  audio.toggleMute(); // unmuted
  audio.updateContinuous(true, 30, true, true, 0);
  audio.toggleMute(); // muted
  audio.updateContinuous(false, 0, false, true, 0); // pause
  audio.toggleMute(); // unmuted in the menu
  const live = gains.filter((g) => g.gain.target > 0.01);
  // only master (0.72) and the sfx bus / echo wet stay up
  assert.ok(live.every((g) => [0.72, 1, 0.38, 0.34].includes(g.gain.target)), JSON.stringify(live.map((g) => g.gain.target)));
});

test('one-shot sounds build no nodes while muted or suspended', () => {
  const { audio, ctx } = makeEngine();
  const play = () => {
    audio.playPistolShot(); audio.playTargetPing(2); audio.playExplosion(); audio.playLandingThud(0.8);
    audio.playHitDamage(); audio.playEnemyShot(); audio.playBulletWhiz(); audio.playRingPass(true, 3);
    audio.playBarrelRollWhoosh(); audio.playSpinoutHit();
  };
  created = 0;
  play(); // muted by default
  assert.equal(created, 0);
  audio.toggleMute();
  ctx.state = 'suspended';
  play();
  assert.equal(created, 0);
  ctx.state = 'running';
  play();
  assert.ok(created > 0);
});

test('run result sting plays only when audible and differs for win and wipe-out', () => {
  const { audio, ctx } = makeEngine();
  created = 0;
  audio.playRunResult(true, 'gold', true);
  assert.equal(created, 0, 'muted');
  audio.toggleMute();
  audio.playRunResult(false, 'none', false);
  const lose = created;
  created = 0;
  audio.playRunResult(true, 'gold', true);
  const win = created;
  assert.ok(lose > 0 && win > lose);
  created = 0;
  ctx.state = 'suspended';
  audio.playRunResult(true, 'gold', true);
  assert.equal(created, 0);
});

test('weather bed and thunder are gated by mute, and the bed fades out ungated', () => {
  const { audio, ctx } = makeEngine();
  created = 0;
  audio.setWeatherBed(1, 2.1, 0);
  audio.playThunder(0.8);
  assert.equal(created, 0, 'muted builds nothing');
  audio.toggleMute();
  audio.setWeatherBed(1, 2.1, 0);
  const bedNodes = created;
  assert.ok(bedNodes > 0);
  audio.setWeatherBed(1, 2.1, 0.005); // unchanged within tolerance: no work
  assert.equal(created, bedNodes);
  audio.playThunder(0.8);
  assert.ok(created > bedNodes);
  const before = gains.filter((g) => g.gain.target > 0 && g.gain.target < 0.2).length;
  audio.toggleMute();
  ctx.state = 'suspended';
  audio.setWeatherBed(0, 0, 0);
  const after = gains.filter((g) => g.gain.target > 0 && g.gain.target < 0.2).length;
  assert.ok(after < before, 'bed gains fade to zero even while muted');
});
