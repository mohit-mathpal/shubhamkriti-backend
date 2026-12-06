// Run with Node >=22. Reports describe actual executions, including failures.
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('Node 22 or later is required');
const backend = fileURLToPath(new URL('../', import.meta.url));
const workspace = path.dirname(backend.replace(/[\\/]$/, ''));
const output = path.join(workspace, '.tmp', 'milestone5a-verification');
await mkdir(output, { recursive: true });
const selected = process.argv[2] ?? 'all';
const results = [];
const jobs = {
  backend: [
    ['prisma-validate', 'node_modules/prisma/build/index.js', 'validate'],
    ['prisma-generate', 'node_modules/prisma/build/index.js', 'generate'],
    ['typecheck', 'node_modules/typescript/bin/tsc', '--noEmit'],
    ['lint', 'node_modules/oxlint/bin/oxlint', '--type-aware', 'src/', 'test/'],
    ['unit', 'node_modules/vitest/vitest.mjs', 'run', '--reporter=default', '--reporter=json', `--outputFile.json=${path.join(output, 'backend-unit-tests.json')}`],
    ['api', 'node_modules/vitest/vitest.mjs', 'run', '--config', 'vitest.config.e2e.ts', '--no-file-parallelism', '--reporter=default', '--reporter=json', `--outputFile.json=${path.join(output, 'backend-api-tests.json')}`],
    ['integration', 'node_modules/vitest/vitest.mjs', 'run', '--config', 'vitest.config.integration.ts', '--reporter=default', '--reporter=json', `--outputFile.json=${path.join(output, 'backend-integration-tests.json')}`],
    ['build', 'node_modules/@nestjs/cli/bin/nest.js', 'build'],
  ],
  admin: [
    ['typecheck', 'node_modules/typescript/bin/tsc', '--noEmit'],
    ['lint', 'node_modules/eslint/bin/eslint.js', '.'],
    ['tests', '--test', 'test/*.test.mjs'],
    ['build', 'node_modules/next/dist/bin/next', 'build'],
  ],
  storefront: [
    ['typecheck', 'node_modules/typescript/bin/tsc', '--noEmit'],
    ['lint', 'node_modules/eslint/bin/eslint.js', '.'],
    ['tests', '--import', './test/register.mjs', '--test', 'test/*.test.mjs'],
    ['build', 'node_modules/next/dist/bin/next', 'build'],
  ],
};
// Subprocesses always inherit this supported Node executable on PATH.
const env = {
  ...process.env,
  PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ''}`,
  NEXT_TELEMETRY_DISABLED: '1',
};
// Prisma tooling needs a URL to parse the config; validation/generation never connect.
// Database tests must use TEST_POSTGRES_ADMIN_URL, never DATABASE_URL from .env.
env.DATABASE_URL = 'postgresql://postgres@127.0.0.1:55486/milestone5a_tooling';
env.DIRECT_URL = env.DATABASE_URL;
for (const app of Object.keys(jobs)) {
  if (selected !== 'all' && selected !== app) continue;
  for (const [name, ...args] of jobs[app]) {
    const cwd = path.join(workspace, app);
    const began = new Date();
    console.log(`${app}/${name}: starting (${process.version})`);
    let log = '';
    let failure;
    const code = await new Promise((resolve) => {
      const child = spawn(process.execPath, args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      child.stdout.on('data', (chunk) => { log += chunk; });
      child.stderr.on('data', (chunk) => { log += chunk; });
      child.on('error', (error) => { failure = error.message; });
      child.on('close', (exitCode) => resolve(exitCode ?? 1));
    });
    await writeFile(path.join(output, `${app}-${name}.log`), log + (failure ?? ''));
    results.push({ app, name, command: [process.execPath, ...args], cwd, startedAt: began.toISOString(), durationMs: Date.now() - began.getTime(), exitCode: code });
    await writeFile(path.join(output, `${selected}-results.json`), JSON.stringify({ node: process.version, results }, null, 2));
    console.log(`${app}/${name}: ${code === 0 ? 'PASS' : 'FAIL'} (exit ${code}); log .tmp/milestone5a-verification/${app}-${name}.log`);
  }
}
process.exitCode = results.some((result) => result.exitCode !== 0) ? 1 : 0;
