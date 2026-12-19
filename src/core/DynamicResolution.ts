/**
 * Trades a little sharpness for frame rate only when the GPU genuinely and sustainably can't keep up.
 *
 * Uses real GPU timings (EXT_disjoint_timer_query_webgl2) where the browser offers them, so it never
 * lowers resolution because of a CPU hitch, and can tell when there is headroom to raise it again.
 * Without timer queries it falls back to comparing frame intervals against main-thread time.
 *
 * Conservative by design: targets a 60 fps floor (never lowers resolution on 120/144Hz monitors just
 * because frames are 65-85 fps), requires sustained slow windows before stepping down one tier at a
 * time, and only adapts during active gameplay.
 */

/** Render-scale steps. Pixel cost falls with the square: 100%, 81%, 64%, 49%. */
const SCALE_STEPS = [1.0, 0.9, 0.8, 0.7] as const;

/** Only lower resolution when sustained GPU frame time drops meaningfully below 60 fps (~47.6 fps). */
const DROP_GPU_MS = 21.0;
/** Step back up when the next higher scale is predicted to stay cleanly within a 60 fps frame (~16.5 ms). */
const RAISE_PREDICT_GPU_MS = 16.5;

/** Fallback (no timer query): sustained wall frame time below ~45.5 fps while not CPU-bound. */
const DROP_WALL_MS = 22.0;
/** Fallback: near-60 fps pacing before retrying a step up. */
const RAISE_WALL_MS = 17.5;
/** Emergency fast reaction only when genuinely choking (< ~22 fps). */
const URGENT_WALL_MS = 45.0;

const WINDOW_SAMPLES = 40;
const URGENT_SAMPLES = 14;
const MIN_GPU_SAMPLES = 8;
const URGENT_GPU_SAMPLES = 4;
const SLOW_WINDOWS_TO_DROP = 2;
const FAST_WINDOWS_TO_RAISE = 2;

const QUERY_EVERY_N_FRAMES = 3;
const MAX_PENDING_QUERIES = 6;
const SETTLE_MS = 2200;
/** Longer frames are loading hitches or tab switches, not rendering cost. */
const HITCH_MS = 250;

interface TimerExt {
  readonly TIME_ELAPSED_EXT: number;
  readonly GPU_DISJOINT_EXT: number;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[sorted.length >> 1];
}

export class DynamicResolution {
  private readonly gl: WebGL2RenderingContext;
  private readonly ext: TimerExt | null;
  private _enabled = true;
  private stepIdx = 0;
  private frame = 0;
  private settleUntil = 0;

  private activeQuery: WebGLQuery | null = null;
  private readonly pending: WebGLQuery[] = [];

  private gpuMs: number[] = [];
  private wallMs: number[] = [];
  private cpuMs: number[] = [];
  private cpuStart = 0;

  private slowStreak = 0;
  private fastStreak = 0;

  // Frame-interval fallback only: wait longer after each raise that turned out to be too much
  private retryRaiseMs = 10000;
  private lastRaiseAt = -Infinity;
  private lastChangeAt = 0;

  constructor(gl: WebGL2RenderingContext, enabled = true) {
    this.gl = gl;
    this.ext = gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExt | null;
    this._enabled = enabled;
    this.settleUntil = performance.now() + SETTLE_MS;
  }

  get enabled(): boolean {
    return this._enabled;
  }

  get scale(): number {
    return this._enabled ? SCALE_STEPS[this.stepIdx] : 1.0;
  }

  get atMinimum(): boolean {
    return this.stepIdx === SCALE_STEPS.length - 1;
  }

  /** Enables or disables dynamic scaling. Returns true when `scale` changed and targets need resizing. */
  setEnabled(enabled: boolean, nowMs = performance.now()): boolean {
    if (this._enabled === enabled) return false;
    const prevScale = this.scale;
    this._enabled = enabled;
    this.stepIdx = 0;
    this.clearSamples();
    this.settleUntil = nowMs + SETTLE_MS;
    this.retryRaiseMs = 10000;
    return this.scale !== prevScale;
  }

  /** Resets scale back to 100% with a settle grace window (e.g. after changing graphics settings). */
  reset(nowMs = performance.now(), settleMs = SETTLE_MS): boolean {
    const changed = this.stepIdx !== 0;
    this.stepIdx = 0;
    this.clearSamples();
    this.settleUntil = nowMs + settleMs;
    this.retryRaiseMs = 10000;
    return changed;
  }

  /** Pauses sampling across phase transitions/loading without changing current scale. */
  pause(nowMs = performance.now(), settleMs = 1800): void {
    this.clearSamples();
    this.settleUntil = Math.max(this.settleUntil, nowMs + settleMs);
  }

  private clearSamples(): void {
    this.gpuMs.length = 0;
    this.wallMs.length = 0;
    this.cpuMs.length = 0;
    this.slowStreak = 0;
    this.fastStreak = 0;
  }

  beginFrame(active = true): void {
    this.cpuStart = performance.now();
    this.frame++;
    if (this.ext && this.activeQuery) {
      // The previous frame threw before endFrame(); drop its half-open query
      this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
      this.gl.deleteQuery(this.activeQuery);
      this.activeQuery = null;
    }
    if (
      !this._enabled ||
      !active ||
      !this.ext ||
      this.frame % QUERY_EVERY_N_FRAMES !== 0 ||
      this.pending.length >= MAX_PENDING_QUERIES
    ) {
      return;
    }
    this.activeQuery = this.gl.createQuery();
    if (this.activeQuery) this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, this.activeQuery);
  }

  /** Call after the frame's last draw. Returns true when `scale` changed and targets need resizing. */
  endFrame(nowMs: number, frameWallMs: number, active = true): boolean {
    if (this.ext && this.activeQuery) {
      this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
      this.pending.push(this.activeQuery);
      this.activeQuery = null;
    }
    const acceptSamples = this._enabled && active && !document.hidden && nowMs >= this.settleUntil;
    this.collectQueries(acceptSamples);

    if (!this._enabled || !active || document.hidden) {
      this.clearSamples();
      return false;
    }
    if (frameWallMs > HITCH_MS || nowMs < this.settleUntil) {
      this.wallMs.length = 0;
      this.cpuMs.length = 0;
      this.gpuMs.length = 0;
      return false;
    }

    this.wallMs.push(frameWallMs);
    this.cpuMs.push(performance.now() - this.cpuStart);
    const urgent = this.wallMs.length >= URGENT_SAMPLES && median(this.wallMs) > URGENT_WALL_MS;
    if (this.wallMs.length < WINDOW_SAMPLES && !urgent) return false;

    const wall = median(this.wallMs);
    const cpu = median(this.cpuMs);
    this.wallMs.length = 0;
    this.cpuMs.length = 0;

    const next = this.ext
      ? this.stepFromGpuTime(urgent)
      : this.stepFromIntervals(nowMs, wall, cpu, urgent);
    this.gpuMs.length = 0;

    if (next === this.stepIdx) return false;

    this.stepIdx = next;
    this.lastChangeAt = nowMs;
    this.settleUntil = nowMs + SETTLE_MS;
    this.clearSamples();
    return true;
  }

  private collectQueries(acceptSamples: boolean): void {
    if (!this.ext) return;
    const disjoint = this.pending.length > 0 && this.gl.getParameter(this.ext.GPU_DISJOINT_EXT);
    while (this.pending.length > 0) {
      const query = this.pending[0];
      if (!this.gl.getQueryParameter(query, this.gl.QUERY_RESULT_AVAILABLE)) break;
      if (!disjoint && acceptSamples) {
        this.gpuMs.push(this.gl.getQueryParameter(query, this.gl.QUERY_RESULT) / 1e6);
        if (this.gpuMs.length > WINDOW_SAMPLES) this.gpuMs.shift();
      }
      this.gl.deleteQuery(query);
      this.pending.shift();
    }
  }

  private stepFromGpuTime(urgent: boolean): number {
    const minSamples = urgent ? URGENT_GPU_SAMPLES : MIN_GPU_SAMPLES;
    if (this.gpuMs.length < minSamples) return this.stepIdx;
    const gpu = median(this.gpuMs);

    // Realistic pixel-scaling estimate (~75% of GPU frame time scales with pixel count; ~25% is fixed shadows/geometry)
    const predict = (idx: number) => gpu * (0.25 + 0.75 * (SCALE_STEPS[idx] / SCALE_STEPS[this.stepIdx]) ** 2);

    if (gpu > DROP_GPU_MS && !this.atMinimum) {
      this.fastStreak = 0;
      this.slowStreak++;
      if (urgent || this.slowStreak >= SLOW_WINDOWS_TO_DROP) {
        return this.stepIdx + 1;
      }
      return this.stepIdx;
    }

    this.slowStreak = 0;
    if (this.stepIdx > 0 && predict(this.stepIdx - 1) < RAISE_PREDICT_GPU_MS) {
      this.fastStreak++;
      if (this.fastStreak >= FAST_WINDOWS_TO_RAISE) {
        return this.stepIdx - 1;
      }
      return this.stepIdx;
    }

    this.fastStreak = 0;
    return this.stepIdx;
  }

  /** Deletes any open or pending GPU timer queries. */
  dispose(): void {
    if (!this.ext) return;
    if (this.activeQuery) {
      this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
      this.gl.deleteQuery(this.activeQuery);
      this.activeQuery = null;
    }
    while (this.pending.length > 0) {
      const q = this.pending.shift();
      if (q) this.gl.deleteQuery(q);
    }
  }

  private stepFromIntervals(nowMs: number, wall: number, cpu: number, urgent: boolean): number {
    const gpuBound = wall > DROP_WALL_MS && cpu < wall * 0.65;
    if (gpuBound && !this.atMinimum) {
      this.fastStreak = 0;
      this.slowStreak++;
      if (urgent || this.slowStreak >= SLOW_WINDOWS_TO_DROP) {
        if (nowMs - this.lastRaiseAt < 8000) {
          this.retryRaiseMs = Math.min(this.retryRaiseMs * 2, 120000);
        }
        return this.stepIdx + 1;
      }
      return this.stepIdx;
    }

    this.slowStreak = 0;
    if (this.stepIdx > 0 && wall < RAISE_WALL_MS && nowMs - this.lastChangeAt > this.retryRaiseMs) {
      this.lastRaiseAt = nowMs;
      return this.stepIdx - 1;
    }
    return this.stepIdx;
  }
}
