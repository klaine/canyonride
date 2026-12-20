/**
 * Where the glider HUD's next-ring arrow sits. Input is the ring's projected position (NDC x/y, and z > 1
 * when the ring is behind the camera); the result is an arrow clamped inside the screen with its heading.
 * DOM-free so it can be tested headless; `out` is reused, so nothing allocates per frame.
 */
export interface RingArrow {
  show: boolean;
  /** Screen position as a fraction of the viewport, 0..1 from the top-left. */
  fx: number;
  fy: number;
  /** Degrees clockwise from straight up. */
  angle: number;
  dist: number;
}

export const RING_ARROW_FAR = 260;
const EDGE_X = 0.86;
const EDGE_Y = 0.62;

export function ringArrow(ndcX: number, ndcY: number, ndcZ: number, dist: number, out: RingArrow): RingArrow {
  let x = ndcX;
  let y = ndcY;
  // A projected point behind the camera lands mirrored through the centre
  if (ndcZ > 1) {
    x = -x;
    y = -y;
  }
  const behind = ndcZ > 1;
  const onScreen = !behind && Math.abs(x) <= EDGE_X && Math.abs(y) <= EDGE_Y;
  out.dist = dist;
  out.show = !onScreen || dist >= RING_ARROW_FAR;
  if (!out.show) return out;
  if (Math.abs(x) < 0.02 && Math.abs(y) < 0.02 && behind) y = -1;
  out.angle = (Math.atan2(x, y) * 180) / Math.PI;
  const k = Math.max(Math.abs(x) / EDGE_X, Math.abs(y) / EDGE_Y, 1);
  out.fx = 0.5 + (x / k) * 0.5;
  out.fy = 0.5 - (y / k) * 0.5;
  return out;
}
