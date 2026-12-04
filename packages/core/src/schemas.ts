import { z } from "zod";

/**
 * Canonical charge codes. Carriers name the same charge a dozen ways
 * ("THC", "Terminal Handling Chg", "Port handling - origin"). Everything
 * downstream (rate checks, customer rules) works on these codes only.
 */
export const CHARGE_CODES = [
  "OCEAN_FREIGHT",
  "BAF",
  "THC_ORIGIN",
  "THC_DEST",
  "DOC_FEE",
  "ISPS",
  "CUSTOMS_CLEARANCE",
  "DRAYAGE",
  "DEMURRAGE",
  "DETENTION",
  "UNKNOWN",
] as const;
export const ChargeCode = z.enum(CHARGE_CODES);
export type ChargeCode = z.infer<typeof ChargeCode>;

export const Currency = z.enum(["USD", "EUR"]);
export type Currency = z.infer<typeof Currency>;

/** What the LLM must return. Kept flat and boring on purpose: small local models handle it. */
export const ExtractedLine = z.object({
  description: z.string().min(1).describe("Charge description exactly as printed on the invoice"),
  code: ChargeCode.describe("Best matching canonical charge code, or UNKNOWN"),
  amount: z.number().describe("Line amount as a plain number, e.g. 1850.5"),
});
export type ExtractedLine = z.infer<typeof ExtractedLine>;

export const ExtractedInvoice = z.object({
  invoiceNumber: z.string().min(1),
  carrier: z.string().min(1),
  containerNumber: z
    .string()
    .describe("ISO 6346 container number, 4 letters + 7 digits, no spaces"),
  currency: Currency,
  lines: z.array(ExtractedLine).min(1),
  statedTotal: z.number().describe("The invoice total as printed"),
});
export type ExtractedInvoice = z.infer<typeof ExtractedInvoice>;

export const FINDING_TYPES = [
  "CONTAINER_INVALID",
  "SHIPMENT_NOT_FOUND",
  "DUPLICATE_INVOICE",
  "DUPLICATE_CHARGE",
  "RATE_MISMATCH",
  "UNAGREED_CHARGE",
  "UNMAPPED_CHARGE",
  "TOTAL_MISMATCH",
  "CURRENCY_MISMATCH",
  "EXTRACTION_FAILED",
] as const;
export type FindingType = (typeof FINDING_TYPES)[number];

export interface Finding {
  type: FindingType;
  severity: "error" | "warning";
  message: string;
  /** Index into extraction.lines when the finding is about one line. */
  lineIndex?: number;
}

export interface AgreedRate {
  code: ChargeCode;
  amount: number;
}

export interface Shipment {
  id: string;
  customerId: string;
  carrier: string;
  containerNumber: string;
  currency: Currency;
  rates: AgreedRate[];
}

export type CustomerRule =
  | { kind: "merge_lines"; codes: ChargeCode[]; label: string }
  | { kind: "rename_line"; code: ChargeCode; label: string }
  /** 0 = Sunday ... 6 = Saturday. Customer only accepts invoices on this weekday. */
  | { kind: "send_on_weekday"; weekday: number }
  /** Invoices above this total always go to a human, even if every check passes. */
  | { kind: "auto_approve_max"; amount: number };

export interface Customer {
  id: string;
  name: string;
  rules: CustomerRule[];
}

export interface CustomerInvoiceLine {
  label: string;
  amount: number;
  codes: ChargeCode[];
}

export type InvoiceStatus =
  | "received"
  | "extracting"
  | "needs_review"
  | "escalated"
  | "approved"
  | "auto_approved"
  | "rejected"
  | "scheduled"
  | "posted";

export const ReviewDecision = z.object({
  action: z.enum(["approve", "reject"]),
  reviewer: z.string().min(1),
  note: z.string().optional(),
  /** Operator corrections to charge codes, keyed by line index. Become carrier aliases. */
  codeCorrections: z.record(z.string(), ChargeCode).optional(),
});
export type ReviewDecision = z.infer<typeof ReviewDecision>;
