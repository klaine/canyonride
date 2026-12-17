import {
  type CapturedScreenshot,
  type DebugRayProbeResult,
  type DebugSnapshotContext,
  type DebugSnapshotData,
  formatDebugBugReport,
  probeSceneAtNdc,
} from '../debug/DebugSnapshot';

export interface DebugModalCallbacks {
  onClose: (goToPauseMenu: boolean) => void;
  onEnterFreeCam?: () => void;
}

/**
 * Interactive Debug Bug Snapshot modal:
 * - Displays the frozen WebGL frame with click-to-pin 3D raycasting
 * - Copies the PNG screenshot directly to clipboard (or saves as PNG)
 * - Copies the full Markdown AI bug report (with optional user note + pinned 3D hit + repro URL)
 */
export class DebugModal {
  private readonly overlay = document.getElementById('debug-overlay') as HTMLElement;
  private readonly closeX = document.getElementById('debug-close-x') as HTMLButtonElement;
  private readonly summaryPill = document.getElementById('debug-summary-pill') as HTMLElement;
  private readonly shotDims = document.getElementById('debug-shot-dims') as HTMLElement;
  private readonly shotWrap = document.getElementById('debug-shot-wrap') as HTMLElement;
  private readonly shotImg = document.getElementById('debug-shot-img') as HTMLImageElement;
  private readonly pinMarker = document.getElementById('debug-pin-marker') as HTMLElement;
  private readonly pinHint = document.getElementById('debug-pin-hint') as HTMLElement;
  private readonly copyImgBtn = document.getElementById('debug-copy-img-btn') as HTMLButtonElement;
  private readonly saveImgBtn = document.getElementById('debug-save-img-btn') as HTMLButtonElement;
  private readonly clearPinBtn = document.getElementById('debug-clear-pin-btn') as HTMLButtonElement;
  private readonly noteInput = document.getElementById('debug-note-input') as HTMLTextAreaElement;
  private readonly reportText = document.getElementById('debug-report-text') as HTMLTextAreaElement;
  private readonly copyStatus = document.getElementById('debug-copy-status') as HTMLElement;
  private readonly copyTextBtn = document.getElementById('debug-copy-text-btn') as HTMLButtonElement;
  private readonly copyUrlBtn = document.getElementById('debug-copy-url-btn') as HTMLButtonElement;
  private readonly freeCamBtn = document.getElementById('debug-freecam-btn') as HTMLButtonElement | null;
  private readonly resumeBtn = document.getElementById('debug-resume-btn') as HTMLButtonElement;
  private readonly pauseMenuBtn = document.getElementById('debug-pause-menu-btn') as HTMLButtonElement;

  private openState = false;
  private screenshot: CapturedScreenshot | null = null;
  private snapshot: DebugSnapshotData | null = null;
  private probeCtx: DebugSnapshotContext | null = null;
  private pinnedProbe: DebugRayProbeResult | null = null;
  private statusTimer = 0;
  private readonly callbacks: DebugModalCallbacks;

  constructor(callbacks: DebugModalCallbacks) {
    this.callbacks = callbacks;
    this.bindEvents();
  }

  get isOpen(): boolean {
    return this.openState;
  }

  open(
    screenshot: CapturedScreenshot,
    snapshot: DebugSnapshotData,
    probeCtx: DebugSnapshotContext,
    openedFromPhase: string
  ): void {
    this.screenshot = screenshot;
    this.snapshot = snapshot;
    this.probeCtx = probeCtx;
    this.pinnedProbe = null;
    this.openState = true;

    this.shotImg.src = screenshot.dataUrl;
    this.shotDims.textContent = `${screenshot.width}×${screenshot.height} PNG`;
    this.summaryPill.textContent = snapshot.summaryLines[0] ?? 'SNAPSHOT';
    this.pinMarker.classList.add('hidden');
    this.clearPinBtn.classList.add('hidden');
    this.pinHint.textContent =
      'Click anywhere on the frame to raycast & pin a specific rock/gap in 3D · Right-click image to copy directly.';
    this.noteInput.value = '';
    this.setStatus('');

    this.resumeBtn.textContent =
      openedFromPhase === 'playing'
        ? 'RESUME RIDE'
        : openedFromPhase === 'freecam'
          ? 'BACK TO FREE-FLY'
          : openedFromPhase === 'paused'
            ? 'BACK TO PAUSE'
            : 'CLOSE';
    this.pauseMenuBtn.classList.toggle('hidden', openedFromPhase !== 'playing' && openedFromPhase !== 'freecam');
    this.freeCamBtn?.classList.toggle('hidden', openedFromPhase === 'freecam' || !this.callbacks.onEnterFreeCam);

    this.refreshReportText();
    this.overlay.classList.remove('hidden');
    // Focus note input? Keep focus neutral so F9/`/Esc close cleanly without trapping keystrokes,
    // user can click right into note or copy buttons immediately!
    this.copyTextBtn.focus({ preventScroll: true });
  }

  close(goToPauseMenu = false): void {
    if (!this.openState) return;
    this.openState = false;
    this.overlay.classList.add('hidden');
    this.probeCtx = null;
    this.callbacks.onClose(goToPauseMenu);
  }

  private bindEvents(): void {
    this.closeX.addEventListener('click', () => this.close(false));
    this.resumeBtn.addEventListener('click', () => this.close(false));
    this.pauseMenuBtn.addEventListener('click', () => this.close(true));
    this.freeCamBtn?.addEventListener('click', () => {
      if (!this.openState) return;
      this.openState = false;
      this.overlay.classList.add('hidden');
      this.probeCtx = null;
      this.callbacks.onEnterFreeCam?.();
    });

    // Clicking the dark backdrop closes cleanly back to previous phase
    this.overlay.addEventListener('click', (ev) => {
      if (ev.target === this.overlay) this.close(false);
    });

    // Escape closes even when typing inside the note textarea; F9/Backquote toggles when not typing
    this.overlay.addEventListener('keydown', (ev) => {
      if (ev.code === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        this.close(false);
      } else if (
        ev.code === 'F8' &&
        document.activeElement !== this.noteInput &&
        this.callbacks.onEnterFreeCam
      ) {
        ev.preventDefault();
        ev.stopPropagation();
        this.openState = false;
        this.overlay.classList.add('hidden');
        this.probeCtx = null;
        this.callbacks.onEnterFreeCam();
      } else if (
        (ev.code === 'F9' || ev.code === 'Backquote') &&
        document.activeElement !== this.noteInput
      ) {
        ev.preventDefault();
        ev.stopPropagation();
        this.close(false);
      }
    });

    this.noteInput.addEventListener('input', () => this.refreshReportText());

    this.shotWrap.addEventListener('click', (ev) => this.handleScreenshotClick(ev));
    this.clearPinBtn.addEventListener('click', () => {
      this.pinnedProbe = null;
      this.pinMarker.classList.add('hidden');
      this.clearPinBtn.classList.add('hidden');
      this.pinHint.textContent =
        'Click anywhere on the frame to raycast & pin a specific rock/gap in 3D · Right-click image to copy directly.';
      this.refreshReportText();
      this.setStatus('PIN CLEARED');
    });

    this.copyImgBtn.addEventListener('click', () => void this.copyScreenshotToClipboard());
    this.saveImgBtn.addEventListener('click', () => this.downloadScreenshotPng());
    this.copyTextBtn.addEventListener('click', () => void this.copyTextToClipboard(this.reportText.value, 'TEXT REPORT COPIED ✓'));
    this.copyUrlBtn.addEventListener('click', () => {
      if (this.snapshot) {
        void this.copyTextToClipboard(this.snapshot.reproUrl, 'REPRO URL COPIED ✓');
      }
    });
  }

  private handleScreenshotClick(ev: MouseEvent): void {
    if (!this.probeCtx || !this.snapshot) return;
    const rect = this.shotImg.getBoundingClientRect();
    const natW = this.shotImg.naturalWidth || rect.width;
    const natH = this.shotImg.naturalHeight || rect.height;
    if (rect.width <= 1 || rect.height <= 1) return;

    // Exact rendered rectangle inside object-fit: contain box
    const boxRatio = rect.width / rect.height;
    const imgRatio = natW / Math.max(1, natH);
    let drawW = rect.width;
    let drawH = rect.height;
    let offX = 0;
    let offY = 0;
    if (imgRatio > boxRatio) {
      drawH = rect.width / imgRatio;
      offY = (rect.height - drawH) * 0.5;
    } else {
      drawW = rect.height * imgRatio;
      offX = (rect.width - drawW) * 0.5;
    }

    const u = Math.max(0, Math.min(1, (ev.clientX - rect.left - offX) / Math.max(1, drawW)));
    const v = Math.max(0, Math.min(1, (ev.clientY - rect.top - offY) / Math.max(1, drawH)));
    const ndcX = u * 2 - 1;
    const ndcY = 1 - v * 2;

    this.pinnedProbe = probeSceneAtNdc(ndcX, ndcY, this.probeCtx);

    const wrapRect = this.shotWrap.getBoundingClientRect();
    const markerX = rect.left - wrapRect.left + offX + u * drawW;
    const markerY = rect.top - wrapRect.top + offY + v * drawH;
    this.pinMarker.style.left = `${markerX.toFixed(1)}px`;
    this.pinMarker.style.top = `${markerY.toFixed(1)}px`;
    this.pinMarker.classList.remove('hidden');
    this.clearPinBtn.classList.remove('hidden');

    const topHit = this.pinnedProbe.hits[0];
    this.pinHint.textContent = topHit
      ? `Pinned (${Math.round(u * 100)}%, ${Math.round(v * 100)}%): ${topHit.label} @ ${topHit.distance.toFixed(1)}m`
      : `Pinned (${Math.round(u * 100)}%, ${Math.round(v * 100)}%): Open sky / void (possible wall gap!)`;

    this.refreshReportText();
    this.setStatus('3D POINT PINNED IN REPORT ✓');
  }

  private refreshReportText(): void {
    if (!this.snapshot) return;
    this.reportText.value = formatDebugBugReport(
      this.snapshot,
      this.noteInput.value,
      this.pinnedProbe
    );
  }

  private async copyScreenshotToClipboard(): Promise<void> {
    if (!this.screenshot) return;
    try {
      if (
        typeof navigator !== 'undefined' &&
        navigator.clipboard &&
        typeof navigator.clipboard.write === 'function' &&
        typeof ClipboardItem !== 'undefined'
      ) {
        await navigator.clipboard.write([
          new ClipboardItem({ 'image/png': this.screenshot.blob }),
        ]);
        this.setStatus('SCREENSHOT COPIED TO CLIPBOARD ✓');
        return;
      }
      this.setStatus('CLIPBOARD IMAGE BLOCKED — RIGHT-CLICK IMAGE OR USE SAVE PNG', true);
    } catch {
      this.setStatus('CLIPBOARD IMAGE BLOCKED — RIGHT-CLICK IMAGE OR USE SAVE PNG', true);
    }
  }

  private downloadScreenshotPng(): void {
    if (!this.screenshot || !this.snapshot) return;
    const link = document.createElement('a');
    link.href = this.screenshot.dataUrl;
    link.download = this.snapshot.suggestedFilename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    this.setStatus(`SAVED ${this.snapshot.suggestedFilename}`);
  }

  private async copyTextToClipboard(text: string, okMsg: string): Promise<void> {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        this.setStatus(okMsg);
        return;
      }
    } catch {
      // Fallback below
    }
    try {
      const prevVal = this.reportText.value;
      const tempSwap = text !== prevVal;
      if (tempSwap) this.reportText.value = text;
      this.reportText.focus();
      this.reportText.select();
      const ok = document.execCommand('copy');
      if (tempSwap) this.reportText.value = prevVal;
      this.setStatus(ok ? okMsg : 'SELECT & PRESS CTRL+C TO COPY', !ok);
    } catch {
      this.setStatus('SELECT & PRESS CTRL+C TO COPY', true);
    }
  }

  private setStatus(msg: string, isError = false): void {
    window.clearTimeout(this.statusTimer);
    this.copyStatus.textContent = msg;
    this.copyStatus.classList.toggle('is-error', isError);
    if (msg) {
      this.statusTimer = window.setTimeout(() => {
        this.copyStatus.textContent = '';
        this.copyStatus.classList.remove('is-error');
      }, 4200);
    }
  }
}
