import { CUSTOMERS, SHIPMENTS } from "@freightops/core";
import { closeDb, db } from "@freightops/core/src/db";

/** Loads demo customers, their rules and shipments with agreed rates. Safe to re-run. */
async function main() {
  const c = await db().connect();
  try {
    await c.query("begin");
    for (const cust of CUSTOMERS) {
      await c.query(`insert into customers (id, name) values ($1, $2) on conflict (id) do update set name = excluded.name`, [cust.id, cust.name]);
      await c.query(`delete from customer_rules where customer_id = $1 and source = 'seed'`, [cust.id]);
      for (const rule of cust.rules) {
        await c.query(`insert into customer_rules (customer_id, rule, source) values ($1, $2, 'seed')`, [cust.id, JSON.stringify(rule)]);
      }
    }
    for (const s of SHIPMENTS) {
      await c.query(
        `insert into shipments (id, customer_id, carrier, container_number, currency) values ($1, $2, $3, $4, $5)
         on conflict (id) do update set customer_id = excluded.customer_id, carrier = excluded.carrier,
           container_number = excluded.container_number, currency = excluded.currency`,
        [s.id, s.customerId, s.carrier, s.containerNumber, s.currency],
      );
      await c.query(`delete from shipment_rates where shipment_id = $1`, [s.id]);
      for (const r of s.rates) {
        await c.query(`insert into shipment_rates (shipment_id, code, amount) values ($1, $2, $3)`, [s.id, r.code, r.amount]);
      }
    }
    await c.query("commit");
    console.log(`seeded ${CUSTOMERS.length} customers, ${SHIPMENTS.length} shipments`);
  } catch (e) {
    await c.query("rollback");
    throw e;
  } finally {
    c.release();
    await closeDb();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
