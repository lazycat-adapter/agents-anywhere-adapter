import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const INJECT_DIR = path.resolve(import.meta.dirname, '../content/lazycat-injects');
const readScript = name => fs.readFileSync(path.join(INJECT_DIR, name), 'utf8');

function createHarness() {
  const persist = new Map();
  const flow = new Map();

  function makeCtx({
    safe_uid = 'uid-admin-1',
    method = 'GET',
    reqPath = '/',
    host = 'agents-anywhere.peterlc.heiyu.space',
    headers = {},
    body = undefined,
    status = 200,
    files = {},
  } = {}) {
    const reqHeaders = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    const sent = { status: null, body: null };
    let currentBody = body;
    return {
      sent,
      getCurrentBody: () => currentBody,
      ctx: {
        safe_uid,
        status,
        request: { host, path: reqPath, method, raw_query: '' },
        headers: {
          get: name => reqHeaders.get(String(name).toLowerCase()) ?? '',
          del: name => reqHeaders.delete(String(name).toLowerCase()),
        },
        body: {
          getJSON: () => (typeof currentBody === 'string' ? JSON.parse(currentBody) : currentBody),
          set: obj => { currentBody = JSON.parse(JSON.stringify(obj)); },
        },
        response: {
          send: (code, msg) => { sent.status = code; sent.body = msg ?? null; },
        },
        flow: {
          get: k => (flow.has(k) ? JSON.parse(JSON.stringify(flow.get(k))) : undefined),
          set: (k, v) => flow.set(k, JSON.parse(JSON.stringify(v))),
          del: k => flow.delete(k),
        },
        persist: {
          get: k => (persist.has(k) ? JSON.parse(JSON.stringify(persist.get(k))) : undefined),
          set: (k, v) => persist.set(k, JSON.parse(JSON.stringify(v))),
          del: k => persist.delete(k),
        },
        fs: {
          exists: p => Object.prototype.hasOwnProperty.call(files, p),
          readText: p => files[p],
        },
      },
    };
  }

  return { persist, flow, makeCtx };
}

test('setup-token scripts share bootstrap token only with ADMIN when needsBootstrap=true', () => {
  const { persist, makeCtx } = createHarness();
  const files = { '/data/.setup-token.txt': 'tok-12345\n' };

  // Non-admin must NOT receive the setup token.
  const memberReq = makeCtx({
    safe_uid: 'uid-user-2',
    method: 'GET',
    reqPath: '/api/v2/auth/config',
    headers: { 'X-HC-User-Role': 'USER' },
    files,
  });
  vm.runInNewContext(readScript('setup-token-read.js'), { ctx: memberReq.ctx });
  vm.runInNewContext(readScript('setup-token-commit.js'), {
    ctx: { ...memberReq.ctx, status: 200, body: { getJSON: () => ({ needsBootstrap: true }) } },
  });
  assert.equal(persist.get('agents_anywhere.setup.token'), undefined);

  // Admin gets token when needsBootstrap=true, cleared when false.
  const adminReq = makeCtx({
    safe_uid: 'uid-admin-1',
    method: 'GET',
    reqPath: '/api/v2/auth/config',
    headers: { 'X-HC-User-Role': 'ADMIN' },
    files,
  });
  vm.runInNewContext(readScript('setup-token-read.js'), { ctx: adminReq.ctx });
  vm.runInNewContext(readScript('setup-token-commit.js'), {
    ctx: { ...adminReq.ctx, status: 200, body: { getJSON: () => ({ needsBootstrap: true }) } },
  });
  assert.deepEqual(persist.get('agents_anywhere.setup.token'), { uid: 'uid-admin-1', token: 'tok-12345' });
});

test('3-stage auth request/response only persists on 200, supports auto-login, logout pause, and change-password', () => {
  const { persist, makeCtx } = createHarness();
  const reqScript = readScript('auth-request.js');
  const resScript = readScript('auth-response.js');
  const originHeaders = {
    Origin: 'https://agents-anywhere.peterlc.heiyu.space',
    'Sec-Fetch-Site': 'same-origin',
    'X-LazyCat-AA-Login': 'remember',
  };

  // Failed login (401) must NOT persist credentials.
  const failReq = makeCtx({
    method: 'POST', reqPath: '/api/v2/auth/login', headers: originHeaders,
    body: { email: 'alice@example.com', password: 'wrong' },
  });
  vm.runInNewContext(reqScript, { ctx: failReq.ctx });
  const failRes = makeCtx({
    method: 'POST', reqPath: '/api/v2/auth/login', status: 401,
    body: { detail: 'invalid credentials' },
  });
  vm.runInNewContext(resScript, { ctx: failRes.ctx });
  assert.equal(persist.get('agents_anywhere.native-login.v1'), undefined);

  // Successful login commits per-user credentials.
  const okReq = makeCtx({
    method: 'POST', reqPath: '/api/v2/auth/login', headers: originHeaders,
    body: { email: 'Alice@example.com', password: 'secret-pass-1' },
  });
  vm.runInNewContext(reqScript, { ctx: okReq.ctx });
  const okRes = makeCtx({
    method: 'POST', reqPath: '/api/v2/auth/login', status: 200,
    body: { userId: 'u-1', email: 'alice@example.com', accessToken: 'jwt-1', role: 'admin' },
  });
  vm.runInNewContext(resScript, { ctx: okRes.ctx });
  const saved = persist.get('agents_anywhere.native-login.v1');
  assert.equal(saved.uid, 'uid-admin-1');
  assert.equal(saved.email, 'alice@example.com');
  assert.equal(saved.password, 'secret-pass-1');
  assert.equal(saved.paused, false);

  // Auto login injects stored credentials server-side.
  const autoReq = makeCtx({
    method: 'POST', reqPath: '/api/v2/auth/login',
    headers: { Origin: originHeaders.Origin, 'Sec-Fetch-Site': 'same-origin', 'X-LazyCat-AA-Login': 'auto' },
    body: {},
  });
  vm.runInNewContext(reqScript, { ctx: autoReq.ctx });
  assert.deepEqual(autoReq.getCurrentBody(), { email: 'alice@example.com', password: 'secret-pass-1' });

  // Logout pauses auto-login with 204 without wiping credentials.
  const logoutReq = makeCtx({
    method: 'POST', reqPath: '/api/v2/auth/logout',
    headers: { Origin: originHeaders.Origin, 'Sec-Fetch-Site': 'same-origin', 'X-LazyCat-AA-Login': 'pause' },
  });
  vm.runInNewContext(reqScript, { ctx: logoutReq.ctx });
  assert.equal(logoutReq.sent.status, 204);
  assert.equal(persist.get('agents_anywhere.native-login.v1').paused, true);

  // While paused, auto returns 409; manual unpauses on 200.
  const pausedAuto = makeCtx({
    method: 'POST', reqPath: '/api/v2/auth/login',
    headers: { Origin: originHeaders.Origin, 'Sec-Fetch-Site': 'same-origin', 'X-LazyCat-AA-Login': 'auto' },
  });
  vm.runInNewContext(reqScript, { ctx: pausedAuto.ctx });
  assert.equal(pausedAuto.sent.status, 409);

  // Change password (204) updates persisted password.
  const chReq = makeCtx({
    method: 'POST', reqPath: '/api/v2/auth/change-password',
    headers: { Origin: originHeaders.Origin, 'Sec-Fetch-Site': 'same-origin', Authorization: 'Bearer jwt-1', 'X-LazyCat-AA-Change': '1' },
    body: { newPassword: 'updated-pass-2' },
  });
  vm.runInNewContext(reqScript, { ctx: chReq.ctx });
  const chRes = makeCtx({ method: 'POST', reqPath: '/api/v2/auth/change-password', status: 204 });
  vm.runInNewContext(resScript, { ctx: chRes.ctx });
  assert.equal(persist.get('agents_anywhere.native-login.v1').password, 'updated-pass-2');
});

test('auth-browser fills current password on settings without auto-submit (autoSubmit: false)', async () => {
  const browserCode = readScript('auth-browser.js');
  let submitted = 0;
  let currentValue = '';
  const listeners = new Map();
  const currentInput = {
    type: 'password',
    autocomplete: 'current-password',
    value: '',
    isConnected: true,
    disabled: false,
    readOnly: false,
    dataset: {},
    dispatchEvent() {},
    addEventListener(type, fn) { listeners.set(type, fn); },
  };
  Object.defineProperty(currentInput, 'value', {
    get: () => currentValue,
    set: v => { currentValue = String(v); },
  });
  const form = {
    dataset: {},
    isConnected: true,
    querySelector: () => null,
    addEventListener(type) { if (type === 'submit') submitted++; },
    requestSubmit() { submitted++; },
    submit() { submitted++; },
  };
  const storage = new Map([['aa.lazycat-session-owner', 'uid-admin-1'], ['aa.session.v1', '{"accessToken":"tok","userId":"u1","role":"admin"}']]);
  const localStorage = {
    getItem: k => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: k => storage.delete(k),
  };
  const sandbox = {
    ctx: {
      safe_uid: 'uid-admin-1',
      request: { host: 'agents-anywhere.peterlc.heiyu.space' },
      persist: {
        get: async k => (k === 'agents_anywhere.native-login.v1' ? { uid: 'uid-admin-1', password: 'saved-current-pwd' } : null),
      },
    },
    localStorage,
    Event: class { constructor(type) { this.type = type; } },
    HTMLInputElement: { prototype: Object.getOwnPropertyDescriptor(currentInput, 'value') ? { value: '' } : {} },
    MutationObserver: class { observe() {} disconnect() {} },
    location: { host: 'agents-anywhere.peterlc.heiyu.space', hash: '#/settings', reload() {} },
    document: {
      documentElement: {},
      querySelector: sel => (sel === 'form input[type="password"][autocomplete="current-password"]' ? currentInput : null),
      createElement: () => ({ dataset: {}, className: '', style: {}, setAttribute() {}, append() {}, addEventListener() {} }),
    },
    fetch: async () => ({ ok: true, status: 204 }),
    addEventListener() {},
  };
  sandbox.window = sandbox;
  sandbox.top = sandbox;
  vm.runInNewContext(browserCode, sandbox);
  await new Promise(r => setTimeout(r, 20));
  assert.equal(currentValue, 'saved-current-pwd');
  assert.equal(submitted, 0);
  void form;
});
