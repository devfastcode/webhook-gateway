import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

export function sign(secret, timestamp, body) {
  return 'sha256=' + createHmac('sha256', secret).update(`${timestamp}.`).update(body).digest('hex');
}

export function verify(secret, timestamp, body, signature, { now = Date.now, toleranceMs = 300_000 } = {}) {
  const time = Number(timestamp);
  if (!Number.isFinite(time) || Math.abs(now() - time) > toleranceMs) return false;
  const expected = Buffer.from(sign(secret, timestamp, body));
  const received = Buffer.from(signature ?? '');
  return expected.length === received.length && timingSafeEqual(expected, received);
}

export class Inbox {
  constructor(file, { now = Date.now } = {}) { this.file = file; this.now = now; this.events = []; this.chain = Promise.resolve(); }
  async load() {
    try { this.events = JSON.parse(await readFile(this.file, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (!Array.isArray(this.events)) throw new Error('inbox must contain an array');
    return this;
  }
  mutate(fn) {
    const task = this.chain.then(async () => {
      const next = structuredClone(this.events);
      const result = fn(next);
      await mkdir(dirname(this.file), { recursive: true });
      const temp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
      await writeFile(temp, JSON.stringify(next, null, 2));
      await rename(temp, this.file);
      this.events = next;
      return result;
    });
    this.chain = task.catch(() => {});
    return task;
  }
  ingest(id, payload) {
    if (!id || typeof id !== 'string') throw new TypeError('event id is required');
    return this.mutate(events => {
      const existing = events.find(event => event.id === id);
      if (existing) return { accepted: false, event: existing };
      const event = { id, payload, status: 'pending', attempts: 0, nextAttemptAt: this.now(), receivedAt: new Date().toISOString(), error: null };
      events.push(event);
      return { accepted: true, event };
    });
  }
  pending() { return this.events.filter(event => event.status === 'pending' && (event.nextAttemptAt ?? 0) <= this.now()); }
  mark(id, status, error = null) {
    const now = this.now;
    return this.mutate(events => {
      const event = events.find(item => item.id === id);
      if (!event) throw new Error('event not found');
      event.status = status;
      event.attempts++;
      event.error = error;
      event.nextAttemptAt = status === 'pending' ? now() + 1000 * 2 ** (event.attempts - 1) : null;
    });
  }
  replay(id) {
    const now = this.now;
    return this.mutate(events => {
      const event = events.find(item => item.id === id && item.status === 'dead');
      if (!event) throw new Error('dead event not found');
      event.status = 'pending'; event.attempts = 0; event.error = null; event.nextAttemptAt = now();
    });
  }
}

export async function deliverPending(inbox, endpoint, { fetchImpl = fetch, maxAttempts = 3 } = {}) {
  let delivered = 0;
  for (const event of inbox.pending()) {
    try {
      const response = await fetchImpl(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Event-Id': event.id }, body: JSON.stringify(event.payload) });
      if (!response.ok) throw new Error(`delivery returned ${response.status}`);
      await inbox.mark(event.id, 'delivered');
      delivered++;
    } catch (error) {
      await inbox.mark(event.id, event.attempts + 1 >= maxAttempts ? 'dead' : 'pending', String(error.message ?? error));
    }
  }
  return delivered;
}
