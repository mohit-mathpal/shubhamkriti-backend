import { readFile, readdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../', import.meta.url));
const before = JSON.parse((await readFile(path.join(root, '.tmp/milestone5a-before.json'), 'utf8')).replace(/^\uFEFF/, ''));
const original = new Map(before.map(entry => [entry.path.replaceAll('\\', '/'), entry.sha256.toLowerCase()]));
// rg's initial listing omitted dotfiles. The read-only 17 November manifest
// supplies those pre-existing paths; today's baseline takes precedence.
const previous = JSON.parse((await readFile(path.join(root, '.tmp/progress-report-before-manifest.json'), 'utf8')).replace(/^\uFEFF/, ''));
for (const [file, hash] of Object.entries(previous)) {
  const relative = file.replaceAll('\\', '/');
  if (!original.has(relative)) original.set(relative, hash.toLowerCase());
}
const current = new Map();
const excluded = new Set(['.git', 'node_modules', '.next', '.tmp', 'dist', '.sessions', 'var']);
async function visit(dir, prefix = '') {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (excluded.has(entry.name)) continue;
    const relative = `${prefix}${entry.name}`;
    if (entry.isDirectory()) { if (relative !== 'backend/src/generated') await visit(path.join(dir, entry.name), `${relative}/`); }
    else if (entry.isFile() && !entry.name.endsWith('.pdf') && !entry.name.endsWith('.tsbuildinfo') && entry.name !== 'next-env.d.ts' && (!entry.name.startsWith('.env') || entry.name === '.env.example')) {
      const bytes = await readFile(path.join(dir, entry.name));
      current.set(relative, createHash('sha256').update(bytes).digest('hex'));
    }
  }
}
await visit(root);
const generated = relative => relative.startsWith('backend/src/generated/') || relative.endsWith('.tsbuildinfo') || relative.endsWith('/next-env.d.ts') || relative.includes('/.git/');
const created = [...current.keys()].filter(key => !original.has(key)).sort();
const modified = [...current].filter(([key, hash]) => original.has(key) && original.get(key) !== hash).map(([key]) => key).sort();
const deleted = [...original.keys()].filter(key => !current.has(key) && !generated(key) && key !== 'backend/.env').sort();
const result = { generatedAt: new Date().toISOString(), scope: 'Source/config/docs; excludes secret env, generated clients/builds, runtime files and evidence', created, modified, deleted };
await writeFile(path.join(root, '.tmp/milestone5a-files.json'), JSON.stringify(result, null, 2));
await writeFile(path.join(root, '.tmp/milestone5a-files.md'), ['### Created files', '', ...created.map(file => `- \`${file}\``), '', '### Modified files', '', ...modified.map(file => `- \`${file}\``), '', '### Deleted files', '', ...(deleted.length ? deleted.map(file => `- \`${file}\``) : ['None.']), ''].join('\n'));
console.log(JSON.stringify({ created: created.length, modified: modified.length, deleted: deleted.length }));
