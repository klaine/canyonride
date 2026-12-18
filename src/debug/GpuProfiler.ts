/**
 * On-demand GPU timing for the dev harness (`window.__CANYON_RIDE__.profileGpu()`).
 *
 * Uses `EXT_disjoint_timer_query_webgl2`, which allows one `TIME_ELAPSED` query at a time, so labels cannot nest as
 * queries. Instead the profiler keeps a label stack and times *exclusive* segments: entering a label ends the
 * parent's running query and starts a new one, and leaving it resumes the parent. Every millisecond therefore lands
 * in exactly one label, and the labels add up to the frame.
 *
 * Nothing is installed until `measure()` runs, and every wrapper is removed when it finishes, so a normal session
 * pays nothing for this.
 */

interface TimerQueryExt {
  readonly TIME_ELAPSED_EXT: number;
  readonly GPU_DISJOINT_EXT: number;
}

interface PendingQuery {
  query: WebGLQuery;
  label: string;
}

export interface GpuProfileRow {
  label: string;
  /** Mean GPU milliseconds per frame spent in this label alone. */
  ms: number;
  /** Share of the measured frame, 0..100. */
  percent: number;
}

export interface GpuProfileResult {
  supported: boolean;
  frames: number;
  totalMs: number;
  rows: GpuProfileRow[];
}

type AnyFn = (...args: never[]) => unknown;

export class GpuProfiler {
  private readonly gl: WebGL2RenderingContext;
  private readonly ext: TimerQueryExt | null;
  private readonly stack: string[] = [];
  private readonly pending: PendingQuery[] = [];
  private readonly totals = new Map<string, number>();
  private readonly restores: Array<() => void> = [];
  private current: WebGLQuery | null = null;
  private frames = 0;
  private active = false;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.ext = gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerQueryExt | null;
  }

  get supported(): boolean {
    return this.ext !== null;
  }

  /** The label GPU work is being charged to right now, or null outside a measurement. */
  get currentLabel(): string | null {
    return this.active && this.stack.length > 0 ? this.stack[this.stack.length - 1] : null;
  }

  push(label: string): void {
    if (!this.active) return;
    this.endCurrent();
    this.stack.push(label);
    this.beginCurrent();
  }

  pop(): void {
    if (!this.active) return;
    this.endCurrent();
    this.stack.pop();
    if (this.stack.length > 0) this.beginCurrent();
  }

  /**
   * Charges everything `owner[method]` does to `label` for the length of the measurement. `labelFor` can pick the
   * label per call (return null to leave the call unlabelled).
   */
  wrap<T extends object, K extends keyof T>(
    owner: T,
    method: K,
    label: string | ((...args: unknown[]) => string | null)
  ): void {
    const original = owner[method] as unknown as AnyFn;
    if (typeof original !== 'function') return;
    const hadOwn = Object.prototype.hasOwnProperty.call(owner, method);
    const call = original as (...a: unknown[]) => unknown;
    const push = (name: string) => this.push(name);
    const pop = () => this.pop();
    const wrapped = function (this: unknown, ...args: unknown[]): unknown {
      const name = typeof label === 'function' ? label(...args) : label;
      if (name === null) return call.apply(this, args);
      push(name);
      try {
        return call.apply(this, args);
      } finally {
        pop();
      }
    };
    this.replace(owner, method, wrapped, original, hadOwn);
  }

  /**
   * Wraps the app's per-frame function: GPU work no other label claims is charged to `unattributed`, and the frame
   * is counted when the function returns.
   */
  wrapFrame<T extends object, K extends keyof T>(owner: T, method: K): void {
    const original = owner[method] as unknown as AnyFn;
    if (typeof original !== 'function') return;
    const hadOwn = Object.prototype.hasOwnProperty.call(owner, method);
    const call = original as (...a: unknown[]) => unknown;
    const push = (name: string) => this.push(name);
    const pop = () => this.pop();
    const frameEnd = () => this.frameEnd();
    const wrapped = function (this: unknown, ...args: unknown[]): unknown {
      push('unattributed');
      try {
        return call.apply(this, args);
      } finally {
        pop();
        frameEnd();
      }
    };
    this.replace(owner, method, wrapped, original, hadOwn);
  }

  private replace<T extends object, K extends keyof T>(
    owner: T,
    method: K,
    wrapped: unknown,
    original: unknown,
    hadOwn: boolean
  ): void {
    const slot = owner as Record<PropertyKey, unknown>;
    slot[method as PropertyKey] = wrapped;
    this.restores.push(() => {
      if (hadOwn) slot[method as PropertyKey] = original;
      else delete slot[method as PropertyKey];
    });
  }

  private frameEnd(): void {
    if (!this.active) return;
    this.frames++;
    this.collect();
  }

  /**
   * Runs `install` (which should `wrap` whatever is to be timed), measures `frameCount` frames, removes every
   * wrapper again and returns the mean exclusive GPU time per label.
   */
  async measure(frameCount: number, install: () => void): Promise<GpuProfileResult> {
    if (!this.ext || this.active) {
      return { supported: this.ext !== null, frames: 0, totalMs: 0, rows: [] };
    }
    this.totals.clear();
    this.frames = 0;
    this.stack.length = 0;
    install();
    this.active = true;
    const deadline = performance.now() + 30000;
    while (this.frames < frameCount && performance.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    this.endCurrent();
    this.active = false;
    this.stack.length = 0;
    for (const restore of this.restores.splice(0)) restore();
    // Results arrive a few frames late: give the driver a moment, then take what is ready
    const frames = this.frames;
    const drainUntil = performance.now() + 1500;
    while (this.pending.length > 0 && performance.now() < drainUntil) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      this.collect();
    }
    for (const p of this.pending.splice(0)) this.gl.deleteQuery(p.query);

    let totalMs = 0;
    for (const sum of this.totals.values()) totalMs += sum;
    totalMs /= Math.max(1, frames);
    const rows: GpuProfileRow[] = [];
    for (const [label, sum] of this.totals) {
      const ms = sum / Math.max(1, frames);
      rows.push({
        label,
        ms: Math.round(ms * 1000) / 1000,
        percent: totalMs > 0 ? Math.round((ms / totalMs) * 1000) / 10 : 0,
      });
    }
    rows.sort((a, b) => b.ms - a.ms);
    return { supported: true, frames, totalMs: Math.round(totalMs * 1000) / 1000, rows };
  }

  private beginCurrent(): void {
    if (!this.ext) return;
    const query = this.gl.createQuery();
    if (!query) return;
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, query);
    this.current = query;
  }

  private endCurrent(): void {
    if (!this.ext || !this.current) return;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.pending.push({ query: this.current, label: this.stack[this.stack.length - 1] ?? 'unattributed' });
    this.current = null;
  }

  private collect(): void {
    if (!this.ext) return;
    const gl = this.gl;
    // A disjoint event (GPU reset, throttling) makes timings read since the last check meaningless
    const disjoint = Boolean(gl.getParameter(this.ext.GPU_DISJOINT_EXT));
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const p = this.pending[i];
      if (!gl.getQueryParameter(p.query, gl.QUERY_RESULT_AVAILABLE)) continue;
      if (!disjoint) {
        const ms = (gl.getQueryParameter(p.query, gl.QUERY_RESULT) as number) / 1e6;
        this.totals.set(p.label, (this.totals.get(p.label) ?? 0) + ms);
      }
      gl.deleteQuery(p.query);
      this.pending.splice(i, 1);
    }
  }
}
