import * as THREE from 'three';
import { InputManager } from '../core/InputManager';
import { TiltSteering } from '../core/TiltSteering';
import { GamePhase } from './HUDController';

/** How the steering thumb (or the phone itself) steers. */
export type TouchSteerStyle = 'drag' | 'arrows' | 'tilt';

export const TOUCH_STEER_STYLES: readonly TouchSteerStyle[] = ['drag', 'arrows', 'tilt'];

export interface TouchOptions {
  steerStyle: TouchSteerStyle;
  /** Steering on the right, buttons on the left. */
  swapSides: boolean;
  /** The pistol fires by itself once auto-aim has a lock. */
  autoFire: boolean;
}

/** Thumb travel from the anchor to full lock at 100% sensitivity (CSS px, about 12 mm). */
const STEER_THROW = 76;
const STEER_THROW_MIN = 42;
const STEER_THROW_MAX = 150;
/** Share of the throw around the anchor that is still "straight". */
const STEER_DEADZONE = 0.07;
/** Past this share of the throw the anchor is dragged along, so turning back answers at once. */
const STEER_FOLLOW = 1.2;
/** Finer steering near the centre: with line hold the thumb sets an angle, and small angles matter most. */
const STEER_CURVE_HOLD = 1.3;
const STEER_CURVE_RAW = 1.15;
/** Up/down thumb travel that counts as a flip or as gas (share of the throw). */
const FLIP_PUSH = 0.5;
/** A held arrow starts at this much steering and builds to full, so a tap is a nudge and a hold is a turn. */
const ARROW_TAP = 0.62;
const ARROW_BUILD_TIME = 0.4;
const ARROW_ATTACK_TIME = 0.07;
const ARROW_RELEASE_TIME = 0.09;
const AIM_FINGER_OFFSET_Y = -22;
/** Below this share of the screen height a tap on the open view is ignored rather than fired at. */
const THUMB_ROW_TOP = 0.66;
const FIRE_PAD_SENSITIVITY = 1.45;
/** A thumb holding FIRE always wobbles; it only overrides auto-aim once dragged past this threshold (px). */
const FIRE_PAD_SLOP = 16;
/** A drag this far (px) on GRAB picks the pose; shorter touches keep the tap alternation */
const GRAB_SWIPE = 28;
/** Auto fire waits this long on a lock (s) so the lock-on tick is heard before the shot. */
const AUTO_FIRE_DELAY = 0.12;
const RING_CIRCUMFERENCE = 213.6; // 2 * PI * 34
const GLIDER_HOLD_BOOST_MS = 175;
const COACH_KEY = 'canyonride_touch_coach_v1';
/** The coach stops appearing after this many rides. */
const COACH_RIDES = 3;

/**
 * Touch controls for phones and tablets, the same in portrait and landscape:
 *
 * - One thumb steers anywhere on its side of the screen. The pad appears under the thumb; sliding sideways
 *   steers and letting go rides on along the trail (see `PlayerInput.steerHold`). Two alternatives share the
 *   same side: left/right arrow buttons, or rolling the phone itself, which frees that thumb for the brake.
 * - The other thumb rests on GAS and slides up onto JUMP (on to load, off to pop) or across onto BRAKE
 *   without letting go. With Auto Throttle on there is no GAS and JUMP takes its corner. The pistol fires by
 *   itself on an auto-aim lock unless that is switched off, in which case FIRE grows into a full button.
 * - Tapping the open view still aims and fires at that spot, and reloading is automatic.
 */
export class TouchControls {
  private readonly input: InputManager;
  private readonly canvas: HTMLCanvasElement;
  private readonly tilt = new TiltSteering();

  private readonly root = document.getElementById('touch-controls')!;
  private readonly steerZone = document.getElementById('touch-steer-zone')!;
  private readonly steerHint = document.getElementById('touch-steer-hint')!;
  private readonly steerPad = document.getElementById('touch-steer-pad')!;
  private readonly steerFill = document.getElementById('touch-steer-fill')!;
  private readonly steerKnob = document.getElementById('touch-steer-knob')!;
  private readonly arrowLeft = document.getElementById('touch-arrow-left')!;
  private readonly arrowRight = document.getElementById('touch-arrow-right')!;
  private readonly camChip = document.getElementById('touch-cam-chip') as HTMLButtonElement;
  private readonly tiltDot = document.getElementById('touch-tilt-dot')!;

  private readonly gasBtn = document.getElementById('touch-gas-btn')!;
  private readonly brakeBtn = document.getElementById('touch-brake-btn')!;
  private readonly brakeLabel = document.getElementById('touch-brake-label')!;
  private readonly brakeSubLabel = document.getElementById('touch-brake-sub')!;
  private readonly jumpBtn = document.getElementById('touch-jump-btn')!;
  private readonly jumpLabel = document.getElementById('touch-jump-label')!;
  private readonly jumpSubLabel = document.getElementById('touch-jump-sub')!;
  private readonly preloadRing = document.getElementById('touch-preload-ring') as unknown as SVGCircleElement;
  private readonly fireBtn = document.getElementById('touch-fire-btn')!;
  private readonly fireLabel = document.getElementById('touch-fire-label')!;
  private readonly ammoCountEl = document.getElementById('touch-ammo-count')!;
  private readonly ammoRing = document.getElementById('touch-ammo-ring') as unknown as SVGCircleElement;

  private readonly coach = document.getElementById('touch-coach')!;
  private readonly coachSteer = document.getElementById('touch-coach-steer')!;
  private readonly coachSteerTitle = document.getElementById('touch-coach-steer-title')!;
  private readonly coachSteerBody = document.getElementById('touch-coach-steer-body')!;
  private readonly coachAct = document.getElementById('touch-coach-act')!;
  private readonly coachActTitle = document.getElementById('touch-coach-act-title')!;
  private readonly coachActBody = document.getElementById('touch-coach-act-body')!;

  private phase: GamePhase = 'title';
  private isPortrait = window.innerHeight >= window.innerWidth;
  private isGlider = false;
  private grounded = true;
  private autoTricks = true;
  private options: TouchOptions = { steerStyle: 'drag', swapSides: false, autoFire: true };
  /** The style in use right now: tilt falls back to the drag pad while the sensor is silent or in the glider. */
  private liveStyle: TouchSteerStyle = 'drag';
  private onTiltUnavailable?: () => void;
  private onCameraCycle?: () => void;

  // Steering thumb
  private steerPointerId: number | null = null;
  private anchorX = 0;
  private anchorY = 0;
  private steerThrow = STEER_THROW;
  private arrowTarget = 0;
  private arrowAxis = 0;
  private arrowHeldFor = 0;
  private arrowMidX = 0;

  // Action thumb
  private gasPointerId: number | null = null;
  /** The button the GAS thumb has slid onto, pressed for as long as it stays there. */
  private gasVisiting: 'jump' | 'brake' | null = null;
  private jumpRect: DOMRect | null = null;
  private brakeRect: DOMRect | null = null;
  private readonly brakePointers = new Set<number>();
  private readonly jumpPointers = new Set<number>();
  private jumpIsWhip = false;
  private brakeIsGrab = false;
  private grabFlip = false;
  private grabPointerId = -1;
  private grabStartX = 0;
  private grabStartY = 0;
  private gliderBoostDownMs = 0;
  private gliderBoostTimer = 0;
  private gliderBoostActive = false;
  private gliderRollReleaseTimer = 0;

  private firePadPointerId: number | null = null;
  private firePadLastX = 0;
  private firePadLastY = 0;
  private firePadDragging = false;
  private canvasAimPointerId: number | null = null;
  private autoFiring = false;
  private lockedFor = 0;

  // Reloading without a button: topped up in the air and whenever the gun has been quiet for a moment
  private idleSinceFire = 0;
  private lastObservedAmmo = 8;

  // First rides: a line of help over each thumb until that thumb has done its job
  private coachRides = 0;
  private coachActive = false;
  private coachSteerDone = false;
  private coachActDone = false;
  private coachSteerUsed = 0;
  private coachTime = 0;

  // Dirty-checked UI cache (no redundant DOM writes at 60-120 Hz)
  private prevVisible: boolean | null = null;
  private prevAirborne: boolean | null = null;
  private prevManualGas: boolean | null = null;
  private prevLiveStyle: TouchSteerStyle | null = null;
  private prevSteerAria = 0;
  private prevArrowDir = 0;
  private prevTiltX = '';
  private prevPreloadDash = '';
  private prevPreloadReady: boolean | null = null;
  private prevAmmoDash = '';
  private prevAmmoStr = '';
  private prevAmmoLow: boolean | null = null;
  private prevReloading: boolean | null = null;
  private prevAimLocked: boolean | null = null;

  constructor(input: InputManager, canvas: HTMLCanvasElement) {
    this.input = input;
    this.canvas = canvas;
    try {
      this.coachRides = parseInt(window.localStorage.getItem(COACH_KEY) ?? '0', 10) || 0;
    } catch {
      // ignore storage errors
    }
    this.syncOptionClasses();
    this.syncLabels();
    this.bindPointerEvents();
  }

  /** Called when tilt steering was asked for but the phone has no sensor or the player refused it. */
  setTiltUnavailableListener(cb: () => void): void {
    this.onTiltUnavailable = cb;
  }

  setOptions(options: TouchOptions): void {
    const styleChanged = options.steerStyle !== this.options.steerStyle;
    this.options = { ...options };
    if (styleChanged) {
      this.releaseSteer();
      if (options.steerStyle !== 'tilt') this.tilt.disable();
    }
    this.syncOptionClasses();
    this.syncLabels();
  }

  /**
   * Asks for the motion sensor. Must run inside a click on iOS, so it is called from the tilt option's own
   * click and again from the first click of each visit.
   */
  armTilt(): void {
    if (this.options.steerStyle !== 'tilt' || this.tilt.enabled) return;
    void this.tilt.enable().then((ok) => {
      if (!ok) this.onTiltUnavailable?.();
    });
  }

  /** The chip that cycles the camera mid-ride; main hides it where the cycle makes no sense (split-screen). */
  setCameraCycleListener(cb: () => void): void {
    this.onCameraCycle = cb;
  }

  setCameraChipAllowed(allowed: boolean): void {
    this.root.classList.toggle('no-cam-chip', !allowed);
  }

  setGliderMode(isGlider: boolean): void {
    if (this.isGlider === isGlider) return;
    this.isGlider = isGlider;
    this.prevAirborne = null;
    this.resetAllPointers();
    this.root.classList.toggle('is-glider', isGlider);
    this.syncLabels();
  }

  setAutoTricks(enabled: boolean): void {
    if (this.autoTricks === enabled) return;
    this.autoTricks = enabled;
    this.prevAirborne = null;
    this.root.classList.toggle('manual-tricks', !enabled);
    this.syncLabels();
  }

  setPhase(phase: GamePhase): void {
    const before = this.phase;
    this.phase = phase;
    if (phase !== 'playing') {
      this.resetAllPointers();
    } else if (before !== 'playing' && before !== 'paused' && before !== 'debug' && before !== 'freecam') {
      // A fresh ride, not a ride picked up again after a pause
      this.beginCoach();
    }
    this.syncVisibility();
  }

  private syncVisibility(): void {
    const visible = this.phase === 'playing' && this.input.isTouchActive;
    if (visible !== this.prevVisible) {
      this.prevVisible = visible;
      this.root.classList.toggle('hidden', !visible);
    }
  }

  private syncOptionClasses(): void {
    this.root.classList.toggle('swap-sides', this.options.swapSides);
    this.root.classList.toggle('auto-fire', this.options.autoFire);
    this.syncLiveStyle();
  }

  /** Tilt needs a live sensor; without one, the drag pad stands in. In the glider tilt banks and the pad only dives and climbs. */
  private syncLiveStyle(): void {
    const wanted = this.options.steerStyle;
    const live: TouchSteerStyle =
      wanted === 'tilt' ? (this.tilt.active ? 'tilt' : 'drag') : this.isGlider ? 'drag' : wanted;
    if (live === this.prevLiveStyle) return;
    this.prevLiveStyle = live;
    this.liveStyle = live;
    this.releaseSteer();
    for (const style of TOUCH_STEER_STYLES) {
      this.root.classList.toggle(`steer-${style}`, style === live);
    }
    this.syncLabels();
  }

  private get airborne(): boolean {
    return this.isGlider || !this.grounded;
  }

  private syncLabels(): void {
    const air = this.airborne;
    if (this.isGlider) {
      this.steerHint.textContent = this.liveStyle === 'tilt' ? 'DIVE · CLIMB' : 'BANK · PITCH';
      this.brakeLabel.textContent = 'FLARE';
      this.brakeSubLabel.textContent = 'HOLD';
      this.jumpLabel.textContent = 'BOOST';
      this.jumpSubLabel.textContent = 'TAP ROLL';
    } else {
      const manualAir = air && !this.autoTricks;
      this.steerHint.textContent = manualAir ? 'SPIN · FLIP' : 'STEER';
      this.brakeLabel.textContent = manualAir ? 'GRAB' : 'BRAKE';
      this.brakeSubLabel.textContent = 'HOLD';
      this.jumpLabel.textContent = manualAir ? 'WHIP' : 'JUMP';
      this.jumpSubLabel.textContent = manualAir ? 'HOLD' : air ? 'IN AIR' : 'HOLD';
    }
    this.fireLabel.textContent = this.prevReloading ? 'RELOAD' : this.options.autoFire ? 'AUTO' : 'FIRE';

    if (this.isGlider) {
      const tilted = this.liveStyle === 'tilt';
      this.coachSteerTitle.textContent = tilted ? 'TILT TO BANK · DRAG TO DIVE/CLIMB' : 'DRAG TO FLY';
      this.coachSteerBody.textContent = tilted
        ? 'Up dives · down climbs'
        : 'Sideways banks · up dives · down climbs';
      this.coachActTitle.textContent = 'HOLD BOOST · TAP TO ROLL';
      this.coachActBody.textContent = 'Flare to slow down and float';
    } else {
      this.coachSteerTitle.textContent =
        this.liveStyle === 'tilt'
          ? 'TILT THE PHONE TO STEER'
          : this.liveStyle === 'arrows'
            ? 'PRESS AN ARROW TO STEER'
            : 'DRAG TO STEER';
      this.coachSteerBody.textContent =
        this.liveStyle === 'tilt'
          ? this.input.touchLineHold
            ? 'Hold it level to follow the trail'
            : 'Lean further to turn harder'
          : this.input.touchLineHold
            ? 'Let go and the bike follows the trail'
            : this.liveStyle === 'arrows'
              ? 'Tap for a nudge, hold for a turn'
              : 'Slide further to turn harder';
      if (this.prevManualGas) {
        this.coachActTitle.textContent = 'HOLD GAS · SLIDE UP TO JUMP';
        this.coachActBody.textContent = 'Slide back down to pop · brake before tight turns';
      } else {
        this.coachActTitle.textContent = 'HOLD JUMP, RELEASE TO POP';
        this.coachActBody.textContent = 'Brake before tight turns';
      }
    }
  }

  private noteTouch(e: PointerEvent): void {
    if (e.pointerType === 'touch' || e.pointerType === 'pen') {
      this.input.markTouchActive();
      this.syncVisibility();
    }
  }

  private vibrate(ms: number): void {
    try {
      if (typeof navigator.vibrate === 'function') navigator.vibrate(ms);
    } catch {
      // ignore unsupported vibration contexts
    }
  }

  /** Common start of every control's pointerdown. Returns false when the press should be ignored. */
  private claim(e: PointerEvent): boolean {
    if (this.phase !== 'playing') return false;
    if (e.pointerType === 'mouse' && e.button !== 0) return false;
    e.preventDefault();
    e.stopPropagation();
    this.noteTouch(e);
    return true;
  }

  private bindPointerEvents(): void {
    this.root.addEventListener('contextmenu', (e) => e.preventDefault());

    // Turning the phone moves everything: drop any held touch rather than keep steering from a stale anchor.
    // Other resizes (a browser bar sliding away mid-ride) leave the thumbs exactly where they were.
    window.addEventListener('resize', () => {
      const portrait = window.innerHeight >= window.innerWidth;
      if (portrait !== this.isPortrait) {
        this.isPortrait = portrait;
        this.resetAllPointers();
      }
    });

    // iOS hands out the motion sensor only from inside a click, once per visit: START and RESUME are clicks
    document.addEventListener('click', () => this.armTilt(), { capture: true });

    this.camChip.addEventListener('pointerdown', (e) => {
      if (!this.claim(e)) return;
      this.vibrate(5);
      this.onCameraCycle?.();
    });

    // 1. Steering thumb
    this.steerZone.addEventListener('pointerdown', (e) => {
      if (!this.claim(e)) return;
      if (this.liveStyle === 'tilt' && !this.isGlider) {
        // A tap on the steering side takes the way the phone is held as straight ahead
        this.tilt.recenter();
        this.vibrate(8);
        return;
      }
      if (this.steerPointerId !== null) return;
      this.steerPointerId = e.pointerId;
      this.steerZone.classList.add('active');
      this.vibrate(5);
      if (this.liveStyle === 'arrows') {
        const l = this.arrowLeft.getBoundingClientRect();
        const r = this.arrowRight.getBoundingClientRect();
        this.arrowMidX = (Math.min(l.right, r.right) + Math.max(l.left, r.left)) * 0.5;
        this.pressArrow(e.clientX);
        return;
      }
      this.steerThrow = THREE.MathUtils.clamp(
        STEER_THROW / Math.max(0.25, this.input.controlSensitivity),
        STEER_THROW_MIN,
        STEER_THROW_MAX
      );
      // Leave room towards the screen edge so full lock that way is still under the thumb
      const edgeRoom = Math.min(this.steerThrow * 0.6, window.innerWidth * 0.12);
      this.anchorX = THREE.MathUtils.clamp(e.clientX, edgeRoom, window.innerWidth - edgeRoom);
      this.anchorY = e.clientY;
      this.steerPad.style.setProperty('--throw', `${this.steerThrow.toFixed(0)}px`);
      this.placePad();
      this.steerFromPoint(e.clientX, e.clientY);
    });

    // 2. GAS (shown unless Auto Throttle is on). The thumb can stay down on it for the whole ride: sliding
    // up onto JUMP loads the pop and sliding back off releases it, and sliding onto BRAKE brakes, all without
    // letting go of the gas.
    this.gasBtn.addEventListener('pointerdown', (e) => {
      if (!this.claim(e)) return;
      if (this.gasPointerId !== null) return;
      this.gasPointerId = e.pointerId;
      this.gasVisiting = null;
      this.jumpRect = this.jumpBtn.getBoundingClientRect();
      this.brakeRect = this.brakeBtn.getBoundingClientRect();
      this.gasBtn.classList.add('pressed');
      this.vibrate(6);
      this.coachActDone = true;
      this.input.touchThrottle = true;
    });

    // 3. BRAKE (bike) / FLARE (glider) / GRAB (air, manual tricks)
    this.brakeBtn.addEventListener('pointerdown', (e) => {
      if (this.claim(e)) this.pressBrake(e.pointerId, e.clientX, e.clientY);
    });

    // 4. JUMP (hold to load, release to pop) / BOOST·ROLL (glider) / WHIP (air, manual tricks)
    this.jumpBtn.addEventListener('pointerdown', (e) => {
      if (this.claim(e)) this.pressJump(e.pointerId);
    });

    // 5. FIRE: shoots where auto-aim points; dragging off the button takes over the sight
    this.fireBtn.addEventListener('pointerdown', (e) => {
      if (!this.claim(e)) return;
      if (this.firePadPointerId === null) {
        this.firePadPointerId = e.pointerId;
        this.firePadLastX = e.clientX;
        this.firePadLastY = e.clientY;
        this.firePadDragging = false;
      }
      this.fireBtn.classList.add('pressed');
      this.syncFireState(true);
    });

    // 6. A tap on the open view aims and fires right there
    this.canvas.addEventListener('pointerdown', (e) => {
      if (this.phase !== 'playing') return;
      if (e.pointerType === 'mouse') return;
      e.preventDefault();
      this.noteTouch(e);
      // Down where the thumbs live, a touch on bare screen is a missed button, not a shot at the ground
      if (e.clientY > window.innerHeight * THUMB_ROW_TOP) return;
      if (this.canvasAimPointerId !== null) return;
      this.canvasAimPointerId = e.pointerId;
      this.input.setAimScreenPosition(e.clientX, e.clientY + AIM_FINGER_OFFSET_Y);
      this.syncFireState(true);
    });

    window.addEventListener('pointermove', (e) => {
      if (this.phase !== 'playing') return;
      if (e.pointerType === 'touch' || e.pointerType === 'pen') {
        this.input.recordTouchTimestamp();
      }

      if (e.pointerId === this.steerPointerId) {
        if (this.liveStyle === 'arrows') this.pressArrow(e.clientX);
        else this.steerFromPoint(e.clientX, e.clientY);
      } else if (e.pointerId === this.grabPointerId && this.brakeIsGrab) {
        this.swipeGrab(e.clientX, e.clientY);
      } else if (e.pointerId === this.gasPointerId) {
        this.slideGasThumb(e.clientX, e.clientY);
      } else if (e.pointerId === this.firePadPointerId) {
        const moved = Math.hypot(e.clientX - this.firePadLastX, e.clientY - this.firePadLastY);
        if (!this.firePadDragging && moved < FIRE_PAD_SLOP) return;
        if (!this.firePadDragging) {
          this.firePadDragging = true;
          this.firePadLastX = e.clientX;
          this.firePadLastY = e.clientY;
          return;
        }
        const aimSens = FIRE_PAD_SENSITIVITY * (0.5 + 0.5 * this.input.controlSensitivity);
        const dx = (e.clientX - this.firePadLastX) * aimSens;
        const dy = (e.clientY - this.firePadLastY) * aimSens;
        this.firePadLastX = e.clientX;
        this.firePadLastY = e.clientY;
        this.input.slewAimScreenPosition(dx, dy);
      } else if (e.pointerId === this.canvasAimPointerId) {
        this.input.setAimScreenPosition(e.clientX, e.clientY + AIM_FINGER_OFFSET_Y);
      }
    });

    const onPointerFinish = (e: PointerEvent) => {
      if (e.pointerType === 'touch' || e.pointerType === 'pen') {
        this.input.recordTouchTimestamp();
      }
      const id = e.pointerId;

      if (id === this.steerPointerId) this.releaseSteer();

      if (id === this.gasPointerId) this.releaseGas();
      this.liftBrake(id);
      this.liftJump(id);

      if (id === this.firePadPointerId) {
        this.firePadPointerId = null;
        this.firePadDragging = false;
        this.fireBtn.classList.remove('pressed');
        this.syncFireState(false);
      }

      if (id === this.canvasAimPointerId) {
        this.canvasAimPointerId = null;
        this.syncFireState(false);
      }
    };

    window.addEventListener('pointerup', onPointerFinish);
    window.addEventListener('pointercancel', onPointerFinish);
  }

  private pressBrake(pointerId: number, x?: number, y?: number): void {
    const first = this.brakePointers.size === 0;
    this.brakePointers.add(pointerId);
    if (!first) return;
    this.brakeBtn.classList.add('pressed');
    this.vibrate(7);
    this.coachActDone = true;
    if (this.isGlider) {
      this.input.touchJumpHeld = true;
    } else if (!this.grounded && !this.autoTricks) {
      // One-handed poses alternate so both are reachable from a single button
      this.brakeIsGrab = true;
      // Only a press that began on the button can swipe (a thumb sliding on from GAS cannot)
      this.grabPointerId = x === undefined || y === undefined ? -1 : pointerId;
      this.grabStartX = x ?? 0;
      this.grabStartY = y ?? 0;
      this.grabFlip = !this.grabFlip;
      this.input.touchNacHeld = this.grabFlip;
      this.input.touchSuperHeld = !this.grabFlip;
    } else {
      this.input.touchBrake = true;
    }
  }

  /** Swipe left = Nac-Nac, right = Superman, up = the other pose; down is ignored. Writes the same held flags as a tap. */
  private swipeGrab(x: number, y: number): void {
    const dx = x - this.grabStartX;
    const dy = y - this.grabStartY;
    if (Math.hypot(dx, dy) < GRAB_SWIPE) return;
    if (Math.abs(dx) >= Math.abs(dy)) this.grabFlip = dx < 0;
    else if (dy < 0) this.grabFlip = !this.grabFlip;
    else return;
    this.grabPointerId = -1;
    this.input.touchNacHeld = this.grabFlip;
    this.input.touchSuperHeld = !this.grabFlip;
    this.vibrate(5);
  }

  private liftBrake(pointerId: number): void {
    if (this.brakePointers.delete(pointerId) && this.brakePointers.size === 0) this.releaseBrake();
  }

  private pressJump(pointerId: number): void {
    const first = this.jumpPointers.size === 0;
    this.jumpPointers.add(pointerId);
    if (!first) return;
    this.jumpBtn.classList.add('pressed');
    this.vibrate(8);
    this.coachActDone = true;

    if (this.isGlider) {
      this.gliderBoostDownMs = performance.now();
      this.gliderBoostActive = false;
      window.clearTimeout(this.gliderBoostTimer);
      this.gliderBoostTimer = window.setTimeout(() => {
        if (this.jumpPointers.size > 0 && this.phase === 'playing' && this.isGlider) {
          this.gliderBoostActive = true;
          this.input.touchWhipHeld = true;
        }
      }, GLIDER_HOLD_BOOST_MS);
    } else if (!this.grounded && !this.autoTricks) {
      this.jumpIsWhip = true;
      this.input.touchWhipHeld = true;
    } else if (!this.input.touchJumpHeld) {
      // Also while still in the air: held through the landing, it loads the next pop straight away
      this.input.markTouchJumpPressed();
    }
  }

  private liftJump(pointerId: number): void {
    if (!this.jumpPointers.delete(pointerId) || this.jumpPointers.size > 0) return;
    this.jumpBtn.classList.remove('pressed');
    if (this.isGlider) {
      window.clearTimeout(this.gliderBoostTimer);
      const heldMs = performance.now() - this.gliderBoostDownMs;
      if (this.gliderBoostActive) {
        this.gliderBoostActive = false;
        this.input.touchWhipHeld = false;
      } else if (heldMs < GLIDER_HOLD_BOOST_MS + 40 && this.phase === 'playing') {
        this.triggerGliderBarrelRoll();
      }
    } else {
      if (this.input.touchJumpHeld) this.input.markTouchJumpReleased();
      if (this.jumpIsWhip) {
        this.jumpIsWhip = false;
        this.input.touchWhipHeld = false;
      }
    }
  }

  /** The thumb that is holding GAS has moved: it also presses whichever of JUMP or BRAKE it is over now. */
  private slideGasThumb(clientX: number, clientY: number): void {
    const id = this.gasPointerId;
    if (id === null) return;
    const over = within(this.jumpRect, clientX, clientY)
      ? 'jump'
      : within(this.brakeRect, clientX, clientY)
        ? 'brake'
        : null;
    if (over === this.gasVisiting) return;
    if (this.gasVisiting === 'jump') this.liftJump(id);
    else if (this.gasVisiting === 'brake') this.liftBrake(id);
    this.gasVisiting = over;
    if (over === 'jump') this.pressJump(id);
    else if (over === 'brake') this.pressBrake(id);
  }

  private releaseGas(): void {
    this.gasPointerId = null;
    this.gasVisiting = null;
    this.gasBtn.classList.remove('pressed');
    this.input.touchThrottle = false;
  }

  private releaseBrake(): void {
    this.brakeBtn.classList.remove('pressed');
    this.input.touchBrake = false;
    if (this.isGlider) this.input.touchJumpHeld = false;
    if (this.brakeIsGrab) {
      this.brakeIsGrab = false;
      this.input.touchNacHeld = false;
      this.input.touchSuperHeld = false;
    }
  }

  private triggerGliderBarrelRoll(): void {
    const rollLeft = this.input.touchSteerAxis < -0.1;
    this.input.touchNacHeld = rollLeft;
    this.input.touchSuperHeld = !rollLeft;
    this.vibrate(12);
    window.clearTimeout(this.gliderRollReleaseTimer);
    this.gliderRollReleaseTimer = window.setTimeout(() => {
      this.input.touchNacHeld = false;
      this.input.touchSuperHeld = false;
    }, 120);
  }

  /** The glider flies on both axes of the pad; so does a bike in the air once tricks are manual. */
  private get padIsStick(): boolean {
    return this.isGlider || (!this.autoTricks && !this.grounded);
  }

  private placePad(): void {
    const zone = this.steerZone.getBoundingClientRect();
    this.steerPad.style.transform = `translate3d(${(this.anchorX - zone.left).toFixed(1)}px, ${(this.anchorY - zone.top).toFixed(1)}px, 0)`;
  }

  private steerFromPoint(clientX: number, clientY: number): void {
    const reach = this.steerThrow;
    let dx = clientX - this.anchorX;
    let dy = clientY - this.anchorY;
    const stick = this.padIsStick;

    // Dragged past full lock, the anchor comes along: the way back to centre is never longer than one throw
    const over = (stick ? Math.hypot(dx, dy) : Math.abs(dx)) - reach * STEER_FOLLOW;
    if (over > 0) {
      const len = stick ? Math.hypot(dx, dy) : Math.abs(dx);
      this.anchorX += (dx / len) * over;
      if (stick) this.anchorY += (dy / len) * over;
      dx = clientX - this.anchorX;
      dy = clientY - this.anchorY;
      this.placePad();
    }

    const nx = THREE.MathUtils.clamp(dx / reach, -1, 1);
    const ny = THREE.MathUtils.clamp(dy / reach, -1, 1);
    const curve = this.input.touchLineHold && !this.isGlider ? STEER_CURVE_HOLD : STEER_CURVE_RAW;
    const steer = shapeAxis(nx, curve);
    // Tilt owns the bank axis in the glider; the thumb only pitches
    const tiltBanks = this.isGlider && this.liveStyle === 'tilt';
    if (!tiltBanks) this.input.touchSteerAxis = steer;

    if (this.isGlider) {
      // Pull down to climb, push up to dive
      this.input.touchPitchAxis = shapeAxis(ny, STEER_CURVE_RAW);
    } else {
      this.input.touchPitchAxis = 0;
      const flips = !this.autoTricks && !this.grounded;
      this.input.touchAirFrontflip = flips && ny < -FLIP_PUSH;
      this.input.touchAirBackflip = flips && ny > FLIP_PUSH;
    }

    const knobX = nx * reach;
    const knobY = stick ? ny * reach : 0;
    this.steerKnob.style.transform = `translate3d(${knobX.toFixed(1)}px, ${knobY.toFixed(1)}px, 0)`;
    this.steerFill.style.transform = `scaleX(${tiltBanks ? 0 : nx.toFixed(3)})`;
    if (!tiltBanks) this.noteSteer(steer);
  }

  private pressArrow(clientX: number): void {
    const dir = clientX < this.arrowMidX ? -1 : 1;
    if (dir !== this.arrowTarget) {
      this.arrowTarget = dir;
      this.arrowHeldFor = 0;
    }
  }

  private noteSteer(steer: number): void {
    const aria = Math.round(steer * 100);
    if (aria !== this.prevSteerAria) {
      this.prevSteerAria = aria;
      this.steerZone.setAttribute('aria-valuenow', `${aria}`);
    }
  }

  private releaseSteer(): void {
    this.steerPointerId = null;
    this.arrowTarget = 0;
    this.arrowHeldFor = 0;
    if (!(this.liveStyle === 'tilt' && this.isGlider)) {
      this.input.touchSteerAxis = this.liveStyle === 'arrows' ? this.arrowAxis : 0;
    }
    this.input.touchPitchAxis = 0;
    this.input.touchAirFrontflip = false;
    this.input.touchAirBackflip = false;
    this.steerZone.classList.remove('active');
    this.steerKnob.style.transform = 'translate3d(0px, 0px, 0)';
    this.steerFill.style.transform = 'scaleX(0)';
    this.noteSteer(0);
  }

  private syncFireState(justStarted: boolean): void {
    const pressed = this.firePadPointerId !== null || this.canvasAimPointerId !== null;
    const firing = pressed || this.autoFiring;
    if (justStarted && !this.input.touchFireHeld) {
      this.input.touchFireJustPressed = true;
    }
    this.input.touchFireHeld = firing;
    if (firing) this.idleSinceFire = 0;
  }

  resetAllPointers(): void {
    this.releaseSteer();
    this.arrowAxis = 0;
    this.gasPointerId = null;
    this.gasVisiting = null;
    this.brakePointers.clear();
    this.jumpPointers.clear();
    this.jumpIsWhip = false;
    this.brakeIsGrab = false;
    this.gliderBoostActive = false;
    window.clearTimeout(this.gliderBoostTimer);
    window.clearTimeout(this.gliderRollReleaseTimer);
    this.firePadPointerId = null;
    this.firePadDragging = false;
    this.canvasAimPointerId = null;
    this.autoFiring = false;
    this.lockedFor = 0;
    this.idleSinceFire = 0;
    this.gasBtn.classList.remove('pressed');
    this.brakeBtn.classList.remove('pressed');
    this.jumpBtn.classList.remove('pressed');
    this.fireBtn.classList.remove('pressed');
    this.input.clearTouchInputs();
  }

  private beginCoach(): void {
    // A ride starts with the phone as held: that is the level
    this.tilt.recenter();
    this.coachActive = this.input.isTouchActive && this.coachRides < COACH_RIDES;
    this.coachSteerDone = false;
    this.coachActDone = false;
    this.coachSteerUsed = 0;
    this.coachTime = 0;
    this.coach.classList.toggle('hidden', !this.coachActive);
    this.coachSteer.classList.remove('done');
    this.coachAct.classList.remove('done');
    if (!this.coachActive) return;
    this.coachRides++;
    try {
      window.localStorage.setItem(COACH_KEY, `${this.coachRides}`);
    } catch {
      // ignore storage errors
    }
  }

  private updateCoach(dt: number): void {
    if (!this.coachActive) return;
    this.coachTime += dt;
    if (Math.abs(this.input.touchSteerAxis) > 0.25) this.coachSteerUsed += dt;
    if (this.coachSteerUsed > 0.6) this.coachSteerDone = true;
    // Nobody reads a tip for longer than this; it goes even if the thumb never did the thing
    const timedOut = this.coachTime > 14;
    // Never cover the view while the bike is in the air
    const hold = this.airborne;
    this.coachSteer.classList.toggle('done', this.coachSteerDone || timedOut || hold);
    this.coachAct.classList.toggle('done', this.coachActDone || timedOut || hold);
    if ((this.coachSteerDone && this.coachActDone && this.coachTime > 2) || this.coachTime > 15) {
      this.coachActive = false;
      this.coach.classList.add('hidden');
    }
  }

  update(
    dt: number,
    grounded: boolean,
    preload: number,
    ammo: number,
    maxAmmo: number,
    isReloading: boolean,
    reloadProgress: number,
    aimLocked: boolean
  ): void {
    this.grounded = grounded;
    this.syncVisibility();
    if (!this.input.isTouchActive || this.phase !== 'playing') return;

    this.syncLiveStyle();
    const manualGas = !this.isGlider && !this.input.autoThrottle;
    if (manualGas !== this.prevManualGas) {
      this.prevManualGas = manualGas;
      this.root.classList.toggle('manual-gas', manualGas);
      if (!manualGas && this.gasPointerId !== null) {
        const id = this.gasPointerId;
        this.liftJump(id);
        this.liftBrake(id);
        this.releaseGas();
      }
      this.syncLabels();
    }

    const airborne = this.airborne;
    if (airborne !== this.prevAirborne) {
      this.prevAirborne = airborne;
      this.root.classList.toggle('is-airborne', airborne);
      this.steerPad.classList.toggle('is-stick', this.padIsStick);
      this.syncLabels();
      if (!airborne) {
        // Back on the ground a held GRAB or WHIP is a brake or a jump again only after a fresh press
        this.input.touchAirFrontflip = false;
        this.input.touchAirBackflip = false;
        if (this.jumpIsWhip) {
          this.jumpIsWhip = false;
          this.input.touchWhipHeld = false;
        }
        if (this.brakeIsGrab) {
          this.brakeIsGrab = false;
          this.input.touchNacHeld = false;
          this.input.touchSuperHeld = false;
        }
      }
    }

    // Steering that isn't a dragged thumb is worked out here, once a frame
    if (this.liveStyle === 'tilt') {
      this.tilt.update(dt, this.input.controlSensitivity);
      this.input.touchSteerAxis = this.tilt.axis;
      const x = `${(this.tilt.axis * 50).toFixed(1)}%`;
      if (x !== this.prevTiltX) {
        this.prevTiltX = x;
        this.tiltDot.style.left = `calc(50% + ${x})`;
      }
      this.noteSteer(this.tilt.axis);
    } else if (this.liveStyle === 'arrows') {
      let goal = 0;
      if (this.arrowTarget !== 0) {
        this.arrowHeldFor += dt;
        const build = Math.min(1, this.arrowHeldFor / ARROW_BUILD_TIME);
        goal = this.arrowTarget * (ARROW_TAP + (1 - ARROW_TAP) * build);
      }
      const maxStep = dt / (goal !== 0 ? ARROW_ATTACK_TIME : ARROW_RELEASE_TIME);
      this.arrowAxis += THREE.MathUtils.clamp(goal - this.arrowAxis, -maxStep, maxStep);
      this.input.touchSteerAxis = this.arrowAxis;
      if (this.arrowTarget !== this.prevArrowDir) {
        this.prevArrowDir = this.arrowTarget;
        this.arrowLeft.classList.toggle('pressed', this.arrowTarget < 0);
        this.arrowRight.classList.toggle('pressed', this.arrowTarget > 0);
      }
      this.noteSteer(this.arrowAxis);
    }

    // Auto fire: the pistol goes off by itself once the sight has settled on a target
    this.lockedFor = aimLocked ? this.lockedFor + dt : 0;
    const autoFiring = this.options.autoFire && this.lockedFor >= AUTO_FIRE_DELAY && !isReloading && ammo > 0;
    if (autoFiring !== this.autoFiring) {
      this.autoFiring = autoFiring;
      this.syncFireState(autoFiring);
    }

    // Reloading needs no button: a quick top-up in the air, or a quiet moment between fights
    if (ammo < this.lastObservedAmmo || this.input.touchFireHeld || isReloading) {
      this.idleSinceFire = 0;
    } else if (ammo < maxAmmo) {
      this.idleSinceFire += dt;
      const airborneTopOff =
        !this.isGlider && !grounded && ammo <= Math.ceil(maxAmmo * 0.65) && this.idleSinceFire >= 0.35;
      const idleTopOff = this.idleSinceFire >= 2.2;
      if (airborneTopOff || idleTopOff) {
        this.input.touchReloadJustPressed = true;
        this.idleSinceFire = 0;
      }
    }
    if (ammo === 0 && !isReloading && !this.input.touchFireHeld) {
      this.input.touchReloadJustPressed = true;
    }
    this.lastObservedAmmo = ammo;

    this.updateCoach(dt);

    // Jump ring fills as the pop loads
    const clampedPreload = THREE.MathUtils.clamp(preload, 0, 1);
    const preloadDash = `${(RING_CIRCUMFERENCE * (1 - clampedPreload)).toFixed(1)}`;
    if (preloadDash !== this.prevPreloadDash) {
      this.prevPreloadDash = preloadDash;
      this.preloadRing.style.strokeDashoffset = preloadDash;
    }
    const preloadReady = clampedPreload > 0.97;
    if (preloadReady !== this.prevPreloadReady) {
      this.prevPreloadReady = preloadReady;
      this.jumpBtn.classList.toggle('is-loaded', preloadReady);
    }

    // Ammo ring doubles as the reload timer
    const ammoFrac = isReloading
      ? THREE.MathUtils.clamp(reloadProgress, 0, 1)
      : maxAmmo > 0
        ? THREE.MathUtils.clamp(ammo / maxAmmo, 0, 1)
        : 0;
    const ammoDash = `${(RING_CIRCUMFERENCE * (1 - ammoFrac)).toFixed(1)}`;
    if (ammoDash !== this.prevAmmoDash) {
      this.prevAmmoDash = ammoDash;
      this.ammoRing.style.strokeDashoffset = ammoDash;
    }

    const ammoStr = isReloading ? '••' : `${ammo}`;
    if (ammoStr !== this.prevAmmoStr) {
      this.prevAmmoStr = ammoStr;
      this.ammoCountEl.textContent = ammoStr;
    }

    if (isReloading !== this.prevReloading) {
      this.prevReloading = isReloading;
      this.fireBtn.classList.toggle('is-reloading', isReloading);
      this.fireLabel.textContent = isReloading ? 'RELOAD' : this.options.autoFire ? 'AUTO' : 'FIRE';
    }

    const isLow = !isReloading && ammo <= 2;
    if (isLow !== this.prevAmmoLow) {
      this.prevAmmoLow = isLow;
      this.fireBtn.classList.toggle('ammo-low', isLow);
    }

    if (aimLocked !== this.prevAimLocked) {
      this.prevAimLocked = aimLocked;
      this.fireBtn.classList.toggle('target-locked', aimLocked);
    }
  }
}

/** A slid thumb counts as on a button a little past its edge, like a direct press does. */
const SLIDE_SLOP = 8;

function within(rect: DOMRect | null, x: number, y: number): boolean {
  return (
    rect !== null &&
    x >= rect.left - SLIDE_SLOP &&
    x <= rect.right + SLIDE_SLOP &&
    y >= rect.top - SLIDE_SLOP &&
    y <= rect.bottom + SLIDE_SLOP
  );
}

/** Deadzone, then a power curve, keeping the sign. `n` and the result are in [-1, 1]. */
function shapeAxis(n: number, curve: number): number {
  const a = Math.abs(n);
  if (a <= STEER_DEADZONE) return 0;
  return Math.sign(n) * Math.pow((a - STEER_DEADZONE) / (1 - STEER_DEADZONE), curve);
}
