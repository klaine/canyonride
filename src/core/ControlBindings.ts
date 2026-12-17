export type ControlAction =
  | 'throttle'
  | 'brake'
  | 'steerLeft'
  | 'steerRight'
  | 'pitchForward'
  | 'pitchBack'
  | 'jump'
  | 'fire'
  | 'reload'
  | 'whip'
  | 'nac'
  | 'superman'
  | 'camera'
  | 'autoAim'
  | 'pause';

export interface ControlActionMeta {
  id: ControlAction;
  label: string;
  hint: string;
}

export const CONTROL_ACTIONS: readonly ControlActionMeta[] = [
  { id: 'throttle', label: 'GAS / ACCELERATE', hint: 'Accelerate dirt bike · Analog trigger on controller' },
  { id: 'brake', label: 'BRAKE / STOP', hint: 'Slow, brake-slide, or stop · Analog trigger on controller' },
  { id: 'steerLeft', label: 'STEER LEFT / 360 L', hint: 'Carve left · Air 360 left · Glider bank left' },
  { id: 'steerRight', label: 'STEER RIGHT / 360 R', hint: 'Carve right · Air 360 right · Glider bank right' },
  { id: 'pitchForward', label: 'AIR FRONTFLIP / DIVE', hint: 'Pitch forward in air · Nose dive in glider' },
  { id: 'pitchBack', label: 'AIR BACKFLIP / CLIMB', hint: 'Pitch back in air · Pull up in glider' },
  { id: 'jump', label: 'PRELOAD / POP JUMP', hint: 'Hold to preload · Release to launch · Glider flare' },
  { id: 'fire', label: 'SHOOT PISTOL', hint: 'Fire desert revolver (Right Stick aims on pad)' },
  { id: 'reload', label: 'RELOAD PISTOL', hint: 'Fast trick reload while airborne' },
  { id: 'whip', label: 'TAILWHIP / GLIDER TUCK', hint: 'Hold in air for whip · Hold in glider for boost' },
  { id: 'nac', label: 'NAC-NAC / ROLL LEFT', hint: 'Hold in air for Nac-Nac · Glider barrel roll L' },
  { id: 'superman', label: 'SUPERMAN / ROLL RIGHT', hint: 'Hold in air for Superman · Glider barrel roll R' },
  { id: 'camera', label: 'CAMERA VIEW', hint: 'Cycle 3rd · Side · Top · Helmet' },
  { id: 'autoAim', label: 'TOGGLE AUTO-AIM', hint: 'Switch target lock assist on or off' },
  { id: 'pause', label: 'PAUSE / MENU', hint: 'Pause or resume the current run' },
];

export type PadInputBinding =
  | { kind: 'button'; index: number }
  | {
      kind: 'axis';
      index: number;
      dir: -1 | 1;
      /**
       * 'half' (default): bipolar stick axis resting near 0, active in dir (0..1).
       * 'full': single-sided analog trigger axis resting at -dir and moving to +dir ([-1..+1] -> [0..1]).
       */
      range?: 'half' | 'full';
    };

export type PadFamily = 'xbox' | 'playstation' | 'nintendo' | 'generic';
export type PadGlyphStyle = 'auto' | PadFamily;
export type AimStickMode = 'right' | 'left' | 'none';
export type PadPresetId = 'xbox-racing' | 'bumper-jumper' | 'trigger-shooter';

export interface GamepadSettings {
  /** Stick deadzone (0.04..0.38, default 0.14 for Xbox One & similar controllers). */
  deadzone: number;
  /** Steering response scale (0.5..1.8, default 1.0). */
  steerSensitivity: number;
  /** Aim stick reticle speed multiplier (0.4..2.4, default 1.0). */
  aimSensitivity: number;
  /** Invert vertical aim stick movement (default false). */
  invertAimY: boolean;
  /** Invert air flip / glider vertical pitch axis (default false: Up = frontflip / dive). */
  invertPitchY: boolean;
  /** Enable controller vibration feedback when supported (default true). */
  rumble: boolean;
  /** Which analog stick slews the pistol reticle (default 'right'). */
  aimStick: AimStickMode;
  /** Controller button prompt label family ('auto' detects Xbox / PlayStation / Switch). */
  glyphStyle: PadGlyphStyle;
}

/**
 * Which connected controller drives this player:
 * - 'auto': automatically uses first unclaimed connected gamepad (P1 gets 1st, P2 gets 2nd)
 * - 'none': keyboard & mouse only (ignores all gamepads)
 * - number (0..7): explicitly locked to that physical navigator.getGamepads()[index]
 */
export type GamepadAssignment = 'auto' | 'none' | number;

export type PlayerIndex = 0 | 1 | 2 | 3;
export type PlayerCount = 1 | 2 | 3 | 4;
export const MAX_PLAYERS = 4;

export interface PlayerMeta {
  index: PlayerIndex;
  shortLabel: string;
  plateNumber: string;
  accentHex: string;
  tagClass: 'p1' | 'p2' | 'p3' | 'p4';
}

export const PLAYER_META: readonly [PlayerMeta, PlayerMeta, PlayerMeta, PlayerMeta] = [
  { index: 0, shortLabel: 'P1', plateNumber: '#42', accentHex: '#f4b942', tagClass: 'p1' },
  { index: 1, shortLabel: 'P2', plateNumber: '#07', accentHex: '#54d2ff', tagClass: 'p2' },
  { index: 2, shortLabel: 'P3', plateNumber: '#88', accentHex: '#7ef07e', tagClass: 'p3' },
  { index: 3, shortLabel: 'P4', plateNumber: '#19', accentHex: '#ff7ac4', tagClass: 'p4' },
];

export interface PlayerControlConfig {
  gamepad: GamepadAssignment;
  mouseAim: boolean;
  padSettings: GamepadSettings;
  keys: Record<ControlAction, string[]>;
  pad: Record<ControlAction, PadInputBinding[]>;
}

export interface ControlProfile {
  version: number;
  players: [PlayerControlConfig, PlayerControlConfig, PlayerControlConfig, PlayerControlConfig];
}

export const CONTROLS_PROFILE_VERSION = 2;
export const CONTROLS_STORAGE_KEY = 'canyonride_controls_v1';

export function createDefaultGamepadSettings(): GamepadSettings {
  return {
    deadzone: 0.14,
    steerSensitivity: 1.0,
    aimSensitivity: 1.0,
    invertAimY: false,
    invertPitchY: false,
    rumble: true,
    aimStick: 'right',
    glyphStyle: 'auto',
  };
}

/**
 * Sensible default controller bindings for Xbox One / Series X|S, DualSense / DualShock 4,
 * Switch Pro, 8BitDo, Logitech F310/F710, and other standard XInput / W3C gamepads:
 *
 * - RT (Btn 7): Analog Gas / Throttle
 * - LT (Btn 6): Analog Brake
 * - Left Stick X (+ D-Pad L/R): Steer / Air 360 / Glider Bank
 * - Left Stick Y (+ D-Pad U/D): Air Frontflip & Backflip / Glider Dive & Climb
 * - Right Stick: Aim Pistol Reticle
 * - RB (Btn 5): Shoot Pistol
 * - A (Btn 0): Preload / Pop Jump (Glider Flare)
 * - X (Btn 2): Reload Pistol
 * - LB (Btn 4): Tailwhip Stunt (Glider Speed Tuck)
 * - Y (Btn 3): Nac-Nac Stunt (Glider Barrel Roll L)
 * - B (Btn 1): Superman Grab (Glider Barrel Roll R)
 * - View / Back (Btn 8): Cycle Camera View
 * - RS / R3 (Btn 11): Toggle Auto-Aim
 * - Menu / Start (Btn 9): Pause / Resume
 */
export function createPadPresetBindings(preset: PadPresetId): Record<ControlAction, PadInputBinding[]> {
  const commonSteerAndPitch = {
    steerLeft: [
      { kind: 'axis' as const, index: 0, dir: -1 as const },
      { kind: 'button' as const, index: 14 },
    ],
    steerRight: [
      { kind: 'axis' as const, index: 0, dir: 1 as const },
      { kind: 'button' as const, index: 15 },
    ],
    pitchForward: [
      { kind: 'axis' as const, index: 1, dir: -1 as const },
      { kind: 'button' as const, index: 12 },
    ],
    pitchBack: [
      { kind: 'axis' as const, index: 1, dir: 1 as const },
      { kind: 'button' as const, index: 13 },
    ],
    camera: [{ kind: 'button' as const, index: 8 }],
    autoAim: [{ kind: 'button' as const, index: 11 }],
    pause: [{ kind: 'button' as const, index: 9 }],
  };

  if (preset === 'bumper-jumper') {
    return {
      ...commonSteerAndPitch,
      throttle: [{ kind: 'button', index: 7 }], // RT
      brake: [{ kind: 'button', index: 6 }], // LT
      jump: [{ kind: 'button', index: 4 }], // LB (keeps right thumb on Right Stick while jumping + shooting)
      fire: [{ kind: 'button', index: 5 }], // RB
      reload: [{ kind: 'button', index: 2 }], // X
      whip: [{ kind: 'button', index: 0 }], // A
      nac: [{ kind: 'button', index: 3 }], // Y
      superman: [{ kind: 'button', index: 1 }], // B
    };
  }

  if (preset === 'trigger-shooter') {
    return {
      ...commonSteerAndPitch,
      throttle: [{ kind: 'button', index: 0 }], // A
      brake: [{ kind: 'button', index: 1 }], // B
      jump: [{ kind: 'button', index: 6 }], // LT
      fire: [{ kind: 'button', index: 7 }], // RT
      reload: [{ kind: 'button', index: 5 }], // RB
      whip: [{ kind: 'button', index: 4 }], // LB
      nac: [{ kind: 'button', index: 2 }], // X
      superman: [{ kind: 'button', index: 3 }], // Y
    };
  }

  // Default: 'xbox-racing'
  return {
    ...commonSteerAndPitch,
    throttle: [{ kind: 'button', index: 7 }], // RT
    brake: [{ kind: 'button', index: 6 }], // LT
    jump: [{ kind: 'button', index: 0 }], // A
    fire: [{ kind: 'button', index: 5 }], // RB
    reload: [{ kind: 'button', index: 2 }], // X
    whip: [{ kind: 'button', index: 4 }], // LB
    nac: [{ kind: 'button', index: 3 }], // Y
    superman: [{ kind: 'button', index: 1 }], // B
  };
}

export function createDefaultPadBindings(): Record<ControlAction, PadInputBinding[]> {
  return createPadPresetBindings('xbox-racing');
}

export function createDefaultPlayerConfig(playerIndex: PlayerIndex): PlayerControlConfig {
  if (playerIndex === 0) {
    return {
      gamepad: 'auto',
      mouseAim: true,
      padSettings: createDefaultGamepadSettings(),
      keys: {
        throttle: ['KeyW'],
        brake: ['KeyS'],
        steerLeft: ['KeyA'],
        steerRight: ['KeyD'],
        pitchForward: ['KeyW'],
        pitchBack: ['KeyS'],
        jump: ['Space'],
        fire: ['KeyF', 'Mouse0'],
        reload: ['KeyR', 'Mouse2'],
        whip: ['ShiftLeft'],
        nac: ['KeyQ'],
        superman: ['KeyE'],
        camera: ['KeyV'],
        autoAim: ['KeyT'],
        pause: ['Escape', 'KeyP'],
      },
      pad: createDefaultPadBindings(),
    };
  }
  if (playerIndex === 1) {
    return {
      gamepad: 'auto',
      mouseAim: false,
      padSettings: createDefaultGamepadSettings(),
      keys: {
        throttle: ['ArrowUp'],
        brake: ['ArrowDown'],
        steerLeft: ['ArrowLeft'],
        steerRight: ['ArrowRight'],
        pitchForward: ['ArrowUp'],
        pitchBack: ['ArrowDown'],
        jump: ['ShiftRight', 'Numpad0'],
        fire: ['Enter', 'Slash', 'ControlRight', 'NumpadEnter', 'Numpad1'],
        reload: ['Period', 'Quote', 'Numpad2'],
        whip: ['Comma'],
        nac: ['BracketLeft'],
        superman: ['BracketRight'],
        camera: ['KeyC', 'Numpad3'],
        autoAim: [],
        pause: [],
      },
      pad: createDefaultPadBindings(),
    };
  }
  if (playerIndex === 2) {
    return {
      gamepad: 'auto',
      mouseAim: false,
      padSettings: createDefaultGamepadSettings(),
      keys: {
        throttle: ['KeyI'],
        brake: ['KeyK'],
        steerLeft: ['KeyJ'],
        steerRight: ['KeyL'],
        pitchForward: ['KeyI'],
        pitchBack: ['KeyK'],
        jump: ['KeyU'],
        fire: ['KeyO'],
        reload: ['KeyH'],
        whip: ['KeyY'],
        nac: ['KeyN'],
        superman: ['KeyB'],
        camera: ['Digit7'],
        autoAim: [],
        pause: [],
      },
      pad: createDefaultPadBindings(),
    };
  }
  return {
    gamepad: 'auto',
    mouseAim: false,
    padSettings: createDefaultGamepadSettings(),
    keys: {
      throttle: ['Numpad8'],
      brake: ['Numpad5'],
      steerLeft: ['Numpad4'],
      steerRight: ['Numpad6'],
      pitchForward: ['Numpad8'],
      pitchBack: ['Numpad5'],
      jump: ['NumpadAdd'],
      fire: ['Numpad7'],
      reload: ['Numpad9'],
      whip: ['NumpadMultiply'],
      nac: ['NumpadDivide'],
      superman: ['NumpadSubtract'],
      camera: ['Digit8'],
      autoAim: [],
      pause: [],
    },
    pad: createDefaultPadBindings(),
  };
}

export function createDefaultControlProfile(): ControlProfile {
  return {
    version: CONTROLS_PROFILE_VERSION,
    players: [
      createDefaultPlayerConfig(0),
      createDefaultPlayerConfig(1),
      createDefaultPlayerConfig(2),
      createDefaultPlayerConfig(3),
    ],
  };
}

export function cloneControlProfile(src: ControlProfile): ControlProfile {
  const clonePlayer = (p: PlayerControlConfig): PlayerControlConfig => {
    const keys = {} as Record<ControlAction, string[]>;
    const pad = {} as Record<ControlAction, PadInputBinding[]>;
    for (const { id } of CONTROL_ACTIONS) {
      keys[id] = [...p.keys[id]];
      pad[id] = p.pad[id].map((b) => ({ ...b }));
    }
    return {
      gamepad: p.gamepad,
      mouseAim: p.mouseAim,
      padSettings: { ...p.padSettings },
      keys,
      pad,
    };
  };
  return {
    version: src.version ?? CONTROLS_PROFILE_VERSION,
    players: [
      clonePlayer(src.players[0]),
      clonePlayer(src.players[1]),
      clonePlayer(src.players[2]),
      clonePlayer(src.players[3]),
    ],
  };
}

export function padBindingsEqual(a: PadInputBinding, b: PadInputBinding): boolean {
  if (a.kind !== b.kind || a.index !== b.index) return false;
  if (a.kind === 'axis' && b.kind === 'axis') {
    return a.dir === b.dir && (a.range ?? 'half') === (b.range ?? 'half');
  }
  return true;
}

/**
 * Ground throttle/brake and air/glider pitch actions are allowed to share keys or buttons
 * (for example W/S on keyboard, or if a user wants RT/LT to double as air pitch).
 */
export function canCoBindActions(a: ControlAction, b: ControlAction): boolean {
  if (a === b) return true;
  return (
    (a === 'throttle' && b === 'pitchForward') ||
    (a === 'pitchForward' && b === 'throttle') ||
    (a === 'brake' && b === 'pitchBack') ||
    (a === 'pitchBack' && b === 'brake')
  );
}

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, v));
}

function sanitizePadSettings(raw: unknown, fallback: GamepadSettings): GamepadSettings {
  if (!raw || typeof raw !== 'object') return { ...fallback };
  const r = raw as Record<string, unknown>;
  const aimStick: AimStickMode =
    r.aimStick === 'right' || r.aimStick === 'left' || r.aimStick === 'none' ? r.aimStick : fallback.aimStick;
  const glyphStyle: PadGlyphStyle =
    r.glyphStyle === 'auto' ||
    r.glyphStyle === 'xbox' ||
    r.glyphStyle === 'playstation' ||
    r.glyphStyle === 'nintendo' ||
    r.glyphStyle === 'generic'
      ? r.glyphStyle
      : fallback.glyphStyle;
  return {
    deadzone: clampNum(r.deadzone, 0.04, 0.38, fallback.deadzone),
    steerSensitivity: clampNum(r.steerSensitivity, 0.5, 1.8, fallback.steerSensitivity),
    aimSensitivity: clampNum(r.aimSensitivity, 0.4, 2.4, fallback.aimSensitivity),
    invertAimY: typeof r.invertAimY === 'boolean' ? r.invertAimY : fallback.invertAimY,
    invertPitchY: typeof r.invertPitchY === 'boolean' ? r.invertPitchY : fallback.invertPitchY,
    rumble: typeof r.rumble === 'boolean' ? r.rumble : fallback.rumble,
    aimStick,
    glyphStyle,
  };
}

function sanitizePadBinding(raw: unknown): PadInputBinding | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (r.kind === 'button' && typeof r.index === 'number' && Number.isInteger(r.index) && r.index >= 0 && r.index < 32) {
    return { kind: 'button', index: r.index };
  }
  if (
    r.kind === 'axis' &&
    typeof r.index === 'number' &&
    Number.isInteger(r.index) &&
    r.index >= 0 &&
    r.index < 16 &&
    (r.dir === -1 || r.dir === 1)
  ) {
    const out: PadInputBinding = { kind: 'axis', index: r.index, dir: r.dir };
    if (r.range === 'full') out.range = 'full';
    return out;
  }
  return null;
}

function isLegacyV1ThrottlePad(list: PadInputBinding[]): boolean {
  return (
    list.length === 2 &&
    list[0].kind === 'button' &&
    list[0].index === 7 &&
    list[1].kind === 'axis' &&
    list[1].index === 1 &&
    list[1].dir === -1
  );
}

function isLegacyV1BrakePad(list: PadInputBinding[]): boolean {
  return (
    list.length === 2 &&
    list[0].kind === 'button' &&
    list[0].index === 6 &&
    list[1].kind === 'axis' &&
    list[1].index === 1 &&
    list[1].dir === 1
  );
}

function sanitizePlayerConfig(
  raw: unknown,
  fallback: PlayerControlConfig,
  isLegacyV1: boolean
): PlayerControlConfig {
  if (!raw || typeof raw !== 'object') return fallback;
  const r = raw as Record<string, unknown>;
  let gamepad: GamepadAssignment = fallback.gamepad;
  if (r.gamepad === 'auto' || r.gamepad === 'none') {
    gamepad = r.gamepad;
  } else if (typeof r.gamepad === 'number' && Number.isInteger(r.gamepad) && r.gamepad >= 0 && r.gamepad <= 7) {
    gamepad = r.gamepad;
  }
  const mouseAim = typeof r.mouseAim === 'boolean' ? r.mouseAim : fallback.mouseAim;
  const padSettings = sanitizePadSettings(r.padSettings, fallback.padSettings);

  const keys = {} as Record<ControlAction, string[]>;
  const pad = {} as Record<ControlAction, PadInputBinding[]>;
  const rawKeys = (r.keys && typeof r.keys === 'object' ? r.keys : {}) as Record<string, unknown>;
  const rawPad = (r.pad && typeof r.pad === 'object' ? r.pad : {}) as Record<string, unknown>;

  for (const { id } of CONTROL_ACTIONS) {
    if (Array.isArray(rawKeys[id])) {
      keys[id] = (rawKeys[id] as unknown[]).filter((v): v is string => typeof v === 'string' && v.length > 0).slice(0, 6);
    } else if (isLegacyV1 && id === 'pitchForward' && Array.isArray(rawKeys.throttle)) {
      keys[id] = (rawKeys.throttle as unknown[])
        .filter((v): v is string => typeof v === 'string' && v.length > 0)
        .slice(0, 6);
    } else if (isLegacyV1 && id === 'pitchBack' && Array.isArray(rawKeys.brake)) {
      keys[id] = (rawKeys.brake as unknown[])
        .filter((v): v is string => typeof v === 'string' && v.length > 0)
        .slice(0, 6);
    } else {
      keys[id] = [...fallback.keys[id]];
    }

    if (Array.isArray(rawPad[id])) {
      const parsed: PadInputBinding[] = [];
      for (const item of rawPad[id] as unknown[]) {
        const clean = sanitizePadBinding(item);
        if (clean) parsed.push(clean);
      }
      pad[id] = parsed.slice(0, 4);
    } else {
      pad[id] = fallback.pad[id].map((b) => ({ ...b }));
    }
  }

  // Migrate old v1 default pad bindings that accidentally bound L-Stick Up/Down onto Gas/Brake
  if (isLegacyV1) {
    if (isLegacyV1ThrottlePad(pad.throttle)) {
      pad.throttle = [{ kind: 'button', index: 7 }];
    }
    if (isLegacyV1BrakePad(pad.brake)) {
      pad.brake = [{ kind: 'button', index: 6 }];
    }
  }

  return { gamepad, mouseAim, padSettings, keys, pad };
}

export function loadControlProfile(): ControlProfile {
  const def = createDefaultControlProfile();
  try {
    const saved = window.localStorage.getItem(CONTROLS_STORAGE_KEY);
    if (!saved) return def;
    const parsed = JSON.parse(saved) as Record<string, unknown>;
    const ver = typeof parsed.version === 'number' ? parsed.version : 1;
    const isLegacyV1 = ver < CONTROLS_PROFILE_VERSION;
    if (Array.isArray(parsed.players)) {
      const arr = parsed.players as unknown[];
      return {
        version: CONTROLS_PROFILE_VERSION,
        players: [
          sanitizePlayerConfig(arr[0], def.players[0], isLegacyV1),
          sanitizePlayerConfig(arr[1], def.players[1], isLegacyV1),
          sanitizePlayerConfig(arr[2], def.players[2], isLegacyV1),
          sanitizePlayerConfig(arr[3], def.players[3], isLegacyV1),
        ],
      };
    }
    // Migrate legacy v1 { p1, p2 } profile seamlessly
    return {
      version: CONTROLS_PROFILE_VERSION,
      players: [
        sanitizePlayerConfig(parsed.p1, def.players[0], true),
        sanitizePlayerConfig(parsed.p2, def.players[1], true),
        def.players[2],
        def.players[3],
      ],
    };
  } catch {
    return def;
  }
}

export function saveControlProfile(profile: ControlProfile): void {
  try {
    const payload: ControlProfile = {
      ...profile,
      version: CONTROLS_PROFILE_VERSION,
    };
    window.localStorage.setItem(CONTROLS_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // ignore restricted storage errors
  }
}

export function detectPadFamily(rawId: string): PadFamily {
  const s = (rawId || '').toLowerCase();
  if (
    s.includes('xbox') ||
    s.includes('xinput') ||
    s.includes('microsoft') ||
    s.includes('045e') ||
    s.includes('x-box') ||
    s.includes('gamesir') ||
    s.includes('razer wolverine') ||
    s.includes('8bitdo ultimate')
  ) {
    return 'xbox';
  }
  if (
    s.includes('dualsense') ||
    s.includes('dualshock') ||
    s.includes('playstation') ||
    s.includes('sony') ||
    s.includes('054c') ||
    s.includes('ps4') ||
    s.includes('ps5')
  ) {
    return 'playstation';
  }
  if (
    s.includes('nintendo') ||
    s.includes('switch') ||
    s.includes('pro controller') ||
    s.includes('joy-con') ||
    s.includes('057e')
  ) {
    return 'nintendo';
  }
  return 'generic';
}

export function resolvePadGlyphStyle(pref: PadGlyphStyle, connectedId?: string): PadFamily {
  if (pref !== 'auto') return pref;
  if (connectedId) {
    const detected = detectPadFamily(connectedId);
    if (detected !== 'generic') return detected;
  }
  // Default to Xbox labels since Xbox / XInput is the standard PC controller layout
  return 'xbox';
}

export function formatKeyCode(code: string): string {
  if (!code) return '—';
  if (code === 'Mouse0') return 'LMB';
  if (code === 'Mouse1') return 'MMB';
  if (code === 'Mouse2') return 'RMB';
  if (code === 'Mouse3') return 'MOUSE4';
  if (code === 'Mouse4') return 'MOUSE5';
  if (code.startsWith('Key') && code.length === 4) return code.slice(3);
  if (code.startsWith('Digit') && code.length === 6) return code.slice(5);
  if (code.startsWith('Numpad')) {
    const rest = code.slice(6);
    if (rest === 'Add') return 'NUM +';
    if (rest === 'Subtract') return 'NUM -';
    if (rest === 'Multiply') return 'NUM *';
    if (rest === 'Divide') return 'NUM /';
    if (rest === 'Decimal') return 'NUM .';
    return `NUM ${rest.toUpperCase()}`;
  }
  const map: Record<string, string> = {
    Space: 'SPACE',
    ArrowUp: '↑',
    ArrowDown: '↓',
    ArrowLeft: '←',
    ArrowRight: '→',
    ShiftLeft: 'L-SHIFT',
    ShiftRight: 'R-SHIFT',
    ControlLeft: 'L-CTRL',
    ControlRight: 'R-CTRL',
    AltLeft: 'L-ALT',
    AltRight: 'R-ALT',
    Enter: 'ENTER',
    Escape: 'ESC',
    Slash: '/',
    Backslash: '\\',
    Period: '.',
    Comma: ',',
    Quote: "'",
    Semicolon: ';',
    BracketLeft: '[',
    BracketRight: ']',
    Minus: '-',
    Equal: '=',
    Tab: 'TAB',
    Backspace: 'BKSP',
  };
  return map[code] ?? code.toUpperCase();
}

export function formatKeyList(codes: readonly string[]): string {
  if (!codes || codes.length === 0) return 'UNBOUND';
  return codes.slice(0, 2).map(formatKeyCode).join(' / ');
}

const BUTTON_NAMES_XBOX: Record<number, string> = {
  0: 'A',
  1: 'B',
  2: 'X',
  3: 'Y',
  4: 'LB',
  5: 'RB',
  6: 'LT',
  7: 'RT',
  8: 'VIEW',
  9: 'MENU',
  10: 'LS',
  11: 'RS',
  12: 'D-UP',
  13: 'D-DOWN',
  14: 'D-LEFT',
  15: 'D-RIGHT',
  16: 'XBOX',
};

const BUTTON_NAMES_PLAYSTATION: Record<number, string> = {
  0: '✕',
  1: '○',
  2: '□',
  3: '△',
  4: 'L1',
  5: 'R1',
  6: 'L2',
  7: 'R2',
  8: 'SHARE',
  9: 'OPTIONS',
  10: 'L3',
  11: 'R3',
  12: 'D-UP',
  13: 'D-DOWN',
  14: 'D-LEFT',
  15: 'D-RIGHT',
  16: 'PS',
};

const BUTTON_NAMES_NINTENDO: Record<number, string> = {
  0: 'B',
  1: 'A',
  2: 'Y',
  3: 'X',
  4: 'L',
  5: 'R',
  6: 'ZL',
  7: 'ZR',
  8: 'MINUS',
  9: 'PLUS',
  10: 'LS',
  11: 'RS',
  12: 'D-UP',
  13: 'D-DOWN',
  14: 'D-LEFT',
  15: 'D-RIGHT',
  16: 'HOME',
};

const BUTTON_NAMES_GENERIC: Record<number, string> = {
  0: 'A / ✕',
  1: 'B / ○',
  2: 'X / □',
  3: 'Y / △',
  4: 'LB / L1',
  5: 'RB / R1',
  6: 'LT / L2',
  7: 'RT / R2',
  8: 'VIEW / BACK',
  9: 'MENU / START',
  10: 'L3',
  11: 'R3',
  12: 'D-UP',
  13: 'D-DOWN',
  14: 'D-LEFT',
  15: 'D-RIGHT',
  16: 'HOME',
};

export function formatPadBinding(b: PadInputBinding, style: PadFamily = 'xbox'): string {
  if (b.kind === 'button') {
    const table =
      style === 'playstation'
        ? BUTTON_NAMES_PLAYSTATION
        : style === 'nintendo'
          ? BUTTON_NAMES_NINTENDO
          : style === 'generic'
            ? BUTTON_NAMES_GENERIC
            : BUTTON_NAMES_XBOX;
    return table[b.index] ?? `BTN ${b.index}`;
  }
  if (b.range === 'full') {
    return `TRIG AXIS ${b.index}${b.dir < 0 ? '-' : '+'}`;
  }
  if (b.index === 0) return b.dir < 0 ? 'L-STICK ←' : 'L-STICK →';
  if (b.index === 1) return b.dir < 0 ? 'L-STICK ↑' : 'L-STICK ↓';
  if (b.index === 2) return b.dir < 0 ? 'R-STICK ←' : 'R-STICK →';
  if (b.index === 3) return b.dir < 0 ? 'R-STICK ↑' : 'R-STICK ↓';
  return `AXIS ${b.index} ${b.dir < 0 ? '-' : '+'}`;
}

export function formatPadList(bindings: readonly PadInputBinding[], style: PadFamily = 'xbox'): string {
  if (!bindings || bindings.length === 0) return 'UNBOUND';
  return bindings.slice(0, 2).map((b) => formatPadBinding(b, style)).join(' / ');
}

export function formatGamepadName(rawId: string, index: number): string {
  const cleaned = rawId
    .replace(/\s*\([^)]*vendor:[^)]*\)/gi, '')
    .replace(/\s*\(STANDARD GAMEPAD[^)]*\)/gi, '')
    .replace(/\s*Standard Gamepad\s*/gi, '')
    .trim();
  const label = cleaned.length > 0 ? cleaned.slice(0, 28) : 'Game Controller';
  return `PAD ${index + 1} · ${label}`;
}

export function formatAssignmentShort(a: GamepadAssignment): string {
  if (a === 'auto') return 'AUTO PAD';
  if (a === 'none') return 'KB ONLY';
  return `PAD ${a + 1}`;
}
