import { randomBytes, createHash } from 'node:crypto';
import { roomMode, safeText } from '../protocol.mjs';
import { gameOrigin } from '../hosted-client.mjs';

const random = () => randomBytes(32).toString('hex');
const hash = value => createHash('sha256').update(value).digest('hex');
const invalid = () => Object.assign(new Error('Sign in with your LLP login and PIN.'), { status: 401 });
const closed = () => Object.assign(new Error('Your teacher has closed this game.'), { status: 403 });
const busy = () => Object.assign(new Error('Please wait a minute and try again.'), { status: 429 });
const unavailable = () => Object.assign(new Error('LLP is unavailable. Please try again.'), { status: 503 });
export const nativePaths = ['/api/llp/login', '/api/llp/renew', '/api/llp/logout'];

export function llpRequest(endpoint) {
  const url = new URL(endpoint);
  if (url.origin !== 'https://script.google.com' || !/^\/macros\/s\/[\w-]+\/exec$/.test(url.pathname) ||
      url.search || url.hash || url.username || url.password) throw Error('Invalid LLP endpoint');
  return async (action, args) => {
    const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, ...args }), signal: AbortSignal.timeout(35000) });
    if (!response.ok) throw unavailable();
    const data = await response.json();
    if (data?.ok !== true) {
      if (data?.code === 'RATE_LIMITED') throw busy();
      if (data?.retryable || data?.code === 'BACKEND_UNAVAILABLE') throw unavailable();
      throw invalid();
    }
    return data;
  };
}

function identity(reply) {
  const {student} = reply;
  if (student?.active !== true || reply.mustChangePin !== false || !student.studentId || !student.loginName ||
      safeText(student.studentId,96) !== student.studentId || safeText(student.loginName) !== student.loginName ||
      student.studentId === 'supermrkirby-test-player' || student.loginName === 'SUPERMRKIRBY') throw invalid();
  return { studentId:student.studentId, displayName:student.loginName, testerAuthorized:false };
}

// Only opaque, room-bound handles reach the browser. The tab key alone cannot
// renew a lease. Both it and the host-only HttpOnly cookie must match.
export function createLlpLaunch({call, clock=Date.now, origin=gameOrigin}) {
  const records = new Map(), grants = new Map(), attempts = new Map();
  let inFlight = 0;
  const active = r => r && r.expires > clock() && records.get(r.key) === r;
  const revoke = r => { records.delete(r.key); grants.delete(r.grant); };
  function cleanup() {
    for (const r of records.values()) if (!active(r)) revoke(r);
    for (const [key,g] of grants) if (g.until <= clock()) grants.delete(key);
    for (const [k,v] of attempts) if (v.until <= clock()) attempts.delete(k);
  }
  function limit(key, count) {
    const v = attempts.get(key) || { n:0, until:clock()+60000 };
    if (++v.n > count) throw busy();
    attempts.set(key,v);
  }
  async function authorize(sessionToken) {
    const {games} = await call('eduGetGameRegistry',{sessionToken});
    if (!Array.isArray(games)) throw unavailable();
    // Preserve the existing launcher gate until a separate teacher row exists.
    const id = games.some(g => g.gameId === 'moshroids') ? 'moshroids' : 'snake';
    const rows = games.filter(g => g.gameId === id);
    if (rows.length !== 1 || rows[0].enabled !== true) throw closed();
  }
  function issue(r) {
    if (!active(r)) throw invalid();
    grants.delete(r.grant);
    const accessToken = 'ml1_' + random();
    r.grant = hash(accessToken);
    const until = Math.min(clock()+60000,r.expires);
    grants.set(r.grant,{r,until});
    return {ok:true, audience:'moshroids', roomId:r.roomId, accessToken, expiresAt:new Date(until).toISOString()};
  }
  function consume({accessToken,roomId,origin:sender}) {
    const key=hash(accessToken), g=grants.get(key);
    if (sender !== origin || !g || g.until <= clock() || g.r.roomId !== roomId || !active(g.r)) throw invalid();
    grants.delete(key);
    return {...g.r.identity, valid:()=>Boolean(active(g.r))};
  }
  async function request(path, body, cookie, sender) {
    cleanup();
    if (sender !== origin || !nativePaths.includes(path) || !roomMode(body?.roomId)) throw invalid();
    const {roomId}=body;
    const login = path === nativePaths[0];
    if (Object.keys(body).sort().join() !== (login?'loginName,pin,roomId':'roomId,tab')) throw invalid();
    const prior = /(?:^|;\s*)__Host-mosh=([0-9a-f]{64})(?:;|$)/.exec(cookie || '')?.[1];
    const record = prior && records.get(hash(prior));
    const cookieFor = (v,n) => '__Host-mosh='+v+'; Path=/; Max-Age='+n+'; Secure; HttpOnly; SameSite=Strict';
    if (login) {
      const {loginName,pin}=body;
      if (typeof loginName !== 'string' || !loginName.trim() || loginName.length > 100 ||
          typeof pin !== 'string' || !/^\d{4}$/.test(pin)) throw invalid();
      limit('all',100);
      limit(hash(loginName.trim().toLowerCase()),6);
      if (records.size>=512 || inFlight>=30) throw busy();
      inFlight++;
      try {
        const reply=await call('studentLogin',{loginName:loginName.trim(),pin});
        const student=identity(reply);
        if (typeof reply.sessionToken!=='string' || !reply.sessionToken) throw invalid();
        await authorize(reply.sessionToken);
        if (record) revoke(record);
        const id=random(), tab=random();
        const r={key:hash(id),tab:hash(tab),roomId,sessionToken:reply.sessionToken,identity:student,expires:clock()+3600000};
        records.set(r.key,r);
        return {body:{...issue(r),tab},cookie:cookieFor(id,3600)};
      } finally {inFlight--;}
    }
    if (!active(record) || record.roomId!==roomId || typeof body.tab!=='string' || hash(body.tab)!==record.tab) throw invalid();
    if (path === nativePaths[2]) {
      revoke(record);
      return {body:{ok:true},cookie:cookieFor('',0)};
    }
    if (record.pending) throw busy();
    limit(record.key,10);
    record.pending=true;
    try {
      const student=identity(await call('getStudentSession',{sessionToken:record.sessionToken}));
      if (student.studentId!==record.identity.studentId) throw invalid();
      await authorize(record.sessionToken);
      record.identity=student;
      return {body:issue(record)};
    } catch(error) {
      if ([401,403].includes(error.status)) revoke(record);
      throw error;
    } finally {record.pending=false;}
  }
  return {request,consume,cleanup,origin};
}
