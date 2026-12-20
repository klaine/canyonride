import { SeededRandom } from '../core/SeededRandom';
import type { CanyonPath, JumpCrossingDef, PathBranch } from './CanyonPath';

/**
 * Gold nuggets strung along the trail. Placement reads only the seed and the finished path (its own salted
 * random stream, never `path.rng`), so it can't move anything the layout, the terrain worker or the world key see.
 * Kept free of three.js and the DOM so it can be tested headless.
 */
export interface NuggetSpot {
  s: number;
  d: number;
  /** Centre of the nugget (world y). */
  y: number;
  branch: PathBranch;
  kind: 'main' | 'alt' | 'jump';
  points: number;
}

/** Roughly one cluster every this many metres. */
const CLUSTER_SPACING = 150;
/** Gap between nuggets in a cluster (m). */
const NUGGET_STEP = 4;
/** Height of a ground nugget's centre above the trail (m): about the rider's hip. */
export const NUGGET_HOVER = 1.0;
/** Kept this far inside the rideable edges (m). */
const EDGE_MARGIN = 0.8;
const NUGGET_POINTS = 25;
const GRAVITY = 23.5;

interface Span {
  a: number;
  b: number;
  branch: PathBranch | 'any';
}

/** Stretches where nothing is placed on the ground: bridges, roofs, stunts, hazards, drops, kickers, jump gaps. */
function blockedSpans(path: CanyonPath): Span[] {
  const spans: Span[] = [];
  const add = (a: number, b: number, branch: Span['branch'], pad: number) => spans.push({ a: a - pad, b: b + pad, branch });
  for (const br of path.bridges) add(br.sStart, br.sEnd, br.branch, 8);
  for (const t of path.layout.tunnels) add(t.sStart, t.sEnd, t.branch ?? 'main', 6);
  for (const h of path.layout.halls) add(h.sStart, h.sEnd, 'main', 6);
  for (const t of path.layout.trestles) add(t.sStart, t.sEnd, 'main', 6);
  for (const st of path.stunts) add(st.sStart, st.sEnd, st.branch, 10);
  // Every hazard, including the ones that only appear on later laps, so a lap 2 rockfall never sits on a nugget
  for (const h of path.layout.hazards) add(h.s - h.length / 2, h.s + h.length / 2, 'any', 5);
  for (const dr of path.drops) add(dr.sLipStart, dr.sSlopeEnd, dr.branch, 5);
  for (const k of path.kickers) add(k.sStart, k.sEnd, k.branch, 4);
  for (const jc of path.jumpCrossings) add(jc.sTakeoff - jc.kickerLength, jc.sLand, jc.branch, 8);
  for (const fz of path.forkZones) if (fz.tunnelZone) add(fz.tunnelZone.sStart, fz.tunnelZone.sEnd, 'alt', 6);
  if (path.lap2RockfallS !== null) add(path.lap2RockfallS, path.lap2RockfallS, 'any', 40);
  return spans;
}

function isBlocked(path: CanyonPath, spans: readonly Span[], s: number, branch: PathBranch): boolean {
  for (const sp of spans) {
    if (sp.branch !== 'any' && sp.branch !== branch) continue;
    if (path.isCircuit) {
      const mid = (sp.a + sp.b) / 2;
      if (Math.abs(path.wrapDelta(s, mid)) <= (sp.b - sp.a) / 2) return true;
    } else if (s >= sp.a && s <= sp.b) return true;
  }
  return false;
}

/** A ground nugget at (s, d) on the branch, pulled inside the rideable width; null if the spot can't be ridden. */
function groundSpot(path: CanyonPath, s: number, d: number, branch: PathBranch): { d: number; y: number } | null {
  const ps = path.samplePath(s, branch);
  const surf = path.getSurfaceInfo(s, d, ps.ledgeY + 1, branch);
  if (surf.isPit || surf.isGapAir || surf.isKicker || surf.isDropLip || surf.onBridgeStyle) return null;
  if (Math.abs(surf.slopeTan) > 0.6) return null;
  const lo = Math.max(-surf.halfWidth, surf.leftBound === 'wall' ? surf.minLedgeD + surf.leftWallMargin : surf.minLedgeD) + EDGE_MARGIN;
  const hi = Math.min(surf.halfWidth, surf.rightBound === 'wall' ? surf.maxLedgeD - surf.rightWallMargin : surf.maxLedgeD) - EDGE_MARGIN;
  if (hi - lo < 1) return null;
  const dc = Math.max(lo, Math.min(hi, d));
  const at = dc === d ? surf : path.getSurfaceInfo(s, dc, ps.ledgeY + 1, branch);
  if (at.isPit || at.isGapAir || Math.abs(at.groundY - ps.ledgeY) > 1.5) return null;
  return { d: dc, y: at.groundY + NUGGET_HOVER };
}

/**
 * The flight a grounded bike gets off this crossing's lip at `speed`, `x` world metres past it (mirrors the launch in
 * `BikePhysics`).
 */
function jumpArcY(jc: JumpCrossingDef, x: number, speed: number): number {
  const launchTan = jc.kind === 'step_up' ? 0.56 : jc.kind === 'gorge_gap' ? 0.36 : jc.kind === 'tier_drop' ? 0.25 : 0.42;
  const lipBoost = jc.kind === 'step_up' ? 2.4 : 0.8;
  const vy = speed * launchTan + lipBoost;
  const t = x / speed;
  return jc.yTakeoff + jc.kickerHeight + vy * t - 0.5 * GRAVITY * t * t;
}

export function placeNuggets(path: CanyonPath): NuggetSpot[] {
  if (path.isGlider) return [];
  const rng = new SeededRandom(`${path.seed}-${path.isCircuit ? 'circuit' : path.climbs ? 'climb' : 'descent'}-nuggets-v1`);
  const spans = blockedSpans(path);
  const spots: NuggetSpot[] = [];
  const L = path.totalLength;
  const margin = path.isCircuit ? 30 : 70;

  // The high lines past each fork: the bike is committed to the alt branch here
  const altRanges: [number, number][] = [];
  for (const fz of path.forkZones) {
    const forkStart = fz.tunnelZone?.sStart ?? fz.forkBridge?.sStart ?? fz.sSplitDecision + 12;
    if (fz.sMergeEnd - forkStart > 60) altRanges.push([forkStart + 20, fz.sMergeEnd - 20]);
  }

  for (let s0 = margin + rng.range(0, CLUSTER_SPACING * 0.5); s0 < L - margin; s0 += rng.range(CLUSTER_SPACING * 0.8, CLUSTER_SPACING * 1.2)) {
    const count = rng.int(3, 5);
    const offset = rng.range(-0.6, 0.6);
    const tryAlt = rng.chance(0.5);
    let cluster: NuggetSpot[] = [];
    // Slide a cluster that lands on something blocked a little further on rather than lose it
    for (let shift = 0; shift <= 40 && cluster.length < 3; shift += 10) {
      const start = s0 + shift;
      const alt = altRanges.find(([a, b]) => start >= a && start + count * NUGGET_STEP <= b);
      const branch: PathBranch = tryAlt && alt ? 'alt' : 'main';
      cluster = [];
      for (let i = 0; i < count; i++) {
        const s = start + i * NUGGET_STEP;
        if (s > L - margin || isBlocked(path, spans, s, branch)) break;
        const d = (branch === 'main' ? path.safeLine(s) : 0) + offset;
        const spot = groundSpot(path, s, d, branch);
        if (!spot) break;
        cluster.push({ s, d: spot.d, y: spot.y, branch, kind: branch, points: branch === 'alt' ? NUGGET_POINTS * 2 : NUGGET_POINTS });
      }
    }
    // A broken-off pair or a lone nugget reads as a mistake, so only whole-enough strings stay
    if (cluster.length >= 3) spots.push(...cluster);
  }

  // A short string just off each gap jump's lip, where every speed that clears the gap still flies close together
  for (const jc of path.jumpCrossings) {
    const keep = rng.chance(0.75);
    if (!keep || jc.sLand - jc.sTakeoff < 14) continue;
    const speed = jc.minClearSpeed * 1.1;
    const ps = path.samplePath(jc.sTakeoff, jc.branch);
    const d = jc.branch === 'main' && !path.isCircuit ? path.safeLine(jc.sTakeoff) : 0;
    const dClamped = Math.max(-ps.halfWidth + EDGE_MARGIN, Math.min(ps.halfWidth - EDGE_MARGIN, d));
    for (const x of [3, 6.5, 10]) {
      spots.push({
        s: path.wrapS(jc.sTakeoff + x),
        d: dClamped,
        // x is along s; the flight covers world metres, which can be a fifth more or less (see `PathSample.arcScale`)
        y: jumpArcY(jc, path.worldLengthBetween(jc.sTakeoff, jc.sTakeoff + x, jc.branch), speed) + NUGGET_HOVER,
        branch: jc.branch,
        kind: 'jump',
        points: NUGGET_POINTS * 2,
      });
    }
  }
  return spots;
}

export interface NuggetRider {
  s: number;
  d: number;
  y: number;
  branch: PathBranch;
  lap: number;
  isRespawning: boolean;
}

const REACH_D = 1.5;
const REACH_ALONG = 1.2;

/**
 * Which nuggets each player has picked up. Every player rides the same nuggets and keeps their own mask;
 * on circuits a player's nuggets come back when they start a new lap.
 */
export class NuggetCollector {
  readonly spots: readonly NuggetSpot[];
  private readonly masks: Uint8Array[] = [];
  private readonly prevS: Float64Array;
  private readonly lastLap: Int32Array;
  readonly collected: Int32Array;
  /** Nuggets picked up by the last `collect` call. */
  lastCount = 0;

  constructor(spots: readonly NuggetSpot[], private readonly path: CanyonPath, maxPlayers = 4) {
    this.spots = spots;
    for (let p = 0; p < maxPlayers; p++) this.masks.push(new Uint8Array(spots.length));
    this.prevS = new Float64Array(maxPlayers).fill(NaN);
    this.lastLap = new Int32Array(maxPlayers).fill(1);
    this.collected = new Int32Array(maxPlayers);
  }

  reset(): void {
    for (const m of this.masks) m.fill(0);
    this.prevS.fill(NaN);
    this.lastLap.fill(1);
    this.collected.fill(0);
  }

  /** Taken by every one of the first `players` riders (what the shared mesh hides). */
  isTakenByAll(players: number, i: number): boolean {
    for (let p = 0; p < players; p++) if (this.masks[p][i] === 0) return false;
    return true;
  }

  /**
   * Picks up whatever the rider passed through since the last call (swept along s, so a slow frame can't skip one).
   * Returns the points earned; `lastCount` says how many.
   */
  collect(player: number, rider: NuggetRider): number {
    const path = this.path;
    const mask = this.masks[player];
    this.lastCount = 0;
    if (path.isCircuit && rider.lap !== this.lastLap[player]) {
      this.lastLap[player] = rider.lap;
      mask.fill(0);
    }
    const prev = this.prevS[player];
    this.prevS[player] = rider.s;
    if (rider.isRespawning || Number.isNaN(prev)) return 0;
    const moved = path.wrapDelta(rider.s, prev);
    // A respawn or restart teleport is not a sweep
    if (moved < -2 || moved > 25) return 0;
    let points = 0;
    for (let i = 0; i < this.spots.length; i++) {
      if (mask[i] !== 0) continue;
      const n = this.spots[i];
      if (n.branch !== rider.branch) continue;
      const ahead = path.wrapDelta(n.s, rider.s);
      if (ahead > REACH_ALONG || ahead < -moved - REACH_ALONG) continue;
      if (Math.abs(n.d - rider.d) > REACH_D) continue;
      const rise = n.y - NUGGET_HOVER - rider.y;
      if (n.kind === 'jump' ? Math.abs(rise) > 3 : rise < -1.6 || rise > 2) continue;
      mask[i] = 1;
      this.collected[player]++;
      this.lastCount++;
      points += n.points;
    }
    return points;
  }
}
