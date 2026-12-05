/**
 * Shared HTTP behaviour for hosted model APIs:
 * - retries 429 and 5xx a few times, honouring Retry-After when the provider sends it
 * - optional pacing (LLM_MIN_INTERVAL_MS) for free tiers with requests-per-minute limits
 * Other 4xx errors are thrown immediately: a bad key or a bad request won't fix itself.
 */

let lastRequestAt = 0;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class LlmHttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
    provider: string,
  ) {
    super(`${provider} ${status}: ${body.slice(0, 500)}`);
    this.name = "LlmHttpError";
  }
}

export async function postJson(
  provider: string,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  timeoutMs = Number(process.env.LLM_TIMEOUT_MS ?? 120_000),
): Promise<unknown> {
  const minInterval = Number(process.env.LLM_MIN_INTERVAL_MS ?? 0);
  const maxAttempts = 4;

  for (let attempt = 1; ; attempt++) {
    const wait = lastRequestAt + minInterval - Date.now();
    if (wait > 0) await sleep(wait);
    lastRequestAt = Date.now();

    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.ok) return res.json();

    const text = await res.text();
    const retryable = res.status === 429 || res.status >= 500;
    if (!retryable || attempt >= maxAttempts) throw new LlmHttpError(res.status, text, provider);

    const retryAfter = Number(res.headers.get("retry-after"));
    const backoff = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 2000 * 2 ** (attempt - 1);
    await sleep(Math.min(backoff, 60_000));
  }
}

/** zod-to-json-schema adds a "$schema" key that some providers reject. */
export function stripMeta(schema: object): Record<string, unknown> {
  const { $schema: _ignored, ...rest } = schema as Record<string, unknown>;
  return rest;
}
