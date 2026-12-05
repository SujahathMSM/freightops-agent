import { LlmHttpError, postJson, stripMeta } from "./http";
import type { ChatMessage, StructuredLlm } from "./types";

/**
 * Claude via the Messages API, using structured outputs (`output_config.format`
 * with a JSON schema): the reply text is JSON that matches the schema.
 *
 * Newer Claude models reject a forced tool_choice, which is what older code used
 * for this. If the schema itself is rejected (structured outputs support a subset
 * of JSON Schema), we fall back once to putting the schema in the system prompt;
 * Zod validation and the repair round in extract.ts still guard the shape.
 */
export class AnthropicLlm implements StructuredLlm {
  readonly name: string;
  private useStructuredOutput = true;

  constructor(
    private readonly apiKey: string,
    private readonly model: string,
  ) {
    this.name = `anthropic:${model}`;
  }

  async completeJson(messages: ChatMessage[], jsonSchema: object): Promise<string> {
    try {
      return await this.call(messages, jsonSchema);
    } catch (e) {
      if (this.useStructuredOutput && e instanceof LlmHttpError && e.status === 400) {
        this.useStructuredOutput = false;
        return this.call(messages, jsonSchema);
      }
      throw e;
    }
  }

  private async call(messages: ChatMessage[], jsonSchema: object): Promise<string> {
    const schema = stripMeta(jsonSchema);
    let system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
    if (!this.useStructuredOutput) {
      system += `\n\nReply with only a JSON object matching this JSON Schema, no other text:\n${JSON.stringify(schema)}`;
    }
    const turns = messages.filter((m) => m.role !== "system").map((m) => ({ role: m.role, content: m.content }));

    const body = (await postJson(
      "Anthropic",
      process.env.ANTHROPIC_BASE_URL ?? "https://api.anthropic.com/v1/messages",
      { "x-api-key": this.apiKey, "anthropic-version": "2023-06-01" },
      {
        model: this.model,
        max_tokens: 4096,
        system,
        messages: turns,
        ...(this.useStructuredOutput ? { output_config: { format: { type: "json_schema", schema } } } : {}),
      },
    )) as { content?: Array<{ type: string; text?: string }> };

    const text = (body.content ?? [])
      .filter((c) => c.type === "text")
      .map((c) => c.text ?? "")
      .join("")
      .trim();
    // Strip a ```json fence if the fallback path produced one.
    return text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  }
}
