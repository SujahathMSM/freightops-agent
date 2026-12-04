import { zodToJsonSchema } from "zod-to-json-schema";
import { normalizeContainerNumber } from "./containers";
import type { ChatMessage, StructuredLlm } from "./llm/types";
import { ChargeCode, ExtractedInvoice } from "./schemas";

/** Thrown when the model's output still fails the schema after one repair attempt. Not worth retrying. */
export class ExtractionError extends Error {
  constructor(
    message: string,
    readonly lastOutput: string,
  ) {
    super(message);
    this.name = "ExtractionError";
  }
}

// The cast avoids a TS "excessively deep" error between zod 3.25 and zod-to-json-schema's types; runtime is unaffected.
const JSON_SCHEMA = zodToJsonSchema(ExtractedInvoice as unknown as Parameters<typeof zodToJsonSchema>[0], {
  $refStrategy: "none",
});

const SYSTEM_PROMPT = `You extract data from freight carrier invoices. Return JSON only, matching the schema.

Rules:
- Copy each charge description exactly as printed. Do not merge or split lines.
- Amounts are plain numbers. Invoices may use European formatting: "1.850,00" means 1850.00.
- statedTotal is the total printed on the invoice. Copy it; never calculate it.
- containerNumber: remove spaces and dashes, e.g. "MSKU 123456-7" -> "MSKU1234567".
- If the currency is shown as a symbol, "$" is USD and "€" is EUR.
- Pick a code for each line:
  OCEAN_FREIGHT: base sea freight, basic ocean rate
  BAF: bunker / fuel surcharge
  THC_ORIGIN: terminal or port handling at the origin / loading port
  THC_DEST: terminal or port handling at the destination / discharge port
  DOC_FEE: documentation, bill of lading fee
  ISPS: port security surcharge
  CUSTOMS_CLEARANCE: customs brokerage, clearance, filing
  DRAYAGE: trucking between port and warehouse
  DEMURRAGE: container stored at the terminal past free time
  DETENTION: container kept outside the terminal past free time
  UNKNOWN: anything you cannot place with confidence. Prefer UNKNOWN over guessing.`;

/** Normalizes a charge description so "Bunker Adj. Factor" and "bunker adj factor" hit the same memory entry. */
export function descriptionKey(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

export function aliasKey(carrier: string, description: string): string {
  return `${descriptionKey(carrier)}|${descriptionKey(description)}`;
}

export interface ExtractionResult {
  invoice: ExtractedInvoice;
  /** Line indexes whose code came from learned memory instead of the model. */
  aliasLines: number[];
  repaired: boolean;
  model: string;
}

function parse(raw: string): { ok: true; value: ExtractedInvoice } | { ok: false; error: string } {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (e) {
    return { ok: false, error: `Not valid JSON: ${(e as Error).message}` };
  }
  const result = ExtractedInvoice.safeParse(json);
  if (result.success) return { ok: true, value: result.data };
  return {
    ok: false,
    error: result.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; "),
  };
}

/**
 * Text in, validated structure out.
 * 1. Ask the model with a schema-constrained request (temperature 0).
 * 2. If the output fails validation, send the errors back once and ask for a fix.
 *    Retrying the same prompt at temperature 0 would just return the same answer.
 * 3. Overwrite charge codes with anything an operator has taught us for this carrier.
 */
export async function extractInvoice(
  documentText: string,
  llm: StructuredLlm,
  aliases: Map<string, ChargeCode> = new Map(),
): Promise<ExtractionResult> {
  const messages: ChatMessage[] = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: `<invoice>\n${documentText}\n</invoice>` },
  ];

  let raw = await llm.completeJson(messages, JSON_SCHEMA);
  let parsed = parse(raw);
  let repaired = false;

  if (!parsed.ok) {
    repaired = true;
    raw = await llm.completeJson(
      [
        ...messages,
        { role: "assistant", content: raw },
        {
          role: "user",
          content: `That output failed validation: ${parsed.error}\nReturn the corrected JSON for the same invoice.`,
        },
      ],
      JSON_SCHEMA,
    );
    parsed = parse(raw);
    if (!parsed.ok) throw new ExtractionError(`Extraction failed after repair: ${parsed.error}`, raw);
  }

  const invoice: ExtractedInvoice = {
    ...parsed.value,
    containerNumber: normalizeContainerNumber(parsed.value.containerNumber),
    statedTotal: Math.round(parsed.value.statedTotal * 100) / 100,
    lines: parsed.value.lines.map((l) => ({ ...l, amount: Math.round(l.amount * 100) / 100 })),
  };

  const aliasLines: number[] = [];
  invoice.lines.forEach((line, i) => {
    const learned = aliases.get(aliasKey(invoice.carrier, line.description));
    if (learned) {
      line.code = learned;
      aliasLines.push(i);
    }
  });

  return { invoice, aliasLines, repaired, model: llm.name };
}
