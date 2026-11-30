import test from 'node:test';
import assert from 'node:assert/strict';
import { Match } from '../src/match.mjs';
import { MR_K_MAX_HEALTH } from '../../src/mrKRules.js';

test('field clear and boss checkpoint reward authenticated contributors once', () => {
  const saves = [];
  const now = 1800100;
  const match = new Match('classroom', { clock: () => now,
    saveCheckpoint: (scores, reason) => saves.push({ scores: Object.fromEntries(scores), reason }) });
  const shared = match.shared;
  const rocks = shared.missiles.field.at(now).filter(r => r.size);
  assert.ok(rocks.length);
  let sum = 0;
  for (const rock of rocks) {
    assert.equal(shared.apply({ id: 'a' }, 'asteroidClaim', { id: rock.id }), true);
    assert.equal(shared.apply({ id: 'a' }, 'asteroidClaim', { id: rock.id }), false);
    sum += rock.points;
  }
  assert.deepEqual(saves, [{ scores: { a: sum }, reason: 'field-clear' }]);
  const id = shared.currentMrK(now).id;
  for (let n = 0; n < MR_K_MAX_HEALTH; n += 40)
    shared.apply({ id: 'b' }, 'mrkHit', { id, count: Math.min(40, MR_K_MAX_HEALTH-n), batchId: 'testbatch' + n });
  assert.deepEqual(saves[1], { scores: { a: sum, b: 1000 }, reason: 'mr-kirby' });
  assert.equal(saves.length, 2);
});
