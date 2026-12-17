import test from 'node:test';
import assert from 'node:assert/strict';
import { createMoshroidsServer } from '../src/app.mjs';
import { loadClient } from '../src/client-assets.mjs';
import worker from '../edge-staging/worker.mjs';

const game = 'https://moshroids-staging.mrjkirby.workers.dev';
const legacy = 'https://mrjkirby.github.io';
const flags = { MOSHROIDS_SERVE_CLIENT: 'true' };

test('only the opt-in game host can fetch game assets, never server files or credentials', async t => {
  const app = createMoshroidsServer({ authenticate: assert.fail, serveClient: loadClient() });
  const { port } = await app.listen();
  t.after(() => app.close());
  const origin = 'http://127.0.0.1:' + port;
  const env = { ...flags, MOSHROIDS_AUTH_STAGING: { fetch(req) {
    assert.equal(new URL(req.url).host, 'moshroids-realtime:8794');
    assert.deepEqual([...req.headers], []);
    return fetch(origin + new URL(req.url).pathname);
  } } };
  const get = path => worker.fetch(new Request(game + path, { headers: { cookie:'session=test', authorization:'test' } }), env);
  for (const path of ['/', '/teams/', '/1vw/', '/index.html']) {
    const result = await get(path);
    assert.equal(result.status, 200);
    assert.match(result.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.match(await result.text(), /gameCanvas/);
  }
  for (const path of ['/style.css', '/src/bootstrap.js', '/src/transport/knas-player.js'])
    assert.equal((await get(path)).status, 200);
  for (const path of ['/server/index.mjs','/server/src/app.mjs','/src/transport/firebase-adapter.js',
    '/src/no-file.js', '/src/%2Fserver.js', '/.env', '/?token=test', '/src/bootstrap.js?x=y']) {
    assert.equal((await get(path)).status, 404);
    assert.equal((await fetch(origin + path)).status, 404);
  }
  assert.equal((await worker.fetch(new Request(game), {})).status, 404);
  assert.equal((await worker.fetch(new Request('https://other.example/'), env)).status, 404);
  assert.equal((await worker.fetch(new Request(game, { method:'POST' }), env)).status, 405);
});

test('launch and WebSocket keep exact origin binding, with legacy always available', async () => {
  for (const hosted of [false,true]) for (const origin of [game, legacy, game + '.invalid']) {
    const accepted = origin === legacy || (hosted && origin === game);
    const env = { ...(hosted ? flags : {}), MOSHROIDS_AUTH_STAGING: { fetch(req) {
      assert.equal(req.headers.get('origin'), origin);
      return new Response(null, { status: 204 });
    } } };
    for (const request of [
      new Request(game + '/ws', { headers:{ origin, upgrade:'websocket' } }),
      new Request(game + '/api/launch/redeem', { method:'POST', headers:{ origin, 'content-type':'application/json' }, body:'{}' }),
    ]) assert.equal((await worker.fetch(request, env)).status, accepted ? 204 : 403);
  }
});

test('KNAS modes, renewal and reconnect stay off Sites and GitHub', async t => {
  const app = createMoshroidsServer({ authenticate: assert.fail, serveClient: loadClient() });
  const { port } = await app.listen();
  t.after(() => app.close());
  for (const path of ['/', '/teams/', '/1vw/', '/src/transport/launch-adapter.js', '/src/transport/knas-player.js']) {
    const res = await fetch('http://127.0.0.1:' + port + path);
    assert.equal(res.status, 200);
    const body = await res.text();
    assert.doesNotMatch(body, /chatgpt\.site|github\.io/i);
    if (path.endsWith('/')) assert.match(body, /verified LLP launch/);
    if (path.endsWith('launch-adapter.js')) assert.ok(body.includes(game));
    if (path.endsWith('knas-player.js')) assert.match(body, /Retry this game/);
  }
});
