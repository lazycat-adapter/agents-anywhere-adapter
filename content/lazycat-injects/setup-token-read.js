// Reads the one-time setup token written by the entrypoint only for LazyCat admins.
(() => {
  const KEY = 'agents_anywhere.setup.token';
  const CANDIDATES = ['/data/.setup-token.txt', '/lzcapp/var/files/.setup-token.txt'];
  if (!ctx.safe_uid || ctx.request.method !== 'GET' || ctx.request.path !== '/api/v2/auth/config') return;
  if (ctx.headers.get('X-HC-User-Role') !== 'ADMIN') return;
  if (!ctx.fs || typeof ctx.fs.readText !== 'function') return;
  for (const path of CANDIDATES) {
    try {
      if (!ctx.fs.exists(path)) continue;
      const token = String(ctx.fs.readText(path, { max_bytes: 512 }) || '').trim();
      if (token && token.length <= 256 && !/[\x00-\x20\x7f]/.test(token)) {
        ctx.flow.set(KEY, token);
        return;
      }
    } catch { /* Try next candidate path. */ }
  }
})();
