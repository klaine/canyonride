import * as THREE from 'three';
import { InputManager } from '../core/InputManager';
import { GamePhase } from './HUDController';

const STICK_VISUAL_RADIUS = 48;
/** Generous horizontal thumb throw (px) so fine ledge carving has wide physical travel and never feels twitchy. */
const STICK_STEER_RADIUS = 76;
const STICK_VERTICAL_RADIUS = 62;
const STICK_DEADZONE = 0.12;
const STICK_PITCH_DEADZONE = 0.14;
/** Calm baseline touch steering caps (paired with quadratic precision curve so small thumb moves stay silky). */
const BIKE_STEER_MAX = 0.64;
const GLIDER_STEER_MAX = 0.78;
const GLIDER_PITCH_MAX = 0.74;
const AIM_FINGER_OFFSET_Y = -22;
const FIRE_PAD_SENSITIVITY = 1.45;
/** A thumb holding SHOOT always wobbles; it only overrides auto-aim once dragged past this threshold (px). */
const FIRE_PAD_SLOP = 16;
const RING_CIRCUMFERENCE = 213.6; // 2 * PI * 34
const GLIDER_HOLD_BOOST_MS = 175;

/**
 * Simple Single-Thumb + 2-Button virtual controls for phones & tablets:
 * 1. Left Floating Thumbstick (full lower-left half):
 *    - Bike (Auto-Throttle ON by default): smooth analog left/right carving + pull down to brake/slide.
 *    - Glider: smooth analog bank left/right + push up to dive / pull down to climb.
 * 2. Right 2-Button Thumb Cluster:
 *    - JUMP (Bike) / BOOST·ROLL (Glider): Hold to preload suspension & release to pop (or air stunt);
 *      in Glider mode, hold to speed-tuck boost or quick-tap for a 360° barrel roll.
 *    - SHOOT: Auto-aim fire with integrated circular ammo/reload ring, optional drag-to-aim,
 *      and smart idle/airborne auto-reload (zero extra buttons).
 * 3. Direct Open-Viewport Touch-to-Aim: optional tap/drag on the open canyon view to focus a specific target.
 */
export class TouchControls {
  private readonly input: InputManager;
  private readonly canvas: HTMLCanvasElement;

  private readonly root = document.getElementById('touch-controls')!;
  private readonly stickZone = document.getElementById('touch-stick-zone')!;
  private readonly stickBase = document.getElementById('touch-stick-base')!;
  private readonly stickKnob = document.getElementById('touch-stick-knob')!;

  private readonly jumpBtn = document.getElementById('touch-jump-btn')!;
  private readonly jumpLabel = document.getElementById('touch-jump-label')!;
  private readonly jumpSubLabel = document.getElementById('touch-jump-sub');
  private readonly preloadRing = document.getElementById('touch-preload-ring') as unknown as SVGCircleElement;

  private readonly fireBtn = document.getElementById('touch-fire-btn')!;
  private readonly fireLabel = document.getElementById('touch-fire-label');
  private readonly ammoCountEl = document.getElementById('touch-ammo-count')!;
  private readonly ammoRing = document.getElementById('touch-ammo-ring') as unknown as SVGCircleElement;

  private phase: GamePhase = 'title';
  private isGlider = false;
  private grounded = true;

  // Independent multi-pointer tracking
  private stickPointerId: number | null = null;
  private stickOriginX = 0;
  private stickOriginY = 0;
  private rawSteerTarget = 0;
  private rawPitchTarget = 0;

  private readonly jumpPointers = new Set<number>();
  private jumpStartedAirborne = false;
  private gliderBoostDownMs = 0;
  private gliderBoostTimer = 0;
  private gliderBoostActive = false;
  private gliderRollReleaseTimer = 0;

  private firePadPointerId: number | null = null;
  private firePadLastX = 0;
  private firePadLastY = 0;
  private firePadDragging = false;
  private canvasAimPointerId: number | null = null;

  // Smart auto-reload tracking (keeps cylinder topped off between fights without a 3rd Reload button)
  private idleSinceFire = 0;
  private lastObservedAmmo = 8;

  // Dirty-checked UI cache (zero redundant DOM writes at 60-120Hz)
  private prevVisible: boolean | null = null;
  private prevAirborne: boolean | null = null;
  private prevBraking = false;
  private prevPreloadDash = '';
  private prevAmmoDash = '';
  private prevAmmoStr = '';
  private prevAmmoLow: boolean | null = null;
  private prevReloading: boolean | null = null;
  private prevAimLocked: boolean | null = null;

  constructor(input: InputManager, canvas: HTMLCanvasElement) {
    this.input = input;
    this.canvas = canvas;
    this.bindPointerEvents();
  }

  setGliderMode(isGlider: boolean): void {
    if (this.isGlider === isGlider) return;
    this.isGlider = isGlider;
    this.prevAirborne = null;
    this.resetAllPointers();
    this.syncJumpButtonLabels(this.isGlider || !this.grounded);
  }

  setPhase(phase: GamePhase): void {
    this.phase = phase;
    if (phase !== 'playing') {
      this.resetAllPointers();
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

  private syncJumpButtonLabels(airborne: boolean): void {
    if (this.isGlider) {
      this.jumpLabel.textContent = 'BOOST';
      if (this.jumpSubLabel) this.jumpSubLabel.textContent = 'TAP ROLL';
    } else if (airborne) {
      this.jumpLabel.textContent = 'STUNT';
      if (this.jumpSubLabel) this.jumpSubLabel.textContent = 'HOLD';
    } else {
      this.jumpLabel.textContent = 'JUMP';
      if (this.jumpSubLabel) this.jumpSubLabel.textContent = 'HOLD';
    }
  }

  private onTouchOrPenEvent(e: PointerEvent): void {
    if (e.pointerType === 'touch' || e.pointerType === 'pen') {
      this.input.markTouchActive();
      this.syncVisibility();
    }
  }

  private vibrate(ms: number): void {
    try {
      if (typeof navigator.vibrate === 'function') {
        navigator.vibrate(ms);
      }
    } catch {
      // ignore unsupported vibration contexts
    }
  }

  private bindPointerEvents(): void {
    this.root.addEventListener('contextmenu', (e) => e.preventDefault());

    // 1. Left Floating Single-Thumb Analog Stick
    this.stickZone.addEventListener('pointerdown', (e) => {
      if (this.phase !== 'playing') return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      this.onTouchOrPenEvent(e);
      if (this.stickPointerId !== null) return;

      this.stickPointerId = e.pointerId;
      const zoneRect = this.stickZone.getBoundingClientRect();
      const pad = 60;
      this.stickOriginX = THREE.MathUtils.clamp(
        e.clientX,
        zoneRect.left + pad,
        Math.max(zoneRect.left + pad, zoneRect.right - pad)
      );
      this.stickOriginY = THREE.MathUtils.clamp(
        e.clientY,
        zoneRect.top + pad,
        Math.max(zoneRect.top + pad, zoneRect.bottom - pad)
      );
      this.stickBase.style.left = `${this.stickOriginX - zoneRect.left}px`;
      this.stickBase.style.top = `${this.stickOriginY - zoneRect.top}px`;
      this.stickBase.classList.add('active');
      this.updateStickFromPoint(e.clientX, e.clientY);
    });

    // 2. Button 1 — JUMP (Preload/Pop or Air Stunt) / BOOST·ROLL (Glider)
    this.jumpBtn.addEventListener('pointerdown', (e) => {
      if (this.phase !== 'playing') return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      this.onTouchOrPenEvent(e);
      const wasEmpty = this.jumpPointers.size === 0;
      this.jumpPointers.add(e.pointerId);
      if (!wasEmpty) return;

      this.jumpBtn.classList.add('pressed');
      this.vibrate(8);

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
      } else {
        this.jumpStartedAirborne = !this.grounded;
        if (this.jumpStartedAirborne) {
          this.input.touchWhipHeld = true;
        } else if (!this.input.touchJumpHeld) {
          this.input.markTouchJumpPressed();
        }
      }
    });

    // 3. Button 2 — SHOOT (Auto-Aim Fire + Optional Drag-to-Aim)
    this.fireBtn.addEventListener('pointerdown', (e) => {
      if (this.phase !== 'playing') return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      this.onTouchOrPenEvent(e);
      if (this.firePadPointerId === null) {
        this.firePadPointerId = e.pointerId;
        this.firePadLastX = e.clientX;
        this.firePadLastY = e.clientY;
        this.firePadDragging = false;
      }
      this.fireBtn.classList.add('pressed');
      this.syncFireState(true);
    });

    // 4. Direct Open-Viewport Touch-to-Aim & Fire (optional precision pick on right/upper screen)
    this.canvas.addEventListener('pointerdown', (e) => {
      if (this.phase !== 'playing') return;
      if (e.pointerType === 'mouse') return;
      e.preventDefault();
      this.onTouchOrPenEvent(e);
      if (this.canvasAimPointerId !== null) return;
      this.canvasAimPointerId = e.pointerId;
      this.input.setAimScreenPosition(e.clientX, e.clientY + AIM_FINGER_OFFSET_Y);
      this.syncFireState(true);
    });

    // 5. Global PointerMove & PointerUp / PointerCancel
    window.addEventListener('pointermove', (e) => {
      if (this.phase !== 'playing') return;
      if (e.pointerType === 'touch' || e.pointerType === 'pen') {
        this.input.recordTouchTimestamp();
      }

      if (e.pointerId === this.stickPointerId) {
        this.updateStickFromPoint(e.clientX, e.clientY);
      } else if (e.pointerId === this.firePadPointerId) {
        const moved = Math.hypot(e.clientX - this.firePadLastX, e.clientY - this.firePadLastY);
        if (!this.firePadDragging && moved < FIRE_PAD_SLOP) return;
        if (!this.firePadDragging) {
          this.firePadDragging = true;
          this.firePadLastX = e.clientX;
          this.firePadLastY = e.clientY;
          return;
        }
        const dx = (e.clientX - this.firePadLastX) * FIRE_PAD_SENSITIVITY;
        const dy = (e.clientY - this.firePadLastY) * FIRE_PAD_SENSITIVITY;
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

      if (id === this.stickPointerId) {
        this.releaseStick();
      }

      if (this.jumpPointers.delete(id) && this.jumpPointers.size === 0) {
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
          if (this.input.touchJumpHeld) {
            this.input.markTouchJumpReleased();
          }
          if (this.jumpStartedAirborne) {
            this.input.touchWhipHeld = false;
            this.jumpStartedAirborne = false;
          }
        }
      }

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

  private updateStickFromPoint(clientX: number, clientY: number): void {
    let rawDx = clientX - this.stickOriginX;
    let rawDy = clientY - this.stickOriginY;
    let dist = Math.hypot(rawDx, rawDy);

    // Gentle floating-origin follow only after exceeding full steering throw
    const followLimit = STICK_STEER_RADIUS * 1.28;
    if (dist > followLimit) {
      const excess = dist - followLimit;
      const ux = rawDx / dist;
      const uy = rawDy / dist;
      const zoneRect = this.stickZone.getBoundingClientRect();
      const pad = 56;
      this.stickOriginX = THREE.MathUtils.clamp(
        this.stickOriginX + ux * excess,
        zoneRect.left + pad,
        Math.max(zoneRect.left + pad, zoneRect.right - pad)
      );
      this.stickOriginY = THREE.MathUtils.clamp(
        this.stickOriginY + uy * excess,
        zoneRect.top + pad,
        Math.max(zoneRect.top + pad, zoneRect.bottom - pad)
      );
      this.stickBase.style.left = `${this.stickOriginX - zoneRect.left}px`;
      this.stickBase.style.top = `${this.stickOriginY - zoneRect.top}px`;
      rawDx = clientX - this.stickOriginX;
      rawDy = clientY - this.stickOriginY;
      dist = Math.hypot(rawDx, rawDy);
    }

    // Visual knob travels proportionally inside the ring while full lock uses the wider STICK_STEER_RADIUS
    const visualDist = Math.min(STICK_VISUAL_RADIUS, (dist / STICK_STEER_RADIUS) * STICK_VISUAL_RADIUS);
    const angle = dist > 1e-4 ? Math.atan2(rawDy, rawDx) : 0;
    const visualDx = Math.cos(angle) * visualDist;
    const visualDy = Math.sin(angle) * visualDist;
    this.stickKnob.style.transform = `translate3d(${visualDx.toFixed(1)}px, ${visualDy.toFixed(1)}px, 0)`;

    const nx = THREE.MathUtils.clamp(rawDx / STICK_STEER_RADIUS, -1, 1);
    const ny = THREE.MathUtils.clamp(rawDy / STICK_VERTICAL_RADIUS, -1, 1);

    // Calm quadratic precision curve + reduced baseline sensitivity:
    // small thumb nudges give gentle ledge trims; full thumb throw still carves every tight hairpin.
    const absX = Math.abs(nx);
    let steer = 0;
    if (absX > STICK_DEADZONE) {
      const norm = (absX - STICK_DEADZONE) / (1 - STICK_DEADZONE);
      if (this.isGlider) {
        steer = Math.sign(nx) * Math.pow(norm, 1.8) * GLIDER_STEER_MAX;
      } else {
        steer = Math.sign(nx) * Math.pow(norm, 2.0) * BIKE_STEER_MAX;
      }
    }
    this.rawSteerTarget = steer;

    // Smooth vertical pitch axis for Glider Flight (+1 climb on pull-down, -1 dive on push-up)
    const absY = Math.abs(ny);
    let pitch = 0;
    if (absY > STICK_PITCH_DEADZONE) {
      const normY = (absY - STICK_PITCH_DEADZONE) / (1 - STICK_PITCH_DEADZONE);
      pitch = Math.sign(ny) * Math.pow(normY, 1.6) * GLIDER_PITCH_MAX;
    }
    this.rawPitchTarget = pitch;

    // Bike: Auto-Throttle handles forward speed; pulling down smoothly brakes/drifts (pushing up works if auto-gas is OFF)
    const isBraking = ny > 0.30;
    this.input.touchThrottle = ny < -0.24;
    this.input.touchBrake = isBraking;
    this.input.touchAirFrontflip = ny < -0.48;
    this.input.touchAirBackflip = ny > 0.44;

    const showBrakeVisual = !this.isGlider && isBraking;
    if (showBrakeVisual !== this.prevBraking) {
      this.prevBraking = showBrakeVisual;
      this.stickBase.classList.toggle('is-braking', showBrakeVisual);
    }
  }

  private releaseStick(): void {
    this.stickPointerId = null;
    this.rawSteerTarget = 0;
    this.rawPitchTarget = 0;
    this.input.touchSteerAxis = 0;
    this.input.touchPitchAxis = 0;
    this.input.touchThrottle = false;
    this.input.touchBrake = false;
    this.input.touchAirFrontflip = false;
    this.input.touchAirBackflip = false;
    this.stickBase.classList.remove('active', 'is-braking');
    this.prevBraking = false;
    this.stickBase.style.left = '';
    this.stickBase.style.top = '';
    this.stickKnob.style.transform = 'translate3d(0px, 0px, 0)';
  }

  private syncFireState(justStarted: boolean): void {
    const anyFiring = this.firePadPointerId !== null || this.canvasAimPointerId !== null;
    if (justStarted && !this.input.touchFireHeld) {
      this.input.touchFireJustPressed = true;
    }
    this.input.touchFireHeld = anyFiring;
    if (anyFiring) {
      this.idleSinceFire = 0;
    }
  }

  resetAllPointers(): void {
    this.releaseStick();
    this.jumpPointers.clear();
    this.jumpStartedAirborne = false;
    this.gliderBoostActive = false;
    window.clearTimeout(this.gliderBoostTimer);
    window.clearTimeout(this.gliderRollReleaseTimer);
    this.firePadPointerId = null;
    this.firePadDragging = false;
    this.canvasAimPointerId = null;
    this.idleSinceFire = 0;
    this.jumpBtn.classList.remove('pressed');
    this.fireBtn.classList.remove('pressed');
    this.input.clearTouchInputs();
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

    // Smooth touch digitizer jitter on steer/pitch while preserving instant snap-to-zero on thumb release
    if (this.stickPointerId !== null) {
      const steerAlpha = 1 - Math.exp(-15 * dt);
      this.input.touchSteerAxis += (this.rawSteerTarget - this.input.touchSteerAxis) * steerAlpha;
      this.input.touchPitchAxis += (this.rawPitchTarget - this.input.touchPitchAxis) * steerAlpha;
    }

    const airborne = this.isGlider || !grounded;
    if (airborne !== this.prevAirborne) {
      this.prevAirborne = airborne;
      this.root.classList.toggle('is-airborne', airborne);
      this.syncJumpButtonLabels(airborne);
    }

    // Smart zero-button auto-reload on touch: fast airborne trick reload or quiet idle top-off between fights
    if (ammo < this.lastObservedAmmo || this.input.touchFireHeld || isReloading) {
      this.idleSinceFire = 0;
    } else if (ammo < maxAmmo) {
      this.idleSinceFire += dt;
      const airborneTopOff = !this.isGlider && !grounded && ammo <= Math.ceil(maxAmmo * 0.65) && this.idleSinceFire >= 0.35;
      const idleTopOff = this.idleSinceFire >= 2.2;
      if (airborneTopOff || idleTopOff) {
        this.input.touchReloadJustPressed = true;
        this.idleSinceFire = 0;
      }
    }
    this.lastObservedAmmo = ammo;

    // 1. Preload / Boost circular ring around JUMP button
    const clampedPreload = THREE.MathUtils.clamp(preload, 0, 1);
    const preloadDash = `${(RING_CIRCUMFERENCE * (1 - clampedPreload)).toFixed(1)}`;
    if (preloadDash !== this.prevPreloadDash) {
      this.prevPreloadDash = preloadDash;
      this.preloadRing.style.strokeDashoffset = preloadDash;
    }

    // 2. Ammo / Reload circular ring around SHOOT button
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
      if (this.fireLabel) {
        this.fireLabel.textContent = isReloading ? 'RELOAD' : 'SHOOT';
      }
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
