import {
  CONTROL_ACTIONS,
  createDefaultControlProfile,
  createDefaultPlayerConfig,
  formatAssignmentShort,
  formatGamepadName,
  formatKeyCode,
  formatKeyList,
  formatPadBinding,
  formatPadList,
  MAX_PLAYERS,
  type ControlAction,
  type ControlProfile,
  type GamepadAssignment,
  type PadInputBinding,
  type PlayerIndex,
} from '../core/ControlBindings';
import type { ConnectedGamepadInfo, InputManager } from '../core/InputManager';

type CaptureMode =
  | null
  | { kind: 'key'; player: PlayerIndex; action: ControlAction }
  | { kind: 'pad'; player: PlayerIndex; action: ControlAction }
  | { kind: 'assign_pad'; player: PlayerIndex };

export class ControlsModal {
  private readonly overlay = document.getElementById('controls-overlay')!;
  private readonly closeXBtn = document.getElementById('controls-close-x') as HTMLButtonElement;
  private readonly doneBtn = document.getElementById('controls-done-btn') as HTMLButtonElement;
  private readonly resetPlayerBtn = document.getElementById('controls-reset-player-btn') as HTMLButtonElement;
  private readonly resetAllBtn = document.getElementById('controls-reset-all-btn') as HTMLButtonElement;
  private readonly padsStrip = document.getElementById('controls-pads-strip')!;
  private readonly tabBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('.controls-player-tab'));
  private readonly presetBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-ctrl-preset]'));
  private readonly padSelect = document.getElementById('controls-pad-select') as HTMLSelectElement;
  private readonly detectPadBtn = document.getElementById('controls-detect-pad-btn') as HTMLButtonElement;
  private readonly mouseAimPills = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-ctrl-mouse-aim]'));
  private readonly captureStatus = document.getElementById('controls-capture-status')!;
  private readonly bindingsBody = document.getElementById('controls-bindings-body')!;

  private readonly input: InputManager;
  private readonly onCloseCb: () => void;

  private isOpen = false;
  private activePlayer: PlayerIndex = 0;
  private capture: CaptureMode = null;
  private lastPadsSig = '';
  private captureArmTimeMs = 0;

  private readonly onKeyDownBound: (e: KeyboardEvent) => void;
  private readonly onMouseDownBound: (e: MouseEvent) => void;
  private readonly onPadEventBound: () => void;

  constructor(input: InputManager, onClose: () => void) {
    this.input = input;
    this.onCloseCb = onClose;

    this.closeXBtn.addEventListener('click', () => this.close());
    this.doneBtn.addEventListener('click', () => this.close());
    this.overlay.addEventListener('click', (e) => {
      if (e.target === this.overlay && !this.capture) this.close();
    });

    for (const tab of this.tabBtns) {
      tab.addEventListener('click', () => {
        tab.blur();
        this.cancelCapture();
        const parsed = parseInt(tab.dataset.playerTab ?? '0', 10);
        this.activePlayer = (parsed >= 0 && parsed < MAX_PLAYERS ? parsed : 0) as PlayerIndex;
        this.renderAll();
      });
    }

    for (const btn of this.presetBtns) {
      btn.addEventListener('click', () => {
        btn.blur();
        this.cancelCapture();
        this.applyPreset(btn.dataset.ctrlPreset ?? '');
      });
    }

    this.padSelect.addEventListener('change', () => {
      this.cancelCapture();
      const raw = this.padSelect.value;
      const val: GamepadAssignment = raw === 'auto' ? 'auto' : raw === 'none' ? 'none' : parseInt(raw, 10);
      this.assignGamepad(this.activePlayer, Number.isNaN(val as number) ? 'auto' : val);
    });

    this.detectPadBtn.addEventListener('click', () => {
      this.detectPadBtn.blur();
      if (this.capture?.kind === 'assign_pad') {
        this.cancelCapture();
      } else {
        this.startCapture({ kind: 'assign_pad', player: this.activePlayer });
      }
    });

    for (const pill of this.mouseAimPills) {
      pill.addEventListener('click', () => {
        pill.blur();
        const enabled = pill.dataset.ctrlMouseAim === 'on';
        const prof = this.input.getControlProfile();
        if (enabled) {
          for (let i = 0; i < MAX_PLAYERS; i++) prof.players[i].mouseAim = false;
        }
        prof.players[this.activePlayer].mouseAim = enabled;
        this.input.setControlProfile(prof);
        this.renderAll();
      });
    }

    this.resetPlayerBtn.addEventListener('click', () => {
      this.resetPlayerBtn.blur();
      this.cancelCapture();
      const prof = this.input.getControlProfile();
      prof.players[this.activePlayer] = createDefaultPlayerConfig(this.activePlayer);
      this.input.setControlProfile(prof);
      this.setStatus(`RESET PLAYER ${this.activePlayer + 1} CONTROLS TO DEFAULTS`);
      this.renderAll();
    });

    this.resetAllBtn.addEventListener('click', () => {
      this.resetAllBtn.blur();
      this.cancelCapture();
      this.input.setControlProfile(createDefaultControlProfile());
      this.setStatus('RESET ALL P1–P4 CONTROLS TO DEFAULTS');
      this.renderAll();
    });

    this.onKeyDownBound = (e) => {
      if (!this.isOpen) return;
      if (!this.capture) {
        if (e.code === 'Escape') {
          e.preventDefault();
          this.close();
        }
        return;
      }
      e.preventDefault();
      e.stopPropagation();

      if (e.code === 'Escape') {
        this.cancelCapture();
        return;
      }
      if (this.capture.kind === 'key') {
        if (e.code === 'Backspace' || e.code === 'Delete') {
          this.applyKeyBinding(this.capture.player, this.capture.action, null);
          return;
        }
        const code = e.code || (e.key.length === 1 ? `Key${e.key.toUpperCase()}` : e.key);
        this.applyKeyBinding(this.capture.player, this.capture.action, code);
      } else if (this.capture.kind === 'pad' && (e.code === 'Backspace' || e.code === 'Delete')) {
        this.applyPadBinding(this.capture.player, this.capture.action, null);
      }
    };

    this.onMouseDownBound = (e) => {
      if (!this.isOpen || !this.capture || this.capture.kind !== 'key') return;
      // Ignore the opening click itself (within 80ms)
      if (performance.now() - this.captureArmTimeMs < 80) return;
      e.preventDefault();
      e.stopPropagation();
      const mouseCode = `Mouse${e.button}`;
      this.applyKeyBinding(this.capture.player, this.capture.action, mouseCode);
    };

    this.onPadEventBound = () => {
      if (this.isOpen) this.renderPadsStrip(true);
    };

    window.addEventListener('keydown', this.onKeyDownBound, true);
    window.addEventListener('mousedown', this.onMouseDownBound, true);
    window.addEventListener('gamepadconnected', this.onPadEventBound);
    window.addEventListener('gamepaddisconnected', this.onPadEventBound);
  }

  get openState(): boolean {
    return this.isOpen;
  }

  open(initialPlayer: PlayerIndex = 0): void {
    this.isOpen = true;
    this.activePlayer = initialPlayer;
    this.capture = null;
    this.input.isCapturingBinding = true;
    this.overlay.classList.remove('hidden');
    this.setStatus('');
    this.renderAll();
  }

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.capture = null;
    this.input.isCapturingBinding = false;
    this.overlay.classList.add('hidden');
    this.onCloseCb();
  }

  /** Called every frame while the modal is open to refresh live controller activity & detect gamepad capture inputs. */
  tick(): void {
    if (!this.isOpen) return;
    this.renderPadsStrip(false);

    if (this.capture && (this.capture.kind === 'assign_pad' || this.capture.kind === 'pad')) {
      if (performance.now() - this.captureArmTimeMs < 140) return;
      const prof = this.input.getControlProfile();
      const cfg = prof.players[this.capture.player];
      const filterIdx =
        this.capture.kind === 'pad' && typeof cfg.gamepad === 'number' ? cfg.gamepad : undefined;
      const hit = this.input.detectFreshPadInput(filterIdx);
      if (hit) {
        if (this.capture.kind === 'assign_pad') {
          this.assignGamepad(this.capture.player, hit.padIndex);
          this.setStatus(`ASSIGNED PAD ${hit.padIndex + 1} TO PLAYER ${this.capture.player + 1}`);
          this.capture = null;
          this.renderAll();
        } else {
          // If player was on 'none', auto-assign the pad they just pressed!
          if (cfg.gamepad === 'none') {
            this.assignGamepad(this.capture.player, hit.padIndex);
          }
          this.applyPadBinding(this.capture.player, this.capture.action, hit.binding);
        }
      }
    }
  }

  private setStatus(msg: string): void {
    this.captureStatus.textContent = msg;
    this.captureStatus.classList.toggle('hidden', msg.length === 0);
  }

  private startCapture(mode: CaptureMode): void {
    this.capture = mode;
    this.captureArmTimeMs = performance.now();
    if (mode?.kind === 'assign_pad') {
      this.setStatus(`PRESS ANY BUTTON ON A CONTROLLER FOR PLAYER ${mode.player + 1} · ESC TO CANCEL`);
    } else if (mode?.kind === 'key') {
      const meta = CONTROL_ACTIONS.find((a) => a.id === mode.action);
      this.setStatus(`PRESS A KEY OR MOUSE BUTTON FOR "${meta?.label ?? mode.action}" · BACKSPACE CLEARS · ESC CANCELS`);
    } else if (mode?.kind === 'pad') {
      const meta = CONTROL_ACTIONS.find((a) => a.id === mode.action);
      this.setStatus(`PRESS A CONTROLLER BUTTON / STICK FOR "${meta?.label ?? mode.action}" · BACKSPACE CLEARS · ESC CANCELS`);
    }
    this.renderAll();
  }

  private cancelCapture(): void {
    if (!this.capture) return;
    this.capture = null;
    this.setStatus('');
    this.renderAll();
  }

  private assignGamepad(player: PlayerIndex, assignment: GamepadAssignment): void {
    const prof = this.input.getControlProfile();
    prof.players[player].gamepad = assignment;
    // Prevent two players from being explicitly locked onto the exact same physical controller
    if (typeof assignment === 'number') {
      for (let i = 0; i < MAX_PLAYERS; i++) {
        if (i !== player && prof.players[i].gamepad === assignment) {
          prof.players[i].gamepad = 'none';
        }
      }
    }
    this.input.setControlProfile(prof);
    this.renderAll();
  }

  private applyKeyBinding(player: PlayerIndex, action: ControlAction, code: string | null): void {
    const prof = this.input.getControlProfile();
    const cfg = prof.players[player];
    if (code === null) {
      cfg.keys[action] = [];
      this.setStatus(`CLEARED KEY BINDING FOR ${action.toUpperCase()}`);
    } else {
      // Remove duplicate key from other actions on the same player so keys never fight each other
      for (const { id } of CONTROL_ACTIONS) {
        if (id !== action) {
          cfg.keys[id] = cfg.keys[id].filter((k) => k !== code);
        }
      }
      cfg.keys[action] = [code];
      this.setStatus(`BOUND P${player + 1} ${action.toUpperCase()} → ${formatKeyCode(code)}`);
    }
    this.capture = null;
    this.input.setControlProfile(prof);
    this.renderAll();
  }

  private applyPadBinding(player: PlayerIndex, action: ControlAction, binding: PadInputBinding | null): void {
    const prof = this.input.getControlProfile();
    const cfg = prof.players[player];
    if (binding === null) {
      cfg.pad[action] = [];
      this.setStatus(`CLEARED CONTROLLER BINDING FOR ${action.toUpperCase()}`);
    } else {
      cfg.pad[action] = [binding];
      this.setStatus(`BOUND P${player + 1} ${action.toUpperCase()} → ${formatPadBinding(binding)}`);
    }
    this.capture = null;
    this.input.setControlProfile(prof);
    this.renderAll();
  }

  private applyPreset(preset: string): void {
    const prof = this.input.getControlProfile();
    const pads = this.input.getConnectedGamepads();
    const padAt = (slot: number) => pads[slot]?.index ?? slot;

    if (preset === 'auto-all') {
      for (let i = 0; i < MAX_PLAYERS; i++) {
        prof.players[i].gamepad = 'auto';
        prof.players[i].mouseAim = i === 0;
      }
      this.setStatus('APPLIED PRESET: ALL PLAYERS AUTO-ASSIGN CONNECTED CONTROLLERS');
    } else if (preset === 'kb-pads') {
      prof.players[0].gamepad = 'none';
      prof.players[0].mouseAim = true;
      for (let i = 1; i < MAX_PLAYERS; i++) {
        prof.players[i].gamepad = padAt(i - 1);
        prof.players[i].mouseAim = false;
      }
      this.setStatus('APPLIED PRESET: P1 KEYBOARD+MOUSE · P2–P4 GAME CONTROLLERS');
    } else if (preset === 'all-pads') {
      for (let i = 0; i < MAX_PLAYERS; i++) {
        prof.players[i].gamepad = padAt(i);
        prof.players[i].mouseAim = false;
      }
      this.setStatus('APPLIED PRESET: P1–P4 ASSIGNED TO PADS 1–4');
    } else if (preset === 'shared-kb') {
      for (let i = 0; i < MAX_PLAYERS; i++) {
        prof.players[i].gamepad = 'none';
        prof.players[i].mouseAim = i === 0;
      }
      this.setStatus('APPLIED PRESET: SHARED KEYBOARD (WASD · ARROWS · IJKL · NUMPAD)');
    }
    this.input.setControlProfile(prof);
    this.renderAll();
  }

  private renderPadsStrip(force: boolean): void {
    const pads: ConnectedGamepadInfo[] = this.input.getConnectedGamepads();
    const resolved = this.input.getResolvedPadIndices();
    const sig =
      pads.map((p) => `${p.index}:${p.id}:${p.activeNow ? 1 : 0}`).join('|') +
      `#${resolved.join(',')}`;
    if (!force && sig === this.lastPadsSig) return;
    this.lastPadsSig = sig;

    this.padsStrip.replaceChildren();
    if (pads.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'controls-pad-empty';
      empty.textContent =
        'No game controllers detected — plug in USB/Bluetooth & press any button on a controller to wake it up.';
      this.padsStrip.appendChild(empty);
      return;
    }

    for (const pad of pads) {
      const pill = document.createElement('div');
      pill.className = `controls-pad-chip${pad.activeNow ? ' is-active' : ''}`;
      const ownerIdx = resolved.indexOf(pad.index);
      const owner = ownerIdx >= 0 ? `P${ownerIdx + 1}` : 'FREE';
      const ownerCls = ownerIdx >= 0 ? `p${ownerIdx + 1}` : 'free';
      pill.innerHTML = `<span class="pad-live-dot"></span><span class="pad-chip-name"></span><span class="pad-owner-tag ${ownerCls}">${owner}</span>`;
      const nameEl = pill.querySelector('.pad-chip-name');
      if (nameEl) nameEl.textContent = formatGamepadName(pad.id, pad.index);
      this.padsStrip.appendChild(pill);
    }
  }

  private renderAll(): void {
    const prof: ControlProfile = this.input.getControlProfile();
    const cfg = prof.players[this.activePlayer];
    const pads = this.input.getConnectedGamepads();

    for (const tab of this.tabBtns) {
      const idx = parseInt(tab.dataset.playerTab ?? '0', 10);
      if (idx < 0 || idx >= MAX_PLAYERS) continue;
      const pCfg = prof.players[idx];
      tab.classList.toggle('active', idx === this.activePlayer);
      const badge = tab.querySelector('.tab-pad-badge');
      if (badge) badge.textContent = formatAssignmentShort(pCfg.gamepad);
    }

    this.renderPadsStrip(true);

    // Populate controller dropdown options dynamically with live connected pad names
    const padByIdx = new Map(pads.map((p) => [p.index, p]));
    const maxSlot = Math.max(3, ...pads.map((p) => p.index));
    const desiredVal = typeof cfg.gamepad === 'number' ? String(cfg.gamepad) : cfg.gamepad;
    this.padSelect.replaceChildren();

    const addOpt = (value: string, label: string) => {
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = label;
      this.padSelect.appendChild(opt);
    };
    addOpt('auto', 'Auto (First Unclaimed Controller)');
    addOpt('none', 'None (Keyboard / Mouse Only)');
    for (let i = 0; i <= maxSlot; i++) {
      const conn = padByIdx.get(i);
      const label = conn ? formatGamepadName(conn.id, i) : `PAD ${i + 1} (Not Connected)`;
      addOpt(String(i), label);
    }
    this.padSelect.value = desiredVal;

    const listeningAssign = this.capture?.kind === 'assign_pad';
    this.detectPadBtn.classList.toggle('is-listening', listeningAssign);
    this.detectPadBtn.textContent = listeningAssign ? 'PRESS ANY PAD BUTTON...' : 'PRESS PAD TO ASSIGN';

    for (const pill of this.mouseAimPills) {
      pill.classList.toggle('active', (pill.dataset.ctrlMouseAim === 'on') === cfg.mouseAim);
    }

    this.resetPlayerBtn.textContent = `RESET P${this.activePlayer + 1} DEFAULTS`;

    // Render remapping rows
    this.bindingsBody.replaceChildren();
    for (const meta of CONTROL_ACTIONS) {
      const row = document.createElement('div');
      row.className = 'controls-bind-row';

      const info = document.createElement('div');
      info.className = 'controls-bind-action';
      const title = document.createElement('strong');
      title.textContent = meta.label;
      const hint = document.createElement('span');
      hint.textContent = meta.hint;
      info.append(title, hint);

      const keyBtn = document.createElement('button');
      keyBtn.type = 'button';
      const listeningKey =
        this.capture?.kind === 'key' &&
        this.capture.player === this.activePlayer &&
        this.capture.action === meta.id;
      keyBtn.className = `controls-bind-btn${listeningKey ? ' is-listening' : ''}${cfg.keys[meta.id].length === 0 ? ' is-unbound' : ''}`;
      keyBtn.textContent = listeningKey ? 'PRESS KEY / CLICK...' : formatKeyList(cfg.keys[meta.id]);
      keyBtn.title = 'Click to bind a keyboard key or mouse button (Backspace clears)';
      keyBtn.addEventListener('click', () => {
        keyBtn.blur();
        if (listeningKey) this.cancelCapture();
        else this.startCapture({ kind: 'key', player: this.activePlayer, action: meta.id });
      });

      const padBtn = document.createElement('button');
      padBtn.type = 'button';
      const listeningPad =
        this.capture?.kind === 'pad' &&
        this.capture.player === this.activePlayer &&
        this.capture.action === meta.id;
      padBtn.className = `controls-bind-btn pad-col${listeningPad ? ' is-listening' : ''}${cfg.pad[meta.id].length === 0 ? ' is-unbound' : ''}`;
      padBtn.textContent = listeningPad ? 'PRESS PAD BTN...' : formatPadList(cfg.pad[meta.id]);
      padBtn.title = 'Click to bind a game controller button, trigger, or stick direction';
      padBtn.addEventListener('click', () => {
        padBtn.blur();
        if (listeningPad) this.cancelCapture();
        else this.startCapture({ kind: 'pad', player: this.activePlayer, action: meta.id });
      });

      row.append(info, keyBtn, padBtn);
      this.bindingsBody.appendChild(row);
    }
  }
}
