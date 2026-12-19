import * as THREE from 'three';
import { InputManager } from '../core/InputManager';
import { GamePhase } from './HUDController';

const STICK_MAX_RADIUS = 52;
const STICK_DEADZONE = 0.10;
const STEER_BAR_DEADZONE = 0.06;
const STEER_BAR_PITCH_RADIUS = 54;
const AIM_FINGER_OFFSET_Y = -22;
const FIRE_PAD_SENSITIVITY = 1.45;
/** A thumb holding ATTACK always wobbles; it only overrides auto-aim once dragged past this threshold (px). */
const FIRE_PAD_SLOP = 16;
const RING_CIRCUMFERENCE = 213.6; // 2 * PI * 34
const GLIDER_HOLD_BOOST_MS = 175;

/**
 * Virtual Touch Controls for phones & tablets:
 * - Portrait (vertically held phone):
 *   1. Full-width thumb steering strip across the entire lower screen width (anchored cleanly
 *      wherever the holding hand's thumb lands, with edge-aware throw scaling & floating follow).
 *   2. Dedicated 3-button dock directly below steering: BRAKE (or FLARE in Glider), ATTACK, JUMP.
 * - Landscape (horizontally held phone/tablet):
 *   1. Left floating thumbstick (steering + pull-down brake / glider pitch).
 *   2. Right 2-button cluster (ATTACK + JUMP).
 * - Both orientations also support optional direct tap/drag on the upper 3D viewport to pick targets,
 *   plus zero-button smart auto-reload between fights.
 */
export class TouchControls {
  private readonly input: InputManager;
  private readonly canvas: HTMLCanvasElement;

  private readonly root = document.getElementById('touch-controls')!;
  private readonly stickZone = document.getElementById('touch-stick-zone')!;
  private readonly stickBase = document.getElementById('touch-stick-base')!;
  private readonly stickKnob = document.getElementById('touch-stick-knob')!;

  private readonly steerBar = document.getElementById('touch-steer-bar')!;
  private readonly steerTrack = document.getElementById('touch-steer-track')!;
  private readonly steerAnchor = document.getElementById('touch-steer-anchor')!;
  private readonly steerFill = document.getElementById('touch-steer-fill')!;
  private readonly steerHint = document.getElementById('touch-steer-hint')!;
  private readonly steerThumb = document.getElementById('touch-steer-thumb')!;

  private readonly brakeBtn = document.getElementById('touch-brake-btn')!;
  private readonly brakeLabel = document.getElementById('touch-brake-label')!;
  private readonly brakeSubLabel = document.getElementById('touch-brake-sub');

  private readonly jumpBtn = document.getElementById('touch-jump-btn')!;
  private readonly jumpLabel = document.getElementById('touch-jump-label')!;
  private readonly jumpSubLabel = document.getElementById('touch-jump-sub');
  private readonly preloadRing = document.getElementById('touch-preload-ring') as unknown as SVGCircleElement;
  private readonly preloadBar = document.getElementById('touch-preload-bar');

  private readonly fireBtn = document.getElementById('touch-fire-btn')!;
  private readonly fireLabel = document.getElementById('touch-fire-label');
  private readonly ammoCountEl = document.getElementById('touch-ammo-count')!;
  private readonly ammoRing = document.getElementById('touch-ammo-ring') as unknown as SVGCircleElement;
  private readonly ammoBar = document.getElementById('touch-ammo-bar');

  private phase: GamePhase = 'title';
  private isGlider = false;
  private grounded = true;
  private isPortrait = window.innerHeight >= window.innerWidth;

  // Independent multi-pointer tracking
  private stickPointerId: number | null = null;
  private stickOriginX = 0;
  private stickOriginY = 0;
  private stickBraking = false;

  private steerBarPointerId: number | null = null;
  private steerOriginX = 0;
  private steerOriginY = 0;

  private readonly brakePointers = new Set<number>();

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

  // Smart auto-reload tracking (keeps cylinder topped off between fights without an extra Reload button)
  private idleSinceFire = 0;
  private lastObservedAmmo = 8;

  // Dirty-checked UI cache (zero redundant DOM writes at 60-120Hz)
  private prevVisible: boolean | null = null;
  private prevAirborne: boolean | null = null;
  private prevBraking = false;
  private prevSteerAriaVal = 0;
  private prevSteerDir: -1 | 0 | 1 = 0;
  private prevPreloadDash = '';
  private prevPreloadBarScale = '';
  private prevAmmoDash = '';
  private prevAmmoBarScale = '';
  private prevAmmoStr = '';
  private prevAmmoLow: boolean | null = null;
  private prevReloading: boolean | null = null;
  private prevAimLocked: boolean | null = null;
  private cachedSteerTrackRect: DOMRect | null = null;
  private cachedStickZoneRect: DOMRect | null = null;

  constructor(input: InputManager, canvas: HTMLCanvasElement) {
    this.input = input;
    this.canvas = canvas;
    this.syncModeLabels();
    this.bindPointerEvents();
  }

  setGliderMode(isGlider: boolean): void {
    if (this.isGlider === isGlider) return;
    this.isGlider = isGlider;
    this.prevAirborne = null;
    this.resetAllPointers();
    this.syncModeLabels();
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

  private syncModeLabels(): void {
    if (this.isGlider) {
      this.brakeLabel.textContent = 'FLARE';
      if (this.brakeSubLabel) this.brakeSubLabel.textContent = 'HOLD';
      this.steerHint.textContent = 'SLIDE TO BANK · UP/DOWN PITCH';
    } else {
      this.brakeLabel.textContent = 'BRAKE';
      if (this.brakeSubLabel) this.brakeSubLabel.textContent = 'HOLD';
      this.steerHint.textContent = 'SLIDE THUMB TO STEER';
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

  private syncBrakeState(): void {
    if (this.isGlider) {
      this.input.touchBrake = false;
      this.input.touchJumpHeld = this.brakePointers.size > 0;
    } else {
      this.input.touchBrake = this.stickBraking || this.brakePointers.size > 0;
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

    // Reset active touches cleanly if the user rotates their phone between portrait & landscape
    window.addEventListener('resize', () => {
      const nextPortrait = window.innerHeight >= window.innerWidth;
      if (nextPortrait !== this.isPortrait) {
        this.isPortrait = nextPortrait;
        this.resetAllPointers();
      }
    });

    // 1A. Landscape: Left Floating Single-Thumb Analog Stick
    this.stickZone.addEventListener('pointerdown', (e) => {
      if (this.phase !== 'playing') return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      this.onTouchOrPenEvent(e);
      if (this.stickPointerId !== null) return;

      this.stickPointerId = e.pointerId;
      const zoneRect = this.stickZone.getBoundingClientRect();
      this.cachedStickZoneRect = zoneRect;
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

    // 1B. Portrait: Full-Width One-Thumb Steering Control Strip
    this.steerBar.addEventListener('pointerdown', (e) => {
      if (this.phase !== 'playing') return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      this.onTouchOrPenEvent(e);
      if (this.steerBarPointerId !== null) return;

      this.steerBarPointerId = e.pointerId;
      const rect = this.steerTrack.getBoundingClientRect();
      this.cachedSteerTrackRect = rect;
      this.steerOriginX = THREE.MathUtils.clamp(e.clientX, rect.left + 8, Math.max(rect.left + 8, rect.right - 8));
      this.steerOriginY = e.clientY;
      this.steerBar.classList.add('active');
      this.vibrate(5);
      this.updateSteerBarFromPoint(e.clientX, e.clientY);
    });

    // 2. Portrait Dock Button 1 — BRAKE (Bike) / FLARE AIRBRAKE (Glider)
    this.brakeBtn.addEventListener('pointerdown', (e) => {
      if (this.phase !== 'playing') return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      this.onTouchOrPenEvent(e);
      const wasEmpty = this.brakePointers.size === 0;
      this.brakePointers.add(e.pointerId);
      if (!wasEmpty) return;

      this.brakeBtn.classList.add('pressed');
      this.vibrate(7);
      this.syncBrakeState();
    });

    // 3. Action Button — JUMP (Preload/Pop or Air Stunt) / BOOST·ROLL (Glider)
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

    // 4. Action Button — ATTACK (Auto-Aim Fire + Optional Drag-to-Aim)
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

    // 5. Direct Open-Viewport Touch-to-Aim & Fire (optional precision pick on upper canyon view)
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

    // 6. Global PointerMove & PointerUp / PointerCancel
    window.addEventListener('pointermove', (e) => {
      if (this.phase !== 'playing') return;
      if (e.pointerType === 'touch' || e.pointerType === 'pen') {
        this.input.recordTouchTimestamp();
      }

      if (e.pointerId === this.steerBarPointerId) {
        this.updateSteerBarFromPoint(e.clientX, e.clientY);
      } else if (e.pointerId === this.stickPointerId) {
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

      if (id === this.steerBarPointerId) {
        this.releaseSteerBar();
      }

      if (id === this.stickPointerId) {
        this.releaseStick();
      }

      if (this.brakePointers.delete(id) && this.brakePointers.size === 0) {
        this.brakeBtn.classList.remove('pressed');
        this.syncBrakeState();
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

  private updateSteerBarFromPoint(clientX: number, clientY: number): void {
    const rect = this.cachedSteerTrackRect ?? this.steerTrack.getBoundingClientRect();
    const trackW = Math.max(120, rect.width);
    const baseThrow = THREE.MathUtils.clamp(trackW * 0.22, 64, 96);

    let rawDx = clientX - this.steerOriginX;
    const calcEffThrow = (dx: number): number => {
      const avail =
        dx < 0
          ? Math.max(30, this.steerOriginX - (rect.left + 12))
          : Math.max(30, rect.right - 12 - this.steerOriginX);
      return Math.min(baseThrow, avail);
    };
    let effThrow = calcEffThrow(rawDx);

    // Gentle floating-origin follow when dragging past full lock so reversing direction responds immediately
    const followLimit = effThrow * 1.22;
    if (Math.abs(rawDx) > followLimit) {
      const excess = Math.abs(rawDx) - followLimit;
      const nextOrigin = this.steerOriginX + Math.sign(rawDx) * excess;
      this.steerOriginX = THREE.MathUtils.clamp(
        nextOrigin,
        rect.left + 26,
        Math.max(rect.left + 26, rect.right - 26)
      );
      rawDx = clientX - this.steerOriginX;
      effThrow = calcEffThrow(rawDx);
    }

    const nx = THREE.MathUtils.clamp(rawDx / effThrow, -1, 1);
    const absX = Math.abs(nx);
    let steer = 0;
    if (absX > STEER_BAR_DEADZONE) {
      const norm = (absX - STEER_BAR_DEADZONE) / (1 - STEER_BAR_DEADZONE);
      steer = Math.sign(nx) * Math.pow(norm, 1.15);
    }
    this.input.touchSteerAxis = steer;

    // Vertical deflection on full-width strip: smooth dive/climb pitch in Glider; no accidental braking on Bike!
    const rawDy = clientY - this.steerOriginY;
    const ny = THREE.MathUtils.clamp(rawDy / STEER_BAR_PITCH_RADIUS, -1, 1);
    if (this.isGlider) {
      const absY = Math.abs(ny);
      let pitch = 0;
      if (absY > 0.08) {
        const normY = (absY - 0.08) / 0.92;
        pitch = Math.sign(ny) * Math.pow(normY, 1.15);
      }
      this.input.touchPitchAxis = pitch;
      this.input.touchThrottle = false;
      this.input.touchAirFrontflip = false;
      this.input.touchAirBackflip = false;
    } else {
      this.input.touchPitchAxis = 0;
      // Optional push-up gas if user turned Auto Throttle OFF; braking stays exclusively on the dedicated BRAKE button
      this.input.touchThrottle = ny < -0.35;
      this.input.touchAirFrontflip = !this.grounded && ny < -0.52;
      this.input.touchAirBackflip = !this.grounded && ny > 0.52;
    }

    // Visual puck, anchor tick, and active directional fill bar (GPU-composited transform for thumb puck)
    const halfThumb = 24;
    const thumbLocalX = THREE.MathUtils.clamp(clientX - rect.left, halfThumb, Math.max(halfThumb, trackW - halfThumb));
    const anchorLocalX = THREE.MathUtils.clamp(
      this.steerOriginX - rect.left,
      14,
      Math.max(14, trackW - 14)
    );
    const visualY = this.isGlider ? THREE.MathUtils.clamp(rawDy * 0.24, -12, 12) : 0;
    this.steerThumb.style.transform = `translate3d(${(thumbLocalX - trackW * 0.5).toFixed(1)}px, ${visualY.toFixed(1)}px, 0)`;
    this.steerAnchor.style.left = `${anchorLocalX.toFixed(1)}px`;
    this.steerFill.style.left = `${Math.min(anchorLocalX, thumbLocalX).toFixed(1)}px`;
    this.steerFill.style.width = `${Math.abs(thumbLocalX - anchorLocalX).toFixed(1)}px`;

    const steerDir: -1 | 0 | 1 = steer < -0.12 ? -1 : steer > 0.12 ? 1 : 0;
    if (steerDir !== this.prevSteerDir) {
      this.prevSteerDir = steerDir;
      this.steerBar.classList.toggle('steer-left-active', steerDir === -1);
      this.steerBar.classList.toggle('steer-right-active', steerDir === 1);
    }
    const ariaVal = Math.round(steer * 100);
    if (ariaVal !== this.prevSteerAriaVal) {
      this.prevSteerAriaVal = ariaVal;
      this.steerBar.setAttribute('aria-valuenow', `${ariaVal}`);
    }
  }

  private releaseSteerBar(): void {
    this.steerBarPointerId = null;
    this.input.touchSteerAxis = 0;
    this.input.touchPitchAxis = 0;
    this.input.touchThrottle = false;
    this.input.touchAirFrontflip = false;
    this.input.touchAirBackflip = false;
    this.steerBar.classList.remove('active', 'steer-left-active', 'steer-right-active');
    this.prevSteerDir = 0;
    this.steerThumb.style.transform = 'translate3d(0px, 0px, 0)';
    this.steerFill.style.width = '0px';
    if (this.prevSteerAriaVal !== 0) {
      this.prevSteerAriaVal = 0;
      this.steerBar.setAttribute('aria-valuenow', '0');
    }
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
      const zoneRect = this.cachedStickZoneRect ?? this.stickZone.getBoundingClientRect();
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

    // Smooth deadzone + gentle power curve for proportional carving
    const absX = Math.abs(nx);
    let steer = 0;
    if (absX > STICK_DEADZONE) {
      const norm = (absX - STICK_DEADZONE) / (1 - STICK_DEADZONE);
      steer = Math.sign(nx) * Math.pow(norm, 1.2);
    }
    this.input.touchSteerAxis = steer;

    // Smooth vertical pitch axis for Glider Flight (+1 climb on pull-down, -1 dive on push-up)
    const absY = Math.abs(ny);
    let pitch = 0;
    if (absY > STICK_DEADZONE) {
      const normY = (absY - STICK_DEADZONE) / (1 - STICK_DEADZONE);
      pitch = Math.sign(ny) * Math.pow(normY, 1.2);
    }
    this.input.touchPitchAxis = pitch;

    // Bike: Auto-Throttle handles forward speed; pulling down smoothly brakes/drifts (pushing up works if auto-gas is OFF)
    const isBraking = ny > 0.28;
    this.stickBraking = isBraking;
    this.input.touchThrottle = ny < -0.22;
    this.syncBrakeState();
    this.input.touchAirFrontflip = ny < -0.45;
    this.input.touchAirBackflip = ny > 0.42;

    const showBrakeVisual = !this.isGlider && isBraking;
    if (showBrakeVisual !== this.prevBraking) {
      this.prevBraking = showBrakeVisual;
      this.stickBase.classList.toggle('is-braking', showBrakeVisual);
    }
  }

  private releaseStick(): void {
    this.stickPointerId = null;
    this.stickBraking = false;
    this.input.touchSteerAxis = 0;
    this.input.touchPitchAxis = 0;
    this.input.touchThrottle = false;
    this.syncBrakeState();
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
    this.releaseSteerBar();
    this.releaseStick();
    this.brakePointers.clear();
    this.jumpPointers.clear();
    this.jumpStartedAirborne = false;
    this.gliderBoostActive = false;
    window.clearTimeout(this.gliderBoostTimer);
    window.clearTimeout(this.gliderRollReleaseTimer);
    this.firePadPointerId = null;
    this.firePadDragging = false;
    this.canvasAimPointerId = null;
    this.idleSinceFire = 0;
    this.brakeBtn.classList.remove('pressed');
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

    // 1. Preload / Boost circular ring (landscape) + bottom progress bar (portrait)
    const clampedPreload = THREE.MathUtils.clamp(preload, 0, 1);
    const preloadDash = `${(RING_CIRCUMFERENCE * (1 - clampedPreload)).toFixed(1)}`;
    if (preloadDash !== this.prevPreloadDash) {
      this.prevPreloadDash = preloadDash;
      this.preloadRing.style.strokeDashoffset = preloadDash;
    }
    const preloadScale = `scaleX(${clampedPreload.toFixed(3)})`;
    if (this.preloadBar && preloadScale !== this.prevPreloadBarScale) {
      this.prevPreloadBarScale = preloadScale;
      this.preloadBar.style.transform = preloadScale;
    }

    // 2. Ammo / Reload circular ring (landscape) + bottom progress bar (portrait)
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
    const ammoScale = `scaleX(${ammoFrac.toFixed(3)})`;
    if (this.ammoBar && ammoScale !== this.prevAmmoBarScale) {
      this.prevAmmoBarScale = ammoScale;
      this.ammoBar.style.transform = ammoScale;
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
        this.fireLabel.textContent = isReloading ? 'RELOAD' : 'ATTACK';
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
