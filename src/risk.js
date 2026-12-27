const HIGH_VALUE_MINOR = 500_000; // 5,000.00 in major units
const REVIEW_VALUE_MINOR = 100_000; // 1,000.00 in major units

export function assessRisk({ amountMinor, paymentMethodToken, recentPaymentCount }) {
  const reasons = [];
  let score = 0;

  if (amountMinor >= HIGH_VALUE_MINOR) {
    score += 45;
    reasons.push("high_value_amount");
  } else if (amountMinor >= REVIEW_VALUE_MINOR) {
    score += 20;
    reasons.push("elevated_amount");
  }

  if (recentPaymentCount >= 5) {
    score += 40;
    reasons.push("customer_velocity");
  } else if (recentPaymentCount >= 3) {
    score += 20;
    reasons.push("customer_velocity_watch");
  }

  // Demo tokens make risk paths deterministic in tests and local evaluation.
  // A production system would receive signals from a tokenisation/risk provider.
  if (paymentMethodToken.startsWith("tok_decline")) {
    score += 100;
    reasons.push("issuer_decline_signal");
  } else if (paymentMethodToken.startsWith("tok_review")) {
    score += 55;
    reasons.push("manual_review_signal");
  }

  const decision = score >= 80 ? "decline" : score >= 40 ? "review" : "approve";
  return { score: Math.min(score, 100), decision, reasons };
}
