import { CalloutItem } from '../entities/TrickSystem';
import { CameraMode } from '../camera/CameraRig';
import type { GoalState, Medal } from '../core/Goals';
import type { RingArrow } from './RingBearing';
import { matchGraphicsPreset, type GraphicsSettings } from '../core/GraphicsSettings';
import type { CanyonPath } from '../world/CanyonPath';
import type { SplitLayout } from '../shaders/SplitScreenRenderer';
import {
  formatAssignmentShort,
  formatKeyList,
  formatPadBinding,
  MAX_PLAYERS,
  PLAYER_META,
  resolvePadGlyphStyle,
  type ControlProfile,
  type PadInputBinding,
  type PlayerCount,
  type PlayerIndex,
} from '../core/ControlBindings';
import type {
  CanyonBiomeId,
  CanyonCustomOptions,
  CircuitArchetype,
  CircuitMode,
  LinearArchetype,
  Route,
  TimeOfDayId,
  WeatherId,
} from '../world/CanyonTheme';

/** Seconds of a run the seed / biome line stays on the top-left panel. */
const SEED_BADGE_SECONDS = 8;

export interface SplitPlayerHudSnap {
  place: number;
  progress: number;
  elevation: number;
  score: number;
  multiplier: number;
  comboRatio: number;
  hp: number;
  speedKmh: number;
  overdrive: boolean;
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
  aimLocked: boolean;
  sightHidden?: boolean;
  reticleX: number;
  reticleY: number;
  isRespawning: boolean;
  isSpunOut: boolean;
  spinoutReason?: 'shot' | 'barrel';
  finished: boolean;
  wipedOut: boolean;
  damageFlash: number;
  isCircuit: boolean;
  infiniteLaps: boolean;
  lap: number;
  totalLaps: number;
}

export interface SplitHudSnapshot {
  runTime: number;
  muted: boolean;
  collideOn: boolean;
  shootOn: boolean;
  finishCountdown: number | null;
  players: SplitPlayerHudSnap[];
}

export interface SplitPlayerFinishStats {
  playerIndex: PlayerIndex;
  place: number;
  statusLabel: string;
  score: number;
  timeSeconds: number | null;
  bestLapSeconds: number | null;
  lapsCompleted: number;
  bestMultiplier: number;
  tricksLanded: number;
  pvpSpinouts: number;
  accuracyPct: number;
  /** Rounds won so far in this split-screen series (this one included). */
  seriesWins: number;
}

export interface SplitFinishSummary {
  playerCount: 2 | 3 | 4;
  winnerIndex: number; // -1 = draw / all wiped out
  circuit: boolean;
  /** Hot Lap has no finish line: the card shows laps and best lap instead of a finish time. */
  hotLap: boolean;
  headline: string;
  eyebrow: string;
  /** 'ROUND 3 · SERIES 2-1' style line shown under the headline. */
  seriesLine: string;
  players: SplitPlayerFinishStats[];
}

export type GamePhase = 'title' | 'playing' | 'paused' | 'debug' | 'freecam' | 'finished' | 'gameover';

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
  /** Auto-aim is doing the pointing, so the sight itself stays off screen (hit markers still show). */
  sightHidden?: boolean;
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
  /** Active run mutators and the Time Attack clock. */
  mutatorBadge?: string;
  playerPos?: { x: number; z: number };
  playerFwd?: { x: number; z: number };
  ghostPos?: { x: number; z: number };
  ghostVisible?: boolean;
  isGlider?: boolean;
  ringsPassed?: number;
  totalRings?: number;
  climbRate?: number;
  /** Glider: metres above the river and nose pitch in radians. */
  agl?: number;
  pitch?: number;
  /** Glider: arrow toward the next ring; absent or `show` false hides it. */
  ringArrow?: RingArrow | null;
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
  /** Score from tricks and the time bonus on top of it (score = trickScore + timeBonus). */
  trickScore?: number;
  timeBonus?: number;
  /** The record this run was up against (the time that counts: Hot Lap compares best laps), before it was saved. */
  prevBestTime?: number | null;
  isCircuit?: boolean;
  infiniteLaps?: boolean;
  archetypeLabel?: string;
  lapTimes?: number[];
  bestLap?: number | null;
  newBestLap?: boolean;
  isGlider?: boolean;
  ringsPassed?: number;
  totalRings?: number;
  /** Mutators the run was played under, with the score multiplier. */
  mutators?: string;
  /** Why a lost run ended, when it was not a wipe-out (a mutator's rule). */
  endReason?: { eyebrow: string; title: string };
  /** Labels of bike liveries this run unlocked. */
  liveriesUnlocked?: string[];
  /** The score this run was up against, before it was saved. */
  prevBestScore?: number | null;
  /** Non-zero per-run counts for the stat grid. */
  stats?: { label: string; value: string }[];
  goals?: { text: string; state: GoalState }[];
}

export interface LiveryChoice {
  id: string;
  label: string;
  requirement: string;
  color: string;
  locked: boolean;
}

export interface LoadingUIState {
  active: boolean;
  percent: number;
  stage: string;
  detail?: string;
  eyebrow?: string;
  heading?: string;
  showModal?: boolean;
  launchQueued?: boolean;
}

export class HUDController {
  private readonly reticle = document.getElementById('reticle')!;
  private readonly damageVignette = document.getElementById('damage-vignette');
  private readonly reticleReloadArc = document.getElementById('reticle-reload-arc') as unknown as SVGCircleElement;
  private readonly reticlePreloadArc = document.getElementById('reticle-preload-arc') as unknown as SVGCircleElement | null;
  private readonly hitMarker = document.getElementById('hit-marker')!;
  private readonly hudModeBadges = document.getElementById('hud-mode-badges');
  private readonly hudToast = document.getElementById('hud-toast');
  private readonly mHudSpeed = document.getElementById('m-hud-speed');
  private readonly mHudProgress = document.getElementById('m-hud-progress');
  private readonly mHudTimer = document.getElementById('m-hud-timer');
  private readonly mDescentFill = document.getElementById('m-descent-fill');
  private readonly mGritFill = document.getElementById('m-grit-fill');
  private readonly mHudScore = document.getElementById('m-hud-score');
  private readonly mHudMult = document.getElementById('m-hud-mult');
  private readonly mComboFill = document.getElementById('m-combo-fill');
  readonly mobilePauseBtn = document.getElementById('mobile-pause-btn') as HTMLButtonElement | null;
  private readonly setupAdvancedDetails = document.getElementById('setup-advanced-details') as HTMLDetailsElement | null;

  private readonly hudTop = document.getElementById('hud-top')!;
  private readonly hudBottom = document.getElementById('hud-bottom')!;

  private readonly hudElev = document.getElementById('hud-elev')!;
  private readonly hudElevLabel = document.getElementById('hud-elev-label')!;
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
  private readonly ringArrowEl = document.getElementById('ring-arrow')!;
  private readonly ringArrowChev = document.getElementById('ring-arrow-chev')!;
  private readonly ringArrowDist = document.getElementById('ring-arrow-dist')!;
  private prevRingArrow = '';
  private readonly goalLists = Array.from(document.querySelectorAll<HTMLElement>('.goal-list'));
  private readonly titleRecord = document.getElementById('title-record')!;
  private readonly titleLiverySwatches = document.getElementById('title-livery-swatches');
  private readonly titleLiveryHint = document.getElementById('title-livery-hint');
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

  private readonly titleLoadPanel = document.getElementById('title-load-panel');
  private readonly titleLoadStage = document.getElementById('title-load-stage');
  private readonly titleLoadDetail = document.getElementById('title-load-detail');
  private readonly titleLoadPct = document.getElementById('title-load-pct');
  private readonly titleLoadTrack = document.getElementById('title-load-track');
  private readonly titleLoadFill = document.getElementById('title-load-fill');

  private readonly loadingOverlay = document.getElementById('loading-overlay');
  private readonly loadingEyebrow = document.getElementById('loading-eyebrow');
  private readonly loadingHeading = document.getElementById('loading-heading');
  private readonly loadingStage = document.getElementById('loading-stage');
  private readonly loadingDetail = document.getElementById('loading-detail');
  private readonly loadingPct = document.getElementById('loading-pct');
  private readonly loadingTrack = document.getElementById('loading-track');
  private readonly loadingFill = document.getElementById('loading-fill');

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
  readonly mutatorPills = Array.from(document.querySelectorAll<HTMLButtonElement>('.mutator-pill'));
  readonly mutatorRow = document.getElementById('mutator-row');
  readonly routePills = Array.from(document.querySelectorAll<HTMLButtonElement>('.route-pill'));
  readonly linearOptionsRow = document.getElementById('linear-options-row');
  readonly linearSelect = document.getElementById('linear-select') as HTMLSelectElement | null;
  readonly circuitOptionsRow = document.getElementById('circuit-options-row');
  readonly pauseGapsRow = document.getElementById('pause-gaps-row');
  readonly circuitSelect = document.getElementById('circuit-select') as HTMLSelectElement | null;
  readonly circuitModePills = Array.from(document.querySelectorAll<HTMLButtonElement>('.circuit-mode-pill'));
  readonly gapPills = Array.from(document.querySelectorAll<HTMLButtonElement>('.gap-pill'));
  readonly pauseFinishHotlapBtn = document.getElementById('pause-finish-hotlap-btn') as HTMLButtonElement | null;
  readonly pauseFreeCamBtn = document.getElementById('pause-freecam-btn') as HTMLButtonElement | null;
  readonly pauseDebugBtn = document.getElementById('pause-debug-btn') as HTMLButtonElement | null;
  readonly freeCamHud = document.getElementById('freecam-hud') as HTMLElement | null;
  readonly freeCamSnapBtn = document.getElementById('freecam-snap-btn') as HTMLButtonElement | null;
  readonly freeCamExitBtn = document.getElementById('freecam-exit-btn') as HTMLButtonElement | null;
  private readonly freeCamCoords = document.getElementById('freecam-coords') as HTMLElement | null;
  private readonly freeCamSpeed = document.getElementById('freecam-speed') as HTMLElement | null;
  private readonly freeCamRoofs = document.getElementById('freecam-roofs') as HTMLElement | null;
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
  private readonly finishBreakdown = document.getElementById('finish-breakdown');
  private route: Route = 'descent';
  private circuitMode: CircuitMode = 'race';
  private climbing = false;
  private startLoading = false;
  private startLoadPct = 0;
  private startLaunchQueued = false;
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
  readonly touchSteerPills = Array.from(document.querySelectorAll<HTMLButtonElement>('.touch-steer-pill'));
  readonly lineHoldPills = Array.from(document.querySelectorAll<HTMLButtonElement>('.line-hold-pill'));
  readonly autoFirePills = Array.from(document.querySelectorAll<HTMLButtonElement>('.auto-fire-pill'));
  readonly touchSidePills = Array.from(document.querySelectorAll<HTMLButtonElement>('.touch-side-pill'));
  readonly pauseMuteBtn = document.getElementById('pause-mute-btn') as HTMLButtonElement | null;
  readonly finishMenuBtn = document.getElementById('finish-menu-btn') as HTMLButtonElement | null;
  readonly motionBlurInputs = Array.from(
    document.querySelectorAll<HTMLInputElement>('input[data-blur-input="motion"]')
  );
  readonly depthBlurInputs = Array.from(
    document.querySelectorAll<HTMLInputElement>('input[data-blur-input="depth"]')
  );
  readonly sensitivityInputs = Array.from(
    document.querySelectorAll<HTMLInputElement>('input[data-sensitivity-input]')
  );
  private readonly motionBlurVals = Array.from(
    document.querySelectorAll<HTMLElement>('[data-blur-val="motion"]')
  );
  private readonly depthBlurVals = Array.from(
    document.querySelectorAll<HTMLElement>('[data-blur-val="depth"]')
  );
  private readonly sensitivityVals = Array.from(
    document.querySelectorAll<HTMLElement>('[data-sensitivity-val]')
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
  private readonly gfxLockNotes = Array.from(document.querySelectorAll<HTMLElement>('[data-gfx-lock-note]'));
  private graphicsLocked = false;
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

  // Local 2–4 Player Split-Screen UI & HUD references
  readonly playerModePills = Array.from(document.querySelectorAll<HTMLButtonElement>('.player-mode-pill'));
  readonly pvpCollidePills = Array.from(document.querySelectorAll<HTMLButtonElement>('.pvp-collide-pill'));
  readonly pvpShootPills = Array.from(document.querySelectorAll<HTMLButtonElement>('.pvp-shoot-pill'));
  readonly splitLayoutPills = Array.from(document.querySelectorAll<HTMLButtonElement>('.split-layout-pill'));
  readonly twoPlayerOptionsRow = document.getElementById('two-player-options-row');
  private readonly splitLayoutOption = document.getElementById('split-layout-option');
  readonly pausePvpCollideRow = document.getElementById('pause-pvp-collide-row');
  readonly pausePvpShootRow = document.getElementById('pause-pvp-shoot-row');
  readonly splitHud = document.getElementById('split-hud');
  private readonly splitPanesContainer = document.getElementById('split-panes-container');
  private readonly splitQuadTelemetry = document.getElementById('split-quad-telemetry');
  private readonly splitQuadStandings = document.getElementById('split-quad-standings');
  private readonly splitQuadRules = document.getElementById('split-quad-rules');
  private prevSplitTimerStr = '';
  private prevSplitCountdownStr = '';
  private prevSplitQuadKey = '';
  private prevSplitQuadRules = '';
  readonly splitMuteBtn = document.getElementById('split-mute-btn') as HTMLButtonElement | null;
  readonly splitPauseBtn = document.getElementById('split-pause-btn') as HTMLButtonElement | null;
  readonly titleControlsBtn = document.getElementById('title-controls-btn') as HTMLButtonElement | null;
  readonly pauseControlsBtn = document.getElementById('pause-controls-btn') as HTMLButtonElement | null;
  private readonly titlePadStatusBadge = document.getElementById('title-pad-status-badge');
  private readonly summarySpans = [
    document.getElementById('summary-p0'),
    document.getElementById('summary-p1'),
    document.getElementById('summary-p2'),
    document.getElementById('summary-p3'),
  ];
  private readonly summaryRowP2 = document.getElementById('summary-row-p2');
  private readonly summaryRowP3 = document.getElementById('summary-row-p3');
  private readonly padBikeSummarySpans = Array.from(
    document.querySelectorAll<HTMLElement>('[data-pad-summary="bike"]')
  );
  private readonly padGliderSummarySpans = Array.from(
    document.querySelectorAll<HTMLElement>('[data-pad-summary="glider"]')
  );
  private readonly padSummaryLabels = Array.from(
    document.querySelectorAll<HTMLElement>('[data-pad-summary-label]')
  );
  private prevPadCountBadge = -1;
  private prevControlsSig = '';
  private readonly splitMuteLabel = document.getElementById('split-mute-label');
  private readonly splitTimer = document.getElementById('split-timer');
  private readonly splitCountdown = document.getElementById('split-countdown');
  private readonly splitRuleCollide = document.getElementById('split-rule-collide');
  private readonly splitRuleShoot = document.getElementById('split-rule-shoot');
  private readonly finishPvpSection = document.getElementById('finish-pvp-section');
  private readonly finishPvpWinner = document.getElementById('finish-pvp-winner');
  private readonly finishPvpGrid = document.getElementById('finish-pvp-grid');
  private playerCount: PlayerCount = 1;
  private splitRecoilTimeouts: number[] = [0, 0, 0, 0];
  private readonly splitPanes: Array<{
    root: HTMLElement | null;
    damage: HTMLElement | null;
    reticle: HTMLElement | null;
    reloadArc: SVGCircleElement | null;
    preloadArc: SVGCircleElement | null;
    hitMarker: HTMLElement | null;
    place: HTMLElement | null;
    prog: HTMLElement | null;
    progFill: HTMLElement | null;
    elev: HTMLElement | null;
    spinBadge: HTMLElement | null;
    score: HTMLElement | null;
    mult: HTMLElement | null;
    comboFill: HTMLElement | null;
    callouts: HTMLElement | null;
    banner: HTMLElement | null;
    hp: HTMLElement | null;
    gritFill: HTMLElement | null;
    speed: HTMLElement | null;
    air: HTMLElement | null;
    preload: HTMLElement | null;
    ammoText: HTMLElement | null;
    ammoPips: HTMLElement | null;
    pipEls: HTMLElement[];
    cam: HTMLElement | null;
  }> = [];

  private pipElements: HTMLElement[] = [];
  private recoilTimeout = 0;

  // Dirty-value cache eliminates redundant 60-144Hz DOM text/style/class mutations & layout reflows
  private prevElev = '';
  private prevElevLabel = 'ALT';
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
  private prevShowSeed = true;
  private prevMuteLabel = '';
  private prevTrailNote: string | null = null;
  private prevGoals = '';
  private prevAimLocked = false;
  private prevSightHidden: boolean | null = null;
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
  private prevMobileProgress = '';
  private prevGoalTextsKey = '';
  private prevHitActive: boolean | null = null;
  private prevHitCritical: boolean | null = null;
  private prevDamageOpacity = '0';

  constructor() {
    this.buildAmmoPips(8);
    this.initSplitPanes();
  }

  private formatPlaceLabel(place: number): string {
    return place === 1 ? '1ST' : place === 2 ? '2ND' : place === 3 ? '3RD' : `${place}TH`;
  }

  private initSplitPanes(): void {
    const container = this.splitPanesContainer;
    if (container) {
      container.innerHTML = '';
      for (let idx = 0; idx < MAX_PLAYERS; idx++) {
        const meta = PLAYER_META[idx];
        const tag = meta.tagClass;
        const paneEl = document.createElement('div');
        paneEl.id = `split-pane-${idx}`;
        paneEl.className = `split-pane split-pane-${tag}${idx >= 2 ? ' hidden' : ''}`;
        paneEl.innerHTML = `
          <div id="split-damage-${idx}" class="split-damage-vignette" aria-hidden="true"></div>
          <div id="split-reticle-${idx}" class="reticle split-reticle split-reticle-${tag} hidden" aria-hidden="true">
            <svg viewBox="0 0 64 64" class="reticle-svg">
              <circle cx="32" cy="32" r="26" class="reticle-preload-arc" id="split-reticle-preload-${idx}" />
              <circle cx="32" cy="32" r="14" class="reticle-ring" />
              <circle cx="32" cy="32" r="21" class="reticle-reload-arc" id="split-reticle-reload-${idx}" />
              <line x1="32" y1="6" x2="32" y2="15" class="reticle-tick" />
              <line x1="32" y1="49" x2="32" y2="58" class="reticle-tick" />
              <line x1="6" y1="32" x2="15" y2="32" class="reticle-tick" />
              <line x1="49" y1="32" x2="58" y2="32" class="reticle-tick" />
              <circle cx="32" cy="32" r="2.2" class="reticle-dot" />
              <g id="split-hit-marker-${idx}" class="hit-marker">
                <line x1="20" y1="20" x2="26" y2="26" />
                <line x1="44" y1="20" x2="38" y2="26" />
                <line x1="20" y1="44" x2="26" y2="38" />
                <line x1="44" y1="44" x2="38" y2="38" />
              </g>
            </svg>
          </div>
          <div class="split-pane-top">
            <div class="hud-panel split-id-panel">
              <div class="split-id-row">
                <span class="split-player-tag ${tag}">${meta.shortLabel} · ${meta.plateNumber}</span>
                <span id="split-place-${idx}" class="split-place-badge">${this.formatPlaceLabel(idx + 1)}</span>
                <span id="split-prog-${idx}" class="split-prog-text">0%</span>
              </div>
              <div class="descent-track split-prog-track">
                <div id="split-prog-fill-${idx}" class="descent-fill split-fill-${tag}"></div>
              </div>
              <div class="split-meta-row">
                <span id="split-elev-${idx}">ALT 535m</span>
                <span id="split-spin-badge-${idx}" class="split-spin-badge hidden">SPUN OUT!</span>
              </div>
            </div>
            <div class="hud-panel split-score-panel">
              <div class="split-score-row">
                <span id="split-mult-${idx}" class="multiplier-value">x1</span>
                <span id="split-score-${idx}" class="score-value">0</span>
              </div>
              <div class="combo-bar-track split-combo-track">
                <div id="split-combo-fill-${idx}" class="combo-bar-fill"></div>
              </div>
              <ul id="split-callouts-${idx}" class="callout-feed split-callout-feed"></ul>
            </div>
          </div>
          <div id="split-banner-${idx}" class="split-center-banner hidden">RECOVERING ON LEDGE...</div>
          <div class="split-pane-bottom">
            <div class="hud-panel split-rider-panel">
              <div class="grit-header">
                <span class="tag-label">GRIT</span>
                <span id="split-hp-${idx}" class="grit-num">100</span>
              </div>
              <div class="grit-track">
                <div id="split-grit-fill-${idx}" class="grit-fill"></div>
              </div>
              <div class="speed-row">
                <div class="speed-block">
                  <span id="split-speed-${idx}" class="speed-num">0</span>
                  <span class="speed-unit">KM/H</span>
                </div>
                <div class="air-block">
                  <span id="split-air-${idx}" class="air-tag">ON LEDGE</span>
                  <div class="preload-track">
                    <div id="split-preload-${idx}" class="preload-fill"></div>
                  </div>
                </div>
              </div>
            </div>
            <div class="hud-panel split-weapon-panel">
              <div class="weapon-header">
                <span class="tag-label">PISTOL</span>
                <span id="split-ammo-text-${idx}" class="ammo-text">8 / 8</span>
              </div>
              <div id="split-ammo-pips-${idx}" class="ammo-pips"></div>
              <div class="split-cam-row">
                <span class="split-cam-tag">[V] <span id="split-cam-${idx}">3RD PERSON</span></span>
              </div>
            </div>
          </div>
        `;
        container.appendChild(paneEl);
      }
    }

    for (let idx = 0; idx < MAX_PLAYERS; idx++) {
      const ammoPips = document.getElementById(`split-ammo-pips-${idx}`);
      const pipEls: HTMLElement[] = [];
      if (ammoPips) {
        ammoPips.innerHTML = '';
        for (let k = 0; k < 8; k++) {
          const pip = document.createElement('div');
          pip.className = 'ammo-pip';
          ammoPips.appendChild(pip);
          pipEls.push(pip);
        }
      }
      this.splitPanes.push({
        root: document.getElementById(`split-pane-${idx}`),
        damage: document.getElementById(`split-damage-${idx}`),
        reticle: document.getElementById(`split-reticle-${idx}`),
        reloadArc: document.getElementById(`split-reticle-reload-${idx}`) as unknown as SVGCircleElement | null,
        preloadArc: document.getElementById(`split-reticle-preload-${idx}`) as unknown as SVGCircleElement | null,
        hitMarker: document.getElementById(`split-hit-marker-${idx}`),
        place: document.getElementById(`split-place-${idx}`),
        prog: document.getElementById(`split-prog-${idx}`),
        progFill: document.getElementById(`split-prog-fill-${idx}`),
        elev: document.getElementById(`split-elev-${idx}`),
        spinBadge: document.getElementById(`split-spin-badge-${idx}`),
        score: document.getElementById(`split-score-${idx}`),
        mult: document.getElementById(`split-mult-${idx}`),
        comboFill: document.getElementById(`split-combo-fill-${idx}`),
        callouts: document.getElementById(`split-callouts-${idx}`),
        banner: document.getElementById(`split-banner-${idx}`),
        hp: document.getElementById(`split-hp-${idx}`),
        gritFill: document.getElementById(`split-grit-fill-${idx}`),
        speed: document.getElementById(`split-speed-${idx}`),
        air: document.getElementById(`split-air-${idx}`),
        preload: document.getElementById(`split-preload-${idx}`),
        ammoText: document.getElementById(`split-ammo-text-${idx}`),
        ammoPips,
        pipEls,
        cam: document.getElementById(`split-cam-${idx}`),
      });
    }
  }

  setSplitScreenUI(playerCount: PlayerCount, collideOn: boolean, shootOn: boolean, layout: SplitLayout): void {
    this.playerCount = playerCount;
    const isSplit = playerCount > 1;
    const isQuad = playerCount >= 3;
    document.body.classList.toggle('mode-two-player', isSplit);
    for (const btn of this.playerModePills) {
      btn.classList.toggle('active', btn.dataset.players === String(playerCount));
    }
    this.twoPlayerOptionsRow?.classList.toggle('hidden', !isSplit);
    this.splitLayoutOption?.classList.toggle('hidden', isQuad);
    this.pausePvpCollideRow?.classList.toggle('hidden', !isSplit);
    this.pausePvpShootRow?.classList.toggle('hidden', !isSplit);
    this.summaryRowP2?.classList.toggle('hidden', playerCount < 3);
    this.summaryRowP3?.classList.toggle('hidden', playerCount < 4);

    const colVal = collideOn ? 'on' : 'off';
    for (const btn of this.pvpCollidePills) {
      btn.classList.toggle('active', btn.dataset.pvpCollide === colVal);
    }
    const shootVal = shootOn ? 'on' : 'off';
    for (const btn of this.pvpShootPills) {
      btn.classList.toggle('active', btn.dataset.pvpShoot === shootVal);
    }
    for (const btn of this.splitLayoutPills) {
      btn.classList.toggle('active', btn.dataset.splitLayout === layout);
    }
    if (this.splitHud) {
      this.splitHud.classList.toggle('layout-side', !isQuad && layout === 'side');
      this.splitHud.classList.toggle('layout-stack', !isQuad && layout === 'stack');
      this.splitHud.classList.toggle('layout-quad', isQuad);
    }
    for (let idx = 0; idx < this.splitPanes.length; idx++) {
      this.splitPanes[idx].root?.classList.toggle('hidden', idx >= playerCount);
    }
    this.splitQuadTelemetry?.classList.toggle('hidden', playerCount !== 3);

    if (this.splitRuleCollide) {
      this.splitRuleCollide.textContent = collideOn ? 'COLLIDE ON' : 'COLLIDE OFF';
      this.splitRuleCollide.classList.toggle('active', collideOn);
    }
    if (this.splitRuleShoot) {
      this.splitRuleShoot.textContent = shootOn ? 'PVP SHOT ON' : 'PVP SHOT OFF';
      this.splitRuleShoot.classList.toggle('active', shootOn);
    }
    if (!this.startLoading) {
      this.startBtn.textContent = this.getReadyStartButtonLabel();
    }
  }

  updateControlsSummary(profile: ControlProfile, connectedPads: number, p1PadId?: string): void {
    const p1 = profile.players[0];
    const glyphStyle = resolvePadGlyphStyle(p1.padSettings.glyphStyle, p1PadId);
    const padKeySig = (list: readonly PadInputBinding[]) =>
      list[0] ? `${list[0].kind}:${list[0].index}:${list[0].kind === 'axis' ? list[0].dir : 0}` : '-';
    const sig =
      `${connectedPads}|${glyphStyle}|${p1.padSettings.aimStick}|` +
      profile.players
        .map(
          (p) =>
            `${p.gamepad}:${p.keys.throttle[0] ?? ''}:${p.keys.fire[0] ?? ''}:${p.keys.camera[0] ?? ''}:${padKeySig(p.pad.throttle)}:${padKeySig(p.pad.brake)}:${padKeySig(p.pad.jump)}:${padKeySig(p.pad.fire)}:${padKeySig(p.pad.reload)}:${padKeySig(p.pad.whip)}:${padKeySig(p.pad.camera)}:${padKeySig(p.pad.autoAim)}`
        )
        .join('|');
    if (sig === this.prevControlsSig) return;
    this.prevControlsSig = sig;

    if (this.titlePadStatusBadge && connectedPads !== this.prevPadCountBadge) {
      this.prevPadCountBadge = connectedPads;
      this.titlePadStatusBadge.textContent =
        connectedPads === 0
          ? '0 PADS'
          : connectedPads === 1
            ? '1 PAD READY'
            : `${connectedPads} PADS READY`;
      this.titlePadStatusBadge.classList.toggle('has-pads', connectedPads > 0);
    }

    const p1Btn = (list: readonly PadInputBinding[]) =>
      list.length > 0 ? formatPadBinding(list[0], glyphStyle) : '—';
    const aimTxt =
      p1.padSettings.aimStick === 'right'
        ? 'R-Stick Aim'
        : p1.padSettings.aimStick === 'left'
          ? 'L-Stick Aim'
          : 'No Stick Aim';
    const familyLabel =
      glyphStyle === 'playstation'
        ? 'GAMEPAD (PS)'
        : glyphStyle === 'nintendo'
          ? 'GAMEPAD (SWITCH)'
          : 'GAMEPAD (XBOX)';
    for (const el of this.padSummaryLabels) {
      el.textContent = connectedPads > 0 ? `${familyLabel} · READY` : familyLabel;
    }
    const bikePadText = `${p1Btn(p1.pad.throttle)} Gas · ${p1Btn(p1.pad.brake)} Brake · L-Stick Steer/Flips · ${aimTxt} · ${p1Btn(p1.pad.fire)} Shoot · ${p1Btn(p1.pad.jump)} Pop · ${p1Btn(p1.pad.reload)} Reload · ${p1Btn(p1.pad.whip)} Whip · ${p1Btn(p1.pad.camera)} Cam · ${p1Btn(p1.pad.autoAim)} Auto-Aim`;
    for (const el of this.padBikeSummarySpans) {
      el.textContent = bikePadText;
    }
    const gliderPadText = `L-Stick Bank & Dive/Climb · ${aimTxt} · ${p1Btn(p1.pad.fire)} Shoot · ${p1Btn(p1.pad.jump)} Flare · ${p1Btn(p1.pad.whip)} Tuck Boost · ${p1Btn(p1.pad.nac)}/${p1Btn(p1.pad.superman)} Roll · ${p1Btn(p1.pad.camera)} Cam`;
    for (const el of this.padGliderSummarySpans) {
      el.textContent = gliderPadText;
    }

    for (let i = 0; i < MAX_PLAYERS; i++) {
      const p = profile.players[i];
      const span = this.summarySpans[i];
      if (span) {
        span.textContent = `${formatKeyList(p.keys.throttle)}/${formatKeyList(p.keys.brake)}/${formatKeyList(p.keys.steerLeft)}/${formatKeyList(p.keys.steerRight)} · ${formatKeyList(p.keys.jump)} Pop · ${formatKeyList(p.keys.fire)} Shoot · ${formatAssignmentShort(p.gamepad)}`;
      }
      const camTag = this.splitPanes[i]?.cam?.parentElement;
      if (camTag && this.splitPanes[i]?.cam) {
        const k = formatKeyList(p.keys.camera);
        if (camTag.firstChild && camTag.firstChild.nodeType === Node.TEXT_NODE) {
          camTag.firstChild.textContent = `[${k}] `;
        }
      }
    }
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
    this.hudCamLabel.textContent = `VIEW: ${this.formatCameraModeLabel(mode)}`;
  }

  setEnemiesUI(enabled: boolean): void {
    const val = enabled ? 'on' : 'off';
    for (const btn of this.enemyPills) {
      btn.classList.toggle('active', btn.dataset.enemies === val);
    }
  }

  /** `daily`: today's canyon is showing, which brings its own twist in place of the player's picks. */
  setMutatorUI(active: readonly string[], unavailable = false, daily = false): void {
    for (const btn of this.mutatorPills) {
      btn.classList.toggle('active', !daily && active.includes(btn.dataset.mutator ?? ''));
      btn.disabled = daily;
    }
    this.mutatorRow?.classList.toggle('hidden', unavailable);
    if (this.mutatorRow) this.mutatorRow.dataset.daily = daily ? 'on' : 'off';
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
    this.linearOptionsRow?.classList.toggle('hidden', isCircuit || isGlider);
    this.circuitOptionsRow?.classList.toggle('hidden', !isCircuit);
    const gapsLabel = this.pauseGapsRow?.querySelector('.param-label');
    if (gapsLabel) {
      gapsLabel.textContent = isCircuit
        ? 'MULTI-LEVEL GAPS · STRICT VS BAILOUT'
        : 'LINEAR GAPS · STRICT VS BAILOUT';
    }
    this.pauseGapsRow?.classList.toggle('hidden', isGlider);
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
      this.startBtn.textContent = this.getReadyStartButtonLabel();
    }
  }

  setCircuitModeUI(mode: CircuitMode): void {
    this.circuitMode = mode;
    for (const btn of this.circuitModePills) {
      btn.classList.toggle('active', btn.dataset.circuitMode === mode);
    }
    this.setRouteUI(this.route);
  }

  setLinearArchetypeUI(archetype: LinearArchetype | 'auto'): void {
    if (!this.linearSelect) return;
    this.linearSelect.value = archetype;
    this.linearSelect.classList.toggle('is-custom', archetype !== 'auto');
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

    const altGroups: Array<Array<{ x: number; z: number; isBore: boolean }>> = [];
    for (const fz of path.forkZones) {
      const groupPts: Array<{ x: number; z: number; isBore: boolean }> = [];
      for (let s = fz.sWidenStart; s <= fz.sMergeEnd; s += step) {
        const ps = path.samplePath(s, 'alt');
        const roof = path.roofAt(s, 'alt');
        const isBore = roof !== null && (roof.style === 'bore' || roof.style === 'bore_gallery');
        const x = ps.trailPos.x;
        const z = ps.trailPos.z;
        groupPts.push({ x, z, isBore });
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
      if (groupPts.length >= 2) altGroups.push(groupPts);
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

    // Optional alt shortcut / high-line branch(es)
    for (const altPts of altGroups) {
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

  /** Touch-only options: steering style, line hold, auto fire and which thumb gets the buttons. */
  setTouchOptionsUI(steerStyle: string, lineHold: boolean, autoFire: boolean, swapSides: boolean): void {
    for (const btn of this.touchSteerPills) {
      btn.classList.toggle('active', btn.dataset.touchSteer === steerStyle);
    }
    for (const btn of this.lineHoldPills) {
      btn.classList.toggle('active', btn.dataset.lineHold === (lineHold ? 'on' : 'off'));
    }
    for (const btn of this.autoFirePills) {
      btn.classList.toggle('active', btn.dataset.autoFire === (autoFire ? 'on' : 'off'));
    }
    for (const btn of this.touchSidePills) {
      btn.classList.toggle('active', btn.dataset.touchSide === (swapSides ? 'left' : 'right'));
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
    // The button is a toggle, so the label names the setting and aria-pressed carries the state.
    const text = muted ? '🔇 SOUND OFF' : '🔊 SOUND ON';
    this.prevMuteLabel = label;
    this.hudMuteLabel.textContent = text;
    this.muteBtn.setAttribute('aria-pressed', String(!muted));
    if (this.splitMuteLabel) {
      this.splitMuteLabel.textContent = text;
    }
    this.splitMuteBtn?.setAttribute('aria-pressed', String(!muted));
    if (this.pauseMuteBtn) {
      this.pauseMuteBtn.textContent = text;
      this.pauseMuteBtn.setAttribute('aria-pressed', String(!muted));
      this.pauseMuteBtn.classList.toggle('active', !muted);
    }
  }

  setControlSensitivityUI(pct: number): void {
    const clamped = Math.max(25, Math.min(200, Math.round(pct)));
    const fillPct = `${(((clamped - 25) / 175) * 100).toFixed(1)}%`;
    const text = `${clamped}%`;
    for (const inp of this.sensitivityInputs) {
      inp.value = `${clamped}`;
      inp.style.setProperty('--slider-pct', fillPct);
    }
    for (const lbl of this.sensitivityVals) {
      lbl.textContent = text;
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
      textures: settings.textures,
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

  /** Adaptive fast mode: the graphics choices are still saved but only take effect after a reload. */
  setGraphicsLocked(locked: boolean): void {
    this.graphicsLocked = locked;
    for (const note of this.gfxLockNotes) note.hidden = !locked;
    for (const btn of [...this.gfxPresetPills, ...this.gfxSettingPills]) btn.classList.toggle('gfx-deferred', locked);
    this.prevResBadgeKey = '';
    this.setRenderScaleUI(1, false);
  }

  setRenderScaleUI(scale: number, dynamicEnabled: boolean): void {
    const pct = Math.round(scale * 100);
    const key = `${pct}|${dynamicEnabled ? 1 : 0}|${this.graphicsLocked ? 1 : 0}`;
    if (key === this.prevResBadgeKey) return;
    this.prevResBadgeKey = key;
    const isScaled = pct < 100 || this.graphicsLocked;
    const label = this.graphicsLocked
      ? 'PERF MODE'
      : pct < 100
        ? `RES ${pct}% (DYN)`
        : dynamicEnabled
          ? 'RES 100%'
          : 'RES 100% LOCK';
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

  private getReadyStartButtonLabel(): string {
    if (this.playerCount > 1) {
      const tag = `${this.playerCount}P`;
      return this.route === 'circuit'
        ? `START ${tag} CIRCUIT RACE`
        : this.climbing
          ? `START ${tag} CLIMB RACE`
          : `START ${tag} CANYON RACE`;
    }
    return this.route === 'glider'
      ? 'LAUNCH GLIDER'
      : this.route === 'circuit'
        ? this.circuitMode === 'hotlap'
          ? 'START HOT LAP ∞'
          : 'RACE THE CIRCUIT'
        : this.climbing
          ? 'CLIMB THE CANYON'
          : 'DROP INTO CANYON';
  }

  setStartButtonLoading(loading: boolean): void {
    this.startLoading = loading;
    this.startBtn.classList.toggle('is-loading', loading);
    if (!loading) {
      this.startLaunchQueued = false;
      this.startLoadPct = 0;
      this.startBtn.classList.remove('launch-queued');
      this.startBtn.style.removeProperty('--load-pct');
      this.startBtn.textContent = this.getReadyStartButtonLabel();
      this.titleLoadPanel?.classList.add('hidden');
      this.titleLoadPanel?.classList.remove('launch-queued');
      this.loadingOverlay?.classList.add('hidden');
      return;
    }
    const pct = Math.max(0, Math.min(100, Math.round(this.startLoadPct)));
    this.startBtn.style.setProperty('--load-pct', `${pct}%`);
    this.startBtn.classList.toggle('launch-queued', this.startLaunchQueued);
    this.startBtn.textContent = this.startLaunchQueued
      ? `LAUNCHING WHEN READY · ${pct}%`
      : `PREPARING CANYON · ${pct}%`;
  }

  setLoadingProgress(state: LoadingUIState): void {
    if (!state.active) {
      this.setStartButtonLoading(false);
      return;
    }
    const clampedPct = Math.max(0, Math.min(100, Math.round(state.percent)));
    const pctStr = `${clampedPct}%`;
    const stageText = state.stage || 'PREPARING CANYON';
    const detailText = state.detail ?? '';

    this.startLoading = true;
    this.startLoadPct = clampedPct;
    this.startLaunchQueued = Boolean(state.launchQueued);
    this.startBtn.classList.add('is-loading');
    this.startBtn.classList.toggle('launch-queued', this.startLaunchQueued);
    this.startBtn.style.setProperty('--load-pct', pctStr);
    this.startBtn.textContent = this.startLaunchQueued
      ? `LAUNCHING WHEN READY · ${pctStr}`
      : `PREPARING CANYON · ${pctStr}`;

    if (this.titleLoadPanel) {
      this.titleLoadPanel.classList.remove('hidden');
      this.titleLoadPanel.classList.toggle('launch-queued', this.startLaunchQueued);
    }
    if (this.titleLoadStage) this.titleLoadStage.textContent = stageText;
    if (this.titleLoadDetail) this.titleLoadDetail.textContent = detailText;
    if (this.titleLoadPct) this.titleLoadPct.textContent = pctStr;
    if (this.titleLoadTrack) this.titleLoadTrack.setAttribute('aria-valuenow', `${clampedPct}`);
    if (this.titleLoadFill) this.titleLoadFill.style.width = pctStr;

    const showModal = Boolean(state.showModal);
    if (this.loadingOverlay) {
      this.loadingOverlay.classList.toggle('hidden', !showModal);
    }
    if (showModal) {
      if (this.loadingEyebrow && state.eyebrow) this.loadingEyebrow.textContent = state.eyebrow;
      if (this.loadingHeading && state.heading) this.loadingHeading.textContent = state.heading;
      if (this.loadingStage) this.loadingStage.textContent = stageText;
      if (this.loadingDetail) this.loadingDetail.textContent = detailText;
      if (this.loadingPct) this.loadingPct.textContent = pctStr;
      if (this.loadingTrack) this.loadingTrack.setAttribute('aria-valuenow', `${clampedPct}`);
      if (this.loadingFill) this.loadingFill.style.width = pctStr;
    }
  }

  setPhase(phase: GamePhase): void {
    const isPlaying = phase === 'playing';
    const isSplit = this.playerCount > 1;
    const hideMouseCursor = isPlaying && !document.body.classList.contains('touch-active');
    document.body.classList.toggle('playing-cursor', hideMouseCursor);
    const show1pHud = !isSplit && phase !== 'title' && phase !== 'freecam';
    const showSplitHud = isSplit && phase !== 'title' && phase !== 'freecam';
    this.hudTop.classList.toggle('hidden', !show1pHud);
    this.hudBottom.classList.toggle('hidden', !show1pHud);
    this.reticle.classList.toggle('hidden', isSplit || !isPlaying);
    if (!isPlaying) {
      this.prevRingArrow = '';
      this.ringArrowEl.classList.add('hidden');
    }
    this.splitHud?.classList.toggle('hidden', !showSplitHud);
    this.freeCamHud?.classList.toggle('hidden', phase !== 'freecam');
    for (let idx = 0; idx < this.splitPanes.length; idx++) {
      this.splitPanes[idx].reticle?.classList.toggle('hidden', !isSplit || !isPlaying || idx >= this.playerCount);
    }
    this.finishPvpSection?.classList.toggle('hidden', !isSplit);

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
      for (const pane of this.splitPanes) {
        if (pane.damage) pane.damage.style.opacity = '0';
      }
    }
  }

  updateFreeCamHud(
    pos: { x: number; y: number; z: number },
    nearestS: number | null,
    speed: number,
    showRoofs: boolean,
    hiddenByUser: boolean
  ): void {
    if (!this.freeCamHud) return;
    this.freeCamHud.classList.toggle('hidden', hiddenByUser);
    if (hiddenByUser) return;
    if (this.freeCamCoords) {
      const sPart = nearestS !== null ? ` · s=${nearestS.toFixed(1)}m` : '';
      this.freeCamCoords.textContent = `XYZ (${pos.x.toFixed(1)}, ${pos.y.toFixed(1)}, ${pos.z.toFixed(1)})${sPart}`;
    }
    if (this.freeCamSpeed) {
      this.freeCamSpeed.textContent = `${Math.round(speed)} m/s`;
    }
    if (this.freeCamRoofs) {
      this.freeCamRoofs.textContent = showRoofs ? 'ROOFS ON' : 'ROOFS OFF';
    }
  }

  pulseSplitReticleRecoil(playerIdx: PlayerIndex): void {
    const ret = this.splitPanes[playerIdx]?.reticle;
    if (!ret) return;
    ret.classList.add('recoil');
    window.clearTimeout(this.splitRecoilTimeouts[playerIdx]);
    this.splitRecoilTimeouts[playerIdx] = window.setTimeout(() => {
      ret.classList.remove('recoil');
    }, 65);
  }

  pushSplitCallout(playerIdx: PlayerIndex, item: CalloutItem): void {
    const feed = this.splitPanes[playerIdx]?.callouts;
    if (!feed) return;
    const li = document.createElement('li');
    li.className = `callout-item kind-${item.kind}`;
    li.textContent = item.points > 0 ? `${item.label} +${item.points}` : item.label;
    feed.prepend(li);
    while (feed.children.length > 3) {
      feed.lastElementChild?.remove();
    }
    window.setTimeout(() => {
      li.remove();
    }, 2200);
  }

  clearSplitCallouts(): void {
    for (const pane of this.splitPanes) {
      if (pane.callouts) pane.callouts.innerHTML = '';
    }
  }

  updateSplitHud(snap: SplitHudSnapshot): void {
    if (this.splitTimer) {
      const tStr = formatTime(snap.runTime);
      if (tStr !== this.prevSplitTimerStr) {
        this.prevSplitTimerStr = tStr;
        this.splitTimer.textContent = tStr;
      }
    }
    if (this.splitCountdown) {
      const cStr = snap.finishCountdown !== null ? `FINISH IN ${Math.max(0, snap.finishCountdown).toFixed(1)}S` : '';
      if (cStr !== this.prevSplitCountdownStr) {
        this.prevSplitCountdownStr = cStr;
        if (cStr) {
          this.splitCountdown.textContent = cStr;
          this.splitCountdown.classList.remove('hidden');
        } else {
          this.splitCountdown.classList.add('hidden');
        }
      }
    }
    if (this.splitRuleCollide) {
      this.splitRuleCollide.textContent = snap.collideOn ? 'COLLIDE ON' : 'COLLIDE OFF';
      this.splitRuleCollide.classList.toggle('active', snap.collideOn);
    }
    if (this.splitRuleShoot) {
      this.splitRuleShoot.textContent = snap.shootOn ? 'PVP SHOT ON' : 'PVP SHOT OFF';
      this.splitRuleShoot.classList.toggle('active', snap.shootOn);
    }
    const muteLabel = snap.muted ? 'MUTED' : 'AUDIO ON';
    if (muteLabel !== this.prevMuteLabel) {
      this.setMutedUI(snap.muted);
    }

    const count = Math.min(snap.players.length, this.splitPanes.length);
    for (let idx = 0; idx < count; idx++) {
      const p = snap.players[idx];
      const pane = this.splitPanes[idx];
      if (!pane) continue;

      if (pane.place) {
        pane.place.textContent = this.formatPlaceLabel(p.place);
        pane.place.classList.toggle('second', p.place === 2);
        pane.place.classList.toggle('third', p.place === 3);
        pane.place.classList.toggle('fourth', p.place >= 4);
      }
      const pct = Math.max(0, Math.min(100, p.progress * 100));
      if (pane.prog) {
        pane.prog.textContent = p.isCircuit
          ? p.infiniteLaps
            ? `LAP ${p.lap} · ${Math.round(pct)}%`
            : `LAP ${p.lap}/${p.totalLaps} · ${Math.round(pct)}%`
          : `${Math.round(pct)}%`;
      }
      if (pane.progFill) {
        pane.progFill.style.width = `${pct.toFixed(1)}%`;
      }
      if (pane.elev) {
        pane.elev.textContent = `ALT ${Math.round(p.elevation)}m`;
      }
      if (pane.spinBadge) {
        pane.spinBadge.classList.toggle('hidden', !p.isSpunOut);
      }
      if (pane.score) {
        pane.score.textContent = Math.round(p.score).toLocaleString();
      }
      if (pane.mult) {
        pane.mult.textContent = `x${p.multiplier}`;
      }
      if (pane.comboFill) {
        pane.comboFill.style.width = `${Math.max(0, Math.min(100, p.comboRatio * 100)).toFixed(1)}%`;
      }
      const hpRound = Math.round(p.hp);
      if (pane.hp) {
        pane.hp.textContent = `${hpRound}`;
      }
      if (pane.gritFill) {
        pane.gritFill.style.width = `${Math.max(0, Math.min(100, hpRound))}%`;
        pane.gritFill.classList.toggle('low', p.hp <= 30);
      }
      if (pane.speed) {
        pane.speed.textContent = `${Math.round(p.speedKmh)}`;
        pane.speed.classList.toggle('overdrive', p.overdrive);
      }
      if (pane.air) {
        pane.air.textContent = p.isSpunOut
          ? 'SPUN OUT!'
          : p.grounded
            ? p.preload > 0.08
              ? 'PRELOADING'
              : 'ON LEDGE'
            : `AIR ${p.airTime.toFixed(1)}S`;
      }
      if (pane.preload) {
        pane.preload.style.width = `${Math.round(p.preload * 100)}%`;
      }
      if (pane.ammoText) {
        pane.ammoText.textContent = p.isReloading ? 'RELOADING' : `${p.ammo} / ${p.maxAmmo}`;
      }
      for (let k = 0; k < pane.pipEls.length; k++) {
        pane.pipEls[k].classList.toggle('spent', k >= p.ammo);
      }
      if (pane.cam) {
        pane.cam.textContent = this.formatCameraModeLabel(p.cameraMode);
      }
      if (pane.banner) {
        let bannerText = '';
        let bannerCls = 'split-center-banner';
        if (p.finished) {
          bannerText = `FINISHED · ${this.formatPlaceLabel(p.place)}!`;
          bannerCls += ' finished';
        } else if (p.wipedOut) {
          bannerText = 'WIPED OUT!';
          bannerCls += ' spinout';
        } else if (p.isRespawning) {
          bannerText = 'RECOVERING ON LEDGE...';
        } else if (p.isSpunOut) {
          bannerText = p.spinoutReason === 'barrel' ? 'BLASTED · SPINNING OUT!' : 'SHOT · SPINNING OUT!';
          bannerCls += ' spinout';
        }
        if (bannerText) {
          pane.banner.textContent = bannerText;
          pane.banner.className = bannerCls;
        } else {
          pane.banner.classList.add('hidden');
        }
      }
      if (pane.damage) {
        pane.damage.style.opacity = p.damageFlash > 0.01 ? Math.min(0.85, p.damageFlash * 0.78).toFixed(2) : '0';
      }
      if (pane.reticle) {
        pane.reticle.style.transform = `translate3d(${p.reticleX}px, ${p.reticleY}px, 0)`;
        pane.reticle.classList.toggle('locked', p.aimLocked);
        pane.reticle.classList.toggle('auto-aimed', Boolean(p.sightHidden));
        pane.reticle.classList.toggle('reloading', p.isReloading);
        if (p.isReloading && pane.reloadArc) {
          pane.reloadArc.style.strokeDashoffset = (132 * (1 - Math.max(0, Math.min(1, p.reloadProgress)))).toFixed(1);
        }
        const preloading = p.grounded && p.preload > 0.04;
        pane.reticle.classList.toggle('preloading', preloading);
        if (preloading && pane.preloadArc) {
          pane.preloadArc.style.strokeDashoffset = (163.4 * (1 - Math.max(0, Math.min(1, p.preload)))).toFixed(1);
        }
      }
      if (pane.hitMarker) {
        pane.hitMarker.classList.toggle('active', p.hitMarkerActive);
        pane.hitMarker.classList.toggle('critical', p.hitMarkerCritical);
      }
    }

    // Update 3-Player Mode live standings board in bottom-right quadrant (dirty-checked to avoid per-frame DOM thrash)
    if (count === 3 && this.splitQuadStandings) {
      const ranked = snap.players
        .map((p, idx) => ({ p, idx }))
        .sort((a, b) => a.p.place - b.p.place || a.idx - b.idx);
      const quadKey = ranked
        .map(({ p, idx }) => `${idx}:${p.place}:${Math.round(p.progress * 200)}:${Math.round(p.score)}`)
        .join('|');
      if (quadKey !== this.prevSplitQuadKey) {
        this.prevSplitQuadKey = quadKey;
        this.splitQuadStandings.innerHTML = ranked
          .map(({ p, idx }) => {
            const meta = PLAYER_META[idx];
            const pct = Math.max(0, Math.min(100, p.progress * 100));
            return `
              <div class="split-quad-row">
                <span class="split-quad-row-place">${this.formatPlaceLabel(p.place)}</span>
                <span class="split-player-tag ${meta.tagClass}">${meta.shortLabel} · ${meta.plateNumber}</span>
                <div class="split-quad-row-bar"><div class="split-fill-${meta.tagClass}" style="width:${pct.toFixed(1)}%"></div></div>
                <div class="split-quad-row-stats">
                  <span>${Math.round(pct)}%</span>
                  <span>${Math.round(p.score).toLocaleString()}</span>
                </div>
              </div>
            `;
          })
          .join('');
      }
      if (this.splitQuadRules) {
        const rulesStr = `${snap.collideOn ? 'COLLIDE ON' : 'COLLIDE OFF'} · ${snap.shootOn ? 'PVP SHOT ON' : 'PVP SHOT OFF'} · BARREL BLASTS`;
        if (rulesStr !== this.prevSplitQuadRules) {
          this.prevSplitQuadRules = rulesStr;
          this.splitQuadRules.textContent = rulesStr;
        }
      }
    }
  }

  showSplitSummary(summary: SplitFinishSummary): void {
    this.setPhase('finished');
    this.finishEyebrow.textContent = summary.eyebrow;
    this.finishTitle.textContent = `${summary.playerCount}P SPLIT-SCREEN RESULTS`;
    this.otherWayBtn.classList.add('hidden');
    this.newCanyonBtn.textContent = 'NEXT ROUND · NEW CANYON';
    this.finishLapsRow?.classList.add('hidden');
    this.finishBreakdown?.classList.add('hidden');

    if (this.finishPvpSection) {
      this.finishPvpSection.classList.remove('hidden');
    }
    if (this.finishPvpWinner) {
      this.finishPvpWinner.textContent = `${summary.headline} · ${summary.seriesLine}`;
      const winCls =
        summary.winnerIndex >= 0 && summary.winnerIndex < MAX_PLAYERS
          ? ` ${PLAYER_META[summary.winnerIndex].tagClass}`
          : '';
      this.finishPvpWinner.className = `finish-pvp-winner${winCls}`;
    }

    if (this.finishPvpGrid) {
      const sorted = [...summary.players].sort((a, b) => a.place - b.place || a.playerIndex - b.playerIndex);
      this.finishPvpGrid.innerHTML = sorted
        .map((st) => {
          const meta = PLAYER_META[st.playerIndex];
          const isWin = summary.winnerIndex === st.playerIndex;
          const timeStr = st.timeSeconds !== null ? formatTime(st.timeSeconds) : 'DNF';
          const bestLapStr = st.bestLapSeconds !== null ? formatTime(st.bestLapSeconds) : '--';
          const timeCells = summary.hotLap
            ? `<div><span>BEST LAP</span><strong>${bestLapStr}</strong></div>
                <div><span>LAPS</span><strong>${st.lapsCompleted}</strong></div>`
            : summary.circuit
              ? `<div><span>TIME</span><strong>${timeStr}</strong></div>
                <div><span>BEST LAP</span><strong>${bestLapStr}</strong></div>`
              : `<div><span>TIME</span><strong>${timeStr}</strong></div>`;
          return `
            <div class="finish-pvp-card ${meta.tagClass}${isWin ? ' winner' : ''}">
              <div class="finish-pvp-card-head">
                <span class="split-player-tag ${meta.tagClass}">PLAYER ${st.playerIndex + 1} · ${meta.plateNumber}</span>
                <span class="finish-pvp-status">${st.statusLabel}</span>
              </div>
              <div class="finish-pvp-stats">
                <div><span>SCORE</span><strong>${Math.round(st.score).toLocaleString()}</strong></div>
                <div><span>WINS</span><strong>${st.seriesWins}</strong></div>
                ${timeCells}
                <div><span>PEAK COMBO</span><strong>x${st.bestMultiplier}</strong></div>
                <div><span>TRICKS</span><strong>${st.tricksLanded}</strong></div>
                <div><span>PVP SPINOUTS</span><strong>${st.pvpSpinouts}</strong></div>
                <div><span>ACCURACY</span><strong>${st.accuracyPct}%</strong></div>
              </div>
            </div>
          `;
        })
        .join('');
    }
  }

  pulseReticleRecoil(): void {
    this.reticle.classList.add('recoil');
    window.clearTimeout(this.recoilTimeout);
    this.recoilTimeout = window.setTimeout(() => {
      this.reticle.classList.remove('recoil');
    }, 65);
  }

  syncTouchSetupState(isTouch: boolean): void {
    if (this.setupAdvancedDetails) {
      this.setupAdvancedDetails.open = !isTouch;
    }
  }

  pushCallout(item: CalloutItem): void {
    const li = document.createElement('li');
    li.className = `callout-item kind-${item.kind}`;
    li.textContent = item.points > 0 ? `${item.label} +${item.points}` : item.label;
    this.calloutFeed.prepend(li);
    const maxItems = document.body.classList.contains('touch-active') ? 2 : 4;
    while (this.calloutFeed.children.length > maxItems) {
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

  /** Swatch row on the title card; a locked swatch only tells the rider what unlocks it. */
  setLiveryChoices(choices: LiveryChoice[], selected: string, onPick: (id: string) => void): void {
    const row = this.titleLiverySwatches;
    if (!row) return;
    const buttons = choices.map((c) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'livery-swatch';
      b.style.setProperty('--livery-color', c.color);
      b.classList.toggle('active', c.id === selected);
      b.classList.toggle('locked', c.locked);
      b.setAttribute('aria-label', c.locked ? `${c.label} livery, locked: ${c.requirement}` : `${c.label} livery`);
      b.setAttribute('aria-pressed', String(c.id === selected));
      b.title = c.locked ? `${c.label}: ${c.requirement}` : c.label;
      b.addEventListener('click', () => {
        if (c.locked) {
          if (this.titleLiveryHint) this.titleLiveryHint.textContent = `${c.label.toUpperCase()} · ${c.requirement.toUpperCase()}`;
          return;
        }
        onPick(c.id);
      });
      return b;
    });
    row.replaceChildren(...buttons);
    if (this.titleLiveryHint) {
      this.titleLiveryHint.textContent = (choices.find((c) => c.id === selected)?.label ?? '').toUpperCase();
    }
  }

  setRecordLine(text: string): void {
    this.titleRecord.textContent = text;
  }

  setDailyButton(
    streak: number,
    doneToday: boolean,
    twist = '',
    route: Route = 'descent',
    freezes = 0,
    freezePending = false
  ): void {
    const base = doneToday ? `DAILY ✓ ${streak}` : streak > 0 ? `DAILY · ${streak}` : 'DAILY';
    this.dailyBtn.textContent = freezes > 0 ? `${base} ❄${freezes}` : base;
    const runName = { descent: 'rim to river', climb: 'climb to rim', circuit: 'circuit', glider: 'glider flight' }[route];
    const notes = [`Today: ${runName}`];
    if (twist && route !== 'glider') notes.push(`twist: ${twist}`);
    if (freezes > 0) notes.push(`${freezes} streak freeze${freezes === 1 ? '' : 's'}`);
    if (freezePending && !doneToday) notes.push('a freeze covers yesterday');
    const head = doneToday
      ? `Done for today. Streak: ${streak} day${streak === 1 ? '' : 's'}`
      : 'A new canyon every day, the same for everyone';
    this.dailyBtn.title = `${head}. ${notes.join(' · ')}.`;
    this.dailyBtn.classList.toggle('has-freeze', freezes > 0);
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

  private countdownEl = document.getElementById('start-countdown');
  private countdownText = '';

  /** READY-set-go text over the view; `null` hides it. Re-triggers the pop animation when the text changes. */
  setCountdown(text: string | null): void {
    const el = this.countdownEl;
    if (!el) return;
    const next = text ?? '';
    if (next === this.countdownText) return;
    this.countdownText = next;
    if (!text) {
      el.classList.add('hidden');
      return;
    }
    el.textContent = text;
    el.classList.toggle('go', text === 'GO!');
    el.classList.remove('hidden');
    el.style.animation = 'none';
    void el.offsetWidth;
    el.style.animation = '';
  }

  hideSection(): void {
    this.sectionBanner.classList.add('hidden');
  }

  clearCallouts(): void {
    this.calloutFeed.innerHTML = '';
  }

  update(snap: HudSnapshot): void {
    // Glider pilots need room to the river, not absolute elevation
    const elevStr = `${Math.round(snap.isGlider && snap.agl !== undefined ? snap.agl : snap.elevation)}m`;
    const elevLabel = snap.isGlider && snap.agl !== undefined ? 'AGL' : 'ALT';
    if (elevLabel !== this.prevElevLabel) {
      this.prevElevLabel = elevLabel;
      this.hudElevLabel.textContent = elevLabel;
    }
    if (elevStr !== this.prevElev) {
      this.prevElev = elevStr;
      this.hudElev.textContent = elevStr;
    }

    const timerStr = formatTime(snap.isCircuit && snap.infiniteLaps ? (snap.lapTime ?? 0) : snap.runTime);
    if (timerStr !== this.prevTimer) {
      this.prevTimer = timerStr;
      this.hudTimer.textContent = timerStr;
      if (this.mHudTimer) this.mHudTimer.textContent = timerStr;
    }

    const pct = Math.max(0, Math.min(100, snap.progress * 100));
    const pctBar = `${pct.toFixed(1)}%`;
    if (pctBar !== this.prevPctBar) {
      this.prevPctBar = pctBar;
      this.descentFill.style.width = pctBar;
      this.descentMarker.style.left = pctBar;
      if (this.mDescentFill) this.mDescentFill.style.width = pctBar;
    }

    const mobileProgress = snap.isGlider
      ? `${snap.ringsPassed ?? 0}/${snap.totalRings ?? 0} RINGS`
      : snap.isCircuit
        ? snap.infiniteLaps
          ? `L${snap.lap ?? 1} · ${Math.round(pct)}%`
          : `L${snap.lap ?? 1}/${snap.totalLaps ?? 3} · ${Math.round(pct)}%`
        : `${Math.round(pct)}%`;
    if (mobileProgress !== this.prevMobileProgress) {
      this.prevMobileProgress = mobileProgress;
      if (this.mHudProgress) this.mHudProgress.textContent = mobileProgress;
    }

    const seedBadge = `${snap.seed} · ${snap.biomeLabel}`;
    if (seedBadge !== this.prevSeedBadge) {
      this.prevSeedBadge = seedBadge;
      this.hudSeedBadge.textContent = seedBadge;
    }
    // The seed line is orientation for the first moments; the pause menu and title keep it.
    const showSeed = snap.runTime < SEED_BADGE_SECONDS;
    if (showSeed !== this.prevShowSeed) {
      this.prevShowSeed = showSeed;
      this.hudSeedBadge.classList.toggle('hidden', !showSeed);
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
      const scoreFormatted = scoreRound.toLocaleString();
      this.hudScore.textContent = scoreFormatted;
      if (this.mHudScore) this.mHudScore.textContent = scoreFormatted;
    }

    if (snap.multiplier !== this.prevMultiplier) {
      this.prevMultiplier = snap.multiplier;
      const multStr = `x${snap.multiplier}`;
      this.hudMultiplier.textContent = multStr;
      if (this.mHudMult) {
        this.mHudMult.textContent = multStr;
        this.mHudMult.classList.toggle('hot', snap.multiplier > 1);
      }
    }

    const comboWidth = `${Math.max(0, Math.min(100, snap.comboRatio * 100)).toFixed(1)}%`;
    if (comboWidth !== this.prevComboWidth) {
      this.prevComboWidth = comboWidth;
      this.comboBarFill.style.width = comboWidth;
      if (this.mComboFill) this.mComboFill.style.width = comboWidth;
    }

    const hpRound = Math.round(snap.hp);
    if (hpRound !== this.prevHpRound) {
      this.prevHpRound = hpRound;
      this.hudHpNum.textContent = `${hpRound}`;
      const hpPct = `${Math.max(0, Math.min(100, hpRound))}%`;
      this.gritFill.style.width = hpPct;
      if (this.mGritFill) this.mGritFill.style.width = hpPct;
    }
    const hpLow = snap.hp <= 30;
    if (hpLow !== this.prevHpLow) {
      this.prevHpLow = hpLow;
      this.gritFill.classList.toggle('low', hpLow);
      if (this.mGritFill) this.mGritFill.classList.toggle('low', hpLow);
    }

    const speedRound = Math.round(snap.speedKmh);
    if (speedRound !== this.prevSpeedRound) {
      this.prevSpeedRound = speedRound;
      const speedStr = `${speedRound}`;
      this.hudSpeed.textContent = speedStr;
      if (this.mHudSpeed) this.mHudSpeed.textContent = speedStr;
    }
    const overdrive = Boolean(snap.overdrive);
    if (overdrive !== this.prevOverdrive) {
      this.prevOverdrive = overdrive;
      this.hudSpeed.classList.toggle('overdrive', overdrive);
      if (this.mHudSpeed) this.mHudSpeed.classList.toggle('overdrive', overdrive);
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
                : (snap.pitch ?? 0) < -0.45 && (snap.climbRate ?? 0) < -7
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
      this.hudCamLabel.textContent = `VIEW: ${camLabel}`;
    }

    const muteLabel = snap.muted ? 'MUTED' : 'AUDIO ON';
    if (muteLabel !== this.prevMuteLabel) {
      this.setMutedUI(snap.muted);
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
      if (snap.mutatorBadge) badges.push({ text: snap.mutatorBadge, cls: 'mode-badge mutation' });
      if (!snap.isGlider && snap.forgivingGaps) {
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

    const arrow = snap.isGlider && !snap.isRespawning ? snap.ringArrow : null;
    const arrowKey = arrow?.show
      ? `${Math.round(arrow.fx * 100 / 1.5)}|${Math.round(arrow.fy * 100 / 1.5)}|${Math.round(arrow.angle / 6)}|${Math.round(arrow.dist / 10)}`
      : '';
    if (arrowKey !== this.prevRingArrow) {
      this.prevRingArrow = arrowKey;
      this.ringArrowEl.classList.toggle('hidden', !arrow?.show);
      if (arrow?.show) {
        this.ringArrowEl.style.transform = `translate(${(arrow.fx * window.innerWidth).toFixed(0)}px, ${(arrow.fy * window.innerHeight).toFixed(0)}px)`;
        this.ringArrowChev.style.transform = `rotate(${Math.round(arrow.angle / 6) * 6}deg)`;
        this.ringArrowDist.textContent = `${Math.round(arrow.dist / 10) * 10}M`;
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

    const sightHidden = Boolean(snap.sightHidden);
    if (sightHidden !== this.prevSightHidden) {
      this.prevSightHidden = sightHidden;
      this.reticle.classList.toggle('auto-aimed', sightHidden);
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
      : summary.endReason
        ? summary.endReason.eyebrow
        : summary.isGlider
          ? 'GLIDER DOWN IN THE CANYON'
          : 'OUT OF GRIT ON THE LEDGE';
    this.finishTitle.textContent = !summary.won
      ? summary.endReason
        ? summary.endReason.title
        : summary.isGlider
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
    this.newCanyonBtn.textContent = 'NEW RANDOM CANYON';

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
    this.renderBreakdown(summary, effectiveTime);
    this.statCombo.textContent = `x${summary.bestMultiplier}`;
    const tricksLbl = this.statTricks.previousElementSibling;
    if (tricksLbl) tricksLbl.textContent = summary.isGlider ? 'ROLLS / SKIMS / BRIDGES' : 'TRICKS LANDED';
    const killsLbl = this.statKills.previousElementSibling;
    if (killsLbl) killsLbl.textContent = summary.isGlider ? 'TARGETS & RINGS' : 'OUTLAWS & TARGETS';
    this.statTricks.textContent = `${summary.tricksLanded}`;
    this.statKills.textContent = `${summary.eliminations}`;
    this.statAcc.textContent = `${summary.accuracyPct}%`;
  }

  /** Par / best / time-bonus lines under the stats; built once per summary. */
  private renderBreakdown(summary: FinishSummary, effectiveTime: number): void {
    const el = this.finishBreakdown;
    if (!el) return;
    const lines: HTMLElement[] = [];
    const line = (text: string, cls?: string): HTMLElement => {
      const d = document.createElement('div');
      d.textContent = text;
      if (cls) d.className = cls;
      return d;
    };
    if (summary.won) {
      const parts = [`PAR ${formatTime(summary.parTime)}`];
      const prev = summary.prevBestTime;
      if (prev != null) {
        const delta = effectiveTime - prev;
        // Two decimals for photo finishes, so a new best never reads "-0.0 S"
        const places = Math.abs(delta) < 0.1 ? 2 : 1;
        parts.push(`BEST ${formatTime(prev)}`);
        parts.push(
          // prev is the best lap only in Hot Lap; a race's lap record says nothing about its total time
          (summary.infiniteLaps ? summary.newBestLap : summary.newBestTime)
            ? `NEW BEST ${delta.toFixed(places)} S`
            : `${delta >= 0 ? '+' : '-'}${Math.abs(delta).toFixed(places)} S`
        );
      }
      const faster = prev != null && effectiveTime < prev;
      lines.push(line(parts.join(' · '), prev == null ? undefined : faster ? 'faster' : 'slower'));
      if (summary.timeBonus != null && summary.trickScore != null) {
        lines.push(
          line(
            `TRICKS ${Math.round(summary.trickScore).toLocaleString()} + TIME BONUS ${Math.round(summary.timeBonus).toLocaleString()}`
          )
        );
      }
    } else {
      lines.push(line(`PAR ${formatTime(summary.parTime)}`));
    }
    if (summary.prevBestScore) {
      const diff = Math.round(summary.score) - summary.prevBestScore;
      lines.push(
        line(
          `BEST SCORE ${summary.prevBestScore.toLocaleString()} · ${diff >= 0 ? '+' : '-'}${Math.abs(diff).toLocaleString()}`,
          diff > 0 ? 'faster' : 'slower'
        )
      );
    }
    if (summary.stats?.length) {
      const grid = document.createElement('div');
      grid.className = 'finish-stat-grid';
      for (const st of summary.stats) {
        const cell = document.createElement('div');
        const label = document.createElement('span');
        label.textContent = st.label;
        const value = document.createElement('strong');
        value.textContent = st.value;
        cell.append(label, value);
        grid.appendChild(cell);
      }
      lines.push(grid);
    }
    if (summary.goals?.length) {
      const list = document.createElement('ul');
      list.className = 'finish-goal-recap';
      for (const g of summary.goals) {
        const li = document.createElement('li');
        li.className = g.state;
        li.textContent = `${g.state === 'done' ? '✓' : '✗'} ${g.text}`;
        list.appendChild(li);
      }
      lines.push(list);
    }
    if (summary.mutators) lines.push(line(`MUTATORS · ${summary.mutators}`, 'faster'));
    if (summary.liveriesUnlocked?.length) {
      lines.push(line(`LIVERY UNLOCKED · ${summary.liveriesUnlocked.join(', ').toUpperCase()}`, 'faster'));
    }
    el.replaceChildren(...lines);
    el.classList.remove('hidden');
  }
}

export function formatTime(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  const tenths = Math.floor((seconds * 10) % 10);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}
