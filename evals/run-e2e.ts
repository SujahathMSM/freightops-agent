import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ExtractionError, OllamaLlm, extractInvoice, type ExtractedInvoice, type FindingType } from "@freightops/core";
import { FindingScore, assess, loadDataset } from "./score";

/**
 * Full pipeline with a real model: invoice text -> LLM extraction -> production checks.
 * Measures two things separately:
 *   1. Field accuracy: did the model read the document correctly?
 *   2. Finding precision/recall: after extraction, did the agent catch the planted problems?
 * A model can misread a number and still end up "correct" by accident, or read
 * everything right and still miss a planted problem, so both are reported.
 *
 *   npm run eval:e2e                      (OLLAMA_MODEL, default qwen2.5:7b)
 *   npm run eval:e2e -- --limit 10
 */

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

function compare(exp: ExtractedInvoice, got: ExtractedInvoice, t: FieldTally) {
  if (got.invoiceNumber.trim() === exp.invoiceNumber) t.invoiceNumber++;
  if (got.containerNumber === exp.containerNumber) t.containerNumber++;
  if (got.currency === exp.currency) t.currency++;
  if (near(got.statedTotal, exp.statedTotal)) t.statedTotal++;
  if (got.lines.length === exp.lines.length) t.lineCount++;
  exp.lines.forEach((line, i) => {
    t.linesExpected++;
    const g = got.lines[i];
    if (g && near(g.amount, line.amount)) t.lineAmounts++;
    if (g && g.code === line.code) t.lineCodes++;
  });
}

async function main() {
  const llm = new OllamaLlm();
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

  for (const item of data) {
    const started = Date.now();
    try {
      const result = await extractInvoice(item.text, llm);
      latencies.push(Date.now() - started);
      if (result.repaired) repaired++;
      compare(item.expected, result.invoice, tally);
      const { findings, route } = assess(result.invoice, seen);
      const actual = [...new Set(findings.map((f) => f.type))] as FindingType[];
      score.add(item.file, item.expectedFindings, actual, route);
      seen.push({ carrier: result.invoice.carrier, invoiceNumber: result.invoice.invoiceNumber });
      perInvoice.push({ file: item.file, expected: item.expectedFindings, actual, route, ms: Date.now() - started });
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
  process.exit(1);
});
