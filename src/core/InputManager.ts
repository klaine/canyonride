import * as THREE from 'three';
import {
  cloneControlProfile,
  CONTROL_ACTIONS,
  loadControlProfile,
  MAX_PLAYERS,
  saveControlProfile,
  type ControlAction,
  type ControlProfile,
  type PadInputBinding,
  type PlayerControlConfig,
  type PlayerCount,
  type PlayerIndex,
} from './ControlBindings';

export interface PlayerInput {
  readonly mouseNDC: THREE.Vector2;
  readonly mouseScreen: { x: number; y: number };
  readonly forceThrottle: boolean;
  readonly isTouchActive: boolean;
  readonly throttle: boolean;
  readonly brake: boolean;
  readonly airFrontflip: boolean;
  readonly airBackflip: boolean;
  readonly steerLeft: boolean;
  readonly steerRight: boolean;
  readonly steerAxis: number;
  readonly shift: boolean;
  readonly whipDir: number;
  readonly nacHeld: boolean;
  readonly supermanHeld: boolean;
  readonly jumpHeld: boolean;
  readonly jumpJustPressed: boolean;
  readonly jumpJustReleased: boolean;
  readonly firingHeld: boolean;
  readonly firingJustPressed: boolean;
  readonly reloadJustPressed: boolean;
  readonly sinceManualAim: number;
  tickPhysicsBuffers(dt: number): void;
  consumeJumpPress(): boolean;
  consumeJumpRelease(): boolean;
  setAssistedAim(ndcX: number, ndcY: number): void;
  resetCenterAim(): void;
}

export interface ViewportRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ConnectedGamepadInfo {
  index: number;
  id: string;
  activeNow: boolean;
}

interface RawPadSnapshot {
  index: number;
  id: string;
  buttonsDown: boolean[];
  buttonsPrev: boolean[];
  buttonValues: number[];
  axes: number[];
  axesPrev: number[];
  activeNow: boolean;
}

interface GamepadState {
  connected: boolean;
  padIndex: number;
  steerAxis: number;
  throttle: boolean;
  brake: boolean;
  airFrontflip: boolean;
  airBackflip: boolean;
  jumpHeld: boolean;
  jumpJustPressed: boolean;
  jumpJustReleased: boolean;
  fireHeld: boolean;
  fireJustPressed: boolean;
  reloadJustPressed: boolean;
  pauseJustPressed: boolean;
  cameraJustPressed: boolean;
  whipHeld: boolean;
  nacHeld: boolean;
  superHeld: boolean;
  aimSlewX: number;
  aimSlewY: number;
  prevActionDown: Record<ControlAction, boolean>;
  prevPause: boolean;
}

function createEmptyActionMap(): Record<ControlAction, boolean> {
  return {
    throttle: false,
    brake: false,
    steerLeft: false,
    steerRight: false,
    jump: false,
    fire: false,
    reload: false,
    whip: false,
    nac: false,
    superman: false,
    camera: false,
  };
}

function createGamepadState(): GamepadState {
  return {
    connected: false,
    padIndex: -1,
    steerAxis: 0,
    throttle: false,
    brake: false,
    airFrontflip: false,
    airBackflip: false,
    jumpHeld: false,
    jumpJustPressed: false,
    jumpJustReleased: false,
    fireHeld: false,
    fireJustPressed: false,
    reloadJustPressed: false,
    pauseJustPressed: false,
    cameraJustPressed: false,
    whipHeld: false,
    nacHeld: false,
    superHeld: false,
    aimSlewX: 0,
    aimSlewY: 0,
    prevActionDown: createEmptyActionMap(),
    prevPause: false,
  };
}

function resetGamepadState(g: GamepadState): void {
  g.connected = false;
  g.padIndex = -1;
  g.steerAxis = 0;
  g.throttle = false;
  g.brake = false;
  g.airFrontflip = false;
  g.airBackflip = false;
  g.jumpHeld = false;
  g.jumpJustPressed = false;
  g.jumpJustReleased = false;
  g.fireHeld = false;
  g.fireJustPressed = false;
  g.reloadJustPressed = false;
  g.pauseJustPressed = false;
  g.cameraJustPressed = false;
  g.whipHeld = false;
  g.nacHeld = false;
  g.superHeld = false;
  g.aimSlewX = 0;
  g.aimSlewY = 0;
  g.prevActionDown = createEmptyActionMap();
  g.prevPause = false;
}

function deadzone(v: number, dz = 0.14): number {
  return Math.abs(v) <= dz ? 0 : Math.sign(v) * ((Math.abs(v) - dz) / (1 - dz));
}

function evalPadBindingValue(snap: RawPadSnapshot, b: PadInputBinding): number {
  if (b.kind === 'button') {
    const val = snap.buttonValues[b.index] ?? 0;
    const pressed = snap.buttonsDown[b.index] ?? false;
    return pressed ? Math.max(val, 1) : val > 0.2 ? val : 0;
  }
  const ax = snap.axes[b.index] ?? 0;
  const directed = ax * b.dir;
  if (directed <= 0.16) return 0;
  return THREE.MathUtils.clamp((directed - 0.16) / 0.84, 0, 1);
}

function evalPadActionAnalog(snap: RawPadSnapshot, bindings: readonly PadInputBinding[]): number {
  let maxVal = 0;
  for (let i = 0; i < bindings.length; i++) {
    const v = evalPadBindingValue(snap, bindings[i]);
    if (v > maxVal) maxVal = v;
  }
  return maxVal;
}

function evalPadActionBool(snap: RawPadSnapshot, bindings: readonly PadInputBinding[], threshold = 0.32): boolean {
  for (let i = 0; i < bindings.length; i++) {
    const b = bindings[i];
    if (b.kind === 'button') {
      if ((snap.buttonsDown[b.index] ?? false) || (snap.buttonValues[b.index] ?? 0) > 0.22) return true;
    } else if (evalPadBindingValue(snap, b) >= threshold) {
      return true;
    }
  }
  return false;
}

export class InputManager implements PlayerInput {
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
  /** When true (e.g. while Controls Modal is open or listening for a binding), suppresses normal game inputs/hotkeys. */
  isCapturingBinding = false;

  /** True when playing on a phone/tablet coarse pointer, ?touch=1, or after any touch event. */
  isTouchActive = false;

  // Continuous & discrete virtual touch control states (updated by TouchControls)
  touchSteerAxis = 0;
  touchPitchAxis = 0;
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

  // Polled gamepad state mapped to P1..P4 (slots 0..3) according to ControlProfile assignments
  readonly gamepads: [GamepadState, GamepadState, GamepadState, GamepadState] = [
    createGamepadState(),
    createGamepadState(),
    createGamepadState(),
    createGamepadState(),
  ];
  private readonly rawPads = new Map<number, RawPadSnapshot>();
  /** Active local player count (1..4). When > 1, routes split-screen inputs strictly by player config. */
  activePlayerCount: PlayerCount = 1;
  /** Convenience flag reflecting activePlayerCount > 1. */
  get splitScreenMode(): boolean {
    return this.activePlayerCount > 1;
  }
  set splitScreenMode(enabled: boolean) {
    if (!enabled) this.activePlayerCount = 1;
    else if (this.activePlayerCount < 2) this.activePlayerCount = 2;
  }

  private profile: ControlProfile;
  private onControlsChangedListeners: Array<(profile: ControlProfile) => void> = [];

  private lastWhipDir = 1;
  private lastTouchTimeMs = -9999;
  private readonly touchLock: 'on' | 'off' | null;
  private onTouchActivatedCb?: () => void;

  private hasMovedMouse = false;
  private hasAssistedAim = false;
  private lastMouseClientX = NaN;
  private lastMouseClientY = NaN;
  private lastManualAimMs = -Infinity;
  private wheelDeltaAccum = 0;

  // Sub-frame / landing-tolerant jump buffers (survives 0-substep frames on 144Hz+ displays)
  private jumpPressBuffer = 0;
  private jumpReleaseBuffer = 0;
  private readonly playerViews: PlayerInputView[] = [];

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
    this.profile = loadControlProfile();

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
      if (this.isCapturingBinding || this.isTypingInInput(e.target)) return;
      const code = e.code || (e.key.length === 1 ? `Key${e.key.toUpperCase()}` : e.key);
      if (!this.keysDown.has(code)) {
        this.keysJustPressed.add(code);
        if (this.isCodeBoundTo(this.profile.players[0], 'jump', code)) this.jumpPressBuffer = 0.12;
        for (const pv of this.playerViews) pv?.onCodeDown(code);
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
      if (
        this.isPlaying &&
        (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(code) ||
          (this.splitScreenMode &&
            (['Slash', 'Enter', 'NumpadEnter', 'Quote', 'Numpad0'].includes(code) ||
              this.isCodeBoundAnyPlayer(code))))
      ) {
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
        if (this.isCodeBoundTo(this.profile.players[0], 'jump', code)) this.jumpReleaseBuffer = 0.12;
        for (const pv of this.playerViews) pv?.onCodeUp(code);
      }
      this.keysDown.delete(code);
    };

    this.onMouseMoveBound = (e) => {
      if (this.isCapturingBinding) return;
      // Ignore synthetic mouse events emitted by mobile browsers right after touch gestures
      if (performance.now() - this.lastTouchTimeMs < 500) return;
      if (this.keysDown.has('Mouse0') && (e.buttons & 1) === 0) {
        this.keysDown.delete('Mouse0');
      }
      if (this.isTouchActive && this.isUiElement(e.target)) return;
      this.lastMouseClientX = e.clientX;
      this.lastMouseClientY = e.clientY;
      if (this.profile.players[0].mouseAim || !this.splitScreenMode) {
        this.setAimScreenPosition(e.clientX, e.clientY);
      }
      if (this.splitScreenMode) {
        for (let i = 0; i < this.activePlayerCount; i++) {
          if (this.profile.players[i].mouseAim && this.playerViews[i]) {
            this.playerViews[i].onMouseMove(e.clientX, e.clientY);
          }
        }
      }
    };

    this.onMouseDownBound = (e) => {
      if (this.isCapturingBinding) return;
      if (performance.now() - this.lastTouchTimeMs < 500) return;
      if (this.isUiElement(e.target)) return;
      const mouseCode = `Mouse${e.button}`;
      if (!this.keysDown.has(mouseCode)) {
        this.keysJustPressed.add(mouseCode);
        if (this.isCodeBoundTo(this.profile.players[0], 'jump', mouseCode)) this.jumpPressBuffer = 0.12;
        for (const pv of this.playerViews) pv?.onCodeDown(mouseCode);
      }
      this.keysDown.add(mouseCode);

      if (e.button === 0) {
        // Don't snap an Auto-Aim-locked reticle back to a stationary hidden OS cursor on click!
        const cursorMoved =
          !Number.isFinite(this.lastMouseClientX) ||
          Math.hypot(e.clientX - this.lastMouseClientX, e.clientY - this.lastMouseClientY) > 4;
        if (!this.hasAssistedAim || cursorMoved) {
          this.lastMouseClientX = e.clientX;
          this.lastMouseClientY = e.clientY;
          if (this.profile.players[0].mouseAim || !this.splitScreenMode) {
            this.setAimScreenPosition(e.clientX, e.clientY);
          }
          if (this.splitScreenMode) {
            for (let i = 0; i < this.activePlayerCount; i++) {
              if (this.profile.players[i].mouseAim && this.playerViews[i]) {
                this.playerViews[i].onMouseMove(e.clientX, e.clientY);
              }
            }
          }
        }
      }
    };

    this.onMouseUpBound = (e) => {
      const mouseCode = `Mouse${e.button}`;
      if (this.keysDown.has(mouseCode)) {
        this.keysJustReleased.add(mouseCode);
        if (this.isCodeBoundTo(this.profile.players[0], 'jump', mouseCode)) this.jumpReleaseBuffer = 0.12;
        for (const pv of this.playerViews) pv?.onCodeUp(mouseCode);
      }
      this.keysDown.delete(mouseCode);
    };

    this.onContextMenuBound = (e) => {
      if ((this.isPlaying || this.isCapturingBinding) && !this.isTypingInInput(e.target)) {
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
      this.wheelDeltaAccum = 0;
      this.jumpPressBuffer = 0;
      this.jumpReleaseBuffer = 0;
      for (const pv of this.playerViews) pv?.clearBuffers();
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

  getControlProfile(): ControlProfile {
    return cloneControlProfile(this.profile);
  }

  getPlayerConfig(idx: PlayerIndex): PlayerControlConfig {
    return this.profile.players[idx];
  }

  setControlProfile(next: ControlProfile, persist = true): void {
    this.profile = cloneControlProfile(next);
    if (persist) saveControlProfile(this.profile);
    for (const cb of this.onControlsChangedListeners) cb(this.getControlProfile());
  }

  onControlsChanged(cb: (profile: ControlProfile) => void): void {
    this.onControlsChangedListeners.push(cb);
  }

  private isCodeBoundTo(cfg: PlayerControlConfig, action: ControlAction, code: string): boolean {
    return cfg.keys[action].includes(code);
  }

  private isCodeBoundAnyPlayer(code: string): boolean {
    for (let i = 0; i < this.activePlayerCount; i++) {
      const p = this.profile.players[i];
      for (const { id } of CONTROL_ACTIONS) {
        if (p.keys[id].includes(code)) return true;
      }
    }
    return false;
  }

  isActionKeyDown(cfg: PlayerControlConfig, action: ControlAction): boolean {
    const codes = cfg.keys[action];
    for (let i = 0; i < codes.length; i++) {
      if (this.keysDown.has(codes[i])) return true;
    }
    return false;
  }

  wasActionKeyPressed(cfg: PlayerControlConfig, action: ControlAction): boolean {
    const codes = cfg.keys[action];
    for (let i = 0; i < codes.length; i++) {
      if (this.keysJustPressed.has(codes[i])) return true;
    }
    return false;
  }

  wasActionKeyReleased(cfg: PlayerControlConfig, action: ControlAction): boolean {
    const codes = cfg.keys[action];
    for (let i = 0; i < codes.length; i++) {
      if (this.keysJustReleased.has(codes[i])) return true;
    }
    return false;
  }

  /** Returns live list of all currently connected controllers with activity state. */
  getConnectedGamepads(): ConnectedGamepadInfo[] {
    const list: ConnectedGamepadInfo[] = [];
    for (const snap of this.rawPads.values()) {
      list.push({ index: snap.index, id: snap.id, activeNow: snap.activeNow });
    }
    list.sort((a, b) => a.index - b.index);
    return list;
  }

  /** Returns the currently resolved physical gamepad index (-1 if none) for [P1, P2, P3, P4]. */
  getResolvedPadIndices(): [number, number, number, number] {
    return [
      this.gamepads[0].padIndex,
      this.gamepads[1].padIndex,
      this.gamepads[2].padIndex,
      this.gamepads[3].padIndex,
    ];
  }

  /**
   * Checks if any physical controller just pressed a button or pushed a stick beyond 0.65.
   * Used by the Controls Modal for "Press any button on controller to assign" and gamepad remapping!
   */
  detectFreshPadInput(filterPadIndex?: number): { padIndex: number; binding: PadInputBinding } | null {
    for (const snap of this.rawPads.values()) {
      if (filterPadIndex !== undefined && filterPadIndex >= 0 && snap.index !== filterPadIndex) continue;
      for (let bi = 0; bi < snap.buttonsDown.length; bi++) {
        if (snap.buttonsDown[bi] && !snap.buttonsPrev[bi]) {
          return { padIndex: snap.index, binding: { kind: 'button', index: bi } };
        }
      }
      for (let ai = 0; ai < Math.min(4, snap.axes.length); ai++) {
        const cur = snap.axes[ai] ?? 0;
        const prev = snap.axesPrev[ai] ?? 0;
        if (cur > 0.65 && prev <= 0.65) {
          return { padIndex: snap.index, binding: { kind: 'axis', index: ai, dir: 1 } };
        }
        if (cur < -0.65 && prev >= -0.65) {
          return { padIndex: snap.index, binding: { kind: 'axis', index: ai, dir: -1 } };
        }
      }
    }
    return null;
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
    if (
      this.jumpPressBuffer > 0 ||
      this.touchJumpJustPressed ||
      this.wasActionKeyPressed(this.profile.players[0], 'jump')
    ) {
      this.jumpPressBuffer = 0;
      return true;
    }
    return false;
  }

  consumeJumpRelease(): boolean {
    if (
      this.jumpReleaseBuffer > 0 ||
      this.touchJumpJustReleased ||
      this.wasActionKeyReleased(this.profile.players[0], 'jump')
    ) {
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

  /** Polls all connected HTML5 Gamepads and routes them to P1/P2 using ControlProfile assignments & custom bindings. */
  pollGamepad(dt: number): void {
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') return;
    const pads = navigator.getGamepads();
    const seenIndices = new Set<number>();

    for (let i = 0; i < pads.length; i++) {
      const p = pads[i];
      if (!p || !p.connected) continue;
      seenIndices.add(p.index);
      let snap = this.rawPads.get(p.index);
      if (!snap) {
        snap = {
          index: p.index,
          id: p.id || `Controller ${p.index + 1}`,
          buttonsDown: [],
          buttonsPrev: [],
          buttonValues: [],
          axes: [],
          axesPrev: [],
          activeNow: false,
        };
        this.rawPads.set(p.index, snap);
      }
      snap.id = p.id || `Controller ${p.index + 1}`;

      let activeNow = false;
      const bLen = p.buttons.length;
      if (snap.buttonsDown.length !== bLen) {
        snap.buttonsDown = new Array<boolean>(bLen).fill(false);
        snap.buttonsPrev = new Array<boolean>(bLen).fill(false);
        snap.buttonValues = new Array<number>(bLen).fill(0);
      }
      for (let bi = 0; bi < bLen; bi++) {
        snap.buttonsPrev[bi] = snap.buttonsDown[bi];
        const b = p.buttons[bi];
        const val = b?.value ?? 0;
        const down = Boolean(b?.pressed) || val > 0.28;
        snap.buttonsDown[bi] = down;
        snap.buttonValues[bi] = val;
        if (down) activeNow = true;
      }

      const aLen = p.axes.length;
      if (snap.axes.length !== aLen) {
        snap.axes = new Array<number>(aLen).fill(0);
        snap.axesPrev = new Array<number>(aLen).fill(0);
      }
      for (let ai = 0; ai < aLen; ai++) {
        snap.axesPrev[ai] = snap.axes[ai];
        const v = p.axes[ai] ?? 0;
        snap.axes[ai] = v;
        if (Math.abs(v) > 0.35) activeNow = true;
      }
      snap.activeNow = activeNow;
    }

    for (const idx of Array.from(this.rawPads.keys())) {
      if (!seenIndices.has(idx)) this.rawPads.delete(idx);
    }

    // Resolve which physical gamepad belongs to Players 1..4 (slots 0..3).
    // Active slots (0..activePlayerCount-1) are prioritized first so inactive P3/P4 slots never steal controllers.
    const connectedIndices = Array.from(this.rawPads.keys()).sort((a, b) => a - b);
    const claimed = new Set<number>();
    const resolved: [number, number, number, number] = [-1, -1, -1, -1];
    const slotOrder: number[] = [];
    for (let s = 0; s < this.activePlayerCount; s++) slotOrder.push(s);
    for (let s = this.activePlayerCount; s < MAX_PLAYERS; s++) slotOrder.push(s);

    // Pass 1: honor explicit numeric assignments first
    for (const slot of slotOrder) {
      const a = this.profile.players[slot].gamepad;
      if (typeof a === 'number' && this.rawPads.has(a) && !claimed.has(a)) {
        resolved[slot] = a;
        claimed.add(a);
      }
    }
    // Pass 2: fill 'auto' slots with remaining unclaimed connected controllers
    for (const slot of slotOrder) {
      if (this.profile.players[slot].gamepad === 'auto') {
        const nextIdx = connectedIndices.find((idx) => !claimed.has(idx));
        if (nextIdx !== undefined) {
          resolved[slot] = nextIdx;
          claimed.add(nextIdx);
        }
      }
    }

    // Populate each player's evaluated GamepadState from their resolved controller + custom pad bindings
    for (let slot = 0; slot < MAX_PLAYERS; slot++) {
      const g = this.gamepads[slot];
      const padIdx = resolved[slot];
      const snap = padIdx >= 0 ? this.rawPads.get(padIdx) : undefined;
      if (!snap || this.isCapturingBinding) {
        if (g.connected || g.padIndex !== -1) resetGamepadState(g);
        continue;
      }

      const cfg = this.profile.players[slot];
      g.connected = true;
      g.padIndex = snap.index;

      const leftVal = evalPadActionAnalog(snap, cfg.pad.steerLeft);
      const rightVal = evalPadActionAnalog(snap, cfg.pad.steerRight);
      const rawSteer = THREE.MathUtils.clamp(rightVal - leftVal, -1, 1);
      g.steerAxis = Math.sign(rawSteer) * Math.pow(Math.abs(rawSteer), 1.15);

      const throttleNow = evalPadActionBool(snap, cfg.pad.throttle, 0.25);
      const brakeNow = evalPadActionBool(snap, cfg.pad.brake, 0.25);
      const ly = deadzone(snap.axes[1] ?? 0, 0.18);
      g.throttle = throttleNow;
      g.brake = brakeNow;
      g.airFrontflip = ly < -0.45 || throttleNow;
      g.airBackflip = ly > 0.45 || brakeNow;

      const jumpNow = evalPadActionBool(snap, cfg.pad.jump);
      g.jumpJustPressed = jumpNow && !g.prevActionDown.jump;
      g.jumpJustReleased = !jumpNow && g.prevActionDown.jump;
      if (slot === 0) {
        if (g.jumpJustPressed) this.jumpPressBuffer = 0.12;
        if (g.jumpJustReleased) this.jumpReleaseBuffer = 0.12;
      }
      if (this.playerViews[slot]) {
        if (g.jumpJustPressed) this.playerViews[slot].markJumpPressed();
        if (g.jumpJustReleased) this.playerViews[slot].markJumpReleased();
      }
      g.jumpHeld = jumpNow;
      g.prevActionDown.jump = jumpNow;

      const fireNow = evalPadActionBool(snap, cfg.pad.fire);
      g.fireJustPressed = fireNow && !g.prevActionDown.fire;
      g.fireHeld = fireNow;
      g.prevActionDown.fire = fireNow;

      const reloadNow = evalPadActionBool(snap, cfg.pad.reload);
      g.reloadJustPressed = reloadNow && !g.prevActionDown.reload;
      g.prevActionDown.reload = reloadNow;

      const camNow = evalPadActionBool(snap, cfg.pad.camera);
      g.cameraJustPressed = camNow && !g.prevActionDown.camera;
      g.prevActionDown.camera = camNow;

      const pauseNow = Boolean(snap.buttonsDown[9]); // Start / Options
      g.pauseJustPressed = pauseNow && !g.prevPause;
      g.prevPause = pauseNow;

      g.whipHeld = evalPadActionBool(snap, cfg.pad.whip);
      g.nacHeld = evalPadActionBool(snap, cfg.pad.nac);
      g.superHeld = evalPadActionBool(snap, cfg.pad.superman);

      // Right-stick aim slewing
      const rx = deadzone(snap.axes[2] ?? 0, 0.16);
      const ry = deadzone(snap.axes[3] ?? 0, 0.16);
      g.aimSlewX = rx;
      g.aimSlewY = ry;

      if (Math.hypot(rx, ry) > 0.01 && this.isPlaying) {
        if (this.splitScreenMode && this.playerViews[slot]) {
          this.playerViews[slot].slewAimNDC(rx * 1.9 * dt, -ry * 1.9 * dt);
        } else if (slot === 0) {
          const speed = Math.min(window.innerWidth, window.innerHeight) * 1.15;
          this.slewAimScreenPosition(rx * speed * dt, ry * speed * dt);
        }
      }
    }
  }

  private clearGamepadInputs(): void {
    for (let i = 0; i < MAX_PLAYERS; i++) {
      resetGamepadState(this.gamepads[i]);
    }
  }

  /** Creates or returns the dedicated split-screen PlayerInput view for Player 1..4 (0..3). */
  getPlayerView(playerIndex: PlayerIndex): PlayerInputView {
    if (!this.playerViews[playerIndex]) {
      this.playerViews[playerIndex] = new PlayerInputView(this, playerIndex);
    }
    return this.playerViews[playerIndex];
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
    this.touchPitchAxis = 0;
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
        'button, input, textarea, select, .overlay-card, .hud-action-btn, .touch-controls, .weapon-panel, .mobile-hud-bar, .m-pause-btn'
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

  // --- 1-Player Mode Getters (uses P1 config + Arrow-key convenience fallback when not in 2P split screen) ---

  private soloArrowDown(arrow: string, action: ControlAction): boolean {
    if (this.splitScreenMode) return false;
    // Allow Arrow keys as a 1P fallback unless the user explicitly bound that arrow to a different P1 action
    for (const { id } of CONTROL_ACTIONS) {
      if (id !== action && this.profile.players[0].keys[id].includes(arrow)) return false;
    }
    return this.keysDown.has(arrow);
  }

  get throttle(): boolean {
    return (
      this.forceThrottle ||
      this.touchThrottle ||
      (this.autoThrottle && !this.brake) ||
      this.gamepads[0].throttle ||
      this.isActionKeyDown(this.profile.players[0], 'throttle') ||
      this.soloArrowDown('ArrowUp', 'throttle')
    );
  }

  get brake(): boolean {
    return (
      this.touchBrake ||
      this.gamepads[0].brake ||
      this.isActionKeyDown(this.profile.players[0], 'brake') ||
      this.soloArrowDown('ArrowDown', 'brake')
    );
  }

  get airFrontflip(): boolean {
    return (
      this.touchAirFrontflip ||
      this.gamepads[0].airFrontflip ||
      this.isActionKeyDown(this.profile.players[0], 'throttle') ||
      this.soloArrowDown('ArrowUp', 'throttle')
    );
  }

  get airBackflip(): boolean {
    return (
      this.touchAirBackflip ||
      this.gamepads[0].airBackflip ||
      this.isActionKeyDown(this.profile.players[0], 'brake') ||
      this.soloArrowDown('ArrowDown', 'brake')
    );
  }

  get steerLeft(): boolean {
    return (
      this.isActionKeyDown(this.profile.players[0], 'steerLeft') ||
      this.soloArrowDown('ArrowLeft', 'steerLeft') ||
      this.touchSteerAxis < -0.15 ||
      this.gamepads[0].steerAxis < -0.15
    );
  }

  get steerRight(): boolean {
    return (
      this.isActionKeyDown(this.profile.players[0], 'steerRight') ||
      this.soloArrowDown('ArrowRight', 'steerRight') ||
      this.touchSteerAxis > 0.15 ||
      this.gamepads[0].steerAxis > 0.15
    );
  }

  get steerAxis(): number {
    const right =
      this.isActionKeyDown(this.profile.players[0], 'steerRight') || this.soloArrowDown('ArrowRight', 'steerRight')
        ? 1
        : 0;
    const left =
      this.isActionKeyDown(this.profile.players[0], 'steerLeft') || this.soloArrowDown('ArrowLeft', 'steerLeft')
        ? 1
        : 0;
    const kb = right - left;
    const axis = kb !== 0 ? kb : Math.abs(this.touchSteerAxis) > 0.01 ? this.touchSteerAxis : this.gamepads[0].steerAxis;
    if (Math.abs(axis) > 0.22) {
      this.lastWhipDir = axis > 0 ? 1 : -1;
    }
    return THREE.MathUtils.clamp(axis, -1, 1);
  }

  get shift(): boolean {
    return (
      this.touchWhipHeld ||
      this.gamepads[0].whipHeld ||
      this.isActionKeyDown(this.profile.players[0], 'whip') ||
      (!this.splitScreenMode && this.isDown('ShiftRight'))
    );
  }

  get whipDir(): number {
    if (this.touchWhipHeld || this.gamepads[0].whipHeld) {
      const axis = this.steerAxis;
      if (Math.abs(axis) > 0.18) {
        return Math.sign(axis) * Math.max(0.8, Math.abs(axis));
      }
      return this.lastWhipDir;
    }
    if (this.isActionKeyDown(this.profile.players[0], 'whip') || (!this.splitScreenMode && this.isDown('ShiftRight'))) {
      const right =
        this.isActionKeyDown(this.profile.players[0], 'steerRight') || this.soloArrowDown('ArrowRight', 'steerRight')
          ? 1
          : 0;
      const left =
        this.isActionKeyDown(this.profile.players[0], 'steerLeft') || this.soloArrowDown('ArrowLeft', 'steerLeft')
          ? 1
          : 0;
      return right - left;
    }
    return 0;
  }

  get nacHeld(): boolean {
    return this.touchNacHeld || this.gamepads[0].nacHeld || this.isActionKeyDown(this.profile.players[0], 'nac');
  }

  get supermanHeld(): boolean {
    return this.touchSuperHeld || this.gamepads[0].superHeld || this.isActionKeyDown(this.profile.players[0], 'superman');
  }

  get jumpHeld(): boolean {
    return this.touchJumpHeld || this.gamepads[0].jumpHeld || this.isActionKeyDown(this.profile.players[0], 'jump');
  }

  get jumpJustPressed(): boolean {
    return (
      this.jumpPressBuffer > 0 ||
      this.touchJumpJustPressed ||
      this.wasActionKeyPressed(this.profile.players[0], 'jump')
    );
  }

  get jumpJustReleased(): boolean {
    return (
      this.jumpReleaseBuffer > 0 ||
      this.touchJumpJustReleased ||
      this.wasActionKeyReleased(this.profile.players[0], 'jump')
    );
  }

  get firingHeld(): boolean {
    return this.touchFireHeld || this.gamepads[0].fireHeld || this.isActionKeyDown(this.profile.players[0], 'fire');
  }

  get firingJustPressed(): boolean {
    return (
      this.touchFireJustPressed ||
      this.gamepads[0].fireJustPressed ||
      this.wasActionKeyPressed(this.profile.players[0], 'fire')
    );
  }

  get reloadJustPressed(): boolean {
    return (
      this.touchReloadJustPressed ||
      this.gamepads[0].reloadJustPressed ||
      this.wasActionKeyPressed(this.profile.players[0], 'reload')
    );
  }

  get cameraToggleJustPressed(): boolean {
    return (
      this.gamepads[0].cameraJustPressed ||
      this.wasActionKeyPressed(this.profile.players[0], 'camera') ||
      (!this.splitScreenMode && this.wasPressed('KeyC'))
    );
  }

  wasPlayerCameraTogglePressed(playerIndex: PlayerIndex): boolean {
    return (
      this.gamepads[playerIndex].cameraJustPressed ||
      this.wasActionKeyPressed(this.profile.players[playerIndex], 'camera')
    );
  }

  get quickRestartJustPressed(): boolean {
    return this.wasPressed('Backspace');
  }

  get debugSnapshotJustPressed(): boolean {
    return this.wasPressed('F9') || this.wasPressed('Backquote');
  }

  get pauseJustPressed(): boolean {
    let anyPadPause = false;
    for (let i = 0; i < this.activePlayerCount; i++) {
      if (this.gamepads[i].pauseJustPressed) {
        anyPadPause = true;
        break;
      }
    }
    return this.touchPauseJustPressed || anyPadPause || this.wasPressed('Escape') || this.wasPressed('KeyP');
  }

  get mouseAimInitialized(): boolean {
    return this.hasMovedMouse;
  }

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
    this.wheelDeltaAccum = 0;
    this.touchJumpJustPressed = false;
    this.touchJumpJustReleased = false;
    this.touchFireJustPressed = false;
    this.touchReloadJustPressed = false;
    this.touchPauseJustPressed = false;
    for (const g of this.gamepads) {
      g.jumpJustPressed = false;
      g.jumpJustReleased = false;
      g.fireJustPressed = false;
      g.reloadJustPressed = false;
      g.pauseJustPressed = false;
      g.cameraJustPressed = false;
    }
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

/**
 * Isolated per-player input view for 2-to-4 player local split-screen.
 * Reads live custom keyboard, mouse, and assigned gamepad bindings from InputManager's ControlProfile.
 */
export class PlayerInputView implements PlayerInput {
  readonly mouseNDC = new THREE.Vector2(0, 0.08);
  readonly mouseScreen = { x: 0, y: 0 };

  private readonly mgr: InputManager;
  private readonly idx: PlayerIndex;
  private viewport: ViewportRect = { x: 0, y: 0, width: window.innerWidth * 0.5, height: window.innerHeight };
  private jumpPressBuffer = 0;
  private jumpReleaseBuffer = 0;
  private lastWhipDir = 1;
  private lastManualAimMs = -Infinity;

  constructor(mgr: InputManager, idx: PlayerIndex) {
    this.mgr = mgr;
    this.idx = idx;
    this.resetCenterAim();
  }

  setViewport(vp: ViewportRect): void {
    this.viewport = vp;
    this.syncScreenFromNDC();
  }

  private get cfg(): PlayerControlConfig {
    return this.mgr.getPlayerConfig(this.idx);
  }

  private get gp(): GamepadState {
    return this.mgr.gamepads[this.idx];
  }

  onCodeDown(code: string): void {
    if (this.cfg.keys.jump.includes(code)) this.jumpPressBuffer = 0.12;
  }

  onCodeUp(code: string): void {
    if (this.cfg.keys.jump.includes(code)) this.jumpReleaseBuffer = 0.12;
  }

  markJumpPressed(): void {
    this.jumpPressBuffer = 0.12;
  }

  markJumpReleased(): void {
    this.jumpReleaseBuffer = 0.12;
  }

  clearBuffers(): void {
    this.jumpPressBuffer = 0;
    this.jumpReleaseBuffer = 0;
  }

  onMouseMove(clientX: number, clientY: number): void {
    if (!this.cfg.mouseAim) return;
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    const ndcX = THREE.MathUtils.clamp((clientX / w) * 2 - 1, -0.96, 0.96);
    const ndcY = THREE.MathUtils.clamp(-(clientY / h) * 2 + 1, -0.96, 0.96);
    this.mouseNDC.set(ndcX, ndcY);
    this.lastManualAimMs = performance.now();
    this.syncScreenFromNDC();
  }

  slewAimNDC(dx: number, dy: number): void {
    this.mouseNDC.x = THREE.MathUtils.clamp(this.mouseNDC.x + dx, -0.96, 0.96);
    this.mouseNDC.y = THREE.MathUtils.clamp(this.mouseNDC.y + dy, -0.96, 0.96);
    this.lastManualAimMs = performance.now();
    this.syncScreenFromNDC();
  }

  setAssistedAim(ndcX: number, ndcY: number): void {
    this.mouseNDC.set(THREE.MathUtils.clamp(ndcX, -0.96, 0.96), THREE.MathUtils.clamp(ndcY, -0.96, 0.96));
    this.syncScreenFromNDC();
  }

  resetCenterAim(): void {
    this.mouseNDC.set(0, 0.08);
    this.lastManualAimMs = -Infinity;
    this.syncScreenFromNDC();
  }

  private syncScreenFromNDC(): void {
    this.mouseScreen.x = this.viewport.x + (this.mouseNDC.x + 1) * 0.5 * this.viewport.width;
    this.mouseScreen.y = this.viewport.y + (1 - this.mouseNDC.y) * 0.5 * this.viewport.height;
  }

  tickPhysicsBuffers(dt: number): void {
    if (this.jumpPressBuffer > 0) this.jumpPressBuffer = Math.max(0, this.jumpPressBuffer - dt);
    if (this.jumpReleaseBuffer > 0) this.jumpReleaseBuffer = Math.max(0, this.jumpReleaseBuffer - dt);
  }

  consumeJumpPress(): boolean {
    if (
      this.jumpPressBuffer > 0 ||
      this.gp.jumpJustPressed ||
      this.mgr.wasActionKeyPressed(this.cfg, 'jump')
    ) {
      this.jumpPressBuffer = 0;
      return true;
    }
    return false;
  }

  consumeJumpRelease(): boolean {
    if (
      this.jumpReleaseBuffer > 0 ||
      this.gp.jumpJustReleased ||
      this.mgr.wasActionKeyReleased(this.cfg, 'jump')
    ) {
      this.jumpReleaseBuffer = 0;
      return true;
    }
    return false;
  }

  get forceThrottle(): boolean {
    return this.mgr.forceThrottle;
  }

  get isTouchActive(): boolean {
    return false;
  }

  get sinceManualAim(): number {
    return (performance.now() - this.lastManualAimMs) / 1000;
  }

  get brake(): boolean {
    return this.gp.brake || this.mgr.isActionKeyDown(this.cfg, 'brake');
  }

  get throttle(): boolean {
    const keyGas = this.mgr.isActionKeyDown(this.cfg, 'throttle');
    return this.mgr.forceThrottle || (this.mgr.autoThrottle && !this.brake) || this.gp.throttle || keyGas;
  }

  get airFrontflip(): boolean {
    return this.gp.airFrontflip || this.mgr.isActionKeyDown(this.cfg, 'throttle');
  }

  get airBackflip(): boolean {
    return this.gp.airBackflip || this.mgr.isActionKeyDown(this.cfg, 'brake');
  }

  get steerLeft(): boolean {
    return this.mgr.isActionKeyDown(this.cfg, 'steerLeft') || this.gp.steerAxis < -0.15;
  }

  get steerRight(): boolean {
    return this.mgr.isActionKeyDown(this.cfg, 'steerRight') || this.gp.steerAxis > 0.15;
  }

  get steerAxis(): number {
    const kb =
      (this.mgr.isActionKeyDown(this.cfg, 'steerRight') ? 1 : 0) -
      (this.mgr.isActionKeyDown(this.cfg, 'steerLeft') ? 1 : 0);
    const axis = kb !== 0 ? kb : this.gp.steerAxis;
    if (Math.abs(axis) > 0.22) this.lastWhipDir = axis > 0 ? 1 : -1;
    return THREE.MathUtils.clamp(axis, -1, 1);
  }

  get shift(): boolean {
    return this.gp.whipHeld || this.mgr.isActionKeyDown(this.cfg, 'whip');
  }

  get whipDir(): number {
    if (this.gp.whipHeld) {
      const axis = this.steerAxis;
      if (Math.abs(axis) > 0.18) return Math.sign(axis) * Math.max(0.8, Math.abs(axis));
      return this.lastWhipDir;
    }
    if (this.mgr.isActionKeyDown(this.cfg, 'whip')) {
      const kb =
        (this.mgr.isActionKeyDown(this.cfg, 'steerRight') ? 1 : 0) -
        (this.mgr.isActionKeyDown(this.cfg, 'steerLeft') ? 1 : 0);
      return kb !== 0 ? kb : this.lastWhipDir;
    }
    return 0;
  }

  get nacHeld(): boolean {
    return this.gp.nacHeld || this.mgr.isActionKeyDown(this.cfg, 'nac');
  }

  get supermanHeld(): boolean {
    return this.gp.superHeld || this.mgr.isActionKeyDown(this.cfg, 'superman');
  }

  get jumpHeld(): boolean {
    return this.gp.jumpHeld || this.mgr.isActionKeyDown(this.cfg, 'jump');
  }

  get jumpJustPressed(): boolean {
    return (
      this.jumpPressBuffer > 0 ||
      this.gp.jumpJustPressed ||
      this.mgr.wasActionKeyPressed(this.cfg, 'jump')
    );
  }

  get jumpJustReleased(): boolean {
    return (
      this.jumpReleaseBuffer > 0 ||
      this.gp.jumpJustReleased ||
      this.mgr.wasActionKeyReleased(this.cfg, 'jump')
    );
  }

  get firingHeld(): boolean {
    return this.gp.fireHeld || this.mgr.isActionKeyDown(this.cfg, 'fire');
  }

  get firingJustPressed(): boolean {
    return this.gp.fireJustPressed || this.mgr.wasActionKeyPressed(this.cfg, 'fire');
  }

  get reloadJustPressed(): boolean {
    return this.gp.reloadJustPressed || this.mgr.wasActionKeyPressed(this.cfg, 'reload');
  }
}
