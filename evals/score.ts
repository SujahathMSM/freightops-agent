import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  FINDING_TYPES,
  SHIPMENTS,
  decideRoute,
  normalizeContainerNumber,
  validateInvoice,
  CUSTOMERS,
  type ExtractedInvoice,
  type FindingType,
} from "@freightops/core";

export interface Label {
  file: string;
  shipmentId: string | null;
  planted: string[];
  expectedFindings: FindingType[];
  expected: ExtractedInvoice;
}

export const DATASET = join(__dirname, "dataset");

export function loadDataset(): Array<Label & { text: string }> {
  const labels = JSON.parse(readFileSync(join(DATASET, "labels.json"), "utf8")) as Label[];
  return labels.map((l) => ({ ...l, text: readFileSync(join(DATASET, "invoices", l.file), "utf8") }));
}

/**
 * Runs the production checks against an extraction, with the same context the
 * database would give: shipment by container, earlier invoice numbers from the same carrier.
 */
export function assess(inv: ExtractedInvoice, seenBefore: Array<{ carrier: string; invoiceNumber: string }>) {
  const container = normalizeContainerNumber(inv.containerNumber);
  const shipment = SHIPMENTS.find((s) => s.containerNumber === container) ?? null;
  const prior = seenBefore
    .filter((x) => x.carrier.toLowerCase() === inv.carrier.toLowerCase())
    .map((x) => x.invoiceNumber);
  const findings = validateInvoice(inv, { shipment, priorInvoiceNumbers: prior });
  const rules = CUSTOMERS.find((c) => c.id === shipment?.customerId)?.rules ?? [];
  const route = decideRoute(findings, inv.statedTotal, rules).route;
  return { findings, route };
}

export class FindingScore {
  private tp: Record<string, number> = {};
  private fp: Record<string, number> = {};
  private fn: Record<string, number> = {};
  /** Invoices with a planted problem that the agent would have approved on its own. The number that costs money. */
  unsafeAutoApprovals: string[] = [];
  /** Clean invoices sent to a person anyway. Costs operator time, not money. */
  needlessReviews = 0;
  cleanInvoices = 0;

  add(file: string, expected: FindingType[], actual: FindingType[], route: "auto_approve" | "review") {
    const exp = new Set(expected);
    const act = new Set(actual);
    for (const t of act) (exp.has(t) ? this.tp : this.fp)[t] = ((exp.has(t) ? this.tp : this.fp)[t] ?? 0) + 1;
    for (const t of exp) if (!act.has(t)) this.fn[t] = (this.fn[t] ?? 0) + 1;
    if (expected.length > 0 && route === "auto_approve") this.unsafeAutoApprovals.push(file);
    if (expected.length === 0) {
      this.cleanInvoices++;
      if (route === "review") this.needlessReviews++;
    }
  }

  rows() {
    return FINDING_TYPES.filter((t) => this.tp[t] || this.fp[t] || this.fn[t]).map((t) => {
      const tp = this.tp[t] ?? 0;
      const fp = this.fp[t] ?? 0;
      const fn = this.fn[t] ?? 0;
      return { type: t, tp, fp, fn, precision: tp + fp ? tp / (tp + fp) : 1, recall: tp + fn ? tp / (tp + fn) : 1 };
    });
  }

  totals() {
    const r = this.rows();
    const tp = r.reduce((s, x) => s + x.tp, 0);
    const fp = r.reduce((s, x) => s + x.fp, 0);
    const fn = r.reduce((s, x) => s + x.fn, 0);
    return { tp, fp, fn, precision: tp + fp ? tp / (tp + fp) : 1, recall: tp + fn ? tp / (tp + fn) : 1 };
  }

  markdown(): string {
    const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
    const t = this.totals();
    return [
      "| Finding | TP | FP | FN | Precision | Recall |",
      "|---|---:|---:|---:|---:|---:|",
      ...this.rows().map((r) => `| ${r.type} | ${r.tp} | ${r.fp} | ${r.fn} | ${pct(r.precision)} | ${pct(r.recall)} |`),
      `| **All** | ${t.tp} | ${t.fp} | ${t.fn} | **${pct(t.precision)}** | **${pct(t.recall)}** |`,
      "",
      `Unsafe auto-approvals (problem invoice approved with no human): **${this.unsafeAutoApprovals.length}**${this.unsafeAutoApprovals.length ? ` (${this.unsafeAutoApprovals.join(", ")})` : ""}`,
      `Clean invoices sent to review anyway: ${this.needlessReviews} of ${this.cleanInvoices}`,
    ].join("\n");
  }
}
