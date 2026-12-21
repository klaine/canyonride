import * as THREE from 'three';
import { generateRandomSeedString } from './core/SeededRandom';
import { InputManager, type PlayerInputView, type ViewportRect } from './core/InputManager';
import { installZoomGuard } from './core/ZoomGuard';
import { compareSplitStanding, FINISH_TIE_S, type SplitStanding } from './core/SplitStandings';
import { AudioEngine } from './core/AudioEngine';
import { createStrataColumn } from './world/StrataProfile';
import { createDefaultStrataTexture, createStrataTexture, STRATA_TEXTURE_WIDTH, STRATA_TEXTURE_WIDTH_MOBILE, type StrataTexture } from './world/StrataTexture';
import {
  CanyonBiomeId,
  CanyonCustomOptions,
  CanyonTheme,
  CIRCUIT_ARCHETYPES,
  CIRCUIT_ARCHETYPE_LABELS,
  CircuitArchetype,
  CircuitMode,
  LINEAR_ARCHETYPES,
  LINEAR_ARCHETYPE_LABELS,
  LinearArchetype,
  Route,
  RUN_MODIFIER_LABELS,
  TimeOfDayId,
  WeatherId,
  createCanyonTheme,
  resolveCircuitArchetype,
  resolveLinearArchetype,
} from './world/CanyonTheme';
import { CanyonPath, createPathSample, type PathSample } from './world/CanyonPath';
import { buildAltPaceNotes, buildPaceNotes, currentPaceNote, PaceNote } from './world/PaceNotes';
import {
  createProceduralRockTextures,
  createProceduralRockTexturesAsync,
  ProceduralRockTextureSet,
} from './shaders/ProceduralRockTextures';
import {
  createCanyonShaderUniforms,
  CanyonShaderUniforms,
  setCanyonBiomeMaterial,
  setCanyonTextureSharpness,
} from './shaders/CanyonRockMaterial';
import { createSkyEnvironment, SkyEnvironmentRig } from './world/SkyEnvironment';
import { createRiverMesh, syncRiverSceneDepth } from './world/RiverMesh';
import { sunScaleAt } from './world/CloudShadows';
import {
  assembleCanyonWorldFromPayload,
  assembleCanyonWorldFromPayloadAsync,
  buildCanyonWorld,
  CanyonWorldGeometry,
} from './world/CanyonGenerator';
import type { CanyonTerrainPayload } from './world/CanyonTerrainKernel';
import type {
  TerrainWorkerRequest,
  TerrainWorkerResponse,
} from './world/CanyonTerrainWorker';
import { buildCanyonProps, buildCanyonPropsAsync, PropInstancerRig } from './world/PropInstancer';
import { yieldToPaint } from './core/LoadingProgress';
import { createCliffProbe } from './world/CliffProbe';
import { buildCanyonAtmosphere, CanyonAtmosphereRig } from './world/CanyonAtmosphere';
import { WorldObstacleIndex } from './world/WorldObstacles';
import { createPostProcessing, detectSoftwareWebGL, PostPipeline } from './shaders/PostProcessing';
import { ROCK_DEBUG_BITS, ROCK_DEBUG_UNIFORM, parseRockDebugMask, setRockDebugMask } from './shaders/RockDebug';
import { SplitLayout, SplitPlayerCount, SplitScreenRenderer, type SplitViewportInput } from './shaders/SplitScreenRenderer';
import { DirtBike, P1_BIKE_LIVERY, PLAYER_BIKE_LIVERIES, UNLOCKABLE_LIVERIES, type BikeLivery } from './entities/DirtBike';
import { CLASSIC_LIVERY, LIVERY_UNLOCKS, activeLiveryId, addRun, loadCareer, saveCareer, unlockedLiveryIds, type Career } from './core/Career';
import { MAX_PLAYERS, type PlayerCount, type PlayerIndex } from './core/ControlBindings';
import { HangGlider } from './entities/HangGlider';
import { TrickSystem } from './entities/TrickSystem';
import { BikeCollisionReport, BikePhysics, type PhysicsEvents } from './entities/BikePhysics';
import { GliderPhysics } from './entities/GliderPhysics';
import { buildGliderCourse, GliderCourseRig, gliderRayBlocked } from './world/GliderCourse';
import { AutoAim } from './entities/AutoAim';
import { BigMoments } from './entities/BigMoments';
import { GhostRecorder, GhostRider } from './entities/GhostRider';
import { chooseGoals, createTally, Goal, goalState, Medal, medalFor, nuggetGoal, tallyCallout } from './core/Goals';
import { GoldNuggetRig } from './world/GoldNuggets';
import {
  LOW_GRAVITY_SCALE, MUTATORS_KEY, TIME_ATTACK_SECONDS, TIME_ATTACK_SECTION_BONUS, mutatorDef, mutatorSuffix,
  dailyMutator, mutatorSummary, parseMutators, scoreMultiplier, type MutatorId,
} from './core/Mutators';
import { dailyRoute, dailySeed, finishDaily, getDaily, getRecord, loadGhost, saveGhost, saveRun, type RunRecord } from './core/RunRecords';
import { FORGIVING_LAYOUT_REVISION, LAYOUT_VERSION } from './world/RunLayout';
import { GpuProfiler, type GpuProfileResult } from './debug/GpuProfiler';
import type { MomentHooks } from './entities/moments/Moment';
import { PistolCombat, type ShootableTarget } from './entities/PistolCombat';
import { EncounterManager, type ExtraRiderInfo, type RidingState } from './entities/EncounterManager';
import { CameraMode, CameraRig } from './camera/CameraRig';
import { FreeFlyCamera } from './camera/FreeFlyCamera';
import { ringArrow, type RingArrow } from './ui/RingBearing';
import { formatTime, HUDController, GamePhase, type SplitPlayerHudSnap } from './ui/HUDController';
import { TOUCH_STEER_STYLES, TouchControls, type TouchSteerStyle } from './ui/TouchControls';
import { DebugModal } from './ui/DebugModal';
import { ControlsModal } from './ui/ControlsModal';
import { bindModalFocus } from './ui/ModalFocus';
import {
  buildDebugSnapshot,
  captureCanvasPng,
  installDebugErrorRecorder,
  type DebugSnapshotContext,
} from './debug/DebugSnapshot';
import { IS_MOBILE_LITE } from './core/DeviceProfile';
import { bindInstallButton, registerServiceWorker } from './core/Pwa';
import { DynamicResolution } from './core/DynamicResolution';
import { FastModeFallback } from './core/FastModeFallback';
import { worldKey } from './core/WorldKey';
import {
  DEFAULT_GRAPHICS_SETTINGS,
  GRAPHICS_PRESETS,
  GRAPHICS_STORAGE_KEY,
  parseAoQuality,
  parseGraphicsSettings,
  parseShadowQuality,
  parseTextureQuality,
  type GraphicsPreset,
  type GraphicsSettings,
} from './core/GraphicsSettings';

/** Start-line 3-2-1 hold; GO shows (and the run begins) as it ends. */
const COUNT_STEP_SECONDS = 0.55;
const START_HOLD_SECONDS = COUNT_STEP_SECONDS * 3;
const ASSIST_KEY = 'canyonride_assist_v1';
const AUTO_AIM_KEY = 'canyonride_autoaim_v1';
const AUTO_GAS_KEY = 'canyonride_autothrottle_v2';
const AUTO_TRICKS_KEY = 'canyonride_autotricks_v1';
const AUDIO_KEY = 'canyonride_audio_v1';
const CAMERA_KEY = 'canyonride_camera_v1';
const ENEMIES_KEY = 'canyonride_enemies_v1';
/** With auto-aim on, the sight only shows while the rider aims by hand, and for this long after (s). */
const SIGHT_LINGER = 0.9;
const TOUCH_STEER_KEY = 'canyonride_touch_steer_v1';
const TOUCH_LINE_HOLD_KEY = 'canyonride_touch_linehold_v1';
const TOUCH_AUTO_FIRE_KEY = 'canyonride_touch_autofire_v1';
const TOUCH_SWAP_KEY = 'canyonride_touch_swap_v1';
const CONTROL_SENSITIVITY_KEY = 'canyonride_control_sensitivity_v1';

/** `history.state` key holding the seed the game itself put in the address bar. */
const OWN_SEED_STATE = 'canyonSeedByGame';

/**
 * True when the `?seed=` in the address bar is the game's own note of what it was showing (a refreshed or
 * restored tab) rather than a link somebody followed. The game writes its seed into the URL so a canyon can
 * be shared by copying the address, and marks the history entry as it does; a link pasted elsewhere arrives
 * without that mark. The dev server treats every seed as a link, because the `?shot=` and `?startS=`
 * capture hooks rely on reloading a canyon.
 */
function revisitingOwnSeed(urlSeed: string): boolean {
  if (import.meta.env.DEV) return false;
  try {
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    if (nav?.type === 'reload') return true;
    const state = window.history.state as Record<string, unknown> | null;
    return typeof state?.[OWN_SEED_STATE] === 'string' && state[OWN_SEED_STATE] === urlSeed.trim().toUpperCase();
  } catch {
    return false;
  }
}
const FORGIVING_GAPS_KEY = 'canyonride_forgiving_gaps_v1';
const CIRCUIT_MODE_KEY = 'canyonride_circuit_mode_v1';
const TWO_PLAYER_KEY = 'canyonride_two_player_v1';
const PLAYER_COUNT_KEY = 'canyonride_player_count_v2';
const PVP_COLLIDE_KEY = 'canyonride_pvp_collide_v1';
const PVP_SHOOT_KEY = 'canyonride_pvp_shoot_v1';
const SPLIT_LAYOUT_KEY = 'canyonride_split_layout_v1';
/** Average speed (m/s) of a clean, quick run; sets the time bonus & ranks. */
const PAR_SPEED = 27;
const CLIMB_PAR_SPEED = 24.5;
const CIRCUIT_PAR_SPEED = 24.5;
const GLIDER_PAR_SPEED = 31.5;

interface WorldBundle {
  path: CanyonPath;
  worldGeo: CanyonWorldGeometry;
  riverMesh: THREE.Mesh;
  props: PropInstancerRig;
  atmosphere: CanyonAtmosphereRig;
  encounters: EncounterManager;
  moments: BigMoments;
  ghost: GhostRider;
  obstacles: WorldObstacleIndex;
  gliderCourse: GliderCourseRig | null;
}

interface ExtraSplitPlayer {
  playerIndex: PlayerIndex;
  bike: DirtBike | null;
  tricks: TrickSystem;
  combat: PistolCombat | null;
  cameraRig: CameraRig;
  autoAim: AutoAim;
  physics: BikePhysics | null;
  input: PlayerInputView | null;
  damageFlash: number;
  spinoutFlash: number;
  prevAutoAimLocked: boolean;
  vel: THREE.Vector3;
  muzzlePos: THREE.Vector3;
  sidePlane: { point: THREE.Vector3; normal: THREE.Vector3 };
}

interface ActiveSplitSlot {
  idx: PlayerIndex;
  bike: DirtBike;
  physics: BikePhysics;
  tricks: TrickSystem;
  combat: PistolCombat;
  cameraRig: CameraRig;
  autoAim: AutoAim;
  input: PlayerInputView;
  vel: THREE.Vector3;
  muzzlePos: THREE.Vector3;
  sidePlane: { point: THREE.Vector3; normal: THREE.Vector3 };
  shootTarget: ShootableTarget;
  getDamageFlash: () => number;
  setDamageFlash: (v: number) => void;
  getSpinoutFlash: () => number;
  setSpinoutFlash: (v: number) => void;
  getPrevAutoAimLocked: () => boolean;
  setPrevAutoAimLocked: (v: boolean) => void;
}

class CanyonRideApp {
  private readonly canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly input = new InputManager();
  private readonly audio = new AudioEngine();
  private readonly hud = new HUDController();
  private readonly touchControls: TouchControls;
  private readonly debugModal: DebugModal;
  private readonly controlsModal: ControlsModal;
  private phaseBeforeDebug: GamePhase = 'playing';
  private phaseBeforeFreeCam: GamePhase = 'playing';
  private readonly freeCam = new FreeFlyCamera();
  private pendingUrlFreeCam: {
    pos?: { x: number; y: number; z: number };
    target?: { x: number; y: number; z: number };
    yawDeg?: number;
    pitchDeg?: number;
  } | null = null;
  private readonly tmpFreeCamFwd = new THREE.Vector3();

  private readonly isSoftware: boolean;
  /** DEV `?gpu=force`: a software-WebGL browser runs the real desktop path (for headless captures) */
  private readonly devForceGpu =
    import.meta.env.DEV && new URLSearchParams(window.location.search).get('gpu')?.toLowerCase() === 'force';
  private readonly isMobileLite = IS_MOBILE_LITE;
  /** Bound before the first world and between worlds; never disposed. */
  private defaultStrata!: StrataTexture;
  /** The loaded seed's strata colour texture (built once its path exists), disposed with the world. */
  private strata: StrataTexture | null = null;
  private rockTextures!: ProceduralRockTextureSet;
  private shaderUniforms!: CanyonShaderUniforms;
  private skyRig!: SkyEnvironmentRig;
  private readonly cameraRig: CameraRig;
  private post!: PostPipeline;

  private bike!: DirtBike;
  private glider!: HangGlider;
  private readonly tricks = new TrickSystem();
  private combat!: PistolCombat;
  private engineReady = false;
  private loopStarted = false;
  private loadGeneration = 0;
  private isLoadingWorld = false;
  private loadingIsBoot = true;
  private loadingPct = 0;
  private loadingStage = 'INITIALIZING ENGINE';
  private loadingDetail = '';
  private loadingEyebrow = '';
  private loadingHeading = 'GENERATING CANYON';
  private launchQueued = false;

  private world!: WorldBundle;
  /** Gold nuggets for the loaded bike canyon (null on glider runs); built from the finished path, never part of its layout. */
  private nuggets: GoldNuggetRig | null = null;
  private physics!: BikePhysics;
  private gliderPhysics: GliderPhysics | null = null;
  private currentTheme!: CanyonTheme;

  private get isGliderMode(): boolean {
    return this.route === 'glider';
  }

  private phase: GamePhase = 'title';
  private seed = 'KAIBAB-402';
  private customOptions: CanyonCustomOptions = {
    biome: 'auto',
    timeOfDay: 'auto',
    weather: 'auto',
  };
  private enemiesEnabled = true;
  /** Run mutators the player switched on (solo bike only; see activeMutators). */
  private mutators: MutatorId[] = [];
  /** What this run was set up with (see syncMutators); the per-frame code reads this, not activeMutators. */
  private runMutators: MutatorId[] = [];
  /**
   * Pacifist is in force for this world / run. Cached (see refreshPacifist) because enemiesOn() runs every
   * frame and the daily check reads the wall clock, which must not flip a run at UTC midnight.
   */
  private pacifistRun = false;
  private mutGlass = false;
  private mutTimeAttack = false;
  private timeAttackLeft = 0;
  private mutatorBadgeText = '';
  private mutatorBadgeSecond = -1;
  private motionBlurPct = 100;
  private depthBlurPct = 100;
  private graphicsSettings: GraphicsSettings = { ...DEFAULT_GRAPHICS_SETTINGS };
  private runTime = 0;
  /** Auto Steering (off by default): holds corners and steers around hazards. */
  private assist = false;
  /** Auto Steering (or Side-Scroller guided cornering) was active in this run. */
  private runAssisted = false;
  /** Auto Throttle (off by default): holds gas automatically on desktop & touch (hold Brake to slow/stop). */
  private autoThrottlePref = false;
  /** Auto Tricks (on by default): fits a landable trick automatically to each jump so W/S/A/D stay focused on riding. */
  private autoTricks = true;
  /** A spare history entry is in place to swallow an accidental "back" swipe while riding. */
  private backGuardArmed = false;
  private wentFullscreen = false;
  /** Android phones go full screen when a ride starts (`?fullscreen=off` to keep the browser bars). */
  private autoFullscreen = true;
  /** Touch screens: how the steering thumb steers, and what the other thumb is spared. */
  private touchSteerStyle: TouchSteerStyle = 'drag';
  private touchLineHold = false;
  private touchAutoFire = true;
  private touchSwapSides = false;
  /** User-configurable steering & flight sensitivity percentage (25..200, default 100). */
  private controlSensitivityPct = 100;
  private prevAutoAimLocked = false;
  private prevGoalDone: boolean[] = [];
  private goalsDueIn = 0;
  private paceNotes: PaceNote[] = [];
  private altPaceNotes: PaceNote[] = [];
  private route: Route = 'descent';
  private linearArchetype: LinearArchetype | 'auto' = 'auto';
  private circuitArchetype: CircuitArchetype | 'auto' = 'auto';
  private circuitMode: CircuitMode = 'race';
  /** Default false (STRICT): multi-level chasm & step-up jumps have no bailout bridges unless toggled ON. */
  private forgivingGaps = false;
  private bestLapGhostSamples: Int16Array | null = null;
  private bestLapGhostEncoded: string | null = null;
  private lapBestTime = Infinity;
  /** The canyon's stored record as it stood when this run was set up (per-lap saves change the live one). */
  private recordAtStart: RunRecord | null = null;
  private career: Career = loadCareer();
  private bikeLivery: BikeLivery = P1_BIKE_LIVERY;
  /** Bikes replaced by a livery change; outlaws cloned from them may live until the world is rebuilt. */
  private retiredBikes: DirtBike[] = [];
  /** Lap time of the ghost now playing; a session lap only replaces it by being faster. */
  private ghostLapTime = Infinity;
  private lapMutationBadge: string | null = null;
  private goals: Goal[] = [];
  private tally = createTally();
  private readonly recorder = new GhostRecorder();
  private readonly autoAim = new AutoAim();
  private damageFlash = 0;
  /** `elapsed` when the results card appeared, so a jump mashed across the line cannot skip it. */
  private resultsSince = 0;
  /** Seconds of start-line countdown left (physics and the run clock wait), and how long GO stays up after. */
  private soundHintShown = false;
  private startHold = 0;
  private startGoTimer = 0;
  private lastCountLabel = '';
  private elapsed = 0;
  private lastFrameMs = performance.now();
  private physicsAccum = 0;
  private fpsAvg = 60;
  private readonly fastModeFallback = new FastModeFallback();
  private frameErrorStreak = 0;
  private frameErrorHalted = false;
  /** Retries made since the error breaker tripped; each waits twice as long (1 s, 2 s, 4 s, then 5 s) */
  private frameErrorRetries = 0;
  private frameRetryTimer = 0;
  private adaptiveFastMode = false;
  /** Desktop only, and off for deterministic ?shot= captures. */
  private dynamicResolution: DynamicResolution | null = null;
  private devShotFreezeAt = -1;
  /** DEV `fastForward` is stepping the run itself: the frame loop stands by meanwhile */
  private devFastForwarding = false;
  private stormNextAt = -1;
  private stormThunderAt = -1;
  private stormThunderPower = 0;
  private stormIndex = 0;
  private stormSeedHash = 0;
  private readonly reducedMotion =
    typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  private worldReady = false;
  private loadedWorldKey = '';
  private terrainWorker: Worker | null = null;
  private terrainReqCounter = 0;
  /** World key of the last sculpt posted to the worker */
  private terrainReqKey = '';
  /** A sculpt that finished before the engine was up, kept for bootEngineAsync to assemble */
  private bootTerrainPayload: CanyonTerrainPayload | null = null;
  /** engineReady is set but bootEngineAsync has not yet looked for the boot sculpt: it still owns the result. */
  private bootHandoffPending = false;
  private activeTerrainReqId = 0;
  private pendingTerrainDoneCb: (() => void) | null = null;
  private readonly tmpTitleAim = new THREE.Vector3();
  private readonly tmpPlayerVel = new THREE.Vector3();
  private readonly tmpMuzzlePos = new THREE.Vector3();
  private readonly tmpSidePlane = { point: new THREE.Vector3(), normal: new THREE.Vector3() };

  // Local 2–4 Player Split-Screen state & resources (extra bikes/combats/splitRenderer built lazily on demand)
  private playerCount: PlayerCount = 1;
  private get isSplitScreen(): boolean {
    return this.playerCount > 1;
  }
  private pvpCollide = true;
  private pvpShoot = true;
  private splitLayout: SplitLayout = 'side';
  private readonly extraPlayers: ExtraSplitPlayer[] = ([1, 2, 3] as const).map((pi) => ({
    playerIndex: pi,
    bike: null,
    tricks: new TrickSystem(),
    combat: null,
    cameraRig: (() => {
      const rig = new CameraRig(1);
      rig.portraitFov = false;
      return rig;
    })(),
    autoAim: new AutoAim(),
    physics: null,
    input: null,
    damageFlash: 0,
    spinoutFlash: 0,
    prevAutoAimLocked: false,
    vel: new THREE.Vector3(),
    muzzlePos: new THREE.Vector3(),
    sidePlane: { point: new THREE.Vector3(), normal: new THREE.Vector3() },
  }));
  private splitRenderer: SplitScreenRenderer | null = null;
  private splitSlotCache: ActiveSplitSlot[] = [];
  // Per-frame split-screen scratch, refilled in place (rebuilt with the slot cache where it holds per-slot objects)
  private splitViewportInputs: SplitViewportInput[] = [];
  private splitExtraRiders: ExtraRiderInfo[] = [];
  private readonly splitP1Riding: RidingState = { braking: false, throttle: false, sliding: 0, surface: 'dirt' };
  private splitHudPlayers: SplitPlayerHudSnap[] = [];
  private readonly splitStepEvents: PhysicsEvents[] = [];
  private readonly splitRankOrder: number[] = [];
  private readonly splitPlaces: number[] = [];
  private readonly splitSamples: PathSample[] = [0, 1, 2, 3].map(() => createPathSample());
  private readonly splitOnWood: boolean[] = [false, false, false, false];
  private readonly splitTargets: ShootableTarget[] = [];
  private splitCssVps: ViewportRect[] = [];
  private splitVpW = 0;
  private splitVpH = 0;
  private splitVpCount = 0;
  private splitVpLayout: SplitLayout = 'side';
  private splitPhysicsPath: CanyonPath | null = null;
  private p1Input: PlayerInputView | null = null;
  private spinoutFlash1 = 0;
  private pvpSpinoutsScored: number[] = [0, 0, 0, 0];
  private splitFinishTimes: Array<number | null> = [null, null, null, null];
  private splitWipedOut: boolean[] = [false, false, false, false];
  private splitHighestLap = 1;
  /** Rounds won per player and rounds played since the player count last changed (in memory only). */
  private splitSeriesWins = [0, 0, 0, 0];
  private splitSeriesRounds = 0;
  private slipstreamCalloutAt: number[] = [-99, -99, -99, -99];
  private pvpFinishCountdown: number | null = null;
  private bikeBumpCooldown = 0;
  private readonly tmpCollisionReport: BikeCollisionReport = {
    collided: false,
    impact: 0,
    midpoint: new THREE.Vector3(),
    normal: new THREE.Vector3(),
  };
  private readonly splitShootTargets: ShootableTarget[] = [0, 1, 2, 3].map((i) => ({
    id: 900001 + i,
    kind: 'rival_rider' as const,
    worldPos: new THREE.Vector3(),
    radius: 0.96,
    active: false,
  }));

  constructor() {
    installDebugErrorRecorder();
    if (import.meta.env.DEV) {
      // Rock shader per-term ablation mask: must be on before the first rock material compiles
      const rockDbg = new URLSearchParams(window.location.search).get('rockDbg');
      if (rockDbg !== null) setRockDebugMask(parseRockDebugMask(rockDbg));
    }
    this.debugModal = new DebugModal({
      onClose: (goToPauseMenu) => {
        if (goToPauseMenu) {
          if (this.phaseBeforeDebug === 'freecam') {
            this.freeCam.exit(this.cameraRig.camera);
          }
          this.setPhase('paused');
        } else if (this.phaseBeforeDebug === 'playing') {
          this.startPlaying();
        } else if (this.phaseBeforeDebug === 'freecam') {
          this.setPhase('freecam');
        } else {
          this.setPhase(this.phaseBeforeDebug);
        }
      },
      onEnterFreeCam: () => {
        this.enterFreeCam(this.phaseBeforeDebug === 'playing' ? 'playing' : 'paused');
      },
    });
    bindModalFocus();
    this.controlsModal = new ControlsModal(this.input, () => {
      this.hud.updateControlsSummary(
        this.input.getControlProfile(),
        this.input.getConnectedGamepads().length,
        this.input.getResolvedPadId(0)
      );
    });
    this.input.onControlsChanged((profile) => {
      this.hud.updateControlsSummary(
        profile,
        this.input.getConnectedGamepads().length,
        this.input.getResolvedPadId(0)
      );
    });
    this.hud.updateControlsSummary(this.input.getControlProfile(), 0);
    // Allow sharing canyon seeds & custom biome/time/weather via URL query parameters
    const params = new URLSearchParams(window.location.search);
    const urlSeed = params.get('seed');
    // Every visit opens on a fresh random canyon. Only a link that names one (`?seed=`, `?daily`) overrides
    // that; the seed this game left in the address bar last time is not such a link.
    if (params.has('daily')) {
      this.setSeed(dailySeed(new Date()));
    } else if (urlSeed && urlSeed.trim().length > 0 && !revisitingOwnSeed(urlSeed)) {
      this.setSeed(urlSeed);
    } else {
      this.setSeed(generateRandomSeedString());
    }

    const validBiomes: readonly string[] = [
      'kaibab',
      'vermilion',
      'black_gorge',
      'bryce',
      'painted',
      'marble',
      'alpine_gorge',
      'himalaya',
    ];
    const validTimes: readonly string[] = ['dawn', 'morning', 'noon', 'golden', 'sunset'];
    const validWeathers: readonly string[] = ['clear', 'partly_cloudy', 'overcast', 'dust_storm', 'monsoon', 'snowfall'];
    const urlBiome = params.get('biome')?.toLowerCase();
    const urlTime = params.get('time')?.toLowerCase();
    const urlWeather = params.get('weather')?.toLowerCase();
    const urlCam = params.get('cam')?.toLowerCase();
    const urlEnemies = params.get('enemies')?.toLowerCase();
    if (urlBiome && validBiomes.includes(urlBiome)) this.customOptions.biome = urlBiome as CanyonBiomeId;
    if (urlTime && validTimes.includes(urlTime)) this.customOptions.timeOfDay = urlTime as TimeOfDayId;
    if (urlWeather && validWeathers.includes(urlWeather)) this.customOptions.weather = urlWeather as WeatherId;
    this.assist = this.loadSwitch(ASSIST_KEY, params.get('autosteering') ?? params.get('assist'), false);
    // Dragging a sight around with a thumb at 100 km/h is no fun, so touch screens start with help
    const urlAutoAim = params.get('autoaim');
    this.autoAim.enabled = this.loadSwitch(AUTO_AIM_KEY, urlAutoAim, this.input.isTouchActive);
    const urlAutoGas = params.get('autothrottle') ?? params.get('autogas');
    // Off by default everywhere: phones get a GAS button under the resting thumb
    this.autoThrottlePref = this.loadSwitch(AUTO_GAS_KEY, urlAutoGas, false);
    this.input.autoThrottle = this.autoThrottlePref;
    this.autoTricks = this.loadSwitch(AUTO_TRICKS_KEY, params.get('autotricks'), true);
    this.tricks.autoTricks = this.autoTricks;
    const urlSteer = params.get('steer')?.toLowerCase();
    let savedSteer: string | null = null;
    try {
      savedSteer = window.localStorage.getItem(TOUCH_STEER_KEY);
    } catch {
      // ignore storage errors
    }
    const steerPick = urlSteer ?? savedSteer ?? 'drag';
    this.touchSteerStyle = (TOUCH_STEER_STYLES as readonly string[]).includes(steerPick)
      ? (steerPick as TouchSteerStyle)
      : 'drag';
    this.touchLineHold = this.loadSwitch(TOUCH_LINE_HOLD_KEY, params.get('linehold'), false);
    this.touchAutoFire = this.loadSwitch(TOUCH_AUTO_FIRE_KEY, params.get('autofire'), true);
    this.touchSwapSides = this.loadSwitch(TOUCH_SWAP_KEY, params.get('lefty'), false);
    this.autoFullscreen = !['off', 'false', '0'].includes(params.get('fullscreen')?.toLowerCase() ?? '');
    this.input.touchLineHold = this.touchLineHold;
    const urlSensRaw = params.get('sensitivity') ?? params.get('controlSensitivity');
    let initSens = 100;
    try {
      const savedSens = window.localStorage.getItem(CONTROL_SENSITIVITY_KEY);
      if (savedSens !== null && !Number.isNaN(parseFloat(savedSens))) {
        initSens = parseFloat(savedSens);
      }
    } catch {
      // ignore storage errors
    }
    if (urlSensRaw !== null && !Number.isNaN(parseFloat(urlSensRaw))) {
      initSens = parseFloat(urlSensRaw);
    }
    this.controlSensitivityPct = THREE.MathUtils.clamp(Math.round(initSens / 5) * 5, 25, 200);
    this.input.controlSensitivity = this.controlSensitivityPct / 100;
    this.enemiesEnabled = this.loadSwitch(ENEMIES_KEY, urlEnemies ?? null, true);
    try {
      this.mutators = parseMutators(params.get('mutator') ?? window.localStorage.getItem(MUTATORS_KEY));
    } catch {
      this.mutators = parseMutators(params.get('mutator'));
    }
    this.hud.setMutatorUI(this.mutators);
    // Sound stays off until a player has switched it on once; after that the choice is remembered.
    this.audio.setMuted(!this.loadSwitch(AUDIO_KEY, params.get('audio'), false));

    document.body.classList.toggle('mobile-lite', this.isMobileLite);
    if (this.isMobileLite) {
      this.motionBlurPct = 0;
      this.depthBlurPct = 0;
    }

    // Load saved visual blur & graphics preferences (overridable via URL params)
    try {
      const saved = window.localStorage.getItem(GRAPHICS_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as Record<string, unknown>;
        if (typeof parsed.motionBlurPct === 'number' && Number.isFinite(parsed.motionBlurPct)) {
          this.motionBlurPct = THREE.MathUtils.clamp(Math.round(parsed.motionBlurPct), 0, 200);
        }
        if (typeof parsed.depthBlurPct === 'number' && Number.isFinite(parsed.depthBlurPct)) {
          this.depthBlurPct = THREE.MathUtils.clamp(Math.round(parsed.depthBlurPct), 0, 200);
        }
        this.graphicsSettings = parseGraphicsSettings(parsed);
      }
    } catch {
      // ignore storage access errors in restricted contexts
    }
    const urlPreset = params.get('preset')?.toLowerCase();
    if (urlPreset === 'ultra' || urlPreset === 'balanced' || urlPreset === 'fast') {
      this.graphicsSettings = {
        ...this.graphicsSettings,
        ...GRAPHICS_PRESETS[urlPreset],
      };
    }
    const urlTextures = params.get('textures')?.toLowerCase();
    if (urlTextures === 'ultra' || urlTextures === 'high' || urlTextures === 'med') {
      this.graphicsSettings.textures = urlTextures;
    }
    const urlDynRes = params.get('dynamicRes')?.toLowerCase();
    if (urlDynRes === 'on' || urlDynRes === 'true' || urlDynRes === '1') {
      this.graphicsSettings.dynamicRes = true;
    } else if (urlDynRes === 'off' || urlDynRes === 'false' || urlDynRes === '0') {
      this.graphicsSettings.dynamicRes = false;
    }
    const urlMotion = params.get('motionBlur');
    const urlDepth = params.get('depthBlur');
    if (urlMotion !== null && !Number.isNaN(parseFloat(urlMotion))) {
      this.motionBlurPct = THREE.MathUtils.clamp(Math.round(parseFloat(urlMotion)), 0, 200);
    }
    if (urlDepth !== null && !Number.isNaN(parseFloat(urlDepth))) {
      this.depthBlurPct = THREE.MathUtils.clamp(Math.round(parseFloat(urlDepth)), 0, 200);
    }

    this.hud.setCustomOptions(this.customOptions);
    this.hud.setEnemiesUI(this.enemiesEnabled);
    const urlRoute = params.get('route')?.toLowerCase();
    if (urlRoute === 'climb') this.route = 'climb';
    else if (urlRoute === 'circuit') this.route = 'circuit';
    else if (urlRoute === 'glider') this.route = 'glider';
    const urlLinear = (params.get('style') ?? params.get('linearArchetype'))?.toLowerCase();
    if (urlLinear === 'auto') {
      this.linearArchetype = 'auto';
    } else if (urlLinear && (LINEAR_ARCHETYPES as readonly string[]).includes(urlLinear)) {
      this.linearArchetype = urlLinear as LinearArchetype;
    }
    const urlCircuit = params.get('circuit')?.toLowerCase();
    if (urlCircuit === 'auto') {
      this.circuitArchetype = 'auto';
    } else if (urlCircuit && (CIRCUIT_ARCHETYPES as readonly string[]).includes(urlCircuit)) {
      this.circuitArchetype = urlCircuit as CircuitArchetype;
    }
    const urlGapsRaw = params.get('forgivingGaps') ?? params.get('gaps');
    const urlGapsNorm =
      urlGapsRaw?.toLowerCase() === 'forgiving'
        ? 'on'
        : urlGapsRaw?.toLowerCase() === 'strict'
          ? 'off'
          : urlGapsRaw;
    this.forgivingGaps = this.loadSwitch(FORGIVING_GAPS_KEY, urlGapsNorm, false);
    const urlCircuitMode = params.get('circuitMode')?.toLowerCase();
    const urlHotLap = params.get('hotlap')?.toLowerCase();
    const hotLapFlag =
      urlCircuitMode === 'hotlap'
        ? 'on'
        : urlCircuitMode === 'race'
          ? 'off'
          : urlHotLap ?? null;
    this.circuitMode = this.loadSwitch(CIRCUIT_MODE_KEY, hotLapFlag, false) ? 'hotlap' : 'race';
    if (urlHotLap && ['on', 'true', '1'].includes(urlHotLap) && !urlRoute) {
      this.route = 'circuit';
    }
    if (params.has('daily') && !urlRoute) {
      this.route = dailyRoute(new Date());
      if (this.route === 'circuit') this.circuitMode = 'race';
    }
    const urlPlayers = params.get('players')?.toLowerCase();
    const urlSplit = params.get('split')?.toLowerCase();
    const parsePlayerCount = (raw: string | null | undefined): PlayerCount | null => {
      if (!raw) return null;
      if (raw === '4' || raw === '4p') return 4;
      if (raw === '3' || raw === '3p') return 3;
      if (raw === '2' || raw === '2p' || raw === 'on' || raw === 'true') return 2;
      if (raw === '1' || raw === '1p' || raw === 'off' || raw === 'false') return 1;
      return null;
    };
    let initialPlayers: PlayerCount = parsePlayerCount(urlPlayers) ?? parsePlayerCount(urlSplit) ?? 1;
    if (!urlPlayers && !urlSplit) {
      try {
        const savedCount = parsePlayerCount(window.localStorage.getItem(PLAYER_COUNT_KEY));
        if (savedCount !== null) {
          initialPlayers = savedCount;
        } else if (this.loadSwitch(TWO_PLAYER_KEY, null, false)) {
          initialPlayers = 2;
        }
      } catch {
        // ignore storage errors
      }
    }
    this.playerCount = initialPlayers;
    this.pvpCollide = this.loadSwitch(PVP_COLLIDE_KEY, params.get('collide'), true);
    this.pvpShoot = this.loadSwitch(PVP_SHOOT_KEY, params.get('pvpShoot') ?? params.get('shoot'), true);
    const urlSplitLayout = params.get('splitLayout')?.toLowerCase();
    if (urlSplitLayout === 'stack' || urlSplitLayout === 'side') {
      this.splitLayout = urlSplitLayout;
    } else {
      try {
        const savedLayout = window.localStorage.getItem(SPLIT_LAYOUT_KEY);
        if (savedLayout === 'stack' || savedLayout === 'side') this.splitLayout = savedLayout;
      } catch {
        // ignore storage errors
      }
    }
    if (this.isSplitScreen && this.route === 'glider') {
      this.route = 'descent';
    }
    // setSeed ran before these options were parsed, so write the address again with them
    // (after split-screen has pushed a glider link back to descent)
    this.syncSeedUrl(this.seed);
    this.input.activePlayerCount = this.playerCount;
    for (const ep of this.extraPlayers) ep.tricks.autoTricks = this.autoTricks;
    if (this.isSplitScreen && !urlAutoAim) {
      this.autoAim.enabled = true;
    }
    for (const ep of this.extraPlayers) ep.autoAim.enabled = this.autoAim.enabled;
    this.hud.setCircuitModeUI(this.circuitMode);
    this.hud.setRouteUI(this.route);
    this.hud.setSplitScreenUI(this.playerCount, this.pvpCollide, this.pvpShoot, this.splitLayout);
    this.hud.setLinearArchetypeUI(this.linearArchetype);
    this.hud.setCircuitArchetypeUI(this.circuitArchetype);
    this.hud.setForgivingGapsUI(this.forgivingGaps);
    this.hud.setAssistUI(this.assist);
    this.hud.setAutoAimUI(this.autoAim.enabled);
    this.hud.setAutoGasUI(this.autoThrottlePref);
    this.hud.setAutoTricksUI(this.autoTricks);
    this.hud.setControlSensitivityUI(this.controlSensitivityPct);
    this.hud.setMutedUI(this.audio.isMuted);
    this.hud.setBlurSettingsUI(this.motionBlurPct, this.depthBlurPct);
    this.hud.setGraphicsSettingsUI(this.graphicsSettings);
    this.hud.setRenderScaleUI(1, this.graphicsSettings.dynamicRes);
    this.touchControls = new TouchControls(this.input, this.canvas);
    this.touchControls.setGliderMode(this.isGliderMode);
    this.touchControls.setAutoTricks(this.autoTricks);
    this.touchControls.setCameraCycleListener(() => {
      if (this.phase === 'playing' && !this.isSplitScreen) this.toggleCameraMode();
    });
    this.touchControls.setTiltUnavailableListener(() => {
      this.setTouchSteerStyle('drag');
      this.hud.showToast('TILT NOT AVAILABLE · DRAG STEERING');
    });
    this.applyTouchOptions();
    this.hud.syncTouchSetupState(this.input.isTouchActive);
    installZoomGuard(() => this.phase === 'playing');
    registerServiceWorker();
    bindInstallButton(document.getElementById('install-app-btn'));
    this.input.setTouchActivatedListener(() => {
      // Lazy touch activation (tablets / 2-in-1s): auto-enable Auto-Aim if not explicitly saved/overridden
      let hasSavedAutoAim = false;
      try {
        hasSavedAutoAim = window.localStorage.getItem(AUTO_AIM_KEY) !== null;
      } catch {
        // ignore storage errors
      }
      if (!urlAutoAim && !hasSavedAutoAim && !this.autoAim.enabled) {
        this.autoAim.enabled = true;
        this.hud.setAutoAimUI(true);
      }
      this.input.autoThrottle = this.autoThrottlePref;
      this.applyTouchOptions();
      this.hud.syncTouchSetupState(true);
      this.hud.setPhase(this.phase);
      this.touchControls.setPhase(this.phase);
    });

    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      // On mobile TBDR GPUs (iPhone/iPad/Android), native tile-memory MSAA is virtually free while avoiding HalfFloat post-FX targets!
      antialias: this.isMobileLite,
      powerPreference: 'high-performance',
    });
    this.isSoftware = detectSoftwareWebGL(this.renderer) && !this.devForceGpu;
    this.renderer.setPixelRatio(this.renderPixelRatio());
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = this.isSoftware ? THREE.BasicShadowMap : THREE.PCFShadowMap;
    // Khronos PBR Neutral keeps sandstone hue/saturation faithful (ACES pushes oranges toward neon, AgX greys them out)
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 0.92;

    this.cameraRig = new CameraRig(window.innerWidth / Math.max(1, window.innerHeight));
    const parsedCam = this.parseCameraModeParam(urlCam) ?? this.loadSavedCameraMode();
    if (parsedCam) {
      this.cameraRig.setMode(parsedCam);
    }
    const urlZoom = params.get('zoom');
    if (urlZoom !== null && !Number.isNaN(parseFloat(urlZoom))) {
      this.cameraRig.setTopDistance(parseFloat(urlZoom), true);
    }
    const urlFreeCam = params.get('freecam')?.toLowerCase();
    if (urlFreeCam === '1' || urlFreeCam === 'true' || urlFreeCam === 'on') {
      const camPosRaw = params.get('camPos');
      let pos: { x: number; y: number; z: number } | undefined;
      if (camPosRaw) {
        const parts = camPosRaw.split(',').map((s) => parseFloat(s.trim()));
        if (parts.length === 3 && parts.every((n) => Number.isFinite(n))) {
          pos = { x: parts[0], y: parts[1], z: parts[2] };
        }
      }
      const camTargetRaw = params.get('camTarget');
      let target: { x: number; y: number; z: number } | undefined;
      if (camTargetRaw) {
        const parts = camTargetRaw.split(',').map((s) => parseFloat(s.trim()));
        if (parts.length === 3 && parts.every((n) => Number.isFinite(n))) {
          target = { x: parts[0], y: parts[1], z: parts[2] };
        }
      }
      const yawRaw = params.get('camYaw');
      const pitchRaw = params.get('camPitch');
      const yawDeg = yawRaw !== null && Number.isFinite(parseFloat(yawRaw)) ? parseFloat(yawRaw) : undefined;
      const pitchDeg = pitchRaw !== null && Number.isFinite(parseFloat(pitchRaw)) ? parseFloat(pitchRaw) : undefined;
      this.pendingUrlFreeCam = { pos, target, yawDeg, pitchDeg };
    }
    this.hud.setCameraModeUI(this.cameraRig.mode);

    this.tricks.setCalloutListener((item) => {
      if (this.isSplitScreen) {
        this.hud.pushSplitCallout(0, item);
      } else {
        this.hud.pushCallout(item);
        tallyCallout(this.tally, item);
      }
    });
    for (const ep of this.extraPlayers) {
      ep.tricks.setCalloutListener((item) => {
        if (this.isSplitScreen) {
          this.hud.pushSplitCallout(ep.playerIndex, item);
        }
      });
    }

    this.currentTheme = createCanyonTheme(this.seed, this.customOptions);
    this.renderer.toneMappingExposure = this.currentTheme.exposure;
    this.updateBiomePreviewTag(this.currentTheme, this.seed, true);

    this.bindUI();
    this.hud.setPhase('title');

    window.addEventListener('resize', () => this.handleResize());
    // Phones drop the WebGL context of a backgrounded tab; nothing draws until it is restored, so stop the clock
    this.canvas.addEventListener('webglcontextlost', () => {
      if (this.phase === 'playing') this.setPhase('paused');
    });
    // three.js rebuilds its own state first (its listener was added when the renderer was made); what the game
    // drew into render targets once (sky cube, PMREM environment, far shadows, post history) is redrawn here
    this.canvas.addEventListener('webglcontextrestored', () => this.handleContextRestored());
    window.addEventListener('pagehide', (ev) => {
      // persisted: frozen for the back/forward cache and may be restored, so keep everything alive
      this.touchControls.resetAllPointers();
      if (this.phase === 'playing') this.setPhase('paused');
      if (ev.persisted) return;
      this.terrainWorker?.terminate();
      this.terrainWorker = null;
      this.dynamicResolution?.dispose();
      this.audio.dispose();
      this.input.dispose();
    });
    window.addEventListener('pageshow', (ev) => {
      if (!ev.persisted) return;
      this.lastFrameMs = performance.now();
      if (!this.terrainWorker) this.initTerrainWorker();
    });
    window.addEventListener('hashchange', () => this.applyFreeCamHash());
    window.addEventListener('popstate', () => {
      if (this.backGuardArmed) {
        // The spare history entry took the hit: a back swipe from the screen edge pauses instead of leaving
        this.backGuardArmed = false;
        if (this.phase === 'playing') this.setPhase('paused');
        // The entry underneath still names the previous canyon: write the one on screen into it
        this.syncSeedUrl(this.seed);
        return;
      }
      const urlSeed = new URLSearchParams(window.location.search).get('seed');
      if (urlSeed && urlSeed.trim().length > 0) {
        const clean = this.normalizeSeed(urlSeed);
        if (clean !== this.seed) {
          this.requestSeedWorldAsync(clean);
          return;
        }
      }
      this.syncSeedUrl(this.seed);
    });
    document.addEventListener('fullscreenchange', () => {
      // Swiped out of full screen mid-ride: stop the clock rather than ride blind behind the browser bars
      if (!document.fullscreenElement && this.wentFullscreen && this.phase === 'playing') {
        this.setPhase('paused');
      }
      this.wentFullscreen = Boolean(document.fullscreenElement);
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.touchControls.resetAllPointers();
        if (this.phase === 'playing') this.setPhase('paused');
      }
    });
    window.addEventListener('blur', () => {
      this.touchControls.resetAllPointers();
      if (this.phase === 'playing' && !this.isSoftware && this.devShotFreezeAt < 0) {
        this.setPhase('paused');
      }
    });
    this.exposeTelemetry();

    const isDevShot = import.meta.env.DEV && params.has('shot');
    if (isDevShot) {
      this.initEngineSync();
      this.initTerrainWorker();
      this.loadSeedWorld(this.seed);
      this.setupDevShotMode();
      this.startLoop();
    } else {
      // Paint the interactive Title Screen + live progress bar immediately before synthesizing
      // heavy 512x512 procedural rock textures, sky cubemaps, and canyon terrain!
      this.beginLoadingSession(true, this.seed, this.currentTheme, false);
      this.reportLoadingProgress(3, 'INITIALIZING ENGINE');
      // The sculpt needs only the seed and options, so it runs while the engine is set up
      this.initTerrainWorker();
      if (this.terrainWorker) this.postTerrainRequest(this.seed);
      requestAnimationFrame(() => {
        void this.bootEngineAsync();
      });
    }
  }

  /** A new run or canyon retries a loop the error breaker is backing off at once instead of after the timer */
  private resumeLoopIfHalted(): void {
    if (!this.frameErrorHalted || this.frameRetryTimer === 0) return;
    window.clearTimeout(this.frameRetryTimer);
    this.frameRetryTimer = 0;
    this.frameErrorStreak = 0;
    this.frameErrorRetries = 0;
    this.lastFrameMs = performance.now();
    requestAnimationFrame((t) => this.loop(t));
  }

  private startLoop(): void {
    if (this.loopStarted) return;
    this.loopStarted = true;
    this.lastFrameMs = performance.now();
    requestAnimationFrame((t) => this.loop(t));
  }

  private getLoadingHeading(): string {
    return this.route === 'glider'
      ? 'PREPARING GLIDER RUN'
      : this.route === 'circuit'
        ? 'BUILDING CIRCUIT'
        : this.route === 'climb'
          ? 'SCULPTING CLIMB'
          : 'GENERATING CANYON';
  }

  private beginLoadingSession(
    isBoot: boolean,
    seedStr: string,
    theme: CanyonTheme,
    launchQueued: boolean
  ): void {
    this.isLoadingWorld = true;
    this.loadingIsBoot = isBoot;
    this.loadingPct = isBoot ? 2 : 0;
    this.loadingStage = isBoot ? 'INITIALIZING ENGINE' : 'TRACING CANYON PATH';
    this.loadingDetail = '';
    this.loadingEyebrow = `${seedStr} · ${theme.displayName.toUpperCase()}`;
    this.loadingHeading = this.getLoadingHeading();
    this.launchQueued = launchQueued;
    this.hud.setLoadingProgress({
      active: true,
      percent: this.loadingPct,
      stage: this.loadingStage,
      detail: this.loadingDetail,
      eyebrow: this.loadingEyebrow,
      heading: this.loadingHeading,
      showModal: this.phase !== 'title',
      launchQueued: this.launchQueued,
    });
  }

  private reportLoadingProgress(percent: number, stage: string, detail?: string): void {
    if (!this.isLoadingWorld) return;
    const clamped = Math.max(this.loadingPct, Math.min(100, percent));
    this.loadingPct = clamped;
    this.loadingStage = stage;
    this.loadingDetail = detail ?? '';
    this.hud.setLoadingProgress({
      active: true,
      percent: this.loadingPct,
      stage: this.loadingStage,
      detail: this.loadingDetail,
      eyebrow: this.loadingEyebrow,
      heading: this.loadingHeading,
      showModal: this.phase !== 'title',
      launchQueued: this.launchQueued,
    });
  }

  private finishLoadingSession(): void {
    this.isLoadingWorld = false;
    this.loadingIsBoot = false;
    this.loadingPct = 100;
    this.loadingStage = 'READY';
    this.loadingDetail = '';
    this.launchQueued = false;
    this.hud.setLoadingProgress({
      active: false,
      percent: 100,
      stage: 'READY',
    });
  }

  private initEngineSync(): void {
    if (this.engineReady) return;
    this.defaultStrata = createDefaultStrataTexture(this.isMobileLite);
    const maxAniso = this.isSoftware ? 1 : Math.min(16, this.renderer.capabilities.getMaxAnisotropy());
    this.rockTextures = createProceduralRockTextures(
      maxAniso,
      this.renderer,
      this.isMobileLite,
      this.currentTheme.biomeId,
      this.graphicsSettings.textures
    );
    if (this.isSoftware) this.rockTextures.setFastFilterMode();
    this.shaderUniforms = createCanyonShaderUniforms(this.defaultStrata.texture, this.defaultStrata.bedData, this.rockTextures);
    setCanyonTextureSharpness(
      this.shaderUniforms,
      this.isSoftware || this.isMobileLite ? 'med' : this.graphicsSettings.textures
    );
    this.skyRig = createSkyEnvironment(
      this.scene,
      this.renderer,
      this.shaderUniforms.uSunDir.value,
      this.isSoftware
    );
    this.post = createPostProcessing(
      this.renderer,
      this.scene,
      this.cameraRig.camera,
      this.isSoftware,
      this.shaderUniforms.uSunDir.value,
      this.isMobileLite,
      this.shaderUniforms
    );
    this.post.setBlurSettings(this.motionBlurPct / 100, this.depthBlurPct / 100);
    this.post.setGraphicsSettings(this.graphicsSettings);
    this.skyRig.setShadowQuality(this.graphicsSettings.shadows, this.shaderUniforms);

    this.bike = new DirtBike(this.chosenBikeLivery());
    this.glider = new HangGlider();
    this.bike.bindMacroLighting(this.shaderUniforms);
    this.glider.bindMacroLighting(this.shaderUniforms);
    this.bike.setFirstPersonView(this.cameraRig.mode === 'first');
    this.glider.setFirstPersonView(this.cameraRig.mode === 'first');
    this.glider.root.visible = false;
    this.glider.trailGroup.visible = false;
    this.scene.add(this.bike.root, this.glider.root, this.glider.trailGroup);
    this.combat = new PistolCombat(this.scene);

    this.skyRig.applyTheme(this.currentTheme, this.renderer, this.scene);
    this.syncSkyClouds();

    const params = new URLSearchParams(window.location.search);
    const isDevShot = import.meta.env.DEV && params.has('shot');
    if (!isDevShot && !this.isSoftware && !this.isMobileLite) {
      this.dynamicResolution = new DynamicResolution(
        this.renderer.getContext() as WebGL2RenderingContext,
        this.graphicsSettings.dynamicRes
      );
    }
    this.engineReady = true;
  }

  private async bootEngineAsync(): Promise<void> {
    if (this.engineReady) return;
    await yieldToPaint();
    if (this.engineReady) return;

    this.defaultStrata = createDefaultStrataTexture(this.isMobileLite);
    const maxAniso = this.isSoftware ? 1 : Math.min(16, this.renderer.capabilities.getMaxAnisotropy());
    this.rockTextures = await createProceduralRockTexturesAsync(
      maxAniso,
      this.renderer,
      this.isMobileLite,
      this.currentTheme.biomeId,
      (frac, stage, detail) => {
        this.reportLoadingProgress(4 + frac * 11, stage, detail);
      },
      this.graphicsSettings.textures
    );
    if (this.isSoftware) this.rockTextures.setFastFilterMode();
    if (this.engineReady) return;

    this.reportLoadingProgress(16, 'INITIALIZING SKY & LIGHTING');
    await yieldToPaint();
    this.shaderUniforms = createCanyonShaderUniforms(this.defaultStrata.texture, this.defaultStrata.bedData, this.rockTextures);
    setCanyonTextureSharpness(
      this.shaderUniforms,
      this.isSoftware || this.isMobileLite ? 'med' : this.graphicsSettings.textures
    );
    this.skyRig = createSkyEnvironment(
      this.scene,
      this.renderer,
      this.shaderUniforms.uSunDir.value,
      this.isSoftware
    );

    this.reportLoadingProgress(18, 'INITIALIZING POST-PROCESSING');
    await yieldToPaint();
    this.post = createPostProcessing(
      this.renderer,
      this.scene,
      this.cameraRig.camera,
      this.isSoftware,
      this.shaderUniforms.uSunDir.value,
      this.isMobileLite,
      this.shaderUniforms
    );
    this.post.setBlurSettings(this.motionBlurPct / 100, this.depthBlurPct / 100);
    this.post.setGraphicsSettings(this.graphicsSettings);
    this.skyRig.setShadowQuality(this.graphicsSettings.shadows, this.shaderUniforms);

    this.reportLoadingProgress(20, 'ASSEMBLING VEHICLES & GEAR');
    await yieldToPaint();
    this.bike = new DirtBike(this.chosenBikeLivery());
    this.glider = new HangGlider();
    this.bike.bindMacroLighting(this.shaderUniforms);
    this.glider.bindMacroLighting(this.shaderUniforms);
    this.bike.setFirstPersonView(this.cameraRig.mode === 'first');
    this.glider.setFirstPersonView(this.cameraRig.mode === 'first');
    this.glider.root.visible = false;
    this.glider.trailGroup.visible = false;
    this.scene.add(this.bike.root, this.glider.root, this.glider.trailGroup);
    this.combat = new PistolCombat(this.scene);

    this.reportLoadingProgress(22, 'BAKING DESERT SKY');
    await yieldToPaint();
    this.currentTheme = createCanyonTheme(this.seed, this.customOptions);
    this.renderer.toneMappingExposure = this.currentTheme.exposure;
    this.skyRig.applyTheme(this.currentTheme, this.renderer, this.scene);
    this.syncSkyClouds();

    if (!this.isSoftware && !this.isMobileLite) {
      this.dynamicResolution = new DynamicResolution(
        this.renderer.getContext() as WebGL2RenderingContext,
        this.graphicsSettings.dynamicRes
      );
    }

    this.bootHandoffPending = true;
    this.engineReady = true;
    this.initTerrainWorker();
    this.startLoop();

    this.reportLoadingProgress(24, 'SCULPTING CANYON TERRAIN');
    await yieldToPaint();
    this.bootHandoffPending = false;
    const payload = this.bootTerrainPayload;
    this.bootTerrainPayload = null;
    if (!this.worldReady) {
      const sculptIsCurrent = this.terrainReqKey === this.computeWorldKey(this.seed);
      if (payload && sculptIsCurrent) {
        const gen = ++this.loadGeneration;
        void this.loadSeedWorldAsync(payload.seed, payload, gen, this.loadingIsBoot);
      } else if (this.activeTerrainReqId === 0 || !sculptIsCurrent) {
        this.requestSeedWorldAsync(this.seed, this.pendingTerrainDoneCb ?? undefined, true);
      }
    }
  }

  /**
   * Dev-only deterministic capture mode for visual regression screenshots:
   *   ?shot=title                 -> title orbit with all UI hidden
   *   ?shot=ride&t=4              -> auto-throttle for t seconds of run time, then freeze
   *   &s=680&branch=alt&d=0       -> optional teleport to specific arc-length / branch before riding
   *   &cam=first                  -> use helmet camera
   */
  private setupDevShotMode(): void {
    const params = new URLSearchParams(window.location.search);
    const shot = params.get('shot');
    if (!shot) return;
    const style = document.createElement('style');
    style.textContent = 'body > *:not(#game-canvas) { display: none !important; }';
    document.head.appendChild(style);
    if (shot === 'ride') {
      this.devShotFreezeAt = Math.max(0.1, parseFloat(params.get('t') ?? '8') || 8);
      const camParam = this.parseCameraModeParam(params.get('cam'));
      if (camParam) {
        this.setCameraMode(camParam);
      }
      const zoomParam = params.get('zoom');
      if (zoomParam !== null && !Number.isNaN(parseFloat(zoomParam))) {
        this.cameraRig.setTopDistance(parseFloat(zoomParam), true);
      }
      this.restartCurrentSeed();
      const sParam = params.get('s');
      if (sParam !== null) {
        const sVal = parseFloat(sParam);
        const brParam = params.get('branch') === 'alt' ? 'alt' : 'main';
        const dVal = parseFloat(params.get('d') ?? '0') || 0;
        if (!Number.isNaN(sVal)) {
          this.physics.teleportTo(sVal, brParam, dVal);
          this.bike.root.position.copy(this.physics.worldPos);
          this.bike.root.quaternion.copy(this.physics.worldQuat);
          this.world.worldGeo.updateVisibility(this.physics.s, this.physics.renderPos);
          this.world.props.updateVisibility(this.physics.s, this.physics.renderPos);
          this.cameraRig.reset(this.physics, this.world.path);
        }
      }
      this.startPlaying();
      this.input.forceThrottle = true;
    }
  }

  private updateBiomePreviewTag(theme: CanyonTheme, seedStr: string, sculpting = false): void {
    const baseName = sculpting ? `${theme.displayName} · SCULPTING...` : theme.displayName;
    if (this.route === 'circuit') {
      const arch = resolveCircuitArchetype(seedStr, theme.biomeId, this.circuitArchetype);
      const fmt = this.circuitMode === 'hotlap' ? 'HOT LAP ∞' : '3 LAPS';
      this.hud.setBiomePreview(
        baseName,
        `${CIRCUIT_ARCHETYPE_LABELS[arch]} (${fmt})`,
        `${theme.timeLabel} · ${theme.weatherLabel}`
      );
    } else if (this.route === 'glider') {
      this.hud.setBiomePreview(baseName, 'GLIDER FLIGHT', `${theme.timeLabel} · ${theme.weatherLabel}`);
    } else {
      const arch = resolveLinearArchetype(seedStr, theme.biomeId, this.route === 'climb', this.linearArchetype);
      this.hud.setBiomePreview(
        baseName,
        LINEAR_ARCHETYPE_LABELS[arch],
        `${theme.timeLabel} · ${theme.weatherLabel}`
      );
    }
  }

  private computeWorldKey(cleanSeed: string): string {
    return worldKey(cleanSeed, {
      route: this.route,
      linearArchetype: this.linearArchetype,
      circuitArchetype: this.circuitArchetype,
      circuitMode: this.circuitMode,
      forgivingGaps: this.forgivingGaps,
      customOptions: this.customOptions,
    });
  }

  private initTerrainWorker(): void {
    if (this.terrainWorker || typeof Worker === 'undefined') return;
    try {
      this.terrainWorker = new Worker(
        new URL('./world/CanyonTerrainWorker.ts', import.meta.url),
        { type: 'module' }
      );
      this.terrainWorker.onmessage = (ev: MessageEvent<TerrainWorkerResponse>) => {
        const msg = ev.data;
        if (msg.reqId !== this.activeTerrainReqId) return;
        if (!this.engineReady || this.bootHandoffPending) {
          // The engine-init stages own the loading bar until bootEngineAsync takes over the sculpt; a result
          // landing in its hand-off frame is kept for it too, or it would start a second sculpt
          if (msg.kind === 'progress') return;
          this.activeTerrainReqId = 0;
          if (msg.kind === 'done') this.bootTerrainPayload = msg.payload;
          return;
        }
        if (msg.kind === 'progress') {
          const base = this.loadingIsBoot ? 24 : 2;
          const span = this.loadingIsBoot ? 38 : 46;
          this.reportLoadingProgress(base + msg.fraction * span, msg.stage, msg.detail);
          return;
        }
        this.activeTerrainReqId = 0;
        const gen = this.loadGeneration;
        const isBoot = this.loadingIsBoot;
        if (msg.kind === 'error') {
          // The sculpt threw inside the worker: retry this one request on the main thread, keep the worker for later
          console.warn(`[CanyonRide] Terrain worker failed (${msg.message}); rebuilding on the main thread`);
          void this.loadSeedWorldAsync(this.seed, undefined, gen, isBoot);
          return;
        }
        void this.loadSeedWorldAsync(msg.payload.seed, msg.payload, gen, isBoot);
      };
      this.terrainWorker.onerror = () => {
        this.terrainWorker?.terminate();
        this.terrainWorker = null;
        if (this.activeTerrainReqId !== 0) {
          this.activeTerrainReqId = 0;
          // During boot, bootEngineAsync finds no sculpt and no worker and builds on the main thread
          if (!this.engineReady || this.bootHandoffPending) return;
          const gen = this.loadGeneration;
          const isBoot = this.loadingIsBoot;
          void this.loadSeedWorldAsync(this.seed, undefined, gen, isBoot);
        }
      };
    } catch {
      this.terrainWorker = null;
    }
  }

  /**
   * The worker sculpts synchronously and cannot see a newer request, so a superseded sculpt would still run
   * to the end ahead of it: replace the worker instead of letting quick seed/option changes queue up.
   */
  private cancelTerrainSculpt(): void {
    if (this.activeTerrainReqId === 0) return;
    this.activeTerrainReqId = 0;
    if (!this.terrainWorker) return;
    this.terrainWorker.terminate();
    this.terrainWorker = null;
    this.initTerrainWorker();
  }

  private normalizeSeed(seedStr: string): string {
    return seedStr.trim().toUpperCase().slice(0, 20) || 'KAIBAB-402';
  }

  private setSeed(seedStr: string): string {
    const cleanSeed = this.normalizeSeed(seedStr);
    this.seed = cleanSeed;
    this.hud.seedInput.value = cleanSeed;
    this.syncSeedUrl(cleanSeed);
    return cleanSeed;
  }

  /**
   * Shows the canyon on screen in the address bar, so copying the address shares it. The history entry is
   * marked as the game's own (see `revisitingOwnSeed`), which is what lets the next visit roll a new seed
   * instead of reopening this one. A `?daily` link is left as it is while today's canyon is the one showing.
   */
  private syncSeedUrl(seedStr: string): void {
    try {
      const url = new URL(window.location.href);
      const params = url.searchParams;
      const now = new Date();
      const keepDaily = params.has('daily') && seedStr === dailySeed(now);
      if (keepDaily) {
        params.delete('seed');
      } else {
        params.delete('daily');
        params.set('seed', seedStr);
      }
      // Everything that shapes the canyon travels with the seed, so a copied address opens the same run
      const setOrDelete = (key: string, value: string | null): void => {
        if (value) params.set(key, value);
        else params.delete(key);
      };
      const isCircuit = this.route === 'circuit';
      // ?daily brings the weekday's route by itself: naming today's would pin a refreshed or shared link to it
      const dailyOwnRoute = keepDaily && this.route === dailyRoute(now);
      setOrDelete('route', dailyOwnRoute || (!keepDaily && this.route === 'descent') ? null : this.route);
      setOrDelete('style', !isCircuit && this.route !== 'glider' && this.linearArchetype !== 'auto' ? this.linearArchetype : null);
      setOrDelete('circuit', isCircuit && this.circuitArchetype !== 'auto' ? this.circuitArchetype : null);
      setOrDelete('circuitMode', isCircuit && !(dailyOwnRoute && this.circuitMode === 'race') ? this.circuitMode : null);
      setOrDelete('biome', this.customOptions.biome && this.customOptions.biome !== 'auto' ? this.customOptions.biome : null);
      setOrDelete('time', this.customOptions.timeOfDay && this.customOptions.timeOfDay !== 'auto' ? this.customOptions.timeOfDay : null);
      setOrDelete('weather', this.customOptions.weather && this.customOptions.weather !== 'auto' ? this.customOptions.weather : null);
      params.delete('linearArchetype');
      params.delete('hotlap');
      const nextUrl = `${url.pathname}${url.search}${url.hash}`;
      const prior = window.history.state as Record<string, unknown> | null;
      const state = { ...(prior && typeof prior === 'object' ? prior : {}), [OWN_SEED_STATE]: seedStr };
      window.history.replaceState(state, '', nextUrl);
    } catch {
      // Ignore History API restrictions in sandboxed/file:// contexts
    }
  }

  /**
   * Builds a new canyon seed/theme asynchronously inside CanyonTerrainWorker.ts followed by
   * time-sliced world assembly & parallel shader compilation (zero UI/camera freeze!).
   */
  private requestSeedWorldAsync(seedStr: string, onComplete?: () => void, continueBootSession = false): void {
    const cleanSeed = this.setSeed(seedStr);
    const expectedKey = this.computeWorldKey(cleanSeed);
    const preview = createCanyonTheme(cleanSeed, this.customOptions);

    if (!this.engineReady) {
      this.currentTheme = preview;
      this.updateBiomePreviewTag(preview, cleanSeed, true);
      if (onComplete) {
        this.pendingTerrainDoneCb = onComplete;
        this.launchQueued = true;
      }
      this.loadingEyebrow = `${cleanSeed} · ${preview.displayName.toUpperCase()}`;
      this.loadingHeading = this.getLoadingHeading();
      this.reportLoadingProgress(this.loadingPct, this.loadingStage, this.loadingDetail);
      const sculptMatches =
        this.terrainReqKey === expectedKey && (this.activeTerrainReqId !== 0 || this.bootTerrainPayload !== null);
      if (!sculptMatches && this.terrainWorker) {
        this.bootTerrainPayload = null;
        this.cancelTerrainSculpt();
        this.postTerrainRequest(cleanSeed);
      }
      return;
    }

    if (
      this.world &&
      this.worldReady &&
      this.loadedWorldKey === expectedKey &&
      this.activeTerrainReqId === 0 &&
      !this.isLoadingWorld
    ) {
      this.restartCurrentSeed();
      if (onComplete) onComplete();
      return;
    }

    if (this.world && this.worldReady && this.loadedWorldKey === expectedKey && this.activeTerrainReqId !== 0) {
      // Changed back to the canyon on screen while another one was still sculpting: assembly has not
      // started (worldReady), so the loaded world is intact and only the sculpt needs to go
      this.loadGeneration++;
      this.cancelTerrainSculpt();
      this.pendingTerrainDoneCb = null;
      this.finishLoadingSession();
      this.updateBiomePreviewTag(preview, cleanSeed);
      this.restartCurrentSeed();
      if (onComplete) onComplete();
      return;
    }

    const gen = ++this.loadGeneration;
    const queuedLaunch = Boolean(onComplete);
    this.pendingTerrainDoneCb = onComplete ?? null;
    this.updateBiomePreviewTag(preview, cleanSeed, true);

    if (continueBootSession && this.isLoadingWorld && this.loadingIsBoot) {
      this.loadingEyebrow = `${cleanSeed} · ${preview.displayName.toUpperCase()}`;
      this.loadingHeading = this.getLoadingHeading();
      if (queuedLaunch) this.launchQueued = true;
      this.reportLoadingProgress(Math.max(this.loadingPct, 24), 'TRACING CANYON PATH');
    } else {
      this.beginLoadingSession(false, cleanSeed, preview, queuedLaunch);
      this.reportLoadingProgress(2, 'TRACING CANYON PATH');
    }

    this.cancelTerrainSculpt();
    if (!this.terrainWorker) {
      this.activeTerrainReqId = 0;
      void this.loadSeedWorldAsync(cleanSeed, undefined, gen, this.loadingIsBoot);
      return;
    }

    this.postTerrainRequest(cleanSeed);
  }

  private postTerrainRequest(cleanSeed: string): void {
    if (!this.terrainWorker) return;
    const reqId = ++this.terrainReqCounter;
    this.activeTerrainReqId = reqId;
    // A payload kept from the boot sculpt belongs to an older request
    this.bootTerrainPayload = null;
    this.terrainReqKey = this.computeWorldKey(cleanSeed);
    const msg: TerrainWorkerRequest = {
      reqId,
      seed: cleanSeed,
      customOptions: {
        ...this.customOptions,
        route: this.route,
        linearArchetype: this.linearArchetype,
        circuitArchetype: this.circuitArchetype,
        circuitMode: this.circuitMode,
        forgivingGaps: this.forgivingGaps,
      },
      mobileLite: this.isMobileLite,
    };
    this.terrainWorker.postMessage(msg);
  }

  private chosenBikeLivery(): BikeLivery {
    const id = activeLiveryId(this.career);
    const livery = this.playerCount > 1 ? P1_BIKE_LIVERY : (UNLOCKABLE_LIVERIES[id] ?? P1_BIKE_LIVERY);
    this.bikeLivery = livery;
    return livery;
  }

  /** Solo riders wear their chosen livery; split-screen P1 goes back to the fixed orange so players stay distinguishable. */
  private applyBikeLivery(): void {
    if (!this.engineReady) return;
    const prev = this.bikeLivery;
    const livery = this.chosenBikeLivery();
    if (livery === prev) return;
    const old = this.bike;
    const next = new DirtBike(livery);
    next.bindMacroLighting(this.shaderUniforms);
    next.setFirstPersonView(this.cameraRig.mode === 'first');
    next.root.position.copy(old.root.position);
    next.root.quaternion.copy(old.root.quaternion);
    next.root.visible = old.root.visible;
    this.scene.remove(old.root);
    old.removeSmoke();
    this.scene.add(next.root);
    this.retiredBikes.push(old);
    this.bike = next;
    this.splitSlotCache = [];
  }

  private disposeRetiredBikes(): void {
    for (const b of this.retiredBikes) b.dispose();
    this.retiredBikes.length = 0;
  }

  private refreshLiveryPicker(): void {
    const unlocked = unlockedLiveryIds(this.career);
    const selected = activeLiveryId(this.career);
    const swatch = (id: string, label: string, requirement: string, color: string) => ({
      id, label, requirement, color, locked: id !== CLASSIC_LIVERY && !unlocked.includes(id),
    });
    this.hud.setLiveryChoices(
      [
        swatch(CLASSIC_LIVERY, 'Classic', '', P1_BIKE_LIVERY.moto.gradMid),
        ...LIVERY_UNLOCKS.map((u) => swatch(u.id, u.label, u.requirement, UNLOCKABLE_LIVERIES[u.id].moto.gradMid)),
      ],
      selected,
      (id) => {
        this.career.livery = id === CLASSIC_LIVERY ? '' : id;
        saveCareer(this.career);
        this.applyBikeLivery();
        this.refreshLiveryPicker();
      }
    );
  }

  /** Makes `strata` the seed's strata textures (`uStrataLUT`, `uStrataBeds`, facies offset), disposing the previous one. */
  private bindStrataTexture(strata: StrataTexture | null): void {
    if (this.strata && this.strata !== strata) {
      this.strata.texture.dispose();
      this.strata.bedData.dispose();
    }
    this.strata = strata;
    const bound = strata ?? this.defaultStrata;
    this.shaderUniforms.uStrataLUT.value = bound.texture;
    this.shaderUniforms.uStrataBeds.value = bound.bedData;
    this.shaderUniforms.uStrataFacies.value.set(bound.faciesOffset.x, bound.faciesOffset.z);
  }

  private disposeCurrentWorld(): void {
    // Before the early return: a build that failed half way may have bound its strata texture already
    if (this.strata) this.bindStrataTexture(null);
    if (!this.world) {
      this.disposeRetiredBikes();
      return;
    }
    this.scene.remove(this.world.worldGeo.group);
    this.scene.remove(this.world.riverMesh);
    this.scene.remove(this.world.props.group);
    this.scene.remove(this.world.atmosphere.group);
    this.scene.remove(this.world.encounters.group);
    this.scene.remove(this.world.moments.group);
    this.scene.remove(this.world.ghost.root);
    if (this.world.gliderCourse) {
      this.scene.remove(this.world.gliderCourse.group);
      this.world.gliderCourse.dispose();
    }
    this.world.ghost.dispose();
    this.world.moments.dispose();
    this.world.worldGeo.dispose();
    this.world.riverMesh.geometry.dispose();
    (this.world.riverMesh.material as THREE.Material).dispose();
    this.world.props.dispose();
    this.world.atmosphere.dispose();
    this.world.encounters.dispose();
    this.nuggets?.dispose();
    this.nuggets = null;
    this.world = undefined as unknown as WorldBundle;
    this.disposeRetiredBikes();
  }

  /**
   * Time-sliced async world assembly: yields between heavy geometry, prop, encounter, and
   * parallel GPU shader compilation stages so the progress bar animates smoothly without freezing.
   */
  private async loadSeedWorldAsync(
    seedStr: string,
    workerPayload: CanyonTerrainPayload | undefined,
    gen: number,
    isBoot: boolean
  ): Promise<void> {
    // Disposers for pieces built so far but not yet handed over to `this.world`
    const partials: Array<() => void> = [];
    try {
      await this.buildSeedWorldAsync(seedStr, workerPayload, gen, isBoot, partials);
    } catch (err) {
      for (const disposePartial of partials) {
        try {
          disposePartial();
        } catch {
          // Keep unwinding: one piece failing to dispose must not strand the rest
        }
      }
      this.handleWorldLoadFailure(seedStr, gen, err);
    }
  }

  /** A world build threw: take the loading screen down and tell the player, instead of hanging on it forever. */
  private handleWorldLoadFailure(seedStr: string, gen: number, err: unknown): void {
    console.error(`[CanyonRide] Could not build canyon "${seedStr}"`, err);
    // A newer load has already taken over the loading screen and the world slot
    if (gen !== this.loadGeneration) return;
    this.loadGeneration++;
    this.activeTerrainReqId = 0;
    this.pendingTerrainDoneCb = null;
    this.worldReady = false;
    try {
      // Covers a throw after the new world was committed: it is half set up and must not be ridden
      this.disposeCurrentWorld();
    } catch {
      this.world = undefined as unknown as WorldBundle;
    }
    this.loadedWorldKey = '';
    this.finishLoadingSession();
    if (this.phase !== 'title') this.setPhase('title');
    this.hud.setBiomePreview('COULD NOT BUILD THIS CANYON', 'TRY ANOTHER SEED');
    this.hud.showToast('CANYON BUILD FAILED · TRY ANOTHER SEED');
  }

  private async buildSeedWorldAsync(
    seedStr: string,
    workerPayload: CanyonTerrainPayload | undefined,
    gen: number,
    isBoot: boolean,
    partials: Array<() => void>
  ): Promise<void> {
    const isCancelled = () => gen !== this.loadGeneration;
    const mapPct = (frac: number) => {
      const start = isBoot ? 62 : 48;
      return start + frac * (100 - start);
    };

    const cleanSeed = this.setSeed(seedStr);

    this.worldReady = false;
    this.disposeCurrentWorld();

    const theme = createCanyonTheme(cleanSeed, this.customOptions);
    this.currentTheme = theme;
    const strataColumn = createStrataColumn(theme.formations);

    this.reportLoadingProgress(mapPct(0.03), 'PREPARING BIOME MATERIALS');
    await yieldToPaint();
    if (isCancelled()) return;

    await this.rockTextures.prepareBiomeAsync(theme.biomeId);
    if (isCancelled()) return;

    setCanyonBiomeMaterial(this.shaderUniforms, this.rockTextures, theme.biomeId);
    this.shaderUniforms.uSunDir.value.copy(theme.sunDir);
    this.shaderUniforms.uHazeCoolColor.value.copy(theme.hazeCoolColor);
    this.shaderUniforms.uHazeWarmColor.value.copy(theme.hazeWarmColor);
    this.shaderUniforms.uHazeDensity.value = theme.hazeDensity;
    if (this.shaderUniforms.uCloudShadowStrength) {
      this.shaderUniforms.uCloudShadowStrength.value = theme.cloudShadowStrength;
    }
    if (this.shaderUniforms.uWetness) {
      this.shaderUniforms.uWetness.value = THREE.MathUtils.clamp(theme.rainIntensity * 0.85, 0, 0.85);
    }
    if (this.shaderUniforms.uBiomeBounceColor) {
      this.shaderUniforms.uBiomeBounceColor.value.copy(theme.groundBounceColor);
    }
    this.renderer.toneMappingExposure = theme.exposure;

    const isHotDryBiome =
      theme.biomeId === 'kaibab' ||
      theme.biomeId === 'vermilion' ||
      theme.biomeId === 'painted';
    const isHotSunTime = theme.timeOfDayId === 'noon' || theme.timeOfDayId === 'golden';
    const heatShimmer =
      theme.isColdMountain || theme.rainIntensity > 0.05 || theme.snowIntensity > 0.05 || theme.timeOfDayId === 'dawn'
        ? 0.0
        : (isHotDryBiome ? 1.0 : 0.45) * (isHotSunTime ? (theme.timeOfDayId === 'noon' ? 1.0 : 0.65) : 0.25);

    this.reportLoadingProgress(mapPct(0.08), 'BAKING SKY & ATMOSPHERE');
    await yieldToPaint();
    if (isCancelled()) return;

    this.skyRig.applyTheme(theme, this.renderer, this.scene);
    this.post.setLighting(
      theme.sunDir,
      theme.sunShaftColor,
      theme.sunShaftScale,
      heatShimmer,
      theme.dustIntensity
    );
    this.post.resetTemporal();

    this.reportLoadingProgress(mapPct(0.13), 'TRACING TRAIL SPLINE');
    await yieldToPaint();
    if (isCancelled()) return;

    const path = new CanyonPath(cleanSeed, theme, this.route, {
      archetype: this.circuitArchetype,
      linearArchetype: this.linearArchetype,
      forgivingGaps: this.forgivingGaps,
      infiniteLaps: this.circuitMode === 'hotlap',
    });
    this.skyRig.setElevationScale(Math.max(1.0, path.startElevation / 535));
    this.bindStrataTexture(createStrataTexture(strataColumn, cleanSeed, path.strataMaxY, {
      width: this.isMobileLite ? STRATA_TEXTURE_WIDTH_MOBILE : STRATA_TEXTURE_WIDTH,
    }));

    const worldGeo = workerPayload
      ? await assembleCanyonWorldFromPayloadAsync(
          workerPayload,
          path,
          this.shaderUniforms,
          theme,
          strataColumn,
          (frac, stage, detail) => this.reportLoadingProgress(mapPct(0.15 + frac * 0.24), stage, detail),
          isCancelled
        )
      : buildCanyonWorld(path, this.shaderUniforms, theme, strataColumn, this.isMobileLite);
    if (!worldGeo || isCancelled()) {
      worldGeo?.dispose();
      return;
    }
    partials.push(() => worldGeo.dispose());

    this.reportLoadingProgress(mapPct(0.41), 'CARVING CANYON RIVER');
    await yieldToPaint();
    if (isCancelled()) {
      worldGeo.dispose();
      return;
    }
    const riverMesh = createRiverMesh(path, this.shaderUniforms, worldGeo, theme);
    partials.push(() => {
      riverMesh.geometry.dispose();
      (riverMesh.material as THREE.Material).dispose();
    });

    const props = await buildCanyonPropsAsync(
      path,
      this.shaderUniforms,
      this.isSoftware,
      worldGeo,
      theme,
      this.isMobileLite,
      (frac, stage, detail) => this.reportLoadingProgress(mapPct(0.45 + frac * 0.27), stage, detail),
      isCancelled
    );
    if (!props || isCancelled()) {
      props?.dispose();
      riverMesh.geometry.dispose();
      (riverMesh.material as THREE.Material).dispose();
      worldGeo.dispose();
      return;
    }
    partials.push(() => props.dispose());

    const disposeMidway = (
      atmosphere?: CanyonAtmosphereRig,
      encounters?: EncounterManager,
      moments?: BigMoments,
      ghost?: GhostRider,
      gliderCourse?: GliderCourseRig | null
    ) => {
      gliderCourse?.dispose();
      ghost?.dispose();
      moments?.dispose();
      encounters?.dispose();
      atmosphere?.dispose();
      props.dispose();
      riverMesh.geometry.dispose();
      (riverMesh.material as THREE.Material).dispose();
      worldGeo.dispose();
    };

    this.reportLoadingProgress(mapPct(0.74), 'SPAWNING WEATHER & OUTLAWS');
    await yieldToPaint();
    if (isCancelled()) {
      disposeMidway();
      return;
    }
    const atmosphere = buildCanyonAtmosphere(path, this.shaderUniforms, theme);
    partials.push(() => atmosphere.dispose());
    this.refreshPacifist();
    const encounters = new EncounterManager(path, this.shaderUniforms, this.tricks, this.enemiesOn());
    partials.push(() => encounters.dispose());
    encounters.onBarricadeBreach = (id, breachTricks, ownerPlayerIdx) => {
      this.world?.worldGeo.setBarricadeBreached(id, true);
      if (this.playerCount > 1) {
        const slots = this.getActiveSplitSlots();
        if (slots) {
          const owner =
            (ownerPlayerIdx !== undefined ? slots.find((s) => s.idx === ownerPlayerIdx) : undefined) ??
            slots.find((s) => s.tricks === breachTricks);
          owner?.physics.grantOverdrive(2.6, 2.8);
        }
      } else {
        this.physics?.grantOverdrive(2.6, 2.8);
      }
    };

    this.reportLoadingProgress(mapPct(0.79), 'PREPARING CANYON EVENTS');
    await yieldToPaint();
    if (isCancelled()) {
      disposeMidway(atmosphere, encounters);
      return;
    }
    const moments = new BigMoments({
      path,
      uniforms: this.shaderUniforms,
      hooks: this.createMomentHooks(theme),
      bike: this.bike,
      decks: worldGeo.bridges.decks,
      boulder: props.rockVariantGeos[0],
      cliffAt: createCliffProbe(path, worldGeo.terrainColliders),
      strata: this.strata ?? this.defaultStrata,
      encounters: () => this.world.encounters,
      enemiesEnabled: () => this.enemiesOn(),
      tailRidersEnabled: () => this.enemiesOn() && !this.isSplitScreen,
    });
    partials.push(() => moments.dispose());
    const ghost = new GhostRider(path, this.isGliderMode ? this.glider : this.bike);
    partials.push(() => ghost.dispose());

    this.reportLoadingProgress(mapPct(0.84), 'BUILDING COLLISION INDEX');
    await yieldToPaint();
    if (isCancelled()) {
      disposeMidway(atmosphere, encounters, moments, ghost);
      return;
    }

    const stagingGroup = new THREE.Group();
    stagingGroup.add(worldGeo.group, riverMesh, props.group, atmosphere.group, encounters.group, moments.group, ghost.root);
    worldGeo.group.updateMatrixWorld(true);
    props.group.updateMatrixWorld(true);
    const obstacles = new WorldObstacleIndex(
      worldGeo.terrainColliders,
      props.rockVariantGeos,
      props.boulderChunks,
      [...worldGeo.solidStructures, ...props.solidSigns],
      path.isCircuit
    );
    const gliderCourse = this.isGliderMode ? buildGliderCourse(path, this.shaderUniforms, gliderRayBlocked(obstacles)) : null;
    if (gliderCourse) {
      partials.push(() => gliderCourse.dispose());
      stagingGroup.add(gliderCourse.group);
    }

    const nextPhysics = new BikePhysics(path, this.tricks, worldGeo.sampleTerrainSurface);
    nextPhysics.assist = this.assist;
    nextPhysics.autoThrottle = this.autoThrottlePref;
    nextPhysics.resetToStart();
    let nextGliderPhysics: GliderPhysics | null = null;
    if (this.isGliderMode && gliderCourse) {
      nextGliderPhysics = new GliderPhysics(
        path,
        gliderCourse,
        this.tricks,
        obstacles,
        worldGeo.sampleTerrainSurface
      );
      nextGliderPhysics.assist = this.assist;
      nextGliderPhysics.resetToStart();
    }

    if (this.isGliderMode && nextGliderPhysics) {
      this.bike.root.visible = false;
      this.glider.root.visible = true;
      this.glider.trailGroup.visible = true;
      this.glider.root.position.copy(nextGliderPhysics.renderPos);
      this.glider.root.quaternion.copy(nextGliderPhysics.renderQuat);
      this.glider.resetTrails();
      worldGeo.updateVisibility(nextGliderPhysics.s, nextGliderPhysics.renderPos);
      props.updateVisibility(nextGliderPhysics.s, nextGliderPhysics.renderPos);
      gliderCourse?.update(this.elapsed, nextGliderPhysics.s);
      this.cameraRig.resetGlider(nextGliderPhysics, this.glider);
    } else {
      this.bike.root.visible = true;
      this.glider.root.visible = false;
      this.glider.trailGroup.visible = false;
      this.bike.root.position.copy(nextPhysics.renderPos);
      this.bike.root.quaternion.copy(nextPhysics.renderQuat);
      worldGeo.updateVisibility(nextPhysics.s, nextPhysics.renderPos);
      props.updateVisibility(nextPhysics.s, nextPhysics.renderPos);
      this.cameraRig.reset(nextPhysics, path);
    }

    this.reportLoadingProgress(mapPct(0.90), 'COMPILING GPU SHADERS');
    await yieldToPaint();
    if (isCancelled()) {
      disposeMidway(atmosphere, encounters, moments, ghost, gliderCourse);
      return;
    }

    if (!this.isSoftware && typeof this.renderer.compileAsync === 'function') {
      try {
        await this.renderer.compileAsync(stagingGroup, this.cameraRig.camera, this.scene);
      } catch {
        // Fallback silently to standard on-demand compilation if compileAsync fails
      }
      if (isCancelled()) {
        disposeMidway(atmosphere, encounters, moments, ghost, gliderCourse);
        return;
      }
    }

    this.reportLoadingProgress(mapPct(0.96), 'BAKING SHADOW CASCADES');
    await yieldToPaint();
    if (isCancelled()) {
      disposeMidway(atmosphere, encounters, moments, ghost, gliderCourse);
      return;
    }

    this.scene.add(worldGeo.group, riverMesh, props.group, atmosphere.group, encounters.group, moments.group, ghost.root);
    if (gliderCourse) {
      this.scene.add(gliderCourse.group);
    }

    this.loadedWorldKey = this.computeWorldKey(cleanSeed);
    this.world = { path, worldGeo, riverMesh, props, atmosphere, encounters, moments, ghost, obstacles, gliderCourse };
    this.attachNuggets(path);
    // From here `this.world` owns every piece, so `disposeCurrentWorld()` is the only teardown
    partials.length = 0;
    this.physics = nextPhysics;
    this.gliderPhysics = nextGliderPhysics;
    this.hud.setCircuitMap(path);
    worldGeo.setLapMutationState(1);
    this.lapMutationBadge = null;
    this.lapBestTime = Infinity;
    this.bestLapGhostSamples = null;
    this.bestLapGhostEncoded = null;
    this.paceNotes = buildPaceNotes(path);
    this.altPaceNotes = buildAltPaceNotes(path);
    this.refreshChallenge();
    this.applyDevStartOffset();
    this.tricks.resetRun();
    this.combat.reset();
    this.runTime = 0;
    this.physicsAccum = 0;
    this.damageFlash = 0;
    this.hud.clearCallouts();
    this.hud.clearSplitCallouts();
    if (this.isSplitScreen && !this.isGliderMode) {
      this.initSplitPlayersOnCurrentWorld();
    } else {
      for (const ep of this.extraPlayers) {
        ep.physics = null;
        if (ep.bike) ep.bike.root.visible = false;
      }
    }
    this.updateBiomePreviewTag(theme, cleanSeed);

    this.skyRig.setLanternPositions(
      [
        ...worldGeo.campLanternPositions,
        ...worldGeo.bridges.lanternPositions,
        ...props.signLanternPositions,
      ],
      theme
    );
    const activeWorldPos = this.gliderPhysics ? this.gliderPhysics.worldPos : this.physics.worldPos;
    const activeForwardDir = this.gliderPhysics ? this.gliderPhysics.forwardDir : this.physics.forwardDir;
    this.skyRig.renderFarCascade(
      this.renderer,
      this.scene,
      worldGeo.group,
      activeWorldPos,
      activeForwardDir,
      this.shaderUniforms,
      true,
      props.group
    );
    if (this.isGliderMode && this.gliderPhysics) {
      this.cameraRig.resetGlider(this.gliderPhysics, this.glider);
    } else {
      this.cameraRig.reset(this.physics, path);
    }

    this.syncSceneTextureAnisotropy();
    if (this.adaptiveFastMode && this.world) {
      this.world.worldGeo.rockMaterial.envMapIntensity = 0.25;
      this.world.worldGeo.mesaMaterial.envMapIntensity = 0.25;
    }
    this.worldReady = true;
    this.resumeLoopIfHalted();
    this.dynamicResolution?.pause(performance.now(), 2500);
    this.fastModeFallback.settle(performance.now());
    // Pre-compile explosion shaders asynchronously on desktop
    encounters.prewarm(this.renderer, this.cameraRig.camera, this.scene);

    this.reportLoadingProgress(100, 'CANYON READY');
    this.finishLoadingSession();
    const cb = this.pendingTerrainDoneCb;
    this.pendingTerrainDoneCb = null;
    if (cb) cb();
    this.consumePendingUrlFreeCam();
  }

  private loadSeedWorld(seedStr: string, workerPayload?: CanyonTerrainPayload): void {
    const cleanSeed = this.setSeed(seedStr);
    this.loadedWorldKey = this.computeWorldKey(cleanSeed);

    this.disposeCurrentWorld();

    const theme = createCanyonTheme(cleanSeed, this.customOptions);
    this.currentTheme = theme;
    const strataColumn = createStrataColumn(theme.formations);

    setCanyonBiomeMaterial(this.shaderUniforms, this.rockTextures, theme.biomeId);
    this.shaderUniforms.uSunDir.value.copy(theme.sunDir);
    this.shaderUniforms.uHazeCoolColor.value.copy(theme.hazeCoolColor);
    this.shaderUniforms.uHazeWarmColor.value.copy(theme.hazeWarmColor);
    this.shaderUniforms.uHazeDensity.value = theme.hazeDensity;
    if (this.shaderUniforms.uCloudShadowStrength) {
      this.shaderUniforms.uCloudShadowStrength.value = theme.cloudShadowStrength;
    }
    if (this.shaderUniforms.uWetness) {
      this.shaderUniforms.uWetness.value = THREE.MathUtils.clamp(theme.rainIntensity * 0.85, 0, 0.85);
    }
    if (this.shaderUniforms.uBiomeBounceColor) {
      this.shaderUniforms.uBiomeBounceColor.value.copy(theme.groundBounceColor);
    }
    this.renderer.toneMappingExposure = theme.exposure;

    const isHotDryBiome =
      theme.biomeId === 'kaibab' ||
      theme.biomeId === 'vermilion' ||
      theme.biomeId === 'painted';
    const isHotSunTime = theme.timeOfDayId === 'noon' || theme.timeOfDayId === 'golden';
    const heatShimmer =
      theme.isColdMountain || theme.rainIntensity > 0.05 || theme.snowIntensity > 0.05 || theme.timeOfDayId === 'dawn'
        ? 0.0
        : (isHotDryBiome ? 1.0 : 0.45) * (isHotSunTime ? (theme.timeOfDayId === 'noon' ? 1.0 : 0.65) : 0.25);

    this.skyRig.applyTheme(theme, this.renderer, this.scene);
    this.post.setLighting(
      theme.sunDir,
      theme.sunShaftColor,
      theme.sunShaftScale,
      heatShimmer,
      theme.dustIntensity
    );
    this.post.resetTemporal();
    this.updateBiomePreviewTag(theme, cleanSeed);

    const path = new CanyonPath(cleanSeed, theme, this.route, {
      archetype: this.circuitArchetype,
      linearArchetype: this.linearArchetype,
      forgivingGaps: this.forgivingGaps,
      infiniteLaps: this.circuitMode === 'hotlap',
    });
    this.skyRig.setElevationScale(Math.max(1.0, path.startElevation / 535));
    this.bindStrataTexture(createStrataTexture(strataColumn, cleanSeed, path.strataMaxY, {
      width: this.isMobileLite ? STRATA_TEXTURE_WIDTH_MOBILE : STRATA_TEXTURE_WIDTH,
    }));
    const worldGeo = workerPayload
      ? assembleCanyonWorldFromPayload(workerPayload, path, this.shaderUniforms, theme, strataColumn)
      : buildCanyonWorld(path, this.shaderUniforms, theme, strataColumn, this.isMobileLite);
    const riverMesh = createRiverMesh(path, this.shaderUniforms, worldGeo, theme);
    const props = buildCanyonProps(
      path,
      this.shaderUniforms,
      this.isSoftware,
      worldGeo,
      theme,
      this.isMobileLite
    );
    const atmosphere = buildCanyonAtmosphere(path, this.shaderUniforms, theme);
    this.refreshPacifist();
    const encounters = new EncounterManager(path, this.shaderUniforms, this.tricks, this.enemiesOn());
    encounters.onBarricadeBreach = (id, breachTricks, ownerPlayerIdx) => {
      this.world?.worldGeo.setBarricadeBreached(id, true);
      if (this.playerCount > 1) {
        const slots = this.getActiveSplitSlots();
        if (slots) {
          const owner =
            (ownerPlayerIdx !== undefined ? slots.find((s) => s.idx === ownerPlayerIdx) : undefined) ??
            slots.find((s) => s.tricks === breachTricks);
          owner?.physics.grantOverdrive(2.6, 2.8);
        }
      } else {
        this.physics?.grantOverdrive(2.6, 2.8);
      }
    };

    const moments = new BigMoments({
      path,
      uniforms: this.shaderUniforms,
      hooks: this.createMomentHooks(theme),
      bike: this.bike,
      decks: worldGeo.bridges.decks,
      boulder: props.rockVariantGeos[0],
      cliffAt: createCliffProbe(path, worldGeo.terrainColliders),
      strata: this.strata ?? this.defaultStrata,
      encounters: () => this.world.encounters,
      enemiesEnabled: () => this.enemiesOn(),
      tailRidersEnabled: () => this.enemiesOn() && !this.isSplitScreen,
    });
    const ghost = new GhostRider(path, this.isGliderMode ? this.glider : this.bike);
    this.scene.add(worldGeo.group, riverMesh, props.group, atmosphere.group, encounters.group, moments.group, ghost.root);
    worldGeo.group.updateMatrixWorld(true);
    props.group.updateMatrixWorld(true);
    const obstacles = new WorldObstacleIndex(
      worldGeo.terrainColliders,
      props.rockVariantGeos,
      props.boulderChunks,
      [...worldGeo.solidStructures, ...props.solidSigns],
      path.isCircuit
    );
    const gliderCourse = this.isGliderMode ? buildGliderCourse(path, this.shaderUniforms, gliderRayBlocked(obstacles)) : null;
    if (gliderCourse) {
      this.scene.add(gliderCourse.group);
    }
    this.world = { path, worldGeo, riverMesh, props, atmosphere, encounters, moments, ghost, obstacles, gliderCourse };
    this.attachNuggets(path);
    this.hud.setCircuitMap(path);
    worldGeo.setLapMutationState(1);
    this.lapMutationBadge = null;
    this.lapBestTime = Infinity;
    this.bestLapGhostSamples = null;
    this.bestLapGhostEncoded = null;

    this.physics = new BikePhysics(path, this.tricks, worldGeo.sampleTerrainSurface);
    this.physics.assist = this.assist;
    this.physics.autoThrottle = this.autoThrottlePref;
    const p1Start = this.getStartGridPos(0, this.playerCount);
    this.physics.resetToStart(p1Start.d, p1Start.s);
    if (this.isSplitScreen && !this.isGliderMode) {
      this.initSplitPlayersOnCurrentWorld();
    } else {
      for (const ep of this.extraPlayers) {
        ep.physics = null;
        if (ep.bike) ep.bike.root.visible = false;
      }
    }
    if (this.isGliderMode && gliderCourse) {
      this.gliderPhysics = new GliderPhysics(
        path,
        gliderCourse,
        this.tricks,
        obstacles,
        worldGeo.sampleTerrainSurface
      );
      this.gliderPhysics.assist = this.assist;
      this.gliderPhysics.resetToStart();
    } else {
      this.gliderPhysics = null;
    }
    this.paceNotes = buildPaceNotes(path);
    this.altPaceNotes = buildAltPaceNotes(path);
    this.refreshChallenge();
    this.applyDevStartOffset();
    this.tricks.resetRun();
    this.combat.reset();
    this.runTime = 0;
    this.physicsAccum = 0;
    this.damageFlash = 0;
    this.spinoutFlash1 = 0;
    for (const ep of this.extraPlayers) {
      ep.tricks.resetRun();
      ep.combat?.reset();
      ep.damageFlash = 0;
      ep.spinoutFlash = 0;
    }
    this.hud.clearCallouts();
    this.hud.clearSplitCallouts();

    if (this.isGliderMode && this.gliderPhysics) {
      this.bike.root.visible = false;
      for (const ep of this.extraPlayers) if (ep.bike) ep.bike.root.visible = false;
      this.glider.root.visible = true;
      this.glider.trailGroup.visible = true;
      this.glider.root.position.copy(this.gliderPhysics.renderPos);
      this.glider.root.quaternion.copy(this.gliderPhysics.renderQuat);
      this.glider.resetTrails();
      this.world.worldGeo.updateVisibility(this.gliderPhysics.s, this.gliderPhysics.renderPos);
      this.world.props.updateVisibility(this.gliderPhysics.s, this.gliderPhysics.renderPos);
      this.world.gliderCourse?.update(this.elapsed, this.gliderPhysics.s);
    } else {
      this.bike.root.visible = true;
      this.glider.root.visible = false;
      this.glider.trailGroup.visible = false;
      this.bike.root.position.copy(this.physics.renderPos);
      this.bike.root.quaternion.copy(this.physics.renderQuat);
      for (const ep of this.extraPlayers) {
        const active = this.isSplitScreen && ep.playerIndex < this.playerCount && ep.bike && ep.physics;
        if (active && ep.bike && ep.physics) {
          ep.bike.root.visible = true;
          ep.bike.root.position.copy(ep.physics.renderPos);
          ep.bike.root.quaternion.copy(ep.physics.renderQuat);
          ep.cameraRig.setMode(this.cameraRig.mode);
          ep.cameraRig.reset(ep.physics, path);
        } else if (ep.bike) {
          ep.bike.root.visible = false;
        }
      }
      this.world.worldGeo.updateVisibility(this.physics.s, this.physics.renderPos);
      this.world.props.updateVisibility(this.physics.s, this.physics.renderPos);
    }
    this.skyRig.setLanternPositions(
      [
        ...worldGeo.campLanternPositions,
        ...worldGeo.bridges.lanternPositions,
        ...props.signLanternPositions,
      ],
      theme
    );
    const activeWorldPos = this.gliderPhysics ? this.gliderPhysics.worldPos : this.physics.worldPos;
    const activeForwardDir = this.gliderPhysics ? this.gliderPhysics.forwardDir : this.physics.forwardDir;
    this.skyRig.renderFarCascade(
      this.renderer,
      this.scene,
      worldGeo.group,
      activeWorldPos,
      activeForwardDir,
      this.shaderUniforms,
      true,
      props.group
    );
    if (this.isGliderMode && this.gliderPhysics) {
      this.cameraRig.resetGlider(this.gliderPhysics, this.glider);
    } else {
      this.cameraRig.reset(this.physics, path);
    }
    this.syncSceneTextureAnisotropy();
    if (this.adaptiveFastMode && this.world) {
      this.world.worldGeo.rockMaterial.envMapIntensity = 0.25;
      this.world.worldGeo.mesaMaterial.envMapIntensity = 0.25;
    }
    this.worldReady = true;
    this.resumeLoopIfHalted();
    this.dynamicResolution?.pause(performance.now(), 2500);
    this.fastModeFallback.settle(performance.now());
    this.finishLoadingSession();
    // Pre-compile explosion shaders asynchronously on desktop (skipped on mobile where NUM_POINT_LIGHTS is 0!)
    encounters.prewarm(this.renderer, this.cameraRig.camera, this.scene);
    this.consumePendingUrlFreeCam();
  }

  private bindUI(): void {
    this.hud.startBtn.addEventListener('click', () => {
      this.audio.unlock();
      this.hud.startBtn.blur();
      const inputSeed = this.hud.seedInput.value.trim().toUpperCase() || this.seed;
      const expectedKey = this.computeWorldKey(inputSeed);
      if (!this.worldReady || this.isLoadingWorld) {
        if (inputSeed === this.seed && this.isLoadingWorld) {
          this.launchQueued = true;
          this.pendingTerrainDoneCb = () => this.startPlaying(true);
          this.reportLoadingProgress(this.loadingPct, this.loadingStage, this.loadingDetail);
        } else {
          this.requestSeedWorldAsync(inputSeed, () => this.startPlaying(true));
        }
        return;
      }
      if (this.loadedWorldKey !== expectedKey) {
        this.requestSeedWorldAsync(inputSeed, () => this.startPlaying(true));
      } else {
        this.restartCurrentSeed();
        this.startPlaying(true);
      }
    });

    this.hud.randomSeedBtn.addEventListener('click', () => {
      this.audio.unlock();
      this.hud.randomSeedBtn.blur();
      const nextSeed = generateRandomSeedString();
      this.requestSeedWorldAsync(nextSeed);
    });

    this.hud.dailyBtn.addEventListener('click', () => {
      this.audio.unlock();
      this.hud.dailyBtn.blur();
      // Everyone rides the same canyon, so it comes with its own weather & light
      this.customOptions = {};
      this.hud.setCustomOptions(this.customOptions);
      // The route comes round with the week; the glider has no split-screen, so it falls back to the descent
      const dailyKind = dailyRoute(new Date());
      this.route = dailyKind === 'glider' && this.isSplitScreen ? 'descent' : dailyKind;
      this.hud.setRouteUI(this.route);
      this.touchControls.setGliderMode(this.route === 'glider');
      this.linearArchetype = 'auto';
      this.hud.setLinearArchetypeUI('auto');
      this.circuitArchetype = 'auto';
      this.hud.setCircuitArchetypeUI('auto');
      this.circuitMode = 'race';
      this.hud.setCircuitModeUI('race');
      this.requestSeedWorldAsync(dailySeed(new Date()));
    });

    this.hud.seedInput.addEventListener('input', () => {
      const typed = this.hud.seedInput.value.trim().toUpperCase();
      if (typed.length > 0) {
        const preview = createCanyonTheme(typed, this.customOptions);
        this.updateBiomePreviewTag(preview, typed);
      }
    });
    this.hud.seedInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.hud.seedInput.blur();
        const typed = this.hud.seedInput.value.trim().toUpperCase();
        if (typed.length > 0) this.requestSeedWorldAsync(typed);
      }
    });

    const onCustomParamChange = () => {
      this.customOptions = this.hud.getCustomOptions();
      this.hud.setCustomOptions(this.customOptions);
      const targetSeed = this.hud.seedInput.value.trim().toUpperCase() || this.seed;
      this.requestSeedWorldAsync(targetSeed);
    };
    this.hud.themeSelect.addEventListener('change', onCustomParamChange);
    this.hud.timeSelect.addEventListener('change', onCustomParamChange);
    this.hud.weatherSelect.addEventListener('change', onCustomParamChange);

    for (const pill of this.hud.camPills) {
      pill.addEventListener('click', () => {
        pill.blur();
        const mode = pill.dataset.cam as CameraMode | undefined;
        if (mode === 'third' || mode === 'side' || mode === 'top' || mode === 'first') {
          this.setCameraMode(mode);
        }
      });
    }

    for (const pill of this.hud.mutatorPills) {
      pill.addEventListener('click', () => {
        pill.blur();
        const id = pill.dataset.mutator as MutatorId | undefined;
        if (id) this.toggleMutator(id);
      });
    }

    for (const pill of this.hud.enemyPills) {
      pill.addEventListener('click', () => {
        pill.blur();
        const nextEnabled = pill.dataset.enemies !== 'off';
        if (nextEnabled !== this.enemiesEnabled) {
          this.enemiesEnabled = nextEnabled;
          this.saveSwitch(ENEMIES_KEY, nextEnabled);
          this.hud.setEnemiesUI(this.enemiesEnabled);
          if (this.worldReady) {
            this.reloadEncounters();
            this.refreshChallenge();
          }
        }
      });
    }

    for (const pill of this.hud.assistPills) {
      pill.addEventListener('click', () => {
        pill.blur();
        this.setAssist(pill.dataset.assist === 'on');
      });
    }

    for (const pill of this.hud.routePills) {
      pill.addEventListener('click', () => {
        pill.blur();
        const raw = pill.dataset.route;
        const route: Route =
          raw === 'climb' ? 'climb' : raw === 'circuit' ? 'circuit' : raw === 'glider' ? 'glider' : 'descent';
        if (route !== this.route) this.changeRoute(route);
      });
    }

    this.hud.linearSelect?.addEventListener('change', () => {
      const val = (this.hud.linearSelect?.value || 'auto') as LinearArchetype | 'auto';
      if (val !== this.linearArchetype) {
        this.linearArchetype = val;
        this.hud.setLinearArchetypeUI(val);
        const targetSeed = this.hud.seedInput.value.trim().toUpperCase() || this.seed;
        if (this.route === 'descent' || this.route === 'climb') this.requestSeedWorldAsync(targetSeed);
      }
    });

    this.hud.circuitSelect?.addEventListener('change', () => {
      const val = (this.hud.circuitSelect?.value || 'auto') as CircuitArchetype | 'auto';
      if (val !== this.circuitArchetype) {
        this.circuitArchetype = val;
        this.hud.setCircuitArchetypeUI(val);
        const targetSeed = this.hud.seedInput.value.trim().toUpperCase() || this.seed;
        if (this.route === 'circuit') this.requestSeedWorldAsync(targetSeed);
      }
    });

    for (const pill of this.hud.circuitModePills) {
      pill.addEventListener('click', () => {
        pill.blur();
        const mode: CircuitMode = pill.dataset.circuitMode === 'hotlap' ? 'hotlap' : 'race';
        this.setCircuitMode(mode);
      });
    }

    for (const pill of this.hud.gapPills) {
      pill.addEventListener('click', () => {
        pill.blur();
        this.setForgivingGaps(pill.dataset.gaps === 'forgiving');
      });
    }

    this.hud.otherWayBtn.addEventListener('click', () => {
      this.audio.unlock();
      const nextRoute: Route =
        this.route === 'descent'
          ? 'climb'
          : this.route === 'climb'
            ? 'circuit'
            : this.route === 'circuit'
              ? 'glider'
              : 'descent';
      this.changeRoute(nextRoute, () => this.startPlaying(true));
    });

    for (const pill of this.hud.autoAimPills) {
      pill.addEventListener('click', () => {
        pill.blur();
        this.setAutoAim(pill.dataset.autoaim === 'on');
      });
    }

    for (const pill of this.hud.autoGasPills) {
      pill.addEventListener('click', () => {
        pill.blur();
        this.setAutoGas(pill.dataset.autogas === 'on');
      });
    }

    for (const pill of this.hud.autoTricksPills) {
      pill.addEventListener('click', () => {
        pill.blur();
        this.setAutoTricks(pill.dataset.autotricks === 'on');
      });
    }

    for (const pill of this.hud.touchSteerPills) {
      pill.addEventListener('click', () => {
        pill.blur();
        const style = pill.dataset.touchSteer ?? 'drag';
        if ((TOUCH_STEER_STYLES as readonly string[]).includes(style)) {
          this.setTouchSteerStyle(style as TouchSteerStyle);
        }
      });
    }
    for (const pill of this.hud.lineHoldPills) {
      pill.addEventListener('click', () => {
        pill.blur();
        this.touchLineHold = pill.dataset.lineHold === 'on';
        this.input.touchLineHold = this.touchLineHold;
        this.saveSwitch(TOUCH_LINE_HOLD_KEY, this.touchLineHold);
        this.applyTouchOptions();
      });
    }
    for (const pill of this.hud.autoFirePills) {
      pill.addEventListener('click', () => {
        pill.blur();
        this.touchAutoFire = pill.dataset.autoFire === 'on';
        this.saveSwitch(TOUCH_AUTO_FIRE_KEY, this.touchAutoFire);
        this.applyTouchOptions();
      });
    }
    for (const pill of this.hud.touchSidePills) {
      pill.addEventListener('click', () => {
        pill.blur();
        this.touchSwapSides = pill.dataset.touchSide === 'left';
        this.saveSwitch(TOUCH_SWAP_KEY, this.touchSwapSides);
        this.applyTouchOptions();
      });
    }

    this.hud.pauseMuteBtn?.addEventListener('click', () => {
      this.audio.unlock();
      this.hud.pauseMuteBtn?.blur();
      this.toggleMuteSaved();
    });

    this.hud.pauseFreeCamBtn?.addEventListener('click', () => {
      this.hud.pauseFreeCamBtn?.blur();
      this.enterFreeCam('paused');
    });

    this.hud.pauseDebugBtn?.addEventListener('click', () => {
      this.hud.pauseDebugBtn?.blur();
      this.openDebugSnapshot();
    });

    this.hud.freeCamSnapBtn?.addEventListener('click', () => {
      this.hud.freeCamSnapBtn?.blur();
      this.openDebugSnapshot();
    });

    this.hud.freeCamExitBtn?.addEventListener('click', () => {
      this.hud.freeCamExitBtn?.blur();
      this.exitFreeCam();
    });

    this.hud.finishMenuBtn?.addEventListener('click', () => {
      this.audio.unlock();
      this.setPhase('title');
    });

    this.hud.mobilePauseBtn?.addEventListener('click', () => {
      this.audio.unlock();
      this.hud.mobilePauseBtn?.blur();
      if (this.phase === 'playing') this.setPhase('paused');
      else if (this.phase === 'paused') this.setPhase('playing');
    });

    for (const slider of this.hud.sensitivityInputs) {
      slider.addEventListener('input', () => {
        this.setControlSensitivity(parseFloat(slider.value) || 100);
      });
    }
    for (const slider of this.hud.motionBlurInputs) {
      slider.addEventListener('input', () => {
        this.applyBlurSettings(parseFloat(slider.value) || 0, this.depthBlurPct);
      });
    }
    for (const slider of this.hud.depthBlurInputs) {
      slider.addEventListener('input', () => {
        this.applyBlurSettings(this.motionBlurPct, parseFloat(slider.value) || 0);
      });
    }

    for (const pill of this.hud.gfxPresetPills) {
      pill.addEventListener('click', () => {
        pill.blur();
        const preset = pill.dataset.gfxPreset as GraphicsPreset | undefined;
        if (!preset || !(preset in GRAPHICS_PRESETS)) return;
        this.applyGraphicsSettings({
          ...this.graphicsSettings,
          ...GRAPHICS_PRESETS[preset],
        });
      });
    }

    for (const pill of this.hud.gfxSettingPills) {
      pill.addEventListener('click', () => {
        pill.blur();
        const key = pill.dataset.gfxSetting as keyof GraphicsSettings | undefined;
        const val = pill.dataset.gfxVal;
        if (!key || !val) return;
        const next: GraphicsSettings = { ...this.graphicsSettings };
        if (key === 'gtao') {
          next.gtao = parseAoQuality(val, next.gtao);
        } else if (key === 'shadows') {
          next.shadows = parseShadowQuality(val, next.shadows);
        } else if (key === 'textures') {
          next.textures = parseTextureQuality(val, next.textures);
        } else {
          next[key] = val === 'on';
        }
        this.applyGraphicsSettings(next);
      });
    }

    this.hud.cameraToggleBtn.addEventListener('click', () => {
      this.hud.cameraToggleBtn.blur();
      this.toggleCameraMode();
    });

    this.hud.muteBtn.addEventListener('click', () => {
      this.audio.unlock();
      this.hud.muteBtn.blur();
      this.toggleMuteSaved();
    });

    this.hud.pauseBtn.addEventListener('click', () => {
      this.audio.unlock();
      this.hud.pauseBtn.blur();
      if (this.phase === 'playing') this.setPhase('paused');
      else if (this.phase === 'paused') this.setPhase('playing');
    });

    const onTapWeaponReload = () => {
      if (this.phase === 'playing') {
        this.audio.unlock();
        this.combat.startReload(this.isGliderMode ? true : !this.physics.grounded);
      }
    };
    this.hud.weaponReloadTap.addEventListener('click', onTapWeaponReload);
    this.hud.ammoPipsTap.addEventListener('click', onTapWeaponReload);

    this.hud.resumeBtn.addEventListener('click', () => {
      this.audio.unlock();
      this.setPhase('playing');
    });

    this.hud.pauseRestartBtn.addEventListener('click', () => {
      this.audio.unlock();
      this.restartCurrentSeed();
      this.startPlaying();
    });

    this.hud.pauseFinishHotlapBtn?.addEventListener('click', () => {
      this.audio.unlock();
      this.hud.pauseFinishHotlapBtn?.blur();
      if (this.worldReady && this.world.path.infiniteLaps) {
        if (this.isSplitScreen) {
          this.finishMultiPlayerRun();
        } else if (this.physics.lapTimes.length > 0) {
          this.finishRun(true);
        } else {
          this.setPhase('title');
          this.hud.showToast('HOT LAP SESSION ENDED (0 COMPLETED LAPS)');
        }
      }
    });

    this.hud.pauseMenuBtn.addEventListener('click', () => {
      this.audio.unlock();
      this.setPhase('title');
    });

    this.hud.retrySeedBtn.addEventListener('click', () => {
      this.audio.unlock();
      this.restartCurrentSeed();
      this.startPlaying(true);
    });

    this.hud.newCanyonBtn.addEventListener('click', () => {
      this.audio.unlock();
      this.requestSeedWorldAsync(generateRandomSeedString(), () => this.startPlaying(true));
    });

    // Local 1–4 Player Split-Screen Controls & Options
    for (const pill of this.hud.playerModePills) {
      pill.addEventListener('click', () => {
        pill.blur();
        const parsed = parseInt(pill.dataset.players ?? '1', 10);
        const count = (parsed >= 1 && parsed <= MAX_PLAYERS ? parsed : 1) as PlayerCount;
        this.setPlayerCount(count);
      });
    }
    for (const pill of this.hud.pvpCollidePills) {
      pill.addEventListener('click', () => {
        pill.blur();
        this.setPvpCollide(pill.dataset.pvpCollide !== 'off');
      });
    }
    for (const pill of this.hud.pvpShootPills) {
      pill.addEventListener('click', () => {
        pill.blur();
        this.setPvpShoot(pill.dataset.pvpShoot !== 'off');
      });
    }
    for (const pill of this.hud.splitLayoutPills) {
      pill.addEventListener('click', () => {
        pill.blur();
        const layout: SplitLayout = pill.dataset.splitLayout === 'stack' ? 'stack' : 'side';
        this.setSplitLayout(layout);
      });
    }
    this.hud.splitMuteBtn?.addEventListener('click', () => {
      this.audio.unlock();
      this.hud.splitMuteBtn?.blur();
      this.toggleMuteSaved();
    });
    this.hud.splitPauseBtn?.addEventListener('click', () => {
      this.audio.unlock();
      this.hud.splitPauseBtn?.blur();
      if (this.phase === 'playing') this.setPhase('paused');
      else if (this.phase === 'paused') this.setPhase('playing');
    });
    this.hud.titleControlsBtn?.addEventListener('click', () => {
      this.hud.titleControlsBtn?.blur();
      this.controlsModal.open(0);
    });
    this.hud.pauseControlsBtn?.addEventListener('click', () => {
      this.hud.pauseControlsBtn?.blur();
      this.controlsModal.open(0);
    });
  }

  private persistGraphicsStorage(): void {
    try {
      window.localStorage.setItem(
        GRAPHICS_STORAGE_KEY,
        JSON.stringify({
          motionBlurPct: this.motionBlurPct,
          depthBlurPct: this.depthBlurPct,
          ...this.graphicsSettings,
        })
      );
    } catch {
      // ignore storage errors
    }
  }

  private setControlSensitivity(pct: number, persist = true): void {
    this.controlSensitivityPct = THREE.MathUtils.clamp(Math.round(pct / 5) * 5, 25, 200);
    this.input.controlSensitivity = this.controlSensitivityPct / 100;
    this.hud.setControlSensitivityUI(this.controlSensitivityPct);
    if (persist) {
      try {
        window.localStorage.setItem(CONTROL_SENSITIVITY_KEY, String(this.controlSensitivityPct));
      } catch {
        // ignore storage errors
      }
    }
  }

  private applyBlurSettings(motionPct: number, depthPct: number, persist = true): void {
    this.motionBlurPct = THREE.MathUtils.clamp(Math.round(motionPct), 0, 200);
    this.depthBlurPct = THREE.MathUtils.clamp(Math.round(depthPct), 0, 200);
    this.hud.setBlurSettingsUI(this.motionBlurPct, this.depthBlurPct);
    this.post?.setBlurSettings(this.motionBlurPct / 100, this.depthBlurPct / 100);
    if (persist) this.persistGraphicsStorage();
  }

  private syncSceneTextureAnisotropy(): void {
    if (this.isSoftware || this.isMobileLite || this.adaptiveFastMode || !this.renderer) return;
    const hwMax = Math.max(1, this.renderer.capabilities.getMaxAnisotropy());
    const q = this.graphicsSettings.textures;
    const target = q === 'ultra' ? Math.min(16, hwMax) : q === 'high' ? Math.min(8, hwMax) : Math.min(4, hwMax);
    const seen = new Set<THREE.Texture>();
    const bump = (tex: THREE.Texture | null | undefined) => {
      if (!tex || seen.has(tex)) return;
      seen.add(tex);
      if (
        tex.generateMipmaps &&
        (tex.minFilter === THREE.LinearMipmapLinearFilter || tex.minFilter === THREE.LinearMipmapNearestFilter) &&
        tex.anisotropy !== target
      ) {
        tex.anisotropy = target;
        tex.needsUpdate = true;
      }
    };
    this.scene.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (!m) continue;
        const std = m as THREE.MeshStandardMaterial;
        bump(std.map);
        bump(std.normalMap);
        bump(std.roughnessMap);
        bump(std.bumpMap);
        bump(std.metalnessMap);
        bump(std.aoMap);
      }
    });
  }

  private applyGraphicsSettings(next: GraphicsSettings, persist = true): void {
    const prev = this.graphicsSettings;
    const visualChanged =
      prev.textures !== next.textures ||
      prev.gtao !== next.gtao ||
      prev.ssgi !== next.ssgi ||
      prev.liveClouds !== next.liveClouds ||
      prev.volumetricFog !== next.volumetricFog ||
      prev.reflections !== next.reflections ||
      prev.shadows !== next.shadows ||
      prev.taa !== next.taa;

    this.graphicsSettings = { ...next };
    this.hud.setGraphicsSettingsUI(this.graphicsSettings);
    if (visualChanged || prev.dynamicRes !== next.dynamicRes) this.fastModeFallback.settle(performance.now());

    // Fast mode keeps its cut-down shadows, filtering & sharpness until a reload; the choice is still saved for then
    if (!this.isSoftware && !this.isMobileLite && !this.adaptiveFastMode && this.engineReady) {
      this.post.setGraphicsSettings(this.graphicsSettings);
      this.syncSkyClouds();
      this.skyRig.setShadowQuality(this.graphicsSettings.shadows, this.shaderUniforms);
      this.rockTextures.setTextureQuality(this.graphicsSettings.textures);
      setCanyonTextureSharpness(this.shaderUniforms, this.graphicsSettings.textures);
      if (prev.textures !== next.textures) {
        this.syncSceneTextureAnisotropy();
      }

      let scaleChanged = false;
      if (this.dynamicResolution) {
        if (prev.dynamicRes !== next.dynamicRes) {
          scaleChanged = this.dynamicResolution.setEnabled(next.dynamicRes) || scaleChanged;
        }
        if (visualChanged) {
          // Immediately restore 100% scale so turning off heavy passes regains native sharpness right away
          scaleChanged = this.dynamicResolution.reset(performance.now(), 2500) || scaleChanged;
        }
      }
      if (scaleChanged) {
        this.handleResize();
      }
      this.hud.setRenderScaleUI(this.dynamicResolution?.scale ?? 1, this.graphicsSettings.dynamicRes);
    }

    if (persist) this.persistGraphicsStorage();
  }

  /** Mutators in force for this run: none in split-screen or the glider. */
  private activeMutators(): MutatorId[] {
    if (this.isSplitScreen || this.isGliderMode) return [];
    // Today's canyon comes with today's twist, whatever the player switched on
    return this.isDailyCanyon(new Date()) ? [dailyMutator(this.seed)] : this.mutators;
  }

  /** The daily canyon as everyone rides it: today's seed, route and style, with the weather and light the seed deals. */
  private isDailyCanyon(now: Date): boolean {
    const defaultEnv =
      (!this.customOptions.biome || this.customOptions.biome === 'auto') &&
      (!this.customOptions.timeOfDay || this.customOptions.timeOfDay === 'auto') &&
      (!this.customOptions.weather || this.customOptions.weather === 'auto');
    const styleIsDefault =
      this.route === 'circuit'
        ? this.circuitArchetype === 'auto' && this.circuitMode === 'race'
        : this.route === 'glider' || this.linearArchetype === 'auto';
    return this.route === dailyRoute(now) && styleIsDefault && this.seed === dailySeed(now) && defaultEnv;
  }

  /** Pacifist counts as enemies off, without touching the player's own enemies switch. */
  private enemiesOn(): boolean {
    return this.enemiesEnabled && !this.pacifistRun;
  }

  /** Re-reads whether Pacifist applies; call wherever the seed, mode or mutator picks change before enemies are built. */
  private refreshPacifist(): void {
    this.pacifistRun = this.activeMutators().includes('pacifist');
  }

  /** Re-reads the mutators at the start of a run: clock, gravity and the title card's chips. */
  private syncMutators(): void {
    const active = this.activeMutators();
    this.pacifistRun = active.includes('pacifist');
    this.runMutators = active;
    this.mutGlass = active.includes('glass');
    this.mutTimeAttack = active.includes('timeattack');
    this.timeAttackLeft = TIME_ATTACK_SECONDS;
    this.mutatorBadgeText = '';
    this.mutatorBadgeSecond = -1;
    if (this.physics) this.physics.gravityScale = active.includes('lowgrav') ? LOW_GRAVITY_SCALE : 1;
    this.hud.setMutatorUI(this.mutators, this.isSplitScreen || this.isGliderMode, this.isDailyCanyon(new Date()));
  }

  private toggleMutator(id: MutatorId): void {
    const next = this.mutators.includes(id) ? this.mutators.filter((m) => m !== id) : [...this.mutators, id];
    this.mutators = parseMutators(next.join(','));
    try {
      window.localStorage.setItem(MUTATORS_KEY, JSON.stringify(this.mutators));
    } catch {
      // ignore storage errors
    }
    if (!this.worldReady) {
      this.hud.setMutatorUI(this.mutators);
      return;
    }
    if (id === 'pacifist') {
      this.refreshPacifist();
      this.reloadEncounters();
    }
    this.refreshChallenge();
  }

  /** The banner at the lights going green; the daily's twist is named as such. */
  private announceMutators(): void {
    if (this.runMutators.length === 0 || this.isSplitScreen || this.isGliderMode) return;
    const daily = this.isDailyCanyon(new Date());
    const name = daily ? `DAILY TWIST · ${mutatorSummary(this.runMutators)}` : mutatorSummary(this.runMutators);
    const blurbs = this.runMutators.map((id) => mutatorDef(id).blurb).join(' · ');
    this.hud.showSection(name, `${blurbs} · SCORE ×${scoreMultiplier(this.runMutators).toFixed(2).replace(/0$/, '')}`);
  }

  /** Mutator text for the HUD badge row; the Time Attack clock only rebuilds the string once a second. */
  private mutatorBadge(): string {
    if (this.runMutators.length === 0) return '';
    const left = this.mutTimeAttack ? Math.max(0, Math.ceil(this.timeAttackLeft)) : -2;
    if (left !== this.mutatorBadgeSecond) {
      this.mutatorBadgeSecond = left;
      const parts = this.runMutators.map((id) => mutatorDef(id).label.toUpperCase());
      this.mutatorBadgeText = parts.join(' · ') + (left >= 0 ? ` ${left}S` : '');
    }
    return this.mutatorBadgeText;
  }

  /** Best times, medals & ghosts are kept per canyon, and apart for Assist/Side-guided & Peaceful (no-enemy) runs. */
  private recordKey(): string {
    const forgivingLinear = this.forgivingGaps && (this.route === 'descent' || this.route === 'climb');
    const layout = forgivingLinear ? `${LAYOUT_VERSION}.f${FORGIVING_LAYOUT_REVISION}` : `${LAYOUT_VERSION}`;
    // Glider courses gained boost rings and slalom ribbons (g2), then rings moved out of rock and within reach (g3),
    // then the walls the glider flies past changed (g4: bed-table hero cliffs, talus aprons, fallen blocks),
    // so older records and ghosts do not apply
    return `${layout}${this.route === 'glider' ? '.g4' : ''}|${this.loadedWorldKey}${this.runAssisted ? '|assist' : ''}${this.enemiesEnabled ? '' : '|peaceful'}${mutatorSuffix(this.runMutators)}`;
  }

  private parTime(): number {
    if (this.route === 'glider') {
      return this.world.path.totalLength / GLIDER_PAR_SPEED;
    }
    if (this.world.path.isCircuit) {
      if (this.world.path.infiniteLaps) {
        return this.world.path.totalLength / CIRCUIT_PAR_SPEED;
      }
      return (this.world.path.totalLength * this.world.path.totalLaps) / CIRCUIT_PAR_SPEED;
    }
    return this.world.path.totalLength / (this.route === 'climb' ? CLIMB_PAR_SPEED : PAR_SPEED);
  }

  /** Sets up goals, record and ghost for the canyon that's loaded, and starts the tally over. */
  private refreshChallenge(): void {
    this.syncMutators();
    this.runAssisted = this.assist || (!this.isGliderMode && this.cameraRig.mode === 'side');
    const key = this.recordKey();
    this.goals = chooseGoals(
      this.world.path,
      this.parTime(),
      this.enemiesOn(),
      this.gliderPhysics?.totalRings ?? 0,
      this.gliderPhysics?.ribbonCount ?? 0
    );
    // Sized from the main trail: a rider can't take a high line and the stretch of main trail it bypasses
    const bonus = this.nuggets
      ? nuggetGoal(this.world.path, this.nuggets.collector.spots.filter((n) => n.branch === 'main').length)
      : null;
    if (bonus) this.goals.push(bonus);
    this.nuggets?.collector.reset();
    this.tally = createTally();
    this.prevGoalDone = this.goals.map(() => false);
    this.recorder.reset();
    this.world.ghost.load(loadGhost(key));
    this.showGoals(false);

    const record = getRecord(key);
    this.recordAtStart = record;
    this.ghostLapTime =
      this.world.path.isCircuit && this.world.ghost.hasRecording ? (record?.bestLap ?? Infinity) : Infinity;
    const parts: string[] = [];
    if (record && record.medal !== 'none') parts.push(`${record.medal.toUpperCase()} MEDAL`);
    if (record?.bestTime != null) parts.push(`BEST ${formatTime(record.bestTime)}`);
    if (this.world.path.isCircuit && record?.bestLap != null) {
      parts.push(`BEST LAP ${formatTime(record.bestLap)}`);
    }
    if (record && record.bestScore > 0) parts.push(`${record.bestScore.toLocaleString()} PTS`);
    if (this.isDailyCanyon(new Date()) && this.runMutators.length > 0) {
      parts.unshift(`DAILY TWIST: ${mutatorSummary(this.runMutators)}`);
    }
    this.hud.setRecordLine(parts.join(' · '));
    this.refreshDailyButton();
    this.refreshLiveryPicker();
  }

  private refreshDailyButton(): void {
    const now = new Date();
    const { streak, doneToday, freezes, freezePending } = getDaily(now);
    this.hud.setDailyButton(streak, doneToday, this.dailyTwistLabel(), dailyRoute(now), freezes, freezePending);
  }

  /** Today's twist for the Daily button's tooltip, whatever canyon is showing. */
  private dailyTwistLabel(): string {
    return this.isSplitScreen || this.route === 'glider' ? '' : mutatorDef(dailyMutator(dailySeed(new Date()))).label;
  }

  private attachNuggets(path: CanyonPath): void {
    if (this.isGliderMode || path.isGlider) return;
    this.nuggets = new GoldNuggetRig(path);
    this.scene.add(this.nuggets.mesh);
  }

  /** Picks up the nuggets this rider has just passed through and pays them out as callouts. */
  private collectNuggets(player: number, physics: BikePhysics, tricks: TrickSystem): void {
    const nuggets = this.nuggets;
    if (!nuggets) return;
    const points = nuggets.collector.collect(player, physics);
    if (points <= 0) return;
    tricks.pushCallout('GOLD NUGGET', points, 'bonus', true);
    if (player === 0 || !this.isSplitScreen) this.audio.playTargetPing(1 + (nuggets.collector.collected[player] % 5));
  }

  private showGoals(celebrate = true): void {
    const views = this.goals.map((goal, idx) => {
      const state = goalState(goal, this.tally);
      if (celebrate && state === 'done' && !this.prevGoalDone[idx]) {
        this.prevGoalDone[idx] = true;
        if (this.phase === 'playing') {
          this.audio.playGoalDone();
          this.hud.showToast(`GOAL COMPLETE · ${goal.text.toUpperCase()}`, 'goal');
        }
      }
      return {
        text: goal.text,
        progress: goal.count(this.tally),
        target: goal.target,
        state,
      };
    });
    this.hud.setGoals(views);
  }

  private createMomentHooks(theme: CanyonTheme): MomentHooks {
    const dustColor = theme.hazeWarmColor.clone().lerp(theme.groundBounceColor, 0.55);
    return {
      announce: (name, caption) => this.hud.showSection(name, caption),
      shake: (amount) => this.cameraRig.addShake(amount),
      tremor: (amount) => this.cameraRig.tremor(amount),
      rumble: (level) => this.audio.setRumble(level),
      hurt: () => {
        this.damageFlash = Math.max(this.damageFlash, 0.7);
        this.cameraRig.addShake(0.5);
        this.audio.playHitDamage();
      },
      thud: (strength) => this.audio.playLandingThud(strength),
      dust: (position, strength) => this.world.encounters.puffAt(position, strength),
      explode: (position, groundY) => {
        this.world.encounters.explodeAt(position, groundY);
        this.audio.playExplosion();
        const nearness = THREE.MathUtils.clamp(1.2 - this.physics.worldPos.distanceTo(position) / 50, 0.2, 1);
        this.cameraRig.addShake(0.6 * nearness);
        this.post.triggerShockwave(position, nearness);
      },
      dustVolume: (volume) => {
        this.post.setDust(volume, dustColor);
        if (!this.isMobileLite) return;
        // Phones skip the post pass, so thicken the haze instead while inside the cloud
        const into = volume ? this.physics.worldPos.dot(volume.axis) - volume.front : -1;
        const inside = volume ? THREE.MathUtils.smoothstep(into, -40, 20) * (1 - THREE.MathUtils.smoothstep(into, volume.depth - 30, volume.depth + 10)) : 0;
        this.shaderUniforms.uHazeDensity.value = theme.hazeDensity + inside * 0.02;
      },
      bonus: (label, points) => {
        this.tricks.pushCallout(label, points, 'bonus', true);
        this.audio.playTrickChime(this.tricks.multiplier);
      },
    };
  }

  /** An on/off setting: the page address wins, then what was picked last time, then `fallback`. */
  private loadSwitch(key: string, fromUrl: string | null, fallback: boolean): boolean {
    if (fromUrl) return ['on', 'true', '1'].includes(fromUrl.toLowerCase());
    try {
      const saved = window.localStorage.getItem(key);
      return saved === null ? fallback : saved === 'on';
    } catch {
      return fallback;
    }
  }

  private saveSwitch(key: string, enabled: boolean): void {
    try {
      window.localStorage.setItem(key, enabled ? 'on' : 'off');
    } catch {
      // ignore storage errors
    }
  }

  private getStartGridPos(playerIndex: number, count: PlayerCount): { s: number; d: number } {
    if (count <= 1) return { s: 16, d: 0 };
    if (count === 2) {
      return { s: 16, d: playerIndex === 0 ? -1.25 : 1.25 };
    }
    if (count === 3) {
      if (playerIndex === 0) return { s: 18.8, d: -1.25 };
      if (playerIndex === 1) return { s: 18.8, d: 1.25 };
      return { s: 15.0, d: 0 };
    }
    // 4-player staggered 2x2 starting grid
    if (playerIndex === 0) return { s: 18.8, d: -1.25 };
    if (playerIndex === 1) return { s: 18.8, d: 1.25 };
    if (playerIndex === 2) return { s: 15.0, d: -1.25 };
    return { s: 15.0, d: 1.25 };
  }

  private ensureSplitPlayerResources(): void {
    if (!this.engineReady) return;
    const neededExtras = Math.max(0, this.playerCount - 1);
    let created = false;
    for (let i = 0; i < neededExtras; i++) {
      const ep = this.extraPlayers[i];
      if (!ep.bike || !ep.combat || !ep.input) created = true;
      if (!ep.bike) {
        ep.bike = new DirtBike(PLAYER_BIKE_LIVERIES[ep.playerIndex]);
        ep.bike.bindMacroLighting(this.shaderUniforms);
        ep.bike.root.visible = false;
        this.scene.add(ep.bike.root);
      }
      if (!ep.combat) {
        ep.combat = new PistolCombat(this.scene);
      }
      if (!ep.input) {
        ep.input = this.input.getPlayerView(ep.playerIndex);
      }
    }
    if (!this.p1Input) {
      this.p1Input = this.input.getPlayerView(0);
      created = true;
    }
    if (this.isSplitScreen && !this.splitRenderer) {
      created = true;
      this.splitRenderer = new SplitScreenRenderer(
        this.renderer,
        this.scene,
        this.isSoftware,
        this.isMobileLite
      );
      this.splitRenderer.resize(
        window.innerWidth,
        Math.max(1, window.innerHeight),
        this.renderPixelRatio(),
        this.playerCount as SplitPlayerCount,
        this.splitLayout
      );
    }
    // Runs every frame in split-screen: only re-lay the panes when something changed
    if (
      created ||
      this.splitVpW !== window.innerWidth ||
      this.splitVpH !== Math.max(1, window.innerHeight) ||
      this.splitVpCount !== this.playerCount ||
      this.splitVpLayout !== this.splitLayout
    ) {
      this.syncSplitViewports();
    }
  }

  private initSplitPlayersOnCurrentWorld(): void {
    if (!this.world || !this.engineReady || !this.isSplitScreen) return;
    this.ensureSplitPlayerResources();
    const p1Start = this.getStartGridPos(0, this.playerCount);
    this.physics.resetToStart(p1Start.d, p1Start.s);
    this.bike.root.position.copy(this.physics.renderPos);
    this.bike.root.quaternion.copy(this.physics.renderQuat);

    const needsNewPhysics = this.splitPhysicsPath !== this.world.path;
    for (let i = 0; i < this.extraPlayers.length; i++) {
      const ep = this.extraPlayers[i];
      const active = ep.playerIndex < this.playerCount;
      if (active) {
        if (!ep.physics || needsNewPhysics) {
          ep.physics = new BikePhysics(
            this.world.path,
            ep.tricks,
            this.world.worldGeo.sampleTerrainSurface
          );
        }
        ep.physics.assist = this.assist;
        ep.physics.autoThrottle = this.autoThrottlePref;
        const pos = this.getStartGridPos(ep.playerIndex, this.playerCount);
        ep.physics.resetToStart(pos.d, pos.s);
        ep.tricks.resetRun();
        ep.combat?.reset();
        if (ep.bike) {
          ep.bike.root.visible = true;
          ep.bike.root.position.copy(ep.physics.renderPos);
          ep.bike.root.quaternion.copy(ep.physics.renderQuat);
        }
        ep.cameraRig.setMode(this.cameraRig.mode);
        ep.cameraRig.reset(ep.physics, this.world.path);
      } else {
        if (needsNewPhysics) ep.physics = null;
        if (ep.bike) ep.bike.root.visible = false;
      }
    }
    this.splitPhysicsPath = this.world.path;
    this.resetSplitMatchState();
  }

  private getActiveSplitSlots(): ActiveSplitSlot[] | null {
    if (!this.isSplitScreen || !this.p1Input) return null;
    // Slots are rebuilt only when the rider set changes; they are read twice a frame.
    const cache = this.splitSlotCache;
    let fresh = cache.length === this.playerCount && cache[0].input === this.p1Input;
    for (let i = 0; fresh && i < this.playerCount - 1; i++) {
      const ep = this.extraPlayers[i];
      const sl = cache[i + 1];
      fresh = sl.bike === ep.bike && sl.physics === ep.physics && sl.combat === ep.combat && sl.input === ep.input;
    }
    if (fresh) return cache;
    const slots: ActiveSplitSlot[] = [
      {
        idx: 0,
        bike: this.bike,
        physics: this.physics,
        tricks: this.tricks,
        combat: this.combat,
        cameraRig: this.cameraRig,
        autoAim: this.autoAim,
        input: this.p1Input,
        vel: this.tmpPlayerVel,
        muzzlePos: this.tmpMuzzlePos,
        sidePlane: this.tmpSidePlane,
        shootTarget: this.splitShootTargets[0],
        getDamageFlash: () => this.damageFlash,
        setDamageFlash: (v) => {
          this.damageFlash = v;
        },
        getSpinoutFlash: () => this.spinoutFlash1,
        setSpinoutFlash: (v) => {
          this.spinoutFlash1 = v;
        },
        getPrevAutoAimLocked: () => this.prevAutoAimLocked,
        setPrevAutoAimLocked: (v) => {
          this.prevAutoAimLocked = v;
        },
      },
    ];
    for (let i = 0; i < this.playerCount - 1; i++) {
      const ep = this.extraPlayers[i];
      if (!ep.bike || !ep.physics || !ep.combat || !ep.input) return null;
      slots.push({
        idx: ep.playerIndex,
        bike: ep.bike,
        physics: ep.physics,
        tricks: ep.tricks,
        combat: ep.combat,
        cameraRig: ep.cameraRig,
        autoAim: ep.autoAim,
        input: ep.input,
        vel: ep.vel,
        muzzlePos: ep.muzzlePos,
        sidePlane: ep.sidePlane,
        shootTarget: this.splitShootTargets[ep.playerIndex],
        getDamageFlash: () => ep.damageFlash,
        setDamageFlash: (v) => {
          ep.damageFlash = v;
        },
        getSpinoutFlash: () => ep.spinoutFlash,
        setSpinoutFlash: (v) => {
          ep.spinoutFlash = v;
        },
        getPrevAutoAimLocked: () => ep.prevAutoAimLocked,
        setPrevAutoAimLocked: (v) => {
          ep.prevAutoAimLocked = v;
        },
      });
    }
    this.splitSlotCache = slots;
    return slots;
  }

  /** Per-pane state set just before split-screen pane `slotIdx` renders. */
  private beforeSplitPane(slotIdx: number): void {
    const slots = this.splitSlotCache;
    const slot = slots[slotIdx];
    if (!slot || !this.world) return;
    for (let j = 0; j < slots.length; j++) {
      slots[j].bike.setFirstPersonView(j === slotIdx && slot.cameraRig.mode === 'first');
    }
    this.world.worldGeo.updateVisibility(slot.physics.s, slot.physics.renderPos);
    this.world.worldGeo.setRoofsVisible(slot.cameraRig.mode === 'third' || slot.cameraRig.mode === 'first');
    this.world.props.updateVisibility(slot.physics.s, slot.physics.renderPos);
    this.skyRig.update(slot.physics.renderPos, slot.physics.renderForwardDir, this.elapsed);
    // Each pane sits under its own rider's cloud; the sun light is shared, so set it per pane.
    this.updateCloudLighting(slot.physics.renderPos);
    // Rain, snow and dust boxes wrap around a camera, so each pane needs its own.
    this.world.atmosphere.follow(
      slot.cameraRig.camera.position,
      this.world.path.tunnelCover(slot.physics.s, slot.physics.branch)
    );
  }

  /**
   * The live cloud ray-march runs only on the full 1P path; fast mode and split-screen (every pane, no TAA)
   * use the baked sky. Its per-frame dither moves only when the TAA pass is there to resolve it.
   */
  private syncSkyClouds(): void {
    const fullPath = !this.adaptiveFastMode && !this.isSplitScreen;
    this.skyRig.setLiveVolumetricClouds(this.graphicsSettings.liveClouds && fullPath);
    this.skyRig.setTemporalJitter(fullPath && this.graphicsSettings.taa && !this.isSoftware && !this.isMobileLite);
  }

  private releaseSplitRenderer(): void {
    this.splitRenderer?.dispose();
    this.splitRenderer = null;
  }

  private syncSplitViewports(): void {
    if (!this.isSplitScreen) return;
    const count = this.playerCount as SplitPlayerCount;
    this.splitVpW = window.innerWidth;
    this.splitVpH = Math.max(1, window.innerHeight);
    this.splitVpCount = count;
    this.splitVpLayout = this.splitLayout;
    const vps = SplitScreenRenderer.getCssViewports(this.splitVpW, this.splitVpH, count, this.splitLayout);
    this.splitCssVps = vps;
    if (vps[0]) this.p1Input?.setViewport(vps[0]);
    for (let i = 0; i < this.extraPlayers.length; i++) {
      const vp = vps[i + 1];
      if (vp) this.extraPlayers[i].input?.setViewport(vp);
    }
    this.splitRenderer?.resize(
      window.innerWidth,
      Math.max(1, window.innerHeight),
      this.renderPixelRatio(),
      count,
      this.splitLayout
    );
  }

  private resetSplitMatchState(): void {
    this.pvpSpinoutsScored = [0, 0, 0, 0];
    this.splitFinishTimes = [null, null, null, null];
    this.splitWipedOut = [false, false, false, false];
    this.splitHighestLap = 1;
    this.slipstreamCalloutAt.fill(-99);
    this.pvpFinishCountdown = null;
    this.bikeBumpCooldown = 0;
    this.spinoutFlash1 = 0;
    for (const ep of this.extraPlayers) {
      ep.damageFlash = 0;
      ep.spinoutFlash = 0;
      ep.prevAutoAimLocked = false;
    }
  }

  private setPlayerCount(count: PlayerCount): void {
    if (this.playerCount === count) return;
    const wasSplit = this.isSplitScreen;
    this.playerCount = count;
    this.splitSeriesWins.fill(0);
    this.splitSeriesRounds = 0;
    this.input.activePlayerCount = count;
    try {
      window.localStorage.setItem(PLAYER_COUNT_KEY, String(count));
    } catch {
      // ignore storage errors
    }
    this.saveSwitch(TWO_PLAYER_KEY, count > 1);

    if (count > 1 && this.route === 'glider') {
      this.route = 'descent';
      this.hud.setRouteUI('descent');
      this.touchControls.setGliderMode(false);
      this.hud.showToast(`${count}P SPLIT SCREEN USES DIRT BIKES · RIM TO RIVER`);
      if (this.engineReady) {
        this.requestSeedWorldAsync(this.seed);
      }
    }

    // Default Auto-Aim ON when entering split-screen so keyboard players can shoot outlaws & rivals effortlessly
    if (!wasSplit && count > 1 && !this.autoAim.enabled) {
      this.setAutoAim(true);
    }
    this.hud.setSplitScreenUI(this.playerCount, this.pvpCollide, this.pvpShoot, this.splitLayout);
    if (count === 1) this.releaseSplitRenderer();
    if (this.engineReady) this.syncSkyClouds();
    // Split-screen P1 rides the fixed orange; back in solo the chosen livery returns
    this.applyBikeLivery();

    if (this.worldReady && this.engineReady && !this.isGliderMode) {
      if (count > 1) {
        this.initSplitPlayersOnCurrentWorld();
      } else {
        this.physics.resetToStart(0, 16);
        this.bike.root.position.copy(this.physics.renderPos);
        this.bike.root.quaternion.copy(this.physics.renderQuat);
        for (const ep of this.extraPlayers) {
          if (ep.bike) ep.bike.root.visible = false;
        }
        this.cameraRig.camera.aspect = window.innerWidth / Math.max(1, window.innerHeight);
        this.cameraRig.camera.updateProjectionMatrix();
      }
      this.hud.setPhase(this.phase);
    }
  }

  private setPvpCollide(enabled: boolean): void {
    this.pvpCollide = enabled;
    this.saveSwitch(PVP_COLLIDE_KEY, enabled);
    this.hud.setSplitScreenUI(this.playerCount, this.pvpCollide, this.pvpShoot, this.splitLayout);
  }

  private setPvpShoot(enabled: boolean): void {
    this.pvpShoot = enabled;
    this.saveSwitch(PVP_SHOOT_KEY, enabled);
    this.hud.setSplitScreenUI(this.playerCount, this.pvpCollide, this.pvpShoot, this.splitLayout);
  }

  private setSplitLayout(layout: SplitLayout): void {
    this.splitLayout = layout;
    try {
      window.localStorage.setItem(SPLIT_LAYOUT_KEY, layout);
    } catch {
      // ignore storage errors
    }
    this.hud.setSplitScreenUI(this.playerCount, this.pvpCollide, this.pvpShoot, this.splitLayout);
    this.syncSplitViewports();
    this.applyBikeLivery();
  }

  private changeRoute(route: Route, onReady?: () => void): void {
    if (route === 'glider' && this.isSplitScreen) {
      this.playerCount = 1;
      this.input.activePlayerCount = 1;
      try {
        window.localStorage.setItem(PLAYER_COUNT_KEY, '1');
      } catch {
        // ignore storage errors
      }
      this.saveSwitch(TWO_PLAYER_KEY, false);
      this.splitSeriesWins.fill(0);
      this.splitSeriesRounds = 0;
      this.hud.setSplitScreenUI(1, this.pvpCollide, this.pvpShoot, this.splitLayout);
      for (const ep of this.extraPlayers) {
        if (ep.bike) ep.bike.root.visible = false;
      }
      this.releaseSplitRenderer();
      if (this.engineReady) this.syncSkyClouds();
      this.applyBikeLivery();
    }
    this.route = route;
    this.hud.setRouteUI(route);
    this.touchControls.setGliderMode(route === 'glider');
    this.requestSeedWorldAsync(this.seed, onReady);
  }

  private setCircuitMode(mode: CircuitMode): void {
    if (this.circuitMode === mode) return;
    this.circuitMode = mode;
    this.hud.setCircuitModeUI(mode);
    this.saveSwitch(CIRCUIT_MODE_KEY, mode === 'hotlap');
    if (this.route === 'circuit') {
      const targetSeed = this.hud.seedInput.value.trim().toUpperCase() || this.seed;
      this.requestSeedWorldAsync(targetSeed);
    }
  }

  private setForgivingGaps(enabled: boolean): void {
    if (this.forgivingGaps === enabled) return;
    this.forgivingGaps = enabled;
    this.hud.setForgivingGapsUI(enabled);
    this.saveSwitch(FORGIVING_GAPS_KEY, enabled);
    if (this.route !== 'glider') {
      const targetSeed = this.hud.seedInput.value.trim().toUpperCase() || this.seed;
      const wasPaused = this.phase === 'paused';
      this.requestSeedWorldAsync(targetSeed, wasPaused ? () => this.startPlaying() : undefined);
    }
  }

  private setAutoAim(enabled: boolean): void {
    this.autoAim.enabled = enabled;
    this.autoAim.reset();
    this.prevAutoAimLocked = false;
    for (const ep of this.extraPlayers) {
      ep.autoAim.enabled = enabled;
      ep.autoAim.reset();
      ep.prevAutoAimLocked = false;
    }
    this.hud.setAutoAimUI(enabled);
    this.saveSwitch(AUTO_AIM_KEY, enabled);
    this.applyTouchOptions();
  }

  private setAutoGas(enabled: boolean): void {
    this.autoThrottlePref = enabled;
    this.input.autoThrottle = enabled;
    if (this.physics) this.physics.autoThrottle = enabled;
    for (const ep of this.extraPlayers) {
      if (ep.physics) ep.physics.autoThrottle = enabled;
    }
    this.hud.setAutoGasUI(enabled);
    this.saveSwitch(AUTO_GAS_KEY, enabled);
  }

  /** Pushes the touch options to the on-screen controls and the menu pills. */
  private applyTouchOptions(): void {
    this.touchControls.setOptions({
      steerStyle: this.touchSteerStyle,
      swapSides: this.touchSwapSides,
      // Auto fire shoots on an auto-aim lock, so without auto-aim there is nothing for it to shoot at
      autoFire: this.touchAutoFire && this.autoAim.enabled,
    });
    this.hud.setTouchOptionsUI(this.touchSteerStyle, this.touchLineHold, this.touchAutoFire, this.touchSwapSides);
  }

  private setTouchSteerStyle(style: TouchSteerStyle): void {
    this.touchSteerStyle = style;
    try {
      window.localStorage.setItem(TOUCH_STEER_KEY, style);
    } catch {
      // ignore storage errors
    }
    this.applyTouchOptions();
    // Still inside the tap that chose it, which is the only place iOS will grant the motion sensor
    this.touchControls.armTilt();
  }

  private setAutoTricks(enabled: boolean): void {
    this.autoTricks = enabled;
    this.tricks.autoTricks = enabled;
    this.touchControls.setAutoTricks(enabled);
    for (const ep of this.extraPlayers) {
      ep.tricks.autoTricks = enabled;
    }
    this.hud.setAutoTricksUI(enabled);
    this.saveSwitch(AUTO_TRICKS_KEY, enabled);
  }

  private setAssist(enabled: boolean): void {
    this.assist = enabled;
    this.hud.setAssistUI(enabled);
    if (this.physics) this.physics.assist = enabled;
    for (const ep of this.extraPlayers) {
      if (ep.physics) ep.physics.assist = enabled;
    }
    if (this.gliderPhysics) this.gliderPhysics.assist = enabled;
    this.runAssisted ||= enabled;
    if (this.worldReady && this.phase === 'title') this.refreshChallenge();
    this.saveSwitch(ASSIST_KEY, enabled);
  }

  private reloadEncounters(): void {
    if (!this.world) return;
    // Riders from a running chase are registered with the old encounters
    this.world.moments.reset();
    this.scene.remove(this.world.encounters.group);
    this.world.encounters.dispose();
    // Split-screen and route changes switch Pacifist on or off without a world load
    this.refreshPacifist();
    const encounters = new EncounterManager(
      this.world.path,
      this.shaderUniforms,
      this.tricks,
      this.enemiesOn()
    );
    encounters.onBarricadeBreach = (id, breachTricks, ownerPlayerIdx) => {
      this.world?.worldGeo.setBarricadeBreached(id, true);
      if (this.playerCount > 1) {
        const slots = this.getActiveSplitSlots();
        if (slots) {
          const owner =
            (ownerPlayerIdx !== undefined ? slots.find((s) => s.idx === ownerPlayerIdx) : undefined) ??
            slots.find((s) => s.tricks === breachTricks);
          owner?.physics.grantOverdrive(2.6, 2.8);
        }
      } else {
        this.physics?.grantOverdrive(2.6, 2.8);
      }
    };
    this.world.encounters = encounters;
    this.scene.add(encounters.group);
  }

  private restartCurrentSeed(): void {
    this.resumeLoopIfHalted();
    const expectedKey = this.computeWorldKey(this.seed);
    if (!this.world || this.loadedWorldKey !== expectedKey) {
      // A synchronous rebuild replaces any world load still in flight, so that load must not land on top of it
      this.loadGeneration++;
      this.activeTerrainReqId = 0;
      this.pendingTerrainDoneCb = null;
      this.loadSeedWorld(this.seed);
      return;
    }
    // Fast (<3ms) run reset: static terrain, DEM shadows, bridges, river, props & obstacle BVH are immutable!
    this.world.path.resetCollapsedBridges();
    this.world.path.breachedBarricades.clear();
    this.world.worldGeo.resetBarricades();
    this.world.worldGeo.setLapMutationState(1);
    this.shaderUniforms.uHazeDensity.value = this.currentTheme.hazeDensity;
    this.lapMutationBadge = null;
    this.lapBestTime = Infinity;
    this.bestLapGhostSamples = null;
    this.bestLapGhostEncoded = null;
    this.reloadEncounters();
    const p1Start = this.getStartGridPos(0, this.playerCount);
    this.physics.resetToStart(p1Start.d, p1Start.s);
    if (this.isSplitScreen && !this.isGliderMode) {
      this.initSplitPlayersOnCurrentWorld();
    } else {
      for (const ep of this.extraPlayers) {
        if (ep.bike) ep.bike.root.visible = false;
      }
    }
    if (this.isGliderMode && this.gliderPhysics) {
      this.gliderPhysics.resetToStart();
    }
    this.applyDevStartOffset();
    this.tricks.resetRun();
    this.combat.reset();
    this.runTime = 0;
    this.physicsAccum = 0;
    this.damageFlash = 0;
    this.spinoutFlash1 = 0;
    for (const ep of this.extraPlayers) {
      ep.tricks.resetRun();
      ep.combat?.reset();
      ep.damageFlash = 0;
      ep.spinoutFlash = 0;
    }
    this.hud.clearCallouts();
    this.hud.clearSplitCallouts();
    this.hud.hideSection();
    this.refreshChallenge();

    if (this.isGliderMode && this.gliderPhysics) {
      this.bike.root.visible = false;
      for (const ep of this.extraPlayers) if (ep.bike) ep.bike.root.visible = false;
      this.glider.root.visible = true;
      this.glider.trailGroup.visible = true;
      this.glider.root.position.copy(this.gliderPhysics.renderPos);
      this.glider.root.quaternion.copy(this.gliderPhysics.renderQuat);
      this.glider.resetTrails();
      this.world.worldGeo.updateVisibility(this.gliderPhysics.s, this.gliderPhysics.renderPos);
      this.world.props.updateVisibility(this.gliderPhysics.s, this.gliderPhysics.renderPos);
      this.world.gliderCourse?.update(this.elapsed, this.gliderPhysics.s);
      this.cameraRig.resetGlider(this.gliderPhysics, this.glider);
    } else {
      this.bike.root.visible = true;
      this.glider.root.visible = false;
      this.glider.trailGroup.visible = false;
      this.bike.root.position.copy(this.physics.renderPos);
      this.bike.root.quaternion.copy(this.physics.renderQuat);
      for (const ep of this.extraPlayers) {
        if (this.isSplitScreen && ep.playerIndex < this.playerCount && ep.bike && ep.physics) {
          ep.bike.root.visible = true;
          ep.bike.root.position.copy(ep.physics.renderPos);
          ep.bike.root.quaternion.copy(ep.physics.renderQuat);
          ep.cameraRig.reset(ep.physics, this.world.path);
        } else if (ep.bike) {
          ep.bike.root.visible = false;
        }
      }
      this.world.worldGeo.updateVisibility(this.physics.s, this.physics.renderPos);
      this.world.props.updateVisibility(this.physics.s, this.physics.renderPos);
      this.cameraRig.reset(this.physics, this.world.path);
    }
    this.post.resetTemporal();
    this.world.encounters.prewarm(this.renderer, this.cameraRig.camera, this.scene);
  }

  private applyDevStartOffset(): void {
    if (!import.meta.env.DEV || !this.world || !this.physics) return;
    const params = new URLSearchParams(window.location.search);
    const lapParam = params.get('lap');
    if (lapParam !== null && this.world.path.isCircuit) {
      const maxLap = this.world.path.infiniteLaps ? 999 : this.world.path.totalLaps;
      const lapVal = THREE.MathUtils.clamp(parseInt(lapParam, 10) || 1, 1, maxLap);
      this.physics.lap = lapVal;
      this.world.worldGeo.setLapMutationState(lapVal);
      if (lapVal >= 2) this.lapMutationBadge = 'LAP 2 · ROCKFALL & GHOST';
      if (lapVal >= 3) {
        this.lapMutationBadge = this.world.path.infiniteLaps
          ? 'BRIDGE OUT · ENDLESS'
          : 'FINAL LAP · BRIDGE OUT!';
        this.world.moments.ensureBridgeCollapsedForFinalLap();
      }
    }
    const startS = params.get('startS');
    if (startS === null) return;
    const sVal = parseFloat(startS);
    if (!Number.isNaN(sVal)) {
      if (this.isGliderMode && this.gliderPhysics) {
        this.gliderPhysics.teleportTo(sVal);
      } else {
        const br = params.get('branch') === 'alt' ? 'alt' : 'main';
        const dVal = parseFloat(params.get('d') ?? '0') || 0;
        this.physics.teleportTo(sVal, br, dVal);
      }
    }
  }

  /** `countdown`: a 3-2-1-GO hold for runs begun from START / replay buttons (never for DEV capture hooks). */
  private startPlaying(countdown = false): void {
    this.physicsAccum = 0;
    this.startHold =
      countdown &&
      this.worldReady &&
      this.devShotFreezeAt < 0 &&
      !(import.meta.env.DEV && new URLSearchParams(window.location.search).has('startS'))
        ? START_HOLD_SECONDS
        : 0;
    this.startGoTimer = 0;
    this.lastCountLabel = '';
    if (countdown && this.audio.isMuted && !this.soundHintShown) {
      this.soundHintShown = true;
      this.hud.showToast('SOUND IS OFF · PRESS M FOR SOUND');
    }
    this.resumeLoopIfHalted();
    if (this.worldReady) {
      this.physics.snapInterpolationToCurrent();
      for (const ep of this.extraPlayers) ep.physics?.snapInterpolationToCurrent();
      this.gliderPhysics?.snapInterpolationToCurrent();
      if (this.isGliderMode) this.glider.resetTrails();
    }
    this.input.resetCenterAim();
    this.p1Input?.resetCenterAim();
    this.autoAim.reset();
    for (const ep of this.extraPlayers) {
      ep.input?.resetCenterAim();
      ep.autoAim.reset();
    }
    if (this.isSplitScreen) {
      this.ensureSplitPlayerResources();
      this.syncSplitViewports();
    }
    this.setPhase('playing');
  }

  /**
   * Phones steer with a thumb beside the screen edge, where browsers listen for their own gestures. A spare
   * history entry turns an accidental "back" swipe into a pause, and Android gets the whole screen.
   */
  private enterTouchRide(): void {
    if (!this.input.isTouchActive || this.devShotFreezeAt >= 0) return;
    if (!this.backGuardArmed) {
      try {
        window.history.pushState({ canyonRideGuard: true, [OWN_SEED_STATE]: this.seed }, '');
        this.backGuardArmed = true;
      } catch {
        // ignore history errors (sandboxed frames)
      }
    }
    // iPadOS full screen has its own swipe-down-to-exit, which a steering thumb would keep triggering
    const root = document.documentElement;
    if (
      this.autoFullscreen &&
      /Android/i.test(navigator.userAgent) &&
      document.fullscreenEnabled &&
      !document.fullscreenElement &&
      typeof root.requestFullscreen === 'function'
    ) {
      // Only granted inside a tap (START, RESUME); anywhere else the browser refuses and nothing changes
      root.requestFullscreen({ navigationUI: 'hide' }).catch(() => undefined);
    }
  }

  private setPhase(phase: GamePhase): void {
    this.phase = phase;
    this.input.isPlaying = phase === 'playing';
    this.input.isFreeCam = phase === 'freecam';
    this.hud.setPhase(phase);
    if (phase !== 'playing') {
      this.hud.setCountdown(null);
      this.lastCountLabel = '';
      if (phase !== 'paused') this.startHold = 0;
    }
    if (phase === 'finished' || phase === 'gameover') this.resultsSince = this.elapsed;
    if (phase === 'playing') {
      this.dynamicResolution?.pause(performance.now(), 2000);
    } else if (phase === 'paused' || phase === 'title') {
      this.hud.setRenderScaleUI(this.dynamicResolution?.scale ?? 1, this.graphicsSettings.dynamicRes);
    }
    if (phase === 'title' && this.worldReady) this.refreshChallenge();
    if (phase === 'playing') this.enterTouchRide();
    this.touchControls.setCameraChipAllowed(!this.isSplitScreen);
    this.touchControls.setPhase(phase);
    if (phase !== 'playing') {
      this.audio.updateContinuous(false, 0, false, true, 0);
      this.audio.updateGliderContinuous(false, 0, 0, false, 0, 0);
      this.audio.setRumble(0);
      this.audio.setWeatherBed(0, 0, 0);
      this.audio.cutThunder();
    }
  }

  private parseCameraModeParam(raw: string | null | undefined): CameraMode | null {
    const val = raw?.toLowerCase();
    if (val === 'third' || val === 'side' || val === 'first') return val;
    if (val === 'top' || val === 'above' || val === 'overhead') return 'top';
    return null;
  }

  private toggleMuteSaved(): void {
    const muted = this.audio.toggleMute();
    this.saveSwitch(AUDIO_KEY, !muted);
    this.hud.setMutedUI(muted);
  }

  private loadSavedCameraMode(): CameraMode | null {
    try {
      return this.parseCameraModeParam(window.localStorage.getItem(CAMERA_KEY));
    } catch {
      return null;
    }
  }

  /** Remembers player 1's view for the next visit; the `?shot=` capture hooks must not overwrite it. */
  private saveCameraMode(mode: CameraMode): void {
    if (this.devShotFreezeAt >= 0) return;
    try {
      window.localStorage.setItem(CAMERA_KEY, mode);
    } catch {
      // ignore storage errors
    }
  }

  private setCameraMode(mode: CameraMode): void {
    const next = this.cameraRig.setMode(mode);
    this.saveCameraMode(next);
    if (this.isSplitScreen) {
      for (const ep of this.extraPlayers) ep.cameraRig.setMode(next);
    }
    this.bike?.setFirstPersonView(next === 'first');
    this.glider?.setFirstPersonView(next === 'first');
    this.hud.setCameraModeUI(next);
    if (next === 'side' && !this.isGliderMode) {
      if (this.isRunUnderway()) this.runAssisted = true;
      else if (this.phase === 'title' && this.worldReady) this.refreshChallenge();
    } else if (this.phase === 'title' && this.worldReady) {
      this.refreshChallenge();
    }
  }

  /** A paused run is still the same run: switching to the guided side view there must mark it assisted too. */
  private isRunUnderway(): boolean {
    return this.phase === 'playing' || this.phase === 'paused';
  }

  private toggleCameraMode(): void {
    const mode = this.cameraRig.toggleMode();
    this.saveCameraMode(mode);
    this.bike?.setFirstPersonView(mode === 'first');
    this.glider?.setFirstPersonView(mode === 'first');
    this.hud.setCameraModeUI(mode);
    if (mode === 'side' && !this.isGliderMode && this.isRunUnderway()) this.runAssisted = true;
    else if (this.phase === 'title' && this.worldReady) this.refreshChallenge();
  }

  private togglePlayerCameraMode(playerIndex: PlayerIndex): void {
    if (playerIndex === 0) {
      this.toggleCameraMode();
    } else {
      this.extraPlayers[playerIndex - 1]?.cameraRig.toggleMode();
    }
  }

  private renderPixelRatio(): number {
    if (this.isSoftware || this.adaptiveFastMode) return 1.0;
    const maxPr = this.isMobileLite ? 1.35 : 1.5;
    return Math.min(window.devicePixelRatio || 1, maxPr) * (this.dynamicResolution?.scale ?? 1);
  }

  private handleResize(): void {
    const w = window.innerWidth;
    const h = Math.max(1, window.innerHeight);
    const pr = this.renderPixelRatio();
    this.cameraRig.camera.aspect = w / h;
    this.cameraRig.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(w, h);
    this.post?.resize(w, h, pr);
    this.input.syncAimOnResize();
    this.syncSplitViewports();
  }

  private handleContextRestored(): void {
    if (!this.engineReady) return;
    this.skyRig.rebakeAfterContextRestore(this.renderer, this.scene);
    this.post.resetTemporal();
    // Timer queries belong to the lost context
    this.gpuProfiler = null;
    if (this.dynamicResolution) {
      const enabled = this.dynamicResolution.enabled;
      this.dynamicResolution = new DynamicResolution(this.renderer.getContext() as WebGL2RenderingContext, enabled);
    }
    this.handleResize();
    this.lastFrameMs = performance.now();
    this.fastModeFallback.settle(this.lastFrameMs);
  }

  /** Solo finish / game-over: the title orbit keeps the scene alive behind the card, minus the last frame's effects. */
  private isSoloResults(): boolean {
    return (this.phase === 'finished' || this.phase === 'gameover') && !this.isSplitScreen;
  }

  private loop(nowMs: number): void {
    try {
      // DEV fastForward steps the run itself and renders once when it is done
      if (this.devFastForwarding) return;
      const frameWallMs = nowMs - this.lastFrameMs;
    const rawDt = Math.min(0.05, Math.max(0.001, frameWallMs / 1000));
    this.lastFrameMs = nowMs;
    this.elapsed += rawDt;
    // From the unclamped wall time, so the telemetry can report a frame rate below the 20 fps step clamp
    const instFps = 1000 / Math.max(1, frameWallMs);
    this.fpsAvg = this.fpsAvg * 0.94 + instFps * 0.06;

    // Poll standard HTML5 Gamepad API (if connected) & keep auto-throttle synced across desktop & touch
    this.input.pollGamepad(rawDt);
    this.input.autoThrottle = this.autoThrottlePref;
    if (this.physics) this.physics.autoThrottle = this.autoThrottlePref;
    for (const ep of this.extraPlayers) {
      if (ep.physics) ep.physics.autoThrottle = this.autoThrottlePref;
    }

    if (this.phase === 'title') {
      this.hud.updateControlsSummary(
        this.input.getControlProfile(),
        this.input.getConnectedGamepads().length,
        this.input.getResolvedPadId(0)
      );
    }

    if (this.controlsModal.openState) {
      this.controlsModal.tick();
    } else if (this.input.debugSnapshotJustPressed) {
      if (this.phase === 'debug') {
        this.debugModal.close(false);
      } else {
        this.openDebugSnapshot();
      }
    } else if (this.input.freeCamToggleJustPressed && this.worldReady && !this.isLoadingWorld) {
      if (this.phase === 'freecam') {
        this.exitFreeCam();
      } else if (this.phase === 'debug') {
        this.debugModal.close(false);
        this.enterFreeCam(this.phaseBeforeDebug === 'playing' ? 'playing' : 'paused');
      } else if (this.phase === 'playing' || this.phase === 'paused' || this.phase === 'title') {
        this.enterFreeCam(this.phase);
      }
    } else if (this.phase === 'debug') {
      if (this.input.wasPressed('Escape')) {
        this.debugModal.close(false);
      }
    } else if (this.phase === 'freecam') {
      if (this.input.wasPressed('Escape')) {
        this.exitFreeCam();
      } else {
        if (this.input.wasPressed('KeyR')) {
          this.freeCam.showRoofs = !this.freeCam.showRoofs;
        }
        if (this.input.wasPressed('KeyH')) {
          this.freeCam.hideHud = !this.freeCam.hideHud;
        }
      }
    } else {
      // Global hotkeys (gated by active phase)
      if (this.input.autoAimToggleJustPressed && (this.phase === 'playing' || this.phase === 'title')) {
        this.setAutoAim(!this.autoAim.enabled);
        this.hud.showToast(this.autoAim.enabled ? 'AUTO-AIM ON' : 'AUTO-AIM OFF');
      }
      if (this.input.wasPressed('KeyM')) {
        this.audio.unlock();
        this.toggleMuteSaved();
      }
      if (this.isSplitScreen && this.phase === 'playing') {
        for (let pi = 0; pi < this.playerCount; pi++) {
          if (this.input.wasPlayerCameraTogglePressed(pi as PlayerIndex)) {
            this.togglePlayerCameraMode(pi as PlayerIndex);
          }
        }
      } else if (
        this.input.cameraToggleJustPressed &&
        (this.phase === 'playing' || this.phase === 'title' || this.phase === 'paused')
      ) {
        this.toggleCameraMode();
      }
      if (this.input.pauseJustPressed && !this.isLoadingWorld) {
        if (this.phase === 'playing') this.setPhase('paused');
        else if (this.phase === 'paused') this.setPhase('playing');
        else if (this.phase === 'title' && this.worldReady && this.input.padTitleStartJustPressed) {
          this.hud.startBtn.click();
        } else if (this.phase === 'finished' || this.phase === 'gameover') this.setPhase('title');
      }
      if (
        this.input.quickRestartJustPressed &&
        this.worldReady &&
        !this.isLoadingWorld &&
        (this.phase === 'playing' || this.phase === 'paused' || this.phase === 'finished' || this.phase === 'gameover')
      ) {
        this.audio.unlock();
        this.restartCurrentSeed();
        this.startPlaying();
      }
      if (
        (this.phase === 'finished' || this.phase === 'gameover') &&
        this.worldReady &&
        !this.isLoadingWorld &&
        this.elapsed - this.resultsSince > 0.6 &&
        (this.input.padJumpJustPressed ||
          (document.activeElement === document.body &&
            (this.input.wasPressed('Enter') || this.input.jumpJustPressed)))
      ) {
        this.hud.retrySeedBtn.click();
      }
      if (
        this.phase === 'title' &&
        this.input.wasPressed('Enter') &&
        document.activeElement === document.body
      ) {
        this.hud.startBtn.click();
      }
    }

    let zoomSteps = this.input.consumeWheelDelta();
    if (this.cameraRig.mode === 'top' && (this.phase === 'playing' || this.phase === 'title')) {
      const allowNumpadZoom = this.playerCount < 4;
      if (this.input.isDown('Minus') || (allowNumpadZoom && this.input.isDown('NumpadSubtract'))) {
        zoomSteps += rawDt * 5.5;
      }
      if (this.input.isDown('Equal') || (allowNumpadZoom && this.input.isDown('NumpadAdd'))) {
        zoomSteps -= rawDt * 5.5;
      }
      if (Math.abs(zoomSteps) > 1e-4) {
        this.cameraRig.adjustTopDistance(zoomSteps);
      }
    }

    this.shaderUniforms.uTime.value = this.elapsed;
    this.nuggets?.update(this.elapsed, this.isSplitScreen ? this.playerCount : 1);
    const dynActive = this.phase === 'playing' && this.worldReady;
    this.dynamicResolution?.beginFrame(dynActive);

    if (this.phase === 'playing' && this.worldReady) {
      if (this.startHold > 0 || this.startGoTimer > 0) {
        this.stepStartHold(rawDt);
      } else {
        this.stepPlaying(rawDt);
      }
      if (this.devShotFreezeAt > 0 && this.runTime >= this.devShotFreezeAt) {
        this.devShotFreezeAt = -1;
        this.input.forceThrottle = false;
        this.setPhase('paused');
      }
    } else if (this.phase === 'freecam' && this.worldReady) {
      this.stepFreeCam(rawDt, zoomSteps);
    } else if (this.phase === 'title' || this.isSoloResults()) {
      this.bike.setFirstPersonView(false);
      this.glider.setFirstPersonView(false);
      if (this.worldReady) {
        if (this.isGliderMode && this.gliderPhysics) {
          this.bike.root.visible = false;
          this.glider.root.visible = true;
          this.glider.trailGroup.visible = true;
          this.glider.updateVisuals(rawDt, 14, 0, 0, 1.0, false, false, 0);
          this.cameraRig.updateGlider(rawDt, this.elapsed, this.gliderPhysics, this.glider, true);
          this.skyRig.update(this.gliderPhysics.renderPos, this.gliderPhysics.renderForwardDir, this.elapsed);
          this.skyRig.renderFarCascade(
            this.renderer,
            this.scene,
            this.world.worldGeo.group,
            this.gliderPhysics.worldPos,
            this.gliderPhysics.forwardDir,
            this.shaderUniforms,
            false,
            this.world.props.group
          );
          this.world.gliderCourse?.update(this.elapsed, this.gliderPhysics.s);
          this.world.atmosphere.update(this.cameraRig.camera.position, this.elapsed, 0.2);
          this.world.worldGeo.updateLandmarks(this.elapsed);
          this.updateCloudLighting();
          this.post.setEffects(0, 0, this.gliderPhysics.worldPos, false, rawDt);
        } else {
          this.tmpTitleAim.set(
            this.physics.worldPos.x,
            this.physics.worldPos.y + 1.4,
            this.physics.worldPos.z - 20
          );
          this.bike.updateVisuals(rawDt, 0, 0, 0.12, 0.12, 'none', this.tmpTitleAim);
          for (const ep of this.extraPlayers) {
            if (this.isSplitScreen && ep.playerIndex < this.playerCount && ep.bike && ep.physics) {
              ep.bike.setFirstPersonView(false);
              ep.bike.root.visible = true;
              ep.bike.root.position.copy(ep.physics.renderPos);
              ep.bike.root.quaternion.copy(ep.physics.renderQuat);
              ep.bike.updateVisuals(rawDt, 0, 0, 0.12, 0.12, 'none', this.tmpTitleAim);
            } else if (ep.bike) {
              ep.bike.root.visible = false;
            }
          }
          this.cameraRig.update(rawDt, this.elapsed, this.physics, this.bike, this.world.path, true);
          this.skyRig.update(this.physics.renderPos, this.physics.renderForwardDir, this.elapsed);
          this.skyRig.renderFarCascade(
            this.renderer,
            this.scene,
            this.world.worldGeo.group,
            this.physics.worldPos,
            this.physics.forwardDir,
            this.shaderUniforms,
            false,
            this.world.props.group
          );
          this.world.atmosphere.update(this.cameraRig.camera.position, this.elapsed, 0);
          this.world.worldGeo.updateLandmarks(this.elapsed);
          this.updateCloudLighting();
          this.post.setEffects(0, 0, this.physics.worldPos, false, rawDt);
        }
      } else {
        // Render sunlit desert sky dome immediately behind Title Menu while CanyonTerrainWorker finishes sculpting!
        this.bike.root.visible = false;
        this.glider.root.visible = false;
        this.cameraRig.camera.position.set(0, 540, 0);
        this.cameraRig.camera.lookAt(18, 535, -60);
      }
    }

    if (!this.worldReady) {
      this.bike.root.visible = false;
      for (const ep of this.extraPlayers) if (ep.bike) ep.bike.root.visible = false;
      this.glider.root.visible = false;
      this.glider.trailGroup.visible = false;
    } else if (this.isGliderMode) {
      this.bike.root.visible = false;
      for (const ep of this.extraPlayers) if (ep.bike) ep.bike.root.visible = false;
      this.glider.root.visible = true;
      this.glider.trailGroup.visible = true;
    } else {
      this.bike.root.visible = true;
      for (const ep of this.extraPlayers) {
        if (ep.bike) ep.bike.root.visible = this.isSplitScreen && ep.playerIndex < this.playerCount;
      }
      this.glider.root.visible = false;
      this.glider.trailGroup.visible = false;
    }

    const activeSplitSlots =
      this.isSplitScreen &&
      this.worldReady &&
      this.phase !== 'title' &&
      this.phase !== 'freecam' &&
      !this.isGliderMode &&
      this.splitRenderer
        ? this.getActiveSplitSlots()
        : null;

    if (activeSplitSlots && this.splitRenderer) {
      if (this.world?.riverMesh) {
        syncRiverSceneDepth(this.world.riverMesh, null);
      }
      // Update atmosphere & cloud lighting once per frame (instead of 2-4x inside beforeRender!)
      const p0Slot = activeSplitSlots[0];
      const p0Sn = Math.min(1, p0Slot.physics.speed / 35);
      const p0Tc = this.world.path.tunnelCover(p0Slot.physics.s, p0Slot.physics.branch);
      this.world.atmosphere.update(p0Slot.cameraRig.camera.position, this.elapsed, p0Sn, p0Tc);
      this.updateCloudLighting();

      const viewports = this.splitViewportInputs;
      viewports.length = Math.min(viewports.length, activeSplitSlots.length);
      for (let k = 0; k < activeSplitSlots.length; k++) {
        const slot = activeSplitSlots[k];
        const vp =
          viewports[k] ??
          (viewports[k] = {
            camera: slot.cameraRig.camera,
            speedNorm: 0,
            damageFlash: 0,
            spinoutFlash: 0,
            shadowFocus: slot.physics.renderPos,
            beforeRender: () => this.beforeSplitPane(k),
          });
        vp.camera = slot.cameraRig.camera;
        vp.shadowFocus = slot.physics.renderPos;
        vp.speedNorm = Math.min(1, slot.physics.speed / 35);
        vp.damageFlash = slot.getDamageFlash();
        vp.spinoutFlash = slot.getSpinoutFlash();
      }
      this.splitRenderer.render(this.playerCount as SplitPlayerCount, this.splitLayout, viewports);
    } else {
      this.cameraRig.portraitFov = true;
      if (this.phase === 'title' || this.isSoloResults()) {
        const aspect = window.innerWidth / Math.max(1, window.innerHeight);
        if (Math.abs(this.cameraRig.camera.aspect - aspect) > 1e-4) {
          this.cameraRig.camera.aspect = aspect;
          this.cameraRig.camera.updateProjectionMatrix();
        }
      }
      if (this.world?.riverMesh) {
        syncRiverSceneDepth(this.world.riverMesh, this.post.getSceneDepthState());
      }
      this.post.render();
    }
    if (this.dynamicResolution?.endFrame(nowMs, frameWallMs, dynActive)) {
      this.handleResize();
      this.hud.setRenderScaleUI(this.dynamicResolution.scale, this.graphicsSettings.dynamicRes);
      this.fastModeFallback.settle(nowMs, 1500);
    }
    if (!this.isSoftware && !this.adaptiveFastMode && !this.devForceGpu) {
      // Only fall back to the direct (no post-processing) path on SUSTAINED very low frame rates (see FastModeFallback)
      const eligible = this.worldReady && !this.isLoadingWorld && !document.hidden;
      const scalerHasRoom = !!this.dynamicResolution?.enabled && !this.dynamicResolution.atMinimum;
      if (this.fastModeFallback.sample(nowMs, frameWallMs, eligible, scalerHasRoom)) {
        console.warn('[CanyonRide] Sustained low frame rate: switching to fast direct-render mode');
        this.adaptiveFastMode = true;
        this.dynamicResolution?.dispose();
        this.dynamicResolution = null;
        this.post.forceDirectRender();
        this.syncSkyClouds();
        this.rockTextures.setFastFilterMode();
        setCanyonTextureSharpness(this.shaderUniforms, 'med');
        this.renderer.setPixelRatio(1.0);
        this.renderer.setSize(window.innerWidth, Math.max(1, window.innerHeight));
        this.renderer.shadowMap.type = THREE.BasicShadowMap;
        this.skyRig.sunLight.shadow.mapSize.set(512, 512);
        this.skyRig.sunLight.shadow.bias = -0.0008;
        this.skyRig.sunLight.shadow.normalBias = 0.24;
        this.skyRig.sunLight.shadow.map?.dispose();
        this.skyRig.sunLight.shadow.map = null;
        if (this.world) {
          this.world.worldGeo.rockMaterial.envMapIntensity = 0.25;
          this.world.worldGeo.mesaMaterial.envMapIntensity = 0.25;
        }
        this.hud.showToast('PERFORMANCE MODE · RELOAD TO RESTORE EFFECTS', 'info');
        this.hud.setGraphicsLocked(true);
      }
    }
      this.input.endFrame();
      this.frameErrorStreak = 0;
      this.frameErrorHalted = false;
      this.frameErrorRetries = 0;
    } catch (err) {
      this.input.endFrame();
      this.frameErrorStreak++;
      if (this.frameErrorStreak <= 3) {
        console.error('[CanyonRide] Render loop error:', err);
      }
      if (this.frameErrorStreak >= 10 && !this.frameErrorHalted) {
        this.frameErrorHalted = true;
        console.error('[CanyonRide] Halting repeated frame errors; pausing run.');
        if (this.phase === 'playing') this.setPhase('paused');
        this.hud.showToast('Render error encountered — open DEBUG in the pause menu', 'info');
      }
    } finally {
      // Always reschedule next frame in finally so an unexpected error can never hard-freeze the render loop!
      if (this.frameErrorHalted) {
        // Back off rather than stop for good: a fault that clears lets the next retry bring the game back
        const delayMs = Math.min(5000, 1000 * 2 ** this.frameErrorRetries);
        this.frameErrorRetries++;
        this.frameRetryTimer = window.setTimeout(() => {
          this.frameRetryTimer = 0;
          this.lastFrameMs = performance.now();
          requestAnimationFrame((t) => this.loop(t));
        }, delayMs);
      } else {
        if (this.isSoftware || this.adaptiveFastMode) {
          window.setTimeout(() => requestAnimationFrame((t) => this.loop(t)), 30);
        } else {
          requestAnimationFrame((t) => this.loop(t));
        }
      }
    }
  }

  /**
   * Start-line countdown: camera, HUD and visuals update but with a near-zero step, so the 120 Hz physics,
   * run clock, ghost and lap timers all begin at GO.
   */
  private stepStartHold(rawDt: number): void {
    if (this.startHold > 0) {
      const savedRunTime = this.runTime;
      this.stepPlaying(1e-4);
      this.runTime = savedRunTime;
      this.physicsAccum = 0;
      this.startHold -= rawDt;
      const label =
        this.startHold > 0 ? String(Math.min(3, Math.ceil(this.startHold / COUNT_STEP_SECONDS))) : 'GO!';
      if (label !== this.lastCountLabel) {
        this.lastCountLabel = label;
        this.hud.setCountdown(label);
        this.audio.playCountdownBeep(label === 'GO!');
      }
      if (this.startHold <= 0) {
        this.startGoTimer = 0.6;
        this.announceMutators();
      }
      return;
    }
    this.startGoTimer -= rawDt;
    if (this.startGoTimer <= 0) this.hud.setCountdown(null);
    this.stepPlaying(rawDt);
  }

  private stepPlaying(dt: number): void {
    if (this.isSplitScreen && !this.isGliderMode) {
      this.stepMultiPlayerPlaying(dt);
      return;
    }
    if (this.isGliderMode && this.gliderPhysics) {
      this.stepGliderPlaying(dt, this.gliderPhysics);
      return;
    }
    this.runTime += dt;
    this.damageFlash = Math.max(0, this.damageFlash - dt * 2.6);
    if (this.mutTimeAttack) {
      this.timeAttackLeft -= dt;
      if (this.timeAttackLeft <= 0) {
        this.timeAttackLeft = 0;
        this.hud.showSection('TIME UP', 'THE CLOCK RAN OUT');
        this.finishRun(false, { eyebrow: 'TIME ATTACK · THE CLOCK RAN OUT', title: 'TIME UP' });
        return;
      }
    }

    // Fixed-timestep bike physics (120Hz)
    const fixedStep = 1 / 120;
    this.physicsAccum += dt;
    while (this.physicsAccum >= fixedStep) {
      const pEvents = this.physics.step(fixedStep, this.input, this.cameraRig.mode === 'side', this.elapsed);
      this.physicsAccum -= fixedStep;

      if (pEvents.landed) {
        const imp = pEvents.landed.impact;
        const clean = pEvents.landed.grade === 'clean';
        this.audio.playLandingThud(clean ? 0.22 + 0.43 * imp : 1.0);
        if (!clean || imp >= 0.25) {
          this.input.rumblePlayer(
            0,
            pEvents.landed.grade === 'crash' ? 0.9 : 0.25 * imp,
            pEvents.landed.grade === 'crash' ? 0.7 : 0.15 * imp,
            pEvents.landed.grade === 'crash' ? 240 : Math.round(45 + 45 * imp)
          );
        }
        this.world.encounters.spawnLandingDust(
          this.physics.worldPos,
          clean ? 0.35 + 0.65 * imp : 1.6
        );
        if (pEvents.landed.grade === 'clean' && pEvents.landed.pointsAwarded > 0) {
          this.audio.playTrickChime(this.tricks.multiplier);
        } else if (pEvents.landed.grade === 'crash') {
          this.damageFlash = 0.9;
          this.cameraRig.addShake(0.75);
          this.audio.playHitDamage();
        }
      }

      if (pEvents.scrapedWall) {
        this.damageFlash = 0.45;
        this.cameraRig.addShake(0.35);
        this.audio.playHitDamage();
        this.input.rumblePlayer(0, 0.35, 0.55, 110);
      }

      if (pEvents.hitHazard) {
        const { crashed } = pEvents.hitHazard;
        this.damageFlash = crashed ? 0.95 : 0.5;
        this.cameraRig.addShake(crashed ? 0.8 : 0.4);
        this.audio.playHitDamage();
        this.audio.playLandingThud(1);
        this.input.rumblePlayer(0, crashed ? 0.95 : 0.45, crashed ? 0.8 : 0.4, crashed ? 260 : 120);
        this.world.encounters.spawnLandingDust(this.physics.worldPos, crashed ? 2 : 1.2);
      }

      if (pEvents.enteredSection) {
        const { id, name, finale, type } = pEvents.enteredSection;
        if (type !== 'chase' || this.enemiesOn()) {
          const total = this.world.path.layout.sections.length;
          this.hud.showSection(name, finale ? 'FINALE' : `SECTION ${id + 1} OF ${total}`);
        }
      }

      if (pEvents.cleanSection) {
        this.audio.playTrickChime(this.tricks.multiplier);
        if (this.mutTimeAttack) this.timeAttackLeft = TIME_ATTACK_SECONDS;
      }
      if (pEvents.enteredSection && this.mutTimeAttack) {
        this.timeAttackLeft = Math.min(TIME_ATTACK_SECONDS, this.timeAttackLeft + TIME_ATTACK_SECTION_BONUS);
      }
      if (this.mutGlass && this.physics.isRespawning) {
        this.hud.showSection('SHATTERED', 'GLASS CANNON · ONE CRASH ENDS THE RUN');
        this.finishRun(false, { eyebrow: 'GLASS CANNON · ONE CRASH ENDS THE RUN', title: 'SHATTERED' });
        return;
      }

      if (pEvents.thermalBoost) {
        this.audio.playTrickChime(this.tricks.multiplier + 1);
        this.cameraRig.addShake(0.32);
        this.world.encounters.spawnLandingDust(this.physics.worldPos, 1.5);
      }
      if (pEvents.clearedStunt) {
        this.audio.playTrickChime(this.tricks.multiplier + 2);
        this.cameraRig.addShake(0.45);
        this.world.encounters.spawnLandingDust(this.physics.worldPos, 2.0);
      }
      if (this.physics.activeStunt) {
        this.cameraRig.tremor(0.16);
      }

      if (pEvents.fellOffCliff) {
        this.damageFlash = 0.95;
        this.cameraRig.addShake(0.8);
        this.audio.playHitDamage();
      }

      if (pEvents.completedLap) {
        const ev = pEvents.completedLap;
        const isInfinite = this.world.path.infiniteLaps;
        this.tally.lapTimes = [...this.physics.lapTimes];
        this.tally.lapsCompleted = this.physics.lapTimes.length;
        this.tally.cleanLaps = this.physics.cleanLaps;
        this.tally.bestLap = this.physics.bestLapTime;

        const lapSamples = this.recorder.captureSamples();
        if (lapSamples && ev.lapTime < this.lapBestTime) {
          this.lapBestTime = ev.lapTime;
          this.bestLapGhostSamples = lapSamples;
          this.bestLapGhostEncoded = this.recorder.encode();
        }
        this.recorder.reset();

        // In Infinite Hot Lap, persist new Best Lap records & ghost immediately so PBs are never lost!
        if (isInfinite && !(import.meta.env.DEV && new URLSearchParams(window.location.search).has('startS'))) {
          const key = this.recordKey();
          const saved = saveRun(
            key,
            { time: null, bestLap: this.physics.bestLapTime, score: this.tricks.score, medal: 'none' },
            Date.now()
          );
          if (saved.newBestLap && this.bestLapGhostEncoded) {
            saveGhost(key, this.bestLapGhostEncoded);
          }
        }

        if (!pEvents.finished) {
          if (this.bestLapGhostSamples && this.lapBestTime < this.ghostLapTime) {
            this.ghostLapTime = this.lapBestTime;
            this.world.ghost.loadSamples(this.bestLapGhostSamples);
          }
          this.world.encounters.resetForNextLap();
          this.world.worldGeo.setLapMutationState(ev.nextLap);
          if (ev.nextLap === 3) {
            this.world.moments.ensureBridgeCollapsedForFinalLap();
            this.shaderUniforms.uHazeDensity.value = this.currentTheme.hazeDensity * 1.18;
          } else if (isInfinite && ev.nextLap >= 5 && (ev.nextLap - 2) % 3 === 0) {
            // Periodically re-arm dynamic canyon moments on long endless hot-lap sessions
            this.world.moments.resetNonBridgeMoments();
          }
          if (this.tricks.multiplier > 1) {
            this.tricks.pushCallout('LAP CHAIN BONUS', 250, 'bonus', true);
          }
          this.lapMutationBadge = isInfinite
            ? ev.nextLap >= 3
              ? 'BRIDGE OUT · ENDLESS'
              : 'LAP 2 · ROCKFALL & GHOST'
            : ev.nextLap >= 3
              ? 'FINAL LAP · BRIDGE OUT!'
              : 'LAP 2 · ROCKFALL & GHOST';

          const bannerTitle = isInfinite
            ? `LAP ${ev.nextLap} · HOT LAP ∞`
            : ev.nextLap >= 3
              ? 'FINAL LAP!'
              : `LAP ${ev.nextLap} OF ${this.world.path.totalLaps}`;
          const bestLapSoFar = Math.min(this.recordAtStart?.bestLap ?? Infinity, this.lapBestTime);
          const splitNote =
            ev.lapTime <= bestLapSoFar
              ? '★ NEW BEST LAP!'
              : `+${(ev.lapTime - bestLapSoFar).toFixed(1)}S VS BEST`;
          const lapNote = `LAP ${ev.completedLap}: ${formatTime(ev.lapTime)} · ${splitNote}`;
          const mutNote =
            ev.nextLap === 3
              ? this.forgivingGaps
                ? 'BRIDGE OUT · CATWALK OPEN'
                : 'BRIDGE OUT · SEND THE GAP!'
              : ev.nextLap === 2
                ? 'FRESH ROCKFALL · LIVE GHOST ACTIVE'
                : `+${ev.clean ? 45 : 25} GRIT · CHASE YOUR GHOST`;
          this.hud.showSection(bannerTitle, `${lapNote} · ${mutNote}`);
          this.audio.playGoalDone();
        }
      }

      if (pEvents.finished) {
        this.finishRun(true);
        return;
      }

      if (this.physics.hp <= 0) {
        this.finishRun(false);
        return;
      }
    }

    const ghostClock = this.world.path.isCircuit ? this.physics.lapElapsed : this.runTime;
    this.world.worldGeo.updateLandmarks(this.elapsed);
    this.world.moments.update(dt, this.elapsed, this.physics);
    this.recorder.update(ghostClock, this.physics);
    this.collectNuggets(0, this.physics, this.tricks);
    this.tally.nuggets = this.nuggets?.collector.collected[0] ?? 0;
    this.tally.bestMultiplier = this.tricks.bestMultiplier;
    if (!this.physics.offCliff) this.tally.longestAir = Math.max(this.tally.longestAir, this.physics.airTime);
    this.goalsDueIn -= dt;
    if (this.goalsDueIn <= 0) {
      this.goalsDueIn = 0.2;
      this.showGoals();
    }
    if (this.physics.hp <= 0) {
      this.finishRun(false);
      return;
    }

    // Interpolate sub-frame render pose from 120Hz physics remainder so bike & side-scroller camera glide stutter-free at any monitor refresh rate!
    this.physics.updateRenderInterpolation(this.physicsAccum / fixedStep);

    // Sync Bike Visual Transform
    const curSample = this.world.path.samplePath(this.physics.renderS, this.physics.branch);
    const onWoodBridge =
      curSample.onBridge?.style === 'rope_suspension' ||
      (this.physics.branch === 'main' && this.world.path.trestleAt(this.physics.renderS) !== null);
    this.bike.root.position.copy(this.physics.renderPos);
    this.bike.root.quaternion.copy(this.physics.renderQuat);
    this.world.ghost.update(ghostClock, this.physics);
    this.bike.setFirstPersonView(this.cameraRig.mode === 'first');
    this.bike.updateVisuals(
      dt,
      this.physics.speed,
      this.physics.renderSteerVisual,
      this.physics.renderFrontComp,
      this.physics.renderRearComp,
      this.tricks.currentStuntPose,
      this.combat.aimWorldPoint,
      this.physics.grounded,
      this.input.brake,
      onWoodBridge,
      this.physics.wheelSpin,
      this.physics.rearLock,
      this.physics.renderDriftAngle,
      this.physics.hp / this.physics.maxHp
    );

    // Update Camera BEFORE aiming/shooting so raycaster uses current view matrix
    this.cameraRig.occluder = this.world.obstacles;
    this.cameraRig.update(dt, this.elapsed, this.physics, this.bike, this.world.path, false);
    this.cameraRig.camera.updateMatrixWorld();

    // Update Pistol Gunplay (projects cursor onto 2.5D vertical trail plane in Side-Scroller mode
    // unless sweeping behind on a bridge where right2D goes edge-on, or sloped chest-height plane in From Above mode!)
    let sideAimPlane: { point: THREE.Vector3; normal: THREE.Vector3 } | undefined;
    if (this.cameraRig.mode === 'side' && !this.cameraRig.isBridgeRearSweep) {
      this.tmpSidePlane.point.copy(curSample.trailPos);
      this.tmpSidePlane.normal.copy(curSample.right2D);
      sideAimPlane = this.tmpSidePlane;
    } else if (this.cameraRig.mode === 'top') {
      this.tmpSidePlane.point.set(
        this.physics.renderPos.x,
        this.physics.renderPos.y + 1.22,
        this.physics.renderPos.z
      );
      this.tmpSidePlane.normal
        .set(
          -curSample.tangent2D.x * curSample.slopeTan,
          1.0,
          -curSample.tangent2D.z * curSample.slopeTan
        )
        .normalize();
      sideAimPlane = this.tmpSidePlane;
    }
    this.bike.getMuzzleWorldPos(this.tmpMuzzlePos);
    const assisted = this.autoAim.update(dt, {
      camera: this.cameraRig.camera,
      targets: this.world.encounters.activeTargets,
      obstacles: this.world.obstacles,
      riderS: this.physics.s,
      aim: this.input.mouseNDC,
      sinceManualAim: this.input.sinceManualAim,
      muzzlePos: this.tmpMuzzlePos,
      airborne: !this.physics.grounded,
    });
    if (this.autoAim.locked && !this.prevAutoAimLocked) {
      this.audio.playLockOnTick();
    }
    this.prevAutoAimLocked = this.autoAim.locked;
    if (assisted) this.input.setAssistedAim(assisted.x, assisted.y);
    this.combat.setAutoAimed(assisted !== null, this.autoAim.steadyFor, this.physics.speed);

    this.combat.update(
      dt,
      this.input,
      this.cameraRig.camera,
      this.bike,
      !this.physics.grounded,
      this.world.encounters.activeTargets,
      () => {
        this.audio.playPistolShot();
        this.cameraRig.addShake(0.14);
        this.hud.pulseReticleRecoil();
        this.input.rumblePlayer(0, 0.22, 0.45, 55);
      },
      (trickReload) => {
        this.audio.playReloadClick(trickReload);
        if (trickReload) {
          this.tricks.pushCallout('AIRBORNE TRICK RELOAD', 100, 'bonus', true);
        }
      },
      (hit) => {
        const res = this.world.encounters.handlePlayerShotHit(
          hit,
          !this.physics.grounded,
          this.world.obstacles
        );
        if (res.barrelExploded) {
          this.audio.playExplosion();
          const dist = res.explosionPos ? this.physics.worldPos.distanceTo(res.explosionPos) : 25;
          const prox = THREE.MathUtils.clamp(1.25 - dist / 65, 0.40, 1.15);
          this.cameraRig.addShake(res.explosionShake * prox);
          if (res.explosionPos) {
            this.post.triggerShockwave(res.explosionPos, prox);
          }
        } else {
          this.audio.playTargetPing(this.tricks.multiplier);
        }
      },
      sideAimPlane,
      this.world.obstacles,
      this.physics.s,
      (impactPoint, impactNormal) => {
        this.world.encounters.spawnObstacleImpact(impactPoint, impactNormal);
      }
    );

    // Update Bandits, Targets, Projectiles & Soft Volumetric Dust Particles
    const playerVel = this.tmpPlayerVel
      .copy(this.physics.renderForwardDir)
      .multiplyScalar(this.physics.speed);
    const encRes = this.world.encounters.update(
      dt,
      this.elapsed,
      this.physics.renderS,
      this.physics.renderPos,
      playerVel,
      this.physics.grounded,
      onWoodBridge,
      this.world.obstacles,
      {
        braking: this.input.brake,
        throttle: this.input.throttle,
        sliding: this.physics.sliding,
        wheelSpin: this.physics.wheelSpin,
        surface: this.physics.surface,
        assist: this.physics.assist,
      }
    );
    if (encRes.enemyFired) {
      this.audio.playEnemyShot();
    }
    if (encRes.bulletWhiz) {
      this.audio.playBulletWhiz();
    }
    if (encRes.barrelExploded) {
      this.audio.playExplosion();
      const dist = encRes.explosionPos ? this.physics.worldPos.distanceTo(encRes.explosionPos) : 25;
      const prox = THREE.MathUtils.clamp(1.20 - dist / 65, 0.38, 1.10);
      this.cameraRig.addShake(encRes.explosionShake * prox);
      if (encRes.explosionPos) {
        this.post.triggerShockwave(encRes.explosionPos, prox);
      }
    }
    if (encRes.playerHitDamage > 0) {
      this.physics.applyDamage(encRes.playerHitDamage);
      this.damageFlash = 0.85;
      this.cameraRig.addShake(0.45);
      this.audio.playHitDamage();
      if (this.physics.hp <= 0) {
        this.finishRun(false);
        return;
      }
    }

    // Update World Chunks, Props, Atmosphere, Sky Shadows, Audio & Post
    const speedNorm = Math.min(1, this.physics.speed / 35);
    const tunnelCover = this.world.path.tunnelCover(this.physics.s, this.physics.branch);
    this.world.worldGeo.updateVisibility(this.physics.s, this.physics.renderPos);
    this.world.worldGeo.setRoofsVisible(this.cameraRig.mode === 'third' || this.cameraRig.mode === 'first');
    this.world.props.updateVisibility(this.physics.s, this.physics.renderPos);
    this.world.atmosphere.update(this.cameraRig.camera.position, this.elapsed, speedNorm, tunnelCover);
    this.skyRig.update(this.physics.renderPos, this.physics.renderForwardDir, this.elapsed);
    this.skyRig.renderFarCascade(
      this.renderer,
      this.scene,
      this.world.worldGeo.group,
      this.physics.worldPos,
      this.physics.forwardDir,
      this.shaderUniforms,
      false,
      this.world.props.group
    );
    this.updateCloudLighting();

    const slip =
      Math.abs(this.physics.driftAngle) * 1.85 +
      Math.max(this.input.brakeAxis * 0.8, this.physics.sliding * 1.35, this.physics.wheelSpin * 0.85);
    this.audio.setEngineVoices(1);
    this.audio.updateContinuous(
      !this.physics.isRespawning,
      this.physics.speed,
      this.input.throttle,
      this.physics.grounded,
      slip,
      this.physics.surface,
      Boolean(onWoodBridge),
      tunnelCover,
      this.physics.wheelSpin
    );

    const radialStreak =
      this.cameraRig.mode === 'third' || this.cameraRig.mode === 'first' ? 1.0 : 0.0;
    this.post.setEffects(
      speedNorm,
      this.damageFlash,
      this.physics.renderPos,
      this.cameraRig.mode === 'first',
      dt,
      radialStreak
    );

    const isCircuit = this.world.path.isCircuit;
    const progress = isCircuit
      ? ((((this.physics.s - 24) % this.world.path.totalLength) + this.world.path.totalLength) %
          this.world.path.totalLength) /
        this.world.path.totalLength
      : (this.physics.s - 16) / (this.world.path.totalLength - 58);
    this.touchControls.update(
      dt,
      this.physics.grounded,
      this.physics.preload,
      this.combat.ammo,
      this.combat.maxAmmo,
      this.combat.isReloading,
      this.combat.reloadProgress,
      this.autoAim.locked
    );
    this.hud.update({
      elevation: this.physics.y,
      progress,
      runTime: this.runTime,
      seed: this.seed,
      biomeLabel:
        isCircuit && this.world.path.circuitArchetype
          ? CIRCUIT_ARCHETYPE_LABELS[this.world.path.circuitArchetype]
          : this.world.path.linearArchetype
            ? `${this.currentTheme.displayName} · ${LINEAR_ARCHETYPE_LABELS[this.world.path.linearArchetype]}`
            : this.currentTheme.displayName,
      score: this.tricks.score,
      multiplier: this.tricks.multiplier,
      comboRatio: this.tricks.comboTimer / this.tricks.comboMaxDuration,
      hp: this.physics.hp,
      speedKmh: this.physics.speed * 3.6,
      grounded: this.physics.grounded,
      airTime: this.physics.airTime,
      preload: this.physics.preload,
      ammo: this.combat.ammo,
      maxAmmo: this.combat.maxAmmo,
      isReloading: this.combat.isReloading,
      reloadProgress: this.combat.reloadProgress,
      hitMarkerActive: this.combat.hitMarkerTimer > 0,
      hitMarkerCritical: this.combat.hitMarkerCritical,
      cameraMode: this.cameraRig.mode,
      muted: this.audio.isMuted,
      trailNote: this.currentTrailNote(),
      ghostDelta: this.world.ghost.delta(ghostClock, this.physics.s),
      isRespawning: this.physics.isRespawning,
      damageFlash: this.damageFlash,
      aimLocked: this.autoAim.locked,
      sightHidden: this.autoAim.enabled && this.input.sinceManualAim > SIGHT_LINGER,
      reticleX: this.input.mouseScreen.x,
      reticleY: this.input.mouseScreen.y,
      overdrive: this.physics.isOverdrive,
      autoAimOn: this.autoAim.enabled,
      assistOn: this.assist,
      autoThrottleOn: this.autoThrottlePref,
      autoTricksOn: this.autoTricks,
      isTouch: this.input.isTouchActive,
      isCircuit,
      infiniteLaps: this.world.path.infiniteLaps,
      lap: this.physics.lap,
      totalLaps: this.world.path.totalLaps,
      lapTime: this.physics.lapElapsed,
      bestLapTime: this.physics.bestLapTime,
      forgivingGaps: this.forgivingGaps,
      mutationBadge:
        this.lapMutationBadge ||
        (!isCircuit && this.world.path.runModifier !== 'none'
          ? RUN_MODIFIER_LABELS[this.world.path.runModifier]
          : ''),
      mutatorBadge: this.mutatorBadge(),
      playerPos: this.physics.renderPos,
      playerFwd: this.physics.renderForwardDir,
      ghostPos: this.world.ghost.mapPos,
      ghostVisible: this.world.ghost.mapVisible,
    });
  }

  private stepMultiPlayerPlaying(dt: number): void {
    this.ensureSplitPlayerResources();
    const slots = this.getActiveSplitSlots();
    if (!slots || slots.length < 2) return;
    const count = slots.length;

    this.runTime += dt;
    for (let i = 0; i < count; i++) {
      const sl = slots[i];
      sl.setDamageFlash(Math.max(0, sl.getDamageFlash() - dt * 2.6));
      sl.setSpinoutFlash(Math.max(0, sl.getSpinoutFlash() - dt * 1.4));
    }
    if (this.bikeBumpCooldown > 0) this.bikeBumpCooldown = Math.max(0, this.bikeBumpCooldown - dt);

    if (this.pvpFinishCountdown !== null) {
      this.pvpFinishCountdown -= dt;
      if (this.pvpFinishCountdown <= 0) {
        this.finishMultiPlayerRun();
        return;
      }
    }

    const handleEvents = (slot: ActiveSplitSlot, ev: ReturnType<BikePhysics['step']>) => {
      const phys = slot.physics;
      const tricks = slot.tricks;
      const cam = slot.cameraRig;

      if (ev.landed) {
        const imp = ev.landed.impact;
        const clean = ev.landed.grade === 'clean';
        this.audio.playLandingThud(clean ? 0.22 + 0.43 * imp : 1.0);
        if (!clean || imp >= 0.25) {
          this.input.rumblePlayer(
            slot.idx,
            ev.landed.grade === 'crash' ? 0.9 : 0.25 * imp,
            ev.landed.grade === 'crash' ? 0.7 : 0.15 * imp,
            ev.landed.grade === 'crash' ? 240 : Math.round(45 + 45 * imp)
          );
        }
        this.world.encounters.spawnLandingDust(phys.worldPos, clean ? 0.35 + 0.65 * imp : 1.6);
        if (ev.landed.grade === 'clean' && ev.landed.pointsAwarded > 0) {
          this.audio.playTrickChime(tricks.multiplier);
        } else if (ev.landed.grade === 'crash') {
          slot.setDamageFlash(0.9);
          cam.addShake(0.75);
          this.audio.playHitDamage();
        }
      }
      if (ev.scrapedWall) {
        slot.setDamageFlash(Math.max(slot.getDamageFlash(), 0.45));
        cam.addShake(0.35);
        this.audio.playHitDamage();
        this.input.rumblePlayer(slot.idx, 0.35, 0.55, 110);
      }
      if (ev.hitHazard) {
        const { crashed } = ev.hitHazard;
        slot.setDamageFlash(Math.max(slot.getDamageFlash(), crashed ? 0.95 : 0.5));
        cam.addShake(crashed ? 0.8 : 0.4);
        this.audio.playHitDamage();
        this.audio.playLandingThud(1);
        this.input.rumblePlayer(slot.idx, crashed ? 0.95 : 0.45, crashed ? 0.8 : 0.4, crashed ? 260 : 120);
        this.world.encounters.spawnLandingDust(phys.worldPos, crashed ? 2 : 1.2);
      }
      if (ev.cleanSection) this.audio.playTrickChime(tricks.multiplier);
      if (ev.thermalBoost) {
        this.audio.playTrickChime(tricks.multiplier + 1);
        cam.addShake(0.32);
        this.world.encounters.spawnLandingDust(phys.worldPos, 1.5);
      }
      if (ev.clearedStunt) {
        this.audio.playTrickChime(tricks.multiplier + 2);
        cam.addShake(0.45);
        this.world.encounters.spawnLandingDust(phys.worldPos, 2.0);
      }
      if (phys.activeStunt) {
        cam.tremor(0.16);
      }
      if (ev.fellOffCliff) {
        slot.setDamageFlash(0.95);
        cam.addShake(0.8);
        this.audio.playHitDamage();
      }
      if (ev.completedLap && !ev.finished) {
        let maxLap = 1;
        for (let k = 0; k < count; k++) {
          if (slots[k].physics.lap > maxLap) maxLap = slots[k].physics.lap;
        }
        this.world.worldGeo.setLapMutationState(maxLap);
        if (maxLap > this.splitHighestLap) {
          this.splitHighestLap = maxLap;
          if (maxLap === 3) {
            this.world.moments.ensureBridgeCollapsedForFinalLap();
          }
          // Only reset encounters once per new race lap, not every time a trailing rider catches up
          this.world.encounters.resetForNextLap();
        }
        if (tricks.multiplier > 1) {
          tricks.pushCallout('LAP CHAIN BONUS', 250, 'bonus', true);
        }
        this.audio.playGoalDone();
      }
      if (ev.finished && this.splitFinishTimes[slot.idx] === null) {
        // The clock at the end of this physics step: runTime has already taken the whole frame, so
        // riders crossing in the same frame would tie and a photo finish would go to trick score
        this.splitFinishTimes[slot.idx] = this.runTime - this.physicsAccum;
        // Park the bike: a frozen top speed would keep spinning its wheels and its engine in the mix
        slot.physics.speed = 0;
        this.audio.playGoalDone();
        const anyoneStillRacing = slots.some(
          (s) => this.splitFinishTimes[s.idx] === null && !this.splitWipedOut[s.idx]
        );
        if (anyoneStillRacing && this.pvpFinishCountdown === null) {
          this.pvpFinishCountdown = 10.0;
        }
      }
    };

    // Fixed-timestep 120Hz bike physics for all active riders + N×N bike-to-bike collisions
    const fixedStep = 1 / 120;
    this.physicsAccum += dt;
    while (this.physicsAccum >= fixedStep) {
      const stepEvents = this.splitStepEvents;
      stepEvents.length = count;
      for (let i = 0; i < count; i++) {
        const sl = slots[i];
        stepEvents[i] = sl.physics.step(fixedStep, sl.input, sl.cameraRig.mode === 'side', this.elapsed);
      }
      this.physicsAccum -= fixedStep;

      if (this.pvpCollide) {
        for (let i = 0; i < count; i++) {
          for (let j = i + 1; j < count; j++) {
            if (BikePhysics.resolveBikeCollision(slots[i].physics, slots[j].physics, this.tmpCollisionReport)) {
              if (this.bikeBumpCooldown <= 0) {
                const imp = this.tmpCollisionReport.impact;
                this.bikeBumpCooldown = 0.24;
                this.audio.playBikeBump(imp);
                slots[i].cameraRig.addShake(0.20 + imp * 0.36);
                slots[j].cameraRig.addShake(0.20 + imp * 0.36);
                this.world.encounters.spawnSparkBurst(this.tmpCollisionReport.midpoint, 8, 0xffd166);
                this.world.encounters.puffAt(this.tmpCollisionReport.midpoint, 0.75 + imp * 0.65);
                if (imp > 0.56) {
                  slots[i].tricks.pushCallout('BAR BANG!', 75, 'bonus', true);
                  slots[j].tricks.pushCallout('BAR BANG!', 75, 'bonus', true);
                }
              }
            }
          }
        }
      }

      // Slipstream: tucking in behind a rider on the same line tows you past the speed cap.
      for (let i = 0; i < count; i++) {
        const me = slots[i].physics;
        if (me.speed <= 20 || !me.grounded || me.isRespawning || me.finished || me.activeStunt) continue;
        for (let j = 0; j < count; j++) {
          if (j === i) continue;
          const lead = slots[j].physics;
          if (lead.branch !== me.branch || !lead.grounded || lead.isRespawning || lead.finished) continue;
          // In metres: on a bridge 14 units of s can be 50 m of deck
          const ahead = this.world.path.wrapDelta(lead.s, me.s) * this.world.path.arcScaleAt(me.s, me.branch);
          if (ahead < 2.5 || ahead > 14 || Math.abs(lead.d - me.d) > 1.3) continue;
          me.grantOverdrive(0.9);
          const idx = slots[i].idx;
          if (this.elapsed - this.slipstreamCalloutAt[idx] > 4) {
            this.slipstreamCalloutAt[idx] = this.elapsed;
            slots[i].tricks.pushCallout('SLIPSTREAM', 0, 'bonus', false);
          }
          break;
        }
      }

      for (let i = 0; i < count; i++) {
        handleEvents(slots[i], stepEvents[i]);
        const sl = slots[i];
        if (sl.physics.hp <= 0 && !this.splitWipedOut[sl.idx]) {
          this.splitWipedOut[sl.idx] = true;
          sl.physics.finished = true;
          sl.physics.speed = 0;
          sl.setDamageFlash(1.0);
          this.audio.playHitDamage();
        }
      }

      if (this.allSplitRidersDone(slots)) {
        this.finishMultiPlayerRun();
        return;
      }
    }

    // Compute live standings & drive world landmarks / Big Moments off the leading active rider
    const rankedOrder = this.splitRankOrder;
    rankedOrder.length = count;
    for (let i = 0; i < count; i++) {
      // Insertion sort: at most four riders, and Array.sort would need a fresh comparator closure
      const v = i;
      let k = i - 1;
      while (k >= 0 && this.compareSplitRank(slots[rankedOrder[k]], slots[v]) > 0) {
        rankedOrder[k + 1] = rankedOrder[k];
        k--;
      }
      rankedOrder[k + 1] = v;
    }
    const places = this.splitPlaces;
    places.length = count;
    for (let r = 0; r < count; r++) {
      places[rankedOrder[r]] = r + 1;
    }
    // Finished and wiped-out riders rank first but are parked: the moments follow whoever is still racing
    let leadSlot = slots[rankedOrder[0]];
    for (let r = 0; r < count; r++) {
      const sl = slots[rankedOrder[r]];
      if (this.splitFinishTimes[sl.idx] === null && !this.splitWipedOut[sl.idx]) {
        leadSlot = sl;
        break;
      }
    }
    const leadRider = leadSlot.physics;
    this.world.worldGeo.updateLandmarks(this.elapsed);
    this.world.moments.update(dt, this.elapsed, leadRider);
    // The mid/far cascades are shared uniforms, so they get one centre per frame: the leading rider
    this.skyRig.renderFarCascade(
      this.renderer,
      this.scene,
      this.world.worldGeo.group,
      leadRider.worldPos,
      leadRider.forwardDir,
      this.shaderUniforms,
      false,
      this.world.props.group
    );

    // Interpolate & update all bikes' visuals
    const alpha = this.physicsAccum / fixedStep;
    const samples = this.splitSamples;
    const onWoodBridges = this.splitOnWood;

    for (let i = 0; i < count; i++) {
      const sl = slots[i];
      if (!this.splitWipedOut[sl.idx]) this.collectNuggets(sl.idx, sl.physics, sl.tricks);
      sl.physics.updateRenderInterpolation(alpha);
      const samp = this.world.path.samplePathInto(sl.physics.renderS, sl.physics.branch, samples[i]);
      const onWood =
        samp.onBridge?.style === 'rope_suspension' ||
        (sl.physics.branch === 'main' && this.world.path.trestleAt(sl.physics.renderS) !== null);
      onWoodBridges[i] = onWood;

      sl.bike.root.position.copy(sl.physics.renderPos);
      sl.bike.root.quaternion.copy(sl.physics.renderQuat);
      sl.bike.setFirstPersonView(false);
      sl.bike.updateVisuals(
        dt,
        sl.physics.speed,
        sl.physics.renderSteerVisual,
        sl.physics.renderFrontComp,
        sl.physics.renderRearComp,
        sl.tricks.currentStuntPose,
        sl.combat.aimWorldPoint,
        sl.physics.grounded,
        sl.input.brake,
        onWood,
        sl.physics.wheelSpin,
        sl.physics.rearLock,
        sl.physics.renderDriftAngle,
        sl.physics.hp / sl.physics.maxHp
      );
    }

    // Sync split viewport aspect ratios & update all cameras before aiming/shooting
    const cssVps = this.splitCssVps;
    for (let i = 0; i < count; i++) {
      const sl = slots[i];
      const vp = cssVps[i];
      if (vp) {
        const asp = vp.width / Math.max(1, vp.height);
        sl.cameraRig.portraitFov = false;
        if (Math.abs(sl.cameraRig.camera.aspect - asp) > 1e-4) {
          sl.cameraRig.camera.aspect = asp;
          sl.cameraRig.camera.updateProjectionMatrix();
        }
      }
      sl.cameraRig.occluder = this.world.obstacles;
      sl.cameraRig.update(dt, this.elapsed, sl.physics, sl.bike, this.world.path, false);
      sl.cameraRig.camera.updateMatrixWorld();
    }

    // Update live PvP rival targets (active only when PvP Shooting is ON and rider is vulnerable)
    for (let i = 0; i < count; i++) {
      const sl = slots[i];
      sl.shootTarget.worldPos.set(sl.physics.renderPos.x, sl.physics.renderPos.y + 1.05, sl.physics.renderPos.z);
      sl.shootTarget.active =
        this.pvpShoot &&
        !sl.physics.isRespawning &&
        !sl.physics.finished &&
        !this.splitWipedOut[sl.idx] &&
        !sl.physics.isShotSpinImmune;
    }

    const computeAimPlane = (
      cam: CameraRig,
      phys: BikePhysics,
      sample: ReturnType<CanyonPath['samplePath']>,
      outPlane: { point: THREE.Vector3; normal: THREE.Vector3 }
    ) => {
      if (cam.mode === 'side' && !cam.isBridgeRearSweep) {
        outPlane.point.copy(sample.trailPos);
        outPlane.normal.copy(sample.right2D);
        return outPlane;
      }
      if (cam.mode === 'top') {
        outPlane.point.set(phys.renderPos.x, phys.renderPos.y + 1.22, phys.renderPos.z);
        outPlane.normal
          .set(-sample.tangent2D.x * sample.slopeTan, 1.0, -sample.tangent2D.z * sample.slopeTan)
          .normalize();
        return outPlane;
      }
      return undefined;
    };

    const handlePvpHit = (shooterSlotIdx: number, victimSlotIdx: number, hitPoint: THREE.Vector3) => {
      const shooter = slots[shooterSlotIdx];
      const victim = slots[victimSlotIdx];
      if (!shooter || !victim || shooterSlotIdx === victimSlotIdx) return;

      // Pick spin direction from which side the shot arrived
      const toShooterX = shooter.physics.renderPos.x - victim.physics.renderPos.x;
      const toShooterZ = shooter.physics.renderPos.z - victim.physics.renderPos.z;
      const vicSample = this.world.path.samplePath(victim.physics.renderS, victim.physics.branch);
      const sideDot = toShooterX * vicSample.right2D.x + toShooterZ * vicSample.right2D.z;
      const spinDir: -1 | 1 = sideDot >= 0 ? -1 : 1;

      if (victim.physics.applyShotSpinout(spinDir)) {
        this.pvpSpinoutsScored[shooter.idx]++;
        shooter.tricks.bumpMultiplier(1);
        shooter.tricks.pushCallout(`SPUN OUT P${victim.idx + 1}!`, 300, 'kill', true);
        victim.tricks.pushCallout(`SHOT BY P${shooter.idx + 1}!`, 0, 'crash', false);
        victim.setDamageFlash(0.88);
        victim.setSpinoutFlash(1.0);
        victim.cameraRig.addShake(0.8);
        this.audio.playSpinoutHit();
        this.world.encounters.spawnSparkBurst(hitPoint, 14, 0xffd264);
        this.world.encounters.spawnLandingDust(victim.physics.worldPos, 1.9);
      }
    };

    const handleBarrelBlastOnOpponents = (shooterSlotIdx: number, explosionPos: THREE.Vector3) => {
      const shooter = slots[shooterSlotIdx];
      if (!shooter) return;
      const blastRadius = 13.5;
      const blastOrigin = new THREE.Vector3(explosionPos.x, explosionPos.y + 0.65, explosionPos.z);

      for (let v = 0; v < count; v++) {
        if (v === shooterSlotIdx) continue;
        const victim = slots[v];
        if (this.splitWipedOut[victim.idx] || victim.physics.finished || victim.physics.isRespawning) continue;

        const dist = victim.physics.renderPos.distanceTo(explosionPos);
        if (dist >= blastRadius) continue;

        const victimChest = new THREE.Vector3(
          victim.physics.renderPos.x,
          victim.physics.renderPos.y + 1.05,
          victim.physics.renderPos.z
        );
        if (!this.world.obstacles.hasLineOfSight(blastOrigin, victimChest, victim.physics.s, 0.45, 0.5)) {
          continue;
        }

        const prox = THREE.MathUtils.clamp(1 - dist / blastRadius, 0.2, 1.0);
        const vicSample = this.world.path.samplePath(victim.physics.renderS, victim.physics.branch);
        const awayX = victim.physics.renderPos.x - explosionPos.x;
        const awayZ = victim.physics.renderPos.z - explosionPos.z;
        const sideDot = awayX * vicSample.right2D.x + awayZ * vicSample.right2D.z;
        const spinDir: -1 | 1 = sideDot >= 0 ? 1 : -1;

        const applied = victim.physics.applyShotSpinout(spinDir, {
          speedKeepFrac: THREE.MathUtils.lerp(0.68, 0.48, prox),
          duration: 0.96,
          lateralKick: 2.6 + prox * 2.4,
          damage: Math.round(4 + prox * 5),
          source: 'barrel',
        });
        if (!applied) continue;

        this.pvpSpinoutsScored[shooter.idx]++;
        shooter.tricks.bumpMultiplier(1);
        shooter.tricks.pushCallout(`BARREL AMBUSH P${victim.idx + 1}!`, 350, 'kill', true);
        victim.tricks.pushCallout(`BARREL BLASTED BY P${shooter.idx + 1}!`, 0, 'crash', false);
        victim.setDamageFlash(Math.max(victim.getDamageFlash(), 0.65 + prox * 0.3));
        victim.setSpinoutFlash(1.0);
        victim.cameraRig.addShake(0.55 + prox * 0.4);
        this.audio.playSpinoutHit();
        this.world.encounters.spawnSparkBurst(victimChest, 12, 0xffa638);
        this.world.encounters.spawnLandingDust(victim.physics.worldPos, 1.8);
      }
    };

    // Auto-Aim & Combat for every active player
    for (let i = 0; i < count; i++) {
      const sl = slots[i];
      const targets = this.splitTargets;
      targets.length = 0;
      const shared = this.world.encounters.activeTargets;
      for (let j = 0; j < shared.length; j++) targets.push(shared[j]);
      for (let j = 0; j < count; j++) {
        if (j !== i && slots[j].shootTarget.active) {
          targets.push(slots[j].shootTarget);
        }
      }

      const aimPlane = computeAimPlane(sl.cameraRig, sl.physics, samples[i], sl.sidePlane);
      sl.bike.getMuzzleWorldPos(sl.muzzlePos);
      const assisted = sl.autoAim.update(dt, {
        camera: sl.cameraRig.camera,
        targets,
        obstacles: this.world.obstacles,
        riderS: sl.physics.s,
        aim: sl.input.mouseNDC,
        sinceManualAim: sl.input.sinceManualAim,
        muzzlePos: sl.muzzlePos,
        airborne: !sl.physics.grounded,
      });
      if (sl.autoAim.locked && !sl.getPrevAutoAimLocked()) {
        this.audio.playLockOnTick();
      }
      sl.setPrevAutoAimLocked(sl.autoAim.locked);
      if (assisted) sl.input.setAssistedAim(assisted.x, assisted.y);
      sl.combat.setAutoAimed(assisted !== null, sl.autoAim.steadyFor, sl.physics.speed);

      if (!sl.physics.finished && !this.splitWipedOut[sl.idx]) {
        sl.combat.update(
          dt,
          sl.input,
          sl.cameraRig.camera,
          sl.bike,
          !sl.physics.grounded,
          targets,
          () => {
            this.audio.playPistolShot();
            sl.cameraRig.addShake(0.14);
            this.hud.pulseSplitReticleRecoil(sl.idx);
            this.input.rumblePlayer(sl.idx, 0.22, 0.45, 55);
          },
          (trickReload) => {
            this.audio.playReloadClick(trickReload);
            if (trickReload) {
              sl.tricks.pushCallout('AIRBORNE TRICK RELOAD', 100, 'bonus', true);
            }
          },
          (hit) => {
            if (hit.hitTarget.kind === 'rival_rider') {
              const victimIdx = hit.hitTarget.id - 900001;
              if (victimIdx >= 0 && victimIdx < count && victimIdx !== i) {
                handlePvpHit(i, victimIdx, hit.hitPoint);
              }
              return;
            }
            const res = this.world.encounters.handlePlayerShotHit(
              hit,
              !sl.physics.grounded,
              this.world.obstacles,
              sl.tricks,
              sl.idx
            );
            if (res.barrelExploded) {
              this.audio.playExplosion();
              for (let k = 0; k < count; k++) {
                const distK = res.explosionPos ? slots[k].physics.worldPos.distanceTo(res.explosionPos) : 25;
                const minShake = k === i ? 0.25 : 0.15;
                const maxShake = k === i ? 1.1 : 1.0;
                slots[k].cameraRig.addShake(
                  res.explosionShake * THREE.MathUtils.clamp(1.25 - distK / 65, minShake, maxShake)
                );
              }
              if (res.explosionPos) {
                handleBarrelBlastOnOpponents(i, res.explosionPos);
              }
            } else {
              this.audio.playTargetPing(sl.tricks.multiplier);
            }
          },
          aimPlane,
          this.world.obstacles,
          sl.physics.s,
          (pt, norm) => this.world.encounters.spawnObstacleImpact(pt, norm)
        );
      }
    }

    // Update Bandits, Targets, Projectiles & Roost Dust across all active riders
    for (let i = 0; i < count; i++) {
      slots[i].vel.copy(slots[i].physics.renderForwardDir).multiplyScalar(slots[i].physics.speed);
    }
    const extraRiders = this.splitExtraRiders;
    extraRiders.length = Math.min(extraRiders.length, count - 1);
    for (let i = 1; i < count; i++) {
      const sl = slots[i];
      const er = extraRiders[i - 1] ?? (extraRiders[i - 1] = { riding: {} } as ExtraRiderInfo);
      er.s = sl.physics.renderS;
      er.pos = sl.physics.renderPos;
      er.vel = sl.vel;
      er.grounded = sl.physics.grounded;
      er.onWoodBridge = onWoodBridges[i];
      er.assist = sl.physics.assist;
      er.active = !sl.physics.finished && !this.splitWipedOut[sl.idx] && !sl.physics.isRespawning;
      this.fillRidingState(er.riding, sl);
      er.riding.assist = undefined;
    }
    const p1 = slots[0];
    const encRes = this.world.encounters.update(
      dt,
      this.elapsed,
      p1.physics.renderS,
      p1.physics.renderPos,
      p1.vel,
      p1.physics.grounded,
      onWoodBridges[0],
      this.world.obstacles,
      this.fillRidingState(this.splitP1Riding, p1),
      extraRiders
    );
    if (encRes.enemyFired) this.audio.playEnemyShot();
    if (encRes.bulletWhiz) this.audio.playBulletWhiz();
    if (encRes.barrelExploded) {
      this.audio.playExplosion();
      for (let k = 0; k < count; k++) {
        slots[k].cameraRig.addShake(encRes.explosionShake * 0.65);
      }
      if (encRes.chainExplosions) {
        for (const ce of encRes.chainExplosions) {
          if (ce.ownerPlayerIdx !== undefined && ce.ownerPlayerIdx >= 0 && ce.ownerPlayerIdx < count) {
            handleBarrelBlastOnOpponents(ce.ownerPlayerIdx, ce.pos);
          }
        }
      }
    }

    const applyBanditDamage = (sl: ActiveSplitSlot, dmg: number) => {
      if (dmg <= 0 || this.splitWipedOut[sl.idx] || sl.physics.finished) return;
      sl.physics.applyDamage(dmg);
      sl.setDamageFlash(0.85);
      sl.cameraRig.addShake(0.45);
      this.audio.playHitDamage();
      if (sl.physics.hp <= 0) {
        this.splitWipedOut[sl.idx] = true;
        sl.physics.finished = true;
        sl.physics.speed = 0;
      }
    };
    applyBanditDamage(slots[0], encRes.playerHitDamage);
    if (encRes.extraHitDamages) {
      for (let e = 0; e < encRes.extraHitDamages.length; e++) {
        if (slots[e + 1]) applyBanditDamage(slots[e + 1], encRes.extraHitDamages[e]);
      }
    }

    if (this.allSplitRidersDone(slots)) {
      this.finishMultiPlayerRun();
      return;
    }

    // Wind and tyre noise follow the fastest active rider; every rider has their own engine, panned to their pane
    let audioSlotIdx = 0;
    for (let i = 1; i < count; i++) {
      const p = slots[i].physics;
      const best = slots[audioSlotIdx].physics;
      if (!p.isRespawning && !p.finished && (best.isRespawning || p.speed > best.speed)) {
        audioSlotIdx = i;
      }
    }
    this.audio.setEngineVoices(count, this.splitVpLayout);
    const audioSlot = slots[audioSlotIdx];
    const audioCover = this.world.path.tunnelCover(audioSlot.physics.s, audioSlot.physics.branch);
    const slip =
      Math.abs(audioSlot.physics.driftAngle) * 1.85 +
      Math.max(
        audioSlot.input.brakeAxis * 0.8,
        audioSlot.physics.sliding * 1.35,
        audioSlot.physics.wheelSpin * 0.85
      );
    this.audio.updateContinuous(
      !audioSlot.physics.isRespawning,
      audioSlot.physics.speed,
      audioSlot.input.throttle,
      audioSlot.physics.grounded,
      slip,
      audioSlot.physics.surface,
      Boolean(onWoodBridges[audioSlotIdx]),
      audioCover,
      audioSlot.physics.wheelSpin
    );
    for (let i = 0; i < count; i++) {
      const p = slots[i].physics;
      this.audio.updateEngineVoice(i, !p.isRespawning, p.speed, slots[i].input.throttle, p.grounded, p.wheelSpin);
    }

    // Update Split-Screen HUD for all active viewports
    const isCircuit = this.world.path.isCircuit;
    const calcProg = (phys: BikePhysics) =>
      isCircuit
        ? ((((phys.s - 24) % this.world.path.totalLength) + this.world.path.totalLength) %
            this.world.path.totalLength) /
          this.world.path.totalLength
        : (phys.s - 16) / Math.max(1, this.world.path.totalLength - 58);

    this.hud.updateSplitHud({
      runTime: this.runTime,
      muted: this.audio.isMuted,
      collideOn: this.pvpCollide,
      shootOn: this.pvpShoot,
      finishCountdown: this.pvpFinishCountdown,
      players: this.fillSplitHudPlayers(slots, places, calcProg, isCircuit),
    });
  }

  private fillRidingState(out: RidingState, sl: ActiveSplitSlot): RidingState {
    out.braking = sl.input.brake;
    out.throttle = sl.input.throttle;
    out.sliding = sl.physics.sliding;
    out.wheelSpin = sl.physics.wheelSpin;
    out.surface = sl.physics.surface;
    out.assist = sl.physics.assist;
    return out;
  }

  /** Refills one reused HUD snapshot per rider (this runs every split-screen frame). */
  private fillSplitHudPlayers(
    slots: readonly ActiveSplitSlot[],
    places: readonly number[],
    calcProg: (phys: BikePhysics) => number,
    isCircuit: boolean
  ): SplitPlayerHudSnap[] {
    const out = this.splitHudPlayers;
    out.length = Math.min(out.length, slots.length);
    for (let i = 0; i < slots.length; i++) {
      const sl = slots[i];
      const o = out[i] ?? (out[i] = {} as SplitPlayerHudSnap);
      o.place = places[i];
      o.progress = calcProg(sl.physics);
      o.elevation = sl.physics.y;
      o.score = sl.tricks.score;
      o.multiplier = sl.tricks.multiplier;
      o.comboRatio = sl.tricks.comboTimer / sl.tricks.comboMaxDuration;
      o.hp = sl.physics.hp;
      o.speedKmh = sl.physics.speed * 3.6;
      o.overdrive = sl.physics.isOverdrive;
      o.grounded = sl.physics.grounded;
      o.airTime = sl.physics.airTime;
      o.preload = sl.physics.preload;
      o.ammo = sl.combat.ammo;
      o.maxAmmo = sl.combat.maxAmmo;
      o.isReloading = sl.combat.isReloading;
      o.reloadProgress = sl.combat.reloadProgress;
      o.hitMarkerActive = sl.combat.hitMarkerTimer > 0;
      o.hitMarkerCritical = sl.combat.hitMarkerCritical;
      o.cameraMode = sl.cameraRig.mode;
      o.aimLocked = sl.autoAim.locked;
      o.sightHidden = sl.autoAim.enabled && sl.input.sinceManualAim > SIGHT_LINGER;
      o.reticleX = sl.input.mouseScreen.x;
      o.reticleY = sl.input.mouseScreen.y;
      o.isRespawning = sl.physics.isRespawning;
      o.isSpunOut = sl.physics.isSpunOut;
      o.spinoutReason = sl.physics.spinoutReason;
      o.finished = this.splitFinishTimes[sl.idx] !== null;
      o.wipedOut = this.splitWipedOut[sl.idx];
      o.damageFlash = sl.getDamageFlash();
      o.isCircuit = isCircuit;
      o.infiniteLaps = this.world.path.infiniteLaps;
      o.lap = sl.physics.lap;
      o.totalLaps = this.world.path.totalLaps;
    }
    return out;
  }

  private allSplitRidersDone(slots: readonly ActiveSplitSlot[]): boolean {
    for (let i = 0; i < slots.length; i++) {
      const idx = slots[i].idx;
      if (this.splitFinishTimes[idx] === null && !this.splitWipedOut[idx]) return false;
    }
    return true;
  }

  /** Sort comparator returning < 0 when slot `a` ranks ahead of slot `b`. */
  private compareSplitRank(a: ActiveSplitSlot, b: ActiveSplitSlot): number {
    const ta = this.splitFinishTimes[a.idx];
    const tb = this.splitFinishTimes[b.idx];
    if (ta !== null && tb !== null) {
      if (Math.abs(ta - tb) > FINISH_TIE_S) return ta - tb;
      return b.tricks.score - a.tricks.score;
    }
    if (ta !== null) return -1;
    if (tb !== null) return 1;
    const wa = this.splitWipedOut[a.idx];
    const wb = this.splitWipedOut[b.idx];
    if (wa !== wb) return wa ? 1 : -1;
    if (this.world.path.isCircuit && a.physics.lap !== b.physics.lap) {
      return b.physics.lap - a.physics.lap;
    }
    if (Math.abs(b.physics.s - a.physics.s) > 0.05) return b.physics.s - a.physics.s;
    return b.tricks.score - a.tricks.score;
  }

  private finishMultiPlayerRun(): void {
    const slots = this.getActiveSplitSlots();
    if (!slots || slots.length < 2) return;
    const parTime = this.parTime();
    const bonusFor = (finishT: number | null) =>
      finishT !== null ? Math.max(0, Math.round((parTime * 1.4 - finishT) * 45)) : 0;

    const circuit = this.world.path.isCircuit;
    const hotLap = this.world.path.infiniteLaps;
    const entries = slots.map((sl) => {
      const ft = this.splitFinishTimes[sl.idx];
      const wiped = this.splitWipedOut[sl.idx];
      const finalScore = sl.tricks.score + bonusFor(ft);
      const acc =
        sl.combat.shotsFired > 0
          ? Math.round((sl.combat.shotsHit / sl.combat.shotsFired) * 100)
          : 0;
      const standing: SplitStanding = {
        finishTime: ft,
        wiped,
        lap: sl.physics.lap,
        s: sl.physics.s,
        bestLap: sl.physics.bestLapTime,
        score: finalScore,
      };
      return { sl, ft, wiped, finalScore, acc, standing };
    });

    const sorted = [...entries].sort((a, b) => compareSplitStanding(a.standing, b.standing, circuit, hotLap));

    const allWiped = entries.every((e) => e.wiped);
    const isExactTie = !allWiped && compareSplitStanding(sorted[0].standing, sorted[1].standing, circuit, hotLap) === 0;

    const winnerIndex = allWiped || isExactTie ? -1 : sorted[0].sl.idx;
    const ordinal = (p: number) => (p === 1 ? '1ST' : p === 2 ? '2ND' : p === 3 ? '3RD' : `${p}TH`);
    const placeByIdx = new Map<number, number>();
    sorted.forEach((e, rank) => placeByIdx.set(e.sl.idx, rank + 1));

    const headline =
      winnerIndex >= 0
        ? `PLAYER ${winnerIndex + 1} WINS!`
        : allWiped
          ? 'EVERYONE WIPED OUT!'
          : 'DEAD HEAT DRAW!';

    this.splitSeriesRounds++;
    if (winnerIndex >= 0) this.splitSeriesWins[winnerIndex]++;
    const seriesLine = `ROUND ${this.splitSeriesRounds} · SERIES ${this.splitSeriesWins
      .slice(0, this.playerCount)
      .join('-')}`;
    const ruleSummary = `COLLIDE ${this.pvpCollide ? 'ON' : 'OFF'} · PVP SHOT ${this.pvpShoot ? 'ON' : 'OFF'}`;
    // The HUD stays frozen behind the results card: drop the finish countdown and show the final places
    this.pvpFinishCountdown = null;
    const hudPlayers = this.splitHudPlayers;
    for (let i = 0; i < hudPlayers.length && i < slots.length; i++) {
      const idx = slots[i].idx;
      hudPlayers[i].place = placeByIdx.get(idx) ?? hudPlayers[i].place;
      hudPlayers[i].finished = this.splitFinishTimes[idx] !== null;
      hudPlayers[i].wipedOut = this.splitWipedOut[idx];
    }
    this.hud.updateSplitHud({
      runTime: this.runTime,
      muted: this.audio.isMuted,
      collideOn: this.pvpCollide,
      shootOn: this.pvpShoot,
      finishCountdown: null,
      players: hudPlayers,
    });
    this.setPhase('finished');
    this.audio.playRunResult(!allWiped, 'none', false);
    this.hud.showSplitSummary({
      playerCount: this.playerCount as SplitPlayerCount,
      winnerIndex,
      circuit,
      hotLap,
      headline,
      seriesLine,
      eyebrow: `${this.seed} · ${this.currentTheme.displayName.toUpperCase()} · ${ruleSummary}`,
      players: entries.map((e) => {
        const place = placeByIdx.get(e.sl.idx) ?? 1;
        const statusLabel = e.wiped
          ? 'WIPED OUT'
          : hotLap
            ? winnerIndex === e.sl.idx
              ? 'FASTEST LAP'
              : ordinal(place)
          : e.ft !== null
            ? winnerIndex === e.sl.idx
              ? '1ST · WINNER'
              : ordinal(place)
            : winnerIndex === e.sl.idx
              ? 'WINNER'
              : `${ordinal(place)} · DNF`;
        return {
          playerIndex: e.sl.idx,
          place,
          statusLabel,
          score: e.finalScore,
          timeSeconds: e.ft,
          bestLapSeconds: e.sl.physics.bestLapTime,
          lapsCompleted: e.sl.physics.lapTimes.length,
          bestMultiplier: e.sl.tricks.bestMultiplier,
          tricksLanded: e.sl.tricks.tricksLanded,
          pvpSpinouts: this.pvpSpinoutsScored[e.sl.idx],
          accuracyPct: e.acc,
          seriesWins: this.splitSeriesWins[e.sl.idx],
        };
      }),
    });
  }

  private readonly ringArrowScratch: RingArrow = { show: false, fx: 0.5, fy: 0.5, angle: 0, dist: 0 };
  private readonly ringArrowVec = new THREE.Vector3();

  /** Bearing arrow to the next ring for the glider HUD; shown when it is off screen or far away. */
  private gliderRingArrow(gp: GliderPhysics): RingArrow | null {
    const ring = gp.nextRing();
    if (!ring) return null;
    const cam = this.cameraRig.camera;
    const v = this.ringArrowVec.copy(ring.position);
    const dist = v.distanceTo(cam.position);
    v.project(cam);
    return ringArrow(v.x, v.y, v.z, dist, this.ringArrowScratch);
  }

  private stepGliderPlaying(dt: number, gp: GliderPhysics): void {
    this.runTime += dt;
    this.damageFlash = Math.max(0, this.damageFlash - dt * 2.6);

    const fixedStep = 1 / 120;
    this.physicsAccum += dt;
    while (this.physicsAccum >= fixedStep) {
      const ev = gp.step(fixedStep, this.input);
      this.physicsAccum -= fixedStep;

      if (ev.ringPassed) {
        const isSpecial = ev.ringPassed.kind === 'under_bridge' || ev.ringPassed.kind === 'finish';
        this.audio.playRingPass(isSpecial, this.tricks.multiplier);
        this.cameraRig.addShake(isSpecial ? 0.28 : 0.14);
      }
      if (ev.thermalEntered) {
        this.audio.playTrickChime(this.tricks.multiplier);
        this.cameraRig.addShake(0.22);
      }
      if (ev.underBridge) {
        this.audio.playGoalDone();
        this.cameraRig.addShake(0.32);
      }
      if (ev.barrelRollComplete) {
        this.audio.playBarrelRollWhoosh();
        this.audio.playTrickChime(this.tricks.multiplier);
      }
      if (ev.proximityBonus) {
        this.audio.playTrickChime(this.tricks.multiplier);
      }
      if (ev.grazedWall) {
        this.damageFlash = 0.55;
        this.cameraRig.addShake(0.45);
        this.audio.playHitDamage();
      }
      if (ev.crashed) {
        this.damageFlash = 0.95;
        this.cameraRig.addShake(0.85);
        this.audio.playHitDamage();
        this.audio.playLandingThud(1.0);
        this.world.encounters.spawnLandingDust(gp.worldPos, 1.8);
      }
      if (ev.finished) {
        this.finishRun(true);
        return;
      }
      if (gp.hp <= 0) {
        this.finishRun(false);
        return;
      }
    }

    this.world.worldGeo.updateLandmarks(this.elapsed);
    this.world.gliderCourse?.update(this.elapsed, gp.s);
    this.recorder.update(this.runTime, gp);
    this.tally.bestMultiplier = this.tricks.bestMultiplier;
    this.tally.ringsPassed = gp.ringsPassed;
    this.goalsDueIn -= dt;
    if (this.goalsDueIn <= 0) {
      this.goalsDueIn = 0.2;
      this.showGoals();
    }

    gp.updateRenderInterpolation(this.physicsAccum / fixedStep);

    this.glider.root.position.copy(gp.renderPos);
    this.glider.root.quaternion.copy(gp.renderQuat);
    this.world.ghost.update(this.runTime, gp);
    this.glider.setFirstPersonView(this.cameraRig.mode === 'first');
    this.glider.updateVisuals(
      dt,
      gp.speed,
      gp.rollInput,
      gp.pitchInput,
      gp.gLoad,
      gp.inThermal,
      gp.isOverdrive || gp.tucking,
      gp.proximity,
      this.combat.aimWorldPoint
    );

    this.cameraRig.updateGlider(dt, this.elapsed, gp, this.glider, false);
    this.cameraRig.camera.updateMatrixWorld();

    // Aerial Pistol Gunplay (shoot canyon targets, hanging steel plates, explosive barrels & bandits mid-flight!)
    this.glider.getMuzzleWorldPos(this.tmpMuzzlePos);
    const assisted = this.autoAim.update(dt, {
      camera: this.cameraRig.camera,
      targets: this.world.encounters.activeTargets,
      obstacles: this.world.obstacles,
      riderS: gp.s,
      aim: this.input.mouseNDC,
      sinceManualAim: this.input.sinceManualAim,
      muzzlePos: this.tmpMuzzlePos,
      airborne: true,
    });
    if (this.autoAim.locked && !this.prevAutoAimLocked) {
      this.audio.playLockOnTick();
    }
    this.prevAutoAimLocked = this.autoAim.locked;
    if (assisted) this.input.setAssistedAim(assisted.x, assisted.y);
    this.combat.setAutoAimed(assisted !== null, this.autoAim.steadyFor, this.gliderPhysics?.speed ?? 0);

    this.combat.update(
      dt,
      this.input,
      this.cameraRig.camera,
      this.glider,
      true,
      this.world.encounters.activeTargets,
      () => {
        this.audio.playPistolShot();
        this.cameraRig.addShake(0.11);
        this.hud.pulseReticleRecoil();
        this.input.rumblePlayer(0, 0.2, 0.42, 55);
      },
      (trickReload) => {
        this.audio.playReloadClick(trickReload);
        if (trickReload) {
          this.tricks.pushCallout('AIRBORNE TRICK RELOAD', 100, 'bonus', true);
        }
      },
      (hit) => {
        const res = this.world.encounters.handlePlayerShotHit(hit, true, this.world.obstacles);
        if (res.barrelExploded) {
          this.audio.playExplosion();
          const dist = res.explosionPos ? gp.worldPos.distanceTo(res.explosionPos) : 30;
          const prox = THREE.MathUtils.clamp(1.25 - dist / 80, 0.35, 1.15);
          this.cameraRig.addShake(res.explosionShake * prox);
          if (res.explosionPos) {
            this.post.triggerShockwave(res.explosionPos, prox);
          }
        } else {
          this.audio.playTargetPing(this.tricks.multiplier);
        }
      },
      undefined,
      this.world.obstacles,
      gp.s,
      (impactPoint, impactNormal) => {
        this.world.encounters.spawnObstacleImpact(impactPoint, impactNormal);
      }
    );

    // Update Canyon Encounters (targets, barrels, explosions, bandit fire)
    const encRes = this.world.encounters.update(
      dt,
      this.elapsed,
      gp.renderS,
      gp.renderPos,
      gp.velocity,
      false,
      false,
      this.world.obstacles
    );
    if (encRes.enemyFired) this.audio.playEnemyShot();
    if (encRes.bulletWhiz) this.audio.playBulletWhiz();
    if (encRes.barrelExploded) {
      this.audio.playExplosion();
      const dist = encRes.explosionPos ? gp.worldPos.distanceTo(encRes.explosionPos) : 30;
      const prox = THREE.MathUtils.clamp(1.20 - dist / 80, 0.35, 1.10);
      this.cameraRig.addShake(encRes.explosionShake * prox);
      if (encRes.explosionPos) {
        this.post.triggerShockwave(encRes.explosionPos, prox);
      }
    }
    if (encRes.playerHitDamage > 0) {
      gp.applyDamage(encRes.playerHitDamage);
      this.damageFlash = 0.85;
      this.cameraRig.addShake(0.45);
      this.audio.playHitDamage();
      if (gp.hp <= 0) {
        this.finishRun(false);
        return;
      }
    }

    // Stream terrain, props, atmosphere, shadows, soaring audio & speed post-FX
    const speedNorm = THREE.MathUtils.clamp((gp.speed - 14) / 42, 0, 1);
    this.world.worldGeo.updateVisibility(gp.s, gp.renderPos);
    this.world.worldGeo.setRoofsVisible(true);
    this.world.props.updateVisibility(gp.s, gp.renderPos);
    this.world.atmosphere.update(this.cameraRig.camera.position, this.elapsed, speedNorm, 0);
    this.skyRig.update(gp.renderPos, gp.renderForwardDir, this.elapsed);
    this.skyRig.renderFarCascade(
      this.renderer,
      this.scene,
      this.world.worldGeo.group,
      gp.worldPos,
      gp.forwardDir,
      this.shaderUniforms,
      false,
      this.world.props.group
    );
    this.updateCloudLighting();

    this.audio.updateGliderContinuous(
      !gp.isRespawning,
      gp.speed,
      gp.climbRate,
      gp.inThermal,
      gp.roll,
      gp.proximity
    );

    const radialStreak = this.cameraRig.mode === 'third' || this.cameraRig.mode === 'first' ? 1.0 : 0.0;
    this.post.setEffects(
      speedNorm,
      this.damageFlash,
      gp.renderPos,
      this.cameraRig.mode === 'first',
      dt,
      radialStreak
    );

    const progress = (gp.s - 16) / Math.max(1, this.world.path.totalLength - 58);
    this.touchControls.update(
      dt,
      false,
      gp.boostCharge,
      this.combat.ammo,
      this.combat.maxAmmo,
      this.combat.isReloading,
      this.combat.reloadProgress,
      this.autoAim.locked
    );
    this.hud.update({
      elevation: gp.y,
      progress,
      runTime: this.runTime,
      seed: this.seed,
      biomeLabel: this.currentTheme.displayName,
      score: this.tricks.score,
      multiplier: this.tricks.multiplier,
      comboRatio: this.tricks.comboTimer / this.tricks.comboMaxDuration,
      hp: gp.hp,
      speedKmh: gp.speed * 3.6,
      grounded: false,
      airTime: gp.flightTime,
      preload: gp.boostCharge,
      ammo: this.combat.ammo,
      maxAmmo: this.combat.maxAmmo,
      isReloading: this.combat.isReloading,
      reloadProgress: this.combat.reloadProgress,
      hitMarkerActive: this.combat.hitMarkerTimer > 0,
      hitMarkerCritical: this.combat.hitMarkerCritical,
      cameraMode: this.cameraRig.mode,
      muted: this.audio.isMuted,
      trailNote: gp.getFlightCue(),
      ghostDelta: this.world.ghost.delta(this.runTime, gp.s),
      isRespawning: gp.isRespawning,
      damageFlash: this.damageFlash,
      aimLocked: this.autoAim.locked,
      sightHidden: this.autoAim.enabled && this.input.sinceManualAim > SIGHT_LINGER,
      reticleX: this.input.mouseScreen.x,
      reticleY: this.input.mouseScreen.y,
      overdrive: gp.isOverdrive,
      autoAimOn: this.autoAim.enabled,
      assistOn: this.assist,
      isTouch: this.input.isTouchActive,
      isGlider: true,
      ringsPassed: gp.ringsPassed,
      totalRings: gp.totalRings,
      climbRate: gp.climbRate,
      agl: gp.heightAboveRiver,
      pitch: gp.pitch,
      ringArrow: this.gliderRingArrow(gp),
      inThermal: gp.inThermal,
      flaring: gp.flaring,
      tucking: gp.tucking,
      barrelRolling: gp.barrelRolling,
      proximity: gp.proximity,
      boostCharge: gp.boostCharge,
    });
  }

  private currentTrailNote(): { text: string; warning: boolean } | null {
    const { s, speed, branch, assist, grip, wetTyreTimer } = this.physics;
    // Braking in a loop or corkscrew drops the rider off it: never call BRAKE for the bend past the exit from inside one
    const guided = assist || this.cameraRig.mode === 'side' || this.physics.activeStunt !== null;
    const isOverspeedTurn = (note: PaceNote) =>
      !guided &&
      note.turnRadius !== undefined &&
      speed >
        grip.safeSpeed(
          this.world.path.surfaceAt(note.sStart + 5, 'main'),
          note.turnRadius,
          wetTyreTimer > 0 ? Math.min(1, wetTyreTimer / 2.2) : 0
        );
    const note = currentPaceNote(branch === 'main' ? this.paceNotes : this.altPaceNotes, s, speed, isOverspeedTurn, this.world.path);
    if (!note) return null;
    return { text: note.text, warning: isOverspeedTurn(note) };
  }

  /**
   * Dims the real sun light by the cloud shadow at the rider so bike/rider/enemies fall into the same
   * drifting cloud shadow as the terrain (terrain shaders compensate via uCloudSunScale).
   */
  private updateCloudLighting(at?: THREE.Vector3): void {
    const shadowStrength = this.currentTheme?.cloudShadowStrength ?? 0.62;
    const pos = at ?? (this.gliderPhysics ? this.gliderPhysics.worldPos : this.physics.worldPos);
    const scale = sunScaleAt(
      pos,
      this.shaderUniforms.uSunDir.value,
      this.elapsed,
      shadowStrength
    );
    this.shaderUniforms.uCloudSunScale.value = scale;
    this.skyRig.sunLight.intensity = this.skyRig.baseSunIntensity * scale;
    this.updateStorm();
  }

  /** Weather sound bed every frame, plus a lightning strike every 8-25 s (thunder trails it) in monsoon and overcast. */
  private updateStorm(): void {
    const theme = this.currentTheme;
    if (!theme || this.phase !== 'playing') return;
    const cover = this.gliderPhysics ? 0 : this.world.path.tunnelCover(this.physics.s, this.physics.branch);
    this.audio.setWeatherBed(theme.rainIntensity, theme.windStrength, cover);
    const stormy = theme.weatherId === 'monsoon' || theme.weatherId === 'overcast';
    if (!stormy || this.devShotFreezeAt >= 0) {
      this.stormNextAt = -1;
      return;
    }
    const t = this.elapsed;
    // Rescheduled after any time away (title, pause, a new world): a stale due time must not flash on the first frame back
    if (this.stormNextAt < 0 || t < this.stormNextAt - 80 || t > this.stormNextAt + 2) {
      this.stormIndex = 0;
      this.stormNextAt = t + this.stormGap(0);
      this.stormThunderAt = -1;
    }
    if (t >= this.stormNextAt) {
      const k = ++this.stormIndex;
      const power = 0.55 + 0.45 * this.stormRand(k, 3);
      if (!this.reducedMotion) this.skyRig.flash(power, t);
      this.stormThunderAt = t + 0.3 + 2.2 * this.stormRand(k, 5);
      this.stormThunderPower = power * (1 - 0.7 * cover);
      this.stormNextAt = t + this.stormGap(k);
    }
    if (this.stormThunderAt >= 0 && t >= this.stormThunderAt) {
      this.stormThunderAt = -1;
      this.audio.playThunder(this.stormThunderPower);
    }
  }

  /** Allocation-free hash noise in 0..1, stable per seed so a canyon's storm keeps its rhythm. */
  private stormRand(index: number, salt: number): number {
    let h = this.stormSeedHash ^ Math.imul(index + 1, 0x9e3779b1) ^ Math.imul(salt, 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
    h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
    return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
  }

  private stormGap(index: number): number {
    let h = 0;
    for (let i = 0; i < this.seed.length; i++) h = Math.imul(h ^ this.seed.charCodeAt(i), 0x01000193);
    this.stormSeedHash = h;
    // Overcast is dry, so its lightning is rarer (24-75 s) than a monsoon's (8-25 s)
    return (this.currentTheme?.weatherId === 'overcast' ? 3 : 1) * (8 + 17 * this.stormRand(index, 1));
  }

  private finishRun(won: boolean, endReason?: { eyebrow: string; title: string }): void {
    const { totalLength, isCircuit, infiniteLaps, totalLaps, circuitArchetype } = this.world.path;
    const parTime = this.parTime();
    const timeBonus = won
      ? infiniteLaps
        ? this.physics.bestLapTime != null
          ? Math.max(0, Math.round((parTime * 1.4 - this.physics.bestLapTime) * 65))
          : 0
        : Math.max(0, Math.round((parTime * 1.4 - this.runTime) * 45))
      : 0;
    const mutators = this.runMutators;
    const finalScore = Math.round((this.tricks.score + timeBonus) * scoreMultiplier(mutators));
    const acc =
      this.combat.shotsFired > 0
        ? Math.round((this.combat.shotsHit / this.combat.shotsFired) * 100)
        : 0;

    // An endless session has no finish line: laps already banked count even if the rider wipes out.
    const banked = won || (infiniteLaps && this.physics.lapTimes.length > 0);
    this.tally.finishTime = banked ? (infiniteLaps ? (this.physics.bestLapTime ?? this.runTime) : this.runTime) : null;
    this.tally.lapTimes = [...this.physics.lapTimes];
    this.tally.lapsCompleted = this.physics.lapTimes.length;
    this.tally.cleanLaps = this.physics.cleanLaps;
    this.tally.bestLap = this.physics.bestLapTime;
    this.showGoals();
    const goalsDone = this.goals.filter((g) => !g.bonus && goalState(g, this.tally) === 'done').length;
    const medal = medalFor(goalsDone, banked);
    const prevRecord = this.recordAtStart;
    const { newBestTime, newBestLap, newBestScore } = this.recordRun(won, finalScore, medal);
    const unlocked = this.recordCareer(won, medal, isCircuit ? totalLength * this.physics.lapTimes.length : won ? totalLength : Math.min(totalLength, Math.max(0, this.physics.s)));

    const lengthScale = isCircuit
      ? infiniteLaps
        ? Math.max(1, (totalLength * Math.max(1, this.physics.lapTimes.length) * 0.72) / 2300)
        : (totalLength * totalLaps * 0.72) / 2300
      : totalLength / 2300;

    const isGlider = this.isGliderMode && this.gliderPhysics !== null;
    this.setPhase(won ? 'finished' : 'gameover');
    this.audio.playRunResult(won, medal, newBestTime || newBestLap || newBestScore);
    this.hud.showSummary({
      won,
      score: finalScore,
      runTime: this.runTime,
      bestMultiplier: this.tricks.bestMultiplier,
      tricksLanded: isGlider
        ? (this.gliderPhysics?.barrelRollsDone ?? 0) + (this.gliderPhysics?.skimsScored ?? 0) + (this.gliderPhysics?.bridgesUnder ?? 0)
        : this.tricks.tricksLanded,
      // The glider card labels this box TARGETS & RINGS
      eliminations:
        this.world.encounters.banditsEliminated +
        this.world.encounters.targetsHit +
        (isGlider ? (this.gliderPhysics?.ringsPassed ?? 0) : 0),
      accuracyPct: acc,
      parTime,
      lengthScale,
      medal,
      newBestTime,
      newBestScore,
      trickScore: this.tricks.score,
      timeBonus,
      prevBestTime: infiniteLaps ? (prevRecord?.bestLap ?? null) : (prevRecord?.bestTime ?? null),
      isCircuit,
      infiniteLaps,
      archetypeLabel:
        isCircuit && circuitArchetype ? CIRCUIT_ARCHETYPE_LABELS[circuitArchetype] : undefined,
      lapTimes: isCircuit ? [...this.physics.lapTimes] : undefined,
      bestLap: isCircuit ? this.physics.bestLapTime : undefined,
      newBestLap,
      isGlider,
      ringsPassed: this.gliderPhysics?.ringsPassed,
      totalRings: this.gliderPhysics?.totalRings,
      liveriesUnlocked: unlocked,
      mutators: mutators.length ? `${mutatorSummary(mutators)} · SCORE ×${scoreMultiplier(mutators).toFixed(2).replace(/0$/, '')}` : undefined,
      prevBestScore: prevRecord?.bestScore ?? null,
      stats: this.runStatRows(isGlider),
      goals: this.goals.map((g) => ({ text: g.text, state: goalState(g, this.tally) })),
      endReason,
    });
  }

  /** Per-run counts for the results card; rows that stayed at zero are left out. */
  private runStatRows(glider: boolean): { label: string; value: string }[] {
    const t = this.tally;
    const rows: [string, number, string?][] = glider
      ? [
          ['RINGS', t.ringsPassed],
          ['THERMALS', t.thermalsCaught],
          ['BARREL ROLLS', t.barrelRolls],
          ['SKIMS', t.skims],
          ['BRIDGES UNDER', t.bridgesUnder],
        ]
      : [
          ['FLIPS', t.flips],
          ['SPINS', t.spins],
          ['GAPS JUMPED', t.gapsJumped],
          ['CLOSE CALLS', t.closeCalls],
          ['WALL RIDES', t.wallRides],
          ['LONGEST AIR', Math.round(t.longestAir * 10) / 10, ' S'],
          ['BEST JUMP TRICKS', t.bestJump],
          ['HEADSHOTS', t.headshots],
          ['BARRELS', t.barrels],
          ['STUNTS CLEARED', t.stuntsCleared],
          ['BIG MOMENTS', t.bigMomentsSurvived],
          ['GOLD NUGGETS', t.nuggets],
        ];
    return rows.filter(([, n]) => n > 0).map(([label, n, unit]) => ({ label, value: `${n}${unit ?? ''}` }));
  }

  /** Folds the run into the lifetime career; returns the labels of any liveries it just unlocked. */
  private recordCareer(won: boolean, medal: Medal, metres: number): string[] {
    if (import.meta.env.DEV && new URLSearchParams(window.location.search).has('startS')) return [];
    const t = this.tally;
    const unlocked = addRun(this.career, {
      won,
      gold: won && medal === 'gold',
      metres,
      flips: t.flips,
      spins: t.spins,
      gaps: t.gapsJumped,
      headshots: t.headshots,
      barrels: t.barrels,
      rings: t.ringsPassed,
      bestMultiplier: this.tricks.bestMultiplier,
      streak: getDaily(new Date()).streak,
    });
    saveCareer(this.career);
    this.refreshLiveryPicker();
    return unlocked.map((u) => u.label);
  }

  private recordRun(
    won: boolean,
    score: number,
    medal: Medal
  ): { newBestTime: boolean; newBestLap: boolean; newBestScore: boolean } {
    // Test runs dropped in part-way down the canyon don't count
    if (import.meta.env.DEV && new URLSearchParams(window.location.search).has('startS')) {
      return { newBestTime: false, newBestLap: false, newBestScore: false };
    }
    const now = new Date();
    const key = this.recordKey();
    const isCircuit = this.world.path.isCircuit;
    const isInfinite = this.world.path.infiniteLaps;
    const result = saveRun(
      key,
      {
        time: won && !isInfinite ? this.runTime : null,
        bestLap: isCircuit ? this.physics.bestLapTime : null,
        score,
        medal,
      },
      now.getTime()
    );
    if (isCircuit) {
      // Judge against the record from before this run: Hot Lap saves every lap as it goes, which
      // would otherwise hide a record set this session.
      const before = this.recordAtStart;
      const lap = this.physics.bestLapTime;
      result.newBestLap = lap !== null && (before?.bestLap == null || lap < before.bestLap);
      result.newBestScore = score > (before?.bestScore ?? 0);
      if (this.bestLapGhostEncoded && (result.newBestLap || loadGhost(key) === null)) {
        saveGhost(key, this.bestLapGhostEncoded);
      }
    } else if (result.newBestTime) {
      saveGhost(key, this.recorder.encode());
    }
    if (won && this.enemiesEnabled && this.isDailyCanyon(now)) {
      finishDaily(now, this.runMutators.length > 0);
      this.refreshDailyButton();
    }
    return result;
  }

  private gpuProfiler: GpuProfiler | null = null;

  /**
   * Dev harness: mean GPU time per frame, split by render pass, shadow maps and (with `splitScene`) by what the
   * scene pass draws. Timing each draw call adds overhead of its own, so read `splitScene` runs for proportions
   * and plain runs for absolute pass costs.
   */
  private profileGpu(frames = 180, splitScene = false): Promise<GpuProfileResult> {
    this.gpuProfiler ??= new GpuProfiler(this.renderer.getContext() as WebGL2RenderingContext);
    const profiler = this.gpuProfiler;
    return profiler.measure(frames, () => {
      profiler.wrapFrame(this as unknown as { loop: (nowMs: number) => void }, 'loop');
      profiler.wrap(this.renderer.shadowMap, 'render', 'sun shadow map');
      profiler.wrap(this.skyRig, 'renderFarCascade', 'shadow cascades (mid & far)');
      profiler.wrap(this.skyRig, 'update', 'sky update');
      this.post.instrument(profiler);
      if (splitScene) {
        profiler.wrap(this.renderer, 'renderBufferDirect', (...args: unknown[]) =>
          profiler.currentLabel === 'scene'
            ? this.classifySceneDraw(args[4] as THREE.Object3D, args[3] as THREE.Material)
            : null
        );
      }
    });
  }

  private classifySceneDraw(object: THREE.Object3D, material: THREE.Material): string {
    const world = this.worldReady ? this.world : null;
    if (object === this.skyRig.skyMesh) return 'scene: sky & clouds';
    if (world) {
      if (material === world.worldGeo.rockMaterial) return 'scene: rock shader (terrain, cliffs, ramps)';
      if (material === world.worldGeo.mesaMaterial) return 'scene: horizon mesas';
      if (object === world.riverMesh) return 'scene: river';
    }
    for (let node: THREE.Object3D | null = object; node; node = node.parent) {
      if (node === this.bike?.root || node === this.glider?.root) return 'scene: bike & rider';
      if (!world) continue;
      if (node === world.props.group) return 'scene: props, boulders & foliage';
      if (node === world.worldGeo.group) return 'scene: bridges, landmarks & structures';
      if (node === world.atmosphere.group) return 'scene: weather & dust particles';
      if (node === world.encounters.group || node === world.moments.group) {
        return 'scene: enemies, targets & set-pieces';
      }
    }
    return 'scene: other';
  }

  private exposeTelemetry(): void {
    (window as unknown as Record<string, unknown>).__CANYON_RIDE__ = {
      getState: () => ({
        phase: this.phase,
        engineReady: this.engineReady,
        worldReady: this.worldReady,
        loading: {
          active: this.isLoadingWorld,
          percent: Math.round(this.loadingPct),
          stage: this.loadingStage,
          detail: this.loadingDetail,
        },
        mobileLite: this.isMobileLite,
        seed: this.seed,
        route: this.route,
        circuitArchetype: this.worldReady ? this.world.path.circuitArchetype : this.circuitArchetype,
        circuitMode: this.circuitMode,
        infiniteLaps: this.worldReady ? this.world.path.infiniteLaps : this.circuitMode === 'hotlap',
        forgivingGaps: this.forgivingGaps,
        lap: this.worldReady ? this.physics.lap : 1,
        totalLaps: this.worldReady ? this.world.path.totalLaps : 1,
        lapTimes: this.worldReady ? [...this.physics.lapTimes] : [],
        bestLapTime: this.worldReady ? this.physics.bestLapTime : null,
        jumpCrossings: this.worldReady
          ? this.world.path.jumpCrossings.map((jc) => ({
              kind: jc.kind,
              sTakeoff: jc.sTakeoff,
              sLand: jc.sLand,
              label: jc.label,
            }))
          : [],
        collapsedBridgeIds: this.worldReady ? Array.from(this.world.path.collapsedBridgeIds) : [],
        biome: this.currentTheme.biomeId,
        biomeName: this.currentTheme.displayName,
        timeOfDay: this.currentTheme.timeOfDayId,
        timeLabel: this.currentTheme.timeLabel,
        weather: this.currentTheme.weatherId,
        weatherLabel: this.currentTheme.weatherLabel,
        enemiesEnabled: this.enemiesEnabled,
        enemiesOn: this.enemiesOn(),
        mutators: this.runMutators,
        timeAttackLeft: this.mutTimeAttack ? Math.round(this.timeAttackLeft * 10) / 10 : null,
        playerCount: this.playerCount,
        twoPlayerMode: this.isSplitScreen,
        pvpCollide: this.pvpCollide,
        pvpShoot: this.pvpShoot,
        splitLayout: this.splitLayout,
        players:
          this.isSplitScreen && this.worldReady
            ? (this.getActiveSplitSlots() ?? []).map((sl) => ({
                index: sl.idx,
                s: Math.round(sl.physics.s * 10) / 10,
                d: Math.round(sl.physics.d * 100) / 100,
                y: Math.round(sl.physics.y * 10) / 10,
                speedKmh: Math.round(sl.physics.speed * 3.6),
                hp: sl.physics.hp,
                score: sl.tricks.score,
                isSpunOut: sl.physics.isSpunOut,
                pvpSpinoutsScored: this.pvpSpinoutsScored[sl.idx],
                cameraMode: sl.cameraRig.mode,
                nuggets: this.nuggets?.collector.collected[sl.idx] ?? 0,
              }))
            : null,
        nuggets: this.nuggets
          ? {
              collected: this.nuggets.collector.collected[0],
              total: this.nuggets.collector.spots.length,
              spots: this.nuggets.collector.spots.map((n) => ({ s: Math.round(n.s), d: Math.round(n.d * 100) / 100, branch: n.branch, kind: n.kind })),
            }
          : null,
        p1SpunOut: this.worldReady ? this.physics.isSpunOut : false,
        p1PvpSpinoutsScored: this.pvpSpinoutsScored[0],
        autoThrottle: this.autoThrottlePref,
        autoSteering: this.assist,
        autoTricks: this.autoTricks,
        s: this.worldReady ? Math.round((this.gliderPhysics ?? this.physics).s * 10) / 10 : 0,
        d: this.worldReady ? Math.round((this.gliderPhysics ?? this.physics).d * 100) / 100 : 0,
        y: this.worldReady ? Math.round((this.gliderPhysics ?? this.physics).y * 10) / 10 : 535,
        branch: this.worldReady ? (this.gliderPhysics ?? this.physics).branch : 'main',
        glider: this.gliderPhysics
          ? {
              ringsPassed: this.gliderPhysics.ringsPassed,
              totalRings: this.gliderPhysics.totalRings,
              thermalsCaught: this.gliderPhysics.thermalsCaught,
              bridgesUnder: this.gliderPhysics.bridgesUnder,
              barrelRollsDone: this.gliderPhysics.barrelRollsDone,
              skimsScored: this.gliderPhysics.skimsScored,
              climbRate: Math.round(this.gliderPhysics.climbRate * 10) / 10,
              inThermal: this.gliderPhysics.inThermal,
              proximity: Math.round(this.gliderPhysics.proximity * 100) / 100,
              boostCharge: Math.round(this.gliderPhysics.boostCharge * 100) / 100,
              ...(import.meta.env.DEV ? this.devGliderPose(this.gliderPhysics) : {}),
            }
          : null,
        drops: this.worldReady
          ? this.world.path.drops.map((dr) => ({
              sLipStart: dr.sLipStart,
              sLipEnd: dr.sLipEnd,
              dropHeight: Math.round(dr.dropHeight * 10) / 10,
            }))
          : [],
        bridges: this.worldReady
          ? this.world.path.bridges.map((b) => ({
              role: b.role,
              style: b.style,
              branch: b.branch,
              sStart: b.sStart,
              sEnd: b.sEnd,
            }))
          : [],
        speedKmh: this.worldReady ? Math.round((this.gliderPhysics ?? this.physics).speed * 3.6) : 0,
        grounded: this.worldReady ? (this.gliderPhysics ? false : this.physics.grounded) : true,
        airTime: this.worldReady ? Math.round((this.gliderPhysics ? this.gliderPhysics.flightTime : this.physics.airTime) * 100) / 100 : 0,
        hp: this.worldReady ? (this.gliderPhysics ?? this.physics).hp : 100,
        score: this.tricks.score,
        runTime: Math.round(this.runTime * 100) / 100,
        multiplier: this.tricks.multiplier,
        tricksLanded: this.tricks.tricksLanded,
        ammo: this.combat?.ammo ?? 8,
        shotsFired: this.combat?.shotsFired ?? 0,
        shotsHit: this.combat?.shotsHit ?? 0,
        // Auto-aimed shots are settled by dice: the last roll, and how the rolls have gone this ride
        shotDice: this.combat
          ? {
              rolls: this.combat.dice.rolls,
              hits: this.combat.dice.hits,
              crits: this.combat.dice.crits,
              last: { ...this.combat.dice.last },
            }
          : null,
        banditsEliminated: this.worldReady ? this.world.encounters.banditsEliminated : 0,
        bandits: this.worldReady ? this.world.encounters.banditTelemetry() : null,
        tailRiders: this.worldReady ? this.world.moments.tailTelemetry() : [],
        targetsHit: this.worldReady ? this.world.encounters.targetsHit : 0,
        cameraMode: this.cameraRig.mode,
        topCameraDistance: Math.round(this.cameraRig.topDistance * 10) / 10,
        touchActive: this.input.isTouchActive,
        touch: {
          steerStyle: this.touchSteerStyle,
          lineHold: this.touchLineHold,
          autoFire: this.touchAutoFire,
          swapSides: this.touchSwapSides,
          steerAxis: Math.round(this.input.touchSteerAxis * 1000) / 1000,
          steerHold: this.input.steerHold,
          brake: this.input.touchBrake,
          throttle: this.input.touchThrottle,
          jumpHeld: this.input.touchJumpHeld,
          nacHeld: this.input.touchNacHeld,
          superHeld: this.input.touchSuperHeld,
          fireHeld: this.input.touchFireHeld,
        },
        controlSensitivityPct: this.controlSensitivityPct,
        shaderProgramCount: this.renderer.info.programs?.length ?? 0,
        fps: Math.round(this.fpsAvg),
        renderScale: this.dynamicResolution?.scale ?? 1,
        graphicsSettings: { ...this.graphicsSettings },
      }),
      startRun: () => {
        this.audio.unlock();
        if (!this.engineReady) {
          this.initEngineSync();
          this.initTerrainWorker();
          this.startLoop();
        }
        if (!this.worldReady) {
          this.loadGeneration++;
          this.activeTerrainReqId = 0;
          this.pendingTerrainDoneCb = null;
          this.loadSeedWorld(this.seed);
        } else {
          this.restartCurrentSeed();
        }
        this.startPlaying();
      },
      toggleCamera: () => {
        this.toggleCameraMode();
      },
      setCameraMode: (mode: CameraMode) => {
        if (mode === 'third' || mode === 'side' || mode === 'top' || mode === 'first') {
          this.setCameraMode(mode);
        }
      },
      setTopDistance: (dist: number) => {
        return this.cameraRig.setTopDistance(dist);
      },
      setTouchMode: (enabled: boolean) => {
        const on = Boolean(enabled);
        this.input.setTouchMode(on);
        this.hud.syncTouchSetupState(on);
        this.hud.setPhase(this.phase);
        this.touchControls.setPhase(this.phase);
      },
      setControlSensitivity: (pct: number) => {
        this.setControlSensitivity(pct);
      },
      setGraphicsSettings: (patch: Partial<GraphicsSettings>) => {
        this.applyGraphicsSettings({ ...this.graphicsSettings, ...patch });
      },
      setSplitScreenOptions: (opts: {
        playerCount?: PlayerCount;
        enabled?: boolean;
        collide?: boolean;
        shoot?: boolean;
        layout?: SplitLayout;
      }) => {
        if (opts.playerCount !== undefined) this.setPlayerCount(opts.playerCount);
        else if (opts.enabled !== undefined) this.setPlayerCount(opts.enabled ? 2 : 1);
        if (opts.collide !== undefined) this.setPvpCollide(opts.collide);
        if (opts.shoot !== undefined) this.setPvpShoot(opts.shoot);
        if (opts.layout !== undefined) this.setSplitLayout(opts.layout);
      },
      setTwoPlayerOptions: (opts: {
        playerCount?: PlayerCount;
        enabled?: boolean;
        collide?: boolean;
        shoot?: boolean;
        layout?: SplitLayout;
      }) => {
        if (opts.playerCount !== undefined) this.setPlayerCount(opts.playerCount);
        else if (opts.enabled !== undefined) this.setPlayerCount(opts.enabled ? 2 : 1);
        if (opts.collide !== undefined) this.setPvpCollide(opts.collide);
        if (opts.shoot !== undefined) this.setPvpShoot(opts.shoot);
        if (opts.layout !== undefined) this.setSplitLayout(opts.layout);
      },
      openDebugSnapshot: () => {
        this.openDebugSnapshot();
      },
      openControlsModal: (player: PlayerIndex = 0) => {
        this.controlsModal.open(player);
      },
      getControlProfile: () => this.input.getControlProfile(),
      closeDebugSnapshot: () => {
        this.debugModal.close(false);
      },
      setFreeCam: (
        enabled: boolean,
        pose?: {
          x?: number;
          y?: number;
          z?: number;
          yawDeg?: number;
          pitchDeg?: number;
          lookAt?: { x: number; y: number; z: number };
          showRoofs?: boolean;
          hideHud?: boolean;
        }
      ) => {
        if (!this.worldReady) return null;
        if (enabled) {
          if (this.phase !== 'freecam') {
            this.enterFreeCam(this.phase === 'playing' ? 'playing' : 'paused');
          }
          if (pose) {
            if (pose.x !== undefined && pose.y !== undefined && pose.z !== undefined) {
              this.freeCam.setPose(
                this.cameraRig.camera,
                { x: pose.x, y: pose.y, z: pose.z },
                pose.yawDeg,
                pose.pitchDeg
              );
            } else if (pose.yawDeg !== undefined || pose.pitchDeg !== undefined) {
              this.freeCam.setPose(
                this.cameraRig.camera,
                this.freeCam.position,
                pose.yawDeg,
                pose.pitchDeg
              );
            }
            if (pose.lookAt) {
              this.freeCam.lookAt(this.cameraRig.camera, pose.lookAt);
            }
            if (pose.showRoofs !== undefined) this.freeCam.showRoofs = Boolean(pose.showRoofs);
            if (pose.hideHud !== undefined) this.freeCam.hideHud = Boolean(pose.hideHud);
            this.syncFreeCamWorld();
          }
        } else {
          this.exitFreeCam();
        }
        return this.freeCam.getState();
      },
      getFreeCamState: () => this.freeCam.getState(),
      profileGpu: (opts?: { frames?: number; splitScene?: boolean }) =>
        this.profileGpu(opts?.frames, opts?.splitScene),
      ...(import.meta.env.DEV
        ? {
            fastForward: (seconds: number) => this.devFastForward(seconds),
            audioLevel: () => this.audio.outputLevel(),
            gliderRingClearance: () => this.devGliderRingClearance(),
            /** Sets P1's grit to a fraction of full (damage smoke, tail light) without crashing. */
            setHealth: (fraction: number) => {
              if (this.worldReady) this.physics.hp = Math.max(1, this.physics.maxHp * fraction);
            },
            setRockDebug: (bits: number | string) => this.devSetRockDebug(bits),
            getRockDebug: () => ({ mask: ROCK_DEBUG_UNIFORM.value, bits: ROCK_DEBUG_BITS, softwareGl: this.isSoftware }),
            /** Raw app for headless probe scripts (world path, chunks, camera); dev server only */
            __app: this,
          }
        : {}),
    };
  }

  /** DEV: set the rock shader ablation mask; the first call recompiles every material in the scene. */
  private devSetRockDebug(bits: number | string): number {
    if (!import.meta.env.DEV) return 0;
    if (setRockDebugMask(parseRockDebugMask(bits))) {
      this.scene.traverse((o) => {
        const mat = (o as THREE.Mesh).material;
        if (Array.isArray(mat)) mat.forEach((m) => (m.needsUpdate = true));
        else if (mat) mat.needsUpdate = true;
      });
    }
    return ROCK_DEBUG_UNIFORM.value;
  }

  /**
   * DEV: run `seconds` of game time through the frame loop's own step code without rendering between
   * steps, so software-WebGL browsers (2-10 fps, steps clamped to 20 fps) can ride whole runs.
   */
  private async devFastForward(seconds: number): Promise<unknown> {
    if (this.devFastForwarding) throw new Error('fastForward is already running');
    this.devFastForwarding = true;
    try {
      // One frame at the loop's 20 fps clamp: 6 physics steps, then the per-frame updates
      const frameDt = 0.05;
      let left = Math.max(0, seconds);
      let sinceYield = 0;
      while (left > 1e-6 && this.phase === 'playing' && this.worldReady) {
        const dt = Math.min(frameDt, left);
        this.elapsed += dt;
        this.shaderUniforms.uTime.value = this.elapsed;
        this.input.pollGamepad(dt);
        this.input.autoThrottle = this.autoThrottlePref;
        if (this.startHold > 0 || this.startGoTimer > 0) this.stepStartHold(dt);
        else this.stepPlaying(dt);
        this.input.endFrame();
        left -= dt;
        sinceYield += dt;
        if (sinceYield >= 0.1) {
          sinceYield = 0;
          // Lets held keys and page.evaluate through
          await new Promise((r) => setTimeout(r, 0));
        }
      }
    } finally {
      this.devFastForwarding = false;
      this.lastFrameMs = performance.now();
    }
    // Two frames, so the loop has rendered the final pose whichever callback runs first
    for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(() => r(null)));
    return (window as unknown as { __CANYON_RIDE__: { getState: () => unknown } }).__CANYON_RIDE__.getState();
  }

  /**
   * DEV: for each glider ring, the nearest collider (terrain, structures, props) found by rays from the hoop's centre
   * across its disc and 25 m along its axis each way, so a course can be checked against everything the glider hits.
   */
  private devGliderRingClearance(): Array<{ id: number; kind: string; s: number; radius: number; hoop: number | null; axis: number | null }> {
    const gp = this.gliderPhysics;
    if (!gp || !this.worldReady) return [];
    const side = new THREE.Vector3();
    const up = new THREE.Vector3();
    const dir = new THREE.Vector3();
    return gp.course.rings.map((r) => {
      side.set(-r.forward.z, 0, r.forward.x).normalize();
      up.crossVectors(side, r.forward).normalize();
      let hoop: number | null = null;
      for (let k = 0; k < 24; k++) {
        const a = (k / 24) * Math.PI * 2;
        dir.copy(side).multiplyScalar(Math.cos(a)).addScaledVector(up, Math.sin(a));
        const hit = this.world.obstacles.castRay(r.position, dir, r.radius + 1.5, r.s);
        if (hit && (hoop === null || hit.distance < hoop)) hoop = hit.distance;
      }
      let axis: number | null = null;
      for (const sgn of [-1, 1]) {
        const hit = this.world.obstacles.castRay(r.position, dir.copy(r.forward).multiplyScalar(sgn), 25, r.s);
        if (hit && (axis === null || hit.distance < axis)) axis = hit.distance;
      }
      return { id: r.id, kind: r.kind, s: Math.round(r.s), radius: r.radius, hoop, axis };
    });
  }

  /** DEV: where the glider is and the next hoop it has not threaded, so a headless autopilot can fly the course. */
  private devGliderPose(gp: GliderPhysics): Record<string, unknown> {
    const next = gp.course.rings.find((r) => !r.passed && !r.missed);
    return {
      hp: gp.hp,
      ribbonsCleared: gp.ribbonsCleared,
      pos: { x: gp.worldPos.x, y: gp.worldPos.y, z: gp.worldPos.z },
      yaw: gp.yaw,
      speed: gp.speed,
      finished: gp.finished,
      missedRings: gp.course.rings.filter((r) => r.missed && !r.passed).map((r) => r.id),
      nextRing: next
        ? { id: next.id, kind: next.kind, s: next.s, radius: next.radius, x: next.position.x, y: next.position.y, z: next.position.z, fx: next.forward.x, fz: next.forward.z }
        : null,
    };
  }

  private applyFreeCamHash(): void {
    const raw = window.location.hash.replace(/^#/, '');
    if (!raw.startsWith('fc=') || !this.worldReady) return;
    const nums = raw
      .slice(3)
      .split(',')
      .map((v) => parseFloat(v.trim()));
    if (nums.length < 3 || !nums.every((n) => Number.isFinite(n))) return;
    if (this.phase !== 'freecam') {
      this.enterFreeCam(this.phase === 'playing' ? 'playing' : 'paused');
    }
    const pos = { x: nums[0], y: nums[1], z: nums[2] };
    if (nums.length >= 6) {
      this.freeCam.setPose(this.cameraRig.camera, pos);
      this.freeCam.lookAt(this.cameraRig.camera, { x: nums[3], y: nums[4], z: nums[5] });
    } else {
      this.freeCam.setPose(this.cameraRig.camera, pos, nums[3], nums[4]);
    }
    this.syncFreeCamWorld();
  }

  private consumePendingUrlFreeCam(): void {
    const req = this.pendingUrlFreeCam;
    if (!req || !this.worldReady) {
      this.applyFreeCamHash();
      return;
    }
    this.pendingUrlFreeCam = null;
    this.enterFreeCam('paused');
    if (req.pos || req.yawDeg !== undefined || req.pitchDeg !== undefined) {
      this.freeCam.setPose(
        this.cameraRig.camera,
        req.pos ?? this.freeCam.position,
        req.yawDeg,
        req.pitchDeg
      );
    }
    if (req.target) {
      this.freeCam.lookAt(this.cameraRig.camera, req.target);
    }
    this.syncFreeCamWorld();
    this.applyFreeCamHash();
  }

  private enterFreeCam(returnPhase: GamePhase): void {
    if (!this.worldReady || this.phase === 'freecam') return;
    this.phaseBeforeFreeCam = returnPhase === 'freecam' || returnPhase === 'debug' ? 'paused' : returnPhase;
    this.bike?.setFirstPersonView(false);
    this.glider?.setFirstPersonView(false);
    this.freeCam.enterFromCamera(this.cameraRig.camera);
    this.input.consumeMouseDragDelta();
    this.input.consumeWheelDelta();
    this.setPhase('freecam');
    this.syncFreeCamWorld();
  }

  private exitFreeCam(): void {
    if (this.phase !== 'freecam') return;
    this.freeCam.exit(this.cameraRig.camera);
    this.world?.worldGeo.setRoofsVisible(this.cameraRig.mode === 'third' || this.cameraRig.mode === 'first');
    if (this.phaseBeforeFreeCam === 'playing') {
      this.startPlaying();
    } else {
      this.setPhase(this.phaseBeforeFreeCam);
    }
  }

  private nearestTrackSForWorldPoint(pos: THREE.Vector3): number {
    const samples = this.world.path.samples;
    if (samples.length === 0) return this.physics?.s ?? 0;
    let bestIdx = 0;
    let bestD2 = Infinity;
    for (let i = 0; i < samples.length; i += 4) {
      const p = samples[i].trailPos;
      const dx = pos.x - p.x;
      const dz = pos.z - p.z;
      const dy = (pos.y - p.y) * 0.35;
      const d2 = dx * dx + dz * dz + dy * dy;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestIdx = i;
      }
    }
    const lo = Math.max(0, bestIdx - 4);
    const hi = Math.min(samples.length - 1, bestIdx + 4);
    for (let i = lo; i <= hi; i++) {
      const p = samples[i].trailPos;
      const dx = pos.x - p.x;
      const dz = pos.z - p.z;
      const dy = (pos.y - p.y) * 0.35;
      const d2 = dx * dx + dz * dz + dy * dy;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestIdx = i;
      }
    }
    return samples[bestIdx].s;
  }

  private syncFreeCamWorld(dt = 0.016): void {
    if (!this.worldReady) return;
    const cam = this.cameraRig.camera;
    const nearS = this.nearestTrackSForWorldPoint(cam.position);
    const fwd = this.tmpFreeCamFwd.set(0, 0, -1).applyQuaternion(cam.quaternion).normalize();
    this.world.worldGeo.updateVisibility(nearS, cam.position);
    this.world.worldGeo.setRoofsVisible(this.freeCam.showRoofs, true);
    this.world.props.updateVisibility(nearS, cam.position);
    this.world.atmosphere.update(cam.position, this.elapsed, 0, 0);
    this.world.worldGeo.updateLandmarks(this.elapsed);
    this.skyRig.update(cam.position, fwd, this.elapsed);
    this.skyRig.renderFarCascade(
      this.renderer,
      this.scene,
      this.world.worldGeo.group,
      cam.position,
      fwd,
      this.shaderUniforms,
      false,
      this.world.props.group
    );
    this.updateCloudLighting();
    this.post.setEffects(0, 0, cam.position, false, dt);
    this.hud.updateFreeCamHud(
      cam.position,
      nearS,
      this.freeCam.speed,
      this.freeCam.showRoofs,
      this.freeCam.hideHud
    );
  }

  private stepFreeCam(dt: number, wheelSteps: number): void {
    const drag = this.input.consumeMouseDragDelta();
    let speedWheel = wheelSteps;
    if (this.input.isDown('Equal') || this.input.isDown('NumpadAdd')) {
      speedWheel -= dt * 5.0;
    }
    if (this.input.isDown('Minus') || this.input.isDown('NumpadSubtract')) {
      speedWheel += dt * 5.0;
    }
    const forward = (this.input.isDown('KeyW') ? 1 : 0) - (this.input.isDown('KeyS') ? 1 : 0);
    const right = (this.input.isDown('KeyD') ? 1 : 0) - (this.input.isDown('KeyA') ? 1 : 0);
    const up =
      (this.input.isDown('KeyE') || this.input.isDown('Space') ? 1 : 0) -
      (this.input.isDown('KeyQ') || this.input.isDown('KeyC') || this.input.isDown('ControlLeft') ? 1 : 0);
    const keyYaw = (this.input.isDown('ArrowRight') ? 1 : 0) - (this.input.isDown('ArrowLeft') ? 1 : 0);
    const keyPitch = (this.input.isDown('ArrowUp') ? 1 : 0) - (this.input.isDown('ArrowDown') ? 1 : 0);
    const fast = this.input.isDown('ShiftLeft') || this.input.isDown('ShiftRight');
    const slow = this.input.isDown('AltLeft') || this.input.isDown('AltRight');

    this.freeCam.update(
      dt,
      {
        forward,
        right,
        up,
        lookDx: drag.dx,
        lookDy: drag.dy,
        keyYaw,
        keyPitch,
        fast,
        slow,
        speedWheelSteps: speedWheel,
      },
      this.cameraRig.camera
    );
    this.syncFreeCamWorld(dt);
  }

  private openDebugSnapshot(): void {
    if (this.phase === 'debug' || !this.engineReady) return;
    this.phaseBeforeDebug = this.phase;
    // Render one clean frame synchronously right before reading the WebGL framebuffer (never blank!)
    if (this.world?.riverMesh) {
      syncRiverSceneDepth(this.world.riverMesh, this.post.getSceneDepthState());
    }
    this.post.render();
    const screenshot = captureCanvasPng(this.canvas);

    const ctx: DebugSnapshotContext = {
      scene: this.scene,
      camera: this.cameraRig.camera,
      cameraMode: this.cameraRig.mode,
      isFreeCam: this.phaseBeforeDebug === 'freecam',
      bikeRoot: this.isGliderMode ? this.glider.root : this.bike.root,
      path: this.worldReady ? this.world.path : null,
      worldGeo: this.worldReady ? this.world.worldGeo : null,
      props: this.worldReady ? this.world.props : null,
      riverMesh: this.worldReady ? this.world.riverMesh : null,
      encountersGroup: this.worldReady ? this.world.encounters.group : null,
      physics: this.worldReady ? this.physics : null,
      theme: this.currentTheme,
      seed: this.seed,
      route: this.route,
      circuitArchetypeSetting: this.circuitArchetype,
      circuitMode: this.circuitMode,
      forgivingGaps: this.forgivingGaps,
      customOptions: this.customOptions,
      assist: this.assist,
      autoThrottle: this.autoThrottlePref,
      autoTricks: this.autoTricks,
      autoAim: this.autoAim.enabled,
      enemiesEnabled: this.enemiesEnabled,
      phaseBeforeDebug: this.phaseBeforeDebug,
      runTime: this.runTime,
      fps: this.fpsAvg,
      isSoftware: this.isSoftware,
      isMobileLite: this.isMobileLite,
      renderScale: this.dynamicResolution?.scale ?? 1,
      graphicsSettings: { ...this.graphicsSettings },
      currentSectionName: null,
      paceNoteText: this.worldReady ? this.currentTrailNote()?.text ?? null : null,
    };
    const snapshot = buildDebugSnapshot(ctx);
    this.setPhase('debug');
    this.debugModal.open(screenshot, snapshot, ctx, this.phaseBeforeDebug);
  }
}

new CanyonRideApp();
