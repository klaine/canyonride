import type { SeededRandom } from '../core/SeededRandom';
import type { BridgeDef, DropDef, EncounterDef, ForkZoneDef, KickerDef, PathBranch } from './CanyonPath';
import type { CanyonBiomeId, CanyonTheme, LinearArchetype, RunModifierId } from './CanyonTheme';
import type { BoostPadDef, StuntKind } from './StuntTrack';

/**
 * Decides what a run is made of: a sequence of named trail sections, each asking something different of the
 * rider. Terrain, physics, props and HUD all read the features listed here, so a feature is placed exactly once.
 */

/** Bump whenever the same seed would lay out a different run: old best times & ghosts no longer fit then. */
export const LAYOUT_VERSION = 14;
/**
 * Bump when a change alters only Forgiving-gaps linear layouts. Their records & ghosts then move to a new key,
 * without orphaning every Strict record the way a LAYOUT_VERSION bump would.
 */
export const FORGIVING_LAYOUT_REVISION = 1;

export type SurfaceId = 'dirt' | 'sand' | 'slickrock' | 'water';

export type SectionType =
  | 'classic'
  | 'ledges'
  | 'rhythm'
  | 'bowl'
  | 'megadrop'
  | 'chute'
  | 'narrows'
  | 'boulders'
  | 'washout'
  | 'logs'
  | 'sand'
  | 'tunnel'
  | 'cave'
  | 'gallery'
  | 'ford'
  | 'wallride'
  | 'camp'
  | 'split'
  | 'halls'
  | 'slot'
  | 'trestle'
  | 'geysers'
  | 'quarry'
  | 'death_loop'
  | 'corkscrew'
  | 'side_chasm'
  | 'step_up'
  | 'bore_spiral'
  | 'river_run'
  | 'vert_bowl'
  | 'over_under'
  | MomentSection;

/** Stretches of trail kept clear for something big to happen on (see BigMoments.ts). */
export type MomentSection = 'rockslide' | 'flood' | 'storm' | 'chase';

export interface TrailSection {
  /** Place in the run, from 0. */
  id: number;
  type: SectionType;
  name: string;
  sStart: number;
  sEnd: number;
  /** The run's last and biggest section. */
  finale: boolean;
}

/** A stretch where the trail swings from side to side. */
export interface CornerZone {
  sStart: number;
  sEnd: number;
  /** Sideways swing (m) and the distance over which it repeats (m). */
  amp: number;
  period: number;
  sign: -1 | 1;
}

export interface WidthZone {
  sStart: number;
  sEnd: number;
  halfWidth: number;
}

export interface SurfaceZone {
  sStart: number;
  sEnd: number;
  surface: SurfaceId;
}

/** All hazards sit on the main line. `d` is metres from the trail centre, + to the rider's right. */
export interface HazardDef {
  id: number;
  kind: 'boulder' | 'log' | 'washout' | 'spine' | 'pillar' | 'barricade';
  s: number;
  d: number;
  /** Boulder radius, half the log's length, or half the width across the trail of a washout, spine, pillar or barricade (m). */
  halfSpan: number;
  /** Extent along the trail (m); washouts, spines, pillars & barricades use this footprint. */
  length: number;
  height: number;
  /** Optional lap gate for circuit mutations (default 1 = active from Lap 1). */
  minLap?: number;
  /** Links a destructible `'barricade'` hazard to its `BarricadeDef.id` in `RunLayout.barricades`. */
  breachId?: number;
}

export interface Stretch {
  sStart: number;
  sEnd: number;
}

/** How a stretch is roofed: bored tunnel, cavern, pillar gallery, Moria mountain hall, slot canyon, or 360-deg cliff bore. */
export type RoofStyle = 'tunnel' | 'cave' | 'gallery' | 'bore' | 'bore_gallery' | 'hall' | 'slot';

export interface RoofZone extends Stretch {
  style: RoofStyle;
  branch?: PathBranch;
}

/** Gallery pillars: from the start to the first opening, from opening to opening, and how wide each is (m). */
export const GALLERY_FIRST = 3;
export const GALLERY_PITCH = 10.5;
export const GALLERY_OPENING = 8.3;

/** Dirt & rock banked up against the cliff (or both walls in a slot canyon), high enough to ride along. */
export interface BankZone extends Stretch {
  width: number;
  height: number;
  /** `'wall'` banks only the cliff side (default); `'both'` carves a dual-wall sandstone halfpipe. */
  side?: 'wall' | 'both';
}

/** A stream crossing the trail, fed by a waterfall down the cliff. The bed is level within halfLength of s. */
export interface FordDef {
  s: number;
  halfLength: number;
}

/** Cantilevered frontier timber mining trestle spanning an exposed cliff face, with narrow-gauge rails on `railSide`. */
export interface TrestleDef extends Stretch {
  railSide: -1 | 1;
}

/** Timed geothermal steam vent in a Boiling Basin: cycles quiet -> telegraph -> erupting vertical updraft. */
export interface ThermalVentDef {
  id: number;
  s: number;
  d: number;
  radius: number;
  /** Full eruption cycle period (s). */
  period: number;
  /** Normalized phase offset [0..1). */
  phase: number;
}

/** Destructible timber-and-rock quarry barricade rigged with TNT barrels on the fast line. */
export interface BarricadeDef {
  id: number;
  s: number;
  d: number;
  halfSpan: number;
  height: number;
  bypassSide: -1 | 1;
}

/** Colossal multi-chamber ancient Moria mountain hall: Gatehouse/Grand Nave -> Chasm Bridge -> Sentinel Vault. */
export interface HallDef extends Stretch {
  chasmStart: number;
  chasmEnd: number;
  /** Lateral half-width of the outer sculpted cavern walls from trail center (m, ~28..33m each side). */
  cavernHalfWidth: number;
  /** Peak height of the pointed ribbed stone vault above the roadbed (m, ~39..44m). */
  vaultHeight: number;
}

/** Planned 3D stunt structure along a straight/gentle trail span; resolved into world StuntDef during path baking. */
export interface StuntPlan {
  id: number;
  kind: StuntKind;
  sStart: number;
  sEnd: number;
  radius: number;
  halfWidth: number;
  minEntrySpeed: number;
  hasBypass: boolean;
  label: string;
}

/** Planned open-air gap jump on the linear shelf (side-canyon cleave or uphill tier step-up). */
export interface LinearJumpPlan {
  id: number;
  kind: 'gorge_gap' | 'step_up';
  sTakeoff: number;
  sLand: number;
  /** Vertical rise (+m) at sLand relative to sTakeoff for step-ups, or 0 for level/downhill chasm cleaves. */
  stepRise: number;
  kickerHeight: number;
  kickerLength: number;
  /** Nominal speed to clear the gap; `CanyonPath` replaces it with the real figure once the trail is baked. */
  minClearSpeed: number;
  landingHalfWidth: number;
  label: string;
}

/** Freestanding river-floor sandstone spire landmark for River Slalom sections. */
export interface RiverMonolithPlan {
  s: number;
  d: number;
  radius: number;
  height: number;
}

export interface RunLayout {
  sections: TrailSection[];
  corners: CornerZone[];
  widths: WidthZone[];
  surfaces: SurfaceZone[];
  hazards: HazardDef[];
  banks: BankZone[];
  tunnels: RoofZone[];
  fords: FordDef[];
  camps: Stretch[];
  halls: HallDef[];
  trestles: TrestleDef[];
  vents: ThermalVentDef[];
  barricades: BarricadeDef[];
  stunts: StuntPlan[];
  boostPads: BoostPadDef[];
  linearJumps: LinearJumpPlan[];
  riverMonoliths: RiverMonolithPlan[];
  /** The rope bridge that comes apart behind the rider, if this run has one. */
  collapsingBridge: BridgeDef | null;
  kickers: KickerDef[];
  drops: DropDef[];
  encounters: EncounterDef[];
}

export interface RunLayoutInput {
  rng: SeededRandom;
  theme: CanyonTheme;
  totalLength: number;
  bridges: readonly BridgeDef[];
  forkZone: ForkZoneDef;
  forkZones?: readonly ForkZoneDef[];
  hasFork?: boolean;
  /** Which side the cliff wall is on at s (the gorge is on the other). */
  wallSideAt: (s: number) => -1 | 1;
  /** Heading up from the river rather than down to it. */
  climbs: boolean;
  /** Linear run archetype shaping curated spotlight deck & 3-act pacing. */
  archetype?: LinearArchetype;
  /** Seed flavor modifier (e.g. bridges_out, mega_air, tight_gorge, high_speed). */
  modifier?: RunModifierId;
  /** True when forgivingGaps mode is enabled (adds bypass lanes alongside loops & gap catwalks). */
  forgivingGaps?: boolean;
  /** Extra vertical drop budget earned by undulating mid-run climbs on long non-circuit runs (m). */
  extraDropBudget?: number;
  /** Net vertical elevation span of this seed (startElevation - finishElevation, m). */
  totalVertical?: number;
  /** Set when the biome shapes the route: scales its bends, and its favourite sections count for more. */
  biomeBends?: { radius: number; period: number };
}

export const SECTION_NAMES: Record<SectionType, string> = {
  classic: 'KICKER COUNTRY',
  ledges: 'LEDGE STAIRCASE',
  rhythm: 'RHYTHM LINE',
  bowl: 'TRICK BOWL',
  megadrop: 'THE BIG ONE',
  chute: 'SWITCHBACK CHUTE',
  narrows: 'THE NARROWS',
  boulders: 'BOULDER FIELD',
  washout: 'WASHED-OUT TRAIL',
  logs: 'DEADFALL',
  sand: 'DEEP SAND',
  tunnel: 'ROCK TUNNEL',
  cave: 'CRYSTAL CAVE',
  gallery: 'CLIFF GALLERY',
  ford: 'WATERFALL CROSSING',
  wallride: 'WALL RIDE',
  camp: 'BANDIT CAMP',
  split: 'SPLIT TRAIL',
  halls: 'THE DEEP HALLS',
  slot: 'SERPENT SLOT',
  trestle: 'ORE TRESTLE',
  geysers: 'BOILING BASIN',
  quarry: 'POWDER QUARRY',
  death_loop: 'THE DEATH LOOP',
  corkscrew: 'CANYON CORKSCREW',
  side_chasm: 'CHASM CLEAVE',
  step_up: 'SKY STEP-UP',
  bore_spiral: 'CLIFF BORE SPIRAL',
  river_run: 'RIVER MONOLITHS',
  vert_bowl: 'MEGA VERT BOWL',
  over_under: 'SKY VIADUCT',
  rockslide: 'ROCKSLIDE!',
  flood: 'FLASH FLOOD!',
  storm: 'DUST WALL!',
  chase: 'OUTLAW RIDERS!',
};

/** The bike's closest approach to the cliff face (m); keep in step with BikePhysics' wall clamp. */
export const WALL_CLEARANCE = 1.05;
/** Half the thickness of the rock spine down a split trail (m). */
export const SPINE_HALF_WIDTH = 0.95;
/** Gaps longer than this (m) can only be passed along their banked wall. */
export const WALL_RIDE_LENGTH = 20;

interface SectionSpec {
  weight: number;
  /** Built around jumps. Runs never go more than two sections without one. */
  air?: boolean;
  length: readonly [number, number];
  build: (b: LayoutBuilder, sStart: number, sEnd: number) => void;
}

class LayoutBuilder {
  readonly out: RunLayout = {
    sections: [],
    corners: [],
    widths: [],
    surfaces: [],
    hazards: [],
    banks: [],
    tunnels: [],
    fords: [],
    camps: [],
    halls: [],
    trestles: [],
    vents: [],
    barricades: [],
    stunts: [],
    boostPads: [],
    linearJumps: [],
    riverMonoliths: [],
    collapsingBridge: null,
    kickers: [],
    drops: [],
    encounters: [],
  };
  readonly rng: SeededRandom;
  readonly theme: CanyonTheme;
  readonly climbs: boolean;
  readonly forgivingGaps: boolean;
  readonly modifier: RunModifierId;
  private readonly input: RunLayoutInput;
  private dropBudget = 190;

  constructor(input: RunLayoutInput) {
    this.input = input;
    this.rng = input.rng;
    this.theme = input.theme;
    this.climbs = input.climbs;
    this.forgivingGaps = Boolean(input.forgivingGaps);
    this.modifier = input.modifier ?? 'none';
    // Scale drop height budget with biome dropCount AND this seed's actual vertical span (shallow vs mega gorge)
    const vertScale =
      input.totalVertical !== undefined ? Math.max(0.32, Math.min(1.65, input.totalVertical / 525)) : 1.0;
    this.dropBudget = Math.round((125 + input.theme.dropCount * 10) * vertScale + (input.extraDropBudget ?? 0));
  }

  boostPad(sStart: number, sEnd: number, opts: Partial<BoostPadDef> = {}): void {
    this.out.boostPads.push({
      id: this.out.boostPads.length,
      branch: 'main',
      sStart,
      sEnd,
      dCenter: opts.dCenter ?? 0,
      halfWidth: opts.halfWidth ?? 3.1,
      targetSpeed: opts.targetSpeed ?? 32.0,
      style: opts.style ?? 'rail_boost',
    });
  }

  /** 0 at the rim, 1 at the river: later sections hit harder. */
  progress(s: number): number {
    return Math.max(0, Math.min(1, s / this.input.totalLength));
  }

  wallSide(s: number): -1 | 1 {
    return this.input.wallSideAt(s);
  }

  kicker(s: number, opts: Partial<KickerDef> = {}): KickerDef {
    const fullWidth = this.rng.chance(0.55);
    const length = opts.length ?? this.rng.range(8.5, 11.2);
    const k: KickerDef = {
      id: this.out.kickers.length,
      branch: 'main',
      height: this.rng.range(1.9, 3.1),
      halfWidth: fullWidth ? 4.3 : this.rng.range(2.1, 2.7),
      dCenter: fullWidth ? 0 : this.rng.range(-1.2, 1.2),
      ...opts,
      sStart: s,
      sEnd: s + length,
      length,
    };
    this.out.kickers.push(k);
    return k;
  }

  /** A sheer step down. Returns false when the canyon has no height left to give. */
  drop(s: number, height = this.rng.range(7.2, 13.4) * this.theme.dropHeightScale): boolean {
    return this.cliff(s, Math.max(6.5, Math.min(15.2, height)), 26);
  }

  /** Any sheer step, with the landing slope easing out over `runOut` metres. */
  cliff(s: number, dropHeight: number, runOut: number): boolean {
    if (dropHeight > this.dropBudget) return false;
    // Down by the river there's nothing to drop into yet
    if (this.input.climbs && this.progress(s) < 0.2) return false;
    this.dropBudget -= dropHeight;
    // Whole metres: the 1 m path samples then hold the exact upper elevation right at the lip
    const sLipStart = Math.round(s);
    this.out.drops.push({
      id: this.out.drops.length,
      branch: 'main',
      sLipStart,
      sLipEnd: sLipStart + 2.4,
      sSlopeEnd: sLipStart + runOut,
      yUpper: 0,
      yLower: 0,
      dropHeight,
    });
    return true;
  }

  /**
   * Linked bends of a given radius. The river axis runs 0.9 m per metre of path, so the sideways swing
   * that gives radius R over a repeat of P metres is (0.9 P / 2 pi)^2 / R.
   */
  bends(sStart: number, sEnd: number, baseRadius: number, basePeriod: number): void {
    const own = this.input.biomeBends;
    const radius = own ? Math.max(33, baseRadius * own.radius) : baseRadius;
    const period = basePeriod * (own?.period ?? 1);
    this.out.corners.push({
      sStart,
      sEnd,
      amp: ((0.9 * period) / (Math.PI * 2)) ** 2 / radius,
      period,
      sign: this.rng.chance(0.5) ? 1 : -1,
    });
  }

  surface(sStart: number, sEnd: number, surface: SurfaceId): void {
    this.out.surfaces.push({ sStart, sEnd, surface });
  }

  hazard(h: Omit<HazardDef, 'id'>): void {
    this.out.hazards.push({ id: this.out.hazards.length, ...h });
  }

  encounter(s: number, e: Partial<EncounterDef> = {}): void {
    this.out.encounters.push({
      id: this.out.encounters.length,
      branch: 'main',
      type: 'target_gallery',
      sCenter: s,
      hasAerialTarget: false,
      banditCount: 0,
      barrelCount: 0,
      targetCount: 0,
      ...e,
    });
  }
}

const SECTION_SPECS: Record<Exclude<SectionType, MomentSection>, SectionSpec> = {
  // Kickers and ledge drops with room to flip
  classic: {
    weight: 1.6,
    air: true,
    length: [125, 190],
    build(b, s0, s1) {
      const { rng } = b;
      const wantsDrop = rng.chance(0.6);
      if (wantsDrop && b.drop(s0 + rng.range(26, 40))) {
        const lip = b.out.drops[b.out.drops.length - 1].sLipStart;
        b.encounter(lip + rng.range(14, 22), {
          type: 'bandit_outpost',
          hasAerialTarget: true,
          banditCount: rng.int(1, 3),
          barrelCount: rng.int(0, 2),
          targetCount: 1,
        });
        if (s1 - lip > 105) b.kicker(lip + rng.range(62, 74));
        return;
      }
      for (let s = s0 + rng.range(8, 18); s < s1 - 45; s += rng.range(78, 100)) {
        const k = b.kicker(s);
        b.encounter(k.sEnd + rng.range(12, 22), {
          hasAerialTarget: true,
          targetCount: rng.int(1, 2),
          barrelCount: rng.chance(0.5) ? 1 : 0,
          banditCount: rng.chance(0.4) ? 1 : 0,
        });
      }
    },
  },

  // One ledge drop after another, each landing running into the next lip
  ledges: {
    weight: 1.3,
    air: true,
    length: [150, 230],
    build(b, s0, s1) {
      const { rng } = b;
      for (let s = s0 + rng.range(18, 28); s < s1 - 45; s += rng.range(62, 78)) {
        if (!b.drop(s)) {
          b.kicker(s);
          continue;
        }
        b.encounter(s + rng.range(14, 22), {
          hasAerialTarget: true,
          targetCount: rng.int(0, 1),
          barrelCount: rng.chance(0.4) ? 1 : 0,
          banditCount: rng.chance(0.4) ? 1 : 0,
        });
      }
    },
  },

  // Linked corners tight enough that you have to slow down or slide
  chute: {
    weight: 1.5,
    length: [165, 250],
    build(b, s0, s1) {
      const { rng } = b;
      b.bends(s0, s1, rng.range(36, 48) - b.progress(s0) * 8, rng.range(104, 126));
      b.out.widths.push({ sStart: s0 + 10, sEnd: s1 - 10, halfWidth: 4.8 });
      if (rng.chance(0.3)) b.surface(s0 + 8, s1 - 8, 'slickrock');
      b.encounter((s0 + s1) / 2, { targetCount: 2 });
    },
  },

  // A shelf barely wider than the bike, with the gorge right there
  narrows: {
    weight: 1,
    length: [95, 145],
    build(b, s0, s1) {
      const { rng } = b;
      b.out.widths.push({ sStart: s0 + 12, sEnd: s1 - 12, halfWidth: rng.range(2.15, 2.5) - b.progress(s0) * 0.15 });
      b.bends(s0, s1, rng.range(105, 150), rng.range(105, 130));
      b.surface(s0 + 6, s1 - 6, 'slickrock');
      b.encounter((s0 + s1) / 2, { hasAerialTarget: true });
    },
  },

  // Fallen rock to weave through; every row leaves a clear lane
  boulders: {
    weight: 1.1,
    length: [115, 170],
    build(b, s0, s1) {
      const { rng } = b;
      b.out.widths.push({ sStart: s0, sEnd: s1, halfWidth: 4.9 });
      let laneSide = rng.chance(0.5) ? 1 : -1;
      const spacing = 33 - b.progress(s0) * 6;
      for (let s = s0 + 20; s < s1 - 12; s += spacing * rng.range(0.92, 1.12)) {
        const r = rng.range(0.75, 1.25);
        b.hazard({ kind: 'boulder', s, d: -laneSide * rng.range(0.1, 0.7), halfSpan: r, length: r, height: r * 1.5 });
        // A second rock closes the other lane
        if (rng.chance(0.65)) {
          const r2 = rng.range(0.6, 0.95);
          b.hazard({ kind: 'boulder', s: s + rng.range(-2, 2), d: -laneSide * rng.range(2.5, 3.2), halfSpan: r2, length: r2, height: r2 * 1.4 });
        }
        laneSide = rng.chance(0.8) ? -laneSide : laneSide;
      }
      b.encounter(s1 - 10, { type: 'bandit_outpost', banditCount: 1, targetCount: 1 });
    },
  },

  // The outer trail has fallen away: jump it off the ramp, or thread the strip left along the wall
  washout: {
    weight: 1,
    length: [120, 175],
    build(b, s0, s1) {
      const { rng } = b;
      b.out.widths.push({ sStart: s0, sEnd: s1, halfWidth: 4.8 });
      for (let s = s0 + 34; s < s1 - 34; s += rng.range(64, 78)) {
        const wall = b.wallSide(s);
        const length = rng.range(10.5, 12.5) + b.progress(s) * 1.5;
        // Solid strip from the wall inward; the gap runs from there off the gorge edge
        const strip = rng.range(2.3, 2.6);
        const inner = wall * (4.8 - strip);
        const outer = -wall * 5.6;
        b.hazard({
          kind: 'washout',
          s: s + length / 2,
          d: (inner + outer) / 2,
          halfSpan: Math.abs(inner - outer) / 2,
          length,
          height: 5,
        });
        const rampHalf = 1.7;
        b.kicker(s - 7.4, { length: 7, height: 1.35, halfWidth: rampHalf, dCenter: -wall * (4.6 - rampHalf) });
        b.encounter(s + length + 6, { hasAerialTarget: true });
      }
    },
  },

  // Fallen trunks: steer round the open end, or pop over the top
  logs: {
    weight: 0.9,
    length: [100, 150],
    build(b, s0, s1) {
      const { rng } = b;
      b.out.widths.push({ sStart: s0, sEnd: s1, halfWidth: 4.8 });
      let side = rng.chance(0.5) ? 1 : -1;
      for (let s = s0 + 22; s < s1 - 12; s += rng.range(30, 40)) {
        const halfSpan = rng.range(2.5, 3.1);
        b.hazard({ kind: 'log', s, d: side * (4.6 - halfSpan), halfSpan, length: 0.5, height: rng.range(0.42, 0.55) });
        side = -side;
      }
      b.encounter(s1 - 8, { targetCount: 2 });
    },
  },

  // Loose sand that drags and slides; the packed rut is the fast line
  sand: {
    weight: 0.8,
    length: [110, 165],
    build(b, s0, s1) {
      b.surface(s0, s1, 'sand');
      b.encounter((s0 + s1) / 2, { targetCount: 1, barrelCount: 1, type: 'bandit_outpost', banditCount: b.rng.int(1, 2) });
    },
  },

  // Evenly spaced jumps: land one at speed and you are already lined up for the next
  rhythm: {
    weight: 1.1,
    air: true,
    length: [165, 235],
    build(b, s0, s1) {
      const { rng } = b;
      const gap = rng.range(38, 43);
      const height = rng.range(1.2, 1.5);
      b.out.widths.push({ sStart: s0, sEnd: s1, halfWidth: 4.6 });
      for (let s = s0 + 14; s < s1 - 34; s += gap) {
        b.kicker(s, { length: 6.5, height, halfWidth: 4.1, dCenter: 0 });
      }
      b.encounter((s0 + s1) / 2, { hasAerialTarget: true });
    },
  },

  // A wide natural arena with a choice of kickers; tricks score double
  bowl: {
    weight: 0.8,
    air: true,
    length: [135, 165],
    build(b, s0, s1) {
      const { rng } = b;
      b.out.widths.push({ sStart: s0 + 6, sEnd: s1 - 8, halfWidth: 8.2 });
      const small = (s: number, d: number) => b.kicker(s, { length: 8, height: rng.range(1.8, 2.2), halfWidth: 1.8, dCenter: d });
      const big = (s: number, d: number) => b.kicker(s, { length: 11.5, height: rng.range(3.4, 3.9), halfWidth: 2.2, dCenter: d });
      const side = rng.chance(0.5) ? 1 : -1;
      big(s0 + 26, 0);
      small(s0 + 28, -5 * side);
      small(s0 + 28, 5 * side);
      big(s0 + 88, 3.4 * side);
      small(s0 + 90, -3.6 * side);
      b.encounter(s0 + 52, { hasAerialTarget: true, targetCount: 2 });
      b.encounter(s0 + 112, { hasAerialTarget: true, targetCount: 2 });
    },
  },

  // One enormous cliff
  megadrop: {
    weight: 0,
    air: true,
    length: [140, 160],
    build(b, s0) {
      const { rng } = b;
      const lip = s0 + 40;
      if (!b.cliff(lip, rng.range(22, 28), 56)) b.drop(lip);
      b.out.widths.push({ sStart: lip - 12, sEnd: lip + 90, halfWidth: 5.4 });
      b.encounter(lip + 24, { hasAerialTarget: true });
      b.encounter(lip + 34, { hasAerialTarget: true });
    },
  },

  // In under the rock, out of the light
  tunnel: {
    weight: 1,
    length: [105, 150],
    build(b, s0, s1) {
      const { rng } = b;
      b.out.tunnels.push({ style: 'tunnel', sStart: s0 + 14, sEnd: s1 - 12 });
      b.out.widths.push({ sStart: s0 + 6, sEnd: s1 - 6, halfWidth: 4.5 });
      b.bends(s0, s1, rng.range(62, 85), rng.range(105, 130));
      b.encounter((s0 + s1) / 2, { barrelCount: 2, banditCount: 1, type: 'bandit_outpost' });
    },
  },

  // Out of the sun into a cavern big enough to jump in, then pick a way between the stalagmites
  cave: {
    weight: 1,
    length: [165, 205],
    build(b, s0, s1) {
      const { rng } = b;
      const halfWidth = 6.6;
      b.out.tunnels.push({ style: 'cave', sStart: s0 + 14, sEnd: s1 - 12 });
      b.out.widths.push({ sStart: s0 + 4, sEnd: s1 - 4, halfWidth });
      b.bends(s0, s1, rng.range(85, 115), rng.range(125, 150));
      const k = b.kicker(s0 + rng.range(44, 52), { length: 9, height: rng.range(1.7, 2.2), halfWidth: 3, dCenter: 0 });
      let side = rng.chance(0.5) ? 1 : -1;
      for (let s = k.sEnd + 50; s < s1 - 24; s += rng.range(20, 26)) {
        const r = rng.range(0.6, 0.85);
        b.hazard({ kind: 'boulder', s, d: side * rng.range(0.3, 2), halfSpan: r, length: r, height: r * 3 });
        side = -side;
      }
      b.encounter(k.sEnd + 16, { hasAerialTarget: true, barrelCount: 1 });
    },
  },

  // Flat out under an overhang, past old ruins, with a target in every other opening between the pillars
  gallery: {
    weight: 1,
    length: [125, 165],
    build(b, s0, s1) {
      const { rng } = b;
      const halfWidth = 5;
      const zone: RoofZone = { style: 'gallery', sStart: s0 + 12, sEnd: s1 - 12 };
      b.out.tunnels.push(zone);
      b.out.widths.push({ sStart: s0, sEnd: s1, halfWidth });
      b.bends(s0, s1, rng.range(120, 160), rng.range(120, 150));
      const wall = b.wallSide((s0 + s1) / 2);
      const targetSpots: { s: number; d: number }[] = [];
      const firstMiddle = zone.sStart + GALLERY_FIRST + GALLERY_OPENING / 2;
      for (let s = firstMiddle + GALLERY_PITCH; s < zone.sEnd - 8; s += GALLERY_PITCH * 2) {
        targetSpots.push({ s, d: -wall * (halfWidth - 0.4) });
      }
      b.encounter((s0 + s1) / 2, { targetCount: targetSpots.length, targetSpots });
    },
  },

  // A stream over the trail: it kicks up spray, slows you and is slick on the way out
  ford: {
    weight: 1,
    length: [95, 125],
    build(b, s0, s1) {
      const s = (s0 + s1) / 2;
      const halfLength = b.rng.range(5, 7);
      b.out.fords.push({ s, halfLength });
      b.surface(s - halfLength - 9, s - halfLength, 'slickrock');
      b.surface(s - halfLength, s + halfLength, 'water');
      b.surface(s + halfLength, s + halfLength + 16, 'slickrock');
      b.out.widths.push({ sStart: s0, sEnd: s1, halfWidth: 4.8 });
      b.encounter(s + halfLength + 26, { targetCount: 2 });
    },
  },

  // The trail is gone for far too long to jump: carry speed along the banked cliff
  wallride: {
    weight: 1,
    length: [115, 140],
    build(b, s0, s1) {
      const { rng } = b;
      const halfWidth = 4.8;
      const s = (s0 + s1) / 2 + 4;
      const wall = b.wallSide(s);
      const length = rng.range(30, 38);
      const width = 4.1;
      b.out.widths.push({ sStart: s0, sEnd: s1, halfWidth });
      b.out.banks.push({ sStart: s - length / 2 - 24, sEnd: s + length / 2 + 14, width, height: 2.9 });
      const inner = wall * (halfWidth - width + 0.2);
      const outer = -wall * (halfWidth + 0.8);
      b.hazard({ kind: 'washout', s, d: (inner + outer) / 2, halfSpan: Math.abs(inner - outer) / 2, length, height: 6 });
      b.encounter(s, { hasAerialTarget: true });
    },
  },

  // A spine of rock divides the trail: gaps & jumps for a big bonus on the gorge side, an easy ride by the wall
  split: {
    weight: 1.15,
    length: [150, 180],
    build(b, s0, s1) {
      const { rng } = b;
      const halfWidth = 7.6;
      const s = (s0 + s1) / 2 + 4;
      const wall = b.wallSide(s);
      const length = s1 - s0 - 66;
      b.out.widths.push({ sStart: s0 + 10, sEnd: s1 - 8, halfWidth });
      b.hazard({ kind: 'spine', s, d: wall * 0.6, halfSpan: SPINE_HALF_WIDTH, length, height: 2.1 });
      const gaps = length > 95 ? 2 : 1;
      const spacing = length / gaps;
      for (let i = 0; i < gaps; i++) {
        const gapLength = rng.range(8.5, 10.5);
        const start = s - length / 2 + spacing * (i + 0.5) - 1;
        const near = wall * (0.6 - SPINE_HALF_WIDTH - 0.2);
        const far = -wall * (halfWidth + 0.8);
        b.hazard({
          kind: 'washout',
          s: start + gapLength / 2,
          d: (near + far) / 2,
          halfSpan: Math.abs(near - far) / 2,
          length: gapLength,
          height: 5,
        });
        b.kicker(start - 7.9, { length: 7.5, height: rng.range(1.5, 1.8), halfWidth: 2.4, dCenter: -wall * 4 });
        b.encounter(start + gapLength * 0.5 + 2, { hasAerialTarget: true });
      }
    },
  },

  // Outlaws at home: tents, a fire and more guns than anywhere else
  camp: {
    weight: 1,
    length: [95, 125],
    build(b, s0, s1) {
      const { rng } = b;
      b.out.camps.push({ sStart: s0 + 10, sEnd: s1 - 10 });
      b.out.widths.push({ sStart: s0, sEnd: s1, halfWidth: 6.6 });
      b.encounter(s0 + 34, { type: 'bandit_outpost', banditCount: rng.int(2, 3), barrelCount: 2, targetCount: 1 });
      b.encounter(s1 - 30, { type: 'bandit_outpost', banditCount: 2, barrelCount: 1, targetCount: 1 });
    },
  },

  // Colossal multi-chamber Moria mountain halls: Gatehouse & Grand Colonnade -> Bridge of Khazad-dum Chasm -> Sentinel Vault
  halls: {
    weight: 1.25,
    air: true,
    length: [315, 445],
    build(b, s0, s1) {
      const { rng } = b;
      const hallStart = s0 + 10;
      const hallEnd = s1 - 10;
      const span = hallEnd - hallStart;
      const chasmStart = hallStart + span * 0.36;
      const chasmEnd = hallStart + span * 0.65;
      const cavernHalfWidth = rng.range(28, 33);
      const vaultHeight = rng.range(39, 44);
      const wall = b.wallSide((s0 + s1) / 2);

      b.out.halls.push({
        sStart: hallStart,
        sEnd: hallEnd,
        chasmStart,
        chasmEnd,
        cavernHalfWidth,
        vaultHeight,
      });
      b.out.tunnels.push({ style: 'hall', sStart: hallStart, sEnd: hallEnd });
      // Three dramatic spatial transitions: 21m wide Grand Colonnade -> 8.6m Chasm Bridge -> 21.6m Sentinel Vault!
      b.out.widths.push({ sStart: s0 + 2, sEnd: chasmStart - 8, halfWidth: 10.4 });
      b.out.widths.push({ sStart: chasmStart + 4, sEnd: chasmEnd - 4, halfWidth: 4.3 });
      b.out.widths.push({ sStart: chasmEnd + 8, sEnd: s1 - 2, halfWidth: 10.8 });
      // Broad, stately curve so the endless colonnade, hanging chandeliers & distant chasm recede majestically
      b.bends(s0, s1, rng.range(165, 225), rng.range(230, 290));
      b.surface(s0 + 8, s1 - 8, 'slickrock');

      // --- CHAMBER I: Grand Colonnade (inner nave pillars, fallen rubble, sunken central crypt trench) ---
      const pillarD1 = 4.65;
      for (let s = hallStart + 22; s < chasmStart - 16; s += 24) {
        b.hazard({ kind: 'pillar', s, d: -pillarD1, halfSpan: 1.05, length: 2.1, height: 42 });
        b.hazard({ kind: 'pillar', s, d: pillarD1, halfSpan: 1.05, length: 2.1, height: 42 });
      }
      const c1Mid = (hallStart + chasmStart) * 0.5 + 4;
      const trenchLen = rng.range(10.0, 12.0);
      b.hazard({
        kind: 'washout',
        s: c1Mid,
        d: 0,
        halfSpan: 2.15,
        length: trenchLen,
        height: 6.8,
      });
      b.kicker(c1Mid - trenchLen * 0.5 - 8.4, {
        length: 8.0,
        height: rng.range(1.85, 2.15),
        halfWidth: 2.25,
        dCenter: 0,
      });
      // Fallen carved rubble in one outer aisle so side-aisle routes still weave
      b.hazard({
        kind: 'boulder',
        s: c1Mid - 6,
        d: -wall * 7.6,
        halfSpan: 1.0,
        length: 1.0,
        height: 1.45,
      });
      b.encounter(c1Mid + 2, {
        type: 'bandit_outpost',
        hasAerialTarget: true,
        banditCount: rng.int(1, 2),
        barrelCount: 1,
        targetCount: 1,
      });

      // --- CHAMBER II: The Great Chasm Viaduct Bridge (narrow bridge over 26m abyss + shattered mid-span gap!) ---
      const c2Mid = (chasmStart + chasmEnd) * 0.5;
      const gapLen = rng.range(10.5, 12.5);
      // Narrow 2.4m intact stone bridge rib remains on `wall` side; outer 6.2m of bridge deck is shattered into the abyss!
      const strip = 2.45;
      const inner = wall * (4.3 - strip);
      const outer = -wall * 5.2;
      b.hazard({
        kind: 'washout',
        s: c2Mid,
        d: (inner + outer) * 0.5,
        halfSpan: Math.abs(inner - outer) * 0.5,
        length: gapLen,
        height: 18,
      });
      b.kicker(c2Mid - gapLen * 0.5 - 8.2, {
        length: 7.8,
        height: 1.9,
        halfWidth: 1.85,
        dCenter: -wall * 1.65,
      });
      b.encounter(c2Mid + 1.5, {
        type: 'target_gallery',
        hasAerialTarget: true,
        banditCount: 0,
        barrelCount: 1,
        targetCount: 0,
      });

      // --- CHAMBER III: The Sentinel Vault (colossal monolith statues, twin colonnade & grand kicker arena) ---
      const pillarD3 = 4.85;
      for (let s = chasmEnd + 22; s < hallEnd - 18; s += 24) {
        b.hazard({ kind: 'pillar', s, d: -pillarD3, halfSpan: 1.05, length: 2.1, height: 42 });
        b.hazard({ kind: 'pillar', s, d: pillarD3, halfSpan: 1.05, length: 2.1, height: 42 });
      }
      const c3Mid = (chasmEnd + hallEnd) * 0.5;
      b.kicker(c3Mid - 14, {
        length: 9.2,
        height: rng.range(2.25, 2.65),
        halfWidth: 2.8,
        dCenter: 0,
      });
      b.encounter(c3Mid + 6, {
        type: 'bandit_outpost',
        hasAerialTarget: true,
        banditCount: 2,
        barrelCount: 2,
        targetCount: 2,
      });
    },
  },

  // Sinuous Antelope-style slot canyon: tall sandstone walls on both sides & dual-banked halfpipe S-bends
  slot: {
    weight: 1.05,
    length: [160, 220],
    build(b, s0, s1) {
      const { rng } = b;
      const halfWidth = 4.65;
      b.out.tunnels.push({ style: 'slot', sStart: s0 + 10, sEnd: s1 - 10 });
      b.out.widths.push({ sStart: s0 + 4, sEnd: s1 - 4, halfWidth });
      b.bends(s0, s1, rng.range(38, 48) - b.progress(s0) * 5, rng.range(92, 112));
      b.surface(s0 + 6, s1 - 6, 'slickrock');
      b.out.banks.push({ sStart: s0 + 6, sEnd: s1 - 6, width: 2.85, height: 2.3, side: 'both' });
      b.encounter(s0 + (s1 - s0) * 0.36, { hasAerialTarget: true, targetCount: 1 });
      b.encounter(s0 + (s1 - s0) * 0.72, { hasAerialTarget: true, targetCount: 1, barrelCount: 1 });
    },
  },

  // Cantilevered frontier wooden mining trestle with iron ore rails & missing outer plank bays
  trestle: {
    weight: 1.0,
    air: true,
    length: [135, 180],
    build(b, s0, s1) {
      const { rng } = b;
      const halfWidth = 4.5;
      const wall = b.wallSide((s0 + s1) / 2);
      const tStart = s0 + 8;
      const tEnd = s1 - 8;
      b.out.trestles.push({ sStart: tStart, sEnd: tEnd, railSide: wall });
      b.out.widths.push({ sStart: s0, sEnd: s1, halfWidth });
      b.bends(s0, s1, rng.range(120, 165), rng.range(135, 175));

      const span = tEnd - tStart;
      const gapStarts = span > 142 ? [tStart + 36, tStart + span - 46] : [tStart + span * 0.45];
      for (const gs of gapStarts) {
        const length = rng.range(10.0, 12.5);
        // Inner iron-rail catwalk strip (~2.5m wide) hugs the cliff wall; outer plank bay is missing!
        const strip = 2.55;
        const inner = wall * (halfWidth - strip);
        const outer = -wall * (halfWidth + 0.8);
        b.hazard({
          kind: 'washout',
          s: gs + length * 0.5,
          d: (inner + outer) * 0.5,
          halfSpan: Math.abs(inner - outer) * 0.5,
          length,
          height: 6.5,
        });
        const rampHalf = 1.6;
        b.kicker(gs - 7.6, {
          length: 7.2,
          height: 1.55,
          halfWidth: rampHalf,
          dCenter: -wall * (halfWidth - rampHalf - 0.15),
        });
        b.encounter(gs + length * 0.5 + 3, {
          hasAerialTarget: true,
          barrelCount: 1,
          banditCount: rng.chance(0.5) ? 1 : 0,
        });
      }
    },
  },

  // Steaming geothermal mineral flats: timed geyser vents launch you skyward or blast you sideways
  geysers: {
    weight: 1.0,
    air: true,
    length: [135, 185],
    build(b, s0, s1) {
      const { rng } = b;
      const halfWidth = 6.2;
      b.out.widths.push({ sStart: s0 + 4, sEnd: s1 - 4, halfWidth });
      b.surface(s0 + 6, s1 - 6, 'slickrock');
      b.bends(s0, s1, rng.range(95, 135), rng.range(120, 150));

      let side = rng.chance(0.5) ? 1 : -1;
      let ventIdx = 0;
      for (let s = s0 + 24; s < s1 - 24; s += rng.range(23, 28)) {
        const centered = ventIdx % 2 === 0;
        const d = centered ? rng.range(-0.9, 0.9) : side * rng.range(2.1, 3.1);
        b.out.vents.push({
          id: b.out.vents.length,
          s,
          d,
          radius: 1.9,
          period: rng.range(4.2, 5.2),
          phase: (ventIdx * 0.37 + rng.range(0, 0.25)) % 1,
        });
        if (centered) {
          // Low mineral outcrop 11m past the vent: catching the steam updraft sails right over it!
          const r = rng.range(0.7, 0.95);
          b.hazard({ kind: 'boulder', s: s + 11.5, d, halfSpan: r, length: r, height: r * 1.35 });
          b.encounter(s + 9.5, { hasAerialTarget: true, targetCount: 1 });
        }
        side = -side;
        ventIdx++;
      }
    },
  },

  // Abandoned cut-stone quarry: shoot the TNT kegs to blast timber barricades open on the fast straight line
  quarry: {
    weight: 1.0,
    length: [145, 195],
    build(b, s0, s1) {
      const { rng } = b;
      const halfWidth = 6.3;
      const wall = b.wallSide((s0 + s1) / 2);
      b.out.widths.push({ sStart: s0 + 4, sEnd: s1 - 4, halfWidth });
      b.surface(s0 + 6, s1 - 6, 'slickrock');

      const span = s1 - s0;
      const chokeOffsets = span > 162 ? [50, span - 54] : [span * 0.48];
      const firstSide: -1 | 1 = rng.chance(0.5) ? wall : (-wall as -1 | 1);
      for (let ci = 0; ci < chokeOffsets.length; ci++) {
        const sBar = s0 + chokeOffsets[ci];
        const bypassSide: -1 | 1 = (ci % 2 === 0 ? firstSide : -firstSide) as -1 | 1;
        const barHalf = 2.85;
        // Barricade seals the fast line on the opposite side of `bypassSide`, leaving a ~3.2m outer chicane
        const barD = -bypassSide * 1.45;
        const breachId = b.out.barricades.length;
        b.out.barricades.push({
          id: breachId,
          s: sBar,
          d: barD,
          halfSpan: barHalf,
          height: 2.35,
          bypassSide,
        });
        b.hazard({
          kind: 'barricade',
          breachId,
          s: sBar,
          d: barD,
          halfSpan: barHalf,
          length: 1.5,
          height: 2.35,
        });
        // A small crate/boulder in the bypass chicane forces a tight slow weave if you didn't shoot the kegs
        b.hazard({
          kind: 'boulder',
          s: sBar + 5.5,
          d: bypassSide * (halfWidth - 1.35),
          halfSpan: 0.72,
          length: 0.72,
          height: 1.05,
        });
        // Bonus straight-line kicker tucked right behind the first breached barricade!
        if (ci === 0) {
          b.kicker(sBar + 9.5, { length: 8.2, height: 2.05, halfWidth: 2.35, dCenter: barD });
        }
        // Two bright red TNT barrels placed right in front of the barricade for a clean high-speed shot
        b.encounter(sBar - 2.4, {
          type: 'bandit_outpost',
          hasAerialTarget: ci === 0,
          banditCount: 1,
          barrelCount: 2,
          targetCount: 1,
          barrelSpots: [
            { s: sBar - 2.6, d: barD - 0.85 },
            { s: sBar - 2.3, d: barD + 0.85 },
          ],
        });
      }
    },
  },

  // 360-degree vertical daredevil timber & iron loop cantilevered over the gorge edge
  death_loop: {
    weight: 0.95,
    air: true,
    length: [130, 165],
    build(b, s0, s1) {
      const { rng } = b;
      const mid = (s0 + s1) * 0.5;
      const span = 52;
      const loopStart = Math.round(mid - span * 0.5 + 8);
      const loopEnd = loopStart + span;
      const radius = rng.range(11.2, 13.0);
      // Generous flared approach & exit apron so riders line up cleanly and never scrape the cliff wall
      b.out.widths.push({ sStart: s0 + 4, sEnd: s1 - 4, halfWidth: 6.4 });
      b.surface(s0 + 6, s1 - 6, 'slickrock');
      // Always place a grounded steel rail / steam boost strip on the approach so climbs & recoveries hit loop speed!
      b.boostPad(loopStart - 34, loopStart - 4, {
        dCenter: 0,
        halfWidth: 3.2,
        targetSpeed: b.climbs ? 33.5 : 31.8,
        style: b.climbs ? 'steam_jet' : 'rail_boost',
      });
      // Always draw, even when Forgiving forces the bypass on: skipping the draw would shift every later
      // random choice, and the same seed would lay out a different run in Strict and Forgiving
      const bypassRoll = rng.chance(0.28);
      const hasBypass = b.forgivingGaps || bypassRoll;
      b.out.stunts.push({
        id: b.out.stunts.length,
        kind: 'death_loop',
        sStart: loopStart,
        sEnd: loopEnd,
        radius,
        halfWidth: 2.75,
        minEntrySpeed: 23.5,
        hasBypass,
        label: 'DEATH LOOP',
      });
      // Celebratory kicker or aerial bullseye on the exit straight
      b.encounter(loopEnd + 16, { hasAerialTarget: true, targetCount: 1 });
    },
  },

  // 360-degree axial barrel-roll timber & iron corkscrew ribbon!
  corkscrew: {
    weight: 0.9,
    air: true,
    length: [135, 170],
    build(b, s0, s1) {
      const { rng } = b;
      const mid = (s0 + s1) * 0.5;
      const span = 68;
      const csStart = Math.round(mid - span * 0.5 + 6);
      const csEnd = csStart + span;
      b.out.widths.push({ sStart: s0 + 4, sEnd: s1 - 4, halfWidth: 6.2 });
      b.surface(s0 + 6, s1 - 6, 'slickrock');
      b.boostPad(csStart - 30, csStart - 4, {
        dCenter: 0,
        halfWidth: 3.1,
        targetSpeed: b.climbs ? 33.0 : 31.0,
        style: 'rail_boost',
      });
      b.out.stunts.push({
        id: b.out.stunts.length,
        kind: 'corkscrew',
        sStart: csStart,
        sEnd: csEnd,
        radius: rng.range(4.1, 4.9),
        halfWidth: 2.7,
        minEntrySpeed: 21.0,
        hasBypass: b.forgivingGaps,
        label: 'CANYON CORKSCREW',
      });
      b.encounter(csEnd + 14, { hasAerialTarget: true, targetCount: 2 });
    },
  },

  // Deep perpendicular tributary side-canyon slicing completely across the shelf: full-gas open-air gap jump!
  side_chasm: {
    weight: 1.05,
    air: true,
    length: [135, 175],
    build(b, s0, s1) {
      const { rng } = b;
      const mid = (s0 + s1) * 0.5;
      const gapSpan = rng.range(20, 29) * (b.modifier === 'mega_air' ? 1.15 : 1.0);
      const sTakeoff = Math.round(mid - gapSpan * 0.5 + 4);
      const sLand = Math.round(sTakeoff + gapSpan);
      const kickerLength = 10.5;
      const kickerHeight = rng.range(2.6, 3.3);
      b.out.widths.push({ sStart: s0 + 4, sEnd: sTakeoff + 2, halfWidth: 5.4 });
      b.out.widths.push({ sStart: sLand - 2, sEnd: s1 - 4, halfWidth: 7.4 });
      b.surface(s0 + 6, sTakeoff, 'slickrock');
      // Undulation can leave the far shelf level with the lip over a 30 m gap (~28 m/s): feed every gap a boost
      b.boostPad(sTakeoff - kickerLength - 26, sTakeoff - kickerLength - 2, {
        dCenter: 0,
        halfWidth: 3.2,
        targetSpeed: 31.5,
        style: b.climbs ? 'steam_jet' : 'rail_boost',
      });
      b.out.linearJumps.push({
        id: b.out.linearJumps.length,
        kind: 'gorge_gap',
        sTakeoff,
        sLand,
        stepRise: 0,
        kickerHeight,
        kickerLength,
        minClearSpeed: b.climbs ? 21.5 : 20.0,
        landingHalfWidth: 7.2,
        label: 'SIDE-CHASM GAP',
      });
      b.encounter((sTakeoff + sLand) * 0.5, { hasAerialTarget: true, targetCount: 1 });
    },
  },

  // Uphill / ridge tier step-up: launch skyward onto a higher rock shelf (+5..8m)!
  step_up: {
    weight: 1.0,
    air: true,
    length: [135, 175],
    build(b, s0, s1) {
      const { rng } = b;
      const mid = (s0 + s1) * 0.5;
      const gapSpan = rng.range(17, 23);
      const sTakeoff = Math.round(mid - gapSpan * 0.5 + 6);
      const sLand = Math.round(sTakeoff + gapSpan);
      const stepRise = b.climbs ? rng.range(4.8, 7.2) : rng.range(3.6, 5.4);
      const kickerLength = 11.0;
      const kickerHeight = rng.range(3.2, 4.1);
      b.out.widths.push({ sStart: s0 + 4, sEnd: sTakeoff + 2, halfWidth: 5.4 });
      b.out.widths.push({ sStart: sLand - 2, sEnd: s1 - 4, halfWidth: 7.4 });
      b.surface(s0 + 6, s1 - 6, 'slickrock');
      // Always feed a boost strip into a Step-Up so both climb and descent riders clear the vertical rise crisply
      b.boostPad(sTakeoff - kickerLength - 28, sTakeoff - kickerLength - 2, {
        dCenter: 0,
        halfWidth: 3.2,
        targetSpeed: 32.5,
        style: b.climbs ? 'steam_jet' : 'rail_boost',
      });
      b.out.linearJumps.push({
        id: b.out.linearJumps.length,
        kind: 'step_up',
        sTakeoff,
        sLand,
        stepRise,
        kickerHeight,
        kickerLength,
        minClearSpeed: 22.5,
        landingHalfWidth: 7.2,
        label: 'SKY STEP-UP',
      });
      b.encounter((sTakeoff + sLand) * 0.5, { hasAerialTarget: true, targetCount: 1 });
    },
  },

  // Sweeping curved 360-deg cliff-bore tunnel with arched sunlit windows looking straight out over the abyss
  bore_spiral: {
    weight: 1.0,
    length: [155, 220],
    build(b, s0, s1) {
      const { rng } = b;
      const halfWidth = 4.9;
      b.out.tunnels.push({ style: 'bore_gallery', sStart: s0 + 12, sEnd: s1 - 12 });
      b.out.widths.push({ sStart: s0 + 4, sEnd: s1 - 4, halfWidth });
      b.bends(s0, s1, rng.range(44, 58), rng.range(115, 145));
      b.surface(s0 + 8, s1 - 8, 'slickrock');
      if (b.climbs) {
        b.boostPad(s0 + 26, s0 + 52, { dCenter: 0, halfWidth: 2.6, targetSpeed: 30.5, style: 'rail_boost' });
      }
      b.encounter(s0 + (s1 - s0) * 0.45, { type: 'bandit_outpost', banditCount: 1, barrelCount: 2, targetCount: 1 });
      b.encounter(s1 - 24, { hasAerialTarget: true, targetCount: 1 });
    },
  },

  // Low-canyon riverbed monolith slalom: wide wet stone & sandbar flats weaving between towering rock spires
  river_run: {
    weight: 0.95,
    air: true,
    length: [175, 240],
    build(b, s0, s1) {
      const { rng } = b;
      const halfWidth = 7.8;
      b.out.widths.push({ sStart: s0 + 6, sEnd: s1 - 6, halfWidth });
      b.surface(s0 + 10, s1 - 10, rng.chance(0.55) ? 'slickrock' : 'sand');
      b.bends(s0, s1, rng.range(78, 108), rng.range(120, 155));
      let side = rng.chance(0.5) ? 1 : -1;
      for (let s = s0 + 34; s < s1 - 36; s += rng.range(44, 56)) {
        const dMon = side * rng.range(2.2, 3.4);
        const rad = rng.range(1.35, 1.85);
        b.out.riverMonoliths.push({ s, d: dMon, radius: rad, height: rng.range(24, 38) });
        b.hazard({ kind: 'pillar', s, d: dMon, halfSpan: rad * 0.92, length: rad * 1.8, height: 28 });
        // Fast kicker tucked on the open side opposite the spire!
        b.kicker(s - 6, {
          length: 8.4,
          height: rng.range(1.7, 2.2),
          halfWidth: 2.1,
          dCenter: -side * 3.5,
        });
        side = -side;
      }
      const fordS = (s0 + s1) * 0.5;
      b.out.fords.push({ s: fordS, halfLength: 5.5 });
      b.surface(fordS - 5.5, fordS + 5.5, 'water');
      b.encounter(fordS + 14, { hasAerialTarget: true, targetCount: 2, barrelCount: 1 });
    },
  },

  // Massive steeply-banked sandstone halfpipe amphitheater with big transfer kickers & high-G carving walls
  vert_bowl: {
    weight: 0.95,
    air: true,
    length: [155, 205],
    build(b, s0, s1) {
      const { rng } = b;
      const halfWidth = 8.4;
      b.out.widths.push({ sStart: s0 + 6, sEnd: s1 - 6, halfWidth });
      b.surface(s0 + 6, s1 - 6, 'slickrock');
      b.bends(s0, s1, rng.range(52, 68), rng.range(115, 145));
      b.out.banks.push({ sStart: s0 + 8, sEnd: s1 - 8, width: 4.8, height: 4.4, side: 'both' });
      b.kicker(s0 + 38, { length: 10.5, height: rng.range(3.0, 3.6), halfWidth: 2.4, dCenter: 0 });
      b.kicker(s0 + (s1 - s0) * 0.62, { length: 10.5, height: rng.range(3.1, 3.8), halfWidth: 2.4, dCenter: 0 });
      b.encounter(s0 + 62, { hasAerialTarget: true, targetCount: 2 });
      b.encounter(s0 + (s1 - s0) * 0.76, { hasAerialTarget: true, targetCount: 2 });
    },
  },

  // Elevated cantilevered trestle viaduct paired with twin boost rails & a dramatic plunge ramp off the end!
  over_under: {
    weight: 0.95,
    air: true,
    length: [165, 220],
    build(b, s0, s1) {
      const { rng } = b;
      const halfWidth = 6.6;
      const wall = b.wallSide((s0 + s1) / 2);
      const tStart = s0 + 10;
      const tEnd = s1 - 24;
      b.out.trestles.push({ sStart: tStart, sEnd: tEnd, railSide: wall });
      b.out.widths.push({ sStart: s0 + 4, sEnd: s1 - 4, halfWidth });
      // Fast iron rail boost strip along the cliff-side rail deck
      b.boostPad(tStart + 18, tStart + 58, {
        dCenter: wall * (halfWidth - 1.5),
        halfWidth: 1.8,
        targetSpeed: 33.5,
        style: 'rail_boost',
      });
      // Outer-deck gap jump mid-viaduct + big finale launch ramp off the trestle end
      const midGap = (tStart + tEnd) * 0.5;
      const gapLen = rng.range(11.5, 14.0);
      const strip = 2.6;
      const inner = wall * (halfWidth - strip);
      const outer = -wall * (halfWidth + 0.8);
      b.hazard({
        kind: 'washout',
        s: midGap,
        d: (inner + outer) * 0.5,
        halfSpan: Math.abs(inner - outer) * 0.5,
        length: gapLen,
        height: 7.5,
      });
      b.kicker(midGap - gapLen * 0.5 - 8.2, {
        length: 7.8,
        height: 1.95,
        halfWidth: 2.1,
        dCenter: -wall * 2.4,
      });
      b.kicker(tEnd - 12, { length: 10.5, height: 2.9, halfWidth: 3.4, dCenter: 0 });
      b.encounter(midGap + 4, { hasAerialTarget: true, banditCount: 1, barrelCount: 1, targetCount: 1 });
      b.encounter(tEnd + 10, { hasAerialTarget: true, targetCount: 2 });
    },
  },
};

/** Open, gently winding trail with nothing else on it. */
const MOMENT_STAGE: SectionSpec = {
  weight: 0,
  length: [230, 280],
  build(b, s0, s1) {
    b.out.widths.push({ sStart: s0, sEnd: s1, halfWidth: 5.1 });
    b.bends(s0, s1, b.rng.range(95, 130), b.rng.range(120, 150));
  },
};

/** How likely each big moment is, given the weather. A collapsing bridge needs a rope bridge on the main line. */
function momentOdds(input: RunLayoutInput): [MomentSection | 'collapse', number][] {
  const { weatherId, rainIntensity, dustIntensity, isColdMountain, biomeId } = input.theme;
  const raining = rainIntensity > 0.3;
  const dusty = weatherId === 'dust_storm' && !isColdMountain;
  const ropeBridge = input.bridges.some((br) => br.branch === 'main' && br.style === 'rope_suspension');
  const collapseBoost = input.archetype === 'abyss_crossings' || input.archetype === 'cataclysm' ? 1.8 : 1.0;
  return [
    ['flood', raining ? 4 : input.archetype === 'river_slalom' ? 1.4 : 0],
    ['storm', isColdMountain ? 0 : dusty ? 4 : raining ? 0 : 0.35 * Math.min(2, dustIntensity)],
    ['rockslide', biomeId === 'himalaya' ? 2.1 : input.archetype === 'switchback_pass' ? 2.0 : 1.3],
    ['chase', input.archetype === 'cataclysm' ? 2.0 : 1.3],
    ['collapse', ropeBridge ? collapseBoost : 0],
  ];
}

/** What each canyon is known for. Anything not listed keeps its normal odds. */
const BIOME_TASTE: Record<CanyonBiomeId, Partial<Record<SectionType, number>>> = {
  kaibab: { classic: 1.5, ledges: 1.5, narrows: 1.3, gallery: 1.4, sand: 0.5, halls: 1.3, slot: 1.4, trestle: 1.5, quarry: 1.4, death_loop: 1.3, side_chasm: 1.4 },
  vermilion: { tunnel: 1.7, gallery: 1.8, ford: 1.8, chute: 1.4, rhythm: 0.5, slot: 2.1, trestle: 1.4, quarry: 1.3, halls: 0.9, bore_spiral: 1.7, vert_bowl: 1.4 },
  black_gorge: { boulders: 1.8, tunnel: 1.5, cave: 1.7, narrows: 1.6, sand: 0.2, bowl: 0.5, halls: 2.3, trestle: 1.6, geysers: 1.3, quarry: 1.1, bore_spiral: 1.9, side_chasm: 1.6 },
  bryce: { gallery: 1.6, wallride: 2, rhythm: 1.8, logs: 1.5, camp: 1.3, slot: 1.9, trestle: 1.5, quarry: 1.5, geysers: 1.1, death_loop: 1.6, corkscrew: 1.6, vert_bowl: 1.7 },
  painted: { sand: 2.2, rhythm: 1.7, bowl: 1.8, ford: 0.4, tunnel: 0.5, cave: 0.6, geysers: 2.2, slot: 1.6, quarry: 1.4, halls: 0.7, death_loop: 1.8, corkscrew: 1.7, vert_bowl: 1.8 },
  marble: { cave: 2.2, ford: 2, ledges: 1.6, washout: 1.5, sand: 0.4, halls: 2.0, geysers: 1.8, slot: 1.2, trestle: 1.0, river_run: 2.0, bore_spiral: 1.5 },
  alpine_gorge: { ford: 2.6, gallery: 2.1, tunnel: 1.7, logs: 1.9, trestle: 1.6, boulders: 1.5, ledges: 1.5, chute: 1.3, sand: 0.05, geysers: 0.1, river_run: 1.9, over_under: 1.6, bore_spiral: 1.6 },
  himalaya: { narrows: 2.2, halls: 2.3, boulders: 1.9, megadrop: 1.7, chute: 1.6, sand: 1.2, tunnel: 1.4, ledges: 1.5, logs: 0.15, geysers: 0.0, ford: 0.5, side_chasm: 1.9, step_up: 1.7, bore_spiral: 1.8 },
};

interface ArchetypeDeckProfile {
  /** Guaranteed/signature sections heavily boosted so the seed immediately reads as a distinct track! */
  signature: readonly SectionType[];
  /** Supporting spotlight sections that match this archetype's rhythm. */
  favored: readonly SectionType[];
  /** Archetype-matched openers for Act I (first section sets the tone right out of the gate). */
  openers: readonly SectionType[];
  /** Archetype-matched finales for Act III. */
  finales: readonly [SectionType, number][];
  /** Guaranteed hero section forced into Act II (mid-run) if space allows. */
  guaranteedHero: readonly SectionType[];
}

const ARCHETYPE_PROFILES: Record<LinearArchetype, ArchetypeDeckProfile> = {
  stunt_canyon: {
    signature: ['death_loop', 'corkscrew', 'vert_bowl', 'side_chasm', 'step_up'],
    favored: ['bowl', 'rhythm', 'classic', 'over_under', 'ledges', 'geysers'],
    openers: ['rhythm', 'classic', 'vert_bowl', 'step_up', 'geysers'],
    finales: [['death_loop', 2.4], ['megadrop', 1.8], ['vert_bowl', 1.5], ['bowl', 1.2]],
    guaranteedHero: ['death_loop', 'corkscrew'],
  },
  switchback_pass: {
    signature: ['chute', 'bore_spiral', 'wallride', 'vert_bowl', 'split'],
    favored: ['narrows', 'boulders', 'slot', 'ledges', 'step_up', 'logs'],
    openers: ['chute', 'ledges', 'slot', 'boulders', 'classic'],
    finales: [['wallride', 1.8], ['vert_bowl', 1.7], ['megadrop', 1.6], ['corkscrew', 1.1]],
    guaranteedHero: ['bore_spiral', 'vert_bowl'],
  },
  abyss_crossings: {
    signature: ['side_chasm', 'over_under', 'trestle', 'washout', 'corkscrew'],
    favored: ['narrows', 'split', 'gallery', 'step_up', 'ledges', 'death_loop'],
    openers: ['trestle', 'over_under', 'classic', 'side_chasm', 'ledges'],
    finales: [['megadrop', 2.2], ['side_chasm', 1.7], ['death_loop', 1.4], ['over_under', 1.3]],
    guaranteedHero: ['side_chasm', 'over_under'],
  },
  underworld: {
    signature: ['halls', 'bore_spiral', 'cave', 'tunnel', 'quarry'],
    favored: ['gallery', 'slot', 'boulders', 'geysers', 'step_up', 'death_loop'],
    openers: ['quarry', 'tunnel', 'bore_spiral', 'gallery', 'camp'],
    finales: [['halls', 2.6], ['megadrop', 1.3], ['death_loop', 1.2], ['vert_bowl', 1.0]],
    guaranteedHero: ['halls', 'bore_spiral'],
  },
  river_slalom: {
    signature: ['river_run', 'ford', 'geysers', 'sand', 'slot'],
    favored: ['logs', 'rhythm', 'camp', 'split', 'vert_bowl', 'side_chasm'],
    openers: ['river_run', 'ford', 'sand', 'geysers', 'rhythm'],
    finales: [['megadrop', 1.5], ['bowl', 1.6], ['river_run', 1.4], ['vert_bowl', 1.3]],
    guaranteedHero: ['river_run', 'ford'],
  },
  cataclysm: {
    signature: ['death_loop', 'side_chasm', 'corkscrew', 'quarry', 'washout'],
    favored: ['split', 'wallride', 'over_under', 'boulders', 'trestle', 'step_up', 'halls'],
    openers: ['quarry', 'side_chasm', 'classic', 'over_under', 'step_up'],
    finales: [['death_loop', 2.2], ['megadrop', 2.2], ['corkscrew', 1.5], ['halls', 1.1]],
    guaranteedHero: ['death_loop', 'side_chasm'],
  },
};

/** Fallback openers when no archetype is provided. */
const OPENERS: readonly SectionType[] = ['classic', 'ledges', 'rhythm', 'ford', 'camp', 'sand', 'geysers', 'quarry'];

/** Runs at least this long (m) get a second big moment. */
const TWO_MOMENTS_FROM = 2700;

const FINALES: readonly [SectionType, number][] = [
  ['megadrop', 2],
  ['death_loop', 1.3],
  ['bowl', 1],
  ['vert_bowl', 1],
  ['halls', 0.9],
  ['wallride', 0.7],
];

const SPECS: Record<SectionType, SectionSpec> = {
  ...SECTION_SPECS,
  rockslide: MOMENT_STAGE,
  flood: MOMENT_STAGE,
  storm: MOMENT_STAGE,
  chase: MOMENT_STAGE,
};

const SECTION_GAP: readonly [number, number] = [16, 28];
/** Keep clear of the start camp, the finish camp, and every bridge & the fork between them. */
const START_CLEAR = 92;
const FINISH_CLEAR = 135;

function freeSpans({ totalLength, bridges, forkZone, forkZones, hasFork = true }: RunLayoutInput): [number, number][] {
  const blocked: [number, number][] = [
    ...bridges
      .filter((br) => br.branch === 'main')
      .map((br): [number, number] => [br.sStart - 32, br.sEnd + 30]),
  ];
  const activeForks = forkZones ?? (hasFork ? [forkZone] : []);
  for (const fz of activeForks) {
    blocked.push([fz.sWidenStart - 14, fz.sSplitDecision + 26]);
    if (fz.kind === 'tunnel_shortcut' || fz.kind === 'double_cross') {
      // Keep the merge portal / return-bridge landing apron clear on the main wall
      blocked.push([fz.sMergeEnd - 30, fz.sMergeEnd + 16]);
    }
  }
  blocked.sort((a, b) => a[0] - b[0]);
  const spans: [number, number][] = [];
  let from = START_CLEAR;
  for (const [a, b] of blocked) {
    if (a > from) spans.push([from, a]);
    from = Math.max(from, b);
  }
  spans.push([from, totalLength - FINISH_CLEAR]);
  return spans;
}

export function planRun(input: RunLayoutInput): RunLayout {
  const b = new LayoutBuilder(input);
  const { rng, archetype, climbs, modifier = 'none' } = input;
  const types = Object.keys(SECTION_SPECS) as SectionType[];
  const taste = { ...BIOME_TASTE[input.theme.biomeId] };
  if (input.biomeBends) for (const t of types) taste[t] = (taste[t] ?? 1) ** 2;
  const profile = archetype ? ARCHETYPE_PROFILES[archetype] : null;

  // Curated seed spotlight deck: heavily favors this seed's archetype signature & supporting sections
  // while sharply suppressing off-theme sections so every seed has a distinct personality instead of a uniform soup!
  const spotlightSet = new Set<SectionType>();
  if (profile) {
    for (const t of profile.signature) spotlightSet.add(t);
    for (const t of profile.favored) spotlightSet.add(t);
    // Add 2–3 random wildcard sections unique to this seed so even two seeds of the same archetype diverge
    const outside = types.filter((t) => !spotlightSet.has(t) && SPECS[t].weight > 0);
    for (let w = 0; w < 3 && outside.length > 0; w++) {
      const idx = rng.int(0, outside.length - 1);
      spotlightSet.add(outside.splice(idx, 1)[0]);
    }
  }

  const appetite = new Map<SectionType, number>();
  for (const t of types) {
    let w = SPECS[t].weight * (taste[t] ?? 1);
    if (profile) {
      if (profile.signature.includes(t)) w *= 3.8;
      else if (profile.favored.includes(t)) w *= 1.85;
      else if (spotlightSet.has(t)) w *= 1.05;
      else w *= 0.16;
    }
    // Climb runs favor vertical launches, step-ups, loops, bores & boosts rather than pure downhill drop staircases
    if (climbs) {
      if (t === 'step_up') w *= 2.8;
      else if (t === 'death_loop' || t === 'corkscrew' || t === 'bore_spiral' || t === 'geysers' || t === 'over_under') w *= 1.45;
      else if (t === 'ledges') w *= 0.55;
    }
    // Seed modifier tilts the track texture further
    if (modifier === 'mega_air' && (SPECS[t].air || t === 'death_loop' || t === 'corkscrew' || t === 'side_chasm' || t === 'step_up')) {
      w *= 1.75;
    } else if (modifier === 'tight_gorge' && (t === 'narrows' || t === 'slot' || t === 'chute' || t === 'bore_spiral' || t === 'wallride')) {
      w *= 1.85;
    } else if (modifier === 'high_speed' && (t === 'rhythm' || t === 'death_loop' || t === 'over_under' || t === 'vert_bowl')) {
      w *= 1.65;
    }
    appetite.set(t, w);
  }

  let previous: SectionType | null = null;
  let groundSections = 0;

  const add = (type: SectionType, sStart: number, sEnd: number, finale: boolean) => {
    b.out.sections.push({ id: b.out.sections.length, type, name: SECTION_NAMES[type], sStart, sEnd, finale });
    SPECS[type].build(b, sStart, sEnd);
  };

  const spans = freeSpans(input);
  // 1. Act III Finale gets its place first (archetype-matched!)
  const last = spans[spans.length - 1];
  const finaleRoom = last[1] - last[0];
  const rawFinales = profile ? profile.finales : FINALES;
  const finales = rawFinales.filter(([t]) => SPECS[t].length[0] <= finaleRoom);
  let finalePick = rng.next() * finales.reduce((sum, [t, w]) => sum + w * (taste[t] ?? 1), 0);
  const finale = (finales.find(([t, w]) => (finalePick -= w * (taste[t] ?? 1)) <= 0) ?? finales[finales.length - 1])?.[0];
  const finaleLength = finale ? Math.min(finaleRoom, rng.range(...SPECS[finale].length)) : 0;
  const finaleStart = last[1] - finaleLength;
  if (finale) {
    // Built first so its cliff gets first call on the canyon's height
    add(finale, finaleStart, finaleStart + finaleLength, true);
    last[1] = finaleStart - SECTION_GAP[0];
    appetite.set(finale, (appetite.get(finale) ?? 0.2) * 0.25);
  }

  // 2. Guarantee this archetype's signature hero set-piece in Act II (e.g. Death Loop, Corkscrew, Chasm Cleave, Deep Halls, River Monoliths)
  if (profile && profile.guaranteedHero.length > 0) {
    const heroCandidates = profile.guaranteedHero.filter((t) => t !== finale);
    const heroType = rng.pick(heroCandidates.length > 0 ? heroCandidates : profile.guaranteedHero);
    const heroSpec = SPECS[heroType];
    const heroLen = rng.range(heroSpec.length[0], heroSpec.length[1]);
    // Prefer a mid-run span (25%..78% of totalLength) roomy enough for the hero set-piece
    const midTarget = input.totalLength * 0.48;
    const viableSpans = spans
      .filter(([from, to]) => to - from >= heroSpec.length[0])
      .sort((a, c) => Math.abs((a[0] + a[1]) * 0.5 - midTarget) - Math.abs((c[0] + c[1]) * 0.5 - midTarget));
    const chosenSpan = viableSpans[0];
    if (chosenSpan) {
      const spanLen = chosenSpan[1] - chosenSpan[0];
      const clampedLen = Math.min(spanLen, heroLen);
      const maxStart = chosenSpan[1] - clampedLen;
      const sStart = chosenSpan[0] + (maxStart > chosenSpan[0] ? rng.range(0, maxStart - chosenSpan[0]) : 0);
      add(heroType, sStart, sStart + clampedLen, false);
      appetite.set(heroType, (appetite.get(heroType) ?? 0.3) * 0.35);
      const splitSpans: [number, number][] = [];
      if (sStart - SECTION_GAP[0] - chosenSpan[0] >= 95) splitSpans.push([chosenSpan[0], sStart - SECTION_GAP[0]]);
      if (chosenSpan[1] - (sStart + clampedLen + SECTION_GAP[0]) >= 95) {
        splitSpans.push([sStart + clampedLen + SECTION_GAP[0], chosenSpan[1]]);
      }
      spans.splice(spans.indexOf(chosenSpan), 1, ...splitSpans);
    }
  }

  // 3. Big moments on the roomiest stretches still free (Cataclysm always gets 2 moments on medium+ runs!)
  const odds = momentOdds(input);
  const momentTargetCount =
    archetype === 'cataclysm' || input.totalLength >= TWO_MOMENTS_FROM ? 2 : 1;
  for (let i = 0; i < momentTargetCount; i++) {
    let pick = rng.next() * odds.reduce((sum, [, w]) => sum + w, 0);
    const chosen = odds.find(([, w]) => w > 0 && (pick -= w) <= 0);
    if (!chosen) break;
    chosen[1] = 0;
    if (chosen[0] === 'collapse') {
      const ropes = input.bridges.filter((br) => br.branch === 'main' && br.style === 'rope_suspension');
      if (ropes.length > 0) b.out.collapsingBridge = rng.pick(ropes);
      continue;
    }
    const length = rng.range(...MOMENT_STAGE.length);
    // Not right out of the gate, and not on any parallel main wall bypassed by an alt Y-fork
    const activeForks = input.forkZones ?? (input.hasFork === false ? [] : [input.forkZone]);
    const momentSpans =
      activeForks.length === 0
        ? spans
        : spans.filter(([from, to]) =>
            activeForks.every((fz) => to <= fz.sSplitDecision - 25 || from >= fz.sMergeEnd + 25)
          );
    const candidateSpans = momentSpans.length > 0 ? momentSpans : spans;
    const room = ([from, to]: [number, number]) => to - Math.max(from, START_CLEAR + 170);
    const span = [...candidateSpans].sort((x, y) => room(y) - room(x))[0];
    if (!span || room(span) < length) continue;
    const earliest = Math.max(span[0], START_CLEAR + 170);
    const sStart = rng.range(earliest, span[1] - length);
    add(chosen[0], sStart, sStart + length, false);
    spans.splice(spans.indexOf(span), 1, [span[0], sStart - SECTION_GAP[0]], [sStart + length + SECTION_GAP[0], span[1]]);
  }

  // 4. Fill remaining spans using the curated spotlight deck (Act I starts with an archetype opener!)
  const openerPool = profile ? profile.openers : OPENERS;
  for (const [from, to] of spans) {
    let s = from;
    while (to - s >= 95) {
      const room = to - s;
      const pool: readonly SectionType[] = previous ? types : openerPool;
      const fits = pool.filter((t) => t !== previous && SPECS[t].length[0] <= room && (appetite.get(t) ?? 0) > 0);
      const jumps = fits.filter((t) => SPECS[t].air);
      const options = groundSections >= 2 && jumps.length > 0 ? jumps : fits;
      if (options.length === 0) break;
      let pick = rng.next() * options.reduce((sum, t) => sum + (appetite.get(t) ?? 0), 0);
      const type = options.find((t) => (pick -= appetite.get(t) ?? 0) <= 0) ?? options[options.length - 1];
      const spec = SPECS[type];
      const length = Math.min(room, rng.range(spec.length[0], spec.length[1]));
      const sEnd = s + length;
      add(type, s, sEnd, false);
      // Signature sections decay less aggressively (0.48 vs 0.28) so the archetype stays unmistakable across acts
      const decay = profile?.signature.includes(type) ? 0.48 : 0.28;
      appetite.set(type, (appetite.get(type) ?? 0.1) * decay);
      previous = type;
      groundSections = spec.air ? 0 : groundSections + 1;
      s = sEnd + rng.range(SECTION_GAP[0], SECTION_GAP[1]);
    }
  }
  b.out.sections.sort((x, y) => x.sStart - y.sStart).forEach((sec, i) => (sec.id = i));
  return b.out;
}
