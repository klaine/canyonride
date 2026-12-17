import { CalloutItem } from '../entities/TrickSystem';
import { CameraMode } from '../camera/CameraRig';
import type { GoalState, Medal } from '../core/Goals';
import { matchGraphicsPreset, type GraphicsSettings } from '../core/GraphicsSettings';
import type { CanyonPath } from '../world/CanyonPath';
import type {
  CanyonBiomeId,
  CanyonCustomOptions,
  CircuitArchetype,
  CircuitMode,
  Route,
  TimeOfDayId,
  WeatherId,
} from '../world/CanyonTheme';

export type GamePhase = 'title' | 'playing' | 'paused' | 'debug' | 'finished' | 'gameover';

export interface HudSnapshot {
  elevation: number;
  progress: number;
  runTime: number;
  seed: string;
  biomeLabel: string;
  score: number;
  multiplier: number;
  comboRatio: number;
  hp: number;
  speedKmh: number;
  grounded: boolean;
  airTime: number;
  preload: number;
  ammo: number;
  maxAmmo: number;
  isReloading: boolean;
  reloadProgress: number;
  hitMarkerActive: boolean;
  hitMarkerCritical: boolean;
  cameraMode: CameraMode;
  muted: boolean;
  /** What's coming up on the trail; a warning when the bike is too fast for it. */
  trailNote: { text: string; warning: boolean } | null;
  isRespawning: boolean;
  /** Seconds behind (+) or ahead of (-) your best run here, when there is one. */
  ghostDelta: number | null;
  damageFlash?: number;
  /** Auto-aim has the sight on a target. */
  aimLocked: boolean;
  reticleX: number;
  reticleY: number;
  overdrive?: boolean;
  autoAimOn?: boolean;
  assistOn?: boolean;
  autoThrottleOn?: boolean;
  autoTricksOn?: boolean;
  isTouch?: boolean;
  isCircuit?: boolean;
  infiniteLaps?: boolean;
  lap?: number;
  totalLaps?: number;
  lapTime?: number;
  bestLapTime?: number | null;
  forgivingGaps?: boolean;
  mutationBadge?: string | null;
  playerPos?: { x: number; z: number };
  playerFwd?: { x: number; z: number };
  ghostPos?: { x: number; z: number };
  ghostVisible?: boolean;
  isGlider?: boolean;
  ringsPassed?: number;
  totalRings?: number;
  climbRate?: number;
  inThermal?: boolean;
  flaring?: boolean;
  tucking?: boolean;
  barrelRolling?: boolean;
  proximity?: number;
  boostCharge?: number;
}

export interface GoalView {
  text: string;
  progress: number;
  target: number;
  state: GoalState;
}

export interface FinishSummary {
  won: boolean;
  score: number;
  runTime: number;
  bestMultiplier: number;
  tricksLanded: number;
  eliminations: number;
  accuracyPct: number;
  /** A good time for this canyon's length (s), and that length relative to a 2.3 km run. */
  parTime: number;
  lengthScale: number;
  medal: Medal;
  newBestTime: boolean;
  newBestScore: boolean;
  isCircuit?: boolean;
  infiniteLaps?: boolean;
  archetypeLabel?: string;
  lapTimes?: number[];
  bestLap?: number | null;
  newBestLap?: boolean;
  isGlider?: boolean;
  ringsPassed?: number;
  totalRings?: number;
}

export class HUDController {
  private readonly reticle = document.getElementById('reticle')!;
  private readonly damageVignette = document.getElementById('damage-vignette');
  private readonly reticleReloadArc = document.getElementById('reticle-reload-arc') as unknown as SVGCircleElement;
  private readonly reticlePreloadArc = document.getElementById('reticle-preload-arc') as unknown as SVGCircleElement | null;
  private readonly hitMarker = document.getElementById('hit-marker')!;
  private readonly hudModeBadges = document.getElementById('hud-mode-badges');
  private readonly hudToast = document.getElementById('hud-toast');
  private readonly touchZoomBar = document.getElementById('touch-zoom-bar');

  private readonly hudTop = document.getElementById('hud-top')!;
  private readonly hudBottom = document.getElementById('hud-bottom')!;

  private readonly hudElev = document.getElementById('hud-elev')!;
  private readonly hudTimer = document.getElementById('hud-timer')!;
  private readonly descentFill = document.getElementById('descent-fill')!;
  private readonly descentMarker = document.getElementById('descent-marker')!;
  private readonly hudSeedBadge = document.getElementById('hud-seed-badge')!;
  private readonly seedBiomeTag = document.getElementById('seed-biome-tag');
  private readonly hudProgressPct = document.getElementById('hud-progress-pct')!;

  private readonly hudScore = document.getElementById('hud-score')!;
  private readonly hudMultiplier = document.getElementById('hud-multiplier')!;
  private readonly comboBarFill = document.getElementById('combo-bar-fill')!;
  private readonly calloutFeed = document.getElementById('callout-feed')!;

  private readonly hudHpNum = document.getElementById('hud-hp-num')!;
  private readonly gritFill = document.getElementById('grit-fill')!;
  private readonly hudSpeed = document.getElementById('hud-speed')!;
  private readonly hudAirState = document.getElementById('hud-air-state')!;
  private readonly preloadFill = document.getElementById('preload-fill')!;

  private readonly hudAmmoText = document.getElementById('hud-ammo-text')!;
  private readonly ammoPips = document.getElementById('ammo-pips')!;
  private readonly hudCamLabel = document.getElementById('hud-cam-label')!;
  private readonly hudMuteLabel = document.getElementById('hud-mute-label')!;

  private readonly dropAlert = document.getElementById('drop-alert')!;
  private readonly goalLists = Array.from(document.querySelectorAll<HTMLElement>('.goal-list'));
  private readonly titleRecord = document.getElementById('title-record')!;
  private readonly ghostDelta = document.getElementById('hud-ghost-delta')!;
  private readonly finishMedal = document.getElementById('finish-medal')!;
  private readonly finishMedalName = document.getElementById('finish-medal-name')!;
  private readonly sectionBanner = document.getElementById('section-banner')!;
  private readonly sectionCaption = document.getElementById('section-caption')!;
  private readonly sectionName = document.getElementById('section-name')!;
  private readonly respawnBanner = document.getElementById('respawn-banner')!;

  private readonly titleOverlay = document.getElementById('title-overlay')!;
  private readonly pauseOverlay = document.getElementById('pause-overlay')!;
  private readonly finishOverlay = document.getElementById('finish-overlay')!;

  private readonly finishEyebrow = document.getElementById('finish-eyebrow')!;
  private readonly finishTitle = document.getElementById('finish-title')!;
  private readonly finishRank = document.getElementById('finish-rank')!;
  private readonly statScore = document.getElementById('stat-score')!;
  private readonly statTime = document.getElementById('stat-time')!;
  private readonly statCombo = document.getElementById('stat-combo')!;
  private readonly statTricks = document.getElementById('stat-tricks')!;
  private readonly statKills = document.getElementById('stat-kills')!;
  private readonly statAcc = document.getElementById('stat-acc')!;

  readonly seedInput = document.getElementById('seed-input') as HTMLInputElement;
  readonly themeSelect = document.getElementById('theme-select') as HTMLSelectElement;
  readonly timeSelect = document.getElementById('time-select') as HTMLSelectElement;
  readonly weatherSelect = document.getElementById('weather-select') as HTMLSelectElement;
  readonly camPills = Array.from(document.querySelectorAll<HTMLButtonElement>('.cam-pill'));
  readonly enemyPills = Array.from(document.querySelectorAll<HTMLButtonElement>('.enemy-pill[data-enemies]'));
  readonly routePills = Array.from(document.querySelectorAll<HTMLButtonElement>('.route-pill'));
  readonly circuitOptionsRow = document.getElementById('circuit-options-row');
  readonly pauseGapsRow = document.getElementById('pause-gaps-row');
  readonly circuitSelect = document.getElementById('circuit-select') as HTMLSelectElement | null;
  readonly circuitModePills = Array.from(document.querySelectorAll<HTMLButtonElement>('.circuit-mode-pill'));
  readonly gapPills = Array.from(document.querySelectorAll<HTMLButtonElement>('.gap-pill'));
  readonly pauseFinishHotlapBtn = document.getElementById('pause-finish-hotlap-btn') as HTMLButtonElement | null;
  readonly pauseDebugBtn = document.getElementById('pause-debug-btn') as HTMLButtonElement | null;
  readonly otherWayBtn = document.getElementById('other-way-btn') as HTMLButtonElement;
  private readonly hudTo = document.getElementById('hud-to')!;
  private readonly hudToElev = document.getElementById('hud-to-elev')!;
  private readonly circuitMinimap = document.getElementById('circuit-minimap');
  private readonly minimapTrackLayer = document.getElementById('minimap-track-layer') as SVGGElement | null;
  private readonly minimapPlayer = document.getElementById('minimap-player') as SVGGElement | null;
  private readonly minimapGhost = document.getElementById('minimap-ghost') as SVGCircleElement | null;
  private readonly minimapLapLabel = document.getElementById('minimap-lap-label');
  private readonly minimapBestLap = document.getElementById('minimap-best-lap');
  private readonly finishLapsRow = document.getElementById('finish-laps-row');
  private route: Route = 'descent';
  private circuitMode: CircuitMode = 'race';
  private climbing = false;
  private startLoading = false;
  private minimapTransform: {
    minX: number;
    minZ: number;
    scale: number;
    ox: number;
    oz: number;
  } | null = null;
  private prevMinimapPlayerTransform = '';
  private prevMinimapGhostKey = '';
  private prevMinimapLapStr = '';
  private prevMinimapBestStr = '';
  private prevToElevStr = '';
  readonly autoAimPills = Array.from(document.querySelectorAll<HTMLButtonElement>('.autoaim-pill'));
  readonly assistPills = Array.from(document.querySelectorAll<HTMLButtonElement>('.assist-pill'));
  readonly autoGasPills = Array.from(document.querySelectorAll<HTMLButtonElement>('.autogas-pill'));
  readonly autoTricksPills = Array.from(document.querySelectorAll<HTMLButtonElement>('.autotricks-pill'));
  readonly pauseMuteBtn = document.getElementById('pause-mute-btn') as HTMLButtonElement | null;
  readonly finishMenuBtn = document.getElementById('finish-menu-btn') as HTMLButtonElement | null;
  readonly touchZoomInBtn = document.getElementById('touch-zoom-in') as HTMLButtonElement | null;
  readonly touchZoomOutBtn = document.getElementById('touch-zoom-out') as HTMLButtonElement | null;
  readonly motionBlurInputs = Array.from(
    document.querySelectorAll<HTMLInputElement>('input[data-blur-input="motion"]')
  );
  readonly depthBlurInputs = Array.from(
    document.querySelectorAll<HTMLInputElement>('input[data-blur-input="depth"]')
  );
  private readonly motionBlurVals = Array.from(
    document.querySelectorAll<HTMLElement>('[data-blur-val="motion"]')
  );
  private readonly depthBlurVals = Array.from(
    document.querySelectorAll<HTMLElement>('[data-blur-val="depth"]')
  );
  readonly gfxPresetPills = Array.from(
    document.querySelectorAll<HTMLButtonElement>('[data-gfx-preset]')
  );
  readonly gfxSettingPills = Array.from(
    document.querySelectorAll<HTMLButtonElement>('[data-gfx-setting]')
  );
  private readonly gfxPresetBadges = Array.from(
    document.querySelectorAll<HTMLElement>('[data-gfx-preset-badge]')
  );
  private readonly gfxResBadges = Array.from(
    document.querySelectorAll<HTMLElement>('[data-gfx-res-badge]')
  );
  private prevResBadgeKey = '';
  readonly startBtn = document.getElementById('start-run-btn') as HTMLButtonElement;
  readonly dailyBtn = document.getElementById('daily-btn') as HTMLButtonElement;
  readonly randomSeedBtn = document.getElementById('random-seed-btn') as HTMLButtonElement;
  readonly cameraToggleBtn = document.getElementById('camera-toggle-btn') as HTMLButtonElement;
  readonly muteBtn = document.getElementById('mute-btn') as HTMLButtonElement;
  readonly pauseBtn = document.getElementById('pause-btn') as HTMLButtonElement;
  readonly weaponReloadTap = document.getElementById('weapon-reload-tap') as HTMLElement;
  readonly ammoPipsTap = document.getElementById('ammo-pips') as HTMLElement;
  readonly resumeBtn = document.getElementById('resume-btn') as HTMLButtonElement;
  readonly pauseRestartBtn = document.getElementById('pause-restart-btn') as HTMLButtonElement;
  readonly pauseMenuBtn = document.getElementById('pause-menu-btn') as HTMLButtonElement;
  readonly retrySeedBtn = document.getElementById('retry-seed-btn') as HTMLButtonElement;
  readonly newCanyonBtn = document.getElementById('new-canyon-btn') as HTMLButtonElement;

  private pipElements: HTMLElement[] = [];
  private recoilTimeout = 0;

  // Dirty-value cache eliminates redundant 60-144Hz DOM text/style/class mutations & layout reflows
  private prevElev = '';
  private prevTimer = '';
  private prevPctBar = '';
  private prevSeedBadge = '';
  private prevProgressPct = '';
  private prevScore = -1;
  private prevMultiplier = -1;
  private prevComboWidth = '';
  private prevHpRound = -1;
  private prevHpLow: boolean | null = null;
  private prevSpeedRound = -1;
  private prevAirState = '';
  private prevPreloadWidth = '';
  private prevAmmoText = '';
  private prevAmmoCount = -1;
  private prevCamLabel = '';
  private prevMuteLabel = '';
  private prevTrailNote: string | null = null;
  private prevGoals = '';
  private prevAimLocked = false;
  private prevGhostDelta = '';
  private prevRespawnHidden: boolean | null = null;
  private prevReticleX = -9999;
  private prevReticleY = -9999;
  private prevReloading: boolean | null = null;
  private prevReloadDash = '';
  private prevPreloadDash = '';
  private prevPreloading: boolean | null = null;
  private prevOverdrive: boolean | null = null;
  private prevModeBadges = '';
  private prevTouchZoomVisible: boolean | null = null;
  private prevGoalTextsKey = '';
  private prevHitActive: boolean | null = null;
  private prevHitCritical: boolean | null = null;
  private prevDamageOpacity = '0';

  constructor() {
    this.buildAmmoPips(8);
  }

  private buildAmmoPips(maxAmmo: number): void {
    this.ammoPips.innerHTML = '';
    this.pipElements = [];
    for (let i = 0; i < maxAmmo; i++) {
      const pip = document.createElement('div');
      pip.className = 'ammo-pip';
      this.ammoPips.appendChild(pip);
      this.pipElements.push(pip);
    }
  }

  getCustomOptions(): CanyonCustomOptions {
    return {
      biome: (this.themeSelect?.value || 'auto') as CanyonBiomeId | 'auto',
      timeOfDay: (this.timeSelect?.value || 'auto') as TimeOfDayId | 'auto',
      weather: (this.weatherSelect?.value || 'auto') as WeatherId | 'auto',
    };
  }

  setCustomOptions(opts: CanyonCustomOptions): void {
    const sync = (el: HTMLSelectElement | null, val: string) => {
      if (!el) return;
      el.value = val;
      el.classList.toggle('is-custom', val !== 'auto');
    };
    sync(this.themeSelect, opts.biome ?? 'auto');
    sync(this.timeSelect, opts.timeOfDay ?? 'auto');
    sync(this.weatherSelect, opts.weather ?? 'auto');
  }

  private formatCameraModeLabel(mode: CameraMode): string {
    return mode === 'third'
      ? '3RD PERSON'
      : mode === 'side'
        ? 'SIDE SCROLLER'
        : mode === 'top'
          ? 'FROM ABOVE'
          : 'HELMET CAM';
  }

  setCameraModeUI(mode: CameraMode): void {
    for (const btn of this.camPills) {
      btn.classList.toggle('active', btn.dataset.cam === mode);
    }
    this.hudCamLabel.textContent = this.formatCameraModeLabel(mode);
  }

  setEnemiesUI(enabled: boolean): void {
    const val = enabled ? 'on' : 'off';
    for (const btn of this.enemyPills) {
      btn.classList.toggle('active', btn.dataset.enemies === val);
    }
  }

  setAssistUI(enabled: boolean): void {
    const val = enabled ? 'on' : 'off';
    for (const btn of this.assistPills) {
      btn.classList.toggle('active', btn.dataset.assist === val);
    }
  }

  setRouteUI(route: Route): void {
    this.route = route;
    this.climbing = route === 'climb';
    const isCircuit = route === 'circuit';
    const isGlider = route === 'glider';
    const isHotLap = isCircuit && this.circuitMode === 'hotlap';
    document.body.classList.toggle('mode-glider', isGlider);
    for (const btn of this.routePills) btn.classList.toggle('active', btn.dataset.route === route);
    this.circuitOptionsRow?.classList.toggle('hidden', !isCircuit);
    this.pauseGapsRow?.classList.toggle('hidden', !isCircuit);
    this.pauseFinishHotlapBtn?.classList.toggle('hidden', !isHotLap);
    this.circuitMinimap?.classList.toggle('hidden', !isCircuit);
    this.respawnBanner.textContent = isGlider ? 'RECOVERING IN FLIGHT...' : 'RECOVERING ON LEDGE...';
    this.hudTo.textContent = isGlider ? 'RINGS' : isCircuit ? 'LAP' : this.climbing ? 'RIM' : 'RIVER';
    this.hudToElev.textContent = isGlider
      ? '0 / 0'
      : isCircuit
        ? isHotLap
          ? '1 · ∞'
          : '1 / 3'
        : this.climbing
          ? '535m'
          : '10m';
    this.prevToElevStr = this.hudToElev.textContent;
    this.otherWayBtn.textContent = isGlider
      ? 'RIDE RIM TO RIVER'
      : isCircuit
        ? 'FLY THE GLIDER'
        : this.climbing
          ? 'RACE A CANYON CIRCUIT'
          : 'CLIMB BACK TO THE RIM';
    if (!this.startLoading) {
      this.startBtn.textContent = isGlider
        ? 'LAUNCH GLIDER'
        : isCircuit
          ? isHotLap
            ? 'START HOT LAP ∞'
            : 'RACE THE CIRCUIT'
          : this.climbing
            ? 'CLIMB THE CANYON'
            : 'DROP INTO CANYON';
    }
  }

  setCircuitModeUI(mode: CircuitMode): void {
    this.circuitMode = mode;
    for (const btn of this.circuitModePills) {
      btn.classList.toggle('active', btn.dataset.circuitMode === mode);
    }
    this.setRouteUI(this.route);
  }

  setCircuitArchetypeUI(archetype: CircuitArchetype | 'auto'): void {
    if (!this.circuitSelect) return;
    this.circuitSelect.value = archetype;
    this.circuitSelect.classList.toggle('is-custom', archetype !== 'auto');
  }

  setForgivingGapsUI(forgiving: boolean): void {
    const val = forgiving ? 'forgiving' : 'strict';
    for (const btn of this.gapPills) {
      btn.classList.toggle('active', btn.dataset.gaps === val);
    }
  }

  /** Renders a clean 2D elevation-coded SVG mini-map for circuit tracks (zero per-frame path rebuilds). */
  setCircuitMap(path: CanyonPath): void {
    if (!this.circuitMinimap || !this.minimapTrackLayer) return;
    if (!path.isCircuit) {
      this.circuitMinimap.classList.add('hidden');
      this.minimapTransform = null;
      return;
    }
    this.circuitMinimap.classList.remove('hidden');

    const ns = 'http://www.w3.org/2000/svg';
    const mk = (tag: string, attrs: Record<string, string>) => {
      const el = document.createElementNS(ns, tag);
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
      return el;
    };

    // Gather 2D world bounds across main & optional alt branch
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    const step = Math.max(6, Math.round(path.totalLength / 180));
    const pts: Array<{
      s: number;
      x: number;
      z: number;
      y: number;
      isBore: boolean;
      isBridge: boolean;
    }> = [];
    for (let s = 0; s < path.totalLength; s += step) {
      const ps = path.samplePath(s, 'main');
      const roof = path.roofAt(s, 'main');
      const isBore = roof !== null && (roof.style === 'bore' || roof.style === 'bore_gallery');
      const isBridge = ps.onBridge !== null;
      const x = ps.trailPos.x;
      const z = ps.trailPos.z;
      const y = ps.ledgeY;
      pts.push({ s, x, z, y, isBore, isBridge });
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }

    const altPts: Array<{ x: number; z: number; isBore: boolean }> = [];
    if (path.hasFork) {
      for (let s = path.forkZone.sWidenStart; s <= path.forkZone.sMergeEnd; s += step) {
        const ps = path.samplePath(s, 'alt');
        const roof = path.roofAt(s, 'alt');
        const isBore = roof !== null && (roof.style === 'bore' || roof.style === 'bore_gallery');
        const x = ps.trailPos.x;
        const z = ps.trailPos.z;
        altPts.push({ x, z, isBore });
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
    }

    const spanX = Math.max(40, maxX - minX);
    const spanZ = Math.max(40, maxZ - minZ);
    const pad = 12;
    const drawSize = 120 - pad * 2;
    const scale = drawSize / Math.max(spanX, spanZ);
    const ox = pad + (drawSize - spanX * scale) * 0.5;
    const oz = pad + (drawSize - spanZ * scale) * 0.5;
    this.minimapTransform = { minX, minZ, scale, ox, oz };
    const toSvg = (wx: number, wz: number): [number, number] => [
      ox + (wx - minX) * scale,
      oz + (wz - minZ) * scale,
    ];

    const layer = this.minimapTrackLayer;
    layer.replaceChildren();

    // Soft background outline of closed loop for instant figure-ground readability
    const fullPoints = pts
      .map((p) => {
        const [sx, sy] = toSvg(p.x, p.z);
        return `${sx.toFixed(1)},${sy.toFixed(1)}`;
      })
      .join(' ');
    layer.appendChild(
      mk('polygon', {
        points: fullPoints,
        fill: 'none',
        stroke: 'rgba(10, 6, 4, 0.85)',
        'stroke-width': '5.8',
        'stroke-linejoin': 'round',
      })
    );

    // Optional alt shortcut / high-line branch
    if (altPts.length >= 2) {
      const altStr = altPts
        .map((p) => {
          const [sx, sy] = toSvg(p.x, p.z);
          return `${sx.toFixed(1)},${sy.toFixed(1)}`;
        })
        .join(' ');
      const isTunnelShortcut = altPts.some((p) => p.isBore);
      layer.appendChild(
        mk('polyline', {
          points: altStr,
          fill: 'none',
          stroke: isTunnelShortcut ? '#7ad4dc' : '#f4b942',
          'stroke-width': '2.4',
          'stroke-dasharray': '3.5 2.5',
          'stroke-linecap': 'round',
          opacity: '0.85',
        })
      );
    }

    // Elevation-sorted segments so upper tiers cleanly draw OVER lower tiers (crucial on Figure-8 & Stacked Gorge!)
    const ySpan = Math.max(1, maxY - minY);
    interface Seg {
      x0: number;
      y0: number;
      x1: number;
      y1: number;
      elev: number;
      isBore: boolean;
      isBridge: boolean;
    }
    const segs: Seg[] = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const [x0, y0] = toSvg(a.x, a.z);
      const [x1, y1] = toSvg(b.x, b.z);
      segs.push({
        x0,
        y0,
        x1,
        y1,
        elev: ((a.y + b.y) * 0.5 - minY) / ySpan,
        isBore: a.isBore || b.isBore,
        isBridge: a.isBridge || b.isBridge,
      });
    }
    segs.sort((a, b) => a.elev - b.elev);
    for (const seg of segs) {
      const color = seg.isBore
        ? '#78cbd4'
        : seg.isBridge
          ? '#fff2c9'
          : seg.elev > 0.66
            ? '#ffe092'
            : seg.elev > 0.33
              ? '#e8953a'
              : '#b84c24';
      const attrs: Record<string, string> = {
        x1: seg.x0.toFixed(1),
        y1: seg.y0.toFixed(1),
        x2: seg.x1.toFixed(1),
        y2: seg.y1.toFixed(1),
        stroke: color,
        'stroke-width': seg.isBridge ? '3.4' : '2.8',
        'stroke-linecap': 'round',
      };
      if (seg.isBore) attrs['stroke-dasharray'] = '3 2.4';
      layer.appendChild(mk('line', attrs));
    }

    // Jump crossing dots
    for (const jc of path.jumpCrossings) {
      const jp = path.samplePath(jc.sTakeoff, 'main');
      const [jx, jy] = toSvg(jp.trailPos.x, jp.trailPos.z);
      layer.appendChild(
        mk('circle', {
          cx: jx.toFixed(1),
          cy: jy.toFixed(1),
          r: '2.7',
          fill: '#ff6b2b',
          stroke: '#1a110d',
          'stroke-width': '0.9',
        })
      );
    }

    // Start / Finish line tick at s = 24
    const sf = path.samplePath(24, 'main');
    const [sx, sy] = toSvg(sf.trailPos.x, sf.trailPos.z);
    const rx = sf.right2D.x * 5.2;
    const rz = sf.right2D.z * 5.2;
    layer.appendChild(
      mk('line', {
        x1: (sx - rx).toFixed(1),
        y1: (sy - rz).toFixed(1),
        x2: (sx + rx).toFixed(1),
        y2: (sy + rz).toFixed(1),
        stroke: '#ffffff',
        'stroke-width': '2.6',
        'stroke-linecap': 'round',
      })
    );

    this.prevMinimapPlayerTransform = '';
    this.prevMinimapGhostKey = '';
  }

  setAutoAimUI(enabled: boolean): void {
    const val = enabled ? 'on' : 'off';
    for (const btn of this.autoAimPills) {
      btn.classList.toggle('active', btn.dataset.autoaim === val);
    }
  }

  setAutoGasUI(enabled: boolean): void {
    const val = enabled ? 'on' : 'off';
    for (const btn of this.autoGasPills) {
      btn.classList.toggle('active', btn.dataset.autogas === val);
    }
  }

  setAutoTricksUI(enabled: boolean): void {
    const val = enabled ? 'on' : 'off';
    for (const btn of this.autoTricksPills) {
      btn.classList.toggle('active', btn.dataset.autotricks === val);
    }
  }

  setMutedUI(muted: boolean): void {
    const label = muted ? 'MUTED' : 'AUDIO ON';
    this.prevMuteLabel = label;
    this.hudMuteLabel.textContent = label;
    if (this.pauseMuteBtn) {
      this.pauseMuteBtn.textContent = label;
      this.pauseMuteBtn.classList.toggle('active', !muted);
    }
  }

  setBlurSettingsUI(motionBlurPct: number, depthBlurPct: number): void {
    const syncSlider = (
      inputs: HTMLInputElement[],
      labels: HTMLElement[],
      rawPct: number
    ) => {
      const clamped = Math.max(0, Math.min(200, Math.round(rawPct)));
      const fillPct = `${clamped * 0.5}%`;
      const text = clamped === 0 ? 'OFF' : `${clamped}%`;
      for (const inp of inputs) {
        inp.value = `${clamped}`;
        inp.style.setProperty('--slider-pct', fillPct);
      }
      for (const lbl of labels) {
        lbl.textContent = text;
        lbl.classList.toggle('is-off', clamped === 0);
      }
    };
    syncSlider(this.motionBlurInputs, this.motionBlurVals, motionBlurPct);
    syncSlider(this.depthBlurInputs, this.depthBlurVals, depthBlurPct);
  }

  setGraphicsSettingsUI(settings: GraphicsSettings): void {
    const preset = matchGraphicsPreset(settings);
    for (const btn of this.gfxPresetPills) {
      btn.classList.toggle('active', btn.dataset.gfxPreset === preset);
    }
    const presetLabel = preset ? preset.toUpperCase() : 'CUSTOM';
    for (const badge of this.gfxPresetBadges) {
      badge.textContent = presetLabel;
    }
    const serialized: Record<keyof GraphicsSettings, string> = {
      dynamicRes: settings.dynamicRes ? 'on' : 'off',
      gtao: settings.gtao,
      ssgi: settings.ssgi ? 'on' : 'off',
      liveClouds: settings.liveClouds ? 'on' : 'off',
      volumetricFog: settings.volumetricFog ? 'on' : 'off',
      reflections: settings.reflections ? 'on' : 'off',
      shadows: settings.shadows,
      taa: settings.taa ? 'on' : 'off',
    };
    for (const btn of this.gfxSettingPills) {
      const key = btn.dataset.gfxSetting as keyof GraphicsSettings | undefined;
      if (!key || !(key in serialized)) continue;
      btn.classList.toggle('active', btn.dataset.gfxVal === serialized[key]);
    }
  }

  setRenderScaleUI(scale: number, dynamicEnabled: boolean): void {
    const pct = Math.round(scale * 100);
    const key = `${pct}|${dynamicEnabled ? 1 : 0}`;
    if (key === this.prevResBadgeKey) return;
    this.prevResBadgeKey = key;
    const isScaled = pct < 100;
    const label = isScaled ? `RES ${pct}% (DYN)` : dynamicEnabled ? 'RES 100%' : 'RES 100% LOCK';
    for (const badge of this.gfxResBadges) {
      badge.textContent = label;
      badge.classList.toggle('is-scaled', isScaled);
    }
  }

  setBiomePreview(displayName: string, timeLabel: string, weatherLabel?: string): void {
    if (this.seedBiomeTag) {
      this.seedBiomeTag.textContent = weatherLabel
        ? `${displayName} · ${timeLabel} · ${weatherLabel}`
        : `${displayName} · ${timeLabel}`;
    }
  }

  setStartButtonLoading(loading: boolean): void {
    this.startLoading = loading;
    this.startBtn.textContent = loading
      ? 'PREPARING CANYON...'
      : this.route === 'glider'
        ? 'LAUNCH GLIDER'
        : this.route === 'circuit'
          ? this.circuitMode === 'hotlap'
            ? 'START HOT LAP ∞'
            : 'RACE THE CIRCUIT'
          : this.climbing
            ? 'CLIMB THE CANYON'
            : 'DROP INTO CANYON';
  }

  setPhase(phase: GamePhase): void {
    const isPlaying = phase === 'playing';
    const hideMouseCursor = isPlaying && !document.body.classList.contains('touch-active');
    document.body.classList.toggle('playing-cursor', hideMouseCursor);
    this.hudTop.classList.toggle('hidden', phase === 'title');
    this.hudBottom.classList.toggle('hidden', phase === 'title');
    this.reticle.classList.toggle('hidden', !isPlaying);

    this.titleOverlay.classList.toggle('hidden', phase !== 'title');
    this.pauseOverlay.classList.toggle('hidden', phase !== 'paused');
    this.finishOverlay.classList.toggle('hidden', phase !== 'finished' && phase !== 'gameover');

    if (phase !== 'playing') {
      this.dropAlert.classList.add('hidden');
      this.hideSection();
      this.respawnBanner.classList.add('hidden');
      if (this.damageVignette && this.prevDamageOpacity !== '0') {
        this.prevDamageOpacity = '0';
        this.damageVignette.style.opacity = '0';
      }
    }
  }

  pulseReticleRecoil(): void {
    this.reticle.classList.add('recoil');
    window.clearTimeout(this.recoilTimeout);
    this.recoilTimeout = window.setTimeout(() => {
      this.reticle.classList.remove('recoil');
    }, 65);
  }

  pushCallout(item: CalloutItem): void {
    const li = document.createElement('li');
    li.className = `callout-item kind-${item.kind}`;
    li.textContent = item.points > 0 ? `${item.label} +${item.points}` : item.label;
    this.calloutFeed.prepend(li);
    while (this.calloutFeed.children.length > 4) {
      this.calloutFeed.lastElementChild?.remove();
    }
    window.setTimeout(() => {
      li.remove();
    }, 2600);
  }

  /** Shows the canyon's three goals everywhere they appear: menu, ride, pause & finish. */
  setGoals(goals: readonly GoalView[]): void {
    const key = JSON.stringify(goals);
    if (key === this.prevGoals) return;
    const before = this.prevGoals ? (JSON.parse(this.prevGoals) as GoalView[]) : [];
    this.prevGoals = key;
    const textsKey = goals.map((g) => `${g.text}|${g.target}`).join('||');
    const needsRebuild = textsKey !== this.prevGoalTextsKey;
    this.prevGoalTextsKey = textsKey;

    for (const list of this.goalLists) {
      if (needsRebuild || list.children.length !== goals.length) {
        list.replaceChildren(
          ...goals.map((goal) => {
            const li = document.createElement('li');
            li.className = goal.state === 'open' ? '' : goal.state;
            li.append(document.createTextNode(goal.text));
            if (goal.target > 1) {
              const count = document.createElement('span');
              count.className = 'goal-progress';
              count.textContent = `${Math.min(goal.progress, goal.target)}/${goal.target}`;
              li.append(count);
            }
            return li;
          })
        );
      } else {
        // Patch existing <li> nodes in-place so sibling .just-done animations are never interrupted!
        for (let i = 0; i < goals.length; i++) {
          const goal = goals[i];
          const li = list.children[i] as HTMLElement;
          li.classList.toggle('done', goal.state === 'done');
          li.classList.toggle('failed', goal.state === 'failed');
          if (goal.state === 'done' && before[i]?.text === goal.text && before[i].state === 'open') {
            li.classList.remove('just-done');
            void li.offsetWidth;
            li.classList.add('just-done');
          } else if (goal.state !== 'done') {
            li.classList.remove('just-done');
          }
          if (goal.target > 1) {
            const count = li.querySelector('.goal-progress');
            if (count) count.textContent = `${Math.min(goal.progress, goal.target)}/${goal.target}`;
          }
        }
      }
    }
  }

  /** Lightweight non-colliding toast for Goal Complete / Auto-Aim toggle (leaves #section-banner untouched). */
  showToast(text: string, kind: 'info' | 'goal' = 'info'): void {
    if (!this.hudToast) return;
    this.hudToast.textContent = text;
    this.hudToast.className = `hud-toast kind-${kind}`;
    void this.hudToast.offsetWidth;
    this.hudToast.classList.add('show');
  }

  setRecordLine(text: string): void {
    this.titleRecord.textContent = text;
  }

  setDailyButton(streak: number, doneToday: boolean): void {
    this.dailyBtn.textContent = doneToday ? `DAILY ✓ ${streak}` : streak > 0 ? `DAILY · ${streak}` : 'DAILY';
    this.dailyBtn.title = doneToday
      ? `Done for today. Streak: ${streak} day${streak === 1 ? '' : 's'}`
      : 'A new canyon every day, the same for everyone';
  }

  /** Announces a new section for a couple of seconds. */
  showSection(name: string, caption: string): void {
    this.sectionCaption.textContent = caption;
    this.sectionName.textContent = name;
    this.sectionBanner.classList.remove('hidden', 'show');
    // Restart the fade even when the previous one is still running
    void this.sectionBanner.offsetWidth;
    this.sectionBanner.classList.add('show');
  }

  hideSection(): void {
    this.sectionBanner.classList.add('hidden');
  }

  clearCallouts(): void {
    this.calloutFeed.innerHTML = '';
  }

  update(snap: HudSnapshot): void {
    const elevStr = `${Math.round(snap.elevation)}m`;
    if (elevStr !== this.prevElev) {
      this.prevElev = elevStr;
      this.hudElev.textContent = elevStr;
    }

    const timerStr = formatTime(snap.isCircuit && snap.infiniteLaps ? (snap.lapTime ?? 0) : snap.runTime);
    if (timerStr !== this.prevTimer) {
      this.prevTimer = timerStr;
      this.hudTimer.textContent = timerStr;
    }

    const pct = Math.max(0, Math.min(100, snap.progress * 100));
    const pctBar = `${pct.toFixed(1)}%`;
    if (pctBar !== this.prevPctBar) {
      this.prevPctBar = pctBar;
      this.descentFill.style.width = pctBar;
      this.descentMarker.style.left = pctBar;
    }

    const seedBadge = `${snap.seed} · ${snap.biomeLabel}`;
    if (seedBadge !== this.prevSeedBadge) {
      this.prevSeedBadge = seedBadge;
      this.hudSeedBadge.textContent = seedBadge;
    }

    const progressPct = snap.isGlider
      ? `${Math.round(pct)}% TO MOUTH`
      : snap.isCircuit
        ? snap.infiniteLaps
          ? snap.bestLapTime != null
            ? `BEST ${formatTime(snap.bestLapTime)} · ${Math.round(pct)}%`
            : `LAP ${snap.lap ?? 1} · ${Math.round(pct)}%`
          : `LAP ${snap.lap ?? 1}/${snap.totalLaps ?? 3} · ${Math.round(pct)}%`
        : `${Math.round(pct)}% TO ${this.climbing ? 'RIM' : 'RIVER'}`;
    if (progressPct !== this.prevProgressPct) {
      this.prevProgressPct = progressPct;
      this.hudProgressPct.textContent = progressPct;
    }
    if (snap.isGlider) {
      const ringsStr = `${snap.ringsPassed ?? 0} / ${snap.totalRings ?? 0}`;
      if (ringsStr !== this.prevToElevStr) {
        this.prevToElevStr = ringsStr;
        this.hudToElev.textContent = ringsStr;
      }
    }
    if (snap.isCircuit) {
      const toElevStr = snap.infiniteLaps
        ? `${snap.lap ?? 1} · ∞`
        : `${snap.lap ?? 1} / ${snap.totalLaps ?? 3}`;
      if (toElevStr !== this.prevToElevStr) {
        this.prevToElevStr = toElevStr;
        this.hudToElev.textContent = toElevStr;
      }
      if (this.minimapLapLabel) {
        const ml = snap.infiniteLaps
          ? `LAP ${snap.lap ?? 1} ∞`
          : `LAP ${snap.lap ?? 1}/${snap.totalLaps ?? 3}`;
        if (ml !== this.prevMinimapLapStr) {
          this.prevMinimapLapStr = ml;
          this.minimapLapLabel.textContent = ml;
        }
      }
      if (this.minimapBestLap) {
        const mb = snap.bestLapTime != null ? `★ ${formatTime(snap.bestLapTime)}` : '';
        if (mb !== this.prevMinimapBestStr) {
          this.prevMinimapBestStr = mb;
          this.minimapBestLap.textContent = mb;
        }
      }
      if (this.minimapTransform && snap.playerPos && this.minimapPlayer) {
        const { minX, minZ, scale, ox, oz } = this.minimapTransform;
        const px = ox + (snap.playerPos.x - minX) * scale;
        const py = oz + (snap.playerPos.z - minZ) * scale;
        const deg = snap.playerFwd
          ? (Math.atan2(snap.playerFwd.x, -snap.playerFwd.z) * 180) / Math.PI
          : 0;
        const tf = `translate(${px.toFixed(1)},${py.toFixed(1)}) rotate(${deg.toFixed(0)})`;
        if (tf !== this.prevMinimapPlayerTransform) {
          this.prevMinimapPlayerTransform = tf;
          this.minimapPlayer.setAttribute('transform', tf);
        }
      }
      if (this.minimapTransform && this.minimapGhost) {
        if (snap.ghostVisible && snap.ghostPos) {
          const { minX, minZ, scale, ox, oz } = this.minimapTransform;
          const gx = (ox + (snap.ghostPos.x - minX) * scale).toFixed(1);
          const gy = (oz + (snap.ghostPos.z - minZ) * scale).toFixed(1);
          const gKey = `${gx},${gy}`;
          if (gKey !== this.prevMinimapGhostKey) {
            this.prevMinimapGhostKey = gKey;
            this.minimapGhost.setAttribute('cx', gx);
            this.minimapGhost.setAttribute('cy', gy);
            this.minimapGhost.classList.remove('hidden');
          }
        } else if (this.prevMinimapGhostKey !== 'hidden') {
          this.prevMinimapGhostKey = 'hidden';
          this.minimapGhost.classList.add('hidden');
        }
      }
    }

    const scoreRound = Math.round(snap.score);
    if (scoreRound !== this.prevScore) {
      this.prevScore = scoreRound;
      this.hudScore.textContent = scoreRound.toLocaleString();
    }

    if (snap.multiplier !== this.prevMultiplier) {
      this.prevMultiplier = snap.multiplier;
      this.hudMultiplier.textContent = `x${snap.multiplier}`;
    }

    const comboWidth = `${Math.max(0, Math.min(100, snap.comboRatio * 100)).toFixed(1)}%`;
    if (comboWidth !== this.prevComboWidth) {
      this.prevComboWidth = comboWidth;
      this.comboBarFill.style.width = comboWidth;
    }

    const hpRound = Math.round(snap.hp);
    if (hpRound !== this.prevHpRound) {
      this.prevHpRound = hpRound;
      this.hudHpNum.textContent = `${hpRound}`;
      this.gritFill.style.width = `${Math.max(0, Math.min(100, hpRound))}%`;
    }
    const hpLow = snap.hp <= 30;
    if (hpLow !== this.prevHpLow) {
      this.prevHpLow = hpLow;
      this.gritFill.classList.toggle('low', hpLow);
    }

    const speedRound = Math.round(snap.speedKmh);
    if (speedRound !== this.prevSpeedRound) {
      this.prevSpeedRound = speedRound;
      this.hudSpeed.textContent = `${speedRound}`;
    }
    const overdrive = Boolean(snap.overdrive);
    if (overdrive !== this.prevOverdrive) {
      this.prevOverdrive = overdrive;
      this.hudSpeed.classList.toggle('overdrive', overdrive);
    }

    const airState = snap.isGlider
      ? snap.inThermal
        ? `THERMAL +${Math.max(1, Math.round(snap.climbRate ?? 0))}M/S`
        : snap.barrelRolling
          ? 'BARREL ROLL'
          : (snap.proximity ?? 0) > 0.35
            ? 'SKIMMING!'
            : snap.tucking
              ? 'SPEED TUCK'
              : snap.flaring
                ? 'FLARING'
                : (snap.climbRate ?? 0) < -7
                  ? `DIVING ${Math.round(snap.climbRate ?? 0)}M/S`
                  : `VARIO ${(snap.climbRate ?? 0) >= 0 ? '+' : ''}${Math.round(snap.climbRate ?? 0)}M/S`
      : snap.grounded
        ? snap.preload > 0.08
          ? 'PRELOADING'
          : 'ON LEDGE'
        : `AIR ${snap.airTime.toFixed(1)}S`;
    if (airState !== this.prevAirState) {
      this.prevAirState = airState;
      this.hudAirState.textContent = airState;
    }

    const barVal = snap.isGlider ? (snap.boostCharge ?? 1) : snap.preload;
    const preloadWidth = `${(barVal * 100).toFixed(0)}%`;
    if (preloadWidth !== this.prevPreloadWidth) {
      this.prevPreloadWidth = preloadWidth;
      this.preloadFill.style.width = preloadWidth;
    }

    const ammoText = snap.isReloading ? 'RELOADING' : `${snap.ammo} / ${snap.maxAmmo}`;
    if (ammoText !== this.prevAmmoText) {
      this.prevAmmoText = ammoText;
      this.hudAmmoText.textContent = ammoText;
    }
    if (snap.ammo !== this.prevAmmoCount) {
      this.prevAmmoCount = snap.ammo;
      for (let i = 0; i < this.pipElements.length; i++) {
        this.pipElements[i].classList.toggle('spent', i >= snap.ammo);
      }
    }

    const camLabel = this.formatCameraModeLabel(snap.cameraMode);
    if (camLabel !== this.prevCamLabel) {
      this.prevCamLabel = camLabel;
      this.hudCamLabel.textContent = camLabel;
    }

    const muteLabel = snap.muted ? 'MUTED' : 'AUDIO ON';
    if (muteLabel !== this.prevMuteLabel) {
      this.setMutedUI(snap.muted);
    }

    if (this.touchZoomBar) {
      const showZoom = Boolean(snap.isTouch && snap.cameraMode === 'top');
      if (showZoom !== this.prevTouchZoomVisible) {
        this.prevTouchZoomVisible = showZoom;
        this.touchZoomBar.classList.toggle('hidden', !showZoom);
      }
    }

    if (this.hudModeBadges) {
      const badges: Array<{ text: string; cls: string }> = [];
      if (snap.isGlider) {
        badges.push({ text: 'GLIDER FLIGHT', cls: 'mode-badge glider' });
        if (snap.inThermal) badges.push({ text: 'THERMAL LIFT', cls: 'mode-badge thermal' });
        if ((snap.proximity ?? 0) > 0.35) badges.push({ text: 'PROXIMITY SKIM', cls: 'mode-badge skim' });
      }
      if (snap.isCircuit && snap.infiniteLaps) {
        badges.push({ text: 'HOT LAP ∞', cls: 'mode-badge hotlap' });
      }
      if (snap.isCircuit && snap.mutationBadge) {
        badges.push({ text: snap.mutationBadge, cls: 'mode-badge mutation' });
      }
      if (snap.isCircuit && snap.forgivingGaps) {
        badges.push({ text: 'FORGIVING GAPS', cls: 'mode-badge forgiving' });
      }
      if (snap.overdrive) badges.push({ text: snap.isGlider ? 'AIR BOOST' : 'OVERDRIVE', cls: 'mode-badge overdrive' });
      if (snap.autoAimOn) badges.push({ text: 'AUTO-AIM', cls: 'mode-badge' });
      if (snap.assistOn) badges.push({ text: snap.isGlider ? 'FLIGHT ASSIST' : 'AUTO-STEER', cls: 'mode-badge' });
      if (!snap.isGlider && snap.autoThrottleOn) badges.push({ text: 'AUTO-THROTTLE', cls: 'mode-badge' });
      if (!snap.isGlider && snap.autoTricksOn === false) badges.push({ text: 'MANUAL TRICKS', cls: 'mode-badge' });
      const badgeKey = badges.map((b) => `${b.text}:${b.cls}`).join('|');
      if (badgeKey !== this.prevModeBadges) {
        this.prevModeBadges = badgeKey;
        this.hudModeBadges.replaceChildren(
          ...badges.map((b) => {
            const span = document.createElement('span');
            span.className = b.cls;
            span.textContent = b.text;
            return span;
          })
        );
      }
    }

    const delta = snap.ghostDelta;
    const deltaText = delta === null ? '' : `${delta < 0 ? '−' : '+'}${Math.abs(delta).toFixed(1)}`;
    if (deltaText !== this.prevGhostDelta) {
      this.prevGhostDelta = deltaText;
      this.ghostDelta.textContent = deltaText;
      this.ghostDelta.classList.toggle('behind', delta !== null && delta > 0);
    }

    const note = snap.isRespawning ? null : snap.trailNote;
    const noteKey = note ? `${note.warning ? '!' : ''}${note.text}` : '';
    if (noteKey !== this.prevTrailNote) {
      this.prevTrailNote = noteKey;
      this.dropAlert.classList.toggle('hidden', !note);
      if (note) {
        this.dropAlert.textContent = note.warning ? `BRAKE · ${note.text}` : note.text;
        this.dropAlert.classList.toggle('warning', note.warning);
      }
    }

    const respawnHidden = !snap.isRespawning;
    if (respawnHidden !== this.prevRespawnHidden) {
      this.prevRespawnHidden = respawnHidden;
      this.respawnBanner.classList.toggle('hidden', respawnHidden);
    }

    if (snap.reticleX !== this.prevReticleX || snap.reticleY !== this.prevReticleY) {
      this.prevReticleX = snap.reticleX;
      this.prevReticleY = snap.reticleY;
      this.reticle.style.transform = `translate3d(${snap.reticleX}px, ${snap.reticleY}px, 0)`;
    }

    if (snap.aimLocked !== this.prevAimLocked) {
      this.prevAimLocked = snap.aimLocked;
      this.reticle.classList.toggle('locked', snap.aimLocked);
    }

    if (snap.isReloading !== this.prevReloading) {
      this.prevReloading = snap.isReloading;
      this.reticle.classList.toggle('reloading', snap.isReloading);
    }
    if (snap.isReloading) {
      const dashOffset = `${(132 * (1 - Math.max(0, Math.min(1, snap.reloadProgress)))).toFixed(1)}`;
      if (dashOffset !== this.prevReloadDash) {
        this.prevReloadDash = dashOffset;
        this.reticleReloadArc.style.strokeDashoffset = dashOffset;
      }
    }

    const preloading = snap.grounded && snap.preload > 0.04;
    if (preloading !== this.prevPreloading) {
      this.prevPreloading = preloading;
      this.reticle.classList.toggle('preloading', preloading);
    }
    if (preloading && this.reticlePreloadArc) {
      const pDash = `${(163.4 * (1 - Math.max(0, Math.min(1, snap.preload)))).toFixed(1)}`;
      if (pDash !== this.prevPreloadDash) {
        this.prevPreloadDash = pDash;
        this.reticlePreloadArc.style.strokeDashoffset = pDash;
      }
    }

    if (snap.hitMarkerActive !== this.prevHitActive) {
      this.prevHitActive = snap.hitMarkerActive;
      this.hitMarker.classList.toggle('active', snap.hitMarkerActive);
    }
    if (snap.hitMarkerCritical !== this.prevHitCritical) {
      this.prevHitCritical = snap.hitMarkerCritical;
      this.hitMarker.classList.toggle('critical', snap.hitMarkerCritical);
    }

    if (this.damageVignette) {
      const df = snap.damageFlash ?? 0;
      const opStr = df > 0.01 ? Math.min(0.85, df * 0.78).toFixed(2) : '0';
      if (opStr !== this.prevDamageOpacity) {
        this.prevDamageOpacity = opStr;
        this.damageVignette.style.opacity = opStr;
      }
    }
  }

  showSummary(summary: FinishSummary): void {
    this.setPhase(summary.won ? 'finished' : 'gameover');
    const lapCount = summary.lapTimes?.length ?? 0;
    this.finishEyebrow.textContent = summary.won
      ? summary.isGlider
        ? `CANYON MOUTH REACHED · ${summary.ringsPassed ?? 0}/${summary.totalRings ?? 0} RINGS`
        : summary.isCircuit
          ? summary.infiniteLaps
            ? `${(summary.archetypeLabel ?? 'CANYON CIRCUIT').toUpperCase()} · HOT LAP ∞ · ${lapCount} LAP${lapCount === 1 ? '' : 'S'}`
            : `${(summary.archetypeLabel ?? 'CANYON CIRCUIT').toUpperCase()} · ${lapCount || 3} LAPS`
          : this.climbing
            ? 'BACK ON THE RIM'
            : 'CANYON RIVER REACHED'
      : summary.isGlider
        ? 'GLIDER DOWN IN THE CANYON'
        : 'OUT OF GRIT ON THE LEDGE';
    this.finishTitle.textContent = !summary.won
      ? summary.isGlider
        ? 'CRASHED'
        : 'WIPED OUT'
      : summary.isGlider
        ? 'FLIGHT COMPLETE'
        : summary.isCircuit
          ? summary.infiniteLaps
            ? 'HOT LAP COMPLETE'
            : 'CIRCUIT COMPLETE'
          : this.climbing
            ? 'CLIMB COMPLETE'
            : 'DESCENT COMPLETE';
    this.otherWayBtn.classList.toggle('hidden', !summary.won);

    if (this.finishLapsRow) {
      if (summary.isCircuit && summary.lapTimes && summary.lapTimes.length > 0) {
        const best = summary.bestLap ?? Math.min(...summary.lapTimes);
        const pills: HTMLElement[] = [];
        if (summary.lapTimes.length > 5) {
          const bestPill = document.createElement('span');
          bestPill.className = 'finish-lap-pill best-lap';
          bestPill.textContent = `BEST LAP: ${formatTime(best)} ★`;
          pills.push(bestPill);
          const startIdx = summary.lapTimes.length - 4;
          for (let idx = startIdx; idx < summary.lapTimes.length; idx++) {
            const lt = summary.lapTimes[idx];
            const span = document.createElement('span');
            const isBest = Math.abs(lt - best) < 0.005;
            span.className = isBest ? 'finish-lap-pill best-lap' : 'finish-lap-pill';
            span.textContent = `LAP ${idx + 1}: ${formatTime(lt)}${isBest ? ' ★' : ''}`;
            pills.push(span);
          }
        } else {
          for (let idx = 0; idx < summary.lapTimes.length; idx++) {
            const lt = summary.lapTimes[idx];
            const span = document.createElement('span');
            const isBest = Math.abs(lt - best) < 0.005;
            span.className = isBest ? 'finish-lap-pill best-lap' : 'finish-lap-pill';
            span.textContent = `LAP ${idx + 1}: ${formatTime(lt)}${isBest ? ' ★' : ''}`;
            pills.push(span);
          }
        }
        this.finishLapsRow.replaceChildren(...pills);
        this.finishLapsRow.classList.remove('hidden');
      } else {
        this.finishLapsRow.classList.add('hidden');
      }
    }

    const timeBoxLabel = this.statTime.parentElement?.querySelector('span');
    if (timeBoxLabel) {
      timeBoxLabel.textContent =
        summary.isCircuit && summary.infiniteLaps && summary.bestLap != null ? 'BEST LAP' : 'RUN TIME';
    }

    const effectiveTime =
      summary.isCircuit && summary.infiniteLaps && summary.bestLap != null ? summary.bestLap : summary.runTime;

    let rank = 'C';
    if (!summary.won) rank = 'D';
    else if (summary.score >= 16000 * summary.lengthScale && effectiveTime <= summary.parTime * 1.2) rank = 'S';
    else if (summary.score >= 10000 * summary.lengthScale) rank = 'A';
    else if (summary.score >= 5000 * summary.lengthScale) rank = 'B';

    this.finishRank.textContent = rank;
    this.finishMedal.className = `medal-badge ${summary.medal}`;
    this.finishMedalName.textContent = summary.medal === 'none' ? '' : summary.medal.toUpperCase();
    this.statScore.parentElement?.classList.toggle('new-best', summary.newBestScore);
    this.statTime.parentElement?.classList.toggle(
      'new-best',
      Boolean(summary.isCircuit && summary.infiniteLaps ? summary.newBestLap : summary.newBestTime)
    );
    this.statScore.textContent = Math.round(summary.score).toLocaleString();
    this.statTime.textContent = formatTime(effectiveTime);
    this.statCombo.textContent = `x${summary.bestMultiplier}`;
    this.statTricks.textContent = `${summary.tricksLanded}`;
    this.statKills.textContent = `${summary.eliminations}`;
    this.statAcc.textContent = `${summary.accuracyPct}%`;
  }
}

export function formatTime(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  const tenths = Math.floor((seconds * 10) % 10);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}
