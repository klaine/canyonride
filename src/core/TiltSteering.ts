/** Degrees of phone roll for full steering lock at 100% sensitivity. */
const FULL_LOCK_DEG = 24;
/** Roll smaller than this (deg) is a hand that isn't perfectly level, not steering. */
const DEADZONE_DEG = 1.5;
/** Sensor smoothing time constant (s): enough to hide sensor grain, short enough not to feel late. */
const SMOOTHING = 0.04;
/** No reading for this long (ms) means the sensor is gone (permission pulled, tab hidden). */
const STALE_AFTER = 600;

const DEG = Math.PI / 180;

interface OrientationPermission {
  requestPermission?: () => Promise<'granted' | 'denied' | 'default'>;
}

/**
 * How far the screen is rolled about the line of sight (rad, + clockwise as the player sees it), from the
 * `deviceorientation` angles and the way the screen is currently turned.
 *
 * The measure is the sideways lean of "up" across the screen, so it reads the same whether the phone is
 * held upright like a window or nearly flat like a tray, and needs no calibration.
 */
export function screenRoll(betaDeg: number, gammaDeg: number, screenAngleDeg: number): number {
  const beta = betaDeg * DEG;
  const gamma = gammaDeg * DEG;
  // World "up" in device axes (x to the right of a portrait phone, y to its top): third row of Rz*Rx*Ry
  const upX = -Math.cos(beta) * Math.sin(gamma);
  const upY = Math.sin(beta);
  // ...and across the screen as it is turned now (90 = phone turned anticlockwise, top edge to the left)
  const turned = screenAngleDeg * DEG;
  const upRight = upX * Math.cos(turned) - upY * Math.sin(turned);
  return Math.asin(Math.min(1, Math.max(-1, -upRight)));
}

/** Steering by rolling the phone like a handlebar. */
export class TiltSteering {
  /** Steering in [-1, 1], + to the right. Zero while the sensor is unavailable. */
  axis = 0;

  private listening = false;
  private lastEventMs = -Infinity;
  private rawRoll = 0;
  private smoothRoll = 0;
  /** Roll (rad) the player calls level: a phone held on a lap or lying down is not at true level. */
  private levelRoll = 0;
  private readonly onOrientationBound: (e: DeviceOrientationEvent) => void;

  constructor() {
    this.onOrientationBound = (e) => this.onOrientation(e);
  }

  static get supported(): boolean {
    return typeof window !== 'undefined' && typeof window.DeviceOrientationEvent !== 'undefined';
  }

  /** True while the sensor is delivering readings. */
  get active(): boolean {
    return this.listening && performance.now() - this.lastEventMs < STALE_AFTER;
  }

  get enabled(): boolean {
    return this.listening;
  }

  /**
   * Starts listening. iOS only grants motion access from inside a tap, so call this from a click handler.
   * Resolves false when the browser has no sensor or the player said no.
   */
  async enable(): Promise<boolean> {
    if (!TiltSteering.supported) return false;
    const gate = window.DeviceOrientationEvent as unknown as OrientationPermission;
    if (typeof gate.requestPermission === 'function') {
      try {
        if ((await gate.requestPermission()) !== 'granted') return false;
      } catch {
        return false;
      }
    }
    if (!this.listening) {
      this.listening = true;
      window.addEventListener('deviceorientation', this.onOrientationBound);
    }
    return true;
  }

  disable(): void {
    if (this.listening) {
      this.listening = false;
      window.removeEventListener('deviceorientation', this.onOrientationBound);
    }
    this.axis = 0;
    this.smoothRoll = 0;
    this.levelRoll = 0;
    this.lastEventMs = -Infinity;
  }

  /** Takes the way the phone is held right now as "straight ahead". */
  recenter(): void {
    this.levelRoll = this.active ? this.smoothRoll : 0;
  }

  private onOrientation(e: DeviceOrientationEvent): void {
    if (e.beta === null || e.gamma === null) return;
    this.lastEventMs = performance.now();
    const legacyAngle = (window as unknown as { orientation?: number }).orientation;
    const screenAngle = window.screen?.orientation?.angle ?? legacyAngle ?? 0;
    this.rawRoll = screenRoll(e.beta, e.gamma, screenAngle);
  }

  /** Call once a frame. `sensitivity` is the player's control sensitivity (1 = default). */
  update(dt: number, sensitivity: number): void {
    if (!this.active) {
      this.axis = 0;
      this.smoothRoll = 0;
      return;
    }
    this.smoothRoll += (this.rawRoll - this.smoothRoll) * (1 - Math.exp(-dt / SMOOTHING));
    const deg = (this.smoothRoll - this.levelRoll) / DEG;
    const lock = FULL_LOCK_DEG / Math.min(2, Math.max(0.4, sensitivity));
    const beyond = Math.max(0, Math.abs(deg) - DEADZONE_DEG) / (lock - DEADZONE_DEG);
    this.axis = Math.sign(deg) * Math.pow(Math.min(1, beyond), 1.15);
  }
}
