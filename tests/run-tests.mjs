import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Every tests/*.test.ts is bundled on its own and handed to `node --test`.
const testFiles = readdirSync('tests')
  .filter((name) => name.endsWith('.test.ts'))
  .sort();

const outDir = mkdtempSync(join(tmpdir(), 'canyonride-tests-'));

try {
  await build({
    entryPoints: testFiles.map((name) => join('tests', name)),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'es2022',
    outdir: outDir,
    outExtension: { '.js': '.mjs' },
    external: ['node:test', 'node:assert/strict'],
    // Vite's flag, absent under plain esbuild: tests see the production shaders
    define: { 'import.meta.env.DEV': 'false' },
  });
  const outfiles = testFiles.map((name) => join(outDir, name.replace(/\.ts$/, '.mjs')));
  const res = spawnSync(process.execPath, ['--test', ...outfiles], { stdio: 'inherit' });
  process.exitCode = res.status ?? 1;
} finally {
  rmSync(outDir, { recursive: true, force: true });
}
