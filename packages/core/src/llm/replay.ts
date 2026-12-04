import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ChatMessage, StructuredLlm } from "./types";

/**
 * Demo-only stand-in for a model: for invoices from the eval dataset it returns
 * the labelled answer, for anything else it returns "{}" (which then fails
 * validation and goes to a human, exactly like a bad model output would).
 *
 * Use it to run the workflow and console without a GPU. It says nothing
 * about extraction quality; `npm run eval:e2e` with Ollama does.
 */
export class ReplayLlm implements StructuredLlm {
  readonly name = "replay";
  private readonly answers = new Map<string, string>();

  constructor(datasetDir: string) {
    const labels = JSON.parse(readFileSync(join(datasetDir, "labels.json"), "utf8")) as Array<{
      file: string;
      expected: unknown;
    }>;
    for (const l of labels) {
      const text = readFileSync(join(datasetDir, "invoices", l.file), "utf8").trim();
      this.answers.set(text, JSON.stringify(l.expected));
    }
  }

  async completeJson(messages: ChatMessage[]): Promise<string> {
    const user = messages.find((m) => m.role === "user")?.content ?? "";
    const doc = user.replace(/^<invoice>\n/, "").replace(/\n<\/invoice>$/, "").trim();
    return this.answers.get(doc) ?? "{}";
  }
}
