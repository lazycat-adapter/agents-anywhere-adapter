// Commits the active setup token only when the backend still needs first-run bootstrap.
(() => {
  const KEY = 'agents_anywhere.setup.token';
  if (!ctx.safe_uid || ctx.request.method !== 'GET' || ctx.request.path !== '/api/v2/auth/config' || ctx.status !== 200) return;
  let config;
  try { config = ctx.body.getJSON(); } catch { return; }
  if (!config || typeof config !== 'object') return;
  if (!config.needsBootstrap) {
    ctx.persist.del(KEY);
    return;
  }
  const token = ctx.flow.get(KEY);
  if (typeof token === 'string' && token.length > 0) {
    ctx.persist.set(KEY, { uid: ctx.safe_uid, token });
  }
})();
