import * as THREE from 'three';

const MAX_PUFFS = 96;
const LIFETIME = 1.6;
const DRAG = 4.0;

const SMOKE_VERT = /* glsl */ `
uniform float uTime;
uniform float uPixelsPerUnit;
attribute vec4 aLaunch;   // xyz = drift velocity, w = birth time
attribute vec2 aPuff;     // x = darkness 0..1, y = seed
varying float vAlpha;
varying float vDark;

void main() {
  float age = uTime - aLaunch.w;
  float life = clamp(age / ${LIFETIME.toFixed(1)}, 0.0, 1.0);
  // Horizontal drift drags to a halt, so a puff shed at speed hangs in the air just behind the bike
  // instead of streaking out of view behind the camera
  vec3 p = position;
  p.xz += aLaunch.xz * (1.0 - exp(-${DRAG.toFixed(1)} * age)) / ${DRAG.toFixed(1)};
  p.y += aLaunch.y * age + 0.6 * age * age;
  float alive = step(0.0, age) * step(age, ${LIFETIME.toFixed(1)});
  vAlpha = alive * (1.0 - life) * smoothstep(0.0, 0.06, life) * 0.92;
  vDark = aPuff.x;
  vec4 mv = viewMatrix * vec4(p, 1.0);
  float size = (0.45 + 1.8 * life) * (0.8 + 0.4 * aPuff.y);
  gl_PointSize = alive * clamp(size * uPixelsPerUnit / max(0.3, -mv.z), 1.0, 90.0);
  gl_Position = alive > 0.5 ? projectionMatrix * mv : vec4(2.0, 2.0, 2.0, 1.0);
}
`;

const SMOKE_FRAG = /* glsl */ `
varying float vAlpha;
varying float vDark;
void main() {
  vec2 uv = gl_PointCoord * 2.0 - 1.0;
  float r = length(uv);
  if (r > 1.0) discard;
  float soft = 1.0 - r * r;
  vec3 col = mix(vec3(0.50, 0.49, 0.47), vec3(0.04, 0.04, 0.04), vDark);
  gl_FragColor = vec4(col, vAlpha * soft);
}
`;

/** Engine smoke from a damaged bike. GPU-animated pooled points in world space; spawning writes slots only. */
export class DamageSmokeFX {
  readonly points: THREE.Points;
  private readonly geo = new THREE.BufferGeometry();
  private readonly mat: THREE.ShaderMaterial;
  private readonly start: THREE.BufferAttribute;
  private readonly launch: THREE.BufferAttribute;
  private readonly puff: THREE.BufferAttribute;
  private cursor = 0;
  private owed = 0;
  private clock = 0;
  private lastSpawn = -Infinity;

  constructor() {
    const attribute = (size: number) =>
      new THREE.BufferAttribute(new Float32Array(MAX_PUFFS * size), size).setUsage(THREE.DynamicDrawUsage);
    this.start = attribute(3);
    this.launch = attribute(4);
    this.puff = attribute(2);
    (this.launch.array as Float32Array).fill(-1e6);
    this.geo.setAttribute('position', this.start);
    this.geo.setAttribute('aLaunch', this.launch);
    this.geo.setAttribute('aPuff', this.puff);
    this.mat = new THREE.ShaderMaterial({
      vertexShader: SMOKE_VERT,
      fragmentShader: SMOKE_FRAG,
      uniforms: { uTime: { value: 0 }, uPixelsPerUnit: { value: 800 } },
      transparent: true,
      depthWrite: false,
    });
    this.points = new THREE.Points(this.geo, this.mat);
    this.points.frustumCulled = false;
    this.points.visible = false;
    this.points.onBeforeRender = (renderer, _scene, camera) => {
      const height = renderer.getRenderTarget()?.height ?? renderer.domElement.height;
      this.mat.uniforms.uPixelsPerUnit.value = camera.projectionMatrix.elements[5] * height * 0.5;
    };
  }

  /** @param severity 0..1, 0 = no smoke; (x, y, z) = world-space exhaust outlet, (vx, vz) = the bike's horizontal velocity */
  update(dt: number, severity: number, x: number, y: number, z: number, vx = 0, vz = 0): void {
    this.clock += dt;
    this.mat.uniforms.uTime.value = this.clock;
    this.points.visible = this.clock - this.lastSpawn < LIFETIME;
    if (severity <= 0) return;
    this.owed += dt * (9 + 26 * severity);
    if (this.owed < 1) return;
    this.points.visible = true;
    this.lastSpawn = this.clock;
    const first = this.cursor;
    let count = 0;
    while (this.owed >= 1 && count < 6) {
      this.owed -= 1;
      count++;
      const i = this.cursor;
      this.cursor = (this.cursor + 1) % MAX_PUFFS;
      this.start.setXYZ(i, x + (Math.random() - 0.5) * 0.1, y, z + (Math.random() - 0.5) * 0.1);
      this.launch.setXYZW(
        i,
        vx * 0.85 + (Math.random() - 0.5) * 1.6,
        1.1 + Math.random() * 1.0,
        vz * 0.85 + (Math.random() - 0.5) * 1.6,
        this.clock
      );
      this.puff.setXY(i, Math.min(1, severity * (0.6 + Math.random() * 0.6)), Math.random());
    }
    this.owed = Math.min(this.owed, 2);
    for (const attr of [this.start, this.launch, this.puff]) {
      attr.clearUpdateRanges();
      if (first + count <= MAX_PUFFS) {
        attr.addUpdateRange(first * attr.itemSize, count * attr.itemSize);
      } else {
        const tail = MAX_PUFFS - first;
        attr.addUpdateRange(first * attr.itemSize, tail * attr.itemSize);
        attr.addUpdateRange(0, (count - tail) * attr.itemSize);
      }
      attr.needsUpdate = true;
    }
  }

  dispose(): void {
    this.points.removeFromParent();
    this.geo.dispose();
    this.mat.dispose();
  }
}
