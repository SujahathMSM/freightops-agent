import {
  ExtractionError,
  applyCustomerRules,
  decideRoute,
  extractInvoice,
  nextAllowedSendTime,
  validateInvoice,
  type Finding,
  type InvoiceStatus,
  type ReviewDecision,
  type StructuredLlm,
} from "@freightops/core";
import * as repo from "@freightops/core/src/db";
import { ApplicationFailure } from "@temporalio/activity";

/**
 * Activities do all the I/O and all the business logic; the workflow only
 * decides what runs next. Each activity re-reads what it needs from Postgres
 * instead of passing big payloads through workflow history, and each one is
 * safe to run twice (Temporal retries activities, so they must be).
 */
export function createActivities(llm: StructuredLlm) {
  return {
    async markStatus(invoiceId: string, status: InvoiceStatus, detail: Record<string, unknown> = {}): Promise<void> {
      await repo.setStatus(invoiceId, status, "agent", detail);
    },

    async extract(invoiceId: string): Promise<void> {
      const inv = await repo.getInvoice(invoiceId);
      if (!inv) throw ApplicationFailure.nonRetryable(`invoice ${invoiceId} not found`, "NotFound");
      const aliases = await repo.loadAliasMap();
      try {
        const result = await extractInvoice(inv.document_text, llm, aliases);
        await repo.saveExtraction(invoiceId, result);
      } catch (e) {
        if (e instanceof ExtractionError) {
          // The model already had a repair attempt. Retrying the same prompt
          // won't help, so stop and let the workflow hand it to a person.
          throw ApplicationFailure.nonRetryable(e.message, "ExtractionError", { lastOutput: e.lastOutput.slice(0, 2000) });
        }
        throw e; // network / Ollama errors: let Temporal retry with backoff
      }
    },

    async assess(invoiceId: string): Promise<{ route: "auto_approve" | "review"; reasons: string[] }> {
      const inv = await repo.getInvoice(invoiceId);
      if (!inv?.extraction) throw ApplicationFailure.nonRetryable("assess called before extraction", "BadState");
      const ctx = await repo.loadValidationContext(invoiceId, inv.extraction);
      const findings = validateInvoice(inv.extraction, ctx);
      const decision = decideRoute(findings, inv.extraction.statedTotal, ctx.customer?.rules ?? []);
      await repo.saveAssessment(invoiceId, ctx.shipment?.id ?? null, findings, decision.reasons);
      return decision;
    },

    async recordExtractionFailure(invoiceId: string, message: string): Promise<void> {
      const finding: Finding = { type: "EXTRACTION_FAILED", severity: "error", message };
      await repo.saveAssessment(invoiceId, null, [finding], [message]);
    },

    async applyReview(invoiceId: string, decision: ReviewDecision): Promise<void> {
      await repo.applyReview(invoiceId, decision);
    },

    /** Builds the customer-facing lines and works out whether the customer's send day forces a wait. */
    async prepareCustomerInvoice(invoiceId: string): Promise<{ sendAfter: string | null }> {
      const inv = await repo.getInvoice(invoiceId);
      if (!inv?.extraction || !inv.shipment_id) {
        throw ApplicationFailure.nonRetryable("no validated extraction / shipment to bill against", "BadState");
      }
      const shipment = await repo.getShipmentByContainer(inv.extraction.containerNumber);
      const customer = shipment ? await repo.getCustomer(shipment.customerId) : null;
      const rules = customer?.rules ?? [];
      const lines = applyCustomerRules(inv.extraction.lines, rules);
      const sendAfter = nextAllowedSendTime(new Date(), rules);
      await repo.saveCustomerLines(invoiceId, lines, sendAfter);
      return { sendAfter: sendAfter?.toISOString() ?? null };
    },

    async post(invoiceId: string): Promise<void> {
      // In a real system this calls the billing service with an idempotency key (the invoice id).
      const inv = await repo.getInvoice(invoiceId);
      await repo.setStatus(invoiceId, "posted", "agent", {
        lines: inv?.customer_lines?.length ?? 0,
        total: inv?.customer_lines?.reduce((s, l) => s + l.amount, 0) ?? 0,
      });
    },
  };
}

export type Activities = ReturnType<typeof createActivities>;
