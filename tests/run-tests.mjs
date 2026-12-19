import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const outDir = mkdtempSync(join(tmpdir(), 'canyonride-tests-'));
const outfile = join(outDir, 'invariants.test.mjs');

try {
  await build({
    entryPoints: ['tests/invariants.test.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'es2022',
    outfile,
    external: ['node:test', 'node:assert/strict'],
  });
  const res = spawnSync(process.execPath, ['--test', outfile], { stdio: 'inherit' });
  process.exitCode = res.status ?? 1;
} finally {
  rmSync(outDir, { recursive: true, force: true });
}
