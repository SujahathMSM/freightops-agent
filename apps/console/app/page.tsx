import Link from "next/link";
import { listInvoices } from "@freightops/core/src/db";
import { submitInvoice } from "./actions";

export const dynamic = "force-dynamic";

const fmt = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export default async function Queue({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const { view = "review" } = await searchParams;
  const all = await listInvoices();
  const waiting = all.filter((i) => i.status === "needs_review" || i.status === "escalated");
  const rows = view === "review" ? waiting : all;

  return (
    <>
      <h1>Invoice queue</h1>
      <p className="sub">
        {waiting.length} waiting for a person · {all.filter((i) => i.status === "auto_approved" || i.status === "posted").length} handled
        without one · {all.length} total
      </p>

      <div className="tabs">
        <Link href="/?view=review" className={view === "review" ? "on" : ""}>Needs a person ({waiting.length})</Link>
        <Link href="/?view=all" className={view === "all" ? "on" : ""}>All ({all.length})</Link>
      </div>

      <table>
        <thead>
          <tr>
            <th>Status</th>
            <th>Document</th>
            <th>Carrier</th>
            <th>Invoice no.</th>
            <th>Customer</th>
            <th className="num">Total</th>
            <th>Why it is here</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((inv) => (
            <tr key={inv.id}>
              <td><span className={`badge ${inv.status}`}>{inv.status.replace("_", " ")}</span></td>
              <td><Link href={`/invoices/${inv.id}`}>{inv.source_name}</Link></td>
              <td>{inv.carrier ?? <span className="muted">-</span>}</td>
              <td>{inv.invoice_number ?? <span className="muted">-</span>}</td>
              <td>{inv.customer_name ?? <span className="muted">-</span>}</td>
              <td className="num">
                {inv.extraction ? `${inv.extraction.currency} ${fmt(inv.extraction.statedTotal)}` : "-"}
              </td>
              <td className="memo">{inv.findings.map((f) => f.type).join(", ") || (inv.route_reasons[0] ?? "")}</td>
            </tr>
          ))}
          {rows.length === 0 && (
            <tr><td colSpan={7} className="muted">Nothing here. Run <code>npm run ingest</code> or paste an invoice below.</td></tr>
          )}
        </tbody>
      </table>

      <h2>Paste an invoice</h2>
      <form action={submitInvoice} className="panel" style={{ display: "grid", gap: 8 }}>
        <textarea name="text" rows={8} placeholder="Paste the invoice text (as it arrives by email or from OCR)…" />
        <div><button className="primary" type="submit">Process</button></div>
      </form>
    </>
  );
}
