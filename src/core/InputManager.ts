import * as THREE from 'three';

export class InputManager {
  private readonly keysDown = new Set<string>();
  private readonly keysJustPressed = new Set<string>();
  private readonly keysJustReleased = new Set<string>();

  readonly mouseNDC = new THREE.Vector2(0, 0.08);
  readonly mouseScreen = { x: window.innerWidth * 0.5, y: window.innerHeight * 0.46 };

  /** Dev-only: forces throttle on (used by ?shot= capture mode). */
  forceThrottle = false;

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

  private lastWhipDir = 1;
  private lastTouchTimeMs = -9999;

  private mouseDown = false;
  private mouseJustPressed = false;
  private hasMovedMouse = false;
  private lastManualAimMs = -Infinity;
  private wheelDeltaAccum = 0;

  private readonly onKeyDownBound: (e: KeyboardEvent) => void;
  private readonly onKeyUpBound: (e: KeyboardEvent) => void;
  private readonly onMouseMoveBound: (e: MouseEvent) => void;
  private readonly onMouseDownBound: (e: MouseEvent) => void;
  private readonly onMouseUpBound: (e: MouseEvent) => void;
  private readonly onWheelBound: (e: WheelEvent) => void;
  private readonly onTouchDetectBound: () => void;
  private readonly onBlurBound: () => void;

  constructor() {
    const params = new URLSearchParams(window.location.search);
    const touchParam = params.get('touch')?.toLowerCase();
    const forceTouchOn = touchParam === '1' || touchParam === 'true' || touchParam === 'on';
    const forceTouchOff = touchParam === '0' || touchParam === 'false' || touchParam === 'off';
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
      }
      this.keysDown.add(code);
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(code)) {
        e.preventDefault();
      }
    };

    this.onKeyUpBound = (e) => {
      const code = e.code || (e.key.length === 1 ? `Key${e.key.toUpperCase()}` : e.key);
      if (this.keysDown.has(code)) {
        this.keysJustReleased.add(code);
      }
      this.keysDown.delete(code);
    };

    this.onMouseMoveBound = (e) => {
      // Ignore synthetic mouse events emitted by mobile browsers right after touch gestures
      if (performance.now() - this.lastTouchTimeMs < 500) return;
      if (this.isTouchActive && this.isUiElement(e.target)) return;
      this.setAimScreenPosition(e.clientX, e.clientY);
    };

    this.onMouseDownBound = (e) => {
      if (performance.now() - this.lastTouchTimeMs < 500) return;
      if (e.button === 0 && !this.isUiElement(e.target)) {
        this.mouseDown = true;
        this.mouseJustPressed = true;
        this.setAimScreenPosition(e.clientX, e.clientY);
      }
    };

    this.onMouseUpBound = (e) => {
      if (e.button === 0) {
        this.mouseDown = false;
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
      if (!this.isTouchActive) {
        this.setTouchMode(true);
      }
    };

    this.onBlurBound = () => {
      this.keysDown.clear();
      this.mouseDown = false;
      this.wheelDeltaAccum = 0;
      this.clearTouchInputs();
    };

    window.addEventListener('keydown', this.onKeyDownBound, { passive: false });
    window.addEventListener('keyup', this.onKeyUpBound);
    window.addEventListener('mousemove', this.onMouseMoveBound);
    window.addEventListener('mousedown', this.onMouseDownBound);
    window.addEventListener('mouseup', this.onMouseUpBound);
    window.addEventListener('wheel', this.onWheelBound, { passive: false });
    window.addEventListener('touchstart', this.onTouchDetectBound, { passive: true });
    window.addEventListener('blur', this.onBlurBound);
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
    if (!this.isTouchActive) {
      this.setTouchMode(true);
    }
  }

  recordTouchTimestamp(): void {
    this.lastTouchTimeMs = performance.now();
  }

  setAimScreenPosition(clientX: number, clientY: number): void {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    const x = THREE.MathUtils.clamp(clientX, 8, w - 8);
    const y = THREE.MathUtils.clamp(clientY, 8, h - 8);
    this.hasMovedMouse = true;
    this.lastManualAimMs = performance.now();
    this.mouseScreen.x = x;
    this.mouseScreen.y = y;
    this.mouseNDC.x = (x / w) * 2 - 1;
    this.mouseNDC.y = -(y / h) * 2 + 1;
  }

  /** Seconds since the player last aimed by hand (mouse, tap or drag). */
  get sinceManualAim(): number {
    return (performance.now() - this.lastManualAimMs) / 1000;
  }

  /** Auto-aim moving the sight, which doesn't count as the player aiming. */
  setAssistedAim(ndcX: number, ndcY: number): void {
    this.mouseNDC.set(ndcX, ndcY);
    this.mouseScreen.x = (ndcX + 1) * 0.5 * window.innerWidth;
    this.mouseScreen.y = (1 - ndcY) * 0.5 * window.innerHeight;
  }

  slewAimScreenPosition(dx: number, dy: number): void {
    this.setAimScreenPosition(this.mouseScreen.x + dx, this.mouseScreen.y + dy);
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
        'button, input, select, .overlay-card, .hud-action-btn, .touch-controls, .weapon-panel'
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
      this.isDown('KeyW') ||
      this.isDown('ArrowUp')
    );
  }

  get brake(): boolean {
    return this.touchBrake || this.isDown('KeyS') || this.isDown('ArrowDown');
  }

  /** Intentional airborne pitch forward (keyboard W/Up or deliberate forward push on touch joystick). */
  get airFrontflip(): boolean {
    return (
      this.forceThrottle ||
      this.touchAirFrontflip ||
      this.isDown('KeyW') ||
      this.isDown('ArrowUp')
    );
  }

  /** Intentional airborne pitch backward (keyboard S/Down or deliberate pull back on touch joystick). */
  get airBackflip(): boolean {
    return this.touchAirBackflip || this.isDown('KeyS') || this.isDown('ArrowDown');
  }

  get steerLeft(): boolean {
    return this.isDown('KeyA') || this.isDown('ArrowLeft') || this.touchSteerAxis < -0.15;
  }

  get steerRight(): boolean {
    return this.isDown('KeyD') || this.isDown('ArrowRight') || this.touchSteerAxis > 0.15;
  }

  /** Continuous steering axis in [-1..1]: digital -1/0/+1 for keyboard, smooth analog [-1..1] for touch stick. */
  get steerAxis(): number {
    const kb =
      (this.isDown('KeyD') || this.isDown('ArrowRight') ? 1 : 0) -
      (this.isDown('KeyA') || this.isDown('ArrowLeft') ? 1 : 0);
    const axis = kb !== 0 ? kb : this.touchSteerAxis;
    if (Math.abs(axis) > 0.22) {
      this.lastWhipDir = axis > 0 ? 1 : -1;
    }
    return THREE.MathUtils.clamp(axis, -1, 1);
  }

  get shift(): boolean {
    return this.touchWhipHeld || this.isDown('ShiftLeft') || this.isDown('ShiftRight');
  }

  /**
   * Signed tailwhip direction in [-1..1], or 0 when not whipping.
   * Desktop requires Shift + A/D; mobile WHIP button whips in stick direction or last carve direction!
   */
  get whipDir(): number {
    if (this.touchWhipHeld) {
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
    return this.touchNacHeld || this.isDown('KeyQ');
  }

  get supermanHeld(): boolean {
    return this.touchSuperHeld || this.isDown('KeyE');
  }

  get jumpHeld(): boolean {
    return this.touchJumpHeld || this.isDown('Space');
  }

  get jumpJustPressed(): boolean {
    return this.touchJumpJustPressed || this.wasPressed('Space');
  }

  get jumpJustReleased(): boolean {
    return this.touchJumpJustReleased || this.wasReleased('Space');
  }

  get firingHeld(): boolean {
    return this.touchFireHeld || this.mouseDown || this.isDown('KeyF');
  }

  get firingJustPressed(): boolean {
    return this.touchFireJustPressed || this.mouseJustPressed || this.wasPressed('KeyF');
  }

  get reloadJustPressed(): boolean {
    return this.touchReloadJustPressed || this.wasPressed('KeyR');
  }

  get pauseJustPressed(): boolean {
    return (
      this.touchPauseJustPressed ||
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
    this.mouseScreen.x = window.innerWidth * 0.5;
    this.mouseScreen.y = window.innerHeight * 0.46;
    this.mouseNDC.set(0, 0.08);
  }

  endFrame(): void {
    this.keysJustPressed.clear();
    this.keysJustReleased.clear();
    this.mouseJustPressed = false;
    this.wheelDeltaAccum = 0;
    this.touchJumpJustPressed = false;
    this.touchJumpJustReleased = false;
    this.touchFireJustPressed = false;
    this.touchReloadJustPressed = false;
    this.touchPauseJustPressed = false;
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('keyup', this.onKeyUpBound);
    window.removeEventListener('mousemove', this.onMouseMoveBound);
    window.removeEventListener('mousedown', this.onMouseDownBound);
    window.removeEventListener('mouseup', this.onMouseUpBound);
    window.removeEventListener('wheel', this.onWheelBound);
    window.removeEventListener('touchstart', this.onTouchDetectBound);
    window.removeEventListener('blur', this.onBlurBound);
  }
}
