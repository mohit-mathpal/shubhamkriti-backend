import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const canonical = await readFile(new URL('../contracts/milestone-5a.ts', import.meta.url), 'utf8');
const session = await readFile(new URL('../contracts/browser-session.mjs', import.meta.url), 'utf8');
const check = process.argv.includes('--check');
for (const app of ['admin', 'storefront']) {
  const dir = new URL(`../../${app}/lib/`, import.meta.url);
  const target = new URL('api-contract.ts', dir);
  const output = '// Generated from backend/contracts/milestone-5a.ts; do not edit.\n' + canonical;
  if (check) {
    if (await readFile(target, 'utf8') !== output) throw new Error(`${app} contract is out of date`);
  } else {
    await mkdir(dir, { recursive: true });
    await writeFile(target, output);
  }
  const sessionTarget = new URL('browser-session.mjs', dir);
  if (check) {
    if (await readFile(sessionTarget, 'utf8') !== session) throw new Error(`${app} browser session implementation is out of date`);
  } else {
    await writeFile(sessionTarget, session);
  }
  console.log(`${app}: contract ${check ? 'verified' : 'distributed'} (${fileURLToPath(target)})`);
}
