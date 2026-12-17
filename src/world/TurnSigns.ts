import * as THREE from 'three';
import type { CanyonPath } from './CanyonPath';

/** Radius (m) below which a bend gets chevron boards. */
const SIGNED_RADIUS = 58;
const BOARDS_PER_TURN = 3;

/** Black arrow on sun-faded yellow, pointing right; mirrored for left-handers. */
function createChevronTexture(dir: -1 | 1): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#d8a133';
  ctx.fillRect(0, 0, 128, 128);
  ctx.translate(64, 64);
  ctx.scale(dir, 1);
  ctx.strokeStyle = '#1d1812';
  ctx.lineWidth = 24;
  ctx.lineJoin = 'miter';
  for (const x of [-26, 14]) {
    ctx.beginPath();
    ctx.moveTo(x - 8, -44);
    ctx.lineTo(x + 22, 0);
    ctx.lineTo(x - 8, 44);
    ctx.stroke();
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  // Scuffs & grime
  for (let i = 0; i < 260; i++) {
    const a = Math.sin(i * 12.9898) * 43758.5453;
    const b = Math.sin(i * 78.233) * 24634.6345;
    const x = (a - Math.floor(a)) * 128;
    const y = (b - Math.floor(b)) * 128;
    ctx.fillStyle = i % 3 ? 'rgba(92,62,34,0.16)' : 'rgba(246,222,170,0.14)';
    ctx.fillRect(x, y, 2 + (i % 9), 1 + (i % 3));
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

const cachedWarningTextures = new Map<string, THREE.CanvasTexture>();

/** Weathered painted canyon trailhead warning board (e.g. "DROP", "BRIDGE") cached across seed reloads. */
export function createWarningBoardTexture(
  label: string,
  bgColor: string,
  accentColor = '#1e1610'
): THREE.CanvasTexture {
  const key = `${label}|${bgColor}|${accentColor}`;
  const existing = cachedWarningTextures.get(key);
  if (existing) return existing;

  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 172;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = bgColor;
  ctx.fillRect(0, 0, 256, 172);

  // Dark weathered border frame
  ctx.strokeStyle = accentColor;
  ctx.lineWidth = 10;
  ctx.strokeRect(10, 10, 236, 152);

  // Diagonal hazard stripes along top & bottom edge
  ctx.fillStyle = accentColor;
  for (let x = -20; x < 280; x += 28) {
    ctx.beginPath();
    ctx.moveTo(x, 12);
    ctx.lineTo(x + 14, 12);
    ctx.lineTo(x + 4, 28);
    ctx.lineTo(x - 10, 28);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(x, 144);
    ctx.lineTo(x + 14, 144);
    ctx.lineTo(x + 4, 160);
    ctx.lineTo(x - 10, 160);
    ctx.closePath();
    ctx.fill();
  }

  ctx.fillStyle = accentColor;
  ctx.font = '900 58px Impact, "Arial Black", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, 128, 89);

  // Sun-fade scuffs & desert dust grain
  for (let i = 0; i < 320; i++) {
    const a = Math.sin(i * 12.9898 + label.length) * 43758.5453;
    const b = Math.sin(i * 78.233 + label.charCodeAt(0)) * 24634.6345;
    const x = (a - Math.floor(a)) * 256;
    const y = (b - Math.floor(b)) * 172;
    ctx.fillStyle = i % 3 ? 'rgba(72,48,26,0.16)' : 'rgba(250,226,178,0.16)';
    ctx.fillRect(x, y, 2 + (i % 10), 1 + (i % 3));
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.userData.sharedCached = true;
  cachedWarningTextures.set(key, texture);
  return texture;
}

/** A painted board with a word and an arrow pointing the way. */
export function createArrowBoardTexture(text: string, color: string, dir: -1 | 1): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 384;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 384, 128);
  ctx.fillStyle = '#efe3cc';
  ctx.font = '900 84px Impact, "Arial Black", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 192 - dir * 46, 68);
  const tip = 192 + dir * 168;
  ctx.beginPath();
  ctx.moveTo(tip, 64);
  ctx.lineTo(tip - dir * 62, 20);
  ctx.lineTo(tip - dir * 62, 108);
  ctx.fill();
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

export interface TurnSignRig {
  group: THREE.Group;
  dispose: () => void;
}

/** Chevron boards along the outside of every tight bend, facing the oncoming rider. */
export function buildTurnSigns(
  path: CanyonPath,
  postGeo: THREE.BufferGeometry,
  postMat: THREE.Material,
  haze: (material: THREE.MeshStandardMaterial, key: string) => void
): TurnSignRig {
  const group = new THREE.Group();
  const disposables: { dispose: () => void }[] = [];
  const posts: THREE.Matrix4[] = [];
  const boards: Record<-1 | 1, THREE.Matrix4[]> = { [-1]: [], [1]: [] };
  const up = new THREE.Vector3(0, 1, 0);
  const one = new THREE.Vector3(1, 1, 1);

  for (const turn of path.turns) {
    if (turn.radius > SIGNED_RADIUS) continue;
    const spacing = Math.max(5, (turn.sApex - turn.sStart + 8) / BOARDS_PER_TURN);
    for (let i = 0; i < BOARDS_PER_TURN; i++) {
      const s = turn.sStart + 4 + i * spacing;
      const ps = path.samplePath(s, 'main');
      const nearFeature =
        path.drops.some((dr) => s > dr.sLipStart - 4 && s < dr.sLipEnd + 8) ||
        path.kickers.some((k) => k.branch === 'main' && s > k.sStart - 2 && s < k.sEnd + 6) ||
        path.jumpCrossings.some((jc) => jc.branch === 'main' && s >= jc.sTakeoff - 4 && s <= jc.sLand + 6) ||
        path.layout.tunnels.some((t) => (t.branch ?? 'main') === 'main' && s > t.sStart - 4 && s < t.sEnd + 4) ||
        path.layout.trestles.some((tr) => s > tr.sStart - 4 && s < tr.sEnd + 4) ||
        path.layout.hazards.some((h) => h.kind === 'washout' && Math.abs(s - h.s) < h.length / 2 + 3);
      if (ps.onBridge || ps.wallSide === 0 || nearFeature) continue;
      const outside = -turn.dir;
      const atWall = ps.wallSide === outside;
      const d = outside * (ps.halfWidth + (atWall ? 0.96 : 0.1));
      const x = ps.trailPos.x + ps.right2D.x * d;
      const z = ps.trailPos.z + ps.right2D.z * d;
      // Turned toward where the rider is coming from
      const from = path.samplePath(s - 26, 'main').trailPos;
      const facing = new THREE.Quaternion().setFromAxisAngle(up, Math.atan2(from.x - x, from.z - z));
      const toward = new THREE.Vector3(0, 0, 0.09).applyQuaternion(facing);
      posts.push(new THREE.Matrix4().compose(new THREE.Vector3(x, ps.ledgeY + 0.35, z), facing, one));
      boards[turn.dir].push(
        new THREE.Matrix4().compose(new THREE.Vector3(x + toward.x, ps.ledgeY + 1.12, z + toward.z), facing, one)
      );
    }
  }

  const addInstances = (geo: THREE.BufferGeometry, mat: THREE.Material, matrices: THREE.Matrix4[]) => {
    if (matrices.length === 0) return;
    const mesh = new THREE.InstancedMesh(geo, mat, matrices.length);
    matrices.forEach((m, i) => mesh.setMatrixAt(i, m));
    mesh.computeBoundingSphere();
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    disposables.push(mesh);
  };

  const boardGeo = new THREE.BoxGeometry(0.78, 0.78, 0.05);
  disposables.push(boardGeo);
  addInstances(postGeo, postMat, posts);
  for (const dir of [-1, 1] as const) {
    if (boards[dir].length === 0) continue;
    const map = createChevronTexture(dir);
    const mat = new THREE.MeshStandardMaterial({ map, roughness: 0.78 });
    haze(mat, 'prop-chevron');
    disposables.push(map, mat);
    addInstances(boardGeo, mat, boards[dir]);
  }

  return {
    group,
    dispose: () => disposables.forEach((item) => item.dispose()),
  };
}
