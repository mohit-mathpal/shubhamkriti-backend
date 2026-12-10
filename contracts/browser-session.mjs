// Canonical browser BFF session implementation; copy unchanged into each client.
// Node server only. The browser holds an opaque identifier, never API tokens.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, unlink, rmdir, readdir, lstat, realpath } from 'node:fs/promises';
import { resolve, join, isAbsolute, parse } from 'node:path';

const ID = /^[a-f0-9]{64}$/;
const delay = (ms) => new Promise((done) => setTimeout(done, ms));
export class SessionError extends Error {
  constructor(status, message, outcome) { super(message); this.status = status; this.outcome = outcome; }
}
export function createBrowserSession(options) {
  const { apiBase, appOrigin, directory, secret, domain = 'admin', production = false, fetcher = fetch } = options;
  const mediaProxyTimeoutMs = Number(options.mediaProxyTimeoutMs ?? 75_000);
  const lockWaitMs = Number(options.lockWaitMs ?? 5_000);
  if (!Number.isSafeInteger(mediaProxyTimeoutMs) || mediaProxyTimeoutMs < 30_000 || mediaProxyTimeoutMs > 300_000) throw new Error('Invalid MEDIA_PROXY_TIMEOUT_MS');
  if (!Number.isSafeInteger(lockWaitMs) || lockWaitMs < 1 || lockWaitMs > 25_000) throw new Error('Invalid session lock wait');
  if (!['admin', 'customer'].includes(domain)) throw new Error('Invalid authentication domain');
  if (!secret || secret.length < 32) throw new Error('SESSION_SECRET must have at least 32 characters');
  const base = new URL(apiBase);
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password) throw new Error('Invalid API_BASE_URL');
  if (production && base.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(base.hostname)) throw new Error('Production backend requires HTTPS');
  const origin = new URL(appOrigin).origin;
  if (production && !origin.startsWith('https://')) throw new Error('Production APP_ORIGIN requires HTTPS');
  const privatePath = (value) => !value.split(/[\\/]/).some((part) => ['public', 'static', '.next', 'out', '.git'].includes(part.toLowerCase()));
  if (typeof directory !== 'string' || !directory.trim() || directory !== directory.trim() || !isAbsolute(directory) ||
      (process.platform === 'win32' && (!/^(?:[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+\\)/i.test(directory) || /[<>"|?*]/.test(directory))) ||
      directory.includes('\0') || directory.split(/[\\/]/).some((part) => part !== part.trim() || part.endsWith('.')) ||
      resolve(directory) === parse(resolve(directory)).root || !privatePath(directory))
    throw new Error('SESSION_DIRECTORY must be an explicit absolute private directory');
  const storageBase = resolve(directory);
  const root = resolve(storageBase, domain);
  async function verifyStorage() {
    await mkdir(/* turbopackIgnore: true */ storageBase, { recursive: true, mode: 0o700 });
    if (!privatePath(await realpath(/* turbopackIgnore: true */ storageBase))) throw new Error('Session storage must be private');
    await mkdir(/* turbopackIgnore: true */ root, { recursive: true, mode: 0o700 });
    for (const path of [storageBase, root]) {
      const info = await lstat(/* turbopackIgnore: true */ path);
      if (!info.isDirectory() || info.isSymbolicLink() || (process.platform !== 'win32' && ((info.mode & 0o077) !== 0 || info.uid !== process.getuid()))) throw new Error('Session storage permissions must be private');
    }
    const probe = join(root, `${randomBytes(16).toString('hex')}.probe`);
    let created = false;
    try {
      await writeFile(/* turbopackIgnore: true */ probe, 'probe', { flag: 'wx', mode: 0o600 }); created = true;
      if (await readFile(/* turbopackIgnore: true */ probe, 'utf8') !== 'probe') throw new Error('Session storage probe failed');
      await privateFile(probe);
    } finally { if (created) await unlink(/* turbopackIgnore: true */ probe); }
  }
  async function privateFile(path) {
    const info = await lstat(/* turbopackIgnore: true */ path);
    if (!info.isFile() || info.isSymbolicLink() || (process.platform !== 'win32' && ((info.mode & 0o077) !== 0 || info.uid !== process.getuid()))) throw new SessionError(503, 'Session storage permissions must be private');
  }
  const cookieName = production ? `__Host-sk_${domain}` : `sk_${domain}`;
  const key = createHash('sha256').update(secret).digest();
  const cookie = (id, maxAge) => `${cookieName}=${id}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${production ? '; Secure' : ''}`;
  const json = (value, status = 200, setCookie) => {
    const headers = { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
    if (setCookie) headers['set-cookie'] = setCookie;
    return new Response(JSON.stringify(value), { status, headers });
  };
  const identify = (request) => {
    const value = request.headers.get('cookie')?.split(';').map((v) => v.trim()).find((v) => v.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
    return value && ID.test(value) ? value : undefined;
  };
  const csrf = (request) => {
    if (request.headers.get('origin') !== origin || ['cross-site', 'same-site'].includes(request.headers.get('sec-fetch-site'))) throw new SessionError(403, 'Request origin is not allowed');
  };
  async function body(request, limit = 6 * 1024 * 1024, signal = request.signal) {
    if (!request.body) return undefined;
    const reader = request.body.getReader();
    const parts = []; let size = 0;
    const cancel = () => { void reader.cancel().catch(() => {}); };
    signal.addEventListener('abort', cancel, { once: true });
    try { for (;;) {
      signal.throwIfAborted();
      const next = await reader.read();
      signal.throwIfAborted();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > limit) { await reader.cancel(); throw new SessionError(413, 'Request exceeds the permitted size'); }
      parts.push(Buffer.from(next.value));
    } } finally { signal.removeEventListener('abort', cancel); reader.releaseLock(); }
    return Buffer.concat(parts);
  }
  async function upstream(path, init = {}) {
    try {
      return await fetcher(`${base.href.replace(/\/$/, '')}/${path}`, { ...init, cache: 'no-store', redirect: 'error', signal: init.signal ?? AbortSignal.timeout(10000) });
    } catch { throw new SessionError(503, 'The API is temporarily unavailable. Please retry.'); }
  }
  function encode(value) {
    const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', key, iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
  }
  function decode(value) {
    const bytes = Buffer.from(value, 'base64'); const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
    cipher.setAuthTag(bytes.subarray(12, 28));
    return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString());
  }
  async function save(id, state) {
    const temporary = join(root, `${id}.${randomBytes(8).toString('hex')}.tmp`);
    // Session vault is runtime private data, never a build/source tracing input.
    try { await writeFile(/* turbopackIgnore: true */ temporary, encode(state), { mode: 0o600, flag: 'wx' }); await rename(/* turbopackIgnore: true */ temporary, /* turbopackIgnore: true */ join(root, `${id}.session`)); }
    finally { await unlink(/* turbopackIgnore: true */ temporary).catch(() => {}); }
  }
  async function load(id) {
    const path = join(root, `${id}.session`);
    try { await privateFile(path); return decode(await readFile(/* turbopackIgnore: true */ path, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return null; if (error instanceof SessionError) throw error; throw new SessionError(503, 'Session storage could not be read. Please retry.'); }
  }
  async function erase(id) { await unlink(/* turbopackIgnore: true */ join(root, `${id}.session`)).catch((error) => { if (error.code !== 'ENOENT') throw error; }); }
  async function cleanup() {
    // Bounded opportunistic expiry cleanup. Never enumerate/delete arbitrary client paths.
    const files = (await readdir(/* turbopackIgnore: true */ root)).filter((name) => /^[a-f0-9]{64}\.session$/.test(name)).slice(0, 100);
    await Promise.all(files.map(async (name) => {
      const id = name.slice(0, 64);
      try {
        // Re-read under the refresh/logout lock: an expiry snapshot must never
        // erase a vault that another request has refreshed in the meantime.
        await locked(id, async () => {
          try { const state = await load(id); if (state && Date.parse(state.refreshExpiresAt) <= Date.now()) await erase(id); }
          catch (error) { if (error instanceof SessionError && error.status === 401) await erase(id); else throw error; }
        }, 0);
      } catch (error) {
        // Opportunistic cleanup skips busy sessions rather than blocking login.
        if (!(error instanceof SessionError && error.status === 503)) throw error;
      }
    }));
  }
  async function locked(id, work, waitMs = lockWaitMs) {
    await mkdir(/* turbopackIgnore: true */ root, { recursive: true, mode: 0o700 });
    const lock = join(root, `${id}.lock`); const until = Date.now() + waitMs;
    for (;;) {
      try { await mkdir(/* turbopackIgnore: true */ lock); break; }
      catch (error) {
        if (error.code !== 'EEXIST') throw error;
        // Age cannot establish that an owner has died (pause, slow disk, another replica).
        // Never steal a live lock. Crash recovery requires confirmed owner shutdown.
        if (Date.now() >= until) throw new SessionError(503, 'Session is busy. Please retry.');
        await delay(30);
      }
    }
    try { return await work(); } finally { await rmdir(/* turbopackIgnore: true */ lock).catch(() => {}); }
  }
  const stateFrom = (pair) => {
    if (typeof pair.accessToken !== 'string' || typeof pair.refreshToken !== 'string' || !Number.isFinite(pair.accessTokenExpiresInSeconds) || !Number.isFinite(Date.parse(pair.refreshTokenExpiresAt))) throw new SessionError(502, 'Invalid authentication response');
    return { accessToken: pair.accessToken, refreshToken: pair.refreshToken, refreshExpiresAt: pair.refreshTokenExpiresAt, accessExpiresAt: Date.now() + pair.accessTokenExpiresInSeconds * 1000 };
  };
  async function refresh(id, state) {
    const result = await upstream(`${domain}/auth/refresh`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ refreshToken: state.refreshToken }) });
    if (!result.ok) {
      if ([400, 401, 403].includes(result.status)) { await erase(id); throw new SessionError(401, 'Session expired. Please sign in again.'); }
      throw new SessionError(503, 'Session could not be refreshed. Please retry.');
    }
    const updated = stateFrom(await result.json()); await save(id, updated); return updated;
  }
  async function authenticated(request, work, serialized = false) {
    const id = identify(request); if (!id) throw new SessionError(401, 'Please sign in to continue.');
    const state = await locked(id, async () => {
      let state = await load(id);
      if (!state || Date.parse(state.refreshExpiresAt) <= Date.now()) { if (state) await erase(id); throw new SessionError(401, 'Session expired. Please sign in again.'); }
      if (state.accessExpiresAt <= Date.now() + 15000) state = await refresh(id, state);
      return serialized ? { result: await work(state, id) } : { snapshot: state };
    });
    return serialized ? state.result : work(state.snapshot, id);
  }
  async function unauthorized(id, snapshot) {
    await locked(id, async () => {
      const current = await load(id);
      if (current && (current.accessToken !== snapshot.accessToken || current.refreshToken !== snapshot.refreshToken))
        throw new SessionError(503, 'Session changed while the request was running. Refresh before retrying; the request was not replayed.');
      await erase(id);
      throw new SessionError(401, 'Session expired. Please sign in again.');
    });
  }
  const guarded = (work) => async (...args) => {
    try { await verifyStorage(); return await work(...args); }
    catch (error) {
      const status = error instanceof SessionError ? error.status : 503;
      return json({ statusCode: status, message: error instanceof SessionError ? error.message : 'Session storage is unavailable. Please retry.', ...(error.outcome ? { outcome: error.outcome } : {}) }, status, status === 401 ? cookie('', 0) : undefined);
    }
  };
  const forward = async (request, path, state, requestBody, deadline, trustedHeaders = {}) => upstream(path, {
    method: request.method,
    headers: { ...trustedHeaders, authorization: `Bearer ${state.accessToken}`, ...(deadline ? { 'x-media-budget-ms': String(Math.max(1, Math.floor(deadline - Date.now() - 5_000))) } : {}), ...(request.headers.get('content-type') ? { 'content-type': request.headers.get('content-type') } : {}) },
    body: requestBody,
    signal: AbortSignal.any([request.signal, AbortSignal.timeout(deadline ? Math.max(1, deadline - Date.now()) : 10_000)]),
  });
  const recovery = (confirm) => guarded(async (request) => {
    csrf(request);
    if (request.method !== 'POST') throw new SessionError(405, 'Method is not allowed');
    if (!request.headers.get('content-type')?.startsWith('application/json')) throw new SessionError(415, 'Use a JSON request');
    let input;
    try { input = JSON.parse((await body(request, 4096)).toString()); } catch (error) { if (error instanceof SessionError) throw error; throw new SessionError(400, 'Invalid recovery details'); }
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new SessionError(400, 'Invalid recovery details');
    const payload = confirm ? { token: input.token, newPassword: input.newPassword } : { email: input.email };
    if (confirm ? typeof payload.token !== 'string' || payload.token.length !== 43 || typeof payload.newPassword !== 'string' || payload.newPassword.length < 12 || payload.newPassword.length > 128 : typeof payload.email !== 'string' || payload.email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.email)) throw new SessionError(400, 'Check your recovery details and password requirements.');
    const result = await upstream(`${domain}/auth/${confirm ? 'reset-password' : 'forgot-password'}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    if (!result.ok) throw new SessionError(result.status === 429 ? 429 : result.status >= 500 ? 503 : 400, result.status === 429 ? 'Too many recovery attempts. Please try again later.' : result.status >= 500 ? 'Recovery service is temporarily unavailable. Please try again later.' : confirm ? 'The recovery link is invalid or expired, or the password does not meet requirements. Request a new link if needed.' : 'Check the email address and try again.');
    const expected = confirm ? 'reset' : 'accepted';
    const response = await result.json().catch(() => null);
    if (response?.[expected] !== true) throw new SessionError(502, 'Recovery response could not be verified. Please retry.');
    return json({ [expected]: true }, confirm ? 200 : 202);
  });
  return {
    verifyStorage,
    requestRecovery: recovery(false),
    confirmRecovery: recovery(true),
    login: guarded(async (request, operation) => {
      csrf(request);
      if (!request.headers.get('content-type')?.startsWith('application/json')) throw new SessionError(415, 'Use a JSON request');
      const bytes = await body(request, 4096);
      let credentials; try { credentials = JSON.parse(bytes.toString()); } catch { throw new SessionError(400, 'Invalid login details'); }
      const endpoint = domain === 'admin' ? 'login' : operation === 'register-password' ? 'register-password' : credentials.email ? 'login' : 'verify-otp';
      const result = await upstream(`${domain}/auth/${endpoint}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(credentials) });
      if (!result.ok) return json({ statusCode: result.status, message: result.status === 429 ? 'Too many sign-in attempts. Please try again later.' : result.status >= 500 ? 'Sign-in service is temporarily unavailable.' : endpoint === 'register-password' ? 'Account creation could not be completed. Check your details and password requirements, or sign in or recover access if you already have an account.' : 'Sign-in failed. Check your details and access.' }, result.status);
      const authentication = await result.json();
      if (domain === 'customer' && authentication.authenticated === false) return json({ authenticated: false, registrationRequired: authentication.registrationRequired === true });
      const state = stateFrom(authentication);
      const me = await upstream(`${domain}/auth/me`, { headers: { authorization: `Bearer ${state.accessToken}` } });
      if (!me.ok) throw new SessionError(me.status === 403 ? 403 : 401, 'This account cannot access the application.');
      const profile = await me.json();
      if (domain === 'admin' && !profile.roles?.some((role) => ['SUPER_ADMIN', 'ADMIN'].includes(role.code))) throw new SessionError(403, 'This account has no supported staff role.');
      const previous = identify(request);
      if (previous) await locked(previous, async () => {
        const old = await load(previous); if (!old) return;
        const revoked = await upstream(`${domain}/auth/logout`, { method: 'POST', headers: { authorization: `Bearer ${old.accessToken}` } });
        if (revoked.ok || revoked.status === 401) await erase(previous);
      });
      const id = randomBytes(32).toString('hex'); await mkdir(/* turbopackIgnore: true */ root, { recursive: true, mode: 0o700 }); await cleanup(); await save(id, state);
      return json(profile, 200, cookie(id, Math.max(0, Math.floor((Date.parse(state.refreshExpiresAt) - Date.now()) / 1000))));
    }),
    session: guarded(async (request) => authenticated(request, async (state, id) => {
      const result = await upstream(`${domain}/auth/me`, { headers: { authorization: `Bearer ${state.accessToken}` } });
      if (result.status === 401) await unauthorized(id, state);
      if (!result.ok) throw new SessionError(result.status === 403 ? 403 : 503, 'Account access could not be verified.');
      return json(await result.json());
    })),
    logout: guarded(async (request) => {
      csrf(request);
      if (!identify(request)) return json({ signedOut: true }, 200, cookie('', 0));
      return authenticated(request, async (state, id) => {
        const result = await upstream(`${domain}/auth/logout`, { method: 'POST', headers: { authorization: `Bearer ${state.accessToken}` } });
        if (!result.ok && result.status !== 401) throw new SessionError(503, 'Sign-out could not be confirmed. Please retry.');
        await erase(id); return json({ signedOut: true }, 200, cookie('', 0));
      }, true);
    }),
    requestOtp: guarded(async (request) => {
      csrf(request);
      if (domain !== 'customer' || request.method !== 'POST') throw new SessionError(404, 'API route is not available');
      let input; try { input = JSON.parse((await body(request, 4096)).toString()); } catch { throw new SessionError(400, 'Check your phone number.'); }
      const result = await upstream('customer/auth/request-otp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ phoneNumber: input.phoneNumber, purpose: 'LOGIN' }) });
      if (!result.ok) throw new SessionError(result.status, result.status === 429 ? 'Too many attempts. Try again later.' : 'Verification service is unavailable.');
      const value = await result.json();
      return json({ accepted: value.accepted === true, retryAfterSeconds: value.retryAfterSeconds }, 202);
    }),
    proxy: guarded(async (request, segments, trustedHeaders = {}) => {
      if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) throw new SessionError(405, 'Method is not allowed');
      if (request.method !== 'GET') csrf(request);
      if (!Array.isArray(segments) || segments.some((part) => !/^[a-zA-Z0-9_-]+(?:\.(?:jpg|jpeg|png|webp|avif))?$/.test(part))) throw new SessionError(400, 'Invalid API path');
      const path = segments.join('/');
      const inventoryRead = request.method === 'GET' && /^admin\/inventory(?:\/variants\/[a-fA-F0-9-]+(?:\/movements)?)?$/.test(path);
      const inventoryAdjustment = request.method === 'POST' && /^admin\/inventory\/variants\/[a-fA-F0-9-]+\/adjustments$/.test(path);
      const ordersRead = request.method === 'GET' && /^admin\/orders(?:\/[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12})?$/.test(path);
      const customersRead = request.method === 'GET' && /^admin\/customers(?:\/[a-fA-F0-9-]+(?:\/(?:addresses|orders))?)?$/.test(path);
      const homepageImages = 'admin/online-store/homepage/images';
      const homepageImageChange = ['POST', 'DELETE'].includes(request.method) && /^admin\/online-store\/homepage\/images\/[a-z-]+$/.test(path);
      const onlineStore = homepageImageChange || (request.method === 'GET' && path === homepageImages);
      const customerPath = /^(?:customer\/profile|customer\/addresses(?:\/(?:default|[a-fA-F0-9-]+)(?:\/default)?)?|customer\/orders(?:\/[a-fA-F0-9-]+)?)$/.test(path);
      const receiptClaim = request.method === 'POST' && /^customer\/orders\/[a-fA-F0-9-]+\/claim$/.test(path) && typeof trustedHeaders['x-cart-token'] === 'string';
      const commerce = /^admin\/(?:payments(?:\/[a-fA-F0-9-]+)?|refunds\/[a-fA-F0-9-]+(?:\/refresh)?|payment-exceptions(?:\/[a-fA-F0-9-]+\/resolve)?|orders\/[a-fA-F0-9-]+\/payments(?:\/refresh|\/[a-fA-F0-9-]+\/refunds)?)$/.test(path);
      const customerPayments = /^customer\/orders\/[a-fA-F0-9-]+\/payments(?:\/(?:initiate|verify|refresh))?$/.test(path);
      const permitted = domain === 'admin' ? (commerce || customersRead || inventoryRead || inventoryAdjustment || ordersRead || onlineStore || /^admin\/(catalogue|pricing|metal-rates|users|roles|permissions)(\/|$)/.test(path) || /^media\//.test(path)) : customerPath || customerPayments || receiptClaim;
      if (!permitted) throw new SessionError(404, 'API route is not available');
      const media = /^media\//.test(path) || /^admin\/catalogue\/(?:products\/[^/]+\/media(?:\/|$)|media\/)/.test(path);
      const deadline = media || homepageImageChange ? Date.now() + mediaProxyTimeoutMs : commerce || customerPayments ? Date.now() + 45000 : undefined;
      const suffix = new URL(request.url).search;
      try {
      const requestBody = request.method === 'GET' ? undefined : await body(request, undefined, deadline ? AbortSignal.any([request.signal, AbortSignal.timeout(Math.max(1, deadline - Date.now()))]) : request.signal);
      return await authenticated(request, async (state, id) => {
        if (request.signal.aborted || (deadline && Date.now() >= deadline)) throw new SessionError(503, 'Request interrupted before forwarding.');
        const response = await forward(request, path + suffix, state, requestBody, deadline, trustedHeaders);
        // Backend checks live persisted sessions; 401 means revocation/expiry even when local expiry is later.
        if (response.status === 401) await unauthorized(id, state);
        if (response.status >= 500) throw new SessionError(response.status, media ? 'Media outcome could not be confirmed. Refresh the product before retrying. Do not submit the upload again automatically.' : 'The API could not complete this request. Please retry.', media ? 'UNKNOWN' : undefined);
        const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-type': response.headers.get('content-type') ?? 'application/json' };
        return new Response(media && response.status !== 204 ? await response.arrayBuffer() : response.body, { status: response.status, headers });
      });
      } catch (error) {
        if (media && (!(error instanceof SessionError) || error.status >= 500)) throw new SessionError(error instanceof SessionError ? error.status : 503, 'Media outcome could not be confirmed. Refresh the product before retrying. Do not submit the upload again automatically.', 'UNKNOWN');
        throw error;
      }
    }),
  };
}
