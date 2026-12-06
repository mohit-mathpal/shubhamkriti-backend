import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('Node 22+ required');
const smoke = process.argv[2] === 'smoke';
const name = smoke ? 'frontend-smoke' : 'browser-journey';
const test = smoke ? 'frontend-smoke' : 'catalogue-journey';
const directory = fileURLToPath(new URL('../../.tmp/milestone5a-verification/', import.meta.url));
await mkdir(directory, { recursive: true });
const stream = createWriteStream(path.join(directory, `${name}.tap`));
const startedAt = new Date();
const child = spawn(process.execPath, ['--test', '--test-reporter=tap', `browser/${test}.test.mjs`], {
  cwd: fileURLToPath(new URL('../', import.meta.url)), windowsHide: true,
  env: { ...process.env, PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ''}` },
  stdio: ['ignore', 'pipe', 'pipe'],
});
for (const output of [child.stdout, child.stderr]) output.on('data', chunk => { stream.write(chunk); process.stdout.write(chunk); });
let launchError;
child.on('error', error => { launchError = error.message; });
const exitCode = await new Promise(resolve => child.on('close', code => resolve(code ?? 1)));
stream.end();
await writeFile(path.join(directory, `${name}-result.json`), JSON.stringify({ node: process.version, startedAt: startedAt.toISOString(), durationMs: Date.now() - startedAt.getTime(), exitCode, launchError, scope: smoke ? 'Real browser frontend shell and unavailable API smoke; no DB journey' : 'Real integrated API/DB/admin/storefront journey' }, null, 2));
process.exitCode = exitCode;
