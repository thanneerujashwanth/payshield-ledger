import { createServer } from "node:http";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { PaymentError, PaymentService } from "./paymentService.js";

const MAX_BODY_BYTES = 16_384;

function sendJson(response, status, body, requestId) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "x-request-id": requestId,
  });
  response.end(JSON.stringify(body));
}

function isAuthorised(request, apiKey) {
  const supplied = request.headers["x-api-key"];
  if (typeof supplied !== "string") return false;
  const expectedBuffer = Buffer.from(apiKey);
  const suppliedBuffer = Buffer.from(supplied);
  return expectedBuffer.length === suppliedBuffer.length && timingSafeEqual(expectedBuffer, suppliedBuffer);
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      throw new PaymentError(413, "payload_too_large", "Request body exceeds 16 KB.");
    }
    chunks.push(chunk);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new PaymentError(400, "invalid_json", "Request body must be valid JSON.");
  }
}

export function createApp({ apiKey = process.env.PAYSHIELD_API_KEY ?? "local-dev-key", service = new PaymentService() } = {}) {
  return createServer(async (request, response) => {
    const requestId = `req_${randomUUID()}`;
    try {
      const url = new URL(request.url, "http://localhost");

      if (request.method === "GET" && url.pathname === "/health") {
        return sendJson(response, 200, { status: "ok", service: "payshield-ledger" }, requestId);
      }

      if (!isAuthorised(request, apiKey)) {
        throw new PaymentError(401, "unauthorised", "A valid x-api-key header is required.");
      }

      if (request.method === "POST" && url.pathname === "/v1/payments") {
        const body = await readJson(request);
        const result = service.createPayment(body, request.headers["idempotency-key"]);
        return sendJson(response, result.replayed ? 200 : 201, { ...result.payment, idempotentReplay: result.replayed }, requestId);
      }

      const paymentMatch = url.pathname.match(/^\/v1\/payments\/([^/]+)(?:\/(capture|void|refund))?$/);
      if (paymentMatch) {
        const [, paymentId, action] = paymentMatch;
        if (request.method === "GET" && !action) {
          return sendJson(response, 200, service.getPayment(decodeURIComponent(paymentId)), requestId);
        }
        if (request.method === "POST" && action) {
          await readJson(request);
          const method = { capture: "capturePayment", void: "voidPayment", refund: "refundPayment" }[action];
          return sendJson(response, 200, service[method](decodeURIComponent(paymentId)), requestId);
        }
      }

      if (request.method === "GET" && url.pathname === "/v1/ledger") {
        return sendJson(response, 200, { entries: service.listLedgerEntries(url.searchParams.get("paymentId") ?? undefined) }, requestId);
      }

      if (request.method === "GET" && url.pathname === "/v1/metrics") {
        return sendJson(response, 200, service.metrics(), requestId);
      }

      throw new PaymentError(404, "not_found", "Route was not found.");
    } catch (error) {
      if (error instanceof PaymentError) {
        return sendJson(response, error.status, { error: { code: error.code, message: error.message, requestId } }, requestId);
      }
      console.error(error);
      return sendJson(response, 500, { error: { code: "internal_error", message: "An unexpected error occurred.", requestId } }, requestId);
    }
  });
}
