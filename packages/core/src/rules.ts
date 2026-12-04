import type { ChargeCode, CustomerInvoiceLine, CustomerRule, ExtractedLine } from "./schemas";

export const CHARGE_LABELS: Record<ChargeCode, string> = {
  OCEAN_FREIGHT: "Ocean freight",
  BAF: "Bunker adjustment",
  THC_ORIGIN: "Terminal handling (origin)",
  THC_DEST: "Terminal handling (destination)",
  DOC_FEE: "Documentation fee",
  ISPS: "ISPS security surcharge",
  CUSTOMS_CLEARANCE: "Customs clearance",
  DRAYAGE: "Drayage",
  DEMURRAGE: "Demurrage",
  DETENTION: "Detention",
  UNKNOWN: "Other charges",
};

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Turns validated carrier lines into the lines this customer wants to see.
 * Merges run first, then renames, so a rename can target a code that was not merged.
 * Line order follows the carrier invoice; a merged line sits where its first member was.
 */
export function applyCustomerRules(lines: ExtractedLine[], rules: CustomerRule[]): CustomerInvoiceLine[] {
  const merges = rules.filter((r): r is Extract<CustomerRule, { kind: "merge_lines" }> => r.kind === "merge_lines");
  const renames = rules.filter((r): r is Extract<CustomerRule, { kind: "rename_line" }> => r.kind === "rename_line");

  const out: CustomerInvoiceLine[] = [];
  const mergeSlots = new Map<number, CustomerInvoiceLine>(); // merge rule index -> output line

  for (const line of lines) {
    const mergeIdx = merges.findIndex((m) => m.codes.includes(line.code));
    if (mergeIdx >= 0) {
      const existing = mergeSlots.get(mergeIdx);
      if (existing) {
        existing.amount = round2(existing.amount + line.amount);
        if (!existing.codes.includes(line.code)) existing.codes.push(line.code);
      } else {
        const merged = { label: merges[mergeIdx]!.label, amount: round2(line.amount), codes: [line.code] };
        mergeSlots.set(mergeIdx, merged);
        out.push(merged);
      }
      continue;
    }
    const rename = renames.find((r) => r.code === line.code);
    out.push({
      label: rename?.label ?? CHARGE_LABELS[line.code],
      amount: round2(line.amount),
      codes: [line.code],
    });
  }
  return out;
}

const SEND_HOUR_UTC = 9;

/**
 * If the customer only accepts invoices on one weekday, returns when we may send
 * (09:00 UTC on the next such day). Returns null when we can send now.
 * Times are UTC to keep the demo simple; a real version would use the customer's timezone.
 */
export function nextAllowedSendTime(now: Date, rules: CustomerRule[]): Date | null {
  const rule = rules.find((r) => r.kind === "send_on_weekday");
  if (!rule || rule.kind !== "send_on_weekday") return null;
  if (now.getUTCDay() === rule.weekday) return null;

  const daysAhead = (rule.weekday - now.getUTCDay() + 7) % 7;
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + daysAhead, SEND_HOUR_UTC));
  return next;
}
