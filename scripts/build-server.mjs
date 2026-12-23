// Builds the Express server into a single self-contained ESM bundle
// (dist-server/server.mjs) using esbuild. The bundle externalizes nothing:
// `pg`'s optional native accelerator and `vite` (dev-only middleware) are
// stubbed, everything else is inlined. Private PDF files stay on disk under
// private/books/ and are streamed at runtime — they are NOT bundled.
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outfile = path.join(rootDir, 'dist-server', 'server.mjs');

const stubPlugin = {
  name: 'stub-dev-only-modules',
  setup(buildApi) {
    // server.ts imports vite only for the development middleware branch.
    buildApi.onResolve({ filter: /^vite$/ }, () => ({ path: 'vite-stub', namespace: 'stub' }));
    buildApi.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
      contents: 'export const createServer = () => { throw new Error("Vite is unavailable in the production server bundle."); };',
      loader: 'js',
    }));
    // pg tries to load an optional native build; force the pure-JS driver.
    buildApi.onResolve({ filter: /^pg-native$/ }, () => ({ path: 'pg-native-stub', namespace: 'stub' }));
    buildApi.onLoad({ filter: /pg-native-stub/, namespace: 'stub' }, () => ({
      contents: 'module.exports = {};',
      loader: 'js',
    }));
  },
};

await build({
  entryPoints: [path.join(rootDir, 'server.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outfile,
  plugins: [stubPlugin],
  // Several runtime deps (dotenv, pg, ...) are CommonJS and call require()
  // internally; esbuild emits a throwing shim unless createRequire is
  // provided. This banner makes those dynamic requires work in ESM output.
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
  logLevel: 'info',
});

console.log(`[build-server] OK -> ${path.relative(rootDir, outfile)}`);
