#!/usr/bin/env node
/**
 * Builds the two SDKs and packs them as npm tarballs in dist/sdk, which the
 * API serves at /sdk/warrant-desk-client.tgz and /sdk/warrant-desk-server.tgz:
 *
 *   node scripts/pack-sdks.mjs
 *
 * Inside the repository, packages use each other's sources. Outside it, the
 * client package carries Warrant Desk's own libraries and circuits bundled
 * in, and depends only on the proving backend and the Stellar SDK.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'dist', 'sdk');
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: 'inherit' });
const json = (p) => JSON.parse(readFileSync(p, 'utf8'));

const sdkDeps = json(join(root, 'packages/sdk/package.json')).dependencies;
const clientDeps = json(join(root, 'packages/client/package.json')).dependencies;

const packages = [
  {
    dir: 'packages/client',
    file: 'warrant-desk-client.tgz',
    build: [['pnpm', ['exec', 'vite', 'build']], ['pnpm', ['exec', 'tsc', '-p', 'tsconfig.build.json']]],
    dependencies: {
      '@aztec/bb.js': clientDeps['@aztec/bb.js'],
      '@noir-lang/noir_js': clientDeps['@noir-lang/noir_js'],
      '@stellar/stellar-sdk': clientDeps['@stellar/stellar-sdk'],
      '@stellar/stellar-base': sdkDeps['@stellar/stellar-base'],
    },
  },
  {
    dir: 'packages/server',
    file: 'warrant-desk-server.tgz',
    build: [['pnpm', ['exec', 'tsc', '-p', 'tsconfig.build.json']]],
    dependencies: {},
  },
];

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

for (const p of packages) {
  const dir = join(root, p.dir);
  rmSync(join(dir, 'dist'), { recursive: true, force: true });
  for (const [cmd, args] of p.build) run(cmd, args, dir);

  const src = json(join(dir, 'package.json'));
  const stage = join(out, 'stage', src.name.split('/')[1]);
  mkdirSync(stage, { recursive: true });
  cpSync(join(dir, 'dist'), join(stage, 'dist'), { recursive: true });
  for (const f of ['README.md', 'LICENSE']) {
    const from = existsSync(join(dir, f)) ? join(dir, f) : join(root, f);
    if (existsSync(from)) cpSync(from, join(stage, f));
  }
  writeFileSync(
    join(stage, 'package.json'),
    JSON.stringify(
      {
        name: src.name,
        version: src.version,
        description: src.description,
        license: src.license,
        type: 'module',
        main: './dist/index.js',
        types: './dist/index.d.ts',
        exports: { '.': { types: './dist/index.d.ts', import: './dist/index.js' } },
        files: ['dist', 'README.md', 'LICENSE'],
        sideEffects: p.dir === 'packages/client' ? ['./dist/index.js'] : false,
        ...(Object.keys(p.dependencies).length ? { dependencies: p.dependencies } : {}),
        engines: { node: '>=20' },
      },
      null,
      2,
    ),
  );
  const packed = execFileSync('npm', ['pack', '--silent', '--pack-destination', out], { cwd: stage, encoding: 'utf8' }).trim().split('\n').pop();
  renameSync(join(out, packed), join(out, p.file));
  console.log(`packed ${src.name}@${src.version} → dist/sdk/${p.file}`);
}
rmSync(join(out, 'stage'), { recursive: true, force: true });
