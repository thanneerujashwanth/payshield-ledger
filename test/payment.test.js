import assert from "node:assert/strict";
import test from "node:test";
import { createApp } from "../src/app.js";

async function withServer(run) {
  const server = createApp({ apiKey: "test-key" });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function headers(extra = {}) {
  return { "content-type": "application/json", "x-api-key": "test-key", ...extra };
}

const validPayment = {
  amountMinor: 12_500,
  currency: "INR",
  merchantId: "merchant-001",
  customerId: "customer-001",
  paymentMethodToken: "tok_visa_demo_001",
  description: "Course checkout",
};

test("health endpoint is public", async () => {
  await withServer(async (base) => {
    const response = await fetch(`${base}/health`);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).status, "ok");
  });
});

test("payment endpoints require an API key", async () => {
  await withServer(async (base) => {
    const response = await fetch(`${base}/v1/metrics`);
    assert.equal(response.status, 401);
  });
});

test("creates, captures, and refunds a payment with balanced ledger entries", async () => {
  await withServer(async (base) => {
    const created = await fetch(`${base}/v1/payments`, {
      method: "POST",
      headers: headers({ "idempotency-key": "checkout-0001" }),
      body: JSON.stringify(validPayment),
    });
    assert.equal(created.status, 201);
    const payment = await created.json();
    assert.equal(payment.status, "authorized");
    assert.equal(payment.paymentMethodToken, undefined);

    const captured = await fetch(`${base}/v1/payments/${payment.id}/capture`, {
      method: "POST",
      headers: headers(),
      body: "{}",
    });
    assert.equal(captured.status, 200);
    assert.equal((await captured.json()).status, "captured");

    const refunded = await fetch(`${base}/v1/payments/${payment.id}/refund`, {
      method: "POST",
      headers: headers(),
      body: "{}",
    });
    assert.equal(refunded.status, 200);
    assert.equal((await refunded.json()).status, "refunded");

    const ledger = await fetch(`${base}/v1/ledger?paymentId=${payment.id}`, { headers: headers() });
    const { entries } = await ledger.json();
    assert.equal(entries.length, 4);
    const debits = entries.filter((e) => e.direction === "debit").reduce((sum, e) => sum + e.amountMinor, 0);
    const credits = entries.filter((e) => e.direction === "credit").reduce((sum, e) => sum + e.amountMinor, 0);
    assert.equal(debits, credits);

    const metrics = await fetch(`${base}/v1/metrics`, { headers: headers() });
    assert.equal((await metrics.json()).ledgerBalanced, true);
  });
});

test("idempotency replay returns the same payment and conflicts are rejected", async () => {
  await withServer(async (base) => {
    const request = {
      method: "POST",
      headers: headers({ "idempotency-key": "checkout-0002" }),
      body: JSON.stringify(validPayment),
    };
    const first = await (await fetch(`${base}/v1/payments`, request)).json();
    const replayResponse = await fetch(`${base}/v1/payments`, request);
    const replay = await replayResponse.json();
    assert.equal(replayResponse.status, 200);
    assert.equal(replay.id, first.id);
    assert.equal(replay.idempotentReplay, true);

    const conflict = await fetch(`${base}/v1/payments`, {
      method: "POST",
      headers: headers({ "idempotency-key": "checkout-0002" }),
      body: JSON.stringify({ ...validPayment, amountMinor: 99_900 }),
    });
    assert.equal(conflict.status, 409);
  });
});

test("risk signals can send a payment to review or decline it", async () => {
  await withServer(async (base) => {
    const review = await fetch(`${base}/v1/payments`, {
      method: "POST",
      headers: headers({ "idempotency-key": "risk-review-01" }),
      body: JSON.stringify({ ...validPayment, paymentMethodToken: "tok_review_demo" }),
    });
    assert.equal((await review.json()).status, "review");

    const declined = await fetch(`${base}/v1/payments`, {
      method: "POST",
      headers: headers({ "idempotency-key": "risk-decline-01" }),
      body: JSON.stringify({ ...validPayment, customerId: "customer-002", paymentMethodToken: "tok_decline_demo" }),
    });
    assert.equal((await declined.json()).status, "declined");
  });
});

test("validation rejects floating-point money and raw card-like tokens", async () => {
  await withServer(async (base) => {
    const badAmount = await fetch(`${base}/v1/payments`, {
      method: "POST",
      headers: headers({ "idempotency-key": "bad-amount-01" }),
      body: JSON.stringify({ ...validPayment, amountMinor: 10.5 }),
    });
    assert.equal(badAmount.status, 400);

    const rawCard = await fetch(`${base}/v1/payments`, {
      method: "POST",
      headers: headers({ "idempotency-key": "raw-card-0001" }),
      body: JSON.stringify({ ...validPayment, paymentMethodToken: "4111111111111111" }),
    });
    assert.equal(rawCard.status, 400);
  });
});

test("invalid state transitions are rejected", async () => {
  await withServer(async (base) => {
    const created = await (await fetch(`${base}/v1/payments`, {
      method: "POST",
      headers: headers({ "idempotency-key": "state-check-01" }),
      body: JSON.stringify(validPayment),
    })).json();

    const refundBeforeCapture = await fetch(`${base}/v1/payments/${created.id}/refund`, {
      method: "POST",
      headers: headers(),
      body: "{}",
    });
    assert.equal(refundBeforeCapture.status, 409);
  });
});
