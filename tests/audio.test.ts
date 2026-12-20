import test from 'node:test';
import assert from 'node:assert/strict';
import { AudioEngine, engineVoicePan } from '../src/core/AudioEngine';

// Minimal recording AudioContext: counts created nodes and remembers the last target of every gain.
interface MockParam {
  value: number;
  target: number;
  setValueAtTime(v: number): void;
  setTargetAtTime(v: number): void;
  linearRampToValueAtTime(v: number): void;
  exponentialRampToValueAtTime(v: number): void;
  cancelScheduledValues(): void;
}
function param(): MockParam {
  const p: MockParam = {
    value: 0,
    target: 0,
    setValueAtTime(v) { p.value = v; p.target = v; },
    setTargetAtTime(v) { p.target = v; },
    linearRampToValueAtTime(v) { p.target = v; },
    exponentialRampToValueAtTime(v) { p.target = v; },
    cancelScheduledValues() {},
  };
  return p;
}
let created = 0;
let gains: { gain: MockParam }[] = [];
let oscs: { type: string; frequency: MockParam }[] = [];
let panners: { pan: MockParam }[] = [];
function node(extra: Record<string, unknown> = {}): Record<string, unknown> {
  created++;
  const n: Record<string, unknown> = {
    outs: [] as unknown[],
    connect(dest: unknown) { (n.outs as unknown[]).push(dest); }, disconnect() {}, start() {}, stop() {},
    frequency: param(), Q: param(), gain: param(), delayTime: param(), playbackRate: param(), detune: param(),
    threshold: param(), knee: param(), ratio: param(), attack: param(), release: param(),
    ...extra,
  };
  return n;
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
  createOscillator() { const n = node({ type: '' }) as unknown as { type: string; frequency: MockParam }; oscs.push(n); return n; }
  createStereoPanner() { const n = node({ pan: param() }) as unknown as { pan: MockParam }; panners.push(n); return n; }
  createBufferSource() { return node({ buffer: null, loop: false }); }
}

function makeEngine(): { audio: AudioEngine; ctx: MockCtx } {
  let ctx!: MockCtx;
  (globalThis as unknown as { window: unknown }).window = {
    AudioContext: class { constructor() { ctx = new MockCtx(); return ctx as unknown as object; } },
  };
  gains = [];
  oscs = [];
  panners = [];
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

test('split-screen riders each get an engine voice panned to their pane', () => {
  assert.equal(engineVoicePan(0, 1, 'side'), 0);
  assert.equal(engineVoicePan(1, 2, 'stack'), 0);
  assert.ok(engineVoicePan(0, 2, 'side') < 0 && engineVoicePan(1, 2, 'side') > 0);
  assert.ok(engineVoicePan(2, 3, 'side') < 0 && engineVoicePan(3, 4, 'stack') > 0, 'quad panes pan by column');

  const { audio } = makeEngine();
  audio.toggleMute();
  audio.setEngineVoices(2, 'side');
  const saws = oscs.filter((o) => o.type === 'sawtooth');
  assert.equal(saws.length, 2);
  assert.deepEqual(panners.map((p) => p.pan.target), [-0.6, 0.6]);
  audio.updateContinuous(true, 30, true, true, 0);
  audio.updateEngineVoice(0, true, 30, true, true, 0.5);
  audio.updateEngineVoice(1, true, 4, false, true, 0);
  assert.ok(saws[0].frequency.target > saws[1].frequency.target + 40, 'each voice follows its own rider');
  audio.setEngineVoices(1);
  audio.updateContinuous(true, 10, false, true, 0);
  assert.equal(panners[0].pan.target, 0, 'solo is centred');
  audio.updateContinuous(false, 0, false, true, 0);
  const engineGains = gains.filter((g) => (g as unknown as { outs: unknown[] }).outs.some((o) => panners.includes(o as { pan: MockParam })));
  assert.equal(engineGains.length, 2);
  assert.ok(engineGains.every((g) => g.gain.target === 0), 'pause silences every voice');
});

test('pausing cuts thunder that is still rolling', () => {
  const { audio } = makeEngine();
  audio.toggleMute();
  const before = gains.length;
  audio.playThunder(0.9);
  const strike = gains[gains.length - 1] as unknown as { outs: { gain: MockParam }[] };
  assert.ok(gains.length > before);
  const bus = strike.outs[0];
  assert.equal(bus.gain.target, 1);
  audio.cutThunder();
  assert.equal(bus.gain.target, 0);
  audio.playThunder(0.9);
  assert.equal(bus.gain.target, 1, 'the next strike opens the bus again');
});

test('the gust swell fades with the weather bed so a paused storm is silent', () => {
  const { audio } = makeEngine();
  audio.toggleMute();
  audio.setWeatherBed(1, 2.1, 0);
  const gust = gains.find((g) => (g as unknown as { outs: unknown[] }).outs.some((o) => typeof (o as MockParam).setTargetAtTime === 'function'));
  assert.ok(gust);
  assert.equal(gust.gain.target, 0.02);
  audio.setWeatherBed(0, 0, 0);
  assert.equal(gust.gain.target, 0);
});
