import * as THREE from 'three';

/**
 * Large slow-moving cumulus cloud shadows drifting across the canyon.
 *
 * The cloud field is an analytic sum of warped sines so it can be evaluated identically on the
 * GPU (per fragment, for terrain/props) and on the CPU (at the rider, to dim the real sun light so
 * the bike/rider fall into the same shadow as the ground beneath them).
 */

export const CLOUD_LAYER_HEIGHT = 1500.0;
export const CLOUD_SCALE = 1.0 / 260.0;
export const CLOUD_WIND = new THREE.Vector2(7.0, 3.2); // metres / second
export const CLOUD_SHADOW_STRENGTH = 0.62;

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

function cloudFieldRaw(px: number, py: number): number {
  return (
    Math.sin(px * 1.0 + 1.3 * Math.sin(py * 0.71 + 0.4)) +
    Math.sin(py * 1.13 + 1.1 * Math.sin(px * 0.83 + 2.1)) +
    0.6 * Math.sin((px + py) * 1.91 + 0.9 * Math.sin(px * 1.37 - 0.8)) +
    0.4 * Math.sin((px - py) * 2.73 + 3.0)
  );
}

/** Cloud coverage (0..1) whose shadow lands on world position `pos` at time `time`. */
export function cloudCoverageAt(pos: THREE.Vector3, sunDir: THREE.Vector3, time: number): number {
  const k = (CLOUD_LAYER_HEIGHT - pos.y) / Math.max(0.05, sunDir.y);
  const px = (pos.x + sunDir.x * k + CLOUD_WIND.x * time) * CLOUD_SCALE;
  const py = (pos.z + sunDir.z * k + CLOUD_WIND.y * time) * CLOUD_SCALE;
  return smoothstep(0.75, 2.05, cloudFieldRaw(px, py));
}

/** Multiplier applied to the real sun light intensity at the rider position. */
export function sunScaleAt(
  pos: THREE.Vector3,
  sunDir: THREE.Vector3,
  time: number,
  shadowStrength = CLOUD_SHADOW_STRENGTH
): number {
  return 1.0 - cloudCoverageAt(pos, sunDir, time) * shadowStrength;
}

/**
 * GLSL: requires uniforms `uSunDir`, `uTime`, `uCloudSunScale`, `uCloudShadowStrength` and a world position.
 * `canyonCloudSunFactor(wp)` returns the factor to multiply direct light with, already
 * compensated for the CPU-side sun intensity scaling.
 */
export const CLOUD_SHADOW_GLSL = /* glsl */ `
uniform float uCloudSunScale;
uniform float uCloudShadowStrength;
float canyonCloudFieldRaw(vec2 p) {
  return sin(p.x * 1.0 + 1.3 * sin(p.y * 0.71 + 0.4))
       + sin(p.y * 1.13 + 1.1 * sin(p.x * 0.83 + 2.1))
       + 0.6 * sin((p.x + p.y) * 1.91 + 0.9 * sin(p.x * 1.37 - 0.8))
       + 0.4 * sin((p.x - p.y) * 2.73 + 3.0);
}
float canyonCloudSunRaw(vec3 wp) {
  vec3 sd = normalize(uSunDir);
  float k = (${CLOUD_LAYER_HEIGHT.toFixed(1)} - wp.y) / max(0.05, sd.y);
  vec2 p = (wp.xz + sd.xz * k + vec2(${CLOUD_WIND.x.toFixed(3)}, ${CLOUD_WIND.y.toFixed(3)}) * uTime) * ${CLOUD_SCALE.toFixed(8)};
  float cover = smoothstep(0.75, 2.05, canyonCloudFieldRaw(p));
  return 1.0 - cover * uCloudShadowStrength;
}
float canyonCloudSunFactor(vec3 wp) {
  return canyonCloudSunRaw(wp) / max(uCloudSunScale, 0.05);
}
`;
