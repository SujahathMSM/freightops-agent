import { notFound } from "next/navigation";
import { CHARGE_CODES, type Finding } from "@freightops/core";
import { getEvents, getInvoice } from "@freightops/core/src/db";
import { reviewInvoice } from "../../actions";

export const dynamic = "force-dynamic";

const fmt = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export default async function InvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const inv = await getInvoice(id);
  if (!inv) notFound();
  const events = await getEvents(id);

  const reviewable = inv.status === "needs_review" || inv.status === "escalated";
  const lineFindings = new Map<number, Finding[]>();
  for (const f of inv.findings) {
    if (f.lineIndex === undefined) continue;
    lineFindings.set(f.lineIndex, [...(lineFindings.get(f.lineIndex) ?? []), f]);
  }
  const ex = inv.extraction;

  return (
    <>
      <h1>
        {inv.carrier ?? "Unread invoice"} {inv.invoice_number && <span className="muted">· {inv.invoice_number}</span>}
      </h1>
      <p className="sub">
        <span className={`badge ${inv.status}`}>{inv.status.replace("_", " ")}</span>{" "}
        {inv.source_name} · received {inv.received_at.toISOString().slice(0, 16).replace("T", " ")} UTC
        {inv.model && <> · read by {inv.model}</>}
      </p>

      <div className="grid">
        <section>
          <h2 style={{ marginTop: 0 }}>Original document</h2>
          <pre className="doc">{inv.document_text}</pre>
        </section>

        <section>
          {inv.findings.length > 0 && (
            <>
              <h2 style={{ marginTop: 0 }}>What the agent found</h2>
              <ul className="findings">
                {inv.findings.map((f, i) => (
                  <li key={i} className={f.severity}>
                    <b>{f.type}</b> · {f.message}
                  </li>
                ))}
              </ul>
            </>
          )}
          {inv.findings.length === 0 && inv.route_reasons.length > 0 && (
            <ul className="findings">
              {inv.route_reasons.map((r, i) => <li key={i} className="warning">{r}</li>)}
            </ul>
          )}

          {ex && (
            <>
              <h2>Extracted</h2>
              <dl className="kv panel">
                <dt>Container</dt><dd>{ex.containerNumber}</dd>
                <dt>Shipment</dt><dd>{inv.shipment_id ?? <span className="muted">not matched</span>}</dd>
                <dt>Customer</dt><dd>{inv.customer_name ?? <span className="muted">-</span>}</dd>
                <dt>Stated total</dt><dd>{ex.currency} {fmt(ex.statedTotal)}</dd>
              </dl>

              <form className="review">
                <input type="hidden" name="id" value={inv.id} />
                <table>
                  <thead>
                    <tr><th>#</th><th>Description on invoice</th><th>Charge type</th><th className="num">Amount</th></tr>
                  </thead>
                  <tbody>
                    {ex.lines.map((line, i) => {
                      const fs = lineFindings.get(i) ?? [];
                      const sev = fs.some((f) => f.severity === "error") ? "error" : fs.length ? "warning" : "";
                      return (
                        <tr key={i} className={sev ? `flag-${sev}` : ""}>
                          <td>{i + 1}</td>
                          <td>
                            {line.description}
                            {inv.alias_lines.includes(i) && <div className="memo">charge type from operator memory</div>}
                          </td>
                          <td>
                            {reviewable ? (
                              <select name={`code_${i}`} defaultValue={line.code}>
                                {CHARGE_CODES.map((c) => <option key={c} value={c}>{c}</option>)}
                              </select>
                            ) : (
                              line.code
                            )}
                          </td>
                          <td className="num">{fmt(line.amount)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>

                {reviewable && (
                  <div className="panel" style={{ display: "grid", gap: 8 }}>
                    <div className="memo">
                      Changing a charge type teaches the agent: the next {inv.carrier} invoice with the same wording gets that type automatically.
                    </div>
                    <div className="row">
                      <input type="text" name="reviewer" placeholder="Your name" required />
                      <input type="text" name="note" placeholder="Note (e.g. demurrage confirmed by terminal)" style={{ flex: 1 }} />
                    </div>
                    <div className="row">
                      <button className="primary" type="submit" formAction={reviewInvoice.bind(null, "approve")}>Approve</button>
                      <button className="danger" type="submit" formAction={reviewInvoice.bind(null, "reject")}>Reject</button>
                    </div>
                  </div>
                )}
              </form>
            </>
          )}

          {!ex && reviewable && (
            <form className="review panel">
              <input type="hidden" name="id" value={inv.id} />
              <p className="memo">The agent could not read this document. Handle it manually, then record the outcome.</p>
              <div className="row">
                <input type="text" name="reviewer" placeholder="Your name" required />
                <button className="danger" type="submit" formAction={reviewInvoice.bind(null, "reject")}>Reject</button>
              </div>
            </form>
          )}

          {inv.customer_lines && (
            <>
              <h2>Invoice to {inv.customer_name}</h2>
              <table>
                <tbody>
                  {inv.customer_lines.map((l, i) => (
                    <tr key={i}><td>{l.label}</td><td className="memo">{l.codes.join(" + ")}</td><td className="num">{fmt(l.amount)}</td></tr>
                  ))}
                </tbody>
              </table>
              {inv.send_after && inv.status === "scheduled" && (
                <p className="memo">Held until {inv.send_after.toISOString().slice(0, 16).replace("T", " ")} UTC (customer's invoicing day).</p>
              )}
            </>
          )}

          <h2>Audit trail</h2>
          <ol className="timeline">
            {events.map((e) => (
              <li key={e.id}>
                {e.at.toISOString().slice(11, 19)} <b>{e.actor}</b> {e.action}
                {Object.keys(e.detail).length > 0 && <> · {JSON.stringify(e.detail)}</>}
              </li>
            ))}
          </ol>
        </section>
      </div>
    </>
  );
}
