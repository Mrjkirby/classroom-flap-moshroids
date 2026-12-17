import { readFileSync, readdirSync } from 'node:fs';
import { extname } from 'node:path';
import { hostedSource } from './hosted-client.mjs';
import { clientFile } from './client-paths.mjs';

const root = new URL('../../', import.meta.url);
const types = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css' };

// Snapshot the build once. Never resolve a request path against the filesystem.
export function loadClient({ native = false } = {}) {
  const files = ['index.html', 'teams/index.html', '1vw/index.html', 'style.css'];
  for (const dir of ['src/', 'src/gauntlet/', 'src/teams/', 'src/transport/']) {
    for (const file of readdirSync(new URL(dir, root), { withFileTypes: true })) {
      if (file.isFile() && clientFile('/' + dir + file.name)) files.push(dir + file.name);
    }
  }
  const assets = new Map(files.map(file => [file, hostedSource(file, readFileSync(new URL(file, root), 'utf8'), native)]));
  return (request, response) => {
    if (request.method !== 'GET' || request.headers.upgrade) return false;
    const file = clientFile(request.url);
    if (!assets.has(file)) return false;
    response.writeHead(200, {
      'content-type': types[extname(file)] + '; charset=utf-8',
      'cache-control': 'no-cache',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; connect-src 'self' wss://moshroids-staging.mrjkirby.workers.dev; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    });
    response.end(assets.get(file));
    return true;
  };
}
