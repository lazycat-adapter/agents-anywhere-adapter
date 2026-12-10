// Commits credentials to ctx.persist ONLY when the upstream auth endpoint succeeds.
(() => {
  const KEY = 'agents_anywhere.native-login.v1';
  const SETUP_KEY = 'agents_anywhere.setup.token';
  if (!ctx.safe_uid || ctx.request.method !== 'POST') return;
  const path = ctx.request.path;
  if (!['/api/v2/auth/login', '/api/v2/auth/register', '/api/v2/auth/change-password'].includes(path)) return;

  const pending = ctx.flow.get(KEY);
  if (!pending || pending.uid !== ctx.safe_uid) return;

  const saved = ctx.persist.get(KEY);
  const nextRevision = () => Date.now().toString(36) + Math.random().toString(36).slice(2);

  if (path === '/api/v2/auth/change-password') {
    if (ctx.status !== 204 || pending.mode !== 'change') return;
    if (!saved || saved.uid !== ctx.safe_uid || saved.revision !== pending.revision) return;
    ctx.persist.set(KEY, {
      ...saved,
      password: pending.password,
      revision: nextRevision(),
      paused: false,
    });
    return;
  }

  if (ctx.status !== 200) return;
  let result;
  try { result = ctx.body.getJSON(); } catch { return; }
  const validToken = typeof result?.accessToken === 'string' && result.accessToken.length > 0;
  const resultUserId = typeof result?.userId === 'string' ? result.userId : '';
  const resultEmail = typeof result?.email === 'string' ? result.email.trim().toLowerCase() : '';
  if (!validToken || !resultUserId || resultEmail !== String(pending.email || '').toLowerCase()) return;

  if (pending.mode === 'remember') {
    if ((saved?.revision || '') === pending.revision) {
      ctx.persist.set(KEY, {
        uid: ctx.safe_uid,
        userId: resultUserId,
        email: resultEmail,
        password: pending.password,
        revision: nextRevision(),
        paused: false,
      });
      if (pending.isRegister) ctx.persist.del(SETUP_KEY);
    }
    return;
  }

  if (!saved || saved.uid !== ctx.safe_uid || saved.revision !== pending.revision ||
      saved.userId !== resultUserId || String(saved.email || '').toLowerCase() !== resultEmail) {
    return ctx.response.send(409);
  }
  if (pending.mode === 'manual' && saved.paused) {
    ctx.persist.set(KEY, { ...saved, paused: false, revision: nextRevision() });
  }
})();
