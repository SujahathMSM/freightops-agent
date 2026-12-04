import { makeContainerNumber } from "./containers";
import type { AgreedRate, ChargeCode, Currency, Customer, Shipment } from "./schemas";

/**
 * Seed data shared by the database seed and the eval generator, so the evals
 * check invoices against exactly the shipments the running system knows.
 * Carrier and customer names are made up.
 */

export const CARRIERS = [
  { name: "Kestrel Container Line", owner: "KCL", currency: "USD" as Currency },
  { name: "Bluewater Shipping", owner: "BWS", currency: "USD" as Currency },
  { name: "Northwind Ocean Line", owner: "NWO", currency: "EUR" as Currency },
] as const;

export const CUSTOMERS: Customer[] = [
  {
    id: "CUST-LUMEN",
    name: "Lumen Home Goods",
    rules: [
      { kind: "merge_lines", codes: ["THC_ORIGIN", "THC_DEST"], label: "Port handling" },
      { kind: "rename_line", code: "OCEAN_FREIGHT", label: "Sea freight (FCL)" },
      { kind: "send_on_weekday", weekday: 5 },
    ],
  },
  {
    id: "CUST-VERDANT",
    name: "Verdant Coffee Co.",
    rules: [
      { kind: "rename_line", code: "BAF", label: "Fuel surcharge" },
      { kind: "auto_approve_max", amount: 4000 },
    ],
  },
  { id: "CUST-NORTHPEAK", name: "Northpeak Outdoor", rules: [] },
];

/** Small seeded PRNG (mulberry32) so generated data is identical on every run. */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const BASE_RATES: Array<[ChargeCode, number, number]> = [
  // code, min, max
  ["OCEAN_FREIGHT", 1400, 3200],
  ["BAF", 180, 520],
  ["THC_ORIGIN", 140, 260],
  ["THC_DEST", 160, 310],
  ["DOC_FEE", 45, 90],
  ["ISPS", 12, 25],
];

function buildShipments(): Shipment[] {
  const rand = prng(42);
  const shipments: Shipment[] = [];
  for (let i = 0; i < 15; i++) {
    const carrier = CARRIERS[i % CARRIERS.length]!;
    const customer = CUSTOMERS[Math.floor(i / 3) % CUSTOMERS.length]!;
    const rates: AgreedRate[] = BASE_RATES.map(([code, min, max]) => ({
      code,
      amount: Math.round(min + rand() * (max - min)),
    }));
    if (i % 4 === 0) rates.push({ code: "CUSTOMS_CLEARANCE", amount: 95 + Math.round(rand() * 60) });
    if (i % 5 === 0) rates.push({ code: "DRAYAGE", amount: 380 + Math.round(rand() * 200) });
    shipments.push({
      id: `FLX-${String(10231 + i)}`,
      customerId: customer.id,
      carrier: carrier.name,
      containerNumber: makeContainerNumber(carrier.owner, 210000 + i * 7919),
      currency: carrier.currency,
      rates,
    });
  }
  return shipments;
}

export const SHIPMENTS: Shipment[] = buildShipments();
