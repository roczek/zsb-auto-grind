'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createOperations, OperationError } = require('./operations');

test('operation tracking consumes late rejections and unblocks only after every original promise settles', async () => {
  const operations = createOperations({ stopped: () => false, timeoutMs: 5 });
  let finishFirst, rejectSecond;
  const first = operations.run('a', () => new Promise(resolve => { finishFirst = resolve; }));
  const second = operations.run('a', () => new Promise((_, reject) => { rejectSecond = reject; }));
  await Promise.all([assert.rejects(first, OperationError), assert.rejects(second, OperationError)]);
  assert.equal(operations.blocked('a'), true);
  finishFirst('synthetic');
  await new Promise(setImmediate);
  assert.equal(operations.blocked('a'), true);
  await assert.rejects(operations.run('a', () => assert.fail('must not dispatch')), /previous Hub/);
  assert.equal(await operations.run('b', () => 42), 42);
  rejectSecond(Error('synthetic late failure'));
  await new Promise(setImmediate);
  assert.equal(operations.blocked('a'), false);
  operations.stop();
});

test('operation wrapper preserves falsy rejections and cleans up synchronous errors', async () => {
  const operations = createOperations({ stopped: () => false });
  for (const reason of [undefined, null, false, 0, '']) {
    const outcome = await operations.run('a', () => Promise.reject(reason)).then(
      () => ({ failed: false }), error => ({ failed: true, error }),
    );
    assert.deepEqual(outcome, { failed: true, error: reason });
    assert.equal(operations.blocked('a'), false);
  }
  await assert.rejects(operations.run('a', () => { throw Error('synthetic throw'); }), /synthetic throw/);
  operations.stop();
  await assert.rejects(operations.run('a', () => assert.fail('stopped operation')), /stopped/);
});

test('stop releases waits without invoking late cleanup callbacks', async () => {
  let stopped = false, finish;
  let idleCalls = 0;
  const operations = createOperations({ stopped: () => stopped, onIdle: () => idleCalls++ });
  const running = operations.run('a', () => new Promise(resolve => { finish = resolve; }));
  stopped = true;
  operations.stop();
  await assert.rejects(running, /stopped/);
  finish('synthetic');
  await new Promise(setImmediate);
  assert.equal(idleCalls, 0);
});
