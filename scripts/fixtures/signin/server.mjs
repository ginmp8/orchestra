// The sign-in fixture site of scripts/e2e-browser-signin.mjs (#1163): one-step, two-step (with and without navigation), one-time-code,
// cross-site, sign-up and formless pages. It records every submission: the rig's oracle for what the page REALLY received.
import http from 'node:http';

const page = (body) => `<!doctype html><html><head><meta charset="utf-8"><title>fixture</title></head><body>${body}</body></html>`;
const field = (label, attrs) => `<label>${label} <input ${attrs}></label><br>`;
const EMAIL = field('Email', 'name="email" type="email" autocomplete="username"');
const PASSWORD = field('Password', 'name="password" type="password" autocomplete="current-password"');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

const SPA = page(`<h1>Sign in</h1><div id="root">${field('Username', 'id="user" autocomplete="username"')}<button id="go" type="button">Next</button></div>
<script>
document.getElementById('go').onclick = () => {
  const user = document.getElementById('user').value;
  const root = document.getElementById('root');
  root.innerHTML = '<p>checking…</p>';
  setTimeout(() => {
    root.innerHTML = '<label>Password <input id="pass" type="password"></label><br><button id="in" type="button">Log in</button>';
    document.getElementById('in').onclick = async () => {
      const r = await fetch('/spa/login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ email: user, password: document.getElementById('pass').value, csrf: window.PLANT }) });
      if (r.ok) location.href = '/home?who=' + encodeURIComponent(user); else root.innerHTML = '<p>Wrong</p>';
    };
  }, 600);
};
</script>`);

/** `expect()` → `{username, password, otp}` the credentials accepted right now; `plant` a non-secret value every form posts along. */
export async function startSigninSite({ expect, plant }) {
  const log = [];
  const handle = (req, res) => {
    const url = new URL(req.url ?? '/', 'http://fixture');
    const host = String(req.headers.host ?? '');
    const send = (code, body, extra = {}) => { res.writeHead(code, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...extra }); res.end(body); };
    const hidden = `<input type="hidden" name="csrf" value="${esc(plant)}">`;
    const form = (action, inner, button, error = '') => page(`<h1>Sign in</h1>${error ? `<p>${error}</p>` : ''}<form method="post" action="${esc(action)}">${inner}${hidden}<button type="submit">${button}</button></form>`);
    const to = (location) => { res.writeHead(303, { location }); res.end(); };
    const creds = expect();
    const home = (who) => to(`/home?who=${encodeURIComponent(who)}`);
    if (req.method === 'GET') {
      if (url.pathname === '/one') return send(200, form('/one', EMAIL + PASSWORD, 'Sign in'));
      if (url.pathname === '/two') return send(200, form('/two/user', EMAIL, 'Next'));
      if (url.pathname === '/two/password') return send(200, form(`/two/pass?email=${encodeURIComponent(url.searchParams.get('email') ?? '')}`, PASSWORD, 'Log in'));
      if (url.pathname === '/spa') return send(200, SPA.replace('<script>', `<script>window.PLANT=${JSON.stringify(plant)};`));
      if (url.pathname === '/otp') return send(200, form('/otp', EMAIL + PASSWORD, 'Sign in'));
      if (url.pathname === '/otp/code') return send(200, form('/otp/code', field('Verification code', 'name="code" type="text" autocomplete="one-time-code" inputmode="numeric"'), 'Verify'));
      if (url.pathname === '/cross') return send(200, form(`/cross?to=${encodeURIComponent(url.searchParams.get('to') ?? '')}`, EMAIL, 'Next'));
      if (url.pathname === '/empty') return send(200, page('<h1>Nothing to sign in here</h1><input type="search" name="q" placeholder="Search">'));
      if (url.pathname === '/signup') return send(200, form('/signup', EMAIL + field('New password', 'name="p1" type="password" autocomplete="new-password"') + field('Again', 'name="p2" type="password" autocomplete="new-password"'), 'Create account'));
      // a sign-in form that shares its page with a registration form (first in the document), or with a second login form
      const login = `<form method="post" action="/one">${EMAIL}${PASSWORD}${hidden}<button type="submit">Log in</button></form>`;
      const register = `<form method="post" action="/join">${field('New e-mail', 'name="email" type="email" autocomplete="email"')}${field('New password', 'name="password" type="password" autocomplete="new-password"')}<button type="submit">Register</button></form>`;
      if (url.pathname === '/account') return send(200, page(`<h2>Register</h2>${register}<h2>Login</h2>${login}`));
      if (url.pathname === '/two-logins') return send(200, page(`<h2>Sign in</h2>${login}<h2>Sign in at the till</h2>${login}`));
      // no <form>: a header « Log in » and a social button come before the fields; only the button after them submits
      if (url.pathname === '/loose') return send(200, page(`<header><button type="button">Log in</button></header><button type="button">Continue with Google</button><div>${EMAIL}${PASSWORD}<button type="button">Show</button></div><button id="go" type="button">Sign in with email</button>
<script>document.getElementById('go').onclick = async () => {
  const [email, password] = [...document.querySelectorAll('input')].map((i) => i.value);
  const r = await fetch('/spa/login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ email, password, csrf: ${JSON.stringify(plant)} }) });
  if (r.ok) location.href = '/home?who=' + encodeURIComponent(email);
};</script>`));
      // the form's own button says « with email »; a social submit button stands before it
      if (url.pathname === '/email-first') return send(200, page(`<form method="post" action="/two/user">${field('Email', 'name="email" type="email"')}${hidden}<button type="submit" formaction="/social">Continue with Google</button><button type="submit">Continue with email</button></form>`));
      // a registration form with nothing that marks it, ABOVE the login form
      if (url.pathname === '/start') return send(200, page(`<form method="post" action="/join">${field('New e-mail', 'name="email" type="email"')}${field('Choose a password', 'name="password" type="password"')}<button type="submit">Get started</button></form><h2>Already a member?</h2>${login}`));
      // account settings: change the password, then another action that asks for it
      if (url.pathname === '/settings') return send(200, page(`<form method="post" action="/change">${field('Current', 'name="old" type="password" autocomplete="current-password"')}${field('New', 'name="p1" type="password"')}${field('Again', 'name="p2" type="password"')}<button type="submit">Change password</button></form><form method="post" action="/2fa-off">${PASSWORD}<button type="submit">Confirm</button></form>`));
      // account actions that ask for a password or an e-mail: not sign-ins
      if (url.pathname === '/delete') return send(200, form('/delete', PASSWORD, 'Delete account'));
      if (url.pathname === '/join') return send(200, form('/join', EMAIL + PASSWORD, 'Create account'));
      if (url.pathname === '/home') return send(200, page(`<h1 id="welcome">Welcome ${esc(url.searchParams.get('who') ?? '')}</h1><form method="post" action="/invite">${field('Invite a colleague', 'name="invite" type="email" autocomplete="email"')}<button type="submit">Invite</button></form>`));
      return send(404, page('not found'));
    }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString()));
      log.push({ t: Date.now(), host, path: url.pathname, body });
      const good = (email, password) => email === creds.username && password === creds.password;
      if (url.pathname === '/one') return good(body.email, body.password) ? home(body.email) : send(200, form('/one', EMAIL + PASSWORD, 'Sign in', 'Wrong email or password'));
      if (url.pathname === '/two/user') return to(`/two/password?email=${encodeURIComponent(body.email ?? '')}`);
      if (url.pathname === '/two/pass') return good(url.searchParams.get('email'), body.password) ? home(creds.username) : send(200, form('/two/pass', PASSWORD, 'Log in', 'Wrong password'));
      if (url.pathname === '/spa/login') { const ok = good(body.email, body.password); return send(ok ? 200 : 403, ok ? 'ok' : 'no'); }
      if (url.pathname === '/otp') return good(body.email, body.password) ? to('/otp/code') : send(200, form('/otp', EMAIL + PASSWORD, 'Sign in', 'Wrong'));
      if (url.pathname === '/otp/code') return body.code === creds.otp ? home(creds.username) : send(200, form('/otp/code', field('Verification code', 'name="code" autocomplete="one-time-code"'), 'Verify', 'Wrong code'));
      if (url.pathname === '/cross') return to(url.searchParams.get('to') ?? '/empty');
      return send(404, page('not found'));
    });
  };
  const a = http.createServer(handle);
  await new Promise((res, rej) => { a.once('error', rej); a.listen(0, '127.0.0.1', res); });
  const port = a.address().port;
  const b = http.createServer(handle); // `localhost` may resolve to ::1: the same site, the OTHER name
  await new Promise((res) => { b.once('error', () => res()); b.listen(port, '::1', res); });
  return { port, log, close: () => { a.close(); b.close(); a.closeAllConnections?.(); b.closeAllConnections?.(); } };
}
