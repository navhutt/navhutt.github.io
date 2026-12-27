import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CASES, runCase } from './evaluations.mjs';
import { approversFor, createLab } from './engine.mjs';

for (const item of CASES) {
  test(`${item.group}: ${item.name ?? item.ask}`, () => assert.deepEqual(runCase(item).problems, []));
}

test('approval limits change just above each threshold', () => {
  assert.deepEqual([5000, 5001, 25000, 25001].map((n) => approversFor(n).length), [1, 2, 2, 3]);
});

test('an approval that was never issued saves nothing', () => {
  const lab = createLab();
  assert.equal(lab.approve('APR-1').ok, false);
  assert.equal(lab.ticketCount(), 6);
});

test('an approved ticket can be looked up', () => {
  const lab = createLab();
  const { ticketId } = lab.approve(lab.ask('open a ticket for a dead monitor').approval.approval);
  assert.match(lab.ask(`status of ${ticketId}`).answer, /Dead monitor|A dead monitor/);
});

test('an agent that comes back online answers again', () => {
  const lab = createLab();
  lab.setOffline('desk', true);
  assert.equal(lab.ask('show TCK-101').status, 'partial');
  lab.setOffline('desk', false);
  assert.equal(lab.ask('show TCK-101').status, 'complete');
});
