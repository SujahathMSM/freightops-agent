import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FindingScore, assess, loadDataset } from "./score";

/**
 * Deterministic layer only: feeds the labelled (correct) extraction into the
 * production checks and compares findings with what was planted. No model,
 * runs in CI on every PR. If someone loosens a check, this fails.
 */
const data = loadDataset();
const score = new FindingScore();
const seen: Array<{ carrier: string; invoiceNumber: string }> = [];

for (const item of data) {
  const { findings, route } = assess(item.expected, seen);
  score.add(item.file, item.expectedFindings, [...new Set(findings.map((f) => f.type))], route);
  seen.push({ carrier: item.expected.carrier, invoiceNumber: item.expected.invoiceNumber });
}

const report = `# Rules eval (${data.length} invoices, labelled extraction)\n\n${score.markdown()}\n`;
console.log(report);
mkdirSync(join(__dirname, "results"), { recursive: true });
writeFileSync(join(__dirname, "results", "rules.md"), report);

const t = score.totals();
if (t.fp > 0 || t.fn > 0 || score.unsafeAutoApprovals.length > 0) {
  console.error("Rules eval failed: the deterministic checks must match the labels exactly.");
  process.exit(1);
}
