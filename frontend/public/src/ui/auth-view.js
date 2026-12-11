import { apiRequest } from '../api/client.js';
import { authClient } from '../api/firebase-client.js';
import { getServerBaseUrl, isPackagedAppShell, resolveApiUrl, setServerBaseUrl } from '../api/server-url.js';
import { store } from '../state/store.js';
import { esc, showToast } from '../utils/dom.js';

/**
 * Email & Password Authentication Views:
 *  - Sign In
 *  - Create Account (with optional mobile number + live username/ChatMail availability)
 *  - Mandatory Email Verification Gate
 *  - Forgot Password & Reset Password
 */
export function renderAuthScreen(root, onAuthenticated) {
  const cfg = store.state.publicConfig;
  const session = authClient.getSession();

  let mode = 'login'; // 'login' | 'register' | 'forgot' | 'verify' | 'onboard'
  if (session?.idToken) {
    if (!session.emailVerified) mode = 'verify';
    else if (store.state.session?.needsOnboarding) mode = 'onboard';
  }

  let devVerificationCode = session?.devVerificationCode || '';
  let devResetCode = '';
  let usernameTimer = null;

  function draw() {
    const isDevAuth = cfg?.authMode === 'dev-emulator';
    const noticeHtml = isDevAuth
      ? `<div class="banner-notice banner-warn"><strong>Local Auth Simulator Active:</strong> Add <code>FIREBASE_PROJECT_ID</code> and <code>FIREBASE_WEB_API_KEY</code> in <code>.env</code> for live Firebase Email/Password login.</div>`
      : '';

    let bodyHtml = '';
    if (mode === 'login') {
      bodyHtml = `
        <form id="login-form">
          <div class="field">
            <label>Private Email Address</label>
            <input class="input" type="email" name="email" required placeholder="you@example.com" autocomplete="email" />
          </div>
          <div class="field">
            <label>Password</label>
            <input class="input" type="password" name="password" required placeholder="••••••••" autocomplete="current-password" />
          </div>
          <button class="btn btn-primary btn-block" type="submit">Sign In to ChatX</button>
        </form>
        <div style="display:flex;justify-content:space-between;margin-top:14px;font-size:0.88rem">
          <button class="btn btn-ghost btn-sm" data-goto="forgot">Forgot Password?</button>
          <button class="btn btn-secondary btn-sm" data-goto="register">Create Account</button>
        </div>
      `;
    } else if (mode === 'register') {
      bodyHtml = `
        <form id="register-form">
          <div class="field">
            <label>Full Name</label>
            <input class="input" type="text" name="displayName" required maxlength="50" placeholder="Rahul Sharma" />
          </div>
          <div class="field">
            <label>Choose Username (generates ChatMail automatically)</label>
            <input class="input" type="text" name="username" id="reg-username" required minlength="3" maxlength="24" placeholder="rahul" autocomplete="off" />
            <div id="username-status" style="font-size:0.8rem;margin-top:4px;color:var(--cx-text-muted)">
              Your ChatMail will appear as <strong>username@chatx</strong>
            </div>
          </div>
          <div class="field">
            <label>Private Email Address (kept strictly private)</label>
            <input class="input" type="email" name="email" required placeholder="rahul@example.com" autocomplete="email" />
          </div>
          <div class="field">
            <label>Mobile Number (Optional)</label>
            <input class="input" type="tel" name="phoneNumber" placeholder="+91 98765 43210" />
          </div>
          <div class="field">
            <label>Password (min 8 chars, letters + numbers)</label>
            <input class="input" type="password" name="password" required minlength="8" placeholder="Create strong password" />
          </div>
          <button class="btn btn-primary btn-block" type="submit">Create ChatX Account</button>
        </form>
        <div style="text-align:center;margin-top:14px">
          <button class="btn btn-ghost btn-sm" data-goto="login">Already have an account? Sign In</button>
        </div>
      `;
    } else if (mode === 'forgot') {
      bodyHtml = `
        <form id="forgot-form">
          <div class="field">
            <label>Account Email Address</label>
            <input class="input" type="email" name="email" required placeholder="you@example.com" />
          </div>
          <button class="btn btn-primary btn-block" type="submit">Send Password Reset Link</button>
        </form>
        <hr style="border:none;border-top:1px solid var(--cx-border);margin:16px 0"/>
        ${
          !isDevAuth
            ? `<p style="font-size:0.84rem;color:var(--cx-text-muted);margin:0 0 12px">Firebase emails a password-reset link directly to your inbox. If your link includes an <code>oobCode</code> parameter, you can also paste it below.</p>`
            : ''
        }
        <form id="reset-form">
          <div class="field">
            <label>Reset Code (${isDevAuth && devResetCode ? `Dev code: <code>${esc(devResetCode)}</code>` : '<code>oobCode</code> from reset link'})</label>
            <input class="input" type="text" name="oobCode" value="${esc(devResetCode)}" required placeholder="Paste reset code" />
          </div>
          <div class="field">
            <label>New Password</label>
            <input class="input" type="password" name="newPassword" required minlength="8" placeholder="New password" />
          </div>
          <button class="btn btn-secondary btn-block" type="submit">Reset Password</button>
        </form>
        <div style="text-align:center;margin-top:12px">
          <button class="btn btn-ghost btn-sm" data-goto="login">Back to Sign In</button>
        </div>
      `;
    } else if (mode === 'verify') {
      const email = authClient.getSession()?.email || '';
      bodyHtml = `
        <div class="banner-notice">
          <strong>Verify Your Email Address</strong><br/>
          We sent a verification check for <strong>${esc(email)}</strong>. Email verification is required before accessing ChatX.
        </div>
        ${
          isDevAuth
            ? `
          <form id="dev-verify-form">
            <div class="field">
              <label>Dev Verification Code ${devVerificationCode ? `(Code: <code>${esc(devVerificationCode)}</code>)` : ''}</label>
              <input class="input" type="text" name="oobCode" value="${esc(devVerificationCode)}" required />
            </div>
            <button class="btn btn-primary btn-block" type="submit">Verify Email & Continue</button>
          </form>
        `
            : `
          <button class="btn btn-primary btn-block" id="btn-check-verified">I Have Verified My Email</button>
        `
        }
        <div style="display:flex;gap:8px;margin-top:12px">
          <button class="btn btn-secondary btn-sm" style="flex:1" id="btn-resend-verify">Resend Email</button>
          <button class="btn btn-ghost btn-sm" id="btn-verify-logout">Logout</button>
        </div>
      `;
    } else if (mode === 'onboard') {
      bodyHtml = `
        <div class="banner-notice">Complete your ChatX profile to finish setup.</div>
        <form id="onboard-form">
          <div class="field">
            <label>Display Name</label>
            <input class="input" type="text" name="displayName" required maxlength="50" placeholder="Rahul Sharma" />
          </div>
          <div class="field">
            <label>Username</label>
            <input class="input" type="text" name="username" id="reg-username" required minlength="3" maxlength="24" placeholder="rahul" />
            <div id="username-status" style="font-size:0.8rem;margin-top:4px;color:var(--cx-text-muted)"></div>
          </div>
          <div class="field">
            <label>Mobile Number (Optional)</label>
            <input class="input" type="tel" name="phoneNumber" placeholder="+91 98765 43210" />
          </div>
          <button class="btn btn-primary btn-block" type="submit">Claim ChatMail & Enter ChatX</button>
        </form>
      `;
    }

    const currentServerUrl = getServerBaseUrl();
    const showServerBox = isPackagedAppShell();

    root.innerHTML = `
      <div class="auth-shell">
        <div class="auth-card">
          <div class="auth-brand">
            <img src="/icons/chatx-logo.svg" alt="ChatX" width="46" height="46" />
            <div>
              <h1>ChatX</h1>
              <p>Fast, secure messaging, status, groups & calls</p>
            </div>
          </div>
          ${noticeHtml}
          ${bodyHtml}
          <div style="margin-top:16px;padding-top:14px;border-top:1px solid var(--cx-border);display:flex;flex-direction:column;gap:8px">
            ${
              !window.ChatXNative
                ? `
              <div style="background:rgba(21,101,192,0.08);border:1px solid var(--cx-border);border-radius:14px;padding:12px">
                <div style="font-weight:700;font-size:0.92rem;color:var(--cx-blue);margin-bottom:4px">ChatX Real Android App (v${esc(cfg?.appDownload?.version || '1.1.0')})</div>
                <div style="font-size:0.78rem;color:var(--cx-text-muted);margin-bottom:8px">
                  Supports Android 9–16 · Firebase SDK, ML Kit QR, Audio/Video Calls, Stories &amp; Phone Internal Storage
                </div>
                <a class="btn btn-primary btn-sm btn-block" id="btn-download-apk" href="${esc(resolveApiUrl(cfg?.appDownload?.androidApkUrl || '/downloads/ChatX-Android.apk'))}" download="ChatX-Android-v${esc(cfg?.appDownload?.version || '1.1.0')}.apk" style="text-decoration:none">
                  ⬇ Download ChatX APK${cfg?.appDownload?.sizeBytes ? ` (${(cfg.appDownload.sizeBytes / (1024 * 1024)).toFixed(1)} MB)` : ''}
                </a>
              </div>
            `
                : ''
            }
            ${
              window.chatxDeferredInstallPrompt
                ? `<button class="btn btn-secondary btn-sm btn-block" id="btn-install-pwa" type="button">Install ChatX Web App</button>`
                : ''
            }
            <button class="btn btn-ghost btn-sm" id="btn-toggle-server-cfg" type="button" style="font-size:0.8rem">
              ${currentServerUrl ? `Server: ${esc(currentServerUrl)}` : 'Configure App Server URL'}
            </button>
            <form id="server-url-form" class="${showServerBox ? '' : 'hidden'}" style="display:flex;gap:6px">
              <input class="input" type="url" name="serverUrl" placeholder="https://chatx-kohl.vercel.app" value="${esc(currentServerUrl)}" style="font-size:0.82rem;padding:8px 10px" />
              <button class="btn btn-secondary btn-sm" type="submit">Connect</button>
            </form>
          </div>
        </div>
      </div>
    `;

    bindEvents();
  }

  function bindEvents() {
    root.querySelector('#btn-toggle-server-cfg')?.addEventListener('click', () => {
      root.querySelector('#server-url-form')?.classList.toggle('hidden');
    });

    root.querySelector('#server-url-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const val = new FormData(e.target).get('serverUrl');
      const saved = setServerBaseUrl(String(val || ''));
      try {
        const pubCfg = await apiRequest('/api/public-config', {}, { auth: false });
        store.patch({ publicConfig: pubCfg }, 'config');
        authClient.setPublicConfig(pubCfg);
        showToast(`Connected to ${saved || location.origin}`, 'success');
        draw();
      } catch (err) {
        showToast(`Cannot reach ${saved || 'server'}: ${err.message}`, 'error');
      }
    });

    root.querySelector('#btn-install-pwa')?.addEventListener('click', async () => {
      const promptEvt = window.chatxDeferredInstallPrompt;
      if (!promptEvt) return;
      promptEvt.prompt();
      await promptEvt.userChoice.catch(() => {});
      window.chatxDeferredInstallPrompt = null;
      draw();
    });

    root.querySelectorAll('[data-goto]').forEach((btn) => {
      btn.addEventListener('click', () => {
        mode = btn.getAttribute('data-goto');
        draw();
      });
    });

    const unameInput = root.querySelector('#reg-username');
    const unameStatus = root.querySelector('#username-status');
    if (unameInput && unameStatus) {
      unameInput.addEventListener('input', () => {
        clearTimeout(usernameTimer);
        const val = unameInput.value.trim().toLowerCase();
        if (!val) {
          unameStatus.textContent = 'Your ChatMail will appear as username@chatx';
          unameStatus.style.color = 'var(--cx-text-muted)';
          return;
        }
        usernameTimer = setTimeout(async () => {
          try {
            const res = await apiRequest(
              `/api/identity/check-username?username=${encodeURIComponent(val)}`,
              {},
              { auth: false },
            );
            if (res.available) {
              unameStatus.textContent = `Available: ${res.chatmail}`;
              unameStatus.style.color = 'var(--cx-green)';
            } else {
              unameStatus.textContent = `${res.chatmail} is already taken or reserved`;
              unameStatus.style.color = 'var(--cx-red)';
            }
          } catch (err) {
            unameStatus.textContent = err.message;
            unameStatus.style.color = 'var(--cx-red)';
          }
        }, 250);
      });
    }

    root.querySelector('#login-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        const s = await authClient.signIn(fd.get('email'), fd.get('password'));
        if (!s.emailVerified) {
          mode = 'verify';
          draw();
          return;
        }
        await onAuthenticated();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    root.querySelector('#register-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const email = String(fd.get('email'));
      const password = String(fd.get('password'));
      const username = String(fd.get('username'));
      const displayName = String(fd.get('displayName'));
      const phoneNumber = String(fd.get('phoneNumber') || '');

      try {
        // Validate availability before creating auth user
        const avail = await apiRequest(
          `/api/identity/check-username?username=${encodeURIComponent(username)}`,
          {},
          { auth: false },
        );
        if (!avail.available) {
          showToast(`Username "${username}" is unavailable.`, 'error');
          return;
        }

        const res = await authClient.signUp(email, password);
        devVerificationCode = res.devVerificationCode || '';
        await apiRequest('/api/auth/register', {
          method: 'POST',
          json: { username, displayName, phoneNumber },
        });
        showToast('Account created! Please verify your email address.', 'success');
        mode = 'verify';
        draw();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    root.querySelector('#onboard-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        await apiRequest('/api/auth/register', {
          method: 'POST',
          json: {
            username: fd.get('username'),
            displayName: fd.get('displayName'),
            phoneNumber: fd.get('phoneNumber'),
          },
        });
        await onAuthenticated();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    root.querySelector('#forgot-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        const res = await authClient.sendPasswordReset(fd.get('email'));
        if (res.devResetCode) devResetCode = res.devResetCode;
        showToast('Password reset instructions sent if an account exists.', 'success');
        draw();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    root.querySelector('#reset-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        await authClient.confirmPasswordReset(fd.get('oobCode'), fd.get('newPassword'));
        showToast('Password reset successful! You can now sign in.', 'success');
        mode = 'login';
        draw();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    root.querySelector('#dev-verify-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        await authClient.confirmDevEmailVerification(fd.get('oobCode'));
        showToast('Email verified! Welcome to ChatX.', 'success');
        await onAuthenticated();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    root.querySelector('#btn-check-verified')?.addEventListener('click', async () => {
      try {
        const updated = await authClient.reloadAccountStatus();
        if (updated?.emailVerified) {
          showToast('Email verified!', 'success');
          await onAuthenticated();
        } else {
          showToast('Email is not verified yet. Please click the verification link sent to your inbox.', 'error');
        }
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    root.querySelector('#btn-resend-verify')?.addEventListener('click', async () => {
      try {
        const r = await authClient.sendEmailVerification();
        if (r.devOobCode) devVerificationCode = r.devOobCode;
        showToast('Verification email resent.', 'success');
        draw();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    root.querySelector('#btn-verify-logout')?.addEventListener('click', async () => {
      authClient.signOutLocal();
      mode = 'login';
      draw();
    });
  }

  draw();
}
