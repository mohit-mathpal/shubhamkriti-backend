// Real Admin UI and BFF against a local contract server. No database, actual
// email delivery, production account or production credential is involved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chromium } from 'playwright-core';
import { frontendProcess } from './frontend-process.mjs';

test('staff recovery UI and BFF contract journey without a database', { timeout: 300_000 }, async (t) => {
  const token = 't'.repeat(43);
  let mode = 'valid';
  let consumed = false;
  const calls = [];
  const backend = createServer(async (request, response) => {
    const parts = []; for await (const part of request) parts.push(part);
    const body = parts.length ? JSON.parse(Buffer.concat(parts).toString()) : undefined;
    calls.push({ path: request.url, body });
    const send = (status, value) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };
    if (request.url === '/api/v1/admin/auth/forgot-password') return send(202, { accepted: true });
    if (request.url === '/api/v1/admin/auth/reset-password') {
      if (mode === 'limited') return send(429, { message: 'Recovery attempt limit exceeded' });
      if (consumed || body.token !== token) return send(401, { message: 'Reset token is invalid or expired' });
      consumed = true; return send(200, { reset: true });
    }
    return send(401, { message: 'Authentication required' });
  });
  await new Promise((resolve) => backend.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => backend.close(resolve)));
  const port = backend.address().port;
  const origin = 'http://127.0.0.1:3111';
  const server = await frontendProcess('admin', 3111, { API_BASE_URL: `http://127.0.0.1:${port}/api/v1`, APP_ORIGIN: origin, SESSION_SECRET: 'browser-recovery-test-secret-with-at-least-32-characters' });
  t.after(() => server.close());
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_EXECUTABLE ? { executablePath: process.env.CHROME_EXECUTABLE } : { channel: 'chrome' }) });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = []; page.on('pageerror', (error) => errors.push(error.message));
  await t.test('login links to recovery; requesting an email gives an enumeration-safe message', async () => {
    await page.goto(origin + '/login');
    await page.getByRole('link', { name: 'Forgot your password?' }).click();
    await page.getByLabel('Staff email').fill('staff@example.test');
    await page.getByRole('button', { name: 'Request recovery link' }).click();
    await page.getByRole('status').filter({ hasText: 'If this address is eligible' }).waitFor();
    assert.deepEqual(calls.find((call) => call.path.endsWith('forgot-password')).body, { email: 'staff@example.test' });
  });
  const enterPasswords = async () => {
    await page.getByLabel('New password', { exact: true }).fill('Strong-Password-123!');
    await page.getByLabel('Confirm new password').fill('Strong-Password-123!');
  };
  await t.test('invalid or expired links and rate limits keep a retryable recovery form', async () => {
    await page.goto(origin + '/reset-password?token=' + 'x'.repeat(43));
    await page.getByLabel('Recovery token').waitFor();
    await page.waitForURL(origin + '/reset-password');
    await enterPasswords(); await page.getByRole('button', { name: 'Update password' }).click();
    await page.getByRole('alert').filter({ hasText: 'invalid or expired' }).waitFor();
    mode = 'limited'; await page.getByRole('button', { name: 'Update password' }).click();
    await page.getByRole('alert').filter({ hasText: 'Too many recovery attempts' }).waitFor();
    mode = 'valid';
  });
  await t.test('valid emailed token is removed from the URL, forwarded by the BFF and consumed once', async () => {
    const response = await page.goto(origin + '/reset-password?token=' + token);
    assert.equal(response.headers()['referrer-policy'], 'no-referrer');
    await page.waitForURL(origin + '/reset-password');
    await page.waitForFunction((value) => document.querySelector('input[autocomplete="off"]')?.value === value, token);
    await enterPasswords(); await page.getByRole('button', { name: 'Update password' }).click();
    await page.getByRole('status').filter({ hasText: 'Your password has been updated' }).waitFor();
    assert.equal(consumed, true);
    const confirmed = calls.filter((call) => call.path.endsWith('reset-password')).at(-1);
    assert.deepEqual(confirmed.body, { token, newPassword: 'Strong-Password-123!' });
    assert.equal(await page.evaluate((value) => Object.values(localStorage).some((item) => item.includes(value)) || Object.values(sessionStorage).some((item) => item.includes(value)), token), false);
    await page.goto(origin + '/reset-password?token=' + token);
    await page.waitForURL(origin + '/reset-password');
    await enterPasswords(); await page.getByRole('button', { name: 'Update password' }).click();
    await page.getByRole('alert').filter({ hasText: 'invalid or expired' }).waitFor();
  });
  await t.test('development request logging omits recovery URLs and their token queries', async () => {
    assert.equal(server.getLog().includes(token), false);
    assert.equal(server.getLog().includes('x'.repeat(43)), false);
  });
  assert.deepEqual(errors, []);
});
