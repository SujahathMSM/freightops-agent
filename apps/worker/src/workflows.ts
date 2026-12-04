import {
  ActivityFailure,
  ApplicationFailure,
  condition,
  defineQuery,
  defineSignal,
  log,
  proxyActivities,
  setHandler,
  sleep,
} from "@temporalio/workflow";
// Type-only imports: the workflow bundle must not pull in pg, fetch, etc.
import type { ReviewDecision } from "@freightops/core";
import type { Duration } from "@temporalio/common";
import type { Activities } from "./activities";

/*
 * Workflow code is replayed from history after a crash, so it must be
 * deterministic: no I/O, no Math.random, no real clock. Temporal makes
 * Date.now() and sleep() deterministic inside workflows. Anything else lives
 * in activities.
 */

const db = proxyActivities<Activities>({
  startToCloseTimeout: "30 seconds",
  retry: { maximumAttempts: 5 },
});

// LLM calls are slow and flaky in a different way: longer timeout, slower backoff,
// and a bad extraction is final (the activity already tried a repair).
const llm = proxyActivities<Activities>({
  startToCloseTimeout: "5 minutes",
  retry: {
    initialInterval: "5 seconds",
    backoffCoefficient: 2,
    maximumAttempts: 4,
    nonRetryableErrorTypes: ["ExtractionError"],
  },
});

export const reviewSignal = defineSignal<[ReviewDecision]>("review");

export interface InvoiceWorkflowState {
  stage: "extracting" | "assessing" | "awaiting_review" | "preparing" | "waiting_for_send_day" | "done";
  escalated: boolean;
  sendAfter: string | null;
  outcome?: "posted" | "rejected";
}
export const stateQuery = defineQuery<InvoiceWorkflowState>("state");

export interface ProcessInvoiceInput {
  invoiceId: string;
  /** How long a review can sit before it is escalated. Shortened in tests. */
  reviewSla?: Duration;
}

export async function processInvoice({ invoiceId, reviewSla = "24 hours" }: ProcessInvoiceInput): Promise<string> {
  const state: InvoiceWorkflowState = { stage: "extracting", escalated: false, sendAfter: null };
  let decision: ReviewDecision | undefined;

  setHandler(stateQuery, () => state);
  setHandler(reviewSignal, (d) => {
    // Only the first decision while waiting counts. A double-click in the UI is ignored.
    if (state.stage === "awaiting_review" && !decision) decision = d;
    else log.warn("review signal ignored", { stage: state.stage });
  });

  // 1. Extract. Failure here is not fatal: a person can still read the PDF.
  await db.markStatus(invoiceId, "extracting");
  let needsReview = false;
  try {
    await llm.extract(invoiceId);
    state.stage = "assessing";
    const { route } = await db.assess(invoiceId);
    needsReview = route === "review";
  } catch (err) {
    if (err instanceof ActivityFailure && err.cause instanceof ApplicationFailure && err.cause.type === "ExtractionError") {
      await db.recordExtractionFailure(invoiceId, err.cause.message);
      needsReview = true;
    } else {
      throw err;
    }
  }

  // 2. Human in the loop when anything needs explaining.
  if (needsReview) {
    state.stage = "awaiting_review";
    await db.markStatus(invoiceId, "needs_review");
    const decidedInTime = await condition(() => decision !== undefined, reviewSla);
    if (!decidedInTime) {
      state.escalated = true;
      await db.markStatus(invoiceId, "escalated", { afterSla: reviewSla });
      await condition(() => decision !== undefined); // keeps waiting, now flagged
    }
    const d = decision!;
    await db.applyReview(invoiceId, d);
    if (d.action === "reject") {
      await db.markStatus(invoiceId, "rejected", { by: d.reviewer });
      state.stage = "done";
      state.outcome = "rejected";
      return "rejected";
    }
    await db.markStatus(invoiceId, "approved", { by: d.reviewer });
  } else {
    await db.markStatus(invoiceId, "auto_approved");
  }

  // 3. Shape it for the customer, then respect their invoicing day.
  state.stage = "preparing";
  const { sendAfter } = await db.prepareCustomerInvoice(invoiceId);
  if (sendAfter) {
    state.stage = "waiting_for_send_day";
    state.sendAfter = sendAfter;
    await db.markStatus(invoiceId, "scheduled", { sendAfter });
    // A durable timer: survives worker restarts and deploys, costs nothing while waiting.
    await sleep(Math.max(0, new Date(sendAfter).getTime() - Date.now()));
  }

  await db.post(invoiceId);
  state.stage = "done";
  state.outcome = "posted";
  return "posted";
}
