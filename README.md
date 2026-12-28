# Webhook Gateway

A signed webhook intake service with timestamp validation, event deduplication, a durable inbox, and delivery status tracking. It is designed for integrating external event sources with internal services.

Run with Node.js 20 or newer. Set `WEBHOOK_SECRET`, `ADMIN_KEY`, and optionally `DELIVERY_URL`, then run `npm start`. The server binds to loopback by default. `POST /webhooks` accepts JSON with `X-Event-Id`, `X-Webhook-Timestamp` in milliseconds, and `X-Webhook-Signature`. The signature is `sha256=` plus an HMAC-SHA256 hex digest of `<timestamp>.<raw body>`. `GET /events` requires `Authorization: Bearer <ADMIN_KEY>`.

The inbox survives restarts and retains failed deliveries for inspection. Retries use exponential backoff and move events to `dead` after three failed attempts. An operator can call `POST /events/:id/replay` with the admin bearer token to retry a dead event. Run `npm test` for signature, deduplication, retry, and delivery checks. Use TLS and a shared transactional store when running multiple gateway instances.
