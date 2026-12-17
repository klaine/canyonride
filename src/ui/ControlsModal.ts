import {
  canCoBindActions,
  CONTROL_ACTIONS,
  createDefaultControlProfile,
  createDefaultPlayerConfig,
  createPadPresetBindings,
  formatAssignmentShort,
  formatGamepadName,
  formatKeyCode,
  formatPadBinding,
  MAX_PLAYERS,
  padBindingsEqual,
  type AimStickMode,
  type ControlAction,
  type ControlProfile,
  type GamepadAssignment,
  type PadFamily,
  type PadGlyphStyle,
  type PadInputBinding,
  type PadPresetId,
  type PlayerControlConfig,
  type PlayerIndex,
} from '../core/ControlBindings';
import type { ConnectedGamepadInfo, InputManager } from '../core/InputManager';

type BindSlot = 0 | 1;

type CaptureMode =
  | null
  | { kind: 'key'; player: PlayerIndex; action: ControlAction; slot: BindSlot }
  | { kind: 'pad'; player: PlayerIndex; action: ControlAction; slot: BindSlot }
  | { kind: 'assign_pad'; player: PlayerIndex };

const PAD_PRESETS: readonly PadPresetId[] = ['xbox-racing', 'bumper-jumper', 'trigger-shooter'];

function matchPadPreset(cfg: PlayerControlConfig): PadPresetId | null {
  for (const presetId of PAD_PRESETS) {
    const preset = createPadPresetBindings(presetId);
    let matches = true;
    for (const { id } of CONTROL_ACTIONS) {
      const a = cfg.pad[id];
      const b = preset[id];
      if (a.length !== b.length) {
        matches = false;
        break;
      }
      for (let i = 0; i < a.length; i++) {
        if (!padBindingsEqual(a[i], b[i])) {
          matches = false;
          break;
        }
      }
      if (!matches) break;
    }
    if (matches) return presetId;
  }
  return null;
}

export class ControlsModal {
  private readonly overlay = document.getElementById('controls-overlay')!;
  private readonly closeXBtn = document.getElementById('controls-close-x') as HTMLButtonElement;
  private readonly doneBtn = document.getElementById('controls-done-btn') as HTMLButtonElement;
  private readonly resetPlayerBtn = document.getElementById('controls-reset-player-btn') as HTMLButtonElement;
  private readonly resetAllBtn = document.getElementById('controls-reset-all-btn') as HTMLButtonElement;
  private readonly padsStrip = document.getElementById('controls-pads-strip')!;
  private readonly tabBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('.controls-player-tab'));
  private readonly presetBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-ctrl-preset]'));
  private readonly padLayoutBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-pad-layout]'));
  private readonly padGlyphBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-pad-glyph]'));
  private readonly padAimStickBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-pad-aim-stick]'));
  private readonly padInvertAimBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-pad-invert-aim]'));
  private readonly padInvertPitchBtns = Array.from(
    document.querySelectorAll<HTMLButtonElement>('[data-pad-invert-pitch]')
  );
  private readonly padRumbleBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-pad-rumble]'));
  private readonly deadzoneInput = document.getElementById('ctrl-pad-deadzone') as HTMLInputElement | null;
  private readonly deadzoneVal = document.getElementById('ctrl-pad-deadzone-val');
  private readonly steerSensInput = document.getElementById('ctrl-pad-steer-sens') as HTMLInputElement | null;
  private readonly steerSensVal = document.getElementById('ctrl-pad-steer-sens-val');
  private readonly aimSensInput = document.getElementById('ctrl-pad-aim-sens') as HTMLInputElement | null;
  private readonly aimSensVal = document.getElementById('ctrl-pad-aim-sens-val');
  private readonly tuningSummaryMeta = document.getElementById('controls-tuning-summary-meta');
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

    for (const btn of this.padLayoutBtns) {
      btn.addEventListener('click', () => {
        btn.blur();
        this.cancelCapture();
        const layout = btn.dataset.padLayout as PadPresetId | undefined;
        if (!layout) return;
        const prof = this.input.getControlProfile();
        prof.players[this.activePlayer].pad = createPadPresetBindings(layout);
        this.input.setControlProfile(prof);
        const label =
          layout === 'bumper-jumper'
            ? 'BUMPER JUMPER (LB POP · RB SHOOT · RT/LT GAS/BRAKE)'
            : layout === 'trigger-shooter'
              ? 'TRIGGER SHOOTER (RT SHOOT · LT POP · A/B GAS/BRAKE)'
              : 'XBOX RACING (RT/LT GAS/BRAKE · RB SHOOT · A POP · LB WHIP)';
        this.setStatus(`APPLIED P${this.activePlayer + 1} PAD LAYOUT: ${label}`);
        this.renderAll();
      });
    }

    for (const btn of this.padGlyphBtns) {
      btn.addEventListener('click', () => {
        btn.blur();
        const style = btn.dataset.padGlyph as PadGlyphStyle | undefined;
        if (!style) return;
        const prof = this.input.getControlProfile();
        prof.players[this.activePlayer].padSettings.glyphStyle = style;
        this.input.setControlProfile(prof);
        this.renderAll();
      });
    }

    for (const btn of this.padAimStickBtns) {
      btn.addEventListener('click', () => {
        btn.blur();
        const mode = btn.dataset.padAimStick as AimStickMode | undefined;
        if (!mode) return;
        const prof = this.input.getControlProfile();
        prof.players[this.activePlayer].padSettings.aimStick = mode;
        this.input.setControlProfile(prof);
        this.renderAll();
      });
    }

    for (const btn of this.padInvertAimBtns) {
      btn.addEventListener('click', () => {
        btn.blur();
        const prof = this.input.getControlProfile();
        prof.players[this.activePlayer].padSettings.invertAimY = btn.dataset.padInvertAim === 'on';
        this.input.setControlProfile(prof);
        this.renderAll();
      });
    }

    for (const btn of this.padInvertPitchBtns) {
      btn.addEventListener('click', () => {
        btn.blur();
        const prof = this.input.getControlProfile();
        prof.players[this.activePlayer].padSettings.invertPitchY = btn.dataset.padInvertPitch === 'on';
        this.input.setControlProfile(prof);
        this.renderAll();
      });
    }

    for (const btn of this.padRumbleBtns) {
      btn.addEventListener('click', () => {
        btn.blur();
        const on = btn.dataset.padRumble === 'on';
        const prof = this.input.getControlProfile();
        prof.players[this.activePlayer].padSettings.rumble = on;
        this.input.setControlProfile(prof);
        this.renderAll();
      });
    }

    this.deadzoneInput?.addEventListener('input', () => {
      if (!this.deadzoneInput) return;
      const pct = parseInt(this.deadzoneInput.value, 10);
      if (!Number.isFinite(pct)) return;
      const prof = this.input.getControlProfile();
      prof.players[this.activePlayer].padSettings.deadzone = pct / 100;
      this.input.setControlProfile(prof);
      this.renderTuningUI(prof.players[this.activePlayer]);
    });

    this.steerSensInput?.addEventListener('input', () => {
      if (!this.steerSensInput) return;
      const pct = parseInt(this.steerSensInput.value, 10);
      if (!Number.isFinite(pct)) return;
      const prof = this.input.getControlProfile();
      prof.players[this.activePlayer].padSettings.steerSensitivity = pct / 100;
      this.input.setControlProfile(prof);
      this.renderTuningUI(prof.players[this.activePlayer]);
    });

    this.aimSensInput?.addEventListener('input', () => {
      if (!this.aimSensInput) return;
      const pct = parseInt(this.aimSensInput.value, 10);
      if (!Number.isFinite(pct)) return;
      const prof = this.input.getControlProfile();
      prof.players[this.activePlayer].padSettings.aimSensitivity = pct / 100;
      this.input.setControlProfile(prof);
      this.renderTuningUI(prof.players[this.activePlayer]);
    });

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
      this.setStatus(`RESET PLAYER ${this.activePlayer + 1} CONTROLS & TUNING TO DEFAULTS`);
      this.renderAll();
    });

    this.resetAllBtn.addEventListener('click', () => {
      this.resetAllBtn.blur();
      this.cancelCapture();
      this.input.setControlProfile(createDefaultControlProfile());
      this.setStatus('RESET ALL P1–P4 CONTROLS & TUNING TO DEFAULTS');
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
          this.applyKeyBinding(this.capture.player, this.capture.action, this.capture.slot, null);
          return;
        }
        const code = e.code || (e.key.length === 1 ? `Key${e.key.toUpperCase()}` : e.key);
        this.applyKeyBinding(this.capture.player, this.capture.action, this.capture.slot, code);
      } else if (this.capture.kind === 'pad' && (e.code === 'Backspace' || e.code === 'Delete')) {
        this.applyPadBinding(this.capture.player, this.capture.action, this.capture.slot, null);
      }
    };

    this.onMouseDownBound = (e) => {
      if (!this.isOpen || !this.capture || this.capture.kind !== 'key') return;
      // Ignore the opening click itself (within 80ms)
      if (performance.now() - this.captureArmTimeMs < 80) return;
      e.preventDefault();
      e.stopPropagation();
      const mouseCode = `Mouse${e.button}`;
      this.applyKeyBinding(this.capture.player, this.capture.action, this.capture.slot, mouseCode);
    };

    this.onPadEventBound = () => {
      if (this.isOpen) {
        this.renderPadsStrip(true);
        this.renderAll();
      }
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
          this.applyPadBinding(this.capture.player, this.capture.action, this.capture.slot, hit.binding);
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
    if (mode?.kind === 'assign_pad' || mode?.kind === 'pad') {
      this.input.capturePadBaseline();
    }
    if (mode?.kind === 'assign_pad') {
      this.setStatus(`PRESS ANY BUTTON ON A CONTROLLER FOR PLAYER ${mode.player + 1} · ESC TO CANCEL`);
    } else if (mode?.kind === 'key') {
      const meta = CONTROL_ACTIONS.find((a) => a.id === mode.action);
      const slotTag = mode.slot === 1 ? ' (ALT)' : '';
      this.setStatus(
        `PRESS A KEY OR MOUSE BUTTON FOR "${meta?.label ?? mode.action}"${slotTag} · BACKSPACE CLEARS · ESC CANCELS`
      );
    } else if (mode?.kind === 'pad') {
      const meta = CONTROL_ACTIONS.find((a) => a.id === mode.action);
      const slotTag = mode.slot === 1 ? ' (ALT)' : '';
      this.setStatus(
        `PRESS A CONTROLLER BUTTON, TRIGGER, OR STICK FOR "${meta?.label ?? mode.action}"${slotTag} · BACKSPACE CLEARS · ESC CANCELS`
      );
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

  private applyKeyBinding(player: PlayerIndex, action: ControlAction, slot: BindSlot, code: string | null): void {
    const prof = this.input.getControlProfile();
    const cfg = prof.players[player];
    const metaLabel = CONTROL_ACTIONS.find((a) => a.id === action)?.label ?? action.toUpperCase();

    if (code === null) {
      const next = [...cfg.keys[action]];
      if (slot < next.length) next.splice(slot, 1);
      cfg.keys[action] = next;
      this.setStatus(`CLEARED ${slot === 1 ? 'ALT ' : ''}KEY BINDING FOR ${metaLabel}`);
    } else {
      const movedFrom: string[] = [];
      for (const other of CONTROL_ACTIONS) {
        if (!canCoBindActions(action, other.id) && cfg.keys[other.id].includes(code)) {
          cfg.keys[other.id] = cfg.keys[other.id].filter((k) => k !== code);
          movedFrom.push(other.label);
        }
      }
      const next = [...cfg.keys[action]];
      const existingIdx = next.indexOf(code);
      if (existingIdx >= 0 && existingIdx !== slot) {
        next.splice(existingIdx, 1);
      }
      if (slot === 0) {
        next[0] = code;
      } else if (next.length === 0) {
        next[0] = code;
      } else {
        next[1] = code;
      }
      cfg.keys[action] = next.filter(Boolean).slice(0, 6);
      const movedTxt = movedFrom.length > 0 ? ` (MOVED FROM ${movedFrom[0]})` : '';
      this.setStatus(`BOUND P${player + 1} ${metaLabel} → ${formatKeyCode(code)}${movedTxt}`);
    }
    this.capture = null;
    this.input.setControlProfile(prof);
    this.renderAll();
  }

  private applyPadBinding(
    player: PlayerIndex,
    action: ControlAction,
    slot: BindSlot,
    binding: PadInputBinding | null
  ): void {
    const prof = this.input.getControlProfile();
    const cfg = prof.players[player];
    const metaLabel = CONTROL_ACTIONS.find((a) => a.id === action)?.label ?? action.toUpperCase();
    const glyphStyle = this.input.getPlayerPadGlyphStyle(player);

    if (binding === null) {
      const next = [...cfg.pad[action]];
      if (slot < next.length) next.splice(slot, 1);
      cfg.pad[action] = next;
      this.setStatus(`CLEARED ${slot === 1 ? 'ALT ' : ''}CONTROLLER BINDING FOR ${metaLabel}`);
    } else {
      const movedFrom: string[] = [];
      for (const other of CONTROL_ACTIONS) {
        if (!canCoBindActions(action, other.id)) {
          const filtered = cfg.pad[other.id].filter((b) => !padBindingsEqual(b, binding));
          if (filtered.length !== cfg.pad[other.id].length) {
            cfg.pad[other.id] = filtered;
            movedFrom.push(other.label);
          }
        }
      }
      const next = cfg.pad[action].map((b) => ({ ...b }));
      const dupIdx = next.findIndex((b) => padBindingsEqual(b, binding));
      if (dupIdx >= 0 && dupIdx !== slot) {
        next.splice(dupIdx, 1);
      }
      if (slot === 0) {
        next[0] = binding;
      } else if (next.length === 0) {
        next[0] = binding;
      } else {
        next[1] = binding;
      }
      cfg.pad[action] = next.slice(0, 4);
      const movedTxt = movedFrom.length > 0 ? ` (MOVED FROM ${movedFrom[0]})` : '';
      this.setStatus(`BOUND P${player + 1} ${metaLabel} → ${formatPadBinding(binding, glyphStyle)}${movedTxt}`);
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
      pads
        .map((p) => `${p.index}:${p.id}:${p.mapping}:${p.activeNow ? 1 : 0}:${p.lastInputLabel}`)
        .join('|') + `#${resolved.join(',')}`;
    if (!force && sig === this.lastPadsSig) return;
    this.lastPadsSig = sig;

    this.padsStrip.replaceChildren();
    if (pads.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'controls-pad-empty';
      empty.textContent =
        'No game controllers detected — plug in USB/Bluetooth Xbox, PlayStation, Switch, or generic controller & press any button to wake it up.';
      this.padsStrip.appendChild(empty);
      return;
    }

    for (const pad of pads) {
      const pill = document.createElement('div');
      pill.className = `controls-pad-chip${pad.activeNow ? ' is-active' : ''}`;
      const ownerIdx = resolved.indexOf(pad.index);
      const owner = ownerIdx >= 0 ? `P${ownerIdx + 1}` : 'FREE';
      const ownerCls = ownerIdx >= 0 ? `p${ownerIdx + 1}` : 'free';
      const familyBadge =
        pad.mapping !== 'standard'
          ? 'RAW'
          : pad.family === 'xbox'
            ? 'XBOX'
            : pad.family === 'playstation'
              ? 'PS'
              : pad.family === 'nintendo'
                ? 'SWITCH'
                : 'STD';

      const dot = document.createElement('span');
      dot.className = 'pad-live-dot';
      const nameEl = document.createElement('span');
      nameEl.className = 'pad-chip-name';
      nameEl.textContent = formatGamepadName(pad.id, pad.index);
      const famEl = document.createElement('span');
      famEl.className = 'pad-family-tag';
      famEl.textContent = familyBadge;
      const ownerEl = document.createElement('span');
      ownerEl.className = `pad-owner-tag ${ownerCls}`;
      ownerEl.textContent = owner;

      pill.append(dot, nameEl, famEl, ownerEl);
      if (pad.lastInputLabel) {
        const liveEl = document.createElement('span');
        liveEl.className = 'pad-live-input-tag';
        liveEl.textContent = pad.lastInputLabel;
        pill.appendChild(liveEl);
      }
      this.padsStrip.appendChild(pill);
    }
  }

  private renderTuningUI(cfg: PlayerControlConfig): void {
    const ps = cfg.padSettings;
    const dzPct = Math.round(ps.deadzone * 100);
    const steerPct = Math.round(ps.steerSensitivity * 100);
    const aimPct = Math.round(ps.aimSensitivity * 100);

    if (this.deadzoneInput) this.deadzoneInput.value = String(dzPct);
    if (this.deadzoneVal) this.deadzoneVal.textContent = `${dzPct}%`;
    if (this.steerSensInput) this.steerSensInput.value = String(steerPct);
    if (this.steerSensVal) this.steerSensVal.textContent = `${steerPct}%`;
    if (this.aimSensInput) this.aimSensInput.value = String(aimPct);
    if (this.aimSensVal) this.aimSensVal.textContent = `${aimPct}%`;

    if (this.tuningSummaryMeta) {
      this.tuningSummaryMeta.textContent = `DZ ${dzPct}% · STEER ${steerPct}% · AIM ${aimPct}% · RUMBLE ${ps.rumble ? 'ON' : 'OFF'}`;
    }

    for (const btn of this.padGlyphBtns) {
      btn.classList.toggle('active', btn.dataset.padGlyph === ps.glyphStyle);
    }
    for (const btn of this.padAimStickBtns) {
      btn.classList.toggle('active', btn.dataset.padAimStick === ps.aimStick);
    }
    for (const btn of this.padInvertAimBtns) {
      btn.classList.toggle('active', (btn.dataset.padInvertAim === 'on') === ps.invertAimY);
    }
    for (const btn of this.padInvertPitchBtns) {
      btn.classList.toggle('active', (btn.dataset.padInvertPitch === 'on') === ps.invertPitchY);
    }
    for (const btn of this.padRumbleBtns) {
      btn.classList.toggle('active', (btn.dataset.padRumble === 'on') === ps.rumble);
    }
  }

  private createKeySlotButton(
    action: ControlAction,
    slot: BindSlot,
    codes: readonly string[]
  ): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    const listening =
      this.capture?.kind === 'key' &&
      this.capture.player === this.activePlayer &&
      this.capture.action === action &&
      this.capture.slot === slot;
    const code = codes[slot];
    const isAltEmpty = slot === 1 && !code;
    btn.className = `controls-bind-btn${slot === 1 ? ' is-alt' : ''}${listening ? ' is-listening' : ''}${!code ? ' is-unbound' : ''}`;
    btn.textContent = listening ? 'PRESS...' : code ? formatKeyCode(code) : isAltEmpty ? '+' : 'UNBOUND';
    btn.title = code
      ? `Click to rebind ${slot === 1 ? 'secondary ' : ''}key/mouse · Right-click or Backspace to clear`
      : `Click to add ${slot === 1 ? 'secondary ' : ''}key or mouse binding`;
    btn.addEventListener('click', () => {
      btn.blur();
      if (listening) this.cancelCapture();
      else this.startCapture({ kind: 'key', player: this.activePlayer, action, slot });
    });
    btn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (code) {
        this.applyKeyBinding(this.activePlayer, action, slot, null);
      }
    });
    return btn;
  }

  private createPadSlotButton(
    action: ControlAction,
    slot: BindSlot,
    bindings: readonly PadInputBinding[],
    glyphStyle: PadFamily
  ): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    const listening =
      this.capture?.kind === 'pad' &&
      this.capture.player === this.activePlayer &&
      this.capture.action === action &&
      this.capture.slot === slot;
    const binding = bindings[slot];
    const isAltEmpty = slot === 1 && !binding;
    btn.className = `controls-bind-btn pad-col${slot === 1 ? ' is-alt' : ''}${listening ? ' is-listening' : ''}${!binding ? ' is-unbound' : ''}`;
    btn.textContent = listening
      ? 'PRESS...'
      : binding
        ? formatPadBinding(binding, glyphStyle)
        : isAltEmpty
          ? '+'
          : 'UNBOUND';
    btn.title = binding
      ? `Click to rebind ${slot === 1 ? 'secondary ' : ''}controller input · Right-click or Backspace to clear`
      : `Click to add ${slot === 1 ? 'secondary ' : ''}controller button, trigger, or stick`;
    btn.addEventListener('click', () => {
      btn.blur();
      if (listening) this.cancelCapture();
      else this.startCapture({ kind: 'pad', player: this.activePlayer, action, slot });
    });
    btn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (binding) {
        this.applyPadBinding(this.activePlayer, action, slot, null);
      }
    });
    return btn;
  }

  private renderAll(): void {
    const prof: ControlProfile = this.input.getControlProfile();
    const cfg = prof.players[this.activePlayer];
    const pads = this.input.getConnectedGamepads();
    const glyphStyle = this.input.getPlayerPadGlyphStyle(this.activePlayer);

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

    const matchedLayout = matchPadPreset(cfg);
    for (const btn of this.padLayoutBtns) {
      btn.classList.toggle('active', btn.dataset.padLayout === matchedLayout);
    }

    this.renderTuningUI(cfg);
    this.resetPlayerBtn.textContent = `RESET P${this.activePlayer + 1} DEFAULTS`;

    // Render remapping rows with Primary + Secondary (Alt) editable slots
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

      const keyPair = document.createElement('div');
      keyPair.className = 'controls-bind-pair';
      keyPair.append(
        this.createKeySlotButton(meta.id, 0, cfg.keys[meta.id]),
        this.createKeySlotButton(meta.id, 1, cfg.keys[meta.id])
      );

      const padPair = document.createElement('div');
      padPair.className = 'controls-bind-pair';
      padPair.append(
        this.createPadSlotButton(meta.id, 0, cfg.pad[meta.id], glyphStyle),
        this.createPadSlotButton(meta.id, 1, cfg.pad[meta.id], glyphStyle)
      );

      row.append(info, keyPair, padPair);
      this.bindingsBody.appendChild(row);
    }
  }
}
