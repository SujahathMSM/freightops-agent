import { CHARGE_LABELS, type CustomerRule } from "@freightops/core";
import { listAliases, listCustomers } from "@freightops/core/src/db";

export const dynamic = "force-dynamic";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function describe(rule: CustomerRule): string {
  switch (rule.kind) {
    case "merge_lines":
      return `Merge ${rule.codes.map((c) => CHARGE_LABELS[c]).join(" + ")} into one line "${rule.label}"`;
    case "rename_line":
      return `Show ${CHARGE_LABELS[rule.code]} as "${rule.label}"`;
    case "send_on_weekday":
      return `Only send invoices on ${DAYS[rule.weekday]}`;
    case "auto_approve_max":
      return `Anything above ${rule.amount.toLocaleString()} needs a person`;
  }
}

export default async function Memory() {
  const [customers, aliases] = await Promise.all([listCustomers(), listAliases()]);
  return (
    <>
      <h1>Customers &amp; memory</h1>
      <p className="sub">What the agent knows besides the invoice itself: each customer&apos;s preferences, and charge wording operators have taught it.</p>

      <h2>Customer rules</h2>
      <table>
        <thead><tr><th>Customer</th><th>Rules</th></tr></thead>
        <tbody>
          {customers.map((c) => (
            <tr key={c.id}>
              <td>{c.name}</td>
              <td>{c.rules.length ? <ul style={{ margin: 0, paddingLeft: 18 }}>{c.rules.map((r, i) => <li key={i}>{describe(r)}</li>)}</ul> : <span className="muted">Defaults</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2>Learned charge wording</h2>
      <table>
        <thead><tr><th>Carrier</th><th>Wording on invoice</th><th>Treated as</th><th>Taught by</th><th>When</th></tr></thead>
        <tbody>
          {aliases.map((a) => (
            <tr key={`${a.carrier_key}|${a.description_key}`}>
              <td>{a.carrier_key}</td>
              <td>{a.description_example}</td>
              <td>{a.code}</td>
              <td>{a.created_by}</td>
              <td>{a.created_at.toISOString().slice(0, 10)}</td>
            </tr>
          ))}
          {aliases.length === 0 && (
            <tr><td colSpan={5} className="muted">Nothing learned yet. Correct a charge type while reviewing an invoice and it shows up here.</td></tr>
          )}
        </tbody>
      </table>
    </>
  );
}
