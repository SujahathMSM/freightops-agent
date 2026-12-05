import { LlmHttpError, postJson, stripMeta } from "./http";
import type { ChatMessage, StructuredLlm } from "./types";

export type JsonMode = "json_schema" | "json_object";

/**
 * Any provider that speaks the OpenAI chat-completions format: Mistral, Meta's
 * Llama API (/compat/v1), Groq, OpenRouter, vLLM...
 *
 * Prefers `json_schema` (the provider constrains output to our schema). Some
 * providers/models only support `json_object` (valid JSON, any shape); then the
 * schema goes into the system prompt and Zod validation + the repair round in
 * extract.ts catch shape mistakes. If a json_schema request is rejected with
 * a 400, this falls back to json_object once and stays there.
 */
export class OpenAICompatibleLlm implements StructuredLlm {
  readonly name: string;
  private mode: JsonMode;

  constructor(
    private readonly opts: { provider: string; baseUrl: string; apiKey: string; model: string; jsonMode?: JsonMode },
  ) {
    this.name = `${opts.provider}:${opts.model}`;
    this.mode = opts.jsonMode ?? "json_schema";
  }

  async completeJson(messages: ChatMessage[], jsonSchema: object): Promise<string> {
    try {
      return await this.call(messages, jsonSchema);
    } catch (e) {
      if (this.mode === "json_schema" && e instanceof LlmHttpError && e.status === 400) {
        this.mode = "json_object";
        return this.call(messages, jsonSchema);
      }
      throw e;
    }
  }

  private async call(messages: ChatMessage[], jsonSchema: object): Promise<string> {
    const schema = stripMeta(jsonSchema);
    const msgs =
      this.mode === "json_object"
        ? messages.map((m, i) =>
            i === 0 && m.role === "system"
              ? { ...m, content: `${m.content}\n\nReturn a JSON object matching this JSON Schema:\n${JSON.stringify(schema)}` }
              : m,
          )
        : messages;

    const responseFormat =
      this.mode === "json_schema"
        ? { type: "json_schema", json_schema: { name: "invoice", schema, strict: false } }
        : { type: "json_object" };

    const body = (await postJson(
      this.opts.provider,
      `${this.opts.baseUrl.replace(/\/$/, "")}/chat/completions`,
      { authorization: `Bearer ${this.opts.apiKey}` },
      { model: this.opts.model, messages: msgs, temperature: 0, response_format: responseFormat },
    )) as { choices?: Array<{ message?: { content?: string | Array<{ type?: string; text?: string }> } }> };

    const content = body.choices?.[0]?.message?.content;
    if (typeof content === "string") return content;
    if (Array.isArray(content)) return content.map((p) => p.text ?? "").join("");
    return "";
  }
}
