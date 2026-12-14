// Shared esbuild bundling for the Node apps (api, worker).
//
// Workspace packages (@xy/*) export TypeScript source, so they are bundled in. Every
// third-party package stays external and is resolved from the app's node_modules at
// runtime (native modules such as argon2 and Prisma's query compiler cannot be bundled),
// which is why each app lists the runtime deps of the workspace packages it bundles.
//
// @xy/* is resolved here rather than by esbuild's resolver, so the build is not affected
// by a stray Yarn Plug'n'Play manifest in a parent directory.
import { build } from 'esbuild';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const workspacePackages = {
  name: 'workspace-packages',
  setup(b) {
    b.onResolve({ filter: /^@xy\// }, (args) => {
      const [, name, ...rest] = args.path.split('/');
      const dir = join(repoRoot, 'packages', name);
      const manifest = join(dir, 'package.json');
      if (!existsSync(manifest)) return { errors: [{ text: `Unknown workspace package ${args.path}` }] };
      const exports = JSON.parse(readFileSync(manifest, 'utf8')).exports ?? {};
      const key = rest.length ? `./${rest.join('/')}` : '.';
      const target = typeof exports[key] === 'string' ? exports[key] : exports[key]?.import ?? exports[key]?.default;
      if (!target) return { errors: [{ text: `${args.path} is not exported by ${name}` }] };
      return { path: join(dir, target) };
    });
  },
};

/** @param {{ appDir: string, entryPoints: Record<string, string> }} opts */
export async function buildApp({ appDir, entryPoints }) {
  await build({
    absWorkingDir: appDir,
    entryPoints,
    outdir: 'dist',
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    sourcemap: true,
    packages: 'external',
    plugins: [workspacePackages],
    banner: {
      // Some CJS dependencies call require(); provide it in the ESM bundle.
      js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
    },
    logLevel: 'info',
  });
}
