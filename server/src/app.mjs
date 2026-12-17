import http from 'node:http';
import { acceptWebSocket } from './websocket.mjs';
import { parseMessage, roomMode, safeText } from './protocol.mjs';
import { MatchRegistry } from './match.mjs';
import { createGameSessions } from './auth/game-sessions.mjs';

function reject(socket, status, message) {
  socket.end(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\n\r\n`);
}

function json(response, status, body, origin) {
  const headers = { 'content-type': 'application/json', 'cache-control': 'no-store' };
  if (origin) {
    headers['access-control-allow-origin'] = origin;
    headers.vary = 'Origin';
  }
  response.writeHead(status, headers);
  response.end(JSON.stringify(body));
}

async function readJson(request, limit = 2048) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new Error('Request body too large.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function createMoshroidsServer({
  authenticate, saveCheckpoint, serveClient, llp,
  allowedOrigins = [],
  allowMissingOrigin = false,
  clock = () => Date.now(),
  log = () => {},
  ready = true,
} = {}) {
  if (typeof authenticate !== 'function') throw new Error('A server-side access-token verifier is required.');
  const registry = new MatchRegistry({ clock, log, saveCheckpoint });
  const sessions = createGameSessions({ clock });
  const allowed = new Set(allowedOrigins);
  const connections = new Set();
  const rawSockets = new Set();
  const server = http.createServer((request, response) => {
    if (request.url === '/health') {
      response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      return response.end(JSON.stringify({ ok: true, classroomReady: ready, serverNow: clock(), ...registry.status() }));
    }
    if (llp && request.url.startsWith('/api/llp/')) {
      const origin = request.headers.origin;
      if (request.method !== 'POST' || !allowed.has(origin) || origin !== llp.origin ||
          !/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] || ''))
        return json(response,403,{ok:false});
      void (async () => {
        try {
          const body = await readJson(request);
          const result = await llp.request(request.url, body, request.headers.cookie, origin);
          if (result.cookie) response.setHeader('set-cookie', result.cookie);
          json(response,200,result.body);
        } catch (error) {
          const expected = [401,403,429,503].includes(error.status);
          json(response,expected ? error.status : 503,{ok:false,
            error:expected ? error.message : 'LLP is unavailable. Please try again.'});
        }
      })();
      return;
    }
    if (request.url === '/api/launch/redeem') {
      const origin = request.headers.origin;
      const originAllowed = origin ? allowed.has(origin) : allowMissingOrigin;
      if (!originAllowed) {
        log('launch_redeem', { stage: 'origin', outcome: 'rejected', status: 403 });
        return json(response, 403, { ok: false });
      }
      if (request.method === 'OPTIONS') {
        log('launch_redeem', { stage: 'cors_preflight', outcome: 'accepted', status: 204 });
        response.writeHead(204, {
          'access-control-allow-origin': origin || '',
          'access-control-allow-methods': 'POST',
          'access-control-allow-headers': 'content-type',
          'access-control-max-age': '600',
          'cache-control': 'no-store',
          vary: 'Origin',
        });
        return response.end();
      }
      if (request.method !== 'POST') {
        log('launch_redeem', { stage: 'method', outcome: 'rejected', status: 405 });
        return json(response, 405, { ok: false }, origin);
      }
      if (!ready) {
        log('launch_redeem', { stage: 'service', outcome: 'not_ready', status: 503 });
        return json(response, 503, { ok: false }, origin);
      }
      if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] || '')) {
        log('launch_redeem', { stage: 'content_type', outcome: 'rejected', status: 415 });
        return json(response, 415, { ok: false }, origin);
      }
      void (async () => {
        try {
          const body = await readJson(request);
          if (!body || Object.keys(body).sort().join() !== 'roomId,token' ||
            typeof body.token !== 'string' || !/^ml1_[a-f0-9]{64}$/.test(body.token) ||
            !roomMode(body.roomId)) {
            log('launch_redeem', {
              stage: 'request_validation',
              outcome: 'rejected',
              grantPresent: typeof body?.token === 'string',
              status: 400,
            });
            return json(response, 400, { ok: false }, origin);
          }
          log('launch_redeem', { stage: 'issuer', outcome: 'attempted', grantPresent: true });
          const verify = llp && origin === llp.origin ? llp.consume : authenticate;
          const identity = await verify({ accessToken: body.token, roomId: body.roomId, origin });
          if (!identity?.studentId || !identity?.displayName) {
            log('launch_redeem', { stage: 'identity', outcome: 'unresolved', status: 401 });
            return json(response, 401, { ok: false }, origin);
          }
          log('launch_redeem', { stage: 'identity', outcome: 'resolved' });
          const session = sessions.create(identity, body.roomId, origin);
          log('launch_redeem', { stage: 'session', outcome: 'created', status: 200 });
          return json(response, 200, { ok: true, sessionToken: session.resumeToken,
            expiresAt: session.expiresAt, serverNow: clock() }, origin);
        } catch (error) {
          if (error?.message === 'Request body too large.') {
            log('launch_redeem', { stage: 'request_body', outcome: 'too_large', status: 413 });
            return json(response, 413, { ok: false }, origin);
          }
          if (error instanceof SyntaxError) {
            log('launch_redeem', { stage: 'request_body', outcome: 'invalid_json', status: 400 });
            return json(response, 400, { ok: false }, origin);
          }
          if (error?.message === 'MOSHROIDS identity service is unavailable.') {
            log('launch_redeem', { stage: 'issuer', outcome: 'unavailable', status: 503 });
            return json(response, 503, { ok: false }, origin);
          }
          log('launch_redeem', { stage: 'issuer', outcome: 'rejected', status: 401 });
          return json(response, 401, { ok: false }, origin);
        }
      })();
      return;
    }
    if (serveClient?.(request, response)) return;
    response.writeHead(404).end();
  });
  server.maxConnections = 256;
  server.on('connection', socket => {
    rawSockets.add(socket);
    socket.once('close', () => rawSockets.delete(socket));
  });
  server.on('upgrade', (request, socket, head) => {
    const origin = request.headers.origin;
    if (request.url !== '/ws') {
      log('websocket_auth', { stage: 'upgrade', outcome: 'rejected', status: 404 });
      return reject(socket, 404, 'Not Found');
    }
    if ((origin && !allowed.has(origin)) || (!origin && !allowMissingOrigin)) {
      log('websocket_auth', { stage: 'origin', outcome: 'rejected', status: 403 });
      return reject(socket, 403, 'Forbidden');
    }
    log('websocket_auth', { stage: 'upgrade', outcome: 'accepted' });
    let session = null;
    let match = null;
    let connection = null;
    let authenticating = false;
    let closed = false;
    let expiryTimer;
    let expiresAt = 0;
    const helloTimer = setTimeout(() => connection?.close(4003, 'Authentication timed out.'), 5_000);
    connection = acceptWebSocket(request, socket, head, {
      async onMessage(text) {
        // Upgrade head bytes may already contain hello. Let the transport finish
        // assigning connection before a synchronous reconnect/error response.
        await Promise.resolve();
        if (closed) return;
        const parsed = parseMessage(text);
        if (!parsed.ok) return connection.close(1007, parsed.error);
        const message = parsed.value;
        if (!session) {
          if (authenticating) return connection.close(4003, 'Authentication is already in progress.');
          const allowedFields = ['type', 'roomId', 'resumeToken'];
          if (message.type !== 'hello' || !roomMode(message.roomId) ||
            Object.keys(message).some(key => !allowedFields.includes(key)) ||
            typeof message.resumeToken !== 'string') {
            log('websocket_auth', { stage: 'hello', outcome: 'rejected', status: 4003 });
            return connection.close(4003, 'Authenticate before joining.');
          }
          authenticating = true;
          log('websocket_auth', { stage: 'resume', outcome: 'attempted' });
          try {
            const gameSession = sessions.resume(message.resumeToken, message.roomId, origin);
            const identity = gameSession.identity;
            if (identity.valid) connection.valid = identity.valid;
            const studentId = safeText(identity?.studentId, 96);
            const displayName = safeText(identity?.displayName, 32);
            if (!studentId || !displayName) return connection.close(4003, 'Authentication failed.');
            session = { studentId, displayName, testerAuthorized: identity.testerAuthorized === true };
            expiresAt = gameSession.expiresAt;
            expiryTimer = setTimeout(() => connection.close(4003, 'Game session expired.'), expiresAt - clock());
            match = registry.get(message.roomId);
            clearTimeout(helloTimer);
            connection.send({ type: 'authenticated', resumeToken: gameSession.resumeToken,
              expiresAt, serverNow: clock(), testerAuthorized: session.testerAuthorized });
            match.join(session, connection);
            log('websocket_auth', { stage: 'identity', outcome: 'resolved', roomId: message.roomId });
          } catch {
            log('websocket_auth', { stage: 'resume', outcome: 'rejected', status: 4003 });
            connection.close(4003, 'Authentication failed.');
          }
          return;
        }
        if (clock() >= expiresAt) return connection.close(4003, 'Game session expired.');
        match.receive(session.studentId, message);
      },
      onClose() {
        closed = true;
        clearTimeout(helloTimer);
        clearTimeout(expiryTimer);
        connections.delete(connection);
        if (session && match) {
          match.leave(session.studentId, connection);
          log('websocket_auth', { stage: 'left', outcome: 'closed', roomId: match.roomId });
        }
      },
    });
    connections.add(connection);
  });
  const cleanupTimer = setInterval(() => { registry.cleanup(); sessions.cleanup(); llp?.cleanup();
    for (const socket of connections) if (socket.valid && !socket.valid()) socket.close(4003, 'Sign in again.'); }, 5_000).unref();
  const missileTimer = setInterval(() => registry.tick(), 50).unref();
  return {
    server,
    registry,
    async listen(port = 0, host = '127.0.0.1') { await new Promise(resolve => server.listen(port, host, resolve)); return server.address(); },
    async close() {
      clearInterval(cleanupTimer);
      clearInterval(missileTimer);
      sessions.clear();
      for (const connection of connections) connection.close(1001, 'Server is stopping.');
      for (const socket of rawSockets) socket.destroy();
      await new Promise(resolve => server.close(resolve));
    },
  };
}
