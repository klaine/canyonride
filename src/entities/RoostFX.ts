import * as THREE from 'three';
import { CANYON_MACRO_PROBE_PARS, CanyonShaderUniforms } from '../shaders/CanyonRockMaterial';

const MAX_CLODS = 900;
const GRAVITY = 15;
/** Clods lie on the trail for a moment after landing, then vanish (s). */
const LIFETIME = 1.5;

const CLOD_VERT = /* glsl */ `
uniform float uTime;
uniform float uPixelsPerUnit;
attribute vec4 aLaunch;   // xyz = launch velocity, w = birth time
attribute vec3 aClod;     // x = diameter (m), y = seed, z = ground height
attribute vec2 aSlope;    // ground gradient (dY/dX, dY/dZ) at the tyre
varying float vSeed;
varying vec3 vWorldPos;
varying float vSpin;

void main() {
  float age = uTime - aLaunch.w;
  vec3 p = position + aLaunch.xyz * age;
  p.y -= 0.5 * ${GRAVITY.toFixed(1)} * age * age;
  float floorY = aClod.z + aClod.x * 0.3 + dot(aSlope, aLaunch.xz * age);
  float airborne = step(floorY, p.y);
  if (airborne < 0.5) {
    // Landed: solve for the touchdown time and stay where it came down
    // The floor is a plane tilted along the travel direction, so it rises or falls with the clod's own horizontal run
    float floor0 = aClod.z + aClod.x * 0.3;
    float rise = dot(aSlope, aLaunch.xz);
    float vy = aLaunch.y - rise;
    float land = (vy + sqrt(max(0.0, vy * vy + 2.0 * ${GRAVITY.toFixed(1)} * (position.y - floor0)))) / ${GRAVITY.toFixed(1)};
    p = vec3(position.x + aLaunch.x * land, floor0 + rise * land, position.z + aLaunch.z * land);
  }
  vSeed = aClod.y;
  vSpin = aClod.y * 6.28 + min(age, 0.8) * (aClod.y - 0.5) * 30.0;
  vWorldPos = p;
  vec4 mv = viewMatrix * vec4(p, 1.0);
  float alive = step(0.0, age) * step(age, ${LIFETIME.toFixed(1)});
  gl_PointSize = alive * clamp(aClod.x * uPixelsPerUnit / max(0.3, -mv.z), 1.0, 40.0);
  gl_Position = alive > 0.5 ? projectionMatrix * mv : vec4(2.0, 2.0, 2.0, 1.0);
}
`;

const CLOD_FRAG = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uDirt;
uniform mat4 uCameraWorld;
varying float vSeed;
varying vec3 vWorldPos;
varying float vSpin;
${CANYON_MACRO_PROBE_PARS}

void main() {
  vec2 uv = gl_PointCoord * 2.0 - 1.0;
  float a = atan(uv.y, uv.x) + vSpin;
  // Jagged outline: a few irregular corners, different for every clod
  float edge = 0.74 + 0.13 * sin(a * 3.0 + vSeed * 40.0) + 0.09 * sin(a * 5.0 - vSeed * 70.0);
  float r = length(uv);
  if (r > edge) discard;
  vec3 n = vec3(uv.x, -uv.y, sqrt(max(0.05, 1.0 - r * r)));
  n = normalize(mat3(uCameraWorld) * n);
  vec2 lit = sampleCanyonMacroLight(vWorldPos);
  float ndl = dot(n, normalize(uSunDir));
  float sun = max(0.0, ndl) * lit.x;
  float wrapSun = max(0.0, ndl * 0.5 + 0.5) * lit.x;
  vec3 col = uDirt * mix(0.62, 1.15, fract(vSeed * 13.7)) * (0.58 * lit.y + 0.42 * wrapSun + 1.45 * sun);
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/** Dirt clods & pebbles flung from the rear tyre. Fully GPU-animated: spawning writes one slot, nothing else. */
export class RoostFX {
  readonly points: THREE.Points;
  private readonly geo = new THREE.BufferGeometry();
  private readonly mat: THREE.ShaderMaterial;
  private readonly start: THREE.BufferAttribute;
  private readonly launch: THREE.BufferAttribute;
  private readonly clod: THREE.BufferAttribute;
  private readonly slope: THREE.BufferAttribute;
  private cursor = 0;
  private owed = 0;
  private lastSpawn = -Infinity;

  constructor(uniforms: CanyonShaderUniforms, dirt: THREE.Color) {
    const attribute = (size: number) =>
      new THREE.BufferAttribute(new Float32Array(MAX_CLODS * size), size).setUsage(THREE.DynamicDrawUsage);
    this.start = attribute(3);
    this.launch = attribute(4);
    this.clod = attribute(3);
    this.slope = attribute(2);
    (this.launch.array as Float32Array).fill(-1e6);
    this.geo.setAttribute('position', this.start);
    this.geo.setAttribute('aLaunch', this.launch);
    this.geo.setAttribute('aClod', this.clod);
    this.geo.setAttribute('aSlope', this.slope);
    this.mat = new THREE.ShaderMaterial({
      vertexShader: CLOD_VERT,
      fragmentShader: CLOD_FRAG,
      uniforms: {
        uTime: uniforms.uTime,
        uSunDir: uniforms.uSunDir,
        uMacroLightTex: uniforms.uMacroLightTex ?? { value: null },
        uMacroLightBounds: uniforms.uMacroLightBounds ?? { value: new THREE.Vector4(0, 0, 0.001, 0.001) },
        uDirt: { value: dirt },
        uPixelsPerUnit: { value: 800 },
        uCameraWorld: { value: new THREE.Matrix4() },
      },
    });
    this.points = new THREE.Points(this.geo, this.mat);
    this.points.frustumCulled = false;
    this.points.visible = false;
    this.points.onBeforeRender = (renderer, _scene, camera) => {
      const height = renderer.getRenderTarget()?.height ?? renderer.domElement.height;
      this.mat.uniforms.uPixelsPerUnit.value = camera.projectionMatrix.elements[5] * height * 0.5;
      this.mat.uniforms.uCameraWorld.value.copy(camera.matrixWorld);
    };
  }

  /**
   * @param power 0..1 how hard the rear tyre is digging in
   * @param tyre contact point of the rear tyre
   */
  update(dt: number, time: number, power: number, tyre: THREE.Vector3, velocity: THREE.Vector3): void {
    this.points.visible = time - this.lastSpawn < LIFETIME;
    if (power <= 0.02) return;
    const speed = Math.max(0.1, Math.hypot(velocity.x, velocity.z));
    const fx = velocity.x / speed;
    const fz = velocity.z / speed;
    // Grounded bikes ride the surface (vy = speed * slopeTan), so velocity gives the slope along the travel direction
    const slope = THREE.MathUtils.clamp(velocity.y / speed, -1.5, 1.5);
    this.owed += dt * 380 * power;
    if (this.owed < 1) return;
    this.points.visible = true;
    this.lastSpawn = time;
    const first = this.cursor;
    let count = 0;
    while (this.owed >= 1 && count < 24) {
      this.owed -= 1;
      count++;
      const i = this.cursor;
      this.cursor = (this.cursor + 1) % MAX_CLODS;
      // Tyre tread throws dirt back & up in a fan; it keeps a little of the bike's own speed
      const throwSpeed = (3 + Math.random() * 6.5) * (0.55 + 0.45 * power);
      const side = (Math.random() - 0.5) * 2.6;
      this.start.setXYZ(i, tyre.x + (Math.random() - 0.5) * 0.12, tyre.y + 0.05 + Math.random() * 0.1, tyre.z + (Math.random() - 0.5) * 0.12);
      this.launch.setXYZW(
        i,
        velocity.x * 0.22 - fx * throwSpeed - fz * side,
        1.6 + Math.random() * 5.4 * (0.5 + 0.5 * power),
        velocity.z * 0.22 - fz * throwSpeed + fx * side,
        time - Math.random() * dt
      );
      // Mostly crumbs, with the odd proper clod
      this.clod.setXYZ(i, 0.03 + Math.pow(Math.random(), 3) * 0.1, Math.random(), tyre.y);
      this.slope.setXY(i, slope * fx, slope * fz);
    }
    this.owed = Math.min(this.owed, 2);
    for (const attr of [this.start, this.launch, this.clod, this.slope]) {
      attr.clearUpdateRanges();
      if (first + count <= MAX_CLODS) {
        attr.addUpdateRange(first * attr.itemSize, count * attr.itemSize);
      } else {
        const tail = MAX_CLODS - first;
        attr.addUpdateRange(first * attr.itemSize, tail * attr.itemSize);
        attr.addUpdateRange(0, (count - tail) * attr.itemSize);
      }
      attr.needsUpdate = true;
    }
  }

  dispose(): void {
    this.geo.dispose();
    this.mat.dispose();
  }
}
