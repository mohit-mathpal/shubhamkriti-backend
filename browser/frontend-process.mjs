import { spawn, execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFile, mkdir, mkdtemp, cp, symlink, readFile } from 'node:fs/promises';
import net from 'node:net';

const workspace = fileURLToPath(new URL('../../', import.meta.url));
export async function frontendProcess(application, port, extraEnvironment = {}) {
  const probe = net.createServer();
  await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(port, '127.0.0.1', resolve); });
  await new Promise(resolve => probe.close(resolve));
  // Separate source/build directory avoids touching an already-running user dev
  // server. Copy only application inputs; never copy local environment files.
  const source = path.join(workspace, application);
  const stagingRoot = path.join(workspace, '.tmp', 'postgres-acceptance-frontends');
  await mkdir(stagingRoot, { recursive: true });
  const staged = await mkdtemp(path.join(stagingRoot, `${application}-`));
  for (const entry of ['app', 'features', 'lib', 'public', 'instrumentation.ts', 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'tsconfig.json', 'next-env.d.ts', 'postcss.config.mjs', 'next.config.ts']) {
    try { await cp(path.join(source, entry), path.join(staged, entry), { recursive: true }); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  await symlink(path.join(source, 'node_modules'), path.join(staged, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  const configPath = path.join(staged, 'next.config.ts');
  const config = await readFile(configPath, 'utf8');
  const rootedConfig = config.replace('turbopack: {', `turbopack: { root: ${JSON.stringify(path.resolve(workspace))},`);
  // Disposable stages are thrown away on restart. An in-memory cache avoids
  // writing and compacting persistent compiler data that these runs cannot reuse.
  const inMemoryCache = process.env.BROWSER_COMPILER === 'turbopack' && process.env.BROWSER_TURBOPACK_IN_MEMORY === 'true';
  const stagedConfig = inMemoryCache
    ? rootedConfig.replace('experimental: {', 'experimental: { turbopackFileSystemCacheForDev: false,')
    : rootedConfig;
  if (inMemoryCache && stagedConfig === rootedConfig) throw new Error(`Cannot configure the disposable ${application} compiler cache`);
  await writeFile(configPath, stagedConfig);
  // Allow the installed Next default compiler when webpack cold compilation
  // stalls on Windows; keep the existing harness default for other suites.
  const compiler = process.env.BROWSER_COMPILER === 'turbopack' ? '--turbopack' : '--webpack';
  let log = '';
  const launch = () => {
    const childProcess = spawn(process.execPath, [path.join(source, 'node_modules/next/dist/bin/next'), 'dev', compiler, '--hostname', '127.0.0.1', '--port', String(port)], {
      cwd: staged, windowsHide: true,
      env: { ...process.env, PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ''}`, NODE_ENV: 'development', NEXT_TELEMETRY_DISABLED: '1', ...extraEnvironment },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    childProcess.stdout.on('data', chunk => { log += chunk; });
    childProcess.stderr.on('data', chunk => { log += chunk; });
    return childProcess;
  };
  let child = launch();
  let retriedUpgradeReminder = false;
  const evidence = process.env.BROWSER_EVIDENCE_DIR ?? path.join(workspace, '.tmp', 'milestone5a-verification');
  await mkdir(evidence, { recursive: true });
  await writeFile(path.join(evidence, `${application}-browser-process.json`), JSON.stringify({ pid: child.pid, application, port, source, staged, environmentFilesCopied: false }, null, 2));
  const close = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      if (process.platform === 'win32') {
        // Only the child PID created above; Next dev forks its own worker.
        try { execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'pipe' }); }
        catch { child.kill(); }
      } else child.kill('SIGTERM');
    }
    await mkdir(evidence, { recursive: true });
    await writeFile(path.join(evidence, `${application}-browser-server.log`), log);
    await writeFile(path.join(evidence, `${application}-browser-server-${child.pid}.log`), log);
  };
  try {
    const deadline = Date.now() + Number(process.env.BROWSER_STARTUP_TIMEOUT_MS || 120000);
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        // Next's one-time upgrade reminder explicitly permits retrying the same
        // command. Keep the same disposable directory so its retry receipt works;
        // do not upgrade dependencies or change the application's configuration.
        if (!retriedUpgradeReminder && log.includes('This command stopped to show the upgrade recommendation. Retry the same command')) {
          retriedUpgradeReminder = true;
          child = launch();
          await writeFile(path.join(evidence, `${application}-browser-process.json`), JSON.stringify({ pid: child.pid, application, port, source, staged, environmentFilesCopied: false, retriedUpgradeReminder: true }, null, 2));
          continue;
        }
        throw new Error(`${application} exited: ${log}`);
      }
      try {
        const response = await fetch(`http://127.0.0.1:${port}`, { signal: AbortSignal.timeout(Number(process.env.BROWSER_READY_REQUEST_TIMEOUT_MS || 5000)) });
        await response.body?.cancel();
        if (response.status < 500 && /Ready in/.test(log) && child.exitCode === null) return { close, staged, pid: child.pid, getLog: () => log };
      } catch { /* start-up in progress */ }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    throw new Error(`${application} did not become ready: ${log}`);
  } catch (error) { await close(); throw error; }
}
