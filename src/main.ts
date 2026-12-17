import * as THREE from 'three';
import { generateRandomSeedString } from './core/SeededRandom';
import { InputManager } from './core/InputManager';
import { installZoomGuard } from './core/ZoomGuard';
import { AudioEngine } from './core/AudioEngine';
import { createStrataColumn, createStrataLUTTexture } from './world/StrataProfile';
import {
  CanyonBiomeId,
  CanyonCustomOptions,
  CanyonTheme,
  CIRCUIT_ARCHETYPES,
  CIRCUIT_ARCHETYPE_LABELS,
  CircuitArchetype,
  CircuitMode,
  Route,
  TimeOfDayId,
  WeatherId,
  createCanyonTheme,
  resolveCircuitArchetype,
} from './world/CanyonTheme';
import { CanyonPath } from './world/CanyonPath';
import { buildPaceNotes, currentPaceNote, PaceNote } from './world/PaceNotes';
import { createProceduralRockTextures, ProceduralRockTextureSet } from './shaders/ProceduralRockTextures';
import {
  createCanyonShaderUniforms,
  CanyonShaderUniforms,
  setCanyonBiomeMaterial,
} from './shaders/CanyonRockMaterial';
import { createSkyEnvironment, SkyEnvironmentRig } from './world/SkyEnvironment';
import { createRiverMesh, syncRiverSceneDepth } from './world/RiverMesh';
import { sunScaleAt } from './world/CloudShadows';
import {
  assembleCanyonWorldFromPayload,
  buildCanyonWorld,
  CanyonWorldGeometry,
} from './world/CanyonGenerator';
import type { CanyonTerrainPayload } from './world/CanyonTerrainKernel';
import type {
  TerrainWorkerRequest,
  TerrainWorkerResponse,
} from './world/CanyonTerrainWorker';
import { buildCanyonProps, PropInstancerRig } from './world/PropInstancer';
import { createCliffProbe } from './world/CliffProbe';
import { buildCanyonAtmosphere, CanyonAtmosphereRig } from './world/CanyonAtmosphere';
import { WorldObstacleIndex } from './world/WorldObstacles';
import { createPostProcessing, detectSoftwareWebGL, PostPipeline } from './shaders/PostProcessing';
import { DirtBike } from './entities/DirtBike';
import { HangGlider } from './entities/HangGlider';
import { TrickSystem } from './entities/TrickSystem';
import { BikePhysics } from './entities/BikePhysics';
import { GliderPhysics } from './entities/GliderPhysics';
import { buildGliderCourse, GliderCourseRig } from './world/GliderCourse';
import { AutoAim } from './entities/AutoAim';
import { BigMoments } from './entities/BigMoments';
import { GhostRecorder, GhostRider } from './entities/GhostRider';
import { chooseGoals, createTally, Goal, goalState, Medal, medalFor, tallyCallout } from './core/Goals';
import { dailySeed, finishDaily, getDaily, getRecord, loadGhost, saveGhost, saveRun } from './core/RunRecords';
import { LAYOUT_VERSION } from './world/RunLayout';
import type { MomentHooks } from './entities/moments/Moment';
import { PistolCombat } from './entities/PistolCombat';
import { EncounterManager } from './entities/EncounterManager';
import { CameraMode, CameraRig } from './camera/CameraRig';
import { formatTime, HUDController, GamePhase } from './ui/HUDController';
import { TouchControls } from './ui/TouchControls';
import { DebugModal } from './ui/DebugModal';
import {
  buildDebugSnapshot,
  captureCanvasPng,
  installDebugErrorRecorder,
  type DebugSnapshotContext,
} from './debug/DebugSnapshot';
import { IS_MOBILE_LITE } from './core/DeviceProfile';
import { DynamicResolution } from './core/DynamicResolution';
import {
  DEFAULT_GRAPHICS_SETTINGS,
  GRAPHICS_PRESETS,
  GRAPHICS_STORAGE_KEY,
  parseAoQuality,
  parseGraphicsSettings,
  parseShadowQuality,
  type GraphicsPreset,
  type GraphicsSettings,
} from './core/GraphicsSettings';

const ASSIST_KEY = 'canyonride_assist_v1';
const AUTO_AIM_KEY = 'canyonride_autoaim_v1';
const AUTO_GAS_KEY = 'canyonride_autothrottle_v2';
const AUTO_TRICKS_KEY = 'canyonride_autotricks_v1';
const FORGIVING_GAPS_KEY = 'canyonride_forgiving_gaps_v1';
const CIRCUIT_MODE_KEY = 'canyonride_circuit_mode_v1';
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

class CanyonRideApp {
  private readonly canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly input = new InputManager();
  private readonly audio = new AudioEngine();
  private readonly hud = new HUDController();
  private readonly touchControls: TouchControls;
  private readonly debugModal: DebugModal;
  private phaseBeforeDebug: GamePhase = 'playing';

  private readonly isSoftware: boolean;
  private readonly isMobileLite = IS_MOBILE_LITE;
  private strataLUT: THREE.DataTexture;
  private readonly rockTextures: ProceduralRockTextureSet;
  private readonly shaderUniforms: CanyonShaderUniforms;
  private readonly skyRig: SkyEnvironmentRig;
  private readonly cameraRig: CameraRig;
  private readonly post: PostPipeline;

  private readonly bike = new DirtBike();
  private readonly glider = new HangGlider();
  private readonly tricks = new TrickSystem();
  private readonly combat: PistolCombat;

  private world!: WorldBundle;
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
  private prevAutoAimLocked = false;
  private prevGoalDone: boolean[] = [];
  private goalsDueIn = 0;
  private paceNotes: PaceNote[] = [];
  private route: Route = 'descent';
  private circuitArchetype: CircuitArchetype | 'auto' = 'auto';
  private circuitMode: CircuitMode = 'race';
  /** Default false (STRICT): multi-level chasm & step-up jumps have no bailout bridges unless toggled ON. */
  private forgivingGaps = false;
  private bestLapGhostSamples: Int16Array | null = null;
  private bestLapGhostEncoded: string | null = null;
  private lapBestTime = Infinity;
  private lapMutationBadge: string | null = null;
  private goals: Goal[] = [];
  private tally = createTally();
  private readonly recorder = new GhostRecorder();
  private readonly autoAim = new AutoAim();
  private damageFlash = 0;
  private elapsed = 0;
  private lastFrameMs = performance.now();
  private physicsAccum = 0;
  private fpsAvg = 60;
  private slowFrameStreak = 0;
  private adaptiveFastMode = false;
  /** Desktop only, and off for deterministic ?shot= captures. */
  private dynamicResolution: DynamicResolution | null = null;
  private devShotFreezeAt = -1;
  private worldReady = false;
  private loadedWorldKey = '';
  private terrainWorker: Worker | null = null;
  private terrainReqCounter = 0;
  private activeTerrainReqId = 0;
  private pendingTerrainDoneCb: (() => void) | null = null;
  private readonly tmpTitleAim = new THREE.Vector3();
  private readonly tmpPlayerVel = new THREE.Vector3();
  private readonly tmpMuzzlePos = new THREE.Vector3();
  private readonly tmpSidePlane = { point: new THREE.Vector3(), normal: new THREE.Vector3() };

  constructor() {
    installDebugErrorRecorder();
    this.debugModal = new DebugModal({
      onClose: (goToPauseMenu) => {
        if (goToPauseMenu) {
          this.setPhase('paused');
        } else if (this.phaseBeforeDebug === 'playing') {
          this.startPlaying();
        } else {
          this.setPhase(this.phaseBeforeDebug);
        }
      },
    });
    // Allow sharing canyon seeds & custom biome/time/weather via URL query parameters
    const params = new URLSearchParams(window.location.search);
    const urlSeed = params.get('seed');
    if (params.has('daily')) {
      this.seed = dailySeed(new Date());
      this.hud.seedInput.value = this.seed;
    } else if (urlSeed && urlSeed.trim().length > 0) {
      this.seed = urlSeed.trim().toUpperCase().slice(0, 20);
      this.hud.seedInput.value = this.seed;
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
    this.autoThrottlePref = this.loadSwitch(AUTO_GAS_KEY, urlAutoGas, false);
    this.input.autoThrottle = this.autoThrottlePref;
    this.autoTricks = this.loadSwitch(AUTO_TRICKS_KEY, params.get('autotricks'), true);
    this.tricks.autoTricks = this.autoTricks;
    if (urlEnemies === 'off' || urlEnemies === 'false' || urlEnemies === '0') {
      this.enemiesEnabled = false;
    }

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
    this.hud.setCircuitModeUI(this.circuitMode);
    this.hud.setRouteUI(this.route);
    this.hud.setCircuitArchetypeUI(this.circuitArchetype);
    this.hud.setForgivingGapsUI(this.forgivingGaps);
    this.hud.setAssistUI(this.assist);
    this.hud.setAutoAimUI(this.autoAim.enabled);
    this.hud.setAutoGasUI(this.autoThrottlePref);
    this.hud.setAutoTricksUI(this.autoTricks);
    this.hud.setMutedUI(this.audio.isMuted);
    this.hud.setBlurSettingsUI(this.motionBlurPct, this.depthBlurPct);
    this.hud.setGraphicsSettingsUI(this.graphicsSettings);
    this.hud.setRenderScaleUI(1, this.graphicsSettings.dynamicRes);
    this.touchControls = new TouchControls(this.input, this.canvas);
    this.touchControls.setGliderMode(this.isGliderMode);
    installZoomGuard(() => this.phase === 'playing');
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
      this.hud.setPhase(this.phase);
      this.touchControls.setPhase(this.phase);
    });

    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      // On mobile TBDR GPUs (iPhone/iPad/Android), native tile-memory MSAA is virtually free while avoiding HalfFloat post-FX targets!
      antialias: this.isMobileLite,
      powerPreference: 'high-performance',
    });
    this.isSoftware = detectSoftwareWebGL(this.renderer);
    this.renderer.setPixelRatio(this.renderPixelRatio());
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = this.isSoftware ? THREE.BasicShadowMap : THREE.PCFShadowMap;
    // Khronos PBR Neutral keeps sandstone hue/saturation faithful (ACES pushes oranges toward neon, AgX greys them out)
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 0.92;

    this.strataLUT = createStrataLUTTexture();
    // 8x looks the same as 16x on these surfaces but is much cheaper across the rock shader's many samples
    const maxAniso = this.isSoftware ? 1 : Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    this.rockTextures = createProceduralRockTextures(maxAniso, this.renderer, this.isMobileLite);
    if (this.isSoftware) this.rockTextures.setFastFilterMode();
    this.shaderUniforms = createCanyonShaderUniforms(this.strataLUT, this.rockTextures);
    this.skyRig = createSkyEnvironment(
      this.scene,
      this.renderer,
      this.shaderUniforms.uSunDir.value,
      this.isSoftware
    );
    this.cameraRig = new CameraRig(window.innerWidth / Math.max(1, window.innerHeight));
    const parsedCam = this.parseCameraModeParam(urlCam);
    if (parsedCam) {
      this.cameraRig.setMode(parsedCam);
    }
    const urlZoom = params.get('zoom');
    if (urlZoom !== null && !Number.isNaN(parseFloat(urlZoom))) {
      this.cameraRig.setTopDistance(parseFloat(urlZoom), true);
    }
    this.hud.setCameraModeUI(this.cameraRig.mode);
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

    this.bike.bindMacroLighting(this.shaderUniforms);
    this.glider.bindMacroLighting(this.shaderUniforms);
    this.glider.root.visible = false;
    this.glider.trailGroup.visible = false;
    this.scene.add(this.bike.root, this.glider.root, this.glider.trailGroup);
    this.combat = new PistolCombat(this.scene);

    this.tricks.setCalloutListener((item) => {
      this.hud.pushCallout(item);
      tallyCallout(this.tally, item);
    });

    // Apply initial desert sky & title preview immediately so the first frame paints an interactive menu + sky in <50ms!
    this.currentTheme = createCanyonTheme(this.seed, this.customOptions);
    this.renderer.toneMappingExposure = this.currentTheme.exposure;
    this.skyRig.applyTheme(this.currentTheme, this.renderer, this.scene);
    this.skyRig.setLiveVolumetricClouds(this.graphicsSettings.liveClouds);
    this.updateBiomePreviewTag(this.currentTheme, this.seed);

    this.initTerrainWorker();
    this.bindUI();
    this.hud.setPhase('title');

    window.addEventListener('resize', () => this.handleResize());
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
    if (!isDevShot && !this.isSoftware && !this.isMobileLite) {
      this.dynamicResolution = new DynamicResolution(
        this.renderer.getContext() as WebGL2RenderingContext,
        this.graphicsSettings.dynamicRes
      );
    }
    if (isDevShot) {
      this.loadSeedWorld(this.seed);
      this.setupDevShotMode();
    } else {
      // Yield 1 animation frame so the browser paints the interactive, scrollable Title Screen immediately,
      // then sculpt the canyon terrain off-thread in CanyonTerrainWorker!
      this.hud.setStartButtonLoading(true);
      requestAnimationFrame(() => {
        if (!this.worldReady && this.activeTerrainReqId === 0) {
          this.requestSeedWorldAsync(this.seed, () => {
            this.hud.setStartButtonLoading(false);
          });
        }
      });
    }

    requestAnimationFrame((t) => this.loop(t));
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
      this.hud.setBiomePreview(baseName, theme.timeLabel, theme.weatherLabel);
    }
  }

  private computeWorldKey(cleanSeed: string): string {
    const way =
      this.route === 'climb'
        ? '|climb'
        : this.route === 'glider'
          ? '|glider'
          : this.route === 'circuit'
            ? `|circuit${this.circuitMode === 'hotlap' ? '|hotlap' : ''}|${this.circuitArchetype}|${this.forgivingGaps ? 'forgiving' : 'strict'}`
            : '';
    return `${cleanSeed}${way}|${this.customOptions.biome ?? 'auto'}|${this.customOptions.timeOfDay ?? 'auto'}|${this.customOptions.weather ?? 'auto'}`;
  }

  private initTerrainWorker(): void {
    if (typeof Worker === 'undefined') return;
    try {
      this.terrainWorker = new Worker(
        new URL('./world/CanyonTerrainWorker.ts', import.meta.url),
        { type: 'module' }
      );
      this.terrainWorker.onmessage = (ev: MessageEvent<TerrainWorkerResponse>) => {
        const { reqId, payload } = ev.data;
        if (reqId !== this.activeTerrainReqId) return;
        this.activeTerrainReqId = 0;
        this.loadSeedWorld(payload.seed, payload);
        this.hud.setStartButtonLoading(false);
        const cb = this.pendingTerrainDoneCb;
        this.pendingTerrainDoneCb = null;
        if (cb) cb();
      };
      this.terrainWorker.onerror = () => {
        this.terrainWorker?.terminate();
        this.terrainWorker = null;
        if (this.activeTerrainReqId !== 0) {
          this.activeTerrainReqId = 0;
          const cb = this.pendingTerrainDoneCb;
          this.pendingTerrainDoneCb = null;
          this.loadSeedWorld(this.seed);
          this.hud.setStartButtonLoading(false);
          if (cb) cb();
        }
      };
    } catch {
      this.terrainWorker = null;
    }
  }

  /**
   * Builds a new canyon seed/theme asynchronously inside CanyonTerrainWorker.ts (zero UI/camera freeze!),
   * falling back seamlessly to synchronous generation if Web Workers are unavailable.
   */
  private requestSeedWorldAsync(seedStr: string, onComplete?: () => void): void {
    const cleanSeed = seedStr.trim().toUpperCase() || 'KAIBAB-402';
    this.seed = cleanSeed;
    this.hud.seedInput.value = cleanSeed;
    const expectedKey = this.computeWorldKey(cleanSeed);
    if (this.world && this.loadedWorldKey === expectedKey && this.activeTerrainReqId === 0) {
      this.restartCurrentSeed();
      if (onComplete) onComplete();
      return;
    }

    if (!this.terrainWorker) {
      this.loadSeedWorld(cleanSeed);
      if (onComplete) onComplete();
      return;
    }

    const preview = createCanyonTheme(cleanSeed, this.customOptions);
    this.updateBiomePreviewTag(preview, cleanSeed, true);
    const reqId = ++this.terrainReqCounter;
    this.activeTerrainReqId = reqId;
    this.pendingTerrainDoneCb = onComplete ?? null;
    const msg: TerrainWorkerRequest = {
      reqId,
      seed: cleanSeed,
      customOptions: {
        ...this.customOptions,
        route: this.route,
        circuitArchetype: this.circuitArchetype,
        circuitMode: this.circuitMode,
        forgivingGaps: this.forgivingGaps,
      },
      mobileLite: this.isMobileLite,
    };
    this.terrainWorker.postMessage(msg);
  }

  private loadSeedWorld(seedStr: string, workerPayload?: CanyonTerrainPayload): void {
    const cleanSeed = seedStr.trim().toUpperCase() || 'KAIBAB-402';
    this.seed = cleanSeed;
    this.hud.seedInput.value = cleanSeed;
    this.loadedWorldKey = this.computeWorldKey(cleanSeed);

    if (this.world) {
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
    }

    const theme = createCanyonTheme(cleanSeed, this.customOptions);
    this.currentTheme = theme;
    const strataColumn = createStrataColumn(theme.formations, cleanSeed);

    if (this.strataLUT) this.strataLUT.dispose();
    this.strataLUT = strataColumn.texture;
    this.shaderUniforms.uStrataLUT.value = strataColumn.texture;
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
      forgivingGaps: this.forgivingGaps,
      infiniteLaps: this.circuitMode === 'hotlap',
    });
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
    const encounters = new EncounterManager(path, this.shaderUniforms, this.tricks, this.enemiesEnabled);
    encounters.onBarricadeBreach = (id) => {
      this.world?.worldGeo.setBarricadeBreached(id, true);
      this.physics?.grantOverdrive(2.6, 2.8);
    };

    const moments = new BigMoments({
      path,
      uniforms: this.shaderUniforms,
      hooks: this.createMomentHooks(theme),
      bike: this.bike,
      decks: worldGeo.bridges.decks,
      boulder: props.rockVariantGeos[0],
      cliffAt: createCliffProbe(path, worldGeo.terrainColliders),
      encounters: () => this.world.encounters,
      enemiesEnabled: () => this.enemiesEnabled,
    });
    const ghost = new GhostRider(path, this.isGliderMode ? this.glider : this.bike);
    const gliderCourse = this.isGliderMode ? buildGliderCourse(path, this.shaderUniforms) : null;
    this.scene.add(worldGeo.group, riverMesh, props.group, atmosphere.group, encounters.group, moments.group, ghost.root);
    if (gliderCourse) {
      this.scene.add(gliderCourse.group);
    }
    worldGeo.group.updateMatrixWorld(true);
    props.group.updateMatrixWorld(true);
    const obstacles = new WorldObstacleIndex(
      worldGeo.terrainColliders,
      props.rockVariantGeos,
      props.boulderChunks,
      [...worldGeo.solidStructures, ...props.solidSigns],
      path.isCircuit
    );
    this.world = { path, worldGeo, riverMesh, props, atmosphere, encounters, moments, ghost, obstacles, gliderCourse };
    this.hud.setCircuitMap(path);
    worldGeo.setLapMutationState(1);
    this.lapMutationBadge = null;
    this.lapBestTime = Infinity;
    this.bestLapGhostSamples = null;
    this.bestLapGhostEncoded = null;

    this.physics = new BikePhysics(path, this.tricks, worldGeo.sampleTerrainSurface);
    this.physics.assist = this.assist;
    this.physics.autoThrottle = this.autoThrottlePref;
    this.physics.resetToStart();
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
    this.refreshChallenge();
    this.applyDevStartOffset();
    this.tricks.resetRun();
    this.combat.reset();
    this.runTime = 0;
    this.physicsAccum = 0;
    this.damageFlash = 0;
    this.hud.clearCallouts();

    if (this.isGliderMode && this.gliderPhysics) {
      this.bike.root.visible = false;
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
    this.worldReady = true;
    this.dynamicResolution?.pause(performance.now(), 2500);
    this.hud.setStartButtonLoading(false);
    // Pre-compile explosion shaders asynchronously on desktop (skipped on mobile where NUM_POINT_LIGHTS is 0!)
    encounters.prewarm(this.renderer, this.cameraRig.camera, this.scene);
  }

  private bindUI(): void {
    this.hud.startBtn.addEventListener('click', () => {
      this.audio.unlock();
      this.hud.startBtn.blur();
      const inputSeed = this.hud.seedInput.value.trim().toUpperCase() || this.seed;
      const expectedKey = this.computeWorldKey(inputSeed);
      if (!this.worldReady || (this.activeTerrainReqId !== 0 && inputSeed === this.seed)) {
        this.hud.setStartButtonLoading(true);
        if (this.activeTerrainReqId !== 0 && inputSeed === this.seed) {
          this.pendingTerrainDoneCb = () => {
            this.hud.setStartButtonLoading(false);
            this.startPlaying();
          };
        } else {
          this.requestSeedWorldAsync(inputSeed, () => {
            this.hud.setStartButtonLoading(false);
            this.startPlaying();
          });
        }
        return;
      }
      if (this.loadedWorldKey !== expectedKey) {
        this.hud.setStartButtonLoading(true);
        this.requestSeedWorldAsync(inputSeed, () => {
          this.hud.setStartButtonLoading(false);
          this.startPlaying();
        });
      } else {
        this.restartCurrentSeed();
        this.startPlaying();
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
      this.route = 'descent';
      this.hud.setRouteUI(this.route);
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

    for (const pill of this.hud.enemyPills) {
      pill.addEventListener('click', () => {
        pill.blur();
        const nextEnabled = pill.dataset.enemies !== 'off';
        if (nextEnabled !== this.enemiesEnabled) {
          this.enemiesEnabled = nextEnabled;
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
      this.changeRoute(nextRoute, () => this.startPlaying());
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

    this.hud.pauseMuteBtn?.addEventListener('click', () => {
      this.audio.unlock();
      this.hud.pauseMuteBtn?.blur();
      const muted = this.audio.toggleMute();
      this.hud.setMutedUI(muted);
    });

    this.hud.pauseDebugBtn?.addEventListener('click', () => {
      this.hud.pauseDebugBtn?.blur();
      this.openDebugSnapshot();
    });

    this.hud.finishMenuBtn?.addEventListener('click', () => {
      this.audio.unlock();
      this.setPhase('title');
    });

    this.hud.touchZoomInBtn?.addEventListener('click', () => {
      this.cameraRig.adjustTopDistance(-2.0);
    });
    this.hud.touchZoomOutBtn?.addEventListener('click', () => {
      this.cameraRig.adjustTopDistance(2.0);
    });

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
      const muted = this.audio.toggleMute();
      this.hud.setMutedUI(muted);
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
        if (this.physics.lapTimes.length > 0) {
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
      this.startPlaying();
    });

    this.hud.newCanyonBtn.addEventListener('click', () => {
      this.audio.unlock();
      this.requestSeedWorldAsync(generateRandomSeedString(), () => this.startPlaying());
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

  private applyBlurSettings(motionPct: number, depthPct: number, persist = true): void {
    this.motionBlurPct = THREE.MathUtils.clamp(Math.round(motionPct), 0, 200);
    this.depthBlurPct = THREE.MathUtils.clamp(Math.round(depthPct), 0, 200);
    this.hud.setBlurSettingsUI(this.motionBlurPct, this.depthBlurPct);
    this.post.setBlurSettings(this.motionBlurPct / 100, this.depthBlurPct / 100);
    if (persist) this.persistGraphicsStorage();
  }

  private applyGraphicsSettings(next: GraphicsSettings, persist = true): void {
    const prev = this.graphicsSettings;
    const visualChanged =
      prev.gtao !== next.gtao ||
      prev.ssgi !== next.ssgi ||
      prev.liveClouds !== next.liveClouds ||
      prev.volumetricFog !== next.volumetricFog ||
      prev.reflections !== next.reflections ||
      prev.shadows !== next.shadows ||
      prev.taa !== next.taa;

    this.graphicsSettings = { ...next };
    this.hud.setGraphicsSettingsUI(this.graphicsSettings);

    if (!this.isSoftware && !this.isMobileLite) {
      this.post.setGraphicsSettings(this.graphicsSettings);
      this.skyRig.setLiveVolumetricClouds(this.graphicsSettings.liveClouds);
      this.skyRig.setShadowQuality(this.graphicsSettings.shadows, this.shaderUniforms);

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

  /** Best times, medals & ghosts are kept per canyon, and apart for Assist/Side-guided & Peaceful (no-enemy) runs. */
  private recordKey(): string {
    return `${LAYOUT_VERSION}|${this.loadedWorldKey}${this.runAssisted ? '|assist' : ''}${this.enemiesEnabled ? '' : '|peaceful'}`;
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
    this.runAssisted = this.assist || (!this.isGliderMode && this.cameraRig.mode === 'side');
    const key = this.recordKey();
    this.goals = chooseGoals(
      this.world.path,
      this.parTime(),
      this.enemiesEnabled,
      this.gliderPhysics?.totalRings ?? 0
    );
    this.tally = createTally();
    this.prevGoalDone = this.goals.map(() => false);
    this.recorder.reset();
    this.world.ghost.load(loadGhost(key));
    this.showGoals(false);

    const record = getRecord(key);
    const parts: string[] = [];
    if (record && record.medal !== 'none') parts.push(`${record.medal.toUpperCase()} MEDAL`);
    if (record?.bestTime != null) parts.push(`BEST ${formatTime(record.bestTime)}`);
    if (this.world.path.isCircuit && record?.bestLap != null) {
      parts.push(`BEST LAP ${formatTime(record.bestLap)}`);
    }
    if (record && record.bestScore > 0) parts.push(`${record.bestScore.toLocaleString()} PTS`);
    this.hud.setRecordLine(parts.join(' · '));
    const { streak, doneToday } = getDaily(new Date());
    this.hud.setDailyButton(streak, doneToday);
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

  private changeRoute(route: Route, onReady?: () => void): void {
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
    if (this.route === 'circuit') {
      const targetSeed = this.hud.seedInput.value.trim().toUpperCase() || this.seed;
      const wasPaused = this.phase === 'paused';
      this.requestSeedWorldAsync(targetSeed, wasPaused ? () => this.startPlaying() : undefined);
    }
  }

  private setAutoAim(enabled: boolean): void {
    this.autoAim.enabled = enabled;
    this.autoAim.reset();
    this.prevAutoAimLocked = false;
    this.hud.setAutoAimUI(enabled);
    this.saveSwitch(AUTO_AIM_KEY, enabled);
  }

  private setAutoGas(enabled: boolean): void {
    this.autoThrottlePref = enabled;
    this.input.autoThrottle = enabled;
    if (this.physics) this.physics.autoThrottle = enabled;
    this.hud.setAutoGasUI(enabled);
    this.saveSwitch(AUTO_GAS_KEY, enabled);
  }

  private setAutoTricks(enabled: boolean): void {
    this.autoTricks = enabled;
    this.tricks.autoTricks = enabled;
    this.hud.setAutoTricksUI(enabled);
    this.saveSwitch(AUTO_TRICKS_KEY, enabled);
  }

  private setAssist(enabled: boolean): void {
    this.assist = enabled;
    this.hud.setAssistUI(enabled);
    if (this.physics) this.physics.assist = enabled;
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
    const encounters = new EncounterManager(
      this.world.path,
      this.shaderUniforms,
      this.tricks,
      this.enemiesEnabled
    );
    encounters.onBarricadeBreach = (id) => {
      this.world?.worldGeo.setBarricadeBreached(id, true);
      this.physics?.grantOverdrive(2.6, 2.8);
    };
    this.world.encounters = encounters;
    this.scene.add(encounters.group);
  }

  private restartCurrentSeed(): void {
    const expectedKey = this.computeWorldKey(this.seed);
    if (!this.world || this.loadedWorldKey !== expectedKey) {
      this.loadSeedWorld(this.seed);
      return;
    }
    // Fast (<3ms) run reset: static terrain, DEM shadows, bridges, river, props & obstacle BVH are immutable!
    this.world.path.collapsedBridgeIds.clear();
    this.world.path.breachedBarricades.clear();
    this.world.worldGeo.resetBarricades();
    this.world.worldGeo.setLapMutationState(1);
    this.shaderUniforms.uHazeDensity.value = this.currentTheme.hazeDensity;
    this.lapMutationBadge = null;
    this.lapBestTime = Infinity;
    this.bestLapGhostSamples = null;
    this.bestLapGhostEncoded = null;
    this.reloadEncounters();
    this.physics.resetToStart();
    if (this.isGliderMode && this.gliderPhysics) {
      this.gliderPhysics.resetToStart();
    }
    this.applyDevStartOffset();
    this.tricks.resetRun();
    this.combat.reset();
    this.runTime = 0;
    this.physicsAccum = 0;
    this.damageFlash = 0;
    this.hud.clearCallouts();
    this.hud.hideSection();
    this.refreshChallenge();

    if (this.isGliderMode && this.gliderPhysics) {
      this.bike.root.visible = false;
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

  private startPlaying(): void {
    this.physicsAccum = 0;
    if (this.worldReady) {
      this.physics.snapInterpolationToCurrent();
      this.gliderPhysics?.snapInterpolationToCurrent();
      if (this.isGliderMode) this.glider.resetTrails();
    }
    this.input.resetCenterAim();
    this.autoAim.reset();
    this.setPhase('playing');
  }

  private setPhase(phase: GamePhase): void {
    this.phase = phase;
    this.input.isPlaying = phase === 'playing';
    this.hud.setPhase(phase);
    if (phase === 'playing') {
      this.dynamicResolution?.pause(performance.now(), 2000);
    } else if (phase === 'paused' || phase === 'title') {
      this.hud.setRenderScaleUI(this.dynamicResolution?.scale ?? 1, this.graphicsSettings.dynamicRes);
    }
    if (phase === 'title' && this.worldReady) this.refreshChallenge();
    this.touchControls.setPhase(phase);
    if (phase !== 'playing') {
      this.audio.updateContinuous(false, 0, false, true, 0);
      this.audio.updateGliderContinuous(false, 0, 0, false, 0, 0);
      this.audio.setRumble(0);
    }
  }

  private parseCameraModeParam(raw: string | null | undefined): CameraMode | null {
    const val = raw?.toLowerCase();
    if (val === 'third' || val === 'side' || val === 'first') return val;
    if (val === 'top' || val === 'above' || val === 'overhead') return 'top';
    return null;
  }

  private setCameraMode(mode: CameraMode): void {
    const next = this.cameraRig.setMode(mode);
    this.bike.setFirstPersonView(next === 'first');
    this.glider.setFirstPersonView(next === 'first');
    this.hud.setCameraModeUI(next);
    if (next === 'side' && !this.isGliderMode) {
      if (this.phase === 'playing') this.runAssisted = true;
      else if (this.phase === 'title' && this.worldReady) this.refreshChallenge();
    } else if (this.phase === 'title' && this.worldReady) {
      this.refreshChallenge();
    }
  }

  private toggleCameraMode(): void {
    const mode = this.cameraRig.toggleMode();
    this.bike.setFirstPersonView(mode === 'first');
    this.glider.setFirstPersonView(mode === 'first');
    this.hud.setCameraModeUI(mode);
    if (mode === 'side' && !this.isGliderMode && this.phase === 'playing') this.runAssisted = true;
    else if (this.phase === 'title' && this.worldReady) this.refreshChallenge();
  }

  private renderPixelRatio(): number {
    if (this.isSoftware) return 1.0;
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
    this.post.resize(w, h, pr);
    this.input.syncAimOnResize();
  }

  private loop(nowMs: number): void {
    try {
      const frameWallMs = nowMs - this.lastFrameMs;
    const rawDt = Math.min(0.05, Math.max(0.001, frameWallMs / 1000));
    this.lastFrameMs = nowMs;
    this.elapsed += rawDt;
    const instFps = 1 / rawDt;
    this.fpsAvg = this.fpsAvg * 0.94 + instFps * 0.06;

    // Poll standard HTML5 Gamepad API (if connected) & keep auto-throttle synced across desktop & touch
    this.input.pollGamepad(rawDt);
    this.input.autoThrottle = this.autoThrottlePref;
    if (this.physics) this.physics.autoThrottle = this.autoThrottlePref;

    // Debug Bug Snapshot modal hotkey (F9 or ` Backtick): pauses game & captures clean frame + full AI context
    if (this.input.debugSnapshotJustPressed) {
      if (this.phase === 'debug') {
        this.debugModal.close(false);
      } else {
        this.openDebugSnapshot();
      }
    } else if (this.phase === 'debug') {
      if (this.input.wasPressed('Escape')) {
        this.debugModal.close(false);
      }
    } else {
      // Global hotkeys (gated by active phase)
      if (this.input.wasPressed('KeyT') && (this.phase === 'playing' || this.phase === 'title')) {
        this.setAutoAim(!this.autoAim.enabled);
        this.hud.showToast(this.autoAim.enabled ? 'AUTO-AIM ON · [T]' : 'AUTO-AIM OFF · [T]');
      }
      if (this.input.wasPressed('KeyM')) {
        this.audio.unlock();
        const muted = this.audio.toggleMute();
        this.hud.setMutedUI(muted);
      }
      if (
        (this.input.wasPressed('KeyV') || this.input.wasPressed('KeyC') || this.input.cameraToggleJustPressed) &&
        (this.phase === 'playing' || this.phase === 'title' || this.phase === 'paused')
      ) {
        this.toggleCameraMode();
      }
      if (this.input.pauseJustPressed) {
        if (this.phase === 'playing') this.setPhase('paused');
        else if (this.phase === 'paused') this.setPhase('playing');
        else if (this.phase === 'finished' || this.phase === 'gameover') this.setPhase('title');
      }
      if (
        this.input.quickRestartJustPressed &&
        this.worldReady &&
        (this.phase === 'playing' || this.phase === 'paused' || this.phase === 'finished' || this.phase === 'gameover')
      ) {
        this.audio.unlock();
        this.restartCurrentSeed();
        this.startPlaying();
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
      if (this.input.isDown('Minus') || this.input.isDown('NumpadSubtract')) {
        zoomSteps += rawDt * 5.5;
      }
      if (this.input.isDown('Equal') || this.input.isDown('NumpadAdd')) {
        zoomSteps -= rawDt * 5.5;
      }
      if (Math.abs(zoomSteps) > 1e-4) {
        this.cameraRig.adjustTopDistance(zoomSteps);
      }
    }

    this.shaderUniforms.uTime.value = this.elapsed;
    const dynActive = this.phase === 'playing' && this.worldReady;
    this.dynamicResolution?.beginFrame(dynActive);

    if (this.phase === 'playing' && this.worldReady) {
      this.stepPlaying(rawDt);
      if (this.devShotFreezeAt > 0 && this.runTime >= this.devShotFreezeAt) {
        this.devShotFreezeAt = -1;
        this.input.forceThrottle = false;
        this.setPhase('paused');
      }
    } else if (this.phase === 'title') {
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

    if (this.worldReady) {
      if (this.isGliderMode) {
        this.bike.root.visible = false;
        this.glider.root.visible = true;
        this.glider.trailGroup.visible = true;
      } else if (!this.bike.root.visible) {
        this.bike.root.visible = true;
        this.glider.root.visible = false;
        this.glider.trailGroup.visible = false;
      }
    }

    if (this.world?.riverMesh) {
      syncRiverSceneDepth(this.world.riverMesh, this.post.getSceneDepthState());
    }
    this.post.render();
    if (this.dynamicResolution?.endFrame(nowMs, frameWallMs, dynActive)) {
      this.handleResize();
      this.hud.setRenderScaleUI(this.dynamicResolution.scale, this.graphicsSettings.dynamicRes);
      this.slowFrameStreak = 0;
    }
    if (!this.isSoftware && !this.adaptiveFastMode) {
      // Only fall back to the direct (no post-processing) path on SUSTAINED very low frame rates
      // (~1.2s below ~10 fps). Short hitches from shader compiles / chunk streaming no longer
      // permanently switch off blur, bloom & grading mid-run.
      if (frameWallMs > 100 && frameWallMs < 1500 && !document.hidden) {
        this.slowFrameStreak++;
        if (this.slowFrameStreak >= 12) {
          console.warn('[CanyonRide] Sustained low frame rate: switching to fast direct-render mode');
          this.adaptiveFastMode = true;
          this.dynamicResolution = null;
          this.post.forceDirectRender();
          this.rockTextures.setFastFilterMode();
          this.renderer.setPixelRatio(1.0);
          this.renderer.setSize(window.innerWidth, Math.max(1, window.innerHeight));
          this.renderer.shadowMap.type = THREE.BasicShadowMap;
          this.skyRig.sunLight.shadow.mapSize.set(512, 512);
          this.skyRig.sunLight.shadow.bias = -0.0008;
          this.skyRig.sunLight.shadow.normalBias = 0.24;
          this.skyRig.sunLight.shadow.map?.dispose();
          this.skyRig.sunLight.shadow.map = null;
          this.world.worldGeo.rockMaterial.envMapIntensity = 0.25;
          this.world.worldGeo.mesaMaterial.envMapIntensity = 0.25;
        }
      } else {
        this.slowFrameStreak = 0;
      }
    }
      this.input.endFrame();
    } finally {
      // Always reschedule next frame in finally so an unexpected error can never hard-freeze the render loop!
      if (this.isSoftware || this.adaptiveFastMode) {
        window.setTimeout(() => requestAnimationFrame((t) => this.loop(t)), 30);
      } else {
        requestAnimationFrame((t) => this.loop(t));
      }
    }
  }

  private stepPlaying(dt: number): void {
    if (this.isGliderMode && this.gliderPhysics) {
      this.stepGliderPlaying(dt, this.gliderPhysics);
      return;
    }
    this.runTime += dt;
    this.damageFlash = Math.max(0, this.damageFlash - dt * 2.6);

    // Fixed-timestep bike physics (120Hz)
    const fixedStep = 1 / 120;
    this.physicsAccum += dt;
    while (this.physicsAccum >= fixedStep) {
      const pEvents = this.physics.step(fixedStep, this.input, this.cameraRig.mode === 'side', this.elapsed);
      this.physicsAccum -= fixedStep;

      if (pEvents.landed) {
        this.audio.playLandingThud(pEvents.landed.grade === 'clean' ? 0.65 : 1.0);
        this.world.encounters.spawnLandingDust(
          this.physics.worldPos,
          pEvents.landed.grade === 'clean' ? 1.0 : 1.6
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
      }

      if (pEvents.hitHazard) {
        const { crashed } = pEvents.hitHazard;
        this.damageFlash = crashed ? 0.95 : 0.5;
        this.cameraRig.addShake(crashed ? 0.8 : 0.4);
        this.audio.playHitDamage();
        this.audio.playLandingThud(1);
        this.world.encounters.spawnLandingDust(this.physics.worldPos, crashed ? 2 : 1.2);
      }

      if (pEvents.enteredSection) {
        const { id, name, finale, type } = pEvents.enteredSection;
        if (type !== 'chase' || this.enemiesEnabled) {
          const total = this.world.path.layout.sections.length;
          this.hud.showSection(name, finale ? 'FINALE' : `SECTION ${id + 1} OF ${total}`);
        }
      }

      if (pEvents.cleanSection) this.audio.playTrickChime(this.tricks.multiplier);

      if (pEvents.thermalBoost) {
        this.audio.playTrickChime(this.tricks.multiplier + 1);
        this.cameraRig.addShake(0.32);
        this.world.encounters.spawnLandingDust(this.physics.worldPos, 1.5);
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
          if (this.bestLapGhostSamples && (ev.newBestLap || !this.world.ghost.hasRecording)) {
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
            this.tricks.pushCallout('LAP CHAIN BONUS', 250 * this.tricks.multiplier, 'bonus', false);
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
          const splitNote =
            ev.newBestLap || this.physics.bestLapTime === null
              ? '★ NEW BEST LAP!'
              : `+${(ev.lapTime - this.physics.bestLapTime).toFixed(1)}S VS BEST`;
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
      onWoodBridge
    );

    // Update Camera BEFORE aiming/shooting so raycaster uses current view matrix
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
        surface: this.physics.surface,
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
    const speedNorm = Math.min(1, this.physics.speed / 31);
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
      Math.abs(this.physics.headingOffset) * 1.4 + Math.max(this.input.brake ? 0.8 : 0, this.physics.sliding * 1.3);
    this.audio.updateContinuous(
      !this.physics.isRespawning,
      this.physics.speed,
      this.input.throttle,
      this.physics.grounded,
      slip,
      this.physics.surface,
      Boolean(onWoodBridge),
      tunnelCover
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
      this.physics.grounded,
      this.physics.preload,
      this.combat.ammo,
      this.combat.maxAmmo,
      this.combat.isReloading
    );
    this.hud.update({
      elevation: this.physics.y,
      progress,
      runTime: this.runTime,
      seed: this.seed,
      biomeLabel:
        isCircuit && this.world.path.circuitArchetype
          ? CIRCUIT_ARCHETYPE_LABELS[this.world.path.circuitArchetype]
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
      mutationBadge: this.lapMutationBadge,
      playerPos: this.physics.renderPos,
      playerFwd: this.physics.renderForwardDir,
      ghostPos: this.world.ghost.mapPos,
      ghostVisible: this.world.ghost.mapVisible,
    });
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
      false,
      gp.boostCharge,
      this.combat.ammo,
      this.combat.maxAmmo,
      this.combat.isReloading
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
    if (branch !== 'main') return null;
    const guided = assist || this.cameraRig.mode === 'side';
    const isOverspeedTurn = (note: PaceNote) =>
      !guided &&
      note.turnRadius !== undefined &&
      speed >
        grip.safeSpeed(
          this.world.path.surfaceAt(note.sStart + 5, 'main'),
          note.turnRadius,
          wetTyreTimer > 0 ? Math.min(1, wetTyreTimer / 2.2) : 0
        );
    const note = currentPaceNote(this.paceNotes, s, speed, isOverspeedTurn, this.world.path);
    if (!note) return null;
    return { text: note.text, warning: isOverspeedTurn(note) };
  }

  /**
   * Dims the real sun light by the cloud shadow at the rider so bike/rider/enemies fall into the same
   * drifting cloud shadow as the terrain (terrain shaders compensate via uCloudSunScale).
   */
  private updateCloudLighting(): void {
    const shadowStrength = this.currentTheme?.cloudShadowStrength ?? 0.62;
    const pos = this.gliderPhysics ? this.gliderPhysics.worldPos : this.physics.worldPos;
    const scale = sunScaleAt(
      pos,
      this.shaderUniforms.uSunDir.value,
      this.elapsed,
      shadowStrength
    );
    this.shaderUniforms.uCloudSunScale.value = scale;
    this.skyRig.sunLight.intensity = this.skyRig.baseSunIntensity * scale;
  }

  private finishRun(won: boolean): void {
    const { totalLength, isCircuit, infiniteLaps, totalLaps, circuitArchetype } = this.world.path;
    const parTime = this.parTime();
    const timeBonus = won
      ? infiniteLaps
        ? this.physics.bestLapTime != null
          ? Math.max(0, Math.round((parTime * 1.4 - this.physics.bestLapTime) * 65))
          : 0
        : Math.max(0, Math.round((parTime * 1.4 - this.runTime) * 45))
      : 0;
    const finalScore = this.tricks.score + timeBonus;
    const acc =
      this.combat.shotsFired > 0
        ? Math.round((this.combat.shotsHit / this.combat.shotsFired) * 100)
        : 0;

    this.tally.finishTime = won ? (infiniteLaps ? (this.physics.bestLapTime ?? this.runTime) : this.runTime) : null;
    this.tally.lapTimes = [...this.physics.lapTimes];
    this.tally.lapsCompleted = this.physics.lapTimes.length;
    this.tally.cleanLaps = this.physics.cleanLaps;
    this.tally.bestLap = this.physics.bestLapTime;
    this.showGoals();
    const goalsDone = this.goals.filter((g) => goalState(g, this.tally) === 'done').length;
    const medal = medalFor(goalsDone, won);
    const { newBestTime, newBestLap, newBestScore } = this.recordRun(won, finalScore, medal);

    const lengthScale = isCircuit
      ? infiniteLaps
        ? Math.max(1, (totalLength * Math.max(1, this.physics.lapTimes.length) * 0.72) / 2300)
        : (totalLength * totalLaps * 0.72) / 2300
      : totalLength / 2300;

    const isGlider = this.isGliderMode && this.gliderPhysics !== null;
    this.setPhase(won ? 'finished' : 'gameover');
    this.hud.showSummary({
      won,
      score: finalScore,
      runTime: this.runTime,
      bestMultiplier: this.tricks.bestMultiplier,
      tricksLanded: isGlider
        ? (this.gliderPhysics?.barrelRollsDone ?? 0) + (this.gliderPhysics?.skimsScored ?? 0) + (this.gliderPhysics?.bridgesUnder ?? 0)
        : this.tricks.tricksLanded,
      eliminations: this.world.encounters.banditsEliminated + this.world.encounters.targetsHit,
      accuracyPct: acc,
      parTime,
      lengthScale,
      medal,
      newBestTime,
      newBestScore,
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
    });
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
      if ((result.newBestLap || result.newBestTime) && this.bestLapGhostEncoded) {
        saveGhost(key, this.bestLapGhostEncoded);
      }
    } else if (result.newBestTime) {
      saveGhost(key, this.recorder.encode());
    }
    const defaultDailyEnv =
      (!this.customOptions.biome || this.customOptions.biome === 'auto') &&
      (!this.customOptions.timeOfDay || this.customOptions.timeOfDay === 'auto') &&
      (!this.customOptions.weather || this.customOptions.weather === 'auto');
    if (won && this.route === 'descent' && this.seed === dailySeed(now) && this.enemiesEnabled && defaultDailyEnv) {
      const { streak } = finishDaily(now);
      this.hud.setDailyButton(streak, true);
    }
    return result;
  }

  private exposeTelemetry(): void {
    (window as unknown as Record<string, unknown>).__CANYON_RIDE__ = {
      getState: () => ({
        phase: this.phase,
        worldReady: this.worldReady,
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
        multiplier: this.tricks.multiplier,
        tricksLanded: this.tricks.tricksLanded,
        ammo: this.combat.ammo,
        shotsFired: this.combat.shotsFired,
        shotsHit: this.combat.shotsHit,
        banditsEliminated: this.worldReady ? this.world.encounters.banditsEliminated : 0,
        targetsHit: this.worldReady ? this.world.encounters.targetsHit : 0,
        cameraMode: this.cameraRig.mode,
        topCameraDistance: Math.round(this.cameraRig.topDistance * 10) / 10,
        touchActive: this.input.isTouchActive,
        shaderProgramCount: this.renderer.info.programs?.length ?? 0,
        fps: Math.round(this.fpsAvg),
        renderScale: this.dynamicResolution?.scale ?? 1,
        graphicsSettings: { ...this.graphicsSettings },
      }),
      startRun: () => {
        this.audio.unlock();
        if (!this.worldReady) {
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
        this.input.setTouchMode(Boolean(enabled));
        this.hud.setPhase(this.phase);
        this.touchControls.setPhase(this.phase);
      },
      setGraphicsSettings: (patch: Partial<GraphicsSettings>) => {
        this.applyGraphicsSettings({ ...this.graphicsSettings, ...patch });
      },
      openDebugSnapshot: () => {
        this.openDebugSnapshot();
      },
      closeDebugSnapshot: () => {
        this.debugModal.close(false);
      },
    };
  }

  private openDebugSnapshot(): void {
    if (this.phase === 'debug') return;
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
