import type { SurfaceId } from '../world/RunLayout';

// Procedural Web Audio Synthesizer: dirt bike engine, wind rush, surface traction, gunfire + canyon/cave echo

/** One thumper engine: two oscillators through a shaper, low-pass and gain, panned to its rider's pane. */
interface EngineVoice {
  oscA: OscillatorNode;
  oscB: OscillatorNode;
  filter: BiquadFilterNode;
  gain: GainNode;
  panner: StereoPannerNode | null;
}

/** Stereo position of split-screen rider `index`'s engine: by screen column (side-by-side or 2x2), centred when stacked or solo. */
export function engineVoicePan(index: number, count: number, layout: 'side' | 'stack'): number {
  if (count <= 1 || (count === 2 && layout === 'stack')) return 0;
  return index % 2 === 0 ? -0.6 : 0.6;
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private echoDelay: DelayNode | null = null;
  private echoFeedback: GainNode | null = null;
  private echoWet: GainNode | null = null;
  private echoFilter: BiquadFilterNode | null = null;

  private engineVoices: EngineVoice[] = [];
  /** Riders with their own engine voice (1 solo, 2-4 split-screen); each is scaled by 1/sqrt(count) so the compressor is not driven harder */
  private engineVoiceCount = 1;
  private engineVoiceScale = 1;
  private engineLayout: 'side' | 'stack' = 'side';
  private thunderBus: GainNode | null = null;
  private outputNode: AudioNode | null = null;
  private analysers: AnalyserNode[] | null = null;

  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;

  private gravelFilter: BiquadFilterNode | null = null;
  private gravelGain: GainNode | null = null;
  private rumbleGain: GainNode | null = null;
  private rainGain: GainNode | null = null;
  private rainFilter: BiquadFilterNode | null = null;
  private weatherWindGain: GainNode | null = null;
  private gustDepth: GainNode | null = null;
  private bedRain = -1;
  private bedWind = -1;
  private bedCover = -1;
  private gliderVarioOsc: OscillatorNode | null = null;
  private gliderVarioGain: GainNode | null = null;

  private noiseBuffer: AudioBuffer | null = null;
  private muted = true;
  private initialized = false;
  private loopsSilent = true;

  get isMuted(): boolean {
    return this.muted;
  }

  unlock(): void {
    if (!this.initialized) {
      this.init();
    }
    if (this.ctx && (this.ctx.state === 'suspended' || (this.ctx.state as string) === 'interrupted')) {
      void this.ctx.resume().catch(() => {});
    }
  }

  toggleMute(): boolean {
    return this.setMuted(!this.muted);
  }

  setMuted(muted: boolean): boolean {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 0.72, this.ctx.currentTime, 0.04);
    }
    return this.muted;
  }

  private init(): void {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    this.ctx = ctx;
    this.initialized = true;

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -8;
    compressor.knee.value = 12;
    compressor.ratio.value = 8;
    compressor.attack.value = 0.003;
    compressor.release.value = 0.14;
    compressor.connect(ctx.destination);
    this.outputNode = compressor;

    const master = ctx.createGain();
    master.gain.value = this.muted ? 0 : 0.72;
    master.connect(compressor);
    this.masterGain = master;

    // Shared white/pink noise buffer
    const len = ctx.sampleRate * 2;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.997 * b0 + white * 0.029;
      b1 = 0.985 * b1 + white * 0.032;
      b2 = 0.950 * b2 + white * 0.048;
      data[i] = (b0 + b1 + b2 + white * 0.18) * 1.4;
    }
    this.noiseBuffer = buf;

    // Canyon slapback echo bus for gunfire & explosions
    const sfxBus = ctx.createGain();
    sfxBus.gain.value = 1.0;
    sfxBus.connect(master);
    this.sfxBus = sfxBus;

    const delay = ctx.createDelay(1.0);
    delay.delayTime.value = 0.23;
    const fb = ctx.createGain();
    fb.gain.value = 0.34;
    const echoFilter = ctx.createBiquadFilter();
    echoFilter.type = 'lowpass';
    echoFilter.frequency.value = 1450;
    const echoWet = ctx.createGain();
    echoWet.gain.value = 0.38;

    sfxBus.connect(delay);
    delay.connect(echoFilter);
    echoFilter.connect(fb);
    fb.connect(delay);
    echoFilter.connect(echoWet);
    echoWet.connect(master);
    this.echoDelay = delay;
    this.echoFeedback = fb;
    this.echoWet = echoWet;
    this.echoFilter = echoFilter;

    this.engineVoices.push(this.createEngineVoice(ctx, master));

    const thunderBus = ctx.createGain();
    thunderBus.gain.value = 1;
    thunderBus.connect(sfxBus);
    this.thunderBus = thunderBus;

    // Rushing Canyon Wind loop
    const windSrc = ctx.createBufferSource();
    windSrc.buffer = buf;
    windSrc.loop = true;
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 420;
    windFilter.Q.value = 0.7;
    const windGain = ctx.createGain();
    windGain.gain.value = 0.0;
    windSrc.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(master);
    windSrc.start();
    this.windFilter = windFilter;
    this.windGain = windGain;

    // Gravel tire surface hiss
    const gravSrc = ctx.createBufferSource();
    gravSrc.buffer = buf;
    gravSrc.loop = true;
    const gravFilter = ctx.createBiquadFilter();
    gravFilter.type = 'bandpass';
    gravFilter.frequency.value = 1100;
    const gravGain = ctx.createGain();
    gravGain.gain.value = 0.0;
    gravSrc.connect(gravFilter);
    gravFilter.connect(gravGain);
    gravGain.connect(master);
    gravSrc.start();
    this.gravelFilter = gravFilter;
    this.gravelGain = gravGain;
  }

  // Dirt Bike 250cc 4-stroke thumper engine loop
  private createEngineVoice(ctx: AudioContext, out: AudioNode): EngineVoice {
    const gain = ctx.createGain();
    gain.gain.value = 0.0;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 340;
    filter.Q.value = 2.6;

    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const x = (i * 2) / 256 - 1;
      curve[i] = Math.tanh(x * 2.8);
    }
    shaper.curve = curve;

    const oscA = ctx.createOscillator();
    oscA.type = 'sawtooth';
    oscA.frequency.value = 52;
    const oscB = ctx.createOscillator();
    oscB.type = 'triangle';
    oscB.frequency.value = 104;

    oscA.connect(shaper);
    oscB.connect(shaper);
    shaper.connect(filter);
    filter.connect(gain);
    const panner = typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : null;
    if (panner) {
      gain.connect(panner);
      panner.connect(out);
    } else {
      gain.connect(out);
    }
    oscA.start();
    oscB.start();
    return { oscA, oscB, filter, gain, panner };
  }

  /**
   * Split-screen: one engine voice per rider, panned to their pane (see `engineVoicePan`). Solo passes 1.
   * Cheap to call every frame; voices are built the first time a count needs them and spare ones are faded out.
   */
  setEngineVoices(count: number, layout: 'side' | 'stack' = 'side'): void {
    const n = Math.max(1, Math.min(4, Math.floor(count)));
    if (!this.ctx || !this.masterGain) return;
    if (n === this.engineVoiceCount && layout === this.engineLayout && this.engineVoices.length >= n) return;
    while (this.engineVoices.length < n) this.engineVoices.push(this.createEngineVoice(this.ctx, this.masterGain));
    this.engineVoiceCount = n;
    this.engineLayout = layout;
    this.engineVoiceScale = 1 / Math.sqrt(n);
    const now = this.ctx.currentTime;
    for (let i = 0; i < this.engineVoices.length; i++) {
      const v = this.engineVoices[i];
      v.panner?.pan.setValueAtTime(engineVoicePan(i, n, layout), now);
      if (i >= n) v.gain.gain.setTargetAtTime(0, now, 0.08);
    }
  }

  /** Drives split-screen rider `index`'s engine voice; `active` false (respawning) idles it to silence. */
  updateEngineVoice(index: number, active: boolean, speed: number, throttle: boolean, grounded: boolean, wheelSpin = 0): void {
    if (!this.ctx || index >= this.engineVoiceCount) return;
    const v = this.engineVoices[index];
    if (!v || this.loopsSilent) return;
    if (!active) {
      v.gain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.08);
      return;
    }
    this.driveEngine(v, speed, throttle, grounded, wheelSpin);
  }

  private driveEngine(v: EngineVoice, speed: number, throttle: boolean, grounded: boolean, wheelSpin: number): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const speedNorm = Math.min(1, speed / 34);
    // Simulate shifting gears smoothly across speed range + crisp RPM rev-flare when rear tyre spins loose
    const gearMod = ((speedNorm * 3.2) % 1.0) * 0.35 + speedNorm * 0.65;
    const spinRev = grounded ? wheelSpin * 34 : 0;
    const baseFreq = 46 + gearMod * 88 + (throttle ? 18 : 0) + (!grounded && throttle ? 26 : 0) + spinRev;

    v.oscA.frequency.setTargetAtTime(baseFreq, now, 0.045);
    v.oscB.frequency.setTargetAtTime(baseFreq * 1.98, now, 0.045);
    v.filter.frequency.setTargetAtTime(240 + speedNorm * 580 + (throttle ? 240 : 0) + wheelSpin * 260, now, 0.05);
    v.gain.gain.setTargetAtTime((0.065 + (throttle ? 0.045 : 0.01) + wheelSpin * 0.018) * this.engineVoiceScale, now, 0.06);
  }

  /** Fades out any thunder still rolling (pause, title, a new world); the next strike opens the bus again. */
  cutThunder(): void {
    if (!this.ctx || !this.thunderBus) return;
    const g = this.thunderBus.gain;
    g.cancelScheduledValues(this.ctx.currentTime);
    g.setTargetAtTime(0, this.ctx.currentTime, 0.05);
  }

  /** DEV harness: RMS of what reaches the speakers over the last ~43 ms, mixed and per stereo channel (analysers tapped after the compressor on first call). */
  outputLevel(): { rms: number; left: number; right: number } {
    if (!this.ctx || !this.outputNode) return { rms: 0, left: 0, right: 0 };
    if (!this.analysers) {
      const splitter = this.ctx.createChannelSplitter(2);
      this.outputNode.connect(splitter);
      this.analysers = [0, 1].map((ch) => {
        const a = this.ctx!.createAnalyser();
        a.fftSize = 2048;
        splitter.connect(a, ch);
        return a;
      });
    }
    const buf = new Float32Array(2048);
    const level = (a: AnalyserNode) => {
      a.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      return Math.sqrt(sum / buf.length);
    };
    const left = level(this.analysers[0]);
    const right = level(this.analysers[1]);
    return { rms: Math.sqrt((left * left + right * right) / 2), left, right };
  }

  /** Deep roll of falling rock, floodwater or storm wind, held at `level` (0..1) until changed. */
  setRumble(level: number): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    if (!this.rumbleGain) {
      if (level <= 0) return;
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      src.loop = true;
      src.playbackRate.value = 0.55;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 190;
      this.rumbleGain = this.ctx.createGain();
      this.rumbleGain.gain.value = 0;
      src.connect(filter);
      filter.connect(this.rumbleGain);
      this.rumbleGain.connect(this.masterGain);
      src.start();
    }
    this.rumbleGain.gain.setTargetAtTime(level * 0.55, this.ctx.currentTime, level > 0 ? 0.15 : 0.4);
  }

  /**
   * Rain patter and a gusting wind bed from the theme (`rain` 0..1, `wind` ~0.75..2.4), muffled by `cover` (rock roof, 0..1).
   * Called every frame while riding; (0, 0, 0) fades it out and is never gated so a menu stays quiet after unmuting.
   */
  setWeatherBed(rain: number, wind: number, cover: number): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    const silent = rain <= 0 && wind <= 0;
    if (silent) {
      if (!this.rainGain || (this.bedRain === 0 && this.bedWind === 0)) return;
    } else if (this.muted || this.ctx.state !== 'running') {
      return;
    }
    if (Math.abs(rain - this.bedRain) < 0.01 && Math.abs(wind - this.bedWind) < 0.01 && Math.abs(cover - this.bedCover) < 0.03) return;
    this.bedRain = rain;
    this.bedWind = wind;
    this.bedCover = cover;
    const ctx = this.ctx;
    if (!this.rainGain || !this.rainFilter || !this.weatherWindGain) {
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      src.loop = true;
      src.playbackRate.value = 0.9;
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 1500;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 9000;
      const rg = ctx.createGain();
      rg.gain.value = 0;
      src.connect(hp);
      hp.connect(lp);
      lp.connect(rg);
      rg.connect(this.masterGain);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 340;
      bp.Q.value = 0.6;
      const wg = ctx.createGain();
      wg.gain.value = 0;
      src.connect(bp);
      bp.connect(wg);
      wg.connect(this.masterGain);
      // Slow gust swell added on top of the wind level
      const lfo = ctx.createOscillator();
      lfo.frequency.value = 0.17;
      const lfoGain = ctx.createGain();
      lfoGain.gain.value = 0;
      lfo.connect(lfoGain);
      lfoGain.connect(wg.gain);
      src.start();
      lfo.start();
      this.rainGain = rg;
      this.rainFilter = lp;
      this.weatherWindGain = wg;
      this.gustDepth = lfoGain;
    }
    const now = ctx.currentTime;
    const c = Math.max(0, Math.min(1, cover));
    this.rainGain.gain.setTargetAtTime(rain * 0.1 * (1 - 0.85 * c), now, 0.4);
    this.rainFilter.frequency.setTargetAtTime(9000 - 7800 * c, now, 0.3);
    this.weatherWindGain.gain.setTargetAtTime(wind * 0.016 * (1 - 0.6 * c), now, 0.6);
    // The gust swell is added to the wind gain, so it must fade too or a paused game keeps breathing
    this.gustDepth?.gain.setTargetAtTime(wind > 0 ? 0.02 : 0, now, 0.3);
  }

  /** Rolling thunder: low-passed noise sweeping from a crack down to a rumble, carried by the canyon echo bus. */
  playThunder(strength: number): void {
    if (!this.ctx || !this.thunderBus || !this.noiseBuffer) return;
    if (this.muted || this.ctx.state !== 'running') return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    this.thunderBus.gain.cancelScheduledValues(now);
    this.thunderBus.gain.setValueAtTime(1, now);
    const s = Math.max(0.1, Math.min(1, strength));
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.playbackRate.value = 0.5;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(900, now);
    filter.frequency.exponentialRampToValueAtTime(70, now + 2.5);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.7 * s, now + 0.06);
    g.gain.exponentialRampToValueAtTime(0.25 * s, now + 0.8);
    g.gain.linearRampToValueAtTime(0.4 * s, now + 1.1);
    g.gain.exponentialRampToValueAtTime(0.001, now + 3.2);
    src.connect(filter);
    filter.connect(g);
    g.connect(this.thunderBus);
    src.start(now, Math.random() * 1.2);
    src.stop(now + 3.3);
  }

  /** Fades every ride loop to 0. Not gated on mute or context state: a gain set on a suspended context lands on resume, so unmuting in a menu stays quiet. */
  private silenceLoops(): void {
    if (this.loopsSilent || !this.ctx) return;
    this.loopsSilent = true;
    const now = this.ctx.currentTime;
    for (const v of this.engineVoices) v.gain.gain.setTargetAtTime(0, now, 0.08);
    this.windGain?.gain.setTargetAtTime(0, now, 0.08);
    this.gravelGain?.gain.setTargetAtTime(0, now, 0.08);
    this.gliderVarioGain?.gain.setTargetAtTime(0, now, 0.08);
  }

  updateContinuous(
    active: boolean,
    speed: number,
    throttle: boolean,
    grounded: boolean,
    slipFactor: number,
    surface: SurfaceId = 'dirt',
    onWoodBridge = false,
    tunnelCover = 0,
    wheelSpin = 0
  ): void {
    if (!this.ctx || this.engineVoices.length === 0) {
      return;
    }
    if (!active) {
      this.silenceLoops();
      return;
    }
    if (this.muted || this.ctx.state !== 'running') return;
    this.loopsSilent = false;
    const now = this.ctx.currentTime;
    this.gliderVarioGain?.gain.setTargetAtTime(0, now, 0.08);

    const speedNorm = Math.min(1, speed / 34);
    // Split-screen drives each rider's voice through updateEngineVoice; this rider only sets the shared wind and tyres
    if (this.engineVoiceCount === 1) this.driveEngine(this.engineVoices[0], speed, throttle, grounded, wheelSpin);

    if (this.windFilter && this.windGain) {
      const airBoost = grounded ? 1.0 : 1.45;
      const caveWindDamp = Math.max(0.35, 1.0 - tunnelCover * 0.55);
      this.windFilter.frequency.setTargetAtTime(280 + speedNorm * 950 * airBoost, now, 0.08);
      this.windGain.gain.setTargetAtTime(Math.min(0.18, speedNorm * 0.11 * airBoost * caveWindDamp), now, 0.08);
    }

    if (this.gravelFilter && this.gravelGain) {
      let freq = 1150;
      let q = 0.7;
      let surfGain = 1.0;
      if (onWoodBridge) {
        freq = 520 + speedNorm * 240;
        q = 1.8;
        surfGain = 1.35;
      } else if (surface === 'water') {
        freq = 760 + speedNorm * 320;
        q = 0.55;
        surfGain = 1.95;
      } else if (surface === 'sand') {
        freq = 660;
        q = 0.65;
        surfGain = 0.78;
      } else if (surface === 'slickrock') {
        freq = 1820 + slipFactor * 550;
        q = 1.25;
        surfGain = 0.65 + slipFactor * 0.85;
      }
      this.gravelFilter.frequency.setTargetAtTime(freq, now, 0.05);
      this.gravelFilter.Q.setTargetAtTime(q, now, 0.06);
      const gVol = grounded ? (0.015 + speedNorm * 0.03 + slipFactor * 0.075) * surfGain : 0.0;
      this.gravelGain.gain.setTargetAtTime(Math.min(0.22, gVol), now, 0.04);
    }

    // Morph canyon slapback into tighter, denser cavern reverb inside rock tunnels & caves
    if (this.echoDelay && this.echoFeedback && this.echoWet && this.echoFilter) {
      const cav = Math.max(0, Math.min(1, tunnelCover));
      this.echoDelay.delayTime.setTargetAtTime(0.23 - cav * 0.135, now, 0.12);
      this.echoFeedback.gain.setTargetAtTime(0.34 + cav * 0.24, now, 0.12);
      this.echoWet.gain.setTargetAtTime(0.38 + cav * 0.26, now, 0.12);
      this.echoFilter.frequency.setTargetAtTime(1450 + cav * 850, now, 0.12);
    }
  }

  playPistolShot(): void {
    if (!this.ctx || !this.sfxBus || !this.noiseBuffer) return;
    if (this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    // Punchy body transient
    const osc = this.ctx.createOscillator();
    const oscGain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(210, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.09);
    oscGain.gain.setValueAtTime(0.45, now);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    osc.connect(oscGain);
    oscGain.connect(this.sfxBus);
    osc.start(now);
    osc.stop(now + 0.12);

    // High-crack gunpowder snap routed into canyon echo
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(2200, now);
    bp.frequency.exponentialRampToValueAtTime(650, now + 0.14);
    bp.Q.value = 0.8;
    const nGain = this.ctx.createGain();
    nGain.gain.setValueAtTime(0.55, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    src.connect(bp);
    bp.connect(nGain);
    nGain.connect(this.sfxBus);
    src.start(now);
    src.stop(now + 0.18);
  }

  playReloadClick(fastTrickReload = false): void {
    if (!this.ctx || !this.masterGain) return;
    if (this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(fastTrickReload ? 1280 : 920, now);
    osc.frequency.exponentialRampToValueAtTime(420, now + 0.05);
    g.gain.setValueAtTime(0.14, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.06);
  }

  /** Start-line beep: a short tick for 3-2-1, a longer higher one for GO. */
  playCountdownBeep(go: boolean): void {
    if (!this.ctx || !this.sfxBus) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(go ? 1320 : 660, now);
    const len = go ? 0.5 : 0.14;
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(0.14, now + 0.01);
    g.gain.exponentialRampToValueAtTime(0.001, now + len);
    osc.connect(g);
    g.connect(this.sfxBus);
    osc.start(now);
    osc.stop(now + len + 0.02);
  }

  playTargetPing(comboLevel = 1): void {
    if (!this.ctx || !this.sfxBus) return;
    if (this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const pitchScale = 1 + Math.min(8, comboLevel - 1) * 0.06;
    const osc = this.ctx.createOscillator();
    const osc2 = this.ctx.createOscillator();
    const g = this.ctx.createGain();

    osc.type = 'sine';
    osc2.type = 'triangle';
    osc.frequency.setValueAtTime(1180 * pitchScale, now);
    osc2.frequency.setValueAtTime(1775 * pitchScale, now);

    g.gain.setValueAtTime(0.24, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.34);

    osc.connect(g);
    osc2.connect(g);
    g.connect(this.sfxBus);
    osc.start(now);
    osc2.start(now);
    osc.stop(now + 0.36);
    osc2.stop(now + 0.36);
  }

  playExplosion(): void {
    if (!this.ctx || !this.sfxBus || !this.noiseBuffer) return;
    if (this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    // 1. Supersonic shockwave crack transient
    const crackSrc = this.ctx.createBufferSource();
    crackSrc.buffer = this.noiseBuffer;
    const crackHp = this.ctx.createBiquadFilter();
    crackHp.type = 'bandpass';
    crackHp.frequency.setValueAtTime(2400, now);
    crackHp.frequency.exponentialRampToValueAtTime(420, now + 0.14);
    crackHp.Q.value = 0.7;
    const crackG = this.ctx.createGain();
    crackG.gain.setValueAtTime(0.68, now);
    crackG.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    crackSrc.connect(crackHp);
    crackHp.connect(crackG);
    crackG.connect(this.sfxBus);
    crackSrc.start(now);
    crackSrc.stop(now + 0.18);

    // 2. Deep chest-thumping sub-bass concussion shock drop
    const sub = this.ctx.createOscillator();
    const subG = this.ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(140, now);
    sub.frequency.exponentialRampToValueAtTime(22, now + 0.72);
    subG.gain.setValueAtTime(0.92, now);
    subG.gain.exponentialRampToValueAtTime(0.001, now + 0.85);
    sub.connect(subG);
    subG.connect(this.sfxBus);
    sub.start(now);
    sub.stop(now + 0.88);

    // 3. Rolling fiery fuel-drum roar echoing across the canyon walls
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(1650, now);
    lp.frequency.exponentialRampToValueAtTime(115, now + 1.25);
    const nG = this.ctx.createGain();
    nG.gain.setValueAtTime(0.76, now);
    nG.gain.exponentialRampToValueAtTime(0.001, now + 1.32);
    src.connect(lp);
    lp.connect(nG);
    nG.connect(this.sfxBus);
    src.start(now);
    src.stop(now + 1.35);
  }

  playLandingThud(intensity: number): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    if (this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const clamped = Math.max(0.2, Math.min(1.0, intensity));

    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(110, now);
    osc.frequency.exponentialRampToValueAtTime(34, now + 0.16);
    g.gain.setValueAtTime(0.32 * clamped, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.2);
  }

  playTrickChime(multiplier: number): void {
    if (!this.ctx || !this.masterGain) return;
    if (this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const scale = [293.66, 329.63, 392.0, 440.0, 523.25, 587.33, 659.25, 783.99];
    const base = scale[Math.min(scale.length - 1, Math.max(0, multiplier - 1))];
    [base, base * 1.5].forEach((freq, idx) => {
      if (!this.ctx || !this.masterGain) return;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now + idx * 0.045);
      g.gain.setValueAtTime(0.14, now + idx * 0.045);
      g.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.045 + 0.28);
      osc.connect(g);
      g.connect(this.masterGain);
      osc.start(now + idx * 0.045);
      osc.stop(now + idx * 0.045 + 0.3);
    });
  }

  playHitDamage(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    if (this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(190, now);
    osc.frequency.exponentialRampToValueAtTime(55, now + 0.22);
    g.gain.setValueAtTime(0.28, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.25);
  }

  /** Distant bandit rifle/revolver crack echoing across the gorge. */
  playEnemyShot(): void {
    if (!this.ctx || !this.sfxBus || !this.noiseBuffer) return;
    if (this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1750, now);
    bp.frequency.exponentialRampToValueAtTime(520, now + 0.11);
    bp.Q.value = 1.1;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.24, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.sfxBus);
    src.start(now);
    src.stop(now + 0.14);
  }

  /** Sharp Doppler bullet zip when enemy fire passes close to the rider. */
  playBulletWhiz(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    if (this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(2400, now);
    osc.frequency.exponentialRampToValueAtTime(540, now + 0.105);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.11, now + 0.025);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.12);
  }

  /** Warm 3-note triumph arpeggio when a run goal flips to complete mid-run. */
  playGoalDone(): void {
    if (!this.ctx || !this.masterGain) return;
    if (this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const notes = [587.33, 739.99, 880.0];
    notes.forEach((freq, idx) => {
      if (!this.ctx || !this.masterGain) return;
      const t0 = now + idx * 0.065;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t0);
      g.gain.setValueAtTime(0.14, t0);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.34);
      osc.connect(g);
      g.connect(this.masterGain);
      osc.start(t0);
      osc.stop(t0 + 0.36);
    });
  }

  /** End-of-run sting: rising arpeggio for a finish (more notes for gold, a second phrase for a record), falling minor pair for a wipe-out. */
  playRunResult(won: boolean, medal: 'none' | 'bronze' | 'silver' | 'gold', isRecord: boolean): void {
    if (!this.ctx || !this.masterGain) return;
    if (this.muted || this.ctx.state !== 'running') return;
    const ctx = this.ctx;
    const master = this.masterGain;
    const now = ctx.currentTime + 0.05;
    const tone = (freq: number, t: number, dur: number, vol: number, type: OscillatorType): void => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t);
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(vol, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.001, t + dur);
      osc.connect(g);
      g.connect(master);
      osc.start(t);
      osc.stop(t + dur + 0.02);
    };
    if (!won) {
      tone(329.63, now, 0.5, 0.15, 'triangle');
      tone(246.94, now + 0.22, 0.9, 0.15, 'triangle');
      tone(123.47, now + 0.22, 0.9, 0.1, 'sine');
      return;
    }
    const rank = medal === 'gold' ? 3 : medal === 'silver' ? 2 : medal === 'bronze' ? 1 : 0;
    const notes = [523.25, 659.25, 783.99, 1046.5];
    const count = 3 + (rank >= 2 ? 1 : 0);
    for (let i = 0; i < count; i++) tone(notes[i], now + i * 0.11, 0.5, 0.14, 'triangle');
    const tail = now + count * 0.11;
    if (rank === 3) {
      tone(1568, tail, 0.9, 0.07, 'sine');
      tone(2093, tail + 0.08, 0.8, 0.05, 'sine');
    }
    if (isRecord) {
      const t2 = tail + 0.35;
      tone(783.99, t2, 0.22, 0.12, 'triangle');
      tone(1046.5, t2 + 0.12, 0.22, 0.12, 'triangle');
      tone(1318.5, t2 + 0.24, 0.8, 0.14, 'triangle');
    }
  }

  /** Crisp subtle iron-sight tick when Auto-Aim locks onto a new target. */
  playLockOnTick(): void {
    if (!this.ctx || !this.masterGain) return;
    if (this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1640, now);
    osc.frequency.exponentialRampToValueAtTime(1180, now + 0.028);
    g.gain.setValueAtTime(0.055, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.032);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.036);
  }

  /** Pure alpine/canyon soaring wind rush + sail flutter + warm thermal variometer shimmer for Glider Mode. */
  updateGliderContinuous(
    active: boolean,
    speed: number,
    climbRate: number,
    inThermal: boolean,
    bankRad: number,
    proximity: number
  ): void {
    if (!this.ctx || !this.masterGain) return;
    if (!active) {
      this.silenceLoops();
      return;
    }
    if (this.muted || this.ctx.state !== 'running') return;
    this.loopsSilent = false;
    const now = this.ctx.currentTime;
    // Keep dirt-bike engine & gravel completely silent in glider flight
    for (const v of this.engineVoices) v.gain.gain.setTargetAtTime(0, now, 0.06);
    this.gravelGain?.gain.setTargetAtTime(0, now, 0.06);

    const speedNorm = Math.max(0, Math.min(1, (speed - 12) / 46));
    const bankIntensity = Math.min(1, Math.abs(bankRad) / 1.1);

    if (this.windFilter && this.windGain) {
      const freq = 260 + speedNorm * 1250 + bankIntensity * 240 + proximity * 380;
      const gain = 0.045 + speedNorm * 0.16 + bankIntensity * 0.03 + proximity * 0.05;
      this.windFilter.frequency.setTargetAtTime(freq, now, 0.07);
      this.windGain.gain.setTargetAtTime(Math.min(0.26, gain), now, 0.07);
    }

    // Subtle musical thermal updraft shimmer (inspired by sailplane variometer tone)
    if (inThermal || climbRate > 4.5) {
      if (!this.gliderVarioOsc && this.masterGain) {
        const osc = this.ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.value = 440;
        const g = this.ctx.createGain();
        g.gain.value = 0;
        osc.connect(g);
        g.connect(this.masterGain);
        osc.start();
        this.gliderVarioOsc = osc;
        this.gliderVarioGain = g;
      }
      if (this.gliderVarioOsc && this.gliderVarioGain) {
        const liftNorm = Math.max(0, Math.min(1, (climbRate + 1) / 16));
        const freq = 420 + liftNorm * 340;
        const vol = inThermal ? 0.042 + liftNorm * 0.025 : 0.015;
        this.gliderVarioOsc.frequency.setTargetAtTime(freq, now, 0.08);
        this.gliderVarioGain.gain.setTargetAtTime(vol, now, 0.10);
      }
    } else {
      this.gliderVarioGain?.gain.setTargetAtTime(0, now, 0.12);
    }
  }

  /** Bright soaring harmonic chime when flying through a Sky Ring or Under-Bridge Gate. */
  playRingPass(isSpecial: boolean, combo: number): void {
    if (!this.ctx || !this.sfxBus) return;
    if (this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const base = 523.25 * Math.pow(1.06, Math.min(8, combo - 1));
    const ratios = isSpecial ? [1, 1.25, 1.5, 2.0] : [1, 1.5];
    ratios.forEach((ratio, idx) => {
      if (!this.ctx || !this.sfxBus) return;
      const t0 = now + idx * 0.045;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(base * ratio, t0);
      g.gain.setValueAtTime(isSpecial ? 0.14 : 0.12, t0);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.38);
      osc.connect(g);
      g.connect(this.sfxBus);
      osc.start(t0);
      osc.stop(t0 + 0.40);
    });
  }

  /** Airy wing sweep whoosh when completing a glider barrel roll. */
  playBarrelRollWhoosh(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    if (this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 1.6;
    bp.frequency.setValueAtTime(380, now);
    bp.frequency.exponentialRampToValueAtTime(1450, now + 0.18);
    bp.frequency.exponentialRampToValueAtTime(420, now + 0.42);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.22, now + 0.12);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.44);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.46);
  }

  /** Punchy metallic ping + tire-screech whip when a player shoots the rival bike into a spinout. */
  playSpinoutHit(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    if (this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    // 1. Metallic rim/frame impact crack
    const hitOsc = this.ctx.createOscillator();
    const hitGain = this.ctx.createGain();
    hitOsc.type = 'triangle';
    hitOsc.frequency.setValueAtTime(860, now);
    hitOsc.frequency.exponentialRampToValueAtTime(180, now + 0.14);
    hitGain.gain.setValueAtTime(0.26, now);
    hitGain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    hitOsc.connect(hitGain);
    hitGain.connect(this.masterGain);
    hitOsc.start(now);
    hitOsc.stop(now + 0.17);

    // 2. Gravel tire-skid whip swoosh during the 360 spinout
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 1.8;
    bp.frequency.setValueAtTime(1600, now);
    bp.frequency.exponentialRampToValueAtTime(420, now + 0.48);
    const sg = this.ctx.createGain();
    sg.gain.setValueAtTime(0.001, now);
    sg.gain.linearRampToValueAtTime(0.26, now + 0.04);
    sg.gain.exponentialRampToValueAtTime(0.001, now + 0.52);
    src.connect(bp);
    bp.connect(sg);
    sg.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.54);
  }

  /** Solid bar-banging thud + metallic clack when two dirt bikes collide. */
  playBikeBump(intensity = 0.6): void {
    if (!this.ctx || !this.masterGain) return;
    if (this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const amp = Math.min(1, Math.max(0.2, intensity));

    const thud = this.ctx.createOscillator();
    const tg = this.ctx.createGain();
    thud.type = 'sine';
    thud.frequency.setValueAtTime(145 + amp * 45, now);
    thud.frequency.exponentialRampToValueAtTime(46, now + 0.14);
    tg.gain.setValueAtTime(0.24 * amp, now);
    tg.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    thud.connect(tg);
    tg.connect(this.masterGain);
    thud.start(now);
    thud.stop(now + 0.17);

    const clack = this.ctx.createOscillator();
    const cg = this.ctx.createGain();
    clack.type = 'square';
    clack.frequency.setValueAtTime(420, now);
    clack.frequency.exponentialRampToValueAtTime(150, now + 0.06);
    cg.gain.setValueAtTime(0.09 * amp, now);
    cg.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
    clack.connect(cg);
    cg.connect(this.masterGain);
    clack.start(now);
    clack.stop(now + 0.08);
  }

  dispose(): void {
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.initialized = false;
    this.masterGain = null;
    this.sfxBus = null;
    this.echoDelay = null;
    this.echoFeedback = null;
    this.echoWet = null;
    this.echoFilter = null;
    this.engineVoices = [];
    this.engineVoiceCount = 1;
    this.engineVoiceScale = 1;
    this.thunderBus = null;
    this.outputNode = null;
    this.analysers = null;
    this.windFilter = null;
    this.windGain = null;
    this.gravelFilter = null;
    this.gravelGain = null;
    this.rumbleGain = null;
    this.rainGain = null;
    this.rainFilter = null;
    this.weatherWindGain = null;
    this.gustDepth = null;
    this.bedRain = this.bedWind = this.bedCover = -1;
    this.gliderVarioOsc = null;
    this.gliderVarioGain = null;
    this.noiseBuffer = null;
  }
}
