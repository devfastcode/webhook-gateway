import { createServer } from 'node:http';
import { Inbox, verify, deliverPending } from './index.js';

const send = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };

export function createGateway({ secret, inbox, adminKey }) {
  if (!secret || !adminKey) throw new Error('WEBHOOK_SECRET and ADMIN_KEY are required');
  return createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/health') return send(res, 200, { status: 'ok' });
    if (req.method === 'GET' && req.url === '/events') {
      if (req.headers.authorization !== `Bearer ${adminKey}`) return send(res, 401, { error: 'unauthorized' });
      return send(res, 200, { events: inbox.events });
    }
    if (req.method === 'POST' && /^\/events\/[^/]+\/replay$/.test(req.url)) {
      if (req.headers.authorization !== `Bearer ${adminKey}`) return send(res, 401, { error: 'unauthorized' });
      try { await inbox.replay(decodeURIComponent(req.url.split('/')[2])); return send(res, 200, { status: 'pending' }); }
      catch (error) { return send(res, 404, { error: error.message }); }
    }
    if (req.method !== 'POST' || req.url !== '/webhooks') return send(res, 404, { error: 'not found' });
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 1_000_000) return send(res, 413, { error: 'body too large' });
      chunks.push(chunk);
    }
    const body = Buffer.concat(chunks);
    if (!verify(secret, req.headers['x-webhook-timestamp'], body, req.headers['x-webhook-signature'])) return send(res, 401, { error: 'invalid signature' });
    try {
      const result = await inbox.ingest(req.headers['x-event-id'], JSON.parse(body.toString('utf8')));
      return send(res, result.accepted ? 202 : 200, { id: result.event.id, accepted: result.accepted });
    } catch (error) { return send(res, 400, { error: error.message }); }
  });
}

if (process.argv[1]?.endsWith('server.js')) {
  const inbox = await new Inbox(process.env.DATA_FILE ?? './data/inbox.json').load();
  const server = createGateway({ secret: process.env.WEBHOOK_SECRET, adminKey: process.env.ADMIN_KEY, inbox });
  const endpoint = process.env.DELIVERY_URL;
  if (endpoint) setInterval(() => deliverPending(inbox, endpoint), 5_000).unref();
  server.listen(Number(process.env.PORT ?? 3000), '127.0.0.1', () => console.log('Gateway ready'));
}
