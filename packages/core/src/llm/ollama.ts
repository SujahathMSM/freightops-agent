import type { ChatMessage, StructuredLlm } from "./types";

/**
 * Local model through Ollama's /api/chat. Passing a JSON schema as `format`
 * makes Ollama constrain decoding to that shape (structured outputs), which
 * matters a lot for 3B-8B models that otherwise drift into prose.
 */
export class OllamaLlm implements StructuredLlm {
  readonly name: string;

  constructor(
    private readonly model = process.env.LLM_MODEL ?? process.env.OLLAMA_MODEL ?? "qwen2.5:7b",
    private readonly baseUrl = process.env.OLLAMA_URL ?? "http://localhost:11434",
    private readonly timeoutMs = Number(process.env.OLLAMA_TIMEOUT_MS ?? 180_000),
  ) {
    this.name = `ollama:${model}`;
  }

  async completeJson(messages: ChatMessage[], jsonSchema: object): Promise<string> {
    const res = await fetch(`${this.baseUrl}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: this.model,
        messages,
        format: jsonSchema,
        stream: false,
        options: { temperature: 0 },
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) {
      // Thrown as a plain Error: Temporal treats it as retryable (model loading, Ollama restarting).
      throw new Error(`Ollama ${res.status}: ${await res.text()}`);
    }
    const body = (await res.json()) as { message?: { content?: string } };
    const content = body.message?.content;
    if (!content) throw new Error("Ollama returned an empty message");
    return content;
  }
}
