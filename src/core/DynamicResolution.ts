/**
 * Trades a little sharpness for frame rate only when the GPU genuinely can't keep up.
 *
 * Uses real GPU timings (EXT_disjoint_timer_query_webgl2) where the browser offers them, so it never
 * lowers resolution because of a CPU hitch, and can tell when there is headroom to raise it again.
 * Without timer queries it falls back to comparing frame intervals against main-thread time.
 */

/** Render-scale steps. Pixel cost falls with the square: 100%, 77%, 59%, 45%. */
const SCALE_STEPS = [1.0, 0.88, 0.77, 0.67] as const;

/** Never chase more than 90 fps: above that, image quality is worth more than extra frames. */
const FASTEST_TARGET_MS = 1000 / 90;

const WINDOW_SAMPLES = 24;
/** When frames take 3x the budget, react after this many frames instead of a full window. */
const URGENT_SAMPLES = 8;
const QUERY_EVERY_N_FRAMES = 3;
const MAX_PENDING_QUERIES = 6;
const SETTLE_MS = 1500;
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
  private stepIdx = 0;
  private frame = 0;
  private settleUntil = 0;

  private activeQuery: WebGLQuery | null = null;
  private readonly pending: WebGLQuery[] = [];

  private gpuMs: number[] = [];
  private wallMs: number[] = [];
  private cpuMs: number[] = [];
  private recentWalls: number[] = [];
  private cpuStart = 0;
  /** Steady typical frame interval seen so far, i.e. the display's refresh interval. */
  private refreshMs = 1000 / 60;

  // Frame-interval fallback only: wait longer after each raise that turned out to be too much
  private retryRaiseMs = 12000;
  private lastRaiseAt = -Infinity;
  private lastChangeAt = 0;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.ext = gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExt | null;
  }

  get scale(): number {
    return SCALE_STEPS[this.stepIdx];
  }

  get atMinimum(): boolean {
    return this.stepIdx === SCALE_STEPS.length - 1;
  }

  beginFrame(): void {
    this.cpuStart = performance.now();
    this.frame++;
    if (this.ext && this.activeQuery) {
      // The previous frame threw before endFrame(); drop its half-open query
      this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
      this.gl.deleteQuery(this.activeQuery);
      this.activeQuery = null;
    }
    if (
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
  endFrame(nowMs: number, frameWallMs: number): boolean {
    if (this.ext && this.activeQuery) {
      this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
      this.pending.push(this.activeQuery);
      this.activeQuery = null;
    }
    this.collectQueries(nowMs);

    if (frameWallMs > HITCH_MS || document.hidden || nowMs < this.settleUntil) {
      this.wallMs.length = 0;
      this.cpuMs.length = 0;
      return false;
    }
    this.wallMs.push(frameWallMs);
    this.cpuMs.push(performance.now() - this.cpuStart);
    const urgent =
      this.wallMs.length >= URGENT_SAMPLES &&
      median(this.wallMs) > Math.max(this.refreshMs, FASTEST_TARGET_MS) * 3;
    if (this.wallMs.length < WINDOW_SAMPLES && !urgent) return false;

    const wall = median(this.wallMs);
    const cpu = median(this.cpuMs);
    // Require 3 consistently fast windows (<14ms) before dropping below 60Hz budget so one
    // jittery/short window never permanently ratchets a 60Hz display onto a 90fps target.
    this.recentWalls.push(wall);
    if (this.recentWalls.length > 10) this.recentWalls.shift();
    if (this.recentWalls.length >= 3) {
      const sortedWalls = [...this.recentWalls].sort((a, b) => a - b);
      const steadyFast = sortedWalls[Math.min(2, sortedWalls.length - 1)];
      this.refreshMs = steadyFast < 14.0 ? Math.max(4, Math.min(1000 / 60, steadyFast)) : 1000 / 60;
    }
    this.wallMs.length = 0;
    this.cpuMs.length = 0;

    const budget = Math.max(this.refreshMs, FASTEST_TARGET_MS);
    const next = this.ext
      ? this.stepFromGpuTime(budget, urgent ? 2 : WINDOW_SAMPLES)
      : this.stepFromIntervals(nowMs, budget, wall, cpu);
    if (next === this.stepIdx) return false;

    this.stepIdx = next;
    this.lastChangeAt = nowMs;
    this.settleUntil = nowMs + SETTLE_MS;
    this.gpuMs.length = 0;
    return true;
  }

  private collectQueries(nowMs: number): void {
    if (!this.ext) return;
    const disjoint = this.pending.length > 0 && this.gl.getParameter(this.ext.GPU_DISJOINT_EXT);
    while (this.pending.length > 0) {
      const query = this.pending[0];
      if (!this.gl.getQueryParameter(query, this.gl.QUERY_RESULT_AVAILABLE)) break;
      if (!disjoint && nowMs >= this.settleUntil) {
        this.gpuMs.push(this.gl.getQueryParameter(query, this.gl.QUERY_RESULT) / 1e6);
        if (this.gpuMs.length > WINDOW_SAMPLES) this.gpuMs.shift();
      }
      this.gl.deleteQuery(query);
      this.pending.shift();
    }
  }

  private stepFromGpuTime(budget: number, minSamples: number): number {
    if (this.gpuMs.length < minSamples) return this.stepIdx;
    const gpu = median(this.gpuMs);
    const predict = (idx: number) => gpu * (SCALE_STEPS[idx] / this.scale) ** 2;

    let idx = this.stepIdx;
    if (gpu > budget * 0.95) {
      while (idx < SCALE_STEPS.length - 1 && predict(idx) > budget * 0.85) idx++;
    } else if (idx > 0 && predict(idx - 1) < budget * 0.75) {
      idx--;
    }
    return idx;
  }

  private stepFromIntervals(nowMs: number, budget: number, wall: number, cpu: number): number {
    const gpuBound = wall > budget * 1.2 && cpu < wall * 0.6;
    if (gpuBound && !this.atMinimum) {
      if (nowMs - this.lastRaiseAt < 6000) this.retryRaiseMs = Math.min(this.retryRaiseMs * 2, 120000);
      return this.stepIdx + 1;
    }
    if (this.stepIdx > 0 && wall < budget * 1.08 && nowMs - this.lastChangeAt > this.retryRaiseMs) {
      this.lastRaiseAt = nowMs;
      return this.stepIdx - 1;
    }
    return this.stepIdx;
  }
}
