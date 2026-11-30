import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync, renameSync, readdirSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

// A round is the shared field epoch. Reconnects retain the pilot's total.
export class RoundScores {
  constructor(save) { this.save = save; this.points = new Map(); }
  award(now, pilot, points, checkpoint) {
    const epoch = Math.floor(now / 1800000);
    if (this.epoch !== epoch) { this.epoch = epoch; this.points.clear(); }
    this.points.set(pilot, (this.points.get(pilot) || 0) + points);
    if (checkpoint && this.save) this.save([...this.points], checkpoint);
  }
}

export function checkpointWriter(directory, endpoint, token) {
  mkdirSync(directory, { recursive: true });
  let busy = false;
  async function flush() {
    if (busy) return;
    busy = true;
    try {
      for (const name of readdirSync(directory).filter(n => n.endsWith('.json'))) {
        const file = join(directory, name);
        const payload = JSON.parse(readFileSync(file, 'utf8'));
        const response = await fetch(endpoint, { method: 'POST', signal: AbortSignal.timeout(60000),
          body: JSON.stringify({ action: 'saveMoshCheckpoint', token, ...payload }) });
        if (!response.ok || !(await response.json()).ok) throw new Error('checkpoint declined');
        unlinkSync(file);
      }
    } catch { console.warn('MOSHROIDS leaderboard delivery pending'); }
    finally { busy = false; }
  }
  setInterval(flush, 30000).unref();
  return (scores, reason) => {
    const id = randomUUID();
    const file = join(directory, id);
    writeFileSync(file + '.tmp', JSON.stringify({ id, reason, scores }), { mode: 0o600 });
    renameSync(file + '.tmp', file + '.json');
    void flush();
  };
}
