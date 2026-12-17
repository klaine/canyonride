export type ControlAction =
  | 'throttle'
  | 'brake'
  | 'steerLeft'
  | 'steerRight'
  | 'jump'
  | 'fire'
  | 'reload'
  | 'whip'
  | 'nac'
  | 'superman'
  | 'camera';

export interface ControlActionMeta {
  id: ControlAction;
  label: string;
  hint: string;
}

export const CONTROL_ACTIONS: readonly ControlActionMeta[] = [
  { id: 'throttle', label: 'GAS / AIR FRONTFLIP', hint: 'Accelerate · Pitch forward in air' },
  { id: 'brake', label: 'BRAKE / AIR BACKFLIP', hint: 'Slow or stop · Pitch back in air' },
  { id: 'steerLeft', label: 'STEER LEFT / 360 L', hint: 'Carve left · Spin left in air' },
  { id: 'steerRight', label: 'STEER RIGHT / 360 R', hint: 'Carve right · Spin right in air' },
  { id: 'jump', label: 'PRELOAD / POP JUMP', hint: 'Hold to preload · Release to launch' },
  { id: 'fire', label: 'SHOOT PISTOL', hint: 'Fire desert revolver' },
  { id: 'reload', label: 'RELOAD PISTOL', hint: 'Fast trick reload while airborne' },
  { id: 'whip', label: 'TAILWHIP STUNT', hint: 'Hold in air (+ steer on keyboard)' },
  { id: 'nac', label: 'NAC-NAC STUNT', hint: 'Hold in air for one-handed pose' },
  { id: 'superman', label: 'SUPERMAN GRAB', hint: 'Hold in air for Superman pose' },
  { id: 'camera', label: 'CAMERA VIEW', hint: 'Cycle 3rd · Side · Top · Helmet' },
];

export type PadInputBinding =
  | { kind: 'button'; index: number }
  | { kind: 'axis'; index: number; dir: -1 | 1 };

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
  keys: Record<ControlAction, string[]>;
  pad: Record<ControlAction, PadInputBinding[]>;
}

export interface ControlProfile {
  players: [PlayerControlConfig, PlayerControlConfig, PlayerControlConfig, PlayerControlConfig];
}

export const CONTROLS_STORAGE_KEY = 'canyonride_controls_v1';

export function createDefaultPadBindings(): Record<ControlAction, PadInputBinding[]> {
  return {
    throttle: [
      { kind: 'button', index: 7 }, // RT / R2
      { kind: 'axis', index: 1, dir: -1 }, // L-Stick Up
    ],
    brake: [
      { kind: 'button', index: 6 }, // LT / L2
      { kind: 'axis', index: 1, dir: 1 }, // L-Stick Down
    ],
    steerLeft: [
      { kind: 'axis', index: 0, dir: -1 }, // L-Stick Left
      { kind: 'button', index: 14 }, // D-Pad Left
    ],
    steerRight: [
      { kind: 'axis', index: 0, dir: 1 }, // L-Stick Right
      { kind: 'button', index: 15 }, // D-Pad Right
    ],
    jump: [{ kind: 'button', index: 0 }], // A / Cross
    fire: [{ kind: 'button', index: 5 }], // RB / R1
    reload: [{ kind: 'button', index: 2 }], // X / Square
    whip: [{ kind: 'button', index: 4 }], // LB / L1
    nac: [{ kind: 'button', index: 3 }], // Y / Triangle
    superman: [{ kind: 'button', index: 1 }], // B / Circle
    camera: [{ kind: 'button', index: 8 }], // Back / View / Share
  };
}

export function createDefaultPlayerConfig(playerIndex: PlayerIndex): PlayerControlConfig {
  if (playerIndex === 0) {
    return {
      gamepad: 'auto',
      mouseAim: true,
      keys: {
        throttle: ['KeyW'],
        brake: ['KeyS'],
        steerLeft: ['KeyA'],
        steerRight: ['KeyD'],
        jump: ['Space'],
        fire: ['KeyF', 'Mouse0'],
        reload: ['KeyR', 'Mouse2'],
        whip: ['ShiftLeft'],
        nac: ['KeyQ'],
        superman: ['KeyE'],
        camera: ['KeyV'],
      },
      pad: createDefaultPadBindings(),
    };
  }
  if (playerIndex === 1) {
    return {
      gamepad: 'auto',
      mouseAim: false,
      keys: {
        throttle: ['ArrowUp'],
        brake: ['ArrowDown'],
        steerLeft: ['ArrowLeft'],
        steerRight: ['ArrowRight'],
        jump: ['ShiftRight', 'Numpad0'],
        fire: ['Enter', 'Slash', 'ControlRight', 'NumpadEnter', 'Numpad1'],
        reload: ['Period', 'Quote', 'Numpad2'],
        whip: ['Comma'],
        nac: ['BracketLeft'],
        superman: ['BracketRight'],
        camera: ['KeyC', 'Numpad3'],
      },
      pad: createDefaultPadBindings(),
    };
  }
  if (playerIndex === 2) {
    return {
      gamepad: 'auto',
      mouseAim: false,
      keys: {
        throttle: ['KeyI'],
        brake: ['KeyK'],
        steerLeft: ['KeyJ'],
        steerRight: ['KeyL'],
        jump: ['KeyU'],
        fire: ['KeyO'],
        reload: ['KeyH'],
        whip: ['KeyY'],
        nac: ['KeyN'],
        superman: ['KeyB'],
        camera: ['Digit7'],
      },
      pad: createDefaultPadBindings(),
    };
  }
  return {
    gamepad: 'auto',
    mouseAim: false,
    keys: {
      throttle: ['Numpad8'],
      brake: ['Numpad5'],
      steerLeft: ['Numpad4'],
      steerRight: ['Numpad6'],
      jump: ['NumpadAdd'],
      fire: ['Numpad7'],
      reload: ['Numpad9'],
      whip: ['NumpadMultiply'],
      nac: ['NumpadDivide'],
      superman: ['NumpadSubtract'],
      camera: ['Digit8'],
    },
    pad: createDefaultPadBindings(),
  };
}

export function createDefaultControlProfile(): ControlProfile {
  return {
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
      keys,
      pad,
    };
  };
  return {
    players: [
      clonePlayer(src.players[0]),
      clonePlayer(src.players[1]),
      clonePlayer(src.players[2]),
      clonePlayer(src.players[3]),
    ],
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
    return { kind: 'axis', index: r.index, dir: r.dir };
  }
  return null;
}

function sanitizePlayerConfig(raw: unknown, fallback: PlayerControlConfig): PlayerControlConfig {
  if (!raw || typeof raw !== 'object') return fallback;
  const r = raw as Record<string, unknown>;
  let gamepad: GamepadAssignment = fallback.gamepad;
  if (r.gamepad === 'auto' || r.gamepad === 'none') {
    gamepad = r.gamepad;
  } else if (typeof r.gamepad === 'number' && Number.isInteger(r.gamepad) && r.gamepad >= 0 && r.gamepad <= 7) {
    gamepad = r.gamepad;
  }
  const mouseAim = typeof r.mouseAim === 'boolean' ? r.mouseAim : fallback.mouseAim;

  const keys = {} as Record<ControlAction, string[]>;
  const pad = {} as Record<ControlAction, PadInputBinding[]>;
  const rawKeys = (r.keys && typeof r.keys === 'object' ? r.keys : {}) as Record<string, unknown>;
  const rawPad = (r.pad && typeof r.pad === 'object' ? r.pad : {}) as Record<string, unknown>;

  for (const { id } of CONTROL_ACTIONS) {
    if (Array.isArray(rawKeys[id])) {
      keys[id] = (rawKeys[id] as unknown[]).filter((v): v is string => typeof v === 'string' && v.length > 0).slice(0, 6);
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
  return { gamepad, mouseAim, keys, pad };
}

export function loadControlProfile(): ControlProfile {
  const def = createDefaultControlProfile();
  try {
    const saved = window.localStorage.getItem(CONTROLS_STORAGE_KEY);
    if (!saved) return def;
    const parsed = JSON.parse(saved) as Record<string, unknown>;
    if (Array.isArray(parsed.players)) {
      const arr = parsed.players as unknown[];
      return {
        players: [
          sanitizePlayerConfig(arr[0], def.players[0]),
          sanitizePlayerConfig(arr[1], def.players[1]),
          sanitizePlayerConfig(arr[2], def.players[2]),
          sanitizePlayerConfig(arr[3], def.players[3]),
        ],
      };
    }
    // Migrate legacy v1 { p1, p2 } profile seamlessly
    return {
      players: [
        sanitizePlayerConfig(parsed.p1, def.players[0]),
        sanitizePlayerConfig(parsed.p2, def.players[1]),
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
    window.localStorage.setItem(CONTROLS_STORAGE_KEY, JSON.stringify(profile));
  } catch {
    // ignore restricted storage errors
  }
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

export function formatPadBinding(b: PadInputBinding): string {
  if (b.kind === 'button') {
    const names: Record<number, string> = {
      0: 'A / ✕',
      1: 'B / ○',
      2: 'X / □',
      3: 'Y / △',
      4: 'LB / L1',
      5: 'RB / R1',
      6: 'LT / L2',
      7: 'RT / R2',
      8: 'VIEW / SHARE',
      9: 'MENU / OPT',
      10: 'L3',
      11: 'R3',
      12: 'D-UP',
      13: 'D-DOWN',
      14: 'D-LEFT',
      15: 'D-RIGHT',
      16: 'HOME',
    };
    return names[b.index] ?? `BTN ${b.index}`;
  }
  if (b.index === 0) return b.dir < 0 ? 'L-STICK ←' : 'L-STICK →';
  if (b.index === 1) return b.dir < 0 ? 'L-STICK ↑' : 'L-STICK ↓';
  if (b.index === 2) return b.dir < 0 ? 'R-STICK ←' : 'R-STICK →';
  if (b.index === 3) return b.dir < 0 ? 'R-STICK ↑' : 'R-STICK ↓';
  return `AXIS ${b.index} ${b.dir < 0 ? '-' : '+'}`;
}

export function formatPadList(bindings: readonly PadInputBinding[]): string {
  if (!bindings || bindings.length === 0) return 'UNBOUND';
  return bindings.slice(0, 2).map(formatPadBinding).join(' / ');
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
