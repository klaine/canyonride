/**
 * Eroded mountain relief (three.js- and DOM-free), shared by the terrain kernel's ranges and the horizon peaks.
 * `erode` cuts branching gullies and spurs into a slope: every octave runs its ribs down the slope left by the octaves
 * before it, so small gullies drain into big ones the way water would carve them.
 */

/** Ridge crest at a noise zero crossing, 0..1; `eps` rounds the crest. */
export function crest(v: number, eps: number): number {
  const top = Math.sqrt(1.0 + eps * eps);
  return Math.max(0, Math.min(1, (top - Math.sqrt(v * v + eps * eps)) / (top - eps)));
}

function cellHash(ix: number, iz: number, k: number): number {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iz, 668265263) ^ Math.imul(k, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1103515245);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * Metres to add to a slope at (x, z) whose uphill gradient is (gx, gz) in metres per metre. `wave` is the spacing of the
 * largest spurs; each octave halves it. Spurs are sharp-crested, gully floors rounded. Zero on flat ground.
 */
export function erode(x: number, z: number, gx: number, gz: number, wave: number, octaves: number, strength = 0.17): number {
  let out = 0;
  let w = wave;
  for (let o = 0; o < octaves; o++, w *= 0.5) {
    const slope = Math.hypot(gx, gz);
    if (slope < 1e-4) return out;
    // Across-slope direction: the ribs' phase advances along it
    const ax = -gz / slope;
    const az = gx / slope;
    const px = x / w;
    const pz = z / w;
    const ix = Math.floor(px);
    const iz = Math.floor(pz);
    let c = 0;
    let s = 0;
    let sum = 0;
    for (let i = -1; i <= 2; i++) {
      for (let j = -1; j <= 2; j++) {
        const dx = px - (ix + i + (cellHash(ix + i, iz + j, o * 2 + 1) - 0.5) * 0.8);
        const dz = pz - (iz + j + (cellHash(ix + i, iz + j, o * 2 + 2) - 0.5) * 0.8);
        const d2 = dx * dx + dz * dz;
        if (d2 > 2.2) continue;
        const wt = Math.exp(-d2 * 2.6) - 0.0033;
        const ph = (dx * ax + dz * az) * Math.PI * 2;
        c += Math.cos(ph) * wt;
        s += Math.sin(ph) * wt;
        sum += wt;
      }
    }
    const inv = 1 / Math.max(1e-4, sum);
    const val = Math.max(-1, Math.min(1, c * inv));
    const t = Math.max(0, Math.min(1, (slope - 0.08) / 0.5));
    const amp = strength * w * t * t * (3 - 2 * t);
    out += amp * (1.0 - 2.0 * Math.sqrt((1.0 - val) * 0.5 + 0.0025) + 0.25);
    // Slope of this octave's ribs, so the next octave branches off their flanks
    const steer = -s * inv * amp * ((Math.PI * 2) / w) * 0.9;
    gx += ax * steer;
    gz += az * steer;
  }
  return out;
}

/** Cliff bands and sloping ledges: `t` (0..1) held back over each band's cliff and released on its ledge. */
export function ledgeStair(t: number, bands: number, wander: number): number {
  const v = t * bands + wander;
  const k = Math.floor(v);
  const f = Math.max(0, Math.min(1, (v - k - 0.52) / 0.48));
  return (k + f * f * (3 - 2 * f) - wander) / bands;
}
