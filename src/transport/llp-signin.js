// KNAS-only entry. Load the game after LLP accepts the account, so game key
// handlers never see the PIN. The game receives only one-use launch grants.
import { ROOM_ID } from '../gameMode.js';

const entry = document.getElementById('llpEntry');
const status = document.getElementById('pilotLoginStatus');
const key = 'moshroids.llp.' + ROOM_ID;
const sessionKey = 'moshroids.game-session.' + ROOM_ID;
const modes = [['/', 'Classic'], ['/teams/', 'Teams'], ['/1vw/', '1 vs World']];
let tab;
function clearLocal() {
  try { sessionStorage.removeItem(key); sessionStorage.removeItem(sessionKey); } catch {}
}
async function post(action, fields) {
  const response = await fetch('/api/llp/' + action, {
    method:'POST', credentials:'same-origin', redirect:'error', cache:'no-store',
    headers:{'content-type':'application/json'}, signal:AbortSignal.timeout(80000),
    body:JSON.stringify({roomId:ROOM_ID, ...fields}),
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error(result.error || 'Sign-in unavailable.');
  return result;
}
async function play(first) {
  entry.textContent = 'Connecting to the arena…';
  const requestLaunch = async room => {
    if (room !== ROOM_ID) throw new Error('Wrong arena.');
    if (first) { const grant = first; first = null; return grant; }
    return post('renew',{tab});
  };
  requestLaunch.hasNewLaunch = true;
  globalThis.MOSHROIDS_TRANSPORT_CONFIG = Object.freeze({provider:'knas',requestLaunch});
  const exit = document.createElement('button');
  exit.id = 'llpExit';
  exit.textContent = 'Sign out';
  exit.onclick = async () => {
    exit.disabled = true;
    clearLocal();
    try {
      (await import('./knas-store.js')).disconnect();
      await post('logout',{tab});
    } finally { clearLocal(); location.replace(location.pathname); }
  };
  document.querySelector('.topbar-tools').append(exit);
  const retry = document.createElement('button');
  retry.className = 'llp-retry';
  retry.textContent = 'Back to sign-in';
  retry.onclick = exit.onclick;
  entry.append(retry);
  await import('../game.js');
}
function signIn(message = '') {
  entry.innerHTML = `
    <nav aria-label="Game mode"></nav>
    <form id="llpSignIn" method="post" autocomplete="off">
      <label>LLP login<input name="loginName" maxlength="100" required autocomplete="off" autocapitalize="none" spellcheck="false"></label>
      <label>4-digit PIN<input name="pin" type="password" inputmode="numeric" maxlength="4" pattern="[0-9]{4}" required autocomplete="off"></label>
      <button type="submit">Sign in and play</button>
    </form>`;
  const form = entry.querySelector('form');
  for (const [path,name] of modes) {
    const link = document.createElement('a');
    link.href = path;
    link.textContent = name;
    if (location.pathname.replace(/index\.html$/,'') === path) link.setAttribute('aria-current','page');
    entry.querySelector('nav').append(link);
  }
  status.textContent = message;
  form.onsubmit = async event => {
    event.preventDefault();
    const button = form.querySelector('button');
    if (button.disabled) return;
    button.disabled = true;
    status.textContent = 'Checking your LLP account…';
    let result;
    try {
      const pending = post('login',Object.fromEntries(new FormData(form)));
      form.elements.pin.value = '';
      result = await pending;
    } catch (error) {
      status.textContent = error.name === 'Error' ? error.message : 'Could not reach LLP. Please try again.';
      button.disabled = false;
      form.elements.pin.focus();
      return;
    }
    form.reset();
    clearLocal();
    tab = result.tab;
    delete result.tab;
    try { sessionStorage.setItem(key,tab); } catch {}
    await play(result);
  };
}
if (location.hash || location.search) history.replaceState(null,'',location.pathname);
addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
try { if (performance.getEntriesByType('navigation')[0]?.type === 'reload') tab = sessionStorage.getItem(key); } catch {}
if (tab) {
  const grant = await post('renew',{tab}).catch(() => null);
  if (grant) await play(grant);
  else { clearLocal(); signIn('Please sign in again.'); }
} else { clearLocal(); signIn(); }
