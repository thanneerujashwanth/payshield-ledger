# PayShield Ledger

PayShield Ledger is an original, dependency-free Node.js payment-processing project built to demonstrate the engineering patterns behind reliable digital payments: idempotent authorisation, risk decisions, explicit payment state transitions, double-entry ledger records, audit events, validation, and automated tests.

> This is an educational portfolio system. It does not connect to Visa, a bank, or a real payment network, and it must never receive raw card data.

## Why this project exists

Payment APIs fail in dangerous ways when retries create duplicate charges, money is represented as floating-point values, state transitions are implicit, or accounting records cannot be reconciled. PayShield Ledger models those problems directly:

- Every payment creation requires an `Idempotency-Key`.
- Replaying the same key and payload returns the original payment.
- Reusing a key with a different payload returns `409 Conflict`.
- Money is stored as integer minor units, such as paise or cents.
- Payments move through explicit states: `authorized`, `review`, `declined`, `captured`, `voided`, and `refunded`.
- Capture and refund create balanced debit/credit ledger entries.
- Risk checks consider amount, customer velocity, and deterministic demo token signals.
- Payment-method tokens are accepted only in tokenised form and are never returned by the API.
- API-key comparison is timing-safe, request bodies are size-limited, and errors use stable machine-readable codes.

## Technology

- Node.js 20+
- Native HTTP server and ES modules
- Native `node:test` test runner
- No runtime dependencies
- Docker and GitHub Actions configuration included

## Architecture

```text
Client
  |
  v
HTTP API (src/app.js)
  |-- API-key authentication
  |-- JSON parsing and body-size limit
  |-- stable error responses
  v
Payment service (src/paymentService.js)
  |-- input validation
  |-- idempotency fingerprints
  |-- state machine
  |-- double-entry ledger
  |-- audit events and metrics
  v
Risk engine (src/risk.js)
  |-- amount signals
  |-- customer velocity
  |-- approve / review / decline decision
```

The current store is in memory so the project runs anywhere without setup. The service boundary is deliberately separate from HTTP handling so the maps can later be replaced by PostgreSQL repositories and transactions.

## Run locally

```bash
npm test
PAYSHIELD_API_KEY=local-dev-key npm start
```

The API listens on `http://localhost:3000` by default. Set `PORT` to use another port.

## Example flow

Create and authorise a payment:

```bash
curl -X POST http://localhost:3000/v1/payments \
  -H 'content-type: application/json' \
  -H 'x-api-key: local-dev-key' \
  -H 'idempotency-key: checkout-0001' \
  -d '{
    "amountMinor": 12500,
    "currency": "INR",
    "merchantId": "merchant-001",
    "customerId": "customer-001",
    "paymentMethodToken": "tok_visa_demo_001",
    "description": "Course checkout"
  }'
```

Capture it:

```bash
curl -X POST http://localhost:3000/v1/payments/<payment-id>/capture \
  -H 'content-type: application/json' \
  -H 'x-api-key: local-dev-key' \
  -d '{}'
```

Inspect reconciliation state:

```bash
curl http://localhost:3000/v1/metrics -H 'x-api-key: local-dev-key'
curl 'http://localhost:3000/v1/ledger?paymentId=<payment-id>' -H 'x-api-key: local-dev-key'
```

See [docs/API.md](docs/API.md) for the endpoint contract and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for design decisions and scaling path.

## Test coverage

The automated suite covers:

- Public health checks and API-key enforcement
- Authorise → capture → refund flow
- Balanced ledger entries after capture and refund
- Idempotent replay and payload-conflict detection
- Review and decline risk paths
- Rejection of floating-point money and raw card-like values
- Invalid state transitions

Run:

```bash
npm run check
```

## Security decisions

- Raw card numbers are rejected; only token references are accepted.
- Tokens are not echoed in responses.
- API keys are compared with `timingSafeEqual`.
- JSON bodies are capped at 16 KB.
- Responses use `no-store` and `nosniff` headers.
- Secrets belong in environment variables; see `.env.example`.

## Known limitations

- In-memory storage loses data on restart and is not safe for multiple instances.
- API-key authentication is suitable for a demo service boundary, not customer identity.
- Risk rules are deterministic examples, not a trained fraud model.
- Refunds are full-amount only.
- There is no external issuer, acquirer, settlement, chargeback, or PCI scope.

## Future improvements

1. PostgreSQL persistence with transactional idempotency and ledger writes.
2. Partial captures/refunds and authorisation expiry.
3. Webhooks with signed payloads and retry/backoff.
4. OpenAPI documentation and contract tests.
5. Rate limiting, structured logging, tracing, and dashboards.
6. A React operations console for review queues and reconciliation.

## Interview talking points

- Why idempotency must bind a key to a request fingerprint.
- Why integer minor units avoid floating-point money errors.
- How double-entry records make reconciliation auditable.
- Why payment state transitions should be explicit and guarded.
- What changes when moving from in-memory maps to a distributed database.
- How risk decisions should be explainable rather than a single opaque score.

## Licence

MIT
