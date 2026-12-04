import type { CustomerRule, Finding } from "./schemas";

/** Used when a customer has no auto_approve_max rule. */
export const DEFAULT_AUTO_APPROVE_MAX = 10_000;

export interface RouteDecision {
  route: "auto_approve" | "review";
  reasons: string[];
}

/**
 * The agent only acts alone when there is nothing to explain. Any finding,
 * warning or error, goes to a person. There is no "model confidence" input
 * here on purpose: LLM self-reported confidence is not calibrated. The
 * deterministic checks (totals add up, container check digit, every charge
 * mapped and matching the agreed rate) are the confidence signal.
 */
export function decideRoute(findings: Finding[], total: number, rules: CustomerRule[]): RouteDecision {
  const reasons = findings.map((f) => `${f.type}: ${f.message}`);

  const limitRule = rules.find((r) => r.kind === "auto_approve_max");
  const limit = limitRule?.kind === "auto_approve_max" ? limitRule.amount : DEFAULT_AUTO_APPROVE_MAX;
  if (total > limit) reasons.push(`Total ${total.toFixed(2)} is above the auto-approve limit of ${limit}.`);

  return { route: reasons.length === 0 ? "auto_approve" : "review", reasons };
}
