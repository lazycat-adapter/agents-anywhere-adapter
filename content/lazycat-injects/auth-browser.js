// Browser-stage helper for Agents Anywhere:
// 1. Isolates aa.session.v1 per LazyCat user (ctx.safe_uid).
// 2. Auto-fills setup token on #/bootstrap (only for admin, autoSubmit: false).
// 3. Offers passwordless remember & auto-login on #/login, #/register, #/bootstrap.
// 4. Syncs password updates on #/settings* and fills current password (autoSubmit: false) if present.
(() => {
  if (!ctx?.safe_uid || typeof window === 'undefined' || window !== window.top) return;
  if (location.host !== ctx.request?.host || window.__agentsAnywhereLazyCatAuth) return;

  const SESSION_KEY = 'aa.session.v1';
  const OWNER_KEY = 'aa.lazycat-session-owner';
  const SETUP_KEY = 'agents_anywhere.setup.token';
  const LOGIN_KEY = 'agents_anywhere.native-login.v1';

  // Enforce LazyCat user isolation across account switches on the same microserver.
  if (localStorage.getItem(OWNER_KEY) !== ctx.safe_uid) {
    localStorage.setItem(OWNER_KEY, ctx.safe_uid);
    if (localStorage.getItem(SESSION_KEY)) {
      localStorage.removeItem(SESSION_KEY);
      location.reload();
      return;
    }
  }

  function setReactValue(input, value) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (setter) setter.call(input, value);
    else input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function storedSession() {
    try {
      const raw = localStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed?.accessToken ? parsed : null;
    } catch {
      return null;
    }
  }

  function saveSession(auth) {
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      accessToken: auth.accessToken,
      userId: auth.userId,
      role: auth.role,
    }));
  }

  async function postAuth(path, mode, body = {}, headers = {}) {
    return fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        'X-LazyCat-AA-Login': mode,
        ...headers,
      },
      body: JSON.stringify(body),
    });
  }

  // Track explicit sign-out so auto-login stays paused until user signs back in.
  let signedOutNotified = false;
  function checkSignedOut() {
    const h = String(location.hash || '');
    if (h.startsWith('#/signed-out') || h === '#signed-out') {
      if (!signedOutNotified) {
        signedOutNotified = true;
        void postAuth('/api/v2/auth/logout', 'pause').catch(() => {});
      }
    } else {
      signedOutNotified = false;
    }
  }

  let setupTokenAttempts = 0;
  let setupTokenFilled = false;
  async function fillSetupTokenIfNeeded() {
    const tokenInput = document.querySelector('#bs-token');
    if (!tokenInput || tokenInput.value || tokenInput.disabled || tokenInput.readOnly || setupTokenFilled) return;
    if (setupTokenAttempts >= 12) return;
    setupTokenAttempts++;
    try {
      const entry = await ctx.persist?.get?.(SETUP_KEY);
      const token = typeof entry === 'string' ? entry : entry?.uid === ctx.safe_uid ? entry.token : '';
      if (token && !tokenInput.value && tokenInput.isConnected) {
        setReactValue(tokenInput, token);
        setupTokenFilled = true;
      } else if (tokenInput.isConnected && !tokenInput.value && setupTokenAttempts < 12) {
        setTimeout(() => void fillSetupTokenIfNeeded(), 300);
      }
    } catch { /* Keep manual input usable. */ }
  }

  // On settings / password-change pages:
  // 1) Auto-fill any current-password field with autoSubmit: false;
  // 2) Keep ctx.persist synchronized when resetting password via #settings-new-password.
  let settingsCurrentFilled = new WeakSet();
  async function handleSettingsForms() {
    const h = String(location.hash || '');
    if (!h.includes('settings')) return;

    const currentPwdInput = document.querySelector('form input[type="password"][autocomplete="current-password"]');
    if (currentPwdInput && !currentPwdInput.value && !settingsCurrentFilled.has(currentPwdInput)) {
      settingsCurrentFilled.add(currentPwdInput);
      try {
        const saved = await ctx.persist?.get?.(LOGIN_KEY);
        if (saved?.uid === ctx.safe_uid && saved.password && !currentPwdInput.value && currentPwdInput.isConnected) {
          // autoSubmit: false — only populate the current password, let the user submit explicitly.
          setReactValue(currentPwdInput, saved.password);
        }
      } catch { /* Ignore */ }
    }

    const newPwd = document.querySelector('#settings-new-password');
    const confirmPwd = document.querySelector('#settings-confirm-password');
    const form = newPwd?.closest('form');
    if (!form || !confirmPwd || form.dataset.lazycatChangePwd) return;
    form.dataset.lazycatChangePwd = '1';

    form.addEventListener('submit', async event => {
      const sess = storedSession();
      const pwd = newPwd.value;
      const conf = confirmPwd.value;
      if (!sess?.accessToken || pwd.length < 8 || pwd !== conf) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const submitBtn = form.querySelector('button[type="submit"]');
      if (submitBtn) submitBtn.disabled = true;
      let statusEl = form.querySelector('[data-lzc-pwd-status]');
      if (!statusEl) {
        statusEl = document.createElement('p');
        statusEl.setAttribute('role', 'status');
        statusEl.dataset.lzcPwdStatus = '1';
        statusEl.className = 'text-xs text-muted-foreground';
        form.append(statusEl);
      }
      try {
        const res = await fetch('/api/v2/auth/change-password', {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + sess.accessToken,
            'X-LazyCat-AA-Change': '1',
          },
          body: JSON.stringify({ newPassword: pwd }),
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        setReactValue(newPwd, '');
        setReactValue(confirmPwd, '');
        statusEl.textContent = '密码已修改，免密登录凭据已同步更新。';
      } catch {
        statusEl.textContent = '修改密码失败，请重试。';
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    }, true);
  }

  function scanAuthForms() {
    checkSignedOut();
    void fillSetupTokenIfNeeded();
    void handleSettingsForms();

    if (storedSession()) return;
    const hash = String(location.hash || '');
    const form = document.querySelector('form');
    if (!form || form.dataset.lazycatLogin) return;
    const isBootstrap = hash.includes('bootstrap') || Boolean(form.querySelector('#bs-email'));
    const isRegister = hash.includes('register') || Boolean(form.querySelector('#reg-email'));

    let emailInput, passwordInput, confirmInput, displayInput, setupInput, path;
    if (isBootstrap) {
      emailInput = form.querySelector('#bs-email');
      passwordInput = form.querySelector('#bs-password');
      confirmInput = form.querySelector('#bs-confirm');
      setupInput = form.querySelector('#bs-token');
      displayInput = form.querySelector('#account-displayName, input[autocomplete="nickname"], input[autocomplete="name"], input[name="displayName"], input#display-name');
      path = '/api/v2/auth/register';
    } else if (isRegister) {
      emailInput = form.querySelector('#reg-email');
      passwordInput = form.querySelector('#reg-password');
      confirmInput = form.querySelector('#reg-confirm');
      displayInput = form.querySelector('#account-displayName, input[autocomplete="nickname"], input[autocomplete="name"], input[name="displayName"], input#display-name');
      path = '/api/v2/auth/register';
    } else {
      emailInput = form.querySelector('#login-email') || form.querySelector('input[name="email"][autocomplete="username"]');
      passwordInput = form.querySelector('#login-password') || form.querySelector('input[name="password"][autocomplete="current-password"]');
      path = '/api/v2/auth/login';
    }

    const submit = form.querySelector('button[type="submit"]');
    if (!emailInput || !passwordInput || !submit) return;
    form.dataset.lazycatLogin = '1';

    const label = document.createElement('label');
    label.className = 'mt-2 flex items-center gap-2 text-xs text-muted-foreground select-none cursor-pointer';
    const remember = document.createElement('input');
    remember.type = 'checkbox';
    remember.checked = true;
    label.append(remember, ' 在此微服用户的 Agents Anywhere 中记住账号和密码，下次自动登录');
    submit.parentElement?.insertBefore(label, submit);

    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    status.className = 'text-center text-xs text-muted-foreground';
    form.append(status);

    let attempt = 0;
    let controls = null;

    function addControl(text, onClick) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = text;
      btn.className = 'mt-1 mr-2 inline-flex items-center justify-center rounded-md border px-2.5 py-1 text-xs font-medium hover:bg-accent';
      btn.addEventListener('click', onClick);
      form.append(btn);
      return btn;
    }

    function showSavedControls() {
      if (controls || isBootstrap || isRegister) return;
      controls = [
        addControl('使用已记住的账号登录', () => void signIn('/api/v2/auth/login', 'manual', {})),
        addControl('清除已记住的账号', async () => {
          ++attempt;
          try {
            const res = await postAuth('/api/v2/auth/login', 'forget', {});
            if (res.status !== 204) throw new Error();
            controls.forEach(b => b.remove());
            controls = null;
            status.textContent = '已清除记住的账号。';
          } catch {
            status.textContent = '清除失败，请重试。';
          }
        }),
      ];
    }

    async function signIn(targetPath, mode, payload) {
      const current = ++attempt;
      if (mode !== 'auto') submit.disabled = true;
      try {
        const res = await postAuth(targetPath, mode, payload);
        if (current !== attempt || !form.isConnected) return;
        if (mode === 'auto' && res.status === 204) return;
        if (mode !== 'remember') showSavedControls();
        if (mode === 'auto' && res.status === 409) return;
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const result = await res.json();
        if (!result?.accessToken || !result?.userId || !result?.role) throw new Error('Invalid response');
        if (current !== attempt || storedSession() || (mode === 'auto' && (emailInput.value || passwordInput.value))) return;
        saveSession(result);
        location.hash = '#/';
        location.reload();
      } catch {
        if (current === attempt && mode !== 'auto') {
          status.textContent = '未能登录或创建账号，请检查邮箱、密码或 Setup Token。';
        }
      } finally {
        if (mode !== 'auto') submit.disabled = false;
      }
    }

    form.addEventListener('submit', event => {
      if (!remember.checked && !submit.disabled) {
        ++attempt;
        return; // Allow native React handler to run normally without persisting.
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      if (submit.disabled) return;
      const email = emailInput.value.trim().toLowerCase();
      const password = passwordInput.value;
      if (!email || !password) return;
      if (confirmInput && confirmInput.value !== password) {
        status.textContent = '两次输入的密码不一致。';
        return;
      }
      const body = { email, password };
      if (isBootstrap || isRegister) {
        body.displayName = (displayInput?.value || email.split('@')[0] || 'Admin').trim();
        if (isBootstrap && setupInput) {
          body.setupToken = setupInput.value.trim();
          if (!body.setupToken) {
            status.textContent = '请先填写 Setup Token。';
            return;
          }
        }
      }
      void signIn(path, 'remember', body);
    }, true);

    if (!isBootstrap && !isRegister && !emailInput.value && !passwordInput.value) {
      void signIn('/api/v2/auth/login', 'auto', {});
    }
  }

  const observer = new MutationObserver(scanAuthForms);
  window.__agentsAnywhereLazyCatAuth = observer;
  window.addEventListener('hashchange', scanAuthForms);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  scanAuthForms();
})();