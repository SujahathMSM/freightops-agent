export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/**
 * The only thing the rest of the code knows about a model: send messages plus a
 * JSON schema, get JSON text back. Swapping Ollama for a hosted model means
 * writing one more class that implements this.
 */
export interface StructuredLlm {
  readonly name: string;
  completeJson(messages: ChatMessage[], jsonSchema: object): Promise<string>;
}
