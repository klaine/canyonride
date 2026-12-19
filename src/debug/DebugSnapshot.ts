import * as THREE from 'three';
import type { CameraMode } from '../camera/CameraRig';
import type { BikePhysics } from '../entities/BikePhysics';
import type { CanyonPath, PathBranch } from '../world/CanyonPath';
import {
  CIRCUIT_ARCHETYPE_LABELS,
  type CanyonCustomOptions,
  type CanyonTheme,
  type CircuitArchetype,
  type CircuitMode,
  type Route,
} from '../world/CanyonTheme';
import type { CanyonWorldGeometry } from '../world/CanyonGenerator';
import type { PropInstancerRig } from '../world/PropInstancer';
import type { GraphicsSettings } from '../core/GraphicsSettings';

export interface DebugErrorEntry {
  time: string;
  source: string;
  message: string;
}

const recentErrors: DebugErrorEntry[] = [];
let errorRecorderInstalled = false;

/** Installs lightweight global error + console.error ring buffer (max 12 entries) for bug reports. */
export function installDebugErrorRecorder(): void {
  if (errorRecorderInstalled || typeof window === 'undefined') return;
  errorRecorderInstalled = true;

  const push = (source: string, message: string) => {
    const clean = message.trim().slice(0, 260);
    if (!clean) return;
    recentErrors.push({
      time: new Date().toISOString().slice(11, 19),
      source,
      message: clean,
    });
    if (recentErrors.length > 12) recentErrors.shift();
  };

  window.addEventListener('error', (ev) => {
    push('window.error', ev.message || String(ev.error ?? 'Unknown error'));
  });
  window.addEventListener('unhandledrejection', (ev) => {
    push('promise', ev.reason instanceof Error ? ev.reason.message : String(ev.reason ?? 'Unhandled rejection'));
  });

  const origError = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    const safeFormat = (a: unknown): string => {
      if (a instanceof Error) return a.message;
      if (typeof a === 'string') return a;
      try {
        return JSON.stringify(a);
      } catch {
        return String(a);
      }
    };
    push('console.error', args.map(safeFormat).join(' '));
    origError(...args);
  };
}

export function getRecentDebugErrors(): readonly DebugErrorEntry[] {
  return recentErrors;
}

export interface CapturedScreenshot {
  dataUrl: string;
  blob: Blob;
  width: number;
  height: number;
}

/**
 * Synchronously reads the WebGL framebuffer into a PNG DataURL + Blob immediately after rendering,
 * avoiding blank black screenshots when `preserveDrawingBuffer` is false.
 */
export function captureCanvasPng(canvas: HTMLCanvasElement): CapturedScreenshot {
  const dataUrl = canvas.toDataURL('image/png');
  const commaIdx = dataUrl.indexOf(',');
  const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : '';
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: 'image/png' });
  return {
    dataUrl,
    blob,
    width: canvas.width,
    height: canvas.height,
  };
}

export interface DebugProbeHit {
  label: string;
  distance: number;
  point: { x: number; y: number; z: number };
  normalY: number | null;
  nearestTrack: { s: number; d: number; ledgeY: number; deltaY: number } | null;
  terrainBelowY: number | null;
  aboveTerrainDelta: number | null;
  instanceId?: number;
}

export interface DebugRayProbeResult {
  ndcX: number;
  ndcY: number;
  uvX: number;
  uvY: number;
  rayDir: { x: number; y: number; z: number };
  hits: DebugProbeHit[];
}

export interface DebugSnapshotContext {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  cameraMode: CameraMode;
  isFreeCam?: boolean;
  bikeRoot: THREE.Object3D;
  path: CanyonPath | null;
  worldGeo: CanyonWorldGeometry | null;
  props: PropInstancerRig | null;
  riverMesh: THREE.Mesh | null;
  encountersGroup: THREE.Object3D | null;
  physics: BikePhysics | null;
  theme: CanyonTheme;
  seed: string;
  route: Route;
  circuitArchetypeSetting: CircuitArchetype | 'auto';
  circuitMode: CircuitMode;
  forgivingGaps: boolean;
  customOptions: CanyonCustomOptions;
  assist: boolean;
  autoThrottle: boolean;
  autoTricks: boolean;
  autoAim: boolean;
  enemiesEnabled: boolean;
  phaseBeforeDebug: string;
  runTime: number;
  fps: number;
  isSoftware: boolean;
  isMobileLite: boolean;
  renderScale: number;
  graphicsSettings?: GraphicsSettings;
  currentSectionName: string | null;
  paceNoteText: string | null;
}

export interface DebugSnapshotData {
  timestampIso: string;
  reproUrl: string;
  summaryLines: string[];
  centerProbe: DebugRayProbeResult | null;
  worldSectionLines: string[];
  riderSectionLines: string[];
  cameraSectionLines: string[];
  nearbyFeatureLines: string[];
  errorLines: string[];
  suggestedFilename: string;
}

const r1 = (n: number) => (Number.isFinite(n) ? n.toFixed(1) : 'NaN');
const r2 = (n: number) => (Number.isFinite(n) ? n.toFixed(2) : 'NaN');

function isDescendantOf(obj: THREE.Object3D, ancestor: THREE.Object3D | null | undefined): boolean {
  if (!ancestor) return false;
  let cur: THREE.Object3D | null = obj;
  while (cur) {
    if (cur === ancestor) return true;
    cur = cur.parent;
  }
  return false;
}

function findNearestTrackPoint(
  path: CanyonPath,
  branch: PathBranch,
  wx: number,
  wy: number,
  wz: number
): { s: number; d: number; ledgeY: number; deltaY: number } | null {
  const arr = branch === 'alt' && path.altSamples.length > 0 ? path.altSamples : path.samples;
  if (arr.length === 0) return null;
  let bestIdx = -1;
  let bestD2 = Infinity;
  // Coarse stride 4m, then refine ±6m at 1m steps
  for (let i = 0; i < arr.length; i += 4) {
    const p = arr[i].trailPos;
    const dx = wx - p.x;
    const dz = wz - p.z;
    const dy = (wy - p.y) * 0.35;
    const d2 = dx * dx + dz * dz + dy * dy;
    if (d2 < bestD2) {
      bestD2 = d2;
      bestIdx = i;
    }
  }
  if (bestIdx < 0) return null;
  const lo = Math.max(0, bestIdx - 6);
  const hi = Math.min(arr.length - 1, bestIdx + 6);
  for (let i = lo; i <= hi; i++) {
    const p = arr[i].trailPos;
    const dx = wx - p.x;
    const dz = wz - p.z;
    const dy = (wy - p.y) * 0.35;
    const d2 = dx * dx + dz * dz + dy * dy;
    if (d2 < bestD2) {
      bestD2 = d2;
      bestIdx = i;
    }
  }
  const ps = arr[bestIdx];
  const d = (wx - ps.trailPos.x) * ps.right2D.x + (wz - ps.trailPos.z) * ps.right2D.z;
  return {
    s: ps.s,
    d,
    ledgeY: ps.ledgeY,
    deltaY: wy - ps.ledgeY,
  };
}

function classifyHitObject(
  hit: THREE.Intersection<THREE.Object3D>,
  ctx: DebugSnapshotContext
): string {
  const obj = hit.object;
  if (isDescendantOf(obj, ctx.bikeRoot)) return 'Player Bike / Rider';
  if (ctx.riverMesh && obj === ctx.riverMesh) return 'Canyon River Surface';

  if (ctx.worldGeo) {
    for (let i = 0; i < ctx.worldGeo.chunks.length; i++) {
      const ch = ctx.worldGeo.chunks[i];
      if (obj === ch.mesh || obj === ch.farMesh) {
        const lod = obj === ch.farMesh ? 'far-LOD' : 'full';
        const ny = hit.face?.normal ? Math.abs(hit.face.normal.y) : null;
        const slopeTag =
          ny === null ? '' : ny > 0.8 ? ' (flat shelf/floor)' : ny > 0.4 ? ' (slope/talus)' : ' (cliff wall)';
        return `Terrain Chunk #${i} [u=${Math.round(ch.sStart)}..${Math.round(ch.sEnd)}m, ${lod}]${slopeTag}`;
      }
    }
    if (isDescendantOf(obj, ctx.worldGeo.bridges.group)) {
      return obj.name ? `Bridge (${obj.name})` : 'Bridge Structure';
    }
    for (const st of ctx.worldGeo.solidStructures) {
      if (isDescendantOf(obj, st.object)) {
        const span = `[s=${Math.round(st.sStart)}..${Math.round(st.sEnd)}m]`;
        if (ctx.path) {
          const isRoof = ctx.path.layout.tunnels.some(
            (t) => Math.abs(t.sStart - (st.sStart + 4)) < 10 && Math.abs(t.sEnd - (st.sEnd - 4)) < 10
          );
          if (isRoof) return `Tunnel / Gallery / Bore Mesh ${span}`;
          const isJump = ctx.path.jumpCrossings.some(
            (jc) => Math.abs(jc.sTakeoff - (st.sStart + 6)) < 12 || Math.abs(jc.sLand - (st.sStart + 6)) < 12
          );
          if (isJump) return `Jump Crossing Landmark ${span}`;
        }
        return `Solid World Structure ${span}`;
      }
    }
    if (obj instanceof THREE.Mesh && obj.material === ctx.worldGeo.mesaMaterial) {
      return 'Far Horizon Mesa / Escarpment';
    }
  }

  if (ctx.props && isDescendantOf(obj, ctx.props.group)) {
    const instTag = hit.instanceId !== undefined ? ` #${hit.instanceId}` : '';
    const vCount = obj instanceof THREE.Mesh ? obj.geometry.attributes.position?.count ?? 0 : 0;
    const matName =
      obj instanceof THREE.Mesh && !Array.isArray(obj.material)
        ? (obj.material as THREE.MeshStandardMaterial).customProgramCacheKey?.() || obj.material.type
        : '';
    const kind = obj instanceof THREE.InstancedMesh ? `Instanced Prop${instTag}` : 'Prop Mesh';
    return `${kind} (${matName || 'prop'}, ${vCount}v)`;
  }

  if (ctx.encountersGroup && isDescendantOf(obj, ctx.encountersGroup)) {
    return 'Encounter Entity (Bandit / Target / Barrel)';
  }

  return obj.name || obj.type || 'Scene Object';
}

/**
 * Casts a 3D ray through the frozen camera at normalized device coords `(ndcX, ndcY)`
 * and returns the top world hits with coordinates, object identity, and terrain clearance.
 */
export function probeSceneAtNdc(
  ndcX: number,
  ndcY: number,
  ctx: DebugSnapshotContext
): DebugRayProbeResult {
  const raycaster = new THREE.Raycaster();
  raycaster.near = 0.2;
  raycaster.far = 1400;
  ctx.camera.updateMatrixWorld();
  raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), ctx.camera);

  const targets: THREE.Object3D[] = [];
  if (ctx.worldGeo) targets.push(ctx.worldGeo.group);
  if (ctx.props) targets.push(ctx.props.group);
  if (ctx.riverMesh) targets.push(ctx.riverMesh);
  if (ctx.encountersGroup) targets.push(ctx.encountersGroup);

  const rawHits = raycaster.intersectObjects(targets, true);
  const hits: DebugProbeHit[] = [];
  const seenKeys = new Set<string>();
  const activeBranch: PathBranch = ctx.physics?.branch ?? 'main';

  const isHierarchyVisible = (obj: THREE.Object3D): boolean => {
    let cur: THREE.Object3D | null = obj;
    while (cur) {
      if (!cur.visible) return false;
      cur = cur.parent;
    }
    return true;
  };

  for (let i = 0; i < rawHits.length && hits.length < 3; i++) {
    const h = rawHits[i];
    if (!isHierarchyVisible(h.object)) continue;
    if (h.object instanceof THREE.Sprite || h.object instanceof THREE.Points || h.object instanceof THREE.Line) {
      continue;
    }
    const label = classifyHitObject(h, ctx);
    const dedupeKey = `${label}|${Math.round(h.distance)}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    let normalY: number | null = null;
    if (h.face?.normal) {
      const worldNorm = h.face.normal.clone().transformDirection(h.object.matrixWorld).normalize();
      normalY = worldNorm.y;
    }

    const nearestTrack = ctx.path
      ? findNearestTrackPoint(ctx.path, activeBranch, h.point.x, h.point.y, h.point.z)
      : null;

    let terrainBelowY: number | null = null;
    if (ctx.worldGeo && ctx.path && !label.startsWith('Terrain Chunk')) {
      const sQuery = nearestTrack ? nearestTrack.s : ctx.physics?.s ?? 0;
      terrainBelowY = ctx.worldGeo.sampleTerrainY(sQuery, h.point.x, h.point.y + 4.0, h.point.z);
    }

    hits.push({
      label,
      distance: h.distance,
      point: { x: h.point.x, y: h.point.y, z: h.point.z },
      normalY,
      nearestTrack,
      terrainBelowY,
      aboveTerrainDelta: terrainBelowY !== null ? h.point.y - terrainBelowY : null,
      instanceId: h.instanceId,
    });
  }

  return {
    ndcX,
    ndcY,
    uvX: (ndcX + 1) * 0.5,
    uvY: (1 - ndcY) * 0.5,
    rayDir: {
      x: raycaster.ray.direction.x,
      y: raycaster.ray.direction.y,
      z: raycaster.ray.direction.z,
    },
    hits,
  };
}

function buildReproUrl(ctx: DebugSnapshotContext): string {
  const url = new URL(window.location.href);
  const p = new URLSearchParams();
  p.set('seed', ctx.seed);
  p.set('route', ctx.route);
  if (ctx.route === 'circuit') {
    const arch = ctx.path?.circuitArchetype ?? ctx.circuitArchetypeSetting;
    if (arch) p.set('circuit', arch);
    p.set('circuitMode', ctx.circuitMode);
    p.set('gaps', ctx.forgivingGaps ? 'forgiving' : 'strict');
  } else if (ctx.route === 'descent' || ctx.route === 'climb') {
    if (ctx.customOptions.linearArchetype && ctx.customOptions.linearArchetype !== 'auto') {
      p.set('style', ctx.customOptions.linearArchetype);
    }
    p.set('gaps', ctx.forgivingGaps ? 'forgiving' : 'strict');
  }
  if (ctx.customOptions.biome && ctx.customOptions.biome !== 'auto') p.set('biome', ctx.customOptions.biome);
  if (ctx.customOptions.timeOfDay && ctx.customOptions.timeOfDay !== 'auto') p.set('time', ctx.customOptions.timeOfDay);
  if (ctx.customOptions.weather && ctx.customOptions.weather !== 'auto') p.set('weather', ctx.customOptions.weather);
  p.set('cam', ctx.cameraMode);
  if (ctx.assist) p.set('autosteering', 'on');
  if (ctx.autoThrottle) p.set('autothrottle', 'on');
  if (!ctx.autoTricks) p.set('autotricks', 'off');
  if (!ctx.autoAim) p.set('autoaim', 'off');
  if (!ctx.enemiesEnabled) p.set('enemies', 'off');
  if (ctx.physics && ctx.path) {
    p.set('startS', String(Math.round(ctx.physics.s * 10) / 10));
    if (Math.abs(ctx.physics.d) >= 0.1) p.set('d', String(Math.round(ctx.physics.d * 10) / 10));
    if (ctx.physics.branch === 'alt') p.set('branch', 'alt');
    if (ctx.path.isCircuit && ctx.physics.lap > 1) p.set('lap', String(ctx.physics.lap));
  }
  if (ctx.isFreeCam) {
    const cam = ctx.camera;
    const lookDir = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion).normalize();
    const yawDeg = Math.round(((Math.atan2(-lookDir.x, -lookDir.z) * 180) / Math.PI) * 10) / 10;
    const pitchDeg = Math.round(((Math.asin(THREE.MathUtils.clamp(lookDir.y, -1, 1)) * 180) / Math.PI) * 10) / 10;
    p.set('freecam', '1');
    p.set('camPos', `${r1(cam.position.x)},${r1(cam.position.y)},${r1(cam.position.z)}`);
    p.set('camYaw', String(yawDeg));
    p.set('camPitch', String(pitchDeg));
  }
  url.search = p.toString();
  url.hash = '';
  return url.toString();
}

/** Collects full world, rider, camera, raycast, nearby-feature, and console-error context for AI bug reports. */
export function buildDebugSnapshot(ctx: DebugSnapshotContext): DebugSnapshotData {
  const timestampIso = new Date().toISOString();
  const reproUrl = buildReproUrl(ctx);
  const path = ctx.path;
  const phys = ctx.physics;

  const archStr =
    ctx.route === 'circuit' && path?.circuitArchetype
      ? `${path.circuitArchetype} (${CIRCUIT_ARCHETYPE_LABELS[path.circuitArchetype]})`
      : ctx.route === 'circuit'
        ? String(ctx.circuitArchetypeSetting)
        : 'n/a';

  const worldSectionLines: string[] = [
    `- Seed: \`${ctx.seed}\` | Route: \`${ctx.route}\`${ctx.route === 'circuit' ? ` | Archetype: \`${archStr}\` | Format: \`${ctx.circuitMode === 'hotlap' ? 'HOT LAP ∞' : '3 LAPS'}\` | Gaps: \`${ctx.forgivingGaps ? 'FORGIVING' : 'STRICT'}\`` : ''}`,
    `- Environment: Biome=\`${ctx.theme.biomeId}\` (${ctx.theme.displayName}), Time=\`${ctx.theme.timeOfDayId}\` (${ctx.theme.timeLabel}), Weather=\`${ctx.theme.weatherId}\` (${ctx.theme.weatherLabel})`,
    `- Toggles: AutoThrottle=\`${ctx.autoThrottle ? 'ON' : 'OFF'}\`, AutoSteering=\`${ctx.assist ? 'ON' : 'OFF'}\`, AutoTricks=\`${ctx.autoTricks ? 'ON' : 'OFF'}\`, AutoAim=\`${ctx.autoAim ? 'ON' : 'OFF'}\`, Enemies=\`${ctx.enemiesEnabled ? 'ON' : 'OFF'}\`, Phase=\`${ctx.phaseBeforeDebug}\``,
    `- Runtime: Viewport=\`${window.innerWidth}x${window.innerHeight}\` (DPR ${r2(window.devicePixelRatio || 1)}, renderScale ${r2(ctx.renderScale)}), FPS≈\`${Math.round(ctx.fps)}\`, MobileLite=\`${ctx.isMobileLite}\`, SoftwareWebGL=\`${ctx.isSoftware}\``,
    ...(ctx.graphicsSettings
      ? [
          `- Graphics: DynRes=\`${ctx.graphicsSettings.dynamicRes ? 'ON' : 'OFF'}\`, Clouds=\`${ctx.graphicsSettings.liveClouds ? 'LIVE' : 'BAKED'}\`, GTAO=\`${ctx.graphicsSettings.gtao.toUpperCase()}\`, SSGI=\`${ctx.graphicsSettings.ssgi ? 'ON' : 'OFF'}\`, VolFog=\`${ctx.graphicsSettings.volumetricFog ? 'ON' : 'OFF'}\`, SSR=\`${ctx.graphicsSettings.reflections ? 'ON' : 'OFF'}\`, Shadows=\`${ctx.graphicsSettings.shadows.toUpperCase()}\`, TAA=\`${ctx.graphicsSettings.taa ? 'ON' : 'OFF'}\``,
        ]
      : []),
  ];

  const riderSectionLines: string[] = [];
  const nearbyFeatureLines: string[] = [];

  if (path && phys) {
    const ps = path.samplePath(phys.s, phys.branch);
    const pct = path.isCircuit
      ? ((((phys.s - 24) % path.totalLength) + path.totalLength) % path.totalLength) / Math.max(1, path.totalLength)
      : (phys.s - 16) / Math.max(1, path.totalLength - 58);
    const uVal = path.isCircuit ? (ps.canyonU ?? 0) : phys.s;
    const dw = path.sampleExtendedDualWall(uVal);

    riderSectionLines.push(
      `- Track: \`s=${r1(phys.s)}m / ${Math.round(path.totalLength)}m\` (${Math.round(pct * 100)}%), \`d=${r2(phys.d)}m\` (halfWidth \`${r2(ps.halfWidth)}m\`), branch=\`${phys.branch}\`${path.isCircuit ? `, lap=\`${phys.lap}/${path.infiniteLaps ? '∞' : path.totalLaps}\`` : ''}, runTime=\`${r1(ctx.runTime)}s\``,
      `- World XYZ: \`(${r2(phys.worldPos.x)}, ${r2(phys.worldPos.y)}, ${r2(phys.worldPos.z)})\` | ledgeY=\`${r2(ps.ledgeY)}m\` (bike ΔY=\`${r2(phys.worldPos.y - ps.ledgeY)}m\`), riverY=\`${r1(ps.riverY)}m\``,
      `- Canyon Mapping: \`canyonU=${r1(uVal)}m\`, canyonSide=\`${ps.canyonSide ?? 0}\`, tier=\`${ps.tier ?? 0}\`, wallSide=\`${ps.wallSide}\`, bounds=\`L:${ps.leftBound} / R:${ps.rightBound}\``,
      `- DualWall Weights at u=${r1(uVal)}: \`wL=${r2(dw.leftShelfWeight)}, wR=${r2(dw.rightShelfWeight)}, wLH=${r2(dw.leftHighShelfWeight ?? 0)}, wRH=${r2(dw.rightHighShelfWeight ?? 0)}\``,
      `- Bike State: speed=\`${Math.round(phys.speed * 3.6)} km/h\`, grounded=\`${phys.grounded}\`, airTime=\`${r2(phys.airTime)}s\`, surface=\`${phys.surface}\`, slopeTan=\`${r2(ps.slopeTan)}\`, HP=\`${Math.round(phys.hp)}\`, respawning=\`${phys.isRespawning}\``
    );
    const activeSec = path.layout.sections.find((sec) => phys.s >= sec.sStart && phys.s <= sec.sEnd);
    const secLabel = ctx.currentSectionName ?? (activeSec ? `${activeSec.name} (${activeSec.type})` : null);
    if (secLabel || ctx.paceNoteText) {
      riderSectionLines.push(
        `- Section / Pace Note: section=\`${secLabel ?? 'none'}\`, callout=\`${ctx.paceNoteText ?? 'none'}\``
      );
    }

    // Collect nearby track features within ±90m along track
    const nearSpan = (a: number, b: number, pad = 90) => {
      if (path.isCircuit) {
        const dA = Math.abs(path.wrapDelta(phys.s, a));
        const dB = Math.abs(path.wrapDelta(phys.s, b));
        const inside = phys.s >= a - 2 && phys.s <= b + 2;
        return inside || dA <= pad || dB <= pad;
      }
      return phys.s >= a - pad && phys.s <= b + pad;
    };

    for (const br of path.bridges) {
      if (nearSpan(br.sStart, br.sEnd, 95)) {
        const onIt = phys.branch === br.branch && phys.s >= br.sStart && phys.s <= br.sEnd;
        const collapsed = path.collapsedBridgeIds.has(br.id);
        nearbyFeatureLines.push(
          `- Bridge #${br.id} (\`${br.style}\`, branch=\`${br.branch}\`, role=\`${br.role}\`): s=\`[${Math.round(br.sStart)}..${Math.round(br.sEnd)}m]\` hw=${r1(br.deckHalfWidth)}m${onIt ? ' **[ON BRIDGE]**' : ''}${collapsed ? ' **[COLLAPSED]**' : ''}`
        );
      }
    }
    for (const jc of path.jumpCrossings) {
      if (nearSpan(jc.sTakeoff, jc.sLand, 95)) {
        const onIt = phys.branch === jc.branch && phys.s >= jc.sTakeoff - jc.kickerLength && phys.s <= jc.sLand + 10;
        nearbyFeatureLines.push(
          `- Jump Crossing #${jc.id} (\`${jc.kind}\`, "${jc.label}"): s=\`[${Math.round(jc.sTakeoff)}..${Math.round(jc.sLand)}m]\` y=\`${r1(jc.yTakeoff)}->${r1(jc.yLand)}m\` bailout=${jc.hasBailout}${onIt ? ' **[ACTIVE]**' : ''}`
        );
      }
    }
    for (const tun of path.layout.tunnels) {
      if (nearSpan(tun.sStart, tun.sEnd, 95)) {
        const br = tun.branch ?? 'main';
        const cover = path.tunnelCover(phys.s, phys.branch);
        const inside = phys.branch === br && phys.s >= tun.sStart && phys.s <= tun.sEnd;
        nearbyFeatureLines.push(
          `- Roof/Tunnel (\`${tun.style}\`, branch=\`${br}\`): s=\`[${Math.round(tun.sStart)}..${Math.round(tun.sEnd)}m]\`${inside ? ` **[INSIDE, cover=${r2(cover)}]**` : ''}`
        );
      }
    }
    for (const dr of path.drops) {
      if (nearSpan(dr.sLipStart, dr.sSlopeEnd, 70)) {
        nearbyFeatureLines.push(
          `- Strata Drop (branch=\`${dr.branch}\`): lip=\`[${Math.round(dr.sLipStart)}..${Math.round(dr.sLipEnd)}m]\`, dropH=\`${r1(dr.dropHeight)}m\``
        );
      }
    }
    for (const k of path.kickers) {
      if (nearSpan(k.sStart, k.sEnd, 60)) {
        nearbyFeatureLines.push(
          `- Kicker (branch=\`${k.branch}\`): s=\`[${Math.round(k.sStart)}..${Math.round(k.sEnd)}m]\`, h=\`${r1(k.height)}m\`, dCenter=\`${r1(k.dCenter)}m\``
        );
      }
    }
    for (const h of path.layout.hazards) {
      if (nearSpan(h.s - h.length * 0.5, h.s + h.length * 0.5, 50)) {
        nearbyFeatureLines.push(
          `- Hazard (\`${h.kind}\`, minLap=${h.minLap ?? 1}): s=\`${Math.round(h.s)}m\`, d=\`${r1(h.d)}m\`, h=\`${r1(h.height)}m\``
        );
      }
    }
    for (let fi = 0; fi < path.forkZones.length; fi++) {
      const fz = path.forkZones[fi];
      if (nearSpan(fz.sWidenStart, fz.sMergeEnd, 70)) {
        nearbyFeatureLines.push(
          `- Y-Fork Zone #${fi + 1} (\`${fz.kind ?? 'standard_bridge'}\`): widen=${Math.round(fz.sWidenStart)}m, split=${Math.round(fz.sSplitDecision)}m, merge=${Math.round(fz.sMergeEnd)}m, side=${fz.forkSide ?? 1}`
        );
      }
    }
    if (nearbyFeatureLines.length === 0) {
      nearbyFeatureLines.push('- Open canyon cliff shelf (no bridge/jump/tunnel/hazard within ±90m).');
    }
  } else {
    riderSectionLines.push('- World not yet built (captured from Title / Loading screen).');
    nearbyFeatureLines.push('- n/a');
  }

  // Camera & center-screen 3D raycast ("what I'm looking at")
  const cam = ctx.camera;
  const lookDir = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion).normalize();
  const yawDeg = (Math.atan2(-lookDir.x, -lookDir.z) * 180) / Math.PI;
  const pitchDeg = (Math.asin(THREE.MathUtils.clamp(lookDir.y, -1, 1)) * 180) / Math.PI;

  const effectiveMode = ctx.isFreeCam ? 'freecam' : ctx.cameraMode;
  const cameraSectionLines: string[] = [
    `- Mode: \`${effectiveMode}\` | FOV: \`${r1(cam.fov)}°\``,
    `- Camera Pos: \`(${r2(cam.position.x)}, ${r2(cam.position.y)}, ${r2(cam.position.z)})\``,
    `- Look Dir: \`(${r2(lookDir.x)}, ${r2(lookDir.y)}, ${r2(lookDir.z)})\` (yaw \`${r1(yawDeg)}°\`, pitch \`${r1(pitchDeg)}°\`)`,
  ];
  if (ctx.isFreeCam && path) {
    const camNear = findNearestTrackPoint(path, 'main', cam.position.x, cam.position.y, cam.position.z);
    if (camNear) {
      cameraSectionLines.push(
        `- Camera Nearest Track: \`s=${r1(camNear.s)}m\`, \`d=${r1(camNear.d)}m\` (ΔY=\`${camNear.deltaY >= 0 ? '+' : ''}${r1(camNear.deltaY)}m\` vs ledge)`
      );
    }
  }

  const centerProbe = path ? probeSceneAtNdc(0, 0, ctx) : null;
  if (centerProbe && centerProbe.hits.length > 0) {
    cameraSectionLines.push('- Looking at (center-screen 3D raycast):');
    for (let i = 0; i < centerProbe.hits.length; i++) {
      cameraSectionLines.push(`  ${i + 1}. ${formatProbeHitLine(centerProbe.hits[i])}`);
    }
  } else if (path) {
    cameraSectionLines.push('- Looking at (center-screen 3D raycast): Open sky / beyond 1400m');
  }

  const errorLines =
    recentErrors.length > 0
      ? recentErrors.map((e) => `- [${e.time}] (${e.source}) ${e.message}`)
      : ['- None'];

  const sTag = phys ? `s${Math.round(phys.s)}` : 'title';
  const modeTag =
    ctx.route === 'circuit' ? (path?.circuitArchetype ?? 'circuit') : ctx.route;
  const suggestedFilename = `canyonride-bug-${ctx.seed.toLowerCase()}-${modeTag}-${sTag}.png`;

  const summaryLines = [
    `${ctx.seed} · ${ctx.route.toUpperCase()}${ctx.route === 'circuit' && path?.circuitArchetype ? ` (${CIRCUIT_ARCHETYPE_LABELS[path.circuitArchetype]})` : ''}`,
    phys && path ? `s=${r1(phys.s)}m  d=${r1(phys.d)}m  y=${r1(phys.worldPos.y)}m  cam=${effectiveMode}` : `cam=${effectiveMode}`,
  ];

  return {
    timestampIso,
    reproUrl,
    summaryLines,
    centerProbe,
    worldSectionLines,
    riderSectionLines,
    cameraSectionLines,
    nearbyFeatureLines,
    errorLines,
    suggestedFilename,
  };
}

function formatProbeHitLine(h: DebugProbeHit): string {
  const trackPart = h.nearestTrack
    ? ` | near track s=${r1(h.nearestTrack.s)}m, d=${r1(h.nearestTrack.d)}m (ΔY=${h.nearestTrack.deltaY >= 0 ? '+' : ''}${r1(h.nearestTrack.deltaY)}m vs ledge)`
    : '';
  const groundPart =
    h.terrainBelowY !== null && h.aboveTerrainDelta !== null
      ? ` | terrainY=${r1(h.terrainBelowY)}m (Δ=${h.aboveTerrainDelta >= 0 ? '+' : ''}${r1(h.aboveTerrainDelta)}m)`
      : '';
  return `**${h.label}** at \`(${r1(h.point.x)}, ${r1(h.point.y)}, ${r1(h.point.z)})\`, dist \`${r1(h.distance)}m\`${trackPart}${groundPart}`;
}

/** Formats the complete Markdown report suitable for pasting straight into an AI coding assistant. */
export function formatDebugBugReport(
  data: DebugSnapshotData,
  userNote: string,
  pinnedProbe: DebugRayProbeResult | null
): string {
  const parts: string[] = [];
  parts.push(`## Canyon Ride Bug Report (${data.timestampIso})`);

  const trimmedNote = userNote.trim();
  if (trimmedNote.length > 0) {
    parts.push('', '### Description', trimmedNote);
  }

  parts.push('', '### Repro URL', data.reproUrl);
  parts.push('', '### World & Setup', ...data.worldSectionLines);
  parts.push('', '### Rider Position & State', ...data.riderSectionLines);
  parts.push('', '### Camera & Looking At', ...data.cameraSectionLines);

  if (pinnedProbe) {
    parts.push(
      '',
      `### Pinned Bug Point on Screenshot (x=${Math.round(pinnedProbe.uvX * 100)}%, y=${Math.round(pinnedProbe.uvY * 100)}%, ndc=${r2(pinnedProbe.ndcX)}, ${r2(pinnedProbe.ndcY)})`
    );
    if (pinnedProbe.hits.length > 0) {
      for (let i = 0; i < pinnedProbe.hits.length; i++) {
        parts.push(`${i + 1}. ${formatProbeHitLine(pinnedProbe.hits[i])}`);
      }
    } else {
      parts.push('- Ray hit open sky / void (no geometry within 1400m along that pixel — possible wall gap/hole!).');
    }
  }

  parts.push('', '### Nearby Track Features (±90m)', ...data.nearbyFeatureLines);
  parts.push('', '### Recent Console Errors', ...data.errorLines);

  return parts.join('\n');
}
