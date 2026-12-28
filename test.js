import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { sign, verify, Inbox, deliverPending } from './index.js';
import { createGateway } from './server.js';

test('rejects altered signatures and old timestamps', () => {
  const body = Buffer.from('{"ok":true}');
  const timestamp = '1000';
  assert.equal(verify('secret', timestamp, body, sign('secret', timestamp, body), { now: () => 1000 }), true);
  assert.equal(verify('secret', timestamp, Buffer.from('{}'), sign('secret', timestamp, body), { now: () => 1000 }), false);
  assert.equal(verify('secret', timestamp, body, sign('secret', timestamp, body), { now: () => 400000 }), false);
});

test('deduplicates signed events and delivers once', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'webhook-gateway-'));
  const inbox = await new Inbox(join(dir, 'events.json')).load();
  const server = createGateway({ secret: 'secret', adminKey: 'admin', inbox });
  server.listen(0);
  await once(server, 'listening');
  try {
    const body = Buffer.from('{"action":"order.paid"}');
    const timestamp = String(Date.now());
    const headers = { 'X-Webhook-Timestamp': timestamp, 'X-Webhook-Signature': sign('secret', timestamp, body), 'X-Event-Id': 'evt-1' };
    const url = `http://127.0.0.1:${server.address().port}/webhooks`;
    assert.equal((await fetch(url, { method: 'POST', headers, body })).status, 202);
    assert.equal((await fetch(url, { method: 'POST', headers, body })).status, 200);
    assert.equal(await deliverPending(inbox, 'https://receiver.example', { fetchImpl: async () => ({ ok: true }) }), 1);
    assert.equal((await new Inbox(join(dir, 'events.json')).load()).events[0].status, 'delivered');
  } finally { server.close(); await rm(dir, { recursive: true, force: true }); }
});

test('backs off failed deliveries and supports replay', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'webhook-gateway-'));
  let time = 0;
  try {
    const inbox = await new Inbox(join(dir, 'events.json'), { now: () => time }).load();
    await inbox.ingest('evt-2', { action: 'order.paid' });
    const fail = async () => ({ ok: false, status: 503 });
    assert.equal(await deliverPending(inbox, 'https://receiver.example', { fetchImpl: fail, maxAttempts: 2 }), 0);
    assert.equal(inbox.pending().length, 0);
    time = 1000;
    await deliverPending(inbox, 'https://receiver.example', { fetchImpl: fail, maxAttempts: 2 });
    assert.equal(inbox.events[0].status, 'dead');
    await inbox.replay('evt-2');
    assert.equal(inbox.pending().length, 1);
    assert.equal(await deliverPending(inbox, 'https://receiver.example', { fetchImpl: async () => ({ ok: true }) }), 1);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
