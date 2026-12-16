import * as THREE from 'three';

export interface SkyEnvironmentRig {
  skyMesh: THREE.Mesh;
  sunLight: THREE.DirectionalLight;
  hemiLight: THREE.HemisphereLight;
  sunDirection: THREE.Vector3;
  update: (playerPos: THREE.Vector3, forwardDir: THREE.Vector3, time: number) => void;
  dispose: () => void;
}

const SKY_VERT = /* glsl */ `
varying vec3 vWorldDir;
void main() {
  vWorldDir = position;
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPosition;
}
`;

// Crisp clear desert daylight sky matching both reference photos:
// deep azure zenith -> cerulean mid-sky -> dusty pale blue-cream desert horizon,
// plus warm ochre ground bounce below horizon for realistic PMREM IBL reflections.
const SKY_FRAG = /* glsl */ `
uniform vec3 uSunDir;
uniform float uTime;
varying vec3 vWorldDir;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbmCirrus(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * noise2(p);
    p = p * 2.1 + vec2(9.2, 5.4);
    a *= 0.5;
  }
  return v;
}

void main() {
  vec3 dir = normalize(vWorldDir);
  vec3 sunDir = normalize(uSunDir);

  float elev = clamp(dir.y, -0.35, 1.0);
  float sunDot = max(dot(dir, sunDir), 0.0);

  // Clear desert sky gradient
  vec3 zenithCol = vec3(0.18, 0.38, 0.64);
  vec3 midSkyCol = vec3(0.43, 0.63, 0.83);
  vec3 horizonPale = vec3(0.82, 0.87, 0.89);

  vec3 skyCol = mix(midSkyCol, zenithCol, smoothstep(0.06, 0.62, elev));
  float horizonBand = exp(-max(elev, 0.0) * 5.2);
  skyCol = mix(skyCol, horizonPale, horizonBand * 0.90);

  // Subtle wispy high-altitude desert cirrus streaks
  if (dir.y > 0.04) {
    vec2 uv = dir.xz / (dir.y + 0.22);
    uv += vec2(uTime * 0.0015, uTime * 0.0008);
    float cirrus = fbmCirrus(uv * vec2(0.65, 1.8));
    float wisp = smoothstep(0.60, 0.84, cirrus) * smoothstep(0.04, 0.22, dir.y);
    skyCol = mix(skyCol, vec3(0.95, 0.96, 0.98), wisp * 0.28);

    // Scattered fair-weather cumulus (the source of the drifting cloud shadows on the canyon walls)
    vec2 cuv = dir.xz / (dir.y + 0.10) * 1.6 + vec2(uTime * 0.0040, uTime * 0.0018);
    float cum = fbmCirrus(cuv + vec2(3.7, 1.3));
    float cumMask = smoothstep(0.56, 0.72, cum) * smoothstep(0.03, 0.16, dir.y);
    float cumTop = fbmCirrus(cuv * 1.8 + vec2(0.9, 4.2));
    float sunSide = 0.5 + 0.5 * dot(normalize(vec3(dir.x, 0.0, dir.z) + 1e-4), normalize(vec3(sunDir.x, 0.0, sunDir.z)));
    vec3 cumCol = mix(vec3(0.66, 0.70, 0.78), vec3(1.0, 0.98, 0.95), clamp(cumTop * 0.9 + sunSide * 0.35, 0.0, 1.0));
    skyCol = mix(skyCol, cumCol, cumMask * 0.92);
  }

  // Natural bright desert sun disc + soft Mie atmospheric glare
  float mieGlow = pow(sunDot, 10.0) * 0.32 + pow(sunDot, 80.0) * 0.95;
  float sunDisc = smoothstep(0.9982, 0.9994, sunDot) * 4.5;
  skyCol += vec3(1.0, 0.95, 0.84) * (mieGlow + sunDisc);

  // Warm canyon sandstone ground bounce below horizon (used by PMREM environment map)
  if (dir.y < 0.0) {
    skyCol = mix(horizonPale * 0.82, vec3(0.55, 0.35, 0.21), smoothstep(0.0, -0.28, dir.y));
  }

  gl_FragColor = vec4(skyCol, 1.0);
}
`;

export function createSkyEnvironment(
  scene: THREE.Scene,
  renderer: THREE.WebGLRenderer,
  sunDirection: THREE.Vector3,
  isSoftwareRenderer: boolean
): SkyEnvironmentRig {
  const skyUniforms = {
    uSunDir: { value: sunDirection.clone().normalize() },
    uTime: { value: 0 },
  };

  const skyGeo = new THREE.SphereGeometry(9500, 48, 32);
  const skyMat = new THREE.ShaderMaterial({
    vertexShader: SKY_VERT,
    fragmentShader: SKY_FRAG,
    uniforms: skyUniforms,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });

  const skyMesh = new THREE.Mesh(skyGeo, skyMat);
  skyMesh.frustumCulled = false;
  skyMesh.renderOrder = -10;
  scene.add(skyMesh);

  // Bake desert sky + warm lower sandstone bounce into PMREM IBL
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const skyBakeScene = new THREE.Scene();
  const bakeSky = new THREE.Mesh(new THREE.SphereGeometry(100, 32, 20), skyMat);
  skyBakeScene.add(bakeSky);
  const envRT = pmrem.fromScene(skyBakeScene, 0.025);
  scene.environment = envRT.texture;
  bakeSky.geometry.dispose();
  pmrem.dispose();

  // Crisp raking desert sunlight + clear blue sky / warm sandstone hemisphere bounce
  const sunLight = new THREE.DirectionalLight(0xfff2de, 3.75);
  sunLight.castShadow = true;
  const shadowSize = isSoftwareRenderer ? 512 : 2048;
  sunLight.shadow.mapSize.set(shadowSize, shadowSize);
  sunLight.shadow.camera.near = 30;
  sunLight.shadow.camera.far = 290;
  const sCam = 44;
  sunLight.shadow.camera.left = -sCam;
  sunLight.shadow.camera.right = sCam;
  sunLight.shadow.camera.top = sCam;
  sunLight.shadow.camera.bottom = -sCam;
  sunLight.shadow.bias = isSoftwareRenderer ? -0.0024 : -0.0012;
  sunLight.shadow.normalBias = isSoftwareRenderer ? 0.24 : 0.08;
  scene.add(sunLight);
  scene.add(sunLight.target);

  // Sky IBL (scene.environment) already supplies the sky/ground ambient; keep the hemisphere light as a
  // small fill only, so shadowed rock retains form instead of being flattened by double-counted ambient.
  const hemiLight = new THREE.HemisphereLight(0x82aee0, 0xb86e3e, 0.32);
  scene.add(hemiLight);

  const sunOffset = sunDirection.clone().normalize().multiplyScalar(175);
  const shadowFocus = new THREE.Vector3();

  // Light-space basis for snapping the shadow frustum to whole shadow-map texels (stops shadow edge crawl)
  const lightZ = sunDirection.clone().normalize();
  const lightX = new THREE.Vector3(0, 1, 0).cross(lightZ).normalize();
  const lightY = lightZ.clone().cross(lightX).normalize();

  return {
    skyMesh,
    sunLight,
    hemiLight,
    sunDirection,
    update(playerPos: THREE.Vector3, forwardDir: THREE.Vector3, time: number) {
      skyUniforms.uTime.value = time;
      skyMesh.position.copy(playerPos);

      // Focus shadow map 14m ahead of rider so cliff overhangs, outcrops & grass cast crisp trail shadows
      shadowFocus.copy(playerPos).addScaledVector(forwardDir, 14);
      const texel = (2 * sCam) / Math.max(1, sunLight.shadow.mapSize.x);
      const fx = shadowFocus.dot(lightX);
      const fy = shadowFocus.dot(lightY);
      shadowFocus
        .addScaledVector(lightX, Math.round(fx / texel) * texel - fx)
        .addScaledVector(lightY, Math.round(fy / texel) * texel - fy);
      sunLight.position.copy(shadowFocus).add(sunOffset);
      sunLight.target.position.copy(shadowFocus);
      sunLight.target.updateMatrixWorld();
    },
    dispose() {
      skyGeo.dispose();
      skyMat.dispose();
      envRT.dispose();
    },
  };
}
