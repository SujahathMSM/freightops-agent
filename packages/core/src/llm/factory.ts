import { AnthropicLlm } from "./anthropic";
import { OllamaLlm } from "./ollama";
import { OpenAICompatibleLlm, type JsonMode } from "./openai-compatible";
import type { StructuredLlm } from "./types";

/**
 * Picks the model from environment variables, so the worker and the evals use
 * the same switch:
 *
 *   LLM_PROVIDER = ollama | anthropic | mistral | meta | llama | groq | openai-compatible
 *   LLM_MODEL    = optional override of the provider's default model
 *
 * API keys come from the provider's usual variable (ANTHROPIC_API_KEY, MISTRAL_API_KEY,
 * MODEL_API_KEY for Meta Model API, LLAMA_API_KEY, GROQ_API_KEY). Put them in .env (git-ignored), never in code.
 */
export function createLlmFromEnv(env: NodeJS.ProcessEnv = process.env): StructuredLlm {
  const provider = env.LLM_PROVIDER ?? "ollama";
  const model = env.LLM_MODEL;
  const jsonMode = env.LLM_JSON_MODE as JsonMode | undefined;

  const key = (name: string) => {
    const v = env[name];
    if (!v) throw new Error(`LLM_PROVIDER=${provider} needs ${name} (set it in .env)`);
    return v;
  };

  switch (provider) {
    case "ollama":
      return new OllamaLlm(model ?? env.OLLAMA_MODEL ?? "qwen2.5:7b");
    case "anthropic":
      return new AnthropicLlm(key("ANTHROPIC_API_KEY"), model ?? "claude-sonnet-5-5");
    case "mistral":
      return new OpenAICompatibleLlm({
        provider: "mistral",
        baseUrl: "https://api.mistral.ai/v1",
        apiKey: key("MISTRAL_API_KEY"),
        model: model ?? "mistral-large-4",
        jsonMode,
      });
    case "meta": // Meta Model API (dev.meta.ai): Muse models, OpenAI-compatible chat completions
      return new OpenAICompatibleLlm({
        provider: "meta",
        baseUrl: "https://api.meta.ai/v1",
        apiKey: key("MODEL_API_KEY"),
        model: model ?? "muse-wonder-1.0",
        jsonMode,
      });
    case "llama": // older Meta Llama API (api.llama.com), OpenAI-compatible surface
      return new OpenAICompatibleLlm({
        provider: "llama",
        baseUrl: "https://api.llama.com/compat/v1",
        apiKey: key("LLAMA_API_KEY"),
        model: model ?? "Llama-4-Maverick-17B-128E-Instruct-FP8",
        jsonMode,
      });
    case "groq": // fast hosted Llama models; a common alternative while Meta's API is in preview
      return new OpenAICompatibleLlm({
        provider: "groq",
        baseUrl: "https://api.groq.com/openai/v1",
        apiKey: key("GROQ_API_KEY"),
        model: model ?? "llama-3.3-70b-versatile",
        jsonMode: jsonMode ?? "json_object",
      });
    case "openai-compatible":
      return new OpenAICompatibleLlm({
        provider: env.OPENAI_COMPAT_NAME ?? "openai-compatible",
        baseUrl: key("OPENAI_COMPAT_BASE_URL"),
        apiKey: key("OPENAI_COMPAT_API_KEY"),
        model: model ?? key("OPENAI_COMPAT_MODEL"),
        jsonMode,
      });
    default:
      throw new Error(`Unknown LLM_PROVIDER "${provider}"`);
  }
}
