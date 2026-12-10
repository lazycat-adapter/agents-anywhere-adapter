// Request-stage handler for three-stage passwordless login, registration, logout pause, and password update.
(() => {
  const KEY = 'agents_anywhere.native-login.v1';
  const SETUP_KEY = 'agents_anywhere.setup.token';
  const LOGIN_HEADER = 'X-LazyCat-AA-Login';
  const CHANGE_HEADER = 'X-LazyCat-AA-Change';
  const path = ctx.request.path;
  const mode = ctx.headers.get(LOGIN_HEADER);
  const changeMark = ctx.headers.get(CHANGE_HEADER);
  if (mode) ctx.headers.del(LOGIN_HEADER);
  if (changeMark) ctx.headers.del(CHANGE_HEADER);

  if (!ctx.safe_uid || ctx.request.method !== 'POST') return;
  const rawOrigin = String(ctx.headers.get('Origin') || ctx.headers.get('origin') || '').trim().toLowerCase();
  const rawReferer = String(ctx.headers.get('Referer') || ctx.headers.get('referer') || '').trim().toLowerCase();
  const rawHost = String(ctx.request.host || ctx.headers.get('Host') || ctx.headers.get('host') || '').split(':')[0].trim().toLowerCase();
  const secFetch = String(ctx.headers.get('Sec-Fetch-Site') || ctx.headers.get('sec-fetch-site') || '').trim().toLowerCase();
  const expectedOrigins = [];
  if (rawHost) {
    expectedOrigins.push('https://' + rawHost, 'https://' + rawHost + ':443');
    if (/^app\.[a-z0-9.-]+\.lzcx$/.test(rawHost)) {
      expectedOrigins.push('http://' + rawHost, 'http://' + rawHost + ':80');
    }
  }
  const matchesOrigin = value => expectedOrigins.includes(value);
  const matchesReferer = value => expectedOrigins.some(origin => value === origin || value.startsWith(origin + '/'));
  const originOk = rawOrigin ? matchesOrigin(rawOrigin) : matchesReferer(rawReferer);
  const sameOrigin = Boolean(expectedOrigins.length && originOk && secFetch !== 'cross-site');
  if (!sameOrigin) {
    if (mode || changeMark) ctx.response.send(403);
    return;
  }

  const nextRevision = () => Date.now().toString(36) + Math.random().toString(36).slice(2);
  const saved = ctx.persist.get(KEY);

  if (path === '/api/v2/auth/logout') {
    if (saved && saved.uid === ctx.safe_uid) {
      ctx.persist.set(KEY, { ...saved, paused: true, revision: nextRevision() });
    }
    return ctx.response.send(204);
  }

  if (path === '/api/v2/auth/change-password') {
    if (!changeMark || !saved || saved.uid !== ctx.safe_uid) return;
    const auth = ctx.headers.get('Authorization') || '';
    if (!/^Bearer\s+\S+/i.test(auth)) return;
    let body;
    try { body = ctx.body.getJSON(); } catch { return; }
    if (typeof body?.newPassword === 'string' && body.newPassword.length > 0) {
      ctx.flow.set(KEY, {
        mode: 'change',
        uid: ctx.safe_uid,
        userId: saved.userId,
        password: body.newPassword,
        revision: saved.revision,
      });
    }
    return;
  }

  if (!mode || (path !== '/api/v2/auth/login' && path !== '/api/v2/auth/register')) return;

  if (mode === 'remember') {
    let body;
    try { body = ctx.body.getJSON(); } catch { return; }
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body?.password === 'string' ? body.password : '';
    if (email && password) {
      ctx.flow.set(KEY, {
        mode,
        uid: ctx.safe_uid,
        email,
        password,
        revision: saved?.revision || '',
        isRegister: path === '/api/v2/auth/register',
      });
    }
    return;
  }

  if (path !== '/api/v2/auth/login') return ctx.response.send(400);

  if (mode === 'forget') {
    if (!saved || saved.uid === ctx.safe_uid) ctx.persist.del(KEY);
    return ctx.response.send(204);
  }

  if (mode !== 'auto' && mode !== 'manual') return ctx.response.send(400);
  if (!saved || saved.uid !== ctx.safe_uid || !saved.email || !saved.password) {
    return ctx.response.send(204);
  }
  if (saved.paused && mode === 'auto') return ctx.response.send(409);

  ctx.flow.set(KEY, {
    mode,
    uid: ctx.safe_uid,
    userId: saved.userId,
    email: saved.email,
    revision: saved.revision,
  });
  ctx.body.set({ email: saved.email, password: saved.password }, { content_type: 'application/json' });
  if (SETUP_KEY && !saved.userId) ctx.flow.del?.(SETUP_KEY);
})();