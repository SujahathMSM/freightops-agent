import { join } from "node:path";
import { ReplayLlm, createLlmFromEnv, type StructuredLlm } from "@freightops/core";

// Load the repo-root .env (API keys, LLM_PROVIDER, ...) if there is one. Real env vars win.
try {
  process.loadEnvFile(join(__dirname, "../../../.env"));
} catch {
  /* no .env: rely on the shell environment */
}

export const TASK_QUEUE = "invoices";
export const TEMPORAL_ADDRESS = process.env.TEMPORAL_ADDRESS ?? "localhost:7233";
export const TEMPORAL_NAMESPACE = process.env.TEMPORAL_NAMESPACE ?? "default";
export const DATASET_DIR = join(__dirname, "../../../evals/dataset");

export function workflowIdFor(invoiceId: string): string {
  return `invoice-${invoiceId}`;
}

/** LLM_PROVIDER=replay is worker-only (demo without a model); everything else comes from core's factory. */
export function createLlm(): StructuredLlm {
  if (process.env.LLM_PROVIDER === "replay") return new ReplayLlm(DATASET_DIR);
  return createLlmFromEnv();
}
