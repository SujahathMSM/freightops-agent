"use server";

import { CHARGE_CODES, ReviewDecision, type ChargeCode } from "@freightops/core";
import { createInvoice, getInvoice, setWorkflowId } from "@freightops/core/src/db";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { TASK_QUEUE, temporal } from "@/lib/temporal";

/** Paste an invoice -> store it -> start its workflow. Same path the email inbox would take. */
export async function submitInvoice(formData: FormData) {
  const text = String(formData.get("text") ?? "").trim();
  if (!text) return;
  const id = await createInvoice(`pasted-${new Date().toISOString().slice(0, 19)}`, text);
  const workflowId = `invoice-${id}`;
  const client = await temporal();
  await client.workflow.start("processInvoice", { taskQueue: TASK_QUEUE, workflowId, args: [{ invoiceId: id }] });
  await setWorkflowId(id, workflowId);
  redirect(`/invoices/${id}`);
}

/**
 * Sends the operator's decision to the waiting workflow as a signal. The
 * workflow, not this handler, writes the outcome, so a decision can never
 * land on an invoice that is not actually waiting for one.
 */
export async function reviewInvoice(action: "approve" | "reject", formData: FormData) {
  const id = String(formData.get("id"));
  const inv = await getInvoice(id);
  if (!inv?.workflow_id) throw new Error("invoice has no workflow");

  const corrections: Record<string, ChargeCode> = {};
  inv.extraction?.lines.forEach((line, i) => {
    const picked = formData.get(`code_${i}`);
    if (typeof picked === "string" && picked !== line.code && (CHARGE_CODES as readonly string[]).includes(picked)) {
      corrections[String(i)] = picked as ChargeCode;
    }
  });

  const decision = ReviewDecision.parse({
    action,
    reviewer: String(formData.get("reviewer") ?? "").trim() || "operator",
    note: String(formData.get("note") ?? "").trim() || undefined,
    codeCorrections: Object.keys(corrections).length ? corrections : undefined,
  });

  const client = await temporal();
  await client.workflow.getHandle(inv.workflow_id).signal("review", decision);

  // The workflow applies the decision within a moment; wait briefly so the page shows the result.
  for (let i = 0; i < 20; i++) {
    const now = await getInvoice(id);
    if (now && now.status !== "needs_review" && now.status !== "escalated") break;
    await new Promise((r) => setTimeout(r, 150));
  }
  revalidatePath("/");
  redirect(`/invoices/${id}`);
}
