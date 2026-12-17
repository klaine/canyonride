export interface LoadingProgressUpdate {
  percent: number;
  stage: string;
  detail?: string;
}

export type LoadingProgressCallback = (fraction: number, stage: string, detail?: string) => void;

/**
 * Yields to the browser so the DOM can paint updated progress UI and handle user input
 * without freezing the main thread. Uses a short timeout fallback so backgrounded tabs
 * (where requestAnimationFrame is throttled) still finish loading promptly.
 */
export function yieldToPaint(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof window === 'undefined' || typeof requestAnimationFrame === 'undefined') {
      resolve();
      return;
    }
    if (typeof document !== 'undefined' && document.hidden) {
      window.setTimeout(resolve, 0);
      return;
    }
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const fallbackTimer = window.setTimeout(finish, 48);
    requestAnimationFrame(() => {
      window.clearTimeout(fallbackTimer);
      finish();
    });
  });
}

/**
 * Tracks elapsed CPU time inside a loop and yields cleanly to the browser whenever
 * the current frame slice exceeds `budgetMs`, preventing long-task freezes while
 * adding minimal overhead to total load time.
 */
export class FrameBudget {
  private sliceStart: number;
  private readonly budgetMs: number;

  constructor(budgetMs = 12) {
    this.budgetMs = budgetMs;
    this.sliceStart = performance.now();
  }

  reset(): void {
    this.sliceStart = performance.now();
  }

  shouldYield(): boolean {
    return performance.now() - this.sliceStart >= this.budgetMs;
  }

  async yieldIfNeeded(): Promise<boolean> {
    if (!this.shouldYield()) return false;
    await yieldToPaint();
    this.sliceStart = performance.now();
    return true;
  }

  async yieldNow(): Promise<void> {
    await yieldToPaint();
    this.sliceStart = performance.now();
  }
}
