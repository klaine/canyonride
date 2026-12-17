import * as THREE from 'three';

export class InputManager {
  private readonly keysDown = new Set<string>();
  private readonly keysJustPressed = new Set<string>();
  private readonly keysJustReleased = new Set<string>();

  readonly mouseNDC = new THREE.Vector2(0, 0.08);
  readonly mouseScreen = { x: window.innerWidth * 0.5, y: window.innerHeight * 0.46 };

  /** Dev-only: forces throttle on (used by ?shot= capture mode). */
  forceThrottle = false;
  /** True while actively riding (gates preventDefault, RMB reload, context menu). */
  isPlaying = false;
  /** Hands-free gas toggle (OFF by default; brake still overrides). Works on both desktop and touch. */
  autoThrottle = false;

  /** True when playing on a phone/tablet coarse pointer, ?touch=1, or after any touch event. */
  isTouchActive = false;

  // Continuous & discrete virtual touch control states (updated by TouchControls)
  touchSteerAxis = 0;
  touchThrottle = false;
  touchBrake = false;
  touchAirFrontflip = false;
  touchAirBackflip = false;
  touchJumpHeld = false;
  touchJumpJustPressed = false;
  touchJumpJustReleased = false;
  touchFireHeld = false;
  touchFireJustPressed = false;
  touchReloadJustPressed = false;
  touchPauseJustPressed = false;
  touchWhipHeld = false;
  touchNacHeld = false;
  touchSuperHeld = false;

  // Gamepad polled state (zero overhead when disconnected)
  private gpSteerAxis = 0;
  private gpThrottle = false;
  private gpBrake = false;
  private gpAirFrontflip = false;
  private gpAirBackflip = false;
  private gpJumpHeld = false;
  private gpFireHeld = false;
  private gpFireJustPressed = false;
  private gpReloadJustPressed = false;
  private gpPauseJustPressed = false;
  private gpCameraJustPressed = false;
  private gpWhipHeld = false;
  private gpNacHeld = false;
  private gpSuperHeld = false;
  private gpPrevJump = false;
  private gpPrevFire = false;
  private gpPrevReload = false;
  private gpPrevPause = false;
  private gpPrevCamera = false;

  private lastWhipDir = 1;
  private lastTouchTimeMs = -9999;
  private readonly touchLock: 'on' | 'off' | null;
  private onTouchActivatedCb?: () => void;

  private mouseDown = false;
  private mouseJustPressed = false;
  private mouseReloadJustPressed = false;
  private hasMovedMouse = false;
  private hasAssistedAim = false;
  private lastMouseClientX = NaN;
  private lastMouseClientY = NaN;
  private lastManualAimMs = -Infinity;
  private wheelDeltaAccum = 0;

  // Sub-frame / landing-tolerant jump buffers (survives 0-substep frames on 144Hz+ displays)
  private jumpPressBuffer = 0;
  private jumpReleaseBuffer = 0;

  private readonly onKeyDownBound: (e: KeyboardEvent) => void;
  private readonly onKeyUpBound: (e: KeyboardEvent) => void;
  private readonly onMouseMoveBound: (e: MouseEvent) => void;
  private readonly onMouseDownBound: (e: MouseEvent) => void;
  private readonly onMouseUpBound: (e: MouseEvent) => void;
  private readonly onContextMenuBound: (e: MouseEvent) => void;
  private readonly onWheelBound: (e: WheelEvent) => void;
  private readonly onTouchDetectBound: () => void;
  private readonly onBlurBound: () => void;

  constructor() {
    const params = new URLSearchParams(window.location.search);
    const touchParam = params.get('touch')?.toLowerCase();
    const forceTouchOn = touchParam === '1' || touchParam === 'true' || touchParam === 'on';
    const forceTouchOff = touchParam === '0' || touchParam === 'false' || touchParam === 'off';
    this.touchLock = forceTouchOn ? 'on' : forceTouchOff ? 'off' : null;
    const isCoarseDevice =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: coarse)').matches &&
      (navigator.maxTouchPoints ?? 0) > 0;

    if (forceTouchOn || (!forceTouchOff && isCoarseDevice)) {
      this.setTouchMode(true);
    }

    this.onKeyDownBound = (e) => {
      if (this.isTypingInInput(e.target)) return;
      const code = e.code || (e.key.length === 1 ? `Key${e.key.toUpperCase()}` : e.key);
      if (!this.keysDown.has(code)) {
        this.keysJustPressed.add(code);
        if (code === 'Space') this.jumpPressBuffer = 0.12;
      }
      this.keysDown.add(code);
      if (
        this.isTouchActive &&
        this.touchLock !== 'on' &&
        performance.now() - this.lastTouchTimeMs > 2000 &&
        ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(code)
      ) {
        this.setTouchMode(false);
      }
      if (this.isPlaying && ['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(code)) {
        e.preventDefault();
      }
      if (code === 'F9' || code === 'Backquote') {
        e.preventDefault();
      }
    };

    this.onKeyUpBound = (e) => {
      const code = e.code || (e.key.length === 1 ? `Key${e.key.toUpperCase()}` : e.key);
      if (this.keysDown.has(code)) {
        this.keysJustReleased.add(code);
        if (code === 'Space') this.jumpReleaseBuffer = 0.12;
      }
      this.keysDown.delete(code);
    };

    this.onMouseMoveBound = (e) => {
      // Ignore synthetic mouse events emitted by mobile browsers right after touch gestures
      if (performance.now() - this.lastTouchTimeMs < 500) return;
      if (this.mouseDown && (e.buttons & 1) === 0) {
        this.mouseDown = false;
      }
      if (this.isTouchActive && this.isUiElement(e.target)) return;
      this.lastMouseClientX = e.clientX;
      this.lastMouseClientY = e.clientY;
      this.setAimScreenPosition(e.clientX, e.clientY);
    };

    this.onMouseDownBound = (e) => {
      if (performance.now() - this.lastTouchTimeMs < 500) return;
      if (e.button === 0 && !this.isUiElement(e.target)) {
        this.mouseDown = true;
        this.mouseJustPressed = true;
        // Don't snap an Auto-Aim-locked reticle back to a stationary hidden OS cursor on click!
        const cursorMoved =
          !Number.isFinite(this.lastMouseClientX) ||
          Math.hypot(e.clientX - this.lastMouseClientX, e.clientY - this.lastMouseClientY) > 4;
        if (!this.hasAssistedAim || cursorMoved) {
          this.lastMouseClientX = e.clientX;
          this.lastMouseClientY = e.clientY;
          this.setAimScreenPosition(e.clientX, e.clientY);
        }
      } else if (e.button === 2 && this.isPlaying && !this.isUiElement(e.target)) {
        this.mouseReloadJustPressed = true;
      }
    };

    this.onMouseUpBound = (e) => {
      if (e.button === 0) {
        this.mouseDown = false;
      }
    };

    this.onContextMenuBound = (e) => {
      if (this.isPlaying && !this.isTypingInInput(e.target)) {
        e.preventDefault();
      }
    };

    this.onWheelBound = (e) => {
      if (e.target instanceof HTMLElement) {
        const overlay = e.target.closest<HTMLElement>('.overlay-screen:not(.hidden)');
        if (overlay) {
          if (e.target.closest('select, input, textarea')) return;
          const card = e.target.closest<HTMLElement>('.overlay-card');
          if (
            (card && card.scrollHeight > card.clientHeight + 2) ||
            overlay.scrollHeight > overlay.clientHeight + 2
          ) {
            return;
          }
        } else {
          e.preventDefault();
        }
      }
      const px =
        e.deltaMode === 1 ? e.deltaY * 32 : e.deltaMode === 2 ? e.deltaY * 240 : e.deltaY;
      if (Math.abs(px) > 0.01) {
        this.wheelDeltaAccum += THREE.MathUtils.clamp(px / 100, -4, 4);
      }
    };

    this.onTouchDetectBound = () => {
      this.recordTouchTimestamp();
      if (!this.isTouchActive && this.touchLock !== 'off') {
        this.setTouchMode(true);
        this.onTouchActivatedCb?.();
      }
    };

    this.onBlurBound = () => {
      this.keysDown.clear();
      this.mouseDown = false;
      this.wheelDeltaAccum = 0;
      this.jumpPressBuffer = 0;
      this.jumpReleaseBuffer = 0;
      this.clearTouchInputs();
      this.clearGamepadInputs();
    };

    window.addEventListener('keydown', this.onKeyDownBound, { passive: false });
    window.addEventListener('keyup', this.onKeyUpBound);
    window.addEventListener('mousemove', this.onMouseMoveBound);
    window.addEventListener('mousedown', this.onMouseDownBound);
    window.addEventListener('mouseup', this.onMouseUpBound);
    window.addEventListener('contextmenu', this.onContextMenuBound);
    window.addEventListener('wheel', this.onWheelBound, { passive: false });
    window.addEventListener('touchstart', this.onTouchDetectBound, { passive: true });
    window.addEventListener('blur', this.onBlurBound);
  }

  setTouchActivatedListener(cb: () => void): void {
    this.onTouchActivatedCb = cb;
  }

  setTouchMode(enabled: boolean): void {
    this.isTouchActive = enabled;
    document.body.classList.toggle('touch-active', enabled);
    if (!enabled) {
      this.clearTouchInputs();
    }
  }

  markTouchActive(): void {
    this.recordTouchTimestamp();
    if (!this.isTouchActive && this.touchLock !== 'off') {
      this.setTouchMode(true);
      this.onTouchActivatedCb?.();
    }
  }

  recordTouchTimestamp(): void {
    this.lastTouchTimeMs = performance.now();
  }

  markTouchJumpPressed(): void {
    this.touchJumpHeld = true;
    this.touchJumpJustPressed = true;
    this.jumpPressBuffer = 0.12;
  }

  markTouchJumpReleased(): void {
    this.touchJumpHeld = false;
    this.touchJumpJustReleased = true;
    this.jumpReleaseBuffer = 0.12;
  }

  /** Called inside fixed-timestep physics to tick jump buffers. */
  tickPhysicsBuffers(dt: number): void {
    if (this.jumpPressBuffer > 0) this.jumpPressBuffer = Math.max(0, this.jumpPressBuffer - dt);
    if (this.jumpReleaseBuffer > 0) this.jumpReleaseBuffer = Math.max(0, this.jumpReleaseBuffer - dt);
  }

  consumeJumpPress(): boolean {
    if (this.jumpPressBuffer > 0 || this.touchJumpJustPressed || this.wasPressed('Space')) {
      this.jumpPressBuffer = 0;
      return true;
    }
    return false;
  }

  consumeJumpRelease(): boolean {
    if (this.jumpReleaseBuffer > 0 || this.touchJumpJustReleased || this.wasReleased('Space')) {
      this.jumpReleaseBuffer = 0;
      return true;
    }
    return false;
  }

  setAimScreenPosition(clientX: number, clientY: number): void {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    const x = THREE.MathUtils.clamp(clientX, 8, w - 8);
    const y = THREE.MathUtils.clamp(clientY, 8, h - 8);
    this.hasMovedMouse = true;
    this.hasAssistedAim = false;
    this.lastManualAimMs = performance.now();
    this.mouseScreen.x = x;
    this.mouseScreen.y = y;
    this.mouseNDC.x = (x / w) * 2 - 1;
    this.mouseNDC.y = -(y / h) * 2 + 1;
  }

  syncAimOnResize(): void {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    this.mouseScreen.x = THREE.MathUtils.clamp((this.mouseNDC.x + 1) * 0.5 * w, 8, w - 8);
    this.mouseScreen.y = THREE.MathUtils.clamp((1 - this.mouseNDC.y) * 0.5 * h, 8, h - 8);
  }

  /** Seconds since the player last aimed by hand (mouse, tap or drag). */
  get sinceManualAim(): number {
    return (performance.now() - this.lastManualAimMs) / 1000;
  }

  /** Auto-aim moving the sight, which doesn't count as the player aiming. */
  setAssistedAim(ndcX: number, ndcY: number): void {
    this.hasAssistedAim = true;
    this.mouseNDC.set(ndcX, ndcY);
    this.mouseScreen.x = (ndcX + 1) * 0.5 * window.innerWidth;
    this.mouseScreen.y = (1 - ndcY) * 0.5 * window.innerHeight;
  }

  slewAimScreenPosition(dx: number, dy: number): void {
    this.setAimScreenPosition(this.mouseScreen.x + dx, this.mouseScreen.y + dy);
  }

  /** Polls the first connected standard Gamepad (zero cost when none connected). */
  pollGamepad(dt: number): void {
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') return;
    const pads = navigator.getGamepads();
    let pad: Gamepad | null = null;
    for (let i = 0; i < pads.length; i++) {
      const p = pads[i];
      if (p && p.connected) {
        pad = p;
        break;
      }
    }
    if (!pad) {
      this.clearGamepadInputs();
      return;
    }

    const dead = (v: number, dz = 0.14) =>
      Math.abs(v) <= dz ? 0 : Math.sign(v) * ((Math.abs(v) - dz) / (1 - dz));
    const btn = (idx: number) => Boolean(pad!.buttons[idx]?.pressed);
    const axis = (idx: number) => pad!.axes[idx] ?? 0;

    const lx = dead(axis(0), 0.14);
    const ly = dead(axis(1), 0.18);
    const rx = dead(axis(2), 0.16);
    const ry = dead(axis(3), 0.16);

    this.gpSteerAxis = Math.sign(lx) * Math.pow(Math.abs(lx), 1.15);
    const rt = pad.buttons[7]?.value ?? 0;
    const lt = pad.buttons[6]?.value ?? 0;
    this.gpThrottle = rt > 0.2 || ly < -0.35;
    this.gpBrake = lt > 0.2 || ly > 0.38;
    this.gpAirFrontflip = ly < -0.45;
    this.gpAirBackflip = ly > 0.45;

    const jumpNow = btn(0); // A / Cross
    if (jumpNow && !this.gpPrevJump) this.jumpPressBuffer = 0.12;
    if (!jumpNow && this.gpPrevJump) this.jumpReleaseBuffer = 0.12;
    this.gpJumpHeld = jumpNow;
    this.gpPrevJump = jumpNow;

    const fireNow = btn(5); // RB / R1
    this.gpFireJustPressed = fireNow && !this.gpPrevFire;
    this.gpFireHeld = fireNow;
    this.gpPrevFire = fireNow;

    const reloadNow = btn(2); // X / Square
    this.gpReloadJustPressed = reloadNow && !this.gpPrevReload;
    this.gpPrevReload = reloadNow;

    const pauseNow = btn(9); // Start / Options
    this.gpPauseJustPressed = pauseNow && !this.gpPrevPause;
    this.gpPrevPause = pauseNow;

    const camNow = btn(8); // Back / View / Share
    this.gpCameraJustPressed = camNow && !this.gpPrevCamera;
    this.gpPrevCamera = camNow;

    this.gpWhipHeld = btn(4); // LB / L1
    this.gpNacHeld = btn(3); // Y / Triangle
    this.gpSuperHeld = btn(1); // B / Circle

    if (Math.hypot(rx, ry) > 0.01 && this.isPlaying) {
      const speed = Math.min(window.innerWidth, window.innerHeight) * 1.15;
      this.slewAimScreenPosition(rx * speed * dt, ry * speed * dt);
    }
  }

  private clearGamepadInputs(): void {
    this.gpSteerAxis = 0;
    this.gpThrottle = false;
    this.gpBrake = false;
    this.gpAirFrontflip = false;
    this.gpAirBackflip = false;
    this.gpJumpHeld = false;
    this.gpFireHeld = false;
    this.gpFireJustPressed = false;
    this.gpReloadJustPressed = false;
    this.gpPauseJustPressed = false;
    this.gpCameraJustPressed = false;
    this.gpWhipHeld = false;
    this.gpNacHeld = false;
    this.gpSuperHeld = false;
    this.gpPrevJump = false;
    this.gpPrevFire = false;
    this.gpPrevReload = false;
    this.gpPrevPause = false;
    this.gpPrevCamera = false;
  }

  triggerTouchReload(): void {
    this.recordTouchTimestamp();
    this.touchReloadJustPressed = true;
  }

  triggerTouchPause(): void {
    this.recordTouchTimestamp();
    this.touchPauseJustPressed = true;
  }

  clearTouchInputs(): void {
    this.touchSteerAxis = 0;
    this.touchThrottle = false;
    this.touchBrake = false;
    this.touchAirFrontflip = false;
    this.touchAirBackflip = false;
    this.touchJumpHeld = false;
    this.touchJumpJustPressed = false;
    this.touchJumpJustReleased = false;
    this.touchFireHeld = false;
    this.touchFireJustPressed = false;
    this.touchReloadJustPressed = false;
    this.touchPauseJustPressed = false;
    this.touchWhipHeld = false;
    this.touchNacHeld = false;
    this.touchSuperHeld = false;
  }

  private isTypingInInput(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    return target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT';
  }

  private isUiElement(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    return Boolean(
      target.closest(
        'button, input, textarea, select, .overlay-card, .hud-action-btn, .touch-controls, .weapon-panel'
      )
    );
  }

  isDown(code: string): boolean {
    return this.keysDown.has(code);
  }

  wasPressed(code: string): boolean {
    return this.keysJustPressed.has(code);
  }

  wasReleased(code: string): boolean {
    return this.keysJustReleased.has(code);
  }

  get throttle(): boolean {
    return (
      this.forceThrottle ||
      this.touchThrottle ||
      (this.autoThrottle && !this.brake) ||
      this.gpThrottle ||
      this.isDown('KeyW') ||
      this.isDown('ArrowUp')
    );
  }

  get brake(): boolean {
    return this.touchBrake || this.gpBrake || this.isDown('KeyS') || this.isDown('ArrowDown');
  }

  /** Intentional airborne pitch forward (keyboard W/Up, gamepad stick, or deliberate forward push on touch stick). */
  get airFrontflip(): boolean {
    return (
      this.touchAirFrontflip ||
      this.gpAirFrontflip ||
      this.isDown('KeyW') ||
      this.isDown('ArrowUp')
    );
  }

  /** Intentional airborne pitch backward (keyboard S/Down, gamepad stick, or deliberate pull back on touch stick). */
  get airBackflip(): boolean {
    return this.touchAirBackflip || this.gpAirBackflip || this.isDown('KeyS') || this.isDown('ArrowDown');
  }

  get steerLeft(): boolean {
    return (
      this.isDown('KeyA') ||
      this.isDown('ArrowLeft') ||
      this.touchSteerAxis < -0.15 ||
      this.gpSteerAxis < -0.15
    );
  }

  get steerRight(): boolean {
    return (
      this.isDown('KeyD') ||
      this.isDown('ArrowRight') ||
      this.touchSteerAxis > 0.15 ||
      this.gpSteerAxis > 0.15
    );
  }

  /** Continuous steering axis in [-1..1]: digital -1/0/+1 for keyboard, smooth analog [-1..1] for touch/gamepad. */
  get steerAxis(): number {
    const kb =
      (this.isDown('KeyD') || this.isDown('ArrowRight') ? 1 : 0) -
      (this.isDown('KeyA') || this.isDown('ArrowLeft') ? 1 : 0);
    const axis = kb !== 0 ? kb : Math.abs(this.touchSteerAxis) > 0.01 ? this.touchSteerAxis : this.gpSteerAxis;
    if (Math.abs(axis) > 0.22) {
      this.lastWhipDir = axis > 0 ? 1 : -1;
    }
    return THREE.MathUtils.clamp(axis, -1, 1);
  }

  get shift(): boolean {
    return this.touchWhipHeld || this.gpWhipHeld || this.isDown('ShiftLeft') || this.isDown('ShiftRight');
  }

  /**
   * Signed tailwhip direction in [-1..1], or 0 when not whipping.
   * Desktop requires Shift + A/D; mobile WHIP / gamepad LB whips in stick direction or last carve direction!
   */
  get whipDir(): number {
    if (this.touchWhipHeld || this.gpWhipHeld) {
      const axis = this.steerAxis;
      if (Math.abs(axis) > 0.18) {
        return Math.sign(axis) * Math.max(0.8, Math.abs(axis));
      }
      return this.lastWhipDir;
    }
    if (this.isDown('ShiftLeft') || this.isDown('ShiftRight')) {
      return (
        (this.isDown('KeyD') || this.isDown('ArrowRight') ? 1 : 0) -
        (this.isDown('KeyA') || this.isDown('ArrowLeft') ? 1 : 0)
      );
    }
    return 0;
  }

  get nacHeld(): boolean {
    return this.touchNacHeld || this.gpNacHeld || this.isDown('KeyQ');
  }

  get supermanHeld(): boolean {
    return this.touchSuperHeld || this.gpSuperHeld || this.isDown('KeyE');
  }

  get jumpHeld(): boolean {
    return this.touchJumpHeld || this.gpJumpHeld || this.isDown('Space');
  }

  get jumpJustPressed(): boolean {
    return this.jumpPressBuffer > 0 || this.touchJumpJustPressed || this.wasPressed('Space');
  }

  get jumpJustReleased(): boolean {
    return this.jumpReleaseBuffer > 0 || this.touchJumpJustReleased || this.wasReleased('Space');
  }

  get firingHeld(): boolean {
    return this.touchFireHeld || this.gpFireHeld || this.mouseDown || this.isDown('KeyF');
  }

  get firingJustPressed(): boolean {
    return this.touchFireJustPressed || this.gpFireJustPressed || this.mouseJustPressed || this.wasPressed('KeyF');
  }

  get reloadJustPressed(): boolean {
    return (
      this.touchReloadJustPressed ||
      this.gpReloadJustPressed ||
      this.mouseReloadJustPressed ||
      this.wasPressed('KeyR')
    );
  }

  get cameraToggleJustPressed(): boolean {
    return this.gpCameraJustPressed || this.wasPressed('KeyV') || this.wasPressed('KeyC');
  }

  get quickRestartJustPressed(): boolean {
    return this.wasPressed('Backspace');
  }

  get debugSnapshotJustPressed(): boolean {
    return this.wasPressed('F9') || this.wasPressed('Backquote');
  }

  get pauseJustPressed(): boolean {
    return (
      this.touchPauseJustPressed ||
      this.gpPauseJustPressed ||
      this.wasPressed('Escape') ||
      this.wasPressed('KeyP')
    );
  }

  get mouseAimInitialized(): boolean {
    return this.hasMovedMouse;
  }

  /**
   * Returns normalized mouse-wheel steps accumulated since last frame
   * (+1 ≈ one wheel notch scrolling down / zoom out, -1 ≈ one notch scrolling up / zoom in).
   */
  consumeWheelDelta(): number {
    const d = this.wheelDeltaAccum;
    this.wheelDeltaAccum = 0;
    return d;
  }

  resetCenterAim(): void {
    this.hasAssistedAim = false;
    this.mouseScreen.x = window.innerWidth * 0.5;
    this.mouseScreen.y = window.innerHeight * 0.46;
    this.mouseNDC.set(0, 0.08);
  }

  endFrame(): void {
    this.keysJustPressed.clear();
    this.keysJustReleased.clear();
    this.mouseJustPressed = false;
    this.mouseReloadJustPressed = false;
    this.wheelDeltaAccum = 0;
    this.touchJumpJustPressed = false;
    this.touchJumpJustReleased = false;
    this.touchFireJustPressed = false;
    this.touchReloadJustPressed = false;
    this.touchPauseJustPressed = false;
    this.gpFireJustPressed = false;
    this.gpReloadJustPressed = false;
    this.gpPauseJustPressed = false;
    this.gpCameraJustPressed = false;
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('keyup', this.onKeyUpBound);
    window.removeEventListener('mousemove', this.onMouseMoveBound);
    window.removeEventListener('mousedown', this.onMouseDownBound);
    window.removeEventListener('mouseup', this.onMouseUpBound);
    window.removeEventListener('contextmenu', this.onContextMenuBound);
    window.removeEventListener('wheel', this.onWheelBound);
    window.removeEventListener('touchstart', this.onTouchDetectBound);
    window.removeEventListener('blur', this.onBlurBound);
  }
}
