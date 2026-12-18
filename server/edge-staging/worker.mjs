// Transport-only edge. Classroom identity and all game state remain on KNAS.
import { verifyBridge } from './verify-bridge.mjs';
import { clientFile } from '../src/client-paths.mjs';
const LEGACY_ORIGIN = 'https://mrjkirby.github.io';
import { gameOrigin as GAME_ORIGIN } from '../src/hosted-client.mjs';

function deny(status, text) {
  return new Response(text, { status, headers: { 'cache-control': 'no-store' } });
}

async function readBoundedBody(body, limit) {
  if (!body) return '';
  const reader = body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new Error('Request body too large.');
    }
    chunks.push(value);
  }
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(result);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const hosted = env.MOSHROIDS_SERVE_CLIENT === 'true' && url.origin === GAME_ORIGIN;
    const allowedOrigin = hosted && request.headers.get('Origin') === GAME_ORIGIN
      ? GAME_ORIGIN : LEGACY_ORIGIN;
    if (hosted && !url.search && clientFile(url.pathname)) {
      if (request.method !== 'GET' || request.headers.has('Upgrade')) return deny(405, 'Method not allowed');
      try {
        const response = await env.MOSHROIDS_AUTH_STAGING.fetch(new Request(
          'http://moshroids-realtime:8794' + url.pathname, { redirect: 'manual' },
        ));
        return studentReturn(response);
      } catch {
        return deny(502, 'MOSHROIDS staging origin unavailable');
      }
    }
    if (hosted && !url.search && ['/api/llp/login','/api/llp/renew','/api/llp/logout'].includes(url.pathname)) {
      if (request.method !== 'POST' || request.headers.get('Origin') !== GAME_ORIGIN ||
          request.headers.has('Authorization') || request.headers.has('Upgrade')) return deny(403,'Forbidden');
      if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') || '')) return deny(415,'JSON required');
      const headers = new Headers({Origin:GAME_ORIGIN, 'content-type':'application/json'});
      const cookie = /(?:^|;\s*)(__Host-mosh=[0-9a-f]{64})(?:;|$)/.exec(request.headers.get('cookie') || '');
      if (cookie) headers.set('Cookie',cookie[1]);
      try {
        const body = await readBoundedBody(request.body,2048);
        return await env.MOSHROIDS_AUTH_STAGING.fetch(new Request('http://moshroids-realtime:8794'+url.pathname,
          {method:'POST', headers, body, redirect:'manual'}));
      } catch (error) {
        return deny(error.message === 'Request body too large.' ? 413 : 502,'Sign-in unavailable');
      }
    }
    if (!url.search && url.pathname === '/verify') return verifyBridge(request, env);
    if (url.search || !['/health', '/ws', '/api/launch/redeem'].includes(url.pathname)) return deny(404, 'Not found');
    if (url.pathname === '/api/launch/redeem') {
      const origin = request.headers.get('Origin');
      if (origin !== allowedOrigin || request.headers.has('Cookie') ||
          request.headers.has('Authorization')) return deny(403, 'Forbidden');
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: {
          'access-control-allow-origin': allowedOrigin,
          'access-control-allow-methods': 'POST',
          'access-control-allow-headers': 'content-type',
          'access-control-max-age': '600',
          'cache-control': 'no-store',
          vary: 'Origin',
        } });
      }
      if (request.method !== 'POST') return deny(405, 'Method not allowed');
      if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') || '')) {
        return deny(415, 'JSON required');
      }
      try {
        const body = await readBoundedBody(request.body, 2048);
        if (!body) return deny(400, 'Invalid request');
        const headers = new Headers({ 'Content-Type': 'application/json', Origin: allowedOrigin });
        return await env.MOSHROIDS_AUTH_STAGING.fetch(new Request(
          'http://moshroids-realtime:8794/api/launch/redeem',
          { method: 'POST', headers, body, redirect: 'manual' },
        ));
      } catch (error) {
        if (error?.message === 'Request body too large.') return deny(413, 'Request too large');
        return deny(502, 'MOSHROIDS staging origin unavailable');
      }
    }
    if (request.method !== 'GET') return deny(405, 'Method not allowed');
    const origin = request.headers.get('Origin');
    if (origin && origin !== allowedOrigin) return deny(403, 'Forbidden');
    if (url.pathname === '/ws') {
      if (origin !== allowedOrigin) return deny(403, 'Forbidden');
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return deny(426, 'WebSocket required');
    } else if (request.headers.has('Upgrade')) return deny(400, 'Invalid upgrade');

    // Never accept a user-supplied target or forward browser credentials to KNAS.
    const headers = new Headers();
    for (const name of ['Origin', 'Upgrade', 'Connection', 'Sec-WebSocket-Key', 'Sec-WebSocket-Version']) {
      const value = request.headers.get(name);
      if (value !== null) headers.set(name, value);
    }
    try {
      if (url.pathname === '/ws') {
        return await env.MOSHROIDS_AUTH_STAGING.fetch(new Request('http://moshroids-realtime:8794/ws', {
          method: 'GET', headers, redirect: 'manual',
        }));
      }
      return await env.MOSHROIDS_AUTH_STAGING.fetch(new Request('http://moshroids-realtime:8794/health', {
        method: 'GET', headers, redirect: 'manual',
      }));
    } catch {
      // No internal network details, tokens, request bodies, or exception logs.
      return deny(502, 'MOSHROIDS staging origin unavailable');
    }
  },
};

// Keep active rooms running while older KNAS HTML still has the previous Back link.
async function studentReturn(response) {
  if (response.status !== 200 || !/^text\/html\b/i.test(response.headers.get('content-type') || '')) return response;
  const html = (await response.text()).replaceAll(
    'href="https://l2stu6.mr-kirby.chatgpt.site/#games"',
    'href="https://llp-student.mrjkirby.workers.dev/#games"'
  );
  const headers = new Headers(response.headers);
  for (const name of ['content-length','content-encoding','etag']) headers.delete(name);
  headers.set('cache-control','no-store');
  return new Response(html, { headers });
}
