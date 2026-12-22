import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  createCanyonRockMaterial,
  createDynamicRockMaterial,
  type CanyonRockMaterialOptions,
  type CanyonShaderUniforms,
} from '../src/shaders/CanyonRockMaterial';

// Apple GPUs and Direct3D 11 allow a fragment shader 16 textures, while desktop OpenGL often allows 32. One more
// than 16 fails to link there and the whole canyon is not drawn, with nothing wrong on the GPU that allows 32.
const MAX_FRAGMENT_SAMPLERS = 16;
// Textures three.js binds on top of the shader's own: scene.environment, the PBR LUT and the sun's shadow map
const THREE_SAMPLERS = ['envMap', 'dfgLUT', 'directionalShadowMap'];

/** Any uniform holder will do: only the GLSL that onBeforeCompile assembles is read. */
const uniforms = new Proxy({}, { get: () => ({ value: null }) }) as CanyonShaderUniforms;

function ownSamplers(mat: THREE.MeshStandardMaterial): string[] {
  const shader = {
    uniforms: {},
    vertexShader: THREE.ShaderLib.standard.vertexShader,
    fragmentShader: THREE.ShaderLib.standard.fragmentShader,
  };
  mat.onBeforeCompile(shader as never, null as never);
  const glsl = shader.fragmentShader.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  // Only the project's own `uName` textures: three's optional material maps sit behind #ifdefs these materials never set.
  // Declarations inside #ifdef CANYON_HAS_TRAIL only count when the variant defines it
  const hasTrail = /#define CANYON_HAS_TRAIL\b/.test(glsl);
  const names = new Set<string>();
  for (const m of glsl.matchAll(/uniform\s+(?:(?:low|medium|high)p\s+)?[iu]?sampler\w+\s+(u[A-Z]\w*)/g)) {
    if (!hasTrail && m[1].startsWith('uTrail')) continue;
    names.add(m[1]);
  }
  return [...names];
}

const VARIANTS: Record<string, CanyonRockMaterialOptions> = {
  trail: { hasTrailInfo: true },
  rock: { hasTrailInfo: false },
  'far mesa': { hasTrailInfo: false, isFarHorizon: true },
  'prop rock': { isPropRock: true },
  'fallen block': { isFallenBlock: true },
};

test('every canyon rock shader variant fits the 16 textures Apple and Direct3D 11 GPUs allow', () => {
  for (const [name, options] of Object.entries(VARIANTS)) {
    const own = ownSamplers(createCanyonRockMaterial(uniforms, options));
    assert.ok(own.includes('uStrataLUT') && own.includes('uFarShadowMap'), `${name}: sampler scan found only ${own}`);
    const total = own.length + THREE_SAMPLERS.length;
    assert.ok(
      total <= MAX_FRAGMENT_SAMPLERS,
      `${name}: ${total} samplers (${[...own, ...THREE_SAMPLERS].join(', ')}); pack two maps into one texture or array`
    );
  }
  const dyn = ownSamplers(createDynamicRockMaterial(uniforms));
  assert.ok(dyn.length > 0 && dyn.length + THREE_SAMPLERS.length <= MAX_FRAGMENT_SAMPLERS, `dynamic rock: ${dyn}`);
});
