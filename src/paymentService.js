import { createHash, randomUUID } from "node:crypto";
import { assessRisk } from "./risk.js";

export class PaymentError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const SUPPORTED_CURRENCIES = new Set(["INR", "USD", "EUR", "GBP"]);
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/;

function requireId(value, field) {
  if (typeof value !== "string" || !ID_PATTERN.test(value)) {
    throw new PaymentError(400, "validation_error", `${field} must be a 3-64 character identifier.`);
  }
  return value;
}

function validatePaymentInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new PaymentError(400, "validation_error", "Request body must be a JSON object.");
  }

  const amountMinor = input.amountMinor;
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0 || amountMinor > 100_000_000) {
    throw new PaymentError(400, "validation_error", "amountMinor must be a positive integer in minor currency units.");
  }

  if (!SUPPORTED_CURRENCIES.has(input.currency)) {
    throw new PaymentError(400, "validation_error", "currency must be one of INR, USD, EUR, or GBP.");
  }

  const paymentMethodToken = input.paymentMethodToken;
  if (typeof paymentMethodToken !== "string" || !/^tok_[A-Za-z0-9_-]{4,80}$/.test(paymentMethodToken)) {
    throw new PaymentError(400, "validation_error", "paymentMethodToken must be a tokenised payment method reference; never send raw card data.");
  }

  const description = input.description ?? "";
  if (typeof description !== "string" || description.length > 240) {
    throw new PaymentError(400, "validation_error", "description must be a string of at most 240 characters.");
  }

  return {
    amountMinor,
    currency: input.currency,
    merchantId: requireId(input.merchantId, "merchantId"),
    customerId: requireId(input.customerId, "customerId"),
    paymentMethodToken,
    description: description.trim(),
  };
}

function fingerprint(input) {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

export class PaymentService {
  constructor({ now = () => new Date() } = {}) {
    this.now = now;
    this.payments = new Map();
    this.idempotency = new Map();
    this.ledgerEntries = [];
    this.auditEvents = [];
  }

  createPayment(input, idempotencyKey) {
    if (typeof idempotencyKey !== "string" || idempotencyKey.length < 8 || idempotencyKey.length > 128) {
      throw new PaymentError(400, "idempotency_key_required", "Idempotency-Key header must contain 8-128 characters.");
    }

    const validated = validatePaymentInput(input);
    const requestFingerprint = fingerprint(validated);
    const existing = this.idempotency.get(idempotencyKey);

    if (existing) {
      if (existing.fingerprint !== requestFingerprint) {
        throw new PaymentError(409, "idempotency_conflict", "Idempotency-Key was already used with a different payment request.");
      }
      return { payment: this.#publicPayment(this.payments.get(existing.paymentId)), replayed: true };
    }

    const createdAt = this.now();
    const recentPaymentCount = [...this.payments.values()].filter((payment) =>
      payment.customerId === validated.customerId &&
      createdAt.getTime() - new Date(payment.createdAt).getTime() < 60_000
    ).length;

    const risk = assessRisk({ ...validated, recentPaymentCount });
    const status = risk.decision === "approve" ? "authorized" : risk.decision === "review" ? "review" : "declined";

    const payment = {
      id: `pay_${randomUUID()}`,
      ...validated,
      paymentMethodToken: undefined,
      status,
      risk,
      capturedAmountMinor: 0,
      refundedAmountMinor: 0,
      createdAt: createdAt.toISOString(),
      updatedAt: createdAt.toISOString(),
    };

    this.payments.set(payment.id, payment);
    this.idempotency.set(idempotencyKey, { fingerprint: requestFingerprint, paymentId: payment.id });
    this.#audit(payment.id, "payment.created", { status, riskDecision: risk.decision, riskScore: risk.score });

    return { payment: this.#publicPayment(payment), replayed: false };
  }

  getPayment(id) {
    return this.#publicPayment(this.#requirePayment(id));
  }

  capturePayment(id) {
    const payment = this.#requirePayment(id);
    if (payment.status !== "authorized") {
      throw new PaymentError(409, "invalid_state", `Only an authorized payment can be captured; current status is ${payment.status}.`);
    }

    payment.status = "captured";
    payment.capturedAmountMinor = payment.amountMinor;
    payment.updatedAt = this.now().toISOString();
    this.#postLedger(payment, "capture", [
      { account: "customer_clearing", direction: "debit", amountMinor: payment.amountMinor },
      { account: `merchant_payable:${payment.merchantId}`, direction: "credit", amountMinor: payment.amountMinor },
    ]);
    this.#audit(payment.id, "payment.captured", { amountMinor: payment.amountMinor, currency: payment.currency });
    return this.#publicPayment(payment);
  }

  voidPayment(id) {
    const payment = this.#requirePayment(id);
    if (!["authorized", "review"].includes(payment.status)) {
      throw new PaymentError(409, "invalid_state", `Only an authorized or review payment can be voided; current status is ${payment.status}.`);
    }
    payment.status = "voided";
    payment.updatedAt = this.now().toISOString();
    this.#audit(payment.id, "payment.voided", {});
    return this.#publicPayment(payment);
  }

  refundPayment(id) {
    const payment = this.#requirePayment(id);
    if (payment.status !== "captured") {
      throw new PaymentError(409, "invalid_state", `Only a captured payment can be refunded; current status is ${payment.status}.`);
    }

    payment.status = "refunded";
    payment.refundedAmountMinor = payment.capturedAmountMinor;
    payment.updatedAt = this.now().toISOString();
    this.#postLedger(payment, "refund", [
      { account: `merchant_payable:${payment.merchantId}`, direction: "debit", amountMinor: payment.amountMinor },
      { account: "customer_clearing", direction: "credit", amountMinor: payment.amountMinor },
    ]);
    this.#audit(payment.id, "payment.refunded", { amountMinor: payment.amountMinor, currency: payment.currency });
    return this.#publicPayment(payment);
  }

  listLedgerEntries(paymentId) {
    if (paymentId) this.#requirePayment(paymentId);
    return this.ledgerEntries
      .filter((entry) => !paymentId || entry.paymentId === paymentId)
      .map((entry) => ({ ...entry }));
  }

  metrics() {
    const byStatus = {};
    for (const payment of this.payments.values()) {
      byStatus[payment.status] = (byStatus[payment.status] ?? 0) + 1;
    }
    const debits = this.ledgerEntries.filter((e) => e.direction === "debit").reduce((sum, e) => sum + e.amountMinor, 0);
    const credits = this.ledgerEntries.filter((e) => e.direction === "credit").reduce((sum, e) => sum + e.amountMinor, 0);
    return {
      payments: this.payments.size,
      byStatus,
      ledgerEntries: this.ledgerEntries.length,
      ledgerBalanced: debits === credits,
      auditEvents: this.auditEvents.length,
    };
  }

  #requirePayment(id) {
    const payment = this.payments.get(id);
    if (!payment) throw new PaymentError(404, "payment_not_found", "Payment was not found.");
    return payment;
  }

  #postLedger(payment, type, lines) {
    const debits = lines.filter((line) => line.direction === "debit").reduce((sum, line) => sum + line.amountMinor, 0);
    const credits = lines.filter((line) => line.direction === "credit").reduce((sum, line) => sum + line.amountMinor, 0);
    if (debits !== credits) throw new Error("Ledger entry is not balanced.");

    const transactionId = `led_${randomUUID()}`;
    for (const line of lines) {
      this.ledgerEntries.push({
        id: `entry_${randomUUID()}`,
        transactionId,
        paymentId: payment.id,
        type,
        currency: payment.currency,
        createdAt: this.now().toISOString(),
        ...line,
      });
    }
  }

  #audit(paymentId, event, details) {
    this.auditEvents.push({
      id: `evt_${randomUUID()}`,
      paymentId,
      event,
      details,
      createdAt: this.now().toISOString(),
    });
  }

  #publicPayment(payment) {
    const { paymentMethodToken, ...safe } = payment;
    return structuredClone(safe);
  }
}
