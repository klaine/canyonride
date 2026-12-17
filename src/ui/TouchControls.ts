import * as THREE from 'three';
import { InputManager } from '../core/InputManager';
import { GamePhase } from './HUDController';

type StuntKind = 'whip' | 'nac' | 'super';

const STICK_MAX_RADIUS = 52;
const STICK_DEADZONE = 0.10;
const AIM_FINGER_OFFSET_Y = -20;
const FIRE_PAD_SENSITIVITY = 1.5;
/** A thumb holding FIRE always wobbles; it only starts aiming once it has moved this far (px). */
const FIRE_PAD_SLOP = 14;
const PRELOAD_RING_CIRCUMFERENCE = 213.6; // 2 * PI * 34

/**
 * Multi-touch & pointer virtual controls for phones, tablets, and 2-in-1 devices:
 * 1. Floating-origin Left Analog Stick: smooth proportional carving [-1..1] + throttle/brake + air flips/spins.
 * 2. Right Ergonomic Thumb Cluster:
 *    - Hold-to-Preload / Release-to-Pop JUMP button with live circular suspension preload ring.
 *    - Dual-mode FIRE pad (tap/hold to fire + drag thumb to slew crosshair smoothly).
 *    - RELOAD button with live ammo counter & mid-air TRICK RELOAD highlight.
 *    - Slide-capable Airborne Stunt Arc (WHIP, NAC, SUPER) that illuminates in mid-air.
 * 3. Direct 3D Viewport Touch-to-Aim & Shoot: tap or drag anywhere on the open canyon view to aim & fire.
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
  private readonly jumpSubLabel = this.jumpBtn.querySelector('small');
  private readonly preloadRing = document.getElementById('touch-preload-ring') as unknown as SVGCircleElement;

  private readonly fireBtn = document.getElementById('touch-fire-btn')!;
  private readonly reloadBtn = document.getElementById('touch-reload-btn')!;
  private readonly reloadAmmoBadge = document.getElementById('touch-reload-ammo')!;
  private readonly reloadSubLabel = document.getElementById('touch-reload-sub')!;

  private readonly whipBtn = document.getElementById('touch-whip-btn')!;
  private readonly nacBtn = document.getElementById('touch-nac-btn')!;
  private readonly superBtn = document.getElementById('touch-super-btn')!;

  private phase: GamePhase = 'title';
  private isGlider = false;
  private readonly stickHintUp = this.stickBase.querySelector('.stick-up');
  private readonly stickHintDown = this.stickBase.querySelector('.stick-down');

  // Independent multi-pointer identifier tracking (supports simultaneous thumbs + stylus + ?touch=1 testing)
  private stickPointerId: number | null = null;
  private stickOriginX = 0;
  private stickOriginY = 0;

  private readonly jumpPointers = new Set<number>();
  private firePadPointerId: number | null = null;
  private firePadLastX = 0;
  private firePadLastY = 0;
  private firePadDragging = false;

  private canvasAimPointerId: number | null = null;

  // Map pointerId -> currently active stunt button (supports sliding across WHIP -> NAC -> SUPER!)
  private readonly stuntPointers = new Map<number, StuntKind>();

  // Dirty-checked UI cache (zero redundant DOM writes at 60-120Hz)
  private prevVisible: boolean | null = null;
  private prevAirborne: boolean | null = null;
  private prevPreloadDash = '';
  private prevAmmoStr = '';
  private prevReloadLow: boolean | null = null;
  private prevTrickReloadReady: boolean | null = null;
  private prevDirUp = false;
  private prevDirDown = false;
  private prevDirLeft = false;
  private prevDirRight = false;

  constructor(input: InputManager, canvas: HTMLCanvasElement) {
    this.input = input;
    this.canvas = canvas;
    this.bindPointerEvents();
  }

  setGliderMode(isGlider: boolean): void {
    if (this.isGlider === isGlider) return;
    this.isGlider = isGlider;
    this.prevAirborne = null;
    if (this.stickHintUp) this.stickHintUp.textContent = isGlider ? '▲ DIVE' : '▲ GAS / FLIP';
    if (this.stickHintDown) this.stickHintDown.textContent = isGlider ? '▼ CLIMB' : '▼ BRK / FLIP';
    const whipSpan = this.whipBtn.querySelector('span');
    const nacSpan = this.nacBtn.querySelector('span');
    const superSpan = this.superBtn.querySelector('span');
    if (whipSpan) whipSpan.textContent = isGlider ? 'TUCK' : 'WHIP';
    if (nacSpan) nacSpan.textContent = isGlider ? 'ROLL L' : 'NAC';
    if (superSpan) superSpan.textContent = isGlider ? 'ROLL R' : 'SUPER';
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
    // Suppress OS long-press context menu on touch pads
    this.root.addEventListener('contextmenu', (e) => e.preventDefault());

    // 1. Left Floating Analog Joystick
    this.stickZone.addEventListener('pointerdown', (e) => {
      if (this.phase !== 'playing') return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      this.onTouchOrPenEvent(e);
      if (this.stickPointerId !== null) return;

      this.stickPointerId = e.pointerId;
      const zoneRect = this.stickZone.getBoundingClientRect();
      const pad = 58;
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
      const relX = this.stickOriginX - zoneRect.left;
      const relY = this.stickOriginY - zoneRect.top;
      this.stickBase.style.left = `${relX}px`;
      this.stickBase.style.top = `${relY}px`;
      this.stickBase.classList.add('active');
      this.updateStickFromPoint(e.clientX, e.clientY);
    });

    // 2. POP / Preload Jump Button
    this.jumpBtn.addEventListener('pointerdown', (e) => {
      if (this.phase !== 'playing') return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      this.onTouchOrPenEvent(e);
      this.jumpPointers.add(e.pointerId);
      if (!this.input.touchJumpHeld) {
        this.input.markTouchJumpPressed();
        this.jumpBtn.classList.add('pressed');
        this.vibrate(8);
      }
    });

    // 3. FIRE + Drag-Aim Button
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

    // 4. RELOAD Button
    this.reloadBtn.addEventListener('pointerdown', (e) => {
      if (this.phase !== 'playing') return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      this.onTouchOrPenEvent(e);
      this.input.touchReloadJustPressed = true;
      this.reloadBtn.classList.add('pressed');
      this.vibrate(10);
      window.setTimeout(() => this.reloadBtn.classList.remove('pressed'), 140);
    });

    // 5. Airborne Stunt Arc (WHIP, NAC, SUPER — supports press & mid-air thumb slide across arc!)
    const bindStuntStart = (btn: HTMLElement, kind: StuntKind) => {
      btn.addEventListener('pointerdown', (e) => {
        if (this.phase !== 'playing') return;
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        this.onTouchOrPenEvent(e);
        this.stuntPointers.set(e.pointerId, kind);
        this.syncStuntButtons();
        this.vibrate(8);
      });
    };
    bindStuntStart(this.whipBtn, 'whip');
    bindStuntStart(this.nacBtn, 'nac');
    bindStuntStart(this.superBtn, 'super');

    // 6. Direct 3D Canyon Viewport Touch-to-Aim & Fire (touch/pen only; mouse handled by InputManager)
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

    // 7. Global PointerMove & PointerUp / PointerCancel (tracks every simultaneous finger independently)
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
          // Start from here, so crossing the threshold doesn't jerk the sight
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
      } else if (this.stuntPointers.has(e.pointerId)) {
        const hovered = document
          .elementFromPoint(e.clientX, e.clientY)
          ?.closest<HTMLElement>('[data-stunt-kind]');
        const hoveredKind = hovered?.dataset.stuntKind as StuntKind | undefined;
        if (hoveredKind && hoveredKind !== this.stuntPointers.get(e.pointerId)) {
          this.stuntPointers.set(e.pointerId, hoveredKind);
          this.syncStuntButtons();
          this.vibrate(6);
        }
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
        if (this.input.touchJumpHeld) {
          this.input.markTouchJumpReleased();
        }
        this.jumpBtn.classList.remove('pressed');
      }

      if (id === this.firePadPointerId) {
        this.firePadPointerId = null;
        this.fireBtn.classList.remove('pressed');
        this.syncFireState(false);
      }

      if (id === this.canvasAimPointerId) {
        this.canvasAimPointerId = null;
        this.syncFireState(false);
      }

      if (this.stuntPointers.delete(id)) {
        this.syncStuntButtons();
      }
    };

    window.addEventListener('pointerup', onPointerFinish);
    window.addEventListener('pointercancel', onPointerFinish);
  }

  private updateStickFromPoint(clientX: number, clientY: number): void {
    let rawDx = clientX - this.stickOriginX;
    let rawDy = clientY - this.stickOriginY;
    let dist = Math.hypot(rawDx, rawDy);
    // Gentle floating-origin follow when over-dragged so thumb stays centered around natural reach
    const followLimit = STICK_MAX_RADIUS * 1.35;
    if (dist > followLimit) {
      const excess = dist - followLimit;
      const ux = rawDx / dist;
      const uy = rawDy / dist;
      const zoneRect = this.stickZone.getBoundingClientRect();
      const pad = 54;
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
    const clampedDist = Math.min(STICK_MAX_RADIUS, dist);
    const angle = dist > 1e-4 ? Math.atan2(rawDy, rawDx) : 0;
    const visualDx = Math.cos(angle) * clampedDist;
    const visualDy = Math.sin(angle) * clampedDist;

    this.stickKnob.style.transform = `translate3d(${visualDx.toFixed(1)}px, ${visualDy.toFixed(1)}px, 0)`;

    const nx = THREE.MathUtils.clamp(rawDx / STICK_MAX_RADIUS, -1, 1);
    const ny = THREE.MathUtils.clamp(rawDy / STICK_MAX_RADIUS, -1, 1);

    // Smooth deadzone + gentle power curve so fine ledge/bridge steering feels silky & accurate
    const absX = Math.abs(nx);
    let steer = 0;
    if (absX > STICK_DEADZONE) {
      const norm = (absX - STICK_DEADZONE) / (1 - STICK_DEADZONE);
      steer = Math.sign(nx) * Math.pow(norm, 1.2);
    }
    this.input.touchSteerAxis = steer;

    // Ground throttle/brake vs deliberate airborne frontflip/backflip thresholds
    this.input.touchThrottle = ny < -0.18;
    this.input.touchBrake = ny > 0.24;
    this.input.touchAirFrontflip = ny < -0.40;
    this.input.touchAirBackflip = ny > 0.36;

    this.setStickDirIndicators(ny < -0.18, ny > 0.24, steer < -0.15, steer > 0.15);
  }

  private setStickDirIndicators(up: boolean, down: boolean, left: boolean, right: boolean): void {
    if (up !== this.prevDirUp) {
      this.prevDirUp = up;
      this.stickBase.classList.toggle('dir-up', up);
    }
    if (down !== this.prevDirDown) {
      this.prevDirDown = down;
      this.stickBase.classList.toggle('dir-down', down);
    }
    if (left !== this.prevDirLeft) {
      this.prevDirLeft = left;
      this.stickBase.classList.toggle('dir-left', left);
    }
    if (right !== this.prevDirRight) {
      this.prevDirRight = right;
      this.stickBase.classList.toggle('dir-right', right);
    }
  }

  private releaseStick(): void {
    this.stickPointerId = null;
    this.input.touchSteerAxis = 0;
    this.input.touchThrottle = false;
    this.input.touchBrake = false;
    this.input.touchAirFrontflip = false;
    this.input.touchAirBackflip = false;
    this.stickBase.classList.remove('active');
    this.stickBase.style.left = '';
    this.stickBase.style.top = '';
    this.stickKnob.style.transform = 'translate3d(0px, 0px, 0)';
    this.setStickDirIndicators(false, false, false, false);
  }

  private syncFireState(justStarted: boolean): void {
    const anyFiring = this.firePadPointerId !== null || this.canvasAimPointerId !== null;
    if (justStarted && !this.input.touchFireHeld) {
      this.input.touchFireJustPressed = true;
    }
    this.input.touchFireHeld = anyFiring;
  }

  private syncStuntButtons(): void {
    let whip = false;
    let nac = false;
    let sup = false;
    for (const kind of this.stuntPointers.values()) {
      if (kind === 'whip') whip = true;
      else if (kind === 'nac') nac = true;
      else if (kind === 'super') sup = true;
    }
    this.input.touchWhipHeld = whip;
    this.input.touchNacHeld = nac;
    this.input.touchSuperHeld = sup;
    this.whipBtn.classList.toggle('pressed', whip);
    this.nacBtn.classList.toggle('pressed', nac);
    this.superBtn.classList.toggle('pressed', sup);
  }

  resetAllPointers(): void {
    this.releaseStick();
    this.jumpPointers.clear();
    this.firePadPointerId = null;
    this.canvasAimPointerId = null;
    this.stuntPointers.clear();
    this.jumpBtn.classList.remove('pressed');
    this.fireBtn.classList.remove('pressed');
    this.reloadBtn.classList.remove('pressed');
    this.whipBtn.classList.remove('pressed');
    this.nacBtn.classList.remove('pressed');
    this.superBtn.classList.remove('pressed');
    this.input.clearTouchInputs();
  }

  update(
    grounded: boolean,
    preload: number,
    ammo: number,
    maxAmmo: number,
    isReloading: boolean
  ): void {
    this.syncVisibility();
    if (!this.input.isTouchActive || this.phase !== 'playing') return;

    const airborne = this.isGlider || !grounded;
    if (airborne !== this.prevAirborne) {
      this.prevAirborne = airborne;
      this.root.classList.toggle('is-airborne', airborne);
      if (this.isGlider) {
        this.jumpLabel.textContent = 'FLARE';
        if (this.jumpSubLabel) this.jumpSubLabel.textContent = 'BRAKE';
      } else {
        this.jumpLabel.textContent = airborne ? 'AIR' : 'POP';
        if (this.jumpSubLabel) {
          this.jumpSubLabel.textContent = airborne ? 'IN FLIGHT' : 'HOLD';
        }
      }
    }

    const clampedPreload = THREE.MathUtils.clamp(preload, 0, 1);
    const dashOffset = `${(PRELOAD_RING_CIRCUMFERENCE * (1 - clampedPreload)).toFixed(1)}`;
    if (dashOffset !== this.prevPreloadDash) {
      this.prevPreloadDash = dashOffset;
      this.preloadRing.style.strokeDashoffset = dashOffset;
    }

    const ammoStr = isReloading ? '••' : `${ammo}`;
    if (ammoStr !== this.prevAmmoStr) {
      this.prevAmmoStr = ammoStr;
      this.reloadAmmoBadge.textContent = ammoStr;
    }

    const isLow = !isReloading && ammo <= 2;
    if (isLow !== this.prevReloadLow) {
      this.prevReloadLow = isLow;
      this.reloadBtn.classList.toggle('ammo-low', isLow);
    }

    const trickReady = airborne && !isReloading && ammo < maxAmmo;
    if (trickReady !== this.prevTrickReloadReady) {
      this.prevTrickReloadReady = trickReady;
      this.reloadBtn.classList.toggle('trick-ready', trickReady);
      this.reloadSubLabel.textContent = trickReady ? 'TRICK' : 'RLD';
    }
  }
}
