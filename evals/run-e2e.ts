import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ExtractionError, createLlmFromEnv, extractInvoice, type ExtractedInvoice, type FindingType } from "@freightops/core";
import { FindingScore, assess, loadDataset } from "./score";

/**
 * Full pipeline with a real model: invoice text -> LLM extraction -> production checks.
 * Measures two things separately:
 *   1. Field accuracy: did the model read the document correctly?
 *   2. Finding precision/recall: after extraction, did the agent catch the planted problems?
 * A model can misread a number and still end up "correct" by accident, or read
 * everything right and still miss a planted problem, so both are reported.
 *
 *   npm run eval:e2e                      (model from LLM_PROVIDER / LLM_MODEL, see .env.example)
 *   npm run eval:e2e -- --limit 10
 */

try {
  process.loadEnvFile(join(__dirname, "..", ".env"));
} catch {
  /* no .env: use the shell environment */
}

const args = process.argv.slice(2);
const limitIdx = args.indexOf("--limit");
const limit = limitIdx >= 0 ? Number(args[limitIdx + 1]) : Infinity;

interface FieldTally {
  invoiceNumber: number;
  containerNumber: number;
  currency: number;
  statedTotal: number;
  lineCount: number;
  lineAmounts: number; // lines whose amount matches the expected line in the same position
  lineCodes: number; // same, for the charge code
  linesExpected: number;
}

const near = (a: number, b: number) => Math.abs(a - b) < 0.011;

/** Scores one extraction and returns a readable list of what was misread. */
function compare(exp: ExtractedInvoice, got: ExtractedInvoice, t: FieldTally): string[] {
  const misreads: string[] = [];
  const field = (name: keyof FieldTally, ok: boolean, e: unknown, g: unknown) => {
    if (ok) t[name]++;
    else misreads.push(`${name}: expected ${JSON.stringify(e)}, got ${JSON.stringify(g)}`);
  };
  field("invoiceNumber", got.invoiceNumber.trim() === exp.invoiceNumber, exp.invoiceNumber, got.invoiceNumber);
  field("containerNumber", got.containerNumber === exp.containerNumber, exp.containerNumber, got.containerNumber);
  field("currency", got.currency === exp.currency, exp.currency, got.currency);
  field("statedTotal", near(got.statedTotal, exp.statedTotal), exp.statedTotal, got.statedTotal);
  field("lineCount", got.lines.length === exp.lines.length, exp.lines.length, got.lines.length);
  exp.lines.forEach((line, i) => {
    t.linesExpected++;
    const g = got.lines[i];
    if (g && near(g.amount, line.amount)) t.lineAmounts++;
    else misreads.push(`line ${i + 1} amount: expected ${line.amount}, got ${g?.amount}`);
    if (g && g.code === line.code) t.lineCodes++;
    else misreads.push(`line ${i + 1} code ("${line.description}"): expected ${line.code}, got ${g?.code}`);
  });
  return misreads;
}

async function main() {
  const llm = createLlmFromEnv();
  const data = loadDataset().slice(0, limit);
  const score = new FindingScore();
  const tally: FieldTally = {
    invoiceNumber: 0, containerNumber: 0, currency: 0, statedTotal: 0,
    lineCount: 0, lineAmounts: 0, lineCodes: 0, linesExpected: 0,
  };
  const failures: string[] = [];
  const latencies: number[] = [];
  let repaired = 0;
  const seen: Array<{ carrier: string; invoiceNumber: string }> = [];
  const perInvoice: unknown[] = [];
  const allMisreads: string[] = [];

  for (const item of data) {
    const started = Date.now();
    try {
      const result = await extractInvoice(item.text, llm);
      latencies.push(Date.now() - started);
      if (result.repaired) repaired++;
      const misreads = compare(item.expected, result.invoice, tally);
      allMisreads.push(...misreads.map((m) => `${item.file}: ${m}`));
      const { findings, route } = assess(result.invoice, seen);
      const actual = [...new Set(findings.map((f) => f.type))] as FindingType[];
      score.add(item.file, item.expectedFindings, actual, route);
      seen.push({ carrier: result.invoice.carrier, invoiceNumber: result.invoice.invoiceNumber });
      perInvoice.push({ file: item.file, expected: item.expectedFindings, actual, route, misreads, ms: Date.now() - started });
      process.stdout.write(".");
    } catch (e) {
      if (!(e instanceof ExtractionError)) throw e;
      // In production this goes to a person, so it is never an unsafe auto-approval.
      failures.push(item.file);
      score.add(item.file, item.expectedFindings, ["EXTRACTION_FAILED"], "review");
      seen.push({ carrier: item.expected.carrier, invoiceNumber: item.expected.invoiceNumber });
      process.stdout.write("x");
    }
  }
  process.stdout.write("\n");

  const n = data.length;
  const pct = (x: number, d = n) => `${((x / d) * 100).toFixed(1)}%`;
  const sorted = [...latencies].sort((a, b) => a - b);
  const p50 = sorted[Math.floor(sorted.length / 2)] ?? 0;

  const report = `# End-to-end eval: ${llm.name} (${n} invoices)

## Extraction accuracy
| Field | Correct |
|---|---:|
| Invoice number | ${pct(tally.invoiceNumber)} |
| Container number | ${pct(tally.containerNumber)} |
| Currency | ${pct(tally.currency)} |
| Stated total | ${pct(tally.statedTotal)} |
| Line count | ${pct(tally.lineCount)} |
| Line amounts | ${pct(tally.lineAmounts, tally.linesExpected)} |
| Line charge codes | ${pct(tally.lineCodes, tally.linesExpected)} |

Extraction failures (sent to a person): ${failures.length}${failures.length ? ` (${failures.join(", ")})` : ""}
Needed a repair round: ${repaired}
Median latency: ${(p50 / 1000).toFixed(1)}s per invoice

## Misreads
${allMisreads.length ? allMisreads.slice(0, 40).map((m) => `- ${m}`).join("\n") : "None."}${allMisreads.length > 40 ? `\n- ...and ${allMisreads.length - 40} more (see the .json file)` : ""}

## Findings after extraction
${score.markdown()}
`;
  console.log(report);
  const dir = join(__dirname, "results");
  mkdirSync(dir, { recursive: true });
  const slug = llm.name.replace(/[^a-z0-9.]+/gi, "-");
  writeFileSync(join(dir, `e2e-${slug}.md`), report);
  writeFileSync(join(dir, `e2e-${slug}.json`), JSON.stringify(perInvoice, null, 2));
}

main().catch((e) => {
  console.error(e);
  // exitCode instead of exit(): lets open HTTP sockets close cleanly (avoids a libuv assertion on Windows)
  process.exitCode = 1;
});
