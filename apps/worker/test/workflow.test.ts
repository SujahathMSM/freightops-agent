import { join } from "node:path";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { ApplicationFailure } from "@temporalio/activity";
import { Worker } from "@temporalio/worker";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Activities } from "../src/activities";
import { processInvoice, reviewSignal, stateQuery } from "../src/workflows";

/**
 * Workflow logic against Temporal's time-skipping test server: a 24-hour SLA
 * or a wait until Friday completes in milliseconds. Activities are fakes that
 * record calls, so these tests are about orchestration only.
 */

let env: TestWorkflowEnvironment;
beforeAll(async () => {
  env = await TestWorkflowEnvironment.createTimeSkipping();
}, 120_000);
afterAll(async () => {
  await env?.teardown();
});

function fakeActivities(opts: { route?: "auto_approve" | "review"; sendAfterMs?: number; extractFails?: boolean }) {
  const calls: string[] = [];
  const acts: Activities = {
    async markStatus(_id, status) {
      calls.push(`status:${status}`);
    },
    async extract() {
      calls.push("extract");
      if (opts.extractFails) throw ApplicationFailure.nonRetryable("schema still invalid", "ExtractionError");
    },
    async assess() {
      calls.push("assess");
      return { route: opts.route ?? "auto_approve", reasons: [] };
    },
    async recordExtractionFailure() {
      calls.push("recordExtractionFailure");
    },
    async applyReview(_id, d) {
      calls.push(`review:${d.action}`);
    },
    async prepareCustomerInvoice() {
      calls.push("prepare");
      return { sendAfter: opts.sendAfterMs ? new Date(Date.now() + opts.sendAfterMs).toISOString() : null };
    },
    async post() {
      calls.push("post");
    },
  };
  return { acts, calls };
}

async function run(
  name: string,
  acts: Activities,
  drive: (handle: Awaited<ReturnType<typeof env.client.workflow.start>>) => Promise<void> = async () => {},
) {
  const worker = await Worker.create({
    connection: env.nativeConnection,
    taskQueue: name,
    workflowsPath: join(__dirname, "../src/workflows.ts"),
    activities: acts,
  });
  return worker.runUntil(async () => {
    const handle = await env.client.workflow.start(processInvoice, {
      taskQueue: name,
      workflowId: `wf-${name}`,
      args: [{ invoiceId: name }],
    });
    await drive(handle);
    return handle.result();
  });
}

describe("processInvoice", () => {
  it("posts a clean invoice without a human", async () => {
    const { acts, calls } = fakeActivities({ route: "auto_approve" });
    expect(await run("clean", acts)).toBe("posted");
    expect(calls).toEqual(["status:extracting", "extract", "assess", "status:auto_approved", "prepare", "post"]);
  }, 60_000);

  it("escalates after the SLA, then honours a late rejection", async () => {
    const { acts, calls } = fakeActivities({ route: "review" });
    const result = await run("escalate", acts, async (handle) => {
      // Let the workflow reach the review stage, then jump past the 24h SLA.
      while ((await handle.query(stateQuery)).stage !== "awaiting_review") await env.sleep(100);
      await env.sleep("25 hours");
      expect((await handle.query(stateQuery)).escalated).toBe(true);
      await handle.signal(reviewSignal, { action: "reject", reviewer: "ops" });
    });
    expect(result).toBe("rejected");
    expect(calls).toContain("status:escalated");
    expect(calls.at(-1)).toBe("status:rejected");
    expect(calls).not.toContain("post");
  }, 60_000);

  it("waits for the customer's invoicing day before posting", async () => {
    const { acts, calls } = fakeActivities({ route: "auto_approve", sendAfterMs: 3 * 24 * 3600_000 });
    expect(await run("sendday", acts)).toBe("posted");
    expect(calls.slice(-2)).toEqual(["status:scheduled", "post"]);
  }, 60_000);

  it("sends a failed extraction to a person instead of failing the workflow", async () => {
    const { acts, calls } = fakeActivities({ extractFails: true });
    const result = await run("badextract", acts, async (handle) => {
      while ((await handle.query(stateQuery)).stage !== "awaiting_review") await env.sleep(100);
      await handle.signal(reviewSignal, { action: "approve", reviewer: "ops" });
    });
    expect(result).toBe("posted");
    expect(calls.filter((c) => c === "extract")).toHaveLength(1); // non-retryable: no blind retries
    expect(calls).toContain("recordExtractionFailure");
  }, 60_000);
});
