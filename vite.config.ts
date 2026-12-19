import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

const PUBLIC_DIR = 'public';
const SW_TEMPLATE = 'pwa/sw.js';

function listFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? listFiles(path) : [path];
  });
}

/**
 * Writes dist/sw.js from pwa/sw.js, filling in the list of files this build ships so the service worker
 * can store them for offline play. The version is a hash of those files' names and of the unhashed public
 * files' contents, so any change to what is shipped gives the next visit a fresh cache.
 */
function serviceWorker(): Plugin {
  return {
    name: 'canyonride-service-worker',
    apply: 'build',
    // After Vite's own plugins, which add the stylesheet and worker scripts to the bundle
    enforce: 'post',
    generateBundle(_options, bundle) {
      const built = Object.keys(bundle).filter((name) => !name.endsWith('.map') && name !== 'index.html');
      const publicFiles = listFiles(PUBLIC_DIR).map((path) => relative(PUBLIC_DIR, path).split('\\').join('/'));
      const isTexture = (name: string) => name.startsWith('textures/');

      const shell = ['./', './index.html', ...[...built, ...publicFiles.filter((f) => !isTexture(f))].map((f) => `./${f}`)];
      const extras = publicFiles.filter(isTexture).map((f) => `./${f}`);

      const hash = createHash('sha256');
      hash.update(readFileSync(SW_TEMPLATE));
      for (const name of [...built].sort()) hash.update(name);
      for (const name of [...publicFiles].sort()) {
        hash.update(name);
        hash.update(readFileSync(join(PUBLIC_DIR, name)));
      }
      // index.html is written after this hook and carries no hash in its name: its inputs stand in for it
      hash.update(readFileSync('index.html'));

      const source = readFileSync(SW_TEMPLATE, 'utf8')
        .replace("'__SW_VERSION__'", JSON.stringify(hash.digest('hex').slice(0, 12)))
        .replace('__SW_SHELL__', JSON.stringify(shell))
        .replace('__SW_EXTRAS__', JSON.stringify(extras));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [serviceWorker()],
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    sourcemap: false,
    target: 'es2022',
    rollupOptions: {
      output: {
        manualChunks: {
          three: ['three'],
        },
      },
    },
  },
});
