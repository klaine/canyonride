import type { CanyonPath } from './CanyonPath';
import { WALL_RIDE_LENGTH } from './RunLayout';
import type { SectionType } from './RunLayout';

/** Something coming up that the rider should know about, like a rally co-driver would call it. */
export interface PaceNote {
  /** Shown from a couple of seconds before sStart until sEnd. */
  sStart: number;
  sEnd: number;
  text: string;
  /** Higher wins when multiple notes overlap in the lead window. */
  priority: number;
  /** Bend radius (m): the call turns into a warning when the bike is too fast for it. */
  turnRadius?: number;
}

const SECTION_CALLS: Partial<Record<SectionType, string>> = {
  narrows: 'NARROW LEDGE',
  boulders: 'FALLEN ROCK',
  logs: 'LOGS DOWN · STEER OR HOP',
  sand: 'DEEP SAND · STAY IN THE RUT',
  rhythm: 'RHYTHM LINE · KEEP YOUR SPEED',
  bowl: 'TRICK BOWL · DOUBLE POINTS',
  tunnel: 'TUNNEL AHEAD',
  cave: 'CAVE AHEAD · MIND THE ROCKS',
  gallery: 'CLIFF GALLERY · MIND THE OPEN EDGE',
  ford: 'WATERFALL · SLIPPERY',
  camp: 'BANDIT CAMP',
  halls: 'THE DEEP HALLS · MIND THE PILLARS',
  slot: 'SERPENT SLOT · RIDE THE WALLS',
  trestle: 'ORE TRESTLE · STAY ON THE RAILS',
  geysers: 'BOILING BASIN · TIME THE STEAM',
  quarry: 'POWDER QUARRY · SHOOT THE KEGS',
  death_loop: 'THE DEATH LOOP · PIN THE THROTTLE!',
  corkscrew: 'CANYON CORKSCREW · HOLD SPEED!',
  side_chasm: 'CHASM CLEAVE · FULL GAS!',
  step_up: 'SKY STEP-UP · HIT THE BOOST!',
  bore_spiral: 'CLIFF BORE SPIRAL · CARVE CLEAN',
  river_run: 'RIVER MONOLITHS · WEAVE THE SPIRES',
  vert_bowl: 'MEGA VERT BOWL · RIDE THE HIGH WALLS',
  over_under: 'SKY VIADUCT · RAIL BOOST AHEAD',
  rockslide: 'ROCKSLIDE AHEAD · PIN THE GAS!',
  flood: 'FLASH FLOOD · STAY HIGH & JUMP TORRENTS',
  storm: 'DUST WALL INCOMING · HOLD YOUR LINE',
  chase: 'OUTLAW RIDERS · DRAW YOUR IRON!',
};

/** Bends gentler than this aren't worth a call (m). */
const CALLED_RADIUS = 58;
const TIGHT_RADIUS = 38;
/** Drops taller than this get their own call (m). */
const BIG_DROP = 18;

export function buildPaceNotes(path: CanyonPath): PaceNote[] {
  const notes: PaceNote[] = [];
  for (const st of path.stunts) {
    const text =
      st.kind === 'death_loop'
        ? 'DEATH LOOP AHEAD · FULL GAS!'
        : 'CORKSCREW AHEAD · HOLD SPEED!';
    notes.push({
      sStart: Math.max(0, st.sStart - 22),
      sEnd: st.sStart + 6,
      text,
      priority: 6,
    });
  }
  for (const jc of path.jumpCrossings) {
    const suffix = path.forgivingGaps
      ? ' · BAILOUT AVAILABLE'
      : jc.kind === 'step_up'
        ? ' · CARRY SPEED!'
        : ' · FULL GAS!';
    notes.push({
      sStart: Math.max(0, jc.sTakeoff - 8),
      sEnd: jc.sTakeoff + 2,
      text: `${jc.label.toUpperCase()}${suffix}`,
      priority: 5,
    });
  }
  for (const rz of path.layout.tunnels) {
    if ((rz.branch ?? 'main') !== 'main') continue;
    if (rz.style === 'bore' || rz.style === 'bore_gallery') {
      const text = rz.style === 'bore_gallery' ? 'CLIFF GALLERY TUNNEL' : 'BORE TUNNEL AHEAD';
      notes.push({ sStart: Math.max(0, rz.sStart - 4), sEnd: rz.sStart + 6, text, priority: 2 });
    }
  }
  if (path.isCircuit && path.forkZones.length > 0) {
    const forkText =
      path.circuitArchetype === 'mesa_ring'
        ? '◀ MESA TUNNEL SHORTCUT · OUTER RIM ▶'
        : '◀ FAST GROOVE · SKY ARCH ▶';
    for (const fz of path.forkZones) {
      notes.push({
        sStart: Math.max(0, fz.sWidenStart - 10),
        sEnd: fz.sSplitDecision + 4,
        text: forkText,
        priority: 4,
      });
    }
  }
  if (!path.isCircuit) {
    for (const fz of path.forkZones) {
      const side = fz.forkSide ?? (fz.fromSide === -1 ? 1 : -1);
      const call = fz.kind === 'tunnel_shortcut' ? 'CLIFF TUNNEL SHORTCUT' : 'HIGH LINE · KICKERS & TARGETS';
      notes.push({
        sStart: Math.max(0, fz.sWidenStart - 10),
        sEnd: fz.sSplitDecision + 4,
        text: side > 0 ? `${call} ▶` : `◀ ${call}`,
        priority: 4,
      });
    }
  }
  for (const dr of path.drops) {
    const huge = dr.dropHeight > BIG_DROP;
    const text = huge ? 'HUGE DROP · HIT IT STRAIGHT' : 'LEDGE DROP AHEAD';
    notes.push({ sStart: dr.sLipStart, sEnd: dr.sLipStart + 1, text, priority: huge ? 5 : 4 });
  }
  const spines = path.layout.hazards.filter((h) => h.kind === 'spine');
  for (const h of spines) {
    const start = h.s - h.length / 2;
    // The spine sits a little toward the wall, so its own offset tells which side that is
    const text = h.d > 0 ? '◀ RISK  ·  SAFE ▶' : '◀ SAFE  ·  RISK ▶';
    notes.push({ sStart: start - 6, sEnd: start, text, priority: 3 });
  }
  for (const h of path.layout.hazards) {
    if (h.kind !== 'washout') continue;
    // Gaps beside a spine only concern riders who chose that side, and they can see them coming
    if (spines.some((sp) => Math.abs(sp.s - h.s) < sp.length / 2)) continue;
    // The gap is on the gorge side, and so is its ramp
    const jump = h.d > 0 ? 'TRAIL GONE · JUMP RIGHT OR EDGE LEFT' : 'TRAIL GONE · JUMP LEFT OR EDGE RIGHT';
    const ride = h.d > 0 ? 'WALL RIDE · STAY HIGH LEFT' : 'WALL RIDE · STAY HIGH RIGHT';
    const text = h.length > WALL_RIDE_LENGTH ? ride : jump;
    notes.push({ sStart: h.s - h.length / 2 - 8, sEnd: h.s - h.length / 2, text, priority: 3 });
  }
  for (const hall of path.layout.halls) {
    notes.push({
      sStart: Math.max(0, hall.chasmStart - 16),
      sEnd: hall.chasmStart + 4,
      text: 'CHASM BRIDGE · STAY ON THE STONE',
      priority: 4,
    });
  }
  for (const bar of path.layout.barricades) {
    const dir = bar.bypassSide > 0 ? 'BYPASS RIGHT ▶' : '◀ BYPASS LEFT';
    notes.push({
      sStart: Math.max(0, bar.s - 20),
      sEnd: bar.s - 2,
      text: `BARRICADE · SHOOT KEGS OR ${dir}`,
      priority: 3,
    });
  }
  for (const sec of path.layout.sections) {
    const text = SECTION_CALLS[sec.type];
    if (text) {
      const isMoment =
        sec.type === 'rockslide' || sec.type === 'flood' || sec.type === 'storm' || sec.type === 'chase';
      const prio = isMoment ? 4 : sec.type === 'ford' || sec.type === 'geysers' ? 3 : 1;
      notes.push({
        sStart: isMoment ? Math.max(0, sec.sStart - 16) : sec.sStart + 8,
        sEnd: isMoment ? sec.sStart + 8 : sec.sStart + 12,
        text,
        priority: prio,
      });
    }
  }
  if (path.isCircuit && path.lap2RockfallS !== null) {
    notes.push({
      sStart: Math.max(0, path.lap2RockfallS - 55),
      sEnd: path.lap2RockfallS + 10,
      text: 'ROCKFALL ZONE · WATCH LAP 2+',
      priority: 2,
    });
  }
  for (const turn of path.turns) {
    if (turn.radius > CALLED_RADIUS) continue;
    const side = turn.dir > 0 ? 'RIGHT' : 'LEFT';
    const tight = turn.radius < TIGHT_RADIUS;
    const call = tight ? `TIGHT ${side}` : side;
    notes.push({
      sStart: turn.sStart,
      sEnd: turn.sApex,
      text: turn.dir > 0 ? `${call} ▶` : `◀ ${call}`,
      priority: tight ? 4 : 2,
      turnRadius: turn.radius,
    });
  }
  return notes.sort((a, b) => a.sStart - b.sStart);
}

/** Calls for the high line of a linear run's forks: the bridge back across the gorge and the merge. */
export function buildAltPaceNotes(path: CanyonPath): PaceNote[] {
  const notes: PaceNote[] = [];
  if (path.isCircuit) return notes;
  // The high line's kickers are its reason to exist: call each one like a main-line bend
  for (const k of path.kickers) {
    if (k.branch !== 'alt') continue;
    notes.push({ sStart: Math.max(0, k.sStart - 26), sEnd: k.sStart + 2, text: 'KICKER · PIN IT FOR AIR', priority: 3 });
  }
  for (const fz of path.forkZones) {
    const br = fz.returnBridge;
    if (br) notes.push({ sStart: Math.max(0, br.sStart - 24), sEnd: br.sStart, text: 'BRIDGE · BACK ACROSS', priority: 4 });
    notes.push({
      sStart: Math.max(0, fz.sMergeEnd - 60),
      sEnd: fz.sMergeEnd - 10,
      text: 'REJOINING THE MAIN TRAIL',
      priority: 2,
    });
  }
  return notes.sort((a, b) => a.sStart - b.sStart);
}

/** The highest-priority call inside the lead window at s, or null when the trail ahead is clear. */
export function currentPaceNote(
  notes: readonly PaceNote[],
  s: number,
  speed: number,
  isOverspeedTurn?: (note: PaceNote) => boolean,
  path?: CanyonPath
): PaceNote | null {
  const lead = Math.max(24, Math.min(66, speed * 2));
  let best: PaceNote | null = null;
  let bestScore = -Infinity;

  // Dynamic Lap-3 warning when approaching a bridge collapsed on an earlier lap
  if (path && path.collapsedBridgeIds.size > 0) {
    for (const br of path.bridges) {
      if (!path.collapsedBridgeIds.has(br.id)) continue;
      const ds = path.wrapDelta(br.sStart, s);
      if (ds > -4 && ds <= lead + 22) {
        best = {
          sStart: br.sStart,
          sEnd: br.sEnd,
          text: path.forgivingGaps
            ? 'BRIDGE OUT · TAKE CENTER CATWALK!'
            : 'BRIDGE OUT · FULL GAS OVER THE GAP!',
          priority: 6,
        };
        bestScore = 6;
      }
    }
  }

  if (path?.isCircuit) {
    for (const note of notes) {
      const dEnd = path.wrapDelta(note.sEnd, s);
      if (dEnd < 0) continue;
      const dStart = path.wrapDelta(note.sStart, s);
      if (dStart > lead) continue;
      // Guard against notes nearly a full lap behind wrapping into positive dEnd
      if (dStart < -120 && dEnd > lead + 120) continue;
      const urgency = note.priority + (isOverspeedTurn && isOverspeedTurn(note) ? 4 : 0);
      if (urgency > bestScore) {
        bestScore = urgency;
        best = note;
      }
    }
    return best;
  }

  for (const note of notes) {
    if (note.sEnd < s) continue;
    if (note.sStart - lead > s) break;
    const urgency = note.priority + (isOverspeedTurn && isOverspeedTurn(note) ? 4 : 0);
    if (urgency > bestScore) {
      bestScore = urgency;
      best = note;
    }
  }
  return best;
}
