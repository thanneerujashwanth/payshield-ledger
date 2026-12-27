# Architecture and design decisions

## Problem

A checkout client may retry a payment request after a timeout without knowing whether the first request succeeded. A safe payment API must make that retry return the original result instead of creating a second charge. It also needs auditable accounting records and explicit lifecycle rules.

## Decisions

### Idempotency key plus fingerprint

The key alone is not enough. PayShield stores a SHA-256 fingerprint of the validated payload with the key. Exact retries replay; changed payloads conflict. In a database implementation, the key would have a unique constraint and the payment, idempotency record, ledger entries, and audit event would be written in one transaction.

### Integer minor units

Amounts are integers such as `12500` paise. This avoids binary floating-point rounding and makes ledger equality checks exact.

### Explicit state machine

Only valid transitions are allowed:

```text
authorized -> captured -> refunded
authorized -> voided
review     -> voided
declined   -> terminal
voided     -> terminal
refunded   -> terminal
```

Invalid transitions return `409 Conflict` instead of silently mutating state.

### Double-entry ledger

Capture debits `customer_clearing` and credits `merchant_payable:<merchantId>`. Refund reverses the pair. Every transaction must balance before entries are stored.

### Explainable risk

The risk engine returns a score, decision, and reason codes. Amount and velocity are simple signals; demo token prefixes make review/decline paths deterministic for tests. Production risk would combine issuer, device, behavioural, and network signals with calibrated thresholds and human-review operations.

## Scaling path

1. Move payments, idempotency keys, ledger entries, and audit events to PostgreSQL.
2. Use unique constraints and transactions for exactly-once creation semantics.
3. Publish domain events through a transactional outbox.
4. Add webhook delivery with signatures, retries, and dead-letter handling.
5. Partition high-volume ledger reads and archive audit events.
6. Add tracing, metrics, alerting, and reconciliation jobs.

## Trade-offs

The in-memory implementation keeps the project dependency-free and easy to evaluate, but it is single-process and non-durable. That limitation is intentional for the portfolio version and is the first production gap to close.
