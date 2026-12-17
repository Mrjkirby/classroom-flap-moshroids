import { createLlpLaunch, llpRequest } from './src/auth/llp-launch.mjs';
import { loadClient } from './src/client-assets.mjs';
import { createMoshroidsServer } from './src/app.mjs';
import { configuredAuthenticator } from './src/auth/config.mjs';

import { checkpointWriter } from './src/score-checkpoints.mjs';
import { readFileSync } from 'node:fs';

const scoreDirectory = process.env.MOSHROIDS_SCORE_DIRECTORY;
const llpEndpoint = 'https://script.google.com/macros/s/AKfycbypII1HIh8TRMpW3yC7AKkSRa9ayFr_uB20g4oMYa0ZPwvQ1B-yVCR_rAqTk6uzkVuF/exec';
const saveCheckpoint = scoreDirectory && checkpointWriter(scoreDirectory,
  llpEndpoint,
  readFileSync('/run/secrets/moshroids-score', 'utf8').trim());
const origins = (process.env.MOSHROIDS_ALLOWED_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean);
const port = Number(process.env.PORT || 8794);
const standby = process.env.MOSHROIDS_STANDBY === 'true';
const host = process.env.BIND_HOST || '127.0.0.1';

if (!origins.length) throw new Error('MOSHROIDS_ALLOWED_ORIGINS must list the exact HTTPS game origins before this service can start.');

const hosted = !standby && process.env.MOSHROIDS_SERVE_CLIENT === 'true';
const llp = hosted ? createLlpLaunch({call:llpRequest(llpEndpoint)}) : undefined;
if (hosted && !origins.includes(llp.origin)) throw Error('Missing KNAS game origin.');
const server = createMoshroidsServer({
  llp,
  saveCheckpoint,
  serveClient: hosted ? loadClient({native:true}) : undefined,
  allowedOrigins: origins,
  authenticate: standby ? async () => { throw new Error('Classroom issuer not configured.'); } : configuredAuthenticator(),
  ready: !standby,
  log: (event, detail) => console.info(`[moshroids] ${event}`, detail),
});

await server.listen(port, host);
console.info(`[moshroids] listening on ${host}:${port}; classroomReady=${!standby}`);
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, async () => { await server.close(); process.exit(0); });
