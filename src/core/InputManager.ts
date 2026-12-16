import * as THREE from 'three';

export class InputManager {
  private readonly keysDown = new Set<string>();
  private readonly keysJustPressed = new Set<string>();
  private readonly keysJustReleased = new Set<string>();

  readonly mouseNDC = new THREE.Vector2(0, 0.08);
  readonly mouseScreen = { x: window.innerWidth * 0.5, y: window.innerHeight * 0.46 };

  /** Dev-only: forces throttle on (used by ?shot= capture mode). */
  forceThrottle = false;

  private mouseDown = false;
  private mouseJustPressed = false;
  private hasMovedMouse = false;

  private readonly onKeyDownBound: (e: KeyboardEvent) => void;
  private readonly onKeyUpBound: (e: KeyboardEvent) => void;
  private readonly onMouseMoveBound: (e: MouseEvent) => void;
  private readonly onMouseDownBound: (e: MouseEvent) => void;
  private readonly onMouseUpBound: (e: MouseEvent) => void;
  private readonly onBlurBound: () => void;

  constructor() {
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
      this.hasMovedMouse = true;
      this.mouseScreen.x = e.clientX;
      this.mouseScreen.y = e.clientY;
      this.mouseNDC.x = (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
      this.mouseNDC.y = -(e.clientY / Math.max(1, window.innerHeight)) * 2 + 1;
    };

    this.onMouseDownBound = (e) => {
      if (e.button === 0 && !this.isUiElement(e.target)) {
        this.mouseDown = true;
        this.mouseJustPressed = true;
        this.onMouseMoveBound(e);
      }
    };

    this.onMouseUpBound = (e) => {
      if (e.button === 0) {
        this.mouseDown = false;
      }
    };

    this.onBlurBound = () => {
      this.keysDown.clear();
      this.mouseDown = false;
    };

    window.addEventListener('keydown', this.onKeyDownBound, { passive: false });
    window.addEventListener('keyup', this.onKeyUpBound);
    window.addEventListener('mousemove', this.onMouseMoveBound);
    window.addEventListener('mousedown', this.onMouseDownBound);
    window.addEventListener('mouseup', this.onMouseUpBound);
    window.addEventListener('blur', this.onBlurBound);
  }

  private isTypingInInput(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    return target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT';
  }

  private isUiElement(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    return Boolean(target.closest('button, input, select, .overlay-card, .hud-action-btn'));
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
    return this.forceThrottle || this.isDown('KeyW') || this.isDown('ArrowUp');
  }

  get brake(): boolean {
    return this.isDown('KeyS') || this.isDown('ArrowDown');
  }

  get steerLeft(): boolean {
    return this.isDown('KeyA') || this.isDown('ArrowLeft');
  }

  get steerRight(): boolean {
    return this.isDown('KeyD') || this.isDown('ArrowRight');
  }

  get shift(): boolean {
    return this.isDown('ShiftLeft') || this.isDown('ShiftRight');
  }

  get jumpHeld(): boolean {
    return this.isDown('Space');
  }

  get jumpJustReleased(): boolean {
    return this.wasReleased('Space');
  }

  get firingHeld(): boolean {
    return this.mouseDown || this.isDown('KeyF');
  }

  get firingJustPressed(): boolean {
    return this.mouseJustPressed || this.wasPressed('KeyF');
  }

  get mouseAimInitialized(): boolean {
    return this.hasMovedMouse;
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
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('keyup', this.onKeyUpBound);
    window.removeEventListener('mousemove', this.onMouseMoveBound);
    window.removeEventListener('mousedown', this.onMouseDownBound);
    window.removeEventListener('mouseup', this.onMouseUpBound);
    window.removeEventListener('blur', this.onBlurBound);
  }
}
