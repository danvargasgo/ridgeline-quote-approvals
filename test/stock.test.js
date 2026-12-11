import assert from 'node:assert/strict';
import test from 'node:test';
import { loadStock } from '../src/stock.js';

test('stock retries 503s and uses the API missing list on recovery', async (t) => {
  const stderr = t.mock.method(console, 'error', () => {});
  let requests = 0;
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
    assert.equal(url.pathname, '/v1/stock');
    assert.equal(url.searchParams.get('part_numbers'), 'KNOWN,MISSING');
    assert.ok(signal instanceof AbortSignal);
    if (++requests < 3) return new Response(null, { status: 503 });
    return Response.json({
      items: [{
        part_number: 'KNOWN', warehouses: { DAL: 1 }, as_of: '2026-10-12T08:00:00-05:00',
      }],
      not_found: ['MISSING'],
    });
  });
  const stock = await loadStock('http://127.0.0.1:8080', ['KNOWN', 'MISSING', 'KNOWN']);
  assert.equal(fetchMock.mock.callCount(), 3);
  assert.equal(stderr.mock.callCount(), 2);
  assert.equal(stock.get('KNOWN').state, 'available');
  assert.deepEqual(stock.get('MISSING'), { state: 'missing' });
});

test('exhausted retries log failures and leave parts unavailable', async (t) => {
  const stderr = t.mock.method(console, 'error', () => {});
  const stdout = t.mock.method(console, 'log', () => {});
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  const stock = await loadStock('http://127.0.0.1:8080', ['UNKNOWN']);
  assert.equal(fetchMock.mock.callCount(), 3);
  assert.equal(stock.has('UNKNOWN'), false);
  assert.equal(stdout.mock.callCount(), 0);
  assert.deepEqual(stderr.mock.calls.map((call) => call.arguments[0]), [
    '[stock] Attempt 1/3 failed (HTTP 503). Retrying in 250 ms.',
    '[stock] Attempt 2/3 failed (HTTP 503). Retrying in 500 ms.',
    '[stock] Attempt 3/3 failed (HTTP 503). Retries exhausted. Continuing with stock unavailable.',
  ]);
});

test('stock labels timeouts and omits raw exception details from retry logs', async (t) => {
  const stderr = t.mock.method(console, 'error', () => {});
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++requests === 1) throw new DOMException('raw exception details', 'TimeoutError');
    return Response.json({ items: [], not_found: ['UNKNOWN'] });
  });
  const stock = await loadStock('http://127.0.0.1:8080', ['UNKNOWN']);
  assert.deepEqual(stock.get('UNKNOWN'), { state: 'missing' });
  assert.deepEqual(stderr.mock.calls.map((call) => call.arguments[0]), [
    '[stock] Attempt 1/3 failed (timeout after 1000 ms). Retrying in 250 ms.',
  ]);
});
