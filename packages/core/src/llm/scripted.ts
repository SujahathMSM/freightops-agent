import type { ChatMessage, StructuredLlm } from "./types";

/**
 * Test double: returns pre-written responses in order and records what it was sent.
 * Lets tests cover the repair loop and alias memory without a model.
 */
export class ScriptedLlm implements StructuredLlm {
  readonly name = "scripted";
  readonly calls: ChatMessage[][] = [];

  constructor(private readonly responses: Array<string | ((messages: ChatMessage[]) => string)>) {}

  async completeJson(messages: ChatMessage[]): Promise<string> {
    this.calls.push(messages);
    const next = this.responses[this.calls.length - 1];
    if (next === undefined) throw new Error("ScriptedLlm ran out of responses");
    return typeof next === "function" ? next(messages) : next;
  }
}
