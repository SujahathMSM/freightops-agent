import { join } from "node:path";
import { OllamaLlm, ReplayLlm, type StructuredLlm } from "@freightops/core";

export const TASK_QUEUE = "invoices";
export const TEMPORAL_ADDRESS = process.env.TEMPORAL_ADDRESS ?? "localhost:7233";
export const TEMPORAL_NAMESPACE = process.env.TEMPORAL_NAMESPACE ?? "default";
export const DATASET_DIR = join(__dirname, "../../../evals/dataset");

export function workflowIdFor(invoiceId: string): string {
  return `invoice-${invoiceId}`;
}

export function createLlm(): StructuredLlm {
  const provider = process.env.LLM_PROVIDER ?? "ollama";
  if (provider === "ollama") return new OllamaLlm();
  if (provider === "replay") return new ReplayLlm(DATASET_DIR);
  throw new Error(`Unknown LLM_PROVIDER "${provider}" (use "ollama" or "replay")`);
}
