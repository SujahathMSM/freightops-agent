import { readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { createInvoice, closeDb, setWorkflowId } from "@freightops/core/src/db";
import { Client, Connection } from "@temporalio/client";
import type { Duration } from "@temporalio/common";
import { DATASET_DIR, TASK_QUEUE, TEMPORAL_ADDRESS, TEMPORAL_NAMESPACE, workflowIdFor } from "./config";
import type { processInvoice } from "./workflows";

/**
 * Stand-in for the inbox: stores each invoice document and starts one workflow per invoice.
 *   npm run ingest                      -> every invoice in evals/dataset/invoices
 *   npm run ingest -- path/a.txt dir/   -> specific files or folders
 *   npm run ingest -- --limit 5
 */
async function main() {
  const args = process.argv.slice(2);
  const limitIdx = args.indexOf("--limit");
  const limit = limitIdx >= 0 ? Number(args.splice(limitIdx, 2)[1]) : Infinity;
  const reviewSla = process.env.REVIEW_SLA as Duration | undefined; // e.g. "2 minutes" to see escalation in a demo

  // npm runs workspace scripts from apps/worker; resolve paths from where the command was typed.
  const base = process.env.INIT_CWD ?? process.cwd();
  const targets = args.length > 0 ? args.map((a) => resolve(base, a)) : [join(DATASET_DIR, "invoices")];
  const files = targets
    .flatMap((t) => (statSync(t).isDirectory() ? readdirSync(t).sort().map((f) => join(t, f)) : [t]))
    .filter((f) => f.endsWith(".txt"))
    .slice(0, limit);

  const client = new Client({
    connection: await Connection.connect({ address: TEMPORAL_ADDRESS }),
    namespace: TEMPORAL_NAMESPACE,
  });

  for (const file of files) {
    const id = await createInvoice(basename(file), readFileSync(file, "utf8"));
    const workflowId = workflowIdFor(id);
    await client.workflow.start<typeof processInvoice>("processInvoice", {
      taskQueue: TASK_QUEUE,
      workflowId,
      args: [{ invoiceId: id, ...(reviewSla ? { reviewSla } : {}) }],
    });
    await setWorkflowId(id, workflowId);
    console.log(`${basename(file)} -> ${workflowId}`);
  }
  await closeDb();
  await client.connection.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
