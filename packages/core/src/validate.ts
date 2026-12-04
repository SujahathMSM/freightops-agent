import { isValidContainerNumber } from "./containers";
import type { ExtractedInvoice, Finding, Shipment } from "./schemas";

/**
 * Everything the checks need from the outside world, loaded by the caller.
 * Keeping this function pure is what lets the eval harness run the exact
 * production checks without a database.
 */
export interface ValidationContext {
  /** Shipment matched on container number, or null if none. */
  shipment: Shipment | null;
  /** Invoice numbers already received from the same carrier (excluding this one). */
  priorInvoiceNumbers: string[];
}

const money = (n: number) => n.toFixed(2);

/** Agreed rates get a small tolerance: carriers round, FX rounding happens. */
export function rateTolerance(agreed: number): number {
  return Math.max(1, agreed * 0.005);
}

export function validateInvoice(inv: ExtractedInvoice, ctx: ValidationContext): Finding[] {
  const findings: Finding[] = [];

  if (ctx.priorInvoiceNumbers.includes(inv.invoiceNumber)) {
    findings.push({
      type: "DUPLICATE_INVOICE",
      severity: "error",
      message: `Invoice ${inv.invoiceNumber} from ${inv.carrier} was already received.`,
    });
  }

  const lineSum = inv.lines.reduce((s, l) => s + l.amount, 0);
  if (Math.abs(lineSum - inv.statedTotal) > 0.01) {
    findings.push({
      type: "TOTAL_MISMATCH",
      severity: "error",
      message: `Lines add up to ${money(lineSum)} but the stated total is ${money(inv.statedTotal)}.`,
    });
  }

  inv.lines.forEach((line, i) => {
    if (line.code === "UNKNOWN") {
      findings.push({
        type: "UNMAPPED_CHARGE",
        severity: "warning",
        lineIndex: i,
        message: `"${line.description}" does not map to a known charge type.`,
      });
    }
  });

  const seen = new Set<string>();
  const duplicateLines = new Set<number>();
  inv.lines.forEach((line, i) => {
    if (line.code === "UNKNOWN") return;
    if (seen.has(line.code)) {
      duplicateLines.add(i);
      findings.push({
        type: "DUPLICATE_CHARGE",
        severity: "error",
        lineIndex: i,
        message: `${line.code} is charged more than once ("${line.description}").`,
      });
    }
    seen.add(line.code);
  });

  // A broken check digit means we cannot trust the container number enough to
  // look up the shipment, so the shipment-dependent checks stop here.
  if (!isValidContainerNumber(inv.containerNumber)) {
    findings.push({
      type: "CONTAINER_INVALID",
      severity: "error",
      message: `Container number ${inv.containerNumber} fails the ISO 6346 check digit.`,
    });
    return findings;
  }

  const shipment = ctx.shipment;
  if (!shipment) {
    findings.push({
      type: "SHIPMENT_NOT_FOUND",
      severity: "error",
      message: `No shipment found for container ${inv.containerNumber}.`,
    });
    return findings;
  }

  if (shipment.currency !== inv.currency) {
    findings.push({
      type: "CURRENCY_MISMATCH",
      severity: "error",
      message: `Invoice is in ${inv.currency}, shipment ${shipment.id} was quoted in ${shipment.currency}.`,
    });
    // Comparing amounts across currencies would flag every line. One finding is enough.
    return findings;
  }

  inv.lines.forEach((line, i) => {
    if (line.code === "UNKNOWN" || duplicateLines.has(i)) return;
    const agreed = shipment.rates.find((r) => r.code === line.code);
    if (!agreed) {
      findings.push({
        type: "UNAGREED_CHARGE",
        severity: "warning",
        lineIndex: i,
        message: `${line.code} (${money(line.amount)}) is not in the agreed rates for ${shipment.id}. Needs supporting evidence.`,
      });
      return;
    }
    if (Math.abs(line.amount - agreed.amount) > rateTolerance(agreed.amount)) {
      findings.push({
        type: "RATE_MISMATCH",
        severity: "error",
        lineIndex: i,
        message: `${line.code} billed ${money(line.amount)}, agreed ${money(agreed.amount)}.`,
      });
    }
  });

  return findings;
}
