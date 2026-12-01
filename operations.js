'use strict';

class OperationError extends Error {}

function safely(operation) {
  try { Promise.resolve(operation()).catch(() => {}); } catch {}
}

// Host pacing and panel RPC do not support cancellation. Bound the caller's
// wait, but track the original promise: a timeout is not proof of completion.
function createOperations({ stopped, onIdle = () => {}, timeoutMs = 45000 }) {
  const abort = new AbortController();
  const pending = new Map();
  const stalled = new Set();
  const blocked = id => stalled.has(id) && pending.has(id);
  async function run(id, operation, timeout = timeoutMs) {
    if (stopped() || abort.signal.aborted) throw new OperationError('Auto Grind stopped.');
    if (blocked(id)) throw new OperationError('Waiting for the previous Hub operation to finish.');
    const token = {};
    if (!pending.has(id)) pending.set(id, new Set());
    pending.get(id).add(token);
    function finished() {
      const entries = pending.get(id);
      entries?.delete(token);
      if (entries?.size === 0) {
        pending.delete(id);
        stalled.delete(id);
        if (!stopped()) safely(() => onIdle(id));
      }
    }
    let native;
    try { native = Promise.resolve(operation()); }
    catch (error) { native = Promise.reject(error); }
    native.then(finished, finished);
    const result = await new Promise((resolve, reject) => {
      let done = false;
      const finish = (failed, value) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        abort.signal.removeEventListener('abort', cancel);
        if (failed) reject(value);
        else resolve(value);
      };
      const cancel = () => finish(true, new OperationError('Auto Grind stopped.'));
      const timer = setTimeout(() => {
        if (pending.has(id)) stalled.add(id);
        finish(true, new OperationError('Hub operation timed out. Waiting for its outcome before using this account again.'));
      }, timeout);
      abort.signal.addEventListener('abort', cancel, { once: true });
      native.then(value => finish(false, value), error => finish(true, error));
      if (abort.signal.aborted || stopped()) cancel();
    });
    if (stopped() || abort.signal.aborted) throw new OperationError('Auto Grind stopped.');
    return result;
  }
  return { run, blocked, stop: () => abort.abort() };
}

module.exports = { createOperations, OperationError, safely };
