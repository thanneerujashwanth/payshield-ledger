# API contract

Base URL: `http://localhost:3000`

All `/v1` endpoints require `x-api-key`. Payment creation also requires `Idempotency-Key`.

## GET /health

Returns service health without authentication.

## POST /v1/payments

Creates a payment and runs the risk decision.

Required fields:

- `amountMinor`: positive integer in minor currency units
- `currency`: `INR`, `USD`, `EUR`, or `GBP`
- `merchantId`: 3-64 character identifier
- `customerId`: 3-64 character identifier
- `paymentMethodToken`: token reference beginning with `tok_`

Optional field:

- `description`: maximum 240 characters

Responses:

- `201` for a newly created payment
- `200` with `idempotentReplay: true` for an exact replay
- `400` for validation errors
- `401` for a missing or invalid API key
- `409` when an idempotency key is reused with a different payload

## GET /v1/payments/:id

Returns one payment without its payment-method token.

## POST /v1/payments/:id/capture

Captures an `authorized` payment and posts balanced ledger entries.

## POST /v1/payments/:id/void

Voids an `authorized` or `review` payment.

## POST /v1/payments/:id/refund

Fully refunds a `captured` payment and posts reversing ledger entries.

## GET /v1/ledger

Returns ledger entries. Use `?paymentId=<id>` to filter.

## GET /v1/metrics

Returns payment counts by status, ledger entry count, whether debits equal credits, and audit-event count.

## Error shape

```json
{
  "error": {
    "code": "validation_error",
    "message": "amountMinor must be a positive integer in minor currency units.",
    "requestId": "req_..."
  }
}
```
