import type { SeededRandom } from '../core/SeededRandom';
import type { BridgeDef, DropDef, EncounterDef, ForkZoneDef, KickerDef } from './CanyonPath';
import type { CanyonTheme } from './CanyonTheme';

/**
 * Decides what a run is made of: a sequence of named trail sections, each asking something different of the
 * rider. Terrain, physics, props and HUD all read the features listed here, so a feature is placed exactly once.
 */

export type SurfaceId = 'dirt' | 'sand' | 'slickrock';

export type SectionType = 'classic' | 'ledges' | 'chute' | 'narrows' | 'boulders' | 'washout' | 'logs' | 'sand';

export interface TrailSection {
  id: number;
  type: SectionType;
  name: string;
  sStart: number;
  sEnd: number;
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
  kind: 'boulder' | 'log' | 'washout';
  s: number;
  d: number;
  /** Boulder radius, half the log's length, or half the washout's width across the trail (m). */
  halfSpan: number;
  /** Extent along the trail (m); only washouts use it beyond their thickness. */
  length: number;
  height: number;
}

export interface RunLayout {
  sections: TrailSection[];
  corners: CornerZone[];
  widths: WidthZone[];
  surfaces: SurfaceZone[];
  hazards: HazardDef[];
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
  /** Which side the cliff wall is on at s (the gorge is on the other). */
  wallSideAt: (s: number) => -1 | 1;
}

export const SECTION_NAMES: Record<SectionType, string> = {
  classic: 'KICKER COUNTRY',
  ledges: 'LEDGE STAIRCASE',
  chute: 'SWITCHBACK CHUTE',
  narrows: 'THE NARROWS',
  boulders: 'BOULDER FIELD',
  washout: 'WASHED-OUT TRAIL',
  logs: 'DEADFALL',
  sand: 'DEEP SAND',
};

/** The bike's closest approach to the cliff face (m); keep in step with BikePhysics' wall clamp. */
export const WALL_CLEARANCE = 1.05;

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
    kickers: [],
    drops: [],
    encounters: [],
  };
  readonly rng: SeededRandom;
  readonly theme: CanyonTheme;
  private readonly input: RunLayoutInput;
  private dropBudget = 165;

  constructor(input: RunLayoutInput) {
    this.input = input;
    this.rng = input.rng;
    this.theme = input.theme;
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
    const dropHeight = Math.max(6.5, Math.min(15.2, height));
    if (dropHeight > this.dropBudget) return false;
    this.dropBudget -= dropHeight;
    // Whole metres: the 1 m path samples then hold the exact upper elevation right at the lip
    const sLipStart = Math.round(s);
    this.out.drops.push({
      id: this.out.drops.length,
      branch: 'main',
      sLipStart,
      sLipEnd: sLipStart + 2.4,
      sSlopeEnd: sLipStart + 26,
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
  bends(sStart: number, sEnd: number, radius: number, period: number): void {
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

const SECTION_SPECS: Record<SectionType, SectionSpec> = {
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
    weight: 0.9,
    length: [110, 165],
    build(b, s0, s1) {
      b.surface(s0, s1, 'sand');
      b.encounter((s0 + s1) / 2, { targetCount: 1, barrelCount: 1, type: 'bandit_outpost', banditCount: b.rng.int(1, 2) });
    },
  },
};

const SECTION_GAP: readonly [number, number] = [16, 28];
/** Keep clear of the start camp, the finish camp, and every bridge & the fork between them. */
const START_CLEAR = 92;
const FINISH_CLEAR = 135;

function freeSpans({ totalLength, bridges, forkZone }: RunLayoutInput): [number, number][] {
  const blocked: [number, number][] = [
    ...bridges
      .filter((br) => br.branch === 'main')
      .map((br): [number, number] => [br.sStart - 32, br.sEnd + 30]),
    [forkZone.sWidenStart - 14, forkZone.sSplitDecision + 26],
  ];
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
  const { rng } = input;
  const types = Object.keys(SECTION_SPECS) as SectionType[];
  // Each use makes a type much less likely, so a run works through the deck instead of repeating itself
  const appetite = new Map(types.map((t) => [t, SECTION_SPECS[t].weight]));
  let previous: SectionType | null = null;
  let groundSections = 0;

  for (const [from, to] of freeSpans(input)) {
    let s = from;
    while (to - s >= 95) {
      const room = to - s;
      const fits = types.filter((t) => t !== previous && SECTION_SPECS[t].length[0] <= room);
      const jumps = fits.filter((t) => SECTION_SPECS[t].air);
      const options = groundSections >= 2 && jumps.length > 0 ? jumps : fits;
      if (options.length === 0) break;
      let pick = rng.next() * options.reduce((sum, t) => sum + appetite.get(t)!, 0);
      const type = options.find((t) => (pick -= appetite.get(t)!) <= 0) ?? options[options.length - 1];
      const spec = SECTION_SPECS[type];
      const length = Math.min(room, rng.range(spec.length[0], spec.length[1]));
      const sEnd = s + length;
      b.out.sections.push({ id: b.out.sections.length, type, name: SECTION_NAMES[type], sStart: s, sEnd });
      spec.build(b, s, sEnd);
      appetite.set(type, appetite.get(type)! * 0.3);
      previous = type;
      groundSections = spec.air ? 0 : groundSections + 1;
      s = sEnd + rng.range(SECTION_GAP[0], SECTION_GAP[1]);
    }
  }
  return b.out;
}
