import { Pool, types, type PoolClient } from "pg";
import { aliasKey, type ExtractionResult } from "./extract";
import type {
  ChargeCode,
  Customer,
  CustomerInvoiceLine,
  CustomerRule,
  ExtractedInvoice,
  Finding,
  InvoiceStatus,
  ReviewDecision,
  Shipment,
} from "./schemas";
import type { ValidationContext } from "./validate";

// numeric -> number. Amounts here are invoice-sized, well inside float precision.
types.setTypeParser(1700, (v) => Number.parseFloat(v));

let pool: Pool | undefined;
export function db(): Pool {
  pool ??= new Pool({
    connectionString: process.env.DATABASE_URL ?? "postgres://freightops:freightops@127.0.0.1:55432/freightops",
    max: 10,
  });
  return pool;
}

export async function closeDb(): Promise<void> {
  await pool?.end();
  pool = undefined;
}

async function tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const client = await db().connect();
  try {
    await client.query("begin");
    const out = await fn(client);
    await client.query("commit");
    return out;
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    client.release();
  }
}

export interface InvoiceRow {
  id: string;
  seq: number;
  source_name: string;
  document_text: string;
  status: InvoiceStatus;
  carrier: string | null;
  invoice_number: string | null;
  container_number: string | null;
  shipment_id: string | null;
  extraction: ExtractedInvoice | null;
  alias_lines: number[];
  findings: Finding[];
  route_reasons: string[];
  customer_lines: CustomerInvoiceLine[] | null;
  send_after: Date | null;
  workflow_id: string | null;
  model: string | null;
  received_at: Date;
  updated_at: Date;
  customer_name?: string | null;
}

export interface InvoiceEvent {
  id: number;
  actor: string;
  action: string;
  detail: Record<string, unknown>;
  at: Date;
}

// ---------- invoices ----------

export async function createInvoice(sourceName: string, documentText: string): Promise<string> {
  const { rows } = await db().query<{ id: string }>(
    `insert into invoices (source_name, document_text) values ($1, $2) returning id`,
    [sourceName, documentText],
  );
  const id = rows[0]!.id;
  await logEvent(id, "system", "received", { sourceName });
  return id;
}

export async function setWorkflowId(id: string, workflowId: string): Promise<void> {
  await db().query(`update invoices set workflow_id = $2 where id = $1`, [id, workflowId]);
}

export async function getInvoice(id: string): Promise<InvoiceRow | null> {
  const { rows } = await db().query<InvoiceRow>(
    `select i.*, c.name as customer_name
       from invoices i
       left join shipments s on s.id = i.shipment_id
       left join customers c on c.id = s.customer_id
      where i.id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

export async function listInvoices(): Promise<InvoiceRow[]> {
  const { rows } = await db().query<InvoiceRow>(
    `select i.*, c.name as customer_name
       from invoices i
       left join shipments s on s.id = i.shipment_id
       left join customers c on c.id = s.customer_id
      order by case i.status when 'escalated' then 0 when 'needs_review' then 1 else 2 end, i.seq desc`,
  );
  return rows;
}

export async function setStatus(
  id: string,
  status: InvoiceStatus,
  actor: string,
  detail: Record<string, unknown> = {},
): Promise<void> {
  await db().query(`update invoices set status = $2, updated_at = now() where id = $1`, [id, status]);
  await logEvent(id, actor, `status:${status}`, detail);
}

export async function logEvent(id: string, actor: string, action: string, detail: Record<string, unknown> = {}) {
  await db().query(`insert into invoice_events (invoice_id, actor, action, detail) values ($1, $2, $3, $4)`, [
    id,
    actor,
    action,
    JSON.stringify(detail),
  ]);
}

export async function getEvents(id: string): Promise<InvoiceEvent[]> {
  const { rows } = await db().query<InvoiceEvent>(
    `select id, actor, action, detail, at from invoice_events where invoice_id = $1 order by id`,
    [id],
  );
  return rows;
}

export async function saveExtraction(id: string, result: ExtractionResult): Promise<void> {
  const inv = result.invoice;
  await db().query(
    `update invoices
        set extraction = $2, alias_lines = $3, carrier = $4, invoice_number = $5,
            container_number = $6, model = $7, updated_at = now()
      where id = $1`,
    [id, JSON.stringify(inv), JSON.stringify(result.aliasLines), inv.carrier, inv.invoiceNumber, inv.containerNumber, result.model],
  );
  await logEvent(id, "agent", "extracted", {
    model: result.model,
    lines: inv.lines.length,
    repaired: result.repaired,
    codesFromMemory: result.aliasLines.length,
  });
}

/** Loads what validateInvoice needs, plus the customer for routing and rules. */
export async function loadValidationContext(
  id: string,
  inv: ExtractedInvoice,
): Promise<ValidationContext & { customer: Customer | null }> {
  const { rows: prior } = await db().query<{ invoice_number: string }>(
    `select invoice_number from invoices
      where lower(carrier) = lower($1) and invoice_number = $2
        and seq < (select seq from invoices where id = $3)`,
    [inv.carrier, inv.invoiceNumber, id],
  );
  const shipment = await getShipmentByContainer(inv.containerNumber);
  const customer = shipment ? await getCustomer(shipment.customerId) : null;
  return { shipment, priorInvoiceNumbers: prior.map((r) => r.invoice_number), customer };
}

export async function saveAssessment(
  id: string,
  shipmentId: string | null,
  findings: Finding[],
  reasons: string[],
): Promise<void> {
  await db().query(
    `update invoices set shipment_id = $2, findings = $3, route_reasons = $4, updated_at = now() where id = $1`,
    [id, shipmentId, JSON.stringify(findings), JSON.stringify(reasons)],
  );
  await logEvent(id, "agent", "assessed", { findings: findings.map((f) => f.type) });
}

/**
 * Applies an operator decision. Code corrections are written onto the stored
 * extraction and saved as carrier aliases, so the next invoice with the same
 * wording gets the right code without asking the model.
 */
export async function applyReview(id: string, decision: ReviewDecision): Promise<void> {
  await tx(async (c) => {
    const { rows } = await c.query<{ extraction: ExtractedInvoice | null }>(
      `select extraction from invoices where id = $1 for update`,
      [id],
    );
    const extraction = rows[0]?.extraction;
    const corrections = Object.entries(decision.codeCorrections ?? {});
    if (extraction && corrections.length > 0) {
      for (const [idx, code] of corrections) {
        const line = extraction.lines[Number(idx)];
        if (!line) continue;
        line.code = code;
        const [carrierKey, descKey] = aliasKey(extraction.carrier, line.description).split("|");
        await c.query(
          `insert into charge_aliases (carrier_key, description_key, code, description_example, created_by)
           values ($1, $2, $3, $4, $5)
           on conflict (carrier_key, description_key)
           do update set code = excluded.code, created_by = excluded.created_by, created_at = now()`,
          [carrierKey, descKey, code, line.description, decision.reviewer],
        );
      }
      await c.query(`update invoices set extraction = $2, updated_at = now() where id = $1`, [
        id,
        JSON.stringify(extraction),
      ]);
    }
    await c.query(
      `insert into invoice_events (invoice_id, actor, action, detail) values ($1, $2, $3, $4)`,
      [id, `operator:${decision.reviewer}`, `review:${decision.action}`, JSON.stringify({ note: decision.note, corrections: decision.codeCorrections ?? {} })],
    );
  });
}

export async function saveCustomerLines(id: string, lines: CustomerInvoiceLine[], sendAfter: Date | null) {
  await db().query(`update invoices set customer_lines = $2, send_after = $3, updated_at = now() where id = $1`, [
    id,
    JSON.stringify(lines),
    sendAfter,
  ]);
}

// ---------- reference data ----------

export async function getShipmentByContainer(containerNumber: string): Promise<Shipment | null> {
  const { rows } = await db().query<{
    id: string;
    customer_id: string;
    carrier: string;
    container_number: string;
    currency: Shipment["currency"];
  }>(`select * from shipments where container_number = $1`, [containerNumber]);
  const s = rows[0];
  if (!s) return null;
  const { rows: rates } = await db().query<{ code: ChargeCode; amount: number }>(
    `select code, amount from shipment_rates where shipment_id = $1`,
    [s.id],
  );
  return {
    id: s.id,
    customerId: s.customer_id,
    carrier: s.carrier,
    containerNumber: s.container_number,
    currency: s.currency,
    rates,
  };
}

export async function getCustomer(id: string): Promise<Customer | null> {
  const { rows } = await db().query<{ id: string; name: string }>(`select * from customers where id = $1`, [id]);
  if (!rows[0]) return null;
  const { rows: rules } = await db().query<{ rule: CustomerRule }>(
    `select rule from customer_rules where customer_id = $1 order by id`,
    [id],
  );
  return { ...rows[0], rules: rules.map((r) => r.rule) };
}

export async function listCustomers(): Promise<Customer[]> {
  const { rows } = await db().query<{ id: string }>(`select id from customers order by name`);
  const out: Customer[] = [];
  for (const r of rows) {
    const c = await getCustomer(r.id);
    if (c) out.push(c);
  }
  return out;
}

export interface AliasRow {
  carrier_key: string;
  description_key: string;
  code: ChargeCode;
  description_example: string;
  created_by: string;
  created_at: Date;
}

export async function listAliases(): Promise<AliasRow[]> {
  const { rows } = await db().query<AliasRow>(`select * from charge_aliases order by created_at desc`);
  return rows;
}

export async function loadAliasMap(): Promise<Map<string, ChargeCode>> {
  const rows = await listAliases();
  return new Map(rows.map((r) => [`${r.carrier_key}|${r.description_key}`, r.code]));
}

